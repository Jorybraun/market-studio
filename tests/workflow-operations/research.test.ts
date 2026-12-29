import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { Ingest } from "../../lib/ingest/store";
import { Store } from "../../lib/store";
import {
  createOperationCatalog,
  type OperationDependencies,
} from "../../lib/workflow-operations";
import { fixture } from "../registry/fixture";
import { harness } from "./harness";

const market = {
  name: "Advisers",
  question: "Who fits?",
  jurisdiction: "GB",
  industries: ["64191"],
};
const sentence = "Our analysts prepare 40 target lists each week.";

async function saved(dependencies: OperationDependencies = {}) {
  const store = fixture();
  store.ingest.event(store.run, null, "Run started", {
    connectors: { registry1: 1, web: 1 },
    allowed: ["registry1", "web"],
  });
  store.document(
    "00000001",
    JSON.stringify({
      company_number: "00000001",
      company_name: "Alder Search",
      company_status: "active",
    }),
  );
  store.document("00000001", sentence, "web");
  store.document(null, "No number here.", "web", undefined, {
    name: "Unnamed site",
  });
  const studio = harness(
    createOperationCatalog({ ingest: store.ingest, ...dependencies }),
  );
  const run = {
    market,
    run: store.run,
    version: store.version,
    status: "partial",
    coverage: [
      {
        source: "registry1",
        query: "registry",
        status: "complete",
        returned: 1,
        total: 1,
        issue: null,
      },
    ],
  };
  const list = await studio.emit("companies-from-sources", { run });
  const held = await studio.emit("resolve-identity", { companies: list.value });
  const reviewed = await studio.emit(
    "review-identity",
    { identities: held.value },
    {},
    { decision: { choice: "linkExactNumbers", note: "" } },
  );
  const cohort = await studio.emit("freeze-cohort", {
    identities: reviewed.value,
  });
  const [company] = cohort.value.members;
  return { store, studio, list, held, cohort, company };
}
const schedule = (sourceId: string, kind: string, family: string) => ({
  schedule: {
    sourceId,
    kind,
    family,
    sourceRevision: 1,
    connectorRevision: 1,
    maxPages: 2,
    pageSize: 5,
    attempts: 1,
    timeoutMs: 1000,
  },
  purpose: "Company research",
  query: "Saved pages",
  termsRef: "public",
  retentionDays: 365,
});
const sources = [
  schedule("registry1", "registry", "profile"),
  schedule("web", "website", "website"),
];

it("turns saved evidence into companies and enriches from the same evidence", async () => {
  const { list, held, company, studio } = await saved();
  expect(list.value.listings).toHaveLength(3);
  expect(held.port).toBe("unknown");
  expect(company.documents).toHaveLength(2);
  const result = await studio.emit("enrich-company", { company }, { sources });
  expect(result.port).toBe("enriched");
  expect(result.value.observations).toMatchObject([
    { family: "profile", value: { name: "Alder Search" } },
    { family: "website" },
  ]);
  // Only references leave the evidence store, never the page.
  expect(JSON.stringify(result.value)).not.toContain(sentence);
  // The site branch was capped, so its absence stays unknown.
  expect(result.value.sources).toMatchObject([
    { coverage: "complete" },
    { coverage: "limited" },
  ]);
  const calls = studio.calls.length;
  const again = await studio.emit("enrich-company", { company }, { sources });
  expect(again.value).toEqual(result.value);
  expect(studio.calls).toHaveLength(calls);
});

it("isolates one failed connector and surfaces a stopped runtime call", async () => {
  const failed = await saved({
    enrichmentReaders: new Map([
      [
        "web",
        async () => ({
          sourceRun: "web",
          status: "failed" as const,
          exhausted: false,
          next: null,
          requests: 1,
          costMicros: 0,
          items: [],
        }),
      ],
    ]),
  });
  const result = await failed.studio.emit(
    "enrich-company",
    { company: failed.company },
    { sources },
  );
  expect(result.value.sources).toMatchObject([
    { state: "observed" },
    { state: "source unavailable" },
  ]);
  const lost = await saved({
    enrichmentReaders: new Map([
      [
        "web",
        async () => {
          throw Error("Connection lost");
        },
      ],
    ]),
  });
  await expect(
    lost.studio.run("enrich-company", { company: lost.company }, { sources }),
  ).rejects.toThrow("Connection lost");
});

it("accepts an agent step saved before prompts were editable", () => {
  const { config, defaultConfig } =
    createOperationCatalog().get("decide-company@1")!;
  const { prompt, ...saved } = defaultConfig as Record<string, unknown>;
  expect(config.parse(saved)).toMatchObject({ prompt });
});

it("routes a company by the first known case and stops at an unknown one", async () => {
  const { studio, company } = await saved();
  const route = (first: object) =>
    studio.emit(
      "route-company",
      { company },
      {
        cases: [
          { route: "first", when: first },
          {
            route: "active",
            when: { field: "company.status", op: "equals", value: "active" },
          },
        ],
        otherwise: "other",
      },
    );
  const name = (value: string) => ({
    field: "company.name",
    op: "equals",
    value,
  });
  expect((await route(name("Alder Search"))).port).toBe("first");
  expect((await route(name("Other"))).port).toBe("active");
  const unknown = await route({ field: "facts.jobs.title", op: "present" });
  expect(unknown.port).toBe("unknown");
  expect(unknown.value.decisions.segment.choice).toBeNull();
});

it("holds for a person and emits only a configured route", async () => {
  const { studio, cohort } = await saved();
  const inputs = { value: cohort.value };
  expect(await studio.run("ask-person", inputs)).toMatchObject({
    type: "wait",
    choices: ["approved", "rejected", "unknown"],
  });
  const answer = (choice: string) =>
    studio.emit("ask-person", inputs, {}, { decision: { choice, note: "" } });
  expect(await answer("approved")).toMatchObject({
    port: "approved",
    value: cohort.value,
  });
  await expect(answer("other")).rejects.toThrow("Unknown decision");
});

it("accepts only relevant events with the required fields", async () => {
  const studio = harness(createOperationCatalog());
  const event = {
    id: "e1",
    type: "filing",
    source: "register",
    occurredAt: "2026-05-30T00:00:00Z",
    observedAt: "2026-05-31T00:00:00Z",
    payload: { number: "00000001" },
  };
  const port = async (patch: object, config: object) =>
    (
      await studio.emit(
        "receive-event",
        { event: { ...event, ...patch } },
        { type: "filing", requiredFields: ["number"], ...config },
      )
    ).port;
  expect(await port({}, {})).toBe("accepted");
  expect(await port({ type: "news" }, {})).toBe("ignored");
  expect(await port({}, { maxAgeDays: 1 })).toBe("ignored");
  expect(await port({ payload: {} }, {})).toBe("unknown");
});

it("measures, tests and samples with a fixed seed and stated missing data", async () => {
  const { studio, cohort, company } = await saved();
  const members = Array.from({ length: 40 }, (_, i) => ({
    ...company,
    accountId: "GB:" + String(i).padStart(8, "0"),
    row: {
      ...company.row,
      region: i < 20 ? "London" : "Leeds",
      status: i < 2 ? "" : i < 20 || i > 36 ? "active" : "dissolved",
    },
  }));
  const inputs = { cohort: { ...cohort.value, members } };
  const active = { field: "company.status", op: "equals", value: "active" };
  const measured = await studio.emit("measure-signal", inputs, {
    when: active,
  });
  expect(measured).toMatchObject({
    port: "measured",
    value: {
      companies: 40,
      known: 38,
      unknown: 2,
      results: { matching: 21, share: 0.552632, lowest: 0.525, highest: 0.575 },
      interval: [0.397063, 0.698536],
    },
  });
  const config = {
    signal: { field: "company.region", op: "equals", value: "London" },
    outcome: active,
    permutations: 500,
  };
  const tested = await studio.emit("test-signal", inputs, config);
  expect(tested.value.results).toMatchObject({
    withSignal: 18,
    withoutSignal: 20,
    outcomeWithSignal: 1,
    outcomeWithoutSignal: 0.15,
  });
  expect(tested.value.results.pValue).toBeLessThan(0.01);
  expect((await studio.emit("test-signal", inputs, config)).value).toEqual(
    tested.value,
  );
  const few = await studio.emit("test-signal", inputs, {
    ...config,
    minPerGroup: 30,
  });
  expect(few).toMatchObject({
    port: "unknown",
    value: { results: { pValue: null } },
  });

  const part = async (part: string) =>
    (
      await studio.emit("sample-cohort", inputs, { share: 0.25, part })
    ).value.members.map((m: { accountId: string }) => m.accountId);
  const [sample, rest] = [await part("sample"), await part("rest")];
  expect(sample).toHaveLength(10);
  expect(new Set([...sample, ...rest]).size).toBe(40);
});

it("collects a named site once into the durable evidence store", async () => {
  let requests = 0;
  const server = createServer((request, response) => {
    requests++;
    const robots = request.url === "/robots.txt";
    response.writeHead(200, {
      "Content-Type": robots ? "text/plain" : "text/html",
    });
    response.end(
      robots
        ? "User-agent: *\nAllow: /"
        : "<p>Fixture Advisory Ltd. Company number 00123456.</p>",
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing port");
  const origin = "http://127.0.0.1:" + address.port;
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", origin);
  const store = new Store(":memory:");
  try {
    const ingest = new Ingest(store);
    const studio = harness(
      createOperationCatalog({
        ingest,
        driveSources: (run, signal) => ingest.drive(run, signal),
      }),
    );
    const defined = await studio.emit(
      "define-sources",
      { market },
      {
        clues: ["advisory"],
        sources: [
          {
            id: "site",
            kind: "website",
            seeds: [origin + "/"],
            path: "/",
            pages: 1,
            depth: 0,
          },
        ],
      },
    );
    const run = await studio.emit("collect-sources", {
      sources: defined.value,
    });
    expect(run.value.status).toBe("complete");
    const total = requests;
    await studio.emit("collect-sources", { sources: defined.value });
    expect(requests).toBe(total);
    const list = await studio.emit("companies-from-sources", {
      run: run.value,
    });
    expect(list.value.listings).toMatchObject([
      { basis: "asserted", row: { registration_number: "00123456" } },
    ]);
  } finally {
    store.db.close();
    server.close();
    vi.unstubAllEnvs();
  }
});

it("rejects altered saved evidence", async () => {
  const { studio, store, company } = await saved();
  store.store.db.exec("drop trigger ingest_documents_update");
  store.store.write("update ingest_documents set text='changed'");
  await expect(
    studio.run("enrich-company", { company }, { sources }),
  ).rejects.toThrow("altered saved evidence");
});
