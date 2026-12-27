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
import type { Store } from "../store";

type Row = {
  run: string;
  ns: string;
  id: string;
  parent: string | null;
  type: string;
  checkpoint: Uint8Array;
  metadata: Uint8Array;
};

/** LangGraph checkpoints in the workspace database, fenced by a run lease. */
export class StoreCheckpoints extends BaseCheckpointSaver {
  private readonly store: Store;
  private readonly runId: string;
  private readonly assertLease: () => void;

  constructor(store: Store, runId: string, assertLease: () => void) {
    super();
    this.store = store;
    this.runId = runId;
    this.assertLease = assertLease;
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
    const writes = this.store.many<{
      task: string;
      channel: string;
      type: string;
      value: Uint8Array;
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
    const row = this.store.one<Row>(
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
    const rows = this.store.many<Row>(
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
    this.store.tx(() => {
      this.assertLease();
      this.store.write(
        "insert or replace into workflow_checkpoints values(?,?,?,?,?,?,?)",
        this.runId,
        ns,
        checkpoint.id,
        parent ?? null,
        type,
        body,
        meta,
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
    this.store.tx(() => {
      this.assertLease();
      for (const { channel, idx, encoded } of rows)
        this.store.write(
          // Negative indexes hold control writes such as interrupts, which update.
          `insert or ${idx < 0 ? "replace" : "ignore"} into workflow_checkpoint_writes values(?,?,?,?,?,?,?,?,?)`,
          this.runId,
          ns,
          id,
          task,
          idx,
          taskPath,
          channel,
          encoded[0],
          encoded[1],
        );
    });
  }

  async deleteThread(): Promise<void> {
    throw Error("Run history cannot be deleted");
  }
}
