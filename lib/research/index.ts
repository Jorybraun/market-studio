export {
  factValues,
  definitionRevision,
  passageSchema,
  readerSchema,
  verifierSchema,
} from "./facts";
export type {
  FactKind,
  FactValue,
  Passage,
  ReaderProposal,
  VerifierProposal,
} from "./facts";
export { agentVersion } from "./model";
export type { AgentVersion, ResearchModel } from "./model";
export { resolvePassage } from "./passages";
export type { EvidenceRef, EvidenceSnapshot } from "./passages";
export { readFact, verifyFact } from "./readers";
export type { ResearchInput, FactObservation, ClaimCheck } from "./readers";
