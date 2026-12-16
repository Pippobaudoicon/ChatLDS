import { createHash } from "crypto";
import { scriptureIndexVersion } from "./flags";

// The vector index behind the retriever. Qdrant is the only active backend since
// December 2026 (owner decision): every read goes to one Qdrant collection loaded
// with the same ids, vectors and metadata as the old Pinecone index
// (lds-scraper scripts/qdrant_bridge_load.py; Pinecone's namespace is the
// `namespace` payload field).

export interface VectorMatch {
  id: string;
  score?: number;
  metadata?: Record<string, unknown>;
}

/** The only filter shape the retriever uses: equality on metadata fields. */
export type EqFilter = Record<string, { $eq: string | number }>;

// PINECONE_INDEX is kept ONLY as the collection-name default below: Qdrant
// collection names were copied from the Pinecone index names, and QDRANT_COLLECTION
// is unset in every Vercel environment, so the collection must keep resolving
// exactly as it does today (PINECONE_INDEX, else "lds-rag-v1"). Not a backend switch.
const INDEX_NAME = process.env.PINECONE_INDEX ?? "lds-rag-v1";

// ── Qdrant (REST, one collection; Pinecone's namespace is the `namespace` payload field) ──

type QdrantPoint = { id: string; score?: number; payload?: Record<string, unknown> };

async function qdrant<T>(path: string, body: unknown): Promise<T> {
  const url = (process.env.QDRANT_URL ?? "").trim().replace(/\/$/, "");
  const collection = process.env.QDRANT_COLLECTION?.trim() || INDEX_NAME;
  const res = await fetch(`${url}/collections/${collection}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "api-key": (process.env.QDRANT_API_KEY ?? "").trim() },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Qdrant ${path} ${res.status}: ${await res.text()}`);
  return ((await res.json()) as { result: T }).result;
}

// Qdrant point ids must be UUIDs: uuid5(NAMESPACE_URL, chunk id), the same as Python's
// uuid.uuid5(uuid.NAMESPACE_URL, id) in the loader. The chunk id itself is in `chunk_id`.
const NAMESPACE_URL = Buffer.from("6ba7b8119dad11d180b400c04fd430c8", "hex");
export function pointId(chunkId: string): string {
  const b = createHash("sha1").update(NAMESPACE_URL).update(chunkId, "utf8").digest().subarray(0, 16);
  b[6] = (b[6] & 0x0f) | 0x50;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function qdrantFilter(namespace: string, filter: EqFilter = {}) {
  return {
    must: [
      { key: "namespace", match: { value: namespace } },
      ...Object.entries(filter).map(([key, cond]) => ({ key, match: { value: cond.$eq } })),
    ],
  };
}

function fromQdrant(p: QdrantPoint): VectorMatch {
  const { chunk_id, ...metadata } = p.payload ?? {};
  return { id: String(chunk_id), score: p.score, metadata };
}

// ── The three reads the retriever makes ────────────────────────────────────

/** Logical namespace -> stored namespace: `scriptures` reads `scriptures_v2` when RAG_SCRIPTURE_INDEX=v2. */
export function physicalNamespace(namespace: string): string {
  return namespace === "scriptures" && scriptureIndexVersion() === "v2" ? "scriptures_v2" : namespace;
}

export async function queryVectors(
  namespace: string,
  vector: number[],
  topK: number,
  filter: EqFilter
): Promise<VectorMatch[]> {
  namespace = physicalNamespace(namespace);
  const res = await qdrant<{ points: QdrantPoint[] }>("/points/query", {
    query: vector,
    limit: topK,
    filter: qdrantFilter(namespace, filter),
    with_payload: true,
  });
  return res.points.map(fromQdrant);
}

export async function fetchVectors(namespace: string, ids: string[]): Promise<VectorMatch[]> {
  if (ids.length === 0) return [];
  namespace = physicalNamespace(namespace);
  const points = await qdrant<QdrantPoint[]>("/points", {
    ids: ids.map(pointId),
    with_payload: true,
  });
  return points.map(fromQdrant);
}

/** Every vector whose id starts with `prefix` (which ends with ":"), up to about `cap`. */
export async function fetchVectorsByPrefix(
  namespace: string,
  prefix: string,
  cap: number
): Promise<VectorMatch[]> {
  namespace = physicalNamespace(namespace);
  // `id_prefixes` holds every ":"-joined prefix of the chunk id, so a prefix listing is
  // an exact keyword match on the prefix without its trailing ":".
  const res = await qdrant<{ points: QdrantPoint[] }>("/points/scroll", {
    filter: {
      must: [
        ...qdrantFilter(namespace).must,
        { key: "id_prefixes", match: { value: prefix.replace(/:$/, "") } },
      ],
    },
    limit: cap,
    with_payload: true,
  });
  return res.points.map(fromQdrant);
}

// ── Pinecone (commented out, December 2026 — see header HOWTO below to bring it back) ──
//
// WHY OFF (December 2026, owner decision): Pinecone was the original vector store.
// Its monthly free-plan read quota ran out in November 2026 and took production down
// with a 429 on every read until 1 December. Qdrant took over and stays the backend.
// The Pinecone SDK import is removed from package.json so it is not loaded on cold start,
// and VECTOR_BACKEND is no longer read (it is still set in Vercel, cleanup pending).
//
// HOW TO BRING IT BACK:
// 1. Reinstall the SDK at the removed version: `pnpm add @pinecone-database/pinecone@^7.1.0`
//    (this also restores it in pnpm-lock.yaml).
// 2. Uncomment the Pinecone block below (import + pineconeNs + pineconeFetch), then
//    paste the three Pinecone arms from the end of this block into queryVectors /
//    fetchVectors / fetchVectorsByPrefix (the arms are kept here, not inside the
//    functions, so the active Qdrant code stays readable).
// 3. Restore the backend switch: re-add isQdrant() on VECTOR_BACKEND and branch each
//    of the three reads on it (Qdrant when "qdrant", Pinecone otherwise), as before.
//    The old helper, verbatim:
//    function isQdrant(): boolean {
//      // trim: a trailing newline pasted into the Vercel value must not silently fall back to Pinecone.
//      return process.env.VECTOR_BACKEND?.trim() === "qdrant";
//    }
// 4. It needs PINECONE_API_KEY and PINECONE_INDEX (defaults to "lds-rag-v1") back in
//    every environment that should read Pinecone, plus VECTOR_BACKEND set to "qdrant"
//    wherever Qdrant must stay (it is still set in Vercel for all environments).
// 5. The Pinecone index is STALE: it stopped receiving updates when Qdrant took over
//    (it missed the December metadata backfill — authority_level, speaker_name, year,
//    book_slug, verse_notes, cited_in_talks — and the 3,630 study_helps Topical Guide
//    entries). Reload/re-ingest it from lds-scraper before trusting it.
// 6. Restore the Pinecone lines this change commented out or rewrote: uncomment
//    scripts/eval/review/measure_chapter_topk.ts, restore the Pinecone rows in
//    .env.example, README.md and docs/PROJECT_INFO.md, and name Pinecone again in
//    the privacy policy (src/app/privacy-policy/page.tsx) before it receives any
//    query text.
// 7. Keep RAG_SCRIPTURE_INDEX=v1 while on Pinecone: scriptures_v2 exists in Qdrant
//    (verified live, December 2026) but there is no record of it ever being ingested
//    into Pinecone, so physicalNamespace() must keep resolving `scriptures` to the v1
//    namespace there until that is confirmed.
//
// import { Pinecone } from "@pinecone-database/pinecone";
//
// let _pc: Pinecone | null = null;
// function pineconeNs(namespace: string) {
//   if (!_pc) _pc = new Pinecone({ apiKey: process.env.PINECONE_API_KEY! });
//   return _pc.index(INDEX_NAME).namespace(namespace);
// }
//
// async function pineconeFetch(namespace: string, ids: string[]): Promise<VectorMatch[]> {
//   const res = await pineconeNs(namespace).fetch({ ids });
//   const records = (res as { records?: Record<string, VectorMatch> }).records ?? {};
//   return Object.values(records);
// }
//
// // In queryVectors (after physicalNamespace), Pinecone arm was:
// //   const res = await pineconeNs(namespace).query({ vector, topK, includeMetadata: true, filter });
// //   return res.matches;
// //
// // In fetchVectors (after the empty-ids early return), Pinecone arm was:
// //   return pineconeFetch(namespace, ids);
// //
// // In fetchVectorsByPrefix (after physicalNamespace), Pinecone arm was:
// //   const ids: string[] = [];
// //   let token: string | undefined;
// //   do {
// //     const page = await pineconeNs(namespace).listPaginated({ prefix, paginationToken: token });
// //     for (const v of page.vectors ?? []) if (v.id) ids.push(v.id);
// //     token = page.pagination?.next;
// //   } while (token && ids.length < cap);
// //   return ids.length > 0 ? pineconeFetch(namespace, ids) : [];
