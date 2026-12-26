import {
  definitionRevision,
  type FactKind,
  type ReaderProposal,
  type VerifierProposal,
} from "../../lib/research/facts";
import { agentVersion } from "../../lib/research/model";
import { sha256, type EvidenceSnapshot } from "../../lib/research/passages";
import { readFact, verifyFact } from "../../lib/research/readers";
import { original } from "./discovery";

// The fictional publisher supplies short plain-text originals. Offsets are in
// Unicode code points, including the supplementary character in the masthead.
export function readReport(
  name: string,
  url: string,
  index: number,
  observed: string,
) {
  const date = "2026-01-20";
  const tool = index === 0 ? "Atlas" : "Harbour";
  const input = index === 0 ? "ownership notes" : "sector tags";
  const step =
    "Analysts manually copy " + input + " into a shortlist spreadsheet.";
  const automation =
    tool + " automatically imports company numbers into the spreadsheet.";
  const denial = "We do not use " + tool + " for valuation.";
  const text = [
    name + " · 𝑅 / Research notes",
    "",
    "Process on " + date,
    "When a buyer briefs us, we build a target list.",
    step,
    automation,
    denial,
    "",
    "Volumes vary by mandate.",
  ].join("\n");
  const document = original(
    41 + index,
    "Website",
    name + " · Process",
    new URL("/process", url).href,
    text,
    "page",
    observed,
  );
  function passage(excerpt: string) {
    const start = Array.from(text.slice(0, text.indexOf(excerpt))).length;
    return {
      excerpt,
      locator: { start, end: start + Array.from(excerpt).length },
    };
  }
  const observedClaim = {
    state: "observed",
    applicability: "applicable",
    polarity: "affirmed",
    eventTime: date,
  } as const;
  const cases: {
    key: string;
    kind: FactKind;
    proposal: ReaderProposal;
    check?: VerifierProposal;
  }[] = [
    {
      key: "copy",
      kind: "workflow_step",
      proposal: {
        ...observedClaim,
        passage: passage(step),
        value: {
          kind: "workflow_step",
          actor: "Analysts",
          input,
          action: "Copy",
          tool: "Spreadsheet",
          output: "Shortlist",
          mode: "manual",
        },
      },
      check: {
        verdict: "supported",
        reason: "entailed",
        probabilities: { supported: 1, contradicted: 0, unknown: 0 },
        passage: passage(step),
      },
    },
    {
      key: "import",
      kind: "existing_solution",
      proposal: {
        ...observedClaim,
        passage: passage(automation),
        value: {
          kind: "existing_solution",
          system: tool,
          use: "Import company numbers",
          evidence: automation,
          date,
        },
      },
      check: {
        verdict: "supported",
        reason: "entailed",
        probabilities: { supported: 1, contradicted: 0, unknown: 0 },
        passage: passage(automation),
      },
    },
    {
      key: "valuation",
      kind: "existing_solution",
      proposal: {
        ...observedClaim,
        passage: passage(denial),
        value: {
          kind: "existing_solution",
          system: tool,
          use: "Valuation",
          evidence: denial,
          date,
        },
      },
      check: {
        verdict: "contradicted",
        reason: "negation",
        probabilities: { supported: 0, contradicted: 1, unknown: 0 },
        passage: passage(denial),
      },
    },
    {
      key: "volume",
      kind: "work_volume",
      proposal: {
        state: "unknown",
        applicability: "applicable",
        reason: "insufficient_context",
        eventTime: null,
        passage: null,
        value: null,
      },
    },
  ];
  return {
    date,
    document,
    hypothesis: {
      title: "Copying " + input + " after a buyer brief may slow shortlisting.",
      support: "copy",
      counter: "import",
      question:
        "How often do analysts rekey " +
        input +
        ", and can " +
        tool +
        " import them?",
    },
    async facts(
      accountId: string,
      receiptId: string,
      connectorRevision: number,
      cutoffAt: string,
    ) {
      const snapshot: EvidenceSnapshot = {
        document,
        run: 2,
        receiptId,
        connectorRevision,
        sourceRevision: 1,
        normalizationVersion: 1,
        textHash: sha256(text),
        coverage: "complete",
        permitted: true,
      };
      return Promise.all(
        cases.map(async ({ key, kind, proposal, check }) => {
          const readerVersion = agentVersion("reader", "fixture-reader", kind);
          const verifierVersion = agentVersion(
            "verifier",
            "fixture-verifier",
            kind,
          );
          const claimId = accountId + "/" + key;
          const definition = { kind, revision: definitionRevision };
          const input = {
            claimId,
            accountId,
            accountName: name,
            cutoffAt,
            snapshot,
            readerVersion,
            verifierVersion,
            definition,
          };
          const fact = await readFact(input, {
            version: readerVersion,
            complete: async () => JSON.stringify(proposal),
          });
          const result = await verifyFact(input, fact, {
            version: verifierVersion,
            complete: async () => JSON.stringify(check),
          });
          if (
            result.proposalHash !== fact.proposalHash ||
            result.verdict !== (check?.verdict ?? "unknown")
          )
            throw Error("Invalid fictional claim check");
          return {
            key,
            claimId,
            definition,
            proposal: fact.proposal,
            hash: fact.proposalHash,
            reader: readerVersion.revision,
            verifier: verifierVersion.revision,
            verdict: result.verdict,
            reason: result.reason,
            citation: fact.evidence,
            verification: result.passage,
          };
        }),
      );
    },
  };
}
