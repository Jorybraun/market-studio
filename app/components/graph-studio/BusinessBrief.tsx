"use client";
import { useEffect, useRef, useState } from "react";
import type {
  BusinessRequest,
  ReviewedBusiness,
  SellerBrief,
} from "../../../lib/business/contract";
import styles from "./business-brief.module.css";

async function request<T>(
  body: BusinessRequest | { op: "status" },
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch("/api/business", {
    method: "POST",
    cache: "no-store",
    signal,
    headers: {
      "content-type": "application/json",
      "x-studio-origin": encodeURIComponent(location.origin),
    },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result)
    throw Error(result?.error ?? "Could not load the business brief.");
  return result;
}
const fields = [
  ["business", "Business name", 120],
  ["offer", "What we sell", 600],
  ["goals", "Research goals", 800],
  ["constraints", "Constraints", 500],
  ["research", "Approved research", 900],
  ["lessons", "Reviewed lessons", 900],
] as const;

export function BusinessBrief() {
  const [available, setAvailable] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void request<{ available: boolean }>({ op: "status" }, controller.signal)
      .then((result) => setAvailable(result.available))
      .catch(() => {});
    return () => controller.abort();
  }, []);
  if (!available) return null;
  return (
    <>
      <button onClick={() => setOpen(true)}>Business brief</button>
      {open && <Review close={() => setOpen(false)} />}
    </>
  );
}

function Review({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [current, setCurrent] = useState<ReviewedBusiness>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);
  const [reload, setReload] = useState(0);
  const [forget, setForget] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const controller = new AbortController();
    void request<ReviewedBusiness>({ op: "read" }, controller.signal)
      .then(setCurrent)
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Could not load the business brief.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => {
      controller.abort();
      el.close();
    };
  }, []);
  async function submit(body: BusinessRequest, success: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setCurrent(await request<ReviewedBusiness>(body));
      // A failed save can leave unsaved values in uncontrolled inputs
      // even when a fresh read returns the same version.
      if (body.op === "read") setReload((key) => key + 1);
      setChanged(false);
      setForget(false);
      setNotice(success);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save changes.");
    } finally {
      setBusy(false);
    }
  }
  const base = current?.version;
  return (
    <dialog
      ref={dialog}
      aria-labelledby="business-title"
      className={styles.dialog}
      onCancel={close}
    >
      <div className={styles.header}>
        <h2 id="business-title">Business brief</h2>
        <button onClick={close}>Close</button>
      </div>
      <p>
        For your business team to review in Studio. This brief stays out of
        prospect records, model requests and graph runs.
      </p>
      {current && (
        <small>
          {current.reviewedAt
            ? "Revision " +
              current.revision +
              " · " +
              new Date(current.reviewedAt).toLocaleString()
            : "No reviewed brief yet"}
        </small>
      )}
      {busy && <p role="status">Working…</p>}
      {error && (
        <div role="alert">
          {error}{" "}
          <button
            disabled={busy}
            onClick={() => submit({ op: "read" }, "Loaded the latest version.")}
          >
            Reload brief
          </button>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {current && (
        <div key={String(base) + "-" + reload}>
          <form
            onChange={() => {
              setChanged(true);
              setNotice("");
            }}
            onSubmit={(e) => {
              e.preventDefault();
              const values = new FormData(e.currentTarget);
              const brief = Object.fromEntries(
                fields.map(([name]) => [name, String(values.get(name) ?? "")]),
              ) as SellerBrief;
              void submit(
                { op: "review", base: current.version, brief },
                "Saved the reviewed brief.",
              );
            }}
          >
            <fieldset disabled={busy}>
              {fields.map(([name, label, max]) => (
                <label key={name}>
                  {label}
                  {name === "business" ? (
                    <input
                      name={name}
                      maxLength={max}
                      defaultValue={current.brief?.[name]}
                      required
                    />
                  ) : (
                    <textarea
                      rows={2}
                      name={name}
                      maxLength={max}
                      minLength={name === "goals" || name === "offer" ? 3 : 0}
                      required={name === "goals" || name === "offer"}
                      defaultValue={current.brief?.[name]}
                    />
                  )}
                </label>
              ))}
              <button className="primary" disabled={!changed}>
                Save reviewed brief
              </button>
            </fieldset>
          </form>
          {current.brief && base && (
            <>
              <h3>Reviewed attachment references</h3>
              <p>
                Keep a title and a reviewed summary. Studio does not upload or
                fetch the file. Leave out personal data and credentials.
              </p>
              {changed && <p>Save your edits before changing references.</p>}
              <fieldset disabled={busy || changed}>
                {current.references.map((ref) => (
                  <article key={ref.id}>
                    <b>{ref.title}</b>
                    <p>{ref.summary}</p>
                    <button
                      onClick={() =>
                        submit(
                          { op: "revoke", base, reference: ref.id },
                          "Reference revoked.",
                        )
                      }
                    >
                      Revoke reference
                    </button>
                  </article>
                ))}
                {current.references.length < 8 && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const data = new FormData(e.currentTarget);
                      void submit(
                        {
                          op: "attach",
                          base,
                          reference: {
                            title: String(data.get("title")),
                            summary: String(data.get("summary")),
                          },
                        },
                        "Added reviewed reference.",
                      );
                    }}
                  >
                    <label>
                      Reference title
                      <input name="title" maxLength={120} required />
                    </label>
                    <label>
                      Reviewed summary
                      <textarea
                        name="summary"
                        rows={2}
                        minLength={3}
                        maxLength={600}
                        required
                      />
                    </label>
                    <button>Add reviewed reference</button>
                  </form>
                )}
                {forget ? (
                  <div className={styles.header}>
                    <p>Remove this brief and all its references?</p>
                    <button onClick={() => setForget(false)}>Cancel</button>
                    <button
                      onClick={() =>
                        submit(
                          { op: "forget", base },
                          "Brief and references removed.",
                        )
                      }
                    >
                      Confirm removal
                    </button>
                  </div>
                ) : (
                  <button className="gs-quiet" onClick={() => setForget(true)}>
                    Remove brief
                  </button>
                )}
              </fieldset>
            </>
          )}
        </div>
      )}
    </dialog>
  );
}
