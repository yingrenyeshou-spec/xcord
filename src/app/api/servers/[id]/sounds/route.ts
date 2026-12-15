import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission } from "@/lib/permissions";
import { safeHref } from "@/lib/safeHref";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { safeText } from "@/lib/validation";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// サウンドボード: 1サーバー最大8個の短い効果音 (Discord のサウンドボード相当)。
// 音声ファイルは既存の /api/upload へ送る (audio/* は許可済み)。
const MAX_SOUNDS_PER_SERVER = 8;
const MAX_NAME_LENGTH = 32;
// 2026-12-13 1341 #16: 効果音の長さ上限 (Discord のサウンドボードと同じ5秒)。
const MAX_SOUND_SECONDS = 5;

// 2026-12-13 連続スイープ 2141 #32: サウンドの audioUrl は channels/
// フォルダ配下の音声ファイルのみ許可する。従来は自 ImageKit 配下なら
// フォルダ無制限で、他人の DM ボイス (dm/ 配下) や非公開添付の URL を
// 登録すると一覧 GET でサーバー全員に露出し再生でも鳴らせた
// (プロフィール画像側 isValidProfileImageUrl の DM フォルダ除外の双子漏れ)。
// 正規フローは SoundboardPanel が /api/upload へ folder=channels で送るため、
// ファイル直上のフォルダが channels であることと、アップロード検証で
// 許可される音声拡張子 (mp3/m4a/webm/ogg/wav) であることを要求する。
// Giphy は音声の正規経路に無いため許可しない。
function isValidSoundAudioUrl(url: string): boolean {
  // 2026-12-15 連続スイープ 0141 #8: %2f/%5c/%2e 含みパスは拒否
  // (isAllowedPostImageUrl 側でも弾くが、channels/ セグメント判定を
  // 持つここでも明示する。CDN 正規化で dm/ 等へ化けるのを防ぐ)。
  if (/%(?:2f|5c|2e)/i.test(url.split(/[?#]/)[0])) return false;
  if (!isAllowedPostImageUrl(url)) return false;
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (host === "giphy.com" || host.endsWith(".giphy.com")) return false;
    const segments = u.pathname.toLowerCase().split("/").filter(Boolean);
    if (segments.length < 2 || segments[segments.length - 2] !== "channels") return false;
    const last = segments[segments.length - 1] || "";
    return /\.(mp3|m4a|webm|ogg|wav)$/.test(last);
  } catch {
    return false;
  }
}

async function ensureMember(serverId: string, userId: string) {
  const member = await prisma.serverMember.findUnique({ where: { userId_serverId: { userId, serverId } } });
  return !!member;
}

// サウンドを管理できるか (オーナー、または MANAGE_EMOJIS 権限。絵文字管理と同じ権限)。
async function canManageSounds(serverId: string, userId: string): Promise<boolean> {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return false;
  if (server.ownerId === userId) return true;
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  const roles = member?.roles.map((r) => r.role) || [];
  return hasServerPermission("MANAGE_EMOJIS", { isOwner: false, roles });
}

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-13 1341 #29f: 一覧GETにもレート制限を付ける (60回/分。
  // SoundboardPanel の SWR 取得は通常数回/分に収まる)。
  if (isRateLimited(`server-sound-list:${session.user.id}`, 60, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  }
  const sounds = await prisma.serverSound.findMany({ where: { serverId: params.id }, orderBy: { createdAt: "asc" } });
  const canManage = await canManageSounds(params.id, session.user.id);
  return NextResponse.json({ sounds, canManage });
}

// 効果音の追加 (オーナー、または MANAGE_EMOJIS 権限。1サーバー最大8個)
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #3: サウンドの追加は 10回/分まで (作成系の兄弟ルートと同じ)
  if (isRateLimited(`server-sound-create:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (!(await canManageSounds(params.id, session.user.id))) {
    return NextResponse.json({ error: "サウンドを管理する権限がありません" }, { status: 403 });
  }

  // 2026-12-13 連続スイープ 2141 #30: 生 req.json() を parseJsonBody に
  // 寄せる (1MB 上限・413。巨大 JSON の全量バッファ＋パース防止)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const name = String(body.name || "").trim();
  const audioUrl = safeHref(body.audioUrl);
  const emoji = String(body.emoji || "").trim();
  if (!name || name.length > MAX_NAME_LENGTH) {
    return NextResponse.json({ error: `サウンド名は1〜${MAX_NAME_LENGTH}文字にしてください` }, { status: 400 });
  }
  if (!safeText(MAX_NAME_LENGTH).safeParse(name).success) {
    return NextResponse.json({ error: "サウンド名に制御文字は使用できません" }, { status: 400 });
  }
  if (!audioUrl) return NextResponse.json({ error: "音声ファイルが必要です" }, { status: 400 });
  // 1741 #1: 任意ホストの URL を登録できると、再生のたびにボイス参加者全員の
  // ブラウザが攻撃者サーバーへ GET する (IP・UA 漏れ + 任意の音声の自動再生)。
  // 2141 #32: 自 ImageKit でもフォルダ無制限だと DM・非公開添付 URL を
  // 拡散できるため、channels/ フォルダ＋音声拡張子のみに限定する
  // (Giphy 分岐も削除)。正規フローは /api/upload (folder=channels) 経由。
  if (!isValidSoundAudioUrl(audioUrl)) {
    return NextResponse.json({ error: "音声はアップロードしたファイルの URL を指定してください" }, { status: 400 });
  }
  if (emoji.length > 8) {
    return NextResponse.json({ error: "絵文字は1つだけ指定できます" }, { status: 400 });
  }
  if (emoji && !safeText(8).safeParse(emoji).success) {
    return NextResponse.json({ error: "絵文字に制御文字は使用できません" }, { status: 400 });
  }
  // 2026-12-13 1341 #16: 音声長の上限を検証する。アップロード経路
  // (/api/upload) はサーバー側に長さ情報を持たないため、クライアントが
  // loadedmetadata で測った durationSec の申告＋上限検証とする。
  // 申告は改竄可能 (直接APIを叩けば長尺音声も登録できる) 点が限界で、
  // 正規UIからの長尺登録と、うっかり長尺登録はここで止まる。
  const durationSec = body.durationSec;
  if (typeof durationSec !== "number" || !Number.isFinite(durationSec) || durationSec <= 0 || durationSec > MAX_SOUND_SECONDS) {
    return NextResponse.json({ error: `サウンドは${MAX_SOUND_SECONDS}秒以内の音声にしてください` }, { status: 400 });
  }

  // 2026-12-13 連続スイープ 2141 #31: 上限8個・同名禁止が read-then-create
  // で同時 POST により突破できた (7個状態で並行8本→最大15個、同名重複も可)。
  // サーバー単位のアドバイザリロックで直列化し、件数・同名を数え直してから
  // 作る (close-friends の上限チェックと同型)。
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"server-sounds:" + params.id}))`;
    const count = await tx.serverSound.count({ where: { serverId: params.id } });
    if (count >= MAX_SOUNDS_PER_SERVER) return { kind: "full" as const };
    const existing = await tx.serverSound.findFirst({ where: { serverId: params.id, name } });
    if (existing) return { kind: "duplicate" as const };
    const sound = await tx.serverSound.create({
      data: { name, audioUrl, emoji: emoji || null, serverId: params.id, createdById: session.user.id },
    });
    return { kind: "created" as const, sound };
  });
  if (result.kind === "full") {
    return NextResponse.json({ error: `サウンドは1サーバーにつき最大${MAX_SOUNDS_PER_SERVER}個までです` }, { status: 400 });
  }
  if (result.kind === "duplicate") {
    return NextResponse.json({ error: "同名のサウンドが既にあります" }, { status: 400 });
  }
  return NextResponse.json(result.sound);
}
