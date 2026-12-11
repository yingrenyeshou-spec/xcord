// xcord Wiki: 編集者ランキング (2026-12-09 Team A)。
// WikiRevision を editorId で集計し、
// スコア = 正の charsAdded 合計 + 50 × 編集回数。
// me はログイン時のみ (編集履歴が無い場合は null)。
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/clientIp";
import { isRateLimited } from "@/lib/rateLimit";
import { getWikiViewer, wikiAuthorSelect, wikiEditorScore } from "@/lib/wiki";

type ScoredEditor = { editorId: string; edits: number; charsAdded: number; score: number };

// 2026-12-09 1741 #3: 集計結果の短時間キャッシュ (ランキングは
// 多少の遅れを許容する)。60秒間は WikiRevision 全行の再集計をしない。
let cachedScored: { at: number; scored: ScoredEditor[] } | null = null;
const EDITORS_CACHE_MS = 60_000;

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const rawLimit = Number.parseInt(searchParams.get("limit") ?? "", 10);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 50) : 20;

  const viewer = await getWikiViewer();
  // 2026-12-09 1741 #3: 公開・制限なしで毎回 WikiRevision 全行を2回
  // 集計していた。30回/分の制限を付ける (posts のフィード GET と同じ形)。
  if (isRateLimited(`wiki-editors:${viewer.userId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます。しばらくしてから再度お試しください" }, { status: 429 });
  }

  // 正の charsAdded 合計と編集回数は別々に集計する
  // (groupBy の _sum は負の差分も含んでしまうため)。
  const now = Date.now();
  let scored: ScoredEditor[];
  if (cachedScored && now - cachedScored.at < EDITORS_CACHE_MS) {
    scored = cachedScored.scored;
  } else {
    const [positiveSums, counts] = await Promise.all([
      prisma.wikiRevision.groupBy({
        by: ["editorId"],
        where: { charsAdded: { gt: 0 } },
        _sum: { charsAdded: true },
      }),
      prisma.wikiRevision.groupBy({
        by: ["editorId"],
        _count: { _all: true },
      }),
    ]);

    const positiveByEditor = new Map(positiveSums.map((r) => [r.editorId, r._sum.charsAdded ?? 0]));
    scored = counts
      .map((r) => {
        const charsAdded = positiveByEditor.get(r.editorId) ?? 0;
        const edits = r._count._all;
        return { editorId: r.editorId, edits, charsAdded, score: wikiEditorScore(charsAdded, edits) };
      })
      .sort((a, b) => b.score - a.score || b.charsAdded - a.charsAdded || (a.editorId < b.editorId ? -1 : 1));
    cachedScored = { at: now, scored };
  }

  const meEntry = viewer.userId ? scored.find((s) => s.editorId === viewer.userId) ?? null : null;
  const meUser = meEntry
    ? await prisma.user.findUnique({ where: { id: meEntry.editorId }, select: wikiAuthorSelect })
    : null;
  // me は一覧の EditorEntry と同じ形に rank を付けたもの (編集画面が
  // me.user / me.edits を読むため。rank/score だけでは足りない)。
  const me =
    meEntry && meUser
      ? {
          user: meUser,
          edits: meEntry.edits,
          charsAdded: meEntry.charsAdded,
          score: meEntry.score,
          rank: scored.findIndex((s) => s.editorId === meEntry.editorId) + 1,
        }
      : null;

  const top = scored.slice(0, limit);
  const users = await prisma.user.findMany({
    where: { id: { in: top.map((s) => s.editorId) } },
    select: wikiAuthorSelect,
  });
  const userById = new Map(users.map((u) => [u.id, u]));

  return NextResponse.json({
    editors: top
      .filter((s) => userById.has(s.editorId))
      .map((s) => ({
        user: userById.get(s.editorId),
        edits: s.edits,
        charsAdded: s.charsAdded,
        score: s.score,
      })),
    me,
  });
}
