import { randomUUID } from "node:crypto";
import {
  graphDefinition,
  grantsOf,
  listeners,
  operationKey,
  type EffectResult,
  type GraphDefinition,
  type GraphLayout,
  type Json,
  type OperationCatalog,
  type OperationContext,
  type OperationResult,
  type TraceEvent,
} from "./contract";
import { Failure, Held, pause, Program, type Host } from "./compile";
import { agentInputProblems } from "./agent-handoffs";
import { authorable, historyReason, modelProblems } from "./model-authority";
import { checkInputEvidence } from "./data";
import {
  checkGraph,
  graphKey,
  loadLibrary,
  nodePorts,
  pinnedAuthorityProblems,
  type GraphRef,
  type Library,
} from "./graph";
import { digest, toJson } from "./json";
import { ModelEvidence } from "./model-evidence";
import { buildManifest, requiredGrants } from "./manifest";
import {
  LeaseLost,
  type Effect,
  type Grant,
  type Hold,
  type Lease,
  type Run,
  type StartEvent,
  type WorkflowStorage,
} from "./storage";

export type WorkflowOptions = {
  storage: WorkflowStorage;
  catalog: OperationCatalog;
  // Connector, model and agent versions in this deployment. Pinned by each run.
  dependencies?: Record<string, string>;
  // An independently built alternative for reading recorded runs only.
  replayProfile?: () => {
    catalog: OperationCatalog;
    dependencies: Record<string, string>;
  };
  // Throws when a run's input does not match its port type.
  checkInput?: (type: string, value: Json) => void;
  leaseMs?: number;
  effectTimeoutMs?: number;
};

export type StartRequest = GraphRef & {
  event: StartEvent;
  inputs: Record<string, Json>;
  grants?: Grant[];
  asOf?: string;
  seed?: string;
};

export type Replay = {
  status: "same" | "changed" | "incomplete";
  outputs: Record<string, Json> | null;
  // Operations whose route or value differs from the recorded run.
  changes: { path: string[]; before: string | null; after: string | null }[];
  // Recorded results the replay needed but did not have.
  missing: { path: string[]; reason: string }[];
};

type Call = Parameters<Host["operation"]>;

export class InvalidGraph extends Error {
  override name = "InvalidGraph";
  readonly issues: string[];
  constructor(issues: string[]) {
    super(issues.join("\n"));
    this.issues = issues;
  }
}

const startedBy = ({ event }: Run) => ({
  type: event.type,
  payload: event.payload ?? null,
});

const pathKey = (path: readonly string[]) => JSON.stringify(path);

// Read only the operation's parsed, pinned configuration. A human retry
// authorizes another attempt, never an increase in the displayed limit.
function cardLimitMicros(config: unknown) {
  if (
    !config ||
    typeof config !== "object" ||
    !("spendingLimitCents" in config)
  )
    return undefined;
  const cents = config.spendingLimitCents;
  if (
    typeof cents !== "number" ||
    cents < 0 ||
    !Number.isSafeInteger(cents * 10_000)
  )
    throw Error("Invalid card spending limit");
  return cents * 10_000;
}

function recordedFailures(trace: TraceEvent[]) {
  const failed = new Map<string, Failure>();
  for (const { path, status, summary } of trace) {
    const key = pathKey(path);
    if (status === "failed" || status === "blocked")
      failed.set(key, new Failure(path, summary, status === "blocked"));
    else failed.delete(key);
  }
  return failed;
}

/** Saves, runs and replays graphs. The canvas and Eve only read and edit through it. */
export class Workflow {
  private readonly storage: WorkflowStorage;
  private readonly catalog: OperationCatalog;
  private readonly dependencies: Record<string, string>;
  private readonly replayProfile: WorkflowOptions["replayProfile"];
  private readonly checkInput: WorkflowOptions["checkInput"];
  private readonly leaseMs: number;
  private readonly effectTimeoutMs: number;

  constructor(options: WorkflowOptions) {
    this.storage = options.storage;
    this.catalog = options.catalog;
    this.dependencies = options.dependencies ?? {};
    this.replayProfile = options.replayProfile;
    this.checkInput = options.checkInput;
    this.leaseMs = options.leaseMs ?? 60_000;
    this.effectTimeoutMs = options.effectTimeoutMs ?? 120_000;
  }

  private children(definition: GraphDefinition) {
    return loadLibrary(definition, (ref) => this.storage.graph(ref));
  }

  private async pinned(ref: GraphRef) {
    const definition = await this.storage.graph(ref);
    if (!definition) throw Error("Unknown graph " + graphKey(ref));
    const library: Library = [
      { revision: ref.revision, definition },
      ...(await this.children(definition)),
    ];
    return { definition, library };
  }

  async check(value: unknown): Promise<string[]> {
    const parsed = graphDefinition.safeParse(value);
    if (!parsed.success)
      return parsed.error.issues.map(
        ({ path, message }) => (path.join(".") || "Graph") + ": " + message,
      );
    const children = await this.children(parsed.data);
    return [
      ...checkGraph(parsed.data, children, this.catalog),
      ...pinnedAuthorityProblems(children, this.catalog),
    ];
  }

  /** Unfinished graphs can be saved. start() refuses to run one. */
  async save(value: unknown, expectedRevision: number, layout?: GraphLayout) {
    const parsed = graphDefinition.safeParse(value);
    if (!parsed.success) throw new InvalidGraph(await this.check(value));
    // Studio permits unfinished layouts, but a new revision must never
    // silently turn an evidence-gated reviewer into an unconditional call.
    const issues = [
      ...agentInputProblems(parsed.data),
      ...modelProblems(parsed.data, this.catalog),
      ...pinnedAuthorityProblems(
        await this.children(parsed.data),
        this.catalog,
      ),
    ];
    if (issues.length) throw new InvalidGraph(issues);
    const ref = await this.storage.saveGraph(parsed.data, expectedRevision);
    if (layout) await this.storage.saveLayout(ref, layout);
    return ref;
  }

  async grantsFor(ref: GraphRef) {
    return requiredGrants((await this.pinned(ref)).library, this.catalog);
  }

  /** Starts one run per event and graph revision. Repeating the event is safe. */
  async start({
    graph,
    revision,
    event,
    inputs,
    grants = [],
    asOf = new Date().toISOString(),
    seed = randomUUID(),
  }: StartRequest): Promise<Run> {
    const { definition, library } = await this.pinned({ graph, revision });
    const issues = library.flatMap((entry) =>
      checkGraph(entry.definition, library, this.catalog),
    );
    if (issues.length) throw new InvalidGraph(issues);
    for (const name of Object.keys(inputs))
      if (!Object.hasOwn(definition.inputs, name))
        throw Error(`Unknown input "${name}"`);
    for (const [name, { type, required }] of Object.entries(definition.inputs))
      if (Object.hasOwn(inputs, name)) {
        this.checkInput?.(type, inputs[name]);
        checkInputEvidence(type, inputs[name]);
      } else if (required) throw Error(`Missing input "${name}"`);
    const [listener] = listeners(definition, this.catalog);
    if (!listener && event.payload !== undefined)
      throw Error("This graph does not start from an event with data");
    if (listener) {
      if (event.type !== listener.event)
        throw Error(`This graph starts from the event "${listener.event}"`);
      if (event.payload === undefined)
        throw Error(`The event "${listener.event}" needs its data`);
      this.checkInput?.(listener.type, event.payload);
      checkInputEvidence(listener.type, event.payload);
    }
    const ids = grants.map(({ id }) => id);
    if (new Set(ids).size !== ids.length) throw Error("Duplicate grant");
    for (const { id, budgetMicros } of grants)
      if (!Number.isSafeInteger(budgetMicros) || budgetMicros < 0)
        throw Error("Invalid budget for " + id);
    const missing = requiredGrants(library, this.catalog).filter(
      (id) => !ids.includes(id),
    );
    if (missing.length) throw Error("Grant first: " + missing.join(", "));
    return this.storage.createRun({
      id: "run-" + randomUUID(),
      graph,
      revision,
      event,
      inputs: toJson(inputs) as Record<string, Json>,
      asOf: new Date(asOf).toISOString(),
      seed,
      grants,
      manifest: buildManifest(library, this.catalog, this.dependencies),
    });
  }

  /** Continues a failed or blocked run from its last checkpoint. */
  retry(run: string) {
    return this.storage.enqueue(run, { cause: "retry" });
  }

  /** Loads a run's exact graphs and refuses if anything it pinned has changed. */
  private async verify(
    run: Run,
    replayProfile?: WorkflowOptions["replayProfile"],
  ) {
    const pinned = await this.pinned(run);
    const expected = digest(run.manifest);
    const matches = (
      catalog: OperationCatalog,
      versions: Record<string, string>,
    ) => digest(buildManifest(pinned.library, catalog, versions)) === expected;
    if (matches(this.catalog, this.dependencies))
      return { ...pinned, catalog: this.catalog };
    const offline = replayProfile?.();
    if (offline && matches(offline.catalog, offline.dependencies))
      return { ...pinned, catalog: offline.catalog };
    throw Error("A pinned graph, operation or dependency has changed");
  }

  /** Claims and advances one queued run. Returns its id, or undefined when idle. */
  async work(): Promise<string | undefined> {
    const claim = await this.storage.claim(this.leaseMs);
    if (!claim) return;
    const { lease } = claim;
    const controller = new AbortController();
    const { signal } = controller;
    const beat = setInterval(() => {
      this.storage.heartbeat(lease, this.leaseMs).then(
        (held) => held || controller.abort(),
        () => controller.abort(),
      );
    }, this.leaseMs / 3);
    try {
      await this.advance(lease, signal, claim.job.cause === "retry");
    } catch (error) {
      if (!(error instanceof LeaseLost) && !signal.aborted) throw error;
    } finally {
      clearInterval(beat);
      controller.abort();
    }
    return lease.run;
  }

  private async advance(lease: Lease, signal: AbortSignal, retry: boolean) {
    const run = (await this.storage.run(lease.run))!;
    let outputs: Record<string, Json>;
    try {
      const { definition, library } = await this.verify(run);
      const host = new LiveHost(
        this.storage,
        this.catalog,
        library,
        run,
        lease,
        signal,
        this.effectTimeoutMs,
        recordedFailures(await this.storage.trace(run.id)),
        retry,
      );
      outputs = await new Program(library, this.catalog, host).run(
        definition,
        run.inputs,
      );
    } catch (error) {
      if (error instanceof LeaseLost || signal.aborted) throw error;
      if (error instanceof Held) return this.storage.finish(lease, "held", {});
      if (error instanceof Failure)
        return this.storage.finish(
          lease,
          error.blocked ? "blocked" : "failed",
          {
            error: [error.path.join(" / "), error.message]
              .filter(Boolean)
              .join(": "),
          },
        );
      return this.storage.finish(lease, "failed", {
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
    await this.storage.finish(lease, "complete", { outputs });
  }

  /**
   * Re-executes the graph from recorded provider results and decisions. Never
   * calls a provider or writes to storage. Pass another revision to see what a
   * changed rule would do to the same evidence.
   */
  async replay(id: string, revision?: number): Promise<Replay> {
    const run = await this.storage.run(id);
    if (!run) throw Error("Unknown run");
    const { definition, library, catalog } =
      revision === undefined || revision === run.revision
        ? await this.verify(run, this.replayProfile)
        : {
            ...(await this.pinned({ graph: run.graph, revision })),
            catalog: this.catalog,
          };
    const [effects, holds, outcomes, trace] = await Promise.all([
      this.storage.effects(id),
      this.storage.holds(id),
      this.storage.outcomes(id),
      this.storage.trace(id),
    ]);
    const before = new Map(
      outcomes.map((o) => [pathKey(o.path), { port: o.port, value: o.value }]),
    );
    const host = new ReplayHost(
      catalog,
      library,
      run,
      effects,
      holds,
      revision === undefined || revision === run.revision
        ? recordedFailures(trace)
        : new Map(),
    );
    let outputs: Replay["outputs"] = null;
    try {
      outputs = await new Program(library, catalog, host).run(
        definition,
        run.inputs,
      );
    } catch (error) {
      if (!(error instanceof Held || error instanceof Failure)) throw error;
    }
    const changes: Replay["changes"] = [];
    for (const key of new Set([...before.keys(), ...host.results.keys()])) {
      const a = before.get(key);
      const b = host.results.get(key);
      if (!a || !b || digest(a) !== digest(b))
        changes.push({
          path: JSON.parse(key),
          before: a?.port ?? null,
          after: b?.port ?? null,
        });
    }
    const complete = outputs && !host.missing.length;
    return {
      status: !complete
        ? "incomplete"
        : changes.length || digest(outputs) !== digest(run.outputs)
          ? "changed"
          : "same",
      outputs,
      changes,
      missing: host.missing,
    };
  }
}

/**
 * Runs `workers` claim loops. The returned function stops claiming and waits for
 * current runs to finish or pause, so no provider call is cut off mid-flight.
 */
export function startWorkers(
  workflow: Workflow,
  {
    workers = 1,
    pollMs = 500,
    onError,
  }: {
    workers?: number;
    pollMs?: number;
    onError: (error: unknown) => void;
  },
) {
  const controller = new AbortController();
  const { signal } = controller;
  const loops = Array.from({ length: workers }, async () => {
    while (!signal.aborted) {
      const busy = await workflow.work().catch(onError);
      if (!busy && !signal.aborted)
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, pollMs);
          signal.addEventListener("abort", done);
        });
    }
  });
  return async () => {
    controller.abort();
    await Promise.all(loops);
  };
}

function prepare(catalog: OperationCatalog, library: Library, node: Call[0]) {
  const operation = catalog.get(operationKey(node.operation, node.revision))!;
  return {
    operation,
    config: operation.config.parse(node.config),
    outputs: nodePorts(node, library, catalog).outputs,
  };
}

function checkResult(
  result: OperationResult,
  outputs: Record<string, unknown>,
): OperationResult {
  if (result.type === "wait") {
    if (!result.choices.length) throw Error("A wait needs at least one choice");
    const { timer } = result;
    if (
      timer &&
      (!Number.isSafeInteger(timer.afterMs) ||
        timer.afterMs < 1 ||
        !result.choices.includes(timer.choice))
    )
      throw Error("Invalid wait timer");
    return { ...result, payload: toJson(result.payload) };
  }
  if (!Object.hasOwn(outputs, result.port))
    throw Error(`Operation emitted unknown port "${result.port}"`);
  return { ...result, value: toJson(result.value) };
}

const effectInput = (request: { grant: string; input: Json }) =>
  digest([request.grant, request.input]);

function collectionProof(
  run: Run,
  [node, path, inputs, incoming]: Call,
  lookup: (path: readonly string[]) => Promise<Effect | undefined>,
): OperationContext["collectionProof"] {
  if (
    node.operation !== "documents-from-sources" ||
    node.revision !== 1 ||
    !run.grants.some((g) => g.id === "source.read")
  )
    return;
  return async (input) => {
    const from = incoming(input);
    if (from?.node.operation !== "collect-sources" || from.node.revision !== 1)
      return;
    const value = inputs[input];
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const { run: id, version, status } = value;
    const port =
      status === "complete"
        ? "collected"
        : status === "partial"
          ? "partial"
          : "unknown";
    if (port !== from.port) return;
    const producer = [...path.slice(0, -1), from.node.id];
    const effect = await lookup(producer);
    if (
      effect?.state !== "done" ||
      effect.grant !== "source.read" ||
      effect.key !== "collect" ||
      pathKey(effect.path) !== pathKey(producer) ||
      digest(effect.value) !== digest({ run: id, version, status })
    )
      return;
    const receipt = effect.receipt;
    if (
      !receipt ||
      typeof receipt !== "object" ||
      Array.isArray(receipt) ||
      receipt.run !== id ||
      receipt.version !== version ||
      receipt.status !== status ||
      typeof receipt.seal !== "string"
    )
      return;
    return { path: producer, inputHash: effect.inputHash, seal: receipt.seal };
  };
}

const waitHold = (run: string, path: readonly string[], index: number) =>
  digest([run, path, "wait", index]);
const effectHold = (
  run: string,
  path: readonly string[],
  key: string,
  attempt: number,
) => digest([run, path, "effect", key, attempt]);

const decisionFor = ({ decision }: Hold) =>
  decision
    ? {
        choice: decision.choice,
        note: decision.note,
        ...(decision.value !== undefined && { value: decision.value }),
      }
    : undefined;

const stopped = (key: string) =>
  Error(`Stopped after "${key}" returned no confirmed outcome`);

class LiveHost implements Host {
  private readonly evidence: ModelEvidence;
  readonly signal: AbortSignal;
  private readonly storage: WorkflowStorage;
  private readonly catalog: OperationCatalog;
  private readonly library: Library;
  private readonly run: Run;
  private readonly lease: Lease;
  private readonly effectTimeoutMs: number;

  constructor(
    storage: WorkflowStorage,
    catalog: OperationCatalog,
    library: Library,
    run: Run,
    lease: Lease,
    signal: AbortSignal,
    effectTimeoutMs: number,
    private readonly failures: ReadonlyMap<string, Failure>,
    private readonly retry: boolean,
  ) {
    this.storage = storage;
    this.catalog = catalog;
    this.library = library;
    this.run = run;
    this.lease = lease;
    this.signal = signal;
    this.effectTimeoutMs = effectTimeoutMs;
    this.evidence = new ModelEvidence(
      run.manifest.dependencies.data,
      (path, key) => storage.effect(run.id, path, key),
    );
  }

  note(...args: Parameters<Host["note"]>) {
    return this.storage.note(this.lease, ...args);
  }

  collected(path: readonly string[]) {
    return this.failures.get(pathKey(path))?.message;
  }

  async operation(...call: Call) {
    const [node, path, inputs] = call;
    // On decision or lease recovery only unfinished work can run again.
    const saved = await this.storage.outcome(this.run.id, path);
    if (saved) {
      const op = this.catalog.get(operationKey(node.operation, node.revision))!;
      this.evidence.observe(op, path, saved.value);
      return saved;
    }
    const prior = this.failures.get(pathKey(path));
    if (prior && !this.retry) throw prior;
    const waits = (await this.storage.holds(this.run.id, path)).filter(
      ({ kind }) => kind === "wait",
    );
    const last = waits.at(-1);
    if (last && !last.decision) pause();

    const { operation, config, outputs } = prepare(
      this.catalog,
      this.library,
      node,
    );
    // A job or retry may predate the authoring gate. Reuse completed
    // outcomes above, but never begin a retired operation on a live worker.
    // ReplayHost has its own read-only, receipt-only execution path.
    if (!authorable(operation)) {
      const summary = historyReason(operation);
      await this.note({ path, status: "blocked", summary });
      throw new Failure(path, summary, true);
    }
    await this.note({ path, status: "running", summary: node.title });
    const effects = new Effects(
      this.storage,
      this.run,
      this.lease,
      path,
      this.signal,
      this.effectTimeoutMs,
      operation.effect === "pure" ? [] : grantsOf(operation, config),
      cardLimitMicros(config),
    );
    effects.context.hasModelEvidence = this.evidence.has;
    effects.context.collectionProof = collectionProof(this.run, call, (from) =>
      this.storage.effect(this.run.id, from, "collect"),
    );
    let result: OperationResult;
    try {
      result = await operation.run(effects.context, {
        config,
        inputs,
        decision: last && decisionFor(last),
      });
    } finally {
      await effects.settle();
    }
    result = checkResult(result, outputs);
    if (result.type === "emit") {
      const { port, value, summary } = result;
      await this.storage.complete(
        this.lease,
        { path: [...path], port, value },
        summary,
      );
      this.evidence.observe(operation, path, value);
      return { port, value };
    }
    await this.storage.hold(this.lease, {
      id: waitHold(this.run.id, path, waits.length),
      run: this.run.id,
      path: [...path],
      kind: "wait",
      subject: node.title,
      reason: result.reason,
      choices: result.choices,
      payload: result.payload,
      timer: result.timer,
    });
    pause();
  }
}

/** The effect journal for one execution of one operation. */
class Effects {
  readonly context: OperationContext;
  private readonly pending = new Map<string, Promise<unknown>>();
  private stop: { error: unknown } | undefined;

  constructor(
    private readonly storage: WorkflowStorage,
    private readonly run: Run,
    private readonly lease: Lease,
    private readonly path: readonly string[],
    private readonly signal: AbortSignal,
    private readonly timeoutMs: number,
    private readonly grants: readonly string[],
    private readonly cardLimit: number | undefined,
  ) {
    this.context = {
      runId: run.id,
      asOf: run.asOf,
      seed: run.seed,
      event: startedBy(run),
      modelBudgetMicros: run.grants.find((g) => g.id === "model.call")
        ?.budgetMicros,
      path,
      signal,
      effect: (request, call) => {
        if (this.pending.has(request.key))
          return Promise.reject(Error("Duplicate effect key " + request.key));
        const work = this.perform(request, call);
        this.pending.set(request.key, work);
        return work;
      },
    };
  }

  /** Waits for parallel calls, then rethrows a pause the operation swallowed. */
  async settle() {
    await Promise.allSettled(this.pending.values());
    if (this.stop) throw this.stop.error;
  }

  private async perform<T extends Json>(
    ...[request, call]: [
      Parameters<OperationContext["effect"]>[0],
      (signal: AbortSignal) => Promise<EffectResult<T>>,
    ]
  ): Promise<T> {
    try {
      return await this.dispatch(request, call);
    } catch (error) {
      if (!this.stop || error instanceof Held || error instanceof LeaseLost)
        this.stop = { error };
      throw error;
    }
  }

  private async dispatch<T extends Json>(
    request: Parameters<OperationContext["effect"]>[0],
    call: (signal: AbortSignal) => Promise<EffectResult<T>>,
  ): Promise<T> {
    const { storage, run, lease, path } = this;
    const { key, grant, maxCostMicros } = request;
    if (!this.grants.includes(grant))
      throw Error(`This operation does not declare the grant "${grant}"`);
    if (!Number.isSafeInteger(maxCostMicros) || maxCostMicros < 0)
      throw Error("Invalid cost limit");
    const inputHash = effectInput(request);
    const last = await storage.effect(run.id, path, key);
    if (last && last.inputHash !== inputHash)
      throw Error(`Effect "${key}" changed its input after it was recorded`);
    if (last?.state === "done") return last.value as T;
    if (last) {
      const id = effectHold(run.id, path, key, last.attempt);
      const hold = (await storage.holds(run.id, path)).find((h) => h.id === id);
      if (hold?.decision?.choice === "stop") throw stopped(key);
      if (hold?.decision?.choice !== "retry") await this.holdUnknown(last);
    }
    this.signal.throwIfAborted();
    const effect = {
      path: [...path],
      key,
      attempt: (last?.attempt ?? 0) + 1,
      grant,
      inputHash,
      maxCostMicros,
    };
    await storage.startEffect(lease, effect, this.cardLimit);
    let result: EffectResult<T>;
    try {
      const signal = AbortSignal.any([
        this.signal,
        AbortSignal.timeout(this.timeoutMs),
      ]);
      const { value, costMicros, receipt } = await abortable(call, signal);
      if (
        costMicros !== null &&
        (!Number.isSafeInteger(costMicros) || costMicros < 0)
      )
        throw Error("Invalid reported cost");
      result = {
        value: toJson(value) as T,
        costMicros,
        receipt: toJson(receipt),
      };
    } catch {
      // The provider's message is not kept: it can contain URLs or credentials.
      await storage.finishEffect(lease, effect, "unknown");
      return this.holdUnknown(effect);
    }
    await storage.finishEffect(lease, effect, result);
    return result.value;
  }

  private async holdUnknown({
    key,
    attempt,
    grant,
    maxCostMicros,
  }: Pick<
    Effect,
    "key" | "attempt" | "grant" | "maxCostMicros"
  >): Promise<never> {
    await this.storage.hold(this.lease, {
      id: effectHold(this.run.id, this.path, key, attempt),
      run: this.run.id,
      path: [...this.path],
      kind: "effect",
      subject: key,
      reason: `"${key}" may have been sent, but its outcome is unknown. Check the provider before retrying.`,
      choices: ["retry", "stop"],
      payload: { key, attempt, grant, maxCostMicros },
    });
    pause();
  }
}

function abortable<T>(
  call: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    call(signal)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

class ReplayHost implements Host {
  private readonly evidence: ModelEvidence;
  readonly signal = new AbortController().signal;
  readonly results = new Map<string, { port: string; value: Json }>();
  readonly missing: Replay["missing"] = [];
  private readonly effects = new Map<string, Effect>();
  private readonly holds: Map<string, Hold>;

  constructor(
    private readonly catalog: OperationCatalog,
    private readonly library: Library,
    private readonly run: Run,
    effects: Effect[],
    holds: Hold[],
    private readonly failed: ReadonlyMap<string, Failure>,
  ) {
    for (const effect of effects)
      this.effects.set(pathKey([...effect.path, effect.key]), effect);
    this.holds = new Map(holds.map((hold) => [hold.id, hold]));
    this.evidence = new ModelEvidence(
      run.manifest.dependencies.data,
      async (path, key) => this.effects.get(pathKey([...path, key])),
    );
  }

  async note() {}

  replayedFailure(path: readonly string[]) {
    return this.failed.get(pathKey(path))?.message;
  }

  private gap(path: readonly string[], reason: string): never {
    this.missing.push({ path: [...path], reason });
    pause();
  }

  async operation(...call: Call) {
    const [node, path, inputs] = call;
    const failure = this.failed.get(pathKey(path));
    if (failure) throw failure;
    const { operation, config, outputs } = prepare(
      this.catalog,
      this.library,
      node,
    );
    let decision: ReturnType<typeof decisionFor>;
    for (let index = 0; ; index++) {
      let stop: { error: unknown } | undefined;
      const context: OperationContext = {
        runId: this.run.id,
        asOf: this.run.asOf,
        seed: this.run.seed,
        event: startedBy(this.run),
        modelBudgetMicros: this.run.grants.find((g) => g.id === "model.call")
          ?.budgetMicros,
        hasModelEvidence: this.evidence.has,
        collectionProof: collectionProof(this.run, call, async (from) =>
          this.effects.get(pathKey([...from, "collect"])),
        ),
        path,
        signal: this.signal,
        effect: async <T extends Json>(
          request: Parameters<OperationContext["effect"]>[0],
        ) => {
          try {
            return this.recorded(path, request) as T;
          } catch (error) {
            stop ??= { error };
            throw error;
          }
        },
      };
      let result: OperationResult;
      try {
        result = await operation.run(context, { config, inputs, decision });
      } finally {
        if (stop) throw stop.error;
      }
      result = checkResult(result, outputs);
      if (result.type === "emit") {
        const { port, value } = result;
        this.results.set(pathKey(path), { port, value });
        this.evidence.observe(operation, path, value);
        return { port, value };
      }
      const hold = this.holds.get(waitHold(this.run.id, path, index));
      decision = hold && decisionFor(hold);
      if (
        !decision ||
        digest([hold!.choices, hold!.payload]) !==
          digest([result.choices, result.payload])
      )
        this.gap(path, "No decision was recorded for this review");
    }
  }

  private recorded(
    path: readonly string[],
    request: Parameters<OperationContext["effect"]>[0],
  ): Json {
    const { key } = request;
    const effect = this.effects.get(pathKey([...path, key]));
    if (effect && effect.inputHash === effectInput(request)) {
      if (effect.state === "done") return effect.value;
      const hold = this.holds.get(
        effectHold(this.run.id, path, key, effect.attempt),
      );
      if (hold?.decision?.choice === "stop") throw stopped(key);
    }
    this.gap(path, `No result was recorded for "${key}"`);
  }
}
