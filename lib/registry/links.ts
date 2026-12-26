import { domainToASCII } from "node:url";
import { z } from "zod";
import { label, localId, utc, type AccountObservation } from "./identity";
import type { Entry } from "./history";
import { operatorRequest } from "./review";

const evidence = {
  ...operatorRequest,
  document: localId,
  accountId: label,
  start: z.int().nonnegative(),
  excerpt: z.string().min(1).max(2000),
  validFrom: utc.nullable(),
  validTo: utc.nullable(),
  supersedes: label.optional(),
};
export const linkSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...evidence,
    kind: z.enum(["alias", "domain", "brand"]),
    value: z.string().refine((v) => !!v.trim()),
  }),
  z.strictObject({
    ...evidence,
    kind: z.enum(["subsidiary_of", "member_of_group"]),
    targetId: label,
    validFrom: utc,
  }),
]);
export type Link = z.infer<typeof linkSchema>;
export type AccountLink = Entry<Link> & { decisionId?: string };

export function aliasKey(link: Extract<Link, { value: string }>) {
  const value = link.value.normalize("NFC").trim();
  if (link.kind !== "domain") return value;
  const domain = domainToASCII(value);
  if (!domain || /[\s\/:@?#\\]/.test(value) || !domain.includes("."))
    throw Error("Invalid domain");
  return domain;
}

export function currentLinks(
  links: AccountLink[],
  observations: Map<string, AccountObservation>,
) {
  const superseded = new Set(links.map((link) => link.value.supersedes));
  return links.filter((link) => {
    const row = observations.get(link.value.observationId);
    return (
      !superseded.has(link.id) &&
      row?.accountId === link.value.accountId &&
      row.decisionId === link.decisionId
    );
  });
}

// Search only paths whose effective intervals share at least one instant.
function checkCycle(
  link: Extract<Link, { targetId: string }>,
  prior: AccountLink[],
) {
  const pending = [
    { id: link.targetId, from: link.validFrom, to: link.validTo },
  ];
  const visited = new Set<string>();
  while (pending.length) {
    const path = pending.pop()!;
    if (path.id === link.accountId) throw Error("Overlapping ownership cycle");
    const key = JSON.stringify(path);
    if (visited.has(key)) continue;
    visited.add(key);
    for (const { value } of prior) {
      if (value.kind !== "subsidiary_of" || value.accountId !== path.id)
        continue;
      const from = value.validFrom > path.from ? value.validFrom : path.from;
      const to =
        !path.to || (value.validTo && value.validTo < path.to)
          ? value.validTo
          : path.to;
      if (!to || from < to) pending.push({ id: value.targetId, from, to });
    }
  }
}

export function verifyLink(
  link: Link,
  text: string,
  observations: Map<string, AccountObservation>,
  prior: AccountLink[],
) {
  const row = observations.get(link.observationId);
  if (
    !row ||
    row.accountId !== link.accountId ||
    row.company.document !== link.document
  )
    throw Error("Review subject and evidence first");
  const passage = Array.from(text)
    .slice(link.start, link.start + Array.from(link.excerpt).length)
    .join("");
  if (passage !== link.excerpt) throw Error("Evidence passage mismatch");
  if (link.validFrom && link.validTo && link.validFrom >= link.validTo)
    throw Error("Invalid validity interval");
  if (link.supersedes) {
    const previous = prior.find((entry) => entry.id === link.supersedes)?.value;
    if (
      !previous ||
      previous.kind !== link.kind ||
      previous.accountId !== link.accountId ||
      ("targetId" in previous &&
        "targetId" in link &&
        previous.targetId !== link.targetId)
    )
      throw Error("Stale or mismatched supersession");
  }
  if ("value" in link) {
    if (!passage.includes(link.value))
      throw Error("Alias missing from passage");
    aliasKey(link);
  } else {
    const target = [...observations.values()].find(
      (o) => o.disposition === "exact" && o.accountId === link.targetId,
    );
    if (link.accountId === link.targetId || !target)
      throw Error("Review relation endpoints first");
    if (
      !passage.includes(target.company.number) &&
      !passage.includes(target.company.name)
    )
      throw Error("Target missing from passage");
    if (link.kind === "subsidiary_of")
      checkCycle(
        link,
        prior.filter((p) => p.id !== link.supersedes),
      );
  }
  return row.decisionId;
}
