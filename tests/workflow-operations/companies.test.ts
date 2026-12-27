import { expect, it, vi } from "vitest";
import type { search } from "../../lib/source";
import { header } from "../../lib/source";
import {
  createOperationCatalog,
  describeOperations,
  describePortTypes,
} from "../../lib/workflow-operations";
import {
  condition,
  evaluateRule,
  type Condition,
} from "../../lib/workflow-operations/rules";
import { asOf, harness } from "./harness";

type Fake = { name: string; number: string; sic: string; region?: string };
const register: Fake[] = [
  { name: "Alder Search", number: "00000001", sic: "70229", region: "London" },
  { name: "Birch Search", number: "SC000002", sic: "70229", region: "Leeds" },
  { name: "Cedar Funds", number: "00000003", sic: "64191", region: "London" },
];
function source(failing: string[] = []) {
  return vi.fn<typeof search>(async (_, sic, start, size) => {
    if (failing.includes(sic))
      throw Error("Registry unavailable · 503 · attempt 2");
    const matches = register.filter((r) => r.sic === sic);
    return {
      rows: matches.slice(start, start + size).map((r) => ({
        company_name: r.name,
        registration_number: r.number,
        jurisdiction: "GB",
        status: "active",
        industry_code: r.sic,
        region: r.region ?? "",
        source_ref: "https://register.example/" + r.number,
        // The register is read after the run starts.
        observed_at: "2026-06-01T00:05:00.000Z",
      })),
      original: [],
      total: matches.length,
      params: "sic=" + sic,
      attempt: 1,
    };
  });
}
const base = {
  name: "Advisers",
  question: "Who fits?",
  industries: ["70229", "64191"],
};
async function frozen(
  market: Record<string, unknown> = {},
  searchRegister = source(),
) {
  const studio = harness(createOperationCatalog({ searchRegister }));
  const defined = await studio.emit(
    "define-market",
    {},
    { ...base, ...market },
  );
  const found = await studio.emit("discover-companies", {
    market: defined.value,
  });
  const matched = await studio.emit("resolve-identity", {
    companies: found.value,
  });
  const cohort = await studio.emit("freeze-cohort", {
    identities: matched.value,
  });
  return { studio, defined, found, matched, cohort, searchRegister };
}
const names = (rows: { row?: { company_name: string }; name?: string }[]) =>
  rows.map((r) => r.row?.company_name ?? r.name);

it("describes every operation as serializable data", () => {
  const catalog = createOperationCatalog();
  const described = describeOperations(catalog);
  expect(JSON.parse(JSON.stringify(described))).toEqual(described);
  const types = describePortTypes();
  for (const operation of described) {
    for (const port of [
      ...Object.values(operation.ports.inputs),
      ...Object.values(operation.ports.outputs),
    ])
      expect(types).toHaveProperty([port.type]);
    // A new event, function or agent has no output until someone picks its data.
    if (!["event", "function", "agent"].includes(operation.id))
      expect(Object.keys(operation.ports.outputs).length).toBeGreaterThan(0);
    expect(operation.policy.retry.reason).toBeTruthy();
    expect(operation.effect === "pure").toBe(!operation.grants.length);
  }
});

it("runs a market from industries to a frozen list without a CSV", async () => {
  const { found, matched, cohort, studio } = await frozen({
    region: "London",
  });
  expect(found.port).toBe("companies");
  expect(matched.port).toBe("resolved");
  expect(cohort.port).toBe("cohort");
  expect(names(cohort.value.members)).toEqual(["Alder Search", "Cedar Funds"]);
  expect(cohort.value.excluded).toMatchObject([
    { name: "Birch Search", verdict: "exclude" },
  ]);
  expect(studio.calls.every((c) => c.grant === "companies-house.read")).toBe(
    true,
  );
});

it("replays register pages without another request", async () => {
  const { studio, defined, found, searchRegister } = await frozen();
  const calls = searchRegister.mock.calls.length;
  const again = await studio.emit("discover-companies", {
    market: defined.value,
  });
  expect(again.value).toEqual(found.value);
  expect(searchRegister).toHaveBeenCalledTimes(calls);
});

it("keeps other industries when one fails and reports the gap", async () => {
  const { found, cohort } = await frozen({}, source(["70229"]));
  expect(found.port).toBe("companies");
  expect(found.value.coverage).toMatchObject([
    { query: "70229", status: "failed", total: null },
    { query: "64191", status: "complete" },
  ]);
  expect(cohort.port).toBe("cohort");
});

it("never reports no match when a source failed or was capped", async () => {
  const failed = await frozen({ industries: ["70229"] }, source(["70229"]));
  expect(failed.found.port).toBe("unknown");
  expect(failed.cohort.port).toBe("unknown");
  const none = await frozen({ industries: ["01110"] });
  expect(none.cohort.port).toBe("empty");
  const { studio, defined } = none;
  const market = { ...defined.value, industries: ["70229"] };
  const capped = await studio.emit(
    "discover-companies",
    { market },
    { maxPerIndustry: 1 },
    { node: "capped" },
  );
  expect(capped.value.coverage).toMatchObject([
    { status: "limited", returned: 1, total: 2 },
  ]);
});

it("stops with an explicit error when the register is not connected", async () => {
  const studio = harness(createOperationCatalog());
  const market = await studio.emit("define-market", {}, base);
  await expect(
    studio.run("discover-companies", { market: market.value }),
  ).rejects.toThrow("Not connected");
});

const supplied = (...rows: string[]) => [header, ...rows].join("\n");
const line = (
  name: string,
  number: string,
  observed = "2026-05-01T00:00:00Z",
) => [name, "GB", number, "70229", "active", "list:1", observed].join(",");

it("sends supplied companies to a person and never merges on name", async () => {
  const { studio, defined, found } = await frozen();
  const list = await studio.emit(
    "import-companies",
    { market: defined.value },
    {
      csv: supplied(
        line("Alder Search", "00000001"),
        line("Birch Search", ""),
        line("Dogwood Ltd", "00000009"),
        line("Elm Ltd", "00000010", "not a date"),
      ),
    },
  );
  const all = await studio.emit("merge-companies", {
    first: found.value,
    second: list.value,
  });
  const held = await studio.emit("resolve-identity", { companies: all.value });
  expect(held.port).toBe("unknown");
  expect(held.value.accounts).toHaveLength(3);
  expect(held.value.unresolved).toHaveLength(4);

  const wait = await studio.run("review-identity", { identities: held.value });
  expect(wait).toMatchObject({ type: "wait", choices: expect.any(Array) });
  const review = (choice: string) =>
    studio.emit(
      "review-identity",
      { identities: held.value },
      {},
      {
        decision: { choice, note: "" },
      },
    );
  const linked = await review("linkExactNumbers");
  expect(linked.value.accounts).toHaveLength(3);
  expect(names(linked.value.unresolved)).toEqual([
    "Elm Ltd",
    "Birch Search",
    "Dogwood Ltd",
  ]);
  const accepted = await review("acceptSuppliedNumbers");
  expect(
    accepted.value.accounts.find(
      (a: { accountId: string }) => a.accountId === "GB:00000009",
    ),
  ).toMatchObject({ identity: "operator" });
  expect(names(accepted.value.unresolved)).toEqual(["Elm Ltd", "Birch Search"]);
  expect((await review("leaveUnresolved")).value).toEqual(held.value);
  await expect(review("mergeEverything")).rejects.toThrow("Unknown decision");
});

it("holds one supplied number with two different companies", async () => {
  const { studio, defined } = await frozen();
  const list = await studio.emit(
    "import-companies",
    { market: defined.value },
    { csv: supplied(line("One Ltd", "00000009"), line("Two Ltd", "00000009")) },
  );
  const held = await studio.emit("resolve-identity", { companies: list.value });
  const reviewed = await studio.emit(
    "review-identity",
    { identities: held.value },
    {},
    { decision: { choice: "acceptSuppliedNumbers", note: "" } },
  );
  expect(reviewed.value.accounts).toEqual([]);
  expect(reviewed.value.unresolved).toHaveLength(2);
});

it("gives a proven exclusion priority over missing evidence", async () => {
  const { cohort } = await frozen({
    attributes: [
      {
        name: "Has a website",
        when: { field: "facts.website.title", op: "present" },
      },
    ],
    exclusions: [
      {
        name: "Funds",
        when: { field: "company.name", op: "contains", value: "funds" },
      },
    ],
  });
  expect(cohort.port).toBe("unknown");
  expect(cohort.value.excluded).toMatchObject([
    { name: "Cedar Funds", verdict: "exclude", rule: "Funds" },
  ]);
  expect(cohort.value.held).toHaveLength(2);
  expect(cohort.value.held[0]).toMatchObject({
    verdict: "unknown",
    rule: "Has a website",
  });
});

it("reports review and inapplicable separately", async () => {
  const { studio, cohort } = await frozen();
  const london: Condition = {
    field: "company.region",
    op: "equals",
    value: "London",
  };
  const filtered = await studio.emit(
    "filter-cohort",
    { cohort: cohort.value },
    {
      rules: [
        {
          name: "London funds",
          appliesWhen: london,
          when: { field: "company.industries", op: "contains", value: "64191" },
          action: "review",
        },
      ],
    },
  );
  expect(filtered.port).toBe("matched");
  expect(names(filtered.value.members)).toEqual(["Cedar Funds"]);
  expect(filtered.value.held).toMatchObject([
    { name: "Alder Search", verdict: "review" },
  ]);
  expect(filtered.value.excluded).toMatchObject([
    { name: "Birch Search", verdict: "inapplicable" },
  ]);
});

it("explains one rule edit on frozen input and balances the counts", async () => {
  const { studio, defined, matched, cohort } = await frozen({
    region: "London",
  });
  const freeze = (patch: object, node: string) =>
    studio.emit(
      "freeze-cohort",
      {
        identities: {
          ...matched.value,
          market: { ...defined.value, ...patch },
        },
      },
      {},
      { node },
    );
  const edited = await freeze({ region: "Leeds" }, "edited");
  const compare = (after: typeof cohort.value, mode?: string) =>
    studio.emit(
      "compare-cohorts",
      { before: cohort.value, after },
      mode ? { mode } : {},
    );
  const result = await compare(edited.value);
  expect(result).toMatchObject({
    port: "changed",
    summary: "2 + 1 entered - 2 left = 1",
    value: {
      rulesRemoved: ["Region"],
      rulesAdded: ["Region"],
      counts: { old: 2, entries: 1, exits: 2, new: 1 },
    },
  });
  expect(result.value.companies).toMatchObject([
    {
      accountId: "GB:00000001",
      change: "left",
      cause: "rule",
      new: { rule: "Region", reason: "Registered address does not match" },
    },
    { accountId: "GB:00000003", change: "left" },
    { accountId: "GB:SC000002", change: "entered", cause: "rule" },
  ]);
  expect((await compare(cohort.value)).port).toBe("unchanged");

  const twice = await freeze({ region: null, industries: ["70229"] }, "twice");
  await expect(compare(twice.value)).rejects.toThrow("More than one rule");
  await expect(
    compare({ ...edited.value, input: "0".repeat(64) }),
  ).rejects.toThrow("different companies or evidence");
  expect((await compare(twice.value, "anyChange")).port).toBe("changed");
});

it("returns per-company results and holds failed companies", async () => {
  const { studio, cohort } = await frozen();
  const items = await studio.emit("split-cohort", { cohort: cohort.value });
  expect(items.value).toHaveLength(3);
  const [first, second, third] = items.value;
  const results = [
    { ...first, status: "complete" },
    { key: second.key, status: "failed", error: "timeout" },
    { ...third, status: "complete" },
  ];
  const collected = await studio.emit("collect-companies", {
    cohort: cohort.value,
    results,
  });
  expect(collected.value.members).toHaveLength(2);
  expect(collected.value.held).toMatchObject([
    { verdict: "unknown", reason: "Per-company step failed" },
  ]);
  await expect(
    studio.run("collect-companies", {
      cohort: cohort.value,
      results: [{ ...first, key: second.key, status: "complete" }],
    }),
  ).rejects.toThrow("changed the company");
});

it("keeps unknown through not, all, any and count", () => {
  const known: Condition = { field: "a", op: "equals", value: 1 };
  const unknown: Condition = { field: "b", op: "equals", value: 1 };
  const record = { a: 1, list: [{ k: 1 }, {}], when: "2026-05-20" };
  const test = (rule: Condition, open?: Set<string>) =>
    evaluateRule(condition.parse(rule), record, asOf, open);
  expect(test({ not: unknown })).toBeNull();
  expect(test({ all: [known, unknown] })).toBeNull();
  expect(test({ all: [{ not: known }, unknown] })).toBe(false);
  expect(test({ any: [known, unknown] })).toBe(true);
  expect(test({ any: [{ not: known }, unknown] })).toBeNull();
  const count = (atLeast: number): Condition => ({
    count: {
      field: "list",
      where: { field: "k", op: "equals", value: 1 },
      atLeast,
    },
  });
  expect(test(count(1))).toBe(true);
  expect(test(count(2))).toBeNull();
  expect(test(count(3))).toBe(false);
  expect(test(count(3), new Set(["list"]))).toBeNull();
  expect(test({ field: "when", op: "withinDays", value: 14 })).toBe(true);
  expect(test({ field: "when", op: "withinDays", value: 3 })).toBe(false);
  // Inherited properties are not evidence.
  expect(test({ field: "constructor.name", op: "present" })).toBeNull();
  let deep: Condition = known;
  for (let i = 0; i < 9; i++) deep = { not: deep };
  expect(condition.safeParse(deep).success).toBe(false);
});

it("rejects invalid input before any provider call", async () => {
  const { studio, defined } = await frozen();
  const calls = studio.calls.length;
  await expect(
    studio.run("discover-companies", {
      market: { ...defined.value, industries: ["99999999"] },
    }),
  ).rejects.toThrow("Invalid input market");
  await expect(studio.run("discover-companies")).rejects.toThrow(
    "Missing input",
  );
  await expect(
    studio.run("discover-companies", { market: defined.value, extra: 1 }),
  ).rejects.toThrow("Unknown input");
  const controller = new AbortController();
  controller.abort();
  await expect(
    studio.run(
      "discover-companies",
      { market: defined.value },
      {},
      {
        signal: controller.signal,
      },
    ),
  ).rejects.toThrow();
  expect(studio.calls).toHaveLength(calls);
});

it("runs operator code on checked company fields in a sandbox", async () => {
  const { studio, cohort } = await frozen();
  const result = await studio.emit(
    "custom-function",
    { cohort: cohort.value },
    {
      name: "Keep consultancies",
      code: `
        if (!company.industries.length)
          return { keep: null, reason: "No industry evidence" };
        return company.industries.includes("70229")
          ? { keep: true, reason: "Management consultancy" }
          : { keep: false, reason: "Different industry" };
      `,
    },
  );
  expect(result.summary).toBe("2 kept, 1 excluded, 0 held");
  expect(names(result.value.members)).toEqual(["Alder Search", "Birch Search"]);
  expect(result.value.excluded.at(-1)).toMatchObject({
    name: "Cedar Funds",
    rule: "Keep consultancies",
    reason: "Different industry",
  });
  expect(result.value.rules.at(-1)).toMatchObject({
    name: "Keep consultancies",
  });
});

it("stops a broken or unbounded custom function instead of losing companies", async () => {
  const { studio, cohort } = await frozen();
  await expect(
    studio.run(
      "custom-function",
      { cohort: cohort.value },
      { name: "Broken", code: "while (true) {}" },
    ),
  ).rejects.toThrow(
    /Broken failed on Alder Search: (The code took too long|interrupted)/,
  );
  await expect(
    studio.run(
      "custom-function",
      { cohort: cohort.value },
      { name: "Bad answer", code: "return true;" },
    ),
  ).rejects.toThrow("return { keep, reason }");
});
