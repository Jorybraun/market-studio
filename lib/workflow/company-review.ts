import { z } from "zod";
import type { GraphDefinition } from "./contract";
import { graphKey } from "./graph";
import { digest } from "./json";
import type { Effect, Outcome, Run, WorkflowStorage } from "./storage";

export const siteReview = { graph: "tam-investigate", revision: 2 } as const;
const reviewKey = graphKey(siteReview);

// Graph IDs, revisions and port types are workspace-defined. Pin the whole
// reviewed program, including the prompts, scope check and routes. Regenerate
// only after review with digest(graphDefinition.parse(the new definition)).
const reviewDigest =
  "a4b0b6bdc33837fb3d6fbe45c5d082131da8d7eef4a96de2f7bfe0e873ad2068";

export function isSiteReview(definition: GraphDefinition) {
  return digest(definition) === reviewDigest;
}

const matched = z.object({
  outcome: z.object({ value: z.literal("matched"), evidence: z.tuple([]) }),
  scopeUrl: z.object({ value: z.string().min(1), evidence: z.tuple([]) }),
  scopeQuestion: z.object({ value: z.string().min(1), evidence: z.tuple([]) }),
});
const pageReceipt = z.object({
  tool: z.literal("read-page"),
  documents: z.literal(1),
  problem: z.null(),
});
const modelReceipt = z.object({ model: z.string(), id: z.string().min(1) });

// Only the reviewed scope operation can turn a verifier's proposal into a
// match. Each receipt and checkpoint must belong to this exact invocation.
function recordedReview(
  review: GraphDefinition,
  path: string[],
  outcomes: readonly Outcome[],
  effects: readonly Effect[],
) {
  const here = (at: string[], node: string) =>
    at.length === path.length + 1 &&
    at.at(-1) === node &&
    path.every((id, i) => at[i] === id);
  const emitted = (node: string, port: string) =>
    outcomes.find((o) => here(o.path, node) && o.port === port);
  const scope = emitted("scope", "result");
  const page = emitted("page", "found");
  const fields = matched.safeParse(scope?.value).data;
  if (!scope || !fields || !page) return;
  const read = effects.find(
    (e) =>
      here(e.path, "page") &&
      e.key === "read" &&
      e.grant === "source.read" &&
      e.state === "done",
  );
  if (
    !read ||
    !pageReceipt.safeParse(read.receipt).success ||
    digest(read.value) !== digest(page.value)
  )
    return;
  for (const role of ["reader", "verifier"]) {
    const node = review.nodes.find((n) => n.id === role);
    const proposal = emitted(role, "evidence")?.value;
    if (
      node?.kind !== "operation" ||
      !proposal ||
      typeof proposal !== "object" ||
      Array.isArray(proposal) ||
      !effects.some(
        (e) =>
          here(e.path, role) &&
          e.grant === "model.call" &&
          e.state === "done" &&
          modelReceipt.safeParse(e.receipt).data?.model === node.config.model,
      )
    )
      return;
    // The scope check adds only the three fields above. All observations and
    // citations must still be the verifier's exact output.
    if (
      role === "verifier" &&
      digest({ ...proposal, ...fields }) !== digest(scope.value)
    )
      return;
  }
  return scope.value;
}

/** Project server-owned verification separately from caller-editable fields. */
export async function verifiedCompanyOutputs(
  storage: Pick<WorkflowStorage, "graph" | "effects">,
  run: Run,
  outcomes: readonly Outcome[],
) {
  const verified = new Set<string>();
  if (
    run.status !== "complete" ||
    !run.outputs ||
    run.manifest?.graphs?.[reviewKey] !== reviewDigest ||
    !Object.values(run.outputs).some((v) => matched.safeParse(v).success)
  )
    return verified;

  const review = await storage.graph(siteReview);
  if (!review || !isSiteReview(review)) return verified;
  const direct = graphKey(run) === reviewKey;
  const root = direct ? review : await storage.graph(run);
  if (!root || digest(root) !== run.manifest.graphs[graphKey(run)])
    return verified;

  // Follow actual terminal edges. A sibling branch can emit even an identical
  // record without acquiring the review's provenance.
  const routes = direct
    ? [{ key: "result", path: [] }]
    : root.edges.flatMap(({ from, to }) => {
        if (to.node !== "output" || from.port !== "result") return [];
        const node = root.nodes.find((n) => n.id === from.node);
        return node?.kind === "subgraph" && graphKey(node.body) === reviewKey
          ? [{ key: to.port, path: [node.id] }]
          : [];
      });
  if (!routes.length) return verified;
  const effects = await storage.effects(run.id);
  for (const { key, path } of routes) {
    const value = recordedReview(review, path, outcomes, effects);
    if (value && run.outputs[key] && digest(run.outputs[key]) === digest(value))
      verified.add(key);
  }
  return verified;
}
