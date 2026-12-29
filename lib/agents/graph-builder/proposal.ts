import { z } from "zod";
import { graphDefinition } from "../../workflow/contract";
import { dashboardProposal } from "../../workflow/dashboard";
import { dataDefinition } from "../../workflow/data";
import { graphPatch } from "./patch";

// A new canvas is ephemeral until the operator explicitly saves it.
export function blankDefinition(): z.infer<typeof graphDefinition> {
  return {
    schemaVersion: 1,
    id: "graph-" + crypto.randomUUID(),
    name: "Untitled agent graph",
    inputs: {},
    outputs: {},
    nodes: [],
    edges: [],
  };
}

// Pinned run references belong to the Studio operator. A new graph from
// Eve may describe a view but may never preselect historical runs.
const proposedBody = graphDefinition.extend({
  dashboard: dashboardProposal.optional(),
});

export const graphProposal = z.strictObject({
  summary: z.string().trim().min(1).max(1000),
  assumptions: z.array(z.string().trim().min(1).max(300)).max(20),
  // New reusable graphs. Each is saved as revision 1 when the operator applies.
  subgraphs: z.array(proposedBody).max(20),
  // New data types. Each is saved as revision 1 when the operator applies.
  data: z.array(dataDefinition).max(20).default([]),
  changes: graphPatch,
});
export type GraphProposal = z.infer<typeof graphProposal>;

// Accept only the earlier patch. Studio's full result also contains ports,
// a computed preview and the graph digest, none of which are model context.
export const previousPreview = z.strictObject({
  baseDigest: z.string().min(1).max(1_000_000),
  proposal: graphProposal,
});
