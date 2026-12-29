# Market Studio architecture

Read the product brief for the outcome and release boundary. Read `TICKETS.md` for exact ownership and acceptance tests.

## Control plane and research plane

The control plane is deterministic TypeScript:

- validates contracts and graph revisions;
- checks grants, scopes, credentials and budgets;
- owns canonical company identity;
- checkpoints runs and external receipts;
- stores immutable evidence and review history;
- computes facts, signals and metrics;
- routes unknowns and contradictions;
- replays without calling a source or model.

The research plane contains bounded agents:

- source planner;
- specialist document readers;
- claim verifier;
- workflow researcher;
- counterevidence researcher.

Every call pins an `AgentVersion`, bounded input snapshot, output schema, model, tool allowance, context limit, cost limit and refusal condition.

## Source capture and graph execution

The [source architecture](adr/0003-source-capture.md) and [source catalogue](SOURCE_CATALOG.md) separate scheduled collection from on-demand reasoning. Many workflows can read the same pinned collection. Eve can propose new sources and agents through Studio. A server-side grant controls what may actually be fetched. The following is a research example. Graphs have no required vertical, fixed roster or mandatory order.

```text
market definition
  ↓
source plan proposal
  ↓ human grant + budget
parallel retrieval branches
  ↓
immutable evidence corpus
  ↓
identity resolution
  ↓
canonical company registry
  ↓ frozen cohort
parallel enrichment branches
  ↓
typed reader outputs
  ↓
independent claim checks
  ↓
workflow hypothesis + counterevidence
  ↓ human review
research packet
  ↓ later verified outcomes
cutoff-safe signal study
```

Each retrieval branch has independent scope, query, cursor, cap, cost, status and retry state. One failed source cannot erase successful evidence from another.

### Data and Function

A data type is a saved list of fields. A change makes a new revision, and a graph names the exact revision in its port types, for example `data:lead@1`. Each field holds a value and its evidence: source, URL, date and exact quote. Null means unknown.

A Function runs a person's JavaScript in the sandbox on typed inputs. It returns only their own data types, so code cannot create companies or checked facts. The runtime refuses evidence that was not in the inputs. A value without evidence is shown as having no source.

### Tool and Agent

A Tool makes one journaled read with an installed connector and returns documents. A source that cannot be read is a result with a reason, not a failed run.

An Agent has a prompt, one connected model, typed inputs, allowed tools and sites, outputs in a person's own data, a step limit and a spending limit. Each model call and read is journaled, so replay makes no calls. Before each call, the worst possible cost must fit in what is left of the limit. Every value needs evidence copied from an input or quoted exactly from a document. When the evidence is missing or a limit is reached, the agent leaves by `unanswered`.

A step asks only for the grants its settings use.

#### Model authority · 29 December 2026 · PLATFORM-04

New model work uses Vercel Eve with Vercel AI Gateway. Studio, MCP and Eve share the approved operation revisions in [model-authority.ts](../lib/workflow/model-authority.ts). Every model revision requires review before it can enter that list. The runner checks the saved graph and all pinned descendants before starting a run, including one triggered by an event. A worker can reuse an existing outcome. It blocks an unfinished historical model card before dispatch, including on retry.

Historical graphs remain available by ID and revision. They retain their saved settings, journal and review history. When an old child is replaced, the parent still references the earlier revision until someone explicitly changes the pin. Offline replay uses its existing read-only host and verifies the original manifest. A disconnected reader can also rebuild the shipped Gateway model versions and prices in a separate offline catalogue. It must match the full manifest before reading the journal. The fallback cannot start or resume work, supply a missing receipt or reconstruct a custom price. An unavailable dependency can still prevent replay. No card receives a new grant through a revision change.

### Event

An Event step starts its graph when a named event happens and passes on the event's data. A graph has at most one, and it cannot sit inside another graph. The run keeps the event's data, so replay uses the same data. Over MCP, `send_event` starts the latest version of each eligible listener. Graphs that pin a retired model operation are excluded from listener discovery and dispatch. Sending the same event ID again returns the same runs. An event says something happened, not what is now true.

## Data stores

The local acquisition build uses one SQLite database per workspace. It keeps content-addressed bytes in the immutable `ingest_blobs` table, not yet in a separate directory. The following is the target split for the full vertical slice:

- SQLite stores definitions, runs, source receipts, identities, typed facts, reviews, cohorts, agent versions and eval results.
- The object directory stores permitted raw documents by SHA-256 digest.
- Database rows point to content digests. Raw content never appears in journal payloads.
- Historical rows are append-only. A correction supersedes a record by reference.
- One serialized writer uses short transactions, foreign keys, WAL and bounded busy retry.

The hosted implementation currently writes bytes to the Postgres `ingest_blobs` table too. The target is private Amazon S3 for permitted source bytes and sealed manifests, with PostgreSQL for crawl progress, object version references, identity, claims, history and indexes. Any future pgvector search selects passages to inspect. Similarity alone cannot qualify an account.

The contracts do not depend on the physical store, so moving from SQLite does not change agent inputs or historical meaning.

## Time and coverage

Store event time and observation time separately. A point-in-time feature can use only evidence observed by its cutoff. Coverage is part of every conclusion:

- complete for this query and source;
- partial because of page, time, cost or result cap;
- failed;
- disconnected;
- not allowed;
- not applicable.

"No matching evidence" is valid only when the scheduled sources completed for the eligible scope. Otherwise the value is unknown.

## Source adapter contract

Each source revision declares:

- purpose and data classes;
- input and output schemas;
- legal or terms reference;
- scope and access grant;
- server-side credential reference;
- connector revision and health;
- rate, page, byte, timeout and cost limits;
- pagination and stable request key behavior;
- retention policy.

External calls reserve a request and budget before dispatch. A paid request with a lost acknowledgement holds for reconciliation. It is never repeated blindly.

The named-site crawler validates every DNS answer and redirect, blocks non-public addresses, honors robots.txt, limits content type and decompressed bytes, and never leaves approved hosts and paths.

## Identity

The canonical key is registry namespace plus exact registration number. Preserve leading zeroes and letters. A domain, name or vector match is evidence for review, not an identity merge. Parent and subsidiary are separate accounts connected by a dated relation.

Unregistered entities remain unresolved in the first slice.

## Fact and claim protocol

A fact definition names:

- subject and value schema;
- applicability;
- event-time rule;
- missingness states;
- evidence floor;
- reader version;
- verifier policy.

A reader receives one bounded document and one fact definition. It returns a typed value, exact passage, locator and state. Source text is untrusted data, not instructions.

The verifier receives the proposed fact and cited document. It checks subject, object, date, context, entailment and contradiction. It returns supported, contradicted or unknown. It cannot repair the fact or see commercial outcomes.

A workflow hypothesis joins verified facts with explicit counterevidence. It names actors, trigger, inputs, steps, systems, possible pain and the next question. Public evidence cannot confirm the client's internal process.

## Evals

Each eval suite is immutable and versioned. Examples keep input provenance, expected output, labeler and disagreement resolution. Splits are grouped by company and publisher to prevent leakage.

Required measurements:

- precision and recall;
- abstention and prediction coverage;
- citation completeness and support;
- contradiction recall and false acceptance;
- cost and latency;
- failures by source, document type and missingness state.

Promotion compares a candidate with the current version on the same examples. A safety failure blocks promotion even when the average metric improves. The untouched test split is used once for the promotion decision.

## Signal studies

Signals are deterministic formulas over verified, cutoff-safe facts. Every observation points to its input fact ids and coverage receipt.

The first quantitative baseline is transparent: prevalence, a fixed rule and industry/size controls. Later models use forward validation, company-group isolation, calibration and precision at the actual review budget. No outcome means no claim of predictive value.

## Authority boundaries

| Decision                                 | Owner                       |
| ---------------------------------------- | --------------------------- |
| Propose source, query or fact definition | agent                       |
| Grant source or paid budget              | operator                    |
| Fetch, persist and checkpoint            | code                        |
| Resolve exact identity                   | code                        |
| Resolve fuzzy identity                   | human review                |
| Extract a candidate fact                 | reader                      |
| Accept citation support                  | verifier policy plus review |
| Compute a signal                         | code                        |
| Promote an agent or signal               | operator after eval         |
| Contact a prospect or spend externally   | operator                    |

## Recovery and replay

Every committed page, document, fact and review has an ordered journal event. Restart resumes from the last committed checkpoint. Stop preserves committed evidence and records unprocessed scope. Replay reads the journal and frozen snapshots only.

A bad connector or agent version can be disabled for new runs without rewriting old evidence. Restoration checks database integrity, object digests and one read-only replay before resuming work.
