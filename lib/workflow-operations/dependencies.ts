import type { PlannerModel } from "../agents/source-planner";
import type { ReadSource } from "../enrichment";
import type { Ingest } from "../ingest/store";
import type { ResearchModel } from "../research";
import type { search } from "../source";
import type { DecisionModel } from "./agents";

export type SendMessage = (request: {
  idempotencyKey: string;
  to: string;
  subject: string;
  body: string;
  signal: AbortSignal;
}) => Promise<{ receipt: string; costMicros: number | null }>;

// The server supplies these. A missing dependency stops its operation with an
// explicit error and never falls back to sample data.
export type OperationDependencies = {
  // Companies House advanced search from lib/source.
  searchRegister?: typeof search;
  // Durable evidence store for web, named-site and register collection.
  ingest?: Ingest;
  // Drive a run through the server's only ingest worker. Direct driving is safe
  // only when no other worker can claim the run.
  driveSources?: (run: number, signal: AbortSignal) => Promise<void>;
  // External enrichment connectors by source id. Saved evidence needs none.
  enrichmentReaders?: ReadonlyMap<string, ReadSource>;
  plannerModel?: PlannerModel;
  // Research models by modelRef. Reader and verifier must differ.
  researchModels?: ReadonlyMap<string, ResearchModel>;
  // Bounded decision agents, such as Jev, by version hash.
  decisionModels?: ReadonlyMap<string, DecisionModel>;
  // Sends one approved message. The provider must honour the idempotency key.
  sendMessage?: SendMessage;
};

export function need<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw Error("Not connected: " + name);
  return value;
}
