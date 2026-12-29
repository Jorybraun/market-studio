import { createHash } from "node:crypto";
import type { Queryable } from "../db/sql";
import { postgresQueryable } from "../db/postgres";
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
import { active } from "./store";
const now = () => new Date().toISOString();
const json = JSON.stringify;
const hash = (v: string | Buffer) =>
  createHash("sha256").update(v).digest("hex");

function reopenMisses(state: State) {
  state.status = "open";
  state.issue = undefined;
  for (const { reason } of [...state.missed, ...(state.missedSearch ?? [])]) {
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

export class HostedIngest {
  constructor(readonly s: Queryable = postgresQueryable) {}
  async event(
    run: number,
    source: string | null,
    label: string,
    detail: unknown,
  ) {
    await this.s.write(
      "insert into ingest_journal(run,source,at,label,detail) values(?,?,?,?,?)",
      run,
      source,
      now(),
      label,
      json(detail),
    );
  }
  async versions(): Promise<IngestVersion[]> {
    return (
      await this.s.many<{
        id: number;
        name: string;
        revision: number;
        config: string;
      }>("select * from ingest_versions order by id desc")
    ).map((v) => ({ ...v, config: JSON.parse(v.config) }));
  }
  async versionId(name: string, revision: number) {
    return (
      await this.s.one<{ id: number }>(
        "select id from ingest_versions where name=? and revision=?",
        name,
        revision,
      )
    )?.id;
  }
  async version(id: number): Promise<Plan> {
    const v = await this.s.one<{ config: string }>(
      "select config from ingest_versions where id=?",
      id,
    );
    if (!v) throw Error("Unknown version");
    return schema.parse(JSON.parse(v.config));
  }
  async save(config: Plan, expected: number) {
    const d = schema.parse(config);
    return await this.s.tx(async () => {
      const last =
        (
          await this.s.one<{ r: number | null }>(
            "select max(revision) r from ingest_versions where name=?",
            d.name,
          )
        )?.r ?? 0;
      if (expected !== last)
        throw Error(
          "A newer version exists. Reopen it or rename this workflow.",
        );
      d.revision = last + 1;
      return await this.s.write(
        "insert into ingest_versions(name,revision,config) values(?,?,?)",
        d.name,
        d.revision,
        json(d),
      );
    });
  }
  async branches(run: number): Promise<Branch[]> {
    return (
      await this.s.many<{
        run: number;
        source: string;
        requests: number;
        state: string;
      }>("select * from ingest_sources where run=? order by run, source", run)
    ).map((b) => ({ ...b, state: JSON.parse(b.state) }));
  }
  async runs(id?: number): Promise<IngestRun[]> {
    const rows = await this.s.many<Omit<IngestRun, "branches">>(
      "select r.id,r.version,r.status,r.epoch,r.created,v.name,v.revision,(select count(*) from ingest_documents where run=r.id) documents from ingest_runs r join ingest_versions v on v.id=r.version " +
        (id === undefined ? "order by r.id desc limit 100" : "where r.id=?"),
      ...(id === undefined ? [] : [id]),
    );
    return Promise.all(
      rows.map(async (r) => ({ ...r, branches: await this.branches(r.id) })),
    );
  }
  async run(id: number) {
    const r = await this.s.one<{
      id: number;
      version: number;
      status: IngestRun["status"];
      epoch: number;
    }>("select id,version,status,epoch from ingest_runs where id=?", id);
    if (!r) throw Error("Unknown run");
    return r;
  }
  async events(run: number, after: number) {
    return await this.s.many<IngestEvent>(
      "select id,at,source,label,detail from ingest_journal where run=? and id>? order by id",
      run,
      after,
    );
  }
  async start(
    version: number,
    allowed: string[],
    step: boolean,
    nonce: string,
    reviewed?: Plan,
  ) {
    const d = await this.version(version);
    checkReviewedPlan(d, reviewed);
    const approval = startApproval(d, version, allowed, step);
    const again = await this.s.one<{ id: number; version: number }>(
      "select id,version from ingest_runs where nonce=?",
      nonce,
    );
    if (again)
      return checkRetry(
        again,
        await this.s.many<{ source: string | null; detail: string }>(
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
    return await this.s.tx(async () => {
      if (
        await this.s.one(
          "select id from ingest_runs where status in ('running','stepping','paused')",
        )
      )
        throw Error("Resume or stop the open run first");
      const run = await this.s.write(
        "insert into ingest_runs(version,status,created,nonce) values(?,?,?,?)",
        version,
        step ? "stepping" : "running",
        now(),
        nonce,
      );
      for (const [i, s] of d.sources.entries())
        await this.s.write(
          "insert into ingest_sources(run,source,state) values(?,?,?)",
          run,
          s.id,
          json(states[i]),
        );
      await this.event(run, null, "Run started", approval);
      return run;
    });
  }
  async control(
    id: number,
    action: "pause" | "resume" | "step" | "stop" | "retry",
    epoch: number,
  ) {
    await this.s.tx(async () => {
      const r = await this.run(id);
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
          await this.s.one(
            "select id from ingest_runs where status in ('running','stepping','paused')",
          )
        )
          throw Error("Resume or stop the open run first");
        const d = await this.version(r.version);
        let retried = 0;
        for (const b of await this.branches(id)) {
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
            await this.put(id, b.source, fresh);
          } else {
            await this.s.write(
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
      await this.s.write(
        "update ingest_runs set status=?,epoch=epoch+1 where id=?",
        status,
        id,
      );
      await this.event(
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
  private async reservePaid(run: number, source: string, limit: number) {
    await this.s.tx(async () => {
      const row = await this.s.one<{ used: number }>(
        `select coalesce(sum(s.requests),0) used from ingest_sources s
        join ingest_runs r on r.id=s.run join ingest_versions v on v.id=r.version
        cross join jsonb_array_elements((v.config)::jsonb -> 'sources') c(value)
        where (c.value ->> 'id')=s.source and (c.value ->> 'account') in ('true','1')`,
      )!;
      if ((row?.used ?? 0) >= Number(process.env.STUDIO_CONTEXT_DEV_CALLS || 0))
        throw new Budget("Paid call limit reached");
      await this.reserve(run, source, limit);
    });
  }
  async reserve(run: number, source: string, limit: number) {
    const changed = await this.s.run(
      `update ingest_sources set requests=requests+1
        where run=? and source=? and requests<? and ((state)::jsonb ->> 'status')='open'
        and exists (select 1 from ingest_runs where id=ingest_sources.run and status in ('running','stepping'))
        and exists (select 1 from ingest_journal j, jsonb_array_elements_text((j.detail)::jsonb -> 'allowed') g
          where j.run=ingest_sources.run and j.label='Run started' and g=ingest_sources.source)`,
      run,
      source,
      limit,
    );
    if (!Number(changed)) throw new Budget("Request limit reached");
  }
  async put(run: number, source: string, state: State) {
    await this.s.write(
      "update ingest_sources set state=? where run=? and source=?",
      json(state),
      run,
      source,
    );
  }
  async commit(run: number, epoch: number, source: string, step: Step) {
    return await this.s.tx(async () => {
      const r = await this.run(run);
      if (r.epoch !== epoch || !active.includes(r.status)) return false;
      await this.put(run, source, step.state);
      let saved = 0;
      for (const d of step.documents)
        saved += Number(await this.document(run, source, d));
      await this.event(run, source, step.label, {
        ...step.detail,
        saved,
        issue: step.state.issue,
      });
      return true;
    });
  }
  async document(run: number, source: string, d: Collected) {
    const raw = hash(d.raw),
      text = hash(d.text);
    if (
      await this.s.one(
        "select id from ingest_documents where run=? and source=? and url=? and kind=?",
        run,
        source,
        d.url,
        d.kind,
      )
    )
      return false;
    const prior = await this.s.one<{ text_hash: string }>(
      "select text_hash from ingest_documents where url=? and kind=? and run<>? order by id desc limit 1",
      d.url,
      d.kind,
      run,
    );
    await this.s.write(
      "insert into ingest_blobs(hash,body) values(?,?) on conflict (tenant_id, hash) do nothing",
      raw,
      d.raw,
    );
    const id = await this.s.write(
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
      fixtureOrigin() ? "fixture" : "live",
      json(d.receipt),
    );
    for (const c of d.companies)
      await this.s.write(
        "insert into ingest_companies(document,number,name,basis,status,sic,region,excerpt) values(?,?,?,?,?,?,?,?) on conflict (tenant_id, document, number) do nothing",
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
  async settle(run: number, epoch: number) {
    await this.s.tx(async () => {
      const r = await this.run(run);
      if (r.epoch !== epoch || !active.includes(r.status)) return;
      const states = (await this.branches(run)).map((b) => b.state.status);
      const status = states.includes("open")
        ? "paused"
        : states.every((v) => v === "complete")
          ? "complete"
          : states.some((v) => v === "complete" || v === "limited")
            ? "partial"
            : "failed";
      await this.s.write(
        "update ingest_runs set status=?,epoch=epoch+1 where id=?",
        status,
        run,
      );
      if (status !== "paused")
        await this.event(run, null, "Run " + status, { sources: states });
    });
  }
  async drive(run: number, signal: AbortSignal) {
    const { epoch, version, status } = await this.run(run);
    const d = await this.version(version);
    const live = async () => {
      const r = await this.run(run);
      return !signal.aborted && r.epoch === epoch && active.includes(r.status);
    };
    // Sources run side by side. One that fails settles alone and cannot stop the others.
    await Promise.all(
      (await this.branches(run))
        .filter((b) => b.state.status === "open")
        .map(async (b) => {
          const source = d.sources.find((s) => s.id === b.source)!;
          let state = b.state;
          while (state.status === "open" && (await live())) {
            let step: Step;
            try {
              step = await collect(source, state, {
                plan: d,
                signal,
                reserve: async () => {
                  const limit = requestLimit(d, source);
                  if (source.kind === "search" && source.account)
                    await this.reservePaid(run, source.id, limit);
                  else await this.reserve(run, source.id, limit);
                },
                checkpoint: (v) => this.put(run, source.id, v),
              });
            } catch {
              if (!(await live())) return;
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
            if (!(await this.commit(run, epoch, source.id, step))) return;
            state = step.state;
            if (status === "stepping") return;
          }
        }),
    );
    await this.settle(run, epoch);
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
  async documents(run: number): Promise<DocumentRow[]> {
    const d = await this.version((await this.run(run)).version);
    return (
      await this.s.many<Omit<DocumentRow, "mentions"> & { text: string }>(
        'select id,source,kind,url,title,publisher,dated,basis as "dateBasis",observed,change,raw hash,origin,text from ingest_documents where run=? order by id',
        run,
      )
    ).map(({ text, ...r }) => ({
      ...r,
      mentions: mentions(text, d.brief.clues, d.brief.against),
    }));
  }
  async detail(id: number): Promise<DocumentDetail> {
    const r = await this.s.one<
      Omit<DocumentRow, "mentions"> & {
        text: string;
        run: number;
        receipt: string;
        body: Uint8Array;
      }
    >(
      'select d.id,run,source,kind,url,title,publisher,dated,basis as "dateBasis",observed,change,raw hash,origin,text,receipt,b.body from ingest_documents d join ingest_blobs b on b.hash=d.raw where d.id=?',
      id,
    );
    if (!r) throw Error("Unknown document");
    const { body, run, receipt, ...rest } = r;
    const d = await this.version((await this.run(run)).version);
    return {
      ...rest,
      receipt: JSON.parse(receipt),
      raw: Buffer.from(body).toString("utf8").slice(0, 200000),
      mentions: mentions(r.text, d.brief.clues, d.brief.against),
    };
  }
  async companies(run: number): Promise<Company[]> {
    const rows = await this.s.many<Company>(
      "select c.number,c.name,c.basis,c.status,c.sic,c.region,c.excerpt,d.url,d.observed,d.id document from ingest_companies c join ingest_documents d on d.id=c.document where d.run=? order by c.basis desc,c.id",
      run,
    );
    return rows;
  }
  site = (url: string) => new URL(url).hostname.replace(/^www\./, "");
  async firms(run: number): Promise<Firm[]> {
    const rows = await this.documents(run);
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
      for (const c of await this.s.many<{ number: string }>(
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
