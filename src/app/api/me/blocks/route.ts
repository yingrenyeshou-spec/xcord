import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// 2026-11-29 連続スイープ 2341 #14: 端末一覧（1541 #4）と同じ方式の
// カーソルページングを付ける。従来は take: 200 固定でカーソル／hasMore
// が無く、200 件を超えるブロック／ミュートは最古のものを見られず解除も
// できなかった。カーソルなしの場合は従来通り先頭 200 件を返す。
const PAGE_SIZE = 200;

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-07 blitz C1 (2341 #13): 兄弟ルートと同じユーザー単位
  // 30回/分のバケットを付ける (設定画面を開くたびに走る軽量 GET)。
  if (isRateLimited(`me-blocks:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  const cursorParam = searchParams.get("cursor");
  const cursorIdParam = searchParams.get("cursorId") || "";
  const muteCursorParam = searchParams.get("muteCursor");
  const muteCursorIdParam = searchParams.get("muteCursorId") || "";
  // 1541 #29 と同じ方針：cursor 付きで解析不能なら 400。
  if (cursorParam && Number.isNaN(Date.parse(cursorParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  if (muteCursorParam && Number.isNaN(Date.parse(muteCursorParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  // 2026-12-13 連続スイープ 2341 #14: cursorId 単独指定は 400。
  if ((!cursorParam && cursorIdParam) || (!muteCursorParam && muteCursorIdParam)) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  const cursorDate = cursorParam ? new Date(cursorParam) : null;
  const muteCursorDate = muteCursorParam ? new Date(muteCursorParam) : null;
  const cursorWhere = cursorDate
    ? {
        OR: cursorIdParam
          ? [{ createdAt: { lt: cursorDate } }, { createdAt: cursorDate, id: { lt: cursorIdParam } }]
          : [{ createdAt: { lt: cursorDate } }],
      }
    : {};
  const muteCursorWhere = muteCursorDate
    ? {
        OR: muteCursorIdParam
          ? [{ createdAt: { lt: muteCursorDate } }, { createdAt: muteCursorDate, id: { lt: muteCursorIdParam } }]
          : [{ createdAt: { lt: muteCursorDate } }],
      }
    : {};
  // 2026-11-26 日次 #19: 上限 200 件を付ける（全件返却でペイロードが肥大化）。
  // 2026-12-13 連続スイープ 1941 #21: カーソル無しの取得では、ライブ
  // 判定用にミュート／ブロック双方向の全件 ID も返す (ID のみで軽量)。
  // 従来は先頭 200 件しか無く、自分をブロックした相手 (blockedBy) と
  // 201 件目以降がホームのライブ判定から漏れていた。カーソル付きの
  // ページング取得 (設定画面) では付けない (毎ページ全件を運ばない)。
  const wantAllIds = !cursorParam && !muteCursorParam;
  const [blockRows, muteRows, allMuteIds, allBlockIds, allBlockedByIds] = await Promise.all([
    prisma.block.findMany({ where: { blockerId: session.user.id, ...cursorWhere }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: PAGE_SIZE + 1, include: { blocked: { select: { id: true, username: true, displayName: true, avatarUrl: true } } } }),
    prisma.mute.findMany({ where: { muterId: session.user.id, ...muteCursorWhere }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: PAGE_SIZE + 1, include: { muted: { select: { id: true, username: true, displayName: true, avatarUrl: true } } } }),
    wantAllIds ? prisma.mute.findMany({ where: { muterId: session.user.id }, select: { mutedId: true }, take: 10000 }) : Promise.resolve(null),
    wantAllIds ? prisma.block.findMany({ where: { blockerId: session.user.id }, select: { blockedId: true }, take: 10000 }) : Promise.resolve(null),
    wantAllIds ? prisma.block.findMany({ where: { blockedId: session.user.id }, select: { blockerId: true }, take: 10000 }) : Promise.resolve(null),
  ]);
  const blocksHasMore = blockRows.length > PAGE_SIZE;
  const mutesHasMore = muteRows.length > PAGE_SIZE;
  const blocks = blocksHasMore ? blockRows.slice(0, PAGE_SIZE) : blockRows;
  const mutes = mutesHasMore ? muteRows.slice(0, PAGE_SIZE) : muteRows;
  const lastBlock = blocks[blocks.length - 1];
  const lastMute = mutes[mutes.length - 1];
  return NextResponse.json({
    blocked: blocks.map((b) => b.blocked),
    muted: mutes.map((m) => m.muted),
    hasMore: blocksHasMore,
    nextCursor: blocksHasMore && lastBlock ? lastBlock.createdAt.toISOString() : null,
    nextCursorId: blocksHasMore && lastBlock ? lastBlock.id : null,
    muteHasMore: mutesHasMore,
    muteNextCursor: mutesHasMore && lastMute ? lastMute.createdAt.toISOString() : null,
    muteNextCursorId: mutesHasMore && lastMute ? lastMute.id : null,
    // 1941 #21: 全件 ID (カーソル無し取得時のみ。null のときは付けない)。
    ...(allMuteIds ? { mutedIds: allMuteIds.map((m) => m.mutedId) } : {}),
    ...(allBlockIds ? { blockedIds: allBlockIds.map((b) => b.blockedId) } : {}),
    ...(allBlockedByIds ? { blockedByIds: allBlockedByIds.map((b) => b.blockerId) } : {}),
  });
}
