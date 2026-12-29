"use client";
import { useState } from "react";
import { ArrowRight, X } from "lucide-react";

export type BriefFields = {
  name: string;
  industries: string[];
  region: string | null;
  clues: string[];
  against: string[];
  supportingQuery: string;
  contraryQuery: string;
  maxPerIndustry: number;
  passagesPerCompany?: number;
  enrichment?: { goal: string; rounds: number };
  kind: "workflow_step" | "service_offering";
};

const examples = {
  food: {
    name: "Ice cream makers",
    industry: "10520",
    question:
      "How do teams pass revised wholesale orders to the packing team before dispatch?",
    clue: "amended orders by hand",
    against: "automatically sync revised orders",
    supportingQuery:
      "UK ice cream manufacturer wholesale order changes phone cutoff",
    contraryQuery: "UK ice cream wholesale amend order online portal dispatch",
  },
  service: {
    name: "Field service teams",
    industry: "80200, 43220",
    question:
      "How does a completed visit reach the team that raises the invoice?",
    clue: "paper job sheets",
    against: "automatically sync signed jobs",
    supportingQuery: "UK field service engineer paper job sheets invoicing",
    contraryQuery: "UK field service digital job sheets automatic invoicing",
  },
  custom: {
    name: "",
    industry: "",
    question: "",
    clue: "",
    against: "",
    supportingQuery: "",
    contraryQuery: "",
  },
};

export const sampleQuestions = {
  food: "Find UK ice cream makers and check how wholesale order changes reach the packing team.",
  service:
    "Find UK field service companies and check how signed job sheets reach billing.",
};

export function exampleBrief(goal: string): BriefFields | undefined {
  const match = (
    Object.keys(sampleQuestions) as (keyof typeof sampleQuestions)[]
  ).find((key) => sampleQuestions[key] === goal.trim());
  if (!match) return;
  const s = examples[match];
  return {
    name: s.name,
    industries: s.industry.split(", "),
    region: null,
    clues: [s.clue],
    against: [s.against],
    supportingQuery: s.supportingQuery,
    contraryQuery: s.contraryQuery,
    maxPerIndustry: 25,
    kind: "workflow_step",
  };
}

export function ResearchBrief({
  goal,
  fixture,
  busy,
  submit,
  close,
}: {
  goal: string;
  fixture: boolean;
  busy: boolean;
  submit: (question: string, brief: BriefFields) => Promise<void>;
  close: () => void;
}) {
  const [example, setExample] = useState<keyof typeof examples>(
    goal.trim() === sampleQuestions.food
      ? "food"
      : goal.trim() === sampleQuestions.service
        ? "service"
        : goal.trim()
          ? "custom"
          : "food",
  );
  const selected = examples[example];
  return (
    <section className="gs-brief" aria-label="Research brief">
      <header>
        <strong>Search criteria</strong>
        <button
          type="button"
          className="gs-icon gs-quiet"
          aria-label="Close brief"
          onClick={close}
          disabled={busy}
        >
          <X size={15} />
        </button>
      </header>
      <div className="gs-examples">
        {(["food", "service", "custom"] as const).map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === example}
            onClick={() => setExample(id)}
            disabled={busy}
          >
            {
              {
                food: "Food manufacturing",
                service: "Field service",
                custom: "Custom",
              }[id]
            }
          </button>
        ))}
      </div>
      <form
        key={example}
        aria-label="Plan settings"
        onSubmit={async (e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const read = (name: string) => String(data.get(name) ?? "").trim();
          const split = (name: string) =>
            read(name)
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
          await submit(read("question"), {
            name: read("name"),
            industries: split("industry"),
            region: read("region") || null,
            clues: split("clue"),
            against: split("against"),
            supportingQuery: read("supportingQuery"),
            contraryQuery: read("contraryQuery"),
            maxPerIndustry: Number(read("limit")),
            passagesPerCompany: Number(read("passages")),
            ...(read("improve") && {
              enrichment: { goal: read("improve"), rounds: 3 },
            }),
            kind:
              read("kind") === "service_offering"
                ? "service_offering"
                : "workflow_step",
          });
        }}
      >
        <label>
          Market name
          <input
            name="name"
            required
            maxLength={80}
            defaultValue={selected.name}
          />
        </label>
        <label>
          GB SIC codes
          <input
            name="industry"
            required
            placeholder="10520, 10519"
            defaultValue={selected.industry}
          />
        </label>
        <label className="gs-wide">
          Question to investigate
          <textarea
            name="question"
            required
            minLength={3}
            maxLength={500}
            rows={2}
            defaultValue={example === "custom" ? goal : selected.question}
          />
        </label>
        <label>
          Clues
          <input
            name="clue"
            required
            minLength={3}
            placeholder="Separate with commas"
            defaultValue={selected.clue}
          />
        </label>
        <label>
          Evidence against
          <input
            name="against"
            required
            minLength={3}
            placeholder="Separate with commas"
            defaultValue={selected.against}
          />
        </label>
        <label className="gs-wide">
          Search for the process
          <input
            name="supportingQuery"
            required
            minLength={3}
            maxLength={200}
            defaultValue={selected.supportingQuery}
          />
        </label>
        <label className="gs-wide">
          Search for an alternative
          <input
            name="contraryQuery"
            required
            minLength={3}
            maxLength={200}
            defaultValue={selected.contraryQuery}
          />
        </label>
        <label>
          Region
          <input name="region" maxLength={80} placeholder="All GB regions" />
        </label>
        <label>
          Register limit per SIC
          <input
            type="number"
            min="1"
            max="100"
            name="limit"
            required
            defaultValue={25}
          />
        </label>
        <label>
          Fact type
          <select name="kind">
            <option value="workflow_step">Workflow step</option>
            <option value="service_offering">Service offering</option>
          </select>
        </label>
        <label>
          Passages per company
          <select name="passages" defaultValue="1">
            <option value="1">1 · First match</option>
            <option value="2">2 · Check both sides</option>
            <option value="3">3 · More context</option>
          </select>
        </label>
        <label className="gs-wide">
          Enrichment goal (optional)
          <input
            name="improve"
            minLength={3}
            maxLength={500}
            placeholder="Which sources could reveal who owns this handoff?"
          />
          <small>
            A researcher and critic can plan tests over three rounds.
          </small>
        </label>
        <button className="primary gs-wide" disabled={busy}>
          {busy ? "Checking…" : "Preview plan"} <ArrowRight size={14} />
        </button>
        <p className="gs-wide">
          {fixture ? "Fictional test data. " : ""}Preview creates no graphs and
          makes no provider calls.
        </p>
      </form>
    </section>
  );
}
