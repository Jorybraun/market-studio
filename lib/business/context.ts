import { randomUUID } from "node:crypto";
import type { Queryable } from "../db/sql";
import {
  reviewedContext,
  businessRequest,
  type ReviewedBusiness,
} from "./contract";

export class ReviewChanged extends Error {
  constructor() {
    super(
      "This business brief has changed. Reopen it and review the current version.",
    );
  }
}
type Row = {
  version: string;
  revision: number;
  reviewed_at: string;
  payload: string;
};

// A business is bound once by the server's authenticated request handler.
// The caller never supplies a tenant ID, CRM account ID or workspace selector.
export class BusinessContext {
  constructor(
    private readonly db: Queryable,
    private readonly tenant: string,
  ) {}

  private async read(): Promise<ReviewedBusiness> {
    const row = await this.db.one<Row>(
      "select version, revision, reviewed_at, payload from studio_business_context where tenant_id=?",
      this.tenant,
    );
    if (!row)
      return {
        version: null,
        revision: 0,
        reviewedAt: null,
        brief: null,
        references: [],
      };
    return {
      version: row.version,
      revision: row.revision,
      reviewedAt: row.reviewed_at,
      ...reviewedContext.parse(JSON.parse(row.payload)),
    };
  }

  async handle(input: unknown): Promise<ReviewedBusiness> {
    const request = businessRequest.parse(input);
    const current = await this.read();
    if (request.op === "read") return current;
    if (request.base !== current.version) throw new ReviewChanged();
    let { brief, references } = current;
    switch (request.op) {
      case "review":
        brief = request.brief;
        break;
      case "forget":
        brief = null;
        references = [];
        break;
      case "attach":
        if (!brief || references.length >= 8) throw new ReviewChanged();
        references = [
          ...references,
          { ...request.reference, id: randomUUID() },
        ];
        break;
      case "revoke":
        references = references.filter((r) => r.id !== request.reference);
        if (references.length === current.references.length)
          throw new ReviewChanged();
        break;
    }
    const version = randomUUID();
    const revision = current.revision + 1;
    const reviewedAt = new Date().toISOString();
    const payload = JSON.stringify(
      reviewedContext.parse({ brief, references }),
    );
    // The write itself checks the old version. Two sessions reviewing the same
    // revision cannot silently overwrite a correction or restore a revoked note.
    const changed =
      current.version === null
        ? await this.db.run(
            "insert into studio_business_context(tenant_id,version,revision,reviewed_at,payload) values(?,?,?,?,?) on conflict(tenant_id) do nothing",
            this.tenant,
            version,
            revision,
            reviewedAt,
            payload,
          )
        : await this.db.run(
            "update studio_business_context set version=?, revision=?, reviewed_at=?, payload=? where tenant_id=? and version=?",
            version,
            revision,
            reviewedAt,
            payload,
            this.tenant,
            current.version,
          );
    if (changed !== 1) throw new ReviewChanged();
    return { version, revision, reviewedAt, brief, references };
  }
}
