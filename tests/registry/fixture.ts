import { afterEach, vi } from "vitest";
import { Store } from "../../lib/store";
import { Registry } from "../../lib/registry";
import { Ingest } from "../../lib/ingest/store";
import { initialPlan, newSource, type Company } from "../../lib/ingest/plan";

export const start = "2026-01-01T00:00:00.000Z";
export const later = "2026-01-01T00:00:00.001Z";
const stores: Store[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.db.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

export function fixture(path = ":memory:") {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "http://127.0.0.1:4189");
  const store = new Store(path);
  stores.push(store);
  const ingest = new Ingest(store);
  const config = initialPlan();
  config.sources = [
    newSource("registry", []),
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
        "insert into ingest_sources(run,source,state) values(?,?,?)",
        id,
        source.id,
        JSON.stringify({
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
    const name = "Alder Search";
    const url = "https://shared.example/" + ++sequence;
    ingest.document(runId, source, {
      kind: record ? "record" : "page",
      url,
      title: name,
      publisher: name,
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
  return { store, registry, run, version, newRun, document, changes };
}
