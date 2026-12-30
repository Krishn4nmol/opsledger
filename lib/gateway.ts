import type { Queryable } from "./db";

export class GatewayError extends Error {
  constructor(public code: "unavailable" | "timeout" | "voided") {
    super({ unavailable: "503 Service Unavailable", timeout: "Request timed out", voided: "Key was voided" }[code]);
  }
}

export type Fault = "none" | "503_twice" | "timeout" | "timeout_after_commit";

export const CHAOS_ORDERS: Record<string, Fault> = { "ORD-5031": "503_twice", "ORD-5042": "timeout" };

const TIMEOUT_MS = 300;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Stands in for a payment provider. It has its own ledger, so our refunds table and the provider can disagree.
export class PaymentGateway {
  constructor(private q: Queryable, private ws: string, private fault: Fault = "none") {}

  async refund(key: string, amountPaise: number, attempt: number): Promise<void> {
    if (this.fault === "503_twice" && attempt <= 2) throw new GatewayError("unavailable");
    if (this.fault === "timeout") {
      await wait(TIMEOUT_MS);
      throw new GatewayError("timeout");
    }
    await this.q.query(
      "INSERT INTO gateway_ledger (ws, idempotency_key, amount_paise, status) VALUES ($1, $2, $3, 'settled') ON CONFLICT DO NOTHING",
      [this.ws, key, amountPaise],
    );
    if ((await this.status(key)) === "void") throw new GatewayError("voided");
    if (this.fault === "timeout_after_commit") {
      await wait(TIMEOUT_MS);
      throw new GatewayError("timeout");
    }
  }

  async status(key: string): Promise<"settled" | "void" | "not_found"> {
    const [row] = await this.q.query<{ status: "settled" | "void" }>(
      "SELECT status FROM gateway_ledger WHERE ws = $1 AND idempotency_key = $2",
      [this.ws, key],
    );
    return row?.status ?? "not_found";
  }

  // Blocks a late arrival of a timed out request. Returns "settled" if the money had already moved.
  async voidKey(key: string): Promise<"settled" | "void"> {
    await this.q.query(
      "INSERT INTO gateway_ledger (ws, idempotency_key, amount_paise, status) VALUES ($1, $2, 0, 'void') ON CONFLICT DO NOTHING",
      [this.ws, key],
    );
    return (await this.status(key)) as "settled" | "void";
  }
}
