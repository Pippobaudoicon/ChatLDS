/**
 * Unique inline citation indices in an answer, sorted ascending.
 * Recognized formats: `[1]`, `[12]`, `[Source 1]` (case-insensitive).
 */
export function extractCitationMarkers(answerText: string): number[] {
  const indices = Array.from(
    answerText.matchAll(/\[(?:source\s+)?(\d+)\]/gi),
    (m) => Number(m[1])
  ).filter((n) => n > 0);
  return [...new Set(indices)].sort((a, b) => a - b);
}

/**
 * Sources in display order: the ones the answer cites first, then the rest.
 * `index` is the source's place in the full list, so `[n]` and the card number
 * stay the same. No marker in range = nothing cited: all sources, `cited` 0.
 */
export function splitCitedSources<T>(chunks: T[], answerText: string) {
  const entries = chunks.map((chunk, index) => ({ chunk, index }));
  const cited = new Set(extractCitationMarkers(answerText));
  const first = entries.filter((e) => cited.has(e.index + 1));
  if (first.length === 0) return { ordered: entries, cited: 0 };
  return { ordered: [...first, ...entries.filter((e) => !cited.has(e.index + 1))], cited: first.length };
}
