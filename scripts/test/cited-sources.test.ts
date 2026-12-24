/** Run: `pnpm run test:cited-sources` — cited sources first, original numbers kept. */
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { streamdownComponents } from "@/components/ai-elements/answer-markup";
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
// Answers load no remote images, from Markdown or from HTML. Streamdown is ESM only, hence import().
// tsx compiles the app's JSX to React.createElement.
Object.assign(globalThis, { React });
void import("streamdown").then(({ Streamdown }) => {
  const answer =
    '![a](https://e.example/1.png)\n\n<picture><source srcset="https://e.example/2.png"><img src="https://e.example/3.png"></picture>';
  const html = renderToStaticMarkup(
    React.createElement(Streamdown, { mode: "static", components: streamdownComponents }, answer)
  );
  assert.ok(!html.includes("e.example"), html);
  console.log("cited-sources ok");
});
