import { z } from "zod";
import { gtmStageId, gtmStage, plan, type Plan, webUrl } from "./plan";
import {
  activeStages,
  addGtmStage,
  addSourceStep,
  removeGtmStage,
  removeSourceStep,
  stepHandoff,
  updateGtmStage,
} from "./ops";

export const chatMessage = z.strictObject({
  role: z.enum(["user", "assistant"]),
  text: z.string().trim().min(1).max(1200),
});
export type ChatMessage = z.infer<typeof chatMessage>;

export const canvasAction = z.strictObject({
  action: z.enum([
    "open",
    "add",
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
  ]),
  target: z.string().max(40),
  values: z.array(z.string().trim().min(1).max(500)).max(12),
});
export type CanvasAction = z.infer<typeof canvasAction>;
export type Turn = { reply: string; draft?: Plan; actions: CanvasAction[] };

export function canvasContext(config: Plan, selection: string) {
  return {
    selection,
    handoff: selection ? stepHandoff(config, selection) : undefined,
    name: config.name,
    brief: config.brief,
    stages: activeStages(config).map(({ id, objective }) => ({
      id,
      objective,
    })),
    limits: config.limits,
    sources: config.sources.map((s) =>
      s.kind === "search"
        ? {
            id: s.id,
            kind: s.kind,
            queries: s.queries,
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
      case "objective":
        if (!stage)
          throw Error("Select a specialist card to change its objective.");
        next = updateGtmStage(next, stage.id, {
          objective: gtmStage.shape.objective.parse(single()),
        });
        focus = target;
        break;
      case "queries":
      case "websites": {
        if (
          action === "queries" &&
          source?.kind === "search" &&
          !source.account
        ) {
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
            ...(!original.sources.some((s) => s.id === target)
              ? { pages: seeds.length, depth: 0 }
              : { pages: Math.max(seeds.length, source.pages) }),
          };
          plan.shape.sources.parse([updated]);
          next = {
            ...next,
            sources: next.sources.map((s) => (s === source ? updated : s)),
          };
        } else throw Error("Choose the matching public source card.");
        focus = target;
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
          : "Updated " + action.replace("reviewQuestion", "review question"),
    );
  }
  return { plan: next, focus, changes };
}
