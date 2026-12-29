import { z } from "zod";

export const followUpRequest = z.strictObject({
  before: z.string().regex(/^[a-f0-9]{64}$/),
  after: z.string().regex(/^[a-f0-9]{64}$/),
  goal: z.string().trim().min(3).max(500),
  budgetCents: z.int().min(1).max(100),
  grant: z.literal("model.call"),
});
export type FollowUpRequest = z.infer<typeof followUpRequest>;
export type FollowUpChoice = {
  before: string;
  after: string;
  market: string;
  question: string;
  from: number;
  to: number;
  changes: string[];
};

const approval = z.strictObject({
  review: z.string().regex(/^[a-f0-9]{64}$/),
  run: z.string().regex(/^run-[a-f0-9-]{36}$/),
  number: z.int().positive(),
  revision: z.int().positive(),
  at: z.iso.datetime(),
});
// This stays in the task input and review hold. The designer receives the
// separately validated study only, never the operator's source selection.
export const followUpReview = z.strictObject({
  before: approval,
  after: approval,
  market: z.string().min(1).max(80),
  question: z.string().min(1).max(500),
  mode: z.enum(["test", "live"]),
  budgetCents: followUpRequest.shape.budgetCents,
});

export type FollowUpReview = z.infer<typeof followUpReview>;
export type FollowUpTask = {
  run: string;
  revision: number;
  status: import("./storage").RunStatus;
  goal: string;
  market: string;
  from: number;
  to: number;
  budgetCents: number;
  result: string | null;
};
export type FollowUpBoard = {
  choices: FollowUpChoice[];
  tasks: FollowUpTask[];
};
