import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { requireAdminSession } from "@/lib/requireAdmin";

// 2026-12-10 日次 #10: 連続投稿日数をサーバー側で計算する軽量 API。
// 従来はプロフィール画面が読み込んだ先頭50件だけで数えており、
// 1日50件超の投稿で streak が1日になった。日付だけを DISTINCT で
// 取るため、投稿が何万件あっても1日1行の軽いクエリになる。
// リポストは 0741 #6 と同じくリポスト日時（_sortAt）で数える。
// 削除済み投稿・削除された元投稿のリポストは数えない。
// 日付の境界は JST（Asia/Tokyo）で切る。
export async function GET(req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;

  // users ルートと同じ 30回/分の制限。未ログイン時は IP 単位バケット。
  if (isRateLimited(`user-streak:${meId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const user = await prisma.user.findUnique({
    where: { username: params.username.toLowerCase() },
    select: { id: true, isPrivate: true },
  });
  if (!user) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  // 鍵アカの非フォロワー・ブロックされた閲覧者には 0 を返す
  // （users ルートの canViewPosts と同じゲート）。
  // 2026-12-10 連続スイープ 2341 #1: 公開アカウントはフォロー不要。
  // 従来は上の canView をフォロー必須で上書きしていたため、ログイン済み
  // 非フォロワーだけ streak が 0 になっていた。フォロー要求は鍵アカの
  // ときだけ。ブロックされた閲覧者は公開・鍵とも 0。
  // 2026-12-12 連続スイープ 2341 #18: 初期値を true にする。従来は
  // 鍵アカだと初期値 false で後段のフォロワー/管理者判定に到達せず、
  // フォロワー・管理者にも常に 0 を返していた。未ログイン時は
  // 公開アカウントのみ、ログイン時は後段判定で確定させる。
  let canView = meId ? true : !user.isPrivate;
  const isLiveAdmin =
    meId && meId !== user.id && session?.user?.isAdmin ? !!(await requireAdminSession()) : false;
  if (canView && meId && meId !== user.id) {
    if (!isLiveAdmin) {
      const [f, bb] = await Promise.all([
        prisma.follow.findUnique({ where: { followerId_followingId: { followerId: meId, followingId: user.id } } }),
        // 2026-12-17 日次 #20: 自分がブロックした相手の streak も
        // 返さない (片方向ゲートの解消)。
        prisma.block.findFirst({
          where: {
            OR: [
              { blockerId: user.id, blockedId: meId },
              { blockerId: meId, blockedId: user.id },
            ],
          },
          select: { id: true },
        }),
      ]);
      canView = (!user.isPrivate || !!f) && !bb;
    }
  }
  if (!canView) return NextResponse.json({ days: 0 });

  // JST の日付だけを DISTINCT で取る（自作投稿＋リポスト）。
  // 2026-12-15 連続スイープ 0741 #7: createdAt は naive TIMESTAMP
  // (UTC 壁時計) のため、まず AT TIME ZONE 'UTC' で timestamptz 化
  // してから Asia/Tokyo へ変換する。直接 AT TIME ZONE 'Asia/Tokyo'
  // だと UTC 壁時計を東京時刻と解釈し日付境界が 9 時間ずれる。
  // 2026-12-13 連続スイープ 2341 #6: 投稿タブと同じ可視性・除外で
  // 数える。従来は visibility 条件が無く、「自分のみ」投稿だけでも
  // 活動日が漏れた。自作は visibility (public / followers は
  // フォロー中 / close は親しい友達指定あり / self は本人・管理者)
  // と feedHide を、リポストは元投稿の鍵・visibility・
  // ブロック/ミュート除外・feedHide を DB 側 EXISTS で判定する。
  const viewerId = meId ?? "";
  const rows = await prisma.$queryRaw<Array<{ d: Date | string }>>(Prisma.sql`
    SELECT DISTINCT ((p."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tokyo')::date AS d
    FROM "Post" p
    WHERE p."authorId" = ${user.id} AND p."deletedAt" IS NULL
      AND (
        ${isLiveAdmin}::boolean OR ${viewerId} = p."authorId"
        OR p."visibility" = 'public'
        OR (p."visibility" = 'followers' AND EXISTS (
          SELECT 1 FROM "Follow" f
          WHERE f."followerId" = ${viewerId} AND f."followingId" = p."authorId"))
        OR (p."visibility" = 'close' AND EXISTS (
          SELECT 1 FROM "CloseFriend" c
          WHERE c."ownerId" = p."authorId" AND c."targetId" = ${viewerId}))
      )
      AND NOT EXISTS (
        SELECT 1 FROM "FeedHide" h
        WHERE h."userId" = ${viewerId} AND h."postId" = p."id")
    UNION
    SELECT DISTINCT ((r."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Tokyo')::date AS d
    FROM "Repost" r
    JOIN "Post" p ON p."id" = r."postId"
    JOIN "User" au ON au."id" = p."authorId"
    WHERE r."userId" = ${user.id} AND p."deletedAt" IS NULL
      AND (
        ${isLiveAdmin}::boolean OR ${viewerId} = p."authorId"
        OR (
          (NOT au."isPrivate" OR EXISTS (
            SELECT 1 FROM "Follow" f
            WHERE f."followerId" = ${viewerId} AND f."followingId" = p."authorId"))
          AND (
            p."visibility" = 'public'
            OR (p."visibility" = 'followers' AND EXISTS (
              SELECT 1 FROM "Follow" f
              WHERE f."followerId" = ${viewerId} AND f."followingId" = p."authorId"))
            OR (p."visibility" = 'close' AND EXISTS (
              SELECT 1 FROM "CloseFriend" c
              WHERE c."ownerId" = p."authorId" AND c."targetId" = ${viewerId}))
          )
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM "Block" bl
        WHERE (bl."blockerId" = ${viewerId} AND bl."blockedId" = p."authorId")
           OR (bl."blockerId" = p."authorId" AND bl."blockedId" = ${viewerId}))
      AND NOT EXISTS (
        SELECT 1 FROM "Mute" m
        WHERE m."muterId" = ${viewerId} AND m."mutedId" = p."authorId")
      AND NOT EXISTS (
        SELECT 1 FROM "FeedHide" h
        WHERE h."userId" = ${viewerId} AND h."postId" = p."id")
    ORDER BY d DESC LIMIT 4000
  `);
  const daySet = new Set(
    rows.map((r) => {
      const d = r.d instanceof Date ? r.d : new Date(r.d);
      return d.toISOString().slice(0, 10);
    })
  );
  if (daySet.size === 0) return NextResponse.json({ days: 0 });

  // computeStreakDayCount と同じ数え方：今日に投稿が無ければ昨日から
  // 数え始め、昨日も無ければ 0。JST の今日を基準にする。
  const toKey = (d: Date) => d.toISOString().slice(0, 10);
  const nowJst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  let cursor = new Date(`${toKey(nowJst)}T00:00:00.000Z`);
  if (!daySet.has(toKey(cursor))) cursor = new Date(cursor.getTime() - 86_400_000);
  if (!daySet.has(toKey(cursor))) return NextResponse.json({ days: 0 });
  let days = 0;
  while (daySet.has(toKey(cursor))) {
    days++;
    cursor = new Date(cursor.getTime() - 86_400_000);
  }
  return NextResponse.json({ days });
}
