import { afterEach, expect, it, vi } from "vitest";
import { toPostgres } from "../lib/db/sql";
import { spendCapUsd } from "../lib/hosted";
import { guarded } from "../app/api/guard";
import { uiAuthorized } from "../lib/access";
import { resetLocalSpend, reserveSpend, settleSpend } from "../lib/spend";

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
