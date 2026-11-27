// リズム対戦の相手盤面 (ミニボード)。
// 相手の進行 (timeMs + 判定数) だけをサーバー経由で受け取り、譜面
// (generateChart で両クライアントが同じものを持つ) をローカルで描く。
// 自分の盤面と同じく applyKeyPoints を適用するため、注入された金ノーツも出る。
// 進行の更新は約 200ms 間隔・ベストエフォートのため、更新と更新の間は
// 壁時計で相手の時刻を推定して 60fps で滑らかに進める (遅れても
// 盤面がカクつかない。多少のずれは許容する設計)。
// 相手のノーツは「叩いたかどうか」がわからないため、判定ラインを
// 過ぎたら (+160ms で) 消える。ミス数は数字 (MISS / 精度) で見せる。
"use client";
import { useEffect, useRef } from "react";
import {
  APPROACH_MS,
  LANE_COLORS,
  generateChart,
  rhythmSongById,
  type RhythmChart,
  type RhythmDifficulty,
} from "@/lib/rhythmCharts";
import { applyKeyPoints } from "@/lib/rhythmKeyPoints";

const MINI_W = 150;
const MINI_H = 168;
const MINI_LANE_W = MINI_W / 5;
const MINI_JUDGE_Y = 144;
const MINI_TOP_Y = 4;

function hexToRgba(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

export interface RhythmOpponentBoardProps {
  /** 対戦中の曲 */
  songId: string;
  /** 対戦中の難易度 */
  difficulty: RhythmDifficulty;
  /** 相手の最新の判定時刻 (ms)。更新されるたびに推定の起点になる */
  opponentTimeMs: number;
  /** 相手がプレイ中か (false の間は盤面を止める) */
  running: boolean;
}

/** 相手盤面の推定ずれ (秒)。親が「遅れている」表示を出すときに使う。
 * 盤面コンポーネントとは別に、親が最終更新時刻を持っている場合は
 * そちらを使うこと。 */
export function RhythmOpponentBoard({
  songId,
  difficulty,
  opponentTimeMs,
  running,
}: RhythmOpponentBoardProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const chartRef = useRef<RhythmChart | null>(null);
  /** 金ノーツ (キーポイント) の譜面番号。applyKeyPoints が返すもの。
   * 自分の盤面 (RhythmGame.tsx) と同じ金色 (#fbbf24) で描く。 */
  const keyIndicesRef = useRef<Set<number>>(new Set());
  const lastRef = useRef<{ timeMs: number; at: number }>({ timeMs: 0, at: 0 });
  const runningRef = useRef(running);
  runningRef.current = running;

  // 曲・難易度が決まったら譜面を作る (両クライアントで同じ譜面)。
  // 自分の盤面と同じ applyKeyPoints を適用し、注入された金ノーツも出す。
  useEffect(() => {
    const song = rhythmSongById(songId);
    if (!song) {
      chartRef.current = null;
      keyIndicesRef.current = new Set();
    } else {
      const { chart, keyIndices } = applyKeyPoints(generateChart(song, difficulty), song);
      chartRef.current = chart;
      keyIndicesRef.current = keyIndices;
    }
    lastRef.current = { timeMs: 0, at: performance.now() };
  }, [songId, difficulty]);

  // 相手の進行が届いたら推定の起点を更新する。
  useEffect(() => {
    lastRef.current = { timeMs: opponentTimeMs, at: performance.now() };
  }, [opponentTimeMs]);

  // 描画ループ (推定時刻で 60fps)。
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const canvas = canvasRef.current;
      const chart = chartRef.current;
      if (canvas && chart) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          const last = lastRef.current;
          // 更新と更新の間は壁時計で進める。止まっている (running=false)
          // 間は推定を進めない (相手がポーズ中は盤面も止まる)。
          const est = runningRef.current
            ? last.timeMs + (performance.now() - last.at)
            : last.timeMs;
          const approach = APPROACH_MS[chart.difficulty];
          ctx.fillStyle = "#0b0b18";
          ctx.fillRect(0, 0, MINI_W, MINI_H);
          for (let l = 0; l < 5; l++) {
            ctx.fillStyle = l % 2 === 0 ? "#12122a" : "#0e0e20";
            ctx.fillRect(l * MINI_LANE_W, 0, MINI_LANE_W, MINI_H);
          }
          for (let i = 0; i < chart.notes.length; i++) {
            const n = chart.notes[i];
            // 金ノーツ (キーポイント) は金色で描く (自分の盤面と同じ色)。
            const isKey = keyIndicesRef.current.has(i);
            // 判定ラインを過ぎて 160ms 以上経ったノーツは消す
            // (叩いたかミスしたかはわからないため、過ぎたら消えるだけ)。
            if (est > n.time + 160) continue;
            const x = n.lane * MINI_LANE_W;
            const y = Math.min(
              MINI_JUDGE_Y,
              MINI_JUDGE_Y - ((n.time - est) / approach) * (MINI_JUDGE_Y - MINI_TOP_Y),
            );
            if (y < -12 || y > MINI_H + 12) continue;
            if (n.type === "tap") {
              ctx.fillStyle = isKey ? "#fbbf24" : LANE_COLORS[n.lane];
              ctx.fillRect(x + 2, y - 4, MINI_LANE_W - 4, 8);
              if (isKey) {
                // 金色の枠 + 中央のダイヤ (キーポイントの目印。自分の盤面と同じ)。
                ctx.strokeStyle = "#fde68a";
                ctx.lineWidth = 2;
                ctx.strokeRect(x + 2, y - 4, MINI_LANE_W - 4, 8);
                const cx = x + MINI_LANE_W / 2;
                ctx.beginPath();
                ctx.moveTo(cx, y - 3);
                ctx.lineTo(cx + 3, y);
                ctx.lineTo(cx, y + 3);
                ctx.lineTo(cx - 3, y);
                ctx.closePath();
                ctx.fillStyle = "#fffbeb";
                ctx.fill();
              }
            } else {
              const endY =
                MINI_JUDGE_Y -
                (((n.endTime ?? n.time) - est) / approach) * (MINI_JUDGE_Y - MINI_TOP_Y);
              const top = Math.max(MINI_TOP_Y, Math.min(y, endY));
              const bot = Math.min(MINI_H, Math.max(y, endY));
              if (bot > top) {
                ctx.fillStyle = hexToRgba(LANE_COLORS[n.lane], 0.45);
                ctx.fillRect(x + 5, top, MINI_LANE_W - 10, bot - top);
              }
              if (endY >= MINI_TOP_Y - 10 && endY <= MINI_H + 10) {
                ctx.fillStyle = LANE_COLORS[n.lane];
                ctx.fillRect(x + 2, endY - 3, MINI_LANE_W - 4, 6);
              }
              if (y >= -12 && y <= MINI_H + 12) {
                // 頭 (まだ叩いていない場合。キーポイントは金色)。
                ctx.fillStyle = isKey ? "#fbbf24" : LANE_COLORS[n.lane];
                ctx.fillRect(x + 2, y - 4, MINI_LANE_W - 4, 8);
                if (isKey) {
                  ctx.strokeStyle = "#fde68a";
                  ctx.lineWidth = 2;
                  ctx.strokeRect(x + 2, y - 4, MINI_LANE_W - 4, 8);
                }
              }
            }
          }
          ctx.fillStyle = "rgba(255,255,255,0.9)";
          ctx.fillRect(0, MINI_JUDGE_Y - 1, MINI_W, 2);
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <canvas
      ref={canvasRef}
      width={MINI_W}
      height={MINI_H}
      className="block w-full rounded-xl border border-app bg-[#0b0b18]"
      aria-label="相手の盤面"
    />
  );
}
