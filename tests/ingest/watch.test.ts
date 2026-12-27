import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../../lib/store";
import { Ingest } from "../../lib/ingest/store";
import {
  SignalWatch,
  watchCommand,
  watchEmployerCommand,
  watchReadCommand,
} from "../../lib/ingest/watch";
import { hiring, savePosting } from "./watch-fixture";

const row = {
  number: "00123456",
  name: "Test Advisory",
  date: "2024-03-01",
  kind: "service",
  url: "https://example.test/service",
  quote: "We offer acquisition search.",
};
const next = {
  ...row,
  kind: "hiring",
  date: "2024-03-02",
  quote: "Analysts maintain target lists.",
};
const grant = { op: "monitor", enabled: true, revision: 0 } as const;
let dir: string, file: string, db: Store, watch: SignalWatch;
function start() {
  db = new Store(join(dir, "workspace.sqlite3"));
  watch = new SignalWatch(new Ingest(db));
}
function feed(...events: unknown[]) {
  writeFileSync(file, events.map((e) => JSON.stringify(e)).join("\n"));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "signal-watch-"));
  file = join(dir, "company-events.jsonl");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-01T12:00:00Z"));
  start();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  db.db.close();
  rmSync(dir, { recursive: true });
});

it("routes a scheduled hiring signal back to one immutable receipt after retries and restart", () => {
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "http://127.0.0.1:4197");
  const ingest = new Ingest(db);
  const run = savePosting(ingest);
  const [doc] = ingest.documents(run);
  feed(row);
  watch.command(grant);
  expect(() => watch.employer(watch.snapshot().signals[0].id)).toThrow(
    /hiring/,
  );
  feed(hiring, hiring);
  advance(10);
  const { signals, status } = watch.snapshot();
  expect(status.scheduled).toBe(1);
  expect(signals).toHaveLength(2);
  const signal = signals[0].id;
  const result = watch.employer(signal);
  expect(result.posting).toMatchObject({
    run,
    revision: 1,
    document: doc.id,
    hash: doc.hash,
    origin: "fixture",
    decision: "hold",
  });
  expect(
    watchEmployerCommand.safeParse({ op: "watchEmployer", signal, run })
      .success,
  ).toBe(false);
  db.db.close();
  start();
  watch.command({ op: "retryWatch" });
  const changes = () => db.one("select total_changes() as count");
  const before = changes();
  expect(watch.employer(signal)).toEqual(result);
  expect(watch.snapshot().signals).toEqual(signals);
  expect(changes()).toEqual(before);
  expect(() => new SignalWatch(new Ingest(db), true).employer(signal)).toThrow(
    /hiring/,
  );
  savePosting(new Ingest(db));
  expect(watch.employer(signal).hold).toMatch(/Multiple receipts/);
});

it("binds a one-time grant to the pending citation and rechecks dismissal", () => {
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "");
  feed(hiring);
  watch.command(grant);
  const signal = watch.snapshot().signals[0].id;
  const cmd = watchReadCommand.parse({
    op: "watchRead",
    signal,
    url: hiring.url,
    allowed: ["posting"],
  });
  expect(watchReadCommand.safeParse({ ...cmd, allowed: [] }).success).toBe(
    false,
  );
  expect(watchReadCommand.safeParse({ ...cmd, config: {} }).success).toBe(
    false,
  );
  expect(() => watch.allowRead({ ...cmd, url: hiring.url + "1" })).toThrow(
    /exact/,
  );
  watch.command({ op: "decide", signal, choice: "dismissed" });
  expect(watch.allowRead(cmd).hold).toMatch(/closed/);
  expect(new Ingest(db).runs()).toHaveLength(0);
});

it("retains one pending read while another run blocks the worker", () => {
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "");
  const url = hiring.url + "1";
  feed({ ...hiring, url });
  watch.command(grant);
  const signal = watch.snapshot().signals[0].id;
  const cmd = watchReadCommand.parse({
    op: "watchRead",
    signal,
    url,
    allowed: ["posting"],
  });
  const ingest = new Ingest(db);
  const other = ingest.start(
    ingest.run(savePosting(ingest)).version,
    ["jobs"],
    false,
    crypto.randomUUID(),
  );
  expect(ingest.run(other).status).toBe("running");
  expect(() => watch.allowRead(cmd)).toThrow(/open run/);
  expect(watch.employer(signal).pending?.url).toBe(url);
  expect(ingest.versions()).toHaveLength(1);
  ingest.control(other, "stop", 1);
  expect(watch.allowRead(cmd).read?.status).toBe("running");
  expect(ingest.versions()).toHaveLength(2);
});

it("does not offer a link to a receipt outside the canvas run history", () => {
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "http://127.0.0.1:4197");
  const ingest = new Ingest(db);
  const { version } = ingest.run(savePosting(ingest));
  feed(hiring);
  watch.command(grant);
  const signal = watch.snapshot().signals[0].id;
  for (let i = 0; i < 100; i++) {
    const run = ingest.start(version, ["jobs"], false, crypto.randomUUID());
    ingest.control(run, "stop", ingest.run(run).epoch);
  }
  expect(watch.employer(signal).hold).toMatch(/outside.*run history/);
});

it("holds a different URL, date or employer name and respects dismissal", () => {
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "http://127.0.0.1:4197");
  feed(
    hiring,
    { ...hiring, url: hiring.url + "0" },
    { ...hiring, date: "2025-01-31" },
    { ...hiring, number: "00123457", name: "Another employer" },
  );
  watch.command(grant);
  const [other, old, query, exact] = watch.snapshot().signals;
  expect(watch.employer(exact.id).hold).toMatch(/No saved page/);
  savePosting(new Ingest(db));
  expect(watch.employer(query.id).hold).toMatch(/No saved page/);
  expect(watch.employer(old.id).hold).toMatch(/posting date/);
  expect(watch.employer(other.id).hold).toMatch(/employer name/);
  watch.command({ op: "decide", signal: exact.id, choice: "dismissed" });
  expect(watch.employer(exact.id).hold).toMatch(/closed/);
});

it.each([
  ["FDE", "Solutions engineer"],
  ["FDE", "FDE"],
])("holds ambiguous roles on one page (%s, %s)", (first, second) => {
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "http://127.0.0.1:4197");
  savePosting(new Ingest(db), [first, second]);
  feed(hiring);
  watch.command(grant);
  expect(watch.employer(watch.snapshot().signals[0].id).hold).toMatch(
    /Multiple jobs/,
  );
});
function advance(seconds: number) {
  vi.setSystemTime(Date.now() + seconds * 1000);
  watch.tick();
}

it("runs after restart without a browser, preserves leading zeroes, and respects pause", () => {
  feed(row);
  watch.tick(true);
  expect(watch.snapshot().status.checked).toBeNull();
  watch.command(grant);
  const first = watch.snapshot().signals[0];
  expect(first.accountId).toBe("GB:00123456");
  expect(first.at).toBe("2026-03-01T12:00:00.000Z");
  expect(first.raw).toBe(JSON.stringify(row));
  db.db.close();
  start();
  feed(row, next, next, { ...row, number: "sc012345" });
  advance(9);
  expect(watch.snapshot().events).toBe(1);
  advance(1);
  expect(watch.snapshot()).toMatchObject({
    events: 3,
    companies: 2,
    status: { scheduled: 1 },
  });
  expect(
    watch.snapshot(undefined, first.accountId).signals.map((s) => s.event),
  ).toEqual([next, row]);
  expect(watch.snapshot().signals.at(-1)).toEqual(first);
  watch.command({ op: "monitor", enabled: false, revision: 1 });
  expect(() => watch.command(grant)).toThrow(/permission/);
  feed({ ...row, date: "2025-01-01" });
  advance(60);
  watch.command({ op: "retryWatch" });
  expect(watch.snapshot().events).toBe(3);
});

it("rolls back the entire failed batch and recovers once with a scheduled retry", () => {
  watch.command(grant);
  expect(watch.snapshot().status.issue).toMatch(/Cannot read/);
  writeFileSync(file, JSON.stringify(row) + "\n{");
  watch.command({ op: "retryWatch" });
  expect(watch.snapshot()).toMatchObject({
    events: 0,
    companies: 0,
    status: { issue: "Line 2: invalid JSON." },
  });
  feed(row, row);
  advance(29);
  expect(watch.snapshot().events).toBe(0);
  advance(1);
  expect(watch.snapshot()).toMatchObject({
    events: 1,
    companies: 1,
    status: { issue: null, scheduled: 1 },
  });
  expect(watch.snapshot().trace[0].value).toMatchObject({
    label: "Recovered",
    added: 1,
  });
  feed(next, { ...row, quote: "Replacement" });
  advance(10);
  expect(watch.snapshot().status.issue).toMatch(/conflicting/);
  expect(watch.snapshot().events).toBe(1);
  feed(row, next);
  watch.command({ op: "retryWatch" });
  watch.command({ op: "retryWatch" });
  expect(watch.snapshot()).toMatchObject({
    events: 2,
    companies: 1,
    status: { issue: null, scheduled: 2 },
  });
  expect(watch.snapshot().trace[0].value.added).toBe(0);
});

it("requires a distinct approval for each finding; replay cannot change or duplicate it", () => {
  feed(row, next);
  watch.command(grant);
  const [first, second] = watch.snapshot().signals;
  const approve = {
    op: "decide",
    signal: first.id,
    choice: "approved",
  } as const;
  const outcome = {
    op: "feedback",
    signal: first.id,
    outcome: "contradicted",
    note: "Role is automated.",
  } as const;
  expect(() => watch.command(outcome)).toThrow(/Approve/);
  expect(() =>
    watch.command({ ...approve, signal: "signal:" + "d".repeat(64) }),
  ).toThrow(/Unknown/);
  watch.command(approve);
  watch.command(outcome);
  const snapshot = watch.snapshot();
  db.db.close();
  start();
  watch.command(approve);
  watch.command(outcome);
  expect(() => watch.command({ ...approve, choice: "dismissed" })).toThrow(
    /conflict/,
  );
  expect(() => watch.command({ ...outcome, note: "Changed" })).toThrow(
    /conflict/,
  );
  expect(watch.snapshot()).toEqual(snapshot);
  watch.command({ ...approve, signal: second.id, choice: "dismissed" });
  expect(() => watch.command({ ...outcome, signal: second.id })).toThrow(
    /Approve/,
  );
  expect(watchCommand.safeParse({ ...outcome, note: "  " }).success).toBe(
    false,
  );
  expect(watchCommand.safeParse({ ...grant, path: "alternate" }).success).toBe(
    false,
  );
  expect(() =>
    db.write("delete from registry_entries where kind='watch-feedback'"),
  ).toThrow(/Immutable/);
});

it.each([
  { number: "1234" },
  { number: "nı012345" },
  { date: "2026-05-01" },
  { quote: " " },
  { url: "javascript:void(0)" },
  { kind: "other" },
])("rejects invalid evidence %o", (change) => {
  feed({ ...row, ...change });
  watch.command(grant);
  expect(watch.snapshot().status.issue).toMatch(/Line 1/);
  expect(watch.snapshot().events).toBe(0);
});
it("refuses oversized input and symlinks", () => {
  writeFileSync(file, Buffer.alloc(512 * 1024 + 1));
  watch.command(grant);
  expect(watch.snapshot().status.issue).toMatch(/512/);
  rmSync(file);
  const other = join(dir, "other");
  writeFileSync(other, JSON.stringify(row));
  symlinkSync(other, file);
  watch.command({ op: "retryWatch" });
  expect(watch.snapshot().events).toBe(0);
});
