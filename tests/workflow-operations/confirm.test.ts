import { expect, test, vi } from "vitest";
import { createOperationCatalog } from "../../lib/workflow-operations";
import type { OperationContext } from "../../lib/workflow/contract";

const now = "2026-01-01T00:00:00.000Z";
const row = (name: string, number = "", ref = "") => ({
  company_name: name,
  registration_number: number,
  jurisdiction: "GB",
  industry_code: "",
  status: "",
  region: "",
  source_ref: ref,
  observed_at: now,
});
const site = (name: string, number = "") => ({
  basis: "asserted" as const,
  source: "search1",
  document: 1,
  row: row(name, number, `https://${name}/page`),
});
const context = {
  runId: "run",
  asOf: now,
  path: ["confirm"],
  signal: new AbortController().signal,
  effect: async (
    _: unknown,
    call: (s: AbortSignal) => Promise<{ value: unknown }>,
  ) => (await call(new AbortController().signal)).value,
} as unknown as OperationContext;

test("a website is confirmed only by one printed number that the register knows", async () => {
  const pages: Record<string, string> = {
    "https://one.example/privacy":
      "Registered in England, company number 01234567.",
    "https://two.example/":
      "Company number 01111111. Our partner has company number 02222222.",
    "https://gone.example/": "Company number 09999999.",
  };
  const readPage = vi.fn(async (url: string) => {
    if (!pages[url]) throw Error("404");
    return { url, text: pages[url] };
  });
  const lookupCompany = vi.fn(async (number: string) =>
    number === "01234567"
      ? { ...row("ONE LTD", number), status: "active" }
      : null,
  );
  const catalog = createOperationCatalog({ readPage, lookupCompany });
  const market = await catalog.get("define-market@1")!.run(context, {
    config: {
      name: "M",
      question: "Which companies?",
      jurisdiction: "GB",
      industries: ["70229"],
    },
    inputs: {},
  });
  if (market.type !== "emit") throw Error("No market");
  const result = await catalog.get("confirm-companies@1")!.run(context, {
    config: { pages: ["/", "/privacy"] },
    inputs: {
      companies: {
        market: market.value,
        listings: ["one", "two", "gone", "none"].map((n) =>
          site(n + ".example"),
        ),
        coverage: [],
      },
    },
  });
  expect(result).toMatchObject({
    port: "companies",
    summary: "1 of 4 websites confirmed on the register",
    value: {
      listings: [
        {
          basis: "asserted",
          document: 1,
          row: { registration_number: "01234567" },
        },
        { row: { registration_number: "" } },
        { row: { registration_number: "" } },
        { row: { registration_number: "" } },
        { basis: "register", row: { company_name: "ONE LTD" } },
      ],
      coverage: [
        {
          status: "limited",
          returned: 1,
          total: 4,
          issue: "1 sites could not be read",
        },
      ],
    },
  });
  expect(lookupCompany.mock.calls.map(([n]) => n)).toEqual([
    "01234567",
    "09999999",
  ]);
});

test("pages that share a site or a company are looked up once", async () => {
  const keys: string[] = [];
  const once = {
    ...context,
    effect: async (
      { key }: { key: string },
      call: (s: AbortSignal) => Promise<{ value: unknown }>,
    ) => {
      if (keys.includes(key)) throw Error("Duplicate effect key " + key);
      keys.push(key);
      return (await call(new AbortController().signal)).value;
    },
  } as unknown as OperationContext;
  const catalog = createOperationCatalog({
    readPage: async (url: string) => ({
      url,
      text: "Company number 01234567.",
    }),
    lookupCompany: async (number: string) => ({
      ...row("ONE LTD", number),
      status: "active",
    }),
  });
  const market = await catalog.get("define-market@1")!.run(context, {
    config: {
      name: "M",
      question: "Which companies?",
      jurisdiction: "GB",
      industries: ["70229"],
    },
    inputs: {},
  });
  if (market.type !== "emit") throw Error("No market");
  const result = await catalog.get("confirm-companies@1")!.run(once, {
    config: { pages: ["/"] },
    inputs: {
      companies: {
        market: market.value,
        listings: ["one", "one", "alias"].map((n) => site(n + ".example")),
        coverage: [],
      },
    },
  });
  expect(result).toMatchObject({
    summary: "3 of 3 websites confirmed on the register",
  });
  expect(keys).toEqual([
    "site:https://one.example",
    "company:01234567",
    "site:https://alias.example",
  ]);
});

test("a page printing several numbers names no company", async () => {
  const page = (id: number) => ({
    id,
    kind: "page",
    source: "search1",
    url: `https://site${id}.example/page`,
    observed: now,
  });
  const company = (document: number, number: string) => ({
    document,
    number,
    name: "Page",
    basis: "number on page",
    sic: "",
    status: "",
    region: "",
  });
  const catalog = createOperationCatalog({
    ingest: {
      documents: () => [page(1), page(2)],
      companies: () => [
        company(1, "01111111"),
        company(1, "02222222"),
        company(2, "03333333"),
      ],
      site: (url: string) => new URL(url).hostname,
    } as never,
  });
  const market = await catalog.get("define-market@1")!.run(context, {
    config: {
      name: "M",
      question: "Which companies?",
      jurisdiction: "GB",
      industries: ["70229"],
    },
    inputs: {},
  });
  if (market.type !== "emit") throw Error("No market");
  const result = await catalog.get("companies-from-sources@1")!.run(context, {
    config: {},
    inputs: {
      run: {
        run: 1,
        version: 1,
        status: "complete",
        market: market.value,
        coverage: [],
      } as never,
    },
  });
  if (result.type !== "emit") throw Error("No companies");
  expect(result.value).toMatchObject({
    listings: [
      { document: 2, row: { registration_number: "03333333" } },
      {
        document: 1,
        row: { company_name: "site1.example", registration_number: "" },
      },
    ],
  });
});
