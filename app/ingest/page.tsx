"use client";

import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Activity,
  Building2,
  Code2,
  Workflow,
  X,
  Ellipsis,
  Moon,
  Sun,
  FileText,
  GitBranch,
  SlidersHorizontal,
  ArrowUpRight,
  FlaskConical,
  Globe2,
  Layers,
  Pause,
  Play,
  Search,
  Square,
  StepForward,
  Trash2,
} from "lucide-react";
import { GatewayModel, Goal, savedCompany } from "../components/research/Goal";
import { MarketThesis } from "../components/research/MarketThesis";
import { TemplateLearning } from "../components/research/TemplateLearning";
import { SiteRuleComparison } from "../components/research/SiteRuleComparison";
import {
  applyCanvasActions,
  cardSummary,
  firstQuestion,
  localAnswers,
  canvasContext,
  type ChatMessage,
  type Turn,
} from "../../lib/ingest/conversation";
import type { IndustryIdea } from "../../lib/agents/source-planner/workflow";
import { WorkflowGraph } from "../components/research/WorkflowGraph";
import { SignalWatch } from "../components/research/SignalWatch";
import EmployerBoards, {
  clearBoardSelection,
} from "../components/research/EmployerBoards";
import {
  postingTarget,
  RunEmployers,
} from "../components/research/RunEmployers";
import type { EmployerResult, ReplayResult } from "../../lib/ingest/employers";
import { api, download } from "../client";
import { summarizeCoverage } from "../../lib/ingest/market";
import { MarketCoverage } from "../components/research/MarketCoverage";
import { marketCoverage } from "../../lib/registry/market-coverage";
import {
  activeStages,
  addGtmStage,
  addSourceStep,
  draftOrigin,
  dryRunFlow,
  plannerLabel,
  nodeContract,
  removeGtmStage,
  removeSourceStep,
  stepHandoff,
  updateGtmStage,
} from "../../lib/ingest/ops";
import {
  agentQueries,
  connectors,
  type PlannerRuntime,
  hasRetryBudget,
  newSource,
  plan,
  searchQueries,
  webUrl,
  withinPath,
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
  fixture: boolean;
  planner?: PlannerRuntime;
};
type Evidence = {
  documents: DocumentRow[];
  companies: Company[];
  firms: Firm[];
  employers?: EmployerResult[];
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
const open = (r?: IngestRun) => active(r) || r?.status === "paused";
const missedCount = (state: { missed: unknown[]; missedSearch?: unknown[] }) =>
  state.missed.length + (state.missedSearch?.length ?? 0);
const keyless = (s: Source) =>
  s.kind === "website" || (s.kind === "search" && !s.account);
const grantLabel = (s: Source) =>
  s.kind === "search" && s.agent ? s.agent.name : s.id;
const clean = (rows: string[]) => rows.map((s) => s.trim()).filter(Boolean);

function marketSearch(): Plan {
  return {
    schemaVersion: 1,
    kind: "ingestion",
    revision: 1,
    name: "",
    brief: { question: "", geography: "any", clues: [], against: [] },
    sources: [newSource("search", [])],
    limits: { attempts: 1, paidCalls: 0 },
  };
}

function validated(draft: Plan) {
  const { brief } = draft;
  const parsed = plan.safeParse({
    ...draft,
    brief: {
      ...brief,
      clues: clean(brief.clues),
      against: clean(brief.against),
    },
    sources: draft.sources.map((s) => {
      if (s.kind === "website") return { ...s, seeds: clean(s.seeds) };
      if (s.kind === "search")
        return { ...s, queries: clean(s.queries), exclude: clean(s.exclude) };
      return s;
    }),
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw Error(issue.path.join(" / ") + " — " + issue.message);
  }
  for (const source of parsed.data.sources) {
    if (source.kind !== "website") continue;
    if (!source.seeds.every((seed) => withinPath(new URL(seed), source.path)))
      throw Error(
        `${source.id} — Keep every website address within ${source.path}`,
      );
  }
  return parsed.data;
}

export default function DataIngestion() {
  const [watch, setWatch] = useState<"research" | "sandbox">();
  const [dark, setDark] = useState(false);
  const [mode, setMode] = useState<"goal" | "graph" | "manual">("goal");
  const [goal, setGoal] = useState<{ text: string; model?: string }>({
    text: "",
  });
  const [proposal, setProposal] = useState<Plan>();
  const [guided, setGuided] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [undo, setUndo] = useState<{
    plan: Plan;
    node: string;
    model?: string;
  }>();
  const [node, setNode] = useState("");
  const [trace, showTrace] = useState(false);
  const [employers, showEmployers] = useState(false);
  function closeEmployers() {
    clearBoardSelection();
    showEmployers(false);
  }
  function select(id: string) {
    if (employers) closeEmployers();
    setNode(id);
    showTrace(false);
  }
  const [testing, setTesting] = useState(false);
  const [sampleText, setSampleText] = useState(
    "Our operations team reviews documents and reconciles spreadsheets each week. Larger teams use automated software for routine checks.",
  );
  const [offsets, setOffsets] = useState<
    Record<string, { x: number; y: number }>
  >({});
  const [drafting, setDrafting] = useState(false);
  const [index, setIndex] = useState<Index>({
      versions: [],
      runs: [],
      fixture: false,
    }),
    [config, setConfig] = useState<Plan>(marketSearch),
    [version, setVersion] = useState(0),
    [runId, setRunId] = useState(0),
    [allowed, setAllowed] = useState<string[]>([]),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(""),
    [preview, setPreview] = useState<Preview[]>();
  const run = index.runs.find((r) => r.id === runId && r.version === version),
    saved = index.versions.find((v) => v.id === version),
    dirty = !saved || JSON.stringify(saved.config) !== JSON.stringify(config),
    permitted = config.sources
      .filter((s) => keyless(s) && allowed.includes(s.id))
      .map((s) => s.id),
    canRead = !busy && !run && !dirty && permitted.length > 0,
    // Step and Resume drive only open branches. Retry can reopen legacy grants.
    safeControl = config.sources.every((s) => {
      if (keyless(s)) return true;
      const state = run?.branches.find((b) => b.source === s.id)?.state;
      if (!state) return false;
      if (run?.status === "paused") return state.status !== "open";
      return state.status === "not allowed" && !missedCount(state);
    }),
    retryable =
      run && safeControl && ["partial", "failed"].includes(run.status)
        ? run.branches.filter((branch) => {
            const { state } = branch;
            const source = config.sources.find((s) => s.id === branch.source);
            return (
              source &&
              keyless(source) &&
              hasRetryBudget(config, source, branch) &&
              !state.remote?.submitted &&
              (["failed", "disconnected"].includes(state.status) ||
                missedCount(state))
            );
          })
        : [];

  const previewPanel = useRef<HTMLElement>(null);
  const focus = node ? cardSummary(config, node) : undefined;
  function routeLabel(route: string) {
    return route
      .split(", ")
      .map((id) => {
        const source = config.sources.find((s) => s.id === id);
        if (!source) return id;
        if (source.kind === "search" && source.agent) return source.agent.name;
        const peers = config.sources.filter((s) => s.kind === source.kind);
        const title = connectors[source.kind].title;
        return peers.length > 1
          ? title + " " + (peers.indexOf(source) + 1)
          : title;
      })
      .join(", ");
  }
  useEffect(() => {
    if (preview) previewPanel.current?.focus();
  }, [preview]);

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
  function edit(next: Plan) {
    setProposal(undefined);
    setUndo(undefined);
    setConfig(next);
    setAllowed([]);
    setPreview(undefined);
    setError("");
  }
  function load(next?: IngestVersion, id = 0) {
    edit(next?.config ?? marketSearch());
    setMode(
      !next
        ? "goal"
        : next.config.brief.planner || next.config.stages
          ? "graph"
          : "manual",
    );
    select("");
    setGoal({ text: "" });
    setMessages([]);
    setGuided(false);
    setTesting(false);
    setVersion(next?.id ?? 0);
    setRunId(id);
  }
  const plannerCard = activeStages(config).find(
    (s) => s.id === "source-planner",
  );
  const plannerModel = plannerCard ? plannerCard.model : goal.model;
  const gatewayModel =
    index.planner?.kind === "vercel-ai-gateway"
      ? index.planner.model
      : undefined;
  const fresh = JSON.stringify(config) === JSON.stringify(marketSearch());
  const interview = fresh && guided && (!node || messages.length > 0);
  const canPrompt = !!index.planner && index.planner.kind !== "unavailable";
  const plannerStatus = config.brief.planner
    ? "Drafted by " + draftOrigin(config.brief)
    : fresh
      ? "Blank template · " +
        (gatewayModel || index.planner?.kind === "managed-agent-v1"
          ? "Configured: "
          : "") +
        plannerLabel(index.planner, plannerModel)
      : "Edited template";

  function focusEve() {
    if (mode === "goal") {
      document.getElementById("goal")?.focus();
      return;
    }
    setTesting(false);
    setAllowed([]);
    setMode("goal");
  }

  function openCard(id: string) {
    setTesting(id === "test");
    select(id === "review" || id === "test" ? "" : id);
    if (id === "review" || id === "test") setMode("graph");
  }

  function send(
    text: string,
    idea?: IndustryIdea,
    preset?: "pipey" | "advisory",
  ) {
    if (busy) return;
    const user: ChatMessage = { role: "user", text };
    const history: ChatMessage[] =
      interview && !idea && !messages.length
        ? [
            {
              role: "assistant",
              text: firstQuestion(savedCompany()?.description),
            },
          ]
        : messages;
    const confirmed =
      interview &&
      proposal &&
      /^(yes|confirm|use this signal|looks good|go ahead)[.!]?$/i.test(text);
    setDrafting(true);
    setMessages([...history, user]);
    action(async () => {
      try {
        const common = {
          company: preset ? undefined : savedCompany()?.description,
          model: plannerModel,
        };
        if (idea && !fresh)
          throw Error(
            "Start a new workflow to use an industry instead of replacing this draft.",
          );
        const turn: Turn = confirmed
          ? {
              draft: proposal,
              actions: [],
              reply: "Signal added to the editable workflow.",
            }
          : idea
            ? {
                draft: await call<Plan>("propose", {
                  ...common,
                  idea,
                  goal: text,
                }),
                actions: [],
                reply:
                  "I drafted a source plan for " +
                  idea.industry +
                  ". Check the supporting and contrary searches.",
              }
            : await call<Turn>("converse", {
                ...common,
                preset,
                message: text,
                history:
                  interview && index.planner?.kind === "local-rules-v1"
                    ? localAnswers(history, common.company).slice(0, 12)
                    : history.slice(-12),
                interview,
                canvas: JSON.stringify(
                  canvasContext(config, node, index.planner),
                ),
                fresh,
              });
        if (turn.draft && !fresh)
          throw Error("That would replace your current workflow.");
        const pending =
          interview && !idea && !confirmed && turn.draft
            ? plan.parse(turn.draft)
            : undefined;
        const draft =
          !pending && turn.draft ? plan.parse(turn.draft) : undefined;
        setProposal(pending);
        if (draft) {
          const name = draft.name;
          let n = 2;
          while (index.versions.some((v) => v.name === draft.name))
            draft.name = name.slice(0, 70) + " (" + n++ + ")";
        }
        const result = applyCanvasActions(
          draft ?? config,
          turn.actions,
          draft
            ? interview
              ? "criteria"
              : draft.brief.thesis
                ? "market"
                : "source-planner"
            : node,
          plannerModel,
        );
        const changed = result.plan !== config;
        if (changed) {
          edit(result.plan);
          setUndo({ plan: config, node, model: goal.model });
          select(result.focus);
        }
        const receipt = [
          ...(draft ? ["Drafted " + draft.name + " · No sources run"] : []),
          ...(draft && interview
            ? [
                "Use Test flow to check sample text. Review dates and timing separately.",
              ]
            : []),
          ...result.changes,
        ].join(" · ");
        if (changed || !interview) setGuided(false);
        setMessages([
          ...history,
          user,
          {
            role: "assistant",
            text: [
              pending
                ? [
                    "Hypothesis · " + draftOrigin(pending.brief),
                    turn.reply.slice(0, 400),
                    "Buyer: " + pending.name,
                    "Look for: " + pending.brief.clues.join(" · "),
                    "Would weaken it: " + pending.brief.against.join(" · "),
                    "No evidence collected. Use this signal?",
                  ].join("\n\n")
                : turn.reply,
              receipt,
            ]
              .filter(Boolean)
              .join("\n\n")
              .slice(0, 1200),
          },
        ]);
        setGoal({
          text: "",
          model: activeStages(result.plan).some(
            (s) => s.id === "source-planner",
          )
            ? undefined
            : plannerModel,
        });
        if (idea) openCard("review");
        else if (turn.actions.at(-1)?.action === "open") openCard(result.focus);
      } catch (e) {
        setMessages(messages);
        if (fresh && e instanceof Error)
          throw Error("No draft created. " + e.message);
        throw e;
      } finally {
        setDrafting(false);
      }
    });
  }
  const initialize = useEffectEvent((next: Index) => {
    setDark(localStorage.getItem("studio-theme") === "dark");
    setIndex(next);
    const query = new URLSearchParams(window.location.search);
    if (query.has("boards")) showEmployers(true);
    if (query.has("watch"))
      setWatch(query.get("watch") === "sandbox" ? "sandbox" : "research");
    if (query.has("new")) {
      setBusy(false);
      return;
    }
    const restored = next.versions.find(
      (v) => v.id === Number(query.get("plan")),
    );
    if (restored) {
      load(restored);
      setBusy(false);
      return;
    }
    const requested = Number(query.get("run"));
    if (
      window.location.hash.startsWith("#posting-") &&
      !next.runs.some((r) => r.id === requested)
    ) {
      setError("The saved posting is outside the available run history.");
      setBusy(false);
      return;
    }
    const current =
      next.runs.find((r) => r.id === requested) ??
      next.runs.find(open) ??
      next.runs.find(
        (r) =>
          r.version === next.versions[0]?.id &&
          !next.versions[0]?.config.brief.planner,
      );
    load(
      next.versions.find((v) => v.id === current?.version) ??
        (next.versions[0]?.config.brief.planner ? undefined : next.versions[0]),
      current?.id,
    );
    setBusy(false);
  });
  useEffect(() => {
    let cancelled = false;
    call<Index>("index")
      .then((next) => {
        if (!cancelled) initialize(next);
      })
      .catch((e) => {
        if (!cancelled) {
          setError(e.message);
          setBusy(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const polling = active(run);
  useEffect(() => {
    if (!polling || busy) return;
    let stopped = false,
      timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await call<Index>("index");
        if (stopped) return;
        setIndex(next);
        setError("");
        if (!active(next.runs.find((r) => r.id === runId))) return;
      } catch {
        if (stopped) return;
        setError("Run status unavailable. Reconnecting…");
      }
      timer = setTimeout(poll, 750);
    }
    timer = setTimeout(poll, 500);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [runId, polling, busy]);

  async function save() {
    const draft = validated(config);
    const expected = saved?.name === draft.name ? saved.revision : 0;
    const id = await call<number>("save", { config: draft, expected });
    const next = await refresh();
    const savedVersion = next.versions.find((v) => v.id === id);
    if (!savedVersion) throw Error("Reopen the saved workflow.");
    edit(savedVersion.config);
    setVersion(id);
    window.history.replaceState(null, "", "/ingest?plan=" + id);
  }
  function read(which: "preview" | "step" | "run") {
    if (!canRead) return;
    setAllowed([]);
    setPreview(undefined);
    action(async () => {
      if (which === "preview") {
        setPreview(
          await call<Preview[]>("preview", { config, allowed: permitted }),
        );
        return;
      }
      const id = await call<number>("start", {
        version,
        allowed: permitted,
        step: which === "step",
        nonce: crypto.randomUUID(),
      });
      await refresh();
      window.history.replaceState(null, "", "/ingest?run=" + id);
      setRunId(id);
    });
  }
  function control(which: "pause" | "resume" | "step" | "stop" | "retry") {
    if (!run || busy || (!safeControl && which !== "pause" && which !== "stop"))
      return;
    action(async () => {
      await call("control", { run: run.id, epoch: run.epoch, action: which });
      await refresh();
    });
  }
  const previewResults = preview && (
    <section
      className="surface preview"
      aria-label="Preview results"
      tabIndex={-1}
      ref={previewPanel}
    >
      <b>Preview · nothing saved</b>
      {preview.map((p) => (
        <div key={p.source}>
          <p>
            {p.source} · {p.issue ?? p.rows.length + " sample results"}
          </p>
          {p.rows.map((r) => (
            <SourceLink key={r.url} url={r.url} title={r.title} />
          ))}
        </div>
      ))}
      <button onClick={() => setPreview(undefined)}>Close preview</button>
    </section>
  );
  return (
    <main className="acquisition" data-theme={dark ? "dark" : "light"}>
      <header className="line mast wrap">
        <Link className="brand" href="/" aria-label="Back to Market Studio">
          <Layers size={17} />
        </Link>
        <strong>
          <Link href="/">Market Studio</Link>
        </strong>
        <span className="workspace-path">
          <span className="slash">/</span> <Link href="/">Workflow editor</Link>
        </span>
        {!run && index.runs.length > 0 && (
          <a href={"/ingest?run=" + index.runs[0].id}>
            Saved run #{index.runs[0].id}
          </a>
        )}
        <button
          className="quiet watch-open"
          disabled={busy}
          onClick={() => setWatch("research")}
        >
          <Activity size={15} /> Signal watch
        </button>
        <Link
          className="discovery-link"
          href="/discovery"
          target="_blank"
          rel="noopener"
        >
          CSV discovery <ArrowUpRight size={13} />
        </Link>
        <Link href="/research" prefetch={false}>
          Demo · fictional data
        </Link>
        <select
          className="push"
          aria-label="Plans and run history"
          disabled={busy || open(run)}
          value={run ? "run" + run.id : String(version)}
          onChange={(e) => {
            setOffsets({});
            const choice = e.target.value;
            const previous = index.runs.find((r) => "run" + r.id === choice);
            window.history.replaceState(
              null,
              "",
              previous
                ? "/ingest?run=" + previous.id
                : choice === "0"
                  ? "/ingest?new"
                  : "/ingest?plan=" + choice,
            );
            load(
              index.versions.find(
                (v) => v.id === (previous?.version ?? Number(choice)),
              ),
              previous?.id,
            );
          }}
        >
          <option value="0">New workflow</option>
          <optgroup label="Saved plans">
            {index.versions.map((v) => (
              <option value={v.id} key={v.id}>
                {v.name} · v{v.revision}
              </option>
            ))}
          </optgroup>
          <optgroup label="Run history">
            {index.runs.map((r) => (
              <option value={"run" + r.id} key={r.id}>
                Run {r.id} · {r.name} · v{r.revision} · {r.status}
              </option>
            ))}
          </optgroup>
        </select>
        <button
          className="quiet"
          aria-label="Change theme"
          onClick={() => {
            localStorage.setItem("studio-theme", dark ? "light" : "dark");
            setDark(!dark);
          }}
        >
          {dark ? <Sun size={16} /> : <Moon size={16} />}
        </button>
        <button
          disabled={busy}
          popoverTarget="workflow-menu"
          aria-label="Workflow options"
        >
          <Ellipsis size={16} />
        </button>
        <div id="workflow-menu" className="card-picker" popover="auto">
          {!run && (
            <>
              <button
                disabled={busy}
                onClick={() => {
                  document.getElementById("workflow-menu")?.hidePopover();
                  setTesting(false);
                  setMode("manual");
                  setAllowed([]);
                }}
              >
                <SlidersHorizontal size={14} />
                Set up manually
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  download(
                    (config.name || "workflow")
                      .toLowerCase()
                      .replace(/[^a-z0-9]+/g, "-") + ".json",
                    config,
                  )
                }
              >
                <Code2 size={14} /> Export JSON
              </button>
            </>
          )}
        </div>
      </header>
      {watch && (
        <SignalWatch
          sandbox={watch === "sandbox"}
          close={() => setWatch(undefined)}
        />
      )}
      {error && (
        <div role="alert">
          {error}
          <button onClick={() => setError("")}>Dismiss</button>
        </div>
      )}
      <>
        <div className="line wrap runbar">
          <strong>{config.name || "Untitled workflow"}</strong>
          <span className="pill">
            {dirty ? (fresh ? "Template" : "Draft") : "v" + config.revision}
          </span>
          {run ? (
            <>
              <span role="status">
                Run {run.id} · {run.status}
              </span>
              {active(run) && (
                <button disabled={busy} onClick={() => control("pause")}>
                  <Pause size={14} /> Pause
                </button>
              )}
              {run.status === "paused" && (
                <>
                  <button
                    disabled={busy || !safeControl}
                    onClick={() => control("step")}
                  >
                    Step
                  </button>
                  <button
                    disabled={busy || !safeControl}
                    onClick={() => control("resume")}
                  >
                    Resume
                  </button>
                </>
              )}
              {open(run) ? (
                <button disabled={busy} onClick={() => control("stop")}>
                  <Square size={14} /> Stop
                </button>
              ) : (
                <button
                  className="push"
                  disabled={busy}
                  onClick={() => {
                    window.history.replaceState(
                      null,
                      "",
                      "/ingest?plan=" + version,
                    );
                    load(saved);
                  }}
                >
                  Use this plan
                </button>
              )}
              {retryable.length > 0 && (
                <button disabled={busy} onClick={() => control("retry")}>
                  Retry {retryable.map((b) => b.source).join(", ")}
                </button>
              )}
            </>
          ) : mode === "graph" || mode === "goal" ? (
            <>
              <small className="planner-status" title={plannerStatus}>
                {plannerStatus}
              </small>
              <div className="line push workflow-actions">
                <button
                  aria-pressed={employers}
                  disabled={busy}
                  onClick={() =>
                    employers ? closeEmployers() : showEmployers(true)
                  }
                >
                  <Building2 size={14} /> Employers
                </button>
                {mode === "graph" && !node && !testing && !dirty && (
                  <>
                    <button disabled={!canRead} onClick={() => read("preview")}>
                      Preview
                    </button>
                    <button disabled={!canRead} onClick={() => read("step")}>
                      <StepForward size={14} /> Step
                    </button>
                    <button
                      className="primary"
                      aria-label="Run approved sources"
                      disabled={!canRead}
                      onClick={() => read("run")}
                    >
                      <Play size={14} /> Run
                    </button>
                  </>
                )}
                <button
                  disabled={busy}
                  onClick={() => {
                    setMode("graph");
                    select("");
                    setTesting((t) => !t);
                  }}
                >
                  <FlaskConical size={14} /> Test flow
                </button>
                <button
                  className={mode === "goal" ? "primary" : "quiet"}
                  disabled={busy}
                  onClick={() => {
                    setTesting(false);
                    if (mode === "goal") select("");
                    setAllowed([]);
                    setMode(mode === "goal" ? "graph" : "goal");
                  }}
                >
                  {mode === "goal"
                    ? "Review workflow"
                    : canPrompt
                      ? "Ask Eve"
                      : "Draft details"}
                </button>
              </div>
            </>
          ) : (
            <>
              <button
                onClick={() => {
                  select("");
                  setMode("graph");
                  setAllowed([]);
                  setPreview(undefined);
                }}
                disabled={busy}
              >
                Workflow
              </button>
              <button
                className="push"
                disabled={busy || !dirty}
                onClick={() => action(save)}
              >
                Save plan
              </button>
              <button disabled={!canRead} onClick={() => read("preview")}>
                <Search size={14} /> Preview
              </button>
              <button disabled={!canRead} onClick={() => read("step")}>
                <StepForward size={14} /> Step
              </button>
              <button
                className="primary"
                disabled={!canRead}
                onClick={() => read("run")}
              >
                <Play size={14} /> Run
              </button>
            </>
          )}
        </div>
        {run &&
        (!saved ||
          saved.revision !== run.revision ||
          saved.config.revision !== run.revision) ? (
          <p role="alert">No matching saved market version for this run.</p>
        ) : run && saved ? (
          <RunReport
            key={run.id}
            run={run}
            version={saved}
            versions={index.versions}
            offsets={offsets}
            setOffsets={setOffsets}
            retryable={retryable.map((b) => b.source)}
          />
        ) : mode === "graph" || mode === "goal" ? (
          <div className="work">
            <WorkflowGraph
              config={config}
              selection={node}
              dirty={dirty}
              drafting={busy}
              select={(id) => {
                if (busy) return;
                setTesting(false);
                select(id);
              }}
              template={fresh}
              onGenerate={canPrompt ? focusEve : undefined}
              onAddSource={(kind) => {
                try {
                  const next = addSourceStep(config, kind);
                  edit(next.plan);
                  setTesting(false);
                  select(next.nodeId);
                } catch (e) {
                  setError(
                    e instanceof Error ? e.message : "Could not add source.",
                  );
                }
              }}
              onAddStage={(id) => {
                const next = addGtmStage(config, id);
                if (id === "source-planner" && !plannerCard && goal.model) {
                  edit(updateGtmStage(next.plan, id, { model: goal.model }));
                  setGoal({ text: goal.text });
                } else edit(next.plan);
                setTesting(false);
                select(next.nodeId);
              }}
              offsets={offsets}
              setOffsets={setOffsets}
            />
            {mode === "goal" && (
              <aside className="study-review eve-panel" aria-label="Eve chat">
                <Goal
                  proposed={interview && !!proposal}
                  interview={interview}
                  setInterview={setGuided}
                  runtime={index.planner}
                  canPrompt={canPrompt}
                  hasThesis={!!config.brief.thesis}
                  fresh={fresh}
                  gateway={
                    gatewayModel
                      ? {
                          model: plannerModel,
                          workspace: gatewayModel,
                          choose: (model) =>
                            plannerCard
                              ? edit(
                                  updateGtmStage(config, plannerCard.id, {
                                    model,
                                  }),
                                )
                              : setGoal({ ...goal, model }),
                        }
                      : undefined
                  }
                  value={goal.text}
                  change={(text) => setGoal({ ...goal, text })}
                  busy={busy}
                  drafting={drafting}
                  submit={send}
                  messages={messages}
                  clear={() => {
                    setProposal(undefined);
                    setGuided(false);
                    setError("");
                    setMessages([]);
                    setGoal({ ...goal, text: "" });
                    setUndo(undefined);
                  }}
                  focus={node}
                  focusLabel={focus?.title}
                  focusDetail={focus?.detail}
                  open={openCard}
                  review={
                    config.brief.question ? () => openCard("review") : undefined
                  }
                  undo={
                    undo
                      ? () => {
                          edit(undo.plan);
                          select(undo.node);
                          setGoal({ text: goal.text, model: undo.model });
                          setMessages([
                            ...messages,
                            {
                              role: "assistant",
                              text: "Reverted my last edit.",
                            },
                          ]);
                        }
                      : undefined
                  }
                />
              </aside>
            )}
            {employers && <EmployerBoards close={closeEmployers} />}
            {!employers && (mode === "graph" || node) && (
              <aside
                className={
                  "study-review" + (node && !testing ? " card-inspector" : "")
                }
                aria-label={
                  focus ? focus.title + " inspector" : "Workflow review"
                }
                key={testing ? "test" : node}
              >
                {testing ? (
                  (() => {
                    const dry = dryRunFlow(config, sampleText, index.planner);
                    return (
                      <div className="dry-run">
                        <div className="line wrap">
                          <h2>Test flow</h2>
                          <button
                            className="push"
                            onClick={() => setTesting(false)}
                          >
                            Done
                          </button>
                        </div>
                        <small>
                          Dry run only · Zero network requests · Zero writes.
                          Paste sample public text to check what passes through
                          each step.
                        </small>
                        <label>
                          Sample public page text
                          <textarea
                            rows={4}
                            value={sampleText}
                            onChange={(e) => setSampleText(e.target.value)}
                          />
                        </label>
                        <section className="surface">
                          <b>01 · Market scope</b>
                          <p>{dry.market}</p>
                        </section>
                        {dry.stages.length > 0 && (
                          <section className="surface">
                            <b>GTM specialist cards</b>
                            <ul>
                              {dry.stages.map((s) => (
                                <li key={s.id}>
                                  {s.title} · {s.runtime}
                                </li>
                              ))}
                            </ul>
                          </section>
                        )}
                        <section className="surface">
                          <b>02 · Planned sources (not called)</b>
                          <ul>
                            {dry.plannedSources.map((s) => (
                              <li key={s.id}>
                                {s.id} ({s.kind}):{" "}
                                {s.targets.join(" · ") || "none yet"}
                              </li>
                            ))}
                          </ul>
                        </section>
                        <section className="surface">
                          <b>03 · Check passages</b>
                          <p>
                            Supporting:{" "}
                            {dry.supporting.length
                              ? dry.supporting.map((m) => m.clue).join(" · ")
                              : "None matched"}
                          </p>
                          <p>
                            Contrary:{" "}
                            {dry.contrary.length
                              ? dry.contrary.map((m) => m.clue).join(" · ")
                              : "None matched"}
                          </p>
                          <p>
                            Missing clues:{" "}
                            {dry.missingClues.length
                              ? dry.missingClues.join(" · ")
                              : "None"}
                          </p>
                        </section>
                        <section className="surface">
                          <b>04 · Research packet</b>
                          <p>{dry.reviewQuestion}</p>
                        </section>
                      </div>
                    );
                  })()
                ) : node ? (
                  (() => {
                    const handoff = stepHandoff(config, node);
                    const contract = nodeContract(config, node, index.planner);
                    const stage = activeStages(config).find(
                      (s) => s.id === node,
                    );
                    const isSource = config.sources.some((s) => s.id === node);
                    return (
                      <>
                        <div className="line inspector-title">
                          <span className="iconbox">
                            {isSource ? (
                              <Globe2 size={17} />
                            ) : (
                              <Workflow size={17} />
                            )}
                          </span>
                          <div>
                            <h2>{focus?.title}</h2>
                            <small>
                              {stage?.role ??
                                (isSource ? "Source" : "Workflow")}{" "}
                              · v{config.revision}
                              {dirty ? " draft" : ""}
                            </small>
                          </div>
                          <button
                            aria-label="Done"
                            title="Close inspector"
                            className="quiet push"
                            disabled={busy}
                            onClick={() => select("")}
                          >
                            <X size={17} />
                          </button>
                        </div>
                        <div className="line inspector-tabs">
                          <button
                            aria-pressed={!trace}
                            onClick={() => showTrace(false)}
                          >
                            Config
                          </button>
                          <button
                            aria-pressed={trace}
                            onClick={() => showTrace(true)}
                          >
                            Live trace
                          </button>
                        </div>
                        <div className="inspector-scroll" key={String(trace)}>
                          {trace ? (
                            <section className="run-config">
                              <h3>Not run</h3>
                              <p>
                                No events for this draft. Test flow uses sample
                                text without reading sources.
                              </p>
                              <b>Planned handoff</b>
                              <p>
                                {routeLabel(handoff.receivesFrom)} →{" "}
                                {focus?.title} → {routeLabel(handoff.passesTo)}
                              </p>
                              <b>Permission</b>
                              <p>{contract.permission}</p>
                            </section>
                          ) : (
                            <>
                              {stage ? (
                                <fieldset disabled={busy} className="form">
                                  {stage.kind === "agent" &&
                                    !(
                                      stage.id === "source-planner" &&
                                      mode === "goal" &&
                                      gatewayModel
                                    ) && (
                                      <GatewayModel
                                        model={stage.model}
                                        workspace={gatewayModel}
                                        disabled={
                                          stage.id === "source-planner" &&
                                          !gatewayModel
                                        }
                                        choose={(model) =>
                                          edit(
                                            updateGtmStage(config, stage.id, {
                                              model,
                                            }),
                                          )
                                        }
                                      />
                                    )}
                                  <label>
                                    Card objective
                                    <textarea
                                      rows={3}
                                      maxLength={240}
                                      value={stage.objective}
                                      onChange={(e) =>
                                        edit(
                                          updateGtmStage(config, stage.id, {
                                            objective: e.target.value,
                                          }),
                                        )
                                      }
                                    />
                                  </label>
                                </fieldset>
                              ) : (
                                <PlanEditor
                                  config={config}
                                  edit={edit}
                                  disabled={busy}
                                  node={node}
                                />
                              )}
                              {node === "buyer" &&
                                config.brief.thesis &&
                                (dirty ? (
                                  <p>
                                    Save this ICP to review email templates.
                                  </p>
                                ) : (
                                  <TemplateLearning
                                    key={version}
                                    version={version}
                                  />
                                ))}
                              <h3>Routes</h3>
                              <section className="surface handoff-box">
                                <b>Handoff</b>
                                <small>
                                  Receives {handoff.inputName} from{" "}
                                  {routeLabel(handoff.receivesFrom)}
                                </small>
                                <small>
                                  Passes {handoff.outputName} →{" "}
                                  {routeLabel(handoff.passesTo)}
                                </small>
                                {contract.failureRoutes.map((route) => (
                                  <small key={route}>{route}</small>
                                ))}
                              </section>
                              <section className="surface contract">
                                <b>Run settings</b>
                                <p>
                                  <strong>Runtime</strong>
                                  <br />
                                  {contract.runtime}
                                </p>
                                <p>
                                  <strong>Permission</strong>
                                  <br />
                                  {contract.permission}
                                </p>
                                <details>
                                  <summary>Execution details</summary>
                                  <p>
                                    <strong>Input → output</strong>
                                    <br />
                                    {contract.inputSchema} →{" "}
                                    {contract.outputSchema}
                                  </p>
                                  <p>
                                    <strong>Limits</strong>
                                    <br />
                                    {contract.limits.join(" · ")}
                                  </p>
                                  <p>
                                    <strong>Identity & deduplication</strong>
                                    <br />
                                    {contract.identityRule}
                                  </p>
                                  <p>
                                    <strong>Evidence saved</strong>
                                    <br />
                                    {contract.evidenceRule}
                                  </p>
                                </details>
                              </section>
                              {stage && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => {
                                    edit(removeGtmStage(config, stage.id));
                                    select("");
                                  }}
                                >
                                  <Trash2 size={14} /> Remove card
                                </button>
                              )}
                              {isSource && config.sources.length > 1 && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => {
                                    edit(removeSourceStep(config, node));
                                    select("");
                                  }}
                                >
                                  <Trash2 size={14} /> Remove source
                                </button>
                              )}
                            </>
                          )}
                        </div>
                        <div className="line inspector-save">
                          <small>{dirty ? "Unsaved changes" : "Saved"}</small>
                          <button
                            className="primary push"
                            disabled={busy || !dirty}
                            onClick={() => action(save)}
                          >
                            Save workflow
                          </button>
                        </div>
                      </>
                    );
                  })()
                ) : (
                  <>
                    <h2>{dirty ? "Review workflow" : "Approve access"}</h2>
                    {!dirty && (
                      <p>
                        Allow a source once. Preview reads without saving. Step
                        saves one step per source. Run saves all collected
                        evidence.
                      </p>
                    )}
                    <b>{config.brief.question}</b>
                    {config.sources.map((s) => (
                      <section key={s.id} className="surface">
                        <b>{connectors[s.kind].title}</b>
                        <Scope source={s} config={config} />
                        {!dirty && keyless(s) && (
                          <label className="grant">
                            <input
                              type="checkbox"
                              disabled={busy}
                              checked={permitted.includes(s.id)}
                              onChange={(e) =>
                                setAllowed(
                                  e.target.checked
                                    ? [...allowed, s.id]
                                    : allowed.filter((id) => id !== s.id),
                                )
                              }
                            />
                            Allow {grantLabel(s)} once
                          </label>
                        )}
                      </section>
                    ))}
                    <p>
                      <b>Look for</b>
                      <br />
                      {config.brief.clues.join(" · ")}
                    </p>
                    <p>
                      <b>Contrary evidence</b>
                      <br />
                      {config.brief.against.join(" · ") || "None specified"}
                    </p>
                    <p>
                      <b>Review per site</b>
                      <br />
                      {config.brief.reviewQuestion}
                    </p>
                    <small>
                      Save dated passages, URLs and coverage gaps. No paid
                      calls. Missing evidence stays unknown.
                    </small>
                    {dirty && (
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() => action(save)}
                      >
                        Save workflow
                      </button>
                    )}
                    {previewResults}
                  </>
                )}
              </aside>
            )}
          </div>
        ) : (
          <div className="ingestion">
            <section className="ingestion-stage">
              <h2>Source permissions</h2>
              <p role="status">
                {dirty
                  ? "Save the plan to enable permissions. Edits clear all permissions."
                  : "Allow sources for one preview or run. Edits clear all permissions."}
              </p>
              <p>
                Preview sends external requests without saving evidence. Step
                starts a run with one step per allowed source. Run collects and
                saves evidence.
              </p>
              {config.sources.map((s) => (
                <article className="surface" key={s.id}>
                  <div className="line wrap">
                    {s.kind === "website" ? (
                      <Globe2 size={16} />
                    ) : (
                      <Search size={16} />
                    )}
                    <strong>{connectors[s.kind].title}</strong>
                    <small>{s.id}</small>
                  </div>
                  <Scope source={s} config={config} />
                  {keyless(s) ? (
                    <label className="grant">
                      <input
                        type="checkbox"
                        checked={permitted.includes(s.id)}
                        disabled={busy || dirty}
                        onChange={(e) =>
                          setAllowed(
                            e.target.checked
                              ? [...allowed, s.id]
                              : allowed.filter((id) => id !== s.id),
                          )
                        }
                      />
                      Allow {grantLabel(s)} once
                    </label>
                  ) : (
                    <p>Disabled · requires an account or paid access.</p>
                  )}
                </article>
              ))}
              {previewResults}
            </section>
            <aside>
              <div className="scroll">
                <h2>Research brief</h2>
                <p>
                  Web search starts from queries with no company list. Add
                  websites only to read specific sites you already know.
                </p>
                <PlanEditor config={config} edit={edit} disabled={busy} />
              </div>
            </aside>
          </div>
        )}
      </>
    </main>
  );
}

function Scope({ source: s, config }: { source: Source; config: Plan }) {
  if (s.kind === "search")
    return (
      <>
        {s.agent && <p>Search agent · {s.agent.name}</p>}
        <p>
          context.dev · {s.account ? "account" : "keyless, rate limited"} · up
          to {s.results} results per query and {s.read} page reads overall
        </p>
        <ul>
          {searchQueries(config, s).map((q, i) => (
            <li key={i}>{q}</li>
          ))}
        </ul>
        {s.exclude.length > 0 && (
          <small>Excluded domains · {s.exclude.join(", ")}</small>
        )}
      </>
    );
  if (s.kind === "website")
    return (
      <>
        <p>
          Named sites · path {s.path} · up to {s.pages} pages · depth {s.depth}
        </p>
        <ul>
          {s.seeds.map((url, i) => (
            <li key={i}>{url}</li>
          ))}
        </ul>
      </>
    );
  if (s.kind === "registry")
    return (
      <p>
        {s.status} · SIC {s.sic.join(", ")} · up to {s.records} records
      </p>
    );
  return (
    <p>
      {s.provider} {s.endpoint} · up to {s.records} records · USD cap {s.maxUsd}
    </p>
  );
}

function Lines({
  label,
  rows,
  change,
}: {
  label: string;
  rows: string[];
  change: (rows: string[]) => void;
}) {
  return (
    <label>
      {label}
      <textarea
        rows={Math.min(8, Math.max(2, rows.length))}
        value={rows.join("\n")}
        onChange={(e) => change(e.target.value.split("\n"))}
      />
    </label>
  );
}

function PlanEditor({
  config,
  edit,
  disabled,
  node,
}: {
  node?: string;
  config: Plan;
  edit: (p: Plan) => void;
  disabled: boolean;
}) {
  const { sources, brief } = config;
  const changeBrief = (patch: Partial<Plan["brief"]>) =>
    edit({ ...config, brief: { ...brief, ...patch } });
  const add = (kind: "search" | "website") =>
    edit({
      ...config,
      sources: [
        ...sources,
        newSource(
          kind,
          sources.map((s) => s.id),
        ),
      ],
    });
  return (
    <fieldset disabled={disabled} className="form">
      {brief.thesis &&
        (["market", "buyer", "signal"] as const).map(
          (section) =>
            (!node || node === section) &&
            brief.thesis && (
              <MarketThesis
                key={section}
                section={section}
                value={brief.thesis}
                disabled={disabled}
                onChange={(thesis) => changeBrief({ thesis })}
              />
            ),
        )}
      {(!node || node === "market") && (
        <>
          <label>
            Workflow name
            <input
              value={config.name}
              onChange={(e) => edit({ ...config, name: e.target.value })}
            />
          </label>
          <label>
            Market question
            <textarea
              rows={3}
              placeholder="Which buyers have a workflow we could improve?"
              value={brief.question}
              onChange={(e) => changeBrief({ question: e.target.value })}
            />
          </label>
          <label>
            Geography for generated queries
            <select
              value={brief.geography}
              onChange={(e) =>
                changeBrief({
                  geography: e.target.value === "GB" ? "GB" : "any",
                })
              }
            >
              <option value="GB">United Kingdom</option>
              <option value="any">Anywhere</option>
            </select>
          </label>
        </>
      )}
      {(!node || node === "criteria") && (
        <>
          <Lines
            label="Observable clues, one per line"
            rows={brief.clues}
            change={(clues) => changeBrief({ clues })}
          />
          <Lines
            label="Contrary evidence, one phrase per line"
            rows={brief.against}
            change={(against) => changeBrief({ against })}
          />
          <small>
            These phrases flag passages for review. Contrary matches keep the
            firm in view.
          </small>
        </>
      )}
      {(!node || node === "packet") && (
        <>
          <label>
            Packet review question
            <textarea
              rows={4}
              maxLength={300}
              value={brief.reviewQuestion ?? ""}
              onChange={(e) => changeBrief({ reviewQuestion: e.target.value })}
            />
          </label>
          <small>
            Each site packet includes matching passages, source links, contrary
            evidence and unknowns.
          </small>
        </>
      )}
      {sources
        .filter((s) => !node || node === s.id)
        .map((s) => (
          <section key={s.id} className="form surface">
            <div className="line wrap">
              <b>
                {connectors[s.kind].title}
                {!node && " · " + s.id}
              </b>
              {!node && (
                <button
                  className="push"
                  disabled={sources.length === 1}
                  aria-label={"Remove " + s.id}
                  onClick={() =>
                    edit({
                      ...config,
                      sources: sources.filter((item) => item.id !== s.id),
                    })
                  }
                >
                  Remove
                </button>
              )}
            </div>
            {keyless(s) ? (
              <SourceEditor
                source={s}
                change={(source) =>
                  edit({
                    ...config,
                    sources: sources.map((item) =>
                      item.id === s.id ? source : item,
                    ),
                  })
                }
              />
            ) : (
              <p>Account and paid sources are disabled.</p>
            )}
          </section>
        ))}
      {!node && !disabled && sources.length < 8 && (
        <div className="line wrap">
          <button onClick={() => add("search")}>Add search</button>
          <button onClick={() => add("website")}>Add website</button>
        </div>
      )}
    </fieldset>
  );
}

function SourceEditor({
  source: s,
  change,
}: {
  source: Source;
  change: (next: Source) => void;
}) {
  if (s.kind === "search")
    return (
      <>
        {s.agent ? (
          <>
            <small>
              Search agent · One approved run, no monitoring. The objective
              starts both searches.
            </small>
            {(
              [
                ["name", "Agent name"],
                ["objective", "Objective keywords"],
                ["supporting", "Supporting terms"],
                ["contrary", "Contrary terms"],
              ] as const
            ).map(([field, label]) => (
              <label key={field}>
                {label}
                <input
                  maxLength={field === "name" ? 80 : 99}
                  value={s.agent![field]}
                  onChange={(e) => {
                    const agent = { ...s.agent!, [field]: e.target.value };
                    change({ ...s, agent, queries: agentQueries(agent) });
                  }}
                />
              </label>
            ))}
            <b>Exact searches</b>
            <ol>
              {s.queries.map((q, i) => (
                <li key={i}>{q}</li>
              ))}
            </ol>
          </>
        ) : (
          <>
            <Lines
              label="Search queries, one per line"
              rows={s.queries}
              change={(queries) => change({ ...s, queries })}
            />
            <small>
              Leave blank to search the first eight clues. Include any
              counterqueries here.
            </small>
          </>
        )}
        <Lines
          label="Excluded domains, one per line"
          rows={s.exclude}
          change={(exclude) => change({ ...s, exclude })}
        />
        <label>
          Results per query
          <input
            type="number"
            min={1}
            max={10}
            value={s.results}
            onChange={(e) => change({ ...s, results: +e.target.value })}
          />
        </label>
        <label>
          Result pages to read
          <input
            type="number"
            min={0}
            max={40}
            value={s.read}
            onChange={(e) => change({ ...s, read: +e.target.value })}
          />
        </label>
      </>
    );
  if (s.kind === "website")
    return (
      <>
        <Lines
          label="Website addresses, one per line"
          rows={s.seeds}
          change={(seeds) => change({ ...s, seeds })}
        />
        <label>
          Allowed path prefix
          <input
            value={s.path}
            onChange={(e) => change({ ...s, path: e.target.value })}
          />
        </label>
        <label>
          Page limit
          <input
            type="number"
            min={1}
            max={50}
            value={s.pages}
            onChange={(e) => change({ ...s, pages: +e.target.value })}
          />
        </label>
        <label>
          Link depth
          <input
            type="number"
            min={0}
            max={3}
            value={s.depth}
            onChange={(e) => change({ ...s, depth: +e.target.value })}
          />
        </label>
        <small>Reads stay on these sites and respect robots.txt.</small>
      </>
    );
  return null;
}

function RunHistory({
  events,
  canReplay,
}: {
  events: IngestEvent[];
  canReplay: boolean;
}) {
  const [cursor, seek] = useState<number>();
  const current =
    canReplay && cursor !== undefined ? events[cursor] : undefined;
  if (!events.length) return <p>No events for this source.</p>;
  return (
    <section>
      <h3>Run history · {events.length} events</h3>
      {canReplay && (
        <div className="line wrap">
          {current && cursor !== undefined ? (
            <>
              <button disabled={!cursor} onClick={() => seek(cursor - 1)}>
                Previous
              </button>
              <small>
                Event {cursor + 1} of {events.length}
              </small>
              <button
                disabled={cursor === events.length - 1}
                onClick={() => seek(cursor + 1)}
              >
                Next
              </button>
              <button onClick={() => seek(undefined)}>Exit replay</button>
            </>
          ) : (
            <button onClick={() => seek(0)}>Replay</button>
          )}
        </div>
      )}
      {(current ? [current] : events).map((event) => (
        <div className="line wrap event" key={event.id}>
          {event.label}
          <small>
            {event.source ?? "run"} · {event.at}
          </small>
        </div>
      ))}
    </section>
  );
}
function RunReport({
  offsets,
  setOffsets,
  run,
  version,
  versions,
  retryable,
}: {
  run: IngestRun;
  version: IngestVersion;
  versions: IngestVersion[];
  retryable: string[];
  offsets: React.ComponentProps<typeof WorkflowGraph>["offsets"];
  setOffsets: React.ComponentProps<typeof WorkflowGraph>["setOffsets"];
}) {
  const { config } = version;
  const [card, setCard] = useState("packet");
  const [panel, setPanel] = useState<"Config" | "Live trace" | "Results">(
    "Results",
  );
  const [tab, setTab] = useState("");
  const [receipt, setReceipt] = useState<DocumentRow>();
  const scroll = useRef<HTMLDivElement>(null);
  const source = config.sources.find((s) => s.id === card);
  const specialist = activeStages(config).find((s) => s.id === card);
  const title = cardSummary(config, card).title;
  const Icon = source
    ? Globe2
    : card === "packet"
      ? FileText
      : card === "criteria"
        ? GitBranch
        : SlidersHorizontal;
  const contract = nodeContract(config, card);
  const handoff = stepHandoff(config, card);
  const throttled = ["partial", "failed"].includes(run.status)
    ? run.branches.filter((b) =>
        b.state.missedSearch?.some((miss) => miss.reason?.includes("HTTP 429")),
      )
    : [];
  const canToggle = !active(run) && (run.documents > 0 || throttled.length > 0);
  const view = panel === "Results" && !canToggle ? "Live trace" : panel;
  const showAudit = view === "Live trace";
  const showResults = view === "Results";
  function inspect(id: string) {
    if (!id) return;
    setCard(id);
    if (config.sources.some((s) => s.id === id)) setPanel("Live trace");
    else if (id === "packet" || id === "criteria" || id === "qualification") {
      setTab(id === "packet" ? "" : "Compare rules");
      setPanel("Results");
    } else setPanel("Config");
  }
  useEffect(() => {
    scroll.current?.scrollTo(0, 0);
  }, [card, view, tab]);
  const [events, setEvents] = useState<IngestEvent[]>([]);
  const after = useRef(0);
  const [snapshot, setSnapshot] = useState<{
    epoch: number;
    evidence: Evidence;
  }>();
  const data =
    snapshot?.epoch === run.epoch && !active(run)
      ? snapshot.evidence
      : undefined;
  const market = useMemo(
    () => data && marketCoverage(run, config, data),
    [run, config, data],
  );
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  // The parent refreshes the run while it is active. Request only new events.
  useEffect(() => {
    let cancelled = false;
    if (!showAudit) return;
    call<IngestEvent[]>("events", { run: run.id, after: after.current })
      .then((chunk) => {
        if (cancelled || !chunk.length) return;
        after.current = chunk[chunk.length - 1].id;
        setEvents((previous) => [...previous, ...chunk]);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load run history.");
      });
    return () => {
      cancelled = true;
    };
  }, [run, reload, showAudit]);

  useEffect(() => {
    let cancelled = false;
    if (active(run)) return;
    call<Evidence>("evidence", { run: run.id })
      .then((result) => {
        if (cancelled) return;
        const target = window.location.hash;
        if (
          target.startsWith("#posting-") &&
          result.employers?.filter(
            (row) => row.kind === "posting" && postingTarget(row) === target,
          ).length !== 1
        ) {
          setError(
            "Evidence hold · Could not identify the original posting. Recheck Signal watch.",
          );
          return;
        }
        setSnapshot({ epoch: run.epoch, evidence: result });
      })
      .catch(() => {
        if (!cancelled) setError("Could not load saved evidence.");
      });
    return () => {
      cancelled = true;
    };
  }, [run, reload]);

  useEffect(() => {
    const target = window.location.hash;
    if (!data || !target.startsWith("#posting-")) return;
    const heading = Array.from(
      scroll.current?.querySelectorAll<HTMLElement>("[data-posting]") ?? [],
    ).find((element) => element.dataset.posting === target);
    heading?.focus();
    heading?.scrollIntoView({ block: "start" });
  }, [data]);

  const branches = run.branches.filter((b) => b.run === run.id);
  const summary = summarizeCoverage({ ...run, branches });
  const coverage = config.sources.map((source) => {
    const branch = branches.find((b) => b.source === source.id);
    const receipt = summary.sources.find((s) => s.source === source.id);
    if (!branch || !receipt) return { source, status: "unknown" };
    const { state } = branch;
    if (state.status === "complete") {
      const unfinished =
        source.kind === "search" &&
        state.cursor < searchQueries(config, source).length;
      return {
        source,
        branch,
        status: unfinished ? "unfinished" : receipt.coverage,
        reason: receipt.reason,
      };
    }
    const status =
      state.status === "open" && run.status === "stopped"
        ? "stopped unfinished"
        : state.status;
    return { source, branch, status, reason: state.issue };
  });
  const gaps = coverage.filter((c) => c.status !== "complete").length;
  return (
    <div className="work run-workspace">
      <WorkflowGraph
        config={config}
        run={run}
        selection={card}
        select={inspect}
        offsets={offsets}
        setOffsets={setOffsets}
      />
      <aside className="run-inspector results-view" aria-label="Run inspector">
        <div className="line inspector-heading">
          <span className="iconbox">
            <Icon size={18} />
          </span>
          <div>
            <h2>{title}</h2>
            <small>
              {card} · Run #{run.id}
            </small>
          </div>
        </div>
        <div
          className="line inspector-tabs"
          role="group"
          aria-label="Inspector view"
        >
          {(["Config", "Live trace", "Results"] as const).map((name) => (
            <button
              key={name}
              aria-pressed={view === name}
              disabled={name === "Results" && !canToggle}
              onClick={() => {
                if (
                  name === "Results" &&
                  card !== "criteria" &&
                  card !== "qualification" &&
                  card !== "packet"
                )
                  inspect("packet");
                else setPanel(name);
              }}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="inspector-scroll" ref={scroll}>
          {view === "Config" && (
            <section className="run-config">
              <h3>{specialist?.role ?? "Saved configuration"}</h3>
              <p>
                {specialist?.objective ??
                  (card === "packet"
                    ? config.brief.reviewQuestion
                    : config.brief.question)}
              </p>
              {source && <Scope source={source} config={config} />}
              {config.brief.thesis &&
                (card === "market" ||
                  card === "buyer" ||
                  card === "signal") && (
                  <MarketThesis
                    section={card}
                    value={config.brief.thesis}
                    disabled
                    onChange={() => {}}
                  />
                )}
              {card === "market" && (
                <p>
                  {config.brief.geography === "GB"
                    ? "United Kingdom"
                    : "Anywhere"}{" "}
                  · {draftOrigin(config.brief)}
                </p>
              )}
              {card === "criteria" && (
                <>
                  <h3>Supporting clues</h3>
                  <p>{config.brief.clues.join(" · ")}</p>
                  <h3>Contrary clues</h3>
                  <p>{config.brief.against.join(" · ") || "None specified"}</p>
                </>
              )}
              <h3>Handoff</h3>
              <p>
                {handoff.inputName} → {handoff.outputName}
              </p>
              <h3>Permission</h3>
              <p>{contract.permission}</p>
              <h3>Limits</h3>
              <p>{contract.limits.join(" · ")}</p>
              <h3>Identity</h3>
              <p>{contract.identityRule}</p>
              <h3>Evidence</h3>
              <p>{contract.evidenceRule}</p>
              <h3>Failure routes</h3>
              <ul>
                {contract.failureRoutes.map((route) => (
                  <li key={route}>{route}</li>
                ))}
              </ul>
            </section>
          )}
          {view !== "Config" && (
            <>
              {showResults && config.brief.reviewQuestion && (
                <p className="market-question">{config.brief.reviewQuestion}</p>
              )}
              {showResults &&
                throttled.map((branch) => {
                  const source = config.sources.find(
                    (s) => s.id === branch.source,
                  );
                  if (!source) return null;
                  return (
                    <p key={source.id} role="note">
                      <b>Web search hit a rate limit ({source.id}).</b>{" "}
                      {retryable.includes(source.id)
                        ? "Wait for the limit to reset before retrying. Retry sends new requests for missed work."
                        : !hasRetryBudget(config, source, branch)
                          ? "No requests left for this source. After the limit resets, choose Use this plan and approve a new run."
                          : "Review source permissions in Live trace before starting a new run."}
                    </p>
                  );
                })}
              {gaps > 0 ? (
                <p className="coverage-note">
                  {gaps} of {coverage.length} sources incomplete. Missing
                  evidence remains unknown.
                </p>
              ) : (
                run.status === "complete" &&
                run.documents === 0 && (
                  <p>No documents observed within these queries and limits.</p>
                )
              )}
              {market && (showResults || !canToggle) && (
                <MarketCoverage
                  run={run}
                  config={config}
                  market={market}
                  coverage={coverage}
                  open={(id) =>
                    setReceipt(data?.documents.find((d) => d.id === id))
                  }
                />
              )}
              {!showAudit &&
                branches.some(
                  ({ state }) => state.remote?.submitted && !state.remote.runId,
                ) && (
                  <p role="alert">
                    Unknown charge · hold for reconciliation. Retry disabled.
                  </p>
                )}
              {showAudit && (
                <div className="coverage">
                  {source && (
                    <button
                      onClick={() => {
                        setCard("packet");
                        setPanel("Live trace");
                      }}
                    >
                      All sources
                    </button>
                  )}
                  {coverage
                    .filter((c) => !source || c.source.id === card)
                    .map(({ source, branch, status, reason }) => {
                      const state = branch?.state;
                      const documents = data?.documents.filter(
                        (d) => d.source === source.id,
                      );
                      return (
                        <article
                          className="surface"
                          key={source.id}
                          aria-label={source.id + " coverage"}
                        >
                          <div className="line wrap">
                            <b>{source.id}</b>
                            <span className="pill">{status}</span>
                          </div>
                          {branch && state && (
                            <>
                              <p>
                                {branch.requests} requests this attempt ·{" "}
                                {state.fetched} fetched ·{" "}
                                {documents?.length ?? "…"} saved
                              </p>
                              {reason && <p>{reason}</p>}
                              {status === "not allowed" && (
                                <p>
                                  Allow this source in a new run to check it.
                                </p>
                              )}
                              {status === "disconnected" && (
                                <p>Source unavailable</p>
                              )}
                              {status === "limited" && (
                                <p>Only part of this scope was checked.</p>
                              )}
                              {status === "failed" &&
                                retryable.includes(source.id) && (
                                  <p>
                                    Review the source and its limits before
                                    retrying.
                                  </p>
                                )}
                              {state.remote?.submitted &&
                                !state.remote.runId && (
                                  <p>
                                    Unknown charge · hold for reconciliation.
                                    Retry disabled.
                                  </p>
                                )}
                              <small>
                                {keyless(source)
                                  ? "Keyless · paid calls disabled"
                                  : "Account access disabled · billed cost unknown"}
                                {state.usd != null &&
                                  " · recorded USD " + state.usd}
                                {state.credits != null &&
                                  state.credits > 0 &&
                                  " · reported credits " + state.credits}
                              </small>
                              <small>
                                Cursor {state.cursor} · {missedCount(state)}{" "}
                                missed ·{" "}
                                {state.queue.length +
                                  (state.results?.length ?? 0)}{" "}
                                queued · {state.outside} outside scope
                              </small>
                            </>
                          )}
                          <h3>Scope · {connectors[source.kind].title}</h3>
                          <Scope source={source} config={config} />
                          {state &&
                            Object.entries(state.skipped).map(
                              ([reason, count]) => (
                                <p key={reason}>
                                  {count} skipped · {reason}
                                </p>
                              ),
                            )}
                        </article>
                      );
                    })}
                </div>
              )}
              {error && (
                <div role="alert">
                  {error}
                  <button
                    onClick={() => {
                      setError("");
                      setSnapshot(undefined);
                      setReload(reload + 1);
                    }}
                  >
                    Reload saved data
                  </button>
                </div>
              )}
              {showAudit && (
                <section>
                  <h3>Saved brief</h3>
                  <p>
                    Geography:{" "}
                    {config.brief.geography === "GB"
                      ? "United Kingdom"
                      : "Anywhere"}
                  </p>
                  <p>Clues: {config.brief.clues.join(" · ")}</p>
                  <p>
                    Contrary clues:{" "}
                    {config.brief.against.join(" · ") || "None specified"}
                  </p>
                </section>
              )}
              {showAudit && events.length > 0 && (
                <RunHistory
                  key={card}
                  events={events.filter((e) => !source || e.source === card)}
                  canReplay={!active(run)}
                />
              )}
            </>
          )}
          {run.documents > 0 &&
            (data ? (
              <div hidden={!showResults}>
                {config.brief.thesis && data.employers && (
                  <RunEmployers
                    employers={data.employers}
                    mixed={market?.mixed}
                    version={version}
                    open={(id) =>
                      setReceipt(data.documents.find((d) => d.id === id))
                    }
                    markets={versions.filter(
                      (v) =>
                        v.id !== version.id &&
                        v.name === version.name &&
                        v.config.brief.thesis,
                    )}
                    replay={(compareVersion) =>
                      call<{
                        employers: EmployerResult[];
                        comparison: { employers: ReplayResult[] };
                      }>("evidence", { run: run.id, compareVersion }).then(
                        (r) => ({
                          employers: r.employers,
                          replayed: r.comparison.employers,
                        }),
                      )
                    }
                  />
                )}
                {receipt && (
                  <DocumentDialog
                    row={receipt}
                    close={() => setReceipt(undefined)}
                  />
                )}
                <SavedEvidence
                  key={run.epoch}
                  tab={
                    tab &&
                    (data.firms.length ||
                      !["Sites", "Compare rules"].includes(tab))
                      ? tab
                      : data.firms.length
                        ? "Sites"
                        : "Documents"
                  }
                  setTab={setTab}
                  clues={config.brief.clues}
                  sources={config.sources}
                  data={data}
                  runId={run.id}
                  epoch={run.epoch}
                />
              </div>
            ) : (
              showResults && !error && <p>Loading findings…</p>
            ))}
        </div>
      </aside>
    </div>
  );
}

function SourceLink({ url, title }: { url: string; title?: string }) {
  return webUrl(url) ? (
    <a href={url} rel="noreferrer" target="_blank">
      {title || url}
    </a>
  ) : (
    <span>{url}</span>
  );
}

function PageCitation({
  doc,
  sources,
}: {
  doc: DocumentRow;
  sources: Source[];
}) {
  const connector = sources.find((s) => s.id === doc.source);
  return (
    <small className="page-citation">
      <SourceLink url={doc.url} />
      {connector?.kind === "search" ? "Via context.dev" : "Direct read"} · Read{" "}
      {doc.observed.slice(0, 10)}
      {doc.dated && " · Source date " + doc.dated.slice(0, 10)}
    </small>
  );
}

const passageLabels = {
  mixed: "Both sides",
  support: "Support only",
  contrary: "Contrary only",
  unknown: "No matches",
};

function passageGroup(firm: Firm) {
  if (firm.support.length) return firm.against.length ? "mixed" : "support";
  return firm.against.length ? "contrary" : "unknown";
}

function readQueueFilters(key: string) {
  try {
    const [review, passage] = (sessionStorage.getItem(key) ?? "").split(":");
    return {
      review: review === "pending" || review === "saved" ? review : "",
      passage: Object.hasOwn(passageLabels, passage) ? passage : "",
    };
  } catch {
    return { review: "", passage: "" };
  }
}

function SavedEvidence({
  tab,
  setTab,
  clues,
  sources,
  data,
  runId,
  epoch,
}: {
  tab: string;
  setTab: (tab: string) => void;
  clues: string[];
  sources: Source[];
  data: Evidence;
  runId: number;
  epoch: number;
}) {
  const queueKey = `studio:queue:${runId}:${epoch}`;
  const [filters, setFilters] = useState(() => readQueueFilters(queueKey));
  const { review: reviewFilter, passage: passageFilter } = filters;
  function filterQueue(review: string, passage: string) {
    setFilters({ review, passage });
    try {
      if (review || passage)
        sessionStorage.setItem(queueKey, `${review}:${passage}`);
      else sessionStorage.removeItem(queueKey);
    } catch {
      // Filters still work in memory when browser storage is blocked.
    }
  }
  const [selected, setSelected] = useState<DocumentRow>();
  const [reviewed, setReviewed] = useState<Set<string> | null>();
  const comparing = tab === "Compare rules";
  const group = passageFilter
    ? data.firms.filter((firm) => passageGroup(firm) === passageFilter)
    : data.firms;
  const waiting = reviewFilter && reviewed === undefined;
  const rows = group.filter(
    (firm) =>
      !reviewFilter ||
      reviewed === null ||
      reviewed?.has(firm.site) === (reviewFilter === "saved"),
  );
  const groupDone =
    reviewed && reviewFilter === "pending" && group.length > 0 && !rows.length;
  const remaining = reviewed ? data.firms.length - reviewed.size : 0;
  useEffect(() => {
    if (!data.firms.length) return;
    let cancelled = false;
    api<string[]>(
      "reviewIndex",
      { run: runId, epoch },
      "/research/saved/packet",
    )
      .then((sites) => {
        if (!cancelled) setReviewed(new Set(sites));
      })
      .catch(() => {
        if (!cancelled) setReviewed(null);
      });
    return () => {
      cancelled = true;
    };
  }, [runId, epoch, data.firms.length]);
  const pages = new Map<string, DocumentRow[]>();
  for (const doc of data.documents) {
    if (doc.kind !== "page") continue;
    const site = webUrl(doc.url)?.hostname.replace(/^www\./, "");
    if (!site) continue;
    const group = pages.get(site) ?? [];
    group.push(doc);
    pages.set(site, group);
  }
  const byId = new Map(data.documents.map((doc) => [doc.id, doc]));
  const tabs = {
    Sites: data.firms.length,
    ...(data.firms.length ? { "Compare rules": data.firms.length } : {}),
    Documents: data.documents.length,
    "Company numbers": data.companies.length,
  };
  return (
    <section className="saved-evidence">
      <div className="line wrap">
        {Object.entries(tabs).map(([name, count]) => (
          <button
            key={name}
            aria-pressed={tab === name}
            onClick={() => setTab(name)}
          >
            {name} · {count}
          </button>
        ))}
      </div>
      {tab === "Sites" && (
        <section className="site-queue" aria-label="Review queue">
          <div className="line wrap">
            <h3>Review queue</h3>
            <span className="push">
              {reviewed
                ? `${reviewed.size} of ${data.firms.length} reviewed`
                : reviewed === null
                  ? "Review status unavailable"
                  : "Checking reviews…"}
            </span>
          </div>
          <div className="line">
            <label>
              Review status
              <select
                value={reviewed === null ? "" : reviewFilter}
                disabled={!reviewed}
                onChange={(e) => filterQueue(e.target.value, passageFilter)}
              >
                <option value="">All sites</option>
                <option value="pending">Not reviewed</option>
                <option value="saved">Review saved</option>
              </select>
            </label>
            <label>
              Matched passages
              <select
                value={passageFilter}
                onChange={(e) => filterQueue(reviewFilter, e.target.value)}
              >
                <option value="">All evidence</option>
                {Object.entries(passageLabels).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <small>
            {reviewed === null && reviewFilter && "Review filter paused. "}
            {reviewed === null && "Reload to retry. "}
            {passageFilter === "unknown"
              ? "No clues matched the saved pages. The workflow is still unknown."
              : "Passage matches don’t confirm company identity or how a team works."}
          </small>
          <div className="line wrap" role="status">
            {!waiting && (reviewFilter || passageFilter) && (
              <>
                {rows.length
                  ? `Showing ${rows.length} of ${data.firms.length} sites`
                  : groupDone
                    ? remaining
                      ? "All sites in this group reviewed."
                      : "All sites reviewed."
                    : "No sites match these filters."}
                {groupDone && remaining > 0 && (
                  <button onClick={() => filterQueue("pending", "")}>
                    Show {remaining} unreviewed
                  </button>
                )}
                <button
                  className="quiet push"
                  onClick={() => filterQueue("", "")}
                >
                  Clear filters
                </button>
              </>
            )}
          </div>
        </section>
      )}
      {comparing && (
        <SiteRuleComparison
          firms={data.firms}
          pages={pages}
          clues={clues}
          runId={runId}
          epoch={epoch}
          reviewed={reviewed}
          onInspect={setSelected}
          renderCitation={(doc) => <PageCitation doc={doc} sources={sources} />}
        />
      )}
      {tab === "Sites" &&
        rows
          .sort((a, b) => a.site.localeCompare(b.site))
          .map((firm) => {
            const docs = pages.get(firm.site) ?? [];
            return (
              <article
                key={firm.site}
                className="surface"
                aria-label={firm.site}
              >
                <div className="line wrap">
                  <strong>{firm.site}</strong>
                  <span className="push">
                    {passageLabels[passageGroup(firm)]}
                  </span>
                </div>
                <div className="line wrap">
                  {reviewed && (
                    <span className="pill">
                      {reviewed.has(firm.site)
                        ? "Review saved"
                        : "Not reviewed"}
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
                    Open research packet <ArrowUpRight size={13} />
                  </Link>
                </div>
                <div className="passages">
                  {(["for", "against"] as const).map((stance) => {
                    const matches = docs.flatMap((doc) =>
                      doc.mentions
                        .filter((m) => m.stance === stance)
                        .map((mention) => ({ doc, mention })),
                    );
                    return (
                      <div key={stance}>
                        <b>
                          {stance === "for"
                            ? "Possible support"
                            : "Contrary evidence"}
                        </b>
                        {matches.length === 0 && (
                          <p>Unknown · no matching passage</p>
                        )}
                        {matches.map(({ doc, mention }, i) => (
                          <div key={i}>
                            <button onClick={() => setSelected(doc)}>
                              <small>Matched “{mention.clue}”</small>“
                              {mention.excerpt}”
                              <small>
                                View saved page
                                {doc.title && doc.title !== doc.url
                                  ? " · " + doc.title
                                  : ""}
                              </small>
                            </button>
                            <PageCitation doc={doc} sources={sources} />
                          </div>
                        ))}
                      </div>
                    );
                  })}
                </div>
                {docs
                  .filter((doc) => !doc.mentions.length)
                  .map((doc) => (
                    <div key={doc.id}>
                      <button onClick={() => setSelected(doc)}>
                        No matching passage · View saved page
                        {doc.title && doc.title !== doc.url
                          ? " · " + doc.title
                          : ""}
                      </button>
                      <PageCitation doc={doc} sources={sources} />
                    </div>
                  ))}
              </article>
            );
          })}
      {tab === "Documents" &&
        data.documents.map((doc) => (
          <button
            className="surface"
            key={doc.id}
            onClick={() => setSelected(doc)}
          >
            #{doc.id} · {doc.title}
            <small>
              {doc.source} ·{" "}
              {doc.kind === "result" ? "search result only" : doc.kind} ·{" "}
              {doc.url}
            </small>
          </button>
        ))}
      {tab === "Company numbers" &&
        data.companies.map((c) => {
          const doc = byId.get(c.document);
          return (
            <button
              className="surface"
              key={c.number}
              disabled={!doc}
              onClick={() => setSelected(doc)}
            >
              {c.number} · {c.name} ·{" "}
              {c.basis === "register"
                ? "registry record"
                : "unverified number on page"}
              <small>
                {c.excerpt} · #{c.document}
              </small>
            </button>
          );
        })}
      {selected && (
        <DocumentDialog row={selected} close={() => setSelected(undefined)} />
      )}
    </section>
  );
}

function DocumentDialog({
  row,
  close,
}: {
  row: DocumentRow;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [detail, setDetail] = useState<DocumentDetail>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    let cancelled = false;
    call<DocumentDetail>("document", { id: row.id })
      .then((doc) => {
        if (cancelled) return;
        if (
          doc.id !== row.id ||
          doc.hash !== row.hash ||
          doc.source !== row.source ||
          doc.url !== row.url
        )
          setError(true);
        else setDetail(doc);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
      node.close();
    };
  }, [row]);
  return (
    <dialog
      className="document"
      ref={dialog}
      aria-labelledby="document-title"
      onClose={close}
    >
      <div className="line wrap">
        <h2 id="document-title">
          #{row.id} · {row.title}
        </h2>
        <button className="push" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </div>
      {error ? (
        <p role="alert">
          Could not verify this saved document. Close and reopen it to retry.
        </p>
      ) : !detail ? (
        <p role="status">Opening saved document…</p>
      ) : (
        <>
          <SourceLink url={detail.url} />
          <p>
            {detail.source} · {detail.origin} ·{" "}
            {detail.kind === "result" ? "search result only" : detail.kind} ·{" "}
            {detail.change}
          </p>
          <p>
            Source date · {detail.dated ?? "unknown"}{" "}
            {detail.dateBasis && "(" + detail.dateBasis + ")"}
          </p>
          <p>Observed · {detail.observed}</p>
          <small>Raw SHA-256 · {detail.hash}</small>
          {detail.mentions.map((m, i) => (
            <blockquote key={i}>
              <b>
                {m.stance === "for" ? "Possible support" : "Contrary evidence"}{" "}
                · {m.clue}
              </b>
              <p>“{m.excerpt}”</p>
            </blockquote>
          ))}
          <details>
            <summary>Source receipt</summary>
            <pre>{JSON.stringify(detail.receipt, null, 2)}</pre>
          </details>
          <details>
            <summary>Raw preview · up to 200,000 characters</summary>
            <pre>{detail.raw}</pre>
          </details>
          <h3>Saved text</h3>
          <pre>{detail.text}</pre>
        </>
      )}
    </dialog>
  );
}
