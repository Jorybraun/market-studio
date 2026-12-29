# Source catalogue for Studio

29 December 2026 · [Source and storage decision](adr/0003-source-capture.md) · [Work orders](../TICKETS.md#source-capture-work-orders--29-december-2026)

Use this as a review queue. Every entry starts disabled. The cadence is a collection proposal. An accessible page, an existing adapter and permission to archive bytes are three different checks. Keep a separate source version per schema, jurisdiction, licensing context and data product. No industry or source belongs in a default graph.

**Capture** means a public payload was retrieved and inspected locally. **Code** identifies an existing implementation without claiming an end-to-end run. **Candidate** means the source needs integration and rights review. **Restricted** requires an agreement, account authority or a specific retention decision. No row claims that a bucket or schedule is live.

Only [`read-page` and `search-companies-house`](../lib/workflow-operations/tools.ts) are installed source tools for graph agents. Acquisition adapters use a separate path. The inventory covers 24 sources or source groups. Four had payloads inspected locally across two publishers, six have code, nine are candidates and five are restricted. The entries describe their readiness for this collection plan.

## Business identity and sites

| Source | Status | Retrieval and boundary |
| --- | --- | --- |
| [Companies House register](https://developer-specs.company-information.service.gov.uk/companies-house-public-data-api/reference) | Code | Use scoped advanced search and company profile reads. Store jurisdiction plus company number as text. Check history by number. A registered office alone cannot identify an operating site. |
| [Companies House bulk company data](https://download.companieshouse.gov.uk/en_output.html) | Candidate | Check the dated ZIP index for releases. Pin every part before publishing a snapshot. Filter by status and SIC, preserve original numbers and confirm ambiguous matches. |
| [Accounts and control filings](https://www.gov.uk/guidance/companies-house-data-products) | Candidate | Separate accounts ZIPs and corporate control snapshots. Capture company number, filing ID, period end, filing date and amendment. A reported staff average belongs to that period. Exclude unrelated personal fields. |
| [FSA monthly approvals](https://www.data.gov.uk/dataset/2c80e0ce-ee1c-4f26-ba6f-1e1ae1bd8ee9/approved-food-establishments) | Capture | Follow dated CSV links. Record raw approval number, trading name, postcode, activity, country and authority. Retain exact row positions. Whitespace-normalized IDs can collide. The population excludes businesses outside approval scope. |
| [FSA daily approvals](https://www.data.gov.uk/dataset/ae9e6e0b-66fd-4a2d-a093-663171e41043/approved-food-establishments-daily-update) | Capture | Read the [daily CSV](https://fsaopendata.blob.core.windows.net/fsaopendatacatalog/source_data.ApprovedEstPublication_Daily.csv) after the publisher's 07:00 refresh. Check the source date. Parse double-pipe values independently of the monthly schema. Treat both as one evidence family. |
| [Food hygiene ratings](https://ratings.food.gov.uk/open-data) | Capture | Read an establishment via the version 2 API or the authority feed. Include FHRSID, business type, rating date and authority. Check [reuse terms](https://ratings.food.gov.uk/terms-and-conditions) and recycled IDs. A staff canteen rating cannot describe the plant. |
| [FSA food alerts](https://data.food.gov.uk/food-alerts/ui/reference) | Candidate | Check feed availability, retain alert ID and modified timestamp with a replay window. Separate product, retailer, recalling business and manufacturer. Never infer a facility from the brand alone. |
| [Planning Data](https://www.planning.data.gov.uk/docs) | Candidate | Query named English datasets by authority and area. Bind to site coordinates only after review. Verify local coverage. A proposal is not evidence of completed construction. |

## Operations, customers and procurement

| Source | Status | Retrieval and boundary |
| --- | --- | --- |
| [Traffic Commissioners operator records](https://www.data.gov.uk/dataset/2a67d1ee-8f1b-43a3-8bc6-e8772d162a3c/traffic-commissioners-goods-and-public-service-vehicle-operator-license-records) | Capture | Inspect the regional CSV index weekly. All eight files were read in memory during the local check. Retain only permitted corporate fields and receipts. A licence can repeat across rows and sites. Group by licence and keep operating centres distinct. Never sum repeated capacity fields or infer utilization. |
| [Active MOT stations](https://www.gov.uk/government/publications/active-mot-test-stations) | Candidate | Re-resolve the published attachment by date. Keep site number, postcode and test classes. Exclude contact fields. |
| [HMRC imports and exports](https://www.uktradeinfo.com/api-documentation/) | Candidate | Filter Import and Export by month, follow same-host OData next links and stay below the documented rate limit. Key direction, trader, commodity and month. Review [terms](https://www.uktradeinfo.com/terms-and-conditions) and suppression. This cannot identify an invoice or spending amount by itself. |
| [Find a Tender](https://www.find-tender.service.gov.uk/api/1.0/ocdsReleasePackages) | Candidate | Poll by publication window and stage with overlap. Store OCID and release ID. Retain amendments and distinguish buyer, lot, supplier, contract date and publication date. |
| [Contracts Finder](https://www.gov.uk/government/publications/open-contracting) | Candidate | Use published OCDS or daily releases. Check duplicate notices across portals and confirm legal identifiers. A notice value is not revenue. |
| [Local government expenditure](https://www.scambs.gov.uk/about-your-council/data-and-information/transparency-code/expenditure-exceeding-500) | Candidate | Track one publisher and period per file. Preserve supplier, department, amount, refunds and payment date where published. Check [coverage thresholds](https://www.gov.uk/government/publications/local-government-transparency-code-2015/local-government-transparency-code-2015) and redactions. |
| [Waste carriers in England](https://www.data.gov.uk/dataset/961d75f3-3270-4926-afc2-f897d9a07386/waste-carriers-brokers-and-dealers161) | Restricted | Check licence and purpose before collection. The listed one-year permitted period rules out an indefinite archive. Retention must cover versions, derivatives and backups. |
| Company websites and customer disclosures | Code | Pin allowed domains, paths and pages. Prefer legal disclosures, delivery terms, service areas, product sheets and dated customer cases. Keep publisher and claimed relationship direction. Verify relationships using another publisher. |
| Web search via Context.dev | Code | [Acquisition adapter](../lib/ingest/collect.ts) discovers URLs within limits. A snippet is a lead. Read the allowed underlying page and retain its own evidence. |

## Teams and permissioned evidence

| Source | Status | Retrieval and boundary |
| --- | --- | --- |
| [Greenhouse](https://docs.greenhouse.io/job-board.html) | Code | Poll approved board tokens. Key board plus posting ID. Capture updated time, title, department, role location and duties separately. |
| [Ashby](https://developers.ashbyhq.com/docs/public-job-posting-api) | Code | Read listed jobs only. Preserve job ID, job location, team, publication time and canonical posting. |
| [Lever](https://github.com/lever/postings-api) | Code | Use approved site slugs. Keep posting ID, creation time, location, description and duties. A generic office footer cannot locate a role. |
| [Apprenticeships](https://developer.apprenticeships.education.gov.uk/Documentation/display-advert-api-v2/description) | Restricted | Key required. Review permitted uses, then page active vacancies by reference and time. A vacancy is a recruiting signal, not a confirmed hire. |
| [X API](https://docs.x.com/x-api/posts/search/introduction) | Restricted | Approved business accounts and terms only. Keep post ID, publisher and time where permitted. Respect deletion, retention and access rules. Distinguish corporate statements from independent corroboration. |
| Licensed professional data via Monid | Restricted | [Collection disables these calls](../lib/ingest/collect.ts). Review each provider, endpoint, price and storage right separately. Exclude private profiles, private behavior and inferred preferences. |
| Customer-supplied CRM, order and field-service records | Restricted | Within an explicitly connected account, link order revisions, dispatch, completion, invoices and credits by native IDs and times. Compare amended and unchanged orders with a stated denominator. Only actual records can measure mismatch rates. |

## Priority for implementation

Start connector testing with the two FSA release formats, company-number history and regional operator files. They exercise revisions, schema drift, ambiguous keys, site matching and partition completeness. Add a public procurement feed to test whether the same contracts generalize. Then add approved hiring boards and first-party operational records where an unresolved question warrants them.

## How Eve chooses sources

The operator describes the decision or outcome. Eve should identify the evidence needed, inspect installed capabilities, select relevant sources and propose the searches, sites or datasets to use. Include what each source would establish, how to check a competing explanation and where the available data falls short. Cite an unavailable connector as a gap. Do not imply access just because a source appears in this catalogue.

Use as many independent sources as the question warrants within the available grants and budget. Treat copies of one release as a single evidence family. Expose the proposed scope and limits before collection. The operator can review the whole plan or edit a detail. Naming a source or selecting individual connectors is optional. The research goal alone never confers execution authority.

For every registered source expose the eligible scope, last complete observation, next due time, byte and request counts, skipped rows, costs and reason for any missing evidence. Compare with and without each source family before paying for another one.
