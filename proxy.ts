import { NextResponse } from "next/server";
import { requireIdentity } from "./cursor/identity";

export async function proxy(request: Request) {
  if (!process.env.CURSOR_APP_ID) return NextResponse.next();
  const identity = await requireIdentity(request);
  if (identity instanceof Response) return identity;
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
