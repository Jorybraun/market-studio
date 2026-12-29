# Market Studio · Research a market

An internal research tool for Algo Soup. Choose a market and inspect what companies actually say about their work. A mention is not evidence of pain, purchase intent or a qualified lead.

This standalone local app needs Node.js 24 (tested on 24.16) and npm. In the directory containing package.json, run:

    npm run studio

This installs the pinned dependencies from the npm registry, builds, and serves on loopback port 4180. Use the address printed by Next. On subsequent launches with the same build use `npm start`. Use one process per workspace. No other app, model or registry credentials are required. Do not expose this single-operator workspace on the network.

For a separately approved private instance, keep the server on loopback behind an authenticating HTTPS gateway. Use a fresh, absolute `STUDIO_DIRECTORY` outside the build, no inherited provider credentials, and set `STUDIO_PRIVATE_ORIGIN_FILE` to an operator-controlled file containing the exact HTTPS origin (without a trailing slash). Register the private gateway, then write the assigned origin to that file. The API stays closed until it matches. The origin check is not authentication. Everyone granted access through the gateway shares that instance's research and permissions; do not grant public access. Never point it at an operator's local workspace.

Only for an authenticated gateway that rewrites both Host and Origin, set `STUDIO_PRIVATE_PROXY_ORIGIN` to its exact upstream loopback origin (e.g. `http://localhost:4260`). Keep cross-origin requests disabled. The gateway must preserve Sec-Fetch-Site and X-Studio-Origin; the latter contains the encoded public origin, not a credential. A shared upstream must not be accessible via other gateways.

## Start without a company list

1. **Plan sources** opens an editable template at `/ingest?new`. Choose **Guide me** to answer questions about your offer and explore a niche, a signal and a counterexample. Choose **Use this signal** to apply it, **Another signal** to explore alternatives, or **Skip interview** for a direct request. Local rules use a guided script; a configured model receives the conversation and can propose a draft. Select a card to edit it, or choose **Workflow options → Set up manually**. Use **Test flow** to try the supporting and contrary phrases on sample text without network calls. It does not establish timing or buying intent. **Save workflow** saves a version; it does not grant access.
2. Review the sources. For unseeded discovery, allow keyless web search only. A website branch reads named sites within its limits; it does not discover those firms independently. Both preview and run can make real requests. Paid calls are disabled.
3. Inspect source status and saved evidence, including original URL, observation time, hash and passages. Search snippets are not visited pages. A printed number is not registry confirmation. A rate limit or a skipped page is missing coverage, not a negative finding.
4. Reopen the saved run rather than starting a new one to inspect evidence offline. The database contains the original bytes; keep the entire workspace private.

[Product and scope](product/PRODUCT_BRIEF.md) · [Execution and storage](docs/ARCHITECTURE.md) · [Ticket stack and hour plan](TICKETS.md)

## PIPEY · manual approach

In a saved run, open **Results → Job evidence from this run**. Check the posting receipt and buyer and agency checks, then expand **PIPEY approach**. Only a saved posting marked Investigate can start a real draft. A fixture can rehearse the steps but never contributes to template learning.

1. Review the quoted passage and edit the no-fee offer. Save the draft, then approve the exact copy with the verified GB company number. Editing clears approval. Approval saves a generic template for this workflow version if needed. A changed offer creates a new revision with the current subject and closing question.
2. Approval is for wording only. Verify ownership, permission for this vacancy, suppression and a direct channel independently. Studio never sends. If you sent the approved copy yourself, record the UTC date.
3. Record a reply or other outcome explicitly. The linked manual thread appears in **ICP & buyer → Email template · manual review** for that saved version. A send alone is not an outcome. Reopen the original run for late replies.

## PIPEY · public employer boards

Select **Employers** on the workflow canvas. The saved PIPEY watchlist is shared across workflows, not a match to the open plan. The inspector opens local evidence only and leaves the source planner and workflow in place. Under **Sources**, refresh the watchlist or a single employer. Each approved read makes one keyless public JSON GET per board, limited to 15 seconds, 8 MiB and 1,000 listings. No scheduling, paid calls, model, candidate lookup or outreach. Fixture mode disables these reads.

Each complete read freezes the raw board and a dated packet in the private workspace. New means first seen here, not necessarily newly posted. A withdrawal means absent from a subsequent complete public listing, not filled. The source receipt lists changes; use board history for older evidence. Failed or incomplete reads preserve the last complete snapshot. Evidence older than seven days needs refreshing.

The board is a provisional employer account, not a legal-entity match. Versioned local rules compare three duties within one role and flag possible UK scope conflicts and agency restrictions across its board. Unknown wording needs human review. Inspect saved text and record a decision and reason; corrections append to the history for that role and snapshot.

## Signal watch · local research only

1. Configure an authorized local export to write `company-events.jsonl` next to the workspace database. Use one UTF-8 JSON object per line, up to 512 KiB per file. Example (fictional):

   ```json
   {
     "number": "00123456",
     "name": "Example Advisory",
     "kind": "hiring",
     "date": "2025-02-04",
     "url": "https://example.test/jobs",
     "quote": "Analysts compile acquisition target lists."
   }
   ```

2. In **Signal watch** (`/ingest?new&watch`), choose **Allow local reads**. Studio checks the file every 10 seconds while the server runs, including after a restart. The tab can be closed. The export must supply exact GB numbers, public company quotes, HTTPS citations and event dates (UTC, not in the future). Use `hiring`, `mandate` or `service`. These are candidate signals, not verified facts. Studio does not visit citations or contact anyone.
3. Append new lines or atomically replace the file. Keep unseen rows until a successful read. A GB number, date, kind and citation identify one event and research proposal. Conflicting rewrites, invalid rows and missing files fail the whole check; correct the source and use **Retry now** or wait 30 seconds. See **Live trace** for changes and recovery. Pausing stops reads, not access to prior evidence.
4. Inspect a company's history, approve or dismiss each manual research action, then record the finding and evidence after review. A recorded decision and outcome are final. These are not commercial labels. Rows and feedback are retained in the private workspace.

For a **Hiring** signal, **Review employer** opens the original run at the saved posting in a new tab. Studio looks for one saved page at the exact citation URL (including query), one job, the same employer name and the same UTC posting day. Missing or ambiguous evidence stays on hold. **Recheck saved postings** only looks in this workspace. It never starts a run or visits a URL. This is a receipt lookup, not verification of the quote or GB identity. Check the original decision, buyer and agency restrictions and review the copy separately. No watch decision approves a draft or contact.

## Email template review · manual records only

1. Save a workflow with an **ICP & buyer** card. In that card's Config, open **Email template · manual review**. Save generic subject, body and closing question. Each saved workflow revision owns a separate template history; reopen the original saved plan for late results. Nothing is sent, scheduled or approved for contact.
2. Only after a separately authorised manual send, check the actual thread and record the template used, matched GB company number, a unique non-personal thread reference, UTC dates and result. No addresses or message transcripts. Select an existing thread to append a later result. One thread per account per template version; latest observation counts. Record opt-outs, complaints and agency restrictions ahead of any interest: they suppress the account across workspace template histories, not in external systems.
3. Only explicit owner interest counts. A repeated request for an example or process explanation from at least three different interested accounts and a strict majority of qualified replies suggests a new closing question. This is a review heuristic, not a measured lift or verified commercial outcome. Hard bounces at 2% or more prompt delivery review; zero interest across 20 or more declines or silent accounts prompts offer/cohort review instead.
4. Inspect the before/after and supporting references. Adopt or reject with a reason; adoption creates a new version with no inherited results. **Evidence & decisions** retains both choices. To correct a company or template within the same workflow revision, select the thread and explain the change. The latest entry replaces its vote without erasing history or lifting a suppression. The local ledger trusts manual classification, cannot independently verify sends or replies, and never imports research findings or simulated results.

## Try the fictional outbound sandbox

1. From **Signal watch**, open **Try fictional sandbox** or visit `/ingest?new&watch=sandbox`. Choose **Start sandbox**. The built-in feed supplies one fictional example immediately and 20 more on the server timer. You can pause and resume. It never reads your export, visits citations or uses a provider.
2. Check the dated quote against the proposed message. **Approve research**, select **Supported** only if the evidence supports the finding, add a fictional note and **Record outcome**. Dismissal, contradiction or insufficient evidence closes the proposal.
3. Separately **Reject proposal** or **Approve simulation**. Only an approved proposal can **Run simulation**. The result is a synthetic example, not a commercial label. There is no recipient field, mailbox or transport. Reload to inspect saved decisions and timestamps. Decisions are final.

The sandbox uses its own `sandbox.sqlite3` beside the workspace database. Use a fresh `STUDIO_DIRECTORY` for another exercise. Local operator means a decision through this single-operator instance, not verified identity. The timed evaluation and Playwright label their automated inputs **Simulated reviewer**.

After a build, `node evals/signal-watch.mjs` runs Studio in a temporary workspace for 20 consecutive real timer checks (about four minutes). It prints a JSON ledger to stdout. The setup signal tests rejection and is not counted. The evaluation enables a malformed batch on check 7; recovery on 8 must not erase the miss. The harness submits decisions via the same API as the inspector, checks refusals, retries and stored results, then audits both databases read-only. This is local fixture evidence only.

## Optional CSV / registry baseline

1. Choose **Add card → Discover companies**. Keep CSV, Banks (64191) and Deep coal mines (05101). The two industries are examples, not recommendations.
2. Choose the fictional CSV from the handoff. Preview is bounded to 25 input records and does not add accounts. Run saves a revision and processes the input. Step handles one page; edit the batch size on Read source to pause between pages.
3. Open results. Accounts is the set accepted in this run; Source rows includes every disposition. For an unresolved row, record a hold or submit a single corrected CSV row with a reason. A correction is a separate run, not an edit. Use a new import for subsequent corrections.
4. Replay reads the journal. After exiting, select Config, reuse the frozen CSV, remove Banks and run again. Compare shows who left the run view. Saved list is cumulative by destination, including only committed pages when stopped; leaving a view does not delete a company. Use a new destination for independent lists. Use the history selector to reopen earlier runs.
5. Open workflow to inspect routes or insert a typed segment. Notes are documentation, not executable prompts. Import/export JSON from Config. The schema at /schema documents structure; runtime checks also enforce routes, permissions and valid SIC codes.

CSV: preserve text and leading zeroes. Use ISO 8601 timestamps with offsets. Use semicolons between multiple SICs. Optional region is matched by case-insensitive substring, not geocoding. Use registration_number or company_number; select an explicit mapping if both occur. Limits: 12 MB, 50,000 rows. For real files, inspect Preview before Run. Registration number syntax is a screen, not proof of existence.

## Storage and backup

The default database is .studio/workspace.sqlite3 in this directory. STUDIO_DIRECTORY selects another directory. Pause any active run and stop the process before copying the whole directory, including any SQLite sidecars, to private storage. Restore into a fresh directory and point STUDIO_DIRECTORY at it before starting; keep the prior copy. Running jobs resume on startup. Browser theme and saved filters live separately in local storage. Never commit the database or operator exports.

## Evidence boundary

Local CSV and read-only questions work without AI. The workflow builder uses deterministic local rules by default. For agent-generated proposals via Vercel AI Gateway set `AI_GATEWAY_API_KEY` (optional `STUDIO_AGENT_MODEL` defaults to `anthropic/claude-sonnet-5.6`), or set HTTPS `STUDIO_AGENT_BASE_URL`, `STUDIO_AGENT_API_KEY`, and `STUDIO_AGENT_MODEL`. The selected model is saved visibly on the workflow. Only enter public company research goals. A generated plan is not a verified fact. Reopening a saved plan does not invoke the model. Companies House requires separate authorization, a server-only COMPANIES_HOUSE_KEY and the market checkbox. Preview also makes external requests when that source is enabled. Reads are capped at 1,000 records per SIC; result counts are not TAM. The [SIC catalogue](https://resources.companieshouse.gov.uk/sic/) is bundled. There is no score, email sending, scheduled agent or deployment.

## Repeat verification

Use Node 24, `npm ci --ignore-scripts` and `npx playwright install chromium`. Stop the interactive server before rebuilding. Run `npm run quality` for Prettier, ESLint (no warnings), TypeScript, Vitest, the production build and offline Playwright tests. Use `npm run format` to fix formatting and `npm run lint` for lint diagnostics. Run `npm audit` separately.

To match CI, include the loopback acquisition fixture. Without it, Playwright skips the search, page-read and retry journey. Leave `STUDIO_LIVE_CONTEXT` unset.

```sh
STUDIO_FIXTURE_ORIGIN=http://127.0.0.1:4197 npm run quality
```

Playwright uses a separate database under .studio/tests and port 4189. It clears the registry key. Screenshots go under test-results. The GitHub Actions job is named **Market Studio quality**; require this check in the main branch ruleset to block merges on failure.

## Try the graph studio on test data

```bash
npm run build
STUDIO_TEST_DATA=1 STUDIO_DIRECTORY=.studio/test-data npm start
```

Open [Graph Studio](http://127.0.0.1:4180/graph-studio). Companies and contacts are fictional. Use a separate directory from your real workspace. The live model is disabled in test mode.

### Find and edit an agent

Select **Add step** and choose **Agent** for a typed research task, or **Eve research specialist** to choose a follow-up for a company. The **Agents** tab also lists cards nested inside saved subgraphs. Open a card to review its goal, inputs, tools, stop conditions and spending limit. Connect the unanswered or unknown branch before running. Saving a new child revision leaves the parent pinned until you select the new revision there.

For an offline conversation, start the test server with both `STUDIO_TEST_DATA=1` and `STUDIO_EVE_SIMULATION=1`. Open **New graph**, type a market question in Eve and inspect the preview before selecting **Apply**. Save the draft separately. This uses the Vercel Eve framework with scripted replies. It supports a limited set of edits and can abstain.

The following checks use synthetic data. Run them after building, with port 4189 available. The browser case prepares an example market through MCP and edits the company investigation in Studio. The workflow cases change the evidence while keeping the company fixed.

```sh
npx playwright test browser/graph-studio.spec.ts --workers=1 -g "scripted Eve specialist handoff"
npx vitest run --maxWorkers=1 tests/workflow/eve-market.test.ts
```

Review the selected route, quoted passage, uncertainty and next check in **Agents**. When a new review replaces the evidence behind an earlier decision, that recommendation is withdrawn. Replaying a saved run uses its journal. A missing receipt requires investigation before the result can be reused.

## Let agents build graphs over MCP

Set `STUDIO_MCP_TOKEN` to a random value of at least 32 characters before starting the app. Then connect a local agent to `http://127.0.0.1:4180/api/mcp` (Streamable HTTP) with the header `Authorization: Bearer <token>`.

The agent should call `read_guide` first. It can then read the step list, check and save graphs, start and stop runs, and collect approved drafts. It cannot answer a review or approve a draft. Those stay in the app.

Use `ask_eve` to propose an editable plan. Pass a goal and the definition returned by `get_graph`, optionally naming a selected node. The proposal does not save a graph, authorize tools or start a run. On a connected workspace, each planning request requires `model.call` and has its own $1 ceiling. Use `plan_research` for the explicit market example. Use `replay_run` for a completed run. Item numbers in a replay summary apply only within that response.

On live data, an agent can start only runs that need no permissions. To allow more, list them in `STUDIO_MCP_GRANTS`, for example `companies-house.read,source.read`. Adding `model.call` lets each run spend up to $1.

Paid web search is off unless `STUDIO_CONTEXT_DEV_CALLS` is set. It is the total number of paid calls this workspace may ever make, across all runs. Raise it to allow more.

Market Studio never sends email. The agent claims an approved draft, sends it from its own account, then reports the result and any reply. Each draft can be claimed once.

## Review a private business brief

In an authenticated hosted workspace, open **Business brief** to review the seller's offer, goals, constraints and lessons. Each reference contains a title and a reviewed summary. Revoking a reference removes that summary from the current record. Reopen the latest revision before retrying a conflicting edit. The brief remains separate from prospect records, graph inputs, model context and MCP. It does not upload files or provide automatic memory to Eve.

The panel requires an explicit server-side `STUDIO_TENANT_ID`, an authenticated HTTPS session and separate UI and MCP credentials. It stays closed in local and test mode. This version binds one business to a server configuration.

Migration 002 adds the tenant-scoped brief table. Run migrations as a schema owner. Give the separate application role only the required table privileges (SELECT, INSERT and UPDATE for this table), without ownership or row-security bypass. The CLI and startup worker serialize pending migrations in one transaction. A failure rolls the batch back and the next request can retry startup. For application rollback, retain the table and revert the code. Verify actual grants and tenant separation before hosted rollout.

To rehearse locally with `initdb` and `pg_ctl` on PATH, run `STUDIO_LOCAL_POSTGRES_TEST=1 npm test -- --maxWorkers=1 tests/business-postgres.test.ts`. The test creates a private disposable PostgreSQL cluster on a Unix socket, exercises concurrent migration, isolation and revocation, then stops and removes that cluster.

## Hosted production on Vercel

Local `npm run studio` stays SQLite, loopback and QuickJS. Production uses Neon Postgres, Vercel Workflows and AI Gateway. Do not deploy until that is separately approved.

Marketplace and project setup:

1. Create a Vercel project for this repository. Enable Fluid compute, OIDC for the project, and Deployment Protection for **All Deployments**.
2. Install **Neon** from the Vercel Marketplace. It injects `DATABASE_URL` and `POSTGRES_URL`. Prefer the pooled URL at runtime. Use the unpooled URL for migrations when it is present.
3. Enable Vercel Workflow on the project.
4. Set the environment variables below. Names only; never commit values.
5. Run `npm run migrate` against the production database, or let the first hosted request apply pending migrations. Hosted SQL is embedded in the function bundle, so migrate does not need a `migrations` directory at runtime. A failed startup migration is logged and does not take down every request.
6. After deploy, run `STUDIO_SMOKE_URL=https://your-deployment STUDIO_ACCESS_TOKEN=... npm run smoke`. If Deployment Protection returns 302, also set `VERCEL_AUTOMATION_BYPASS_SECRET` to the project's Protection Bypass for Automation secret. The smoke client then sends `x-vercel-protection-bypass` and `x-vercel-set-bypass-cookie: true` on every request.

Required hosted environment variables:

- `DATABASE_URL` or `POSTGRES_URL`
- `STUDIO_ACCESS_TOKEN` (at least 32 characters)
- `STUDIO_MCP_TOKEN` (at least 32 characters)
- `STUDIO_PUBLIC_ORIGIN` (exact HTTPS origin)
- `STUDIO_TENANT_ID` (defaults to `algo-soup`)

Optional:

- `DATABASE_URL_UNPOOLED` or `POSTGRES_URL_NON_POOLING`
- `AI_GATEWAY_API_KEY` (local fallback; Vercel uses OIDC)
- `STUDIO_SPEND_CAP_USD` (defaults to `5`; the process fails closed when exceeded)
- `STUDIO_AGENT_MODEL`, `STUDIO_AGENT_INPUT_USD_PER_MILLION`, `STUDIO_AGENT_OUTPUT_USD_PER_MILLION`
- `STUDIO_MCP_GRANTS`
- `COMPANIES_HOUSE_KEY`, `CONTEXT_DEV_API_KEY`, `STUDIO_CONTEXT_DEV_CALLS`, `MONID_API_KEY`
- `VERCEL_AUTOMATION_BYPASS_SECRET` (optional; `npm run smoke` sends this as `x-vercel-protection-bypass` with `x-vercel-set-bypass-cookie: true` so Deployment Protection does not return 302)

PIPEY remains a worked example of Event → Signal → State → Owner → Channel, not a hard-coded policy. Market Studio never sends email and never stores email credentials.
