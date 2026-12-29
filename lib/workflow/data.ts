import { z } from "zod";
import { id, type Json } from "./contract";
import { leadGap, leadOnlyURL } from "../research/lead-source";

export const fieldKinds = [
  "text",
  "number",
  "boolean",
  "date",
  "url",
  "list",
] as const;

// A person's own data type. A changed definition is a new revision, so graphs
// keep the revision they name.
export const dataDefinition = z.strictObject({
  id,
  name: z.string().trim().min(1).max(80),
  description: z.string().max(1000).default(""),
  fields: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/),
        kind: z.enum(fieldKinds),
        description: z.string().max(500).default(""),
      }),
    )
    .min(1)
    .max(40)
    .refine(
      (fields) => new Set(fields.map((f) => f.name)).size === fields.length,
      "Duplicate field name",
    ),
});
export type DataDefinition = z.infer<typeof dataDefinition>;
export type SavedData = { revision: number; definition: DataDefinition };

export const dataType = (data: string, revision: number) =>
  `data:${data}@${revision}`;
export const listOf = (type: string) => `Item<${type}>[]`;
export const resultsOf = (type: string) => `ItemResult<${type}>[]`;

export const baseType = (type: string) =>
  /^Item(?:Result)?<(.+)>\[\]$/.exec(type)?.[1] ?? type;

export function dataRef(type: string) {
  const [, data, revision] =
    /^data:([a-z][a-z0-9-]*)@([1-9][0-9]*)$/.exec(type) ?? [];
  return data ? { data, revision: Number(revision) } : undefined;
}

export const evidence = z.strictObject({
  source: z.string().min(1).max(200),
  url: z.string().max(4000).nullable(),
  observedAt: z.string().min(1).max(40),
  quote: z.string().min(1).max(5000),
});
export type Evidence = z.infer<typeof evidence>;

// A URL supplied in the source label has the same authority as the URL field.
export const needsIndependentSource = (
  entry: Pick<Evidence, "url" | "source">,
) =>
  leadOnlyURL(entry.url) ||
  leadOnlyURL(entry.source) ||
  leadOnlyURL("https://" + entry.source.trim().replace(/^\/\//, ""));

export function citationLink(raw: string) {
  if (!/^https?:\/\//i.test(raw.trim()) || !URL.canParse(raw)) return;
  const link = new URL(raw);
  if (link.username || link.password) return;
  return link.href;
}

export function citationProblem(entry: Evidence) {
  if (needsIndependentSource(entry)) return leadGap;
  if (entry.url !== null && !citationLink(entry.url))
    return "Use an absolute HTTP or HTTPS citation link without credentials, or omit the URL.";
  if (!entry.source.trim() || !entry.quote.trim() || !entry.observedAt.trim())
    return "Include a source, observation date and exact quotation.";
}

// Apply at ingress only. A saved run must continue to replay its original inputs.
export function checkInputEvidence(type: string, value: Json): void {
  const base = baseType(type);
  if (base !== type && Array.isArray(value)) {
    for (const row of value)
      if (row && typeof row === "object" && "value" in row)
        checkInputEvidence(base, row.value);
    return;
  }
  if (!dataRef(type) || !value || typeof value !== "object") return;
  for (const field of Object.values(value)) {
    if (
      !field ||
      typeof field !== "object" ||
      !("evidence" in field) ||
      !Array.isArray(field.evidence)
    )
      continue;
    for (const entry of field.evidence) {
      const parsed = evidence.safeParse(entry);
      if (!parsed.success) throw Error("Invalid citation.");
      const problem = citationProblem(parsed.data);
      if (problem) throw Error(problem);
    }
  }
}

const values = {
  text: z.string().max(20_000),
  number: z.number(),
  boolean: z.boolean(),
  date: z.union([z.iso.date(), z.iso.datetime({ offset: true })]),
  url: z.url({ protocol: /^https?$/ }).max(4000),
  list: z.array(z.string().max(2000)).max(500),
};

// A null value means unknown. A value without evidence was worked out by code.
export const recordSchema = ({ fields }: DataDefinition) =>
  z.strictObject(
    Object.fromEntries(
      fields.map(({ name, kind }) => [
        name,
        z
          .strictObject({
            value: values[kind].nullable(),
            evidence: z.array(evidence).max(50),
          })
          .refine(
            (field) => field.value !== null || !field.evidence.length,
            "An unknown value cannot cite evidence",
          ),
      ]),
    ),
  );
