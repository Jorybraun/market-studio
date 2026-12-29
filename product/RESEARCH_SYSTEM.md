# Market Studio research system

## Decision log · 29 December 2026

The research system helps operators investigate a market and decide which companies need attention. Read it alongside the [product brief](PRODUCT_BRIEF.md), [work orders](../TICKETS.md#research-system-work-orders), [architecture](../docs/ARCHITECTURE.md) and [hosting decision](../docs/adr/0001-production-hosting-and-sandbox.md). A design decision here describes intended behaviour. Verification belongs in the linked tests and release record.

### Decisions and acceptance checks

Work order numbers refer to the [local delivery stack](../TICKETS.md#research-system-work-orders).

| Segment | Decision or correction | Work order and proof |
| --- | --- | --- |
| 1 · Why the product exists | Find leads for bespoke automation engagements. Start with no account list and narrow to the businesses that warrant further investigation. | RS-01, RS-02. Show the target, discovered, held, excluded, researched and unresolved populations. |
| 2 · Scope of a run | One market run should cover every eligible company. Do not make the operator set up a graph per company. Allow an explicit deep dive. | RS-01, RS-03. One reviewed list across multiple companies with distinct next steps. |
| 3 · First principles | Work backward from a failure that could happen at a particular site. Name the trace it would leave, a competing explanation and a disproof. | RS-03, RS-04. A documented mitigation changes the next question. |
| 4 · Depth and sources | Map customers, channels, operating sites, products, teams, roles, systems, volumes and handoffs. Explain which fields are accessible, through what source and with what permission. | RS-03. Show dated links and explicitly missing fields, without invented examples presented as findings. |
| 5 · Professional posts and bots | A public post or an authorized bot result may suggest an investigation. Verify independently before promoting anything to a fact. | RS-04. A bot claim without independent support stays unverified. No bot messages authorized. |
| 6 · Which graph | The agent graph runs work. The account history preserves evidence and relationships across runs. Keep those responsibilities distinct. | RS-01, RS-06. A new graph revision must leave older company evidence intact. |
| 7 · Eve and LangGraph | Give the operator one conversational entry point. Let Eve compose visible specialists with tools and select follow-ups. The final 29 December correction selects LangGraph for scheduling saved cards. Keep validation and replay deterministic. | RS-01, RS-03. Demonstrate a different assignment on changed evidence and the same result on journal replay. See the superseding runtime decision below. |
| 8 · Specialist skills | Separate roles by goal and reusable skill. A skilled investigator knows when to use a tool, how to test a claim, how to delegate and when to abstain. | RS-10. Inspect skill versions, assignments and allowed tools. Exercise an unseen market. |
| 9 · Better enrichment over time | A dedicated designer proposes ways to close recurring gaps. An independent critic can reject, revise or shortlist. Record unsuccessful experiments. | RS-05. A planning-only run must neither execute tests nor spend on data sources. |
| 10 · Integrated CRM | Borrow Attio’s distinction between shared company records, list membership and filtered views. Preserve relationships, history and disagreements in Studio. | RS-06. Open the same company from two lists and inspect each run. No external report application. |
| 11 · Storage and analytics | Store dated, typed evidence once and let a separate analytics specialist propose dashboards. A chart opens the exact population and evidence that produced it. | RS-09. Refresh and reproduce a selection, including unknowns. AG-UI is an option for presenting updates. |
| 12 · Evals | Measure the quality of agent decisions, grounding, coverage, cost and stopping behaviour. A passing software test alone does not establish model quality. | RS-07. Use held-out labels, changed-evidence pairs and failure cases. |
| 13 · Software factory | Turn changes into scoped work orders with distinct owners, a reference case, independent review, tests, evidence and a handoff. Keep coordination in the shared Slack thread. | RS-01 through RS-10. Record tested revisions, results, remaining risks and owner for each handoff. |
| 14 · Deployment | Prepare a repeatable release process and demonstrate recovery. Keep authorization for local work separate from approval to deploy. | RS-08. A local build cannot establish hosted readiness. |

### What success looks like

A user tells Eve which market they want to understand and what might be going wrong. From that conversation or MCP, Eve proposes editable agent cards and connections in Studio. After review, one saved system discovers companies, follows relevant evidence for every eligible account and returns a useful lead list. The operator opens any company to see what happened, why it matters, what challenges the conclusion and which question to ask next.

The first two test scenarios cover food and beverage manufacturers and field service companies with roughly 10–250 employees. Treat size as a target attribute. An unknown headcount stays unknown. The earlier UK acquisition advisory pilot remains a regression case.

### Decisions

| Decision | Observable consequence |
| --- | --- |
| Start with a market and no lead list | Define the intended TAM, geography, exclusions and evidence requirements. Report observed coverage separately. Every candidate has a disposition. A single-company investigation requires an explicit request. |
| Keep the platform general | A new industry changes the research questions, source selection and assignments. A company name, pilot phrase or example graph cannot determine a production route. |
| Eve owns the plan | She can choose specialists, delegate a bounded question, request missing or contrary evidence, revise the plan, stop or abstain. A specialist has its own goal, prompt, model, allowed tools, scope, limits, input and output contract. Show these as editable cards. |
| Keep execution reproducible | Studio executes approved work using pinned contracts. Code validates identity, scope, permissions, types, budgets, evidence, limits and routing. Preserve the selected plan and recorded effects. A fresh investigation may make different decisions. An offline replay must reproduce its recorded decisions without calls. |
| Make evaluations central | Every proposed change starts with a target behaviour, baseline, held-out cases and failure conditions. Measure the decisions and supporting evidence before accepting an improvement. |
| Keep results inside Studio | The CRM, evidence, test proposals, reviewed lists and evaluation results belong in the application. Use the existing interface. No separate reporting application. |
| Separate the research system from the software factory | Eve can propose experiments and software work orders. Implementation, review, evaluation and release are separate responsibilities. An agent cannot grant itself access, promote its own work or deploy it. |

### What deep enrichment means

Start from an observable business process and work backwards from a possible failure. The agents should ask which conditions must hold, which traces would remain, who owns the handoff and what would rule the hypothesis out.

| Area | Examples of useful observations | Required check |
| --- | --- | --- |
| Identity and sites | Legal entity, brand, parent, operating site, line, depot, territory | Preserve registration numbers and dates. A registered office or a location elsewhere on a job board cannot establish an operating site. |
| Buyers and channels | Named customers, distributors, contract lots, end users, direct versus wholesale sales | Check who sells to whom, which product, which site and during what period. A logo alone is weak evidence. |
| Teams and professional roles | People identified in public professional roles, responsibilities, reporting relationships, likely process owner | Attribute the role and date to the right company. A vacancy does not prove a current employee or actual workload. Business personas describe responsibilities and constraints. Exclude private habits and intimate details. |
| Work and systems | Inputs, outputs, approvals, exceptions, tools, integrations, volumes, release dates | Trace the handoff and look for evidence the issue is already solved. A documented process alone cannot establish waste or intent to buy. |
| Timing and pressure | Expansion, hiring, new contracts, migrations, seasonal peaks | Distinguish the event date from the observation date. Check the current state before relying on an old announcement. |

Use approved public business data and authorized company records. Public professional posts and bot replies are discovery leads for independent checking. Preserve the source, quote, observation date, event date when available, company, site, model revision and verification result. No automated contact, personal surveillance, new accounts or purchases.

### How the enrichment goal improves

The research designer’s standing goal is to increase the verified, decision-relevant information available per eligible company within the approved budget. Each pass measures gaps across the market, checks prior attempts, proposes a new field and source, specifies how to match the entity, and describes an experiment that could fail. An independent critic challenges the proposed source, sampling, alternative explanation, cost and identity checks. Feed the critique back to the next pass. Bound the rounds and stop on low value, repetition, missing permission or exhausted budget. Planning can run without executing the proposed tests.

A shortlisted idea is a proposed experiment. An operator chooses whether to test it on a frozen sample. Compare it with the baseline, retain negative results and pass the measured lesson to the next design cycle. Only independently reviewed changes can become new pinned revisions.

Two example hypotheses illustrate the required level of detail. Neither is a claim about an actual company.

- **Food manufacturing.** A technical team may re-enter the same product specification into several retailer portals. Check a dated specification role and retailer requirements for the same product. If a master system publishes to both, investigate rejected updates instead. Drop the hypothesis if the evidence rules it out.
- **Field service.** Billing may wait for signed job sheets. Check contract acceptance clauses and billing responsibilities at the same branch. If mobile capture already synchronizes signed jobs, ask who handles rejected records. If no matching source exists, record that gap.

### CRM and history

Use the separation of [records, lists and views](https://attio.com/help/reference/attio-101/attios-data-model/define-your-data-model-objects-lists-and-views) and [linked records](https://attio.com/help/reference/managing-your-data/attributes/relationship-attributes) as design references. Keep a stable company record per verified registry identity and workspace. List membership carries its own question, evidence cutoff, disposition, priority rationale and next action. The same company can appear in several markets without duplicate identity or lost history.

The agent graph describes work. The company record keeps observations and relationships over time. Preserve conflicting observations, earlier snapshots, corrections, source coverage and untested ideas separately. Keep synthetic, live and uncertain provenance separate. Historical review packets remain reproducible. An unresolved identity stays separate until reviewed. Keep commercial outcomes distinct from research priority.

### 29 December · Dynamic analytics and dashboards

Eve should build reusable dashboards inside Studio from conversation or a workflow. The user should be able to open any number, see which companies contributed and inspect the supporting passages. Save the view definition and its revision so a person can refresh the same question or reproduce an earlier result. A separate HTML report is outside this design.

Store durable business observations with workspace, exact entity, site and role where known, typed field and value, source document and passage, event time, time observed, run, graph revision, verification state and any superseding observation. Keep assertions and their observations separate. Index the account, date, field and status used by common queries. Start with read-only projections of reviewed packets. Keep immutable evidence as the reference and use rebuildable aggregates for larger datasets. Report missing coverage, date range, units and denominator for every measure. Never mix fictional data with live data.

Eve proposes an editable, versioned choice of population, filters, grouping, metric, time window, visualization and drill-down. Application code validates the choices against the workspace permissions and executes predefined queries. No agent-written SQL or arbitrary UI code. [AG-UI state synchronization](https://docs.ag-ui.com/concepts/state) is a possible way to stream a changing view. The dashboard contract and tested calculations should also work without a streaming session.

Start with coverage, contradictions, recency and gaps by list, then compare handoffs, change events, sources and operating systems. For example, a billing dashboard must distinguish manual, automated, mixed and unknown findings, with counts of distinct companies and the scope behind each classification. Keep changes in source coverage separate from actual operational change. Validate commercial signals only against independently recorded later outcomes.

### Evaluation contract

1. Freeze the brief, eligible population, cutoff, source snapshots, revisions, label provenance, budget and expected decision before comparing candidates. Split by company and publisher. Keep the final set blind.
2. Compare at least two unseen briefs and paired versions of the same account. Change one evidence condition at a time. A different answer alone earns no credit.
3. Score correct next actions against independent labels. Accept multiple defensible actions, identify needless calls and count false stops and failures to abstain. Count firms with missing evidence in the denominator. Report supported coverage, precision, recall, contradiction recall, abstention, wrong entity or site, cost, calls and latency with sample sizes.
4. Check evidence independently. Remove a source, swap the employer on a posting, introduce a conflicting automation claim and inject an unverified bot reply. Each case must retain the right scope and disclose uncertainty. A supported description of automation cannot count as proof of a manual bottleneck.
5. Replay without external calls. Block promotion on an unauthorized effect, evidence fabrication, identity leak, replay mismatch or exceeded cap. Null or negative gains remain visible. Synthetic cases prove local mechanics only. Live results need real-provider evidence and independent human labels under the product brief.

### Delivery and release

Each work order has a responsible role, scoped change, acceptance check, evidence class and handoff. Reproduce failures before repair, check the candidate against the original case and unseen cases, then obtain independent review. Keep changes reversible. The work-order pattern comes from the supplied software factory and Outbound Studio repair walkthrough. Reuse their process without copying the prototype implementation.

Record integration issues in the project’s coordination channel. Run one heavy job at a time with one browser worker on this Mac. Use synthetic fixtures for local verification. The release owner records the tested revision, migration impact, backups, rollback, protected preview checks and outstanding provider validation. Production targets Vercel and Neon. Deployment, provider spending and outreach require separate authorization.

### 29 December · Conversation capture and task scheduling

**Project memory.** Project decisions need a durable record. The project documentation owner keeps a private record of authorized dialogue and a separate dated decision log with work orders. Check repeated capture for duplicates, mark missing turns and keep private content outside the repository.

**Scheduling proposal, RS-01 and RS-03.** Evaluate a queue of assignments derived from a graph. The existing worker leases a run. A proposed next layer would make ready assignments visible to Eve, with the company, question, prerequisites, approved tools, evidence references, budget, pinned revisions and stop conditions. The orchestrator could take, defer, split or close work within that scope. Record why each action was chosen. Test duplicate delivery, stale leases, a revised or cancelled task after contrary evidence, and a resume with no repeated provider call. The earlier recommendation to keep LangGraph for checkpointing was superseded by ADR 0002.

**Standing goal and memory.** Eve should take useful action on a schedule or event. Store a goal, allowed scope, trigger, latest processed event, pending questions, earlier decisions, evidence references and measured outcomes. On wake, compare the new evidence with that state. Choose the highest-value eligible task, delegate within the approved budget, verify the result, then record the lesson and next trigger. Idle when nothing changed or no useful permitted work remains. Test repeated wakeups, cancellation and restart. The current local build has no autonomous production schedule for Eve. Scheduling is a trigger, never a grant.

### 29 December · Corrected architecture and delivery

**Earlier runtime direction, RS-12 and RS-13.** Remove LangGraph and both custom Eve identities. Use the official Vercel Eve framework for agent decisions. Keep the editable graph builder, complete flows, nested subgraphs, input and output contracts, reusable tools and CRM integration. The first test is a framework-mediated Studio tool call and a proposed edit that can be inspected before it is applied. Check a second case that needs different work. See [ADR 0002](../docs/adr/0002-eve-and-saved-work.md). The later 29 December decision below supersedes only the scheduler removal. The original research pilot used the old runtime.

**Business memory, RS-14.** Eve serves an authenticated business. Save its offer, goals, constraints, approved research, attachment references and reviewed lessons separately from prospect records. Test a correction across sessions, a revoked source and two accounts with overlapping prospect names. Provider choice remains open. Supermemory was suggested for a future trial. No memory vendor, paid source or telemetry export has been authorized.

**Integration, RS-15.** The implementation chat owns primary development and tests. The originating chat advises, coordinates reviews and owns the merge loop. Use twenty scoped assignments and parallelize where resources allow. Merge eligible stacked PRs in order, with actual current-head checks and preserved protections. Do not deploy. Deliver a Wednesday checkpoint and a Thursday 31 December handoff at 08:32 London time. This supersedes the Wednesday finish. See the [assignment queue](../TICKETS.md#two-day-integration-queue).

### 29 December · Verification and account context

**Evidence changes, RS-04 and RS-07.** The same claim ID can survive a later read of the same document. Bind a specialist's action to the checked passage, the model receipts and the view of the data available at the time. An altered source, verification or competing passage invalidates reuse. Keep the earlier run intact. Withhold the old recommendation from subsequent agents and show the operator which evidence needs another review. A model must receive a tool result before it may cite it. A proposed workflow confers no authority to run.

**Account authority review, RS-14.** Studio currently authenticates access to a server-configured business in hosted mode. A browser workspace name, saved seller profile, company domain or MCP session ID cannot select a business. The next implementation should resolve access server-side and make approved context opt-in. Include only the current reviewed revision and authorized references. Check corrections after a restart, stale writes, a revoked attachment and a prospect with the seller's name. A local open session must not inherit private seller memory. A single configured business does not establish isolation between multiple customers in one process.

### 29 December · Evidence changes and follow-up tasks

**RS-09 and RS-11.** Compare the latest two unambiguous approvals for a market by decision time. Require the same graph, data mode and resolved companies. Different membership, ties, repeated approvals within one run and unchanged coverage leave the queue idle. A change measures what Studio could verify. It cannot establish that a company changed its operating process.

**RS-05 and RS-08.** In local Studio the operator checks for changes, chooses a goal and cap, and reviews both source runs before planning. Use the saved run grant to display the cap. Keep the approval references out of the model input. Repeated delivery must find the original task after a restart, cancellation or subsequent approval. The designer and critic can recommend a test. They cannot run it. Hosted activation requires a separate check for durable dispatch, recovery after a lost acknowledgement, and cancellation of a waiting workflow.

### 29 December · The agent graph is the product

**RS-01, RS-05 and RS-13 · Studio and MCP owners.** Start with a blank canvas. Eve or an MCP client can create and inspect individual agents, configure their goals, tools and typed ports, and connect, replace or remove edges. Show those same editable cards on the canvas. Keep nested graphs available. An edge identifies an allowed handoff. It does not require an agent to take it. A fixed sequence with different prompts does not satisfy this decision.

**RS-07 · Evaluation owner.** Build a connected team one card at a time, reopen the graph and edit one route without replacing unrelated work. Run the same revision against supporting, contrary and missing evidence. Check which agents actually ran, the returned evidence, skipped branches, abstention and replay. Separate scripted conformance from independent judgment. Refuse stale edits and leave incomplete drafts outside the execution path.

**Runtime question.** The earlier implementation compiled saved graphs with LangGraph. The subsequent replacement still runs Studio graphs. Evaluate either engine against the same observable agent behavior. Reconsidering the engine does not by itself select a migration.

### 29 December · Platform takes precedence over the pilot

**PLATFORM-01 to PLATFORM-04.** Supersedes the assumption that every new graph begins with market discovery. The product is a visual workflow platform with one Eve orchestrator. Let an operator or an MCP client sketch an architecture and edit individual agents, sources, tools, typed ports, edges and subgraphs. Support quick mockups as well as repeatable research, enrichment, outbound preparation and unrelated automations. Show run ownership, chosen paths, skipped paths, logs and costs. A supervisor should be able to explain a run and draft a correction without silently applying it. Trace the exact revision that ran and keep deployment separately controlled.

**Acceptance.** Preserve market-wide discovery for a market brief. Also test a workflow with no market, no registry and no fixed set of specialists. Require observable tool use, an evidence-dependent route, abstention and replay. Demonstrate that changing a source or assignment does not require writing another scenario-specific function. A synthetic model establishes conformance only. Live judgment, continuous supervision, hosted deployment and rollback each require their own evidence.

### 29 December · Reviewing recorded work

**PLATFORM-03 and PLATFORM-04 · Integration and evaluation.** A company relationship, its evidence and the path through the workflow answer different questions. Keep the three views distinct. The operator should be able to start from a result, identify the exact graph revision and card that emitted it, and inspect its citations. Matching an output to a card says nothing by itself about the accuracy of the cited claim. Leave ambiguous output origins unresolved.

**Decisions and calls.** Separate approvals, recovery choices, attempted calls and external reports. Count an offered draft only once across claim and report. A completed workflow can include a failed send. Even a sender's success report leaves delivery unverified. Give Eve only the structural inspection data for an authorized review. Keep receipt contents, notes, external identifiers and record values out of that report.

**Comparison.** Use completed runs of the same graph with the same known data mode. Compare the saved cards, connections, recorded operation and dependency versions, grouped paths and counts. A missing group in a shortened trace cannot establish that a path disappeared. A change in the route, cost or result cannot establish a quality improvement. Assess that separately against independent labels, including contrary evidence and expected abstentions.

**Open questions.** Source corrections across reimport, entity merges and per-field derivation need their own evidence. These distinctions do not choose a database architecture or grant new access.

### 29 December · Vercel Eve and LangGraph

**PLATFORM-01, PLATFORM-02, PLATFORM-03, RS-12 and RS-13 · Implementation owner.** The operator selected LangGraph for scheduling the editable agent graph. This supersedes the removal of the compiler in ADR 0002 and the earlier runtime question. Keep the official Vercel Eve framework from npm `eve` for conversational authoring and native specialist decisions. An approved graph from Studio or MCP has one JSON definition. Give each specialist a visible card, one bounded purpose, typed handoffs, approved tools and an unanswered route.

**Execution.** Compile the saved cards and their handoffs to a LangGraph StateGraph. Route on the actual ports emitted. Wait for distinct predecessors at a join. A skipped route settles without calling that agent. Preserve the difference between missing required evidence and optional corroboration. A missing source remains unknown. Compile pinned bodies under the same rules. Studio limits passes, keyed items and concurrency. Keep records, item keys, grants, decisions, holds and receipts in Studio. Use the same compiler for offline replay. The existing journal remains the recovery authority. Do not restore a second checkpoint store or enable external tracing.

**Local acceptance.** Inspect compiled names and conditional edges. Exercise the Studio and HTTP MCP paths against the same saved revision. Change the supplied evidence and check the actual agents visited, a skip and an unanswered result. Verify a typed join, approval after restart, cancellation, costs, bounded work and recovery without repeating a committed call. A scripted model demonstrates execution only. Live judgment, deployment and external calls require separate authorization and evidence.

### 29 December · Live agents and systematic collection

**PLATFORM-01 to PLATFORM-04.** Start blank. Retire prebuilt workflows, simulated model paths and provider substitutes, including tests. Real Vercel Eve proposals and specialist turns require AI Gateway receipts. Test mechanics without a language model when no judgment is needed. Record refusals, incomplete coverage and spend. Historical demos cannot establish agent quality.

**PLATFORM-05 to PLATFORM-07.** [ADR 0003](../docs/adr/0003-source-capture.md) records the move to reusable multi-source collection, governed crawling and private Amazon S3 for permitted raw evidence. Require source and revision lineage before drawing conclusions. Keep actor grants, approval and deployment separate. This is an architecture decision. No bucket has been provisioned by it.

### 29 December · Start with the outcome

**PLATFORM-01, PLATFORM-02 and RS-01 · Studio and MCP owners.** Supersedes opening research with a source picker. The operator supplies one goal. Eve is responsible for deciding which evidence to seek and which available sources fit. A workflow and its agent graph are one editable system. Keep manual editing available without requiring the operator to choose a mode, source, URL, sector code or company list first.

**Acceptance.** Give Eve two unfamiliar briefs without source hints. Inspect the proposed graph, actual source scopes and evidence gaps. Require an explanation of why each source fits. A disconnected planner must preserve the brief and report that it could not propose a plan. An unsupported input, no permission, weak evidence and a verified negative finding are different outcomes. No planning request may silently save, collect, send or authorize execution. Model judgment needs live Vercel AI Gateway receipts.

### Keeping the record current

Append dated decisions when a new instruction changes the intended behaviour or acceptance test. Link the work order and mark superseded decisions. Keep proposals, implementation status and measured results distinct. Record the decision without storing private transcripts, credentials or source exports in the repository.
