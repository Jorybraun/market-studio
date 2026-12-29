import { mockModel } from "eve/evals";
import { vi, expect, it } from "vitest";
import { handle } from "../../lib/workflow-api";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { researchModelKey } from "../../lib/workflow-operations/dependencies";
import { agentVersion, type ResearchModel } from "../../lib/research";
import { graph, body, op, port } from "./fixture";
import { connect, workspace, save } from "./workspace";

const call = (name: string, input: Record<string, unknown>) => ({
  toolCalls: [{ name, input }],
});
const type = "workflow_step";
const company = port("company");
const fail = vi.fn(async () => {
  throw Error("Reader dispatched during proposal");
});
const reader: ResearchModel = {
  version: agentVersion("reader", "read-model", type),
  complete: fail,
};
const verifier: ResearchModel = {
  version: agentVersion("verifier", "check-model", type),
  complete: fail,
};
const selected = op("read", "read-facts", {
  kind: type,
  reader: "read",
  verifier: "check",
});
if (selected.kind !== "operation") throw Error("Missing reader card");
const child = graph(
  "check-site",
  { company },
  { result: company },
  [{ ...selected, revision: 2 }],
  [
    "input.company > read.company",
    "read.read > output.result",
    "read.unknown > output.result",
  ],
);
const root = graph(
  "root",
  { company },
  { result: company },
  [body("site", "subgraph", child.id)],
  ["input.company > site.company", "site.result > output.result"],
);
const definition = { ...root, nodes: [], edges: [] };

async function plan(
  a: ResearchModel | undefined,
  b: ResearchModel,
  pinned = false,
) {
  const researchModels = new Map<string, ResearchModel>([
    [researchModelKey("check", type), b],
  ]);
  if (a) researchModels.set(researchModelKey("read", type), a);
  const dependencies = { researchModels };
  const catalog = createOperationCatalog(dependencies);
  const session = connect(workspace(), catalog);
  if (pinned) await save(session, child);
  const seen: string[] = [];
  const models = {
    missing: [],
    graphBuilderModel: () =>
      mockModel(({ toolResults }) => {
        if (!toolResults.length)
          return call("validate_workflow", {
            assumptions: [],
            summary: "Check evidence using separate roles",
            subgraphs: pinned ? [] : [child],
            changes: [
              { type: "addNode", node: root.nodes[0] },
              ...root.edges.map((edge) => ({ type: "connect", edge })),
            ],
          });
        const result = toolResults[0].output as {
          draft?: string;
          problems?: string[];
        };
        if (result.draft)
          return call("propose_workflow", { draft: result.draft });
        seen.push(...(result.problems ?? []));
        return call("abstain", {
          reason: "Check the reader and verifier bindings first.",
        });
      }),
  };
  try {
    await handle(
      { ...session, dependencies, catalog, models },
      {
        op: "propose",
        definition,
        goal: "Check this company",
        workspace: crypto.randomUUID(),
        layout: {},
      },
      new AbortController().signal,
    );
    return "accepted";
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !error.message.includes("Check the reader and verifier bindings first.")
    )
      throw error;
    return seen.join(" ");
  } finally {
    expect(fail).not.toHaveBeenCalled();
    expect(
      await session.storage.graph({ graph: child.id, revision: 1 }),
    ).toEqual(pinned ? child : undefined);
    expect(await session.storage.runs()).toHaveLength(0);
  }
}
it("native validation accepts different model aliases with correct roles and exact version contracts", async () => {
  expect(await plan(reader, verifier)).toBe("accepted");
});
it("Eve refuses swapped or missing research roles in both new and saved nested graphs without altering the pin", async () => {
  expect(await plan(verifier, reader)).toContain("pinned reader model");
  expect(await plan(undefined, verifier, true)).toContain(
    "pinned reader model",
  );
  expect(await plan(reader, reader, true)).toContain("pinned verifier model");
});
it("Eve rejects a changed version and two different aliases of the same actual model", async () => {
  expect(
    await plan(
      { ...reader, version: { ...reader.version, instructionsHash: "stale" } },
      verifier,
    ),
  ).toContain("pinned reader model");
  expect(
    await plan(reader, {
      ...verifier,
      version: agentVersion("verifier", "read-model", type),
    }),
  ).toContain("independent reader and verifier");
});
