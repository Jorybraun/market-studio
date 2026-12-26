import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../../lib/store";
import { Ingest } from "../../lib/ingest/store";
import {
  SignalWatch,
  sandboxCommand,
  watchCommand,
} from "../../lib/ingest/watch";

let dir: string, db: Store, watch: SignalWatch, signal: string;
const monitor = { op: "monitor", enabled: true, revision: 0 } as const;
function open() {
  db = new Store(join(dir, "sandbox.sqlite3"));
  watch = new SignalWatch(new Ingest(db), true);
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "studio-sandbox-"));
  open();
  watch.command(monitor);
  signal = watch.snapshot().signals[0].id;
});
afterEach(() => {
  vi.unstubAllEnvs();
  db.db.close();
  rmSync(dir, { recursive: true });
});
const research = () =>
  watch.command({ op: "decide", choice: "approved", signal });
const feedback = (outcome: "supported" | "inconclusive" | "contradicted") =>
  watch.command({ op: "feedback", outcome, note: "Reviewed quote.", signal });
const approve = () =>
  watch.command({ op: "reviewOutbound", choice: "approved", signal });
const simulate = () => watch.command({ op: "simulate", signal });
const saved = () => watch.snapshot().signals[0].outbound!;

it("requires two independent decisions and journals one linked outcome across restarts", () => {
  const row = watch.snapshot().signals[0];
  const proposal = saved().proposal!;
  expect(proposal.value).toMatchObject({
    signal,
    evidence: row.hash,
    accountId: row.accountId,
  });
  expect(proposal.value.message).toContain(row.event.quote);
  expect(approve).toThrow(/research action/);
  research();
  expect(approve).toThrow(/supported/);
  expect(simulate).toThrow(/supported/);
  feedback("supported");
  expect(simulate).toThrow(/separately/);
  approve();
  expect(saved().result).toBeUndefined();
  simulate();
  const initial = saved();
  expect(initial.review?.value).toEqual({
    operator: "Local operator",
    proposal: proposal.id,
    choice: "approved",
  });
  expect(initial.result?.value).toMatchObject({
    review: initial.review!.id,
    sent: false,
  });
  db.db.close();
  open();
  watch.command({ op: "retryWatch" });
  research();
  feedback("supported");
  approve();
  simulate();
  expect(saved()).toEqual(initial);
  expect(
    db.one(
      "select count(*) n from registry_entries where kind like 'sandbox-%'",
    ),
  ).toEqual({ n: 3 });
});

it.each(["contradicted", "inconclusive"] as const)(
  "blocks %s findings",
  (finding) => {
    research();
    feedback(finding);
    expect(approve).toThrow(/supported/);
    expect(simulate).toThrow(/supported/);
    expect(saved().review).toBeUndefined();
  },
);

it("does not allow a rejection to be overwritten by a stale approval", () => {
  research();
  feedback("supported");
  watch.command({ op: "reviewOutbound", choice: "rejected", signal });
  expect(approve).toThrow(/conflict/);
  expect(simulate).toThrow(/separately/);
  expect(saved().result).toBeUndefined();
});

it("never uses workspace input or accepts a caller-supplied reviewer, message, recipient or outcome", () => {
  const workspace = new Store(join(dir, "workspace.sqlite3"));
  const local = new SignalWatch(new Ingest(workspace));
  const { event } = watch.snapshot().signals[0];
  writeFileSync(join(dir, "company-events.jsonl"), JSON.stringify(event));
  local.command(monitor);
  const row = local.snapshot().signals[0];
  expect(row.id).not.toEqual(signal);
  expect(row.outbound).toBeUndefined();
  expect(() => watch.command({ op: "simulate", signal: row.id })).toThrow(
    /Unknown/,
  );
  const command = { op: "simulate", signal };
  expect(watchCommand.safeParse(command).success).toBe(false);
  for (const key of ["reviewer", "message", "recipient", "outcome"]) {
    expect(
      sandboxCommand.safeParse({
        op: "sandbox",
        command: { ...command, [key]: "fake" },
      }).success,
    ).toBe(false);
  }
  workspace.db.close();
});
