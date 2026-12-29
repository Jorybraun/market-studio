import { afterEach, expect, it, vi } from "vitest";
import { toPostgres } from "../lib/db/sql";
import { spendCapUsd } from "../lib/hosted";
import { guarded } from "../app/api/guard";
import { uiAuthorized } from "../lib/access";
import {
  recordSpend,
  resetLocalSpend,
  reserveSpend,
  settleSpend,
  spentMicros,
} from "../lib/spend";

afterEach(() => {
  vi.unstubAllEnvs();
  resetLocalSpend();
});

it("translates sqlite placeholders and json_extract for postgres", () => {
  expect(toPostgres("select * from t where id=?")).toBe(
    "select * from t where id=$1",
  );
  expect(
    toPostgres("select json_extract(definition,'$.name') from g"),
  ).toContain("definition");
});

it("defaults the hosted spend cap to five dollars and fails closed", async () => {
  vi.stubEnv("STUDIO_SPEND_CAP_USD", undefined);
  expect(spendCapUsd()).toBe(5);
  const reservation = await reserveSpend(5_000_000);
  await settleSpend(reservation, 5_000_000, "test", "r");
  await expect(reserveSpend(1)).rejects.toThrow(/spend cap/);
});

it("keeps overlapping calls reserved until each settles its own bill", async () => {
  vi.stubEnv("STUDIO_SPEND_CAP_USD", "1");
  const [small, large] = await Promise.all([
    reserveSpend(100_000),
    reserveSpend(900_000),
  ]);
  await settleSpend(small, 10_000);
  expect(await spentMicros()).toBe(910_000);
  await expect(reserveSpend(90_001)).rejects.toThrow(/spend cap/);
  await recordSpend(1);
  expect(await spentMicros()).toBe(910_001);
  await settleSpend(large, 125_000);
  expect(await spentMicros()).toBe(135_001);
  await expect(settleSpend(small, 0)).rejects.toThrow(/reservation/);
  expect(await spentMicros()).toBe(135_001);
});

it("a stale settlement cannot release a new reservation after a reset", async () => {
  const stale = await reserveSpend(500);
  resetLocalSpend();
  const current = await reserveSpend(100);
  await expect(settleSpend(stale, 0)).rejects.toThrow(/reservation/);
  expect(await spentMicros()).toBe(100);
  await settleSpend(current, 0);
  expect(await spentMicros()).toBe(0);
});

it("refuses anonymous hosted UI and API access", () => {
  vi.stubEnv("STUDIO_HOSTED", "1");
  vi.stubEnv("STUDIO_ACCESS_TOKEN", "a".repeat(32));
  const anonymous = new Request("https://studio.example/api/workflow", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": "2",
      origin: "https://studio.example",
    },
  });
  expect(uiAuthorized(anonymous)).toBe(false);
  expect(guarded(anonymous, 8)).toBe(false);
  const signed = new Request("https://studio.example/api/workflow", {
    method: "POST",
    headers: {
      authorization: "Bearer " + "a".repeat(32),
      "content-type": "application/json",
      "content-length": "2",
      origin: "https://studio.example",
      "sec-fetch-site": "same-origin",
    },
  });
  vi.stubEnv("STUDIO_PUBLIC_ORIGIN", "https://studio.example");
  expect(uiAuthorized(signed)).toBe(true);
  expect(guarded(signed, 8)).toBe(true);
});
