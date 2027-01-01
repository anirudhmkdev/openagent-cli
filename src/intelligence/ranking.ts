// Expand developer vocabulary locally. Exact identifiers retain more weight than concept matches.
const families = [
  "auth login signin authenticate authentication credential session",
  "payment checkout charge invoice billing refund",
  "database sql query persistence repository db",
  "exception failure crash error throw",
  "permission authorization authorize policy access guard",
  "test regression assertion spec verify verification",
  "timeout deadline duration expiry expiration expire expired",
  "cache memoize cached caching",
  "delete remove destroy",
  "colour color green red blue",
  "request response endpoint http fetch api",
  "retry repair recover",
  "isolation isolated sandbox bubblewrap bwrap",
  "token usage cost pricing price budget",
];
const concepts = new Map<string, string>();
for (const family of families)
  for (const word of family.split(" ")) concepts.set(word, family.split(" ")[0]!);
const stop = new Set(
  "the is do does did at by for to what can fix how add remove where when which project this from into change new should please find break if will with and or use using in why line file files are that code after before all our need has have it const let function return export import type string true false null".split(
    " ",
  ),
);
export function terms(text: string) {
  const words =
    text
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .match(/[a-z0-9]{2,}/g) ?? [];
  return new Set(
    words
      .filter((w) => !stop.has(w))
      .map((w) => (w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 4 ? w.replace(/(?<!s)s$/, "") : w)),
  );
}
export function keywords(text: string) {
  const result = new Map<string, number>();
  for (const word of terms(text)) {
    result.set(word, 1);
    const concept = concepts.get(word);
    if (concept) result.set(`~${concept}`, 0.28);
  }
  return result;
}
export function relevance(query: Map<string, number>, words: Map<string, number>) {
  let score = 0;
  for (const [key, value] of query) if (words.has(key)) score += value;
  return score;
}
