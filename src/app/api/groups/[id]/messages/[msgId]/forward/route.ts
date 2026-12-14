import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/dmCrypto";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isRateLimited } from "@/lib/rateLimit";
import { forwardToDm, forwardToGroup, stripForwardControlChars } from "@/lib/messageForward";

// POST /api/groups/[id]/messages/[msgId]/forward
// body: { userId } | { groupId }
// グループDMのメッセージを別の DM・グループDMへ転送する（本文・添付を複写）。
// チャンネル宛てはチャンネル画面の転送経路を使うため、ここでは受け付けない。
// 2026-12-09 日次 #7。
export async function POST(req: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  // 2026-12-14 連続スイープ 0941 #6: 試行用 RL を認証直後・ボディ解析
  // 前に消費する。従来は DB 照会の後にしか制限が無く、不存在 ID 等への
  // 失敗試行が枠を消費せず無制限に DB を叩けた (転送3経路共通)。
  if (isRateLimited(`forward-attempt:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "転送回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const member = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId: me } },
    select: { userId: true },
  });
  if (!member) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });

  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const targetUserId = typeof body.userId === "string" ? body.userId : "";
  const targetGroupId = typeof body.groupId === "string" ? body.groupId : "";
  if (body.channelId) return NextResponse.json({ error: "チャンネルへの転送はチャンネル画面から行ってください" }, { status: 400 });
  if ((targetUserId ? 1 : 0) + (targetGroupId ? 1 : 0) !== 1) {
    return NextResponse.json({ error: "転送先が必要です" }, { status: 400 });
  }

  const source = await prisma.groupMessage.findFirst({
    where: { id: params.msgId, conversationId: params.id, AND: [notExpiredWhere()] },
  });
  if (!source) return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  // 2026-12-09 連続スイープ 2141 #3 [Low]: システムメッセージは転送できない。
  // 履歴行を別会話へ持ち込むと偽の履歴に見えるため。
  if (source.isSystem) return NextResponse.json({ error: "システムメッセージは転送できません" }, { status: 403 });
  // 2026-12-12 連続スイープ 2141 #16: 元送信者とブロック関係がある
  // メッセージは転送できない。履歴・検索・ピンでは除外され、返信・
  // リアクション・DM転送も弾くのに、グループ転送だけ素通りで、
  // ブロックした相手の本文・添付を別会話へ持ち出せた。DM転送と同じ
  // 双方向確認・同じ文言にする (自分のメッセージは対象外)。
  if (source.senderId !== me) {
    const block = await prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: me, blockedId: source.senderId },
          { blockerId: source.senderId, blockedId: me },
        ],
      },
      select: { id: true },
    });
    if (block) return NextResponse.json({ error: "ブロック関係のため転送できません" }, { status: 403 });
  }

  const decrypted = decrypt(source.content ?? "");
  // 2026-12-11 連続スイープ 0541 DM #2: 復号できない暗号文は転送しない
  // （DM 転送ルートと同型。decrypt は失敗時に暗号文をそのまま返す）。
  if (decrypted.startsWith("dm1:") || decrypted.startsWith("dm2:")) {
    return NextResponse.json({ error: "復号できないメッセージは転送できません" }, { status: 400 });
  }
  const content = stripForwardControlChars(decrypted);
  const images: string[] = Array.isArray(source.images) ? source.images : [];
  const result = targetUserId
    ? await forwardToDm(me, targetUserId, content, images, source.imageUrl, source.expiresAt)
    : await forwardToGroup(me, targetGroupId, content, images, source.imageUrl, source.expiresAt);
  if (result.ok === false) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(result.message);
}
