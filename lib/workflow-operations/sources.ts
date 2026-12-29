import { z } from "zod";
import {
  bindReviewedPlan,
  plannerSnapshot,
  proposeSources,
  type PlannerModel,
  type PlannerResult,
  type PlannerSnapshot,
} from "../agents/source-planner";
import { modelResponse } from "../agents/source-planner/contracts";
import { plan as planSchema, type Plan, type Source } from "../ingest/plan";
import { ApprovalConflict } from "../ingest/approval";
import {
  sourceDocuments,
  collectionSnapshot,
  collectionInput,
  collectionCoverage,
} from "./source-documents";
import { defineOperation, toJson } from "./define";
import { need, type OperationDependencies } from "./dependencies";
import { digest, type Listing, type Market, type PortValue } from "./values";

const collectionResult = z.union([
  z.strictObject({ run: z.int(), version: z.int(), status: z.string() }),
  z.strictObject({ refused: z.literal(true) }),
]);
function collectionReceipt(value: z.infer<typeof collectionResult>) {
  return { value, costMicros: 0, receipt: value };
}

const phrases = {
  clues: planSchema.shape.brief.shape.clues,
  against: planSchema.shape.brief.shape.against,
};
const name = (value: unknown) => "graph-" + digest(value).slice(0, 24);

function buildPlan(
  market: Market,
  brief: { clues: string[]; against: string[] },
  sources: Source[],
): Plan {
  const body = {
    brief: {
      question: market.question,
      geography: market.jurisdiction,
      ...brief,
    },
    sources,
    limits: { attempts: 2, paidCalls: 0 as const },
  };
  return planSchema.parse({
    schemaVersion: 1,
    kind: "ingestion",
    revision: 1,
    // The name is the content hash, so a retry finds the same saved version.
    name: name(body),
    ...body,
  });
}

// Shrink a source to the reviewed request limit instead of trusting it later.
function limitSource(source: Source, queries: string[], limit: number): Source {
  let limited: Source;
  switch (source.kind) {
    case "search":
      limited = {
        ...source,
        agent: undefined,
        queries,
        read: Math.min(
          source.read,
          Math.max(0, Math.floor(limit / 2) - queries.length),
        ),
      };
      break;
    case "website":
      limited = {
        ...source,
        pages: Math.min(source.pages, Math.floor((limit - 10) / 3)),
      };
      break;
    case "registry":
      limited = {
        ...source,
        records: Math.min(
          source.records,
          Math.floor(limit / (source.sic.length * 2)) * 100,
        ),
      };
      break;
    case "monid":
      throw Error("Paid sources are not enabled: " + source.id);
  }
  const valid = planSchema.shape.sources.element.safeParse(limited);
  if (!valid.success)
    throw Error("The reviewed request limit is too low for " + source.id);
  return valid.data;
}

export function sourceOperations(dependencies: OperationDependencies) {
  const define = defineOperation({
    id: "define-sources",
    title: "Choose signal sources",
    description:
      "Name the web searches, sites and registers to read, with phrases that support or oppose a fit.",
    config: z.strictObject({ ...phrases, sources: planSchema.shape.sources }),
    defaultConfig: {
      clues: ["acquisition search"],
      against: [],
      sources: [
        {
          id: "website1",
          kind: "website",
          seeds: ["https://example.com/"],
          path: "/",
          pages: 5,
          depth: 1,
        },
      ],
    },
    inputs: { market: { type: "market" } },
    outputs: { sources: "approved-sources" },
    effect: "pure",
    policy: {
      authority: "person",
      budget: "No calls.",
      retry: {
        automatic: true,
        reason: "The result depends only on the card.",
      },
      sideEffect: "None.",
      trace: "Source count.",
    },
    run({ config, inputs: { market } }) {
      const { sources, ...brief } = config;
      return {
        port: "sources",
        value: {
          market,
          plan: buildPlan(market, brief, sources),
          proposalHash: null,
        },
        summary: sources.length + " sources",
      };
    },
  });

  const propose = defineOperation({
    id: "plan-sources",
    title: "Propose sources with an agent",
    description:
      "The source planner proposes searches and sources from your catalog. It cannot read, grant or spend.",
    config: z.strictObject({
      ...phrases,
      catalog: plannerSnapshot.shape.catalog,
      budget: plannerSnapshot.shape.budget,
      agentVersion: plannerSnapshot.shape.agentVersion.nullable(),
    }),
    defaultConfig: {
      clues: ["acquisition search"],
      against: [],
      catalog: [],
      budget: { maxRequests: 20, maxUsdCents: 0 },
      agentVersion: null,
    },
    inputs: { market: { type: "market" } },
    outputs: { proposed: "source-plan", unknown: "source-plan" },
    effect: "model",
    grants: ["model.call"],
    policy: {
      authority: "agent",
      budget: "One call within the pinned version's cost limit.",
      retry: {
        automatic: false,
        reason: "A lost reply may have been charged. A person must resolve it.",
      },
      sideEffect: "Sends the market and source catalog to the pinned model.",
      trace: "Sources proposed and refused.",
      requires: ["plannerModel"],
    },
    async run({ context, config, inputs: { market } }) {
      const model = need(dependencies.plannerModel, "source planner model");
      const { agentVersion, catalog, budget, clues, against } = config;
      if (!agentVersion) throw Error("Pin a source planner version");
      const snapshot: PlannerSnapshot = {
        marketId: "market-" + digest(market),
        marketRevision: 1,
        ingestVersion: 1,
        expectedRevision: 1,
        brief: {
          question: market.question,
          geography: market.jurisdiction,
          clues,
          against,
        },
        cutoffAt: context.asOf,
        catalog,
        coverage: [],
        budget,
        agentVersion,
      };
      const journaled: PlannerModel = async (request) =>
        modelResponse.parse(
          await context.effect(
            {
              key: "plan",
              grant: "model.call",
              maxCostMicros: agentVersion.maxCostUsdCents * 10_000,
              input: toJson({
                agentVersion,
                contextHash: digest(request.context),
              }),
            },
            async (signal) => {
              const response = await model({
                ...request,
                signal: AbortSignal.any([signal, request.signal]),
              });
              return {
                value: toJson(response),
                costMicros: response.costUsdCents * 10_000,
                receipt: { id: response.receiptId, model: response.model },
              };
            },
          ),
        );
      const proposal = await proposeSources(snapshot, journaled);
      return {
        port: proposal.items.length ? "proposed" : "unknown",
        value: {
          market,
          snapshot: toJson(snapshot) as Record<string, z.core.util.JSONType>,
          proposal: toJson(proposal) as Record<string, z.core.util.JSONType>,
        },
        summary: `${proposal.items.length} sources proposed, ${proposal.refusals.length} refused`,
      };
    },
  });

  const approve = defineOperation({
    id: "approve-sources",
    title: "Approve proposed sources",
    description:
      "Hold for a person to approve the exact searches and request limits.",
    config: z.strictObject({}),
    defaultConfig: {},
    inputs: { proposal: { type: "source-plan" } },
    outputs: { approved: "approved-sources", rejected: "source-plan" },
    effect: "pure",
    choices: () => ["approved", "rejected"],
    policy: {
      authority: "person",
      budget: "No calls.",
      retry: { automatic: true, reason: "The recorded decision is reused." },
      sideEffect: "None. Reading still needs a source grant.",
      trace: "The choice and proposal hash.",
    },
    run({ context, inputs: { proposal: input }, decision }) {
      const snapshot = plannerSnapshot.parse(input.snapshot);
      const proposal = input.proposal as unknown as PlannerResult;
      if (!decision)
        return {
          reason: "Approve these sources and request limits?",
          choices: ["approved", "rejected"],
          payload: { items: proposal.items, refusals: proposal.refusals },
        };
      if (decision.choice === "rejected")
        return { port: "rejected", value: input, summary: "Sources rejected" };
      const bound = bindReviewedPlan(snapshot, proposal, {
        reviewerId: "workflow-decision",
        reviewedAt: context.asOf,
        decision: "approve",
        expectedRevision: snapshot.expectedRevision,
        proposalHash: proposal.proposalHash,
      });
      const sources = bound.proposal.items.map((item) => {
        const { source } = snapshot.catalog.find(
          (c) => c.source.id === item.sourceId,
        )!;
        return limitSource(
          source,
          item.queries.map((q) => q.text),
          item.stopAfterRequests,
        );
      });
      const { clues, against } = snapshot.brief;
      return {
        port: "approved",
        value: {
          market: input.market,
          plan: buildPlan(input.market, { clues, against }, sources),
          proposalHash: proposal.proposalHash,
        },
        summary: sources.length + " sources approved",
      };
    },
  });

  const collect = defineOperation({
    id: "collect-sources",
    title: "Collect from sources",
    description:
      "Read the approved sources and save the original pages, hashes and coverage.",
    config: z.strictObject({}),
    defaultConfig: {},
    inputs: { sources: { type: "approved-sources" } },
    outputs: {
      collected: "source-run",
      partial: "source-run",
      unknown: "source-run",
    },
    effect: "read",
    grants: ["source.read"],
    policy: {
      authority: "code",
      budget:
        "Each source stops at its own request limit. Paid search needs an operator call limit.",
      retry: {
        automatic: false,
        reason:
          "The evidence store resumes its own run. A lost result is held for review.",
      },
      sideEffect: "Reads public sources and appends to the evidence store.",
      trace: "Pages saved and sources complete, limited or failed.",
      requires: ["ingest", "driveSources"],
    },
    async run({ context, inputs: { sources } }) {
      const ingest = need(dependencies.ingest, "evidence store");
      const { plan, market } = sources;
      const result = collectionResult.parse(
        await context.effect(
          {
            key: "collect",
            grant: "source.read",
            maxCostMicros: 0,
            input: collectionInput(plan),
          },
          async (signal) => {
            const drive = need(dependencies.driveSources, "source worker");
            // A name is only a lookup key. The store also checks every field
            // of the approved plan and the original grant on a retry.
            const saved = await ingest.versionId(plan.name, plan.revision);
            if (saved === undefined && plan.revision !== 1)
              return collectionReceipt({ refused: true });
            const version = saved ?? (await ingest.save(plan, 0));
            let run: number;
            try {
              signal.throwIfAborted();
              run = await ingest.start(
                version,
                plan.sources.map((s) => s.id),
                false,
                digest([context.runId, context.path]),
                plan,
              );
            } catch (error) {
              // A confirmed rejection must not become an uncertain dispatch
              // hold. Never catch a worker or storage failure here.
              if (!(error instanceof ApprovalConflict)) throw error;
              return collectionReceipt({ refused: true });
            }
            signal.throwIfAborted();
            const started = await ingest.run(run);
            if (started.version !== version)
              return collectionReceipt({ refused: true });
            if (started.status === "running") await drive(run, signal);
            signal.throwIfAborted();
            const { status } = await ingest.run(run);
            if (["running", "stepping", "paused"].includes(status))
              throw Error("Source collection is " + status);
            const result = collectionReceipt({ run, version, status });
            const [current] = await ingest.runs(run);
            if (
              !current ||
              current.version !== version ||
              current.status !== status
            )
              throw Error(
                "The collection changed before its result was recorded",
              );
            const { seal } = await collectionSnapshot(
              ingest,
              current,
              plan,
              market,
            );
            return { ...result, receipt: { ...result.receipt, seal } };
          },
        ),
      );
      if ("refused" in result) throw new ApprovalConflict();
      const [run] = await ingest.runs(result.run);
      if (!run) throw Error("The collected run is missing");
      const coverage = collectionCoverage(run, plan);
      return {
        port:
          result.status === "complete"
            ? "collected"
            : result.status === "partial"
              ? "partial"
              : "unknown",
        value: { market, ...result, coverage },
        summary: `${run.documents} pages saved, ${result.status}`,
      };
    },
  });

  const companies = defineOperation({
    id: "companies-from-sources",
    title: "List companies found in sources",
    description:
      "List companies named by the saved evidence. Sites without a company number stay unresolved.",
    config: z.strictObject({}),
    defaultConfig: {},
    inputs: { run: { type: "source-run" } },
    outputs: { companies: "company-list", unknown: "company-list" },
    effect: "pure",
    policy: {
      authority: "code",
      budget: "No calls.",
      retry: { automatic: true, reason: "Saved evidence cannot change." },
      sideEffect: "None. Reads the evidence store.",
      trace: "Companies and unidentified sites.",
      requires: ["ingest"],
    },
    async run({ inputs: { run: input } }) {
      const ingest = need(dependencies.ingest, "evidence store");
      const documents = new Map(
        (await ingest.documents(input.run)).map((d) => [d.id, d]),
      );
      const listing = (
        fields: Partial<Record<string, string>>,
        basis: Listing["basis"],
        document: number,
      ): Listing => {
        const { source, url, observed } = documents.get(document)!;
        return {
          basis,
          source,
          document,
          row: {
            company_name: "",
            registration_number: "",
            jurisdiction: "GB",
            industry_code: "",
            status: "",
            region: "",
            source_ref: url,
            observed_at: observed,
            ...fields,
          },
        };
      };
      const found = await ingest.companies(input.run);
      const numbers = new Map<number, Set<string>>();
      for (const c of found)
        numbers.set(
          c.document,
          (numbers.get(c.document) ?? new Set()).add(c.number),
        );
      // A page printing several numbers does not say which company it is.
      const clear = found.filter(
        (c) => c.basis === "register" || numbers.get(c.document)!.size === 1,
      );
      const listings = clear.map((c) =>
        listing(
          {
            company_name: c.name,
            registration_number: c.number,
            industry_code: c.sic,
            status: c.status,
            region: c.region,
          },
          c.basis === "register" ? "register" : "asserted",
          c.document,
        ),
      );
      const numbered = new Set(listings.map((l) => l.document));
      const sites = new Set<string>();
      for (const document of documents.values()) {
        if (document.kind !== "page" || numbered.has(document.id)) continue;
        const site = ingest.site(document.url);
        if (sites.has(site)) continue;
        sites.add(site);
        listings.push(listing({ company_name: site }, "asserted", document.id));
      }
      const value: PortValue<"company-list"> = {
        market: input.market,
        listings,
        coverage: input.coverage,
      };
      return {
        port:
          !listings.length &&
          input.coverage.some((c) => c.status !== "complete")
            ? "unknown"
            : "companies",
        value,
        summary: `${listings.length - sites.size} company records, ${sites.size} sites without a number`,
      };
    },
  });
  return [
    define,
    propose,
    approve,
    collect,
    sourceDocuments(dependencies),
    companies,
  ];
}
