import { z } from "zod";
import { defineOperation } from "./define";
import { need, type OperationDependencies } from "./dependencies";
import { digest, type Outreach } from "./values";

const email = z.email().max(254);
const optOuts = z.array(z.string().trim().min(3).max(254)).max(5000);
const doNotContact = (to: string, list: string[]) => {
  const address = to.toLowerCase();
  return list.some((entry) => {
    const value = entry.toLowerCase().replace(/^@/, "");
    return value.includes("@")
      ? address === value
      : address.endsWith("@" + value) || address.endsWith("." + value);
  });
};
const excerpt = z.object({
  proposal: z.object({ passage: z.object({ excerpt: z.string() }) }),
});
const pure = {
  budget: "No calls.",
  retry: {
    automatic: true,
    reason: "The result depends only on its inputs.",
  },
  sideEffect: "None.",
};
const state = { outreach: { type: "outreach" as const } };

const prepare = defineOperation({
  id: "prepare-outreach",
  title: "Take qualified companies",
  description:
    "List each company whose qualification took the route you name. No other company can be contacted.",
  config: z.strictObject({
    decision: z.string().min(1).max(40),
    route: z.string().min(1).max(40),
  }),
  defaultConfig: { decision: "qualification", route: "qualified" },
  inputs: { packet: { type: "packet" } },
  outputs: { items: "Item<outreach>[]" },
  effect: "pure",
  policy: { ...pure, authority: "code", trace: "Companies taken." },
  run({ config, inputs: { packet } }) {
    const companies = packet.companies.filter(
      (c) => c.decisions[config.decision]?.choice === config.route,
    );
    return {
      port: "items",
      value: companies.map((c) => ({
        key: c.accountId,
        value: {
          accountId: c.accountId,
          company: c.name,
          evidence: c.facts.flatMap(({ fact }) => {
            const parsed = excerpt.safeParse(fact);
            return parsed.success ? [parsed.data.proposal.passage.excerpt] : [];
          }),
          contact: null,
          draft: null,
          approved: null,
          sent: [],
          status: "ready" as const,
          reply: null,
        },
      })),
      summary: `${companies.length} of ${packet.companies.length} companies`,
    };
  },
});

const chooseContact = defineOperation({
  id: "choose-contact",
  title: "Choose a contact",
  description:
    "Take the first supplied contact for the company in your role order. Without one, take the missing route.",
  config: z.strictObject({
    contacts: z
      .array(
        z.strictObject({
          accountId: z.string().min(1).max(80),
          name: z.string().trim().min(1).max(120),
          role: z.string().trim().max(120),
          email,
        }),
      )
      .max(5000),
    roles: z.array(z.string().trim().min(1).max(120)).max(20),
  }),
  defaultConfig: { contacts: [], roles: [] },
  inputs: state,
  outputs: { found: "outreach", missing: "outreach" },
  effect: "pure",
  policy: {
    ...pure,
    authority: "code",
    trace: "Found or missing, no address.",
  },
  run({ config, inputs: { outreach } }) {
    const rank = (role: string) => {
      const index = config.roles.findIndex(
        (r) => r.toLowerCase() === role.toLowerCase(),
      );
      return index < 0 ? config.roles.length : index;
    };
    const [best] = config.contacts
      .filter((c) => c.accountId === outreach.accountId)
      .sort((a, b) => rank(a.role) - rank(b.role));
    if (!best)
      return {
        port: "missing",
        value: { ...outreach, status: "noContact" },
        summary: outreach.company + ": no contact",
      };
    const { accountId: _, ...contact } = best;
    return {
      port: "found",
      value: { ...outreach, contact },
      summary: outreach.company + ": contact found",
    };
  },
});

const checkContact = defineOperation({
  id: "check-do-not-contact",
  title: "Check the do-not-contact list",
  description: "Stop when the contact's address or domain is on your list.",
  config: z.strictObject({ list: optOuts }),
  defaultConfig: { list: [] },
  inputs: state,
  outputs: { clear: "outreach", blocked: "outreach" },
  effect: "pure",
  policy: { ...pure, authority: "code", trace: "Clear or blocked." },
  run({ config, inputs: { outreach } }) {
    if (!outreach.contact) throw Error("Choose a contact first");
    const blocked = doNotContact(outreach.contact.email, config.list);
    return blocked
      ? {
          port: "blocked",
          value: { ...outreach, status: "doNotContact" },
          summary: outreach.company + ": do not contact",
        }
      : {
          port: "clear",
          value: outreach,
          summary: outreach.company + ": clear",
        };
  },
});

const draft = defineOperation({
  id: "draft-message",
  title: "Draft the next message",
  description:
    "Fill your next template. Use {{name}}, {{company}} and {{evidence}}. After the last one, take the finished route.",
  config: z.strictObject({
    messages: z
      .array(
        z.strictObject({
          subject: z.string().trim().min(1).max(200),
          body: z.string().trim().min(1).max(4000),
        }),
      )
      .min(1)
      .max(5),
  }),
  defaultConfig: {
    messages: [
      {
        subject: "Question for {{company}}",
        body: "Hi {{name}},\n\nI saw this on your site: {{evidence}}",
      },
    ],
  },
  inputs: state,
  outputs: { drafted: "outreach", finished: "outreach", unknown: "outreach" },
  effect: "pure",
  policy: { ...pure, authority: "code", trace: "The message number." },
  run({ config, inputs: { outreach } }) {
    const { contact, sent, evidence } = outreach;
    if (!contact) throw Error("Choose a contact first");
    const template = config.messages[sent.length];
    if (!template)
      return {
        port: "finished",
        value: { ...outreach, draft: null, approved: null, status: "noReply" },
        summary: outreach.company + ": no more messages",
      };
    if (
      !evidence.length &&
      (template.subject + template.body).includes("{{evidence}}")
    )
      return {
        port: "unknown",
        value: outreach,
        summary: outreach.company + ": no evidence to quote",
      };
    const values: Record<string, string> = {
      name: contact.name,
      company: outreach.company,
      evidence: evidence[0] ?? "",
    };
    const fill = (text: string) =>
      text.replace(/{{(\w+)}}/g, (_, key: string) => {
        if (!Object.hasOwn(values, key)) throw Error("Unknown field: " + key);
        return values[key];
      });
    return {
      port: "drafted",
      value: {
        ...outreach,
        draft: {
          to: contact.email,
          subject: fill(template.subject),
          body: fill(template.body),
        },
        approved: null,
      },
      summary: `${outreach.company}: message ${sent.length + 1}`,
    };
  },
});

const approve = defineOperation({
  id: "approve-message",
  title: "Approve the message",
  description:
    "Hold until a person approves this exact message. Any later change needs a new approval.",
  config: z.strictObject({}),
  defaultConfig: {},
  inputs: state,
  outputs: { approved: "outreach", rejected: "outreach" },
  effect: "pure",
  choices: () => ["approved", "rejected"],
  policy: {
    ...pure,
    authority: "person",
    trace: "The choice and message digest, not the text.",
  },
  run({ inputs: { outreach }, decision }) {
    if (!outreach.draft) throw Error("Draft a message first");
    if (!decision)
      return {
        reason: "Approve this message to " + outreach.company,
        choices: ["approved", "rejected"],
        payload: outreach.draft,
      };
    const hash = digest(outreach.draft);
    return decision.choice === "approved"
      ? {
          port: "approved",
          value: { ...outreach, approved: hash },
          summary: "Approved " + hash.slice(0, 12),
        }
      : {
          port: "rejected",
          value: { ...outreach, status: "rejected" },
          summary: "Rejected " + hash.slice(0, 12),
        };
  },
});

const wait = defineOperation({
  id: "wait-for-reply",
  title: "Wait for a reply",
  description:
    "Hold until a reply is recorded or the days run out. The wait survives a restart.",
  config: z.strictObject({ days: z.number().min(0.01).max(90) }),
  defaultConfig: { days: 4 },
  inputs: state,
  outputs: { replied: "outreach", noReply: "outreach" },
  effect: "pure",
  choices: () => ["replied", "noReply"],
  policy: { ...pure, authority: "event", trace: "Replied or timed out." },
  run({ config, inputs: { outreach }, decision }) {
    if (!outreach.sent.length) throw Error("Send a message first");
    if (!decision)
      return {
        reason: `Waiting up to ${config.days} days for a reply from ${outreach.company}`,
        choices: ["replied", "noReply"],
        payload: null,
        timer: {
          afterMs: Math.round(config.days * 86_400_000),
          choice: "noReply",
        },
      };
    return decision.choice === "replied"
      ? {
          port: "replied",
          value: { ...outreach, status: "replied", reply: decision.note },
          summary: outreach.company + ": replied",
        }
      : {
          port: "noReply",
          value: { ...outreach, status: "noReply" },
          summary: outreach.company + ": no reply",
        };
  },
});

const report = defineOperation({
  id: "report-outreach",
  title: "Report outcomes",
  description: "Count how each company's outreach ended.",
  config: z.strictObject({}),
  defaultConfig: {},
  inputs: { results: { type: "ItemResult<outreach>[]" } },
  outputs: { report: "outreach-report" },
  effect: "pure",
  policy: { ...pure, authority: "code", trace: "Counts by outcome." },
  run({ inputs: { results } }) {
    const companies: Outreach[] = [];
    const failed: string[] = [];
    for (const r of results)
      if (r.status === "complete") companies.push(r.value);
      else failed.push(r.key);
    const counts: Record<string, number> = {};
    for (const { status } of companies)
      counts[status] = (counts[status] ?? 0) + 1;
    return {
      port: "report",
      value: { counts, companies, failed },
      summary:
        Object.entries(counts)
          .map(([name, count]) => name + ": " + count)
          .join(", ") || "Nobody was contacted",
    };
  },
});

export const outboundOperations = (dependencies: OperationDependencies) => [
  prepare,
  chooseContact,
  checkContact,
  draft,
  approve,
  defineOperation({
    id: "send-message",
    title: "Send the approved message",
    description:
      "Send exactly what was approved, once. It checks the do-not-contact list again before sending.",
    config: z.strictObject({ doNotContact: optOuts }),
    defaultConfig: { doNotContact: [] },
    inputs: state,
    outputs: { sent: "outreach", blocked: "outreach" },
    effect: "write",
    grants: ["message.send"],
    policy: {
      authority: "code",
      budget: "One message per approval.",
      retry: {
        automatic: false,
        reason: "A lost reply may have been sent. A person must resolve it.",
      },
      sideEffect: "Sends one message to one person.",
      trace: "The message digest and provider receipt.",
      requires: ["sendMessage"],
    },
    async run({ context, config, inputs: { outreach } }) {
      const { draft, approved, sent } = outreach;
      if (!draft || approved !== digest(draft))
        throw Error("This exact message was not approved");
      if (doNotContact(draft.to, config.doNotContact))
        return {
          port: "blocked",
          value: { ...outreach, status: "doNotContact" },
          summary: outreach.company + ": do not contact",
        };
      const send = need(dependencies.sendMessage, "a sending channel");
      const { receipt } = await context.effect(
        {
          key: "send",
          grant: "message.send",
          maxCostMicros: 0,
          input: { message: approved, to: draft.to },
        },
        async (signal) => {
          const result = await send({
            ...draft,
            idempotencyKey: digest([context.runId, context.path, approved]),
            signal,
          });
          return {
            value: { receipt: result.receipt },
            costMicros: result.costMicros,
            receipt: result.receipt,
          };
        },
      );
      return {
        port: "sent",
        value: {
          ...outreach,
          draft: null,
          approved: null,
          sent: [...sent, { message: approved, receipt }],
          status: "waiting",
        },
        summary: `${outreach.company}: message ${sent.length + 1} sent`,
      };
    },
  }),
  wait,
  report,
];
