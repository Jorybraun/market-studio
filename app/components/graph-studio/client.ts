import type { Command } from "./model";

type Body<C> = C extends unknown ? Omit<C, "workspace"> : never;

function workspaceId() {
  const key = "graph-studio-workspace";
  const known = localStorage.getItem(key);
  if (known) return known;
  const id = crypto.randomUUID();
  localStorage.setItem(key, id);
  return id;
}

export async function send<T>(body: Body<Command>): Promise<T> {
  const response = await fetch("/graph-studio/fixture", {
    method: "POST",
    headers: { "content-type": "application/json" },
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
