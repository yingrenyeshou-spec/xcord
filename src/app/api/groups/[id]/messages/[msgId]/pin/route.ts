import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/dmCrypto";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { pushGroupMessageEdited } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";

// 2026-12-11 連続スイープ 1341 #9: グループメッセージのピン留め
// (チャンネルの PATCH /api/channels/[id]/messages/[msgId] { pinned } と同型の
// 考え方。グループ側は専用ルート POST /pin に分ける)。
// 権限は送信者本人または管理人・オーナー。1グループにつき 50 件まで
// (チャンネルと同じく Discord と同じ上限)。
async function ensureMember(conversationId: string, userId: string) {
  const member = await prisma.groupMember.findUnique({ where: { conversationId_userId: { conversationId, userId } } });
  return !!member;
}

// 編集ルートと同じく、ブロック関係がある場合は部屋全体への emit では
// 本文がブロック相手へ届いてしまうため、配信対象から外すための一覧を返す。
async function getBlockedMemberIds(conversationId: string, userId: string) {
  const others = await prisma.groupMember.findMany({
    where: { conversationId, userId: { not: userId } },
    select: { userId: true },
  });
  const otherIds = others.map((m) => m.userId);
  if (otherIds.length === 0) return { blockedIds: [] as string[], otherIds };
  const blocks = await prisma.block.findMany({
    where: {
      OR: [
        { blockerId: userId, blockedId: { in: otherIds } },
        { blockerId: { in: otherIds }, blockedId: userId },
      ],
    },
    select: { blockerId: true, blockedId: true },
  });
  const blocked = new Set<string>();
  for (const b of blocks) blocked.add(b.blockerId === userId ? b.blockedId : b.blockerId);
  return { blockedIds: [...blocked], otherIds };
}

export async function POST(req: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 編集・削除と同じ 10回/10秒のバケット (ピン留めの往復をまとめて制限)。
  if (isRateLimited(`group-msg-edit:${session.user.id}`, 10, 10_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  let body: any;
  try {
    body = (await parseJsonBody(req)) as Record<string, any> | null;
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body || typeof body.pinned !== "boolean") return NextResponse.json({ error: "pinnedが必要です" }, { status: 400 });

  // 期限切れメッセージはピン留めできない (編集と同じく findFirst + notExpiredWhere)。
  const msg = await prisma.groupMessage.findFirst({ where: { id: params.msgId, ...notExpiredWhere() } });
  if (!msg || msg.conversationId !== params.id) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (!(await ensureMember(params.id, session.user.id))) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  // システムメッセージ (加入・退出・キック・名前変更・譲渡の履歴行) は
  // ピン留めできない (編集・削除と同じく API 側でも止める)。
  if (msg.isSystem) return NextResponse.json({ error: "システムメッセージはピン留めできません" }, { status: 403 });

  const [member, conversation] = await Promise.all([
    prisma.groupMember.findUnique({
      where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
      select: { isAdmin: true },
    }),
    prisma.groupConversation.findUnique({ where: { id: params.id }, select: { creatorId: true } }),
  ]);
  const canPin = msg.senderId === session.user.id || !!member?.isAdmin || conversation?.creatorId === session.user.id;
  if (!canPin) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  // 2026-12-11 連続スイープ 2141 グループ #8: 上限チェックと更新が非アトミックだった。
  // 49件の状態で 2件の同時ピン留めが両方ともチェックを通過して 51件になりえた。
  // members/route.ts と同じく Serializable＋P2034 リトライ (最大3回) で直列化する。
  // 既にピン留め済みのメッセージの再設定は件数に含めない。
  let updated: any;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      updated = await prisma.$transaction(async (tx) => {
        if (body.pinned && !msg.pinned) {
          const pinnedCount = await tx.groupMessage.count({ where: { conversationId: params.id, pinned: true } });
          if (pinnedCount >= 50) throw new Error("PIN_LIMIT");
        }
        return tx.groupMessage.update({
          where: { id: params.msgId },
          data: { pinned: body.pinned },
        });
      }, { isolationLevel: "Serializable" });
      break;
    } catch (e: any) {
      if (e?.message === "PIN_LIMIT") {
        return NextResponse.json({ error: "ピン留めは1グループにつき50件までです" }, { status: 400 });
      }
      if (e?.code === "P2034" && attempt < 2) continue;
      throw e;
    }
  }
  const view = { ...updated, content: decrypt(updated.content) };
  // 編集と同じく、ブロック関係がある場合は送信者＋ブロック関係の無い
  // メンバー各人の user:<id> 部屋へ送る。ブロック相手がいなければ
  // 従来通り部屋全体へ emit する。
  const { blockedIds, otherIds } = await getBlockedMemberIds(params.id, session.user.id);
  if (blockedIds.length > 0) {
    const blocked = new Set(blockedIds);
    const audience = [session.user.id, ...otherIds.filter((id) => !blocked.has(id))];
    try {
      const io = (global as any)._io;
      if (io) {
        for (const uid of audience) io.to(`user:${uid}`).emit("group:edited", { conversationId: params.id, message: view });
      }
    } catch (err) {
      console.error("[pushGroupMessageEdited] failed", err);
    }
  } else {
    pushGroupMessageEdited(params.id, view);
  }
  return NextResponse.json(view);
}
