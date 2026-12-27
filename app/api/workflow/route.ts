import { z } from "zod";
import { guarded } from "../guard";
import { graph, layout } from "../../../lib/ingest/graph";
import { flows, wakeIngest } from "../../../lib/ingest/worker";

const id = z.int().positive();
const command = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("catalog") }),
  z.strictObject({ op: z.literal("version"), id }),
  z.strictObject({
    op: z.literal("save"),
    graph,
    layout,
    expected: z.int().nonnegative(),
  }),
  z.strictObject({ op: z.literal("start"), version: id, nonce: z.uuid() }),
  z.strictObject({ op: z.literal("snapshot"), id }),
  z.strictObject({
    op: z.literal("resolve"),
    id,
    position: z.int().nonnegative(),
    node: z.string().max(50),
    choice: z.enum(["accept", "reject", "skip", "authorize", "stop"]),
  }),
]);
export async function POST(req: Request) {
  if (!guarded(req, 500000)) return new Response(null, { status: 403 });
  try {
    const q = command.parse(await req.json()),
      runner = flows();
    switch (q.op) {
      case "catalog":
        return Response.json(runner.catalog());
      case "version":
        return Response.json(runner.version(q.id));
      case "save":
        return Response.json(runner.save(q, q.expected));
      case "snapshot":
        return Response.json(runner.snapshot(q.id));
      case "start": {
        const run = runner.start(q.version, q.nonce);
        wakeIngest();
        return Response.json(runner.snapshot(run));
      }
      case "resolve": {
        runner.resolve(q.id, q.position, q.node, q.choice);
        wakeIngest();
        return Response.json(runner.snapshot(q.id));
      }
    }
  } catch (e) {
    return Response.json(
      {
        error:
          e instanceof Error && e.name === "Error" && !("code" in e)
            ? e.message
            : "Check the workflow fields and try again.",
      },
      { status: 400 },
    );
  }
}
