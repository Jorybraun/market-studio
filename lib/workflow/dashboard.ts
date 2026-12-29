import { z } from "zod";
import { factValues, type FactKind } from "../research/facts";

// Declarative read-only views. Neither model replies nor saved graphs can
// supply rows, query code, reviewer notes or their own evidence.
export const dashboardFields = [
  "all",
  ...(Object.keys(factValues) as FactKind[]),
] as const;
export const dashboardMetrics = [
  "coverage",
  "contradictions",
  "gaps",
  "recency",
] as const;
const options = {
  title: z.string().trim().min(1).max(80),
  population: z.enum(["graph", "workspace"]),
  metric: z.enum(dashboardMetrics),
  field: z.enum(dashboardFields),
  grouping: z.enum(["together", "by list"]),
  chart: z.enum(["bars", "counts"]),
  observedFrom: z.iso.date().nullable(),
  observedThrough: z.iso.date().nullable(),
};
const windowMatches = (view: z.infer<typeof base>) =>
  !view.observedFrom ||
  !view.observedThrough ||
  view.observedFrom <= view.observedThrough;
const base = z.strictObject(options);
export const dashboardProposal = base.refine(
  windowMatches,
  "Observation dates are reversed.",
);
export const dashboard = base
  .extend({
    // A preview cannot invent a list. Only Studio pins reviewed run references.
    snapshot: z
      .strictObject({
        mode: z.enum(["test", "live"]),
        runs: z
          .array(z.string().regex(/^run-[a-f0-9-]{36}$/))
          .max(1000)
          .refine((values) => new Set(values).size === values.length),
        // Keep earlier run-only revisions readable. The dashboard refuses
        // to reconstruct a nonempty selection without exact approval pins.
        reviews: z
          .array(z.string().regex(/^[a-f0-9]{64}$/))
          .max(1000)
          .refine((values) => new Set(values).size === values.length)
          .optional(),
      })
      .optional(),
  })
  .refine(windowMatches, "Observation dates are reversed.");
export type Dashboard = z.infer<typeof dashboard>;
export const defaultDashboard: Dashboard = {
  title: "Evidence by company",
  population: "graph",
  metric: "coverage",
  field: "all",
  grouping: "together",
  chart: "bars",
  observedFrom: null,
  observedThrough: null,
};
