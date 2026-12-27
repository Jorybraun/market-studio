import { store } from "../worker";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Store } from "../store";
import { active, Ingest } from "./store";
import { GraphRunner } from "./graph-runner";
import { SignalWatch } from "./watch";
const state = globalThis as typeof globalThis & {
  ingest?: Ingest;
  flows?: GraphRunner;
  advancingGraph?: boolean;
  ingestJob?: { run: number; abort: AbortController };
  watch?: SignalWatch;
  sandbox?: SignalWatch;
  watchTimer?: NodeJS.Timeout;
};
export const ingest = () => (state.ingest ??= new Ingest(store()));
export const signalWatch = () => (state.watch ??= new SignalWatch(ingest()));
const sandboxPath = () =>
  resolve(process.env.STUDIO_DIRECTORY || ".studio", "sandbox.sqlite3");
export function sandboxWatch() {
  return (state.sandbox ??= new SignalWatch(
    new Ingest(new Store(sandboxPath())),
    true,
  ));
}

export function wakeWatch() {
  if (state.watchTimer) return;
  const check = () => {
    try {
      signalWatch().tick();
    } catch {
      console.error("Signal watch unavailable. Check workspace storage.");
    }
    try {
      if (state.sandbox || existsSync(sandboxPath())) sandboxWatch().tick();
    } catch {
      console.error("Sandbox unavailable. Check workspace storage.");
    }
  };
  state.watchTimer = setInterval(check, 1000).unref();
  check();
}
export function interrupt(run: number) {
  if (state.ingestJob?.run === run) state.ingestJob.abort.abort();
}
export function flows() {
  if (!state.flows) {
    const runner = new GraphRunner(ingest());
    runner.recover();
    state.flows = runner;
  }
  return state.flows;
}
export function wakeIngest() {
  if (state.ingestJob || state.advancingGraph) return;
  const s = ingest();
  const next = s.runs().find((r) => active.includes(r.status));
  if (!next) {
    const runner = flows();
    if (!runner.pending()) return;
    state.advancingGraph = true;
    runner
      .advance()
      .then(() => setTimeout(wakeIngest, 1))
      .catch(() =>
        console.error("Workflow interrupted. Check workspace storage."),
      )
      .finally(() => {
        state.advancingGraph = false;
      });
    return;
  }
  const job = (state.ingestJob = {
    run: next.id,
    abort: new AbortController(),
  });
  s.drive(next.id, job.abort.signal)
    .catch(() => {
      s.s.write(
        "update ingest_runs set status='paused',epoch=epoch+1 where id=? and status in ('running','stepping')",
        next.id,
      );
      s.event(next.id, null, "Saving failed", {
        action: "Check storage, then resume or stop.",
      });
    })
    .finally(() => {
      state.ingestJob = undefined;
      setTimeout(wakeIngest, 10);
    });
}
