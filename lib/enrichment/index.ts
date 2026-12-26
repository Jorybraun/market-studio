import { z } from "zod";
import {
  enrichmentPlan,
  grant,
  id,
  type Coverage,
  type EnrichmentPlan,
  type Grant,
  type Page,
  type ReadSource,
  type Scope,
} from "./contracts";
import { digest, mapCoverage, mapDocument, roleItemKey } from "./map";

export { enrichmentPlan, grant } from "./contracts";
export type {
  Coverage,
  EnrichmentPlan,
  Evidence,
  Grant,
  Page,
  ReadRequest,
  ReadSource,
  Scope,
} from "./contracts";
export { mapCoverage, mapDocument } from "./map";

type Mapped = ReturnType<typeof mapDocument>;
type Discovery = Extract<Mapped, { state: "discovery" }>;
export type Observation = Extract<Mapped, { state: "observed" }> & {
  runId: string;
  accountId: string;
  sourceId: string;
  sourceRevision: number;
  connectorRevision: number;
  receiptId: string;
  purpose: string;
  retentionDays: number;
  coverage: Coverage;
  change: "new" | "changed" | "unchanged";
  firstSeen: string;
  lastSeen: string;
};

export type Receipt = {
  planHash: string;
  scope: Scope;
  receiptId: string;
  requestKey: string;
  grantHash: string | null;
  grantId: string | null;
  budgetRef: string | null;
  termsRef: string | null;
  purpose: string | null;
  retentionDays: number | null;
  query: string | null;
  sourceRun: string | null;
  cursor: string | null;
  next: string | null;
  attempt: number;
  requests: number;
  costMicros: number | null;
  status: Coverage;
  issue: "permission" | "read failed" | "incomplete" | null;
  retryable: boolean;
  observations: Observation[];
  discovery: Discovery[];
  reviews: {
    documentId: number | null;
    reason: "subject" | "invalid evidence";
  }[];
};

export type Gateway = {
  authorize: (scope: Scope) => Grant | null | "not applicable" | "disconnected";
  readers: ReadonlyMap<string, ReadSource>;
  // Commit one page and its cursor together in the owning serialized writer.
  checkpoint: (receipt: Receipt) => Promise<void>;
  now?: () => number;
};

const pageHeader = z.object({
  sourceRun: id,
  status: z.enum([
    "open",
    "complete",
    "limited",
    "failed",
    "disconnected",
    "not allowed",
  ]),
  next: id.nullable(),
  exhausted: z.boolean(),
  requests: z.int().nonnegative(),
  costMicros: z.int().nonnegative().nullable(),
});

function* scopes(plan: EnrichmentPlan) {
  for (const member of plan.cohort.members)
    for (const source of plan.sources)
      yield { runId: plan.runId, cohortId: plan.cohort.id, member, source };
}

function group(plan: EnrichmentPlan, journal: readonly Receipt[]) {
  const hash = digest(plan);
  const groups = new Map<string, Receipt[]>();
  for (const entry of journal) {
    if (entry.planHash !== hash) throw Error("Frozen plan changed");
    const key = digest(entry.scope);
    const branch = groups.get(key) ?? [];
    branch.push(entry);
    groups.set(key, branch);
  }
  return groups;
}

function fieldKey(field: Observation) {
  // Older role receipts stored only the URL digest. Match them without rewriting history.
  const itemKey =
    field.value.type === "role" && !field.itemKey.startsWith("role:")
      ? roleItemKey(field.itemKey, field.value)
      : field.itemKey;
  return JSON.stringify([
    field.accountId,
    field.sourceId,
    field.field,
    field.fieldRevision,
    itemKey,
    field.origin,
  ]);
}

function observationKey(field: Observation) {
  return JSON.stringify([fieldKey(field), field.documentId]);
}

export function asOf(
  fields: readonly Observation[],
  cutoff: string,
  now = Date.now(),
) {
  const limit = Date.parse(z.iso.datetime().parse(cutoff));
  return fields.filter(
    (o) => Date.parse(o.observed) <= limit && Date.parse(o.expiresAt) > now,
  );
}

function track(field: Observation, history: Map<string, Observation[]>) {
  const prior = history
    .get(fieldKey(field))
    ?.find((o) => Date.parse(o.observed) <= Date.parse(field.observed));
  if (!prior) return;
  field.firstSeen = prior.firstSeen;
  field.change =
    digest([field.value, field.eventAt]) ===
    digest([prior.value, prior.eventAt])
      ? "unchanged"
      : "changed";
}

function projectPage(
  entry: Receipt,
  page: Page,
  permission: Grant,
  previous: Receipt[],
  history: Map<string, Observation[]>,
  now: number,
) {
  const { source, member } = entry.scope;
  const header = pageHeader.parse(page);
  if (!Array.isArray(page.items) || page.items.length > source.pageSize)
    throw Error("Out of scope page");
  entry.requests = header.requests;
  entry.costMicros = header.costMicros;
  entry.sourceRun = header.sourceRun;
  entry.next = header.next;
  const seen = new Set(
    previous.flatMap((r) => r.observations.map(observationKey)),
  );
  if (header.status !== "not allowed" && header.status !== "disconnected") {
    for (const item of page.items) {
      try {
        const projected = mapDocument(item, permission, now);
        if (projected.state === "discovery") {
          entry.discovery.push(projected);
          continue;
        }
        const field: Observation = {
          ...projected,
          runId: entry.scope.runId,
          accountId: member.accountId,
          sourceId: source.sourceId,
          sourceRevision: source.sourceRevision,
          connectorRevision: source.connectorRevision,
          purpose: permission.purpose,
          retentionDays: permission.retentionDays,
          receiptId: entry.receiptId,
          coverage: header.status,
          change: "new",
          firstSeen: projected.observed,
          lastSeen: projected.observed,
        };
        const key = observationKey(field);
        if (seen.has(key)) continue;
        seen.add(key);
        track(field, history);
        entry.observations.push(field);
      } catch {
        const doc = item?.document?.id;
        entry.reviews.push({
          documentId: Number.isSafeInteger(doc) ? doc : null,
          reason:
            item?.accountId === member.accountId
              ? "invalid evidence"
              : "subject",
        });
      }
    }
  }
  // A retry clears an invalid document only when it actually recovers it.
  const recovered = new Set<number>();
  const gap = [...previous, entry].reverse().some((r) => {
    if (
      r.discovery.length ||
      r.reviews.some(
        (review) =>
          !r.retryable ||
          review.reason !== "invalid evidence" ||
          review.documentId === null ||
          !recovered.has(review.documentId),
      )
    )
      return true;
    for (const field of r.observations) recovered.add(field.documentId);
    return false;
  });
  const canContinue =
    previous.filter((r) => r.status === "open").length + 1 < source.maxPages &&
    ![...previous, entry].some((r) => r.cursor === header.next);
  entry.status = mapCoverage(header, gap, canContinue);
  entry.retryable =
    entry.status === "failed" && entry.attempt < source.attempts;
  if (entry.status === "limited" || entry.status === "failed")
    entry.issue = "incomplete";
  for (const field of entry.observations) field.coverage = entry.status;
}

async function readPage(read: ReadSource, permission: Grant, entry: Receipt) {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    entry.scope.source.timeoutMs,
  );
  try {
    const timeout = new Promise<never>((_, reject) =>
      controller.signal.addEventListener(
        "abort",
        () => reject(Error("Timed out")),
        { once: true },
      ),
    );
    return await Promise.race([
      timeout,
      read({
        ...structuredClone(permission),
        requestKey: entry.requestKey,
        cursor: entry.cursor,
        attempt: entry.attempt,
        paidCalls: 0,
        signal: controller.signal,
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function step(
  scope: Scope,
  planHash: string,
  previous: Receipt[],
  gateway: Gateway,
  history: Map<string, Observation[]>,
) {
  const last = previous.at(-1);
  const cursor = last?.retryable ? last.cursor : (last?.next ?? null);
  const attempt = last?.retryable ? last.attempt + 1 : 1;
  const requestKey = digest([planHash, scope, cursor]);
  const entry: Receipt = {
    planHash,
    scope,
    requestKey,
    cursor,
    attempt,
    receiptId: digest([requestKey, attempt]),
    grantHash: null,
    grantId: null,
    budgetRef: null,
    termsRef: null,
    purpose: null,
    retentionDays: null,
    query: null,
    sourceRun: null,
    next: null,
    requests: 0,
    costMicros: 0,
    status: "not allowed",
    issue: "permission",
    retryable: false,
    observations: [],
    discovery: [],
    reviews: [],
  };
  const now = gateway.now ?? Date.now;
  try {
    const decision = gateway.authorize(structuredClone(scope));
    if (decision === "not applicable" || decision === "disconnected") {
      entry.status = decision;
      entry.issue = null;
      return entry;
    }
    const checked = grant.safeParse(decision);
    if (!checked.success) return entry;
    const permission = checked.data;
    const hash = digest(permission);
    if (
      digest(permission.scope) !== digest(scope) ||
      Date.parse(permission.expiresAt) <= now() ||
      (last && last.grantHash !== hash)
    )
      return entry;
    entry.grantHash = hash;
    entry.grantId = permission.grantId;
    entry.budgetRef = permission.budgetRef;
    entry.termsRef = permission.termsRef;
    entry.purpose = permission.purpose;
    entry.retentionDays = permission.retentionDays;
    entry.query = scope.source.family === "role" ? null : permission.query;
    const read = gateway.readers.get(scope.source.sourceId);
    if (!read) {
      entry.status = "disconnected";
      entry.issue = null;
      return entry;
    }
    entry.costMicros = null;
    const page = await readPage(read, permission, entry);
    entry.issue = null;
    projectPage(entry, page, permission, previous, history, now());
  } catch {
    entry.status = "failed";
    entry.issue = "read failed";
    entry.retryable = !!entry.grantId && attempt < scope.source.attempts;
  }
  return entry;
}

// A single worker takes one bounded page per active branch each round.
// Failed cursors remain parked until an explicit resume with the saved journal.
export async function enrich(
  input: EnrichmentPlan,
  gateway: Gateway,
  journal: readonly Receipt[] = [],
  prior: readonly Observation[] = [],
) {
  const plan = enrichmentPlan.parse(input);
  const planHash = digest(plan);
  const branches = group(plan, journal);
  const history = new Map<string, Observation[]>();
  const now = gateway.now ?? Date.now;
  for (const field of prior) {
    if (field.runId === plan.runId || Date.parse(field.expiresAt) <= now())
      continue;
    const key = fieldKey(field);
    const fields = history.get(key) ?? [];
    fields.push(field);
    history.set(key, fields);
  }
  for (const fields of history.values())
    fields.sort((a, b) => Date.parse(b.observed) - Date.parse(a.observed));
  const queue = Array.from(scopes(plan));
  const saved = [...journal];
  // Only reads overlap. Commit in schedule order to the single writer.
  const width = 4;
  let start = 0;
  while (start < queue.length) {
    const batch = queue.slice(start, start + width);
    start += batch.length;
    const reads = batch.map(async (scope) => {
      const receipts = branches.get(digest(scope)) ?? [];
      const last = receipts.at(-1);
      if (last && last.status !== "open" && !last.retryable) return;
      return step(scope, planHash, receipts, gateway, history);
    });
    for (const entry of await Promise.all(reads)) {
      if (!entry) continue;
      await gateway.checkpoint(structuredClone(entry));
      saved.push(entry);
      const key = digest(entry.scope);
      const receipts = branches.get(key) ?? [];
      receipts.push(entry);
      branches.set(key, receipts);
      if (entry.status === "open") queue.push(entry.scope);
    }
  }
  return replayEnrichment(plan, saved, now());
}

function fieldState(coverage: Coverage, count: number) {
  if (count) return "observed";
  switch (coverage) {
    case "complete":
      return "not observed";
    case "not applicable":
      return "not applicable";
    case "failed":
    case "disconnected":
    case "not allowed":
      return "source unavailable";
    default:
      return "unknown";
  }
}

export function replayEnrichment(
  input: EnrichmentPlan,
  journal: readonly Receipt[],
  now = Date.now(),
) {
  const plan = enrichmentPlan.parse(input);
  const branches = group(plan, journal);
  return Array.from(scopes(plan), (scope) => {
    const receipts = branches.get(digest(scope)) ?? [];
    const last = receipts.at(-1);
    let coverage: Coverage = last?.status ?? "open";
    const fields = new Map<string, Observation>();
    let expired = false;
    const discovery: Discovery[] = [];
    for (const receipt of receipts) {
      for (const field of receipt.observations) {
        if (Date.parse(field.expiresAt) <= now) expired = true;
        else fields.set(observationKey(field), field);
      }
      for (const ref of receipt.discovery) {
        if (Date.parse(ref.expiresAt) > now) discovery.push(ref);
      }
    }
    if (
      expired ||
      (fields.size && coverage !== "complete" && coverage !== "open")
    )
      coverage = "limited";
    return {
      scope,
      coverage,
      state: fieldState(coverage, fields.size),
      observations: Array.from(fields.values(), (field) => ({
        ...field,
        coverage,
      })),
      discovery,
      reviews: receipts.flatMap((r) => r.reviews),
      receipts: receipts.map(
        ({ observations, discovery, reviews, ...receipt }) => receipt,
      ),
    };
  });
}
