import { createHash } from "node:crypto";
import type { Store } from "../store";
import {
  collect,
  open,
  quote,
  readiness,
  type Collected,
  type Step,
} from "./collect";
import { checkReviewedPlan, checkRetry, startApproval } from "./approval";
import { mentions } from "./extract";
import { Budget, fixtureOrigin, Skip } from "./net";
import {
  hasRetryBudget,
  requestLimit,
  plan as schema,
  type Branch,
  type Company,
  type DocumentDetail,
  type DocumentRow,
  type Firm,
  type IngestEvent,
  type IngestRun,
  type IngestVersion,
  type Plan,
  type State,
} from "./plan";
const now = () => new Date().toISOString();
const json = JSON.stringify;
const hash = (v: string | Buffer) =>
  createHash("sha256").update(v).digest("hex");
export const active = ["running", "stepping"];
const documents = `create table if not exists ingest_documents(id integer primary key,run integer not null,source text not null,kind text not null,url text not null,title text not null,publisher text not null,dated text,basis text,observed text not null,change text not null,raw text not null references ingest_blobs,text text not null,text_hash text not null,origin text not null,receipt text not null,unique(run,source,url,kind),foreign key(run,source) references ingest_sources(run,source));`;
const ddl = `
create table if not exists ingest_versions(id integer primary key,name text not null,revision integer not null,config text not null,unique(name,revision));
create table if not exists ingest_runs(id integer primary key,version integer not null references ingest_versions,status text not null,epoch integer not null default 1,created text not null,nonce text not null unique);
create unique index if not exists ingest_exclusive on ingest_runs((1)) where status in ('running','stepping','paused');
create table if not exists ingest_sources(run integer not null references ingest_runs,source text not null,requests integer not null default 0,state text not null,primary key(run,source));
create table if not exists ingest_blobs(hash text primary key,body blob not null);
${documents}
create index if not exists ingest_url on ingest_documents(url,id);
create table if not exists ingest_companies(id integer primary key,document integer not null references ingest_documents,number text not null,name text not null,basis text not null,status text not null,sic text not null,region text not null,excerpt text not null,unique(document,number));
create table if not exists ingest_journal(id integer primary key,run integer not null references ingest_runs,source text,at text not null,label text not null,detail text not null);
create index if not exists ingest_journal_run on ingest_journal(run,id);
`;
// SQLite cannot widen a UNIQUE constraint in place. Preserve IDs used by citations.
function upgradeDocumentKeys(s: Store) {
  const old = s.one(
    "select 1 from sqlite_schema where name='ingest_documents' and sql like '%unique(run,source,url)%'",
  );
  if (!old) return;
  s.db.exec("pragma foreign_keys=off");
  try {
    s.tx(() => {
      s.db.exec(documents.replace("ingest_documents", "ingest_documents_next"));
      s.db.exec(`
        insert into ingest_documents_next select * from ingest_documents;
        drop table ingest_documents;
        alter table ingest_documents_next rename to ingest_documents;
      `);
      if (s.one("pragma foreign_key_check"))
        throw Error("Invalid evidence reference");
    });
  } finally {
    s.db.exec("pragma foreign_keys=on");
  }
}

function reopenMisses(state: State) {
  state.status = "open";
  state.issue = undefined;
  for (const { reason } of [...state.missed, ...(state.missedSearch ?? [])]) {
    // Older checkpoints lack a reason. Keep any gap we cannot attribute.
    if (!reason || !state.skipped[reason]) continue;
    state.skipped[reason]--;
    if (!state.skipped[reason]) delete state.skipped[reason];
  }
  state.queue.unshift(
    ...state.missed.map(({ url, depth }) => ({ url, depth })),
  );
  state.missed = [];
  state.retrySearch = state.missedSearch;
  state.missedSearch = undefined;
  return state;
}

export class Ingest {
  constructor(readonly s: Store) {
    upgradeDocumentKeys(s);
    // REPLACE fires the existing delete guards only with recursive triggers enabled.
    s.db.exec("pragma recursive_triggers=on");
    s.db.exec(ddl);
    for (const table of [
      "versions",
      "blobs",
      "documents",
      "companies",
      "journal",
    ])
      for (const op of ["update", "delete"])
        s.db.exec(
          "create trigger if not exists ingest_" +
            table +
            "_" +
            op +
            " before " +
            op +
            " on ingest_" +
            table +
            " begin select raise(abort,'Immutable history'); end",
        );
  }
  event(run: number, source: string | null, label: string, detail: unknown) {
    this.s.write(
      "insert into ingest_journal(run,source,at,label,detail) values(?,?,?,?,?)",
      run,
      source,
      now(),
      label,
      json(detail),
    );
  }
  versions(): IngestVersion[] {
    return this.s
      .many<{
        id: number;
        name: string;
        revision: number;
        config: string;
      }>("select * from ingest_versions order by id desc")
      .map((v) => ({ ...v, config: JSON.parse(v.config) }));
  }
  versionId(name: string, revision: number) {
    return this.s.one<{ id: number }>(
      "select id from ingest_versions where name=? and revision=?",
      name,
      revision,
    )?.id;
  }
  version(id: number): Plan {
    const v = this.s.one<{ config: string }>(
      "select config from ingest_versions where id=?",
      id,
    );
    if (!v) throw Error("Unknown version");
    return schema.parse(JSON.parse(v.config));
  }
  save(config: Plan, expected: number) {
    const d = schema.parse(config);
    return this.s.tx(() => {
      const last =
        this.s.one<{ r: number | null }>(
          "select max(revision) r from ingest_versions where name=?",
          d.name,
        )?.r ?? 0;
      if (expected !== last)
        throw Error(
          "A newer version exists. Reopen it or rename this workflow.",
        );
      d.revision = last + 1;
      return this.s.write(
        "insert into ingest_versions(name,revision,config) values(?,?,?)",
        d.name,
        d.revision,
        json(d),
      );
    });
  }
  branches(run: number): Branch[] {
    return this.s
      .many<{
        run: number;
        source: string;
        requests: number;
        state: string;
      }>("select * from ingest_sources where run=? order by rowid", run)
      .map((b) => ({ ...b, state: JSON.parse(b.state) }));
  }
  runs(id?: number): IngestRun[] {
    return this.s
      .many<
        Omit<IngestRun, "branches">
      >("select r.id,r.version,r.status,r.epoch,r.created,v.name,v.revision,(select count(*) from ingest_documents where run=r.id) documents from ingest_runs r join ingest_versions v on v.id=r.version " + (id === undefined ? "order by r.id desc limit 100" : "where r.id=?"), ...(id === undefined ? [] : [id]))
      .map((r) => ({ ...r, branches: this.branches(r.id) }));
  }
  run(id: number) {
    const r = this.s.one<{
      id: number;
      version: number;
      status: IngestRun["status"];
      epoch: number;
    }>("select id,version,status,epoch from ingest_runs where id=?", id);
    if (!r) throw Error("Unknown run");
    return r;
  }
  events(run: number, after: number) {
    return this.s.many<IngestEvent>(
      "select id,at,source,label,detail from ingest_journal where run=? and id>? order by id",
      run,
      after,
    );
  }
  start(
    version: number,
    allowed: string[],
    step: boolean,
    nonce: string,
    reviewed?: Plan,
  ) {
    const d = this.version(version);
    checkReviewedPlan(d, reviewed);
    const approval = startApproval(d, version, allowed, step);
    const again = this.s.one<{ id: number; version: number }>(
      "select id,version from ingest_runs where nonce=?",
      nonce,
    );
    if (again)
      return checkRetry(
        again,
        this.s.many<{ source: string | null; detail: string }>(
          "select source,detail from ingest_journal where run=? and label='Run started' order by id limit 2",
          again.id,
        ),
        approval,
      );
    const states = d.sources.map((s) => {
      const state = open(s);
      const missing = readiness(s);
      if (!allowed.includes(s.id)) state.status = "not allowed";
      else if (missing) {
        state.status = "disconnected";
        state.issue = missing;
      }
      return state;
    });
    if (!states.some((s) => s.status === "open"))
      throw Error("Allow at least one connected source");
    return this.s.tx(() => {
      if (
        this.s.one(
          "select id from ingest_runs where status in ('running','stepping','paused')",
        )
      )
        throw Error("Resume or stop the open run first");
      const run = this.s.write(
        "insert into ingest_runs(version,status,created,nonce) values(?,?,?,?)",
        version,
        step ? "stepping" : "running",
        now(),
        nonce,
      );
      d.sources.forEach((s, i) =>
        this.s.write(
          "insert into ingest_sources(run,source,state) values(?,?,?)",
          run,
          s.id,
          json(states[i]),
        ),
      );
      this.event(run, null, "Run started", approval);
      return run;
    });
  }
  control(
    id: number,
    action: "pause" | "resume" | "step" | "stop" | "retry",
    epoch: number,
  ) {
    this.s.tx(() => {
      const r = this.run(id);
      if (r.epoch !== epoch) throw Error("The run changed. Try again.");
      const from = {
        pause: active,
        resume: ["paused"],
        step: ["paused"],
        stop: [...active, "paused"],
        retry: ["partial", "failed"],
      }[action];
      if (!from.includes(r.status))
        throw Error("This run cannot " + action + " now");
      if (action === "retry") {
        if (
          this.s.one(
            "select id from ingest_runs where status in ('running','stepping','paused')",
          )
        )
          throw Error("Resume or stop the open run first");
        const d = this.version(r.version);
        let retried = 0;
        for (const b of this.branches(id)) {
          const source = d.sources.find((s) => s.id === b.source)!;
          const st = b.state;
          if (b.state.remote?.submitted) continue;
          const hasMisses = st.missed.length || st.missedSearch?.length;
          if (
            st.status !== "failed" &&
            st.status !== "disconnected" &&
            !hasMisses
          )
            continue;
          if (readiness(source)) continue;
          if (source.kind === "website" || source.kind === "search") {
            if (!hasRetryBudget(d, source, b)) continue;
            const fresh = hasMisses
              ? reopenMisses(st)
              : { ...open(source), done: st.done };
            this.put(id, b.source, fresh);
          } else {
            this.s.write(
              "update ingest_sources set state=?,requests=0 where run=? and source=?",
              json({ ...open(source), done: st.done }),
              id,
              b.source,
            );
          }
          retried++;
        }
        if (!retried)
          throw Error("Nothing here can be retried safely. Start a new run.");
      }
      const status = {
        pause: "paused",
        resume: "running",
        step: "stepping",
        stop: "stopped",
        retry: "running",
      }[action];
      this.s.write(
        "update ingest_runs set status=?,epoch=epoch+1 where id=?",
        status,
        id,
      );
      this.event(
        id,
        null,
        {
          pause: "Paused",
          resume: "Resumed",
          step: "Step",
          stop: "Stopped",
          retry: "Retrying failed sources",
        }[action],
        {},
      );
    });
  }
  // The operator's limit covers every paid request this workspace has made.
  private reservePaid(run: number, source: string, limit: number) {
    this.s.tx(() => {
      const { used } = this.s.one<{ used: number }>(
        `select coalesce(sum(s.requests),0) used from ingest_sources s
        join ingest_runs r on r.id=s.run join ingest_versions v on v.id=r.version,
        json_each(v.config,'$.sources') c
        where json_extract(c.value,'$.id')=s.source and json_extract(c.value,'$.account')=1`,
      )!;
      if (used >= Number(process.env.STUDIO_CONTEXT_DEV_CALLS || 0))
        throw new Budget("Paid call limit reached");
      this.reserve(run, source, limit);
    });
  }
  reserve(run: number, source: string, limit: number) {
    const changed = this.s.db
      .prepare(
        `update ingest_sources set requests=requests+1
        where run=? and source=? and requests<? and json_extract(state,'$.status')='open'
        and exists (select 1 from ingest_runs where id=ingest_sources.run and status in ('running','stepping'))
        and exists (select 1 from ingest_journal j, json_each(j.detail,'$.allowed') g
          where j.run=ingest_sources.run and j.label='Run started' and g.value=ingest_sources.source)`,
      )
      .run(run, source, limit).changes;
    if (!Number(changed)) throw new Budget("Request limit reached");
  }
  put(run: number, source: string, state: State) {
    this.s.write(
      "update ingest_sources set state=? where run=? and source=?",
      json(state),
      run,
      source,
    );
  }
  commit(run: number, epoch: number, source: string, step: Step) {
    return this.s.tx(() => {
      const r = this.run(run);
      if (r.epoch !== epoch || !active.includes(r.status)) return false;
      this.put(run, source, step.state);
      let saved = 0;
      for (const d of step.documents)
        saved += Number(this.document(run, source, d));
      this.event(run, source, step.label, {
        ...step.detail,
        saved,
        issue: step.state.issue,
      });
      return true;
    });
  }
  document(run: number, source: string, d: Collected & { fixture?: true }) {
    const raw = hash(d.raw),
      text = hash(d.text);
    if (
      this.s.one(
        "select id from ingest_documents where run=? and source=? and url=? and kind=?",
        run,
        source,
        d.url,
        d.kind,
      )
    )
      return false;
    const prior = this.s.one<{ text_hash: string }>(
      "select text_hash from ingest_documents where url=? and kind=? and run<>? order by id desc limit 1",
      d.url,
      d.kind,
      run,
    );
    this.s.write(
      "insert into ingest_blobs values(?,?) on conflict(hash) do nothing",
      raw,
      d.raw,
    );
    const id = this.s.write(
      "insert into ingest_documents(run,source,kind,url,title,publisher,dated,basis,observed,change,raw,text,text_hash,origin,receipt) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      run,
      source,
      d.kind,
      d.url,
      d.title,
      d.publisher,
      d.dated,
      d.dateBasis,
      now(),
      !prior ? "new" : prior.text_hash === text ? "unchanged" : "changed",
      raw,
      d.text,
      text,
      d.fixture || fixtureOrigin() ? "fixture" : "live",
      json(d.receipt),
    );
    for (const c of d.companies)
      this.s.write(
        "insert into ingest_companies(document,number,name,basis,status,sic,region,excerpt) values(?,?,?,?,?,?,?,?) on conflict(document,number) do nothing",
        id,
        c.number,
        c.name,
        c.basis,
        c.status,
        c.sic,
        c.region,
        c.excerpt,
      );
    return true;
  }
  settle(run: number, epoch: number) {
    this.s.tx(() => {
      const r = this.run(run);
      if (r.epoch !== epoch || !active.includes(r.status)) return;
      const states = this.branches(run).map((b) => b.state.status);
      const status = states.includes("open")
        ? "paused"
        : states.every((v) => v === "complete")
          ? "complete"
          : states.some((v) => v === "complete" || v === "limited")
            ? "partial"
            : "failed";
      this.s.write(
        "update ingest_runs set status=?,epoch=epoch+1 where id=?",
        status,
        run,
      );
      if (status !== "paused")
        this.event(run, null, "Run " + status, { sources: states });
    });
  }
  async drive(run: number, signal: AbortSignal) {
    const { epoch, version, status } = this.run(run);
    const d = this.version(version);
    const live = () => {
      const r = this.run(run);
      return !signal.aborted && r.epoch === epoch && active.includes(r.status);
    };
    // Sources run side by side. One that fails settles alone and cannot stop the others.
    await Promise.all(
      this.branches(run)
        .filter((b) => b.state.status === "open")
        .map(async (b) => {
          const source = d.sources.find((s) => s.id === b.source)!;
          let state = b.state;
          while (state.status === "open" && live()) {
            let step: Step;
            try {
              step = await collect(source, state, {
                plan: d,
                signal,
                reserve: () => {
                  const limit = requestLimit(d, source);
                  if (source.kind === "search" && source.account)
                    this.reservePaid(run, source.id, limit);
                  else this.reserve(run, source.id, limit);
                },
                checkpoint: (v) => this.put(run, source.id, v),
              });
            } catch {
              if (!live()) return;
              step = {
                state: {
                  ...state,
                  status: "failed",
                  issue: "Unexpected response",
                },
                documents: [],
                label: "Source failed",
                detail: {},
              };
            }
            if (!this.commit(run, epoch, source.id, step)) return;
            state = step.state;
            if (status === "stepping") return;
          }
        }),
    );
    this.settle(run, epoch);
  }
  async preview(config: Plan, allowed: string[]) {
    const d = schema.parse(config);
    const signal = AbortSignal.timeout(60000);
    return Promise.all(
      d.sources
        .filter((s) => allowed.includes(s.id))
        .map(async (s) => {
          const missing = readiness(s);
          if (missing) return { source: s.id, issue: missing, rows: [] };
          let calls = 0;
          const c = {
            plan: d,
            signal,
            reserve: () => {
              if (++calls > 6) throw new Budget("Preview limit");
            },
            checkpoint: () => {},
          };
          try {
            if (s.kind === "monid") {
              const cost = await quote(s, c);
              return {
                source: s.id,
                issue:
                  "Costs up to $" +
                  cost +
                  " per run. Your limit is $" +
                  s.maxUsd,
                rows: [],
              };
            }
            const step = await collect(
              s.kind === "registry"
                ? { ...s, records: Math.min(5, s.records) }
                : s,
              open(s),
              c,
            );
            return {
              source: s.id,
              issue:
                step.state.status === "failed" ? step.state.issue : undefined,
              rows:
                s.kind === "search"
                  ? (step.state.results ?? [])
                      .slice(0, 5)
                      .map((r) => ({ title: r.title, url: r.url }))
                  : step.documents
                      .slice(0, 5)
                      .map((r) => ({ title: r.title, url: r.url })),
            };
          } catch (e) {
            return {
              source: s.id,
              issue:
                e instanceof Skip || e instanceof Budget
                  ? e.message
                  : "Preview timed out",
              rows: [],
            };
          }
        }),
    );
  }
  documents(run: number): DocumentRow[] {
    const d = this.version(this.run(run).version);
    return this.s
      .many<
        Omit<DocumentRow, "mentions"> & { text: string }
      >("select id,source,kind,url,title,publisher,dated,basis dateBasis,observed,change,raw hash,origin,text from ingest_documents where run=? order by id", run)
      .map(({ text, ...r }) => ({
        ...r,
        mentions: mentions(text, d.brief.clues, d.brief.against),
      }));
  }
  detail(id: number): DocumentDetail {
    const r = this.s.one<
      Omit<DocumentRow, "mentions"> & {
        text: string;
        run: number;
        receipt: string;
        body: Uint8Array;
      }
    >(
      "select d.id,run,source,kind,url,title,publisher,dated,basis dateBasis,observed,change,raw hash,origin,text,receipt,b.body from ingest_documents d join ingest_blobs b on b.hash=d.raw where d.id=?",
      id,
    );
    if (!r) throw Error("Unknown document");
    const { body, run, receipt, ...rest } = r;
    const d = this.version(this.run(run).version);
    return {
      ...rest,
      receipt: JSON.parse(receipt),
      raw: Buffer.from(body).toString("utf8").slice(0, 200000),
      mentions: mentions(r.text, d.brief.clues, d.brief.against),
    };
  }
  companies(run: number): Company[] {
    const rows = this.s.many<Company>(
      "select c.number,c.name,c.basis,c.status,c.sic,c.region,c.excerpt,d.url,d.observed,d.id document from ingest_companies c join ingest_documents d on d.id=c.document where d.run=? order by c.basis desc,c.id",
      run,
    );
    return rows;
  }
  site = (url: string) => new URL(url).hostname.replace(/^www\./, "");
  firms(run: number): Firm[] {
    const rows = this.documents(run);
    const map = new Map<string, Firm>();
    for (const d of rows) {
      if (d.kind !== "page") continue;
      const site = this.site(d.url);
      const firm =
        map.get(site) ??
        ({
          site,
          documents: 0,
          numbers: [],
          support: [],
          against: [],
        } satisfies Firm);
      firm.documents++;
      for (const c of this.s.many<{ number: string }>(
        "select number from ingest_companies where document=?",
        d.id,
      ))
        if (!firm.numbers.includes(c.number)) firm.numbers.push(c.number);
      for (const m of d.mentions) {
        const finding = {
          ...m,
          document: d.id,
          url: d.url,
          title: d.title,
        };
        (m.stance === "for" ? firm.support : firm.against).push(finding);
      }
      map.set(site, firm);
    }
    return [...map.values()].sort((a, b) => a.site.localeCompare(b.site));
  }
}
