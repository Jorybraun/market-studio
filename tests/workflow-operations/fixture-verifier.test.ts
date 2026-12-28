import { expect, test, onTestFinished } from "vitest";
import { Store } from "../../lib/store";
import { Ingest } from "../../lib/ingest/store";
import { testDependencies } from "../../lib/workflow-test-data";
import { researchModelRefs } from "../../lib/workflow-operations/models";

test("the offline verifier checks a fixture page, the requested company and every citation independently", async () => {
  const store = new Store(":memory:");
  onTestFinished(() => store.db.close());
  const { agentModels, readPage } = testDependencies(store, new Ingest(store));
  const reader = agentModels!.get(researchModelRefs.reader)!;
  const verifier = agentModels!.get(researchModelRefs.verifier)!;
  expect(verifier.version.model).not.toBe(reader.version.model);
  const signal = new AbortController().signal;
  const url = "https://company-00000011.example/";
  const source = await readPage!(url, signal);
  await expect(readPage!("https://other.example/", signal)).rejects.toThrow(
    "No other test pages",
  );
  const target = {
    company: { value: "Drift Ice Cream" },
    page: { value: url },
  };
  const documents = {
    documents: [
      {
        ...source,
        source: "company-00000011.example",
        observedAt: "2026-09-01T00:00:00Z",
      },
    ],
  };
  const outputs = [
    {
      name: "evidence",
      list: false,
      fields: ["company", "process", "clue"].map((name) => ({
        name,
        kind: "text",
      })),
    },
  ];
  const call = async (role: typeof verifier, inputs: object) => {
    const { text, costMicros } = await role.complete({
      signal,
      system: "Fixture",
      input: JSON.stringify({ inputs, outputs, history: [], tools: [] }),
      schema: {},
    });
    expect(costMicros).toBe(0);
    return JSON.parse(text);
  };
  const proposal = (await call(reader, { target, documents })).value;
  expect(proposal.clue.value).toBe(
    "We copy amended orders by hand for the packing team.",
  );
  expect(await call(verifier, { target, documents, proposal })).toMatchObject({
    action: "answer",
    value: proposal,
  });
  for (const override of [
    { target: { ...target, company: { value: "Another firm" } } },
    { target: { ...target, page: { value: "https://elsewhere.example/" } } },
    {
      proposal: {
        ...proposal,
        clue: { ...proposal.clue, value: "An invented claim" },
      },
    },
    {
      proposal: { ...proposal, process: { ...proposal.process, evidence: [] } },
    },
    { documents: { documents: [] } },
  ])
    expect(
      await call(verifier, { target, documents, proposal, ...override }),
    ).toMatchObject({ action: "unanswered" });
});
