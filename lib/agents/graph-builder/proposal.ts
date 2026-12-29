import { z } from "zod";
import { graphDefinition } from "../../workflow/contract";
import { dataDefinition } from "../../workflow/data";
import { graphPatch } from "./patch";

export const graphProposal = z.strictObject({
  summary: z.string().trim().min(1).max(1000),
  assumptions: z.array(z.string().trim().min(1).max(300)).max(20),
  // New reusable graphs. Each is saved as revision 1 when the operator applies.
  subgraphs: z.array(graphDefinition).max(20),
  // New data types. Each is saved as revision 1 when the operator applies.
  data: z.array(dataDefinition).max(20).default([]),
  changes: graphPatch,
});
export type GraphProposal = z.infer<typeof graphProposal>;
