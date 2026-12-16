import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { checkRateLimited, isRateLimited, recordRateLimitHit } from "@/lib/rateLimit";
import { getStageSpeakers } from "@/lib/stage";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// サウンドボードの再生: サーバー全体で3秒に1回まで (連打スパム防止)。
const PLAY_COOLDOWN_MS = 3000;

// 効果音を鳴らす。呼び出し元がこのサーバーのボイスチャンネルに参加中であること
// を確認してから、そのチャンネルの参加者全員へ soundboard:played を送る。
// 在席情報は server.js のメモリ (voiceRooms) にしかないため、REST からは
// global._io のソケットルーム (voice:<channelId>) を直接見る
// (io.use で socket.data.userId が入っている)。
export async function POST(req: Request, context: { params: Promise<{ id: string; soundId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-12-14 連続スイープ 0941 #13: 試行用 RL を冒頭で消費する。
  // 従来は複数 DB 照会の後の 3 秒クールダウンだけで、失敗試行が枠を
  // 消費せず無制限に照会できた (通常再生はサーバー全体 3 秒に 1 回の
  // ため、30回/分は正規利用を妨げない)。
  if (isRateLimited(`soundboard-attempt:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "少し待ってからもう一度押してください" }, { status: 429 });
  }

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: me, serverId: params.id } },
    select: { id: true, timeoutUntil: true },
  });
  if (!member) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  // 2026-12-16 連続スイープ 2141 通話 #5: タイムアウト中は鳴らせない
  // (発言と同等の音声出力。従来は timeoutUntil を見ていなかった)。
  if (member.timeoutUntil && new Date(member.timeoutUntil) > new Date()) {
    return NextResponse.json({ error: "タイムアウト中はサウンドボードを使えません" }, { status: 403 });
  }

  const sound = await prisma.serverSound.findUnique({ where: { id: params.soundId } });
  if (!sound || sound.serverId !== params.id) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }

  // 2026-12-13 連続スイープ 2141 #30: 生 req.json() を parseJsonBody に
  // 寄せる (1MB 上限・413。一般メンバー可でレート制限は解析後のため)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const hintChannelId = typeof body?.channelId === "string" ? body.channelId : null;

  const io = (global as any)._io;
  if (!io) return NextResponse.json({ error: "ボイスサーバーが利用できません" }, { status: 503 });

  // このサーバーのボイスチャンネル一覧 (hint があればそのチャンネルだけ調べる)。
  // 2026-12-12 連続スイープ 2141 通話 #18: ステージチャンネルも対象にする。
  // 画面は voice/stage 共通パネルでサウンドボードを表示するため、voice 型
  // だけ検索するとステージでは常に 403 になっていた。
  const voiceChannels = await prisma.channel.findMany({
    where: { serverId: params.id, type: { in: ["voice", "stage"] } },
    select: { id: true, type: true },
  });
  const channelsToCheck = hintChannelId
    ? voiceChannels.filter((c) => c.id === hintChannelId)
    : voiceChannels;

  let joinedChannelId: string | null = null;
  let joinedChannelType: string | null = null;
  for (const ch of channelsToCheck) {
    const room: Set<string> | undefined = io.sockets?.adapter?.rooms?.get(`voice:${ch.id}`);
    if (!room) continue;
    for (const socketId of room) {
      const sock = io.sockets?.sockets?.get(socketId);
      if (sock?.data?.userId === me) {
        joinedChannelId = ch.id;
        joinedChannelType = ch.type;
        break;
      }
    }
    if (joinedChannelId) break;
  }
  if (!joinedChannelId) {
    return NextResponse.json({ error: "ボイスチャンネルに参加していません" }, { status: 403 });
  }

  // 2141 通話 #5: サーバーミュート中も鳴らせない (server.js の状態)。
  const isVoiceServerMuted = (global as any)._isVoiceServerMuted as
    | ((channelId: string, userId: string) => boolean)
    | undefined;
  if (typeof isVoiceServerMuted === "function" && isVoiceServerMuted(joinedChannelId, me)) {
    return NextResponse.json({ error: "ミュート中はサウンドボードを使えません" }, { status: 403 });
  }

  // 2026-12-12 連続スイープ 2141 通話 #18: ステージの聴衆は鳴らせない。
  // ステージ仕様は「聴衆は聞くだけ・スピーカーだけが話せる」
  // (StagePanel) で、サウンドボードは全員に聞こえる音声出力のため
  // 発言と同等に扱う。スピーカー判定はオーナー／モデレーター
  // (MANAGE_CHANNELS) の暗黙スピーカー＋昇格行 (getStageSpeakers)。
  if (joinedChannelType === "stage") {
    const speakers = await getStageSpeakers(params.id, joinedChannelId, server.ownerId);
    if (!speakers.some((s) => s.id === me)) {
      return NextResponse.json({ error: "ステージの聴衆はサウンドボードを使えません" }, { status: 403 });
    }
  }

  // 2026-12-16 連続スイープ 0541 #16: クールダウンはユーザー+チャンネル
  // 単位 (1回/3秒) を主とし、チャンネル全体 1回/秒・サーバー全体
  // 10回/3秒の緩い上限を併設する。従来のサーバー全体単一キーでは
  // 1人が別チャンネル含め全員を独占できた。
  const cooldownKeys: [string, number, number][] = [
    [`soundboard:user:${me}:${joinedChannelId}`, 1, PLAY_COOLDOWN_MS],
    [`soundboard:channel:${joinedChannelId}`, 1, 1000],
    [`soundboard:server:${params.id}`, 10, PLAY_COOLDOWN_MS],
  ];
  if (cooldownKeys.some(([key, limit, windowMs]) => checkRateLimited(key, limit, windowMs))) {
    return NextResponse.json({ error: "少し待ってからもう一度押してください" }, { status: 429 });
  }
  for (const [key] of cooldownKeys) recordRateLimitHit(key);

  try {
    io.to(`voice:${joinedChannelId}`).emit("soundboard:played", {
      soundId: sound.id,
      audioUrl: sound.audioUrl,
      name: sound.name,
      userId: me,
      channelId: joinedChannelId,
    });
  } catch (err) {
    console.error("[soundboard:play] failed", err);
    return NextResponse.json({ error: "再生できませんでした" }, { status: 500 });
  }
  return NextResponse.json({ ok: true, channelId: joinedChannelId });
}
