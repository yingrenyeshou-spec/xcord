import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { forbiddenControlChars, safeText } from "@/lib/validation";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isAllowedAiSessionImageUrl } from "@/lib/imagekitUrl";

export const runtime = "nodejs";

const MAX_SESSIONS = 30;
const MAX_MESSAGES = 120;
// 1メッセージあたりの本文は 8000 文字まで、ペイロード全体は 200KB まで。
const MAX_MESSAGE_CONTENT = 8000;
const MAX_PAYLOAD_BYTES = 200_000;

function normalizeIso(input: unknown, fallback: string): string {
  if (typeof input !== "string") return fallback;
  const d = new Date(input);
  return Number.isNaN(+d) ? fallback : d.toISOString();
}

// 2026-12-08 連続スイープ 0141 #1: 任意の深さの値を深さ 6・配列 50件・
// 文字列 8000字で切り詰めて複製する。深くネストした junk をそのまま
// 通すと JSON.stringify / Prisma の Json 直列化で RangeError になる。
function cloneJsonSafe(value: any, depth = 0): any {
  if (depth > 6) return undefined;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => cloneJsonSafe(v, depth + 1)).filter((v) => v !== undefined);
  }
  if (value && typeof value === "object") {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value).slice(0, 50)) {
      const cleaned = cloneJsonSafe(v, depth + 1);
      if (cleaned !== undefined) out[String(k).slice(0, 100)] = cleaned;
    }
    return out;
  }
  if (typeof value === "string") return value.slice(0, MAX_MESSAGE_CONTENT);
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "boolean" || value === null) return value;
  return undefined;
}

// メッセージは StudioMessage (src/lib/aiStudioSessions.ts) の既知フィールド
// だけに再構築する。{...m} の素通しだと余分なキーに仕込んだ深いネストが
// そのまま DB の Json 列へ届き、直列化で RangeError になっていた。
function sanitizeMessage(m: any) {
  if (!m || typeof m !== "object" || Array.isArray(m)) return null;
  const msg: Record<string, any> = {};
  if (typeof m.id === "string" && m.id) msg.id = m.id.slice(0, 100);
  msg.role = m.role === "user" || m.role === "assistant" ? m.role : "user";
  msg.kind = m.kind === "image" ? "image" : "text";
  // 2026-12-17 連続スイープ 1741 #10: kind:"image" の content は画像URL
  // として描画されるため、任意ホストを保存させない (許可ホストか
  // data:image/ のみ。不許可は空にして描画側でも出さない)。
  msg.content =
    typeof m.content !== "string"
      ? ""
      : msg.kind === "image"
        ? // 上限超えの data URL は切り詰めると壊れるため保存しない。
          m.content.length <= MAX_MESSAGE_CONTENT && isAllowedAiSessionImageUrl(m.content)
          ? m.content
          : ""
        : m.content.slice(0, MAX_MESSAGE_CONTENT);
  if (typeof m.prompt === "string" && m.prompt) msg.prompt = m.prompt.slice(0, MAX_MESSAGE_CONTENT);
  if (typeof m.error === "boolean") msg.error = m.error;
  if (typeof m.answered === "boolean") msg.answered = m.answered;
  if (typeof m.answerToken === "string" && m.answerToken) msg.answerToken = m.answerToken.slice(0, 200);
  if (typeof m.displayText === "string" && m.displayText) msg.displayText = m.displayText.slice(0, MAX_MESSAGE_CONTENT);
  if (Array.isArray(m.steps)) msg.steps = cloneJsonSafe(m.steps.slice(0, 50), 1);
  if (Array.isArray(m.tasks)) msg.tasks = cloneJsonSafe(m.tasks.slice(0, 50), 1);
  if (Array.isArray(m.questions)) msg.questions = cloneJsonSafe(m.questions.slice(0, 20), 1);
  if (Array.isArray(m.attachments)) {
    // #10: 添付は StudioAttachmentMeta の既知フィールドだけに再構築し、
    // thumbnail は許可画像URL (通常は data:image/jpeg) のみ残す。
    // 従来の cloneJsonSafe は文字列を8000字で切り、thumbnail の
    // data URL が途中で切れて壊れることもあったため上限を分ける
    // (全体は MAX_PAYLOAD_BYTES で別途弾く)。
    msg.attachments = m.attachments
      .slice(0, 20)
      .filter((a: any) => a && typeof a === "object" && !Array.isArray(a))
      .map((a: any) => {
        const att: Record<string, any> = {
          name: typeof a.name === "string" ? a.name.slice(0, 200) : "",
          kind: a.kind === "image" ? "image" : "text",
        };
        if (
          att.kind === "image" &&
          typeof a.thumbnail === "string" &&
          a.thumbnail.length <= 60_000 &&
          isAllowedAiSessionImageUrl(a.thumbnail)
        ) {
          att.thumbnail = a.thumbnail;
        }
        return att;
      });
  }
  return msg;
}

// 2026-12-08 連続スイープ 0141 #1 の編集中に欠落した関数ヘッダを復旧
// （本体は残存、POST から sanitizeSession(body?.session) で呼ばれる）。
function sanitizeSession(raw: any) {
  const now = new Date().toISOString();
  const id = typeof raw?.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 100) : null;
  if (!id) return null;
  // 2026-11-27 連続スイープ #32: title に safeText(120) を適用する (既存の長さ上限 120 に合わせる)。
  const rawTitle = typeof raw?.title === "string" ? raw.title.trim().slice(0, 120) : "";
  if (rawTitle && !safeText(120).safeParse(rawTitle).success) return null;
  const title = rawTitle || "新しい会話";
  const model = typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim().slice(0, 40) : "auto";
  const rawMessages = Array.isArray(raw?.messages) ? raw.messages.slice(0, MAX_MESSAGES) : [];
  // 2026-11-27 連続スイープ #32: メッセージ本文 (文字列 content) に制御文字チェックを付ける。
  for (const m of rawMessages) {
    if (m && typeof m === "object" && typeof m.content === "string" && !forbiddenControlChars.test(m.content)) return null;
  }
  // 2026-12-08 連続スイープ 0141 #1: 既知フィールドだけに再構築する
  // (素通しだと深いネストの junk が Prisma の Json 直列化で RangeError)。
  const messages = rawMessages.map((m: any) => sanitizeMessage(m)).filter((m): m is Record<string, any> => !!m);
  return {
    id,
    title,
    titleGenerated: !!raw?.titleGenerated,
    model,
    messages,
    createdAt: normalizeIso(raw?.createdAt, now),
    updatedAt: normalizeIso(raw?.updatedAt, now),
  };
}

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-16 連続スイープ 0941 #10: GET は最大約 6MB 応答のため
  // POST/DELETE と同じく RL を付ける (30回/分)。
  if (isRateLimited(`ai-sessions:get:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const sessions = await prisma.aiStudioSession.findMany({
    where: { userId: session.user.id },
    orderBy: { updatedAt: "desc" },
    take: MAX_SESSIONS,
  });

  return NextResponse.json(
    sessions.map((s) => ({
      id: s.id,
      title: s.title,
      titleGenerated: s.titleGenerated,
      model: s.model,
      messages: Array.isArray(s.messages) ? s.messages : [],
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    }))
  );
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // セッション保存の連打で DB の JSON カラムを肥大化させないため、1分に30回まで。
  if (isRateLimited(`ai-sessions:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "保存回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-12-11 連続スイープ 1741 #1: 生 req.json() ではボディ上限がなく、
  // /api/ai/ はミドルウェアの 2MB 上限からも除外されているため、巨大 JSON
  // 1発で OOM する。parseJsonBody (1MB 上限) に寄せる (ペイロード自体は
  // 下でさらに 200KB で弾く)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) {
      return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    }
    body = {};
  }
  const payload = sanitizeSession(body?.session);
  if (!payload) return NextResponse.json({ error: "不正な会話データです" }, { status: 400 });
  // 2026-12-08 連続スイープ 0141 #1: 深いネストで JSON.stringify が
  // RangeError を投げても 500 にせず 400 にする (accountSyncServer の
  // jsonByteSize と同じ扱い)。
  let payloadSize: number;
  try {
    payloadSize = JSON.stringify(payload).length;
  } catch {
    return NextResponse.json({ error: "会話データが大きすぎます" }, { status: 400 });
  }
  if (payloadSize > MAX_PAYLOAD_BYTES) {
    return NextResponse.json({ error: "会話データが大きすぎます" }, { status: 400 });
  }

  const existing = await prisma.aiStudioSession.findUnique({ where: { id: payload.id }, select: { userId: true } });
  if (existing && existing.userId !== session.user.id) {
    return NextResponse.json({ error: "この会話は保存できません" }, { status: 403 });
  }

  await prisma.aiStudioSession.upsert({
    where: { id: payload.id },
    create: {
      id: payload.id,
      userId: session.user.id,
      title: payload.title,
      titleGenerated: payload.titleGenerated,
      model: payload.model,
      messages: payload.messages,
      createdAt: new Date(payload.createdAt),
      updatedAt: new Date(payload.updatedAt),
    },
    update: {
      title: payload.title,
      titleGenerated: payload.titleGenerated,
      model: payload.model,
      messages: payload.messages,
      updatedAt: new Date(payload.updatedAt),
    },
  });

  const overflow = await prisma.aiStudioSession.findMany({
    where: { userId: session.user.id },
    orderBy: { updatedAt: "desc" },
    skip: MAX_SESSIONS,
    select: { id: true },
  });
  if (overflow.length) {
    await prisma.aiStudioSession.deleteMany({ where: { id: { in: overflow.map((s) => s.id) }, userId: session.user.id } });
  }

  return NextResponse.json({ ok: true });
}
