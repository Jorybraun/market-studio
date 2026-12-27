import { afterEach, expect, it, vi } from "vitest";
import { readiness } from "../../lib/ingest/collect";
import { newSource, plan, type Source } from "../../lib/ingest/plan";
import { Ingest } from "../../lib/ingest/store";
import { Store } from "../../lib/store";

afterEach(() => vi.unstubAllEnvs());

const paid = {
  ...newSource("search", []),
  account: true,
  queries: ["UK buy-side advisers"],
  read: 10,
} as Source;

it("allows paid search only within the operator's call limit", () => {
  vi.stubEnv("CONTEXT_DEV_API_KEY", "test-key");
  for (const off of ["", "0", "-1", "1.5", "many"]) {
    vi.stubEnv("STUDIO_CONTEXT_DEV_CALLS", off);
    expect(readiness(paid)).toMatch("Paid sources disabled");
  }
  vi.stubEnv("STUDIO_CONTEXT_DEV_CALLS", "10");
  expect(readiness(paid)).toMatch("11 paid calls, above the limit of 10");
  vi.stubEnv("STUDIO_CONTEXT_DEV_CALLS", "11");
  expect(readiness(paid)).toBeUndefined();
  expect(readiness(newSource("monid", []))).toMatch("Paid sources disabled");
  vi.stubEnv("CONTEXT_DEV_API_KEY", "");
  expect(readiness(paid)).toMatch("CONTEXT_DEV_API_KEY");
});

it("counts paid calls across every run in the workspace", () => {
  vi.stubEnv("CONTEXT_DEV_API_KEY", "test-key");
  vi.stubEnv("STUDIO_CONTEXT_DEV_CALLS", "11");
  const ingest = new Ingest(new Store(":memory:"));
  const version = ingest.save(
    plan.parse({
      schemaVersion: 1,
      kind: "ingestion",
      revision: 1,
      name: "Paid",
      brief: {
        question: "Advisers?",
        geography: "any",
        clues: ["buy-side adviser"],
        against: [],
      },
      sources: [paid],
      limits: { attempts: 1, paidCalls: 0 },
    }),
    0,
  );
  const run = () =>
    ingest.start(version, [paid.id], false, crypto.randomUUID());
  const first = run();
  const reserve = (id: number) => ingest["reservePaid"](id, paid.id, 100);
  for (let i = 0; i < 11; i++) reserve(first);
  expect(() => reserve(first)).toThrow("Paid call limit reached");
  ingest.control(first, "stop", ingest.run(first).epoch);
  expect(() => reserve(run())).toThrow("Paid call limit reached");
});
