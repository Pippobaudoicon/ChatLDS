import type { SourceChunk } from "@/lib/types";

/** Id suffix of an exact-verse chunk: `scriptures:<lang>:<slug>:<ch>:<a-b>:verses`. */
export const VERSE_CHUNK_SUFFIX = ":verses";

/** A chunk built from the scripture_verses table (whole, verse-numbered; never truncated). */
export function isVerseChunk(chunk: Pick<SourceChunk, "id">): boolean {
  return chunk.id.endsWith(VERSE_CHUNK_SUFFIX);
}
