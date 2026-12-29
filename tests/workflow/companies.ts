import { appendFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { body, catalogOf, emit, graph, op, operation, port } from "./fixture";

export const broken = "00000137";

/** Logs each provider call, so a test can count repeats across processes. */
export const companyCatalog = (
  log: string,
  pause?: { beforeSend: string; afterSend: string[] },
) =>
  catalogOf(
    operation(
      "enrich",
      { inputs: { in: port("company") }, outputs: { out: port("fact") } },
      async (context, { inputs }) => {
        const number = String(inputs.in);
        const value = await context.effect(
          { key: "read", grant: "web", maxCostMicros: 10, input: number },
          async () => {
            // The child is killed while these reservations are still open.
            if (pause?.beforeSend === number) await delay(60_000);
            appendFileSync(log, number + "\n");
            if (pause?.afterSend.includes(number)) await delay(60_000);
            return { value: "read " + number, costMicros: 1, receipt: null };
          },
        );
        if (number === broken) throw Error("No website");
        return emit(value);
      },
      { effect: "read", grants: ["web"] },
    ),
  );

export const company = graph(
  "company",
  { item: port("company") },
  { result: port("fact") },
  [op("enrich")],
  ["input.item > enrich.in", "enrich.out > output.result"],
);
export const market = graph(
  "market",
  { items: port("Item<company>[]") },
  { results: port("ItemResult<fact>[]") },
  [
    body("each", "foreach", "company", {
      maxItems: 250,
      concurrency: 5,
      onItemFailure: "collect",
    }),
  ],
  ["input.items > each.items", "each.results > output.results"],
);
