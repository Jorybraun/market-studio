import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, test } from "vitest";
import { createMcpServer } from "../../lib/mcp/server";
import { runHistory } from "../../lib/workflow/run-inspection";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { graph, op, port, body } from "./fixture";
import type { GraphDefinition, Json } from "../../lib/workflow/contract";
import { connect, save, start, summary, workspace } from "./workspace";

const day = 86_400_000;
const company = (number: string, name: string, choice: string | null) => ({
  accountId: "GB:" + number,
  name,
  reason: "test",
  facts: [
    {
      id: "a".repeat(64),
      kind: "service_offering",
      documentId: 1,
      cutoffAt: "2026-01-01T00:00:00.000Z",
      focus: null,
      reader: "reader",
      verifier: "verifier",
      status: "supported",
      value: null,
      fact: { proposal: { passage: { excerpt: "We find targets." } } },
      check: null,
    },
  ],
  counterevidence: [],
  unknowns: [],
  sources: [],
  decisions: {
    qualification: { choice, reason: "test", evidence: [], agent: "jev" },
  },
});
const packet = {
  id: "b".repeat(64),
  cohort: "c".repeat(64),
  market: {
    name: "Review",
    question: "Which firms fit?",
    jurisdiction: "GB",
    industries: ["91020"],
  },
  companies: [
    company("00000001", "Alder", "qualified"),
    company("00000002", "Birch", "notQualified"),
    company("00000003", "Cedar", null),
  ],
  held: [],
  coverage: [],
  note: "",
};

const configure = (
  graph: GraphDefinition,
  operation: string,
  config: Record<string, Json>,
): GraphDefinition => ({
  ...graph,
  nodes: graph.nodes.map((n) =>
    n.kind === "operation" && n.operation === operation
      ? { ...n, config: { ...n.config, ...config } }
      : n,
  ),
});

async function outbound(
  change: (graph: GraphDefinition) => GraphDefinition = (g) => g,
) {
  const catalog = createOperationCatalog();
  const file = workspace();
  const clock = { now: Date.parse("2026-01-02T00:00:00Z") };
  const open = () => connect(file, catalog, { now: () => clock.now });
  const session = open();
  // The packet's market needs every default the first step would fill in.
  const market = await catalog
    .get("define-market@1")!
    .run({} as never, { config: packet.market, inputs: {} })
    .catch(() => null);
  // Exercise approval, suppression and reply handling without relying on a preinstalled workflow.
  const state = port("outreach"),
    exit = port("outreach", false);
  const once = graph(
    "send-and-wait",
    { state },
    { continue: exit, complete: exit },
    [
      op("draft", "draft-message", {
        messages: [
          {
            subject: "Question for {{company}}",
            body: "Hi {{name}}, {{evidence}}",
          },
          {
            subject: "Following up with {{company}}",
            body: "Hi {{name}}, following up.",
          },
        ],
      }),
      op("approve", "approve-message"),
      op("handoff", "hand-off-draft", { doNotContact: [] }),
      op("wait", "wait-for-reply", { days: 4 }),
    ],
    [
      "input.state > draft.outreach",
      "draft.drafted > approve.outreach",
      "draft.finished > output.complete",
      "draft.unknown > output.complete",
      "approve.approved > handoff.outreach",
      "approve.rejected > output.complete",
      "handoff.sent > wait.outreach",
      "handoff.blocked > output.complete",
      "handoff.failed > output.complete",
      "wait.replied > output.complete",
      "wait.noReply > output.continue",
    ],
  );
  const company = graph(
    "contact-company",
    { item: state },
    { result: state },
    [
      op("contact", "choose-contact", {
        contacts: [
          {
            accountId: "GB:00000001",
            name: "Sam Alder",
            role: "Founder",
            email: "sam@company-00000001.example",
          },
        ],
        roles: ["Founder"],
      }),
      op("check", "check-do-not-contact", { list: [] }),
      body("messages", "loop", once.id, { maxIterations: 5 }),
    ],
    [
      "input.item > contact.outreach",
      "contact.found > check.outreach",
      "contact.missing > output.result",
      "check.clear > messages.state",
      "check.blocked > output.result",
      "messages.complete > output.result",
      "messages.exhausted > output.result",
    ],
  );
  const batch = graph(
    "outbound",
    { packet: port("packet") },
    { report: port("outreach-report") },
    [
      op("prepare", "prepare-outreach", {
        decision: "qualification",
        route: "qualified",
      }),
      body("contact", "foreach", company.id, {
        maxItems: 1000,
        concurrency: 4,
        onItemFailure: "collect",
      }),
      op("report", "report-outreach"),
    ],
    [
      "input.packet > prepare.packet",
      "prepare.items > contact.items",
      "contact.results > report.results",
      "report.report > output.report",
    ],
  );
  await save(session, ...[once, company, batch].map(change));
  const value = {
    ...packet,
    market: market?.type === "emit" ? market.value : packet.market,
  };
  const id = await start(
    session,
    { graph: "outbound", revision: 1 },
    { packet: value as unknown as Json },
    [],
  );
  const openHold = async () =>
    (await session.storage.holds(id)).find((h) => !h.decision);
  const answer = async (choice: string, note = "") => {
    await session.storage.decide((await openHold())!.id, {
      choice,
      note,
      by: "Ana",
    });
    await session.drain();
  };
  const { storage, workflow } = session;
  const client = new Client({ name: "test", version: "1" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createMcpServer(
    { storage, workflow, catalog, dependencies: {}, models: { missing: [] } },
    new AbortController().signal,
  ).connect(far);
  await client.connect(near);
  const call = async (name: string, args: object = {}) => {
    const result = await client.callTool({
      name,
      arguments: args as Record<string, unknown>,
    });
    const [{ text }] = result.content as { text: string }[];
    await session.drain();
    if (result.isError) throw Error(text);
    return text;
  };
  const drafts = async () => JSON.parse(await call("list_drafts"));
  // Claim the only ready draft and report it sent, as an outside agent would.
  const send = async (receipt: string) => {
    const [{ draftId }] = await drafts();
    const claim = { draftId, claimId: "claim-" + receipt, agent: "Mailer" };
    const draft = JSON.parse(await call("claim_draft", claim));
    await call("record_send", { ...claim, outcome: "sent", receipt });
    return draft;
  };
  return {
    id,
    session,
    clock,
    open,
    openHold,
    answer,
    client,
    call,
    drafts,
    send,
  };
}

test("only a qualified company's approved draft is handed off", async () => {
  const run = await outbound();
  expect(await run.openHold()).toMatchObject({
    choices: ["approved", "rejected"],
    payload: { to: "sam@company-00000001.example" },
  });
  expect(await run.drafts()).toEqual([]);
  await run.answer("rejected");
  expect(await run.drafts()).toEqual([]);
  expect(await summary(run.session, run.id)).toMatchObject({
    status: "complete",
    outputs: { report: { counts: { rejected: 1 } } },
  });
});

test("an agent cannot supply an approved packet or draft over MCP", async () => {
  const run = await outbound();
  await expect(
    run.call("start_run", {
      graph: "outbound",
      revision: 1,
      requestId: crypto.randomUUID(),
      inputs: { packet: {} },
    }),
  ).rejects.toThrow('cannot be given the input "packet"');
  // A list of lists of the agent's own data gets past that check.
  const type = "Item<Item<data:lead@1>[]>[]";
  await run.session.workflow.save(
    {
      schemaVersion: 1,
      id: "batches",
      name: "Batches",
      inputs: { batches: { type, required: true } },
      outputs: {},
      nodes: [],
      edges: [],
    },
    0,
  );
  await expect(
    run.call("start_run", {
      graph: "batches",
      revision: 1,
      requestId: crypto.randomUUID(),
      inputs: { batches: [] },
    }),
  ).rejects.toThrow("add at least one node");
});

test("one agent claims a draft and only that claim can report it", async () => {
  const run = await outbound();
  const inspect = async () =>
    JSON.parse(await run.call("inspect_run", { run: run.id }));
  expect((await inspect()).handoffs).toMatchObject({ offered: 0, claimed: 0 });
  await run.answer("approved");
  expect((await inspect()).handoffs).toMatchObject({ offered: 1, claimed: 0 });
  const [{ draftId }] = await run.drafts();
  const first = { draftId, claimId: "claim-one", agent: "A" };
  const second = { draftId, claimId: "claim-two", agent: "B" };
  const draft = await run.call("claim_draft", first);
  expect((await inspect()).handoffs).toMatchObject({
    offered: 0,
    claimed: 1,
    reportedSent: 0,
  });
  expect(await run.drafts()).toEqual([]);
  await expect(run.call("claim_draft", second)).rejects.toThrow(
    "already claimed",
  );
  expect(await run.call("claim_draft", first)).toBe(draft);
  await expect(
    run.call("record_send", { ...second, outcome: "sent", receipt: "x" }),
  ).rejects.toThrow("not claimed");
  // A claimed draft with no report stays claimed. It is never offered again.
  run.clock.now += 90 * day;
  await run.open().drain();
  expect(await run.drafts()).toEqual([]);
  const failure = { ...first, outcome: "failed", receipt: "Mailbox closed" };
  await run.call("record_send", failure);
  await run.call("record_send", failure);
  const report = await inspect();
  expect(report).toMatchObject({
    status: "complete",
    handoffs: {
      offered: 0,
      claimed: 0,
      reportedFailed: 1,
      reportedSent: 0,
      unresolved: 0,
    },
    decisions: { agent: 2, other: 1, pending: 0 },
  });
  expect(JSON.stringify(report)).not.toMatch(
    /Mailbox closed|Ana|company-00000001|claim-one|agent:A|Alder|decided_at|recent/,
  );
  const history = await runHistory(run.session.storage, run.id);
  expect(history?.recent).toHaveLength(3);
  expect(history?.recent).toContainEqual(
    expect.objectContaining({
      actor: "agent",
      kind: "handoff",
      choice: "failed",
      at: expect.any(String),
    }),
  );
  expect(JSON.stringify(history)).not.toMatch(
    /Mailbox closed|claim-one|agent:A|Alder/,
  );
  await expect(
    run.call("record_send", { ...failure, outcome: "sent" }),
  ).rejects.toThrow("already has a decision");
  expect(await summary(run.session, run.id)).toMatchObject({
    status: "complete",
    outputs: { report: { counts: { sendFailed: 1 } } },
  });
});

test("silence prepares one follow-up after a restart and a reply stops the graph", async () => {
  const run = await outbound();
  await run.answer("approved");
  const first = await run.send("receipt-1");
  run.clock.now += 4 * day - 1;
  const restarted = run.open();
  await restarted.drain();
  expect((await run.openHold())!.choices).toEqual(["replied", "noReply"]);
  run.clock.now += 1;
  await restarted.drain();
  expect((await run.openHold())!.payload).toMatchObject({
    subject: "Following up with Alder",
  });
  expect(await run.drafts()).toEqual([]);
  await run.answer("approved");
  const second = await run.send("receipt-2");
  expect(second.draftId).not.toBe(first.draftId);
  const reply = {
    draftId: second.draftId,
    claimId: "claim-receipt-2",
    agent: "Mailer",
    reply: "Yes, call me",
  };
  await expect(
    run.call("record_reply", { ...reply, claimId: "claim-other" }),
  ).rejects.toThrow("not claimed");
  await run.call("record_reply", reply);
  expect(await summary(run.session, run.id)).toMatchObject({
    status: "complete",
    outputs: {
      report: {
        counts: { replied: 1 },
        companies: [
          {
            reply: "Yes, call me",
            sent: [{ receipt: "receipt-1" }, { receipt: "receipt-2" }],
          },
        ],
      },
    },
  });
  expect((await run.session.workflow.replay(run.id)).status).toBe("same");
  expect(
    JSON.parse(await run.call("inspect_run", { run: run.id })),
  ).toMatchObject({
    handoffs: { claimed: 0, reportedSent: 2, reportedFailed: 0 },
    decisions: { timer: 1 },
  });
  const history = await runHistory(run.session.storage, run.id);
  expect(history?.recent).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "reply",
        actor: "timer",
        choice: "noReply",
      }),
      expect.objectContaining({
        kind: "reply",
        actor: "agent",
        choice: "replied",
      }),
    ]),
  );
});

test("the do-not-contact list is enforced again at hand-off", async () => {
  const early = await outbound((g) =>
    configure(g, "check-do-not-contact", {
      list: ["company-00000001.example"],
    }),
  );
  expect(await summary(early.session, early.id)).toMatchObject({
    outputs: { report: { counts: { doNotContact: 1 } } },
  });
  const late = await outbound((g) =>
    configure(g, "hand-off-draft", {
      doNotContact: ["sam@company-00000001.example"],
    }),
  );
  await late.answer("approved");
  expect(await late.drafts()).toEqual([]);
  expect(await summary(late.session, late.id)).toMatchObject({
    outputs: { report: { counts: { doNotContact: 1 } } },
  });
});

test("an agent can learn the rules, edit a graph and is refused a stale or invalid save", async () => {
  const run = await outbound();
  expect(await run.call("read_guide")).toContain("Go-to-market basics");
  const { contents } = await run.client.readResource({
    uri: "market-studio://guide",
  });
  expect(contents).toHaveLength(1);
  const { tools } = await run.client.listTools();
  // Reviews and approvals belong to a person in the app.
  expect(
    tools.map((t) => t.name).filter((n) => /approve|decide/.test(n)),
  ).toEqual([]);
  const operation = JSON.parse(
    await run.call("get_operation", { operation: "hand-off-draft" }),
  );
  expect(Object.keys(operation.ports.outputs)).toEqual([
    "sent",
    "failed",
    "blocked",
  ]);
  const { definition } = JSON.parse(
    await run.call("get_graph", { graph: "send-and-wait" }),
  );
  const next = configure(definition, "wait-for-reply", { days: 7 });
  expect(
    JSON.parse(await run.call("check_graph", { definition: next })),
  ).toMatchObject({ issues: [] });
  const change = { definition: next, baseRevision: 1 };
  expect(JSON.parse(await run.call("save_graph", change))).toMatchObject({
    revision: 2,
  });
  await expect(
    run.call("save_graph", {
      ...change,
      definition: configure(definition, "wait-for-reply", { days: 8 }),
    }),
  ).rejects.toThrow();
  await expect(
    run.call("save_graph", {
      definition: { ...next, edges: [] },
      baseRevision: 2,
    }),
  ).rejects.toThrow();
});

test("an agent cannot give itself live permissions", async () => {
  const run = await outbound();
  await expect(
    run.call("start_run", {
      graph: "outbound",
      revision: 1,
      requestId: "7b0c0a52-6a3c-4c39-9d0c-3c6d5b7c1a11",
      grants: ["model.call"],
    }),
  ).rejects.toThrow("has not allowed agents");
});
