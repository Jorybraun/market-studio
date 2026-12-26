import { Store } from "./store";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
const state = globalThis as typeof globalThis & {
  discovery?: Store;
  busyDiscovery?: boolean;
};
export function store() {
  if (!state.discovery) {
    const dir = resolve(process.env.STUDIO_DIRECTORY || ".studio");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    state.discovery = new Store(resolve(dir, "workspace.sqlite3"));
  }
  return state.discovery;
}
export function wake() {
  if (state.busyDiscovery) return;
  state.busyDiscovery = true;
  async function drain() {
    const s = store();
    const job = s.one<{ id: number }>(
      "select id from runs where status in ('running','stepping')",
    );
    if (!job) {
      state.busyDiscovery = false;
      return;
    }
    try {
      await s.advance(job.id);
    } catch {
      s.tx(() => {
        s.write(
          "update runs set status='paused',epoch=epoch+1 where id=?",
          job.id,
        );
        s.event(job.id, "Batch rolled back", {
          action: "Check storage, then resume or stop.",
        });
      });
    }
    setTimeout(tick, 60);
  }
  function tick() {
    drain().catch(() => {
      state.busyDiscovery = false;
      console.error(
        "Discovery worker stopped: check workspace storage before restarting.",
      );
    });
  }
  setTimeout(tick, 10);
}
