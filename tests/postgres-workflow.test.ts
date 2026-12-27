import { afterAll, expect, it } from "vitest";
import { migratePostgres } from "../lib/db/migrate";
import { postgresQueryable, closePostgres } from "../lib/db/postgres";
import { PostgresWorkflowStorage } from "../lib/workflow/postgres";

const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;

it.skipIf(!url)(
  "postgres workflow storage lists graphs after migrate",
  async () => {
    process.env.STUDIO_TENANT_ID = "test-tenant";
    process.env.STUDIO_HOSTED = "1";
    await migratePostgres();
    const storage = new PostgresWorkflowStorage(postgresQueryable);
    await storage.loadData();
    expect(await storage.graphs()).toEqual(expect.any(Array));
    const row = await postgresQueryable.one<{ n: string }>(
      "select count(*)::text n from workflow_graphs",
    );
    expect(Number(row?.n ?? 0)).toBeGreaterThanOrEqual(0);
  },
);

afterAll(async () => {
  await closePostgres();
});
