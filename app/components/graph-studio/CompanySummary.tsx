import { z } from "zod";
import { leadGap, leadOnlyURL } from "../../../lib/research/lead-source";
import type { GraphDefinition } from "../../../lib/workflow/contract";
import { isFixtureSource, words, type RunSnapshot } from "./model";

const field = z.object({
  value: z.string().nullable(),
  evidence: z.array(
    z.object({
      url: z.string().nullable(),
      quote: z.string(),
      observedAt: z.string(),
    }),
  ),
});
const record = z.record(z.string(), field);

// Read terminal, typed results only. A scout's proposed facts and the
// verifier's intermediate output must never appear as final observations.
export function companySummary(run: RunSnapshot, graph: GraphDefinition) {
  if (run.state !== "complete" || graph.id !== run.graph) return [];
  return Object.entries(graph.outputs).flatMap(([key, port]) => {
    if (port.type !== "data:tam-observation@2") return [];
    const observation = run.observations?.find((r) => r.key === key);
    const fields = record.safeParse(observation?.value).data;
    const raw = fields?.scopeUrl?.value;
    const page = raw && URL.canParse(raw) ? new URL(raw) : null;
    const lead = leadOnlyURL(raw);
    const valid =
      !lead &&
      page?.protocol === "https:" &&
      !page.username &&
      !page.password &&
      !page.search &&
      !page.hash;
    const cited = (name: string) => {
      const f = fields?.[name];
      if (
        !valid ||
        !f?.value?.trim() ||
        !f.evidence.length ||
        f.evidence.some(
          (e) =>
            e.url !== raw ||
            !e.quote.trim() ||
            !Number.isFinite(Date.parse(e.observedAt)),
        )
      )
        return;
      return { value: f.value, source: f.evidence[0] };
    };
    const company = cited("company"),
      process = cited("process"),
      clue = cited("clue");
    const match =
      observation?.verified === true &&
      fields?.outcome?.value === "matched" &&
      page &&
      company &&
      process &&
      clue
        ? {
            company,
            process,
            clue,
            team: cited("team"),
            counter: cited("counter"),
            page,
          }
        : null;
    return [
      {
        key,
        question: fields?.scopeQuestion?.value,
        match,
        reason: lead
          ? leadGap
          : fields?.outcome?.value === "matched"
            ? "Unverified. The run does not establish an independent review of this passage."
            : fields?.outcome?.value === "scopeMismatch"
              ? "Check company and site attribution."
              : "No verified passage. Review source coverage.",
      },
    ];
  });
}

export function CompanySummary({
  run,
  graph,
}: {
  run: RunSnapshot;
  graph: GraphDefinition;
}) {
  const rows = companySummary(run, graph);
  if (!rows.length) return null;
  const matches = rows.flatMap((r) => (r.match ? [r.match] : []));
  const companies = new Set(matches.map((m) => m.company.value));
  const fixture =
    run.dataMode === "test" ||
    matches.some((m) => isFixtureSource(undefined, m.page.hostname));
  return (
    <section className="gs-company-summary" aria-label="Company summary">
      <small>
        {fixture
          ? "Fictional test data"
          : run.dataMode === "live"
            ? "Source review"
            : "Data mode unknown"}
      </small>
      <h3>
        {companies.size === 1 ? matches[0].company.value : "Company research"}
      </h3>
      <p>
        {matches.length} with evidence · {rows.length - matches.length}{" "}
        unresolved
      </p>
      {rows.map(({ key, question, match, reason }) => (
        <article key={key}>
          <h4>
            {words(key)}
            {match?.team && <> · {match.team.value}</>}
          </h4>
          {question && <p>{question}</p>}
          {match ? (
            <>
              <strong>
                {companies.size > 1 && match.company.value + " · "}
                {match.process.value}
              </strong>
              <blockquote>{match.clue.value}</blockquote>
              {match.counter && <p>Counterevidence · {match.counter.value}</p>}
              {!match.team && <p>Responsible team unknown</p>}
              <details>
                <summary>Inspect source</summary>
                <a href={match.page.href} target="_blank" rel="noreferrer">
                  {match.page.hostname}
                  {match.page.pathname}
                </a>
                {[
                  match.company,
                  match.process,
                  match.team,
                  match.clue,
                  match.counter,
                ].map(
                  (item, i) =>
                    item && (
                      <p key={i}>
                        “{item.source.quote}”{" "}
                        <small>{item.source.observedAt.slice(0, 10)}</small>
                      </p>
                    ),
                )}
              </details>
            </>
          ) : (
            <p className="gs-note">{reason}</p>
          )}
        </article>
      ))}
      <small>
        Confirm the legal entity and operating site. A documented process alone
        does not establish a failure.
      </small>
    </section>
  );
}
