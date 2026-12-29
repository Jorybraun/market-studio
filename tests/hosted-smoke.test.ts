import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { withLocalPostgres } from "./local-postgres";
import { listHostedMigrations } from "../lib/db/migrate";

// Only run after the production build, on a private temporary cluster.
// The app gets a read-only role. The schema owner is for startup migrations.
it.skipIf(process.env.STUDIO_LOCAL_RELEASE_TEST !== "1")(
  "the production build opens a protected empty tenant and leaves runs and model reservations empty",
  () =>
    withLocalPostgres(async (admin, env) => {
      await admin.query(`
      grant usage on schema public to fixture_writer;
      alter default privileges in schema public grant select on tables to fixture_writer
    `);
      const token = randomUUID();
      const app = spawn(
        process.execPath,
        [
          "node_modules/next/dist/bin/next",
          "start",
          "-H",
          "127.0.0.1",
          "-p",
          "0",
        ],
        {
          env: {
            ...env,
            NODE_ENV: "production",
            NEXT_TELEMETRY_DISABLED: "1",
            STUDIO_HOSTED: "1",
            STUDIO_ACCESS_TOKEN: token,
            STUDIO_TENANT_ID: "release-check",
            DATABASE_URL: process.env.DATABASE_URL,
            STUDIO_SPEND_CAP_USD: "0",
            AI_GATEWAY_API_KEY: "",
            VERCEL_OIDC_TOKEN: "",
            STUDIO_AGENT_API_KEY: "",
            COMPANIES_HOUSE_KEY: "",
            NO_COLOR: "1",
          },
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      const closed = once(app, "close");
      try {
        let output = "";
        let origin = "";
        app.stdout.on("data", (chunk) => {
          output += String(chunk);
          origin ||= output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0] ?? "";
        });
        await expect.poll(() => origin, { timeout: 15000 }).toBeTruthy();
        const anonymous = await fetch(origin + "/api/workflow", {
          method: "POST",
          redirect: "manual",
          signal: AbortSignal.timeout(15000),
        });
        expect(anonymous.status).toBe(401);
        const { stdout } = await promisify(execFile)(
          process.execPath,
          ["scripts/smoke.mjs"],
          {
            env: {
              NODE_ENV: "test",
              STUDIO_SMOKE_URL: origin,
              STUDIO_ACCESS_TOKEN: token,
            },
            timeout: 30000,
          },
        );
        expect(JSON.parse(stdout)).toEqual({
          studio: "open",
          planning: "unavailable",
          modelCalls: 0,
          startedRuns: 0,
        });
        const versions = await admin.query(
          "select version from studio_migrations order by version",
        );
        expect(versions.rows.map((r) => r.version)).toEqual(
          listHostedMigrations().map((m) => m.version),
        );
        const role = await admin.query(`
          select tableowner = 'fixture_writer' as owner,
                 has_table_privilege('fixture_writer', 'workflow_runs', 'INSERT') as writable
          from pg_tables where schemaname='public' and tablename='workflow_runs'
        `);
        expect(role.rows).toEqual([{ owner: false, writable: false }]);
        for (const table of [
          "workflow_graphs",
          "workflow_graph_drafts",
          "workflow_runs",
          "workflow_jobs",
          "workflow_builder_calls",
          "workflow_effects",
          "studio_spend",
          "ingest_runs",
        ]) {
          expect(
            (await admin.query("select 1 from " + table + " limit 1")).rowCount,
          ).toBe(0);
        }
      } finally {
        app.kill("SIGTERM");
        const timer = setTimeout(() => app.kill("SIGKILL"), 5000);
        try {
          await closed;
        } finally {
          clearTimeout(timer);
        }
      }
    }),
  90000,
);
