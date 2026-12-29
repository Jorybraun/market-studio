# ADR 0003 · Governed source collection and Amazon S3

**29 December 2026 · Target architecture.** The operator selected systematic crawling across independent locations, with captures in an Amazon S3 bucket. This replaces the Vercel Blob decision in [0001](0001-production-hosting-and-sandbox.md) for evidence storage. Vercel hosting, Neon, the Studio UI, MCP and [Eve with LangGraph](0002-eve-and-saved-work.md) remain. No cloud provisioning, migration or rollout follows from this decision. The implementation details below are proposed.

## What a reviewer must be able to answer

Which version of which source supports this field, when was it knowable, and why did the finding change? Collect once within an authorized tenant and purpose. Reuse a pinned collection across unrelated agent graphs. Keep the mutable decision about a company separate from the captured bytes.

```mermaid
flowchart LR
  A[Studio or MCP] --> B[Source registry and grants]
  B --> C[Schedule or on-demand request]
  C --> D[Per-source work queue]
  D --> E[Scoped connector]
  E --> F[Private S3 objects]
  F --> G[Verified manifest]
  G --> H[Postgres publication and cursor]
  H --> I[Parser and identity review]
  H --> J[Authorized evidence reader]
  I --> J
  J --> K[LangGraph with Eve specialist cards]
  K --> L[Claims, challenges and decisions in Studio]
  L --> M[Proposed follow-up]
  M --> B
```

A schedule is for keeping evidence fresh. Eve composes investigations from approved source revisions, tools and typed ports. A follow-up can propose different sources or a finer crawl. It cannot grant its own permissions. Creating a graph, scheduling a collection, executing a model and sending an external action require separate authority.

## Existing boundary

The local and hosted acquisition stores write connector output into `ingest_blobs` in [SQLite](../../lib/ingest/store.ts) and [Postgres](../../lib/ingest/hosted-store.ts). [Collection](../../lib/ingest/collect.ts) can save an HTTP body, provider-produced Markdown or a reserialized record. [Board storage](../../lib/ingest/board-store.ts), [employer research](../../lib/ingest/employers.ts) and [evidence verification](../../lib/workflow-operations/evidence.ts) also access these bytes. Cover these paths in the migration. The [agent tool registry](../../lib/workflow-operations/tools.ts) exposes public page reads and Companies House searches. See the [source catalogue](../SOURCE_CATALOG.md) for connector status.

## Collection contract

1. **Register a source revision.** Bind tenant, owner, purpose, permitted fields and audience, rights reference and expiry, credential handle, host and path allowlist, format, stable identifiers, parser version, refresh target and retention. Set request, bytes, depth, per-host concurrency, time and spending limits. An unreviewed source is disabled. An access grant never implies permission to retain raw bytes.
2. **Create a bounded job.** A schedule, manual action or graph request pins source revision, normalized query, scope and cutoff. Deduplicate by tenant, source revision, scope hash and scheduled window or explicit request ID. Use a lease with a fencing token. Independent sources progress separately. Backpressure one busy tenant without starving another.
3. **Use the least costly permitted route.** Prefer versioned bulk releases, then documented APIs, then permitted HTML. For pages, honor [robots rules](https://www.rfc-editor.org/rfc/rfc9309.html), use a descriptive user agent, restrict domains and path traversal, check DNS and redirects, reject private networks and cap compressed and decoded sizes. Canonicalize only under known source rules. Preserve meaningful query parameters. Rate-limit by host, respect Retry-After, use capped retries with jitter and record terminal reasons. Never substitute a different provider when a source refuses access.
4. **Record every observation.** Track request identity, sanitized locator, source revision, event time, publication time, retrieval time, status, validators, bytes, checksum, object version and parser revision. A [304](https://www.rfc-editor.org/rfc/rfc9110.html#name-304-not-modified) creates a new observation referencing verified prior bytes. A 404 is a dated observation. Only explicit tombstones or completed comparable snapshots can support a proposed removal. Lost access cannot establish disappearance.
5. **Verify and publish.** A cursor tracks progress. It cannot prove a snapshot was complete. Persist page receipts, expected revision and continuation state. For mutable feeds without a consistent read, record the observed interval and reconcile against an authoritative snapshot. Refuse to mix incompatible revisions on resume. Check schema, checksum, row counts, duplicate keys, pagination completion and caps. Seal the manifest before atomically publishing the pointer, watermark and outbox event in Postgres. Leave the prior published revision usable on any failure. Partial results carry explicit gaps and cannot drive negative conclusions.
6. **Extract and review.** Pin a manifest and parser before deriving records. Keep row or byte locators and exact evidence for each claim. Separate legal entity, trading name, site, approval, role and customer. Track uncertainty and contradictory evidence. A change in address, name or account ownership requires its own support. Corrections supersede a claim with reviewer, reason and effective date. Re-evaluate only affected decisions. Do not rewrite history or count syndicated copies as independent support.

## Physical storage

| Location | Responsibility |
| --- | --- |
| Private S3 bucket per environment | Permitted original bytes, dated immutable manifest objects and optional normalized exports. Version every object. Use opaque tenant and policy identifiers, no raw URLs or names in keys. |
| Neon Postgres | Source definitions, grants, work leases, crawl attempts and cursors, object pointers, manifests, record indexes, identities, citations, decisions, approvals and execution receipts. |
| Studio | Source coverage, graph edits, run traces, evidence inspection, corrections and review. Agents receive a bounded excerpt or typed input through an authorized reader. |

```text
v1/{tenant}/{policy}/raw/sha256/{digest[0:2]}/{digest}
v1/{tenant}/{policy}/representations/{kind}/sha256/{digest[0:2]}/{digest}
v1/{tenant}/{policy}/manifests/{source}/{revision}/{capture}.json
v1/{tenant}/{policy}/derived/{manifestDigest}/{parserRevision}/{part}
```

Reserve `raw` for verified source response bodies. Record representation kind and fidelity on each observation. Use separate namespaces for provider projections, reconstructed records and unknown legacy content. Keep the original locator, transformation version and parent digest when known. A matching digest during migration proves byte equality only. If the original is missing, identify which evidence the reviewer can still reproduce.

Use [Block Public Access](https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html), encryption, scoped service roles and tenant checks on every read. Keep credentials, cookies, signed URLs and prompt traces out of keys and manifests. Store a separately labelled projection only if policy permits that instead of the original. If neither is permitted, save only allowed metadata or skip acquisition. Separate retention classes before deduplicating. Expire [noncurrent versions](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Versioning.html) and derivatives as well as current references according to policy. A withdrawn or expired document must surface as unavailable even in an old run.

Use a [conditional put](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html) with `If-None-Match: *` and a [checksum](https://docs.aws.amazon.com/AmazonS3/latest/userguide/checking-object-integrity-upload.html). Record the bucket alias, key, VersionId, byte count and SHA-256. Verify any existing object before reuse. Check the digest on retrieval. Never treat an ETag as a universal content hash. S3 and Postgres do not share a transaction. Reconcile an uploaded object after a failed database commit by its deterministic key and receipt. Reclaim verified unreferenced versions only after a retention check. Treat [S3 notifications](https://docs.aws.amazon.com/AmazonS3/latest/userguide/EventNotifications.html) as hints. Duplicate delivery cannot create a second publication or repeat an external effect.

## Migration and acceptance

- **PLATFORM-05** proves source contracts and completeness across publishers. Use separate parsers for the FSA daily and monthly files. Test a changed monthly header, leading blanks and Windows-1252 text. Independently check the DVSA regional file list and keep approved sites, operators and licences distinct. Fail closed on a missing part, an unexpected field or changed revision. Preserve prior published data.
- **PLATFORM-06** adds a versioned storage reference and a dual reader. Keep old bodies readable, copy only permitted bodies, verify every digest and compare reads before changing the writer. Retain the old reader and a reversible mapping. Test a lost acknowledgement and a cross-tenant denial on authorized AWS infrastructure before acceptance. Do not delete legacy bytes as a migration shortcut.
- **PLATFORM-07** lets Studio and MCP list coverage, request a refresh, inspect a manifest and compare a claim at two cutoffs. Resolve the tenant from authenticated identity. Keep workflow dependencies, evidence derivation and company relationships distinct. Check a name change at a shared approval number, two facilities at one postcode, and a duplicate source family. Withhold a source and verify exactly which conclusions lose support. A model test requires real Vercel Eve and AI Gateway receipts.

The first useful metric is the fraction of reviewed changes with a resolvable source revision and a correct explanation. Also track freshness lag, collection completeness, ambiguous joins, cited claims per source, duplicate acquisitions, failures and cost per verified change. A completed run alone cannot establish these metrics.
