import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decryptMessages, notExpiredWhere } from "@/lib/dmPrivacy";
import { isRateLimited } from "@/lib/rateLimit";

// GET /api/groups/[id]/messages/search?q=<検索語>&before=<ISO>&beforeId=<id>
// グループ内のメッセージを検索する（チャンネルの /api/servers/[id]/messages/search 相当）。
// 演算子: from:ユーザー名（送信者で絞る）。それ以外は本文の部分一致（大文字小文字を区別しない）。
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
function parseQuery(q: string) {
  const rawTokens = q.match(/from:"[^"]*"|"[^"]*"|\S+/g) ?? [];
  const text: string[] = [];
  let from: string | null = null;
  for (let i = 0; i < rawTokens.length; i++) {
    const raw = rawTokens[i];
    const quoted = raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2;
    const t = quoted ? raw.slice(1, -1) : raw;
    const m = t.match(/^from:(.+)$/i);
    if (m) {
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
    text.push(t);
  }
  return { text: text.join(" ") || null, from };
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
  const q = (searchParams.get("q") || "").trim();
  if (!q) return NextResponse.json({ results: [], hasMore: false });
  const { text, from } = parseQuery(q);
  if (!text && !from) return NextResponse.json({ results: [], hasMore: false });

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
  const limit = Math.min(50, Math.max(1, Number(searchParams.get("limit")) || 25));

  const blocks = await prisma.block.findMany({ where: { blockerId: me }, select: { blockedId: true } });
  const blockedIds = new Set(blocks.map((b) => b.blockedId));

  const window_ = await prisma.groupMessage.findMany({
    where: {
      conversationId: params.id,
      ...(beforeDate
        ? beforeIdParam
          ? { OR: [{ createdAt: { lt: beforeDate } }, { createdAt: beforeDate, id: { lt: beforeIdParam } }] }
          : { createdAt: { lt: beforeDate } }
        : {}),
      AND: [notExpiredWhere()],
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
    return true;
  });
  const results = filtered.slice(0, limit);
  return NextResponse.json({
    results,
    hasMore: filtered.length > limit,
    // 検索窓が 500 件で切れた場合は、それより古いメッセージは対象外。
    windowLimited: window_.length >= SEARCH_WINDOW,
    searched: window_.length,
  });
}
