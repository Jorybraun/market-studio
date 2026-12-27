import { z } from "zod";
import {
  approachCommand,
  employerApproach,
} from "../../../lib/ingest/approaches";
import { readiness } from "../../../lib/ingest/collect";
import { employerResults } from "../../../lib/ingest/employers";
import { readCompanyPage } from "../../../lib/ingest/company";
import { summarizeCoverage } from "../../../lib/ingest/market";
import { fixtureOrigin, Skip } from "../../../lib/ingest/net";
import { plan } from "../../../lib/ingest/plan";
import {
  templateCommand,
  templateLearning,
} from "../../../lib/ingest/templates";
import {
  ingest,
  interrupt,
  sandboxWatch,
  signalWatch,
  wakeIngest,
} from "../../../lib/ingest/worker";
import {
  sandboxCommand,
  watchCommand,
  watchEmployerCommand,
} from "../../../lib/ingest/watch";
import { guarded } from "../guard";
import {
  buildWorkflow,
  conversationRequest,
  converse,
  industryIdea,
  planIndustry,
  plannerRuntime,
  suggestIndustries,
  validateWorkflow,
} from "../../../lib/agents/source-planner/workflow";
const id = z.int().positive(),
  allowed = z.array(z.string().max(40)).max(8);
const request = z.discriminatedUnion("op", [
  ...watchCommand.options,
  watchEmployerCommand,
  sandboxCommand,
  approachCommand,
  templateCommand,
  conversationRequest.extend({ op: z.literal("converse") }),
  z.strictObject({
    op: z.literal("companyPage"),
    approvedPage: z.string().trim().min(1).max(500),
  }),
  z.strictObject({
    op: z.literal("industries"),
    company: z.string().max(500),
    model: z.string().trim().min(1).max(120).optional(),
  }),
  z.strictObject({
    op: z.literal("propose"),
    idea: industryIdea.optional(),
    company: z.string().max(500).optional(),
    model: z.string().trim().min(1).max(120).optional(),
    goal: z
      .string()
      .trim()
      .min(6, "Describe the companies and activity to research.")
      .max(500),
  }),
  z.strictObject({ op: z.literal("index") }),
  z.strictObject({
    op: z.literal("save"),
    config: plan,
    expected: z.int().nonnegative(),
  }),
  z.strictObject({ op: z.literal("ready"), config: plan }),
  z.strictObject({ op: z.literal("preview"), config: plan, allowed }),
  z.strictObject({
    op: z.literal("start"),
    version: id,
    allowed,
    step: z.boolean(),
    nonce: z.uuid(),
  }),
  z.strictObject({
    op: z.literal("control"),
    run: id,
    epoch: id,
    action: z.enum(["pause", "resume", "step", "stop", "retry"]),
  }),
  z.strictObject({
    op: z.literal("events"),
    run: id,
    after: z.int().nonnegative(),
  }),
  z.strictObject({
    op: z.literal("evidence"),
    run: id,
    compareVersion: id.optional(),
  }),
  z.strictObject({ op: z.literal("document"), id }),
]);
export async function POST(req: Request) {
  if (!guarded(req, 1_000_000)) return new Response(null, { status: 403 });
  try {
    const parsed = request.safeParse(await req.json());
    if (!parsed.success) throw Error(parsed.error.issues[0].message);
    const q = parsed.data;
    if (q.op === "converse") return Response.json(await converse(q));
    if (q.op === "companyPage")
      return Response.json(await readCompanyPage(q.approvedPage, req.signal));
    if (q.op === "industries")
      return Response.json(
        await suggestIndustries(q.company, undefined, q.model),
      );
    if (q.op === "propose")
      return Response.json(
        q.idea
          ? await planIndustry(q.idea, q.model)
          : await buildWorkflow(q.goal, undefined, q.company, q.model),
      );
    if ("config" in q) validateWorkflow(q.config);
    const { hosted } = await import("../../../lib/hosted");
    if (hosted()) {
      const { HostedIngest } = await import("../../../lib/ingest/hosted-store");
      const { migratePostgres } = await import("../../../lib/db/migrate");
      await migratePostgres();
      const s = new HostedIngest();
      switch (q.op) {
        case "index":
          return Response.json({
            versions: await s.versions(),
            runs: await Promise.all(
              (await s.runs()).map(async (run) => ({
                ...run,
                coverage: summarizeCoverage(run),
              })),
            ),
            fixture: !!fixtureOrigin(),
            planner: plannerRuntime(),
            keys: {
              registry: !!process.env.COMPANIES_HOUSE_KEY,
              monid: !!process.env.MONID_API_KEY,
              search: !!process.env.CONTEXT_DEV_API_KEY,
            },
          });
        case "save":
          return Response.json(await s.save(q.config, q.expected));
        case "ready":
          return Response.json(
            q.config.sources.map((v) => readiness(v) ?? null),
          );
        case "preview":
          return Response.json(await s.preview(q.config, q.allowed));
        case "start": {
          const run = await s.start(q.version, q.allowed, q.step, q.nonce);
          const { dispatchIngest } =
            await import("../../../lib/workflow-server");
          await dispatchIngest(run);
          return Response.json(run);
        }
        case "control":
          await s.control(q.run, q.action, q.epoch);
          if (
            q.action === "resume" ||
            q.action === "retry" ||
            q.action === "step"
          ) {
            const { dispatchIngest } =
              await import("../../../lib/workflow-server");
            await dispatchIngest(q.run);
          }
          return Response.json(true);
        case "events":
          return Response.json(await s.events(q.run, q.after));
        case "evidence":
          return Response.json({
            documents: await s.documents(q.run),
            companies: await s.companies(q.run),
            firms: await s.firms(q.run),
          });
        case "document":
          return Response.json(await s.detail(q.id));
        default:
          throw Error("This action is not available on the hosted workspace.");
      }
    }
    const s = ingest();
    switch (q.op) {
      case "approach":
        return Response.json(employerApproach(s, q));
      case "templates":
        return Response.json(templateLearning(s, q.version, q.command));
      case "sandbox":
        return Response.json(sandboxWatch().command(q.command));
      case "watchEmployer":
        return Response.json(signalWatch().employer(q.signal));
      case "watch":
      case "monitor":
      case "retryWatch":
      case "decide":
      case "feedback":
        return Response.json(signalWatch().command(q));
      case "index":
        wakeIngest();
        return Response.json({
          versions: s.versions(),
          runs: s.runs().map((run) => ({
            ...run,
            coverage: summarizeCoverage(run),
          })),
          fixture: !!fixtureOrigin(),
          planner: plannerRuntime(),
          keys: {
            registry: !!process.env.COMPANIES_HOUSE_KEY,
            monid: !!process.env.MONID_API_KEY,
            search: !!process.env.CONTEXT_DEV_API_KEY,
          },
        });
      case "save":
        return Response.json(s.save(q.config, q.expected));
      case "ready":
        return Response.json(q.config.sources.map((v) => readiness(v) ?? null));
      case "preview":
        return Response.json(await s.preview(q.config, q.allowed));
      case "start": {
        const run = s.start(q.version, q.allowed, q.step, q.nonce);
        wakeIngest();
        return Response.json(run);
      }
      case "control":
        s.control(q.run, q.action, q.epoch);
        if (q.action === "pause" || q.action === "stop") interrupt(q.run);
        wakeIngest();
        return Response.json(true);
      case "events":
        return Response.json(s.events(q.run, q.after));
      case "evidence":
        return Response.json({
          ...employerResults(s, q.run, q.compareVersion),
          documents: s.documents(q.run),
          companies: s.companies(q.run),
          firms: s.firms(q.run),
        });
      case "document":
        return Response.json(s.detail(q.id));
    }
  } catch (e) {
    const error =
      e instanceof Skip ||
      (e instanceof Error && !("code" in e) && e.name === "Error")
        ? e.message
        : "Could not read or save. Check storage and try again.";
    return Response.json({ error }, { status: 400 });
  }
}
