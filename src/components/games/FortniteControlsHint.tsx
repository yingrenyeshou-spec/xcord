// 操作方法ヒント（純粋な表示部品）。Team A 2026-11-26。
// FortniteGame.tsx への組み込みはコーディネーターが行う（統合パッチ参照）。
// このコンポーネントはタイマーやキー処理を持たない。表示するかどうか
// （visible）と再表示ハンドラ（onShowHint）は props で受け取る。
// 従来の常時表示（FortniteGame.tsx の controlsText 直描き・11px・
// rgba(255,255,255,0.75)・背景なし）からの置き換え用。
// 仕様：
// - visible のとき：操作方法の全文を表示する。見出し＋背景付きで読める。
// - visible でないとき：ロビーでのみ左上に小さな「？」ボタンを出し、
//   押すと onShowHint（再表示）を呼ぶ。試合中は「？」ボタンを出さない
//   （A-17 (1)。従来は試合中も左上に残っていた）。
// - Hキーがヒント再表示に使える場合（hKeyAvailable）は見出しに
//   「Hキーで再表示」と出し、使えない場合（既定配置では H は
//   回復キー）は「「？」ボタンで再表示」と出す。Hキーは再表示のみで
//   トグルではない（FortniteGame.tsx の onKeyDown は [] 依存のため）。
"use client";
import type { CSSProperties } from "react";

interface FortniteControlsHintProps {
  /** 表示するか（呼び出し側が resolveControlsHintVisible 等で決める）。 */
  visible: boolean;
  /** controlsText() の文字列（設定のキー配置を反映した操作方法文言）。 */
  text: string;
  /** ロビー表示か（E-04 以前はロビーで「？」ボタンを出さなかったが、現在は
   * ロビーでも閉じる／再表示できる。呼び出し側の区別用に残す）。 */
  inLobby: boolean;
  /** Hキーがヒント切替に使える場合 true（既定配置では H は回復キーのため false）。 */
  hKeyAvailable: boolean;
  /** 「？」ボタン押下時の再表示ハンドラ。 */
  onShowHint: () => void;
  /** ヒントを閉じるときのハンドラ（E-04：折りたたみ式にするため追加。未指定なら閉じるボタンは出さない）。 */
  onHideHint?: () => void;
}

const BOX_STYLE: CSSProperties = {
  position: "absolute",
  left: 12,
  top: 10,
  zIndex: 6,
  maxWidth: "min(340px, calc(100vw - 24px))",
  padding: "10px 12px",
  borderRadius: 10,
  background: "rgba(0,0,0,0.65)",
  border: "1px solid rgba(255,255,255,0.25)",
  color: "#fff",
  fontSize: 13,
  lineHeight: 1.7,
};

export default function FortniteControlsHint({
  visible,
  text,
  inLobby,
  hKeyAvailable,
  onShowHint,
  onHideHint,
}: FortniteControlsHintProps) {
  if (!visible) {
    // A-17 (1)：「？」ボタンはロビーのみに出す。試合中は出さない。
    // 従来は試合中も左上に 44px の「？」ボタンがずっと残っていた。
    if (!inLobby) return null;
    // ヒントが消えている間は「？」ボタンを出す（E-04：ロビーでも再表示
    // できるようにした。従来はロビーで null を返し再表示手段がなかった）。
    // 「？」ボタンは 44px（タップ目標。従来 36px）。
    return (
      <button
        type="button"
        data-testid="fortnite-controls-hint-show"
        onClick={onShowHint}
        aria-label="操作方法を表示"
        style={{
          position: "absolute",
          left: 12,
          top: 10,
          zIndex: 6,
          width: 44,
          height: 44,
          borderRadius: 999,
          border: "1px solid rgba(255,255,255,0.5)",
          background: "rgba(0,0,0,0.65)",
          color: "#fff",
          fontSize: 18,
          fontWeight: 800,
          cursor: "pointer",
          // HUD コンテナは pointerEvents: "none" のため、ボタンだけ auto にする。
          // （統合時 2026-11-26：HUD 内でもクリックできるようにする）
          pointerEvents: "auto",
        }}
      >
        ？
      </button>
    );
  }
  return (
    <div
      data-testid="fortnite-controls-hint"
      // 表示専用のテキストのため常に pointerEvents: "none"。
      // ロビーでも "auto" にすると左上のロビーUI（モード選択など）の
      // クリックを箱が奪ってしまう（Team A 2026-11-26 追記修正）。
      // 「？」ボタンは別要素のためクリックはそちらで受ける。
      // 閉じるボタンだけ pointerEvents: "auto"（E-04）。
      style={{ ...BOX_STYLE, pointerEvents: "none" }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 2 }}>
        <div style={{ fontSize: 14, fontWeight: 800 }}>
          操作方法
          {hKeyAvailable ? "（Hキーで再表示）" : "（「？」ボタンで再表示）"}
        </div>
        {onHideHint ? (
          <button
            type="button"
            data-testid="fortnite-controls-hint-hide"
            onClick={onHideHint}
            aria-label="操作方法を閉じる"
            style={{
              flexShrink: 0,
              width: 32,
              height: 32,
              borderRadius: 999,
              border: "1px solid rgba(255,255,255,0.5)",
              background: "transparent",
              color: "#fff",
              fontSize: 14,
              fontWeight: 800,
              cursor: "pointer",
              pointerEvents: "auto",
            }}
          >
            ✕
          </button>
        ) : null}
      </div>
      {text}
    </div>
  );
}
