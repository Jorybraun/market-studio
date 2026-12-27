import { afterEach, expect, it, vi } from "vitest";
import { collect, open, readiness } from "../../lib/ingest/collect";
import { newSource, plan, type Source } from "../../lib/ingest/plan";
import { Ingest } from "../../lib/ingest/store";
import { Store } from "../../lib/store";

type State = ReturnType<typeof open>;

afterEach(() => {
  vi.unstubAllEnvs();
});

const paid = {
  ...newSource("search", []),
  account: true,
  queries: ["UK buy-side advisers"],
  read: 10,
} as Source;

const paidPlan = plan.parse({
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
});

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
  const version = ingest.save(paidPlan, 0);
  const run = () =>
    ingest.start(version, [paid.id], false, crypto.randomUUID());
  const first = run();
  const reserve = (id: number) => ingest["reservePaid"](id, paid.id, 100);
  for (let i = 0; i < 11; i++) reserve(first);
  expect(() => reserve(first)).toThrow("Paid call limit reached");
  ingest.control(first, "stop", ingest.run(first).epoch);
  expect(() => reserve(run())).toThrow("Paid call limit reached");
});

// Dies after the next paid call is counted and returns what was saved.
async function crash(state: State) {
  let saved: State | undefined;
  const context = {
    plan: paidPlan,
    signal: new AbortController().signal,
    reserve: () => {},
    checkpoint: (v: State) => {
      saved = structuredClone(v);
      throw Error("crash");
    },
  };
  await expect(collect(paid, state, context)).rejects.toThrow("crash");
  // Any further paid call would crash again.
  return collect(paid, saved!, context);
}
const interrupted = "interrupted after sending, may have been charged";

it("does not repeat a paid search that a restart interrupted", async () => {
  vi.stubEnv("CONTEXT_DEV_API_KEY", "test-key");
  vi.stubEnv("STUDIO_CONTEXT_DEV_CALLS", "11");
  const { state, documents } = await crash(open(paid));
  expect(documents).toEqual([]);
  expect(state).toMatchObject({
    status: "failed",
    skipped: { [interrupted]: 1 },
  });
});

it("keeps the search result when a restart interrupts its paid page read", async () => {
  vi.stubEnv("CONTEXT_DEV_API_KEY", "test-key");
  vi.stubEnv("STUDIO_CONTEXT_DEV_CALLS", "11");
  const { state, documents } = await crash({
    ...open(paid),
    cursor: 1,
    sector: 1,
    results: [
      {
        url: "https://adviser.example/",
        title: "Adviser",
        description: "Buy-side work",
        published: null,
        query: "UK buy-side advisers",
      },
    ],
  });
  expect(documents).toMatchObject([
    { kind: "result", title: "Adviser", receipt: { unread: interrupted } },
  ]);
  expect(state.status).not.toBe("open");
  expect(state.status).not.toBe("failed");
  expect(state.sent).toBeUndefined();
});
