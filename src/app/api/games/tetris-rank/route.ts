import { NextResponse } from "next/server";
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

// テトリス・クイックマッチの戦闘力ランキング (2026-12-14)。
// GET /api/games/tetris-rank → { me, myRank, top[] }。シーズンなし・通算。
// 更新は server.js (tetrisFinishMatch) のみ。ここは読み取り専用。
// 2026-12-15: テトリス独立サイト (別ドメイン) からも読めるよう、
// セッション Cookie に加えて Bearer トークン認証と CORS
// (CORS_ALLOWED_ORIGINS のリスト内 Origin のみ) を追加した。
// Cookie 経路の挙動は不変 (resolveUserId は Cookie を優先する)。
// 同日: ランキング自体は公開情報のため未ログインでも読めるようにした
// (ユーザー要望)。未ログイン時は me=null / myRank=null で top のみ返す。
// 書き込み経路は無いため公開しても戦闘力は動かせない。

const TOP_N = 20;
const CORS_METHODS = "GET, OPTIONS";

export async function OPTIONS(req: Request) {
  return corsPreflightResponse(req, CORS_METHODS);
}

export async function GET(req: Request) {
  return withCors(await getTetrisRank(req), req, CORS_METHODS);
}

async function getTetrisRank(req: Request) {
  const userId = await resolveUserId(req);
  // 未ログインは IP 単位、ログイン済みはユーザー単位で間引く。
  const rateKey = userId
    ? `game:tetris-rank:${userId}`
    : `game:tetris-rank:anon:${getClientIp(req.headers)}`;
  if (isRateLimited(rateKey, userId ? 60 : 120, 60 * 1000)) {
    return NextResponse.json({ error: "rate-limited" }, { status: 429 });
  }
  try {
    const [meRow, topRows] = await Promise.all([
      userId
        ? prisma.tetrisRating.findUnique({ where: { userId } })
        : Promise.resolve(null),
      prisma.tetrisRating.findMany({
        where: { OR: [{ wins: { gt: 0 } }, { losses: { gt: 0 } }] },
        orderBy: [{ rating: "desc" }, { wins: "desc" }, { updatedAt: "asc" }],
        take: TOP_N,
      }),
    ]);
    const me = !userId
      ? null
      : meRow
        ? {
            rating: meRow.rating,
            wins: meRow.wins,
            losses: meRow.losses,
            peak: meRow.peak,
            streak: meRow.streak,
            bestStreak: meRow.bestStreak,
          }
        : { ...TETRIS_RATING_DEFAULT };
    const played = !!me && me.wins + me.losses > 0;
    const myRank = played
      ? (await prisma.tetrisRating.count({
          where: {
            rating: { gt: me?.rating ?? 0 },
            OR: [{ wins: { gt: 0 } }, { losses: { gt: 0 } }],
          },
        })) + 1
      : null;
    const users = await prisma.user.findMany({
      where: { id: { in: topRows.map((r) => r.userId) } },
      select: { id: true, username: true, displayName: true, avatarUrl: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    const top = topRows
      .filter((r) => byId.has(r.userId))
      .map((r, i) => {
        const u = byId.get(r.userId) as { username: string; displayName: string; avatarUrl: string | null };
        return {
          rank: i + 1,
          userId: r.userId,
          username: u.username,
          displayName: u.displayName,
          avatarUrl: u.avatarUrl && isAllowedPostImageUrl(u.avatarUrl) ? u.avatarUrl : null,
          rating: r.rating,
          wins: r.wins,
          losses: r.losses,
          streak: r.streak,
          isMe: r.userId === userId,
        };
      });
    return NextResponse.json({ me, myRank, top });
  } catch {
    // migration 未着地でもロビーを壊さない (初期値で返す)。
    return NextResponse.json({
      me: userId ? { ...TETRIS_RATING_DEFAULT } : null,
      myRank: null,
      top: [],
    });
  }
}
