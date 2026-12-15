// 画面共有のキャプチャ取得。映像＋システム音声を要求し、音声が取れない
// 環境（ブラウザ非対応・共有対象に音声が無い等）では映像のみにフォールバックする。
// ユーザーが共有ダイアログをキャンセルした場合は再試行しない（再プロンプトを出さない）.

export interface ScreenCapture {
  /** 取得したストリーム（映像＋取れれば音声）。 */
  stream: MediaStream;
  videoTrack: MediaStreamTrack;
  /** システム音声トラック。取れなかった場合は null（映像のみの共有になる）。 */
  audioTrack: MediaStreamTrack | null;
}

// 2026-12-15 連続スイープ 0541 #22: 画面共有も 720p30 上限。
// 従来は制約なしで 4K 画面がメッシュ全ピアへそのまま送られていた。
const SCREEN_VIDEO_CONSTRAINTS: MediaTrackConstraints = {
  width: { ideal: 1280, max: 1280 },
  height: { ideal: 720, max: 720 },
  frameRate: { ideal: 30, max: 30 },
};

export async function captureScreen(): Promise<ScreenCapture> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: SCREEN_VIDEO_CONSTRAINTS, audio: true });
  } catch (e: any) {
    // キャンセルはそのまま失敗として返す（再プロンプトしない）。
    if (e?.name === "NotAllowedError" || e?.name === "AbortError") throw e;
    // 2026-12-07 blitz I班 #19: 音声付き要求の失敗を無条件で映像のみ再試行
    // すると、共有元が他アプリに掴まれている（NotReadableError）・画面が無い
    // （NotFoundError）場合も新しいピッカーが開き、ユーザーは画面を2回
    // 選ばされたうえ2回とも失敗する。再試行するのは音声の要求自体が通らない
    // エラー（NotSupportedError／OverconstrainedError）だけに絞る。
    // それ以外は即失敗にする（呼び出し側は catch で握りつぶしてトーストを出す）。
    if (e?.name !== "NotSupportedError" && e?.name !== "OverconstrainedError") throw e;
    // 音声キャプチャに非対応のブラウザ等では映像のみで再試行する。
    stream = await navigator.mediaDevices.getDisplayMedia({ video: SCREEN_VIDEO_CONSTRAINTS });
  }
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error("screen capture has no video track");
  }
  return { stream, videoTrack, audioTrack: stream.getAudioTracks()[0] ?? null };
}

// ---------------------------------------------------------------------------
// ゲーム画面共有（チケット cmwvfwz7l, 2026-11-25 班C）
// 通話中に同じタブで動いているゲームの画面を、OS の画面選択ダイアログ
// (getDisplayMedia) なしで共有する。ゲームは canvas 描画のため、ゲーム
// canvas を canvas.captureStream(30) で直接取る。
// 音声は付けられない：captureStream は映像トラックしか出さず、ゲーム音声は
// WebAudio / <audio> 経由で canvas とは別系統のため、ここでは映像のみ。
// （ゲーム音声を混ぜるには AudioContext.createMediaStreamDestination で
// ゲーム音を拾う別経路が必要で、各ゲームの音声実装に依存するため今回は対象外）
// ---------------------------------------------------------------------------

/** ゲーム画面の候補として認める最小の表示サイズ。 */
export const MIN_GAME_CANVAS_WIDTH = 240;
export const MIN_GAME_CANVAS_HEIGHT = 135;

/** ゲーム画面ではあり得ない小物 canvas を data-testid で除外する。 */
const EXCLUDED_TESTID_SUBSTRINGS = ["minimap"];

export interface GameCapture {
  /** ゲーム canvas の captureStream(30)（映像のみ）。 */
  stream: MediaStream;
  videoTrack: MediaStreamTrack;
  /** 共有元の canvas（離脱検出＝共有の自動停止に使う）。 */
  canvas: HTMLCanvasElement;
}

function canvasRect(canvas: HTMLCanvasElement): { width: number; height: number } | null {
  try {
    const r = canvas.getBoundingClientRect();
    if (typeof r?.width !== "number" || typeof r?.height !== "number") return null;
    return { width: r.width, height: r.height };
  } catch {
    return null;
  }
}

/** 共有候補として見えている canvas か。非表示・極小・除外対象は false。 */
export function isShareableGameCanvas(canvas: HTMLCanvasElement): boolean {
  try {
    if (canvas.getAttribute("data-game-canvas") === "false") return false;
    const testId = canvas.getAttribute("data-testid") || "";
    if (EXCLUDED_TESTID_SUBSTRINGS.some((s) => testId.includes(s))) return false;
    const style = canvas.style;
    if (style && (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse")) return false;
    const rect = canvasRect(canvas);
    if (!rect) return false;
    return rect.width >= MIN_GAME_CANVAS_WIDTH && rect.height >= MIN_GAME_CANVAS_HEIGHT;
  } catch {
    return false;
  }
}

function canvasArea(canvas: HTMLCanvasElement): number {
  const rect = canvasRect(canvas);
  return rect ? rect.width * rect.height : 0;
}

/**
 * 画面内のゲーム canvas を探す。優先順位：
 *  1. `canvas[data-game-canvas]`（明示指定。将来ゲーム側が付ける想定。
 *     現時点で付けているゲームは無く、2. のヒューリスティックが実働する）
 *  2. 可視 canvas の中で表示面積が最大のもの。
 *     - スマブラ：3D背景の glCanvas とメイン canvas が同じ面積で重なるが、
 *       メイン canvas が DOM で後（手前）のため同面積は後勝ちでメインを選ぶ。
 *     - Fortnite：three.js の WebGLRenderer.domElement（マウント直下に
 *       append された唯一の大きい canvas）が選ばれる。ミニマップ
 *       （160x160・data-testid="fortnite-minimap"）はサイズと除外指定の
 *       両方で落ちる。
 *     - Mario / リズム：それぞれ唯一の大きい canvas が選ばれる。
 *     - 顔アイコン等の小さい canvas は最小サイズで落ちる。
 * 見つからなければ null（呼び出し側は getDisplayMedia にフォールバックする）。
 */
export function findGameCanvas(doc: Document = document): HTMLCanvasElement | null {
  const pickBest = (list: ArrayLike<HTMLCanvasElement>): HTMLCanvasElement | null => {
    let best: HTMLCanvasElement | null = null;
    let bestArea = 0;
    for (let i = 0; i < list.length; i++) {
      const canvas = list[i];
      if (!isShareableGameCanvas(canvas)) continue;
      const area = canvasArea(canvas);
      // 面積が 1% 以内の差なら同格とみなし、DOM で後のもの（手前の描画）を選ぶ。
      if (!best || area > bestArea * 1.01 || area >= bestArea * 0.99) {
        best = canvas;
        bestArea = area;
      }
    }
    return best;
  };
  try {
    const explicit = doc.querySelectorAll("canvas[data-game-canvas]");
    const fromExplicit = pickBest(explicit as unknown as ArrayLike<HTMLCanvasElement>);
    if (fromExplicit) return fromExplicit;
    return pickBest(doc.querySelectorAll("canvas"));
  } catch {
    return null;
  }
}

/**
 * ゲーム canvas から映像のみの MediaStream を取る。canvas が無い・
 * captureStream 非対応（古いブラウザ）の場合は null を返す。
 * 呼び出し側は null の場合、既存の captureScreen()（ピッカー）に
 * フォールバックすること。
 * 注意：WebGL canvas は preserveDrawingBuffer:false だと captureStream が
 * 黒画面になるブラウザがある。Fortnite の WebGLRenderer は
 * preserveDrawingBuffer 未指定のため、実機で黒くなる場合はそちらの修正
 * （FortniteGame.tsx 側）が別途必要。本関数の範囲では検出できない。
 */
export function captureGameCanvas(frameRate = 30): GameCapture | null {
  let canvas: HTMLCanvasElement | null = null;
  try {
    canvas = findGameCanvas();
  } catch {
    return null;
  }
  if (!canvas) return null;
  try {
    if (typeof canvas.captureStream !== "function") return null;
    const stream = canvas.captureStream(Math.min(frameRate, 30));
    const videoTrack = stream.getVideoTracks()[0];
    // ゲーム canvas 自体が 720p 超でも送信は 720p30 に抑える (#22)。
    if (videoTrack) {
      void videoTrack.applyConstraints(SCREEN_VIDEO_CONSTRAINTS).catch(() => {});
    }
    if (!videoTrack) {
      stream.getTracks().forEach((t) => t.stop());
      return null;
    }
    return { stream, videoTrack, canvas };
  } catch {
    return null;
  }
}
