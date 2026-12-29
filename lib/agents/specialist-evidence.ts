import { z } from "zod";
import type { Claim } from "../workflow-operations/values";

const verification = z.object({
  context: z.object({
    claimId: z.string(),
    accountId: z.string(),
    cutoffAt: z.string(),
    readerVersion: z.object({ modelRef: z.string().min(1) }),
    verifierVersion: z.object({ modelRef: z.string().min(1) }),
    source: z.object({ receiptId: z.string().min(1), url: z.string() }),
  }),
  verdict: z.enum(["supported", "contradicted"]),
  passage: z.object({
    claimId: z.string(),
    documentId: z.string(),
    receiptId: z.string().min(1),
    excerpt: z.string().trim().min(1),
    url: z.url({ protocol: /^https?$/ }),
    origin: z.enum(["live", "fixture"]),
    dated: z.union([z.iso.date(), z.iso.datetime({ offset: true })]).nullable(),
    observedAt: z.iso.datetime({ offset: true }),
  }),
});

export function checkedPassage(
  accountId: string,
  c: Pick<
    Claim,
    "id" | "documentId" | "reader" | "verifier" | "status" | "cutoffAt"
  > & { check: unknown },
) {
  const parsed = verification.safeParse(c.check);
  if (!parsed.success || c.reader === c.verifier) return;
  const { context, verdict, passage } = parsed.data;
  if (
    context.accountId !== accountId ||
    context.claimId !== c.id ||
    context.cutoffAt !== c.cutoffAt ||
    context.readerVersion.modelRef === context.verifierVersion.modelRef ||
    context.source.receiptId !== passage.receiptId ||
    context.source.url !== passage.url ||
    passage.claimId !== c.id ||
    passage.documentId !== String(c.documentId) ||
    c.status !== verdict ||
    Date.parse(passage.observedAt) > Date.parse(c.cutoffAt) ||
    (passage.dated && Date.parse(passage.dated) > Date.parse(c.cutoffAt))
  )
    return;
  const url = new URL(passage.url);
  if (url.username || url.password) return;
  return { verdict, passage };
}
