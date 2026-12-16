import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/dmCrypto";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { pushGroupMessageEdited } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";
import { hasActiveTimeout } from "@/lib/timeout";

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
// 2026-12-13 連続スイープ 2141 #2: 除外基準はピン行為者だけでは足りない。
// 管理人がピンすると、元送信者をブロック中で履歴では非表示のメンバーへ
// 復号済み本文が届いた。「行為者 ∪ 元送信者」とブロック関係のある
// メンバー全員を除外する。
async function getBlockedMemberIds(conversationId: string, anchorIds: string[]) {
  const members = await prisma.groupMember.findMany({
    where: { conversationId },
    select: { userId: true },
  });
  const memberIds = members.map((m) => m.userId);
  const others = memberIds.filter((id) => !anchorIds.includes(id));
  if (others.length === 0) return { blockedIds: [] as string[], memberIds };
  const blocks = await prisma.block.findMany({
    where: {
      OR: [
        { blockerId: { in: anchorIds }, blockedId: { in: others } },
        { blockerId: { in: others }, blockedId: { in: anchorIds } },
      ],
    },
    select: { blockerId: true, blockedId: true },
  });
  const blocked = new Set<string>();
  for (const b of blocks) blocked.add(anchorIds.includes(b.blockerId) ? b.blockedId : b.blockerId);
  return { blockedIds: [...blocked], memberIds };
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
  // 2026-12-16 連続スイープ 2141 #13: タイムアウト中のピン追加は不可
  // (投稿ピンと同じく解除・無変更の再送は許可)。
  if (body.pinned && !msg.pinned && (await hasActiveTimeout(session.user.id))) {
    return NextResponse.json({ error: "タイムアウト中はピン留めできません" }, { status: 403 });
  }
  // #2: 行為者と元送信者の間にブロック関係があれば、レスポンスでも
  // 本文を返さないためピン自体を 403 にする (履歴で非表示の本文を
  // ピン経由で取得できないようにする)。
  if (msg.senderId !== session.user.id) {
    const actorSenderBlock = await prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: session.user.id, blockedId: msg.senderId },
          { blockerId: msg.senderId, blockedId: session.user.id },
        ],
      },
      select: { id: true },
    });
    if (actorSenderBlock) return NextResponse.json({ error: "ブロック関係のためピン留めできません" }, { status: 403 });
  }

  // 2026-12-11 連続スイープ 2141 グループ #8: 上限チェックと更新が非アトミックだった。
  // 49件の状態で 2件の同時ピン留めが両方ともチェックを通過して 51件になりえた。
  // members/route.ts と同じく Serializable＋P2034 リトライ (最大3回) で直列化する。
  // 既にピン留め済みのメッセージの再設定は件数に含めない。
  let updated: any;
  let pinChanged = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      updated = await prisma.$transaction(async (tx) => {
        // 2026-12-13 連続スイープ 0541 #29: ピン状態はトランザクション内で
        // 読み直す (外で読んだ msg.pinned が古いと、並走するピン留めで
        // 上限判定がずれたり、削除済み行の update で P2025 500 になった)。
        const current = await tx.groupMessage.findUnique({
          where: { id: params.msgId },
          select: { pinned: true, conversationId: true, senderId: true, isSystem: true, expiresAt: true },
        });
        if (!current || current.conversationId !== params.id) throw new Error("PIN_NOT_FOUND");
        // #2: 行為者↔元送信者のブロックも Tx 内で再確認する。
        if (current.senderId !== session.user.id) {
          const blockNow = await tx.block.findFirst({
            where: {
              OR: [
                { blockerId: session.user.id, blockedId: current.senderId },
                { blockerId: current.senderId, blockedId: session.user.id },
              ],
            },
            select: { id: true },
          });
          if (blockNow) throw new Error("PIN_BLOCKED");
        }
        if (body.pinned && !current.pinned) {
          // 2026-12-13 連続スイープ 0541 #14: 期限切れピンは一覧・履歴では
          // 隠れるため、上限カウントからも除外する (従来は期限切れ 50 件で
          // 新規ピンが永久に弾かれ、解除手段も無かった)。
          const pinnedCount = await tx.groupMessage.count({
            where: { conversationId: params.id, pinned: true, ...notExpiredWhere() },
          });
          if (pinnedCount >= 50) throw new Error("PIN_LIMIT");
        }
        // 2026-12-13 連続スイープ 2141 #27: 権限確認と書き込みが
        // 非原子で、キック・解任競合で権限喪失後のピンが成立した。
        // 権限条件 (メンバーかつ送信者本人／管理人／オーナー) を
        // updateMany の where に入れて単一文で判定する
        // (任命・解任の updateMany 方式と同じ)。
        // 2026-12-16 連続スイープ 2141 #12: 既に希望状態なら更新も
        // 配信もしない (where に pinned が逆である条件を入れ、0件なら
        // 無変更として現行行を返す。権限喪失との区別は下で行う)。
        const res = await tx.groupMessage.updateMany({
          where: {
            id: params.msgId,
            conversationId: params.id,
            isSystem: false,
            pinned: !body.pinned,
            AND: [notExpiredWhere()],
            conversation: { members: { some: { userId: session.user.id } } },
            OR: [
              { senderId: session.user.id },
              { conversation: { creatorId: session.user.id } },
              { conversation: { members: { some: { userId: session.user.id, isAdmin: true } } } },
            ],
          },
          data: { pinned: body.pinned },
        });
        if (res.count === 0) {
          const still = await tx.groupMessage.findUnique({
            where: { id: params.msgId },
            select: { pinned: true, conversationId: true, expiresAt: true },
          });
          if (!still || still.conversationId !== params.id || (still.expiresAt && still.expiresAt <= new Date())) {
            throw new Error("PIN_NOT_FOUND");
          }
          if (still.pinned !== body.pinned) throw new Error("PIN_FORBIDDEN");
          pinChanged = false;
          return tx.groupMessage.findUnique({ where: { id: params.msgId } });
        }
        pinChanged = true;
        return tx.groupMessage.findUnique({ where: { id: params.msgId } });
      }, { isolationLevel: "Serializable" });
      break;
    } catch (e: any) {
      if (e?.message === "PIN_LIMIT") {
        return NextResponse.json({ error: "ピン留めは1グループにつき50件までです" }, { status: 400 });
      }
      if (e?.message === "PIN_NOT_FOUND" || e?.code === "P2025") {
        return NextResponse.json({ error: "見つかりません" }, { status: 404 });
      }
      if (e?.message === "PIN_BLOCKED") {
        return NextResponse.json({ error: "ブロック関係のためピン留めできません" }, { status: 403 });
      }
      if (e?.message === "PIN_FORBIDDEN") {
        return NextResponse.json({ error: "権限がありません" }, { status: 403 });
      }
      if (e?.code === "P2034" && attempt < 2) continue;
      throw e;
    }
  }
  const view = { ...updated, content: decrypt(updated.content) };
  // #12: 無変更の再送では全メンバーへ配信しない。
  if (!pinChanged) return NextResponse.json(view);
  // #2: 配信除外は「行為者 ∪ 元送信者」とのブロック関係で決める。
  // 取得に失敗したら部屋全体へ出さず行為者本人だけへ送る
  // (fail-closed。従来は例外で 500 になりピンだけ成立していた)。
  let audience: string[] | null = null;
  try {
    const { blockedIds, memberIds } = await getBlockedMemberIds(params.id, [session.user.id, updated.senderId]);
    if (blockedIds.length > 0) {
      const blocked = new Set(blockedIds);
      audience = memberIds.filter((id) => !blocked.has(id));
      if (!audience.includes(session.user.id)) audience.push(session.user.id);
    }
  } catch (err) {
    console.error("[group pin] audience lookup failed", err);
    audience = [session.user.id];
  }
  if (audience) {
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
