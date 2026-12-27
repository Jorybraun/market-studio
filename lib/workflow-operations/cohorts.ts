import { z } from "zod";
import type { Company as SourceCompany } from "../ingest/plan";
import { resolveCompanies } from "../registry";
import { gbAccountId } from "../registry/identity";
import { applyDecision } from "../registry/review";
import { filterCohort, finishedSources, outside } from "./company";
import { defineOperation } from "./define";
import { classifyRow } from "./membership";
import {
  digest,
  evidenceHash,
  namedRule,
  sealCohort,
  type Cohort,
  type Company,
  type CompanyList,
  type Identities,
  type Listing,
} from "./values";

const pure = {
  budget: "No calls.",
  retry: { automatic: true, reason: "The result depends only on its inputs." },
  sideEffect: "None.",
};
const instant = z.iso.datetime({ offset: true });

function sourceCompany({ row, basis }: Listing, index: number): SourceCompany {
  return {
    number: (row.registration_number ?? "").trim().toUpperCase(),
    name: (row.company_name ?? "").trim(),
    basis: basis === "register" ? "register" : "number on page",
    status: row.status ?? "",
    sic: row.industry_code ?? "",
    region: row.region ?? "",
    url: row.source_ref ?? "",
    excerpt: "",
    observed: row.observed_at,
    document: index + 1,
  };
}

type Link = { listing: number; accountId: string };
export function resolveListings(
  list: Pick<CompanyList, "market" | "listings" | "coverage">,
  asOf: string,
  choice?: "linkExactNumbers" | "acceptSuppliedNumbers" | "leaveUnresolved",
): Identities {
  const { market, listings, coverage } = list;
  const invalid: Identities["unresolved"] = [];
  const companies = listings.flatMap((listing, index) => {
    const { row, basis } = listing;
    const seen = instant.safeParse(row.observed_at);
    if (
      seen.success &&
      // Register reads and saved pages happen during the run. A supplied date cannot.
      (basis === "register" ||
        listing.document !== null ||
        Date.parse(seen.data) <= Date.parse(asOf))
    )
      return [sourceCompany(listing, index)];
    invalid.push({
      id: "listing:" + (index + 1),
      revision: 1,
      reason: "Missing or invalid observation time",
      row,
      candidates: [],
    });
    return [];
  });
  const result = resolveCompanies(companies);
  const links: Link[] = [];
  const observations = new Map(result.observations.map((o) => [o.id, o]));
  const accepted = new Map<string, number[]>();
  for (const review of result.reviews) {
    const { company } = review.observation;
    if (choice === "linkExactNumbers" || choice === "acceptSuppliedNumbers") {
      const match = review.candidates.find((c) =>
        c.evidence.some((e) => e.basis.includes("number")),
      );
      const register = match?.evidence
        .filter((e) => e.basis.includes("number"))
        .flatMap(({ document }) =>
          result.observations.filter(
            (o) => o.company.document === document && o.disposition === "exact",
          ),
        )[0];
      if (match && register) {
        // The registry's own rules reject a stale or contradictory link.
        applyDecision(observations, {
          id: "workflow:" + review.id,
          at: asOf,
          value: {
            supersedes: null,
            request: {
              action: "link",
              requestKey: review.id,
              operator: "Workflow decision",
              reason: "Same registration number",
              run: 1,
              observationId: review.id,
              expectedRevision: review.revision,
              accountId: match.accountId,
              registerObservationId: register.id,
            },
          },
        });
        links.push({
          listing: company.document - 1,
          accountId: match.accountId,
        });
        continue;
      }
    }
    const supplied =
      choice === "acceptSuppliedNumbers" && company.name
        ? gbAccountId(company.number)
        : null;
    if (supplied)
      accepted.set(supplied, [
        ...(accepted.get(supplied) ?? []),
        company.document - 1,
      ]);
  }
  const accounts: Identities["accounts"] = result.accounts.map((account) => {
    const exact = account.observations.map((o) => o.company.document - 1);
    const indexes = [
      ...exact,
      ...links.filter((l) => l.accountId === account.id).map((l) => l.listing),
    ];
    return {
      accountId: account.id,
      // Register fields win over any supplied or printed row.
      row: listings[exact.at(-1)!].row,
      identity: "register",
      documents: indexes.flatMap((i) => listings[i].document ?? []),
    };
  });
  const settled = new Set(links.map((l) => l.listing));
  for (const [accountId, indexes] of accepted) {
    const rows = indexes.map((i) => listings[i].row);
    // One number with different company details needs a person to choose.
    if (
      new Set(
        rows.map((r) => digest([r.company_name, r.status, r.industry_code])),
      ).size > 1
    )
      continue;
    accounts.push({
      accountId,
      row: rows[0],
      identity: "operator",
      documents: indexes.flatMap((i) => listings[i].document ?? []),
    });
    for (const index of indexes) settled.add(index);
  }
  const unresolved = result.reviews
    .filter((r) => !settled.has(r.observation.company.document - 1))
    .map((r) => ({
      id: r.id,
      revision: r.revision,
      reason: r.reason,
      row: listings[r.observation.company.document - 1].row,
      candidates: r.candidates.map(({ accountId, evidence }) => ({
        accountId,
        basis: [...new Set(evidence.flatMap((e) => e.basis))],
      })),
    }));
  return {
    market,
    listings,
    coverage,
    accounts: accounts.sort((a, b) => (a.accountId < b.accountId ? -1 : 1)),
    unresolved: [...invalid, ...unresolved],
  };
}

const identitySummary = (value: Identities) =>
  `${value.accounts.length} companies, ${value.unresolved.length} unresolved rows`;

const resolve = defineOperation({
  id: "resolve-identity",
  title: "Match company identities",
  description:
    "Group rows by exact registration number. A name or domain match alone goes to review.",
  config: z.strictObject({}),
  defaultConfig: {},
  inputs: { companies: { type: "company-list" } },
  outputs: { resolved: "identities", unknown: "identities" },
  effect: "pure",
  policy: {
    ...pure,
    authority: "code",
    trace: "Companies matched and rows left unresolved.",
  },
  run({ context, inputs }) {
    const value = resolveListings(inputs.companies, context.asOf);
    return {
      port: value.unresolved.length ? "unknown" : "resolved",
      value,
      summary: identitySummary(value),
    };
  },
});

const identityChoices = [
  "linkExactNumbers",
  "acceptSuppliedNumbers",
  "leaveUnresolved",
] as const;
const reviewIdentity = defineOperation({
  id: "review-identity",
  title: "Review identities",
  description:
    "Hold for a person to link matching numbers, accept supplied numbers or leave rows unresolved.",
  config: z.strictObject({}),
  defaultConfig: {},
  inputs: { identities: { type: "identities" } },
  outputs: { reviewed: "identities" },
  effect: "pure",
  choices: () => [...identityChoices],
  policy: { ...pure, authority: "person", trace: "The choice and its effect." },
  run({ context, inputs: { identities }, decision }) {
    if (!decision)
      return {
        reason: `${identities.unresolved.length} rows have no confirmed company`,
        choices: [...identityChoices],
        payload: { unresolved: identities.unresolved },
      };
    const value = resolveListings(
      identities,
      context.asOf,
      z.enum(identityChoices).parse(decision.choice),
    );
    return {
      port: "reviewed",
      value,
      summary: decision.choice + ": " + identitySummary(value),
    };
  },
});

const cohortSummary = (value: Cohort) =>
  `${value.members.length} companies, ${value.excluded.length} excluded, ${value.held.length} held`;

// The rule behind each of the shared classifier's scope exclusions.
const scopeRules: Record<string, string> = {
  "Industry not selected": "Industries",
  "Status does not match": "Status",
  "Registered address does not match": "Region",
};

const freeze = defineOperation({
  id: "freeze-cohort",
  title: "Freeze company list",
  description:
    "Apply the market's industry, status, region, attributes and exclusions once and fix the result.",
  config: z.strictObject({}),
  defaultConfig: {},
  inputs: { identities: { type: "identities" } },
  outputs: { cohort: "cohort", empty: "cohort", unknown: "cohort" },
  effect: "pure",
  policy: {
    ...pure,
    authority: "code",
    trace: "Companies included, excluded and held.",
  },
  run({ context, inputs: { identities } }) {
    const { market, accounts, unresolved, coverage } = identities;
    const draft: Omit<Cohort, "id"> = {
      input: digest([identities.listings, accounts, unresolved]),
      market,
      rules: [
        {
          name: "Industries",
          hash: digest(["industries", [...market.industries].sort()]),
        },
        { name: "Status", hash: digest(["status", market.status]) },
        { name: "Region", hash: digest(["region", market.region]) },
      ],
      members: [],
      excluded: [],
      held: unresolved.map(({ row, reason }) => ({
        accountId: null,
        name: row.company_name ?? "",
        verdict: "review" as const,
        rule: null,
        reason: "Unresolved identity: " + reason,
        evidence: evidenceHash({ row }),
      })),
      coverage,
    };
    for (const { accountId, row, identity, documents } of accounts) {
      const company: Company = {
        accountId,
        row,
        identity,
        documents: [...new Set(documents)],
        reason: "",
        observations: [],
        sources: [],
        claims: [],
        decisions: {},
      };
      const cutoff = identity === "register" ? row.observed_at : context.asOf;
      const { decision, reason } = classifyRow(row, market, cutoff);
      if (decision === "out of scope")
        draft.excluded.push(
          outside(company, "exclude", scopeRules[reason] ?? null, reason),
        );
      else if (decision === "unresolved")
        draft.held.push(outside(company, "unknown", null, reason));
      else draft.members.push({ ...company, reason });
    }
    const rules = [
      ...market.attributes,
      ...market.exclusions.map((rule) => ({ ...rule, exclusion: true })),
    ];
    const value = filterCohort(draft, rules, context.asOf);
    return {
      port: value.members.length
        ? "cohort"
        : value.held.length || !finishedSources(value)
          ? "unknown"
          : "empty",
      value,
      summary: cohortSummary(value),
    };
  },
});

const apply = defineOperation({
  id: "filter-cohort",
  title: "Filter companies by rules",
  description:
    "Keep companies that meet every rule. Companies without enough evidence are held.",
  config: z.strictObject({
    // Empty means the market's evidence rules.
    rules: z.array(namedRule).max(20).default([]),
  }),
  defaultConfig: { rules: [] },
  inputs: { cohort: { type: "cohort" } },
  outputs: { matched: "cohort", none: "cohort", unknown: "cohort" },
  effect: "pure",
  policy: {
    ...pure,
    authority: "code",
    trace: "Companies kept, excluded and held.",
  },
  run({ context, config, inputs: { cohort } }) {
    const rules = config.rules.length
      ? config.rules
      : cohort.market.evidenceRules;
    if (!rules.length) throw Error("Add at least one rule");
    const value = filterCohort(cohort, rules, context.asOf);
    return {
      port: value.members.length
        ? "matched"
        : value.held.length || !finishedSources(value)
          ? "unknown"
          : "none",
      value,
      summary: cohortSummary(value),
    };
  },
});

function standing(cohort: Cohort, id: string) {
  const member = cohort.members.find((m) => m.accountId === id);
  if (member)
    return {
      verdict: "include" as const,
      rule: null,
      reason: member.reason,
      evidence: evidenceHash(member),
    };
  const other = [...cohort.excluded, ...cohort.held].find(
    (o) => o.accountId === id,
  );
  if (!other)
    return {
      verdict: "not found" as const,
      rule: null,
      reason: "Not returned by this list's sources",
      evidence: null,
    };
  const { verdict, rule, reason, evidence } = other;
  return { verdict, rule, reason, evidence };
}

function difference(from: Cohort["rules"], against: Cohort["rules"]) {
  const left = against.map((r) => r.hash);
  return from.filter(({ hash }) => {
    const index = left.indexOf(hash);
    if (index < 0) return true;
    left.splice(index, 1);
    return false;
  });
}

export function compareCohorts(
  before: Cohort,
  after: Cohort,
  oneRule: boolean,
) {
  const removed = difference(before.rules, after.rules);
  const added = difference(after.rules, before.rules);
  const sameInput = before.input === after.input;
  if (oneRule && !sameInput)
    throw Error("The two lists used different companies or evidence");
  if (oneRule && (removed.length > 1 || added.length > 1))
    throw Error("More than one rule changed. Compare one edit at a time.");
  // Join on the legal company key. Rows with no confirmed company cannot join.
  const ids = new Set(
    [before, after].flatMap((c) =>
      [...c.members, ...c.excluded, ...c.held].flatMap(
        (row) => row.accountId ?? [],
      ),
    ),
  );
  const ruleChanged = !!(removed.length || added.length);
  const companies = [...ids].sort().map((accountId) => {
    const previous = standing(before, accountId);
    const next = standing(after, accountId);
    const was = previous.verdict === "include";
    const is = next.verdict === "include";
    const evidence = previous.evidence !== next.evidence;
    const cause =
      was === is
        ? null
        : !previous.evidence || !next.evidence
          ? ("coverage" as const)
          : ruleChanged && evidence
            ? ("rule and evidence" as const)
            : evidence
              ? ("evidence" as const)
              : ("rule" as const);
    return {
      accountId,
      name: [before, after]
        .flatMap((c) => [
          ...c.members.map((m) => ({
            accountId: m.accountId,
            name: m.row.company_name,
          })),
          ...c.excluded,
          ...c.held,
        ])
        .find((row) => row.accountId === accountId)!.name,
      change: was
        ? is
          ? ("stayed in" as const)
          : ("left" as const)
        : is
          ? ("entered" as const)
          : ("stayed out" as const),
      cause,
      old: previous,
      new: next,
    };
  });
  const counts = {
    old: before.members.length,
    entries: companies.filter((c) => c.change === "entered").length,
    exits: companies.filter((c) => c.change === "left").length,
    new: after.members.length,
  };
  if (counts.new !== counts.old + counts.entries - counts.exits)
    throw Error("Comparison counts do not balance");
  const transitions: Record<string, number> = {};
  for (const row of companies) {
    const cell = row.old.verdict + " > " + row.new.verdict;
    transitions[cell] = (transitions[cell] ?? 0) + 1;
  }
  return {
    before: before.id,
    after: after.id,
    sameInput,
    rulesRemoved: removed.map((r) => r.name),
    rulesAdded: added.map((r) => r.name),
    counts,
    transitions,
    companies,
  };
}

const compare = defineOperation({
  id: "compare-cohorts",
  title: "Compare two company lists",
  description:
    "Show which companies entered or left between two results, and the rule and evidence behind each change.",
  config: z.strictObject({
    // "oneRule" needs the same frozen input and at most one edited rule.
    mode: z.enum(["oneRule", "anyChange"]).default("oneRule"),
  }),
  defaultConfig: {},
  inputs: { before: { type: "cohort" }, after: { type: "cohort" } },
  outputs: { changed: "comparison", unchanged: "comparison" },
  effect: "pure",
  policy: {
    ...pure,
    authority: "code",
    trace: "Old count, entries, exits and new count.",
  },
  run({ config, inputs }) {
    const value = compareCohorts(
      inputs.before,
      inputs.after,
      config.mode === "oneRule",
    );
    const { old, entries, exits } = value.counts;
    return {
      port: entries || exits ? "changed" : "unchanged",
      value,
      summary: `${old} + ${entries} entered - ${exits} left = ${value.counts.new}`,
    };
  },
});

const split = defineOperation({
  id: "split-cohort",
  title: "Prepare companies for a per-company step",
  description: "List each company as one item for a foreach step.",
  config: z.strictObject({}),
  defaultConfig: {},
  inputs: { cohort: { type: "cohort" } },
  outputs: { items: "Item<company>[]" },
  effect: "pure",
  policy: { ...pure, authority: "code", trace: "Items listed." },
  run: ({ inputs: { cohort } }) => ({
    port: "items",
    value: cohort.members.map((value) => ({ key: value.accountId, value })),
    summary: cohort.members.length + " companies",
  }),
});

const collect = defineOperation({
  id: "collect-companies",
  title: "Collect per-company results",
  description:
    "Return per-company results to their list. A company whose step failed is held with the reason.",
  config: z.strictObject({}),
  defaultConfig: {},
  inputs: {
    cohort: { type: "cohort" },
    results: { type: "ItemResult<company>[]" },
  },
  outputs: { cohort: "cohort", unknown: "cohort" },
  effect: "pure",
  policy: { ...pure, authority: "code", trace: "Companies returned and held." },
  run({ inputs: { cohort, results } }) {
    const rows = new Map(results.map((r) => [r.key, r]));
    if (
      rows.size !== results.length ||
      results.some((r) => !cohort.members.some((m) => m.accountId === r.key))
    )
      throw Error("Results do not belong to this company list");
    const members: Company[] = [];
    const held = [...cohort.held];
    for (const member of cohort.members) {
      const result = rows.get(member.accountId);
      if (result?.status === "complete") {
        if (result.value.accountId !== member.accountId)
          throw Error("A per-company step changed the company");
        members.push(result.value);
      } else
        held.push(
          outside(
            member,
            "unknown",
            null,
            "Per-company step " + (result?.status ?? "missing"),
          ),
        );
    }
    const { id: _, ...rest } = cohort;
    const value = sealCohort({
      ...rest,
      // New evidence makes a new frozen input for later rule comparisons.
      input: digest([
        cohort.input,
        members.map((m) => [m.accountId, evidenceHash(m)]),
      ]),
      members,
      held,
    });
    return {
      port: members.length || !cohort.members.length ? "cohort" : "unknown",
      value,
      summary: cohortSummary(value),
    };
  },
});

export const cohortOperations = [
  resolve,
  reviewIdentity,
  freeze,
  apply,
  compare,
  split,
  collect,
];
