import { it, vi } from "vitest";
import { withLocalPostgres } from "./local-postgres";
import { migratePostgres } from "../lib/db/migrate";
import { closePostgres, postgresQueryable as db } from "../lib/db/postgres";
import { HostedIngest } from "../lib/ingest/hosted-store";
import { PostgresWorkflowStorage } from "../lib/workflow/postgres";
import {
  checkStartRetry,
  sourceApprovalJourney,
} from "./workflow-operations/source-approval";

it.skipIf(process.env.STUDIO_LOCAL_POSTGRES_TEST !== "1")(
  "local Postgres pins collection to the reviewed content and original grants through manual revisions, retries and replay",
  () =>
    withLocalPostgres(async (admin) => {
      try {
        vi.stubEnv("STUDIO_TENANT_ID", "source-review");
        await migratePostgres();
        await admin.query(`
        grant usage on schema public to fixture_writer;
        grant select on workflow_data, ingest_documents to fixture_writer;
        grant select,insert on ingest_versions,ingest_sources,ingest_journal to fixture_writer;
        grant select,insert,update on ingest_runs to fixture_writer;
        grant select,insert,update,delete on workflow_graphs, workflow_layouts,
          workflow_runs, workflow_events, workflow_jobs, workflow_holds, workflow_timers,
          workflow_trace, workflow_effects, workflow_outcomes to fixture_writer;
        grant usage on all sequences in schema public to fixture_writer;
      `);
        const ingest = new HostedIngest(db);
        const storage = new PostgresWorkflowStorage(db);
        await storage.loadData();
        const { plan } = await sourceApprovalJourney(storage, ingest);
        await checkStartRetry(ingest, plan);
      } finally {
        await closePostgres();
      }
    }),
  45000,
);
