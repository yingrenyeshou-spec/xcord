import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decryptMessages, notExpiredWhere } from "@/lib/dmPrivacy";
import { getAttachmentKind } from "@/lib/attachments";
import { isRateLimited } from "@/lib/rateLimit";

const URL_RE = /https?:\/\/\S+/;

// GET /api/groups/[id]/messages/search?q=<検索語>&before=<ISO>&beforeId=<id>
// グループ内のメッセージを検索する（チャンネルの /api/servers/[id]/messages/search 相当）。
// 演算子: from:ユーザー名（送信者で絞る）/ has:image|video|file|link /
// since:YYYY-MM-DD / until:YYYY-MM-DD。
// それ以外は本文の部分一致（大文字小文字を区別しない）。
// グループの本文は DB で暗号化されているため、DB 側の contains 検索はできない。
// 直近 500 件を取り出して復号してから JS で絞る（それより古いメッセージは
// 検索対象外になる。windowLimited: true で分かるように返す）。
// メンバー限定。ブロックしたユーザーのメッセージは除外する。
const SEARCH_WINDOW = 500;

// 2026-12-06 1341 #6: from: は空白を含む表示名に対応する。
// - from:"山田 太郎" → 引用符内を1つの送信者名として扱う (本文検索と併用可)。
// - from:山田 太郎 → 引用符なしは後続のトークンも送信者名として消費する
//   (次の演算子 key: まで)。from:山田 こんにちは のように本文も絞りたい
//   場合は from:"山田" こんにちは と引用符で区切ること。
function parseQuery(q: string): { text: string | null; from: string | null; since: Date | null; until: Date | null; has?: string | null; error?: string } {
  const rawTokens = q.match(/from:"[^"]*"|"[^"]*"|\S+/g) ?? [];
  const text: string[] = [];
  let from: string | null = null;
  let since: Date | null = null;
  let until: Date | null = null;
  let has: string | null = null;
  // 2026-12-07 連続スイープ 2341 #14: 投稿検索と同じ JST 解釈の日付パーサー。
  const parseJstDate = (str: string, endOfDay: boolean): Date | null => {
    const [y, m, d] = str.split("-").map(Number);
    if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
    const dt = new Date(`${str}T${endOfDay ? "23:59:59.999" : "00:00:00"}+09:00`);
    return Number.isNaN(dt.getTime()) ? null : dt;
  };
  for (let i = 0; i < rawTokens.length; i++) {
    const raw = rawTokens[i];
    const quoted = raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2;
    const t = quoted ? raw.slice(1, -1) : raw;
    // 2026-12-07 連続スイープ 2141 #5: チャンネル検索と同じ has: 演算子。
    // 従来は has:image が本文の部分一致文字として扱われ、実質ヒットしなかった。
    const hm = t.match(/^has:(.+)$/i);
    if (hm) {
      const kind = hm[1].toLowerCase();
      if (!["image", "video", "file", "link"].includes(kind)) {
        return { text: null, from: null, since: null, until: null, error: `has: は image / video / file / link から選んでください: ${t}` };
      }
      if (has !== null) return { text: null, from: null, since: null, until: null, error: `has: は1つまで指定できます: ${t}` };
      has = kind;
      continue;
    }
    const m = t.match(/^from:(.+)$/i);
    if (m) {
      // 2026-12-07 連続スイープ 2341 #13: 2つ目の from: は投稿検索と
      // 同じく 400 にする（従来は無言で上書きされていた）。
      if (from !== null) return { text: null, from: null, since: null, until: null, error: `from: は1つまで指定できます: ${t}` };
      let value = m[1];
      if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
        value = value.slice(1, -1);
      } else {
        // 引用符なし: 後続のトークンを送信者名として消費する。
        const parts = [value];
        while (i + 1 < rawTokens.length) {
          const next = rawTokens[i + 1];
          if (/^[a-zA-Z]+:/.test(next)) break;
          i++;
          parts.push(next.startsWith('"') && next.endsWith('"') && next.length >= 2 ? next.slice(1, -1) : next);
        }
        value = parts.join(" ");
      }
      from = value;
      continue;
    }
    // 2026-12-07 連続スイープ 2341 #14: since:/until: を追加する
    // （投稿検索と同じ JST 解釈・形式チェック。重複は 400）。
    const sm = t.match(/^since:(\d{4}-\d{2}-\d{2})$/);
    if (sm) {
      if (since !== null) return { text: null, from: null, since: null, until: null, error: `since: は1つまで指定できます: ${t}` };
      const d = parseJstDate(sm[1], false);
      if (!d) return { text: null, from: null, since: null, until: null, error: `日付が正しくありません: ${sm[1]}` };
      since = d;
      continue;
    }
    const um = t.match(/^until:(\d{4}-\d{2}-\d{2})$/);
    if (um) {
      if (until !== null) return { text: null, from: null, since: null, until: null, error: `until: は1つまで指定できます: ${t}` };
      const d = parseJstDate(um[1], true);
      if (!d) return { text: null, from: null, since: null, until: null, error: `日付が正しくありません: ${um[1]}` };
      until = d;
      continue;
    }
    if (/^since:/i.test(t) || /^until:/i.test(t)) {
      return { text: null, from: null, since: null, until: null, error: `日付は YYYY-MM-DD 形式で入力してください: ${t}（例: since:2026-01-05）` };
    }
    text.push(t);
  }
  if (since && until && since > until) {
    return { text: null, from: null, since: null, until: null, error: "since: が until: より後の日付になっています" };
  }
  return { text: text.join(" ") || null, from, since, until, has };
}

// 2026-11-27 1341 #10 (Team A): メッセージ GET と同じく、ブロックした相手の
// リアクションを検索結果からも除外する (src/app/api/groups/[id]/messages/route.ts
// の reactionsInclude と同じ形)。
function reactionsInclude(blockedIds: string[]) {
  return {
    reactions: {
      ...(blockedIds.length > 0 ? { where: { userId: { notIn: blockedIds } } } : {}),
      select: { userId: true, emoji: true },
    },
  };
}

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  const { searchParams } = new URL(req.url);
  // 2026-12-08 連続スイープ 0741 #7: 投稿検索と同じく 200 字で切り詰める
  // （巨大な LIKE パターンを DB に投げない）。
  const q = (searchParams.get("q") || "").trim().slice(0, 200);
  if (!q) return NextResponse.json({ results: [], hasMore: false });
  const { text, from, since, until, has, error } = parseQuery(q);
  if (error) return NextResponse.json({ error }, { status: 400 });
  if (!text && !from && !since && !until && !has) return NextResponse.json({ results: [], hasMore: false });

  // チャンネル検索と同じく重い検索 (500 件取得＋復号＋JS フィルタ) に 30回/分。
  if (isRateLimited(`group-msg-search:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "検索回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const member = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId: me } },
    select: { userId: true },
  });
  if (!member) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });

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

  const blocks = await prisma.block.findMany({ where: { blockerId: me }, select: { blockedId: true } });
  const blockedIds = new Set(blocks.map((b) => b.blockedId));

  // 2026-12-08 連続スイープ 0741 #11: from: の送信者がグループ内に
  // いないときは 400 で知らせる。従来は無言で空結果になり、タイプミスが
  // 「該当メッセージゼロ」に見えた（サーバー検索と同じ方針）。
  if (from) {
    const memberIds = (
      await prisma.groupMember.findMany({ where: { conversationId: params.id }, select: { userId: true } })
    ).map((m) => m.userId);
    const fromExists =
      memberIds.length > 0
        ? await prisma.user.findFirst({
            where: {
              id: { in: memberIds },
              OR: [
                { username: { contains: from, mode: "insensitive" } },
                { displayName: { contains: from, mode: "insensitive" } },
              ],
            },
            select: { id: true },
          })
        : null;
    if (!fromExists) return NextResponse.json({ error: `from: に指定したユーザーが見つかりません: ${from}` }, { status: 400 });
  }

  const window_ = await prisma.groupMessage.findMany({
    where: {
      conversationId: params.id,
      ...(beforeDate
        ? beforeIdParam
          ? { OR: [{ createdAt: { lt: beforeDate } }, { createdAt: beforeDate, id: { lt: beforeIdParam } }] }
          : { createdAt: { lt: beforeDate } }
        : {}),
      AND: [notExpiredWhere(), ...(since || until ? [{ createdAt: { ...(since ? { gte: since } : {}), ...(until ? { lte: until } : {}) } }] : [])],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: SEARCH_WINDOW,
    include: {
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      ...reactionsInclude([...blockedIds]),
    },
  });

  const needle = text ? text.toLowerCase() : null;
  const fromNeedle = from ? from.toLowerCase() : null;
  const filtered = decryptMessages(window_).filter((m: any) => {
    if (blockedIds.has(m.senderId)) return false;
    if (fromNeedle) {
      const name = `${m.sender?.username || ""} ${m.sender?.displayName || ""}`.toLowerCase();
      if (!name.includes(fromNeedle)) return false;
    }
    if (needle && !(m.content || "").toLowerCase().includes(needle)) return false;
    // 2026-12-07 連続スイープ 2141 #5: has: は添付の拡張子・リンクで判定
    // (チャンネル検索と同じ getAttachmentKind 判定)。
    if (has) {
      const urls = [...(m.images || []), ...(m.imageUrl ? [m.imageUrl] : [])];
      if (has === "image" && !urls.some((u) => getAttachmentKind(u) === "image")) return false;
      if (has === "video" && !urls.some((u) => getAttachmentKind(u) === "video")) return false;
      if (has === "file" && !urls.some((u) => getAttachmentKind(u) === "file")) return false;
      if (has === "link" && !URL_RE.test(m.content || "")) return false;
    }
    return true;
  });
  const results = filtered.slice(0, limit);
  return NextResponse.json({
    results,
    // 2026-12-07 連続スイープ 2341 #27: 窓いっぱいの 500件の中にちょうど
    // limit 件の一致があると、窓より古い一致がまだある可能性があるのに
    // hasMore が false になった。窓が満杯かつ一致が limit 件以上なら
    // 続きがあるとみなす。
    hasMore: filtered.length > limit || (window_.length >= SEARCH_WINDOW && filtered.length >= limit),
    // 検索窓が 500 件で切れた場合は、それより古いメッセージは対象外。
    windowLimited: window_.length >= SEARCH_WINDOW,
    searched: window_.length,
  });
}
