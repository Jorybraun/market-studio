# Ticket 1 · PIPEY prove-out over MCP

Local and real-provider evidence are separate. Details are in [PIPEY_TICKET1.md](PIPEY_TICKET1.md).

Approved hosts: Companies House, Ashby, Greenhouse, Databricks careers, Artificial Labs, Synthesia. Hard model cap: USD $5.00. LinkedIn is not a first-party signal.

| Class         | Tested revision and UTC window       | Command, environment and scope                                                          | Result, denominators, gaps and private receipt reference                                                                                                       | Independent reviewer and decision |
| ------------- | ------------------------------------ | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Local         | Working tree on 27 Dec 2026, Node 24 | `vitest` ingest tests; local MCP `save_data`, `check_graph`, `save_graph`, `send_event` | Extraction and robots tests passed. Feedback graph `pipey-feedback@1` routed bounce, reply and no-response. Research graph was not saved: model not connected. | Pending                           |
| Real-provider | 27 Dec 2026                          | Live HTTPS reads of the approved hosts. No model call.                                  | Six companies checked. Synthesia has no live first-party FDE role. Model spend $0.00 because `AI_GATEWAY_API_KEY` was missing.                                 | Pending                           |
| Deployed      | —                                    | Not deployed                                                                            | Not attempted                                                                                                                                                  | —                                 |

# Ticket 09 · UK buy-side acquisition search

**Pending.** Ticket 08 and its dependencies must land and pass their gates before integration acceptance. Require separate spec and standards reviews. The operator and an independent reviewer must inspect the same frozen cohort, packet and eval report. Stop at research review.

## Evidence register

Create a new entry for each attempt, including failures and skips. Keep the detailed ledger and permitted artifacts in private storage outside Git. Publish only redacted summaries. Keep credentials, personal data, licensed text, source bodies, workspaces, screenshots and traces out of this record.

| Class         | Tested revision and UTC window | Command, environment and scope             | Result, denominators, gaps and private receipt reference | Independent reviewer and decision |
| ------------- | ------------------------------ | ------------------------------------------ | -------------------------------------------------------- | --------------------------------- |
| Local         | —                              | Isolated fixtures and loopback browser     | Pending integration run                                  | —                                 |
| Real-provider | —                              | One row per approved source or model run   | Pending authorization and observed receipts              | —                                 |
| Deployed      | —                              | Approved target, build ID and tested paths | Pending separate deployment approval and verification    | —                                 |

Record full Git SHA, dependency revisions, Node version, operator authorization, run and cohort references, cutoff, versioned inputs, budgets, retries, timestamps and artifact digests. Reconcile failures and missing evidence explicitly. A skip, fixture, HTTP success, installed key or `origin=live` flag alone earns no provider credit. A local run against a real provider earns only the provider evidence actually observed. Deployment requires independent checks on that target.

## Local checks

Use Node 24, a clean checkout without provider settings or dotenv files, disposable storage, one loopback server and one worker. Keep the live variable unset. Deny external traffic during fixture tests. Installation and the dependency audit need separate package registry access.

```sh
git rev-parse HEAD
npm ci --ignore-scripts --no-audit --no-fund
npm run check
npm test
npm audit
npm run build
npm run browser -- browser/real-provider.spec.ts
npm run browser
```

Install Chromium as in the README for the full browser suite. The focused spec should pass three local checks and skip `ingest_live_context_returns_dated_evidence`. Verify all named tests in Tickets 02–08 exist and run on the integrated revision. Record missing tests as gaps even when the commands pass.

- [ ] Exercise denial, disconnected sources, true empty results, caps, errors and restart before commit and after commit before acknowledgement. Preserve successful siblings. Retry only failed safe work, once per effect. Reconcile ambiguous paid submissions offline with **zero** repeat submissions.
- [ ] Reopen frozen IDs after restart. Compare membership, receipts, citations, journal and packet digests. Replay under outbound denial with zero provider or model calls and zero business writes. Check late evidence and later corrections leave the old snapshot intact.
- [ ] Walk the seedless journey by keyboard, desktop and phone. Open every citation, inspect errors, correct by supersession, compare agent versions and export only the reviewed packet. Confirm coverage and cost remain visible after reload.

## Optional keyless connector check

Only after separate approval for the exact revision, query, scope and zero-spend terms, run the following once in a clean local environment. Substitute the reviewed **full SHA** literally. Keep the variable scoped to that invocation. If free access or terms are uncertain, leave the gate pending.

```sh
STUDIO_LIVE_CONTEXT='keyless:<approved-full-sha>' npm run browser -- browser/real-provider.spec.ts --grep ingest_live_context_returns_dated_evidence --workers=1 --retries=0
```

The Playwright test drives the production ingestion store in memory. It submits `site:co.uk "acquisition search" buy-side advisory UK` to Context.dev, limit one. Only a dated HTTPS result under `.co.uk` permits one Context.dev Markdown read. One attempt per step, no account, no preview, no direct site visit. Reject dirty or mismatched revisions, CI, credentials for the ingestion sources, fixture overrides, TLS overrides, retries and repeated runs.

Require a readable matching page, source date with basis, current observation time, content digest and provider request ID. Move the redacted `context-receipt.json` from Playwright’s test results to private storage before another test clears it. Reconcile against independent provider or transport evidence. Search publication metadata needs verification before use as event time. The result cap makes coverage partial. Missing credit metadata can appear as zero in this connector, so billing remains unverified. On timeout, refusal, missing dates, unmatched receipt or charge ambiguity, record the gap and stop. Require fresh approval for another run. The in-memory check contributes no durable cohort documents.

## Real-provider acceptance matrix

All rows require evidence on the same integrated revision. The connector check covers only one path in Ticket 02. Other source and model runs require their own authorization and receipts.

| Gate                                | Required private evidence and review                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [ ] Market and discovery            | Version the GB eligibility rule, exclusions, question and stopping rules. Begin without company inputs. Reconcile at least **10 distinct canonical companies** across **2 or more independent discovery routes**. Record queries, unique contributions, overlap, exclusions, unresolved counts and missed scope. Deduplicate mirrors, repeated SIC hits and aliases. Verify service beyond SIC and exclude sell-side-only firms. Observed count measures coverage. TAM and monetary estimates remain unknown without independent evidence. |
| [ ] Identity and cutoff             | For every candidate show registry status or a visible identity review task. Count only verified namespace plus exact number toward ten. Preserve letters and zeroes, separate parents and subsidiaries, abstain on shared domains or fuzzy names. Freeze members, evidence and source receipts as known at cutoff. Sample accepted, excluded and unresolved cases independently and report false merges and missed matches.                                                                                                                |
| [ ] Source planner                  | `source_planner_live_plan_is_human_approved` · At least **one real Eve run** with pinned catalog, budget, proposed queries including counterexamples, costs and stopping rule. Record operator grant bound to the exact plan before retrieval. Reapprove edits.                                                                                                                                                                                                                                                                            |
| [ ] Enrichment                      | `enrichment_live_cohort_has_source_receipts` · For each member reconcile registry/profile and filings, website, web, news, jobs and at least one approved public social or professional source. Limit roles to documented business purpose. Every scheduled branch needs a receipt or explicit failure. Show scheduled versus covered totals per family. Failed required coverage remains a gap.                                                                                                                                           |
| [ ] Scope and cost                  | Log source and connector revisions, terms, retention, scope, request IDs, cursor, limits, retries, counts, missed pages, failures, cost and elapsed time. Separate reserved, charged and unknown amounts. Require source and run budget approval before any paid dispatch. Hold lost acknowledgements for reconciliation. This test permits zero spend.                                                                                                                                                                                    |
| [ ] Evidence and claims             | `live_reader_outputs_exact_source_passages` · At least **20 distinct real documents** each processed by a real bounded reader and independent verifier. Join both receipts to the same immutable document, hash, subject, typed definition and exact passage locator. Verify units, dates, negation, contradictions and unsupported claims. Preserve originals or permitted references. Exclude unread snippets, fixture rows and duplicate trials from the count.                                                                         |
| [ ] Missingness                     | Separate event time and observation time. Require applicable scheduled coverage to be complete before reporting “not observed”. Preserve unknown, source unavailable and not applicable. Record gaps for truncation, outages, missing branches, late arrivals and incomplete pagination.                                                                                                                                                                                                                                                   |
| [ ] Gold labels and eval            | At least **20 human-labelled fact examples**, including negatives and unknowns. Retain label provenance, blind review, disagreements and adjudication. Freeze disjoint company and publisher splits. Quarantine corrections. Compare current and candidate versions on identical inputs with predeclared metrics, budgets and guardrails. Use untouched test once.                                                                                                                                                                         |
| [ ] Scientific review               | Report denominators, precision, recall, F1, abstention, prediction coverage, citation support and completeness, contradiction recall, false acceptance, cost, latency and failure slices. Show uncertainty and undefined metrics. Retain null, worse and inconclusive runs. Safety failures block promotion. Require human sign-off for any promotion.                                                                                                                                                                                     |
| [ ] Packet and independent decision | Restrict export to the frozen cohort. Open supporting and contrary evidence, unknowns, definition and agent versions, review decisions and next questions. Check human usefulness at fixed review time. Record reviewer, decision, defects and recovery. Public clues support hypotheses only. Exclude scores, outreach, confirmed internal-process claims, predictive and causal conclusions. Later outcome studies require separate approval and independently verified dated labels.                                                    |

## Recovery and rollback

Stop on missing proof, budget ambiguity, leakage or replay side effects. Preserve the failed revision and receipts. Disable affected versions for new work. Pause and stop the writer, back up SQLite with sidecars and the matching object manifest, then restore the last verified pair in fresh private storage with compatible code. Check integrity, foreign keys, object hashes and read-only replay before resuming. Record the new revision and recheck affected gates. For this test-only change, revert its commit to remove the gate.
