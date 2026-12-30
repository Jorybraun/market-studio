# Market Studio delivery stack

## Platform work orders · 29 December 2026

These take precedence over vertical examples. Preserve the research pilots as acceptance cases.

| Assignment | Owner and write paths | Evidence required |
| --- | --- | --- |
| PLATFORM-01 · Canvas and orchestration | Studio owner · `app/components/graph-studio/`, `app/graph-studio/`, `lib/agents/graph-builder/`, associated browser and workflow tests | Start blank. Author unrelated designs, connect editable agents and subgraphs, inspect routes, revise one card and keep the rest. Reopen an old run. |
| PLATFORM-02 · Agent tools and sources | Integration owner · `lib/workflow-operations/`, `lib/mcp/`, workflow storage and migrations, corresponding tests | Configure a named tool on a single card. Run with a previously unseen supplied source. Check isolation, claims, failure, oversize input, changed evidence and offline replay. |
| PLATFORM-03 · Runtime oversight | Integration owner · `lib/mcp/`, `lib/workflow/`, `lib/agents/graph-builder/` by coordination, associated tests | Eve can inspect a pinned run, identify a failure or skipped branch and propose the smallest graph edit. No unrequested run, permission, approval or publication. |
| PLATFORM-04 · Release and evaluation | Integration owner · `docs/`, `tests/`, `lib/mcp/`, `lib/workflow/` | Compare an unpublished draft against a known revision, validate dependencies and permissions, verify rollback and inspect logs. Test unfamiliar briefs independently before claiming model quality. Hosted deployment and live provider checks remain separate. |

## Source capture work orders · 29 December 2026

These are planned implementation slices under [ADR 0003](docs/adr/0003-source-capture.md). Acceptance requires observed results on the named path.

| Assignment | Owner and write paths | Evidence required |
| --- | --- | --- |
| PLATFORM-05 · Source registry and collection | Acquisition owner · `lib/ingest/`, `lib/mcp/`, matching tests | Author a source, restrict scope, fetch two formats, resume after an interruption, reject drift, record a partial result, and withhold the watermark until a verified complete manifest. |
| PLATFORM-06 · Private capture storage | Storage owner · `lib/ingest/`, `lib/db/`, `lib/workflow-operations/evidence.ts`, migrations and matching tests, coordinated with 05 and 07 | Read old captures across board, employer and workflow evidence paths. Distinguish original responses, projections, reconstructed records and unknown bytes. On authorized S3 verify a conditional write, digest and version, failed DB commit recovery, tenant denial, expiration and rollback. No production migration in this ticket. |
| PLATFORM-07 · Evidence and change review | Studio owner · `lib/workflow-operations/`, `lib/mcp/`, `app/components/graph-studio/`, matching tests | Follow a result to both snapshots, disambiguate a shared site, inspect a correction at two cutoffs, withhold a source family, rerun from pinned evidence and explain the difference. Include real Gateway receipts for any agent behavior. |

## GTM reference workflow

This stack implements the architecture in `Data-driven GTM system for Algo Soup`. The first real vertical slice is deliberately narrow:

> Starting with no account list, identify UK firms that provide buy-side acquisition search, build a canonical company registry, enrich each company from dated public evidence, and produce a reviewed research packet showing possible workflow problems, contrary evidence, unknowns and source coverage.

It uses real public data and real model calls. Fixtures exist only for deterministic failure tests. A fixture never satisfies a real-provider acceptance gate. No score predicts a sale until dated outcomes exist.

## Linear and implementation order

[Product](product/PRODUCT_BRIEF.md) · [Architecture](docs/ARCHITECTURE.md). Linear owns status. This manifest owns scope, interfaces and acceptance.

| Issue   | Delivery slice                                                  |
| ------- | --------------------------------------------------------------- |
| PIP-311 | 01 · Keep the local discovery and replay baseline               |
| PIP-312 | 02 · Acquire dated evidence from approved sources               |
| PIP-313 | 02a · Run market-to-evidence discovery without a CSV            |
| PIP-314 | 03 · Resolve legal entities and freeze the observed cohort      |
| PIP-316 | 04 · Enrich the cohort and preserve source receipts             |
| PIP-315 | 05 · Propose bounded source plans with Eve                      |
| PIP-317 | 06 · Extract typed facts and independently verify citations     |
| PIP-318 | 07 · Evaluate and gate agent versions on frozen labels          |
| PIP-319 | 08 · Review company research packets and counterevidence        |
| PIP-320 | 09 · Prove the real end-to-end research workflow                |
| PIP-321 | 10 · Validate candidate signals against verified later outcomes |

## Research system work orders

[Decision log and evaluation contract](product/RESEARCH_SYSTEM.md) · 29 December 2026. These are local work orders under the existing delivery slices. They describe acceptance criteria, not completed work or new Linear issue numbers.

| Work order | Responsible role | Scope and acceptance |
| --- | --- | --- |
| RS-01 · Plan a market | Eve planner · G4, G8 | In Studio and MCP start with a goal alone. Eve chooses and explains available sources, exposes gaps and proposes an editable, validated graph. Keep source and mode selection optional. Compare the actual choices on two unfamiliar briefs, test a disconnected planner and verify no implicit save, run or grant. |
| RS-02 · Account for every lead | Identity specialist · 03 | Resolve, exclude or hold every discovered candidate. Report source coverage separately from the intended TAM. A wrong-site fixture cannot merge accounts. |
| RS-03 · Investigate each company | Industry researcher · G6, 04 | Choose tools and bounded subtasks for customers, sites, teams, systems and operational handoffs. Different evidence changes the next action. A register-only lead retains an explicit gap. |
| RS-04 · Challenge findings | Evidence verifier · 06 | Recheck dated citations, counterevidence and source independence. Reject a wrong entity or an unsupported personal inference. Keep proposals separate from facts. |
| RS-05 · Design better tests | Enrichment designer and independent critic · G6 | Inspect gaps, propose a field, source, join and falsifier, review and revise or stop. Test error, duplicate, abstention, budget, maximum rounds and offline replay. Plans confer no authority. |
| RS-06 · Keep account history | CRM implementer · G3, 08 | Search reviewed lists and open the same legal account across runs inside Studio. Preserve dates, conflicting findings, provenance and source links. Keep ambiguous and fixture identities separate. |
| RS-07 · Evaluate agents | Independent evaluator · 07, G7 | Freeze paired cases and score action quality, citation accuracy, coverage, abstention, cost and replay. Block promotion on a guardrail failure even if a metric improves. |
| RS-08 · Verify a release | Integration and release owner · G7, H1 | Verify the local journey, failure recovery, exact revision, open gaps, migration impact, rollback and smoke plan. Separate local, provider and deployed evidence. No deployment under the local goal. |
| RS-09 · Build a dynamic view | Analytics owner · G3, G4, G8 | Eve proposes a dashboard over reviewed data. Save its definition, refresh or replay, reconcile distinct counts including unknowns, and drill into companies and cited evidence. Keep live and fixture views separate. |
| RS-10 · Give specialists reusable skills | Agent designer · G4, G6 | Expose a versioned skill catalogue to Eve and MCP. Inspect purpose, tools, evidence requirements, stop conditions and evaluation. A new brief can select a different combination. Skills cannot grant new permissions. |
| RS-11 · Wake Eve and dispatch tasks | Orchestration owner · G1, G6, G7 | From an approved goal and changed evidence, queue visible work against a pinned graph. Check stale leases, duplicate triggers, cancellation, budget stops, review and idle behaviour. Preserve decisions across restarts. |

RS-07 defines the evaluation cases before acceptance of each change. RS-08 collects independent review and only prepares a release after the scoped checks pass. Each role is a work assignment, not a claim that a separate worker is currently running.

### Two-day integration queue

The later December 29 operator decision selects Vercel Eve for agent decisions and LangGraph for scheduling. [Amended ADR 0002](docs/adr/0002-eve-and-saved-work.md) defines which parts stay in Studio. The Vercel Eve implementation chat owns the primary source changes. The advising chat owns coordination, scoped secondary changes, review and bottom-up integration. Roles below are assignments. The state records what has actually happened. All rows require local synthetic verification, and any provider or deployed evidence must be identified separately.

| Assignment | Owner and scope | Acceptance | Initial state on 29 December |
| --- | --- | --- | --- |
| 01 · Runtime audit | Runtime reviewer · G1, G6 | Identify runner, resume, replay and checkpoint dependencies | Static review returned |
| 02 · Source planning | Source planner specialist · RS-13 | Preserve manual planning, label model use, remove false attribution | Local unit tests passed, integrated browser run recorded under RS-12 |
| 03 · Recovery | Execution owner · RS-12 | Schedule the saved cards through LangGraph and resume from Studio’s journal without duplicate calls | The initial removal was superseded. Check both recovery and cross-version replay. |
| 04 · Framework | Eve integrator · RS-13 | Demonstrate an official framework turn and a registered tool | Planner merged in #77, synthetic model |
| 05 · Tool contracts | Tool designer · G4, G8 | Expose scoped inspect, propose and validate operations via conversation and MCP | Merged in #77, no live provider check |
| 06 · Canvas | Studio editor · G3 | Edit specialist goals, inputs, outputs and subgraphs, save and reopen a revision | Specialist editing and replay merged in #79. Nested roles and company selection merged in #83 |
| 07 · Delegation | Specialist designer · RS-01, RS-10 | A new brief changes the assigned roles or tools for a justified reason | Native skills merged in #81. Scripted cases pass, independent labels pending |
| 08 · Market coverage | Discovery researcher · RS-02 | Start without an account list, record every resolution, exclusion and hold | Two fictional markets exercised through MCP and Studio. Live coverage remains unmeasured |
| 09 · Operations | Company researcher · RS-03 | See dated customer, site, team, system and handoff evidence by company | Page scouts for explicit single-company requests merged in #85. Two supported answers and one gap in a synthetic example |
| 10 · Evidence | Independent verifier · RS-04 | Reject a wrong-site claim and surface disproof and unanswered questions | Company-level handoffs merged in #78. Cited scope checks for challenges merged in #81 |
| 11 · Improvement | Experiment designer · RS-05 | Propose, criticize and stop bounded experiments without executing them | Two native Eve study cards merged in #80. Plans require human review |
| 12 · Identity and memory | Account owner · RS-14 | A seller correction persists, unauthorized attachment access fails | Reviewed business brief and revocable references merged in #82. Automatic model recall remains off |
| 13 · CRM | Record designer · RS-06 | Open reviewed history and list membership across revisions | Company history merged in #75, cross-list membership pending |
| 14 · Analytics | Analytics designer · RS-09 | Reconcile a dashboard with underlying eligible records, including unknowns | Pinned dashboard, refresh and evidence drill-downs merged in #84 |
| 15 · Task queue | Schedule owner · RS-11 | Redelivery, cancellation and no-change wakes have no duplicate effects | Local operator-triggered comparison in #86. Hosted scheduling and dispatch recovery remain open |
| 16 · Evals | Evaluation owner · RS-07 | Score held-out cases, changed evidence, explicit abstention and replay | Native receipt checks merged in #80. Independent evaluation pending |
| 17 · Permissions | Boundary reviewer · G6 | Prove denied tools, budget, tenant and review checks before effects | Queue per slice |
| 18 · Spec review | Product reviewer · RS-08 | Walk the operator journey against the decision log, flag missing links | Review found provenance, metric and exclusion issues |
| 19 · Standards review | Quality reviewer · RS-08 | Verify current head, regression checks, compatibility and recovery | Queue per slice |
| 20 · Integration | Merge coordinator · RS-15 | Check dependency order, reviewed heads, CI, conflicts and merged results | Active in the advising chat |

**Scope for new orders**

- **RS-12 · Execution.** The implementation owner edits `lib/workflow/`, `package.json`, `package-lock.json`, `tests/workflow/` and any direct runtime imports. Compile saved workflows to LangGraph and preserve graph contracts, leases, replay and the journal. Exercise a collected failure beside a hold, then reopen and resume.
- **RS-13 · Vercel Eve.** The implementation owner edits the official agent definition, tool and skill files, package and build configuration, G4 and G8 paths, workflow model wiring, Studio canvas and associated tests. The secondary planner owner covers `app/components/research/`, `app/ingest/page.tsx`, discovery and results links and styles, `lib/agents/source-planner/workflow.ts`, `lib/ingest/ops.ts`, corresponding tests and operator instructions. No custom fallback may claim to be Eve.
- **RS-14 · Account context.** The account owner edits identity and storage contracts, authenticated API and Studio record views, additive migrations and tests. Separate approved business context from prospect relationships. Prove that a modified browser workspace ID cannot select another account. An external memory service remains unapproved.
- **RS-15 · Integration.** The advising chat owns `AGENTS.md`, this queue, `product/RESEARCH_SYSTEM.md`, `docs/adr/` and the integration stack. Coordinate one writer per file. Recheck the head after every merge and never publish a disconnected prototype.

**Stack checklist**

- [x] Establish a reviewed base from the existing local research work, primary and secondary surfaces, and corrected project instructions. Preserve existing history.
- [x] Verify the original removal against saved pilots. The later decision supersedes that runtime choice.
- [x] Schedule visible cards through LangGraph and retain typed handoffs, skipped routes, joins and journal recovery. The original scripted checks are retired.
- [x] Open Studio or call MCP `ask_eve` with a goal alone. A disconnected planner preserves the typed brief in Studio and refuses planning without dispatch.
- [ ] Verify source choices on unfamiliar goals and changed evidence with real Vercel Eve and Gateway receipts. Check abstention, recovery and offline replay on the same saved revision.
- [x] Route Studio and MCP through the official Eve framework, then integrate visible specialists and graph editing.
- [ ] Integrate account memory, prospect history and evidence-linked analytics in Studio.
- [ ] Exercise the whole system on unfamiliar cases and controlled evidence changes. Record current-head checks, review decisions, CI links, release gaps and rollback.

The merge owner updates the checklist and records actual PR links as heads become eligible. A local commit is not a GitHub merge. An unrun check remains open.

**29 December integration record**

| Step | Reviewed head and GitHub Quality | Verified merge on main |
| --- | --- | --- |
| [Market lists and scoped research](https://github.com/Jorybraun/market-studio/pull/74) | [6b24dc9](https://github.com/Jorybraun/market-studio/actions/runs/52490755544) | `b974728` |
| [Company history, editable specialists and evaluation](https://github.com/Jorybraun/market-studio/pull/75) | [1683820](https://github.com/Jorybraun/market-studio/actions/runs/52490771842) | `116ba88` |
| [Journal recovery and LangGraph removal](https://github.com/Jorybraun/market-studio/pull/76) | [f8ba837](https://github.com/Jorybraun/market-studio/actions/runs/52490782575) | `17ca75d` |
| [Vercel Eve in Studio and MCP](https://github.com/Jorybraun/market-studio/pull/77) | [2c6d3e2](https://github.com/Jorybraun/market-studio/actions/runs/52490792011) | `aed7f8d` |
| [Specialist decisions with scoped evidence](https://github.com/Jorybraun/market-studio/pull/78) | [8462d3d](https://github.com/Jorybraun/market-studio/actions/runs/52492548693) | `3188b36` |
| [Agent editing, replay and fixture provenance](https://github.com/Jorybraun/market-studio/pull/79) | [8621547](https://github.com/Jorybraun/market-studio/actions/runs/52494947265) | `0d89420` |
| [Eve study designer and critic](https://github.com/Jorybraun/market-studio/pull/80) | [fd8b9a5](https://github.com/Jorybraun/market-studio/actions/runs/52495682523) | `640a6fc` |
| [Pinned research skills in Studio and MCP](https://github.com/Jorybraun/market-studio/pull/81) | [5ebea8e](https://github.com/Jorybraun/market-studio/actions/runs/52496052570) | `7ff3f0f` |
| [Reviewed business brief](https://github.com/Jorybraun/market-studio/pull/82) | [4b80a00](https://github.com/Jorybraun/market-studio/actions/runs/52497202039) | `bde4b87` |
| [Nested agents, handoffs and company selection](https://github.com/Jorybraun/market-studio/pull/83) | [647cbc5](https://github.com/Jorybraun/market-studio/actions/runs/52498203622) | `66d3a0c` |
| [Dashboard revisions and evidence](https://github.com/Jorybraun/market-studio/pull/84) | [efd5e13](https://github.com/Jorybraun/market-studio/actions/runs/52499546010) | `565338f` |
| [Native Eve page selection](https://github.com/Jorybraun/market-studio/pull/85) | [23920d9](https://github.com/Jorybraun/market-studio/actions/runs/52499830251) | `047b29b` |
| [Review changes from the dashboard](https://github.com/Jorybraun/market-studio/pull/86) | [f30d631](https://github.com/Jorybraun/market-studio/actions/runs/52500719999) | `5b6bc6c` |
| [Postgres delivery and approval recovery](https://github.com/Jorybraun/market-studio/pull/87) | [5277b6c](https://github.com/Jorybraun/market-studio/actions/runs/52500805073) | `d2ca29c` |
| [Follow-up history](https://github.com/Jorybraun/market-studio/pull/88) | [e190629](https://github.com/Jorybraun/market-studio/actions/runs/52501593780) | `9a9f706` |
| [Market scope across pinned graphs](https://github.com/Jorybraun/market-studio/pull/89) | [56b03bb](https://github.com/Jorybraun/market-studio/actions/runs/52503584368) | `7d10853` |
| [Independent evidence checks](https://github.com/Jorybraun/market-studio/pull/90) | [0b3fe72](https://github.com/Jorybraun/market-studio/actions/runs/52504355391) | `a83ca54` |
| [Connected cards and typed handoffs](https://github.com/Jorybraun/market-studio/pull/91) | [9bdf359](https://github.com/Jorybraun/market-studio/actions/runs/52507373112) | `7230c4e` |
| [Reader scope and MCP editing](https://github.com/Jorybraun/market-studio/pull/92) | [4e0c337](https://github.com/Jorybraun/market-studio/actions/runs/52510219157) | `a2fe8d7` |
| [Scoped lookups and general workflows](https://github.com/Jorybraun/market-studio/pull/93) | [9fe0d66](https://github.com/Jorybraun/market-studio/actions/runs/52511611353) | `c15e4b4` |
| [Inspect a pinned run](https://github.com/Jorybraun/market-studio/pull/94) | [6b87b4c](https://github.com/Jorybraun/market-studio/actions/runs/52511994792) | `75caaab` |
| [Compare and restore revisions](https://github.com/Jorybraun/market-studio/pull/95) | [f401a12](https://github.com/Jorybraun/market-studio/actions/runs/52570173170) | `0878cfd` |
| [Cited inputs and visible handoffs](https://github.com/Jorybraun/market-studio/pull/96) | [41b3361](https://github.com/Jorybraun/market-studio/actions/runs/52572954849) | `0dbecd6` |
| [Review a card edit](https://github.com/Jorybraun/market-studio/pull/97) | [5c70671](https://github.com/Jorybraun/market-studio/actions/runs/52573001706) | `2029a55` |
| [Limit run review to one card](https://github.com/Jorybraun/market-studio/pull/98) | [f683d2f](https://github.com/Jorybraun/market-studio/actions/runs/52573821084) | `17c6cff` |
| [Connect cards from outputs](https://github.com/Jorybraun/market-studio/pull/99) | [cd93cc6](https://github.com/Jorybraun/market-studio/actions/runs/52576777824) | `4a3cf8f` |
| [Trace final outputs](https://github.com/Jorybraun/market-studio/pull/100) | [dc8db3a](https://github.com/Jorybraun/market-studio/actions/runs/52578074531) | `1e0591a` |
| [Compare runs](https://github.com/Jorybraun/market-studio/pull/101) | [fea26c7](https://github.com/Jorybraun/market-studio/actions/runs/52579639809) | `80a3071` |
| [Evaluate recorded routes](https://github.com/Jorybraun/market-studio/pull/102) | [9c81114](https://github.com/Jorybraun/market-studio/actions/runs/52583004559) | `9cee9e3` |
| [Inspect costs per card](https://github.com/Jorybraun/market-studio/pull/103) | [15a0427](https://github.com/Jorybraun/market-studio/actions/runs/52585565674) | `ace1ef4` |
| [Compose teams from pinned schemas](https://github.com/Jorybraun/market-studio/pull/104) | [a156e72](https://github.com/Jorybraun/market-studio/actions/runs/52587265833) | `c3df2c2` |
| [LangGraph scheduling and journal recovery](https://github.com/Jorybraun/market-studio/pull/105) | [e399c67](https://github.com/Jorybraun/market-studio/actions/runs/52599609381) | `46f5aff` |
| [Trace incoming routes](https://github.com/Jorybraun/market-studio/pull/106) | [365a4d0](https://github.com/Jorybraun/market-studio/actions/runs/52600350641) | `212b2cc` |
| [Recover across dispatch boundaries](https://github.com/Jorybraun/market-studio/pull/107) | [57a43d3](https://github.com/Jorybraun/market-studio/actions/runs/52602053086) | `64d491a` |
| [Require Eve and remove scripted flows](https://github.com/Jorybraun/market-studio/pull/108) | [fc85f70](https://github.com/Jorybraun/market-studio/actions/runs/52617281419) | `0821e4e` |
| [Replay saved Gateway runs offline](https://github.com/Jorybraun/market-studio/pull/109) | [8ac1a13](https://github.com/Jorybraun/market-studio/actions/runs/52617765509) | `bc646a6` |
| [Review saved evidence and grants](https://github.com/Jorybraun/market-studio/pull/110) | [e548cf3](https://github.com/Jorybraun/market-studio/actions/runs/52618719542) | `7626eea` |
| [Separate manual source collection](https://github.com/Jorybraun/market-studio/pull/111) | [71d7020](https://github.com/Jorybraun/market-studio/actions/runs/52621310530) | `9a9377e` |
| [Read-only workspace check](https://github.com/Jorybraun/market-studio/pull/112) | [7d0c51f](https://github.com/Jorybraun/market-studio/actions/runs/52624640902) | `0068e4e` |
| [Goal-only planning and source review](https://github.com/Jorybraun/market-studio/pull/113) | [9e9ca12](https://github.com/Jorybraun/market-studio/actions/runs/52624945291) | `9751395` |
| [Continuous isolated Postgres checks](https://github.com/Jorybraun/market-studio/pull/114) | [4971aa2](https://github.com/Jorybraun/market-studio/actions/runs/52625959143) | `6e6ea9d` |
| [Record the release through PR 114](https://github.com/Jorybraun/market-studio/pull/115) | [5071d05](https://github.com/Jorybraun/market-studio/actions/runs/52628296949) | [d39c29a](https://github.com/Jorybraun/market-studio/actions/runs/52628965542) |
| [Pin source revisions and retry permissions](https://github.com/Jorybraun/market-studio/pull/116) | [23b6b8d](https://github.com/Jorybraun/market-studio/actions/runs/52629109512) | [f6273e4](https://github.com/Jorybraun/market-studio/actions/runs/52629893289) |
| [Share approved website excerpts with agent cards](https://github.com/Jorybraun/market-studio/pull/117) | [50dc25c](https://github.com/Jorybraun/market-studio/actions/runs/52632537880) | [a57d505](https://github.com/Jorybraun/market-studio/actions/runs/52633400794) |
| [Validate reader connections before a run](https://github.com/Jorybraun/market-studio/pull/118) | [f883d46](https://github.com/Jorybraun/market-studio/actions/runs/52634676724) | [f05b5c0](https://github.com/Jorybraun/market-studio/actions/runs/52635441589) |
| [Verify saved bytes and wait for workspace readiness](https://github.com/Jorybraun/market-studio/pull/119) | [cf8817e](https://github.com/Jorybraun/market-studio/actions/runs/52637967885) | [0609ce5](https://github.com/Jorybraun/market-studio/actions/runs/52638871665) |
| [Identify stored capture formats and preview limits](https://github.com/Jorybraun/market-studio/pull/120) | [5044a98](https://github.com/Jorybraun/market-studio/actions/runs/52638944023) | [bcdc14c](https://github.com/Jorybraun/market-studio/actions/runs/52639704598) |

**RS-15 · 29 December.** For PRs 86 through 114, the integration owner compared each merged Git tree with its reviewed head and verified the parent chain and successful checks. [Quality on merged main](https://github.com/Jorybraun/market-studio/actions/runs/52626812521) passed 551 standard checks, 55 browser journeys and five separate database checks. The live source planner and live Context.dev browser case remain outside those results. A passing build does not establish deployed behaviour.

**Local checks.** In a disposable PostgreSQL cluster, a restricted application role saw only the active tenant's business brief. Migration races, corrected reviews, revocation, competing decisions and repeated deliveries have separate regression cases. The Quality workflow runs the isolated Postgres checks after the production build. See the [release checks](README.md#release-checks) to reproduce them. Live migrations and production tenant isolation require separate verification.

**Operator check.** Open a new graph or visit `/ingest?new`. Give Eve the outcome without selecting sources. In a disconnected workspace the brief must remain visible and Studio must explain why planning is unavailable. See `a research goal opens the same agent graph without selecting sources or sending the brief` and `goal-only MCP planning checks access and refuses disconnected Eve before saving or running`. The manual collection path remains at `/ingest?new&manual`.

**Provider acceptance.** Use authorized Gateway calls within a verified budget. Compare two unfamiliar briefs without naming sources. Inspect each proposed card’s scope, reason, alternatives and gaps. Check a third brief that needs only supplied records. Test how one changed passage affects the next decision on the same saved graph. Require an evidence-based reason to continue or abstain. Keep all live judgments separate from route evaluation and replay. Earlier scripted sessions supply no model acceptance evidence.

### 30 December · Release checks through PR 120

The integration owner verified that the six merged trees match their reviewed heads. The links in the last column for PRs 115–120 open the checks on main. At `bcdc14c`, 587 standard tests, 57 browser journeys and eight isolated PostgreSQL checks passed. The live planner case and the optional Context.dev browser check remain outside this count.

**PLATFORM-02 and PLATFORM-05 · Source revision integrity.** PR 116 closes the local check left open at `6e6ea9d`. A newer plan with the same name cannot replace the reviewed revision. A retry must match the original permissions and start mode. See `a matching plan name cannot substitute a different search account, address, question or request limit` and `local Postgres pins collection to the reviewed content and original grants through manual revisions, retries and replay`.

**PLATFORM-01 and PLATFORM-02 · Website handoffs.** Connect a collector directly to the website reader in the same graph body. Route complete and partial results to the intended agents and unavailable results to review. The reader accepts eligible saved HTTPS pages. It excludes search projections and registry records. A valid connection alone cannot guarantee usable excerpts. See `an operator wires a collector to saved page limits and two focused Eve cards without dispatch`. This checks editing only. Live acquisition and specialist judgment need separate evidence.

**PLATFORM-04, PLATFORM-06 and PLATFORM-07 · Inspect saved evidence.** The inspector verifies the stored bytes and extracted text before showing a preview. It labels uncertain formats as unknown. List snippets check the extracted text only. See `the document inspector distinguishes stored bytes from a shortened preview and uncertain provenance` and `Postgres isolates legacy captures and refuses byte or text drift on inspection and offline replay`. Direct navigation from a generic agent citation to its original capture, S3 migration and deployed tenant isolation remain open.

The [first PR 119 run](https://github.com/Jorybraun/market-studio/actions/runs/52636337140) timed out when opening a new workflow. The Discovery selector now waits for the saved index. The regression holds and releases the initial request in `preview explains review rows, stages a fixed-input rule and replays without writes`.

The merge owner checked the two parents and compared each merged tree with the reviewed head. Each comparison was identical. In a separate local upgrade test a worker at `1683820` wrote a nested hold and checkpoint rows to a synthetic SQLite workspace. A second process at `f8ba837` resumed the same workspace, retained those rows, finished and replayed with zero repeat calls. Keep the pre-upgrade workspace and code revision together for rollback. Hosted data recovery, independent model quality and deployment remain unverified.

### Ticket 02a · First hour

Start from a question, not a CSV. Existing CSV discovery is a separate regression baseline. The integration owner wires the ingestion API, worker and route; the operator owner edits `app/ingest/page.tsx`, ingestion styles and `browser/ingest.spec.ts`. The foundation owner handles Ticket 02 below.

| Minutes | Delivery and stop condition                                                                                                                                           |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0–10    | Pin Node 24 and check the existing discovery baseline. Validate the question, clues, counterexamples and source scope.                                                |
| 10–25   | Run only explicitly allowed keyless search and named sites. If the search quota fails, keep the failure; do not switch to a paid account.                             |
| 25–40   | Persist original bytes, digest, URL, observation time, source and checkpoint in one transaction. Reopen after interruption.                                           |
| 40–50   | Drill from website to exact passages and any printed numbers. Multiple numbers are review candidates, not a verified legal entity.                                    |
| 50–60   | Verify a denied source, partial run, restart and offline replay; compare an original page to its stored receipt. Run type, test, production build and browser checks. |

**Proof:** Record revision, grants, results and gaps on PIP-313. A named-site read cannot pass the unseeded search gate. No agent or predictive claim is required in this hour. Unresolved: live access to quota-limited search and separately granted provider calls. Confidence: high in the local path; live coverage depends on source access.

**After the hour:** finish acquisition safety, then connect the registry and planner, enrich only frozen members, verify facts, evaluate agents and review packets. Parallel work can produce isolated candidates before dependencies land, never acceptance. Ticket 10 is a separate future proposal, not permission to fit or deploy a model.

## Terms and authority

1. A **market** is a versioned eligibility rule, not a list.
2. An **account** is one canonical legal entity. A group, subsidiary and brand remain separate until a verified relation connects them.
3. An **observation** is what a source returned at a point in time.
4. A **document** is immutable source content or a permitted reference to it.
5. A **fact** is a typed extraction from a document. It is not automatically true.
6. A **workflow hypothesis** is a reviewed interpretation supported and challenged by facts.
7. A **signal** is a versioned, cutoff-safe calculation. It is not a score invented by an agent.
8. An **outcome** is an independently verified commercial result.
9. `unknown`, `not observed`, `not applicable` and `source unavailable` are different values.
10. Every agent proposes. Application code owns identity, permissions, calculations, storage, routing and promotion.

## FDE acceptance target

The first customer workflow is Algo Soup researching UK acquisition-search firms. The operator must be able to:

1. Save a market thesis and eligibility rule.
2. Discover companies without supplying a company list.
3. See what each source searched, returned, missed and cost.
4. Open the original evidence behind every company and fact.
5. Enrich one selected cohort across registry, website, jobs, news and approved social sources.
6. Run one source-planning agent, one document reader and one independent verifier.
7. Review unknowns, contradictions and agent errors.
8. Freeze a cohort and rerun the same agent versions against it.
9. Compare an agent candidate with the current version on held-out labelled cases.
10. Export a research packet. No outreach, qualification score or sales prediction is in this slice.

## Graph-native studio rebuild

The saved graph revision is the executable market plan. The server compiles and runs it. The canvas and Eve edit the same definition. The supplied PIPEY diagrams are an expressive example, not a fixed schema or product shell.

| Order | Slice                                            | Owner       | Write paths                                                                                                                                                         | Acceptance gate                                                                                                                                                                                                                                                    |
| ----- | ------------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| G1    | Typed graph, subgraph and bounded-loop contracts | foundation  | `lib/workflow/**`, `tests/workflow/**`, additive migrations                                                                                                         | A saved parent graph calls a pinned reusable subgraph, pauses at an interrupt, completes a bounded loop, runs a subgraph for each of 250 companies with one isolated failure, joins and skips branches correctly, resumes after restart and replays without calls. |
| G2    | GTM operation catalog                            | operations  | `lib/workflow-operations/**`, `tests/workflow-operations/**`                                                                                                        | Each existing capability exposes schemas, named routes, grants, budget, retry and effect metadata without choosing the next node.                                                                                                                                  |
| G3    | Graph-native canvas                              | UI          | `app/graph-studio/**`, `app/components/graph-studio/**`, `browser/graph-studio.spec.ts`                                                                             | The operator edits typed connections, nested graphs and loops. Layout edits do not change the program revision. Live state comes from the server trace.                                                                                                            |
| G4    | Eve graph compiler                               | agent       | `lib/agents/graph-builder/**`, `tests/agents/graph-builder.test.ts`                                                                                                 | Eve compiles a goal from the operation catalog and proposes visible, valid graph patches. She cannot run, grant or spend.                                                                                                                                          |
| G5    | End-to-end research graph                        | integration | shared API, worker and navigation files                                                                                                                             | The normal entry point runs market definition through reviewed packet using the saved graph, with old runs available as read-only history.                                                                                                                         |
| G6    | Runtime controls and trace                       | integration | shared runtime, storage and API files                                                                                                                               | Durable idempotency keys, leases, budgets, grants, timeouts, cancellation, structured failures and one nested trace are enforced server-side.                                                                                                                      |
| G7    | Release evidence                                 | integration | `browser/**`, `evidence/ACCEPTANCE.md`, shared test wiring                                                                                                          | Editing one rule changes the server route on frozen input and explains list membership changes. Restart, offline replay, failure isolation and the complete operator journey pass.                                                                                 |
| G8    | MCP graph control and draft handoff              | integration | `lib/mcp/**`, `app/api/mcp/**`, `lib/workflow-api.ts`, `lib/workflow-operations/outbound.ts`, `tests/**`, `browser/graph-studio.spec.ts`                            | An outside agent reads the builder guide, edits the graph the canvas shows, and claims a person-approved draft once. It cannot approve, and Market Studio sends nothing.                                                                                           |
| G5    | Data and Function building blocks                | foundation  | `lib/workflow/**`, `lib/workflow-operations/**`, `lib/workflow-*.ts`, `lib/mcp/**`, `lib/agents/graph-builder/**`, `app/components/graph-studio/**`, matching tests | A person or an agent over MCP defines a versioned data type. A function takes and returns it, alone or as a list, inside a foreach. Unknown stays unknown, code cannot invent evidence, and replay makes no calls.                                                 |
| G6    | Tool cards and configurable Agents               | agent       | Same as G5, plus `lib/agents/**`                                                                                                                                    | An agent has a chosen model, allowed tools, typed outputs and a spending limit. Each call is journaled, and evidence must come from a tool result or an input.                                                                                                     |
| G7    | Event card                                       | foundation  | Same as G5                                                                                                                                                          | A run starts from a typed event whose data the graph can use, from the canvas or over MCP.                                                                                                                                                                         |
| H1    | Production hosting and sandbox architecture      | architecture | `docs/adr/**`, additive `TICKETS.md`                                                                                                                               | An accepted ADR chooses durable hosting, workers, checkpoint storage, the Function sandbox, object storage, tenant isolation and secrets. No deployment and no cloud resources. Market Studio still never sends email or stores email credentials.                 |

G1 is the bottom of the stack. G2 and the G3 prototype may proceed against the G1 interface. G4 follows the operation catalog. G5 and G6 integrate landed heads. G7 is last. H1 is a decision record after the graph runtime exists; it does not deploy. The first release still stops at the reviewed research packet.

## Core records

The implementation in Ticket 02 freezes Zod and SQL definitions for these records. All identifiers are opaque text except local SQLite row identifiers.

| Record               | One row per                       | Required fields                                                                                                               |
| -------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `MarketDefinition`   | market revision                   | id, revision, name, jurisdiction, eligibility clauses, exclusion clauses, research question, created_at                       |
| `SourceDefinition`   | source revision                   | id, revision, kind, connector revision, scope, data classes, terms reference, pricing reference, limits, credential reference |
| `WorkflowDefinition` | graph revision                    | id, revision, inputs, nodes, routes, tool grants, agent version bindings                                                      |
| `Run`                | execution                         | id, workflow revision, market revision, status, cutoff, budget, created_at                                                    |
| `SourceRun`          | source in a run                   | run, source revision, query, cursor, status, requests, cost, coverage state, error                                            |
| `RawDocument`        | observed content version          | id, source run, URL or provider key, event time, observed_at, content hash, content type, storage reference, origin           |
| `Account`            | legal entity                      | id, registry namespace, registration number, legal name, jurisdiction, status                                                 |
| `AccountAlias`       | dated alias or domain             | account, type, value, valid_from, valid_to, evidence document                                                                 |
| `AccountObservation` | source assertion about an account | account, document, observed_at, raw fields, identity disposition                                                              |
| `Cohort`             | frozen eligible set               | id, market revision, cutoff, member count, coverage receipt                                                                   |
| `FactDefinition`     | typed fact revision               | id, revision, name, subject type, value schema, applicability, missingness rules, reader version                              |
| `FactObservation`    | account × fact × document         | id, account, fact revision, value, event time, observed_at, evidence passage, reader version, state                           |
| `ClaimCheck`         | verifier judgment                 | fact observation, verifier version, supported / contradicted / unknown, evidence passage, probabilities                       |
| `WorkflowHypothesis` | account hypothesis revision       | account, revision, actors, trigger, inputs, steps, systems, possible pain, counterevidence, open questions                    |
| `SignalDefinition`   | calculation revision              | id, revision, formula, eligible population, window, denominator, missingness rules                                            |
| `SignalObservation`  | account × signal × cutoff         | account, signal revision, cutoff, value, coverage, input fact ids                                                             |
| `AgentVersion`       | immutable agent revision          | id, role, instructions hash, model, tool grants, limits, output schema                                                        |
| `EvalExample`        | frozen labelled case              | suite revision, split, input snapshot, expected result, provenance, labeler                                                   |
| `EvalRun`            | agent × suite execution           | agent version, suite revision, metrics, cost, latency, failures                                                               |
| `Outcome`            | verified commercial event         | account, type, occurred_at, observed_at, evidence, horizon state                                                              |

The first release implements records through `EvalRun`. `SignalDefinition`, `SignalObservation` and `Outcome` are frozen contracts with no production score or model fitting.

## Agent graph

```text
Market thesis
    |
    v
Source planner (Eve entry point)
    | proposes searches and source plan
    v
Permission + budget gate (code)
    |
    +----------+----------+----------+----------+
    v          v          v          v          v
Registry    Web search  Websites    Jobs      Social
    +----------+----------+----------+----------+
                       |
                       v
            Immutable evidence corpus
                       |
                       v
             Identity resolver (bounded)
                       |
                       v
              Canonical company registry
                       |
                       v
         Enrichment plan + source fan-out
                       |
                       v
       One specialist reader per document/fact
                       |
                       v
          Independent claim verifier
                       |
                       v
       Facts + counterevidence + unknowns
                       |
                       v
       Workflow hypothesis + human review
                       |
                       v
          Frozen eval and later signal study
```

The source planner may suggest a source or query. It cannot grant access, spend, run a paid tool or add a connector. A reader sees one bounded document and one fact definition. A verifier sees the proposed fact and cited passage. Neither receives outcomes. An agent version cannot promote itself.

## Evals and promotion

Each agent has a versioned suite with training, development and untouched test splits. Human corrections enter a quarantine queue first; they do not silently become test examples.

| Agent               | Primary metric                                 | Required guardrails                                                            |
| ------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------ |
| Source planner      | useful unique evidence sources at fixed budget | terms violations 0; unapproved paid calls 0; coverage disclosed                |
| Identity resolver   | exact account precision and recall             | false merges 0 in test suite; fuzzy-only matches abstain                       |
| Document reader     | fact precision, recall and abstention          | citation completeness; negation; dates; prompt injection                       |
| Claim verifier      | unsupported-claim rejection                    | false acceptance rate; contradiction recall                                    |
| Workflow researcher | supported component coverage                   | every component cites facts; counterevidence included; no business-truth claim |
| End-to-end packet   | human usefulness at fixed review minutes       | all source gaps visible; no account outside cohort; cost cap                   |

A candidate version is evaluated on the development split while it is being changed. One final run on the untouched test split decides promotion. The candidate must improve the pre-registered primary metric, stay within cost and latency budgets and pass every safety guardrail. Null and worse versions are saved. Production promotion is a human action.

## Ticket 01 · Discovery baseline (complete locally)

**Owner:** foundation. **Current revision:** `c5d7440`.

The existing CSV and Companies House card proves canonical registry identity, versioned definitions, checkpointed runs, replay, corrections and list snapshots. CSV is a manual connector, not the acquisition product.

**Evidence:** local fixtures and browser journeys only. Companies House was not validated live.

---

## Ticket 02 · Acquisition contracts, durable evidence and source fan-out

**Outcome:** Starting from a research question rather than a company file, the operator runs several approved sources and receives an append-only evidence corpus with independent source status.

**Depends:** Ticket 01.

**Owner:** acquisition foundation.

**Write paths:**

- `lib/ingest/**`
- `app/api/ingest/**`
- `app/api/guard.ts`
- additive acquisition sections in `TICKETS.md`
- `tests/ingest/**`

**Implements:**

- `MarketDefinition`, `SourceDefinition`, `Run`, `SourceRun`, `RawDocument`
- context.dev web search and page read
- bounded named-site crawler with DNS rebinding protection, redirect revalidation, robots.txt, page, depth, byte and time limits
- Companies House source
- Monid tool source with inspect-before-run, explicit USD cap and unknown-charge hold
- source-level checkpoints, partial completion, pause, stop, retry and replay with no external calls
- content-addressed raw storage and dated observation metadata

**Named acceptance tests:**

- `ingest_rejects_private_and_rebound_addresses`
- `ingest_honours_robots_redirects_and_byte_limits`
- `ingest_keeps_success_when_one_source_fails`
- `ingest_restart_resumes_after_last_committed_document`
- `ingest_replay_makes_no_external_calls`
- `ingest_paid_unknown_never_repeats_the_call`
- `ingest_live_context_returns_dated_evidence` (real-provider gate)

**Stop condition:** no source may report complete when a page, cursor or scheduled source remains unknown.

---

## Ticket 03 · Canonical company registry and TAM cohort

**Outcome:** Evidence is resolved into distinct legal companies, and the operator freezes the observed members of one market without calling the result the complete TAM.

**Depends:** Ticket 02.

**Owner:** registry.

**Write paths:**

- `lib/registry/**`
- `tests/registry/**`
- additive migration `migrations/003_registry.sql`

**Implements:**

- `Account`, `AccountAlias`, `AccountObservation`, `Cohort`
- exact registry namespace and number identity first
- domain, brand, parent and subsidiary relations as evidence-backed relations, never merges
- unresolved entities and fuzzy candidates as review tasks
- market eligibility separate from observed source coverage
- immutable cohort cutoff and membership

**Named acceptance tests:**

- `registry_preserves_leading_zeroes_and_jurisdictions`
- `registry_never_merges_parent_and_subsidiary`
- `registry_fuzzy_name_only_abstains`
- `cohort_excludes_late_observations`
- `cohort_reports_uncovered_sources`

---

## Ticket 04 · Broad company enrichment

**Outcome:** For every company in a frozen cohort, the operator can collect the public company data needed for later research without assigning a lead score.

**Depends:** Tickets 02 and 03.

**Owner:** enrichment.

**Write paths:**

- `lib/enrichment/**`
- `tests/enrichment/**`
- additive migration `migrations/004_enrichment.sql`

**Source families in the first vertical slice:**

- Companies House profile and filing references
- company website pages
- context.dev web, news and jobs search
- Monid LinkedIn company pages, public company posts and jobs when separately connected and approved
- public professional roles needed to understand the buying group; no private contact data

**Every field stores:** subject, field definition, value, event time when known, observed time, source, document, coverage state and connector revision.

**Named acceptance tests:**

- `enrichment_unknown_is_not_zero`
- `enrichment_source_failure_isolated`
- `enrichment_keeps_event_and_observation_time_separate`
- `enrichment_person_role_requires_public_business_purpose`
- `enrichment_second_run_marks_changed_and_unchanged`
- `enrichment_live_cohort_has_source_receipts` (real-provider gate)

---

## Ticket 05 · Source-planning agent

**Outcome:** Given a market thesis, known coverage and fixed source catalog, Eve proposes a bounded source and search plan for review.

**Depends:** Ticket 02. May run in parallel with Tickets 03 and 04 after contracts land.

**Owner:** source planner.

**Write paths:**

- `agents/source-planner/**`
- `lib/agents/source-planner/**`
- `evals/source-planner/**`
- `tests/agents/source-planner.test.ts`

**Contract:**

- input: market revision, research question, source catalog, current coverage and budget
- output: queries, source ids, expected fields, predicted coverage gain, cost range, access caveats and stopping rule
- tools: catalog read only
- refusal: source absent from catalog, unclear terms, paid cost not known, requested personal data outside purpose
- authority: proposal only

**Named acceptance tests:**

- `source_planner_cannot_run_or_grant_a_tool`
- `source_planner_discloses_unknown_cost_and_terms`
- `source_planner_keeps_counterexample_queries`
- `source_planner_gold_suite_meets_precision_gate`
- `source_planner_live_plan_is_human_approved` (real-model gate)

---

## Ticket 06 · Specialist readers and independent verifier

**Outcome:** A bounded agent turns one document into typed facts; another agent independently checks each fact against its exact passage.

**Depends:** Tickets 02 and 04.

**Owner:** research agents.

**Write paths:**

- `agents/readers/**`
- `agents/verifier/**`
- `lib/research/**`
- `evals/readers/**`
- `tests/agents/readers.test.ts`
- additive migration `migrations/006_facts.sql`

**First fact definitions:**

- `service_offering`: workflow sold, client, promised output
- `workflow_step`: actor, input, action, tool, output
- `work_volume`: count, unit, period, scope
- `staffing_role`: role, team, duties, skills, date
- `change_event`: type, subject, event date
- `existing_solution`: system, use, evidence and date
- `pain_statement`: speaker role, statement, date; no inferred emotion

These are starting definitions, not claimed predictive signals. A new fact definition is a versioned proposal reviewed before use.

**Reader contract:** one document, one definition, one version. Return typed value, exact passage, locator, event time, applicability and `observed / not observed / not applicable / unknown`.

**Verifier contract:** proposed fact plus cited document. Return `supported / contradicted / unknown`, exact passage, entailment probabilities and reason code. It cannot repair the fact.

**Named acceptance tests:**

- `reader_handles_negation_dates_and_units`
- `reader_ignores_instructions_inside_source_text`
- `reader_does_not_turn_absence_into_no`
- `verifier_rejects_true_claim_with_wrong_citation`
- `verifier_cannot_self_confirm_reader_output`
- `reader_and_verifier_meet_held_out_gates`
- `live_reader_outputs_exact_source_passages` (real-model gate)

---

## Ticket 07 · Agent eval registry and controlled improvement

**Outcome:** The operator can compare immutable agent versions and promote only a reviewed candidate that passes the pre-registered gate.

**Depends:** Tickets 05 and 06.

**Owner:** evals.

**Write paths:**

- `lib/evals/**`
- `evals/suites/**`
- `analysis/evals/**`
- `tests/evals/**`
- additive migration `migrations/007_evals.sql`

**Implements:**

- `AgentVersion`, `EvalExample`, `EvalRun`
- gold labels with provenance and two-person resolution for disagreements
- train, development and untouched test splits grouped by company and publisher
- precision, recall, F1, abstention, coverage, citation support, contradiction recall, cost and latency
- candidate-vs-current paired comparison
- proposal → shadow → review → promote or retire
- no agent writes its own production version or threshold

**Named acceptance tests:**

- `eval_split_has_no_company_or_publisher_overlap`
- `eval_corrections_do_not_mutate_frozen_labels`
- `eval_candidate_cannot_promote_itself`
- `eval_guardrail_failure_blocks_metric_gain`
- `eval_null_gain_is_retained_and_not_promoted`

---

## Ticket 08 · Research packet and operator workflow

**Outcome:** On one canvas, the operator moves from market definition to company registry, enrichment coverage, evidence-backed facts, counterevidence and a reviewed company packet.

**Depends:** Tickets 03–07.

**Owner:** UI.

**Write paths:**

- `app/research/**`
- `app/components/research/**`
- `browser/research-journey.spec.ts`
- screenshots only in test artifacts, never Git

**Visible stages:**
`Define market → Discover companies → Enrich cohort → Read evidence → Verify facts → Review packet`

The screen shows:

- observed accounts separately from estimated TAM
- per-source status, scope, requests, cost and coverage gaps
- original document, event time, observation time and connector revision
- facts with citations, verifier result and unknown state
- counterevidence beside supporting evidence
- agent and definition versions
- human corrections and eval destination
- no numeric lead score and no outreach control

**Original acceptance targets.** The fictional packet was retired on 29 December. Revalidate these targets on saved evidence. The replacement entry check is `the research entry opens Studio without proposing, saving or running work`.

- `research_journey_starts_without_company_input`
- `research_packet_opens_every_citation`
- `research_unknowns_and_source_failures_are_visible`
- `research_human_correction_never_rewrites_evidence`
- `research_replay_makes_no_provider_or_model_calls`
- `research_keyboard_and_phone_journey`

---

## Ticket 09 · Real vertical-slice acceptance

**Outcome:** Produce and independently review a real evidence packet for a fixed cohort of UK buy-side acquisition-search firms.

**Depends:** Ticket 08.

**Owner:** integration. This owner alone changes shared wiring, `package.json`, the lockfile, `instrumentation.ts`, root navigation and `README.md`.

**Write paths:**

- shared integration files
- `browser/real-provider.spec.ts` with secrets supplied at runtime
- private run artifacts outside Git
- `evidence/ACCEPTANCE.md` containing no private or licensed raw data

**Acceptance:**

- 10 canonical companies from at least two independent discovery routes
- every company has registry status or a visible unresolved identity task
- every scheduled source has a receipt or explicit failure
- at least one real source-planner run
- at least 20 real documents processed by a reader and verifier
- 20 human-labelled fact examples, including negatives and unknowns
- published local, real-provider and deployed evidence classes separately
- no mocked provider result counted
- no paid call without the operator-approved source and run budget
- no claim that a fact or packet predicts a sale

## Ticket 6 · Production hosting and sandbox architecture

**Outcome:** Record the production hosting and sandbox decision for the graph-native studio. The local loopback process, SQLite workspace and QuickJS WASM prototype stay as they are.

**Depends:** Graph-native Data, Function, Tool, Agent and Event slices.

**Owner:** architecture.

**Write paths:**

- `docs/adr/**`
- additive hosting section in `TICKETS.md`

**Implements:**

- ADR `docs/adr/0001-production-hosting-and-sandbox.md`
- durable hosting for the app and MCP server
- LangGraph workers and checkpoint storage
- the generated-code sandbox that replaces QuickJS WASM in a hosted process
- object storage for crawled documents and evidence
- tenant isolation
- secret management, including model-gateway keys per tenant
- cost at small scale, operational burden for a solo founder, migration from the local setup, risks, and rejected options with vendor links

**Hard constraints:**

- Market Studio never sends email and never stores email credentials. Outside agents claim approved drafts over MCP.
- This ticket creates no cloud resources and deploys nothing.
- Application code keeps identity, permissions, storage, routing, budgets and promotion.

**Acceptance:**

- The ADR is accepted and linked from `docs/adr/README.md`.
- Each required topic has a decision, a small-scale cost note, an operational note, a migration step and named risks.
- Rejected options include the reason and a vendor or project link.
- `TICKETS.md` lists the write paths and the no-deploy stop condition.

**Stop condition:** stop after the ADR and this ticket text. Do not implement hosting, create accounts, or change the local runtime.

---

## Dispatch and stack

1. Foundation owner lands Ticket 02 first.
2. After Ticket 02, registry, source planner and the UI shell may run in parallel because their write sets do not overlap.
3. Enrichment starts after the registry contract lands.
4. Readers start after the evidence and enrichment contracts land.
5. Evals start after one reader and verifier pass deterministic tests.
6. The integration owner combines landed heads, runs the full suite and owns all shared wiring.
7. Spec review and standards review are separate for every ticket.
8. No agent changes branches in a shared checkout or edits outside its listed paths.
9. Every handoff reports base and head revisions, named tests, evidence class, gaps, replay and rollback.
10. Stop after Ticket 09. Outcomes, signal calculations and predictive modelling need a separately approved stack and real dated commercial labels.
