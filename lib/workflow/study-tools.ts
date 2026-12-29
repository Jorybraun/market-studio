import { z } from "zod";
import { critique, lens, proposedTest } from "./enrichment-study";

// Execution, restart pins and the offline evaluator use one tool contract.
export const designTools = {
  inspect_coverage: {
    description: "Read counts for one evidence type. Inspect each type once.",
    inputSchema: z.strictObject({ kind: lens }),
  },
  propose_test: {
    description:
      "Submit one test of a previously inspected dimension for independent review.",
    inputSchema: z.strictObject({ proposal: proposedTest }),
  },
  stop: {
    description: "End this study without proposing another test.",
    inputSchema: z.strictObject({}),
  },
};
export const reviewTools = {
  review_test: {
    description:
      "Revise, discard or shortlist for human review and explain why.",
    inputSchema: critique,
  },
};

export function studyToolContracts(
  tools: typeof designTools | typeof reviewTools,
) {
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => [
      name,
      {
        description: tool.description,
        inputSchema: z.toJSONSchema(tool.inputSchema, { io: "input" }),
      },
    ]),
  );
}

export function designAction(name: string, input: unknown) {
  switch (name) {
    case "inspect_coverage":
      return {
        action: "inspect",
        ...designTools.inspect_coverage.inputSchema.parse(input),
      };
    case "propose_test":
      return {
        action: "propose",
        ...designTools.propose_test.inputSchema.parse(input),
      };
    case "stop":
      return { action: "stop", ...designTools.stop.inputSchema.parse(input) };
    default:
      return null;
  }
}

export function reviewAction(name: string, input: unknown) {
  return name === "review_test"
    ? reviewTools.review_test.inputSchema.parse(input)
    : null;
}
