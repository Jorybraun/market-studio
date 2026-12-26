import type { Store } from "../store";
import { binding, captureDocuments } from "./capture";
import { captureCoverage } from "./coverage";
import {
  defineMarket,
  freezeCohort,
  readCohort,
  type FreezeRequest,
  type RegistryMarket,
} from "./cohort";
import { append, entries, registrySchema, retryRequest } from "./history";
import { project, localId, type AccountObservation } from "./identity";
import { currentLinks, linkSchema, verifyLink, type Link } from "./links";
import {
  applyDecision,
  observationsAt,
  reviewSchema,
  type ReviewDecision,
  type ReviewRecord,
} from "./review";

type Approval = { request: Link; decisionId?: string };
const now = () => new Date().toISOString();

// Internal operator API. The caller supplies the authenticated operator.
// Reading a snapshot never refreshes source state or contacts a connector.
export class Registry {
  constructor(private readonly store: Store) {
    store.db.exec(registrySchema);
  }

  capture(run: number) {
    localId.parse(run);
    return this.store.tx(() => {
      const at = now();
      const { version, config } = binding(this.store, run);
      captureDocuments(this.store, run, version, config, at);
      captureCoverage(this.store, run, at);
      return this.asOf(run, at);
    });
  }

  defineMarket(input: RegistryMarket) {
    return defineMarket(this.store, input);
  }

  freezeCohort(input: FreezeRequest) {
    return freezeCohort(this.store, input);
  }

  readCohort(id: string) {
    return readCohort(this.store, id);
  }

  private approved(
    run: number,
    cutoff: string,
    rows: Map<string, AccountObservation>,
  ) {
    const links = entries<Approval>(this.store, "link", run, cutoff).map(
      ({ id, at, value }) => ({
        id,
        at,
        value: value.request,
        decisionId: value.decisionId,
      }),
    );
    return currentLinks(links, rows);
  }

  asOf(run: number, cutoff: string) {
    const rows = observationsAt(this.store, run, cutoff);
    const links = this.approved(run, cutoff, rows).filter(
      ({ value }) =>
        (!value.validFrom || value.validFrom <= cutoff) &&
        (!value.validTo || cutoff < value.validTo),
    );
    return { ...project([...rows.values()]), links };
  }

  decide(input: ReviewDecision) {
    const decision = reviewSchema.parse(input);
    return this.store.tx(() => {
      const id = "review:" + decision.requestKey;
      const prior = retryRequest<ReviewRecord>(this.store, id, decision);
      if (prior) return prior;
      const at = now();
      const rows = observationsAt(this.store, decision.run, at);
      const row = rows.get(decision.observationId);
      if (!row) throw Error("Unknown review");
      const entry = {
        id,
        at,
        value: { request: decision, supersedes: row.decisionId ?? null },
      };
      applyDecision(rows, entry);
      return append(
        this.store,
        "review",
        entry,
        decision.run,
        row.company.document,
      );
    });
  }

  approveLink(input: Link) {
    const request = linkSchema.parse(input);
    return this.store.tx(() => {
      const id = "link:" + request.requestKey;
      const prior = retryRequest<Approval>(this.store, id, request);
      if (prior) return prior;
      const at = now();
      const rows = observationsAt(this.store, request.run, at);
      const doc = this.store.one<{ text: string }>(
        "select text from ingest_documents where id=? and run=?",
        request.document,
        request.run,
      );
      if (!doc) throw Error("Unknown evidence document");
      const decisionId = verifyLink(
        request,
        doc.text,
        rows,
        this.approved(request.run, at, rows),
      );
      const value: Approval = decisionId
        ? { request, decisionId }
        : { request };
      return append(
        this.store,
        "link",
        { id, at, value },
        request.run,
        request.document,
      );
    });
  }
}
