import { experimental_decide as decide } from "ai";
import { employerLists, type EmployerList } from "../registry/employer-lists";
import { registrySchema } from "../registry/history";
import type { Ingest } from "./store";
import {
  compile,
  type Card,
  type Catalog,
  type Cursor,
  type Draft,
  type Employer,
  type Port,
  type Snapshot,
  type Step,
  type Version,
} from "./graph";

const schema = `
create table if not exists flow_versions(id integer primary key,name text not null,revision integer not null,draft text not null,unique(name,revision));
create table if not exists flow_runs(id integer primary key,version integer not null references flow_versions(id),nonce text not null unique);
create table if not exists flow_rows(run integer references flow_runs(id),position integer,employer text not null,node text not null,status text not null,primary key(run,position));
create index if not exists flow_queue on flow_rows(status,run,position);
create table if not exists flow_events(id integer primary key,run integer,position integer,node text,route text,detail text,at text,foreign key(run,position) references flow_rows(run,position));
create index if not exists flow_trace on flow_events(run,id);
`;
type Task = Omit<Cursor, "employer"> & {
  employer: string;
  run: number;
  version: number;
};
const query =
  "select r.*,f.version from flow_rows r join flow_runs f on f.id=r.run ";
const MAX = 250;
function inputs(
  ingest: Ingest,
  source: Extract<Card, { kind: "source" }>,
): Employer[] {
  const { input } = source;
  if (input.type === "example")
    return [
      {
        name: "Fable Works",
        identity: "example",
        evidence: "Hiring a forward deployed engineer in London.",
      },
      {
        name: "Example Foundry",
        identity: "example",
        evidence: "Hiring a finance manager.",
      },
      { name: "Sample Harbour", identity: "example", evidence: "" },
    ];
  if (input.type === "paste")
    return input.text
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => {
        const [name, ...rest] = line.split("|");
        if (!name.trim() || name.length > 200)
          throw Error(
            "Each row needs an employer name of at most 200 characters.",
          );
        return {
          name: name.trim(),
          identity: "unverified",
          evidence: rest.join("|").trim(),
        };
      });
  const list = employerLists(ingest, {
    op: "open",
    run: input.run,
    epoch: input.epoch,
  }) as EmployerList;
  if (list.verified.length + list.unresolved.length > MAX)
    throw Error("Choose a list of at most " + MAX + " rows.");
  const run = input.run;
  function excerpt(documents: number[]) {
    return documents
      .slice(0, 3)
      .map(
        (id) =>
          ingest.s.one<{ text: string }>(
            "select substr(text,1,700) as text from ingest_documents where run=? and id=?",
            run,
            id,
          )?.text ?? "",
      )
      .join("\n")
      .trim();
  }
  return [
    ...list.verified.map((r) => ({
      ...r,
      identity: "verified" as const,
      evidence: excerpt(r.documents),
    })),
    ...list.unresolved.map((r) => ({
      ...r,
      identity: "unresolved" as const,
      evidence: excerpt(r.documents),
    })),
  ];
}

export type Judge = (prompt: string, evidence: string) => Promise<number>;
const jev: Judge = async (prompt, evidence) => {
  const result = await decide({
    model: "typesafe-ai/jev",
    state: evidence,
    questions: { match: { type: "boolean", instructions: prompt } },
    maxRetries: 0,
    abortSignal: AbortSignal.timeout(20000),
  });
  return result.answers.match.probability;
};
export class GraphRunner {
  private readonly db;
  constructor(
    private readonly ingest: Ingest,
    private readonly judge: Judge | undefined = process.env
      .STUDIO_ENABLE_JEV === "1" && process.env.AI_GATEWAY_API_KEY
      ? jev
      : undefined,
  ) {
    this.db = ingest.s;
    this.db.db.exec(registrySchema + schema);
    for (const table of ["flow_versions", "flow_events", "flow_runs"])
      for (const op of ["update", "delete"])
        this.db.db.exec(
          "create trigger if not exists " +
            table +
            "_" +
            op +
            " before " +
            op +
            " on " +
            table +
            " begin select raise(abort,'Immutable graph history'); end",
        );
  }
  catalog(): Catalog {
    return {
      jev: !!this.judge,
      savedRun: this.db.one<{ id: number }>(
        "select id from ingest_runs where status in ('complete','partial') order by id desc limit 1",
      )?.id,
      versions: this.db.many(
        "select id,name,revision from flow_versions order by id desc",
      ),
      runs: this.db.many(
        "select r.id,r.version,v.name,v.revision from flow_runs r join flow_versions v on r.version=v.id order by r.id desc",
      ),
      lists: this.db.many(
        "select run,at frozenAt,json_extract(payload,'$.epoch') epoch from registry_entries where kind='cohort' and id like 'cohort:employers:%' order by seq desc",
      ),
    };
  }
  version(id: number): Version {
    const row = this.db.one<{ draft: string; revision: number }>(
      "select draft,revision from flow_versions where id=?",
      id,
    );
    if (!row) throw Error("Unknown graph revision.");
    return { ...JSON.parse(row.draft), id, revision: row.revision };
  }
  save(draft: Draft, expected: number) {
    const { graph } = compile(draft.graph);
    const layout = Object.fromEntries(
      graph.cards.map((c) => {
        const point = draft.layout[c.id];
        if (!point) throw Error("Missing card position.");
        return [c.id, point];
      }),
    );
    return this.db.tx(() => {
      const last = this.db.one<{ revision: number }>(
        "select revision from flow_versions where name=? order by revision desc limit 1",
        graph.name,
      );
      if ((last?.revision ?? 0) !== expected)
        throw Error(
          "This workflow changed. Open the latest version or save under a new name.",
        );
      return this.version(
        this.db.write(
          "insert into flow_versions(name,revision,draft) values(?,?,?)",
          graph.name,
          expected + 1,
          JSON.stringify({ graph, layout }),
        ),
      );
    });
  }
  start(version: number, nonce: string) {
    return this.db.tx(() => {
      const prior = this.db.one<{ id: number; version: number }>(
        "select id,version from flow_runs where nonce=?",
        nonce,
      );
      if (prior) {
        if (prior.version !== version) throw Error("Run key already used.");
        return prior.id;
      }
      const { source } = compile(this.version(version).graph);
      const rows = inputs(this.ingest, source);
      if (!rows.length || rows.length > MAX)
        throw Error("Use between 1 and " + MAX + " employers.");
      const run = this.db.write(
        "insert into flow_runs(version,nonce) values(?,?)",
        version,
        nonce,
      );
      rows.forEach((row, i) =>
        this.db.write(
          "insert into flow_rows values(?,?,?,?,?)",
          run,
          i,
          JSON.stringify(row),
          source.id,
          "ready",
        ),
      );
      return run;
    });
  }
  snapshot(id: number): Snapshot {
    const run = this.db.one<{ version: number }>(
      "select version from flow_runs where id=?",
      id,
    );
    if (!run) throw Error("Unknown graph run.");
    return {
      id,
      version: run.version,
      rows: this.db
        .many<Task>(query + "where r.run=? order by position", id)
        .map(({ position, node, status, employer }) => ({
          position,
          node,
          status,
          employer: JSON.parse(employer),
        })),
      events: this.db.many<Step>(
        "select id,position,node,route,detail,at from flow_events where run=? order by id",
        id,
      ),
    };
  }
  private move(
    row: Task,
    status: Cursor["status"],
    route: Port | null,
    detail: string,
  ) {
    const { run, position, node } = row;
    const target = route
      ? compile(this.version(row.version).graph).targets.get(node + ":" + route)
      : node;
    if (!target) throw Error("Missing route.");
    this.db.tx(() => {
      const result = this.db.db
        .prepare(
          "update flow_rows set node=?,status=? where run=? and position=? and node=? and status=?",
        )
        .run(target, status, run, position, node, row.status);
      if (!result.changes) throw Error("This step has already changed.");
      this.db.write(
        "insert into flow_events(run,position,node,route,detail,at) values(?,?,?,?,?,?)",
        run,
        position,
        node,
        route,
        detail,
        new Date().toISOString(),
      );
    });
  }
  resolve(
    run: number,
    position: number,
    node: string,
    choice: "accept" | "reject" | "authorize" | "skip" | "stop",
  ) {
    const row = this.db.one<Task>(
      query + "where r.run=? and r.position=? and r.node=?",
      run,
      position,
      node,
    );
    if (!row) throw Error("Refresh the run before deciding.");
    if (
      choice === "stop" &&
      ["permission", "review", "ready", "approved"].includes(row.status)
    )
      return this.move(row, "stopped", null, "Stopped by operator");
    if (row.status === "review" && (choice === "accept" || choice === "reject"))
      return this.move(row, "ready", choice, "Operator decision");
    if (row.status === "permission") {
      if (choice === "skip")
        return this.move(
          row,
          "ready",
          "unknown",
          "Operator skipped model call",
        );
      if (choice === "authorize" && this.judge)
        return this.move(row, "approved", null, "One Jev call approved");
    }
    throw Error("No matching approval requested.");
  }
  recover() {
    for (const row of this.db.many<Task>(query + "where r.status='calling'"))
      this.move(
        row,
        "failed",
        null,
        "Interrupted model call. Check provider receipt; not retried.",
      );
  }
  pending() {
    return !!this.db.one(
      "select 1 from flow_rows where status in ('ready','approved') limit 1",
    );
  }
  async advance() {
    const row = this.db.one<Task>(
      query +
        "where r.status in ('ready','approved') order by r.run,r.position limit 1",
    );
    if (!row) return;
    const c = compile(this.version(row.version).graph).cards.get(row.node)!;
    const employer: Employer = JSON.parse(row.employer);
    switch (c.kind) {
      case "source":
        return this.move(
          row,
          "ready",
          "next",
          "Read " + employer.identity + " employer",
        );
      case "list":
        return this.move(row, "listed", null, c.title);
      case "stop":
        return this.move(row, "stopped", null, c.title);
      case "review":
        return this.move(row, "review", null, c.prompt);
      case "filter": {
        const field = employer[c.field]?.toLowerCase(),
          value = c.value.toLowerCase();
        const result =
          c.operator === "equals" ? field === value : field?.includes(value);
        return this.move(
          row,
          "ready",
          !field ? "unknown" : result ? "yes" : "no",
          !field
            ? "Missing " + c.field
            : c.field + " " + c.operator + " “" + c.value + "”",
        );
      }
      case "agent": {
        if (!employer.evidence)
          return this.move(
            row,
            "ready",
            "unknown",
            "Missing evidence · no model call",
          );

        if (!this.judge || row.status !== "approved")
          return this.move(
            row,
            "permission",
            null,
            "Jev needs permission for one excerpt",
          );
        this.move(row, "calling", null, "Sending excerpt to typesafe-ai/jev");
        const calling = { ...row, status: "calling" as const };
        let p;
        try {
          p = await this.judge(c.prompt, employer.evidence.slice(0, 2100));
          if (!Number.isFinite(p) || p < 0 || p > 1) throw Error();
        } catch {
          return this.move(
            calling,
            "failed",
            null,
            "Jev failed or returned an invalid decision. No automatic retry.",
          );
        }
        return this.move(
          calling,
          "ready",
          p >= 0.8 ? "yes" : p <= 0.2 ? "no" : "unknown",
          "Jev probability: " + p,
        );
      }
    }
  }
}
