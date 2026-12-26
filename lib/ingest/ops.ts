import { mentions } from "./extract";
import { newSource, searchQueries, type Mention, type Plan } from "./plan";

export type StepHandoff = {
  receivesFrom: string;
  inputName: string;
  outputName: string;
  passesTo: string;
};

export type NodeContract = {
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
  plannedSources: { id: string; kind: string; targets: string[] }[];
  supporting: Mention[];
  contrary: Mention[];
  missingClues: string[];
  reviewQuestion: string;
};

export function addSourceStep(
  config: Plan,
  kind: "search" | "website",
): { plan: Plan; nodeId: string } {
  if (config.sources.length >= 8)
    throw Error("A workflow can include up to 8 sources.");
  const source = newSource(
    kind,
    config.sources.map((s) => s.id),
  );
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

export function stepHandoff(config: Plan, nodeId: string): StepHandoff {
  const sourceIds = config.sources.map((s) => s.id);
  if (nodeId === "market")
    return {
      receivesFrom: "Operator or Eve",
      inputName: "Research goal",
      outputName: "Market scope",
      passesTo: sourceIds.join(", "),
    };
  if (nodeId === "criteria")
    return {
      receivesFrom: sourceIds.join(", "),
      inputName: "Saved pages",
      outputName: "Cited passages",
      passesTo: "Research packet · Unknowns",
    };
  if (nodeId === "packet")
    return {
      receivesFrom: "Check passages",
      inputName: "Cited passages",
      outputName: "Reviewed packet",
      passesTo: "Human review & export",
    };
  return {
    receivesFrom: "Define market",
    inputName: "Market scope",
    outputName: "Saved pages",
    passesTo: "Check passages",
  };
}

export function nodeContract(config: Plan, nodeId: string): NodeContract {
  if (nodeId === "market")
    return {
      permission: "Local edit only",
      inputSchema: "ResearchGoal/v1",
      outputSchema: "MarketScope/v1",
      limits: ["One geography", "Up to 8 observable clues"],
      identityRule: "No company identity is created at this step.",
      evidenceRule: "A market rule is a hypothesis, not evidence.",
      failureRoutes: ["Incomplete scope → operator review"],
    };
  if (nodeId === "criteria")
    return {
      permission: "Read saved passages only",
      inputSchema: "SavedPage[]/v1",
      outputSchema: "CitedPassage[]/v1",
      limits: [
        config.brief.clues.length + " supporting phrases",
        config.brief.against.length + " contrary phrases",
      ],
      identityRule: "Passages remain attached to their source page and firm.",
      evidenceRule:
        "Exact dated passages only; missing evidence stays unknown.",
      failureRoutes: [
        "No match → unknown",
        "Contrary match → retain for review",
        "Parse failure → stop",
      ],
    };
  if (nodeId === "packet")
    return {
      permission: "Human review required",
      inputSchema: "CitedPassage[]/v1",
      outputSchema: "ReviewedPacket/v1",
      limits: ["No outreach", "No automatic qualification"],
      identityRule: "Packets group evidence by canonical firm identity.",
      evidenceRule:
        "Corrections append review state and never rewrite evidence.",
      failureRoutes: [
        "Unresolved identity → hold",
        "Rejected claim → retain reason",
      ],
    };
  const source = config.sources.find((s) => s.id === nodeId);
  if (!source) throw Error("Unknown workflow node.");
  if (source.kind === "search")
    return {
      permission: "Explicit one-run approval",
      inputSchema: "MarketScope/v1",
      outputSchema: "SearchResult[]/v1",
      limits: [
        source.results + " results per query",
        source.read + " result pages read overall",
        "0 paid calls",
      ],
      identityRule:
        "URLs are observations, not company identities; canonical matching happens later.",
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
      permission: "Explicit one-run approval",
      inputSchema: "MarketScope/v1 + ApprovedURL[]",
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
    permission: "Disabled until separately approved",
    inputSchema: "MarketScope/v1",
    outputSchema: "SourceObservation[]/v1",
    limits: ["No paid calls"],
    identityRule: "Provider records require canonical identity resolution.",
    evidenceRule: "Provider output is an observation, not qualification.",
    failureRoutes: ["No grant → stop branch"],
  };
}

// Local zero-network dry run of the passage matcher against sample text.
export function dryRunFlow(config: Plan, sampleText: string): DryRunResult {
  const clues = config.brief.clues.map((c) => c.trim()).filter(Boolean);
  const against = config.brief.against.map((c) => c.trim()).filter(Boolean);
  const found = mentions(sampleText, clues, against);
  const supporting = found.filter((m) => m.stance === "for");
  const contrary = found.filter((m) => m.stance === "against");
  const matched = new Set(supporting.map((m) => m.clue));
  return {
    market: config.brief.question || config.name || "Draft market",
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
