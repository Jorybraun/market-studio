import { spendCapMicros } from "./hosted";
import { postgresQueryable } from "./db/postgres";
import { hosted } from "./hosted";

export class SpendExceeded extends Error {
  override name = "SpendExceeded";
}

const memory = {
  spent: 0,
  reserved: 0,
  reservations: new Map<number, number>(),
};
// Never reuse an ID after a reset. Zero is reserved for direct charges.
let nextReservation = 1;
let localChain = Promise.resolve();

function capError() {
  const cap = spendCapMicros();
  return new SpendExceeded(
    "The environment spend cap of $" +
      (cap / 1_000_000).toFixed(2) +
      " is used up",
  );
}

export async function spentMicros() {
  if (!hosted()) return memory.spent + memory.reserved;
  const row = await postgresQueryable.one<{ spent: string | number }>(
    "select coalesce(sum(micros),0) spent from studio_spend",
  );
  return Number(row?.spent ?? 0);
}

async function withLocalLock<T>(fn: () => Promise<T> | T) {
  const run = localChain.then(fn, fn);
  localChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Reserve worst-case cost before a paid call. Returns a reservation id. */
export async function reserveSpend(reserveMicros: number) {
  if (!Number.isFinite(reserveMicros) || reserveMicros < 0)
    throw Error("Invalid spend reservation");
  const cap = spendCapMicros();
  if (!hosted())
    return withLocalLock(() => {
      if (memory.spent + memory.reserved + reserveMicros > cap)
        throw capError();
      const id = nextReservation++;
      memory.reservations.set(id, reserveMicros);
      memory.reserved += reserveMicros;
      return id;
    });
  return postgresQueryable.tx(async () => {
    await postgresQueryable.one("select pg_advisory_xact_lock(872314)");
    const spent = await spentMicros();
    if (spent + reserveMicros > cap) throw capError();
    return postgresQueryable.write(
      "insert into studio_spend(micros,model,receipt,created) values(?,?,?,?)",
      Math.round(reserveMicros),
      "reservation",
      "reserved",
      new Date().toISOString(),
    );
  });
}

export async function settleSpend(
  reservation: number,
  micros: number,
  model?: string,
  receipt?: string,
) {
  const actual =
    Number.isFinite(micros) && micros >= 0 ? Math.round(micros) : 0;
  if (!hosted())
    return withLocalLock(() => {
      if (reservation !== 0) {
        const held = memory.reservations.get(reservation);
        if (held === undefined) throw Error("Unknown spend reservation");
        memory.reservations.delete(reservation);
        memory.reserved -= held;
      }
      memory.spent += actual;
    });
  if (!reservation) {
    await postgresQueryable.write(
      "insert into studio_spend(micros,model,receipt,created) values(?,?,?,?)",
      actual,
      model ?? null,
      receipt ?? null,
      new Date().toISOString(),
    );
    return;
  }
  await postgresQueryable.write(
    "update studio_spend set micros=?,model=?,receipt=? where id=?",
    actual,
    model ?? null,
    receipt ?? null,
    reservation,
  );
}

export async function assertSpendAvailable(reserveMicros: number) {
  const reservation = await reserveSpend(reserveMicros);
  await settleSpend(reservation, 0);
}

export async function recordSpend(
  micros: number,
  model?: string,
  receipt?: string,
) {
  await settleSpend(0, micros, model, receipt);
}

export function resetLocalSpend() {
  memory.spent = 0;
  memory.reserved = 0;
  memory.reservations.clear();
}
