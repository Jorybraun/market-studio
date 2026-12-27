import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const nextBin = require.resolve("next/dist/bin/next");
const hosted = Boolean(process.env.CURSOR_APP_ID);
const host = hosted ? "0.0.0.0" : "127.0.0.1";
const port = hosted && process.env.PORT ? process.env.PORT : "4180";

const child = spawn(
  process.execPath,
  [nextBin, "start", "-H", host, "-p", String(port)],
  { stdio: "inherit", env: process.env },
);

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill(signal);
  });
}

child.on("exit", (code, signal) => {
  if (signal) {
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
