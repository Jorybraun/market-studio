import { createHash, timingSafeEqual } from "node:crypto";
import { hosted } from "./hosted";

const sha = (value: string) => createHash("sha256").update(value).digest();

export const ACCESS_COOKIE = "studio_access";

export function accessToken() {
  return process.env.STUDIO_ACCESS_TOKEN ?? "";
}

export function mcpToken() {
  return process.env.STUDIO_MCP_TOKEN ?? "";
}

function safeEqual(left: string, right: string) {
  const a = sha(left);
  const b = sha(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function tokenConfigured(token: string) {
  return token.length >= 32;
}

export function bearer(req: Request) {
  const header = req.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7) : "";
}

export function cookieToken(req: Request) {
  const cookie = req.headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === ACCESS_COOKIE) return decodeURIComponent(rest.join("="));
  }
  return "";
}

export function requestToken(req: Request) {
  return bearer(req) || cookieToken(req);
}

/** Local loopback stays open. Hosted requests fail closed without a token. */
export function uiAuthorized(req: Request) {
  if (!hosted()) return true;
  const expected = accessToken();
  if (!tokenConfigured(expected)) return false;
  const presented = requestToken(req);
  if (presented && safeEqual(presented, expected)) return true;
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const header = req.headers.get("x-vercel-protection-bypass") ?? "";
  return Boolean(bypass && header && safeEqual(header, bypass));
}

export function mcpAuthorized(req: Request) {
  const expected = mcpToken();
  if (!tokenConfigured(expected)) return false;
  return safeEqual(
    req.headers.get("authorization") ?? "",
    "Bearer " + expected,
  );
}

export function hostedHttps(req: Request) {
  if (!hosted()) return true;
  const proto =
    req.headers.get("x-forwarded-proto") ||
    new URL(req.url).protocol.slice(0, -1);
  return proto === "https" || process.env.STUDIO_ALLOW_HTTP === "1";
}
