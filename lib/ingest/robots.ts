// Fold only unreserved ASCII. Encoded separators stay distinct, and encoded
// '*' and '$' are literals even when they appear at the end of a rule.
function normal(value: string) {
  return value.replace(/%([\da-f]{2})|[^\x21-\x7e]/giu, (raw, hex?: string) => {
    if (!hex) return encodeURIComponent(raw);
    const char = String.fromCharCode(parseInt(hex, 16));
    return /[\w.~-]/.test(char) ? char : raw.toUpperCase();
  });
}
function literals(value: string) {
  return value.replaceAll("%2A", "*").replaceAll("%24", "$");
}
type Rule = {
  allow: boolean;
  length: number;
  anchored: boolean;
  parts: string[];
};
function glob({ anchored, parts }: Rule, path: string) {
  if (!path.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (let i = 1; i < parts.length; i++) {
    if (anchored && i === parts.length - 1)
      return path.length - parts[i].length >= at && path.endsWith(parts[i]);
    const found = path.indexOf(parts[i], at);
    if (found < 0) return false;
    at = found + parts[i].length;
  }
  return !anchored || at === path.length;
}
export function robots(text: string, agent: string) {
  if (Buffer.byteLength(text) > 512000)
    return { delay: 0, allows: (_path: string) => false };
  const groups: {
    agents: string[];
    rules: Rule[];
    delay?: number;
  }[] = [];
  let open = false;
  for (const line of text.split(/\r\n|\r|\n/)) {
    const field = line.split("#", 1)[0];
    const colon = field.indexOf(":");
    if (colon < 0) continue;
    const key = field.slice(0, colon).trim().toLowerCase();
    const value = field.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (!open) groups.push({ agents: [], rules: [] });
      groups.at(-1)!.agents.push(value.toLowerCase());
      open = true;
      continue;
    }
    const group = groups.at(-1);
    if (!group || !["allow", "disallow", "crawl-delay"].includes(key)) continue;
    open = false;
    if (key === "crawl-delay") {
      if (Number(value) >= 0)
        group.delay = Math.max(group.delay ?? 0, Number(value));
    } else if (value) {
      const pattern = normal(value);
      const anchored = pattern.endsWith("$");
      const body = anchored ? pattern.slice(0, -1) : pattern;
      group.rules.push({
        allow: key === "allow",
        length: pattern.length,
        anchored,
        parts: body.split("*").map(literals),
      });
    }
  }
  const own = groups.filter((g) => g.agents.includes(agent.toLowerCase()));
  const chosen = own.length
    ? own
    : groups.filter((g) => g.agents.includes("*"));
  const rules = chosen
    .flatMap((g) => g.rules)
    .sort((a, b) => b.length - a.length || Number(b.allow) - Number(a.allow));
  return {
    delay: Math.max(0, ...chosen.map((g) => g.delay ?? 0)),
    allows(path: string) {
      const target = literals(normal(path));
      return rules.find((rule) => glob(rule, target))?.allow ?? true;
    },
  };
}
