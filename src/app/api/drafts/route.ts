// 下書き (PostDraft) API
// - GET  : 自分の下書き一覧 (自動保存分と手動保存分の両方)
// - POST : 新しい手動下書きを作成 (もしくは自動下書きを更新)
//   body: { content, images, visibility, quotePostId, quoteMode, replyToId, pollDraft, isAuto }
//   isAuto=true の場合、自動下書きは1ユーザー1件に集約(upsert相当)
// - DELETE?ids=... : 複数IDを一括削除

import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { forbiddenControlChars, imageUrlSchema } from "@/lib/validation";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { normalizeVisibility, isValidVisibility } from "@/lib/visibility";
import { isRateLimited } from "@/lib/rateLimit";
// 2026-11-23 0341 #14: 正規化は src/lib/draftSanitize.ts の共有ヘルパを使う
// (PATCH 側と同一の検証にするため、ローカル定義を移した)。
import { clampDraftContent, sanitizeAttachmentMeta, sanitizeExtrasDraft, sanitizePollDraft } from "@/lib/draftSanitize";

const DRAFT_MAX_PER_USER = 30;

// 日次 11-16 #2: 手動保存の連打で同一内容の下書きが増えないよう、
// 直近の手動下書きと内容が同一なら新規作成せず既存行を更新する。
function isSameDraft(
  a: any,
  b: { content: string; images: string[]; visibility: string; quotePostId: string | null; quoteMode: string; replyToId: string | null; pollDraft: any; attachmentMeta: any; altByUrl: any; replyPolicy: string; isSensitive: boolean; extrasDraft: any }
): boolean {
  // 2026-12-08 連続スイープ 0141 #2: 修正前に保存された深いネストの
  // 行で JSON.stringify が RangeError になっても 500 にせず、別内容扱いにする。
  try {
    return (
    a.content === b.content &&
    JSON.stringify(a.images || []) === JSON.stringify(b.images || []) &&
    a.visibility === b.visibility &&
    (a.quotePostId || null) === (b.quotePostId || null) &&
    a.quoteMode === b.quoteMode &&
    (a.replyToId || null) === (b.replyToId || null) &&
    JSON.stringify(a.pollDraft ?? null) === JSON.stringify(b.pollDraft ?? null) &&
    JSON.stringify(a.attachmentMeta ?? null) === JSON.stringify(b.attachmentMeta ?? null) &&
    JSON.stringify(a.altByUrl ?? null) === JSON.stringify(b.altByUrl ?? null) &&
    // 19:41 #4: 返信ポリシー・センシティブも同一判定に入れる
    // (違う設定の下書きが「同じ内容」と見なされて上書きされないように)。
    (a.replyPolicy ?? "everyone") === b.replyPolicy &&
    !!(a.isSensitive ?? false) === b.isSensitive &&
    // 2026-11-19 03:41 連続スイープ D4: スレッド追加分も同一判定に入れる
    // (追加分だけ違う下書きが「同じ内容」と見なされないように)。
    JSON.stringify(a.extrasDraft ?? null) === JSON.stringify(b.extrasDraft ?? null)
    );
  } catch {
    return false;
  }
}

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const drafts = await prisma.postDraft.findMany({
    where: { userId: session.user.id },
    orderBy: { updatedAt: "desc" },
    // 2026-11-24 19:41 #15: 手動上限 30 件 + 自動 1 件で最大 31 行あるため
    // take は 31 にする。DRAFT_MAX_PER_USER 自体は変えない
    // (POST 側の手動上限チェック :169 まで 31 件に緩んでしまうため)。
    take: DRAFT_MAX_PER_USER + 1,
  });
  return NextResponse.json(drafts);
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-11-21 B8 #12: 下書き保存の連打で DB へ負荷をかけられないよう、
  // 軽い制限を付ける（自動保存は頻繁に走るため 60回/分と緩めにする）。
  if (isRateLimited(`draft-save:${session.user.id}`, 60, 60_000)) {
    return NextResponse.json({ error: "下書きの保存が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-11-27 連続スイープ #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  // 2026-12-13 連続スイープ 1941 #12: トリム後500字判定で切る
  // (生 slice だと先頭空白の分だけ本文末尾が欠けていた)。
  const content = clampDraftContent(String(body.content || ""));
  // 2026-11-27 連続スイープ #14: 投稿 content と同じく制御文字を 400 にする。
  if (content && !forbiddenControlChars.test(content)) {
    return NextResponse.json({ error: "下書きに制御文字は使用できません" }, { status: 400 });
  }
  // C1 (2026-11-19): 下書き保存時も投稿と同じホスト制限を適用する。
  // 従来は文字列なら何でも保存でき、復元→投稿時に postCreateSchema で弾かれる
  // だけだったが、下書き自体に外部 URL が残るのを防ぐためここで落とす。
  // 400 にはせず不許可 URL だけ除去する (自動保存のたびに失敗させないため)。
  const images: string[] = Array.isArray(body.images)
    ? body.images.filter((u: any) => typeof u === "string" && imageUrlSchema.safeParse(u).success).slice(0, 4)
    : [];
  // 不正な visibility は public へ丸めず 400 にする (fail-open 防止)。
  if (body.visibility !== undefined && !isValidVisibility(body.visibility)) {
    return NextResponse.json({ error: "公開範囲が不正です" }, { status: 400 });
  }
  const visibility = normalizeVisibility(body.visibility);
  const quotePostId = typeof body.quotePostId === "string" ? body.quotePostId : null;
  const quoteMode = ["normal", "image-only", "none"].includes(body.quoteMode) ? body.quoteMode : "normal";
  const replyToId = typeof body.replyToId === "string" ? body.replyToId : null;
  // 2026-11-21 B8 #13: 下書きの pollDraft を投票と同じ形で検証・正規化する
  // （question ≤140字、options 2〜4件×≤60字、durationHours 1〜168）。
  // 従来は型チェックのみで、API 直叩きで任意の巨大・不正形 JSON を保存でき、
  // 復元時に PollComposer へそのまま渡されていた。編集中の投票
  // （空文字の選択肢を含む）は落とさず、形と大きさだけ整える。
  const pollDraft = sanitizePollDraft(body.pollDraft);
  // 文字列 "false" などが !! で true にならないよう真偽値のみ受け付ける。
  if (body.isAuto !== undefined && typeof body.isAuto !== "boolean") {
    return NextResponse.json({ error: "isAuto は真偽値で指定してください" }, { status: 400 });
  }
  const isAuto = body.isAuto === true;
  // 日次 11-16 #1: 動画メタデータ (ポスター等) と画像の alt テキストも下書きに残す。
  // 復元時に動画メタ・alt が失われていた問題の対応。添付 URL のものだけに絞る。
  // 2026-12-08 連続スイープ 0141 #2: attachmentMetaSchema で既知フィールド
  // だけに再構築する (素通しだと深いネストが Prisma の Json 直列化で RangeError)。
  const attachmentMeta = sanitizeAttachmentMeta(body.attachmentMeta, images);
  const altByUrl: Record<string, string> | null =
    body.altByUrl && typeof body.altByUrl === "object" && !Array.isArray(body.altByUrl)
      ? Object.fromEntries(
          Object.entries(body.altByUrl)
            .filter(([k, v]) => typeof k === "string" && typeof v === "string" && images.includes(k))
            // 2026-12-11 連続スイープ 1941 #7: 追加分の alt と同じく
            // 制御文字入りの alt を落とす (従来は検査なしで保存でき、
            // 復元→投稿時に postCreateSchema で 400 になっていた)。
            .filter(([, v]) => forbiddenControlChars.test(v as string))
            .map(([k, v]) => [k, (v as string).slice(0, 200)])
        )
      : null;
  // 19:41 #4: 返信ポリシーとセンシティブ設定も下書きに残す。
  // 2026-12-10 連続スイープ 1141 #9: 無効な replyPolicy は黙って
  // "everyone" 化せず 400 にする (予約 POST・予約 PATCH と同じ。
  // 未指定は従来通り "everyone")。
  if (body.replyPolicy !== undefined && !["everyone", "following", "mentioned"].includes(body.replyPolicy)) {
    return NextResponse.json({ error: "返信設定が不正です" }, { status: 400 });
  }
  const replyPolicy = ["everyone", "following", "mentioned"].includes(body.replyPolicy) ? body.replyPolicy : "everyone";
  if (body.isSensitive !== undefined && typeof body.isSensitive !== "boolean") {
    return NextResponse.json({ error: "isSensitive は真偽値で指定してください" }, { status: 400 });
  }
  const isSensitive = body.isSensitive === true;
  // 2026-11-19 03:41 連続スイープ D4: スレッド追加分 (extras) も下書きに残す。
  const extrasDraft = sanitizeExtrasDraft(body.extrasDraft);
  // 2026-12-13 連続スイープ 0341 #15: 投票と画像の同時指定は投稿時に
  // postCreateSchema (validation.ts) が400にするため、下書きでも保存を
  // 許さない (復元すると投稿ボタンが有効なのに400になっていた)。
  // PATCH 側 (drafts/[id]) も更新後の値で同じ判定をする。
  if (pollDraft && images.length > 0) {
    return NextResponse.json({ error: "投票と画像は同時に指定できません" }, { status: 400 });
  }

  // 何も入っていない下書きは保存しない (追加分だけ入っている場合も保存対象にする)
  if (!content.trim() && images.length === 0 && !quotePostId && !replyToId && !pollDraft && !extrasDraft) {
    return NextResponse.json({ error: "下書きが空です" }, { status: 400 });
  }

  // 自動保存は1ユーザー1件だけ持たせる
  // 2026-11-20 19:41 #14: 2タブ同時保存の check-then-act で重複行ができる
  // (PostDraft に (userId, isAuto) の unique 制約がないため)。マイグレーションを
  // 避け、保存時に整理する。既存行があればそれを更新し、他の自動下書きを
  // 削除する。無ければ作成し、同時作成された重複があれば最新1件だけ残す。
  const draftData = { content, images, visibility, quotePostId, quoteMode, replyToId, pollDraft: pollDraft as any, attachmentMeta: attachmentMeta as any, altByUrl: altByUrl as any, replyPolicy, isSensitive, extrasDraft: extrasDraft as any };
  if (isAuto) {
    const existing = await prisma.postDraft.findFirst({
      where: { userId: session.user.id, isAuto: true },
      select: { id: true },
    });
    if (existing) {
      // 2026-12-14 連続スイープ 1941 #6: 読んでから素の update だと
      // 競合削除で P2025 が未捕捉 500 になる。条件付き updateMany で
      // 0 件なら削除済みとして作成経路へ落とす。
      const res = await prisma.postDraft.updateMany({
        where: { id: existing.id, userId: session.user.id, isAuto: true },
        data: draftData,
      });
      if (res.count > 0) {
        const updated = await prisma.postDraft.findUnique({ where: { id: existing.id } });
        if (updated) {
          // 既に重複している自動下書きがあれば整理する (更新した行だけ残す)。
          await prisma.postDraft.deleteMany({ where: { userId: session.user.id, isAuto: true, id: { not: existing.id } } }).catch(() => {});
          return NextResponse.json(updated);
        }
        // 更新直後に消えた場合は作成経路へ落とす。
      }
    }
    const created = await prisma.postDraft.create({
      data: {
        userId: session.user.id,
        content,
        images,
        visibility,
        quotePostId,
        quoteMode,
        replyToId,
        pollDraft: pollDraft as any,
        attachmentMeta: attachmentMeta as any,
        altByUrl: altByUrl as any,
        replyPolicy,
        isSensitive,
        extrasDraft: extrasDraft as any,
        isAuto: true,
      },
    });
    // 同時保存で他タブが作った重複があれば、最新1件だけ残して他を削除する。
    // 両タブが同じ順序で最新行を選ぶため、勝者は1件に定まる。
    const all = await prisma.postDraft.findMany({
      where: { userId: session.user.id, isAuto: true },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    if (all.length > 1) {
      const keepId = all[0].id;
      await prisma.postDraft.deleteMany({ where: { userId: session.user.id, isAuto: true, id: { not: keepId } } }).catch(() => {});
      if (keepId !== created.id) {
        const kept = await prisma.postDraft.findUnique({ where: { id: keepId } });
        return NextResponse.json(kept ?? created);
      }
    }
    return NextResponse.json(created);
  } else {
    // 2026-12-14 連続スイープ 1941 #6: 同一判定→件数→最古削除→作成を
    // ユーザー単位ロック付きトランザクションで原子化する。従来は非原子的で
    // 29件状態の2タブ同時保存で31件になり、上限が破れていた。ロックキーは
    // PATCH の自動→手動変換 (drafts/[id]) と共通。
    const userId = session.user.id;
    const saved = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"draft-manual:" + userId}))`;
      // 日次 11-16 #2: 連打で同じ内容の下書きが増えないよう、直近の手動
      // 下書きと内容が同一なら新規作成せず既存行を更新する。
      // 2026-12-11 連続スイープ 0341 #3: 同一判定を上限削除より先に行う。
      const latest = await tx.postDraft.findFirst({
        where: { userId, isAuto: false },
        orderBy: { updatedAt: "desc" },
      });
      if (latest && isSameDraft(latest, { content, images, visibility, quotePostId, quoteMode, replyToId, pollDraft, attachmentMeta, altByUrl, replyPolicy, isSensitive, extrasDraft })) {
        const res = await tx.postDraft.updateMany({
          where: { id: latest.id, userId, isAuto: false },
          data: draftData,
        });
        if (res.count > 0) {
          const updated = await tx.postDraft.findUnique({ where: { id: latest.id } });
          if (updated) return updated;
        }
        // 競合削除で消えていたら新規作成へ落とす (P2025 の 500 にしない)。
      }
      // 手動保存は上限を超えたら古い順に削除 (既に上限超過していても
      // 作成後に上限へ収まるよう、超過分すべて消す)。
      const count = await tx.postDraft.count({ where: { userId, isAuto: false } });
      const excess = count - (DRAFT_MAX_PER_USER - 1);
      if (excess > 0) {
        const oldest = await tx.postDraft.findMany({
          where: { userId, isAuto: false },
          orderBy: { updatedAt: "asc" },
          take: excess,
          select: { id: true },
        });
        if (oldest.length > 0) {
          await tx.postDraft.deleteMany({ where: { id: { in: oldest.map((d) => d.id) }, userId, isAuto: false } });
        }
      }
      return tx.postDraft.create({
        data: { userId, ...draftData, isAuto: false },
      });
    });
    return NextResponse.json(saved);
  }

}

export async function DELETE(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-10 連続スイープ 1741 #6: 一括 DELETE に 10回/分のレート制限を付ける
  // (単体 DELETE drafts/[id] と同じ。POST の draft-save とは別キー)。
  if (isRateLimited(`draft-bulk-delete:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  const idsParam = searchParams.get("ids") || "";
  // 2026-12-08 連続スイープ 0141 #12: in: 配列は 100件で切る (兄弟は
  // users/badges 50件・posts scope=ids 100件・presence/activity 200件)。
  const ids = idsParam.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 100);
  if (ids.length === 0) return NextResponse.json({ ok: true, deleted: 0 });
  const res = await prisma.postDraft.deleteMany({
    where: { id: { in: ids }, userId: session.user.id },
  });
  return NextResponse.json({ ok: true, deleted: res.count });
}
