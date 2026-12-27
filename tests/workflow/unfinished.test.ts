import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "studio-"));
  vi.stubEnv("STUDIO_DIRECTORY", directory);
  vi.stubEnv("STUDIO_TEST_DATA", "1");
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
