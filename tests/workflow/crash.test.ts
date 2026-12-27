import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, onTestFinished, test } from "vitest";
import { broken, company, companyCatalog, market } from "./companies";
import { connect, save, summary, workspace } from "./workspace";

const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));

test("a killed worker resumes 250 companies without repeating a finished one", async () => {
  const file = workspace();
  const log = file + ".log";
  const session = connect(file, companyCatalog(log), { leaseMs: 1000 });
  const { storage, workflow, drain } = session;
  const ref = await save(session, company, market);
  const items = Array.from({ length: 250 }, (_, i) => {
    const number = String(i + 1).padStart(8, "0");
    return { key: "GB:" + number, value: number };
  });
  const { id } = await workflow.start({
    ...ref,
    event: { id: "market-1", type: "market.approved" },
    inputs: { items },
    grants: [{ id: "web", budgetMicros: 10_000 }],
  });

  const worker = spawn(
    process.execPath,
    [
      "--no-warnings",
      "--experimental-transform-types",
      "--import",
      here("typescript-loader.mjs"),
      here("crash-worker.ts"),
      file,
      log,
    ],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  onTestFinished(() => void worker.kill("SIGKILL"));
  await expect
    .poll(async () => (await storage.outcomes(id)).length, { timeout: 15_000 })
    .toBeGreaterThan(60);
  worker.kill("SIGKILL");
  await once(worker, "exit");
  const finished = (await storage.outcomes(id)).length;
  expect(finished).toBeLessThan(249);

  await expect
    .poll(async () => (await drain(), (await summary(session, id)).status), {
      timeout: 15_000,
    })
    .toBe("held");
  // Calls in flight when the process died have no known outcome.
  const holds = await storage.holds(id);
  expect(holds.length).toBeGreaterThan(0);
  expect(holds.length).toBeLessThanOrEqual(5);
  expect(holds.every(({ kind }) => kind === "effect")).toBe(true);
  expect(await storage.outcomes(id)).toHaveLength(249 - holds.length);
  for (const hold of holds)
    await storage.decide(hold.id, { choice: "retry", note: "", by: "Ana" });
  await drain();

  const { status, outputs } = await summary(session, id);
  expect(status).toBe("complete");
  const results = outputs!.results as { key: string; status: string }[];
  expect(results.map(({ key }) => key)).toEqual(items.map(({ key }) => key));
  expect(results.filter((item) => item.status !== "complete")).toEqual([
    { key: "GB:" + broken, status: "failed", error: "No website" },
  ]);

  const calls = new Map<string, number>();
  for (const number of readFileSync(log, "utf8").trim().split("\n"))
    calls.set(number, (calls.get(number) ?? 0) + 1);
  const interrupted = new Set(
    holds.map(({ path }) => path[1].replace("item:GB:", "")),
  );
  expect(calls.size).toBe(250);
  for (const [number, count] of calls)
    expect(count).toBe(interrupted.has(number) ? 2 : 1);

  const { size } = calls;
  expect(await workflow.replay(id)).toMatchObject({
    status: "same",
    changes: [],
    missing: [],
  });
  expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(
    size + holds.length,
  );
}, 60_000);
