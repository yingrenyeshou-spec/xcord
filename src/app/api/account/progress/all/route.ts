// GET /api/account/progress/all → { ok, progress: { [game]: data } }
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUserId, unauth } from "@/lib/accountSyncServer";

export async function GET() {
  const userId = await requireUserId();
  if (!userId) return unauth();

  const rows = await prisma.gameProgress.findMany({ where: { userId } });
  const progress: Record<string, unknown> = {};
  for (const row of rows) progress[row.game] = row.data;
  return NextResponse.json({ ok: true, progress });
}
