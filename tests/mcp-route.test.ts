import { afterEach, expect, test, vi } from "vitest";

vi.mock("../lib/workflow-server", () => ({
  workflowServer: async () => ({ storage: {} }),
  testData: () => true,
}));
import { POST } from "../app/api/mcp/route";

const token = "t".repeat(40);
const post = (headers: Record<string, string> = {}) => {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  return POST(
    new Request("http://127.0.0.1:4180/api/mcp", {
      method: "POST",
      body,
      headers: {
        host: "127.0.0.1:4180",
        "content-type": "application/json",
        "content-length": String(body.length),
        accept: "application/json, text/event-stream",
        authorization: "Bearer " + token,
        ...headers,
      },
    }),
  );
};
afterEach(() => vi.unstubAllEnvs());

test("MCP is off until a token is set", async () => {
  vi.stubEnv("STUDIO_MCP_TOKEN", "");
  expect((await post()).status).toBe(503);
});

test("MCP is off in a hosted preview", async () => {
  vi.stubEnv("CURSOR_APP_ID", "app_preview");
  vi.stubEnv("STUDIO_MCP_TOKEN", token);
  expect((await post()).status).toBe(503);
});

test("MCP accepts only a local client with the token", async () => {
  vi.stubEnv("STUDIO_MCP_TOKEN", token);
  const ok = await post();
  expect(ok.status).toBe(200);
  expect(JSON.stringify(await ok.json())).toContain("claim_draft");
  expect((await post({ authorization: "Bearer nope" })).status).toBe(401);
  expect((await post({ host: "evil.example" })).status).toBe(403);
  expect((await post({ origin: "http://127.0.0.1:4180" })).status).toBe(403);
});
