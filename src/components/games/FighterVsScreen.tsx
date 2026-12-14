// VS画面 (Team B・2026-11-27)。オンライン (FighterOnline.tsx) と
// ローカル (FighterGame.tsx・Team A) で同じ見た目・構成にするための共有部品。
// 本家スマブラSPのVS画面にならい、左右にキャラ、中央に VS を出す。
// 読み込みが長引いたら画面下部に Tips を出す (O-NEW104)。進捗の数字は出さない
// (V-2911-NEW207)。
// 本家の Tips (O-NEW104) は例外として出す。xcord 独自の説明文・ヒント文・
// 「〜しています」系の文言は出さない (AIっぽいUIにしないため)。
// ポートレートは /fighter-renders/<char>.png.b64 から読む (FighterOnline の
// loadFighterRender と同じ URL 形式。ドンキーコングだけ dk.png.b64)。
"use client";
import { memo, useEffect, useState } from "react";
import { CHAR_SERIES, getCharacter, type CharacterId } from "@/lib/fighterCharacters";

/** 両プレイヤーの読み込み進捗 (Team 2・NEW24)。欠けコマ数 missing は
 *  ローダーの契約 (Team 1 が fighterFrameLoader.ts に追加する
 *  FighterFrameLoadProgress.missing / getFighterFrameLoadState の戻り値の
 *  missing) に基づく。ローダー側が未対応の間は 0 として扱う。 */
/** O-NEW104: VS画面の読み込み長引き時に出す Tips の表示しきい値 (仮・3秒)。
 *  本家のしきい値が判明したら差し替えること。 */
const FIGHTER_VS_TIP_AFTER_MS = 3000;
/** 本家のVS画面には読み込み表示が出ず、長引いたときだけ右下にスマブラ
 *  マークが回る。最初からスピナーを出すと「待たされている」印象が強い
 *  ため、表示は1.2秒遅らせる (2026-12-14 試合前ロード短縮)。 */
const FIGHTER_VS_SPINNER_AFTER_MS = 1200;
/** O-NEW104: Tips のローテーション間隔 (仮・5秒)。 */
const FIGHTER_VS_TIP_ROTATE_MS = 5000;
/** VS画面の読み込み長引き時に出す Tips (O-NEW104)。仮文言。本家の Tips 一覧は
 *  未確認のため、出典が得られたらこの定数だけ差し替えること。文言は xcord の
 *  仕様と突き合わせ済み (空中回避は空中で1回まで: fighterEngine airDodgeUsed)。 */
const FIGHTER_VS_TIPS: string[] = [
  "シールドで相手の攻撃を防ごう。つかみには弱いぞ",
  "スマッシュ攻撃は、はじき入力＋攻撃ボタンで出せる",
  "%が高くなるほど、ふっとびやすくなる",
  "崖をつかむと無敵時間がある。タイミングよく復帰しよう",
  "下必殺技はキャラごとに地上と空中で違うこともある",
  "空中回避は空中で1回だけ。使いどころを見極めよう",
];

export type FighterVsLoadProgress = {
  myLoaded: number;
  myTotal: number;
  myMissing: number;
  oppLoaded: number;
  oppTotal: number;
  oppMissing: number;
  /** 相手キャラが全員判明しているか (不明な間は相手枠に「?」を出す)。 */
  oppKnown: boolean;
};

export type FighterVsPlayer = {
  /** スロット (1始まり)。 */
  slot: number;
  /** プレイヤー名 (不明は null)。 */
  name: string | null;
  /** キャラ (fighter:start 時は相手分が不明な場合があり、そのとき null)。 */
  charId: CharacterId | null;
  /** カラー番号 (0-7)。 */
  colorIndex: number;
  /** 自分かどうか。 */
  isMe: boolean;
};

// 本家と同じポート色 (FighterOnline.tsx の COLORS と同じ値。
// SmashWiki「8-Player Smash」: P1 赤・P2 青・P3 黄・P4 緑)。
export const FIGHTER_VS_SLOT_COLORS = ["#ff2222", "#2266ff", "#ffd60a", "#2ecc40"];

export function fighterVsSlotColor(slot: number): string {
  return FIGHTER_VS_SLOT_COLORS[(slot - 1) % FIGHTER_VS_SLOT_COLORS.length] ?? "#ff2222";
}

/** シリーズシンボル (文字マーク。本家のシリーズアイコンに相当。FighterOnline.tsx の
 *  SERIES_MARK と同じ値。fighterCharacters.ts は編集禁止のためここに置く)。 */
const SERIES_MARK: Record<string, string> = {
  "マリオ": "M", "ゼルダ": "△", "ポケモン": "●", "カービィ": "★",
  "ドンキーコング": "DK", "スターフォックス": "☆", "マインクラフト": "▦",
  "鉄拳": "拳", "メトロイド": "◎", "F-ZERO": "F", "ヨッシー": "Y",
  "ファイアーエムブレム": "剣",
  "ファイナルファンタジー": "✦",
  "R.O.B.": "R",
  "パンチアウト!!": "KO",
  "ペルソナ": "♠",
};

/** シリーズシンボルのバッジ (丸い台座にマーク1文字。NEW29)。 */
function SeriesBadge({ series, size = 24 }: { series: string; size?: number }) {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full bg-white/15 font-black text-white ring-1 ring-white/40"
      style={{ width: size, height: size, fontSize: size * 0.52 }}
    >
      {SERIES_MARK[series] ?? "?"}
    </span>
  );
}

function renderFileName(charId: CharacterId): string {
  return charId === "donkeyKong" ? "dk" : charId;
}

// 取得済みポートレートだけ保持する。失敗は保持しない (従来は null を永久に
// キャッシュし、一度の通信失敗でそのキャラの絵が二度と出なかった)。
// 読み込み中の Promise も共有し、同じキャラの二重 fetch を防ぐ。
const RENDER_SRC_CACHE = new Map<string, string>();
const RENDER_INFLIGHT = new Map<string, Promise<string | null>>();

function loadRenderSrc(charId: CharacterId): Promise<string | null> {
  const hit = RENDER_SRC_CACHE.get(charId);
  if (hit) return Promise.resolve(hit);
  const inflight = RENDER_INFLIGHT.get(charId);
  if (inflight) return inflight;
  const attempt = async (): Promise<string | null> => {
    // タイムアウト + 1回だけ再試行 (ハングでスピナーが残り続けないように)。
    for (let i = 0; i < 2; i += 1) {
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 5000) : null;
      try {
        // VSポートレートは最優先で取る (顔が出るまでの体感が待ちの印象を決める)。
        const init: RequestInit & { priority?: string } = { priority: "high" };
        if (ctrl) init.signal = ctrl.signal;
        const r = await fetch(`/fighter-renders/${renderFileName(charId)}.png.b64`, init);
        if (r.status === 404) return null;
        if (!r.ok) continue;
        const url = `data:image/png;base64,${(await r.text()).trim()}`;
        RENDER_SRC_CACHE.set(charId, url);
        return url;
      } catch {
        // 次の試行へ。
      } finally {
        if (timer != null) clearTimeout(timer);
      }
    }
    return null;
  };
  const p = attempt().finally(() => {
    if (RENDER_INFLIGHT.get(charId) === p) RENDER_INFLIGHT.delete(charId);
  });
  RENDER_INFLIGHT.set(charId, p);
  return p;
}

/** VSポートレートの先行読み込み (ロビーで自分のキャラ確定時など)。
 *  選んだキャラ分だけ呼ぶこと (§45C: 全キャラ一括プリロード禁止)。 */
export function preloadFighterVsPortrait(charId: CharacterId): void {
  if (typeof window === "undefined") return;
  void loadRenderSrc(charId);
}

function VsPortrait({ charId, colorIndex }: { charId: CharacterId | null; colorIndex: number }) {
  const [src, setSrc] = useState<string | null>(() =>
    charId ? (RENDER_SRC_CACHE.get(charId) ?? null) : null,
  );
  useEffect(() => {
    if (!charId) return;
    let alive = true;
    void loadRenderSrc(charId).then((url) => {
      if (alive) setSrc(url);
    });
    return () => {
      alive = false;
    };
  }, [charId]);
  const filter =
    charId != null
      ? (getCharacter(charId).palettes?.[((colorIndex % 8) + 8) % 8]?.filter ?? "")
      : "";
  return (
    <div className="flex h-36 items-end justify-center overflow-hidden sm:h-52">
      {charId == null ? (
        <span className="fg-font text-7xl font-black text-white/50 sm:text-8xl">?</span>
      ) : src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={getCharacter(charId).name}
          className="max-h-full object-contain drop-shadow-[0_6px_12px_rgba(0,0,0,0.6)]"
          style={filter ? { filter } : undefined}
        />
      ) : (
        <span className="fg-spin mb-6 inline-block h-8 w-8 rounded-full border-4 border-white/40 border-t-white" />
      )}
    </div>
  );
}

const VsPlayerPanel = memo(function VsPlayerPanel({ player, ready }: { player: FighterVsPlayer; ready: boolean | null }) {
  const color = fighterVsSlotColor(player.slot);
  const charName = player.charId != null ? getCharacter(player.charId).name : "???";
  // V-2911-NEW234: ローカル VS画面と同じ英字全大文字を主表示にする。
  const charNameEn = player.charId != null ? getCharacter(player.charId).nameEn.toUpperCase() : "???";
  return (
    <div
      className="overflow-hidden rounded-2xl border bg-slate-900/80"
      style={{ borderColor: `${color}66`, boxShadow: `0 0 24px ${color}22 inset` }}
    >
      <div
        className="flex items-center justify-between px-3 py-1.5"
        style={{ backgroundColor: color }}
      >
        <span className="fg-font text-sm font-black tracking-wide text-white">P{player.slot}</span>
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-black ${
            ready ? "bg-white text-slate-900" : "bg-black/40 text-white"
          }`}
        >
          {ready ? "✓" : "…"}
        </span>
      </div>
      <VsPortrait charId={player.charId} colorIndex={player.colorIndex} />
      <div className="border-t border-white/10 px-3 py-2 text-center">
        <div className="flex items-center justify-center gap-1.5">
          <SeriesBadge series={player.charId != null ? CHAR_SERIES[player.charId] : ""} size={24} />
          <div className="fg-font truncate text-lg font-black italic leading-none text-white drop-shadow-[0_2px_0_rgba(0,0,0,0.8)] sm:text-2xl">
            {charNameEn}
          </div>
        </div>
        <div className="mt-1 truncate text-sm font-bold text-white/75">{charName}</div>
        {player.name ? (
          <div className="truncate text-sm font-bold text-white/85">{player.name}</div>
        ) : null}
      </div>
    </div>
  );
});

export function FighterVsScreen({
  players,
  stageName,
  myReady,
  oppReady,
  onLeave,
}: {
  players: FighterVsPlayer[];
  stageName: string;
  /** 両プレイヤーの読み込み進捗 (NEW24)。表示には使わない (V-2911-NEW207)。
      呼び出し側の型を変えないため引数としては残す。待ち判定自体は呼び出し側が
      progress / myReady / oppReady で行う。 */
  progress: FighterVsLoadProgress;
  /** 自分の読み込み完了。 */
  myReady: boolean;
  /** 相手の準備完了 (サーバーからの ready 未受信は null)。 */
  oppReady: boolean | null;
  onLeave: () => void;
}) {
  const two = players.length === 2;
  // O-NEW104: 表示が長引いたら下部に Tips を出す (進捗の数字は出さない)。
  const [showTip, setShowTip] = useState(false);
  const [showSpinner, setShowSpinner] = useState(false);
  const [tipIndex, setTipIndex] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => setShowTip(true), FIGHTER_VS_TIP_AFTER_MS);
    const spinnerTimer = setTimeout(() => setShowSpinner(true), FIGHTER_VS_SPINNER_AFTER_MS);
    const rotate = setInterval(
      () => setTipIndex((i) => (i + 1) % FIGHTER_VS_TIPS.length),
      FIGHTER_VS_TIP_ROTATE_MS,
    );
    return () => {
      clearTimeout(timer);
      clearTimeout(spinnerTimer);
      clearInterval(rotate);
    };
  }, []);
  return (
    <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-b from-slate-950 via-slate-900 to-black px-3 py-6 sm:px-8 sm:py-8">
      {stageName ? (
        <div className="mb-4 text-center text-sm font-bold tracking-wide text-white/85 sm:text-base">
          {stageName}
        </div>
      ) : null}
      {two ? (
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 sm:gap-6">
          <VsPlayerPanel player={players[0] as FighterVsPlayer} ready={players[0]?.isMe ? myReady : oppReady} />
          <div className="fg-font bg-gradient-to-b from-red-500 via-amber-400 to-red-500 bg-clip-text text-center text-5xl font-black italic text-transparent drop-shadow-[0_2px_0_rgba(0,0,0,0.8)] sm:text-7xl">
            VS
          </div>
          <VsPlayerPanel player={players[1] as FighterVsPlayer} ready={players[1]?.isMe ? myReady : oppReady} />
        </div>
      ) : (
        <div>
          <div className="fg-font mb-4 bg-gradient-to-b from-red-500 via-amber-400 to-red-500 bg-clip-text text-center text-5xl font-black italic text-transparent sm:text-6xl">
            VS
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-4">
            {players.map((p) => (
              <VsPlayerPanel key={p.slot} player={p} ready={p.isMe ? myReady : oppReady} />
            ))}
          </div>
        </div>
      )}
      {/* V-2911-NEW207: 本家のVS画面には読み込み進捗の数字が出ないため、合計の
          数字・欠け数・プログレスバー・自分／相手の内訳の表示を消す。読み込み状態の
          判定自体 (呼び出し側の progress / myReady / oppReady による待機) は残す。
          R-NEW343 で解消: 読み込みが長引くと下部に Tips が出る。進捗の数字は
          出さない (V-2911-NEW207) まま、Tips だけ追加 (O-NEW104)。 */}
      {/* 本家寄せ: 読み込み表示は長引いたときだけ右下に小さく出す。 */}
      {showSpinner ? (
        <span
          className="fg-spin absolute bottom-3 right-3 inline-block h-6 w-6 rounded-full border-[3px] border-white/40 border-t-white"
          aria-label="読み込み中"
        />
      ) : null}
      {showTip ? (
        <div className="mt-3 text-center text-sm font-bold text-white/70">
          {FIGHTER_VS_TIPS[tipIndex]}
        </div>
      ) : null}
      <div className="mt-5 text-center">
        <button
          type="button"
          onClick={onLeave}
          className="rounded-xl border border-white/20 px-4 py-2 text-sm font-bold text-white hover:bg-white/10"
        >
          キャンセルする
        </button>
      </div>
    </div>
  );
}
