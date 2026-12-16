// ゲームハブB班 (2026-11-26): 遊び心の演出に使う純粋関数。
// UI側 (CraftBits.tsx) とプローブの両方から使う。副作用・乱数なし。
// countUpValue は有限時間のイージング値 (常駐ループではない)。

/** easeOutCubic イージング付きカウントアップ値。elapsed/duration は ms。 */
export function countUpValue(elapsedMs: number, durationMs: number, from: number, to: number): number {
  if (!Number.isFinite(elapsedMs) || !Number.isFinite(durationMs) || durationMs <= 0) return to;
  const t = Math.min(1, Math.max(0, elapsedMs / durationMs));
  const eased = 1 - Math.pow(1 - t, 3);
  return from + (to - from) * eased;
}

/** カウントアップの途中の表示値 (整数に丸める)。 */
export function countUpDisplay(elapsedMs: number, durationMs: number, from: number, to: number): number {
  return Math.round(countUpValue(elapsedMs, durationMs, from, to));
}

const CONFETTI_COLORS = ["#facc15", "#fb7185", "#60a5fa", "#4ade80", "#c084fc", "#fb923c", "#2dd4bf"];

export type ConfettiPiece = {
  left: number; // % (0..100)
  delayMs: number;
  durationMs: number;
  color: string;
  size: number; // px
  rotate: number; // deg
  round: boolean;
};

/** 決定的な紙吹雪の配置。index だけから決まるので SSR/再描画でブレない。 */
export function confettiPieces(count: number): ConfettiPiece[] {
  const n = Math.max(0, Math.min(40, Math.floor(count)));
  return Array.from({ length: n }, (_, i) => {
    const h = (v: number) => {
      const x = Math.sin(i * 127.1 + v * 311.7) * 43758.5453;
      return x - Math.floor(x);
    };
    return {
      left: Math.round(h(1) * 1000) / 10,
      delayMs: Math.round(h(2) * 350),
      durationMs: 1200 + Math.round(h(3) * 900),
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      size: 6 + Math.round(h(4) * 7),
      rotate: Math.round(h(5) * 360),
      round: h(6) > 0.6,
    };
  });
}

/** 低いほど良い記録 (タイム系) の新記録判定。best=null は初記録 = 新記録。 */
export function isNewBestLower(value: number, best: number | null | undefined): boolean {
  if (!Number.isFinite(value) || value <= 0) return false;
  return best === null || best === undefined || value < best;
}

/** 高いほど良い記録 (スコア系) の新記録判定。best=null は初記録 = 新記録。 */
export function isNewBestHigher(value: number, best: number | null | undefined): boolean {
  if (!Number.isFinite(value) || value <= 0) return false;
  return best === null || best === undefined || value > best;
}

function fmtBestTime(sec: number): string {
  return sec >= 60 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}` : `${sec}秒`;
}

/**
 * ハブのタイルにチラ見せするベスト記録。
 * records は gameStats の stats.records (key -> number)。
 * 記録が無ければ null (その場合は従来の「n戦 m勝」だけを表示)。
 */
export function bestPeekLabel(gameId: string, records: Record<string, number>): string | null {
  const v = (key: string) => (typeof records[key] === "number" && Number.isFinite(records[key]) ? records[key] : undefined);
  switch (gameId) {
    case "game2048": {
      const s = v("game2048:score");
      return s !== undefined ? `ベスト ${s}` : null;
    }
    case "breakout": {
      const s = v("breakout:score");
      return s !== undefined ? `ベスト ${s}` : null;
    }
    case "sudoku": {
      // 難易度ごとにベストが別なので、いちばん難しい難易度のベストを見せる。
      for (const d of ["hard", "normal", "easy"] as const) {
        const s = v(`sudoku:${d}:time`);
        if (s !== undefined) return `${({ easy: "かんたん", normal: "ふつう", hard: "むずかしい" })[d]} ${fmtBestTime(s)}`;
      }
      return null;
    }
    case "snake": {
      const s = v("snake:score");
      return s !== undefined ? `ベスト ${s}` : null;
    }
    case "tetris": {
      const s = v("tetris:score");
      return s !== undefined ? `ベスト ${s}` : null;
    }
    case "mario": {
      const s = v("mario:score");
      return s !== undefined ? `ベスト ${s}` : null;
    }
    case "clicker": {
      const s = v("clicker:total");
      return s !== undefined ? `累計 ${s} コイン` : null;
    }
    case "fighter": {
      const s = v("fighter:best_damage");
      return s !== undefined ? `最多与ダメ ${s}%` : null;
    }
    case "solitaire": {
      const s = v("solitaire:time");
      return s !== undefined ? `ベスト ${fmtBestTime(s)}` : null;
    }
    case "minesweeper": {
      // 3難易度あるので「一番速いベスト」を1つだけ見せる (かんたん→ふつう→むずかしいの順で優先)。
      for (const d of ["easy", "normal", "hard"] as const) {
        const s = v(`minesweeper:${d}`);
        if (s !== undefined) return `ベスト ${fmtBestTime(s)}`;
      }
      return null;
    }
    case "memory": {
      for (const d of ["easy", "normal", "hard"] as const) {
        const s = v(`memory:${d}:time`);
        if (s !== undefined) return `ベスト ${fmtBestTime(s)}`;
      }
      return null;
    }
    default:
      return null;
  }
}

/** ランキング0件のときの文言。 */
export function emptyLeaderboardCopy(gameLabel: string): { title: string; body: string } {
  return {
    title: "まだ誰も記録がありません",
    body: "",
  };
}
