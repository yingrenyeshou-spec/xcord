"use client";
// リズムゲーム (5 レーン・タップ + ロングノーツ)。
// キーボード (既定 D/F/G/H/J・選択画面で変更可)、またはレーンのタップ/クリックで叩く。
// 曲は原曲音源 (.b64) で鳴らす。譜面は src/lib/rhythmCharts.ts で
// BPM と曲長から自動生成する。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFullscreen } from "@/lib/useFullscreen";
import FullscreenButton from "@/components/FullscreenButton";
import { ArrowLeft, Bluetooth, Check, ChevronRight, Clock, Crown, Gem, Medal, Music, Pause, Play, RotateCcw, Search, Square, Star, Trophy, type LucideIcon } from "lucide-react";
// サイトの工夫ラウンド B班 (2026-11-26 再開): リザルトの紙吹雪・カウントアップ・新記録バッジ。
import { Confetti, CountUp, NewBestBadge } from "./CraftBits";
import {
  APPROACH_MS,
  CHORUS_PREVIEW_SEC,
  JUDGE_COLOR,
  JUDGE_LABEL,
  JUDGE_SCORE,
  LANE_COLORS,
  LANE_KEYS,
  RHYTHM_DIFFICULTIES,
  RHYTHM_GROUPS,
  RHYTHM_SONGS,
  emptyJudgeCounts,
  findChorusStartSec,
  formatRhythmTime,
  generateChart,
  isAllPerfect,
  isFullCombo,
  judgeDelta,
  loadRhythmAudio,
  loadRhythmBest,
  loadRhythmBestCombo,
  rankForAccuracy,
  rhythmSongById,
  rhythmSongsByGroup,
  saveRhythmBest,
  saveRhythmBestCombo,
  type Judge,
  type JudgeCounts,
  type RhythmChart,
  type RhythmDifficulty,
  type RhythmGroup,
  type RhythmSong,
} from "@/lib/rhythmCharts";
/** 裏技 R1/R2（Team C）：選曲画面の隠しコマンド／ALL PERFECT の隠し称号。見た目だけ。 */
import {
  RHYTHM_FULLCOMBO_HINT,
  RHYTHM_SECRET_HINT,
  RHYTHM_SECRET_SEQUENCE,
  RHYTHM_SECRET_TITLE,
  RHYTHM_SECRET_TITLE_DESC,
  isRainbowUnlocked,
  matchSecretSequence,
  rainbowJudgeColor,
  unlockRainbow,
} from "@/lib/rhythmSecrets";
// 音ズレ調整 (Bluetooth 対応)。保存キーは rhythmCharts.ts のものと同じ
// ("xcord:rhythm:judge-offset-ms") ため既存の保存値を引き継ぐ。
// 範囲だけ ±300ms に広げている (rhythmCharts.ts は第2フェーズの班が
// 所有中のため、こちらのファイルで管理する)。
import {
  RHYTHM_LATENCY_MAX,
  RHYTHM_LATENCY_MIN,
  clampLatencyOffset,
  computeCalibrationOffset,
  detectBluetoothOutput,
  loadLatencyOffset,
  matchCalibrationTap,
  median,
  saveLatencyOffset,
  type BluetoothDetectResult,
} from "@/lib/rhythmLatency";
import { reportGameResult } from "@/lib/gameStats";
import { scoreGapText, TIER_ICONS, tierForGame, type TierId } from "@/lib/rankTiers";
import {
  formatLaneKey,
  loadRhythmLaneKeys,
  resetRhythmLaneKeys,
  saveRhythmLaneKeys,
  tryAssignLaneKey,
} from "@/lib/rhythmKeybinds";
import { notifyComboRecord } from "@/lib/rhythmCombo";
// 対戦モード (RhythmVersus.tsx) との型の共有。通信層は rhythmVersusNet.ts。
import type {
  RhythmVersusProgress,
  RhythmVersusResult,
  RhythmVersusSabotage,
} from "@/lib/rhythmVersusNet";
import { playRhythmHitSound } from "@/lib/rhythmHitSound";
// 黄色いキーポイントノーツ (各曲の決め手の瞬間。描画は金色、音は強め)。
import { applyKeyPoints, findKeyNoteIndices } from "@/lib/rhythmKeyPointLogic";
// 譜面データ (オンセット + キーポイント) は全曲分をバンドルに入れず、
// 曲選択後に対象曲の分だけ API から取得する (P-01)。
import { loadRhythmChartData, type RhythmChartData } from "@/lib/rhythmChartData";
import { playRhythmKeyNoteSound } from "@/lib/rhythmKeyNoteSound";
import { loadCoverUrl } from "@/components/SongCover";
// 背景 MV (プレイ画面で MV がある曲の映像を背景に流す。音声は出さない)。
import RhythmBgMv, {
  BG_MV_DRIFT_MAX_SEC,
  BG_MV_HEAVY_FRAME_MS,
  BG_MV_HEAVY_FRAMES,
  BG_MV_HEAVY_WINDOWS,
  loadRhythmBgMvEnabled,
  mvOffsetSec,
  rhythmMvSongId,
  saveRhythmBgMvEnabled,
  shouldSeekVideo,
} from "@/components/RhythmBgMv";
import { getMvEntry, getMvUrl, hasMv } from "@/lib/mvLibrary";
import LyricsView from "@/components/LyricsView";
import {
  findCurrentLine,
  hasLyrics,
  loadLyrics,
  loadLyricsKanaEnabled,
  loadRhythmLyricsEnabled,
  saveLyricsKanaEnabled,
  saveRhythmLyricsEnabled,
  type LyricLine,
} from "@/lib/lyrics";

const FIELD_W = 500;
const FIELD_H = 560;
const LANE_W = FIELD_W / 5;
const JUDGE_Y = 480;
const TOP_Y = 10;
/** 開始時のリードイン (余白) の長さ (ms)。スタートを押してフィールドが
 * 表示されてから曲が鳴り始めるまでの時間。構えるための空白。 */
const RHYTHM_LEAD_IN_MS = 1000;

type Phase = "select" | "loading" | "playing" | "paused" | "result";

export interface TimingSummary {
  count: number;
  meanMs: number;
  fastCount: number;
  slowCount: number;
  /** ずれの分布 (ms)。bins[i] は [edges[i], edges[i+1]) の件数 (最後だけ上限含む)。 */
  edges: number[];
  bins: number[];
}

/** タップずれの向き。|delta| < 5ms はほぼ中心なので表示しない (null)。
 * delta < 0 = ノーツより早く叩いた (FAST)、delta > 0 = 遅い (SLOW)。 */
export function timingSide(deltaMs: number): "fast" | "slow" | null {
  if (!Number.isFinite(deltaMs) || Math.abs(deltaMs) < 5) return null;
  return deltaMs < 0 ? "fast" : "slow";
}

/** コンボ節目 (50・100・150…)。演出はフィールド外のコンボ表示だけに留める。 */
export function isComboMilestone(combo: number): boolean {
  return combo >= 50 && combo % 50 === 0;
}

const TIMING_EDGES = [-160, -100, -60, -40, -20, 0, 20, 40, 60, 100, 160];

/** 記録済みタップずれ (tapDeltasRef、直近最大300件) の分布集計。
 * 表示専用で、判定時刻・保存形式には一切影響しない。 */
export function summarizeTimingDeltas(deltas: number[]): TimingSummary {
  const bins = new Array<number>(TIMING_EDGES.length - 1).fill(0);
  let sum = 0;
  let fastCount = 0;
  let slowCount = 0;
  for (const d of deltas) {
    if (!Number.isFinite(d)) continue;
    sum += d;
    if (d < 0) fastCount++;
    else if (d > 0) slowCount++;
    const clamped = Math.max(TIMING_EDGES[0], Math.min(TIMING_EDGES[TIMING_EDGES.length - 1], d));
    let idx = TIMING_EDGES.length - 2;
    for (let i = 0; i < TIMING_EDGES.length - 1; i++) {
      if (clamped < TIMING_EDGES[i + 1]) { idx = i; break; }
    }
    bins[idx]++;
  }
  const count = bins.reduce((a, b) => a + b, 0);
  return { count, meanMs: count > 0 ? sum / count : 0, fastCount, slowCount, edges: [...TIMING_EDGES], bins };
}

interface PlayResult {
  score: number;
  maxCombo: number;
  counts: JudgeCounts;
  rank: "S" | "A" | "B" | "C";
  accuracy: number;
  fullCombo: boolean;
  allPerfect: boolean;
  isNewBest: boolean;
  best: number;
  /** このプレイ開始時のベストコンボに対する更新 (結果画面の表示用)。 */
  isNewBestCombo: boolean;
  /** 更新後のベストコンボ。 */
  bestCombo: number;
  /** タップずれの分布 (直近最大300タップ分。リザルト表示専用)。 */
  timing: TimingSummary;
}

function hexToRgba(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** 曲のジャケット (public/<group>-audio/<stem>.jpg.b64 を Blob URL 化)。無ければ頭文字タイル。 */
function SongThumb({ song, gradient }: { song: RhythmSong; gradient: string }) {
  const [imgErr, setImgErr] = useState(false);
  // audioFile から導いた cover パス ("/<group>-audio/<stem>.jpg")。
  // 生 .jpg は main に無いため、loadCoverUrl が `<cover>.b64` を読む。
  const cover = song.audioFile.replace(/\.opus\.b64$/, ".jpg").replace(/\.opus$/, ".jpg");
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadCoverUrl(cover).then((u) => {
      if (cancelled) return;
      if (u) setUrl(u);
      else setImgErr(true);
    });
    return () => {
      cancelled = true;
    };
  }, [cover]);
  if (imgErr || !url) {
    return (
      <span
        className="grid h-14 w-14 shrink-0 place-items-center rounded-xl text-xl font-black text-white shadow"
        style={{ background: gradient }}
      >
        {song.title.charAt(0)}
      </span>
    );
  }
  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      onError={() => setImgErr(true)}
      className="h-14 w-14 shrink-0 rounded-xl object-cover shadow"
    />
  );
}

/** 対戦モード用のフック (RhythmVersus.tsx から渡す)。 */
export interface RhythmVersusHooks {
  /** 固定する曲 (選択画面を出さずにこの曲で開始) */
  fixedSongId: string;
  /** 固定する難易度 */
  fixedDifficulty: RhythmDifficulty;
  /** 同時開始の時刻 (epoch ms)。この時刻まで待ってから再生する */
  startAt: number;
  /** 自分の進行を親へ送る (約200ms間隔・fire-and-forget) */
  onProgress?: (p: RhythmVersusProgress) => void;
  /** 結果が出たら親へ送る */
  onFinish?: (r: RhythmVersusResult) => void;
  /** ポーズ画面の「曲選択へ」で対戦をやめるときに親へ知らせる */
  onQuit?: () => void;
  /** 妨害の効果 (null = なし)。speedMult>1 でノーツ落下が速くなる */
  sabotage?: RhythmVersusSabotage | null;
}

/** 前回（前回の結果画面時点）の順位より上がったか。 */
export function detectRankUp(prevRank: number | null, rank: number): boolean {
  return prevRank !== null && rank < prevRank;
}

/** 1つ上の順位の人のベストスコア（上位20件の entries に無ければ null）。 */
export function aboveBestScore(
  entries: { rank: number; bestScore: number | null }[],
  rank: number,
): number | null {
  if (rank <= 1) return null;
  const above = entries.find((e) => e.rank === rank - 1);
  return above && typeof above.bestScore === "number" ? above.bestScore : null;
}

/** TierId → lucide アイコン（絵文字禁止。対応表は rankTiers.ts の TIER_ICONS）。 */
const TIER_ICON_COMPONENTS = { Medal, Crown, Gem, Trophy, Star } as const;
export function tierIconForId(id: TierId): LucideIcon {
  return TIER_ICON_COMPONENTS[TIER_ICONS[id]];
}

/** 前回の結果画面時点の順位（順位アップ判定用。localStorage）。 */
const RHYTHM_PREV_RANK_KEY = "xcord:rhythm:prev-rank:v1";

/** 結果画面に自分の全体順位を出す（B班案1）。API は Leaderboard と同じもの。
 * Team C（ランキング工夫）：ティアバッジ・1つ上の順位との差・順位アップの
 * お祝いを追加。ティア・差分テキストは rankTiers.ts の契約関数を使う。 */
function MyRhythmRank() {
  const [rank, setRank] = useState<number | null>(null);
  const [bestScore, setBestScore] = useState<number | null>(null);
  const [aboveBest, setAboveBest] = useState<number | null>(null);
  const [rankUp, setRankUp] = useState(false);
  const [prevRank, setPrevRank] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch("/api/games/leaderboard?game=rhythm&period=all")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!alive || !d || !d.me) return;
        const r = typeof d.me.rank === "number" ? d.me.rank : null;
        if (r === null) return;
        const best = typeof d.me.bestScore === "number" ? d.me.bestScore : null;
        const entries = Array.isArray(d.entries) ? d.entries : [];
        let prev: number | null = null;
        try {
          const raw = window.localStorage.getItem(RHYTHM_PREV_RANK_KEY);
          prev = raw !== null && Number.isFinite(Number(raw)) ? Number(raw) : null;
          window.localStorage.setItem(RHYTHM_PREV_RANK_KEY, String(r));
        } catch {
          /* 読めなくても順位表示は出す */
        }
        setRank(r);
        setBestScore(best);
        setAboveBest(aboveBestScore(entries, r));
        setRankUp(detectRankUp(prev, r));
        setPrevRank(prev);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);
  if (!loaded) return null;
  const tier = rank !== null && bestScore !== null ? tierForGame("rhythm", { bestScore }) : null;
  const gap = rank !== null && bestScore !== null ? scoreGapText("rhythm", bestScore, aboveBest) : null;
  const TierIcon = tier ? tierIconForId(tier.id) : Trophy;
  return (
    <div className="mb-4 flex flex-wrap items-center justify-center gap-2 rounded-xl border border-app bg-white/5 px-4 py-2 text-sm">
      <Trophy size={16} className="text-amber-300" />
      {rank ? (
        <>
          <span>
            あなたの順位：
            <span
              className="font-black text-amber-300"
              style={rankUp ? { animation: "heartPop .6s ease both", display: "inline-block" } : undefined}
            >
              {rank}位
            </span>
            <span className="text-muted">（最高精度順）</span>
          </span>
          {tier && (
            <span
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-sm font-black"
              style={{ color: tier.color, background: tier.bg }}
            >
              <TierIcon size={13} />
              {tier.label}
            </span>
          )}
          {gap && (
            <span className="text-muted">
              {gap}で{rank - 1}位
            </span>
          )}
          {rankUp && prevRank !== null && (
            <span className="font-black text-emerald-300" style={{ animation: "heartPop .6s ease both" }}>
              順位アップ！{prevRank}位→{rank}位
            </span>
          )}
        </>
      ) : (
        <span className="text-muted">まだランキングに記録がありません</span>
      )}
      <button
        type="button"
        onClick={() => {
          window.location.hash = "leaderboard";
        }}
        className="font-black text-fuchsia-300 underline"
      >
        ランキングを見る
      </button>
    </div>
  );
}

export default function RhythmGame({ versus, initialSongId }: { versus?: RhythmVersusHooks; /** アーティストページからの深リンク (#rhythm/<曲ID>) で最初に選ぶ曲。無ければ無視。 */ initialSongId?: string } = {}) {
  const [phase, setPhase] = useState<Phase>("select");
  // 深リンクの曲が実在すれば、その曲のグループ・曲から始める。
  const [group, setGroup] = useState<RhythmGroup>(() => {
    const s = initialSongId ? rhythmSongById(initialSongId) : undefined;
    return s?.group ?? "illit";
  });
  const [songId, setSongId] = useState<string>(() => {
    if (versus?.fixedSongId) return versus.fixedSongId;
    if (initialSongId && rhythmSongById(initialSongId)) return initialSongId;
    return RHYTHM_SONGS[0]?.id ?? "";
  });
  const [difficulty, setDifficulty] = useState<RhythmDifficulty>(
    versus?.fixedDifficulty ?? "normal",
  );
  const [volume, setVolume] = useState(0.8);
  /** 判定タイミング調整 (ms)。+ で判定が早まる (音より早く叩く人向け)、
   * - で判定が遅れる (音より遅く叩く人向け)。localStorage に保存。
   * 範囲は ±300ms (Bluetooth の遅延 100〜300ms に対応するため)。 */
  const [judgeOffset, setJudgeOffset] = useState(() => loadLatencyOffset());
  const judgeOffsetRef = useRef(judgeOffset);
  /** 裏技 R1 用：レインボーモード（判定ポップアップが虹色に光る演出だけ。判定・同期は不変）。 */
  const [rainbowMode, setRainbowMode] = useState(() => isRainbowUnlocked());
  const rainbowRef = useRef(rainbowMode);
  rainbowRef.current = rainbowMode;
  /** 裏技 R1 用：選曲画面での直近のキー入力（隠しコマンドの照合用）。 */
  const secretKeysRef = useRef<string[]>([]);
  /** レーンのキー割り当て (既定 D/F/G/H/J)。選択画面で変えられ、
   * localStorage に保存して次回も使う。判定はレーン番号だけ見るため、
   * キーの読み取り (下のキーボード処理) だけがこの表を参照する。 */
  const [laneKeys, setLaneKeys] = useState<string[]>(() => loadRhythmLaneKeys(LANE_KEYS));
  /** フルスクリーン（Fキーは既定レーンキー D/F/G/H/J に含まれるため無効・ボタンだけ）。
   * ユーザーがレーンキーを変えても F を割り当て直せるので、Fキー切替は常に付けない。 */
  const rootRef = useRef<HTMLDivElement | null>(null);
  const { isFullscreen, isSupported, toggle } = useFullscreen(rootRef, { enableFKey: false });
  /** キー割り当て変更中のレーン (null = 変更中でない)。 */
  const [capturingLane, setCapturingLane] = useState<number | null>(null);
  const capturingLaneRef = useRef<number | null>(null);
  /** キー割り当て変更時の警告 (重複・予約キー等)。 */
  const [keybindMsg, setKeybindMsg] = useState<string | null>(null);
  /** 変更中レーンを state と ref (キーボード処理から読む) の両方に入れる。 */
  const setCapturing = (lane: number | null) => {
    capturingLaneRef.current = lane;
    setCapturingLane(lane);
  };
  /** タップ較正 (メトロノーム 8 回に合わせてタップし、ずれの中央値から
   * 判定調整を決める)。mode "recommend" は Bluetooth 用で、結果を
   * 自動適用せず推奨値として表示してユーザーが決める。 */
  const [calibrating, setCalibrating] = useState(false);
  const [calTaps, setCalTaps] = useState(0);
  const [calMsg, setCalMsg] = useState<string | null>(null);
  /** 較正で出した推奨値 (Bluetooth 用。null = 推奨なし)。
   * ユーザーが「この値で適用する」を押すまで判定調整は変わらない。 */
  const [calPending, setCalPending] = useState<number | null>(null);
  /** プレイ記録から出した判定調整の推奨値 (Team G 2026-11-27)。
   * finish() でタップずれの中央値から決め、結果画面でワンタップ適用
   * できる。null = 推奨なし (ずれが小さい・タップが少ない・既に合っている)。 */
  const [tapAdvice, setTapAdvice] = useState<{ medianDeltaMs: number; recommendedOffsetMs: number } | null>(null);
  /** Bluetooth 出力の確認結果。 */
  const [btState, setBtState] = useState<"idle" | "checking" | "done" | "error">("idle");
  const [btResult, setBtResult] = useState<BluetoothDetectResult | null>(null);
  /** 判定調整の折りたたみを開くか (結果画面・Bluetoothバナーからの
   * 導線で、開いたまま選曲画面へ戻るために使う)。 */
  const [latencyOpen, setLatencyOpen] = useState(false);
  const latencyDetailsRef = useRef<HTMLDetailsElement | null>(null);
  /** Bluetooth 自動検出のバナーをこのセッションで閉じたか
   * (一度閉じたら再表示しない)。 */
  const [btBannerDismissed, setBtBannerDismissed] = useState(false);
  /** Bluetooth 自動検出を 1 回だけ実行したか (マウント時に 1 回)。 */
  const btAutoCheckedRef = useRef(false);
  const calRef = useRef<{
    ctx: AudioContext | null;
    clicks: number[];
    deltas: number[];
    timer: number | null;
    /** 次に照合するクリックの番号 (順番に照合するため)。 */
    nextIndex: number;
    /** "auto" = 終了時に自動適用、"recommend" = 推奨値として表示。 */
    mode: "auto" | "recommend";
  }>({ ctx: null, clicks: [], deltas: [], timer: null, nextIndex: 0, mode: "auto" });
  /** 曲検索 (タイトル絞り込み)。 */
  const [query, setQuery] = useState("");
  /** アーティスト検索 (アーティスト名で絞り込み)。 */
  const [artistQuery, setArtistQuery] = useState("");
  /** 曲の並べ替え。standard = 登録順、title = 五十音順。 */
  const [sortMode, setSortMode] = useState<"standard" | "title" | "bpm" | "duration">("standard");
  /** 曲リストのスクロール容器 (アーティスト切替時に先頭へ戻す)。 */
  const songListRef = useRef<HTMLDivElement | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showStart, setShowStart] = useState(false);
  const [hud, setHud] = useState({ score: 0, combo: 0, counts: emptyJudgeCounts() });
  const [result, setResult] = useState<PlayResult | null>(null);
  /** 歌詞表示 (既定 ON。OFF にすれば歌詞は一切出ない)。localStorage に保存。 */
  const [lyricsEnabled, setLyricsEnabled] = useState(() => loadRhythmLyricsEnabled());
  /** カタカナ読みの表示 (既定 ON。/music と同じ設定)。 */
  const [kanaEnabled, setKanaEnabled] = useState(() => loadLyricsKanaEnabled());
  /** 背景 MV のオン/オフ (既定 ON)。localStorage に保存。MV がある曲だけ有効。 */
  const [bgMvEnabled, setBgMvEnabled] = useState(() => loadRhythmBgMvEnabled());
  /** 背景 MV の読み込み失敗 (ドライブの上限ロック等)。true の間は通常背景。 */
  const [bgMvFailed, setBgMvFailed] = useState(false);
  /** 背景 MV の読み込み失敗の理由 (video.error.code。2=ネットワーク、
   * 3=デコード失敗、4=形式が開けない。学校の PC でドライブが開けない
   * ときの切り分け用に表示する)。 */
  const [bgMvErrorCode, setBgMvErrorCode] = useState<number | null>(null);
  /** 背景 MV の <video> の再マウント用キー (読み込み失敗時の 1 回だけの
   * 再試行で使う。MvPlayer.tsx と同じ方針)。 */
  const [bgMvVideoKey, setBgMvVideoKey] = useState(0);
  /** 背景 MV の再試行を 1 回だけにしたか (曲ごと・開始ごとにリセット)。 */
  const bgMvRetriedRef = useRef(false);
  /** 背景 MV が重くて自動停止した (フレーム時間が閾値を超過)。 */
  const [bgMvHeavy, setBgMvHeavy] = useState(false);
  /** 背景 MV の <video> (RhythmBgMv.tsx が描く)。同期は rAF ループで行う。 */
  const bgMvVideoRef = useRef<HTMLVideoElement | null>(null);
  /** 重さ監視用 (rAF ループから読む)。60 フレーム分の合計・回数。 */
  const bgMvFrameSumRef = useRef(0);
  const bgMvFrameCountRef = useRef(0);
  const bgMvLastFrameRef = useRef(0);
  const bgMvFrameIndexRef = useRef(0);
  const bgMvHeavyRef = useRef(false);
  /** 重い窓が連続した回数。BG_MV_HEAVY_WINDOWS 回続いたら止める。 */
  const bgMvHeavyWindowsRef = useRef(0);
  /** 歌詞ストリップに渡す再生位置 (秒)。行が変わるときだけ更新する
   * (毎フレーム setState すると再レンダーが 60fps になるため)。 */
  const [lyricsTimeSec, setLyricsTimeSec] = useState(0);
  /** 同期歌詞の行 (rAF ループから読む)。plain・歌詞なし・OFF のとき null。 */
  const lyricsLinesRef = useRef<LyricLine[] | null>(null);
  const lyricsIdxRef = useRef(-1);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const progressRef = useRef<HTMLDivElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** ポインタ ID → 押したレーン。離した位置のレーンではなく押したレーンで
   * 尾を判定するため (指が滑って隣レーンで離しても元のホールドが残らない)。 */
  const pointerLaneRef = useRef(new Map<number, number>());
  /** 「スタート!」表示を消すタイマー (再スタート時の競合防止用)。 */
  const showStartTimerRef = useRef<number | null>(null);
  /** 開始時のリードイン (余白) の開始・終了時刻 (performance.now() 基準)。
   * startGame でフィールドを表示してから約1秒だけ音を鳴らさず、構える
   * 時間を作る。リードイン中は nowMs() が仮想クロックを返す。
   * leadInToken はリードイン待ちの中断検出用 (ポーズ・アンマウント時に進める)。 */
  const leadInStartRef = useRef(0);
  const leadInUntilRef = useRef<number | null>(null);
  const leadInTokenRef = useRef(0);
  /** リードイン中のポーズで止めた時点の経過時間 (ms)。
   * ポーズ中はリードインタイマーを止め、再開時に残りを続けるためのもの。
   * null = リードイン中にポーズしていない (リードイン後・未開始)。 */
  const leadInElapsedRef = useRef<number | null>(null);
  /** 判定クロックの補間用アンカー (Team G 2026-11-27)。
   * audio.currentTime はブラウザ依存で粗い間隔 (15〜250ms) でしか更新
   * されないため、そのまま読むと判定が系統的に早めにずれる (読み値が
   * 真値より最大で更新間隔だけ遅れる)。読み値が変わるたびに
   * performance.now() で再アンカーし、変わらない間は壁時計で進める
   * ことで階段状の更新を滑らかにする。誤差は rAF の1フレーム分
   * (約16ms・PERFECT窓 ±40ms の内側) までに抑えられる。
   * ポーズ中・再生開始前は補間しない (凍結が正しい挙動のため)。 */
  const clockRawMsRef = useRef<number | null>(null);
  const clockPerfMsRef = useRef(0);
  const clockInterpReadyRef = useRef(false);
  /** プレイ中のタップずれ (tapClock - noteTime) の記録 (Team G 2026-11-27)。
   * nowMs() は judgeOffset と出力遅延を既に含むため、記録されるずれは
   * 「真の遅れ + judgeOffset」になる。中央値が系統的にずれていれば、
   * 結果画面で判定調整の推奨値をワンタップで適用できるようにする
   * (Bluetooth のコーデック遅延は outputLatency に含まれず、
   * 自動検出もラベル・閾値の都合で届かないため、実プレイからの測定が
   * 最も確実な補正経路になる)。上限 300 件で古いものから捨てる。 */
  const tapDeltasRef = useRef<number[]>([]);
  const chartRef = useRef<RhythmChart | null>(null);
  const songRef = useRef<RhythmSong | null>(null);
  const noteStateRef = useRef<{ head: boolean; tail: boolean }[]>([]);
  /** 黄色いキーポイントノーツの番号 (startGame で設定。描画・ヒット音で読む)。 */
  const keyNoteIdxRef = useRef<Set<number>>(new Set());
  /** レーンごとのホールド中ノーツ番号 (頭を判定済み・尾をまだ離していない)。 */
  const activeHoldRef = useRef<(number | null)[]>([null, null, null, null, null]);
  const pressedRef = useRef<number[]>([0, 0, 0, 0, 0]);
  const countsRef = useRef<JudgeCounts>(emptyJudgeCounts());
  const comboRef = useRef(0);
  const maxComboRef = useRef(0);
  /** このプレイ開始時のベストコンボ (バナー判定用)。 */
  const prevBestComboRef = useRef(0);
  /** このプレイで最長コンボバナーを出したか (1回だけ)。 */
  const comboBannerShownRef = useRef(false);
  /** サビ試聴中の曲 id (null = 試聴なし)。 */
  const [previewId, setPreviewId] = useState<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const previewTokenRef = useRef(0);
  const scoreRef = useRef(0);
  const finishedRef = useRef(false);
  const lastJudgeRef = useRef<{ judge: Judge; at: number; deltaMs: number | null } | null>(null);
  /** ヒット演出 (光の輪・粒子・レーンの光柱)。判定・同期には一切影響しない
   * 見た目だけのリスト。古いものは描画側で捨てる (上限 24 件)。 */
  const hitFxRef = useRef<
    { lane: number; judge: Judge; isKey: boolean; at: number; seed: number }[]
  >([]);
  const phaseRef = useRef<Phase>("select");
  phaseRef.current = phase;
  /** 対戦モードのフック (rAF ループ・finish から読むため ref にも入れる)。 */
  const versusRef = useRef<RhythmVersusHooks | undefined>(versus);
  versusRef.current = versus;
  /** 妨害の効果 (描画ループから読むため ref にも入れる)。 */
  const sabotageRef = useRef<RhythmVersusSabotage | null>(null);
  sabotageRef.current = versus?.sabotage ?? null;
  /** 対戦の進行を送った最後の時刻 (performance.now() 基準。約200ms間隔)。 */
  const lastProgressSentRef = useRef(0);
  /** startGame の再入防止 (StrictMode の二重マウント対策)。 */
  const startingRef = useRef(false);
  /** 対戦の同時スタートまでの残り秒 (カウントダウン表示用)。 */
  const [versusCountdown, setVersusCountdown] = useState<number | null>(null);
  judgeOffsetRef.current = judgeOffset;
  /** ヒット音 (シャンシャン音) 用の AudioContext (遅延生成・使い回し) と
   * 曲の音量のミラー (pressLane から読む)。volume が 0 なら鳴らない。 */
  const hitCtxRef = useRef<AudioContext | null>(null);
  /** 曲を WebAudio 経由で鳴らすためのノード (判定クロックの遅延補正用)。
   * MediaElementAudioSourceNode で <audio> を AudioContext に繋ぐと、
   * 音が耳に届くのは audio.currentTime より outputLatency だけ遅れる。
   * その遅延を nowMs() で差し引くことで、聞こえるビートと判定ラインが合う。
   * (素の <audio> のままだと遅延は未補正で、PERFECT ±40ms に対して
   * 端末の出力遅延は数十〜数百ms あり、耳で合わせても PERFECT が出にくい。) */
  const musicSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const musicGainRef = useRef<GainNode | null>(null);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;

  const songs = useMemo(() => rhythmSongsByGroup(group), [group]);
  const visibleSongs = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = !q
      ? [...songs]
      : songs.filter((s) => s.title.toLowerCase().includes(q));
    // 並べ替え (standard = 登録順。ILLIT 等の曲順は人気順相当のため既定)。
    if (sortMode === "title") list.sort((a, b) => a.title.localeCompare(b.title, "ja"));
    else if (sortMode === "bpm") list.sort((a, b) => a.bpm - b.bpm);
    else if (sortMode === "duration") list.sort((a, b) => a.durationSec - b.durationSec);
    return list;
  }, [songs, query, sortMode]);
  /** アーティスト一覧 (検索で絞り込み。選択中のアーティストは検索に
   * 合わなくても先頭に残し、今どこにいるか分かるようにする)。 */
  const visibleGroups = useMemo(() => {
    const all = (Object.keys(RHYTHM_GROUPS) as RhythmGroup[]).map((g) => ({
      g,
      meta: RHYTHM_GROUPS[g],
      count: rhythmSongsByGroup(g).length,
    }));
    const q = artistQuery.trim().toLowerCase();
    if (!q) return all;
    const hit = all.filter(
      ({ meta }) => meta.label.toLowerCase().includes(q) || meta.artist.toLowerCase().includes(q),
    );
    if (!hit.some(({ g }) => g === group)) {
      const cur = all.find(({ g }) => g === group);
      if (cur) return [cur, ...hit];
    }
    return hit;
  }, [artistQuery, group]);
  const song = rhythmSongById(songId) ?? RHYTHM_SONGS[0];
  /** 選択中の曲の譜面データ (取得済みの曲IDとセットで持つ。曲を切り替えた
   * 直後に前の曲のデータで譜面を作らないため)。 */
  const [chartData, setChartData] = useState<RhythmChartData | null>(null);
  const [chartDataError, setChartDataError] = useState<string | null>(null);
  const [chartDataRetry, setChartDataRetry] = useState(0);
  useEffect(() => {
    if (!song) return;
    let cancelled = false;
    setChartDataError(null);
    loadRhythmChartData(song.id)
      .then((data) => {
        if (!cancelled) setChartData(data);
      })
      .catch(() => {
        if (!cancelled) {
          setChartDataError("譜面データの読み込みに失敗しました。通信を確認して再試行してください。");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [song, chartDataRetry]);
  const chartDataReady = chartData !== null && chartData.songId === song?.id;
  /** mvLibrary の曲 ID (リズムの曲 ID は ILLIT だけ素の ID なので変換する)。 */
  const mvSongId = rhythmMvSongId(song.id, song.group);
  // 選択中の曲の全難易度譜面 (レベル・ノーツ数表示用)。
  // キーポイント (黄色ノーツ) を適用した譜面にする (表示・判定・結果が一致)。
  const charts = useMemo(() => {
    if (!song || !chartDataReady || !chartData) return null;
    const make = (d: RhythmDifficulty) =>
      applyKeyPoints(generateChart(song, d, chartData.onsets), song, chartData.keyPoints).chart;
    return {
      easy: make("easy"),
      normal: make("normal"),
      hard: make("hard"),
      expert: make("expert"),
    } as Record<RhythmDifficulty, RhythmChart>;
  }, [song, chartData, chartDataReady]);

  /** 背景 MV の URL (設定 ON かつ MV がある曲のときだけ)。MV がない曲は null。 */
  const bgMvUrl = useMemo(() => {
    if (!bgMvEnabled) return null;
    const entry = getMvEntry(mvSongId);
    return entry ? getMvUrl(entry) : null;
  }, [bgMvEnabled, mvSongId]);
  /** 背景 MV を実際に表示するか (読み込み失敗・重さによる自動停止では出さない)。 */
  const bgMvActive = bgMvUrl !== null && !bgMvFailed && !bgMvHeavy;
  /** 描画ループ (rAF) から読むための ref。レンダリング時に同期する
   * (phaseRef と同じパターン)。 */
  const bgMvActiveRef = useRef(false);
  bgMvActiveRef.current = bgMvActive;
  /** 背景 MV の開始オフセット (秒) の rAF 用ミラー。 */
  const bgMvOffsetRef = useRef(0);
  bgMvOffsetRef.current = mvOffsetSec(mvSongId);

  const applyJudge = useCallback((j: Judge, lane?: number, isKey = false, deltaMs?: number) => {
    countsRef.current[j]++;
    scoreRef.current += JUDGE_SCORE[j];
    if (j === "bad" || j === "miss") {
      comboRef.current = 0;
    } else {
      comboRef.current++;
      maxComboRef.current = Math.max(maxComboRef.current, comboRef.current);
      // 最長コンボ更新 (初回プレイ以外): 過去のベストを超えた瞬間に
      // 1回だけバナーを出す。結果画面でも更新表示する (finish 側)。
      const cs = songRef.current;
      const cc = chartRef.current;
      if (
        cs &&
        cc &&
        !comboBannerShownRef.current &&
        prevBestComboRef.current > 0 &&
        maxComboRef.current > prevBestComboRef.current
      ) {
        comboBannerShownRef.current = true;
        notifyComboRecord(cs.id, cc.difficulty, cs.title, maxComboRef.current, prevBestComboRef.current);
      }
    }
    lastJudgeRef.current = { judge: j, at: performance.now(), deltaMs: deltaMs ?? null };
    // ヒット演出を1つ積む (MISS は出さない。BAD は小さく灰色)。
    if (lane !== undefined && j !== "miss") {
      const fx = hitFxRef.current;
      fx.push({ lane, judge: j, isKey, at: performance.now(), seed: Math.random() });
      if (fx.length > 24) fx.splice(0, fx.length - 24);
    }
    setHud({
      score: scoreRef.current,
      combo: comboRef.current,
      counts: { ...countsRef.current },
    });
  }, []);

  const nowMs = useCallback((): number => {
    const audio = audioRef.current;
    const s = songRef.current;
    if (!audio || !s) return 0;
    // リードイン中 (音が鳴る前) は判定クロックを仮想的に進める。開始時の
    // 余白 1000ms の間、ノーツは音楽が鳴る前から落ち始め、音が鳴り始める
    // 瞬間 (リードイン終了時) に audio.currentTime 基準の時刻 (-offsetMs)
    // と一致する。音とノーツの同期は崩さない (譜面時刻・オフセット不変)。
    const until = leadInUntilRef.current;
    if (until !== null) {
      const now = performance.now();
      if (now < until) {
        return -(s.offsetMs ?? 0) - RHYTHM_LEAD_IN_MS + (now - leadInStartRef.current);
      }
      leadInUntilRef.current = null;
    }
    // 曲頭の無音リード (offsetMs) を差し引き、プレイヤーの判定調整
    // (judgeOffset) を足す。描画・判定・MISS 掃引はすべてこの時刻で
    // 統一するため、ずらしても見た目と判定が食い違わない。
    // 曲を WebAudio 経由で鳴らしている場合は、耳に届く音が
    // audio.currentTime より outputLatency だけ遅れる分を差し引く。
    // (素の <audio> ではこの遅延が無補正で、PERFECT ±40ms に対して
    // 端末の出力遅延は数十〜数百ms に達し、耳で合わせても判定が遅れる。)
    const latencyMs =
      musicSourceRef.current && hitCtxRef.current
        ? (hitCtxRef.current.outputLatency ?? hitCtxRef.current.baseLatency ?? 0) * 1000
        : 0;
    // audio.currentTime の読み値を performance.now() で補間する (Team G)。
    // 読み値が変わらない間も壁時計で進めるため、判定クロックは階段状に
    // ならず、タップの判定誤差は rAF 1フレーム分までに収まる。
    const rawMs = audio.currentTime * 1000;
    let audioMs: number;
    if (audio.paused) {
      // ポーズ中は時刻を凍結する。補間すると壁時計分だけ進んでしまう。
      // 再開時は次の読み値の変化で再アンカーする。
      clockInterpReadyRef.current = false;
      audioMs = rawMs;
    } else if (clockRawMsRef.current === null || rawMs !== clockRawMsRef.current) {
      // 読み値が変わったときだけ再アンカーする。再生開始直後 (raw が
      // 0 のまま) は補間せず凍結したままにする (audio.play() の非同期
      // 開始待ちの間、壁時計で進めると時刻が先走るため)。
      clockRawMsRef.current = rawMs;
      clockPerfMsRef.current = performance.now();
      clockInterpReadyRef.current = rawMs > 0;
      audioMs = rawMs;
    } else if (clockInterpReadyRef.current) {
      audioMs = rawMs + (performance.now() - clockPerfMsRef.current);
    } else {
      audioMs = rawMs;
    }
    return audioMs - (s.offsetMs ?? 0) + judgeOffsetRef.current - latencyMs;
  }, []);

  /** 保持中のホールドの尾を判定して離す (キー離し・ポーズ時共通)。
   * 尾の ±160ms 以内ならそのずれで判定し、外なら MISS。 */
  const releaseHold = useCallback(
    (lane: number) => {
      const idx = activeHoldRef.current[lane];
      if (idx == null) return;
      activeHoldRef.current[lane] = null;
      const chart = chartRef.current;
      if (!chart) return;
      const note = chart.notes[idx];
      const st = noteStateRef.current[idx];
      if (!note || note.type !== "hold" || !note.endTime || !st || st.tail) return;
      st.tail = true;
      const t = nowMs();
      const judge =
        Math.abs(t - note.endTime) <= 160 ? judgeDelta(t - note.endTime) : "miss";
      applyJudge(judge, lane, keyNoteIdxRef.current.has(idx), judge === "miss" ? undefined : t - note.endTime);
    },
    [applyJudge, nowMs],
  );

  /** 判定ラインを過ぎたノーツを MISS にする (毎フレーム)。 */
  const sweepMisses = useCallback(
    (t: number) => {
      const chart = chartRef.current;
      if (!chart) return;
      for (let i = 0; i < chart.notes.length; i++) {
        const n = chart.notes[i];
        const st = noteStateRef.current[i];
        if (!st) continue;
        if (n.type === "tap") {
          if (!st.head && t > n.time + 160) {
            st.head = true;
            applyJudge("miss");
          }
        } else if (n.endTime) {
          if (!st.head && t > n.time + 160) {
            // 頭を叩けなかったホールドは頭・尾とも MISS。
            st.head = true;
            st.tail = true;
            applyJudge("miss");
            applyJudge("miss");
          } else if (st.head && !st.tail && t > n.endTime) {
            // 尾まで押し続けているなら、尾の判定は成功 (PERFECT)。
            // 修正前は endTime+160ms で無条件に MISS にしていたため、
            // ホールドを最後まで押さえていたのに MISS になるバグがあった。
            // 指を離した場合は releaseHold が尾を判定済みのため、ここに
            // 来るのは押し続けている場合だけ (念のため activeHold も確認)。
            st.tail = true;
            const stillHeld = activeHoldRef.current[n.lane] === i;
            if (stillHeld) activeHoldRef.current[n.lane] = null;
            applyJudge(stillHeld ? "perfect" : "miss", stillHeld ? n.lane : undefined, keyNoteIdxRef.current.has(i));
          }
        }
      }
    },
    [applyJudge],
  );

  const finish = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    const audio = audioRef.current;
    if (audio) audio.pause();
    const chart = chartRef.current;
    const s = songRef.current;
    if (!chart || !s) return;
    // 残っている未判定はすべて MISS にする。
    sweepMisses(Infinity);
    const total = chart.totalJudgments;
    const score = scoreRef.current;
    const accuracy = total > 0 ? score / (total * 1000) : 0;
    const rank = rankForAccuracy(accuracy);
    const counts = { ...countsRef.current };
    const fc = isFullCombo(counts);
    const ap = isAllPerfect(counts, total);
    const isNewBest = saveRhythmBest(s.id, chart.difficulty, score);
    const best = loadRhythmBest(s.id, chart.difficulty);
    const isNewBestCombo = saveRhythmBestCombo(s.id, chart.difficulty, maxComboRef.current);
    const bestCombo = loadRhythmBestCombo(s.id, chart.difficulty);
    // プレイ記録から判定調整の推奨値を出す (Team G 2026-11-27)。
    // delta = 真の遅れ + judgeOffset のため、推奨値 = judgeOffset - 中央値。
    // 対戦モードでは相手と条件の違う判定調整の提案を出さない (ソロのみ)。
    // タップ 10 回未満・中央値の絶対値 50ms 未満 (PERFECT窓の外に出ない)・
    // 推奨値と現行値の差 20ms 未満のときは出さない (ノイズ・無意味な提案を防ぐ)。
    if (!versusRef.current) {
      const deltas = tapDeltasRef.current;
      if (deltas.length >= 10) {
        const med = median(deltas);
        if (med !== null && Math.abs(med) >= 50) {
          const recommended = clampLatencyOffset(Math.round(judgeOffsetRef.current - med));
          if (Math.abs(recommended - judgeOffsetRef.current) >= 20) {
            setTapAdvice({ medianDeltaMs: Math.round(med), recommendedOffsetMs: recommended });
          }
        }
      }
    }
    // 対戦モードではソロの戦績として記録しない (親が rhythm-versus
    // として勝敗を記録する)。ソロのときだけ従来通り記録する。
    const v = versusRef.current;
    if (!v) {
      reportGameResult("rhythm", rank === "S" || rank === "A" ? "win" : "lose", {
        record: { key: `rhythm:score:${s.id}:${chart.difficulty}`, value: score, lowerIsBetter: false },
        // 精度 (0〜10000) を直接送る。譜面再取得での変換失敗時に生スコアが
        // 送られてランキング集計から除外される問題 (2026-12-15) の回避。
        serverScore: Math.round(Math.min(1, Math.max(0, accuracy)) * 10000),
      });
    }
    setResult({
      score,
      maxCombo: maxComboRef.current,
      counts,
      rank,
      accuracy,
      fullCombo: fc,
      allPerfect: ap,
      isNewBest,
      best,
      isNewBestCombo,
      bestCombo,
      timing: summarizeTimingDeltas(tapDeltasRef.current),
    });
    setPhase("result");
    // 対戦モード: 結果を親へ送る (親が相手の結果と合わせて表示する)。
    if (v?.onFinish) {
      v.onFinish({
        score,
        maxCombo: maxComboRef.current,
        misses: counts.miss,
        accuracy,
        rank,
      });
    }
  }, [sweepMisses]);

  /** タップ較正を終える (タイマー・AudioContext を片付け、ずれの中央値
   * から判定調整を決める)。タップが遅れる (delta > 0) ほど判定調整は
   * マイナス側になる (遅く叩く人は - が正しい。符号は nowMs の定義
   * から導出: 遅いタップは delta = 遅延 + judgeOffset になるため)。
   * 較正用コンテキストの出力遅延は nowMs() がゲーム中に既に差し引く
   * ため、判定調整に含めるのは「出力遅延を除いた残り」だけにする
   * (computeCalibrationOffset を参照)。mode "recommend" (Bluetooth 用)
   * のときは自動適用せず、推奨値として表示してユーザーが決める。 */
  const finishCalibration = useCallback(() => {
    const { ctx, deltas, timer, mode } = calRef.current;
    if (timer !== null) window.clearTimeout(timer);
    let latMs = 0;
    if (ctx) {
      // クリックを鳴らしたコンテキストはレンダリング済みのため、
      // outputLatency が読める。Safari は outputLatency 未対応のため
      // baseLatency にフォールバックする。読めなければ 0。
      latMs = ((ctx.outputLatency ?? ctx.baseLatency ?? 0) as number) * 1000;
      void ctx.close().catch(() => {});
    }
    calRef.current = { ctx: null, clicks: [], deltas: [], timer: null, nextIndex: 0, mode: "auto" };
    setCalibrating(false);
    if (deltas.length < 4) {
      setCalMsg(`タップが ${deltas.length} 回だけでした。もう一度お試しください。`);
      return;
    }
    const res = computeCalibrationOffset(deltas, latMs);
    const sign = (v: number) => (v > 0 ? `+${v}` : `${v}`);
    if (mode === "recommend") {
      setCalPending(res.offsetMs);
      setCalMsg(
        `タップのずれの中央値は ${sign(res.medianDeltaMs)}ms（出力遅延 約${res.outputLatencyMs}ms を除くと ${sign(res.residualMs)}ms）。推奨する判定調整は ${sign(res.offsetMs)}ms です。下のボタンで適用できます。`,
      );
      return;
    }
    setJudgeOffset(res.offsetMs);
    saveLatencyOffset(res.offsetMs);
    setCalMsg(
      `タップのずれの中央値は ${sign(res.medianDeltaMs)}ms（出力遅延 約${res.outputLatencyMs}ms を除くと ${sign(res.residualMs)}ms）。判定調整を ${sign(res.offsetMs)}ms に設定しました。`,
    );
  }, []);

  const cancelCalibration = useCallback(() => {
    const { ctx, timer } = calRef.current;
    if (timer !== null) window.clearTimeout(timer);
    if (ctx) void ctx.close().catch(() => {});
    calRef.current = { ctx: null, clicks: [], deltas: [], timer: null, nextIndex: 0, mode: "auto" };
    setCalibrating(false);
    setCalMsg("キャリブレーションをやめました。");
  }, []);

  /** 推奨値 (Bluetooth 用較正の結果) を判定調整に適用する。 */
  const applyCalPending = useCallback(() => {
    if (calPending === null) return;
    setJudgeOffset(calPending);
    saveLatencyOffset(calPending);
    setCalMsg(`判定調整を ${calPending > 0 ? `+${calPending}` : calPending}ms に設定しました。`);
    setCalPending(null);
  }, [calPending]);

  /** Bluetooth 出力を確認する (端末名 + 出力遅延)。ボタン押下から呼ぶ
   * (ユーザー操作の中で AudioContext を作るため)。 */
  const checkBluetooth = useCallback(async () => {
    if (btState === "checking") return;
    setBtState("checking");
    setBtResult(null);
    try {
      const r = await detectBluetoothOutput();
      setBtResult(r);
      setBtState("done");
    } catch {
      setBtState("error");
    }
  }, [btState]);

  /** Bluetooth 出力の自動検出 (Team B・遅延調整の見つけやすさ改善)。
   * 選曲画面の表示時に 1 回だけ detectBluetoothOutput() を呼ぶ。
   * 手動の「Bluetoothを確認する」と同じ検出を再利用する
   * (端末名 + 出力遅延)。Bluetooth らしい出力が見つかったときだけ
   * バナーを出す。検出できなかった (unknown / unsupported) ときは
   * 何も出さない。対戦モードでは選曲画面がないため実行しない。
   * AudioContext はユーザー操作なしで作るため、ブラウザによっては
   * suspended のまま出力遅延が読めないことがある (ベストエフォート)。
   * バナーは閉じればこのセッションでは再表示しない。 */
  useEffect(() => {
    if (versus || btAutoCheckedRef.current) return;
    btAutoCheckedRef.current = true;
    let alive = true;
    void detectBluetoothOutput()
      .then((r) => {
        if (!alive) return;
        if (r.status === "bluetooth" || r.status === "likely-bluetooth") {
          setBtResult(r);
          setBtState("done");
          setBtBannerDismissed(false);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [versus]);

  /** 判定調整の折りたたみを開いて選曲画面へ戻ったとき、その場所まで
   * スクロールする (結果画面・Bluetoothバナーからの導線用)。 */
  useEffect(() => {
    if (latencyOpen && phase === "select") {
      latencyDetailsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [latencyOpen, phase]);

  /** タップ較正を開始する。500ms 間隔のメトロノームを 8 回鳴らす。
   * mode "recommend" (Bluetooth 用) は結果を自動適用しない。 */
  const startCalibration = useCallback(
    (mode: "auto" | "recommend" = "auto") => {
      try {
        const Ctor =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        const ctx = new Ctor();
        const perf0 = performance.now();
        const ctx0 = ctx.currentTime;
        const clicks: number[] = [];
        for (let i = 0; i < 8; i++) {
          const t = ctx0 + 0.8 + i * 0.5;
          clicks.push(perf0 + (t - ctx0) * 1000);
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.frequency.value = 1000;
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.4, t + 0.005);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
          osc.connect(g);
          g.connect(ctx.destination);
          osc.start(t);
          osc.stop(t + 0.08);
        }
        calRef.current = {
          ctx,
          clicks,
          deltas: [],
          timer: window.setTimeout(() => finishCalibration(), 800 + 8 * 500 + 700),
          nextIndex: 0,
          mode,
        };
        setCalPending(null);
        setCalTaps(0);
        setCalMsg(null);
        setCalibrating(true);
      } catch {
        setCalMsg("キャリブレーションを開始できませんでした。");
      }
    },
    [finishCalibration],
  );

  /** 較正中の 1 タップを記録する (順番に照合し、最も近いクリックでは
   * なく次のクリックとの差を取る。Bluetooth で 250ms 以上遅れた
   * タップも正しいクリックに照合できる)。 */
  const tapCalibration = useCallback(() => {
    const { clicks, deltas, nextIndex } = calRef.current;
    if (clicks.length === 0) return;
    const now = performance.now();
    const m = matchCalibrationTap(clicks, nextIndex, now);
    if (!m) return;
    calRef.current.nextIndex = m.index + 1;
    deltas.push(m.deltaMs);
    setCalTaps(deltas.length);
    if (deltas.length >= 8) finishCalibration();
  }, [finishCalibration]);

  /** サビ試聴を止める (曲を変える・ゲーム開始・画面離脱・15秒経過時)。 */
  const stopPreview = useCallback(() => {
    previewTokenRef.current++;
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    const audio = previewAudioRef.current;
    if (audio) {
      audio.onended = null;
      audio.pause();
      previewAudioRef.current = null;
    }
    setPreviewId(null);
  }, []);

  /** サビ試聴の開始/停止を切り替える。別曲の試聴中なら止めてから開始する。
   * 試聴はゲーム本編とは別の Audio 要素で鳴らすため、判定クロックや
   * WebAudio グラフと干渉しない。音量はゲームの音量設定に従う。 */
  const togglePreview = useCallback(
    async (target: RhythmSong) => {
      if (previewId === target.id) {
        stopPreview();
        return;
      }
      stopPreview();
      setSongId(target.id);
      const token = ++previewTokenRef.current;
      const url = await loadRhythmAudio(target);
      if (token !== previewTokenRef.current || !url) return;
      const startSec = findChorusStartSec(target);
      const audio = new Audio(url);
      audio.volume = volumeRef.current;
      try {
        audio.currentTime = startSec;
      } catch {
        // メタデータ未読込の環境では読み込み後にシークする。
        audio.addEventListener(
          "loadedmetadata",
          () => {
            audio.currentTime = startSec;
          },
          { once: true },
        );
      }
      audio.onended = () => stopPreview();
      try {
        await audio.play();
      } catch {
        return;
      }
      if (token !== previewTokenRef.current) {
        audio.pause();
        return;
      }
      previewAudioRef.current = audio;
      setPreviewId(target.id);
      previewTimerRef.current = window.setTimeout(
        () => stopPreview(),
        CHORUS_PREVIEW_SEC * 1000,
      );
    },
    [previewId, stopPreview],
  );

  const startGame = useCallback(async () => {
    if (startingRef.current) return;
    startingRef.current = true;
    const s = rhythmSongById(songId);
    if (!s) {
      startingRef.current = false;
      return;
    }
    // 譜面データが未取得でも、ここで取得してから始める (対戦の自動開始や
    // 取得前のダブルクリックでも譜面なしで始めない。失敗したら表示して戻る)。
    let data: RhythmChartData;
    try {
      data = await loadRhythmChartData(s.id);
      setChartData(data);
      setChartDataError(null);
    } catch {
      setChartDataError("譜面データの読み込みに失敗しました。通信を確認して再試行してください。");
      setLoadError("譜面データの読み込みに失敗しました。もう一度試してください。");
      startingRef.current = false;
      return;
    }
    const chart = applyKeyPoints(
      generateChart(s, difficulty, data.onsets),
      s,
      data.keyPoints,
    ).chart;
    stopPreview();
    prevBestComboRef.current = loadRhythmBestCombo(s.id, difficulty);
    comboBannerShownRef.current = false;
    setLoadError(null);
    setResult(null);
    // 判定クロックの補間アンカーとタップずれ記録をリセットする (Team G)。
    // 新しい音源・新しいプレイの測定を古い値と混ぜない。
    clockRawMsRef.current = null;
    clockInterpReadyRef.current = false;
    tapDeltasRef.current = [];
    setTapAdvice(null);
    setPhase("loading");
    const url = await loadRhythmAudio(s);
    if (!url) {
      setLoadError("音源の読み込みに失敗しました。もう一度試してください。");
      setPhase("select");
      startingRef.current = false;
      return;
    }
    const audio = new Audio(url);
    // 曲を WebAudio 経由で鳴らす (判定クロックの遅延補正のため)。
    // クリック操作内 (startGame はボタン押下から呼ばれる) で作るので
    // AudioContext は "running" で立ち上がる。失敗時は素の <audio> に
    // フォールバックする (その場合は出力遅延の補正は無し)。
    try {
      const oldSrc = musicSourceRef.current;
      if (oldSrc) oldSrc.disconnect();
      if (!hitCtxRef.current) {
        hitCtxRef.current = new (window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
      }
      const ctx = hitCtxRef.current;
      if (ctx.state !== "running") {
        // 対戦の自動開始などユーザー操作から離れた開始では suspended の
        // ままのことがある。その状態で WebAudio に繋ぐと曲が無音になる
        // ため、短く resume を待ち、起きなければ素の <audio> で鳴らす
        // (出力遅延の補正は付かないが、無音よりは確実に遊べる)。
        // 音が鳴る前の待ちなので判定クロック・同期には影響しない。
        await Promise.race([
          ctx.resume().catch(() => {}),
          new Promise<void>((r) => window.setTimeout(r, 150)),
        ]);
      }
      if (ctx.state !== "running") throw new Error("AudioContext not running");
      const src = ctx.createMediaElementSource(audio);
      const gain = ctx.createGain();
      gain.gain.value = volume;
      src.connect(gain);
      gain.connect(ctx.destination);
      musicSourceRef.current = src;
      musicGainRef.current = gain;
      // GainNode で音量を制御するので <audio> 側は 1 にする。
      audio.volume = 1;
    } catch {
      musicSourceRef.current = null;
      musicGainRef.current = null;
      audio.volume = volume;
    }
    audio.onended = () => finish();
    audioRef.current = audio;
    chartRef.current = chart;
    songRef.current = s;
    noteStateRef.current = chart.notes.map(() => ({ head: false, tail: false }));
    keyNoteIdxRef.current = findKeyNoteIndices(chart, s, data.keyPoints);
    activeHoldRef.current = [null, null, null, null, null];
    pressedRef.current = [0, 0, 0, 0, 0];
    countsRef.current = emptyJudgeCounts();
    comboRef.current = 0;
    maxComboRef.current = 0;
    scoreRef.current = 0;
    hitFxRef.current = [];
    lastJudgeRef.current = null;
    finishedRef.current = false;
    lastJudgeRef.current = null;
    // 前回のプレイでリードイン中にポーズした残りは捨てる (新しい
    // プレイは最初から 1000ms のリードインをやり直す)。
    leadInElapsedRef.current = null;
    // 背景 MV の重さ監視をリセットする (前回の自動停止を引き継がない)。
    // 失敗フラグもリセットする (同じ曲の「はじめから」でも読み込み直す。
    // 曲を変えたときだけのリセットだと、一時的な失敗のあと同曲の
    // 再スタートで MV が出ないままになる)。
    bgMvHeavyRef.current = false;
    bgMvHeavyWindowsRef.current = 0;
    bgMvFrameSumRef.current = 0;
    bgMvFrameCountRef.current = 0;
    bgMvLastFrameRef.current = 0;
    bgMvFrameIndexRef.current = 0;
    setBgMvHeavy(false);
    setBgMvFailed(false);
    setBgMvErrorCode(null);
    bgMvRetriedRef.current = false;
    setBgMvVideoKey(0);
    setHud({ score: 0, combo: 0, counts: emptyJudgeCounts() });
    // 対戦モード: 全員が同じ時刻に始まるよう、startAt まで待つ。
    // 音源の読み込みはこの待ち時間の間に終わっているため、開始が遅れない。
    // 判定クロックは audio.currentTime から取るため、待ち時間は判定に
    // 影響しない (待っている間は曲が鳴っていない)。
    const vv = versusRef.current;
    if (vv?.startAt) {
      const waitMs = vv.startAt - Date.now();
      if (waitMs > 0) {
        setVersusCountdown(Math.ceil(waitMs / 1000));
        const tick = window.setInterval(() => {
          const left = vv.startAt - Date.now();
          if (left <= 0) {
            window.clearInterval(tick);
            setVersusCountdown(null);
          } else {
            setVersusCountdown(Math.ceil(left / 1000));
          }
        }, 100);
        await new Promise<void>((r) => window.setTimeout(r, waitMs));
        window.clearInterval(tick);
        setVersusCountdown(null);
      }
    }
    setShowStart(true);
    if (showStartTimerRef.current !== null) window.clearTimeout(showStartTimerRef.current);
    showStartTimerRef.current = window.setTimeout(() => setShowStart(false), 1200);
    // リードイン: フィールドを表示してから約1秒の余白を作り、構える時間を
    // 作ってから曲を鳴らし始める。譜面の時刻やオフセットは一切いじらない
    // (音とノーツの同期は audio.currentTime 基準のまま)。
    // 描画ループは phase="playing" で回り始めるため、リードイン中は
    // nowMs() の仮想クロックでノーツが落ち始める。音が鳴り始める瞬間に
    // 仮想クロックは audio 基準の時刻 (-offsetMs) と一致する。
    // 対戦モードでも同じ 1000ms を待つため、両者が同じ条件で始まる。
    setPhase("playing");
    leadInStartRef.current = performance.now();
    leadInUntilRef.current = leadInStartRef.current + RHYTHM_LEAD_IN_MS;
    const leadInToken = ++leadInTokenRef.current;
    await new Promise<void>((r) => window.setTimeout(r, RHYTHM_LEAD_IN_MS));
    leadInUntilRef.current = null;
    // 待っている間にポーズ・終了・アンマウントされたら音を鳴らさない。
    if (leadInToken !== leadInTokenRef.current || audioRef.current !== audio || phaseRef.current !== "playing") {
      startingRef.current = false;
      return;
    }
    try {
      await audio.play();
    } catch {
      setLoadError("音声の再生を開始できませんでした。");
      setPhase("select");
      startingRef.current = false;
      return;
    }
    startingRef.current = false;
  }, [songId, difficulty, volume, finish, stopPreview]);

  // 対戦モード: マウントしたらすぐ開始する (曲・難易度は固定、開始時刻は
  // startAt に合わせる)。選択画面は出さない。
  const versusStartedRef = useRef(false);
  useEffect(() => {
    if (versus && !versusStartedRef.current && chartDataReady) {
      versusStartedRef.current = true;
      void startGame();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartDataReady]);

  const pauseGame = useCallback(() => {
    const audio = audioRef.current;
    if (audio) audio.pause();
    // リードイン中のポーズはタイマーを止める (打ち切らない):
    // 経過時間を保存し、再開時に残りのリードインを続ける。音はまだ
    // 鳴っていないため、経過時間は仮想クロックの進み具合そのもの。
    // リードイン後 (音が鳴っている) のポーズでは残りは無いので null に
    // 戻し、再開時にリードインが誤って走らないようにする。
    const until = leadInUntilRef.current;
    if (until !== null) {
      leadInElapsedRef.current = Math.min(
        RHYTHM_LEAD_IN_MS,
        Math.max(0, performance.now() - leadInStartRef.current),
      );
    } else {
      leadInElapsedRef.current = null;
    }
    leadInUntilRef.current = null;
    leadInTokenRef.current++;
    // ホールドはポーズ中も保持したままにする (音が止まるので時刻は進まない)。
    // 修正前はここで全レーンの尾を即判定していたため、尾まで 160ms 以上ある
    // ホールドを押さえたままポーズする (タブ非表示の自動ポーズ含む) だけで
    // 尾が MISS になっていた。ポーズ中のキー離しは onKeyUp (paused でも
    // releaseLane を呼ぶ) がポーズ時点の時刻で尾を判定するため、離したのに
    // 再開後 PERFECT になる抜け道も塞がれている。
    setPhase("paused");
  }, []);

  const resumeGame = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio) return;
    // リードイン中のポーズからの再開: 残りのリードインを続ける。
    // 経過時間を leadInStart に織り込むことで、仮想クロック
    // (-offset - 1000 + (now - leadInStart)) がポーズ前後で連続し、
    // 音が鳴り始める瞬間にちょうど -offset になる (時刻のジャンプなし)。
    // 対戦でもリードインはローカルだけの待ち (開始同期は startAt で
    // 済んでいる) のため、相手側の進行には一切影響しない。
    const elapsed = leadInElapsedRef.current;
    leadInElapsedRef.current = null;
    if (elapsed !== null && elapsed < RHYTHM_LEAD_IN_MS) {
      const remaining = RHYTHM_LEAD_IN_MS - elapsed;
      leadInStartRef.current = performance.now() - elapsed;
      leadInUntilRef.current = leadInStartRef.current + RHYTHM_LEAD_IN_MS;
      const leadInToken = ++leadInTokenRef.current;
      // startGame と同じく、リードイン中から phase="playing" にして
      // rAF ループを回し、仮想クロックでノーツを落とす。
      setPhase("playing");
      await new Promise<void>((r) => window.setTimeout(r, remaining));
      // 待っている間に再ポーズ・終了・アンマウントされたら音を鳴らさない
      // (再ポーズ側が既に leadInUntil を null にしているため、ここで
      // null にするのはトークン等が一致する場合だけ)。
      if (leadInToken !== leadInTokenRef.current || audioRef.current !== audio || phaseRef.current !== "playing") {
        return;
      }
      leadInUntilRef.current = null;
    }
    try {
      await audio.play();
    } catch {
      /* 再生できなくても進む */
    }
    setPhase("playing");
  }, []);

  const quitToSelect = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.onended = null;
    }
    if (bgMvVideoRef.current) bgMvVideoRef.current.pause();
    if (musicSourceRef.current) {
      musicSourceRef.current.disconnect();
      musicSourceRef.current = null;
    }
    musicGainRef.current = null;
    audioRef.current = null;
    const vq = versusRef.current;
    if (vq?.onQuit) {
      vq.onQuit();
      return;
    }
    setPhase("select");
  }, []);

  /** 結果画面・Bluetoothバナーから判定調整へ行く (Team B)。
   * 選曲画面に戻り、判定調整の折りたたみを開いたままにする。 */
  const goToLatencySettings = useCallback(() => {
    setLatencyOpen(true);
    quitToSelect();
  }, [quitToSelect]);

  /** 背景 MV の再生/停止 (phase と bgMvActive の変化に追従)。
   * playing: 楽曲の現在位置に合わせて再生。paused: 映像も止める。
   * それ以外 (select/loading/result): 映像を止める。
   * 映像の音は出さない (muted)。再生が拒否されてもゲームは続く。
   * 映像の時刻は楽曲の時刻 + MV 開始オフセット (mvOffsetSec)。
   * MV はアルバムよりイントロが長いため、オフセットなしでは映像が
   * 曲のイントロ部分を映したままになってしまう。 */
  useEffect(() => {
    const v = bgMvVideoRef.current;
    if (!v) return;
    if (phase === "playing" && bgMvActive) {
      const a = audioRef.current;
      const off = mvOffsetSec(mvSongId);
      if (a && v.readyState >= 1 && Number.isFinite(a.currentTime)) {
        try {
          v.currentTime = a.currentTime + off;
        } catch {
          /* シークできなくても再生は続ける (rAF ループのずれ補正が直す) */
        }
      } else if (a && v.readyState < 1) {
        // メタデータ未読込のときは読み込み後にシークする。
        v.addEventListener(
          "loadedmetadata",
          () => {
            const cur = audioRef.current;
            if (cur && Number.isFinite(cur.currentTime)) {
              try {
                v.currentTime = cur.currentTime + mvOffsetSec(mvSongId);
              } catch {
                /* 無視 */
              }
            }
          },
          { once: true },
        );
      }
      // リードイン中 (音がまだ鳴っていない) は映像を再生しない。音が鳴り
      // 始めたら rAF ループが映像を再開し、ずれ補正で合わせる。先に再生
      // すると映像だけ 1 秒先に進み、開始時にシークで跳んでしまう。
      if (a && !a.paused) void v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, [phase, bgMvActive]);

  /** 背景 MV の再開 (重さで自動停止したあと、ユーザーが手動で戻す)。
   * 重さフラグと監視カウンタをリセットする。bgMvActive が true に
   * 戻るので映像が再マウントされ、再生エフェクトがシークして再生する。 */
  const restartBgMv = useCallback(() => {
    bgMvHeavyRef.current = false;
    bgMvHeavyWindowsRef.current = 0;
    bgMvFrameSumRef.current = 0;
    bgMvFrameCountRef.current = 0;
    bgMvLastFrameRef.current = 0;
    bgMvFrameIndexRef.current = 0;
    setBgMvHeavy(false);
  }, []);

  /** 背景 MV の読み込み失敗 (video.error.code を残して切り分けに使う)。
   * code: 2=ネットワーク (ドライブが開けない・上限ロック)、
   * 3=デコード失敗、4=形式が開けない。
   * 1 回目はすぐ読み込み直す (一時的な失敗の救済。MvPlayer.tsx と同じ
   * 方針。リズム側はプレビュー iframe への切替が背景として使えないため
   * 再読込のみ)。2 回目も失敗したら通常背景に切り替える。 */
  const handleBgMvError = useCallback(() => {
    if (!bgMvRetriedRef.current) {
      bgMvRetriedRef.current = true;
      setBgMvVideoKey((k) => k + 1);
      return;
    }
    const code = bgMvVideoRef.current?.error?.code ?? null;
    setBgMvErrorCode(code);
    setBgMvFailed(true);
  }, []);

  // 音量スライダーを再生中の曲にも即反映する (WebAudio 経由の場合は
  // GainNode、素の <audio> の場合は audio.volume)。
  useEffect(() => {
    if (musicGainRef.current) {
      musicGainRef.current.gain.value = volume;
    } else if (audioRef.current) {
      audioRef.current.volume = volume;
    }
  }, [volume]);

  /** レーンを叩く (キーボード / タップ / クリック共通)。 */
  const pressLane = useCallback(
    (lane: number, eventTimeStamp?: number) => {
      if (phaseRef.current !== "playing") return;
      pressedRef.current[lane] = performance.now();
      // リードイン中 (音が鳴る前) は判定しない。レーンの光だけ出す。
      // 測定上、リードイン終了時点で最も近いノーツでも 1043ms 先にあり
      // 判定窓 (±160ms) には入らないが、将来のオフセット変更に備えて
      // 早押しで最初のノーツを音の前に消費してしまうのを防ぐ。
      if (leadInUntilRef.current !== null && performance.now() < leadInUntilRef.current) return;
      const chart = chartRef.current;
      if (!chart) return;
      // 入力イベントが発生した時刻で判定する (2026-12-15)。ハンドラが走る
      // 時刻は描画やGCで遅れることがあり (最大 1 フレーム以上)、その遅れが
      // そのまま「遅く叩いた」判定になっていた。e.timeStamp は
      // performance.now() と同じ時間基準なので、その差を引いて補正する。
      // 基準が違う環境 (timeStamp が未来・極端に古い) では補正しない。
      let inputLagMs = 0;
      if (eventTimeStamp !== undefined) {
        const lag = performance.now() - eventTimeStamp;
        if (lag > 0 && lag <= 50) inputLagMs = lag;
      }
      const t = nowMs() - inputLagMs;
      let bestIdx = -1;
      let bestAbs = Infinity;
      for (let i = 0; i < chart.notes.length; i++) {
        const n = chart.notes[i];
        if (n.lane !== lane) continue;
        const st = noteStateRef.current[i];
        if (!st || st.head) continue;
        const a = Math.abs(t - n.time);
        if (a <= 160 && a < bestAbs) {
          bestAbs = a;
          bestIdx = i;
        }
      }
      if (bestIdx < 0) return;
      const note = chart.notes[bestIdx];
      const judge = judgeDelta(t - note.time);
      // タップずれを記録する (Team G)。ホールドの頭もタップと同じく記録する。
      // 尾の判定 (releaseHold) は離すタイミングの癖が混ざるため記録しない。
      tapDeltasRef.current.push(t - note.time);
      if (tapDeltasRef.current.length > 300) {
        tapDeltasRef.current.splice(0, tapDeltasRef.current.length - 300);
      }
      noteStateRef.current[bestIdx].head = true;
      if (note.type === "hold") activeHoldRef.current[lane] = bestIdx;
      applyJudge(judge, lane, keyNoteIdxRef.current.has(bestIdx), t - note.time);
      // ヒット音 (タンバリン風シャンシャン音)。ノーツを叩いたときだけ鳴らし、
      // 空振りやミスでは鳴らさない。音量は曲の音量に従い、0 (ミュート) なら
      // playRhythmHitSound 側で何もしない。AudioContext は初回ヒット時に
      // 生成 (ユーザーのキー/タップ操作の中なので再生が許可される)。
      try {
        if (!hitCtxRef.current) {
          const AC =
            window.AudioContext ??
            (window as unknown as { webkitAudioContext: typeof AudioContext })
              .webkitAudioContext;
          hitCtxRef.current = new AC();
        }
        if (hitCtxRef.current.state === "suspended") void hitCtxRef.current.resume().catch(() => {});
        // 黄色ノーツは通常より強く・明るくシャンと鳴らす (キーポイント)。
        if (keyNoteIdxRef.current.has(bestIdx)) {
          playRhythmKeyNoteSound(hitCtxRef.current, volumeRef.current);
        } else {
          playRhythmHitSound(hitCtxRef.current, volumeRef.current, judge === "perfect" ? 1.2 : judge === "great" ? 1 : 0.8);
        }
      } catch {
        // 音声が作れなくてもプレイは続ける。
      }
    },
    [applyJudge, nowMs],
  );

  /** レーンから指/キーを離す (ホールドの尾の判定)。 */
  const releaseLane = useCallback(
    (lane: number) => {
      releaseHold(lane);
    },
    [releaseHold],
  );

  // ---- 描画ループ ----
  useEffect(() => {
    if (phase !== "playing") return;
    let raf = 0;
    const draw = (t: number) => {
      const canvas = canvasRef.current;
      const chart = chartRef.current;
      if (!canvas || !chart) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      // 妨害 (対戦): ノーツ落下が速くなる + 画面がゆれる。判定には影響
      // しない (判定は時刻ベースのため、見た目の速さだけ変わる)。
      const sab = sabotageRef.current;
      const now = performance.now();
      const sabActive = !!sab && now < sab.untilMs;
      const approach = APPROACH_MS[chart.difficulty] / (sabActive ? sab.speedMult : 1);
      const sabShake = !!sab && now < sab.shakeUntilMs;
      const bgMv = bgMvActiveRef.current;
      // 背景 MV が有効なときは毎フレーム消してから描く (映像が透ける)。
      // 消さないと半透明のレーン塗り (rgba 0.5) がフレームごとに積み重なり、
      // 7 フレームほどでほぼ不透明 (1 - 0.5^7 ≒ 0.99) になって映像が
      // 見えなくなる。ノーツの残像 (軌跡) と判定ポップアップの残像も
      // 同じ原因で残り続ける。MV が無い・OFF・失敗・重さ停止のときは
      // 従来通り不透明に塗る (塗ること自体が消去になる)。
      if (bgMv) {
        ctx.clearRect(0, 0, FIELD_W, FIELD_H);
      } else {
        ctx.fillStyle = "#0b0b18";
        ctx.fillRect(0, 0, FIELD_W, FIELD_H);
      }
      // 妨害のゆれはレーン・ノーツ・判定ラインだけに掛ける (背景は動かさない)。
      ctx.save();
      if (sabShake) ctx.translate(Math.sin(now / 45) * 5, 0);
      // レーン
      for (let l = 0; l < 5; l++) {
        ctx.fillStyle = bgMv
          ? l % 2 === 0
            ? "rgba(30,30,64,0.55)"
            : "rgba(22,22,50,0.55)"
          : l % 2 === 0
            ? "#1b1b3d"
            : "#14142e";
        ctx.fillRect(l * LANE_W, 0, LANE_W, FIELD_H);
        // レーン下部に色の光だまり (判定ライン付近が明るく、叩く場所が分かる)。
        const laneGlow = ctx.createLinearGradient(0, FIELD_H - 190, 0, FIELD_H);
        laneGlow.addColorStop(0, hexToRgba(LANE_COLORS[l], 0));
        laneGlow.addColorStop(1, hexToRgba(LANE_COLORS[l], 0.16));
        ctx.fillStyle = laneGlow;
        ctx.fillRect(l * LANE_W, FIELD_H - 190, LANE_W, 190);
        const pressedAt = pressedRef.current[l];
        if (pressedAt > 0 && now - pressedAt < 180) {
          const pa = 1 - (now - pressedAt) / 180;
          const pressGlow = ctx.createLinearGradient(0, 0, 0, FIELD_H);
          pressGlow.addColorStop(0, hexToRgba(LANE_COLORS[l], 0.05 * pa));
          pressGlow.addColorStop(1, hexToRgba(LANE_COLORS[l], 0.45 * pa));
          ctx.fillStyle = pressGlow;
          ctx.fillRect(l * LANE_W, 0, LANE_W, FIELD_H);
        }
        ctx.strokeStyle = "rgba(255,255,255,0.14)";
        ctx.beginPath();
        ctx.moveTo(l * LANE_W, 0);
        ctx.lineTo(l * LANE_W, FIELD_H);
        ctx.stroke();
      }
      // ノーツ
      for (let i = 0; i < chart.notes.length; i++) {
        const n = chart.notes[i];
        const st = noteStateRef.current[i];
        if (!st) continue;
        const x = n.lane * LANE_W;
        // 黄色いキーポイントノーツ (金色で描く)。
        const isKey = keyNoteIdxRef.current.has(i);
        // ミスしたノーツが判定ラインを過ぎて下へ滑り落ちないよう、未判定の
        // ノーツは判定ラインで止める (時刻を過ぎても y は JUDGE_Y で止まり、
        // +160ms で sweepMisses が MISS にして消える)。叩いたノーツは
        // st.head が立って描画されないため、他の判定の見た目は変わらない。
        const y = Math.min(
          JUDGE_Y,
          JUDGE_Y - ((n.time - t) / approach) * (JUDGE_Y - TOP_Y),
        );
        if (n.type === "tap") {
          if (st.head) continue;
          if (y < -40 || y > FIELD_H + 40) continue;
          // 光の輪郭 (shadowBlur は重いので半透明の大きい角丸を下に敷く)。
          roundRectPath(ctx, x + 4, y - 17, LANE_W - 8, 34, 10);
          ctx.fillStyle = hexToRgba(isKey ? "#fbbf24" : LANE_COLORS[n.lane], 0.35);
          ctx.fill();
          roundRectPath(ctx, x + 8, y - 13, LANE_W - 16, 26, 8);
          ctx.fillStyle = isKey ? "#fbbf24" : LANE_COLORS[n.lane];
          ctx.fill();
          // 上半分の白い艶。
          roundRectPath(ctx, x + 12, y - 10, LANE_W - 24, 9, 5);
          ctx.fillStyle = "rgba(255,255,255,0.55)";
          ctx.fill();
          if (isKey) {
            // 金色の太枠 + 中央のダイヤ (キーポイントの目印)。
            ctx.strokeStyle = "#fde68a";
            ctx.lineWidth = 3;
            ctx.stroke();
            const cx = x + LANE_W / 2;
            ctx.beginPath();
            ctx.moveTo(cx, y - 7);
            ctx.lineTo(cx + 7, y);
            ctx.lineTo(cx, y + 7);
            ctx.lineTo(cx - 7, y);
            ctx.closePath();
            ctx.fillStyle = "#fffbeb";
            ctx.fill();
          } else {
            ctx.strokeStyle = "rgba(255,255,255,0.85)";
            ctx.lineWidth = 2;
            ctx.stroke();
          }
        } else {
          if (st.tail) continue;
          const endY =
            JUDGE_Y - (((n.endTime ?? n.time) - t) / approach) * (JUDGE_Y - TOP_Y);
          if (endY < -40 && y < -40) continue;
          if (y > FIELD_H + 40) continue;
          const headY = st.head ? JUDGE_Y : y;
          const barTop = Math.min(headY, endY);
          const barBot = Math.max(headY, endY);
          if (barBot >= TOP_Y && barTop <= FIELD_H) {
            const top = Math.max(TOP_Y, barTop);
            const bot = Math.min(FIELD_H, barBot);
            if (bot > top) {
              roundRectPath(ctx, x + 16, top, LANE_W - 32, bot - top, 8);
              ctx.fillStyle = hexToRgba(LANE_COLORS[n.lane], 0.45);
              ctx.fill();
            }
          }
          // 尾
          if (endY >= TOP_Y - 30 && endY <= FIELD_H + 30) {
            roundRectPath(ctx, x + 8, endY - 8, LANE_W - 16, 16, 6);
            ctx.fillStyle = LANE_COLORS[n.lane];
            ctx.fill();
          }
          // 頭 (まだ叩いていない場合。キーポイントは金色)
          if (!st.head && y >= -40 && y <= FIELD_H + 40) {
            roundRectPath(ctx, x + 4, y - 17, LANE_W - 8, 34, 10);
            ctx.fillStyle = hexToRgba(isKey ? "#fbbf24" : LANE_COLORS[n.lane], 0.35);
            ctx.fill();
            roundRectPath(ctx, x + 8, y - 13, LANE_W - 16, 26, 8);
            ctx.fillStyle = isKey ? "#fbbf24" : LANE_COLORS[n.lane];
            ctx.fill();
            ctx.strokeStyle = isKey ? "#fde68a" : "rgba(255,255,255,0.85)";
            ctx.lineWidth = isKey ? 3 : 2;
            ctx.stroke();
          }
        }
      }
      // 判定ライン + レーンごとの受け皿 (叩く場所)。
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.fillRect(0, JUDGE_Y - 2, FIELD_W, 4);
      for (let l = 0; l < 5; l++) {
        const pressedAt = pressedRef.current[l];
        const pa = pressedAt > 0 ? Math.max(0, 1 - (now - pressedAt) / 180) : 0;
        roundRectPath(ctx, l * LANE_W + 8, JUDGE_Y - 13, LANE_W - 16, 26, 8);
        ctx.fillStyle = hexToRgba(LANE_COLORS[l], 0.18 + 0.55 * pa);
        ctx.fill();
        ctx.strokeStyle = hexToRgba(LANE_COLORS[l], 0.75);
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = LANE_COLORS[l];
        ctx.fillRect(l * LANE_W + 2, JUDGE_Y - 2, LANE_W - 4, 4);
      }
      // ヒット演出: 光の輪 + 粒子 + 光柱。PERFECT が一番大きく、金ノーツは金色。
      {
        const fxList = hitFxRef.current;
        for (let fi = fxList.length - 1; fi >= 0; fi--) {
          const fx = fxList[fi];
          const age = now - fx.at;
          if (age > 420) {
            fxList.splice(fi, 1);
            continue;
          }
          const p = age / 420;
          const cx = fx.lane * LANE_W + LANE_W / 2;
          const power = fx.judge === "perfect" ? 1 : fx.judge === "great" ? 0.75 : fx.judge === "good" ? 0.5 : 0.3;
          const color = fx.isKey ? "#fbbf24" : fx.judge === "bad" ? "#9ca3af" : LANE_COLORS[fx.lane];
          // 光柱
          const beam = ctx.createLinearGradient(0, JUDGE_Y - 170, 0, JUDGE_Y);
          beam.addColorStop(0, hexToRgba(color, 0));
          beam.addColorStop(1, hexToRgba(color, 0.4 * power * (1 - p)));
          ctx.fillStyle = beam;
          ctx.fillRect(fx.lane * LANE_W + 10, JUDGE_Y - 170, LANE_W - 20, 170);
          // 光の輪 (楕円に広がる)
          ctx.beginPath();
          ctx.ellipse(cx, JUDGE_Y, 14 + 52 * p * power + 18 * p, 6 + 20 * p, 0, 0, Math.PI * 2);
          ctx.strokeStyle = hexToRgba(color, 0.9 * (1 - p));
          ctx.lineWidth = 4 * (1 - p) + 1;
          ctx.stroke();
          ctx.beginPath();
          ctx.ellipse(cx, JUDGE_Y, 8 + 30 * p, 4 + 12 * p, 0, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(255,255,255,${0.85 * (1 - p)})`;
          ctx.lineWidth = 2;
          ctx.stroke();
          // 中心の閃光
          if (p < 0.35) {
            ctx.beginPath();
            ctx.arc(cx, JUDGE_Y, 26 * power * (1 - p / 0.35) + 6, 0, Math.PI * 2);
            ctx.fillStyle = `rgba(255,255,255,${0.55 * (1 - p / 0.35)})`;
            ctx.fill();
          }
          // 粒子 (決定的な疑似乱数で毎フレーム同じ軌道)
          const nP = Math.round(6 + 10 * power);
          for (let k = 0; k < nP; k++) {
            const a = fx.seed * 6.28 + (k / nP) * Math.PI * 2;
            const dist = (18 + 58 * power) * p * (0.7 + ((k * 37) % 10) / 16);
            const px = cx + Math.cos(a) * dist;
            const py = JUDGE_Y + Math.sin(a) * dist * 0.55 - 46 * p * power;
            ctx.beginPath();
            ctx.arc(px, py, 3.2 * (1 - p) + 0.8, 0, Math.PI * 2);
            ctx.fillStyle = hexToRgba(k % 3 === 0 ? "#ffffff" : color, 0.95 * (1 - p));
            ctx.fill();
          }
        }
      }
      // 判定ポップアップ
      const lj = lastJudgeRef.current;
      if (lj) {
        const age = now - lj.at;
        if (age < 380) {
          // 判定文字は常に最新の1つだけ (重なって読めなくならない)。
          // 出た瞬間に大きく跳ねて定位置へ収まり、少し浮かんで消える。
          const alpha = age < 240 ? 1 : 1 - (age - 240) / 140;
          const pop = age < 110 ? 1.45 - 0.45 * (age / 110) : 1;
          const rise = age > 240 ? ((age - 240) / 140) * 14 : 0;
          ctx.globalAlpha = alpha;
          ctx.save();
          ctx.translate(FIELD_W / 2, 196 - rise);
          ctx.scale(pop, pop);
          ctx.font = "900 36px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.lineWidth = 7;
          ctx.strokeStyle = "rgba(5,5,20,0.85)";
          ctx.strokeText(JUDGE_LABEL[lj.judge], 0, 0);
          // 裏技 R1：レインボーモード中は判定ポップアップの文字が虹色に光る（見た目だけ）。
          ctx.fillStyle = rainbowRef.current ? rainbowJudgeColor(now) : JUDGE_COLOR[lj.judge];
          ctx.fillText(JUDGE_LABEL[lj.judge], 0, 0);
          ctx.restore();
          // FAST / SLOW (2026-12-15): 判定文字の真下に小さく1つだけ。
          // ずれが分かる場合 (タップ・ホールド尾の離し) のみ、|ずれ|<5ms は
          // 中心として出さない。最新の判定にだけ付くため文字は重ならない。
          const side = lj.deltaMs !== null ? timingSide(lj.deltaMs) : null;
          if (side !== null && lj.deltaMs !== null) {
            ctx.font = "900 15px sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.lineWidth = 4;
            ctx.strokeStyle = "rgba(5,5,20,0.85)";
            const sideText = side === "fast" ? `FAST ${Math.round(lj.deltaMs)}ms` : `SLOW +${Math.round(lj.deltaMs)}ms`;
            ctx.strokeText(sideText, FIELD_W / 2, 196 - rise + 34);
            ctx.fillStyle = side === "fast" ? "#38bdf8" : "#fb923c";
            ctx.fillText(sideText, FIELD_W / 2, 196 - rise + 34);
          }
          ctx.globalAlpha = 1;
        }
      }
      ctx.restore();
    };
    const loop = () => {
      const audio = audioRef.current;
      const chart = chartRef.current;
      if (!audio || !chart) return;
      const t = nowMs();
      // 対戦: 自分の進行を親へ送る (約200ms間隔)。送信は fire-and-forget
      // で、判定・描画はネットワークを一切待たない (自側の遅延0が最優先)。
      const vp = versusRef.current;
      if (vp?.onProgress) {
        const pnow = performance.now();
        if (pnow - lastProgressSentRef.current >= 200) {
          lastProgressSentRef.current = pnow;
          const total = chart.totalJudgments;
          vp.onProgress({
            timeMs: t,
            score: scoreRef.current,
            combo: comboRef.current,
            maxCombo: maxComboRef.current,
            misses: countsRef.current.miss,
            bads: countsRef.current.bad,
            accuracy: total > 0 ? scoreRef.current / (total * 1000) : 0,
            counts: { ...countsRef.current },
          });
        }
      }
      // 背景 MV: 楽曲とのずれ補正 + 重さ監視 (playing 中だけ)。
      // 判定は audio.currentTime から取るため、描画が重くても判定自体は
      // 正確だが、ノーツの動きがカクつくと叩きにくいので映像を止める。
      // 映像の目標時刻は楽曲の時刻 + 開始オフセット (MV はアルバムより
      // イントロが長いため。bgMvOffsetRef は曲ごとの実測値)。
      if (bgMvActiveRef.current) {
        bgMvFrameIndexRef.current++;
        const frameNow = performance.now();
        const lastFrame = bgMvLastFrameRef.current;
        bgMvLastFrameRef.current = frameNow;
        if (!bgMvHeavyRef.current && lastFrame > 0) {
          const dt = frameNow - lastFrame;
          // 250ms 以上の隙間はタブ復帰・GC などの休止で、描画の重さではない
          // ので数えない (隠したタブに戻った直後に誤って止まるのを防ぐ)。
          if (dt <= 250) {
            bgMvFrameSumRef.current += dt;
            bgMvFrameCountRef.current++;
          }
          if (bgMvFrameCountRef.current >= BG_MV_HEAVY_FRAMES) {
            const avg = bgMvFrameSumRef.current / bgMvFrameCountRef.current;
            bgMvFrameSumRef.current = 0;
            bgMvFrameCountRef.current = 0;
            if (avg > BG_MV_HEAVY_FRAME_MS) {
              // 2026-11-20: 1 回の窓だけでは止めない。低スペック PC では
              // ゲーム自体が 25fps 前後で動き、開始数秒で止まってしまう
              // (「背景が出ない」の原因)。BG_MV_HEAVY_WINDOWS 回連続で
              // 閾値を超えたときだけ止める。軽い窓が 1 回でもあれば
              // カウントをリセットする。
              bgMvHeavyWindowsRef.current++;
              if (bgMvHeavyWindowsRef.current >= BG_MV_HEAVY_WINDOWS) {
                bgMvHeavyRef.current = true;
                bgMvVideoRef.current?.pause();
                setBgMvHeavy(true);
              }
            } else {
              bgMvHeavyWindowsRef.current = 0;
            }
          }
        }
        // ずれは 30 フレーム (~0.5 秒) ごとに見る。毎フレーム currentTime を
        // 代入するとシークが頻発してカクつくため。
        if (bgMvFrameIndexRef.current % 30 === 0) {
          const v = bgMvVideoRef.current;
          if (v && Number.isFinite(audio.currentTime)) {
            const targetTime = audio.currentTime + bgMvOffsetRef.current;
            if (!v.paused && !v.ended) {
              if (shouldSeekVideo(v.currentTime, targetTime, v.paused, v.ended, BG_MV_DRIFT_MAX_SEC)) {
                try {
                  v.currentTime = targetTime;
                } catch {
                  /* シークできなくても続ける */
                }
              }
            } else if (v.paused && !v.ended && !audio.paused) {
              // 映像だけ止まっている (バッファ待ち明け等) なら再開を試みる。
              void v.play().catch(() => {});
            }
          }
        }
      }
      sweepMisses(t);
      draw(t);
      const lastEnd = chart.notes.reduce((m, n) => Math.max(m, n.endTime ?? n.time), 0);
      const bar = progressRef.current;
      if (bar) {
        // audio.duration が Infinity/NaN になる環境 (Opus Blob 等) では
        // 進捗バーが 0% のままになるため、譜面時刻で代替する。
        // duration が正常な場合は従来通り音源の進捗を使う。
        const pct =
          Number.isFinite(audio.duration) && audio.duration > 0
            ? (audio.currentTime / audio.duration) * 100
            : lastEnd > 0
              ? (t / lastEnd) * 100
              : 0;
        bar.style.width = `${Math.min(100, Math.max(0, pct))}%`;
      }
      // 歌詞: 行が変わるときだけ再生位置を state に入れる
      // (LyricsView の現在行を進めるため。毎フレーム setState しない)。
      // LRC のタイムスタンプは音源ファイルの時刻なので、判定用の nowMs()
      // (offset・遅延補正済み) ではなく素の audio.currentTime を使う。
      const llines = lyricsLinesRef.current;
      if (llines) {
        const lidx = findCurrentLine(llines, audio.currentTime * 1000);
        if (lidx !== lyricsIdxRef.current) {
          lyricsIdxRef.current = lidx;
          setLyricsTimeSec(audio.currentTime);
        }
      }
      // 全ノーツ判定済み → 音源の実際の終了まで待ってからリザルトへ。
      // 旧: 最後のノーツ + 0.8 秒で finish() していたが、durationSec は
      // 「最後の強いビート」で実ファイルより短いため、曲のテール (中央値
      // 3.5 秒、最大 23.7 秒の聞こえる音楽) が切れていた。audio.onended
      // でも finish() するが、ここでも音源の終了を直接見る。
      // duration が Infinity/NaN の環境では旧ルールにフォールバックする。
      const allJudged = noteStateRef.current.every((st, i) => {
        const n = chart.notes[i];
        return st.head && (n.type === "tap" || st.tail);
      });
      if (allJudged) {
        const audioEnded =
          audio.ended ||
          (Number.isFinite(audio.duration) && audio.duration > 0 && audio.currentTime >= audio.duration - 0.2);
        const fallbackDone = !Number.isFinite(audio.duration) && t > lastEnd + 800;
        if (audioEnded || fallbackDone) {
          finish();
          return;
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [phase, finish, nowMs, sweepMisses]);

  // ---- キーボード ----
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // キー割り当て変更中はゲーム側では何もしない (取り込み側が処理する)。
      if (capturingLaneRef.current !== null) return;
      // 較正中はレーンキーのタップを較正に回す。
      if (calibrating) {
        const idx = laneKeys.indexOf(e.key.toLowerCase());
        if (idx >= 0 && !e.repeat) {
          e.preventDefault();
          tapCalibration();
        }
        return;
      }
      // 裏技 R1 (Team C)：選曲画面での隠しコマンドでレインボーモードを解禁する。
      // 判定・同期には触らない（見た目だけ）。e.repeat は無視し、入力欄の操作は妨げない。
      if (phase === "select" && !e.repeat) {
        const next = [...secretKeysRef.current.slice(-(RHYTHM_SECRET_SEQUENCE.length - 1)), e.key];
        secretKeysRef.current = next;
        if (!rainbowRef.current && matchSecretSequence(next)) {
          unlockRainbow();
          rainbowRef.current = true;
          setRainbowMode(true);
        }
        return;
      }
      if (phase === "playing") {
        if (e.key === "Escape") {
          pauseGame();
          return;
        }
        const idx = laneKeys.indexOf(e.key.toLowerCase());
        if (idx >= 0 && !e.repeat) {
          e.preventDefault();
          pressLane(idx, e.timeStamp);
        }
      } else if (phase === "paused" && e.key === "Escape") {
        void resumeGame();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      // キー割り当て変更中はゲーム側では何もしない。
      if (capturingLaneRef.current !== null) return;
      // paused でも尾の判定をする。ポーズ中に離したキーはポーズ時点の時刻
      // (音は止まっている) で尾を判定するため、早く離せば MISS・尾の近くで
      // 離せばそのずれの判定になり、再開後「押し続けている」と誤認しない。
      if (phase !== "playing" && phase !== "paused") return;
      const idx = laneKeys.indexOf(e.key.toLowerCase());
      if (idx >= 0) releaseLane(idx);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [phase, pressLane, releaseLane, pauseGame, resumeGame, calibrating, tapCalibration, laneKeys]);

  // ---- キー割り当て変更中のキー取り込み ----
  // 選択画面でレーンのキーをタップするとこの状態になり、次に押したキーを
  // そのレーンに割り当てる。Esc でキャンセル。重複・予約キーは警告だけ
  // 出して割り当てない (変更中のまま)。修飾キーとの組み合わせも不可。
  useEffect(() => {
    if (capturingLane === null) return;
    const onCaptureKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.key === "Escape") {
        setCapturing(null);
        setKeybindMsg("キー変更をキャンセルしました。");
        return;
      }
      if (e.ctrlKey || e.altKey || e.metaKey) {
        setKeybindMsg("Ctrl/Altとの組み合わせは使えません。");
        return;
      }
      const r = tryAssignLaneKey(laneKeys, capturingLane, e.key);
      if (r.error === "duplicate") {
        setKeybindMsg(`「${formatLaneKey(e.key.toLowerCase())}」は他のレーンで使われています。`);
        return;
      }
      if (r.error === "reserved") {
        const label = e.key === " " ? "Space" : e.key;
        setKeybindMsg(`「${label}」はゲームの操作で使うため割り当てできません。`);
        return;
      }
      if (r.error === "invalid") {
        setKeybindMsg("そのキーは割り当てできません。");
        return;
      }
      saveRhythmLaneKeys(r.keys);
      setLaneKeys(r.keys);
      setKeybindMsg(null);
      setCapturing(null);
    };
    window.addEventListener("keydown", onCaptureKeyDown);
    return () => window.removeEventListener("keydown", onCaptureKeyDown);
  }, [capturingLane, laneKeys]);

  // タブを隠したら自動ポーズ。
  useEffect(() => {
    const onVis = () => {
      if (document.hidden && phaseRef.current === "playing") pauseGame();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [pauseGame]);

  // 曲を選んだら音源を先読みしておく (スタート時の待ち時間をなくす)。
  // loadRhythmAudio はキャッシュするため、スタート時は即再生できる。
  // 先読みに失敗してもスタート時に再試行してエラーを出す。
  useEffect(() => {
    const s = rhythmSongById(songId);
    if (s) void loadRhythmAudio(s);
  }, [songId]);

  // 曲を変えたら背景 MV の失敗・重さフラグをリセットする
  // (別曲では読み込み直す・重さも測り直す)。
  useEffect(() => {
    setBgMvFailed(false);
    setBgMvErrorCode(null);
    setBgMvHeavy(false);
    bgMvHeavyRef.current = false;
    bgMvHeavyWindowsRef.current = 0;
    bgMvRetriedRef.current = false;
    setBgMvVideoKey(0);
  }, [songId]);

  // 歌詞の先読み (同期歌詞がある曲だけ。rAF ループから行番号を読む)。
  useEffect(() => {
    lyricsLinesRef.current = null;
    lyricsIdxRef.current = -1;
    setLyricsTimeSec(0);
    if (!lyricsEnabled) return;
    let alive = true;
    loadLyrics(songId).then((d) => {
      if (!alive) return;
      if (d && d.kind === "synced") lyricsLinesRef.current = d.lines;
    });
    return () => {
      alive = false;
    };
  }, [songId, lyricsEnabled]);

  // アンマウント時に音声を止める (試聴も)。
  useEffect(() => {
    return () => {
      stopPreview();
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        audio.onended = null;
      }
      if (bgMvVideoRef.current) bgMvVideoRef.current.pause();
      if (musicSourceRef.current) {
        musicSourceRef.current.disconnect();
        musicSourceRef.current = null;
      }
      musicGainRef.current = null;
      const { ctx, timer } = calRef.current;
      if (timer !== null) window.clearTimeout(timer);
      if (ctx) void ctx.close().catch(() => {});
      if (showStartTimerRef.current !== null) window.clearTimeout(showStartTimerRef.current);
      leadInTokenRef.current++;
    };
  }, [stopPreview]);

  const laneFromPointer = (e: React.PointerEvent<HTMLCanvasElement>): number => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    return Math.max(0, Math.min(4, Math.floor(x * 5)));
  };

  // ---- 曲選択 ----
  if (phase === "select" || phase === "loading") {
    // 対戦モード: 選択画面は出さず、同時スタートまでのカウントダウンを出す。
    if (versus) {
      return (
        <div className="mx-auto max-w-[520px] text-center">
          <div className="mb-2 text-sm font-bold tracking-widest text-muted">リズム対戦</div>
          <div className="mb-1 truncate text-lg font-black">{song?.title ?? ""}</div>
          <div className="mb-6 text-sm text-muted">
            {RHYTHM_DIFFICULTIES.find((d) => d.id === difficulty)?.label} Lv.
            {charts?.[difficulty]?.level}
          </div>
          <div className="mx-auto grid h-28 w-28 place-items-center rounded-full bg-fuchsia-500/20 text-6xl font-black text-fuchsia-300">
            {versusCountdown ?? 3}
          </div>
          {chartDataError ? (
            <>
              <p className="mt-4 text-sm font-bold text-red-300">{chartDataError}</p>
              <button
                type="button"
                onClick={() => { versusStartedRef.current = false; setChartDataRetry((n) => n + 1); }}
                className="mt-3 rounded-full bg-fuchsia-500 px-5 py-2 text-sm font-black text-white hover:bg-fuchsia-400"
              >
                再試行
              </button>
            </>
          ) : (
            <p className="mt-4 text-sm text-muted">
              {chartDataReady ? "まもなくスタート！" : "譜面データを読み込み中…"}
            </p>
          )}
        </div>
      );
    }
    return (
      <div className="mx-auto max-w-2xl">
        {/* 入口の見出しだけ: 大きなタイトル + 5レーンの帯 + 曲数チップ
            (他ゲームの入口と共通の言語。同期・判定・譜面には触らない)。 */}
        <div className="relative mb-5 overflow-hidden rounded-3xl border border-fuchsia-400/25 bg-gradient-to-br from-fuchsia-500/20 via-violet-500/10 to-cyan-500/10 px-5 py-6 sm:px-7">
          <div aria-hidden className="pointer-events-none absolute inset-y-0 right-5 hidden items-stretch gap-1.5 opacity-35 sm:flex">
            {["bg-fuchsia-400", "bg-violet-400", "bg-cyan-400", "bg-violet-400", "bg-fuchsia-400"].map((c, i) => (
              <span key={i} className={`w-2 rounded-full ${c}`} />
            ))}
          </div>
          <div className="relative flex flex-wrap items-end gap-x-4 gap-y-3">
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-gradient-to-b from-fuchsia-400 to-violet-600 text-white shadow-lg shadow-fuchsia-500/30">
              <Music size={26} />
            </span>
            <div className="min-w-0">
              <h2 className="bg-gradient-to-r from-fuchsia-500 via-violet-500 to-cyan-500 bg-clip-text text-4xl font-black italic leading-none tracking-tight text-transparent drop-shadow-sm sm:text-5xl">
                リズムゲーム
              </h2>
              <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs font-bold">
                <span className="rounded-full bg-fuchsia-500/20 px-2.5 py-1 text-fuchsia-600 dark:text-fuchsia-300">
                  全{RHYTHM_SONGS.length}曲
                </span>
                <span className="rounded-full bg-white/10 px-2.5 py-1 text-muted">5レーン</span>
              </p>
            </div>
            <a
              href={`/music/artist/${group}`}
              className="ml-auto shrink-0 rounded-full border border-app bg-white/10 px-4 py-2 text-sm font-black transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-fuchsia-400/50 active:scale-[0.98] motion-safe:hover:-translate-y-0.5"
            >
              アーティストページ →
            </a>
          </div>
        </div>

        {/* Bluetooth 自動検出のバナー (Team B)。Bluetooth らしい出力が
            検出されたときだけ出す。閉じればこのセッションでは再表示しない。
            「遅延を調整する」で判定調整の折りたたみを開いたまま移動する。 */}
        {!btBannerDismissed &&
          btResult &&
          (btResult.status === "bluetooth" || btResult.status === "likely-bluetooth") && (
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-2xl border border-sky-400/40 bg-sky-500/10 px-4 py-3">
              <Bluetooth className="h-5 w-5 shrink-0 text-sky-300" />
              <p className="min-w-0 flex-1 text-sm font-bold leading-relaxed">
                Bluetoothイヤホンで聴いていませんか？ 音が 100〜300ms
                遅れて届くため、判定が遅れがちになります。
                {btResult.deviceLabel ? `（検出：${btResult.deviceLabel}）` : ""}
              </p>
              <button
                type="button"
                onClick={goToLatencySettings}
                className="rounded-full bg-sky-500 px-3 py-1.5 text-sm font-black text-white hover:bg-sky-400"
              >
                遅延を調整する
              </button>
              <button
                type="button"
                onClick={() => setBtBannerDismissed(true)}
                aria-label="Bluetoothの案内を閉じる"
                className="rounded-full border border-app px-3 py-1.5 text-sm font-bold hover:bg-white/10"
              >
                閉じる
              </button>
            </div>
          )}

        {/* 裏技 R1/R2 のヒント（答えは書かない）。レインボーモード解禁中はバッジを出す。 */}
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">{RHYTHM_SECRET_HINT}</span>
          {rainbowMode && (
            <span className="rounded-full bg-gradient-to-r from-red-400 via-amber-400 to-emerald-400 px-3 py-1 font-black text-white">
              🌈 レインボーモード解禁中
            </span>
          )}
        </div>

        {/* アーティスト選択 (28組をグリッド表示。横1列のタブでは
            折り返さず画面外にはみ出し、未選択がグレーに見えたため作り直し。
            0曲のアーティストだけ「近日追加」で選べない表示にする) */}
        <div className="mb-2 flex items-center gap-2">
          <label htmlFor="rhythm-artist-search" className="shrink-0 text-sm font-bold text-muted">
            アーティスト
          </label>
          <div className="relative min-w-0 flex-1">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              id="rhythm-artist-search"
              type="search"
              value={artistQuery}
              onChange={(e) => setArtistQuery(e.target.value)}
              placeholder="アーティスト名で検索…"
              aria-label="アーティスト名で検索"
              className="w-full rounded-xl border border-app bg-white/5 py-2 pl-8 pr-3 text-sm font-bold outline-none placeholder:text-muted focus:border-fuchsia-400/60"
            />
          </div>
          <span className="shrink-0 text-sm text-muted">{visibleGroups.length}組</span>
        </div>
        <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" role="group" aria-label="アーティスト選択">
          {visibleGroups.map(({ g, meta, count }) => {
            const active = group === g;
            const empty = count === 0;
            return (
              <button
                key={g}
                type="button"
                disabled={empty}
                aria-pressed={active}
                title={empty ? "まだ曲がありません" : `${meta.label}（${count}曲）`}
                onClick={() => {
                  stopPreview();
                  setGroup(g);
                  // 検索クエリが残っていると切替先で 0 件表示になるためクリアする。
                  setQuery("");
                  const first = rhythmSongsByGroup(g)[0];
                  if (first) setSongId(first.id);
                  songListRef.current?.scrollTo({ top: 0 });
                }}
                className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 text-left transition-all ${
                  active
                    ? "border-fuchsia-400/70 bg-fuchsia-500/15 ring-2 ring-fuchsia-400/70"
                    : empty
                      ? "cursor-not-allowed border-app bg-white/5 opacity-50"
                      : "border-app bg-white/10 hover:bg-white/15"
                }`}
              >
                <span className="h-8 w-1.5 shrink-0 rounded-full" style={{ background: meta.gradient }} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-black">{meta.label}</span>
                  <span className="block text-sm text-muted">
                    {empty ? "近日追加" : `${count}曲`}
                  </span>
                </span>
                {active && (
                  <span className="flex shrink-0 items-center gap-0.5 text-sm font-black text-fuchsia-300">
                    <Check size={14} /> 選択中
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {visibleGroups.length === 0 && (
          <div className="mb-3 rounded-2xl border border-app bg-white/5 p-4 text-center text-sm text-muted">
            「{artistQuery}」に合うアーティストがありません。
          </div>
        )}

        {loadError && (
          <div className="mb-3 rounded-xl border border-red-400/40 bg-red-500/10 px-4 py-2 text-sm font-bold text-red-300">
            {loadError}
          </div>
        )}
        {chartDataError ? (
          <div className="mb-3 flex items-center gap-3 rounded-xl border border-red-400/40 bg-red-500/10 px-4 py-2 text-sm font-bold text-red-300">
            <span className="min-w-0 flex-1">{chartDataError}</span>
            <button
              type="button"
              onClick={() => setChartDataRetry((n) => n + 1)}
              className="shrink-0 rounded-full bg-fuchsia-500 px-4 py-1.5 text-sm font-black text-white hover:bg-fuchsia-400"
            >
              再試行
            </button>
          </div>
        ) : !chartDataReady ? (
          <div className="mb-3 rounded-xl border border-app bg-white/5 px-4 py-2 text-sm font-bold text-muted">
            譜面データを読み込み中…
          </div>
        ) : null}

        {songs.length === 0 ? (
          <div className="rounded-2xl border border-app bg-white/5 p-8 text-center text-sm text-muted">
            このグループの曲はまだありません。原曲音源が追加されるとここに並びます。
          </div>
        ) : (
          <>
            {/* 曲検索 + 並べ替え (アーティスト内検索・五十音順など。曲が多い
                アーティストでも目的の曲へすぐたどり着けるようにする) */}
            <div className="mb-2 flex gap-2">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="曲名で検索…"
                aria-label="曲名で検索"
                className="min-w-0 flex-1 rounded-xl border border-app bg-white/5 px-4 py-2.5 text-sm font-bold outline-none placeholder:text-muted focus:border-fuchsia-400/60"
              />
              <select
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as typeof sortMode)}
                aria-label="曲の並べ替え"
                className="shrink-0 rounded-xl border border-app bg-white/5 px-3 py-2.5 text-sm font-bold outline-none focus:border-fuchsia-400/60"
              >
                <option value="standard">登録順</option>
                <option value="title">五十音順</option>
                <option value="bpm">BPM順</option>
                <option value="duration">短い順</option>
              </select>
            </div>
            <p className="mb-2 text-sm text-muted">
              {songs.length}曲中 {visibleSongs.length}曲を表示
              {query ? `（「{query}」で検索中）` : ""}
              {sortMode !== "standard" ? "・並べ替え中" : ""}
            </p>

            {/* 曲リスト */}
            {visibleSongs.length === 0 ? (
              <div className="mb-4 rounded-2xl border border-app bg-white/5 p-8 text-center text-sm text-muted">
                「{query}」に合う曲がありません。
              </div>
            ) : (
            <>
            {/* サビ試聴の説明 */}
            <p className="mb-2 text-sm text-muted">
              各曲の ▶ ボタンでサビを15秒試聴できます（試聴中は ■ で停止）。
            </p>
            <div ref={songListRef} className="mb-4 max-h-[min(480px,60dvh)] space-y-2 overflow-y-auto overscroll-contain rounded-2xl pr-1">
              {visibleSongs.map((s) => {
                const meta = RHYTHM_GROUPS[s.group];
                const active = s.id === songId;
                const best = loadRhythmBest(s.id, difficulty);
                const chorusSec = findChorusStartSec(s);
                const previewing = previewId === s.id;
                return (
                  <div key={s.id} className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      stopPreview();
                      setSongId(s.id);
                    }}
                    onDoubleClick={() => void startGame()}
                    title="ダブルクリックでスタート"
                    className={`flex min-w-0 flex-1 items-center gap-3 rounded-2xl border p-3 text-left transition-all ${
                      active
                        ? "border-fuchsia-400/60 bg-fuchsia-500/10"
                        : "border-app bg-white/5 hover:bg-white/10"
                    }`}
                  >
                    <SongThumb song={s} gradient={meta.gradient} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-black">{s.title}</span>
                      <span className="mt-0.5 flex items-center gap-2 text-sm text-muted">
                        <span>{meta.artist}</span>
                        <span className="inline-flex items-center gap-0.5">
                          <Clock size={11} /> {formatRhythmTime(s.durationSec)}
                        </span>
                        <span>{s.bpm} BPM</span>
                        {hasMv(rhythmMvSongId(s.id, s.group)) && (
                          <span className="rounded bg-fuchsia-500/25 px-1.5 py-0.5 text-sm font-black text-fuchsia-300">
                            MV
                          </span>
                        )}
                      </span>
                    </span>
                    {best > 0 && (
                      <span className="shrink-0 text-right text-sm">
                        <span className="block text-sm text-muted">ベスト</span>
                        <span className="font-black text-amber-300">{best.toLocaleString()}</span>
                      </span>
                    )}
                    <ChevronRight size={18} className="shrink-0 text-muted" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void togglePreview(s)}
                    aria-label={previewing ? "試聴を停止" : `サビを試聴（${formatRhythmTime(chorusSec)}〜・15秒）`}
                    title={previewing ? "試聴を停止" : `サビを試聴（${formatRhythmTime(chorusSec)}〜・15秒）`}
                    className={`grid h-11 w-11 shrink-0 place-items-center rounded-full border transition-all ${
                      previewing
                        ? "animate-pulse border-fuchsia-400/60 bg-fuchsia-500/30 text-fuchsia-200"
                        : "border-app bg-white/5 text-muted hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    {previewing ? <Square size={16} /> : <Play size={16} />}
                  </button>
                  {active && (
                    <button
                      type="button"
                      onClick={() => void startGame()}
                      disabled={phase === "loading"}
                      aria-label={`${s.title}でスタート`}
                      className="flex h-11 shrink-0 items-center gap-1 rounded-full bg-fuchsia-500 px-3 text-sm font-black text-white shadow hover:bg-fuchsia-400 active:scale-[0.98] disabled:opacity-60"
                    >
                      <Play size={14} /> スタート
                    </button>
                  )}
                  </div>
                );
              })}
            </div>
            </>
            )}

            {/* 難易度 */}
            {song && charts && (
              <div className="mb-4">
                <div className="mb-2 text-sm font-bold text-muted">難易度</div>
                <div className="grid grid-cols-4 gap-2">
                  {RHYTHM_DIFFICULTIES.map((d) => {
                    const c = charts[d.id];
                    const active = difficulty === d.id;
                    return (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => setDifficulty(d.id)}
                        aria-pressed={active}
                        className={`rounded-xl border px-2 py-3 text-center transition-all ${
                          active ? "border-transparent text-white shadow ring-2 ring-white/70" : "border-app bg-white/5 text-white/90"
                        }`}
                        style={active ? { background: d.color } : undefined}
                      >
                        <span className="block text-sm font-black">{active ? "✓ " : ""}{d.label}</span>
                        <span className="mt-0.5 block text-sm font-black">Lv.{c.level}</span>
                        <span className="block text-xs opacity-90">{c.notes.length}ノーツ</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 音量・スタート */}
            <div className="mb-4 flex items-center gap-3 rounded-2xl border border-app bg-white/5 px-4 py-3">
              <span className="text-sm font-bold text-muted">音量</span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(volume * 100)}
                onChange={(e) => setVolume(Number(e.target.value) / 100)}
                className="h-6 flex-1 accent-fuchsia-400"
                aria-label="音量"
              />
              <span className="w-10 text-right text-sm font-bold">{Math.round(volume * 100)}%</span>
            </div>

            {/* 歌詞表示 (歌詞がある曲だけ。OFF にすれば歌詞は一切出ない) */}
            {hasLyrics(songId) && (
              <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl border border-app bg-white/5 px-4 py-3">
                <label className="flex cursor-pointer items-center gap-2 text-sm font-bold">
                  <input
                    type="checkbox"
                    checked={lyricsEnabled}
                    onChange={(e) => {
                      setLyricsEnabled(e.target.checked);
                      saveRhythmLyricsEnabled(e.target.checked);
                    }}
                    className="accent-fuchsia-400"
                  />
                  プレイ中に歌詞を表示
                </label>
                {lyricsEnabled && (
                  <label className="flex cursor-pointer items-center gap-2 text-sm font-bold">
                    <input
                      type="checkbox"
                      checked={kanaEnabled}
                      onChange={(e) => {
                        setKanaEnabled(e.target.checked);
                        saveLyricsKanaEnabled(e.target.checked);
                      }}
                      className="accent-fuchsia-400"
                    />
                    カタカナの読みも表示
                  </label>
                )}
              </div>
            )}

            {/* 背景MV (MV がある曲だけ。映像のみで音声は出ない) */}
            {hasMv(mvSongId) && (
              <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl border border-app bg-white/5 px-4 py-3">
                <label className="flex cursor-pointer items-center gap-2 text-sm font-bold">
                  <input
                    type="checkbox"
                    checked={bgMvEnabled}
                    onChange={(e) => {
                      setBgMvEnabled(e.target.checked);
                      saveRhythmBgMvEnabled(e.target.checked);
                    }}
                    className="accent-fuchsia-400"
                  />
                  プレイ中に背景でMVを流す
                </label>
                <span className="text-sm text-muted">
                  MVの音は出ません（曲の音だけ流れます）。重い場合はオフにしてください。
                </span>
              </div>
            )}

            {/* 判定調整・Bluetooth・キー設定 (ふだん使わない設定は折りたたみ、
                スタートボタンまでのスクロールを短くする。音量・歌詞・MVは外に残す。
                Team B: 結果画面・Bluetoothバナーからの導線で開いたまま
                戻ってこられるよう、開閉を latencyOpen で制御する) */}
            <details
              ref={latencyDetailsRef}
              open={latencyOpen}
              onToggle={(e) => setLatencyOpen(e.currentTarget.open)}
              className="mb-4 rounded-2xl border border-app bg-white/5 px-4 py-3"
            >
              <summary className="cursor-pointer text-sm font-bold">
                判定調整・Bluetooth・キー設定
              </summary>
              <div className="pt-3">
            {/* 判定タイミング調整 */}
            <div
              className="mb-4 rounded-2xl border border-app bg-white/5 px-4 py-3"
              onPointerDown={() => {
                if (calibrating) tapCalibration();
              }}
            >
              <div className="flex items-center gap-3">
                <span className="text-sm font-bold text-muted">判定調整</span>
                <input
                  type="range"
                  min={RHYTHM_LATENCY_MIN}
                  max={RHYTHM_LATENCY_MAX}
                  step={1}
                  value={judgeOffset}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setJudgeOffset(v);
                    saveLatencyOffset(v);
                  }}
                  className="h-6 flex-1 accent-fuchsia-400"
                  aria-label="判定タイミング調整"
                />
                <span className="w-14 text-right text-sm font-bold tabular-nums">
                  {judgeOffset > 0 ? `+${judgeOffset}` : judgeOffset}ms
                </span>
              </div>
              <p className="mt-1 text-sm text-muted">
                音とタップがずれる時に調整。＋は音より早く叩いてしまう人向け、－は遅く叩いてしまう人向け。Bluetoothイヤホンでは－100〜－300ms くらい必要なことがあります。
              </p>
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void startCalibration()}
                  disabled={calibrating}
                  className="rounded-full bg-fuchsia-500/20 px-3 py-1.5 text-sm font-black text-fuchsia-300 hover:bg-fuchsia-500/30 disabled:opacity-50"
                >
                  {calibrating ? `タップで調整中… ${calTaps}/8` : "タップで調整する"}
                </button>
                {calibrating && (
                  <button
                    type="button"
                    onClick={cancelCalibration}
                    className="rounded-full border border-app px-3 py-1.5 text-sm font-bold hover:bg-white/10"
                  >
                    やめる
                  </button>
                )}
                {calMsg && <span className="text-sm font-bold text-amber-300">{calMsg}</span>}
              </div>
              {calibrating && (
                <p className="mt-1 text-sm text-muted">
                  メトロノームの音に合わせて8回タップしてください（{laneKeys.map(formatLaneKey).join("/")}キーか、この画面のタップ）。
                </p>
              )}
            </div>

            {/* Bluetooth の音ズレ (検出 + タップ較正で合わせる) */}
            <div
              className="mb-4 rounded-2xl border border-app bg-white/5 px-4 py-3"
              onPointerDown={() => {
                if (calibrating) tapCalibration();
              }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <Bluetooth className="h-4 w-4 shrink-0 text-sky-300" />
                <span className="text-sm font-bold text-muted">Bluetoothの音ズレ</span>
                <button
                  type="button"
                  onClick={() => void checkBluetooth()}
                  disabled={btState === "checking" || calibrating}
                  className="rounded-full bg-sky-500/20 px-3 py-1.5 text-sm font-black text-sky-300 hover:bg-sky-500/30 disabled:opacity-50"
                >
                  {btState === "checking" ? "確認中…" : "Bluetoothを確認する"}
                </button>
              </div>
              <p className="mt-1 text-sm text-muted">
                Bluetoothイヤホン／スピーカーは音が 100〜300ms 遅れて届くため、判定が遅れがちになります。接続を確認して、タップ較正で合わせてください。
              </p>
              {btState === "error" && (
                <p className="mt-1 text-sm font-bold text-amber-300">
                  確認できませんでした。タップ較正で合わせてください。
                </p>
              )}
              {btResult && btResult.status === "unsupported" && (
                <p className="mt-1 text-sm font-bold text-amber-300">
                  このブラウザでは出力デバイスの確認ができません（{btResult.reason ?? ""}）。タップ較正で合わせてください。
                </p>
              )}
              {btResult && btResult.status !== "unsupported" && (
                <div className="mt-2 text-sm font-bold">
                  {btResult.status === "bluetooth" && (
                    <p className="text-sky-300">
                      Bluetooth出力の可能性があります：{btResult.deviceLabel}
                    </p>
                  )}
                  {btResult.status === "likely-bluetooth" && (
                    <p className="text-sky-300">
                      出力遅延が大きいです（約{btResult.outputLatencyMs}ms）。Bluetooth出力の可能性があります。
                    </p>
                  )}
                  {btResult.status === "unknown" && (
                    <p className="text-muted">
                      Bluetooth出力は検出できませんでした。
                      {!btResult.labelsAvailable &&
                        "（端末名はブラウザの権限の都合で表示できませんでした。）"}
                      タップ較正と上のスライダーで調整できます。
                    </p>
                  )}
                  {btResult.outputLatencyMs !== null && (
                    <p className="mt-1 text-muted">
                      出力遅延の報告値：約{btResult.outputLatencyMs}ms
                      （Bluetooth のコーデック遅延は含まれていない場合があります）
                    </p>
                  )}
                  {(btResult.status === "bluetooth" || btResult.status === "likely-bluetooth") && (
                    <button
                      type="button"
                      onClick={() => void startCalibration("recommend")}
                      disabled={calibrating}
                      className="mt-2 rounded-full bg-fuchsia-500/20 px-3 py-1.5 text-sm font-black text-fuchsia-300 hover:bg-fuchsia-500/30 disabled:opacity-50"
                    >
                      {calibrating ? `タップで調整中… ${calTaps}/8` : "Bluetooth用にタップ較正する"}
                    </button>
                  )}
                </div>
              )}
              {calPending !== null && (
                <div className="mt-2 rounded-xl border border-fuchsia-400/40 bg-fuchsia-500/10 px-3 py-2">
                  <p className="text-sm font-bold">
                    推奨する判定調整：
                    <span className="text-fuchsia-300">
                      {calPending > 0 ? `+${calPending}` : calPending}ms
                    </span>
                    （現在：{judgeOffset > 0 ? `+${judgeOffset}` : judgeOffset}ms）
                  </p>
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={applyCalPending}
                      className="rounded-full bg-fuchsia-500 px-3 py-1.5 text-sm font-black text-white hover:bg-fuchsia-400"
                    >
                      この値で適用する
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCalPending(null);
                        setCalMsg(null);
                      }}
                      className="rounded-full border border-app px-3 py-1.5 text-sm font-bold hover:bg-white/10"
                    >
                      やめる
                    </button>
                  </div>
                </div>
              )}
              <p className="mt-1 text-sm text-muted">
                ※ ブラウザから Bluetooth 接続を確実に検出することはできません（端末名と出力遅延からの推測です）。音ズレが残る場合はタップ較正を使ってください。
              </p>
            </div>

            {/* キー設定 */}
            <div className="mb-4 rounded-2xl border border-app bg-white/5 px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-muted">キー設定</span>
                <button
                  type="button"
                  onClick={() => {
                    setLaneKeys(resetRhythmLaneKeys(LANE_KEYS));
                    setCapturing(null);
                    setKeybindMsg("既定のキー (D/F/G/H/J) に戻しました。");
                  }}
                  disabled={calibrating}
                  className="rounded-full border border-app px-3 py-1.5 text-sm font-bold hover:bg-white/10 disabled:opacity-50"
                >
                  既定に戻す
                </button>
              </div>
              <div className="mt-2 grid grid-cols-5 gap-1 text-center">
                {laneKeys.map((k, i) => (
                  <button
                    key={i}
                    type="button"
                    disabled={calibrating}
                    onClick={(e) => {
                      // フォーカスが残ると Enter/Space でボタンが再発火するため外す。
                      e.currentTarget.blur();
                      if (capturingLane === i) {
                        setCapturing(null);
                        setKeybindMsg(null);
                      } else {
                        setCapturing(i);
                        setKeybindMsg("割り当てるキーを押してください (Escでキャンセル)。");
                      }
                    }}
                    className="rounded-lg py-2 text-sm font-black uppercase disabled:opacity-50"
                    style={{
                      background: hexToRgba(LANE_COLORS[i], capturingLane === i ? 0.45 : 0.18),
                      color: LANE_COLORS[i],
                      outline: capturingLane === i ? `2px solid ${LANE_COLORS[i]}` : undefined,
                    }}
                  >
                    {capturingLane === i ? "押して…" : formatLaneKey(k)}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-sm text-muted">
                レーンのキーをタップしてから割り当てるキーを押してください。Escはポーズで使うため割り当てできません。
              </p>
              {keybindMsg && <p className="mt-1 text-sm font-bold text-amber-300">{keybindMsg}</p>}
            </div>

              </div>
            </details>

            <button
              type="button"
              onClick={() => void startGame()}
              disabled={phase === "loading" || !song || !chartDataReady}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-fuchsia-500 py-4 text-lg font-black text-white shadow-lg shadow-fuchsia-500/30 transition-all hover:bg-fuchsia-400 active:scale-[0.98] disabled:opacity-60"
            >
              <Play size={22} />
              {phase === "loading"
                ? "音源を読み込み中…"
                : chartDataReady
                  ? "スタート"
                  : "譜面データを読み込み中…"}
            </button>
            <p className="mt-3 text-center text-sm text-muted">
              キーボード <b className="text-white">{laneKeys.map(formatLaneKey).join(" ")}</b> で叩く・レーンをタップ/クリックでもOK
              ・Escでポーズ
            </p>
            {/* 常時表示のスタートバー (曲が多いアーティストでも一番下まで
                スクロールせずに始められる。難易度もここで切り替えられる) */}
            {song && charts && (
              <div className="sticky bottom-0 z-20 mt-4">
                <div className="card flex flex-wrap items-center gap-2 p-3 shadow-lg">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-black">{song.title}</div>
                    <div className="text-sm text-muted">
                      {RHYTHM_GROUPS[song.group].label}・
                      {RHYTHM_DIFFICULTIES.find((d) => d.id === difficulty)?.label} Lv.
                      {charts[difficulty].level}
                    </div>
                  </div>
                  <div className="flex gap-1" role="group" aria-label="難易度（クイック切替）">
                    {RHYTHM_DIFFICULTIES.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => setDifficulty(d.id)}
                        aria-pressed={difficulty === d.id}
                        className={`rounded-full px-3 py-2 text-sm font-black ${
                          difficulty === d.id ? "text-white ring-2 ring-white/80" : "border border-app bg-white/5"
                        }`}
                        style={difficulty === d.id ? { background: d.color } : undefined}
                      >
                        {d.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => void startGame()}
                    disabled={phase === "loading" || !song}
                    className="flex items-center gap-1.5 rounded-full bg-fuchsia-500 px-5 py-2.5 text-sm font-black text-white shadow-lg shadow-fuchsia-500/30 transition-all hover:bg-fuchsia-400 active:scale-[0.98] disabled:opacity-60"
                  >
                    <Play size={16} /> スタート
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  // ---- リザルト ----
  if (phase === "result" && result && song) {
    // 対戦モード: 結果は親 (RhythmVersus) が両者分まとめて出す。
    // ここは相手の終了を待つ待機画面にする (「もう一度」は出さない。
    // 対戦中にソロで再開すると相手と時刻がずれるため)。
    if (versus) {
      return (
        <div className="mx-auto max-w-[520px] text-center">
          <div className="mb-1 text-sm font-bold tracking-widest text-muted">リザルト</div>
          <div className="mb-1 truncate text-lg font-black">{song.title}</div>
          <div className="mb-4 text-3xl font-black tabular-nums">
            <CountUp value={result.score} format={(v) => v.toLocaleString()} />
          </div>
          <div className="mb-4 text-sm text-muted">
            精度 {(result.accuracy * 100).toFixed(2)}% ・ 最大コンボ {result.maxCombo} ・
            ミス {result.counts.miss}
          </div>
          <p className="text-sm font-bold text-fuchsia-300">
            結果を送りました。相手の終了を待っています…
          </p>
        </div>
      );
    }
    const total = charts?.[difficulty]?.totalJudgments ?? 0;
    /** PERFECT率 (遅延調整への導線のヒント表示用)。 */
    const perfectRate = total > 0 ? result.counts.perfect / total : 0;
    const rankColor =
      result.rank === "S" ? "#fbbf24" : result.rank === "A" ? "#f87171" : result.rank === "B" ? "#38bdf8" : "#94a3b8";
    return (
      <div className="relative mx-auto max-w-md overflow-hidden text-center">
        {/* B班: Sランク / ALL PERFECT / FULL COMBO / 新記録のときだけ紙吹雪 (1回だけ落下)。 */}
        {(result.allPerfect || result.fullCombo || result.rank === "S" || result.isNewBest) && <Confetti />}
        <div className="mb-1 text-sm font-bold tracking-widest text-muted">リザルト</div>
        <div className="mb-1 truncate text-lg font-black">{song.title}</div>
        <div className="mb-4 text-sm text-muted">
          {RHYTHM_DIFFICULTIES.find((d) => d.id === difficulty)?.label} Lv.
          {charts?.[difficulty]?.level}
        </div>
        <div
          className="mx-auto mb-2 grid h-28 w-28 place-items-center rounded-full text-6xl font-black text-white shadow-lg"
          style={{ background: `radial-gradient(circle at 35% 30%, ${rankColor}, #1e1b4b)` }}
        >
          {result.rank}
        </div>
        {(result.allPerfect || result.fullCombo) && (
          <div className="mb-2">
            <span className="rounded-full bg-gradient-to-r from-amber-400 to-pink-500 px-4 py-1 text-sm font-black text-white">
              {result.allPerfect ? "ALL PERFECT" : "FULL COMBO"}
            </span>
          </div>
        )}
        {/* 裏技 R2 (Team C)：ALL PERFECT の結果画面にだけ隠し称号を出す（スコア・記録は不変）。 */}
        {result.allPerfect && (
          <div className="mb-2">
            <span className="rounded-full bg-gradient-to-r from-red-400 via-amber-400 to-emerald-400 px-4 py-1 text-sm font-black text-white">
              {RHYTHM_SECRET_TITLE}
            </span>
            <div className="mt-1 text-sm text-white/75">{RHYTHM_SECRET_TITLE_DESC}</div>
          </div>
        )}
        {result.fullCombo && !result.allPerfect && (
          <div className="mb-2 text-sm font-bold text-white/75">{RHYTHM_FULLCOMBO_HINT}</div>
        )}
        <div className="mb-1 text-3xl font-black tabular-nums">
          <CountUp value={result.score} format={(v) => v.toLocaleString()} />
        </div>
        <div className="mb-4 text-sm text-muted">
          精度 {(result.accuracy * 100).toFixed(2)}% ・ 最大コンボ {result.maxCombo} ・ 判定 {total}回
          {result.isNewBest && (
            <span className="ml-2">
              <NewBestBadge>NEW RECORD!</NewBestBadge>
            </span>
          )}
        </div>
        {result.bestCombo > 0 && (
          <div className="mb-4 text-sm">
            ベストコンボ <span className="font-black text-fuchsia-300">{result.bestCombo}コンボ</span>
            {result.isNewBestCombo && (
              <span className="ml-2 rounded-full bg-fuchsia-500/20 px-2 py-0.5 text-sm font-black text-fuchsia-300">
                最長コンボ更新！
              </span>
            )}
          </div>
        )}
        {result.rank !== "S" && total > 0 && (
          <div className="mb-4 rounded-xl border border-app bg-white/5 px-4 py-2 text-sm">
            Sランクまであと{" "}
            <span className="font-black text-amber-300">
              {(Math.ceil(0.95 * total * 1000) - result.score).toLocaleString()}点
            </span>
            （精度 {((0.95 - result.accuracy) * 100).toFixed(2)}%）
          </div>
        )}
        <div className="mb-6 space-y-1.5 rounded-2xl border border-app bg-white/5 p-4 text-left">
          {(["perfect", "great", "good", "bad", "miss"] as Judge[]).map((j) => (
            <div key={j} className="flex items-center gap-2 text-sm">
              <span className="w-20 font-black" style={{ color: JUDGE_COLOR[j] }}>
                {JUDGE_LABEL[j]}
              </span>
              <span className="h-2 flex-1 overflow-hidden rounded-full bg-white/10">
                <span
                  className="block h-full rounded-full"
                  style={{
                    width: `${total > 0 ? (result.counts[j] / total) * 100 : 0}%`,
                    background: JUDGE_COLOR[j],
                  }}
                />
              </span>
              <span className="w-10 text-right font-bold tabular-nums">{result.counts[j]}</span>
            </div>
          ))}
        </div>
        {/* タイミングずれ分布 (2026-12-15)。記録済みタップずれ
            (直近最大300件) の表示専用集計で、判定・保存には影響しない。
            左が早い (FAST)、右が遅い (SLOW)、中央の2本が ±20ms 以内。 */}
        {result.timing.count >= 10 && (
          <div className="mb-6 rounded-2xl border border-app bg-white/5 p-4 text-left">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
              <span className="font-black">タイミングのずれ</span>
              <span className="text-muted">
                平均 {result.timing.meanMs > 0 ? "+" : ""}{result.timing.meanMs.toFixed(1)}ms
                （{result.timing.meanMs < -5 ? "早め" : result.timing.meanMs > 5 ? "遅め" : "ほぼ中心"}）
              </span>
              <span className="font-bold text-sky-300">FAST {result.timing.fastCount}</span>
              <span className="font-bold text-orange-300">SLOW {result.timing.slowCount}</span>
            </div>
            <div className="mt-3 flex h-20 items-end gap-1" role="img"
              aria-label={`タイミングずれ分布。平均${result.timing.meanMs.toFixed(1)}ミリ秒、早いタップ${result.timing.fastCount}回、遅いタップ${result.timing.slowCount}回`}>
              {result.timing.bins.map((c, i) => {
                const max = Math.max(1, ...result.timing.bins);
                const center = i === 4 || i === 5;
                return (
                  <div key={i} className="flex flex-1 flex-col items-center justify-end gap-1">
                    <span className="text-[10px] font-bold tabular-nums text-white/60">{c > 0 ? c : ""}</span>
                    <span
                      className={`w-full rounded-t ${center ? "bg-emerald-400" : i < 5 ? "bg-sky-400/80" : "bg-orange-400/80"}`}
                      style={{ height: `${Math.max(c > 0 ? 6 : 2, (c / max) * 56)}px` }}
                    />
                  </div>
                );
              })}
            </div>
            <div className="mt-1 flex justify-between text-[10px] font-bold text-white/50">
              <span>← 早い -160ms</span>
              <span>0</span>
              <span>+160ms 遅い →</span>
            </div>
            <p className="mt-1 text-[11px] text-white/45">判定したタップ直近最大300回分の分布（ホールドの尾は含みません）</p>
          </div>
        )}
        {/* 遅延調整への導線 (Team B)。結果画面から判定調整の折りたたみを
            開いたまま選曲画面へ戻れる。PERFECT率が低いときは
            Bluetooth の遅れの可能性も添える。 */}
        <div className="mb-4 rounded-2xl border border-app bg-white/5 px-4 py-3 text-left">
          <p className="text-sm font-bold leading-relaxed">
            タイミングが合わない？
            {total > 0 && perfectRate < 0.7 && (
              <span className="font-normal text-muted">
                {" "}
                PERFECTが{Math.round(perfectRate * 100)}%と少なめです。Bluetoothイヤホンだと音が遅れて届くことがあります。
              </span>
            )}
          </p>
          <button
            type="button"
            onClick={goToLatencySettings}
            className="mt-2 flex items-center gap-1.5 rounded-full bg-sky-500/20 px-3 py-1.5 text-sm font-black text-sky-300 hover:bg-sky-500/30"
          >
            <Bluetooth size={14} /> 遅延を調整する
          </button>
          {tapAdvice !== null && (
            <div className="mt-3 rounded-xl border border-fuchsia-400/40 bg-fuchsia-500/10 px-3 py-2">
              <p className="text-sm font-bold">
                このプレイのタップは中央値で{" "}
                {tapAdvice.medianDeltaMs > 0 ? `+${tapAdvice.medianDeltaMs}` : tapAdvice.medianDeltaMs}ms
                {tapAdvice.medianDeltaMs > 0 ? "遅れ" : "早まっ"}ていました。判定調整を{" "}
                <span className="text-fuchsia-300">
                  {tapAdvice.recommendedOffsetMs > 0 ? `+${tapAdvice.recommendedOffsetMs}` : tapAdvice.recommendedOffsetMs}ms
                </span>
                に合わせますか？
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setJudgeOffset(tapAdvice.recommendedOffsetMs);
                    saveLatencyOffset(tapAdvice.recommendedOffsetMs);
                    setTapAdvice(null);
                  }}
                  className="rounded-full bg-fuchsia-500 px-3 py-1.5 text-sm font-black text-white hover:bg-fuchsia-400"
                >
                  この値で適用する
                </button>
                <button
                  type="button"
                  onClick={() => setTapAdvice(null)}
                  className="rounded-full border border-app px-3 py-1.5 text-sm font-bold hover:bg-white/10"
                >
                  やめる
                </button>
              </div>
            </div>
          )}
        </div>
        <MyRhythmRank />
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void startGame()}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-fuchsia-500 py-3 font-black text-white hover:bg-fuchsia-400 active:scale-[0.98]"
          >
            <RotateCcw size={18} /> もう一度
          </button>
          <button
            type="button"
            onClick={quitToSelect}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-2xl border border-app bg-white/5 py-3 font-black hover:bg-white/10 active:scale-[0.98]"
          >
            <ArrowLeft size={18} /> 曲選択へ
          </button>
        </div>
      </div>
    );
  }

  // ---- プレイ中 / ポーズ ----
  return (
    <div
      ref={rootRef}
      className={`relative w-full ${isFullscreen ? "flex h-full flex-col items-center overflow-y-auto overscroll-contain bg-[#05050d] px-2 py-2" : "mx-auto max-w-[520px]"}`}
    >
      {/* フル画面でも 520px 幅のカラムに収める (Team G 2026-11-27)。
          :fullscreen の UA 既定 (max-width:none!important / width:100%!important)
          が root の max-w-[520px] を無効化し、500x560 のキャンバスが画面幅まで
          引き伸ばされてぼやける + 判定ラインが画面外に出るのを防ぐ。
          max-w は内側ラッパーに移し、短い画面では高さに合わせて幅を絞る
          (0.893 = 500/560)。判定・タイミングはレイアウトに依存しないため変わらない。 */}
      <div
        className="w-full max-w-[520px]"
        style={isFullscreen ? { maxWidth: "min(520px, calc((100dvh - 170px) * 0.893))" } : undefined}
      >
      <div className="mb-2 flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-black">{song?.title ?? ""}</div>
          <div className="text-sm text-muted">
            {RHYTHM_DIFFICULTIES.find((d) => d.id === difficulty)?.label} Lv.
            {charts?.[difficulty]?.level} ・ {RHYTHM_GROUPS[song?.group ?? "illit"].label}
          </div>
        </div>
        <div className="text-right">
          <div
            key={hud.score}
            className="text-2xl font-black tabular-nums leading-none"
            style={{ animation: "countBump 0.18s ease-out" }}
          >
            {hud.score.toLocaleString()}
          </div>
          <div className="mt-0.5 text-sm text-muted">SCORE</div>
        </div>
        {phase === "playing" && (
          <button
            type="button"
            onClick={pauseGame}
            className="grid h-11 w-11 place-items-center rounded-full border border-app bg-white/5 hover:bg-white/10"
            aria-label="ポーズ"
          >
            <Pause size={20} />
          </button>
        )}
        <FullscreenButton
          isFullscreen={isFullscreen}
          isSupported={isSupported}
          onToggle={toggle}
          style={{ borderRadius: 999 }}
        />
      </div>

      {/* コンボ (高さ固定 h-10: コンボの出し入れでフィールドが上下に
          ずれないよう、数字の有無にかかわらず高さを一定にする。
          修正前は高さ可変 + -mb-10 のため、ミスでコンボが消えるたび
          フィールド全体が 36px ずれていた)。 */}
      <div className="pointer-events-none relative z-10 -mb-10 mt-1 flex h-10 items-center justify-center">
        {hud.combo >= 2 && (
          <>
            <span
              key={hud.combo}
              className={`font-black tabular-nums ${
                isComboMilestone(hud.combo)
                  ? "text-4xl text-amber-300 drop-shadow-[0_0_14px_rgba(251,191,36,0.95)]"
                  : hud.combo >= 100
                    ? "text-3xl text-fuchsia-300 drop-shadow-[0_2px_6px_rgba(0,0,0,0.8)]"
                    : "text-3xl text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.8)]"
              }`}
              style={{
                animation:
                  isComboMilestone(hud.combo) ? "superPop 0.35s ease-out" : "countBump 0.16s ease-out",
              }}
            >
              {hud.combo}
            </span>
            <span className={`ml-1 text-sm font-black ${isComboMilestone(hud.combo) ? "text-amber-300 drop-shadow-[0_0_10px_rgba(251,191,36,0.9)]" : "text-white/80"}`}>COMBO</span>
          </>
        )}
      </div>

      <div
        className={`relative overflow-hidden rounded-2xl border border-app ${
          bgMvActive ? "bg-black" : "bg-[#0b0b18]"
        }`}
      >
        {/* 背景 MV (MV がある曲・設定 ON のときだけ。映像のみ・音声なし)。
            canvas の背面に敷き、暗いオーバーレイでノーツを見やすくする。 */}
        <RhythmBgMv
          key={bgMvVideoKey}
          videoRef={bgMvVideoRef}
          src={bgMvUrl}
          active={bgMvActive}
          onError={handleBgMvError}
        />
        {bgMvActive && (
          <div className="pointer-events-none absolute inset-0 bg-black/45" aria-hidden="true" />
        )}
        <canvas
          ref={canvasRef}
          width={FIELD_W}
          height={FIELD_H}
          className="relative block w-full touch-none select-none"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            const lane = laneFromPointer(e);
            pointerLaneRef.current.set(e.pointerId, lane);
            pressLane(lane, e.timeStamp);
          }}
          onPointerUp={(e) => {
            // 押したレーンで離す (離した位置のレーンではない)。
            // 指が滑って隣レーンで離しても元のホールドの尾が判定される。
            const lane = pointerLaneRef.current.get(e.pointerId);
            pointerLaneRef.current.delete(e.pointerId);
            if (lane !== undefined) releaseLane(lane);
          }}
          onPointerCancel={(e) => {
            const lane = pointerLaneRef.current.get(e.pointerId);
            pointerLaneRef.current.delete(e.pointerId);
            if (lane !== undefined) releaseLane(lane);
          }}
        />
        {showStart && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <span className="rounded-2xl bg-black/60 px-6 py-3 text-3xl font-black text-white">
              スタート!
            </span>
          </div>
        )}
        {phase === "paused" && (
          <div className="absolute inset-0 grid place-items-center bg-black/70">
            <div className="w-64 rounded-2xl bg-[#17172e] p-5 text-center shadow-xl">
              <div className="mb-4 text-xl font-black">ポーズ</div>
              <button
                type="button"
                onClick={() => void resumeGame()}
                className="mb-2 flex w-full items-center justify-center gap-2 rounded-xl bg-fuchsia-500 py-3 font-black text-white hover:bg-fuchsia-400"
              >
                <Play size={18} /> つづける
              </button>
              {!versus && (
                <button
                  type="button"
                  onClick={() => void startGame()}
                  className="mb-2 flex w-full items-center justify-center gap-2 rounded-xl border border-app bg-white/5 py-3 font-black hover:bg-white/10"
                >
                  <RotateCcw size={18} /> はじめから
                </button>
              )}
              <button
                type="button"
                onClick={quitToSelect}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-app bg-white/5 py-3 font-black hover:bg-white/10"
              >
                <ArrowLeft size={18} /> {versus ? "対戦をやめる" : "曲選択へ"}
              </button>
            </div>
          </div>
        )}
      </div>

      {(bgMvHeavy || bgMvFailed) && (
        <p className="mt-1.5 text-center text-[11px] leading-tight text-white/45">
          {bgMvFailed
            ? `背景MVなしでプレイ中${bgMvErrorCode !== null ? ` (${bgMvErrorCode})` : ""}`
            : "背景MVは重いため停止中"}
          {bgMvHeavy && !bgMvFailed && (
            <button
              type="button"
              onClick={restartBgMv}
              className="ml-1.5 rounded-full bg-white/10 px-2 py-0.5 font-bold text-white/70 underline"
            >
              再開
            </button>
          )}
        </p>
      )}

      {/* 進捗バー */}
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/10">
        <div ref={progressRef} className="h-full rounded-full bg-fuchsia-400" style={{ width: "0%" }} />
      </div>

      {/* 歌詞 (オンのときだけ。同期歌詞がある曲だけ。ノーツの邪魔にならないよう
          進捗バーの下・レーンキーの上に1行だけ出す) */}
      {lyricsEnabled && hasLyrics(songId) && (
        <LyricsView compact songId={songId} positionSec={lyricsTimeSec} />
      )}

      {/* レーンキー */}
      <div className="mt-2 grid grid-cols-5 gap-1 text-center">
        {laneKeys.map((k, i) => (
          <div
            key={i}
            className="rounded-lg py-2 text-sm font-black uppercase"
            style={{ background: hexToRgba(LANE_COLORS[i], 0.18), color: LANE_COLORS[i] }}
          >
            {formatLaneKey(k)}
          </div>
        ))}
      </div>

      <div className="mt-2 flex items-center justify-center gap-1 text-sm text-muted">
        <Trophy size={12} />
        ベスト {loadRhythmBest(songId, difficulty).toLocaleString()}
      </div>
      </div>
    </div>
  );
}
