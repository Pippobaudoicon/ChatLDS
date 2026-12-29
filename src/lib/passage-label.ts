/**
 * What the thin "Come, Follow Me" tab can show of a week's passage, longest first: the whole of it, then its
 * first books and how many are left ("Matteo 21–23 +3"), then the same with "Joseph Smith" shortened.
 */
export function passageLabels(passage: string): string[] {
  const books: string[] = [];
  for (const part of passage.split("; ")) {
    if (/^[\d\s:,–-]+$/.test(part)) books[books.length - 1] += `; ${part}`; // "13" after "Luke 8" is still Luke
    else books.push(part);
  }
  const labels = books.map((_, left) => books.slice(0, books.length - left).join("; ") + (left ? ` +${left}` : ""));
  return [...labels, ...labels.map((label) => label.replace(/^Jos\S+ Smith\s*[–—]\s*/, "JS–"))];
}
