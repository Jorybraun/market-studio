import {
  ArrowRight,
  Workflow,
  ArrowUp,
  Sparkles,
  CornerDownLeft,
  Building2,
  Undo2,
  Ellipsis,
  ChevronRight,
} from "lucide-react";
import { useState } from "react";
import type { IndustryIdea } from "../../../lib/agents/source-planner/workflow";
import { GATEWAY_MODELS } from "../../../lib/ingest/plan";
import {
  Conversation,
  ConversationContent,
  Message,
  MessageContent,
  PromptInputTextarea,
} from "../ai-elements/conversation";
import type { ChatMessage } from "../../../lib/ingest/conversation";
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

export function Goal({
  value,
  change,
  submit,
  busy,
  gateway,
  messages,
  undo,
  review,
  focus,
  focusLabel,
  focusDetail,
  drafting,
  open,
  clear,
}: {
  messages: ChatMessage[];
  undo?: () => void;
  review?: () => void;
  focus?: string;
  focusLabel?: string;
  focusDetail?: string;
  drafting?: boolean;
  open: (id: string) => void;
  clear: () => void;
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
  const address =
    !messages.length && !focus && !review ? pageAddress(value) : undefined;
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
  const starters = profile
    ? [
        "Which buyers would need our service most?",
        "What evidence would rule them out?",
      ]
    : [
        "Find UK freight firms that check customs forms by hand",
        "Which signals would challenge this market?",
      ];
  const companyTools = (
    <>
      <button
        type="button"
        disabled={locked}
        onClick={() => {
          setError("");
          setDraft(profile ?? { site: "", description: "" });
        }}
      >
        <Building2 size={14} />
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
    </>
  );
  return (
    <div className="eve">
      <div className="line eve-heading">
        <Sparkles size={16} />
        <strong>Eve</strong>
        {focus ? (
          <>
            <ChevronRight size={13} />
            <button
              type="button"
              className="quiet eve-focus"
              disabled={locked}
              onClick={() => open(focus)}
              title={focusLabel}
            >
              {focusLabel}
            </button>
            <button
              type="button"
              className="quiet push"
              aria-label="Eve options"
              title="Company and chat options"
              popoverTarget="eve-options"
            >
              <Ellipsis size={17} />
            </button>
            <div
              popover="auto"
              id="eve-options"
              className="card-picker"
              onClick={(e) => {
                if ((e.target as Element).closest("button"))
                  e.currentTarget.hidePopover();
              }}
            >
              {companyTools}
              {!!messages.length && (
                <button disabled={locked} onClick={clear}>
                  Clear chat
                </button>
              )}
            </div>
          </>
        ) : (
          messages.length > 0 && (
            <button className="push quiet" disabled={locked} onClick={clear}>
              Clear chat
            </button>
          )
        )}
      </div>
      <Conversation className="thread" aria-label="Conversation with Eve">
        <ConversationContent className="turns">
          {!messages.length && !focus && (
            <>
              <Message from="assistant">
                <MessageContent>
                  <h2>Who should we investigate?</h2>
                  {profile ? (
                    <>
                      I’ll use your profile for{" "}
                      <b>{profile.site || "this company"}</b> to connect a
                      buyer’s work to what you sell.
                    </>
                  ) : (
                    "Describe a buyer and a task, or paste your company website. We’ll turn that into a workflow you can test."
                  )}
                </MessageContent>
              </Message>
              <div className="suggestions">
                {starters.map((text) => (
                  <button
                    type="button"
                    key={text}
                    disabled={locked}
                    onClick={() => {
                      change(text);
                      document.getElementById("goal")?.focus();
                    }}
                  >
                    {text}
                    <CornerDownLeft size={13} />
                  </button>
                ))}
              </div>
            </>
          )}
          {focus && (
            <div className="eve-selection" key={focus} title={focusDetail}>
              {focusDetail}
            </div>
          )}
          {messages.map(({ role, text }, i) => (
            <Message key={i} from={role}>
              <MessageContent>{text}</MessageContent>
            </Message>
          ))}
          {drafting && <span role="status">Eve is checking the workflow…</span>}
          {!busy && (review || undo) && (
            <div className="line wrap">
              {review && (
                <button onClick={review}>
                  Review sources <ArrowRight size={14} />
                </button>
              )}
              {undo && (
                <button className="quiet" disabled={locked} onClick={undo}>
                  <Undo2 size={14} /> Undo
                </button>
              )}
            </div>
          )}
        </ConversationContent>
      </Conversation>
      <form
        className="compose"
        onSubmit={(e) => {
          e.preventDefault();
          if (!locked && !address && value.trim()) {
            setError("");
            submit(value.trim());
          }
        }}
      >
        {error && <p role="alert">{error}</p>}
        {pending && <small role="status">{pending}</small>}
        {address ? (
          <>
            <p>
              Read this page and its robots policy once to draft your company
              profile. No prospect search.
            </p>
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
                className="primary"
                disabled={locked}
                onClick={() => readPage(address)}
              >
                Read my website
              </button>
            </div>
          </>
        ) : (
          !focus && (
            <div className="line wrap context-tools">{companyTools}</div>
          )
        )}
        <div className="prompt">
          <PromptInputTextarea
            aria-label={
              profile
                ? "What should we research?"
                : "Your company website or research goal"
            }
            id="goal"
            rows={3}
            maxLength={500}
            disabled={locked}
            value={value}
            placeholder={
              focus
                ? "Ask Eve to edit this card…"
                : messages.length
                  ? "Ask Eve to change a card…"
                  : "Message Eve or paste a website…"
            }
            onChange={(e) => {
              change(e.target.value);
              setError("");
            }}
          />
          <div className="line">
            {gateway ? (
              <GatewayModel {...gateway} disabled={locked} />
            ) : (
              <span className="micro">Workspace planner</span>
            )}
            <button
              type="submit"
              className="push primary"
              aria-label="Send message"
              title="Send message"
              disabled={locked || !value.trim() || !!address}
            >
              <ArrowUp size={17} />
            </button>
          </div>
        </div>
        <small>
          {gateway
            ? "The model receives chat, public workflow details and your company profile."
            : "No sources are read until you approve."}
        </small>
      </form>
    </div>
  );
}
