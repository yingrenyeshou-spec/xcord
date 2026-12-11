// 個別下書き: 取得 / 更新 / 削除
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isValidVisibility } from "@/lib/visibility";
import { forbiddenControlChars, imageUrlSchema } from "@/lib/validation";
import { isRateLimited } from "@/lib/rateLimit";
import { sanitizeAttachmentMeta, sanitizeExtrasDraft, sanitizePollDraft } from "@/lib/draftSanitize";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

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
    const slicedContent = body.content.slice(0, 500);
    if (slicedContent && !forbiddenControlChars.test(slicedContent)) {
      return NextResponse.json({ error: "下書きに制御文字は使用できません" }, { status: 400 });
    }
    data.content = slicedContent;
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
  if (typeof body.isAuto === "boolean") data.isAuto = body.isAuto;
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
  const updated = await prisma.postDraft.update({ where: { id: params.id }, data });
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
  const draft = await prisma.postDraft.findUnique({ where: { id: params.id } });
  if (!draft || draft.userId !== session.user.id) {
    return NextResponse.json({ ok: true });
  }
  await prisma.postDraft.delete({ where: { id: params.id } });
  return NextResponse.json({ ok: true });
}
