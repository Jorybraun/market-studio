import { classify, type Definition, type Result } from "./contracts";

export const included = (r: Result) =>
  ["new", "updated", "unchanged"].includes(r.decision);

export function membership<T extends Result>(previous: T[], records: T[]) {
  const before = new Map(previous.filter(included).map((r) => [r.key, r])),
    after = new Map(records.filter(included).map((r) => [r.key, r]));
  return [
    ...Array.from(after.values(), (row) => ({
      row,
      label: !before.has(row.key)
        ? "Joined"
        : before.get(row.key)?.business !== row.business ||
            before.get(row.key)?.reason !== row.reason
          ? "Changed"
          : "Retained",
    })),
    ...previous
      .filter((r) => included(r) && !after.has(r.key))
      .map((row) => ({ row, label: "Left view" })),
  ];
}

export function testIndustry(
  config: Definition,
  input: Result[],
  code: string,
  cutoff = Date.now(),
) {
  const candidate = { ...config, market: { ...config.market, sic: [code] } };
  const seen = new Map<string, string>();
  const before = input.map((r, index) => ({ ...r, index }));
  const after = before.map(({ row, index }) => {
    const result = classify(
      row,
      candidate,
      (key) => ({ seen: seen.get(key) }),
      cutoff,
    );
    if (included(result)) seen.set(result.key, result.business);
    return { ...result, index };
  });
  const original = new Map(before.filter(included).map((r) => [r.key, r]));
  const changes = membership(before, after).map(({ row, label }) => ({
    label,
    company: row.row.company_name,
    key: row.key,
    source: row.row.source_ref,
    from: (original.get(row.key) ?? before[row.index]).reason,
    to: after[row.index].reason,
  }));
  const review = after.filter((r) => r.decision === "unresolved");
  return {
    changes,
    review,
    before: before.filter(included).length,
    after: seen.size,
  };
}
