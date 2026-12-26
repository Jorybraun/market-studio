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
import { GATEWAY_MODELS, type PlannerRuntime } from "../../../lib/ingest/plan";
import { plannerLabel } from "../../../lib/ingest/ops";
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
  runtime,
  canPrompt,
  fresh,
  startManually,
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
  runtime?: PlannerRuntime;
  canPrompt: boolean;
  fresh: boolean;
  startManually?: () => void;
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
  const local = runtime?.kind === "local-rules-v1";
  const unavailable = runtime?.kind === "unavailable" || !runtime;
  const model =
    runtime?.kind === "vercel-ai-gateway" ||
    runtime?.kind === "managed-agent-v1";
  const address =
    !messages.length && !focus && !review ? pageAddress(value) : undefined;
  const locked = busy || !!pending;
  const sendLabel = local ? "Draft with local rules" : "Send message";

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
  const starters = local
    ? [
        "Find UK freight firms that check customs forms by hand",
        "Find manufacturers hiring staff to review invoices",
      ]
    : profile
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
    <div className="eve">
      <div className="line eve-heading">
        <Sparkles size={16} />
        <strong>{startManually ? "Build with Eve" : "Eve"}</strong>
        {startManually && (
          <small className="planner-status">
            {model ? "Configured · " : ""}
            {plannerLabel(runtime, gateway?.model)}
          </small>
        )}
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
          {unavailable ? (
            <p>
              {busy
                ? "Checking planner…"
                : "Eve is unavailable. You can still edit the template manually."}
            </p>
          ) : (
            !messages.length &&
            !focus &&
            fresh && (
              <>
                <Message from="assistant">
                  <MessageContent>
                    <h2>Who should we investigate?</h2>
                    {local ? (
                      "Describe a buyer and a task. Local rules create a first draft from your words, without AI. Edit the cards manually afterward."
                    ) : profile ? (
                      <>
                        I’ll use your profile for{" "}
                        <b>{profile.site || "this company"}</b> to connect a
                        buyer’s work to what you sell.
                      </>
                    ) : (
                      "Describe a buyer and a task. Eve can ask questions or draft a research plan. Searches need your approval."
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
            )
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
          {drafting && (
            <span role="status">
              {local ? "Applying local rules…" : "Waiting for Eve’s response…"}
            </span>
          )}
          {local && !fresh && (
            <p>Local rules can’t chat. Select a card to edit it manually.</p>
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
                local
                  ? "Describe the companies and the task…"
                  : focus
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
                <span className="micro">{plannerLabel(runtime)}</span>
              )}
              <button
                type="submit"
                className="push primary"
                aria-label={sendLabel}
                title={sendLabel}
                disabled={locked || !value.trim() || !!address}
              >
                {startManually && (local ? "Draft plan" : "Send")}{" "}
                <ArrowUp size={17} />
              </button>
            </div>
          </div>
          <small>
            {model
              ? "The model receives chat, public workflow details and your company profile."
              : "No sources are read until you approve."}
          </small>
        </form>
      )}
      {startManually && (
        <button
          type="button"
          className="quiet template-link"
          disabled={locked}
          onClick={startManually}
        >
          <Workflow size={15} /> Open blank template
        </button>
      )}
    </div>
  );
}
