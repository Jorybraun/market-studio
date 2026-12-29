import { readFileSync } from "node:fs";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { POST } from "../app/api/business/route";
import { BusinessContext, ReviewChanged } from "../lib/business/context";
import { sqliteQueryable } from "../lib/db/sqlite";
import { postgresQueryable } from "../lib/db/postgres";
import * as migrations from "../lib/db/migrate";
import { Store } from "../lib/store";
import { workspace } from "./workflow/workspace";

const migration = readFileSync("migrations/002_business_context.sql", "utf8");
const brief = {
  business: "Fictional Kilns",
  offer: "Shift logs",
  goals: "Identify delays in loading.",
  constraints: "Public evidence only.",
  research: "Review manufacturing records.",
  lessons: "Check the operating site.",
};
const reference = {
  title: "Firing report",
  summary: "SYNTHETIC_ATTACHMENT_NOTE",
};
const review = { op: "review", base: null, brief };
const read = { op: "read" };
function db(path: string) {
  const store = new Store(path);
  onTestFinished(() => {
    if (store.db.isOpen) store.db.close();
  });
  store.db.exec(migration.split("alter table")[0]);
  return { store, sql: sqliteQueryable(store) };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
it("the current reviewed correction survives restart without selecting a namesake prospect or another business", async () => {
  const file = workspace();
  const { store, sql } = db(file);
  store.write(
    "insert into accounts(key,first,business) values(?,?,?)",
    "GB:00000001",
    "2026-01-01",
    brief.business,
  );
  const a = new BusinessContext(sql, "first");
  const b = new BusinessContext(sql, "second");
  const first = await a.handle(review);
  const other = await b.handle({
    ...review,
    brief: { ...brief, goals: "A different goal." },
  });
  expect(other.version).not.toBe(first.version);
  const attached = await a.handle({
    op: "attach",
    base: first.version,
    reference,
  });
  const ref = attached.references[0].id;
  await expect(
    b.handle({ op: "revoke", base: other.version, reference: ref }),
  ).rejects.toThrow(ReviewChanged);
  const corrected = await a.handle({
    op: "review",
    base: attached.version,
    brief: { ...brief, lessons: "Check both sites independently." },
  });
  store.db.close();
  const reopened = db(file);
  const restored = new BusinessContext(reopened.sql, "first");
  expect(await restored.handle(read)).toEqual(corrected);
  expect(
    await new BusinessContext(reopened.sql, "second").handle(read),
  ).toEqual(other);
  const revoked = await restored.handle({
    op: "revoke",
    base: corrected.version,
    reference: ref,
  });
  expect(revoked.references).toEqual([]);
  await expect(
    restored.handle({ op: "review", base: corrected.version, brief }),
  ).rejects.toThrow(ReviewChanged);
  expect(
    JSON.stringify(
      await reopened.sql.many("select * from studio_business_context"),
    ),
  ).not.toContain(reference.summary);
  expect(await reopened.sql.many("select business from accounts")).toEqual([
    { business: brief.business },
  ]);
  const removed = await restored.handle({
    op: "forget",
    base: revoked.version,
  });
  expect(removed).toMatchObject({ brief: null, references: [] });
  await expect(restored.handle(review)).rejects.toThrow(ReviewChanged);
});
it("two writes against one approved revision cannot overwrite each other", async () => {
  const { sql } = db(workspace());
  const a = new BusinessContext(sql, "first");
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await a.handle(read);
    const results = await Promise.allSettled([
      a.handle({ ...review, base: current.version }),
      a.handle({ ...review, base: current.version }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
  }
  expect((await a.handle(read)).revision).toBe(2);
});

const synthetic = "synthetic-ui-".repeat(4);
function request(body: object, header = synthetic, local = false) {
  const origin = local ? "http://127.0.0.1:4189" : "https://studio.example";
  const json = JSON.stringify(body);
  return new Request(origin + "/api/business", {
    method: "POST",
    body: json,
    headers: {
      host: new URL(origin).host,
      origin,
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(json)),
      "sec-fetch-site": "same-origin",
      authorization: "Bearer " + header,
    },
  });
}
function sandbox() {
  const { sql } = db(workspace());
  const migration = vi
    .spyOn(migrations, "migratePostgres")
    .mockResolvedValue(undefined);
  vi.spyOn(postgresQueryable, "one").mockImplementation(sql.one);
  vi.spyOn(postgresQueryable, "run").mockImplementation(sql.run);
  vi.stubEnv("STUDIO_TENANT_ID", "first");
  vi.stubEnv("STUDIO_ACCESS_TOKEN", synthetic);
  vi.stubEnv("STUDIO_MCP_TOKEN", "fixture-machine-".repeat(3));
  vi.stubEnv("STUDIO_TEST_DATA", "0");
  vi.stubEnv("STUDIO_HOSTED", "1");
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("STUDIO_PRIVATE_ORIGIN_FILE", undefined);
  return migration;
}
it("local, simulated, anonymous and machine requests cannot inherit private seller data", async () => {
  const migrated = sandbox();
  vi.stubEnv("STUDIO_MCP_TOKEN", "fixture-machine-".repeat(3));
  expect((await POST(request(read, ""))).status).toBe(403);
  expect((await POST(request(read, "fixture-machine-".repeat(3)))).status).toBe(
    403,
  );
  vi.stubEnv("STUDIO_TEST_DATA", "1");
  expect((await POST(request(read))).status).toBe(403);
  vi.stubEnv("STUDIO_TEST_DATA", "0");
  vi.stubEnv("STUDIO_HOSTED", "0");
  expect((await POST(request(read, synthetic, true))).status).toBe(403);
  expect(
    await (await POST(request({ op: "status" }, "", true))).json(),
  ).toEqual({ available: false });
  expect(migrated).not.toHaveBeenCalled();
});
it("the authenticated route binds server identity and rejects workspace overrides, stale writes and raw attachments", async () => {
  sandbox();
  vi.stubEnv("STUDIO_TENANT_ID", "first");
  const response = await POST(request(review));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const { version } = await response.json();
  expect((await POST(request(review))).status).toBe(409);
  for (const extra of [
    { workspace: crypto.randomUUID() },
    { tenant: "second" },
    { accountId: "GB:00000001" },
  ])
    expect((await POST(request({ ...read, ...extra }))).status).toBe(400);
  expect(
    (
      await POST(
        request({
          op: "attach",
          base: version,
          reference: { ...reference, bytes: "private" },
        }),
      )
    ).status,
  ).toBe(400);
  vi.stubEnv("STUDIO_TENANT_ID", "second");
  expect(await (await POST(request(read))).json()).toMatchObject({
    brief: null,
    references: [],
  });
  expect(
    (await POST(request({ op: "attach", base: version, reference }))).status,
  ).toBe(409);
  expect(migration).toContain("force row level security");
  expect(migration).toContain(
    "with check (tenant_id = current_setting('app.tenant_id', true))",
  );
});

it("rejects shared UI and MCP credentials even for an authenticated UI cookie", async () => {
  const migrated = sandbox();
  vi.stubEnv("STUDIO_MCP_TOKEN", synthetic);
  const cookie = request(read);
  cookie.headers.delete("authorization");
  cookie.headers.set("cookie", "studio_access=" + synthetic);
  expect((await POST(cookie)).status).toBe(403);
  expect((await POST(request(review))).status).toBe(403);
  expect(await (await POST(request({ op: "status" }))).json()).toEqual({
    available: false,
  });
  expect(migrated).not.toHaveBeenCalled();
});

it.each([undefined, "", "  "])(
  "never uses the prospect fallback tenant for a private brief (%s)",
  async (tenant) => {
    const migrated = sandbox();
    vi.stubEnv("STUDIO_TENANT_ID", tenant);
    expect((await POST(request(read))).status).toBe(403);
    expect((await POST(request(review))).status).toBe(403);
    expect(await (await POST(request({ op: "status" }))).json()).toEqual({
      available: false,
    });
    expect(migrated).not.toHaveBeenCalled();
  },
);
