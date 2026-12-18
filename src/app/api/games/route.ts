import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { gameCreateSchema } from "@/lib/validation";
import { sanitizeGameCreateOptions } from "@/lib/gameState";
import { pushChannelMessage } from "@/lib/realtimeNotify";
import {
  cancelEmptyLobby,
  createGameSystemMessage,
  ensureChannelMember,
  loadGame,
  notifyGameHosted,
  serializeGameForViewer,
  serializeGamePublic,
} from "@/lib/gameApi";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// 伝言ゲームの作成とチャンネル内のゲーム一覧。遊び自体 (参加・開始・提出) は
// Socket.IO の game:* イベントが主経路で、REST は作成と状態取得を担う。
// 作成はチャンネルのメンバーのみ。1 チャンネルにつき進行中のゲームは 1 本まで。

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const userId = (session.user as any).id as string;
  const { searchParams } = new URL(req.url);
  const channelId = searchParams.get("channelId") || "";
  if (!channelId) return NextResponse.json({ error: "channelId が必要です" }, { status: 400 });
  const access = await ensureChannelMember(channelId, userId);
  if (!access.ok) return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });
  // ?active=1: 進行中のゲームだけを軽く返す (ヘッダーのボタン用)。鎖と全ステップを
  // 含めないので、過去の終了ゲームが増えても重くならない。
  if (searchParams.get("active") === "1") {
    const activeGames = await prisma.game.findMany({
      where: { channelId, status: { in: ["lobby", "prompt", "drawing", "guessing", "reveal"] } },
      orderBy: { createdAt: "desc" },
      take: 1,
      include: {
        players: { include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } }, orderBy: { joinedAt: "asc" } },
      },
    });
    return NextResponse.json({ games: activeGames.map((g: any) => serializeGamePublic(g)) });
  }
  const games = await prisma.game.findMany({
    where: { channelId },
    orderBy: { createdAt: "desc" },
    take: 20,
    include: {
      players: { include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } }, orderBy: { joinedAt: "asc" } },
      chains: { include: { steps: true }, orderBy: { position: "asc" } },
    },
  });
  return NextResponse.json({ games: games.map((g: any) => serializeGameForViewer(g, userId)) });
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const userId = (session.user as any).id as string;
  if (isRateLimited(`game:create:${userId}`, 5, 60 * 60 * 1000)) {
    return NextResponse.json({ error: "ゲームの作成回数が多すぎます。しばらく待ってからお試しください" }, { status: 429 });
  }
  // 2026-12-15 連続スイープ 0141 #1: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413。
  // チャンク転送でも上限が効く)。不正 JSON・空ボディは従来通り {} 扱い。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const parsed = gameCreateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "入力が不正です (チャンネル・1ステップの秒数 30/60/90・人数 2〜30 を確認してください)" }, { status: 400 });
  }
  const { channelId, roundLength, maxPlayers } = parsed.data;
  // G-01/G-02/G-09: モード・カスタムお題・フェーズ別秒数 (gameCreateSchema には無いので
  // 生 body から消毒して読む。未知値は normal・空・null に寄せる)。
  const modeOpts = sanitizeGameCreateOptions(body);
  // 2026-12-18 日次 #17: Solo は総ステップ固定 6 で 1 人専用。
  // maxPlayers を 1 に強制する (ソケット作成と同一)。
  const effectiveMaxPlayers = modeOpts.mode === "solo" ? 1 : maxPlayers;
  const access = await ensureChannelMember(channelId, userId);
  if (!access.ok) return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });
  // 進行中のゲームが既にあるチャンネルでは新規作成しない (ロビーの分散を防ぐ)。
  // ただし 0 人のロビーはゾンビなので、その場で畳んで新規作成を続ける。
  let existing = await prisma.game.findFirst({
    where: { channelId, status: { in: ["lobby", "prompt", "drawing", "guessing", "reveal"] } },
    select: { id: true, status: true },
  });
  if (existing?.status === "lobby") {
    const full = await loadGame(existing.id);
    if (full) {
      const healed = await cancelEmptyLobby(full);
      if (healed.status === "cancelled") existing = null;
    }
  }
  if (existing) {
    return NextResponse.json({ error: "このチャンネルでは既にゲームが進行中です", gameId: existing.id }, { status: 409 });
  }
  const me = await prisma.user.findUnique({ where: { id: userId }, select: { displayName: true } });
  // 進行中ゲームの判定と作成の間を並走されると 2 本できてしまうため、
  // 部分ユニークインデックス (Game_channelId_active_unique) で DB 側が
  // 弾く。P2002 なら先に作られたゲームを 409 で返す (2026-11-20 日次 #2)。
  let game;
  try {
    game = await prisma.game.create({
      data: {
        serverId: access.serverId,
        channelId,
        hostId: userId,
        status: "lobby",
        roundLength,
        maxPlayers: effectiveMaxPlayers,
        mode: modeOpts.mode,
        customPrompts: modeOpts.customPrompts,
        drawSeconds: modeOpts.drawSeconds,
        guessSeconds: modeOpts.guessSeconds,
        players: { create: { userId: userId, isHost: true } },
      },
      include: {
        players: { include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } } },
        chains: { include: { steps: true } },
      },
    });
  } catch (e: any) {
    if (e?.code === "P2002") {
      const raced = await prisma.game.findFirst({
        where: { channelId, status: { in: ["lobby", "prompt", "drawing", "guessing", "reveal"] } },
        select: { id: true },
      });
      return NextResponse.json({ error: "このチャンネルでは既にゲームが進行中です", gameId: raced?.id }, { status: 409 });
    }
    throw e;
  }
  const message = await createGameSystemMessage(game, "invite", me?.displayName ?? "誰か");
  pushChannelMessage(message, channelId);
  // 開催をサーバーメンバー全員へ通知する (開催者本人を除く)。
  // 失敗しても作成自体は成功しているため、notifyGameHosted 内で握りつぶす。
  await notifyGameHosted(game);
  const fresh = await loadGame(game.id);
  return NextResponse.json({ game: serializeGameForViewer(fresh ?? game, userId) }, { status: 201 });
}
