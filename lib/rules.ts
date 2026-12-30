import { daysBetween, inr, percentOf } from "./money";
import type { Account, Order, Quote, Refund, RefundReason, Shipment } from "./types";

export const RULES = {
  windowDays: { standard: 30, gold: 45, enterprise: 60 },
  feeFreeDays: 14,
  feePercent: 15,
  addendumFeePercent: 10,
  addendumFrom: "2026-12-01",
  lateGraceDays: 2,
  remoteExtraDays: 3,
  euShippingDays: 14,
  warrantyDays: 365,
  reviewAbovePaise: 25_000_00,
  repeatRefunds: 3,
  repeatWindowDays: 90,
} as const;

export interface EligibilityInput {
  order: Order;
  account: Account;
  shipment: Shipment;
  orderRefunds: Refund[];
  accountRefunds: Refund[];
  hasOpenFailure: boolean;
  reason: RefundReason;
  today: string;
}

export function evaluate(input: EligibilityInput): Quote {
  const { order, account, shipment, today, reason } = input;
  const calculation: string[] = [];

  const result = (
    decision: Quote["decision"],
    headline: string,
    policy_refs: string[],
    amount_paise = 0,
    cancels_shipment = false,
  ): Quote => ({ order_id: order.id, decision, reason, headline, calculation, amount_paise, cancels_shipment, policy_refs });

  const paid = input.orderRefunds.find((r) => r.status === "succeeded");
  if (paid) {
    return result("ineligible", `Already refunded ${inr(paid.amount_paise)} on ${paid.created_on}.`, ["Refund Policy §5"]);
  }
  if (input.orderRefunds.some((r) => r.status === "processing")) {
    return result("ineligible", "A refund for this order is already being processed.", ["Refund Policy §5"]);
  }
  if (input.hasOpenFailure) {
    return result("ineligible", "An earlier refund attempt failed and a person is handling this order.", [
      "Escalation and Approvals §3",
    ]);
  }
  if (account.fraud_flag) {
    return result("escalate", "The account has a fraud flag, so the risk team must review it.", ["Fraud Escalation §1"]);
  }

  const recent = input.accountRefunds.filter(
    (r) => r.status === "succeeded" && daysBetween(r.created_on, today) <= RULES.repeatWindowDays,
  ).length;
  if (recent >= RULES.repeatRefunds) {
    return result(
      "escalate",
      `The account has ${recent} refunds in the last ${RULES.repeatWindowDays} days, so it needs manual review.`,
      ["Fraud Escalation §3"],
    );
  }

  const finish = (amount: number, headline: string, refs: string[], cancels = false): Quote => {
    calculation.push(`Refund total: ${inr(amount)}`);
    if (amount > RULES.reviewAbovePaise) {
      return result(
        "escalate",
        `The refund would be ${inr(amount)}, above the ${inr(RULES.reviewAbovePaise)} limit, so an operations lead must review it.`,
        [...refs, "Fraud Escalation §2"],
      );
    }
    return result("eligible", headline, refs, amount, cancels);
  };

  calculation.push(`Item price: ${inr(order.price_paise)}`);
  const full = order.price_paise + order.shipping_paise;

  if (shipment.status === "processing" || shipment.status === "in_transit") {
    calculation.push(`Shipping fee refunded: ${inr(order.shipping_paise)}`);
    return finish(full, "Not delivered yet, so the shipment can be cancelled and the order refunded in full.", ["Shipping and SLA §3"], true);
  }
  if (shipment.status === "lost") {
    calculation.push(`Shipping fee refunded: ${inr(order.shipping_paise)}`);
    return finish(full, "The shipment is lost, so the order can be refunded in full.", ["Shipping and SLA §4"]);
  }
  if (shipment.status === "cancelled" || !shipment.delivered_on) {
    return result("escalate", "The shipment is cancelled with no refund on record, so a person must check it.", [
      "Escalation and Approvals §2",
    ]);
  }

  const days = daysBetween(shipment.delivered_on, today);
  const windowDays = RULES.windowDays[account.tier];
  const windowRef = { standard: "Refund Policy §1", gold: "Account Tier Rules §2", enterprise: "Account Tier Rules §3" }[account.tier];
  calculation.push(`Days since delivery: ${days}`);

  if (reason === "not_received") {
    return result("escalate", "The carrier shows a delivery, so a person must investigate.", ["Shipping and SLA §5"]);
  }

  if (order.defect_verified) {
    if (days <= windowDays) {
      calculation.push(`Shipping fee refunded: ${inr(order.shipping_paise)}`, "Restocking fee: none, verified defect");
      return finish(full, "Verified defect inside the refund window, so it can be refunded in full with no restocking fee.", ["Warranty §2", windowRef]);
    }
    if (days <= RULES.warrantyDays) {
      return result(
        "escalate",
        `The ${windowDays} day refund window has closed, but the defect is under warranty. A person will arrange repair or replacement, not a refund.`,
        ["Warranty §1", windowRef],
      );
    }
    return result("ineligible", "Both the refund window and the warranty have ended.", ["Warranty §1", windowRef]);
  }
  if (reason === "defective" && days <= RULES.warrantyDays) {
    return result("escalate", "There is no inspection report for this defect, so a person must arrange an inspection.", ["Warranty §3"]);
  }

  if (order.final_sale) {
    return result("ineligible", "Final sale items cannot be refunded after delivery.", ["Returns and Item Condition §2"]);
  }
  if (order.hygiene_opened) {
    return result("ineligible", "Opened hygiene products cannot be refunded after delivery.", ["Returns and Item Condition §3"]);
  }
  if (days > windowDays) {
    return result("ineligible", `Delivered ${days} days ago, outside the ${windowDays} day refund window.`, [windowRef]);
  }

  const refs = [windowRef];
  let fee = 0;
  if (days <= RULES.feeFreeDays) {
    calculation.push(`Restocking fee: none, within ${RULES.feeFreeDays} days [Refund Policy §2]`);
    refs.push("Refund Policy §2");
  } else if (account.tier === "enterprise") {
    calculation.push("Restocking fee: none, Enterprise account [Account Tier Rules §3]");
  } else {
    const isNewRate = order.placed_on >= RULES.addendumFrom;
    const percent = isNewRate ? RULES.addendumFeePercent : RULES.feePercent;
    fee = percentOf(order.price_paise, percent);
    calculation.push(`Restocking fee: ${percent}% = ${inr(fee)} [${isNewRate ? "Addendum 2026-A §1" : "Refund Policy §2"}]`);
    refs.push("Refund Policy §2");
    refs.push("Addendum 2026-A §1");
  }

  let shipping = 0;
  const grace = RULES.lateGraceDays + (account.region === "IN-REMOTE" ? RULES.remoteExtraDays : 0);
  const daysLate = daysBetween(shipment.promised_on, shipment.delivered_on);
  if (daysLate > grace) {
    shipping = order.shipping_paise;
    refs.push("Shipping and SLA §2");
    calculation.push(`Shipping fee refunded: ${inr(shipping)}, delivered ${daysLate} days late [Shipping and SLA §2]`);
  } else if (account.region === "EU" && days <= RULES.euShippingDays) {
    shipping = order.shipping_paise;
    refs.push("Regional Exceptions §1");
    calculation.push(`Shipping fee refunded: ${inr(shipping)}, EU customer within ${RULES.euShippingDays} days [Regional Exceptions §1]`);
  } else {
    refs.push("Refund Policy §3");
    calculation.push("Shipping fee: not refunded [Refund Policy §3]");
    if (daysLate > RULES.lateGraceDays) refs.push("Regional Exceptions §2");
  }

  return finish(order.price_paise - fee + shipping, `Eligible, inside the ${windowDays} day refund window.`, refs);
}
