// Run after npm run build. Uses real worker timers, a private sandbox and
// explicit simulated operator commands, never the user's workspace.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";

const dir = mkdtempSync(join(tmpdir(), "studio-eval-"));
const server = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", "0"],
  {
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      STUDIO_DIRECTORY: dir,
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: ["ignore", "pipe", "inherit"],
  },
);
function event(n) {
  const i = n % 4;
  return {
    number: "0012000" + i,
    name: [
      "Fictional Elm",
      "Fictional Cedar",
      "Fictional Oak",
      "Fictional Ash",
    ][i],
    date: "2025-08-" + String(n + 1).padStart(2, "0"),
    kind: ["service", "mandate", "hiring"][n % 3],
    quote: [
      "Buy-side search is offered by our own team.",
      "A past acquisition mandate has closed.",
      "New analyst role announced; duties unspecified.",
    ][n % 3],
    url: "https://example.test/events/" + n,
  };
}
function publish(rows, fail = false) {
  const raw =
    rows.map((row) => JSON.stringify(row)).join("\n") + (fail ? "\n{" : "");
  writeFileSync(join(dir, "next"), raw);
  renameSync(join(dir, "next"), join(dir, "company-events.jsonl"));
  return createHash("sha256").update(raw).digest("hex");
}
try {
  let origin;
  for await (const chunk of server.stdout.iterator({
    destroyOnReturn: false,
  })) {
    origin = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (origin) break;
  }
  assert(origin, "Expected an isolated loopback server");
  async function api(op, body = {}) {
    const res = await fetch(origin + "/api/ingest", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ op, ...body }),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json();
    assert(res.ok, JSON.stringify(data));
    return data;
  }
  const ledger = {
    revision: execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
    scope:
      "Local sandbox, fictional evidence, simulated review. Manual setup excluded. Each scheduled attempt counts once. Rollback at #7 counts as a miss even after recovery.",
    threshold:
      "18 of 20 complete on their own scheduled attempt; no duplicate effects",
    runs: [],
  };
  const rows = [event(0)];
  publish(rows);
  await api("monitor", { enabled: true, revision: 0 });
  const setup = await api("watch");
  assert.equal(setup.events, 1);
  assert.equal(setup.status.scheduled, 0);
  ledger.setup = setup.signals[0];
  for (let n = 1; n <= 20; n++) {
    rows.push(event(n));
    // Re-read all prior events and a duplicate of today's row.
    const digest = publish([...rows, event(n)], n === 7);
    const cutoff = Date.now() + 50000;
    let snapshot;
    do {
      assert(Date.now() < cutoff, "Missed scheduled check " + n);
      await delay(500);
      snapshot = await api("watch");
    } while (snapshot.status.scheduled < n);
    assert.equal(snapshot.status.scheduled, n);
    const receipt = snapshot.trace[0];
    assert.equal(receipt.value.scheduled, n);
    assert.equal(receipt.value.digest, digest);
    assert.equal(!!snapshot.status.issue, n === 7);
    const added = n === 7 ? [] : n === 8 ? [7, 8] : [n];
    assert.equal(snapshot.events, rows.length - Number(n === 7));
    assert.equal(snapshot.companies, Math.min(rows.length, 4));
    assert.equal(receipt.value.added ?? 0, added.length);
    const run = {
      scheduled: n,
      receipt,
      companies: snapshot.companies,
      signals: snapshot.events,
      expected: event(n),
      pass: !snapshot.status.issue,
      completed: [],
    };
    for (const i of added) {
      const expected = event(i);
      const item = snapshot.signals.find((s) => s.event.url === expected.url);
      assert.deepEqual(item.event, expected);
      assert.equal(item.accountId, "GB:" + expected.number);
      assert(item.action && item.at && !item.decision && !item.feedback);
      const signal = item.id;
      const outcome = ["supported", "contradicted", "inconclusive"][i % 3];
      const note = "Simulated review: " + expected.quote;
      for (let attempt = 0; attempt < 2; attempt++) {
        await api("decide", { signal, choice: "approved" });
        await api("feedback", { signal, outcome, note });
      }
      const saved = (await api("watch")).signals.find((s) => s.id === signal);
      assert.equal(saved.decision.value.choice, "approved");
      assert.equal(saved.feedback.value.outcome, outcome);
      assert.equal(saved.feedback.value.note, note);
      run.completed.push({ originalSchedule: i, ...saved });
    }
    ledger.runs.push(run);
    console.error(n, receipt.value.label, added.length, "recorded");
  }
  await api("monitor", { enabled: false, revision: 1 });
  assert.equal((await api("watch")).status.scheduled, 20);
  const db = new DatabaseSync(join(dir, "workspace.sqlite3"), {
    readOnly: true,
  });
  const counts = Object.fromEntries(
    db
      .prepare(
        "select kind,count(*) n from registry_entries where kind like 'watch-%' group by kind",
      )
      .all()
      .map((r) => [r.kind, r.n]),
  );
  db.close();
  assert.equal(counts["watch-company"], 4);
  assert.equal(counts["watch-signal"], 21);
  assert.equal(counts["watch-decision"], 20);
  assert.equal(counts["watch-feedback"], 20);
  ledger.countsIncludingSetup = counts;
  ledger.passed = ledger.runs.filter((r) => r.pass).length;
  assert(ledger.passed >= 18);
  console.log(JSON.stringify(ledger, null, 2));
} finally {
  server.kill();
  rmSync(dir, { recursive: true, force: true });
}
