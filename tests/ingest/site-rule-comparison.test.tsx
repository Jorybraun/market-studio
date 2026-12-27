import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import { SiteRuleComparison } from "../../app/components/research/SiteRuleComparison";
import { mentions } from "../../lib/ingest/extract";
import type { DocumentRow, Firm } from "../../lib/ingest/plan";

const clues = ["customer work", "work with customers", "production code"];

function page(id: number, host: string, text: string): DocumentRow {
  return {
    id,
    source: "search1",
    url: `https://${host}/jobs`,
    kind: "page",
    title: "Openings",
    publisher: host,
    origin: "fixture",
    observed: "2026-01-02",
    change: "new",
    dated: null,
    dateBasis: null,
    hash: String(id),
    mentions: mentions(text, clues, ["demo only"]),
  };
}

function snapshot() {
  const pages = new Map([
    [
      "oak.example",
      [
        page(1, "www.oak.example", "Customer work."),
        page(2, "www.oak.example", "Work with customers. Demo only."),
      ],
    ],
    [
      "uk.oak.example",
      [page(3, "uk.oak.example", "Production code and customer work.")],
    ],
    ["elm.example", [page(4, "elm.example", "Our office is in Leeds.")]],
    ["ash.example", [page(5, "ash.example", "Demo only.")]],
  ]);
  const firms: Firm[] = Array.from(pages, ([site, docs]) => {
    const findings = docs.flatMap(({ id, title, url, mentions }) =>
      mentions.map((mention) => ({ ...mention, document: id, title, url })),
    );
    return {
      site,
      documents: docs.length,
      support: findings.filter((f) => f.stance === "for"),
      against: findings.filter((f) => f.stance === "against"),
      numbers: [],
    };
  });
  return { firms, pages };
}

function render(data = snapshot(), epoch = 2) {
  return renderToStaticMarkup(
    <SiteRuleComparison
      {...data}
      epoch={epoch}
      runId={12}
      clues={clues}
      reviewed={new Set(["oak.example"])}
      onInspect={() => {
        throw Error("Opening a document requires an explicit click");
      }}
      renderCitation={(doc) => (
        <small>
          {doc.url} · {doc.observed}
        </small>
      )}
    />,
  );
}

function remember(baseline: number, variant: number, filter: string) {
  const getItem = (key: string) =>
    key === "studio:site-rules:v1:12:2"
      ? JSON.stringify({ baseline, variant, filter })
      : null;
  vi.stubGlobal("localStorage", { getItem });
}
afterEach(() => vi.unstubAllGlobals());

test("stricter rule explains the change and preserves both exact page records and the packet link", () => {
  const inputs = snapshot();
  const before = structuredClone(inputs);
  remember(1, 2, "Left");
  const html = render(inputs);
  expect(html).toContain("2 → 1 sites");
  expect(html).toContain("Showing 1 of 4");
  expect(html).toContain("Left</b> · 1 of 2");
  expect(html).toContain("Baseline: in (minimum 1) · Variant: out (needed 2)");
  expect(html).toContain("Counted: work with customers");
  expect(html).toContain("Not observed: production code");
  expect(html).toContain("Possible support");
  expect(html.match(/“Customer work\.”/g)).toHaveLength(1);
  expect(html).toContain("Contrary evidence");
  expect(html).toContain("“Demo only.”");
  expect(html).toContain("View saved page #1 · fixture");
  expect(html).toContain("View saved page #2 · fixture");
  expect(html).toContain("https://www.oak.example/jobs · 2026-01-02");
  expect(html).toContain("Review saved");
  expect(html).toContain("/research/saved?run=12&amp;site=oak.example");
  expect(html).not.toContain("uk.oak.example");
  expect(inputs).toEqual(before);
});

test("looser rule, unchanged sites, contrary-only and unknown pages stay inspectable", () => {
  remember(2, 1, "Joined");
  const joined = render();
  expect(joined).toContain("1 → 2 sites");
  expect(joined).toContain("Joined</b> · 1 of 2");
  expect(joined).toContain(
    "Baseline: out (needed 2) · Variant: in (minimum 1)",
  );
  remember(2, 1, "Retained");
  const stayed = render();
  expect(stayed).toContain("Stayed</b> · 2 of 2");
  expect(stayed).toContain("View saved page #3");
  expect(stayed).not.toContain("View saved page #1");
  remember(2, 1, "Outside");
  const outside = render();
  expect(outside).toContain("Showing 2 of 4");
  expect(outside).toContain("Outside</b> · 0 of 2");
  expect(outside).toContain("No matching passage");
  expect(outside).toContain("View saved page #4");
  expect(outside).toContain("Contrary evidence");
  expect(outside).toContain("View saved page #5");
  expect(outside).not.toContain("Possible support");
});

test("equal thresholds, all sites, new snapshots and invalid preferences", () => {
  remember(0, 0, "Changes");
  expect(render()).toContain("No sites changed lists.");
  remember(0, 0, "Retained");
  expect(render()).toContain("4 → 4 sites");
  expect(render()).toContain("Baseline: in (all saved sites)");
  expect(render(snapshot(), 3)).toContain("2 → 1 sites");
  remember(0, 3, "Outside");
  expect(render()).toContain("2 → 1 sites");
  remember(0, 0, "unexpected");
  expect(render()).toContain("Showing 4 of 4");
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw Error("Disabled");
    },
  });
  expect(render()).toContain("2 → 1 sites");
});

test("a mismatched source or passage cannot back a membership result", () => {
  const input = snapshot();
  input.firms[0].against[0].document = 1;
  expect(render(input)).toContain(
    "Could not match the saved passages for oak.example",
  );
  expect(render(input)).not.toContain("2 → 1 sites");
  const changed = snapshot();
  changed.firms[0].support[0].excerpt = "Different passage";
  expect(render(changed)).toContain("Could not match the saved passages");
  const snippet = snapshot();
  snippet.pages.get("ash.example")![0].kind = "result";
  expect(render(snippet)).toContain(
    "Could not match the saved passages for ash.example",
  );
});
