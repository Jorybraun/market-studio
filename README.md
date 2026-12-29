# Market Studio

Build editable agent graphs in Studio or through MCP. The canvas, Vercel Eve and MCP share the same saved graph definition. LangGraph executes the approved revision. The [source catalogue](docs/SOURCE_CATALOG.md) and [S3 architecture](docs/adr/0003-source-capture.md) describe collection targets and distinguish them from available tools.

This standalone local app needs Node.js 24 (tested on 24.16) and npm. In the directory containing package.json, run:

    npm run studio

This installs the pinned dependencies from the npm registry, builds, and serves on loopback port 4180. Use the address printed by Next. On subsequent launches with the same build use `npm start`. Use one process per workspace. No other app, model or registry credentials are required. Do not expose this single-operator workspace on the network.

For a separately approved private instance, keep the server on loopback behind an authenticating HTTPS gateway. Use a fresh, absolute `STUDIO_DIRECTORY` outside the build, no inherited provider credentials, and set `STUDIO_PRIVATE_ORIGIN_FILE` to an operator-controlled file containing the exact HTTPS origin (without a trailing slash). Register the private gateway, then write the assigned origin to that file. The API stays closed until it matches. The origin check is not authentication. Everyone granted access through the gateway shares that instance's research and permissions; do not grant public access. Never point it at an operator's local workspace.

Only for an authenticated gateway that rewrites both Host and Origin, set `STUDIO_PRIVATE_PROXY_ORIGIN` to its exact upstream loopback origin (e.g. `http://localhost:4260`). Keep cross-origin requests disabled. The gateway must preserve Sec-Fetch-Site and X-Studio-Origin; the latter contains the encoded public origin, not a credential. A shared upstream must not be accessible via other gateways.

## Start without a company list

1. Open **New graph** or visit `/ingest?new`. Describe the outcome in the goal field. For example, “Find UK food manufacturers where late order changes might create extra work. Show evidence for and against each lead.” You can leave the source selection to Eve.
2. When connected, Eve can propose an editable graph using the installed tools. Review each card’s purpose, proposed searches or sites, limits and gaps. Revise or apply the proposal. Planning uses Gateway. Applying a proposal does not grant access or start collection. If Eve is offline, the field keeps your text while you stay on the page.
3. Save the graph, check the requested permissions and run the intended revision. Inspect the original URL, observation time and cited passages. Treat an unread page or rate limit as a gap. Reopen a saved result for offline review and keep the workspace private.

For direct control, use **Set up sources manually** at `/ingest?new&manual`. Manual collection previews and runs can make real source requests. A website branch reads the named sites within its limits.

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

1. Configure an authorized export to write `company-events.jsonl` beside the workspace database. Supply one JSON object per line with a mapped GB number, name, kind, date, HTTPS URL and supporting quote. Use the keys defined in [the feed schema](lib/ingest/watch.ts).

2. In **Signal watch** (`/ingest?new&watch`), choose **Allow local reads**. Studio checks the file every 10 seconds while the server runs, including after a restart. The tab can be closed. The export must supply exact GB numbers, public company quotes, HTTPS citations and event dates (UTC, not in the future). Use `hiring`, `mandate` or `service`. These are candidate signals, not verified facts. Studio does not visit citations or contact anyone.
3. Append new lines or atomically replace the file. Keep unseen rows until a successful read. A GB number, date, kind and citation identify one event and research proposal. Conflicting rewrites, invalid rows and missing files fail the whole check; correct the source and use **Retry now** or wait 30 seconds. See **Live trace** for changes and recovery. Pausing stops reads, not access to prior evidence.
4. Inspect a company's history, approve or dismiss each manual research action, then record the finding and evidence after review. A recorded decision and outcome are final. These are not commercial labels. Rows and feedback are retained in the private workspace.

For a **Hiring** signal, **Review employer** opens the original run at the saved posting in a new tab. Studio looks for one saved page at the exact citation URL (including query), one job, the same employer name and the same UTC posting day. Missing or ambiguous evidence stays on hold. **Recheck saved postings** only looks in this workspace. It never starts a run or visits a URL. This is a receipt lookup, not verification of the quote or GB identity. Check the original decision, buyer and agency restrictions and review the copy separately. No watch decision approves a draft or contact.

## Email template review · manual records only

1. Save a workflow with an **ICP & buyer** card. In that card's Config, open **Email template · manual review**. Save generic subject, body and closing question. Each saved workflow revision owns a separate template history; reopen the original saved plan for late results. Nothing is sent, scheduled or approved for contact.
2. Only after a separately authorised manual send, check the actual thread and record the template used, matched GB company number, a unique non-personal thread reference, UTC dates and result. No addresses or message transcripts. Select an existing thread to append a later result. One thread per account per template version; latest observation counts. Record opt-outs, complaints and agency restrictions ahead of any interest: they suppress the account across workspace template histories, not in external systems.
3. Only explicit owner interest counts. A repeated request for an example or process explanation from at least three different interested accounts and a strict majority of qualified replies suggests a new closing question. This is a review heuristic, not a measured lift or verified commercial outcome. Hard bounces at 2% or more prompt delivery review; zero interest across 20 or more declines or silent accounts prompts offer/cohort review instead.
4. Inspect the before/after and supporting references. Adopt or reject with a reason; adoption creates a new version with no inherited results. **Evidence & decisions** retains both choices. To correct a company or template within the same workflow revision, select the thread and explain the change. The latest entry replaces its vote without erasing history or lifting a suppression. The local ledger trusts manual classification, cannot independently verify sends or replies, and never imports research findings or simulated results.

## Optional CSV / registry baseline

1. Under **CSV discovery**, add **Discover companies** and select the relevant industries.
2. Upload a permitted CSV. Preview is limited to 25 input records. Run saves a revision and processes the input. Use Step to process one page at a time.
3. Open results. Accounts is the set accepted in this run; Source rows includes every disposition. For an unresolved row, record a hold or submit a single corrected CSV row with a reason. A correction is a separate run, not an edit. Use a new import for subsequent corrections.
4. Replay reads the journal. Reuse the frozen CSV and change an industry selection to compare results independently of changes in the input.
5. Open workflow to inspect routes or insert a typed segment. Notes are documentation, not executable prompts. Import/export JSON from Config. The schema at /schema documents structure; runtime checks also enforce routes, permissions and valid SIC codes.

CSV: preserve text and leading zeroes. Use ISO 8601 timestamps with offsets. Use semicolons between multiple SICs. Optional region is matched by case-insensitive substring, not geocoding. Use registration_number or company_number; select an explicit mapping if both occur. Limits: 12 MB, 50,000 rows. For real files, inspect Preview before Run. Registration number syntax is a screen, not proof of existence.

## Storage and backup

The default database is .studio/workspace.sqlite3 in this directory. STUDIO_DIRECTORY selects another directory. Pause any active run and stop the process before copying the whole directory, including any SQLite sidecars, to private storage. Restore into a fresh directory and point STUDIO_DIRECTORY at it before starting; keep the prior copy. Running jobs resume on startup. Browser theme and saved filters live separately in local storage. Never commit the database or operator exports.

## Evidence boundary

Manual edits and CSV review work without a model. Vercel Eve requires Vercel AI Gateway access via a linked project identity or server-side `AI_GATEWAY_API_KEY`, a permitted `STUDIO_AGENT_MODEL`, and verified input and output rates in `STUDIO_AGENT_INPUT_USD_PER_MILLION` and `STUDIO_AGENT_OUTPUT_USD_PER_MILLION`. Set a spend cap before enabling any calls. Registration lookups need separate permission and a server-only Companies House key. Use the [SIC catalogue](https://resources.companieshouse.gov.uk/sic/) for industry selection. A result count measures source coverage only.

## Repeat verification

Use Node 24, `npm ci --ignore-scripts` and `npx playwright install chromium`. Stop the interactive server before rebuilding. Run `npm run quality` for Prettier, ESLint (no warnings), TypeScript, Vitest, the production build and offline Playwright tests. Use `npm run format` to fix formatting and `npm run lint` for lint diagnostics. Run `npm audit` separately.

Keep provider credentials and legacy test settings out of CI. Use one Playwright worker and its separate workspace on port 4189. Deterministic contract checks do not establish agent quality. For an authorized agent check, begin in an empty workspace and keep the exact graph revision, observed routes, charges and real Gateway receipts. Never substitute programmed responses.

## Inspect a graph

Open [Graph Studio](http://127.0.0.1:4180/graph-studio). If saved work exists, select **New graph** to start blank.

Select **Add step** and choose **Agent** for a typed research task, or **Eve research specialist** to choose a follow-up for a company. The **Agents** tab also lists cards nested inside saved subgraphs. Open a card to review its goal, inputs, tools, stop conditions and spending limit. Connect the unanswered or unknown branch before running. Saving a new child revision leaves the parent pinned until you select the new revision there.

Review the selected route, quoted passage, uncertainty and next check in **Agents**. When a new review replaces the evidence behind an earlier decision, that recommendation is withdrawn. Replaying a saved run uses its journal. A missing receipt requires investigation before the result can be reused.

## Let agents build graphs over MCP

Set `STUDIO_MCP_TOKEN` to a random value of at least 32 characters before starting the app. Then connect a local agent to `http://127.0.0.1:4180/api/mcp` (Streamable HTTP) with the header `Authorization: Bearer <token>`.

The agent should call `read_guide` first. It can then read the step list, check and save graphs, start and stop runs, and collect approved drafts. It cannot answer a review or approve a draft. Those stay in the app.

For a new graph, call `ask_eve` with just `goal`. To revise that preview, send the returned `base` as `definition`, plus `previous` containing the original `baseDigest` and `proposal`. To edit a saved graph, supply the definition from `get_graph` and optionally select a node. A proposal does not save a graph, authorize tools or start a run. Each planning request requires `model.call` and has its own $1 ceiling. Use `replay_run` for a completed run. Item numbers in a replay summary apply only within that response.

On live data, an agent can start only runs that need no permissions. To allow more, list them in `STUDIO_MCP_GRANTS`, for example `companies-house.read,source.read`. Adding `model.call` lets each run spend up to $1.

Paid web search is off unless `STUDIO_CONTEXT_DEV_CALLS` is set. It is the total number of paid calls this workspace may ever make, across all runs. Raise it to allow more.

Market Studio never sends email. The agent claims an approved draft, sends it from its own account, then reports the result and any reply. Each draft can be claimed once.

## Review a private business brief

In an authenticated hosted workspace, open **Business brief** to review the seller's offer, goals, constraints and lessons. Each reference contains a title and a reviewed summary. Revoking a reference removes that summary from the current record. Reopen the latest revision before retrying a conflicting edit. The brief remains separate from prospect records, graph inputs, model context and MCP. It does not upload files or provide automatic memory to Eve.

The panel requires an explicit server-side `STUDIO_TENANT_ID`, an authenticated HTTPS session and separate UI and MCP credentials. It stays closed in local and test mode. This version binds one business to a server configuration.

Migration 002 adds the tenant-scoped brief table. Run migrations as a schema owner. Give the separate application role only the required table privileges (SELECT, INSERT and UPDATE for this table), without ownership or row-security bypass. The CLI and startup worker serialize pending migrations in one transaction. A failure rolls the batch back and the next request can retry startup. For application rollback, retain the table and revert the code. Verify actual grants and tenant separation before hosted rollout.

To rehearse locally with `initdb` and `pg_ctl` on PATH, run `STUDIO_LOCAL_POSTGRES_TEST=1 npm test -- --maxWorkers=1 tests/business-postgres.test.ts`. The test creates a private disposable PostgreSQL cluster on a Unix socket, exercises concurrent migration, isolation and revocation, then stops and removes that cluster.

## Release checks

Quality runs on each pull request, merge group and push to main. After the production build and browser checks it runs five isolated Postgres checks. Each starts a temporary cluster on a private Unix socket. The release check boots the built app in hosted mode on loopback with a separate read-only application role, rejects an anonymous request and checks the protected workspace. It verifies that startup installed the migrations and that opening Studio left no graphs, runs, model reservations or external effects. To reproduce the database step after `npm run build`, put `initdb` and `pg_ctl` on PATH and run

```sh
STUDIO_LOCAL_POSTGRES_TEST=1 STUDIO_LOCAL_RELEASE_TEST=1 npx vitest run --maxWorkers=1 tests/*-postgres.test.ts tests/postgres-workflow.test.ts tests/hosted-smoke.test.ts
```

These checks use no cloud credentials. Before enabling preview deployment, verify that both pooled and migration connections target a dedicated preview database. Startup can apply migrations before the first authenticated request. Keep the runtime role separate from the schema owner and verify row security with the runtime login. Keep deployment disabled if a preview shares production credentials or can modify production data. A green build alone cannot establish live Gateway behaviour or a safe deployment.

## Hosted production on Vercel

Local `npm run studio` stays SQLite, loopback and QuickJS. Production uses Neon Postgres, Vercel Workflows and AI Gateway. Do not deploy until that is separately approved.

Marketplace and project setup:

1. Create a Vercel project for this repository. Enable Fluid compute, OIDC for the project, and Deployment Protection for **All Deployments**.
2. Install **Neon** from the Vercel Marketplace. It injects `DATABASE_URL` and `POSTGRES_URL`. Prefer the pooled URL at runtime. Use the unpooled URL for migrations when it is present.
3. Enable Vercel Workflow on the project.
4. Set the environment variables below. Names only; never commit values.
5. Run `npm run migrate` against the production database, or let the first hosted request apply pending migrations. Hosted SQL is embedded in the function bundle, so migrate does not need a `migrations` directory at runtime. A failed startup migration is logged and does not take down every request.
6. With the access token in the environment, run `STUDIO_SMOKE_URL=https://your-deployment npm run smoke`. For protected previews supply the project’s automation secret as `VERCEL_AUTOMATION_BYPASS_SECRET`. The client checks the Graph Studio page and opens the workspace using its read API. It accepts empty workspaces, rejects redirects and never starts a saved graph. Set `STUDIO_SMOKE_REQUIRE_PLANNING=1` to fail if the workspace reports missing planning configuration. This verifies configuration only. Live agent behaviour needs separate Gateway receipts.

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
- `VERCEL_AUTOMATION_BYPASS_SECRET` (optional for the smoke client, sent only as the deployment protection header)

PIPEY remains a worked example of Event → Signal → State → Owner → Channel, not a hard-coded policy. Market Studio never sends email and never stores email credentials.
