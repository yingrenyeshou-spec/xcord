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
// SmashWiki「8-Player Smash」: P1 赤・P2 青・P3 黄・P4 緑・P5 橙・
// P6 水色・P7 ピンク・P8 紫。V-2911-NEW360: 旧は4色のみで P5〜P8 が
// P1〜P4 色を再利用し、試合中表示と食い違っていた)。
export const FIGHTER_VS_SLOT_COLORS = ["#ff2222", "#2266ff", "#ffd60a", "#2ecc40", "#ff7f00", "#33ccff", "#ff6eb4", "#a020f0"];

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
    <div className="relative flex h-40 items-end justify-center overflow-hidden sm:h-60">
      <span className="fv-portrait-shadow" aria-hidden="true" />
      {charId == null ? (
        <span className="fg-font fv-portrait-in pb-4 text-8xl font-black italic text-white/50 sm:text-9xl">?</span>
      ) : src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={getCharacter(charId).name}
          className="fv-portrait-in relative max-h-full object-contain drop-shadow-[0_10px_16px_rgba(0,0,0,0.65)]"
          style={filter ? { filter } : undefined}
        />
      ) : (
        <span className="fg-spin mb-6 inline-block h-8 w-8 rounded-full border-4 border-white/40 border-t-white" />
      )}
    </div>
  );
}

const VsPlayerPanel = memo(function VsPlayerPanel({
  player,
  ready,
  side,
}: {
  player: FighterVsPlayer;
  ready: boolean | null;
  /** 入場方向 (左から / 右から)。 */
  side: "left" | "right";
}) {
  const color = fighterVsSlotColor(player.slot);
  const charName = player.charId != null ? getCharacter(player.charId).name : "???";
  // V-2911-NEW318: キャラ名は1表記 (日本語名)。
  return (
    <div className={`fv-panel ${side === "left" ? "fv-panel-left" : "fv-panel-right"}`}>
      <div
        className="fv-panel-inner overflow-hidden rounded-xl border-2 bg-neutral-950/90"
        style={{
          borderColor: color,
          boxShadow: `0 18px 36px rgba(0,0,0,0.55), 0 0 28px ${color}33 inset`,
          backgroundImage: `linear-gradient(${side === "left" ? "128deg" : "232deg"}, ${color}59 0%, rgba(10,10,12,0.92) 58%)`,
        }}
      >
        <div className="fv-panel-content">
          <div className="flex items-center justify-between px-3 pt-2.5">
            <span
              className="fg-font -skew-x-[16deg] px-2.5 py-0.5 text-sm font-black italic tracking-wide text-white"
              style={{ backgroundColor: color, textShadow: "0 1px 0 rgba(0,0,0,0.35)" }}
            >
              P{player.slot}
            </span>
            <span
              className={`-skew-x-[16deg] px-2.5 py-0.5 text-[11px] font-black tracking-[0.18em] transition-colors ${
                ready ? "bg-white text-neutral-900" : "bg-black/50 text-white/60"
              }`}
            >
              {ready ? "READY" : "…"}
            </span>
          </div>
          <VsPortrait charId={player.charId} colorIndex={player.colorIndex} />
          <div className="px-3 pb-3 pt-1 text-center">
            <div className="flex items-center justify-center gap-2">
              <SeriesBadge series={player.charId != null ? CHAR_SERIES[player.charId] : ""} size={26} />
              <div className="fg-font truncate text-2xl font-black italic leading-none tracking-tight text-white drop-shadow-[0_3px_0_rgba(0,0,0,0.85)] sm:text-4xl">
                {charName}
              </div>
            </div>
            <span
              className="mx-auto mt-2 block h-[5px] w-3/5 -skew-x-[32deg]"
              style={{ backgroundColor: color }}
              aria-hidden="true"
            />
            {player.name ? (
              <div className="mt-1.5 truncate text-sm font-bold tracking-wide text-white/90">{player.name}</div>
            ) : null}
          </div>
        </div>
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
  const bothReady = myReady && oppReady === true;
  return (
    <div className="fv-root relative overflow-hidden rounded-2xl border border-white/10 bg-neutral-950 px-3 py-6 sm:px-8 sm:py-8">
      <style>{FV_CSS}</style>
      {/* タイトル画面と同じ世界観: 白地ではなく黒地に赤スラッシュ + エンブレム透かし */}
      <span className="fv-slash fv-slash-red" aria-hidden="true" />
      <span className="fv-slash fv-slash-thin" aria-hidden="true" />
      <span className="fv-emblem" aria-hidden="true">
        <svg width="320" height="320" viewBox="0 0 100 100">
          <defs>
            <mask id="fv-emblem-mask">
              <rect x="0" y="0" width="100" height="100" fill="#ffffff" />
              <rect x="35" y="0" width="11" height="100" fill="#000000" />
              <rect x="0" y="35" width="100" height="11" fill="#000000" />
            </mask>
          </defs>
          <circle cx="50" cy="50" r="47" fill="#ffffff" mask="url(#fv-emblem-mask)" />
        </svg>
      </span>
      <div className="relative">
        {stageName ? (
          <div className="mb-5 flex items-center justify-center gap-3">
            <span className="h-[5px] w-10 -skew-x-[32deg] bg-red-600" aria-hidden="true" />
            <span className="text-center text-base font-black italic tracking-[0.22em] text-white sm:text-lg">
              {stageName}
            </span>
            <span className="h-[5px] w-10 -skew-x-[32deg] bg-red-600" aria-hidden="true" />
          </div>
        ) : null}
        {two ? (
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 sm:gap-5">
            <VsPlayerPanel player={players[0] as FighterVsPlayer} ready={players[0]?.isMe ? myReady : oppReady} side="left" />
            <div className="fv-vs fg-font bg-gradient-to-b from-red-500 via-amber-400 to-red-600 bg-clip-text text-center text-6xl font-black italic text-transparent sm:text-8xl">
              VS
            </div>
            <VsPlayerPanel player={players[1] as FighterVsPlayer} ready={players[1]?.isMe ? myReady : oppReady} side="right" />
          </div>
        ) : (
          <div>
            <div className="fv-vs fg-font mb-4 bg-gradient-to-b from-red-500 via-amber-400 to-red-600 bg-clip-text text-center text-6xl font-black italic text-transparent sm:text-7xl">
              VS
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-4">
              {players.map((p, i) => (
                <VsPlayerPanel key={p.slot} player={p} ready={p.isMe ? myReady : oppReady} side={i % 2 === 0 ? "left" : "right"} />
              ))}
            </div>
          </div>
        )}
        {bothReady ? (
          <div className="fv-ready pointer-events-none absolute inset-x-0 bottom-6 flex justify-center" aria-hidden="true">
            <span className="fg-font -skew-x-[10deg] bg-red-600 px-8 py-2 text-2xl font-black italic tracking-[0.14em] text-white shadow-[0_12px_28px_rgba(230,0,18,0.45)] sm:text-4xl">
              Ready to fight!
            </span>
          </div>
        ) : null}
      </div>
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
        <div className="fv-tip relative mt-4 flex items-center justify-center gap-2.5 text-center">
          <span className="-skew-x-[16deg] bg-red-600 px-2 py-0.5 text-[11px] font-black tracking-[0.24em] text-white">
            TIPS
          </span>
          <span className="text-sm font-bold text-white/85">{FIGHTER_VS_TIPS[tipIndex]}</span>
        </div>
      ) : null}
      <div className="relative mt-5 text-center">
        <button
          type="button"
          onClick={onLeave}
          className="-skew-x-[10deg] border-2 border-white/30 px-5 py-2 text-sm font-black italic tracking-wide text-white transition-colors hover:border-red-500 hover:bg-red-600/20 active:scale-95"
        >
          キャンセルする
        </button>
      </div>
    </div>
  );
}

// VS画面専用 CSS (globals.css は触らない)。transform / opacity のみ動かす。
const FV_CSS = `
.fv-root { font-family: "Arial Black", "Hiragino Kaku Gothic ProN", "Hiragino Sans", "Noto Sans JP", "Yu Gothic", sans-serif; }
.fv-slash { position: absolute; pointer-events: none; transform: rotate(18deg); }
.fv-slash-red { top: -30%; right: 12%; width: 17%; height: 170%; background: linear-gradient(180deg, rgba(230,0,18,0.85), rgba(150,0,10,0.55)); }
.fv-slash-thin { top: -30%; right: calc(12% + 17% + 12px); width: 8px; height: 170%; background: rgba(255,255,255,0.75); }
.fv-emblem { position: absolute; left: -70px; bottom: -90px; opacity: 0.07; pointer-events: none; animation: fv-emblem-spin 70s linear infinite; }
@keyframes fv-emblem-spin { to { transform: rotate(360deg); } }
.fv-panel { transform: skewX(-5deg); }
.fv-panel-content { transform: skewX(5deg); }
.fv-panel-left { animation: fv-panel-left 0.45s cubic-bezier(0.16, 1.25, 0.3, 1) both; }
.fv-panel-right { animation: fv-panel-right 0.45s 0.07s cubic-bezier(0.16, 1.25, 0.3, 1) both; }
@keyframes fv-panel-left {
  from { opacity: 0; transform: skewX(-5deg) translateX(-72px); }
  to { opacity: 1; transform: skewX(-5deg) translateX(0); }
}
@keyframes fv-panel-right {
  from { opacity: 0; transform: skewX(-5deg) translateX(72px); }
  to { opacity: 1; transform: skewX(-5deg) translateX(0); }
}
.fv-portrait-in { animation: fv-portrait-in 0.4s cubic-bezier(0.16, 1.3, 0.3, 1) both; transform-origin: 50% 100%; }
@keyframes fv-portrait-in {
  from { opacity: 0; transform: translateY(36px) scale(0.94); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
.fv-portrait-shadow {
  position: absolute; left: 16%; right: 16%; bottom: 4px; height: 30px; pointer-events: none;
  background: radial-gradient(50% 100% at 50% 100%, rgba(0,0,0,0.65), transparent 70%);
}
.fv-vs {
  letter-spacing: -0.04em;
  filter: drop-shadow(0 4px 0 rgba(0,0,0,0.85)) drop-shadow(0 0 18px rgba(230,0,18,0.45));
  animation: fv-vs-slam 0.5s 0.16s cubic-bezier(0.16, 1.45, 0.3, 1) both;
}
@keyframes fv-vs-slam {
  from { opacity: 0; transform: scale(2.4) rotate(-8deg); }
  60% { opacity: 1; transform: scale(0.92) rotate(1deg); }
  to { opacity: 1; transform: scale(1) rotate(0deg); }
}
.fv-ready { animation: fv-ready-slam 0.42s cubic-bezier(0.16, 1.45, 0.3, 1) both; }
@keyframes fv-ready-slam {
  from { opacity: 0; transform: scale(1.9) translateY(10px); }
  60% { opacity: 1; transform: scale(0.96) translateY(0); }
  to { opacity: 1; transform: scale(1) translateY(0); }
}
.fv-tip { animation: fv-tip-in 0.35s ease-out both; }
@keyframes fv-tip-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
@media (prefers-reduced-motion: reduce) {
  .fv-panel-left, .fv-panel-right, .fv-portrait-in, .fv-vs, .fv-ready, .fv-tip, .fv-emblem { animation: none; }
}
`;
