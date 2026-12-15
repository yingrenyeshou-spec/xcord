import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewChannel } from "@/lib/permissions";
import { getAttachmentKind } from "@/lib/attachments";
import { isRateLimited } from "@/lib/rateLimit";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { escapeLikePattern } from "@/lib/likeEscape";

// GET /api/servers/[id]/messages/search?q=<検索語>&before=<ISO>&beforeId=<id>
// サーバー内のメッセージを検索する（Discord の検索ボックス相当）。
// 演算子: from:ユーザー名 / has:image|video|file|link|voice / before:YYYY-MM-DD / after:YYYY-MM-DD / since:YYYY-MM-DD / until:YYYY-MM-DD
// (日付は投稿検索と同じ JST 解釈。引用符付き from:"山田 太郎" 対応。未知の演算子・不正な日付は 400)
// 閲覧できるチャンネルのみ対象。ブロックしたユーザーのメッセージは除外する。
const URL_RE = /https?:\/\/\S+/;

// 2026-12-07 連続スイープ 1541 #7: 投稿検索と同じく、引用符付き from:・
// 未知の has: /演算子・不正な日付は黙ってリテラル検索に落とさず 400 を返す。
// 日付は投稿検索と同じ JST 解釈 (+09:00)。存在しない日付 (2026-02-30 等)
// は Date の繰り上がりを採用せず 400 にする。
function parseQuery(q: string): { text: string[]; from: string | null; has: string | null; before: Date | null; after: Date | null; error?: string } {
  // 2026-11-21 B2 (投稿検索と同形): from:"山田 太郎" を空白で割る前に抜き出す。
  let from: string | null = null;
  let rest = q;
  // 2026-12-13 連続スイープ 1541 #66: from:"" のような空の from は 400。
  if (/from:""/i.test(rest) || /from:''/i.test(rest)) {
    return { text: [], from: null, has: null, before: null, after: null, error: "from: の後にユーザー名を入力してください（例: from:名前）" };
  }
  const fromQuoted = rest.match(/from:"([^"]+)"/i) || rest.match(/from:'([^']+)'/i);
  if (fromQuoted) {
    from = fromQuoted[1].trim().replace(/^@/, "").trim() || null;
    if (!from) {
      return { text: [], from: null, has: null, before: null, after: null, error: "from: の後にユーザー名を入力してください（例: from:名前）" };
    }
    rest = rest.replace(fromQuoted[0], " ");
  } else if (/from:"[^"]*$/i.test(rest) || /from:'[^']*$/i.test(rest)) {
    return { text: [], from: null, has: null, before: null, after: null, error: "from: の引用符が閉じていません（例: from:\"山田 太郎\"）" };
  }
  // 2026-12-13 連続スイープ 0741 #32/#33: 引用符フレーズは1トークンとして
  // 抜き出し、演算子判定を飛ばして本文のリテラルにする (共通パーサーと
  // 同型)。未閉じ引用符は 400。
  if ((rest.match(/"/g) || []).length % 2 === 1) {
    return { text: [], from: null, has: null, before: null, after: null, error: '引用符 "..." は閉じて入力してください（例: "hello world"）' };
  }
  const tokens = rest.match(/"[^"]*"|\S+/g) ?? [];
  const text: string[] = [];
  let has: string | null = null;
  let before: Date | null = null;
  let after: Date | null = null;
  // 2026-11-22 1541 #15 (投稿検索の parseJstDate と同形): 月日の範囲を先に
  // 検証し、不正なら null を返す。JST (+09:00) で解釈する。
  const parseJstDate = (str: string, endOfDay: boolean): Date | null => {
    const [y, m, d] = str.split("-").map(Number);
    if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
    const dt = new Date(`${str}T${endOfDay ? "23:59:59.999" : "00:00:00"}+09:00`);
    return Number.isNaN(dt.getTime()) ? null : dt;
  };
  for (const t of tokens) {
    if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) {
      const literal = t.slice(1, -1);
      if (literal) text.push(literal);
      continue;
    }
    if (t.includes('"')) {
      return { text: [], from: null, has: null, before: null, after: null, error: `引用符 "..." は閉じて入力してください: ${t}（例: "hello world"）` };
    }
    if (/^from:$/i.test(t)) {
      return { text: [], from: null, has: null, before: null, after: null, error: "from: の後にユーザー名を入力してください（例: from:名前）" };
    }
    const m = t.match(/^from:(.+)$/i);
    if (m) {
      if (from !== null) return { text: [], from: null, has: null, before: null, after: null, error: `from: は1つまで指定できます: ${t}` };
      // 2026-12-13 連続スイープ 1541 #66: from:@ だけの空 from は 400。
      from = m[1].replace(/^@/, "").trim();
      if (!from) return { text: [], from: null, has: null, before: null, after: null, error: "from: の後にユーザー名を入力してください（例: from:名前）" };
      continue;
    }
    // 2026-12-13 連続スイープ 2341 #48: 値なし has: は共通パーサーと
    // 同じ文言で 400 (従来は未知演算子の汎用文言になっていた)。
    if (/^has:$/i.test(t)) {
      return { text: [], from: null, has: null, before: null, after: null, error: "has: の後に image / video / file / link / voice のいずれかを入力してください（例: has:image）" };
    }
    const hum = t.match(/^has:(.+)$/i);
    if (hum) {
      // 2026-12-13 連続スイープ 0741 #33: 共通パーサーと同じく has: の
      // 重複は無言上書きせず 400。日本語別名も共通パーサーに揃える。
      let kind = hum[1].toLowerCase();
      const kindAlias: Record<string, string> = { "画像": "image", "動画": "video", "ファイル": "file", "リンク": "link", "ボイス": "voice", "音声": "voice" };
      if (kindAlias[kind]) kind = kindAlias[kind];
      if (!["image", "video", "file", "link", "voice"].includes(kind)) {
        return { text: [], from: null, has: null, before: null, after: null, error: `対応していない has: 演算子です: ${t}（使えるのは has:image / has:video / has:file / has:link / has:voice）` };
      }
      if (has !== null) return { text: [], from: null, has: null, before: null, after: null, error: `has: は1つまで指定できます: ${t}` };
      has = kind;
      continue;
    }
    const bm = t.match(/^before:(\d{4}-\d{2}-\d{2})$/i);
    if (bm) {
      const d = parseJstDate(bm[1], true);
      if (!d) return { text: [], from: null, has: null, before: null, after: null, error: `日付が正しくありません: ${bm[1]}` };
      if (before !== null) return { text: [], from: null, has: null, before: null, after: null, error: `before: は1つまで指定できます: ${t}` };
      before = d;
      continue;
    }
    const am = t.match(/^after:(\d{4}-\d{2}-\d{2})$/i);
    if (am) {
      const d = parseJstDate(am[1], false);
      if (!d) return { text: [], from: null, has: null, before: null, after: null, error: `日付が正しくありません: ${am[1]}` };
      if (after !== null) return { text: [], from: null, has: null, before: null, after: null, error: `after: は1つまで指定できます: ${t}` };
      after = d;
      continue;
    }
    // 2026-12-07 連続スイープ 2341 #14: since:/until: を before:/after:
    // の別名として追加する（投稿検索と同じ JST 解釈・形式チェック）。
    // since: は after:、until: は before: と同じ変数に入る。
    const sm = t.match(/^since:(\d{4}-\d{2}-\d{2})$/i);
    if (sm) {
      const d = parseJstDate(sm[1], false);
      if (!d) return { text: [], from: null, has: null, before: null, after: null, error: `日付が正しくありません: ${sm[1]}` };
      if (after !== null) return { text: [], from: null, has: null, before: null, after: null, error: `after: / since: は1つまで指定できます: ${t}` };
      after = d;
      continue;
    }
    const um = t.match(/^until:(\d{4}-\d{2}-\d{2})$/i);
    if (um) {
      const d = parseJstDate(um[1], true);
      if (!d) return { text: [], from: null, has: null, before: null, after: null, error: `日付が正しくありません: ${um[1]}` };
      if (before !== null) return { text: [], from: null, has: null, before: null, after: null, error: `before: / until: は1つまで指定できます: ${t}` };
      before = d;
      continue;
    }
    // 0埋めなしの日付 (before:2026-1-5 等) は正規表現に合わず、従来は
    // 黙って本文検索に落ちて 0 件になっていた。
    if (/^before:/i.test(t) || /^after:/i.test(t) || /^since:/i.test(t) || /^until:/i.test(t)) {
      return { text: [], from: null, has: null, before: null, after: null, error: `日付は YYYY-MM-DD 形式で入力してください: ${t}（例: before:2026-01-05）` };
    }
    // 未対応の演算子 (has:audio 等) は黙ってリテラル検索にせず 400 で知らせる。
    // URL (https://...) と時刻 (12:30 等) は演算子ではないため対象外。
    if (/^[a-zA-Z][a-zA-Z0-9_]*:/.test(t) && !t.includes("://")) {
      return { text: [], from: null, has: null, before: null, after: null, error: `対応していない検索演算子です: ${t}（使えるのは from: / has:image / has:video / has:file / has:link / has:voice / before:YYYY-MM-DD / after:YYYY-MM-DD / since:YYYY-MM-DD / until:YYYY-MM-DD）` };
    }
    text.push(t);
  }
  // 2026-12-13 連続スイープ 0741 #33: 逆転した日付範囲は無言0件にせず
  // 400 (共通パーサー・投稿検索と同じ)。
  if (after && before && after > before) {
    return { text: [], from: null, has: null, before: null, after: null, error: "after: / since: が before: / until: より後の日付になっています" };
  }
  return { text, from, has, before, after };
}

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  const { searchParams } = new URL(req.url);
  // 2026-12-13 連続スイープ 2341 #53: 200字超過は無言で切り捨てず 400
  // (切り捨てると別クエリの結果が返る。巨大な LIKE 対策も兼ねる)。
  const q = (searchParams.get("q") || "").trim();
  if (q.length > 200) return NextResponse.json({ error: "検索クエリは200字までです" }, { status: 400 });
  if (!q) return NextResponse.json({ results: [], hasMore: false, nextCursorCreatedAt: null, nextCursorId: null });
  const { text, from, has, before, after, error } = parseQuery(q);
  if (error) return NextResponse.json({ error }, { status: 400 });
  if (text.length === 0 && !from && !has && !before && !after) return NextResponse.json({ results: [], hasMore: false, nextCursorCreatedAt: null, nextCursorId: null });

  // INPUT #11: 重い検索 (最大 200 件取得＋JS フィルタ) に 30回/分。
  if (isRateLimited(`msg-search:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "検索回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const beforeParam = searchParams.get("before");
  const beforeDate = beforeParam && !Number.isNaN(Date.parse(beforeParam)) ? new Date(beforeParam) : null;
  const beforeIdParam = searchParams.get("beforeId");
  // 2026-12-08 連続スイープ 0941 #1: 解析不能な before / before なしの孤立した
  // beforeId は 400 にする (従来は黙って 1 ページ目を返し直していた)。
  if (beforeParam && Number.isNaN(Date.parse(beforeParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  if (!beforeParam && beforeIdParam) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  const limit = Math.min(50, Math.max(1, Number(searchParams.get("limit")) || 25));

  const server = await prisma.server.findUnique({
    where: { id: params.id },
    include: {
      channels: { select: { id: true, name: true, type: true, isPrivate: true, allowedRoles: { select: { roleId: true, canView: true } }, allowedMembers: { select: { serverMemberId: true, canView: true } } } },
    },
  });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const meMember = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: me, serverId: params.id } },
    include: { roles: { include: { role: true } } },
  });
  if (!meMember) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  const myRoles = meMember.roles.map((r) => r.role);
  const isOwner = server.ownerId === me;
  const visibleChannelIds = server.channels
    .filter((c) => canViewChannel(c, { isOwner, roles: myRoles, serverMemberId: meMember.id }))
    .map((c) => c.id);
  if (visibleChannelIds.length === 0) return NextResponse.json({ results: [], hasMore: false, nextCursorCreatedAt: null, nextCursorId: null });
  const channelById = new Map(server.channels.map((c) => [c.id, c]));

  // 2026-12-13 連続スイープ 0741 #36: 除外は自分がブロックした相手だけ
  // でなく双方向ブロック＋ミュート (getExcludedAuthorIds。投稿検索と同じ)。
  // 従来は被ブロック／ミュート相手のメッセージが検索結果に残っていた。
  const blockedIds = await getExcludedAuthorIds(me);

  // 2026-12-08 連続スイープ 0741 #11: from: のユーザーが存在しない
  // ときは 400 で知らせる。従来は無言で空結果になり、タイプミスが
  // 「該当メッセージゼロ」に見えた（投稿検索 #19 と同じ方針）。
  if (from) {
    const fromExists = await prisma.user.findFirst({
      where: {
        // 2026-12-13 連続スイープ 0741 #36: 存在確認にも除外集合を当てる。
        // 除外相手だけに当たる場合は不存在と同じ 400 にし、存在確認の
        // オラクルにしない (投稿検索 2341 #39 と同じ)。
        ...(blockedIds.size > 0 ? { id: { notIn: Array.from(blockedIds) } } : {}),
        OR: [
          { username: { contains: escapeLikePattern(from), mode: "insensitive" } },
          { displayName: { contains: escapeLikePattern(from), mode: "insensitive" } },
        ],
      },
      select: { id: true },
    });
    if (!fromExists) return NextResponse.json({ error: `from: に指定したユーザーが見つかりません: ${from}` }, { status: 400 });
  }

  // has: は添付ファイルの拡張子で判定するため、DB では絞れず JS で後処理する。
  // その分だけ広め（200件）に取り、フィルタ後に limit 件へ絞る。
  // カーソル（before）と日付演算子（before:/after:）はどちらも createdAt を使うため AND で合成する。
  const and: any[] = [];
  if (beforeDate) {
    if (beforeIdParam) {
      and.push({ OR: [{ createdAt: { lt: beforeDate } }, { createdAt: beforeDate, id: { lt: beforeIdParam } }] });
    } else {
      and.push({ createdAt: { lt: beforeDate } });
    }
  }
  if (before || after) {
    and.push({ createdAt: { ...(before ? { lte: before } : {}), ...(after ? { gte: after } : {}) } });
  }
  const where: any = {
    channelId: { in: visibleChannelIds },
    ...(blockedIds.size > 0 ? { userId: { notIn: Array.from(blockedIds) } } : {}),
    // 2026-12-13 連続スイープ 1541 #66: 各キーワードを AND で判定。
    ...(text.length > 0
      ? { AND: [...and, ...text.map((t) => ({ content: { contains: escapeLikePattern(t), mode: "insensitive" as const } }))] }
      : and.length
        ? { AND: and }
        : {}),
    ...(from
      ? {
          user: {
            OR: [
              { username: { contains: escapeLikePattern(from), mode: "insensitive" } },
              { displayName: { contains: escapeLikePattern(from), mode: "insensitive" } },
            ],
          },
        }
      : {}),
  };
  const window_ = await prisma.channelMessage.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 200,
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      channel: { select: { id: true, name: true, type: true } },
    },
  });

  const filtered = window_.filter((m) => {
    if (blockedIds.has(m.userId)) return false;
    if (!has) return true;
    const urls = [...(m.images || []), ...(m.imageUrl ? [m.imageUrl] : [])];
    if (has === "image") return urls.some((u) => getAttachmentKind(u) === "image");
    if (has === "video") return urls.some((u) => getAttachmentKind(u) === "video");
    if (has === "file") return urls.some((u) => getAttachmentKind(u) === "file");
    if (has === "link") return URL_RE.test(m.content);
    // 2026-12-12 日次 検索 #7: has:voice は DM・グループと同型に
    // #voice 付き URL で判定する（ボイスは本文空＋#voice 付き URL で保存される）。
    if (has === "voice") return urls.some((u) => typeof u === "string" && u.includes("#voice"));
    return true;
  });
  const results = filtered.slice(0, limit);
  // 2026-11-24 日次 #13: hasMore はフィルタ後の件数だけでは決めない。
  // 200 件ウィンドウが満杯（＝DB 側に続きがありうる）なら、フィルタ後の
  // 件数が limit 以下でも hasMore: true にする。ウィンドウ外の一致を見落とさないため。
  // 2026-12-13 連続スイープ 0741 #30: 次窓のカーソルをサーバーが返す
  // (グループ検索と同じフィールド名)。従来は一致0件＋hasMore のとき
  // クライアントが results 末尾を無条件参照してクラッシュした。
  // 一致が limit を超える場合は最後に返した一致、それ以下は窓末尾。
  const nextCursorRow = filtered.length > limit ? results[results.length - 1] : window_[window_.length - 1];
  return NextResponse.json({
    results,
    hasMore: filtered.length > limit || window_.length >= 200,
    nextCursorCreatedAt: nextCursorRow ? new Date(nextCursorRow.createdAt).toISOString() : null,
    nextCursorId: nextCursorRow ? nextCursorRow.id : null,
  });
}
