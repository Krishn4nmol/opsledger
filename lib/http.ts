import { cookies } from "next/headers";
import { getDb, type Db } from "./db";
import { ensureWorkspace } from "./seed";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// Each browser gets its own copy of the seed data, so reviewers do not change each other's orders.
export async function workspace(): Promise<{ db: Db; ws: string }> {
  const jar = await cookies();
  let ws = jar.get("ops_ws")?.value ?? "";
  if (!UUID.test(ws)) {
    ws = crypto.randomUUID();
    jar.set("ops_ws", ws, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 7 * 86_400, path: "/" });
  }
  const db = await getDb();
  await ensureWorkspace(db, ws);
  return { db, ws };
}

export function handle(fn: (req: Request) => Promise<Response>) {
  return async (req: Request) => {
    try {
      return await fn(req);
    } catch (e) {
      console.error(e);
      return Response.json({ error: "Something went wrong on the server. Reload to see the current state." }, { status: 500 });
    }
  };
}
