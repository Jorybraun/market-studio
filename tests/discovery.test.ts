import { membership, testIndustry } from "../lib/discovery";
import { it, expect, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initial, definition } from "../lib/contracts";
import { header } from "../lib/source";
import { wake } from "../lib/worker";
import { Store, answer } from "../lib/store";
function selectedMarket() {
  const config = initial();
  config.market.sic = ["64191", "05101"];
  return config;
}
it("starts without an industry and requires an explicit choice before saving", () => {
  const draft = initial();
  expect(draft.market.sic).toEqual([]);
  expect(definition.safeParse(draft).success).toBe(false);
  draft.market.sic = ["62012"];
  expect(definition.parse(draft)).toEqual(draft);
  expect(initial().market.sic).toEqual([]);
});
function line(id: string, i: number, code = "64191") {
  return [
    "Fictional " + (i < 2 ? "Twin" : i),
    "GB",
    id,
    code,
    "active",
    "fixture:" + i,
    "2021-01-01T00:00:00Z",
  ].join(",");
}
const ids = [
  "SC000001",
  "00000001",
  "00000002",
  "00000003",
  "00000004",
  "00000005",
];
const file = [
  header,
  ...ids.map((id, i) => line(id, i, i === 5 ? "05101" : "64191")),
  line(ids[0], 0),
  line("00000006", 6, "62012"),
  line("", 7),
  line("bad", 8),
].join("\n");
it("round trips a market, recovers an interrupted page and independently checks filtered IDs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "market-")),
    path = join(dir, "workspace.sqlite");
  let s = new Store(path);
  try {
    const config = selectedMarket();
    config.card.limits.pageRows = 5;
    const v = s.save(config, 0);
    const restored = definition.parse(JSON.parse(JSON.stringify(s.version(v))));
    expect(restored).toEqual(config);
    const run = s.start(v, file, false, false, "interrupt");
    await s.advance(run);
    s.db.exec(
      "create temp trigger fail_batch before insert on observations when new.position=8 begin select raise(abort,'interrupted'); end",
    );
    await expect(s.advance(run)).rejects.toThrow(/interrupted/);
    expect(s.records(run)).toHaveLength(5);
    s.db.close();
    s = new Store(path);
    await s.advance(run);
    const rows = s.records(run);
    expect(rows).toHaveLength(10);
    const actual = answer(rows, { q: "Twin", sic: "64191" }, "sectors");
    const reference = s.many<{ id: number }>(
      "select id from observations where run=? and key in ('GB:SC000001','GB:00000001') and decision='new' order by id",
      run,
    );
    expect(reference).toHaveLength(2);
    expect(actual).toEqual([
      { label: "64191", ids: reference.map((r) => r.id) },
    ]);
    const rerun = s.start(s.save(restored, 1), file, false, false, "rerun");
    await s.advance(rerun);
    await s.advance(rerun);
    const facts = (id: number) =>
      s.records(id).map((r) => [r.business, r.key, r.original, r.path]);
    expect(facts(rerun)).toEqual(facts(run));
  } finally {
    s.db.close();
    rmSync(dir, { recursive: true });
  }
});
it("keeps independent mining and banking versions through a mapping change and rollback", async () => {
  const s = new Store(":memory:");
  try {
    const m = initial();
    m.name = "Mining";
    m.market.sic = ["05101"];
    const v = s.save(m, 0);
    const b = initial();
    b.market.sic = ["64191"];
    b.name = "Banking";
    const base = s.save(b, 0);
    const ambiguous = file
      .replace("registration_number", "registration_number,company_number")
      .replaceAll(",GB,", ",GB,09999999,");
    expect(() => s.start(base, ambiguous, false, false, "ambiguous")).toThrow(
      /Two number/,
    );
    expect(s.history()).toHaveLength(0);
    b.market.mapping.id = "company_number";
    const chosen = s.start(s.save(b, 1), ambiguous, false, false, "chosen");
    await s.advance(chosen);
    const original = s.version(base);
    const reverted = s.start(
      s.save(original, 2),
      file,
      false,
      false,
      "reverted",
    );
    await s.advance(reverted);
    expect(s.version(v)).toEqual(m);
    expect(s.records(chosen).map((r) => r.key)).toEqual(
      s.records(reverted).map((r) => r.key),
    );
    expect(s.version(base)).toEqual(original);
  } finally {
    s.db.close();
  }
});
it("reconciles all ten rows, preserves lineage, restores after two restarts and replays without writes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-")),
    path = join(dir, "test.sqlite");
  let s = new Store(path);
  try {
    const d = selectedMarket();
    d.card.limits.pageRows = 4;
    const v = s.save(d, 0);
    expect(() => s.save(d, 0)).toThrow(/conflict/);
    await s.preview(d, file, false);
    expect(s.history()).toHaveLength(0);
    const r = s.start(v, file, false, true, "one");
    await s.advance(r);
    expect(s.job(r).status).toBe("paused");
    for (let i = 0; i < 2; i++) {
      s.db.close();
      s = new Store(path);
      expect(s.start(v, file, false, true, "one")).toBe(r);
      expect(s.records(r)).toHaveLength(4);
    }
    s.control(r, "resume", s.job(r).epoch, false);
    while (s.job(r).status === "running") await s.advance(r);
    const rows = s.records(r);
    expect(rows.map((r) => r.decision)).toEqual([
      ...Array(6).fill("new"),
      "duplicate",
      "out of scope",
      "unresolved",
      "unresolved",
    ]);
    expect(
      s
        .records(r, true)
        .map((r) => r.key)
        .sort(),
    ).toEqual(ids.map((i) => "GB:" + i).sort());
    expect(
      rows
        .slice(0, 6)
        .every((r) => r.row.source_ref && r.row.observed_at && r.reason),
    ).toBe(true);
    expect(
      answer(rows, { q: "", sic: "" }, "sectors").map((b) => b.ids.length),
    ).toEqual([5, 1]);
    const changes = () => s.one("select total_changes() count");
    const count = changes();
    s.events(r);
    s.records(r);
    expect(changes()).toEqual(count);
    expect(() => s.write("delete from journal")).toThrow();
    const next = s.start(v, "", false, false, "two", r);
    while (s.job(next).status === "running") await s.advance(next);
    expect(
      s.records(next).filter((r) => r.decision === "unchanged"),
    ).toHaveLength(6);
    d.market.sic = ["05101"];
    const v2 = s.save(d, 1);
    expect(s.version(v).market.sic).toHaveLength(2);
    const changed = s.start(v2, "", false, false, "three", r);
    while (s.job(changed).status === "running") await s.advance(changed);
    expect(s.history()[0].uniqueCount).toBe(1);
    expect(s.records(changed, true)).toHaveLength(6);
    expect(s.records(r)).toEqual(rows);
  } finally {
    s.db.close();
    rmSync(dir, { recursive: true });
  }
});
it("reusing older CSV evidence cannot replace newer list or account facts", async () => {
  const s = new Store(":memory:"),
    v = s.save(selectedMarket(), 0);
  const old = [header, line(ids[0], 1)].join("\n");
  const recent = old
    .replace("Twin", "Recent")
    .replace("2021-01-01T00:00:00Z", "2020-12-31T23:30:00-01:00");
  const first = s.start(v, old, false, false, "old");
  await s.advance(first);
  const second = s.start(v, recent, false, false, "recent");
  await s.advance(second);
  const replay = s.start(v, "", false, false, "reuse", first);
  await s.advance(replay);
  expect(s.records(replay)[0].row.company_name).toBe("Fictional Twin");
  expect(s.records(replay, true)[0].run).toBe(second);
  const last = s.start(v, recent, false, false, "again");
  await s.advance(last);
  expect(s.records(last)[0].decision).toBe("unchanged");
  s.db.close();
});
it("stops at a checkpoint and retains only committed work", async () => {
  const s = new Store(":memory:"),
    d = selectedMarket();
  d.card.limits.pageRows = 2;
  const id = s.start(s.save(d, 0), file, false, false, "start");
  await s.advance(id);
  s.control(id, "stop", s.job(id).epoch, false);
  await s.advance(id);
  expect(s.records(id, true)).toHaveLength(2);
  expect(() => s.control(id, "resume", 1, false)).toThrow();
  s.db.close();
});
it("a failed recovery write stops the worker without rejecting the timer", async () => {
  const s = new Store(":memory:");
  const run = s.start(
    s.save(selectedMarket(), 0),
    file,
    false,
    false,
    "failure",
  );
  vi.useFakeTimers();
  vi.stubGlobal("discovery", s);
  vi.stubGlobal("busyDiscovery", false);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const write = vi.spyOn(s, "tx").mockImplementation(() => {
      throw Error("disk full");
    });
    wake();
    await vi.advanceTimersByTimeAsync(100);
    expect(log).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    write.mockRestore();
    wake();
    await vi.advanceTimersByTimeAsync(100);
    expect(s.job(run).status).toBe("complete");
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    s.db.close();
  }
});
it("measures ten thousand rows in an isolated file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-"));
  const s = new Store(join(dir, "scale.sqlite"));
  try {
    const file = [
      header,
      ...Array.from({ length: 10000 }, (_, i) =>
        line(String(i + 1).padStart(8, "0"), i),
      ),
    ].join("\n");
    const start = performance.now(),
      id = s.start(s.save(selectedMarket(), 0), file, false, false, "bulk");
    while (s.job(id).status === "running") await s.advance(id);
    console.log("10k stage + commit ms", Math.round(performance.now() - start));
    expect(s.history()[0]).toMatchObject({
      pages: 100,
      rows: 10000,
      uniqueCount: 10000,
    });
  } finally {
    s.db.close();
    rmSync(dir, { recursive: true });
  }
}, 30000);
it("pins one corrected row to the original version and never edits the source", async () => {
  const s = new Store(":memory:"),
    v = s.save(selectedMarket(), 0),
    id = s.start(v, file, false, false, "bad");
  await s.advance(id);
  const row = s.records(id)[9];
  const review = { observation: row.id, note: "Independently checked number" };
  expect(() =>
    s.start(v, file, false, false, "many", undefined, review),
  ).toThrow();
  const corrected = [header, line("12345678", 8)].join("\n");
  const next = s.start(v, corrected, false, false, "one", undefined, review);
  await s.advance(next);
  expect(s.records(next)).toHaveLength(1);
  expect(s.records(next, true)).toHaveLength(7);
  const pending = () =>
    answer(s.records(id), { q: "", sic: "" }, "review")[0].ids;
  expect(pending()).toEqual([s.records(id)[8].id]);
  s.review(s.records(id)[8].id, "Hold");
  expect(pending()).toEqual([]);
  expect(s.records(id)[9]).toMatchObject({
    decision: "unresolved",
    original: row.original,
    attempt: next,
  });
  expect(() =>
    s.start(v, corrected, false, false, "other", undefined, review),
  ).toThrow();
  s.db.close();
});
it("withdrawal pauses the registry run and invalidates outstanding reads", async () => {
  vi.stubEnv("COMPANIES_HOUSE_KEY", "fictional");
  const fetch = vi
    .fn()
    .mockResolvedValue(Response.json({ hits: 0, items: [] }));
  vi.stubGlobal("fetch", fetch);
  const s = new Store(":memory:");
  try {
    const d = selectedMarket();
    d.market.source = "registry";
    const run = s.start(s.save(d, 0), "", true, false, "withdraw");
    const inFlight = s.advance(run);
    s.control(run, "pause", s.job(run).epoch, false);
    await inFlight;
    await s.advance(run);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(s.job(run).status).toBe("paused");
    expect(s.events(run)).toHaveLength(2);
    expect(() => s.control(run, "resume", s.job(run).epoch, false)).toThrow(
      /Allow registry/,
    );
  } finally {
    s.db.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});
it("isolates a failed registry sector, holds the run, and retries only that sector", async () => {
  vi.stubEnv("COMPANIES_HOUSE_KEY", "fictional");
  const record = {
    company_name: "Fictional Bank",
    company_number: "00000001",
    company_status: "active",
    sic_codes: ["05101", "64191"],
  };
  const res = () => Response.json({ hits: 1, items: [record] });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response("", { status: 403 }))
    .mockResolvedValueOnce(res())
    .mockResolvedValueOnce(res());
  vi.stubGlobal("fetch", fetch);
  const s = new Store(":memory:");
  try {
    const d = selectedMarket();
    d.market.source = "registry";
    const v = s.save(d, 0);
    expect(() => s.start(v, "", false, false, "deny")).toThrow();
    const run = s.start(v, "", true, false, "read");
    await s.advance(run);
    await s.advance(run);
    expect(s.job(run).status).toBe("blocked");
    expect(s.records(run)).toHaveLength(1);
    s.control(run, "retry", s.job(run).epoch, true);
    await s.advance(run);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(s.records(run).map((r) => r.decision)).toEqual(["new", "duplicate"]);
    expect(s.records(run, true)).toHaveLength(1);
    expect(JSON.stringify(s.events(run))).not.toContain("fictional");
  } finally {
    s.db.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

it("keeps the evidence cutoff and identity changes fixed through preview and repeated CSV reuse", async () => {
  const s = new Store(":memory:");
  try {
    const d = selectedMarket();
    const run = s.start(
      s.save(d, 0),
      [
        header,
        line(ids[0], 1),
        line(ids[0], 2, "05101"),
        line(ids[1], 3, "05101").replace("2021-", "2099-"),
        line(ids[2], 4),
      ].join("\n"),
      false,
      false,
      "baseline",
    );
    await s.advance(run);
    const before = s.records(run);
    const cutoff = s.history()[0].plan[0].cutoff;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2100-01-01"));
    const staged = testIndustry(d, before, "05101", cutoff);
    expect(staged.changes).toMatchObject([
      {
        label: "Changed",
        from: "GB · 64191 · active",
        to: "GB · 05101 · active",
        source: "fixture:2",
      },
      { label: "Left view", to: "Industry not selected" },
    ]);
    expect(staged.review).toHaveLength(1);
    expect(s.history()).toHaveLength(1);
    d.market.sic = ["05101"];
    const v = s.save(d, 1);
    let reuse = run;
    for (const nonce of ["rerun", "repeat"]) {
      const sample = await s.preview(d, "", false, reuse);
      expect(sample[0].results[2].decision).toBe("unresolved");
      reuse = s.start(v, "", false, false, nonce, reuse);
      await s.advance(reuse);
      const records = s.records(reuse);
      expect(records[2].decision).toBe("unresolved");
      expect(membership(before, records).map((c) => c.label)).toEqual(
        staged.changes.map((c) => c.label),
      );
    }
    expect(s.records(run)).toEqual(before);
  } finally {
    vi.useRealTimers();
    s.db.close();
  }
});
