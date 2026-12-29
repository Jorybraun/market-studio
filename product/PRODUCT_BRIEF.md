# Market Studio product brief

## Product

**29 December 2026 · Platform direction.** Market Studio is a visual agent workflow platform. One conversational Eve can design, inspect and revise systems through the same primitives as an MCP client. Start with a blank diagram, a saved graph or a sample. A user can build research, enrichment, outreach preparation, outbound operations or an unrelated automation without a code change for each scenario.

The unit of work is an editable agent with a goal, scoped tools, typed inputs, routes, limits and an explicit way to decline. Directed edges and reusable subgraphs describe possible handoffs. The source results and agent decisions determine which eligible work actually happens. Preserve the diagram, run logs, costs, citations and revision history together. Separate drafting, execution and deployment authority. A diagram can be useful before a source or model is connected.

The following GTM use case remains a demanding acceptance example. It does not constrain the platform's default graph, entry point, available roles or industries.

## GTM reference application

Market Studio is Algo Soup's internal, evidence-driven GTM research system. It is not the software sold to a prospect. It finds and studies companies that may have a workflow Algo Soup could improve with a separate bespoke automation engagement.

The long-term product can also serve PIPEY with a different market, source plan, fact catalog, qualification policy and commercial outcome.

## Operator outcome

Starting with a market thesis and no account list, the operator can:

1. define the intended market and exclusions;
2. discover named companies from real sources;
3. resolve each company to a stable identity;
4. enrich a frozen cohort from dated public evidence;
5. inspect typed facts, citations, counterevidence and unknowns;
6. review workflow hypotheses and decide what needs human research;
7. record real commercial outcomes;
8. test whether a signal improves research priority on later, unseen companies.

Every conclusion must answer: which company, which source, what was observed, when it happened, when we saw it, what remains unknown and which version produced it.

## Decision sequence

```text
Market thesis
  → intended TAM rule
  → company discovery
  → canonical identity
  → broad company enrichment
  → typed evidence facts
  → workflow hypothesis and counterevidence
  → qualification
  → research priority
  → human-approved commercial action
  → independently verified outcome
  → signal and policy evaluation
```

The stages remain distinct:

- TAM describes the population we intend to serve. Observed companies are source coverage, not the complete TAM.
- Discovery finds an account. It does not establish a problem.
- Enrichment collects relevant company data. It does not decide that every field is a signal.
- A workflow hypothesis is a sourced interpretation, not the client's confirmed process.
- Qualification requires a plausible problem, owner, urgency and commercial path.
- A booked call shows interest. A paid engagement or settled payment is a commercial outcome.

## Company registry and enrichment

The company registry keeps one legal identity with many dated observations. It can link brands, domains, subsidiaries, parents, people, documents, jobs, posts and events without merging distinct entities.

Enrichment fans out after identity is stable. Initial source families are:

- official registry and filings;
- company websites and documents;
- web, news and job search;
- approved public company posts and professional roles;
- technology and hiring evidence when its source and purpose are clear.

Collect broadly enough to support later research, not indiscriminately. Each field needs a business purpose, source, event time, observation time, coverage state and retention rule. Public information about people is limited to relevant professional roles. Unknown stays unknown.

## Agent system

This is a supervised multi-agent product.

- Eve is the operator's entry point and can propose a source or research plan.
- Retrieval adapters collect, hash, checkpoint and save evidence.
- Identity resolution is exact-first and abstains on fuzzy-only matches.
- Specialist readers handle one document and one fact definition at a time.
- An independent verifier checks the exact cited passage.
- A workflow researcher assembles supported facts and counterevidence into a hypothesis.
- An eval service compares immutable agent versions on frozen labelled cases.

Application code owns identity, storage, permissions, calculations, routing, budgets and promotion. An agent proposes. A person approves consequential changes.

## Scientific method

Qualitative research creates candidate fact definitions and hypotheses. Readers turn evidence into typed data. Code computes versioned signals from that data. A signal becomes useful only when it predicts a predeclared later outcome on companies not used to invent it.

Before evaluating a signal, freeze:

- unit of analysis;
- eligible population;
- cutoff and outcome horizon;
- formula and denominator;
- missingness and coverage rules;
- baseline;
- primary metric and practical improvement;
- guardrails and decision rule.

Preserve negative, null and inconclusive results. Separate association from causal evidence. Do not fit a predictive model until there are enough dated positive, negative, unresolved and unsampled outcomes.

## Controlled improvement

Each agent has immutable instructions, model, tools, limits and output schema. Human-labelled examples are split by company and publisher into development and untouched test sets. A candidate version is promoted only when it improves the registered primary metric and passes every safety, cost and latency guardrail.

Agents may propose prompts, sources, tools, fact definitions and thresholds. They cannot change their own production version, add a source, spend or promote themselves.

## First vertical slice

Use UK firms that provide buy-side acquisition search as the first worked market. This is a test cohort, not a permanent vertical.

From no account list, the prototype must:

1. discover at least ten real firms from two source routes;
2. resolve registry identity or show a review task;
3. enrich the cohort from registry, website, web/news/jobs and one approved social or professional source;
4. save original evidence and visible source coverage;
5. run one real source-planning agent, one reader and one independent verifier;
6. produce a reviewed packet with facts, counterevidence and unknowns;
7. compare agent outputs with at least twenty human labels.

Fixtures verify deterministic failure and recovery. They do not count toward live acceptance.

## Release boundary

The first slice ends at a reviewed research packet and agent eval report.

After the packet, the operator may also prepare contact lists and email drafts. A person approves each draft. An outside agent then claims it over MCP, sends it from its own account and reports the outcome. Market Studio holds no email credentials.

It has no:

- automatic outreach or prospect contact;
- model-generated lead score;
- claim of complete TAM coverage;
- claim that a public clue proves an internal workflow;
- predictive sales model;
- self-modifying production agent;
- deployment without separate approval.

## Proof

Acceptance records the tested revision and classifies evidence as:

- **local:** deterministic fixtures and local browser journeys;
- **real-provider:** observed calls to named sources or models;
- **deployed:** the tested behavior on an approved deployment.

A passing fixture, HTTP response or installed integration is not real-provider or deployed proof.
