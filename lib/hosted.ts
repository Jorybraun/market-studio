// Hosted production runs on Vercel with Postgres. Local studio stays SQLite.
export function databaseUrl() {
  return (
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    ""
  );
}

export function migrationUrl() {
  return (
    process.env.DATABASE_URL_UNPOOLED ||
    process.env.POSTGRES_URL_NON_POOLING ||
    databaseUrl()
  );
}

export const hosted = () =>
  process.env.VERCEL === "1" || process.env.STUDIO_HOSTED === "1";

export const tenantId = () =>
  (process.env.STUDIO_TENANT_ID || "algo-soup").trim() || "algo-soup";

export function publicOrigin() {
  const explicit = process.env.STUDIO_PUBLIC_ORIGIN?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const vercel =
    process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  return vercel ? "https://" + vercel.replace(/^https?:\/\//, "") : "";
}

export function spendCapUsd() {
  const raw = process.env.STUDIO_SPEND_CAP_USD;
  if (raw === undefined || raw === "") return 5;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0)
    throw Error("STUDIO_SPEND_CAP_USD must be a non-negative number");
  return value;
}

export function spendCapMicros() {
  return Math.round(spendCapUsd() * 1_000_000);
}
