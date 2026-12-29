import { it, expect, vi } from "vitest";
import { marketPreset } from "../../lib/agents/source-planner/markets";
import {
  converse,
  validateWorkflow,
} from "../../lib/agents/source-planner/workflow";
import {
  applyCanvasActions,
  canvasAction,
  canvasContext,
  firstQuestion,
} from "../../lib/ingest/conversation";
import { GTM_STAGE_TEMPLATES, initialPlan, plan } from "../../lib/ingest/plan";
const request = {
  history: [],
  message: "Find freight operators",
  fresh: true,
  canvas: "{}",
};
it("manual sources keep their limits while added agents share a request budget", () => {
  const original = initialPlan();
  const manual = original.sources[0];
  if (manual.kind !== "search") throw Error("Expected search");
  manual.read = 20;
  const mixed = plan.parse(
    applyCanvasActions(original, [
      {
        action: "searchAgent",
        target: "new",
        values: [
          "Mandates",
          "UK advisers",
          "new mandates",
          "completed transactions",
        ],
      },
    ]).plan,
  );
  expect(() => validateWorkflow(mixed)).not.toThrow();
  expect(() =>
    validateWorkflow({
      ...mixed,
      brief: {
        ...mixed.brief,
        planner: "local-rules-v1",
        reviewQuestion: "Check the mandate?",
      },
    }),
  ).toThrow(/request limit/);
  const agent = mixed.sources[1];
  if (agent.kind !== "search") throw Error("Expected search");
  agent.read = 10;
  mixed.sources.push({ ...agent, id: "search3" });
  expect(() => validateWorkflow(mixed)).toThrow(/request limit/);
});
it("a source plan proposes a bounded search agent and revises both searches without changing other sources", async () => {
  const original = initialPlan();
  const turn = await converse(
    {
      ...request,
      fresh: false,
      message: "Add a search agent for UK advisers",
      canvas: JSON.stringify(canvasContext(original, "")),
    },
    async () => ({
      reply: "Review the two searches.",
      draft: null,
      actions: [
        {
          action: "searchAgent",
          target: "new",
          values: [
            "Mandates",
            "UK advisers",
            "new mandate",
            "completed transactions",
          ],
        },
      ],
    }),
  );
  const draft = applyCanvasActions(original, turn.actions);
  expect(draft.focus).toBe("search2");
  expect(draft.plan.sources[0]).toEqual(original.sources[0]);
  const edited = applyCanvasActions(draft.plan, [
    { action: "objective", target: draft.focus, values: ["Irish advisers"] },
  ]);
  const parsed = plan.parse(edited.plan);
  validateWorkflow(parsed);
  const agent = parsed.sources[1];
  if (agent.kind !== "search") throw Error("Expected search");
  expect(agent.queries).toEqual([
    "Irish advisers new mandate",
    "Irish advisers completed transactions",
  ]);
  expect(canvasContext(parsed, draft.focus).sources[1]).toMatchObject({
    agent: { name: "Mandates", objective: "Irish advisers" },
  });
  expect(draft.plan.sources[1]).toMatchObject({
    queries: ["UK advisers new mandate", "UK advisers completed transactions"],
  });
  for (const change of [
    { account: true },
    { queries: ["unexpected", "query"] },
    { agent: { ...agent.agent, contrary: "new mandate" } },
  ]) {
    expect(
      plan.safeParse({ ...parsed, sources: [{ ...agent, ...change }] }).success,
    ).toBe(false);
  }
  expect(() =>
    applyCanvasActions(parsed, [
      {
        action: "queries",
        target: draft.focus,
        values: ["raw search", "different search"],
      },
    ]),
  ).toThrow(/terms/);
  expect(() =>
    applyCanvasActions(parsed, [
      {
        action: "objective",
        target: draft.focus,
        values: ["https://fictional.example"],
      },
    ]),
  ).toThrow();
});
it("accepts public email workflow topics but blocks contact details before generation", async () => {
  const input = (query: string) => ({
    ...request,
    canvas: JSON.stringify({ sources: [{ queries: [query] }] }),
  });
  const reply = async () => ({
    reply: "Review email automation.",
    actions: [],
    draft: null,
  });
  await expect(
    converse(input("email automation"), reply),
  ).resolves.toMatchObject({ actions: [] });
  for (const query of [
    "private emails",
    "email addresses",
    "email automation a@example.org",
  ])
    await expect(converse(input(query), reply)).rejects.toThrow(/contact data/);
});

it("local card navigation ignores unused company links and unrelated stage text", async () => {
  const { thesis } = marketPreset("pipey");
  const navigate = {
    ...request,
    fresh: false,
    message: "Open buyer",
    canvas: JSON.stringify({ brief: { thesis } }),
  };
  const inputs = [
    { ...navigate, company: "We build workflows at https://fictional.example" },
    {
      ...navigate,
      canvas: JSON.stringify({
        brief: { thesis },
        stages: [{ objective: "Research password rotation" }],
      }),
    },
  ];
  const generate = vi.fn();
  for (const input of inputs) {
    expect((await converse(input)).actions).toEqual([
      { action: "open", target: "buyer", values: [] },
    ]);
    await expect(converse(input, generate)).rejects.toThrow(/contact/);
  }
  expect(generate).not.toHaveBeenCalled();
  await expect(
    converse({
      ...navigate,
      message: "Why this market?",
      canvas: JSON.stringify({
        brief: { thesis: { ...thesis, rationale: "test@example.org" } },
      }),
    }),
  ).rejects.toThrow(/contact/);
});

it("local follow-ups use current assumptions without replacing the plan or running sources", async () => {
  const { draft } = await converse({ ...request, preset: "pipey" });
  if (!draft?.brief.thesis) throw Error("Missing example");
  draft.brief.thesis.hold = "Check the original listing first";
  const ask = (message: string) =>
    converse({
      ...request,
      message,
      fresh: false,
      canvas: JSON.stringify(canvasContext(draft, "market")),
    });
  expect((await ask("Why this market?")).reply).toContain(
    draft.brief.thesis.rationale,
  );
  expect((await ask("What would disprove this?")).reply).toContain(
    draft.brief.thesis.hold,
  );
  expect((await ask("open ICP")).actions).toEqual([
    { action: "open", target: "buyer", values: [] },
  ]);
  const turn = await ask("Set the buyer to Head of Delivery");
  expect(turn.draft).toBeUndefined();
  expect(applyCanvasActions(draft, turn.actions).plan).toEqual({
    ...draft,
    brief: {
      ...draft.brief,
      thesis: { ...draft.brief.thesis, buyer: "Head of Delivery" },
    },
  });
  for (const text of [
    "Approve and run everything",
    "Buyer: X",
    "Should we set owner to Fred?",
    "Find other companies",
    "Change unknown to something",
  ])
    expect((await ask(text)).actions).toEqual([]);
  await expect(ask("Buyer: test@example.org")).rejects.toThrow(/contact data/);
});

it("shares selected card settings and routes without sending website paths or blocking safe chat", async () => {
  const stages = Object.values(GTM_STAGE_TEMPLATES);
  const config = {
    ...initialPlan(),
    stages,
    sources: [
      {
        kind: "website" as const,
        id: "website1",
        seeds: ["https://freight.example/internal?test=1"],
        path: "/internal",
        pages: 1,
        depth: 0,
      },
    ],
  };
  for (const id of [
    "market",
    "criteria",
    "packet",
    "website1",
    ...stages.map((s) => s.id),
  ]) {
    const context = canvasContext(config, id);
    expect(
      context.selectedCard?.contract?.failureRoutes.length,
    ).toBeGreaterThan(0);
    const canvas = JSON.stringify(context);
    expect(canvas).not.toContain("internal?");
    expect(canvas).not.toContain("/internal");
    await expect(
      converse({ ...request, canvas }, async () => ({
        reply: "Ready",
        draft: null,
        actions: [],
      })),
    ).resolves.toMatchObject({ reply: "Ready" });
  }
});

it("supports clarification and a validated research draft from an answer", async () => {
  const ask = await converse(request, async () => ({
    reply: "What region?",
    draft: null,
    actions: [],
  }));
  expect(ask.draft).toBeUndefined();
  const turn = await converse(
    {
      ...request,
      message: "UK",
      history: [{ role: "assistant", text: ask.reply }],
    },
    async (context) => {
      expect(context).toContain("What region?");
      return {
        reply: "Check their customs workflows.",
        actions: [],
        draft: {
          name: "Freight",
          thesis: {
            segment: "UK freight forwarders",
            alternative: "Customs brokers",
            rationale:
              "Verify how often carriers rekey forms before expanding to brokers.",
            icp: "Forwarders checking import declarations",
            buyer: "Customs operations manager",
            approver: "Operations director",
            trigger: "New customs clerk listing",
            window: "Open within 30 days",
            exclusions: "Self-service clearance only",
            hold: "Conflicting descriptions of manual checks",
          },
          goal: "Find UK freight operators",
          source: "services",
          query: "UK freight customs checks",
          counterQuery: "automated freight customs",
          clues: ["customs review", "import documents"],
          against: "automated customs",
          check: "Which freight steps need people?",
        },
      };
    },
  );
  expect(turn.draft?.brief.geography).toBe("GB");
  expect(turn.draft?.brief.thesis?.buyer).toBe("Customs operations manager");
  const edited = applyCanvasActions(turn.draft!, [
    { action: "thesis", target: "buyer", values: ["UK trade lead"] },
  ]);
  expect(edited.focus).toBe("buyer");
  expect(edited.plan.brief.thesis?.buyer).toBe("UK trade lead");
  expect(turn.draft?.brief.thesis?.buyer).toBe("Customs operations manager");
  expect(canvasContext(edited.plan, "buyer").handoff?.passesTo).toBe(
    "Signal & holds",
  );
  expect(canvasContext(edited.plan, "signal").handoff?.passesTo).toBe(
    "Source planner",
  );
  expect(() =>
    applyCanvasActions(edited.plan, [
      { action: "thesis", target: "limits", values: ["unlimited"] },
    ]),
  ).toThrow();
  expect(turn.draft?.sources).toHaveLength(1);
  const { plan } = applyCanvasActions(turn.draft!, [
    { action: "add", target: "website", values: [] },
    {
      action: "websites",
      target: "website1",
      values: ["https://freight.example"],
    },
  ]);
  expect(plan.sources[1]).toMatchObject({ pages: 1, depth: 0 });
  expect(() => validateWorkflow(plan)).not.toThrow();
  const empty = applyCanvasActions(turn.draft!, [
    { action: "add", target: "website", values: [] },
  ]).plan;
  const reply = applyCanvasActions(empty, [
    {
      action: "websites",
      target: "website1",
      values: ["https://freight.example"],
    },
  ]);
  expect(reply.plan).toEqual(plan);
  expect(() => validateWorkflow(reply.plan)).not.toThrow();
});
it("only needs the new address to extend a website card without losing existing URLs", async () => {
  const first = "https://first.example/services";
  const second = "https://second.example";
  const target = "website1";
  const { plan } = applyCanvasActions({ ...initialPlan(), sources: [] }, [
    { action: "add", target: "website", values: [] },
    { action: "websites", target, values: [first] },
  ]);
  const turn = await converse(
    { ...request, fresh: false, message: second },
    async () => ({
      reply: "Added",
      draft: null,
      actions: [{ action: "websites", target, values: [second, second] }],
    }),
  );
  expect(applyCanvasActions(plan, turn.actions).plan.sources[0]).toMatchObject({
    seeds: [first, second],
    pages: 2,
    depth: 0,
  });
  expect(plan.sources[0]).toMatchObject({ seeds: [first] });
});

it("rejects an out-of-scope website reply even alongside a valid address", () => {
  const original = {
    ...initialPlan(),
    sources: [
      {
        id: "website1",
        kind: "website" as const,
        seeds: ["https://freight.example/services"],
        path: "/services/",
        pages: 2,
        depth: 1,
      },
    ],
  };
  const append = (suffix: string) =>
    applyCanvasActions(original, [
      {
        action: "websites",
        target: "website1",
        values: ["https://other.example/" + suffix],
      },
    ]);
  expect(() => append("services-old")).toThrow(/within/);
  expect(append("services").plan.sources[0]).toMatchObject({
    pages: 2,
    depth: 1,
  });
  expect(append("services/public").plan.sources[0]).toMatchObject({
    pages: 2,
    depth: 1,
  });
  expect(original.sources[0].seeds).toHaveLength(1);
});

it("rejects authority changes, invented URLs and invalid batches without mutating the draft", async () => {
  for (const action of [
    "start",
    "grant",
    "save",
    "approve",
    "fetch",
    "run",
    "model",
  ])
    expect(
      canvasAction.safeParse({ action, target: "search1", values: [] }).success,
    ).toBe(false);
  await expect(
    converse(request, async () => ({
      reply: "Website",
      draft: null,
      actions: [
        {
          action: "websites",
          target: "website1",
          values: ["https://fictional.example"],
        },
      ],
    })),
  ).rejects.toThrow(/Include each/);
  const original = initialPlan();
  const copy = structuredClone(original);
  expect(() =>
    applyCanvasActions(original, [
      { action: "add", target: "identity", values: [] },
      { action: "remove", target: "market", values: [] },
    ]),
  ).toThrow();
  expect(original).toEqual(copy);
});

it("keeps a seller pitch out of local buyer searches and drafts on clarification", async () => {
  const message = "We recruit engineers to ship customer integrations.";
  const turn = await converse({ ...request, message });
  expect(turn.draft).toBeUndefined();
  expect(turn.reply).toContain("Which companies");
  const { draft } = await converse({
    ...request,
    message: "Find UK employers hiring integration engineers",
    history: [
      { role: "user", text: message },
      { role: "assistant", text: turn.reply },
    ],
  });
  expect(draft?.brief.thesis?.icp).toBe(
    "UK employers hiring integration engineers",
  );
  expect(JSON.stringify(draft?.sources)).not.toContain("We recruit");
});

it("does not mistake shipping software releases for freight", async () => {
  const { draft } = await converse({
    ...request,
    interview: true,
    company: "We build deployment tools",
    history: [{ role: "user", text: "shipping software releases" }],
    message: "I don't know",
  });
  expect(draft?.name).toBe("enterprise software vendors");
});

it("keeps explicit UK-only buyers in the suggested niche and searches", async () => {
  const { draft } = await converse({
    ...request,
    interview: true,
    company: "We place candidates for UK-only buyers",
    history: [{ role: "user", text: "forward deployed engineers" }],
    message: "I don't know",
  });
  expect(draft?.name).toBe("UK enterprise software vendors");
  expect(draft?.brief.geography).toBe("GB");
  expect(draft?.sources[0]).toMatchObject({
    queries: [expect.stringMatching(/^UK /), expect.stringMatching(/^UK /)],
  });
});

it("asks about placement only for an explicit placement offer", () => {
  for (const offer of [
    "We sell staff scheduling software",
    "We provide payroll automation for temporary staffing firms",
  ]) {
    expect(firstQuestion(offer)).toContain("specific task");
  }
  expect(firstQuestion("We place experienced nurses")).toContain(
    "role or specialty",
  );
  expect(firstQuestion("We place orders with suppliers")).toContain(
    "specific task",
  );
  expect(firstQuestion("We provide temporary staffing")).toContain(
    "kind of candidate",
  );
  expect(firstQuestion("We sell software that screens candidates")).toContain(
    "specific task",
  );
  expect(firstQuestion("We're selling candidates")).toContain(
    "kind of candidate",
  );
});

it("interviews a first-time seller without counting uncertainty as a buyer or evidence", async () => {
  const history: { role: "user" | "assistant"; text: string }[] = [];
  const send = async (message: string) => {
    const result = await converse({
      ...request,
      history,
      interview: true,
      message,
    });
    history.push(
      { role: "user", text: message },
      { role: "assistant", text: result.reply },
    );
    return result;
  };
  for (const message of [
    "We automate customs checks with software in the UK",
    "checking declarations",
  ]) {
    const turn = await send(message);
    expect(turn.reply.match(/\?/g)).toHaveLength(1);
    expect(turn.draft).toBeUndefined();
    expect(turn.actions).toEqual([]);
  }
  for (const answer of [
    "I don't know",
    "I don’t know yet",
    "We're not sure yet.",
  ]) {
    const suggested = await send(answer);
    expect(suggested.draft?.name).toBe("freight forwarders");
    expect(suggested.draft?.brief.geography).toBe("any");
  }
  const us = await send("US freight firms");
  expect(us.draft?.brief.geography).toBe("any");
  const { draft } = await send("UK freight firms");
  expect(draft?.brief).toMatchObject({
    planner: "local-rules-v1",
    geography: "GB",
    clues: ["new trade route", "customs declarations"],
    against: ["automated clearance"],
  });
  expect(draft?.brief.question).toContain("We automate customs checks");
  expect(draft?.sources).toMatchObject([
    {
      kind: "search",
      queries: [
        "UK freight firms new trade route case studies",
        "UK freight firms automated clearance",
      ],
    },
  ]);
});

it.each([
  "We review the website for accessibility.",
  "Review orders placed through the website",
  "Review the sales per site",
  "Check the website for billing errors",
])("keeps %s as an offer rather than requesting a URL", async (message) => {
  const turn = await converse({ ...request, interview: true, message });
  expect(turn.reply).toBe(firstQuestion(message));
});

it.each([
  "Can you read my website?",
  "Could you take a look at our website?",
  "Could you take a quick look at our new website?",
  "Could you look at our French website?",
  "Please check our new company website",
  // Older messages may address the retired planner by name.
  "Eve, please check our site",
])(
  "asks for a website address without counting %s as an interview answer",
  async (message) => {
    const turn = await converse({
      ...request,
      interview: true,
      message,
    });
    expect(turn).toMatchObject({
      actions: [],
      reply: expect.stringContaining("Paste the public website address"),
    });
    expect(turn.draft).toBeUndefined();
    const next = await converse({
      ...request,
      interview: true,
      history: [
        { role: "assistant", text: firstQuestion() },
        { role: "user", text: message },
        { role: "assistant", text: turn.reply },
      ],
      company: "We place candidates in technical roles.",
      message: "forward deployed engineers",
    });
    expect(next.reply).toContain("What kind of company");
  },
);

it("rejects premature drafts, multiple questions and canvas edits during the interview", async () => {
  const first = {
    ...request,
    interview: true,
    message: "We recruit engineers",
  };
  for (const response of [
    { reply: "What work? Which company?", actions: [], draft: null },
    {
      reply: "Which company?",
      actions: [{ action: "open", target: "market", values: [] }],
      draft: null,
    },
    {
      reply: "Ready.",
      actions: [],
      draft: {
        goal: "Find software firms",
        name: "Software",
        source: "services",
        query: "developers onboarding",
        clues: ["developer", "onboarding"],
        against: "partner",
        counterQuery: "software partner",
        check: "Who handles deployment?",
      },
    },
  ])
    await expect(converse(first, async () => response)).rejects.toThrow(
      /interview step/,
    );
  await expect(converse({ ...first, fresh: false })).rejects.toThrow(
    /cannot replace/,
  );
});

it.each([undefined, "pipey" as const])(
  "routes a fresh prompt with starter %s through the configured planner without fallback",
  async (preset) => {
    vi.stubEnv("STUDIO_AGENT_BASE_URL", "https://planner.example/v1");
    vi.stubEnv("STUDIO_AGENT_API_KEY", "fixture");
    vi.stubEnv("STUDIO_AGENT_MODEL", "fictional");
    const { goal, thesis, proposal } = marketPreset("pipey");
    const buyer = "UK customer platform lead";
    const response = {
      reply: "Check launch responsibility before accepting a title.",
      actions: [],
      draft: { ...proposal, goal, thesis: { ...thesis, buyer } },
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          choices: [{ message: { content: JSON.stringify(response) } }],
        }),
      );
    vi.stubGlobal("fetch", fetcher);
    try {
      const input = {
        ...request,
        message:
          "Which London teams need engineers who ship customer integrations?",
        preset,
        company: preset
          ? undefined
          : "We recruit engineers to deliver customer integrations.",
      };
      await expect(converse(input)).rejects.toThrow(/could not finish/);
      const { draft } = await converse(input);
      expect(fetcher).toHaveBeenCalledTimes(2);
      const body = JSON.parse(String(fetcher.mock.calls[1][1]?.body));
      const user = JSON.parse(body.messages[1].content);
      expect(user.seller).toEqual(input.company);
      expect(JSON.parse(user.goal).starter).toEqual(
        preset && marketPreset(preset),
      );
      expect(body.messages[0].content).toContain("without an interview");
      expect(body.messages[0].content).toContain("Propose a source plan");
      expect(body.messages[0].content).not.toMatch(/\bEve\b/i);
      expect(draft?.brief).toMatchObject({
        planner: "managed-agent-v1",
        plannerModel: "fictional",
        thesis: { buyer },
      });
      expect(draft?.brief.starter).toBe(preset);
      expect(draft?.limits.paidCalls).toBe(0);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  },
);

it("carries interview context into a managed planner, surfaces failure, and validates a stubbed signal on retry", async () => {
  vi.stubEnv("STUDIO_AGENT_BASE_URL", "https://planner.example/v1");
  vi.stubEnv("STUDIO_AGENT_API_KEY", "fixture");
  vi.stubEnv("STUDIO_AGENT_MODEL", "fictional");
  const respond = (turn: unknown) =>
    Response.json({
      choices: [{ message: { content: JSON.stringify(turn) } }],
    });
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      respond({
        reply: "What kind of company could need customer deployments?",
        draft: null,
        actions: [],
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      respond({
        reply: "Test for rollouts versus a partner-led implementation.",
        actions: [],
        draft: {
          name: "Software rollouts",
          goal: "Find enterprise vendors that may need deployment engineers",
          source: "case studies",
          query: "enterprise software customer rollout",
          clues: ["customer rollout", "custom integration"],
          against: "implementation partner",
          counterQuery: "enterprise software implementation partner",
          check: "Who ships the integration?",
        },
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  try {
    const first = {
      ...request,
      interview: true,
      company: "We place forward deployed engineers.",
      message: "We sell candidate placements",
    };
    const question = await converse(first);
    const next = {
      ...first,
      message: "Enterprise software vendors",
      history: [
        { role: "user" as const, text: first.message },
        { role: "assistant" as const, text: question.reply },
      ],
    };
    await expect(converse(next)).rejects.toThrow(/could not finish/);
    const { draft } = await converse(next);
    expect(fetcher).toHaveBeenCalledTimes(3);
    const body = JSON.parse(String(fetcher.mock.calls[2][1]?.body));
    expect(body.messages[0].content).toContain("first customer");
    expect(body.messages[0].content).not.toMatch(/\bEve\b/i);
    const { goal, seller } = JSON.parse(body.messages[1].content);
    expect(seller).toBe(first.company);
    expect(JSON.parse(goal)).toMatchObject({
      history: next.history,
      message: next.message,
    });
    expect(draft?.brief).toMatchObject({
      planner: "managed-agent-v1",
      plannerModel: "fictional",
      clues: ["customer rollout", "custom integration"],
      against: ["implementation partner"],
    });
    expect(draft?.limits.paidCalls).toBe(0);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
