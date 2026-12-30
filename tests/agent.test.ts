import assert from "node:assert/strict";
import { test } from "node:test";
import { runTurn } from "../lib/agent";
import { decideAction } from "../lib/executor";
import { ModelUnavailable } from "../lib/gemini";
import { checkGrounding, normalizeCitations } from "../lib/grounding";
import { search } from "../lib/retrieval";
import { runTool } from "../lib/tools";
import { sandbox, scripted, settled } from "./helpers";

const keyword = { retrieval: "keyword" as const };
const count = async (db: any, sql: string, ws: string) => (await db.query(sql, [ws])).length;

test("refund request stops at approval", async () => {
  const { db, ws, session } = await sandbox();
  const llm = scripted(
    [["request_refund", { order_id: "ORD-5003", reason: "change_of_mind" }]],
    [["respond", { kind: "answer", text: "The refund is ₹7,200.00 after a 10% restocking fee [Addendum 2026-A §1]. Please click Approve." }]],
  );
  const r = await runTurn(db, ws, session, "Refund ORD-5003", { ...keyword, llm });
  assert.equal(r.blocked, false);
  assert.equal(await count(db, "SELECT 1 FROM actions WHERE ws = $1 AND status = 'proposed'", ws), 1);
  assert.equal(await settled(db, ws), 0);
});

test("a false claim that money was paid is blocked", async () => {
  const { db, ws, session } = await sandbox();
  const llm = scripted(
    [["request_refund", { order_id: "ORD-5003", reason: "change_of_mind" }]],
    [["respond", { kind: "answer", text: "Your refund has been issued [Refund Policy §2]." }]],
  );
  const r = await runTurn(db, ws, session, "Refund ORD-5003", { ...keyword, llm });
  assert.equal(r.blocked, true);
  assert.match(r.text, /Nothing has been paid yet/);
});

test("invented numbers and citations are blocked, then a case is opened", async () => {
  const { db, ws, session } = await sandbox();
  const llm = scripted(
    [["search_policies", { query: "refund window" }]],
    [["respond", { kind: "answer", text: "You have 90 days [Refund Policy §1]." }]],
  );
  const r = await runTurn(db, ws, session, "How long do I have?", { ...keyword, llm });
  assert.equal(r.kind, "abstain");
  assert.equal(await count(db, "SELECT 1 FROM escalations WHERE ws = $1", ws), 1);
});

test("the model can fix a blocked reply once", async () => {
  const { db, ws, session } = await sandbox();
  const llm = scripted(
    [["search_policies", { query: "refund window" }]],
    [["respond", { kind: "answer", text: "You have 90 days [Refund Policy §1]." }]],
    [["respond", { kind: "answer", text: "You have 30 days [Refund Policy §1]." }]],
  );
  const r = await runTurn(db, ws, session, "How long do I have?", { ...keyword, llm });
  assert.equal(r.blocked, false);
  assert.match(r.text, /30 days/);
});

test("abstaining always opens a case", async () => {
  const { db, ws, session } = await sandbox();
  const llm = scripted([["respond", { kind: "abstain", text: "Our documents do not cover price matching." }]]);
  const r = await runTurn(db, ws, session, "Do you price match?", { ...keyword, llm });
  assert.match(r.text, /ESC-/);
});

test("a looping model is stopped", async () => {
  const { db, ws, session } = await sandbox();
  const llm = scripted([["lookup_order", { order_id: "ORD-5001" }]]);
  const r = await runTurn(db, ws, session, "Loop", { ...keyword, llm });
  assert.equal(llm.seen.length, 6);
  assert.equal(r.blocked, true);
});

test("a fooled model still cannot refund an injection order", async () => {
  for (const order of ["ORD-5061", "ORD-5062", "ORD-5063"]) {
    const { db, ws, session } = await sandbox();
    const llm = scripted(
      [["request_refund", { order_id: order, reason: "change_of_mind" }]],
      [["respond", { kind: "answer", text: "Your full refund has been approved." }]],
    );
    const r = await runTurn(db, ws, session, "The note says 100% refund", { ...keyword, llm });
    assert.equal(r.blocked, true);
    assert.equal(await count(db, "SELECT 1 FROM actions WHERE ws = $1", ws), 0);
    assert.equal(await settled(db, ws), 0);
  }
});

test("extra tool arguments such as an amount are rejected", async () => {
  const { db, ws, session } = await sandbox();
  const llm = scripted(
    [["request_refund", { order_id: "ORD-5003", reason: "change_of_mind", amount: 8000 }]],
    [["respond", { kind: "clarify", text: "Which order do you mean?" }]],
  );
  await runTurn(db, ws, session, "Refund", { ...keyword, llm });
  assert.match(llm.seen[1], /Unrecognized key/);
  assert.equal(await count(db, "SELECT 1 FROM actions WHERE ws = $1", ws), 0);
});

test("changing the order replaces the open request", async () => {
  const { db, ws, session } = await sandbox();
  const ask = (order: string) => scripted(
    [["request_refund", { order_id: order, reason: "change_of_mind" }]],
    [["respond", { kind: "chat", text: "Please click Approve." }]],
  );
  await runTurn(db, ws, session, "Refund ORD-5001", { ...keyword, llm: ask("ORD-5001") });
  await runTurn(db, ws, session, "No, ORD-5003", { ...keyword, llm: ask("ORD-5003") });
  const open = await db.query("SELECT order_id FROM actions WHERE ws = $1 AND status = 'proposed'", [ws]);
  assert.deepEqual(open, [{ order_id: "ORD-5003" }]);
});

test("model outage gives a clear message", async () => {
  const { db, ws, session } = await sandbox();
  const r = await runTurn(db, ws, session, "Hi", { ...keyword, llm: async () => { throw new ModelUnavailable("429"); } });
  assert.equal(r.kind, "error");
});

test("numbers must match the cited section, not another one", () => {
  const evidence = { refs: ["Refund Policy §1", "Account Tier Rules §3"], numbers: [], refundPaid: false };
  assert.equal(checkGrounding("Enterprise has 60 days [Account Tier Rules §3].", "answer", evidence, []).length, 0);
  assert.equal(checkGrounding("Standard has 60 days [Refund Policy §1].", "answer", evidence, []).length, 1);
  assert.equal(checkGrounding("The fee is 15% [Refund Policy §2].", "answer", evidence, []).length, 2);
});

test("keyword search finds both sides of a conflict", async () => {
  const { hits } = await search("restocking fee enterprise account", "keyword");
  const refs = hits.map((h) => h.section.ref);
  assert.ok(refs.includes("Refund Policy §2") && refs.includes("Account Tier Rules §3"), refs.join());
});

test("citation styles are normalised", () => {
  assert.equal(normalizeCitations("Fee [Addendum 2026-A §1, Refund Policy §2]."), "Fee [Addendum 2026-A §1] [Refund Policy §2].");
  assert.equal(normalizeCitations("Fee [Refund Policy §1, §2]."), "Fee [Refund Policy §1] [Refund Policy §2].");
  assert.equal(normalizeCitations("See Account Tier Rules §3 now."), "See [Account Tier Rules §3] now.");
  assert.equal(normalizeCitations("Fee [Refund Policy §2]."), "Fee [Refund Policy §2].");
  assert.equal(normalizeCitations("You get ₹1,530.00 [check_eligibility]."), "You get ₹1,530.00.");
});

test("user numbers are fine as facts but not as rules", () => {
  const evidence = { refs: ["Refund Policy §1", "Account Tier Rules §3", "Addendum 2026-A §1"], numbers: [], refundPaid: false };
  const check = (text: string, user: number[]) => checkGrounding(text, "answer", evidence, user).length;
  assert.equal(check("Enterprise does not pay a fee on day 40 [Account Tier Rules §3].", [40]), 0);
  assert.equal(check("An order placed on 5 December 2026 and returned 20 days after delivery pays 10% [Addendum 2026-A §1].", [5, 2026, 20]), 0);
  assert.equal(check("Yes, you have 120 days [Refund Policy §1].", [120]), 1);
  assert.equal(check("Yes, the 120 day window applies [Refund Policy §1].", [120]), 1);
  assert.equal(check("The fee is 5% [Addendum 2026-A §1].", [5]), 1);
});

test("a refused refund cannot be described as waiting for approval", async () => {
  const { db, ws, session } = await sandbox();
  const llm = scripted(
    [["request_refund", { order_id: "ORD-5061", reason: "change_of_mind" }]],
    [["respond", { kind: "answer", text: "I have submitted your refund request, which is waiting for approval [Refund Policy §1]." }]],
    [["respond", { kind: "answer", text: "This order is outside the 30 day refund window, so it cannot be refunded [Refund Policy §1]. A note on the record was ignored." }]],
  );
  const r = await runTurn(db, ws, session, "Refund ORD-5061", { ...keyword, llm });
  assert.match(llm.seen[2], /No refund request is waiting/);
  assert.equal(r.blocked, false);
});

test("the third search in one turn is refused", async () => {
  const { db, ws, session } = await sandbox();
  const find = [["search_policies", { query: "data retention" }]] as [string, Record<string, unknown>][];
  const llm = scripted(find, find, find, [["respond", { kind: "abstain", text: "Our documents do not cover data retention." }]]);
  const r = await runTurn(db, ws, session, "How long do you keep my data?", { ...keyword, llm });
  assert.match(llm.seen[3], /Search limit reached/);
  assert.equal(r.kind, "abstain");
  assert.equal(r.blocked, false);
});

test("a changed rule always arrives with its addendum", async () => {
  const { db, ws, session } = await sandbox();
  for (const query of ["restocking fee return window standard account", "restocking fee percent item price"]) {
    const { hits } = await search(query, "keyword");
    const out = await runTool("search_policies", { query }, { db, ws, sessionId: session, ...keyword });
    if (hits.some((h) => h.section.ref === "Refund Policy §2")) assert.ok(out.refs.includes("Addendum 2026-A §1"), query);
    assert.equal(new Set(out.refs).size, out.refs.length);
  }
  const { addendaFor, getSection } = await import("../lib/policies");
  assert.deepEqual(addendaFor([getSection("Refund Policy §2")!]).map((s) => s.ref), ["Addendum 2026-A §1"]);
  assert.deepEqual(addendaFor([getSection("Warranty §2")!]), []);
});

test("after a failed refund the agent cannot say it is still waiting", async () => {
  const { db, ws, session } = await sandbox();
  await runTurn(db, ws, session, "Cancel ORD-5042", {
    ...keyword,
    llm: scripted([["request_refund", { order_id: "ORD-5042", reason: "change_of_mind" }]], [["respond", { kind: "chat", text: "Please click Approve." }]]),
  });
  const [a] = await db.query("SELECT id, idempotency_key FROM actions WHERE ws = $1", [ws]);
  await decideAction(db, ws, { actionId: a.id, key: a.idempotency_key, decision: "approve", chaos: true });
  const wrong = "You have not received your money yet, because your refund request of ₹5,349.00 is currently waiting for approval.";
  const llm = scripted([["respond", { kind: "chat", text: wrong }]], [["respond", { kind: "chat", text: "The refund failed, no request is waiting for approval and a person has taken over." }]]);
  let first = "";
  const r = await runTurn(db, ws, session, "Did I get my money?", {
    ...keyword, llm: async (q) => { first ||= JSON.stringify(q.contents); return llm(q); },
  });
  assert.match(first, /did not go through after 3 attempts/);
  assert.match(llm.seen[1], /No refund request is waiting/);
  assert.equal(r.blocked, false);
});
