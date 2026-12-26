import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi } from "vitest";
import { Registry, aliasKey, type Link } from "../../lib/registry";
import { Store } from "../../lib/store";
import { fixture, start, later } from "./fixture";

it("registry_retry_padded_number", () => {
  const dir = mkdtempSync(join(tmpdir(), "registry-"));
  const path = join(dir, "fixture.db");
  const { run, document, registry } = fixture(path);
  document("01234567", "Alder Search 01234567");
  document("01234567", "Company number 1234567", "web");
  const original = registry.capture(run);
  expect(original.accounts).toHaveLength(1);
  expect(original.observations).toHaveLength(2);
  expect(original.reviews).toHaveLength(1);
  expect(original.accounts[0].observations).toHaveLength(1);
  const db = new Store(path);
  try {
    const restart = new Registry(db);
    expect(restart.capture(run)).toEqual(original);
    expect(db.one("select total_changes() count")).toEqual({ count: 0 });
    expect(original.reviews[0].observation.company.excerpt).toContain(
      "1234567",
    );
    expect(original.reviews[0].candidates[0].accountId).toBe("GB:01234567");
  } finally {
    db.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("allows review by company name when the register omits its number", () => {
  const { run, document, registry } = fixture();
  document("01234567", "Alder Search 01234567");
  document("SC123456", "Birch Search SC123456", "registry1", run, {
    name: "Birch Search",
  });
  document(null, "Alder Search");
  const { accounts, reviews } = registry.capture(run);
  const [review] = reviews;
  expect(review.reason).toBe("fuzzy");
  const link = (account: (typeof accounts)[number]) =>
    registry.decide({
      run,
      requestKey: "link-by-name",
      operator: "Reviewer",
      reason: "Corroborated name",
      observationId: review.id,
      action: "link",
      expectedRevision: review.revision,
      accountId: account.id,
      registerObservationId: account.observations[0].id,
    });
  expect(() => link(accounts[1])).toThrow(/Missing corroboration/);
  link(accounts[0]);
  expect(registry.asOf(run, start).accounts[0].observations[1]).toMatchObject({
    disposition: "linked",
    company: { name: "Alder Search", number: "" },
  });
});

it("review_stale_retry", () => {
  const { run, document, registry, changes } = fixture();
  document("01234567", "Alder Search 01234567");
  document(null, "Alder Search trades as Fir", "web");
  const original = registry.capture(run);
  const decision = {
    run,
    requestKey: "link",
    operator: "Reviewer",
    reason: "Corroborated name",
    observationId: original.reviews[0].id,
    action: "link" as const,
    expectedRevision: 1,
    accountId: original.accounts[0].id,
    registerObservationId: original.accounts[0].observations[0].id,
  };
  vi.setSystemTime(later);
  expect(() =>
    registry.decide({
      ...decision,
      registerObservationId: decision.observationId,
    }),
  ).toThrow(/matching register/);
  const approved = registry.decide(decision);
  const before = changes();
  expect(registry.decide(decision)).toEqual(approved);
  expect(() => registry.decide({ ...decision, requestKey: "other" })).toThrow(
    /stale/,
  );
  expect(() => registry.decide({ ...decision, reason: "another" })).toThrow(
    /conflict/,
  );
  expect(registry.asOf(run, start)).toEqual(original);
  expect(registry.asOf(run, later).accounts[0].observations).toHaveLength(2);
  expect(changes()).toEqual(before);
});

it("aliases_shared_host_abstains", () => {
  const { run, document, registry, store, changes } = fixture();
  document("01234567", "Alder Search 01234567");
  document("SC123456", "Alder Search SC123456");
  const excerpt = "Alder Search trades as Fir at Shop.Shared.example";
  document(null, "🌲 " + excerpt, "web");
  const original = registry.capture(run);
  expect(original.links).toEqual([]);
  const row = original.reviews[0].observation;
  const link = {
    kind: "brand" as const,
    run,
    requestKey: "brand",
    operator: "Reviewer",
    reason: "Trading name",
    observationId: row.id,
    accountId: original.accounts[0].id,
    document: row.company.document,
    start: 2,
    excerpt,
    value: "Fir",
    validFrom: null,
    validTo: null,
  };
  expect(() => registry.approveLink(link)).toThrow(/Review subject/);
  vi.setSystemTime(later);
  registry.decide({
    run,
    requestKey: "resolution",
    operator: link.operator,
    reason: "Corroborated name",
    observationId: row.id,
    action: "link",
    expectedRevision: 1,
    accountId: link.accountId,
    registerObservationId: original.accounts[0].observations[0].id,
  });
  expect(() => registry.approveLink({ ...link, document: 1 })).toThrow(
    /Review subject/,
  );
  expect(() => registry.approveLink({ ...link, start: 3 })).toThrow(/passage/);
  store.db.exec(
    "create trigger crash after insert on registry_entries begin select raise(abort,'crash'); end",
  );
  expect(() => registry.approveLink(link)).toThrow(/crash/);
  store.db.exec("drop trigger crash");
  const approved = registry.approveLink(link);
  const count = changes();
  expect(registry.approveLink(link)).toEqual(approved);
  expect(registry.asOf(run, start).links).toHaveLength(0);
  expect(registry.asOf(run, later).links).toHaveLength(1);
  expect(changes()).toBe(count);
  const domain = {
    ...link,
    kind: "domain" as const,
    value: "Shop.Shared.example",
    requestKey: "domain",
  };
  expect(aliasKey(domain)).toBe("shop.shared.example");
  registry.approveLink(domain);
  expect(registry.asOf(run, later).links).toHaveLength(2);
  registry.decide({
    run,
    requestKey: "reopen",
    operator: link.operator,
    reason: "Uncertain",
    observationId: row.id,
    action: "hold",
    expectedRevision: 2,
  });
  expect(registry.asOf(run, later).links).toHaveLength(0);
});

it("registry_never_merges_parent_and_subsidiary", () => {
  const { run, document, registry } = fixture();
  const excerpt = "01234567 is a subsidiary of SC123456";
  document("01234567", excerpt);
  document("SC123456", "SC123456 is a subsidiary of 01234567");
  const initial = registry.capture(run);
  expect(initial.accounts).toHaveLength(2);
  expect(initial.links).toEqual([]);
  const [sub, parent] = initial.accounts;
  const link: Link = {
    kind: "subsidiary_of",
    run,
    requestKey: "sub",
    operator: "Reviewer",
    reason: "Verified",
    observationId: sub.observations[0].id,
    accountId: sub.id,
    targetId: parent.id,
    document: 1,
    start: 0,
    excerpt,
    validFrom: start,
    validTo: null,
  };
  expect(() =>
    registry.approveLink({ ...link, targetId: "GB:00000000" }),
  ).toThrow(/endpoints/);
  const first = registry.approveLink(link);
  const reverse: Link = {
    ...link,
    requestKey: "reverse",
    document: 2,
    observationId: parent.observations[0].id,
    accountId: parent.id,
    targetId: sub.id,
    validFrom: later,
    excerpt: "SC123456 is a subsidiary of 01234567",
  };
  expect(() => registry.approveLink(reverse)).toThrow(/cycle/);
  vi.setSystemTime(later);
  registry.approveLink({
    ...link,
    requestKey: "end",
    validTo: later,
    supersedes: first.id,
  });
  registry.approveLink(reverse);
  expect(registry.asOf(run, start).links.map((l) => l.value)).toEqual([link]);
  expect(registry.asOf(run, later).links.map((l) => l.value)).toEqual([
    reverse,
  ]);
  expect(registry.asOf(run, later).accounts).toHaveLength(2);
});

it("holds a register basis from a web source", () => {
  const { run, document, registry } = fixture();
  document("00000001", "00000001", "web", run, { basis: "register" });
  const result = registry.capture(run);
  expect(result.accounts).toEqual([]);
  expect(result.reviews[0].reason).toBe("conflict");
});

it("aliases_retains_lineage", () => {
  const { run, document, registry } = fixture();
  const excerpt = "Alder Search is also known as Fir";
  document("01234567", excerpt);
  document("01234567", excerpt);
  const { accounts } = registry.capture(run);
  for (const row of accounts[0].observations) {
    registry.approveLink({
      kind: "alias",
      run,
      operator: "Reviewer",
      requestKey: row.id,
      reason: "Cited name",
      observationId: row.id,
      accountId: accounts[0].id,
      document: row.company.document,
      start: 0,
      excerpt,
      value: "Fir",
      validFrom: null,
      validTo: null,
    });
  }
  const { links } = registry.asOf(run, start);
  expect(links.map((link) => link.value.document)).toEqual([1, 2]);
  expect(links[0].value.validFrom).toBeNull();
});

it("rejects review across runs or conflicting numbers without losing the task", () => {
  const { run, newRun, document, registry, changes } = fixture();
  const second = newRun();
  document("01234567", "Alder Search");
  document("SC123456", "SC123456", "web");
  document("SC123456", "Second company", "registry1", second);
  const first = registry.capture(run),
    other = registry.capture(second);
  const before = changes();
  const decision = {
    action: "link" as const,
    run,
    requestKey: "conflict",
    operator: "Reviewer",
    reason: "Check",
    expectedRevision: 1,
    observationId: first.reviews[0].id,
  };
  const link = (account: (typeof first.accounts)[number]) =>
    registry.decide({
      ...decision,
      accountId: account.id,
      registerObservationId: account.observations[0].id,
    });
  expect(() => link(other.accounts[0])).toThrow(/matching register/);
  expect(() => link(first.accounts[0])).toThrow(/Conflicting/);
  expect(changes()).toBe(before);
  expect(registry.asOf(run, start)).toEqual(first);
});
