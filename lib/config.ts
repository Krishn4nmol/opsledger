// The seed data is fixed, so the business date is fixed too. This keeps refund windows and evals repeatable.
export const OPS_TODAY = "2026-12-30";

export const LIMITS = {
  agentSteps: 6,
  searchesPerTurn: 2,
  turnMs: 45_000,
  messageChars: 2000,
  turnsPer10Min: 30,
  refundAttempts: 3,
  staleActionMs: 60_000,
};

export type RetrievalMode = "hybrid" | "keyword";
