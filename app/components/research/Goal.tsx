import { GATEWAY_MODELS } from "../../../lib/ingest/plan";
type ModelChoice = {
  model?: string;
  workspace?: string;
  choose: (model?: string) => void;
};

export function GatewayModel({
  model,
  workspace,
  choose,
  disabled,
}: ModelChoice & { disabled?: boolean }) {
  const options = new Set<string>(GATEWAY_MODELS);
  if (workspace) options.add(workspace);
  if (model) options.add(model);
  return (
    <label className="model-choice">
      <span>Vercel AI Gateway model</span>
      <select
        disabled={disabled}
        value={model || ""}
        onChange={(e) => choose(e.target.value || undefined)}
      >
        <option value="">
          {workspace ? workspace + " · Default" : "Workspace default"}
        </option>
        {[...options].map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </select>
    </label>
  );
}
