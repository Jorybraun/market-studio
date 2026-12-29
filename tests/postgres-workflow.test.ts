import { expect, it, vi } from "vitest";
import { withLocalPostgres } from "./local-postgres";
import { migratePostgres } from "../lib/db/migrate";
import { postgresQueryable, closePostgres } from "../lib/db/postgres";
import { PostgresWorkflowStorage } from "../lib/workflow/postgres";

it.skipIf(process.env.STUDIO_LOCAL_POSTGRES_TEST !== "1")(
  "postgres workflow storage lists graphs after migrate",
  () =>
    withLocalPostgres(async (admin) => {
      vi.stubEnv("STUDIO_TENANT_ID", "test-tenant");
      vi.stubEnv("STUDIO_HOSTED", "1");
      try {
        await migratePostgres();
        await admin.query(`
        grant usage on schema public to fixture_writer;
        grant select on workflow_graphs, workflow_data to fixture_writer
      `);
        const storage = new PostgresWorkflowStorage(postgresQueryable);
        expect(await storage.loadData()).toEqual([]);
        expect(await storage.graphs()).toEqual([]);
        expect(
          await postgresQueryable.one(
            "select row_security_active('workflow_graphs') as protected",
          ),
        ).toEqual({ protected: true });
      } finally {
        await closePostgres();
      }
    }),
  30000,
);
