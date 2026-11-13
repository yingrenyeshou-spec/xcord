// 伝言ゲームの REST 用ヘルパー。ソケット側 (server.js) のゲームマネージャとは
// 別実装だが、進行ルールは src/lib/gameState.ts を共通の正とする。
import { prisma } from "@/lib/prisma";
import { canViewChannel } from "@/lib/permissions";
import {
  GAME_ACTIVE_STATUSES,
  buildGameChainViews,
  gameChainIndexForPlayer,
  gameInviteMarker,
  gameStepKind,
  type GameAssignment,
  type GameChainView,
  type GamePlayerInfo,
} from "@/lib/gameState";

export const gameInclude = {
  players: { include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } }, orderBy: { joinedAt: "asc" } },
  chains: { include: { steps: { include: { author: { select: { id: true, displayName: true, username: true } } }, orderBy: { stepIndex: "asc" } } }, orderBy: { position: "asc" } },
} as const;

export type LoadedGame = any;

/** チャンネルが見られるサーバーメンバーか (canJoinChannel と同じ判定の REST 版)。 */
export async function ensureChannelMember(
  channelId: string,
  userId: string,
): Promise<{ ok: false; serverId?: string; member?: null } | { ok: true; serverId: string; member: any }> {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: {
      serverId: true,
      isPrivate: true,
      allowedRoles: true,
      allowedMembers: true,
      server: { select: { ownerId: true } },
    },
  });
  if (!channel) return { ok: false as const };
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId: channel.serverId } },
    include: { roles: { include: { role: true } } },
  });
  if (!member) return { ok: false as const, serverId: channel.serverId, member: null };
  const isOwner = channel.server.ownerId === userId;
  const roles = member.roles.map((r: any) => r.role);
  const canView = canViewChannel(channel, { isOwner, roles, serverMemberId: member.id });
  if (!canView) return { ok: false as const, serverId: channel.serverId, member: null };
  return { ok: true as const, serverId: channel.serverId, member };
}

export async function loadGame(gameId: string): Promise<LoadedGame | null> {
  return prisma.game.findUnique({ where: { id: gameId }, include: gameInclude as any });
}

/** 開始時のプレイヤー順序 (joinedAt 昇順)。開始後は leftAt が付いても順序は変わらない。 */
export function gameOrder(game: LoadedGame): any[] {
  return [...(game.players ?? [])].sort(
    (a: any, b: any) => new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime(),
  );
}

export function gameTotalSteps(game: LoadedGame): number {
  if (game.chains?.length > 0) return game.chains.length;
  return game.players?.length ?? 0;
}

export function serializePlayers(game: LoadedGame): GamePlayerInfo[] {
  return gameOrder(game).map((p: any) => ({
    userId: p.userId,
    displayName: p.user?.displayName ?? "ユーザー",
    username: p.user?.username ?? "",
    avatarUrl: p.user?.avatarUrl ?? null,
    isHost: !!p.isHost,
    joinedAt: p.joinedAt instanceof Date ? p.joinedAt.toISOString() : String(p.joinedAt),
    leftAt: p.leftAt ? (p.leftAt instanceof Date ? p.leftAt.toISOString() : String(p.leftAt)) : null,
  }));
}

/** 進行中のステップで、そのプレイヤーへの課題。ロビー/発表/終了時・非プレイヤーは null。 */
export function myAssignment(game: LoadedGame, userId: string): GameAssignment | null {
  if (!(GAME_ACTIVE_STATUSES as readonly string[]).includes(game.status)) return null;
  const order = gameOrder(game);
  const myIndex = order.findIndex((p: any) => p.userId === userId);
  if (myIndex < 0) return null;
  const me = order[myIndex];
  if (me.leftAt) return null; // 離脱者の課題は無い (スキップ扱い)
  const n = order.length;
  if (n === 0) return null;
  const stepIndex = game.currentStep;
  const chainPosition = gameChainIndexForPlayer(myIndex, stepIndex, n);
  const chain = game.chains?.find((c: any) => c.position === chainPosition);
  if (!chain) return null;
  let sourceText: string | null = null;
  let sourceImageUrl: string | null = null;
  if (stepIndex > 0) {
    const prev = chain.steps?.find((s: any) => s.stepIndex === stepIndex - 1);
    if (gameStepKind(stepIndex) === "drawing") sourceText = prev?.text ?? null;
    else sourceImageUrl = prev?.imageUrl ?? null;
  }
  const submitted = !!chain.steps?.some((s: any) => s.stepIndex === stepIndex && s.authorId === userId);
  return { chainId: chain.id, chainPosition, stepIndex, kind: gameStepKind(stepIndex), sourceText, sourceImageUrl, submitted };
}

/** 進行中のステップで提出済みのプレイヤー (在籍中のみ)。 */
export function submittedUserIds(game: LoadedGame): string[] {
  if (!(GAME_ACTIVE_STATUSES as readonly string[]).includes(game.status)) return [];
  const order = gameOrder(game);
  const stepIndex = game.currentStep;
  const ids: string[] = [];
  for (const p of order) {
    if (p.leftAt) continue;
    const chainPosition = gameChainIndexForPlayer(order.findIndex((x: any) => x.userId === p.userId), stepIndex, order.length);
    const chain = game.chains?.find((c: any) => c.position === chainPosition);
    if (chain?.steps?.some((s: any) => s.stepIndex === stepIndex && s.authorId === p.userId)) ids.push(p.userId);
  }
  return ids;
}

/** 誰にでも (ルーム全員に) 送ってよい公開部分。課題・チェーン内容は含まない。 */
export function serializeGamePublic(game: LoadedGame) {
  return {
    id: game.id,
    serverId: game.serverId,
    channelId: game.channelId,
    hostId: game.hostId,
    status: game.status,
    roundLength: game.roundLength,
    maxPlayers: game.maxPlayers,
    currentStep: game.currentStep,
    totalSteps: gameTotalSteps(game),
    stepEndsAt: game.stepEndsAt ? new Date(game.stepEndsAt).toISOString() : null,
    createdAt: game.createdAt ? new Date(game.createdAt).toISOString() : null,
    players: serializePlayers(game),
    submittedUserIds: submittedUserIds(game),
  };
}

/** REST で状態を変えたときに game:<id> ルームへ公開 state を送る (課題は送らない)。 */
/** チャンネルルームにも送り、参加していないメンバーの招待カード・ヘッダーボタンも更新する。 */
export function pushGameState(game: LoadedGame) {
  try {
    const io = (global as any)._io;
    if (!io) return;
    const state = serializeGamePublic(game);
    io.to(`game:${game.id}`).emit("game:state", state);
    if (game.channelId) io.to(`channel:${game.channelId}`).emit("game:state", state);
  } catch (err) {
    console.error("[pushGameState] failed", err);
  }
}

/** 開始中であることを game / channel 両ルームへ知らせる。ホストが開始ボタンを
 * 押した瞬間に送り、ロビーにいるメンバー全員に「開始中…」を見せる。 */
export function pushGameStarting(game: LoadedGame) {
  try {
    const io = (global as any)._io;
    if (!io) return;
    io.to(`game:${game.id}`).emit("game:starting", { gameId: game.id });
    if (game.channelId) io.to(`channel:${game.channelId}`).emit("game:starting", { gameId: game.id });
  } catch (err) {
    console.error("[pushGameStarting] failed", err);
  }
}

/** 0 人のロビーはゾンビ (誰もいないのに生きて見える) なので、その場で
 * cancelled にして返す。読み取り時の自己修復。ロビー以外は触らない。 */
export async function cancelEmptyLobby(game: LoadedGame): Promise<LoadedGame> {
  if (game.status !== "lobby") return game;
  const active = (game.players ?? []).filter((p: any) => !p.leftAt);
  if (active.length > 0) return game;
  await prisma.game.update({ where: { id: game.id }, data: { status: "cancelled", stepEndsAt: null } }).catch(() => null);
  const fresh = await loadGame(game.id);
  if (fresh) pushGameState(fresh);
  return fresh ?? game;
}

/** REST 経由の離脱後にゲームを進める (D-7)。server.js が global._maybeAdvanceGame を
 * 公開している（game:leave と同じ maybeAdvanceGame）。未公開なら何もしない。
 * 進行した場合は server.js 側が state / 課題 / タイマーを更新する。 */
export async function maybeAdvanceGame(gameId: string) {
  const fn = (globalThis as any)._maybeAdvanceGame;
  if (typeof fn !== "function") return;
  try {
    await fn(gameId);
  } catch (err) {
    console.error("[game] maybeAdvanceGame failed", err);
  }
}

export function serializeGameForViewer(game: LoadedGame, viewerId: string) {
  const isPlayer = game.players?.some((p: any) => p.userId === viewerId && !p.leftAt);
  const wasPlayer = game.players?.some((p: any) => p.userId === viewerId);
  // P2-7: 観戦者 (server.js の game:watch で登録されたチャンネルメンバー)。
  // インメモリの登録 (global._gameSpectators) を見る。サーバー再起動で消えるため、
  // 再起動後は観戦登録が無くなり、発表は終了後の結果 (finished) として見られる。
  const spectators = (global as any)._gameSpectators as Map<string, Set<string>> | undefined;
  const isSpectator = !isPlayer && !!spectators?.get(game.id)?.has(viewerId);
  const order = gameOrder(game);
  const authorNames = new Map<string, string>(
    order.map((p: any) => [p.userId, p.user?.displayName ?? p.user?.username ?? "ユーザー"]),
  );
  let chains: GameChainView[] | null = null;
  // 発表は参加者 + 観戦者、終了後の結果はチャンネルメンバー (viewer は ensureChannelMember 済み) も見られる。
  if (game.status === "reveal" && (wasPlayer || isSpectator)) {
    chains = buildGameChainViews(game.chains ?? [], order, authorNames, gameTotalSteps(game));
  } else if (game.status === "finished") {
    chains = buildGameChainViews(game.chains ?? [], order, authorNames, gameTotalSteps(game));
  }
  return {
    ...serializeGamePublic(game),
    isPlayer,
    wasPlayer,
    isSpectator,
    myAssignment: isPlayer ? myAssignment(game, viewerId) : null,
    chains,
  };
}

/** チャンネルへ流すシステムメッセージ (参加案内 / 結果共有)。目印からクライアントがボタンを出す。 */
export async function createGameSystemMessage(
  game: LoadedGame,
  kind: "invite" | "results",
  actorDisplayName: string,
) {
  const content =
    kind === "invite"
      ? `🎮 ${actorDisplayName}さんが伝言ゲームを始めました！${gameInviteMarker(game.id)}`
      : `🎮 伝言ゲームが終わりました！${gameInviteMarker(game.id)}`;
  const message = await prisma.channelMessage.create({
    data: { channelId: game.channelId, userId: game.hostId, content, isSystem: true },
    include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
  });
  return message;
}
