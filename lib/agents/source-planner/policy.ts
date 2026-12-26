import { connectors } from "../../ingest/plan";
import type { CatalogEntry, DraftItem, PlannerSnapshot } from "./contracts";

const companyFields = new Set([
  "company_name",
  "company_number",
  "status",
  "sic",
  "domain",
  "website",
  "location",
  "services",
  "workflow",
  "job_title",
  "job_description",
  "technology",
  "publication_date",
  "url",
  "title",
  "excerpt",
]);

// Only the trusted brief and reviewed catalog may introduce query text.
function queryOptions({ brief }: PlannerSnapshot, { source }: CatalogEntry) {
  if (source.kind !== "search") return [];
  const against = new Set(brief.against);
  const positive = new Set([...source.queries, ...brief.clues]);
  return [
    ...Array.from(against, (text) => ({ text, stance: "against" as const })),
    ...Array.from(positive)
      .filter((text) => !against.has(text))
      .map((text) => ({ text, stance: "for" as const })),
  ];
}

export type Refusal = {
  sourceId: string;
  codes: Array<
    | "ABSENT_SOURCE"
    | "REVISION_MISMATCH"
    | "TERMS_UNKNOWN"
    | "RIGHTS_UNCLEAR"
    | "COST_UNKNOWN"
    | "COST_LIMIT"
    | "FIELD_OUT_OF_PURPOSE"
    | "QUERY_OUT_OF_SCOPE"
    | "COUNTEREXAMPLE_LIMIT"
    | "REQUEST_LIMIT"
    | "DUPLICATE_SOURCE"
  >;
};

export function inspect(snapshot: PlannerSnapshot, row: CatalogEntry) {
  const {
    source,
    sourceRevision,
    connectorRevision,
    priceRange,
    purpose,
    termsRef,
    rights,
  } = row;
  const codes: Refusal["codes"] = [];
  if (connectorRevision !== connectors[source.kind].revision)
    codes.push("REVISION_MISMATCH");
  if (!termsRef) codes.push("TERMS_UNKNOWN");
  if (rights !== "cleared") codes.push("RIGHTS_UNCLEAR");
  if (!priceRange) codes.push("COST_UNKNOWN");
  else if (
    priceRange[1] > snapshot.budget.maxUsdCents ||
    (source.kind === "monid" && priceRange[1] / 100 > source.maxUsd)
  )
    codes.push("COST_LIMIT");

  const fields = row.fields.filter(
    (field) =>
      companyFields.has(field) ||
      (field === "professional_role" && purpose === "professional_roles"),
  );
  if (fields.length !== row.fields.length) codes.push("FIELD_OUT_OF_PURPOSE");
  const queries = queryOptions(snapshot, row);
  if (queries.filter((q) => q.stance === "against").length > 8)
    codes.push("COUNTEREXAMPLE_LIMIT");
  return {
    codes,
    option: {
      sourceId: source.id,
      kind: source.kind,
      sourceRevision,
      connectorRevision,
      purpose,
      fields,
      queries,
      priceRange,
    },
  };
}

type Option = ReturnType<typeof inspect>["option"];

export type ProposalItem = DraftItem & {
  connectorRevision: number;
  costUsdCents: [number, number];
  termsRef: string;
  accessCaveats: string[];
};

export function validateItem(
  item: DraftItem,
  option: Option,
  row: CatalogEntry,
): ProposalItem | Refusal {
  const { sourceId, expectedFields, stopAfterRequests, queries } = item;
  const refuse = (...codes: Refusal["codes"]) => ({ sourceId, codes });
  if (item.sourceRevision !== option.sourceRevision)
    return refuse("REVISION_MISMATCH");
  if (
    expectedFields.some((f) => !option.fields.includes(f)) ||
    new Set(expectedFields).size !== expectedFields.length
  )
    return refuse("FIELD_OUT_OF_PURPOSE");
  if (
    queries.some(
      (q) =>
        !option.queries.some((o) => o.text === q.text && o.stance === q.stance),
    ) ||
    (option.kind === "search" && queries.length === 0)
  )
    return refuse("QUERY_OUT_OF_SCOPE");

  // Preserve the brief's challenges before filling the remaining Plan v1 slots.
  const challenges = option.queries.filter((q) => q.stance === "against");
  const selected = new Map<string, DraftItem["queries"][number]>(
    challenges.map((q) => [q.text, q]),
  );
  for (const q of queries) selected.set(q.text, q);
  const bounded = [...selected.values()].slice(0, 8);
  if (bounded.length > stopAfterRequests) return refuse("REQUEST_LIMIT");

  if (!row.priceRange || !row.termsRef) throw Error("Source failed preflight");
  const [low, high] = row.priceRange;
  const units = option.kind === "monid" ? 1 : stopAfterRequests;
  return {
    ...item,
    queries: bounded,
    connectorRevision: option.connectorRevision,
    costUsdCents: [low, high * units],
    termsRef: row.termsRef,
    accessCaveats: [
      connectors[option.kind].access,
      "Requires separate operator permission and budget.",
    ],
  };
}

export function coverageAtCutoff(snapshot: PlannerSnapshot) {
  const cutoff = Date.parse(snapshot.cutoffAt);
  return snapshot.coverage
    .filter((c) => Date.parse(c.observed) <= cutoff)
    .map((c) => {
      const documents = c.documents.filter(
        (d) => Date.parse(d.observed) <= cutoff,
      );
      let state:
        | "observed"
        | "unknown"
        | "not applicable"
        | "source unavailable"
        | "not observed" = "unknown";
      if (!c.applicable) state = "not applicable";
      else if (["failed", "disconnected", "not allowed"].includes(c.status))
        state = "source unavailable";
      else if (
        c.status === "complete" &&
        c.receiptId &&
        !c.issue &&
        documents.length === c.documents.length
      )
        state = documents.length ? "observed" : "not observed";
      return { ...c, documents: documents.length, state };
    });
}

export function gaps(
  snapshot: PlannerSnapshot,
  rows: ReturnType<typeof coverageAtCutoff>,
  items: ProposalItem[],
) {
  // A complete receipt speaks only for that source revision and query.
  const recorded = rows.filter((c) => c.state !== "observed");
  const missing = snapshot.catalog.flatMap(({ source, sourceRevision }) => {
    const item = items.find((i) => i.sourceId === source.id);
    const queries =
      source.kind === "search"
        ? [
            ...new Set([
              ...source.queries,
              ...(item?.queries.map((q) => q.text) ?? []),
            ]),
          ]
        : [];
    return (queries.length ? queries : [null])
      .filter(
        (query) =>
          !rows.some(
            (c) =>
              c.source === source.id &&
              c.sourceRevision === sourceRevision &&
              c.query === query,
          ),
      )
      .map((query) => ({
        source: source.id,
        sourceRevision,
        query,
        state: "unknown" as const,
        status: null,
        issue: null,
        run: null,
        receiptId: null,
        observed: null,
        applicable: null,
        documents: null,
      }));
  });
  return [...recorded, ...missing];
}
