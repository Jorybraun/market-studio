import { z } from "zod";
import { industries } from "../contracts";
import type {
  EffectResult,
  Json,
  OperationContext,
} from "../workflow/contract";
import { defineOperation, toJson } from "./define";
import { need, type OperationDependencies } from "./dependencies";
import { inputPorts, shown } from "./function";
import { legacyMarket } from "./membership";
import { typeSchema } from "./types";
import type { Documents, PortType, SourceDocument } from "./values";

type Request = Record<string, string>;
// `total` is how many matches the source reported, which can be more.
type Found = { documents: SourceDocument[]; total: number | null };
export type Tool = {
  id: string;
  title: string;
  description: string;
  grant: string;
  args: z.ZodType<Request>;
  // Whether a test of the site applies, and to which address.
  site?: (args: Request) => string;
  read(args: Request, signal: AbortSignal): Promise<Found>;
};

const maxText = 40_000;

// Connectors installed on this server. A new one needs code and a grant.
export const installedTools = (dependencies: OperationDependencies): Tool[] => [
  {
    id: "read-page",
    title: "Read a web page",
    description:
      "Read the text of one public https page, following the site's robots rules. No query strings.",
    grant: "source.read",
    args: z.strictObject({ url: z.url({ protocol: /^https$/ }).max(2000) }),
    site: ({ url }) => new URL(url).hostname,
    async read({ url }, signal) {
      const page = await need(dependencies.readPage, "page reader")(
        url,
        signal,
      );
      return {
        documents: [
          {
            source: new URL(page.url).hostname,
            url: page.url,
            observedAt: new Date().toISOString(),
            text: page.text.slice(0, maxText),
          },
        ],
        total: null,
      };
    },
  },
  {
    id: "search-companies-house",
    title: "Search Companies House",
    description:
      "Find up to 20 active UK companies by SIC industry code, and optionally by region. total is how many matched.",
    grant: "companies-house.read",
    args: z.strictObject({
      industry: z
        .string()
        .refine((v) => Object.hasOwn(industries, v), "Unknown SIC code"),
      region: z.string().trim().min(1).max(80).optional(),
    }) as unknown as z.ZodType<Request>,
    async read({ industry, region }, signal) {
      const search = need(
        dependencies.searchRegister,
        "Companies House company search",
      );
      const { rows, total } = await search(
        legacyMarket({
          name: "Tool search",
          question: "Tool search",
          jurisdiction: "GB",
          industries: [industry],
          status: "active",
          region: region ?? null,
          attributes: [],
          exclusions: [],
          evidenceRules: [],
        }),
        industry,
        0,
        20,
        2,
        true,
        () => !signal.aborted,
      );
      const documents = rows.map((row) => ({
        source: "Companies House",
        url: row.source_ref || null,
        observedAt: row.observed_at,
        text: [
          "Name: " + row.company_name,
          "Number: " + row.registration_number,
          "Status: " + row.status,
          "Industry codes: " + row.industry_code,
          "Address: " + row.region,
        ].join("\n"),
      }));
      return { documents, total };
    },
  },
];

export const toolIds = ["read-page", "search-companies-house"] as const;

/** Makes one journaled read. An unreadable source is a result, not a failure. */
export async function readWith(
  context: OperationContext,
  key: string,
  tool: Tool,
  args: Request,
): Promise<Documents> {
  const request = toJson(args) as Request;
  return (await context.effect(
    {
      key,
      grant: tool.grant,
      maxCostMicros: 0,
      input: { tool: tool.id, args: request },
    },
    async (signal): Promise<EffectResult<Json>> => {
      let found: Found = { documents: [], total: null };
      let problem: string | null = null;
      try {
        found = await tool.read(args, signal);
      } catch (error) {
        signal.throwIfAborted();
        problem = (
          error instanceof Error ? error.message : "The read failed"
        ).slice(0, 300);
      }
      return {
        value: toJson({ tool: tool.id, request, ...found, problem }),
        costMicros: 0,
        receipt: { tool: tool.id, documents: found.documents.length, problem },
      };
    },
  )) as unknown as Documents;
}

export const invalidArgs = (error: z.ZodError) => {
  const [{ path, message }] = error.issues;
  return (path.join(".") || "arguments") + ": " + message;
};

const count = ({ documents, total }: Documents) =>
  total !== null && total > documents.length
    ? `${documents.length} of ${total} documents`
    : documents.length + " documents";

// Fills "{lead.website}" from an input. Undefined when that value is unknown.
function fill(template: string, input: Record<string, Json>) {
  let missing = false;
  const text = template.replace(/\{([a-zA-Z0-9.]+)\}/g, (_, path: string) => {
    let at: unknown = input;
    for (const part of path.split("."))
      at =
        at && typeof at === "object" && Object.hasOwn(at, part)
          ? (at as Record<string, unknown>)[part]
          : undefined;
    // A field of a person's own data holds its value and evidence.
    if (at && typeof at === "object" && "value" in at) at = at.value;
    if (typeof at !== "string" && typeof at !== "number") missing = true;
    return String(at);
  });
  return missing ? undefined : text;
}

export function toolOperations(dependencies: OperationDependencies) {
  const tools = installedTools(dependencies);
  const find = dependencies.findData;
  return [
    defineOperation(
      {
        id: "tool",
        title: "Tool",
        description:
          'Use one installed connector and return what it found as documents. "read-page" takes url. "search-companies-house" takes industry (a SIC code) and optionally region. A setting can use an input: {lead.website} takes the website field of the input named lead. If a value is unknown, or the source has nothing or cannot be read, the result leaves by nothing with the reason.',
        config: z.strictObject({
          tool: z.enum(toolIds),
          inputs: inputPorts,
          settings: z
            .array(
              z.strictObject({
                name: z.string().min(1).max(40),
                value: z.string().max(2000),
              }),
            )
            .max(8),
        }),
        defaultConfig: {
          tool: "read-page",
          inputs: [],
          settings: [{ name: "url", value: "https://example.com/" }],
        },
        inputs: (
          config,
        ): Record<string, { type: PortType; required: boolean }> =>
          Object.fromEntries(
            config.inputs.map(({ name, type, required }) => {
              typeSchema(type, find);
              return [name, { type: type as PortType, required }];
            }),
          ),
        outputs: { found: "documents", nothing: "documents" },
        effect: "read",
        grants: [...new Set(tools.map((t) => t.grant))],
        needs: (config) => [tools.find((t) => t.id === config.tool)!.grant],
        policy: {
          authority: "code",
          budget: "One read.",
          retry: { automatic: true, reason: "It only reads." },
          sideEffect: "Reads one public source.",
          trace: "The tool and how many documents it returned.",
          requires: ["readPage", "searchRegister"],
        },
        async run({ context, config, inputs }) {
          const tool = tools.find((t) => t.id === config.tool)!;
          const input = Object.fromEntries(
            config.inputs.flatMap(({ name, type }) =>
              inputs[name] === undefined
                ? []
                : [[name, shown(type, inputs[name])]],
            ),
          );
          const settings = config.settings
            .filter((s) => s.value.trim())
            .map((s) => [s.name, fill(s.value, input)] as const);
          const nothing = (problem: string) => ({
            port: "nothing" as const,
            value: {
              tool: tool.id,
              request: {},
              documents: [],
              total: null,
              problem,
            },
            summary: `${tool.title}: ${problem}`,
          });
          const unknown = settings.find(([, value]) => value === undefined);
          if (unknown) return nothing(`The value for ${unknown[0]} is unknown`);
          const args = tool.args.safeParse(Object.fromEntries(settings));
          if (!args.success) {
            const problem = invalidArgs(args.error);
            // Bad data is an outcome. A bad setting is a mistake to fix.
            const fromInput = (name: unknown) =>
              config.settings.some(
                (s) => s.name === name && s.value.includes("{"),
              );
            if (args.error.issues.every(({ path }) => fromInput(path[0])))
              return nothing(problem.slice(0, 300));
            throw Error(`${tool.title}: ${problem}`);
          }
          const value = await readWith(context, "read", tool, args.data);
          return {
            port: value.documents.length
              ? ("found" as const)
              : ("nothing" as const),
            value,
            summary: `${tool.title}: ${value.problem ?? count(value)}`,
          };
        },
      },
      find,
    ),
  ];
}
