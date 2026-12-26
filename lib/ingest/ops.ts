import { mentions } from "./extract";
import { newSource, searchQueries, type Mention, type Plan } from "./plan";

export type StepHandoff = {
  receivesFrom: string;
  inputName: string;
  outputName: string;
  passesTo: string;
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
