// リズムゲームの黄色いキーポイントノーツ (金ノーツ) の適用ロジック。
// データ本体 (全曲分・約200KB) は rhythmKeyPoints.ts にあり、サーバー
// (src/app/api/rhythm-chart/route.ts) だけが読む。クライアントは曲選択後に
// 対象曲の分だけを API から受け取り (rhythmChartData.ts)、ここへ渡す。
// このファイルに全曲データを import しないこと (初期バンドルに戻るため)。
import type { RhythmChart, RhythmDifficulty, RhythmNote, RhythmSong } from "./rhythmCharts";
import { difficultyShiftMs, parityShiftMs, sectionShiftMs } from "./rhythmCharts";

export interface RhythmKeyPoint {
  /** 譜面時刻 (ms)。 */
  timeMs: number;
  /** なんの音か (デバッグ・レポート用)。 */
  label: string;
}

/** キーポイントの時刻リスト (譜面時刻 ms、昇順)。無い曲は空配列。 */
export function keyPointTimes(
  song: RhythmSong,
  points: RhythmKeyPoint[] | undefined,
  difficulty?: RhythmDifficulty,
): number[] {
  const pts = points;
  if (!pts) return [];
  // 区間オフセット / パリティシフトがある曲は、譜面上のキーポイント時刻は
  // シフト後 (パリティはキーポイント時刻の属する16分ステップで決まる)。
  // 難易度を指定すれば難易度別オフセットも加える (譜面のノーツ時刻と一致
  // させるため)。省略時は従来通り (区間 + パリティのみ)。
  return pts.map((p) => p.timeMs + sectionShiftMs(song, p.timeMs) + parityShiftMs(song, p.timeMs) +
    (difficulty === undefined ? 0 : difficultyShiftMs(song, difficulty)));
}

/**
 * 譜面時刻にノーツがあるか調べる。キーポイント時刻は 16 分グリッド上の時刻
 * (startMs + step×16分、generateChart と同じ計算) なので、完全一致で探す。
 * 同時刻のノーツ (コード) が複数あれば、その時刻のノーツ番号をすべて返す。
 */
function keyNoteIndicesAt(notes: RhythmNote[], timeMs: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < notes.length; i++) {
    if (notes[i].time === timeMs) out.push(i);
  }
  return out;
}

/**
 * キーポイント時刻にタップノーツを追加できる空きレーンを探す。
 * 中央寄り (2,1,3,0,4) を優先する。条件: その時刻の前後 0.5 拍に
 * 同レーンのノーツが無く、ホールドにも掛かっていないこと。
 * (生成譜面はホールド終了から 0.5 拍は同レーンに置かない、と同じ基準。)
 */
function freeLaneFor(notes: RhythmNote[], timeMs: number, halfBeatMs: number): number {
  const order = [2, 1, 3, 0, 4];
  for (const lane of order) {
    let ok = true;
    for (const n of notes) {
      if (n.lane !== lane) continue;
      if (Math.abs(n.time - timeMs) <= halfBeatMs) {
        ok = false;
        break;
      }
      if (n.type === "hold" && n.time <= timeMs && timeMs <= (n.endTime ?? n.time)) {
        ok = false;
        break;
      }
    }
    if (ok) return lane;
  }
  return -1;
}

/**
 * 譜面にキーポイントを適用する。キーポイント時刻にノーツがあればそれを
 * 黄色ノーツにし、無ければタップノーツを追加する (totalJudgments も増やす)。
 * 追加したノーツも含め、黄色ノーツの番号を返す。
 * 追加が 0 件なら入力の譜面オブジェクトをそのまま返す (冪等)。
 */
export function applyKeyPoints(
  chart: RhythmChart,
  song: RhythmSong,
  points: RhythmKeyPoint[] | undefined,
): { chart: RhythmChart; keyIndices: Set<number> } {
  if (!points || points.length === 0) return { chart, keyIndices: new Set() };
  const beatMs = 60000 / song.bpm;
  const notes: RhythmNote[] = [...chart.notes];
  const keyIndices = new Set<number>();
  let injected = 0;
  for (const p of points) {
    // 区間オフセット / パリティシフト / 難易度別オフセットがある曲は、対象
    // ノーツが p.timeMs + シフトの位置にある (難易度は譜面のものを使う)。
    const shiftedTimeMs = p.timeMs + sectionShiftMs(song, p.timeMs) + parityShiftMs(song, p.timeMs) +
      difficultyShiftMs(song, chart.difficulty);
    const at = keyNoteIndicesAt(notes, shiftedTimeMs);
    if (at.length > 0) {
      for (const i of at) keyIndices.add(i);
      continue;
    }
    // ノーツが無いのでタップを追加する。置けるレーンが無ければ諦める。
    const lane = freeLaneFor(notes, shiftedTimeMs, beatMs * 0.5);
    if (lane < 0) continue;
    const note: RhythmNote = { time: shiftedTimeMs, lane, type: "tap" };
    let pos = notes.findIndex((n) => n.time > shiftedTimeMs);
    if (pos < 0) pos = notes.length;
    notes.splice(pos, 0, note);
    // 挿入位置より後の番号が 1 つずれるので補正する。
    const shifted = new Set<number>();
    for (const i of keyIndices) shifted.add(i >= pos ? i + 1 : i);
    shifted.add(pos);
    keyIndices.clear();
    for (const i of shifted) keyIndices.add(i);
    injected++;
  }
  if (injected === 0) return { chart, keyIndices };
  return {
    chart: { ...chart, notes, totalJudgments: chart.totalJudgments + injected },
    keyIndices,
  };
}

/**
 * 適用済み譜面から黄色ノーツの番号を調べる (startGame 用。注入はしない)。
 * applyKeyPoints と同じ照合ルールなので、同じ譜面なら同じ結果になる。
 */
export function findKeyNoteIndices(
  chart: RhythmChart,
  song: RhythmSong,
  points: RhythmKeyPoint[] | undefined,
): Set<number> {
  if (!points || points.length === 0) return new Set();
  const out = new Set<number>();
  for (const p of points) {
    const shiftedTimeMs = p.timeMs + sectionShiftMs(song, p.timeMs) + parityShiftMs(song, p.timeMs) +
      difficultyShiftMs(song, chart.difficulty);
    for (const i of keyNoteIndicesAt(chart.notes, shiftedTimeMs)) out.add(i);
  }
  return out;
}
