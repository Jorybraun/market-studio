import { z } from "zod";
import {
  agentQueries,
  searchAgent,
  connectors,
  gtmStageId,
  gtmStage,
  marketThesis,
  plan,
  type Plan,
  webUrl,
  withinPath,
  type PlannerRuntime,
} from "./plan";
import {
  activeStages,
  addGtmStage,
  addSourceStep,
  nodeContract,
  removeGtmStage,
  removeSourceStep,
  stepHandoff,
  updateGtmStage,
} from "./ops";

export const canvasAction = z.strictObject({
  action: z.enum([
    "open",
    "add",
    "searchAgent",
    "remove",
    "objective",
    "queries",
    "websites",
    "clues",
    "against",
    "question",
    "reviewQuestion",
    "name",
    "geography",
    "thesis",
  ]),
  target: z.string().max(40),
  values: z.array(z.string().trim().min(1).max(500)).max(12),
});
export type CanvasAction = z.infer<typeof canvasAction>;
export type Turn = { reply: string; draft?: Plan; actions: CanvasAction[] };

export function cardSummary(config: Plan, selection: string) {
  const source = config.sources.find((s) => s.id === selection);
  const stage = activeStages(config).find((s) => s.id === selection);
  const { brief } = config;
  if (brief.thesis) {
    const t = brief.thesis;
    if (selection === "buyer")
      return { title: "ICP & buyer", detail: t.icp + " · " + t.buyer };
    if (selection === "signal")
      return { title: "Signal & holds", detail: t.trigger + " · " + t.window };
    if (selection === "market")
      return { title: "Define market", detail: t.segment };
  }
  if (stage) return { title: stage.title, detail: stage.objective };
  if (source)
    return {
      title:
        source.kind === "search" && source.agent
          ? source.agent.name
          : connectors[source.kind].title,
      detail:
        source.kind === "search"
          ? source.queries.filter(Boolean).join(" · ") ||
            "Add a primary search and a competing explanation."
          : source.kind === "website"
            ? source.seeds
                .filter(Boolean)
                .map((v) => webUrl(v)?.hostname)
                .join(" · ") || "Which public websites should we include?"
            : "Requires separate access.",
    };
  if (selection === "criteria")
    return {
      title: "Check passages",
      detail:
        "Look for: " +
        (brief.clues.filter(Boolean).join(", ") || "not set") +
        ". Contrary: " +
        (brief.against.filter(Boolean).join(", ") || "not set") +
        ".",
    };
  if (selection === "packet")
    return {
      title: "Research packet",
      detail: brief.reviewQuestion || "What should the reviewer verify?",
    };
  return {
    title: "Define market",
    detail:
      brief.question || "Which buyers and workflow should we investigate?",
  };
}

export function canvasContext(
  config: Plan,
  selection: string,
  runtime?: PlannerRuntime,
) {
  const contract = selection
    ? nodeContract(config, selection, runtime)
    : undefined;
  if (contract)
    contract.limits = contract.limits.filter(
      (limit) => !limit.startsWith("Path "),
    );
  return {
    selection,
    selectedCard: selection
      ? { ...cardSummary(config, selection), contract }
      : undefined,
    handoff: selection ? stepHandoff(config, selection) : undefined,
    name: config.name,
    brief: config.brief,
    stages: activeStages(config),
    limits: config.limits,
    sources: config.sources.map((s) =>
      s.kind === "search"
        ? {
            id: s.id,
            kind: s.kind,
            queries: s.queries,
            agent: s.agent,
            exclude: s.exclude,
            results: s.results,
            read: s.read,
            account: s.account,
          }
        : s.kind === "website"
          ? {
              id: s.id,
              kind: s.kind,
              pages: s.pages,
              depth: s.depth,
              scope: s.path.replace(/\/+$/, "")
                ? "Restricted to the configured path"
                : "Entire site",
              seeds: s.seeds.map((v) => webUrl(v)?.hostname ?? ""),
            }
          : { id: s.id, kind: s.kind },
    ),
  };
}

export function applyCanvasActions(
  original: Plan,
  actions: CanvasAction[],
  selection = "",
  plannerModel?: string,
) {
  let next = original;
  let focus = selection;
  const changes: string[] = [];
  for (const { action, target, values } of actions) {
    const stage = activeStages(next).find((s) => s.id === target);
    const source = next.sources.find((s) => s.id === target);
    const single = () => z.tuple([z.string()]).parse(values)[0];
    switch (action) {
      case "open":
        if (
          !stage &&
          !source &&
          !(next.brief.thesis && ["buyer", "signal"].includes(target)) &&
          !["market", "packet", "criteria", "review", "test"].includes(target)
        )
          throw Error("That card is no longer on the canvas.");
        focus = target;
        continue;
      case "add": {
        const added =
          target === "search" || target === "website"
            ? addSourceStep(next, target)
            : addGtmStage(next, gtmStageId.parse(target));
        next = added.plan;
        focus = added.nodeId;
        if (stage) continue;
        if (target === "source-planner" && plannerModel)
          next = updateGtmStage(next, target, { model: plannerModel });
        break;
      }
      case "remove":
        if (stage) next = removeGtmStage(next, stage.id);
        else if (
          source &&
          (source.kind === "website" ||
            (source.kind === "search" && !source.account))
        )
          next = removeSourceStep(next, target);
        else throw Error("That card cannot be removed.");
        focus = "";
        break;
      case "searchAgent":
      case "objective": {
        if (action === "searchAgent" && target === "new") {
          const added = addSourceStep(next, "search-agent");
          next = added.plan;
          focus = added.nodeId;
        } else focus = target;
        const card = next.sources.find((s) => s.id === focus);
        if (card?.kind === "search" && card.agent && !card.account) {
          const [name, objective, supporting, contrary] = values;
          const agent = searchAgent.parse(
            action === "objective"
              ? { ...card.agent, objective: single() }
              : { name, objective, supporting, contrary },
          );
          next = {
            ...next,
            sources: next.sources.map((s) =>
              s === card ? { ...card, agent, queries: agentQueries(agent) } : s,
            ),
          };
          break;
        }
        if (action === "searchAgent")
          throw Error("Choose a search agent or create a new one.");
        if (!stage)
          throw Error("Select a specialist card to change its objective.");
        next = updateGtmStage(next, stage.id, {
          objective: gtmStage.shape.objective.parse(single()),
        });
        focus = target;
        break;
      }
      case "queries":
      case "websites": {
        if (
          action === "queries" &&
          source?.kind === "search" &&
          !source.account
        ) {
          if (source.agent)
            throw Error(
              "Edit the search agent’s terms instead of its generated queries.",
            );
          const queries = z
            .array(z.string().min(3).max(200))
            .min(2)
            .max(8)
            .parse(values);
          if (
            new Set(queries.map((v) => v.toLowerCase())).size < 2 ||
            queries.some((v) => /https?:/i.test(v))
          )
            throw Error("Keep distinct primary and contrary searches.");
          next = {
            ...next,
            sources: next.sources.map((s) =>
              s === source ? { ...source, queries } : s,
            ),
          };
        } else if (action === "websites" && source?.kind === "website") {
          const seeds = [
            ...new Set([...source.seeds.filter(Boolean), ...values]),
          ];
          const updated = {
            ...source,
            seeds,
            ...(!source.seeds.some(Boolean)
              ? { pages: seeds.length, depth: 0 }
              : { pages: Math.max(seeds.length, source.pages) }),
          };
          plan.shape.sources.parse([updated]);
          if (!seeds.every((seed) => withinPath(new URL(seed), source.path)))
            throw Error(
              "Keep every address within " +
                source.path +
                " or add a separate Website card.",
            );
          next = {
            ...next,
            sources: next.sources.map((s) => (s === source ? updated : s)),
          };
        } else throw Error("Choose the matching public source card.");
        focus = target;
        break;
      }
      case "thesis": {
        if (!next.brief.thesis) throw Error("Draft a market first.");
        const field = marketThesis.keyof().parse(target);
        const value = marketThesis.shape[field].parse(single());
        next = {
          ...next,
          brief: {
            ...next.brief,
            thesis: {
              ...next.brief.thesis,
              [field]: value,
            },
          },
        };
        focus = ["icp", "buyer", "approver"].includes(field)
          ? "buyer"
          : ["segment", "alternative", "rationale"].includes(field)
            ? "market"
            : "signal";
        break;
      }
      case "name":
        next = { ...next, name: plan.shape.name.parse(single()) };
        focus = "market";
        break;
      default: {
        const value = plan.shape.brief.shape[action].parse(
          action === "against" || action === "clues" ? values : single(),
        );
        if (action === "against" && !values.length)
          throw Error("Keep a contrary clue.");
        next = { ...next, brief: { ...next.brief, [action]: value } };
        focus =
          action === "clues" || action === "against"
            ? "criteria"
            : action === "reviewQuestion"
              ? "packet"
              : "market";
      }
    }
    changes.push(
      action === "remove"
        ? "Removed " + target
        : action === "add"
          ? "Added " + focus
          : action === "searchAgent"
            ? (target === "new" ? "Added " : "Updated ") +
              focus +
              " search agent"
            : "Updated " +
              (action === "thesis"
                ? target
                : action.replace("reviewQuestion", "review question")),
    );
  }
  return { plan: next, focus, changes };
}
