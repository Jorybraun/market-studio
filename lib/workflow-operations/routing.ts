import { z } from "zod";
import { evaluateCompany } from "./company";
import { defineOperation } from "./define";
import { condition, route } from "./rules";
import type { PortType } from "./values";

const uniqueRoutes = (rows: { route: string }[]) =>
  new Set(rows.map((r) => r.route)).size === rows.length;
export const choices = z
  .array(z.strictObject({ route, meaning: z.string().trim().min(1).max(300) }))
  .min(1)
  .max(12)
  .refine(uniqueRoutes, "Duplicate route");
const label = z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/);

const routeCompany = defineOperation({
  id: "route-company",
  title: "Route a company by rules",
  description:
    "Take the first case whose rule holds. Missing evidence takes the unknown route.",
  config: z
    .strictObject({
      name: label,
      cases: z
        .array(z.strictObject({ route, when: condition }))
        .min(1)
        .max(20)
        .refine(uniqueRoutes, "Duplicate route"),
      otherwise: route,
    })
    .refine(
      (c) => c.cases.every((x) => x.route !== c.otherwise),
      "Use a separate route when no case holds",
    ),
  defaultConfig: {
    name: "segment",
    cases: [
      {
        route: "matched",
        when: { field: "company.status", op: "equals", value: "active" },
      },
    ],
    otherwise: "other",
  },
  inputs: { company: { type: "company" } },
  outputs: (config): Record<string, "company"> =>
    Object.fromEntries(
      [...config.cases.map((c) => c.route), config.otherwise, "unknown"].map(
        (name) => [name, "company"],
      ),
    ),
  effect: "pure",
  policy: {
    authority: "code",
    budget: "No calls.",
    retry: {
      automatic: true,
      reason: "The result depends only on its inputs.",
    },
    sideEffect: "None.",
    trace: "The route taken.",
  },
  run({ context, config, inputs: { company } }) {
    let port = config.otherwise;
    for (const { route, when } of config.cases) {
      const result = evaluateCompany(when, company, context.asOf);
      if (result === false) continue;
      // An unanswered case might have been the right one, so stop here.
      port = result ? route : "unknown";
      break;
    }
    return {
      port,
      // Record the route so a foreach result and later rules can use it.
      value: {
        ...company,
        decisions: {
          ...company.decisions,
          [config.name]: {
            choice: port === "unknown" ? null : port,
            reason:
              port === "unknown"
                ? "Not enough evidence for an earlier case"
                : "Rule",
            evidence: [],
            agent: "rules",
          },
        },
      },
      summary: `${company.row.company_name}: ${port}`,
    };
  },
});

const subject = z.enum([
  "market",
  "company-list",
  "cohort",
  "company",
  "comparison",
  "measurement",
  "approved-sources",
]);
const askPerson = defineOperation({
  id: "ask-person",
  title: "Ask a person",
  description:
    "Hold until a person chooses one of your routes. The value passes through unchanged.",
  config: z.strictObject({
    subject,
    question: z.string().trim().min(1).max(500),
    choices,
  }),
  defaultConfig: {
    subject: "cohort",
    question: "Continue with this list?",
    choices: [
      { route: "approved", meaning: "Continue" },
      { route: "rejected", meaning: "Stop here" },
    ],
  },
  inputs: (config): Record<"value", { type: PortType }> => ({
    value: { type: config.subject },
  }),
  outputs: (config): Record<string, PortType> =>
    Object.fromEntries(
      [...config.choices.map((c) => c.route), "unknown"].map((name) => [
        name,
        config.subject,
      ]),
    ),
  effect: "pure",
  choices: (config) => [...config.choices.map((c) => c.route), "unknown"],
  policy: {
    authority: "person",
    budget: "No calls.",
    retry: { automatic: true, reason: "The recorded decision is reused." },
    sideEffect: "None.",
    trace: "The choice. The runtime records who chose it and when.",
  },
  run({ config, inputs: { value }, decision }) {
    if (!decision)
      return {
        reason: config.question,
        choices: [...config.choices.map((c) => c.route), "unknown"],
        payload: { choices: config.choices, value },
      };
    return { port: decision.choice, value, summary: decision.choice };
  },
});

const receiveEvent = defineOperation({
  id: "receive-event",
  title: "Receive an event",
  description:
    "Accept one kind of event that has the fields you need. Everything else is ignored or unknown.",
  config: z.strictObject({
    type: z.string().trim().min(1).max(120),
    source: z.string().trim().min(1).max(120).nullable().default(null),
    requiredFields: z
      .array(z.string().regex(/^[A-Za-z]\w{0,63}$/))
      .max(30)
      .default([]),
    maxAgeDays: z.int().min(1).max(3650).nullable().default(null),
  }),
  defaultConfig: { type: "schedule" },
  inputs: { event: { type: "event" } },
  outputs: { accepted: "event", ignored: "event", unknown: "event" },
  effect: "pure",
  policy: {
    authority: "event",
    budget: "No calls.",
    retry: { automatic: true, reason: "The result depends only on the event." },
    sideEffect: "None.",
    trace: "Event ID, type and route.",
  },
  run({ context, config, inputs: { event } }) {
    const age = Date.parse(context.asOf) - Date.parse(event.occurredAt);
    const missing = config.requiredFields.filter(
      (name) =>
        !Object.hasOwn(event.payload, name) || event.payload[name] === null,
    );
    const relevant =
      event.type === config.type &&
      (!config.source || event.source === config.source) &&
      (!config.maxAgeDays || age <= config.maxAgeDays * 86400000);
    const port = !relevant
      ? ("ignored" as const)
      : missing.length ||
          Date.parse(event.occurredAt) > Date.parse(event.observedAt)
        ? ("unknown" as const)
        : ("accepted" as const);
    return {
      port,
      value: event,
      summary:
        `${event.type} ${event.id}: ${port}` +
        (missing.length && relevant ? " · missing " + missing.join(", ") : ""),
    };
  },
});

export const routingOperations = [receiveEvent, routeCompany, askPerson];
