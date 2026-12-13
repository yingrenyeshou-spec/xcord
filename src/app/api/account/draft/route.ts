// GET /api/account/draft → { ok, content, visibility, replyPolicy, isSensitive }
// PUT /api/account/draft { content, visibility?, replyPolicy?, isSensitive? } → { ok }
// 2026-12-13 連続スイープ 1941 #1: 公開範囲・返信制限・センシティブも
// 一緒に保存・返却する (本文のみ PUT が設定を既定値に戻していたため)。
// 未指定の項目は既存行の値を保持する (旧クライアント互換)。
// content は最大 5000文字。投稿の500字制限はユーザー決定で撤廃方針のため
// API 側で500字制限はかけない。
// 下書きは既存 PostDraft の自動下書き行 (isAuto=true) を1ユーザー1件として使う。
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { forbiddenControlChars } from "@/lib/validation";
import { isRateLimited } from "@/lib/rateLimit";
import {
  err,
  findAccountDraft,
  MAX_DRAFT_CHARS,
  readJsonBody,
  requireUserId,
  unauth,
} from "@/lib/accountSyncServer";

export async function GET() {
  const userId = await requireUserId();
  if (!userId) return unauth();

  // 2026-12-13 連続スイープ 0741 #15: 取得系にも 30回/分の制限を付ける
  // (PUT 60回/分・progress GET 30回/分と整合。従来は GET だけ無制限)。
  if (isRateLimited(`account-draft-get:${userId}`, 30, 60_000)) {
    return err(429, "下書きの取得回数が多すぎます。少し待ってください");
  }

  const draft = await findAccountDraft(userId);
  return NextResponse.json({
    ok: true,
    content: draft?.content ?? "",
    visibility: draft?.visibility ?? "public",
    replyPolicy: draft?.replyPolicy ?? "everyone",
    isSensitive: draft?.isSensitive ?? false,
  });
}

export async function PUT(req: Request) {
  const userId = await requireUserId();
  if (!userId) return unauth();

  // 2026-11-27 連続スイープ #11-draft: 書き込みの連打で DB を肥大化させない
  // ための制限。キーはこの経路専用 (account-draft:) で他経路には影響しない。
  // 2026-12-13 連続スイープ 0341 #11: クライアントは1秒デバウンスで保存する
  // ため、10回/分では入力が続くと429になり無言で古い下書きのままだった。
  // リッチ自動保存 (/api/drafts POST) と同じ60回/分に緩める (429時の
  // クライアント側遅延再送は accountSync.ts putDraftNow)。
  if (isRateLimited(`account-draft:${userId}`, 60, 60_000)) {
    return err(429, "下書きの保存が多すぎます。少し待ってください");
  }

  const parsed = await readJsonBody(req);
  if (parsed.ok === false) return parsed.res; // tsconfig は strict:false のため !parsed.ok では絞り込めない (Team C 修正)
  const body = (parsed.body ?? {}) as Record<string, unknown>;

  if (typeof body.content !== "string") {
    return err(400, "content は文字列が必要です");
  }
  if (body.content.length > MAX_DRAFT_CHARS) {
    return err(400, "content が長すぎます (上限 5000文字)");
  }
  // 2026-11-27 連続スイープ #15: 投稿 content と同じく制御文字を 400 にする。
  if (!forbiddenControlChars.test(body.content)) {
    return err(400, "content に制御文字は使用できません");
  }
  const content: string = body.content;
  // 2026-12-13 連続スイープ 1941 #1: 設定項目は指定されたものだけ検証して
  // 受け付ける (無効値は 400。未指定は既存行の値を保持する)。
  if (
    body.visibility !== undefined &&
    !["public", "followers", "close", "self"].includes(body.visibility as string)
  ) {
    return err(400, "visibility が不正です");
  }
  if (
    body.replyPolicy !== undefined &&
    !["everyone", "following", "mentioned"].includes(body.replyPolicy as string)
  ) {
    return err(400, "replyPolicy が不正です");
  }
  if (body.isSensitive !== undefined && typeof body.isSensitive !== "boolean") {
    return err(400, "isSensitive は真偽値で指定してください");
  }
  const visibility = body.visibility as string | undefined;
  const replyPolicy = body.replyPolicy as string | undefined;
  const isSensitive = body.isSensitive as boolean | undefined;

  // 2026-12-12 連続スイープ 1941 #6: 空文字は自動下書きの削除として扱う。
  // 従来は content だけ空にして行を残す／空行を新規作成していたため、
  // 投稿のたびに「(本文なし)」の自動下書きが残り、消した添付・投票・
  // 追加分 (images/pollDraft/extrasDraft) が復元できてしまっていた。
  // 対象は isAuto=true の自動下書き行のみで、手動下書き (isAuto=false) は
  // 消さない。重複した自動行があっても残らないよう deleteMany で消す。
  if (body.content === "") {
    // 1541 #39: 空削除も同じ account-sync ロック内で行い、migrate の
    // 下書き取り込みと競合して消したはずの下書きが復活しないようにする。
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"account-sync:" + userId}))`;
      await tx.postDraft.deleteMany({ where: { userId, isAuto: true } });
    });
    return NextResponse.json({ ok: true });
  }

  // 2026-12-12 連続スイープ 2341 #22: find→create の競合で自動下書きが
  // 複数行できていた (userId+isAuto に unique が無い)。ユーザー単位の
  // アドバイザリロックで直列化した Tx 内で読み直してから書く。
  // 既に重複行がある場合は最新行を更新し、他は消して1件に戻す。
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"account-sync:" + userId}))`;
    const rows = await tx.postDraft.findMany({
      where: { userId, isAuto: true },
      orderBy: { updatedAt: "desc" },
      select: { id: true, visibility: true, replyPolicy: true, isSensitive: true },
    });
    if (rows.length > 0) {
      // 2026-12-13 連続スイープ 0341 #2: この PUT は本文のみの下書きとして
      // 行全体を置き換える。従来は content だけ更新していたため、ホームと
      // モーダル等、別コンポーザーのリッチ自動保存 (画像・投票・追加分・
      // 引用) が残った行へ本文だけ上書きされ、混ざった下書きになっていた。
      // 添付系は既定値に戻し、最後に書いた側の下書きだけが残るようにする
      // (同一コンポーザーで添付等がある間はクライアントがこの PUT を
      // 送らず、リッチ自動保存側が正になる。PostComposer 参照)。
      // 2026-12-13 連続スイープ 1941 #1: 設定系 (公開範囲・返信制限・
      // センシティブ) は PUT に含まれる値を保存し、未指定なら既存行の
      // 値を保持する (従来は無条件に public/everyone/false へ戻していた)。
      await tx.postDraft.update({
        where: { id: rows[0].id },
        data: {
          content,
          images: [],
          visibility: visibility ?? rows[0].visibility,
          quotePostId: null,
          quoteMode: "none",
          replyToId: null,
          pollDraft: null as any,
          attachmentMeta: null as any,
          altByUrl: null as any,
          replyPolicy: replyPolicy ?? rows[0].replyPolicy,
          isSensitive: isSensitive ?? rows[0].isSensitive,
          extrasDraft: null as any,
        },
      });
      if (rows.length > 1) {
        await tx.postDraft.deleteMany({ where: { id: { in: rows.slice(1).map((r) => r.id) } } });
      }
    } else {
      await tx.postDraft.create({
        data: {
          userId,
          content,
          isAuto: true,
          ...(visibility !== undefined ? { visibility } : {}),
          ...(replyPolicy !== undefined ? { replyPolicy } : {}),
          ...(isSensitive !== undefined ? { isSensitive } : {}),
        },
      });
    }
  });
  return NextResponse.json({ ok: true });
}
