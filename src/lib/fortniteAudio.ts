// フォートナイト（3Dバトルロイヤル）の効果音。
// WebAudio API のシンセサイズのみ。音声ファイル・外部音源は使わない。
// 全体音量はマスターゲイン 0.5 に抑え、各音は短くして連射時の重なりでも破綻しない設計。
// initAudio() はユーザー操作（クリック・キー入力）のタイミングで呼ぶこと
// （ブラウザの自動再生制限対策）。AudioContext 未生成時の playSound は無音で無視する。

import type { FighterState, GameState, SoundName } from "./fortniteTypes";

const MUTE_KEY = "xcord:fortnite-muted";
const MASTER_VOLUME = 0.5;

/** 音量（0..1。マスター／音楽／効果音。fortniteSettings.ts と同期する）。 */
export interface FortniteVolumes {
  master: number;
  music: number;
  sfx: number;
}

const DEFAULT_VOLUMES: FortniteVolumes = { master: 1, music: 0.8, sfx: 1 };

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
/** 音楽バス（ロビーBGM・エモート音楽）。master の下にぶら下がる。 */
let musicBus: GainNode | null = null;
/** 効果音バス（playSound の全音・風ループ・足音）。master の下にぶら下がる。 */
let sfxBus: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;
let muted = false;
let volumes: FortniteVolumes = { ...DEFAULT_VOLUMES };

/** 各バスのゲインを volumes / muted から計算し直す。 */
function refreshGains(): void {
  if (!ctx || !master || !musicBus || !sfxBus) return;
  const t = ctx.currentTime;
  master.gain.setTargetAtTime(muted ? 0 : MASTER_VOLUME * volumes.master, t, 0.01);
  musicBus.gain.setTargetAtTime(volumes.music, t, 0.01);
  sfxBus.gain.setTargetAtTime(volumes.sfx, t, 0.01);
}

/** 音量設定を反映する（設定画面のスライダーから呼ぶ）。 */
export function setVolumes(v: Partial<FortniteVolumes>): void {
  const clamp01 = (n: number): number =>
    Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 1;
  volumes = {
    master: v.master !== undefined ? clamp01(v.master) : volumes.master,
    music: v.music !== undefined ? clamp01(v.music) : volumes.music,
    sfx: v.sfx !== undefined ? clamp01(v.sfx) : volumes.sfx,
  };
  refreshGains();
}

export function getVolumes(): FortniteVolumes {
  return { ...volumes };
}

/**
 * 3Dオーディオ用の音量・パン計算（純粋関数・テスト可能）。
 * source が listener から maxDist 以上離れていたら無音（volume 0）。
 * pan は listener の向き（yaw）に対する source の左右位置（-1..1）。
 * yaw は fortniteEngine と同じ定義（forward = (-sin yaw, -cos yaw)）。
 */
export function spatialParams(
  source: { x: number; z: number },
  listener: { x: number; z: number },
  yaw: number,
  maxDist = 120,
): { volume: number; pan: number } {
  const dx = source.x - listener.x;
  const dz = source.z - listener.z;
  const dist = Math.hypot(dx, dz);
  if (dist >= maxDist) return { volume: 0, pan: 0 };
  const volume = 1 - dist / maxDist;
  // 右方向はローカル +X を yaw 回転させたもの：(cos yaw, -sin yaw)。
  // yaw=0（forward=-Z）のとき右は +X になる。
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  const pan =
    dist < 0.001 ? 0 : Math.max(-1, Math.min(1, (dx * rx + dz * rz) / dist));
  return { volume, pan };
}

// ---- 足音の床素材（2026-11-25 Team C・1902 #5） ----
// 本家は木・石・鉄・土で足音が変わる。床材 → 足音 SoundName の対応は
// 純粋関数にしてプローブ可能にする。レンガ（brick）は石の音で鳴らす。
export type FootstepSurface = "wood" | "stone" | "metal" | "dirt";

export function footstepSoundForSurface(surface: FootstepSurface): SoundName {
  switch (surface) {
    case "wood":
      return "footstep-wood";
    case "stone":
      return "footstep-stone";
    case "metal":
      return "footstep-metal";
    case "dirt":
      return "footstep-dirt";
  }
}

/** 建築素材（BuildMaterial）→ 足音の床素材。レンガは石扱い。 */
export function footstepSurfaceForMaterial(
  material: "wood" | "brick" | "metal",
): FootstepSurface {
  if (material === "brick") return "stone";
  return material;
}

/**
 * 味方ボットの足音の音量倍率（1502 #3・公式V.1.10
 * 「Teammate footsteps now sound quieter than enemies」）。
 * 味方は敵の半分（0.5倍）。ソロでは isTeammate が常に false のため
 * 倍率は常に 1 で挙動は変わらない。上下階の倍率・距離減衰とは別に掛ける。
 */
export const TEAMMATE_FOOTSTEP_VOLUME_MULT = 0.5;

/** 足音の音量倍率：味方ボットなら 0.5倍、敵（・プレイヤー）なら 1倍。 */
export function footstepVolumeMult(isTeammate: boolean): number {
  return isTeammate ? TEAMMATE_FOOTSTEP_VOLUME_MULT : 1;
}

/**
 * ファイターの足元の床素材（1902 #5。純粋関数・テスト可能）。
 * 優先順位：(1) 同じ4mセルにある床・屋根ピースの素材（足元±2.5m以内）
 * (2) 建物の敷地内なら石 (3) それ以外は土・草。
 */
export function footstepSurfaceAt(state: GameState, f: FighterState): FootstepSurface {
  const gx = Math.floor(f.pos.x / 4);
  const gz = Math.floor(f.pos.z / 4);
  let best: { topY: number; material: "wood" | "brick" | "metal" } | null = null;
  for (const piece of state.pieces) {
    if (piece.gx !== gx || piece.gz !== gz) continue;
    if (piece.type !== "floor" && piece.type !== "roof") continue;
    const topY =
      state.world.heightAt(piece.gx * 4, piece.gz * 4) + piece.level * 4 + 2;
    if (!best || Math.abs(f.pos.y - topY) < Math.abs(f.pos.y - best.topY)) {
      best = { topY, material: piece.material };
    }
  }
  if (best && Math.abs(f.pos.y - best.topY) <= 2.5) {
    return footstepSurfaceForMaterial(best.material);
  }
  for (const b of state.world.buildings) {
    if (
      Math.abs(f.pos.x - b.x) <= b.w / 2 + 1 &&
      Math.abs(f.pos.z - b.z) <= b.d / 2 + 1
    ) {
      return "stone";
    }
  }
  return "dirt";
}

// ---- 音の可視化（2026-11-25 Team C・1902 #9） ----
// 本家の Visualize Sound Effects と同じく、足音・銃声・宝箱・ストーム警告を
// HUD の方向アイコンに変換する。対象外の音は null（表示しない）。

/** 可視化アイコンの種類（HUD が絵文字に変換する）。 */
export type VisualSoundKind = "footstep" | "gunshot" | "chest" | "storm";

/** SoundName → 可視化アイコンの種類。対象外なら null。 */
export function visualKindForSound(name: SoundName): VisualSoundKind | null {
  if (
    name === "footstep" ||
    name === "footstep-wood" ||
    name === "footstep-stone" ||
    name === "footstep-metal" ||
    name === "footstep-dirt"
  ) {
    return "footstep";
  }
  if (
    name === "shot-ar" ||
    name === "shot-shotgun" ||
    name === "shot-smg" ||
    name === "shot-sniper" ||
    name === "shot-pistol"
  ) {
    return "gunshot";
  }
  if (name === "chest" || name === "chest-hum") return "chest";
  if (name === "storm-warning") return "storm";
  return null;
}

/**
 * 音源の方向（度。純粋関数・テスト可能）。
 * 0 = 正面、+90 = 右、-90 = 左、±180 = 背面。yaw はエンジンと同じ定義。
 */
export function visualBearing(
  source: { x: number; z: number },
  listener: { x: number; z: number },
  yaw: number,
): number {
  const dx = source.x - listener.x;
  const dz = source.z - listener.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 0.001) return 0;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  const fwd = (dx * fx + dz * fz) / dist;
  const right = (dx * rx + dz * rz) / dist;
  return (Math.atan2(right, fwd) * 180) / Math.PI;
}

// SSR 安全に初期ミュート状態を読む。
try {
  muted =
    typeof window !== "undefined" &&
    window.localStorage.getItem(MUTE_KEY) === "true";
} catch {
  muted = false;
}

function getNoiseBuffer(): AudioBuffer | null {
  if (!ctx) return null;
  if (!noiseBuf) {
    const len = Math.floor(ctx.sampleRate * 1);
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  }
  return noiseBuf;
}

/** 短いトーン（エンベロープ付き）。slideTo 指定時は周波数をスライドさせる。dest 省略時は効果音バス。 */
function tone(
  freq: number,
  dur: number,
  type: OscillatorType,
  vol: number,
  when = 0,
  slideTo?: number,
  dest?: AudioNode | null,
): void {
  if (!ctx || !master) return;
  const out = dest ?? activeOut ?? sfxBus ?? master;
  const t0 = ctx.currentTime + when;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(1, freq), t0);
  if (slideTo !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), t0 + dur);
  }
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0001, vol), t0 + 0.005);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g);
  g.connect(out);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

/** ノイズバースト（フィルタ付き）。lowpass で低域強調、highpass で風・シャリ感。dest 省略時は効果音バス。 */
function noise(
  dur: number,
  vol: number,
  filterType: BiquadFilterType,
  filterFreq: number,
  when = 0,
  q = 1,
  dest?: AudioNode | null,
): void {
  if (!ctx || !master) return;
  const buf = getNoiseBuffer();
  if (!buf) return;
  const out = dest ?? activeOut ?? sfxBus ?? master;
  const t0 = ctx.currentTime + when;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.setValueAtTime(filterFreq, t0);
  filter.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0001, vol), t0 + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filter);
  filter.connect(g);
  g.connect(out);
  src.start(t0);
  src.stop(t0 + dur + 0.05);
}

/** クリック系の短い高音（UI・リロードのカチッ音）。 */
function clickAt(freq: number, vol: number, when = 0, dest?: AudioNode | null): void {
  tone(freq, 0.05, "square", vol, when, undefined, dest);
  noise(0.03, vol * 0.6, "highpass", 3000, when, 1, dest);
}

/**
 * ユーザー操作のタイミングで AudioContext を生成・再開する。
 * ブラウザの自動再生制限対策のため、ゲーム開始時のクリック等から呼ぶこと。
 */
export function initAudio(): void {
  try {
    if (typeof window === "undefined") return;
    if (!ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : MASTER_VOLUME * volumes.master;
      master.connect(ctx.destination);
      musicBus = ctx.createGain();
      musicBus.gain.value = volumes.music;
      musicBus.connect(master);
      sfxBus = ctx.createGain();
      sfxBus.gain.value = volumes.sfx;
      sfxBus.connect(master);
    }
    if (ctx.state === "suspended") {
      void ctx.resume();
    }
  } catch {
    // 音声が使えない環境では無音で続行する。
    ctx = null;
    master = null;
  }
}

/** ミュート切替。localStorage `xcord:fortnite-muted` に保存する。 */
export function setMuted(m: boolean): void {
  muted = m;
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(MUTE_KEY, m ? "true" : "false");
    }
  } catch {
    // 保存できなくてもミュート状態自体は反映する。
  }
  if (master && ctx) {
    refreshGains();
  }
}

// ---- ロビー BGM（2026-11-25 ロビー・コスメ班） ----
// 新規の音源ファイルは作らない。上の tone() だけを使った WebAudio シンセの
// 軽いループ（コード進行のパッド＋シンプルなメロディ）。ロビー表示中のみ
// 再生し、試合開始時（ロビーのアンマウント時）に stopLobbyBgm() で止める。
// ミュート連動：BGM は master ゲインを通るため、setMuted(true) / Mキーで
// 効果音と一緒に無音になる。設定は localStorage に保存する。

const BGM_KEY = "xcord:fortnite-bgm-enabled";
const BGM_TRACK_KEY = "xcord:fortnite-bgm-track";
/** 1小節の長さ（秒）。4小節で 1ループ（16秒）。 */
export const LOBBY_BGM_BAR_SECONDS = 4;

/** ロビーBGMの入手経路（1902 #2）。本家は Default だけが初期解放で、
 * 他の曲はバトルパス／ショップ／クエストなどから入手する。
 * 旧コメントの「全トラック無料・初期解放（本家と同じ）」は誤りのため修正。 */
export type LobbyBgmSource =
  | { kind: "default" }
  | { kind: "battlepass"; rewardId: string }
  | { kind: "shop"; price: number }
  | { kind: "quest"; questId: string; questLabel: string };

/** ロビーBGMのトラック定義（コード進行＋メロディ＋入手経路）。
 * Default だけ初期解放。他はバトルパス報酬・ショップ（Vコイン）・
 * クエスト達成で入手する。曲自体は自作シンセループのバリエーション。 */
export interface LobbyBgmTrack {
  id: string;
  name: string;
  description: string;
  /** 入手経路。ロッカー・ロビーで「どうやって手に入るか」を表示する。 */
  source: LobbyBgmSource;
  /** 4小節分のコード（各小節のパッド音＝3音の周波数 Hz）。 */
  chords: readonly (readonly number[])[];
  /** 4小節分のメロディ（各小節 8分音符×8）。 */
  melody: readonly (readonly number[])[];
}

export const LOBBY_BGM_TRACKS: readonly LobbyBgmTrack[] = [
  {
    id: "default",
    name: "デフォルト",
    description: "Am–F–C–G の明るいループ。ロビーの定番曲。",
    source: { kind: "default" },
    chords: [
      [110.0, 130.81, 164.81], // Am
      [87.31, 110.0, 130.81], // F
      [130.81, 164.81, 196.0], // C
      [98.0, 123.47, 146.83], // G
    ],
    melody: [
      [440.0, 523.25, 659.25, 523.25, 587.33, 659.25, 523.25, 440.0],
      [349.23, 440.0, 523.25, 440.0, 392.0, 440.0, 349.23, 329.63],
      [523.25, 659.25, 783.99, 659.25, 587.33, 523.25, 440.0, 392.0],
      [392.0, 440.0, 523.25, 587.33, 659.25, 587.33, 523.25, 440.0],
    ],
  },
  {
    id: "sunset",
    name: "サンセット",
    description: "C–G–Am–F のゆったりした夕方のループ。",
    source: { kind: "shop", price: 300 },
    chords: [
      [130.81, 164.81, 196.0], // C
      [98.0, 123.47, 146.83], // G
      [110.0, 130.81, 164.81], // Am
      [87.31, 110.0, 130.81], // F
    ],
    melody: [
      [523.25, 587.33, 659.25, 587.33, 523.25, 440.0, 392.0, 440.0],
      [392.0, 440.0, 523.25, 587.33, 659.25, 587.33, 523.25, 392.0],
      [440.0, 523.25, 659.25, 523.25, 440.0, 392.0, 329.63, 392.0],
      [349.23, 392.0, 440.0, 523.25, 440.0, 392.0, 349.23, 329.63],
    ],
  },
  {
    id: "night-drive",
    name: "ナイトドライブ",
    description: "Dm–Bb–F–C の少し切ない夜のループ。",
    source: { kind: "shop", price: 500 },
    chords: [
      [146.83, 174.61, 220.0], // Dm
      [116.54, 146.83, 174.61], // Bb
      [87.31, 110.0, 130.81], // F
      [130.81, 164.81, 196.0], // C
    ],
    melody: [
      [587.33, 698.46, 880.0, 698.46, 587.33, 523.25, 440.0, 523.25],
      [466.16, 587.33, 698.46, 587.33, 466.16, 440.0, 392.0, 440.0],
      [349.23, 440.0, 523.25, 659.25, 523.25, 440.0, 392.0, 349.23],
      [392.0, 523.25, 659.25, 587.33, 523.25, 440.0, 392.0, 329.63],
    ],
  },
  // ---- 1902 #2 で追加（自作ループのバリエーション。実曲の取得はしない） ----
  {
    id: "morning-glow",
    name: "モーニンググロー",
    description: "C–Am–F–G の朝の光のような爽やかなループ。",
    source: { kind: "shop", price: 500 },
    chords: [
      [130.81, 164.81, 196.0], // C
      [110.0, 130.81, 164.81], // Am
      [87.31, 110.0, 130.81], // F
      [98.0, 123.47, 146.83], // G
    ],
    melody: [
      [659.25, 783.99, 880.0, 783.99, 659.25, 587.33, 523.25, 587.33],
      [523.25, 659.25, 783.99, 659.25, 523.25, 440.0, 392.0, 440.0],
      [440.0, 523.25, 659.25, 783.99, 659.25, 523.25, 440.0, 392.0],
      [392.0, 440.0, 523.25, 587.33, 659.25, 587.33, 523.25, 440.0],
    ],
  },
  {
    id: "neon-city",
    name: "ネオンシティ",
    description: "Am–G–F–E の都会の夜を駆ける速めのループ。",
    source: { kind: "shop", price: 800 },
    chords: [
      [110.0, 130.81, 164.81], // Am
      [98.0, 123.47, 146.83], // G
      [87.31, 110.0, 130.81], // F
      [82.41, 103.83, 123.47], // E
    ],
    melody: [
      [440.0, 440.0, 523.25, 587.33, 659.25, 587.33, 523.25, 440.0],
      [392.0, 392.0, 440.0, 523.25, 587.33, 523.25, 440.0, 392.0],
      [349.23, 349.23, 392.0, 440.0, 523.25, 440.0, 392.0, 349.23],
      [329.63, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 880.0],
    ],
  },
  {
    id: "victory-march",
    name: "ビクトリーマーチ",
    description: "C–G–Am–F の行進曲風の堂々としたループ。",
    source: { kind: "battlepass", rewardId: "bonus-9" },
    chords: [
      [130.81, 164.81, 196.0], // C
      [98.0, 123.47, 146.83], // G
      [110.0, 130.81, 164.81], // Am
      [87.31, 110.0, 130.81], // F
    ],
    melody: [
      [523.25, 523.25, 659.25, 659.25, 783.99, 659.25, 523.25, 523.25],
      [392.0, 392.0, 523.25, 523.25, 587.33, 523.25, 440.0, 392.0],
      [440.0, 440.0, 523.25, 523.25, 659.25, 659.25, 783.99, 783.99],
      [659.25, 587.33, 523.25, 440.0, 392.0, 392.0, 440.0, 440.0],
    ],
  },
  {
    id: "starlight-waltz",
    name: "スターライトワルツ",
    description: "F–C–Dm–Bb の星空を思わせるゆったりしたループ。",
    source: { kind: "battlepass", rewardId: "bonus-10" },
    chords: [
      [87.31, 110.0, 130.81], // F
      [130.81, 164.81, 196.0], // C
      [146.83, 174.61, 220.0], // Dm
      [116.54, 146.83, 174.61], // Bb
    ],
    melody: [
      [698.46, 880.0, 698.46, 587.33, 523.25, 587.33, 698.46, 880.0],
      [783.99, 659.25, 523.25, 587.33, 659.25, 783.99, 880.0, 783.99],
      [698.46, 587.33, 523.25, 440.0, 523.25, 587.33, 698.46, 587.33],
      [466.16, 587.33, 698.46, 587.33, 523.25, 440.0, 392.0, 349.23],
    ],
  },
  {
    id: "hunter-groove",
    name: "ハンターグルーヴ",
    description: "Dm–F–C–G の狩りを思わせる軽快なループ。",
    source: {
      kind: "quest",
      questId: "daily-chain-hunter-3",
      questLabel: "デイリー連鎖「ハンターの試練」最終段階",
    },
    chords: [
      [146.83, 174.61, 220.0], // Dm
      [87.31, 110.0, 130.81], // F
      [130.81, 164.81, 196.0], // C
      [98.0, 123.47, 146.83], // G
    ],
    melody: [
      [587.33, 587.33, 698.46, 587.33, 523.25, 440.0, 523.25, 587.33],
      [440.0, 440.0, 523.25, 440.0, 392.0, 349.23, 392.0, 440.0],
      [523.25, 523.25, 659.25, 523.25, 440.0, 392.0, 440.0, 523.25],
      [392.0, 392.0, 440.0, 392.0, 349.23, 329.63, 349.23, 392.0],
    ],
  },
  {
    id: "legend-anthem",
    name: "レジェンドアンセム",
    description: "Em–C–G–D の伝説を思わせる荘厳なループ。",
    source: {
      kind: "quest",
      questId: "weekly-chain-legend-3",
      questLabel: "ウィークリー連鎖「レジェンドへの道」最終段階",
    },
    chords: [
      [82.41, 98.0, 123.47], // Em
      [130.81, 164.81, 196.0], // C
      [98.0, 123.47, 146.83], // G
      [73.42, 110.0, 146.83], // D
    ],
    melody: [
      [659.25, 783.99, 659.25, 523.25, 587.33, 659.25, 783.99, 880.0],
      [783.99, 659.25, 587.33, 523.25, 440.0, 523.25, 587.33, 659.25],
      [587.33, 659.25, 783.99, 659.25, 587.33, 523.25, 440.0, 392.0],
      [392.0, 523.25, 587.33, 659.25, 587.33, 523.25, 440.0, 329.63],
    ],
  },
];

/** コード進行 Am – F – C – G（各小節のパッド音＝3音の周波数 Hz）。既定トラックのもの。 */
export const LOBBY_BGM_CHORDS: readonly (readonly number[])[] =
  LOBBY_BGM_TRACKS[0].chords;
/** 各小節のメロディ（8分音符×8、Aマイナー・ペンタトニック）。既定トラックのもの。 */
const LOBBY_BGM_MELODY: readonly (readonly number[])[] =
  LOBBY_BGM_TRACKS[0].melody;

/** 装備中のロビーBGMトラック id（localStorage。未設定時は "default"）。 */
export function getLobbyBgmTrackId(): string {
  try {
    if (typeof window === "undefined") return "default";
    const raw = window.localStorage.getItem(BGM_TRACK_KEY);
    if (raw && LOBBY_BGM_TRACKS.some((t) => t.id === raw)) return raw;
    return "default";
  } catch {
    return "default";
  }
}

export function getLobbyBgmTrack(): LobbyBgmTrack {
  return (
    LOBBY_BGM_TRACKS.find((t) => t.id === getLobbyBgmTrackId()) ??
    LOBBY_BGM_TRACKS[0]
  );
}

// ---- ロビーBGMのアンロック（1902 #2） ----
// 本家は Default だけが初期解放で、他のロビー音楽はバトルパス／
// ショップ／クエストなどから入手する。xcord も同じにする。
// 保存先：localStorage `xcord:fortnite:bgm-owned`（所持トラック id の配列）。
// クエスト報酬の2曲は、クエスト側（fortniteQuests.ts・Team A担当）の
// 保存データ `xcord:fortnite:quests` の claimed 一覧から派生して解放する
// （こちら側からクエストファイルを触らずに済むよう、保存キーだけ読む）。
// 派生で解放されたら自分の所持リストにも書き込む（ラッチ）ため、
// デイリークエストの受取記録が翌日リセットされても曲は残る。

const BGM_OWNED_KEY = "xcord:fortnite:bgm-owned";
const QUESTS_SAVE_KEY = "xcord:fortnite:quests";

function loadOwnedBgmIds(): string[] {
  if (typeof window === "undefined") return ["default"];
  try {
    const raw = window.localStorage.getItem(BGM_OWNED_KEY);
    if (!raw) return ["default"];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return ["default"];
    const ids = parsed.filter(
      (id): id is string =>
        typeof id === "string" && LOBBY_BGM_TRACKS.some((t) => t.id === id),
    );
    if (!ids.includes("default")) ids.unshift("default");
    return ids;
  } catch {
    return ["default"];
  }
}

function saveOwnedBgmIds(ids: string[]): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(BGM_OWNED_KEY, JSON.stringify(ids));
    }
  } catch {
    // 保存できなくても所持状態自体はこの起動中は有効。
  }
}

/** クエストの受取済み id 一覧（クエスト保存データから読むだけ）。 */
export function getClaimedQuestIdsForBgm(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(QUESTS_SAVE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return [];
    const claimed = (parsed as { claimed?: unknown }).claimed;
    if (!Array.isArray(claimed)) return [];
    return claimed.filter((id): id is string => typeof id === "string");
  } catch {
    return [];
  }
}

/** 所持中のロビーBGMトラック id 一覧（トラック定義順）。 */
export function getOwnedLobbyBgmTrackIds(): string[] {
  const owned = new Set(loadOwnedBgmIds());
  owned.add("default");
  // 移行：アンロック制の導入前に装備していた曲は引き続き所持扱いにする
  // （旧仕様では全曲が初期解放だったため、装備中だった曲を取り上げない）。
  try {
    if (typeof window !== "undefined") {
      const equipped = window.localStorage.getItem(BGM_TRACK_KEY);
      if (equipped && LOBBY_BGM_TRACKS.some((t) => t.id === equipped)) {
        owned.add(equipped);
      }
    }
  } catch {
    // 読めなければ無視する。
  }
  // クエスト報酬の曲：受取済みなら解放して所持リストに書き込む（ラッチ）。
  const claimedQuests = getClaimedQuestIdsForBgm();
  let latched = false;
  for (const track of LOBBY_BGM_TRACKS) {
    if (
      track.source.kind === "quest" &&
      claimedQuests.includes(track.source.questId) &&
      !owned.has(track.id)
    ) {
      owned.add(track.id);
      latched = true;
    }
  }
  if (latched) saveOwnedBgmIds([...owned]);
  return LOBBY_BGM_TRACKS.filter((t) => owned.has(t.id)).map((t) => t.id);
}

/** ロビーBGMトラックを所持しているか。 */
export function isLobbyBgmTrackOwned(id: string): boolean {
  return getOwnedLobbyBgmTrackIds().includes(id);
}

/** ロビーBGMトラックを解放する（バトルパス・ショップ・クエストの付与側が呼ぶ）。
 * 存在しない id は false。既に所持している場合も true（付与の二重実行を防ぐ
 * ため、受け取り処理は「解放できた＝受け取れた」と扱う）。 */
export function unlockLobbyBgmTrack(id: string): boolean {
  if (!LOBBY_BGM_TRACKS.some((t) => t.id === id)) return false;
  const owned = new Set(getOwnedLobbyBgmTrackIds());
  if (owned.has(id)) return true;
  owned.add(id);
  saveOwnedBgmIds([...owned]);
  return true;
}

/** ロビーBGMトラックを所持から外す（取り消し・返品用）。Default は外せない。
 * 装備中だった場合は Default に戻す。存在しない id・未所持は false。 */
export function removeLobbyBgmTrack(id: string): boolean {
  if (id === "default" || !LOBBY_BGM_TRACKS.some((t) => t.id === id)) return false;
  const owned = getOwnedLobbyBgmTrackIds();
  if (!owned.includes(id)) return false;
  const next = owned.filter((x) => x !== id);
  saveOwnedBgmIds(next);
  try {
    if (typeof window !== "undefined" && getLobbyBgmTrackId() === id) {
      window.localStorage.setItem(BGM_TRACK_KEY, "default");
    }
  } catch {
    // 保存できなくても所持からの除外自体は有効。
  }
  return true;
}

/** トラックの入手経路の表示文（ロッカー・ロビーで「どうやって手に入るか」）。 */
export function getLobbyBgmUnlockLabel(track: LobbyBgmTrack): string {
  switch (track.source.kind) {
    case "default":
      return "初期解放（最初から使えます）";
    case "battlepass":
      return "バトルパス ボーナス報酬で入手";
    case "shop":
      return `ショップで ${track.source.price.toLocaleString("ja-JP")} Vコインで購入`;
    case "quest":
      return `クエスト「${track.source.questLabel}」の達成で入手`;
    default:
      return "";
  }
}

/** ショップで売るトラックの価格（ショップ経路以外は null）。 */
export function getLobbyBgmShopPrice(id: string): number | null {
  const track = LOBBY_BGM_TRACKS.find((t) => t.id === id);
  if (!track || track.source.kind !== "shop") return null;
  return track.source.price;
}

export function setLobbyBgmTrackId(id: string): boolean {
  if (!LOBBY_BGM_TRACKS.some((t) => t.id === id)) return false;
  // 未所持の曲は装備できない（アンロック制）。
  if (!isLobbyBgmTrackOwned(id)) return false;
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(BGM_TRACK_KEY, id);
    }
  } catch {
    // 保存できなくても装備自体は次回起動まで反映しない（BGMは次バーから読む）。
  }
  return true;
}

let bgmTimer: ReturnType<typeof setInterval> | null = null;
let bgmNextBarAt = 0;
let bgmBar = 0;

/** ロビー BGM のオン／オフ設定（localStorage。未設定時はオン＝本家と同じ）。 */
export function getLobbyBgmEnabled(): boolean {
  try {
    if (typeof window === "undefined") return true;
    const raw = window.localStorage.getItem(BGM_KEY);
    // 未設定（null）ならオン。明示的に "false" のときだけオフ。
    return raw !== "false";
  } catch {
    return true;
  }
}

export function setLobbyBgmEnabled(enabled: boolean): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(BGM_KEY, enabled ? "true" : "false");
    }
  } catch {
    // 保存できなくても再生状態自体は反映する。
  }
}

export function isLobbyBgmPlaying(): boolean {
  return bgmTimer !== null;
}

function scheduleBgmBar(barIndex: number, barStart: number): void {
  if (!ctx) return;
  const when = Math.max(0, barStart - ctx.currentTime);
  // トラックは小節ごとに読み直す（ロッカーでの変更を再生中に反映する）。
  const track = getLobbyBgmTrack();
  const chords = track.chords;
  const melody = track.melody;
  const chord = chords[barIndex % chords.length];
  const dest = musicBus ?? undefined;
  // パッド：コードの3音をゆっくり鳴らす（音量は控えめ）。
  for (const freq of chord) {
    tone(freq, LOBBY_BGM_BAR_SECONDS - 0.2, "triangle", 0.035, when, undefined, dest);
    tone(freq * 2, LOBBY_BGM_BAR_SECONDS - 0.2, "sine", 0.012, when, undefined, dest);
  }
  // ベース：ルート音を低く1音。
  tone(chord[0] / 2, LOBBY_BGM_BAR_SECONDS - 0.2, "sine", 0.05, when, undefined, dest);
  // メロディ：8分音符×8。
  const mel = melody[barIndex % melody.length];
  const step = LOBBY_BGM_BAR_SECONDS / mel.length;
  mel.forEach((freq, i) => {
    tone(freq, step * 0.9, "sine", 0.05, when + i * step, undefined, dest);
  });
}

function scheduleBgmAhead(): void {
  if (!ctx || bgmTimer === null) return;
  try {
    while (bgmNextBarAt < ctx.currentTime + 1.0) {
      scheduleBgmBar(bgmBar, bgmNextBarAt);
      bgmBar = (bgmBar + 1) % LOBBY_BGM_CHORDS.length;
      bgmNextBarAt += LOBBY_BGM_BAR_SECONDS;
    }
  } catch {
    // スケジュールの失敗は BGM だけ止めてゲームは続行する。
    stopLobbyBgm();
  }
}

/**
 * ロビー BGM を開始する。すでに再生中なら何もしない。
 * AudioContext はユーザー操作のタイミングで作る必要があるため、
 * ジェスチャ無しで呼ぶと開始に失敗して false を返すことがある
 * （その場合はトグル等のクリック時に呼び直すこと）。
 */
export function startLobbyBgm(): boolean {
  if (bgmTimer !== null) return true;
  if (typeof window === "undefined") return false;
  initAudio();
  if (!ctx || !master) return false;
  bgmBar = 0;
  bgmNextBarAt = ctx.currentTime + 0.1;
  bgmTimer = setInterval(scheduleBgmAhead, 250);
  scheduleBgmAhead();
  return true;
}

/** ロビー BGM を停止する（試合開始時・ロビー離脱時に呼ぶ）。 */
export function stopLobbyBgm(): void {
  if (bgmTimer !== null) {
    clearInterval(bgmTimer);
    bgmTimer = null;
  }
}

// ---- エモート音楽（2026-11-25 エモート・音班） ----
// ダンスエモートの音楽は1フレーズ（2秒）をループ再生する。
// ロビープレビューと試合中のどちらからでも start/stop する。
// 音楽バスを通るため、音楽スライダー・ミュートと連動する。

/** エモート音楽の1フレーズの長さ（秒）。playSound の各音と対応させる。 */
export const EMOTE_MUSIC_SECONDS: Partial<Record<SoundName, number>> = {
  "emote-dance": 2.0,
  "emote-floss": 2.0,
  "emote-robot": 2.0,
};

let emoteMusicTimer: ReturnType<typeof setInterval> | null = null;
let emoteMusicName: SoundName | null = null;

export function isEmoteMusicPlaying(): boolean {
  return emoteMusicTimer !== null;
}

export function getEmoteMusicName(): SoundName | null {
  return emoteMusicName;
}

/** エモート音楽のループ再生を開始する（既に再生中なら音を切り替える）。 */
export function startEmoteMusic(name: SoundName): void {
  const secs = EMOTE_MUSIC_SECONDS[name];
  if (secs === undefined) return;
  stopEmoteMusic();
  emoteMusicName = name;
  playSound(name);
  emoteMusicTimer = setInterval(() => {
    if (emoteMusicName !== null) playSound(emoteMusicName);
  }, secs * 1000);
}

/** エモート音楽のループ再生を停止する。 */
export function stopEmoteMusic(): void {
  if (emoteMusicTimer !== null) {
    clearInterval(emoteMusicTimer);
    emoteMusicTimer = null;
  }
  emoteMusicName = null;
}

// ---- ボットのエモート音楽（2026-11-26 0502 #1） ----
// プレイヤーの startEmoteMusic は1曲だけの単一ループだが、ボットは複数人
// 同時に踊るため botId ごとにタイマーを持つ。UI（FortniteGame.tsx）が
// 毎フレーム spatialParams（120m減衰）で距離減衰・パンを計算し、
// start/update に渡す。タイマーは発火のたびに保持中の音量・パンを読むため、
// ボットが近づく／離れると次のフレーズから音量が変わる。
// playSound 経由のため効果音スライダー・ミュートと連動する（プレイヤーの
// エモート音楽と同じバス）。ループしないエモートはここでは扱わず、UI 側で
// playSound を1回だけ鳴らす。新しい SoundName は追加しない（既存の
// emote-dance / emote-floss / emote-robot を再利用）。

interface BotEmoteMusicEntry {
  name: SoundName;
  volume: number;
  pan: number;
  timer: ReturnType<typeof setInterval>;
}

const botEmoteMusic = new Map<string, BotEmoteMusicEntry>();

function clamp01ForBotMusic(n: number): number {
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
}

function clampPanForBotMusic(n: number): number {
  return Number.isFinite(n) ? Math.max(-1, Math.min(1, n)) : 0;
}

/**
 * ボットのエモート音楽のループ再生を開始する。
 * 既に同じ botId・同じ曲で再生中なら音量・パンだけ更新する（タイマーを
 * 作り直さない＝フレーズの途中で途切れない）。曲が違う場合は止めてから
 * 新しい曲で開始する。ループしない曲（EMOTE_MUSIC_SECONDS に無いもの）は
 * 何もしない。
 */
export function startBotEmoteMusic(
  botId: string,
  name: SoundName,
  volume: number,
  pan: number,
): void {
  const secs = EMOTE_MUSIC_SECONDS[name];
  if (secs === undefined) return;
  const existing = botEmoteMusic.get(botId);
  if (existing && existing.name === name) {
    existing.volume = clamp01ForBotMusic(volume);
    existing.pan = clampPanForBotMusic(pan);
    return;
  }
  stopBotEmoteMusic(botId);
  const entry: BotEmoteMusicEntry = {
    name,
    volume: clamp01ForBotMusic(volume),
    pan: clampPanForBotMusic(pan),
    timer: setInterval(() => {
      // 発火時の音量・パンを読む（UI が毎フレーム更新する）。
      playSound(entry.name, { volume: entry.volume, pan: entry.pan });
    }, secs * 1000),
  };
  botEmoteMusic.set(botId, entry);
  playSound(name, { volume: entry.volume, pan: entry.pan });
}

/** 再生中のボットのエモート音楽の音量・パンを更新する。再生中でなければ false。 */
export function updateBotEmoteMusic(
  botId: string,
  volume: number,
  pan: number,
): boolean {
  const entry = botEmoteMusic.get(botId);
  if (!entry) return false;
  entry.volume = clamp01ForBotMusic(volume);
  entry.pan = clampPanForBotMusic(pan);
  return true;
}

/** 指定ボットのエモート音楽を止める（ダンス終了・キャンセル時に呼ぶ）。 */
export function stopBotEmoteMusic(botId: string): void {
  const entry = botEmoteMusic.get(botId);
  if (!entry) return;
  clearInterval(entry.timer);
  botEmoteMusic.delete(botId);
}

/** 全ボットのエモート音楽を止める（試合終了・アンマウント時に呼ぶ）。 */
export function stopAllBotEmoteMusic(): void {
  for (const botId of [...botEmoteMusic.keys()]) stopBotEmoteMusic(botId);
}

/** 指定ボットのエモート音楽が再生中か。 */
export function isBotEmoteMusicPlaying(botId: string): boolean {
  return botEmoteMusic.has(botId);
}

/** 指定ボットが再生中のエモート音楽（再生中でなければ null）。 */
export function getBotEmoteMusicName(botId: string): SoundName | null {
  return botEmoteMusic.get(botId)?.name ?? null;
}

/** 指定ボットのエモート音楽の現在の音量・パン（再生中でなければ null）。 */
export function getBotEmoteMusicParams(
  botId: string,
): { volume: number; pan: number } | null {
  const entry = botEmoteMusic.get(botId);
  if (!entry) return null;
  return { volume: entry.volume, pan: entry.pan };
}

/** 現在再生中のボットのエモート音楽の数（プローブ用）。 */
export function getBotEmoteMusicCount(): number {
  return botEmoteMusic.size;
}

// ---- 持続する風ループ（グライダー降下・ストーム内。2026-11-25 音班） ----
// ノイズバッファをループ再生する BufferSource＋ゲインを1組だけ持つ。
// 音量は setGliderWindLevel / setStormWindLevel で 0..1 を指定する。
// 効果音バスを通るため、効果音スライダー・ミュートと連動する。

interface WindLoop {
  src: AudioBufferSourceNode;
  gain: GainNode;
  level: number;
}

let gliderWind: WindLoop | null = null;
let stormWind: WindLoop | null = null;

function startWindLoop(
  filterType: BiquadFilterType,
  filterFreq: number,
): WindLoop | null {
  if (!ctx || !sfxBus) return null;
  const buf = getNoiseBuffer();
  if (!buf) return null;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.value = filterFreq;
  const gain = ctx.createGain();
  gain.gain.value = 0.0001;
  src.connect(filter);
  filter.connect(gain);
  gain.connect(sfxBus);
  src.start();
  return { src, gain, level: 0 };
}

function setWindLevel(loop: WindLoop | null, level: number): void {
  if (!loop || !ctx) return;
  const clamped = Math.max(0, Math.min(1, level));
  loop.level = clamped;
  loop.gain.gain.setTargetAtTime(clamped * 0.35, ctx.currentTime, 0.1);
}

function stopWindLoop(loop: WindLoop | null): WindLoop | null {
  if (!loop) return null;
  try {
    loop.src.stop();
  } catch {
    // 既に止まっていれば無視する。
  }
  return null;
}

/** グライダーの風切り音ループを開始する（既に開始済みなら何もしない）。 */
export function startGliderWind(): void {
  if (gliderWind) return;
  initAudio();
  gliderWind = startWindLoop("bandpass", 900);
}

/** グライダーの風切り音の大きさ（0..1。降下速度に連動させる）。 */
export function setGliderWindLevel(level: number): void {
  if (!gliderWind) return;
  setWindLevel(gliderWind, level);
}

export function isGliderWindPlaying(): boolean {
  return gliderWind !== null;
}

/** グライダーの風切り音ループを停止する。 */
export function stopGliderWind(): void {
  gliderWind = stopWindLoop(gliderWind);
}

/** ストーム内の風音ループを開始する（既に開始済みなら何もしない）。 */
export function startStormWind(): void {
  if (stormWind) return;
  initAudio();
  stormWind = startWindLoop("lowpass", 300);
  setWindLevel(stormWind, 0.6);
}

export function isStormWindPlaying(): boolean {
  return stormWind !== null;
}

/** ストーム内の風音ループを停止する。 */
export function stopStormWind(): void {
  stormWind = stopWindLoop(stormWind);
}

/** 全てのループ音（BGM・エモート音楽・ボットのエモート音楽・風）を止める（試合終了・アンマウント時）。 */
export function stopAllAudioLoops(): void {
  stopLobbyBgm();
  stopEmoteMusic();
  stopAllBotEmoteMusic();
  stopGliderWind();
  stopStormWind();
}

/** playSound の実行中に tone/noise が使う出力先（パンのため毎回作る）。 */
let activeOut: AudioNode | null = null;

/**
 * 効果音を鳴らす。opts.volume（0..1・既定1）と opts.pan（-1..1・既定0）を
 * 指定できる（3Dオーディオ：距離減衰・ステレオパン用）。
 * 内部で音量ゲイン＋StereoPanner を1回だけ作り、tone/noise はそこへ繋ぐ。
 */
export function playSound(
  name: SoundName,
  opts?: { volume?: number; pan?: number },
): void {
  if (!ctx || !master || muted) return;
  const vol = opts?.volume === undefined ? 1 : Math.max(0, Math.min(1, opts.volume));
  if (vol <= 0) return;
  const pan = opts?.pan === undefined ? 0 : Math.max(-1, Math.min(1, opts.pan));
  try {
    // 毎回作る出力チェーン：音量ゲイン → パンナー → 効果音バス。
    const g = ctx.createGain();
    g.gain.value = vol;
    let out: AudioNode = g;
    const AC = ctx as AudioContext & {
      createStereoPanner?: () => StereoPannerNode;
    };
    if (pan !== 0 && typeof AC.createStereoPanner === "function") {
      const panner = AC.createStereoPanner();
      panner.pan.value = pan;
      g.connect(panner);
      out = panner;
    }
    out.connect(sfxBus ?? master);
    activeOut = out;
    switch (name) {
      case "shot-ar":
        // 短いノイズバースト＋矩形波 180Hz のアタック（0.08秒）
        noise(0.08, 0.5, "lowpass", 2500);
        tone(180, 0.08, "square", 0.35, 0, 90);
        break;
      case "shot-shotgun":
        // 大きなノイズバースト（低域強調、0.15秒）
        noise(0.15, 0.7, "lowpass", 900);
        tone(120, 0.15, "square", 0.4, 0, 50);
        break;
      case "shot-smg":
        // 短く高めのノイズ（0.05秒、連射しても重くならないよう音量控えめ）
        noise(0.05, 0.25, "bandpass", 3500, 0, 1.5);
        tone(320, 0.04, "square", 0.12, 0, 180);
        break;
      case "shot-sniper":
        // 鋭いクラック＋残響（0.25秒）
        noise(0.06, 0.7, "highpass", 2000);
        tone(220, 0.25, "sawtooth", 0.3, 0, 60);
        noise(0.22, 0.18, "bandpass", 1200, 0.04, 2);
        break;
      case "shot-pistol":
        // 中程度のノイズバースト（0.07秒）
        noise(0.07, 0.4, "lowpass", 2000);
        tone(220, 0.06, "square", 0.25, 0, 110);
        break;
      case "whiz":
        // 弾のかすめ音（1502 #5）：近くを通過する弾のヒュッという音。
        // 高音のサイン波を急降下させ、空気を切るノイズを重ねる（0.18秒）。
        tone(2400, 0.18, "sine", 0.3, 0, 900);
        noise(0.15, 0.18, "bandpass", 3000, 0, 2);
        break;
      case "hit":
        // 短い 800Hz のビープ（命中マーカー）
        tone(800, 0.07, "sine", 0.35);
        break;
      case "headshot":
        // ヘッドショット専用音（0502 #4）：hit より高く鋭い2音のチーン。
        // 胴体とは明確に違う音でクリティカルを即時フィードバックする。
        tone(1250, 0.07, "sine", 0.4);
        tone(1750, 0.14, "sine", 0.35, 0.05);
        break;
      case "kill":
        // 2音の上昇フレーズ（キル確定音）
        tone(660, 0.1, "triangle", 0.4);
        tone(880, 0.18, "triangle", 0.4, 0.09);
        break;
      case "build":
        // 木を叩くような短いパーカッション（300Hz＋ノイズ）
        tone(300, 0.09, "triangle", 0.45, 0, 140);
        noise(0.05, 0.3, "bandpass", 900, 0, 1.5);
        break;
      case "build-break":
        // 建築ピース破壊音（0502 #7）：木材が砕けるガシャッという破壊音。
        // 低域ノイズの崩壊＋低いドンで、置く音（build）とは別物にする。
        noise(0.2, 0.5, "lowpass", 700);
        tone(140, 0.2, "triangle", 0.4, 0, 60);
        noise(0.12, 0.3, "bandpass", 500, 0.03, 1.2);
        break;
      case "harvest":
        // 金属的なチーン（1200Hz の減衰）
        tone(1200, 0.3, "triangle", 0.35);
        tone(1800, 0.2, "sine", 0.15);
        tone(2400, 0.12, "sine", 0.08);
        break;
      case "pickup":
        // 上昇する 2音（440→660Hz）
        tone(440, 0.09, "sine", 0.35);
        tone(660, 0.14, "sine", 0.35, 0.08);
        break;
      case "chest":
        // キラキラした上昇アルペジオ（3音）
        tone(880, 0.12, "triangle", 0.3);
        tone(1174, 0.12, "triangle", 0.3, 0.08);
        tone(1568, 0.25, "triangle", 0.35, 0.16);
        tone(2093, 0.15, "sine", 0.12, 0.16);
        break;
      case "shield":
        // ふわっとした上昇音（シールド回復）
        tone(300, 0.5, "sine", 0.3, 0, 900);
        tone(600, 0.4, "sine", 0.15, 0.1, 1200);
        break;
      case "shield-break":
        // シールドブレイク音（0502 #5）：ガラスが割れるような高域のシャリッ。
        // 高域ノイズの破砕＋高音の残響で、回復音（shield）とは別物にする。
        noise(0.28, 0.4, "highpass", 2800);
        tone(2400, 0.18, "triangle", 0.22);
        tone(3100, 0.12, "sine", 0.12, 0.04);
        break;
      case "heal":
        // やわらかい上昇音（回復）
        tone(440, 0.45, "sine", 0.3, 0, 880);
        tone(660, 0.35, "sine", 0.12, 0.08, 990);
        break;
      case "storm":
        // 低い風のノイズ（1秒、音量控えめ）
        noise(1.0, 0.16, "lowpass", 400);
        noise(1.0, 0.08, "bandpass", 800, 0, 0.7);
        break;
      case "storm-tick":
        // ストームダメージのティック音（0502 #8）：短い警告チック。
        // 毎秒1回に間引いて鳴らす前提のため、1回分は0.15秒以内の短さにする。
        tone(520, 0.07, "square", 0.18);
        tone(340, 0.1, "sine", 0.22, 0.05);
        noise(0.06, 0.15, "bandpass", 900, 0, 1.5);
        break;
      case "victory":
        // ファンファーレ風の 4音フレーズ（ビクトリーロイヤル）
        tone(523, 0.18, "triangle", 0.4);
        tone(659, 0.18, "triangle", 0.4, 0.16);
        tone(784, 0.18, "triangle", 0.4, 0.32);
        tone(1047, 0.5, "triangle", 0.45, 0.48);
        tone(1319, 0.4, "sine", 0.15, 0.48);
        break;
      case "bus":
        // エンジン音風の低いドローン（0.5秒）
        tone(55, 0.5, "sawtooth", 0.25, 0, 70);
        tone(110, 0.5, "sawtooth", 0.12, 0, 130);
        noise(0.5, 0.06, "lowpass", 300);
        break;
      case "click":
        // UI クリック（短い 1000Hz）
        clickAt(1000, 0.25);
        break;
      case "reload":
        // 2段階のカチッ音（0.3秒間隔）
        clickAt(1400, 0.3);
        clickAt(900, 0.3, 0.3);
        break;
      case "damage":
        // 低いドン＋ノイズ（被弾）
        tone(90, 0.18, "sine", 0.5, 0, 50);
        noise(0.12, 0.3, "lowpass", 600);
        break;
      case "footstep":
        // 柔らかい足音（低域のドスッ・0.07秒。歩行周期で鳴らす）
        noise(0.07, 0.22, "lowpass", 500);
        tone(85, 0.07, "sine", 0.18, 0, 55);
        break;
      case "footstep-wood":
        // 木の床：コンコンという中空のノック音（420Hz＋帯域ノイズ）
        tone(420, 0.09, "triangle", 0.3, 0, 220);
        noise(0.06, 0.2, "bandpass", 1200, 0, 1.5);
        break;
      case "footstep-stone":
        // 石の床：カツッという硬い短い音（高域ノイズ＋900Hz）
        noise(0.05, 0.28, "highpass", 1800);
        tone(900, 0.05, "triangle", 0.18, 0, 500);
        break;
      case "footstep-metal":
        // 鉄の床：キンという金属的な響き（1500Hz＋倍音）
        tone(1500, 0.14, "triangle", 0.22);
        tone(2300, 0.1, "sine", 0.12);
        noise(0.04, 0.14, "highpass", 3500);
        break;
      case "footstep-dirt":
        // 土・草の床：サクッというこもった柔らかい音（低域ノイズのみ）
        noise(0.09, 0.2, "lowpass", 320);
        tone(70, 0.08, "sine", 0.14, 0, 50);
        break;
      case "jump":
        // ジャンプの気配音（ヒュッという短い上昇音。バニーホップ対策のテル音）
        noise(0.12, 0.2, "highpass", 1200);
        tone(220, 0.12, "sine", 0.16, 0, 480);
        break;
      case "land":
        // 着地音（ドスッという低域の衝撃音。落下が大きいほど音量が上がる）
        tone(70, 0.16, "sine", 0.5, 0, 40);
        noise(0.12, 0.32, "lowpass", 450);
        break;
      case "glider-deploy":
        // グライダー展開のヒュッ（風の立ち上がり・0.5秒）
        noise(0.5, 0.4, "bandpass", 1200, 0, 1.5);
        tone(300, 0.4, "sine", 0.12, 0, 700);
        break;
      case "glider-wind":
        // 降下中の風切り音（1回分・0.6秒。ループ再生は startGliderWind を使う）
        noise(0.6, 0.3, "bandpass", 900, 0, 1.2);
        break;
      case "storm-warning":
        // ストーム縮小開始の警告音（440→620Hz の2音×2回）
        tone(440, 0.16, "square", 0.3);
        tone(620, 0.16, "square", 0.3, 0.18);
        tone(440, 0.16, "square", 0.3, 0.4);
        tone(620, 0.3, "square", 0.3, 0.58);
        break;
      case "chest-hum":
        // 宝箱の接近音（専用の低いハム音・1.5秒。開封音とは別）
        tone(110, 1.5, "sine", 0.16);
        tone(165, 1.5, "sine", 0.08);
        tone(220, 1.5, "sine", 0.04);
        tone(110, 1.5, "triangle", 0.05, 0, 116);
        break;
      case "emote-dance":
        // ダンスエモートの音楽（2秒・8分音符×8のシンセグルーヴ）
        tone(220, 0.22, "square", 0.12);
        tone(220, 0.22, "square", 0.12, 0.25);
        tone(277, 0.22, "square", 0.12, 0.5);
        tone(330, 0.22, "square", 0.12, 0.75);
        tone(392, 0.22, "square", 0.12, 1.0);
        tone(330, 0.22, "square", 0.12, 1.25);
        tone(277, 0.22, "square", 0.12, 1.5);
        tone(220, 0.22, "square", 0.12, 1.75);
        tone(110, 1.9, "sine", 0.16, 0);
        tone(110, 1.9, "sine", 0.16, 0.5, 130);
        break;
      case "emote-floss":
        // フロスダンスの音楽（2秒・ファンキーなベースライン）
        tone(147, 0.2, "sawtooth", 0.14);
        tone(147, 0.2, "sawtooth", 0.14, 0.25);
        tone(196, 0.2, "sawtooth", 0.14, 0.5);
        tone(147, 0.2, "sawtooth", 0.14, 0.75);
        tone(220, 0.2, "sawtooth", 0.14, 1.0);
        tone(196, 0.2, "sawtooth", 0.14, 1.25);
        tone(175, 0.2, "sawtooth", 0.14, 1.5);
        tone(147, 0.2, "sawtooth", 0.14, 1.75);
        noise(0.05, 0.1, "highpass", 4000, 0.25);
        noise(0.05, 0.1, "highpass", 4000, 0.75);
        noise(0.05, 0.1, "highpass", 4000, 1.25);
        noise(0.05, 0.1, "highpass", 4000, 1.75);
        break;
      case "emote-robot":
        // ロボットダンスの音楽（2秒・カクカクした矩形波アルペジオ）
        tone(880, 0.12, "square", 0.12);
        tone(587, 0.12, "square", 0.12, 0.25);
        tone(880, 0.12, "square", 0.12, 0.5);
        tone(440, 0.12, "square", 0.12, 0.75);
        tone(880, 0.12, "square", 0.12, 1.0);
        tone(587, 0.12, "square", 0.12, 1.25);
        tone(880, 0.12, "square", 0.12, 1.5);
        tone(440, 0.24, "square", 0.12, 1.75);
        tone(110, 0.5, "square", 0.08, 0);
        tone(110, 0.5, "square", 0.08, 1.0);
        break;
      case "emote-cheer":
        // 大喜びの歓声（ノイズのワーッ＋口笛風の上昇音）
        noise(0.7, 0.25, "bandpass", 1500, 0, 1.5);
        tone(900, 0.5, "sine", 0.12, 0.1, 1400);
        tone(1200, 0.3, "sine", 0.1, 0.3, 1600);
        break;
      case "emote-taunt":
        // 挑発のからかうような下降2音
        tone(700, 0.15, "square", 0.2);
        tone(520, 0.3, "square", 0.2, 0.16);
        tone(520, 0.12, "square", 0.15, 0.5);
        break;
      case "emote-wave":
        // 手を振る挨拶のやわらかい2音
        tone(660, 0.12, "sine", 0.25);
        tone(880, 0.2, "sine", 0.25, 0.12);
        break;
      case "weapon-equip":
        // 武器の装備・持ち替え音（0502 #6）：カチッという2段の金属音＋短いブッ音。
        // スロット切替の手応え用に短く（約0.15秒）・控えめに。
        clickAt(1600, 0.3);
        clickAt(1000, 0.3, 0.07);
        tone(500, 0.06, "triangle", 0.18, 0.02, 320);
        break;
      case "heal-use":
        // 回復の使用音（0502 #9）：ゴクッ・ゴクッという3回の飲む音（約0.7秒）。
        // チャンネル中は2秒ごとに繰り返し鳴らす（開始音＋完了音と合わせる）。
        tone(240, 0.18, "sine", 0.35, 0, 140);
        tone(240, 0.18, "sine", 0.35, 0.25, 140);
        tone(240, 0.18, "sine", 0.35, 0.5, 140);
        noise(0.15, 0.08, "lowpass", 800, 0.05);
        break;
      case "heal-bandage":
        // 包帯・メドキットの巻く音（1502 #6）：布・テープを巻くような
        // 短いノイズのこすれを3回（約0.6秒）。飲む音（heal-use／heal-drink）
        // とは明確に違う音色にする。
        noise(0.12, 0.3, "bandpass", 1200, 0, 2);
        noise(0.12, 0.3, "bandpass", 1400, 0.2, 2);
        noise(0.12, 0.3, "bandpass", 1100, 0.4, 2);
        noise(0.08, 0.15, "highpass", 3000, 0.5);
        break;
      case "heal-drink":
        // シールドポーション・ミニシールドの飲む音（1502 #6）：heal-use の
        // ゴクッ音より高め・速めの4回の飲む音（約0.7秒）。包帯の巻く音
        // （heal-bandage）とも聞き分けられるようにする。
        tone(320, 0.14, "sine", 0.32, 0, 200);
        tone(320, 0.14, "sine", 0.32, 0.17, 200);
        tone(320, 0.14, "sine", 0.32, 0.34, 200);
        tone(300, 0.2, "sine", 0.32, 0.51, 180);
        noise(0.12, 0.06, "lowpass", 900, 0.05);
        break;
      case "quest-complete":
        // クエスト達成音（1502 #7）：短いチャイム（約0.6秒）。上昇する
        // 2音＋きらめきで、試合中の達成をその場で知らせる。
        tone(880, 0.18, "sine", 0.3, 0, 880);
        tone(1318, 0.35, "sine", 0.3, 0.12, 1318);
        tone(1760, 0.2, "sine", 0.12, 0.3);
        break;
      case "level-up-fanfare":
        // レベルアップ／ティアアップのファンファーレ（1502 #7）：少し長めの
        // 上昇フレーズ（約1.6秒）。C→E→G→C のアルペジオ＋最後の和音。
        tone(523, 0.2, "triangle", 0.3, 0, 523);
        tone(659, 0.2, "triangle", 0.3, 0.18, 659);
        tone(784, 0.2, "triangle", 0.3, 0.36, 784);
        tone(1047, 0.5, "triangle", 0.32, 0.54, 1047);
        tone(784, 0.5, "triangle", 0.18, 1.05, 784);
        tone(1047, 0.5, "triangle", 0.18, 1.05, 1047);
        tone(1319, 0.5, "triangle", 0.18, 1.05, 1319);
        break;
      case "revive":
        // 蘇生の開始音（0502 #10）：やさしく上昇する2音のチャイム（約0.8秒）。
        tone(520, 0.3, "sine", 0.3, 0, 780);
        tone(780, 0.5, "sine", 0.25, 0.25, 1040);
        break;
      case "reboot-horn":
        // リブートバンのホーン（0502 #10）：本家の大音量ホーン。
        // トラックホーン風の2音（349＋440Hz）を2回鳴らす（約1.2秒）。
        // 遠くまで聞こえるよう減衰は排出側で緩める（maxDist 300m）。
        tone(349, 0.45, "sawtooth", 0.32, 0, 349);
        tone(440, 0.45, "sawtooth", 0.28, 0, 440);
        tone(349, 0.6, "sawtooth", 0.32, 0.55, 349);
        tone(440, 0.6, "sawtooth", 0.28, 0.55, 440);
        break;
      case "launchpad":
        // ランチパッドの発射音（0502 #11）：機械的な巻き上げ＋ヒュッという上昇音。
        noise(0.3, 0.35, "bandpass", 1800, 0, 2.5);
        tone(200, 0.35, "sawtooth", 0.22, 0, 900);
        noise(0.15, 0.3, "highpass", 2500, 0.2);
        break;
      case "bus-horn":
        // バトルバスのホーン（0502 #12）：出発の合図。低めの2音（233＋294Hz）
        // を短く1回＋長く1回鳴らす（約1.7秒）。バス出発時に1回だけ鳴らす。
        tone(233, 0.6, "sawtooth", 0.38, 0, 233);
        tone(294, 0.6, "sawtooth", 0.33, 0, 294);
        tone(233, 0.9, "sawtooth", 0.38, 0.7, 233);
        tone(294, 0.9, "sawtooth", 0.33, 0.7, 294);
        break;
      case "door":
        // ドアの開閉音（0702 #8）：木のドアのギィッというきしみ＋カチッという
        // ラッチ音。開くときも閉じるときも同じ音（本家も開閉で音が変わらない）。
        // 位置付きで鳴らすため、遠くのドアは小さく聞こえる。
        tone(160, 0.18, "triangle", 0.3, 0, 90);
        noise(0.12, 0.2, "bandpass", 700, 0, 1.5);
        tone(900, 0.04, "square", 0.15, 0.16);
        break;
      default: {
        // SoundName に音を追加したらここがコンパイルエラーになる（網羅性チェック）。
        const _exhaustiveCheck: never = name;
        void _exhaustiveCheck;
        break;
      }
    }
  } catch {
    // 再生中のエラーはゲームを止めない（無音で無視）。
  } finally {
    activeOut = null;
  }
}
