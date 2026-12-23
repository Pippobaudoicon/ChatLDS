// The model cites a source by a code such as `k7m`, not by its number: with numbers it
// sometimes counted the sources as it used them ([1], [2], [3]…), so a citation opened the wrong
// one. A code cannot be counted, and reads as no word, number or verse. `createAnswerSources`
// turns codes into the [1], [2]… the clients open, before anything is sent or saved.

// No vowels: never a word. No l, 0 or 1: they look alike. The prompt's examples use 0, so
// they name no source.
const LETTERS = "bcdfghjkmnpqrstvwxz";
const DIGITS = "23456789";
// ponytail: 2888 different sources in one conversation, then codes repeat. By then the first
// ones have long left the history.
const COUNT = LETTERS.length * DIGITS.length * LETTERS.length;

/**
 * Gives each source of a conversation its code, by chunk id, in order of first appearance: the
 * same stored messages always give the same codes (prompt cache), with no duplicates.
 */
export function createSourceCodes(): (chunkId: string) => string {
  const codes = new Map<string, string>();
  return (chunkId) => {
    let code = codes.get(chunkId);
    if (!code) {
      const n = (codes.size * 1789 + 1000) % COUNT; // 1789 shares no factor with COUNT: every code once, neighbours far apart
      const rest = Math.floor(n / LETTERS.length);
      code = LETTERS[Math.floor(rest / DIGITS.length)] + DIGITS[rest % DIGITS.length] + LETTERS[n % LETTERS.length];
      codes.set(chunkId, code);
    }
    return code;
  };
}
