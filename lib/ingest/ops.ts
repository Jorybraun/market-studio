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
    throw Error("A workflow can include up to 8 sources.");
  const source = newSource(
    kind === "search-agent" ? "search" : kind,
    config.sources.map((s) => s.id),
  );
  if (kind === "search-agent" && source.kind === "search") {
    const { thesis, clues, against } = config.brief;
    const agent: SearchAgent = {
      name: "Search agent " + source.id.slice("search".length),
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
    throw Error("Keep at least one source in the workflow.");
  const sources = config.sources.filter((s) => s.id !== sourceId);
  if (sources.length === config.sources.length) return config;
  return { ...config, sources };
}

export function plannerLabel(runtime?: PlannerRuntime, override?: string) {
  switch (runtime?.kind) {
    case "vercel-ai-gateway":
      return "Vercel AI Gateway · " + (override || runtime.model);
    case "managed-agent-v1":
      return "Managed agent · " + runtime.model;
    case "local-rules-v1":
      return "Local rules · no model";
    case "unavailable":
      return "Planner configuration unavailable";
    default:
      return "Workspace default";
  }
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

function stageRuntime(stage: GtmStage, runtime?: PlannerRuntime): string {
  if (stage.id === "source-planner") return plannerLabel(runtime, stage.model);
  if (stage.kind === "agent")
    return (
      "Planned · " +
      (stage.model
        ? "Vercel AI Gateway · " + stage.model
        : plannerLabel(runtime))
    );
  if (stage.kind === "gate") return "Human review gate · no model";
  return "Deterministic application function";
}

export function stepHandoff(config: Plan, nodeId: string): StepHandoff {
  const sourceIds = config.sources.map((s) => s.id);
  const stages = new Set(activeStages(config).map((s) => s.id));
  const afterSources = stages.has("identity")
    ? "Identity & cohort"
    : stages.has("enrichment")
      ? "Enrich cohort"
      : "Check passages";
  const beforeCriteria = stages.has("enrichment")
    ? "Enrich cohort"
    : stages.has("identity")
      ? "Identity & cohort"
      : sourceIds.join(", ");
  const thesis = config.brief.thesis;
  const planning = stages.has("source-planner")
    ? "Source planner"
    : sourceIds.join(", ");
  if (nodeId === "market")
    return {
      receivesFrom: "Operator or source planner",
      inputName: "Research goal",
      outputName: "MarketSpec/v1",
      passesTo: thesis ? "ICP & buyer" : planning,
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
      passesTo: planning,
    };
  if (nodeId === "source-planner")
    return {
      receivesFrom: thesis ? "Signal & holds" : "Define market",
      inputName: thesis ? "SignalTest/v1" : "MarketSpec/v1",
      outputName: "SourcePlan[]/v1",
      passesTo: sourceIds.join(", "),
    };
  if (nodeId === "identity")
    return {
      receivesFrom: sourceIds.join(", "),
      inputName: "SavedPages/v1",
      outputName: "FrozenCohort/v1",
      passesTo: stages.has("enrichment") ? "Enrich cohort" : "Check passages",
    };
  if (nodeId === "enrichment")
    return {
      receivesFrom: stages.has("identity")
        ? "Identity & cohort"
        : sourceIds.join(", "),
      inputName: stages.has("identity") ? "FrozenCohort/v1" : "SavedPages/v1",
      outputName: "CohortEnrichment/v1",
      passesTo: "Check passages",
    };
  if (nodeId === "criteria")
    return {
      receivesFrom: beforeCriteria,
      inputName: stages.has("enrichment")
        ? "CohortEnrichment/v1"
        : stages.has("identity")
          ? "FrozenCohort/v1"
          : "SavedPages/v1",
      outputName: "VerifiedFacts/v1",
      passesTo: stages.has("qualification")
        ? "Qualification rule"
        : "Research packet · Unknowns",
    };
  if (nodeId === "qualification")
    return {
      receivesFrom: "Check passages",
      inputName: "VerifiedFacts/v1",
      outputName: "RuleComparison/v1",
      passesTo: "Research packet",
    };
  if (nodeId === "packet")
    return {
      receivesFrom: stages.has("qualification")
        ? "Qualification rule"
        : "Check passages",
      inputName: stages.has("qualification")
        ? "RuleComparison/v1"
        : "VerifiedFacts/v1",
      outputName: "ReviewedPacket/v1",
      passesTo: stages.has("outcome")
        ? "Outcome evaluation"
        : "Human review & export",
    };
  if (nodeId === "outcome")
    return {
      receivesFrom: "Research packet",
      inputName: "ReviewedPacket/v1",
      outputName: "OutcomeEval/v1",
      passesTo: "Signal & policy evaluation",
    };
  return {
    receivesFrom: stages.has("source-planner")
      ? "Source planner"
      : thesis
        ? "Signal & holds"
        : "Define market",
    inputName: stages.has("source-planner")
      ? "SourcePlan[]/v1"
      : thesis
        ? "SignalTest/v1"
        : "MarketSpec/v1",
    outputName: "SavedPages/v1",
    passesTo: afterSources,
  };
}

export function nodeContract(
  config: Plan,
  nodeId: string,
  runtime?: PlannerRuntime,
): NodeContract {
  const contract = rawNodeContract(config, nodeId, runtime);
  const handoff = stepHandoff(config, nodeId);
  return {
    ...contract,
    inputSchema: handoff.inputName,
    outputSchema: handoff.outputName,
  };
}

function rawNodeContract(
  config: Plan,
  nodeId: string,
  runtime?: PlannerRuntime,
): NodeContract {
  const stage = activeStages(config).find((s) => s.id === nodeId);
  const thesis = config.brief.thesis;
  if (thesis && (nodeId === "buyer" || nodeId === "signal"))
    return {
      runtime: draftOrigin(config.brief),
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
      runtime: draftOrigin(config.brief),
      permission: "Local edit only",
      inputSchema: "ResearchGoal/v1",
      outputSchema: "MarketSpec/v1",
      limits: ["One geography", "Up to 12 observable clues"],
      identityRule: "No company identity is created at this step.",
      evidenceRule:
        "A market/TAM rule is a versioned hypothesis, distinct from observed source coverage.",
      failureRoutes: ["Incomplete scope → operator review"],
    };
  if (stage?.id === "source-planner")
    return {
      runtime: stageRuntime(stage, runtime),
      permission: "Proposal only · catalog read only",
      inputSchema: "MarketSpec/v1 + SourceCatalog/v1",
      outputSchema: "SourcePlan[]/v1",
      limits: [
        "Max 8 sources",
        "Max 45 total requests",
        "0 paid calls without grant",
      ],
      identityRule: "Never invent company lists or target individuals.",
      evidenceRule:
        "Every proposed source names expected fields, counterexample queries and access caveats.",
      failureRoutes: [
        "Source absent from catalog → refuse",
        "Individual contact data requested → refuse",
        "Unknown paid cost → hold for approval",
      ],
    };
  if (stage?.id === "identity")
    return {
      runtime: stageRuntime(stage, runtime),
      permission: "Local canonical registry write",
      inputSchema: "SavedPages/v1",
      outputSchema: "FrozenCohort/v1",
      limits: ["Exact registry ID first", "Immutable cutoff timestamp"],
      identityRule:
        "A hostname or brand is not a legal entity; parent and subsidiary stay separate until verified.",
      evidenceRule:
        "Preserves leading zeroes, jurisdiction and raw observation timestamps.",
      failureRoutes: [
        "Fuzzy name match only → abstain & hold for human review",
        "Late observation → exclude from frozen cohort",
      ],
    };
  if (stage?.id === "enrichment")
    return {
      runtime: stageRuntime(stage, runtime),
      permission: "Frozen cohort only · scoped source grants required",
      inputSchema: "FrozenCohort/v1",
      outputSchema: "CohortEnrichment/v1",
      limits: ["Frozen members only", "Public business purpose only"],
      identityRule:
        "Enrichment attaches to canonical account IDs, never raw domains.",
      evidenceRule:
        "Every field stores event time, observation time, source receipt and connector revision; unknown is never zero.",
      failureRoutes: [
        "Source unavailable → isolate failure & mark coverage gap",
        "Individual contact data → drop & block",
      ],
    };
  if (stage?.id === "qualification")
    return {
      runtime: stageRuntime(stage, runtime),
      permission: "Read frozen cohort & verified facts only",
      inputSchema: "VerifiedFacts/v1 + TypedRule/v1",
      outputSchema: "RuleComparison/v1",
      limits: ["One changed rule per comparison", "No predictive score"],
      identityRule:
        "Companies leaving a segment remain in the cumulative All leads list.",
      evidenceRule:
        "Reports exact joined, left, changed, retained, unresolved and unknown records with cited reasons.",
      failureRoutes: [
        "Partial coverage → keep unknown, never negative evidence",
        "Unverified fact → exclude from rule match",
      ],
    };
  if (stage?.id === "outcome")
    return {
      runtime: stageRuntime(stage, runtime),
      permission: "Human-verified commercial outcomes only",
      inputSchema: "ReviewedPacket/v1 + OutcomeLedger/v1",
      outputSchema: "OutcomeEval/v1",
      limits: ["No booked-call proxy", "Held-out evaluation split"],
      identityRule: "Outcomes bind to canonical account ID and cutoff date.",
      evidenceRule:
        "Prevents future-data leakage; null or worse rule versions are recorded, not discarded.",
      failureRoutes: [
        "Unverified outcome → hold",
        "Leakage detected → invalidate eval run",
      ],
    };
  if (nodeId === "criteria")
    return {
      runtime: "Deterministic passage check · independent verifier ready",
      permission: "Read saved passages only",
      inputSchema: "SavedPage[]/v1",
      outputSchema: "VerifiedFacts/v1",
      limits: [
        config.brief.clues.length + " supporting phrases",
        config.brief.against.length + " contrary phrases",
      ],
      identityRule: "Passages remain attached to their source page and firm.",
      evidenceRule:
        "Exact dated passages only; missing evidence stays unknown and verifier cannot self-confirm.",
      failureRoutes: [
        "No match → unknown",
        "Contrary match → retain for review",
        "Wrong citation → reject claim",
      ],
    };
  if (nodeId === "packet")
    return {
      runtime: "Human review gate · append-only corrections",
      permission: "Human review required",
      inputSchema: "VerifiedFacts/v1",
      outputSchema: "ReviewedPacket/v1",
      limits: ["No outreach", "No automatic qualification"],
      identityRule: "Packets group evidence by canonical firm identity.",
      evidenceRule:
        "Corrections append review state and never rewrite source evidence.",
      failureRoutes: [
        "Unresolved identity → hold",
        "Rejected claim → retain reason",
      ],
    };
  const source = config.sources.find((s) => s.id === nodeId);
  if (!source) throw Error("Unknown workflow node.");
  if (source.kind === "search")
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
      identityRule:
        "URLs are observations, not company identities; canonical matching happens in Identity & cohort.",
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
        "A hostname is a source locator, not a verified company identity.",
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
    identityRule: "Provider records require canonical identity resolution.",
    evidenceRule: "Provider output is an observation, not qualification.",
    failureRoutes: ["No grant → stop branch"],
  };
}

// Local zero-network dry run of the passage matcher against sample text.
export function dryRunFlow(
  config: Plan,
  sampleText: string,
  runtime?: PlannerRuntime,
): DryRunResult {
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
      runtime: stageRuntime(s, runtime),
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
