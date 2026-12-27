import { z } from "zod";
import {
  enrich,
  enrichmentPlan,
  type Page,
  type ReadSource,
} from "../enrichment";
import { defineOperation, toJson } from "./define";
import type { OperationDependencies } from "./dependencies";
import { savedReader } from "./evidence";
import { digest, type Company } from "./values";

const text = z.string().trim().min(1).max(128);
const source = z.strictObject({
  schedule: enrichmentPlan.shape.sources.element,
  purpose: z.string().trim().min(1).max(240),
  query: z.string().trim().min(1).max(500),
  termsRef: text,
  retentionDays: z.int().min(1).max(3650),
});

export function enrichmentOperations(dependencies: OperationDependencies) {
  return [
    defineOperation({
      id: "enrich-company",
      title: "Enrich a company",
      description:
        "Collect register, website, web, news, job, filing or public company data with a source and date for each field.",
      config: z.strictObject({ sources: z.array(source).min(1).max(16) }),
      defaultConfig: {
        sources: [
          {
            schedule: {
              sourceId: "website1",
              kind: "website",
              family: "website",
              sourceRevision: 1,
              connectorRevision: 1,
              maxPages: 5,
              pageSize: 20,
              attempts: 1,
              timeoutMs: 15000,
            },
            purpose: "Company research",
            query: "Saved public pages",
            termsRef: "operator-approved",
            retentionDays: 90,
          },
        ],
      },
      inputs: { company: { type: "company" } },
      outputs: { enriched: "company", unknown: "company" },
      effect: "read",
      grants: ["source.read"],
      policy: {
        authority: "code",
        budget:
          "At most sources × pages × attempts reads. Paid reads are not permitted.",
        retry: {
          automatic: false,
          reason:
            "Configured attempts run inside the step. A later retry needs a new run.",
        },
        sideEffect: "Reads approved public sources or saved evidence.",
        trace: "Fields found and sources complete, limited or unavailable.",
        requires: ["ingest or enrichmentReaders"],
      },
      async run({ context, config, inputs: { company } }) {
        // Collection can finish after the run starts. Move time forward only to
        // what the pages report, so a replay gives the same result.
        let clock = Date.parse(context.asOf);
        const base = clock;
        let failure: unknown;
        const connect = (id: string): ReadSource | undefined => {
          const read =
            dependencies.enrichmentReaders?.get(id) ??
            (dependencies.ingest &&
              savedReader(dependencies.ingest, company.documents));
          if (!read) return undefined;
          return async (request) => {
            const { signal: deadline, ...input } = request;
            try {
              const page = (await context.effect(
                {
                  key: "read:" + request.requestKey + ":" + request.attempt,
                  grant: "source.read",
                  maxCostMicros: 0,
                  input: toJson(input),
                },
                async (signal) => {
                  const page = await read({
                    ...request,
                    signal: AbortSignal.any([signal, deadline]),
                  });
                  return {
                    value: toJson(page),
                    costMicros: page.costMicros,
                    receipt: {
                      sourceRun: page.sourceRun,
                      status: page.status,
                      requests: page.requests,
                    },
                  };
                },
              )) as unknown as Page;
              for (const { document } of page.items) {
                const observed = Date.parse(document.observed);
                if (observed > clock) clock = observed;
              }
              return page;
            } catch (error) {
              // enrich() records a failed read. A stopped or held call must
              // instead reach the runtime.
              failure ??= error;
              throw error;
            }
          };
        };
        const ids = new Set(config.sources.map((s) => s.schedule.sourceId));
        const readers = new Map<string, ReadSource>();
        for (const id of ids) {
          const read = connect(id);
          if (read) readers.set(id, read);
        }
        const [namespace, number] = company.accountId.split(":");
        const branches = await enrich(
          {
            runId: digest([context.runId, context.path]),
            cohort: {
              id: company.accountId,
              frozen: true,
              cutoff: new Date(base).toISOString(),
              members: [{ accountId: company.accountId, namespace, number }],
            },
            sources: config.sources.map((s) => s.schedule),
          },
          {
            now: () => clock,
            readers,
            checkpoint: async () => {},
            authorize(scope) {
              const row = config.sources.find(
                (s) => digest(s.schedule) === digest(scope.source),
              );
              if (!row) return null;
              const { purpose, query, termsRef, retentionDays } = row;
              return {
                scope,
                grantId: "source.read",
                budgetRef: context.runId.slice(0, 128),
                approved: true,
                access: "public",
                purpose,
                query,
                termsRef,
                retentionDays,
                // The runtime checks the real grant on every read.
                expiresAt: new Date(base + 3650 * 86400000).toISOString(),
              };
            },
          },
        );
        if (failure) throw failure;
        const found: Company["observations"] = branches.flatMap((branch) =>
          branch.observations.map((o) => ({
            id: digest([o.sourceId, o.field, o.documentId, o.value]),
            family: o.field,
            source: o.sourceId,
            value: toJson(o.value) as Record<string, z.core.util.JSONType>,
            documentId: o.documentId,
            url: o.url,
            eventAt: o.eventAt,
            observed: o.observed,
            receiptId: o.receiptId,
          })),
        );
        const sources = branches.map(({ scope, coverage, state }) => ({
          source: scope.source.sourceId,
          family: scope.source.family,
          coverage,
          state,
        }));
        // Reading a source again replaces its earlier fields.
        const key = (row: { source: string; family: string }) =>
          row.source + "\n" + row.family;
        const read = new Set(sources.map(key));
        const value: Company = {
          ...company,
          observations: [
            ...company.observations.filter((o) => !read.has(key(o))),
            ...found,
          ],
          sources: [
            ...company.sources.filter((s) => !read.has(key(s))),
            ...sources,
          ],
        };
        const complete = sources.filter((s) => s.coverage === "complete");
        return {
          port: found.length || complete.length ? "enriched" : "unknown",
          value,
          summary: `${company.row.company_name}: ${found.length} fields, ${complete.length} of ${sources.length} sources complete`,
        };
      },
    }),
  ];
}
