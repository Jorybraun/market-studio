# Market Studio: which employer should PIPEY research next?

**Product audit · 27 December 2026 · [revision inspected](https://github.com/Jorybraun/market-studio/tree/bff2302475c903f882d0fb4f64731de7cacfb7bb)**

**Start with [PIPEY](https://hire-pipe.com/), placing forward deployed engineers (FDEs) with employers.** To find a first customer, answer one question: which employer has a current, relevant opening, and what evidence would change that decision? A vacancy is not a recruiting mandate. Assume neither past placements nor candidate availability, consent or fee eligibility.

**Connect the posting to the right employer first.** An operator can already run an approved search and review a site. The same result cannot yet be opened as a verified company packet. A shared job-board domain could represent hundreds of employers. Capture the employer, posting ID and dated evidence before counting companies or asking who owns the role.

**Scope change, not shipped behavior.** The handoff starts with discovery. The [product brief](PRODUCT_BRIEF.md) extends this to reviewed research and evaluates UK buy-side advisory firms first. This proposal reverses the market order: PIPEY first, advisory as a second configuration. Share the evidence machinery, not market rules, data, approvals or outcomes. [H pp. 3, 28–31; S 00]

## What an operator can do now

| Surface | Working locally | Where it stops |
| --- | --- | --- |
| [Plan sources](../app/ingest/page.tsx) | Start on the canvas, interview or edit manually, test phrases and save a version. The [first-customer test](../browser/ingest.spec.ts) already covers candidate placement and FDEs. | The [local proposal](../lib/agents/source-planner/workflow.ts) suggests enterprise rollouts and custom integration, not proof of hiring. [Test flow](../lib/ingest/ops.ts) matches sample text; displaying a cohort card does not freeze one. |
| [Discovery](../app/discovery/page.tsx) and [acquisition](../lib/ingest/store.ts) | CSV and registry list comparison, replay and corrections are a separate baseline. The main workflow journals source branches and stores pages, hashes and receipts. | [Search, named sites and registry](../lib/ingest/collect.ts) have different access requirements. Reading a supplied site is not independent discovery. Paid acquisition is disabled. A snippet is not a visited page. |
| [Saved review](../app/research/saved/packet/route.ts) | Reopen by run and site. Inspect [checked bytes and exact excerpts](../app/research/saved/packet/evidence.ts), coverage and prior reviews. Save a note or passage verdict and [download the site review](../app/research/saved/Review.tsx). | Identity explicitly stays unverified. Optional [local reader and verifier](../lib/research/local.ts) check workflow wording, not actual practice. Feedback stays local, not in an evaluation suite. |
| [Company packet demo](https://github.com/Jorybraun/market-studio/blob/bff2302475c903f882d0fb4f64731de7cacfb7bb/app/research/packet.ts) | The example exercises enrichment, failed branches, citations and review. There are separate implementations for [registry decisions](../lib/registry/registry.ts), [enrichment](../lib/enrichment/index.ts), [readers](../lib/research/readers.ts) and [agent evaluation](../lib/evals/registry.ts). | The demo constructs its own frozen members, permissions and responses. These libraries are not a connected operator journey from saved runs. |
| [Signal watch](../lib/ingest/watch.ts) | An opt-in server timer reads local company events, deduplicates them and records research decisions. A separate [fictional sandbox](../lib/ingest/sandbox.ts) needs another approval to simulate a result. | No employer-board polling here. A supplied GB number is not a registry check. A supported finding, simulated reply or approval is neither a send nor a sale. |

## Three sections on the existing canvas

Keep the source planner alongside the work. Use the selected card's configuration and trace for detail, not another dashboard. Show **planned**, **ran**, **needs review** or **blocked** from the saved result, never from card position. [H pp. 28–30; [execution graph](../docs/ARCHITECTURE.md#execution-graph)]

1. **Plan — what are we looking for?** The interview asks what the team can deliver. Propose UK employers hiring engineers to ship production code with customers. Use a demos-only pre-sales role as the counterexample. Keep direct editing. Show scope, cost or unknown and stopping rule before external preview or run. Bind approval to the exact revision; edits require reapproval.
2. **Companies — which results belong together?** Keep source rows, unresolved sites and legal companies distinct. Open the original beside a proposed match. Link with register evidence, hold or reject with a reason. Freeze eligible IDs, exclusions, unresolved reviews and source coverage at a cutoff. Count observed companies, not total market size. Show new watch events here as changes awaiting review, never as automatic additions to the freeze.
3. **Review — what do we know?** Open one frozen member with dated claims, contrary passages, gaps and the next question. Distinguish observed wording, verifier judgment and human interpretation. Preserve corrections as new decisions. Export the reviewed snapshot, not the latest mutable site view. Send disputed examples to separate adjudication, not directly to training.

**First acceptance test, not a finding.** Adapt the archive's stale-listing case using fictional inputs. An index lists two London openings. A complete employer board confirms only the staff role, with duties in customer repositories. Retain both sources, flag the missing lead role and verify the employer separately. A failed board read instead leaves status unknown. With no evidence of hiring remit, the next question is “Which team owns this role?” No draft. A later correction changes the next snapshot only; replay the first without new calls. [S 00F, 03–04; [identity review](../lib/registry/review.ts), [cutoff tests](../tests/registry/cohort.test.ts)]

## Parallel work and dependencies

Follow the [existing ownership and order](../TICKETS.md#dispatch-and-stack), not a second implementation of the PDF's proposed stack. One integrator owns shared wiring. Each row ends with a testable handoff. [H pp. 34–37]

| Order | Independent work | Condition to move on |
| --- | --- | --- |
| 1 · After acquisition contracts | Registry owner maps saved observations to review and freeze. In parallel, planner owner tests FDE criteria and counterexamples; UI owner renders held, empty and partial states against fixed examples. | Same plan revision throughout. Two employers sharing a board host stay distinct. Fuzzy matches remain held. |
| 2 · After identity | Enrichment owner maps [frozen members](../lib/registry/cohort.ts) to the [reader input](../lib/enrichment/contracts.ts). Carry the exact register observation for namespace and number, not a hostname. Bind each source grant to member, purpose and scope. | A failed source leaves successful receipts intact. Replaying the same freeze adds no calls. Keep event time separate from observation time. |
| 3 · After evidence and enrichment | Reader owner checks one [staffing role](../lib/research/facts.ts) and its cited duties independently. Bind location and live status to board evidence, not the title. After deterministic checks pass, evaluation owner compares versions on fixed labels. | Reject finance titles and US-only roles. Preserve unknowns. A better average cannot override a safety failure. |
| 4 · After all three | Integrator connects the saved packet and evaluation report. Separate reviewers check the specification and implementation. | Reproduce the example above from the normal entry point, including restart and offline replay. Then seek separate live approval. |

**Improve one failure at a time.** Group review errors by source, identity, extraction or verification. Freeze examples by company and publisher, compare the proposed change against the current version at the same review budget, and retain null or worse results. Track citation support, false acceptance, abstention, cost and latency alongside the chosen primary metric. Use untouched cases once; only a human can promote. This tests research quality, not sales lift. [H pp. 23–27, 32–33; [evaluation rules](../docs/ARCHITECTURE.md#evals)]

## From a fresh event to a review

The archive reports a separate, zero-cost watcher for public Ashby, Greenhouse and Lever boards. The index is for mismatch checks. The queue and graph worker are **proposed**. Neither is evidence of a live integration here. [S 00S, 00F, 00Q, 02]

Start offline with two dated board snapshots. [Signal watch](../lib/ingest/watch.ts) keys events by GB ID, day, kind and URL and rejects conflicting rewrites. Two edits to the same posting in a day need distinct source revisions. Preserve the original, ignore identical repeats and create one review per genuine change. Only enable recurring reads after a separate scope and budget grant.

| Layer | PIPEY rule (stop at research today; handoff needs separate approval) |
| --- | --- |
| Event → signal | Preserve both board and index observations. A removed posting ends that opportunity; an outage is unknown. Check UK scope and customer-facing production code, not title alone. No vacancy means watch, not rejection. [S 02–03, 05] |
| State → owner | Read prior history and restrictions after the signal. State never triggers a run. Stop on opt-out or agency prohibition. Require two current independent sources tying a person to the team; a title alone is insufficient. [S 00, 04–05] |
| Channel → manual handoff | No generic inbox. Treat LinkedIn-first as a route, not another cohort. Bind evidence, recipient, channel and draft revision; invalidate on edits and recheck restrictions immediately before handoff. Lint cannot approve claims about candidates or fees. Only Jory sends manually. [S 00Q4–6, 06P; H pp. 30–31] |
| Feedback | Wrong team reopens ownership. Bounce suppresses the address, not an automatic channel switch. Silence requires fresh evidence. Do not pool recruiting results with consulting payments. [S 01; H pp. 7, 31] |

## Evidence and release decision

**Local only.** On the revision above, the [README fixture command](../README.md#repeat-verification) passed with Node 24.16.0: 200 unit/integration tests and 44 browser checks, including the [saved review and demo journeys](../browser/research-journey.spec.ts) and [watch tests](../browser/watch.spec.ts). The [two-model fixture](../tests/agents/readers.test.ts) and [live search](../browser/real-provider.spec.ts) were skipped. The [live planner test](../tests/agents/source-planner.test.ts) is a TODO. The manifest's named live enrichment, live reader and held-out reader/verifier gates have no matching test names in this revision.

**Real-provider and deployed acceptance remain pending.** Define a PIPEY-specific review set before any live run: current, removed, ambiguous, restricted and unavailable cases. Require independent review of employer matches, duties and citations; no false merges or restricted handoffs. Keep later verified commercial outcomes separate from research verdicts. No provider reads, spending, deployment or outreach are authorized by this audit.

**Second configuration.** The existing [advisory acceptance register](../evidence/ACCEPTANCE.md#real-provider-acceptance-matrix) requires ten canonical companies across two independent discovery routes, source receipts and gaps, a real approved planner run, twenty distinct real documents checked by reader and verifier, twenty human-labelled examples and independent packet review. It cannot certify PIPEY.

**Source key.** H = *Outbound Studio*, supplied 41-page research and engineering handoff, printed page numbers. S = *Systems Lab · GTM architecture*, supplied webarchive, diagram IDs dated 25 December 2026. Service states describe that snapshot, not fresh operational checks. Repository links identify the implementation or acceptance criterion behind each finding.
