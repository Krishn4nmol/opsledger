export type Tier = "standard" | "gold" | "enterprise";
export type Region = "IN" | "IN-REMOTE" | "EU";
export type ShipmentStatus = "processing" | "in_transit" | "delivered" | "lost" | "cancelled";
export type RefundReason = "change_of_mind" | "defective" | "not_received" | "late_delivery";

export interface Account {
  id: string;
  name: string;
  tier: Tier;
  region: Region;
  fraud_flag: boolean;
  notes: string;
}

export interface Order {
  id: string;
  account_id: string;
  item: string;
  price_paise: number;
  shipping_paise: number;
  placed_on: string;
  status: "open" | "cancelled" | "refunded";
  final_sale: boolean;
  hygiene_opened: boolean;
  defect_verified: boolean;
  customer_notes: string;
}

export interface Shipment {
  order_id: string;
  status: ShipmentStatus;
  promised_on: string;
  delivered_on: string | null;
  delivery_instructions: string;
}

export interface Refund {
  id: string;
  order_id: string;
  amount_paise: number;
  status: "processing" | "succeeded" | "failed";
  idempotency_key: string;
  created_on: string;
}

export interface Quote {
  order_id: string;
  decision: "eligible" | "ineligible" | "escalate";
  reason: RefundReason;
  headline: string;
  calculation: string[];
  amount_paise: number;
  cancels_shipment: boolean;
  policy_refs: string[];
}

export interface Action {
  id: string;
  session_id: string;
  order_id: string;
  amount_paise: number;
  quote: Quote;
  idempotency_key: string;
  status: "proposed" | "executing" | "completed" | "compensated" | "rejected" | "withdrawn" | "expired";
  result: string | null;
}

export interface Escalation {
  id: string;
  session_id: string;
  order_id: string | null;
  kind: "policy_gap" | "review" | "refund_failure" | "user_request";
  summary: string;
}

export interface TraceStep {
  type: "llm" | "retrieval" | "tool" | "grounding" | "backend";
  name: string;
  ms: number;
  input?: unknown;
  output?: unknown;
  retries?: number;
  tokens?: { in: number; out: number };
}

export interface ChatMessage {
  role: "user" | "agent" | "system";
  text: string;
  at: string;
  turnId?: string;
  blocked?: boolean;
}
