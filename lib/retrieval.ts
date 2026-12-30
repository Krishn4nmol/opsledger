import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { RetrievalMode } from "./config";
import { embed, embedModel } from "./gemini";
import { loadSections, sectionsHash, type Section } from "./policies";

const STOP = new Set(
  "a an and are as at be been but by can could did do does for from get had has have how i if in is it its me my no not of on or our should so that the their them then there they this to was we what when where which who why will with would you your".split(" "),
);

function stem(w: string): string {
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 4 && w.endsWith("ed")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

export const tokenize = (text: string) =>
  (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !STOP.has(w)).map(stem);

export interface Hit {
  section: Section;
  keyword: number;
  vector: number | null;
  score: number;
}

export interface SearchResult {
  hits: Hit[];
  mode: RetrievalMode;
  note?: string;
}

function bm25(query: string): Map<string, number> {
  const docs = loadSections().map((s) => ({ ref: s.ref, words: tokenize(`${s.doc} ${s.heading} ${s.heading} ${s.text}`) }));
  const avg = docs.reduce((n, d) => n + d.words.length, 0) / docs.length;
  const scores = new Map<string, number>();
  for (const term of new Set(tokenize(query))) {
    const df = docs.filter((d) => d.words.includes(term)).length;
    if (!df) continue;
    const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
    for (const d of docs) {
      const tf = d.words.filter((w) => w === term).length;
      if (!tf) continue;
      const part = (idf * tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * d.words.length) / avg));
      scores.set(d.ref, (scores.get(d.ref) ?? 0) + part);
    }
  }
  return scores;
}

export function loadVectors(): Record<string, number[]> | null {
  const file = path.join(process.cwd(), "data", "embeddings.json");
  if (!existsSync(file)) return null;
  const data = JSON.parse(readFileSync(file, "utf8"));
  return data.hash === sectionsHash() && data.model === embedModel() ? data.vectors : null;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    x += a[i] * a[i];
    y += b[i] * b[i];
  }
  return dot / Math.sqrt(x * y);
}

const ranked = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([ref]) => ref);

export async function search(
  query: string, mode: RetrievalMode, topK = 5, embedQuery: (q: string) => Promise<number[]> = embedOne,
): Promise<SearchResult> {
  const keyword = bm25(query);
  const vector = new Map<string, number>();
  let used: RetrievalMode = "keyword";
  let note: string | undefined;

  if (mode === "hybrid") {
    const vectors = loadVectors();
    if (!vectors) {
      note = "No embeddings file for these documents, so keyword search was used.";
    } else {
      try {
        const q = await embedQuery(query);
        for (const [ref, v] of Object.entries(vectors)) vector.set(ref, cosine(q, v));
        used = "hybrid";
      } catch (e) {
        note = `Embedding call failed, so keyword search was used. ${(e as Error).message}`;
      }
    }
  }

  // Reciprocal rank fusion: each list adds 1 / (60 + rank), so the two score scales never need to match.
  const fused = new Map<string, number>();
  const lists = used === "hybrid" ? [ranked(keyword).slice(0, 10), ranked(vector).slice(0, 10)] : [ranked(keyword).slice(0, 10)];
  for (const list of lists) list.forEach((ref, i) => fused.set(ref, (fused.get(ref) ?? 0) + 1 / (61 + i)));

  const byRef = new Map(loadSections().map((s) => [s.ref, s]));
  const hits = ranked(fused).slice(0, topK).map((ref) => ({
    section: byRef.get(ref)!, keyword: keyword.get(ref) ?? 0, vector: vector.get(ref) ?? null, score: fused.get(ref)!,
  }));
  return { hits, mode: used, note };
}

const embedOne = async (q: string) => (await embed([`task: search result | query: ${q}`]))[0];
