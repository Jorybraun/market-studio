import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Trace } from "../../app/components/graph-studio/Trace";
import type {
  Hold,
  RunSnapshot,
} from "../../app/components/graph-studio/model";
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

function renderTrace(
  result: Pick<
    RunSnapshot,
    "state" | "holds" | "reviewedPackets" | "incomplete"
  > &
    Partial<Pick<RunSnapshot, "data">>,
) {
  const run: RunSnapshot = {
    id: "run",
    number: 1,
    graph: "plan",
    revision: 1,
    event: { id: "event", name: "Research" },
    grants: [],
    trace: [],
    data: [],
    ...result,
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

test("unreviewed and approved packets both flag a bot citation for an independent check", () => {
  const post = claim("supported");
  post.check = {
    verdict: "supported",
    passage: {
      ...source,
      url: "https://chatgpt.com/share/example",
      excerpt: "Unverified reply",
    },
  };
  for (const reviewed of [false, "approved"] as const) {
    const other = claim("contradicted");
    const markup = display([post, other], reviewed, {
      bot: {
        choice: "act",
        reason: "Recommendation quoting the post",
        agent: "test",
        evidence: [post.id],
      },
      site: {
        choice: "check",
        reason: "Check the official page",
        agent: "test",
        evidence: [other.id],
      },
    });
    expect(markup).not.toContain("Recommendation quoting the post");
    expect(markup).toContain("Check the official page");
    expect(markup).toContain("independent source");
    expect(markup).not.toContain("Unverified reply");
    expect(markup).toContain("The online portal is closed.");
  }
});

test("the trace hides records sourced from a social post but retains unrelated site observations", () => {
  const url = "https://x.com/example/status/123";
  const value = (text: string, href: string) => ({
    clue: {
      value: text,
      evidence: [{ url: href, observedAt, source: "page", quote: text }],
    },
  });
  const html = renderTrace({
    state: "complete",
    holds: [],
    data: [
      { path: ["lead"], port: "record", value: value("Raw bot text", url) },
      {
        path: ["scope"],
        port: "record",
        value: {
          scopeUrl: { value: url, evidence: [] },
          other: { value: "Do not render", evidence: [] },
        },
      },
      {
        path: ["site"],
        port: "record",
        value: value("Site passage", source.url),
      },
    ],
  });
  expect(html).toContain("independent source");
  expect(html).toContain("Site passage");
  expect(html).not.toMatch(/Raw bot text|Do not render|x\.com\/example/);
});

function render(hold: Hold, reviewed: boolean | "approved" = false) {
  return renderTrace({
    state: reviewed ? "complete" : "held",
    holds: reviewed ? [] : [hold],
    reviewedPackets: reviewed
      ? [
          {
            choice: reviewed === "approved" ? "approved" : "needsResearch",
            payload: hold.payload,
          },
        ]
      : [],
  });
}

function display(
  claims: Claim[],
  reviewed: boolean | "approved" = false,
  decisions: import("../../lib/workflow-operations/values").Company["decisions"] = {},
) {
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
        decisions,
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
  return render(
    {
      id: "hold",
      path: ["review"],
      attempt: 1,
      reason: "Review",
      choices: ["approved", "needsResearch", "rejected"],
      payload,
    },
    reviewed,
  );
}

test("identity review shows source rows and the basis of each possible match before a bulk decision", () => {
  const html = render({
    id: "identity",
    path: ["find", "check"],
    attempt: 1,
    reason: "2 rows have no confirmed company",
    choices: ["linkExactNumbers", "acceptSuppliedNumbers", "leaveUnresolved"],
    payload: {
      unresolved: [
        {
          id: "row1",
          revision: 1,
          reason: "unverified",
          row: {
            company_name: "Fictional Dairy",
            registration_number: "00000001",
            observed_at: observedAt,
            source_ref: source.url,
          },
          candidates: [
            { accountId: "GB:00000001", basis: ["number", "name"] },
            { accountId: "GB:00000002", basis: ["domain"] },
          ],
        },
        {
          id: "row2",
          revision: 1,
          reason: "missing",
          row: { source_ref: "https://user:password@dairy.example/" },
          candidates: [],
        },
      ],
    },
  });
  expect(html).toContain('aria-label="Identities to review"');
  expect(html).toContain("Fictional Dairy");
  expect(html).toContain("Supplied number · 00000001");
  expect(html).toContain("GB:00000001 · number, name");
  expect(html).toContain("GB:00000002 · domain");
  expect(html).toContain('href="https://dairy.example/orders"');
  expect(html).toContain("Observed 2026-02-10");
  expect(html).toContain("Supplied number · unknown");
  expect(html).toContain("No register match found");
  expect(html).not.toContain("password");
  expect(html).toContain("applies to all rows");
  expect(html).toContain("link exact numbers");
});

test("a verifier verdict refers to the reader's typed claim and preserves negation", () => {
  const manual = {
    ...claim("contradicted"),
    value: {
      kind: "workflow_step",
      actor: "Dispatch",
      action: "take orders through the portal",
      mode: "manual",
      input: null,
      tool: null,
      output: null,
    },
    fact: { proposal: { polarity: "affirmed" } },
  };
  const negative = {
    ...claim("supported"),
    value: {
      kind: "workflow_step",
      actor: "Dispatch",
      action: "take orders after noon",
      mode: "unspecified",
      input: null,
      tool: null,
      output: null,
    },
    fact: { proposal: { polarity: "negated" } },
  };
  const html = display([manual, negative], true);
  expect(html).toContain("Reader claim · affirmed");
  expect(html).toContain("take orders through the portal");
  expect(html).toContain("Reader claim · negated");
  expect(html).toContain("take orders after noon");
  expect(html).toContain("Verifier passage");
  expect(html).toContain("<q>The online portal is closed.</q>");
  expect(html).not.toContain("<q>take orders through the portal</q>");
});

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
  expect(html).not.toContain("Incomplete company list");
  expect(html).not.toMatch(/<button|<input/);
  expect(display([], true)).toContain("No checked evidence for this company");
});

test("an incomplete list separates held companies and source gaps from a completed search with no matches", () => {
  const search = {
    source: "Companies House",
    query: "10520",
    status: "complete",
    total: 0,
    returned: 0,
    issue: null,
  };
  const show = (incomplete: NonNullable<RunSnapshot["incomplete"]>) =>
    renderTrace({ state: "complete", holds: [], incomplete });
  const partial = show({
    held: [
      {
        accountId: null,
        name: "Fictional Dairy",
        reason: "Unresolved identity",
      },
    ],
    coverage: [
      {
        ...search,
        status: "failed",
        total: null,
        issue: "Register unavailable",
      },
      { ...search, source: "Web", status: "limited", returned: 2, total: 9 },
    ],
  });
  expect(partial).toContain('aria-label="Incomplete company list"');
  expect(partial).toContain("cannot estimate market size");
  expect(partial).toContain("Fictional Dairy");
  expect(partial).toContain("Unresolved identity");
  expect(partial).toContain("Check registration numbers");
  expect(partial).toContain("Register unavailable");
  expect(partial).toContain("limited, 2 of 9 returned");
  expect(partial).toContain("Check access");
  expect(partial).not.toContain("No matches");
  expect(partial).not.toMatch(/<button|<input|Reviewed research packet/);

  const empty = show({ held: [], coverage: [search] });
  expect(empty).toContain("No matches");
  expect(empty).toContain("SIC codes");
  expect(empty).not.toContain("Check access");

  const returned = [{ ...search, total: 1, returned: 1 }];
  const excluded = show({
    held: [],
    excluded: [
      {
        accountId: "GB:00000021",
        name: "Fictional Dairy",
        rule: "Service area",
        reason: "Outside selected region",
      },
    ],
    coverage: returned,
  });
  expect(excluded).toContain("No companies met the criteria");
  expect(excluded).toContain("1 of 1 returned");
  expect(excluded).toContain("Fictional Dairy · GB:00000021");
  expect(excluded).toContain("Service area · Outside selected region");
  expect(excluded).not.toContain("No matches");
  expect(show({ held: [], coverage: returned })).not.toContain("No matches");

  const unknown = show({ held: [], coverage: [] });
  expect(unknown).toContain("No source coverage recorded");
  expect(unknown).not.toContain("No matches");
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
