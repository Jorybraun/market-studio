import { z } from "zod";

const note = (limit: number) => z.string().trim().max(limit);
export const sellerBrief = z.strictObject({
  business: note(120).min(1),
  offer: note(600).min(3),
  goals: note(800).min(3),
  constraints: note(500),
  research: note(900),
  lessons: note(900),
});
// Titles and reviewed summaries only. No file bodies, links, storage locations
// or references to documents owned by other modules.
const attachment = z.strictObject({
  title: note(120).min(1),
  summary: note(600).min(3),
});
export const reviewedContext = z.strictObject({
  brief: sellerBrief.nullable(),
  references: z.array(attachment.extend({ id: z.uuid() })).max(8),
});
export const businessRequest = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("read") }),
  z.strictObject({
    op: z.literal("review"),
    base: z.uuid().nullable(),
    brief: sellerBrief,
  }),
  z.strictObject({
    op: z.literal("attach"),
    base: z.uuid(),
    reference: attachment,
  }),
  z.strictObject({
    op: z.literal("revoke"),
    base: z.uuid(),
    reference: z.uuid(),
  }),
  z.strictObject({ op: z.literal("forget"), base: z.uuid() }),
]);
export type BusinessRequest = z.infer<typeof businessRequest>;

export type SellerBrief = z.infer<typeof sellerBrief>;
export type ReviewedBusiness = z.infer<typeof reviewedContext> & {
  revision: number;
  version: string | null;
  reviewedAt: string | null;
};
