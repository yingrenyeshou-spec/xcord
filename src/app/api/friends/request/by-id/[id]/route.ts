import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pairIds } from "@/lib/friends";

// PATCH /api/friends/request/by-id/[id] → 申請に対する承認/却下
// body.action = "accept" | "reject" | "cancel"
export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "");
  const fr = await prisma.friendRequest.findUnique({ where: { id: params.id } });
  if (!fr || fr.status !== "pending") return NextResponse.json({ error: "申請が見つかりません" }, { status: 404 });

  if (action === "cancel") {
    if (fr.senderId !== me) return NextResponse.json({ error: "申請者のみキャンセル可能" }, { status: 403 });
    await prisma.friendRequest.update({ where: { id: fr.id }, data: { status: "rejected", resolvedAt: new Date() } });
    return NextResponse.json({ ok: true });
  }
  if (action === "reject") {
    if (fr.receiverId !== me) return NextResponse.json({ error: "受信者のみ拒否可能" }, { status: 403 });
    await prisma.friendRequest.update({ where: { id: fr.id }, data: { status: "rejected", resolvedAt: new Date() } });
    return NextResponse.json({ ok: true });
  }
  if (action === "accept") {
    if (fr.receiverId !== me) return NextResponse.json({ error: "受信者のみ承認可能" }, { status: 403 });
    // 2026-12-06 連続スイープ 0741 #1: 承認時にブロック関係があれば 403
    // にする。フォロー申請の承認 (follow-requests/[id]/route.ts) と同形。
    // ブロック中に承認すると、ブロックが消したはずの Friendship が復活する。
    const blockedRelation = await prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: me, blockedId: fr.senderId },
          { blockerId: fr.senderId, blockedId: me },
        ],
      },
      select: { id: true },
    });
    if (blockedRelation) {
      return NextResponse.json({ error: "ブロック関係のため承認できません" }, { status: 403 });
    }
    const [userAId, userBId] = pairIds(fr.senderId, fr.receiverId);
    await prisma.$transaction([
      prisma.friendship.upsert({
        where: { userAId_userBId: { userAId, userBId } },
        update: {},
        create: { userAId, userBId, source: "manual" },
      }),
      prisma.friendRequest.update({ where: { id: fr.id }, data: { status: "accepted", resolvedAt: new Date() } }),
      // 2026-12-06 日次スイープ #16: 友達承認で DM を解錠する。DM 可否は
      // フォロー基準のため、Friendship だけでは DM 承認バナーが出続けた。
      // 両方向 accepted を立てる（片方向だけだと逆方向の初回送信が
      // ensureDMRequest の逆 accepted 判定に依存する）。直接 upsert のため
      // #2 の却下クールダウン（ensureDMRequest 内だけ）と衝突しない。
      // 却下済み行があっても承認で上書きし、declinedAt を消す。
      prisma.dMRequest.upsert({
        where: { fromUserId_toUserId: { fromUserId: fr.senderId, toUserId: fr.receiverId } },
        create: { fromUserId: fr.senderId, toUserId: fr.receiverId, status: "accepted" },
        update: { status: "accepted", declinedAt: null },
      }),
      prisma.dMRequest.upsert({
        where: { fromUserId_toUserId: { fromUserId: fr.receiverId, toUserId: fr.senderId } },
        create: { fromUserId: fr.receiverId, toUserId: fr.senderId, status: "accepted" },
        update: { status: "accepted", declinedAt: null },
      }),
    ]);
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "action は accept | reject | cancel" }, { status: 400 });
}
