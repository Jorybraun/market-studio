import { z } from "zod";
import { id } from "./contract";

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
