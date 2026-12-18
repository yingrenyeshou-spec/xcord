// 伝言ゲームの REST 用ヘルパー。ソケット側 (server.js) のゲームマネージャとは
// 別実装だが、進行ルールは src/lib/gameState.ts を共通の正とする。
import { prisma } from "@/lib/prisma";
import { canViewChannel } from "@/lib/permissions";
import { isRateLimited } from "@/lib/rateLimit";
import { filterNotifiable, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { canPushMention, getChannelNotifyLevels } from "@/lib/channelNotify";
import { pushNotification } from "@/lib/realtimeNotify";
import { isAllowedGameDrawingUrl } from "@/lib/imagekitUrl";
import {
  ANIMATION_FRAMES,
  GAME_ACTIVE_STATUSES,
  GAME_TEXT_MAX,
  buildGameChainViews,
  buildGameStartPlan,
  computeGarticScores,
  encodeAnimationFrames,
  gameChainIndexForPlayer,
  gameChainViewIsEmpty,
  gameInviteMarker,
  gameSourceChainIndex,
  gameStepDbKind,
  gameStepKind,
  knockoffSubjectForChain,
  normalizeGarticMode,
  parseAnimationFrames,
  shuffleWithSeed,
  type GameAssignment,
  type GameChainView,
  type GamePlayerInfo,
  type GameStartPlan,
  type GarticChainScore,
  type GarticMode,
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
  return assignmentForPlayer(game, userId);
}

/**
 * 課題の本体 (myAssignment と getGameAssignment で共通。server.js の assignmentOf と同じ規則)。
 * モードで分岐する: Knock-Off の s=0 は描くお題 (文) 付きの絵、s=1 は別チェーンの絵の模写。
 */
function assignmentForPlayer(game: LoadedGame, userId: string): GameAssignment | null {
  if (!(GAME_ACTIVE_STATUSES as readonly string[]).includes(game.status)) return null;
  const order = gameOrder(game);
  const myIndex = order.findIndex((p: any) => p.userId === userId);
  if (myIndex < 0) return null;
  const me = order[myIndex];
  if (me.leftAt) return null; // 離脱者の課題は無い (スキップ扱い)
  const n = order.length;
  if (n === 0) return null;
  const mode: GarticMode = normalizeGarticMode(game.mode);
  const stepIndex = game.currentStep;
  const chainPosition = gameChainIndexForPlayer(myIndex, stepIndex, n, mode);
  const chain = game.chains?.find((c: any) => c.position === chainPosition);
  if (!chain) return null;
  const kind = gameStepKind(stepIndex, mode);
  const isCopyStep = mode === "knockoff" && stepIndex === 1;
  const sourceChainPosition = gameSourceChainIndex(chainPosition, stepIndex, n, mode);
  const sourceChain = sourceChainPosition === chainPosition
    ? chain
    : game.chains?.find((c: any) => c.position === sourceChainPosition);
  let sourceText: string | null = null;
  let sourceImageUrl: string | null = null;
  let frames: string[] | null = null;
  if (stepIndex === 0 && mode === "knockoff") {
    // G-07: 最初の絵の描くお題 (決定的に決まる。カスタム優先、なければ固定リスト)。
    sourceText = knockoffSubjectForChain(game.id, chainPosition, n, game.customPrompts);
  } else if (stepIndex > 0) {
    const prev = sourceChain?.steps?.find((s: any) => s.stepIndex === stepIndex - 1);
    if (isCopyStep) sourceImageUrl = prev?.imageUrl ?? null;
    else if (kind === "drawing") sourceText = prev?.text ?? null;
    else {
      sourceImageUrl = prev?.imageUrl ?? null;
      // G-05: Animation の推測文ステップでは、元ネタの絵の全フレームを
      // GameStep.text の JSON から復元して渡す (クライアントは REST 経由で取得する。
      // ソケット側の assignment には frames は付かない)。
      if (mode === "animation" && kind === "guessing") frames = parseAnimationFrames(prev?.text ?? null);
    }
  }
  const submitted = !!chain.steps?.some((s: any) => s.stepIndex === stepIndex && s.authorId === userId);
  return { chainId: chain.id, chainPosition, stepIndex, kind, sourceText, sourceImageUrl, sourceChainPosition, isCopyStep, frames, submitted };
}

/** 進行中のステップで提出済みのプレイヤー (在籍中のみ)。 */
export function submittedUserIds(game: LoadedGame): string[] {
  if (!(GAME_ACTIVE_STATUSES as readonly string[]).includes(game.status)) return [];
  const order = gameOrder(game);
  const stepIndex = game.currentStep;
  const mode: GarticMode = normalizeGarticMode(game.mode);
  const ids: string[] = [];
  for (const p of order) {
    if (p.leftAt) continue;
    const chainPosition = gameChainIndexForPlayer(order.findIndex((x: any) => x.userId === p.userId), stepIndex, order.length, mode);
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
    // G-01/G-09: モードとフェーズ別秒数も公開する (customPrompts の生リストは出さない。
    // お題の内容がロビーで漏れると、開始時のお題がバレてしまうため)。
    mode: normalizeGarticMode(game.mode),
    roundLength: game.roundLength,
    drawSeconds: game.drawSeconds ?? null,
    guessSeconds: game.guessSeconds ?? null,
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
  // 2026-12-18 日次 #20 関連: 読み取り後に参加・開始されていたゲームを
  // 中止しないよう、status="lobby" の条件付き更新にする。
  const updated = await prisma.game.updateMany({ where: { id: game.id, status: "lobby" }, data: { status: "cancelled", stepEndsAt: null } }).catch(() => null);
  if (!updated || updated.count === 0) {
    const fresh = await loadGame(game.id);
    return fresh ?? game;
  }
  // 2026-11-21 B2 (daily #4): キャンセルしたゲームの開催通知は残さない。
  await prisma.notification.deleteMany({ where: { type: "game_hosted", entityId: game.id } }).catch(() => null);
  const fresh = await loadGame(game.id);
  if (fresh) pushGameState(fresh);
  return fresh ?? game;
}

// 提出テキストの制御文字チェック (server.js の GAME_TEXT_RE と同じ)。
// 2026-11-27 連続スイープ #3: C1 (\u0080-\u009F)・双方向オーバーライド
// (\u202A-\u202E)・双方向アイソレート (\u2066-\u2069) も弾く。
const GAME_TEXT_RE = /^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u0080-\u009F\u202A-\u202E\u2066-\u2069]*$/u;

/**
 * 描画 PNG の URL 検証 (imageUrl と Animation の各フレームで共通)。
 * 2026-12-15 連続スイープ 0941 B班 #2: 従来はホスト一致のみで、
 * 他アカウント ImageKit・dm/ 画像・任意拡張子・?tr=・userinfo・
 * 別ポートが通った。自アカウント配下 games/ フォルダの PNG
 * (クエリ・フラグメント無し) のみに限定する。エンドポイント未設定時は
 * 自アカウントを特定できないため fail-closed (isAllowedPostImageUrl 側)。
 * server.js の game:submit-drawing も同規則。
 */
function isValidGameImageUrl(url: string): boolean {
  return isAllowedGameDrawingUrl(url);
}

/** そのプレイヤーが今このステップで担当するチェーン。server.js の
 * assignmentOf と同じ規則 (gameState.ts が正)。担当外なら null。 */
export function getGameAssignment(game: LoadedGame, userId: string): GameAssignment | null {
  return assignmentForPlayer(game, userId);
}

/**
 * 開始トランザクションの本体 (REST 開始用。ソケット開始は server.js に同じ処理がある)。
 * 2026-12-18 日次 #2/#7/#17: Game 行ロックの中でゲームとプレイヤーを
 * 読み直し、ホスト・status・開始人数 (solo は 1 人ちょうど) を再確認して
 * 在籍者だけで order を確定し、leftAt 済み行を削除してからチェーン作成 +
 * カスタムお題の step 0 事前配布を status 更新と 1 トランザクションにする。
 * 割り当ては players 全員の順序で計算するため、ロビー離脱・キック者の行が
 * 残るとチェーン本数と人数がずれて assignment=null の人が出ていた。
 * join / leave / kick も同じロックを取るので開始と競合してもずれない。
 */
export async function applyGameStart(
  tx: any,
  gameId: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const locked = await tx.$queryRaw`SELECT id FROM "Game" WHERE id = ${gameId} FOR UPDATE`;
  if (!locked || locked.length === 0) return { ok: false, error: "not-found" };
  const current = await tx.game.findUnique({ where: { id: gameId } });
  if (!current) return { ok: false, error: "not-found" };
  if (current.hostId !== userId) return { ok: false, error: "not-host" };
  if (current.status !== "lobby") return { ok: false, error: "already-started" };
  const players = await tx.gamePlayer.findMany({ where: { gameId }, orderBy: { joinedAt: "asc" } });
  const order = players.filter((p: any) => !p.leftAt);
  const mode = normalizeGarticMode(current.mode);
  const minPlayers = mode === "solo" ? 1 : mode === "crowd" ? 9 : 2;
  if (order.length < minPlayers) return { ok: false, error: "need-players" };
  if (mode === "solo" && order.length > 1) return { ok: false, error: "too-many-players" };
  const plan: GameStartPlan = buildGameStartPlan(current, order.length);
  const updated = await tx.game.updateMany({
    where: { id: gameId, status: "lobby" },
    data: { status: plan.status, currentStep: plan.currentStep, stepEndsAt: plan.stepEndsAt },
  });
  if (updated.count === 0) return { ok: false, error: "already-started" };
  await tx.gamePlayer.deleteMany({ where: { gameId, leftAt: { not: null } } });
  // G-08 / Solo: plan.chainCount 本のチェーンを作る (sandwich → 2N、solo → 6)。
  // position i の origin は order[i % order.length] で巡回する。
  // 余ったチェーン (sandwich の position N〜2N-1、solo の position 1〜5) は
  // 空のまま残る「空チェーン」で、表示時に除外する。
  const chainCount = plan.chainCount ?? order.length;
  await tx.gameChain.createMany({
    data: Array.from({ length: chainCount }, (_: unknown, i: number) => ({ gameId, originUserId: order[i % order.length].userId, position: i })),
    skipDuplicates: true,
  });
  if (plan.prefillPrompts) {
    const chains = await tx.gameChain.findMany({ where: { gameId }, orderBy: { position: "asc" } });
    // prefill は先頭 N (= order.length) チェーンにだけ step 0 行を作る。
    // 余分なチェーンには作らない。text: undefined は渡さないこと。
    const prefillRows = chains
      .slice(0, order.length)
      .map((c: any, i: number) => {
        const text = plan.prefillPrompts![i];
        if (typeof text !== "string") return null;
        return { chainId: c.id, stepIndex: 0, kind: "prompt", authorId: c.originUserId, text };
      })
      .filter((r: any): r is { chainId: string; stepIndex: number; kind: string; authorId: string; text: string } => r !== null);
    if (prefillRows.length > 0) {
      await tx.gameStep.createMany({ data: prefillRows, skipDuplicates: true });
    }
  }
  return { ok: true };
}

/** REST 経由の提出 (お題・推測文・絵)。server.js の submitGameText /
 * submit-drawing と同じ検証・create-only 提出をする。ソケットが死んでいても
 * 提出できるようにするための REST 版。エラー文字列はソケットと同じ語彙。
 * Animation の描画提出は opts.frames (3 件) を受け取り、GameStep.text に
 * フレーム JSON を保存する (imageUrl には frames[0] を入れる)。 */
export async function submitGameStep(opts: {
  gameId: string;
  userId: string;
  kind: "prompt" | "guessing" | "drawing";
  text?: string;
  imageUrl?: string;
  /** Animation の描画フレーム (ANIMATION_FRAMES 件の画像 URL)。 */
  frames?: string[];
}): Promise<{ ok: boolean; error?: string }> {
  const { gameId, userId, kind } = opts;
  if (isRateLimited(`game:submit:${userId}`, 20, 60 * 1000)) return { ok: false, error: "rate-limited" };
  let text = "";
  let imageUrl = "";
  // G-05: Animation の描画提出で GameStep.text に保存するフレーム JSON。
  let animationFramesText: string | null = null;
  // 描画の URL 検証はモード (animation かどうか) を知る必要があるため、
  // drawing のときだけゲームを先に読む。
  let game: LoadedGame | null = null;
  if (kind === "drawing") {
    game = await loadGame(gameId);
    if (!game) return { ok: false, error: "not-found" };
    const submitMode: GarticMode = normalizeGarticMode(game.mode);
    if (submitMode === "animation") {
      // frames は ANIMATION_FRAMES (3 件) ちょうど。各 URL は imageUrl と同じ規則。
      const frames = Array.isArray(opts.frames) ? opts.frames : [];
      if (frames.length !== ANIMATION_FRAMES || !frames.every((u) => typeof u === "string" && isValidGameImageUrl(u))) {
        return { ok: false, error: "invalid-image" };
      }
      imageUrl = frames[0];
      animationFramesText = encodeAnimationFrames(frames);
    } else {
      // 描画は /api/upload ("games") 経由の PNG のみ。ImageKit の URL が
      // 設定済みならそのホストに限定し、外部 URL の差し替えを防ぐ。
      // 2026-11-22 05:41 #3 (09:41 #3 集約): エンドポイント未設定時は
      // ホストを検証できないため fail-closed にする (未設定のまま https
      // なら何でも通る fail-open だった)。
      imageUrl = typeof opts.imageUrl === "string" ? opts.imageUrl : "";
      if (!isValidGameImageUrl(imageUrl)) return { ok: false, error: "invalid-image" };
    }
  } else {
    text = typeof opts.text === "string" ? opts.text.trim() : "";
    if (!text || text.length > GAME_TEXT_MAX || !GAME_TEXT_RE.test(text)) return { ok: false, error: "invalid-text" };
  }
  if (!game) game = await loadGame(gameId);
  if (!game) return { ok: false, error: "not-found" };
  // 2026-11-27 日次 #37: game:sync / game:join と同じくチャンネル参加権限を
  // 確認する (ensureChannelMember は canJoinChannel の REST 版)。開始後に
  // サーバーから退出・除名されたプレイヤーの提出を弾く (GamePlayer の割り当て確認は残す)。
  const access = await ensureChannelMember(game.channelId, userId);
  if (!access.ok) return { ok: false, error: "denied" };
  const mode: GarticMode = normalizeGarticMode(game.mode);
  const assignment = getGameAssignment(game, userId);
  if (!assignment) return { ok: false, error: "not-player" };
  if (assignment.kind !== kind) return { ok: false, error: "wrong-step" };
  const existing = await prisma.gameStep.findFirst({ where: { chainId: assignment.chainId, stepIndex: assignment.stepIndex } });
  // 196V (P2-16): 提出済みのステップへの再提出は拒否する (同一著者の上書きも不可)。
  if (existing) return { ok: false, error: "already-submitted" };
  // 2026-11-27 日次 #36: 並行する2つの提出で後勝ちにならないよう create 専用に
  // する。片方が先に作ればもう片方は P2002 になり already-submitted を返す
  // (upsert の update はやめる。ソケット側と同一の方針)。
  // 2026-12-18 日次 #17: create は Game 行ロックの中で行い、status /
  // currentStep が割り当て判定時と一致すること・提出者が在籍中であることを
  // 再確認する。読み取りと create の間にステップが進んだ・発表/終了へ
  // 遷移した場合は wrong-step で弾く (server.js の createGameStepChecked と同一)。
  const stepData =
    kind === "drawing"
      ? {
          chainId: assignment.chainId,
          stepIndex: assignment.stepIndex,
          kind: "drawing",
          authorId: userId,
          imageUrl,
          // G-07: Knock-Off の step 0 は描くお題 (文) も一緒に残す。
          // G-05: Animation はフレーム JSON を text に残す (imageUrl には frames[0])。
          text: animationFramesText ?? (mode === "knockoff" && assignment.stepIndex === 0 ? (assignment.sourceText ?? null) : null),
        }
      : {
          chainId: assignment.chainId,
          stepIndex: assignment.stepIndex,
          kind: gameStepDbKind(assignment.stepIndex, mode),
          authorId: userId,
          text,
        };
  const expectedStatus = game.status;
  try {
    const created = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Game" WHERE id = ${gameId} FOR UPDATE`;
      if (!locked || locked.length === 0) return { ok: false, error: "not-found" };
      const current = await tx.game.findUnique({ where: { id: gameId }, select: { status: true, currentStep: true } });
      if (!current || current.status !== expectedStatus || current.currentStep !== assignment.stepIndex) {
        return { ok: false, error: "wrong-step" };
      }
      const me = await tx.gamePlayer.findUnique({ where: { gameId_userId: { gameId, userId } } });
      if (!me || me.leftAt) return { ok: false, error: "not-player" };
      await tx.gameStep.create({ data: stepData });
      return { ok: true };
    });
    if (!created.ok) return created;
  } catch (e: any) {
    if (e?.code === "P2002") return { ok: false, error: "already-submitted" };
    throw e;
  }
  const fresh = await loadGame(gameId);
  if (fresh) pushGameState(fresh);
  await maybeAdvanceGame(gameId);
  return { ok: true };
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

/** REST 経由でゲームを中止する (2026-11-20 日次 #5)。
 * server.js の cancelGame を呼ぶと、DB の status 変更に加えてタイマー・
 * 発表 index・観戦登録の後始末と game:ended の配信もされる。
 * server.js が同プロセスで動いていない場合 (単体テスト等) は DB 更新だけの
 * フォールバックになる (その場合はインメモリ状態は存在しないので漏れない)。 */
export async function cancelGameServer(gameId: string, reason: string): Promise<void> {
  const fn = (globalThis as any)._cancelGame;
  if (typeof fn === "function") {
    try {
      await fn(gameId, reason);
      return;
    } catch (err) {
      console.error("[game] cancelGame failed", err);
    }
  }
  // 2026-12-18 日次 #20: 終了済み (finished) / 中止済み (cancelled) は
  // 中止に戻さない (server.js の cancelGame と同一)。
  const updated = await prisma.game.updateMany({
    where: { id: gameId, status: { notIn: ["finished", "cancelled"] } },
    data: { status: "cancelled", stepEndsAt: null },
  }).catch(() => null);
  if (!updated || updated.count === 0) return;
  // 2026-11-21 B2 (daily #4): キャンセルしたゲームの開催通知は残さない。
  await prisma.notification.deleteMany({ where: { type: "game_hosted", entityId: gameId } }).catch(() => null);
  const fresh = await loadGame(gameId);
  if (fresh) pushGameState(fresh);
}

export function serializeGameForViewer(game: LoadedGame, viewerId: string) {
  const isPlayer = game.players?.some((p: any) => p.userId === viewerId && !p.leftAt);
  const wasPlayer = game.players?.some((p: any) => p.userId === viewerId);
  // P2-7: 観戦者 (server.js の game:watch で登録されたチャンネルメンバー)。
  // インメモリの登録 (global._gameSpectators) を見る。サーバー再起動で消える。
  const spectators = (global as any)._gameSpectators as Map<string, Set<string>> | undefined;
  const isSpectator = !isPlayer && !!spectators?.get(game.id)?.has(viewerId);
  const order = gameOrder(game);
  const authorNames = new Map<string, string>(
    order.map((p: any) => [p.userId, p.user?.displayName ?? p.user?.username ?? "ユーザー"]),
  );
  const mode: GarticMode = normalizeGarticMode(game.mode);
  const total = gameTotalSteps(game);
  let chains: GameChainView[] | null = null;
  // G-06: Secret の発表中は作者を隠し、チェーンの並び順も決定的にシャッフルする。
  // 終了 (finished) 後は作者を開示する (reveal 時の開示は finished の結果取得で行う)。
  const authorsHidden = mode === "secret" && game.status === "reveal";
  // 発表は参加者 + 観戦者、終了後の結果はチャンネルメンバー (viewer は ensureChannelMember 済み) も見られる。
  if (game.status === "reveal" && (wasPlayer || isSpectator)) {
    chains = buildGameChainViews(game.chains ?? [], order, authorNames, total, { hideAuthors: authorsHidden, mode });
    // 2026-12-18 日次 #17: Secret 発表中は position もシャッフル後の
    // 連番に付け替える。元の position は開始時のプレイヤー順序そのもの
    // なので、そのまま出すと公開 players 順から作者が特定できてしまう
    // (server.js の buildRevealChains と同一)。
    if (authorsHidden) chains = shuffleWithSeed(chains, `secret:${game.id}`).map((chain, i) => ({ ...chain, position: i }));
  } else if (game.status === "finished") {
    chains = buildGameChainViews(game.chains ?? [], order, authorNames, total, { mode });
  } else if (game.status === "cancelled") {
    // 196V (P2-18): サーバー再起動で中止されたゲームも、途中まで提出された
    // ステップがあればアルバムとして見られるようにする。起動時に進行中の
    // ゲームは cancelled にされるため、再起動後に reveal のまま残ることは
    // なく、観戦登録 (インメモリ) の復旧だけでは発表は救えない。途中までの
    // チェーンをチャンネルメンバー全員に見せることで、再起動で発表が見られ
    // なくなる問題を解消する (finished と同じ扱い)。
    const hasSteps = (game.chains ?? []).some((c: any) => (c.steps ?? []).length > 0);
    if (hasSteps) chains = buildGameChainViews(game.chains ?? [], order, authorNames, total, { mode });
  }
  // G-08 / Solo: 空チェーン (全ステップ missing) は表示から除外する。
  // Sandwich の position N〜2N-1、Solo の position 1〜5 が該当する。
  // reveal / finished / cancelled の全てで除外する。
  if ((mode === "sandwich" || mode === "solo") && chains) {
    chains = chains.filter((c) => !gameChainViewIsEmpty(c));
  }
  // G-04: Score モードのときだけ、チェーンごとのスコアと順位を付ける。
  // Secret の発表中は作者を隠したチェーンから計算する (スコア自体に作者名は含まれない)。
  let scores: GarticChainScore[] | null = null;
  if (mode === "score" && chains) {
    scores = computeGarticScores(chains);
  }
  return {
    ...serializeGamePublic(game),
    isPlayer,
    wasPlayer,
    isSpectator,
    myAssignment: isPlayer ? myAssignment(game, viewerId) : null,
    chains,
    scores,
    authorsHidden,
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

/**
 * 伝言ゲームの開催を、そのサーバーのメンバー全員へ通知する
 * (2026-11-19 15:08 ユーザー要望: 参加サーバーで開催されたら通知)。
 * 開催の確定は POST /api/games での作成 (status=lobby) のみ。
 * チャンネルのシステムメッセージ + pushChannelMessage だけでは、
 * チャンネルを開いていないメンバーには届かないため、ここで補う。
 * - 宛先: チャンネルを閲覧できるサーバーメンバー (非公開チャンネルの
 *   閲覧可否は canViewChannel と同じ判定)。開催者本人には送らない。
 * - 通知行 (type="game_hosted") の DB 保存 + pushNotification の
 *   ソケット配信 (user:<id> 部屋 → バナー/OS通知/未読バッジ) の両方。
 * - 重複防止: 同じゲームへの開催通知が既にあれば送らない (再送・
 *   二重POST対策。409 ゲートで同チャンネルの進行中ゲームは1本だが、
 *   念のため entityId でも確認する)。
 * 失敗してもゲーム作成自体は成功しているため、例外は握りつぶす。
 */
export async function notifyGameHosted(game: LoadedGame): Promise<void> {
  try {
    if (!game?.id || !game?.channelId || !game?.hostId || !game?.serverId) return;
    const channel = await prisma.channel.findUnique({
      where: { id: game.channelId },
      select: {
        name: true,
        serverId: true,
        isPrivate: true,
        allowedRoles: true,
        allowedMembers: true,
        server: { select: { name: true, ownerId: true } },
      },
    });
    if (!channel) return;
    const already = await prisma.notification.findFirst({
      where: { type: "game_hosted", entityId: game.id },
      select: { id: true },
    });
    if (already) return;
    const members = await prisma.serverMember.findMany({
      where: { serverId: channel.serverId },
      select: { id: true, userId: true, roles: { include: { role: true } } },
    });
    const viewable = members
      .filter((m: any) => m.userId !== game.hostId)
      .filter((m: any) => {
        const isOwner = channel.server?.ownerId === m.userId;
        const roles = (m.roles ?? []).map((r: any) => r.role);
        return canViewChannel(channel, { isOwner, roles, serverMemberId: m.id });
      })
      .map((m: any) => m.userId);
    // 2026-11-20 日次スイープ #9: ゲーム開催通知を OFF にしている
    // ユーザーには送らない (設定 > 通知 > 「伝言ゲームの開催」)。
    let recipients = await filterNotifiable(viewable, "game_hosted");
    // 2026-11-21 B2 (daily #3): ホストとブロック関係にある受信者には送らない
    // (両方向。グループメッセージの送信時除外と同じ考え方)。
    if (recipients.length > 0) {
      const hostBlocks = await prisma.block.findMany({
        where: {
          OR: [
            { blockerId: { in: recipients }, blockedId: game.hostId },
            { blockerId: game.hostId, blockedId: { in: recipients } },
          ],
        },
        select: { blockerId: true, blockedId: true },
      });
      const hostBlockedIds = new Set(hostBlocks.map((b) => (b.blockerId === game.hostId ? b.blockedId : b.blockerId)));
      recipients = recipients.filter((id) => !hostBlockedIds.has(id));
      // 2026-11-22 0741 #20: ホストをミュートした受信者にも game_hosted が
      // 届いていた。ブロックと同様にミュートも除外する。
      const hostMuted = await getNotifyExcludedRecipientIds(game.hostId, recipients);
      recipients = recipients.filter((id) => !hostMuted.has(id));
      // 2026-11-29 連続スイープ 0741 #12: サーバー全体やそのチャンネルを
      // ミュートしている受信者にも game_hosted が届いていた。チャンネル
      // メッセージ経路と同じ effectiveLevel（チャンネル設定が無ければ
      // サーバー設定）で、ミュート／"none" の受信者を除外する。
      // game_hosted はメンション級の通知のため "mentions" の人は受ける
      // （canPushMention。平文メッセージの canPushPlain ではない）。
      if (recipients.length > 0) {
        const levels = await getChannelNotifyLevels(recipients, game.channelId, game.serverId);
        recipients = recipients.filter((id) => {
          const level = levels.get(id);
          return level ? canPushMention(level) : true;
        });
      }
    }
    if (recipients.length === 0) return;
    const actor = await prisma.user.findUnique({
      where: { id: game.hostId },
      select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, isAdmin: true },
    });
    const serverName = channel.server?.name ?? "サーバー";
    const channelName = channel.name ?? "";
    // 重複防止はトランザクション + 部分ユニークインデックスで原子化する。
    // findFirst だけだと並走した 2 呼び出しが両方とも作成してしまう。
    // インデックス (Notification_game_hosted_unique) + skipDuplicates により
    // 並走分は黙って捨てられ、inserted === 0 ならソケット配信も送らない。
    const inserted = await prisma.$transaction(async (tx) => {
      const dup = await tx.notification.findFirst({
        where: { type: "game_hosted", entityId: game.id },
        select: { id: true },
      });
      if (dup) return 0;
      const res = await tx.notification.createMany({
        data: recipients.map((recipientId: string) => ({
          type: "game_hosted",
          recipientId,
          actorId: game.hostId,
          entityId: game.id,
          serverId: channel.serverId,
          contextLabel: serverName,
          preview: channelName ? `#${channelName}` : null,
        })),
        skipDuplicates: true,
      });
      return res.count;
    });
    if (inserted === 0) return; // 並走した別呼び出しが先に作成済み
    await Promise.all(
      recipients.map((recipientId: string) =>
        pushNotification({
          recipientId,
          type: "game_hosted",
          actorId: game.hostId,
          entityId: game.id,
          serverId: channel.serverId,
          channelId: game.channelId,
          contextLabel: serverName,
          preview: channelName ? `#${channelName}` : null,
          actor,
        }).catch(() => {}),
      ),
    );
  } catch (err) {
    console.error("[notifyGameHosted] failed", err);
  }
}
