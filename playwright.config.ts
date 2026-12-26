import { defineConfig } from "@playwright/test";
import { resolve } from "node:path";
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
      STUDIO_DIRECTORY: resolve(".studio", "tests", String(Date.now())),
      COMPANIES_HOUSE_KEY: "",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
