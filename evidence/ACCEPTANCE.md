# Ticket 1 · PIPEY prove-out over MCP

Local and real-provider evidence are separate. Details are in [PIPEY_TICKET1.md](PIPEY_TICKET1.md).

Approved hosts: Companies House, Ashby, Greenhouse, Databricks careers, Artificial Labs, Synthesia. Hard model cap: USD $5.00. LinkedIn is not a first-party signal.

| Class         | Tested revision and UTC window  | Command, environment and scope                                                          | Result, denominators, gaps and private receipt reference                                                                                                       | Independent reviewer and decision |
| ------------- | ------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Local         | e395052 on 27 Dec 2026, Node 24 | `vitest` ingest tests; local MCP `save_data`, `check_graph`, `save_graph`, `send_event` | Extraction and robots tests passed. Feedback graph `pipey-feedback@1` routed bounce, reply and no-response. Research graph was not saved: model not connected. | Pending                           |
| Real-provider | 27 Dec 2026                     | Live HTTPS reads of the approved hosts. No model call.                                  | Six companies checked. Synthesia has no live first-party FDE role. Model spend $0.00 because `AI_GATEWAY_API_KEY` was missing.                                 | Pending                           |
| Deployed      | —                               | Not deployed                                                                            | Not attempted                                                                                                                                                  | —                                 |

## Scale discovery, 27 Dec 2026

Real-network, no model calls, USD $0.00. The 131-company hand list was used only as an answer key after discovery. It was not an input.

This run cannot produce hundreds of qualified leads. It found **2,512** candidate names, almost all from the sponsor register, and **34** companies with a UK-looking board plus an FDE-type or adjacent title. After a stricter check that the sampled role location itself is UK or EMEA, precision on 30 qualified rows was **22/30**. Recall against the 131 was **56/131** found by any route, and **40/69** of the rows marked `active_fde_jd`. New qualified companies not in the 131: **11**, not 20.

| Route                                         | Attempts   | OK  | Failed | Candidates | What it actually returned                                                                                 |
| --------------------------------------------- | ---------- | --- | ------ | ---------- | --------------------------------------------------------------------------------------------------------- |
| Keyless Context.dev search                    | 20 queries | 9   | 11     | 79         | HTTP 429 on 11 queries. Successful queries returned at most 10 hits.                                      |
| Public FDE feed `hire-pipe.com/fde-jobs.json` | 1          | 1   | 0      | 46         | Feed reported 56 boards checked. This feed is not a Market Studio card.                                   |
| Home Office sponsor CSV, 24 Dec 2026          | 1          | 1   | 0      | 2,394      | Skilled Worker rows whose organisation name matched a tech/software word. A licence is not an open role.  |
| Live ATS board read for discovered slugs      | 79         | 67  | 12     | 67         | Ashby, Greenhouse, Lever public JSON. Failures included oversized compressed boards and invalid postings. |
| Companies House search                        | 0          | 0   | 0      | 0          | `COMPANIES_HOUSE_KEY` was absent.                                                                         |
| Workable                                      | 0 boards   | 0   | 0      | 0          | Search did not yield a Workable board slug, and the product has no Workable reader.                       |

Qualification used deterministic rules only: the company had some UK or London text, and a live board title matched forward deployed, FDE, deployment engineer, solutions engineer, or field engineer. That rule is too loose. Cohere’s Japan posting, Exa’s San Francisco posting, and Ramp’s New York posting were counted because another posting or the board text mentioned the UK.

Answer-key recall:

- Found by any route: 56 of 131.
- Missed examples: 9fin, AssemblyAI, Cogna, Attio, BVNK.
- Found and later qualified: 19 of 131.
- Sponsor-only hits, such as Artificial Labs, did not by themselves prove an open FDE role.

New qualified companies, all 11:

- hcompany, `https://jobs.ashbyhq.com/hcompany/53ef301a-ba59-4352-b5f0-bb7f3b6dc9df` (Paris, not UK)
- agon, `https://jobs.ashbyhq.com/agon/fe2b91cf-47a9-4ec1-81cf-401ca0a677af`
- pagerduty, `https://job-boards.greenhouse.io/pagerduty/jobs/6217049004`
- addepar1, `https://job-boards.greenhouse.io/addepar1/jobs/8925068002` (Salt Lake City)
- staffbase, `https://job-boards.greenhouse.io/staffbase/jobs/8907771002`
- ketch, `https://job-boards.greenhouse.io/ketch/jobs/4547722009`
- meter, `https://jobs.ashbyhq.com/meter/a5e602e4-4cd8-4593-8529-e7e6d5581f05`
- Ramp, `https://jobs.ashbyhq.com/ramp/8efd3a0a-fc66-46e2-9415-bffba10e2919` (New York)
- Legora, `https://jobs.ashbyhq.com/legora/3f80dbce-825a-45f9-8180-f3dcfc153086`
- Harvey, `https://jobs.ashbyhq.com/harvey/8407b840-8645-471b-8bbf-f4c6c8861a2d` (title was Forward Deployed Investment Professional)
- Notion, `https://jobs.ashbyhq.com/notion/0439c4a6-7a8e-4ffa-8cfd-28ce373acbd5` (manager title)

There were not 20 new qualified companies to list.

Precision sample of 30: 29 job pages were live and named the role. Palantir’s page read failed with `Private or reserved address` because `jobs.lever.co` resolved to the VM’s synthetic DNS range. 22 of 30 had UK or EMEA in the role title or location. The other failures were non-UK locations.

People layer: **1 of 34** qualified companies had a hiring-manager or “reports to” phrase in the job text. Market Studio has no card that finds a hiring owner. `choose-contact` only picks from a supplied contact list and expects an email. Finding a name and title would need a reader over the job post and company pages, with unknown when no person is named, and no email collection.

Throughput: about 446 seconds for search, the sponsor CSV, 79 board reads, and 30 page checks.

What blocks hundreds of qualified leads:

- The product board watchlist is 7 curated employers, not an open ATS index.
- Keyless search is capped at 10 results and rate-limited.
- Sponsor names do not prove an opening.
- UK qualification has to use the role location, not any UK mention on the board.
- Large Ashby and Greenhouse boards can exceed the reader’s compressed-response limit.
- No owner-finding card exists.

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
