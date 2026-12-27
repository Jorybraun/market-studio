export type Thesis = {
  segment: string;
  alternative: string;
  rationale: string;
  icp: string;
  buyer: string;
  approver: string;
  trigger: string;
  window: string;
  exclusions: string;
  hold: string;
};

type Section = "market" | "buyer" | "signal";

const sections: Record<
  Section,
  { note: string; fields: [keyof Thesis, string, string][] }
> = {
  market: {
    note: "Market hypothesis · TAM unsized",
    fields: [
      ["segment", "First segment", "Which companies should we study first?"],
      ["alternative", "Competing segment", "Who else could we serve?"],
      ["rationale", "Why this segment first?", "What tips the choice?"],
    ],
  },
  buyer: {
    note: "Buyer hypothesis · Flag unknown roles",
    fields: [
      ["icp", "Ideal customer profile", "What makes a company a fit?"],
      ["buyer", "Work owner", "Who is responsible for the work?"],
      ["approver", "Commercial approver", "Who can agree to terms?"],
    ],
  },
  signal: {
    note: "Signal hypothesis · Buying intent unknown",
    fields: [
      ["trigger", "Trigger event", "What observable change starts a review?"],
      ["window", "Freshness window", "How recent must the event be?"],
      ["exclusions", "Exclusions", "What rules a company out?"],
      [
        "hold",
        "Hold for review",
        "What missing or conflicting evidence needs checking?",
      ],
    ],
  },
};

export function MarketThesis({
  section,
  value,
  onChange,
  disabled,
}: {
  section: Section;
  value: Thesis;
  onChange: (next: Thesis) => void;
  disabled?: boolean;
}) {
  const { note, fields } = sections[section];
  return (
    <fieldset className="form" disabled={disabled}>
      <legend className="micro" style={{ padding: "0 0 6px" }}>
        {note}
      </legend>
      {fields.map(([key, label, placeholder]) => (
        <label key={key}>
          {label}
          <textarea
            rows={2}
            style={{ fieldSizing: "content", maxHeight: "8lh" }}
            required
            minLength={3}
            maxLength={240}
            placeholder={placeholder}
            value={value[key]}
            onChange={(event) =>
              onChange({ ...value, [key]: event.target.value })
            }
          />
        </label>
      ))}
    </fieldset>
  );
}
