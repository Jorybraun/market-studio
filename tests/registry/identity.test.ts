import { expect, it } from "vitest";
import { resolveCompanies } from "../../lib/registry";
import type { Company } from "../../lib/ingest/plan";

function company(
  number: string,
  document: number,
  patch: Partial<Company> = {},
): Company {
  return {
    number,
    document,
    name: "Alder Search",
    basis: "register",
    status: "active",
    sic: "64191",
    region: "London",
    url: "https://shared.example",
    excerpt: "Alder Search · " + number,
    observed: "2026-01-01T00:00:00.000Z",
    ...patch,
  };
}

it("registry_preserves_leading_zeroes_and_jurisdictions", () => {
  const rows = [
    company("01234567", 1),
    company("SC000001", 2),
    company("01234567", 3, { name: "Alder Group" }),
  ];
  const result = resolveCompanies(rows);
  expect(result.accounts.map((a) => a.id)).toEqual([
    "GB:01234567",
    "GB:SC000001",
  ]);
  expect(result.accounts[0]).toMatchObject({
    legalName: "Alder Group",
    jurisdiction: null,
  });
  expect(
    result.accounts[0].observations.map((o) => o.company.document),
  ).toEqual([1, 3]);
  expect(resolveCompanies(rows.reverse())).toEqual(result);
});

it("registry_fuzzy_name_only_abstains", () => {
  const result = resolveCompanies([
    company("00123456", 1),
    company("SC123456", 2),
    company("", 3, { basis: "number on page" }),
  ]);
  expect(result.accounts).toHaveLength(2);
  expect(result.reviews).toHaveLength(1);
  expect(result.reviews[0].candidates.map((c) => c.accountId)).toEqual([
    "GB:00123456",
    "GB:SC123456",
  ]);
  expect(result.unresolved[0]).toMatchObject({
    accountId: null,
    reason: "fuzzy",
  });
});

it("holds malformed, conflicting and page-only numbers for review", () => {
  const result = resolveCompanies([
    company("1234567", 1),
    company("SCOOO123", 2),
    company("01234567", 3, { name: " " }),
    company("01234567", 4, { basis: "number on page" }),
    company("01234567", 5),
    company("01234568", 5),
  ]);
  expect(result.accounts).toHaveLength(0);
  expect(result.reviews).toHaveLength(6);
  expect(result.reviews.filter((r) => r.reason === "conflict")).toHaveLength(2);
});
