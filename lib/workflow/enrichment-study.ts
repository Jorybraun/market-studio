import { z } from "zod";
import { factValues, type FactKind } from "../research/facts";

// Results of a research design exercise. Deliberately separate from Company,
// Claim, source grants, qualification decisions and commercial outcomes.
const text = (limit: number) => z.string().trim().min(3).max(limit);
export const dimensions = Object.keys(factValues) as [FactKind, ...FactKind[]];
export const lens = z.enum(dimensions);
export const studyGoal = z.strictObject({
  goal: text(500),
  rounds: z.int().min(1).max(5).default(3),
  lessons: z.array(text(300)).max(8).default([]),
});
export const coverageRow = z.strictObject({
  kind: lens,
  supported: z.int().nonnegative(),
  contrary: z.int().nonnegative(),
  both: z.int().nonnegative(),
  unresolved: z.int().nonnegative(),
});
export const proposedTest = z.strictObject({
  kind: lens,
  question: text(260),
  rationale: text(350),
  source: z.enum([
    "register",
    "company publication",
    "job posting",
    "procurement",
    "trade publication",
    "approved internal records",
  ]),
  field: text(160),
  identityCheck: text(280),
  alternative: text(280),
  disproof: text(280),
  experiment: text(400),
  metric: z.enum([
    "verified coverage",
    "false matches",
    "contradictions resolved",
    "stale claims corrected",
  ]),
});
export const critique = z.strictObject({
  verdict: z.enum(["revise", "shortlist", "discard"]),
  reason: text(350),
});
export const studyState = z.strictObject({
  ...studyGoal.shape,
  market: z.string().min(1).max(100),
  question: z.string().min(1).max(500),
  cohort: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  companies: z.int().nonnegative(),
  held: z.int().nonnegative(),
  coverage: z.array(coverageRow).max(dimensions.length),
  history: z
    .array(z.strictObject({ proposal: proposedTest, review: critique }))
    .max(5),
  stop: z
    .enum([
      "limit",
      "abstained",
      "empty cohort",
      "invalid reply",
      "budget",
      "input limit",
      "duplicate",
      "finished",
    ])
    .nullable(),
});
export type StudyState = z.infer<typeof studyState>;
export const studyPitch = z.strictObject({
  study: studyState,
  proposal: proposedTest,
  author: z.string().min(1),
});
