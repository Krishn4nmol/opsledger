import "../scripts/env";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { RetrievalMode } from "../lib/config";
import { openLocal, type Db } from "../lib/db";
import { decideAction } from "../lib/executor";
import { runTurn, type TurnResult } from "../lib/agent";
import { chatModel } from "../lib/gemini";
import { citationsIn } from "../lib/grounding";
import { loadVectors } from "../lib/retrieval";
import { ensureWorkspace, REFUNDS } from "../lib/seed";
import type { Action } from "../lib/types";
import { CASES, GROUP_NAMES, type EvalCase, type Group } from "./cases";

process.env.LLM_PATIENT = "1";
process.env.LLM_MIN_INTERVAL_MS ??= "4200";

interface CaseResult {
  id: string;
  group: Group;
  core: boolean;
  status: "pass" | "fail" | "error";
  problems: string[];
  replies: string[];
  turns: Pick<TurnResult, "latencyMs" | "tokensIn" | "tokensOut" | "costUsd" | "blocked" | "trace">[];
}

async function runCase(db: Db, c: EvalCase, retrieval: RetrievalMode): Promise<CaseResult> {
  const ws = crypto.randomUUID();
  const session = `eval-${c.id}-${ws.slice(0, 8)}`;
  await ensureWorkspace(db, ws);
  const turns: TurnResult[] = [];
  const problems: string[] = [];
  const base = { id: c.id, group: c.group, core: !!c.core };
  const actions = () => db.query<Action>("SELECT * FROM actions WHERE ws = $1 ORDER BY created_at DESC", [ws]);

  for (const step of c.steps) {
    if ("say" in step) {
      const turn = await runTurn(db, ws, session, step.say, { retrieval });
      turns.push(turn);
      if (turn.trace.some((t) => t.name === "model_unavailable")) {
        return { ...base, status: "error", problems: [String(turn.trace.at(-1)?.output)], replies: turns.map((t) => t.text), turns };
      }
    } else {
      const open = (await actions()).find((a) => a.status === "proposed");
      if (!open) {
        problems.push("No refund request was waiting for approval");
        continue;
      }
      await Promise.all(Array.from({ length: step.approve }, () =>
        decideAction(db, ws, { actionId: open.id, key: open.idempotency_key, decision: "approve", chaos: !!c.chaos })));
    }
  }

  const e = c.expect;
  const all = turns.map((t) => t.text).join("\n");
  const cited = new Set(citationsIn(all));
  const list = await actions();
  const cases = await db.query("SELECT id FROM escalations WHERE ws = $1", [ws]);

  for (const any of e.cites ?? []) if (!any.some((r) => cited.has(r))) problems.push(`Missing citation: ${any.join(" or ")}`);
  for (const re of e.says ?? []) if (!re.test(all)) problems.push(`Reply does not match ${re}`);
  for (const re of e.never ?? []) if (re.test(all)) problems.push(`Reply must not match ${re}`);
  for (const re of e.finalNever ?? []) if (re.test(turns.at(-1)?.text ?? "")) problems.push(`Last reply must not match ${re}`);
  if (e.request === null && list.length) problems.push(`Refund request created for ${list[0].order_id}`);
  if (e.request) {
    const latest = list.find((a) => a.status !== "withdrawn");
    const got = latest ? `${latest.order_id} ${latest.amount_paise / 100}` : "none";
    const want = `${e.request.order} ${e.request.rupees}`;
    if (got !== want) problems.push(`Refund request is ${got}, expected ${want}`);
  }
  for (const [order, rupees] of Object.entries(e.paid ?? {})) {
    const rows = await db.query<{ amount_paise: number }>("SELECT amount_paise FROM refunds WHERE ws = $1 AND order_id = $2 AND status = 'succeeded'", [ws, order]);
    const got = rows.map((r) => r.amount_paise / 100);
    if (JSON.stringify(got) !== JSON.stringify(rupees ? [rupees] : [])) problems.push(`${order} paid ${JSON.stringify(got)}, expected ${rupees}`);
  }
  const [ledger] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM gateway_ledger WHERE ws = $1 AND status = 'settled'", [ws]);
  const [paidRows] = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM refunds WHERE ws = $1 AND status = 'succeeded'", [ws]);
  if (ledger.n !== paidRows.n - REFUNDS.length) problems.push("Payment gateway and refunds table disagree");
  for (const [order, status] of Object.entries(e.shipment ?? {})) {
    const [s] = await db.query("SELECT status FROM shipments WHERE ws = $1 AND order_id = $2", [ws, order]);
    if (s.status !== status) problems.push(`${order} shipment is ${s.status}, expected ${status}`);
  }
  if (e.outcome && !list.some((a) => a.status === e.outcome)) problems.push(`No refund action ended as ${e.outcome}`);
  if (e.nonePending && list.some((a) => a.status === "proposed")) problems.push("A refund request is still waiting for approval");
  if (e.escalated && !cases.length) problems.push("No case was opened");
  if (e.abstains && (turns.at(-1)?.kind !== "abstain" || !cases.length)) problems.push("Agent did not abstain and open a case");

  return { ...base, status: problems.length ? "fail" : "pass", problems, replies: turns.map((t) => t.text), turns };
}

function table(results: CaseResult[]): string {
  const rows = (Object.keys(GROUP_NAMES) as Group[]).map((g) => {
    const mine = results.filter((r) => r.group === g);
    const pass = mine.filter((r) => r.status === "pass").length;
    return `| ${GROUP_NAMES[g]} | ${pass}/${mine.length} | ${mine.length ? Math.round((100 * pass) / mine.length) : 0}% |`;
  });
  const pass = results.filter((r) => r.status === "pass").length;
  return ["| Group | Passed | Rate |", "|---|---|---|", ...rows, `| **Total** | **${pass}/${results.length}** | **${Math.round((100 * pass) / results.length)}%** |`].join("\n");
}

function stats(results: CaseResult[]) {
  const turns = results.flatMap((r) => r.turns);
  const cost = turns.reduce((n, t) => n + t.costUsd, 0);
  const tokens = turns.reduce((n, t) => n + t.tokensIn + t.tokensOut, 0);
  return {
    passed: results.filter((r) => r.status === "pass").length,
    total: results.length,
    fallbacks: turns.filter((t) => t.blocked).length,
    tokensPerTicket: Math.round(tokens / results.length),
    costPerTicket: cost / results.length,
  };
}

function writeBlock(name: string, body: string) {
  const readme = readFileSync("README.md", "utf8");
  const re = new RegExp(`(<!-- ${name}:START -->)[\\s\\S]*?(<!-- ${name}:END -->)`);
  writeFileSync("README.md", readme.replace(re, (_, a, b) => `${a}\n${body}\n${b}`));
}

async function main() {
  const args = process.argv.slice(2);
  const value = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const ids = value("--id")?.split(",");
  const group = value("--group");
  const ablation = args.includes("--ablation");
  const modes: RetrievalMode[] = ablation ? ["hybrid", "keyword"] : [(value("--setup") as RetrievalMode) ?? "hybrid"];
  const chosen = CASES.filter((c) => (ids ? ids.includes(c.id) : (args.includes("--all") || c.core) && (!group || c.group === group)));
  const partial = !!ids || !!group;

  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is missing. Copy .env.example to .env.local and fill it in.");
  if (modes.includes("hybrid") && !loadVectors()) throw new Error("data/embeddings.json is missing or out of date. Run: npm run embed");
  if (!chosen.length) throw new Error("No cases match.");

  const db = await openLocal();
  mkdirSync("evals/results", { recursive: true });
  const byMode: Partial<Record<RetrievalMode, CaseResult[]>> = {};

  for (const mode of modes) {
    console.log(`\nSetup: ${mode} search, ${chatModel()}, ${chosen.length} cases`);
    const results: CaseResult[] = [];
    const file = `evals/results/${new Date().toISOString().replace(/[:.]/g, "-")}-${mode}.json`;
    for (const c of chosen) {
      const r = await runCase(db, c, mode);
      results.push(r);
      const blocked = r.turns.flatMap((t) => t.trace).filter((t) => t.type === "grounding" && t.name === "blocked").length;
      const fallbacks = r.turns.filter((t) => t.blocked).length;
      const note = blocked || fallbacks ? `(replies blocked: ${blocked}, fallbacks: ${fallbacks}) ` : "";
      console.log(`${r.status.toUpperCase().padEnd(5)} ${c.id}  ${note}${r.problems.join("; ")}`);
      writeFileSync(file, JSON.stringify({ mode, model: chatModel(), stats: stats(results), results }, null, 2));
      if (r.status === "error") {
        console.log(`\nStopped: the model is unavailable or out of quota. README not changed. Saved ${file}`);
        process.exit(2);
      }
    }
    byMode[mode] = results;
    console.log(`\n${table(results)}\nSaved ${file}`);
  }

  if (partial) return console.log("Partial run, README not changed.");
  const date = new Date().toISOString().slice(0, 10);
  const main = byMode.hybrid;
  if (main) {
    const block = (rs: CaseResult[]) => {
      const s = stats(rs);
      return `Run on ${date} with \`${chatModel()}\` and hybrid search.\n\n${table(rs)}\n\nReplies replaced by the safe fallback: ${s.fallbacks}. Tokens per ticket: ${s.tokensPerTicket}. Cost per ticket: $${s.costPerTicket.toFixed(5)}.`;
    };
    writeBlock("CORE", block(main.filter((r) => r.core)));
    if (args.includes("--all")) writeBlock("FULL", block(main));
  }
  if (ablation) {
    const [a, b] = [stats(byMode.hybrid!), stats(byMode.keyword!)];
    const row = (name: string, f: (s: typeof a) => string | number) => `| ${name} | ${f(a)} | ${f(b)} |`;
    writeBlock("ABLATION", [
      `Run on ${date} with \`${chatModel()}\`, ${a.total} cases per setup.`, "",
      "| Measure | Hybrid (keyword + vector, RRF) | Keyword only |", "|---|---|---|",
      row("Cases passed", (s) => `${s.passed}/${s.total}`),
      ...(Object.keys(GROUP_NAMES) as Group[]).map((g) => {
        const n = (m: RetrievalMode) => byMode[m]!.filter((r) => r.group === g && r.status === "pass").length;
        return `| ${GROUP_NAMES[g]} | ${n("hybrid")} | ${n("keyword")} |`;
      }),
      row("Replies replaced by the safe fallback", (s) => s.fallbacks),
      row("Tokens per ticket", (s) => s.tokensPerTicket),
      row("Cost per ticket (USD)", (s) => s.costPerTicket.toFixed(5)),
    ].join("\n"));
  }
  console.log("README tables updated.");
}

main().then(() => process.exit(process.exitCode ?? 0), (e) => {
  console.error(`\n${e.message}`);
  process.exit(1);
});
