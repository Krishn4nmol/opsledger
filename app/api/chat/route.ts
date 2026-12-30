import { z } from "zod";
import { runTurn } from "@/lib/agent";
import { LIMITS } from "@/lib/config";
import { handle, workspace } from "@/lib/http";
import { newId } from "@/lib/store";

export const maxDuration = 60;

const Body = z.strictObject({
  session: z.string().regex(/^[\w-]{8,64}$/),
  message: z.string().trim().min(1).max(LIMITS.messageChars),
});

export const POST = handle(async (req) => {
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Message is empty or too long." }, { status: 400 });
  const { db, ws } = await workspace();

  const [used] = await db.query<{ mine: number; today: number }>(
    `SELECT count(*) FILTER (WHERE ws = $1 AND created_at > now() - interval '10 minutes')::int AS mine,
            count(*)::int AS today FROM turns WHERE created_at > now() - interval '1 day'`,
    [ws],
  );
  if (used.mine >= LIMITS.turnsPer10Min) return Response.json({ error: "Too many messages. Wait a few minutes." }, { status: 429 });
  if (used.today >= Number(process.env.DAILY_TURN_LIMIT || 150)) {
    return Response.json({ error: "The demo has reached its daily message limit." }, { status: 429 });
  }
  const turnId = newId("TRN");
  await db.query("INSERT INTO turns (id, ws, session_id) VALUES ($1, $2, $3)", [turnId, ws, body.data.session]);
  return Response.json(await runTurn(db, ws, body.data.session, body.data.message, { turnId }));
});
