"use client";

import { useState, type ReactNode } from "react";
import { download } from "../../client";
import {
  ArrowRight,
  BookOpen,
  Building2,
  ClipboardCheck,
  Compass,
  Database,
  Layers,
  RotateCcw,
  ScanText,
} from "lucide-react";
import type { Research } from "../../research/packet";
import {
  DocumentDialog,
  Facts,
  Hypothesis,
  Original,
  type Selection,
} from "./Evidence";
import { Review } from "./Review";
import { useJournal } from "./journal";
import styles from "./research.module.css";

const stages = [
  { title: "Define market", icon: Compass },
  { title: "Discover companies", icon: Building2 },
  { title: "Enrich cohort", icon: Database },
  { title: "Read evidence", icon: BookOpen },
  { title: "Verify facts", icon: ScanText },
  { title: "Review packet", icon: ClipboardCheck },
];

function Stage({ index, children }: { index: number; children: ReactNode }) {
  const next = stages[index + 1];
  return (
    <section aria-labelledby={"stage-" + index} className={styles.panel}>
      <h2 id={"stage-" + index} tabIndex={-1}>
        {stages[index].title}
      </h2>
      {children}
      {next && (
        <a className={styles.next} href={"#stage-" + (index + 1)}>
          {next.title}
          <ArrowRight size={15} />
        </a>
      )}
    </section>
  );
}

type Source = {
  source: string;
  scope: string;
  status: string;
  coverage: string;
  requests: number | null;
  usd: number | null;
  gap: string | null;
  count: number | null;
  state?: string;
};
function Sources({ rows }: { rows: Source[] }) {
  return (
    <div>
      {rows.map(
        ({
          source,
          scope,
          status,
          coverage,
          requests,
          usd,
          gap,
          count,
          state,
        }) => (
          <div key={source} data-source={source} className={styles.source}>
            <div>
              <b>{source}</b>
              <small>{scope}</small>
            </div>
            <div>
              <b data-status={status}>
                {status}
                {coverage !== status && " · " + coverage}
              </b>
              <small>
                {count === null
                  ? (state ?? "Unknown")
                  : count + " returned" + (state ? " · " + state : "")}
              </small>
              {gap && <span>{gap}</span>}
            </div>
            <div>
              {requests ?? "Unknown"} {requests === 1 ? "request" : "requests"}
              <small>
                Cost · {usd === null ? "Unknown" : "$" + usd.toFixed(2)}
              </small>
            </div>
          </div>
        ),
      )}
    </div>
  );
}

function Definition({ market }: { market: Research["discovery"]["market"] }) {
  return (
    <>
      <small>
        {market.name} · Market v{market.revision}
      </small>
      <h3>{market.researchQuestion}</h3>
      <p>{market.thesis}</p>
      <div className={styles.pair}>
        <div>
          <b>Include</b>
          <p>Active GB firms providing buy-side acquisition search.</p>
        </div>
        <div>
          <b>Exclude</b>
          <p>Sell-side-only advisers.</p>
        </div>
      </div>
      <div className={styles.note}>
        <b>Eve · Planner v1 · Proposal</b>
        <p>
          Search UK advisers, match register numbers and check service pages for
          buyer and seller mandates.
        </p>
      </div>
    </>
  );
}

export default function ResearchCanvas({ research }: { research: Research }) {
  const [overview, setOverview] = useState(true);
  const [selection, open] = useState<Selection | null>(null);
  const { discovery, packets, revision, cutoff } = research;
  const [id, select] = useState(packets[0].member.id);
  const packet = packets.find((p) => p.member.id === id)!;
  const { accounts, market, checks, unresolved, originals } = discovery;
  const { annualTamGBP: tam } = market;
  const journal = useJournal(packet, revision + ":" + research.fingerprint);
  const { replay, events } = journal;
  const member = packet.member;
  if (overview)
    return (
      <main className={styles.canvas}>
        <header className={styles.bar}>
          <strong>Market Studio / Fictional example</strong>
          <label className={styles.actions}>
            Company
            <select value={id} onChange={(e) => select(e.target.value)}>
              {packets.map(({ member: m }) => (
                <option key={m.id} value={m.id}>
                  {m.legalName}
                </option>
              ))}
            </select>
          </label>
        </header>
        <div className={styles.overview}>
          <h1>{member.legalName}</h1>
          <section className={styles.panel}>
            <Hypothesis packet={packet} open={open} />
            <p>
              <b>Still unknown</b> · Work volume and impact. Coverage gaps:{" "}
              {packet.coverage
                .filter((c) => c.gap)
                .map((c) => c.source)
                .join(", ")}
              .
            </p>
            {journal.error && <p role="alert">{journal.error}</p>}
            <div className={styles.actions}>
              <button
                className={styles.primary}
                onClick={() => setOverview(false)}
              >
                Review evidence <ArrowRight size={15} />
              </button>
              <button
                disabled={!journal.ready || !!journal.error}
                onClick={() =>
                  download("company-packet.json", {
                    fictional: true,
                    revision,
                    cutoff,
                    market,
                    packet,
                    events,
                    reviewed: journal.reviewed,
                  })
                }
              >
                Export packet
              </button>
              {!journal.error && journal.ready && (
                <span>{journal.reviewed ? "Reviewed" : "Awaiting review"}</span>
              )}
            </div>
          </section>
        </div>
        {selection && (
          <DocumentDialog selection={selection} dismiss={() => open(null)} />
        )}
      </main>
    );
  function discoveryDocument(id: number) {
    const saved = originals.find((o) => o.document.id === id)!;
    return (
      <Original key={id} open={open} saved={saved}>
        {saved.document.source}
      </Original>
    );
  }
  return (
    <main className={styles.canvas}>
      <div className={styles.bar}>
        <div className={styles.actions}>
          <span className="brand">
            <Layers size={17} />
          </span>
          <strong>Market Studio</strong> / Research
          <a href="/research/saved?boards">Employer boards</a>
          <button
            disabled={!!replay || journal.saving}
            onClick={() => {
              setOverview(true);
              window.scrollTo(0, 0);
            }}
          >
            Company overview
          </button>
        </div>
        <div className={styles.actions}>
          <small>Fictional snapshot · {revision}</small>
          <button
            disabled={
              !replay && (!journal.ready || journal.saving || !!journal.error)
            }
            onClick={journal.toggleReplay}
          >
            <RotateCcw size={15} />
            {replay ? "Exit replay" : "Replay packet"}
          </button>
        </div>
      </div>
      <div className={styles.layout}>
        <div className={styles.rail}>
          <nav aria-label="Research stages">
            {stages.map(({ title, icon: Icon }, i) => (
              <a key={title} href={"#stage-" + i}>
                <Icon size={16} />
                {title}
              </a>
            ))}
          </nav>
          <div className={styles.context}>
            <small>
              Evidence cutoff
              <br />
              {cutoff.slice(0, 16).replace("T", " ")} UTC
            </small>
            <b>{member.legalName}</b>
            <small>
              {member.id} · {journal.reviewed ? "Reviewed" : "Awaiting review"}
            </small>
            {replay && (
              <label>
                Read-only replay
                <select
                  value={events.length}
                  onChange={(e) => journal.setThrough(Number(e.target.value))}
                >
                  <option value={0}>Before review events</option>
                  {replay.map((entry, i) => (
                    <option key={entry.id} value={i + 1}>
                      Through #{i + 1} · {entry.action.kind}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        </div>
        <div>
          <h1>Company research</h1>
          <Stage index={0}>
            <Definition market={market} />
          </Stage>
          <Stage index={1}>
            <div className={styles.pair}>
              <div>
                <small>Observed accounts</small>
                <strong>{accounts.length} legal entities</strong>
              </div>
              <div>
                <small>Estimated annual TAM · GBP</small>
                {tam ? (
                  <p>
                    £{tam.low} – £{tam.high} · {tam.asOf} · {tam.assumptions} ·{" "}
                    {tam.sourceRefs.join(", ")}
                  </p>
                ) : (
                  <strong>Unknown · No estimate</strong>
                )}
              </div>
            </div>
            <p>
              {packets.length} eligible members frozen at{" "}
              {discovery.cutoffAt.slice(0, 16).replace("T", " ")} UTC.
            </p>
            {accounts.map((account) => (
              <div key={account.id} className={styles.item}>
                <div className={styles.row}>
                  <div>
                    <strong>{account.legalName}</strong>
                    <small>
                      {account.id} · {account.status} · {account.decision}
                    </small>
                  </div>
                  {account.decision === "eligible" ? (
                    <button
                      type="button"
                      aria-label={"Select " + account.legalName}
                      aria-pressed={member.id === account.id}
                      disabled={!!replay || journal.saving}
                      onClick={() => select(account.id)}
                    >
                      {member.id === account.id ? "Selected" : "Select"}
                    </button>
                  ) : (
                    "Sell-side only"
                  )}
                </div>
                <div className={styles.actions}>
                  {account.sources.map(discoveryDocument)}
                </div>
              </div>
            ))}
            {unresolved.map((row) => (
              <div key={row.document} className={styles.item}>
                <b>Identity review · {row.name}</b>
                <small>{row.reason} match · Unresolved, outside cohort</small>
                {discoveryDocument(row.document)}
              </div>
            ))}
            <h3>Discovery coverage</h3>
            <Sources
              rows={checks.map(({ source, scope, coverage, receipt }) => ({
                source,
                scope,
                coverage,
                status: receipt?.status ?? "unknown",
                requests: receipt?.requests ?? null,
                usd: receipt?.usd ?? null,
                count: receipt?.returned ?? null,
                gap: receipt?.reason ?? null,
              }))}
            />
          </Stage>
          <Stage index={2}>
            <h3>{member.legalName}</h3>
            <p>
              Source coverage for {member.id} ·{" "}
              {packet.coverage.filter((c) => c.gap).length} gaps
            </p>
            <Sources rows={packet.coverage} />
          </Stage>
          <Stage index={3}>
            {packet.originals.map((saved) => (
              <div key={saved.document.id} className={styles.item}>
                <Original saved={saved} open={open}>
                  {saved.document.title}
                </Original>
                <small>
                  Event time · {saved.event ?? "Unknown"} · Observation time ·{" "}
                  {saved.document.observed} · Connector v{saved.connector}
                </small>
              </div>
            ))}
            <Hypothesis packet={packet} open={open} />
          </Stage>
          <Stage index={4}>
            <small>
              {member.legalName} · {member.id}
            </small>
            <Facts packet={packet} open={open} />
          </Stage>
          <Stage index={5}>
            <Review key={id} packet={packet} journal={journal} />
          </Stage>
        </div>
      </div>
      {selection && (
        <DocumentDialog selection={selection} dismiss={() => open(null)} />
      )}
    </main>
  );
}
