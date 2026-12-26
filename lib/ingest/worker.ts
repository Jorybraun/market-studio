import { store } from "../worker";
import { active, Ingest } from "./store";
const state = globalThis as typeof globalThis & {
  ingest?: Ingest;
  ingestJob?: { run: number; abort: AbortController };
};
export const ingest = () => (state.ingest ??= new Ingest(store()));
export function interrupt(run: number) {
  if (state.ingestJob?.run === run) state.ingestJob.abort.abort();
}
export function wakeIngest() {
  if (state.ingestJob) return;
  const s = ingest();
  const next = s.runs().find((r) => active.includes(r.status));
  if (!next) return;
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
