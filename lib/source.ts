import { parse } from "csv-parse/sync";
import { z } from "zod";
import type { Market, Row } from "./contracts";
import { hostedPreview } from "./preview";
export const header =
  "company_name,jurisdiction,registration_number,industry_code,status,source_ref,observed_at";
export function readCSV(text: string, m: Market) {
  const lines: string[][] = parse(text, {
    bom: true,
    skip_empty_lines: true,
    max_record_size: 32000,
  });
  const fields = lines.shift()?.map((v) => v.trim()) ?? [];
  if (!lines.length || lines.length > 50000)
    throw Error("Supply 1–50,000 data rows");
  if (
    new Set(fields).size !== fields.length ||
    fields.some(
      (f) => ![...header.split(","), "region", "company_number"].includes(f),
    )
  )
    throw Error("Unknown or duplicate CSV header. Use the template.");
  const keys = fields.filter((v) =>
    ["company_number", "registration_number"].includes(v),
  );
  if (keys.length === 2 && m.mapping.id === "standard")
    throw Error("Two number columns. Choose one explicitly in Mapping.");
  const number = m.mapping.id === "standard" ? keys[0] : m.mapping.id;
  if (
    !number ||
    !keys.includes(number) ||
    header
      .split(",")
      .some((v) => v !== "registration_number" && !fields.includes(v))
  )
    throw Error("Missing required column or mapping. Use the template.");
  return {
    mapping: number,
    rows: lines.map((line) => {
      const row: Row = Object.fromEntries(
        fields.map((key, i) => [key, line[i]]),
      );
      return { ...row, registration_number: row[number] } as Row;
    }),
    original: lines.map(
      (line) =>
        Object.fromEntries(fields.map((key, i) => [key, line[i]])) as Row,
    ),
  };
}
const registry = z.object({
  hits: z.int().nonnegative(),
  items: z
    .array(
      z.looseObject({
        company_name: z.string().optional(),
        company_number: z.string().optional(),
        company_status: z.string().optional(),
        sic_codes: z.array(z.string()).optional(),
        registered_office_address: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .optional(),
});
export function query(m: Market, sic: string, start: number, size: number) {
  return new URLSearchParams({
    sic_codes: sic,
    company_status: m.statuses[0],
    size: String(size),
    start_index: String(start),
    ...(m.region ? { location: m.region } : {}),
  }).toString();
}
export async function search(
  m: Market,
  sic: string,
  start: number,
  size: number,
  attempts: number,
  allowed: boolean,
  active = () => true,
) {
  if (hostedPreview())
    throw Error("Live registry reads are off in this preview");
  const key = process.env.COMPANIES_HOUSE_KEY;
  if (!key || !allowed)
    throw Error("Companies House disconnected or read permission missing");
  const params = query(m, sic, start, size);
  for (let i = 1; i <= attempts; i++) {
    if (!active()) throw Error("Paused");
    const res = await fetch(
      "https://api.company-information.service.gov.uk/advanced-search/companies?" +
        params,
      {
        headers: {
          Authorization: "Basic " + Buffer.from(key + ":").toString("base64"),
        },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      },
    ).catch(() => null);
    if (res?.ok) {
      const parsed = registry.safeParse(await res.json());
      if (!parsed.success) throw Error("Unexpected registry schema");
      const { hits, items = [] } = parsed.data;
      if (
        items.length > size ||
        (items.length && start + items.length > hits) ||
        (!items.length && start < hits)
      )
        throw Error("Incomplete registry response");
      const observed_at = new Date().toISOString();
      const rows = items.map((item) => ({
        company_name: item.company_name ?? "",
        registration_number: item.company_number ?? "",
        jurisdiction: "GB",
        status: item.company_status ?? "",
        industry_code: item.sic_codes?.join(";") ?? "",
        region: Object.values(item.registered_office_address ?? {})
          .filter((v) => typeof v === "string")
          .join(", "),
        source_ref: item.company_number
          ? "https://find-and-update.company-information.service.gov.uk/company/" +
            encodeURIComponent(item.company_number)
          : "",
        observed_at,
      }));
      return { rows, original: items, total: hits, params, attempt: i };
    }
    const retry = res?.headers.get("retry-after");
    const delay = retry
      ? /^\d+$/.test(retry)
        ? Number(retry) * 1000
        : Date.parse(retry) - Date.now()
      : 500 * 2 ** i;
    if (
      i === attempts ||
      (res && res.status < 500 && res.status !== 429) ||
      !Number.isFinite(delay) ||
      delay > 10000
    )
      throw Error(
        "Registry unavailable · " +
          (res?.status ?? "timeout") +
          " · attempt " +
          i,
      );
    await new Promise((r) => setTimeout(r, Math.max(500, delay)));
  }
  throw Error("Read limit");
}

const profile = z.object({
  company_name: z.string(),
  company_number: z.string(),
  company_status: z.string().default(""),
  sic_codes: z.array(z.string()).default([]),
  registered_office_address: z.record(z.string(), z.unknown()).default({}),
});
// Returns null when the register has no company with this number.
export async function lookupCompany(number: string, signal: AbortSignal) {
  if (hostedPreview())
    throw Error("Live registry reads are off in this preview");
  const key = process.env.COMPANIES_HOUSE_KEY;
  if (!key) throw Error("Companies House disconnected");
  const res = await fetch(
    "https://api.company-information.service.gov.uk/company/" +
      encodeURIComponent(number),
    {
      headers: {
        Authorization: "Basic " + Buffer.from(key + ":").toString("base64"),
      },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    },
  );
  if (res.status === 404) return null;
  if (!res.ok) throw Error("Registry unavailable: " + res.status);
  const c = profile.parse(await res.json());
  return {
    company_name: c.company_name,
    registration_number: c.company_number,
    jurisdiction: "GB",
    status: c.company_status,
    industry_code: c.sic_codes.join(";"),
    region: Object.values(c.registered_office_address)
      .filter((v) => typeof v === "string")
      .join(", "),
    source_ref:
      "https://find-and-update.company-information.service.gov.uk/company/" +
      encodeURIComponent(c.company_number),
    observed_at: new Date().toISOString(),
  };
}
