import { afterEach, expect, it, vi } from "vitest";
import { marketPreset } from "../../lib/agents/source-planner/markets";
import { approachCommand, employerApproach } from "../../lib/ingest/approaches";
import { employerResults } from "../../lib/ingest/employers";
import { initialPlan } from "../../lib/ingest/plan";
import { Ingest } from "../../lib/ingest/store";
import { templateLearning } from "../../lib/ingest/templates";
import { Store } from "../../lib/store";

const today = new Date().toISOString().slice(0, 10);
const passage = "You will integrate customer systems in production.";
const number = "00123456";
const draft = {
  action: "draft",
  previous: null,
  reviewed: true,
  template: null,
  offer: "PIPEY offers a free placement.",
};
const send = { action: "recordSent", manual: true, checked: true, sent: today };
const observe = {
  action: "observe",
  manual: true,
  observed: today,
  outcome: "example",
  priorOutcome: null,
};

// Exercise both origin branches using only synthetic in-memory documents.
function setup(fixture = false, description = passage, validThrough?: string) {
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", fixture ? "http://127.0.0.1:4197" : "");
  const ingest = new Ingest(new Store(":memory:"));
  const config = initialPlan();
  config.brief.thesis = {
    ...marketPreset("pipey").thesis,
    icp: 'Employers requiring "customer systems"',
  };
  config.brief.clues = ["customer systems"];
  const url = "https://careers.fictional.example/jobs/1";
  config.sources = [
    {
      id: "jobs",
      kind: "website",
      seeds: [url],
      depth: 0,
      pages: 1,
      path: "/",
    },
  ];
  const version = ingest.save(config, 0);
  const run = ingest.start(version, ["jobs"], false, crypto.randomUUID());
  const jobs = ["Northwind", "Contoso"].map((name, i) => ({
    "@type": "JobPosting",
    hiringOrganization: { name },
    title: "Forward Deployed Engineer",
    jobLocation: {
      address: { addressLocality: "London", addressCountry: "GB" },
    },
    description: i ? "Maintain customer systems." : description,
    datePosted: today,
    validThrough,
  }));
  ingest.commit(run, 1, "jobs", {
    label: "Fixture",
    detail: {},
    state: { ...ingest.branches(run)[0].state, status: "complete" },
    documents: [
      {
        kind: "page",
        url,
        title: "Jobs",
        publisher: "Test",
        dated: today,
        dateBasis: null,
        text: description,
        raw: Buffer.from(
          '<script type="application/ld+json">' +
            JSON.stringify(jobs) +
            "</script>",
        ),
        receipt: { contentType: "text/html" },
        companies: [],
      },
    ],
  });
  ingest.settle(run, 1);
  const { document, hash, employer, title } = employerResults(ingest, run)
    .employers[0];
  const call = (command: unknown = { action: "view" }, changes: object = {}) =>
    employerApproach(
      ingest,
      approachCommand.parse({
        op: "approach",
        run,
        version,
        document,
        hash,
        employer,
        title,
        command,
        ...changes,
      }),
    );
  const learn = () => templateLearning(ingest, version, { action: "view" });
  return { ingest, version, call, learn };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it("pins the exact reviewed posting, rejects spoofed receipts and requires fresh approval after edits", () => {
  const { call, learn } = setup();
  for (const changes of [
    { version: 2 },
    { run: 2 },
    { document: 2 },
    { hash: "0".repeat(64) },
    { title: "Other" },
    { origin: "live" },
  ])
    expect(() => call(draft, changes)).toThrow();
  for (const command of [
    { ...draft, reviewed: false },
    { ...draft, quote: "Invented" },
    { ...draft, offer: "mail@example.org" },
    { action: "send" },
  ])
    expect(() => call(command)).toThrow();
  expect(call().base.offer).toContain("free placement");
  const saved = call(draft);
  expect(saved.draft?.evidence.excerpt).toBe(passage);
  expect(saved.draft?.body).toContain("“" + passage + "”");
  expect(saved.draft?.body).toContain(draft.offer);
  expect(call(undefined, { employer: "Contoso" }).draft).toBeUndefined();
  expect(() => call({ ...send, previous: saved.id })).toThrow(/Approve/);
  expect(() => call({ ...observe, previous: saved.id })).toThrow(/manual send/);
  expect(() => call({ action: "approve", previous: saved.id })).toThrow(
    /company number/,
  );
  const approved = call({ action: "approve", previous: saved.id, number });
  expect(approved.draft?.body).toBe(saved.draft?.body);
  expect(() =>
    call({ ...send, previous: approved.id, sent: "2001-01-01" }),
  ).toThrow(/date/);
  const edited = call({
    ...draft,
    previous: approved.id,
    template: approved.draft?.template,
    offer: "An edited offer.",
  });
  expect(edited.draft?.approved).toBeUndefined();
  expect(() => call({ ...send, previous: approved.id })).toThrow(/changed/);
  expect(() => call({ ...send, previous: edited.id })).toThrow(/Approve/);
  expect(learn().evidence).toEqual([]);
  expect(edited.newRevision).toBe(true);
  const revised = call({ action: "approve", previous: edited.id, number });
  const sent = call({ ...send, previous: revised.id });
  call({ ...observe, previous: sent.id });
  const { templates, evidence } = learn();
  expect(templates.map((t) => t.body)).toEqual([
    draft.offer,
    "An edited offer.",
  ]);
  expect(evidence[0].template).toBe(templates[1].id);
});

it("joins real-path manual observations to the original template and honors later stops", () => {
  const { call, learn, ingest, version } = setup();
  const saved = call(draft);
  const approved = call({ action: "approve", previous: saved.id, number });
  expect(() =>
    call({ ...send, previous: approved.id, manual: false }),
  ).toThrow();
  const sent = call({ ...send, previous: approved.id });
  expect(learn().attempts).toBe(0);
  expect(() => call({ ...draft, previous: sent.id })).toThrow(/already sent/);
  expect(() =>
    call({ ...observe, previous: sent.id, observed: "2099-01-01" }),
  ).toThrow(/date/);
  vi.useFakeTimers({ now: Date.now() + 10 * 86400000 });
  const reply = call({ ...observe, previous: sent.id });
  expect(reply.draft?.evidence.excerpt).toBe(passage);
  expect(learn()).toMatchObject({
    qualified: 1,
    attempts: 1,
    evidence: [
      {
        reference: sent.draft?.reference,
        template: approved.draft?.template,
        number,
        manual: true,
      },
    ],
  });
  const prior = learn().evidence[0];
  templateLearning(ingest, version, {
    action: "record",
    template: prior.template,
    number,
    reference: prior.reference,
    manual: true,
    previous: prior.id,
    sent: today,
    observed: today,
    outcome: "optOut",
  });
  expect(call().observation?.outcome).toBe("optOut");
  expect(() =>
    call({ ...observe, previous: reply.id, priorOutcome: prior.id }),
  ).toThrow(/changed/);
  expect(learn().qualified).toBe(0);
});

it("allows a late record of an approved send before expiry, not a new send after expiry", () => {
  const { call, learn } = setup();
  const approved = call({
    action: "approve",
    previous: call(draft).id,
    number,
  });
  const later = new Date(Date.now() + 10 * 86400000);
  vi.useFakeTimers({ now: later });
  expect(call()).toMatchObject({ blocked: true, canLogPastSend: true });
  expect(() =>
    call({
      ...send,
      previous: approved.id,
      sent: later.toISOString().slice(0, 10),
    }),
  ).toThrow(/on hold/);
  const logged = call({ ...send, previous: approved.id });
  call({
    ...observe,
    previous: logged.id,
    observed: later.toISOString().slice(0, 10),
  });
  expect(learn().attempts).toBe(1);
});

it("requires a pre-expiry UTC time when a posting expired mid-day", () => {
  const sent = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const { call } = setup(false, passage, sent + "T12:00:00Z");
  const approved = call({
    action: "approve",
    previous: call(draft).id,
    number,
  });
  vi.useFakeTimers({ now: Date.parse(sent + "T15:00:00Z") });
  const log = { ...send, previous: approved.id, sent };
  expect(() => call(log)).toThrow(/actual send time/);
  expect(() => call({ ...log, time: "12:00:00" })).toThrow(/on hold/);
  expect(() => call({ ...log, time: "14:00:00" })).toThrow(/on hold/);
  call({ ...log, time: "11:59:59" });
  expect(call().draft).toMatchObject({ sent, time: "11:59:59" });
});

it("reserves a company and template for a logged send before its first reply", () => {
  const { call, ingest, version, learn } = setup();
  const first = call({ action: "approve", previous: call(draft).id, number });
  const template = first.draft!.template!;
  const other = { employer: "Contoso" };
  const second = call(
    {
      action: "approve",
      previous: call({ ...draft, template }, other).id,
      number,
    },
    other,
  );
  const sent = call({ ...send, previous: first.id });
  expect(() => call({ ...send, previous: second.id }, other)).toThrow(
    /existing thread/,
  );
  const edited = call({ ...draft, template, previous: second.id }, other);
  expect(() =>
    call({ action: "approve", previous: edited.id, number }, other),
  ).toThrow(/thread/);
  expect(() =>
    templateLearning(ingest, version, {
      action: "record",
      number,
      template,
      reference: "other",
      manual: true,
      sent: today,
      observed: today,
      outcome: "example",
    }),
  ).toThrow(/latest observation/);
  expect(learn().attempts).toBe(0);
  call({ ...observe, previous: sent.id });
  expect(learn().attempts).toBe(1);
});

it("keeps fixture approvals, sends and replies entirely outside learning", () => {
  const { call, learn } = setup(true);
  const saved = call(draft);
  const approved = call({ action: "approve", previous: saved.id });
  const sent = call({ ...send, previous: approved.id });
  call({ ...observe, previous: sent.id });
  expect(call().observation?.outcome).toBe("example");
  expect(learn()).toMatchObject({
    templates: [],
    evidence: [],
    attempts: 0,
    proposal: null,
  });
});

it("does not promote an agency hold or let a suppression pass the approval gate", () => {
  expect(() => setup(false, passage + " No agencies.").call(draft)).toThrow(
    /hold/,
  );
  const { call, ingest, version } = setup();
  const saved = call(draft);
  const approved = call({ action: "approve", previous: saved.id, number });
  templateLearning(ingest, version, {
    action: "record",
    template: approved.draft!.template!,
    number,
    reference: "other",
    manual: true,
    sent: today,
    observed: today,
    outcome: "agency",
  });
  expect(() => call({ ...send, previous: approved.id })).toThrow(/hold/);
  const second = call(
    { ...draft, template: approved.draft?.template },
    { employer: "Contoso" },
  );
  expect(() =>
    call(
      { action: "approve", previous: second.id, number },
      { employer: "Contoso" },
    ),
  ).toThrow(/suppression/);
});
