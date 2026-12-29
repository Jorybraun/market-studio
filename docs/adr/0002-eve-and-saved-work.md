# 0002 · Vercel Eve and saved Studio workflows

Accepted by operator direction on 29 December 2026 for local implementation. This supersedes the compiler, checkpoint and agent runtime decisions in [0001](0001-production-hosting-and-sandbox.md). The rest of the hosting and release boundaries remain in force.

## Why

The graph editor and research screen both called a custom assistant Eve. The agent's name led to a mistaken assumption that Studio already ran the [Vercel Eve framework](https://eve.dev/docs). The original package manifest contained no such dependency. The editor could propose changes, but the guided market path repeatedly assembled the same investigation. Changing search phrases alone failed to demonstrate delegation or adaptation.

## Decision

Use the official framework for the conversational agent. Register bounded Studio tools. Eve can inspect the current plan, propose visible specialists, delegate a question, seek contradictory evidence, change the proposed next step, or stop. A person can inspect the proposed revision and decide whether to accept it. Neither a tool result nor a plan confers new permissions. Manual editing and explicit examples must remain usable without a connected model.

Preserve Studio's typed graph as the operator's editable record of work. It describes full flows, nested subgraphs, tool scopes, inputs, outputs and branches. LangGraph is removed from the target architecture. Keep deterministic execution limited to validated dependencies and approved work. Do not move agent decisions into a substitute handwritten planner. Hosted durability remains a separate concern from research decisions.

## Compatibility and verification

- Keep historical database rows. A saved graph, nested body and revision must reopen. A changed pinned definition must stop a resume.
- Retain run leases, committed operation outcomes, effect receipts, decision history and exact nested paths. Do not repeat a completed external effect. Pause unresolved outcomes for review. Resume an independent sibling without changing a previously collected failure.
- Test restart, timeouts, review, budget refusal, cancellation and offline replay. Retain a reversible pre-change checkpoint. Do not drop or rewrite historical checkpoint data to satisfy a test.
- A framework test identifies the installed package, agent definition and registered tool call. A scripted model proves plumbing only. Separately inspect held-out decisions, a single evidence change, a justified stop and an insufficient-evidence case. Do not infer model quality from synthetic success.
- Keep source documents and reviewed records in Studio. Resolve the business from authenticated authority before memory retrieval. Use approved, traceable references and a bounded context. No external memory or tracing service is enabled by this decision.

## Rollout

Use the isolated integration branch. The first release check is the existing local operator journey plus the new paired cases. Record provider and hosting gaps. Any deployment, credentials, real data or external model use remains separately gated. If a revision breaks recovery, preserve its journal for diagnosis and return to the last compatible runtime and data snapshot together. Never resume a run on a changed manifest.
