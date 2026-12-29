import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { expect, it } from "vitest";
import { listHostedMigrations } from "../lib/db/migrate";

it("resolves hosted migrations without a cwd migrations directory", () => {
  const files = readdirSync("migrations")
    .filter((name) => /^\d+_.*\.sql$/.test(name))
    .sort();
  const embedded = listHostedMigrations();
  expect(embedded.map((migration) => migration.name)).toEqual(files);
  expect(embedded.map((migration) => migration.sql)).toEqual(
    files.map((name) => readFileSync(join("migrations", name), "utf8")),
  );

  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "studio-migrate-"));
  process.chdir(dir);
  try {
    const migrations = listHostedMigrations();
    expect(migrations.length).toBeGreaterThan(0);
    expect(migrations[0]?.sql).toContain(
      "create table if not exists studio_migrations",
    );
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
});

async function smoke(options: {
  saved?: boolean;
  status?: number;
  unavailable?: boolean;
  configured?: boolean;
  legacy?: boolean;
  requirePlanning?: boolean;
}) {
  const requests: {
    path?: string;
    method?: string;
    op?: string;
    validWorkspace?: boolean;
    protected: boolean;
  }[] = [];
  const server = createServer(async (req, res) => {
    let payload = "";
    for await (const chunk of req) payload += chunk;
    const data = payload && JSON.parse(payload);
    requests.push({
      path: req.url,
      method: req.method,
      op: data?.op,
      validWorkspace:
        typeof data?.workspace === "string" &&
        /^[a-f0-9-]{36}$/.test(data.workspace),
      protected:
        req.headers.origin === "http://" + req.headers.host &&
        req.headers["sec-fetch-site"] === "same-origin" &&
        req.headers.authorization === "Bearer " + "a".repeat(32) &&
        req.headers["x-vercel-protection-bypass"] === "test-bypass-secret",
    });
    if (req.url === "/graph-studio") {
      res.writeHead(options.status ?? 200, {
        "content-type": "text/html",
        location: "/login",
      });
      res.end("<title>Market Studio · Graphs</title>");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        graphs: options.saved
          ? [{ definition: { id: "private-graph" }, revision: 1 }]
          : [],
        runs: [],
        catalog: [{ id: "agent", revision: 4 }],
        models: options.configured ? ["specialist"] : [],
        grants: options.configured ? [{ id: "model.call", ready: true }] : [],
        ...(!options.legacy && {
          planningUnavailable: options.unavailable
            ? "private configuration"
            : null,
        }),
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No local port");
    const child = spawn(process.execPath, ["scripts/smoke.mjs"], {
      cwd: process.cwd(),
      env: {
        NODE_ENV: "test",
        STUDIO_SMOKE_URL: "http://127.0.0.1:" + address.port,
        STUDIO_ACCESS_TOKEN: "a".repeat(32),
        VERCEL_AUTOMATION_BYPASS_SECRET: "test-bypass-secret",
        STUDIO_SMOKE_REQUIRE_PLANNING: options.requirePlanning ? "1" : "0",
      },
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => {
        output += String(chunk);
      });
    const [code] = await once(child, "close");
    return { code, output, requests };
  } finally {
    server.close();
  }
}

it("smoke client sends the Vercel protection bypass header when set", async () => {
  const { code, requests } = await smoke({});
  expect(code).toBe(0);
  expect(requests).toEqual([
    expect.objectContaining({
      path: "/graph-studio",
      method: "GET",
      protected: true,
    }),
    {
      path: "/api/workflow",
      method: "POST",
      op: "open",
      validWorkspace: true,
      protected: true,
    },
  ]);
});

it("opens an occupied workspace without starting its first graph or logging records", async () => {
  const { code, requests, output } = await smoke({ saved: true });
  expect(code).toBe(0);
  expect(requests.map((r) => r.op)).toEqual([undefined, "open"]);
  expect(output).not.toContain("private-graph");
});

it.each([302, 401, 500])(
  "stops at HTTP %i before calling the workspace",
  async (status) => {
    const { code, requests, output } = await smoke({ status });
    expect(code).not.toBe(0);
    expect(requests).toHaveLength(1);
    expect(output).toContain("HTTP " + status);
  },
);

it("reports an unavailable planner without a model request", async () => {
  const { code, requests, output } = await smoke({
    configured: true,
    unavailable: true,
    requirePlanning: true,
  });
  expect(code).not.toBe(0);
  expect(requests.map((r) => r.op)).toEqual([undefined, "open"]);
  expect(output).toContain("planning is unavailable");
  expect(output).not.toContain("private configuration");
});

it("requires an explicit planning signal even when specialists are configured", async () => {
  const options = { configured: true, requirePlanning: true };
  const legacy = await smoke({ ...options, legacy: true });
  expect(legacy.code).not.toBe(0);
  const current = await smoke(options);
  expect(current.code).toBe(0);
  expect(current.requests.map((r) => r.op)).toEqual([undefined, "open"]);
  expect(JSON.parse(current.output)).toEqual({
    studio: "open",
    planning: "configured",
    modelCalls: 0,
    startedRuns: 0,
  });
});
