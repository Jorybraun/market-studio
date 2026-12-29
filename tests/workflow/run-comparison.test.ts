import { expect, test, vi } from "vitest";
import { changedRoutes, compareRuns } from "../../lib/workflow/run-comparison";
import { summarizeTrace } from "../../lib/workflow/run-inspection";
import { add, catalogOf, climb, op, threshold } from "./fixture";
import { connect, save, workspace } from "./workspace";

test("a recorded comparison separates changed card settings, wiring and observed ports without reading payloads", async () => {
  const file = workspace();
  const catalog = catalogOf(add, threshold);
  const s = connect(file, catalog, { dependencies: { data: "test" } });
  const first = await save(s, climb);
  const start = async (
    revision: number,
    event: string,
    session = s,
    graph = first.graph,
  ) => {
    const run = await session.workflow.start({
      graph,
      revision,
      event: { id: event, type: "example" },
      inputs: { state: 5 },
    });
    await session.drain();
    return run.id;
  };
  const before = await start(1, "one");
  const changed = {
    ...climb,
    nodes: [op("add", "add", { by: 7 }), climb.nodes[1]],
    edges: [...climb.edges].reverse(),
  };
  await s.workflow.save(changed, 1);
  const after = await start(2, "two");
  const extra = {
    ...changed,
    nodes: [op("increment", "add", { by: 7 }), changed.nodes[1]],
    edges: changed.edges.map((e) => ({
      ...e,
      from: e.from.node === "add" ? { ...e.from, node: "increment" } : e.from,
      to: e.to.node === "add" ? { ...e.to, node: "increment" } : e.to,
    })),
  };
  await s.workflow.save(extra, 2);
  const third = await start(3, "three");
  const whole = vi.spyOn(s.storage, "run");
  const records = vi.spyOn(s.storage, "outcomes");
  const comparison = await compareRuns(s.storage, before, after);
  expect(comparison).toMatchObject({
    runtimePinsChanged: false,
    before: { revision: 1 },
    after: { revision: 2 },
    wiringChanged: false,
    partial: false,
    cards: { added: [], removed: [], changed: ["add"] },
    routes: [
      {
        path: ["check"],
        before: [{ port: "low", invocations: 1 }],
        after: [{ port: "high", invocations: 1 }],
      },
    ],
  });
  expect(await compareRuns(s.storage, after, third)).toMatchObject({
    wiringChanged: true,
    cards: { added: ["increment"], removed: ["add"], changed: [] },
  });
  expect(whole).not.toHaveBeenCalled();
  expect(records).not.toHaveBeenCalled();
  const configOnly = await start(
    1,
    "same-graph",
    connect(file, catalog, {
      dependencies: { data: "test", model: "PRIVATE_MODEL_VERSION" },
    }),
  );
  const runtimeDiff = await compareRuns(s.storage, before, configOnly);
  expect(runtimeDiff).toMatchObject({
    runtimePinsChanged: true,
    cards: { changed: [] },
    routes: [],
    before: { invocations: 2 },
    after: { invocations: 2 },
  });
  expect(JSON.stringify(runtimeDiff)).not.toMatch(
    /PRIVATE_MODEL_VERSION|runtimeFingerprint/,
  );

  const other = await save(s, { ...climb, id: "elsewhere" });
  const foreign = await start(1, "foreign", s, other.graph);
  const unknown = await start(1, "unknown", connect(file, catalog));
  const different = await start(
    1,
    "different",
    connect(file, catalog, { dependencies: { data: "live" } }),
  );
  const queued = await s.workflow.start({
    ...first,
    event: { id: "waiting", type: "example" },
    inputs: { state: 5 },
  });
  for (const id of ["absent", unknown, different, foreign, queued.id])
    await expect(compareRuns(s.storage, before, id)).rejects.toThrow(
      /two completed runs/,
    );
});

test("comparison counts changes to unused grants and shared limits separately from recorded calls", async () => {
  const s = connect(workspace(), catalogOf(add, threshold), {
    dependencies: { data: "test" },
  });
  const ref = await save(s, climb);
  const record = async (limits: Record<string, number>) => {
    const run = await s.workflow.start({
      ...ref,
      event: { id: crypto.randomUUID(), type: "test" },
      inputs: { state: 4 },
      grants: Object.entries(limits).map(([id, budgetMicros]) => ({
        id,
        budgetMicros,
      })),
    });
    await s.drain();
    return run.id;
  };
  const before = await record({ privateA: 0, privateB: 163821, privateC: 2 });
  const same = await record({ privateC: 2, privateB: 163821, privateA: 0 });
  const after = await record({
    privateD: 0,
    privateB: 0,
    privateC: 42,
    privateE: 5,
  });
  expect((await compareRuns(s.storage, before, same)).grantChanges).toEqual({
    added: 0,
    removed: 0,
    limitsRaised: 0,
    limitsLowered: 0,
  });
  const comparison = await compareRuns(s.storage, before, after);
  expect(comparison).toMatchObject({
    grantChanges: { added: 2, removed: 1, limitsRaised: 1, limitsLowered: 1 },
    routes: [],
    runtimePinsChanged: false,
  });
  expect(JSON.stringify(comparison)).not.toMatch(/private|163821|budgetMicros/);
  const saved = (await s.storage.runStructure(before))!;
  for (const grants of [
    "?",
    "null",
    '[{"id":"bad","budgetMicros":-1}]',
    '[{"id":"bad","budgetMicros":0,"scope":"unknown"}]',
  ]) {
    vi.spyOn(s.storage, "runStructure").mockResolvedValueOnce({
      ...saved,
      grants,
    });
    expect(
      (await compareRuns(s.storage, before, after)).grantChanges,
    ).toBeNull();
  }
});

test("redacted routes ignore completion order and withhold changes on truncated traces", () => {
  const items = Array.from({ length: 3 }, (_, i) => ({
    sequence: i + 1,
    path: ["records", "item:secret-" + i, "lookup"],
    status: "complete" as const,
    port: i ? "yes" : "no",
    attempt: 1,
  }));
  const before = summarizeTrace(items);
  const after = summarizeTrace([...items].reverse());
  expect(changedRoutes(before, after)).toEqual({ partial: false, routes: [] });
  const fewer = summarizeTrace(items.slice(0, 2));
  const change = changedRoutes(before, fewer);
  expect(change.routes).toMatchObject([
    {
      path: ["records", "item:*", "lookup"],
      before: [{ invocations: 1 }, { invocations: 2 }],
      after: [{ invocations: 1 }, { invocations: 1 }],
    },
  ]);
  expect(JSON.stringify(change)).not.toContain("secret");
  expect(changedRoutes({ ...before, omittedGroups: 1 }, fewer)).toEqual({
    partial: true,
    routes: [],
  });
});
