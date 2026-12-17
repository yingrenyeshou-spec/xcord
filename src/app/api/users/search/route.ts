import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { escapeLikePattern } from "@/lib/likeEscape";

const USER_SELECT = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isPrivate: true,
  isVerified: true,
  isAdmin: true,
} as const;

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  // 2026-11-22 1541 #5: 投稿検索と同じ 30回/分＋100字切り詰め。
  // 従来はレート制限も長さ上限もなく、キー入力ごとに叩かれるため
  // LIKE スキャンを無制限に連打できた。
  // 2026-11-28 0741 #11: 先頭の @ は除去して検索する (@alice でも
  // alice と同じ結果になる。lists/[id]/members と同じ方式)。
  const q = (searchParams.get("q") || "").trim().replace(/^@/, "");
  // 2026-12-13 連続スイープ 2341 #53: 100字超過は無言で切り捨てず 400
  // (切り捨てると別クエリの結果が返る)。
  if (q.length > 100) return NextResponse.json({ error: "検索クエリは100字までです" }, { status: 400 });
  if (!q) return NextResponse.json([]);
  // 2026-12-12 日次 検索 #10: limit＋offset の後方互換ページング。
  // JS 側の再ソート（compareByTextMatch＋フォロー／DM 回数ブースト）と
  // 相性が悪いため username カーソルではなく offset（表示済み件数）を
  // 使う。指定が無いときは従来通り先頭 20 件の素の配列を返す（既存の
  // 呼び出し元 10 箇所は配列を期待するため、既定動作は変えない）。
  // limit／offset／cursor のいずれか付き時は { users, hasMore, nextCursor }
  // を返す（nextCursor は次の offset）。cursor は offset の旧名として
  // 受け付ける。候補は最大 270 件まで集める（前方一致 20＋部分一致 100＋
  // フォロー中救済 50＋表示名前方一致救済 50＋ユーザー名前方一致救済 50）
  // ため、ページングで辿れるのも最大 270 件まで。
  const PAGE_SIZE = 20;
  const cursorParam = searchParams.get("cursor");
  const offsetParam = searchParams.get("offset");
  const limitParam = searchParams.get("limit");
  let offset = 0;
  for (const p of [cursorParam, offsetParam]) {
    if (p !== null) {
      if (!/^\d+$/.test(p)) return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
      offset = Number(p);
    }
  }
  const limitRaw = limitParam === null ? NaN : Number(limitParam);
  const limit = limitParam === null ? PAGE_SIZE : Math.min(100, Math.max(1, Number.isNaN(limitRaw) ? PAGE_SIZE : limitRaw));
  const pagedMode = cursorParam !== null || offsetParam !== null || limitParam !== null;
  const paged = (list: any[]) => {
    if (!pagedMode) return list.slice(0, PAGE_SIZE);
    const page = list.slice(offset, offset + limit);
    const next = offset + page.length;
    return { users: page, hasMore: next < list.length, nextCursor: next < list.length ? String(next) : null };
  };

  const session = await getServerSession(authOptions);
  const meId = session?.user?.id as string | undefined;
  // 2026-11-22 1541 #5: 投稿検索と同じ 30回/分に制限する。未ログイン時は
  // IP 別のバケットにする (全員共有の "anon" だと 1 人の連打で全員 429 になる)。
  if (isRateLimited(`user-search:${meId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "検索が多すぎます。少し待ってください" }, { status: 429 });
  }
  const normalizedQuery = q.toLowerCase();

  // 2026-11-21 B2: ブロック/ミュート除外を take の前に DB 条件へ入れる。
  // 取得後に弾くと、上位 50 件が除外対象ばかりのときに一致が欠落する。
  const excludedIds = await getExcludedAuthorIds(meId);
  // 2026-12-17 日次 #20: 親しい友達の追加検索 (?includeMuted=1) では
  // 自分がミュート中の相手も候補に出す。従来は検索から除外され
  // 追加できなかったのに、指定済みの相手をミュートしても指定は
  // 残る非対称があった。ブロック関係 (双方向) は従来どおり除外。
  if (meId && searchParams.get("includeMuted") === "1") {
    const myMutes = await prisma.mute.findMany({
      where: { muterId: meId },
      select: { mutedId: true },
    });
    const myBlocks = await prisma.block.findMany({
      where: { OR: [{ blockerId: meId }, { blockedId: meId }] },
      select: { blockerId: true, blockedId: true },
    });
    const blockedIds = new Set(
      myBlocks.map((b) => (b.blockerId === meId ? b.blockedId : b.blockerId))
    );
    for (const m of myMutes) {
      if (!blockedIds.has(m.mutedId)) excludedIds.delete(m.mutedId);
    }
  }
  // 2026-12-04 1341 #5: 自分自身も検索結果から除外する。従来は自分が
  // 残り、新規DMで自分を選ぶと送信 400 の行き止まり会話が開けた。
  // candidateIds 側の除外だけでは返却に使われないため、ここで弾く。
  if (meId) excludedIds.add(meId);
  // 2026-11-23 設定班 2341 #12: 完全一致 (前方一致) を先に別クエリで取る。
  // 従来は orderBy なしの take: 50 だけだったため、一致ユーザーが
  // 先頭 50 件に入らないと完全一致でも検索結果に一切出なかった。
  // 2026-12-13 連続スイープ 2341 #32: username 完全一致は別クエリ
  // take:1 で必ず拾う。表示名「Alice…」の a01〜a120 のような
  // 前方一致が前方20＋部分100＋救済50を占有すると、username asc で
  // 後ろに来る @alice 本人がどのプールにも入らなかった。
  const exactUsernameUsers = await prisma.user.findMany({
    where: {
      username: { equals: normalizedQuery, mode: "insensitive" as const },
      ...(excludedIds.size > 0 ? { id: { notIn: Array.from(excludedIds) } } : {}),
    },
    select: USER_SELECT,
    take: 1,
  });
  const exactWhere = {
    OR: [
      { username: { startsWith: escapeLikePattern(normalizedQuery) } },
      { displayName: { startsWith: escapeLikePattern(q), mode: "insensitive" as const } },
    ],
    ...(excludedIds.size > 0 ? { id: { notIn: Array.from(excludedIds) } } : {}),
  };
  const exactUsers = await prisma.user.findMany({
    where: exactWhere,
    select: USER_SELECT,
    // 2026-12-07 連続スイープ 2341 #3: 前方一致クエリに orderBy を付ける。
    // 従来は順序不定の take: 20 のため、同じ prefix が21人以上いると
    // 完全一致のユーザーが切り捨てられることがあった。username asc なら
    // 完全一致（"alice" < "alice1"）が必ず先頭に来る。
    orderBy: [{ username: "asc" }],
    take: 20,
  });
  const exactIds = new Set([...exactUsernameUsers, ...exactUsers].map((u) => u.id));
  const users = await prisma.user.findMany({
    where: {
      OR: [
        { username: { contains: escapeLikePattern(normalizedQuery) } },
        { displayName: { contains: escapeLikePattern(q), mode: "insensitive" } },
      ],
      id: { notIn: [...Array.from(excludedIds), ...Array.from(exactIds)] },
    },
    select: USER_SELECT,
    orderBy: [{ username: "asc" }],
    // 2026-12-10 連続スイープ 2341 #8: 50 → 100 に広げる。
    // それだけでは短いクエリで後ろのフォロー中ユーザーが漏れるため、
    // 下のフォロー中ユーザー別クエリと併用する。
    take: 100,
  });
  // 2026-12-10 連続スイープ 2341 #8: フォロー中の一致ユーザーは別クエリで
  // 必ず拾う。従来は contains クエリの take: 50＋username asc だけで切って
  // いたため、短いクエリ（「a」「た」等）でユーザー名が後ろのフォロー中
  // ユーザーが取得されず、最終ランキングのフォローブーストが届かなかった。
  let followedMatches: typeof users = [];
  if (meId) {
    const alreadyIds = new Set([
      ...Array.from(excludedIds),
      ...exactIds,
      ...users.map((u) => u.id),
    ]);
    followedMatches = await prisma.user.findMany({
      where: {
        OR: [
          { username: { contains: escapeLikePattern(normalizedQuery) } },
          { displayName: { contains: escapeLikePattern(q), mode: "insensitive" } },
        ],
        id: { notIn: Array.from(alreadyIds) },
        followers: { some: { followerId: meId } },
      },
      select: USER_SELECT,
      // 2026-12-12 連続スイープ 0741 #6: 救済クエリにも orderBy を付ける。
      // 従来は順序不定の take: 50 のため、一致ユーザーが取得ごとに漏れたり
      // 出たりした（exactUsers／contains と同形）。
      orderBy: [{ username: "asc" }],
      take: 50,
    });
  }
  // 2026-12-11 連続スイープ 1541 #7: 表示名前方一致のユーザーは別クエリで
  // 必ず拾う。exactUsers は username asc・take: 20 のため、ユーザー名が後ろの
  // 表示名前方一致ユーザーが切られ、contains クエリ (take: 100・同じく
  // username asc) でも漏れうる。フォロー中ユーザー救済 (2341 #8) と同形。
  let displayNameMatches: typeof users = [];
  {
    const alreadyIds = new Set([
      ...Array.from(excludedIds),
      ...exactIds,
      ...users.map((u) => u.id),
      ...followedMatches.map((u) => u.id),
    ]);
    displayNameMatches = await prisma.user.findMany({
      where: {
        displayName: { startsWith: escapeLikePattern(q), mode: "insensitive" as const },
        id: { notIn: Array.from(alreadyIds) },
      },
      select: USER_SELECT,
      // 2026-12-12 連続スイープ 0741 #6: 救済クエリにも orderBy を付ける
      // （フォロー中ユーザー救済クエリと同型）。
      orderBy: [{ username: "asc" }],
      take: 50,
    });
  }
  // 2026-12-14 連続スイープ 2341 #23: username 前方一致の救済クエリ。
  // exactUsers は username／表示名 前方一致の OR を username asc・
  // take: 20 で切るため、表示名前方一致の20人に枠を占有されると
  // username 前方一致の21人目以降が contains (take: 100) でも漏れ得た
  // (表示名前方一致救済 1541 #7 の username 側の双子)。既出を除いて
  // username 前方一致だけを別クエリで必ず拾う。
  let usernamePrefixMatches: typeof users = [];
  {
    const alreadyIds = new Set([
      ...Array.from(excludedIds),
      ...exactIds,
      ...users.map((u) => u.id),
      ...followedMatches.map((u) => u.id),
      ...displayNameMatches.map((u) => u.id),
    ]);
    usernamePrefixMatches = await prisma.user.findMany({
      where: {
        username: { startsWith: escapeLikePattern(normalizedQuery) },
        id: { notIn: Array.from(alreadyIds) },
      },
      select: USER_SELECT,
      orderBy: [{ username: "asc" }],
      take: 50,
    });
  }
  // 前方一致を先頭に置いたうえで、従来通り compareByTextMatch で並べ替える。
  const exactUsernameIds = new Set(exactUsernameUsers.map((u) => u.id));
  const allUsers = [
    ...exactUsernameUsers,
    ...exactUsers.filter((u) => !exactUsernameIds.has(u.id)),
    ...users,
    ...followedMatches,
    ...displayNameMatches,
    ...usernamePrefixMatches,
  ];

  // 除外は上の where で済んでいるため、ここではそのまま使う。
  const visibleUsers = allUsers;

  if (!meId) {
    return NextResponse.json(
      paged(visibleUsers.sort((a, b) => compareByTextMatch(a, b, normalizedQuery)))
    );
  }

  const candidateIds = visibleUsers.map((user) => user.id).filter((id) => id !== meId);
  const [following, directMessageCounts] = await Promise.all([
    prisma.follow.findMany({
      where: { followerId: meId, followingId: { in: candidateIds } },
      select: { followingId: true },
    }),
    prisma.directMessage.groupBy({
      by: ["senderId", "receiverId"],
      where: {
        OR: [
          { senderId: meId, receiverId: { in: candidateIds } },
          { receiverId: meId, senderId: { in: candidateIds } },
        ],
      },
      _count: { _all: true },
    }),
  ]);

  const followingIds = new Set(following.map((follow) => follow.followingId));
  const interactionCounts = new Map<string, number>();
  for (const row of directMessageCounts) {
    const otherId = row.senderId === meId ? row.receiverId : row.senderId;
    interactionCounts.set(otherId, (interactionCounts.get(otherId) || 0) + row._count._all);
  }

  const rankedUsers = visibleUsers
    .map((user) => ({
      ...user,
      _isFollowed: followingIds.has(user.id),
      _interactionCount: interactionCounts.get(user.id) || 0,
    }))
    .sort((a, b) => {
      const textMatch = compareByTextMatch(a, b, normalizedQuery);
      if (textMatch !== 0) return textMatch;
      if (a._isFollowed !== b._isFollowed) return a._isFollowed ? -1 : 1;
      if (a._interactionCount !== b._interactionCount) return b._interactionCount - a._interactionCount;
      return a.username.localeCompare(b.username);
    })
    .map(({ _isFollowed, _interactionCount, ...user }) => user);

  return NextResponse.json(paged(rankedUsers));
}

function compareByTextMatch(
  a: { username: string; displayName: string },
  b: { username: string; displayName: string },
  normalizedQuery: string
) {
  const aRank = textMatchRank(a, normalizedQuery);
  const bRank = textMatchRank(b, normalizedQuery);
  if (aRank !== bRank) return aRank - bRank;
  return a.username.localeCompare(b.username);
}

function textMatchRank(user: { username: string; displayName: string }, normalizedQuery: string) {
  const username = user.username.toLowerCase();
  const displayName = user.displayName.toLowerCase();
  // 2026-12-13 連続スイープ 2341 #32: username 完全一致を最上位にする。
  if (username === normalizedQuery) return -1;
  if (username.startsWith(normalizedQuery)) return 0;
  if (displayName.startsWith(normalizedQuery)) return 1;
  if (username.includes(normalizedQuery)) return 2;
  return displayName.includes(normalizedQuery) ? 3 : 4;
}
