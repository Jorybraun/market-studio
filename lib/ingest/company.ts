import { isIP } from "node:net";
import { collect, open } from "./collect";
import { Budget, fixtureOrigin } from "./net";
import { plan, requestLimit, webUrl } from "./plan";

// Read exactly one public page, following the site's robots rules.
export async function readPage(address: string, signal: AbortSignal) {
  const url = webUrl(address);
  if (
    !url ||
    /[?#]/.test(address) ||
    (url.origin !== fixtureOrigin() &&
      (url.protocol !== "https:" ||
        url.port ||
        isIP(url.hostname) ||
        !url.hostname.includes(".") ||
        /(?:^|\.)(?:local|localhost|internal)\.?$/i.test(url.hostname)))
  )
    throw Error(
      "Use a public HTTPS page without credentials, ports, query strings or fragments.",
    );

  const config = plan.parse({
    schemaVersion: 1,
    kind: "ingestion",
    revision: 1,
    name: "Company profile",
    brief: {
      question: "What services does this company offer?",
      geography: "any",
      clues: ["services"],
      against: [],
    },
    sources: [
      {
        id: "company",
        kind: "website",
        seeds: [url.href],
        path: "/",
        pages: 1,
        depth: 0,
      },
    ],
    limits: { attempts: 1, paidCalls: 0 },
  });
  const source = config.sources[0];
  let remaining = Math.min(2, requestLimit(config, source));
  const { documents, state } = await collect(source, open(source), {
    exactPageOnly: true,
    plan: config,
    signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
    reserve: () => {
      if (remaining-- <= 0) throw new Budget();
    },
    checkpoint: () => {},
  });
  const page = documents[0];
  if (!page)
    throw Error(
      (state.issue || "Page unavailable") +
        ". Try the final page address or describe your company instead.",
    );
  return { url: url.href, text: page.text };
}

// Seller context is an editable draft, never a discovered company or evidence.
export async function readCompanyPage(address: string, signal: AbortSignal) {
  const page = await readPage(address, signal);
  const lines = page.text
    .split(/\n+|(?<=[.!?])\s+/)
    .filter(
      (line) =>
        line.length >= 24 &&
        !/@|https?:\/\/|\b(?:cookie|cookies|privacy|copyright|terms of use|all rights reserved)\b|(?:\d[ ().+-]*){8}/i.test(
          line,
        ),
    );
  const description = [...new Set(lines)].slice(0, 4).join(" ").slice(0, 500);
  if (!description)
    throw Error(
      "No description found. Try a services page or describe your company instead.",
    );
  return { site: page.url, description };
}
