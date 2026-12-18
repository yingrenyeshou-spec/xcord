// フォートナイト（3Dバトルロイヤル）の効果音。
// WebAudio API のシンセサイズのみ。音声ファイル・外部音源は使わない。
// 全体音量はマスターゲイン 0.5 に抑え、各音は短くして連射時の重なりでも破綻しない設計。
// initAudio() はユーザー操作（クリック・キー入力）のタイミングで呼ぶこと
// （ブラウザの自動再生制限対策）。AudioContext 未生成時の playSound は無音で無視する。

import type { BiomeKind, FighterState, GameState, SoundName } from "./fortniteTypes";
import {
  soundQualityMaxSynthVoices,
  soundQualityReverbEnabled,
  type FortniteSoundQuality,
} from "./fortniteSettings";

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
/** 音楽ミックスの出口（コンプレッサー）。リバーブ／ディレイの戻り先。 */
let musicFxIn: AudioNode | null = null;
/** 音楽用リバーブ送り（遅延生成。Low 音質では作らない）。 */
let musicReverbSend: GainNode | null = null;
/** 音楽用ディレイ送り（付点8分・フィードバック付き。遅延生成）。 */
let musicDelaySend: GainNode | null = null;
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

// ---- 音質（2330 #13・Team A のヘルパーを反映） ----
// fortniteSettings.ts の soundQualityMaxSynthVoices（High 8声／Low 4声）と
// soundQualityReverbEnabled（Low は残響なし）をここで読んで反映する。
// 設定は FortniteGame.tsx の updateSettings／startGame から
// setSoundQuality() で渡す（このモジュールは設定ファイルを直接読まない）。
// ・同時発音数：tone()/noise() の発音時に「その声の開始時点で鳴っている
//   声の数」を数え、上限（High 8・Low 4）を超えたらその声を鳴らさない
//   （ドロップ）。音楽バス（ロビーBGM・エモート音楽）への声は対象外で、
//   音楽は編曲を薄くする方向で軽くする（下の scheduleBgmBar を参照）。
//   風ループ・バスエンジン等の持続ループは tone()/noise() を通らないため
//   対象外（常時1組だけのため）。
// ・残響：B-8（2026-11-27 1502 Team B）で本物の ConvolverNode ベースの
//   グローバルリバーブを追加した（下の ensureReverbNodes／generateReverbImpulse）。
//   他プレイヤーの3D武器音（shot-*）をウェット／ドライ混合で通す。Low 時は
//   isReverbEnabled() が false になり、コンボルバーは作らず送りもしない
//   （学校のゴミPCへの配慮。ウェット既定 0.15 と控えめ）。
//   なお BGMパッドのオクターブ重ねと宝箱シマーの倍音というシンセのテール層も
//   従来通り isReverbEnabled() でゲートする。

let soundQuality: FortniteSoundQuality = "high";

/** 音質を設定する（"high" 既定。設定画面・試合開始時に呼ぶ）。 */
export function setSoundQuality(q: FortniteSoundQuality): void {
  soundQuality = q === "low" ? "low" : "high";
}

/** 現在の音質設定。 */
export function getSoundQuality(): FortniteSoundQuality {
  return soundQuality;
}

/** 現在の音質でのシンセ同時発音数の上限（High 8・Low 4）。 */
export function getMaxSynthVoices(): number {
  return soundQualityMaxSynthVoices(soundQuality);
}

/** 現在の音質で残響（テール層）を鳴らすか（Low はなし）。 */
export function isReverbEnabled(): boolean {
  return soundQualityReverbEnabled(soundQuality);
}

// ---- グローバルリバーブ（B-8・2026-11-27 1502 Team B） ----
// 本家 Season 8 Epic AMA「All 3rd person weapon sounds from other players
// are now mono and run through the new reverb」「There is now a global
// reverb available」。共有の ConvolverNode を1つだけ作り、他プレイヤーの
// 3D武器音（shot-*）の声をウェット／ドライ混合で通す（playSound 参照）。
// インパルス応答は程序生成（generateReverbImpulse・純粋関数）し、生成は
// 1回だけ（ensureReverbNodes のガード）。Low 音質では作らない。

/** リバーブのウェット量の既定（控えめ。学校のゴミPCへの配慮）。 */
export const REVERB_WET_DEFAULT = 0.15;
/** リバーブのインパルス応答の長さ（秒）。 */
export const REVERB_IR_SECONDS = 1.2;
/** リバーブのインパルス応答の減衰（大きいほど早く消える）。 */
export const REVERB_IR_DECAY = 3.5;

let reverbSend: GainNode | null = null;
let reverbConvolver: ConvolverNode | null = null;
let reverbWet: GainNode | null = null;
let reverbWetAmount = REVERB_WET_DEFAULT;

/**
 * リバーブのインパルス応答を程序生成する（純粋関数・Node で検証可能）。
 * 決定的な LCG 乱数による減衰ノイズ（モノラル）。seed が同じなら同じ配列を
 * 返す。sampleRate・durationSec・decay・seed を引数で受ける。
 */
export function generateReverbImpulse(
  sampleRate: number,
  durationSec = REVERB_IR_SECONDS,
  decay = REVERB_IR_DECAY,
  seed = 1337,
): Float32Array {
  const len = Math.max(1, Math.floor(sampleRate * durationSec));
  const out = new Float32Array(len);
  let s = seed >>> 0;
  for (let i = 0; i < len; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const white = (s / 4294967296) * 2 - 1;
    const t = i / len;
    out[i] = white * Math.pow(1 - t, decay);
  }
  return out;
}

/** リバーブの共有ノードを1回だけ作る（ctx 無し・Low 音質なら何もしない）。 */
export function ensureReverbNodes(): boolean {
  if (reverbConvolver) return true;
  if (!ctx || !master || !isReverbEnabled()) return false;
  try {
    const ir = generateReverbImpulse(ctx.sampleRate);
    const buf = ctx.createBuffer(1, ir.length, ctx.sampleRate);
    buf.getChannelData(0).set(ir);
    const convolver = ctx.createConvolver();
    convolver.buffer = buf;
    const wet = ctx.createGain();
    wet.gain.value = reverbWetAmount;
    const send = ctx.createGain();
    send.gain.value = 1;
    send.connect(convolver);
    convolver.connect(wet);
    wet.connect(master);
    reverbSend = send;
    reverbConvolver = convolver;
    reverbWet = wet;
    return true;
  } catch {
    reverbSend = null;
    reverbConvolver = null;
    reverbWet = null;
    return false;
  }
}

/** リバーブの共有ノードが作られているか（プローブ・デバッグ用）。 */
export function isReverbReady(): boolean {
  return reverbConvolver !== null;
}

/** リバーブのウェット量（0..1）を設定する。 */
export function setReverbWet(amount: number): void {
  reverbWetAmount = Number.isFinite(amount)
    ? Math.max(0, Math.min(1, amount))
    : REVERB_WET_DEFAULT;
  if (reverbWet && ctx) {
    reverbWet.gain.setTargetAtTime(reverbWetAmount, ctx.currentTime, 0.05);
  }
}

/** 現在のリバーブのウェット量。 */
export function getReverbWet(): number {
  return reverbWetAmount;
}

/** 発音中の声の時間窓（同時発音数の判定用）。 */
interface VoiceWindow {
  start: number;
  end: number;
}

const voiceWindows: VoiceWindow[] = [];

/**
 * 新しい声の発音予約。声の開始時点で鳴っている声の数が上限未満なら
 * 予約して true、超えていたら false（その声は鳴らさない＝ドロップ）。
 * 音楽バスへの声は呼ばないこと（tone()/noise() 側で判定する）。
 */
function tryReserveVoice(when: number, dur: number): boolean {
  if (!ctx) return false;
  const now = ctx.currentTime;
  const start = now + Math.max(0, when);
  const end = start + Math.max(0, dur) + 0.05;
  while (voiceWindows.length > 0 && voiceWindows[0].end <= now) {
    voiceWindows.shift();
  }
  let sounding = 0;
  for (const w of voiceWindows) {
    if (w.start <= start && start < w.end) sounding += 1;
  }
  if (sounding >= soundQualityMaxSynthVoices(soundQuality)) return false;
  voiceWindows.push({ start, end });
  return true;
}

/** 現在鳴っているシンセの声の数（プローブ・デバッグ用。ctx 無しなら 0）。 */
export function getActiveSynthVoiceCount(): number {
  if (!ctx) return 0;
  const now = ctx.currentTime;
  while (voiceWindows.length > 0 && voiceWindows[0].end <= now) {
    voiceWindows.shift();
  }
  let sounding = 0;
  for (const w of voiceWindows) {
    if (w.start <= now && now < w.end) sounding += 1;
  }
  return sounding;
}

/**
 * 足音の高さによるピッチ倍率（B-6・2026-11-27 1502 Team B。公式v6.0
 * 「Footsteps will decrease in pitch the farther they are below you, and
 * increase in pitch the higher they are above you」）。
 * dy = 音源の高さ − 聞き手の高さ（m）。上にいるほど高く、下にいるほど低く、
 * 1m あたり 0.015 変化し、0.85〜1.20 でクランプする（±10m で両端）。
 * 純粋関数・テスト可能。
 */
export function footstepPitchForHeight(dy: number): number {
  if (!Number.isFinite(dy)) return 1;
  return Math.max(0.85, Math.min(1.2, 1 + dy * 0.015));
}

/**
 * 3Dオーディオ用の音量・パン・ピッチ計算（純粋関数・テスト可能）。
 * source が listener から maxDist 以上離れていたら無音（volume 0）。
 * pan は listener の向き（yaw）に対する source の左右位置（-1..1）。
 * yaw は fortniteEngine と同じ定義（forward = (-sin yaw, -cos yaw)）。
 * dy（任意）＝ 音源の高さ − 聞き手の高さ（m）。渡すと pitch が
 * footstepPitchForHeight(dy) になる。渡さなければ pitch は 1
 * （既存の呼び出し元は pitch を読まず、挙動は変わらない）。
 * 壁・地形・建築による遮蔽（こもり）のレイキャストは未実装：既存ヘルパーに
 * 遮蔽判定が無い（rayHitFighter／rayHitPiece は射撃専用・エンジン内部）ため
 * 次ラウンド送り（FortniteGame.tsx:4400-4435 の足音ブロックで使う予定）。
 */
export function spatialParams(
  source: { x: number; z: number },
  listener: { x: number; z: number },
  yaw: number,
  maxDist = 120,
  dy?: number,
): { volume: number; pan: number; pitch: number } {
  const dx = source.x - listener.x;
  const dz = source.z - listener.z;
  const dist = Math.hypot(dx, dz);
  const pitch = footstepPitchForHeight(dy ?? 0);
  if (dist >= maxDist) return { volume: 0, pan: 0, pitch };
  const volume = 1 - dist / maxDist;
  // 右方向はローカル +X を yaw 回転させたもの：(cos yaw, -sin yaw)。
  // yaw=0（forward=-Z）のとき右は +X になる。
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  const pan =
    dist < 0.001 ? 0 : Math.max(-1, Math.min(1, (dx * rx + dz * rz) / dist));
  return { volume, pan, pitch };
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
export type VisualSoundKind =
  | "footstep"
  | "gunshot"
  | "chest"
  | "storm"
  | "car"
  | "heal"
  | "explosion"
  | "glider";

/**
 * 可視化アイコンの最低不透明度（B-3・v43.10：インジケーターの最低不透明度30%。
 * lib 側の土台として定数だけ置く。適用は FortniteGame.tsx の描画側で次ラウンド）。
 */
export const VISUAL_SOUND_MIN_OPACITY = 0.3;

/**
 * 音源の上下判定（B-3・v43.10 の lib 側土台。純粋関数・テスト可能）。
 * dy = 音源の高さ − 聞き手の高さ（m）。|dy| が 2m 以下なら同じ階（level）、
 * それより上なら up、下なら down。閾値 2m は足音ブロックの上下階判定
 * （FortniteGame.tsx:4400 付近の dy > 2／dy < -2）と同じ値。
 * pushVisualSound への配線（FortniteGame.tsx:1609-1623）と宝箱アイコンへの
 * 矢印表示はコンポーネント側のため次ラウンド送り。
 */
export function visualVertical(dy: number): "up" | "down" | "level" {
  if (!Number.isFinite(dy)) return "level";
  if (dy > 2) return "up";
  if (dy < -2) return "down";
  return "level";
}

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
  // B-2（2026-11-27 コンポーネント配線 Team B）：distinct アイコンへの写し直し。
  // 車→car（🚗）、回復→heal（💊）、爆発→explosion（💥）、グライダー→glider（🪂）。
  // 継続音（車・グライダー）は 0.2〜0.45秒ごとに排出されるため、表示の間引きは
  // pushVisualSound 側（FortniteGame.tsx）で同一 kind 1.5秒に1回に抑える。
  if (name === "vehicle-engine") return "car";
  if (
    name === "heal-use" ||
    name === "heal-bandage" ||
    name === "heal-drink" ||
    name === "heal"
  ) {
    return "heal";
  }
  if (name === "vehicle-explosion") return "explosion";
  if (name === "glider-deploy") return "glider";
  // 17巡 N-2 の残り（描画ラウンド送り）："reboot-horn" と "crown-pickup" は
  // 専用種別（"reboot"／"crown"）で可視化するのが本家通りだが、種別を
  // VisualSoundKind に増やすと FortniteGame.tsx の VISUAL_SOUND_ICONS
  //（Record<VisualSoundKind, string>・全件必須）が不足して tsc が壊れる。
  // アイコンの2行追加と併せて描画ラウンドで対応すること（今は null のまま）。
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
  // 同時発音数の制限（2330 #13・Low は4声）。音楽バスへの声は対象外
  // （音楽は編曲を薄くする方向で軽くする）。上限を超えた声は鳴らさない。
  if (out !== musicBus && !tryReserveVoice(when, dur)) return;
  const t0 = ctx.currentTime + when;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  // B-6：playSound の pitch（足音の上下階ピッチ）を周波数に掛ける。
  // activePitch は playSound が設定し、finally で 1 に戻す。
  osc.frequency.setValueAtTime(Math.max(1, freq * activePitch), t0);
  if (slideTo !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo * activePitch), t0 + dur);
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
  // 同時発音数の制限（2330 #13・Low は4声）。音楽バスへの声は対象外。
  if (out !== musicBus && !tryReserveVoice(when, dur)) return;
  const t0 = ctx.currentTime + when;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  // B-6：playSound の pitch をノイズの再生速度に掛ける（tone() と同じ倍率）。
  src.playbackRate.value = activePitch;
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
      // 音楽バスのミックス（2026-12-19 BGM作り直し）：
      // musicBus → コンプレッサー → master。ドラム＋ベース＋パッド＋
      // メロディが重なっても潰れず、音量も稼げる。
      const musicComp = ctx.createDynamicsCompressor();
      musicComp.threshold.value = -18;
      musicComp.knee.value = 18;
      musicComp.ratio.value = 4;
      musicComp.attack.value = 0.004;
      musicComp.release.value = 0.18;
      musicBus.connect(musicComp);
      musicComp.connect(master);
      // 音楽用リバーブ／ディレイの送り（ensureMusicFx が遅延生成する）。
      musicFxIn = musicComp;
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
/** 1小節の長さ（秒）。4小節で 1ループ（10秒）。96BPM。
 * 旧 4秒/小節（60BPM）は遅すぎて「間延びした電子音」に聞こえたため
 * 2026-12-19 に作り直した。 */
export const LOBBY_BGM_BAR_SECONDS = 2.5;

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
  // ---- 2026-11-28 21巡 BP-8（メイントラック報酬多様化） ----
  // メイントラックのティア17報酬として追加するバトルパス入手の曲。
  // 従来のバトルパス入手曲はボーナス報酬の2曲（victory-march／
  // starlight-waltz）だけで、メイントラックの音楽報酬に使える曲が無かった
  // ため新規追加した（自作ループのバリエーション。実曲の取得はしない）。
  {
    id: "treasure-anthem",
    name: "トレジャーアンセム",
    description: "G–D–Em–C の宝探しを思わせる高揚感のあるループ。",
    source: { kind: "battlepass", rewardId: "tier-17" },
    chords: [
      [98.0, 123.47, 146.83], // G
      [146.83, 185.0, 220.0], // D
      [164.81, 196.0, 246.94], // Em
      [130.81, 164.81, 196.0], // C
    ],
    melody: [
      [587.33, 659.25, 783.99, 659.25, 587.33, 523.25, 587.33, 659.25],
      [523.25, 587.33, 698.46, 783.99, 698.46, 587.33, 523.25, 587.33],
      [659.25, 783.99, 880.0, 783.99, 659.25, 587.33, 523.25, 587.33],
      [523.25, 659.25, 783.99, 880.0, 783.99, 659.25, 587.33, 523.25],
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
  // ---- 2330 #14 で追加（自作ループのバリエーション。実曲の取得はしない。
  // 9曲→15曲。入手経路はショップ（ゲーム内獲得のVコイン）のみで、
  // バトルパス／クエストの報酬表（他班の管轄）には触らない） ----
  {
    id: "golden-hour",
    name: "ゴールデンアワー",
    description: "C–G–Am–F の夕日色のあたたかいループ。",
    source: { kind: "shop", price: 300 },
    chords: [
      [130.81, 164.81, 196.0], // C
      [98.0, 123.47, 146.83], // G
      [110.0, 130.81, 164.81], // Am
      [87.31, 110.0, 130.81], // F
    ],
    melody: [
      [523.25, 659.25, 523.25, 440.0, 392.0, 440.0, 523.25, 659.25],
      [587.33, 659.25, 587.33, 523.25, 440.0, 392.0, 440.0, 523.25],
      [440.0, 523.25, 659.25, 523.25, 440.0, 392.0, 329.63, 392.0],
      [349.23, 440.0, 523.25, 587.33, 659.25, 587.33, 523.25, 392.0],
    ],
  },
  {
    id: "aurora-drift",
    name: "オーロラドリフト",
    description: "F–Am–Dm–Bb の夜空を漂うようなゆったりしたループ。",
    source: { kind: "shop", price: 500 },
    chords: [
      [87.31, 110.0, 130.81], // F
      [110.0, 130.81, 164.81], // Am
      [146.83, 174.61, 220.0], // Dm
      [116.54, 146.83, 174.61], // Bb
    ],
    melody: [
      [698.46, 880.0, 698.46, 587.33, 523.25, 587.33, 698.46, 880.0],
      [659.25, 783.99, 659.25, 523.25, 440.0, 523.25, 659.25, 783.99],
      [587.33, 698.46, 880.0, 698.46, 587.33, 523.25, 440.0, 523.25],
      [466.16, 587.33, 698.46, 587.33, 523.25, 440.0, 392.0, 349.23],
    ],
  },
  {
    id: "tropical-breeze",
    name: "トロピカルブリーズ",
    description: "C–Am–Dm–G の南国らしい軽やかなループ。",
    source: { kind: "shop", price: 500 },
    chords: [
      [130.81, 164.81, 196.0], // C
      [110.0, 130.81, 164.81], // Am
      [146.83, 174.61, 220.0], // Dm
      [98.0, 123.47, 146.83], // G
    ],
    melody: [
      [659.25, 523.25, 659.25, 783.99, 659.25, 523.25, 440.0, 523.25],
      [523.25, 440.0, 523.25, 659.25, 523.25, 440.0, 392.0, 440.0],
      [587.33, 523.25, 587.33, 698.46, 587.33, 523.25, 440.0, 392.0],
      [392.0, 440.0, 523.25, 587.33, 659.25, 587.33, 523.25, 392.0],
    ],
  },
  {
    id: "midnight-rain",
    name: "ミッドナイトレイン",
    description: "Cm–Ab–Eb–Bb の雨の夜らしいしっとりしたループ。",
    source: { kind: "shop", price: 800 },
    chords: [
      [130.81, 155.56, 196.0], // Cm
      [103.83, 130.81, 155.56], // Ab
      [77.78, 116.54, 155.56], // Eb
      [116.54, 146.83, 174.61], // Bb
    ],
    melody: [
      [622.25, 622.25, 523.25, 466.16, 392.0, 466.16, 523.25, 622.25],
      [523.25, 466.16, 392.0, 349.23, 311.13, 349.23, 392.0, 466.16],
      [466.16, 523.25, 622.25, 523.25, 466.16, 392.0, 349.23, 311.13],
      [349.23, 392.0, 466.16, 523.25, 622.25, 523.25, 466.16, 392.0],
    ],
  },
  {
    id: "festival-beat",
    name: "フェスティバルビート",
    description: "C–F–G–F のお祭りらしい弾むループ。",
    source: { kind: "shop", price: 800 },
    chords: [
      [130.81, 164.81, 196.0], // C
      [87.31, 110.0, 130.81], // F
      [98.0, 123.47, 146.83], // G
      [87.31, 110.0, 130.81], // F
    ],
    melody: [
      [523.25, 523.25, 659.25, 659.25, 783.99, 783.99, 659.25, 523.25],
      [440.0, 440.0, 523.25, 523.25, 659.25, 659.25, 587.33, 440.0],
      [392.0, 392.0, 523.25, 523.25, 587.33, 587.33, 659.25, 659.25],
      [784.0, 659.25, 587.33, 523.25, 440.0, 523.25, 659.25, 783.99],
    ],
  },
  {
    id: "snowfall-waltz",
    name: "スノーフォールワルツ",
    description: "F–C–Dm–Bb の雪のように静かなループ。",
    source: { kind: "shop", price: 800 },
    chords: [
      [87.31, 110.0, 130.81], // F
      [130.81, 164.81, 196.0], // C
      [146.83, 174.61, 220.0], // Dm
      [116.54, 146.83, 174.61], // Bb
    ],
    melody: [
      [880.0, 698.46, 880.0, 1046.5, 880.0, 698.46, 587.33, 698.46],
      [783.99, 659.25, 783.99, 1046.5, 783.99, 659.25, 523.25, 587.33],
      [698.46, 587.33, 698.46, 880.0, 698.46, 587.33, 523.25, 440.0],
      [466.16, 587.33, 698.46, 783.99, 698.46, 587.33, 523.25, 466.16],
    ],
  },
  {
    id: "cosmic-voyage",
    name: "コズミックボヤージュ",
    description: "Bm–G–D–A の宇宙を旅するような壮大なループ。",
    source: { kind: "shop", price: 1000 },
    chords: [
      [123.47, 146.83, 196.0], // Bm
      [98.0, 123.47, 146.83], // G
      [73.42, 110.0, 146.83], // D
      [110.0, 130.81, 164.81], // A
    ],
    melody: [
      [587.33, 698.46, 880.0, 698.46, 587.33, 523.25, 587.33, 698.46],
      [659.25, 783.99, 659.25, 523.25, 440.0, 523.25, 659.25, 783.99],
      [587.33, 659.25, 783.99, 880.0, 783.99, 659.25, 587.33, 523.25],
      [440.0, 523.25, 587.33, 659.25, 783.99, 659.25, 587.33, 440.0],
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

/**
 * ロビーBGMのランダム抽選（L-11・21巡。本家のロッカー「…」メニュー
 * 「ランダムで再生」に相当）。所持曲（getOwnedLobbyBgmTrackIds）から
 * 1曲を一様ランダムで選ぶ。装備中の曲は変えない（選んだ曲を流すかどうかは
 * 呼び出し側＝ロビー表示側が決める）。rng・ownedIds はテスト用の注入口で、
 * 省略時は Math.random・所持曲一覧を使う。所持曲が空になることは無い
 * （default は常に所持）が、念のため空なら "default" を返す。
 */
export function pickRandomLobbyBgmTrackId(
  rng: () => number = Math.random,
  ownedIds: string[] = getOwnedLobbyBgmTrackIds(),
): string {
  if (ownedIds.length === 0) return "default";
  const idx = Math.min(ownedIds.length - 1, Math.floor(rng() * ownedIds.length));
  return ownedIds[idx];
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

// ---- Moments の曲選択（17巡 N-4・本家 v34.00） ----
// ロッカーの Game Moments で「バスから降りるときのイントロ音楽」と
// 「ビクトリーロイヤル時のセレブレーション音楽」を別々に選ぶ。
// 未選択（保存なし＝null）のときは装備中のロビーBGMを使う（従来通り）。
// 選べるのは所持中のトラックだけ（ロビーBGMと同じアンロック制）。
// 保存先：localStorage `xcord:fortnite-moments-intro-track`／
// `xcord:fortnite-moments-celebration-track`（トラック id 文字列）。
const MOMENTS_INTRO_TRACK_KEY = "xcord:fortnite-moments-intro-track";
const MOMENTS_CELEBRATION_TRACK_KEY = "xcord:fortnite-moments-celebration-track";

/** Moments のスロット（"intro"＝バス降下時、"celebration"＝ビクトリーロイヤル時）。 */
export type MomentsSlot = "intro" | "celebration";

function momentsTrackKey(slot: MomentsSlot): string {
  return slot === "intro" ? MOMENTS_INTRO_TRACK_KEY : MOMENTS_CELEBRATION_TRACK_KEY;
}

/**
 * Moments で選ばれたトラック id。未選択（ロビーBGM追従）・無効な id・
 * 未所持の曲のときは null を返す。
 */
export function getMomentsTrackId(slot: MomentsSlot): string | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(momentsTrackKey(slot));
    if (!raw) return null;
    if (!LOBBY_BGM_TRACKS.some((t) => t.id === raw)) return null;
    if (!isLobbyBgmTrackOwned(raw)) return null;
    return raw;
  } catch {
    return null;
  }
}

/** Moments のイントロ音楽に選ばれたトラック id（未選択なら null）。 */
export function getMomentsIntroTrackId(): string | null {
  return getMomentsTrackId("intro");
}

/** Moments のセレブレーション音楽に選ばれたトラック id（未選択なら null）。 */
export function getMomentsCelebrationTrackId(): string | null {
  return getMomentsTrackId("celebration");
}

/**
 * Moments の曲を選ぶ。id が null のときは選択を消してロビーBGM追従に戻す。
 * 存在しない曲・未所持の曲は選べず false を返す。
 */
export function setMomentsTrackId(slot: MomentsSlot, id: string | null): boolean {
  if (id !== null) {
    if (!LOBBY_BGM_TRACKS.some((t) => t.id === id)) return false;
    if (!isLobbyBgmTrackOwned(id)) return false;
  }
  try {
    if (typeof window !== "undefined") {
      if (id === null) window.localStorage.removeItem(momentsTrackKey(slot));
      else window.localStorage.setItem(momentsTrackKey(slot), id);
    }
  } catch {
    // 保存できなくても選択自体は次回起動まで反映しない（次バーから読む）。
  }
  return true;
}

/** Moments のイントロ音楽を選ぶ（null＝ロビーBGM追従）。 */
export function setMomentsIntroTrackId(id: string | null): boolean {
  return setMomentsTrackId("intro", id);
}

/** Moments のセレブレーション音楽を選ぶ（null＝ロビーBGM追従）。 */
export function setMomentsCelebrationTrackId(id: string | null): boolean {
  return setMomentsTrackId("celebration", id);
}

/**
 * Moments で実際に流すトラック。選ばれた所持中の曲があればそれを、
 * 未選択・無効なときは装備中のロビーBGMを返す。
 */
export function resolveMomentsTrack(slot: MomentsSlot): LobbyBgmTrack {
  const id = getMomentsTrackId(slot);
  if (id) {
    const track = LOBBY_BGM_TRACKS.find((t) => t.id === id);
    if (track) return track;
  }
  return getLobbyBgmTrack();
}

/** Moments のイントロ音楽として流すトラック。 */
export function getMomentsIntroTrack(): LobbyBgmTrack {
  return resolveMomentsTrack("intro");
}

/** Moments のセレブレーション音楽として流すトラック。 */
export function getMomentsCelebrationTrack(): LobbyBgmTrack {
  return resolveMomentsTrack("celebration");
}

/**
 * Moments で選ばれた曲を BGM スケジューラに一時的に使わせるための上書き。
 * null＝装備中のロビーBGM。stopLobbyBgm() で消える（ロビーに戻る・
 * 次の試合開始時に、ロビーBGMへ戻る）。小節ごとに読むため、再生中の
 * 切り替えも次の小節から反映される。
 */
let bgmTrackOverride: LobbyBgmTrack | null = null;

/** 現在の BGM トラック上書き（Moments 用。プローブ・デバッグ用）。 */
export function getBgmTrackOverride(): LobbyBgmTrack | null {
  return bgmTrackOverride;
}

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

// ---- BGM 編曲エンジン（2026-12-19 作り直し） ----
// 旧編曲の問題：60BPM・純音サイン波のメロディ＋三角波パッド＋全音符ベース
// だけ。ドラム無し、リバーブ／ディレイ無し、ステレオ幅無し、音量も
// 0.035〜0.05（master 0.5 × music 0.8 で実効 0.014〜0.02）と極小で、
// 「音楽」ではなく電子音の羅列に聞こえた。
// 新編曲：96BPM。キック／スネア（クラップ）／ハット、シンコペーション
// するベース、デチューンしたノコギリ波パッド（ローパス＋ゆっくりした
// アタック、9th／7th のテンション追加）、プラック系メロディ（休符と
// 強弱、付点8分ディレイ＋リバーブ送り）、オフビートのコードスタブ。
// トラック定義（chords／melody）は従来のまま使うため、入手経路・装備・
// Moments の仕組みは無変更。Low 音質では層を減らし送りも切る。

/** 音楽用リバーブ／ディレイを遅延生成する（High のみ。1回だけ）。 */
function ensureMusicFx(): void {
  if (!ctx || !musicFxIn || musicReverbSend) return;
  if (!isReverbEnabled()) return;
  try {
    // リバーブ：2.6秒の指数減衰ノイズIR（ステレオで左右を変える）。
    const convolver = ctx.createConvolver();
    const len = Math.floor(ctx.sampleRate * 2.6);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
      }
    }
    convolver.buffer = ir;
    const revGain = ctx.createGain();
    revGain.gain.value = 0.5;
    musicReverbSend = ctx.createGain();
    musicReverbSend.gain.value = 1;
    musicReverbSend.connect(convolver);
    convolver.connect(revGain);
    revGain.connect(musicFxIn);
    // ディレイ：付点8分（96BPM で 0.46875秒）。戻りはローパスで暗くし、
    // フィードバック 0.34 で 3〜4 回の山びこにする。
    const delay = ctx.createDelay(1);
    delay.delayTime.value = (LOBBY_BGM_BAR_SECONDS / 8) * 1.5;
    const fbFilter = ctx.createBiquadFilter();
    fbFilter.type = "lowpass";
    fbFilter.frequency.value = 2600;
    const fbGain = ctx.createGain();
    fbGain.gain.value = 0.34;
    const delayGain = ctx.createGain();
    delayGain.gain.value = 0.32;
    musicDelaySend = ctx.createGain();
    musicDelaySend.gain.value = 1;
    musicDelaySend.connect(delay);
    delay.connect(fbFilter);
    fbFilter.connect(fbGain);
    fbGain.connect(delay);
    delay.connect(delayGain);
    delayGain.connect(musicFxIn);
  } catch {
    musicReverbSend = null;
    musicDelaySend = null;
  }
}

interface MusicNoteOpts {
  type?: OscillatorType;
  /** ローパスのカットオフ（Hz）。省略時はフィルタなし。 */
  cutoff?: number;
  /** アタック（秒）。既定 0.005。 */
  attack?: number;
  /** ステレオ位置 -1..1。 */
  pan?: number;
  /** リバーブ送り量 0..1。 */
  reverb?: number;
  /** ディレイ送り量 0..1。 */
  delay?: number;
  /** デチューン（セント）。指定時は ± の2声にする。 */
  detunePair?: number;
  /** 持続音（パッド用）。dur の8割まで音量を保ってから離す。 */
  sustain?: boolean;
}

/** BGM 用の1音（絶対時刻 t0・秒）。musicBus へ送り、必要なら FX 送りも付ける。 */
function musicNote(
  freq: number,
  t0: number,
  dur: number,
  vol: number,
  opts: MusicNoteOpts = {},
): void {
  if (!ctx || !musicBus) return;
  const out = ctx.createGain();
  out.gain.value = 1;
  let head: AudioNode = out;
  if (opts.cutoff) {
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = opts.cutoff;
    filter.Q.value = 0.4;
    out.connect(filter);
    head = filter;
  }
  if (opts.pan !== undefined && typeof ctx.createStereoPanner === "function") {
    const panner = ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, opts.pan));
    head.connect(panner);
    head = panner;
  }
  head.connect(musicBus);
  if (opts.reverb && musicReverbSend) {
    const send = ctx.createGain();
    send.gain.value = opts.reverb;
    head.connect(send);
    send.connect(musicReverbSend);
  }
  if (opts.delay && musicDelaySend) {
    const send = ctx.createGain();
    send.gain.value = opts.delay;
    head.connect(send);
    send.connect(musicDelaySend);
  }
  const attack = opts.attack ?? 0.005;
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.exponentialRampToValueAtTime(Math.max(0.0001, vol), t0 + attack);
  if (opts.sustain) {
    env.gain.setTargetAtTime(vol * 0.85, t0 + attack, dur / 2);
    env.gain.setTargetAtTime(0.0001, t0 + dur * 0.82, 0.22);
  } else {
    env.gain.setTargetAtTime(0.0001, t0 + attack, Math.max(0.03, dur / 3.2));
  }
  env.connect(out);
  const detunes = opts.detunePair ? [-opts.detunePair, opts.detunePair] : [0];
  for (const cents of detunes) {
    const osc = ctx.createOscillator();
    osc.type = opts.type ?? "sine";
    osc.frequency.setValueAtTime(Math.max(1, freq), t0);
    osc.detune.value = cents;
    osc.connect(env);
    osc.start(t0);
    osc.stop(t0 + dur + 0.4);
  }
}

/** BGM 用のノイズ1発（ハット／スネア）。musicBus 直結で声数制限の対象外。 */
function musicNoise(
  t0: number,
  dur: number,
  vol: number,
  filterType: BiquadFilterType,
  filterFreq: number,
  pan = 0,
): void {
  if (!ctx || !musicBus) return;
  const buf = getNoiseBuffer();
  if (!buf) return;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  src.playbackRate.value = 1;
  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.value = filterFreq;
  filter.Q.value = 0.8;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0001, vol), t0 + 0.003);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filter);
  filter.connect(g);
  if (pan !== 0 && typeof ctx.createStereoPanner === "function") {
    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;
    g.connect(panner);
    panner.connect(musicBus);
  } else {
    g.connect(musicBus);
  }
  src.start(t0);
  src.stop(t0 + dur + 0.05);
}

/** キック（サイン波のピッチドロップ）。 */
function musicKick(t0: number, vol: number): void {
  if (!ctx || !musicBus) return;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(128, t0);
  osc.frequency.exponentialRampToValueAtTime(44, t0 + 0.11);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.24);
  osc.connect(g);
  g.connect(musicBus);
  osc.start(t0);
  osc.stop(t0 + 0.3);
}

function scheduleBgmBar(barIndex: number, barStart: number): void {
  if (!ctx) return;
  ensureMusicFx();
  // トラックは小節ごとに読み直す（ロッカーでの変更を再生中に反映する）。
  // Moments の上書き（勝利・バス降下時）があるときはそちらを優先する。
  const track = bgmTrackOverride ?? getLobbyBgmTrack();
  const chord = track.chords[barIndex % track.chords.length];
  const mel = track.melody[barIndex % track.melody.length];
  const bar = LOBBY_BGM_BAR_SECONDS;
  const beat = bar / 4;
  const eighth = bar / 8;
  const rich = isReverbEnabled();
  const root = chord[0];
  // コードの長短（ルート→3度の比）からテンションを決める。
  const thirdRatio = chord[1] / root;
  const isMinor = thirdRatio < 1.22;
  const seventh = root * 2 * (isMinor ? 1.782 : 1.888); // b7 / maj7
  const ninth = root * 2 * 1.122; // 9th

  // パッド：1オクターブ上のボイシング＋テンション。デチューンした
  // ノコギリ波をローパスで丸め、ゆっくり立ち上げる（旧：三角波の全音符）。
  const padNotes = rich
    ? [chord[0] * 2, chord[1] * 2, chord[2] * 2, seventh, ninth]
    : [chord[0] * 2, chord[1] * 2];
  padNotes.forEach((freq, i) => {
    musicNote(freq, barStart, bar + 0.3, i < 3 ? 0.02 : 0.01, {
      type: "sawtooth",
      cutoff: 1150,
      attack: 0.45,
      sustain: true,
      pan: (i - (padNotes.length - 1) / 2) * 0.22,
      detunePair: rich ? 7 : undefined,
      reverb: rich ? 0.55 : 0,
    });
  });

  // ベース：8分のシンコペーション（ルート中心、4拍目裏で5度／オクターブ）。
  const bassPattern: (number | null)[] = [
    1, null, 1, null, 1, null, 1.5, 2,
  ];
  bassPattern.forEach((mult, i) => {
    if (mult === null) return;
    const t0 = barStart + i * eighth;
    musicNote(root * mult, t0, eighth * 1.7, 0.16, { type: "sine" });
    musicNote(root * mult * 2, t0, eighth * 0.9, 0.035, {
      type: "triangle",
      cutoff: 700,
    });
  });

  // ドラム：キック 1・3拍目（＋4拍目裏のゴースト）、スネア 2・4拍目、
  // ハットは8分裏拍中心で控えめに（ノイズ感を出さない音量）。
  musicKick(barStart, 0.5);
  musicKick(barStart + beat * 2, 0.46);
  if (rich) musicKick(barStart + beat * 3.5, 0.22);
  for (const b of [1, 3]) {
    const t0 = barStart + beat * b;
    musicNoise(t0, 0.13, 0.11, "bandpass", 1900);
    musicNoise(t0, 0.05, 0.05, "highpass", 5200);
    musicNote(196, t0, 0.09, 0.05, { type: "triangle" });
  }
  if (rich) {
    for (let i = 0; i < 8; i++) {
      const offbeat = i % 2 === 1;
      musicNoise(
        barStart + i * eighth,
        offbeat ? 0.09 : 0.04,
        offbeat ? 0.045 : 0.02,
        "highpass",
        7800,
        offbeat ? 0.25 : -0.25,
      );
    }
  }

  // コードスタブ：2拍目裏・4拍目裏に短く（ファンク寄りの押し）。
  if (rich) {
    for (const at of [beat * 1.5, beat * 3.5]) {
      chord.forEach((freq, i) => {
        musicNote(freq * 4, barStart + at, 0.16, 0.02, {
          type: "triangle",
          cutoff: 2400,
          pan: (i - 1) * 0.3,
          reverb: 0.3,
        });
      });
    }
  }

  // メロディ：プラック（三角波＋オクターブ上のサイン）。全8分を埋めず、
  // 決定的な休符パターンでフレーズにする。4小節目は1オクターブ上げて
  // ループの山を作る。ディレイ＋リバーブで奥行きを付ける。
  const restPattern = [false, false, true, false, false, true, false, false];
  const octaveUp = barIndex % track.chords.length === track.chords.length - 1;
  mel.forEach((freq, i) => {
    if (restPattern[i] && i !== 0) return;
    const f = octaveUp ? freq * 2 : freq;
    const accent = i % 2 === 0;
    const t0 = barStart + i * eighth;
    musicNote(f, t0, eighth * 2.4, accent ? 0.13 : 0.095, {
      type: "triangle",
      cutoff: 3200,
      pan: 0.08,
      reverb: rich ? 0.4 : 0,
      delay: rich ? 0.5 : 0,
    });
    if (rich) {
      musicNote(f * 2, t0, eighth * 1.4, 0.028, {
        type: "sine",
        pan: -0.12,
        reverb: 0.5,
        delay: 0.4,
      });
    }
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
  // 通常のロビーBGMとして開始するときは Moments イントロ扱いをやめる
  // （イントロの自動停止タイマーがロビーのBGMを止めないように）。
  // startBusDropIntro はこの呼び出しのあとで改めて active にするため、
  // イントロ自体はこのクリアでは止まらない。
  stopMomentIntroTimerOnly();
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

/** ロビー BGM を停止する（試合開始時・ロビー離脱時に呼ぶ）。
 * Moments のイントロ再生中なら、その自動停止タイマーも消す
 * （ロビーに戻った直後にイントロのタイマーが BGM を止めないように）。
 * Moments のトラック上書きも消して、次に流れる BGM を装備中の
 * ロビーBGMに戻す。 */
export function stopLobbyBgm(): void {
  stopMomentIntroTimerOnly();
  bgmTrackOverride = null;
  if (bgmTimer !== null) {
    clearInterval(bgmTimer);
    bgmTimer = null;
  }
}

// ---- Moments（2330 #14・17巡 N-4） ----
// 本家 v34.00 以降、ジャムトラックは Moments として「バスから降りるときの
// イントロ音楽」と「ビクトリーロイヤル時のセレブレーション音楽」にも装備
// できる。xcord には実曲（ジャムトラック）が無いため、装備中のロビーBGM
// （自作シンセループ）をそのまま Moments の音楽として使う。
// ロッカーの Moments 欄でイントロ／セレブレーションを別々に選べる
// （getMomentsTrackId／setMomentsTrackId。未選択ならロビーBGM追従）。
// 選んだ曲は BGM スケジューラへの一時的な上書き（bgmTrackOverride）で
// 流し、stopLobbyBgm() でロビーBGMへ戻る。
// ・セレブレーション：勝利ファンファーレ（victory・約4.7秒）のあと、
//   選ばれたセレブレーション音楽を流す（勝利画面にいる間は流れ続ける）。
// ・イントロ：バスから降りた瞬間に選ばれたイントロ音楽を1ループ（10秒）だけ
//   流し、自動で止める（試合中に BGM が流れ続けない＝本家BRと同じ）。

/** Moments イントロの長さ（秒。ロビーBGM 1ループ＝4小節×2.5秒）。 */
export const MOMENT_INTRO_SECONDS = LOBBY_BGM_BAR_SECONDS * 4;

let momentIntroTimer: ReturnType<typeof setTimeout> | null = null;
let momentIntroActive = false;

/** Moments イントロのタイマーだけ消す（BGM 自体は止めない）。 */
function stopMomentIntroTimerOnly(): void {
  if (momentIntroTimer !== null) {
    clearTimeout(momentIntroTimer);
    momentIntroTimer = null;
  }
  momentIntroActive = false;
}

/** Moments イントロが再生中か（自動停止までの間だけ true）。 */
export function isMomentIntroPlaying(): boolean {
  return momentIntroActive;
}

/**
 * ビクトリーロイヤルのセレブレーション音楽を開始する。
 * 勝利ファンファーレ（約4.7秒）を鳴らし、Moments で選ばれた
 * セレブレーション音楽（未選択なら装備中のロビーBGM）を流す
 * （勝利画面にいる間は流れ続ける。ロビーに戻る・次の試合開始時に止まる）。
 */
export function startVictoryCelebration(): void {
  playSound("victory");
  stopMomentIntroTimerOnly();
  bgmTrackOverride = getMomentsCelebrationTrack();
  startLobbyBgm();
}

// ---- ミュージカルコントレイル（B-10・2026-11-27 1502 Team B） ----
// 本家 Moments（Chapter 6 Season 2〜）「Musical Contrails will override
// Intro Music when the player is dropping from the Battle Bus」。
// コントレイル定義（fortniteCosmetics.ts の ContrailDef）への musicTrackId
// 追加は Team A の所有ファイルのため次ラウンド送り。ここではコントレイルID→
// 音楽トラックID の登録先（レジストリ）と、バス降下時の解決（resolve／
// startBusDropIntro の上書き判定）という「上書きの仕組みまで」を作る。
// 登録先は空のままにする：ライセンス曲の音源はリポジトリに存在せず、実在の
// 曲の音をシンセで捏造してはいけない。音源（ジャムトラック／実曲）が用意
// できたら registerMusicalContrailTrack で登録し、playMusicalContrailTrack
// を実音源の再生に差し替えること。現状は playMusicalContrailTrack が常に
// false を返し、startBusDropIntro は既定のロビーBGMイントロにフォールバックする。

/** ミュージカルコントレイルの登録先（コントレイルID → 音楽トラックID）。空から始める。 */
const musicalContrailTracks = new Map<string, string>();

/** ミュージカルコントレイルのトラックを登録する（実音源が用意できてから呼ぶこと）。 */
export function registerMusicalContrailTrack(contrailId: string, trackId: string): void {
  if (typeof contrailId !== "string" || contrailId === "") return;
  if (typeof trackId !== "string" || trackId === "") return;
  musicalContrailTracks.set(contrailId, trackId);
}

/** コントレイルIDに登録された音楽トラックID（未登録なら null）。 */
export function getMusicalContrailTrack(contrailId: string): string | null {
  return musicalContrailTracks.get(contrailId) ?? null;
}

/**
 * バス降下時のイントロ音楽を解決する（純粋関数・テスト可能）。
 * ミュージカルコントレイル装備時（登録あり）はそのトラックで上書きし、
 * それ以外は従来のロビーBGMイントロになる。
 */
export function resolveBusDropIntroMusic(
  contrailId?: string | null,
): { kind: "lobby-bgm" } | { kind: "musical-contrail"; trackId: string } {
  const trackId =
    typeof contrailId === "string" ? getMusicalContrailTrack(contrailId) : null;
  if (trackId) return { kind: "musical-contrail", trackId };
  return { kind: "lobby-bgm" };
}

/**
 * ミュージカルコントレイルのトラックを再生する。実音源が無いため現状は
 * 常に false（再生しなかった）を返す。実在の曲の音を捏造しないための
 * 明示的な未実装：音源が用意できたらここを実再生に差し替えること。
 */
export function playMusicalContrailTrack(_trackId: string): boolean {
  void _trackId;
  return false;
}

/**
 * バス降下時のイントロ音楽を開始する。装備中のロビーBGMを1ループ
 * （10秒）だけ流し、自動で止める。すでに再生中なら何もしない。
 * ロビーBGM がオフの設定でも鳴らさない（設定を尊重する）。
 * contrailId（任意）：装備中のコントレイルID。ミュージカルコントレイルが
 * 登録されていればそのトラックで上書きする（B-10）。実音源が無い現状は
 * 再生に失敗するため、既定のロビーBGMイントロにフォールバックする。
 */
export function startBusDropIntro(contrailId?: string | null): void {
  if (momentIntroActive) return;
  if (!getLobbyBgmEnabled()) return;
  const resolved = resolveBusDropIntroMusic(contrailId);
  if (resolved.kind === "musical-contrail") {
    // 実音源が用意できたらここで playMusicalContrailTrack が true を返し、
    // イントロとしてそのトラックが流れる。現状は false のためフォールバックする。
    if (playMusicalContrailTrack(resolved.trackId)) {
      momentIntroActive = true;
      momentIntroTimer = setTimeout(() => {
        momentIntroActive = false;
        momentIntroTimer = null;
        stopLobbyBgm();
      }, MOMENT_INTRO_SECONDS * 1000);
      return;
    }
  }
  // Moments のイントロ曲を上書きしてから BGM を開始する（未選択なら装備中の
  // ロビーBGM）。startLobbyBgm 内で1小節目が即スケジュールされるため、
  // 上書きは開始より先に行う。ミュージカルコントレイルが再生された場合は
  // この分岐に来ない。
  bgmTrackOverride = getMomentsIntroTrack();
  if (!startLobbyBgm()) {
    // 開始に失敗したら上書きを残さない（次に流れる BGM がイントロ曲にならないように）。
    bgmTrackOverride = null;
    return;
  }
  momentIntroActive = true;
  momentIntroTimer = setTimeout(() => {
    momentIntroActive = false;
    momentIntroTimer = null;
    stopLobbyBgm();
  }, MOMENT_INTRO_SECONDS * 1000);
}

/** Moments イントロを止める（BGM が流れていたら一緒に止める）。 */
export function stopMomentIntro(): void {
  stopMomentIntroTimerOnly();
  stopLobbyBgm();
}

// ---- エモート音楽（2026-11-25 エモート・音班） ----
// ダンスエモートの音楽は1フレーズ（2秒）をループ再生する。
// ロビープレビューと試合中のどちらからでも start/stop する。
// 音楽バスを通るため、音楽スライダー・ミュートと連動する。

/** 勝利ファンファーレ `victory` の長さ（秒。2330 #14：本家約4.7秒相当）。 */
export const VICTORY_FANFARE_SECONDS = 4.7;

/** エモート音楽の1フレーズの長さ（秒）。playSound の各音と対応させる。 */
export const EMOTE_MUSIC_SECONDS: Partial<Record<SoundName, number>> = {
  "emote-dance": 2.0,
  "emote-floss": 2.0,
  "emote-robot": 2.0,
};

// ---- エモート音楽（2026-11-25 エモート・音班／2330 #22） ----
// ダンスエモートの音楽は1フレーズ（2秒）をループ再生する。
// ロビープレビューと試合中のどちらからでも start/stop する。
// 音楽バスを通るため、音楽スライダー・ミュートと連動する。
// 2330 #22：spin・secret-dance・bow・laugh に専用ループを付け、
// エモート→音楽の対応表 EMOTE_MUSIC をここに置く。新しい SoundName を
// 増やさず（fortniteTypes.ts は他班と共有のため触らない）、4曲は
// tone()/noise() 直書きのパターンとして鳴らす（playEmoteMusicPattern）。
// 既存3曲（dance/floss/robot）は従来通り playSound 経由。

/** EMOTE_MUSIC の値になれる、新規パターン4曲のキー。 */
export type EmoteMusicPatternId =
  | "emote-spin"
  | "emote-secret-dance"
  | "emote-bow"
  | "emote-laugh";

/** エモート音楽のキー：既存の SoundName か、新規パターン4曲のキー。 */
export type EmoteMusicKey = SoundName | EmoteMusicPatternId;

/**
 * エモートID → 音楽の対応表（2330 #22）。全10エモート分。
 * dance/floss/robot は既存ループ、cheer/taunt/wave は既存の効果音、
 * spin・secret-dance・bow・laugh は新規の専用ループ。
 * 試合中（FortniteGame.tsx）とロビープレビュー（FortniteLobby.tsx）は
 * どちらもこの表だけを見て音楽を決める（流用・無音を出さないため）。
 */
export const EMOTE_MUSIC: Readonly<Record<string, EmoteMusicKey>> = {
  wave: "emote-wave",
  cheer: "emote-cheer",
  dance: "emote-dance",
  taunt: "emote-taunt",
  floss: "emote-floss",
  robot: "emote-robot",
  bow: "emote-bow",
  laugh: "emote-laugh",
  spin: "emote-spin",
  "secret-dance": "emote-secret-dance",
};

/** エモートIDに対応する音楽キー。未登録のIDなら null。 */
export function emoteMusicFor(emoteId: string): EmoteMusicKey | null {
  return EMOTE_MUSIC[emoteId] ?? null;
}

/** 新規パターン4曲の1フレーズの長さ（秒）。 */
export const EMOTE_MUSIC_PATTERN_SECONDS: Readonly<
  Record<EmoteMusicPatternId, number>
> = {
  "emote-spin": 2.0,
  "emote-secret-dance": 2.0,
  "emote-bow": 2.0,
  "emote-laugh": 2.0,
};

/** 音楽キーの1フレーズの長さ（秒）。ループ間隔に使う。 */
export function emoteMusicSeconds(key: EmoteMusicKey): number {
  if (key in EMOTE_MUSIC_PATTERN_SECONDS) {
    return EMOTE_MUSIC_PATTERN_SECONDS[key as EmoteMusicPatternId];
  }
  return EMOTE_MUSIC_SECONDS[key as SoundName] ?? 2.0;
}

/**
 * 新規パターン4曲の1フレーズを鳴らす（シンセ直書き）。
 * dest 省略時は効果音バス。ボット用に volume/pan 付きの dest を渡す
 * こともある（playEmoteMusicPhrase が作る）。
 */
function playEmoteMusicPattern(
  pattern: EmoteMusicPatternId,
  dest?: AudioNode | null,
): void {
  switch (pattern) {
    case "emote-spin":
      // スピンダンスの音楽（2秒・回転するような上昇→下降アルペジオ。
      // dance の矩形波 220Hz 系とは別物にするため三角波＋高めの音程）。
      tone(440, 0.22, "triangle", 0.14, 0, undefined, dest);
      tone(554, 0.22, "triangle", 0.14, 0.25, undefined, dest);
      tone(659, 0.22, "triangle", 0.14, 0.5, undefined, dest);
      tone(880, 0.22, "triangle", 0.14, 0.75, undefined, dest);
      tone(659, 0.22, "triangle", 0.14, 1.0, undefined, dest);
      tone(554, 0.22, "triangle", 0.14, 1.25, undefined, dest);
      tone(440, 0.22, "triangle", 0.14, 1.5, undefined, dest);
      tone(554, 0.22, "triangle", 0.14, 1.75, undefined, dest);
      tone(110, 0.95, "sine", 0.16, 0, 130, dest);
      tone(110, 0.95, "sine", 0.16, 1.0, 130, dest);
      break;
    case "emote-secret-dance":
      // ひみつのダンスの音楽（2秒・少し怪しいマイナーのグルーヴ。
      // やわらかいサイン波＋短いベースで、他のダンスと聞き分ける）。
      tone(392, 0.24, "sine", 0.16, 0, undefined, dest);
      tone(466, 0.24, "sine", 0.16, 0.25, undefined, dest);
      tone(523, 0.24, "sine", 0.16, 0.5, undefined, dest);
      tone(622, 0.24, "sine", 0.16, 0.75, undefined, dest);
      tone(523, 0.24, "sine", 0.16, 1.0, undefined, dest);
      tone(466, 0.24, "sine", 0.16, 1.25, undefined, dest);
      tone(392, 0.24, "sine", 0.16, 1.5, undefined, dest);
      tone(311, 0.24, "sine", 0.16, 1.75, undefined, dest);
      tone(98, 0.45, "triangle", 0.14, 0, undefined, dest);
      tone(98, 0.45, "triangle", 0.14, 1.0, undefined, dest);
      break;
    case "emote-bow":
      // お辞儀の音楽（2秒・丁寧なベルのチャイム。短いワンショット用に
      // 静かで、dance 系のグルーヴとは別物にする）。
      tone(880, 0.5, "sine", 0.16, 0, undefined, dest);
      tone(1174, 0.7, "sine", 0.14, 0.25, undefined, dest);
      tone(1568, 0.9, "sine", 0.1, 0.5, undefined, dest);
      tone(880, 0.4, "triangle", 0.06, 0.25, undefined, dest);
      break;
    case "emote-laugh":
      // 爆笑の音楽（2秒・ゲラゲラという笑い声風の下降ブリップ×2＋
      // ノイズの笑い。wave/cheer のやわらかい音とは別物にする）。
      tone(700, 0.09, "square", 0.12, 0, 650, dest);
      tone(650, 0.09, "square", 0.12, 0.12, 600, dest);
      tone(600, 0.09, "square", 0.12, 0.24, 550, dest);
      tone(550, 0.12, "square", 0.12, 0.36, 500, dest);
      tone(700, 0.09, "square", 0.12, 1.0, 650, dest);
      tone(650, 0.09, "square", 0.12, 1.12, 600, dest);
      tone(600, 0.09, "square", 0.12, 1.24, 550, dest);
      tone(550, 0.12, "square", 0.12, 1.36, 500, dest);
      noise(0.12, 0.08, "bandpass", 1800, 0.1, 2, dest);
      noise(0.12, 0.08, "bandpass", 1800, 1.1, 2, dest);
      break;
  }
}

/**
 * 音楽キー1フレーズ分を鳴らす。既存の SoundName は playSound 経由、
 * 新規パターン4曲は playEmoteMusicPattern 経由。
 * 29巡 N-16：公式 v1.10 パッチノート「All audio for the dance emote is
 * now adjusted with the SFX slider instead of Music」通り、既定の送り先は
 * 効果音バス（sfxBus）。従来は musicBus が既定で、自分の4曲だけ Music
 * スライダー連動になる不整合があった。opts 付き（ボット用）は従来通り
 * その場で作るゲイン＋パンナー経由で効果音バスへ。
 * 注意：Music スライダー 0 のユーザーは、今まで聞こえていた自分の4曲が
 * 聞こえなくなる（SFX スライダー 0 なら逆に聞こえなくなる。本家通り）。
 * 音量は旧エモート（playSound 経由・SFX バス）と同じバス・同じ扱いのため
 * 聞こえ方は揃う。
 */
export function playEmoteMusicPhrase(
  key: EmoteMusicKey,
  opts?: { volume?: number; pan?: number },
): void {
  if (
    key === "emote-spin" ||
    key === "emote-secret-dance" ||
    key === "emote-bow" ||
    key === "emote-laugh"
  ) {
    if (!ctx) return;
    let dest: AudioNode | null = sfxBus ?? musicBus ?? null;
    if (opts !== undefined) {
      const vol =
        opts.volume === undefined ? 1 : Math.max(0, Math.min(1, opts.volume));
      if (vol <= 0) return;
      const pan =
        opts.pan === undefined ? 0 : Math.max(-1, Math.min(1, opts.pan));
      try {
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
        dest = out;
      } catch {
        dest = sfxBus ?? null;
      }
    }
    playEmoteMusicPattern(key, dest);
    return;
  }
  playSound(key, opts);
}

let emoteMusicTimer: ReturnType<typeof setInterval> | null = null;
let emoteMusicKey: EmoteMusicKey | null = null;

export function isEmoteMusicPlaying(): boolean {
  return emoteMusicTimer !== null;
}

/** 再生中のエモート音楽キー（新規パターン4曲も含む。無ければ null）。 */
export function getEmoteMusicKey(): EmoteMusicKey | null {
  return emoteMusicKey;
}

/** 再生中のエモート音楽（既存 SoundName のものだけ。パターン4曲は null）。 */
export function getEmoteMusicName(): SoundName | null {
  if (emoteMusicKey === null) return null;
  if (emoteMusicKey in EMOTE_MUSIC_PATTERN_SECONDS) return null;
  return emoteMusicKey as SoundName;
}

/** エモート音楽のループ再生を開始する（既に再生中なら音を切り替える）。 */
export function startEmoteMusicKey(key: EmoteMusicKey): void {
  stopEmoteMusic();
  emoteMusicKey = key;
  playEmoteMusicPhrase(key);
  const secs = emoteMusicSeconds(key);
  emoteMusicTimer = setInterval(() => {
    if (emoteMusicKey !== null) playEmoteMusicPhrase(emoteMusicKey);
  }, secs * 1000);
}

/**
 * エモート音楽のループ再生を開始する（旧 API・後方互換）。
 * EMOTE_MUSIC_SECONDS に無い音（ワンショット系）はループしないため
 * 何もしない（従来通り）。
 */
export function startEmoteMusic(name: SoundName): void {
  if (EMOTE_MUSIC_SECONDS[name] === undefined) return;
  startEmoteMusicKey(name);
}

/** エモートIDから音楽を引いてループ再生する（EMOTE_MUSIC 表を使う）。 */
export function startEmoteMusicForEmote(emoteId: string): void {
  const key = emoteMusicFor(emoteId);
  if (key === null) return;
  startEmoteMusicKey(key);
}

/** エモート音楽のループ再生を停止する。 */
export function stopEmoteMusic(): void {
  if (emoteMusicTimer !== null) {
    clearInterval(emoteMusicTimer);
    emoteMusicTimer = null;
  }
  emoteMusicKey = null;
}

// ---- ボットのエモート音楽（2026-11-26 0502 #1） ----
// プレイヤーの startEmoteMusic は1曲だけの単一ループだが、ボットは複数人
// 同時に踊るため botId ごとにタイマーを持つ。UI（FortniteGame.tsx）が
// 毎フレーム spatialParams（120m減衰）で距離減衰・パンを計算し、
// start/update に渡す。タイマーは発火のたびに保持中の音量・パンを読むため、
// ボットが近づく／離れると次のフレーズから音量が変わる。
// playSound 経由のため効果音スライダー・ミュートと連動する（プレイヤーの
// エモート音楽と同じバス）。ループしないエモートはここでは扱わず、UI 側で
// playEmoteMusicPhrase を1回だけ鳴らす。2330 #22 からは EMOTE_MUSIC 表
// のキー（新規パターン4曲を含む）で鳴らすため、startBotEmoteMusicKey／
// startBotEmoteMusicForEmote を使うこと。旧 startBotEmoteMusic も残す。

interface BotEmoteMusicEntry {
  /** 再生中の音楽キー（既存 SoundName／新規パターン4曲のどちらも）。 */
  key: EmoteMusicKey;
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
 * 新しい曲で開始する。ワンショット系（EMOTE_MUSIC_SECONDS／
 * EMOTE_MUSIC_PATTERN_SECONDS のどちらにも無いキー）は何もしない。
 * 新規パターン4曲も playEmoteMusicPhrase 経由で鳴らせる。
 */
export function startBotEmoteMusicKey(
  botId: string,
  key: EmoteMusicKey,
  volume: number,
  pan: number,
): void {
  const secs = emoteMusicSeconds(key);
  // ワンショット系のキー（cheer/taunt/wave など）はループしない。
  // 判定は「ループ対象の表に載っているか」で行う。
  const loopable =
    key in EMOTE_MUSIC_PATTERN_SECONDS ||
    EMOTE_MUSIC_SECONDS[key as SoundName] !== undefined;
  if (!loopable) return;
  const existing = botEmoteMusic.get(botId);
  if (existing && existing.key === key) {
    existing.volume = clamp01ForBotMusic(volume);
    existing.pan = clampPanForBotMusic(pan);
    return;
  }
  stopBotEmoteMusic(botId);
  const entry: BotEmoteMusicEntry = {
    key,
    volume: clamp01ForBotMusic(volume),
    pan: clampPanForBotMusic(pan),
    timer: setInterval(() => {
      // 発火時の音量・パンを読む（UI が毎フレーム更新する）。
      playEmoteMusicPhrase(entry.key, {
        volume: entry.volume,
        pan: entry.pan,
      });
    }, secs * 1000),
  };
  botEmoteMusic.set(botId, entry);
  playEmoteMusicPhrase(key, { volume: entry.volume, pan: entry.pan });
}

/**
 * ボットのエモート音楽のループ再生を開始する（旧 API・後方互換）。
 * SoundName をキーとして startBotEmoteMusicKey に委譲する。
 */
export function startBotEmoteMusic(
  botId: string,
  name: SoundName,
  volume: number,
  pan: number,
): void {
  startBotEmoteMusicKey(botId, name, volume, pan);
}

/** ボットのエモートIDから音楽を引いてループ再生する（EMOTE_MUSIC 表を使う）。 */
export function startBotEmoteMusicForEmote(
  botId: string,
  emoteId: string,
  volume: number,
  pan: number,
): void {
  const key = emoteMusicFor(emoteId);
  if (key === null) return;
  startBotEmoteMusicKey(botId, key, volume, pan);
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

/** 指定ボットが再生中のエモート音楽キー（再生中でなければ null）。 */
export function getBotEmoteMusicKey(botId: string): EmoteMusicKey | null {
  return botEmoteMusic.get(botId)?.key ?? null;
}

/** 指定ボットが再生中のエモート音楽（既存 SoundName のものだけ。パターン4曲は null）。 */
export function getBotEmoteMusicName(botId: string): SoundName | null {
  const key = botEmoteMusic.get(botId)?.key ?? null;
  if (key === null) return null;
  if (key in EMOTE_MUSIC_PATTERN_SECONDS) return null;
  return key as SoundName;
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
  /** 再生速度（B-13・ドップラー用。1 = 等速）。 */
  rate: number;
}

let windNoiseBuf: AudioBuffer | null = null;

/**
 * 風ループ専用のピンクノイズ風バッファ（2026-12-19 ノイズ修正）。
 * 従来は白色ノイズ（getNoiseBuffer）をそのままループしていたため、
 * 高域が強く「ザー」というノイズに聞こえたうえ、1秒ごとのループ境界で
 * 波形が不連続になりクリックも混ざった。ここでは低域寄りのピンクノイズを
 * 2秒分生成し、末尾0.1秒を先頭へクロスフェードして境界を消す。
 * 短い効果音（noise()）は従来の白色ノイズのまま（銃声等の質感を変えない）。
 */
function getWindNoiseBuffer(): AudioBuffer | null {
  if (!ctx) return null;
  if (!windNoiseBuf) {
    const len = Math.floor(ctx.sampleRate * 2);
    windNoiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = windNoiseBuf.getChannelData(0);
    // Paul Kellet のピンクノイズ近似フィルタ。
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.22;
    }
    // ループ境界のクロスフェード（末尾を先頭へなじませる）。
    const fade = Math.floor(ctx.sampleRate * 0.1);
    for (let i = 0; i < fade; i++) {
      const t = i / fade;
      data[len - fade + i] = data[len - fade + i] * (1 - t) + data[i] * t;
    }
  }
  return windNoiseBuf;
}

let gliderWind: WindLoop | null = null;
let stormWind: WindLoop | null = null;

function startWindLoop(
  filterType: BiquadFilterType,
  filterFreq: number,
): WindLoop | null {
  if (!ctx || !sfxBus) return null;
  const buf = getWindNoiseBuffer();
  if (!buf) return null;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.value = filterFreq;
  // bandpass のピークを抑えて耳障りな帯域の張り付きを防ぐ。
  filter.Q.value = 0.6;
  const gain = ctx.createGain();
  gain.gain.value = 0.0001;
  src.connect(filter);
  filter.connect(gain);
  gain.connect(sfxBus);
  src.start();
  return { src, gain, level: 0, rate: 1 };
}

function setWindLevel(loop: WindLoop | null, level: number): void {
  if (!loop || !ctx) return;
  const clamped = Math.max(0, Math.min(1, level));
  loop.level = clamped;
  loop.gain.gain.setTargetAtTime(clamped * 0.35, ctx.currentTime, 0.1);
}

/** 風ループの再生速度を設定する（B-13・ドップラー用。0.80〜1.25 にクランプ）。 */
function setWindRate(loop: WindLoop | null, rate: number): void {
  if (!loop || !ctx) return;
  const clamped = Math.max(0.8, Math.min(1.25, Number.isFinite(rate) ? rate : 1));
  loop.rate = clamped;
  try {
    loop.src.playbackRate.setTargetAtTime(clamped, ctx.currentTime, 0.05);
  } catch {
    // 古い実装では playbackRate が無い場合があるため無視する。
  }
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

/**
 * ドップラー率（B-13・2026-11-27 1502 Team B。公式v6.0「Added a doppler
 * pitch effect to the gliding audio」）。純粋関数・テスト可能。
 * relativeSpeed = 音源が聞き手に近づく速度（m/s。正＝接近）。接近するほど
 * 高く（最大 1.25）、遠ざかるほど低く（最小 0.80）なる。1m/s あたり 0.01。
 * 敵グライダーの接近速度はコンポーネント側で計算して渡す（次ラウンド送り。
 * FortniteGame.tsx:4948-4955 のグライダー風ブロック）。
 */
export function dopplerRate(relativeSpeed: number): number {
  if (!Number.isFinite(relativeSpeed)) return 1;
  return Math.max(0.8, Math.min(1.25, 1 + relativeSpeed * 0.01));
}

/** グライダーの風切り音ループを開始する（既に開始済みなら何もしない）。 */
export function startGliderWind(): void {
  if (gliderWind) return;
  initAudio();
  gliderWind = startWindLoop("bandpass", 900);
}

/**
 * グライダーの風切り音の大きさ（0..1。降下速度に連動させる）。
 * doppler（任意）＝ dopplerRate() で計算したドップラー率。渡すと風ループの
 * 再生速度に反映する。渡さなければ前回の率を維持する。
 */
export function setGliderWindLevel(level: number, doppler?: number): void {
  if (!gliderWind) return;
  setWindLevel(gliderWind, level);
  if (doppler !== undefined) setWindRate(gliderWind, doppler);
}

/** グライダー風ループの現在のドップラー率（プローブ・デバッグ用。未開始なら 1）。 */
export function getGliderWindDoppler(): number {
  return gliderWind?.rate ?? 1;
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
  setWindLevel(stormWind, 0.35);
}

export function isStormWindPlaying(): boolean {
  return stormWind !== null;
}

/** ストーム内の風音ループを停止する。 */
export function stopStormWind(): void {
  stormWind = stopWindLoop(stormWind);
}

// ---- バイオーム／環境アンビエント（B-11・2026-11-27 1502 Team B） ----
// 公式v10.00「Ambient sound no longer cuts out when players walk between
// biomes」— バイオームごとにアンビエント音がある。公式v8.10「Removed outdoor
// ambient sounds when gliding」— グライダー中は屋外アンビエント音を除去。
// 音量は 2026-12-19 に大幅に下げた（旧 0.45〜0.55 は白色ノイズ×
// ゲイン0.35×マスター0.5 で常時「ザー」と鳴るノイズに聞こえた。
// 現在 0.12〜0.16＋ピンクノイズで、背景の気配程度に留める）。
// バイオーム判定は fortniteWorld.ts:45-50／fortniteTerrain.ts:86-91 と同じ
// 数値・同じ順番のローカル実装（biomeAt。あちらと同じく並行作業のため
// import ではなくローカルに置く流儀）。ループ自体は既存の startWindLoop 系を
// 再利用し、バイオームごとにフィルタと音量を変える。1ループだけを使い回し、
// バイオームが変わったときだけ作り直す（切れ目は v10.00 の趣旨に反するが、
// クロスフェードは学校のゴミPCへの負荷と相談して次ラウンド以降）。
// 駆動（プレイヤー位置からの biomeAt 呼び出し＋グライダー中の除去）は
// コンポーネント側のため次ラウンド送り（FortniteGame.tsx:4948-4955 の
// グライダー風ブロック付近で、1秒に1回程度の間引きで呼ぶ想定）。

/** バイオーム → アンビエントのフィルタと音量（純粋関数・テスト可能）。 */
export function biomeAmbientParams(biome: BiomeKind): {
  filterType: BiquadFilterType;
  filterFreq: number;
  level: number;
} {
  switch (biome) {
    case "snow":
      // 雪原：こもった低い風（高域を落とす）。
      return { filterType: "lowpass", filterFreq: 400, level: 0.13 };
    case "cherry":
      // 桜：軽い高めの風（花びらの気配）。
      return { filterType: "bandpass", filterFreq: 650, level: 0.14 };
    case "desert":
      // 砂漠：乾いた低い風（やや強め）。
      return { filterType: "lowpass", filterFreq: 250, level: 0.16 };
    case "grass":
    default:
      // 草原：標準の風。
      return { filterType: "bandpass", filterFreq: 500, level: 0.14 };
  }
}

/**
 * バイオーム判定（fortniteWorld.ts／fortniteTerrain.ts の getBiome と同じ
 * 数値・同じ順番。z < -500 → snow、x > 500 → cherry、z > 550 → desert、
 * それ以外 → grass。重なる場所は先のルールが勝つ）。
 */
export function biomeAt(x: number, z: number): BiomeKind {
  if (z < -500) return "snow";
  if (x > 500) return "cherry";
  if (z > 550) return "desert";
  return "grass";
}

/**
 * 湖・水辺の近さ判定（純粋関数・テスト可能）。lakes は World.lakes と同じ
 * 形（{x, z, rx, rz} の楕円）。楕円の内側＋10m の余白なら true。
 * 海岸（heightAt < 1.5 の砂浜）は地形高さが要るため、コンポーネント側で
 * heightAt と組み合わせて nearWater を決めること。
 */
export function nearWaterAt(
  x: number,
  z: number,
  lakes: ReadonlyArray<{ x: number; z: number; rx: number; rz: number }>,
): boolean {
  const margin = 10;
  for (const lake of lakes) {
    const dx = (x - lake.x) / (lake.rx + margin);
    const dz = (z - lake.z) / (lake.rz + margin);
    if (dx * dx + dz * dz <= 1) return true;
  }
  return false;
}

let biomeWind: WindLoop | null = null;
let biomeWindBiome: BiomeKind | null = null;
let biomeWindNearWater = false;

/**
 * バイオーム別アンビエントループを設定する。gliding が true なら
 * ループを止める（v8.10：グライダー中は屋外アンビエント音を除去）。
 * nearWater が true なら水辺の柔らかい音（lowpass 500・0.4）に寄せる。
 * 同じバイオーム・同じ nearWater なら何もしない（再生成しない）。
 */
export function setBiomeAmbient(
  biome: BiomeKind,
  opts?: { gliding?: boolean; nearWater?: boolean },
): void {
  const gliding = opts?.gliding === true;
  const nearWater = opts?.nearWater === true;
  if (gliding) {
    stopBiomeAmbient();
    return;
  }
  if (biomeWind && biomeWindBiome === biome && biomeWindNearWater === nearWater) {
    return;
  }
  stopBiomeAmbient();
  initAudio();
  const params = nearWater
    ? { filterType: "lowpass" as BiquadFilterType, filterFreq: 500, level: 0.12 }
    : biomeAmbientParams(biome);
  biomeWind = startWindLoop(params.filterType, params.filterFreq);
  if (biomeWind) {
    setWindLevel(biomeWind, params.level);
    biomeWindBiome = biome;
    biomeWindNearWater = nearWater;
  }
}

/** 現在のアンビエントのバイオーム（ループが無ければ null）。 */
export function getBiomeAmbient(): BiomeKind | null {
  return biomeWind ? biomeWindBiome : null;
}

/** バイオーム別アンビエントループを停止する。 */
export function stopBiomeAmbient(): void {
  biomeWind = stopWindLoop(biomeWind);
  biomeWindBiome = null;
  biomeWindNearWater = false;
}

// ---- バトルバスのエンジン音ループ（2330 #18） ----
// 本家はバスが25秒飛ぶ間ずっとエンジン音が鳴る。旧実装は出発時に
// `bus`（0.5秒）を1回だけ鳴らしていたため、残り24.5秒は無音だった。
// ここでは低域ノイズのループ＋低いドローン2音の持続ループで、
// 飛行中ずっと鳴らす。ホーン（bus-horn）は従来通り出発時に1回だけ。
// エンジン班の BUS_DURATION（25秒）は export されていないため、
// 同じ 25秒をここに定数として置く（飛行時間の実体はエンジン側）。

/** バトルバスの飛行時間（秒。fortniteEngine.ts の BUS_DURATION と同じ値）。 */
export const BUS_ENGINE_SECONDS = 25;

interface BusEngineLoop {
  wind: WindLoop | null;
  osc1: OscillatorNode | null;
  osc2: OscillatorNode | null;
  oscGain: GainNode | null;
}

let busEngine: BusEngineLoop | null = null;

/** バスエンジン音のループを開始する（既に開始済みなら何もしない）。 */
export function startBusEngine(): void {
  if (busEngine) return;
  initAudio();
  if (!ctx || !sfxBus) return;
  const wind = startWindLoop("lowpass", 250);
  if (wind) setWindLevel(wind, 0.32);
  const oscGain = ctx.createGain();
  oscGain.gain.value = 0.0001;
  // 2026-12-19：旧 0.22 の生 sawtooth はブザーのようなノイズに聞こえた。
  // 音量を下げ、200Hz ローパスを通して低い唸りだけを残す。
  oscGain.gain.setTargetAtTime(0.06, ctx.currentTime, 0.2);
  const oscFilter = ctx.createBiquadFilter();
  oscFilter.type = "lowpass";
  oscFilter.frequency.value = 200;
  oscGain.connect(oscFilter);
  oscFilter.connect(sfxBus);
  const osc1 = ctx.createOscillator();
  osc1.type = "sawtooth";
  osc1.frequency.value = 55;
  const osc2 = ctx.createOscillator();
  osc2.type = "sawtooth";
  osc2.frequency.value = 110;
  const osc2Gain = ctx.createGain();
  osc2Gain.gain.value = 0.45;
  osc1.connect(oscGain);
  osc2.connect(osc2Gain);
  osc2Gain.connect(oscGain);
  osc1.start();
  osc2.start();
  busEngine = { wind, osc1, osc2, oscGain };
}

/** バスエンジン音がループ再生中か。 */
export function isBusEnginePlaying(): boolean {
  return busEngine !== null;
}

/** バスエンジン音のループを停止する（降下時・試合終了時に呼ぶ）。 */
export function stopBusEngine(): void {
  if (!busEngine) return;
  try {
    busEngine.osc1?.stop();
  } catch {
    // 既に止まっていれば無視する。
  }
  try {
    busEngine.osc2?.stop();
  } catch {
    // 既に止まっていれば無視する。
  }
  try {
    busEngine.oscGain?.disconnect();
  } catch {
    // 切断済みなら無視する。
  }
  busEngine.wind = stopWindLoop(busEngine.wind);
  busEngine = null;
}

// ---- ストームの縮小中アンビエント＋縮小前チクタク音（2330 #19） ----
// 本家（Fortnite Wiki「The Storm」Audio 節・v1.10／v5.30 パッチノート）には
// Shrinking Ambient（縮小中のアンビエント）と、縮小前のチクタク音がある。
// xcord にあったのは縮小開始の警告音1回・ダメージのティック音・
// ストーム内の風ループだけで、縮小中の継続音と縮小前のチクタク音が無かった。
// `storm`（1秒の風音）のシンセ case は排出箇所ゼロの死にコードだったため、
// アンビエントのループはこの case を0.9秒間隔で重ねて鳴らす形で流用する
// （1秒の風を重ねることで切れ目の無い風に聞こえる）＋低い圧迫音のパルス。
// チクタク音はダメージの storm-tick とは別に、時計のチック・タックを
// 交互に鳴らす専用の短い音にする。

/** 縮小前チクタク音を鳴らす残り時間（秒。v5.30 の「チクタク音の最大時間」相当）。 */
export const STORM_TICK_COUNTDOWN_SECONDS = 10;

let stormAmbientTimer: ReturnType<typeof setInterval> | null = null;
let stormAmbientPulse = 0;
let stormTickTimer: ReturnType<typeof setInterval> | null = null;
let stormTickHigh = true;

/** ストーム縮小中のアンビエントを鳴らし始める（既に再生中なら何もしない）。 */
export function startStormAmbient(): void {
  if (stormAmbientTimer !== null) return;
  initAudio();
  // `storm` の1秒風を0.9秒間隔で重ねる（死にコードの流用）。
  playSound("storm");
  stormAmbientPulse = 0;
  stormAmbientTimer = setInterval(() => {
    playSound("storm");
    // 2回に1回、低い圧迫音のパルスを重ねる（約1.8秒間隔）。
    stormAmbientPulse += 1;
    if (stormAmbientPulse % 2 === 0) {
      tone(48, 1.6, "sawtooth", 0.1);
      tone(72, 1.6, "sine", 0.06);
    }
  }, 900);
}

/** ストーム縮小中のアンビエントが再生中か。 */
export function isStormAmbientPlaying(): boolean {
  return stormAmbientTimer !== null;
}

/** ストーム縮小中のアンビエントを止める。 */
export function stopStormAmbient(): void {
  if (stormAmbientTimer !== null) {
    clearInterval(stormAmbientTimer);
    stormAmbientTimer = null;
  }
}

/** 縮小前のチクタク音（時計のチック・タック1回分。交互に高低を変える）。 */
export function playStormCountdownTick(): void {
  if (stormTickHigh) {
    tone(1250, 0.05, "square", 0.2);
  } else {
    tone(900, 0.05, "square", 0.18);
  }
  stormTickHigh = !stormTickHigh;
}

/** 縮小前のチクタク音を1秒間隔で鳴らし始める（既に再生中なら何もしない）。 */
export function startStormTick(): void {
  if (stormTickTimer !== null) return;
  initAudio();
  playStormCountdownTick();
  stormTickTimer = setInterval(() => {
    playStormCountdownTick();
  }, 1000);
}

/** 縮小前のチクタク音が再生中か。 */
export function isStormTickPlaying(): boolean {
  return stormTickTimer !== null;
}

/** 縮小前のチクタク音を止める。 */
export function stopStormTick(): void {
  if (stormTickTimer !== null) {
    clearInterval(stormTickTimer);
    stormTickTimer = null;
  }
}

// ---- 宝箱の接近シマー（2330 #20） ----
// 本家の宝箱の接近音はキラキラしたシマーで、近づくほど大きくなり、
// 離れると小さくなる連続した3Dオーディオキュー。旧実装は15m以内で
// 3秒に1回・パンなし・110Hzの低いハム音（chest-hum）で、宝箱の位置を
// 耳で探せなかった。ここでは0.35秒間隔のキラキラした高音のシマーを
// 連続再生し、UI 側が毎フレーム距離減衰の音量とステレオパンを更新する
// （近づくほど大きく・方向が分かる）。chest-hum の case は残す
// （旧の一回音としての互換のため）が、接近音としては使わない。

/** 宝箱シマーのきらめき間隔（秒）。 */
export const CHEST_SHIMMER_INTERVAL_SECONDS = 0.35;

const CHEST_SHIMMER_NOTES = [2093, 2637, 1760, 3136, 2349];

interface ChestShimmer {
  timer: ReturnType<typeof setInterval>;
  volume: number;
  pan: number;
  noteIndex: number;
}

let chestShimmer: ChestShimmer | null = null;

/** 宝箱の接近シマーを鳴らし始める（既に再生中なら何もしない）。 */
export function startChestShimmer(): void {
  if (chestShimmer) return;
  initAudio();
  const entry: ChestShimmer = {
    volume: 0,
    pan: 0,
    noteIndex: 0,
    timer: setInterval(() => {
      if (!chestShimmer) return;
      const freq =
        CHEST_SHIMMER_NOTES[chestShimmer.noteIndex % CHEST_SHIMMER_NOTES.length];
      chestShimmer.noteIndex += 1;
      playChestShimmerNote(freq, chestShimmer.volume, chestShimmer.pan);
    }, CHEST_SHIMMER_INTERVAL_SECONDS * 1000),
  };
  chestShimmer = entry;
}

/**
 * シマー1音分を鳴らす（内部用）。高音のサイン波＋倍音のキラキラ音で、
 * 音量・パンは呼び出し時の値を使う（UI が毎フレーム更新する）。
 */
function playChestShimmerNote(
  freq: number,
  volume: number,
  pan: number,
): void {
  if (!ctx || volume <= 0) return;
  let dest: AudioNode | null = sfxBus ?? null;
  try {
    const g = ctx.createGain();
    g.gain.value = Math.max(0, Math.min(1, volume));
    let out: AudioNode = g;
    const AC = ctx as AudioContext & {
      createStereoPanner?: () => StereoPannerNode;
    };
    if (pan !== 0 && typeof AC.createStereoPanner === "function") {
      const panner = AC.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, pan));
      g.connect(panner);
      out = panner;
    }
    out.connect(sfxBus ?? master);
    dest = out;
  } catch {
    dest = sfxBus ?? null;
  }
  tone(freq, 0.3, "sine", 0.16, 0, undefined, dest);
  // 残響（2330 #13）：倍音のキラキラ層は High のときだけ鳴らす。
  // Low は基音だけにして声の数を減らす。
  if (isReverbEnabled()) {
    tone(freq * 2, 0.18, "sine", 0.06, 0, undefined, dest);
    tone(freq * 1.5, 0.22, "triangle", 0.05, 0.05, undefined, dest);
  }
}

/** 宝箱の接近シマーが再生中か。 */
export function isChestShimmerPlaying(): boolean {
  return chestShimmer !== null;
}

/** 宝箱の接近シマーの音量・パンを更新する（近づくほど大きく）。再生中でなければ false。 */
export function updateChestShimmer(volume: number, pan: number): boolean {
  if (!chestShimmer) return false;
  chestShimmer.volume = Number.isFinite(volume)
    ? Math.max(0, Math.min(1, volume))
    : 0;
  chestShimmer.pan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0;
  return true;
}

/** 宝箱の接近シマーを止める（宝箱から離れた・開封したときに呼ぶ）。 */
export function stopChestShimmer(): void {
  if (!chestShimmer) return;
  clearInterval(chestShimmer.timer);
  chestShimmer = null;
}

/** 全てのループ音（BGM・エモート音楽・ボットのエモート音楽・風）を止める（試合終了・アンマウント時）。 */
export function stopAllAudioLoops(): void {
  stopLobbyBgm();
  stopMomentIntroTimerOnly();
  stopEmoteMusic();
  stopAllBotEmoteMusic();
  stopGliderWind();
  stopStormWind();
  // 2026-12-19：バイオームアンビエントが停止対象から漏れていて、
  // 試合終了・アンマウント後も風ノイズが鳴り続けるリークだった。
  stopBiomeAmbient();
  stopBusEngine();
  stopStormAmbient();
  stopStormTick();
  stopChestShimmer();
}

/** playSound の実行中に tone/noise が使う出力先（パンのため毎回作る）。 */
let activeOut: AudioNode | null = null;

/** playSound の実行中に tone/noise が使うピッチ倍率（B-6・足音の上下階。既定 1）。 */
let activePitch = 1;

/**
 * 効果音を鳴らす。opts.volume（0..1・既定1）と opts.pan（-1..1・既定0）を
 * 指定できる（3Dオーディオ：距離減衰・ステレオパン用）。
 * opts.pitch（任意・B-6）は足音の上下階ピッチ（spatialParams の pitch）。
 * opts.dry（任意・24巡 N-6）は true ならリバーブ送りへ繋がない
 * （自分の銃声をドライな2Dステレオにするため。UI 側が shot-* で
 * isSelf のときに渡す）。
 * 内部で音量ゲイン＋StereoPanner を1回だけ作り、tone/noise はそこへ繋ぐ。
 * B-8：3D武器音（shot-*）は共有コンボルバーへも送る（ウェット／ドライ混合）。
 */
export function playSound(
  name: SoundName,
  opts?: { volume?: number; pan?: number; pitch?: number; dry?: boolean },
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
    // B-8：武器音はリバーブ送りにも繋ぐ（ドライは上の sfxBus 経由のまま）。
    // N-6・2026-11-28 24巡：自分の発射音はドライにするため、opts.dry が
    // true の shot-* は送らない（本家 Season 8 AMA「自分の武器音は 2D
    // ステレオ、他人の武器音はモノラル＋リバーブ」）。Low 音質では送らない。
    if (
      name.startsWith("shot-") &&
      !opts?.dry &&
      isReverbEnabled() &&
      ensureReverbNodes() &&
      reverbSend
    ) {
      try {
        g.connect(reverbSend);
      } catch {
        // 送りの接続失敗は無音化せず、ドライだけで続行する。
      }
    }
    activeOut = out;
    activePitch = opts?.pitch !== undefined && Number.isFinite(opts.pitch)
      ? Math.max(0.5, Math.min(2, opts.pitch))
      : 1;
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
      case "downed":
        // ダウン（DBNO）専用音（2330 #23）。キル確定音（kill・上昇2音）・
        // 被弾音（damage・低いドン）とは聞き分けられるよう、下行3音の
        // キューにする（392→311→233Hz、約0.9秒）。味方のダウンに
        // 気づくための音で、キルフィードの文字だけに頼らないためのもの。
        // 【済み】排出側は fortniteEngine.ts の enterDowned で
        // emitSound(state, "downed", victim.pos) を呼ぶ。
        // fortniteTypes.ts の SoundName への "downed" 追加と
        // この case の cast 外しは Team B が完了済み（2026-11-26）。
        tone(392, 0.25, "triangle", 0.4);
        tone(311, 0.3, "triangle", 0.4, 0.18);
        tone(233, 0.5, "triangle", 0.35, 0.4);
        noise(0.1, 0.4, "lowpass", 500, 0.4);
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
      case "bullet-impact":
        // 弾の着弾音（29巡 N-20・v10.00「Added new bullet impact sounds」）。
        // 建築ピースへの非破壊命中・地面や地形への命中で鳴る短いチッという
        // 衝撃音。破壊時の build-break（ガシャッという崩壊音）とは別物で、
        // 壊れない命中でも弾が当たったことが分かるようにする。素材別
        // （木・鉄・土）の分離は今後の課題のため、まず1音だけ。
        noise(0.05, 0.4, "bandpass", 2500, 0, 1.5);
        tone(1200, 0.04, "square", 0.15, 0, 900);
        break;
      case "harvest":
        // 金属的なチーン（1200Hz の減衰）
        tone(1200, 0.3, "triangle", 0.35);
        tone(1800, 0.2, "sine", 0.15);
        tone(2400, 0.12, "sine", 0.08);
        break;
      case "harvest-weak":
        // 弱点ヒット専用音（24巡 N-11・v8.00「弱点ヒット音を改善」）。
        // 通常の harvest（1200Hz のチーン）より高く明るい3音で、
        // 弱点に当たった手応えが即分かるようにする。
        tone(1800, 0.25, "triangle", 0.4);
        tone(2400, 0.2, "sine", 0.2);
        tone(3200, 0.15, "sine", 0.12);
        break;
      case "pickup":
        // 上昇する 2音（440→660Hz）
        tone(440, 0.09, "sine", 0.35);
        tone(660, 0.14, "sine", 0.35, 0.08);
        break;
      case "crown-pickup":
        // クラウン拾得専用音（17巡 N-2）。汎用 pickup（440→660の2音）より
        // 明るく華やかな3音のチャイム（C6–E6–G6）＋きらめきで、王冠を
        // 拾ったことが即分かるようにする。拾ったのが自分でなくても鳴る
        // （stepVictoryCrowns が拾った者全員で排出する）。
        tone(1047, 0.12, "triangle", 0.35);
        tone(1319, 0.12, "triangle", 0.35, 0.07);
        tone(1568, 0.3, "triangle", 0.35, 0.14);
        tone(2093, 0.2, "sine", 0.1, 0.14);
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
        // ファンファーレ風のフレーズ（ビクトリーロイヤル。2330 #14：
        // 本家の Victory Royale SFX 約4.7秒に合わせて、旧4音・約1秒から
        // 約4.7秒に伸ばした。C–E–G–C の導入＋2回目の上昇＋最後の和音）。
        tone(523, 0.18, "triangle", 0.4);
        tone(659, 0.18, "triangle", 0.4, 0.16);
        tone(784, 0.18, "triangle", 0.4, 0.32);
        tone(1047, 0.5, "triangle", 0.45, 0.48);
        tone(1319, 0.4, "sine", 0.15, 0.48);
        tone(784, 0.22, "triangle", 0.4, 1.1);
        tone(659, 0.22, "triangle", 0.4, 1.32);
        tone(523, 0.22, "triangle", 0.4, 1.54);
        tone(392, 0.3, "triangle", 0.4, 1.76);
        tone(523, 0.22, "triangle", 0.4, 2.1);
        tone(659, 0.22, "triangle", 0.4, 2.32);
        tone(784, 0.22, "triangle", 0.4, 2.54);
        tone(1047, 0.4, "triangle", 0.45, 2.76);
        tone(1319, 0.3, "triangle", 0.4, 3.2);
        tone(1568, 0.3, "triangle", 0.4, 3.5);
        tone(1047, 0.5, "triangle", 0.45, 3.8);
        tone(1319, 0.9, "triangle", 0.35, 3.8);
        tone(1568, 0.9, "triangle", 0.35, 3.8);
        tone(2093, 0.5, "sine", 0.12, 3.8);
        break;
      case "bus":
        // エンジン音風の低いドローン（0.5秒）
        tone(55, 0.5, "sawtooth", 0.25, 0, 70);
        tone(110, 0.5, "sawtooth", 0.12, 0, 130);
        noise(0.5, 0.06, "lowpass", 300);
        break;
      case "bus-thanks":
        // バスドライバーへの感謝音（29巡 E-11）。感謝したときに鳴る短い
        // 暖かいチャイム（C6→E6の2音）。宝箱（chest・3音アルペジオ）や
        // 拾得音（pickup・440→660Hz）より高く短くして聞き分ける。
        tone(1047, 0.12, "triangle", 0.3);
        tone(1319, 0.22, "triangle", 0.3, 0.09);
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
      case "mantle":
        // ハードル／マントル音（29巡 N-19・v34.00「The mantling sound effect
        // volume has been adjusted」）。段差の乗り上がり・よじ登り成立時に
        // 鳴る短い音。着地音（land・ドスッ）より軽く短い、布擦れ＋小さな
        // 踏み込みの音にする。音色・到達距離は未確認のため設計値。
        noise(0.08, 0.3, "bandpass", 900, 0, 1.5);
        tone(180, 0.1, "sine", 0.25, 0, 140);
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
        // 宝箱の接近音（旧・1回分の低いハム音・1.5秒。開封音とは別）。
        // 2330 #20 から接近音は連続シマー（startChestShimmer）に移行したため、
        // この case は旧の一回音としての互換のためだけに残す。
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
      case "supply-drop-beep":
        // 補給物資の出現ビープ音（B-1・2026-11-27 Team B）：物資が来ることを
        // 知らせる2回の高いビープ（1320Hz・約0.3秒）。本家もビープ音で
        // 接近を知らせる（twinfinite「How to Get Supply Drops」）。
        tone(1320, 0.09, "sine", 0.35);
        tone(1320, 0.09, "sine", 0.35, 0.18);
        break;
      case "supply-drop-fall":
        // 補給物資の落下中の風切り音（B-1）：1回分・0.45秒の風のヒュー音。
        // 0.4秒ごとの定期排出で連続して聞こえる（storm-tick と同じ方式）。
        // グライダーの風切り音（glider-wind）より少し低めにして聞き分ける。
        noise(0.45, 0.3, "bandpass", 1100, 0, 1.2);
        tone(700, 0.4, "sine", 0.1, 0, 420);
        break;
      case "supply-drop-land":
        // 補給物資の着地音（B-1）：重いクレートが地面にドスッと落ちる音。
        // 低いドン＋木のきしみで、通常の着地音（land）より重くする。
        tone(60, 0.25, "sine", 0.55, 0, 35);
        noise(0.2, 0.4, "lowpass", 400);
        noise(0.15, 0.2, "bandpass", 700, 0.02, 1.5);
        break;
      case "supply-balloon-pop":
        // 補給物資の風船破裂音（B-1）：風船がパンッと割れる音。
        // 高域ノイズの破裂＋低いポンで、破壊音（build-break）とは別物にする。
        noise(0.08, 0.6, "highpass", 1200);
        tone(300, 0.12, "sine", 0.4, 0, 60);
        break;
      case "supply-drop-open":
        // 補給物資の開封音（B-1）：クレートの蓋が開く音。
        // 木のガチャッ＋短いチャイムで、宝箱の開封音（chest・3音アルペジオ）
        // とは聞き分ける。
        noise(0.12, 0.35, "bandpass", 800, 0, 1.5);
        tone(660, 0.12, "triangle", 0.3, 0.08);
        tone(990, 0.2, "triangle", 0.3, 0.18);
        break;
      case "container-open":
        // コンテナ（弾薬箱・金庫など）の開封音（24巡 N-12）。
        // 木のガチャッ＋短い2音で、宝箱の3音アルペジオ（chest）や
        // 補給物資（supply-drop-open）とは聞き分ける。
        noise(0.1, 0.4, "bandpass", 700, 0, 1.5);
        tone(520, 0.1, "triangle", 0.3, 0.06);
        tone(780, 0.18, "triangle", 0.3, 0.14);
        break;
      case "vehicle-engine":
        // 車のエンジン音（B-2）：1回分・0.35秒の低いエンジンの唸り。
        // 速度連動で 0.30秒（低速）〜0.2秒（最高速）ごとに排出され、
        // 音量も 0.25〜1.0 で変わる（storm-tick と同じ定期排出方式）。
        // B-9（2026-11-27 1502 Team B）：低速 0.45秒だった排出間隔を
        // 0.30秒に詰め、音長（0.35秒）以下にして途切れを無くした。
        // 停車時はアイドリング音として 0.35秒間隔で同じ音を出す。
        tone(65, 0.35, "sawtooth", 0.22, 0, 78);
        tone(130, 0.35, "sawtooth", 0.1, 0, 150);
        noise(0.35, 0.05, "lowpass", 300);
        break;
      case "vehicle-horn":
        // 車のホーン（B-2）：2音（392＋523Hz）の短いクラクションを2回
        // （約0.7秒）。リブートホーン（reboot-horn・349＋440Hzの
        // ソートゥース・約1.2秒）より短く高めにして聞き分ける。
        tone(392, 0.25, "square", 0.25, 0, 392);
        tone(523, 0.25, "square", 0.22, 0, 523);
        tone(392, 0.25, "square", 0.25, 0.35, 392);
        tone(523, 0.25, "square", 0.22, 0.35, 523);
        break;
      case "vehicle-explosion":
        // 車の破壊時の爆発音（B-2）：大きな爆発のドン＋残響ノイズ（約0.8秒）。
        // 従来の流用先だった建築破壊音（build-break・木材のガシャッ）とは別物。
        noise(0.7, 0.7, "lowpass", 500);
        tone(50, 0.6, "sine", 0.6, 0, 30);
        noise(0.4, 0.4, "bandpass", 900, 0.05, 1);
        tone(120, 0.3, "sawtooth", 0.25, 0, 50);
        break;
      case "slide-start":
        // スライド開始音（B-3）：滑り出すヒュッという風切り（約0.25秒）。
        noise(0.25, 0.35, "bandpass", 1400, 0, 1.5);
        tone(500, 0.25, "sine", 0.12, 0, 240);
        break;
      case "slide":
        // スライド継続中の音（B-3）：1回分・0.35秒の地面を擦るザザッという音。
        // 0.3秒ごとの定期排出で連続して聞こえる（storm-tick と同じ方式）。
        // 足音（footstep）とは別物で、スライド中は足音を止める（B-3・
        // FortniteGame.tsx の足音ブロックで sliding を無音化）。
        noise(0.35, 0.22, "bandpass", 900, 0, 1.2);
        noise(0.3, 0.1, "lowpass", 400);
        break;
      case "reboot-complete":
        // リブート完了音（B-4・2026-11-27 Team B）：バンからの復活
        // （リフトオフ）のファンファーレ＋上昇する風切り（約1.2秒）。
        // 蘇生の開始音（revive・やさしい2音チャイム）やリブート開始時の
        // ホーン（reboot-horn）とは聞き分ける。
        tone(523, 0.18, "triangle", 0.32);
        tone(659, 0.18, "triangle", 0.32, 0.16);
        tone(784, 0.18, "triangle", 0.32, 0.32);
        tone(1047, 0.5, "triangle", 0.35, 0.48);
        noise(0.8, 0.25, "bandpass", 1000, 0.3, 1.2);
        tone(200, 0.8, "sine", 0.15, 0.3, 800);
        break;
      case "edit-confirm":
        // エディット確定音（B-1・2026-11-27 1502 Team B。公式v9.10）。
        // 壁を編集して確定したときのカチッ＋短いチャイム（約0.15秒）。
        // 建築音（build・木材のトントン）とは聞き分ける。
        clickAt(1800, 0.3);
        tone(1320, 0.12, "triangle", 0.25, 0.03);
        break;
      case "llama-break":
        // ラマ破壊音（B-4・2026-11-27 1502 Team B）。資源が爆発する大きな音
        // （約0.9秒）。小さな拾得音（pickup）の流用をやめ、遠くまで届く
        // ドン＋バラバラと散る音にする。
        noise(0.8, 0.7, "lowpass", 500);
        tone(55, 0.6, "sine", 0.6, 0, 32);
        noise(0.5, 0.4, "bandpass", 1200, 0.05, 1.5);
        tone(880, 0.15, "triangle", 0.25, 0.1, 1320);
        tone(1175, 0.2, "triangle", 0.22, 0.22);
        break;
      case "llama-baa":
        // ラマの鳴き声（B-4・2026-11-27 1502 Team B）。特徴的な甲高い
        // メェー（baa）。ビブラート付きの2段の鳴き声（約0.7秒）。
        tone(700, 0.3, "sawtooth", 0.16, 0, 950);
        tone(1050, 0.3, "sawtooth", 0.08, 0, 1400);
        tone(750, 0.35, "sawtooth", 0.14, 0.35, 1000);
        tone(1125, 0.35, "sawtooth", 0.07, 0.35, 1500);
        break;
      case "storm-sickness-warning":
        // ストームシックネス警告音（B-5・2026-11-27 1502 Team B）。
        // 累計ストームダメージ500到達の視覚＋音の警告。1秒ごとの
        // storm-tick とは別に、3回鳴らす警告音（約1.2秒）。
        tone(880, 0.2, "square", 0.25);
        tone(880, 0.2, "square", 0.25, 0.3);
        tone(1175, 0.35, "square", 0.25, 0.6);
        break;
      case "ads-in":
        // ADS開始音（B-7・2026-11-27 1502 Team B。Season 8 Epic AMA）。
        // 照準を覗くときのカチッという短い音（約0.08秒）。
        clickAt(1200, 0.3);
        break;
      case "ads-out":
        // ADS終了音（B-7）。照準を外すときのカチッという短い音。
        clickAt(900, 0.25);
        break;
      case "crouch-in":
        // しゃがみ開始音（B-7）。しゃがむときの布擦れ＋低いトン（約0.15秒）。
        noise(0.15, 0.15, "lowpass", 600);
        tone(180, 0.12, "sine", 0.18, 0, 120);
        break;
      case "crouch-out":
        // しゃがみ終了音（B-7）。立ち上がるときの布擦れ＋軽いトン（約0.15秒）。
        noise(0.15, 0.15, "lowpass", 700);
        tone(220, 0.12, "sine", 0.16, 0, 280);
        break;
      case "headshot-shield-break":
        // ヘッドショット＋シールドブレイク同時専用音（B-12・公式v9.10）。
        // 単独の headshot（高いチーン）と shield-break（ガシャッ）を
        // 重ねるのではなく、1音にまとめた専用音（約0.35秒）。
        tone(1568, 0.12, "triangle", 0.35);
        tone(2093, 0.2, "triangle", 0.3, 0.08);
        noise(0.25, 0.35, "bandpass", 2000, 0.02, 2);
        tone(1047, 0.15, "triangle", 0.25, 0.05);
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
    activePitch = 1;
  }
}
