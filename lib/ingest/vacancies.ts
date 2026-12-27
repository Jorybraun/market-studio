import { Parser } from "htmlparser2";
import { z } from "zod";
import { html } from "./extract";
import { webUrl } from "./plan";

const field = z.string().trim().min(1).max(300);
const location = z.object({
  address: z.object({
    addressLocality: field.optional(),
    addressRegion: field.optional(),
    addressCountry: z.union([field, z.object({ name: field })]).optional(),
  }),
});
const job = z.object({
  "@type": z.literal("JobPosting"),
  title: field,
  hiringOrganization: z.object({ name: field }),
  datePosted: field.optional(),
  validThrough: field.optional(),
  description: z.string().min(1).max(100000),
  jobLocation: z.union([location, z.array(location).max(30)]).optional(),
});

export type Vacancy = {
  employer: string;
  title: string;
  url: string;
  location: string;
  dated: string | null;
  expires?: string;
  description: string;
  kind: "posting" | "index" | "search" | "link";
};

// Read published schema.org data, never executable page state or linked URLs.
export function publishedJobs(body: string, url: string) {
  const rows: Vacancy[] = [];
  let data: string | undefined;
  const parser = new Parser({
    onopentag(tag, attrs) {
      if (tag === "script" && attrs.type === "application/ld+json") data = "";
    },
    ontext(text) {
      if (data !== undefined) data += text;
    },
    onclosetag(tag) {
      if (tag !== "script" || data === undefined) return;
      const block = data;
      data = undefined;
      let parsed;
      try {
        parsed = JSON.parse(block);
      } catch {
        return;
      }
      const items = parsed?.["@graph"] ?? parsed;
      for (const item of Array.isArray(items) ? items : [items]) {
        if (rows.length >= 25) return;
        const result = job.safeParse(item);
        if (!result.success) continue;
        const j = result.data;
        const addresses = [j.jobLocation ?? []].flat();
        rows.push({
          employer: j.hiringOrganization.name,
          title: j.title,
          url,
          location: addresses
            .map(({ address: a }) =>
              [
                a.addressLocality,
                a.addressRegion,
                typeof a.addressCountry === "string"
                  ? a.addressCountry
                  : a.addressCountry?.name,
              ]
                .filter(Boolean)
                .join(", "),
            )
            .join(" · "),
          dated: j.datePosted ?? null,
          expires: j.validThrough,
          description: html(j.description, url).text,
          kind: "posting",
        });
      }
    },
  });
  parser.end(body);
  return rows;
}

// A tenant path identifies a provisional board, not a verified company.
export function boardLead(
  url: string,
  title: string,
  kind: "link" | "search",
): Vacancy | undefined {
  const u = webUrl(url);
  if (!u || u.protocol !== "https:" || u.port) return;
  const path =
    u.hostname === "job-boards.greenhouse.io" ||
    u.hostname === "boards.greenhouse.io"
      ? /^\/([\w-]+)\/jobs\/\d+\/?$/
      : u.hostname === "jobs.ashbyhq.com" || u.hostname === "jobs.lever.co"
        ? /^\/([\w-]+)\/[\w-]+\/?$/
        : null;
  const slug = path?.exec(u.pathname)?.[1];
  if (!slug) return;
  return {
    employer: slug,
    title: title.slice(0, 300),
    url: u.origin + u.pathname,
    location: "",
    dated: null,
    description: "",
    kind,
  };
}

const indexPage = z.object({
  schemaVersion: z.literal("pipey.jobs.PublicPage.v1"),
  checkedAt: z.iso.datetime(),
  total: z.int().nonnegative(),
  boardsUnavailable: z.int().nonnegative(),
  jobs: z
    .array(
      z.object({
        company: field,
        title: field,
        locations: z.array(field).max(100),
        postedAt: z.iso.datetime().nullable(),
        url: z
          .string()
          .max(1000)
          .refine((v) => webUrl(v)?.protocol === "https:"),
      }),
    )
    .max(25),
});

export function publicIndex(body: string) {
  const page = indexPage.parse(JSON.parse(body));
  return {
    checkedAt: page.checkedAt,
    total: page.total,
    unavailable: page.boardsUnavailable,
    roles: page.jobs.map(
      (j): Vacancy => ({
        kind: "index",
        employer: j.company,
        title: j.title,
        location: j.locations.join(" · "),
        url: j.url,
        dated: j.postedAt,
        description: "",
      }),
    ),
  };
}
