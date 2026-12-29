export type Crumb = { node: string; run?: string };

// Each child selection belongs to its exact parent item or loop pass.
export function changePart(
  trail: Crumb[],
  index: number,
  run: string,
): Crumb[] {
  return trail.map((part, i) => {
    if (i < index) return part;
    return i === index ? { node: part.node, run } : { node: part.node };
  });
}

export function recordedPart(
  options: string[],
  selected: string | undefined,
  loop: boolean,
) {
  if (selected && options.includes(selected)) return selected;
  return loop ? options.at(-1) : options[0];
}

// Both built-in company splitters key items by account ID. A missing key
// suppresses all handoffs instead of restoring the market-wide view.
export function companyPart(
  parent: string | null | undefined,
  type: string | undefined,
  chosen: string | undefined,
) {
  if (type !== "company" && type !== "outreach") return parent;
  return chosen?.startsWith("item:") ? chosen.slice(5) || null : null;
}
