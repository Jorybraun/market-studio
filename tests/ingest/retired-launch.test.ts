import { afterEach, expect, it, vi } from "vitest";
import { POST } from "../../app/api/ingest/route";

afterEach(() => vi.unstubAllEnvs());

const retired = [
  ["STUDIO_FIXTURE_ORIGIN", "http://127.0.0.1:4197"],
  ["STUDIO_TEST_DATA", "1"],
  ["STUDIO_EVE_SIMULATION", "1"],
] as const;

it.each(retired)(
  "refuses %s before reading an acquisition request",
  async (key, value) => {
    for (const [name] of retired) vi.stubEnv(name, undefined);
    vi.stubEnv("STUDIO_PRIVATE_ORIGIN_FILE", undefined);
    vi.stubEnv("STUDIO_HOSTED", undefined);
    vi.stubEnv("VERCEL", undefined);
    vi.stubEnv(key, value);
    const host = "127.0.0.1:4189";
    const origin = "http://" + host;
    // No executable payload even if this guard regresses.
    const body = JSON.stringify({ op: "start" });
    const request = new Request(origin + "/api/ingest", {
      method: "POST",
      body,
      headers: {
        host,
        origin,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body)),
      },
    });
    const response = await POST(request);
    expect(response.status).toBe(409);
    expect(request.bodyUsed).toBe(false);
    expect(await response.json()).toEqual({
      error: "Retired preview settings cannot access sources.",
    });
  },
);
