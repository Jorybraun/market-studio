import { ArrowRight, Workflow } from "lucide-react";
import { useState } from "react";
import type { IndustryIdea } from "../../../lib/agents/source-planner/workflow";
import { GATEWAY_MODELS } from "../../../lib/ingest/plan";
import { api } from "../../client";

type Profile = { site: string; description: string };
const key = "studio:company:v1";
export function savedCompany(): Profile | undefined {
  try {
    const profile = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      typeof profile?.site === "string" &&
      typeof profile.description === "string"
    )
      return profile;
  } catch {
    return undefined;
  }
}
function pageAddress(input: string) {
  const value = input.trim();
  if (
    !/^(?:https?:\/\/|(?:[\w-]+\.)+[a-z]{2,}(?:\/|$))/i.test(value) ||
    /\s/.test(value)
  )
    return;
  return /^https?:\/\//i.test(value) ? value : "https://" + value;
}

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
      Vercel AI Gateway model
      <select
        disabled={disabled}
        value={model || ""}
        onChange={(e) => choose(e.target.value || undefined)}
      >
        <option value="">
          Workspace default{workspace ? " · " + workspace : ""}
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

export function Goal({
  value,
  change,
  submit,
  busy,
  gateway,
}: {
  value: string;
  change: (goal: string) => void;
  submit: (text: string, idea?: IndustryIdea) => void;
  busy: boolean;
  gateway?: ModelChoice;
}) {
  const [profile, setProfile] = useState(savedCompany);
  const [draft, setDraft] = useState<Profile>();
  const [ideas, setIdeas] = useState<IndustryIdea[]>([]);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const address = pageAddress(value);
  const locked = busy || !!pending;

  async function readPage(approvedPage: string) {
    setPending("Reading your website…");
    setError("");
    try {
      setDraft(
        await api<Profile>("companyPage", { approvedPage }, "/api/ingest"),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read the page.");
    } finally {
      setPending("");
    }
  }
  async function suggest(company: Profile) {
    setPending("Matching your services to buyer workflows…");
    setError("");
    try {
      const result = await api<IndustryIdea[]>(
        "industries",
        { company: company.description, model: gateway?.model },
        "/api/ingest",
      );
      localStorage.setItem(key, JSON.stringify(company));
      setProfile(company);
      setIdeas(result);
      if (!result.length)
        setError(
          "Profile saved. Industry suggestions need a configured AI provider. Enter a goal to build with local rules.",
        );
      setDraft(undefined);
      if (address) change("");
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not suggest industries.",
      );
    } finally {
      setPending("");
    }
  }
  function reset() {
    setDraft(undefined);
    setIdeas([]);
    setError("");
  }
  if (draft || ideas.length)
    return (
      <section className="goal company">
        <span className="line eyebrow">
          <Workflow size={15} /> Eve /{" "}
          {draft ? "Your company" : "Possible markets"}
        </span>
        {gateway && <GatewayModel {...gateway} disabled={locked} />}
        {draft ? (
          <>
            <label htmlFor="company">What does your company offer?</label>
            {draft.site && (
              <small>
                Draft from {draft.site} · Check the wording before saving.
              </small>
            )}
            <textarea
              id="company"
              rows={5}
              disabled={locked}
              maxLength={500}
              value={draft.description}
              placeholder="What do you sell, who uses it and what work does it replace?"
              onChange={(e) => {
                setDraft({ ...draft, description: e.target.value });
                setError("");
              }}
            />
            <small>
              Saved in this browser for future workflows. Use public details
              only.
              {gateway &&
                " Suggestions send this description to the selected model."}
            </small>
            {error && <p role="alert">{error}</p>}
            <div className="line wrap">
              <button disabled={locked} onClick={reset}>
                Back
              </button>
              {profile && (
                <button
                  disabled={locked}
                  onClick={() => {
                    localStorage.removeItem(key);
                    setProfile(undefined);
                    reset();
                  }}
                >
                  Forget company
                </button>
              )}
              <button
                className="push primary"
                disabled={locked || draft.description.trim().length < 12}
                onClick={() => suggest(draft)}
              >
                Save & suggest industries
              </button>
            </div>
          </>
        ) : (
          <>
            <h2>Which market should we investigate?</h2>
            <span>{profile?.description}</span>
            <small>
              Based on {profile?.site || "your company description"}. These are
              hypotheses, not search results. Choose one to review the searches.
            </small>
            {ideas.map((idea) => (
              <button
                key={idea.industry}
                className="chooser"
                disabled={locked}
                onClick={() => {
                  reset();
                  submit(
                    "Find " +
                      idea.industry +
                      ". Investigate the " +
                      idea.jobTitle +
                      " role: " +
                      idea.task +
                      ". Check for " +
                      idea.existingSolution +
                      " as an alternative.",
                    idea,
                  );
                }}
              >
                <span>
                  <strong>{idea.industry}</strong>
                  <span>
                    {idea.jobTitle} · {idea.task}
                  </span>
                  {ideas.filter((other) => other.why === idea.why).length ===
                    1 && <span>{idea.why}</span>}
                  <small>
                    Look on {idea.source} pages for “{idea.clue}”.
                  </small>
                  <small>May already be solved: {idea.existingSolution}</small>
                </span>
                <ArrowRight size={16} />
              </button>
            ))}
            <div className="line wrap">
              <button onClick={reset}>Back to goal</button>
              <button
                onClick={() => {
                  setIdeas([]);
                  setDraft(profile);
                }}
              >
                Edit company
              </button>
            </div>
          </>
        )}
        {pending && <small role="status">{pending}</small>}
      </section>
    );
  return (
    <form
      className="goal"
      onSubmit={(e) => {
        e.preventDefault();
        if (!locked && !address && value.trim().length >= 6) submit(value);
      }}
    >
      <span className="line eyebrow">
        <Workflow size={15} /> Eve / Workflow builder
      </span>
      {gateway && <GatewayModel {...gateway} disabled={locked} />}
      <label htmlFor="goal">
        {profile
          ? "What should we research?"
          : "Your company website or research goal"}
      </label>
      <textarea
        id="goal"
        value={value}
        disabled={locked}
        rows={3}
        maxLength={500}
        onChange={(e) => {
          change(e.target.value);
          setError("");
        }}
        placeholder="Paste your company website to find markets, or enter a research goal…"
      />
      {error && <p role="alert">{error}</p>}
      {pending && <small role="status">{pending}</small>}
      {address ? (
        <>
          <small>
            Read this page and its robots policy once to draft your company
            profile. No prospect search.
          </small>
          <div className="line wrap">
            <button
              type="button"
              disabled={locked}
              onClick={() => {
                setError("");
                setDraft({ site: "", description: "" });
              }}
            >
              Describe instead
            </button>
            <button
              type="button"
              className="push primary"
              disabled={locked}
              onClick={() => readPage(address)}
            >
              Read my website
            </button>
          </div>
        </>
      ) : (
        <>
          {profile && (
            <p>
              Using {profile.site || "your company profile"} ·{" "}
              {profile.description.slice(0, 90)}
              {profile.description.length > 90 ? "…" : ""}
            </p>
          )}
          <div className="line wrap">
            <button
              type="button"
              disabled={locked}
              onClick={() => {
                setError("");
                setDraft(profile ?? { site: "", description: "" });
              }}
            >
              {profile ? "Edit company" : "Describe my company"}
            </button>
            {profile && (
              <button
                type="button"
                disabled={locked}
                onClick={() => suggest(profile)}
              >
                Suggest industries
              </button>
            )}
          </div>
          <div className="line wrap">
            <small>
              {busy
                ? "Drafting sources, evidence checks and output…"
                : gateway
                  ? "Building sends your goal and any saved company profile to the selected model."
                  : "No searches until you approve."}
            </small>
            <button
              className="push primary"
              disabled={locked || value.trim().length < 6}
            >
              {busy ? "Building…" : "Build workflow"} <ArrowRight size={16} />
            </button>
          </div>
        </>
      )}
    </form>
  );
}
