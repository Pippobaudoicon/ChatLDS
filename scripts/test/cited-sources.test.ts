/** Run: `pnpm run test:cited-sources` — cited sources first, original numbers kept. */
import assert from "node:assert/strict";
import { splitCitedSources } from "@/lib/rag/citation-markers";

const src = ["a", "b", "c", "d", "e"];
const nums = (r: ReturnType<typeof splitCitedSources<string>>) => r.ordered.map((e) => e.index + 1);

let r = splitCitedSources(src, "Yes [4] and [Source 2], again [4]");
assert.deepEqual(nums(r), [2, 4, 1, 3, 5]);
assert.equal(r.cited, 2);

r = splitCitedSources(src, "No citations");
assert.deepEqual(nums(r), [1, 2, 3, 4, 5]);
assert.equal(r.cited, 0);

r = splitCitedSources(src, "Marker past the list [9]");
assert.equal(r.cited, 0);
assert.equal(r.ordered.length, 5);
console.log("cited-sources ok");
