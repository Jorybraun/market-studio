import type { PlannerModel } from "../agents/source-planner";
import type { ReadSource } from "../enrichment";
import type { readPage } from "../ingest/company";
import type { Ingest } from "../ingest/store";
import type { HostedIngest } from "../ingest/hosted-store";
import type { ResearchModel } from "../research";
import type { lookupCompany, search } from "../source";
import type { AgentModel } from "./agent";
import type { DecisionModel } from "./agents";
import type { FindData } from "./types";

// The server supplies these. A missing dependency stops its operation with an
// explicit error and never falls back to sample data.
export type OperationDependencies = {
  // Saved data types, by ID and revision.
  findData?: FindData;
  // Companies House advanced search from lib/source.
  searchRegister?: typeof search;
  lookupCompany?: typeof lookupCompany;
  // One public page's text, following the site's robots rules.
  readPage?: typeof readPage;
  // Durable evidence store for web, named-site and register collection.
  ingest?: Ingest | HostedIngest;
  // Drive a run through the server's only ingest worker. Direct driving is safe
  // only when no other worker can claim the run.
  driveSources?: (run: number, signal: AbortSignal) => Promise<void>;
  // External enrichment connectors by source id. Saved evidence needs none.
  enrichmentReaders?: ReadonlyMap<string, ReadSource>;
  plannerModel?: PlannerModel;
  // Research models by researchModelKey(). Reader and verifier must differ.
  researchModels?: ReadonlyMap<string, ResearchModel>;
  // Models an Agent card can choose, by model name.
  agentModels?: ReadonlyMap<string, AgentModel>;
  // Bounded decision agents, such as Jev, by version hash.
  decisionModels?: ReadonlyMap<string, DecisionModel>;
};

export const researchModelKey = (modelRef: string, kind: string) =>
  modelRef + "#" + kind;

export function need<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw Error("Not connected: " + name);
  return value;
}
