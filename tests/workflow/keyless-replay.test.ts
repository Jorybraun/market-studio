import { expect, test } from "vitest";
import { createAgentModels } from "../../lib/agents/workflow-models/agents";
import { jevVersionHash } from "../../lib/agents/workflow-models/jev";
import { createResearchModels } from "../../lib/agents/workflow-models/research";
import {
  deploymentVersions,
  replayProfile,
} from "../../lib/agents/workflow-models/replay";
import { dataDefinition, type GraphDefinition } from "../../lib/workflow";
import { buildManifest, type Manifest } from "../../lib/workflow/manifest";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { toJson } from "../../lib/workflow-operations/define";
import { researchModelRefs } from "../../lib/workflow-operations/models";
import { digest } from "../../lib/workflow-operations/values";
import { body, graph, op, port } from "./fixture";
import { connect, workspace } from "./workspace";

const type = "data:report@1";
const report = dataDefinition.parse({
  id: "report",
  name: "Report",
  fields: [{ name: "finding", kind: "text" }],
});
const findData = (id: string, revision: number) =>
  id === report.id && revision === 1 ? report : undefined;
const record = { record: port(type, false) };
const outputs = {
  result: port(type, false),
  unanswered: port("unanswered", false),
};
const child = graph(
  "reader",
  record,
  outputs,
  [
    {
      id: "check",
      title: "Check",
      brief: "",
      kind: "operation",
      operation: "agent",
      revision: 4,
      config: {
        prompt: "Check the source.",
        goal: "Check the finding.",
        stopConditions: ["Stop if no evidence."],
        model: researchModelRefs.reader,
        inputs: [{ name: "record", type, required: true }],
        outputs: [{ name: "result", type }],
        tools: [],
      },
    },
  ],
  [
    "input.record > check.record",
    "check.result > output.result",
    "check.unanswered > output.unanswered",
  ],
);
const root = graph(
  "root",
  record,
  outputs,
  [body("review", "subgraph", "reader")],
  [
    "input.record > review.record",
    "review.result > output.result",
    "review.unanswered > output.unanswered",
  ],
);
const library = [root, child].map((definition) => ({
  definition,
  revision: 1,
}));

// Reproduce the pre-change writer's metadata without using the fallback or
// reading model details from a saved run. Never request a model completion.
function original(custom = false) {
  const agentModels = createAgentModels(
    custom
      ? {
          configured: {
            model: researchModelRefs.reader,
            price: { input: 12, output: 18 },
          },
        }
      : {},
  );
  const researchModels = createResearchModels({});
  const versions = {
    data: "live",
    jev: jevVersionHash,
    ...Object.fromEntries(
      Array.from(researchModels, ([key, { version }]) => [
        "research:" + key,
        digest(toJson(version)),
      ]),
    ),
  };
  return {
    catalog: createOperationCatalog({ agentModels, researchModels, findData }),
    versions,
  };
}

async function setup() {
  const disconnected = createOperationCatalog({ findData });
  const { storage, workflow, store } = connect(workspace(), disconnected, {
    dependencies: deploymentVersions({}),
    replayProfile: () => replayProfile({ findData }),
  });
  await storage.saveData(report, 0);
  await storage.saveGraph(child, 0);
  const ref = await storage.saveGraph(root, 0);
  const { catalog, versions } = original();
  const manifest = buildManifest(library, catalog, versions);
  const save = async (pins: Manifest, definition: GraphDefinition = root) => {
    const id = crypto.randomUUID();
    return storage.createRun({
      id,
      graph: definition.id,
      revision: 1,
      manifest: pins,
      event: { id, type: "manual" },
      inputs: {},
      seed: "test",
      asOf: "2026-12-29T00:00:00.000Z",
      grants: [],
    });
  };
  return { storage, workflow, store, ref, manifest, disconnected, save };
}

test("a disconnected reader verifies the original built-in model pins for nested skipped work without changing readiness or storage", async () => {
  const { workflow, storage, store, ref, save, manifest, disconnected } =
    await setup();
  const { id } = await save(manifest);
  // The record was absent. Its required receiver never had a model turn.
  const { lease } = (await storage.claim(30000))!;
  await storage.note(lease, {
    path: ["review", "check"],
    status: "skipped",
    summary: "Missing required record",
  });
  await storage.finish(lease, "complete", { outputs: {} });
  const changes = () => store.db.prepare("select total_changes()").get();
  const before = changes();
  expect(
    buildManifest(library, disconnected, deploymentVersions({})),
  ).not.toEqual(manifest);
  expect(await workflow.replay(id)).toMatchObject({
    status: "same",
    changes: [],
    missing: [],
  });
  expect(await workflow.replay(id, ref.revision)).toMatchObject({
    status: "same",
  });
  expect(await storage.effects(id)).toEqual([]);
  expect((await workflow.check(child)).join(" ")).toMatch(
    /model .* is not connected/,
  );
  await expect(
    workflow.start({
      ...ref,
      inputs: {},
      event: { id: "manual", type: "manual" },
    }),
  ).rejects.toThrow("is not connected");
  expect(changes()).toEqual(before);
});

test("a queued job cannot use the offline catalogue to resume live execution", async () => {
  const { workflow, storage, save, manifest } = await setup();
  const { id } = await save(manifest);
  await workflow.work();
  expect(await storage.run(id)).toMatchObject({
    status: "failed",
    error: expect.stringContaining("has changed"),
  });
  expect(await storage.effects(id)).toEqual([]);
});

test("replay refuses changed dependencies, graph identities, operation pins and unverified custom pricing", async () => {
  const { workflow, storage, save, manifest } = await setup();
  const custom = original(true);
  const differentlyPriced = buildManifest(
    library,
    custom.catalog,
    custom.versions,
  );
  expect(differentlyPriced.operations).not.toEqual(manifest.operations);
  for (const pins of [
    { ...manifest, dependencies: { ...manifest.dependencies, jev: "unknown" } },
    { ...manifest, dependencies: { ...manifest.dependencies, data: "test" } },
    { ...manifest, dependencies: { data: "live", jev: jevVersionHash } },
    { ...manifest, graphs: { ...manifest.graphs, "reader@1": "changed" } },
    {
      ...manifest,
      operations: { ...manifest.operations, "reader@1/check": "changed" },
    },
    differentlyPriced,
  ]) {
    const { id } = await save(pins);
    await expect(workflow.replay(id)).rejects.toThrow("has changed");
    expect(await storage.effects(id)).toEqual([]);
  }
});

test("a reconstructed profile cannot fill in an absent source receipt", async () => {
  const { workflow, storage, save } = await setup();
  const definition = graph(
    "read",
    {},
    { pages: port("documents", false) },
    [
      op("page", "tool", {
        tool: "read-page",
        inputs: [],
        settings: [{ name: "url", value: "https://example.test/terms" }],
      }),
    ],
    ["page.found > output.pages", "page.nothing > output.pages"],
  );
  await storage.saveGraph(definition, 0);
  const { catalog, versions } = original();
  const pins = buildManifest([{ definition, revision: 1 }], catalog, versions);
  const { id } = await save(pins, definition);
  expect(await workflow.replay(id)).toMatchObject({
    status: "incomplete",
    missing: [
      {
        path: ["page"],
        reason: expect.stringContaining("No result was recorded"),
      },
    ],
  });
  expect(await storage.effects(id)).toEqual([]);
});
