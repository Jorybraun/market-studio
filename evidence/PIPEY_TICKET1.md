# Ticket 1 · PIPEY prove-out over MCP

Checked 27 December 2026 on revision `e395052`. This is a worked example, not product policy. Market Studio did not send email or store email credentials. Nothing was deployed.

## Approved sources and spend cap

Hard model/gateway cap: **USD $5.00** total.

Approved public hosts, read lightly and only over HTTPS:

- `find-and-update.company-information.service.gov.uk`
- `jobs.ashbyhq.com`
- `job-boards.greenhouse.io`
- `www.databricks.com`
- `artificial.io`
- `www.synthesia.io`

LinkedIn was treated as a lead only. A LinkedIn listing is not a live signal.

`robots.txt` was honoured. This cloud VM resolved public names to `198.18.0.0/15` addresses, which Market Studio correctly refuses. Public A records from DNS-over-HTTPS were pinned in the local hosts file for the approved names so the reader could reach the real sites. SSRF checks were not relaxed.

## Investigation

Live first-party or ATS pages, not GTM claims:

| Company         | Live hiring clue                                                                                                                                                                                                                                                                                          | Companies House                                     | Gate                                                                            |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------- |
| AssemblyAI      | [Forward Deployed Engineer, Onboarding](https://job-boards.greenhouse.io/assemblyai/jobs/4757907005), London. Posting says the person is "a seller first" and does not need an engineering title.                                                                                                         | ASSEMBLYAI UK LTD, 17642758, Active                 | Hold: hands-on build unconfirmed                                                |
| Artificial Labs | Open FDE is [Germany](https://jobs.ashbyhq.com/artificial/c9861d64-9d3e-4c6c-ad0b-caaf60a16273), not London. [Careers](https://artificial.io/careers) does not show a London FDE.                                                                                                                         | ARTIFICIAL LABS LTD, 08766928, Active               | Disqualify: no UK/London FDE                                                    |
| Databricks      | [Forward Deployed Engineer - Emerging Enterprise & DNB](https://www.databricks.com/company/careers/professional-services-operations/forward-deployed-engineer---emerging-enterprise--dnb-8439047002), London                                                                                              | DATABRICKS U.K. LIMITED, 10919206, Active           | Strong candidate if the live page still names London and hands-on work          |
| Cohere          | [Forward Deployed Engineer, Agentic Platform (Europe)](https://jobs.ashbyhq.com/cohere/2d256112-b336-4539-8133-a0bf7f6698f0). JSON-LD location is "European Union"; the page also names a London office.                                                                                                  | COHERE UK, LTD., 13987418, Active                   | Hold until London eligibility is explicit                                       |
| Taktile         | [Forward Deployed Engineer](https://jobs.ashbyhq.com/taktile/594e7ab1-3c77-43b5-be3f-bc30d513c14c). JSON-LD location is Berlin; the posting also says Berlin or London office, hybrid.                                                                                                                    | TAKTILE LTD, 16992965, Active                       | Hold: location is split across Berlin and London                                |
| Synthesia       | Claimed Senior Forward Deployed Engineer on [LinkedIn](https://uk.linkedin.com/jobs/view/senior-forward-deployed-engineer-at-synthesia-4473509929). [Careers](https://www.synthesia.io/careers) and the [Ashby board](https://jobs.ashbyhq.com/synthesia) list 14 roles and no Forward Deployed Engineer. | SYNTHESIA LIMITED, 10933652, Active, London NW1 3BF | No strong signal. LinkedIn listing is stale or unpublished on first-party pages |

Contact verification stayed unknown. No personal email was scraped or stored.

### What the pages actually contain

- Companies House overview pages give legal name, number, status, incorporation date, registered office and SIC. They do not name a hiring owner.
- Greenhouse job pages render the posting in HTML. Market Studio extracted the AssemblyAI title, London, and the seller-first wording.
- Ashby job pages are script shells. The posting text is in published JSON-LD. Before the fix, `read-page` returned the title and an empty body.
- Ashby board index pages keep role titles in script state, not JSON-LD. Market Studio still reads only the board title, for example "Synthesia Jobs".
- Synthesia's careers HTML, without a browser, does not include the open-role titles. A rendered careers page and the Ashby board both omitted any Forward Deployed Engineer role.
- JSON-LD `jobLocation` can disagree with the posting body. Taktile and Cohere are the examples.

## Graph built over MCP

Saved through `save_data` and `save_graph` on the local MCP server. Saving did not run a model.

Data types, revision 1: `pipey-nomination`, `pipey-signal`, `draft-packet`, `outcome-event`, `pipey-feedback`.

`pipey-feedback@1` listens for `OutcomeObserved`. Local MCP runs:

- bounced → suppress, re-resolve, follow-up channel `linkedin`
- replied → `replied`, handed to Jory
- no-response → one follow-up on another channel
- repeating event id `bounce-1` returned the same run

`pipey-research` was checked over MCP and not saved. `check_graph` reported: `Node "read-signal": the model google/gemini-3.8-flash is not connected`. The intended graph is Event → read job, careers and Companies House → agent signal → qualify / hold / disqualify → DraftPacket with `approvedBy` null. Contact fields stay null. The graph is a worked example.

## Real-provider model run

**Not run.** `AI_GATEWAY_API_KEY` was absent. The named secret `secret:repo:Jorybraun/PIPEY-RECRUITER:AI_GATEWAY_API_KEY` was not available in this environment. GitHub Actions secrets for that repo returned 404. No scripted model was substituted. Model spend: **USD $0.00**.

## Local checks

`format:check`, `lint` and `tsc --noEmit` passed. `vitest run tests --maxWorkers=1` passed: 470 passed, 1 skipped, 1 todo. The default parallel `npm test` on this VM timed out some workflow tests at 5 seconds; the same tests passed alone or in the serial run.

## Bugs fixed

1. Ashby job pages extracted no body text. `html()` now keeps published schema.org JobPosting text, and falls back to the page description only when the body is empty.
2. A private or reserved robots fetch was reported as `robots.txt unavailable`. The collector now keeps the original skip reason.

## Scale discovery

A later no-model discovery run is recorded in [ACCEPTANCE.md](ACCEPTANCE.md#scale-discovery-27-dec-2026). It did not reach hundreds of qualified leads. The 131-company list was an answer key only.

## Ticket 3 issues

- Connect `AI_GATEWAY_API_KEY` before any real agent run.
- `read-page` still cannot list roles on an Ashby board index or a script-rendered careers page.
- JSON-LD location can omit a London office named in the posting body.
- `search-companies-house` searches by SIC, not by company name or number. Identity reads used the public overview URL.
- `ask-person` cannot hold a custom DraftPacket. Approval stayed `null` on the packet.
- Agency policy is usually absent from the posting. Unknown is not permission.
- Owner and verified contact were not on the approved pages. Those fields must stay null.
