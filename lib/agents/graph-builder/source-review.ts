import { plan, webUrl, withinPath } from "../../ingest/plan";
import { digest } from "../../workflow/json";
import type { GraphDefinition, GraphNode, Json } from "../../workflow/contract";

// Installed adapters only. No credentials, grants, external requests or claim
// that a particular site, dataset or provider will return evidence.
export type SourceAccess = {
  pageReader: boolean;
  companiesHouse: boolean;
  collection: boolean;
  registryCollection: boolean;
};

type Card = Extract<GraphNode, { kind: "operation" }>;
type Choice = {
  name: string;
  scope: string[];
  issue?: string;
};
const strings = (value?: Json) =>
  Array.isArray(value)
    ? value.filter((x): x is string => typeof x === "string")
    : [];

function choices(node: Card, access: SourceAccess): Choice[] {
  const { operation, config } = node;
  const unavailable = "Collection is unavailable in this workspace.";
  const noRegistry = "Companies House is unavailable in this workspace.";
  const noReader = "The public page reader is unavailable in this workspace.";
  if (operation === "define-sources") {
    const sources = plan.shape.sources.safeParse(config.sources);
    if (!sources.success) return []; // The operation schema reports invalid cards.
    return sources.data.map((s): Choice => {
      switch (s.kind) {
        case "search":
          return {
            name: "Web search · " + s.id,
            scope: [
              ...s.queries,
              s.results +
                " results per query · read up to " +
                s.read +
                " pages",
              ...(s.exclude.length ? ["Exclude " + s.exclude.join(", ")] : []),
            ],
            issue: s.account
              ? "Paid search is outside Eve’s planning scope."
              : !access.collection
                ? unavailable
                : !s.queries.length
                  ? "Specify the exact searches instead of relying on fallback clues."
                  : undefined,
          };
        case "website":
          return {
            name: "Website · " + s.id,
            scope: [
              ...s.seeds,
              "Path " +
                s.path +
                " · up to " +
                s.pages +
                " pages · depth " +
                s.depth,
            ],
            issue: !access.collection
              ? unavailable
              : s.seeds.some((url) => !withinPath(new URL(url), s.path))
                ? "Keep every address within the proposed site path."
                : undefined,
          };
        case "registry":
          return {
            name: "Companies House · " + s.id,
            scope: [
              "SIC " +
                s.sic.join(", ") +
                " · " +
                s.status +
                " · up to " +
                s.records +
                " records",
            ],
            issue: !access.collection
              ? unavailable
              : !access.registryCollection
                ? noRegistry
                : undefined,
          };
        case "monid":
          return {
            name: "Monid · " + s.id,
            scope: [],
            issue: "This connector is unsupported for collection.",
          };
      }
    });
  }
  if (operation === "documents-from-sources" && node.revision === 1) {
    const { maxPages, charactersPerPage } = config;
    return [
      {
        name: "Saved website excerpts",
        scope: [
          typeof maxPages === "number" && typeof charactersPerPage === "number"
            ? `Up to ${maxPages} saved ${maxPages === 1 ? "page" : "pages"}, ${charactersPerPage} characters per page.`
            : "Check the saved page and character limits.",
          "Uses the connected collection only. No new requests or permissions.",
          "Only approved public HTTPS pages qualify. Search results, registry records and unsafe pages are excluded.",
          "Partial can mean gaps, shortened text or omitted pages. Unavailable means no usable excerpt.",
        ],
      },
    ];
  }
  if (operation === "collect-sources")
    return [
      {
        name: "Source collection",
        scope: ["From the connected plan · separate permission required"],
        issue: access.collection ? undefined : unavailable,
      },
    ];
  if (operation === "discover-companies")
    return [
      {
        name: "Companies House discovery",
        scope: [
          "Market input · up to " +
            (config.maxPerIndustry ?? 200) +
            " per industry",
        ],
        issue: access.companiesHouse ? undefined : noRegistry,
      },
    ];
  if (operation === "tool") {
    const settings = Array.isArray(config.settings)
      ? config.settings.flatMap((x) =>
          x &&
          typeof x === "object" &&
          !Array.isArray(x) &&
          typeof x.value === "string" &&
          x.value.trim()
            ? [{ name: x.name, value: x.value }]
            : [],
        )
      : [];
    // The runner drops blanks and uses Object.fromEntries. Reflect the last
    // effective value on inherited cards, and refuse ambiguous new settings.
    const effective = new Map(settings.map(({ name, value }) => [name, value]));
    const duplicate =
      effective.size !== settings.length
        ? "Specify each tool setting only once."
        : undefined;
    if (config.tool === "read-page") {
      const address = effective.get("url") ?? "";
      const runtime = /\{[a-zA-Z0-9.]+\}/.test(address);
      const parsed = webUrl(address);
      const valid =
        runtime ||
        (parsed?.protocol === "https:" &&
          !parsed.port &&
          !/[?#]/.test(address));
      return [
        {
          name: "Public page",
          scope: valid
            ? [
                "url · " + address,
                ...(runtime
                  ? [
                      "Address depends on input. Review the destination before granting access.",
                    ]
                  : []),
              ]
            : [],
          issue:
            duplicate ??
            (!access.pageReader
              ? noReader
              : !valid
                ? "Specify one public HTTPS page without credentials, port, query or fragment."
                : undefined),
        },
      ];
    }
    return [
      {
        name: "Companies House search",
        scope: [...effective].flatMap(([name, value]) =>
          name === "industry" || name === "region"
            ? [name + " · " + value]
            : [],
        ),
        issue: duplicate ?? (access.companiesHouse ? undefined : noRegistry),
      },
    ];
  }
  if (operation !== "agent") return [];
  const pages = strings(config.allowedPages);
  const sites = strings(config.sites);
  return strings(config.tools).flatMap((tool): Choice[] => {
    if (tool === "read-page")
      return [
        {
          name: "Public page reader",
          scope: [
            ...sites.map((site) => "Site · " + site),
            ...pages,
            ...(!pages.length && !sites.length ? ["Any public site"] : []),
          ],
          issue: !access.pageReader
            ? noReader
            : !pages.length && !sites.length
              ? "Limit page reading to specific sites or pages."
              : undefined,
        },
      ];
    if (tool === "search-companies-house")
      return [
        {
          name: "Companies House search",
          scope: ["Agent selects search terms at run time"],
          issue: access.companiesHouse ? undefined : noRegistry,
        },
      ];
    return [];
  });
}

export function sourceReview(
  graphs: Map<string, GraphDefinition>,
  access: SourceAccess,
  before?: Map<string, GraphDefinition>,
) {
  const sources = [];
  const problems: string[] = [];
  for (const [graph, definition] of graphs) {
    for (const node of definition.nodes) {
      if (node.kind !== "operation") continue;
      const selections = choices(node, access);
      if (!selections.length) continue;
      const prior = before?.get(graph)?.nodes.find((n) => n.id === node.id);
      const changed =
        !prior ||
        prior.kind !== "operation" ||
        prior.operation !== node.operation ||
        digest(choices(prior, access)) !== digest(selections);
      const why =
        node.brief.trim() ||
        (node.operation === "agent" && typeof node.config.goal === "string"
          ? node.config.goal.trim()
          : "");
      const against =
        node.operation === "define-sources" ? strings(node.config.against) : [];
      sources.push({
        graph,
        step: node.id,
        title: node.title,
        why,
        against,
        selections,
      });
      if (changed && before) {
        if (
          !why &&
          !["collect-sources", "documents-from-sources"].includes(
            node.operation,
          )
        )
          problems.push(
            node.id +
              ": Explain why these sources answer the goal in the card brief.",
          );
        for (const { name, issue } of selections)
          if (issue) problems.push(node.id + " / " + name + ": " + issue);
      }
    }
  }
  return { sources, problems };
}
