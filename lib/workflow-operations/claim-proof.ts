import { z } from "zod";
import type { OperationContext } from "../workflow/contract";
import { digest } from "../workflow/json";
import type { CatalogOperation } from "./define";
import { portTypes, type Company, type Claim } from "./values";

const model = z.object({ modelRef: z.string().min(1) });
const binding = z.object({
  context: z.object({
    readerVersion: model,
    verifierVersion: model,
    source: z.object({ origin: z.enum(["fixture", "live"]) }),
  }),
});

function fingerprint(company: Company, claim: Claim, stage: "read" | "verify") {
  const { status, check, ...proposed } = claim;
  return digest({
    stage,
    account: company.accountId,
    row: company.row,
    proposed,
    ...(stage === "verify" && { status, check }),
  });
}

// Claims can be supplied as graph input or carried through unrelated cards.
// Only the operation that issued the claim can nominate it. The runtime then
// checks the corresponding dispatch at that exact path, including on replay.
export function withClaimProof(
  operation: CatalogOperation,
  stage: "read" | "verify",
): CatalogOperation {
  return {
    ...operation,
    modelEvidence(value) {
      const result = portTypes.company.safeParse(value);
      if (!result.success) return [];
      const company = result.data;
      const counts = new Map<string, number>();
      for (const { id } of company.claims)
        counts.set(id, (counts.get(id) ?? 0) + 1);
      return company.claims.flatMap((claim) => {
        if (counts.get(claim.id) !== 1) return [];
        if (
          stage === "read"
            ? claim.status !== "proposed"
            : !["supported", "contradicted"].includes(claim.status)
        )
          return [];
        const origin = binding.safeParse(
          stage === "read" ? claim.fact : claim.check,
        );
        if (!origin.success) return [];
        const { source, readerVersion, verifierVersion } = origin.data.context;
        return [
          {
            key: stage + ":" + claim.id,
            model: (stage === "read" ? readerVersion : verifierVersion)
              .modelRef,
            fixture: source.origin === "fixture",
            fingerprint: fingerprint(company, claim, stage),
          },
        ];
      });
    },
  };
}

export async function corroborated(
  context: OperationContext,
  company: Company,
): Promise<Company> {
  const claims: Claim[] = [];
  for (const claim of company.claims) {
    if (
      !["supported", "contradicted"].includes(claim.status) ||
      ((await context.hasModelEvidence?.(
        fingerprint(company, claim, "read"),
      )) &&
        (await context.hasModelEvidence?.(
          fingerprint(company, claim, "verify"),
        )))
    ) {
      claims.push(claim);
    } else {
      claims.push({ ...claim, status: "unknown", check: null });
    }
  }
  return { ...company, claims };
}
