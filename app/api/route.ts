import { z } from "zod";
import { definition } from "../../lib/contracts";
import { answer } from "../../lib/store";
import { store, wake } from "../../lib/worker";
const id = z.int().positive(),
  text = z.string().max(12_000_000),
  grant = z.boolean();
const request = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("index") }),
  z.strictObject({
    op: z.literal("save"),
    config: definition,
    expected: z.int().nonnegative(),
  }),
  z.strictObject({
    op: z.literal("preview"),
    config: definition,
    text,
    grant,
    reuse: id.optional(),
  }),
  z.strictObject({
    op: z.literal("start"),
    version: id,
    text,
    grant,
    step: z.boolean(),
    nonce: z.uuid(),
    reuse: id.optional(),
  }),
  z.strictObject({
    op: z.literal("control"),
    run: id,
    epoch: id,
    action: z.enum(["pause", "resume", "retry", "stop", "step"]),
    grant,
  }),
  z.strictObject({
    op: z.literal("events"),
    run: id,
    after: z.int().nonnegative(),
  }),
  z.strictObject({ op: z.literal("records"), run: id, list: z.boolean() }),
  z.strictObject({
    op: z.literal("correct"),
    observation: id,
    version: id,
    note: z.string().trim().min(1).max(500),
    text,
    nonce: z.uuid(),
  }),
  z.strictObject({
    op: z.literal("review"),
    id,
    note: z.string().trim().min(1).max(500),
  }),
  z.strictObject({
    op: z.literal("answer"),
    run: id,
    list: z.boolean(),
    filter: z.strictObject({ q: z.string().max(100), sic: z.string().max(5) }),
    question: z.enum(["sectors", "why", "review"]),
    id: id.optional(),
  }),
]);
export async function POST(req: Request) {
  const host = req.headers.get("host") ?? "";
  if (
    !/^(127\.0\.0\.1|localhost):\d+$/.test(host) ||
    req.headers.get("origin") !== "http://" + host ||
    req.headers.get("content-type") !== "application/json" ||
    Number(req.headers.get("content-length") ?? Infinity) > 25000000
  )
    return new Response(null, { status: 403 });
  try {
    const parsed = request.safeParse(await req.json());
    if (!parsed.success)
      throw Error(
        "Invalid " +
          parsed.error.issues[0].path.join(".") +
          ": " +
          parsed.error.issues[0].message,
      );
    const q = parsed.data,
      s = store();
    switch (q.op) {
      case "index":
        return Response.json({
          versions: s.versions(),
          runs: s.history(),
          connected: !!process.env.COMPANIES_HOUSE_KEY,
        });
      case "save":
        return Response.json(s.save(q.config, q.expected));
      case "preview":
        return Response.json(
          await s.preview(q.config, q.text, q.grant, q.reuse),
        );
      case "start": {
        const run = s.start(
          q.version,
          q.text,
          q.grant,
          q.step,
          q.nonce,
          q.reuse,
        );
        wake();
        return Response.json(run);
      }
      case "control":
        s.control(q.run, q.action, q.epoch, q.grant);
        wake();
        return Response.json(true);
      case "events":
        return Response.json(s.events(q.run, q.after));
      case "records":
        return Response.json(s.records(q.run, q.list));
      case "correct": {
        const attempt = s.start(
          q.version,
          q.text,
          false,
          false,
          q.nonce,
          undefined,
          { observation: q.observation, note: q.note },
        );
        wake();
        return Response.json(attempt);
      }
      case "review":
        s.review(q.id, q.note);
        return Response.json(true);
      case "answer":
        return Response.json(
          answer(s.records(q.run, q.list), q.filter, q.question, q.id),
        );
    }
  } catch (e) {
    const error =
      e instanceof Error && !("code" in e)
        ? e.message
        : "Unable to read or save. Check CSV format, storage and current revision.";
    return Response.json({ error }, { status: 400 });
  }
}
