import { expect, it, vi } from "vitest";
import { initial, definition, classify, card } from "../lib/contracts";
import { header, readCSV, search } from "../lib/source";
const file =
  header + "\nExample,GB,SC123456,05101,active,record,2020-01-01T00:00:00Z";
it("rejects bypass, cycles, unsupported revisions, missing permissions and dangling steps", () => {
  const edits: ((c: ReturnType<typeof initial>["card"]) => unknown)[] = [
    (c: ReturnType<typeof initial>["card"]) =>
      (c.nodes[1].exits.pass = "commit"),
    (c) => (c.nodes[1].exits.pass = "market"),
    (c) => c.tools.pop(),
    (c) => c.nodes.push(c.nodes[0]),
    (c) => (c.nodes[0].exits.fail = "market"),
  ];
  for (const edit of edits) {
    const d = initial();
    d.market.sic = ["05101"];
    expect(definition.safeParse(d).success).toBe(true);
    edit(d.card);
    expect(definition.safeParse(d).success).toBe(false);
  }
  expect(
    card.safeParse({ ...initial().card, limits: { paidCalls: 1 } }).success,
  ).toBe(false);
});
it("maps an unambiguous alias, rejects ambiguity and preserves the original", () => {
  const d = initial();
  d.market.sic = ["05101"];
  const data = readCSV(
    file.replace("registration_number", "company_number"),
    d.market,
  );
  expect(classify(data.rows[0], d, () => ({}))).toMatchObject({
    key: "GB:SC123456",
    decision: "new",
  });
  expect(data.original[0].company_number).toBe("SC123456");
  expect(() =>
    readCSV(
      file
        .replace("registration_number", "registration_number,company_number")
        .replace("SC123456", "SC123456,00000001"),
      d.market,
    ),
  ).toThrow(/Two/);
});
it("denies external reads without grants, retries transient failures and validates responses", async () => {
  vi.stubEnv("COMPANIES_HOUSE_KEY", "fictional");
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response("", { status: 503, headers: { "retry-after": "0" } }),
    )
    .mockResolvedValueOnce(Response.json({ hits: 0 }))
    .mockResolvedValueOnce(Response.json({ bad: true }));
  vi.stubGlobal("fetch", fetch);
  const read = (allowed: boolean) =>
    search(initial().market, "64191", 0, 25, 3, allowed);
  try {
    await expect(read(false)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    expect((await read(true)).attempt).toBe(2);
    await expect(read(true)).rejects.toThrow(/schema/);
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});
