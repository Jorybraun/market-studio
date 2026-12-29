import { createHash } from "node:crypto";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { POST } from "../../app/api/ingest/route";
import { BoardStore } from "../../lib/ingest/board-store";
import { employerResults } from "../../lib/ingest/employers";
import type { Source } from "../../lib/ingest/plan";
import { Ingest } from "../../lib/ingest/store";
import { Store } from "../../lib/store";
import { savedEvidence } from "../../lib/workflow-operations/evidence";
import { marketPreset } from "./plans";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const digest = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
const text = "The archive is open in Zürich.";
const prefix = "é" + "a".repeat(199999);
const raw = Buffer.concat([Buffer.from(prefix), Buffer.from([0xff, 0x01])]);
const receipt = { contentType: "text/html", status: 200 };
const site = (id: string) => ({
  id,
  kind: "website" as const,
  seeds: ["https://" + id + ".example.org/"],
  path: "/",
  depth: 0,
  pages: 1,
});

// Bind the actual route to a disposable SQLite workspace. No HTTP server or
// acquisition worker is started. Deliberate corruption is confined to memory.
function local(extra: Source[] = []) {
  for (const key of [
    "STUDIO_HOSTED",
    "VERCEL",
    "STUDIO_PRIVATE_ORIGIN_FILE",
    "STUDIO_TEST_DATA",
    "STUDIO_FIXTURE_ORIGIN",
    "STUDIO_EVE_SIMULATION",
  ])
    vi.stubEnv(key, undefined);
  const db = new Store(":memory:");
  onTestFinished(() => db.db.close());
  const ingest = new Ingest(db);
  vi.stubGlobal("ingest", ingest);
  const version = ingest.save(
    {
      schemaVersion: 1,
      revision: 1,
      kind: "ingestion",
      name: "Saved notices",
      brief: {
        question: "Which archives are open?",
        clues: ["archive"],
        against: [],
        geography: "any",
        thesis: marketPreset("pipey").thesis,
      },
      sources: [
        { ...site("public"), depth: 1, pages: 10 },
        site("withheld"),
        ...extra,
      ],
      limits: { attempts: 1, paidCalls: 0 },
    },
    0,
  );
  const run = ingest.start(
    version,
    ["public", ...extra.map((s) => s.id)],
    true,
    "local-inspection",
  );
  const doc = {
    kind: "page" as const,
    url: site("public").seeds[0],
    title: "Opening dates",
    publisher: "Archive",
    dated: "2026-01-09T00:00:00.000Z",
    dateBasis: "published",
    text,
    raw,
    receipt,
    companies: [],
    fixture: true as const,
  };
  ingest.document(run, "public", doc);
  const [row] = ingest.documents(run);
  return { db, ingest, run, doc, row, id: row.id };
}

async function inspect(id: number, expected: number) {
  const host = "127.0.0.1:4189";
  const origin = "http://" + host;
  const body = JSON.stringify({ op: "document", id });
  const response = await POST(
    new Request(origin + "/api/ingest", {
      method: "POST",
      body,
      headers: {
        host,
        origin,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body)),
      },
    }),
  );
  expect(response.status).toBe(expected);
  return response.json();
}

it("the ingest API preserves a legacy UTF-8 preview and workflow evidence uses one verified document read", async () => {
  const { db, ingest, run, id, row, doc } = local();
  const detail = {
    id,
    source: "public",
    kind: "page",
    url: doc.url,
    title: doc.title,
    publisher: doc.publisher,
    dated: doc.dated,
    dateBasis: doc.dateBasis,
    observed: row.observed,
    change: "new",
    hash: digest(raw),
    origin: "fixture",
    mentions: [{ clue: "archive", stance: "for", count: 1, excerpt: text }],
    text,
    receipt,
    raw: prefix,
  };
  const next = ingest.version(ingest.run(run).version);
  next.brief.clues = ["unrelated"];
  ingest.save(next, 1);
  expect(row).not.toHaveProperty("text");
  expect(row).not.toHaveProperty("textHash");
  expect(await inspect(id, 200)).toEqual({
    ...detail,
    capture: {
      representation: "unknown",
      bytes: raw.length,
      previewShortened: true,
    },
  });
  expect(ingest.detail(id)).toEqual(detail);
  const reads = vi.spyOn(db, "one");
  const snapshot = await savedEvidence(ingest, id);
  expect(
    reads.mock.calls.filter(([sql]) => /from ingest_documents/i.test(sql)),
  ).toHaveLength(1);
  expect(snapshot).toEqual({
    document: detail,
    run,
    receiptId: digest(JSON.stringify(receipt)),
    sourceRevision: 1,
    connectorRevision: 1,
    normalizationVersion: 1,
    textHash: digest(text),
    coverage: "open",
    permitted: true,
  });
  ingest.document(run, "withheld", { ...doc, url: site("withheld").seeds[0] });
  const withheld = ingest.documents(run)[1];
  expect(await savedEvidence(ingest, withheld.id)).toMatchObject({
    coverage: "not allowed",
    permitted: false,
  });
});

it.each(["body suffix", "text", "text digest"])(
  "the ingest API and workflow evidence withhold a changed %s",
  async (change) => {
    const { db, ingest, run, id } = local();
    if (change === "body suffix") {
      const altered = Buffer.from(raw);
      altered[altered.length - 1] = 2;
      expect(altered.toString("utf8").slice(0, 200000)).toBe(prefix);
      db.db.exec("drop trigger ingest_blobs_update");
      db.write("update ingest_blobs set body=?", altered);
    } else {
      db.db.exec("drop trigger ingest_documents_update");
      db.write(
        change === "text"
          ? "update ingest_documents set text='archive PRIVATE_CHANGED_TEXT'"
          : "update ingest_documents set text_hash='invalid'",
      );
      expect(() => ingest.documents(run)).toThrow(
        "Missing or altered saved evidence",
      );
    }
    const error = "Missing or altered saved evidence: " + id;
    expect(await inspect(id, 400)).toEqual({ error });
    await expect(savedEvidence(ingest, id)).rejects.toThrow(error);
  },
);

it("an unknown document or absent blob returns the original missing-document error", async () => {
  const { db, ingest, id } = local();
  db.db.exec(
    "pragma foreign_keys=off; drop trigger ingest_blobs_delete; delete from ingest_blobs",
  );
  for (const missing of [id, id + 1]) {
    expect(await inspect(missing, 400)).toEqual({ error: "Unknown document" });
    await expect(savedEvidence(ingest, missing)).rejects.toThrow(
      "Missing or altered saved evidence",
    );
  }
});

it("board and employer readers reject changed stored bytes before parsing", () => {
  const { db, row, ingest, run } = local();
  const boards = new BoardStore(db);
  const poll = db.write(
    "insert into board_requests(account,url,started) values(?,?,?)",
    "archive",
    row.url,
    row.observed,
  );
  const entry = {
    id: poll,
    account: "archive",
    url: row.url,
    observed: row.observed,
    http: 200,
    coverage: "complete" as const,
    issue: null,
    hash: row.hash,
    previous: null,
  };
  db.write(
    "insert into board_receipts(id,account,url,observed,http,coverage,hash,packet) values(?,?,?,?,200,'complete',?,'{}')",
    poll,
    entry.account,
    row.url,
    row.observed,
    row.hash,
  );
  expect(boards.stored(entry).packet).toBe("{}");
  expect(employerResults(ingest, run).employers).toEqual([]);
  db.db.exec("drop trigger ingest_blobs_update");
  db.write("update ingest_blobs set body=?", Buffer.from("changed"));
  expect(() => boards.stored(entry)).toThrow("Missing or altered board");
  expect(() => employerResults(ingest, run)).toThrow("Altered job evidence");
});

const search: Source = {
  kind: "search",
  id: "catalogue",
  queries: ["library notices"],
  results: 3,
  read: 1,
  exclude: [],
  account: false,
};
const query = "library notices";

it("the inspector distinguishes pinned response bytes, provider Markdown and reconstructed search results without changing workflow payloads", async () => {
  const { ingest, run, doc } = local([search]);
  const address = site("public").seeds[0] + "update";
  const data = "é".repeat(200000);
  const bytes = Buffer.byteLength(data);
  const page = {
    ...doc,
    url: address,
    text: data,
    raw: Buffer.from(data),
    receipt: {
      requested: address,
      redirects: [],
      status: 200,
      contentType: "text/plain; charset=utf-8",
      bytes,
      attempt: 1,
    },
  };
  ingest.document(run, "public", page);
  const link = "https://catalogue.example.org/loans";
  const markdown = "# Dates\n\nLonger loans";
  const pageReceipt = {
    tool: "context.dev",
    requested: link,
    query,
    request: "abcd",
    attempt: 1,
  };
  ingest.document(run, search.id, {
    ...doc,
    url: link,
    raw: Buffer.from(markdown),
    text: "# Dates\nLonger loans",
    receipt: pageReceipt,
  });
  const lead = {
    url: link,
    title: doc.title,
    description: text,
    published: doc.dated,
    query,
  };
  ingest.document(run, search.id, {
    ...doc,
    url: link,
    kind: "result",
    raw: Buffer.from(JSON.stringify(lead)),
    receipt: { tool: "context.dev", query },
  });
  const [, website, projection, result] = ingest.documents(run);
  const next = ingest.version(ingest.run(run).version);
  next.sources = [site("later")];
  ingest.save(next, 1);
  for (const [row, representation, body] of [
    [website, "response-body", data],
    [projection, "provider-projection", markdown],
    [result, "reconstructed-record", JSON.stringify(lead)],
  ] as const) {
    const detail = ingest.detail(row.id);
    const metadata = {
      representation,
      bytes: Buffer.byteLength(body),
      previewShortened: false,
    };
    expect(await inspect(row.id, 200)).toEqual({
      ...detail,
      capture: metadata,
    });
    expect(detail).not.toHaveProperty("capture");
    expect((await savedEvidence(ingest, row.id)).document).toEqual(detail);
  }
  // Multiple originals cannot establish a unique connector revision.
  const start = ingest.events(run, 0)[0];
  ingest.event(run, null, "Run started", JSON.parse(start.detail));
  expect((await inspect(website.id, 200)).capture.representation).toBe(
    "unknown",
  );
});

it("the inspector defaults to unknown for missing, conflicting or out-of-scope receipt evidence", async () => {
  const { ingest, run, doc } = local([search]);
  const address = site("public").seeds[0] + "news";
  const http = {
    requested: address,
    redirects: [],
    status: 200,
    contentType: "text/plain",
    bytes: Buffer.byteLength(text),
    attempt: 1,
  };
  const provider = {
    tool: "context.dev",
    requested: address,
    query,
    attempt: 1,
  };
  const cases = [
    ["public", { ...http, bytes: http.bytes + 1 }],
    ["public", { ...http, attempt: 3 }],
    ["public", { ...http, tool: "context.dev" }],
    ["public", { ...http, redirects: ["https://outside.example.org/"] }],
    ["public", provider],
    ["withheld", http],
    [search.id, http],
    [search.id, { ...provider, query: "different query" }],
    [search.id, { ...provider, requested: undefined }],
    [search.id, { ...provider, status: 200 }],
  ] as const;
  for (const [i, [source, receipt]] of cases.entries()) {
    const url = address + i;
    ingest.document(run, source, {
      ...doc,
      url,
      text,
      raw: Buffer.from(text),
      receipt: { ...receipt, requested: receipt.requested ? url : undefined },
    });
    const row = ingest.documents(run).find((r) => r.url === url)!;
    expect((await inspect(row.id, 200)).capture.representation).toBe("unknown");
  }
});

it("registry and tool captures require a matching serialized item and pinned receipt", async () => {
  const { ingest, run, doc } = local([
    {
      kind: "registry",
      id: "registry",
      sic: ["91020"],
      status: "active",
      records: 5,
    },
    {
      kind: "monid",
      id: "tool",
      provider: "jobs",
      endpoint: "/open",
      input: "{}",
      records: 3,
      maxUsd: 0,
    },
  ]);
  const company = {
    company_name: "Museum",
    company_number: "00112233",
    company_status: "active",
    sic_codes: ["91020"],
  };
  const register = {
    query: "sic_codes=91020&company_status=active&size=5&start_index=0",
    position: 2,
  };
  const tool = { tool: "jobs /open", run: "saved-item", position: 1 };
  for (const [i, ok] of [true, false].entries()) {
    const number = i ? "00998877" : company.company_number;
    ingest.document(run, "registry", {
      ...doc,
      kind: "record",
      text:
        company.company_name +
        "\nCompany number " +
        number +
        "\nStatus: active\nSIC 91020 Museums activities\n",
      title: company.company_name,
      publisher: "Companies House",
      url:
        "https://find-and-update.company-information.service.gov.uk/company/" +
        number,
      raw: Buffer.from(JSON.stringify({ ...company, company_number: number })),
      receipt: { ...register, position: ok ? 2 : 5 },
    });
    ingest.document(run, "tool", {
      ...doc,
      kind: "record",
      text: doc.title,
      url: "https://monid.ai/tools#saved-item-" + (i + 1),
      raw: Buffer.from(JSON.stringify({ title: doc.title })),
      receipt: {
        ...tool,
        position: i + 1,
        tool: ok ? tool.tool : "other /open",
      },
    });
    for (const { id } of ingest.documents(run).slice(-2)) {
      expect((await inspect(id, 200)).capture.representation).toBe(
        ok ? "reconstructed-record" : "unknown",
      );
    }
  }
});
