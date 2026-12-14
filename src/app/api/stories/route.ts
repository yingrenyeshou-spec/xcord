import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { storyCreateSchema } from "@/lib/validation";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { pushStoryUpdate } from "@/lib/realtimeNotify";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

const authorSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isPrivate: true,
  isVerified: true,
  isAdmin: true,
} as const;

// ストーリーは投稿と同じ visibility ルール(public/followers/close)を流用する
function buildStoryVisibilityWhere({
  meId,
  followingIds,
  closeFriendOwnerIds,
}: {
  meId?: string;
  followingIds: Set<string>;
  closeFriendOwnerIds: Set<string>;
}) {
  const followingArr = Array.from(followingIds);
  const closeArr = Array.from(closeFriendOwnerIds);
  const OR: any[] = [{ visibility: "public" }];
  if (meId) {
    OR.push({ authorId: meId });
    if (followingArr.length > 0) OR.push({ visibility: "followers", authorId: { in: followingArr } });
    if (closeArr.length > 0) OR.push({ visibility: "close", authorId: { in: closeArr } });
  }
  return { OR };
}

// GET: 自分が閲覧できる有効期限内のストーリーを、投稿者ごとにグループ化して返す。
// 並び順: 自分 → 未読がある人(新しい順) → 全部既読の人
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  // 2026-12-14 連続スイープ 0941 #7: 未認証可・RL なし・take なしで
  // 期限内ストーリー全件 (_count.views 付き) を連打で引けた。ユーザー／
  // IP 30回/分＋take 500 にする。カーソル化は応答形 (投稿者グループ
  // 配列) を壊すため見送り、新しい順 500 件に絞ってから従来どおり
  // グループ化する (古い順のまま take すると新規が落ちるため desc で
  // 取って昇順に戻す)。
  if (isRateLimited(`stories-list:${meId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得が多すぎます" }, { status: 429 });
  }

  const [followingIds, closeFriendOwnerIds, excludedAuthorIds] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
    // B6: ミュート/ブロックした相手のストーリーは一覧に出さない
    getExcludedAuthorIds(meId),
  ]);

  const stories = await prisma.story.findMany({
    where: {
      expiresAt: { gt: new Date() },
      ...(excludedAuthorIds.size > 0 ? { authorId: { notIn: Array.from(excludedAuthorIds) } } : {}),
      AND: [
        buildStoryVisibilityWhere({ meId, followingIds, closeFriendOwnerIds }),
        // 公開範囲がpublicでも、鍵アカウントのストーリーは承認済みフォロワーだけに表示する。
        meId
          ? { OR: [{ author: { isPrivate: false } }, { authorId: meId }, ...(followingIds.size ? [{ authorId: { in: Array.from(followingIds) } }] : [])] }
          : { author: { isPrivate: false } },
      ],
    },
    include: {
      author: { select: authorSelect },
      views: meId ? { where: { viewerId: meId }, select: { id: true } } : false,
      _count: { select: { views: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 500,
  });
  stories.reverse();

  const groups = new Map<string, { author: any; items: any[]; hasUnviewed: boolean; latestAt: Date }>();
  for (const s of stories) {
    const g = groups.get(s.authorId) || { author: s.author, items: [], hasUnviewed: false, latestAt: s.createdAt };
    const viewed = meId ? (s as any).views?.length > 0 : false;
    g.items.push({
      id: s.id,
      mediaUrl: s.mediaUrl,
      mediaType: s.mediaType,
      caption: s.caption,
      bgColor: s.bgColor,
      visibility: s.visibility,
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
      viewCount: (s as any)._count.views,
      viewed,
      isMine: s.authorId === meId,
    });
    if (!viewed && s.authorId !== meId) g.hasUnviewed = true;
    if (s.createdAt > g.latestAt) g.latestAt = s.createdAt;
    groups.set(s.authorId, g);
  }

  const result = Array.from(groups.values()).sort((a, b) => {
    if (meId && a.author.id === meId) return -1;
    if (meId && b.author.id === meId) return 1;
    if (a.hasUnviewed !== b.hasUnviewed) return a.hasUnviewed ? -1 : 1;
    return new Date(b.latestAt).getTime() - new Date(a.latestAt).getTime();
  });

  return NextResponse.json(result);
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  if (isRateLimited(`story:create:${session.user.id}`, 20, 10 * 60_000)) {
    return NextResponse.json({ error: "投稿が多すぎます。しばらくしてから再度お試しください" }, { status: 429 });
  }

  // 2026-11-27 連続スイープ #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }

  const parsed = storyCreateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "入力内容を確認してください" }, { status: 400 });
  }
  const { mediaUrl, mediaType, caption, bgColor, visibility, meta } = parsed.data;

  // メディア画像・動画 か、背景色+テキストのどちらかは必須
  if (!mediaUrl && !(bgColor && caption)) {
    return NextResponse.json({ error: "画像・動画かテキストのいずれかが必要です" }, { status: 400 });
  }

  try {
    const story = await prisma.story.create({
      data: {
        authorId: session.user.id,
        mediaUrl: mediaUrl || "",
        mediaType,
        caption: caption || null,
        bgColor: bgColor || null,
        visibility,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        // P1-2: 動画メタデータ (クライアントの事前チェックで取得した durationSec 等)。
        // 未指定は null (既存のストーリーも null)。
        meta: meta ?? null,
      },
      include: { author: { select: authorSelect } },
    });
    pushStoryUpdate(session.user.id, story);
    return NextResponse.json(story);
  } catch (err) {
    return prismaErrorResponse(err, "POST /api/stories");
  }
}
