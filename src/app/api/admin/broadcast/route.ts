import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { pushNotification } from "@/lib/realtimeNotify";
import { requireAdminSession } from "@/lib/requireAdmin";
import { getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { forbiddenControlChars } from "@/lib/validation";
import { logAudit } from "@/lib/auditLog";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { createHash } from "crypto";

export async function POST(req: Request) {
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  const session = await requireAdminSession();
  if (!session?.user?.id) return NextResponse.json({ error: "権限なし" }, { status: 403 });

  // 2026-12-15 連続スイープ 0141 #1: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413。
  // チャンク転送でも上限が効く)。不正 JSON・空ボディは従来通り {} 扱い。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const content = String(body.content || "").trim().slice(0, 500);
  if (!content) return NextResponse.json({ error: "内容が空です" }, { status: 400 });
  // 2026-11-22 0941 #5: postCreateSchema (制御文字禁止) を迂回しないよう、
  // me PATCH と同じパターンで制御文字を 400 にする。
  if (!forbiddenControlChars.test(content)) {
    return NextResponse.json({ error: "内容に制御文字は使用できません" }, { status: 400 });
  }

  // 2026-12-17 日次 #10: 冪等キー。クライアントが下書きごとに生成し、
  // 送信失敗時の再送でも同じキーを使う。投稿 ID をキーから決定的に
  // 作ることで、スキーマ変更なしに再送を既存投稿へ寄せる
  // (再送で告知2件＋通知二重になるのを防ぐ)。
  const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey : "";
  if (idempotencyKey && !/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) {
    return NextResponse.json({ error: "冪等キーが不正です" }, { status: 400 });
  }
  const postId = idempotencyKey
    ? "bcast_" + createHash("sha256").update(session.user.id + ":" + idempotencyKey).digest("hex").slice(0, 32)
    : undefined;
  const postInclude = {
    author: {
      select: {
        id: true,
        username: true,
        displayName: true,
        avatarUrl: true,
        isPrivate: true,
        isVerified: true,
        isAdmin: true,
      },
    },
    _count: { select: { reposts: true, replies: true } },
  };
  if (postId) {
    const existing = await prisma.post.findUnique({ where: { id: postId }, include: postInclude });
    if (existing) {
      if (existing.authorId !== session.user.id || existing.content !== content || !existing.isAnnouncement) {
        return NextResponse.json({ error: "同じ冪等キーで異なる内容が送信されています" }, { status: 409 });
      }
      return NextResponse.json({ ...existing, reactions: [], liked: false, reposted: false, deduplicated: true });
    }
  }

  // 2026-11-22 0941 #4: 1 回で全ユーザーへ通知ファンアウトするため、
  // 管理者単位で 5 回/時間に制限する (侵害・誤動作した管理者による連打防止)。
  // 冪等キーの再送 (上) は新規送信ではないため制限を消費しない。
  if (isRateLimited(`admin-broadcast:${session.user.id}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "全体通知の送信回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  // 2026-11-21 B2 (daily #1): 管理者とブロック関係にあるユーザーには送らない
  // (両方向。管理者をブロックした相手に全体通知が届くのはブロックの無効化)。
  // 2026-11-21 最終レビュー (notifyAnnouncement): 全体通知を OFF にしている
  // ユーザーにも送らない。pushNotification は設定を自前で見ないため、ここで
  // 配信対象から除外する (Notification 行の createMany とソケット配信の両方)。
  const blocks = await prisma.block.findMany({
    where: { OR: [{ blockerId: session.user.id }, { blockedId: session.user.id }] },
    select: { blockerId: true, blockedId: true },
  });
  const blockedUserIds = new Set(blocks.map((b) => (b.blockerId === session.user.id ? b.blockedId : b.blockerId)));
  const allRecipients = await prisma.user.findMany({
    where: { id: { not: session.user.id }, NOT: { notifyAnnouncement: false } },
    select: { id: true },
  });
  // 2026-11-22 0741 #19: 管理者をミュートしたユーザーにも全体通知が
  // 届いていた。ブロックと同様にミュートも除外する。
  const mutedExcluded = await getNotifyExcludedRecipientIds(
    session.user.id,
    allRecipients.map((u) => u.id)
  );
  const recipients = allRecipients.filter((u) => !blockedUserIds.has(u.id) && !mutedExcluded.has(u.id));

  // 2026-12-17 日次 #10: 投稿作成と通知行作成を同一トランザクションに
  // する。途中失敗で「投稿だけ公開済み・500 を返して再送で二重」にならない。
  let post;
  try {
    post = await prisma.$transaction(async (tx) => {
      const created = await tx.post.create({
        data: {
          ...(postId ? { id: postId } : {}),
          authorId: session.user.id,
          content,
          isAnnouncement: true,
        },
        include: postInclude,
      });
      if (recipients.length > 0) {
        await tx.notification.createMany({
          data: recipients.map((u) => ({
            type: "announcement",
            recipientId: u.id,
            actorId: session.user.id,
            entityId: created.id,
            // 2026-12-07 blitz 2341 #7: 全体通知行にプレビューが無く、通知一覧に
            // 本文が出なかった。pushNotification 側と同じ preview を保存する。
            preview: content.slice(0, 140),
          })),
        });
      }
      return created;
    });
  } catch (e: any) {
    // 同じ冪等キーの同時送信は主キー競合になる。勝った側の投稿を返す。
    if (postId && e?.code === "P2002") {
      const existing = await prisma.post.findUnique({ where: { id: postId }, include: postInclude });
      if (existing && existing.authorId === session.user.id && existing.content === content && existing.isAnnouncement) {
        return NextResponse.json({ ...existing, reactions: [], liked: false, reposted: false, deduplicated: true });
      }
    }
    throw e;
  }

  if (recipients.length > 0) {
    // 全ユーザー分をプッシュ。actor は post.author から使い回し、
    // 受信者ごとにDBへ問い合わせが発生しないようにしている(大量配信を想定)
    // 2026-12-13 連続スイープ 0741 #20: 全件並行ではなく100件チャンク。
    for (let ci = 0; ci < recipients.length; ci += 100) {
      const chunk = recipients.slice(ci, ci + 100);
      // 投稿・通知行は確定済みのため、プッシュ失敗で 500 にしない
      // (再送されても冪等キーで二重送信にはならない)。
      const pushResults = await Promise.allSettled(
        chunk.map((u) =>
          pushNotification({
            recipientId: u.id,
            type: "announcement",
            actorId: session.user.id,
            entityId: post.id,
            // 2026-12-12 連続スイープ 0741 #5: DB行と同じ140字に切る。
            // 従来は全文で、バナー／OS通知だけ全文が出ていた。
            preview: content.slice(0, 140),
            actor: {
              id: post.author.id,
              username: post.author.username,
              displayName: post.author.displayName,
              avatarUrl: post.author.avatarUrl,
            },
          })
        )
      );
      for (const r of pushResults) {
        if (r.status === "rejected") console.error("[broadcast] push failed", r.reason);
      }
    }
  }

  // 2026-12-10 日次 #1: サイト管理者の操作を監査ログに残す (serverId は NULL)。
  await logAudit({
    actorId: session.user.id,
    action: "admin.broadcast",
    targetType: "post",
    targetId: post.id,
    targetName: content.slice(0, 50),
    details: { recipientCount: recipients.length },
  });

  return NextResponse.json({ ...post, reactions: [], liked: false, reposted: false });
}
