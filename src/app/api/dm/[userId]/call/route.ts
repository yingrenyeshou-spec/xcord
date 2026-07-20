import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { areFriends } from "@/lib/friends";

// 通話ボタンが押された時の最終ゲート(プロフィール UI が Friend でない時のブロックをすり抜けても API 側で止める)
export async function POST(req: Request, { params }: { params: { userId: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const target = await prisma.user.findUnique({ where: { id: params.userId }, select: { id: true } });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === session.user.id) return NextResponse.json({ error: "自分自身には通話できません" }, { status: 400 });

  if (!(await areFriends(session.user.id, target.id))) {
    return NextResponse.json({ error: "フレンド同士のみ通話できます" }, { status: 403 });
  }
  const body = await req.json().catch(() => ({}));
  return NextResponse.json({ ok: true, video: !!body.video });
}

// 通話状態の更新 (answer / end) を DB に記録して、両者の DM に「不在着信」「何分電話したか」を表示できるようにする。
// status: "answer" / "end"
export async function PATCH(req: Request, { params }: { params: { userId: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const callId = String(body.callId || "");
  const action = String(body.action || "");
  const finalStatus = String(body.status || "completed");
  const durationSec = Number(body.durationSec || 0);
  if (!callId || !action) return NextResponse.json({ error: "パラメータ不足" }, { status: 400 });

  // 自分宛の通話ログを「自分が受信側」として探す。発信者 (from) は callId に含まれるので
  // 反転パターンも探す。
  const meId = session.user.id;
  const otherId = params.userId;

  const record = await prisma.dMCallLog.findFirst({
    where: { id: callId, OR: [{ fromId: meId, toId: otherId }, { fromId: otherId, toId: meId }] },
  });
  if (!record) return NextResponse.json({ ok: false, notFound: true });

  if (action === "answer") {
    await prisma.dMCallLog.update({
      where: { id: record.id },
      data: { answeredAt: new Date(), status: record.status === "missed" ? "completed" : record.status },
    });
  } else if (action === "end") {
    await prisma.dMCallLog.update({
      where: { id: record.id },
      data: {
        status: finalStatus,
        endedAt: new Date(),
        durationSec: Math.max(0, Math.floor(durationSec)),
      },
    });
  }
  return NextResponse.json({ ok: true });
}
