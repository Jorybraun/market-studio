import { wrapLanguageModel } from "ai";
import { mockModel } from "eve/evals";
import { z } from "zod";
import { jevVersion, jevVersionHash } from "./agents/workflow-models";
import type { Ingest } from "./ingest/store";
import { agentVersion, type ResearchModel } from "./research";
import type { Store } from "./store";
import type { GraphDefinition } from "./workflow";
import type { StudyState } from "./workflow/enrichment-study";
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

// The second site in each market contradicts the reader's first impression.
// A third company has only a register row. No production provider uses these.
const operations = [
  {
    name: "Drift Ice Cream",
    number: "00000011",
    industry: "10520",
    region: "Leeds",
    text: "We copy amended orders by hand for the packing team.",
  },
  {
    name: "Glacier Kitchen",
    number: "00000012",
    industry: "10520",
    region: "York",
    text: "We automatically sync revised orders for the packing team.",
  },
  {
    name: "Summit Scoops",
    number: "00000013",
    industry: "10520",
    region: "York",
    text: null,
  },
  {
    name: "Oakline Heating",
    number: "00000021",
    industry: "43220",
    region: "Leeds",
    text: "We copy paper job sheets by hand for the billing team.",
  },
  {
    name: "Nightjar Systems",
    number: "00000022",
    industry: "80200",
    region: "York",
    text: "We automatically sync signed jobs for the billing team.",
  },
  {
    name: "Vale Service",
    number: "00000023",
    industry: "43220",
    region: "York",
    text: null,
  },
];

const whole = (text: string) => ({
  excerpt: text,
  locator: { start: 0, end: Array.from(text).length },
});

function researchModel(
  role: "reader" | "verifier",
  answer: (text: string) => object,
  kind: "service_offering" | "workflow_step" = "service_offering",
): ResearchModel {
  return {
    version: agentVersion(role, role + "-model", kind),
    complete: async ({ input }) =>
      JSON.stringify(answer(JSON.parse(input).document.text)),
  };
}

const fixturePages = operations.flatMap((c) => {
  if (!c.text) return [];
  const process = c.industry === "10520" ? "Order amendments" : "Job sheets";
  return [
    {
      url: "https://company-" + c.number + ".example/",
      text: [c.name, process, c.text].join("\n"),
    },
  ];
});
// These pages are available only by URL, outside the discovery fixtures.
fixturePages.push(
  {
    url: "https://linen.example/dispatch",
    text: "Willow Linen\nLinen dispatch\nThe dispatch team scans each clean linen cage at the depot.\nDispatch team",
  },
  {
    url: "https://linen.example/returns",
    text: "Willow Linen\nReturned stock\nThe returns desk reconciles missing cages before billing.\nReturns desk",
  },
);

const hasTextField = (
  output: { fields: { name: string; kind: string }[] },
  name: string,
) => output?.fields.some((f) => f.kind === "text" && f.name === name);

// An offline protocol fixture. Its choices test the graph, not model quality.
function testDesign(
  brief: StudyState,
  tools: { kind: string; result: { contrary?: number; both?: number } }[],
) {
  const inspect = (kind: string) => ({ action: "inspect", kind });
  if (!tools.length) return inspect("workflow_step");
  const evidence = tools[0].result;
  const previous = brief.history.at(-1);
  const revise = previous?.review.verdict === "revise";
  const alternative = (evidence.contrary ?? 0) + (evidence.both ?? 0) > 0;
  const kind = revise
    ? previous.proposal.kind
    : brief.history.length
      ? "service_offering"
      : alternative
        ? "existing_solution"
        : "staffing_role";
  if (!tools.some((t) => t.kind === kind)) return inspect(kind);
  const owner = kind === "staffing_role";
  const customer = kind === "service_offering";
  return {
    action: "propose",
    proposal: {
      kind,
      question: customer
        ? "Which channel owns the customer order?"
        : owner
          ? "Who is responsible for resolving exceptions?"
          : "Which handoffs already have an integration?",
      source: owner ? "job posting" : "company publication",
      field: customer
        ? "Seller of record"
        : owner
          ? "Team responsible for exceptions"
          : "Named integration and rollout date",
      identityCheck:
        revise || customer
          ? "Confirm the exact registration number, operating site and publication date."
          : "Check the company name.",
      rationale: customer
        ? "The distributor may handle changes."
        : owner
          ? "Find the team responsible before inferring a gap."
          : "Contrary evidence warrants a check for existing automation.",
      alternative: customer
        ? "An intermediary owns this channel."
        : "A separate service provider may own the task.",
      disproof: customer
        ? "The terms identify a different contracting party."
        : "A current contract assigns the work to another team.",
      experiment:
        "On ten held-out companies, compare verified fields with and without the additional source and check every entity match.",
      metric: "verified coverage",
    },
  };
}

// Scripted transport for native Eve tools. No provider, network credentials
// or prompt matching. Older saved cards still use their original fixtures.
function testLanguageModel() {
  const model = mockModel({
    modelId: "studio-card-simulation",
    async respond({ lastUserMessage, toolResults }) {
      const ask = (name: string, input: Record<string, unknown> = {}) => ({
        toolCalls: [{ name, input }],
      });
      const task = JSON.parse(lastUserMessage ?? "{}");
      const result = (name: string) => toolResults.find((r) => r.name === name);
      if (task.role === "designer" || task.role === "critic") {
        const critic = task.role === "critic";
        const script = critic ? testVerifier : testAgent;
        // Reuse only the fixture answer generator from revision 1. Eve
        // supplies actual tool results and controls the next step.
        const tools = toolResults
          .filter((r) => r.name === "inspect_coverage")
          .map((r) => r.output);
        const answer = await script.complete({
          input: JSON.stringify({ ...task, tools }),
          system: "Offline study fixture",
          signal: new AbortController().signal,
          schema: {},
        });
        const reply = JSON.parse(answer.text);
        if (critic) return ask("review_test", reply);
        if (reply.action === "inspect")
          return ask("inspect_coverage", { kind: reply.kind });
        if (reply.action === "propose")
          return ask("propose_test", { proposal: reply.proposal });
        if (reply.action === "stop") return ask("stop");
        throw Error("Invalid fixture design");
      }
      if (task.assignment) {
        const { tools, choices, skills = [] } = task.assignment;
        const loaded = toolResults.filter(
          (r) => r.name === "eve__skill",
        ).length;
        if (loaded < skills.length)
          return ask("eve__skill", { name: skills[loaded] });
        if (skills.includes("automation-v1") && !result("inspect_coverage"))
          return ask("inspect_coverage");
        if (tools.includes("inspect_handoff") && !result("inspect_handoff"))
          return ask("inspect_handoff");
        const read = result("inspect_evidence");
        if (!read) return ask("inspect_evidence");
        const contrary = result("inspect_contrary");
        if (!contrary) return ask("inspect_contrary");
        const rows = z.array(z.object({ id: z.string(), quote: z.string() }));
        const supporting = rows.parse(read.output);
        const opposing = rows.parse(contrary.output);
        const cite = opposing[0] ?? supporting[0];
        const unknown = "How often this happens is unknown.";
        if (!cite)
          return ask("abstain", {
            reason: "No checked passage for this company.",
            unknown,
            nextCheck: "Find an independent, dated process description.",
          });
        return ask("handoff", {
          route: (opposing.length ? choices.at(-1) : choices[0]).route,
          evidence: [cite.id],
          reason: cite.quote,
          unknown,
          nextCheck: opposing.length
            ? "Check which exceptions still need review."
            : "Check who receives the handoff and when.",
        });
      }
      if (
        task.allowedPages?.length &&
        task.tools.some((t: { name: string }) => t.name === "read-page") &&
        ["company", "process", "clue"].every((field) =>
          hasTextField(task.outputs[0], field),
        )
      ) {
        const reads = toolResults.filter((r) => r.name === "read-page");
        const last = reads.at(-1)?.output as Documents | undefined;
        const page = last?.documents?.[0];
        if (
          page &&
          fixturePages.some((p) => p.url === page.url && p.text === page.text)
        ) {
          const { text, ...source } = page;
          const [company, process, clue] = text.split("\n");
          const cite = (quote: string) => ({
            value: quote,
            evidence: [{ ...source, quote }],
          });
          return ask("answer", {
            output: task.outputs[0].name,
            value: {
              company: cite(company),
              process: cite(process),
              clue: cite(clue),
            },
          });
        }
        const url = task.allowedPages[reads.length];
        return url
          ? ask("read-page", { url })
          : ask("unanswered", {
              reason: "No approved fixture page could be read.",
            });
      }
      const search = "search-companies-house";
      const record = result(search);
      if (
        !record &&
        task.tools.some((t: { name: string }) => t.name === search)
      )
        return ask(search, { industry: "70229" });
      const docs = (record?.output as Documents | undefined)?.documents;
      const [output] = task.outputs;
      if (!docs?.length || !output?.fields?.length)
        return ask("unanswered", {
          reason: "No supplied fixture document for this card.",
        });
      const records = docs.map(({ text, ...source }) => {
        const quote = text.split("\n")[0];
        return {
          key: source.url ?? quote,
          value: {
            [output.fields[0].name]: {
              value: quote,
              evidence: [{ ...source, quote }],
            },
          },
        };
      });
      return ask("answer", {
        output: output.name,
        value: output.list ? records : records[0].value,
      });
    },
  });
  // Simulate the billing protocol too. Fixture IDs are rejected in live evaluations.
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v4",
      async wrapGenerate({ doGenerate }) {
        const result = await doGenerate();
        return {
          ...result,
          providerMetadata: {
            gateway: {
              generationId: "fixture-eve-" + crypto.randomUUID(),
              cost: "0",
            },
          },
        };
      },
    },
  });
}

// Searches when it may, then quotes the first line of each document it has.
const testAgent: AgentModel = {
  languageModel: testLanguageModel,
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
    const { inputs, history, outputs, tools, allowedPages, role, brief } =
      JSON.parse(input);
    if (role === "designer")
      return {
        text: JSON.stringify(testDesign(brief, tools)),
        costMicros: 0,
        receipt: "fixture-designer",
      };
    const given = [
      ...Object.values(inputs),
      ...history,
    ] as Partial<Documents>[];
    const documents = given.flatMap((item) => item.documents ?? []);
    const [output] = outputs;
    const processFields = ["company", "process", "clue"].every((name) =>
      hasTextField(output, name),
    );
    const answer = () => {
      const records = documents.map(({ text, ...source }) => {
        const quote = text.split("\n")[0];
        if (
          fixturePages.some((p) => p.url === source.url && p.text === text) &&
          processFields
        ) {
          const [company, process, clue, team] = text.split("\n");
          const cite = (quote: string) => ({
            value: quote,
            evidence: [{ ...source, quote }],
          });
          return {
            key: source.url,
            value: {
              company: cite(company),
              process: cite(process),
              clue: cite(clue),
              ...(team && hasTextField(output, "team") && { team: cite(team) }),
            },
          };
        }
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
    if (
      processFields &&
      allowedPages &&
      tools.some((t: { name: string }) => t.name === "read-page")
    ) {
      const tried = new Set(
        history.map((entry: Partial<Documents>) => entry.request?.url),
      );
      const url = allowedPages.find((page: string) => !tried.has(page));
      const next = documents.length
        ? answer()
        : url
          ? { action: "tool", tool: "read-page", args: { url } }
          : { action: "unanswered", reason: "No allowed page could be read" };
      return {
        text: JSON.stringify(next),
        costMicros: 0,
        receipt: "test-data",
      };
    }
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

// A distinct offline fixture for checking a proposal against the original
// page. Only literal, site-matched quotes are supported in this simulation.
const testVerifier: AgentModel = {
  languageModel: testLanguageModel,
  version: { ...testAgent.version, model: researchModelRefs.verifier },
  worstCost: () => 0,
  complete: async ({ input }) => {
    const { inputs, outputs, role, proposal: test } = JSON.parse(input);
    if (role === "critic")
      return {
        text: JSON.stringify(
          test.identityCheck.includes("registration number")
            ? {
                verdict: "shortlist",
                reason: "Review the matched sample before adding a source.",
              }
            : {
                verdict: "revise",
                reason:
                  "Names alone can mix sites. Check the registration number, site and date.",
              },
        ),
        costMicros: 0,
        receipt: "fixture-critic",
      };
    const page = inputs.documents?.documents?.[0] as
      | Documents["documents"][number]
      | undefined;
    const proposal = inputs.proposal;
    const names = ["company", "process", "clue"];
    if (page?.text.split("\n")[3] && hasTextField(outputs[0], "team"))
      names.push("team");
    const valid =
      page &&
      inputs.documents.documents.length === 1 &&
      fixturePages.some((p) => p.url === page.url && p.text === page.text) &&
      inputs.target?.page?.value === page.url &&
      proposal?.company?.value === inputs.target?.company?.value &&
      names.every((name, index) => {
        const field = proposal?.[name];
        const citation = field?.evidence?.[0];
        return (
          field?.value === page.text.split("\n")[index] &&
          field?.evidence?.length === 1 &&
          citation?.quote === field.value &&
          citation?.source === page.source &&
          citation.url === page.url &&
          citation.observedAt === page.observedAt
        );
      });
    const result = valid
      ? {
          action: "answer",
          output: outputs[0].name,
          value: Object.fromEntries(
            names.map((name) => [name, proposal[name]]),
          ),
        }
      : {
          action: "unanswered",
          reason:
            "The fixture page does not support this company and proposal.",
        };
    return {
      text: JSON.stringify(result),
      costMicros: 0,
      receipt: "test-verifier",
    };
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
      const found = [...companies, ...operations].filter(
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
      const queries = ingest
        .version(ingest.run(run).version)
        .sources.flatMap((s) => (s.kind === "search" ? s.queries : []))
        .join(" ");
      const pilot = operations.filter((c) =>
        c.industry === "10520"
          ? /ice cream/i.test(queries)
          : // Both the generated pilot and the original HVAC graph use
            // these companies, even when the search omits “field service”.
            /\b(?:field services?|hvac maintenance|maintenance service contractor)\b/i.test(
              queries,
            ),
      );
      const pages = pilot.length ? pilot : companies;
      for (const { source } of store.many<{ source: string }>(
        "select source from ingest_sources where run=?",
        run,
      ))
        for (const [position, c] of pages.entries())
          if (c.text)
            ingest.document(run, source, {
              fixture: true,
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
    readPage: async (url) => {
      const page = fixturePages.find((p) => p.url === url);
      if (page) return { ...page };
      throw Error("No other test pages");
    },
    researchModels: new Map([
      [
        researchModelKey(researchModelRefs.reader, "workflow_step"),
        researchModel(
          "reader",
          (text) => {
            if (!operations.some((c) => c.text === text))
              return {
                state: "not_observed",
                applicability: "applicable",
                value: null,
                eventTime: null,
                passage: null,
              };
            return {
              state: "observed",
              applicability: "applicable",
              polarity: "affirmed",
              eventTime: null,
              value: {
                kind: "workflow_step",
                actor: "We",
                input: null,
                action: text.includes("packing")
                  ? "copy amended orders by hand"
                  : "copy paper job sheets by hand",
                tool: null,
                output: null,
                mode: "manual",
              },
              passage: whole(text),
            };
          },
          "workflow_step",
        ),
      ],
      [
        researchModelKey(researchModelRefs.verifier, "workflow_step"),
        researchModel(
          "verifier",
          (text) =>
            text.includes("automatically")
              ? {
                  verdict: "contradicted",
                  reason: "conflicting_value",
                  passage: whole(text),
                  probabilities: {
                    supported: 0.05,
                    contradicted: 0.9,
                    unknown: 0.05,
                  },
                }
              : {
                  verdict: "supported",
                  reason: "entailed",
                  passage: whole(text),
                  probabilities: {
                    supported: 0.9,
                    contradicted: 0.05,
                    unknown: 0.05,
                  },
                },
          "workflow_step",
        ),
      ],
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
    agentModels: new Map([
      [testAgent.version.model, testAgent],
      [testVerifier.version.model, testVerifier],
    ]),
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
