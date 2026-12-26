import {
  enrich,
  type EnrichmentPlan,
  type ReadSource,
} from "../../lib/enrichment";
import type { DocumentDetail } from "../../lib/ingest/plan";
import { sha256 } from "../../lib/research/passages";
import { discover, original } from "./discovery";
import { readReport } from "./report";

const cutoff = "2026-02-14T12:00:00.000Z";
const observed = "2026-02-13T14:21:00.000Z";
const schedule = [
  {
    sourceId: "Register",
    kind: "registry",
    family: "profile",
    scope: "GB profile by number",
  },
  {
    sourceId: "Website",
    kind: "website",
    family: "website",
    scope: "Research process page",
  },
  {
    sourceId: "Web",
    kind: "search",
    family: "web",
    scope: "External case studies",
  },
  {
    sourceId: "News",
    kind: "search",
    family: "news",
    scope: "Automation announcements",
  },
  {
    sourceId: "Jobs",
    kind: "search",
    family: "jobs",
    scope: "Open analyst roles",
  },
  {
    sourceId: "Social",
    kind: "monid",
    family: "post",
    scope: "Public company posts",
  },
  {
    sourceId: "Roles",
    kind: "website",
    family: "role",
    scope: "Buying group · outside brief",
  },
] as const;

// Only executed during static rendering. The client receives the projections,
// never the fixture readers, grants or research model adapters.
export async function researchPacket() {
  const discovery = discover();
  const members = discovery.accounts.filter((a) => a.decision === "eligible");
  const plan: EnrichmentPlan = {
    runId: "fixture-2",
    cohort: {
      id: "uk-search-1",
      frozen: true,
      cutoff: discovery.cutoffAt,
      members: members.map(({ id, namespace, number }) => ({
        accountId: id,
        namespace,
        number,
      })),
    },
    sources: schedule.map(({ sourceId, kind, family }) => ({
      sourceId,
      kind,
      family,
      sourceRevision: 1,
      connectorRevision: 3,
      maxPages: 1,
      pageSize: 10,
      attempts: 1,
      timeoutMs: 1000,
    })),
  };
  const reports = members.map((member, index) => {
    const profile = discovery.originals.find(
      (o) => o.document.id === member.sources[0],
    )!.document;
    const service = discovery.originals.find(
      (o) => o.document.id === member.sources[1],
    )!.document;
    return {
      accountId: member.id,
      profile: original(
        31 + index,
        "Register",
        profile.title,
        profile.url,
        profile.raw,
        "record",
        observed,
      ),
      report: readReport(member.legalName, service.url, index, observed),
    };
  });

  const read: ReadSource = async ({ scope: { member, source } }) => {
    const { profile, report } = reports.find(
      (r) => r.accountId === member.accountId,
    )!;
    const items = [];
    if (source.family === "profile")
      items.push({ accountId: member.accountId, document: profile });
    if (source.family === "website")
      items.push({
        accountId: member.accountId,
        document: report.document,
        eventAt: report.date,
      });
    const status =
      source.family === "jobs"
        ? "failed"
        : source.family === "news"
          ? "limited"
          : "complete";
    return {
      status,
      items,
      exhausted: status === "complete",
      requests: 1,
      next: null,
      sourceRun: source.sourceId + "-" + member.number,
      costMicros: status === "failed" ? null : 0,
    };
  };
  const branches = await enrich(plan, {
    now: () => Date.parse(cutoff),
    readers: new Map(schedule.map((s) => [s.sourceId, read])),
    checkpoint: async () => {},
    authorize(scope) {
      if (scope.source.family === "post") return "disconnected";
      if (scope.source.family === "role") return "not applicable";
      return {
        scope,
        grantId: "fixture-read",
        termsRef: "fictional",
        budgetRef: "zero",
        approved: true,
        access: "public",
        purpose: "Company workflow research",
        query: schedule.find((s) => s.sourceId === scope.source.sourceId)!
          .scope,
        retentionDays: 90,
        expiresAt: "2026-04-01T00:00:00.000Z",
      };
    },
  });

  const packets = await Promise.all(
    members.map(async (member, index) => {
      const sources = branches.filter(
        (b) => b.scope.member.accountId === member.id,
      );
      const { profile, report } = reports[index];
      function saved(document: DocumentDetail) {
        const field = sources
          .flatMap((s) => s.observations)
          .find((o) => o.documentId === document.id);
        if (
          !field ||
          field.hash !== document.hash ||
          field.coverage !== "complete"
        )
          throw Error("Missing fictional observation");
        return {
          document,
          receipt: field.receiptId,
          connector: field.connectorRevision,
          event: field.eventAt,
        };
      }
      const website = saved(report.document);
      return {
        member,
        hypothesis: report.hypothesis,
        originals: [saved(profile), website],
        coverage: sources.map(
          ({ scope, coverage, state, receipts, observations }) => {
            const [receipt] = receipts;
            return {
              source: scope.source.sourceId,
              status: receipt.status,
              coverage,
              state,
              scope:
                receipt.query ??
                schedule.find((s) => s.sourceId === scope.source.sourceId)!
                  .scope,
              requests: receipt.requests,
              usd:
                receipt.costMicros === null ? null : receipt.costMicros / 1e6,
              count:
                observations.length || coverage === "complete"
                  ? observations.length
                  : null,
              receipt: receipt.receiptId,
              gap:
                receipt.status === "failed"
                  ? "Search timed out"
                  : receipt.status === "limited"
                    ? "Page cap reached"
                    : receipt.status === "disconnected"
                      ? "No connection"
                      : null,
            };
          },
        ),
        facts: await report.facts(
          member.id,
          website.receipt,
          website.connector,
          cutoff,
        ),
      };
    }),
  );
  // Bind reviews to the exact fixture content even if the market rule stays the same.
  const fingerprint = sha256(JSON.stringify({ discovery, packets, cutoff }));
  return { discovery, packets, cutoff, revision: "uk-search-v1", fingerprint };
}

export type Research = Awaited<ReturnType<typeof researchPacket>>;
export type Packet = Research["packets"][number];
export type Saved = Packet["originals"][number];
