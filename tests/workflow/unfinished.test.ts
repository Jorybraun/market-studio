import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "studio-"));
  vi.stubEnv("STUDIO_DIRECTORY", directory);
  vi.stubEnv("STUDIO_TEST_DATA", "1");
  vi.stubEnv("AI_GATEWAY_API_KEY", "live-key");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

it("saves an unfinished graph but never runs it", async () => {
  const { workflowServer } = await import("../../lib/workflow-server");
  const { workflow } = await workflowServer();
  const empty = {
    schemaVersion: 1,
    id: "fresh",
    name: "New graph",
    inputs: {},
    outputs: {},
    nodes: [],
    edges: [],
  };
  const ref = await workflow.save(empty, 0);
  expect(ref).toEqual({ graph: "fresh", revision: 1 });
  await expect(
    workflow.start({
      ...ref,
      event: { id: "e1", type: "test" },
      inputs: {},
    }),
  ).rejects.toThrow("add at least one node");
  await expect(workflow.save({ ...empty, nodes: "no" }, 1)).rejects.toThrow();
});

it("can still stop a run after 20 newer ones", async () => {
  const { workflowServer } = await import("../../lib/workflow-server");
  const { handle } = await import("../../lib/workflow-api");
  const server = await workflowServer();
  const { signal } = new AbortController();
  const ids: string[] = [];
  for (let i = 0; i < 21; i++) {
    const run = await server.workflow.start({
      graph: "market-plan",
      revision: 1,
      event: { id: "e" + i, type: "test" },
      inputs: {},
      grants: ["companies-house.read", "model.call", "source.read"].map(
        (id) => ({ id, budgetMicros: 1_000_000 }),
      ),
    });
    ids.push(run.id);
  }
  expect(
    await handle(server, { op: "stop", run: ids[0] } as never, signal),
  ).toMatchObject({ id: ids[0], number: 1, state: "cancelled" });
});

it("never connects a live model to test data", async () => {
  const { workflowServer } = await import("../../lib/workflow-server");
  const { models } = await workflowServer();
  expect(models.graphBuilderModel).toBeUndefined();
  expect(models.missing).toEqual(["Live models are off while test data is on"]);
});
