import { NextResponse } from "next/server";
import { createHash } from "crypto";
import { prisma } from "@/lib/prisma";
import {
  corsPreflightResponse,
  resolveUserId,
  withCors,
} from "@/lib/tetrisStandaloneAuth";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { TETRIS_RATING_DEFAULT } from "@/lib/tetrisRank";
import { compareTetrisRanking, tetrisAheadWhere } from "@/lib/tetrisRanking";

// テトリス・オンライン対戦の戦闘力ランキング (2026-12-14、ゲスト対応 2026-12-15)。
// GET /api/games/tetris-rank → { me, myRank, top[] }。シーズンなし・通算。
// 更新は server.js (tetrisFinishMatch) のみ。ここは読み取り専用。
// ゲストも永続戦闘力を持ち、ランキングにゲストバッジ付きで載る。
// ゲスト本人の me / myRank は x-tetris-guest-id ヘッダーで受ける
// (生の guestId は URL に載せず、サーバー側でハッシュ化して照合する。
// ログイン済み Cookie/Bearer がある場合はそちらを優先)。
// ランキング自体は公開情報のため未ログインでも読める (top のみ)。
// 書き込み経路は無いため公開しても戦闘力は動かせない。

const TOP_N = 20;
const CORS_METHODS = "GET, OPTIONS";
const GUEST_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

export async function OPTIONS(req: Request) {
  return corsPreflightResponse(req, CORS_METHODS);
}

export async function GET(req: Request) {
  return withCors(await getTetrisRank(req), req, CORS_METHODS);
}

function guestKeyHashOf(req: Request): string | null {
  const raw = req.headers.get("x-tetris-guest-id") || "";
  if (!GUEST_ID_PATTERN.test(raw)) return null;
  return createHash("sha256").update(raw).digest("hex");
}

async function getTetrisRank(req: Request) {
  const userId = await resolveUserId(req);
  const guestKeyHash = userId ? null : guestKeyHashOf(req);
  // 未ログインは IP 単位、ログイン済みはユーザー単位で間引く。
  const rateKey = userId
    ? `game:tetris-rank:${userId}`
    : `game:tetris-rank:anon:${getClientIp(req.headers)}`;
  if (isRateLimited(rateKey, userId ? 60 : 120, 60 * 1000)) {
    return NextResponse.json({ error: "rate-limited" }, { status: 429 });
  }
  try {
    const playedWhere = { OR: [{ wins: { gt: 0 } }, { losses: { gt: 0 } }] };
    const orderBy = [
      { rating: "desc" as const },
      { wins: "desc" as const },
      { updatedAt: "asc" as const },
    ];
    const [meRow, guestMeRow, topRows, guestTopRows] = await Promise.all([
      userId
        ? prisma.tetrisRating.findUnique({ where: { userId } })
        : Promise.resolve(null),
      guestKeyHash
        ? prisma.tetrisGuestRating.findUnique({ where: { guestKeyHash } })
        : Promise.resolve(null),
      prisma.tetrisRating.findMany({
        where: playedWhere,
        orderBy,
        take: TOP_N * 2,
      }),
      prisma.tetrisGuestRating.findMany({
        where: playedWhere,
        orderBy,
        take: TOP_N * 2,
      }),
    ]);
    const me = userId
      ? meRow
        ? {
            rating: meRow.rating,
            wins: meRow.wins,
            losses: meRow.losses,
            peak: meRow.peak,
            streak: meRow.streak,
            bestStreak: meRow.bestStreak,
            isGuest: false,
          }
        : { ...TETRIS_RATING_DEFAULT, isGuest: false }
      : guestKeyHash
        ? guestMeRow
          ? {
              rating: guestMeRow.rating,
              wins: guestMeRow.wins,
              losses: guestMeRow.losses,
              peak: guestMeRow.peak,
              streak: guestMeRow.streak,
              bestStreak: guestMeRow.bestStreak,
              isGuest: true,
              displayName: guestMeRow.displayName,
            }
          : { ...TETRIS_RATING_DEFAULT, isGuest: true }
        : null;
    const played = !!me && me.wins + me.losses > 0;
    let myRank: number | null = null;
    if (played && me) {
      // 一覧と同じ順 (rating降順 → wins降順 → updatedAt昇順) で自分より
      // 上に並ぶ行だけ数える。同点の勝数・更新順を無視して順位がずれるのを
      // 防ぐ (2026-12-18 修正)。
      const meUpdatedAt = userId ? meRow?.updatedAt : guestMeRow?.updatedAt;
      const aheadWhere = {
        AND: [{ OR: playedWhere.OR }, { OR: tetrisAheadWhere(me.rating, me.wins, meUpdatedAt) }],
      };
      const [loggedAbove, guestAbove] = await Promise.all([
        prisma.tetrisRating.count({ where: aheadWhere }),
        prisma.tetrisGuestRating.count({ where: aheadWhere }),
      ]);
      myRank = loggedAbove + guestAbove + 1;
    }
    const users = await prisma.user.findMany({
      where: { id: { in: topRows.map((r) => r.userId) } },
      select: { id: true, username: true, displayName: true, avatarUrl: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    type Entry = {
      userId: string;
      username: string | null;
      displayName: string;
      avatarUrl: string | null;
      rating: number;
      wins: number;
      losses: number;
      streak: number;
      isGuest: boolean;
      isMe: boolean;
      updatedAt: Date;
    };
    const entries: Entry[] = [
      ...topRows
        .filter((r) => byId.has(r.userId))
        .map((r) => {
          const u = byId.get(r.userId) as {
            username: string;
            displayName: string;
            avatarUrl: string | null;
          };
          return {
            userId: r.userId,
            username: u.username,
            displayName: u.displayName,
            avatarUrl:
              u.avatarUrl && isAllowedPostImageUrl(u.avatarUrl)
                ? u.avatarUrl
                : null,
            rating: r.rating,
            wins: r.wins,
            losses: r.losses,
            streak: r.streak,
            isGuest: false,
            isMe: r.userId === userId,
            updatedAt: r.updatedAt,
          };
        }),
      ...guestTopRows.map((r) => ({
        // 公開IDはハッシュ先頭12桁 (server.js の tetrisGuestPublicId と同じ)。
        userId: `guest:${r.guestKeyHash.slice(0, 12)}`,
        username: null,
        displayName: r.displayName,
        avatarUrl: null,
        rating: r.rating,
        wins: r.wins,
        losses: r.losses,
        streak: r.streak,
        isGuest: true,
        isMe: !!guestKeyHash && r.guestKeyHash === guestKeyHash,
        updatedAt: r.updatedAt,
      })),
    ];
    entries.sort(compareTetrisRanking);
    const top = entries.slice(0, TOP_N).map((e, i) => {
      const { updatedAt: _updatedAt, ...rest } = e;
      return { rank: i + 1, ...rest };
    });
    return NextResponse.json({ me, myRank, top });
  } catch {
    // migration 未着地でもロビーを壊さない (初期値で返す)。
    return NextResponse.json({
      me: userId
        ? { ...TETRIS_RATING_DEFAULT, isGuest: false }
        : guestKeyHash
          ? { ...TETRIS_RATING_DEFAULT, isGuest: true }
          : null,
      myRank: null,
      top: [],
    });
  }
}
