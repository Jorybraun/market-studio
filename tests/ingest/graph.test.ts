import { expect, it, vi } from "vitest";
import { compile, connect, example, proposal } from "../../lib/ingest/graph";
import { GraphRunner } from "../../lib/ingest/graph-runner";
import { employerLists } from "../../lib/registry/employer-lists";
import { fixture } from "../registry/fixture";

async function drain(runner: GraphRunner) {
  for (let n = 0; runner.pending(); n++) {
    if (n > 50) throw Error("did not terminate");
    await runner.advance();
  }
}

it("rejects broken paths before saving or starting", () => {
  const g = example().graph;
  expect(() => compile({ ...g, edges: g.edges.slice(1) })).toThrow("connect");
  expect(() =>
    compile(connect(g, { from: "check", port: "accept", to: "role" })),
  ).toThrow("Cycle");
  expect(() =>
    compile(connect(g, { from: "check", port: "accept", to: "input" })),
  ).toThrow("Invalid");
  expect(() =>
    compile(connect(g, { from: "check", port: "next", to: "end" })),
  ).toThrow("Invalid");
  expect(() => compile({ ...g, edges: g.edges.concat(g.edges[0]) })).toThrow(
    "one destination",
  );
  expect(() =>
    compile(connect(g, { from: "role", port: "unknown", to: "end" })),
  ).toThrow("not connected");
  expect(() => compile({ ...g, cards: g.cards.concat(g.cards[0]) })).toThrow(
    "Duplicate",
  );
});

it("resumes each committed cursor, deduplicates starts and pins historical decisions", async () => {
  const { ingest, store } = fixture();
  const runner = new GraphRunner(ingest);
  const first = runner.save(example(), 0);
  const run = runner.start(first.id, "run");
  await runner.advance();
  const restart = new GraphRunner(ingest);
  expect(restart.start(first.id, "run")).toBe(run);
  await drain(restart);
  expect(restart.snapshot(run).rows.map((r) => r.status)).toEqual([
    "listed",
    "stopped",
    "review",
  ]);
  expect(() => restart.resolve(run, 2, "check", "authorize")).toThrow();
  restart.resolve(run, 2, "check", "accept");
  expect(() => restart.resolve(run, 2, "check", "reject")).toThrow();
  await drain(restart);
  const original = restart.snapshot(run);
  expect(original.rows[2].status).toBe("listed");
  expect(original.events.filter((e) => e.node === "input")).toHaveLength(3);
  const updated = {
    ...first,
    graph: connect(first.graph, { from: "role", port: "no", to: "keep" }),
  };
  expect(() => restart.save(updated, 0)).toThrow("changed");
  const second = restart.save(updated, 1);
  expect(() => restart.start(second.id, "run")).toThrow("already used");
  const rerun = restart.start(second.id, "different");
  await drain(restart);
  expect(restart.snapshot(rerun).rows[1].status).toBe("listed");
  expect(restart.snapshot(run)).toEqual(original);
  expect(() => store.write("delete from flow_events")).toThrow("Immutable");
});

it("uses the saved list, keeping identity and evidence separate", async () => {
  const { ingest, run, document } = fixture();
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", undefined);
  document("00123456", "Fictional forward deployed role");
  employerLists(ingest, { op: "save", run, epoch: 1, expected: [] });
  const runner = new GraphRunner(ingest);
  expect(runner.catalog().lists).toMatchObject([{ run, epoch: 1 }]);
  const d = example();
  d.graph.cards[0] = {
    kind: "source",
    title: "Frozen",
    id: "input",
    input: { type: "list", run, epoch: 1 },
  };
  const id = runner.start(runner.save(d, 0).id, "frozen");
  await drain(runner);
  expect(runner.snapshot(id).rows).toMatchObject([
    {
      status: "listed",
      employer: {
        identity: "verified",
        documents: [1],
        accountId: "GB:00123456",
      },
    },
  ]);
});

it.each([
  [0.8, "yes"],
  [0.2, "no"],
  [0.5, "unknown"],
  [NaN, null],
] as const)(
  "gates a Jev decision of %s and never calls on replay",
  async (p, port) => {
    const judge = vi.fn(async () => p);
    const runner = new GraphRunner(fixture().ingest, judge);
    const d = proposal(
      example(),
      "input",
      "next",
      "agent",
      "Is this an engineering role?",
      "agent",
    );
    const run = runner.start(runner.save(d, 0).id, "agent");
    await drain(runner);
    expect(judge).not.toHaveBeenCalled();
    expect(runner.snapshot(run).rows.map((r) => r.status)).toEqual([
      "permission",
      "permission",
      "review",
    ]);
    runner.resolve(run, 0, "agent", "authorize");
    runner.resolve(run, 1, "agent", "skip");
    await drain(runner);
    const snapshot = runner.snapshot(run);
    expect(
      snapshot.events
        .filter((e) => e.node === "agent" && e.position === 0)
        .at(-1)?.route,
    ).toBe(port);
    if (!port) expect(snapshot.rows[0].status).toBe("failed");
    expect(runner.snapshot(run)).toEqual(snapshot);
    expect(judge).toHaveBeenCalledTimes(1);
  },
);

it("does not repeat a dispatched call on restart", async () => {
  const { ingest, store } = fixture();
  const judge = vi.fn(async () => 1);
  const runner = new GraphRunner(ingest, judge);
  const d = proposal(
    example(),
    "input",
    "next",
    "agent",
    "Is it open?",
    "agent",
  );
  const run = runner.start(runner.save(d, 0).id, "interrupted");
  await drain(runner);
  store.write(
    "update flow_rows set status='calling' where run=? and position=0",
    run,
  );
  runner.recover();
  runner.recover();
  await drain(runner);
  expect(runner.snapshot(run).rows[0].status).toBe("failed");
  expect(judge).not.toHaveBeenCalled();
});
