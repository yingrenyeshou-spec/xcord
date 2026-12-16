"use client";
// ファイターの入口 (タイトル → モード選択)。
// 本家スマブラSPの入口に寄せる: 白地に壁画ファイター + 大きなロゴ +
// 赤いスラッシュのタイトル画面 (PRESS START) → 斜めタイルのメニュー
// (大乱闘が最大タイル)。説明文は置かず、見た目と動きと音で伝える。
// - 音は既存シンセ (fighterSounds) の cursor / confirm / back のみ。
// - 開いた瞬間の描画は CSS だけ (ロゴ・スラッシュ・エンブレム)。
//   キャラ絵は段階読み込み (FighterKeyVisual) で届いた順に滑り込む。
// - PRESS START はセッション初回だけ。対戦から戻ってきたら直接メニュー。
// - キーボード: 矢印でカーソル、Enter で決定、Esc で戻る。
import { useCallback, useEffect, useRef, useState } from "react";
import {
  FighterMural,
  FighterSmashEmblem,
  FighterTileChar,
  FIGHTER_PREFETCH_CHARS,
  FIGHTER_TITLE_KEY_CHARS,
  prefetchFighterRendersIdle,
} from "./FighterKeyVisual";
import { Maximize, Minimize } from "lucide-react";
import { playFighterSfx } from "../../lib/fighterSounds";
import { toggleFullscreenFrom } from "@/lib/useFullscreen";

export type FighterTitleMode = "local" | "online" | "training";

type FighterTitleScreenProps = {
  onSelect: (mode: FighterTitleMode) => void;
  onBack: () => void;
};

// PRESS START を出したか (SPA セッション内のみ。リロードで再びタイトルから)。
let titleSplashSeen = false;

const MODES: {
  mode: FighterTitleMode;
  title: string;
  en: string;
  sub: string;
  charId: string;
  tile: string;
}[] = [
  {
    mode: "local",
    title: "大乱闘",
    en: "SMASH",
    sub: "CPU・みんなで乱闘",
    charId: "mario",
    tile: "ft-tile-local",
  },
  {
    mode: "online",
    title: "オンライン",
    en: "ONLINE",
    sub: "コード対戦・クイックプレイ",
    charId: "pikachu",
    tile: "ft-tile-online",
  },
  {
    mode: "training",
    title: "トレーニング",
    en: "TRAINING",
    sub: "ひとりで練習",
    charId: "kirby",
    tile: "ft-tile-training",
  },
];

function Logo({ small = false }: { small?: boolean }) {
  return (
    <span className="inline-flex items-center gap-3 leading-none sm:gap-4">
      <span className={`ft-logo-emblem shrink-0 ${small ? "h-10 w-10" : "h-14 w-14 sm:h-24 sm:w-24"}`} aria-hidden="true">
        <FighterSmashEmblem size={96} color="#141414" opacity={1} />
      </span>
      <span className="inline-flex flex-col items-start">
        <span
          className={`font-black tracking-[0.5em] text-neutral-500 ${small ? "text-[9px]" : "text-[11px] sm:text-[13px]"}`}
          aria-hidden="true"
        >
          SUPER SMASH BATTLE
        </span>
        <span
          className={`ft-logo font-black italic text-neutral-900 ${small ? "text-[28px]" : "text-[clamp(2.5rem,12.5vw,3.75rem)] sm:text-8xl"}`}
        >
          スマッシュ<span className="text-red-600">対戦</span>
        </span>
        <span className="relative block w-full" aria-hidden="true">
          <span className={`ft-logo-bar block bg-red-600 ${small ? "mt-1 h-[3px] w-full" : "mt-2 h-2 w-full sm:h-2.5"}`} />
          <span className={`ft-logo-bar absolute right-0 top-full block bg-neutral-900 ${small ? "mt-[2px] h-[2px] w-2/5" : "mt-1 h-1 w-2/5"}`} />
        </span>
      </span>
    </span>
  );
}

function FooterPrompt({ label, action, onClick }: { label: string; action: string; onClick?: () => void }) {
  const inner = (
    <>
      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-neutral-900 text-[11px] font-black text-white">
        {label}
      </span>
      <span className="text-sm font-bold text-neutral-800">{action}</span>
    </>
  );
  if (!onClick) return <span className="inline-flex items-center gap-1.5">{inner}</span>;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="inline-flex items-center gap-1.5 rounded-full px-1 py-0.5 transition-transform hover:-translate-x-0.5 active:scale-95"
    >
      {inner}
    </button>
  );
}

export default function FighterTitleScreen({ onSelect, onBack }: FighterTitleScreenProps) {
  const [phase, setPhase] = useState<"splash" | "menu">(() => (titleSplashSeen ? "menu" : "splash"));
  const [cursor, setCursor] = useState(0);
  const [pressed, setPressed] = useState<FighterTitleMode | null>(null);
  // 全画面ボタン。対象は GamesHub の外枠なので、モードを選んで
  // キャラセレクトへ進んでも全画面のままになる。
  const rootRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fsSupported, setFsSupported] = useState(true);
  useEffect(() => {
    setFsSupported(typeof document !== "undefined" && typeof document.documentElement.requestFullscreen === "function");
    const onChange = () => setIsFullscreen(document.fullscreenElement != null);
    onChange();
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const selectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // キャラセレクトの顔がすぐ出るよう、滞在中アイドル時に先読み (最大8人・1人ずつ)。
  useEffect(() => prefetchFighterRendersIdle(FIGHTER_PREFETCH_CHARS), []);

  useEffect(
    () => () => {
      if (selectTimer.current) clearTimeout(selectTimer.current);
    },
    [],
  );

  const start = useCallback(() => {
    titleSplashSeen = true;
    playFighterSfx("confirm");
    setPhase("menu");
  }, []);

  const back = useCallback(() => {
    playFighterSfx("back");
    onBack();
  }, [onBack]);

  const select = useCallback(
    (mode: FighterTitleMode) => {
      if (pressed) return;
      playFighterSfx("confirm");
      setPressed(mode);
      // 決定のフラッシュを一瞬見せてから遷移 (本家の決定演出。本体は即ロード開始)。
      selectTimer.current = setTimeout(() => onSelect(mode), 150);
    },
    [onSelect, pressed],
  );

  const moveCursor = useCallback((index: number) => {
    setCursor((prev) => {
      if (prev !== index) playFighterSfx("cursor");
      return index;
    });
  }, []);

  // キーボード操作 (本家: 方向キーでカーソル、A決定、B戻る)。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Alt+Enter は全画面専用 (スタート/決定として拾わない)。
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "Escape") {
        e.preventDefault();
        back();
        return;
      }
      if (phase === "splash") {
        if (e.key === "Enter" || e.key === " " || e.key.startsWith("Arrow")) {
          e.preventDefault();
          start();
        }
        return;
      }
      const target = e.target as HTMLElement | null;
      const onButton = target?.tagName === "BUTTON";
      if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        e.preventDefault();
        moveCursor((cursor + 1) % MODES.length);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        moveCursor((cursor + MODES.length - 1) % MODES.length);
      } else if ((e.key === "Enter" || e.key === " ") && !onButton) {
        e.preventDefault();
        select(MODES[cursor].mode);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, cursor, start, back, moveCursor, select]);

  return (
    <div ref={rootRef} className="ft-root relative overflow-hidden rounded-2xl bg-[#f4f4f6] text-neutral-900 ring-1 ring-black/15">
      <style>{FT_CSS}</style>

      {phase === "splash" ? (
        <div
          role="button"
          tabIndex={0}
          aria-label="スマッシュ対戦 スタート"
          onClick={start}
          className="relative flex min-h-[540px] cursor-pointer flex-col outline-none sm:min-h-[580px]"
        >
          {/* 背景: 斜めスラッシュ + エンブレム透かし (CSS のみ・即描画) */}
          <span className="ft-bg-lines" aria-hidden="true" />
          <span className="ft-slash ft-slash-red" aria-hidden="true" />
          <span className="ft-slash ft-slash-white" aria-hidden="true" />
          <span className="ft-slash ft-slash-black" aria-hidden="true" />
          <span className="ft-emblem-spin pointer-events-none absolute -right-10 top-6 opacity-[0.07]" aria-hidden="true">
            <FighterSmashEmblem size={300} color="#111111" opacity={1} />
          </span>

          <div className="relative z-10 flex flex-col items-center px-4 pt-8 sm:pt-12">
            <span className="ft-logo-in">
              <Logo />
            </span>
          </div>

          {/* 壁画: ファイターが横一列。ゆっくり横流れ (transform のみ) */}
          <div className="relative z-10 mt-2 flex flex-1 flex-col justify-end overflow-hidden px-2 pb-4">
            <span className="ft-ground-shadow" aria-hidden="true" />
            <div className="ft-mural-pan relative mx-auto w-full max-w-4xl">
              <FighterMural chars={FIGHTER_TITLE_KEY_CHARS} />
            </div>
            <span className="ft-ground" aria-hidden="true" />
          </div>

          <div className="relative z-10 flex items-center justify-center gap-4 pb-4 pt-1">
            <span className="ft-press-bar" aria-hidden="true" />
            <span className="ft-press text-2xl font-black italic tracking-[0.34em] text-neutral-900 sm:text-[28px]">
              PRESS START
            </span>
            <span className="ft-press-bar" aria-hidden="true" />
          </div>
          <div className="relative z-10 flex items-center justify-between border-t-[3px] border-neutral-900 bg-white/80 px-4 py-2.5">
            <FooterPrompt label="B" action="もどる" onClick={back} />
            {fsSupported && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); toggleFullscreenFrom(rootRef.current); }}
                aria-label={isFullscreen ? "全画面を終了" : "全画面表示"}
                aria-pressed={isFullscreen}
                title={isFullscreen ? "全画面を終了 (F / Alt+Enter)" : "全画面 (F / Alt+Enter)"}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-neutral-900 px-3 py-1.5 text-sm font-bold text-white hover:bg-neutral-700 active:scale-95"
              >
                {isFullscreen ? <Minimize size={14} /> : <Maximize size={14} />}
                {isFullscreen ? "全画面終了" : "全画面"}
              </button>
            )}
            <FooterPrompt label="A" action="スタート" />
          </div>
        </div>
      ) : (
        <div className="ft-menu-in relative flex min-h-[540px] flex-col sm:min-h-[580px]">
          <span className="ft-bg-lines" aria-hidden="true" />
          <span className="ft-slash ft-slash-menu" aria-hidden="true" />
          <span className="pointer-events-none absolute -right-12 -top-8 opacity-[0.06]" aria-hidden="true">
            <FighterSmashEmblem size={260} color="#111111" opacity={1} />
          </span>

          <div className="relative z-10 flex items-end justify-between px-4 pt-5 sm:px-6">
            <Logo small />
          </div>

          <div className={`relative z-10 grid flex-1 grid-cols-1 gap-3 px-4 py-5 sm:grid-cols-5 sm:grid-rows-2 sm:px-6 ${pressed ? "ft-menu-pressed" : ""}`}>
            {MODES.map((m, i) => {
              const active = cursor === i;
              return (
                <button
                  key={m.mode}
                  type="button"
                  onClick={() => select(m.mode)}
                  onMouseEnter={() => moveCursor(i)}
                  onFocus={() => setCursor(i)}
                  aria-label={`${m.title} ${m.sub}`}
                  className={`ft-tile ${m.tile} ${i === 0 ? "sm:col-span-3 sm:row-span-2 min-h-[220px] sm:min-h-0" : "sm:col-span-2 min-h-[120px] sm:min-h-0"} ${active ? "ft-tile-active" : ""} ${pressed === m.mode ? "ft-tile-pressed" : ""}`}
                  style={{ animationDelay: `${i * 90}ms` }}
                >
                  <span className="ft-tile-inner">
                    <span className="ft-tile-emblem" aria-hidden="true">
                      <FighterSmashEmblem size={150} color="#ffffff" opacity={1} />
                    </span>
                    <FighterTileChar charId={m.charId} />
                    <span className="ft-tile-cursor" aria-hidden="true" />
                    <span className="relative z-10 block text-left">
                      <span className="mb-1 flex items-center gap-2 text-[11px] font-black tracking-[0.42em] text-white/85 sm:text-xs" aria-hidden="true">
                        <span className="inline-block h-[3px] w-6 -skew-x-[24deg] bg-white/85" />
                        {m.en}
                      </span>
                      <span
                        className={`block font-black italic leading-[0.98] text-white ${i === 0 ? "text-6xl sm:text-7xl" : "text-4xl sm:text-5xl"}`}
                        style={{ textShadow: "0 4px 0 rgba(0,0,0,0.28)" }}
                      >
                        {m.title}
                      </span>
                    </span>
                    <span className="ft-tile-shine" aria-hidden="true" />
                    <span className="ft-tile-flash" aria-hidden="true" />
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative z-10 flex items-center justify-between border-t-[3px] border-neutral-900 bg-white/80 px-4 py-2.5">
            <FooterPrompt label="B" action="もどる" onClick={back} />
            {fsSupported && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); toggleFullscreenFrom(rootRef.current); }}
                aria-label={isFullscreen ? "全画面を終了" : "全画面表示"}
                aria-pressed={isFullscreen}
                title={isFullscreen ? "全画面を終了 (F / Alt+Enter)" : "全画面 (F / Alt+Enter)"}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-neutral-900 px-3 py-1.5 text-sm font-bold text-white hover:bg-neutral-700 active:scale-95"
              >
                {isFullscreen ? <Minimize size={14} /> : <Maximize size={14} />}
                {isFullscreen ? "全画面終了" : "全画面"}
              </button>
            )}
            <FooterPrompt label="A" action="けってい" />
          </div>
        </div>
      )}
    </div>
  );
}

// 入口専用 CSS (globals.css は触らない)。transform / opacity のみ動かす。
const FT_CSS = `
[data-xcord-fullscreen-host]:fullscreen .ft-root { min-height: calc(100vh - 96px); min-height: calc(100dvh - 96px); display: flex; flex-direction: column; }
[data-xcord-fullscreen-host]:fullscreen .ft-root > div { flex: 1; }
.ft-root { font-family: "Arial Black", "Hiragino Kaku Gothic ProN", "Hiragino Sans", "Noto Sans JP", "Yu Gothic", sans-serif; }
.ft-logo { letter-spacing: -0.03em; transform: skewX(-7deg); text-shadow: 0 5px 0 rgba(0,0,0,0.10); }
.ft-logo-emblem svg { width: 100%; height: 100%; display: block; }
.ft-bg-lines { position: absolute; inset: 0; pointer-events: none; opacity: 0.5;
  background: repeating-linear-gradient(108deg, transparent 0 46px, rgba(20,20,20,0.045) 46px 48px); }
.ft-emblem-spin { animation: ft-emblem-spin 70s linear infinite; }
@keyframes ft-emblem-spin { to { transform: rotate(360deg); } }
.ft-menu-in { animation: ft-menu-in 0.3s ease-out both; }
@keyframes ft-menu-in { from { opacity: 0; } to { opacity: 1; } }
.ft-logo-bar { transform: skewX(-24deg); }
.ft-logo-in { animation: ft-logo-slam 0.45s cubic-bezier(0.16, 1.4, 0.3, 1) both; }
@keyframes ft-logo-slam {
  from { opacity: 0; transform: scale(1.85) translateY(-14px); }
  55% { opacity: 1; transform: scale(0.95) translateY(2px); }
  75% { transform: scale(1.02); }
  to { opacity: 1; transform: scale(1); }
}
.ft-slash { position: absolute; pointer-events: none; }
.ft-slash-red {
  top: -18%; right: -6%; width: 48%; height: 150%;
  background: linear-gradient(180deg, #e60012, #b8000e);
  transform: rotate(18deg); opacity: 0.92;
  animation: ft-slash-in 0.4s cubic-bezier(0.16, 1, 0.3, 1) both;
}
.ft-slash-white {
  top: -18%; right: calc(-6% + 48%); width: 10px; height: 150%;
  background: #ffffff; transform: rotate(18deg);
  animation: ft-slash-in 0.4s 0.04s cubic-bezier(0.16, 1, 0.3, 1) both;
}
.ft-slash-black {
  top: -18%; right: calc(-6% + 48% + 10px); width: 16px; height: 150%;
  background: #141414; transform: rotate(18deg);
  animation: ft-slash-in 0.4s 0.08s cubic-bezier(0.16, 1, 0.3, 1) both;
}
.ft-slash-menu {
  top: -30%; right: -10%; width: 34%; height: 160%;
  background: linear-gradient(180deg, rgba(230,0,18,0.10), rgba(230,0,18,0.03));
  transform: rotate(18deg);
}
@keyframes ft-slash-in {
  from { transform: rotate(18deg) translateX(120px); opacity: 0; }
  to { transform: rotate(18deg) translateX(0); opacity: 0.92; }
}
.ft-mural-pan { animation: ft-mural-pan 26s ease-in-out infinite alternate; will-change: transform; }
@keyframes ft-mural-pan {
  from { transform: translateX(-14px); }
  to { transform: translateX(14px); }
}
.ft-mural-char { animation: ft-char-in 0.5s cubic-bezier(0.16, 1.3, 0.3, 1) both; }
.ft-mural-char { transform-origin: 50% 100%; }
@keyframes ft-char-in {
  from { opacity: 0; transform: translateY(64px) scale(0.94); }
  70% { opacity: 1; transform: translateY(-4px) scale(1.01); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
.ft-ground {
  position: absolute; left: 2%; right: 2%; bottom: 4px; height: 12px;
  background: linear-gradient(90deg, #141414 0 72%, #e60012 72% 100%);
  transform: skewX(-32deg); opacity: 0.95;
}
.ft-ground-shadow {
  position: absolute; left: 8%; right: 8%; bottom: 10px; height: 44px; pointer-events: none;
  background: radial-gradient(50% 100% at 50% 100%, rgba(0,0,0,0.30), transparent 70%);
}
.ft-press { animation: ft-press-blink 1.15s steps(1) infinite; text-shadow: 0 3px 0 rgba(0,0,0,0.10); }
.ft-press-bar { width: 44px; height: 6px; background: #e60012; transform: skewX(-32deg); animation: ft-press-blink 1.15s steps(1) infinite; }
@keyframes ft-press-blink {
  0%, 62% { opacity: 1; }
  63%, 100% { opacity: 0.1; }
}
.ft-tile {
  position: relative; padding: 0; border: 0; background: transparent; cursor: pointer;
  transform: skewX(-8deg); text-align: left;
  animation: ft-tile-in 0.42s cubic-bezier(0.16, 1.35, 0.3, 1) both;
  transition: transform 0.16s cubic-bezier(0.2, 1.4, 0.3, 1), opacity 0.15s ease;
  outline: none;
}
@keyframes ft-tile-in {
  from { opacity: 0; transform: skewX(-8deg) translateX(-84px); }
  to { opacity: 1; transform: skewX(-8deg) translateX(0); }
}
.ft-tile-inner {
  position: relative; display: flex; align-items: flex-end; height: 100%; width: 100%;
  overflow: hidden; border-radius: 10px; padding: 18px 22px 18px 40px;
  box-shadow: inset 0 0 0 3px rgba(255,255,255,0.0), 0 8px 20px rgba(0,0,0,0.18);
  transition: box-shadow 0.14s ease, filter 0.14s ease;
}
.ft-tile-inner > * { transform: skewX(8deg); }
.ft-tile-local .ft-tile-inner { background: linear-gradient(135deg, #f02a2a 0%, #c4000f 62%, #8f000b 100%); }
.ft-tile-online .ft-tile-inner { background: linear-gradient(135deg, #1f7ae0 0%, #0b4fa8 62%, #073a7d 100%); }
.ft-tile-training .ft-tile-inner { background: linear-gradient(135deg, #f5a400 0%, #e07b00 62%, #b85c00 100%); }
.ft-tile:not(.ft-tile-active) .ft-tile-inner { filter: brightness(0.84) saturate(0.82); }
.ft-tile-active { transform: skewX(-8deg) translateX(10px) scale(1.02); z-index: 2; }
.ft-tile-emblem { position: absolute; left: -34px; bottom: -44px; opacity: 0.15; pointer-events: none; }
.ft-tile-cursor {
  position: absolute; left: 10px; top: 50%; z-index: 20; pointer-events: none;
  border-left: 16px solid #ffffff; border-top: 10px solid transparent; border-bottom: 10px solid transparent;
  filter: drop-shadow(0 2px 0 rgba(0,0,0,0.35));
  opacity: 0; transform: skewX(8deg) translate(-14px, -50%) !important;
  transition: opacity 0.12s ease, transform 0.16s cubic-bezier(0.2, 1.6, 0.3, 1);
}
.ft-tile-active .ft-tile-cursor { opacity: 1; transform: skewX(8deg) translate(0, -50%) !important; }
.ft-tile-char { transition: transform 0.18s cubic-bezier(0.2, 1.4, 0.3, 1); }
.ft-tile-active .ft-tile-char { transform: skewX(8deg) translateX(-8px) scale(1.045); }
.ft-tile-flash { position: absolute; inset: 0; background: #ffffff; opacity: 0; pointer-events: none; }
.ft-tile-pressed .ft-tile-flash { animation: ft-tile-flash 0.16s ease-out both; }
@keyframes ft-tile-flash { from { opacity: 0.85; } to { opacity: 0; } }
.ft-menu-pressed .ft-tile:not(.ft-tile-pressed) { opacity: 0.45; }
.ft-tile-active .ft-tile-inner {
  box-shadow: inset 0 0 0 4px #ffffff, 0 14px 28px rgba(0,0,0,0.28);
  filter: brightness(1.07);
}
.ft-tile:focus-visible .ft-tile-inner { box-shadow: inset 0 0 0 4px #111111, 0 14px 28px rgba(0,0,0,0.28); }
.ft-tile:active { transform: skewX(-8deg) scale(0.985); }
.ft-tile-pressed { transform: skewX(-8deg) translateX(10px) scale(1.035); z-index: 3; }
.ft-tile-pressed .ft-tile-inner { filter: brightness(1.3); }
.ft-tile-shine {
  position: absolute; top: -20%; bottom: -20%; left: -30%; width: 34%;
  background: linear-gradient(100deg, transparent, rgba(255,255,255,0.45), transparent);
  transform: skewX(8deg) translateX(-160%) !important; pointer-events: none;
}
.ft-tile-active .ft-tile-shine { transition: transform 0.45s ease; transform: skewX(8deg) translateX(420%) !important; }
@media (max-width: 640px) {
  /* 狭い画面ではスラッシュを細くし、ロゴの赤文字に重ねない */
  .ft-slash-red { width: 24%; right: -14%; }
  .ft-slash-white { right: calc(-14% + 24%); }
  .ft-slash-black { right: calc(-14% + 24% + 10px); }
}
@media (prefers-reduced-motion: reduce) {
  .ft-logo-in, .ft-slash-red, .ft-slash-white, .ft-slash-black, .ft-mural-pan, .ft-mural-char, .ft-tile, .ft-press, .ft-press-bar, .ft-emblem-spin, .ft-menu-in, .ft-tile-pressed .ft-tile-flash { animation: none; }
  .ft-tile, .ft-tile-inner, .ft-tile-cursor, .ft-tile-char, .ft-tile-active .ft-tile-shine { transition: none; }
}
`;
