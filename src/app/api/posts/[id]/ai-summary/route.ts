import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { callGemini } from "@/lib/ai";
import { AiCapExceededError } from "@/lib/aiProviderRouter";
import { isRateLimited } from "@/lib/rateLimit";
import { canInteractWithPost } from "@/lib/postAccess";
import { getClientIp } from "@/lib/clientIp";
import { reserveAiAnonUsage, AI_ANON_DAILY_LIMIT, AI_ANON_MONTHLY_LIMIT } from "@/lib/aiAnonCap";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { postSummarySourceHash } from "@/lib/postContentHash";

// ツイート詳細の「AI要約」ボタン。本文・返信数・添付有無をまとめてGeminiに投げて要約する。
// 同じ投稿への2回目以降のリクエストはDBキャッシュ(PostAiSummary)を返すだけにして、
// 無駄にGemini APIを呼ばないようにする。force=true で再生成できる。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  // 2026-12-13 連続スイープ: レート制限は DB 照会より前に消費する。
  // 従来はキャッシュヒットで素通りし、制限が実質効いていなかった。
  if (isRateLimited(`ai-summary:${meId || `ip:${getClientIp(req.headers)}`}`, 10, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  // 2026-12-12 連続スイープ 1941 #4: JWT の isAdmin クレームは降格後も
  // 最大 30 日残るため、true のときだけ DB で再確認する (他ルートと同じ定型)。
  const isAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;

  const post = await prisma.post.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      content: true,
      images: true,
      imageUrl: true,
      visibility: true,
      authorId: true,
      createdAt: true,
      author: { select: { displayName: true, isPrivate: true } },
      _count: { select: { replies: true, reposts: true } },
    },
  });
  if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });

  // V-H5: canViewPost だけでは鍵アカウントの public 投稿が通るため、
  // preview / engagements と同じ canInteractWithPost でゲートする。
  const allowed = await canInteractWithPost({
    meId,
    isAdmin,
    authorId: post.authorId,
    visibility: post.visibility,
    authorPrivate: post.author?.isPrivate,
  });
  if (!allowed) return NextResponse.json({ error: "この投稿は閲覧できません" }, { status: 403 });

  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  // force 再生成は共有キャッシュの上書きになるため投稿者本人・管理者
  // のみ。それ以外は通常のキャッシュ取得として扱う (閲覧者全員が
  // 連打で Gemini を呼び直しキャッシュを差し替えられる状態を防ぐ)。
  const force = !!body?.force && (meId === post.authorId || isAdmin);

  if (!force) {
    const cached = await prisma.postAiSummary.findUnique({ where: { postId: post.id } });
    // 2026-12-15 連続スイープ 0341 #6: sourceHash 付きキャッシュは現在の
    // 本文・画像と照合し、食い違えば再生成する (旧本文の要約を返さない)。
    if (cached && (!cached.sourceHash || cached.sourceHash === postSummarySourceHash(post))) {
      return NextResponse.json({ summary: cached.summary, cached: true });
    }
  }

  const hasImages = post.images.length > 0 || !!post.imageUrl;
  const prompt = `以下はSNS「Xcord」の投稿です。内容を2〜3文の日本語で簡潔に要約してください。
要約だけを出力し、前置きや「要約:」のようなラベルは付けないでください。

投稿者: ${post.author.displayName}
本文: ${post.content || "(本文なし)"}
添付画像: ${hasImages ? "あり" : "なし"}
返信数: ${post._count.replies}
リポスト数: ${post._count.reposts}`;

  // 2026-12-14 連続スイープ 0941 #5: 未認証分は IP 単位の日次・月次
  // 上限 (aiAnonCap) を通す。従来は callGemini の userId チェック対象外で
  // force 連打により全体で約 14,400 回/日まで呼べた。キャッシュヒット
  // では数えず、実際に Gemini を呼ぶ直前に予約し失敗時は戻す。
  let releaseAnonReservation: (() => void) | undefined;
  if (!meId) {
    const reservation = reserveAiAnonUsage(getClientIp(req.headers));
    if (!reservation.allowed) {
      return NextResponse.json(
        {
          error:
            reservation.reason === "monthly"
              ? `未ログインの AI 要約は 1 か月 ${AI_ANON_MONTHLY_LIMIT} 回までです。ログインすると上限が上がります`
              : `未ログインの AI 要約は 1 日 ${AI_ANON_DAILY_LIMIT} 回までです。ログインすると上限が上がります`,
        },
        { status: 429 }
      );
    }
    releaseAnonReservation = reservation.release;
  }
  try {
    const summary = await callGemini(prompt, 300, "ai-summary", meId ?? null).catch((err) => {
      releaseAnonReservation?.();
      throw err;
    });
    // 2026-12-15 連続スイープ 0341 #6: 生成中に編集されていたら旧本文の
    // 要約をキャッシュしない (translate と同じ FOR UPDATE＋ハッシュ照合)。
    // 要約自体は生成時点のものとして応答には返す。
    const sourceHash = postSummarySourceHash(post);
    await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ content: string; images: string[]; imageUrl: string | null; deletedAt: Date | null }[]>`
        SELECT content, images, "imageUrl", "deletedAt" FROM "Post" WHERE id = ${post.id} FOR UPDATE
      `;
      if (locked.length === 0 || locked[0].deletedAt || postSummarySourceHash(locked[0]) !== sourceHash) return;
      await tx.postAiSummary.upsert({
        where: { postId: post.id },
        create: { postId: post.id, summary, sourceHash },
        update: { summary, sourceHash },
      });
    });
    return NextResponse.json({ summary, cached: false });
  } catch (err) {
    // 日次上限 (callGemini の userId チェック) は 429 で返す (ai/chat と同じ)。
    if (err instanceof AiCapExceededError) {
      return NextResponse.json({ error: err.message }, { status: 429 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "AI要約の生成に失敗しました" },
      { status: 502 }
    );
  }
}
