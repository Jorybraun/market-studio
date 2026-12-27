import type { Posting, RoleEvent } from "../ingest/boards";
import { boardKey, type Board } from "../registry/employers";
import { agentVersion, type ResearchModel } from "./model";
import { readFact, verifyFact, type ResearchInput } from "./readers";
import { sha256 } from "./passages";
import type { Passage } from "./facts";

const duties = [
  {
    label: "Works with customer users",
    action:
      /\b(?:work(?:s|ing)?|embed(?:ded)?|sit(?:ting)?|partner|collaborate|meet|engage|interact|talk|liaise|interview|stay close|join|scope|scoping|lead deployments)\b/i,
    object: /\b(?:customers?|clients?|end[- ]users?|users|people who use)\b/i,
  },
  {
    label: "Personally changes software",
    action:
      /\b(?:writ(?:e|es|ing)|develop(?:ing)?|build(?:ing)?|implement(?:ing)?|modify|change|adapt|code|ship(?:ping)?|maintain|refactor)\b/i,
    object:
      /\b(?:code|software|integrations?|connectors?|apis?|services|applications?|features|python|typescript|data pipelines|interfaces?|AI models)\b/i,
  },
  {
    label: "Owns a live result",
    action:
      /\b(?:own(?:s|ing)?|run(?:ning)?|maintain|operate|support|monitor|responsible for|on[- ]call|lead deployments|end[- ]to[- ]end)\b/i,
    object:
      /\b(?:production|in prod|live (?:systems?|services?|deployments?|environments?)|post[- ]launch|after (?:launch|go-live)|in service)\b/i,
  },
];
const negative =
  /\b(?:never|no|not(?! (?:only|just)\b)|without|won['’]t|don['’]t|doesn['’]t|isn['’]t|cannot|can['’]t|rather than|instead of)\b/i;
const weak =
  /\b(?:(?<!customer |user |client |product )experience|experience (?:in |with )?(?:developing|building|writing|implementing|shipping|working)|prior|previous|required|must have|years? of|ability to|nice to have|a plus|optional|ideally|might|may|could|comfortable|familiarity with|previously|preferably|passion for|skills? in|looking for|other teams?|our customers (?:can|use)|we (?:build|work|write|develop|own|ship))\b/i;
const policy =
  /\b(?:no (?:recruitment |recruiting |staffing )?agencies|unsolicited (?:cvs?|resumes?|résumés?|applications?|submissions?)|(?:agency|agencies).{0,100}(?:submissions|resumes|cvs|fees?|reliance|reduce|not accept|not consider|only|permission|terms)|(?:reduc\w*|not accept|won['’]t accept|do not work with|no fees?|reliance|unsolicited|approved|preferred suppliers?).{0,90}(?:agencies|agency|recruiters?)|unsolicited.{0,150}(?:fees?|payment))\b/i;
const scope =
  /\b(?:UK|United Kingdom|Great Britain|England|Scotland|Wales|Northern Ireland|London|Bristol|Manchester|Edinburgh|Cambridge, UK)\b/i;
const officeConflict =
  /(?:\b(?:offices? in|based in|work from|located in|relocate to|on[- ]site in)\b(?:(?!\b(?:with|alongside|colleagues?|teams?|customers?|clients?)\b).){0,30}\b(?:NYC|SF|New York|San Francisco|United States|USA)\b|\b(?:offices? in|based in|work from|located in|relocate to|on[- ]site in) (?:(?:(?!\b(?:with|alongside|colleagues?|teams?|customers?|clients?)\b).){0,30}\b(?:in|within|across) )?(?:the )?U\.?S\b|\b(?:US|USA|United States)[- ]only\b)/i;
const handoff =
  /\b(?:hand (?:it |off )?over to|hand off to|handoff to|varies by engagement|pre[- ]sales only|not a coding role|no coding|no production|only (?:a )?prototype)\b/i;

function sentences(text: string): Passage[] {
  const spans: Passage[] = [];
  let pos = 0;
  for (const part of text.split(/(?<=[.!?])(?=\s)|(?<=\n)/u)) {
    const start =
      pos + Array.from(part).length - Array.from(part.trimStart()).length;
    const excerpt = part.trim();
    pos += Array.from(part).length;
    if (excerpt && excerpt.length <= 1600)
      spans.push({
        excerpt,
        locator: { start, end: start + Array.from(excerpt).length },
      });
  }
  return spans;
}

function dutyPassages(spans: Passage[]) {
  let qualifications = false;
  return spans.filter(({ excerpt }) => {
    if (
      /^(?:(?:minimum|required|preferred|basic|desired|essential|key) )?(?:nice to have|qualifications|requirements|experience|skills|you might be a fit if you|what you['’]ll bring|about you|what we['’]re looking for|who you are)[: ]*$/i.test(
        excerpt,
      )
    )
      qualifications = true;
    if (
      /^(?:the role|your role|(?:key |your )?responsibilities|duties|what you(?:['’]ll| will) (?:do|be doing|own|work on)|your (?:duties|day to day|impact)|the opportunity)[: ]*$/i.test(
        excerpt,
      )
    )
      qualifications = false;
    return !qualifications;
  });
}

// These local adapters check wording only, never likelihood of a placement.
const readerVersion = agentVersion(
  "reader",
  "posting-phrases-v1",
  "staffing_role",
);
const verifierVersion = agentVersion(
  "verifier",
  "duty-context-v1",
  "staffing_role",
);
const verifier: ResearchModel = {
  version: verifierVersion,
  async complete({ input }) {
    const { claim, document } = JSON.parse(input);
    const passage: Passage = claim.passage;
    const text = passage.excerpt;
    const duty = claim.value.duties[0];
    const task = [
      /\b(?:(?:work(?:ing)?|partner|collaborate|sit(?:ting)?|interact|talk|engage|meet|embed(?:ded)?) (?:closely |directly |alongside )?(?:with |alongside )|meet |interview |stay close to |join )(?:(?:our|the|your|\S+['’]s|most|strategic|enterprise|end|technical|key) ){0,5}(?:customers?|clients?|users|people who use)\b(?![- ](?:facing|environments?|systems?|landscape|data|success|services?|staff|support|experience|operations|teams?|engineering|accounts?|sales|solutions|engagement|projects?|implementation|requirements?)\b)/i,
      /\b(?:writ(?:e|es|ing)|build(?:ing)?|develop(?:ing)?|implement(?:ing)?|modify|change|adapt|refactor|maintain|ship(?:ping)?)\b.{0,60}\b(?:code(?! review)|software|integrations?|connectors?|apis?|services|applications?|features|python|typescript|data pipelines|interfaces?|AI models)\b/i,
      /\b(?:own|responsible|end[- ]to[- ]end|operate|run(?:ning)?|maintain|support|on[- ]call|monitor|lead deployments)\b.{0,160}\b(?:production|in prod|live|launch|go-live|in service)\b|\bproduction\b.{0,60}\bown it\b/i,
    ][duties.findIndex((d) => d.label === duty)];
    const clauses = text.split(
      /(?:[,;]\s*|\s+)(?:but|(?<!\b(?:writ|build|develop|implement|modif|chang|adapt|refactor|maintain|ship)\w* and\s+)then|however|whereas|yet)\s+|;\s*/i,
    );
    const risk = clauses.some(
      (clause) => task?.test(clause) && negative.test(clause),
    );
    const ambiguous =
      weak.test(text) ||
      (duty === duties[1].label &&
        /\b(?:they|customers?|clients?|users|developers|engineers|teams?)\s+(?:(?:can|will|to|who|how|as|themselves|are)\s+)*(?:write|build|develop|implement|modify|change|maintain|ship|adapt|refactor|writing|building)\b/i.test(
          text,
        )) ||
      /\?|directly or through|(?:customers?|clients?)['’]s (?:IT landscape|systems|data)|\b(?:company|lab|organisation|platform|product|startup) (?:that |is )?(?:build|develop|ship|operat|serv)|\b(?:our team|our engineers|a change in|the team|other engineers)\b/i.test(
        text,
      ) ||
      !clauses.some((clause) => task?.test(clause)) ||
      !document.text.includes(text);
    if (risk && !ambiguous)
      return JSON.stringify({
        verdict: "contradicted",
        reason: "negation",
        passage,
        probabilities: { supported: 0, contradicted: 1, unknown: 0 },
      });
    if (ambiguous)
      return JSON.stringify({
        verdict: "unknown",
        reason: "insufficient_context",
        passage: null,
        probabilities: { supported: 0, contradicted: 0, unknown: 1 },
      });
    return JSON.stringify({
      verdict: "supported",
      reason: "entailed",
      passage,
      probabilities: { supported: 1, contradicted: 0, unknown: 0 },
    });
  },
};

async function checkDuty(
  duty: (typeof duties)[number],
  spans: Passage[],
  base: ResearchInput,
) {
  const candidates = spans.filter(
    ({ excerpt }) => duty.action.test(excerpt) && duty.object.test(excerpt),
  );
  let support: Passage | null = null,
    conflict: Passage | null = null;
  for (const focus of candidates) {
    if (negative.test(focus.excerpt) ? conflict : support) continue;
    const input = { ...base, claimId: base.claimId + ":" + duty.label, focus };
    const fact = await readFact(input, {
      version: readerVersion,
      async complete() {
        return JSON.stringify({
          state: "observed",
          applicability: "applicable",
          polarity: "affirmed",
          value: {
            kind: "staffing_role",
            role: base.snapshot.document.title,
            duties: [duty.label],
            date: null,
            team: null,
            skills: null,
          },
          eventTime: null,
          passage: focus,
        });
      },
    });
    const check = await verifyFact(input, fact, verifier);
    if (check.verdict === "supported") support = focus;
    if (check.verdict === "contradicted") conflict = focus;
  }
  return { label: duty.label, support, conflict };
}

type Receipt = {
  id: number;
  url: string;
  hash: string | null;
  observed: string;
  coverage: "complete";
  issue: null;
};
export async function screenBoard(
  board: Board,
  posts: Posting[],
  events: RoleEvent[],
  receipt: Receipt,
) {
  const policies = new Map<
    string,
    { role: string; title: string; url: string; quote: Passage }
  >();
  const roles = [];
  const changes = new Map(events.map((e) => [e.role.id, e.change]));
  for (const [i, post] of posts.entries()) {
    const { id, text, title, url, dated, dateBasis, location } = post;
    const spans = sentences(text);
    for (const quote of spans) {
      if (policy.test(quote.excerpt) && !policies.has(quote.excerpt))
        policies.set(quote.excerpt, { role: id, title, url, quote });
    }
    const input: ResearchInput = {
      claimId: id,
      accountId: boardKey(board),
      accountName: board.employer,
      cutoffAt: receipt.observed,
      definition: { kind: "staffing_role", revision: 1 },
      readerVersion,
      verifierVersion,
      snapshot: {
        document: {
          id: i + 1,
          source: boardKey(board),
          kind: "record",
          url,
          title,
          publisher: board.employer,
          dated,
          dateBasis,
          observed: receipt.observed,
          change:
            changes.get(id) === "new"
              ? "new"
              : changes.has(id)
                ? "changed"
                : "unchanged",
          hash: receipt.hash!,
          origin: "live",
          mentions: [],
          text,
          raw: "",
          receipt,
        },
        run: receipt.id,
        receiptId: sha256(JSON.stringify(receipt)),
        sourceRevision: 1,
        connectorRevision: 1,
        normalizationVersion: 1,
        textHash: sha256(text),
        coverage: "complete",
        permitted: true,
      },
    };
    const candidates = dutyPassages(spans);
    const checks = await Promise.all(
      duties.map((d) => checkDuty(d, candidates, input)),
    );
    const uk = scope.test(location);
    const conflict = spans.find(
      (s) => handoff.test(s.excerpt) || (uk && officeConflict.test(s.excerpt)),
    );
    const reporting = spans.find((s) =>
      /\breport(?:s|ing)? (?:directly )?to\b/i.test(s.excerpt),
    );
    const count = checks.filter((c) => c.support).length;
    const relevant = /forward[- ]deployed|\bfde\b/i.test(title);
    roles.push({
      id,
      checks,
      conflict,
      reporting,
      uk,
      count,
      relevant,
      future: !!dated && dated > receipt.observed,
    });
  }
  const agency = [...policies.values()];
  const evaluated = roles.map((r) => {
    const reasons: string[] = [];
    if (r.future) reasons.push("Posting date is in the future");
    if (r.conflict || r.checks.some((c) => c.conflict))
      reasons.push("Conflicting wording — check scope or attendance");
    if (agency.length)
      reasons.push("Agency terms or internal hiring preference");
    if (!r.uk) reasons.push("UK location not established");
    if (r.count < 3) reasons.push("Not all three duties are supported");
    const decision =
      r.future || r.conflict || r.checks.some((c) => c.conflict)
        ? "hold"
        : (!r.relevant && r.count === 0) ||
            (!r.uk && !r.relevant && r.count < 3)
          ? "reject"
          : reasons.length
            ? "hold"
            : "investigate";
    return { ...r, decision, reasons };
  });
  const rank = (r: (typeof evaluated)[number]) =>
    Number(r.decision === "investigate") * 20 +
    Number(r.uk) * 10 +
    Number(r.relevant) * 4 +
    r.count;
  evaluated.sort((a, b) => rank(b) - rank(a));
  return { agency, roles: evaluated };
}
export type Screening = Awaited<ReturnType<typeof screenBoard>>;
