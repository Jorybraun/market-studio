import { mentions } from "./extract";
import {
  type PlannerRuntime,
  keywords,
  type Firm,
  GTM_STAGE_TEMPLATES,
  newSource,
  agentQueries,
  type SearchAgent,
  searchQueries,
  type GtmStage,
  type GtmStageId,
  type Mention,
  type Plan,
} from "./plan";

// Passage matching uses keyword sets, not the spelling or order of a phrase.
const clueKey = (clue: string) => keywords(clue).sort().join(" ");

export function distinctClues(clues: string[]) {
  return [...new Map(clues.map((clue) => [clueKey(clue), clue])).values()];
}

export function compareSiteRules(
  firms: Firm[],
  clues: string[],
  baseline: number,
  variant: number,
) {
  const criteria = distinctClues(clues);
  const counts = { Joined: 0, Left: 0, Retained: 0, Outside: 0 };
  const rows = firms.map((firm) => {
    const observed = new Set(firm.support.map((m) => clueKey(m.clue)));
    const missing = criteria.filter((clue) => !observed.has(clueKey(clue)));
    const matches = criteria.length - missing.length;
    const before = matches >= baseline;
    const after = matches >= variant;
    const change = before
      ? after
        ? "Retained"
        : "Left"
      : after
        ? "Joined"
        : "Outside";
    counts[change]++;
    return { firm, result: { change, matches, missing, before, after } };
  });
  return { counts, rows };
}

export const GTM_STAGE_ORDER: GtmStageId[] = [
  "source-planner",
  "identity",
  "enrichment",
  "qualification",
  "outcome",
];

export type StepHandoff = {
  receivesFrom: string;
  inputName: string;
  outputName: string;
  passesTo: string;
};

export type NodeContract = {
  runtime: string;
  permission: string;
  inputSchema: string;
  outputSchema: string;
  limits: string[];
  identityRule: string;
  evidenceRule: string;
  failureRoutes: string[];
};

export type DryRunResult = {
  market: string;
  stages: { id: string; title: string; runtime: string }[];
  plannedSources: { id: string; kind: string; targets: string[] }[];
  supporting: Mention[];
  contrary: Mention[];
  missingClues: string[];
  reviewQuestion: string;
};

export function activeStages(config: Plan): GtmStage[] {
  const byId = new Map((config.stages ?? []).map((s) => [s.id, s]));
  return GTM_STAGE_ORDER.map((id) => byId.get(id)).filter((s): s is GtmStage =>
    Boolean(s),
  );
}

export function addGtmStage(
  config: Plan,
  id: GtmStageId,
): { plan: Plan; nodeId: GtmStageId } {
  const existing = activeStages(config);
  if (existing.some((s) => s.id === id)) return { plan: config, nodeId: id };
  const created: GtmStage = { ...GTM_STAGE_TEMPLATES[id] };
  const stages = GTM_STAGE_ORDER.map((key) =>
    key === id ? created : existing.find((s) => s.id === key),
  ).filter((s): s is GtmStage => Boolean(s));
  return { plan: { ...config, stages }, nodeId: id };
}

export function removeGtmStage(config: Plan, id: GtmStageId): Plan {
  const stages = activeStages(config).filter((s) => s.id !== id);
  return { ...config, stages };
}

export function updateGtmStage(
  config: Plan,
  id: GtmStageId,
  patch: Partial<Pick<GtmStage, "objective" | "model">>,
): Plan {
  const stages = activeStages(config).map((s) =>
    s.id === id ? { ...s, ...patch } : s,
  );
  return { ...config, stages };
}

export function addSourceStep(
  config: Plan,
  kind: "search" | "website" | "search-agent",
): { plan: Plan; nodeId: string } {
  if (config.sources.length >= 8)
    throw Error("A plan can include up to 8 sources.");
  const source = newSource(
    kind === "search-agent" ? "search" : kind,
    config.sources.map((s) => s.id),
  );
  if (kind === "search-agent" && source.kind === "search") {
    const { thesis, clues, against } = config.brief;
    const agent: SearchAgent = {
      name: "Paired search " + source.id.slice("search".length),
      objective: (thesis?.segment ?? "").slice(0, 99),
      supporting: (clues.find(Boolean) ?? "").slice(0, 99),
      contrary: (against.find(Boolean) ?? "").slice(0, 99),
    };
    source.agent = agent;
    source.queries = agentQueries(agent);
    source.results = 5;
    source.read = 2;
  }
  return {
    plan: { ...config, sources: [...config.sources, source] },
    nodeId: source.id,
  };
}

export function removeSourceStep(config: Plan, sourceId: string): Plan {
  if (config.sources.length <= 1)
    throw Error("Keep at least one source in the plan.");
  const sources = config.sources.filter((s) => s.id !== sourceId);
  if (sources.length === config.sources.length) return config;
  return { ...config, sources };
}

export function draftOrigin(brief: Plan["brief"]) {
  switch (brief.planner) {
    case "vercel-ai-gateway":
      return (
        "Vercel AI Gateway · " + (brief.plannerModel || "model not recorded")
      );
    case "managed-agent-v1":
      return "Managed agent · " + (brief.plannerModel || "model not recorded");
    case "local-model-v1":
      return "Legacy local model";
    case "local-rules-v1":
      return "Local rules · no model";
    default:
      return "Manual draft";
  }
}

function historicalStage(stage: GtmStage) {
  return (
    "Historical note · no execution" +
    (stage.model ? " · recorded model " + stage.model : "")
  );
}

// This describes the collection view only. Saved stage notes do not add
// executable steps between a source and its passages.
export function stepHandoff(config: Plan, nodeId: string): StepHandoff {
  const sourceIds = config.sources.map((s) => s.id);
  const thesis = config.brief.thesis;
  const sources = sourceIds.join(", ");
  if (activeStages(config).some((stage) => stage.id === nodeId))
    return {
      receivesFrom: "Saved plan",
      inputName: "Historical note",
      outputName: "None",
      passesTo: "None",
    };
  if (nodeId === "market")
    return {
      receivesFrom: "Operator",
      inputName: "Research goal",
      outputName: "MarketSpec/v1",
      passesTo: thesis ? "ICP & buyer" : sources,
    };
  if (thesis && nodeId === "buyer")
    return {
      receivesFrom: "Define market",
      inputName: "MarketSpec/v1",
      outputName: "BuyerHypothesis/v1",
      passesTo: "Signal & holds",
    };
  if (thesis && nodeId === "signal")
    return {
      receivesFrom: "ICP & buyer",
      inputName: "BuyerHypothesis/v1",
      outputName: "SignalTest/v1",
      passesTo: sources,
    };
  if (nodeId === "criteria")
    return {
      receivesFrom: sources,
      inputName: "SavedPages/v1",
      outputName: "Cited passages",
      passesTo: "Research packet",
    };
  if (nodeId === "packet")
    return {
      receivesFrom: "Check passages",
      inputName: "Cited passages",
      outputName: "Site packet",
      passesTo: "Human review & export",
    };
  return {
    receivesFrom: thesis ? "Signal & holds" : "Define market",
    inputName: thesis ? "SignalTest/v1" : "MarketSpec/v1",
    outputName: "SavedPages/v1",
    passesTo: "Check passages",
  };
}

export function nodeContract(
  config: Plan,
  nodeId: string,
  _runtime?: PlannerRuntime,
): NodeContract {
  // Older callers pass their workspace configuration. It cannot describe a saved plan.
  void _runtime;
  const contract = rawNodeContract(config, nodeId);
  const handoff = stepHandoff(config, nodeId);
  return {
    ...contract,
    inputSchema: handoff.inputName,
    outputSchema: handoff.outputName,
  };
}

function rawNodeContract(config: Plan, nodeId: string): NodeContract {
  const stage = activeStages(config).find((s) => s.id === nodeId);
  const thesis = config.brief.thesis;
  if (thesis && (nodeId === "buyer" || nodeId === "signal"))
    return {
      runtime: "Plan notes · local edits only",
      permission: "Research hypothesis only · no source or contact access",
      inputSchema: "MarketSpec/v1",
      outputSchema: "SignalTest/v1",
      limits: ["Manual review required", "No automatic monitoring"],
      identityRule: "A likely role is not a verified person.",
      evidenceRule:
        "Check dated passages and contrary evidence before deciding.",
      failureRoutes:
        nodeId === "buyer"
          ? ["Unknown owner → verify the team", "Unverified authority → review"]
          : ["Exclude: " + thesis.exclusions, "Hold: " + thesis.hold],
    };
  if (nodeId === "market")
    return {
      runtime: "Plan notes · local edits only",
      permission: "Local edit only",
      inputSchema: "ResearchGoal/v1",
      outputSchema: "MarketSpec/v1",
      limits: ["One geography", "Up to 12 observable clues"],
      identityRule: "No company identity is created at this step.",
      evidenceRule:
        "A market/TAM rule is a versioned hypothesis, distinct from observed source coverage.",
      failureRoutes: ["Incomplete scope → operator review"],
    };
  if (stage)
    return {
      runtime: historicalStage(stage),
      permission: "Read-only note",
      inputSchema: "Historical note",
      outputSchema: "None",
      limits: [],
      identityRule: "No identity check",
      evidenceRule: "No evidence collected",
      failureRoutes: [],
    };
  if (nodeId === "criteria")
    return {
      runtime: "Local keyword matching",
      permission: "Read saved passages only",
      inputSchema: "SavedPage[]/v1",
      outputSchema: "Cited passages",
      limits: [
        config.brief.clues.length + " supporting phrases",
        config.brief.against.length + " contrary phrases",
      ],
      identityRule:
        "Passages are grouped by site. Company identity is unverified.",
      evidenceRule:
        "Matching words flag passages for review. Missing evidence stays unknown.",
      failureRoutes: [
        "No match → unknown",
        "Contrary match → retain for review",
        "Wrong citation → reject claim",
      ],
    };
  if (nodeId === "packet")
    return {
      runtime: "Manual site review · append-only corrections",
      permission: "Human review required",
      inputSchema: "Cited passages",
      outputSchema: "Site packet",
      limits: ["No outreach", "No automatic qualification"],
      identityRule:
        "Packets group pages by site. Company identity is unverified.",
      evidenceRule:
        "Corrections append review state and never rewrite source evidence.",
      failureRoutes: [
        "Unresolved identity → review",
        "Rejected claim → retain reason",
      ],
    };
  const source = config.sources.find((s) => s.id === nodeId);
  if (!source) throw Error("Unknown plan item.");
  if (source.kind === "search" && !source.account)
    return {
      runtime: "Bounded collector · context.dev keyless search",
      permission: "Explicit one-run approval",
      inputSchema: "SourcePlan[]/v1",
      outputSchema: "SearchResult[]/v1",
      limits: [
        source.results + " results per query",
        source.read + " result pages read overall",
        "0 paid calls",
      ],
      identityRule: "A web address alone cannot establish company identity.",
      evidenceRule:
        "Save URL, title, retrieval time and exact passage before interpretation.",
      failureRoutes: [
        "Rate limit → partial coverage",
        "Unavailable source → unknown",
        "Out of scope → exclude with reason",
      ],
    };
  if (source.kind === "website")
    return {
      runtime: "Bounded collector · robots-compliant reader",
      permission: "Explicit one-run approval",
      inputSchema: "SourcePlan[]/v1 + ApprovedURL[]",
      outputSchema: "SavedPage[]/v1",
      limits: [
        source.pages + " pages",
        "Depth " + source.depth,
        "Path " + source.path,
        "0 paid calls",
      ],
      identityRule:
        "A hostname identifies a site. Company identity is unverified.",
      evidenceRule:
        "Respect robots.txt and preserve the exact dated source passage.",
      failureRoutes: [
        "Outside approved path → stop branch",
        "robots.txt denial → unavailable",
        "Fetch failure → partial coverage",
      ],
    };
  return {
    runtime: "Gated connector · disabled until approved",
    permission: "Disabled until separately approved",
    inputSchema: "SourcePlan[]/v1",
    outputSchema: "SourceObservation[]/v1",
    limits: ["No paid calls"],
    identityRule:
      "Verify the company independently before relying on a provider record.",
    evidenceRule: "Provider output is an observation, not qualification.",
    failureRoutes: ["No grant → stop branch"],
  };
}

// Local zero-network dry run of the passage matcher against sample text.
export function dryRunFlow(
  config: Plan,
  sampleText: string,
  _runtime?: PlannerRuntime,
): DryRunResult {
  // Sample checks use only pasted text, even in a connected workspace.
  void _runtime;
  const clues = config.brief.clues.map((c) => c.trim()).filter(Boolean);
  const against = config.brief.against.map((c) => c.trim()).filter(Boolean);
  const found = mentions(sampleText, clues, against);
  const supporting = found.filter((m) => m.stance === "for");
  const contrary = found.filter((m) => m.stance === "against");
  const matched = new Set(supporting.map((m) => m.clue));
  return {
    market: config.brief.question || config.name || "Draft market",
    stages: activeStages(config).map((s) => ({
      id: s.id,
      title: s.title,
      runtime: historicalStage(s),
    })),
    plannedSources: config.sources.map((s) => ({
      id: s.id,
      kind: s.kind,
      targets:
        s.kind === "search"
          ? searchQueries(config, s)
          : s.kind === "website"
            ? s.seeds
            : [],
    })),
    supporting,
    contrary,
    missingClues: clues.filter((c) => !matched.has(c)),
    reviewQuestion:
      config.brief.reviewQuestion ??
      "Review quotes, contrary evidence and gaps.",
  };
}
