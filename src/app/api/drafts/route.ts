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
import { imageUrlSchema } from "@/lib/validation";
import { normalizeVisibility } from "@/lib/visibility";
import { isRateLimited } from "@/lib/rateLimit";

const DRAFT_MAX_PER_USER = 30;

// 日次 11-16 #2: 手動保存の連打で同一内容の下書きが増えないよう、
// 直近の手動下書きと内容が同一なら新規作成せず既存行を更新する。
function isSameDraft(
  a: any,
  b: { content: string; images: string[]; visibility: string; quotePostId: string | null; quoteMode: string; replyToId: string | null; pollDraft: any; attachmentMeta: any; altByUrl: any; replyPolicy: string; isSensitive: boolean; extrasDraft: any }
): boolean {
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
}

// 2026-11-19 03:41 連続スイープ D4: スレッド追加分 (extras) の下書きを正規化する。
// 各要素は { content, images, attachmentMeta, altByUrl }。壊れた要素は落とし、
// 添付メタ・alt は対応する画像にだけ絞る (メイン投稿の attachmentMeta と同じ扱い)。
function sanitizeExtrasDraft(input: any): any[] | null {
  if (!Array.isArray(input)) return null;
  const cleaned = input
    .slice(0, 5)
    .filter((ex: any) => ex && typeof ex === "object" && !Array.isArray(ex))
    .map((ex: any) => {
      const images: string[] = Array.isArray(ex.images)
        ? ex.images.filter((u: any) => typeof u === "string").slice(0, 4)
        : [];
      const attachmentMeta = Array.isArray(ex.attachmentMeta)
        ? ex.attachmentMeta.filter((m: any) => m && typeof m.url === "string" && images.includes(m.url)).slice(0, 4)
        : [];
      const altByUrl =
        ex.altByUrl && typeof ex.altByUrl === "object" && !Array.isArray(ex.altByUrl)
          ? Object.fromEntries(
              Object.entries(ex.altByUrl)
                .filter(([k, v]) => typeof k === "string" && typeof v === "string" && images.includes(k))
                .map(([k, v]) => [k, (v as string).slice(0, 200)])
            )
          : {};
      return {
        content: typeof ex.content === "string" ? ex.content.slice(0, 500) : "",
        images,
        attachmentMeta,
        altByUrl,
      };
    })
    .filter((ex: any) => ex.content.trim() || ex.images.length > 0);
  return cleaned.length > 0 ? cleaned : null;
}

// 2026-11-21 B8 #13: 下書きの pollDraft を投票と同じ形で検証・正規化する。
// postCreateSchema の poll と同じ bounds（question ≤140字、options ≤4件×≤60字、
// durationHours 1〜168）。編集中の空文字の選択肢は残す（PollComposer の
// DEFAULT_POLL は ["", ""] のため、落とすと編集中の投票が消える）。
// 質問も選択肢も無いものは null にする。
function sanitizePollDraft(input: any): any | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const question = typeof input.question === "string" ? input.question.trim().slice(0, 140) : "";
  const options = Array.isArray(input.options)
    ? input.options
        .filter((o: any) => typeof o === "string")
        .map((o: string) => o.trim().slice(0, 60))
        .slice(0, 4)
    : [];
  const durationHours =
    typeof input.durationHours === "number" && Number.isFinite(input.durationHours)
      ? Math.min(168, Math.max(1, Math.floor(input.durationHours)))
      : 24;
  const multiSelect = !!input.multiSelect;
  if (!question && options.length === 0) return null;
  return { question, options, durationHours, multiSelect };
}

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const drafts = await prisma.postDraft.findMany({
    where: { userId: session.user.id },
    orderBy: { updatedAt: "desc" },
    take: DRAFT_MAX_PER_USER,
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

  const body = await req.json().catch(() => ({}));
  const content = String(body.content || "").slice(0, 500);
  // C1 (2026-11-19): 下書き保存時も投稿と同じホスト制限を適用する。
  // 従来は文字列なら何でも保存でき、復元→投稿時に postCreateSchema で弾かれる
  // だけだったが、下書き自体に外部 URL が残るのを防ぐためここで落とす。
  // 400 にはせず不許可 URL だけ除去する (自動保存のたびに失敗させないため)。
  const images: string[] = Array.isArray(body.images)
    ? body.images.filter((u: any) => typeof u === "string" && imageUrlSchema.safeParse(u).success).slice(0, 4)
    : [];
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
  const isAuto = !!body.isAuto;
  // 日次 11-16 #1: 動画メタデータ (ポスター等) と画像の alt テキストも下書きに残す。
  // 復元時に動画メタ・alt が失われていた問題の対応。添付 URL のものだけに絞る。
  const attachmentMeta = Array.isArray(body.attachmentMeta)
    ? body.attachmentMeta.filter((m: any) => m && typeof m.url === "string" && images.includes(m.url)).slice(0, 4)
    : null;
  const altByUrl: Record<string, string> | null =
    body.altByUrl && typeof body.altByUrl === "object" && !Array.isArray(body.altByUrl)
      ? Object.fromEntries(
          Object.entries(body.altByUrl)
            .filter(([k, v]) => typeof k === "string" && typeof v === "string" && images.includes(k))
            .map(([k, v]) => [k, (v as string).slice(0, 200)])
        )
      : null;
  // 19:41 #4: 返信ポリシーとセンシティブ設定も下書きに残す。
  const replyPolicy = ["everyone", "following", "mentioned"].includes(body.replyPolicy) ? body.replyPolicy : "everyone";
  const isSensitive = !!body.isSensitive;
  // 2026-11-19 03:41 連続スイープ D4: スレッド追加分 (extras) も下書きに残す。
  const extrasDraft = sanitizeExtrasDraft(body.extrasDraft);

  // 何も入っていない下書きは保存しない (追加分だけ入っている場合も保存対象にする)
  if (!content.trim() && images.length === 0 && !quotePostId && !replyToId && !pollDraft && !extrasDraft) {
    return NextResponse.json({ error: "下書きが空です" }, { status: 400 });
  }

  // 自動保存は1ユーザー1件だけ持たせる
  // 2026-11-20 19:41 #14: 2タブ同時保存の check-then-act で重複行ができる
  // (PostDraft に (userId, isAuto) の unique 制約がないため)。マイグレーションを
  // 避け、保存時に整理する。既存行があればそれを更新し、他の自動下書きを
  // 削除する。無ければ作成し、同時作成された重複があれば最新1件だけ残す。
  if (isAuto) {
    const existing = await prisma.postDraft.findFirst({
      where: { userId: session.user.id, isAuto: true },
      select: { id: true },
    });
    if (existing) {
      const updated = await prisma.postDraft.update({
        where: { id: existing.id },
        data: { content, images, visibility, quotePostId, quoteMode, replyToId, pollDraft: pollDraft as any, attachmentMeta: attachmentMeta as any, altByUrl: altByUrl as any, replyPolicy, isSensitive, extrasDraft: extrasDraft as any },
      });
      // 既に重複している自動下書きがあれば整理する (更新した行だけ残す)。
      await prisma.postDraft.deleteMany({ where: { userId: session.user.id, isAuto: true, id: { not: existing.id } } }).catch(() => {});
      return NextResponse.json(updated);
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
    // 手動保存は上限を超えたら古い順に削除
    const count = await prisma.postDraft.count({ where: { userId: session.user.id, isAuto: false } });
    if (count >= DRAFT_MAX_PER_USER) {
      const oldest = await prisma.postDraft.findFirst({
        where: { userId: session.user.id, isAuto: false },
        orderBy: { updatedAt: "asc" },
        select: { id: true },
      });
      if (oldest) await prisma.postDraft.delete({ where: { id: oldest.id } });
    }
    // 日次 11-16 #2: 連打で同じ内容の下書きが増えないよう、直近の手動下書きと
    // 内容が同一なら新規作成せず既存行を更新する。
    const latest = await prisma.postDraft.findFirst({
      where: { userId: session.user.id, isAuto: false },
      orderBy: { updatedAt: "desc" },
    });
    if (latest && isSameDraft(latest, { content, images, visibility, quotePostId, quoteMode, replyToId, pollDraft, attachmentMeta, altByUrl, replyPolicy, isSensitive, extrasDraft })) {
      const updated = await prisma.postDraft.update({
        where: { id: latest.id },
        data: { content, images, visibility, quotePostId, quoteMode, replyToId, pollDraft: pollDraft as any, attachmentMeta: attachmentMeta as any, altByUrl: altByUrl as any, replyPolicy, isSensitive, extrasDraft: extrasDraft as any },
      });
      return NextResponse.json(updated);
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
      isAuto,
    },
  });
  return NextResponse.json(created);
}

export async function DELETE(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const idsParam = searchParams.get("ids") || "";
  const ids = idsParam.split(",").map((s) => s.trim()).filter(Boolean);
  if (ids.length === 0) return NextResponse.json({ ok: true, deleted: 0 });
  const res = await prisma.postDraft.deleteMany({
    where: { id: { in: ids }, userId: session.user.id },
  });
  return NextResponse.json({ ok: true, deleted: res.count });
}
