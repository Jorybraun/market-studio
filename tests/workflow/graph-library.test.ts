import { expect, it } from "vitest";
import {
  command,
  type Workspace,
} from "../../app/components/graph-studio/model";
import { handle } from "../../lib/workflow-api";
import { createOperationCatalog } from "../../lib/workflow-operations";
import { isRetired } from "../../lib/workflow-templates/origin";
import { graph } from "./fixture";
import { connect, workspace } from "./workspace";

function studio() {
  const catalog = createOperationCatalog();
  return {
    ...connect(workspace(), catalog),
    catalog,
    dependencies: {},
    models: { missing: [] },
  };
}
it("opens empty and keeps a user graph even when a former starter had the same id", async () => {
  const server = studio();
  const open = async () =>
    (await handle(
      server,
      { op: "open", workspace: crypto.randomUUID() },
      new AbortController().signal,
    )) as Workspace;
  const empty = await open();
  expect(empty.graphs).toEqual([]);
  expect(empty.planningUnavailable).toContain("Eve is offline");
  expect(await server.storage.graphs()).toEqual([]);
  const definition = graph("market-plan", {}, {}, [], []);
  const ref = await server.workflow.save(definition, 0);
  expect(await isRetired(server.storage, ref)).toBe(false);
  expect((await open()).graphs).toMatchObject([{ definition }]);
  const edited = { ...definition, name: "Edited by operator" };
  const later = await server.workflow.save(edited, 1);
  expect(await isRetired(server.storage, later)).toBe(false);
  expect(await server.storage.graph(ref)).toEqual(definition);
});
it("refuses canned proposals and stays empty without a connected Eve model", async () => {
  const server = studio();
  const request = {
    op: "propose" as const,
    workspace: crypto.randomUUID(),
    definition: graph("new-work", {}, {}, [], []),
    layout: {},
    goal: "Review my inputs",
  };
  expect(command.safeParse({ ...request, research: {} }).success).toBe(false);
  await expect(
    handle(server, request, new AbortController().signal),
  ).rejects.toThrow("Eve is not connected");
  expect(await server.storage.graphs()).toEqual([]);
  expect(await server.storage.runs()).toEqual([]);
});
