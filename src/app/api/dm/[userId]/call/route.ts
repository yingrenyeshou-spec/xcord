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
