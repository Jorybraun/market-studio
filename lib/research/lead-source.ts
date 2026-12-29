// A second model reading the same post is not independent corroboration.
// This is a conservative floor for recognizable platforms. Other publishers
// still need review, including articles that repeat a post or a bot answer.
const platforms = new Set([
  "x.com",
  "twitter.com",
  "t.co",
  "linkedin.com",
  "lnkd.in",
  "facebook.com",
  "instagram.com",
  "threads.net",
  "threads.com",
  "bsky.app",
  "tiktok.com",
  "reddit.com",
  "redd.it",
  "grok.com",
  "chatgpt.com",
  "chat.openai.com",
  "claude.ai",
  "gemini.google.com",
  "perplexity.ai",
]);

export function leadOnlyURL(value: unknown) {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const labels = new URL(value).hostname.replace(/\.+$/, "").split(".");
  while (labels.length >= 2) {
    if (platforms.has(labels.join("."))) return true;
    labels.shift();
  }
  return false;
}

export const leadGap =
  "Discovery lead only. Check an independent source for the same company, site and date.";

// Older packets have only the verifier passage. Where present, inspect the
// reader and verifier origins too, so a changed display URL cannot mask one.
function fromPlatform(input: unknown) {
  if (!input || typeof input !== "object") return false;
  const row = input as {
    context?: { source?: { url?: unknown } };
    evidence?: { url?: unknown };
    passage?: { url?: unknown };
  };
  return (
    leadOnlyURL(row.context?.source?.url) ||
    leadOnlyURL(row.evidence?.url) ||
    leadOnlyURL(row.passage?.url)
  );
}

export function leadOnlyClaim(claim: unknown) {
  if (!claim || typeof claim !== "object") return false;
  return (
    ("fact" in claim && fromPlatform(claim.fact)) ||
    ("check" in claim && fromPlatform(claim.check))
  );
}
