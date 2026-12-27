import {
  ACCESS_COOKIE,
  accessToken,
  tokenConfigured,
} from "../../../lib/access";
import { hosted } from "../../../lib/hosted";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!hosted()) return new Response(null, { status: 404 });
  const expected = accessToken();
  if (!tokenConfigured(expected))
    return Response.json(
      { error: "Set STUDIO_ACCESS_TOKEN to at least 32 characters." },
      { status: 503 },
    );
  const form = await req.formData().catch(() => null);
  const token = String(form?.get("token") ?? "");
  if (token !== expected)
    return Response.json({ error: "Wrong token." }, { status: 401 });
  const next = new URL(req.url).searchParams.get("next") || "/graph-studio";
  const response = NextResponseRedirect(next);
  response.headers.append(
    "set-cookie",
    `${ACCESS_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax`,
  );
  return response;
}

function NextResponseRedirect(path: string) {
  return new Response(null, {
    status: 303,
    headers: { location: path.startsWith("/") ? path : "/graph-studio" },
  });
}
