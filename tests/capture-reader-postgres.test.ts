import { expect, it, vi } from "vitest";
import { withLocalPostgres } from "./local-postgres";
import { migratePostgres } from "../lib/db/migrate";
import { closePostgres, postgresQueryable as db } from "../lib/db/postgres";
import { HostedIngest } from "../lib/ingest/hosted-store";
import { PostgresWorkflowStorage } from "../lib/workflow/postgres";
import { Workflow } from "../lib/workflow";
import { createOperationCatalog } from "../lib/workflow-operations";
import { savedEvidence } from "../lib/workflow-operations/evidence";
import {
  grant,
  pagesGraph,
  recordLocalPages,
} from "./workflow-operations/source-documents";

it.skipIf(process.env.STUDIO_LOCAL_POSTGRES_TEST !== "1")(
  "Postgres isolates legacy captures and refuses byte or text drift on inspection and offline replay",
  () =>
    withLocalPostgres(async (admin) => {
      const owner = "notice-archive";
      const other = "other-archive";
      try {
        vi.stubEnv("STUDIO_TENANT_ID", owner);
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
        const text = "Archive change in Zürich. ".repeat(8200);
        let collection = 0;
        const workflow = new Workflow({
          storage,
          catalog: createOperationCatalog({
            ingest,
            driveSources: async (run) => {
              collection = run;
              await recordLocalPages(
                ingest,
                run,
                "open",
                false,
                undefined,
                text,
              );
            },
          }),
        });
        const ref = await workflow.save(pagesGraph("limits"), 0);
        const start = await workflow.start({
          ...ref,
          inputs: {},
          grants: grant,
          event: { type: "manual", id: "legacy-page" },
        });
        while (await workflow.work());
        expect(await storage.run(start.id)).toMatchObject({
          status: "complete",
          error: null,
        });
        const { id, hash } = (await ingest.documents(collection)).find(
          (d) => d.source === "west",
        )!;
        const detail = await ingest.detail(id);
        expect(detail.text).toBe(text);
        expect(detail.raw).toBe(
          ("<script>PRIVATE_BYTES</script><p>" + text + "</p>").slice(
            0,
            200000,
          ),
        );
        expect(detail).not.toHaveProperty("body");
        expect(detail).not.toHaveProperty("textHash");
        expect(await savedEvidence(ingest, id)).toMatchObject({
          document: detail,
          run: collection,
          permitted: true,
          coverage: "complete",
        });
        const offline = new Workflow({
          storage,
          catalog: createOperationCatalog({ ingest }),
        });
        const effects = await storage.effects(start.id);
        expect(effects).toHaveLength(1);
        expect(await offline.replay(start.id)).toMatchObject({
          status: "same",
        });
        const absent = async () => {
          await expect(ingest.detail(id)).rejects.toThrow("Unknown document");
          await expect(savedEvidence(ingest, id)).rejects.toThrow(
            "Missing or altered saved evidence",
          );
        };
        vi.stubEnv("STUDIO_TENANT_ID", other);
        await absent();
        await expect(offline.replay(start.id)).rejects.toThrow("Unknown run");
        vi.stubEnv("STUDIO_TENANT_ID", owner);
        // Only the disposable cluster owner moves or damages a row. A matching
        // hash under a different tenant must not repair a missing local blob.
        const move = (from: string, to: string) =>
          admin.query(
            "update ingest_blobs set tenant_id=$1 where tenant_id=$2 and hash=$3",
            [to, from, hash],
          );
        await move(owner, other);
        await absent();
        expect(await offline.replay(start.id)).toMatchObject({
          status: "incomplete",
          outputs: null,
        });
        await move(other, owner);

        const refused = async () => {
          await expect(ingest.detail(id)).rejects.toThrow(
            "Missing or altered saved evidence",
          );
          await expect(savedEvidence(ingest, id)).rejects.toThrow(
            "Missing or altered saved evidence",
          );
          expect(await offline.replay(start.id)).toMatchObject({
            status: "incomplete",
            outputs: null,
          });
        };
        const flip = () =>
          admin.query(
            "update ingest_blobs set body=set_byte(body,length(body)-1,get_byte(body,length(body)-1) # 1) where tenant_id=$1 and hash=$2",
            [owner, hash],
          );
        await flip();
        await refused();
        await flip();
        expect(await ingest.detail(id)).toEqual(detail);
        const replaceText = (value: string) =>
          admin.query(
            "update ingest_documents set text=$1 where tenant_id=$2 and id=$3",
            [value, owner, id],
          );
        await replaceText(text + "changed");
        await refused();
        await expect(ingest.documents(collection)).rejects.toThrow(
          "Missing or altered saved evidence",
        );
        await replaceText(text);
        expect(await ingest.detail(id)).toEqual(detail);
        expect(await offline.replay(start.id)).toMatchObject({
          status: "same",
          changes: [],
          missing: [],
        });
        expect(await storage.effects(start.id)).toEqual(effects);
      } finally {
        await closePostgres();
      }
    }),
  45000,
);
