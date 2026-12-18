import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isRateLimited } from "@/lib/rateLimit";

// 発表を1つ進める (REST 版)。ソケット (game:next) が切れている・
// 遅いときでも発表を進められるようにする。本体は server.js の
// advanceGameReveal (発表 index は server.js 内のインメモリ Map に
// しかないため global._gameRevealNext 経由で呼ぶ)。
export async function POST(_req: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await context.params;
  // INPUT #12: 発表進行の連打防止 (ホスト単位 60回/分)。
  // 2026-11-27 日次 #6: Crowd は最大 30 チェーンで発表に 30 回の next を
  // 要するため、10回/分では発表が途中で止まる (ソケット版も同じ)。
  if (isRateLimited(`game:next:${session.user.id}`, 60, 60_000)) return NextResponse.json({ error: "進行回数が多すぎます" }, { status: 429 });
  const fn = (globalThis as any)._gameRevealNext;
  if (typeof fn !== "function") return NextResponse.json({ error: "failed" }, { status: 500 });
  const res = await fn(id, session.user.id);
  if (res?.ok) return NextResponse.json(res);
  // 2026-12-18 日次 #17: advanceGameReveal のチャンネル権限チェック
  // (denied) も 403 で返す。
  const status = res?.error === "not-found" ? 404
    : res?.error === "not-host" || res?.error === "denied" ? 403
    : 409;
  return NextResponse.json({ error: res?.error || "failed" }, { status });
}
