import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { test, expect } from "@playwright/test";

async function editor(baseURL: string | undefined) {
  const client = new Client({ name: "node-editor", version: "1" });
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
  return { client, call };
}

test("MCP composes a connected team against older schemas, rejects stale edits and replays its handoff in Studio", async ({
  page,
  baseURL,
}) => {
  const { client, call } = await editor(baseURL);
  try {
    const graph = "handoff-" + crypto.randomUUID();
    const record = "record-" + crypto.randomUUID();
    for (const [i, fields] of [
      ["legacy"],
      ["company", "process", "clue"],
      ["replacement"],
    ].entries()) {
      const result = await call("save_data", {
        baseRevision: i,
        definition: {
          id: record,
          name: "Process evidence",
          fields: fields.map((name) => ({ name, kind: "text" })),
        },
      });
      expect(result.revision).toBe(i + 1);
    }
    const { defaultConfig } = await call("get_operation", {
      operation: "agent",
      revision: 4,
    });
    const { draft, version } = await call("begin_graph_edit", {
      graph,
      baseRevision: 0,
    });
    const card = (
      id: string,
      title: string,
      goal: string,
      name: string,
      agent: string,
      input: string,
    ) => ({
      id,
      title,
      goal,
      model: defaultConfig.model,
      prompt: "Return the company, process and clue with exact passages.",
      assumptions: [],
      stopConditions: [
        "Stop if the assigned page cannot substantiate a claim.",
      ],
      tools: ["read-page"],
      sites: ["linen.example"],
      allowedPages: ["https://linen.example/" + id],
      maxSteps: 3,
      spendingLimitCents: 10,
      routes: [
        {
          name,
          record,
          recordRevision: 2,
          when: "A dated page describes this process.",
          targets: [{ agent, input }],
        },
      ],
    });
    const team = {
      name: "Audit a returns handoff",
      agents: [
        card(
          "dispatch",
          "Dispatch researcher",
          "Identify how cages are checked.",
          "observed",
          "returns",
          "shipment",
        ),
        card(
          "returns",
          "Returns verifier",
          "Find the process for missing stock.",
          "finding",
          "output",
          "finding",
        ),
      ],
    };
    const compose = (proposal: unknown, v = version) =>
      call("compose_agent_graph", { draft, version: v, team: proposal });
    const input = {
      name: "brief",
      record,
      targets: [{ agent: "dispatch", input: "brief" }],
    };
    await expect(compose({ ...team, inputs: [input] })).rejects.toThrow(
      /recordRevision|Invalid/,
    );
    await expect(
      compose({ ...team, inputs: [{ ...input, recordRevision: 4 }] }),
    ).rejects.toThrow(/Unknown saved record revision/);
    const missing = structuredClone(team);
    missing.agents[0].routes[0].recordRevision = 4;
    await expect(compose(missing)).rejects.toThrow(
      /Unknown saved record revision/,
    );
    const unpinned = structuredClone(team);
    Reflect.deleteProperty(unpinned.agents[0].routes[0], "recordRevision");
    await expect(compose(unpinned)).rejects.toThrow(/recordRevision|Invalid/);
    const disconnected = structuredClone(team);
    disconnected.agents[0].routes[0].targets = [
      { agent: "output", input: "unrelated" },
    ];
    await expect(compose(disconnected)).rejects.toThrow(/Link the agents/);
    const pending = await call("inspect_agent_graph", { draft });
    expect(pending).toMatchObject({ version, nodes: [], edges: [] });
    const composed = await compose(team);
    expect(composed).toMatchObject({ issueCount: 0, version: version + 1 });
    await expect(compose(team)).rejects.toThrow(/version|changed|latest/i);
    await expect(compose(team, composed.version)).rejects.toThrow(
      /blank draft/,
    );
    const view = await call("inspect_agent_graph", { draft, node: "returns" });
    const pinned = "data:" + record + "@2";
    expect(view.nodes).toMatchObject([
      {
        revision: 4,
        inputs: { shipment: { type: pinned } },
        outputs: { finding: { type: pinned } },
      },
    ]);
    const edges = view.edges;
    const goal = "Identify who reconciles missing cages before billing.";
    const updated = await call("edit_graph", {
      draft,
      version: composed.version,
      changes: [{ type: "configureNode", id: "returns", config: { goal } }],
    });
    expect(
      (await call("inspect_agent_graph", { draft, node: "returns" })).edges,
    ).toEqual(edges);
    const edit = { draft, version: updated.version };
    expect((await call("compare_graph_edit", edit)).stale).toBe(false);
    await expect(call("get_graph", { graph })).rejects.toThrow();
    const ref = await call("save_graph_edit", edit);
    const saved = await call("inspect_agent_graph", {
      ...ref,
      node: "returns",
    });
    expect(saved.nodes[0].settings.config.goal).toBe(goal);
    expect(saved.outputs.finding.type).toBe(pinned);
    await page.goto("/");
    await page.getByLabel("Graph", { exact: true }).selectOption(graph);
    const cards = page.locator('.gs-card[data-agent="true"]');
    await expect(cards).toHaveCount(2);
    await expect(cards.last()).toContainText(goal);
    await expect(page.locator(".react-flow__edge-path")).toHaveCount(4);
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await page.getByRole("button", { name: "Start run" }).click();
    await expect(
      page.getByRole("region", { name: "Data: finding" }),
    ).toContainText("Returned stock", { timeout: 10000 });
    const run = new URL(page.url()).searchParams.get("run");
    const report = await call("inspect_run", { run });
    expect(report.effects.sourceReads).toBe(2);
    expect(await call("replay_run", { run })).toMatchObject({ status: "same" });
    expect(await call("inspect_run", { run })).toEqual(report);
    if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
      await page.screenshot({
        path: test.info().outputPath("saved-team-composition.png"),
        animations: "disabled",
      });
  } finally {
    await client.close();
  }
});

test("MCP builds separate agent cards and a typed handoff on a blank canvas, edits one goal and replays the run", async ({
  page,
  baseURL,
}) => {
  const { client, call } = await editor(baseURL);
  try {
    const graph = "linen-" + crypto.randomUUID();
    const { type } = await call("save_data", {
      baseRevision: 0,
      definition: {
        id: graph,
        name: "Process evidence",
        fields: ["company", "process", "clue"].map((name) => ({
          name,
          kind: "text",
        })),
      },
    });
    const { defaultConfig } = await call("get_operation", {
      operation: "agent",
      revision: 3,
    });
    const { draft } = await call("begin_graph_edit", {
      graph,
      baseRevision: 0,
      name: "Linen dispatch and returns",
    });
    let version = 1;
    async function edit(change: object) {
      const next = await call("edit_graph", {
        draft,
        version,
        changes: [change],
      });
      expect(next.version).toBe(version + 1);
      version = next.version;
      return next;
    }
    const goal = "Identify how each cage is checked at dispatch.";
    const follow = "Check how the returns team reconciles missing cages.";
    for (const first of [true, false]) {
      const id = first ? "dispatch" : "returns";
      await edit({
        type: "addNode",
        node: {
          id,
          kind: "operation",
          operation: "agent",
          revision: 3,
          title: first ? "Dispatch researcher" : "Returns verifier",
          config: {
            ...defaultConfig,
            goal: first ? goal : "Check the next handoff.",
            prompt: "Quote the assigned page and cite the team responsible.",
            tools: ["read-page"],
            sites: ["linen.example"],
            allowedPages: ["https://linen.example/" + id],
            maxSteps: 3,
            inputs: first ? [] : [{ name: "shipment", type, required: true }],
            outputs: [{ name: first ? "observed" : "finding", type }],
          },
        },
      });
    }
    await edit({
      type: "configureNode",
      id: "returns",
      config: { goal: follow },
    });
    const gap = { type: "unanswered", required: false };
    await edit({
      type: "setPorts",
      inputs: {},
      outputs: {
        finding: { type, required: false },
        noDispatch: gap,
        noReturns: gap,
      },
    });
    const connect = (
      id: string,
      from: string,
      port: string,
      to: string,
      input: string,
    ) =>
      edit({
        type: "connect",
        edge: { id, from: { node: from, port }, to: { node: to, port: input } },
      });
    await connect("handoff", "dispatch", "observed", "returns", "shipment");
    await connect("finding", "returns", "finding", "output", "finding");
    await connect("stop", "dispatch", "unanswered", "output", "noDispatch");
    await expect(call("save_graph_edit", { draft, version })).rejects.toThrow(
      /connect route/,
    );
    expect(
      (await connect("gap", "returns", "unanswered", "output", "noReturns"))
        .issueCount,
    ).toBe(0);
    const ref = await call("save_graph_edit", { draft, version });
    const view = await call("inspect_agent_graph", { ...ref, node: "returns" });
    expect(view.nodes).toMatchObject([
      {
        settings: { config: { goal: follow } },
        inputs: { shipment: { type } },
      },
    ]);
    expect(view.edges.map((e: { id: string }) => e.id)).toEqual([
      "handoff",
      "finding",
      "gap",
    ]);
    await page.goto("/");
    await page.getByLabel("Graph", { exact: true }).selectOption(graph);
    const cards = page.locator('.gs-card[data-agent="true"]');
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toContainText(goal);
    await expect(cards.last()).toContainText(follow);
    await expect(page.locator(".react-flow__edge")).toHaveCount(4);
    await expect(page.locator(".react-flow__edge-path")).toHaveCount(4);
    await expect(
      page.locator(".react-flow__edge[data-id='handoff']"),
    ).toHaveAttribute(
      "aria-label",
      "Dispatch researcher observed to Returns verifier shipment",
    );
    if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
      await page.screenshot({
        path: test.info().outputPath("mcp-connected-cards.png"),
        animations: "disabled",
      });
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await page.getByRole("button", { name: "Start run" }).click();
    await expect(
      page.getByRole("region", { name: "Data: finding" }),
    ).toContainText("Returned stock", { timeout: 10000 });
    const run = new URL(page.url()).searchParams.get("run");
    await page.getByRole("button", { name: "Inspect run history" }).click();
    const history = page.getByRole("region", { name: "Run history" });
    await expect(history).toContainText("Final outputs");
    await expect(history).toContainText("agent r3");
    await expect(history).toContainText("2 source");
    expect(
      await history.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    await expect(history).not.toContainText("Draft handoffs");
    const record = await call("get_run", { run });
    expect(record.outputOrigins).toMatchObject([
      { path: ["returns"], port: "finding", output: "finding" },
    ]);
    if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
      await page.screenshot({
        path: test.info().outputPath("run-history.png"),
        animations: "disabled",
      });
    await history
      .getByRole("button", { name: /finding.*Returns verifier/i })
      .click();
    await expect(
      page.getByRole("region", { name: "Data: observed" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "Data: finding" }),
    ).toContainText("Returned stock");
    expect(await call("replay_run", { run })).toMatchObject({ status: "same" });
    if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
      await page.screenshot({
        path: test.info().outputPath("mcp-connected-result.png"),
        animations: "disabled",
      });
  } finally {
    await client.close();
  }
});
