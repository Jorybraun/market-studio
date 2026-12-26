import { matches, type Filter } from "./contracts";
export type { Filter } from "./contracts";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { createHash } from "node:crypto";
import {
  definition,
  classify,
  type Definition,
  type Row,
  type Result,
} from "./contracts";
import { readCSV, search } from "./source";

type Batch = {
  cutoff?: number;
  sector: string;
  cursor: number;
  total?: number;
  state: "open" | "complete" | "failed" | "limited";
  issue?: string;
};
type Job = {
  created: string;
  id: number;
  version: number;
  dest: string;
  status: string;
  plan: string;
  epoch: number;
};
export type Run = Omit<Job, "plan"> & {
  name: string;
  revision: number;
  plan: Batch[];
  pages: number;
  rows: number;
  uniqueCount: number;
};
export type Version = {
  id: number;
  name: string;
  revision: number;
  config: Definition;
};
export type Evidence = Result & {
  id: number;
  run: number;
  sector: string;
  position: number;
  original: unknown;
  at: string;
  first: string;
  review?: string;
  attempt?: number;
};
export type Event = { id: number; at: string; label: string; detail: string };
export const accepted = ["new", "updated", "unchanged"];
const now = () => new Date().toISOString();
const json = JSON.stringify;
const digest = (v: unknown) =>
  createHash("sha256").update(json(v)).digest("hex");
const active = ["running", "stepping"];
const init = `
pragma foreign_keys=on;
pragma journal_mode=WAL;
pragma busy_timeout=3000;
create table if not exists versions(id integer primary key,name text,revision integer,config text,unique(name,revision));
create table if not exists runs(id integer primary key,version integer references versions,dest text,status text,plan text,epoch integer default 1,created text,nonce text unique);
create unique index if not exists exclusive_run on runs((1)) where status in ('running','stepping','paused','blocked');
create table if not exists inputs(run integer references runs,position integer,raw text,normalized text,primary key(run,position));
create table if not exists pages(run integer references runs,sector text,cursor integer,at text,signature text,hash text,total integer,primary key(run,sector,cursor));
create table if not exists journal(id integer primary key,run integer references runs,at text,label text,detail text);
create index if not exists by_run on journal(run,id);
create table if not exists observations(id integer primary key,run integer references runs,sector text,position integer,at text,key text,decision text,record text,original text,unique(run,sector,position));
create index if not exists evidence_key on observations(key,run);
create table if not exists accounts(key text primary key,first text,business text,last integer references observations);
create table if not exists members(run integer references runs,key text references accounts,observation integer references observations,primary key(run,key));
create table if not exists snapshots(run integer references runs,key text references accounts,observation integer references observations,primary key(run,key));
create table if not exists reviews(observation integer primary key references observations,note text,at text,attempt integer references runs);
pragma user_version=1;`;
export class Store {
  db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(init);
    for (const table of [
      "versions",
      "inputs",
      "pages",
      "observations",
      "journal",
      "members",
      "snapshots",
      "reviews",
    ]) {
      for (const op of ["update", "delete"])
        this.db.exec(
          "create trigger if not exists immutable_" +
            table +
            op +
            " before " +
            op +
            " on " +
            table +
            " begin select raise(abort,'Immutable history'); end",
        );
    }
  }
  one<T>(sql: string, ...values: SQLInputValue[]) {
    return this.db.prepare(sql).get(...values) as T | undefined;
  }
  many<T>(sql: string, ...values: SQLInputValue[]) {
    return this.db.prepare(sql).all(...values) as T[];
  }
  write(sql: string, ...values: SQLInputValue[]) {
    return Number(this.db.prepare(sql).run(...values).lastInsertRowid);
  }
  tx<T>(fn: () => T) {
    this.db.exec("begin immediate");
    try {
      const v = fn();
      this.db.exec("commit");
      return v;
    } catch (e) {
      this.db.exec("rollback");
      throw e;
    }
  }
  event(run: number, label: string, detail: unknown) {
    this.write(
      "insert into journal(run,at,label,detail) values(?,?,?,?)",
      run,
      now(),
      label,
      json(detail),
    );
  }
  versions() {
    return this.many<Omit<Version, "config"> & { config: string }>(
      "select * from versions order by id desc",
    ).map((v) => ({ ...v, config: JSON.parse(v.config) as Definition }));
  }
  version(id: number) {
    const v = this.one<{ config: string }>(
      "select config from versions where id=?",
      id,
    );
    if (!v) throw Error("Unknown version");
    return definition.parse(JSON.parse(v.config));
  }
  save(config: Definition, expected: number) {
    const d = definition.parse(config);
    return this.tx(() => {
      const last =
        this.one<{ revision: number }>(
          "select max(revision) revision from versions where name=?",
          d.name,
        )?.revision ?? 0;
      if (expected !== last)
        throw Error(
          "Version conflict. Reopen the latest revision or rename this workflow.",
        );
      d.card.revision = d.card.child.revision = last + 1;
      d.market.mapping.revision = last + 1;
      return this.write(
        "insert into versions(name,revision,config) values(?,?,?)",
        d.name,
        last + 1,
        json(d),
      );
    });
  }
  history() {
    return this.many<Omit<Run, "plan"> & { plan: string }>(
      `select r.id,r.version,r.dest,r.status,r.epoch,r.created,r.plan,v.name,v.revision,
 (select count(*) from pages where run=r.id) pages,(select count(*) from observations where run=r.id) rows,
 (select count(*) from members where run=r.id) uniqueCount from runs r join versions v on v.id=r.version order by r.id desc`,
    ).map((r) => ({ ...r, plan: JSON.parse(r.plan) as Batch[] }));
  }
  events(id: number, after = 0) {
    return this.many<Event>(
      "select id,at,label,detail from journal where run=? and id>? order by id",
      id,
      after,
    );
  }
  job(id: number) {
    const r = this.one<Job>("select * from runs where id=?", id);
    if (!r) throw Error("Unknown run");
    return r;
  }
  private csvCutoff(reuse?: number): number {
    if (!reuse) return Date.now();
    const job = this.job(reuse);
    return JSON.parse(job.plan)[0].cutoff ?? Date.parse(job.created);
  }
  retained(reuse: number) {
    const rows = this.many<{ raw: string }>(
      "select raw from inputs where run=? order by position",
      reuse,
    );
    if (!rows.length) throw Error("No retained CSV");
    const fields = Object.keys(JSON.parse(rows[0].raw));
    const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"';
    return [
      fields.join(","),
      ...rows.map((r) => {
        const v = JSON.parse(r.raw);
        return fields.map((k) => quote(v[k])).join(",");
      }),
    ].join("\n");
  }

  async preview(d: Definition, text: string, grant: boolean, reuse?: number) {
    d = definition.parse(d);
    const m = d.market;
    const pages = [];
    if (m.source === "csv") {
      const file = readCSV(reuse ? this.retained(reuse) : text, m);
      pages.push({
        rows: file.rows.slice(0, 25),
        total: file.rows.length,
        params: "CSV · " + file.mapping,
      });
    } else {
      for (const code of m.sic)
        pages.push(
          await search(
            m,
            code,
            0,
            Math.floor(25 / m.sic.length),
            d.card.limits.attempts,
            grant,
          ),
        );
    }
    const cutoff = m.source === "csv" ? this.csvCutoff(reuse) : undefined;
    const seen = new Map<string, string>();
    return pages.map(({ rows, total, params }) => ({
      total,
      params,
      results: rows.map((row) => {
        const res = classify(
          row,
          d,
          (key) => ({
            prior: this.one<{ business: string }>(
              "select business from accounts where key=?",
              key,
            )?.business,
            seen: seen.get(key),
          }),
          cutoff,
        );
        if (accepted.includes(res.decision)) seen.set(res.key, res.business);
        return res;
      }),
    }));
  }
  start(
    version: number,
    text: string,
    grant: boolean,
    step: boolean,
    nonce: string,
    reuse?: number,
    correction?: { observation: number; note: string },
  ) {
    const existing = this.one<{ id: number }>(
      "select id from runs where nonce=?",
      nonce,
    );
    if (existing) return existing.id;
    const d = this.version(version),
      m = d.market;
    if (m.source === "registry" && (!process.env.COMPANIES_HOUSE_KEY || !grant))
      throw Error("Connect Companies House and allow this read");
    let input: ReturnType<typeof readCSV> | undefined;
    if (m.source === "csv") {
      if (reuse) text = this.retained(reuse);
      input = readCSV(text, m);
    }
    return this.tx(() => {
      if (correction) {
        if (!input || input.rows.length !== 1 || reuse)
          throw Error("Supply exactly one corrected CSV record");
        if (
          !this.one(
            "select o.id from observations o join runs r on r.id=o.run where o.id=? and o.decision='unresolved' and r.version=?",
            correction.observation,
            version,
          )
        )
          throw Error("Review must use the original workflow revision");
        if (
          this.one(
            "select * from reviews where observation=?",
            correction.observation,
          )
        )
          throw Error("Review already recorded");
      }
      if (
        this.one(
          "select id from runs where status in ('running','stepping','paused','blocked')",
        )
      )
        throw Error("Resume or stop the open run first");
      const plan = (input ? ["CSV"] : [...m.sic].sort()).map((sector) => ({
        sector,
        cursor: 0,
        state: "open",
        total: input?.rows.length,
        cutoff: input ? this.csvCutoff(reuse) : undefined,
      }));
      const run = this.write(
        "insert into runs(version,dest,status,plan,created,nonce) values(?,?,?,?,?,?)",
        version,
        m.destination,
        step ? "stepping" : "running",
        json(plan),
        now(),
        nonce,
      );
      if (input) {
        const insert = this.db.prepare("insert into inputs values(?,?,?,?)");
        input.rows.forEach((row, i) =>
          insert.run(run, i, json(input!.original[i]), json(row)),
        );
      }
      if (correction)
        this.write(
          "insert into reviews values(?,?,?,?)",
          correction.observation,
          correction.note,
          now(),
          run,
        );
      this.event(run, "Market pinned", {
        correctedObservation: correction?.observation,
        version,
        market: m,
        mapping: input?.mapping,
        sourceHash: input && digest(input.original),
        reused: reuse,
        grant: m.source === "registry" && grant,
        paidCalls: 0,
      });
      return run;
    });
  }
  publish(j: Job, status: string) {
    const prior = this.one<{ id: number }>(
      "select id from runs where dest=? and id<? and status in ('complete','partial','stopped') order by id desc",
      j.dest,
      j.id,
    );
    if (prior)
      this.write(
        `insert into snapshots
         select ?,s.key,s.observation from snapshots s
         join observations old on old.id=s.observation
         left join members m on m.run=? and m.key=s.key
         left join observations fresh on fresh.id=m.observation
         where s.run=? and (m.key is null or
           julianday(json_extract(old.record,'$.row.observed_at')) >
           julianday(json_extract(fresh.record,'$.row.observed_at')))`,
        j.id,
        j.id,
        prior.id,
      );
    this.write(
      "insert into snapshots select run,key,observation from members where run=? on conflict(run,key) do nothing",
      j.id,
    );
    this.write(
      "update runs set status=?,epoch=epoch+1 where id=?",
      status,
      j.id,
    );
    this.event(j.id, "List saved · " + status, {
      destination: j.dest,
      previous: prior?.id,
      ...this.one<{ companies: number }>(
        "select count(*) companies from snapshots where run=?",
        j.id,
      ),
    });
  }
  control(
    id: number,
    action: "pause" | "resume" | "step" | "stop" | "retry",
    epoch: number,
    grant: boolean,
  ) {
    this.tx(() => {
      const j = this.job(id);
      if (
        j.epoch !== epoch &&
        !(active.includes(j.status) && ["pause", "stop"].includes(action))
      )
        throw Error("Run changed. Refresh first.");
      if (![...active, "paused", "blocked"].includes(j.status))
        throw Error("Run already closed");
      if (action === "stop") return this.publish(j, "stopped");
      if (
        (action === "pause" && !active.includes(j.status)) ||
        (action === "retry" && j.status !== "blocked") ||
        (["step", "resume"].includes(action) && j.status !== "paused")
      )
        throw Error("Invalid transition");
      const plan: Batch[] = JSON.parse(j.plan);
      if (
        action !== "pause" &&
        this.version(j.version).market.source === "registry" &&
        !grant
      )
        throw Error("Allow registry read first");
      if (action === "retry")
        for (const batch of plan)
          if (batch.state === "failed") {
            batch.state = "open";
            delete batch.issue;
          }
      const status =
        action === "pause"
          ? "paused"
          : action === "step"
            ? "stepping"
            : "running";
      this.write(
        "update runs set plan=?,status=?,epoch=epoch+1 where id=?",
        json(plan),
        status,
        id,
      );
      this.event(id, action, { status });
    });
  }
  async advance(id: number) {
    const j = this.job(id);
    if (!active.includes(j.status)) return;
    const d = this.version(j.version),
      plan: Batch[] = JSON.parse(j.plan),
      batch = plan.find((b) => b.state === "open")!;
    const { sector, cursor } = batch,
      size =
        sector === "CSV"
          ? d.card.limits.pageRows
          : Math.min(1000 - cursor, d.card.limits.pageRows),
      start = Date.now();
    const valid = () => this.job(id).epoch === j.epoch;
    let page:
      | {
          rows: Row[];
          original: unknown[];
          total: number;
          params: string;
          attempt: number;
        }
      | undefined;
    if (sector === "CSV") {
      const rows = this.many<{ normalized: string; raw: string }>(
        "select normalized,raw from inputs where run=? and position>=? order by position limit ?",
        id,
        cursor,
        size,
      );
      page = {
        rows: rows.map((r) => JSON.parse(r.normalized)),
        original: rows.map((r) => JSON.parse(r.raw)),
        total: batch.total!,
        params: "CSV",
        attempt: 1,
      };
    } else {
      try {
        page = await search(
          d.market,
          sector,
          cursor,
          size,
          d.card.limits.attempts,
          true,
          valid,
        );
      } catch (e) {
        batch.state = "failed";
        batch.issue =
          e instanceof Error && e.message.startsWith("Registry unavailable")
            ? e.message
            : "Registry read failed or malformed response";
      }
    }
    this.tx(() => {
      if (!valid()) return;
      if (page) {
        const at = now(),
          signature = digest([d.market, sector]),
          hash = digest(page.original);
        this.write(
          "insert into pages values(?,?,?,?,?,?,?)",
          id,
          sector,
          cursor,
          at,
          signature,
          hash,
          page.total,
        );
        const prior = this.db.prepare(
          "select business from accounts where key=?",
        );
        const seen = this.db.prepare(
          "select json_extract(o.record,'$.business') business from members m join observations o on m.observation=o.id where m.run=? and m.key=?",
        );
        const insert = this.db.prepare(
          "insert into observations(run,sector,position,at,key,decision,record,original) values(?,?,?,?,?,?,?,?)",
        );
        const account = this.db.prepare(
          `insert into accounts values(?,?,?,?) on conflict(key) do update
            set business=excluded.business,last=excluded.last
            where (select julianday(json_extract(record,'$.row.observed_at')) from observations where id=excluded.last)
            >= (select julianday(json_extract(record,'$.row.observed_at')) from observations where id=accounts.last)`,
        );
        const member = this.db.prepare("insert into members values(?,?,?)");
        const summary: Record<string, number> = {},
          steps: Record<string, number> = Object.create(null);
        page.rows.forEach((row, i) => {
          const r = classify(
            row,
            d,
            (key) => ({
              prior: prior.get(key)?.business as string,
              seen: seen.get(id, key)?.business as string,
            }),
            batch.cutoff,
          );
          const obs = insert.run(
            id,
            sector,
            cursor + i + 1,
            at,
            r.key,
            r.decision,
            json(r),
            json(page!.original[i]),
          ).lastInsertRowid;
          if (accepted.includes(r.decision)) {
            account.run(r.key, at, r.business, obs);
            member.run(id, r.key, obs);
          }
          summary[r.decision] = (summary[r.decision] ?? 0) + 1;
          r.path.forEach((k) => (steps[k] = (steps[k] ?? 0) + 1));
        });
        if (batch.total !== undefined && batch.total !== page.total)
          batch.issue = "Registry total changed";
        batch.total = page.total;
        batch.cursor += page.rows.length;
        if (batch.cursor >= page.total)
          batch.state = batch.issue ? "limited" : "complete";
        else if (sector !== "CSV" && batch.cursor >= 1000) {
          batch.state = "limited";
          batch.issue = "1,000 row sector cap";
        }
        this.event(id, "Page committed · " + sector, {
          cursor,
          query: page.params,
          total: page.total,
          signature,
          hash,
          attempt: page.attempt,
          summary,
          steps,
          elapsedMs: Date.now() - start,
        });
      } else this.event(id, "Read held", batch);
      const more = plan.some((b) => b.state === "open"),
        failed = plan.some((b) => b.state === "failed");
      const status = more
        ? j.status === "stepping"
          ? "paused"
          : "running"
        : failed
          ? "blocked"
          : "complete";
      this.write(
        "update runs set plan=?,status=?,epoch=epoch+1 where id=?",
        json(plan),
        status,
        id,
      );
      if (!more && !failed)
        this.publish(j, plan.some((b) => b.issue) ? "partial" : "complete");
    });
  }
  records(run: number, list = false) {
    const sql = list
      ? "select o.*,a.first from snapshots s join observations o on s.observation=o.id join accounts a on a.key=s.key where s.run=?"
      : "select o.*,a.first,r.note review,r.attempt from observations o left join accounts a on o.key=a.key and a.first<=o.at left join reviews r on r.observation=o.id where o.run=? order by o.id";
    return this.many<{
      record: string;
      original: string;
      id: number;
      run: number;
      sector: string;
      position: number;
      at: string;
      first: string;
      review?: string;
    }>(sql, run).map(
      ({ record, original, ...v }): Evidence => ({
        ...v,
        ...JSON.parse(record),
        original: JSON.parse(original),
      }),
    );
  }
  review(id: number, note: string) {
    this.tx(() => {
      if (
        !this.one(
          "select id from observations where id=? and decision='unresolved'",
          id,
        )
      )
        throw Error("Not a review item");
      if (this.one("select * from reviews where observation=?", id))
        throw Error("Already reviewed");
      this.write("insert into reviews values(?,?,?,null)", id, note, now());
    });
  }
}
export type Preview = Awaited<ReturnType<Store["preview"]>>;
export function answer(
  records: Evidence[],
  filter: Filter,
  question: "sectors" | "why" | "review",
  id?: number,
) {
  const rows = records.filter((r) => matches(r, filter));
  if (question === "why") {
    const row = rows.find((r) => r.id === id);
    if (!row) throw Error("Select a row in this view first");
    return [{ label: row.reason, ids: [row.id] }];
  }
  if (question === "review")
    return [
      {
        label: "Awaiting review",
        ids: rows
          .filter((r) => r.decision === "unresolved" && !r.review)
          .map((r) => r.id),
      },
    ];
  const map = new Map<string, Set<number>>();
  for (const r of rows.filter((r) => accepted.includes(r.decision)))
    for (const code of r.row.industry_code.split(/[;,\s]+/)) {
      if (!code) continue;
      if (!map.has(code)) map.set(code, new Set());
      map.get(code)!.add(r.id);
    }
  return Array.from(map, ([label, ids]) => ({ label, ids: [...ids] })).sort(
    (a, b) => b.ids.length - a.ids.length,
  );
}
