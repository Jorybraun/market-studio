import { graph, op, port } from "./fixture";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "studio-"));
  vi.stubEnv("STUDIO_DIRECTORY", directory);
  vi.stubEnv("AI_GATEWAY_API_KEY", undefined);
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
  await server.workflow.save(
    graph(
      "held-work",
      {},
      { market: port("market") },
      [
        op("define", "define-market", {
          name: "Inspection",
          question: "Which firms fit?",
          jurisdiction: "GB",
          industries: ["91020"],
        }),
      ],
      ["define.market > output.market"],
    ),
    0,
  );
  const ids: string[] = [];
  for (let i = 0; i < 21; i++) {
    const run = await server.workflow.start({
      graph: "held-work",
      revision: 1,
      event: { id: "e" + i, type: "test" },
      inputs: {},
      grants: [],
    });
    ids.push(run.id);
  }
  expect(
    await handle(server, { op: "stop", run: ids[0] } as never, signal),
  ).toMatchObject({ id: ids[0], number: 1, state: "cancelled" });
});

it.each(["STUDIO_TEST_DATA", "STUDIO_EVE_SIMULATION", "STUDIO_FIXTURE_ORIGIN"])(
  "rejects the retired %s setting before opening a live workspace",
  async (key) => {
    const state = globalThis as typeof globalThis & {
      workflowServer?: unknown;
    };
    const saved = state.workflowServer;
    delete state.workflowServer;
    try {
      vi.stubEnv(key, "1");
      const { workflowServer } = await import("../../lib/workflow-server");
      await expect(workflowServer()).rejects.toThrow(
        "Offline Studio launch settings",
      );
    } finally {
      state.workflowServer = saved;
    }
  },
);
