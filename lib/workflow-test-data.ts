import { jevVersion, jevVersionHash } from "./agents/workflow-models";
import type { Ingest } from "./ingest/store";
import { agentVersion, type ResearchModel } from "./research";
import type { Store } from "./store";
import type { GraphDefinition } from "./workflow";
import type { AgentModel, OperationDependencies } from "./workflow-operations";
import type { Documents } from "./workflow-operations/values";
import { researchModelKey } from "./workflow-operations/dependencies";
import { researchModelRefs } from "./workflow-operations/models";

// Fictional companies and stand-in models, used only with STUDIO_TEST_DATA=1.
// They let a saved graph run without a provider or model call.
const companies = [
  {
    name: "Alder Search",
    number: "00000001",
    industry: "70229",
    region: "London",
    text: "We identify acquisition targets for corporate buyers.",
  },
  {
    name: "Birch Partners",
    number: "00000002",
    industry: "70229",
    region: "Leeds",
    text: "We prepare statutory accounts for small firms.",
  },
  {
    name: "Cedar Advisory",
    number: "00000003",
    industry: "70229",
    region: "London",
    text: null,
  },
  {
    name: "Dogwood Digital",
    number: "00000004",
    industry: "62020",
    region: "London",
    text: "We find acquisition targets for software investors.",
  },
  {
    name: "Elm Systems",
    number: "00000005",
    industry: "62020",
    region: "Bristol",
    text: "We maintain office networks for schools.",
  },
];

const whole = (text: string) => ({
  excerpt: text,
  locator: { start: 0, end: Array.from(text).length },
});

function researchModel(
  role: "reader" | "verifier",
  answer: (text: string) => object,
): ResearchModel {
  return {
    version: agentVersion(role, role + "-model", "service_offering"),
    complete: async ({ input }) =>
      JSON.stringify(answer(JSON.parse(input).document.text)),
  };
}

// Searches when it may, then quotes the first line of each document it has.
const testAgent: AgentModel = {
  version: {
    model: researchModelRefs.reader,
    revision: 1,
    maxInputBytes: 200_000,
    maxOutputTokens: 4000,
    timeoutMs: 1000,
    price: { input: 0, output: 0 },
  },
  worstCost: () => 0,
  complete: async ({ input }) => {
    const { inputs, history, outputs, tools } = JSON.parse(input);
    const given = [
      ...Object.values(inputs),
      ...history,
    ] as Partial<Documents>[];
    const documents = given.flatMap((item) => item.documents ?? []);
    const [output] = outputs;
    const answer = () => {
      const records = documents.map(({ text, ...source }) => {
        const quote = text.split("\n")[0];
        return {
          key: source.url ?? quote,
          value: Object.fromEntries(
            output.fields
              .filter((f: { kind: string }) => f.kind === "text")
              .slice(0, 1)
              .map((f: { name: string }) => [
                f.name,
                { value: quote, evidence: [{ ...source, quote }] },
              ]),
          ),
        };
      });
      return {
        action: "answer",
        output: output.name,
        value: output.list ? records : records[0].value,
      };
    };
    const search = "search-companies-house";
    const next =
      !history.length && tools.some((t: { name: string }) => t.name === search)
        ? { action: "tool", tool: search, args: { industry: "70229" } }
        : documents.length
          ? answer()
          : { action: "unanswered", reason: "No documents to quote" };
    return { text: JSON.stringify(next), costMicros: 0, receipt: "test-data" };
  },
};

const contacts = companies.map((c) => ({
  accountId: "GB:" + c.number,
  name: "Sam " + c.name.split(" ")[0],
  role: "Founder",
  email: `sam@company-${c.number}.example`,
}));

// Adds fictional contacts, so the outbound graph has someone to write to.
export const withTestContacts = (graph: GraphDefinition): GraphDefinition => ({
  ...graph,
  nodes: graph.nodes.map((n) =>
    n.kind === "operation" && n.operation === "choose-contact"
      ? { ...n, config: { ...n.config, contacts } }
      : n,
  ),
});

export function testDependencies(
  store: Store,
  ingest: Ingest,
): OperationDependencies {
  return {
    ingest,
    searchRegister: async (market, sic, start, size) => {
      const found = companies.filter(
        (c) =>
          c.industry === sic &&
          (!market.region ||
            c.region.toLowerCase() === market.region.toLowerCase()),
      );
      return {
        rows: found.slice(start, start + size).map((c) => ({
          company_name: c.name,
          registration_number: c.number,
          jurisdiction: "GB",
          status: "active",
          industry_code: c.industry,
          region: c.region,
          source_ref: "https://register.example/" + c.number,
          observed_at: new Date().toISOString(),
        })),
        original: [],
        total: found.length,
        params: "sic=" + sic,
        attempt: 1,
      };
    },
    driveSources: async (run) => {
      for (const { source } of store.many<{ source: string }>(
        "select source from ingest_sources where run=?",
        run,
      ))
        for (const [position, c] of companies.entries())
          if (c.text)
            ingest.document(run, source, {
              kind: "page",
              url: `https://company-${c.number}.example/`,
              title: c.name,
              publisher: c.name,
              dated: "2026-01-01",
              dateBasis: "publication",
              text: c.text,
              raw: Buffer.from(c.text),
              receipt: {
                query: "A search the operator approved",
                position: position + 1,
              },
              companies: [
                {
                  number: c.number,
                  name: c.name,
                  basis: "number on page",
                  status: "active",
                  region: c.region,
                  sic: c.industry,
                  excerpt: c.text,
                },
              ],
            });
      store.write(
        "update ingest_sources set state=json_set(state,'$.status','complete') where run=?",
        run,
      );
      store.write("update ingest_runs set status='complete' where id=?", run);
    },
    // The search above already returns every fictional company.
    lookupCompany: async () => null,
    readPage: async () => {
      throw Error("No other test pages");
    },
    researchModels: new Map([
      [
        researchModelKey(researchModelRefs.reader, "service_offering"),
        researchModel("reader", (text) => {
          const [, workflow, client] = /^We (.+) for (.+)\.$/.exec(text)!;
          return {
            state: "observed",
            applicability: "applicable",
            polarity: "affirmed",
            value: {
              kind: "service_offering",
              workflow,
              client,
              promisedOutput: null,
            },
            eventTime: null,
            passage: whole(text),
          };
        }),
      ],
      [
        researchModelKey(researchModelRefs.verifier, "service_offering"),
        researchModel("verifier", (text) => ({
          verdict: "supported",
          reason: "entailed",
          passage: whole(text),
          probabilities: { supported: 0.9, contradicted: 0.05, unknown: 0.05 },
        })),
      ],
    ]),
    agentModels: new Map([[testAgent.version.model, testAgent]]),
    // Stands in for Jev. It takes the first route when a verified fact mentions
    // acquisitions and the second when a fact says something else.
    decisionModels: new Map([
      [
        jevVersionHash,
        {
          version: jevVersion,
          complete: async ({ evidence, options }) => {
            const facts = (
              evidence as { content: { status?: string; value?: unknown } }[]
            ).filter((e) => e.content.status === "supported");
            const [first, second] = Object.keys(options);
            const choice = !facts.length
              ? "unknown"
              : JSON.stringify(facts).includes("acquisition")
                ? first
                : second;
            return {
              choice,
              probabilities: { [choice]: 0.92 },
              costMicros: 0,
              receipt: "test-data",
            };
          },
        },
      ],
    ]),
  };
}
