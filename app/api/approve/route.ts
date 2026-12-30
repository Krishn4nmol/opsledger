import { z } from "zod";
import { appendMessage } from "@/lib/agent";
import { decideAction } from "@/lib/executor";
import { handle, workspace } from "@/lib/http";

export const maxDuration = 60;

const Body = z.strictObject({
  session: z.string().regex(/^[\w-]{8,64}$/),
  actionId: z.string().max(40),
  key: z.uuid(),
  decision: z.enum(["approve", "reject"]),
  chaos: z.boolean(),
});

export const POST = handle(async (req) => {
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return Response.json({ error: "Bad request" }, { status: 400 });
  const { db, ws } = await workspace();
  const { session, ...input } = body.data;
  const result = await decideAction(db, ws, input);
  if (!result.replay) await appendMessage(db, ws, session, { role: "system", text: result.message, at: new Date().toISOString() });
  return Response.json(result);
});
