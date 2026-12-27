import { z } from "zod";
import { html, tidy } from "./extract";
import type { Board } from "../registry/employers";
import { sha256 } from "../research/passages";

const field = z.string().trim().min(1);
const published = z.iso
  .datetime({ offset: true })
  .transform((s) => new Date(s).toISOString());
const ashby = z.object({
  jobs: z.array(
    z.object({
      id: field,
      title: field,
      location: field,
      jobUrl: field,
      descriptionPlain: field,
      team: z.string().nullish(),
      department: z.string().nullish(),
      publishedAt: published.nullish(),
      secondaryLocations: z.array(z.object({ location: field })).optional(),
      isListed: z.boolean(),
    }),
  ),
});
const greenhouse = z.object({
  meta: z.object({ total: z.int().nonnegative() }),
  jobs: z.array(
    z.object({
      id: z.int().positive(),
      title: field,
      absolute_url: field,
      location: z.object({ name: field }),
      updated_at: published.nullish(),
      content: field,
      departments: z.array(z.object({ name: field })).optional(),
    }),
  ),
});
const lever = z.array(
  z.object({
    id: field,
    text: field,
    hostedUrl: field,
    createdAt: z.int().positive().optional(),
    categories: z.object({
      location: field,
      team: z.string().optional(),
      allLocations: z.array(field).optional(),
    }),
    descriptionPlain: z.string(),
    lists: z.array(z.object({ text: z.string(), content: z.string() })),
    additionalPlain: z.string().optional(),
  }),
);

export type Posting = {
  id: string;
  title: string;
  url: string;
  location: string;
  team: string | null;
  dated: string | null;
  dateBasis: string | null;
  text: string;
};

function parse(board: Board, value: unknown): Posting[] {
  if (board.provider === "Ashby")
    return ashby
      .parse(value)
      .jobs.filter((j) => j.isListed)
      .map((j) => ({
        id: j.id,
        title: j.title,
        url: j.jobUrl,
        location: [
          j.location,
          ...(j.secondaryLocations ?? []).map((x) => x.location),
        ].join(" · "),
        team: j.team || j.department || null,
        dated: j.publishedAt ?? null,
        dateBasis: j.publishedAt ? "published" : null,
        text: tidy(j.descriptionPlain),
      }));
  if (board.provider === "Greenhouse") {
    const { jobs, meta } = greenhouse.parse(value);
    if (jobs.length !== meta.total) throw Error("Incomplete board");
    return jobs.map((j) => {
      const content = /&lt;\w/i.test(j.content)
        ? html(j.content, j.absolute_url).text
        : j.content;
      return {
        id: String(j.id),
        title: j.title,
        url: j.absolute_url,
        location: j.location.name,
        team: j.departments?.map((d) => d.name).join(", ") || null,
        dated: j.updated_at ?? null,
        dateBasis: j.updated_at ? "updated" : null,
        text: html(content, j.absolute_url).text,
      };
    });
  }
  return lever.parse(value).map((j) => ({
    id: j.id,
    title: j.text,
    url: j.hostedUrl,
    location: [
      ...new Set([j.categories.location, ...(j.categories.allLocations ?? [])]),
    ].join(" · "),
    team: j.categories.team || null,
    dated: j.createdAt ? new Date(j.createdAt).toISOString() : null,
    dateBasis: j.createdAt ? "created" : null,
    text: tidy(
      [
        j.descriptionPlain,
        ...j.lists.flatMap((l) => [l.text, html(l.content, j.hostedUrl).text]),
        j.additionalPlain,
      ].join("\n"),
    ),
  }));
}

export function postings(board: Board, body: Buffer) {
  const value = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(body),
  );
  const rows = parse(board, value);
  const host = {
    Ashby: "jobs.ashbyhq.com",
    Greenhouse: "job-boards.greenhouse.io",
    Lever: "jobs.lever.co",
  }[board.provider];
  const ids = new Set<string>();
  if (rows.length > 1000) throw Error("Board limit");
  for (const row of rows) {
    const path =
      "/" +
      board.slug +
      "/" +
      (board.provider === "Greenhouse" ? "jobs/" : "") +
      row.id;
    const url = new URL(row.url);
    if (
      ids.has(row.id) ||
      !row.text ||
      !/^[\w-]+$/.test(row.id) ||
      url.origin !== "https://" + host ||
      url.username ||
      url.password ||
      url.pathname !== path
    )
      throw Error("Invalid posting");
    ids.add(row.id);
  }
  return rows;
}

export type RoleRecord = Omit<Posting, "text"> & { digest: string };
export type RoleEvent = {
  change: "new" | "changed" | "withdrawn";
  role: RoleRecord;
  before?: RoleRecord;
  eventAt: string | null;
};

export function records(rows: Posting[]): RoleRecord[] {
  return rows.map(({ text, ...row }) => ({
    ...row,
    digest: sha256(JSON.stringify({ ...row, text })),
  }));
}

// Absence is meaningful only between complete snapshots of the same board.
export function diffRoles(previous: RoleRecord[], current: RoleRecord[]) {
  const before = new Map(previous.map((r) => [r.id, r]));
  const events: RoleEvent[] = [];
  for (const role of current) {
    const prior = before.get(role.id);
    before.delete(role.id);
    if (!prior)
      events.push({
        change: "new",
        role,
        eventAt: role.dateBasis === "updated" ? null : role.dated,
      });
    else if (prior.digest !== role.digest)
      events.push({
        change: "changed",
        role,
        before: prior,
        eventAt:
          role.dateBasis === "updated" && role.dated !== prior.dated
            ? role.dated
            : null,
      });
  }
  for (const role of before.values())
    events.push({ change: "withdrawn", role, eventAt: null });
  return events;
}
