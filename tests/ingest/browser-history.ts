import type { Page, TestInfo } from "@playwright/test";
import { mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { Ingest } from "../../lib/ingest/store";
import { Store } from "../../lib/store";

// Publish only settled records to Next. Even a simultaneous index refresh
// must never see a runnable job or pick it up for external collection.
class HistoryStore extends Store {
  override tx<T>(fn: () => T): T {
    return this.db.isTransaction ? fn() : super.tx(fn);
  }
}

export function savedHistory<T>(info: TestInfo, write: (ingest: Ingest) => T) {
  const dir = info.config.webServer?.env?.STUDIO_DIRECTORY;
  const id = process.env.STUDIO_TEST_ID;
  if (!id || !/^\d+$/.test(id) || dir !== resolve(".studio", "tests", id))
    throw Error("Expected the disposable Playwright workspace");
  mkdirSync(dir, { recursive: true });
  if (realpathSync(dir) !== dir) throw Error("Unexpected workspace link");
  const store = new HistoryStore(join(dir, "workspace.sqlite3"));
  try {
    const ingest = new Ingest(store);
    return store.tx(() => {
      const result = write(ingest);
      if (
        store.one(
          "select 1 from ingest_runs where status in ('running','stepping','paused')",
        )
      )
        throw Error("Expected settled local history");
      return result;
    });
  } finally {
    store.db.close();
  }
}

// These checks cover manual configuration and review of saved records.
// Search, scraping, provider retries and live posting acquisition require
// separately authorized verification against the actual sources.
export async function preventAcquisition(page: Page) {
  const attempts: string[] = [];
  await page.context().route("**/api/ingest", (route) => {
    const { op } = route.request().postDataJSON();
    if (
      [
        "index",
        "save",
        "events",
        "evidence",
        "document",
        "approach",
        "templates",
        "watch",
        "watchEmployer",
        "monitor",
        "retryWatch",
        "decide",
        "feedback",
      ].includes(op)
    )
      return route.continue();
    attempts.push(op);
    return route.abort();
  });
  return attempts;
}
