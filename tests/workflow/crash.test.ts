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

  // Occupy all five slots at both sides of the provider boundary. The
  // journal alone cannot tell which requests reached the provider.
  const finished = 65;
  const [beforeSend, ...afterSend] = items
    .slice(finished, finished + 5)
    .map((item) => item.value);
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
      beforeSend,
      ...afterSend,
    ],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  onTestFinished(() => void worker.kill("SIGKILL"));
  const sent = () => readFileSync(log, "utf8").trim().split("\n");
  await expect
    .poll(
      async () => {
        if ((await storage.outcomes(id)).length !== finished) return false;
        const open = (await storage.effects(id)).filter(
          (e) => e.state === "started",
        );
        return (
          open.length === 5 && sent().length === finished + afterSend.length
        );
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  worker.kill("SIGKILL");
  await once(worker, "exit");
  expect((await storage.outcomes(id)).length).toBe(finished);
  expect(sent()).not.toContain(beforeSend);
  expect(sent()).toEqual(expect.arrayContaining(afterSend));

  await expect
    .poll(async () => (await drain(), (await summary(session, id)).status), {
      timeout: 15_000,
    })
    .toBe("held");
  // Calls in flight when the process died have no known outcome.
  const holds = await storage.holds(id);
  expect(holds.map(({ path }) => path[1]).sort()).toEqual(
    [beforeSend, ...afterSend].map((n) => "item:GB:" + n),
  );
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
  for (const number of sent()) calls.set(number, (calls.get(number) ?? 0) + 1);
  expect(calls.size).toBe(250);
  for (const { value } of items)
    expect(calls.get(value)).toBe(afterSend.includes(value) ? 2 : 1);

  const { size } = calls;
  expect(await workflow.replay(id)).toMatchObject({
    status: "same",
    changes: [],
    missing: [],
  });
  expect(sent()).toHaveLength(size + afterSend.length);
}, 60_000);
