import { z } from "zod";
import { leadOnlyClaim } from "../../../lib/research/lead-source";
import { checkedPassage } from "../../../lib/agents/specialist-evidence";
import { digest } from "../../../lib/workflow/json";
import { portTypes } from "../../../lib/workflow-operations/values";
import { isFixtureSource } from "./model";

const label = z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const handoff = z.object({
  agent: z.string().regex(/^eve:.+@[a-f0-9]{64}$/),
  choice: label.nullable(),
  evidence: z.array(hash).max(12),
  evidenceDigests: z.record(hash, hash).optional(),
  reason: z.string().min(1).max(500),
  unknown: z.string().min(1).max(500),
  nextCheck: z.string().min(1).max(500),
});

// Only show handoffs whose references resolve within this company and packet.
// Reviewer notes and model settings are excluded from this projection.
export function agentHandoffs(input: unknown) {
  const parsed = portTypes.packet.safeParse(input);
  if (!parsed.success) return [];
  return parsed.data.companies.flatMap((row) => {
    const items = [...row.facts, ...row.counterevidence];
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const item of items) {
      if (seen.has(item.id)) duplicates.add(item.id);
      seen.add(item.id);
    }
    const checked = new Map(
      items.flatMap((item) => {
        if (duplicates.has(item.id) || leadOnlyClaim(item)) return [];
        const binding = checkedPassage(row.accountId, item);
        if (!binding) return [];
        const { verdict, passage } = binding;
        return [
          [
            item.id,
            {
              fingerprint: digest(item),
              citation: {
                ...passage,
                verdict,
                fixture: isFixtureSource(
                  passage.origin,
                  new URL(passage.url).hostname,
                ),
              },
            },
          ] as const,
        ];
      }),
    );
    return Object.entries(row.decisions).flatMap(([specialist, value]) => {
      const result = handoff.safeParse(value);
      if (!label.safeParse(specialist).success || !result.success) return [];
      const {
        choice: route,
        evidence,
        unknown,
        nextCheck,
        reason,
      } = result.data;
      const citations = evidence.flatMap((id) => {
        const item = checked.get(id);
        if (!item || item.fingerprint !== result.data.evidenceDigests?.[id])
          return [];
        return [item.citation];
      });
      if (
        citations.length !== evidence.length ||
        (route && !citations.length) ||
        new Set(evidence).size !== evidence.length
      )
        return [];
      return [
        {
          accountId: row.accountId,
          company: row.name,
          specialist,
          route,
          citations,
          unknown,
          nextCheck,
          reason,
        },
      ];
    });
  });
}
