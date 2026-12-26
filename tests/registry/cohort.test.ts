import { it, expect, vi } from "vitest";
import { summarizeCoverage } from "../../lib/ingest/market";
import { missingness, type RegistryMarket } from "../../lib/registry";
import { fixture, start, later } from "./fixture";

function setup(f = fixture()) {
  const market: RegistryMarket = {
    id: "advisers",
    revision: 1,
    version: f.version,
    include: [{ field: "sic", anyOf: ["64191"] }],
    exclude: [{ field: "status", anyOf: ["dissolved"] }],
  };
  f.registry.defineMarket(market);
  const request = {
    requestKey: "freeze",
    operator: "Reviewer",
    marketId: market.id,
    revision: market.revision,
    cutoffAt: start,
    runIds: [f.run],
  };
  return { ...f, market, request };
}

it("cohort_excludes_late_observations", () => {
  const { registry, document, run, newRun, request } = setup();
  const second = newRun();
  document("00000001", "Alder Search");
  document("00000001", "Alder Search again", "registry1", second);
  registry.capture(run);
  registry.capture(second);
  vi.setSystemTime(later);
  document("00000002", "Dated December");
  document("00000001", "Changed status", "registry1", run, {
    status: "dissolved",
  });
  registry.capture(run);
  const cohort = registry.freezeCohort({ ...request, runIds: [second, run] });
  expect(cohort.memberCount).toBe(1);
  expect(cohort.members[0].accountId).toBe("GB:00000001");
  expect(cohort.members[0].observationIds).toHaveLength(2);
  expect(cohort.observations.map((o) => o.citation?.run)).toEqual([
    run,
    second,
  ]);
  expect(cohort.observations[0].citation).toMatchObject({
    origin: "fixture",
    dated: "2025-12-01",
    observed: start,
    receipt: { position: 1 },
    hash: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(cohort.coverage).toHaveLength(4);
  const refreshed = registry.freezeCohort({
    ...request,
    requestKey: "later",
    cutoffAt: later,
  });
  expect(refreshed.members.map((m) => m.accountId)).toEqual(["GB:00000002"]);
  expect(registry.readCohort(cohort.id)).toEqual(cohort);
});

it("cohort_reports_uncovered_sources", () => {
  const { registry, store, run, document, request, changes } = setup();
  function status(status: string) {
    store.write(
      "update ingest_sources set state=json_set(state,'$.status',?) where source='web' and run=?",
      status,
      run,
    );
    registry.capture(run);
  }
  document("00000001", "Alder Search");
  status("failed");
  vi.setSystemTime(later);
  status("complete");
  const frozen = registry.freezeCohort(request);
  expect(frozen.memberCount).toBe(1);
  expect(frozen.coverage.map((c) => c.status)).toEqual(["complete", "failed"]);
  const updated = registry.freezeCohort({
    ...request,
    requestKey: "updated",
    cutoffAt: later,
  });
  expect(updated.coverage.map((c) => c.status)).toEqual([
    "complete",
    "complete",
  ]);
  const count = changes();
  store.db.exec("pragma query_only=on");
  expect(registry.readCohort(frozen.id)).toEqual(frozen);
  expect(changes()).toBe(count);
  expect(
    (
      ["failed", "limited", "unknown", "not applicable", "complete"] as const
    ).map(missingness),
  ).toEqual([
    "source unavailable",
    "unknown",
    "unknown",
    "not applicable",
    "not observed",
  ]);
});

it("keeps missing findings unknown for a completed multi-sector register search", () => {
  const { ingest, registry, document, run, request } = setup(
    fixture(":memory:", ["64191", "05101"]),
  );
  document("00000001", "Alder Search");
  const [source] = summarizeCoverage(ingest.runs()[0]).sources;
  expect(source).toMatchObject({
    reportedStatus: "complete",
    coverage: "partial",
    reason: "Per-sector totals unavailable",
  });
  registry.capture(run);
  const [receipt] = registry.freezeCohort(request).coverage;
  expect(missingness(receipt.status)).toBe("unknown");
  expect(receipt).toMatchObject({ status: "limited", issue: source.reason });
});

it("keeps unknown eligibility, exclusions and unresolved reviews outside membership", () => {
  const { registry, run, document, request } = setup();
  document("00000001", "Excluded", "registry1", run, { status: "dissolved" });
  document("00000002", "Status unknown", "registry1", run, { status: "" });
  document("00000003", "Active", "registry1", run, { sic: "99999;64191" });
  document("00000004", "No match", "web");
  registry.capture(run);
  const cohort = registry.freezeCohort(request);
  expect(cohort.members.map((m) => m.accountId)).toEqual(["GB:00000003"]);
  expect(cohort.held.map((m) => m.disposition)).toEqual([
    "excluded",
    "unknown",
  ]);
  expect(cohort.reviewIds).toHaveLength(1);
  expect(cohort.coverage[1].status).toBe("limited");
});

it("review_cutoff", () => {
  const { registry, run, document, request } = setup();
  document("00000001", "Alder Search");
  document("00000001", "Company number 00000001", "web");
  const initial = registry.capture(run);
  vi.setSystemTime(later);
  registry.decide({
    requestKey: "approve",
    operator: "Reviewer",
    reason: "Printed number verified",
    run,
    observationId: initial.reviews[0].id,
    expectedRevision: 1,
    action: "link",
    accountId: initial.accounts[0].id,
    registerObservationId: initial.accounts[0].observations[0].id,
  });
  const first = registry.freezeCohort(request);
  expect(first.members[0].observationIds).toHaveLength(1);
  expect(first.reviewIds).toHaveLength(1);
  const second = registry.freezeCohort({
    ...request,
    requestKey: "later",
    cutoffAt: later,
  });
  expect(second.members[0].observationIds).toHaveLength(2);
  expect(second.reviewIds).toHaveLength(0);
});

it("cohort_freeze_atomic_retry", () => {
  const { registry, run, document, store, request, changes } = setup();
  document("00000001", "Alder Search");
  registry.capture(run);
  store.db.exec(
    "create trigger crash after insert on registry_entries begin select raise(abort,'crash'); end",
  );
  expect(() => registry.freezeCohort(request)).toThrow(/crash/);
  expect(
    store.many("select id from registry_journal where kind='cohort'"),
  ).toEqual([]);
  store.db.exec("drop trigger crash");
  const first = registry.freezeCohort(request);
  const count = changes();
  first.members.length = 0;
  vi.setSystemTime(later);
  expect(registry.freezeCohort(request).members).toHaveLength(1);
  expect(() => registry.freezeCohort({ ...request, cutoffAt: later })).toThrow(
    /conflict/,
  );
  expect(() => store.write("delete from registry_entries")).toThrow(
    /Immutable/,
  );
  expect(changes()).toBe(count);
});

it("prevents future, mismatched and retroactively observed inputs", () => {
  const { registry, run, document, request, market } = setup();
  document("00000001", "Alder Search");
  expect(() => registry.freezeCohort({ ...request, cutoffAt: later })).toThrow(
    /Future/,
  );
  expect(() => registry.freezeCohort({ ...request, revision: 2 })).toThrow(
    /revision/,
  );
  expect(() => registry.defineMarket({ ...market, exclude: [] })).toThrow(
    /conflict/,
  );
  vi.setSystemTime(later);
  registry.capture(run);
  const frozen = registry.freezeCohort(request);
  expect(frozen.observations).toEqual([]);
  expect(frozen.coverage.map((c) => c.status)).toEqual(["unknown", "unknown"]);
});
