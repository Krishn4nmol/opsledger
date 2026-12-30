import { appendMessage, loadSession } from "@/lib/agent";
import { recoverStale } from "@/lib/executor";
import { handle, workspace } from "@/lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const GET = handle(async (req) => {
  const sessionId = new URL(req.url).searchParams.get("session") ?? "";
  if (!/^[\w-]{8,64}$/.test(sessionId)) return Response.json({ error: "Bad session" }, { status: 400 });
  const { db, ws } = await workspace();
  for (const r of await recoverStale(db, ws)) {
    await appendMessage(db, ws, r.session_id, { role: "system", text: r.message, at: new Date().toISOString() });
  }
  const session = await loadSession(db, ws, sessionId);
  const orders = await db.query(
    `SELECT o.id, o.item, o.price_paise, o.shipping_paise, o.placed_on, o.status, a.name, a.tier, a.region, a.fraud_flag,
            s.status AS shipment, s.delivered_on
     FROM orders o JOIN accounts a ON a.ws = o.ws AND a.id = o.account_id
     JOIN shipments s ON s.ws = o.ws AND s.order_id = o.id WHERE o.ws = $1 ORDER BY o.id`,
    [ws],
  );
  const refunds = await db.query(
    "SELECT id, order_id, amount_paise, status, created_on FROM refunds WHERE ws = $1 ORDER BY created_on DESC, id", [ws],
  );
  const escalations = await db.query("SELECT id, order_id, kind, summary FROM escalations WHERE ws = $1 ORDER BY created_at DESC", [ws]);
  const [pending] = await db.query(
    "SELECT id, order_id, amount_paise, quote, idempotency_key FROM actions WHERE ws = $1 AND session_id = $2 AND status = 'proposed'",
    [ws, sessionId],
  );
  return Response.json({ messages: session.messages, orders, refunds, escalations, pending: pending ?? null });
});
