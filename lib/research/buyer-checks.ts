import type { BoardPacket } from "../ingest/board-store";
import type { IngestVersion } from "../ingest/plan";
import type { Screening } from "./duties";

// Dated context from product/PIPEY_LONDON_EMPLOYER_CHECKS.md and the
// separately observed partner excerpts. Never part of the saved board score.
// Bind to a posting, never a company name or an entire ATS domain.
const research = [
  {
    posting:
      "https://jobs.ashbyhq.com/kaluza/6e2b8339-caf4-4f42-9aeb-d379e64becf6",
    refusal: false,
    summary:
      "Chapter 2 supports engineering recruitment. That does not establish who owns this vacancy, the employing entity or whether a new supplier can participate.",
    citations: [
      {
        url: "https://www.linkedin.com/posts/fayephillips122_3-months-in-to-kaluza-and-what-a-wild-ride-activity-7539239250333114368-Ixqs",
        label: "Talent post · 17 Dec 2026",
        context: "“our partners at Chapter 2”",
        observed: "2026-12-27T04:48:22Z",
      },
      {
        url: "https://linkedin.com/in/davejones123",
        label: "Profile · indexed 12 Dec 2026",
        context:
          "“Lead Talent Partner - Engineering (via Chapter 2) - Kaluza (Current)”",
        observed: "2026-12-27T04:48:22Z",
      },
      {
        url: "https://www.drutherssearch.com/insights/our-partnerships/",
        label: "Druthers · 27 Oct 2023",
        context:
          "Past leadership searches are not permission for this vacancy.",
      },
      {
        url: "https://www.linkedin.com/posts/edbranch_hello-linkedin-im-hiring-for-a-senior-activity-7505911397936132097-8XK5",
        label: "Pre-sales hire · 16 Sep 2026",
        context: "“No agencies please” concerned another vacancy.",
      },
    ],
  },
  {
    posting:
      "https://jobs.ashbyhq.com/hebbia-ai/fd9658e3-1904-4815-9615-2f369b4c3e14",
    refusal: true,
    summary:
      "The agency refusal predates the UK listing. No exception established.",
    citations: [
      {
        url: "https://www.linkedin.com/posts/aabhassharma_working-at-hebbia-has-been-equal-parts-holding-activity-7444509301928374273-1ixh",
        label: "Hiring post · 30 Mar 2026",
        context: "“we're not working with agencies/head hunters”",
      },
      {
        url: "https://www.hebbia.com/blog/why-i-joined-hebbia-as-principal-ai-strategist",
        label: "Company article · 7 Jul 2026",
        context:
          "CTO leadership is not evidence of responsibility for this hire.",
      },
    ],
  },
];

export function researchFor(url: string, observed: string) {
  if (!(Date.parse(observed) >= Date.parse("2026-12-27"))) return;
  return research.find((item) => item.posting === url.split(/[?#]/)[0]);
}

export type SavedEmployer = {
  mode: "saved";
  origin: "live" | "fixture";
  version: number;
  revision: number;
  url: string;
  observed: string;
  decision: "investigate" | "hold" | "exclude";
  reason: string;
  kind: string;
};

export function savedHypothesis(row: SavedEmployer, version?: IngestVersion) {
  if (
    row.mode !== "saved" ||
    version?.id !== row.version ||
    version.revision !== row.revision ||
    version.config.revision !== row.revision
  )
    return;
  return version.config.brief.thesis;
}

export function boardDecision(
  recommendation: string | undefined,
  review: BoardPacket["lastReviews"][number] | undefined,
  hash: string | null,
) {
  if (recommendation === "reject" || review?.decision === "reject")
    return "reject";
  if (review && (review.decision === "hold" || review.hash !== hash))
    return "hold";
  return recommendation;
}

export function boardChecks(
  data: BoardPacket,
  check: Screening["roles"][number],
) {
  const { receipt, packet, hold } = data;
  const review = data.lastReviews.find((r) => r.role === check.id);
  const prior = review && review.poll !== receipt.id ? review : undefined;
  const changed = !!prior && !!receipt.hash && prior.hash !== receipt.hash;
  const agency = packet?.screen.agency ?? [];
  const restriction = agency.some((p) => p.role === check.id)
    ? "Stop on every channel. Check this vacancy’s agency restrictions and authorised route."
    : agency.length
      ? "Agency wording on another listing. Check whether it applies here."
      : null;
  const next = () => {
    if (hold)
      return "Use a current, complete board before relying on this role.";
    if (review?.decision === "reject" || check.decision === "reject")
      return "Rejected for research. Stop on every channel.";
    if (review?.decision === "hold")
      return "Resolve the human hold before proceeding.";
    if (restriction) return restriction;
    if (check.future) return "Verify the posting date.";
    if (check.conflict || check.checks.some((c) => c.conflict))
      return "Resolve conflicting scope or attendance requirements.";
    if (!check.uk) return "Confirm UK eligibility.";
    if (check.count < 3) return "Verify the missing duties.";
    if (changed)
      return "Review the changed evidence. The earlier decision does not apply to this receipt.";
    return "Confirm who owns this hire and who can authorise a new agency for it.";
  };
  return { prior, changed, next: next() };
}
