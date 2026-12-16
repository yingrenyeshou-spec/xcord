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
import { postTextHash } from "@/lib/postContentHash";

// 翻訳先言語の許可リスト (2026-12-13 連続スイープ)。
// 従来は lang をそのままプロンプトへ埋め込み、キャッシュキーにも使って
// いたため、任意文字列でプロンプト注入とキャッシュ汚染 (言語ごとに
// Gemini 呼び出し + 行追加) ができた。既存 UI (PostAiTools) が送るのは
// ja のみだが、主要言語は将来の UI 拡張に備えて列挙しておく。
const ALLOWED_TARGET_LANGS = new Set([
  "ja", "en", "ko", "zh", "zh-CN", "zh-TW", "es", "fr", "de", "pt",
  "ru", "ar", "hi", "th", "vi", "id", "tl", "it", "nl", "tr", "uk",
]);
function parseTargetLang(req: Request): string | null {
  const { searchParams } = new URL(req.url);
  const lang = searchParams.get("lang") || "ja";
  return ALLOWED_TARGET_LANGS.has(lang) ? lang : null;
}

// 外国語投稿の自動翻訳。
// GET /api/posts/[id]/translate?lang=ja — キャッシュ済みの翻訳だけ返す。
// POST /api/posts/[id]/translate?lang=ja — 未キャッシュの翻訳を実行して
// キャッシュする (GET での Gemini 呼び出し＋書き込みは、他サイトからの
// トップレベル遷移で翻訳枠・Gemini 利用量を消費されるため POST へ移した)。
// 「翻訳表示 / 原文表示」切替のため、原文は常にクライアント側(post.content)を使い、
// ここでは訳文とオリジナルの言語判定結果だけを返す。同じ(投稿,言語)への再翻訳は
// PostTranslation テーブルにキャッシュして節約する。
export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  // 2026-12-16 連続スイープ 0341 #4: GET にもレート制限 (30回/分)。
  // 従来は無制限で、未ログインでも投稿取得＋可視判定＋キャッシュ照会を
  // 連打できた (POST は 20回/分)。
  if (isRateLimited(`ai-translate-get:${meId || `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  // 2026-12-12 連続スイープ 1941 #4: JWT の isAdmin クレームは降格後も
  // 最大 30 日残るため、true のときだけ DB で再確認する (他ルートと同じ定型)。
  const isAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;

  const targetLang = parseTargetLang(req);
  if (!targetLang) return NextResponse.json({ error: "対応していない言語です" }, { status: 400 });

  const post = await prisma.post.findUnique({
    where: { id: params.id },
    select: { id: true, content: true, visibility: true, authorId: true, detectedLang: true, author: { select: { isPrivate: true } } },
  });
  if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });
  if (!post.content?.trim()) return NextResponse.json({ error: "翻訳できるテキストがありません" }, { status: 400 });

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

  const cached = await prisma.postTranslation.findUnique({
    where: { postId_lang: { postId: post.id, lang: targetLang } },
  });
  // 2026-12-15 連続スイープ 0341 #6: sourceHash 付きキャッシュは現在の
  // 本文と照合し、食い違えばミスとして扱う (旧本文の訳を返さない)。
  if (cached && (!cached.sourceHash || cached.sourceHash === postTextHash(post.content))) {
    return NextResponse.json({ translation: cached.content, detectedLang: post.detectedLang, cached: true });
  }

  // 2026-12-08 連続スイープ 0141 #3: GET はキャッシュ済みの翻訳だけ返す。
  // 未キャッシュの場合は 202 を返し、Gemini 呼び出し＋書き込みはしない。
  // (GET はミドルウェアの Origin チェック対象外のため、他サイトからの
  // トップレベル遷移で翻訳枠・Gemini 利用量を消費される穴があった。
  // 実行は下の POST を使うこと。)
  return NextResponse.json(
    { translation: null, detectedLang: post.detectedLang, cached: false },
    { status: 202 }
  );
}

// POST: 翻訳を実行してキャッシュする。GET と同じ認証・可視性ゲート＋
// 20回/分の制限を通す。キャッシュ済みなら Gemini を呼ばずに返す。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  // 2026-12-13 連続スイープ: レート制限は DB 照会より前に消費する
  // (キャッシュヒットでも消費させる。従来はキャッシュで素通りしていた)。
  if (isRateLimited(`ai-translate:${meId || `ip:${getClientIp(req.headers)}`}`, 20, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  // 2026-12-12 連続スイープ 1941 #4: JWT の isAdmin クレームは降格後も
  // 最大 30 日残るため、true のときだけ DB で再確認する (他ルートと同じ定型)。
  const isAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;

  const targetLang = parseTargetLang(req);
  if (!targetLang) return NextResponse.json({ error: "対応していない言語です" }, { status: 400 });

  const post = await prisma.post.findUnique({
    where: { id: params.id },
    select: { id: true, content: true, visibility: true, authorId: true, detectedLang: true, author: { select: { isPrivate: true } } },
  });
  if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });
  if (!post.content?.trim()) return NextResponse.json({ error: "翻訳できるテキストがありません" }, { status: 400 });

  const allowed = await canInteractWithPost({
    meId,
    isAdmin,
    authorId: post.authorId,
    visibility: post.visibility,
    authorPrivate: post.author?.isPrivate,
  });
  if (!allowed) return NextResponse.json({ error: "この投稿は閲覧できません" }, { status: 403 });

  const cached = await prisma.postTranslation.findUnique({
    where: { postId_lang: { postId: post.id, lang: targetLang } },
  });
  // 2026-12-15 連続スイープ 0341 #6: sourceHash 付きキャッシュは現在の
  // 本文と照合し、食い違えばミスとして扱う (旧本文の訳を返さない)。
  if (cached && (!cached.sourceHash || cached.sourceHash === postTextHash(post.content))) {
    return NextResponse.json({ translation: cached.content, detectedLang: post.detectedLang, cached: true });
  }

  const prompt = `次のSNS投稿の原文の言語を判定し、${targetLang} に翻訳してください。
出力は次のJSON形式のみで、他の文章やコードブロック記号は一切付けないでください。
{"lang":"原文の言語のISO639-1コード(例: en, ko, zh, ja)","translation":"翻訳後の本文"}

原文:
${post.content}`;

  // 2026-12-14 連続スイープ 0941 #5: 未認証分は IP 単位の日次・月次
  // 上限 (aiAnonCap) を通す (ai-summary と同じ)。キャッシュヒットでは
  // 数えず、Gemini 呼び出し直前に予約し、呼び出し失敗時のみ戻す
  // (結果の形式不正は Gemini を消費済みのため戻さない)。
  let releaseAnonReservation: (() => void) | undefined;
  if (!meId) {
    const reservation = reserveAiAnonUsage(getClientIp(req.headers));
    if (!reservation.allowed) {
      return NextResponse.json(
        {
          error:
            reservation.reason === "monthly"
              ? `未ログインの AI 翻訳は 1 か月 ${AI_ANON_MONTHLY_LIMIT} 回までです。ログインすると上限が上がります`
              : `未ログインの AI 翻訳は 1 日 ${AI_ANON_DAILY_LIMIT} 回までです。ログインすると上限が上がります`,
        },
        { status: 429 }
      );
    }
    releaseAnonReservation = reservation.release;
  }
  try {
    const raw = await callGemini(prompt, 500, "translate", meId ?? null).catch((err) => {
      releaseAnonReservation?.();
      throw err;
    });
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error("翻訳結果の形式が不正です");
    const parsed = JSON.parse(jsonMatch[0]);
    const translation = String(parsed.translation || "").trim();
    const detectedLang = String(parsed.lang || "").slice(0, 10) || null;
    if (!translation) throw new Error("翻訳結果が空です");

    // 2026-12-15 連続スイープ 0341 #6: 生成中に編集されていたら旧本文の
    // 訳をキャッシュしない。投稿行を FOR UPDATE して現在の本文ハッシュと
    // 照合してから upsert する (PATCH のキャッシュ削除と競合しても、
    // ロック解放後に PATCH 側が消すか、ここで不一致を検出できる)。
    // detectedLang も本文が同じときだけ書く。訳文自体は生成時点のもの
    // として応答には返す (次回リクエストで新本文が翻訳し直される)。
    const sourceHash = postTextHash(post.content);
    await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ content: string; deletedAt: Date | null }[]>`
        SELECT content, "deletedAt" FROM "Post" WHERE id = ${post.id} FOR UPDATE
      `;
      if (locked.length === 0 || locked[0].deletedAt || postTextHash(locked[0].content) !== sourceHash) return;
      await tx.postTranslation.upsert({
        where: { postId_lang: { postId: post.id, lang: targetLang } },
        create: { postId: post.id, lang: targetLang, content: translation, sourceHash },
        update: { content: translation, sourceHash },
      });
      await tx.post.update({ where: { id: post.id }, data: { detectedLang } });
    });

    return NextResponse.json({ translation, detectedLang, cached: false });
  } catch (err) {
    // 日次上限 (callGemini の userId チェック) は 429 で返す (ai/chat と同じ)。
    if (err instanceof AiCapExceededError) {
      return NextResponse.json({ error: err.message }, { status: 429 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "翻訳に失敗しました" },
      { status: 502 }
    );
  }
}
