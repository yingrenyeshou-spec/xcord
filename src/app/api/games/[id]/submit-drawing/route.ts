import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { submitGameStep } from "@/lib/gameApi";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

// 提出の REST 版 (絵)。ソケット (game:submit-drawing) が切れている・
// 遅いときでも提出できるようにする。検証・upsert は gameApi.ts の
// submitGameStep (ソケット側と同一)。imageUrl は /api/upload 経由の
// PNG の URL (ImageKit 設定時はそのホストに限定)。
// Animation の描画提出は body.frames (3 件) を渡す (B班が振り分ける)。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await context.params;
  // 2026-11-27 連続スイープ #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any = {};
  try { body = (await parseJsonBody(req)) ?? {}; } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    body = {};
  }
  const res = await submitGameStep({ gameId: id, userId: session.user.id, kind: "drawing", imageUrl: body.imageUrl, frames: body.frames });
  if (res.ok) return NextResponse.json({ ok: true, gameId: id, submitted: true });
  const status = res.error === "not-found" ? 404
    : res.error === "rate-limited" ? 429
    : res.error === "invalid-image" ? 400
    : 409;
  return NextResponse.json({ error: res.error }, { status });
}
