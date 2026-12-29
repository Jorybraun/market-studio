import { buildPacket } from "../../lib/workflow-operations/packet";
import { digest } from "../../lib/workflow/json";
import { agentHandoffs } from "../../app/components/graph-studio/agent-handoffs";
import { expect, it } from "vitest";
import {
  eveInput,
  permittedEveInput,
} from "../../lib/workflow-operations/eve-input";
import type { OperationContext } from "../../lib/workflow/contract";
import { portTypes } from "../../lib/workflow-operations/values";
const url = "https://archive.example/intake";
const page = "We rekey each condition report on receipt.";
const privateText = "SYNTHETIC_REVIEW_ONLY";
const against = "The signed report is now imported.";
const observedAt = "2026-02-02T00:00:00.000Z";
const accountId = "GB:07140000";
const claimId = "c".repeat(64);
const cutoffAt = "2026-02-04T00:00:00.000Z";
const company = portTypes.company.parse({
  accountId,
  row: { company_name: "Fictional Museum", private: privateText },
  identity: "register",
  documents: [1],
  reason: privateText,
  observations: [],
  sources: [],
  decisions: {
    other: {
      choice: "manual",
      agent: "legacy",
      reason: privateText,
      evidence: [],
    },
  },
  claims: [
    {
      id: claimId,
      documentId: 1,
      kind: "workflow_step",
      status: "contradicted",
      reader: "one",
      verifier: "two",
      focus: null,
      cutoffAt,
      fact: {
        proposal: { passage: { excerpt: page } },
        context: { source: { source: "archive.example", url, observedAt } },
      },
      value: { action: privateText },
      check: {
        verdict: "contradicted",
        context: {
          claimId,
          accountId,
          cutoffAt,
          readerVersion: { modelRef: "one" },
          verifierVersion: { modelRef: "two" },
          source: { url, receiptId: "sample" },
        },
        passage: {
          claimId,
          documentId: "1",
          receiptId: "sample",
          origin: "fixture",
          url,
          excerpt: against,
          observedAt,
          dated: "2026-02-01",
        },
      },
    },
  ],
});
const cohort = portTypes.cohort.parse({
  id: "a".repeat(64),
  input: "b".repeat(64),
  market: {
    name: "Fictional",
    question: "How are reports processed?",
    jurisdiction: "GB",
    industries: ["91020"],
  },
  rules: [],
  members: [company],
  excluded: [],
  held: [],
  coverage: [],
});
const signal = new AbortController().signal;
function syntheticContext(verified: boolean): OperationContext {
  return {
    runId: "example",
    seed: "0",
    asOf: cutoffAt,
    path: ["agent"],
    event: { type: "test", payload: null },
    signal,
    hasModelEvidence: async () => verified,
    async effect() {
      throw Error("Evidence projection must never dispatch an effect");
    },
  };
}

it.each([
  "company",
  "cohort",
  "Item<company>[]",
  "ItemResult<company>[]",
  "ItemResult<cohort>[]",
])(
  "the %s evidence view contains the verified counterexample and withholds raw notes, rejected quotes and failed item details",
  async (type) => {
    const value = type.includes("cohort") ? cohort : company;
    const item = type.startsWith("ItemResult")
      ? [
          { key: "target", status: "complete", value },
          {
            key: privateText,
            status: "failed",
            error: { message: privateText },
          },
        ]
      : type.startsWith("Item")
        ? [{ key: "target", value }]
        : value;
    const view = JSON.stringify(
      await eveInput(syntheticContext(true), type, item),
    );
    expect(view).toContain(against);
    expect(view).not.toContain(page);
    expect(view).not.toContain(privateText);
  },
);
it("unattested claims and connector errors stay out of the card evidence view", async () => {
  const context = syntheticContext(false);
  const view = JSON.stringify([
    await eveInput(context, "company", company),
    await eveInput(context, "documents", {
      tool: "read-page",
      request: { note: privateText },
      documents: [],
      total: null,
      problem: privateText,
    }),
  ]);
  expect(view).not.toContain(privateText);
  expect(view).not.toContain(against);
  expect(view).not.toContain(page);
});
it.each([
  "packet",
  "outreach",
  "outreach-report",
  "event",
  "Item<packet>[]",
  "ItemResult<outreach>[]",
])("an Eve card rejects private %s ports before a model call", async (type) => {
  expect(permittedEveInput(type)).toBe(false);
  await expect(
    eveInput(syntheticContext(false), type, { note: privateText }),
  ).rejects.toThrow("cannot be sent to Eve");
});

it("a reread under the same claim ID cannot relabel an earlier specialist handoff", () => {
  const [claim] = company.claims;
  const decision = {
    agent: "eve:review@" + "b".repeat(64),
    choice: "research",
    reason: "See the checked quote.",
    unknown: "Volume is uncertain.",
    nextCheck: "Confirm with the operator.",
    evidence: [claim.id],
    evidenceDigests: { [claim.id]: digest(claim) },
  };
  const packet = (claims: typeof company.claims) =>
    buildPacket(
      {
        ...cohort,
        members: [{ ...company, claims, decisions: { analyst: decision } }],
      },
      "",
    );
  const first = packet([claim]);
  expect(first.companies[0].facts).toEqual([]);
  expect(first.companies[0].counterevidence).toEqual([claim]);
  expect(agentHandoffs(first)).toMatchObject([{ route: "research" }]);
  const replacement = structuredClone(claim);
  (replacement.check as { passage: { excerpt: string } }).passage.excerpt =
    "A different finding on the same page.";
  for (const claims of [[replacement], [claim, replacement], []]) {
    const stale = structuredClone(first);
    stale.companies[0].counterevidence = claims;
    expect(agentHandoffs(stale)).toEqual([]);
    const changed = packet(claims);
    expect(changed.id).not.toBe(first.id);
    expect(changed.companies[0].decisions.analyst).toMatchObject({
      choice: null,
      evidence: [],
    });
    expect(changed.companies[0].unknowns).toContainEqual(
      expect.stringMatching(/analyst: .*evidence/i),
    );
    expect(agentHandoffs(changed)).toMatchObject([
      { specialist: "analyst", route: null, citations: [] },
    ]);
  }
});
