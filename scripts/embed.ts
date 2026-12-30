import "./env";
import { mkdirSync, writeFileSync } from "node:fs";
import { embed, embedModel } from "../lib/gemini";
import { loadSections, sectionsHash } from "../lib/policies";

async function main() {
  const sections = loadSections();
  const values = await embed(sections.map((s) => `title: ${s.doc}, ${s.heading} | text: ${s.text}`));
  if (values.length !== sections.length) throw new Error("The API returned the wrong number of embeddings");
  const vectors = Object.fromEntries(sections.map((s, i) => [s.ref, values[i].map((v) => +v.toFixed(6))]));
  mkdirSync("data", { recursive: true });
  writeFileSync("data/embeddings.json", JSON.stringify({ model: embedModel(), hash: sectionsHash(), vectors }));
  console.log(`Saved ${sections.length} embeddings with ${embedModel()}`);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
