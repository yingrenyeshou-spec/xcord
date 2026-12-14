// 個別下書き: 取得 / 更新 / 削除
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isValidVisibility } from "@/lib/visibility";
import { forbiddenControlChars, imageUrlSchema } from "@/lib/validation";
import { isRateLimited } from "@/lib/rateLimit";
import { clampDraftContent, sanitizeAttachmentMeta, sanitizeExtrasDraft, sanitizePollDraft } from "@/lib/draftSanitize";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

// 手動下書きの上限 (drafts/route.ts の DRAFT_MAX_PER_USER と同じ値)。
const DRAFT_MAX_PER_USER = 30;

export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const draft = await prisma.postDraft.findUnique({ where: { id: params.id } });
  if (!draft || draft.userId !== session.user.id) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  return NextResponse.json(draft);
}

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const draft = await prisma.postDraft.findUnique({ where: { id: params.id } });
  if (!draft || draft.userId !== session.user.id) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  // 2026-11-23 0341 #14: PATCH も POST と同じ制限を通す (従来はレート制限なし・
  // pollDraft 素通り・画像ホストチェックなしで、POST で塞いだ穴が PATCH 経由で開いていた)。
  if (isRateLimited(`draft-save:${session.user.id}`, 60, 60_000)) {
    return NextResponse.json({ error: "下書きの保存が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-09 連続スイープ 1941 #8: 生 req.json() を parseJsonBody に寄せる
  // (1MB 上限・413。下書き POST と同じ)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const data: any = {};
  if (typeof body.content === "string") {
    // 2026-11-29 日次 #19: POST と同じく制御文字を 400 にする
    // (PATCH 経由で素通りしていた穴を塞ぐ)。
    // 2026-12-11 連続スイープ 1941 #6: 500 字に切ってから検査する
    // (POST と同じ。従来は切る前に検査していたため、500 字を超えた先の
    // 制御文字でも PATCH だけ 400 になっていた)。
    // 2026-12-13 連続スイープ 1941 #12: 切り捨てはトリム後判定にする
    // (POST と同じ clampDraftContent。生 slice だと先頭空白の分だけ欠ける)。
    const clampedContent = clampDraftContent(body.content);
    if (clampedContent && !forbiddenControlChars.test(clampedContent)) {
      return NextResponse.json({ error: "下書きに制御文字は使用できません" }, { status: 400 });
    }
    data.content = clampedContent;
  }
  if (Array.isArray(body.images)) {
    data.images = body.images.filter((u: any) => typeof u === "string" && imageUrlSchema.safeParse(u).success).slice(0, 4);
  }
  // 不正な visibility は public へ丸めず 400 にする (fail-open 防止)。
  // 文字列以外が present の場合も不正値として 400 にする。
  if (body.visibility !== undefined) {
    if (!isValidVisibility(body.visibility)) {
      return NextResponse.json({ error: "公開範囲が不正です" }, { status: 400 });
    }
    data.visibility = body.visibility;
  }
  if (typeof body.quotePostId === "string" || body.quotePostId === null) data.quotePostId = body.quotePostId;
  if (["normal", "image-only", "none"].includes(body.quoteMode)) data.quoteMode = body.quoteMode;
  if (typeof body.replyToId === "string" || body.replyToId === null) data.replyToId = body.replyToId;
  if (body.pollDraft === null || (body.pollDraft && typeof body.pollDraft === "object")) {
    data.pollDraft = sanitizePollDraft(body.pollDraft) as any;
  }
  // POST と同じく添付メタ・alt・返信ポリシー・センシティブ・スレッド追加分も正規化して通す。
  if (Array.isArray(body.attachmentMeta)) {
    const imgs: string[] = data.images ?? draft.images ?? [];
    // 2026-12-08 連続スイープ 0141 #2: POST と同じく attachmentMetaSchema
    // で既知フィールドだけに再構築する (深いネストの RangeError 対策)。
    data.attachmentMeta = sanitizeAttachmentMeta(body.attachmentMeta, imgs) as any;
  }
  if (body.altByUrl && typeof body.altByUrl === "object" && !Array.isArray(body.altByUrl)) {
    const imgs: string[] = data.images ?? draft.images ?? [];
    data.altByUrl = Object.fromEntries(
      Object.entries(body.altByUrl)
        .filter(([k, v]) => typeof k === "string" && typeof v === "string" && imgs.includes(k))
        // 2026-12-11 連続スイープ 1941 #7: 追加分の alt と同じく
        // 制御文字入りの alt を落とす (POST 側と同じ)。
        .filter(([, v]) => forbiddenControlChars.test(v as string))
        .map(([k, v]) => [k, (v as string).slice(0, 200)])
    ) as any;
  }
  // 2026-12-10 連続スイープ 1941 #9: 無効な replyPolicy・非真偽値の
  // isSensitive は黙って無視せず 400 にする (下書き POST・予約 PATCH と同じ)。
  if (body.replyPolicy !== undefined) {
    if (!["everyone", "following", "mentioned"].includes(body.replyPolicy)) {
      return NextResponse.json({ error: "返信設定が不正です" }, { status: 400 });
    }
    data.replyPolicy = body.replyPolicy;
  }
  if (body.isSensitive !== undefined) {
    if (typeof body.isSensitive !== "boolean") {
      return NextResponse.json({ error: "isSensitive は真偽値で指定してください" }, { status: 400 });
    }
    data.isSensitive = body.isSensitive;
  }
  // 2026-12-08 0341 #8: 手動保存 (saveManualDraft) は isAuto: false を送るため、
  // PATCH で受けて自動下書き表示から外す (従来は無視され isAuto のままだった)。
  // 2026-12-13 連続スイープ 0341 #10: 切替は true→false (自動→手動) のみ
  // 許す。false→true を許すと自動下書きが複数行でき、一覧では先頭1件しか
  // 見えず残りが隠れる。true→false の上限確認は更新直前に行う (下記)。
  if (body.isAuto !== undefined) {
    if (typeof body.isAuto !== "boolean") {
      return NextResponse.json({ error: "isAuto は真偽値で指定してください" }, { status: 400 });
    }
    if (body.isAuto === true && draft.isAuto === false) {
      return NextResponse.json({ error: "手動下書きを自動下書きには変更できません" }, { status: 400 });
    }
    data.isAuto = body.isAuto;
  }
  if (body.extrasDraft !== undefined) data.extrasDraft = sanitizeExtrasDraft(body.extrasDraft) as any;
  // 2026-11-23 19:41 #18: 認識できる項目が無いと Prisma の update に
  // 空の data が渡る。scheduled-posts PATCH と同じく空ボディは 400 にする。
  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "変更する項目がありません" }, { status: 400 });
  }
  // 2026-12-07 blitz 1941 #7: PATCH でも更新後の全項目が空なら 400 にする。
  // POST は全空で 400「下書きが空です」なのに PATCH は空行を許し、
  // DraftsMenu に「(本文なし)」のゴミ行が残っていた。判定は POST と同じ
  // 項目 (本文・画像・引用・返信先・投票・スレッド追加分) で行う。
  const mergedContent = data.content !== undefined ? data.content : draft.content;
  const mergedImages = data.images !== undefined ? data.images : draft.images;
  const mergedQuotePostId = data.quotePostId !== undefined ? data.quotePostId : draft.quotePostId;
  const mergedReplyToId = data.replyToId !== undefined ? data.replyToId : draft.replyToId;
  const mergedPollDraft = data.pollDraft !== undefined ? data.pollDraft : draft.pollDraft;
  const mergedExtrasDraft = data.extrasDraft !== undefined ? data.extrasDraft : draft.extrasDraft;
  if (
    !(mergedContent || "").trim() &&
    (mergedImages || []).length === 0 &&
    !mergedQuotePostId &&
    !mergedReplyToId &&
    !mergedPollDraft &&
    !mergedExtrasDraft
  ) {
    return NextResponse.json({ error: "下書きが空です" }, { status: 400 });
  }
  // 2026-12-13 連続スイープ 0341 #15: 投票と画像の同時指定は投稿時に400に
  // なるため、更新後の値でも弾く (POST 側と同じ。片方だけ送る PATCH で
  // 既存のもう片方と混ざる場合も含む)。
  if (mergedPollDraft && (mergedImages || []).length > 0) {
    return NextResponse.json({ error: "投票と画像は同時に指定できません" }, { status: 400 });
  }
  // 2026-12-13 連続スイープ 0341 #10: 自動→手動の切替で手動30件上限を
  // 迂回できないよう、変換時は件数を確認する (上限は従来 POST の新規作成
  // 時のみだった)。同時変換で両方通らないようユーザー単位のロックで
  // 直列化した Tx 内で数え直す (account/draft PUT と同じ方式)。
  if (draft.isAuto === true && data.isAuto === false) {
    const userId = session.user.id;
    // 2026-12-14 連続スイープ 1941 #6: 素の update は競合削除で
    // P2025 の 500 になる。条件付き updateMany で 0 件を判定し、
    // 消えていれば 404、他タブが先に変換済みならその行を返す。
    const converted = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"draft-manual:" + userId}))`;
      // 他タブが先に変換済みなら上限判定の対象外 (既に手動行として
      // 数えられているため、そのまま更新して返す)。
      const current = await tx.postDraft.findUnique({ where: { id: params.id } });
      if (!current || current.userId !== userId) return "gone" as const;
      if (current.isAuto === false) {
        await tx.postDraft.updateMany({ where: { id: params.id, userId }, data });
        const row = await tx.postDraft.findUnique({ where: { id: params.id } });
        return row ?? ("gone" as const);
      }
      const manualCount = await tx.postDraft.count({ where: { userId, isAuto: false } });
      if (manualCount >= DRAFT_MAX_PER_USER) return "cap" as const;
      const res = await tx.postDraft.updateMany({
        where: { id: params.id, userId, isAuto: true },
        data,
      });
      if (res.count === 0) {
        const row = await tx.postDraft.findUnique({ where: { id: params.id } });
        return row && row.userId === userId ? row : ("gone" as const);
      }
      const row = await tx.postDraft.findUnique({ where: { id: params.id } });
      return row ?? ("gone" as const);
    });
    if (converted === "cap") {
      return NextResponse.json(
        { error: `手動下書きが上限（${DRAFT_MAX_PER_USER}件）に達しています。不要な下書きを削除してから保存してください` },
        { status: 400 }
      );
    }
    if (converted === "gone") {
      return NextResponse.json({ error: "見つかりません" }, { status: 404 });
    }
    return NextResponse.json(converted);
  }
  // 2026-12-14 連続スイープ 1941 #6: 存在確認後の素の update は
  // 競合削除で P2025 の 500 になるため、条件付き updateMany で
  // 0 件を 404 にする。
  const res = await prisma.postDraft.updateMany({
    where: { id: params.id, userId: session.user.id },
    data,
  });
  if (res.count === 0) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  const updated = await prisma.postDraft.findUnique({ where: { id: params.id } });
  if (!updated || updated.userId !== session.user.id) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }
  return NextResponse.json(updated);
}

export async function DELETE(_req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-10 連続スイープ 0941 #4: DELETE に 10回/分のレート制限を付ける
  // (lists/[id] DELETE と同じ。同ファイル PATCH には 60回/分があるが DELETE には無かった)。
  if (isRateLimited(`draft-delete:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-14 連続スイープ 1941 #6: 確認後の素の delete は競合削除で
  // P2025 の 500 になる。deleteMany なら 0 件でも冪等に成功扱いできる。
  await prisma.postDraft.deleteMany({ where: { id: params.id, userId: session.user.id } });
  return NextResponse.json({ ok: true });
}
