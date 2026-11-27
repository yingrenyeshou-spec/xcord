// VS画面 (Team B・2026-11-27)。オンライン (FighterOnline.tsx) と
// ローカル (FighterGame.tsx・Team A) で同じ見た目・構成にするための共有部品。
// 本家スマブラSPのVS画面にならい、左右にキャラ、中央に VS、下に進捗の数字だけを出す。
// 説明文・ヒント文・「〜しています」系の文言は出さない (AIっぽいUIにしないため)。
// ポートレートは /fighter-renders/<char>.png.b64 から読む (FighterOnline の
// loadFighterRender と同じ URL 形式。ドンキーコングだけ dk.png.b64)。
"use client";
import { useEffect, useState } from "react";
import { CHAR_SERIES, getCharacter, type CharacterId } from "@/lib/fighterCharacters";

/** 両プレイヤーの読み込み進捗 (Team 2・NEW24)。欠けコマ数 missing は
 *  ローダーの契約 (Team 1 が fighterFrameLoader.ts に追加する
 *  FighterFrameLoadProgress.missing / getFighterFrameLoadState の戻り値の
 *  missing) に基づく。ローダー側が未対応の間は 0 として扱う。 */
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

const RENDER_SRC_CACHE = new Map<string, string | null>();

function VsPortrait({ charId, colorIndex }: { charId: CharacterId | null; colorIndex: number }) {
  const [src, setSrc] = useState<string | null>(() =>
    charId ? (RENDER_SRC_CACHE.get(charId) ?? null) : null,
  );
  useEffect(() => {
    if (!charId) return;
    const hit = RENDER_SRC_CACHE.get(charId);
    if (hit !== undefined) {
      setSrc(hit);
      return;
    }
    let alive = true;
    fetch(`/fighter-renders/${renderFileName(charId)}.png.b64`)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error("render not found"))))
      .then((b64) => {
        const url = `data:image/png;base64,${b64.trim()}`;
        RENDER_SRC_CACHE.set(charId, url);
        if (alive) setSrc(url);
      })
      .catch(() => {
        RENDER_SRC_CACHE.set(charId, null);
        if (alive) setSrc(null);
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

function VsPlayerPanel({ player, ready }: { player: FighterVsPlayer; ready: boolean | null }) {
  const color = fighterVsSlotColor(player.slot);
  const charName = player.charId != null ? getCharacter(player.charId).name : "???";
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
          <div className="fg-font truncate text-lg font-black leading-tight text-white sm:text-2xl">
            {charName}
          </div>
        </div>
        {player.name ? (
          <div className="truncate text-sm font-bold text-white/85">{player.name}</div>
        ) : null}
      </div>
    </div>
  );
}

export function FighterVsScreen({
  players,
  stageName,
  progress,
  myReady,
  oppReady,
  onLeave,
}: {
  players: FighterVsPlayer[];
  stageName: string;
  /** 両プレイヤーの読み込み進捗 (NEW24)。 */
  progress: FighterVsLoadProgress;
  /** 自分の読み込み完了。 */
  myReady: boolean;
  /** 相手の準備完了 (サーバーからの ready 未受信は null)。 */
  oppReady: boolean | null;
  onLeave: () => void;
}) {
  const loaded = progress.myLoaded + progress.oppLoaded;
  const total = progress.myTotal + progress.oppTotal;
  const missing = progress.myMissing + progress.oppMissing;
  const pct = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
  const two = players.length === 2;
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
      <div className="mx-auto mt-6 max-w-md">
        <div className="text-center tabular-nums">
          <span className="fg-font text-2xl font-black text-white sm:text-3xl">{loaded}</span>
          <span className="fg-font mx-1 text-lg font-black text-white/75">/</span>
          <span className="fg-font text-2xl font-black text-white/85 sm:text-3xl">
            {total > 0 ? total : "…"}
          </span>
          {total > 0 ? (
            <span className="ml-2 text-sm font-bold text-white/60">欠け {missing}</span>
          ) : null}
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full rounded-full bg-gradient-to-r from-red-500 via-amber-400 to-emerald-400 transition-[width] duration-200"
            style={{ width: `${pct}%` }}
          />
        </div>
        <div className="mt-2 flex items-center justify-center gap-4 text-sm font-bold tabular-nums text-white/85">
          <span>
            自分{" "}
            {progress.myLoaded}
            <span className="text-white/60">/</span>
            {progress.myTotal > 0 ? progress.myTotal : "…"}
            {progress.myMissing > 0 ? <span className="text-white/60"> (欠け {progress.myMissing})</span> : null}
          </span>
          <span>
            相手{" "}
            {progress.oppKnown ? (
              <>
                {progress.oppLoaded}
                <span className="text-white/60">/</span>
                {progress.oppTotal > 0 ? progress.oppTotal : "…"}
                {progress.oppMissing > 0 ? <span className="text-white/60"> (欠け {progress.oppMissing})</span> : null}
              </>
            ) : (
              "?"
            )}
          </span>
        </div>
      </div>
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
