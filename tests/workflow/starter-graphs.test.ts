import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { Ingest } from "../../lib/ingest/store";
import { researchModelKey } from "../../lib/workflow-operations/dependencies";
import { researchModelRefs } from "../../lib/workflow-operations/models";
import { agentVersion, type ResearchModel } from "../../lib/research";
import { Store } from "../../lib/store";
import {
  createOperationCatalog,
  type OperationDependencies,
} from "../../lib/workflow-operations";
import { starterGraphs } from "../../lib/workflow-templates";
import { testDependencies } from "../../lib/workflow-test-data";
import { connect, save, statuses, summary, workspace } from "./workspace";

const sentence = "We identify acquisition targets for corporate buyers.";
const passage = {
  excerpt: sentence,
  locator: { start: 0, end: sentence.length },
};
const companies = [
  { name: "Alder Search", number: "00000001" },
  { name: "Birch Search", number: "00000002" },
];

function dependencies(store: Store, calls: string[]) {
  const ingest = new Ingest(store);
  const model = (
    role: "reader" | "verifier",
    output: object,
  ): ResearchModel => ({
    version: agentVersion(role, role + "-model", "service_offering"),
    complete: async () => {
      calls.push(role);
      return JSON.stringify(output);
    },
  });
  return {
    ingest,
    searchRegister: async () => {
      calls.push("register");
      return {
        rows: companies.map(({ name, number }) => ({
          company_name: name,
          registration_number: number,
          jurisdiction: "GB",
          status: "active",
          industry_code: "70229",
          region: "London",
          source_ref: "https://register.example/" + number,
          observed_at: new Date().toISOString(),
        })),
        original: [],
        total: companies.length,
        params: "sic=70229",
        attempt: 1,
      };
    },
    // Saves one page as the ingest worker would, without the network.
    driveSources: async (run) => {
      calls.push("search");
      const [{ name, number }] = companies;
      ingest.document(run, "search1", {
        kind: "page",
        url: "https://alder.example/",
        title: name,
        publisher: name,
        dated: "2026-01-01",
        dateBasis: "publication",
        text: sentence,
        raw: Buffer.from(sentence),
        receipt: { query: "A search the operator approved", position: 1 },
        companies: [
          {
            number,
            name,
            basis: "number on page",
            status: "active",
            region: "London",
            sic: "70229",
            excerpt: sentence,
          },
        ],
      });
      store.write(
        "update ingest_sources set state=json_set(state,'$.status','complete') where run=?",
        run,
      );
      store.write("update ingest_runs set status='complete' where id=?", run);
    },
    lookupCompany: async () => null,
    readPage: async () => {
      throw Error("No other test pages");
    },
    researchModels: new Map([
      [
        researchModelKey(researchModelRefs.reader, "service_offering"),
        model("reader", {
          state: "observed",
          applicability: "applicable",
          polarity: "affirmed",
          value: {
            kind: "service_offering",
            workflow: "identify acquisition targets",
            client: "corporate buyers",
            promisedOutput: null,
          },
          eventTime: null,
          passage,
        }),
      ],
      [
        researchModelKey(researchModelRefs.verifier, "service_offering"),
        model("verifier", {
          verdict: "supported",
          reason: "entailed",
          passage,
          probabilities: { supported: 0.9, contradicted: 0.05, unknown: 0.05 },
        }),
      ],
    ]),
    decisionModels: testDependencies(store, ingest).decisionModels,
  } satisfies OperationDependencies;
}

afterEach(() => vi.unstubAllEnvs());

test("the starter market plan runs across restarts and replays offline", async () => {
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "http://127.0.0.1:4189");
  const file = workspace();
  const calls: string[] = [];
  const open = () => {
    const store = new Store(file);
    onTestFinished(() => store.db.close());
    return connect(file, createOperationCatalog(dependencies(store, calls)));
  };

  let session = open();
  await save(session, ...starterGraphs);
  const ref = { graph: "market-plan", revision: 1 };
  const grants = await session.workflow.grantsFor(ref);
  const { id } = await session.workflow.start({
    ...ref,
    event: { id: "market-1", type: "market.requested" },
    inputs: {},
    grants: grants.map((grant) => ({ id: grant, budgetMicros: 1_000_000 })),
  });
  const visited: string[] = [];
  const decisions: Record<string, string> = {
    "find/check": "linkExactNumbers",
    review: "approved",
  };
  for (;;) {
    session = open();
    await session.drain();
    const run = await summary(session, id);
    if (run.status !== "held") break;
    const hold = (await session.storage.holds(id)).find((h) => !h.decision)!;
    const path = hold.path.join("/");
    expect(hold).toMatchObject({ kind: "wait" });
    visited.push(path);
    await session.storage.decide(hold.id, {
      choice: decisions[path],
      note: "Checked",
      by: "Ana",
    });
  }

  expect(await summary(session, id)).toMatchObject({
    status: "complete",
    error: null,
  });
  expect(visited).toEqual(["find/check", "review"]);
  const { outputs } = (await session.storage.run(id))!;
  expect(outputs).toMatchObject({
    approved: {
      note: "Checked",
      companies: [
        {
          name: "Alder Search",
          facts: [{ status: "supported" }],
          decisions: { qualification: { choice: "qualified" } },
        },
        {
          name: "Birch Search",
          facts: [],
          decisions: { qualification: { choice: null } },
        },
      ],
    },
    comparison: { sameInput: true },
  });
  expect(await statuses(session, id)).toMatchObject({
    "find/signals/collect": "complete",
    "research/item:GB:00000001/verify": "complete",
    "research/item:GB:00000002/verify": "skipped",
    "test-rule/compare": "complete",
  });
  expect(calls).toEqual(["register", "search", "reader", "verifier"]);

  expect(await session.workflow.replay(id)).toEqual({
    status: "same",
    outputs,
    changes: [],
    missing: [],
  });
  expect(calls).toHaveLength(4);
});
