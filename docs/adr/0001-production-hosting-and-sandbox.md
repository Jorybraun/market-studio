# ADR 0001 · Production hosting and sandbox architecture

- **Status:** Accepted
- **Date:** 2026-12-27
- **Ticket:** Ticket 6 · Production hosting and sandbox architecture
- **Deciders:** architecture
- **Implementation:** none in this ticket. No deployment, no cloud resources, no infra files.

This ADR chooses the production shape for Market Studio. Local development stays one loopback Next.js process, one SQLite workspace and QuickJS WASM. A later ticket may implement this shape only after separate approval. Deployment remains a separate approval, as the product brief already requires.

## Context

Market Studio is Algo Soup's internal research system. The saved graph revision is the executable market plan. The server compiles that graph onto LangGraph `StateGraph` (`lib/workflow/compile.ts`) and runs it. The canvas and Eve edit the same definition. Outside agents read and edit graphs over MCP at `/api/mcp`.

The current process, started from `instrumentation.ts`, is one Node 24 Next.js server that also runs:

- the discovery worker (`lib/worker.ts`);
- the ingest worker and signal-watch timer (`lib/ingest/worker.ts`);
- one LangGraph claim loop (`startWorkers` in `lib/workflow/runner.ts`, default `workers = 1`).

Durable state lives in one SQLite file per workspace. LangGraph checkpoints use `StoreCheckpoints`, fenced by a run lease (`lib/workflow/checkpoints.ts`). Replay uses an in-memory saver and the recorded journal, and makes no provider or model calls. Raw documents are content-addressed bytes in `ingest_blobs`. `docs/ARCHITECTURE.md` already names the production split: PostgreSQL for transactional records and pgvector passage indexes, object storage for raw documents.

Graph building blocks that this hosting decision must carry:

- **Data:** versioned field lists. A graph names an exact revision, for example `data:lead@1`.
- **Function:** a person's JavaScript, run today in QuickJS WASM (`lib/workflow-operations/sandbox.ts`) with a 250 ms deadline, a 16 MB memory limit, a fixed clock and no network, files, environment or modules. The runtime then refuses evidence the inputs did not contain.
- **Tool:** one journaled connector read.
- **Agent:** a chosen model, allowed tools, typed outputs and a spending limit. The worst-case cost of the next call must fit in what remains.
- **Event:** a typed start, from the canvas or from MCP `send_event`. The same event ID returns the same runs.

Hard product constraints that hosting must preserve:

- Market Studio never sends email and never stores email credentials. A person approves a draft. An outside agent claims it over MCP, sends it from its own account and reports the outcome.
- Application code owns identity, permissions, storage, routing, budgets and promotion. An agent proposes.
- Replay reads the journal and frozen snapshots only.
- One failed source cannot erase successful evidence from another.
- Secrets stay on the server. Function code never sees them.

The operator of the first hosted instance is a solo founder. Small-scale cost and operational burden are part of the decision, not an afterthought.

## Decision

Host the Next.js app and the MCP server as one always-on Node process on **Fly.io Machines**. Run LangGraph workers as a second always-on process from the same image. Store transactional records, leases, journals and LangGraph checkpoints in **Neon Postgres**, with a lease-fenced checkpointer that keeps the current `StoreCheckpoints` contract. Store crawled documents and evidence bytes in **Cloudflare R2**, keyed by tenant and SHA-256. Replace in-process QuickJS WASM, for hosted Function runs, with a **Vercel Sandbox** Firecracker microVM that has outbound network denied, no secrets mounted, a fixed clock and the same typed input and output contract. Isolate tenants in one Postgres database with `tenant_id` and row-level security, one R2 prefix, one MCP token, one sandbox and one AI Gateway key per tenant. Keep platform credentials in Fly secrets. Keep each tenant's model-gateway key encrypted in Postgres. Never store email credentials.

Local `npm run studio` remains SQLite, in-process workers and QuickJS. That path is the development and fixture baseline. It is not the hosted isolation boundary.

```text
                    HTTPS
         operator browser / outside MCP agent
                         |
                         v
              Fly Machine: Next.js + MCP
                         |
          +--------------+--------------+
          |                             |
          v                             v
   Neon Postgres                  Cloudflare R2
   graphs, runs, leases,          tenant/sha256
   journal, checkpoints,          original bytes
   encrypted tenant keys
          |
          v
   Fly Machine: LangGraph worker
          |
          +-- Tool / Agent / Event effects (journaled)
          |
          v
   Vercel Sandbox (Firecracker)
   Function code only; no network; no secrets
```

### 1. Durable hosting for the app and MCP server

**Choice:** one always-on Fly Machine running the Next.js Node server (`next start`), with Fly Proxy terminating HTTPS. MCP stays on the same process at `/api/mcp`. Auto-stop is off. The Machine does not keep workspace state on local disk.

Why this host:

- The process is a long-lived Node server. `instrumentation.ts` starts workers and a one-second watch timer. Source collection may run up to the 15-minute effect timeout already configured in `lib/workflow-server.ts`. Next.js documents a Node.js server as a full-feature deployment target ([self-hosting](https://nextjs.org/docs/app/guides/self-hosting), [deploying](https://nextjs.org/docs/app/getting-started/deploying)).
- Fly Machines are Firecracker microVMs with their own kernel, HTTPS at the proxy, private networking and always-on billing by the second ([Fly Machines](https://fly.io/machines/), [pricing](https://docs.fly.io/about/pricing)).
- MCP today refuses any Host other than loopback and refuses a browser `Origin` (`app/api/mcp/route.ts`). Hosted MCP keeps the bearer token, drops the loopback Host check, requires HTTPS, and issues one token per tenant. Approval of a draft stays in the app. MCP still cannot approve, and Market Studio still sends nothing.

The first hosted instance may still serve one tenant (Algo Soup). The schema, tokens and object keys include `tenant_id` from the first migration so a second tenant does not require a rewrite.

### 2. LangGraph workers and checkpoint storage

**Choice:** a second Fly Machine from the same image, running only the claim loops. Postgres holds `workflow_*` tables, the journal, leases and checkpoints. The production checkpointer implements `BaseCheckpointSaver` the way `StoreCheckpoints` does today: `thread_id` is the run ID, and every write asserts the current lease.

LangGraph's documented production checkpointer is `@langchain/langgraph-checkpoint-postgres` `PostgresSaver` ([checkpointers](https://docs.langchain.com/oss/javascript/langgraph/checkpointers), [PostgresSaver](https://reference.langchain.com/javascript/langchain-langgraph-checkpoint-postgres)). Market Studio will use Postgres as the store. It will not drop in stock `PostgresSaver` as the whole durability story, because the current saver also:

- refuses a checkpoint whose `thread_id` is not the leased run;
- refuses writes after the lease is lost;
- lives in the same transactional database as jobs, effects, holds and the journal.

Replay continues to use `MemorySaver` and recorded effects. A hosted replay still makes no provider, model or sandbox calls.

Neon is the Postgres service: managed backups, branching for restore drills, and pgvector on every plan ([Neon plans](https://neon.com/docs/introduction/plans), [pgvector](https://neon.com/docs/extensions/pgvector)). Production compute stays awake. Workers poll about every 500 ms, so scale-to-zero would fight the claim loop. `docs/ARCHITECTURE.md` already states that pgvector selects passages to inspect and that similarity never qualifies an account.

At small scale the worker count stays one, matching `startWorkers`. A second worker is added only after lease fencing is proven on Postgres. The web Machine does not claim jobs.

### 3. Generated-code sandbox replacing QuickJS WASM

**Choice:** hosted Function steps run in Vercel Sandbox. Each call still receives JSON input, a fixed `asOf` clock, no `Math.random`, and returns JSON. The host still runs `conform()` and refuses evidence the inputs did not contain. The sandbox has no Market Studio secrets, no database URL and no outbound network. Local tests and `STUDIO_TEST_DATA` keep QuickJS.

Function cards are short, pure and frequent: a foreach over 250 companies is 250 invocations, each capped at a quarter of a second today. A new microVM per invocation would dominate latency and cost. The hosted runner therefore keeps one sandbox per tenant for the life of an active run, executes Function calls inside it, and stops the sandbox when the run is idle. Vercel Sandbox bills provisioned memory for the whole session, including idle time, and stops compute charges when the sandbox stops ([pricing](https://vercel.com/docs/sandbox/pricing)). Network is allowed by default; hosted Function sandboxes set a deny-all outbound policy ([security model](https://vercel.com/docs/sandbox/concepts/security)).

QuickJS remains useful as a deterministic interpreter. It is not the hosted isolation boundary. The current embed runs inside the same Node process that holds the workspace database and, in production, would hold decrypted keys. `quickjs-emscripten` documents memory and interrupt limits; those are interpreter controls. Open reports also show `setMemoryLimit` failing to stop host memory growth with the prebuilt WASM ([quickjs-emscripten](https://github.com/justjake/quickjs-emscripten), [issue 255](https://github.com/justjake/quickjs-emscripten/issues/255)).

Firecracker is the isolation class this decision wants: a microVM with its own kernel, used for multi-tenant functions ([Firecracker](https://firecracker-microvm.github.io/)). Vercel Sandbox is the managed form of that class that a solo founder can call over an API without running KVM hosts.

The Function time and memory caps stay. A sandbox that exceeds them fails the step. Replay returns the journaled output and does not start a sandbox.

### 4. Object storage for crawled documents and evidence

**Choice:** Cloudflare R2, S3-compatible API, private bucket, object key `{tenant_id}/{sha256}`. Postgres rows keep the digest, URL, observation time, content type and origin. Raw bytes never enter journal payloads, matching `docs/ARCHITECTURE.md`.

On read, the server hashes the bytes and refuses a digest mismatch, as `lib/workflow-operations/evidence.ts` already does for SQLite blobs. The bucket is not public. The app streams bytes to an authenticated operator. R2 charges storage and operations and does not charge egress ([R2 pricing](https://developers.cloudflare.com/r2/pricing/), [S3 API](https://developers.cloudflare.com/r2/get-started/s3/)).

Local development may keep `ingest_blobs` or a content-addressed directory. The document contract does not change.

### 5. Tenant isolation

**Choice:** shared Fly app, shared Neon database, shared R2 bucket, isolated by tenant at every layer.

| Layer | Isolation |
| ----- | --------- |
| Postgres | `tenant_id` on every tenant-owned row. Row-level security enabled and forced. The app role is not the table owner and does not have `BYPASSRLS`. Each transaction sets `SET LOCAL` tenant context before touching tenant rows ([row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)). |
| Objects | Prefix `{tenant_id}/`. A digest from tenant A is never served to tenant B, even if the bytes match. |
| MCP | One bearer token per tenant, at least 32 characters, stored hashed. A token opens one tenant. |
| Functions | One sandbox identity per tenant. No cross-tenant reuse of a live VM. |
| Models | One AI Gateway API key per tenant, with its own budget ([Gateway API keys](https://vercel.com/docs/ai-gateway/authentication-and-byok/api-keys)). Agent spending limits still apply inside the tenant. |
| Workers | A claimed job carries `tenant_id`. The worker sets tenant context before reading checkpoints or effects. |

The first hosted tenant is Algo Soup. PIPEY, if it later uses Market Studio, is a second tenant with its own market, sources, facts and keys, as the product brief already allows.

Database-per-tenant is reserved for a later isolation upgrade if a tenant contract requires it. It is not the small-scale default: each extra database multiplies migrations, backups and restore drills for one operator.

### 6. Secret management

**Choice:** two stores, both server-side.

1. **Platform secrets** live in Fly secrets: `DATABASE_URL`, R2 access keys, the Vercel Sandbox token, the envelope-encryption key, and any platform source keys that are not tenant-specific. Fly stores them in an encrypted vault and injects them as environment variables at boot ([Fly secrets](https://docs.fly.io/apps/secrets)).
2. **Tenant secrets** live as ciphertext in Postgres: the tenant's AI Gateway API key, and any tenant source keys (Companies House, Context.dev, Monid). The worker decrypts a key only for the call that needs it. Ciphertext, key IDs and budgets may appear in operator views. Raw keys never appear in logs, traces, MCP results, Function inputs or journal payloads.

AI Gateway keys belong to the Vercel team and can carry a budget ([API keys](https://vercel.com/docs/ai-gateway/authentication-and-byok/api-keys)). If a tenant later brings a provider key, the worker uses request-scoped BYOK for that tenant only, with fallback to platform provider keys turned off for that tenant's spend ([BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)). Gateway keys are created as team-attributed service keys so they are not deactivated when a person leaves the Vercel team.

**Email credentials are not a secret class in this system.** Market Studio has no mailbox, SMTP setting, OAuth mail token or send path. Approved drafts are handed to an outside agent over MCP. That agent uses its own account.

Function sandboxes receive no secrets. Tool and Agent steps run in the worker, which already journals receipts and enforces grants and budgets.

## Cost at small scale

Figures below are list prices read on 2026-12-27. They exclude model tokens, paid search and source APIs. Confirm the vendor pages before any later spend.

Assumed small-scale shape: one Algo Soup tenant, one web Machine, one worker Machine, Neon compute always on, R2 under the free storage tier, Function sandboxes started for a run and stopped when idle.

| Item | Published rate | Small-scale sketch |
| ---- | -------------- | ------------------ |
| Fly `shared-cpu-2x` 2 GB, always on | $13.39 / month in `iad`/`ewr` ([Fly pricing](https://docs.fly.io/about/pricing)) | Two Machines ≈ $27 / month. Next.js plus workers needs more than the 256 MB size. |
| Neon Launch | $0.106 / CU-hour, $0.35 / GB-month, scale-to-zero can be disabled ([Neon plans](https://neon.com/docs/introduction/plans)) | A small always-on compute is on the order of tens of dollars if sized near 0.25–1 CU. Free plan storage is 1 GB and is a prototype tier, not the hosted target. |
| Cloudflare R2 Standard | Free tier 10 GB-month; then $0.0185 / GB-month from 2027-01-01 for new subscriptions; egress free ([R2 pricing](https://developers.cloudflare.com/r2/pricing/)) | A first research corpus fits in the free tier. |
| Vercel Sandbox Pro, `iad1` | $0.128 / active CPU-hour, $0.0212 / GB-hour provisioned memory, 1-minute minimum ([Sandbox pricing](https://vercel.com/docs/sandbox/pricing)) | A 2-minute, 1 vCPU, 2 GB Function session is listed at about $0.0018 in Vercel's own example. Cost stays small only if sandboxes stop when idle. One always-on 2 GB sandbox would be about 2 × 730 × $0.0212 ≈ $31 / month in memory alone. |
| AI Gateway | Per-token model prices, plus optional key budgets | Usually the largest variable cost. Unchanged by this ADR except that each tenant key has its own budget. |

A realistic idle month for one tenant is therefore Fly + Neon, plus pennies of R2 and Sandbox if sandboxes are stopped. Model spend sits on top and remains gated by agent spending limits and run grants.

## Operational burden for a solo founder

The chosen stack is four managed services and two always-on processes. The founder does not run Kubernetes, KVM hosts, a Firecracker jailer, a secrets cluster or a mail system.

Weekly operations that remain:

- deploy the Fly image and watch Machine health and logs;
- rotate Fly secrets and tenant gateway keys;
- confirm Neon backups and run a restore drill onto a branch;
- confirm R2 digests after restore;
- pause or destroy idle sandboxes and watch Sandbox spend;
- keep Node, Next.js and the sandbox image patched.

That is more than today's laptop process, and less than self-hosted Firecracker or a multi-account AWS estate. Doppler or Infisical would add another control plane for a handful of platform secrets; Fly secrets plus encrypted tenant rows cover the first hosted shape ([Doppler pricing](https://www.doppler.com/pricing), [Infisical pricing](https://infisical.com/pricing)).

## Migration path from the current local setup

This ticket stops at the decision. Implementation, when approved, proceeds in this order so each step can roll back to SQLite and QuickJS:

1. Add a Postgres `WorkflowStorage` that keeps the current lease, journal and append-only rules. Keep SQLite as the local default.
2. Port `StoreCheckpoints` to Postgres with the same lease fence. Prove restart, lease loss and replay on fixtures.
3. Move blob reads and writes behind a store interface. Local disk or SQLite remains valid. Hosted writes go to R2 and still verify SHA-256.
4. Run the claim loop as a separate process. The web process stops calling `startWorkers`.
5. Put Function execution behind a sandbox interface. QuickJS remains the local and fixture implementation. The hosted implementation calls Vercel Sandbox with network denied and the same `asOf` clock.
6. Add `tenant_id`, RLS and per-tenant MCP tokens. The first hosted tenant is the current workspace.
7. Move tenant gateway and source keys into encrypted rows. Platform credentials move to the host secret store.
8. Change MCP Host checks for HTTPS. Keep the rule that MCP cannot approve a draft and cannot send mail.
9. Deploy only after a separate approval. Record deployed evidence in `evidence/ACCEPTANCE.md` apart from local and real-provider evidence.

Until step 9, `npm run studio` on loopback remains the supported way to run Market Studio. README already says not to expose the single-operator workspace on the network.

## Risks

| Risk | Why it matters | Mitigation in the chosen shape |
| ---- | -------------- | ------------------------------ |
| Stock PostgresSaver without lease fencing | Two workers could write the same run | Keep `StoreCheckpoints` semantics on Postgres |
| Neon scale-to-zero | Claim loop and watch timer need a live database | Disable scale-to-zero on the production branch |
| RLS bypass | Table owner and `BYPASSRLS` skip policies | App role is not owner; `FORCE ROW LEVEL SECURITY`; `SET LOCAL` per transaction |
| Connection pooling and tenant context | A pooled session can leak the previous tenant | Set tenant context with `SET LOCAL` inside the transaction |
| Always-on sandboxes | Provisioned memory bills while idle | Stop the tenant sandbox when the run is idle |
| Sandbox network default | Vercel Sandbox allows outbound HTTP by default | Deny-all network policy; no secrets in the VM |
| QuickJS kept in the hosted process | Interpreter escape or WASM memory growth would sit next to keys | Hosted Functions leave the app process |
| MCP exposed beyond loopback | Token theft would grant graph control | HTTPS, per-tenant tokens, hashed at rest, no approve tool |
| Secret in a trace or journal | Hosted logs leave the laptop | Journal receipts and digests only; redact keys |
| R2 key sprawl | A leaked bucket key reads every tenant prefix | Short-lived or prefix-scoped credentials if the vendor supports them; otherwise one server key and application prefix checks plus digest checks |
| Vendor outage | Fly, Neon, R2 or Sandbox can fail independently | Runs pause; committed evidence stays; replay still works from Postgres and R2 |
| Behaviour drift from QuickJS | Hosted JS engine may differ from QuickJS | Keep the typed contract, fixed clock and fixture suite; record engine version on the run |
| Cost surprise | Model calls and idle sandboxes | Gateway key budgets, agent spending limits, sandbox stop, spend alerts |
| Scope creep into mail | A hosted app is a tempting place to add SMTP | No mail credentials, no send path, MCP draft claim only |

## Options rejected

### Hosting

| Option | Why it was rejected |
| ------ | ------------------- |
| **Vercel as the app and worker host** | Next.js on Vercel is a strong UI host, and this product already uses Vercel AI Gateway. The runtime is a poor fit for this process: Functions default to 300 s and cap at 800 s, or 1,800 s in beta ([limits](https://vercel.com/docs/functions/limitations), [duration](https://vercel.com/docs/functions/configuring-functions/duration)). The claim loop, ingest worker and watch timer are continuous. Source collection already allows 15 minutes. SQLite and in-process workers do not survive ephemeral instances. Splitting the UI onto Vercel and workers onto another host adds a second deploy path for a solo founder. |
| **Vercel Workflows as the graph runtime** | Market Studio already owns LangGraph compilation, leases, grants, budgets, journals and replay. Replacing that with a second workflow engine would duplicate authority. |
| **LangGraph Agent Server / LangSmith deployment** | LangChain documents that Agent Server handles checkpointing. Market Studio must keep grants, leases, spend limits and replay under application code. A hosted agent runtime would move that authority. |
| **Railway** | Always-on Node hosting is viable ([Railway pricing](https://railway.com/pricing.md)). Fly was chosen for Firecracker Machines, private networking and a documented secrets vault. Railway remains the fallback if Fly cannot run the Node 24 image. |
| **Single VPS (Hetzner, DigitalOcean) with Caddy** | Lowest cash cost, highest unpaid operations: OS patches, disk, TLS, backups, process supervision. A solo founder should not also be the hypervisor admin. |
| **AWS ECS/Fargate or Kubernetes** | Fits the workload and exceeds the operational budget of one person at this scale. |
| **Cloudflare Workers** | The app needs Node 24, LangGraph, a TCP Postgres driver and a long-lived worker. `PostgresSaver` itself documents that Workers cannot open raw TCP without Hyperdrive ([checkpoint-postgres](https://reference.langchain.com/javascript/langchain-langgraph-checkpoint-postgres)). |
| **Stay on loopback SQLite in production** | Fine for one operator on one laptop. It does not give durable multi-process workers, tenant isolation or a hosted MCP endpoint. README already forbids exposing that workspace. |

### Checkpoints and database

| Option | Why it was rejected |
| ------ | ------------------- |
| **Keep SQLite on a Fly volume** | One writer, one Machine, volume snapshots. Workers cannot safely share the file. Architecture already names PostgreSQL as the production store. |
| **Fly Managed Postgres** | Workable. Neon was chosen for branching restore drills, scale controls and documented pgvector, with less database operations for one person. |
| **Stock `PostgresSaver` only** | Right storage engine, incomplete contract. Lease fencing and run-ID checks stay in Market Studio's saver. |
| **Redis or LangGraph memory saver in production** | Not durable across process restart. Replay and holds need durable checkpoints. |

### Sandbox

| Option | Why it was rejected |
| ------ | ------------------- |
| **Keep QuickJS WASM in the hosted app process** | Fast and already deterministic. Isolation is the interpreter inside the process that holds secrets and the database. Memory limits have documented holes with the prebuilt WASM. Acceptable locally; not the hosted boundary. |
| **`isolated-vm`** | V8 isolates still share the Node process. The maintainer states that using it does not automatically make untrusted code safe, that memory limits are guidelines, and that isolates belong in a separate process ([isolated-vm](https://github.com/laverdet/isolated-vm)). A past advisory showed API misuse crossing isolates ([GHSA-mmhj-4w6j-76h7](https://github.com/laverdet/isolated-vm/security/advisories/GHSA-mmhj-4w6j-76h7)). |
| **Self-hosted Firecracker** | Correct isolation class ([Firecracker](https://firecracker-microvm.github.io/)). Requires KVM hosts, guest kernels, jailer, networking and image builds. That is a second product for a solo founder. |
| **AWS Lambda MicroVMs** | Managed Firecracker with suspend and resume ([Firecracker](https://firecracker-microvm.github.io/)). Pulls the Function path onto AWS while the app sits on Fly, which adds IAM, networking and a second cloud for one operator. Revisit if Vercel Sandbox cannot meet latency or network-deny requirements. |
| **E2B** | Also Firecracker microVMs, with a clear security write-up ([E2B isolation](https://docs.e2b.dev/faq/security-and-compliance), [price](https://docs.e2b.dev/faq/calculate-sandbox-price)). Usage rates are competitive. The Pro plan is $150 / month plus usage, and Hobby sessions cap at one hour. Vercel Sandbox is pay-as-you-go on Pro without that platform fee, and the rest of model traffic already uses Vercel AI Gateway. E2B remains the fallback sandbox vendor. |
| **gVisor** | Stronger than a plain container: the Sentry intercepts syscalls ([gVisor security](https://gvisor.dev/docs/architecture_guide/security/)). The production guide recommends bare metal for best isolation and performance ([production guide](https://gvisor.dev/docs/user_guide/production/)). A solo founder would still operate the hosts. MicroVMs are the stronger default for untrusted generated code. |
| **Plain Docker / Node `vm`** | Shared kernel or shared process. Not an isolation boundary for generated code. |
| **One new microVM per Function invocation** | Isolation is fine; foreach latency and creation cost are not. Pool per tenant per active run instead. |

### Object storage

| Option | Why it was rejected |
| ------ | ------------------- |
| **Keep bytes in Postgres or SQLite** | Simple locally. Hosted corpora of original pages will dominate database storage and backups. Architecture already separates raw bytes from rows. |
| **Fly volume directory** | Tied to one Machine. A second worker cannot share it without a network filesystem. |
| **Amazon S3** | Durable and familiar. Internet egress is billed after a small allowance ([S3 pricing](https://aws.amazon.com/s3/pricing/)). R2's free egress and S3 API fit a read-heavy evidence UI at lower small-scale cost. |
| **Vercel Blob** | Natural if the app were on Vercel. This decision does not host the app on Vercel. |
| **Public bucket or signed URLs in the browser** | Evidence is private workspace data. The app remains the only reader. |

### Tenancy and secrets

| Option | Why it was rejected |
| ------ | ------------------- |
| **One database per tenant from day one** | Strong isolation, high migration and backup burden for one operator. RLS plus prefixes is the small-scale default. |
| **Separate Fly app per tenant from day one** | Same burden. Revisit if a tenant requires process isolation. |
| **One shared AI Gateway key for every tenant** | Spend and revocation would mix tenants. Gateway keys already support per-key budgets. |
| **Put tenant keys only in Fly secrets** | Fly secrets are per app, injected into every Machine. They fit platform credentials. They do not scale to per-tenant keys without stuffing many values into one app vault and restarting Machines on each change. |
| **Doppler or Infisical as a required control plane** | Useful later for rotation workflow. Extra vendor, login and bill for a handful of platform secrets at this scale. |
| **Store email credentials "just in case"** | Forbidden. Outside agents claim approved drafts over MCP and send from their own accounts. Market Studio never sends email and never stores email credentials. |

## Consequences

- Later implementation tickets must follow this ADR or replace it with a new ADR.
- Local development does not change in this ticket.
- Hosted Function behaviour must keep the current contract: typed inputs, typed outputs, fixed clock, no invented evidence, replay without a sandbox call.
- Hosted MCP is a public HTTPS endpoint with per-tenant tokens. It still cannot approve drafts or send mail.
- `docs/ARCHITECTURE.md` already describes PostgreSQL plus object storage. This ADR names the vendors and the sandbox. An architecture-doc update belongs with the implementation ticket, not with this decision record.
- No cloud account, token, bucket, database or Machine is created by accepting this ADR.

## References

Code and product authority read for this decision:

- `product/PRODUCT_BRIEF.md`
- `docs/ARCHITECTURE.md`
- `TICKETS.md`
- `evidence/ACCEPTANCE.md`
- `lib/workflow/compile.ts`, `lib/workflow/runner.ts`, `lib/workflow/checkpoints.ts`, `lib/workflow/sqlite.ts`
- `lib/workflow-operations/sandbox.ts`, `lib/workflow-operations/function.ts`, `lib/workflow-operations/agent.ts`, `lib/workflow-operations/event.ts`
- `lib/mcp/server.ts`, `app/api/mcp/route.ts`
- `instrumentation.ts`, `lib/workflow-server.ts`

Vendor documentation:

- [Next.js self-hosting](https://nextjs.org/docs/app/guides/self-hosting)
- [Next.js deploying](https://nextjs.org/docs/app/getting-started/deploying)
- [Fly Machines](https://fly.io/machines/)
- [Fly.io pricing](https://docs.fly.io/about/pricing)
- [Fly.io secrets](https://docs.fly.io/apps/secrets)
- [LangGraph JS checkpointers](https://docs.langchain.com/oss/javascript/langgraph/checkpointers)
- [LangGraph PostgresSaver](https://reference.langchain.com/javascript/langchain-langgraph-checkpoint-postgres)
- [Neon plans](https://neon.com/docs/introduction/plans)
- [Neon pgvector](https://neon.com/docs/extensions/pgvector)
- [Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/)
- [Cloudflare R2 S3 API](https://developers.cloudflare.com/r2/get-started/s3/)
- [Amazon S3 pricing](https://aws.amazon.com/s3/pricing/)
- [Vercel Functions limits](https://vercel.com/docs/functions/limitations)
- [Vercel Function duration](https://vercel.com/docs/functions/configuring-functions/duration)
- [Vercel Sandbox](https://vercel.com/docs/sandbox)
- [Vercel Sandbox security](https://vercel.com/docs/sandbox/concepts/security)
- [Vercel Sandbox pricing](https://vercel.com/docs/sandbox/pricing)
- [Vercel AI Gateway API keys](https://vercel.com/docs/ai-gateway/authentication-and-byok/api-keys)
- [Vercel AI Gateway BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)
- [Firecracker](https://firecracker-microvm.github.io/)
- [E2B sandbox isolation](https://docs.e2b.dev/faq/security-and-compliance)
- [E2B sandbox pricing](https://docs.e2b.dev/faq/calculate-sandbox-price)
- [gVisor security model](https://gvisor.dev/docs/architecture_guide/security/)
- [gVisor production guide](https://gvisor.dev/docs/user_guide/production/)
- [quickjs-emscripten](https://github.com/justjake/quickjs-emscripten)
- [quickjs-emscripten memory limit issue](https://github.com/justjake/quickjs-emscripten/issues/255)
- [isolated-vm](https://github.com/laverdet/isolated-vm)
- [PostgreSQL row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- [Railway pricing](https://railway.com/pricing.md)
- [Doppler pricing](https://www.doppler.com/pricing)
- [Infisical pricing](https://infisical.com/pricing)
