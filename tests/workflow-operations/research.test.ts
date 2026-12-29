import { shown } from "../../lib/workflow-operations/function";
import { digest } from "../../lib/workflow/json";
import { agentHandoffs } from "../../app/components/graph-studio/agent-handoffs";
import { researchModelKey } from "../../lib/workflow-operations/dependencies";
import { researchModelRefs } from "../../lib/workflow-operations/models";
import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import {
  plannerPolicy,
  type PlannerModel,
} from "../../lib/agents/source-planner";
import { newSource } from "../../lib/ingest/plan";
import { Ingest } from "../../lib/ingest/store";
import { agentVersion, type ResearchModel } from "../../lib/research";
import { Store } from "../../lib/store";
import {
  createOperationCatalog,
  decisionInstructions,
  decisionVersionHash,
  type DecisionModel,
  type OperationDependencies,
} from "../../lib/workflow-operations";
import { sha256 } from "../../lib/research/passages";
import { fixture } from "../registry/fixture";
import { harness } from "./harness";
import { buildManifest } from "../../lib/workflow/manifest";
import { starterGraphs } from "../../lib/workflow-templates";

const market = {
  name: "Advisers",
  question: "Who fits?",
  jurisdiction: "GB",
  industries: ["64191"],
};
const sentence = "Our analysts prepare 40 target lists each week.";

async function saved(
  dependencies: OperationDependencies = {},
  webText = sentence,
  anotherPage?: string,
) {
  const store = fixture();
  store.ingest.event(store.run, null, "Run started", {
    connectors: { registry1: 1, web: 1 },
    allowed: ["registry1", "web"],
  });
  store.document(
    "00000001",
    JSON.stringify({
      company_number: "00000001",
      company_name: "Alder Search",
      company_status: "active",
    }),
  );
  store.document("00000001", webText, "web");
  if (anotherPage) store.document("00000001", anotherPage, "web");
  store.document(null, "No number here.", "web", undefined, {
    name: "Unnamed site",
  });
  const studio = harness(
    createOperationCatalog({ ingest: store.ingest, ...dependencies }),
  );
  const run = {
    market,
    run: store.run,
    version: store.version,
    status: "partial",
    coverage: [
      {
        source: "registry1",
        query: "registry",
        status: "complete",
        returned: 1,
        total: 1,
        issue: null,
      },
    ],
  };
  const list = await studio.emit("companies-from-sources", { run });
  const held = await studio.emit("resolve-identity", { companies: list.value });
  const reviewed = await studio.emit(
    "review-identity",
    { identities: held.value },
    {},
    { decision: { choice: "linkExactNumbers", note: "" } },
  );
  const cohort = await studio.emit("freeze-cohort", {
    identities: reviewed.value,
  });
  const [company] = cohort.value.members;
  return { store, studio, list, held, cohort, company };
}
const schedule = (sourceId: string, kind: string, family: string) => ({
  schedule: {
    sourceId,
    kind,
    family,
    sourceRevision: 1,
    connectorRevision: 1,
    maxPages: 2,
    pageSize: 5,
    attempts: 1,
    timeoutMs: 1000,
  },
  purpose: "Company research",
  query: "Saved pages",
  termsRef: "public",
  retentionDays: 365,
});
const sources = [
  schedule("registry1", "registry", "profile"),
  schedule("web", "website", "website"),
];

it("turns saved evidence into companies and enriches from the same evidence", async () => {
  const { list, held, company, studio } = await saved();
  expect(list.value.listings).toHaveLength(3);
  expect(held.port).toBe("unknown");
  expect(company.documents).toHaveLength(2);
  const result = await studio.emit("enrich-company", { company }, { sources });
  expect(result.port).toBe("enriched");
  expect(result.value.observations).toMatchObject([
    { family: "profile", value: { name: "Alder Search" } },
    { family: "website" },
  ]);
  // Only references leave the evidence store, never the page.
  expect(JSON.stringify(result.value)).not.toContain(sentence);
  // The site branch was capped, so its absence stays unknown.
  expect(result.value.sources).toMatchObject([
    { coverage: "complete" },
    { coverage: "limited" },
  ]);
  const calls = studio.calls.length;
  const again = await studio.emit("enrich-company", { company }, { sources });
  expect(again.value).toEqual(result.value);
  expect(studio.calls).toHaveLength(calls);
});

it("isolates one failed connector and surfaces a stopped runtime call", async () => {
  const failed = await saved({
    enrichmentReaders: new Map([
      [
        "web",
        async () => ({
          sourceRun: "web",
          status: "failed" as const,
          exhausted: false,
          next: null,
          requests: 1,
          costMicros: 0,
          items: [],
        }),
      ],
    ]),
  });
  const result = await failed.studio.emit(
    "enrich-company",
    { company: failed.company },
    { sources },
  );
  expect(result.value.sources).toMatchObject([
    { state: "observed" },
    { state: "source unavailable" },
  ]);
  const lost = await saved({
    enrichmentReaders: new Map([
      [
        "web",
        async () => {
          throw Error("Connection lost");
        },
      ],
    ]),
  });
  await expect(
    lost.studio.run("enrich-company", { company: lost.company }, { sources }),
  ).rejects.toThrow("Connection lost");
});

const start = sentence.indexOf("Our");
const passage = {
  excerpt: sentence,
  locator: { start, end: start + sentence.length },
};
const claim = {
  state: "observed",
  applicability: "applicable",
  polarity: "affirmed",
  value: {
    kind: "work_volume",
    count: 40,
    unit: "target lists",
    period: "week",
    scope: "Alder Search",
  },
  eventTime: null,
  passage,
};
function research(
  role: "reader" | "verifier",
  output: object | (() => Promise<string>),
): ResearchModel & { complete: ReturnType<typeof vi.fn> } {
  return {
    version: agentVersion(role, role + "-model", "work_volume"),
    complete: vi.fn(async () =>
      typeof output === "function" ? output() : JSON.stringify(output),
    ),
  };
}
async function readMatching(
  webText: string,
  config: Record<string, unknown> = {},
  revision = 2,
  anotherPage?: string,
) {
  const reader = research("reader", claim);
  const { studio, company } = await saved(
    {
      researchModels: new Map([
        [researchModelKey(researchModelRefs.reader, "work_volume"), reader],
        [
          researchModelKey(researchModelRefs.verifier, "work_volume"),
          research("verifier", {}),
        ],
      ]),
    },
    webText,
    anotherPage,
  );
  const enriched = await studio.emit(
    "enrich-company",
    { company },
    { sources: [sources[1]] },
  );
  const result = await studio.emit(
    "read-facts",
    { company: enriched.value },
    {
      kind: "work_volume",
      passages: "matching",
      maxReads: 1,
      ...config,
    },
    { revision },
  );
  return { reader, result };
}

it("preserves the original research manifest and phrase order on pinned revision one", async () => {
  const definition = starterGraphs.find((g) => g.id === "research-company")!;
  const { operations } = buildManifest(
    [{ definition, revision: 1 }],
    createOperationCatalog(),
    {},
  );
  // Captured from the repository base cb66182 with the same dependency lock.
  expect(operations["research-company@1/read"]).toBe(
    "048fc9f53e225af74ce5779cfadfed4838a5a2b0cbd16d1e2adde41b6d594242",
  );
  expect(operations["research-company@1/verify"]).toBe(
    "68aeb74958c45aa9de4a2b5cdf9ef026a235c2c5e554a37b194daedb9d937538",
  );
  const page = "We use automated deal sourcing. We build target lists.";
  const { result } = await readMatching(page, {}, 1);
  expect(result.value.claims[0].focus.excerpt).toBe("We build target lists.");
  await expect(readMatching(page, { passages: "balanced" }, 1)).rejects.toThrow(
    /passages/,
  );
});

it("keeps both source records but reads identical boilerplate only once in balanced mode", async () => {
  const repeated = "We build target lists.";
  const { reader, result } = await readMatching(
    repeated,
    { passages: "balanced", maxReads: 3 },
    2,
    repeated + " Our analysts do the research.",
  );
  expect(result.value.observations).toHaveLength(2);
  expect(reader.complete).toHaveBeenCalledTimes(2);
  expect(
    result.value.claims.map(
      (c: { focus: { excerpt: string } }) => c.focus.excerpt,
    ),
  ).toEqual([repeated, "Our analysts do the research."]);
});

it("withholds a contradictory quote that the verifier could not see in its input window", async () => {
  const quote = "We build target lists.";
  const remote = "We have stopped producing lists.";
  const page = quote + " " + "aside ".repeat(70) + remote;
  const reader = research("reader", {
    ...claim,
    passage: { excerpt: quote, locator: { start: 0, end: quote.length } },
  });
  const verifier = research("verifier", {
    verdict: "contradicted",
    reason: "negation",
    passage: {
      excerpt: remote,
      locator: { start: page.indexOf(remote), end: page.length },
    },
    probabilities: { supported: 0, contradicted: 1, unknown: 0 },
  });
  const { studio, company } = await saved(
    {
      researchModels: new Map([
        [researchModelKey(researchModelRefs.reader, "work_volume"), reader],
        [researchModelKey(researchModelRefs.verifier, "work_volume"), verifier],
      ]),
    },
    page,
  );
  const enriched = await studio.emit(
    "enrich-company",
    { company },
    { sources: [sources[1]] },
  );
  const read = await studio.emit(
    "read-facts",
    { company: enriched.value },
    { kind: "work_volume", passages: "matching" },
    { revision: 2 },
  );
  const result = await studio.emit(
    "verify-facts",
    { company: read.value },
    {},
    { revision: 2 },
  );
  expect(verifier.complete).toHaveBeenCalledTimes(1);
  expect(verifier.complete.mock.calls[0][0].input).not.toContain(remote);
  expect(result.port).toBe("unknown");
  expect(result.value.claims[0].check).toMatchObject({
    reason: "outside_input",
    passage: null,
    proposalHash: null,
  });
});

it("balances the next distinct clue across both sides without changing existing multi-read graphs", async () => {
  const first = "We identify acquisition targets and build target lists.";
  const next = "Our analysts do the research.";
  const other = "We use automated deal sourcing.";
  const both = "We conduct AI-driven market research.";
  for (const { original, expected, mode = "balanced" } of [
    { original: [first, next, other], expected: [first, other, next] },
    {
      original: [first, next, other],
      expected: [first, next, other],
      mode: "matching",
    },
    { original: [both, next, other], expected: [both, next, other] },
    { original: [other, first, next], expected: [other, first, next] },
  ]) {
    const text = "🏢 " + original.join(" ");
    const { reader, result } = await readMatching(text, {
      passages: mode,
      maxReads: 3,
    });
    expect(reader.complete).toHaveBeenCalledTimes(3);
    const focuses = reader.complete.mock.calls.map(
      ([call]) => JSON.parse(call.input).document.focus,
    );
    expect(focuses.map((f) => f.excerpt.trim().replace(/^🏢 /, ""))).toEqual(
      expected,
    );
    for (const { locator, excerpt } of focuses)
      expect(Array.from(text).slice(locator.start, locator.end).join("")).toBe(
        excerpt,
      );
    expect(result.value.claims).toHaveLength(3);
  }
});

it("skips absent, clipped or ambiguous passage matches without a model call", async () => {
  for (const page of [
    sentence,
    "payroll ".repeat(80) + "build target lists.",
    "We build target lists. We build target lists.",
  ]) {
    const { reader, result } = await readMatching(page);
    expect(reader.complete).not.toHaveBeenCalled();
    expect(result.port).toBe("unknown");
    expect(result.value.claims).toEqual([]);
  }
});

it("reads alternatives in document order and rejects a neighboring citation", async () => {
  const against = "We use automated deal sourcing.";
  const { reader, result } = await readMatching(
    sentence + " " + against + " We build target lists.",
  );
  expect(reader.complete).toHaveBeenCalledTimes(1);
  const input = JSON.parse(reader.complete.mock.calls[0][0].input);
  expect(input.document.focus.excerpt).toBe(against);
  expect(result.port).toBe("unknown");
  expect(result.value.claims[0].focus.excerpt).toBe(against);
  expect(result.value.claims[0].status).not.toBe("proposed");
});

async function facts(verdict: "supported" | "contradicted") {
  const reader = research("reader", claim);
  const verifier = research("verifier", {
    verdict,
    reason: verdict === "supported" ? "entailed" : "negation",
    passage,
    probabilities: {
      supported: verdict === "supported" ? 0.9 : 0.05,
      contradicted: verdict === "supported" ? 0.05 : 0.9,
      unknown: 0.05,
    },
  });
  const context = await saved({
    researchModels: new Map([
      [researchModelKey(researchModelRefs.reader, "work_volume"), reader],
      [researchModelKey(researchModelRefs.verifier, "work_volume"), verifier],
    ]),
  });
  const { studio, company } = context;
  const enriched = await studio.emit(
    "enrich-company",
    { company },
    { sources: [sources[1]] },
  );
  const read = await studio.emit(
    "read-facts",
    { company: enriched.value },
    { kind: "work_volume" },
  );
  const checked = await studio.emit("verify-facts", { company: read.value });
  return { ...context, reader, verifier, enriched, read, checked };
}

it("reads and independently verifies a fact, then packages it for review", async () => {
  const { studio, cohort, read, checked, reader, verifier } =
    await facts("supported");
  expect(read.port).toBe("read");
  expect(read.value.claims).toMatchObject([{ status: "proposed" }]);
  expect(checked.port).toBe("supported");
  await studio.emit("verify-facts", { company: read.value });
  expect(reader.complete).toHaveBeenCalledTimes(1);
  expect(verifier.complete).toHaveBeenCalledTimes(1);

  // Functions still see the quote after enrichment replaces the observations.
  expect(
    shown("company", { ...checked.value, observations: [] }),
  ).toMatchObject({
    facts: [{ evidence: [{ quote: expect.any(String) }] }],
  });

  const enriched = { ...cohort.value, members: [checked.value] };
  const wait = await studio.run("review-packet", { cohort: enriched });
  expect(wait).toMatchObject({
    type: "wait",
    payload: { companies: [{ facts: [{ status: "supported" }] }] },
  });
  const packet = await studio.emit(
    "review-packet",
    { cohort: enriched },
    {},
    {
      decision: { choice: "approved", note: "Checked" },
    },
  );
  expect(packet).toMatchObject({
    port: "approved",
    value: { note: "Checked" },
  });
});

it("a reread under the same claim ID cannot relabel an earlier specialist handoff", async () => {
  const { studio, cohort, checked } = await facts("supported");
  const [claim] = checked.value.claims;
  const decision = {
    agent: "eve:fixture@" + "b".repeat(64),
    reason: "See the checked quote.",
    choice: "research",
    unknown: "Volume is uncertain.",
    nextCheck: "Confirm with the operator.",
    evidence: [claim.id],
    evidenceDigests: { [claim.id]: digest(claim) },
  };
  const review = async (claims: typeof checked.value.claims) => {
    const member = {
      ...checked.value,
      claims,
      decisions: { analyst: decision },
    };
    const packet = await studio.emit(
      "review-packet",
      { cohort: { ...cohort.value, members: [member] } },
      {},
      { decision: { choice: "approved", note: "Checked" } },
    );
    return packet.value;
  };
  const first = await review([claim]);
  expect(first.companies[0].decisions.analyst.choice).toBe("research");
  expect(agentHandoffs(first)).toMatchObject([{ route: "research" }]);
  const replacement = {
    ...claim,
    check: {
      ...(claim.check as object),
      passage: {
        ...(claim.check as { passage: object }).passage,
        excerpt: "Another finding on the same page.",
      },
    },
  };
  for (const claims of [[replacement], [claim, replacement], []]) {
    const stale = structuredClone(first);
    stale.companies[0].facts = claims;
    expect(agentHandoffs(stale)).toEqual([]);
    const changed = await review(claims);
    const row = changed.companies[0];
    expect(row.decisions.analyst).toMatchObject({ choice: null, evidence: [] });
    expect(row.unknowns).toContainEqual(
      expect.stringMatching(/analyst: .*evidence/i),
    );
    expect(agentHandoffs(changed)).toMatchObject([
      { specialist: "analyst", route: null, citations: [] },
    ]);
    expect(changed.id).not.toBe(first.id);
  }
  expect(first.companies[0].decisions.analyst).toEqual(decision);
  const reread = await studio.emit(
    "read-facts",
    { company: { ...checked.value, decisions: { analyst: decision } } },
    { kind: "work_volume" },
  );
  expect(reread.value.claims[0].id).toBe(claim.id);
  expect(reread.value.decisions.analyst).toMatchObject({
    choice: null,
    evidence: [],
  });
});

it("keeps contradictions out of packet facts", async () => {
  const { studio, cohort, checked } = await facts("contradicted");
  expect(checked.port).toBe("contradicted");
  const wait = await studio.run("review-packet", {
    cohort: { ...cohort.value, members: [checked.value] },
  });
  expect(wait).toMatchObject({
    payload: {
      companies: [{ facts: [], counterevidence: [{ status: "contradicted" }] }],
    },
  });
});

it("surfaces a lost model call instead of recording an abstention", async () => {
  const reader = research("reader", async () => {
    throw Error("Lost reply");
  });
  const { studio, company } = await saved({
    researchModels: new Map([
      [researchModelKey(researchModelRefs.reader, "work_volume"), reader],
      [
        researchModelKey(researchModelRefs.verifier, "work_volume"),
        research("verifier", {}),
      ],
    ]),
  });
  const enriched = await studio.emit(
    "enrich-company",
    { company },
    { sources: [sources[1]] },
  );
  await expect(
    studio.run(
      "read-facts",
      { company: enriched.value },
      { kind: "work_volume" },
    ),
  ).rejects.toThrow("Lost reply");
});

const verified = {
  id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  kind: "service_offering",
  documentId: 1,
  cutoffAt: "2026-01-01T00:00:00.000Z",
  focus: null,
  reader: "reader",
  verifier: "verifier",
  status: "supported",
  value: { workflow: "Finds acquisition targets" },
  fact: null,
  check: null,
};

type Answer = {
  choice: string | null;
  probabilities: Record<string, number> | null;
};
function decisionAgent(answer: Answer) {
  const version = {
    agent: "jev",
    model: "fixture",
    revision: 1,
    instructionsHash: sha256(JSON.stringify(decisionInstructions)),
    tools: [] as [],
    maxInputBytes: 16000,
    maxCostMicros: 500,
    timeoutMs: 1000,
  };
  const model: DecisionModel = {
    version,
    complete: vi.fn(async () => ({
      ...answer,
      costMicros: 100,
      receipt: "r1",
    })),
  };
  return { model, hash: decisionVersionHash(version) };
}

it("routes a bounded agent's choice only above the configured probability", async () => {
  const ask = async (answer: Answer, config = {}) => {
    const { model, hash } = decisionAgent(answer);
    const { studio, company } = await saved({
      decisionModels: new Map([[hash, model]]),
    });
    const result = await studio.emit(
      "decide-company",
      { company: { ...company, claims: [verified] } },
      { versionHash: hash, ...config },
    );
    return { ...result, model };
  };
  const fits = (p: number): Answer => ({
    choice: "fits",
    probabilities: { fits: p, doesNotFit: 0, unknown: 1 - p },
  });
  const good = await ask(fits(0.8));
  expect(good).toMatchObject({
    port: "fits",
    value: {
      decisions: {
        fit: {
          choice: "fits",
          reason: "Probability 0.8 for fits; 0.8 required",
          evidence: [],
        },
      },
    },
  });
  expect(good.model.complete).toHaveBeenCalledWith(
    expect.objectContaining({
      options: expect.objectContaining({ unknown: expect.any(String) }),
    }),
  );
  expect((await ask(fits(0.79))).port).toBe("unknown");
  expect((await ask(fits(0.8), { minProbability: 0.9 })).port).toBe("unknown");
  const invalid: Answer[] = [
    { choice: null, probabilities: null },
    { choice: "fits", probabilities: null },
    { choice: "sendEmail", probabilities: { sendEmail: 1 } },
    {
      choice: "toString",
      probabilities: Object.fromEntries([["toString", 1]]),
    },
    { choice: "unknown", probabilities: { unknown: 0.95 } },
    { choice: "fits", probabilities: { fits: 7 } },
  ];
  for (const bad of invalid) expect((await ask(bad)).port).toBe("unknown");
});

it("never asks an agent to decide from unverified evidence", async () => {
  const { model, hash } = decisionAgent({
    choice: "fits",
    probabilities: { fits: 1 },
  });
  const { studio, company } = await saved({
    decisionModels: new Map([[hash, model]]),
  });
  const enriched = await studio.emit(
    "enrich-company",
    { company },
    { sources },
  );
  expect(enriched.value.observations.length).toBeGreaterThan(0);
  const ask = (claims: object[]) =>
    studio.emit(
      "decide-company",
      { company: { ...enriched.value, claims } },
      { versionHash: hash },
    );
  const proposed = { ...verified, id: "b".repeat(64), status: "proposed" };
  expect(await ask([proposed])).toMatchObject({
    port: "unknown",
    value: {
      decisions: { fit: { choice: null, reason: "No verified facts" } },
    },
  });
  expect(model.complete).not.toHaveBeenCalled();
  expect((await ask([proposed, verified])).port).toBe("fits");
  const [{ evidence }] = vi.mocked(model.complete).mock.calls[0];
  expect((evidence as { id: string }[]).map((e) => e.id)).toEqual([
    "company",
    verified.id,
  ]);
});

it("refuses an agent that is missing or not the pinned version", async () => {
  const { model, hash } = decisionAgent({ choice: null, probabilities: null });
  const { studio, company } = await saved({
    decisionModels: new Map([
      [hash, { ...model, version: { ...model.version, revision: 2 } }],
    ]),
  });
  await expect(
    studio.run("decide-company", { company }, { versionHash: hash }),
  ).rejects.toThrow("not the pinned version");
  await expect(
    studio.run("decide-company", { company }, { versionHash: "0".repeat(64) }),
  ).rejects.toThrow("Not connected");
  expect(model.complete).not.toHaveBeenCalled();
});

it("accepts an agent step saved before prompts were editable", () => {
  const { config, defaultConfig } =
    createOperationCatalog().get("decide-company@1")!;
  const { prompt, ...saved } = defaultConfig as Record<string, unknown>;
  expect(config.parse(saved)).toMatchObject({ prompt });
});

it("routes a company by the first known case and stops at an unknown one", async () => {
  const { studio, company } = await saved();
  const route = (first: object) =>
    studio.emit(
      "route-company",
      { company },
      {
        cases: [
          { route: "first", when: first },
          {
            route: "active",
            when: { field: "company.status", op: "equals", value: "active" },
          },
        ],
        otherwise: "other",
      },
    );
  const name = (value: string) => ({
    field: "company.name",
    op: "equals",
    value,
  });
  expect((await route(name("Alder Search"))).port).toBe("first");
  expect((await route(name("Other"))).port).toBe("active");
  const unknown = await route({ field: "facts.jobs.title", op: "present" });
  expect(unknown.port).toBe("unknown");
  expect(unknown.value.decisions.segment.choice).toBeNull();
});

it("holds for a person and emits only a configured route", async () => {
  const { studio, cohort } = await saved();
  const inputs = { value: cohort.value };
  expect(await studio.run("ask-person", inputs)).toMatchObject({
    type: "wait",
    choices: ["approved", "rejected", "unknown"],
  });
  const answer = (choice: string) =>
    studio.emit("ask-person", inputs, {}, { decision: { choice, note: "" } });
  expect(await answer("approved")).toMatchObject({
    port: "approved",
    value: cohort.value,
  });
  await expect(answer("other")).rejects.toThrow("Unknown decision");
});

it("accepts only relevant events with the required fields", async () => {
  const studio = harness(createOperationCatalog());
  const event = {
    id: "e1",
    type: "filing",
    source: "register",
    occurredAt: "2026-05-30T00:00:00Z",
    observedAt: "2026-05-31T00:00:00Z",
    payload: { number: "00000001" },
  };
  const port = async (patch: object, config: object) =>
    (
      await studio.emit(
        "receive-event",
        { event: { ...event, ...patch } },
        { type: "filing", requiredFields: ["number"], ...config },
      )
    ).port;
  expect(await port({}, {})).toBe("accepted");
  expect(await port({ type: "news" }, {})).toBe("ignored");
  expect(await port({}, { maxAgeDays: 1 })).toBe("ignored");
  expect(await port({ payload: {} }, {})).toBe("unknown");
});

it("measures, tests and samples with a fixed seed and stated missing data", async () => {
  const { studio, cohort, company } = await saved();
  const members = Array.from({ length: 40 }, (_, i) => ({
    ...company,
    accountId: "GB:" + String(i).padStart(8, "0"),
    row: {
      ...company.row,
      region: i < 20 ? "London" : "Leeds",
      status: i < 2 ? "" : i < 20 || i > 36 ? "active" : "dissolved",
    },
  }));
  const inputs = { cohort: { ...cohort.value, members } };
  const active = { field: "company.status", op: "equals", value: "active" };
  const measured = await studio.emit("measure-signal", inputs, {
    when: active,
  });
  expect(measured).toMatchObject({
    port: "measured",
    value: {
      companies: 40,
      known: 38,
      unknown: 2,
      results: { matching: 21, share: 0.552632, lowest: 0.525, highest: 0.575 },
      interval: [0.397063, 0.698536],
    },
  });
  const config = {
    signal: { field: "company.region", op: "equals", value: "London" },
    outcome: active,
    permutations: 500,
  };
  const tested = await studio.emit("test-signal", inputs, config);
  expect(tested.value.results).toMatchObject({
    withSignal: 18,
    withoutSignal: 20,
    outcomeWithSignal: 1,
    outcomeWithoutSignal: 0.15,
  });
  expect(tested.value.results.pValue).toBeLessThan(0.01);
  expect((await studio.emit("test-signal", inputs, config)).value).toEqual(
    tested.value,
  );
  const few = await studio.emit("test-signal", inputs, {
    ...config,
    minPerGroup: 30,
  });
  expect(few).toMatchObject({
    port: "unknown",
    value: { results: { pValue: null } },
  });

  const part = async (part: string) =>
    (
      await studio.emit("sample-cohort", inputs, { share: 0.25, part })
    ).value.members.map((m: { accountId: string }) => m.accountId);
  const [sample, rest] = [await part("sample"), await part("rest")];
  expect(sample).toHaveLength(10);
  expect(new Set([...sample, ...rest]).size).toBe(40);
});

it("turns an approved proposal into bounded sources", async () => {
  const version = {
    ...plannerPolicy,
    tools: ["catalog.read"],
    id: "planner-1",
    model: "local-test",
    maxContextBytes: 16000,
    maxOutputTokens: 500,
    maxCostUsdCents: 2,
    deadlineMs: 1000,
  };
  const plannerModel: PlannerModel = vi.fn(async () => ({
    model: "local-test",
    receiptId: "r1",
    costUsdCents: 1,
    json: JSON.stringify({
      items: [
        {
          sourceId: "search1",
          sourceRevision: 1,
          expectedFields: ["services"],
          queries: [{ text: "analyst research", stance: "for" }],
          predictedCoverageGain: null,
          stopAfterRequests: 6,
        },
      ],
    }),
  }));
  const studio = harness(createOperationCatalog({ plannerModel }));
  const proposal = await studio.emit(
    "plan-sources",
    { market },
    {
      clues: ["analyst research"],
      against: ["automated sourcing"],
      budget: { maxRequests: 8, maxUsdCents: 0 },
      agentVersion: version,
      catalog: [
        {
          source: newSource("search", []),
          sourceRevision: 1,
          connectorRevision: 1,
          purpose: "company_research",
          fields: ["services"],
          termsRef: "terms",
          rights: "cleared",
          priceRange: [0, 0],
        },
      ],
    },
  );
  expect(proposal.port).toBe("proposed");
  const inputs = { proposal: proposal.value };
  const decide = (choice: string, value = inputs) =>
    studio.emit(
      "approve-sources",
      value,
      {},
      {
        decision: { choice, note: "" },
      },
    );
  expect(await studio.run("approve-sources", inputs)).toMatchObject({
    type: "wait",
  });
  const approved = await decide("approved");
  expect(approved.value.plan.sources).toMatchObject([
    { queries: ["automated sourcing", "analyst research"], read: 1 },
  ]);
  expect((await decide("rejected")).port).toBe("rejected");
  const changed = structuredClone(inputs);
  changed.proposal.proposal.items[0].stopAfterRequests = 100;
  await expect(decide("approved", changed)).rejects.toThrow("Changed proposal");
});

it("collects a named site once into the durable evidence store", async () => {
  let requests = 0;
  const server = createServer((request, response) => {
    requests++;
    const robots = request.url === "/robots.txt";
    response.writeHead(200, {
      "Content-Type": robots ? "text/plain" : "text/html",
    });
    response.end(
      robots
        ? "User-agent: *\nAllow: /"
        : "<p>Fixture Advisory Ltd. Company number 00123456.</p>",
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing port");
  const origin = "http://127.0.0.1:" + address.port;
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", origin);
  const store = new Store(":memory:");
  try {
    const ingest = new Ingest(store);
    const studio = harness(
      createOperationCatalog({
        ingest,
        driveSources: (run, signal) => ingest.drive(run, signal),
      }),
    );
    const defined = await studio.emit(
      "define-sources",
      { market },
      {
        clues: ["advisory"],
        sources: [
          {
            id: "site",
            kind: "website",
            seeds: [origin + "/"],
            path: "/",
            pages: 1,
            depth: 0,
          },
        ],
      },
    );
    const run = await studio.emit("collect-sources", {
      sources: defined.value,
    });
    expect(run.value.status).toBe("complete");
    const total = requests;
    await studio.emit("collect-sources", { sources: defined.value });
    expect(requests).toBe(total);
    const list = await studio.emit("companies-from-sources", {
      run: run.value,
    });
    expect(list.value.listings).toMatchObject([
      { basis: "asserted", row: { registration_number: "00123456" } },
    ]);
  } finally {
    store.db.close();
    server.close();
    vi.unstubAllEnvs();
  }
});

it("rejects altered saved evidence", async () => {
  const { studio, store, company } = await saved();
  store.store.db.exec("drop trigger ingest_documents_update");
  store.store.write("update ingest_documents set text='changed'");
  await expect(
    studio.run("enrich-company", { company }, { sources }),
  ).rejects.toThrow("altered saved evidence");
});
