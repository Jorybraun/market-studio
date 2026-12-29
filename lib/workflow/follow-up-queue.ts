import { hosted } from "../hosted";
import { accountRecords } from "../../app/components/graph-studio/account-history";
import { planEnrichment } from "../agents/graph-builder/research";
import type { ApprovedList } from "./reviewed-lists";
import type {
  FollowUpChoice,
  FollowUpRequest,
  FollowUpTask,
} from "./follow-up";
import { followUpRequest, followUpReview } from "./follow-up";
import { dimensions, studyState } from "./enrichment-study";
import { digest } from "./json";
import { checkGraph } from "./graph";
import type { GraphDefinition, OperationCatalog } from "./contract";
import type { Workflow } from "./runner";
import type { Run, WorkflowStorage } from "./storage";

type Mode = "test" | "live";
function measure({ entry }: ApprovedList) {
  const records = accountRecords([entry]);
  const members = records.filter((r) => !r.separate);
  if (!members.length) return;
  const coverage = dimensions.map((kind) => {
    const counts = { kind, supported: 0, contrary: 0, both: 0, unresolved: 0 };
    for (const member of members) {
      const claims = member.latest.row.claims.filter((c) => c.kind === kind);
      const yes = claims.some((c) => c.verdict === "supported");
      const no = claims.some((c) => c.verdict === "contradicted");
      if (yes && no) counts.both++;
      else if (yes) counts.supported++;
      else if (no) counts.contrary++;
      else counts.unresolved++;
    }
    return counts;
  });
  return {
    population: digest(members.map((r) => r.key).sort()),
    counts: {
      companies: members.length,
      held: records.length - members.length,
      coverage,
    },
  };
}

const counts = ({
  supported,
  contrary,
  both,
  unresolved,
}: {
  supported: number;
  contrary: number;
  both: number;
  unresolved: number;
}) => [supported, contrary, both, unresolved].join("/");

// Only successive approvals from the same market and graph can wake a study.
// A new timestamp, another approval or a text edit is not a coverage change.
export function followUps(lists: ApprovedList[], graph: string, mode: Mode) {
  const markets = new Map<string, ApprovedList[]>();
  for (const list of lists) {
    if (list.entry.dataMode !== mode || list.entry.graph !== graph) continue;
    const group = markets.get(list.scope) ?? [];
    group.push(list);
    markets.set(list.scope, group);
  }
  return [...markets.values()].flatMap((group) => {
    // Reviews can finish out of run order. Never break a tie at either
    // side of the comparison by the order in which the database read it.
    if (group.some((list) => !Number.isFinite(list.approvedAt))) return [];
    const [after, before, third] = group.sort(
      (a, b) => b.approvedAt - a.approvedAt,
    );
    if (
      !before ||
      before.approvedAt === after.approvedAt ||
      before.approvedAt === third?.approvedAt ||
      [before, after].some((list) =>
        group.some(
          (other) => other !== list && other.entry.run === list.entry.run,
        ),
      )
    )
      return [];
    if (
      [before, after].some((list) =>
        list.entry.rows.some((row) =>
          row.claims.some((c) => c.fixture !== (mode === "test")),
        ),
      )
    )
      return [];
    const old = measure(before);
    const latest = measure(after);
    // Keep the member digest server-side. Changing which companies were
    // measured is not an improvement or loss of evidence for the same group.
    if (!old || !latest || old.population !== latest.population) return [];
    const next = latest.counts;
    const changes = next.coverage.flatMap((row, i) => {
      const was = counts(old.counts.coverage[i]);
      const now = counts(row);
      return was === now
        ? []
        : [row.kind.replaceAll("_", " ") + " " + was + " → " + now];
    });
    if (!changes.length) return [];
    const choice: FollowUpChoice = {
      before: before.entry.review,
      after: after.entry.review,
      market: after.entry.listName ?? graph,
      question: after.entry.question,
      from: before.entry.number,
      to: after.entry.number,
      changes,
    };
    const reference = ({ entry, approvedAt }: ApprovedList) => ({
      run: entry.run,
      review: entry.review,
      number: entry.number,
      revision: entry.revision,
      at: new Date(approvedAt).toISOString(),
    });
    return [
      {
        choice,
        before: reference(before),
        after: reference(after),
        next,
        scope: after.scope,

        causedBy: after.entry.run,
      },
    ];
  });
}

const trigger = (graph: string, mode: Mode, request: FollowUpRequest) =>
  "coverage-" + digest({ graph, mode, request });

// Match the original trigger, even if later approvals have displaced both
// lists. A task title or event label alone does not identify its market.
export function followUpTasks(
  runs: Run[],
  graph: string,
  mode: Mode,
): FollowUpTask[] {
  const tasks: FollowUpTask[] = [];
  for (const run of runs) {
    if (
      run.event.type !== "reviewed.coverage.changed" ||
      run.manifest.dependencies.data !== mode
    )
      continue;
    const input = run.inputs.change;
    if (!input || Array.isArray(input) || typeof input !== "object") continue;
    const review = followUpReview.safeParse(input.review).data;
    const study = studyState.safeParse(input.study).data;
    if (
      !review ||
      !study ||
      review.mode !== mode ||
      run.event.causedBy !== review.after.run
    )
      continue;
    const { budgetCents, market, before, after } = review;
    const { goal } = study;
    if (
      run.event.id !==
      trigger(graph, mode, {
        before: before.review,
        after: after.review,
        budgetCents,
        goal,
        grant: "model.call",
      })
    )
      continue;
    const outcome = studyState.safeParse(run.outputs?.experiments).data;
    tasks.push({
      run: run.id,
      revision: run.revision,
      status: run.status,
      goal,
      market,
      from: before.number,
      to: after.number,
      budgetCents,
      result: outcome?.stop ?? null,
    });
  }
  return tasks;
}

type Queue = {
  storage: WorkflowStorage;
  workflow: Workflow;
  catalog: OperationCatalog;
};
async function pin(server: Queue, definition: GraphDefinition) {
  const ref = { graph: definition.id, revision: 1 };
  if (!(await server.storage.graph(ref))) {
    try {
      await server.workflow.save(definition, 0);
    } catch (error) {
      // Two deliveries can race while saving the same reusable body.
      if (!(await server.storage.graph(ref))) throw error;
    }
  }
  if (digest(await server.storage.graph(ref)) !== digest(definition))
    throw Error("The saved follow-up graph differs from this plan.");
}

// An explicit built-in study, visible and editable like any other graph.
// The server supplies only aggregate counts. No caller-authored study inputs.
export async function queueFollowUp(
  server: Queue,
  lists: ApprovedList[],
  graph: string,
  mode: Mode,
  input: FollowUpRequest,
) {
  if (hosted()) throw Error("Follow-ups are available in local Studio only.");
  const request = followUpRequest.parse(input);
  const eventId = trigger(graph, mode, request);
  // An acknowledgement can be lost. Return the original terminal or pending
  // task before considering whether a newer pair of lists is now eligible.
  const prior = (await server.storage.runs()).find(
    (run) =>
      run.event.id === eventId &&
      run.event.type === "reviewed.coverage.changed" &&
      run.manifest.dependencies.data === mode,
  );
  if (prior) return prior;
  const found = followUps(lists, graph, mode).find(
    ({ choice }) =>
      choice.after === request.after && choice.before === request.before,
  );
  if (!found)
    throw Error(
      "Coverage has changed or this review is unavailable. Check the latest approvals.",
    );
  const { goal, budgetCents } = request;
  const { scope, choice, next, causedBy } = found;
  const prefix =
    "follow-" + digest({ graph, mode, scope, goal, budgetCents }).slice(0, 24);
  const market = "Reviewed coverage";
  const rounds = 2;
  const { definitions, requiredGrants } = planEnrichment(
    { prefix, market, goal, rounds, lessons: [] },
    server.catalog,
    [],
  );
  const [body, root] = definitions;
  if (
    requiredGrants.length !== 1 ||
    requiredGrants[0] !== "model.call" ||
    body.nodes.some((n) => n.kind !== "operation" || n.revision !== 2)
  )
    throw Error("An Eve planning graph is required.");
  root.name = "Follow up · " + goal.slice(0, 85);
  root.inputs = { change: { type: "coverage-change", required: true } };
  root.nodes = root.nodes.map((n) =>
    n.id !== "gaps"
      ? n
      : {
          kind: "operation",
          id: "gaps",
          operation: "review-study-change",
          revision: 1,
          title: "Review changed coverage",
          brief: goal,
          config: {},
        },
  );
  root.edges.push({
    id: "review-change",
    from: { node: "input", port: "change" },
    to: { node: "gaps", port: "change" },
  });
  const library = definitions.map((definition) => ({
    definition,
    revision: 1,
  }));
  for (const definition of definitions) {
    const problems = checkGraph(definition, library, server.catalog);
    if (problems.length) throw Error(problems[0]);
  }
  const lessons = [
    "Counts show supported, contrary, mixed and unknown companies, in that order.",
    ...choice.changes.slice(0, 6),
  ];
  if (choice.changes.length > 6)
    lessons.push(
      "More dimensions changed. Check current coverage before proposing a test.",
    );
  const review = followUpReview.parse({
    before: found.before,
    after: found.after,
    market: choice.market,
    question: choice.question,
    mode,
    budgetCents,
  });
  const study = studyState.parse({
    ...next,
    goal,
    market,
    question: goal,
    rounds,
    lessons,
    cohort: null,
    history: [],
    stop: null,
  });
  const event = {
    id: eventId,
    type: "reviewed.coverage.changed",
    causedBy,
  };
  await pin(server, body);
  await pin(server, root);
  // createRun atomically deduplicates by event + graph revision. Cancelled,
  // held and completed tasks retain their original receipts on redelivery.
  return server.workflow.start({
    graph: root.id,
    revision: 1,
    event,
    inputs: { change: { review, study } },
    grants: [{ id: request.grant, budgetMicros: budgetCents * 10_000 }],
  });
}
