import { initialPlan } from "../ingest/plans";
import { afterEach, vi } from "vitest";
import { Store } from "../../lib/store";
import { Registry } from "../../lib/registry";
import { Ingest } from "../../lib/ingest/store";
import { open } from "../../lib/ingest/collect";
import { type Company, type Plan } from "../../lib/ingest/plan";

export const start = "2026-01-01T00:00:00.000Z";
export const later = "2026-01-01T00:00:00.001Z";
const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.db.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

export function fixture(
  path = ":memory:",
  sic = ["64191"],
  thesis?: Plan["brief"]["thesis"],
) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "http://127.0.0.1:4189");
  const store = new Store(path);
  stores.push(store);
  const ingest = new Ingest(store);
  const config = initialPlan();
  if (thesis) config.brief.thesis = thesis;
  config.sources = [
    { id: "registry1", kind: "registry", sic, status: "active", records: 100 },
    {
      id: "web",
      kind: "website",
      seeds: ["https://shared.example"],
      path: "/",
      pages: 1,
      depth: 0,
    },
  ];
  const version = ingest.save(config, 0);
  function newRun() {
    const id = store.write(
      "insert into ingest_runs(version,status,created,nonce) values(?,'partial',?,hex(randomblob(16)))",
      version,
      start,
    );
    for (const source of config.sources)
      store.write(
        "insert into ingest_sources(run,source,state,requests) values(?,?,?,1)",
        id,
        source.id,
        JSON.stringify({
          ...open(source),
          queue: [],
          fetched: 1,
          ...(source.kind === "registry" && {
            sector: source.sic.length,
            total: 1,
          }),
          status: source.kind === "registry" ? "complete" : "limited",
        }),
      );
    return id;
  }
  const run = newRun();
  let sequence = 0;
  function document(
    number: string | null,
    text: string,
    source = "registry1",
    runId = run,
    patch: Partial<Omit<Company, "document" | "url" | "observed">> = {},
  ) {
    const record = source === "registry1";
    const name = patch.name ?? "Alder Search";
    const url = "https://shared.example/" + ++sequence;
    ingest.document(runId, source, {
      kind: record ? "record" : "page",
      url,
      title: name,
      publisher: record ? "Companies House" : name,
      dated: "2025-12-01",
      dateBasis: "publication",
      text,
      raw: Buffer.from(text),
      receipt: { position: sequence },
      companies:
        number === null
          ? []
          : [
              {
                number,
                name,
                basis: record ? "register" : "number on page",
                status: "active",
                region: "London",
                sic: "64191",
                excerpt: text,
                ...patch,
              },
            ],
    });
  }
  const registry = new Registry(store);
  function changes() {
    return store.one<{ count: number }>("select total_changes() count")!.count;
  }
  return { store, ingest, registry, run, version, newRun, document, changes };
}
