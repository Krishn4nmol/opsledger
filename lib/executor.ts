import { LIMITS, OPS_TODAY } from "./config";
import type { Db, Queryable } from "./db";
import { CHAOS_ORDERS, GatewayError, PaymentGateway, type Fault } from "./gateway";
import { inr } from "./money";
import { newId, openEscalation, quoteRefund } from "./store";
import type { Action, Quote, RefundReason, TraceStep } from "./types";

type ActionRow = Action & { prev_shipment: string | null; chaos: boolean; updated_at: Date };

const log = (q: Queryable, ws: string, actionId: string, step: string, detail: string) =>
  q.query("INSERT INTO audit_log (ws, action_id, step, detail) VALUES ($1, $2, $3, $4)", [ws, actionId, step, detail]);

export type ProposeResult =
  | { status: "not_found" }
  | { status: "not_eligible"; quote: Quote; escalation_id?: string }
  | { status: "awaiting_approval"; quote: Quote; action: Action };

export async function proposeRefund(
  db: Db, ws: string, sessionId: string, orderId: string, reason: RefundReason,
): Promise<ProposeResult> {
  return db.tx(async (q) => {
    const quote = await quoteRefund(q, ws, orderId, reason);
    if (!quote) return { status: "not_found" };

    // One open approval per chat. A new request replaces the earlier one.
    await q.query(
      "UPDATE actions SET status = 'withdrawn', updated_at = now() WHERE ws = $1 AND session_id = $2 AND status = 'proposed'",
      [ws, sessionId],
    );
    if (quote.decision !== "eligible") {
      if (quote.decision === "ineligible") return { status: "not_eligible", quote };
      const esc = await openEscalation(q, ws, { session_id: sessionId, order_id: orderId, kind: "review", summary: quote.headline });
      return { status: "not_eligible", quote, escalation_id: esc.id };
    }

    const [action] = await q.query<Action>(
      `INSERT INTO actions (ws, id, session_id, order_id, amount_paise, quote, idempotency_key, status)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, 'proposed') RETURNING *`,
      [ws, newId("ACT"), sessionId, orderId, quote.amount_paise, JSON.stringify(quote), crypto.randomUUID()],
    );
    await log(q, ws, action.id, "proposed", `${orderId} ${inr(quote.amount_paise)}`);
    return { status: "awaiting_approval", quote, action };
  });
}

export async function withdrawProposals(db: Db, ws: string, sessionId: string): Promise<number> {
  const rows = await db.query(
    "UPDATE actions SET status = 'withdrawn', updated_at = now() WHERE ws = $1 AND session_id = $2 AND status = 'proposed' RETURNING id",
    [ws, sessionId],
  );
  return rows.length;
}

export interface DecisionResult {
  status: Action["status"] | "not_found" | "bad_key";
  message: string;
  replay: boolean;
  steps: TraceStep[];
}

// The outcome joins the chat history, so the model does not repeat the older "waiting for approval" message.
const remember = (db: Db, ws: string, sessionId: string, message: string) =>
  db.query("UPDATE sessions SET history = history || $3::jsonb WHERE ws = $1 AND id = $2", [
    ws, sessionId, JSON.stringify([{ role: "model", parts: [{ text: message }] }]),
  ]);

export async function decideAction(
  db: Db, ws: string,
  input: { actionId: string; key: string; decision: "approve" | "reject"; chaos: boolean; fault?: Fault },
): Promise<DecisionResult> {
  const start = await db.tx(async (q): Promise<{ done: DecisionResult; sessionId?: string } | { run: ActionRow }> => {
    const done = (status: DecisionResult["status"], message: string, replay = false) => ({ done: { status, message, replay, steps: [] } });

    const [action] = await q.query<ActionRow>("SELECT * FROM actions WHERE ws = $1 AND id = $2 FOR UPDATE", [ws, input.actionId]);
    if (!action) return done("not_found", "This approval does not exist.");
    if (action.idempotency_key !== input.key) return done("bad_key", "The idempotency key does not match. Nothing was changed.");
    if (action.status !== "proposed") {
      return done(action.status, action.result ?? `This request is already ${action.status}. Nothing was run again.`, true);
    }

    const close = async (status: Action["status"], message: string) => {
      await q.query("UPDATE actions SET status = $3, result = $4, updated_at = now() WHERE ws = $1 AND id = $2", [ws, action.id, status, message]);
      await log(q, ws, action.id, status, message);
      return { ...done(status, message), sessionId: action.session_id };
    };
    if (input.decision === "reject") return close("rejected", `Refund for ${action.order_id} was rejected. Nothing was changed.`);

    // Lock the order, then check the rules again. The data may have changed since the proposal.
    await q.query("SELECT id FROM orders WHERE ws = $1 AND id = $2 FOR UPDATE", [ws, action.order_id]);
    const quote = await quoteRefund(q, ws, action.order_id, action.quote.reason);
    if (!quote || quote.decision !== "eligible" || quote.amount_paise !== action.amount_paise) {
      return close("expired", `This approval is out of date. ${quote?.headline ?? ""} Nothing was changed.`.replace("  ", " "));
    }

    const reserved = await q.query(
      `INSERT INTO refunds (ws, id, order_id, amount_paise, status, idempotency_key, created_on)
       VALUES ($1, $2, $3, $4, 'processing', $5, $6) ON CONFLICT DO NOTHING RETURNING id`,
      [ws, newId("RF"), action.order_id, action.amount_paise, action.idempotency_key, OPS_TODAY],
    );
    if (!reserved.length) return close("expired", "Another refund for this order already exists. Nothing was changed.");

    let prev: string | null = null;
    if (quote.cancels_shipment) {
      const [s] = await q.query<{ status: string }>("SELECT status FROM shipments WHERE ws = $1 AND order_id = $2", [ws, action.order_id]);
      prev = s.status;
      await q.query("UPDATE shipments SET status = 'cancelled' WHERE ws = $1 AND order_id = $2", [ws, action.order_id]);
      await q.query("UPDATE orders SET status = 'cancelled' WHERE ws = $1 AND id = $2", [ws, action.order_id]);
      await log(q, ws, action.id, "shipment_cancelled", `was ${prev}`);
    }
    const [row] = await q.query<ActionRow>(
      "UPDATE actions SET status = 'executing', prev_shipment = $3, chaos = $4, updated_at = now() WHERE ws = $1 AND id = $2 RETURNING *",
      [ws, action.id, prev, input.chaos],
    );
    return { run: row };
  });

  if ("done" in start) {
    if (start.sessionId) await remember(db, ws, start.sessionId, start.done.message);
    return start.done;
  }
  const result = await payOut(db, ws, start.run, input.fault);
  if (!result.replay) await remember(db, ws, start.run.session_id, result.message);
  return result;
}

// Safe to run twice for the same action: the gateway dedupes on the key and the final update is guarded by status.
async function payOut(db: Db, ws: string, action: ActionRow, forcedFault?: Fault): Promise<DecisionResult> {
  const steps: TraceStep[] = [];
  const fault = forcedFault ?? (action.chaos ? CHAOS_ORDERS[action.order_id] ?? "none" : "none");
  const gateway = new PaymentGateway(db, ws, fault);
  const key = action.idempotency_key;
  const amount = inr(action.amount_paise);

  if (action.prev_shipment) steps.push({ type: "backend", name: "cancel_shipment", ms: 0, output: "cancelled" });

  let paid = false;
  let attempts = 0;
  let lastError = "";
  while (!paid && attempts < LIMITS.refundAttempts) {
    attempts++;
    const t = Date.now();
    try {
      await gateway.refund(key, action.amount_paise, attempts);
      paid = true;
      steps.push({ type: "backend", name: "gateway_refund", ms: Date.now() - t, input: { attempt: attempts }, output: "settled" });
    } catch (e) {
      if (!(e instanceof GatewayError)) throw e;
      lastError = e.message;
      steps.push({ type: "backend", name: "gateway_refund", ms: Date.now() - t, input: { attempt: attempts }, output: e.message });
      await log(db, ws, action.id, "refund_attempt_failed", `attempt ${attempts}: ${e.message}`);
      // A timeout does not mean failure. Ask the gateway before trying again.
      if (e.code === "timeout") {
        const status = await gateway.status(key);
        steps.push({ type: "backend", name: "gateway_status", ms: 0, output: status });
        paid = status === "settled";
      }
      if (e.code === "voided") break;
      if (!paid && attempts < LIMITS.refundAttempts) {
        await new Promise((r) => setTimeout(r, 200 * 2 ** (attempts - 1) + Math.random() * 100));
      }
    }
  }

  if (!paid) {
    const final = await gateway.voidKey(key);
    paid = final === "settled";
    steps.push({ type: "backend", name: "gateway_void", ms: 0, output: final });
  }

  return db.tx(async (q) => {
    const [current] = await q.query<ActionRow>("SELECT * FROM actions WHERE ws = $1 AND id = $2 FOR UPDATE", [ws, action.id]);
    if (current.status !== "executing") return { status: current.status, message: current.result ?? "", replay: true, steps };

    let status: Action["status"];
    let message: string;
    if (paid) {
      status = "completed";
      await q.query("UPDATE refunds SET status = 'succeeded' WHERE ws = $1 AND idempotency_key = $2", [ws, key]);
      await q.query("UPDATE orders SET status = 'refunded' WHERE ws = $1 AND id = $2", [ws, action.order_id]);
      message = `Refund of ${amount} for ${action.order_id} is complete.`;
      if (action.prev_shipment) message += " The shipment is cancelled.";
      if (attempts > 1) message += ` The payment service failed at first and the refund went through after ${attempts} attempts. It was paid once.`;
    } else {
      status = "compensated";
      await q.query("UPDATE refunds SET status = 'failed' WHERE ws = $1 AND idempotency_key = $2", [ws, key]);
      message = `The refund of ${amount} for ${action.order_id} did not go through after ${attempts} attempts (${lastError}). No money was moved.`;
      if (action.prev_shipment) {
        await q.query("UPDATE shipments SET status = $3 WHERE ws = $1 AND order_id = $2", [ws, action.order_id, action.prev_shipment]);
        await q.query("UPDATE orders SET status = 'open' WHERE ws = $1 AND id = $2", [ws, action.order_id]);
        message += ` The shipment was cancelled first, so it has been put back to ${action.prev_shipment.replace("_", " ")}.`;
      }
      const esc = await openEscalation(q, ws, { session_id: action.session_id, order_id: action.order_id, kind: "refund_failure", summary: message });
      message += ` A person will take over, case ${esc.id}.`;
    }
    await q.query("UPDATE actions SET status = $3, result = $4, updated_at = now() WHERE ws = $1 AND id = $2", [ws, action.id, status, message]);
    await log(q, ws, action.id, status, message);
    return { status, message, replay: false, steps };
  });
}

// Finishes actions that were cut off mid-run, for example by a server restart.
export async function recoverStale(db: Db, ws: string, olderThanMs = LIMITS.staleActionMs): Promise<{ session_id: string; message: string }[]> {
  const rows = await db.query<ActionRow>(
    `UPDATE actions SET updated_at = now() WHERE ws = $1 AND status = 'executing'
     AND updated_at <= now() - ($2::int * interval '1 millisecond') RETURNING *`,
    [ws, olderThanMs],
  );
  const out = [];
  for (const row of rows) {
    await log(db, ws, row.id, "recovered", "resumed after an interrupted run");
    const result = await payOut(db, ws, row);
    if (result.replay) continue;
    await remember(db, ws, row.session_id, result.message);
    out.push({ session_id: row.session_id, message: result.message });
  }
  return out;
}
