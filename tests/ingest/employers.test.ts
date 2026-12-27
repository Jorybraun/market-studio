import { expect, it } from "vitest";
import { marketPreset } from "../../lib/agents/source-planner/markets";
import { assessVacancy } from "../../lib/ingest/employers";
import { initialPlan, type SourceStatus } from "../../lib/ingest/plan";
import {
  boardLead,
  publishedJobs,
  type Vacancy,
} from "../../lib/ingest/vacancies";

const thesis = {
  ...marketPreset("pipey")!.thesis,
  icp: 'Employers requiring "customer systems"',
};
const observed = "2026-06-15T12:00:00Z";
const url = "https://careers.fictional.example/jobs/123";
const description =
  "Integrate customer systems including but not limited to APIs. Ship production services.";
const vacancy: Vacancy = {
  kind: "posting",
  url,
  employer: "Fictional",
  title: "Forward-Deployed Engineer – London",
  description,
  dated: "2026-06-14",
  location: "United Kingdom",
};
function screen(
  changes: Partial<typeof thesis> = {},
  job: Partial<Vacancy> = {},
  status: SourceStatus = "complete",
  now = Date.parse(observed),
  geography: "GB" | "any" = "GB",
) {
  return assessVacancy(
    {
      ...initialPlan().brief,
      geography,
      thesis: { ...thesis, ...changes },
      clues: ["customer", "production"],
      against: ["pre-sales demos"],
    },
    { ...vacancy, ...job },
    observed,
    status,
    now,
  );
}

it("screens the same posting against saved segment, ICP and exclusions", () => {
  expect(screen()).toMatchObject({
    decision: "investigate",
    reason: expect.stringMatching(/Title names London.*only United Kingdom/),
    excerpt: expect.stringContaining("Integrate customer systems"),
  });
  expect(
    screen({ icp: 'Employers requiring "production code"' }),
  ).toMatchObject({
    decision: "hold",
    reason: expect.stringMatching(
      /wording.*production code.*equivalent duties/,
    ),
    excerpt: expect.stringContaining("production services"),
  });
  expect(screen({ segment: "London solutions engineers" }).decision).toBe(
    "exclude",
  );
  expect(screen({ exclusions: 'Exclude "FDE" roles' }).reason).toMatch(
    /Excluded title/,
  );
  const seniorOnly = {
    exclusions:
      'Exclude "Senior Forward Deployed Engineer" and sales engineer roles',
  };
  expect(screen(seniorOnly).decision).toBe("investigate");
  expect(screen(seniorOnly, { title: "Senior FDE" }).decision).toBe("exclude");
  expect(screen(seniorOnly, { title: "Sales Engineer" }).reason).toMatch(
    /Excluded title/,
  );
  const code = { icp: "Employers requiring production code" };
  expect(
    screen(code, {
      description:
        "Create production reports for a customer. Provide interview code samples.",
    }).decision,
  ).toBe("hold");
  expect(
    screen(code, { description: "Ship production code for a customer." })
      .decision,
  ).toBe("investigate");
  expect(
    screen(
      { icp: "Employers requiring integration with customer systems" },
      {
        description:
          "Own integration with customer systems. Ship to production.",
      },
    ).decision,
  ).toBe("investigate");
  const repeated = {
    description:
      "Maintain production services and ship production code. Integrate customer systems.",
  };
  expect(screen(code, repeated).decision).toBe("investigate");
  expect(
    screen(
      { icp: "Employers requiring production code and customer systems" },
      repeated,
    ).decision,
  ).toBe("investigate");
  const alternatives = { segment: "London or Cambridge FDEs" };
  for (const location of ["London, GB", "Cambridge, GB"])
    expect(screen(alternatives, { title: "FDE", location }).decision).toBe(
      "investigate",
    );
  expect(screen(alternatives, { location: "Bristol, GB" }).decision).toBe(
    "hold",
  );
  for (const location of ["London, GB", "Manchester, GB", "Cambridge, GB"])
    expect(
      screen(
        { segment: "London, Manchester or Cambridge FDEs" },
        { title: "FDE", location },
      ).decision,
    ).toBe("investigate");
  const senior = { segment: "London employers hiring Senior FDEs" };
  expect(
    screen(senior, { title: "Senior FDE", location: "London, GB" }).decision,
  ).toBe("investigate");
  expect(screen(senior).decision).toBe("exclude");
  const cambridge = { segment: "Cambridge software employers hiring FDEs" };
  expect(screen(cambridge, { location: "London, GB" }).decision).toBe("hold");
  expect(
    screen(cambridge, { title: "FDE", location: "Cambridge, GB" }).decision,
  ).toBe("investigate");
  expect(screen({ segment: "Consulting firms" }).decision).toBe("hold");
  expect(
    screen({ icp: 'Healthcare employers requiring "customer systems"' })
      .decision,
  ).toBe("hold");
});

it("keeps the country requirement separate from a named place", () => {
  for (const location of [
    "Remote (outside UK)",
    "London (hybrid/Canada), GB",
    "Cambridge, MA\n- UK",
    "Cambridge, MA\r\n- (UK)",
    "Berlin, Germany — England",
    " ; (remote)\n",
    "Remote except UK",
    "London, Ontario, Canada / UK",
    "Outside London, UK",
    "Non-UK",
    "Remote excluding (UK)",
  ])
    expect(
      screen({ segment: "UK FDEs" }, { title: "FDE", location }).decision,
    ).toBe("hold");
  for (const location of [
    "Cambridge",
    "Cambridge, MA",
    "Cambridge, MA · London, GB",
    "Cambridge, New England",
  ])
    expect(
      screen({ segment: "Cambridge FDEs" }, { title: "FDE", location })
        .decision,
    ).toBe("hold");
  for (const location of [
    "Greater London UK",
    "London – UK",
    "London – (England)",
    "London – (UK)",
    "London (hybrid/remote), GB",
    "London (hybrid /\n remote), GB",
    "London, UK; \n Manchester, GB",
    "London, UK (on-site or remote)",
    "London (UK)",
    "London UK",
    "London (England)",
    "London (United Kingdom)",
  ])
    expect(screen({}, { title: "FDE", location }).decision).toBe("investigate");
  const segment = "Boston FDEs";
  const job = { title: "FDE", location: "Boston, United States" };
  expect(
    screen({ segment }, job, "complete", Date.parse(observed), "any").decision,
  ).toBe("investigate");
  expect(screen({ segment }, job).decision).toBe("hold");
});

it("requires UK evidence for each listed location", () => {
  expect(
    screen({}, { location: "Toronto, Canada – London, UK" }).decision,
  ).toBe("hold");
  const segment = "Cambridge FDEs";
  for (const separator of [
    " / ",
    "; ",
    " · ",
    " | ",
    " or ",
    " – ",
    " - ",
    "—",
    "\n",
  ]) {
    expect(
      screen(
        { segment },
        { title: "FDE", location: "Cambridge, MA" + separator + "London UK" },
      ).decision,
    ).toBe("hold");
    expect(
      screen(
        { segment },
        { title: "FDE", location: "Cambridge, GB" + separator + "London UK" },
      ).decision,
    ).toBe("investigate");
  }
});

it("does not mistake a London district for a foreign country", () => {
  expect(screen({}, { location: "Canada Water, London, GB" }).decision).toBe(
    "investigate",
  );
  expect(screen({}, { location: "London, Ontario, Canada, GB" }).decision).toBe(
    "hold",
  );
});

it("checks the city even inside a quoted title or a broader region", () => {
  expect(
    screen(
      { segment: '"London FDE"' },
      { title: "London FDE", location: "Bristol, GB" },
    ).decision,
  ).toBe("hold");
  expect(
    screen(
      { segment: '"London FDE"' },
      { title: "London FDE", location: "London, GB" },
    ).decision,
  ).toBe("investigate");
  const district = { segment: "City of London, London FDEs" };
  expect(
    screen(district, { location: "Westminster, London, GB" }).decision,
  ).toBe("hold");
  expect(screen(district, { location: "City of London, GB" }).decision).toBe(
    "investigate",
  );
  const regional = { segment: "London, England FDEs" };
  expect(screen(regional, { location: "Bristol, England" }).decision).toBe(
    "hold",
  );
  expect(screen(regional, { location: "London, England" }).decision).toBe(
    "investigate",
  );
});

it("keeps product names in ICP duties separate from explicit city requirements", () => {
  const segment = "UK FDEs";
  const qualified = {
    segment,
    icp: "Employers requiring integration with Oxford-based customer systems",
  };
  expect(
    screen(qualified, {
      location: "Oxford, GB",
      description: "Own integration with customer systems in production.",
    }).decision,
  ).toBe("hold");
  expect(
    screen(qualified, {
      location: "London, GB",
      description:
        "Own integration with Oxford-based customer systems in production.",
    }).decision,
  ).toBe("investigate");
  for (const duty of [
    '"Oxford Nanopore sequencing"',
    "Oxford Nanopore sequencing",
  ]) {
    const icp = "Employers requiring " + duty;
    expect(
      screen(
        { segment, icp },
        {
          location: "London, GB",
          description:
            "Use Oxford Nanopore sequencing for customer production workloads.",
        },
      ).decision,
    ).toBe("investigate");
    expect(
      screen(
        { segment, icp },
        {
          location: "Oxford, GB",
          description:
            "Use nanopore sequencing for customer production workloads.",
        },
      ).decision,
    ).toBe("hold");
  }
  for (const icp of [
    "Oxford employers requiring customer systems",
    "Oxford-based employers requiring customer systems",
    'Employers in Oxford requiring "customer systems"',
    "Employers based in Oxford requiring customer systems",
  ]) {
    expect(screen({ segment, icp }, { location: "London, GB" }).decision).toBe(
      "hold",
    );
    expect(screen({ segment, icp }, { location: "Oxford, GB" }).decision).toBe(
      "investigate",
    );
  }
});

it("does not promote uncertain, stale, negated or restricted evidence", () => {
  for (const changes of [
    {
      description:
        "Do not integrate customer systems. Build production services.",
    },
    {
      description:
        "You don’t need to integrate customer systems. Ship production services.",
    },
    {
      description:
        "We don't integrate customer systems. Ship production services.",
    },
    { description: description + " No agencies." },
    { description: description + " Pre-sales demos." },
    { description: "Integrate customer systems." },
    { dated: null },
    { dated: "2026-08-01" },
    { expires: "2026-06-14" },
    { location: "London, Ontario, Canada" },
    { location: "" },
    { location: "Bristol, GB" },
  ])
    expect(screen({}, changes).decision).toBe("hold");
  expect(screen({}, {}, "limited").decision).toBe("hold");
  expect(screen({}, {}, "complete", Date.parse("2026-06-23")).decision).toBe(
    "hold",
  );
});

it("preserves leads as provisional, even for matching titles", () => {
  for (const address of [
    url,
    "https://jobs.ashbyhq.com/fake/123/application",
    "https://job-boards.greenhouse.io/fictional/jobs/123",
    "https://jobs.lever.co/fictional/abc",
  ]) {
    const found = boardLead(
      address + "?utm_source=campaign",
      "London FDE",
      "search",
    );
    expect(found?.url).toBe(address);
    expect(screen({}, found).decision).toBe("hold");
  }
  expect(
    boardLead("https://notashby.example/tenant/123", "FDE", "link"),
  ).toBeUndefined();
  expect(boardLead("javascript:alert(1)", "FDE", "link")).toBeUndefined();
});

it("uses only bounded structured postings and cites the page rather than an embedded URL", () => {
  const posting = {
    "@type": "JobPosting",
    title: "FDE",
    hiringOrganization: { name: "Fictional" },
    datePosted: "2026-06-14",
    jobLocation: {
      address: { addressLocality: "London", addressCountry: { name: "GB" } },
    },
    description: "<p>" + description + "</p>",
    url: "https://other.example",
  };
  const graph = {
    "@graph": [{}, { ...posting, hiringOrganization: null }, posting],
  };
  const body =
    '<script type="application/ld+json">{not json}</script><script type="application/ld+json">' +
    JSON.stringify(graph) +
    "</script>";
  expect(publishedJobs(body, url)).toMatchObject([
    {
      kind: "posting",
      employer: "Fictional",
      title: "FDE",
      description,
      location: "London, GB",
      url,
    },
  ]);
  const hybrid = {
    ...posting,
    jobLocation: { address: { addressLocality: "London, GB · (Hybrid)" } },
  };
  const [single] = publishedJobs(
    '<script type="application/ld+json">' +
      JSON.stringify(hybrid) +
      "</script>",
    url,
  );
  expect(screen({}, single).decision).toBe("investigate");
  const incomplete = {
    ...posting,
    jobLocation: [posting.jobLocation, { address: { postalCode: "02139" } }],
  };
  const [job] = publishedJobs(
    '<script type="application/ld+json">' +
      JSON.stringify(incomplete) +
      "</script>",
    url,
  );
  expect(job.location).toBe("London, GB · ");
  expect(screen({}, job).decision).toBe("hold");
  expect(publishedJobs(JSON.stringify(posting), url)).toEqual([]);
});
