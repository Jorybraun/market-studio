import { handle, Refused } from "../../../lib/workflow-api";
import { workflowServer } from "../../../lib/workflow-server";
import { command } from "../../components/graph-studio/model";
import { guarded } from "../guard";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!guarded(req, 1_500_000))
    return Response.json({ error: "Request refused." }, { status: 403 });
  const parsed = command.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    const { path, message } = parsed.error.issues[0];
    return Response.json(
      { error: `Not valid: ${path.join(" ")} ${message}` },
      { status: 400 },
    );
  }
  try {
    return Response.json(
      await handle(await workflowServer(), parsed.data, req.signal),
    );
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Request failed." },
      {
        status:
          error instanceof Refused
            ? error.status
            : // The worker's bundle has its own copy of this class.
              error instanceof Error && error.name === "InvalidGraph"
              ? 422
              : 409,
      },
    );
  }
}
