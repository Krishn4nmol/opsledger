const BASE = process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/models";

export interface Part {
  text?: string;
  thought?: boolean;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
  [k: string]: unknown;
}
export interface Content {
  role: "user" | "model";
  parts: Part[];
}
export interface LlmRequest {
  system: string;
  contents: Content[];
  tools: unknown[];
}
export interface LlmResult {
  parts: Part[];
  tokensIn: number;
  tokensOut: number;
  retries: number;
}
export type Llm = (req: LlmRequest) => Promise<LlmResult>;

export class ModelUnavailable extends Error {}

export const chatModel = () => process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
export const embedModel = () => process.env.GEMINI_EMBED_MODEL || "gemini-embedding-2";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let nextSlot = 0;

async function pace() {
  const gap = Number(process.env.LLM_MIN_INTERVAL_MS || 0);
  if (!gap) return;
  const now = Date.now();
  const slot = Math.max(now, nextSlot);
  nextSlot = slot + gap;
  await wait(slot - now);
}

async function post(url: string, body: unknown): Promise<{ data: any; retries: number }> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new ModelUnavailable("GEMINI_API_KEY is not set");
  // Evals can wait out a rate limit. A person in the chat cannot.
  const patient = process.env.LLM_PATIENT === "1";
  const maxAttempts = patient ? 6 : 3;
  let last = "";

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    await pace();
    let delay = 500 * 2 ** attempt;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) return { data: await res.json(), retries: attempt };
      const text = await res.text();
      last = `Gemini returned ${res.status}: ${text.slice(0, 300)}`;
      if (res.status !== 429 && res.status < 500) throw new ModelUnavailable(last);
      const asked = Number(text.match(/"retryDelay":\s*"([\d.]+)s"/)?.[1] ?? 0) * 1000;
      if (asked && patient) delay = Math.min(asked + 1000, 70_000);
      else if (asked > 4000) throw new ModelUnavailable(last);
    } catch (e) {
      if (e instanceof ModelUnavailable) throw e;
      last = (e as Error).message;
    }
    if (attempt < maxAttempts - 1) await wait(delay);
  }
  throw new ModelUnavailable(last);
}

export const callGemini: Llm = async ({ system, contents, tools }) => {
  const { data, retries } = await post(`${BASE}/${chatModel()}:generateContent`, {
    systemInstruction: { parts: [{ text: system }] },
    contents,
    tools: [{ functionDeclarations: tools }],
    toolConfig: { functionCallingConfig: { mode: "ANY" } },
    generationConfig: { temperature: 0, maxOutputTokens: 2048 },
  });
  const usage = data.usageMetadata ?? {};
  return {
    parts: data.candidates?.[0]?.content?.parts ?? [],
    tokensIn: usage.promptTokenCount ?? 0,
    tokensOut: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
    retries,
  };
};

export async function embed(texts: string[]): Promise<number[][]> {
  const model = `models/${embedModel()}`;
  const { data } = await post(`${BASE}/${embedModel()}:batchEmbedContents`, {
    requests: texts.map((text) => ({ model, content: { parts: [{ text }] }, outputDimensionality: 768 })),
  });
  return data.embeddings.map((e: { values: number[] }) => e.values);
}

export const costUsd = (tokensIn: number, tokensOut: number) =>
  (tokensIn * Number(process.env.PRICE_IN_PER_M || 0.3) + tokensOut * Number(process.env.PRICE_OUT_PER_M || 2.5)) / 1e6;
