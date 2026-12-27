import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const nextBin = require.resolve("next/dist/bin/next");
const hosted = Boolean(process.env.CURSOR_APP_ID);
const host = hosted ? "0.0.0.0" : "127.0.0.1";
const port = process.env.PORT || "4180";

const child = spawn(
  process.execPath,
  [nextBin, "start", "-H", host, "-p", String(port)],
  { stdio: "inherit", env: process.env },
);
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
