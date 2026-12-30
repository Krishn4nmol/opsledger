import assert from "node:assert/strict";
import { test } from "node:test";
import { decideAction, proposeRefund, recoverStale } from "../lib/executor";
import { sandbox, settled, shipment, succeeded } from "./helpers";

async function proposed(order: string) {
  const s = await sandbox();
  const p = await proposeRefund(s.db, s.ws, s.session, order, "change_of_mind");
  assert.equal(p.status, "awaiting_approval");
  if (p.status !== "awaiting_approval") throw new Error();
  const input = { actionId: p.action.id, key: p.action.idempotency_key, decision: "approve" as const, chaos: true };
  return { ...s, input };
}

test("nothing moves before approval", async () => {
  const { db, ws } = await proposed("ORD-5001");
  assert.equal(await succeeded(db, ws, "ORD-5001"), 0);
  assert.equal(await settled(db, ws), 0);
});

test("five parallel approvals pay once", async () => {
  const { db, ws, input } = await proposed("ORD-5001");
  const results = await Promise.all(Array.from({ length: 5 }, () => decideAction(db, ws, input)));
  assert.equal(results.filter((r) => !r.replay).length, 1);
  assert.equal(await succeeded(db, ws, "ORD-5001"), 1);
  assert.equal(await settled(db, ws), 1);
});

test("two chats cannot both refund one order", async () => {
  const { db, ws, input } = await proposed("ORD-5001");
  const other = await proposeRefund(db, ws, "session-two", "ORD-5001", "change_of_mind");
  if (other.status !== "awaiting_approval") throw new Error();
  await decideAction(db, ws, input);
  const second = await decideAction(db, ws, { ...input, actionId: other.action.id, key: other.action.idempotency_key });
  assert.equal(second.status, "expired");
  assert.equal(await settled(db, ws), 1);
});

test("wrong idempotency key is refused", async () => {
  const { db, ws, input } = await proposed("ORD-5001");
  assert.equal((await decideAction(db, ws, { ...input, key: crypto.randomUUID() })).status, "bad_key");
  assert.equal(await settled(db, ws), 0);
});

test("another workspace cannot approve", async () => {
  const { db, input } = await proposed("ORD-5001");
  const stranger = await sandbox();
  assert.equal((await decideAction(db, stranger.ws, input)).status, "not_found");
});

test("503 is retried and pays once", async () => {
  const { db, ws, input } = await proposed("ORD-5031");
  const r = await decideAction(db, ws, input);
  assert.equal(r.status, "completed");
  assert.equal(r.steps.filter((s) => s.name === "gateway_refund").length, 3);
  assert.equal(await settled(db, ws), 1);
});

test("timeout puts the shipment back and opens a case", async () => {
  const { db, ws, session, input } = await proposed("ORD-5042");
  const r = await decideAction(db, ws, input);
  assert.equal(r.status, "compensated");
  assert.equal(await shipment(db, ws, "ORD-5042"), "in_transit");
  assert.equal(await succeeded(db, ws, "ORD-5042"), 0);
  assert.match(r.message, /ESC-/);
  const again = await proposeRefund(db, ws, session, "ORD-5042", "change_of_mind");
  assert.equal(again.status, "not_eligible");
});

test("timeout after the money moved counts as paid, not retried", async () => {
  const { db, ws, input } = await proposed("ORD-5042");
  const r = await decideAction(db, ws, { ...input, fault: "timeout_after_commit" });
  assert.equal(r.status, "completed");
  assert.equal(r.steps.filter((s) => s.name === "gateway_refund").length, 1);
  assert.equal(await settled(db, ws), 1);
  assert.equal(await shipment(db, ws, "ORD-5042"), "cancelled");
});

test("an interrupted run is finished once", async () => {
  const { db, ws, input } = await proposed("ORD-5001");
  await db.query("UPDATE actions SET status = 'executing' WHERE ws = $1", [ws]);
  await db.query(
    "INSERT INTO refunds VALUES ($1, 'RF-x', 'ORD-5001', 249900, 'processing', $2, '2026-12-30')", [ws, input.key],
  );
  assert.equal((await recoverStale(db, ws, 0)).length, 1);
  assert.equal((await recoverStale(db, ws, 0)).length, 0);
  assert.equal(await succeeded(db, ws, "ORD-5001"), 1);
  assert.equal(await settled(db, ws), 1);
});

test("database refuses a second live refund row", async () => {
  const { db, ws } = await sandbox();
  await assert.rejects(
    db.query("INSERT INTO refunds VALUES ($1, 'RF-dup', 'ORD-5023', 100, 'succeeded', 'k', '2026-12-30')", [ws]),
    /one_live_refund_per_order/,
  );
});
