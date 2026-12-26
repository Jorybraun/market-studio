import {
  coverageAt,
  evaluateMarket,
  ukBuySideMarket,
  type CoverageSnapshot,
  type MarketObservation,
} from "../../lib/ingest/market";
import type { Company, DocumentDetail } from "../../lib/ingest/plan";
import { resolveCompanies } from "../../lib/registry/identity";
import { sha256 } from "../../lib/research/passages";

const observed = "2026-02-10T09:00:00.000Z";
const cutoffAt = "2026-02-11T12:00:00.000Z";
const market = ukBuySideMarket("2026-02-01T12:00:00.000Z");

export function original(
  id: number,
  source: string,
  title: string,
  url: string,
  raw: string,
  kind: DocumentDetail["kind"],
  seen = observed,
): DocumentDetail {
  return {
    id,
    source,
    title,
    url,
    raw,
    kind,
    observed: seen,
    publisher: new URL(url).hostname,
    origin: "fixture",
    hash: sha256(raw),
    text: raw,
    receipt: { source, id },
    change: "new",
    mentions: [],
    dated: kind === "page" ? "2026-02-05" : null,
    dateBasis: kind === "page" ? "publication" : null,
  };
}

const firms = [
  {
    name: "Alder Quay Search Ltd",
    number: "00142008",
    host: "alderquay",
    buyers: true,
  },
  {
    name: "Moorlight Partners Ltd",
    number: "SC010284",
    host: "moorlight",
    buyers: true,
  },
  {
    name: "Finch Beacon Ltd",
    number: "03921007",
    host: "finchbeacon",
    buyers: false,
  },
];

const checks = [
  {
    id: "search",
    kind: "search",
    scope: "UK acquisition advisers · first page",
    returned: 1,
  },
  {
    id: "register",
    kind: "registry",
    scope: "GB register · corporate finance advisers",
    returned: firms.length,
  },
  {
    id: "services",
    kind: "website",
    scope: "Service page for each legal entity",
    returned: firms.length,
  },
] as const;
const coverage: CoverageSnapshot = {
  marketId: market.id,
  revision: market.revision,
  runId: 1,
  planVersion: 1,
  origin: "fixture",
  cutoffAt,
  scheduled: checks.map(({ id, kind, scope }) => ({
    id,
    kind,
    source: id,
    scope,
    sourceRevision: 1,
    connectorRevision: 2,
  })),
  receipts: checks.map(({ id, returned }) => ({
    id: "discovery-" + id,
    runId: 1,
    checkId: id,
    observedAt: observed,
    requests: returned,
    returned,
    usd: 0,
    status: id === "search" ? "limited" : "complete",
    total: id === "search" ? null : returned,
    exhausted: id !== "search",
    reason: id === "search" ? "Page cap reached" : null,
    cursor: null,
  })),
};

export function discover() {
  const { checks } = coverageAt(coverage);
  const companies: Company[] = [];
  const observations: MarketObservation[] = [];
  const documents: DocumentDetail[] = [];
  function add(doc: DocumentDetail) {
    documents.push(doc);
    const check = checks.find((c) => c.id === doc.source)!;
    return {
      document: doc.id,
      hash: doc.hash,
      observedAt: doc.observed,
      runId: coverage.runId,
      origin: coverage.origin,
      receiptId: check.receipt!.id,
      checkId: check.id,
      id: "membership-" + doc.id,
      eventAt: null,
      verifiedAt: cutoffAt,
      supersededAt: null,
    };
  }

  for (const [index, { number, name, host, buyers }] of firms.entries()) {
    const accountKey = "GB:" + number;
    const profile = original(
      index + 1,
      "register",
      name + " · Register",
      "https://register.example/" + number,
      JSON.stringify(
        {
          company_number: number,
          company_name: name,
          company_status: "active",
        },
        null,
        2,
      ),
      "record",
    );
    companies.push({
      number,
      name,
      basis: "register",
      status: "active",
      sic: "",
      region: "",
      url: profile.url,
      excerpt: profile.text,
      observed,
      document: profile.id,
    });
    const excerpt = buyers
      ? "We identify acquisition targets for buyers."
      : "We advise sellers only.";
    const service = original(
      index + 11,
      "services",
      name + " · Services",
      "https://" + host + ".example/services",
      name + " · " + number + "\n" + excerpt,
      "page",
    );
    observations.push(
      {
        ...add(profile),
        accountKey,
        field: "status",
        basis: "register",
        value: "active",
        locator: "company_status",
      },
      {
        ...add(service),
        accountKey,
        field: "service_offering",
        basis: "first_party",
        excerpt,
        locator: "line 2",
        value: buyers ? "buy_side_acquisition_search" : "sell_side_only",
      },
    );
  }
  const result = original(
    21,
    "search",
    "Adviser directory · Search result",
    "https://search.example/advisers",
    "Alder Quay Search Ltd · Independent adviser",
    "result",
  );
  add(result);
  companies.push({
    number: "",
    name: firms[0].name,
    basis: "number on page",
    status: "",
    sic: "",
    region: "",
    url: result.url,
    excerpt: result.text,
    observed,
    document: result.id,
  });

  const registry = resolveCompanies(companies);
  const accounts = registry.accounts.map(
    ({ id, number, namespace, legalName, status }) => {
      const { decision, eligibility } = evaluateMarket({
        market,
        accountKey: id,
        observations,
        coverage,
      });
      return {
        id,
        number,
        namespace,
        legalName,
        status,
        decision,
        sources: eligibility.flatMap((rule) =>
          rule.facts.map((fact) => fact.document),
        ),
      };
    },
  );
  return {
    market,
    cutoffAt,
    accounts,
    checks,
    unresolved: registry.reviews.map(({ observation, reason }) => ({
      name: observation.company.name,
      document: observation.company.document,
      reason,
    })),
    originals: documents.map((document) => {
      const check = checks.find((c) => c.id === document.source)!;
      return {
        document,
        receipt: check.receipt!.id,
        connector: check.connectorRevision,
        event: null,
      };
    }),
  };
}
