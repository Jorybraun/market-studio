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

it("smoke client sends the Vercel protection bypass header when set", async () => {
  const seen: NodeJS.Dict<string | string[]>[] = [];
  const server = createServer((req, res) => {
    seen.push(req.headers);
    if (req.url === "/graph-studio") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("ok");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ graphs: [] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Smoke test server did not bind a port");

  const child = spawn(process.execPath, ["scripts/smoke.mjs"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      STUDIO_SMOKE_URL: "http://127.0.0.1:" + address.port,
      STUDIO_ACCESS_TOKEN: "a".repeat(32),
      VERCEL_AUTOMATION_BYPASS_SECRET: "test-bypass-secret",
    },
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });
  const [code] = (await once(child, "exit")) as [number | null];
  server.close();
  await once(server, "close");

  expect(seen.length).toBeGreaterThan(0);
  for (const headers of seen) {
    expect(headers["x-vercel-protection-bypass"]).toBe("test-bypass-secret");
    expect(headers["x-vercel-set-bypass-cookie"]).toBe("true");
  }
  expect(code).not.toBe(0);
  expect(stderr).toMatch(/No saved graph/);
});
