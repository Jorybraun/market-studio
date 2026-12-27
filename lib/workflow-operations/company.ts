import { evaluateRule, type Condition } from "./rules";
import {
  digest,
  evidenceHash,
  sealCohort,
  type Cohort,
  type Company,
  type NamedRule,
} from "./values";

const finished = ["complete", "not applicable"];

export function evaluateCompany(
  rule: Condition,
  company: Company,
  asOf: string,
) {
  const { row, observations, sources, claims, decisions } = company;
  const facts: Record<string, unknown> = {};
  for (const { family, value } of observations) facts[family] = value;
  const open = new Set<string>();
  if (!sources.length || sources.some((s) => !finished.includes(s.coverage)))
    open.add("observations");
  if (
    !claims.length ||
    claims.some((c) => ["proposed", "unknown"].includes(c.status))
  )
    open.add("claims");
  return evaluateRule(
    rule,
    {
      company: {
        name: row.company_name,
        number: row.registration_number,
        status: row.status,
        region: row.region,
        industries: (row.industry_code ?? "").split(/[;,\s]+/).filter(Boolean),
      },
      facts,
      observations,
      claims,
      decisions,
    },
    asOf,
    open,
  );
}

type Verdict = Cohort["held"][number]["verdict"];
export function outside(
  company: Company,
  verdict: Verdict,
  rule: string | null,
  reason: string,
) {
  return {
    accountId: company.accountId,
    name: company.row.company_name ?? "",
    verdict,
    rule,
    reason,
    evidence: evidenceHash(company),
  };
}

export type AppliedRule = NamedRule & { exclusion?: boolean };
export const ruleHash = ({
  name: _,
  exclusion = false,
  ...rule
}: AppliedRule) =>
  digest([exclusion, rule.when, rule.appliesWhen ?? null, rule.action]);

export function judge(rule: AppliedRule, company: Company, asOf: string) {
  if (rule.appliesWhen) {
    const applies = evaluateCompany(rule.appliesWhen, company, asOf);
    if (applies === null) return "unknown";
    if (!applies) return "inapplicable";
  }
  const matches = evaluateCompany(rule.when, company, asOf);
  if (matches === null) return "unknown";
  return matches === !rule.exclusion ? "include" : rule.action;
}

const reasons = {
  exclude: "Does not meet: ",
  review: "Needs review: ",
  unknown: "Not enough evidence: ",
  inapplicable: "Rule does not apply: ",
};

// A proven exclusion beats missing evidence. Unknown companies are held.
export function filterCohort(
  cohort: Omit<Cohort, "id">,
  rules: AppliedRule[],
  asOf: string,
): Cohort {
  const members: Company[] = [];
  const excluded = [...cohort.excluded];
  const held = [...cohort.held];
  for (const company of cohort.members) {
    const verdicts = rules.map((rule) => judge(rule, company, asOf));
    const required = verdicts.filter((_, i) => !rules[i].exclusion);
    const verdict = (["exclude", "review", "unknown"] as const).find((v) =>
      verdicts.includes(v),
    );
    if (verdict) {
      const { name, exclusion } = rules[verdicts.indexOf(verdict)];
      const label =
        verdict === "exclude" && exclusion ? "Excluded: " : reasons[verdict];
      (verdict === "exclude" ? excluded : held).push(
        outside(company, verdict, name, label + name),
      );
    } else if (required.length && required.every((v) => v === "inapplicable")) {
      const { name } = rules.find((r) => !r.exclusion)!;
      excluded.push(
        outside(company, "inapplicable", name, reasons.inapplicable + name),
      );
    } else members.push(company);
  }
  return sealCohort({
    ...cohort,
    rules: [
      ...cohort.rules,
      ...rules.map((rule) => ({ name: rule.name, hash: ruleHash(rule) })),
    ],
    members,
    excluded,
    held,
  });
}

// "No match" needs every scheduled source to have finished.
export const finishedSources = (cohort: Pick<Cohort, "coverage">) =>
  cohort.coverage.every((c) => c.status === "complete");
