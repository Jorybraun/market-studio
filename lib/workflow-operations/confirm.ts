import { z } from "zod";
import { companyNumbers } from "../ingest/extract";
import { defineOperation, toJson } from "./define";
import { need, type OperationDependencies } from "./dependencies";
import type { Coverage, Listing } from "./values";

type Printed = { numbers: string[]; url: string | null; unread?: boolean };
type Row = Listing["row"];

// UK companies must print their number on their website, often on these pages.
const usualPages = [
  "/",
  "/contact",
  "/privacy-policy",
  "/privacy",
  "/terms",
  "/terms-and-conditions",
  "/legal",
];

export const confirmOperations = (dependencies: OperationDependencies) => [
  defineOperation({
    id: "confirm-companies",
    title: "Confirm websites on the register",
    description:
      "Find the company number each website prints, then look it up on Companies House. A site that prints none, or several, stays unresolved.",
    config: z.strictObject({
      pages: z
        .array(z.string().regex(/^\/[\w./-]*$/))
        .min(1)
        .max(12),
      maxSites: z.int().min(1).max(100).default(25),
    }),
    defaultConfig: { pages: usualPages },
    inputs: { companies: { type: "company-list" } },
    outputs: { companies: "company-list" },
    effect: "read",
    grants: ["source.read", "companies-house.read"],
    policy: {
      authority: "code",
      budget: "No spend. At most the listed pages for each site.",
      retry: {
        automatic: true,
        reason: "Each read is public and has its own key.",
      },
      sideEffect: "Reads public web pages and the company register.",
      trace: "Sites confirmed and not confirmed.",
      requires: ["readPage", "lookupCompany", "COMPANIES_HOUSE_KEY"],
    },
    async run({ context, config, inputs: { companies } }) {
      const readPage = need(dependencies.readPage, "page reader");
      const lookup = need(
        dependencies.lookupCompany,
        "company register lookup",
      );
      const known = new Set(
        companies.listings
          .filter((l) => l.basis === "register")
          .map((l) => l.row.registration_number),
      );
      // Several pages can share a site or a company. Read each one once.
      const printed = new Map<string, Printed>();
      const rows = new Map<string, Row | { issue: string } | null>();
      const added: Listing[] = [];
      let sites = 0;
      let confirmed = 0;
      let failed = 0;
      let skipped = 0;
      let unread = 0;
      const listings: Listing[] = [];
      for (const listing of companies.listings) {
        if (listing.basis === "register") {
          listings.push(listing);
          continue;
        }
        if (sites >= config.maxSites) {
          skipped++;
          listings.push(listing);
          continue;
        }
        sites++;
        let number = listing.row.registration_number;
        if (!number && URL.canParse(listing.row.source_ref)) {
          const { origin } = new URL(listing.row.source_ref);
          const { numbers, unread: noPages } =
            printed.get(origin) ??
            ((await context.effect(
              {
                key: "site:" + origin,
                grant: "source.read",
                maxCostMicros: 0,
                input: toJson({ origin, pages: config.pages }),
              },
              async (signal) => {
                const value: Printed = {
                  numbers: [],
                  url: null,
                  unread: true,
                };
                for (const path of config.pages) {
                  // A missing page is normal. Try the next one.
                  const page = await readPage(origin + path, signal).catch(
                    () => null,
                  );
                  signal.throwIfAborted();
                  if (page) value.unread = false;
                  const found = page ? companyNumbers(page.text) : [];
                  if (!found.length) continue;
                  value.numbers = found.map((f) => f.number);
                  value.url = origin + path;
                  break;
                }
                return { value, costMicros: 0, receipt: { url: value.url } };
              },
            )) as Printed);
          if (noPages && !printed.has(origin)) unread++;
          printed.set(origin, { numbers, url: null, unread: noPages });
          if (numbers.length === 1) number = numbers[0];
        }
        if (!number) {
          listings.push(listing);
          continue;
        }
        const seen = rows.get(number);
        const row =
          seen !== undefined
            ? seen
            : ((await context.effect(
                {
                  key: "company:" + number,
                  grant: "companies-house.read",
                  maxCostMicros: 0,
                  input: toJson({ number }),
                },
                async (signal) => {
                  const value = await lookup(number, signal).catch(() => {
                    signal.throwIfAborted();
                    return { issue: "Register read failed" };
                  });
                  return {
                    value: toJson(value),
                    costMicros: 0,
                    receipt: { number },
                  };
                },
              )) as Row | { issue: string } | null);
        rows.set(number, row);
        if (row && "issue" in row) failed++;
        if (!row || "issue" in row) {
          listings.push(listing);
          continue;
        }
        confirmed++;
        listings.push({
          ...listing,
          row: { ...listing.row, registration_number: row.registration_number },
        });
        if (known.has(row.registration_number)) continue;
        known.add(row.registration_number);
        added.push({
          basis: "register",
          source: "companies-house",
          document: null,
          row,
        });
      }
      const coverage: Coverage = {
        source: "companies-house",
        query: "Company numbers printed on websites",
        status: failed ? "failed" : skipped || unread ? "limited" : "complete",
        returned: confirmed,
        total: sites + skipped,
        issue:
          [
            failed && failed + " register reads failed",
            unread && unread + " sites could not be read",
            skipped && skipped + " sites over the limit",
          ]
            .filter(Boolean)
            .join("; ") || null,
      };
      return {
        port: "companies",
        value: {
          ...companies,
          listings: [...listings, ...added],
          coverage: [...companies.coverage, coverage],
        },
        summary: `${confirmed} of ${sites} websites confirmed on the register`,
      };
    },
  }),
];
