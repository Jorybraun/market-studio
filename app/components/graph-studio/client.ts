import type { Command } from "./model";

type Body<C> = C extends unknown ? Omit<C, "workspace"> : never;

function workspaceId() {
  const key = "graph-studio-workspace";
  // A shared link opens the sender's workspace instead of an empty one.
  const shared = new URLSearchParams(location.search).get("workspace");
  if (shared && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(shared)) {
    localStorage.setItem(key, shared);
    return shared;
  }
  const known = localStorage.getItem(key);
  if (known) return known;
  const id = crypto.randomUUID();
  localStorage.setItem(key, id);
  return id;
}

export async function send<T>(body: Body<Command>): Promise<T> {
  const response = await fetch("/api/workflow", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      // The private gateway rewrites Origin. See app/api/guard.ts.
      "x-studio-origin": encodeURIComponent(location.origin),
    },
    body: JSON.stringify({ ...body, workspace: workspaceId() }),
  }).catch(() => {
    throw new Error("The server did not respond. Try again.");
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result)
    throw new Error(result?.error ?? "The server could not do that.");
  return result as T;
}

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "Something went wrong.";
