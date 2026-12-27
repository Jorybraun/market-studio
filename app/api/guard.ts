import { readFileSync } from "node:fs";
import { requireIdentity } from "../../cursor/identity";
import { hostedPreview } from "../../lib/preview";

function hostedOrigin(req: Request) {
  // The published host rewrites Host, so compare fetch metadata and Origin
  // instead of matching Origin to the upstream Host header.
  const site = req.headers.get("sec-fetch-site");
  if (site === "same-origin" || site === "none") return true;
  if (site) return false;
  const origin = req.headers.get("origin");
  return Boolean(origin && origin !== "null");
}

function sameOrigin(req: Request) {
  if (hostedPreview()) return hostedOrigin(req);
  const host = req.headers.get("host") ?? "";
  const origin = req.headers.get("origin");
  const loopback = /^(127\.0\.0\.1|localhost):\d+$/.test(host);
  const file = process.env.STUDIO_PRIVATE_ORIGIN_FILE;
  if (file === undefined) return loopback && origin === "http://" + host;

  // Authentication belongs to the private gateway. Never trust forwarded
  // headers or infer the allowed origin from the first visitor.
  if (!process.env.STUDIO_DIRECTORY || !origin) return false;
  try {
    const expected = readFileSync(file, "utf8").trim();
    const url = new URL(expected);
    if (expected !== url.origin || url.protocol !== "https:") return false;
    if (origin === expected) return host === url.host || loopback;

    // Some authenticated gateways replace both Host and Origin. Require
    // browser fetch metadata and the original origin on a non-simple header.
    return (
      loopback &&
      origin === "http://" + host &&
      origin === process.env.STUDIO_PRIVATE_PROXY_ORIGIN &&
      req.headers.get("sec-fetch-site") === "same-origin" &&
      req.headers.get("x-studio-origin") === encodeURIComponent(expected)
    );
  } catch {
    return false;
  }
}

export function guarded(req: Request, limit: number) {
  const length = req.headers.get("content-length");
  return (
    req.headers.get("content-type") === "application/json" &&
    length !== null &&
    /^\d+$/.test(length) &&
    Number(length) <= limit &&
    sameOrigin(req)
  );
}

export async function admit(req: Request, limit: number) {
  if (!guarded(req, limit))
    return Response.json({ error: "Request refused." }, { status: 403 });
  if (!hostedPreview()) return;
  const identity = await requireIdentity(req);
  if (identity instanceof Response) return identity;
}
