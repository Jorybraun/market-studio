# PIPEY: which employer deserves the next hour of research?

[PIPEY](https://hire-pipe.com/) places forward deployed engineers (FDEs) with employers. The goal is a first customer. **Start with an employer whose current UK job description shows engineers shipping production code with customers.** Show Jory what changed, why the role fits, what could rule it out and the next fact to check. Do not start with a list of people to message.

**Scope · 27 December 2026.** Research design, not a live campaign, legal clearance or evidence of conversions. At revision `bff2302`, [Signal watch](../README.md#signal-watch--local-research-only) accepts local event proposals. Its finding concerns evidence support. The [fictional sandbox](../README.md#try-the-fictional-outbound-sandbox) has no recipient or transport. Neither supplies sales labels. The [product brief](PRODUCT_BRIEF.md#release-boundary) stops at a reviewed packet and agent evaluation. Everything below about real contact is a **future, separately authorised** process.

## 1. Choose a market before choosing an account

Start inside Eve's existing interview: “Which customer deployments could we credibly recruit for today, and which would we turn down?” Save the offer, geography, exclusions and supportable claims. Never assume a candidate is available, a placement has happened or a fee applies.

| Decision | PIPEY · first configuration | Algo Soup · second configuration |
| --- | --- | --- |
| Who belongs? | Direct employers with UK or explicitly UK-remote customer-facing engineering work. Separate early-demand watch from live roles. Exclude agency intermediaries and competitors. | UK advisers currently offering buy-side acquisition search. Exclude sell-side-only work and old cases without current service evidence. |
| Why now? | A direct employer listing describes shipping production code with customers. Check duties, location and agency restrictions. Finance titles and demos alone fail. | A posting describes recurring manual transfer of acquisition targets between systems. Check for automation, outsourcing or a one-off migration. |
| Who can confirm it? | A hiring owner confirms the search. Someone authorised to engage recruiters explicitly permits PIPEY to work that role. Record terms separately. A vacancy, reply or request for information is not a mandate. | A process owner walks through a recent repeated transfer. Separately establish measurable cost, urgency, funding path and agreed next step. |
| What counts commercially? | Distinguish written mandate, agreed engagement, authorised introduction, confirmed placement and settled fee. Report the first employer agreement and first paying customer separately. | First verified settled research payment; record direct-to-build revenue separately. |

This order follows the current operator brief. The repository's older advisory benchmark remains useful for testing reuse. Never pool the two markets' data, permissions or outcomes.

Freeze one row per **buying group × offer × cutoff** for evaluation. Keep legal entities distinct underneath it. Match registry namespace and exact company number; check [Companies House status][ch] separately. Never merge entities on a similar name or shared domain alone. Link the employer's site to its board and check which entity is hiring. Hold unresolved identities. Count every discovered account once per cohort with a disposition, including exclusions and unknowns. Two discovery routes measure observed coverage, not market size.

## 2. Turn a change into a testable signal

Use the Systems Lab order: **event → signal → read state → owner → channel**. A scheduled check can discover a change; an unchanged row, a high score or an elapsed timer cannot trigger contact. A stop event interrupts any stage. Check restrictions before enrichment and again before handoff.

1. **Observe.** With an approved source, purpose, retention rule and budget, compare complete snapshots of the same scope. Keep original URL, publisher, record key, exact passage and locator, content digest, event time if known, first observation, retrieval time and coverage receipt. Replaying a change must not add another event. Import the initial board as a baseline, not a burst of new roles. Preserve corrections as linked versions.
2. **Verify.** A reader identifies role, duties, customer context, production responsibility, location and restrictions. An independent verifier checks the passage, entity, date, negation and conflicts without outcomes. Freeze the fact IDs, decision times, rule version and contrary evidence. Only use information observed, extracted and verified by cutoff. See [Studio’s fact protocol](../docs/ARCHITECTURE.md#fact-and-claim-protocol).
3. **Decide.** Show **research next** for supported fit plus a specific open question; **watch** for plausible future demand only; **repair** for missing coverage, stale evidence or conflicts; **stop** for restrictions or explicit exclusions. Record the scope and reopening condition. Never average a stop into a score.

| Primary evidence | Implementation consequence |
| --- | --- |
| [Greenhouse][gh] distinguishes post `id` from `internal_job_id`; prospect posts can lack the latter. | Track post edits separately from jobs. Two locations for one job do not prove two hires. Do not treat `updated_at` as an opening date. |
| [Ashby][ash] defines `publishedAt` as **last** published and `isListed=false` as direct-link only. [Lever][lever] documents paginated reads and multiple locations. | Use listed public roles only. Compare all pages and explicit location constraints. A republish is not a new search; “remote” alone is not UK eligibility. |
| The [Home Office register][sponsor] records licence categories and ratings. | A new sponsor is a discovery clue, not evidence of a vacancy, sponsorship for that role or willingness to pay a recruiter. |

**PIPEY rule · live specialist role** (plates 02–05). Require a matching current direct listing, UK scope and hands-on customer production work together. Use the employer’s public applicant tracking system (ATS) as the primary source for advertised roles. A stale index cannot overrule the board. A missing page is unknown; disappearance from a complete board withdraws the live claim but does not prove a hire. Close only that role when confirmed closed. Keep T1 (early teams) and T3 (established teams) separate; review T4 adjacent roles by duties. T2 without a vacancy belongs in a prediction study, not a failed live-role queue. T5 (LinkedIn-first) is a channel attribute, not extra accounts.

**Worked packet · fictional employer, not a finding**

> **Repair before review — Cedar Systems, London.** Yesterday’s complete board had role 17. Today it adds role 23: “Deploy integrations into customers’ production systems and maintain the Python services you ship.” The index still calls 17 the team lead opening, but it is absent from today’s board.
>
> **Decision:** withdraw the claim about 17. Preserve both snapshots and reconcile the index. Role 23 supports customer production work, not an extra headcount claim or permission to recruit. The team page names a manager; the only other source is a copy of that page. Owner unverified. No draft.
>
> **What changes the decision?** An independent, current hiring announcement linking the manager to 23 clears the owner question. A company-wide “no agencies” notice instead stops this approach across channels, even with a verified manager.

**Where the next slot goes.** Within a frozen review budget, first resolve fresh direct matches with one checkable gap, then adjacent roles with evidence of customer work. Break ties by newest verified substantive change, then stable account ID. Put watch-only accounts in a separate queue. This is a proposed ordering to test, not a conversion score.

**Second configuration · Algo Soup · manual_origination_v1** (handoff pp. 15–16, 25). Among verified buy-side firms, count distinct employer-board postings with supported recurring manual target transfer observed in the 90 days ending at cutoff. Key by provider, board and post; collapse mirrors and identify reposts. A positive count with gaps is a lower bound. Zero requires complete scheduled coverage and no unresolved conflict. Otherwise unknown. Compare ≥1 versus 0 only with equivalent coverage. Generic Excel skills do not qualify. A documented automated import for the same task forces reconciliation.

## 3. Choose one owner, then one permitted route

Map **task → team → accountable person → purchasing authority**. Record the source and date for each link. A title or contact vendor match alone is insufficient.

- **PIPEY:** match the role's reporting line to a current team page and an independent first-person hiring announcement or permitted professional source. Require two current sources linking person and remit. Prefer the FDE/field engineering manager or recruiter explicitly covering that search. Founder/CTO only with early-team ownership evidence and no specialist lead. Conflicting titles mean hold, not CEO fallback.
- **Algo Soup:** start with the buy-side origination or execution lead responsible for the shortlist. An analyst may explain the work; verify who funds change separately. A job poster need not own either decision.
- **Route:** prefer a verified, named work address for that owner. No guessed, catch-all, generic or shared inbox. Without it, consider a manually verified exact LinkedIn profile only after a separate permission and platform review; X only for the relevant original poster under the same checks. No simultaneous touches. A closed DM, bounce or objection never authorises a pivot.

### UK permission checks before any real proposal

These are conservative product controls for UK electronic marketing, not global rules. Recheck current law, regulator guidance and platform terms before enabling a route; the [ICO flags its B2B guidance as under review][ico]. Hold other jurisdictions and uncertain cases for qualified review.

| Check | Required decision record |
| --- | --- |
| Subscriber and channel | [PECR 22][p22] concerns unsolicited electronic marketing to individual subscribers, including sole traders and some partnerships. Require documented consent or a verified applicable exception. Do not assume a cold prospect meets the commercial soft opt-in (sale/negotiation, own similar offerings, refusal at collection and each message). The regulation 22 consent rule does not apply to corporate subscribers; the other checks still do. A personal social account is not automatically corporate; [stored DMs count as electronic mail][ico]. |
| Personal data | Named business contacts can be personal data. Before collection, document purpose, lawful basis, permitted source, minimal fields and deletion date ([UK GDPR 5][a5], [6][a6]). If relying on ordinary legitimate interests, record [purpose, necessity and balancing][lia], including reasonable expectations. A public profile is not consent. |
| Transparency and exit | For indirectly obtained data, plan [Article 14][a14] information within a reasonable period, at latest one month and no later than earlier first contact or disclosure, unless a documented exception applies. Identify the sender, provide a valid stop address ([PECR 23][p23]) and clearly present the right to object separately by first contact. [Article 21][a21] objections stop relevant marketing processing, including related profiling. |

Keep only necessary, access-controlled suppression identifiers, scope, reason and date under a reviewed retention policy. Screen reimports and pending work against them. Keep client data and permissions separate. Never put raw inbox text or candidate details in shared traces.

**Candidate release is a different gate.** No CV in initial outreach. Require a confirmed brief, agreed terms, candidate willingness and explicit permission for this particular introduction as product policy. For applicable Great Britain placements, check the Conduct Regulations on [hirer information][r18], [willingness][r19] and [disclosure and exceptions][r28]. A buyer's approval cannot substitute for the candidate's.

## 4. Make approval expire when evidence changes

For PIPEY, record **pass / fail / unknown**, reason, citation, reviewer and timestamp for every specialist check (handoff p. 30). For consulting, substitute verified service and workflow evidence for the vacancy tests.

| Stage | Checks | If unresolved |
| --- | --- | --- |
| Before work | 1. No restriction, prior conflicting touch, hold or agency wall | Stop prohibited work; reconcile uncertain history. |
| Account | 2. UK scope · 3. relevant need · 4. direct employer evidence · 5. retrievable citations · 6. consistent current status | Return the precise missing fact or mismatch to research. |
| Person | 7. named owner with remit · 8. permitted route · 9. no generic mailbox | Hold. No replacement colleague to evade a block. |

**Nine passes permit review only.** Show Jory the evidence and counterevidence beside one proposed question, e.g. “Is your London deployment team open to outside recruiting support for this role?” Reject unsupported savings, candidate availability, “vetted” claims, fee promises and invented urgency. Bind a single-use approval to account, offer, person, destination, channel, exact copy, evidence and policy revisions, reviewer and expiry. Reject, edit or approve explicitly. Any edit, expiry, new reply, revoked grant or changed evidence voids it.

Immediately before manual handoff, recheck current evidence, suppression, permission, duplicate touches and approval revision. If unavailable, hold. **Only Jory sends manually**, outside the research product. Copying a draft is not a send. Record an actual send only against independent confirmation; uncertain execution requires reconciliation, never retry. Every follow-up needs fresh review.

### When the employer has never heard of PIPEY

[Dra’s “How To Get Clients From Outbound When No One Knows You Exist”](https://x.com/draprints/status/2136904163975995501) (opening and §§3–6, supplied text) promotes the agency’s outreach service and software. Its message volumes, one-in-three connection acceptance estimate and client counts are unverified seller claims, not PIPEY benchmarks.

**Keep the clarity test.** Can the reader tell why this role, who Jory is and what he wants? For the fictional London role, cite the production integration work, identify PIPEY as an FDE recruiter and ask whether outside help is welcome. If asked for proof before a first placement, be candid. Offer to show how the job requirements translate into screening questions, not an invented track record or a candidate profile.

**Reject “Don’t research anyone yet.”** Defer optional personalisation, never role, owner, permission or suppression checks. Do not sequence email and LinkedIn by default. Compare drafts on explicit employer interest and later mandates, not raw replies: a correction or opt-out is also a reply.

## 5. Classify what happened, not just sentiment

Keep delivery, human intent, restriction and commercial stage separate. Link each event to the attempt and thread, with observed time, evidence reference, reviewer, scope and next action. Deduplicate receipts; append corrections. A stop overrides every other label, including interest. Ambiguous replies pause the thread for human review.

| Observation | Action and learning |
| --- | --- |
| Permanent bad address, e.g. failed 5.1.1 | Suppress address immediately; audit verification. Not evidence against the offer. |
| Delayed mail, policy rejection, closed DM or uncertain receipt | Hold route and inspect diagnostics. Do not infer invalid address or resend. |
| Auto-reply / out of office | Exclude from human replies. A return date is not permission. |
| “Not my team” / referral | Invalidate owner link. Verify any referral from scratch; no inherited permission. |
| “No agencies” / approved suppliers only | Freeze affected account and scope across channels. No colleague workaround. |
| Objection, unsubscribe or complaint | Stop pending work immediately, suppress at stated scope and escalate complaints. If scope is unclear, hold broadly. |
| “Role filled” / “we automated that” | Close role or challenge workflow fact. Preserve prior evidence and date the correction. |
| Not interested / not now | End current approach; distinguish offer rejection from timing. Respect requested limits. No automatic reminder. |
| Interested / asks for details | Route to Jory for prompt triage. Distinguish an information request from explicit interest in recruiting support. Log booked, held, mandate, placement and payment separately with proof. |
| Silence | Unknown need. No “bump”. Reconsider only on new evidence and fresh gates. |

Use per-recipient [delivery action and status][dsn], [enhanced codes][codes] and [automatic response headers][auto] as evidence, not infallible classifiers. For example, “Interested, but please remove us” triggers suppression, not a meeting task.

## 6. Improve one decision at a time

**First, offline.** Each week sample accepted, rejected and unknown cases across publishers. Have two reviewers independently check exact citations, contradictions and dispositions without scores; adjudicate disagreement. Report supported claims / accepted claims audited, unresolved count, coverage, review minutes and cost. Fix the most consequential error at its source. Replay frozen cases, then test on unseen companies and publishers. Any restriction bypass blocks promotion.

**Later, only with separate permission.** Freeze the protocol before outcomes. Keep full eligible and assigned lists, reasons not actioned, source coverage, versions, cutoff, follow-up completeness and cost. Use independent outcome evidence, never a sandbox run.

| Question | Comparison and endpoint |
| --- | --- |
| Does expansion predict a role? | Among employers without a matching vacancy, compare prior-month UK expansion with controls matched on size, sector and prior posting activity. Equal board checks for 30 days; first new verified relevant role, not reposts. Outages unknown. This needs no outreach and does not measure mandate demand. |
| Does prioritisation help PIPEY? | Within week, sector and size, form balanced employer pools, keeping related firms together. Randomly assign baseline (static fit, stable tie-break) and proposed ordering to pools. Equal review slots and cost caps; hold offer, script and follow-up fixed. At 30 days compare the share of assigned employers granting at least one documented role-specific mandate. Also report yield per reviewed slot. Track later signed terms, placements and settled fees independently. See handoff pp. 25–27, 31 and [NIST blocking][nist]. |
| Second configuration: does manual text help? | Match exposed and unexposed advisers on size, region, prior posting activity and coverage. Same assessment protocol. Within 30 days require a process owner's concrete recent example; explicit denial is negative, silence unknown. Report assessment rate and confirmation among assessed. Check settled research payments separately at 90 days. Association only. |

**Why track missing outcomes?** Count no mandate as zero only after complete follow-up. Mark incomplete records unknown. Silence does not show that an employer rejects agencies. For a yes/no question about employer willingness, report confirmed yes, confirmed no and unknown. Divide confirmed yes by all eligible accounts for the lower bound; include unknowns in the numerator for the upper bound. If the decision flips across those bounds, improve coverage before changing the rule.

For an authorised pilot, show unique interested accounts / distinct contacted accounts and hard-bounced addresses / distinct attempted email addresses, with raw counts and a fixed cohort window. Plate 01's 2% bounce pause, zero interested across 20 comparable attempts and 30–60 day reconsideration are **review prompts**, not proof or permission. One bounce in 20 is 5%: pause to inspect the route, not the market. With clean delivery and correct owners but no interest, test one change to cohort **or** offer, not both.

Before comparing policies, set the minimum gain worth the incremental cost. Use paired weekly differences with uncertainty at the allocation level. Keep the old policy unless the lower confidence bound clears that gain, safety and coverage hold, and a later untouched period repeats the result. Too few independent weeks, no economics or unresolved bias means **keep observing**. Record nulls, rejected versions and the human decision.

### Design sources and precedence

- **Outbound Studio**, research protocol, 26 Dec 2026, supplied PDF: pp. 3–8 (markets and outcomes), 15–16 (signals), 25–27 (studies), 30–31 (PIPEY transfer and stops). Use the repository brief for release scope.
- **Systems Lab · GTM architecture**, 25 Dec 2026, supplied web archive: plates 00, 00Q–00Q6, 01–05 and 06P. The queue is proposed. The later protocol overrides automatic fallback interpretations. Historical counts and drafts are not current performance data.

[ch]: https://developer-specs.company-information.service.gov.uk/companies-house-public-data-api/resources/companyprofile
[gh]: https://developers.greenhouse.io/job-board.html
[ash]: https://developers.ashbyhq.com/docs/public-job-posting-api
[lever]: https://github.com/lever/postings-api
[sponsor]: https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers
[ico]: https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/business-to-business-marketing/
[p22]: https://www.legislation.gov.uk/uksi/2003/2426/regulation/22
[p23]: https://www.legislation.gov.uk/uksi/2003/2426/regulation/23
[a5]: https://www.legislation.gov.uk/eur/2016/679/article/5
[a6]: https://www.legislation.gov.uk/eur/2016/679/article/6
[lia]: https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/lawful-basis/legitimate-interests/how-do-we-apply-legitimate-interests-in-practice/
[a14]: https://www.legislation.gov.uk/eur/2016/679/article/14
[a21]: https://www.legislation.gov.uk/eur/2016/679/article/21
[r18]: https://www.legislation.gov.uk/uksi/2003/3319/regulation/18
[r19]: https://www.legislation.gov.uk/uksi/2003/3319/regulation/19
[r28]: https://www.legislation.gov.uk/uksi/2003/3319/regulation/28
[dsn]: https://www.rfc-editor.org/rfc/rfc3464.html
[codes]: https://www.rfc-editor.org/rfc/rfc3463.html
[auto]: https://www.rfc-editor.org/rfc/rfc3834.html
[nist]: https://www.itl.nist.gov/div898/handbook/pri/section3/pri332.htm
