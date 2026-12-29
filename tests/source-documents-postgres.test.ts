import { it, vi, expect } from "vitest";
import { withLocalPostgres } from "./local-postgres";
import { migratePostgres } from "../lib/db/migrate";
import { closePostgres, postgresQueryable as db } from "../lib/db/postgres";
import { HostedIngest } from "../lib/ingest/hosted-store";
import { PostgresWorkflowStorage } from "../lib/workflow/postgres";
import { pagesJourney } from "./workflow-operations/source-documents";

it.skipIf(process.env.STUDIO_LOCAL_POSTGRES_TEST !== "1")(
  "local Postgres binds website excerpts to the collecting tenant and original receipt",
  () =>
    withLocalPostgres(async (admin) => {
      try {
        vi.stubEnv("STUDIO_TENANT_ID", "website-review");
        await migratePostgres();
        await admin.query(`
      grant usage on schema public to fixture_writer;
      grant select on workflow_data to fixture_writer;
      grant select,insert on ingest_versions,ingest_documents,ingest_journal,ingest_blobs to fixture_writer;
      grant select,insert,update on ingest_runs,ingest_sources to fixture_writer;
      grant select,insert,update,delete on workflow_graphs,workflow_layouts,
        workflow_runs,workflow_events,workflow_jobs,workflow_holds,workflow_timers,
        workflow_trace,workflow_effects,workflow_outcomes to fixture_writer;
      grant usage on all sequences in schema public to fixture_writer;
    `);
        const ingest = new HostedIngest(db);
        const storage = new PostgresWorkflowStorage(db);
        await storage.loadData();
        const { first, offline, run } = await pagesJourney(storage, ingest);
        vi.stubEnv("STUDIO_TENANT_ID", "other-tenant");
        expect(await ingest.runs(run)).toEqual([]);
        expect(
          await db.many("select id from ingest_documents where run=?", run),
        ).toEqual([]);
        await expect(offline.replay(first.id)).rejects.toThrow("Unknown run");
        vi.stubEnv("STUDIO_TENANT_ID", "website-review");
        expect(await offline.replay(first.id)).toMatchObject({
          status: "same",
        });
      } finally {
        await closePostgres();
        vi.unstubAllEnvs();
      }
    }),
  45000,
);
