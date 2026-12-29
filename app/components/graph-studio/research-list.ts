import { z } from "zod";
import { leadOnlyClaim, leadGap } from "../../../lib/research/lead-source";
import { factValues, type FactKind } from "../../../lib/research/facts";
import { isFixtureSource, words, type RunDataMode } from "./model";

type Verdict = "supported" | "contradicted";
type ResearchClaim = {
  kind: string;
  verdict: Verdict;
  proposition: string;
  quote: string;
  url: string | null;
  fixture: boolean;
  dated: string | null;
  observedAt: string | null;
};

export type ResearchRow = {
  key: string;
  accountId: string | null;
  name: string;
  status: Verdict | "mixed" | "unknown" | "held";
  claims: ResearchClaim[];
  gaps: string[];
};

// Read only fields intended for the list. A broken claim must not hide the
// other companies or expose raw proposals, decisions or reviewer notes.
const company = z.object({
  accountId: z.string(),
  name: z.string(),
  facts: z.array(z.unknown()),
  counterevidence: z.array(z.unknown()),
  unknowns: z.array(z.string()),
});
const packet = z.object({
  companies: z.array(company),
  held: z.array(
    z.object({
      accountId: z.string().nullable(),
      name: z.string(),
      reason: z.string(),
    }),
  ),
});
const date = z
  .union([z.iso.date(), z.iso.datetime({ offset: true })])
  .nullable()
  .catch(null);
const claim = z.object({
  id: z.string(),
  kind: z.string(),
  status: z.string(),
  value: z.unknown(),
  fact: z.object({
    proposal: z.object({ polarity: z.enum(["affirmed", "negated"]) }),
  }),
  check: z.object({
    context: z.object({ accountId: z.string() }).optional(),
    verdict: z.string(),
    passage: z.object({
      claimId: z.string().optional(),
      origin: z.string().optional(),
      excerpt: z.string().regex(/\S/),
      url: z.string().nullish(),
      dated: date,
      observedAt: date,
    }),
  }),
});

function sourceURL(value: string | null | undefined) {
  if (
    !value ||
    !/^https?:\/\//i.test(value) ||
    /[\s\p{Cc}\\]/u.test(value) ||
    !URL.canParse(value)
  )
    return null;
  const url = new URL(value);
  return url.username || url.password ? null : value;
}

function checked(
  input: unknown,
  verdict: Verdict,
  accountId: string,
): ResearchClaim | string {
  if (leadOnlyClaim(input)) return leadGap;
  const parsed = claim.safeParse(input);
  if (!parsed.success) return "Reader claim or verifier passage unavailable.";
  const { id, kind, status, value, fact, check } = parsed.data;
  const { claimId, excerpt, url, dated, observedAt } = check.passage;
  if (
    status !== verdict ||
    check.verdict !== verdict ||
    (claimId !== undefined && claimId !== id) ||
    (check.context && check.context.accountId !== accountId)
  )
    return "Verifier result does not match this claim and company.";
  const source = sourceURL(url);
  if (!source) return "Verifier source link unavailable.";
  const fields = Object.hasOwn(factValues, kind)
    ? factValues[kind as FactKind].safeParse(value)
    : null;
  if (!fields?.success) return "Reader claim unavailable.";
  const details = Object.entries(fields.data)
    .filter(([name, item]) => name !== "kind" && item != null)
    .map(([name, item]) => {
      const text = Array.isArray(item) ? item.join(", ") : item;
      return words(name) + " — " + text;
    });
  return {
    kind,
    verdict,
    proposition: [fact.proposal.polarity, ...details].join(" · "),
    quote: excerpt,
    url: source,
    fixture: isFixtureSource(check.passage.origin, new URL(source).hostname),
    dated,
    observedAt,
  };
}

function companyRow(row: z.infer<typeof company>): ResearchRow {
  const claims: ResearchClaim[] = [];
  const gaps = new Set(row.unknowns);
  const verdicts = new Set<Verdict>();
  for (const [items, verdict] of [
    [row.facts, "supported"],
    [row.counterevidence, "contradicted"],
  ] as const) {
    for (const item of items) {
      const result = checked(item, verdict, row.accountId);
      if (typeof result === "string") {
        gaps.add(result);
        continue;
      }
      if (!result.dated) gaps.add("Source date unknown.");
      if (!result.observedAt) gaps.add("Observation date unknown.");
      verdicts.add(verdict);
      claims.push(result);
    }
  }
  if (!claims.length && !gaps.size)
    gaps.add("No checked evidence for this company.");
  return {
    key: row.accountId,
    accountId: row.accountId,
    name: row.name,
    status: verdicts.size > 1 ? "mixed" : (claims[0]?.verdict ?? "unknown"),
    claims,
    gaps: [...gaps],
  };
}

export function researchRows(input: unknown): ResearchRow[] {
  const parsed = packet.safeParse(input);
  if (!parsed.success) return [];
  const rows = parsed.data.companies.map(companyRow);
  parsed.data.held.forEach(({ name, accountId, reason }, index) => {
    rows.push({
      key: "held-" + index,
      accountId,
      name: name || "Unresolved company",
      status: "held",
      claims: [],
      gaps: [reason],
    });
  });
  return rows;
}

type Context = {
  run: string;
  graph: string;
  revision: number;
  question: string;
  review: string;
  dataMode?: RunDataMode;
  // Older callers only supplied a positive test-data flag.
  testData?: boolean;
};

function csvCell(value: string) {
  // CSV quoting alone does not stop spreadsheets from evaluating a formula.
  const prefix = /^[\s\p{Cc}\p{Cf}]*[=+@＝＋－＠-]/u.test(value) ? "'" : "";
  return '"' + prefix + value.replaceAll('"', '""') + '"';
}

// One plain URL cell per claim, beside its own verdict, passage and dates.
export function researchCSV(rows: ResearchRow[], context: Context): string {
  const mode = context.dataMode ?? (context.testData ? "test" : "unknown");
  const label = {
    test: "Fictional test data",
    live: "Workspace",
    unknown: "Data mode unknown",
  }[mode];
  const columns = [
    "kind",
    "verdict",
    "proposition",
    "verifier passage",
    "URL",
    "source date",
    "observed at",
  ];
  const width = rows.reduce((max, row) => Math.max(max, row.claims.length), 1);
  const header = [
    "Company",
    "Account ID",
    "Status",
    "Gaps",
    "Run",
    "Graph",
    "Revision",
    "Question",
    "Review",
    "Data mode",
    ...Array.from({ length: width }, (_, index) =>
      columns.map((name) => "Claim " + (index + 1) + " " + name),
    ).flat(),
  ];
  const line = (cells: string[]) => cells.map(csvCell).join(",");
  const lines = [line(header)];
  for (const row of rows) {
    const cells = [
      row.name,
      row.accountId ?? "",
      row.status,
      row.gaps.join("\n"),
      context.run,
      context.graph,
      String(context.revision),
      context.question,
      context.review,
      mode !== "test" && row.claims.some((c) => c.fixture)
        ? label + " · includes fixture evidence"
        : label,
    ];
    for (const c of row.claims)
      cells.push(
        c.kind,
        c.verdict,
        c.proposition,
        c.quote,
        sourceURL(c.url) ?? "",
        c.dated ?? "",
        c.observedAt ?? "",
      );
    while (cells.length < header.length) cells.push("");
    lines.push(line(cells));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
