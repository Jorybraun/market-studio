import { Parser } from "htmlparser2";
import { keywords, type Mention } from "./plan";
const hidden = new Set(["script", "style", "noscript", "template", "svg"]);
const block =
  /^(?:address|article|aside|blockquote|br|dd|div|dl|dt|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|section|table|td|th|tr|ul)$/;
export function decode(body: Buffer, contentType: string) {
  const label =
    /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ??
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(
      body.subarray(0, 2048).toString("latin1"),
    )?.[1] ??
    "utf-8";
  try {
    return new TextDecoder(label).decode(body);
  } catch {
    return new TextDecoder().decode(body);
  }
}
export const tidy = (v: string) =>
  v
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[ \n]*/g, "\n")
    .trim();
const date = (v?: string) =>
  v && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null;
export function html(source: string, url: string) {
  const text: string[] = [],
    title: string[] = [],
    links: { url: string; label: string }[] = [];
  const meta: Record<string, string> = {};
  let skip = 0,
    inTitle = false,
    base = url,
    link: { url: string; label: string } | undefined;
  const parser = new Parser({
    onopentag(tag, a) {
      if (hidden.has(tag)) skip++;
      if (skip) return;
      if (tag === "title" && !title.length) inTitle = true;
      if (tag === "base" && a.href && URL.canParse(a.href, url))
        base = new URL(a.href, url).href;
      if (tag === "meta" && a.content)
        meta[(a.property ?? a.name ?? "").toLowerCase()] ??= a.content;
      if (block.test(tag)) text.push("\n");
      if (
        tag === "a" &&
        a.href &&
        !/\bnofollow\b/i.test(a.rel ?? "") &&
        URL.canParse(a.href, base)
      ) {
        link = { url: new URL(a.href, base).href, label: "" };
        links.push(link);
      }
    },
    ontext(value) {
      if (skip) return;
      if (inTitle) title.push(value);
      else {
        text.push(value);
        if (link) link.label += value;
      }
    },
    onclosetag(tag) {
      if (hidden.has(tag)) {
        skip = Math.max(0, skip - 1);
        return;
      }
      if (tag === "title") inTitle = false;
      if (tag === "a") link = undefined;
      if (block.test(tag)) text.push("\n");
    },
  });
  parser.write(source);
  parser.end();
  const published = date(meta["article:published_time"]);
  return {
    text: tidy(text.join("")),
    title: tidy(title.join("")).slice(0, 300),
    publisher: (meta["og:site_name"] ?? new URL(url).hostname).slice(0, 120),
    published,
    links: /\b(?:nofollow|none)\b/i.test(meta.robots ?? "") ? [] : links,
  };
}
const around = (text: string, start: number, end: number) =>
  text
    .slice(Math.max(0, start - 90), end + 110)
    .replace(/\s+/g, " ")
    .trim();
// A clue matches only when all of its significant words appear in one passage, which is kept verbatim.
export function mentions(
  text: string,
  clues: string[],
  against: string[] = [],
): Mention[] {
  const passages = text
    .split(/\n+|(?<=[.!?])\s+/)
    .filter((v) => v.trim())
    .map((v) => ({ v: v.trim(), words: new Set(keywords(v)) }));
  const find = (stance: Mention["stance"]) => (clue: string) => {
    const wanted = keywords(clue);
    const found = passages.filter((p) => wanted.every((w) => p.words.has(w)));
    return found.length
      ? [
          {
            clue,
            stance,
            count: found.length,
            excerpt: found[0].v.slice(0, 600),
          },
        ]
      : [];
  };
  return [...clues.flatMap(find("for")), ...against.flatMap(find("against"))];
}
// UK companies must publish their registration number. This finds a printed number; it does not verify it.
export function companyNumbers(text: string) {
  const found = new Map<string, string>();
  for (const m of text.matchAll(
    /(?<![\w£$€.,+-])(?:(?:SC|NI|OC|SO|NC)\d{6}|\d{7,8})(?![\w-]|[.,]\d)/g,
  )) {
    const before = text.slice(Math.max(0, m.index - 90), m.index);
    if (
      /\b(?:vat|charity|tel|telephone|phone|fax|fca|frn|ico|firm reference)\b[^;|\n]{0,30}$/i.test(
        before,
      ) ||
      !/(?:\bcompan(?:y|ies)\b.{0,40}\b(?:no\.?|number|registration)|\bregistered\b.{0,50}\b(?:england|wales|scotland|ireland|uk|united kingdom|no\.?|number)|\b(?:registration|reg\.?) (?:no\.?|number))[^\d]{0,40}$/is.test(
        before,
      )
    )
      continue;
    const value = /^\d/.test(m[0]) ? m[0].padStart(8, "0") : m[0];
    if (!found.has(value))
      found.set(value, around(text, m.index, m.index + m[0].length));
  }
  return Array.from(found, ([number, excerpt]) => ({ number, excerpt }));
}
