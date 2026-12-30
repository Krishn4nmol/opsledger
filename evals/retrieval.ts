import "../scripts/env";
import { writeFileSync } from "node:fs";
import type { RetrievalMode } from "../lib/config";
import { loadVectors, search } from "../lib/retrieval";

const QUERIES: [string, string[]][] = [
  ["restocking fee for enterprise accounts", ["Account Tier Rules §3", "Refund Policy §2"]],
  ["restocking fee rate for orders in December 2026", ["Addendum 2026-A §1", "Refund Policy §2"]],
  ["which rule wins when documents disagree", ["Refund Policy §6"]],
  ["my parcel never showed up but tracking says it did", ["Shipping and SLA §5"]],
  ["package vanished in the mail", ["Shipping and SLA §4"]],
  ["when will I see the money in my bank", ["Payments and Refund Methods §2"]],
  ["product is broken, do I still pay a fee", ["Warranty §2"]],
  ["who checks that an item is faulty", ["Warranty §3"]],
  ["I dropped my phone, is it covered", ["Warranty §4"]],
  ["gold member refund window", ["Account Tier Rules §2"]],
  ["stop an order that has not arrived yet", ["Shipping and SLA §3"]],
  ["islands and mountains, is a slow delivery late", ["Regional Exceptions §2"]],
  ["customer in Germany wants postage back", ["Regional Exceptions §1"]],
  ["used toothbrush return", ["Returns and Item Condition §3"]],
  ["clearance item return", ["Returns and Item Condition §2"]],
  ["suspicious customer asking for money back", ["Fraud Escalation §1"]],
];

async function main() {
  const modes: RetrievalMode[] = loadVectors() ? ["keyword", "hybrid"] : ["keyword"];
  const report: Record<string, unknown> = {};
  for (const mode of modes) {
    let recall = 0, mrr = 0;
    const misses: string[] = [];
    for (const [query, want] of QUERIES) {
      const result = await search(query, mode);
      if (mode === "hybrid" && result.mode !== "hybrid") throw new Error(result.note);
      const refs = result.hits.map((h) => h.section.ref);
      recall += want.filter((w) => refs.includes(w)).length / want.length;
      const first = refs.findIndex((r) => want.includes(r));
      mrr += first < 0 ? 0 : 1 / (first + 1);
      if (want.some((w) => !refs.includes(w))) misses.push(query);
    }
    report[mode] = { recallAt5: +(recall / QUERIES.length).toFixed(3), mrr: +(mrr / QUERIES.length).toFixed(3), misses };
  }
  console.log(JSON.stringify(report, null, 2));
  writeFileSync("evals/results/retrieval.json", JSON.stringify(report, null, 2));
  if (modes.length === 1) console.log("Run npm run embed first to compare hybrid search.");
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
