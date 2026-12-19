// 大乱闘の選択画面（ルール→キャラ→ステージ／オンラインのロビー）の見た目。
// 入口タイトル (FighterTitleScreen) と地続きにする: 白地・黒文字・赤スラッシュ・
// 斜め (skew) のタイル。以前は game-shell の紫グラデーション＋丸ピルで、
// 入口から切り替わった瞬間に別物のUIに見えていた (2026-12-19 ユーザー指摘)。
// ローカル (FighterGame) とオンライン (FighterOnline) で同じCSSを共有する。
// 既存の Tailwind クラスを .fg-select 配下で上書きする方式なので、
// 画面の構造・判定・数値には触れない。
export const FIGHTER_SELECT_CSS = `
.fg-select {
  background:
    linear-gradient(108deg, transparent 0 90.5%, rgba(230,0,18,0.92) 90.5% 94%, #141414 94% 95.2%, transparent 95.2%),
    repeating-linear-gradient(108deg, transparent 0 46px, rgba(20,20,20,0.045) 46px 48px),
    #f4f4f6;
  color: #141414;
  border-radius: 16px;
  box-shadow: inset 0 0 0 1px rgba(20,20,20,0.18);
  animation: fg-select-in 0.32s cubic-bezier(0.16, 1.2, 0.3, 1) both;
}
.fg-select.fg-wrap-online { padding: 16px; }
@keyframes fg-select-in {
  from { opacity: 0; transform: translateX(28px); }
  to { opacity: 1; transform: translateX(0); }
}
/* 文字色: 暗背景前提の白文字を黒系へ */
.fg-select .text-white { color: #141414; }
.fg-select .text-white\\/90, .fg-select .text-white\\/85 { color: rgba(20,20,20,0.85); }
.fg-select .text-white\\/80, .fg-select .text-white\\/75 { color: rgba(20,20,20,0.72); }
.fg-select .text-white\\/60 { color: rgba(20,20,20,0.58); }
.fg-select .text-amber-200, .fg-select .text-amber-300 { color: #92400e; }
/* 暗い開始バーと色付きバッジの中は白文字のまま */
.fg-select .bg-slate-900\\/95 .text-white, .fg-select span.text-white[style] { color: #ffffff; }
.fg-select .bg-slate-900\\/95 .text-white\\/90, .fg-select .bg-slate-900\\/95 .text-white\\/75 { color: rgba(255,255,255,0.85); }
/* 面: 半透明白 → 薄グレー、白パネル＋赤の左帯 */
.fg-select .bg-white\\/10 { background-color: #e3e3e8; }
.fg-select .bg-white\\/5 { background-color: #ececf0; }
.fg-select .hover\\:bg-white\\/20:hover, .fg-select .hover\\:bg-white\\/10:hover { background-color: #d5d5dd; }
.fg-select .border-white\\/10, .fg-select .border-white\\/20 { border-color: rgba(20,20,20,0.16); }
.fg-select .ring-white\\/15, .fg-select .ring-white\\/20 { --tw-ring-color: rgba(20,20,20,0.22); }
.fg-select .game-chip {
  background: #ffffff; color: #141414;
  border: 1px solid rgba(20,20,20,0.16); border-left: 6px solid #e60012;
  border-radius: 10px;
}
.fg-select .game-btn-primary {
  background: linear-gradient(135deg, #f02a2a 0%, #c4000f 62%, #8f000b 100%);
  color: #ffffff; border-radius: 8px; transform: skewX(-8deg);
  box-shadow: 0 8px 20px rgba(196,0,15,0.35);
}
.fg-select .game-btn-primary:hover:not(:disabled) { transform: skewX(-8deg) translateY(-2px) scale(1.02); }
.fg-select .game-btn-primary:active:not(:disabled) { transform: skewX(-8deg) scale(0.97); }
.fg-select .game-btn-ghost {
  background: #ffffff; color: #141414;
  border: 2px solid #141414; border-radius: 8px; transform: skewX(-8deg);
}
.fg-select .game-btn-ghost:hover:not(:disabled) { background: #141414; color: #ffffff; transform: skewX(-8deg) translateY(-1px); }
/* 丸ピル → 斜めタイル (本家のメニュー形状)。選択中は赤地＋白枠＋黒縁 */
.fg-select button.rounded-full {
  border-radius: 6px; transform: skewX(-8deg); font-style: italic;
  transition: transform 0.14s cubic-bezier(0.2, 1.4, 0.3, 1), background-color 0.12s ease, color 0.12s ease;
}
.fg-select button.rounded-full:hover:not(:disabled) { transform: skewX(-8deg) translateX(3px); }
.fg-select button.rounded-full:active:not(:disabled) { transform: skewX(-8deg) scale(0.96); }
.fg-select button[aria-pressed="true"], .fg-select button[aria-current="step"] {
  background-color: #e60012 !important; color: #ffffff !important;
  box-shadow: inset 0 0 0 2px #ffffff, 0 0 0 2px #141414, 0 6px 14px rgba(196,0,15,0.35);
}
/* 見出しは斜体＋赤バー */
.fg-select .fg-font { font-style: italic; }
.fg-select h2, .fg-select .fg-select-heading { transform: skewX(-6deg); }
/* キャラ／ステージのセル: 白タイル、ホバーで浮いて赤縁 */
.fg-select button.rounded-xl {
  background-color: #ffffff; border: 2px solid rgba(20,20,20,0.14); border-radius: 10px;
  transition: transform 0.14s cubic-bezier(0.2, 1.4, 0.3, 1), border-color 0.12s ease, box-shadow 0.12s ease;
}
.fg-select button.rounded-xl:hover:not(:disabled) {
  border-color: #e60012; transform: translateY(-3px);
  box-shadow: 0 10px 20px rgba(20,20,20,0.18);
}
.fg-select button:focus-visible { outline: 3px solid #141414; outline-offset: 2px; }
/* 入力欄・セレクト */
.fg-select input, .fg-select select, .fg-select textarea {
  background-color: #ffffff; color: #141414;
  border: 1px solid rgba(20,20,20,0.25); border-radius: 8px;
}
.fg-select input:focus, .fg-select select:focus, .fg-select textarea:focus {
  outline: 2px solid #e60012; outline-offset: 1px;
}
/* VS画面: 紫をやめて黒地＋赤スラッシュ (本家の暗転) */
.fg-vs {
  background:
    linear-gradient(108deg, transparent 0 62%, rgba(230,0,18,0.85) 62% 70%, #000000 70% 71.5%, transparent 71.5%),
    repeating-linear-gradient(108deg, transparent 0 46px, rgba(255,255,255,0.05) 46px 48px),
    #101014;
}
@media (prefers-reduced-motion: reduce) {
  .fg-select { animation: none; }
  .fg-select button.rounded-full, .fg-select button.rounded-xl { transition: none; }
}
`;
