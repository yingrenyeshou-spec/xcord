import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { DISAPPEAR_SECONDS_OPTIONS } from "@/lib/dmPrivacy";
import { pushGroupUpdated } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

// GET /api/groups/[id]/privacy — 自分のこのグループでのプライバシー設定。
// POST /api/groups/[id]/privacy { disappearSeconds?, screenshotProtection? } — 変更。
// disappearSeconds は送信者が送るメッセージの消去までの秒数 (0 = 消えない)。
// screenshotProtection はスクショ防止 (サーバーは保存・返却のみで、制御はクライアント側)。
// 設定はメンバーごと (GroupMember) に持つ。通知レベルと同じ考え方。
export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-12 連続スイープ 0541 グループ #12: 兄弟 GET と同じく
  // ユーザー単位 30回/分。従来は無制限だった。キーは POST の
  // group-privacy (10回/分) と分け、取得で変更枠を食わないようにする。
  if (isRateLimited(`group-privacy-get:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const member = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
    select: { notifyLevel: true, disappearSeconds: true, screenshotProtection: true },
  });
  if (!member) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  return NextResponse.json({
    level: member.notifyLevel,
    disappearSeconds: member.disappearSeconds,
    screenshotProtection: member.screenshotProtection,
  });
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-26 1341 #9: 連打で pushGroupUpdated が全員に撒かれ、全員の画面が
  // mutateGroup で再取得するのを防ぐ。グループ設定 PATCH と同じ書き方で、
  // ユーザー単位 10回/分まで。
  if (isRateLimited(`group-privacy:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "プライバシー設定の変更が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  // 2026-11-27 連続スイープ #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const data: { disappearSeconds?: number; screenshotProtection?: boolean } = {};
  if (body.disappearSeconds !== undefined) {
    const seconds = Number(body.disappearSeconds);
    if (!Number.isInteger(seconds) || !(DISAPPEAR_SECONDS_OPTIONS as readonly number[]).includes(seconds)) {
      return NextResponse.json(
        { error: "disappearSeconds は 0 / 10 / 60 / 3600 / 86400 / 604800 のいずれかです" },
        { status: 400 }
      );
    }
    data.disappearSeconds = seconds;
  }
  if (body.screenshotProtection !== undefined) {
    if (typeof body.screenshotProtection !== "boolean") {
      return NextResponse.json({ error: "screenshotProtection は boolean です" }, { status: 400 });
    }
    data.screenshotProtection = body.screenshotProtection;
  }
  const member = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
  });
  if (!member) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  // 2026-11-24 0541 #10: 認識できるフィールドが無いと data={} のまま
  // update され、Prisma のクライアント検証で弾かれて 500 になる。
  // グループ設定 PATCH (1341 #10) と同じガードで空なら 400 を返す。
  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "変更する項目がありません" }, { status: 400 });
  }
  // 2026-12-13 連続スイープ 0541 #29: 確認と更新の間に退出・キックされると
  // update が P2025 で 500 になっていた。updateMany の件数で判定する。
  const updated = await prisma.groupMember.updateMany({
    where: { conversationId: params.id, userId: session.user.id },
    data,
  });
  if (updated.count === 0) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  // 2026-11-19 13:41 #12: プライバシー変更を他のメンバーが見ている画面へ
  // 即時反映する (group:updated → mutateGroup())。設定自体は
  // メンバーごとの行だが、画面側の再取得で表示を揃えるための合図になる。
  pushGroupUpdated(params.id);
  return NextResponse.json({
    level: member.notifyLevel,
    disappearSeconds: data.disappearSeconds ?? member.disappearSeconds,
    screenshotProtection: data.screenshotProtection ?? member.screenshotProtection,
  });
}
