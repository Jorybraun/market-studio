import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { test, expect } from "@playwright/test";

test("scripted Eve authors three peers over HTTP MCP and Studio executes their pinned LangGraph join", async ({
  page,
  baseURL,
}) => {
  const client = new Client({ name: "studio-handoff", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/api/mcp", baseURL), {
      requestInit: {
        headers: {
          authorization: "Bearer browser-test-token-browser-test-token",
        },
      },
    }),
  );
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const [{ text }] = result.content as { text: string }[];
    if (result.isError) throw Error(text);
    return JSON.parse(text);
  };
  try {
    const graph = "peers-" + crypto.randomUUID();
    const proposal = await call("ask_eve", {
      definition: {
        schemaVersion: 1,
        id: graph,
        name: "Process comparison",
        inputs: {},
        outputs: {},
        nodes: [],
        edges: [],
      },
      goal: "Compare the two published procedures with the third record. https://company-00000011.example/ https://company-00000012.example/ https://company-00000021.example/",
    });
    expect(proposal.source).toBe("simulation");
    expect(proposal.preview.nodes.map((n: { id: string }) => n.id)).toEqual([
      "reader-1",
      "reader-2",
      "compare",
    ]);
    await expect(call("get_graph", { graph })).rejects.toThrow();
    for (const definition of proposal.proposal.data)
      await call("save_data", { definition, baseRevision: 0 });
    const ref = await call("save_graph", {
      definition: proposal.preview,
      baseRevision: 0,
    });
    expect(ref).toMatchObject({ graph, revision: 1 });
    const pinned = await call("inspect_agent_graph", {
      ...ref,
      node: "compare",
    });
    expect(pinned.nodes[0]).toMatchObject({
      operation: "agent",
      revision: 4,
      inputs: { source1: { required: true }, source2: { required: true } },
    });
    const start = {
      ...ref,
      requestId: crypto.randomUUID(),
      inputs: {},
      grants: ["model.call"],
    };
    await expect(call("start_run", start)).rejects.toThrow(/source.read/);
    const { run } = await call("start_run", {
      ...start,
      grants: ["source.read", "model.call"],
    });
    await expect
      .poll(async () => (await call("inspect_run", { run })).status)
      .toBe("complete");
    const original = await call("inspect_run", { run });
    expect(original).toMatchObject({
      revision: 1,
      mode: "test",
      effects: { modelCalls: 6, sourceReads: 3 },
    });
    expect(original.routes).toEqual(
      expect.arrayContaining(
        ["reader-1", "reader-2", "compare"].map((id) =>
          expect.objectContaining({
            path: [id],
            status: "complete",
            port: id === "compare" ? "finding" : "observed",
            invocations: 1,
          }),
        ),
      ),
    );
    await page.goto("/graph-studio?run=" + run);
    const cards = page.locator('.gs-card[data-agent="true"]');
    await expect(cards).toHaveCount(3);
    await expect(
      cards.filter({ hasText: "Comparison reader" }),
    ).toHaveAttribute("data-status", "complete");
    await expect(
      page.getByRole("region", { name: "Data: finding" }),
    ).toContainText("Oakline Heating");
    if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
      await page.screenshot({
        path: test.info().outputPath("three-eve-peers.png"),
        animations: "disabled",
      });
    await page.getByRole("button", { name: "Back to editing" }).click();
    await cards.filter({ hasText: "Comparison reader" }).locator("h3").click();
    await page.getByRole("tab", { name: "Config", exact: true }).click();
    await page
      .getByLabel("Step details")
      .getByRole("textbox", { name: "goal", exact: true })
      .fill(
        "Check the final process description against the two other records.",
      );
    await page.getByRole("button", { name: "Save r2", exact: true }).click();
    await expect(page.getByLabel("Save state")).toHaveText("Saved r2");
    const amended = await call("inspect_agent_graph", {
      graph,
      revision: 2,
      node: "compare",
    });
    expect(amended.edges).toEqual(pinned.edges);
    expect(amended.nodes[0].settings.config.goal).not.toBe(
      pinned.nodes[0].settings.config.goal,
    );
    expect(
      await call("inspect_agent_graph", { ...ref, node: "compare" }),
    ).toEqual(pinned);
    expect(await call("replay_run", { run })).toMatchObject({ status: "same" });
    expect(await call("inspect_run", { run })).toEqual(original);
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await page.getByRole("button", { name: "Start run" }).click();
    await expect(
      page.getByRole("region", { name: "Data: finding" }),
    ).toContainText("Oakline Heating");
    const second = new URL(page.url()).searchParams.get("run");
    expect(second).not.toBe(run);
    expect(await call("inspect_run", { run: second })).toMatchObject({
      revision: 2,
      mode: "test",
      effects: { modelCalls: 6, sourceReads: 3 },
    });
  } finally {
    await client.close();
  }
});
