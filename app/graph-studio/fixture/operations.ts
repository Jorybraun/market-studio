import { z } from "zod";
import {
  operationKey,
  type EffectClass,
  type Json,
  type Operation,
  type OperationResult,
  type Port,
} from "../../../lib/workflow/contract";
import type { CatalogEntry } from "../../components/graph-studio/model";

// Every company, connector and result here is fictional. Nothing leaves this process.
const company = z.object({
  name: z.string(),
  industry: z.string(),
  country: z.string(),
  employees: z.number(),
  sites: z.number(),
  growth: z.number(),
  source: z.string(),
  facts: z.number().default(0),
  score: z.number().optional(),
});
type Company = z.infer<typeof company>;
const list = z.object({ companies: z.array(company) });

const row = (
  name: string,
  industry: string,
  country: string,
  employees: number,
  sites: number,
  growth: number,
): Omit<Company, "source"> => ({
  name,
  industry,
  country,
  employees,
  sites,
  growth,
  facts: 0,
});
const registry = [
  row("Alder Works", "industrial services", "UK", 140, 6, 18),
  row("Brindle Maintenance", "industrial services", "UK", 28, 1, 4),
  row("Corvane Plant Care", "industrial services", "UK", 310, 11, 9),
  row("Dunmere Foods", "food manufacturing", "UK", 220, 3, 12),
  row("Eskholm Logistics", "logistics", "UK", 95, 5, 22),
  row("Fellgate Technical", "industrial services", "Ireland", 180, 7, 15),
  row("Garrow Site Services", "industrial services", "UK", 75, 4, 31),
];
const signals = [
  registry[0],
  registry[6],
  row("Harrowby Engineering", "industrial services", "UK", 160, 8, 27),
  row("Ivenholt Freight", "logistics", "Ireland", 130, 9, 11),
];

const words = (text: string) =>
  text
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
const names = (rows: Company[]) => rows.map((c) => c.name).join(", ");
const input = (type: string, required = true): Port => ({ type, required });
const emit = (port: string, value: unknown, summary: string) =>
  ({ type: "emit", port, value: value as Json, summary }) as const;

type Ports = Record<string, Port>;
type Spec<C extends z.ZodType> = Omit<
  Operation,
  | "revision"
  | "run"
  | "config"
  | "defaultConfig"
  | "ports"
  | "grants"
  | "effect"
> & {
  inputs: Ports | ((config: z.infer<C>) => Ports);
  outputs: Ports | ((config: z.infer<C>) => Ports);
  effect?: EffectClass;
  grants?: string[];
  config: C;
  run: (
    config: z.infer<C>,
    inputs: Record<string, Json>,
    call: { decision?: { choice: string; note: string }; attempt: number },
  ) => OperationResult;
};
const attempts = new WeakMap<AbortSignal, Map<string, number>>();
function operation<C extends z.ZodType>(spec: Spec<C>): Operation {
  const { inputs, outputs, ...rest } = spec;
  return {
    effect: "pure",
    grants: [],
    ...rest,
    revision: 1,
    defaultConfig: z.record(z.string(), z.json()).parse(spec.config.parse({})),
    ports(value) {
      const config = spec.config.parse(value);
      return {
        inputs: typeof inputs === "function" ? inputs(config) : inputs,
        outputs: typeof outputs === "function" ? outputs(config) : outputs,
      };
    },
    async run(context, { config, inputs, decision }) {
      const seen = attempts.get(context.signal) ?? new Map<string, number>();
      attempts.set(context.signal, seen);
      const at = context.path.join("/");
      const attempt = (seen.get(at) ?? 0) + 1;
      seen.set(at, attempt);
      return spec.run(spec.config.parse(config), inputs, { decision, attempt });
    },
  };
}

const none = z.strictObject({});
const marketConfig = z.strictObject({
  industries: z
    .string()
    .min(1, "Name at least one industry.")
    .max(300)
    .default("industrial services")
    .meta({ title: "Industries" }),
  countries: z.string().max(200).default("UK").meta({ title: "Geography" }),
  attributes: z
    .string()
    .max(400)
    .default("Runs work across several sites")
    .meta({ title: "Company attributes" }),
  exclusions: z.string().max(300).default("").meta({ title: "Exclude names" }),
  evidenceRule: z
    .string()
    .max(400)
    .default("Two dated public sources per company")
    .meta({ title: "Evidence rule" }),
});
const inMarket = (market: Json, rows: typeof registry, source: string) => {
  const m = marketConfig.parse(market);
  return rows
    .filter(
      (c) =>
        words(m.industries).includes(c.industry) &&
        (!words(m.countries).length ||
          words(m.countries).includes(c.country.toLowerCase())) &&
        !words(m.exclusions).includes(c.name.toLowerCase()),
    )
    .map((c) => ({ ...c, source }));
};
const tests = z
  .enum(["at least", "below", "is", "is not", "contains"])
  .default("at least")
  .meta({ title: "Test" });
const rule = z.strictObject({
  field: z
    .enum(["employees", "sites", "growth", "industry", "country", "name"])
    .default("employees")
    .meta({ title: "Field" }),
  test: tests,
  value: z.string().max(120).default("50").meta({ title: "Value" }),
});
function passes(actual: unknown, test: z.infer<typeof tests>, value: string) {
  if (actual === undefined) return false;
  const a = String(actual).toLowerCase();
  const b = value.trim().toLowerCase();
  switch (test) {
    case "at least":
      return Number(a) >= Number(b);
    case "below":
      return Number(a) < Number(b);
    case "is":
      return a === b;
    case "is not":
      return a !== b;
    case "contains":
      return a.includes(b);
  }
}
const dataType = z
  .enum([
    "market",
    "company-list",
    "company",
    "enriched-list",
    "scored-list",
    "cohort",
    "packet",
  ])
  .meta({ title: "Works on" });
const portName = z
  .string()
  .regex(/^[a-z][a-zA-Z0-9]{0,39}$/, "must be one word, starting lowercase");
const routes = (names: string[], type: string) =>
  Object.fromEntries(names.map((n) => [n, input(type)]));
const distinct = (xs: string[]) => new Set(xs).size === xs.length;

const all: Operation[] = [
  operation({
    id: "define-market",
    title: "Define market",
    description: "Turns a request into a market rule.",
    config: marketConfig,
    inputs: { request: input("campaign-request") },
    outputs: { market: input("market") },
    run: (config) =>
      emit("market", config, `${config.industries} in ${config.countries}`),
  }),
  operation({
    id: "search-registry",
    title: "Search company registry",
    description: "Finds registered companies inside the market.",
    config: z.strictObject({
      limit: z
        .int()
        .min(1)
        .max(100)
        .default(25)
        .meta({ title: "Most results" }),
    }),
    inputs: { market: input("market") },
    outputs: { companies: input("company-list") },
    effect: "read",
    grants: ["company-registry"],
    run: ({ limit }, { market }) => {
      const companies = inMarket(market, registry, "Registry").slice(0, limit);
      return emit(
        "companies",
        { companies },
        `${companies.length} found: ${names(companies)}`,
      );
    },
  }),
  operation({
    id: "find-by-signal",
    title: "Find companies by signal",
    description: "Finds companies with a recent public change.",
    config: z.strictObject({
      signal: z
        .enum([
          "New site",
          "Technology change",
          "Planning approval",
          "Leadership change",
        ])
        .default("New site")
        .meta({ title: "Signal" }),
      days: z.int().min(1).max(365).default(90).meta({ title: "Within days" }),
    }),
    inputs: { market: input("market") },
    outputs: { companies: input("company-list") },
    effect: "read",
    grants: ["public-web"],
    run: ({ signal, days }, { market }) => {
      const companies = inMarket(market, signals, signal);
      return emit(
        "companies",
        { companies },
        `${companies.length} with ${signal.toLowerCase()} in ${days} days: ${names(companies)}`,
      );
    },
  }),
  operation({
    id: "import-list",
    title: "Import a company list",
    description: "Reads a list the team supplied.",
    config: z.strictObject({
      list: z.string().min(1).max(120).default("Spring event attendees").meta({
        title: "List",
      }),
    }),
    inputs: { market: input("market") },
    outputs: { companies: input("company-list") },
    effect: "read",
    grants: ["supplied-lists"],
    run: ({ list: from }, { market }) => {
      const companies = inMarket(market, registry.slice(0, 4), from);
      return emit(
        "companies",
        { companies },
        `${companies.length} from ${from}`,
      );
    },
  }),
  operation({
    id: "read-trade-news",
    title: "Read trade news",
    description: "Finds companies named in trade news.",
    config: none,
    inputs: { market: input("market") },
    outputs: { companies: input("company-list") },
    effect: "read",
    grants: ["public-web"],
    run: (_, { market }, { attempt }) => {
      if (attempt === 1) throw new Error("The news source timed out.");
      const companies = inMarket(market, signals, "Trade news");
      return emit("companies", { companies }, `${companies.length} named`);
    },
  }),
  operation({
    id: "merge-companies",
    title: "Merge and deduplicate",
    description: "Joins two lists by exact company name.",
    config: none,
    inputs: {
      first: input("company-list"),
      second: input("company-list", false),
    },
    outputs: { companies: input("company-list") },
    run: (_, inputs) => {
      const rows = [inputs.first, inputs.second]
        .filter((x) => x !== undefined)
        .flatMap((x) => list.parse(x).companies);
      const companies = [...new Map(rows.map((c) => [c.name, c])).values()];
      return emit(
        "companies",
        { companies },
        `${companies.length} companies, ${rows.length - companies.length} duplicates removed`,
      );
    },
  }),
  operation({
    id: "match-identity",
    title: "Match registered identity",
    description: "Matches exactly and never guesses.",
    config: none,
    inputs: { companies: input("company-list") },
    outputs: { companies: input("company-list") },
    run: (_, { companies }) =>
      emit(
        "companies",
        companies,
        `${list.parse(companies).companies.length} exact matches`,
      ),
  }),
  operation({
    id: "remove-customers",
    title: "Remove existing customers",
    description: "Drops companies already in customer records.",
    config: none,
    inputs: { companies: input("company-list") },
    outputs: { companies: input("company-list") },
    effect: "read",
    grants: ["customer-records"],
    run: (_, { companies }) => {
      const rows = list.parse(companies).companies.slice(1);
      return emit("companies", { companies: rows }, "1 customer removed");
    },
  }),
  operation({
    id: "filter-companies",
    title: "Keep matching companies",
    description: "Applies your rules to every company.",
    config: z.strictObject({
      match: z.enum(["all", "any"]).default("all").meta({ title: "Match" }),
      rules: z
        .array(rule)
        .min(1, "Add at least one rule.")
        .max(12)
        .default([{ field: "employees", test: "at least", value: "50" }])
        .meta({ title: "Rules" }),
    }),
    inputs: { companies: input("company-list") },
    outputs: { matched: input("company-list"), empty: input("company-list") },
    run: ({ match, rules }, { companies }) => {
      const rows = list.parse(companies).companies;
      const kept = rows.filter((c) =>
        match === "all"
          ? rules.every((r) => passes(c[r.field], r.test, r.value))
          : rules.some((r) => passes(c[r.field], r.test, r.value)),
      );
      const left = rows.filter((c) => !kept.includes(c));
      return emit(
        kept.length ? "matched" : "empty",
        { companies: kept },
        `${kept.length} kept. Left out: ${names(left) || "none"}`,
      );
    },
  }),
  operation({
    id: "split-companies",
    title: "Split into companies",
    description: "Turns a list into one item per company.",
    config: none,
    inputs: { companies: input("company-list") },
    outputs: { items: input("Item<company>[]") },
    run: (_, { companies }) => {
      const rows = list.parse(companies).companies;
      return emit(
        "items",
        rows.map((c) => ({
          key: c.name.toLowerCase().replaceAll(" ", "-"),
          value: c,
        })),
        `${rows.length} companies`,
      );
    },
  }),
  operation({
    id: "collect-companies",
    title: "Collect results",
    description: "Joins finished companies and names the failures.",
    config: none,
    inputs: { results: input("ItemResult<company>[]") },
    outputs: { companies: input("enriched-list") },
    run: (_, { results }) => {
      const rows = z
        .array(
          z.object({
            key: z.string(),
            status: z.string(),
            value: company.optional(),
          }),
        )
        .parse(results);
      const companies = rows.flatMap((r) => (r.value ? [r.value] : []));
      const missing = rows.filter((r) => !r.value).map((r) => r.key);
      return emit(
        "companies",
        { companies },
        `${companies.length} collected. Missing: ${missing.join(", ") || "none"}`,
      );
    },
  }),
  operation({
    id: "enrich-company",
    title: "Enrich company",
    description: "Adds the data types you choose.",
    config: z.strictObject({
      dataTypes: z
        .array(z.string().min(1).max(60))
        .min(1)
        .max(20)
        .default(["Locations", "Technology", "Growth", "Leadership"])
        .meta({ title: "Data types" }),
    }),
    inputs: { company: input("company") },
    outputs: { company: input("company") },
    effect: "read",
    grants: ["public-web"],
    run: ({ dataTypes }, inputs) => {
      const c = company.parse(inputs.company);
      if (c.name === "Harrowby Engineering")
        throw new Error("The company website did not respond.");
      return emit(
        "company",
        { ...c, facts: 1 },
        `${dataTypes.length} data types for ${c.name}`,
      );
    },
  }),
  operation({
    id: "jev-read-evidence",
    title: "Jev reads evidence",
    description: "A bounded agent. It proposes facts and cites each one.",
    config: z.strictObject({
      instructions: z
        .string()
        .min(1)
        .max(2000)
        .default("Find one dated fact for a missing field. Cite the passage.")
        .meta({ title: "Instructions" }),
      maxCalls: z.int().min(1).max(100).default(5).meta({
        title: "Most model calls",
      }),
      stopWhen: z
        .string()
        .max(300)
        .default("No dated source supports the claim")
        .meta({ title: "Leave unknown when" }),
    }),
    inputs: { company: input("company") },
    outputs: { company: input("company") },
    effect: "model",
    grants: ["model-calls"],
    run: (_, inputs) => {
      const c = company.parse(inputs.company);
      return emit(
        "company",
        { ...c, facts: c.facts + 1 },
        `Fact ${c.facts + 1} added from a fixture. No model called.`,
      );
    },
  }),
  operation({
    id: "choose-route",
    title: "Choose a route",
    description: "Takes the first route whose rule matches.",
    config: z
      .strictObject({
        dataType: dataType.default("company"),
        routes: z
          .array(
            z.strictObject({
              name: portName.default("match").meta({ title: "Route" }),
              field: z.string().min(1).max(60).default("employees").meta({
                title: "Field",
              }),
              test: tests,
              value: z.string().max(120).default("50").meta({ title: "Value" }),
            }),
          )
          .min(1)
          .max(12)
          .default([
            {
              name: "match",
              field: "employees",
              test: "at least",
              value: "50",
            },
          ])
          .meta({ title: "Routes" }),
        otherwise: portName.default("otherwise").meta({ title: "Otherwise" }),
      })
      .refine(
        (c) => distinct([...c.routes.map((r) => r.name), c.otherwise]),
        "Each route needs its own name.",
      ),
    inputs: (c) => ({ value: input(c.dataType) }),
    outputs: (c) =>
      routes([...c.routes.map((r) => r.name), c.otherwise], c.dataType),
    run: (config, { value }) => {
      const fields = z.record(z.string(), z.json()).parse(value);
      const read = (field: string) =>
        field === "count" && Array.isArray(fields.companies)
          ? fields.companies.length
          : fields[field];
      const hit = config.routes.find((r) =>
        passes(read(r.field), r.test, r.value),
      );
      return emit(
        hit?.name ?? config.otherwise,
        value,
        hit
          ? `${hit.field} ${String(read(hit.field))} is ${hit.test.replace(/^is ?/, "")} ${hit.value}`.replace(
              "  ",
              " ",
            )
          : "No rule matched",
      );
    },
  }),
  operation({
    id: "score-companies",
    title: "Score companies",
    description: "Weighted z-scores across this list.",
    config: z.strictObject({
      growth: z.number().min(-10).max(10).default(1).meta({
        title: "Growth weight",
      }),
      sites: z.number().min(-10).max(10).default(1).meta({
        title: "Sites weight",
      }),
      employees: z.number().min(-10).max(10).default(0).meta({
        title: "Employees weight",
      }),
    }),
    inputs: { companies: input("enriched-list") },
    outputs: { ranked: input("scored-list") },
    run: (weights, { companies }) => {
      const rows = list.parse(companies).companies;
      const z = (key: keyof typeof weights) => {
        const xs = rows.map((c) => c[key]);
        const mean = xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
        const sd = Math.sqrt(
          xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length || 1),
        );
        return (c: Company) => (sd ? (c[key] - mean) / sd : 0) * weights[key];
      };
      const parts = [z("growth"), z("sites"), z("employees")];
      const ranked = rows
        .map((c) => ({ ...c, score: parts.reduce((sum, f) => sum + f(c), 0) }))
        .sort((a, b) => b.score - a.score);
      return emit(
        "ranked",
        { companies: ranked },
        ranked.map((c) => `${c.name} ${c.score.toFixed(2)}`).join(", "),
      );
    },
  }),
  operation({
    id: "freeze-cohort",
    title: "Freeze cohort",
    description: "Fixes the list and sets a random holdout aside.",
    config: z.strictObject({
      size: z.int().min(1).max(500).default(10).meta({ title: "Companies" }),
      holdout: z.int().min(0).max(50).default(25).meta({ title: "Holdout %" }),
      seed: z.int().min(0).max(9999).default(7).meta({ title: "Random seed" }),
    }),
    inputs: { ranked: input("scored-list") },
    outputs: { cohort: input("cohort") },
    run: ({ size, holdout, seed }, { ranked }) => {
      const rows = list.parse(ranked).companies.slice(0, size);
      let state = seed;
      const order = rows
        .map((c) => {
          state = (state * 1103515245 + 12345) % 2147483648;
          return { c, at: state };
        })
        .sort((a, b) => a.at - b.at)
        .map((x) => x.c.name);
      const held = order.slice(0, Math.round((rows.length * holdout) / 100));
      return emit(
        "cohort",
        { companies: rows, holdout: held },
        `${rows.length} frozen, ${held.length} held out: ${held.join(", ") || "none"}`,
      );
    },
  }),
  operation({
    id: "ask-person",
    title: "Ask a person",
    description: "Holds the run until a person chooses.",
    config: z.strictObject({
      dataType: dataType.default("cohort"),
      question: z
        .string()
        .min(1)
        .max(400)
        .default("Is this ready for the next step?")
        .meta({ title: "Question" }),
      owner: z.string().min(1).max(80).default("Operator").meta({
        title: "Owner",
      }),
      choices: z
        .array(portName)
        .min(1)
        .max(6)
        .refine(distinct, "Each choice needs its own name.")
        .default(["approve", "decline"])
        .meta({ title: "Choices" }),
    }),
    inputs: (c) => ({ value: input(c.dataType) }),
    outputs: (c) => routes(c.choices, c.dataType),
    run: (config, { value }, { decision }) =>
      decision
        ? emit(
            decision.choice,
            value,
            `${config.owner} chose ${decision.choice}${decision.note ? ": " + decision.note : ""}`,
          )
        : {
            type: "wait",
            reason: config.question,
            choices: config.choices,
            payload: value,
          },
  }),
  operation({
    id: "write-hypothesis",
    title: "Write workflow hypothesis",
    description: "A bounded agent. It joins facts with contrary evidence.",
    config: z.strictObject({
      instructions: z
        .string()
        .min(1)
        .max(2000)
        .default(
          "State the possible problem, the contrary evidence and what is unknown.",
        )
        .meta({ title: "Instructions" }),
    }),
    inputs: { cohort: input("cohort") },
    outputs: { packet: input("packet") },
    effect: "model",
    grants: ["model-calls"],
    run: (_, { cohort }) =>
      emit("packet", cohort, "Fixture packet written. No model called."),
  }),
  operation({
    id: "verify-claims",
    title: "Verify claims",
    description: "Checks each claim against its cited passage.",
    config: none,
    inputs: { packet: input("packet") },
    outputs: { packet: input("packet") },
    run: (_, { packet }) =>
      emit("packet", packet, "Every fixture citation matched"),
  }),
  operation({
    id: "wait-for-event",
    title: "Wait for an event",
    description: "Holds until something happens or time runs out.",
    config: z.strictObject({
      dataType: dataType.default("packet"),
      event: z.string().min(1).max(120).default("Outcome recorded").meta({
        title: "Event",
      }),
      days: z.int().min(1).max(365).default(14).meta({ title: "Days" }),
    }),
    inputs: (c) => ({ value: input(c.dataType) }),
    outputs: (c) => routes(["received", "expired"], c.dataType),
    run: ({ event, days }, { value }, { decision }) =>
      decision
        ? emit(
            decision.choice,
            value,
            decision.choice === "received" ? event : `${days} days passed`,
          )
        : {
            type: "wait",
            reason: `Waiting for ${event}, up to ${days} days`,
            choices: ["received", "expired"],
            payload: value,
          },
  }),
];

export const operations = new Map(
  all.map((o) => [operationKey(o.id, o.revision), o]),
);
export const catalog: CatalogEntry[] = all.map((o) => ({
  id: o.id,
  revision: o.revision,
  title: o.title,
  description: o.description,
  config: z.toJSONSchema(o.config, { io: "input" }),
  defaultConfig: o.defaultConfig,
  effect: o.effect,
  grants: o.grants,
}));

export const grants = [
  { id: "company-registry", title: "Company registry", ready: true },
  { id: "public-web", title: "Public web", ready: true },
  { id: "supplied-lists", title: "Supplied lists", ready: true },
  { id: "model-calls", title: "Model calls", ready: true },
  { id: "customer-records", title: "Customer records", ready: false },
];

const sample = { companies: signals.map((c) => ({ ...c, source: "Sample" })) };
export const samples: Record<string, Json> = {
  "campaign-request": { name: "Autumn campaign" },
  market: marketConfig.parse({}),
  company: sample.companies[0],
  "company-list": sample,
  "enriched-list": sample,
  "scored-list": sample,
  cohort: sample,
  packet: sample,
};
