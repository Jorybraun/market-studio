import { snapshotIssue, locatePassage } from "../../lib/research/passages";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  fitsWorkflowCheck,
  workflowProposal,
  workflowVerdict,
} from "../../lib/research/local";
import type { DocumentDetail } from "../../lib/ingest/plan";
import {
  agentVersion,
  readerSchema,
  resolvePassage,
  type FactKind,
  type FactValue,
  type ResearchInput,
} from "../../lib/research";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const statement = "On 2026-01-01, Finch did not process 40 targets per week.";
const observed = "2026-02-01T00:00:00.000Z";
const volume = {
  kind: "work_volume",
  count: 40,
  unit: "targets",
  period: "week",
  scope: "Finch",
} as const;

function fixture(
  text = statement,
  kind: FactKind = "work_volume",
): ResearchInput {
  const document: DocumentDetail = {
    id: 12,
    source: "site",
    kind: "page",
    publisher: "Finch",
    url: "https://finch.example/news",
    title: "News",
    dated: null,
    dateBasis: null,
    observed,
    change: "new",
    hash: hash("<p>" + text + "</p>"),
    origin: "fixture",
    mentions: [],
    text,
    raw: "private-preview",
    receipt: { request: "private-receipt" },
  };
  return {
    accountId: "GB:00000001",
    accountName: "Finch",
    claimId: "c1",
    cutoffAt: observed,
    snapshot: {
      document,
      run: 1,
      receiptId: "r1",
      connectorRevision: 2,
      sourceRevision: 3,
      normalizationVersion: 1,
      textHash: hash(text),
      coverage: "complete",
      permitted: true,
    },
    definition: { kind, revision: 1 },
    readerVersion: agentVersion("reader", "reader-fixture", kind),
    verifierVersion: agentVersion("verifier", "verifier-fixture", kind),
  };
}

function passage(excerpt: string, start = 0) {
  return {
    excerpt,
    locator: { start, end: start + Array.from(excerpt).length },
  };
}

const claim = {
  state: "observed",
  applicability: "applicable",
  polarity: "negated",
  value: volume,
  eventTime: "2026-01-01",
  passage: passage(statement),
};

const sentence = "Our team checks customs declarations.";
const selected = passage(sentence);
it.each([
  "Our team no longer checks customs declarations.",
  "Our team cannot check customs declarations.",
])("locates counterevidence separately: %s", (conflict) => {
  expect(
    workflowProposal(passage(conflict), {
      actor: "Our team",
      action: conflict.slice(9, -1),
    }).state,
  ).toBe("unknown");
  const context = { text: sentence + " 🔍 " + conflict, offset: 32 };
  const verdict = {
    verdict: "contradicted",
    supported: 0,
    contradicted: 95,
    unknown: 5,
    conflict,
  };
  const quote = passage(sentence, context.offset);
  expect(workflowVerdict(quote, verdict, context).passage).toEqual(
    passage(conflict, context.offset + sentence.length + 3),
  );
  for (const bad of [undefined, sentence, "We never do this."])
    expect(() =>
      workflowVerdict(quote, { ...verdict, conflict: bad }, context),
    ).toThrow();
});
it("budgets the verifier only when the reader can propose a step", () => {
  const fits = (quote: string) =>
    fitsWorkflowCheck("firm.example", "firm.example", quote, quote);
  const quote =
    "Our team checks customs declarations for " + "貨".repeat(225) + ".";
  expect(fits(quote)).toBe(false);
  expect(fits(quote.replace("checks", "never checks"))).toBe(true);
  expect(fits(quote.replace("checks", "may check"))).toBe(true);
  expect(fits("No " + "貨".repeat(500))).toBe(false);
});

const step = { actor: "Our team", action: "checks customs declarations" };

it("abstains rather than dropping a qualifier, object or negation", () => {
  for (const quote of [
    "Our team never checks customs declarations.",
    "Our team checks customs declarations if requested.",
    "Our team checks customs declarations each day.",
  ])
    expect(workflowProposal(passage(quote), step).state).toBe("unknown");
  expect(workflowProposal(selected, { ...step, action: "checks" }).state).toBe(
    "unknown",
  );
  expect(workflowProposal(selected, step)).toMatchObject({
    state: "observed",
    value: { ...step, mode: "unspecified" },
  });
});

it("passage_unicode_duplicate_recovery", () => {
  const { snapshot, cutoffAt, claimId } = fixture("𐐀 No.\nNo.\nX");
  const resolve = (start: number) =>
    resolvePassage(snapshot, cutoffAt, claimId, passage("No.", start));
  expect(resolve(7)).toEqual({ status: "unknown", code: "quote_mismatch" });
  for (const start of [-1, 0.5, 9, Number.MAX_SAFE_INTEGER]) {
    expect(resolve(start)).toEqual({ status: "unknown", code: "invalid_span" });
  }
  const second = resolve(6);
  expect(second).toMatchObject({ status: "resolved", ref: passage("No.", 6) });
  expect(resolve(6)).toEqual(second);
});

it("requires definition-specific fields and retains explicit zero and date precision", () => {
  const values: FactValue[] = [
    { ...volume, count: 0 },
    {
      kind: "workflow_step",
      actor: "team",
      input: "file",
      action: "copy",
      tool: null,
      output: null,
      mode: "manual",
    },
    {
      kind: "service_offering",
      workflow: "research",
      client: "buyers",
      promisedOutput: "list",
    },
    {
      kind: "staffing_role",
      role: "analyst",
      team: null,
      duties: ["map firms"],
      skills: null,
      date: null,
    },
    { kind: "change_event", type: "merger", subject: "Finch", eventDate: null },
    {
      kind: "existing_solution",
      system: "CRM",
      use: "logging",
      evidence: "uses CRM",
      date: null,
    },
    {
      kind: "pain_statement",
      speakerRole: "manager",
      statement: "It takes hours.",
      date: null,
    },
  ];
  for (const value of values) {
    const schema = readerSchema(value.kind);
    const proposal = { ...claim, value, eventTime: null };
    expect(schema.parse(proposal)).toEqual(proposal);
    expect(
      schema.safeParse({ ...proposal, value: { kind: value.kind } }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ ...proposal, eventTime: "2026-02-30" }).success,
    ).toBe(false);
  }
  expect(
    readerSchema("change_event").safeParse({ ...claim, value: values[4] })
      .success,
  ).toBe(false);
});

it("passage_pinned_hash", () => {
  const { snapshot, cutoffAt } = fixture();
  expect(snapshotIssue(snapshot, cutoffAt)).toBeNull();
  expect(
    snapshotIssue(
      { ...snapshot, document: { ...snapshot.document, text: "Changed" } },
      cutoffAt,
    ),
  ).toBe("snapshot_mismatch");
  expect(snapshotIssue({ ...snapshot, permitted: false }, cutoffAt)).toBe(
    "source_unavailable",
  );
  expect(
    snapshotIssue(
      { ...snapshot, document: { ...snapshot.document, receipt: null } },
      cutoffAt,
    ),
  ).toBe("unavailable");
  expect(snapshotIssue(snapshot, "2026-01-31T23:59:59.999Z")).toBe("late");
});
it("places a unique exact quote but never repairs its words", () => {
  const quote = passage(sentence);
  const prefix = "🔍 Intro. ";
  expect(locatePassage(prefix + sentence, quote)).toEqual(
    passage(sentence, Array.from(prefix).length),
  );
  expect(locatePassage(prefix + sentence + sentence, quote)).toEqual(quote);
  expect(locatePassage("We do something else.", quote)).toEqual(quote);
});
