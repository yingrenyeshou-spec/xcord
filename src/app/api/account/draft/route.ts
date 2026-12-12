// GET /api/account/draft → { ok, content } (無ければ "")
// PUT /api/account/draft { content } → { ok }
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

  const draft = await findAccountDraft(userId);
  return NextResponse.json({ ok: true, content: draft?.content ?? "" });
}

export async function PUT(req: Request) {
  const userId = await requireUserId();
  if (!userId) return unauth();

  // 2026-11-27 連続スイープ #11-draft: migrate／progress と同じ軽い制限 (10回/分)。
  // 書き込みの連打で DB の JSON カラムを肥大化させないため。
  if (isRateLimited(`account-draft:${userId}`, 10, 60_000)) {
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

  // 2026-12-12 連続スイープ 1941 #6: 空文字は自動下書きの削除として扱う。
  // 従来は content だけ空にして行を残す／空行を新規作成していたため、
  // 投稿のたびに「(本文なし)」の自動下書きが残り、消した添付・投票・
  // 追加分 (images/pollDraft/extrasDraft) が復元できてしまっていた。
  // 対象は isAuto=true の自動下書き行のみで、手動下書き (isAuto=false) は
  // 消さない。重複した自動行があっても残らないよう deleteMany で消す。
  if (body.content === "") {
    await prisma.postDraft.deleteMany({ where: { userId, isAuto: true } });
    return NextResponse.json({ ok: true });
  }

  // 2026-12-12 連続スイープ 2341 #22: find→create の競合で自動下書きが
  // 複数行できていた (userId+isAuto に unique が無い)。ユーザー単位の
  // アドバイザリロックで直列化した Tx 内で読み直してから書く。
  // 既に重複行がある場合は最新行を更新し、他は消して1件に戻す。
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"account-draft:" + userId}))`;
    const rows = await tx.postDraft.findMany({
      where: { userId, isAuto: true },
      orderBy: { updatedAt: "desc" },
      select: { id: true },
    });
    if (rows.length > 0) {
      await tx.postDraft.update({
        where: { id: rows[0].id },
        data: { content },
      });
      if (rows.length > 1) {
        await tx.postDraft.deleteMany({ where: { id: { in: rows.slice(1).map((r) => r.id) } } });
      }
    } else {
      await tx.postDraft.create({
        data: { userId, content, isAuto: true },
      });
    }
  });
  return NextResponse.json({ ok: true });
}
