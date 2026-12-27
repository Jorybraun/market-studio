import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { marketPreset } from "../../lib/agents/source-planner/markets";
import { Ingest } from "../../lib/ingest/store";
import { employerLists, listCommand } from "../../lib/registry/employer-lists";
import { Store } from "../../lib/store";
import { fixture, later, start } from "./fixture";

function saved(path?: string) {
  const f = fixture(path, ["64191"], marketPreset("pipey").thesis);
  // Exercise the public evidence path using only fictional bytes in SQLite.
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", undefined);
  const { ingest, run } = f;
  function job(id: string, name?: string) {
    const text = name
      ? '<script type="application/ld+json">' +
        JSON.stringify({
          "@type": "JobPosting",
          hiringOrganization: { name },
          title: "London FDE",
          description: "Write production code",
        }) +
        "</script>"
      : "Board link";
    ingest.document(run, "web", {
      kind: "page",
      url: "https://careers.example.test/jobs/" + id,
      title: "London FDE",
      publisher: "careers.example.test",
      dated: null,
      dateBasis: null,
      raw: Buffer.from(text),
      text,
      receipt: { contentType: "text/html" },
      companies: [],
    });
  }
  return {
    ...f,
    job,
    save: { op: "save" as const, run, epoch: 1, expected: ["hold" as const] },
  };
}

it("freezes exact registrations once, separately from normalized posting names and board leads", () => {
  const { ingest, registry, run, document, job, save } = saved();
  document("00123456", "Register");
  document("00123456", "Repeat");
  document("SC123456", "Same name, different firm");
  document("00222222", "Number on page", "web");
  job("a", "Alder Search");
  job("b", "  ALDER   search ");
  job("c");
  expect(employerLists(ingest, save)).toEqual({
    epoch: 1,
    frozenAt: start,
    revision: 1,
    sources: [
      { source: "registry1", status: "complete" },
      { source: "web", status: "limited" },
    ],
    verified: [
      { name: "Alder Search", accountId: "GB:00123456", documents: [1, 2] },
      { name: "Alder Search", accountId: "GB:SC123456", documents: [3] },
    ],
    unresolved: [{ name: "Alder Search", decision: "hold", documents: [5, 6] }],
    leads: 1,
  });
  const cohort = registry.readCohort("cohort:employers:" + run + ":1");
  expect(cohort.memberCount).toBe(2);
  expect(cohort.observations).toHaveLength(7);
  expect(cohort.request.cutoffAt).toBe(start);
});

it("reopens a zero-member list after restart and preserves it across retry and later evidence", () => {
  const dir = mkdtempSync(join(tmpdir(), "employers-"));
  const path = join(dir, "saved.db");
  const { ingest, store, run, job, save, changes } = saved(path);
  job("a", "Fictional");
  const first = employerLists(ingest, save);
  expect(first).toMatchObject({
    verified: [],
    unresolved: [{ name: "Fictional", documents: [1] }],
  });
  vi.setSystemTime(later);
  const count = changes();
  expect(employerLists(ingest, save)).toEqual(first);
  expect(changes()).toBe(count);
  store.write("update ingest_runs set epoch=2 where id=?", run);
  job("b", "Another");
  expect(
    employerLists(ingest, { ...save, epoch: 2, expected: ["hold", "hold"] }),
  ).toMatchObject({
    unresolved: [{ name: "Fictional" }, { name: "Another" }],
  });
  const db = new Store(path);
  try {
    const reopened = new Ingest(db);
    expect(employerLists(reopened, { op: "index", run })).toEqual([
      { epoch: 2, frozenAt: later },
      { epoch: 1, frozenAt: start },
    ]);
    expect(employerLists(reopened, { run, epoch: 1, op: "open" })).toEqual(
      first,
    );
  } finally {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("refuses leads alone, active or stale runs, fixture receipts and client membership", () => {
  const { ingest, run, store, job, save } = saved();
  job("a");
  expect(() => employerLists(ingest, save)).toThrow(/No registered/);
  job("b", "Pine");
  expect(() => employerLists(ingest, { ...save, epoch: 2 })).toThrow(/changed/);
  store.write("update ingest_runs set status='running' where id=?", run);
  expect(() => employerLists(ingest, save)).toThrow(/changed/);
  store.write("update ingest_runs set status='partial' where id=?", run);
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "http://127.0.0.1:4189");
  job("c", "Birch");
  expect(() => employerLists(ingest, save)).toThrow(/public receipts/);
  expect(employerLists(ingest, { op: "index", run })).toEqual([]);
  expect(
    listCommand.safeParse({ ...save, verified: ["GB:00123456"] }).success,
  ).toBe(false);
});

it("rejects a stale decision at the same checkpoint before freezing or retrying", () => {
  const { ingest, run, job, save } = saved();
  job("a", "Fictional");
  const stale = () =>
    employerLists(ingest, { ...save, expected: ["investigate"] });
  expect(stale).toThrow(/decisions changed/);
  expect(employerLists(ingest, { op: "index", run })).toEqual([]);
  employerLists(ingest, save);
  expect(stale).toThrow(/decisions changed/);
});

it("rolls back capture if the final list cannot be written", () => {
  const { ingest, store, job, save } = saved();
  job("a", "Fictional");
  store.db.exec(
    "create trigger crash before insert on registry_entries when new.kind='cohort' begin select raise(abort,'crash'); end",
  );
  expect(() => employerLists(ingest, save)).toThrow(/crash/);
  expect(store.many("select * from registry_journal")).toEqual([]);
  store.db.exec("drop trigger crash");
  expect(employerLists(ingest, save)).toMatchObject({ verified: [] });
});
