# ADR 0001 · Production hosting and sandbox architecture

**29 December amendment.** [0002](0002-eve-and-saved-work.md) governs execution and recovery. [0003](0003-source-capture.md) replaces the private Blob destination and related isolation and cost assumptions with an Amazon S3 target. The original choices below remain as history.

- **Status:** Accepted
- **Date:** 2026-12-27
- **Revised:** 2026-12-27 · all-Vercel production
- **Ticket:** Ticket 6 · Production hosting and sandbox architecture
- **Deciders:** Jory
- **Implementation:** none in this ticket. No deployment, no cloud resources, no infra files.

This ADR chooses the production shape for Market Studio. Local development stays one loopback Next.js process, one SQLite workspace and QuickJS WASM. A later ticket may implement this shape only after separate approval. Deployment remains a separate approval, as the product brief already requires.

The first accepted draft of this ADR chose Fly.io Machines, Cloudflare R2 and Fly secrets. Jory then decided to host production entirely on Vercel. This revision records that decision. Fly.io and E2B stay in the record as alternatives.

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

Host production on **Vercel**.

- The Next.js app and the MCP server run as Vercel Functions on the Vercel deployment of this repository.
- Long-running graph and agent runs execute as durable **Vercel Workflows**. **Vercel Queues** dispatch Workflow steps, and carry independent fan-out jobs when a run needs them.
- **Neon Postgres**, installed from the Vercel Marketplace, stores transactional records, leases, journals and LangGraph checkpoints. The checkpointer keeps the current `StoreCheckpoints` contract: `thread_id` is the run ID, and every write asserts the current lease. Tenant isolation uses `tenant_id` and row-level security.
- Hosted Function code runs in **Vercel Sandbox**, with outbound network denied by default.
- Crawled documents and evidence bytes live in a private **Vercel Blob** store, keyed by tenant and SHA-256.
- Platform credentials live in **Vercel Secret environment variables**. Each tenant's model calls go through **Vercel AI Gateway**, with one Gateway key per tenant.

LangGraph remains the graph compiler and the checkpoint model. A Workflow hosts one Market Studio run: each durable step advances the compiled graph, writes checkpoints to Neon, and journals effects. Workflows do not replace grants, leases, budgets, the journal or replay. A person still approves consequential changes in the app. MCP still cannot approve a draft, and Market Studio still sends nothing.

Local `npm run studio` remains SQLite, in-process workers and QuickJS. That path is the development and fixture baseline. It is not the hosted isolation boundary.

```text
                    HTTPS
         operator browser / outside MCP agent
                         |
                         v
              Vercel: Next.js app + MCP
                         |
          +--------------+--------------+
          |                             |
          v                             v
   Neon Postgres                  Vercel Blob
   (Marketplace)                  private store
   graphs, runs, leases,          tenant/sha256
   journal, checkpoints,          original bytes
   RLS, encrypted tenant keys
          |
          v
   Vercel Workflow  (+ Queues when a run fans out)
          |
          +-- Tool / Agent / Event effects (journaled)
          +-- model calls via Vercel AI Gateway
          |
          v
   Vercel Sandbox (Firecracker)
   Function code only; outbound network denied; no secrets
```

### 1. Durable hosting for the app and MCP server

**Choice:** deploy the Next.js app to Vercel. MCP stays on the same deployment at `/api/mcp`. Vercel terminates HTTPS. The deployment keeps no workspace state on local disk.

Why this host:

- Next.js is a first-party Vercel target. The product already calls Vercel AI Gateway for model work.
- One Vercel project holds the app, Workflows, Queues, Blob, Sandbox, Secret environment variables and the Neon Marketplace connection. A solo founder operates one control plane.
- MCP today refuses any Host other than loopback and refuses a browser `Origin` (`app/api/mcp/route.ts`). Hosted MCP keeps the bearer token, drops the loopback Host check, requires HTTPS, and issues one token per tenant. Approval of a draft stays in the app.

Vercel Functions default to 300 seconds and, on Pro, can run up to 800 seconds, or 1,800 seconds in beta ([duration](https://vercel.com/docs/functions/configuring-functions/duration), [limits](https://vercel.com/docs/functions/limitations)). Request handlers stay short. A canvas click, an MCP call or `send_event` starts a Workflow and returns. The Workflow owns the long run.

The first hosted instance may still serve one tenant (Algo Soup). The schema, tokens and object keys include `tenant_id` from the first migration so a second tenant does not require a rewrite.

### 2. LangGraph workers and checkpoint storage

**Choice:** each Market Studio run is a Vercel Workflow. Workflow steps run on Vercel Functions. Vercel Queues dispatch those steps ([Workflows](https://vercel.com/docs/workflows), [Queues](https://vercel.com/docs/queues), [background workers](https://vercel.com/docs/background-workers)). When a graph fans out independent source or document work, the Workflow may also publish those jobs to a Queue; each consumer is idempotent, because Queues deliver at least once.

Neon Postgres, provisioned through the Vercel Marketplace, holds `workflow_*` tables, the journal, leases and checkpoints ([Marketplace storage](https://vercel.com/docs/marketplace-storage), [Neon on Vercel](https://neon.com/docs/guides/vercel-managed-integration)). The Marketplace injects `DATABASE_URL` as a Secret environment variable. Production uses a pooled connection string, because Functions open many short-lived connections.

The production checkpointer implements `BaseCheckpointSaver` the way `StoreCheckpoints` does today. LangGraph's documented production checkpointer is `@langchain/langgraph-checkpoint-postgres` `PostgresSaver` ([checkpointers](https://docs.langchain.com/oss/javascript/langgraph/checkpointers), [PostgresSaver](https://reference.langchain.com/javascript/langchain-langgraph-checkpoint-postgres)). Market Studio will use Postgres as the store. It will not drop in stock `PostgresSaver` as the whole durability story, because the current saver also:

- refuses a checkpoint whose `thread_id` is not the leased run;
- refuses writes after the lease is lost;
- lives in the same transactional database as jobs, effects, holds and the journal.

`PostgresSaver` uses `node-postgres` and a TCP connection. Vercel Functions provide the Node.js runtime, so that driver is available. The Cloudflare Workers TCP limit does not apply here.

Replay continues to use `MemorySaver` and recorded effects. A hosted replay still makes no provider, model or sandbox calls. Workflow event logs are operational history for the host. They are not a second source of truth for research evidence.

Each Workflow step must finish inside the Function duration limit. Source collection currently allows up to the 15-minute effect timeout in `lib/workflow-server.ts`. A step that cannot finish in 800 seconds is split, or uses the 1,800-second beta on a supported Node.js runtime. A Workflow run itself has no maximum duration, and a wait for human review uses a Workflow hook and consumes no compute while suspended ([Workflow pricing and limits](https://vercel.com/docs/workflows/pricing)).

Neon provides managed backups, branching for restore drills, and pgvector on every plan ([Neon plans](https://neon.com/docs/introduction/plans), [pgvector](https://neon.com/docs/extensions/pgvector)). Production compute stays awake so canvas and MCP reads do not wait on a cold start. `docs/ARCHITECTURE.md` already states that pgvector selects passages to inspect and that similarity never qualifies an account.

The local claim loop in `startWorkers` stays for `npm run studio`. Hosted runs do not poll SQLite from `instrumentation.ts`.

### 3. Generated-code sandbox replacing QuickJS WASM

**Choice:** hosted Function steps run in Vercel Sandbox. Each call still receives JSON input, a fixed `asOf` clock, no `Math.random`, and returns JSON. The host still runs `conform()` and refuses evidence the inputs did not contain. The sandbox has no Market Studio secrets and no database URL. Outbound network is denied by default. Local tests and `STUDIO_TEST_DATA` keep QuickJS.

Function cards are short, pure and frequent: a foreach over 250 companies is 250 invocations, each capped at a quarter of a second today. A new microVM per invocation would dominate latency and cost. The hosted runner therefore keeps one sandbox per tenant for the life of an active run, executes Function calls inside it, and stops the sandbox when the run is idle. Vercel Sandbox bills provisioned memory for the whole session, including idle time, and stops compute charges when the sandbox stops ([pricing](https://vercel.com/docs/sandbox/pricing)). Network is allowed by default; hosted Function sandboxes set a deny-all outbound policy ([security model](https://vercel.com/docs/sandbox/concepts/security)).

QuickJS remains useful as a deterministic interpreter. It is not the hosted isolation boundary. The current embed runs inside the same Node process that holds the workspace database and, in production, would hold decrypted keys. `quickjs-emscripten` documents memory and interrupt limits; those are interpreter controls. Open reports also show `setMemoryLimit` failing to stop host memory growth with the prebuilt WASM ([quickjs-emscripten](https://github.com/justjake/quickjs-emscripten), [issue 255](https://github.com/justjake/quickjs-emscripten/issues/255)).

Firecracker is the isolation class this decision wants: a microVM with its own kernel, used for multi-tenant functions ([Firecracker](https://firecracker-microvm.github.io/)). Vercel Sandbox is the managed form of that class on the same platform as the app.

The Function time and memory caps stay. A sandbox that exceeds them fails the step. Replay returns the journaled output and does not start a sandbox.

### 4. Object storage for crawled documents and evidence

**Choice:** a private Vercel Blob store, object key `{tenant_id}/{sha256}` ([Blob](https://vercel.com/docs/vercel-blob)). Postgres rows keep the digest, URL, observation time, content type and origin. Raw bytes never enter journal payloads, matching `docs/ARCHITECTURE.md`.

On read, the server hashes the bytes and refuses a digest mismatch, as `lib/workflow-operations/evidence.ts` already does for SQLite blobs. The store is private: the app checks the tenant and streams bytes to an authenticated operator. A public blob URL is not used for evidence ([Blob pricing](https://vercel.com/docs/vercel-blob/usage-and-pricing)).

Local development may keep `ingest_blobs` or a content-addressed directory. The document contract does not change.

### 5. Tenant isolation

**Choice:** one Vercel project, one Neon database, one private Blob store, isolated by tenant at every layer.

| Layer | Isolation |
| ----- | --------- |
| Postgres | `tenant_id` on every tenant-owned row. Row-level security enabled and forced. The app role is not the table owner and does not have `BYPASSRLS`. Each transaction sets `SET LOCAL` tenant context before touching tenant rows ([row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)). |
| Objects | Prefix `{tenant_id}/`. A digest from tenant A is never served to tenant B, even if the bytes match. |
| MCP | One bearer token per tenant, at least 32 characters, stored hashed. A token opens one tenant. |
| Functions | One sandbox identity per tenant. No cross-tenant reuse of a live VM. Outbound network denied. |
| Models | One AI Gateway API key per tenant, with its own budget ([Gateway API keys](https://vercel.com/docs/ai-gateway/authentication-and-byok/api-keys)). Agent spending limits still apply inside the tenant. |
| Workflows | A started run carries `tenant_id`. Each step sets tenant context before reading checkpoints or effects. |

The first hosted tenant is Algo Soup. PIPEY, if it later uses Market Studio, is a second tenant with its own market, sources, facts and keys, as the product brief already allows.

Database-per-tenant is reserved for a later isolation upgrade if a tenant contract requires it. It is not the small-scale default: each extra database multiplies migrations, backups and restore drills for one operator.

### 6. Secret management

**Choice:** two stores, both server-side.

1. **Platform secrets** live in Vercel Secret environment variables: the Neon `DATABASE_URL`, the Blob read-write token, the envelope-encryption key, and any platform source keys that are not tenant-specific. Secret values are write-only after saving and are injected into the deployment at runtime ([environment variables](https://vercel.com/docs/environment-variables), [Secret variables](https://vercel.com/docs/environment-variables/sensitive-environment-variables)). Marketplace integrations can inject their own credentials the same way.
2. **Tenant secrets** live as ciphertext in Postgres: the tenant's AI Gateway API key, and any tenant source keys (Companies House, Context.dev, Monid). The Workflow step decrypts a key only for the call that needs it. Ciphertext, key IDs and budgets may appear in operator views. Raw keys never appear in logs, traces, MCP results, Function inputs, Workflow payloads or journal payloads.

Model calls go through Vercel AI Gateway. Gateway keys belong to the Vercel team and can carry a budget ([API keys](https://vercel.com/docs/ai-gateway/authentication-and-byok/api-keys)). If a tenant later brings a provider key, the step uses request-scoped BYOK for that tenant only, with fallback to platform provider keys turned off for that tenant's spend ([BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)). Gateway keys are created as team-attributed service keys so they are not deactivated when a person leaves the Vercel team. On a Vercel deployment, OIDC can authenticate the app to Gateway; tenant isolation still uses the per-tenant key or request-scoped credential so spend and revocation stay separate.

**Email credentials are not a secret class in this system.** Market Studio has no mailbox, SMTP setting, OAuth mail token or send path. Approved drafts are handed to an outside agent over MCP. That agent uses its own account.

Function sandboxes receive no secrets. Tool and Agent steps run in the Workflow, which already journals receipts and enforces grants and budgets.

## Cost at small scale

Figures below are list prices read on 2026-12-27. They exclude model tokens, paid search and source APIs. Confirm the vendor pages before any later spend. Pro usage draws from the plan's monthly credit, then bills on demand ([Vercel pricing](https://vercel.com/pricing)).

Assumed small-scale shape: one Algo Soup tenant, Vercel Pro, Neon through the Marketplace with compute always on, a private Blob store holding a first research corpus, Workflows for graph and agent runs, Function sandboxes started for a run and stopped when idle.

| Item | Published rate | Small-scale sketch |
| ---- | -------------- | ------------------ |
| Vercel Pro | $20 / month, including $20 of usage credit ([pricing](https://vercel.com/pricing)) | The plan fee is the idle floor. Light Function, Workflow, Queue, Blob and Sandbox usage can sit inside the credit. |
| Vercel Functions, `iad1` | Active CPU from $0.128 / hour; Provisioned Memory from $0.0106 / GB-hour; invocations $0.60 / million ([Function pricing](https://vercel.com/docs/functions/usage-and-pricing)) | Canvas, MCP and Workflow steps bill only while invoked. Waiting on a model or database does not count as Active CPU; memory still bills while the request is in flight. |
| Vercel Workflows | $0.02 / 1K events; $0.50 / GB written; $0.50 / GB-month retained ([Workflow pricing](https://vercel.com/docs/workflows/pricing)) | A successful step records three events. A run that waits for review sleeps without compute. Keep step payloads small; evidence bytes stay in Blob. |
| Vercel Queues | 1 million operations for $0.60–$0.96, metered in 4 KiB chunks; idempotent sends bill at 2× ([Queues pricing](https://vercel.com/docs/queues/pricing)) | Workflows already dispatch through Queues. Extra fan-out topics stay cheap at one-tenant volume. |
| Neon via Marketplace | Launch: $0.106 / CU-hour, $0.35 / GB-month; scale-to-zero can be disabled ([Neon plans](https://neon.com/docs/introduction/plans)) | A small always-on compute is on the order of tens of dollars if sized near 0.25–1 CU. Marketplace billing can land on the Vercel invoice. Free plan storage is 1 GB and is a prototype tier, not the hosted target. |
| Vercel Blob | Storage $0.023 / GB; simple operations $0.40 / million; advanced operations $5.00 / million; Blob data transfer $0.05 / GB, with Pro Flat Rate CDN covering listed transfer ([Blob pricing](https://vercel.com/docs/vercel-blob/usage-and-pricing)) | A first research corpus of a few gigabytes is cents of storage. Private delivery goes through a Function, so reads also use Function time. |
| Vercel Sandbox Pro, `iad1` | **$0.128 / active CPU-hour**, **$0.0212 / GB-hour** provisioned memory, 1-minute minimum ([Sandbox pricing](https://vercel.com/docs/sandbox/pricing)) | A 2-minute, 1 vCPU, 2 GB Function session is listed at about $0.0018 in Vercel's own example. Cost stays small only if sandboxes stop when idle. One always-on 2 GB sandbox would be about 2 × 730 × $0.0212 ≈ $31 / month in memory alone. |
| AI Gateway | Per-token model prices, plus optional key budgets | Usually the largest variable cost. Each tenant key has its own budget. |

A realistic idle month for one tenant is therefore the Pro fee plus Neon, with Workflow, Queue, Blob and Sandbox usage often inside the included credit if sandboxes stop when idle. Model spend sits on top and remains gated by agent spending limits and run grants.

## Operational burden for a solo founder

The chosen stack is one Vercel project plus Neon from the Marketplace. The founder does not run Kubernetes, KVM hosts, a Firecracker jailer, a second cloud for object storage, a separate secrets vendor or a mail system.

Weekly operations that remain:

- watch Vercel deployments, Function logs, Workflow runs and Queue retries;
- rotate Secret environment variables and tenant gateway keys;
- confirm Neon backups and run a restore drill onto a branch;
- confirm Blob digests after restore;
- stop idle sandboxes and watch Sandbox, Workflow and Gateway spend;
- keep Node, Next.js, the Workflow SDK and the sandbox runtime patched.

That is more than today's laptop process, and less than operating Fly Machines beside a Vercel app, or self-hosting Firecracker. Doppler or Infisical would add another control plane; Vercel Secret environment variables plus encrypted tenant rows cover the first hosted shape ([Doppler pricing](https://www.doppler.com/pricing), [Infisical pricing](https://infisical.com/pricing)).

## Migration path from the current local setup

This ticket stops at the decision. Implementation, when approved, proceeds in this order so each step can roll back to SQLite and QuickJS:

1. Add a Postgres `WorkflowStorage` that keeps the current lease, journal and append-only rules. Keep SQLite as the local default.
2. Port `StoreCheckpoints` to Postgres with the same lease fence. Prove restart, lease loss and replay on fixtures.
3. Move blob reads and writes behind a store interface. Local disk or SQLite remains valid. Hosted writes go to private Vercel Blob and still verify SHA-256.
4. Start each hosted run as a Vercel Workflow. Split any step that would exceed Function duration. Use Queues for independent fan-out. The hosted web process stops calling `startWorkers`.
5. Put Function execution behind a sandbox interface. QuickJS remains the local and fixture implementation. The hosted implementation calls Vercel Sandbox with outbound network denied and the same `asOf` clock.
6. Add `tenant_id`, RLS and per-tenant MCP tokens. The first hosted tenant is the current workspace.
7. Move tenant gateway and source keys into encrypted rows. Platform credentials move to Vercel Secret environment variables. Model calls go through AI Gateway.
8. Change MCP Host checks for HTTPS. Keep the rule that MCP cannot approve a draft and cannot send mail.
9. Deploy only after a separate approval. Record deployed evidence in `evidence/ACCEPTANCE.md` apart from local and real-provider evidence.

Until step 9, `npm run studio` on loopback remains the supported way to run Market Studio. README already says not to expose the single-operator workspace on the network.

## Risks

| Risk | Why it matters | Mitigation in the chosen shape |
| ---- | -------------- | ------------------------------ |
| Function duration | A source collection can exceed 300 s or 800 s | Split Workflow steps; use the 1,800 s beta only where the runtime supports it |
| Workflow event cap | Node.js Workflow runs fail at 25,000 events | Keep research payloads in Neon and Blob; split large foreach work into child workflows |
| Queue redelivery | At-least-once delivery can repeat a step | Keep Market Studio idempotency keys and journaled effects |
| Stock PostgresSaver without lease fencing | Two steps could write the same run | Keep `StoreCheckpoints` semantics on Postgres |
| Serverless connection storms | Functions open many Postgres connections | Use Neon pooling; set `SET LOCAL` tenant context inside each transaction |
| Neon scale-to-zero | A cold database stalls canvas and MCP reads | Disable scale-to-zero on the production branch |
| RLS bypass | Table owner and `BYPASSRLS` skip policies | App role is not owner; `FORCE ROW LEVEL SECURITY`; `SET LOCAL` per transaction |
| Connection pooling and tenant context | A pooled session can leak the previous tenant | Set tenant context with `SET LOCAL` inside the transaction |
| Always-on sandboxes | Provisioned memory bills while idle | Stop the tenant sandbox when the run is idle |
| Sandbox network default | Vercel Sandbox allows outbound HTTP by default | Deny-all network policy; no secrets in the VM |
| QuickJS kept in the hosted process | Interpreter escape or WASM memory growth would sit next to keys | Hosted Functions leave the app process |
| MCP exposed beyond loopback | Token theft would grant graph control | HTTPS, per-tenant tokens, hashed at rest, no approve tool |
| Secret in a trace, Workflow log or journal | Hosted logs leave the laptop | Journal receipts and digests only; redact keys; keep raw bytes out of Workflow payloads |
| Public Blob URL | Evidence is private workspace data | Private store; the app is the only reader |
| Vendor outage | Vercel, Neon or Sandbox can fail independently | Runs pause; committed evidence stays; replay still works from Postgres and Blob |
| Behaviour drift from QuickJS | Hosted JS engine may differ from QuickJS | Keep the typed contract, fixed clock and fixture suite; record engine version on the run |
| Cost surprise | Model calls, idle sandboxes and Workflow retention | Gateway key budgets, agent spending limits, sandbox stop, spend alerts |
| Queues and Daemons still beta | Delivery or worker behaviour can change | Prefer Workflows for graph runs; treat extra Queue topics as idempotent jobs |
| Scope creep into mail | A hosted app is a tempting place to add SMTP | No mail credentials, no send path, MCP draft claim only |

## Options rejected

### Hosting

| Option | Why it was rejected |
| ------ | ------------------- |
| **Fly.io Machines for the app and a Fly worker** | Recorded alternative. Always-on Firecracker Machines, HTTPS and Fly secrets fit a long-lived Node process ([Fly Machines](https://fly.io/machines/), [pricing](https://docs.fly.io/about/pricing), [secrets](https://docs.fly.io/apps/secrets)). The first draft of this ADR chose that shape. Jory decided to keep production on Vercel so the app, Workflows, Sandbox, Blob, Gateway and Marketplace database share one platform. Fly remains the fallback if Workflow steps cannot carry Market Studio runs. |
| **Vercel Daemons as the graph worker** | Daemons keep a process running and bill memory while idle ([Daemons](https://vercel.com/docs/daemons)). They are in public beta, do not run on Preview, and recreate the always-on claim loop. Workflows match multi-step runs, human-review waits and crash recovery without an idle worker. |
| **Vercel Functions alone, with no Workflow** | A request cannot hold a full research run. Function duration is capped. `waitUntil` and `after()` share that cap ([background workers](https://vercel.com/docs/background-workers)). |
| **Replace LangGraph with Workflow SDK as the graph language** | Market Studio already compiles saved graphs onto LangGraph, with leases, grants, budgets, journals and replay. Workflows host the run. They do not become a second graph authority. |
| **LangGraph Agent Server / LangSmith deployment** | LangChain documents that Agent Server handles checkpointing. Market Studio must keep grants, leases, spend limits and replay under application code. A hosted agent runtime would move that authority. |
| **Railway** | Always-on Node hosting is viable ([Railway pricing](https://railway.com/pricing.md)). It adds a second platform beside the Vercel services this decision already uses. |
| **Single VPS (Hetzner, DigitalOcean) with Caddy** | Lowest cash cost, highest unpaid operations: OS patches, disk, TLS, backups, process supervision. A solo founder should not also be the hypervisor admin. |
| **AWS ECS/Fargate or Kubernetes** | Fits the workload and exceeds the operational budget of one person at this scale. |
| **Cloudflare Workers** | The app needs Node 24, LangGraph and a TCP Postgres driver. `PostgresSaver` documents that Workers cannot open raw TCP without Hyperdrive ([checkpoint-postgres](https://reference.langchain.com/javascript/langchain-langgraph-checkpoint-postgres)). |
| **Stay on loopback SQLite in production** | Fine for one operator on one laptop. It does not give durable hosted runs, tenant isolation or a hosted MCP endpoint. README already forbids exposing that workspace. |

### Checkpoints and database

| Option | Why it was rejected |
| ------ | ------------------- |
| **Keep SQLite on the hosted deployment** | Functions do not share a durable local disk. Architecture already names PostgreSQL as the production store. |
| **A Postgres host outside the Vercel Marketplace** | Workable. Neon through the Marketplace keeps credentials, preview branches and billing on the same project. |
| **Stock `PostgresSaver` only** | Right storage engine, incomplete contract. Lease fencing and run-ID checks stay in Market Studio's saver. |
| **Redis or LangGraph memory saver in production** | Not durable across process restart. Replay and holds need durable checkpoints. |
| **Workflow event log as the only checkpoint store** | Workflows resume their own steps. Market Studio still needs its journal, leases, grants and LangGraph checkpoints in Postgres. |

### Sandbox

| Option | Why it was rejected |
| ------ | ------------------- |
| **Keep QuickJS WASM in the hosted Function** | Fast and already deterministic. Isolation is the interpreter inside the process that holds secrets and the database. Memory limits have documented holes with the prebuilt WASM. Acceptable locally; not the hosted boundary. |
| **`isolated-vm`** | V8 isolates still share the Node process. The maintainer states that using it does not automatically make untrusted code safe, that memory limits are guidelines, and that isolates belong in a separate process ([isolated-vm](https://github.com/laverdet/isolated-vm)). A past advisory showed API misuse crossing isolates ([GHSA-mmhj-4w6j-76h7](https://github.com/laverdet/isolated-vm/security/advisories/GHSA-mmhj-4w6j-76h7)). |
| **E2B** | Recorded alternative. Firecracker microVMs, with a clear security write-up ([E2B isolation](https://docs.e2b.dev/faq/security-and-compliance), [price](https://docs.e2b.dev/faq/calculate-sandbox-price)). Usage rates are competitive. The Pro plan is $150 / month plus usage, and Hobby sessions cap at one hour. Vercel Sandbox stays on the same platform as the app and is pay-as-you-go on Pro. E2B remains the fallback if Vercel Sandbox cannot meet latency or network-deny requirements. |
| **Self-hosted Firecracker** | Correct isolation class ([Firecracker](https://firecracker-microvm.github.io/)). Requires KVM hosts, guest kernels, jailer, networking and image builds. That is a second product for a solo founder. |
| **Self-hosted sandboxes on Compute Engine nested-virt VMs** | Later cost option, not the first hosted shape. Compute Engine can expose nested virtualization so an L1 VM can run KVM guests ([nested virtualization](https://docs.cloud.google.com/compute/docs/instances/nested-virtualization/overview)). Firecracker's own notes describe that path for development hosts ([Firecracker GCE setup](https://github.com/firecracker-microvm/firecracker/blob/main/docs/dev-machine-setup.md)). Nested guests can lose 10% or more performance, and the founder would operate images, networking and the jailer. Revisit only if Vercel Sandbox cost at higher volume justifies that operations load. |
| **AWS Lambda MicroVMs** | Managed Firecracker with suspend and resume ([Firecracker](https://firecracker-microvm.github.io/)). Pulls the Function path onto AWS while the app sits on Vercel. |
| **gVisor** | Stronger than a plain container: the Sentry intercepts syscalls ([gVisor security](https://gvisor.dev/docs/architecture_guide/security/)). The production guide recommends bare metal for best isolation and performance ([production guide](https://gvisor.dev/docs/user_guide/production/)). A solo founder would still operate the hosts. |
| **Plain Docker / Node `vm`** | Shared kernel or shared process. Not an isolation boundary for generated code. |
| **One new microVM per Function invocation** | Isolation is fine; foreach latency and creation cost are not. Pool per tenant per active run instead. |

### Object storage

| Option | Why it was rejected |
| ------ | ------------------- |
| **Keep bytes in Postgres or SQLite** | Simple locally. Hosted corpora of original pages will dominate database storage and backups. Architecture already separates raw bytes from rows. |
| **Cloudflare R2** | Recorded alternative from the first draft. S3 API, free egress, low storage price ([R2 pricing](https://developers.cloudflare.com/r2/pricing/)). All-Vercel production keeps evidence in Vercel Blob so the founder does not operate a second object store. |
| **Amazon S3** | Durable and familiar. Internet egress is billed after a small allowance ([S3 pricing](https://aws.amazon.com/s3/pricing/)). |
| **Public Blob store or signed URLs in the browser** | Evidence is private workspace data. The app remains the only reader. |

### Tenancy and secrets

| Option | Why it was rejected |
| ------ | ------------------- |
| **One database per tenant from day one** | Strong isolation, high migration and backup burden for one operator. RLS plus prefixes is the small-scale default. |
| **Separate Vercel project per tenant from day one** | Same burden. Revisit if a tenant requires process isolation. |
| **One shared AI Gateway key for every tenant** | Spend and revocation would mix tenants. Gateway keys already support per-key budgets. |
| **Put every tenant key in Vercel environment variables** | Project environment variables fit platform credentials. They do not scale to per-tenant keys without a deploy or a growing secret list for each new tenant. |
| **Fly secrets** | Fit a Fly app. This decision does not host the app on Fly. |
| **Doppler or Infisical as a required control plane** | Useful later for rotation workflow. Extra vendor, login and bill for a handful of platform secrets at this scale. |
| **Store email credentials "just in case"** | Forbidden. Outside agents claim approved drafts over MCP and send from their own accounts. Market Studio never sends email and never stores email credentials. |

## Consequences

- Later implementation tickets must follow this ADR or replace it with a new ADR.
- Local development does not change in this ticket.
- Hosted Function behaviour must keep the current contract: typed inputs, typed outputs, fixed clock, no invented evidence, replay without a sandbox call.
- Hosted MCP is a public HTTPS endpoint with per-tenant tokens. It still cannot approve drafts or send mail.
- Hosted graph and agent runs are Vercel Workflows. LangGraph compilation, leases, grants, budgets and the journal stay in Market Studio.
- `docs/ARCHITECTURE.md` already describes PostgreSQL plus object storage. This ADR names the vendors and the sandbox. An architecture-doc update belongs with the implementation ticket, not with this decision record.
- No cloud account, token, bucket, database, Workflow or Sandbox is created by accepting this ADR.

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

- [Vercel pricing](https://vercel.com/pricing)
- [Vercel Functions limits](https://vercel.com/docs/functions/limitations)
- [Vercel Function duration](https://vercel.com/docs/functions/configuring-functions/duration)
- [Vercel Functions pricing](https://vercel.com/docs/functions/usage-and-pricing)
- [Vercel Workflows](https://vercel.com/docs/workflows)
- [Vercel Workflows pricing](https://vercel.com/docs/workflows/pricing)
- [Vercel Queues](https://vercel.com/docs/queues)
- [Vercel Queues pricing](https://vercel.com/docs/queues/pricing)
- [Background workers on Vercel](https://vercel.com/docs/background-workers)
- [Vercel Daemons](https://vercel.com/docs/daemons)
- [Vercel Sandbox](https://vercel.com/docs/sandbox)
- [Vercel Sandbox security](https://vercel.com/docs/sandbox/concepts/security)
- [Vercel Sandbox pricing](https://vercel.com/docs/sandbox/pricing)
- [Vercel Blob](https://vercel.com/docs/vercel-blob)
- [Vercel Blob pricing](https://vercel.com/docs/vercel-blob/usage-and-pricing)
- [Vercel environment variables](https://vercel.com/docs/environment-variables)
- [Vercel Secret environment variables](https://vercel.com/docs/environment-variables/sensitive-environment-variables)
- [Vercel Marketplace storage](https://vercel.com/docs/marketplace-storage)
- [Neon Vercel-managed integration](https://neon.com/docs/guides/vercel-managed-integration)
- [Vercel AI Gateway API keys](https://vercel.com/docs/ai-gateway/authentication-and-byok/api-keys)
- [Vercel AI Gateway BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)
- [LangGraph JS checkpointers](https://docs.langchain.com/oss/javascript/langgraph/checkpointers)
- [LangGraph PostgresSaver](https://reference.langchain.com/javascript/langchain-langgraph-checkpoint-postgres)
- [Neon plans](https://neon.com/docs/introduction/plans)
- [Neon pgvector](https://neon.com/docs/extensions/pgvector)
- [PostgreSQL row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- [Fly Machines](https://fly.io/machines/)
- [Fly.io pricing](https://docs.fly.io/about/pricing)
- [Fly.io secrets](https://docs.fly.io/apps/secrets)
- [Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/)
- [Amazon S3 pricing](https://aws.amazon.com/s3/pricing/)
- [Firecracker](https://firecracker-microvm.github.io/)
- [Firecracker GCE nested-virt setup](https://github.com/firecracker-microvm/firecracker/blob/main/docs/dev-machine-setup.md)
- [Compute Engine nested virtualization](https://docs.cloud.google.com/compute/docs/instances/nested-virtualization/overview)
- [E2B sandbox isolation](https://docs.e2b.dev/faq/security-and-compliance)
- [E2B sandbox pricing](https://docs.e2b.dev/faq/calculate-sandbox-price)
- [gVisor security model](https://gvisor.dev/docs/architecture_guide/security/)
- [gVisor production guide](https://gvisor.dev/docs/user_guide/production/)
- [quickjs-emscripten](https://github.com/justjake/quickjs-emscripten)
- [quickjs-emscripten memory limit issue](https://github.com/justjake/quickjs-emscripten/issues/255)
- [isolated-vm](https://github.com/laverdet/isolated-vm)
- [Railway pricing](https://railway.com/pricing.md)
- [Doppler pricing](https://www.doppler.com/pricing)
- [Infisical pricing](https://infisical.com/pricing)
