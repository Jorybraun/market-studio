import { createHash } from "node:crypto";
import type { DocumentRow } from "../../../../lib/ingest/plan";
import type { Store } from "../../../../lib/store";
import { sha256 } from "../../../../lib/research/passages";
import type { Passage } from "../../../../lib/research/facts";

type Page = Pick<DocumentRow, "id" | "mentions" | "hash"> & { text: string };

export function checkedPage(
  store: Store,
  run: number,
  page: DocumentRow,
): Page {
  // DocumentDetail.raw is only a preview; validate the full stored bytes.
  const row = store.one<{ text: string; textHash: string; body: Uint8Array }>(
    "select d.text, d.text_hash textHash, b.body from ingest_documents d join ingest_blobs b on b.hash=d.raw where d.run=? and d.id=? and d.raw=?",
    run,
    page.id,
    page.hash,
  );
  if (
    !row ||
    sha256(row.text) !== row.textHash ||
    createHash("sha256").update(row.body).digest("hex") !== page.hash
  )
    throw Error("Invalid saved evidence");
  return { ...page, text: row.text };
}

type Citation = Passage & {
  id: string;
  document: number;
  category: string;
  stance: "for" | "against" | "context";
};

const people =
  /\b(analysts?|directors?|team|staff|consultants?|specialists?)\b/i;
const actions =
  /\b(?:research|screen|shortlist|scor|sourc|identif|find|check|review|approach|build|assess|compar|rank|match|verif)(?:y|e|ies|es|s|ed|ing)?\b/gi;
const scale =
  /\b(?:\d+[\d,.]*|one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty)\b[^.!?\n]{0,60}\b(businesses|companies|targets?|days?|weeks?|months?)\b/i;
const systems =
  /\b(automat(?:e|ed|es|ion|ically)|software|platform|system|CRM|artificial intelligence|AI)\b/i;

export function workflowEvidence(pages: Page[]) {
  const quotes: Citation[] = [];
  // Select context for inspection, not a judgment about the operator's thesis.
  const context = new Map<
    string,
    { page: Page; excerpt: string; weight: number }
  >();
  function add(
    page: Page,
    excerpt: string,
    category: string,
    stance: Citation["stance"],
  ) {
    const index = page.text.indexOf(excerpt);
    if (!excerpt || index < 0) throw Error("Missing excerpt");
    const start = Array.from(page.text.slice(0, index)).length;
    const end = start + Array.from(excerpt).length;
    const id = sha256(
      JSON.stringify([page.id, page.hash, start, end, excerpt]),
    );
    const prior = quotes.find((q) => q.id === id);
    if (prior) {
      if (stance === "against") prior.stance = stance;
      else if (prior.stance === "context") prior.stance = stance;
      return;
    }
    quotes.push({
      id,
      document: page.id,
      category,
      excerpt,
      locator: { start, end },
      stance,
    });
  }
  for (const page of pages) {
    if (!page.mentions.length) continue;
    for (const part of page.text.split(/(?<=[.!?])\s+|\n+/)) {
      const excerpt = part.trim();
      if (excerpt.length < 20 || excerpt.length > 420) continue;
      const weight = excerpt.match(actions)?.length ?? 0;
      const category = systems.test(excerpt)
        ? "Tools and automation"
        : weight && people.test(excerpt)
          ? "People and review"
          : weight && scale.test(excerpt)
            ? "Process and scale"
            : null;
      if (category && (context.get(category)?.weight ?? -1) < weight)
        context.set(category, { page, excerpt, weight });
    }
  }
  for (const [category, { page, excerpt }] of context)
    add(page, excerpt, category, "context");
  for (const page of pages)
    for (const m of page.mentions) add(page, m.excerpt, m.clue, m.stance);
  return quotes;
}

export function nextCheck(quotes: Citation[]) {
  if (quotes.some((q) => q.stance === "against"))
    return "Check whether the contrary evidence concerns the same work, team and period as the other passages.";
  if (!quotes.some((q) => q.stance === "for"))
    return "Find a first-party description of the service before drawing a conclusion.";
  if (quotes.some((q) => /\b(ownership|owns?|owners?)\b/i.test(q.excerpt)))
    return "How does the team find and verify owners? Check what software handles and how much analyst time remains per target.";
  if (quotes.some((q) => q.category === "People and review"))
    return "Which steps require human review, and which are already automated? Check time per case, not just turnaround.";
  return "Check whether the cited service is delivered by this team and which steps, if any, are manual.";
}
