import { afterEach, expect, it, vi } from "vitest";
import { readiness } from "../../lib/ingest/collect";
import { newSource, type Source } from "../../lib/ingest/plan";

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
