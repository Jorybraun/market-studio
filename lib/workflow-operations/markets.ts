import type { EffectResult, Json } from "../workflow/contract";
import { z } from "zod";
import { connectors } from "../ingest/plan";
import { readCSV } from "../source";
import { need, type OperationDependencies } from "./dependencies";
import { defineOperation, toJson } from "./define";
import { legacyMarket } from "./membership";
import {
  digest,
  market,
  type CompanyList,
  type Coverage,
  type Listing,
} from "./values";

const free = "Calls are free. The limit is the configured number of requests.";
const pageSize = 100;

export function marketOperations(dependencies: OperationDependencies) {
  const define = defineOperation({
    id: "define-market",
    title: "Define market",
    description:
      "State the industries, geography, company attributes, exclusions and evidence rules of one market.",
    config: market,
    defaultConfig: {
      name: "New market",
      question: "Which companies fit this market?",
      jurisdiction: "GB",
      industries: ["70229"],
    },
    inputs: { trigger: { type: "event", required: false } },
    outputs: { market: "market" },
    effect: "pure",
    policy: {
      authority: "person",
      budget: "No calls.",
      retry: {
        automatic: true,
        reason: "The result depends only on the card.",
      },
      sideEffect: "None.",
      trace: "Industry and rule counts.",
    },
    run: ({ config }) => ({
      port: "market",
      value: config,
      summary: `${config.name}: ${config.industries.length} industries, ${config.attributes.length} attributes, ${config.exclusions.length} exclusions`,
    }),
  });

  const discover = defineOperation({
    id: "discover-companies",
    title: "Find companies by industry",
    description:
      "Using Companies House, find UK companies whose SIC industry and legal status match the market. Stop at the per-industry limit, then return the company list and any incomplete coverage.",
    config: z.strictObject({
      connectorRevision: z.int().positive().default(1),
      maxPerIndustry: z.int().min(1).max(1000).default(200),
    }),
    defaultConfig: {},
    inputs: { market: { type: "market" } },
    outputs: { companies: "company-list", unknown: "company-list" },
    effect: "read",
    grants: ["companies-house.read"],
    policy: {
      authority: "code",
      budget: free,
      retry: {
        automatic: true,
        reason: "Each page is a read-only request with its own key.",
      },
      sideEffect: "Reads the public company register.",
      trace: "Companies returned and industries completed, capped or failed.",
      requires: ["searchRegister", "COMPANIES_HOUSE_KEY"],
    },
    async run({ context, config, inputs }) {
      const search = need(
        dependencies.searchRegister,
        "Companies House company search",
      );
      if (config.connectorRevision !== connectors.registry.revision)
        throw Error("Companies House connector revision changed");
      const scope = legacyMarket(inputs.market);
      const listings: Listing[] = [];
      const coverage: Coverage[] = [];
      for (const industry of inputs.market.industries) {
        let returned = 0;
        let total: number | null = null;
        let issue: string | null = null;
        while (returned < config.maxPerIndustry) {
          const size = Math.min(pageSize, config.maxPerIndustry - returned);
          const start = returned;
          const page = await context.effect(
            {
              key: `register:${industry}:${start}`,
              grant: "companies-house.read",
              maxCostMicros: 0,
              input: toJson({ market: scope, industry, start, size }),
            },
            async (signal): Promise<EffectResult<Json>> => {
              try {
                const { rows, original, total, params, attempt } = await search(
                  scope,
                  industry,
                  start,
                  size,
                  2,
                  true,
                  () => !signal.aborted,
                );
                return {
                  value: toJson({ rows, total }),
                  costMicros: 0,
                  receipt: { params, attempt, hash: digest(original) },
                };
              } catch (error) {
                signal.throwIfAborted();
                // A failed industry is a coverage gap, not a failed plan.
                const issue =
                  error instanceof Error &&
                  /^(Registry unavailable|Companies House disconnected)/.test(
                    error.message,
                  )
                    ? error.message
                    : "Register read failed";
                return {
                  value: { issue },
                  costMicros: 0,
                  receipt: { issue },
                };
              }
            },
          );
          const parsed = z
            .union([
              z.strictObject({ issue: z.string() }),
              z.strictObject({
                rows: z.array(z.record(z.string(), z.string())),
                total: z.int().nonnegative(),
              }),
            ])
            .parse(page);
          if ("issue" in parsed) {
            issue = parsed.issue;
            break;
          }
          if (total !== null && total !== parsed.total)
            issue = "The register total changed while reading";
          total = parsed.total;
          for (const row of parsed.rows)
            listings.push({
              row,
              basis: "register",
              source: "companies-house",
              document: null,
            });
          returned += parsed.rows.length;
          if (returned >= total || !parsed.rows.length) break;
        }
        const capped = total !== null && returned < total;
        coverage.push({
          source: "companies-house",
          query: industry,
          status:
            total === null
              ? "failed"
              : issue || capped
                ? "limited"
                : "complete",
          returned,
          total,
          issue: issue ?? (capped ? "Reached the company limit" : null),
        });
      }
      const done = coverage.filter((c) => c.status === "complete").length;
      return {
        port:
          !listings.length && done < coverage.length ? "unknown" : "companies",
        value: { market: inputs.market, listings, coverage },
        summary: `${listings.length} companies, ${done} of ${coverage.length} industries complete`,
      };
    },
  });

  const imported = defineOperation({
    id: "import-companies",
    title: "Use a supplied company list",
    description:
      "Read a CSV company list. Supplied numbers stay unverified until identity is resolved.",
    config: z.strictObject({
      name: z.string().trim().min(1).max(60),
      csv: z.string().min(1).max(1_000_000),
      numberColumn: z
        .enum(["standard", "company_number", "registration_number"])
        .default("standard"),
    }),
    defaultConfig: {
      name: "Supplied list",
      csv: "company_name,jurisdiction,registration_number,industry_code,status,source_ref,observed_at",
    },
    inputs: { market: { type: "market" } },
    outputs: { companies: "company-list" },
    effect: "pure",
    policy: {
      authority: "code",
      budget: "No calls.",
      retry: {
        automatic: true,
        reason: "The result depends only on the card.",
      },
      sideEffect: "None.",
      trace: "Rows read.",
    },
    run({ config, inputs }) {
      const scope = legacyMarket(inputs.market, config.numberColumn);
      const { rows } = readCSV(config.csv, scope);
      const source = "list:" + config.name;
      return {
        port: "companies",
        value: {
          market: inputs.market,
          listings: rows.map((row) => ({
            row,
            basis: "asserted" as const,
            source,
            document: null,
          })),
          coverage: [
            {
              source,
              query: digest(config.csv),
              status: "complete" as const,
              returned: rows.length,
              total: rows.length,
              issue: null,
            },
          ],
        },
        summary: rows.length + " supplied rows",
      };
    },
  });

  const merge = defineOperation({
    id: "merge-companies",
    title: "Combine company lists",
    description:
      "Join lists from different sources for one market. Every source row is kept.",
    config: z.strictObject({}),
    defaultConfig: {},
    inputs: {
      first: { type: "company-list" },
      second: { type: "company-list", required: false },
      third: { type: "company-list", required: false },
    },
    outputs: { companies: "company-list" },
    effect: "pure",
    policy: {
      authority: "code",
      budget: "No calls.",
      retry: {
        automatic: true,
        reason: "The result depends only on its inputs.",
      },
      sideEffect: "None.",
      trace: "Lists and rows combined.",
    },
    run({ inputs }) {
      const lists = [inputs.first, inputs.second, inputs.third].filter(
        (list): list is CompanyList => !!list,
      );
      if (new Set(lists.map((l) => digest(l.market))).size !== 1)
        throw Error("Combine lists from the same market");
      const listings = lists.flatMap((l) => l.listings);
      return {
        port: "companies",
        value: {
          market: inputs.first.market,
          listings,
          coverage: lists.flatMap((l) => l.coverage),
        },
        summary: `${lists.length} lists, ${listings.length} rows`,
      };
    },
  });
  return [define, discover, imported, merge];
}
