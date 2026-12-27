import { NextResponse } from "next/server";
import { hosted } from "./lib/hosted";
import { uiAuthorized } from "./lib/access";

export function proxy(request: Request) {
  if (!hosted()) return NextResponse.next();
  const url = new URL(request.url);
  if (
    url.pathname.startsWith("/login") ||
    url.pathname.startsWith("/api/login") ||
    url.pathname.startsWith("/api/mcp") ||
    url.pathname.startsWith("/.well-known/workflow/")
  )
    return NextResponse.next();
  if (uiAuthorized(request)) return NextResponse.next();
  if (url.pathname.startsWith("/api/"))
    return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const login = new URL("/login", url.origin);
  login.searchParams.set("next", url.pathname);
  return NextResponse.redirect(login);
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.well-known/workflow/).*)",
  ],
};
