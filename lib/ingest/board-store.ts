import { createHash } from "node:crypto";
import { z } from "zod";
import { matchesBody } from "./capture-reader";
import {
  boardKey,
  boards,
  boardUrl,
  employerAccount,
  type Board,
} from "../registry/employers";
import { screenBoard, type Screening } from "../research/duties";
import { boardDecision } from "../research/buyer-checks";
import {
  diffRoles,
  postings,
  records,
  type RoleEvent,
  type RoleRecord,
} from "./boards";
import { read, Skip, type Reply } from "./net";
import type { Ingest } from "./store";

const key = z.string().refine((k) => boards.some((b) => boardKey(b) === k));
const review = z.strictObject({
  op: z.literal("boardReview"),
  key: z.string(),
  poll: z.int().positive(),
  role: z.string().min(1),
  previous: z.int().nonnegative(),
  decision: z.enum(["investigate", "hold", "reject"]),
  note: z.string().trim().min(1).max(2000),
});
export const boardCommand = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("boardIndex") }),
  z.strictObject({
    op: z.literal("boardPoll"),
    key,
    allowed: z.string().max(250),
  }),
  z.strictObject({
    op: z.literal("boardPacket"),
    key,
    poll: z.int().positive().optional(),
  }),
  z.strictObject({
    op: z.literal("boardSource"),
    key,
    poll: z.int().positive(),
    role: z.string().min(1),
  }),
  review.extend({ key }),
]);
type Review = z.infer<typeof review> & { id: number; at: string };
type Receipt = {
  id: number;
  account: string;
  url: string;
  observed: string;
  http: number | null;
  coverage: "complete" | "partial" | "failed" | "denied";
  issue: string | null;
  hash: string | null;
  previous: number | null;
};
type Snapshot = {
  account: ReturnType<typeof employerAccount>;
  revision: number;
  roles: RoleRecord[];
  events: RoleEvent[];
  screen: Screening;
};
const now = () => new Date().toISOString();
const hash = (body: Uint8Array) =>
  createHash("sha256").update(body).digest("hex");
const summary =
  "select id,account,url,observed,http,coverage,issue,hash,previous from board_receipts";
const stale = (r: Receipt) =>
  Date.now() - Date.parse(r.observed) > 7 * 86400000;

export class BoardStore {
  constructor(readonly s: Ingest["s"]) {
    s.db.exec(
      "create table if not exists board_requests(id integer primary key, account text not null, url text not null, started text not null);" +
        "create table if not exists board_receipts(id integer primary key references board_requests, account text not null, url text not null, observed text not null, http integer, coverage text not null, issue text, hash text references ingest_blobs, previous integer references board_receipts, packet text);" +
        "create index if not exists board_history on board_receipts(account,id);" +
        "create table if not exists board_reviews(id integer primary key,poll integer not null references board_receipts, role text not null,at text not null,entry text not null)",
    );
    for (const table of ["board_requests", "board_receipts", "board_reviews"])
      for (const op of ["update", "delete"])
        s.db.exec(
          "create trigger if not exists " +
            table +
            "_" +
            op +
            " before " +
            op +
            " on " +
            table +
            " begin select raise(abort,'Immutable history'); end",
        );
  }

  latest(account: string, complete = false) {
    return this.s.one<Receipt>(
      summary +
        " where account=?" +
        (complete ? " and coverage='complete'" : "") +
        " order by id desc limit 1",
      account,
    );
  }

  private lastReviews(account: string, through: number) {
    return this.s.many<{
      role: string;
      poll: number;
      decision: Review["decision"];
      hash: string | null;
    }>(
      `select role, poll, json_extract(entry,'$.decision') decision, hash
       from board_reviews r join board_receipts b on r.poll=b.id
       where r.id in (
         select max(r.id) from board_reviews r join board_receipts b on r.poll=b.id
         where b.account=? and r.poll<=? group by r.role
       )`,
      account,
      through,
    );
  }

  index() {
    return boards
      .map((b) => {
        const account = boardKey(b);
        const receipt = this.latest(account);
        const packet =
          receipt?.coverage === "complete" ? this.snapshot(receipt) : null;
        const reviews = new Map(
          receipt && packet
            ? this.lastReviews(account, receipt.id).map((r) => [r.role, r])
            : [],
        );
        const roles = packet?.screen.roles ?? [];
        const top =
          roles.find(
            (role) =>
              boardDecision(
                role.decision,
                reviews.get(role.id),
                receipt?.hash ?? null,
              ) === "investigate",
          ) ?? roles[0];
        const post = packet?.roles.find((r) => r.id === top?.id);
        const issue = !receipt
          ? null
          : !packet
            ? "Latest read incomplete"
            : stale(receipt)
              ? "Evidence older than seven days"
              : null;
        const last = top && reviews.get(top.id);
        const decision = issue
          ? "hold"
          : boardDecision(top?.decision, last, receipt?.hash ?? null);
        const reason =
          issue ??
          (last && last.hash !== receipt?.hash
            ? "Board evidence changed since review #" + last.poll
            : last && last.decision !== "investigate"
              ? "Human review · receipt #" + last.poll
              : top?.reasons[0]);
        return {
          ...b,
          key: account,
          url: boardUrl(b),
          receipt,
          count: packet?.roles.length,
          decision,
          reason,
          post,
        };
      })
      .sort(
        (a, b) =>
          Number(b.decision === "investigate") -
          Number(a.decision === "investigate"),
      );
  }

  async poll(board: Board, allowed: string) {
    if (process.env.STUDIO_FIXTURE_ORIGIN || allowed !== boardUrl(board))
      throw Error("Public sources disabled");
    const account = boardKey(board),
      url = boardUrl(board);
    const id = this.s.tx(() => {
      const last = this.s.one<{ id: number; started: string }>(
        "select id,started from board_requests where account=? order by id desc limit 1",
        account,
      );
      if (
        last &&
        Date.now() - Date.parse(last.started) < 30000 &&
        !this.s.one("select id from board_receipts where id=?", last.id)
      )
        throw Error("Poll in progress");
      return this.s.write(
        "insert into board_requests(account,url,started) values(?,?,?)",
        account,
        url,
        now(),
      );
    });
    let reply: Reply;
    try {
      reply = await read(url, {
        accept: "application/json",
        signal: AbortSignal.timeout(15000),
        maxBytes: 8 * 1024 * 1024,
        reserve: () => {},
      });
    } catch (e) {
      return this.save(
        board,
        id,
        null,
        e instanceof Skip ? e.message : "Request failed",
      );
    }
    return this.save(board, id, reply);
  }

  async save(board: Board, id: number, reply: Reply | null, failure?: string) {
    const account = boardKey(board),
      url = boardUrl(board),
      observed = now();
    const prior = this.latest(account, true);
    const http = reply?.status ?? null;
    const body = http === 200 ? reply?.body : null;
    const receipt: Receipt = {
      id,
      account,
      url,
      observed,
      http,
      hash: body ? hash(body) : null,
      previous: prior?.id ?? null,
      coverage:
        http === 401 || http === 403
          ? "denied"
          : http === 206
            ? "partial"
            : "failed",
      issue: failure ?? "HTTP " + http,
    };
    let packet: Snapshot | null = null;
    if (body) {
      try {
        if (
          reply?.headers["content-range"] ||
          reply?.headers.link?.includes('rel="next"')
        )
          throw Error();
        const rows = postings(board, body);
        const roles = records(rows);
        const events = diffRoles(
          prior ? this.snapshot(prior).roles : [],
          roles,
        );
        packet = {
          account: employerAccount(board, id, observed),
          revision: 1,
          roles,
          events,
          screen: await screenBoard(board, rows, events, {
            ...receipt,
            coverage: "complete",
            issue: null,
          }),
        };
        receipt.coverage = "complete";
        receipt.issue = null;
      } catch {
        receipt.coverage = "partial";
        receipt.issue = "Incomplete or invalid board. No changes inferred.";
      }
    }
    return this.s.tx(() => {
      if (
        this.s.one<{ id: number }>(
          "select max(id) id from board_requests where account=? and url=?",
          account,
          url,
        )?.id !== id
      )
        throw Error("Superseded");
      if (body)
        this.s.write(
          "insert or ignore into ingest_blobs(hash,body) values(?,?)",
          receipt.hash,
          body,
        );
      this.s.write(
        "insert into board_receipts(id,account,url,observed,http,coverage,issue,hash,previous,packet) values(?,?,?,?,?,?,?,?,?,?)",
        id,
        account,
        url,
        observed,
        http,
        receipt.coverage,
        receipt.issue,
        receipt.hash,
        receipt.previous,
        packet ? JSON.stringify(packet) : null,
      );
      return receipt;
    });
  }

  stored(receipt: Receipt) {
    const row = this.s.one<{ packet: string; body: Uint8Array }>(
      "select packet,body from board_receipts join ingest_blobs using(hash) where id=?",
      receipt.id,
    );
    if (!row || !row.packet || !matchesBody(row.body, receipt.hash))
      throw Error("Missing or altered board");
    return row;
  }

  snapshot(receipt: Receipt): Snapshot {
    return JSON.parse(this.stored(receipt).packet);
  }

  source(board: Board, poll: number, role: string) {
    const receipt = this.s.one<Receipt>(
      summary + " where account=? and id=?",
      boardKey(board),
      poll,
    );
    if (!receipt) throw Error("Unknown receipt");
    const row = this.stored(receipt);
    const posting = postings(board, Buffer.from(row.body)).find(
      (r) => r.id === role,
    );
    if (!posting) throw Error("Unknown posting");
    return posting;
  }

  open(account: string, poll?: number) {
    const history = this.s.many<Receipt>(
      summary + " where account=? order by id desc",
      account,
    );
    const current = history[0];
    const receipt = poll ? history.find((r) => r.id === poll) : current;
    if (!receipt) throw Error("Unknown receipt");
    const basis =
      receipt.coverage === "complete"
        ? receipt
        : history.find((r) => r.id === receipt.previous);
    const packet = basis ? this.snapshot(basis) : null;
    const reviews = this.s
      .many<{
        id: number;
        at: string;
        entry: string;
      }>(
        "select id,at,entry from board_reviews where poll=? order by id",
        receipt.id,
      )
      .map(
        ({ id, at, entry }): Review => ({
          ...review.parse(JSON.parse(entry)),
          id,
          at,
        }),
      );
    const hold =
      receipt !== current
        ? "Historical snapshot"
        : receipt.coverage !== "complete"
          ? "Board unavailable — only previous evidence is shown"
          : stale(receipt)
            ? "Evidence older than seven days"
            : null;
    const lastReviews = this.lastReviews(account, receipt.id);
    return { history, receipt, basis, packet, reviews, hold, lastReviews };
  }

  review(input: z.infer<typeof review>) {
    return this.s.tx(() => {
      const { packet, reviews, history } = this.open(input.key, input.poll);
      if (
        history[0].id !== input.poll ||
        !packet?.screen.roles.some((r) => r.id === input.role) ||
        (reviews.at(-1)?.id ?? 0) !== input.previous
      )
        return Response.json(
          { error: "This packet changed. Reload before saving." },
          { status: 409 },
        );
      const last = reviews.findLast((r) => r.role === input.role);
      if (last?.decision === input.decision && last.note === input.note)
        return Response.json(this.open(input.key, input.poll));
      this.s.write(
        "insert into board_reviews(poll,role,at,entry) values(?,?,?,?)",
        input.poll,
        input.role,
        now(),
        JSON.stringify(input),
      );
      return Response.json(this.open(input.key, input.poll));
    });
  }
}
export type BoardPacket = ReturnType<BoardStore["open"]>;
export type BoardIndex = ReturnType<BoardStore["index"]>;
