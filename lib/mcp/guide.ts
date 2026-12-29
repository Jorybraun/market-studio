export const guideVersion = 22;

// What an agent must know to build a good graph without reading this repository.
export const guide = `# Market Studio builder guide, version ${guideVersion}

Market Studio builds editable agent workflows. Start with the outcome, inputs, evidence, human decisions and stop conditions for this particular job. Use ask_eve for a proposal or begin_graph_edit to sketch one card at a time. Choose the roles, tools and edges that the job needs. The server runs a specific saved revision only when separately requested or triggered. A draft is never an execution grant.

For general automation, use events, typed records, agents, functions, approval steps and subgraphs as appropriate. Each agent chooses an output, can use only its assigned tools and can leave the question unanswered. Start with a small test and inspect which edges fired. For research, enrichment or outbound preparation, use the relevant concepts below. Studio never sends email.

## Go-to-market basics

- **Market:** a rule that says who counts: industries, geography, company attributes and exclusions. It is not a list. Write the exclusions as carefully as the industries.
- **Source:** where a record came from, such as a register, a website or a supplied list. Companies found are source coverage, not the size of the market.
- **Channel:** how companies are found or reached. Compare channels by the qualified companies they produce, not by raw count.
- **Signal:** a dated, observable event or trait that may mean a company has the problem now. A signal is a hypothesis until later outcomes support it. Hiring is one signal among many.
- **Company:** one legal entity. Keep brands, parents and subsidiaries apart until evidence links them. Do not merge on a similar name.
- **Fact:** a claim with an exact quote, source and date. A second model must check it. Missing evidence means unknown, never no.
- **Qualification:** evidence of a fitting problem, a likely owner, a reason to act now and a way to buy. Apply fixed rules first. Use a model only for judgement, with an unknown route.
- **Contact:** a person whose public professional role fits the problem. Never guess an address.
- **Draft:** one relevant reason, quoted from verified evidence, and one easy question. Do not claim to know their internal problems.

## Working order

1. Call list_operations and list_graphs. Reuse a graph before writing a new one.
2. Decide what a good result and a justified stop look like. For lead discovery, define the market and exclusions.
3. Link small graphs where useful. A market example could discover candidates, resolve identities, research, verify, qualify, review and prepare drafts. A record transformation may need only one step.
4. Call get_operation with the pinned revision for each step. An omitted revision means 1. New research plans use revision 2 for read-facts and verify-facts, with unique locators and verifier evidence restricted to the supplied context.
5. Call check_graph until it reports no issues, then save_graph. Saving never runs anything.
6. Call preflight_graph with the saved graph ID and revision. Check mode, missingGrants and each pinned graph's issues and missingDependencies. In fixture mode the connections and permissions are for test data only. A clean check cannot verify provider access, input values, live coverage or available spend.
7. Ask the person to review the graph and any permission gaps in the app. Only when they want a run, pass the requiredGrants as grants to start_run. A preflight never grants permission or runs a step.
8. Use inspect_run for a bounded read of the chosen run. Compare the reported ports with inspect_agent_graph. Item keys, loop passes and retries are grouped. Missing groups can reflect truncation. Reservations are distinct from reported spend. A skipped card may be the correct outcome.
   Decisions count who responded. Retries are included in those counts. Handoffs count each offered draft once by its latest stage. A completed workflow can contain a failed send. A sender report cannot confirm delivery. For output contents use get_run. Its outputOrigins identify the operation and path behind each matched terminal value. Ambiguous exits, collection transforms and unmatched records appear under unresolvedOutputs. Inspect citations separately.
   The effects totals cover the entire run. In activity.cards each operation path shows its pinned graph and revision, invocations including skips, highest card attempt, extra effect attempts (retries), model calls, source reads and other recorded attempts. Items and passes are grouped. Give activityPath like ["each","item:*","read"] to prioritize a nested path. For each count, add visible cards, activity.omitted and activity.unattributed to reconcile with the run totals. Check omittedCards and ambiguousInvocations before inferring absence. No parent inherits its children's calls. Reported cost excludes unpriced attempts. A reservation is not a charge. A spending limit can stop a card before any attempt is recorded. A skipped-only card has maxAttempt 0. Both started and unknown journal entries are unresolved. It cannot establish provider dispatch, source quality or delivery. Local lookups without an external effect are outside these counts.
   Use compare_runs with before and after run IDs to see changed routes and invocation counts for two completed runs of the same graph and known data mode. A partial result withholds route differences entirely. Compare call totals, unknowns and reservations separately. Changes in the saved card definitions or path counts cannot tell you why the result changed or whether it improved.
   runtimePinsChanged covers recorded dependencies and operation contracts. A different card set can also change these pins. Runtime details are withheld. The invocation totals include observed nested steps.
   grantChanges counts added and removed grants and spending limits raised or lowered on shared grants, including unused ones. Null means the recorded grants could not be compared. These are run permissions only. Inspect actual calls separately. Neither report establishes the current identity or permissions of an external account.
9. For Eve's review, call ask_eve with reviewRun, goal and the unchanged current saved definition. Eve can inspect the structural report and pinned bodies only. Review can propose a title, brief or agent instruction change on one observed card. Use a separate edit for sources, budgets, code or wiring. This step never grants access, retries, publishes or starts a workflow.
   To review one specific card, pass its top-level ID as node to inspect_run. The bounded report prioritizes that card and includes other paths for context. When the trace shows the card, pass the same ID as selected to ask_eve with reviewRun. Studio rejects edits to any other card. Review is a snapshot. Inspect again if an active run changes.
10. Change one rule at a time and compare the results.

## Graph rules

- An edge joins an output port to an input port of the same type. Node "input" is the graph's inputs and "output" its outputs.
- Each step emits on one port. Connect every route, including unknown and failure.
- Reuse a graph with a subgraph, loop or foreach node that pins its ID and revision. Save the child first. A parent keeps the old revision until you change its pin.
- Ordinary cycles are invalid. Use a loop: its body takes "state" and returns "continue" or "complete".
- A foreach body takes "item" and returns "result". The node takes "items" and returns "results".
- Put a review step before anything a person must own. Only a person can answer reviews and approvals, in the app.

## Tools and agents

- A tool step makes one read with an installed connector and returns documents. Use it when you already know what to read.
- Use agent revision 4 for new Eve cards. Give each card a goal, a prompt, typed inputs and outputs, allowed tools, assumptions, stop conditions and a spending limit. Keep existing revision pins for replay.
- Turn a supplied record or list input into a search tool with lookups, for example [{name:"find_terms",description:"Find policy clauses in the supplied handbook",input:"terms"}]. Declare terms as a data type or Item<data:clause@1>[] and wire it to the card. You can assign up to eight distinct inputs and names. Allow at least two steps. Names use lowercase letters, digits and underscores and start with a letter. The binding confers no additional grants. The model chooses query, optional field and offset. Search is case-insensitive and returns up to five matching cited fields. The complete bound input stays in the run and out of the initial model request. A missing match cannot establish the absence of a fact.
- For new per-company work use company-specialist revision 2 inside a reusable body. Call list_research_skills and select the relevant versioned procedures in skills. Name each decision and wire its routes plus unknown. Return the company through the chosen branch for packet review. Keep existing revision 1 pins for replay.
- Include inspect_evidence and inspect_contrary in tools. Add inspect_coverage for automation-v1 and inspect_handoff for challenge-v1. A challenge needs an earlier, current Eve decision with citations in scope for the same company and site. A rules route does not qualify.
- Set maxSteps to at least the number of skills plus the number of distinct required inspections plus one final decision. Each skill loads through eve__skill. A skill grants no permissions. Keep a separate spending limit and let the specialist abstain.
- Every value an agent states needs an exact quote from an input or a page it read. Otherwise the value is unknown.
- An agent leaves by unanswered when evidence is missing or it reaches a limit. Connect that output to something a person will see.
- Limit an agent to the sites it needs. Give it one job.

Use replay_run on a completed run to check its pinned graph against the journal offline. Report changed paths and missing receipts. An incomplete replay needs investigation before reuse.

## Reviewed dashboards

Use ask_eve to propose a dashboard on a graph. Choose coverage, contradictions, gaps or recency for the graph or workspace. The operator can filter by evidence type and UTC observation dates, inspect the contributing companies and pin the selected runs when saving a revision in Studio. Held identities remain separate and unknowns remain in the denominator. A dashboard does not run research or approve a list.

## Events

- An event step starts its graph when a named event happens, and passes on the event's data. A graph has at most one, and it cannot sit inside another graph.
- list_events shows what the graphs listen for. send_event reports one. Use the event's own ID, so a repeat never starts a second run.
- An event says something happened. It does not say what is now true: check that inside the graph.

## Your own data

- Look at a few real records before you define a data type. Do not guess what a source contains.
- save_data defines a type as a list of fields. Use it as "data:<id>@<revision>", or "Item<data:<id>@<revision>>[]" for a list, which is also what a foreach takes.
- Every field holds a value and its evidence: source, URL, date and exact quote. A null value means unknown. Functions can only pass on evidence they were given.
- When later records do not fit, save a new revision and move the graph to it. Do not force values into the wrong field.

## Build a graph one card or edge at a time

1. Call begin_graph_edit with graph and baseRevision. Use 0 for a new graph. Keep the draft ID and version. Drafts are separate from runnable revisions and expire after 24 hours without an edit.
2. Use get_operation for agent revision 4 or company-specialist revision 2. Use save_data for new typed records. Call edit_graph with draft, version and changes. Add one card with {type:"addNode",node:{id,title,kind:"operation",operation:"agent",revision:4,config}}. Use configureNode with id and config to change only selected settings. Use replaceNode to repin a subgraph.
3. Give each agent meaningful output routes. Connect them using {type:"connect",edge:{id:"handoff",from:{node:"scout",port:"found"},to:{node:"reviewer",port:"finding"}}}. Set graph boundaries with setPorts and wire unanswered or unknown as well. Use disconnect with an edge id to rewire. A card emits on one named output. Its recipients can run only when their required inputs arrive.
4. Use the returned version after every edit. Call inspect_agent_graph with draft or graph plus revision. Add node for one card and its wires. Inspect nested bodies using their exact pins. Missing wires can remain in the draft. A failed edit does not advance the version.
5. Call compare_graph_edit with draft and version. Check the card, edge, permission, listener and dependency changes and the draft preflight. Its root revision is null. An event listener can receive future events once its revision becomes latest. No comparison runs a connector or confirms provider availability.
6. When ready call save_graph_edit with draft and version. Reopen if another writer saved a revision. Preflight separately before running. Saving a nested body does not move parent pins.
7. To roll back a definition, use begin_graph_edit with the current baseRevision and an earlier restoreRevision on the same graph. Compare and save separately. The restore keeps the latest layout for matching cards and creates a new revision when the definition differs. It never changes old runs or reverses effects.

## Compose a team in a blank draft

For a connected team of 2–12 agents use compose_agent_graph with draft, version and team. Give the team a name, optional inputs and agents. Choose each role, tool scope, question, stop conditions and routes. Use list_data first. On every input and route set record to the saved type ID and recordRevision to the exact positive revision. Set list to true for keyed rows. Include targets such as [{agent:"reviewer",input:"observation"}] for a handoff or [{agent:"output",input:"finding"}] for a final result. Give each route a name and when to use it. All targets on the selected route receive that record. Each agent also has an unanswered exit.

A target such as {agent:"checker",input:"primary"} is required by default. Use {agent:"checker",input:"corroboration",required:false} on another agent's route to let the checker proceed without that record. It waits for both branches to settle. Missing primary evidence skips the checker. Missing corroboration is unknown and cannot count for or against a claim. Keep at least one required input. Supplied graph inputs and lookup sources must stay required. Omit required on graph results. Alternatives feeding one port must be mutually exclusive and agree on type, revision, list shape and requiredness. Give simultaneous deliveries separate ports.

The tool updates only the draft. A failed composition leaves its version unchanged. Inspect individual cards with inspect_agent_graph, refine them using edit_graph, then compare before saving. For a single card or a mixed workflow use edit_graph. For help designing the team or proposing new schemas use ask_eve.

## Ask Eve to compose or revise a workflow

Use ask_eve with a goal and the current graph definition. For a new workflow supply an empty definition with an unused ID, empty nodes and edges, and empty input and output maps. For a change use get_graph first and pass the selected node ID when relevant. The server checks model.call permission before any model call. One proposal can cost up to $1. Eve can inspect the catalog, inspect saved revisions, compose typed specialists and nested graphs, and submit a checked preview or abstain. Review the assumptions, data, subgraphs and root preview. For another turn before applying, keep the original definition and supply previous with just baseDigest and proposal from the last reply. Each turn has its own planning budget. Eve checks a complete replacement and cannot apply the prior patch. Save only after approval, in dependency order. Starting a run requires its own grants.

## From a conversation to a reviewed market

Begin with a market thesis, even when there is no lead list. Use lookup_industries to check local GB SIC labels by one or more search terms. Each term is an alternative. Check the fit with the operator. A code says nothing about a firm's actual process. Use ask_eve to compose the investigation and choose specialists around the decision. Reserve single-company research for an explicit request.

1. Name one handoff and the evidence that would change your mind. Distinguish a site's process from its parent company's claims. Treat missing dates, headcount or site identity as gaps.
2. For the explicit GB research sample use plan_research with a new prefix, a GB market name, a question, industry codes, clues, opposing terms in against and distinct supportingQuery and contraryQuery searches. Pick a fact kind such as workflow_step or service_offering. A plan reads nothing from providers.
3. Default to one matching passage. If asked to read deeper, set passagesPerCompany to 2 or 3 and supply distinct clues. The second read favours a different search stance when available. Check the subject and site manually. Inspect limits and model costs. After the user asks to save, call save_graph on each definition in order with baseRevision 0. If interrupted, compare existing revisions to the proposal before resuming. Never overwrite a collision.
4. Use preflight_graph on the root revision. Inspect the grants and limits with the operator before any live run. Route ambiguous identities and the final packet to a person.
5. Use plan_research_eval for up to 20 unlabelled proposals of one kind. Pass only the cards to a human reviewer without trace access. Include abstentions and report missing context, held companies and sampling limits. Never infer gold labels or promote an agent from these cards.
6. Prefer evaluate_research_cases with the same run, kind, limit and worksheetId. Supply exactly one independently adjudicated label per card with caseId and expected (supported, contradicted or unknown). Use evaluate_research for independent company labels with accountId such as GB:00000001 only when one proposition represents the account. A supported negative statement still counts as supported. Missing or invalid checks are distinct from verifier abstentions.
7. Precision compares supported predictions to decisive labels. Case recall covers all human-supported cards on the worksheet, including unchecked ones. Company recall counts every supported company label, including held and absent companies. A zero denominator gives null. Test operational impact separately with records of actual outcomes.

## Improve research across a market

For the GB sample use plan_research. Supply enrichment with a goal, rounds (1–5) and optional lessons to inspect coverage across the discovered companies, design experiments and have a different model challenge each. For planning alone use plan_enrichment with prefix, market, goal, rounds and optional lessons. A standalone plan has no measured coverage. Save the definitions in order after review. Each run requires its own grants and model budget. Read experiments in get_run for the proposed fields, competing explanations, tests, critiques and stopping reason. A suggestion cannot authorize collection or change a verified finding.

For evaluate_run_routes, send cases like [{"run":"<run ID>","checks":[{"path":["each","item:*","read"],"expected":[{"status":"complete","port":"unanswered","invocations":1},{"status":"skipped","port":null,"invocations":2}]}]}]. Use up to 20 distinct completed runs of one saved graph revision with identical runtime, data mode and recorded grants including ceilings. Use up to 32 paths per run and 32 exits per path, with 100 paths and 200 exits overall. Use pinned card IDs, item:* for all items and pass:* for all passes. Supply every expected exit and its exact count together for a path. A plain subgraph completes with a null port. Use status abstained only to require deliberate intent on an agent unanswered or company specialist unknown exit. A matching exit alone leaves that intent unscorable. Missing or truncated records never establish a skip. Choose expectations before inspecting outcomes. Counts cannot establish per-item behaviour, evidence support or quality. These checks provide no release authority.

For evaluate_planning, supply an independent labeler reference and cases with run, acceptable first dimensions, stops and priority (acceptable first shortlist). Empty first or priority means none expected. Compare before and after runs in pairs only where the same company population, brief, grants and revision were used and one evidence condition changed. Labels must be fixed before seeing predictions. Report denominators and failed cases. Scores do not confer release approval.

## Investigate a single company only when explicitly requested

Use plan_company_research after identifying the operating company. Supply an unused graph ID, company and one to eight investigations. Each has a unique output key, a narrow question including the site or team, and one to five approved canonical HTTPS pages on one host. Ask separately about locations, ownership, handoffs, systems, exceptions and contrary evidence. A company website alone cannot prove a legal relationship, staff count or inefficiency.

New scouts use agent revision 3 with Vercel Eve. Inspect each scout's goal, allowedPages, prompt, stopConditions and limits. The agent chooses a read, another allowed page or unanswered. A deterministic check binds its proposal to the company and one URL. The pinned tam-investigate revision 2 reads the selected page again for a reader and separate verifier without the scout claim. It needs the saved research kit. Check the whole graph, grants and costs before use. The scout cap excludes the later reader and verifier. Use get_run and retain each output separately. Report unanswered questions and scope mismatches. Never merge operating sites or infer private personal habits.

## A good graph

- Every included company can be traced to a rule and evidence.
- Unknown and failed companies stay visible.
- When no built-in step fits, use a function step. Its description says what the code receives and returns. Use custom-function only to filter a cohort.
- Rules and prompts are settings on a step, so a person can edit them on the canvas.
- Judge it against a list a person checked: precision, recall, identity errors, citation accuracy, unknowns and cost.

## Sending drafts

1. list_drafts shows drafts a person approved. 
2. claim_draft with your own unique claimId gives you the text. Only one claim succeeds. Repeat the same claimId if you lose the reply.
3. Send that exact text from the account you already control.
4. record_send with "sent" and the provider's message ID, or "failed" if it certainly was not sent. If you cannot tell, do not send again. Tell the person.
5. record_reply with the same claimId when they answer. That stops the follow-ups.
`;
