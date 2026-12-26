import { ArrowRight, Workflow } from "lucide-react";

export function Goal({
  value,
  change,
  submit,
  busy,
}: {
  value: string;
  change: (goal: string) => void;
  submit: () => void;
  busy: boolean;
}) {
  return (
    <form
      className="goal"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && value.trim().length >= 6) submit();
      }}
    >
      <span className="line eyebrow">
        <Workflow size={15} /> Eve / Workflow builder
      </span>
      <label htmlFor="goal">What should we research?</label>
      <textarea
        id="goal"
        value={value}
        disabled={busy}
        rows={3}
        maxLength={500}
        onChange={(e) => change(e.target.value)}
        placeholder="Describe the companies and the work you want to investigate…"
      />
      <div className="line wrap">
        <small>
          {busy
            ? "Drafting sources, evidence checks and output…"
            : "No searches until you approve."}
        </small>
        <button
          className="push primary"
          disabled={busy || value.trim().length < 6}
        >
          {busy ? "Building…" : "Build workflow"} <ArrowRight size={16} />
        </button>
      </div>
    </form>
  );
}
