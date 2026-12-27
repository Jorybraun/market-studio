import { useEffect, useState } from "react";
import { api } from "../../client";
import type {
  EmployerList,
  ListIndex,
} from "../../../lib/registry/employer-lists";

const path = "/research/saved/employers";
const date = (at: string) => at.slice(0, 19).replace("T", " ") + " UTC";
const decision = {
  investigate: "Investigate",
  hold: "Hold",
  exclude: "Excluded",
};

export function EmployerLists({
  run,
  epoch,
  expected,
  open,
}: {
  run: number;
  epoch: number;
  expected: EmployerList["unresolved"][number]["decision"][];
  open: (document: number) => void;
}) {
  const [index, setIndex] = useState<ListIndex>();
  const [list, setList] = useState<EmployerList>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    api<ListIndex>("index", { run }, path)
      .then((rows) => {
        if (!cancelled) setIndex(rows);
      })
      .catch(() => {
        if (!cancelled)
          setError("Could not load employer lists. Reload this run to retry.");
      });
    return () => {
      cancelled = true;
    };
  }, [run]);

  async function load(op: "save" | "open", selected: number) {
    setBusy(true);
    setError("");
    try {
      const saved = await api<EmployerList>(
        op,
        {
          run,
          epoch: selected,
          expected: op === "save" ? expected : undefined,
        },
        path,
      );
      setList(saved);
      if (op === "save")
        setIndex((rows) => [
          { epoch: saved.epoch, frozenAt: saved.frozenAt },
          ...(rows ?? []),
        ]);
    } catch {
      setError("Could not " + op + " this list. Reload the run and try again.");
    } finally {
      setBusy(false);
    }
  }

  function receipts(documents: number[]) {
    return documents.map((id) => (
      <button key={id} className="quiet" onClick={() => open(id)}>
        Receipt #{id}
      </button>
    ));
  }

  return (
    <div className="site-queue">
      {index && !index.some((row) => row.epoch === epoch) && (
        <div>
          <button disabled={busy} onClick={() => load("save", epoch)}>
            Save employer list
          </button>
          <small>
            Freeze this run’s companies and unresolved names separately.
          </small>
        </div>
      )}
      {index?.map((row) => (
        <div key={row.epoch}>
          <button
            disabled={busy}
            aria-expanded={list?.epoch === row.epoch}
            onClick={() =>
              list?.epoch === row.epoch
                ? setList(undefined)
                : load("open", row.epoch)
            }
          >
            {list?.epoch === row.epoch ? "Close" : "Open"} employer list
            {index.length > 1 && " · " + date(row.frozenAt)}
          </button>
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
      {list && (
        <section aria-label="Frozen employer list" className="site-queue">
          <h3>Frozen employer list</h3>
          <a href={`/?run=${run}&epoch=${list.epoch}`}>
            Use in workflow editor
          </a>
          <small>
            Run #{run} · v{list.revision} · {date(list.frozenAt)}
          </small>
          <b>Verified companies · {list.verified.length}</b>
          {list.verified.map((row) => (
            <div className="line wrap" key={row.accountId}>
              {row.name} · {row.accountId} {receipts(row.documents)}
            </div>
          ))}
          <b>Unresolved names · {list.unresolved.length}</b>
          {list.unresolved.map((row) => (
            <div className="line wrap" key={row.name}>
              {row.name} · {decision[row.decision]} {receipts(row.documents)}
            </div>
          ))}
          <small>
            Posting names do not verify legal identity. Search and link leads
            omitted: {list.leads}.
          </small>
          <small>
            {list.sources.map((s) => s.source + ": " + s.status).join(" · ")}
          </small>
        </section>
      )}
    </div>
  );
}
