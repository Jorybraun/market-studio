import { z } from "zod";
import type { Company, DocumentRow } from "../ingest/plan";

export const utc = z.iso.datetime({ precision: 3 });
const observed = z.iso.datetime({ offset: true });
export const label = z.string().trim().min(1);
export const localId = z.int().positive();
const registration = /^(?:\d{8}|[A-Z]\d{7}|[A-Z]{2}\d{6})$/;
export function gbAccountId(number: string) {
  return typeof number === "string" && registration.test(number)
    ? "GB:" + number
    : null;
}
export const resolverRevision = 1;

export type Citation = Pick<
  DocumentRow,
  | "id"
  | "source"
  | "kind"
  | "url"
  | "hash"
  | "dated"
  | "dateBasis"
  | "observed"
  | "origin"
> & {
  run: number;
  version: number;
  textHash: string;
  receipt: unknown;
  connectorRevision: number | null;
};

export type AccountObservation = {
  id: string;
  company: Company;
  citation?: Citation;
  recordedAt: string;
  accountId: string | null;
  disposition: "exact" | "review" | "linked" | "rejected";
  reason:
    | "register"
    | "unverified"
    | "missing"
    | "conflict"
    | "fuzzy"
    | "invalid";
  revision: number;
  decisionId?: string;
  decidedAt?: string;
};

export type Account = {
  id: string;
  namespace: "GB";
  number: string;
  legalName: string;
  jurisdiction: string | null;
  status: string;
  observations: AccountObservation[];
};

export function observe(
  company: Company,
  recordedAt: string,
  citation?: Citation,
  trusted = true,
): AccountObservation {
  const { document, number, basis, name } = company;
  localId.parse(document);
  observed.parse(company.observed);
  const key = gbAccountId(number);
  const valid = !!key;
  const exact = trusted && basis === "register" && valid && !!name.trim();
  const reason = () => {
    if (exact) return "register";
    if (!trusted) return "conflict";
    if (!number) return name.trim() ? "fuzzy" : "missing";
    if (!valid || basis === "register") return "invalid";
    return "unverified";
  };
  return {
    id: JSON.stringify([resolverRevision, document, number]),
    company: { ...company },
    citation,
    recordedAt,
    accountId: exact ? key : null,
    disposition: exact ? "exact" : "review",
    reason: reason(),
    revision: 1,
  };
}

export function nameKey(value: string) {
  return value.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
}
function host(value: string) {
  if (!URL.canParse(value)) return "";
  const domain = new URL(value).hostname;
  // The Companies House record URL identifies the publisher.
  return domain === "find-and-update.company-information.service.gov.uk"
    ? ""
    : domain;
}

export function project(rows: AccountObservation[]) {
  const observations = [...rows].sort(
    (a, b) =>
      Date.parse(a.company.observed) - Date.parse(b.company.observed) ||
      a.company.document - b.company.document ||
      a.id.localeCompare(b.id),
  );
  const byId = new Map<string, Account>();
  for (const row of observations) {
    if (row.disposition !== "exact" || !row.accountId) continue;
    const { number, name, status } = row.company;
    // Neither the register namespace nor the office region identifies legal jurisdiction.
    byId.set(row.accountId, {
      id: row.accountId,
      namespace: "GB",
      number,
      legalName: name,
      status,
      jurisdiction: null,
      observations: [],
    });
  }
  for (const row of observations) {
    if (row.accountId) byId.get(row.accountId)?.observations.push(row);
  }
  const accounts = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  const unresolved = observations.filter((row) => !row.accountId);
  const reviews = unresolved
    .filter((row) => row.disposition === "review")
    .map((row) => {
      const { number, name, url } = row.company;
      const key = nameKey(name),
        domain = host(url);
      const candidates = accounts.flatMap((account) => {
        const evidence = account.observations.flatMap(({ company }) => {
          const basis: string[] = [];
          if (number && company.number === number) basis.push("number");
          if (key && nameKey(company.name) === key) basis.push("name");
          if (domain && host(company.url) === domain) basis.push("domain");
          return basis.length ? [{ document: company.document, basis }] : [];
        });
        return evidence.length
          ? [
              {
                accountId: account.id,
                evidence,
              },
            ]
          : [];
      });
      return {
        id: row.id,
        revision: row.revision,
        reason: row.reason,
        observation: row,
        candidates,
      };
    });
  return { accounts, observations, unresolved, reviews };
}

export function resolveCompanies(companies: Company[]) {
  // A Companies House record represents a single subject. Multiple printed
  // numbers on a page are separate assertions, never a register confirmation.
  const numbers = new Map<number, string>();
  const conflicts = new Set<number>();
  for (const { basis, document, number } of companies) {
    if (basis !== "register") continue;
    if (numbers.has(document) && numbers.get(document) !== number)
      conflicts.add(document);
    numbers.set(document, number);
  }
  return project(
    companies.map((c) =>
      observe(c, c.observed, undefined, !conflicts.has(c.document)),
    ),
  );
}
