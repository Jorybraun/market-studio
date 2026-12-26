import { useState, useSyncExternalStore } from "react";
import { z } from "zod";
import type { Packet } from "../../research/packet";

const correction = z.object({
  kind: z.literal("correction"),
  claimId: z.string(),
  result: z.enum(["supported", "contradicted", "unknown"]),
  reason: z.string().trim().min(1).max(500),
  supersedes: z.uuid().nullable(),
});
const action = z.discriminatedUnion("kind", [
  correction,
  z.object({ kind: z.literal("review") }),
]);
const entry = z.object({
  id: z.uuid(),
  revision: z.string(),
  accountId: z.string(),
  at: z.iso.datetime(),
  operator: z.literal("Local operator"),
  action,
});
type Entry = z.infer<typeof entry>;
type Action = Entry["action"];

function validate(raw: string, packet: Packet, revision: string) {
  const history = entry.array().parse(JSON.parse(raw));
  const ids = new Set<string>();
  const latest = new Map<string, string>();
  for (const item of history) {
    if (
      item.revision !== revision ||
      item.accountId !== packet.member.id ||
      ids.has(item.id)
    )
      throw Error("Wrong packet");
    ids.add(item.id);
    const change = item.action;
    if (change.kind === "correction") {
      if (
        !packet.facts.some((f) => f.claimId === change.claimId) ||
        (latest.get(change.claimId) ?? null) !== change.supersedes
      )
        throw Error("Invalid correction");
      latest.set(change.claimId, item.id);
    }
  }
  return history;
}

function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh);
  window.addEventListener("research-update", refresh);
  return () => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener("research-update", refresh);
  };
}

export function useJournal(packet: Packet, revision: string) {
  const key = "research:" + revision + ":" + packet.member.id;
  const [failedKey, setFailedKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [replay, setReplay] = useState<Entry[] | null>(null);
  const [through, setThrough] = useState(0);
  function read() {
    try {
      return localStorage.getItem(key) ?? "[]";
    } catch {
      return "";
    }
  }
  const raw = useSyncExternalStore(subscribe, read, () => null);
  let history: Entry[] = [];
  let error =
    failedKey === key
      ? "Could not save. Check browser storage and reload the latest history before retrying."
      : "";
  try {
    if (raw !== null) history = validate(raw, packet, revision);
  } catch {
    error =
      "Local history unavailable. Restore browser storage or reload to retry.";
  }
  const events = replay ? replay.slice(0, through) : history;
  const writable = !error && raw !== null && !replay && !saving;

  async function append(action: Action) {
    if (!writable) return false;
    setSaving(true);
    try {
      const item: Entry = {
        id: crypto.randomUUID(),
        at: new Date().toISOString(),
        operator: "Local operator",
        accountId: packet.member.id,
        revision,
        action,
      };
      await navigator.locks.request(key, () => {
        const current = read();
        if (current !== raw) throw Error("Stale history");
        const next = JSON.stringify([...history, item]);
        validate(next, packet, revision);
        localStorage.setItem(key, next);
        window.dispatchEvent(new Event("research-update"));
      });
      return true;
    } catch {
      setFailedKey(key);
      return false;
    } finally {
      setSaving(false);
    }
  }
  function correct(
    claimId: string,
    result: z.infer<typeof correction>["result"],
    reason: string,
  ) {
    const prior = history.findLast(
      ({ action }) =>
        action.kind === "correction" && action.claimId === claimId,
    );
    return append({
      kind: "correction",
      claimId,
      result,
      reason,
      supersedes: prior?.id ?? null,
    });
  }
  function toggleReplay() {
    setThrough(history.length);
    setReplay(replay ? null : history);
  }
  return {
    events,
    replay,
    setThrough,
    toggleReplay,
    correct,
    review: () => append({ kind: "review" }),
    reviewed: events.at(-1)?.action.kind === "review",
    writable,
    error,
    saving,
    ready: raw !== null,
  };
}
export type Journal = ReturnType<typeof useJournal>;
