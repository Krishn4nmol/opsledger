import "./env";
import { getDb } from "../lib/db";
import { callGemini, chatModel, embed, embedModel } from "../lib/gemini";
import { loadVectors } from "../lib/retrieval";
import { DECLARATIONS } from "../lib/tools";

async function check(name: string, fn: () => Promise<string>) {
  try {
    console.log(`OK    ${name}: ${await fn()}`);
  } catch (e) {
    process.exitCode = 1;
    console.log(`FAIL  ${name}: ${(e as Error).message}`);
  }
}

async function main() {
  await check("Chat model", async () => {
    const r = await callGemini({ system: "Greet the user with the respond tool.", contents: [{ role: "user", parts: [{ text: "Hi" }] }], tools: DECLARATIONS });
    const call = r.parts.find((p) => p.functionCall)?.functionCall;
    if (!call) throw new Error("The model did not call a tool");
    return `${chatModel()} called ${call.name}`;
  });
  await check("Embedding model", async () => `${embedModel()} returned ${(await embed(["test"]))[0].length} numbers`);
  await check("Embeddings file", async () => {
    if (!loadVectors()) throw new Error("missing or out of date, run npm run embed");
    return "up to date";
  });
  await check("Database", async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is empty. Local runs still work with an in-memory database.");
    await (await getDb()).query("SELECT 1");
    return "connected, tables ready";
  });
}

main().then(() => process.exit());
