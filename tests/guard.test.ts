import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { guarded } from "../app/api/guard";

const request = (host: string, origin: string, length = "8") =>
  new Request("http://localhost:4180/api", {
    method: "POST",
    headers: {
      host,
      origin,
      "content-length": length,
      "content-type": "application/json",
      "x-forwarded-host": "studio.example",
    },
  });
afterEach(() => vi.unstubAllEnvs());

it("keeps the default workspace loopback-only", () => {
  vi.stubEnv("STUDIO_PRIVATE_ORIGIN_FILE", undefined);
  vi.stubEnv("CURSOR_APP_ID", undefined);
  expect(guarded(request("localhost:4180", "http://localhost:4180"), 8)).toBe(
    true,
  );
  expect(guarded(request("localhost:4180", "http://localhost:4181"), 8)).toBe(
    false,
  );
  expect(guarded(request("studio.example", "https://studio.example"), 8)).toBe(
    false,
  );
});

it("lets a hosted preview accept same-origin writes without matching Host", () => {
  vi.stubEnv("CURSOR_APP_ID", "app_preview");
  const hosted = request("provider.internal", "https://studio.example");
  hosted.headers.set("sec-fetch-site", "same-origin");
  expect(guarded(hosted, 8)).toBe(true);
  hosted.headers.set("sec-fetch-site", "cross-site");
  expect(guarded(hosted, 8)).toBe(false);
  const noSite = request("provider.internal", "https://studio.example");
  expect(guarded(noSite, 8)).toBe(true);
  const missing = request("provider.internal", "https://studio.example");
  missing.headers.delete("origin");
  expect(guarded(missing, 8)).toBe(false);
});

it("requires an explicit HTTPS origin, isolated storage and bounded requests behind a private gateway", () => {
  const directory = mkdtempSync(join(tmpdir(), "studio-test-"));
  const file = join(directory, "origin");
  const origin = "https://studio.example";
  const valid = request("studio.example", origin);
  try {
    vi.stubEnv("STUDIO_PRIVATE_ORIGIN_FILE", file);
    vi.stubEnv("STUDIO_DIRECTORY", directory);
    expect(guarded(valid, 8)).toBe(false);
    for (const invalid of [
      "*",
      "null",
      "http://studio.example",
      origin + "/path",
    ]) {
      writeFileSync(file, invalid);
      expect(guarded(valid, 8)).toBe(false);
    }
    writeFileSync(file, origin + "\n");
    expect(guarded(valid, 8)).toBe(true);
    expect(guarded(request("127.0.0.1:4190", origin), 8)).toBe(true);
    const internal = "http://localhost:4260";
    const proxy = request("localhost:4260", internal);
    proxy.headers.set("sec-fetch-site", "same-origin");
    proxy.headers.set("x-studio-origin", encodeURIComponent(origin));
    expect(guarded(proxy, 8)).toBe(false);
    vi.stubEnv("STUDIO_PRIVATE_PROXY_ORIGIN", internal);
    expect(guarded(proxy, 8)).toBe(true);
    expect(guarded(proxy, 7)).toBe(false);
    for (const [header, value] of [
      ["host", "localhost:4261"],
      ["origin", "http://localhost:4261"],
      ["origin", "https://other.example"],
      ["sec-fetch-site", "cross-site"],
      ["x-studio-origin", encodeURIComponent("https://other.example")],
      ["x-studio-origin", ""],
      ["sec-fetch-site", ""],
    ]) {
      const invalid = proxy.clone();
      invalid.headers.set(header, value);
      expect(guarded(invalid, 8)).toBe(false);
    }
    expect(guarded(valid, 7)).toBe(false);
    expect(guarded(request("studio.example", origin, "-1"), 8)).toBe(false);
    expect(guarded(request("localhost:4180", "http://localhost:4180"), 8)).toBe(
      false,
    );
    expect(guarded(request("other.example", origin), 8)).toBe(false);
    expect(
      guarded(request("studio.example", origin + ".other.example"), 8),
    ).toBe(false);
    vi.stubEnv("STUDIO_DIRECTORY", undefined);
    expect(guarded(valid, 8)).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
