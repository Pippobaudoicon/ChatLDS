import type { SourceChunk } from "@/lib/types";

function getCitationUrl(index: number, sources: SourceChunk[]): string | null {
  if (!Number.isInteger(index) || index <= 0) return null;
  const source = sources[index - 1];
  if (!source?.url) return null;
  return source.url;
}

export function linkifyInlineCitations(
  text: string,
  sources?: SourceChunk[]
): string {
  if (!sources || sources.length === 0) {
    return text;
  }

  // Convert [Source N] and [N] into markdown links when URL is available.
  return text.replace(/\[(?:source\s+)?(\d+)\](?!\()/gi, (full: string, rawIndex: string) => {
    const index = Number(rawIndex);
    const url = getCitationUrl(index, sources);
    if (!url) return full;
    // Markdown link labels drop literal brackets unless escaped.
    // This keeps the visible citation style as [1], [2], ...
    return `[\\[${index}\\]](${url})`;
  });
}
