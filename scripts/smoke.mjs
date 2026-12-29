#!/usr/bin/env node
import { randomUUID } from "node:crypto";

const token = process.env.STUDIO_ACCESS_TOKEN || "";
const url = process.env.STUDIO_SMOKE_URL || "";
const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET || "";

async function check() {
  if (!url || token.length < 32)
    throw Error("Set STUDIO_SMOKE_URL and STUDIO_ACCESS_TOKEN.");
  const base = new URL(url);
  const local = ["127.0.0.1", "localhost"].includes(base.hostname);
  if (
    base.username ||
    base.password ||
    base.pathname !== "/" ||
    base.search ||
    base.hash ||
    (base.protocol !== "https:" && !(local && base.protocol === "http:"))
  )
    throw Error("Expected the HTTPS deployment origin or local loopback.");

  // Never follow login or cross-origin redirects with credentials.
  const request = async (path, data) => {
    const response = await fetch(new URL(path, base), {
      redirect: "manual",
      signal: AbortSignal.timeout(30000),
      headers: {
        authorization: "Bearer " + token,
        ...(local && { origin: base.origin, "sec-fetch-site": "same-origin" }),
        ...(bypass && { "x-vercel-protection-bypass": bypass }),
        ...(data && { "content-type": "application/json" }),
      },
      ...(data && { method: "POST", body: JSON.stringify(data) }),
    });
    if (!response.ok) throw Error(path + " returned HTTP " + response.status);
    return response;
  };
  const page = await request("/graph-studio");
  if (
    !page.headers.get("content-type")?.includes("text/html") ||
    !(await page.text()).includes("Market Studio")
  )
    throw Error("Graph Studio page was not served.");

  // 'open' is a read. Never start an arbitrary operator graph as a smoke test.
  const response = await request("/api/workflow", {
    op: "open",
    workspace: randomUUID(),
  });
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw Error("Expected the Studio API.");
  const state = await response.json();
  if (
    !Array.isArray(state?.graphs) ||
    !Array.isArray(state.runs) ||
    !Array.isArray(state.catalog) ||
    !state.catalog.some(
      (entry) => entry?.id === "agent" && entry.revision === 4,
    )
  )
    throw Error("Expected a Studio workspace with editable Eve cards.");

  const ready =
    state.planningUnavailable === null &&
    Array.isArray(state.models) &&
    state.models.length > 0 &&
    Array.isArray(state.grants) &&
    state.grants.some(
      (grant) => grant?.id === "model.call" && grant.ready === true,
    );
  console.log(
    JSON.stringify({
      studio: "open",
      planning: ready ? "configured" : "unavailable",
      modelCalls: 0,
      startedRuns: 0,
    }),
  );
  if (process.env.STUDIO_SMOKE_REQUIRE_PLANNING === "1" && !ready)
    throw Error(
      "Eve planning is unavailable. Check Gateway, pricing and spend limits.",
    );
}

check().catch((error) => {
  // Do not include payloads, response bodies, URLs or credentials in CI logs.
  console.error(
    error instanceof TypeError || error instanceof SyntaxError
      ? "Could not read the Studio deployment."
      : error.message,
  );
  process.exitCode = 1;
});
