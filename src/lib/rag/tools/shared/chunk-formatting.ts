import { isVerseChunk } from "@/lib/scripture/verse-chunk";
import type { SourceChunk } from "@/lib/types";

/** Returns chunks deduplicated by `id`, preserving first-seen order. */
export function uniqueById(chunks: SourceChunk[]): SourceChunk[] {
  const seen = new Set<string>();
  const out: SourceChunk[] = [];
  for (const chunk of chunks) {
    if (seen.has(chunk.id)) continue;
    seen.add(chunk.id);
    out.push(chunk);
  }
  return out;
}

/** Trims, drops empties, deduplicates while preserving order. */
export function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

/**
 * Shape returned to the model for a single chunk. Text is truncated to keep
 * tool payloads small — the full chunk is still kept server-side for citation
 * mapping and source-card rendering. Exact-verse chunks (`get_verses`) are never
 * truncated, and the requested passage of `lookup_scripture_passage` is sent
 * whole (`fullText`) when the verse table is unavailable.
 */
export interface ToolChunkPayload {
  id: string;
  /** What the model cites the chunk by: `[k7m]`. */
  code?: string;
  source: SourceChunk["source"];
  score: number;
  title?: string;
  speaker?: string;
  book?: string;
  chapter?: number;
  verse?: string;
  date?: string;
  section?: string;
  url?: string;
  text: string;
  // Enrichment context (present on enriched sources) to aid thematic synthesis.
  summary?: string;
  topics?: string[];
  entities?: string[];
  references?: string[];
  /** Kind of document (scripture, proclamation, conference, handbook, teachings_manual, ...). */
  authority?: string;
  /** Scripture: footnote cross-references and TG/BD entries of each verse, by verse number. */
  notes?: Record<string, string[]>;
  /** Scripture: recent conference talks citing each verse ("Title | Speaker | YYYY-MM"), by verse number. */
  talks?: Record<string, string[]>;
}

const TEXT_PREVIEW_LIMIT = 1200;

/** Flatten {people,places,doctrines} into a single deduped list for the model. */
function flattenEntities(entities?: SourceChunk["entities"]): string[] | undefined {
  if (!entities) return undefined;
  const all = [
    ...(entities.people ?? []),
    ...(entities.places ?? []),
    ...(entities.doctrines ?? []),
  ];
  const flat = uniqueStrings(all);
  return flat.length > 0 ? flat : undefined;
}

export function toToolChunk(
  chunk: SourceChunk,
  code?: string,
  options: { fullText?: boolean } = {}
): ToolChunkPayload {
  return {
    id: chunk.id,
    code,
    source: chunk.source,
    score: chunk.score,
    title: chunk.title,
    speaker: chunk.speaker,
    book: chunk.book,
    chapter: chunk.chapter,
    verse: chunk.verse,
    date: chunk.date,
    section: chunk.section,
    url: chunk.url,
    text:
      chunk.text.length > TEXT_PREVIEW_LIMIT && !options.fullText && !isVerseChunk(chunk)
        ? `${chunk.text.slice(0, TEXT_PREVIEW_LIMIT)}...`
        : chunk.text,
    summary: chunk.summary,
    topics: chunk.topics?.length ? chunk.topics : undefined,
    entities: flattenEntities(chunk.entities),
    // Scripture chunks: the per-verse notes replace the chunk-wide list (same references, now by verse).
    references: chunk.references?.length && !chunk.verseNotes ? chunk.references : undefined,
    authority: chunk.authority,
    notes: chunk.verseNotes,
    talks: chunk.citedInTalks,
  };
}
