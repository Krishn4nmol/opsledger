import type { Queryable } from "./db";
import { OPS_TODAY } from "./config";
import { evaluate } from "./rules";
import type { Account, Escalation, Order, Quote, Refund, RefundReason, Shipment } from "./types";

export const newId = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;

export interface OrderBundle {
  order: Order;
  account: Account;
  shipment: Shipment;
  refunds: Refund[];
}

export async function getOrder(q: Queryable, ws: string, orderId: string): Promise<OrderBundle | null> {
  const [order] = await q.query<Order>("SELECT * FROM orders WHERE ws = $1 AND id = $2", [ws, orderId]);
  if (!order) return null;
  const [account] = await q.query<Account>("SELECT * FROM accounts WHERE ws = $1 AND id = $2", [ws, order.account_id]);
  const [shipment] = await q.query<Shipment>("SELECT * FROM shipments WHERE ws = $1 AND order_id = $2", [ws, orderId]);
  const refunds = await q.query<Refund>("SELECT * FROM refunds WHERE ws = $1 AND order_id = $2 ORDER BY created_on", [ws, orderId]);
  return { order, account, shipment, refunds };
}

export async function quoteRefund(q: Queryable, ws: string, orderId: string, reason: RefundReason): Promise<Quote | null> {
  const bundle = await getOrder(q, ws, orderId);
  if (!bundle) return null;
  const accountRefunds = await q.query<Refund>(
    "SELECT r.* FROM refunds r JOIN orders o ON o.ws = r.ws AND o.id = r.order_id WHERE r.ws = $1 AND o.account_id = $2",
    [ws, bundle.account.id],
  );
  const failures = await q.query(
    "SELECT id FROM escalations WHERE ws = $1 AND order_id = $2 AND kind = 'refund_failure'",
    [ws, orderId],
  );
  return evaluate({
    order: bundle.order, account: bundle.account, shipment: bundle.shipment,
    orderRefunds: bundle.refunds, accountRefunds, hasOpenFailure: failures.length > 0, reason, today: OPS_TODAY,
  });
}

export async function openEscalation(
  q: Queryable, ws: string, e: Omit<Escalation, "id">,
): Promise<{ id: string; created: boolean }> {
  const [existing] = await q.query<{ id: string }>(
    `SELECT id FROM escalations WHERE ws = $1 AND session_id = $2 AND kind = $3
     AND order_id IS NOT DISTINCT FROM $4::text AND ($4::text IS NOT NULL OR summary = $5)`,
    [ws, e.session_id, e.kind, e.order_id, e.summary],
  );
  if (existing) return { id: existing.id, created: false };
  const id = newId("ESC");
  await q.query(
    "INSERT INTO escalations (ws, id, session_id, order_id, kind, summary) VALUES ($1, $2, $3, $4, $5, $6)",
    [ws, id, e.session_id, e.order_id, e.kind, e.summary],
  );
  return { id, created: true };
}
