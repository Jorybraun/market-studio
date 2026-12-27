import { spendCapMicros } from "./hosted";
import { postgresQueryable } from "./db/postgres";
import { hosted } from "./hosted";

export class SpendExceeded extends Error {
  override name = "SpendExceeded";
}

const memory = { spent: 0 };

export async function spentMicros() {
  if (!hosted()) return memory.spent;
  const row = await postgresQueryable.one<{ spent: string | number }>(
    "select coalesce(sum(micros),0) spent from studio_spend",
  );
  return Number(row?.spent ?? 0);
}

export async function assertSpendAvailable(reserveMicros: number) {
  const cap = spendCapMicros();
  const spent = await spentMicros();
  if (spent + reserveMicros > cap)
    throw new SpendExceeded(
      "The environment spend cap of $" +
        (cap / 1_000_000).toFixed(2) +
        " is used up",
    );
}

export async function recordSpend(
  micros: number,
  model?: string,
  receipt?: string,
) {
  if (!Number.isFinite(micros) || micros < 0) return;
  if (!hosted()) {
    memory.spent += micros;
    return;
  }
  await postgresQueryable.write(
    "insert into studio_spend(micros,model,receipt,created) values(?,?,?,?)",
    Math.round(micros),
    model ?? null,
    receipt ?? null,
    new Date().toISOString(),
  );
}

export function resetLocalSpend() {
  memory.spent = 0;
}
