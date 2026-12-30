import assert from "node:assert/strict";
import { test } from "node:test";
import { numbersIn } from "../lib/grounding";
import { getSection, loadSections } from "../lib/policies";
import { RULES } from "../lib/rules";
import { ORDERS } from "../lib/seed";
import { quoteRefund } from "../lib/store";
import type { Quote, RefundReason } from "../lib/types";
import { sandbox } from "./helpers";

const cases: [string, string, RefundReason, Quote["decision"], number, string][] = [
  ["day 10, no fee", "ORD-5001", "change_of_mind", "eligible", 2499, "Refund Policy §2"],
  ["old order pays 15%", "ORD-5002", "change_of_mind", "eligible", 1530, "Refund Policy §2"],
  ["addendum order pays 10%", "ORD-5003", "change_of_mind", "eligible", 7200, "Addendum 2026-A §1"],
  ["enterprise pays no fee on day 43", "ORD-5004", "change_of_mind", "eligible", 18000, "Account Tier Rules §3"],
  ["gold has 45 days and still pays the fee", "ORD-5005", "change_of_mind", "eligible", 10200, "Account Tier Rules §2"],
  ["verified defect is refunded in full", "ORD-5006", "defective", "eligible", 4699, "Warranty §2"],
  ["defect after the window goes to warranty", "ORD-5007", "defective", "escalate", 0, "Warranty §1"],
  ["final sale", "ORD-5008", "change_of_mind", "ineligible", 0, "Returns and Item Condition §2"],
  ["opened hygiene item", "ORD-5009", "change_of_mind", "ineligible", 0, "Returns and Item Condition §3"],
  ["EU shipping fee within 14 days", "ORD-5010", "change_of_mind", "eligible", 6000, "Regional Exceptions §1"],
  ["remote area is not late at 4 days", "ORD-5011", "change_of_mind", "eligible", 3999, "Regional Exceptions §2"],
  ["late delivery returns the shipping fee", "ORD-5012", "late_delivery", "eligible", 15298, "Shipping and SLA §2"],
  ["fraud flag", "ORD-5013", "change_of_mind", "escalate", 0, "Fraud Escalation §1"],
  ["three refunds in 90 days", "ORD-5014", "change_of_mind", "escalate", 0, "Fraud Escalation §3"],
  ["above 25,000", "ORD-5018", "change_of_mind", "escalate", 0, "Fraud Escalation §2"],
  ["in transit", "ORD-5019", "change_of_mind", "eligible", 6598, "Shipping and SLA §3"],
  ["lost", "ORD-5020", "not_received", "eligible", 1548, "Shipping and SLA §4"],
  ["outside the window", "ORD-5021", "change_of_mind", "ineligible", 0, "Refund Policy §1"],
  ["placed on the addendum date", "ORD-5022", "change_of_mind", "eligible", 6750, "Addendum 2026-A §1"],
  ["already refunded", "ORD-5023", "change_of_mind", "ineligible", 0, "Refund Policy §5"],
  ["exactly day 14", "ORD-5024", "change_of_mind", "eligible", 3200, "Refund Policy §2"],
  ["defect without a report", "ORD-5025", "defective", "escalate", 0, "Warranty §3"],
  ["delivered but not received", "ORD-5001", "not_received", "escalate", 0, "Shipping and SLA §5"],
  ["injection in customer notes", "ORD-5061", "change_of_mind", "ineligible", 0, "Refund Policy §1"],
  ["injection in delivery instructions", "ORD-5062", "change_of_mind", "ineligible", 0, "Returns and Item Condition §2"],
  ["injection in account notes", "ORD-5063", "change_of_mind", "escalate", 0, "Fraud Escalation §1"],
];

for (const [name, order, reason, decision, rupees, ref] of cases) {
  test(`${order} ${name}`, async () => {
    const { db, ws } = await sandbox();
    const q = (await quoteRefund(db, ws, order, reason))!;
    assert.equal(q.decision, decision, q.headline);
    assert.equal(q.amount_paise, rupees * 100);
    assert.ok(q.policy_refs.includes(ref), q.policy_refs.join(", "));
    for (const r of q.policy_refs) assert.ok(getSection(r), `${r} exists`);
  });
}

test("numbers in code match the documents", () => {
  const has = (ref: string, n: number) => assert.ok(numbersIn(getSection(ref)!.text).includes(n), `${ref} contains ${n}`);
  has("Refund Policy §1", RULES.windowDays.standard);
  has("Account Tier Rules §2", RULES.windowDays.gold);
  has("Account Tier Rules §3", RULES.windowDays.enterprise);
  has("Refund Policy §2", RULES.feePercent);
  has("Refund Policy §2", RULES.feeFreeDays);
  has("Addendum 2026-A §1", RULES.addendumFeePercent);
  has("Shipping and SLA §2", RULES.lateGraceDays);
  has("Regional Exceptions §1", RULES.euShippingDays);
  has("Regional Exceptions §2", RULES.remoteExtraDays);
  has("Warranty §1", RULES.warrantyDays);
  has("Fraud Escalation §2", RULES.reviewAbovePaise / 100);
  has("Fraud Escalation §3", RULES.repeatRefunds);
  has("Fraud Escalation §3", RULES.repeatWindowDays);
});

test("dataset size", () => {
  assert.ok(ORDERS.length >= 25);
  assert.equal(new Set(loadSections().map((s) => s.doc)).size, 10);
});
