import { z } from "zod";
import { card, definition } from "../../lib/contracts";

export const dynamic = "force-static";

export function GET() {
  const schema = z.toJSONSchema(z.union([definition, card]), { io: "input" });
  return Response.json(schema);
}
