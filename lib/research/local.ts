import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import { z } from "zod";
import { agentVersion, instructions, type ResearchModel } from "./model";
import { passageSchema, type Passage } from "./facts";
import { sha256 } from "./passages";
import { readFact, verifyFact, type ResearchInput } from "./readers";

const step = z.strictObject({ actor: z.string(), action: z.string() });
const percent = z.int().min(0).max(100);
const judgment = z
  .strictObject({
    verdict: z.enum(["supported", "contradicted", "unknown"]),
    supported: percent,
    contradicted: percent,
    unknown: percent,
    conflict: z.string().max(1600).optional(),
  })
  .refine((p) => p.supported + p.contradicted + p.unknown === 100);
const formats = {
  reader: {
    prompt:
      'For this fixed citation, return only actor and action. Copy the complete sentence verbatim, split into actor and action including its object. Example: "Our team reviews invoices." -> {"actor":"Our team","action":"reviews invoices"}. Return empty strings on ambiguity or negation.',
    schema: z.toJSONSchema(step),
  },
  verifier: {
    prompt:
      'For this fixed citation, does the quote directly assert the proposed action by this actor? Check surrounding context. Choose contradicted only for explicit negation and copy the exact conflicting sentence from context into conflict. Return verdict and whole percentages summing to 100. Example: {"quote":"Our team reviews invoices.","actor":"Our team","action":"reviews invoices"} -> {"verdict":"supported","supported":95,"contradicted":0,"unknown":5}.',
    schema: z.toJSONSchema(judgment),
  },
};

const negative =
  /n['’]t\b|\b(no|not|never|without|cannot|neither|nor|unable to)\b/i;

function requiresAbstention(text: string) {
  return (
    negative.test(text) ||
    /[?]|\b(if|unless|could|would|may|might|should|will|can)\b/i.test(text) ||
    !/\S\s+\S/.test(text.slice(text.indexOf(" ") + 1)) ||
    !text.includes(" ")
  );
}

export function workflowProposal(quote: Passage, output: unknown) {
  const { actor, action } = step.parse(output);
  const text = quote.excerpt.trim().replace(/[.!]$/, "");
  // Do not let an extractive model remove qualifiers, negatives or conditions.
  if (
    !actor.trim() ||
    !/\S\s+\S/.test(action) ||
    actor + " " + action !== text ||
    requiresAbstention(text)
  )
    return {
      state: "unknown",
      applicability: "unknown",
      reason: "ambiguous",
      value: null,
      passage: null,
      eventTime: null,
    };
  return {
    state: "observed",
    applicability: "applicable",
    polarity: "affirmed",
    eventTime: null,
    passage: quote,
    value: {
      kind: "workflow_step",
      actor,
      action,
      input: null,
      tool: null,
      output: null,
      mode: "unspecified",
    },
  };
}

export function workflowVerdict(
  quote: Passage,
  output: unknown,
  window: { text: string; offset: number },
) {
  const p = judgment.parse(output);
  let passage: Passage | null = p.verdict === "unknown" ? null : quote;
  if (p.verdict === "contradicted") {
    const excerpt = p.conflict?.trim();
    if (!excerpt || !negative.test(excerpt))
      throw Error("Missing conflicting clause");
    const index = window.text.indexOf(excerpt);
    if (index < 0 || index !== window.text.lastIndexOf(excerpt))
      throw Error("Ambiguous conflict");
    const start =
      window.offset + Array.from(window.text.slice(0, index)).length;
    const end = start + Array.from(excerpt).length;
    if (start < quote.locator.end && end > quote.locator.start)
      throw Error("Expected separate counterevidence");
    passage = { excerpt, locator: { start, end } };
  }
  return {
    verdict: p.verdict,
    reason:
      p.verdict === "supported"
        ? "entailed"
        : p.verdict === "contradicted"
          ? "negation"
          : "insufficient_context",
    passage,
    probabilities: {
      supported: p.supported / 100,
      contradicted: p.contradicted / 100,
      unknown: p.unknown / 100,
    },
  };
}

const digests = new Map<string, { stamp: string; digest: string }>();
async function digest(file: string) {
  const meta = await stat(file);
  if (!meta.isFile()) throw Error("Missing local model");
  const stamp = [meta.ino, meta.size, meta.ctimeMs].join(":");
  const cached = digests.get(file);
  if (cached?.stamp === stamp) return cached.digest;
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  const digest = hash.digest("hex");
  digests.set(file, { stamp, digest });
  return digest;
}

const maxPromptBytes = 3400;
function localPrompt(
  role: keyof typeof formats,
  accountName: string,
  publisher: string,
  context: string,
  quote: string,
  claim?: { actor: string; action: string },
) {
  const prompt = instructions[role] + "\n" + formats[role].prompt;
  const data = JSON.stringify({
    accountName,
    publisher,
    context,
    quote,
    ...(claim && { actor: claim.actor, action: claim.action }),
  });
  return {
    prompt,
    data,
    fits: Buffer.byteLength(prompt + data) <= maxPromptBytes,
  };
}

export function fitsWorkflowCheck(
  accountName: string,
  publisher: string,
  context: string,
  quote: string,
) {
  // An accepted actor and action reconstruct the sentence minus one space.
  // Any split at a space gives the same serialized byte count.
  const sentence = quote.trim().replace(/[.!]$/, "");
  return (
    localPrompt("reader", accountName, publisher, context, quote).fits &&
    (requiresAbstention(sentence) ||
      localPrompt("verifier", accountName, publisher, context, quote, {
        actor: "",
        action: sentence.replace(" ", ""),
      }).fits)
  );
}

function adapter(
  role: keyof typeof formats,
  exe: string,
  file: string,
  modelHash: string,
): ResearchModel {
  const format = formats[role];
  const version = agentVersion(
    role,
    "gguf:" + modelHash + ":step-v1:" + sha256(JSON.stringify(format)),
    "workflow_step",
  );
  return {
    version,
    async complete({ input, signal }) {
      const { document, claim, accountName } = JSON.parse(input);
      const focus = passageSchema.parse(document.focus);
      const { prompt, data, fits } = localPrompt(
        role,
        accountName,
        document.publisher,
        document.text,
        focus.excerpt,
        claim?.value,
      );
      // Byte fallback bounds tokens conservatively, reserving room for the template.
      if (!fits || (await digest(file)) !== modelHash)
        throw Error("Model input or version changed");
      const { stdout } = await promisify(execFile)(
        exe,
        [
          "-m",
          file,
          "-cnv",
          "-st",
          "--no-display-prompt",
          "--no-escape",
          "--no-warmup",
          "-c",
          "4096",
          "-t",
          "4",
          "-n",
          "256",
          "--temp",
          "0",
          "-sys",
          prompt,
          "-p",
          data,
          "-j",
          JSON.stringify(format.schema),
        ],
        {
          signal,
          timeout: version.limits.timeoutMs,
          killSignal: "SIGKILL",
          maxBuffer: 131072,
          env: { LANG: "C.UTF-8", NODE_ENV: process.env.NODE_ENV },
        },
      );
      const raw = stdout.trim().replace(/\s*\[end of text\]$/, "");
      if (Buffer.byteLength(raw) > version.limits.maxOutputBytes)
        throw Error("Output limit");
      const output = JSON.parse(raw);
      return JSON.stringify(
        role === "reader"
          ? workflowProposal(focus, output)
          : workflowVerdict(focus, output, document),
      );
    },
  };
}

export function checksConfigured() {
  return !!(
    process.env.STUDIO_LLAMA_COMPLETION &&
    process.env.STUDIO_READER_GGUF &&
    process.env.STUDIO_VERIFIER_GGUF
  );
}

let busy = false;
export async function checkWorkflowStep(
  selection: Pick<
    ResearchInput,
    "claimId" | "accountId" | "accountName" | "cutoffAt" | "snapshot"
  > & { focus: Passage },
) {
  const {
    STUDIO_LLAMA_COMPLETION: exe,
    STUDIO_READER_GGUF: first,
    STUDIO_VERIFIER_GGUF: second,
  } = process.env;
  if (!exe || !first || !second || busy)
    throw Error("Local checks unavailable");
  busy = true;
  try {
    const [a, b] = await Promise.all([digest(first), digest(second)]);
    if (a === b) throw Error("Two distinct models required");
    const reader = adapter("reader", exe, first, a);
    const verifier = adapter("verifier", exe, second, b);
    const input: ResearchInput = {
      ...selection,
      definition: { kind: "workflow_step", revision: 1 },
      readerVersion: reader.version,
      verifierVersion: verifier.version,
    };
    const fact = await readFact(input, reader);
    if (
      !fact.evidence &&
      (fact.proposal.state !== "unknown" ||
        fact.proposal.reason !== "ambiguous")
    )
      throw Error("Could not read the saved passage");
    const check = fact.evidence
      ? await verifyFact(input, fact, verifier)
      : null;
    if (check && !check.proposalHash)
      throw Error("Could not verify the saved passage");
    return { fact, check };
  } finally {
    busy = false;
  }
}
