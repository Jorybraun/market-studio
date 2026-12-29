import type pg from "pg";
import { expect, it, vi } from "vitest";
import { withLocalPostgres } from "./local-postgres";
import { migratePostgres } from "../lib/db/migrate";
import { closePostgres, postgresQueryable as db } from "../lib/db/postgres";
import { PostgresWorkflowStorage } from "../lib/workflow/postgres";
import type { NewRun } from "../lib/workflow/storage";

// The cluster is private. Stop each client at the contested row or table
// and wait for both locks rather than depending on a particular sleep.
async function race<T>(
  admin: pg.Client,
  lock: string,
  first: () => Promise<T>,
  second: () => Promise<T>,
) {
  const waitFor = (n: number) =>
    expect
      .poll(
        async () =>
          (await admin.query("select pid from pg_locks where not granted"))
            .rowCount,
        { timeout: 5000 },
      )
      .toBe(n);
  await admin.query("begin");
  const calls: Promise<T>[] = [];
  try {
    await admin.query(lock);
    calls.push(first());
    await waitFor(1);
    calls.push(second());
    await waitFor(2);
  } finally {
    await admin.query("rollback");
    await Promise.allSettled(calls);
  }
  return Promise.allSettled(calls);
}

const input: NewRun = {
  id: "first",
  graph: "study",
  revision: 1,
  event: { id: "change", type: "coverage.changed" },
  inputs: { companies: 3 },
  asOf: "2025-01-01",
  seed: "seed",
  grants: [{ id: "model.call", budgetMicros: 10000 }],
  manifest: { graphs: {}, operations: {}, dependencies: {} },
};
const plan = { choice: "plan", by: "reviewer", note: "" };

async function checkQueue(admin: pg.Client) {
  vi.stubEnv("STUDIO_TENANT_ID", "sample");
  await migratePostgres();
  const storage = new PostgresWorkflowStorage(db);
  await admin.query(`
    grant usage on schema public to fixture_writer;
    grant select, insert, update on workflow_events, workflow_runs, workflow_jobs,
      workflow_holds, workflow_timers, workflow_trace to fixture_writer;
    grant usage on all sequences in schema public to fixture_writer;
  `);
  const attempts = await race(
    admin,
    "lock table workflow_events in share mode",
    () => storage.createRun(input),
    () => storage.createRun({ ...input, id: "second" }),
  );
  expect(attempts).toMatchObject([
    { status: "fulfilled" },
    { status: "fulfilled" },
  ]);
  expect(attempts[0]).toEqual(attempts[1]);
  const [run] = await storage.runs();
  expect(await db.many("select run from workflow_jobs")).toEqual([
    { run: run.id },
  ]);
  await expect(storage.createRun({ ...input, grants: [] })).rejects.toThrow(
    "other inputs",
  );
  await expect(
    storage.createRun({
      ...input,
      event: { ...input.event, type: "different" },
    }),
  ).rejects.toThrow("different event");
  const hold = async (id: string, timed = false) => {
    const { lease } = (await storage.claim(60_000))!;
    await storage.hold(lease, {
      id,
      run: lease.run,
      path: ["approval"],
      kind: "wait",
      subject: "plan",
      reason: "Review change",
      choices: ["plan", "dismiss"],
      payload: null,
      ...(timed && { timer: { afterMs: 0, choice: "dismiss" } }),
    });
    await storage.finish(lease, "held", {});
    return lease.run;
  };
  const lock = "select id from workflow_runs for update";
  await hold("cancel-me");
  const cancelled = await race(
    admin,
    lock,
    () => storage.cancel(run.id),
    () => storage.decide("cancel-me", plan),
  );
  expect(cancelled).toMatchObject([
    { status: "fulfilled" },
    { status: "rejected" },
  ]);
  expect((await storage.createRun(input)).status).toBe("cancelled");
  expect((await storage.holds(run.id))[0].decision).toBeNull();
  expect(await storage.claim(60_000)).toBeUndefined();
  await storage.createRun({
    ...input,
    id: "another",
    event: { ...input.event, id: "next" },
  });
  const next = await hold("review");
  const decisions = await race(
    admin,
    lock,
    () => storage.decide("review", plan),
    () => storage.decide("review", { ...plan, choice: "dismiss" }),
  );
  expect(decisions).toMatchObject([
    { status: "fulfilled" },
    { status: "rejected" },
  ]);
  await storage.decide("review", plan);
  expect((await storage.holds(next))[0].decision?.choice).toBe("plan");
  expect(
    await db.many("select run from workflow_jobs where status='queued'"),
  ).toEqual([{ run: next }]);
  const worker = (await storage.claim(60_000))!;
  await storage.cancel(next);
  await expect(storage.finish(worker.lease, "complete", {})).rejects.toThrow(
    "Another worker owns this run",
  );
  expect((await storage.run(next))?.status).toBe("cancelled");

  await storage.createRun({
    ...input,
    id: "last",
    event: { ...input.event, id: "timer" },
  });
  const timed = await hold("expire", true);
  await admin.query("begin");
  try {
    await admin.query(lock);
    expect(await storage.claim(60_000)).toBeUndefined();
  } finally {
    await admin.query("rollback");
  }
  const expiry = (await storage.claim(60_000))!;
  expect(expiry.lease.run).toBe(timed);
  expect((await storage.holds(timed))[0].decision).toMatchObject({
    choice: "dismiss",
    by: "timer",
  });
  await storage.finish(expiry.lease, "complete", {});
  expect(await storage.claim(60_000)).toBeUndefined();
}

it.skipIf(process.env.STUDIO_LOCAL_POSTGRES_TEST !== "1")(
  "local Postgres coalesces concurrent deliveries and preserves cancellation and the first approval",
  () =>
    withLocalPostgres(async (admin) => {
      try {
        await checkQueue(admin);
      } finally {
        await closePostgres();
      }
    }),
  45000,
);
