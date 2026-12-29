import {
  ArrowRight,
  Workflow,
  ArrowUp,
  Building2,
  Undo2,
  Ellipsis,
  ChevronRight,
} from "lucide-react";
import { useState } from "react";
import type { IndustryIdea } from "../../../lib/agents/source-planner/workflow";
import { GATEWAY_MODELS, type PlannerRuntime } from "../../../lib/ingest/plan";
import { plannerLabel } from "../../../lib/ingest/ops";
import {
  Conversation,
  ConversationContent,
  Message,
  MessageContent,
  PromptInputTextarea,
} from "../ai-elements/conversation";
import {
  asksForWebsite,
  firstQuestion,
  type ChatMessage,
} from "../../../lib/ingest/conversation";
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
  proposed,
  interview,
  setInterview,
  runtime,
  canPrompt,
  hasThesis,
  fresh,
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
  proposed: boolean;
  interview: boolean;
  setInterview: (guided: boolean) => void;
  runtime?: PlannerRuntime;
  canPrompt: boolean;
  hasThesis: boolean;
  fresh: boolean;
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
  submit: (
    text: string,
    idea?: IndustryIdea,
    preset?: "pipey" | "advisory",
  ) => void;
  busy: boolean;
  gateway?: ModelChoice;
}) {
  const [profile, setProfile] = useState(savedCompany);
  const [draft, setDraft] = useState<Profile>();
  const [ideas, setIdeas] = useState<IndustryIdea[]>([]);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const local = runtime?.kind === "local-rules-v1";
  const unavailable = runtime?.kind === "unavailable" || !runtime;
  const model =
    runtime?.kind === "vercel-ai-gateway" ||
    runtime?.kind === "managed-agent-v1";
  const lastRequest = messages.at(-2);
  const address =
    (lastRequest?.role === "user" &&
      asksForWebsite(lastRequest.text, !fresh || !!focus)) ||
    ((interview || !messages.length) && !focus && !review)
      ? pageAddress(value)
      : undefined;
  const locked = busy || !!pending;
  const sendLabel = interview
    ? "Send answer"
    : local
      ? fresh
        ? "Draft with local rules"
        : "Send to local rules"
      : "Request model suggestion";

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
    setPending(
      local ? "Saving company…" : "Matching your services to buyer workflows…",
    );
    setError("");
    try {
      const result = local
        ? []
        : await api<IndustryIdea[]>(
            "industries",
            { company: company.description, model: gateway?.model },
            "/api/ingest",
          );
      localStorage.setItem(key, JSON.stringify(company));
      setProfile(company);
      setIdeas(result);
      if (!result.length)
        setError(
          "Profile saved. Industry suggestions need a configured AI provider.",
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
          <Workflow size={15} /> Source planning /{" "}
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
              {model &&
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
                {local ? "Save company" : "Save & suggest industries"}
              </button>
            </div>
          </>
        ) : (
          <>
            <h2>Which market should we investigate?</h2>
            <span>{profile?.description}</span>
            <small>
              The model suggested these markets based on{" "}
              {profile?.site || "your company description"}. Choose a hypothesis
              to draft searches with local rules. You can review and edit them
              before running.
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
              <button onClick={reset}>Back to planner</button>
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
      {profile && model && (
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
    <div className="source-planner">
      <div className="line source-planner-heading">
        <Workflow size={16} />
        <strong>Source planning</strong>
        {focus ? (
          <>
            <ChevronRight size={13} />
            <button
              type="button"
              className="quiet source-planner-focus"
              disabled={locked}
              onClick={() => open(focus)}
              title={focusLabel}
            >
              {focusLabel}
            </button>
            <button
              type="button"
              className="quiet push"
              aria-label="Planner options"
              title="Company and planning options"
              popoverTarget="source-planner-options"
            >
              <Ellipsis size={17} />
            </button>
            <div
              popover="auto"
              id="source-planner-options"
              className="card-picker"
              onClick={(e) => {
                if ((e.target as Element).closest("button"))
                  e.currentTarget.hidePopover();
              }}
            >
              {companyTools}
              {!!messages.length && (
                <button disabled={locked} onClick={clear}>
                  Clear history
                </button>
              )}
            </div>
          </>
        ) : (
          messages.length > 0 && (
            <button className="push quiet" disabled={locked} onClick={clear}>
              Clear history
            </button>
          )
        )}
      </div>
      <Conversation className="thread" aria-label="Planning history">
        <ConversationContent className="turns">
          {unavailable && (
            <p>
              {busy
                ? "Checking planner…"
                : "Source suggestions are unavailable. You can still edit the cards manually."}
            </p>
          )}
          {!unavailable &&
            fresh &&
            !focus &&
            !interview &&
            !messages.length && (
              <Message from="assistant">
                <MessageContent>
                  <strong>Who could use what you sell?</strong>
                  <p>
                    {model
                      ? "Describe your offer or paste your website. Start with a market, a likely buyer and evidence that could rule them out."
                      : "Start with “Find” and describe your target companies, or paste your website to save a company profile."}
                  </p>
                  {profile && model && (
                    <p>Using your saved company description.</p>
                  )}
                  <small>
                    {model
                      ? "Or ask the selected model to draft from an example instead of your profile."
                      : "Or try an editable example. No model or searches."}
                  </small>
                  <div className="line wrap">
                    <button
                      disabled={locked || !!value.trim()}
                      onClick={() =>
                        submit(
                          "Explore PIPEY’s London hiring market",
                          undefined,
                          "pipey",
                        )
                      }
                    >
                      {model && "Draft with model · "}PIPEY · London hiring
                    </button>
                    <button
                      disabled={locked || !!value.trim()}
                      onClick={() =>
                        submit(
                          "Explore UK buy-side advisory",
                          undefined,
                          "advisory",
                        )
                      }
                    >
                      {model && "Draft with model · "}UK buy-side advisory
                    </button>
                  </div>
                </MessageContent>
              </Message>
            )}
          {!unavailable && interview && !messages.length && (
            <Message from="assistant">
              <MessageContent>
                <strong>Find your first customer</strong>
                <p>
                  Describe your offer to draft a signal you can check on public
                  company pages.
                </p>
                {profile && <p>Using your saved company description.</p>}
                {firstQuestion(profile?.description)}
              </MessageContent>
            </Message>
          )}
          {focus && (
            <div
              className="source-planner-selection"
              key={focus}
              title={focusDetail}
            >
              {focusDetail}
            </div>
          )}
          {messages.map(({ role, text }, i) => (
            <Message key={i} from={role}>
              <MessageContent>{text}</MessageContent>
            </Message>
          ))}
          {proposed && !busy && (
            <div className="line wrap">
              <button
                type="button"
                className="primary"
                onClick={() => submit("Use this signal")}
              >
                Use this signal
              </button>
              <button type="button" onClick={() => submit("Another signal")}>
                Another signal
              </button>
            </div>
          )}
          {drafting && (
            <span role="status">
              {local ? "Applying local rules…" : "Preparing a suggestion…"}
            </span>
          )}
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
      {canPrompt && (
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
                  {error
                    ? "Retry website read"
                    : messages.length
                      ? "Read website once"
                      : "Read my website"}
                </button>
              </div>
            </>
          ) : (
            !focus && (
              <div className="line wrap context-tools">
                {fresh && !messages.length && (
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => setInterview(!interview)}
                  >
                    {interview ? "Skip interview" : "Guide me"}
                  </button>
                )}
                {(!interview || !messages.length) && companyTools}
              </div>
            )
          )}
          <div className="prompt">
            <PromptInputTextarea
              aria-label={
                interview
                  ? "Interview answer"
                  : profile
                    ? "What should we research?"
                    : "Your company website or research goal"
              }
              id="goal"
              rows={3}
              maxLength={500}
              disabled={locked}
              value={value}
              placeholder={
                proposed
                  ? local
                    ? "Or name a different buyer…"
                    : "Or describe what to change…"
                  : interview
                    ? "Your answer…"
                    : local
                      ? fresh
                        ? "Draft with local rules…"
                        : hasThesis
                          ? "Set buyer to Head of Engineering"
                          : "Open criteria"
                      : focus
                        ? "Describe a change to this card…"
                        : messages.length
                          ? "Describe a change to a card…"
                          : "What do you sell, and to whom?"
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
                <span className="micro">{plannerLabel(runtime)}</span>
              )}
              <button
                type="submit"
                className="push primary"
                aria-label={sendLabel}
                title={sendLabel}
                disabled={locked || !value.trim() || !!address}
              >
                <ArrowUp size={17} />
              </button>
            </div>
          </div>
          <small>
            {model
              ? "The selected model receives planning history, public workflow details and your company profile."
              : !fresh
                ? hasThesis
                  ? "Try “Why this market?” or “What would disprove this?”"
                  : "Try “Open market” or “Open packet”."
                : interview
                  ? "Guided interview · No searches or model calls."
                  : "No sources are read until you approve."}
          </small>
        </form>
      )}
    </div>
  );
}
