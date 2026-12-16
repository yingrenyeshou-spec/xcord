import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { contentSchema } from "@/lib/validation";
import { POST_VISIBILITIES } from "@/lib/visibility";
import { isRateLimited } from "@/lib/rateLimit";
import { hasActiveTimeout } from "@/lib/timeout";
import { runChatCommand } from "@/lib/chatCommands";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

const MAX_SCHEDULE_DAYS = 30;

// DELETE /api/scheduled-posts/[id] → 予約を取り消す（本人のみ）
export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-10 連続スイープ 0941 #4: DELETE に 10回/分のレート制限を付ける
  // (lists/[id] DELETE と同じ。同ファイル PATCH には 30回/分があるが DELETE には無かった)。
  if (isRateLimited(`schedule-delete:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const deleted = await prisma.scheduledPost.deleteMany({ where: { id: params.id, authorId: session.user.id } });
  if (deleted.count === 0) return NextResponse.json({ error: "予約投稿が見つかりません" }, { status: 404 });
  return NextResponse.json({ ok: true });
}

// PATCH /api/scheduled-posts/[id] → 予約を編集する（本人のみ・未公開のみ）
// 2026-11-20 11:41 #24: 予約投稿に編集手段がなかったため追加。
// 更新できる項目: content / scheduledAt / visibility / replyPolicy /
// isSensitive / quotePostId (null で引用を外す場合のみ)。
// 画像・attachmentMeta は編集対象外 (差し替え手段がないため)。
// 公開済みの予約は公開時に ScheduledPost 行が削除される
// (src/app/api/internal/scheduled-posts/route.ts) ため、行が残って
// いれば未公開であり、公開済みへの PATCH は 404 になる。
export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  const existing = await prisma.scheduledPost.findUnique({ where: { id: params.id } });
  if (!existing) return NextResponse.json({ error: "予約投稿が見つかりません" }, { status: 404 });
  if (existing.authorId !== me) return NextResponse.json({ error: "この予約を編集する権限がありません" }, { status: 403 });

  // 2026-11-23 0341 #21: 予約 PATCH にもタイムアウトチェックを入れる
  // (予約 POST・投稿 PATCH にはあるのにここだけ無かった)。
  if (await hasActiveTimeout(me)) {
    return NextResponse.json({ error: "タイムアウト中は予約を編集できません" }, { status: 403 });
  }

  // 2026-11-21 B8 #12: 予約編集の連打で DB へ負荷をかけられないよう、
  // 軽い制限を付ける（予約作成の 20件/時より緩い 30回/分）。
  if (isRateLimited(`schedule-edit:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "予約の編集が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-12-09 連続スイープ 1941 #8: 生 req.json() を parseJsonBody に寄せる
  // (1MB 上限・413。投稿作成・下書き POST と同じ)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const data: any = {};

  if (body.content !== undefined) {
    // 2026-11-20 19:41 #13: 500 字超は無言で切り詰めず 400 にする
    // (通常投稿と同じ。作成時も同様に 400 を返す)。
    // 2026-12-16 連続スイープ 0341 #7: 非文字列 content を "" に丸めると
    // 画像付き予約の本文が無言で消えた。文字列以外は 400 にする。
    if (typeof body.content !== "string") {
      return NextResponse.json({ error: "本文が不正です" }, { status: 400 });
    }
    const rawContent = body.content.trim();
    // 2026-11-23 0341 #18: 編集経路でもチャットコマンドを展開する
    // (作成経路では展開されるのに編集では生テキストのままだった)。
    // 展開後の 500 字チェックも作成時と同じく行う。
    const content = runChatCommand(rawContent) ?? rawContent;
    if (content.length > 500) return NextResponse.json({ error: "本文は500字までです" }, { status: 400 });
    if (content && !contentSchema.safeParse(content).success) {
      return NextResponse.json({ error: "制御文字は使用できません" }, { status: 400 });
    }
    // 2026-12-09 連続スイープ 1941 #4: 引用付き予約の本文を空にできるのは
    // 画像がある場合のみ (通常投稿の 0341 #4 と同じ。旧コメントの
    // 「引用のみ可」は 0341 #4 以前の記述で陳腐化していた)。
    // 同じ PATCH で引用を外す場合は引用なしとして判定する。
    const effectiveQuotePostId = body.quotePostId === null ? null : existing.quotePostId;
    if (!content && existing.images.length === 0 && !effectiveQuotePostId) {
      return NextResponse.json({ error: "投稿内容を入力してください" }, { status: 400 });
    }
    if (effectiveQuotePostId && !content && existing.images.length === 0) {
      return NextResponse.json({ error: "引用にはコメントまたは画像が必要です" }, { status: 400 });
    }
    data.content = content;
  }

  if (body.scheduledAt !== undefined) {
    const scheduledAt = new Date(body.scheduledAt);
    if (Number.isNaN(scheduledAt.getTime())) return NextResponse.json({ error: "予約日時が不正です" }, { status: 400 });
    const now = Date.now();
    // 2026-12-09 連続スイープ 1941 #18: 最小リードタイム 60 秒を要求する
    // (作成時・クライアント PostComposer と同条件)。
    if (scheduledAt.getTime() < now + 60_000) return NextResponse.json({ error: "予約日時は現在から1分以上先にしてください" }, { status: 400 });
    if (scheduledAt.getTime() > now + MAX_SCHEDULE_DAYS * 24 * 60 * 60 * 1000) {
      return NextResponse.json({ error: `予約できるのは${MAX_SCHEDULE_DAYS}日先までです` }, { status: 400 });
    }
    data.scheduledAt = scheduledAt;
  }

  if (body.visibility !== undefined) {
    // 作成時は normalizeVisibility で不正値を public へ丸めるが、
    // 編集では意図しない公開範囲への変更を防ぐため不正値は 400 にする。
    if (!POST_VISIBILITIES.includes(body.visibility)) {
      return NextResponse.json({ error: "公開範囲が不正です" }, { status: 400 });
    }
    data.visibility = body.visibility;
  }

  if (body.replyPolicy !== undefined) {
    if (!["everyone", "following", "mentioned"].includes(body.replyPolicy)) {
      return NextResponse.json({ error: "返信設定が不正です" }, { status: 400 });
    }
    data.replyPolicy = body.replyPolicy;
  }

  // 2026-12-07 blitz 1941 #8: 真偽値以外は 400 にする (作成時と同じ)。
  // 従来は `!!body.isSensitive` で文字列 "false" も真とみなしていた。
  if (body.isSensitive !== undefined) {
    if (typeof body.isSensitive !== "boolean") {
      return NextResponse.json({ error: "isSensitive は真偽値で指定してください" }, { status: 400 });
    }
    data.isSensitive = body.isSensitive;
  }

  if (body.quotePostId !== undefined) {
    // 引用先の差し替えは不可。別の引用への変更には作成時と同じ
    // 権限チェックが必要になるため、解除 (null) だけ受け付ける。
    if (body.quotePostId !== null) {
      return NextResponse.json({ error: "引用先の変更はできません。引用を外す場合は null を指定してください" }, { status: 400 });
    }
    // 2026-12-16 連続スイープ 0341 #7: 引用解除で空予約を作らない。
    // content を同時に送る場合はその値、無ければ既存本文で判定する
    // (引用のみ予約から引用を外すとワーカーが永久に公開をスキップした)。
    const effectiveContent = typeof data.content === "string" ? data.content : existing.content;
    if (!effectiveContent?.trim() && existing.images.length === 0) {
      return NextResponse.json({ error: "投稿内容を入力してください" }, { status: 400 });
    }
    data.quotePostId = null;
    data.quoteMode = "normal";
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "変更する項目がありません" }, { status: 400 });
  }

  // 2026-12-12 連続スイープ 1941 #15: 読んでから update({ where: { id } })
  // するだけだと、検証中に公開ワーカーが公開＋行削除した場合に P2025 で
  // 500 になった。条件付き更新 (id＋authorId) にして件数0なら404にする
  // (公開済み／取消済み)。ワーカーが claim 削除をコミット前ならこの
  // updateMany は行ロックで待ち、コミット後に0件になる。
  // updatedAt は明示的に進める (ワーカー側の版確認に使う。updateMany で
  // @updatedAt が自動更新されるかは Prisma の版に依存するため当てにしない)。
  const editedAt = new Date();
  const res = await prisma.scheduledPost.updateMany({
    where: { id: params.id, authorId: me },
    data: { ...data, updatedAt: editedAt },
  });
  if (res.count === 0) {
    return NextResponse.json({ error: "予約投稿が見つかりません" }, { status: 404 });
  }
  return NextResponse.json({ ok: true, post: { ...existing, ...data, updatedAt: editedAt } });
}
