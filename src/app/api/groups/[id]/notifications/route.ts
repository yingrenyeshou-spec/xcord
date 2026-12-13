import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { isRateLimited } from "@/lib/rateLimit";

const VALID_LEVELS = new Set(["all", "mentions", "none"]);

// 自分のこのグループでの通知レベルを取得
export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-12 連続スイープ 0541 グループ #12: 兄弟 GET と同じく
  // ユーザー単位 30回/分。従来は無制限だった。キーは PATCH の
  // group-notify (10回/分) と分け、取得で変更枠を食わないようにする。
  if (isRateLimited(`group-notify-get:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const member = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
    select: { notifyLevel: true },
  });
  if (!member) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  return NextResponse.json({ level: member.notifyLevel });
}

// 自分のこのグループでの通知レベルを変更(all: すべて通知 / mentions: メンションのみ / none: 通知しない)
export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-12-10 連続スイープ 0541 #14: 兄弟ルート (プライバシー POST・
  // グループ設定 PATCH・ピン POST) と同じく 10回/分まで。無いと通知レベル
  // の連打で DB 書き込みを繰り返せた。
  if (isRateLimited(`group-notify:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "通知設定の変更が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  // 2026-11-29 連続スイープ 2141 #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const level = typeof body.level === "string" ? body.level : "";
  if (!VALID_LEVELS.has(level)) {
    return NextResponse.json({ error: "levelは all / mentions / none のいずれかである必要があります" }, { status: 400 });
  }

  const member = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
  });
  if (!member) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });

  // 2026-12-13 連続スイープ 0541 #29: 確認と更新の間に退出・キックされると
  // update が P2025 で 500 になっていた。updateMany の件数で判定する。
  const updated = await prisma.groupMember.updateMany({
    where: { conversationId: params.id, userId: session.user.id },
    data: { notifyLevel: level },
  });
  if (updated.count === 0) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  return NextResponse.json({ level });
}
