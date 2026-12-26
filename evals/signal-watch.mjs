// Real Studio timers, a fresh local workspace and simulated reviewer inputs.
// Only Studio creates evidence, proposals, decisions and simulated outcomes.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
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
      STUDIO_SANDBOX_DRILL: "1",
      STUDIO_SANDBOX_SIMULATED_REVIEWER: "1",
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: ["ignore", "pipe", "inherit"],
  },
);
const ledger = {
  revision: execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim(),
  scope:
    "Local Studio sandbox. Fictional signals, simulated reviewer (no human reviews), simulated outcomes, nothing sent. Manual setup excluded.",
  threshold:
    "At least 18 of 20 complete on the original scheduled attempt. Count the malformed batch at #7 as a miss even after recovery. No duplicates.",
  runs: [],
};
try {
  let origin;
  for await (const chunk of server.stdout.iterator({
    destroyOnReturn: false,
  })) {
    origin = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (origin) break;
  }
  assert(origin, "Expected an isolated loopback server");
  async function api(op, body = {}, blocked) {
    const res = await fetch(origin + "/api/ingest", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ op: "sandbox", command: { op, ...body } }),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json();
    if (blocked) {
      assert.equal(res.status, 400);
      assert.match(data.error, blocked);
      return data.error;
    }
    assert(res.ok, JSON.stringify(data));
    return data;
  }
  const find = async (signal) =>
    (await api("watch")).signals.find((s) => s.id === signal);
  async function review(item, choice) {
    const signal = item.id;
    const proposal = item.outbound.proposal;
    assert(
      !item.decision &&
        !item.feedback &&
        !item.outbound.review &&
        !item.outbound.result,
    );
    assert.deepEqual(JSON.parse(item.raw), item.event);
    assert.equal(
      item.hash,
      createHash("sha256").update(item.raw).digest("hex"),
    );
    assert.equal(proposal.value.signal, signal);
    assert.equal(proposal.value.accountId, item.accountId);
    assert.equal(proposal.value.evidence, item.hash);
    assert(proposal.value.message.includes(item.event.quote));
    const research = { signal, choice: "approved" };
    const finding = {
      signal,
      outcome: "supported",
      note: "Simulated review: " + item.event.quote,
    };
    const decision = { signal, choice };
    await api("decide", research);
    const researchOnly = await api(
      "reviewOutbound",
      decision,
      /supported research/,
    );
    await api("feedback", finding);
    const beforeApproval = await api("simulate", { signal }, /separately/);
    await api("reviewOutbound", decision);
    const reviewed = await find(signal);
    assert.equal(reviewed.outbound.review.value.choice, choice);
    assert.equal(reviewed.outbound.review.value.proposal, proposal.id);
    for (const stage of [
      reviewed.decision,
      reviewed.feedback,
      reviewed.outbound.review,
    ])
      assert.equal(stage.value.operator, "Simulated reviewer");
    assert(!reviewed.outbound.result);
    if (choice === "rejected") {
      const rejected = await api("simulate", { signal }, /separately/);
      const conflict = await api(
        "reviewOutbound",
        { signal, choice: "approved" },
        /conflict/,
      );
      assert.deepEqual(await find(signal), reviewed);
      return { reviewed, researchOnly, beforeApproval, rejected, conflict };
    }
    await api("simulate", { signal });
    const saved = await find(signal);
    const result = saved.outbound.result;
    assert.equal(result.value.review, reviewed.outbound.review.id);
    assert(result.value.outcome);
    assert.equal(result.value.sent, false);
    await api("decide", research);
    await api("feedback", finding);
    await api("reviewOutbound", decision);
    await api("simulate", { signal });
    assert.deepEqual(await find(signal), saved);
    return { saved, researchOnly, beforeApproval, replayIdentical: true };
  }
  await api("monitor", { enabled: true, revision: 0 });
  const setup = await api("watch");
  assert.equal(setup.events, 1);
  assert.equal(setup.status.scheduled, 0);
  ledger.control = await review(setup.signals[0], "rejected");
  for (let n = 1; n <= 20; n++) {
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
    assert.equal(
      receipt.value.label,
      n === 7 ? "Read failed" : n === 8 ? "Recovered" : "Feed checked",
    );
    if (n === 7) assert.match(snapshot.status.issue, /invalid JSON/);
    else assert.equal(snapshot.status.issue, null);
    const added = n === 7 ? [] : n === 8 ? [7, 8] : [n];
    assert.equal(snapshot.events, n + 1 - Number(n === 7));
    assert.equal(receipt.value.added ?? 0, added.length);
    const run = {
      scheduled: n,
      receipt,
      signals: snapshot.events,
      completed: [],
    };
    for (const i of added) {
      const item = snapshot.signals.find(
        (s) => s.event.url === "https://example.test/events/" + i,
      );
      assert(item);
      assert.equal(item.accountId, "GB:0012000" + (i % 4));
      run.completed.push({
        originalSchedule: i,
        ...(await review(item, "approved")),
      });
    }
    assert.equal((await api("watch")).status.scheduled, n);
    run.pass = run.completed.some(
      (c) => c.originalSchedule === n && c.saved.outbound.result,
    );
    ledger.runs.push(run);
    console.error(n, receipt.value.label, added.length, "recorded");
  }
  const final = await api("watch");
  assert.equal(final.status.enabled, 0);
  assert.equal(final.status.scheduled, 20);
  for (const run of ledger.runs)
    for (const { saved } of run.completed)
      assert.deepEqual(
        final.signals.find((s) => s.id === saved.id),
        saved,
      );
  const db = new DatabaseSync(join(dir, "sandbox.sqlite3"), { readOnly: true });
  ledger.countsIncludingControl = Object.fromEntries(
    db
      .prepare("select kind,count(*) n from registry_entries group by kind")
      .all()
      .map((r) => [r.kind, r.n]),
  );
  db.close();
  assert.deepEqual(ledger.countsIncludingControl, {
    "watch-company": 4,
    "watch-signal": 21,
    "watch-decision": 21,
    "watch-feedback": 21,
    "watch-check": 22,
    "sandbox-proposal": 21,
    "sandbox-review": 21,
    "sandbox-result": 20,
  });
  const workspace = new DatabaseSync(join(dir, "workspace.sqlite3"), {
    readOnly: true,
  });
  assert.equal(
    workspace.prepare("select count(*) n from registry_entries").get().n,
    0,
  );
  workspace.close();
  ledger.passed = ledger.runs.filter((r) => r.pass).length;
  assert.equal(ledger.passed, 19);
  console.log(JSON.stringify(ledger, null, 2));
} finally {
  server.kill();
  rmSync(dir, { recursive: true, force: true });
}
