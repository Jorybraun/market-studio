import { createHash } from "node:crypto";
import { decode, html, mentions } from "./extract";
import {
  keywords,
  stem,
  type DocumentRow,
  type Plan,
  type SourceStatus,
} from "./plan";
import type { Ingest } from "./store";
import { boardLead, publishedJobs, type Vacancy } from "./vacancies";

type Decision = "investigate" | "hold" | "exclude";
export type EmployerResult = Omit<
  Vacancy,
  "description" | "expires" | "addresses"
> & {
  mode: "saved";
  run: number;
  version: number;
  revision: number;
  agentId: string;
  document: number;
  sourceUrl: string;
  hash: string;
  observed: string;
  origin: DocumentRow["origin"];
  coverage: SourceStatus;
  decision: Decision;
  reason: string;
  excerpt: string;
};

export type ReplayResult = Omit<EmployerResult, "mode"> & {
  mode: "replay";
  evaluatedVersion: number;
};

const quoted = (s: string) =>
  Array.from(s.matchAll(/["“]([^"”]+)["”]/g), (m) => m[1].trim()).filter(
    Boolean,
  );
const unquoted = (s: string) => s.replace(/["“][^"”]+["”]/g, " ");
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[-\s]+/g, " ")
    .replace(/\bfdes?\b/g, "forward deployed engineer")
    .replace(/\b(engineer|architect|developer)s\b/g, "$1");
const tokens = (s: string) =>
  normalize(s)
    .match(/[\p{L}\p{N}]+/gu)
    ?.join(" ") ?? "";
const contains = (text: string, phrase: string) =>
  !!tokens(phrase) &&
  (" " + tokens(text) + " ").includes(" " + tokens(phrase) + " ");
const role =
  /\b(?:(?:senior|junior|lead|principal|staff|graduate) )?(?:forward deployed|solutions?|deployment|implementation|applied ai|software|security|devops|data|sales) (?:engineer|architect|developer)\b/g;
const city =
  /\b(?:london|cambridge|oxford|edinburgh|manchester|bristol|birmingham|leeds|glasgow|cardiff|belfast)\b/g;
const uk =
  /\b(?:uk|gb|united kingdom|england|scotland|wales|northern ireland)\b/i;
const agency =
  /\b(?:no (?:recruitment )?agencies|unsolicited (?:cvs?|resumes?|applications?)|recruitment agencies|agency fees?)\b/i;
const generic = new Set(
  keywords(
    "uk gb united kingdom company companies employer employers team teams look hire hiring hires role roles must need needs seeking requiring required work working",
  ),
);
const negative =
  /(?:\b(?:not(?! limited to\b)|no|never|without|cannot)|n['’]t)\b/i;

// Only a leading employer qualifier sets location. Within the duty itself,
// "Oxford-based customer systems" must be supported by the description.
function icpScope(icp: string) {
  const subject = "(?:employers?|compan(?:y|ies)|teams?)";
  const normalized = normalize(icp).trim();
  const prefix = normalized.match(
    new RegExp(
      `^(?:${city.source} (?:based )?${subject}|${subject} (?:based )?in ${city.source})\\b`,
    ),
  )?.[0];
  return {
    cities: prefix?.match(city) ?? [],
    duties: unquoted(normalized.slice(prefix?.length ?? 0)),
  };
}

function icpGap(icp: string, unquotedDuties: string, description: string) {
  // Match each required phrase in a single affirmative passage. Preserve
  // repeated words and let separately stated duties match different passages.
  const duties = unquotedDuties
    .split(/\band\b|[,;.!?]/i)
    .map((clause) => {
      const words = tokens(clause).split(" ");
      const meaningful = (word: string) =>
        !generic.has(stem(word)) &&
        !/^(?:a|an|the|in|for|with|to|who|that)$/.test(word);
      const start = words.findIndex(meaningful);
      return start < 0
        ? ""
        : words.slice(start, words.findLastIndex(meaningful) + 1).join(" ");
    })
    .filter(Boolean);
  const phrases = [...quoted(icp), ...duties];
  if (!phrases.length) return "No specific posting terms in the saved ICP";
  const passages = description
    .split(/\n+|(?<=[.!?])\s+/)
    .filter((p) => !negative.test(p));
  const missing = phrases.find(
    (phrase) => !passages.some((p) => contains(p, phrase)),
  );
  return missing
    ? "No affirmative match for the saved ICP wording “" +
        missing +
        "”. Review equivalent duties manually."
    : null;
}

// Require an explicit country or constituent nation, not just a city name.
function ukAddress(address: string) {
  const location = normalize(address)
    .trim()
    .replace(/\(([^()]*)\)$/, ", $1")
    .trim();
  if (
    negative.test(location) ||
    /\b(?:outside|except|excluding|excludes?|excluded|excl|non|beyond|other than)\b/.test(
      location,
    ) ||
    /\b(?:usa?|united states|canada|ontario|australia)(?=\s*(?:$|[,)]|uk\b|gb\b|united kingdom\b))/.test(
      location,
    )
  )
    return false;
  // Country codes can follow a free-form locality. Require a separate
  // component for regional names such as England (not New England).
  return (
    /\b(?:uk|gb|gbr|united kingdom)$/.test(location) ||
    /(?:^|,\s*)(?:england|scotland|wales|northern ireland)$/.test(location)
  );
}

// Only a bare, recognized locality may take its country from the next
// dash component ("London – (UK)"). Hold ambiguous combinations for review.
function ukEntry(entry: string) {
  const parts = entry.split(/[–—]|\s+-\s+/).map((part) => part.trim());
  for (let i = 0; i < parts.length; i++) {
    if (ukAddress(parts[i])) continue;
    const locality = normalize(parts[i]).replace(/^greater /, "");
    const label = parts[i + 1]?.replace(/^\(([^()]+)\)$/, "$1");
    if (
      locality.match(city)?.[0] !== locality ||
      !label ||
      !/^(?:uk|gb|gbr|united kingdom|england|scotland|wales|northern ireland)$/i.test(
        label,
      )
    )
      return false;
    i++;
  }
  return true;
}

function ukLocations(location: string) {
  const entries = location
    .replace(/\(([^()]+)\)/g, (label, content: string) =>
      content
        .split(/[/,;|]|\bor\b/i)
        .every((part) => /^(?:hybrid|remote|on[ -]?site)$/i.test(part.trim()))
        ? " "
        : label,
    )
    .split(/[·;/|\r\n]+|\bor\b/i)
    .map((entry) => entry.trim())
    .filter(Boolean);
  return entries.length > 0 && entries.every(ukEntry);
}

// A literal screen of one vacancy. Never assemble a positive from multiple
// jobs, search snippets or the sample watchlist.
export function assessVacancy(
  brief: Plan["brief"],
  v: Vacancy,
  observed: string,
  coverage: SourceStatus,
  now: number,
) {
  let locationNote = "";
  const hold = (reason: string, excerpt = v.title) => ({
    decision: "hold" as const,
    reason: locationNote + reason,
    excerpt,
  });
  const exclude = (reason: string) => ({
    decision: "exclude" as const,
    reason,
    excerpt: v.title,
  });
  const t = brief.thesis;
  if (!t) return hold("No saved market and ICP");
  const titles = quoted(t.segment);
  if (!titles.length) titles.push(...(normalize(t.segment).match(role) ?? []));
  if (v.kind !== "posting")
    return hold(
      (titles.some((x) => contains(v.title, x))
        ? "Possible segment match. "
        : "Title unconfirmed. ") +
        "Approve the individual posting to check the employer, location and ICP.",
    );
  const excluded = [
    ...quoted(t.exclusions),
    ...(normalize(unquoted(t.exclusions)).match(role) ?? []),
  ];
  const disallowed = excluded.find((x) => contains(v.title, x));
  if (disallowed) return exclude("Excluded title: " + disallowed);
  if (titles.length && !titles.some((x) => contains(v.title, x)))
    return exclude("Title outside segment: " + titles.join(" or "));
  if (!titles.length)
    return hold(
      "No testable role. Quote a required job title in the saved segment.",
    );
  const market = normalize(t.segment + " " + unquoted(t.icp));
  // Keep alternatives together, including places outside the common UK
  // city list. A job title can supply the city only with UK-wide metadata.
  const scope = t.segment.replace(
    /["“]([^"”]+)["”]/g,
    (_, title: string) => normalize(title).match(city)?.join(" or ") ?? " ",
  );
  const placeName = (part: string) =>
    tokens(part)
      .split(" ")
      .filter(
        (word) =>
          word &&
          !generic.has(stem(word)) &&
          !/^(?:software|in|for|a|an|the|and|based|with|at|either)$/.test(word),
      )
      .join(" ");
  const places = normalize(scope)
    .replace(role, " ")
    .split(/\bor\b|\//)
    .flatMap((part) => {
      // Only bare city names form a comma list. Keep districts and regions scoped.
      const names = part.split(",").map(placeName).filter(Boolean);
      if (names.every((name) => name.match(city)?.[0] === name)) return names;
      return [
        names
          .filter(
            (name, i) =>
              !names.slice(0, i).some((parent) => contains(parent, name)),
          )
          .join(" "),
      ];
    })
    .filter(Boolean);
  const { cities: icpCities, duties } = icpScope(t.icp);
  for (const cities of [places, icpCities]) {
    if (!cities.length || cities.some((c) => contains(v.location, c))) continue;
    const inTitle = cities.find((c) => contains(v.title, c));
    if (!inTitle)
      return hold("Location not established: " + cities.join(" or "));
    if (!/^(?:uk|gb|united kingdom)$/i.test(v.location))
      return hold(
        "Title names " +
          inTitle +
          "; verify against location metadata: " +
          (v.location || "missing"),
      );
    locationNote =
      "Title names " +
      inTitle[0].toUpperCase() +
      inTitle.slice(1) +
      "; location metadata gives only " +
      v.location +
      ". ";
  }
  const requiresUK = brief.geography === "GB" || uk.test(market);
  // A middle dot in published text is not necessarily an address boundary.
  const addresses = v.addresses ?? [v.location];
  if (requiresUK && (!addresses.length || !addresses.every(ukLocations)))
    return hold("UK eligibility not established for every listed location");
  if (coverage !== "complete") return hold("Source coverage: " + coverage);
  if (
    !Number.isFinite(Date.parse(observed)) ||
    now - Date.parse(observed) > 7 * 86400000 ||
    Date.parse(observed) > now
  )
    return hold("Recheck the posting: observation outside the last seven days");
  if (
    !v.dated ||
    !Number.isFinite(Date.parse(v.dated)) ||
    Date.parse(v.dated) > Date.parse(observed) ||
    (v.expires && !(Date.parse(v.expires) > now))
  )
    return hold("Check the posting date or expiry");
  if (agency.test(v.description))
    return hold("Agency wording: verify supplier restrictions");
  const findings = mentions(v.description, brief.clues, brief.against);
  const contrary = findings.find((f) => f.stance === "against");
  if (contrary)
    return hold("Contrary clue: " + contrary.clue, contrary.excerpt);
  if (negative.test(t.icp))
    return hold("Check negative ICP requirements manually");
  const missing = icpGap(t.icp, duties, v.description);
  if (missing) {
    const wanted = new Set(keywords(t.icp).filter((w) => !generic.has(w)));
    const nearby = v.description
      .split(/\n+|(?<=[.!?])\s+/)
      .find((p) => !negative.test(p) && keywords(p).some((w) => wanted.has(w)));
    return hold(missing, nearby?.slice(0, 600));
  }
  const gap = brief.clues.find((c) => !findings.some((f) => f.clue === c));
  if (gap)
    return hold(
      "No matching passage for clue: " + gap + ". Check equivalent duties.",
    );
  if (findings.some((f) => negative.test(f.excerpt)))
    return hold("Check negation in the supporting passage");
  return {
    decision: "investigate" as const,
    reason:
      locationNote +
      "Title, ICP wording and supporting clues match. Verify: " +
      t.hold,
    excerpt:
      v.description
        .split(/\n+|(?<=[.!?])\s+/)
        .find(
          (p) =>
            !negative.test(p) &&
            quoted(t.icp).some((phrase) => contains(p, phrase)),
        )
        ?.slice(0, 600) ?? findings[0].excerpt,
  };
}

type Saved = Pick<
  DocumentRow,
  "id" | "source" | "kind" | "url" | "title" | "observed" | "origin" | "hash"
> & { body: Uint8Array; receipt: string };

function vacancies(doc: Saved, website: boolean): Vacancy[] {
  const lead = boardLead(doc.url, doc.title, website ? "link" : "search");
  if (!website) return lead ? [lead] : [];
  const raw = Buffer.from(doc.body);
  const type = JSON.parse(doc.receipt).contentType;
  if (
    doc.kind !== "page" ||
    !/^text\/html|^application\/xhtml\+xml/i.test(type)
  )
    return [];
  const body = decode(raw, type);
  const jobs = publishedJobs(body, doc.url);
  if (jobs.length) return jobs;
  if (lead) return [lead];
  const links: Vacancy[] = [];
  for (const { url, label } of html(body, doc.url).links) {
    const item = boardLead(url, label, "link");
    if (item && !links.some((l) => l.url === item.url)) links.push(item);
    if (links.length === 25) break;
  }
  return links;
}

export function employerResults(
  store: Ingest,
  run: number,
  compareVersion?: number,
  now = Date.now(),
  { preserveDuplicates = false } = {},
) {
  const { version } = store.run(run);
  const plan = store.version(version);
  const employers: EmployerResult[] = [];
  if (!plan.brief.thesis) return { employers };
  const other = compareVersion ? store.version(compareVersion) : undefined;
  if (other && (!other.brief.thesis || other.name !== plan.name))
    throw Error("Compare saved markets from the same workflow");
  const comparison = other
    ? {
        mode: "replay" as const,
        version: compareVersion,
        revision: other.revision,
        employers: [] as ReplayResult[],
      }
    : undefined;
  const statuses = new Map(
    store.branches(run).map((b) => [b.source, b.state.status]),
  );

  for (const source of plan.sources) {
    if (source.kind !== "website" && source.kind !== "search") continue;
    const coverage = statuses.get(source.id);
    if (!coverage || coverage === "not allowed" || coverage === "disconnected")
      continue;
    const rows = store.s.db
      .prepare(
        "select d.id,d.source,d.kind,d.url,d.title,d.observed,d.origin,d.raw hash,d.receipt,b.body from ingest_documents d left join ingest_blobs b on b.hash=d.raw where d.run=? and d.source=? order by d.id",
      )
      .iterate(run, source.id);
    const seen = new Set<string>();
    for (const row of rows) {
      const doc = row as Saved;
      if (
        !doc.body ||
        createHash("sha256").update(doc.body).digest("hex") !== doc.hash
      )
        throw Error("Altered job evidence");
      for (const vacancy of vacancies(doc, source.kind === "website")) {
        const key = JSON.stringify([
          vacancy.kind,
          vacancy.url,
          vacancy.title,
          vacancy.employer,
        ]);
        if (!preserveDuplicates && seen.has(key)) continue;
        seen.add(key);
        const { employer, title, url, kind, dated, location } = vacancy;
        const assess = (brief: Plan["brief"]) => {
          if (doc.origin !== "live")
            return {
              decision: "hold" as const,
              reason: "Fixture only — not public evidence",
              excerpt: vacancy.description.trim().slice(0, 600) || title,
            };
          return assessVacancy(brief, vacancy, doc.observed, coverage, now);
        };
        const receipt = {
          mode: "saved" as const,
          run,
          version,
          revision: plan.revision,
          agentId: source.id,
          document: doc.id,
          sourceUrl: doc.url,
          hash: doc.hash,
          observed: doc.observed,
          origin: doc.origin,
          coverage,
          employer,
          title,
          url,
          kind,
          dated,
          location,
        };
        employers.push({ ...receipt, ...assess(plan.brief) });
        if (other && comparison && compareVersion)
          comparison.employers.push({
            ...receipt,
            mode: "replay",
            evaluatedVersion: compareVersion,
            ...assess(other.brief),
          });
      }
    }
  }
  return { employers, comparison };
}
