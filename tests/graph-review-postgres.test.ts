import { expect, it, vi } from "vitest";
import { withLocalPostgres } from "./local-postgres";
import { migratePostgres } from "../lib/db/migrate";
import { closePostgres, postgresQueryable as db } from "../lib/db/postgres";
import { PostgresWorkflowStorage } from "../lib/workflow/postgres";
import { inspectionContext } from "../lib/workflow/run-inspection";
import { digest } from "../lib/workflow/json";
import { graph } from "./workflow/fixture";

it.skipIf(process.env.STUDIO_LOCAL_POSTGRES_TEST !== "1")(
  "local Postgres isolates graph drafts and structural run reviews and distinguishes spend from reservations",
  () =>
    withLocalPostgres(async (admin) => {
      try {
        vi.stubEnv("STUDIO_TENANT_ID", "survey");
        await migratePostgres();
        await admin.query(`
          grant usage on schema public to fixture_writer;
          grant select on workflow_timers to fixture_writer;
          grant select,update on workflow_holds to fixture_writer;
          grant select,insert,update,delete on workflow_graph_drafts,workflow_graphs,workflow_layouts,
            workflow_runs,workflow_events,workflow_jobs,workflow_trace,workflow_effects to fixture_writer;
          grant usage on all sequences in schema public to fixture_writer;
        `);
        const s = new PostgresWorkflowStorage(db);
        const root = graph("desk", {}, {}, [], []);
        const edit = await s.drafts.begin(root, 0);
        vi.stubEnv("STUDIO_TENANT_ID", "second");
        await expect(s.drafts.read(edit.draft)).rejects.toThrow(
          /expired or changed/,
        );
        vi.stubEnv("STUDIO_TENANT_ID", "survey");
        const ref = await s.saveGraph(root, 0, { ...edit, layout: {} });
        await expect(s.drafts.read(edit.draft)).rejects.toThrow(
          /expired or changed/,
        );
        const secret = "SYNTHETIC_PAYLOAD";
        const run = await s.createRun({
          ...ref,
          id: "scope",
          event: { id: "test", type: "test" },
          inputs: { note: secret },
          seed: "test",
          asOf: "2026-01-01",
          grants: ["model.call", "companies-house.read"].map((id) => ({
            id,
            budgetMicros: 500,
          })),
          manifest: {
            dependencies: { data: "test" },
            graphs: { "desk@1": digest(root) },
            operations: {},
          },
        });
        const { lease } = (await s.claim(60000))!;
        await s.note(lease, {
          path: ["research", "item:" + secret],
          status: "held",
          summary: secret,
        });
        for (const grant of ["model.call", "companies-house.read"]) {
          const req = {
            grant,
            maxCostMicros: 200,
            attempt: 1,
            inputHash: "digest",
            key: grant,
            path: ["research"],
          };
          await s.startEffect(lease, req);
          await s.finishEffect(
            lease,
            req,
            grant === "model.call"
              ? "unknown"
              : { costMicros: 15, value: secret, receipt: secret },
          );
        }
        const current = await inspectionContext(s, run.id, root);
        expect(current?.report.effects).toMatchObject({
          modelCalls: 1,
          sourceReads: 1,
          done: 1,
          started: 0,
          unknown: 1,
          unpriced: 1,
          reservedMicros: 200,
          reportedCostMicros: 15,
        });
        expect(JSON.stringify(current)).not.toContain(secret);
        vi.stubEnv("STUDIO_TENANT_ID", "second");
        expect(await inspectionContext(s, run.id)).toBeUndefined();
      } finally {
        await closePostgres();
      }
    }),
  45000,
);
