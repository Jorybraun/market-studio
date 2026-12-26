import { readFileSync } from "node:fs";

function sameOrigin(req: Request) {
  const host = req.headers.get("host") ?? "";
  const origin = req.headers.get("origin");
  const loopback = /^(127\.0\.0\.1|localhost):\d+$/.test(host);
  const file = process.env.STUDIO_PRIVATE_ORIGIN_FILE;
  if (file === undefined) return loopback && origin === "http://" + host;

  // Authentication belongs to the private gateway. Never trust forwarded
  // headers or infer the allowed origin from the first visitor.
  if (!process.env.STUDIO_DIRECTORY || !origin?.startsWith("https://"))
    return false;
  try {
    const expected = readFileSync(file, "utf8").trim();
    const url = new URL(expected);
    return (
      expected === url.origin &&
      origin === expected &&
      (host === url.host || loopback)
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
