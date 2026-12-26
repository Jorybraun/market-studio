import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { compare, execution, type Comparison, type Execution } from "./metrics";
import {
  digest,
  freeze,
  freezeSuite,
  id,
  keys,
  result,
  version,
  type AgentVersion,
  type EvalExample,
  type EvalSuite,
  type Result,
} from "./suite";

const principal = z.strictObject({ kind: z.enum(["operator", "agent"]), id });
type Principal = z.infer<typeof principal>;
type Role = AgentVersion["role"];
type Review = {
  report: Comparison;
  baseline: Execution;
  challenger: Execution;
};
type Decision = {
  action: "promote" | "retire";
  reason: string;
  suiteKey: string;
};
type EventKind =
  | "version"
  | "suite"
  | "quarantine"
  | "shadow"
  | "review"
  | "production"
  | "decision";

// Inject the workspace writer and authenticated principal resolver from the
// control plane. Never bind these or independent grader receipts to agent tools.
export class EvalRegistry {
  constructor(
    private db: DatabaseSync,
    private identify: () => Principal,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS eval_events (
        seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, key TEXT NOT NULL,
        role TEXT NOT NULL, actor TEXT NOT NULL, payload TEXT NOT NULL,
        created_at TEXT NOT NULL, UNIQUE(kind,key)
      );
      CREATE TRIGGER IF NOT EXISTS eval_no_update BEFORE UPDATE ON eval_events
      BEGIN SELECT RAISE(ABORT,'immutable eval'); END;
      CREATE TRIGGER IF NOT EXISTS eval_no_delete BEFORE DELETE ON eval_events
      BEGIN SELECT RAISE(ABORT,'immutable eval'); END;
    `);
  }
  private operator() {
    const actor = principal.parse(this.identify());
    if (actor.kind !== "operator") throw Error("Operator required");
    return actor;
  }
  private write<T>(operation: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = operation();
      this.db.exec("COMMIT");
      return freeze(value);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  private append(
    kind: EventKind,
    key: string,
    role: Role,
    actor: Principal,
    payload: unknown,
  ) {
    this.db
      .prepare(
        "INSERT INTO eval_events(kind,key,role,actor,payload,created_at) VALUES(?,?,?,?,?,?)",
      )
      .run(
        kind,
        key,
        role,
        JSON.stringify(actor),
        JSON.stringify(payload),
        new Date().toISOString(),
      );
  }
  private read<T>(kind: EventKind, key: string): T | undefined {
    const row = this.db
      .prepare("SELECT payload FROM eval_events WHERE kind=? AND key=?")
      .get(kind, key);
    if (row) return freeze(JSON.parse(String(row.payload)));
  }
  private require<T>(kind: EventKind, key: string): T {
    const value = this.read<T>(kind, key);
    if (!value) throw Error("Missing " + kind);
    return value;
  }
  current(role: Role): AgentVersion | undefined {
    this.operator();
    const row = this.db
      .prepare(
        "SELECT key FROM eval_events WHERE kind='production' AND role=? ORDER BY seq DESC LIMIT 1",
      )
      .get(role);
    if (row) return this.require<AgentVersion>("version", String(row.key));
  }
  // Bootstrap only the already deployed comparator. Later changes must
  // reference a complete paired review.
  baseline(input: AgentVersion) {
    const actor = this.operator();
    const agent = version.parse(input);
    this.write(() => {
      if (this.current(agent.role)) throw Error("Already initialized");
      this.append("version", agent.id, agent.role, actor, agent);
      this.append("production", agent.id, agent.role, actor, { initial: true });
    });
  }
  propose(input: AgentVersion) {
    const actor = principal.parse(this.identify());
    const agent = version.parse(input);
    this.append("version", agent.id, agent.role, actor, agent);
  }
  register(input: EvalSuite) {
    const actor = this.operator();
    const suite = freezeSuite(input);
    const key = digest([suite.id, suite.revision]);
    return this.write(() => {
      const existing = this.read<EvalSuite>("suite", key);
      if (existing) {
        if (digest(existing) !== digest(suite))
          throw Error("Suite revision already frozen");
        return key;
      }
      // Protect the partition even across renamed or corrected suites.
      const assigned = new Map<string, EvalExample["split"]>();
      for (const record of this.db
        .prepare("SELECT payload FROM eval_events WHERE kind='suite'")
        .iterate()) {
        const prior: EvalSuite = JSON.parse(String(record.payload));
        for (const row of prior.examples) {
          for (const group of keys(row)) assigned.set(group, row.split);
        }
      }
      for (const row of suite.examples) {
        for (const group of keys(row)) {
          const prior = assigned.get(group);
          if (prior === "test" || (prior && row.split === "test"))
            throw Error("Holdout group already used");
          if (prior && prior !== row.split)
            throw Error("Split overlap across revisions");
        }
      }
      this.append("suite", key, suite.role, actor, suite);
      return key;
    });
  }
  quarantine(
    suiteKey: string,
    exampleId: string,
    correction: Result,
    reason: string,
  ) {
    const actor = this.operator();
    const suite = this.require<EvalSuite>("suite", suiteKey);
    if (!suite.examples.some((e) => e.id === exampleId))
      throw Error("Missing example");
    const proposal = {
      suiteKey,
      exampleId,
      correction: result.parse(correction),
      reason: id.parse(reason),
    };
    this.append("quarantine", digest(proposal), suite.role, actor, proposal);
  }
  snapshot(suiteKey: string) {
    this.operator();
    const suite = this.require<EvalSuite>("suite", suiteKey);
    if (this.read("review", suiteKey)) return suite;
    return freeze({
      ...suite,
      examples: suite.examples.filter((e) => e.split !== "test"),
    });
  }
  report(suiteKey: string) {
    this.operator();
    return this.require<Review>("review", suiteKey).report;
  }
  shadow(suiteKey: string, baseline: Execution, challenger: Execution) {
    return this.evaluate("shadow", suiteKey, baseline, challenger);
  }
  review(suiteKey: string, baseline: Execution, challenger: Execution) {
    return this.evaluate("review", suiteKey, baseline, challenger);
  }
  private assertFirstReview(candidateId: string, suiteKey: string) {
    // Older journals can contain multiple reviews before a decision.
    const first = this.db
      .prepare(
        `SELECT key FROM eval_events
         WHERE kind='review' AND json_extract(payload, '$.challenger.versionId')=?
         ORDER BY seq LIMIT 1`,
      )
      .get(candidateId);
    if (first && first.key !== suiteKey)
      throw Error("Candidate already reviewed on another suite");
  }
  private evaluate(
    stage: "shadow" | "review",
    suiteKey: string,
    base: Execution,
    candidate: Execution,
  ) {
    const actor = this.operator();
    const baseline = execution.parse(base),
      challenger = execution.parse(candidate);
    return this.write(() => {
      // Shadows written before comparator pinning still bind their original pair.
      const legacyKey = digest([suiteKey, challenger.versionId]);
      const legacy = this.read<Review>("shadow", legacyKey);
      const shadowKey =
        legacy?.baseline.versionId === baseline.versionId
          ? legacyKey
          : digest([suiteKey, challenger.versionId, baseline.versionId]);
      const key = stage === "shadow" ? shadowKey : suiteKey;
      const existing = this.read<Review>(stage, key);
      if (existing) {
        if (
          digest([baseline, challenger]) !==
          digest([existing.baseline, existing.challenger])
        )
          throw Error("Frozen evaluation already used");
        return existing.report;
      }
      const suite = this.require<EvalSuite>("suite", suiteKey);
      const current = this.current(suite.role);
      if (!current || current.id !== baseline.versionId)
        throw Error("Stale baseline");
      const agent = this.require<AgentVersion>("version", challenger.versionId);
      if (this.read("decision", agent.id) || this.read("production", agent.id))
        throw Error("Version already decided");
      if (stage === "review") this.assertFirstReview(agent.id, suiteKey);
      const shadow =
        stage === "review"
          ? this.require<Review>("shadow", shadowKey)
          : undefined;
      if (shadow && shadow.baseline.versionId !== current.id)
        throw Error("Stale shadow");
      if (!shadow && this.read("review", suiteKey))
        throw Error("Holdout already opened");
      // A new comparator cannot erase failures of the same frozen candidate.
      const shadowSafety = shadow
        ? this.db
            .prepare(
              `SELECT DISTINCT failure.value AS reason FROM eval_events,
             json_each(payload, '$.report.candidate.safety') AS failure
             WHERE eval_events.kind='shadow'
               AND json_extract(payload, '$.challenger.versionId')=?
               AND json_extract(payload, '$.report.suiteHash')=?`,
            )
            .all(agent.id, shadow.report.suiteHash)
            .map((row) => String(row.reason))
        : [];
      const report = compare(
        suite,
        stage === "shadow" ? "development" : "test",
        current,
        agent,
        baseline,
        challenger,
        shadowSafety,
      );
      this.append(stage, key, suite.role, actor, {
        report,
        baseline,
        challenger,
      });
      return report;
    });
  }
  decide(suiteKey: string, action: Decision["action"], reason: string) {
    const actor = this.operator();
    const decision = {
      suiteKey,
      action: z.enum(["promote", "retire"]).parse(action),
      reason: id.parse(reason),
    };
    return this.write(() => {
      const report = this.report(suiteKey);
      const candidate = this.require<AgentVersion>(
        "version",
        report.candidate.versionId,
      );
      const prior = this.read<Decision>("decision", candidate.id);
      if (prior) {
        if (digest(prior) !== digest(decision))
          throw Error("Decision already recorded");
        return prior;
      }
      if (action === "promote") {
        this.assertFirstReview(candidate.id, suiteKey);
        if (report.blocks.length) throw Error(report.blocks.join(", "));
        if (this.current(candidate.role)?.id !== report.current.versionId)
          throw Error("Stale review");
        this.append("production", candidate.id, candidate.role, actor, {
          suiteKey,
        });
      }
      this.append("decision", candidate.id, candidate.role, actor, decision);
      return decision;
    });
  }
}
