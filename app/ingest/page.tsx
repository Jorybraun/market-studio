"use client";

import { useEffect, useState } from "react";
import {
  ArrowLeft,
  Building2,
  Database,
  ExternalLink,
  FileSearch,
  Globe2,
  Layers,
  Pause,
  Play,
  Search,
  Square,
  StepForward,
} from "lucide-react";
import { api } from "../client";
import {
  connectors,
  initialPlan,
  type Company,
  type DocumentDetail,
  type DocumentRow,
  type Firm,
  type IngestEvent,
  type IngestRun,
  type IngestVersion,
  type Plan,
  type Source,
} from "../../lib/ingest/plan";

type Index = {
  versions: IngestVersion[];
  runs: IngestRun[];
  keys: Record<string, boolean>;
};
type Evidence = {
  documents: DocumentRow[];
  companies: Company[];
  firms: Firm[];
};
type Preview = {
  source: string;
  issue?: string;
  rows: { title: string; url: string }[];
};
const call = <T,>(op: string, data: object = {}) =>
  api<T>(op, data, "/api/ingest");
const active = (r?: IngestRun) =>
  !!r && ["running", "stepping"].includes(r.status);
const open = (r?: IngestRun) =>
  !!r && ["running", "stepping", "paused"].includes(r.status);
const lines = (value: string) =>
  value
    .split("\n")
    .map((v) => v.trim())
    .filter(Boolean);

export default function DataIngestion() {
  const [index, setIndex] = useState<Index>({
      versions: [],
      runs: [],
      keys: {},
    }),
    [config, setConfig] = useState<Plan>(initialPlan),
    [version, setVersion] = useState(0),
    [runId, setRunId] = useState(0),
    [allowed, setAllowed] = useState<string[]>([]),
    [selected, setSelected] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [events, setEvents] = useState<IngestEvent[]>([]),
    [preview, setPreview] = useState<Preview[]>(),
    [evidence, setEvidence] = useState<Evidence>(),
    [detail, setDetail] = useState<DocumentDetail>();
  const run = index.runs.find((r) => r.id === runId),
    saved = index.versions.find((v) => v.id === version),
    dirty = !saved || JSON.stringify(saved.config) !== JSON.stringify(config),
    source = config.sources.find((s) => s.id === selected);

  async function action(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    const next = await call<Index>("index");
    setIndex(next);
    return next;
  }
  function load(next?: IngestVersion, id = 0) {
    setConfig(next?.config ?? initialPlan());
    setVersion(next?.id ?? 0);
    setRunId(id);
    setAllowed([]);
    setEvents([]);
    setPreview(undefined);
    setEvidence(undefined);
    setDetail(undefined);
  }
  useEffect(() => {
    action(async () => {
      const next = await refresh(),
        run = next.runs.find(open) ?? next.runs[0],
        version = next.versions.find((v) => v.id === run?.version);
      load(version, run?.id);
    });
  }, []);
  useEffect(() => {
    if (!run) return;
    let stopped = false,
      after = 0,
      timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const chunk = await call<IngestEvent[]>("events", {
          run: run!.id,
          after,
        });
        if (stopped) return;
        if (chunk.length) {
          after = chunk.at(-1)!.id;
          setEvents((old) => (old.length ? [...old, ...chunk] : chunk));
        }
        const next = await refresh(),
          current = next.runs.find((r) => r.id === run!.id);
        if (!stopped && active(current)) timer = setTimeout(poll, 500);
      } catch {
        if (!stopped) timer = setTimeout(poll, 1500);
      }
    }
    poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [runId, run?.status]);

  function edit(next: Plan) {
    if (runId) setRunId(0);
    setConfig(next);
    setPreview(undefined);
    setError("");
  }
  function changeSource(next: Source) {
    edit({
      ...config,
      sources: config.sources.map((s) => (s.id === next.id ? next : s)),
    });
  }
  async function save() {
    if (!dirty) return version;
    const expected = saved?.name === config.name ? saved.revision : 0,
      id = await call<number>("save", { config, expected }),
      next = await refresh(),
      savedNext = next.versions.find((v) => v.id === id)!;
    setVersion(id);
    setConfig(savedNext.config);
    return id;
  }
  async function start(step: boolean) {
    if (open(run)) return control(step ? "step" : "resume");
    await action(async () => {
      const version = await save(),
        id = await call<number>("start", {
          version,
          allowed,
          step,
          nonce: crypto.randomUUID(),
        });
      setRunId(id);
      setEvents([]);
      await refresh();
    });
  }
  async function control(which: string) {
    await action(async () => {
      await call("control", {
        run: run!.id,
        epoch: run!.epoch,
        action: which,
      });
      await refresh();
    });
  }
  async function inspect() {
    await action(async () => {
      setEvidence(await call<Evidence>("evidence", { run: run!.id }));
      setDetail(undefined);
    });
  }
  const disabled = busy || active(run) || (!open(run) && !allowed.length);
  return (
    <main>
      <header className="line mast">
        <a className="brand" href="/" aria-label="Back to Market Studio">
          <Layers size={17} />
        </a>
        <strong>Market Studio</strong>
        <span className="slash">/</span>
        <span>Data ingestion</span>
        <select
          className="push"
          aria-label="Saved ingestion workflows"
          value={version}
          disabled={open(run)}
          onChange={(e) => {
            const next = index.versions.find((v) => v.id === +e.target.value);
            load(next, index.runs.find((r) => r.version === next?.id)?.id);
          }}
        >
          <option value={0}>New workflow</option>
          {index.versions.map((v) => (
            <option value={v.id} key={v.id}>
              {v.name} · v{v.revision}
            </option>
          ))}
        </select>
      </header>
      <div className="line wrap runbar">
        <strong>{config.name}</strong>
        <span className="pill">{dirty ? "Draft" : "v" + config.revision}</span>
        {run && (
          <span className="micro">
            Run {run.id} · {run.status}
          </span>
        )}
        <button
          className="push"
          disabled={busy || open(run) || !allowed.length}
          onClick={() =>
            action(async () =>
              setPreview(await call<Preview[]>("preview", { config, allowed })),
            )
          }
        >
          <Search size={14} /> Preview
        </button>
        <button disabled={disabled} onClick={() => start(true)}>
          <StepForward size={14} /> Step
        </button>
        {active(run) ? (
          <button onClick={() => control("pause")}>
            <Pause size={14} /> Pause
          </button>
        ) : (
          <button
            className="primary"
            disabled={disabled}
            onClick={() =>
              run?.status === "partial" || run?.status === "failed"
                ? control("retry")
                : start(false)
            }
          >
            <Play size={14} />
            {run?.status === "paused"
              ? "Resume"
              : run?.status === "partial" || run?.status === "failed"
                ? "Retry"
                : "Run"}
          </button>
        )}
        {open(run) && (
          <button onClick={() => control("stop")}>
            <Square size={14} /> Stop
          </button>
        )}
      </div>
      {error && (
        <div role="alert">
          {error}
          <button onClick={() => setError("")}>Dismiss</button>
        </div>
      )}
      <div className="ingestion">
        <section className="ingestion-stage">
          <div className="ingestion-flow">
            <article>
              <FileSearch size={18} />
              <b>Market problem</b>
              <small>{config.brief.clues.length} observable clues</small>
            </article>
            <span>→</span>
            <div className="source-list">
              {config.sources.map((s) => {
                const branch = run?.branches.find((b) => b.source === s.id);
                return (
                  <button
                    key={s.id}
                    aria-pressed={selected === s.id}
                    onClick={() => setSelected(s.id)}
                  >
                    {s.kind === "website" ? (
                      <Globe2 size={15} />
                    ) : s.kind === "registry" ? (
                      <Building2 size={15} />
                    ) : (
                      <Search size={15} />
                    )}
                    <span>
                      {connectors[s.kind].title}
                      <small>
                        {branch?.state.status ?? "draft"} · {s.id}
                      </small>
                    </span>
                  </button>
                );
              })}
            </div>
            <span>→</span>
            <article>
              <Database size={18} />
              <b>Evidence corpus</b>
              <small>{run?.documents ?? 0} saved documents</small>
            </article>
            <span>→</span>
            <article>
              <Building2 size={18} />
              <b>Company registry</b>
              <small>Identity plus evidence, no lead score</small>
            </article>
          </div>
          <div className="line output">
            <Database size={15} />
            <b>{run?.documents ?? 0} documents</b>
            <small>
              {run?.branches.filter((b) =>
                ["failed", "limited", "disconnected"].includes(b.state.status),
              ).length ?? 0}{" "}
              source gaps
            </small>
            <button
              className="push"
              disabled={!run || open(run)}
              onClick={inspect}
            >
              View evidence
            </button>
          </div>
          <section className="ingestion-trace">
            <b>Source coverage</b>
            <div className="coverage">
              {run?.branches.map((b) => (
                <div className="surface" key={b.source}>
                  <div className="line">
                    <b>{b.source}</b>
                    <span className="pill push">{b.state.status}</span>
                  </div>
                  <small>
                    {b.state.fetched} saved · {b.requests} requests
                  </small>
                  {b.state.issue && <p>{b.state.issue}</p>}
                </div>
              ))}
            </div>
            {events
              .slice()
              .reverse()
              .map((event) => (
                <div className="line event" key={event.id}>
                  <span>{event.label}</span>
                  <small className="push">
                    {event.source ?? "run"} · {event.at}
                  </small>
                </div>
              ))}
          </section>
        </section>
        <aside>
          <div className="line title">
            <strong>
              {source ? connectors[source.kind].title : "Research brief"}
            </strong>
            {source && (
              <button className="push" onClick={() => setSelected(null)}>
                <ArrowLeft size={14} /> Brief
              </button>
            )}
            {!source && (
              <button
                className="push"
                disabled={!dirty || open(run)}
                onClick={() => action(async () => void (await save()))}
              >
                Save
              </button>
            )}
          </div>
          <div className="scroll">
            <fieldset disabled={open(run)} className="form">
              {source ? (
                <SourceEditor
                  source={source}
                  allowed={allowed.includes(source.id)}
                  permit={(yes) =>
                    setAllowed((old) =>
                      yes
                        ? [...new Set([...old, source.id])]
                        : old.filter((id) => id !== source.id),
                    )
                  }
                  change={changeSource}
                />
              ) : (
                <>
                  <label>
                    Workflow name
                    <input
                      value={config.name}
                      onChange={(e) =>
                        edit({ ...config, name: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Market problem to investigate
                    <textarea
                      value={config.brief.question}
                      onChange={(e) =>
                        edit({
                          ...config,
                          brief: {
                            ...config.brief,
                            question: e.target.value,
                          },
                        })
                      }
                    />
                  </label>
                  <label>
                    Observable clues, one per line
                    <textarea
                      value={config.brief.clues.join("\n")}
                      onChange={(e) =>
                        edit({
                          ...config,
                          brief: {
                            ...config.brief,
                            clues: lines(e.target.value),
                          },
                        })
                      }
                    />
                  </label>
                  <label>
                    Evidence against the problem, one per line
                    <textarea
                      value={config.brief.against.join("\n")}
                      onChange={(e) =>
                        edit({
                          ...config,
                          brief: {
                            ...config.brief,
                            against: lines(e.target.value),
                          },
                        })
                      }
                    />
                  </label>
                  <small>
                    These phrases find passages to inspect. They do not qualify
                    a company or predict a sale.
                  </small>
                </>
              )}
            </fieldset>
            {preview && (
              <section className="surface preview">
                <b>Preview · nothing saved</b>
                {preview.map((p) => (
                  <div key={p.source}>
                    <p>
                      <b>{p.source}</b> {p.issue}
                    </p>
                    {p.rows.map((r) => (
                      <a href={r.url} target="_blank" key={r.url}>
                        {r.title}
                      </a>
                    ))}
                  </div>
                ))}
                <button onClick={() => setPreview(undefined)}>Close</button>
              </section>
            )}
          </div>
        </aside>
      </div>
      {evidence && (
        <Evidence
          data={evidence}
          detail={detail}
          close={() => {
            setEvidence(undefined);
            setDetail(undefined);
          }}
          open={(id) =>
            action(async () =>
              setDetail(await call<DocumentDetail>("document", { id })),
            )
          }
          back={() => setDetail(undefined)}
        />
      )}
    </main>
  );
}

function SourceEditor({
  source,
  allowed,
  permit,
  change,
}: {
  source: Source;
  allowed: boolean;
  permit: (yes: boolean) => void;
  change: (source: Source) => void;
}) {
  const patch = (next: object) => change({ ...source, ...next } as Source);
  return (
    <>
      <small>{connectors[source.kind].access}</small>
      <label className="grant">
        <input
          type="checkbox"
          checked={allowed}
          onChange={(e) => permit(e.target.checked)}
        />
        Allow this source for the next run
      </label>
      {source.kind === "search" && (
        <>
          <label>
            Search queries, one per line
            <textarea
              value={source.queries.join("\n")}
              onChange={(e) => patch({ queries: lines(e.target.value) })}
            />
          </label>
          <label>
            Results per query
            <input
              type="number"
              min={1}
              max={10}
              value={source.results}
              onChange={(e) => patch({ results: +e.target.value })}
            />
          </label>
          <label>
            Result pages to read
            <input
              type="number"
              min={0}
              max={40}
              value={source.read}
              onChange={(e) => patch({ read: +e.target.value })}
            />
          </label>
          <small>
            context.dev free access is real but rate-limited. A failed search
            remains a visible source gap.
          </small>
        </>
      )}
      {source.kind === "website" && (
        <>
          <label>
            Approved websites, one per line
            <textarea
              value={source.seeds.join("\n")}
              onChange={(e) => patch({ seeds: lines(e.target.value) })}
            />
          </label>
          <label>
            Page limit
            <input
              type="number"
              min={1}
              max={50}
              value={source.pages}
              onChange={(e) => patch({ pages: +e.target.value })}
            />
          </label>
          <label>
            Link depth
            <input
              type="number"
              min={0}
              max={3}
              value={source.depth}
              onChange={(e) => patch({ depth: +e.target.value })}
            />
          </label>
          <small>
            The crawler stays on these sites, checks robots.txt and blocks
            private network addresses.
          </small>
        </>
      )}
      {source.kind === "registry" && (
        <p>Companies House needs its server key and explicit run permission.</p>
      )}
      {source.kind === "monid" && (
        <p>Monid stays disconnected until its server key and USD cap exist.</p>
      )}
    </>
  );
}

function Evidence({
  data,
  detail,
  close,
  open,
  back,
}: {
  data: Evidence;
  detail?: DocumentDetail;
  close: () => void;
  open: (id: number) => void;
  back: () => void;
}) {
  const [tab, setTab] = useState<"firms" | "documents" | "companies">("firms");
  return (
    <dialog open className="evidence-dialog">
      <div className="line">
        {detail && (
          <button onClick={back}>
            <ArrowLeft size={14} /> Evidence
          </button>
        )}
        <h2>{detail?.title ?? "Collected evidence"}</h2>
        <button className="push" onClick={close}>
          Close
        </button>
      </div>
      {detail ? (
        <section className="document">
          <p>
            <a href={detail.url} target="_blank">
              {detail.url} <ExternalLink size={12} />
            </a>
          </p>
          <small>
            Published {detail.dated ?? "unknown"} · observed {detail.observed} ·
            {detail.origin} · {detail.change}
          </small>
          {detail.mentions.map((m, i) => (
            <blockquote key={i}>
              <b>
                {m.stance === "for" ? "Possible evidence" : "Evidence against"}:{" "}
                {m.clue}
              </b>
              <br />“{m.excerpt}”
            </blockquote>
          ))}
          <pre>{detail.text}</pre>
        </section>
      ) : (
        <>
          <div className="line tabs">
            <button
              aria-pressed={tab === "firms"}
              onClick={() => setTab("firms")}
            >
              Firms · {data.firms.length}
            </button>
            <button
              aria-pressed={tab === "documents"}
              onClick={() => setTab("documents")}
            >
              Documents · {data.documents.length}
            </button>
            <button
              aria-pressed={tab === "companies"}
              onClick={() => setTab("companies")}
            >
              Company numbers · {data.companies.length}
            </button>
          </div>
          <div className="tablebox evidence-table">
            <table>
              <thead>
                <tr>
                  {tab === "firms" ? (
                    <>
                      <th>Firm</th>
                      <th>Pages</th>
                      <th>Possible evidence</th>
                      <th>Against</th>
                      <th>Number on page</th>
                    </>
                  ) : tab === "documents" ? (
                    <>
                      <th>Document</th>
                      <th>Source</th>
                      <th>Published</th>
                      <th>Clues</th>
                      <th>Observed</th>
                    </>
                  ) : (
                    <>
                      <th>Company</th>
                      <th>Number</th>
                      <th>Basis</th>
                      <th>Evidence</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {tab === "firms" &&
                  data.firms.map((f) => (
                    <tr key={f.site}>
                      <td>{f.site}</td>
                      <td>{f.documents}</td>
                      <td>
                        {f.support.map((m) => (
                          <button
                            key={m.document + m.clue}
                            onClick={() => open(m.document)}
                          >
                            {m.clue}
                          </button>
                        ))}
                      </td>
                      <td>
                        {f.against.map((m) => (
                          <button
                            key={m.document + m.clue}
                            onClick={() => open(m.document)}
                          >
                            {m.clue}
                          </button>
                        ))}
                      </td>
                      <td>{f.numbers.join(", ") || "unknown"}</td>
                    </tr>
                  ))}
                {tab === "documents" &&
                  data.documents.map((d) => (
                    <tr key={d.id}>
                      <td>
                        <button onClick={() => open(d.id)}>{d.title}</button>
                      </td>
                      <td>{d.source}</td>
                      <td>{d.dated ?? "unknown"}</td>
                      <td>{d.mentions.length}</td>
                      <td>{d.observed}</td>
                    </tr>
                  ))}
                {tab === "companies" &&
                  data.companies.map((c) => (
                    <tr key={c.number + c.document}>
                      <td>{c.name}</td>
                      <td>{c.number}</td>
                      <td>{c.basis}</td>
                      <td>
                        <button onClick={() => open(c.document)}>Open</button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </dialog>
  );
}
