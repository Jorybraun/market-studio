import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Trace } from "../../app/components/graph-studio/Trace";
import type { RunSnapshot } from "../../app/components/graph-studio/model";
import { toJson } from "../../lib/workflow/json";
import { buildPacket } from "../../lib/workflow-operations/packet";
import {
  digest,
  market,
  portTypes,
  sealCohort,
  type Claim,
} from "../../lib/workflow-operations/values";

const observedAt = "2026-02-10T12:00:00.000Z";
const source = {
  url: "https://dairy.example/orders",
  publisher: "Fictional Dairy",
  dated: "2026-02-02",
  observedAt,
};

function claim(status: "supported" | "contradicted"): Claim {
  const excerpt =
    status === "supported"
      ? "Orders close at noon."
      : "The online portal is closed.";
  const passage = { excerpt, locator: { start: 0, end: excerpt.length } };
  return {
    id: digest(status),
    kind: "workflow_step",
    documentId: 1,
    cutoffAt: observedAt,
    focus: null,
    reader: "reader",
    verifier: "verifier",
    status,
    value: null,
    fact: {
      context: { source },
      proposal: {
        passage:
          status === "supported"
            ? passage
            : { excerpt: "Use our online portal." },
      },
    },
    check: { verdict: status, passage: { ...source, ...passage } },
  };
}

function display(claims: Claim[], reviewed = false) {
  const cohort = sealCohort({
    input: digest("input"),
    market: market.parse({
      name: "Ice cream suppliers",
      question: "How do orders arrive?",
      jurisdiction: "GB",
      industries: ["10520"],
    }),
    rules: [],
    members: [
      {
        accountId: "GB:00000001",
        row: { company_name: "Fictional Dairy" },
        identity: "register",
        documents: [1],
        reason: "In scope",
        observations: [],
        sources: [],
        claims,
        decisions: {},
      },
    ],
    held: [
      {
        accountId: "GB:00000002",
        name: "Milk Ltd",
        verdict: "unknown",
        rule: null,
        reason: "No register match",
        evidence: digest("held"),
      },
    ],
    excluded: [],
    coverage: [],
  });
  const payload = toJson(
    portTypes.packet.parse(buildPacket(cohort, reviewed ? "Private note" : "")),
  );
  const run: RunSnapshot = {
    id: "run",
    number: 1,
    graph: "plan",
    revision: 1,
    event: { id: "event", name: "Research" },
    state: reviewed ? "complete" : "held",
    grants: [],
    trace: [],
    data: [],
    holds: reviewed
      ? []
      : [
          {
            id: "hold",
            path: ["review"],
            attempt: 1,
            reason: "Review",
            choices: ["approved", "needsResearch", "rejected"],
            payload,
          },
        ],
    reviewedPackets: reviewed ? [{ choice: "needsResearch", payload }] : [],
  };
  return renderToStaticMarkup(
    createElement(Trace, {
      run,
      revisions: {},
      prefix: [],
      decide: async () => {},
      onShow: () => {},
    }),
  );
}

test("a packet shows the verifier's contrary passage with company IDs and separate source and observation dates", () => {
  const html = display([claim("supported"), claim("contradicted")]);
  expect(html).toContain("Companies to review");
  expect(html).toContain("GB:00000001");
  expect(html).toContain("GB:00000002");
  expect(html).toContain("Orders close at noon.");
  expect(html).toContain("Contradicted · workflow step");
  expect(html).toContain("The online portal is closed.");
  expect(html).not.toContain("Use our online portal.");
  expect(html).toContain('href="https://dairy.example/orders"');
  expect(html).toContain("Source dated 2026-02-02");
  expect(html).toContain("Observed 2026-02-10");
});

test("a missing verifier passage never falls back to the proposal or hides unrelated companies", () => {
  const html = display([{ ...claim("contradicted"), check: null }]);
  expect(html).toContain("Verifier passage unavailable");
  expect(html).not.toContain("Use our online portal.");
  expect(html).toContain("Milk Ltd");
  expect(html).toContain("No source coverage recorded");
});

test("a reviewed packet keeps the decision and evidence visible without actions or private notes", () => {
  const html = display([claim("contradicted")], true);
  expect(html).toContain("Reviewed research packet · needs research");
  expect(html).toContain("Reviewed companies");
  expect(html).toContain("The online portal is closed.");
  expect(html).not.toContain("Private note");
  expect(html).not.toMatch(/<button|<input/);
  expect(display([], true)).toContain("No checked evidence for this company");
});

test("unsafe citations stay unlinked and missing dates stay unknown", () => {
  const html = display([
    {
      ...claim("supported"),
      check: {
        verdict: "supported",
        passage: { excerpt: "A quote", url: "javascript:void(0)" },
      },
    },
  ]);
  expect(html).toContain("Source link unavailable");
  expect(html).toContain("Source date unknown");
  expect(html).toContain("Observation date unknown");
  expect(html).not.toContain("href=");
});
