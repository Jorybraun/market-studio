import { authenticatedBusiness } from "../../../lib/business/access";
import { businessRequest } from "../../../lib/business/contract";
import { ReviewChanged } from "../../../lib/business/context";
import { migratePostgres } from "../../../lib/db/migrate";
import { guarded } from "../guard";

export const dynamic = "force-dynamic";
const reply = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store" },
  });
export async function POST(req: Request) {
  if (!guarded(req, 32000))
    return reply({ error: "Business context unavailable." }, 403);
  const business = authenticatedBusiness(req);
  const body: unknown = await req.json().catch(() => null);
  if (
    typeof body === "object" &&
    body !== null &&
    "op" in body &&
    body.op === "status" &&
    Object.keys(body).length === 1
  )
    return reply({ available: !!business });
  if (!business) return reply({ error: "Business context unavailable." }, 403);
  const parsed = businessRequest.safeParse(body);
  if (!parsed.success)
    return reply({ error: "Check the brief and reference fields." }, 400);
  try {
    await migratePostgres();
    return reply(await business.handle(parsed.data));
  } catch (error) {
    if (error instanceof ReviewChanged)
      return reply({ error: error.message }, 409);
    return reply({ error: "Could not open the business brief." }, 503);
  }
}
