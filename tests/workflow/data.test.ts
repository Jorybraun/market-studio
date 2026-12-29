import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GraphDefinition, GraphNode } from "../../lib/workflow";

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

const lead = "data:lead@1";
const list = `Item<${lead}>[]`;
const port = (type: string) => ({ type, required: true });
const step = (
  id: string,
  input: [string, string],
  output: string,
  code: string,
): GraphNode => ({
  id,
  title: id,
  brief: "",
  kind: "operation",
  operation: "function",
  revision: 1,
  config: {
    inputs: [{ name: input[0], type: input[1], required: true }],
    outputs: [{ name: "out", type: output }],
    code,
  },
});
const wire = (id: string, from: string, to: string) => {
  const [a, b] = from.split(".");
  const [c, d] = to.split(".");
  return { id, from: { node: a, port: b }, to: { node: c, port: d } };
};

it("runs saved functions over a person's own data, one item at a time", async () => {
  const { workflowServer } = await import("../../lib/workflow-server");
  const { workflow, storage } = await workflowServer();
  const definition = {
    id: "lead",
    name: "Lead",
    description: "",
    fields: [{ name: "roles", kind: "number" as const, description: "" }],
  };
  expect(storage.saveData(definition, 0)).toBe(1);
  expect(storage.saveData(definition, 1)).toBe(1);
  expect(() => storage.saveData(definition, 0)).toThrow("newer version");

  const child: GraphDefinition = {
    schemaVersion: 1,
    id: "double",
    name: "Double",
    inputs: { item: port(lead) },
    outputs: { result: port(lead) },
    nodes: [
      step(
        "double",
        ["lead", lead],
        lead,
        'return { output: "out", value: { roles: input.lead.roles.value * 2 } };',
      ),
    ],
    edges: [
      wire("a", "input.item", "double.lead"),
      wire("b", "double.out", "output.result"),
    ],
  };
  const parent: GraphDefinition = {
    schemaVersion: 1,
    id: "leads",
    name: "Leads",
    inputs: { leads: port(list) },
    outputs: { total: port(lead) },
    nodes: [
      {
        id: "each",
        title: "each",
        brief: "",
        kind: "foreach",
        body: { graph: "double", revision: 1 },
        maxItems: 10,
        concurrency: 2,
        onItemFailure: "collect",
      },
      step(
        "sum",
        ["results", `ItemResult<${lead}>[]`],
        lead,
        'return { output: "out", value: { roles: input.results.reduce((n, r) => n + r.value.roles.value, 0) } };',
      ),
    ],
    edges: [
      wire("a", "input.leads", "each.items"),
      wire("b", "each.results", "sum.results"),
      wire("c", "sum.out", "output.total"),
    ],
  };
  await workflow.save(child, 0);
  const ref = await workflow.save(parent, 0);
  expect(await workflow.check(parent)).toEqual([]);

  const roles = (value: number) => ({ roles: { value, evidence: [] } });
  for (const link of [
    { source: "Updates", url: "https://x.com/example" },
    { source: "https://grok.com/example", url: null },
    { source: "Handbook", url: "//www.linkedin.com/posts/fixture" },
    { source: "Handbook", url: "https://reader@policy.example/terms" },
    { source: "x.com/posts/fixture", url: null },
  ]) {
    const citation = {
      ...link,
      observedAt: "2026-05-01",
      quote: "One role",
    };
    await expect(
      workflow.start({
        ...ref,
        event: { id: "good", type: "test" },
        inputs: {
          leads: [
            { key: "a", value: { roles: { value: 1, evidence: [citation] } } },
          ],
        },
      }),
    ).rejects.toThrow(/Check an independent source|absolute HTTP/);
  }
  expect(await storage.runs()).toHaveLength(0);
  await expect(
    workflow.start({
      ...ref,
      event: { id: "bad", type: "test" },
      inputs: { leads: [{ key: "a", value: { roles: 1 } }] },
    }),
  ).rejects.toThrow("Not valid");
  const run = await workflow.start({
    ...ref,
    event: { id: "good", type: "test" },
    inputs: {
      leads: [
        { key: "a", value: roles(1) },
        { key: "b", value: roles(2) },
      ],
    },
  });
  while (await workflow.work());
  const done = await storage.run(run.id);
  expect(done?.error).toBeNull();
  expect(done?.outputs).toEqual({ total: roles(6) });
  expect((await workflow.replay(run.id)).status).toBe("same");

  // A new revision does not change graphs that name the old one.
  expect(
    storage.saveData(
      {
        ...definition,
        fields: [{ name: "size", kind: "text", description: "" }],
      },
      1,
    ),
  ).toBe(2);
  expect(await workflow.check(parent)).toEqual([]);
});
