import { defineConfig } from "@playwright/test";
import { resolve } from "node:path";
// The server and Playwright workers evaluate this config in separate processes.
process.env.STUDIO_TEST_ID ??= String(Date.now());
const workspace = resolve(
  ".studio",
  "tests",
  String(Number(process.env.STUDIO_TEST_ID)),
);
export default defineConfig({
  testDir: "browser",
  workers: 1,
  timeout: 45000,
  use: {
    baseURL: "http://127.0.0.1:4189",
    viewport: { width: 1360, height: 864 },
    contextOptions: { reducedMotion: "reduce" },
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npx next start -H 127.0.0.1 -p 4189",
    url: "http://127.0.0.1:4189",
    reuseExistingServer: false,
    env: {
      STUDIO_DIRECTORY: workspace,
      STUDIO_MCP_TOKEN: "browser-test-token-browser-test-token",
      // The browser job is local only. Never inherit a live agent connection.
      AI_GATEWAY_API_KEY: "",
      VERCEL_OIDC_TOKEN: "",
      VERCEL: "",
      STUDIO_AGENT_BASE_URL: "",
      STUDIO_AGENT_API_KEY: "",
      STUDIO_MCP_GRANTS: "",
      COMPANIES_HOUSE_KEY: "",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
