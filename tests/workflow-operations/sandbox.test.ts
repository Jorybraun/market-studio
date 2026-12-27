import { expect, it } from "vitest";
import { sandbox } from "../../lib/workflow-operations/sandbox";

const asOf = "2026-01-02T03:04:05.000Z";

it("gives custom code no route to the real clock", async () => {
  const call = await sandbox(
    `const parent = Object.getPrototypeOf(Date);
    return [
      new Date().toISOString(),
      new Date(Date.now()).toISOString(),
      new (new Date().constructor)().toISOString(),
      typeof parent.now,
      new Date("2020-05-06").getUTCFullYear(),
      new Date() instanceof Date,
    ];`,
    asOf,
  );
  expect(call({})).toEqual([asOf, asOf, asOf, "undefined", 2020, true]);
});

it("stops code that never ends", async () => {
  const call = await sandbox("while (true) {}", asOf);
  expect(() => call({})).toThrow("took too long");
});
