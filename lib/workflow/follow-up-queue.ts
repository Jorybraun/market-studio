import { accountRecords } from "../../app/components/graph-studio/account-history";
import type { ApprovedList } from "./reviewed-lists";
import type {
  FollowUpChoice,
  FollowUpRequest,
  FollowUpTask,
} from "./follow-up";
import { followUpReview } from "./follow-up";
import { dimensions, studyState } from "./enrichment-study";
import { digest } from "./json";
import type { Run } from "./storage";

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
