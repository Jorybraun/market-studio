import { z } from "zod";

export const instant = z.iso.datetime({ precision: 3 });
const date = z.union([z.iso.date(), instant]);
const field = z.string().max(400).regex(/\S/);
const list = z.array(field).max(12);

// A missing attribute is null. In particular, missing volumes are never zero.
export const factValues = {
  service_offering: z.strictObject({
    kind: z.literal("service_offering"),
    workflow: field,
    client: field.nullable(),
    promisedOutput: field.nullable(),
  }),
  workflow_step: z.strictObject({
    kind: z.literal("workflow_step"),
    actor: field,
    input: field.nullable(),
    action: field,
    tool: field.nullable(),
    output: field.nullable(),
    mode: z.enum(["manual", "automated", "mixed", "unspecified"]),
  }),
  work_volume: z.strictObject({
    kind: z.literal("work_volume"),
    count: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER),
    unit: field,
    period: field,
    scope: field,
  }),
  staffing_role: z.strictObject({
    kind: z.literal("staffing_role"),
    role: field,
    team: field.nullable(),
    duties: list.nullable(),
    skills: list.nullable(),
    date: date.nullable(),
  }),
  change_event: z.strictObject({
    kind: z.literal("change_event"),
    type: field,
    subject: field,
    eventDate: date.nullable(),
  }),
  existing_solution: z.strictObject({
    kind: z.literal("existing_solution"),
    system: field,
    use: field,
    evidence: field,
    date: date.nullable(),
  }),
  pain_statement: z.strictObject({
    kind: z.literal("pain_statement"),
    speakerRole: field,
    statement: field,
    date: date.nullable(),
  }),
} as const;

export type FactKind = keyof typeof factValues;
export type FactValue = z.infer<(typeof factValues)[FactKind]>;
export const definitionRevision = 1;

export const passageSchema = z.strictObject({
  excerpt: z.string().max(1600).regex(/\S/),
  locator: z.strictObject({
    start: z.int().nonnegative(),
    end: z.int().positive(),
  }),
});
export type Passage = z.infer<typeof passageSchema>;

const missing = {
  value: z.null(),
  eventTime: z.null(),
  passage: z.null(),
};

export function readerSchema(kind: FactKind) {
  return z
    .discriminatedUnion("state", [
      z.strictObject({
        state: z.literal("observed"),
        applicability: z.literal("applicable"),
        polarity: z.enum(["affirmed", "negated"]),
        value: factValues[kind],
        eventTime: date.nullable(),
        passage: passageSchema,
      }),
      z.strictObject({
        state: z.literal("not_observed"),
        applicability: z.literal("applicable"),
        ...missing,
      }),
      z.strictObject({
        state: z.literal("not_applicable"),
        applicability: z.literal("not_applicable"),
        ...missing,
      }),
      z.strictObject({
        state: z.literal("unknown"),
        applicability: z.enum(["applicable", "unknown"]),
        reason: z.enum(["ambiguous", "insufficient_context", "wrong_subject"]),
        ...missing,
      }),
    ])
    .refine((proposal) => {
      const { value, eventTime } = proposal;
      if (!value) return true;
      if ("date" in value) return value.date === eventTime;
      if ("eventDate" in value) return value.eventDate === eventTime;
      return true;
    });
}
export type ReaderProposal = z.infer<ReturnType<typeof readerSchema>>;

const probability = z.number().min(0).max(1);
const probabilities = z.strictObject({
  supported: probability,
  contradicted: probability,
  unknown: probability,
});

export const verifierSchema = z
  .discriminatedUnion("verdict", [
    z.strictObject({
      verdict: z.literal("supported"),
      reason: z.literal("entailed"),
      passage: passageSchema,
      probabilities,
    }),
    z.strictObject({
      verdict: z.literal("contradicted"),
      reason: z.enum(["negation", "conflicting_value", "conflicting_context"]),
      passage: passageSchema,
      probabilities,
    }),
    z.strictObject({
      verdict: z.literal("unknown"),
      reason: z.enum([
        "wrong_citation",
        "wrong_subject",
        "unclear_date",
        "insufficient_context",
      ]),
      passage: passageSchema.nullable(),
      probabilities,
    }),
  ])
  .refine(
    ({ verdict, probabilities: p }) =>
      Math.abs(p.supported + p.contradicted + p.unknown - 1) < 1e-6 &&
      p[verdict] === Math.max(p.supported, p.contradicted, p.unknown),
  );
export type VerifierProposal = z.infer<typeof verifierSchema>;
