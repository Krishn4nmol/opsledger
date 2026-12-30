import { getDb, openLocal, type Db } from "../lib/db";
import type { Llm } from "../lib/gemini";
import { ensureWorkspace } from "../lib/seed";

let db: Promise<Db> | undefined;

export async function sandbox(): Promise<{ db: Db; ws: string; session: string }> {
  db ??= process.env.DATABASE_URL ? getDb() : openLocal();
  const ws = crypto.randomUUID();
  await ensureWorkspace(await db, ws);
  return { db: await db, ws, session: "session-test" };
}

type Call = [name: string, args: Record<string, unknown>];

export function scripted(...steps: Call[][]): Llm & { seen: string[] } {
  let i = 0;
  const fn = (async ({ contents }) => {
    fn.seen.push(JSON.stringify(contents[contents.length - 1]));
    const step = steps[Math.min(i++, steps.length - 1)];
    return { parts: step.map(([name, args]) => ({ functionCall: { name, args } })), tokensIn: 100, tokensOut: 10, retries: 0 };
  }) as Llm & { seen: string[] };
  fn.seen = [];
  return fn;
}

export const succeeded = async (d: Db, ws: string, order: string) =>
  (await d.query("SELECT * FROM refunds WHERE ws = $1 AND order_id = $2 AND status = 'succeeded'", [ws, order])).length;
export const settled = async (d: Db, ws: string) =>
  (await d.query("SELECT * FROM gateway_ledger WHERE ws = $1 AND status = 'settled'", [ws])).length;
export const shipment = async (d: Db, ws: string, order: string) =>
  (await d.query<{ status: string }>("SELECT status FROM shipments WHERE ws = $1 AND order_id = $2", [ws, order]))[0].status;
