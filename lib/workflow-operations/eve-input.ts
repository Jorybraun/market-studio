import { checkedPassage } from "../agents/specialist-evidence";
import type { Json, OperationContext } from "../workflow/contract";
import { baseType, dataRef } from "../workflow/data";
import { toJson } from "./define";
import { corroborated } from "./claim-proof";
import { currentDecisions } from "./packet";
import type { Cohort, Company, Documents } from "./values";

// Built-in inputs require an explicit safe projection. A new built-in type
// must never inherit the permissions of a reviewed company or a document.
export function permittedEveInput(type: string) {
  const base = baseType(type);
  return !!dataRef(base) || ["company", "cohort", "documents"].includes(base);
}

export function documentView(value: Documents): Documents {
  // A bridge may disclose counts, never its raw request, source IDs or
  // connector errors. Rebuild the note from bounded numeric fields.
  if (value.tool === "documents-from-sources") {
    const { saved, shortened, withheld, capped, excluded, gaps } =
      value.request;
    if (
      [saved, shortened, withheld, capped, excluded, gaps].every((n) =>
        /^\d{1,6}$/.test(n),
      )
    )
      return {
        tool: value.tool,
        request: { saved, shortened, withheld, capped, excluded, gaps },
        documents: value.documents,
        total: null,
        problem: value.problem
          ? "Partial coverage. The saved count includes omitted items. Withheld pages, limits and acquisition gaps cannot support negative conclusions."
          : null,
      };
  }
  return {
    tool: value.tool,
    request: {},
    documents: value.documents,
    total: value.total,
    problem: value.problem ? "The source could not be read." : null,
  };
}

async function checkedCompany(context: OperationContext, input: Company) {
  const company = await corroborated(context, input);
  const { row, accountId, claims, documents } = company;
  const passages = claims.flatMap((claim) => {
    const checked = checkedPassage(accountId, claim);
    if (!checked || !documents.includes(claim.documentId)) return [];
    const { passage, verdict } = checked;
    const { url, observedAt, excerpt: quote, dated } = passage;
    const source = new URL(url).hostname;
    // A rejected value and its original reader quote must never be used as
    // grounding. The verifier's exact words are the competing evidence.
    return [
      {
        kind: claim.kind,
        verdict,
        dated,
        ...(verdict === "supported" && { value: claim.value }),
        evidence: [{ source, url, observedAt, quote }],
      },
    ];
  });
  const decisions = Object.fromEntries(
    Object.entries(currentDecisions(company))
      .filter(
        ([, d]) =>
          d.agent.startsWith("eve:") &&
          d.choice &&
          d.evidence.length &&
          d.evidence.every((id) =>
            claims.some((c) => c.id === id && checkedPassage(accountId, c)),
          ),
      )
      .map(([name, d]) => [name, { choice: d.choice }]),
  );
  return {
    accountId,
    name: row.company_name,
    number: row.registration_number,
    status: row.status,
    region: row.region,
    industries: (row.industry_code ?? "").split(";").filter(Boolean),
    decisions,
    facts: passages.filter((p) => p.verdict === "supported"),
    contradicted: passages.filter((p) => p.verdict === "contradicted"),
  };
}

export async function eveInput(
  context: OperationContext,
  type: string,
  value: unknown,
): Promise<Json> {
  if (!permittedEveInput(type))
    throw Error("This built-in input cannot be sent to Eve");
  const base = baseType(type);
  async function one(item: unknown) {
    if (base === "company") return checkedCompany(context, item as Company);
    if (base === "cohort") {
      const companies = [];
      for (const member of (item as Cohort).members)
        companies.push(await checkedCompany(context, member));
      return { companies };
    }
    if (base === "documents") return documentView(item as Documents);
    return item;
  }
  if (base === type) return toJson(await one(value));
  const rows = [];
  for (const item of value as {
    key: string;
    status?: string;
    value?: unknown;
  }[]) {
    // A failed item can carry a raw connector exception and a sensitive key.
    if (item.status && item.status !== "complete")
      rows.push({ status: item.status });
    else
      rows.push({
        key: item.key,
        status: item.status,
        value: await one(item.value),
      });
  }
  return toJson(rows);
}
