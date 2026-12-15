import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import {
  buildVisibilityWhere,
  canViewPost,
  getCloseFriendOwnerIds,
  getFollowingIds,
} from "@/lib/visibility";
import { shapePoll } from "@/lib/pollTypes";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { applyReactionSummaries } from "@/lib/reactionSummary";
import { requireAdminSession } from "@/lib/requireAdmin";
import { canViewListOwner } from "@/lib/listAccess";

// 2026-12-08 連続スイープ 0741 #6: 返信件数を可視件数に寄せるための
// 局所コピー（posts route の applyVisibleReplyCounts と同じ数え方。
// posts route 側はプローブが関数を抜き出すため、共有 lib への移動は
// せずここに複製する）。1ページ分の投稿の直接の返信だけを1クエリで
// 取り、鍵アカ・公開範囲・ミュート／ブロック除外で絞って数える。
const VISIBLE_REPLY_COUNT_CAP = 2000;
function canViewPrivateAccount({
  meId,
  isAdmin,
  authorId,
  authorPrivate,
  allowedAuthorIds,
}: {
  meId?: string;
  isAdmin?: boolean;
  authorId: string;
  authorPrivate?: boolean | null;
  allowedAuthorIds: Set<string>;
}) {
  if (isAdmin) return true;
  if (!authorPrivate) return true;
  if (meId && meId === authorId) return true;
  return allowedAuthorIds.has(authorId);
}
async function applyVisibleReplyCounts(
  posts: any[],
  meId: string | undefined,
  isAdmin: boolean | undefined,
  allowedAuthorIds: Set<string>,
  closeFriendOwnerIds: Set<string>,
  excludedIds: Set<string>
): Promise<void> {
  const ids = [...new Set(posts.map((p) => p.id).filter(Boolean))];
  if (ids.length === 0) return;
  const replies = await prisma.post
    .findMany({
      where: { parentId: { in: ids } },
      select: {
        parentId: true,
        authorId: true,
        visibility: true,
        author: { select: { isPrivate: true } },
      },
      take: VISIBLE_REPLY_COUNT_CAP,
    })
    .catch(() => [] as any[]);
  if (replies.length >= VISIBLE_REPLY_COUNT_CAP) return;
  const counts = new Map<string, number>();
  for (const r of replies) {
    if (!r.parentId) continue;
    if (excludedIds.has(r.authorId)) continue;
    if (
      !canViewPrivateAccount({
        meId,
        isAdmin,
        authorId: r.authorId,
        authorPrivate: r.author?.isPrivate,
        allowedAuthorIds,
      })
    ) {
      continue;
    }
    if (
      !canViewPost({
        meId,
        isAdmin,
        authorId: r.authorId,
        visibility: r.visibility,
        followingIds: allowedAuthorIds,
        closeFriendOwnerIds,
      })
    ) {
      continue;
    }
    counts.set(r.parentId, (counts.get(r.parentId) || 0) + 1);
  }
  for (const p of posts) {
    if (!p._count) continue;
    p._count = { ...p._count, replies: counts.get(p.id) ?? 0 };
  }
}

// P2-3: リストのタイムライン (メンバーの投稿だけを時系列で)。
// 所有者のみ閲覧できる。メンバーの投稿でも、閲覧者に見られないもの
// (鍵アカウント・followers/close/self 限定・ミュート/ブロック対象) は出さない
// (通常のプロフィール投稿一覧と同じ 2 段フィルタ)。
// GET ?cursor= (ISO 時刻。より古い分を読む) &cursorId= (複合カーソル用 id)。初回は最新 50 件。
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  // 2026-11-23 設定班 2341 #13: フィード・検索と同じ 30回/分に制限する。
  // 従来は制限が無く、最大5バッチ×投稿＋リポストの2クエリという重い
  // 取得を無制限に叩けた。
  if (isRateLimited(`list-timeline:${meId}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-11-20 07:41 #15: JWT の isAdmin は陳腐化するため、DB で再確認する
  // (posts route と同じ requireAdminSession)。
  const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
  const { id } = await params;
  const { searchParams } = new URL(req.url);
  const cursorParam = searchParams.get("cursor");
  const cursorIdParam = searchParams.get("cursorId") || "";
  const cursorDate = cursorParam && !Number.isNaN(Date.parse(cursorParam)) ? new Date(cursorParam) : null;
  // 2026-11-29 連続スイープ 2341 S6: cursor 付きで解析不能なら 400 を返す。
  // 従来は黙って 1 ページ目を hasMore: true 付きで返し直していた
  // （フォロー一覧の 1541 #29 と同じ対応）。
  if (cursorParam && Number.isNaN(Date.parse(cursorParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  // 2026-12-15 連続スイープ 0741 #24: cursorId 単独指定は 400
  // (無言無視で先頭ページを返さない。通知一覧と同型)。
  if (!cursorParam && cursorIdParam) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }

  const list = await prisma.userList.findUnique({
    where: { id },
    include: { members: { select: { userId: true } }, owner: { select: { isPrivate: true } } },
  });
  // 公開リストのタイムラインは誰でも見られる（ブロック関係は除外）。
  if (!list || (list.ownerId !== meId && !list.isPublic)) {
    return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  }
  if (list.ownerId !== meId) {
    const blocked = await prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: list.ownerId, blockedId: meId },
          { blockerId: meId, blockedId: list.ownerId },
        ],
      },
    });
    if (blocked) return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
    // 2026-12-13 連続スイープ 0741 #28: 鍵アカウント所有者の公開リストは
    // フォロワー (・管理者) 以外には出さない (詳細・プロフィール経由と同じ)。
    if (!(await canViewListOwner({ meId, ownerId: list.ownerId, ownerPrivate: list.owner?.isPrivate, isAdmin }))) {
      return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
    }
  }
  const memberIds = list.members.map((m) => m.userId);
  // 2026-12-13 連続スイープ 1541 #70: emptyReason の詳細は所有者だけに
  // 返す。非所有者には、メンバー構成や隠れた投稿の存在が分かる理由
  // (all_excluded / no_visible_posts) を出さず汎用文言に落とす。
  // no_members (詳細のメンバー数で分かる) と all_hidden (自分の
  // 「興味なし」設定＋解除導線) は非所有者にも残す。
  const reasonFor = (r: string): string | null =>
    list.ownerId === meId || r === "no_members" || r === "all_hidden" ? r : null;
  // 2026-12-12 日次 #15: 空の理由を emptyReason で区別して返す。
  // no_members: メンバー0人 / all_excluded: 全員ブロック・ミュートで除外 /
  // all_hidden: 全員「興味なし」(feedHide 作者単位) で除外。
  // フィールド追加のみで、既存の呼び出し元は無しでも壊れない。
  if (memberIds.length === 0) return NextResponse.json({ items: [], hasMore: false, nextCursor: null, nextCursorId: null, emptyReason: reasonFor("no_members") });

  // 2026-11-20 07:41 #5: posts route と同じミュートワード・feedHide フィルタ。
  const [followingIds, closeFriendOwnerIds, excludedIds, mutedWordRows, hides] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
    getExcludedAuthorIds(meId),
    prisma.mutedWord
      .findMany({ where: { userId: meId }, select: { word: true } })
      .catch(() => [] as { word: string }[]),
    prisma.feedHide.findMany({ where: { userId: meId }, select: { postId: true, authorId: true } }),
  ]);
  const visibleMemberIds = memberIds.filter((uid) => !excludedIds.has(uid));
  if (visibleMemberIds.length === 0) return NextResponse.json({ items: [], hasMore: false, nextCursor: null, nextCursorId: null, emptyReason: reasonFor("all_excluded") });
  const hiddenAuthorIds = new Set(hides.map((h) => h.authorId).filter((x): x is string => !!x));
  const hiddenPostIds = new Set(hides.map((h) => h.postId).filter((x): x is string => !!x));
  const feedVisibleMemberIds = visibleMemberIds.filter((uid) => !hiddenAuthorIds.has(uid));
  if (feedVisibleMemberIds.length === 0) return NextResponse.json({ items: [], hasMore: false, nextCursor: null, nextCursorId: null, emptyReason: reasonFor("all_hidden") });

  const mutedWords = mutedWordRows.map((w) => w.word.toLowerCase()).filter(Boolean);
  // 2026-12-12 連続スイープ 2341 #34: 引用先が見られるかの判定を
  // ミュートワード判定と表示 (shaped) で共通化する。見られない引用先の
  // 本文をミュート判定に含めると存在オラクルになる (posts route と同じ)。
  const canViewQuote = (p: any): boolean =>
    !!p.quotePost &&
    !p.quotePost.deletedAt &&
    !excludedIds.has(p.quotePost.authorId) &&
    !hiddenAuthorIds.has(p.quotePost.authorId) &&
    (!p.quotePost.author?.isPrivate || p.quotePost.authorId === meId || isAdmin || followingIds.has(p.quotePost.authorId)) &&
    canViewPost({
      meId,
      isAdmin,
      authorId: p.quotePost.authorId,
      visibility: p.quotePost.visibility,
      followingIds,
      closeFriendOwnerIds,
    });
  const isMutedPost = (p: any): boolean => {
    if (mutedWords.length === 0) return false;
    const pollText = p.poll
      ? `${p.poll.question || ""} ${(p.poll.options || []).map((o: any) => o.label || "").join(" ")}`
      : "";
    const quoteText = canViewQuote(p) ? p.quotePost?.content || "" : "";
    const text = `${p.content || ""} ${quoteText} ${pollText}`.toLowerCase();
    return mutedWords.some((w) => w && text.includes(w));
  };
  // ミュートで弾かれる分を補うため、ミュートワードがあるときは多めに取得する。
  const takeN = (base: number) => (mutedWords.length > 0 ? base * 2 : base);

  const visibilityWhere = buildVisibilityWhere({
    meId,
    isAdmin,
    followingIds,
    closeFriendOwnerIds,
  });

  const baseWhere: any = {
    parentId: null,
    authorId: { in: feedVisibleMemberIds },
    ...(hiddenPostIds.size > 0 ? { id: { notIn: Array.from(hiddenPostIds) } } : {}),
    // 2026-11-22 0741 #28: メンバーにリポストされた投稿は、リポスト版
    // （リポスト日時で並ぶ）だけを返し、素の投稿としては返さない。
    // 従来は両クエリに同じカーソルを当てていたため、後のページで同じ投稿が
    // 素の投稿として再出現し 1 枠を潰していた。リポスト行自体は
    // reposts クエリが返すため、ここで弾いても欠落は起きない。
    reposts: { none: { userId: { in: feedVisibleMemberIds } } },
    AND: [
      visibilityWhere,
      isAdmin
        ? {}
        : {
            OR: [
              { author: { isPrivate: false } },
              { authorId: meId },
              ...(followingIds.size > 0 ? [{ authorId: { in: Array.from(followingIds) } }] : []),
            ],
          },
    ],
  };
  // 2026-11-23 設定班 2341 #14: 投稿 id とリポスト id は別名前空間のため、
  // 1つの id を両クエリに当てると、境界アイテムと同一ミリ秒の投稿/
  // リポストが次ページで再出現しうる。カーソルに投稿 id とリポスト id を
  // 別々に持ち、各クエリは自分の種別の id だけを tie-break に使う。
  // 境界時刻と等しいアイテムのうち、その種別が1件も表示されていない
  // 場合 (id が空) は時刻を lte で含める (その種別の同ミリ秒アイテムは
  // まだ1件も表示されていないため、欠落させてはいけない)。
  // 送受信は nextCursorId に "p:<投稿id>|r:<リポストid>" と符号化する
  // (クライアントは不透明な文字列として往復させるだけ。旧形式の素の
  //  id が来た場合は両方の id として扱い、従来動作になる)。
  type TlCursor = { createdAt: Date; postId: string; repostId: string };
  const parseCursorIds = (s: string): { postId: string; repostId: string } => {
    const m = s.match(/^p:([^|]*)\|r:(.*)$/);
    if (m) return { postId: m[1], repostId: m[2] };
    return { postId: s, repostId: s };
  };
  const encodeCursorId = (c: TlCursor): string => `p:${c.postId}|r:${c.repostId}`;
  // 境界時刻と等しいアイテムのうち、最後に表示された投稿・リポストの id を求める。
  const cursorIdsAt = (items: any[], at: Date): { postId: string; repostId: string } => {
    const atMs = new Date(at).getTime();
    const atItems = items.filter((x) => new Date(x._sortAt || x.createdAt).getTime() === atMs);
    const postsAt = atItems.filter((x) => !x.repostId);
    const repostsAt = atItems.filter((x) => x.repostId);
    return {
      postId: postsAt.length > 0 ? postsAt[postsAt.length - 1].id : "",
      repostId: repostsAt.length > 0 ? repostsAt[repostsAt.length - 1].repostId : "",
    };
  };
  // 補充ループ用の複合カーソル条件 (createdAt, id) — posts route と同じ方式。
  const cursorWhereFor = (cursor: TlCursor | null, kind: "post" | "repost") => {
    if (!cursor) return {};
    const id = kind === "post" ? cursor.postId : cursor.repostId;
    if (id) {
      return {
        OR: [
          { createdAt: { lt: cursor.createdAt } },
          { createdAt: cursor.createdAt, id: { lt: id } },
        ],
      };
    }
    return { createdAt: { lte: cursor.createdAt } };
  };

  const include = {
    author: {
      select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true },
    },
    _count: { select: { reposts: true, replies: true } },
    reposts: { where: { userId: meId }, select: { id: true } },
    poll: {
      include: {
        options: { include: { _count: { select: { votes: true } } } },
        votes: { where: { userId: meId }, select: { optionId: true, userId: true } },
      },
    },
    quotePost: {
      select: {
        id: true, content: true, images: true, imageUrl: true, createdAt: true,
        authorId: true, isAnnouncement: true, visibility: true,
        // 2026-11-19 03:41 連続スイープ D3: 引用先のセンシティブ判定に使う。
        isSensitive: true,
        // 2026-11-21: ゴミ箱の引用先を shaped で null にするため。
        deletedAt: true,
        author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
        // 2026-12-13 連続スイープ 1941 #25: 引用先の投票も取る
        // (通常フィード posts/route.ts と同じ。リストタブだけ引用枠に
        // 投票が出なかった)。
        poll: {
          include: {
            options: { include: { _count: { select: { votes: true } } } },
            votes: { where: { userId: meId }, select: { optionId: true, userId: true } },
          },
        },
      },
    },
  };

  // 2026-11-22 2341 #13: メンバーのリポストも混ぜる (posts route の
  // following タブと同じ方式: リポスト行 (リポスト日時) と投稿 (投稿日時)
  // を _sortAt で混ぜて時系列に並べる。両クエリに同じ複合カーソルを当てる)。
  // リポスト先の投稿にも、タイムライン本体と同じ可視性・除外を当てる。
  const repostPostAnd: any[] = [{ deletedAt: null }, visibilityWhere];
  if (!isAdmin) {
    repostPostAnd.push({
      OR: [
        { author: { isPrivate: false } },
        { authorId: meId },
        ...(followingIds.size > 0 ? [{ authorId: { in: Array.from(followingIds) } }] : []),
      ],
    });
  }
  if (excludedIds.size > 0) repostPostAnd.push({ authorId: { notIn: Array.from(excludedIds) } });
  if (hiddenPostIds.size > 0) repostPostAnd.push({ id: { notIn: Array.from(hiddenPostIds) } });
  // 2026-11-29 連続スイープ 0741 #14: リポスト経由でも作者単位の feedHide
  // を効かせる。従来は投稿単位の hiddenPostIds しか見ず、「興味なし」に
  // した作者の投稿がメンバーのリポスト経由でリストTLに出ていた。
  // 素の投稿側は feedVisibleMemberIds で既に作者単位 feedHide が効いている。
  if (hiddenAuthorIds.size > 0) repostPostAnd.push({ authorId: { notIn: Array.from(hiddenAuthorIds) } });
  const memberAuthorSelect = {
    id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true,
  };

  // ミュートワードで弾かれる分を補うため、50 件集まるまで最大 5 バッチ
  // 繰り返し取得する (posts route の検索・ハッシュタグ・おすすめと同じ方式)。
  const PAGE_SIZE = 50;
  const BATCH_SIZE = takeN(PAGE_SIZE);
  const MAX_BATCHES = 5;
  let cursor: TlCursor | null = cursorDate
    ? { createdAt: cursorDate, ...parseCursorIds(cursorIdParam) }
    : null;
  const collected: any[] = [];
  // 2026-12-07 blitz 1941 #5: バッチをまたいだ重複除去 (posts ルートの
  // dedupeIntoCollected と同じ)。byId は1バッチ内しか畳まないため、
  // ミュートワードで補充が2バッチ目に進んだとき、別メンバーによる同じ
  // 投稿のリポストが2行並んでいた。リポスト行を優先して残す。
  const seenCollectedIds = new Set<string>();
  const dedupeIntoCollected = (batch: any[]) => {
    for (const item of batch) {
      if (seenCollectedIds.has(item.id)) {
        if (item.repostedBy) {
          const idx = collected.findIndex((c) => c.id === item.id);
          if (idx >= 0 && !collected[idx].repostedBy) {
            collected[idx] = item;
            // 2026-12-07 連続スイープ 2341 #31: 置き換え後に _sortAt 降順へ
            // 並べ直す。従来は先頭側の位置のまま古い _sortAt の行が残り、
            // 新しいリポストの時刻で並んだまま古いリポストを表示していた。
            collected.sort((a, b) => new Date(b._sortAt ?? b.createdAt).getTime() - new Date(a._sortAt ?? a.createdAt).getTime());
          }
        }
        continue;
      }
      seenCollectedIds.add(item.id);
      collected.push(item);
    }
  };
  // 2026-11-21 B2 (daily #16): バッチが枯渇したかどうかで hasMore を決める。
  // 2 段目の canViewPost で 50 件未満になっても、古い投稿が残っていれば
  // hasMore は true のままにする (返却件数で判定すると「もっと見る」が消える)。
  let exhausted = false;
  for (let b = 0; b < MAX_BATCHES && collected.length < PAGE_SIZE; b++) {
    const [batch, repostsBatch] = await Promise.all([
      prisma.post.findMany({
        where: { ...baseWhere, ...cursorWhereFor(cursor, "post") },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: BATCH_SIZE,
        include,
      }),
      prisma.repost.findMany({
        where: {
          userId: { in: feedVisibleMemberIds },
          ...cursorWhereFor(cursor, "repost"),
          post: { is: { AND: repostPostAnd } },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: BATCH_SIZE,
        include: { post: { include }, user: { select: memberAuthorSelect } },
      }),
    ]);
    if (batch.length === 0 && repostsBatch.length === 0) {
      exhausted = true;
      break;
    }
    // 投稿とリポスト行を _sortAt (投稿日時 / リポスト日時) で混ぜる。
    // 同じ投稿が両方に出る場合は、情報の多いリポスト版 (repostedBy 付き)
    // を 1 件だけ残す (posts route の mergeFeedPosts と同じ)。
    const byId = new Map<string, any>();
    for (const p of batch) byId.set(p.id, { ...p, _sortAt: p.createdAt });
    for (const r of repostsBatch) {
      if (!r.post) continue;
      byId.set(r.post.id, { ...r.post, repostedBy: r.user, repostId: r.id, _sortAt: r.createdAt });
    }
    const batchMerged = [...byId.values()].sort(
      (a, b) => new Date(b._sortAt).getTime() - new Date(a._sortAt).getTime()
    );
    const lastRaw = batchMerged[batchMerged.length - 1];
    const batchBoundaryAt = lastRaw._sortAt || lastRaw.createdAt;
    cursor = { createdAt: batchBoundaryAt, ...cursorIdsAt(batchMerged, batchBoundaryAt) };
    dedupeIntoCollected(batchMerged.filter((p) => !isMutedPost(p)));
    if (batch.length < BATCH_SIZE && repostsBatch.length < BATCH_SIZE) {
      exhausted = true;
      break;
    }
  }
  const posts = collected.slice(0, PAGE_SIZE);

  // 念のための 2 段目: 取得後の各投稿に canViewPost を再度適用する
  // (AND 包みの条件だけでは引用・鍵アカウントの組み合わせを見落とす恐れがあるため)。
  const visible = posts.filter(
    (p) =>
      canViewPost({
        meId,
        isAdmin,
        authorId: p.authorId,
        visibility: (p as any).visibility,
        followingIds,
        closeFriendOwnerIds,
      })
  );

  await applyReactionSummaries(visible, meId);
  // 2026-12-08 連続スイープ 0741 #6: 返信件数を可視件数に寄せる
  // （フィード末尾と同じ。ブロック／ミュート／鍵アカ・公開範囲で絞る）。
  await applyVisibleReplyCounts(visible, meId, isAdmin, followingIds, closeFriendOwnerIds, excludedIds);
  const bookmarks = await prisma.bookmark.findMany({
    where: { userId: meId, postId: { in: visible.map((p) => p.id) } },
    select: { postId: true },
  });
  const bookmarkedIds = new Set(bookmarks.map((b) => b.postId));

  const shaped = visible.map((p: any) => {
    // 2026-11-21: ゴミ箱の引用先は表示しない (引用元の本文が漏れるため)。
    // 2026-11-29 連続スイープ 1541 #41: 引用先の作者がミュート／ブロック
    // 対象 (excludedIds) や「興味なし」(hiddenAuthorIds) でも弾く。
    // 2026-12-12 連続スイープ 2341 #34: 判定は canViewQuote に共通化
    // (ミュートワード判定と同じ判定を使う)。
    const canViewQuoted = canViewQuote(p);
    return {
      ...p,
      liked: (p.reactions || []).some((r: any) => r.emoji === "❤️" && (r.reacted ?? r.userId === meId)),
      reposted: (p.reposts && p.reposts.length > 0) || false,
      bookmarked: bookmarkedIds.has(p.id),
      quotePost: canViewQuoted
        ? { ...p.quotePost, poll: p.quotePost.poll ? shapePoll(p.quotePost.poll, meId) : null }
        : null,
      // 2026-12-07 blitz 1941 #6: 隠れた引用に専用文言を出すため
      // quoteHidden を立てる (ホーム側の shapePost と同じ式。従来は
      // 無く、引用コメントだけが文脈なしで残っていた)。
      quoteHidden: !!p.quotePostId && !canViewQuoted,
      poll: p.poll ? shapePoll(p.poll, meId) : null,
    };
  });
  // 2026-11-22 2341 #13 追加修正: 収集済みが PAGE_SIZE を超えた場合
  // (投稿 50 件 + リポストを混ぜると 1 バッチで 51 件以上になる)、
  // 生カーソルだと余り分が次ページでスキップされる。hasMore は余りの
  // 有無も見て、余りがあるときのカーソルはページ末尾の収集済みアイテム
  // (_sortAt + repostId/post id) にする。
  const hasMore = collected.length > PAGE_SIZE || !exhausted;
  const boundary = collected.length > PAGE_SIZE ? posts[PAGE_SIZE - 1] : null;
  const boundaryAt = boundary ? boundary._sortAt || boundary.createdAt : null;
  const pageCursor: TlCursor | null = boundary
    ? { createdAt: boundaryAt, ...cursorIdsAt(posts, boundaryAt) }
    : cursor;
  // 2026-12-12 日次 #15: 第4の空ケース (投稿はあるが可視性・
  // ミュートワード・feedHide 投稿単位で全滅) は、初回ページ・空のときだけ
  // count クエリを1回追加して no_visible_posts と区別する。投稿が本当に
  // 0 件なら emptyReason は null (現行文言のまま)。カーソル付きページの
  // 空には理由を付けない (読み切りのため)。
  let emptyReason: string | null = null;
  if (shaped.length === 0 && !hasMore && !cursorDate) {
    const rawCount = await prisma.post.count({
      where: { authorId: { in: feedVisibleMemberIds }, parentId: null },
    });
    if (rawCount > 0) emptyReason = reasonFor("no_visible_posts");
  }
  return NextResponse.json({
    items: shaped,
    hasMore,
    nextCursor: hasMore && pageCursor ? pageCursor.createdAt.toISOString() : null,
    nextCursorId: hasMore && pageCursor ? encodeCursorId(pageCursor) : null,
    emptyReason,
  });
}
