import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decryptMessages, notExpiredWhere } from "@/lib/dmPrivacy";
import { getAttachmentKind } from "@/lib/attachments";
import { isRateLimited } from "@/lib/rateLimit";
import { parseQuery } from "@/lib/messageSearchQuery";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { escapeLikePattern } from "@/lib/likeEscape";
import { attachAggregatedGroupReactions } from "@/lib/groupReactionAggregate";

const URL_RE = /https?:\/\/\S+/;

// GET /api/groups/[id]/messages/search?q=<検索語>&before=<ISO>&beforeId=<id>
// グループ内のメッセージを検索する（チャンネルの /api/servers/[id]/messages/search 相当）。
// 演算子: from:ユーザー名（送信者で絞る）/ has:image|video|file|link|voice /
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

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  const { searchParams } = new URL(req.url);
  // 2026-12-13 連続スイープ 2341 #53: 200字超過は無言で切り捨てず 400。
  const q = (searchParams.get("q") || "").trim();
  if (q.length > 200) return NextResponse.json({ error: "検索クエリは200字までです" }, { status: 400 });
  if (!q) return NextResponse.json({ results: [], hasMore: false, nextCursorCreatedAt: null, nextCursorId: null });
  const { text, quotedText, from, since, until, has, error } = parseQuery(q);
  if (error) return NextResponse.json({ error }, { status: 400 });
  if (text.length === 0 && !from && !since && !until && !has) return NextResponse.json({ results: [], hasMore: false, nextCursorCreatedAt: null, nextCursorId: null });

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

  // 2026-12-13 連続スイープ 1541 #62: 除外は自分がブロックした相手だけで
  // なく双方向ブロック＋ミュート (チャンネル検索・投稿検索と同じ)。
  // 従来はミュート／被ブロック相手のメッセージが検索結果に残っていた。
  const blockedIds = await getExcludedAuthorIds(me);

  // 2026-12-08 連続スイープ 0741 #11: from: のユーザーが存在しない
  // ときは 400 で知らせる。従来は無言で空結果になり、タイプミスが
  // 「該当メッセージゼロ」に見えた（サーバー検索と同じ方針）。
  // 2026-12-11 連続スイープ 0541 グループ #7: 存在確認は全ユーザー対象
  // にする（チャンネル検索と同型）。従来は現メンバーのみに限定していた
  // ため、キック／退出した元メンバーの from: が 400 になっていた。
  // 本人のメッセージは履歴に残るため、検索対象として残す。
  if (from) {
    const fromExists = await prisma.user.findFirst({
      where: {
        // 2026-12-13 連続スイープ 1541 #62: 存在確認にも除外集合を当てる
        // (除外相手だけに当たる場合は不存在と同じ 400。存在オラクル防止)。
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
    },
  });

  const needles = text.map((t) => t.toLowerCase());
  const fromNeedle = from ? from.toLowerCase() : null;
  const filtered = decryptMessages(window_).filter((m: any) => {
    if (blockedIds.has(m.senderId)) return false;
    if (fromNeedle) {
      const name = `${m.sender?.username || ""} ${m.sender?.displayName || ""}`.toLowerCase();
      if (!name.includes(fromNeedle)) return false;
    }
    // 2026-12-10 連続スイープ 1341 #7 [Low]: 「ボイス」「音声」等の検索語は
    // ボイスメッセージにもヒットさせる。ボイスは本文空＋#voice 付き URL で
    // 保存されるため本文検索では一致し得ない (DM版 0541 #9 と同じ。
    // 添付全般ではなく #voice 付きのものだけを対象にする) 。
    const isVoiceUrl = (u: any) => typeof u === "string" && u.includes("#voice");
    // 2026-12-13 連続スイープ 1541 #66: 各キーワードを AND で判定する
    // (ボイス語の特別扱いは単独指定のときだけ)。
    // 2026-12-14 連続スイープ 2341 #24: 引用符で囲んだ "ボイス" 等は
    // リテラル検索の意図なのでボイス検索への変換対象から外す
    // (DM検索・チャンネル検索 2341 #50 と同型)。
    const singleQuoted =
      needles.length === 1 && (quotedText ?? []).some((qt) => qt.toLowerCase() === needles[0]);
    const wantsVoice = !singleQuoted && needles.length === 1 && /^(ボイス|音声|voice|audio)$/i.test(needles[0]);
    if (needles.length > 0 && !needles.every((n) => (m.content || "").toLowerCase().includes(n))) {
      const urls = [...(m.images || []), ...(m.imageUrl ? [m.imageUrl] : [])];
      if (!wantsVoice || !urls.some(isVoiceUrl)) return false;
    }
    // 2026-12-07 連続スイープ 2141 #5: has: は添付の拡張子・リンクで判定
    // (チャンネル検索と同じ getAttachmentKind 判定)。
    if (has) {
      const urls = [...(m.images || []), ...(m.imageUrl ? [m.imageUrl] : [])];
      if (has === "image" && !urls.some((u) => getAttachmentKind(u) === "image")) return false;
      if (has === "video" && !urls.some((u) => getAttachmentKind(u) === "video")) return false;
      if (has === "file" && !urls.some((u) => getAttachmentKind(u) === "file")) return false;
      if (has === "link" && !URL_RE.test(m.content || "")) return false;
      if (has === "voice" && !urls.some(isVoiceUrl)) return false;
    }
    return true;
  });
  // 2026-12-14 連続スイープ 2141 #5: スクショ防止ON (誰か1人でも) の
  // グループは検索結果プレビューに本文・添付を出さない (一覧
  // プレビューと同じ定型文。該当メッセージ自体は履歴画面で
  // 保護モードのまま開ける)。一致判定自体は従来通り行う。
  // 2026-12-14 連続スイープ 2341 #18: 消えるメッセージ (expiresAt
  // 付き) も一覧プレビューと同じくマスクする (従来は期限付きだけ
  // 素通りで本文・添付が出ていた)。
  const anyScreenshot = await prisma.groupMember.findFirst({
    where: { conversationId: params.id, screenshotProtection: true },
    select: { userId: true },
  });
  const screenshotProtection = !!anyScreenshot;
  const sliced = await attachAggregatedGroupReactions(filtered.slice(0, limit), me, [...blockedIds]);
  const results = sliced.map((m: any) =>
    screenshotProtection || m.expiresAt
      ? { ...m, content: "メッセージ", images: [], imageUrl: null, replyTo: null, hidePreview: true }
      : m
  );
  // 2026-12-12 連続スイープ 0541 グループ #2: 次窓のカーソルをサーバーが
  // 返す (DM検索 0541 #2 と同型・同フィールド名)。従来はクライアントが
  // 表示済み最古一致 (0件時は読み込み済み履歴の最古) をカーソルにしていた
  // ため、新規一致0件の窓ではカーソルが進まず同じ窓を繰り返し要求した。
  // 一致が limit を超える場合は取りこぼしを防ぐため最後に返した一致を、
  // それ以下 (窓内の一致を全て返した場合) は窓末尾 (最古の行) を次カーソル
  // にする。窓が空なら null。
  const nextCursorRow = filtered.length > limit ? results[results.length - 1] : window_[window_.length - 1];
  return NextResponse.json({
    results,
    screenshotProtection,
    // 2026-12-12 連続スイープ 0541 グループ #2: 窓が満杯なら一致 0 件
    // でも hasMore: true にする (DM検索 2141 #2・チャンネル検索と同型。
    // 旧条件は窓満杯かつ一致 limit 件以上で、0 件の窓で行き止まりになり
    // 500 件より古い一致に辿り着けなかった)。
    hasMore: filtered.length > limit || window_.length >= SEARCH_WINDOW,
    // 検索窓が 500 件で切れた場合は、それより古いメッセージは対象外。
    windowLimited: window_.length >= SEARCH_WINDOW,
    searched: window_.length,
    nextCursorCreatedAt: nextCursorRow ? new Date(nextCursorRow.createdAt).toISOString() : null,
    nextCursorId: nextCursorRow ? nextCursorRow.id : null,
  });
}
