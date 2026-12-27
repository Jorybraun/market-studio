import { expect, test } from "vitest";
import { createOperationCatalog } from "../../lib/workflow-operations";
import type { SendMessage } from "../../lib/workflow-operations/dependencies";
import { starterGraphs } from "../../lib/workflow-templates";
import { withTestContacts } from "../../lib/workflow-test-data";
import type { GraphDefinition, Json } from "../../lib/workflow/contract";
import { connect, save, start, summary, workspace } from "./workspace";

const day = 86_400_000;
const grants = [{ id: "message.send", budgetMicros: 0 }];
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
    ...(
      starterGraphs
        .find((g) => g.id === "market-plan")!
        .nodes.find((n) => n.id === "market") as { config: object }
    ).config,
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
  send?: SendMessage,
) {
  const sent: Parameters<SendMessage>[0][] = [];
  const catalog = createOperationCatalog({
    sendMessage:
      send ??
      (async (request) => {
        sent.push(request);
        return { receipt: "r" + sent.length, costMicros: 0 };
      }),
  });
  const file = workspace();
  const clock = { now: Date.parse("2026-01-02T00:00:00Z") };
  const open = () => connect(file, catalog, { now: () => clock.now });
  const session = open();
  // The packet's market needs every default the first step would fill in.
  const market = await catalog
    .get("define-market@1")!
    .run({} as never, { config: packet.market, inputs: {} })
    .catch(() => null);
  await save(session, ...starterGraphs.map((g) => change(withTestContacts(g))));
  const value = {
    ...packet,
    market: market?.type === "emit" ? market.value : packet.market,
  };
  const id = await start(
    session,
    { graph: "outbound", revision: 1 },
    { packet: value as unknown as Json },
    grants,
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
  return { id, session, sent, clock, open, openHold, answer };
}

test("only qualified companies are contacted and nothing sends before approval", async () => {
  const run = await outbound();
  expect(await summary(run.session, run.id)).toMatchObject({ status: "held" });
  expect(await run.openHold()).toMatchObject({
    choices: ["approved", "rejected"],
    payload: { to: "sam@company-00000001.example" },
  });
  expect(run.sent).toEqual([]);
  await run.answer("rejected");
  expect(run.sent).toEqual([]);
  expect(await summary(run.session, run.id)).toMatchObject({
    status: "complete",
    outputs: { report: { counts: { rejected: 1 } } },
  });
});

test("silence triggers one follow-up after a restart and a reply stops the graph", async () => {
  const run = await outbound();
  await run.answer("approved");
  expect(run.sent).toHaveLength(1);
  run.clock.now += 4 * day - 1;
  const restarted = run.open();
  await restarted.drain();
  expect((await run.openHold())!.choices).toEqual(["replied", "noReply"]);
  run.clock.now += 1;
  await restarted.drain();
  expect((await run.openHold())!.payload).toMatchObject({
    subject: "Following up with Alder",
  });
  expect(run.sent).toHaveLength(1);
  await run.answer("approved");
  expect(run.sent).toHaveLength(2);
  expect(new Set(run.sent.map((m) => m.idempotencyKey)).size).toBe(2);
  await run.answer("replied", "Yes, call me");
  expect(await summary(run.session, run.id)).toMatchObject({
    status: "complete",
    outputs: {
      report: {
        counts: { replied: 1 },
        companies: [{ reply: "Yes, call me" }],
      },
    },
  });
  run.clock.now += 90 * day;
  await run.session.drain();
  expect(run.sent).toHaveLength(2);
  expect((await run.session.workflow.replay(run.id)).status).toBe("same");
  expect(run.sent).toHaveLength(2);
});

test("the do-not-contact list is enforced again when sending", async () => {
  const early = await outbound((g) =>
    configure(g, "check-do-not-contact", {
      list: ["company-00000001.example"],
    }),
  );
  expect(await summary(early.session, early.id)).toMatchObject({
    outputs: { report: { counts: { doNotContact: 1 } } },
  });
  const late = await outbound((g) =>
    configure(g, "send-message", {
      doNotContact: ["sam@company-00000001.example"],
    }),
  );
  await late.answer("approved");
  expect(late.sent).toEqual([]);
  expect(await summary(late.session, late.id)).toMatchObject({
    outputs: { report: { counts: { doNotContact: 1 } } },
  });
});

test("a send with an unknown outcome is held and never repeated by itself", async () => {
  let calls = 0;
  const run = await outbound(undefined, async () => {
    calls += 1;
    throw Error("Connection lost");
  });
  await run.answer("approved");
  run.clock.now += 30 * day;
  await run.open().drain();
  expect(calls).toBe(1);
  expect(await run.openHold()).toMatchObject({
    kind: "effect",
    choices: ["retry", "stop"],
  });
});
