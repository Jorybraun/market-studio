import { createHash } from "node:crypto";
import { z } from "zod";
import { evaluateCompany } from "./company";
import { defineOperation } from "./define";
import { condition } from "./rules";
import { digest, sealCohort } from "./values";

const pure = {
  authority: "code" as const,
  budget: "No calls.",
  retry: { automatic: true, reason: "The run's seed fixes every result." },
  sideEffect: "None.",
};
const round = (value: number) => Math.round(value * 1e6) / 1e6;

export function wilson(positives: number, n: number): [number, number] {
  const z = 1.959963984540054;
  const p = positives / n;
  const denominator = 1 + (z * z) / n;
  const center = p + (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [
    round(Math.max(0, (center - margin) / denominator)),
    round(Math.min(1, (center + margin) / denominator)),
  ];
}

export function seededRandom(seed: string) {
  let block = Buffer.alloc(0);
  let counter = 0;
  let offset = 0;
  return () => {
    if (offset + 4 > block.length) {
      block = createHash("sha256")
        .update(seed + ":" + counter++)
        .digest();
      offset = 0;
    }
    const value = block.readUInt32BE(offset);
    offset += 4;
    return value / 2 ** 32;
  };
}

const measure = defineOperation({
  id: "measure-signal",
  title: "Measure how common a signal is",
  description:
    "Count the companies where a rule holds, with uncertainty and the effect of missing answers.",
  config: z.strictObject({
    name: z.string().trim().min(1).max(120),
    when: condition,
    minKnown: z.int().min(1).max(10000).default(20),
  }),
  defaultConfig: {
    name: "Signal",
    when: { field: "company.status", op: "equals", value: "active" },
  },
  inputs: { cohort: { type: "cohort" } },
  outputs: { measured: "measurement", unknown: "measurement" },
  effect: "pure",
  policy: { ...pure, trace: "Matches, known answers and unknown answers." },
  run({ context, config, inputs: { cohort } }) {
    const answers = cohort.members.map((company) =>
      evaluateCompany(config.when, company, context.asOf),
    );
    const companies = answers.length;
    const known = answers.filter((a) => a !== null).length;
    const positives = answers.filter((a) => a === true).length;
    const unknown = companies - known;
    return {
      port: known >= config.minKnown ? "measured" : "unknown",
      value: {
        name: config.name,
        cohort: cohort.id,
        rules: [digest(config.when)],
        population: "Companies in the supplied frozen list",
        denominator: "Companies with a known answer",
        missing:
          "Unknown answers are excluded from the share. lowest and highest count them all as no or yes.",
        method: "Share with a Wilson 95% interval",
        seed: null,
        companies,
        known,
        unknown,
        results: {
          matching: positives,
          share: known ? round(positives / known) : null,
          lowest: companies ? round(positives / companies) : null,
          highest: companies ? round((positives + unknown) / companies) : null,
        },
        interval: known ? wilson(positives, known) : null,
        limits:
          "The interval assumes independent companies sampled at random. It does not cover companies the sources missed.",
      },
      summary: `${positives} of ${known} known, ${unknown} unknown`,
    };
  },
});

const test = defineOperation({
  id: "test-signal",
  title: "Test a signal against an outcome",
  description:
    "Compare how often an outcome holds with and without a signal, using a seeded permutation test.",
  config: z.strictObject({
    name: z.string().trim().min(1).max(120),
    signal: condition,
    outcome: condition,
    permutations: z.int().min(100).max(10000).default(2000),
    minPerGroup: z.int().min(2).max(10000).default(10),
  }),
  defaultConfig: {
    name: "Signal and outcome",
    signal: { field: "company.region", op: "present" },
    outcome: { field: "company.status", op: "equals", value: "active" },
  },
  inputs: { cohort: { type: "cohort" } },
  outputs: { measured: "measurement", unknown: "measurement" },
  effect: "pure",
  policy: { ...pure, trace: "Group sizes, difference and p-value." },
  run({ context, config, inputs: { cohort } }) {
    const pairs = cohort.members.map((company) => ({
      signal: evaluateCompany(config.signal, company, context.asOf),
      outcome: evaluateCompany(config.outcome, company, context.asOf),
    }));
    const known = pairs.filter(
      (p): p is { signal: boolean; outcome: boolean } =>
        p.signal !== null && p.outcome !== null,
    );
    const exposed = known.filter((p) => p.signal).length;
    const other = known.length - exposed;
    const positives = known.filter((p) => p.outcome).length;
    const withSignal = known.filter((p) => p.signal && p.outcome).length;
    const enough = exposed >= config.minPerGroup && other >= config.minPerGroup;
    const difference = (hits: number) =>
      hits / exposed - (positives - hits) / other;
    let extreme = 0;
    const random = seededRandom(context.seed + "/" + context.path.join("/"));
    if (enough) {
      const observed = Math.abs(difference(withSignal));
      const outcomes = known.map((p) => Number(p.outcome));
      for (let i = 0; i < config.permutations; i++) {
        // Draw which companies carry the signal, without replacement.
        let hits = 0;
        for (let j = 0; j < exposed; j++) {
          const pick = j + Math.floor(random() * (outcomes.length - j));
          [outcomes[j], outcomes[pick]] = [outcomes[pick], outcomes[j]];
          hits += outcomes[j];
        }
        if (Math.abs(difference(hits)) >= observed - 1e-12) extreme++;
      }
    }
    return {
      port: enough ? "measured" : "unknown",
      value: {
        name: config.name,
        cohort: cohort.id,
        rules: [digest(config.signal), digest(config.outcome)],
        population: "Companies in the supplied frozen list",
        denominator:
          "Companies with a known signal and outcome, counted separately with and without the signal",
        missing: "Companies missing either answer are excluded and counted.",
        method: `Two-sided permutation test, ${config.permutations} draws`,
        seed: context.seed,
        companies: pairs.length,
        known: known.length,
        unknown: pairs.length - known.length,
        results: {
          withSignal: exposed,
          withoutSignal: other,
          outcomeWithSignal: exposed ? round(withSignal / exposed) : null,
          outcomeWithoutSignal: other
            ? round((positives - withSignal) / other)
            : null,
          difference: exposed && other ? round(difference(withSignal)) : null,
          pValue: enough
            ? round((extreme + 1) / (config.permutations + 1))
            : null,
        },
        interval: null,
        limits:
          "This shows association in this list, not cause. Use companies that did not suggest the signal, and outcomes dated after it.",
      },
      summary: enough
        ? `${withSignal}/${exposed} with, ${positives - withSignal}/${other} without`
        : `Too few known companies: ${exposed} with, ${other} without`,
    };
  },
});

const sample = defineOperation({
  id: "sample-cohort",
  title: "Take a random sample",
  description:
    "Choose a seeded random share of companies. Use the same name with the other part to get the rest.",
  config: z.strictObject({
    name: z.string().trim().min(1).max(60),
    share: z.number().gt(0).lt(1),
    part: z.enum(["sample", "rest"]),
  }),
  defaultConfig: { name: "holdout", share: 0.5, part: "sample" },
  inputs: { cohort: { type: "cohort" } },
  outputs: { cohort: "cohort", empty: "cohort" },
  effect: "pure",
  policy: { ...pure, trace: "Companies chosen from the list." },
  run({ context, config, inputs: { cohort } }) {
    const ranked = cohort.members
      .map((company) => ({
        company,
        rank: digest([context.seed, config.name, company.accountId]),
      }))
      .sort((a, b) => (a.rank < b.rank ? -1 : 1));
    const size = Math.round(ranked.length * config.share);
    const chosen = new Set(
      (config.part === "sample"
        ? ranked.slice(0, size)
        : ranked.slice(size)
      ).map((r) => r.company.accountId),
    );
    const { id: _, ...rest } = cohort;
    const members = cohort.members.filter((m) => chosen.has(m.accountId));
    const value = sealCohort({
      ...rest,
      // A sample is a different population, so it is also a different input.
      input: digest([cohort.input, context.seed, config]),
      members,
    });
    return {
      port: members.length ? "cohort" : "empty",
      value,
      summary: `${members.length} of ${ranked.length} companies`,
    };
  },
});

export const statisticsOperations = [measure, test, sample];
