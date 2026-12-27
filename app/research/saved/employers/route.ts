import { guarded } from "../../../api/guard";
import { ingest } from "../../../../lib/ingest/worker";
import {
  employerLists,
  listCommand,
} from "../../../../lib/registry/employer-lists";

export async function POST(req: Request) {
  if (!guarded(req, 1_000_000)) return new Response(null, { status: 403 });
  try {
    const command = listCommand.parse(await req.json());
    return Response.json(employerLists(ingest(), command));
  } catch {
    return Response.json(
      {
        error:
          "Could not open or save the employer list. Reload the saved run and try again.",
      },
      { status: 400 },
    );
  }
}
