import {
  classify,
  initial,
  type Definition,
  type Market as Scope,
} from "../contracts";
import type { Market } from "./values";

export function legacyMarket(
  market: Market,
  mapping: Scope["mapping"]["id"] = "standard",
): Scope {
  return {
    source: "registry",
    jurisdiction: market.jurisdiction,
    sic: market.industries,
    statuses: [market.status],
    region: market.region,
    destination: market.name,
    mapping: { id: mapping, revision: 1 },
  };
}

export function classifyRow(
  row: Record<string, string>,
  market: Market,
  cutoff: string,
) {
  const definition: Definition = {
    ...initial(),
    name: market.name,
    market: legacyMarket(market),
  };
  return classify(row, definition, () => ({}), Date.parse(cutoff));
}
