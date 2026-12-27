import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { marketPreset } from "../../lib/agents/source-planner/markets";
import { Store } from "../../lib/store";
import { initialPlan } from "../../lib/ingest/plan";
import { Ingest } from "../../lib/ingest/store";
import { sandboxCommand } from "../../lib/ingest/watch";
import { templateCommand, templateLearning } from "../../lib/ingest/templates";
import type { Outcome } from "../../lib/ingest/template-outcomes";

let ingest: Ingest, version: number, other: number, template: string;
const baseline = {
  action: "create",
  subject: "Delivery support",
  body: "We help teams with {{need}}.",
  question: "Is this relevant?",
};
const today = new Date().toISOString().slice(0, 10);
function run(command: unknown = { action: "view" }, scope = version) {
  const parsed = templateCommand.parse({
    op: "templates",
    version: scope,
    command,
  });
  return templateLearning(ingest, parsed.version, parsed.command);
}
function observation(n: number, outcome: Outcome = "example") {
  return {
    action: "record",
    template,
    manual: true,
    number: String(n).padStart(8, "0"),
    reference: "thread-" + n,
    sent: today,
    observed: today,
    outcome,
  };
}
function propose() {
  run(observation(1));
  run(observation(2));
  return run(observation(3)).proposal!;
}
const accept = (proposal: string) => ({
  action: "review",
  proposal,
  choice: "accept",
  reason: "Test the repeated request.",
});
beforeEach(() => {
  ingest = new Ingest(new Store(":memory:"));
  const plan = initialPlan();
  plan.brief.thesis = marketPreset("pipey").thesis;
  version = ingest.save(plan, 0);
  plan.brief.thesis = marketPreset("advisory").thesis;
  other = ingest.save(plan, 1);
  template = run(baseline).templates[0].id;
});
afterEach(() => {
  vi.useRealTimers();
  ingest.s.db.close();
  vi.unstubAllGlobals();
});

it("honours a late-recorded stop even when interest was dated later", () => {
  const tomorrow = new Date(Date.now() + 86400000);
  vi.useFakeTimers({ now: tomorrow });
  const later = {
    ...observation(1),
    observed: tomorrow.toISOString().slice(0, 10),
  };
  const previous = run(later).evidence[0].id;
  expect(() => run({ ...observation(1, "declined"), previous })).toThrow(
    /latest/,
  );
  const state = run({ ...observation(1, "optOut"), previous });
  expect(state.qualified).toBe(0);
  expect(state.evidence.every((row) => row.suppressed)).toBe(true);
});

it("requires a saved ICP, takes it from that immutable revision and starts empty", () => {
  const legacy = ingest.save(initialPlan(), 2);
  expect(() => run(baseline, legacy)).toThrow(/ICP/);
  expect(run()).toMatchObject({
    templates: [{ icp: marketPreset("pipey").thesis.icp, revision: 1 }],
    proposal: null,
    attempts: 0,
    qualified: 0,
    evidence: [],
  });
  expect(() => run({ ...baseline, body: "Overwrite" })).toThrow(/conflict/);
  expect(() => run(observation(1), other)).toThrow(/saved workflow/);
  run(observation(1));
  const second = run(baseline, other).templates[0];
  expect(() => run({ ...observation(1), template: second.id }, other)).toThrow(
    /conflict/,
  );
  expect(run(undefined, other).attempts).toBe(0);
});

it("does not ingest sandbox results, unverifiable labels, contact fields or send commands", () => {
  const row = observation(1);
  for (const cmd of [
    { ...row, manual: false },
    { ...row, outcome: "supported" },
    { ...row, outcome: "simulate" },
    { ...row, recipient: "user@example.test" },
    { ...row, reference: "sandbox-result:abc" },
    { ...row, sent: "2000-01-01" },
    { ...row, observed: "2999-12-31" },
    { action: "send" },
    { ...baseline, subject: "user@example.test" },
  ])
    expect(() => run(cmd)).toThrow();
  expect(
    sandboxCommand.safeParse({
      op: "sandbox",
      command: { op: "templates", version, command: row },
    }).success,
  ).toBe(false);
  expect(run().evidence).toEqual([]);
});

it("counts distinct accounts once and abstains on sparse, mixed and non-qualified evidence", () => {
  for (const outcome of [
    "information",
    "wrongOwner",
    "silence",
    "automatic",
    "declined",
  ] as const)
    run(observation(run().attempts + 10, outcome));
  run(observation(1));
  run(observation(1));
  expect(() => run({ ...observation(1), reference: "repeat" })).toThrow(
    /latest/,
  );
  expect(run(observation(2))).toMatchObject({
    proposal: null,
    qualified: 2,
    attempts: 7,
  });
  for (const n of [4, 5, 6]) run(observation(n, "process"));
  expect(run(observation(3)).proposal).toBeNull();
  expect(run(observation(7, "process")).proposal?.after).toContain("process");
});

it("proposes without adopting or contacting anyone, then preserves the reviewed change and late attribution", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const change = propose();
  expect(change.before).toBe(baseline.question);
  expect(change.supporting).toHaveLength(3);
  expect(run().templates).toHaveLength(1);
  expect(() => run({ ...accept(change.id), after: "Unreviewed" })).toThrow();
  const decision = run(accept(change.id));
  expect(decision.reviews[0]).toMatchObject({
    change,
    choice: "accept",
    reason: accept(change.id).reason,
  });
  expect(decision.templates[1]).toMatchObject({
    revision: 2,
    question: change.after,
    body: baseline.body,
    review: decision.reviews[0].id,
  });
  expect(run(observation(4))).toMatchObject({
    attempts: 0,
    qualified: 0,
    proposal: null,
  });
  expect(run().evidence[3].template).toBe(template);
  expect(() => run(accept(change.id))).toThrow(/changed/);
  expect(fetch).not.toHaveBeenCalled();
});

it("preserves a rejection without re-proposing the same edit", () => {
  const change = propose();
  run({ ...accept(change.id), choice: "reject", reason: "Already explained." });
  expect(run(observation(4))).toMatchObject({
    proposal: null,
    reviews: [{ choice: "reject", change }],
  });
  expect(run().templates).toHaveLength(1);
});

it("corrects attribution by superseding a thread, never duplicating or erasing it", () => {
  const state = run(accept(propose().id));
  const v2 = state.templates[1].id;
  const original = { ...observation(4), template: v2 };
  const previous = run(original).evidence.at(-1)!.id;
  const update = { ...original, previous, number: "00000005" };
  expect(() => run(update)).toThrow(/correction/);
  const changed = run({ ...update, correction: "Wrong company number" });
  expect(changed.qualified).toBe(1);
  expect(changed.evidence.at(-2)?.number).toBe(original.number);
  const move = {
    ...update,
    template,
    previous: changed.evidence.at(-1)!.id,
    correction: "Original template was used",
  };
  expect(() => run({ ...move, number: "00000001" })).toThrow(/latest/);
  const moved = run(move);
  expect(moved.attempts).toBe(0);
  expect(moved.evidence.at(-1)).toMatchObject(move);
  expect(moved.reviews).toEqual(state.reviews);
});

it.each(["optOut", "agency"] as const)(
  "applies %s across ICPs and invalidates stale reviews",
  (outcome) => {
    const change = propose();
    const previous = run().evidence[0].id;
    const stop = { ...observation(1, outcome), previous };
    run(stop);
    expect(run(stop)).toMatchObject({
      proposal: null,
      attempts: 3,
      qualified: 2,
    });
    expect(run().evidence).toHaveLength(4);
    expect(() => run(accept(change.id))).toThrow(/changed/);
    const second = run(baseline, other).templates[0];
    expect(() =>
      run({ ...observation(1), template: second.id, reference: "new" }, other),
    ).toThrow(/suppressed/);
  },
);

it("revokes a pending proposal when a different workflow records a stop", () => {
  const change = propose();
  const second = run(baseline, other).templates[0];
  run(
    { ...observation(1, "optOut"), template: second.id, reference: "other" },
    other,
  );
  expect(run().qualified).toBe(2);
  expect(() => run(accept(change.id))).toThrow(/changed/);
});

it("corrects interest to an already suppressed company without keeping its vote", () => {
  const change = propose();
  const previous = run().evidence[0].id;
  run(observation(4, "optOut"));
  const corrected = run({
    ...observation(1),
    previous,
    number: "00000004",
    correction: "Transposed number",
  });
  expect(corrected).toMatchObject({
    attempts: 3,
    qualified: 2,
    proposal: null,
  });
  expect(corrected.evidence.at(-1)?.suppressed).toBe(true);
  expect(() => run(accept(change.id))).toThrow(/changed/);
});

it("carries a corrected stop to the right account without releasing the original", () => {
  run(observation(1));
  const previous = run(observation(2, "optOut")).evidence.at(-1)!.id;
  const correct = {
    ...observation(2, "optOut"),
    previous,
    number: "00000001",
    correction: "Wrong account",
  };
  expect(() =>
    run({ ...correct, outcome: "interested", number: "00000003" }),
  ).toThrow(/suppressed/);
  const result = run(correct);
  expect(result.qualified).toBe(0);
  expect(result.evidence.every((row) => row.suppressed)).toBe(true);
});

it("routes zero interest and bounces to review rather than rewriting", () => {
  for (let i = 1; i <= 20; i++) run(observation(i, "silence"));
  expect(run().message).toMatch(/offer or cohort/);
  run(observation(21, "bounce"));
  for (let i = 22; i <= 24; i++) run(observation(i));
  expect(run().proposal).toBeNull();
  expect(run().message).toMatch(/delivery/);
});
