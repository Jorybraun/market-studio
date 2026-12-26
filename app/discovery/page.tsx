"use client";

import { useState, useEffect, useEffectEvent, useRef } from "react";
import {
  Plus,
  Layers,
  Play,
  StepForward,
  Pause,
  Square,
  Sun,
  Moon,
  History,
  Building2,
  ChevronRight,
  Table2,
  ArrowLeft,
  FileUp,
  Download,
  Search,
  GitBranch,
} from "lucide-react";
import {
  initial,
  industries,
  definition,
  card,
  type Definition,
  type Market,
  type Result,
} from "../../lib/contracts";
import type { Run, Version, Preview, Event } from "../../lib/store";
import { api, download } from "../client";
import { Flow, Editor } from "../flow";
import type { PlannerRuntime } from "../../lib/ingest/plan";

import { Sample, RuleTest, Receipt, exampleCSV } from "./Inspection";
import { Sheet } from "../results";
type Index = {
  versions: Version[];
  runs: Run[];
  connected: boolean;
  planner?: PlannerRuntime;
};
const blank: Index = { versions: [], runs: [], connected: false };
const live = (r?: Run) => r && ["running", "stepping"].includes(r.status);
const open = (r?: Run) =>
  live(r) || r?.status === "paused" || r?.status === "blocked";
export default function Studio() {
  const [index, setIndex] = useState(blank),
    [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false);
  const [dark, theme] = useState(false),
    [d, setD] = useState(initial),
    [version, setVersion] = useState(0),
    [hasCard, showCard] = useState(false),
    [menu, showMenu] = useState(false);
  const [selection, select] = useState("parent"),
    [drawer, showDrawer] = useState(true),
    [trace, showTrace] = useState(false);
  const [runId, bind] = useState(0),
    [events, setEvents] = useState<Event[]>([]),
    [seek, setSeek] = useState<number | null>(null),
    [playing, play] = useState(false);
  const [csv, upload] = useState(""),
    [file, setFile] = useState(""),
    [reuse, setReuse] = useState(0),
    [grant, allow] = useState(false),
    [preview, sample] = useState<Preview>(),
    [example, setExample] = useState<Preview>(),
    [comparison, compare] = useState<Result[]>(),
    [error, fail] = useState(""),
    [sheet, showSheet] = useState(false);
  const token = useRef(0);
  const child = selection !== "parent",
    m = d.market,
    r = index.runs.find((r) => r.id === runId),
    saved = index.versions.find((v) => v.id === version),
    dirty = !saved || JSON.stringify(saved.config) !== JSON.stringify(d);
  const frozen = open(r) || seek !== null;
  const locked = busy || !!frozen;
  function setRun(id: number) {
    bind(id);
    setSeek(null);
    play(false);
    setEvents([]);
    compare(undefined);
  }
  function load(v?: Version, id = 0) {
    setRun(id);
    setD(v?.config ?? initial());
    setVersion(v?.id ?? 0);
    showCard(!!v);
    showMenu(false);
    showTrace(false);
    select("parent");
    sample(undefined);
    setExample(undefined);
    allow(false);
    upload("");
    setFile("");
    setReuse(0);
    fail("");
    showDrawer(true);
  }
  function edit(next: Definition) {
    if (runId) setRun(0);
    allow(false);
    setD(next);
    sample(undefined);
    setExample(undefined);
    fail("");
  }
  function patch(changes: Partial<Market>) {
    edit({ ...d, market: { ...m, ...changes } });
  }
  function choose(step: string) {
    select(step);
    showTrace(false);
    showDrawer(true);
  }
  async function action(fn: () => Promise<void>) {
    setBusy(true);
    fail("");
    try {
      await fn();
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    const seq = ++token.current;
    const data = await api<Index>("index");
    if (seq === token.current) setIndex(data);
    return data;
  }
  const initialize = useEffectEvent((data: Index) => {
    theme(localStorage.getItem("studio-theme") === "dark");
    setIndex(data);
    const latest = data.runs.find(open) ?? data.runs[0];
    const v =
      data.versions.find((v) => v.id === latest?.version && open(latest)) ??
      data.versions[0];
    load(v, data.runs.find((r) => r.version === v?.id)?.id);
    setReady(true);
  });
  useEffect(() => {
    let cancelled = false;
    api<Index>("index")
      .then((data) => {
        if (!cancelled) initialize(data);
      })
      .catch((e) => {
        if (!cancelled) fail(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const running = live(r);
  const status = r?.status;
  useEffect(() => {
    if (!status) return;
    let cancelled = false,
      last = 0,
      timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const chunk = await api<Event[]>("events", { run: runId, after: last });
        if (cancelled) return;
        if (chunk.length) {
          const first = !last;
          last = chunk.at(-1)!.id;
          setEvents((prev) => (first ? chunk : [...prev, ...chunk]));
        }
        if (running) {
          const data = await refresh();
          if (!cancelled && live(data.runs.find((j) => j.id === runId)))
            timer = setTimeout(poll, 400);
        }
      } catch {
        if (!cancelled) {
          fail("Connection interrupted. Reconnecting…");
          timer = setTimeout(poll, 2000);
        }
      }
    }
    poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [runId, status, running]);
  useEffect(() => {
    if (!playing || seek === null) return;
    const t = setTimeout(() => {
      if (seek < events.length - 1) setSeek(seek + 1);
      if (seek + 1 >= events.length - 1) play(false);
    }, 700);
    return () => clearTimeout(t);
  }, [playing, seek, events.length]);
  async function save() {
    if (!dirty) return version;
    const expected = saved?.name === d.name ? saved.revision : 0;
    const id = await api<number>("save", { config: d, expected });
    const data = await refresh(),
      v = data.versions.find((v) => v.id === id)!;
    setVersion(id);
    setD(v.config);
    return id;
  }
  function control(which: string) {
    action(async () => {
      await api("control", {
        action: which,
        epoch: r!.epoch,
        run: runId,
        grant,
      });
      await refresh();
    });
  }
  function start(step: boolean) {
    if (open(r)) {
      control(step ? "step" : "resume");
      return;
    }
    action(async () => {
      const id = await save();
      const run = await api<number>("start", {
        version: id,
        text: csv,
        step,
        nonce: crypto.randomUUID(),
        grant,
        reuse: m.source === "csv" && reuse ? reuse : undefined,
      });
      if (m.source === "csv") {
        upload("");
        setFile("");
        setReuse(run);
      }
      setRun(run);
      showTrace(true);
      showDrawer(true);
      sample(undefined);
      setExample(undefined);
      await refresh();
    });
  }
  const needsInput =
    m.source === "csv" ? !csv && !reuse : !index.connected || !grant;
  const runDisabled =
    busy ||
    live(r) ||
    r?.status === "blocked" ||
    seek !== null ||
    (!open(r) && needsInput) ||
    (open(r) && m.source === "registry" && !grant);
  function moveTo(index: number) {
    showTrace(true);
    showDrawer(true);
    setSeek(index);
    play(false);
  }
  const config = (
    <div className="form">
      <label>
        Workflow name
        <input
          value={d.name}
          onChange={(e) => edit({ ...d, name: e.target.value })}
        />
      </label>
      <label>
        Company source
        <select
          value={m.source}
          onChange={(e) => {
            allow(false);
            patch({ source: e.target.value as Market["source"] });
          }}
        >
          <option value="csv">CSV import</option>
          <option value="registry">
            Companies House ·{" "}
            {index.connected ? "key configured" : "disconnected"}
          </option>
        </select>
      </label>
      {m.source === "csv" ? (
        <>
          {!csv && !reuse && !r && !example && (
            <button
              onClick={() =>
                action(async () => {
                  setExample(
                    await api<Preview>("preview", {
                      config: initial(),
                      text: exampleCSV,
                      grant: false,
                    }),
                  );
                })
              }
            >
              Preview fictional example
            </button>
          )}
          <label className="file">
            <FileUp size={15} />
            {file || "Choose CSV"}
            <input
              aria-label="Upload CSV"
              type="file"
              accept=".csv"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f)
                  action(async () => {
                    if (f.size > 12000000)
                      throw Error("Choose a CSV below 12 MB");
                    upload(await f.text());
                    setFile(f.name);
                    setReuse(0);
                    sample(undefined);
                    setExample(undefined);
                  });
              }}
            />
          </label>
          <div className="line">
            <a href="/blank.csv" download>
              <Download size={13} /> Blank CSV
            </a>
            <small>GB · 50,000 rows max</small>
          </div>
          {!!index.runs.length && (
            <label>
              Or reuse a frozen CSV
              <select
                value={reuse}
                onChange={(e) => {
                  setReuse(+e.target.value);
                  upload("");
                  setFile("");
                  sample(undefined);
                  setExample(undefined);
                }}
              >
                <option value={0}>New upload</option>
                {index.runs
                  .filter((j) => j.plan[0].sector === "CSV")
                  .map((j) => (
                    <option key={j.id} value={j.id}>
                      Run {j.id} · {j.name} v{j.revision}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <label>
            Mapping
            <select
              value={m.mapping.id}
              onChange={(e) =>
                patch({
                  mapping: {
                    id: e.target.value as Market["mapping"]["id"],
                    revision: m.mapping.revision,
                  },
                })
              }
            >
              <option value="standard">Automatic · one number column</option>
              <option>registration_number</option>
              <option>company_number</option>
            </select>
          </label>
        </>
      ) : (
        <small>
          {index.connected
            ? "Up to 1,000 records per SIC. No paid calls."
            : "Disconnected. Set COMPANIES_HOUSE_KEY on the server and restart, or use CSV."}
        </small>
      )}
      <div className="divider" />
      <b>UK market</b>
      <label>
        Industries · SIC
        <select
          value=""
          onChange={(e) => patch({ sic: [...m.sic, e.target.value] })}
        >
          <option value="" disabled>
            Add an industry…
          </option>
          {Object.keys(industries)
            .sort()
            .filter((k) => !m.sic.includes(k))
            .map((k) => (
              <option key={k} value={k}>
                {k} · {industries[k]}
              </option>
            ))}
        </select>
      </label>
      {m.sic.map((k) => (
        <button
          key={k}
          className="industry"
          onClick={() => patch({ sic: m.sic.filter((v) => v !== k) })}
        >
          {industries[k]} <small>{k}</small>
          <span className="push">×</span>
        </button>
      ))}
      <label>
        Registered area
        <input
          value={m.region ?? ""}
          placeholder="United Kingdom · all areas"
          onChange={(e) => patch({ region: e.target.value || null })}
        />
      </label>
      <small>
        Registered office, not a hiring location. CSV needs a region column for
        area filtering.
      </small>
      <label>
        Company status
        <select
          value={m.statuses[0]}
          onChange={(e) =>
            patch({ statuses: [e.target.value as Market["statuses"][number]] })
          }
        >
          <option>active</option>
          <option>dissolved</option>
          <option>liquidation</option>
        </select>
      </label>
      <label>
        Output list
        <input
          list="lists"
          value={m.destination}
          onChange={(e) => patch({ destination: e.target.value })}
        />
      </label>
      <datalist id="lists">
        {[
          ...new Set(index.versions.map((v) => v.config.market.destination)),
        ].map((v) => (
          <option key={v}>{v}</option>
        ))}
      </datalist>
      <button onClick={() => choose(d.card.entry)}>
        <GitBranch size={15} />
        Open workflow
      </button>
      <button
        onClick={() =>
          action(async () => download("discovery.json", definition.parse(d)))
        }
      >
        Export definition
      </button>
      <a href="/schema" download="discovery.schema.json">
        JSON Schema
      </a>
      <label className="file">
        Import definition
        <input
          aria-label="Import definition"
          type="file"
          accept=".json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f)
              action(async () => {
                const obj = JSON.parse(await f.text());
                const next =
                  obj.kind === "workflow"
                    ? { ...d, card: card.parse(obj) }
                    : definition.parse(obj);
                allow(false);
                edit(next);
              });
          }}
        />
      </label>
    </div>
  );
  return (
    <main data-theme={dark ? "dark" : "light"}>
      <header className="line mast">
        <span className="brand">
          <Layers size={17} />
        </span>
        <strong>Market Studio</strong>
        <span className="slash">/</span>
        <span className="workspace">Research workspace</span>
        {hasCard && !open(r) && <a href="/ingest?new">Build with Eve</a>}
        <select
          className="push"
          disabled={busy || !!open(r)}
          aria-label="Saved workflows"
          value={version}
          onChange={(e) => {
            const v = index.versions.find((v) => v.id === +e.target.value);
            load(v, index.runs.find((j) => j.version === v?.id)?.id);
          }}
        >
          <option value={0}>New workflow</option>
          {index.versions.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name} · v{v.revision}
            </option>
          ))}
        </select>
        <button
          aria-label="Toggle theme"
          onClick={() => {
            theme(!dark);
            localStorage.setItem("studio-theme", dark ? "light" : "dark");
          }}
        >
          {dark ? <Sun size={16} /> : <Moon size={16} />}
        </button>
      </header>
      {hasCard && (
        <div className="line wrap runbar">
          <strong>{hasCard ? d.name : "New workflow"}</strong>
          {hasCard && (
            <span className="pill">
              {dirty ? "Draft" : "v" + saved?.revision}
            </span>
          )}
          <div className="line history">
            <History size={14} />
            <select
              aria-label="Run history"
              value={runId}
              disabled={busy || !!open(r)}
              onChange={(e) => {
                const run = index.runs.find((j) => j.id === +e.target.value)!;
                load(
                  index.versions.find((v) => v.id === run.version),
                  run.id,
                );
                showTrace(true);
              }}
            >
              <option value={0} disabled>
                Run history
              </option>
              {index.runs.map((j) => (
                <option key={j.id} value={j.id}>
                  #{j.id} · {j.name} · {j.status}
                </option>
              ))}
            </select>
          </div>
          {hasCard && (
            <>
              <span className="push micro scope">GB · {m.sic.length} SIC</span>
              <button
                disabled={locked || needsInput}
                onClick={() =>
                  action(async () => {
                    setExample(undefined);
                    sample(
                      await api<Preview>("preview", {
                        config: d,
                        reuse: reuse || undefined,
                        text: csv,
                        grant,
                      }),
                    );
                    showTrace(false);
                    showDrawer(true);
                  })
                }
              >
                <Search size={14} />
                Preview
              </button>
              <button disabled={runDisabled} onClick={() => start(true)}>
                <StepForward size={14} />
                Step
              </button>
              {live(r) ? (
                <button disabled={busy} onClick={() => control("pause")}>
                  <Pause size={14} />
                  Pause
                </button>
              ) : (
                <button
                  className="primary"
                  disabled={
                    r?.status === "blocked" ? busy || !grant : runDisabled
                  }
                  onClick={() =>
                    r?.status === "blocked" ? control("retry") : start(false)
                  }
                >
                  <Play size={13} />
                  {r?.status === "paused"
                    ? "Resume"
                    : r?.status === "blocked"
                      ? "Retry"
                      : "Run"}
                </button>
              )}
              {open(r) && (
                <button disabled={busy} onClick={() => control("stop")}>
                  <Square size={13} />
                  Stop
                </button>
              )}
            </>
          )}
        </div>
      )}
      {error && (
        <div role="alert">
          {error}
          <button onClick={() => fail("")}>Dismiss</button>
        </div>
      )}
      <div className="work">
        <div className="stage">
          {!hasCard ? (
            <section className="empty">
              {!ready ? (
                <small>Opening workspace…</small>
              ) : menu ? (
                <div className="form">
                  <a className="chooser" href="/ingest?new">
                    <Search size={18} />
                    <span>
                      Build with Eve
                      <small>Research goal → workflow → packet</small>
                    </span>
                    <ChevronRight size={15} />
                  </a>
                  <button
                    className="chooser"
                    onClick={() => {
                      showCard(true);
                      showMenu(false);
                    }}
                  >
                    <Building2 size={18} />
                    <span>
                      Discover companies
                      <small>CSV or Companies House → account list</small>
                    </span>
                    <ChevronRight size={15} />
                  </button>
                </div>
              ) : (
                <>
                  <div className="line">
                    <a href="/ingest?new">Build with Eve</a>
                    <button onClick={() => showMenu(true)}>
                      <Plus size={16} />
                      Add card
                    </button>
                  </div>
                </>
              )}
            </section>
          ) : (
            <>
              <div className="line crumb">
                {child ? (
                  <button onClick={() => choose("parent")}>
                    <ArrowLeft size={14} />
                    Discover companies
                  </button>
                ) : (
                  <button onClick={() => choose(d.card.entry)}>
                    <GitBranch size={14} />
                    Open workflow
                  </button>
                )}
                {child && <small>Child v{d.card.child.revision}</small>}
                <button className="push" onClick={() => showDrawer(!drawer)}>
                  {drawer ? "Hide inspector" : "Inspector"}
                </button>
              </div>
              <div className="canvas">
                <Flow
                  config={d}
                  child={child}
                  selection={selection}
                  select={choose}
                  run={r}
                  open={() => choose(d.card.entry)}
                />
              </div>
              <div className="line output">
                <Table2 size={16} />
                <b>{r?.dest ?? m.destination}</b>
                <small>
                  {r
                    ? "#" +
                      r.id +
                      " · " +
                      r.uniqueCount +
                      " accounts · " +
                      r.pages +
                      (r.pages === 1 ? " page" : " pages")
                    : "Not run"}
                </small>
                {r?.status === "complete" &&
                  m.source === "csv" &&
                  m.sic.length > 1 &&
                  !csv &&
                  (!reuse || reuse === r.id) && (
                    <button
                      disabled={locked}
                      onClick={() =>
                        action(async () => {
                          compare(
                            await api<Result[]>("records", {
                              run: r.id,
                              list: false,
                            }),
                          );
                        })
                      }
                    >
                      Test a change
                    </button>
                  )}
                <button
                  className="push"
                  disabled={!r || !!open(r) || seek !== null}
                  onClick={() => showSheet(true)}
                >
                  View results
                </button>
              </div>
            </>
          )}
        </div>
        {hasCard && drawer && (
          <aside>
            <div className="line title">
              <span className="iconbox">
                <Building2 size={17} />
              </span>
              <strong>{child ? "Child workflow" : "Discover companies"}</strong>
              <button
                className="push"
                disabled={!dirty || locked}
                onClick={() =>
                  action(async () => {
                    await save();
                    setRun(0);
                  })
                }
              >
                Save
              </button>
            </div>
            <div className="line tabs">
              <button aria-pressed={!trace} onClick={() => showTrace(false)}>
                Config
              </button>
              <button aria-pressed={trace} onClick={() => showTrace(true)}>
                Live trace · {events.length}
              </button>
            </div>
            {m.source === "registry" && index.connected && (
              <label className="grant">
                <input
                  type="checkbox"
                  checked={!!live(r) || grant}
                  disabled={busy || seek !== null}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    allow(checked);
                    if (!checked && live(r)) control("pause");
                  }}
                />{" "}
                Allow registry reads for this market
              </label>
            )}
            <div className="scroll">
              {trace ? (
                <div className="form">
                  {!r ? (
                    <p>Run this market to see committed page receipts.</p>
                  ) : (
                    <>
                      <strong>
                        Run {r.id} · {r.status}
                      </strong>
                      <small>
                        {r.rows} rows · {r.uniqueCount} accounts · v{r.revision}
                      </small>
                      {r.plan.map((b) => (
                        <div key={b.sector}>
                          {b.sector} · {b.cursor} / {b.total ?? "?"} · {b.state}{" "}
                          {b.issue}
                        </div>
                      ))}
                      {seek !== null && events[seek] ? (
                        <Receipt
                          key={events[seek].id}
                          event={events[seek]}
                          replay
                          config={d}
                        />
                      ) : (
                        events
                          .slice()
                          .reverse()
                          .map((ev) => (
                            <Receipt key={ev.id} event={ev} config={d} />
                          ))
                      )}
                    </>
                  )}
                </div>
              ) : (
                <>
                  {example && (
                    <>
                      <button
                        disabled={locked}
                        onClick={() =>
                          compare(example.flatMap((p) => p.results))
                        }
                      >
                        Test a change
                      </button>
                      <Sample
                        preview={example}
                        example
                        close={() => setExample(undefined)}
                      />
                    </>
                  )}
                  {preview && (
                    <Sample
                      preview={preview}
                      example={false}
                      close={() => sample(undefined)}
                    />
                  )}
                  <fieldset disabled={locked}>
                    {child ? (
                      <Editor
                        card={d.card}
                        selection={selection}
                        select={choose}
                        change={(card) => edit({ ...d, card })}
                      />
                    ) : (
                      config
                    )}
                  </fieldset>
                </>
              )}
            </div>
          </aside>
        )}
      </div>
      {hasCard && (
        <footer className="line wrap">
          <button
            disabled={!events.length || !!open(r)}
            onClick={() => {
              showTrace(true);
              showDrawer(true);
              setSeek(seek === null || seek === events.length - 1 ? 0 : seek);
              play(!playing);
            }}
          >
            {playing ? <Pause size={13} /> : <Play size={13} />}
            {playing ? "Pause replay" : "Replay"}
          </button>
          <input
            type="range"
            aria-label="Replay timeline"
            disabled={!events.length || !!open(r)}
            min={0}
            max={Math.max(0, events.length - 1)}
            value={seek ?? Math.max(0, events.length - 1)}
            onChange={(e) => {
              moveTo(+e.target.value);
            }}
          />
          {seek !== null ? (
            <>
              <button disabled={seek === 0} onClick={() => moveTo(seek - 1)}>
                Previous
              </button>
              <small aria-live="polite">
                Step {seek + 1} of {events.length}
              </small>
              <button
                disabled={seek >= events.length - 1}
                onClick={() => moveTo(seek + 1)}
              >
                Next
              </button>
              <button
                onClick={() => {
                  setSeek(null);
                  play(false);
                }}
              >
                Exit replay
              </button>
            </>
          ) : (
            <small>{events.length} events</small>
          )}
        </footer>
      )}
      {comparison && (
        <RuleTest
          rows={comparison}
          config={example ? initial() : d}
          run={example ? undefined : r}
          versions={index.versions}
          close={() => compare(undefined)}
          apply={(code, name) => {
            setReuse(runId);
            edit({ ...d, name, market: { ...m, sic: [code] } });
            choose("parent");
          }}
        />
      )}
      {sheet && r && (
        <Sheet
          key={r.id}
          run={r}
          runs={index.runs}
          close={() => showSheet(false)}
          corrected={async (id) => {
            const data = await refresh();
            load(
              data.versions.find((v) => v.id === r.version),
              id,
            );
            showSheet(false);
            showTrace(true);
          }}
        />
      )}
    </main>
  );
}
