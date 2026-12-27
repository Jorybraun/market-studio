import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import { outside } from "./company";
import { defineOperation } from "./define";
import { sandbox } from "./sandbox";
import { digest, sealCohort, type Company } from "./values";

const verdict = z.strictObject({
  // null means there is not enough evidence, so the company is held.
  keep: z.boolean().nullable(),
  reason: z.string().trim().min(1).max(500),
});

const facts = (company: Company, status: string) =>
  company.claims
    .filter((c) => c.status === status)
    .map(({ kind, value }) => ({ kind, value }));

// Only checked facts reach the code, as they do for agents.
export const view = (company: Company) => ({
  name: company.row.company_name ?? "",
  number: company.row.registration_number ?? "",
  status: company.row.status ?? "",
  region: company.row.region ?? "",
  industries: (company.row.industry_code ?? "").split(";").filter(Boolean),
  facts: facts(company, "supported"),
  contradicted: facts(company, "contradicted"),
  decisions: Object.fromEntries(
    Object.entries(company.decisions).map(([name, { choice, reason }]) => [
      name,
      { choice, reason },
    ]),
  ),
});

const custom = defineOperation({
  id: "custom-function",
  title: "Company filter",
  description:
    "Keep, exclude or hold companies with your own JavaScript, run once for each company. Select this card and tell Eve what it should do, or write the code. `company` has name, number, status, region, industries (SIC codes), facts and contradicted (each with kind and value), and decisions (choice and reason by name). Return { keep: true, false or null, reason }. null holds a company without enough evidence. The code has no network, files, clock or randomness, and no other company data, such as age or size.",
  config: z.strictObject({
    name: z.string().trim().min(1).max(80),
    code: z.string().trim().min(1).max(8000),
  }),
  defaultConfig: {
    name: "Company filter",
    code: 'return { keep: true, reason: "No rule yet" };',
  },
  inputs: { cohort: { type: "cohort" } },
  outputs: { cohort: "cohort" },
  effect: "pure",
  policy: {
    authority: "code",
    budget: "No calls. A quarter of a second per company.",
    retry: {
      automatic: true,
      reason: "The result depends only on its inputs.",
    },
    sideEffect: "None.",
    trace: "Companies kept, excluded and held.",
  },
  async run({ context, config, inputs: { cohort } }) {
    const call = await sandbox(config.code, context.asOf);
    const members: Company[] = [];
    const excluded = [...cohort.excluded];
    const held = [...cohort.held];
    for (const company of cohort.members) {
      // Let heartbeats and Stop through between companies.
      await setImmediate();
      context.signal.throwIfAborted();
      let result: z.infer<typeof verdict>;
      try {
        result = verdict.parse(call(view(company)));
      } catch (error) {
        const why =
          error instanceof z.ZodError
            ? "return { keep, reason }"
            : error instanceof Error
              ? error.message
              : "unknown error";
        // A broken function must stop the run, not quietly drop companies.
        throw Error(
          `${config.name} failed on ${company.row.company_name}: ${why}`,
        );
      }
      if (result.keep) members.push(company);
      else if (result.keep === false)
        excluded.push(outside(company, "exclude", config.name, result.reason));
      else held.push(outside(company, "unknown", config.name, result.reason));
    }
    const value = sealCohort({
      ...cohort,
      rules: [
        ...cohort.rules,
        { name: config.name, hash: digest(["custom-function", config.code]) },
      ],
      members,
      excluded,
      held,
    });
    return {
      port: "cohort" as const,
      value,
      summary: `${members.length} kept, ${excluded.length - cohort.excluded.length} excluded, ${held.length - cohort.held.length} held`,
    };
  },
});

export const customOperations = [custom];
