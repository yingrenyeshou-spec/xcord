// 入力リプレイ (N-REPLAY-ONL2-2): オンライン対戦の入力記録を 1F 単位で
// 再生するための純粋ロジック (React 非依存。プローブから直接呼べる)。
// 記録はサーバーが fighter:replay で返す {a, b, n} (2人) / {inputs, n}
// (3人以上) のランレングス形式。再生は createMatch で同じ設定の試合を
// 作り直し、記録された入力を stepMatch に 1ティックずつ流し込む。
// CPU 枠も記録された入力をそのまま使う (tickOnce は inputs 配列をそのまま
// 読むため、CPU 入力を再生成しない)。再現性の限界: trip・100%超の
// のけぞりは Math.random を使うため、人間同士でも稀にずれる
// (fighterEngine.ts:7462-7464 / :7484)。
import { createMatch, getStage, stepMatch, type CharacterId, type FighterInput, type MatchState } from "./fighterEngine";

/** N-REPLAY-ONL2-2: 入力リプレイ JSON (v2) の形。v1 は config が無い。 */
export type InputReplayData = {
  version: string;
  matchId: string;
  stageId: string;
  stageForm?: string;
  players: { name: string; charId: CharacterId; team?: number; isCpu?: boolean; cpuLevel?: number; ctl?: { tapJump?: boolean; stickSensitivity?: number; abSmash?: boolean } }[];
  stocks: number;
  timeLimit: number;
  /** O-NEW201: タイム戦 (無限ストック・ポイント制)。項目が無い旧
   * リプレイはストック戦として再生する (後方互換)。 */
  timeBattle?: boolean;
  /** O-NEW201: スロット順の開始時ダメージ (0〜300%)。旧リプレイは
   * 無し = 全員0%開始。 */
  handicaps?: number[];
  /** O-NEW201: アンダードッグブースト。旧リプレイは無し = オフ。 */
  underdogBoost?: boolean;
  staminaHp: number;
  fsMeterOn: boolean;
  itemsOn: boolean;
  teamMode: boolean;
  teamAttack: boolean;
  launchRate: number;
  hazardsOn: boolean;
  tapJump: boolean;
  stickSensitivity: number;
  /** O-NEW109: 部屋全体の A+Bスマッシュ (旧リプレイは無し = オフ。
   * プレイヤー別は players[].ctl。旧形式は state 側の値で再生する)。 */
  abSmash?: boolean;
  matchSeed: number;
  colors?: number[];
  total: number;
  truncated: boolean;
  frames: InputReplayFrame[];
};

/** N-REPLAY-ONL2-2: 1 フレーム分の入力記録 (2人 {a, b, n} / 3人以上 {inputs, n})。 */
export type InputReplayFrame =
  | { a: FighterInput; b: FighterInput; n: number }
  | { inputs: FighterInput[]; n: number };

export const EMPTY_REPLAY_INPUT: FighterInput = {
  left: false, right: false, jump: false, attack: false, down: false,
  shield: false, up: false, special: false, grab: false, taunt: false,
};

/** N-REPLAY-ONL2-2: 記録 JSON の形を検証する (ファイル読み込み・共有取得用)。
 * 壊れた JSON はここで落とす。v1 (config 無し) も通す。 */
export function isValidInputReplayData(data: unknown): data is InputReplayData {
  if (!data || typeof data !== "object") return false;
  const d = data as Partial<InputReplayData>;
  if (typeof d.stageId !== "string" || !d.stageId) return false;
  if (!Array.isArray(d.players) || d.players.length < 2 || d.players.length > 8) return false;
  if (!Array.isArray(d.frames) || d.frames.length === 0) return false;
  for (const p of d.players) {
    if (!p || typeof p.name !== "string" || typeof p.charId !== "string") return false;
  }
  for (const f of d.frames) {
    if (!f || typeof f !== "object" || typeof (f as { n?: unknown }).n !== "number") return false;
  }
  return true;
}

/** N-REPLAY-ONL2-2: v1 JSON (config 無し) を v2 形に補う。設定は既定値で
 * 補い、matchSeed は設定から決定的に導出される (createMatch が同じ導出を
 * するため、名前・キャラ・ストック・制限時間が合えば同じシードになる)。
 * ステージ形式は v1 には無いので "random" (= 変形なし) とする。 */
export function normalizeInputReplayData(data: InputReplayData, meta?: { stageId?: string; chars?: { slot: number; charId: CharacterId; name: string }[] }): InputReplayData {
  const rawPlayers = data.players.length > 0 ? data.players : (meta?.chars ?? []).map((c) => ({ name: c.name, charId: c.charId }));
  // O-NEW109: プレイヤー別操作設定を許可値へ寄せる (不正値は落として
  // state 側フォールバックにする)。
  // O-NEW201: isCpu / cpuLevel も許可値へ寄せて保持する (CPU代打の
  // 表示・群衆除外が元試合と一致するように。旧リプレイは無し =
  // 人間扱いのまま)。cpuLevel はエンジンが保持しないため JSON の
  // 往復で消えないようここで残す。
  const players = rawPlayers.map((p) => {
    const raw = p as { team?: unknown; isCpu?: unknown; cpuLevel?: unknown; ctl?: { tapJump?: unknown; stickSensitivity?: unknown; abSmash?: unknown } };
    const out: InputReplayData["players"][number] = { name: p.name, charId: p.charId };
    if (typeof raw.team === "number" && Number.isInteger(raw.team)) out.team = raw.team;
    if (typeof raw.isCpu === "boolean") out.isCpu = raw.isCpu;
    if (typeof raw.cpuLevel === "number" && Number.isInteger(raw.cpuLevel) && raw.cpuLevel >= 1 && raw.cpuLevel <= 9) out.cpuLevel = raw.cpuLevel;
    const ctl = raw.ctl;
    if (ctl && typeof ctl === "object") {
      const clean: { tapJump?: boolean; stickSensitivity?: number; abSmash?: boolean } = {};
      if (typeof ctl.tapJump === "boolean") clean.tapJump = ctl.tapJump;
      if (ctl.stickSensitivity === 0.5 || ctl.stickSensitivity === 1 || ctl.stickSensitivity === 1.5) clean.stickSensitivity = ctl.stickSensitivity;
      if (typeof ctl.abSmash === "boolean") clean.abSmash = ctl.abSmash;
      out.ctl = clean;
    }
    return out;
  });
  return {
    version: data.version ?? "online-input-v1",
    matchId: data.matchId ?? "",
    stageId: data.stageId || meta?.stageId || "battlefield",
    stageForm: data.stageForm,
    players,
    stocks: typeof data.stocks === "number" ? data.stocks : 3,
    timeLimit: typeof data.timeLimit === "number" ? data.timeLimit : 0,
    // O-NEW201: タイム戦・ハンデ・アンダードッグを復元する。項目が
    // 無い旧リプレイは従来通りストック戦・ハンデなし・ブーストなし。
    // ハンデは人数分に揃えて 0〜300 の整数へ寄せる (エンジン側でも
    // 丸めるが、JSON 往復で形が安定するようここでも揃える)。
    timeBattle: data.timeBattle === true,
    handicaps: players.map((_, i) => {
      const h = Array.isArray(data.handicaps) ? data.handicaps[i] : undefined;
      return typeof h === "number" && Number.isFinite(h) ? Math.max(0, Math.min(300, Math.floor(h))) : 0;
    }),
    underdogBoost: data.underdogBoost === true,
    staminaHp: typeof data.staminaHp === "number" ? data.staminaHp : 0,
    fsMeterOn: data.fsMeterOn === true,
    itemsOn: data.itemsOn === true,
    teamMode: data.teamMode === true,
    teamAttack: data.teamAttack === true,
    launchRate: typeof data.launchRate === "number" ? data.launchRate : 1,
    hazardsOn: data.hazardsOn !== false,
    tapJump: data.tapJump !== false,
    stickSensitivity: data.stickSensitivity === 0.5 || data.stickSensitivity === 1.5 ? data.stickSensitivity : 1,
    abSmash: data.abSmash === true,
    matchSeed: typeof data.matchSeed === "number" ? data.matchSeed : 0,
    colors: data.colors,
    total: typeof data.total === "number" ? data.total : data.frames.length,
    truncated: data.truncated === true,
    frames: data.frames,
  };
}

/** N-REPLAY-ONL2-2: 試合の総ティック数 (記録フレームの n の合計)。 */
export function totalReplayTicks(data: InputReplayData): number {
  return data.frames.reduce((s, f) => s + (typeof f.n === "number" ? f.n : 0), 0);
}

/** N-REPLAY-ONL2-2: 1 フレーム分の入力をスロット順の配列にする。
 * 2人形式は [a, b]、3人以上は inputs をそのまま (不足分は無入力)。 */
export function frameInputs(frame: InputReplayFrame, playerCount: number): FighterInput[] {
  if ("inputs" in frame && Array.isArray(frame.inputs)) {
    const out: FighterInput[] = [];
    for (let i = 0; i < playerCount; i++) out.push(frame.inputs[i] ?? EMPTY_REPLAY_INPUT);
    return out;
  }
  const f = frame as { a?: FighterInput; b?: FighterInput };
  const out: FighterInput[] = [];
  for (let i = 0; i < playerCount; i++) out.push(i === 0 ? (f.a ?? EMPTY_REPLAY_INPUT) : i === 1 ? (f.b ?? EMPTY_REPLAY_INPUT) : EMPTY_REPLAY_INPUT);
  return out;
}

// N-REPLAY-ONL2-2: ステージ形式を再生用の試合状態へ適用する
// (サーバーの fighterApplyStageForm と同じ変換。クライアント側に
// engine の関数が無いためここで再現する)。
function applyReplayStageForm(state: MatchState, stageId: string, form: string | undefined): void {
  if (!form || form === "random") return;
  const stage = getStage(stageId);
  if (!stage || !Array.isArray(stage.platforms) || stage.platforms.length === 0) return;
  let plats: typeof stage.platforms | null = null;
  if (form === "nogimmick") {
    plats = stage.platforms.map((p) => { const q = { ...p }; delete (q as { move?: unknown }).move; return q; });
  } else if (form === "omega") {
    const main = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
    plats = [{ ...main }];
  } else if (form === "battlefield") {
    const main = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
    const topY = main.y - 250;
    const sideY = main.y - 130;
    plats = [
      { ...main },
      { x: main.x + 85, y: sideY, w: 230, h: 18, oneWay: true },
      { x: main.x + main.w - 315, y: sideY, w: 230, h: 18, oneWay: true },
      { x: main.x + (main.w - 230) / 2, y: topY, w: 230, h: 18, oneWay: true },
    ];
  } else if (form === "smallbattle") {
    const sb = getStage("smallbattle");
    plats = (sb && Array.isArray(sb.platforms) ? sb.platforms : stage.platforms).map((p) => ({ ...p }));
  } else {
    return;
  }
  state.platforms = plats.map((p) => ({ ...p }));
  state.basePlatforms = plats.map((p) => ({ ...p }));
}

/** N-REPLAY-ONL2-2: 記録と同じ設定の試合状態を作る。2人以下は p1/p2 形式、
 * 3人以上は players 形式 (createMatch と同じ分岐)。matchSeed が 0 の
 * ときは createMatch に任せて設定から導出させる (v1 の互換)。 */
export function buildInputReplayState(data: InputReplayData): MatchState {
  const base = {
    stageId: data.stageId,
    stocks: data.stocks,
    timeLimit: data.timeLimit,
    // O-NEW201: タイム戦・ハンデ・アンダードッグを元試合通りに復元する
    // (normalize 前の生データが直接渡されても壊れないよう、ここでも
    // 真偽・配列を確かめる。旧リプレイは全て既定値になる)。
    timeBattle: data.timeBattle === true,
    handicaps: Array.isArray(data.handicaps) ? data.handicaps : undefined,
    underdogBoost: data.underdogBoost === true,
    staminaHp: data.staminaHp,
    fsMeterOn: data.fsMeterOn,
    itemsOn: data.itemsOn,
    teamMode: data.teamMode,
    teamAttack: data.teamAttack,
    launchRate: data.launchRate,
    hazardsOn: data.hazardsOn,
    tapJump: data.tapJump,
    stickSensitivity: data.stickSensitivity,
    abSmash: data.abSmash === true,
    ...(data.matchSeed ? { matchSeed: data.matchSeed } : {}),
  };
  let state: MatchState;
  if (data.players.length >= 3) {
    state = createMatch({
      ...base,
      players: data.players.map((p) => ({ name: p.name, charId: p.charId, isCpu: p.isCpu, cpuLevel: p.cpuLevel, team: p.team ?? -1, ...(p.ctl ?? {}) })),
    });
  } else {
    const p1 = data.players[0];
    const p2 = data.players[1];
    state = createMatch({
      ...base,
      p1Name: p1?.name ?? "プレイヤー1",
      p2Name: p2?.name ?? "プレイヤー2",
      p1Char: p1?.charId ?? "mario",
      p2Char: p2?.charId ?? "link",
      p1Ctl: p1?.ctl,
      p2Ctl: p2?.ctl,
      // O-NEW201: 2人経路でも CPU フラグを復元する (3人以上は
      // players[].isCpu で渡し済み。cpuLevel はエンジンが保持しない
      // ため、ここでは渡す先が無い)。
      p1Cpu: p1?.isCpu === true,
      p2Cpu: p2?.isCpu === true,
    });
  }
  applyReplayStageForm(state, data.stageId, data.stageForm);
  return state;
}

/** N-REPLAY-ONL2-2: 入力リプレイの再生状態。 */
export type InputReplayPlayer = {
  data: InputReplayData;
  state: MatchState;
  frameIdx: number;
  ticksInFrame: number;
  tick: number;
  totalTicks: number;
  /** シーク・1F戻る用のチェックポイント (600ティックごと)。 */
  checkpoints: { tick: number; state: MatchState }[];
};

/** N-REPLAY-ONL2-2: 再生プレイヤーを作る (開始時の状態)。 */
export function createInputReplayPlayer(data: InputReplayData): InputReplayPlayer {
  const state = buildInputReplayState(data);
  return {
    data,
    state,
    frameIdx: 0,
    ticksInFrame: 0,
    tick: 0,
    totalTicks: totalReplayTicks(data),
    checkpoints: [{ tick: 0, state: structuredClone(state) }],
  };
}

// N-REPLAY-ONL2-2: 1ティック進める。slowmoT がある間は stepMatch が dt を
// 0.35 倍するため、dt を 1/0.35 倍してティック数を合わせる
// (FighterOnline.tsx の stepReplayFrame と同じ手法。決着 KO 時の slowmo
// も同じティック数だけ進む)。戻り値は進んだティック数 (0/1)。
export function advanceInputReplayTick(player: InputReplayPlayer): number {
  const { data, state } = player;
  if (player.tick >= player.totalTicks || state.over) return 0;
  const frame = data.frames[player.frameIdx];
  if (!frame) return 0;
  const inputs = frameInputs(frame, state.fighters.length);
  const scale = state.slowmoT > 0 ? 0.35 : 1;
  const stepped = stepMatch(state, (1 * 1000) / 120 / scale, inputs, 1);
  if (stepped <= 0) return 0;
  player.ticksInFrame += stepped;
  player.tick += stepped;
  if (player.ticksInFrame >= (frame.n ?? 0)) {
    player.frameIdx += 1;
    player.ticksInFrame = 0;
  }
  // チェックポイント (600ティックごと。シーク・1F戻る用)。
  if (player.tick % 600 === 0) {
    try {
      player.checkpoints.push({ tick: player.tick, state: structuredClone(state) });
      if (player.checkpoints.length > 60) player.checkpoints.shift();
    } catch { /* クローン失敗時はチェックポイント無しで続ける */ }
  }
  return stepped;
}

/** N-REPLAY-ONL2-2: 指定ティックまで進める (最大で ticks 分)。戻り値は進んだティック数。 */
export function advanceInputReplay(player: InputReplayPlayer, ticks: number): number {
  let advanced = 0;
  for (let i = 0; i < ticks; i++) {
    if (advanceInputReplayTick(player) <= 0) break;
    advanced += 1;
  }
  return advanced;
}

/** N-REPLAY-ONL2-2: 指定ティックへシークする (後ろへは直前の
 * チェックポイントから再現し直す。600ティック以内の再計算で済む)。 */
export function seekInputReplay(player: InputReplayPlayer, targetTick: number): void {
  const target = Math.max(0, Math.min(player.totalTicks, Math.floor(targetTick)));
  if (target === player.tick) return;
  if (target > player.tick) {
    advanceInputReplay(player, target - player.tick);
    return;
  }
  // 後ろへ: 直前のチェックポイントを探す。
  let cp = player.checkpoints[0];
  for (const c of player.checkpoints) {
    if (c.tick <= target) cp = c;
    else break;
  }
  let restored: MatchState;
  try {
    restored = structuredClone(cp.state);
  } catch {
    // クローンできない場合は最初から作り直す。
    restored = buildInputReplayState(player.data);
    cp = { tick: 0, state: restored };
  }
  player.state = restored;
  player.tick = cp.tick;
  // フレーム位置を tick から再計算する。
  player.frameIdx = 0;
  player.ticksInFrame = 0;
  let acc = 0;
  for (let i = 0; i < player.data.frames.length; i++) {
    const n = player.data.frames[i].n ?? 0;
    if (acc + n > cp.tick) {
      player.frameIdx = i;
      player.ticksInFrame = cp.tick - acc;
      break;
    }
    acc += n;
    player.frameIdx = i + 1;
  }
  // チェックポイントより後のものは捨てる (作り直した状態と整合させる)。
  // cp 自体のチェックポイントは残っている (作成時のクローンのため、復元した
  // ライブ状態とは別オブジェクトで安全)。ここで restored と同じ参照を
  // 追加してはいけない (進むたびに書き換わってしまう)。
  player.checkpoints = player.checkpoints.filter((c) => c.tick <= cp.tick);
  advanceInputReplay(player, target - player.tick);
}

// ---------------------------------------------------------------------------
// N-2306-NEW6: リプレイ再生中のカメラ (ズーム・パン)。本家はリプレイ再生
// 中にカメラを動かせる (ズーム・パン)。対戦中の自動カメラの上から
// 重ねる倍率・平行移動で、描画側 (FighterOnline.tsx の render) が
// phase === "input-replay" のときだけ適用する。純粋ロジックのため
// プローブから直接呼べる (React 非依存)。
// ---------------------------------------------------------------------------

/** N-2306-NEW6: リプレイカメラの状態。zoom = 自動カメラへの倍率
 * (1 = そのまま)。panX/panY = ステージ座標での平行移動 (px)。 */
export type ReplayCamera = {
  zoom: number;
  panX: number;
  panY: number;
};

/** N-2306-NEW6: リプレイカメラの倍率の範囲 (0.5〜2.5 倍)。
 * 本家のリプレイカメラは広く引くことも寄ることもできるため、
 * 自動カメラの上限 (2.4) を超えない範囲で広めに取る。 */
export const REPLAY_CAMERA_ZOOM_MIN = 0.5;
export const REPLAY_CAMERA_ZOOM_MAX = 2.5;
/** N-2306-NEW6: リプレイカメラのパンの範囲 (±600px。終点の横幅 860px
 * の約 70% で、ステージ全体を見渡せる)。 */
export const REPLAY_CAMERA_PAN_MAX = 600;
/** N-2306-NEW6: リプレイカメラの1回あたりの操作量 (ボタン用)。 */
export const REPLAY_CAMERA_ZOOM_STEP = 0.25;
export const REPLAY_CAMERA_PAN_STEP = 60;

/** N-2306-NEW6: リプレイカメラの初期状態 (ズーム 1 倍・パンなし)。 */
export function createReplayCamera(): ReplayCamera {
  return { zoom: 1, panX: 0, panY: 0 };
}

/** N-2306-NEW6: リプレイカメラを範囲内に収める (ズーム 0.5〜2.5・
 * パン ±600px)。範囲外の値は端に寄せる。 */
export function clampReplayCamera(cam: ReplayCamera): ReplayCamera {
  return {
    zoom: Math.min(REPLAY_CAMERA_ZOOM_MAX, Math.max(REPLAY_CAMERA_ZOOM_MIN, cam.zoom || 1)),
    panX: Math.min(REPLAY_CAMERA_PAN_MAX, Math.max(-REPLAY_CAMERA_PAN_MAX, cam.panX || 0)),
    panY: Math.min(REPLAY_CAMERA_PAN_MAX, Math.max(-REPLAY_CAMERA_PAN_MAX, cam.panY || 0)),
  };
}

/** N-2306-NEW6: リプレイカメラのズームを変える (factor > 1 で寄る)。
 * 変化後の値は clampReplayCamera で範囲内に収める。 */
export function zoomReplayCamera(cam: ReplayCamera, factor: number): ReplayCamera {
  return clampReplayCamera({ ...cam, zoom: cam.zoom * factor });
}

/** N-2306-NEW6: リプレイカメラをパンする (dx/dy はステージ座標の px)。
 * 変化後の値は clampReplayCamera で範囲内に収める。 */
export function panReplayCamera(cam: ReplayCamera, dx: number, dy: number): ReplayCamera {
  return clampReplayCamera({ ...cam, panX: cam.panX + dx, panY: cam.panY + dy });
}

/** N-2306-NEW6: リプレイカメラを初期状態に戻す。 */
export function resetReplayCamera(): ReplayCamera {
  return createReplayCamera();
}
