import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { test, expect } from "@playwright/test";
import type { GraphDefinition } from "../lib/workflow/contract";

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

test("HTTP MCP and Studio keep optional corroboration distinct from a required branch on the same revision", async ({
  page,
  baseURL,
}) => {
  const { client, call } = await editor(baseURL);
  try {
    const graph = "review-" + crypto.randomUUID();
    const record = "entry-" + crypto.randomUUID();
    const { type } = await call("save_data", {
      baseRevision: 0,
      definition: {
        id: record,
        name: "Process entry",
        fields: ["company", "process", "clue"].map((name) => ({
          name,
          kind: "text",
        })),
      },
    });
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
      targets: { agent: string; input: string; required?: boolean }[],
      page?: string,
    ) => ({
      id,
      title,
      goal,
      model: defaultConfig.model,
      prompt: "Use only cited observations. Leave unknown details unanswered.",
      assumptions: [],
      stopConditions: ["Stop without a dated source."],
      tools: page ? ["read-page"] : [],
      sites: page ? ["linen.example"] : [],
      allowedPages: page ? ["https://linen.example/" + page] : [],
      spendingLimitCents: 10,
      maxSteps: 3,
      routes: [
        {
          name: "observed",
          record,
          recordRevision: 1,
          when: "A dated passage supports the observation.",
          targets,
        },
      ],
    });
    const team = {
      name: "Check a shipment against returns",
      inputs: [
        {
          name: "notice",
          record,
          recordRevision: 1,
          targets: [{ agent: "returns", input: "notice" }],
        },
      ],
      agents: [
        card(
          "dispatch",
          "Dispatch desk",
          "Check how shipments are logged.",
          [
            { agent: "review", input: "shipment" },
            { agent: "strict", input: "shipment" },
          ],
          "dispatch",
        ),
        card(
          "returns",
          "Returns desk",
          "Check the returns log when available.",
          [
            { agent: "review", input: "receipt", required: false },
            { agent: "strict", input: "receipt" },
          ],
          "returns",
        ),
        card(
          "review",
          "Shipment review",
          "Review the shipment with any available receipt.",
          [{ agent: "output", input: "finding" }],
        ),
        card(
          "strict",
          "Two-source review",
          "Compare the shipment with its return receipt.",
          [{ agent: "output", input: "paired" }],
        ),
      ],
    };
    const compose = (team: unknown) =>
      call("compose_agent_graph", { draft, version, team });
    const unsafe = structuredClone(team);
    unsafe.agents[0].routes[0].targets[0].required = false;
    await expect(compose(unsafe)).rejects.toThrow(/required evidence input/);
    const ambiguous = structuredClone(team);
    ambiguous.agents[0].routes[0].targets.push({
      agent: "review",
      input: "receipt",
      required: false,
    });
    await expect(compose(ambiguous)).rejects.toThrow(/two values at once/);
    const composed = await compose(team);
    expect(composed.version).toBe(version + 1);
    const view = await call("inspect_agent_graph", { draft, node: "review" });
    expect(view.nodes[0].inputs).toEqual({
      shipment: { type, required: true },
      receipt: { type, required: false },
    });
    // The offline model uses fixed fictional pages. A typed function on
    // the graph gates the second reader on a supplied, dated notice.
    const edge = (
      id: string,
      from: string,
      port: string,
      to: string,
      input: string,
    ) => ({
      type: "connect",
      edge: { id, from: { node: from, port }, to: { node: to, port: input } },
    });
    const incoming = await call("inspect_agent_graph", {
      draft,
      node: "returns",
    });
    const edited = await call("edit_graph", {
      draft,
      version: composed.version,
      changes: [
        {
          type: "disconnect",
          id: incoming.edges.find(
            (e: { from: { node: string } }) => e.from.node === "input",
          ).id,
        },
        {
          type: "addNode",
          node: {
            id: "scope",
            title: "Receipt available?",
            kind: "operation",
            operation: "function",
            revision: 1,
            config: {
              inputs: [{ name: "notice", type, required: true }],
              outputs: [
                { name: "ready", type },
                { name: "pending", type },
              ],
              code: 'return {output:input.notice.clue.value==="Receipt filed"?"ready":"pending",value:input.notice};',
            },
          },
        },
        {
          type: "setPorts",
          inputs: view.inputs,
          outputs: { ...view.outputs, pending: { type, required: false } },
        },
        edge("notice", "input", "notice", "scope", "notice"),
        edge("ready", "scope", "ready", "returns", "notice"),
        edge("pending", "scope", "pending", "output", "pending"),
      ],
    });
    expect(edited.issues).toEqual([]);
    const ref = await call("save_graph_edit", {
      draft,
      version: edited.version,
    });
    await page.goto("/");
    await page.getByLabel("Graph", { exact: true }).selectOption(graph);
    const cardView = page
      .locator('.gs-card[data-agent="true"]')
      .filter({ hasText: "Shipment review" });
    const bothVisible = async () => {
      const second = page
        .locator('.gs-card[data-agent="true"]')
        .filter({ hasText: "Two-source review" });
      await expect(second.locator("h3")).toBeInViewport();
      await expect
        .poll(async () => {
          const a = await cardView.boundingBox();
          const b = await second.boundingBox();
          return a && b ? b.y - a.y - a.height : -1;
        })
        .toBeGreaterThan(5);
    };
    await expect(cardView).toContainText(/receipt\s+optional/i);
    await bothVisible();
    await cardView.locator("h3").click();
    const details = page.getByLabel("Step details");
    const shipment = details.getByRole("checkbox", {
      name: "Required for shipment",
    });
    const receipt = details.getByRole("checkbox", {
      name: "Required for receipt",
    });
    await expect(receipt).not.toBeChecked();
    await expect(shipment).toBeDisabled();
    await expect(details).toContainText("A missing source is unknown");
    await details
      .getByRole("group", { name: "inputs", exact: true })
      .evaluate((group) => group.scrollIntoView({ block: "center" }));
    if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
      await page.screenshot({
        path: test.info().outputPath("optional-handoff.png"),
        animations: "disabled",
      });
    await receipt.check();
    await expect(shipment).toBeEnabled();
    await expect(cardView).not.toContainText("optional");
    await receipt.uncheck();
    await expect(cardView).toContainText("optional");
    const run = async (value: string, pin = ref) => {
      const empty = { value: null, evidence: [] };
      const notice = {
        company: empty,
        process: empty,
        clue: {
          value,
          evidence: [
            {
              source: "Fictional log",
              url: null,
              observedAt: "2026-01-01",
              quote: value,
            },
          ],
        },
      };
      const { run } = await call("start_run", {
        ...pin,
        requestId: crypto.randomUUID(),
        inputs: { notice },
        grants: ["model.call", "source.read"],
      });
      await expect
        .poll(async () => (await call("inspect_run", { run })).status)
        .toBe("complete");
      expect(await call("replay_run", { run })).toMatchObject({
        status: "same",
      });
      return run as string;
    };
    const both = await run("Receipt filed");
    const one = await run("Receipt pending");
    const check = (node: string, port: string | null) => ({
      path: [node],
      expected: [
        { status: port ? "complete" : "skipped", port, invocations: 1 },
      ],
    });
    // The scripted input-only reviewers decline to invent an answer.
    const evaluation = await call("evaluate_run_routes", {
      cases: [
        {
          run: both,
          checks: [
            check("returns", "observed"),
            check("review", "unanswered"),
            check("strict", "unanswered"),
          ],
        },
        {
          run: one,
          checks: [
            check("returns", null),
            check("review", "unanswered"),
            check("strict", null),
          ],
        },
      ],
    });
    expect(evaluation).toMatchObject({
      revision: 1,
      evidence: "Synthetic conformance",
      totals: { matched: 6, total: 6 },
    });
    const activity = await call("inspect_run", { run: one });
    expect(activity.activity.cards).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: ["review"],
          effects: expect.objectContaining({ modelCalls: 1 }),
        }),
        expect.objectContaining({
          path: ["strict"],
          effects: expect.objectContaining({ modelCalls: 0 }),
          skipped: 1,
        }),
      ]),
    );
    await receipt.check();
    await page.getByRole("button", { name: "Save r2", exact: true }).click();
    await expect(page.getByLabel("Save state")).toHaveText("Saved r2");
    for (const revision of [1, 2]) {
      const saved = await call("inspect_agent_graph", {
        graph,
        revision,
        node: "review",
      });
      expect(saved.nodes[0].inputs.receipt).toEqual({
        type,
        required: revision === 2,
      });
      expect(saved.edges).toEqual(view.edges);
    }
    expect(await call("replay_run", { run: one })).toMatchObject({
      status: "same",
    });
    await page.goto("/graph-studio?run=" + one);
    await expect(page.getByLabel("Runs", { exact: true })).toHaveValue(one);
    await bothVisible();
    await expect(cardView).toHaveAttribute("data-status", "complete");
    await expect(
      page
        .locator('.gs-card[data-agent="true"]')
        .filter({ hasText: "Two-source review" }),
    ).toHaveAttribute("data-status", "skipped");
    await expect(cardView).toContainText("optional");
    if (process.env.STUDIO_CAPTURE_SYNTHETIC_PREVIEW === "1")
      await page.screenshot({
        path: test.info().outputPath("recorded-handoffs.png"),
        animations: "disabled",
      });
    await test.step("MCP and Studio block an all-optional reviewer and an optional lookup after composition, then accept a repaired draft", async () => {
      const saved = await call("get_graph", { graph, revision: 2 });
      const original: GraphDefinition = saved.definition;
      const pending = await call("begin_graph_edit", {
        graph,
        baseRevision: 2,
      });
      const edit = { draft: pending.draft, version: pending.version };
      const update = async (config: Record<string, unknown>) => {
        const result = await call("edit_graph", {
          ...edit,
          changes: [{ type: "configureNode", id: "review", config }],
        });
        edit.version = result.version;
        return result.issues;
      };
      const receipt = { name: "receipt", type, required: false };
      const shipment = { name: "shipment", type };
      const lookup = {
        name: "find_receipt",
        input: "receipt",
        description: "Find a cited shipment receipt.",
      };
      for (const { config, reason } of [
        {
          config: { inputs: [{ ...shipment, required: false }, receipt] },
          reason:
            "review needs at least one connected required evidence input.",
        },
        {
          config: { inputs: [shipment, receipt], lookups: [lookup] },
          reason: "review.receipt is a lookup input and must be required.",
        },
      ]) {
        expect(await update(config)).toEqual([reason]);
        const review = await call("compare_graph_edit", edit);
        expect(review.preflight.checks[0].issues).toEqual([reason]);
        await expect(call("save_graph_edit", edit)).rejects.toThrow(reason);

        const definition = structuredClone(original);
        const node = definition.nodes.find((n) => n.id === "review");
        if (node?.kind !== "operation") throw Error("Expected a reviewer");
        Object.assign(node.config, config);
        const checked = await call("check_graph", { definition });
        expect(checked.issues).toEqual([{ message: reason }]);
        const save = { definition, baseRevision: 2, layout: saved.layout };
        await expect(call("save_graph", save)).rejects.toThrow(reason);
        // Bypass the checkbox guard and send the identical edit to Studio.
        const response = await page.request.post("/api/workflow", {
          headers: { origin: new URL(page.url()).origin },
          data: {
            ...save,
            op: "save",
            workspace: crypto.randomUUID(),
            baseLayoutRevision: 1,
          },
        });
        expect(response.status()).toBe(422);
        expect(await response.json()).toEqual({ error: reason });
        expect((await call("get_graph", { graph })).revision).toBe(2);
      }
      // Keep the lookup and restore a required source for it.
      expect(
        await update({
          inputs: [
            { ...shipment, required: false },
            { ...receipt, required: true },
          ],
        }),
      ).toEqual([]);
      const repaired = await call("save_graph_edit", edit);
      expect(repaired).toMatchObject({ graph, revision: 3 });
      expect(
        (await call("preflight_graph", { graph, revision: 3 })).checks[0]
          .issues,
      ).toEqual([]);
      const current = await call("inspect_agent_graph", {
        graph,
        revision: 3,
        node: "review",
      });
      expect(current.nodes[0].inputs).toEqual({
        shipment: { type, required: false },
        receipt: { type, required: true },
      });
      expect(current.nodes[0].settings.config.lookups).toEqual([lookup]);
      const missing = await run("Receipt pending", { graph, revision: 3 });
      const after = await call("inspect_run", { run: missing });
      expect(after.activity.cards).toContainEqual(
        expect.objectContaining({
          path: ["review"],
          skipped: 1,
          effects: expect.objectContaining({ modelCalls: 0 }),
        }),
      );
      expect(await call("replay_run", { run: one })).toMatchObject({
        status: "same",
      });
      expect(await call("inspect_run", { run: one })).toEqual(activity);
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
