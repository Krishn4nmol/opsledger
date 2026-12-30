import { handle, workspace } from "@/lib/http";
import { resetWorkspace } from "@/lib/seed";

export const POST = handle(async () => {
  const { db, ws } = await workspace();
  await resetWorkspace(db, ws);
  return Response.json({ ok: true });
});
