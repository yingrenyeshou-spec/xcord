import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pushUnreadChanged } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";

// POST /api/groups/[id]/read → グループDMを既読にする(開いたまま新着を受信した時にも呼ばれる)
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-13 連続スイープ 0141 #4: DM既読と同じく、パラメータ長を
  // RL キー作成前に制限する (バケット量産・認証系追い出し防止)。
  if (typeof params.id !== "string" || params.id.length > 128) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  // 2026-11-29 連続スイープ 2141 #4: DM既読と同じく 10回/分まで。
  // 呼ぶたびに DB 書き込み＋pushUnreadChanged が走るため。
  if (isRateLimited(`group-read:${session.user.id}:${params.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "既読の更新が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-16 連続スイープ 2141 #11: upToCreatedAt で既読範囲を限定する。
  // 従来は常に lastReadAt=now で、429 リトライ (61秒後) の再送がその間に
  // 届いた未見の新着まで既読化していた。クライアントは markRead した
  // 時点の時刻を送り、リトライでも同じ上限を保持する。ボディ無し
  // (一覧からの明示的な既読化など従来呼び出し) は従来どおり now。
  // 未来時刻はサーバー時刻に丸め、既読位置は後退させない。
  let upTo = new Date();
  try {
    const raw = await req.text();
    if (raw) {
      const body = JSON.parse(raw) as Record<string, unknown> | null;
      const parsed = typeof body?.upToCreatedAt === "string" ? Date.parse(body.upToCreatedAt) : NaN;
      if (!Number.isNaN(parsed)) upTo = new Date(Math.min(parsed, Date.now()));
    }
  } catch {
    // 不正なボディは従来どおり now 扱い (既読化自体は止めない)。
  }
  const member = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
    select: { userId: true },
  });
  if (!member) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  const res = await prisma.groupMember.updateMany({
    where: {
      conversationId: params.id,
      userId: session.user.id,
      OR: [{ lastReadAt: null }, { lastReadAt: { lt: upTo } }],
    },
    data: { lastReadAt: upTo },
  });
  if (res.count > 0) {
    pushUnreadChanged([session.user.id], { kind: "group", conversationId: params.id });
  }
  return NextResponse.json({ ok: true });
}
