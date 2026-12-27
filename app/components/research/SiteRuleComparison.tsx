import Link from "next/link";
import { type ReactNode, useState } from "react";
import { z } from "zod";
import { compareSiteRules, distinctClues } from "../../../lib/ingest/ops";
import { type DocumentRow, type Firm, webUrl } from "../../../lib/ingest/plan";

type Props = {
  firms: Firm[];
  pages: ReadonlyMap<string, DocumentRow[]>;
  clues: string[];
  runId: number;
  epoch: number;
  reviewed?: ReadonlySet<string> | null;
  onInspect: (doc: DocumentRow) => void;
  renderCitation: (doc: DocumentRow) => ReactNode;
};

const outcomes = ["Joined", "Left", "Retained", "Outside"] as const;
const viewSchema = z.strictObject({
  baseline: z.int().nonnegative(),
  variant: z.int().nonnegative(),
  filter: z.enum(["All", "Changes", ...outcomes]),
});
type View = z.infer<typeof viewSchema>;

function readView(key: string, limit: number): View {
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const view = viewSchema.parse(JSON.parse(raw));
      if (view.baseline <= limit && view.variant <= limit) return view;
    }
  } catch {
    // Storage may be disabled or contain a view from an older version.
  }
  return {
    baseline: limit > 1 ? 1 : 0,
    variant: Math.min(2, limit),
    filter: "All",
  };
}

function decision(included: boolean, minimum: number) {
  if (!minimum) return "in (all saved sites)";
  return included ? `in (minimum ${minimum})` : `out (needed ${minimum})`;
}

function Passages({ doc }: { doc: DocumentRow }) {
  if (!doc.mentions.length) return "No matching passage";
  return (["for", "against"] as const).map((stance) => {
    const passages = new Map<string, string[]>();
    for (const mention of doc.mentions) {
      if (mention.stance !== stance) continue;
      const clues = passages.get(mention.excerpt) ?? [];
      clues.push(mention.clue);
      passages.set(mention.excerpt, clues);
    }
    return Array.from(passages, ([excerpt, clues]) => (
      <span key={stance + excerpt}>
        <small>
          {stance === "for" ? "Possible support" : "Contrary evidence"} · “
          {distinctClues(clues).join("” · “")}”
        </small>
        “{excerpt}”
      </span>
    ));
  });
}

// Membership uses the saved findings. Only show a comparison when each
// finding can be inspected on its own page, even for repeated URLs.
function traceable(firm: Firm, docs: DocumentRow[]) {
  if (docs.length !== firm.documents || !docs.length) return false;
  const byId = new Map(
    docs.map((doc) => [doc.id, { url: doc.url, remaining: [...doc.mentions] }]),
  );
  if (byId.size !== docs.length) return false;
  let mentions = 0;
  for (const doc of docs) {
    if (
      doc.kind !== "page" ||
      webUrl(doc.url)?.hostname.replace(/^www\./, "") !== firm.site
    )
      return false;
    mentions += doc.mentions.length;
  }
  if (mentions !== firm.support.length + firm.against.length) return false;
  for (const stance of ["for", "against"] as const) {
    for (const finding of stance === "for" ? firm.support : firm.against) {
      const doc = byId.get(finding.document);
      if (finding.stance !== stance || doc?.url !== finding.url) return false;
      const index = doc.remaining.findIndex(
        (mention) =>
          mention.clue === finding.clue &&
          mention.stance === stance &&
          mention.excerpt === finding.excerpt &&
          mention.count === finding.count,
      );
      if (index === -1) return false;
      doc.remaining.splice(index, 1);
    }
  }
  return true;
}

export function SiteRuleComparison(props: Props) {
  const storageKey = `studio:site-rules:v1:${props.runId}:${props.epoch}`;
  return <Comparison key={storageKey} storageKey={storageKey} {...props} />;
}

function Comparison({
  firms,
  pages,
  clues,
  runId,
  epoch,
  reviewed,
  onInspect,
  renderCitation,
  storageKey,
}: Props & { storageKey: string }) {
  const criteria = distinctClues(clues);
  const limit = criteria.length;
  const [view, setView] = useState(() => readView(storageKey, limit));
  const [storageFailed, setStorageFailed] = useState(false);
  const { baseline, variant, filter } = view;
  function update(change: Partial<View>) {
    const next = { ...view, ...change };
    setView(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setStorageFailed(false);
    } catch {
      setStorageFailed(true);
    }
  }

  const incomplete = firms.find(
    (firm) => !traceable(firm, pages.get(firm.site) ?? []),
  );
  if (incomplete) {
    return (
      <p role="alert">
        Could not match the saved passages for {incomplete.site} to their pages.
        Reload snapshot {epoch} of run #{runId} to retry the comparison.
      </p>
    );
  }
  const { counts, rows } = compareSiteRules(firms, clues, baseline, variant);
  const visible = rows.filter(({ result }) => {
    if (filter === "Changes") return result.before !== result.after;
    return filter === "All" || result.change === filter;
  });

  return (
    <>
      <section
        className="surface rule-comparison"
        aria-label="Compare site rules"
      >
        <h3>Minimum supporting clues</h3>
        <p>
          Run #{runId} · Snapshot {epoch} · {firms.length} saved sites. Each
          keyword set counts once per site. Company identity remains unverified.
        </p>
        <div className="line wrap">
          {(["baseline", "variant"] as const).map((rule) => (
            <label key={rule}>
              {rule === "baseline" ? "Baseline" : "Variant"}
              <select
                value={view[rule]}
                onChange={(e) => update({ [rule]: Number(e.target.value) })}
              >
                {Array.from({ length: limit + 1 }, (_, n) => (
                  <option key={n} value={n}>
                    {n ? "At least " + n : "All saved sites"}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label className="line">
            <input
              type="checkbox"
              checked={filter === "Changes"}
              onChange={(e) =>
                update({ filter: e.target.checked ? "Changes" : "All" })
              }
            />
            Changes only
          </label>
        </div>
        <p role="status">
          <b>
            {counts.Retained + counts.Left} → {counts.Retained + counts.Joined}{" "}
            sites
          </b>
          {" · "}Showing {visible.length} of {firms.length}
        </p>
        <div
          className="line wrap"
          role="group"
          aria-label="Filter by membership"
        >
          {outcomes.map((outcome) => (
            <button
              key={outcome}
              type="button"
              aria-pressed={filter === outcome}
              onClick={() =>
                update({ filter: filter === outcome ? "All" : outcome })
              }
            >
              {outcome === "Retained" ? "Stayed" : outcome} {counts[outcome]}
            </button>
          ))}
          {filter !== "All" && (
            <button type="button" onClick={() => update({ filter: "All" })}>
              Show all
            </button>
          )}
        </div>
        <small>
          Missing clues remain unknown. Contrary passages do not affect the
          count.{" "}
          {storageFailed
            ? "Browser storage unavailable. Changes are temporary."
            : "Rules and filters stay in this browser."}
        </small>
        {!visible.length && (
          <p>
            {filter === "Changes"
              ? "No sites changed lists."
              : "No sites in this group."}
          </p>
        )}
      </section>
      {visible.map(({ firm, result }) => {
        const docs = pages.get(firm.site) ?? [];
        const matched = criteria.filter(
          (clue) => !result.missing.includes(clue),
        );
        return (
          <article className="surface" key={firm.site} aria-label={firm.site}>
            <strong>{firm.site}</strong>
            <div className="line wrap">
              {reviewed && (
                <span className="pill">
                  {reviewed.has(firm.site) ? "Review saved" : "Not reviewed"}
                </span>
              )}
              <Link
                className="push"
                prefetch={false}
                href={{
                  pathname: "/research/saved",
                  query: { run: runId, site: firm.site },
                }}
              >
                Open research packet
              </Link>
            </div>
            <p className="rule-reason">
              <b>{result.change === "Retained" ? "Stayed" : result.change}</b>
              {" · "}
              {result.matches} of {limit} distinct supporting clues matched.
              <br />
              Baseline: {decision(result.before, baseline)} · Variant:{" "}
              {decision(result.after, variant)}
              {matched.length > 0 && (
                <>
                  <br />
                  Counted: {matched.join(" · ")}
                </>
              )}
              {result.missing.length > 0 && (
                <>
                  <br />
                  Not observed: {result.missing.join(" · ")}
                </>
              )}
            </p>
            <div className="passages">
              {!firm.against.length && (
                <small>No contrary passage matched.</small>
              )}
              {docs.map((doc) => (
                <div key={doc.id}>
                  <button type="button" onClick={() => onInspect(doc)}>
                    <Passages doc={doc} />
                    <small>
                      View saved page #{doc.id} · {doc.origin}
                      {doc.title && doc.title !== doc.url
                        ? " · " + doc.title
                        : ""}
                    </small>
                  </button>
                  {renderCitation(doc)}
                </div>
              ))}
            </div>
          </article>
        );
      })}
    </>
  );
}
