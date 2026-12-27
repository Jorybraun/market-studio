import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { marketPreset } from "../agents/source-planner/markets";
import { append, read, registrySchema, retry } from "../registry/history";
import { gbAccountId, label, resolverRevision } from "../registry/identity";
import type { Store } from "../store";
import { employerResults } from "./employers";
import { fixtureOrigin } from "./net";
import { webUrl, type Plan } from "./plan";
import { act, fictionalFeed, lastExample, outbound, propose } from "./sandbox";
import type { Ingest } from "./store";

const prompts = {
  mandate:
    "Check whether the mandate requires a new target list or describes a completed deal.",
  hiring:
    "Check the role for recurring research work and manual handoffs, not just team growth.",
  service:
    "Verify who delivers this service and whether it is current or only a past case study.",
};
const event = z.strictObject({
  number: label
    .regex(/^[a-zA-Z0-9]{8}$/)
    .toUpperCase()
    .refine((n) => !!gbAccountId(n)),
  name: label.max(160),
  kind: z.enum(["mandate", "hiring", "service"]),
  date: z.iso.date().refine((d) => d <= new Date().toISOString().slice(0, 10)),
  url: label
    .max(1000)
    .refine((u) => {
      const url = webUrl(u);
      return (
        url && (url.protocol === "https:" || url.origin === fixtureOrigin())
      );
    })
    .transform((u) => new URL(u).href),
  quote: label.max(1500),
});

const signal = z.string().regex(/^signal:[a-f0-9]{64}$/);
export const watchEmployerCommand = z.strictObject({
  op: z.literal("watchEmployer"),
  signal,
});
export const watchReadCommand = z.strictObject({
  op: z.literal("watchRead"),
  signal,
  url: z.string().max(500),
  allowed: z.tuple([z.literal("posting")]),
});
export const watchCommand = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("watch"),
    before: z.int().positive().optional(),
    account: label.max(12).optional(),
  }),
  z.strictObject({
    op: z.literal("monitor"),
    enabled: z.boolean(),
    revision: z.int().nonnegative(),
  }),
  z.strictObject({ op: z.literal("retryWatch") }),
  z.strictObject({
    op: z.literal("decide"),
    signal,
    choice: z.enum(["approved", "dismissed"]),
  }),
  z.strictObject({
    op: z.literal("feedback"),
    signal,
    outcome: z.enum(["supported", "contradicted", "inconclusive"]),
    note: label.max(500),
  }),
]);
export type WatchCommand = z.infer<typeof watchCommand>;
const outboundCommand = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("reviewOutbound"),
    signal,
    choice: z.enum(["approved", "rejected"]),
  }),
  z.strictObject({ op: z.literal("simulate"), signal }),
]);
export type OutboundCommand = z.infer<typeof outboundCommand>;
export const sandboxCommand = z.strictObject({
  op: z.literal("sandbox"),
  command: z.union([watchCommand, outboundCommand]),
});
export type Signal = {
  event: z.infer<typeof event>;
  accountId: string;
  action: string;
  revision: number;
  raw: string;
  hash: string;
};
type Decision = { operator: string; choice: "approved" | "dismissed" };
type Feedback = { operator: string; outcome: string; note: string };
type Status = {
  scheduled: number;
  enabled: number;
  revision: number;
  checked: string | null;
  succeeded: string | null;
  issue: string | null;
  due: number;
  digest: string | null;
};
type Receipt = {
  scheduled?: number;
  label: string;
  added?: number;
  issue?: string;
  digest?: string;
};
const sha = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
const now = () => new Date().toISOString();
const readKey = (url: string) => "watch:" + sha(url);

function postingPlan(url: string): Plan {
  const { goal, proposal, thesis } = marketPreset("pipey");
  return {
    schemaVersion: 1,
    kind: "ingestion",
    revision: 1,
    name: "Signal watch · PIPEY hiring",
    brief: {
      question: goal,
      geography: "GB",
      thesis,
      clues: proposal.clues,
      against: [proposal.against],
    },
    sources: [
      {
        id: "posting",
        kind: "website",
        exactPageOnly: true,
        seeds: [url],
        path: new URL(url).pathname,
        pages: 1,
        depth: 0,
      },
    ],
    limits: { attempts: 1, paidCalls: 0 },
  };
}
class SourceError extends Error {}

function source(store: Store) {
  const path = join(dirname(store.db.location()!), "company-events.jsonl");
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 512 * 1024)
      throw new SourceError("Use a regular file up to 512 KiB.");
    const bytes = Buffer.alloc(stat.size);
    if (
      readSync(fd, bytes) !== bytes.length ||
      fstatSync(fd).mtimeMs !== stat.mtimeMs
    )
      throw new SourceError(
        "File changed while reading. Finish writing and retry.",
      );
    return bytes;
  } finally {
    closeSync(fd);
  }
}

// A source supplies already-mapped GB numbers. These observations are not
// registry confirmations and never change a captured run or frozen cohort.
export class SignalWatch {
  private readonly s: Store;
  constructor(
    private readonly ingest: Ingest,
    private readonly sandbox = false,
  ) {
    this.s = ingest.s;
    this.s.db.exec(
      registrySchema +
        `
      create table if not exists signal_watch(
        id integer primary key check(id=1), enabled integer not null default 0,
        revision integer not null default 0, scheduled integer not null default 0, checked text, succeeded text,
        issue text, due integer not null default 0, digest text
      );
      insert or ignore into signal_watch(id) values(1);
    `,
    );
  }

  private status() {
    return this.s.one<Status>("select * from signal_watch where id=1")!;
  }

  // Navigate to original evidence only. Never turn a feed quote or supplied
  // company number into a posting, a verified identity or an approval.
  employer(id: string) {
    const saved = read<Signal>(this.s, id);
    if (this.sandbox || !saved || saved.value.event.kind !== "hiring")
      throw Error("Open a saved hiring signal.");
    const { event } = saved.value;
    const feedback = read<Feedback>(this.s, "feedback:" + id);
    if (
      read<Decision>(this.s, "decision:" + id)?.value.choice === "dismissed" ||
      (feedback && feedback.value.outcome !== "supported")
    )
      return { hold: "Research closed without a supported finding." };

    const pages = this.s.many<{ id: number; run: number }>(
      "select id,run from ingest_documents where url=? and kind='page' limit 2",
      event.url,
    );
    if (!pages.length) {
      const existing = this.s.one<{ id: number }>(
        "select id from ingest_runs where nonce=?",
        readKey(event.url),
      );
      if (existing) {
        const { status } = this.ingest.run(existing.id);
        const issue = this.ingest.branches(existing.id)[0]?.state.issue;
        return {
          hold:
            issue ||
            (status === "running" || status === "stepping"
              ? "Waiting for the exact saved page."
              : "No page saved. Check the original evidence run."),
          read: { run: existing.id, status },
        };
      }
      const url = new URL(event.url);
      const fixture = fixtureOrigin();
      if (
        event.url.length > 500 ||
        event.url.includes("#") ||
        url.pathname === "/robots.txt" ||
        (fixture
          ? url.origin !== fixture
          : url.protocol !== "https:" || !!url.port)
      )
        return {
          hold: "No saved page. This citation is outside the one-page reader’s scope.",
        };
      // The immutable signal is the pending request. Looking at it never creates a run.
      return {
        hold: "No saved page at this exact URL. A search lead or feed quote is not a job posting.",
        pending: { url: event.url, fixture: !!fixture },
      };
    }
    if (pages.length > 1)
      return {
        hold: "Multiple receipts for this URL. Check the original runs before choosing a posting.",
      };
    const page = pages[0];
    const run = this.ingest.runs().find((r) => r.id === page.run);
    if (!run)
      return { hold: "This receipt is outside the available run history." };
    if (["running", "stepping", "paused"].includes(run.status))
      return {
        hold: "Check again after the source run finishes.",
        read: { run: run.id, status: run.status },
      };
    // Two roles with the same title and employer can have different duties.
    const postings = employerResults(
      this.ingest,
      run.id,
      undefined,
      undefined,
      {
        preserveDuplicates: true,
      },
    ).employers.filter(
      (row) => row.document === page.id && row.kind === "posting",
    );
    if (postings.length !== 1)
      return {
        hold: postings.length
          ? "Multiple jobs on this page. Check the exact role before review."
          : "No job posting in the saved market results for this page.",
      };
    const {
      employer,
      title,
      dated,
      document,
      hash,
      origin,
      decision,
      reason,
      revision,
    } = postings[0];
    if (employer !== event.name)
      return { hold: "Check the employer name against the saved posting." };
    const timestamp = z.iso.datetime({ offset: true }).safeParse(dated);
    const day = timestamp.success
      ? new Date(timestamp.data).toISOString().slice(0, 10)
      : dated;
    if (day !== event.date)
      return {
        hold: "The saved posting date is missing or differs from the event date.",
      };
    return {
      posting: {
        run: run.id,
        revision,
        document,
        hash,
        title,
        origin,
        decision,
        reason,
      },
    };
  }

  allowRead(command: z.infer<typeof watchReadCommand>) {
    const { signal, url, allowed } = watchReadCommand.parse(command);
    const result = this.employer(signal);
    if (result.pending) {
      if (url !== result.pending.url)
        throw Error("Recheck the exact signal URL.");
      this.ingest.start(
        { config: postingPlan(url), signal },
        allowed,
        false,
        readKey(url),
      );
      return this.employer(signal);
    }
    return result;
  }

  private save<T>(kind: string, id: string, value: T) {
    return append(this.s, kind, { id, at: now(), value }, null, null);
  }

  private log(receipt: Receipt) {
    this.save("watch-check", "check:" + randomUUID(), receipt);
  }

  private collect(bytes: Buffer) {
    let added = 0;
    const lines = new TextDecoder("utf-8", { fatal: true })
      .decode(bytes)
      .split(/\r?\n/);
    if (!lines.some((line) => line.trim()))
      throw new SourceError("Feed is empty. Supply a dated event.");
    for (const [index, raw] of lines.entries()) {
      if (!raw.trim()) continue;
      const line = "Line " + (index + 1);
      let input: unknown;
      try {
        input = JSON.parse(raw);
      } catch {
        throw new SourceError(line + ": invalid JSON.");
      }
      const result = event.safeParse(input);
      if (!result.success)
        throw new SourceError(
          line +
            ": check " +
            String(result.error.issues[0].path[0] ?? "event fields") +
            ".",
        );
      const e = result.data;
      const accountId = gbAccountId(e.number)!;
      const key = JSON.stringify([accountId, e.date, e.kind, e.url]);
      const id = "signal:" + sha(this.sandbox ? "sandbox:" + key : key);
      const previous = read<Signal>(this.s, id);
      if (previous) {
        if (JSON.stringify(previous.value.event) !== JSON.stringify(e))
          throw new SourceError(
            line +
              ": conflicting evidence. Restore the original event or use a distinct source citation.",
          );
        continue;
      }
      const company = "watch-company:" + accountId;
      if (!read(this.s, company))
        this.save("watch-company", company, {
          accountId,
          name: e.name,
          resolverRevision,
        });
      const saved = this.save<Signal>("watch-signal", id, {
        accountId,
        event: e,
        raw,
        hash: sha(raw),
        action: prompts[e.kind],
        revision: 1,
      });
      if (this.sandbox) propose(this.s, id, saved.value);
      added++;
    }
    return added;
  }

  tick(force = false) {
    const status = this.status();
    if (!status.enabled || (!force && Date.now() < status.due)) return;
    const at = now();
    const scheduled = force ? undefined : status.scheduled + 1;
    let digest: string | undefined;
    try {
      const position = scheduled ?? status.scheduled;
      const bytes = this.sandbox ? fictionalFeed(position) : source(this.s);
      digest = sha(bytes);
      this.s.tx(() => {
        const added = status.digest === digest ? 0 : this.collect(bytes);
        this.s.write(
          "update signal_watch set scheduled=?,checked=?,succeeded=?,digest=?,issue=null,due=?",
          scheduled ?? status.scheduled,
          at,
          at,
          digest!,
          Date.now() + 10000,
        );
        if (this.sandbox && position >= lastExample)
          this.s.write("update signal_watch set enabled=0,revision=revision+1");
        if (force || status.issue || status.digest !== digest)
          this.log({
            scheduled,
            label: status.issue ? "Recovered" : "Feed checked",
            added,
            digest,
          });
      });
    } catch (error) {
      const issue =
        error instanceof SourceError
          ? error.message
          : this.sandbox
            ? "Could not save fictional signals. Check storage."
            : "Cannot read company-events.jsonl. Check the workspace file, UTF-8 encoding and storage.";
      this.s.tx(() => {
        this.s.write(
          "update signal_watch set scheduled=?,checked=?,issue=?,due=?",
          scheduled ?? status.scheduled,
          at,
          issue,
          Date.now() + 30000,
        );
        if (force || status.issue !== issue)
          this.log({ label: "Read failed", scheduled, issue, digest });
      });
    }
  }

  command(cmd: WatchCommand | OutboundCommand) {
    if (cmd.op === "watch") return this.snapshot(cmd.before, cmd.account);
    const operator =
      this.sandbox && process.env.STUDIO_SANDBOX_SIMULATED_REVIEWER === "1"
        ? "Simulated reviewer"
        : "Local operator";
    if (cmd.op === "monitor") {
      this.s.tx(() => {
        const status = this.status();
        if (cmd.revision !== status.revision)
          throw Error("Source permission changed. Refresh first.");
        if (this.sandbox && status.scheduled >= lastExample && !status.issue)
          throw Error("All fictional signals have been collected.");
        this.s.write(
          "update signal_watch set enabled=?,revision=revision+1,due=0",
          Number(cmd.enabled),
        );
        this.log({
          label: operator + (cmd.enabled ? " enabled reads" : " paused reads"),
        });
      });
      this.tick(true);
    } else if (cmd.op === "retryWatch") {
      this.tick(true);
    } else {
      this.s.tx(() => {
        if (!read(this.s, cmd.signal)) throw Error("Unknown signal.");
        const decision = "decision:" + cmd.signal;
        if (cmd.op === "decide") {
          const value: Decision = { operator, choice: cmd.choice };
          return (
            retry(this.s, decision, value) ??
            this.save("watch-decision", decision, value)
          );
        }
        if (read<Decision>(this.s, decision)?.value.choice !== "approved")
          throw Error("Approve the research action first.");
        const key = "feedback:" + cmd.signal;
        if (cmd.op !== "feedback") {
          if (!this.sandbox) throw Error("Research only.");
          if (read<Feedback>(this.s, key)?.value.outcome !== "supported")
            throw Error("Record a supported research finding first.");
          return act(this.s, cmd, operator);
        }
        const value: Feedback = {
          operator,
          outcome: cmd.outcome,
          note: cmd.note,
        };
        return (
          retry(this.s, key, value) ?? this.save("watch-feedback", key, value)
        );
      });
    }
    return true;
  }

  snapshot(before = Number.MAX_SAFE_INTEGER, account?: string) {
    const rows = this.s.many<{
      seq: number;
      id: string;
      at: string;
      payload: string;
    }>(
      `select seq,id,at,payload from registry_entries where kind='watch-signal'
       and seq<? and (? is null or json_extract(payload,'$.accountId')=?) order by seq desc limit 26`,
      before,
      account ?? null,
      account ?? null,
    );
    const signals = rows.slice(0, 25).map(({ payload, ...row }) => ({
      ...row,
      ...(JSON.parse(payload) as Signal),
      decision: read<Decision>(this.s, "decision:" + row.id),
      feedback: read<Feedback>(this.s, "feedback:" + row.id),
      outbound: this.sandbox ? outbound(this.s, row.id) : undefined,
    }));
    const trace = this.s
      .many<{
        at: string;
        payload: string;
      }>(
        "select at,payload from registry_entries where kind='watch-check' order by seq desc limit 12",
      )
      .map(({ at, payload }) => ({
        at,
        value: JSON.parse(payload) as Receipt,
      }));
    const counts = this.s.one<{ companies: number; events: number }>(
      `select (select count(*) from registry_entries where kind='watch-company') companies,
       (select count(*) from registry_entries where kind='watch-signal') events`,
    )!;
    return {
      status: this.status(),
      limit: this.sandbox ? lastExample : undefined,
      signals,
      trace,
      more: rows.length > 25,
      ...counts,
    };
  }
}
export type WatchSnapshot = ReturnType<SignalWatch["snapshot"]>;
export type WatchEmployer = ReturnType<SignalWatch["employer"]>;
