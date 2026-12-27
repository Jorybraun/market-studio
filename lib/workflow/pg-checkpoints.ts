import type { RunnableConfig } from "@langchain/core/runnables";
import {
  BaseCheckpointSaver,
  copyCheckpoint,
  WRITES_IDX_MAP,
  type Checkpoint,
  type CheckpointListOptions,
  type CheckpointMetadata,
  type CheckpointPendingWrite,
  type CheckpointTuple,
  type PendingWrite,
} from "@langchain/langgraph-checkpoint";
import type { Queryable } from "../db/sql";

type Row = {
  run: string;
  ns: string;
  id: string;
  parent: string | null;
  type: string;
  checkpoint: Buffer;
  metadata: Buffer;
};

/** LangGraph checkpoints in Postgres, fenced by a run lease. */
export class PostgresCheckpoints extends BaseCheckpointSaver {
  constructor(
    private readonly db: Queryable,
    private readonly runId: string,
    private readonly assertLease: () => Promise<void>,
  ) {
    super();
  }

  private position(config: RunnableConfig) {
    const { thread_id, checkpoint_ns, checkpoint_id } =
      config.configurable ?? {};
    if (thread_id !== this.runId)
      throw Error("Checkpoint belongs to another run");
    return {
      ns: (checkpoint_ns ?? "") as string,
      id: checkpoint_id as string | undefined,
    };
  }

  private config(ns: string, id: string) {
    return {
      configurable: {
        thread_id: this.runId,
        checkpoint_ns: ns,
        checkpoint_id: id,
      },
    };
  }

  private async tuple(row: Row): Promise<CheckpointTuple> {
    const writes = await this.db.many<{
      task: string;
      channel: string;
      type: string;
      value: Buffer;
    }>(
      "select task,channel,type,value from workflow_checkpoint_writes where run=? and ns=? and checkpoint=? order by task_path,task,idx",
      row.run,
      row.ns,
      row.id,
    );
    return {
      config: this.config(row.ns, row.id),
      checkpoint: await this.serde.loadsTyped(row.type, row.checkpoint),
      metadata: await this.serde.loadsTyped(row.type, row.metadata),
      parentConfig: row.parent ? this.config(row.ns, row.parent) : undefined,
      pendingWrites: await Promise.all(
        writes.map(
          async (w): Promise<CheckpointPendingWrite> => [
            w.task,
            w.channel,
            await this.serde.loadsTyped(w.type, w.value),
          ],
        ),
      ),
    };
  }

  async getTuple(config: RunnableConfig) {
    const { ns, id } = this.position(config);
    const row = await this.db.one<Row>(
      "select * from workflow_checkpoints where run=? and ns=? and (? is null or id=?) order by id desc limit 1",
      this.runId,
      ns,
      id ?? null,
      id ?? null,
    );
    return row && this.tuple(row);
  }

  async *list(config: RunnableConfig, options: CheckpointListOptions = {}) {
    const { id } = this.position(config);
    const ns = config.configurable?.checkpoint_ns as string | undefined;
    const before = options.before?.configurable?.checkpoint_id as
      | string
      | undefined;
    const rows = await this.db.many<Row>(
      "select * from workflow_checkpoints where run=? and (? is null or ns=?) and (? is null or id=?) and (? is null or id<?) order by id desc",
      this.runId,
      ns ?? null,
      ns ?? null,
      id ?? null,
      id ?? null,
      before ?? null,
      before ?? null,
    );
    let left = options.limit ?? Infinity;
    for (const row of rows) {
      if (left <= 0) return;
      const tuple = await this.tuple(row);
      const metadata = (tuple.metadata ?? {}) as Record<string, unknown>;
      if (
        Object.entries(options.filter ?? {}).some(
          ([key, value]) => metadata[key] !== value,
        )
      )
        continue;
      left--;
      yield tuple;
    }
  }

  async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
  ) {
    const { ns, id: parent } = this.position(config);
    const [type, body] = await this.serde.dumpsTyped(
      copyCheckpoint(checkpoint),
    );
    const [metaType, meta] = await this.serde.dumpsTyped(metadata);
    if (type !== metaType) throw Error("Mixed checkpoint encodings");
    await this.db.tx(async () => {
      await this.assertLease();
      await this.db.write(
        `insert into workflow_checkpoints(run,ns,id,parent,type,checkpoint,metadata)
         values(?,?,?,?,?,?,?)
         on conflict (tenant_id, run, ns, id) do update set
           parent=excluded.parent, type=excluded.type,
           checkpoint=excluded.checkpoint, metadata=excluded.metadata`,
        this.runId,
        ns,
        checkpoint.id,
        parent ?? null,
        type,
        Buffer.from(body),
        Buffer.from(meta),
      );
    });
    return this.config(ns, checkpoint.id);
  }

  async putWrites(
    config: RunnableConfig,
    writes: PendingWrite[],
    task: string,
    taskPath = "",
  ) {
    const { ns, id } = this.position(config);
    if (!id) throw Error("Missing checkpoint id");
    const rows = await Promise.all(
      writes.map(async ([channel, value], index) => ({
        channel,
        idx: WRITES_IDX_MAP[channel] ?? index,
        encoded: await this.serde.dumpsTyped(value),
      })),
    );
    await this.db.tx(async () => {
      await this.assertLease();
      for (const { channel, idx, encoded } of rows) {
        const sql =
          idx < 0
            ? `insert into workflow_checkpoint_writes(run,ns,checkpoint,task,idx,task_path,channel,type,value)
               values(?,?,?,?,?,?,?,?,?)
               on conflict (tenant_id, run, ns, checkpoint, task, idx) do update set
                 task_path=excluded.task_path, channel=excluded.channel,
                 type=excluded.type, value=excluded.value`
            : `insert into workflow_checkpoint_writes(run,ns,checkpoint,task,idx,task_path,channel,type,value)
               values(?,?,?,?,?,?,?,?,?)
               on conflict (tenant_id, run, ns, checkpoint, task, idx) do nothing`;
        await this.db.write(
          sql,
          this.runId,
          ns,
          id,
          task,
          idx,
          taskPath,
          channel,
          encoded[0],
          Buffer.from(encoded[1]),
        );
      }
    });
  }

  async deleteThread(): Promise<void> {
    throw Error("Run history cannot be deleted");
  }
}
