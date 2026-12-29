import type { Json } from "../workflow/contract";
import { evidence, type Evidence } from "../workflow/data";
import { documents, type SourceDocument } from "./values";

const key = ({ source, url, observedAt, quote }: Evidence) =>
  JSON.stringify([source, url, observedAt, quote]);

/** The evidence a step was given, so its output can cite nothing else. */
export class Grounding {
  private readonly cited = new Set<string>();
  private readonly sources: SourceDocument[] = [];

  constructor(given: Json) {
    this.add(given);
  }

  // An input can hold evidence and tool results at any depth.
  add(value: Json) {
    const result = documents.safeParse(value);
    const item = evidence.safeParse(value);
    if (result.success) this.sources.push(...result.data.documents);
    else if (item.success) this.cited.add(key(item.data));
    else if (value && typeof value === "object")
      for (const child of Object.values(value)) this.add(child);
  }

  // Either copied from an input, or an exact part of a document.
  supports(item: Evidence) {
    return (
      this.cited.has(key(item)) ||
      this.sources.some(
        (d) =>
          d.source === item.source &&
          d.url === item.url &&
          d.observedAt === item.observedAt &&
          d.text.includes(item.quote),
      )
    );
  }
}

export function citations(value: Json): Evidence[] {
  const parsed = evidence.safeParse(value);
  if (parsed.success) return [parsed.data];
  return value && typeof value === "object"
    ? Object.values(value).flatMap(citations)
    : [];
}

// A value the agent worked out must still point at what it worked from.
export function uncited(value: Json): string | undefined {
  const rows = Array.isArray(value)
    ? value.map((row) => (row as { value: Json }).value)
    : [value];
  for (const row of rows)
    for (const [name, field] of Object.entries(
      row as Record<string, { value: Json; evidence: Json[] }>,
    ))
      if (field.value !== null && !field.evidence.length) return name;
}
