import { handle, workspace } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  const id = new URL(req.url).searchParams.get("turn") ?? "";
  const { db, ws } = await workspace();
  const [turn] = await db.query(
    "SELECT id, latency_ms, tokens_in, tokens_out, cost_usd, trace FROM turns WHERE ws = $1 AND id = $2 AND finished", [ws, id],
  );
  return turn ? Response.json(turn) : Response.json({ error: "Not found" }, { status: 404 });
});
