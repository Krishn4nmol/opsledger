import { LIMITS, type RetrievalMode } from "./config";
import type { Db } from "./db";
import { callGemini, costUsd, ModelUnavailable, type Content, type Llm, type Part } from "./gemini";
import { checkGrounding, normalizeCitations, numbersIn, type Evidence } from "./grounding";
import { inr } from "./money";
import { systemWithState } from "./prompt";
import { newId, openEscalation } from "./store";
import { DECLARATIONS, runTool, SCHEMAS, type ToolName } from "./tools";
import type { Action, ChatMessage, Quote, TraceStep } from "./types";

export interface TurnResult {
  turnId: string;
  text: string;
  kind: string;
  blocked: boolean;
  trace: TraceStep[];
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

interface SessionRow {
  history: Content[];
  messages: ChatMessage[];
  evidence: Partial<Evidence>;
}

export async function loadSession(db: Db, ws: string, sessionId: string): Promise<SessionRow> {
  await db.query("INSERT INTO sessions (ws, id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [ws, sessionId]);
  const [row] = await db.query<SessionRow>("SELECT history, messages, evidence FROM sessions WHERE ws = $1 AND id = $2", [ws, sessionId]);
  return row;
}

export async function appendMessage(db: Db, ws: string, sessionId: string, message: ChatMessage): Promise<void> {
  await db.query("UPDATE sessions SET messages = messages || $3::jsonb WHERE ws = $1 AND id = $2", [ws, sessionId, JSON.stringify([message])]);
}

async function serverState(db: Db, ws: string, sessionId: string) {
  const actions = await db.query<Action>(
    "SELECT * FROM actions WHERE ws = $1 AND session_id = $2 ORDER BY created_at DESC LIMIT 5", [ws, sessionId],
  );
  const cases = await db.query("SELECT id, order_id, kind FROM escalations WHERE ws = $1 AND session_id = $2", [ws, sessionId]);
  return {
    refund_requests: actions.map((a) => ({ order_id: a.order_id, amount: inr(a.amount_paise), status: a.status, result: a.result })),
    open_cases: cases,
  };
}

function mergeModelTurns(history: Content[]): Content[] {
  const out: Content[] = [];
  for (const c of history) {
    const last = out[out.length - 1];
    if (last?.role === "model" && c.role === "model") out[out.length - 1] = { role: "model", parts: [...last.parts, ...c.parts] };
    else out.push(c);
  }
  return out;
}

// Drops old turns, but only cuts at the start of a user message so tool calls keep their results.
function trimHistory(history: Content[], max = 40): Content[] {
  if (history.length <= max) return history;
  const start = history.findIndex((c, i) => i >= history.length - max && c.role === "user" && c.parts.some((p) => p.text));
  return start < 0 ? history.slice(-1) : history.slice(start);
}

function fallbackText(quote: Quote | undefined, waiting: boolean): string | null {
  if (!quote) return null;
  const cites = quote.policy_refs.map((r) => `[${r}]`).join(" ");
  const amount = quote.decision === "eligible" ? ` Refund amount: ${inr(quote.amount_paise)}.` : "";
  const next = waiting ? " Please review the request and click Approve. Nothing has been paid yet." : "";
  return `${quote.order_id}: ${quote.headline}${amount} ${cites}${next}`;
}

export async function runTurn(
  db: Db, ws: string, sessionId: string, userText: string,
  opts: { retrieval?: RetrievalMode; llm?: Llm; turnId?: string } = {},
): Promise<TurnResult> {
  const started = Date.now();
  const llm = opts.llm ?? callGemini;
  const turnId = opts.turnId ?? newId("TRN");
  const session = await loadSession(db, ws, sessionId);
  const trace: TraceStep[] = [];
  const evidence: Evidence = { refs: [], numbers: [], refundPaid: false, ...session.evidence, requestPending: false };
  const contents = trimHistory([...mergeModelTurns(session.history), { role: "user", parts: [{ text: userText }] }]);
  const userNumbers = contents.flatMap((c) => (c.role === "user" ? c.parts.flatMap((p) => numbersIn(p.text ?? "")) : []));
  const ctx = { db, ws, sessionId, retrieval: opts.retrieval ?? "hybrid" };

  const state = await serverState(db, ws, sessionId);
  evidence.numbers.push(...numbersIn(JSON.stringify(state)));
  evidence.refundPaid ||= state.refund_requests.some((r) => r.status === "completed");
  evidence.requestPending = state.refund_requests.some((r) => r.status === "proposed");
  const system = systemWithState(state);

  let tokensIn = 0, tokensOut = 0;
  let final: { kind: string; text: string } | null = null;
  let blocked = false;
  let lastQuote: Quote | undefined;
  let waiting = false;
  let groundingRetries = 0;
  let sawPolicy = false;
  let searches = 0;

  const abstain = async (text: string, summary: string) => {
    const esc = await openEscalation(db, ws, { session_id: sessionId, order_id: null, kind: "policy_gap", summary });
    final = { kind: "abstain", text: text.includes(esc.id) ? text : `${text} I have opened case ${esc.id} for a person to follow up.` };
  };

  const giveUp = async (why: string) => {
    blocked = true;
    const safe = fallbackText(lastQuote, waiting);
    if (safe) final = { kind: "answer", text: safe };
    else await abstain("I could not find an answer I can back with our documents, so I will not guess.", `${why}: ${userText.slice(0, 200)}`);
  };

  for (let step = 0; step < LIMITS.agentSteps && !final; step++) {
    if (Date.now() - started > LIMITS.turnMs) break;
    const t = Date.now();
    let reply;
    try {
      reply = await llm({ system, contents, tools: DECLARATIONS });
    } catch (e) {
      if (!(e instanceof ModelUnavailable)) throw e;
      console.error("model call failed", e.message);
      trace.push({ type: "llm", name: "model_unavailable", ms: Date.now() - t, output: e.message.slice(0, 200) });
      blocked = true;
      const safe = fallbackText(lastQuote, waiting);
      final = { kind: safe ? "answer" : "error", text: safe ?? "The language model is busy or over its limit right now. No refund was made. Please try again in a minute." };
      break;
    }
    tokensIn += reply.tokensIn;
    tokensOut += reply.tokensOut;
    const calls = reply.parts.filter((p) => p.functionCall).map((p) => p.functionCall!);
    trace.push({
      type: "llm", name: `step ${step + 1}`, ms: Date.now() - t, retries: reply.retries,
      tokens: { in: reply.tokensIn, out: reply.tokensOut }, output: calls.map((c) => c.name),
    });

    if (!calls.length) {
      contents.push({ role: "user", parts: [{ text: "[server] Reply by calling a tool. Use respond to answer." }] });
      continue;
    }
    contents.push({ role: "model", parts: reply.parts });
    const responses: Part[] = [];
    const answer = (call: (typeof calls)[number], response: Record<string, unknown>) =>
      responses.push({ functionResponse: { ...(call.id ? { id: call.id } : {}), name: call.name, response } });

    for (const call of calls) {
      const schema = SCHEMAS[call.name as ToolName];
      const parsed = schema?.safeParse(call.args ?? {});
      if (!parsed?.success) {
        const error = parsed ? parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : "Unknown tool";
        trace.push({ type: "tool", name: call.name, ms: 0, input: call.args, output: { error } });
        answer(call, { error });
        continue;
      }

      if (call.name === "respond") {
        if (calls.length > 1) {
          answer(call, { error: "Call respond alone, after the other tools have returned." });
          continue;
        }
        const { kind, text: raw } = parsed.data as { kind: string; text: string };
        const text = normalizeCitations(raw);
        const problems = checkGrounding(text, kind, evidence, userNumbers, sawPolicy);
        trace.push({ type: "grounding", name: problems.length ? "blocked" : "passed", ms: 0, input: text, output: problems });
        if (!problems.length) {
          if (kind === "abstain") await abstain(text, `Documents do not cover: ${userText.slice(0, 200)}`);
          else final = { kind, text };
        } else if (groundingRetries++ < 1) {
          answer(call, { error: "Reply blocked by the grounding check. Fix these problems and call respond again.", problems });
        } else {
          await giveUp("Reply failed the grounding check twice");
        }
        continue;
      }

      if (call.name === "search_policies" && ++searches > LIMITS.searchesPerTurn) {
        const error = "Search limit reached. Call respond now. If the results so far do not answer the question, use kind abstain.";
        trace.push({ type: "tool", name: call.name, ms: 0, input: parsed.data, output: { error } });
        answer(call, { error });
        continue;
      }

      const t2 = Date.now();
      const out = await runTool(call.name as ToolName, parsed.data, ctx);
      evidence.refs.push(...out.refs);
      sawPolicy ||= out.refs.length > 0;
      evidence.numbers.push(...numbersIn(JSON.stringify(out.facts ?? "")));
      if (out.quote) {
        lastQuote = out.quote;
        waiting = call.name === "request_refund" && out.quote.decision === "eligible";
        if (call.name === "request_refund") evidence.requestPending = waiting;
      }
      if (call.name === "withdraw_request") evidence.requestPending = waiting = false;
      const refunds = (out.output as { refunds?: { status: string }[] }).refunds;
      if (refunds?.some((r) => r.status === "succeeded") || out.quote?.policy_refs.includes("Refund Policy §5")) evidence.refundPaid = true;
      trace.push({
        type: call.name === "search_policies" ? "retrieval" : "tool", name: call.name, ms: Date.now() - t2,
        input: parsed.data, output: out.traceOutput ?? out.output,
      });
      answer(call, out.output);
    }
    if (!final && responses.length) contents.push({ role: "user", parts: responses });
  }

  if (!final) {
    trace.push({ type: "llm", name: "loop_cap", ms: 0, output: `Stopped after ${LIMITS.agentSteps} steps or ${LIMITS.turnMs} ms` });
    await giveUp("The agent hit its step limit");
  }
  const done = final as unknown as { kind: string; text: string };
  const text = done.text.replace(/\s*—\s*/g, ", ");

  // The closing respond call is stored as plain text so the next turn starts clean.
  while (contents.length && contents[contents.length - 1].role === "model") contents.pop();
  contents.push({ role: "model", parts: [{ text }] });

  const latencyMs = Date.now() - started;
  const cost = costUsd(tokensIn, tokensOut);
  const at = new Date().toISOString();
  const messages: ChatMessage[] = [
    { role: "user", text: userText, at },
    { role: "agent", text, at, turnId, blocked },
  ];
  const kept: Evidence = { refs: [...new Set(evidence.refs)], numbers: [...new Set(evidence.numbers)], refundPaid: evidence.refundPaid };
  await db.query(
    "UPDATE sessions SET history = $3::jsonb, evidence = $4::jsonb, messages = messages || $5::jsonb WHERE ws = $1 AND id = $2",
    [ws, sessionId, JSON.stringify(contents), JSON.stringify(kept), JSON.stringify(messages)],
  );
  await db.query(
    `INSERT INTO turns (id, ws, session_id, latency_ms, tokens_in, tokens_out, cost_usd, trace, finished)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, true)
     ON CONFLICT (id) DO UPDATE SET latency_ms = $4, tokens_in = $5, tokens_out = $6, cost_usd = $7, trace = $8::jsonb, finished = true`,
    [turnId, ws, sessionId, latencyMs, tokensIn, tokensOut, cost, JSON.stringify(trace)],
  );
  return { turnId, text, kind: done.kind, blocked, trace, latencyMs, tokensIn, tokensOut, costUsd: cost };
}
