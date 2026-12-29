import { expect, it, onTestFinished } from "vitest";
import { Ingest } from "../../lib/ingest/store";
import { Store } from "../../lib/store";
import { SqliteWorkflowStorage } from "../../lib/workflow";
import { ApprovalConflict } from "../../lib/ingest/approval";
import { checkStartRetry, sourceApprovalJourney } from "./source-approval";

it("SQLite binds reviewed collection to the original revision, permissions and run, including offline replay outside recent history", async () => {
  const db = new Store(":memory:");
  onTestFinished(() => db.db.close());
  const ingest = new Ingest(db);
  const { plan, saved, completed, offline } = await sourceApprovalJourney(
    new SqliteWorkflowStorage(db),
    ingest,
  );
  await checkStartRetry(ingest, plan);
  // Pre-existing runs can lack a mode or a usable start record. They stay
  // readable, but progress alone must never establish a new authorisation.
  for (const mode of ["absent", "legacy", "malformed"]) {
    const id = db.write(
      "insert into ingest_runs(version,status,created,nonce) values(?,?,?,?)",
      saved.version,
      "stopped",
      "2026-12-29",
      mode,
    );
    if (mode === "legacy") {
      const original = JSON.parse(ingest.events(saved.run, 0)[0].detail);
      delete original.step;
      ingest.event(id, null, "Run started", original);
    }
    if (mode === "malformed")
      db.write(
        "insert into ingest_journal(run,source,at,label,detail) values(?,null,?,?,?)",
        id,
        "2026-12-29",
        "Run started",
        "not JSON",
      );
    expect(() =>
      ingest.start(saved.version, ["site", "search"], false, mode),
    ).toThrow(ApprovalConflict);
  }
  for (let n = 0; n < 100; n++) {
    const run = ingest.start(saved.version, ["site"], false, "older-" + n);
    ingest.control(run, "stop", 1);
  }
  expect(ingest.runs().some((r) => r.id === saved.run)).toBe(false);
  expect(await offline.replay(completed.id)).toMatchObject({
    status: "same",
    changes: [],
    missing: [],
  });
});

it("a matching plan name cannot substitute a different search account, address, question or request limit", () => {
  const db = new Store(":memory:");
  onTestFinished(() => db.db.close());
  const ingest = new Ingest(db);
  const plan = {
    schemaVersion: 1 as const,
    kind: "ingestion" as const,
    revision: 1,
    name: "manual",
    brief: {
      question: "Which notices?",
      geography: "GB" as const,
      clues: ["notices"],
      against: [],
    },
    limits: { attempts: 2, paidCalls: 0 as const },
    sources: [
      {
        kind: "search" as const,
        id: "search",
        queries: ["lending notices"],
        results: 2,
        read: 0,
        exclude: [],
        account: false,
      },
    ],
  };
  const pin = ingest.save(plan, 0);
  for (const changed of [
    { ...plan, sources: [{ ...plan.sources[0], account: true }] },
    { ...plan, sources: [{ ...plan.sources[0], queries: ["other notices"] }] },
    { ...plan, brief: { ...plan.brief, question: "Which approvals?" } },
    { ...plan, limits: { ...plan.limits, attempts: 3 } },
    { ...plan, revision: 2 },
  ])
    expect(() =>
      ingest.start(pin, ["search"], false, "drift", changed),
    ).toThrow(ApprovalConflict);
  expect(ingest.runs()).toEqual([]);
  expect(ingest.versions()).toHaveLength(1);
});
