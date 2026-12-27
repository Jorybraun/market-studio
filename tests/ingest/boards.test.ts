import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { BoardStore, boardCommand } from "../../lib/ingest/board-store";
import { postings } from "../../lib/ingest/boards";
import * as net from "../../lib/ingest/net";
import { Ingest } from "../../lib/ingest/store";
import {
  boards,
  boardKey,
  boardUrl,
  type Board,
} from "../../lib/registry/employers";
import { Store } from "../../lib/store";
import { boardChecks, boardDecision } from "../../lib/research/buyer-checks";

const board: Board = {
  employer: "Example",
  provider: "Ashby",
  slug: "example",
};
const key = boardKey(board);
const job = {
  id: "a",
  title: "Deployment Specialist",
  location: "London",
  team: "Engineering",
  isListed: true,
  publishedAt: "2025-01-03T10:00:00Z",
  jobUrl: "https://jobs.ashbyhq.com/example/a",
  descriptionPlain:
    "🚀 Team\nYou work directly with customer users. You write production code. You own the production deployment.",
};
const bytes = (body: unknown) => Buffer.from(JSON.stringify(body));
let store: BoardStore;
let response: net.Reply;
function feed(jobs: unknown[], status = 200) {
  response = {
    status,
    body: bytes({ jobs }),
    url: boardUrl(board),
    headers: {},
    hops: [],
  };
  return store.poll(board, boardUrl(board));
}
beforeEach(() => {
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "");
  vi.spyOn(net, "read").mockImplementation(async () => response);
  store = new BoardStore(new Ingest(new Store(":memory:")).s);
});
afterEach(() => {
  store.s.db.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it("accepts only named public boards and disables reads in fixture mode", async () => {
  expect(
    boardCommand.safeParse({ op: "boardPoll", key: "https://example.test" })
      .success,
  ).toBe(false);
  await expect(store.poll(board, "")).rejects.toThrow();
  await expect(
    store.poll(board, boardUrl({ ...board, slug: "another" })),
  ).rejects.toThrow();
  vi.stubEnv("STUDIO_FIXTURE_ORIGIN", "http://127.0.0.1:4197");
  await expect(store.poll(board, boardUrl(board))).rejects.toThrow();
  expect(net.read).not.toHaveBeenCalled();
});

it("leads with current investigation evidence and demotes it after a failed read", async () => {
  const target = boards[1];
  const url = boardUrl(target);
  response = {
    status: 200,
    headers: {},
    hops: [],
    url,
    body: bytes({
      jobs: [
        { ...job, jobUrl: "https://jobs.ashbyhq.com/" + target.slug + "/a" },
      ],
    }),
  };
  await store.poll(target, url);
  expect(store.index()[0]).toMatchObject({
    key: boardKey(target),
    decision: "investigate",
    post: { title: job.title },
  });
  response.status = 500;
  await store.poll(target, url);
  expect(store.index().find((b) => b.key === boardKey(target))).toMatchObject({
    decision: "hold",
    reason: "Latest read incomplete",
  });
});

it("captures complete snapshots only; a recovery compares with the last good read", async () => {
  const first = await feed([job]);
  expect(first).toMatchObject({ coverage: "complete", url: boardUrl(board) });
  expect(store.open(key).packet?.events[0]).toMatchObject({
    change: "new",
    eventAt: "2025-01-03T10:00:00.000Z",
  });
  await feed([job]);
  expect(store.open(key).packet?.events).toEqual([]);
  expect((await feed([], 403)).coverage).toBe("denied");
  expect((await feed([], 500)).coverage).toBe("failed");
  expect((await feed([], 206)).coverage).toBe("partial");
  expect((await feed([job, job])).coverage).toBe("partial");
  expect(
    (await feed([{ ...job, jobUrl: "https://example.test/" }])).coverage,
  ).toBe("partial");
  expect(store.open(key).hold).toContain("unavailable");
  expect(store.open(key).basis?.id).toBe(2);
  await feed([{ ...job, location: "Bristol" }]);
  expect(store.open(key).packet?.events[0]).toMatchObject({
    change: "changed",
    before: { location: "London" },
    eventAt: null,
  });
  await feed([]);
  expect(store.open(key).packet?.events[0]).toMatchObject({
    change: "withdrawn",
    role: { location: "Bristol" },
    eventAt: null,
  });
  expect(store.open(key, first.id).packet?.roles[0].location).toBe("London");
  expect(store.open(key, first.id).hold).toMatch(/Historical/);
  expect(() => store.s.db.exec("delete from board_receipts")).toThrow(
    "Immutable",
  );
  await feed([job]);
  expect(store.open(key).packet?.events[0].change).toBe("new");
});

it("replays reviews once and invalidates the old basis when agency evidence changes", async () => {
  const first = await feed([job]);
  const input = {
    op: "boardReview",
    key,
    role: job.id,
    poll: first.id,
    previous: 0,
    decision: "investigate",
    note: "Identify team ownership",
  } as const;
  const checks = (poll?: number) => {
    const data = store.open(key, poll);
    return boardChecks(
      data,
      data.packet!.screen.roles.find((r) => r.id === job.id)!,
    );
  };
  expect(store.review(input).status).toBe(200);
  expect(store.review({ ...input, previous: 1 }).status).toBe(200);
  expect(checks().next).toMatch(/owns this hire/);
  await feed([job]);
  expect(checks()).toMatchObject({ changed: false, prior: { poll: first.id } });
  const changed = await feed([
    { ...job, descriptionPlain: job.descriptionPlain + " No agencies." },
  ]);
  expect(checks()).toMatchObject({
    changed: true,
    prior: { poll: first.id },
    next: expect.stringMatching(/Stop on every channel/),
  });
  expect(boardDecision("investigate", checks().prior, changed.hash)).toBe(
    "hold",
  );
  expect(checks(first.id).next).toMatch(/current, complete/);
  expect(store.review({ ...input, previous: 1 }).status).toBe(409);
  expect(store.open(key).reviews).toHaveLength(0);
  expect(store.open(key, first.id).reviews).toHaveLength(1);
  expect(store.review({ ...input, poll: changed.id }).status).toBe(200);
  expect(checks().next).toMatch(/Stop on every channel/);
  expect(checks().prior).toBeUndefined();
});

it("features the remaining investigation when the first role is held", async () => {
  const target = boards[1];
  const url = boardUrl(target);
  const jobs = ["a", "b"].map((id) => ({
    ...job,
    id,
    jobUrl: "https://jobs.ashbyhq.com/" + target.slug + "/" + id,
  }));
  response = { status: 200, headers: {}, hops: [], url, body: bytes({ jobs }) };
  const poll = await store.poll(target, url);
  expect(store.index()[0].post?.id).toBe("a");
  store.review({
    op: "boardReview",
    key: boardKey(target),
    poll: poll.id,
    role: "a",
    decision: "hold",
    note: "Check team",
    previous: 0,
  });
  expect(store.index()[0]).toMatchObject({
    decision: "investigate",
    post: { id: "b" },
  });
});

it("stops both roles when a repeated agency notice has a single citation", async () => {
  const first = {
    ...job,
    descriptionPlain: job.descriptionPlain + " No agencies.",
  };
  await feed([
    first,
    { ...first, id: "b", jobUrl: "https://jobs.ashbyhq.com/example/b" },
  ]);
  const data = store.open(key);
  expect(data.packet!.screen.agency).toHaveLength(1);
  for (const role of data.packet!.screen.roles)
    expect(boardChecks(data, role).next).toContain("Stop on every channel");
});

it("keeps human stops across reads but never applies them to another role", async () => {
  const poll = await feed([job]);
  store.review({
    op: "boardReview",
    key,
    role: job.id,
    poll: poll.id,
    previous: 0,
    decision: "reject",
    note: "Closed",
  });
  await feed([
    job,
    { ...job, id: "b", jobUrl: "https://jobs.ashbyhq.com/example/b" },
  ]);
  const data = store.open(key);
  const [a, b] = data.packet!.screen.roles.map((r) => boardChecks(data, r));
  expect(a.next).toMatch(/Rejected/);
  expect(boardDecision("investigate", a.prior, data.receipt.hash)).toBe(
    "reject",
  );
  expect(b.prior).toBeUndefined();
  expect(b.next).toMatch(/owns this hire/);
});

it("keeps citations bound to one posting and never promotes titles, skills or denials", async () => {
  const other = (
    id: string,
    descriptionPlain: string,
    title = "Forward deployed engineer",
  ) => ({
    ...job,
    id,
    title,
    jobUrl: "https://jobs.ashbyhq.com/example/" + id,
    descriptionPlain,
  });
  await feed([
    job,
    other(
      "b",
      "Experience writing production code. Ability to work with customers.",
    ),
    other("c", job.descriptionPlain + " You will not write code."),
    other("d", "Manage payroll.", "Finance Manager"),
    other("e", job.descriptionPlain + " Our team is based in New York."),
    other("f", "You work with customers."),
    other("g", "You own the production rollout. You write code."),
  ]);
  const packet = store.open(key).packet!;
  expect(packet.account).toMatchObject({
    key,
    identity: "review",
    registryId: null,
  });
  const roles = new Map(packet.screen.roles.map((r) => [r.id, r]));
  expect(roles.get("a")).toMatchObject({ count: 3, decision: "investigate" });
  for (const c of roles.get("a")!.checks) {
    const { locator, excerpt } = c.support!;
    expect(
      Array.from(job.descriptionPlain)
        .slice(locator.start, locator.end)
        .join(""),
    ).toBe(excerpt);
  }
  expect(roles.get("b")).toMatchObject({ decision: "hold", count: 0 });
  expect(roles.get("c")?.decision).toBe("hold");
  expect(roles.get("c")?.checks[1].conflict?.excerpt).toMatch(/not write/);
  expect(roles.get("d")?.decision).toBe("reject");
  expect(roles.get("e")?.decision).toBe("hold");
  expect(roles.get("f")?.count).toBe(1);
  expect(roles.get("g")?.count).toBe(2);
});

it("cites a different role's agency policy and keeps original decisions after corrections", async () => {
  const poll = await feed([
    job,
    {
      ...job,
      id: "b",
      jobUrl: "https://jobs.ashbyhq.com/example/b",
      title: "Recruiter",
      descriptionPlain: "Reduce reliance on agencies.",
    },
  ]);
  const packet = store.open(key).packet!;
  expect(packet.screen.agency[0]).toMatchObject({
    role: "b",
    title: "Recruiter",
  });
  expect(packet.screen.roles[0].decision).toBe("hold");
  const input = {
    op: "boardReview",
    key,
    poll: poll.id,
    role: "a",
    previous: 0,
    decision: "hold",
    note: "Check access",
  } as const;
  // Review input in the app is restricted to configured board keys.
  expect(boardCommand.safeParse(input).success).toBe(false);
  expect(store.review(input).status).toBe(200);
  expect(store.review(input).status).toBe(409);
  expect(
    store.review({
      ...input,
      previous: 1,
      decision: "reject",
      note: "No approved route",
    }).status,
  ).toBe(200);
  expect(store.open(key).reviews.map((r) => r.decision)).toEqual([
    "hold",
    "reject",
  ]);
  expect(store.open(key).packet?.screen.roles[0].decision).toBe("hold");
  expect(store.source(board, poll.id, "a").text).toBe(job.descriptionPlain);
  vi.useFakeTimers();
  vi.setSystemTime(Date.now() + 8 * 86400000);
  expect(store.open(key).hold).toContain("seven days");
});

it("distinguishes whole qualifications sections from responsibilities", async () => {
  await feed([
    {
      ...job,
      descriptionPlain:
        "Qualifications:\n- STEM degree\n- Work with users\n- Run production services\n- Write code\nResponsibilities:\nWork with customers.",
    },
  ]);
  expect(store.open(key).packet?.screen.roles[0].count).toBe(1);
});

it("does not credit a coach for software their customers write", async () => {
  await feed([
    {
      ...job,
      descriptionPlain:
        "Work with customers. Coach customers as they write code. Own the live deployment.",
    },
  ]);
  expect(store.open(key).packet?.screen.roles[0].checks[1].support).toBeNull();
});

it("holds UK jobs with a US office requirement", async () => {
  await feed([
    { ...job, descriptionPlain: job.descriptionPlain + " Based in New York." },
  ]);
  expect(store.open(key).packet?.screen.roles[0].decision).toBe("hold");
});

it("preserves emphasis in a not-only construction", async () => {
  await feed([
    {
      ...job,
      descriptionPlain:
        "You not only write production code but also mentor teammates.",
    },
  ]);
  expect(store.open(key).packet?.screen.roles[0].checks[1]).toMatchObject({
    support: { excerpt: expect.stringContaining("not only") },
    conflict: null,
  });
});

it("binds a denial to the duty after the contrast", async () => {
  await feed([
    {
      ...job,
      descriptionPlain:
        "Work with customers, but do not write code. Own production systems.",
    },
  ]);
  const role = store.open(key).packet!.screen.roles[0];
  expect(role.checks[0].support).not.toBeNull();
  expect(role.checks[1].conflict).not.toBeNull();
  expect(role.decision).toBe("hold");
});

it("does not read the pronoun us as a conflicting location", async () => {
  await feed([
    {
      ...job,
      descriptionPlain:
        job.descriptionPlain +
        " Work from home in the UK or join us in London.",
    },
  ]);
  expect(store.open(key).packet?.screen.roles[0].decision).toBe("investigate");
});

it("resumes duty checks at an activity heading", async () => {
  await feed([
    {
      ...job,
      descriptionPlain:
        "Qualifications:\nDegree\nWhat you’ll be doing:\n" +
        job.descriptionPlain,
    },
  ]);
  expect(store.open(key).packet?.screen.roles[0].count).toBe(3);
});

it.each(["Meet with customers.", "Engage directly with customers."])(
  "recognizes direct user work: %s",
  async (descriptionPlain) => {
    await feed([{ ...job, descriptionPlain }]);
    expect(
      store.open(key).packet?.screen.roles[0].checks[0].support,
    ).not.toBeNull();
  },
);

it("does not treat customer experience as a qualification", async () => {
  await feed([
    {
      ...job,
      descriptionPlain: "Build software that improves the customer experience.",
    },
  ]);
  expect(
    store.open(key).packet?.screen.roles[0].checks[1].support,
  ).not.toBeNull();
});

it("Match US as a location following an attendance phrase", async () => {
  await feed([
    {
      ...job,
      descriptionPlain: job.descriptionPlain + " " + "Based in the us.",
    },
  ]);
  const role = store.open(key).packet!.screen.roles[0];
  expect(role.decision).toBe("hold");
});

it("Exclude internal customer teams from direct interaction evidence", async () => {
  await feed([
    {
      ...job,
      descriptionPlain: "Engage directly with our customer success team.",
    },
  ]);
  const role = store.open(key).packet!.screen.roles[0];
  expect(role.checks[0].support).toBeNull();
});

it("Identify experience requirements by their grammatical context", async () => {
  await feed([
    {
      ...job,
      descriptionPlain:
        "Prior client experience developing software is required.",
    },
  ]);
  const role = store.open(key).packet!.screen.roles[0];
  expect(role.checks[1].support).toBeNull();
});

it("Verify duties within clauses rather than across instructions", async () => {
  await feed([
    {
      ...job,
      descriptionPlain: "Write code, but also do not share credentials.",
    },
  ]);
  const role = store.open(key).packet!.screen.roles[0];
  expect(role.checks[1].support).not.toBeNull();
  expect(role.checks[1].conflict).toBeNull();
});

it("Recognize remote US-only location clauses without treating pronouns as places", async () => {
  await feed([
    {
      ...job,
      descriptionPlain:
        job.descriptionPlain + " " + "Work from anywhere in the US.",
    },
  ]);
  const role = store.open(key).packet!.screen.roles[0];
  expect(role.decision).toBe("hold");
});

it("Distinguish experience as a product outcome from prior work", async () => {
  await feed([
    {
      ...job,
      descriptionPlain:
        "Build software to improve the customer experience across our products.",
    },
  ]);
  const role = store.open(key).packet!.screen.roles[0];
  expect(role.checks[1].support).not.toBeNull();
});

it("Keep coordinated verbs with their object", async () => {
  await feed([
    { ...job, descriptionPlain: "Build and then deploy integrations." },
  ]);
  const role = store.open(key).packet!.screen.roles[0];
  expect(role.checks[1].support).not.toBeNull();
});

it("Match complete internal team nouns rather than prefixes", async () => {
  await feed([
    {
      ...job,
      descriptionPlain:
        "Work directly with customers supporting their rollout.",
    },
  ]);
  const role = store.open(key).packet!.screen.roles[0];
  expect(role.checks[0].support).not.toBeNull();
});

it("Attribute a location to the hire, not to colleagues elsewhere", async () => {
  await feed([
    {
      ...job,
      descriptionPlain:
        job.descriptionPlain + " Work from London with colleagues in the US.",
    },
  ]);
  expect(store.open(key).packet!.screen.roles[0].conflict).toBeFalsy();
});

it("Share an object only between coordinated verbs", async () => {
  await feed([
    {
      ...job,
      descriptionPlain:
        "Build customer relationships, then deploy integrations.",
    },
  ]);
  expect(store.open(key).packet!.screen.roles[0].checks[1].support).toBeNull();
});

it("Exclude customer services staff from direct user contact", async () => {
  await feed([
    { ...job, descriptionPlain: "Work directly with customer services staff." },
  ]);
  expect(store.open(key).packet!.screen.roles[0].checks[0].support).toBeNull();
});

it("Hold a UK role that requires work from a US customer site", async () => {
  await feed([
    {
      ...job,
      descriptionPlain:
        job.descriptionPlain + " Work from a customer site in New York.",
    },
  ]);
  expect(store.open(key).packet!.screen.roles[0].conflict).toBeTruthy();
});

it("Count customer staff who use the product as direct user contact", async () => {
  await feed([
    {
      ...job,
      descriptionPlain:
        "Work directly with customer staff who use our platform daily.",
    },
  ]);
  expect(
    store.open(key).packet!.screen.roles[0].checks[0].support,
  ).not.toBeNull();
});

it("Ignore the location of clients the hire serves remotely", async () => {
  await feed([
    {
      ...job,
      descriptionPlain:
        job.descriptionPlain + " Based in London, serving clients in New York.",
    },
  ]);
  expect(store.open(key).packet!.screen.roles[0].conflict).toBeFalsy();
});

it("checks Greenhouse totals and decodes escaped markup, and includes Lever list duties and notices", () => {
  const gh: Board = { ...board, provider: "Greenhouse" };
  const jobs = [
    {
      id: 4,
      title: "Engineer",
      location: { name: "UK" },
      absolute_url: "https://job-boards.greenhouse.io/example/jobs/4",
      content: "&lt;p&gt;Write code&lt;/p&gt;",
    },
  ];
  expect(postings(gh, bytes({ jobs, meta: { total: 1 } }))[0].text).toBe(
    "Write code",
  );
  expect(() => postings(gh, bytes({ jobs, meta: { total: 2 } }))).toThrow();
  const lever: Board = { ...board, provider: "Lever" };
  const data = [
    {
      id: "a",
      text: "Engineer",
      hostedUrl: "https://jobs.lever.co/example/a",
      categories: { location: "London" },
      descriptionPlain: "UK",
      lists: [{ text: "Duties", content: "<li>Write code</li>" }],
      additionalPlain: "No agencies.",
    },
  ];
  expect(postings(lever, bytes(data))[0].text).toBe(
    "UK\nDuties\nWrite code\nNo agencies.",
  );
});
