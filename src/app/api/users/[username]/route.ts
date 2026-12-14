import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { isMutualFollow } from "@/lib/friends";
import { requireAdminSession } from "@/lib/requireAdmin";
import { buildVisibilityWhere, getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { getExcludedAuthorIds } from "@/lib/postAccess";

export async function GET(req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;

  // 2026-12-07 連続スイープ 1541 #2: follows と同じ 30回/分に制限する。
  // 従来は制限が無く、未ログインでもユーザー名を順に叩いて存在確認・
  // プロフィール収集ができた。未ログイン時は IP 単位バケット。
  if (isRateLimited(`user-profile:${meId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const user = await prisma.user.findUnique({
    where: { username: params.username.toLowerCase() },
    select: {
      id: true,
      username: true,
      displayName: true,
      bio: true,
      location: true,
      website: true,
      birthday: true,
      avatarUrl: true,
      bannerUrl: true,
      xHandle: true,
      instagramHandle: true,
      createdAt: true,
      pinnedPostIds: true,
      isPrivate: true,
      isVerified: true,
      isAdmin: true,
      avatarDecoration: true,
      badges: true,
      // 2026-11-21: 投稿数はゴミ箱を除く (プロフィールの投稿数と一覧が一致するように)。
      _count: { select: { posts: { where: { deletedAt: null } }, followers: true, following: true } },
    },
  });
  if (!user) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  let isFollowing = false;
  let isBlocked = false;
  let isMuted = false;
  let blockedByThem = false;
  let isFriend = false;
  let postNotifySubscribed = false;
  let followRequested = false;

  if (meId && meId !== user.id) {
    const [f, b, m, bb, friend, notifySub, fr] = await Promise.all([
      prisma.follow.findUnique({ where: { followerId_followingId: { followerId: meId, followingId: user.id } } }),
      prisma.block.findUnique({ where: { blockerId_blockedId: { blockerId: meId, blockedId: user.id } } }),
      prisma.mute.findUnique({ where: { muterId_mutedId: { muterId: meId, mutedId: user.id } } }),
      prisma.block.findUnique({ where: { blockerId_blockedId: { blockerId: user.id, blockedId: meId } } }),
      // 2026-11-29 連続スイープ 2341 #1: GET は読み取り専用の
      // isMutualFollow を使う。従来の areFriends は Friendship 行の
      // 作成＋フォロー申請の承認まで行い、閲覧だけで関係が書き換わっていた。
      isMutualFollow(meId, user.id),
      prisma.postNotifySubscription.findUnique({ where: { subscriberId_targetId: { subscriberId: meId, targetId: user.id } } }),
      // B5: 鍵アカウントへの申請中かどうか (申請中はフォロワーではない)
      prisma.followRequest.findFirst({ where: { requesterId: meId, targetId: user.id, status: "pending" } }),
    ]);
    isFollowing = !!f;
    isBlocked = !!b;
    isMuted = !!m;
    blockedByThem = !!bb;
    isFriend = !!friend;
    postNotifySubscribed = !!notifySub;
    followRequested = !!fr;
  }

  // JWT の isAdmin クレームは降格後も最大 30 日残るため、鍵アカウントの閲覧可否に
  // 使う管理者判定は DB で再確認する (クレームが管理者のときだけ照会)。
  const isLiveAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;
  // 2026-12-10 連続スイープ 0741 #5: ブロックされた閲覧者は投稿を見られない。
  // 従来は blockedByThem を見ず、公開アカウントだと canViewPosts が true に
  // なり、ヘッダーは「N件の投稿」なのに一覧 API はサーバー側除外で [] を
  // 返す自己矛盾になっていた（鍵アカウントと同じ扱いにする）。
  const canViewPosts = (!user.isPrivate || isLiveAdmin || meId === user.id || isFollowing) && !blockedByThem;

  // 2026-11-26 日次 Team C #4: ブロックされた相手にはプロフィール上部
  // (bio・誕生日・SNS・場所) を返さない。投稿だけ隠れても bio 等が丸見えでは
  // ブロックの意味が半減するため。表示名・ユーザー名・アバター・作成日・
  // フォロー数などはそのまま返す。
  // 2026-11-29 連続スイープ 2341 #17: ブロックされた閲覧者・鍵アカの
  // 非フォロワーには pinnedPostIds も返さない（ID と件数だけでも漏れる
  // ため。bio 等と同じゲート）。
  const visibleUser = blockedByThem
    ? {
        ...user,
        bio: null,
        location: null,
        website: null,
        birthday: null,
        xHandle: null,
        instagramHandle: null,
        pinnedPostIds: [],
      }
    : !canViewPosts
      ? { ...user, pinnedPostIds: [] }
      : user;

  // 2026-11-29 連続スイープ 0741 #2 [Med-Low]: API が返す birthday の
  // 年を 2000 に丸める。UI は月日のみ表示する設計（profile ページは
  // getMonth()+1 月 getDate() 日だけを描画）なのに、API を直接見れば
  // 生まれた年が分かる漏れがあった。時刻部分はそのままにして年月日
  // の解釈が変わらないようにする（2000 年はうるう年のため 2/29 も維持）。
  // blockedByThem のときは上の visibleUser で既に null になっている。
  const visibleBirthday = visibleUser.birthday
    ? (() => {
        const d = new Date(visibleUser.birthday);
        d.setUTCFullYear(2000);
        return d.toISOString();
      })()
    : null;

  // 2026-12-10 日次 #18: ヘッダーの投稿数にはリポストも含める。
  // 投稿タブ（scope=user）は自作投稿＋リポストを混ぜて返すため、
  // 自作投稿だけの _count.posts では件数と行数が食い違った。
  // 削除された元投稿のリポストはタブにも出ないため数えない。
  // 2026-12-11 連続スイープ 0741 #3: 自分の投稿のリポストも数えない。
  // タブ側は dedupeIntoCollected が投稿 id で重複除去し、自作投稿＋
  // そのリポストを1行に畳むため、数えるとヘッダーだけ2件増える。
  // ブロックされた閲覧者への表示は変えない（0741 #5 の canViewPosts・
  // visibleUser のゲートはそのまま）。
  // 2026-12-13 連続スイープ 1541 #52: 投稿タブ (scope=user) と同じ
  // 可視性条件で数える。従来は鍵アカ・followers/close/self・
  // ブロック/ミュート相手の見られないリポストまで数えていた。
  const [followingIds, closeFriendOwnerIds, excludedAuthorIds, hiddenPostRows] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
    getExcludedAuthorIds(meId),
    meId
      ? prisma.feedHide.findMany({ where: { userId: meId }, select: { postId: true } }).catch(() => [] as { postId: string | null }[])
      : Promise.resolve([] as { postId: string | null }[]),
  ]);
  const repostPostAnd: any[] = [{ deletedAt: null }, { authorId: { not: user.id } }];
  if (!isLiveAdmin) {
    repostPostAnd.push({
      OR: [
        { author: { isPrivate: false } },
        ...(meId ? [{ authorId: meId }] : []),
        ...(followingIds.size > 0 ? [{ authorId: { in: Array.from(followingIds) } }] : []),
      ],
    });
    repostPostAnd.push(
      buildVisibilityWhere({ meId, isAdmin: isLiveAdmin, followingIds, closeFriendOwnerIds })
    );
  }
  if (excludedAuthorIds.size > 0) {
    repostPostAnd.push({ authorId: { notIn: Array.from(excludedAuthorIds) } });
  }
  const hiddenPostIds = hiddenPostRows.map((h) => h.postId).filter(Boolean) as string[];
  if (hiddenPostIds.length > 0) repostPostAnd.push({ id: { notIn: hiddenPostIds } });
  const repostCount = canViewPosts
    ? await prisma.repost.count({ where: { userId: user.id, post: { is: { AND: repostPostAnd } } } })
    : 0;
  // 2026-12-13 連続スイープ 2341 #6: 自作投稿数も投稿タブと同じ
  // 可視性条件で数える。従来は _count.posts (visibility 条件なし)
  // で、followers/close/self の見られない投稿まで件数に漏れた。
  // 閲覧できない相手 (鍵アカ非フォロワー・ブロックされた閲覧者)
  // はリポスト数と同じく 0 にする。feedHide した投稿も除く。
  const authoredCount = canViewPosts
    ? await prisma.post.count({
        where: {
          authorId: user.id,
          deletedAt: null,
          ...(isLiveAdmin
            ? {}
            : buildVisibilityWhere({ meId, isAdmin: isLiveAdmin, followingIds, closeFriendOwnerIds })),
          ...(hiddenPostIds.length > 0 ? { id: { notIn: hiddenPostIds } } : {}),
        },
      })
    : 0;

  return NextResponse.json({
    ...visibleUser,
    _count: { ...visibleUser._count, posts: authoredCount + repostCount },
    birthday: visibleBirthday,
    isFollowing,
    followRequested,
    isBlocked,
    isMuted,
    blockedByThem,
    isFriend,
    postNotifySubscribed,
    canViewPosts,
  });
}
