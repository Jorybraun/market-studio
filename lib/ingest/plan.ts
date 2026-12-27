import { z } from "zod";
import { industries } from "../contracts";
const name = z.string().trim().min(1).max(80);
const id = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/);
export function webUrl(value: string) {
  if (!URL.canParse(value)) return null;
  const u = new URL(value);
  return /^https?:$/.test(u.protocol) && !u.username && !u.password ? u : null;
}
export function withinPath(url: URL, prefix: string) {
  const root = prefix.replace(/\/+$/, "");
  return url.pathname === root || url.pathname.startsWith(root + "/");
}
const common = new Set(
  "and the for with from that this are was were has have who which into our your their they you its not all any can will per via out over than".split(
    " ",
  ),
);
export const stem = (v: string) =>
  v.length > 5 ? v.replace(/(?:ingly|edly|ings?|ed|ly|es|s)$/, "") : v;
export const keywords = (v: string) => [
  ...new Set(
    (v.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])
      .filter((t) => !common.has(t))
      .map(stem),
  ),
];
const website = z.strictObject({
  id,
  kind: z.literal("website"),
  seeds: z
    .array(
      z
        .string()
        .max(500)
        .refine((v) => !!webUrl(v), "Use a full http or https address"),
    )
    .min(1, "Add at least one website address")
    .max(5),
  path: z.string().regex(/^\/[^?#\s]*$/, "Start the path with /"),
  pages: z.int().min(1).max(50),
  depth: z.int().min(0).max(3),
});
const phrase = z
  .string()
  .trim()
  .min(3)
  .max(120)
  .refine((v) => keywords(v).length > 0, "Use a more specific clue");
const term = phrase
  .max(99)
  .regex(/^(?!.*https?:\/\/).+$/i, "Use search terms, not URLs");
export const searchAgent = z
  .strictObject({
    name,
    objective: term,
    supporting: term,
    contrary: term,
  })
  .refine(
    (a) => a.supporting.toLowerCase() !== a.contrary.toLowerCase(),
    "Use different supporting and contrary terms",
  );
export type SearchAgent = z.infer<typeof searchAgent>;

export function agentQueries(agent: SearchAgent) {
  return [agent.supporting, agent.contrary].map((terms) =>
    [agent.objective.trim(), terms.trim()].join(" ").trim(),
  );
}

const search = z
  .strictObject({
    id,
    kind: z.literal("search"),
    agent: searchAgent.optional(),
    queries: z.array(z.string().trim().min(3).max(200)).max(8),
    results: z.int().min(1).max(10),
    read: z.int().min(0).max(40),
    exclude: z.array(z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/)).max(30),
    account: z.boolean(),
  })
  .refine(
    (s) =>
      !s.agent ||
      (!s.account &&
        s.queries.length === 2 &&
        agentQueries(s.agent).every((query, i) => query === s.queries[i])),
    "Review the search agent’s exact queries before saving",
  );
const monid = z.strictObject({
  id,
  kind: z.literal("monid"),
  provider: z.string().regex(/^[a-z0-9_-]{1,40}$/, "Add a Monid provider"),
  endpoint: z
    .string()
    .regex(/^\/[\w./-]{1,200}$/, "Start the Monid tool path with /"),
  input: z
    .string()
    .max(5000)
    .refine((v) => {
      try {
        const x = JSON.parse(v);
        return !!x && typeof x === "object" && !Array.isArray(x);
      } catch {
        return false;
      }
    }, "Tool input must be a JSON object"),
  records: z.int().min(1).max(100),
  maxUsd: z.number().min(0).max(5),
});
const registry = z.strictObject({
  id,
  kind: z.literal("registry"),
  sic: z
    .array(z.string().refine((v) => Object.hasOwn(industries, v)))
    .min(1, "Choose an industry")
    .max(12)
    .refine((v) => new Set(v).size === v.length),
  status: z.enum(["active", "dissolved", "liquidation"]),
  records: z.int().min(1).max(1000),
});
export type Finding = Mention & {
  document: number;
  url: string;
  title: string;
};
export const GATEWAY_MODELS = [
  "anthropic/claude-sonnet-5.6",
  "anthropic/claude-opus-5.6",
  "openai/gpt-6-luna",
  "openai/gpt-6.3-astra",
  "openai/gpt-6.2-sol",
  "google/gemini-3.1-pro-preview",
  "google/gemini-3-flash",
] as const;
export const DEFAULT_GATEWAY_MODEL = GATEWAY_MODELS[0];
export type PlannerRuntime =
  | { kind: "vercel-ai-gateway" | "managed-agent-v1"; model: string }
  | { kind: "local-rules-v1" | "unavailable" };
export const gtmStageId = z.enum([
  "source-planner",
  "identity",
  "enrichment",
  "qualification",
  "outcome",
]);
export type GtmStageId = z.infer<typeof gtmStageId>;
export const gtmStage = z.strictObject({
  id: gtmStageId,
  title: z.string().trim().min(2).max(60),
  kind: z.enum(["agent", "function", "gate"]),
  role: z.string().trim().min(2).max(60),
  model: z.string().trim().min(1).max(120).optional(),
  objective: z.string().trim().min(4).max(240),
});
export type GtmStage = z.infer<typeof gtmStage>;
export const GTM_STAGE_TEMPLATES: Record<
  GtmStageId,
  Omit<GtmStage, "model">
> = {
  "source-planner": {
    id: "source-planner",
    title: "Source planner",
    kind: "agent",
    role: "Source planning agent",
    objective:
      "Turn the market thesis into bounded search queries, approved websites, registries and counterexample queries within budget.",
  },
  identity: {
    id: "identity",
    title: "Identity & cohort",
    kind: "function",
    role: "Canonical entity resolver",
    objective:
      "Resolve legal entities by registry number before domain, hold fuzzy matches for review and freeze the point-in-time cohort.",
  },
  enrichment: {
    id: "enrichment",
    title: "Enrich cohort",
    kind: "agent",
    role: "Cohort enrichment agent",
    objective:
      "Collect dated public filings, pages, jobs, news and public business roles for frozen cohort members without inventing scores.",
  },
  qualification: {
    id: "qualification",
    title: "Qualification rule",
    kind: "function",
    role: "Scientific rule comparison",
    objective:
      "Apply one versioned typed rule to the frozen cohort and report exact joined, left, changed, retained and unknown accounts.",
  },
  outcome: {
    id: "outcome",
    title: "Outcome evaluation",
    kind: "gate",
    role: "Independent outcome gate",
    objective:
      "Track independently verified commercial outcomes after human-approved actions to test whether signals predict results.",
  },
};
export function defaultGtmStages(model?: string): GtmStage[] {
  return [
    {
      ...GTM_STAGE_TEMPLATES["source-planner"],
      ...(model ? { model } : {}),
    },
    { ...GTM_STAGE_TEMPLATES.identity },
  ];
}
export type Firm = {
  site: string;
  documents: number;
  numbers: string[];
  support: Finding[];
  against: Finding[];
};
const assumption = z.string().trim().min(3).max(240);
export const marketThesis = z.strictObject({
  segment: assumption,
  alternative: assumption,
  rationale: assumption,
  icp: assumption,
  buyer: assumption,
  approver: assumption,
  trigger: assumption,
  window: assumption,
  exclusions: assumption,
  hold: assumption,
});
export const plan = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal("ingestion"),
  revision: z.int().positive(),
  name,
  brief: z.strictObject({
    thesis: marketThesis.optional(),
    starter: z.enum(["pipey", "advisory"]).optional(),
    question: z
      .string()
      .trim()
      .min(1, "Describe the workflow problem")
      .max(500),
    geography: z.enum(["GB", "any"]),
    clues: z.array(phrase).min(1, "Add at least one clue").max(12),
    against: z.array(phrase).max(12),
    reviewQuestion: z.string().trim().min(3).max(300).optional(),
    planner: z
      .enum([
        "vercel-ai-gateway",
        "managed-agent-v1",
        "local-model-v1",
        "local-rules-v1",
      ])
      .optional(),
    plannerModel: z.string().trim().min(1).max(120).optional(),
  }),
  stages: z
    .array(gtmStage)
    .max(5)
    .refine(
      (v) => new Set(v.map((s) => s.id)).size === v.length,
      "Duplicate stage",
    )
    .optional(),
  sources: z
    .array(z.discriminatedUnion("kind", [search, website, registry, monid]))
    .min(1, "Add a source")
    .max(8)
    .refine(
      (v) => new Set(v.map((s) => s.id)).size === v.length,
      "Duplicate source",
    ),
  limits: z.strictObject({
    attempts: z.int().min(1).max(3),
    paidCalls: z.literal(0),
  }),
});
export type Plan = z.infer<typeof plan>;
export type Source = Plan["sources"][number];
export type Kind = Source["kind"];
export const connectors: Record<
  Kind,
  { title: string; access: string; revision: number }
> = {
  website: {
    title: "Website",
    access: "Public pages, within the sites you name",
    revision: 1,
  },
  search: {
    title: "Web search",
    access: "context.dev · finds pages, then reads them",
    revision: 1,
  },
  monid: {
    title: "Monid tool",
    access: "LinkedIn, social, jobs and company tools · priced per run",
    revision: 1,
  },
  registry: {
    title: "Companies House",
    access: "Official company register, API key",
    revision: 1,
  },
};
export function newSource(kind: Kind, taken: string[]): Source {
  let n = 1;
  while (taken.includes(kind + n)) n++;
  const id = kind + n;
  if (kind === "website")
    return { id, kind, seeds: [], path: "/", pages: 10, depth: 1 };
  if (kind === "search")
    return {
      id,
      kind,
      queries: [],
      results: 10,
      read: 10,
      exclude: ["linkedin.com", "facebook.com", "instagram.com", "x.com"],
      account: false,
    };
  if (kind === "monid")
    return {
      id,
      kind,
      provider: "litescrape",
      endpoint: "/linkedin/jobs",
      input: "{}",
      records: 25,
      maxUsd: 0,
    };
  return { id, kind, sic: ["64191"], status: "active", records: 100 };
}
export const initialPlan = (): Plan => {
  const search = newSource("search", []) as Extract<Source, { kind: "search" }>;
  return {
    schemaVersion: 1,
    kind: "ingestion",
    revision: 1,
    name: "M&A target research",
    brief: {
      question:
        "UK M&A advisers that may spend significant analyst time finding acquisition targets",
      geography: "GB",
      clues: [
        "identify acquisition targets",
        "build target lists",
        "analysts do the research",
        "market research",
        "approach business owners",
      ],
      against: ["AI-driven market research", "automated deal sourcing"],
    },
    sources: [
      {
        ...search,
        queries: [
          "UK acquisition search advisory identify off-market targets",
          "UK M&A adviser analysts target research buy-side",
        ],
        results: 5,
        read: 8,
      },
    ],
    limits: { attempts: 2, paidCalls: 0 },
  };
};
export const searchQueries = (
  p: Pick<Plan, "brief">,
  s: Extract<Source, { kind: "search" }>,
) =>
  s.queries.length
    ? s.queries
    : p.brief.clues
        .slice(0, 8)
        .map((c) => c + (p.brief.geography === "GB" ? " UK" : ""));
export const requestLimit = (p: Plan, s: Source) =>
  s.kind === "website"
    ? s.pages * 3 + 10
    : s.kind === "search"
      ? (searchQueries(p, s).length + s.read) * 2
      : s.kind === "registry"
        ? Math.ceil(s.records / 100) * s.sic.length * p.limits.attempts
        : 150;

export function hasRetryBudget(plan: Plan, source: Source, branch: Branch) {
  return (
    (source.kind !== "website" || branch.state.fetched < source.pages) &&
    branch.requests < requestLimit(plan, source)
  );
}

export type SourceStatus =
  | "open"
  | "complete"
  | "limited"
  | "failed"
  | "disconnected"
  | "not allowed";
export type Lead = {
  url: string;
  title: string;
  description: string;
  published: string | null;
  query: string;
};
type SearchMiss = { reason: string } & ({ query: string } | { lead: Lead });
export type State = {
  status: SourceStatus;
  issue?: string;
  queue: { url: string; depth: number }[];
  seen: string[];
  done: string[];
  missed: { url: string; depth: number; reason?: string }[];
  skipped: Record<string, number>;
  robots: Record<string, string>;
  outside: number;
  deeper: number;
  fetched: number;
  cursor: number;
  sector: number;
  results?: Lead[];
  missedSearch?: SearchMiss[];
  retrySearch?: SearchMiss[];
  // A paid call that was sent and not yet answered, with the result it reads.
  sent?: { lead?: Lead };
  reads?: Record<string, number>;
  remote?: { submitted: boolean; runId?: string; polls: number };
  usd?: number;
  credits?: number;
  total?: number;
};
export type Branch = {
  run: number;
  source: string;
  requests: number;
  state: State;
};
export type IngestRun = {
  id: number;
  version: number;
  name: string;
  revision: number;
  status:
    | "running"
    | "stepping"
    | "paused"
    | "complete"
    | "partial"
    | "failed"
    | "stopped";
  epoch: number;
  created: string;
  documents: number;
  branches: Branch[];
};
export type IngestVersion = {
  id: number;
  name: string;
  revision: number;
  config: Plan;
};
export type IngestEvent = {
  id: number;
  at: string;
  source: string | null;
  label: string;
  detail: string;
};
export type Mention = {
  clue: string;
  stance: "for" | "against";
  count: number;
  excerpt: string;
};
export type DocumentRow = {
  id: number;
  source: string;
  kind: "page" | "result" | "record";
  url: string;
  title: string;
  publisher: string;
  dated: string | null;
  dateBasis: string | null;
  observed: string;
  change: "new" | "changed" | "unchanged";
  hash: string;
  origin: "live" | "fixture";
  mentions: Mention[];
};
export type DocumentDetail = DocumentRow & {
  text: string;
  raw: string;
  receipt: unknown;
};
export type Company = {
  number: string;
  name: string;
  basis: "register" | "number on page";
  status: string;
  sic: string;
  region: string;
  url: string;
  excerpt: string;
  observed: string;
  document: number;
};
