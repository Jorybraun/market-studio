#!/usr/bin/env node
const base = (process.env.STUDIO_SMOKE_URL || "").replace(/\/+$/, "");
const token = process.env.STUDIO_ACCESS_TOKEN || "";
if (!base || token.length < 32) {
  console.error("Set STUDIO_SMOKE_URL and STUDIO_ACCESS_TOKEN.");
  process.exit(1);
}

const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET || "";
const protection = bypass
  ? {
      "x-vercel-protection-bypass": bypass,
      "x-vercel-set-bypass-cookie": "true",
    }
  : {};

const headers = {
  authorization: "Bearer " + token,
  "content-type": "application/json",
  origin: base,
  "sec-fetch-site": "same-origin",
  ...protection,
};

async function call(op, body = {}) {
  const payload = JSON.stringify({ op, workspace: "smoke", ...body });
  const response = await fetch(base + "/api/workflow", {
    method: "POST",
    headers: {
      ...headers,
      "content-length": String(Buffer.byteLength(payload)),
    },
    body: payload,
  });
  const json = await response.json().catch(() => null);
  if (!response.ok)
    throw Error(json?.error || "HTTP " + response.status + " for " + op);
  return json;
}

const page = await fetch(base + "/graph-studio", {
  headers: { authorization: "Bearer " + token, ...protection },
  redirect: "manual",
});
if (page.status === 401 || page.status === 307 || page.status === 302)
  throw Error("UI is not reachable with STUDIO_ACCESS_TOKEN");

const workspace = await call("open");
const graph = workspace.graphs?.[0];
if (!graph) throw Error("No saved graph on the deployment");

const started = await call("start", {
  requestId: crypto.randomUUID(),
  graph: graph.definition.id,
  revision: graph.revision,
  event: "manual",
  inputs: {},
  grants: [],
});

let snapshot = started;
for (let i = 0; i < 40; i++) {
  snapshot = await call("snapshot", { run: started.id });
  if (
    ["complete", "failed", "held", "blocked", "cancelled"].includes(
      snapshot.state,
    )
  )
    break;
  await new Promise((resolve) => setTimeout(resolve, 500));
}

console.log(
  JSON.stringify(
    {
      graph: graph.definition.id,
      run: snapshot.id,
      state: snapshot.state,
    },
    null,
    2,
  ),
);
if (snapshot.state === "failed") process.exit(1);
