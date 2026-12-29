import { skillCatalogue } from "../../lib/agents/eve-skills";
import { procedureText } from "../../lib/agents/research-skills";
import { digest } from "../../lib/workflow/json";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../../lib/mcp/server";
import { agentHandoffs } from "../../app/components/graph-studio/agent-handoffs";
import { mockModel } from "eve/evals";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { z } from "zod";
import type { Proposal } from "../../app/components/graph-studio/model";
import { Ingest } from "../../lib/ingest/store";
import { agentVersion, type ResearchModel } from "../../lib/research";
import { Store } from "../../lib/store";
import { handle } from "../../lib/workflow-api";
import {
  createOperationCatalog,
  type AgentModel,
  type OperationDependencies,
} from "../../lib/workflow-operations";
import { researchModelKey } from "../../lib/workflow-operations/dependencies";
import { portTypes } from "../../lib/workflow-operations/values";
import { body, graph, op, port } from "./fixture";
import { connect, save, start, summary, workspace } from "./workspace";

// Previously unused, fictional markets. These are scripted model conformance
// cases, not independent labels or estimates of model quality.
const museum = {
  id: "loans",
  market: "Museum collections",
  industry: "91020",
  question:
    "Which collections teams rekey the lender condition form at intake?",
  site: "West gallery",
  actor: "Registrars",
  action: "rekey condition forms",
  contrary:
    "registrars do not rekey condition forms because the shared loan ledger imports the signed form",
  next: "Check whether the registrar rekeys a lender signature.",
  alternative: "Check who reconciles failed imports at the west gallery.",
};
const recycler = {
  id: "loads",
  market: "Materials recovery facilities",
  industry: "38320",
  question:
    "Do yard operators reweigh a rejected load before issuing a credit?",
  site: "North yard",
  actor: "Scale operators",
  action: "reweigh rejected loads",
  contrary:
    "scale operators do not reweigh rejected loads because weighbridge records already flow into credit notes",
  next: "Check the weighbridge log against the disputed load.",
  alternative: "Check who signs off an amended credit.",
};
type Brief = typeof museum;
const company = port("company");
const call = (name: string, input: Record<string, unknown> = {}) => ({
  toolCalls: [{ name, input }],
});
function verifiedOp(...args: Parameters<typeof op>) {
  const node = op(...args);
  if (node.kind !== "operation") throw Error("Expected operation");
  return { ...node, revision: 2 };
}
const empty = graph("working", {}, {}, [], []);
const agentName = "synthetic/research";
const controller = () => new AbortController().signal;

function scriptedPlan(b: Brief, skilled = false, industry = b.industry) {
  const specialist = (
    name: string,
    goal: string,
    routes: string[],
    handoff = false,
  ) =>
    (skilled ? verifiedOp : op)(name, "company-specialist", {
      name,
      ...(skilled && {
        skills: handoff
          ? ["challenge-v1"]
          : b === museum
            ? ["handoff-v1", "automation-v1"]
            : ["handoff-v1"],
      }),
      goal,
      prompt: goal,
      assumptions: ["Public documents cannot establish operational cost."],
      model: agentName,
      site: b.site,
      stopConditions: ["No dated, same-site evidence."],
      tools: [
        "inspect_evidence",
        "inspect_contrary",
        ...(handoff ? ["inspect_handoff"] : ["inspect_coverage"]),
      ],
      choices: routes.map((route) => ({
        route,
        meaning: "Request " + route + " review.",
      })),
      spendingLimitCents: 10,
      maxSteps: skilled ? 6 : 5,
    });
  // Different specialist roles and topology, specified by the simulated
  // model's response. The application never sees these examples as rules.
  const investigation = graph(
    b.id + "-actions",
    { company },
    { result: company },
    b === museum
      ? [
          specialist("registrar", b.question, ["intake", "exceptions"]),
          specialist("intake", b.next, ["check"], true),
          specialist("exceptions", b.alternative, ["check"], true),
        ]
      : [
          specialist("weights", b.question, ["reconcile", "dispute"]),
          specialist("credits", b.next, ["review"], true),
          specialist("signoff", b.alternative, ["challenge"], true),
        ],
    b === museum
      ? [
          "input.company > registrar.company",
          "registrar.intake > intake.company",
          "registrar.exceptions > exceptions.company",
          "registrar.unknown > output.result",
          "intake.check > output.result",
          "intake.unknown > output.result",
          "exceptions.check > output.result",
          "exceptions.unknown > output.result",
        ]
      : [
          "input.company > weights.company",
          "weights.reconcile > credits.company",
          "weights.dispute > signoff.company",
          "signoff.challenge > output.result",
          "signoff.unknown > output.result",
          "weights.unknown > output.result",
          "credits.review > output.result",
          "credits.unknown > output.result",
        ],
  );
  const read = graph(
    b.id + "-case",
    { item: company },
    { result: company },
    [
      op("enrich", "enrich-company", {
        sources: [
          {
            schedule: {
              sourceId: "search1",
              kind: "search",
              family: "web",
              sourceRevision: 1,
              connectorRevision: 1,
              maxPages: 1,
              pageSize: 10,
              attempts: 1,
              timeoutMs: 15000,
            },
            purpose: "Verify handoff",
            query: b.question,
            termsRef: "approved fixture",
            retentionDays: 7,
          },
        ],
      }),
      verifiedOp("reader", "read-facts", {
        reader: "reader",
        verifier: "checker",
        kind: "workflow_step",
        passages: "document",
        maxReads: 2,
      }),
      verifiedOp("verifier", "verify-facts", { maxChecks: 2 }),
      body("assign", "subgraph", investigation.id),
    ],
    [
      "input.item > enrich.company",
      "enrich.enriched > reader.company",
      "enrich.unknown > reader.company",
      "reader.read > verifier.company",
      "reader.unknown > assign.company",
      "verifier.supported > assign.company",
      "verifier.contradicted > assign.company",
      "verifier.unknown > assign.company",
      "assign.result > output.result",
    ],
  );
  const root = graph(
    "working",
    {},
    { packet: port("packet", false), incomplete: port("cohort", false) },
    [
      op("market", "define-market", {
        name: b.market,
        question: b.question,
        jurisdiction: "GB",
        industries: [industry],
      }),
      op("register", "discover-companies", { maxPerIndustry: 8 }),
      op("search", "define-sources", {
        clues: [b.action],
        against: [b.contrary],
        sources: [
          {
            id: "search1",
            kind: "search",
            queries: [b.action, b.contrary],
            results: 5,
            read: 6,
            account: false,
            exclude: [],
          },
        ],
      }),
      op("read", "collect-sources"),
      op("list", "companies-from-sources"),
      op("merge", "merge-companies"),
      op("resolve", "resolve-identity"),
      op("match", "review-identity"),
      op("freeze", "freeze-cohort"),
      op("split", "split-cohort"),
      body("each", "foreach", read.id, {
        maxItems: 8,
        concurrency: 2,
        onItemFailure: "collect",
      }),
      op("collect", "collect-companies"),
      op("review", "review-packet"),
    ],
    [
      "market.market > register.market",
      "market.market > search.market",
      "search.sources > read.sources",
      "read.collected > list.run",
      "read.partial > list.run",
      "read.unknown > list.run",
      "register.companies > merge.first",
      "register.unknown > merge.first",
      "list.companies > merge.second",
      "list.unknown > merge.second",
      "merge.companies > resolve.companies",
      "resolve.resolved > freeze.identities",
      "resolve.unknown > match.identities",
      "match.reviewed > freeze.identities",
      "freeze.cohort > split.cohort",
      "freeze.cohort > collect.cohort",
      "freeze.empty > output.incomplete",
      "freeze.unknown > output.incomplete",
      "split.items > each.items",
      "each.results > collect.results",
      "collect.cohort > review.cohort",
      "collect.unknown > review.cohort",
      "review.approved > output.packet",
      "review.needsResearch > output.packet",
      "review.rejected > output.packet",
    ],
  );
  return {
    summary: b.question,
    assumptions: [
      "SIC " +
        industry +
        " is a candidate class for " +
        b.market +
        ". Review ambiguous registrations.",
    ],
    subgraphs: [investigation, read],
    changes: [
      { type: "rename", name: b.market },
      { type: "setPorts", inputs: {}, outputs: root.outputs },
      ...root.nodes.map((node) => ({ type: "addNode", node })),
      ...root.edges.map((edge) => ({ type: "connect", edge })),
    ],
  };
}

afterEach(() => vi.unstubAllEnvs());
async function exercise(
  b: Brief,
  mitigated = false,
  scenario:
    | "normal"
    | "batch"
    | "cap"
    | "skills"
    | "skip-skill"
    | "skip-read" = "normal",
) {
  const skilled = ["skills", "skip-skill", "skip-read"].includes(scenario);
  const loads: string[] = [];
  if (scenario === "cap") vi.stubEnv("STUDIO_SPEND_CAP_USD", "0");
  vi.stubEnv("STUDIO_TEST_DATA", "1");
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "http://127.0.0.1:4197");
  const file = workspace();
  const store = new Store(file);
  onTestFinished(() => store.db.close());
  const ingest = new Ingest(store);
  const companies = ["Lumen", "Reed", "Opal"].map((name, i) => ({
    name: name + " Example Ltd",
    number: "0714000" + i,
  }));
  const text = mitigated
    ? b.site + ": " + b.contrary + "."
    : b.site + ": " + b.actor + " " + b.action + ".";
  const pages = [text, "Other branch: " + b.actor + " " + b.action + ".", null];
  const calls = {
    read: 0,
    verify: 0,
    turns: 0,
    registry: 0,
    source: 0,
    planner: 0,
  };
  function research(role: "reader" | "verifier"): ResearchModel {
    return {
      version: agentVersion(role, role + "-example", "workflow_step"),
      async complete({ input }) {
        const doc: string = JSON.parse(input).document.text;
        const passage = {
          excerpt: doc,
          locator: { start: 0, end: Array.from(doc).length },
        };
        if (role === "reader") {
          calls.read++;
          return JSON.stringify({
            state: "observed",
            applicability: "applicable",
            polarity: "affirmed",
            eventTime: null,
            value: {
              kind: "workflow_step",
              actor: b.actor,
              input: null,
              action: b.action,
              tool: null,
              output: null,
              mode: "manual",
            },
            passage,
          });
        }
        calls.verify++;
        const changed = doc.includes(b.contrary);
        return JSON.stringify({
          verdict: changed ? "contradicted" : "supported",
          reason: changed ? "conflicting_value" : "entailed",
          passage,
          probabilities: changed
            ? { supported: 0.05, contradicted: 0.9, unknown: 0.05 }
            : { supported: 0.9, contradicted: 0.05, unknown: 0.05 },
        });
      },
    };
  }
  const adapter: AgentModel = {
    version: {
      model: agentName,
      revision: 1,
      maxInputBytes: 120000,
      maxOutputTokens: 2048,
      timeoutMs: 10000,
      price: { input: 0.1, output: 0.1 },
    },
    worstCost: () => 0,
    complete: async () => {
      throw Error("Legacy loop invoked");
    },
    languageModel: () =>
      mockModel(({ lastUserMessage, toolResults }) => {
        calls.turns++;
        const { assignment } = JSON.parse(lastUserMessage!);
        expect(lastUserMessage).not.toContain(text);
        expect(lastUserMessage).not.toContain("viewDigest");
        if (scenario === "batch") {
          return {
            toolCalls: [
              { name: "inspect_evidence", input: {} },
              { name: "inspect_contrary", input: {} },
              {
                name: "handoff",
                input: {
                  route: assignment.choices[0].route,
                  evidence: ["S1"],
                  reason: "Guessed before seeing the evidence.",
                  unknown: "Volume is unknown.",
                  nextCheck: b.next,
                },
              },
            ],
          };
        }
        if (skilled) {
          const loaded = toolResults.filter((t) => t.name === "eve__skill");
          const names: string[] = assignment.skills;
          if (scenario !== "skip-skill" && loaded.length < names.length)
            return call("eve__skill", { name: names[loaded.length] });
          if (
            toolResults.at(-1)?.name === "eve__skill" &&
            loaded.length === names.length
          ) {
            loaded.forEach((r, i) => {
              const skill = skillCatalogue.find((s) => s.name === names[i])!;
              expect(r.output).toEqual(procedureText(skill));
              loads.push(skill.name);
            });
          }
          if (
            scenario !== "skip-read" &&
            names.includes("automation-v1") &&
            !toolResults.some((t) => t.name === "inspect_coverage")
          )
            return call("inspect_coverage");
        }
        const read = toolResults.find((t) => t.name === "inspect_evidence");
        if (!read) return call("inspect_evidence");
        const against = toolResults.find((t) => t.name === "inspect_contrary");
        if (!against) return call("inspect_contrary");
        if (
          assignment.tools.includes("inspect_handoff") &&
          !toolResults.some((t) => t.name === "inspect_handoff")
        )
          return call("inspect_handoff");
        const refs = z.array(z.object({ id: z.string(), quote: z.string() }));
        const pro = refs.parse(read.output),
          con = refs.parse(against.output);
        const rationale = {
          unknown: "Volume is unknown.",
          nextCheck: con.length ? b.alternative : b.next,
        };
        if (!pro.length && !con.length)
          return call("abstain", {
            ...rationale,
            reason: "No same-site verified source.",
          });
        const citation = con[0] ?? pro[0];
        return call("handoff", {
          ...rationale,
          route:
            assignment.choices[
              con.length && assignment.choices.length > 1 ? 1 : 0
            ].route,
          reason: citation.quote,
          evidence: [citation.id],
        });
      }),
  };
  const deps: OperationDependencies = {
    ingest,
    agentModels: new Map([[agentName, adapter]]),
    researchModels: new Map([
      [researchModelKey("reader", "workflow_step"), research("reader")],
      [researchModelKey("checker", "workflow_step"), research("verifier")],
    ]),
    async searchRegister(_market, industry) {
      calls.registry++;
      return {
        rows: companies.map(({ number, name }) => ({
          company_name: name,
          registration_number: number,
          jurisdiction: "GB",
          status: "active",
          industry_code: industry,
          region: "York",
          source_ref: "https://register.example/" + number,
          observed_at: "2026-01-01T00:00:00.000Z",
        })),
        total: companies.length,
        original: [],
        params: "fixture",
        attempt: 1,
      };
    },
    async driveSources(run) {
      calls.source++;
      for (const [i, { name, number }] of companies.entries()) {
        const text = pages[i];
        if (!text) continue;
        ingest.document(run, "search1", {
          kind: "page",
          url: "https://" + number + ".example/",
          title: name,
          publisher: name,
          dated: "2026-01-01",
          dateBasis: "publication",
          text,
          raw: Buffer.from(text),
          receipt: { query: b.action, position: i + 1 },
          companies: [
            {
              number,
              name,
              basis: "number on page",
              status: "active",
              region: "York",
              sic: b.industry,
              excerpt: text,
            },
          ],
        });
      }
      store.write(
        "update ingest_sources set state=json_set(state,'$.status','complete') where run=?",
        run,
      );
      store.write("update ingest_runs set status='complete' where id=?", run);
    },
  };
  const catalog = createOperationCatalog(deps);
  const session = connect(file, catalog, { dependencies: { data: "test" } });
  const terms = [b === museum ? "museum" : "recovery sorted materials"];
  const goal =
    b.market +
    " in Great Britain. " +
    b.question +
    " Investigate the " +
    b.site +
    " scope without a lead list.";
  const models = {
    missing: [],
    graphBuilderModel: () =>
      mockModel(({ lastUserMessage, toolResults }) => {
        calls.planner++;
        expect(JSON.parse(lastUserMessage!).goal).toBe(goal);
        switch (toolResults.length) {
          case 0:
            return call("inspect_workflow");
          case 1:
            return call("list_capabilities");
          case 2:
            expect(toolResults[1].output).toMatchObject({
              skills: skillCatalogue,
              models: {
                specialists: [agentName],
                facts: [
                  { name: "reader", kind: "workflow_step", role: "reader" },
                  { name: "checker", kind: "workflow_step", role: "verifier" },
                ],
              },
            });
            return call("lookup_industries", { terms });
          case 3:
            return call("inspect_operations", {
              steps: [
                { operation: "company-specialist", revision: skilled ? 2 : 1 },
                { operation: "define-market", revision: 1 },
                { operation: "define-sources", revision: 1 },
                { operation: "read-facts", revision: 2 },
              ],
            });
          case 4: {
            const { matches } = z
              .object({
                matches: z.array(
                  z.object({ code: z.string(), label: z.string() }),
                ),
              })
              .parse(toolResults[2].output);
            const exact = matches.find((m) => m.code === b.industry);
            if (!exact)
              return call("abstain", {
                reason: "Check the registry coverage for this market.",
              });
            const contracts = JSON.stringify(toolResults[3].output);
            expect(contracts).toContain("company-specialist");
            expect(contracts).not.toContain("70229");
            expect(contracts).not.toContain("acquisition search");
            return call(
              "validate_workflow",
              scriptedPlan(b, skilled, exact.code),
            );
          }
          case 5: {
            expect(toolResults[4].output).toMatchObject({
              marketOmissions: [],
            });
            const checked = z
              .object({ draft: z.string() })
              .safeParse(toolResults[4].output);
            return checked.success
              ? call("propose_workflow", { draft: checked.data.draft })
              : "Stop";
          }
          default:
            return "No more work";
        }
      }),
  };
  const server = { ...session, dependencies: deps, catalog, models };
  async function proposeViaMcp(): Promise<Proposal> {
    const mcp = createMcpServer(server, controller());
    const client = new Client({ name: "market-conformance", version: "1" });
    const [near, far] = InMemoryTransport.createLinkedPair();
    try {
      await mcp.connect(far);
      await client.connect(near);
      const search = await client.callTool({
        name: "lookup_industries",
        arguments: { terms },
      });
      expect(JSON.stringify(search.content)).toContain(b.industry);
      if (skilled) {
        const result = await client.callTool({
          name: "list_research_skills",
          arguments: {},
        });
        const [{ text }] = z
          .array(z.object({ text: z.string() }))
          .parse(result.content);
        expect(JSON.parse(text)).toEqual(skillCatalogue);
      }
      const result = await client.callTool({
        name: "ask_eve",
        arguments: { goal, definition: empty },
      });
      const [{ text }] = z
        .array(z.object({ text: z.string() }))
        .parse(result.content);
      if (result.isError) throw Error(text);
      return JSON.parse(text);
    } finally {
      await client.close();
      await mcp.close();
    }
  }
  const proposal =
    b === recycler
      ? await proposeViaMcp()
      : ((await handle(
          server,
          {
            op: "propose",
            goal,
            workspace: crypto.randomUUID(),
            definition: empty,
            layout: {},
          },
          controller(),
        )) as Proposal);
  expect(proposal.source).toBe("simulation");
  expect(proposal.preview.inputs).toEqual({});
  expect(proposal.marketReview).toMatchObject({
    market: true,
    sectors: [{ code: b.industry }],
    omissions: [],
  });
  expect(await session.storage.graphs()).toEqual([]);
  expect(calls).toMatchObject({ planner: 6, registry: 0, source: 0, turns: 0 });
  const ref = await save(
    session,
    ...proposal.proposal.subgraphs,
    proposal.preview,
  );
  const id = await start(
    session,
    ref,
    {},
    ["companies-house.read", "source.read", "model.call"].map((id) => ({
      id,
      budgetMicros: 1_000_000,
    })),
  );
  expect(await summary(session, id)).toMatchObject({ status: "held" });
  const [identity] = await session.storage.holds(id);
  expect(identity.path).toEqual(["match"]);
  await session.storage.decide(identity.id, {
    choice: "linkExactNumbers",
    note: "Check exact registration",
    by: "Reviewer",
  });
  await session.drain();
  const review = (await session.storage.holds(id)).find(
    (h) => h.path[0] === "review",
  );
  expect(review).toBeDefined();
  const packet = portTypes.packet.parse(review!.payload);
  expect(packet.held).toEqual([]);
  expect(packet.companies).toHaveLength(3);
  expect(calls).toMatchObject({ registry: 1, source: 1, read: 2, verify: 2 });
  if (scenario === "normal") expect(calls.turns).toBeGreaterThanOrEqual(9);
  if (scenario === "cap") vi.stubEnv("STUDIO_SPEND_CAP_USD", "5");
  const frozen = { ...calls };
  session.store.db.close();
  const reopened = connect(file, catalog, { dependencies: { data: "test" } });
  await reopened.storage.decide(review!.id, {
    choice: "approved",
    note: "Reviewed fixture",
    by: "Reviewer",
  });
  await reopened.drain();
  expect(await summary(reopened, id)).toMatchObject({ status: "complete" });
  expect((await reopened.workflow.replay(id)).status).toBe("same");
  expect(calls).toEqual(frozen);
  const paths = (await reopened.storage.effects(id))
    .filter((e) => e.key.startsWith("eve:model:"))
    .map((e) => e.path.join("/"));
  if (scenario !== "cap") expect(paths.length).toBe(calls.turns);
  const modelEffects = (await reopened.storage.effects(id)).filter((e) =>
    e.key.startsWith("eve:model:"),
  );
  // Recompute just the verifier output on replay, leaving path, claim ID,
  // account, assignment, model and graph pin untouched.
  async function replayDifferentPassage() {
    const verify = catalog.get("verify-facts@2")!;
    const original = verify.run.bind(verify);
    const replacement = vi
      .spyOn(verify, "run")
      .mockImplementation(async (context, args) => {
        const result = await original(context, args);
        if (result.type === "emit" && result.port === "supported") {
          const company = portTypes.company.parse(result.value);
          const check = z
            .object({
              passage: z.object({ excerpt: z.string() }).passthrough(),
            })
            .passthrough()
            .parse(company.claims[0].check);
          check.passage.excerpt += " A changed exception applies.";
          company.claims[0].check = JSON.parse(JSON.stringify(check));
          result.value = company;
        }
        return result;
      });
    try {
      const replay = await reopened.workflow.replay(id);
      expect(calls).toEqual(frozen);
      return replay;
    } finally {
      replacement.mockRestore();
    }
  }
  async function reuseAsInput() {
    const prior = await reopened.storage.outcomes(id);
    const recorded = prior.find(
      (o) => o.path.at(-1) === "verifier" && o.port === "supported",
    )!;
    const submitted = portTypes.company.parse(recorded.value);
    const example = proposal.proposal.subgraphs[0].nodes[0];
    const draft = graph(
      "external",
      { item: company },
      { result: company },
      [example],
      [
        "input.item > registrar.company",
        "registrar.unknown > output.result",
        "registrar.intake > output.result",
        "registrar.exceptions > output.result",
      ],
    );
    const fresh = connect(workspace(), catalog, {
      dependencies: { data: "live" },
    });
    const ref = await save(fresh, draft);
    const fake = JSON.parse(
      JSON.stringify(submitted).replaceAll(
        '"origin":"fixture"',
        '"origin":"live"',
      ),
    );
    fake.claims[0].check.passage.receiptId = "made-up";
    fake.claims[0].check.context.source.receiptId = "made-up";
    const run = await start(fresh, ref, { item: fake }, [
      { id: "model.call", budgetMicros: 1000000 },
    ]);
    const result = await summary(fresh, run);
    expect(result.status).toBe("complete");
    expect((await fresh.workflow.replay(run)).status).toBe("same");
    return portTypes.company.parse(result.outputs?.result);
  }
  return {
    proposal,
    packet,
    loads,
    paths,
    modelEffects,
    calls,
    replayDifferentPassage,
    reuseAsInput,
  };
}

test("an unseen museum brief sends the same legal account to a different specialist after one contrary passage", async () => {
  const before = await exercise(museum);
  const after = await exercise(museum, true);
  const a = before.packet.companies[0],
    b = after.packet.companies[0];
  expect(a.accountId).toBe(b.accountId);
  expect(a.decisions.registrar.choice).toBe("intake");
  expect(b.decisions.registrar.choice).toBe("exceptions");
  expect(a.decisions.registrar.evidence).toEqual([a.facts[0].id]);
  expect(b.decisions.registrar.evidence).toEqual([b.counterevidence[0].id]);
  expect(b.decisions.registrar.nextCheck).toBe(museum.alternative);
  expect(agentHandoffs(after.packet)[0]).toMatchObject({
    specialist: "registrar",
    route: "exceptions",
    citations: [
      {
        verdict: "contradicted",
        fixture: true,
        excerpt: expect.stringContaining(museum.contrary),
      },
    ],
    unknown: "Volume is unknown.",
    nextCheck: museum.alternative,
  });
  const stale = structuredClone(after.packet);
  stale.companies[0].counterevidence = [];
  expect(
    agentHandoffs(stale).filter((item) => item.company === b.name),
  ).toEqual([]);
  expect(before.paths).toContain("each/item:" + a.accountId + "/assign/intake");
  expect(after.paths).not.toContain(
    "each/item:" + a.accountId + "/assign/intake",
  );
  expect(after.paths).toContain(
    "each/item:" + a.accountId + "/assign/exceptions",
  );
  for (const other of after.packet.companies.slice(1))
    expect(other.decisions.registrar.choice).toBeNull();
}, 30000);

test("MCP and Eve hand a checked load from an unseen materials recovery brief to credits and abstains on another site or missing page", async () => {
  const { packet, paths } = await exercise(recycler);
  expect(packet.companies[0].decisions.weights.choice).toBe("reconcile");
  expect(packet.companies[0].decisions.credits.choice).toBe("review");
  expect(packet.companies[0].decisions.credits.nextCheck).toBe(recycler.next);
  expect(paths.some((p) => p.endsWith("/credits"))).toBe(true);
  expect(paths.some((p) => p.endsWith("/registrar"))).toBe(false);
  for (const other of packet.companies.slice(1)) {
    expect(other.decisions.weights.choice).toBeNull();
    expect(other.decisions.credits).toBeUndefined();
  }
}, 30000);

test("changing only a passage invalidates the first Eve receipt at the same company path without dispatch", async () => {
  const { replayDifferentPassage } = await exercise(museum);
  const replay = await replayDifferentPassage();
  expect(replay.status).toBe("incomplete");
  expect(replay.missing).toContainEqual({
    path: ["each", "item:GB:07140000", "assign", "registrar"],
    reason: 'No result was recorded for "eve:model:1"',
  });
});

test("a single response cannot inspect both sides and guess S1 in a handoff", async () => {
  const { packet, calls } = await exercise(museum, false, "batch");
  expect(calls.turns).toBe(3);
  for (const row of packet.companies) {
    expect(row.decisions.registrar).toMatchObject({
      choice: null,
      evidence: [],
      reason: "Choose one tool at a time",
    });
    expect(row.decisions.intake).toBeUndefined();
  }
});

test("the workspace spend cap records an offline-replayable zero-cost stop and never dispatches the specialist", async () => {
  const { packet, calls, modelEffects } = await exercise(museum, false, "cap");
  expect(calls.turns).toBe(0);
  expect(modelEffects).toHaveLength(3);
  for (const effect of modelEffects)
    expect(effect).toMatchObject({
      state: "done",
      costMicros: 0,
      receipt: { id: "spend-cap" },
    });
  for (const row of packet.companies)
    expect(row.decisions.registrar).toMatchObject({
      choice: null,
      reason: "Workspace spending limit reached",
      nextCheck: expect.any(String),
      unknown: expect.any(String),
    });
});

test("a caller cannot turn input-shaped company claims into live evidence by supplying its own matching receipt", async () => {
  const { reuseAsInput } = await exercise(museum);
  const result = await reuseAsInput();
  expect(result.decisions.registrar).toMatchObject({
    choice: null,
    evidence: [],
    reason: "No same-site verified source.",
  });
  expect(result.claims[0]).toMatchObject({ status: "unknown", check: null });
});

test("Eve loads the selected versioned procedures before a checked handoff and reloads them on offline replay", async () => {
  const a = await exercise(museum, false, "skills");
  expect(a.loads).toContain("automation-v1");
  expect(a.loads).toContain("challenge-v1");
  expect(a.packet.companies[0].decisions.intake.choice).toBe("check");
  const b = await exercise(recycler, false, "skills");
  expect(b.loads).not.toContain("automation-v1");
  expect(b.loads).toContain("handoff-v1");
  expect(b.packet.companies[0].decisions.credits.choice).toBe("review");
});
test.each(["skip-skill", "skip-read"] as const)(
  "the same valid citation cannot bypass a required procedure or inspection (%s)",
  async (scenario) => {
    const a = await exercise(museum, false, scenario);
    expect(a.packet.companies[0].decisions.registrar.choice).toBeNull();
    expect(a.packet.companies[0].decisions.intake).toBeUndefined();
  },
);
test("procedures cannot grant tools or spend and are pinned separately from legacy specialist cards", () => {
  const catalog = createOperationCatalog();
  const current = catalog.get("company-specialist@2")!;
  const original = catalog.get("company-specialist@1")!;
  const config = current.defaultConfig;
  expect(original.config.safeParse(config).success).toBe(false);
  expect(original.defaultConfig).not.toHaveProperty("skills");
  const pin = current.pin!(config);
  expect(pin).not.toBe(original.pin!(original.defaultConfig));
  expect(pin).not.toBe(current.pin!({ ...config, skills: ["automation-v1"] }));
  expect(current.grants).toEqual(["model.call"]);
  for (const settings of [
    { skills: ["challenge-v1"] },
    { skills: ["handoff-v1", "handoff-v1"] },
    { skills: ["handoff-v2"] },
    { skills: [] },
    { skills: ["automation-v1"], maxSteps: 4 },
  ]) {
    expect(current.config.safeParse({ ...config, ...settings }).success).toBe(
      false,
    );
  }
  for (const { digest: pin, ...skill } of skillCatalogue) {
    expect(pin).toBe(digest({ skill, content: procedureText(skill) }));
  }
});

// Expected routes are held outside the simulated planner. These exercise
// framework conformance, never an estimate of independent provider accuracy.
const assignments = [
  {
    brief: museum,
    lead: "registrar",
    initial: "intake",
    revised: "exceptions",
    route: "exceptions",
    skill: "automation-v1",
  },
  {
    brief: recycler,
    lead: "weights",
    initial: "credits",
    revised: "signoff",
    route: "dispute",
    skill: "handoff-v1",
  },
];
type Trial = Awaited<ReturnType<typeof exercise>>;
function actionChange(
  before: Trial,
  after: Trial,
  expected: (typeof assignments)[number],
) {
  const { lead, initial, revised, route } = expected;
  const a = before.packet.companies[0],
    b = after.packet.companies[0];
  const prior = a.decisions[lead],
    next = b.decisions[lead];
  const ran = (t: Trial, role: string) =>
    t.paths.includes("each/item:" + a.accountId + "/assign/" + role);
  return (
    a.accountId === b.accountId &&
    !!prior?.choice &&
    next?.choice === route &&
    prior.choice !== next.choice &&
    ran(before, initial) &&
    !ran(after, initial) &&
    !ran(before, revised) &&
    ran(after, revised) &&
    !!b.decisions[revised]?.choice &&
    prior.evidence.some((id) => a.facts.some((c) => c.id === id)) &&
    next.evidence.some((id) => b.counterevidence.some((c) => c.id === id)) &&
    prior.nextCheck !== next.nextCheck
  );
}
test.each(assignments)(
  "a controlled passage change in $lead reaches the expected second specialist with checked evidence, never on wording alone",
  async (expected) => {
    const { brief, lead, initial, revised, skill } = expected;
    const before = await exercise(brief, false, "skills");
    const after = await exercise(brief, true, "skills");
    expect(before.proposal.preview).toEqual(after.proposal.preview);
    expect(before.proposal.proposal.subgraphs).toEqual(
      after.proposal.proposal.subgraphs,
    );
    expect(before.proposal.marketReview?.roles.map((r) => r.step)).toEqual([
      lead,
      initial,
      revised,
    ]);
    expect(before.proposal.marketReview?.roles[0]).toMatchObject({
      skills: expect.arrayContaining([skill]),
      site: brief.site,
      goal: brief.question,
      inputs: [{ name: "company", type: "company", required: true }],
      handoffs: [
        { targets: [{ node: initial, port: "company" }] },
        { port: expected.route, targets: [{ node: revised, port: "company" }] },
        { port: "unknown", targets: [{ node: "output", port: "result" }] },
      ],
      spendingLimitCents: 10,
    });
    expect(actionChange(before, after, expected)).toBe(true);
    expect(after.packet.companies[0].decisions[lead].nextCheck).toBe(
      brief.alternative,
    );
    for (const row of [before, after]) {
      for (const company of row.packet.companies.slice(1)) {
        expect(company.decisions[lead].choice).toBeNull();
        expect(company.decisions[revised]).toBeUndefined();
        expect(company.decisions[initial]).toBeUndefined();
      }
    }
    const rephrased = structuredClone(before.packet);
    rephrased.companies[0].decisions[lead].nextCheck = brief.alternative;
    rephrased.companies[0].decisions[lead].reason =
      "A different description of the same observation.";
    expect(
      actionChange(before, { ...before, packet: rephrased }, expected),
    ).toBe(false);
    expect(
      actionChange(before, { ...after, paths: before.paths }, expected),
    ).toBe(false);
    const uncited = structuredClone(after.packet);
    uncited.companies[0].decisions[lead].evidence = [];
    expect(actionChange(before, { ...after, packet: uncited }, expected)).toBe(
      false,
    );
  },
  30000,
);
