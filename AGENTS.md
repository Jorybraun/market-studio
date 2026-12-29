# Market Studio

Read `product/PRODUCT_BRIEF.md` before changing the application. It is the current product authority: define a market, discover and resolve companies, enrich a frozen cohort, turn dated evidence into verified facts, and evaluate candidate signals against later outcomes. The first vertical slice stops at a reviewed research packet.

Read the [research system decision log](product/RESEARCH_SYSTEM.md) and [current work orders](TICKETS.md#research-system-work-orders) before scoping work. Distinguish agreed behaviour, proposed designs and verified implementation. Lead generation starts with a market. A one-company graph is an explicit option.

Use the [conversation capture skill](.agents/skills/capture-project-conversation/SKILL.md) during project planning, after substantive corrections and at handoff. Record material decisions as dated entries with their work orders and acceptance checks. Keep uncertainties and proposals separate. Preserve earlier decisions when superseding them. Save available project conversation turns privately when requested. Keep raw transcripts, private notes and credentials out of Git, screenshots, model fixtures and Slack. If the skill is unavailable, apply these same decision-log rules directly.

For agent changes, test unfamiliar inputs, a controlled change in evidence, a reason to abstain and replay. Report whether a test used a scripted fixture or an independent labelled evaluation. Keep planning, authority checks and execution distinct. A change in output alone is insufficient evidence of better judgment.

For system boundaries, agent authority, storage or eval work, read `docs/ARCHITECTURE.md`. For implementation, take one approved row from `TICKETS.md` and stay within its write paths. The internal GTM research report is the research basis; the product brief controls if its old release sequence differs. Do not import implementation code from the outbound prototype or PIPEY.

## Operator direction, 29 December 2026

Build a reusable agentic graph builder inside Market Studio. Use the official Vercel Eve framework for the conversational agent. Verify the package, agent definition, registered tools and a real framework invocation. A model adapter, a scripted fixture or a chat label alone cannot establish that Eve runs. Remove LangGraph and both custom Eve impersonations. Preserve the visual editor, full workflows, nested subgraphs, typed inputs and outputs, saved revisions, the permissions model, receipts, holds and offline replay. Keep the company CRM, evidence history and dashboard drill-downs in Studio.

Start from a market thesis or an explicit single-company brief. Give Eve bounded tools to inspect and edit work, delegate to visible specialists, challenge weak evidence, reconsider priorities and abstain. Code validates contracts and enforces budgets, identity, claims and review. Prove that a changed piece of evidence produces a justified decision on a held-out case. Scope seller goals, reviewed memory and attachment access to the authenticated business. Keep prospect history separate.

## Factory and integration

Follow the [twenty assignments and stack checklist](TICKETS.md#two-day-integration-queue). Give each agent a goal, owner, write set, dependencies, acceptance tests and handoff. Use Ultra for subagents and as much parallelism as the host permits. Queue remaining assignments. Distinguish queued, active, reviewed, locally integrated and merged work. A role assignment alone is not a running agent.

The integration agent owns the merge loop. Each pass checks the current base, outstanding reviews, conflicts and CI for the exact head. Use scoped, stacked pull requests targeting their immediate parent. Integrate deliverables into the production code path, including UI, tools, persistence and failure handling where relevant. Verify the actual journey and the earlier pilots. A standalone demo, disconnected module or uncalled skill is unfinished. Review spec compliance and code quality separately. Resolve feedback and propagate fixes up the stack. Recheck after every change.

For the December 29–31 build, the operator authorized stacked PRs and autonomous merges of reviewed code, synthetic tests and sanitized instructions in dependency order. This permission is limited to the approved stack. A public branch must have a clean history without private notes, interview attribution, local paths or credentials. Observe repository protections, verify checks actually ran, and verify the merged revision on the target. Do not force-push shared work or bypass required review. Separate deployment from merging. If a push or merge would deploy, keep a tested local stack and report that specific blocker. Preserve a reversible checkpoint. Coordinate starts, milestones, blockers, PR links and handoffs with Dev Bot in PIPEY’s GTM outbound channel.

For the two-day build, give an interim handoff on 30 December and a final handoff on 31 December 2026 at 08:32 London time. The later runtime decision and deadline supersede the original goal text. Report actual revisions, checks, unresolved risks and the next validation step.

Use fictional fixtures, one loopback server and one browser worker. On the shared Mac use the codex-heavy wrapper for each finite build, typecheck, test suite or browser run. Run one heavy job at a time. Never commit workspace data, credentials, traces, operator exports or screenshots. Keep provider access, spend, deployments, new accounts, external bot messages and outreach disabled. Project coordination and the approved GitHub stack are the authorized external actions.

Verify the ticket's journey, failures and recovery using the README commands. Record the revision and separate local, real-provider and deployed evidence. A mock is local evidence only.
