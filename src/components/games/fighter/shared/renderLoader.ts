// ファイターの公式レンダー画像ローダー (2026-12-17 共通化 第1段階)。
// public/fighter-renders/<file>.png.b64 (512px 透過 PNG を base64 化したテキスト。
// GitHub への push はバイナリを送れないためテキスト化してある)。初回描画時に
// fetch で読み、data URI にして Image に渡す。モジュールレベルの Map でキャッシュする。
// 画像がまだ無い・読めない間は従来のベクター描画にフォールバックする。
// 196K: レンダーはキャラ選択画面・ポートレート専用。試合中の drawCharacter は
// レンダーを使わず、フレーム絵が無ければベクター描画に進む。
// ファイル名は charId と同じ。ただしドンキーコングだけ dk.png.b64。
//
// 統合前はローカル側に「到着購読 + fetch priority」、オンライン側に
// 「失敗後30秒で再試行 + fetch 15秒上限」があり片方ずつ欠けていた。
// 共通化で両方を両モードに効かせた (キャッシュも共有され、モードを
// 行き来しても読み直しにならない)。
import type { CharacterId } from "@/lib/fighterCharacters";

function renderFileName(charId: CharacterId): string {
  return charId === "donkeyKong" ? "dk" : charId;
}
export const RENDER_CACHE = new Map<string, HTMLImageElement>();
// 失敗を永久に覚えず、再試行可能時刻 (epoch ms) を持つ。一度の通信失敗で
// そのキャラのレンダーがセッション中ずっと出ない経路を防ぐ。
export const RENDER_FAILED = new Map<string, number>();
// レンダー到着の購読。選択セル (cachedOnly) は fetch を開始しないため、
// 後から届いた絵を描き直す合図が要る。同じキャラの肖像だけ描き直す。
const RENDER_LISTENERS = new Map<string, Set<() => void>>();
export function subscribeFighterRender(charId: CharacterId, fn: () => void): () => void {
  let set = RENDER_LISTENERS.get(charId);
  if (!set) { set = new Set(); RENDER_LISTENERS.set(charId, set); }
  set.add(fn);
  return () => { set.delete(fn); };
}
function notifyRenderListeners(charId: CharacterId): void {
  const set = RENDER_LISTENERS.get(charId);
  if (set) for (const fn of set) fn();
}
// fetch に上限時間を付ける。応答が止まると pending のまま二度と再試行
// されず絵が出ない経路があったため。
export function fetchWithTimeout(url: string, timeoutMs: number, priority?: "high" | "low"): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  const init: RequestInit & { priority?: string } = { signal: ctrl.signal };
  if (priority) init.priority = priority;
  return fetch(url, init).finally(() => clearTimeout(t));
}
export function loadFighterRender(charId: CharacterId, priority?: "high" | "low"): HTMLImageElement | null {
  if (typeof window === "undefined") return null;
  // 失敗後 30 秒は再試行しない (毎スナップショット fetch しない)。
  const retryAt = RENDER_FAILED.get(charId);
  if (retryAt != null) {
    if (Date.now() < retryAt) return null;
    RENDER_FAILED.delete(charId);
  }
  const hit = RENDER_CACHE.get(charId);
  if (hit) return hit;
  const img = new Image();
  img.onload = () => notifyRenderListeners(charId);
  img.onerror = () => { RENDER_FAILED.set(charId, Date.now() + 30000); RENDER_CACHE.delete(charId); notifyRenderListeners(charId); };
  RENDER_CACHE.set(charId, img);
  fetchWithTimeout(`/fighter-renders/${renderFileName(charId)}.png.b64`, 15000, priority)
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error("render not found"))))
    .then((b64) => { img.src = `data:image/png;base64,${b64.trim()}`; img.decode?.().catch(() => {}); })
    .catch(() => { RENDER_FAILED.set(charId, Date.now() + 30000); RENDER_CACHE.delete(charId); notifyRenderListeners(charId); });
  return img;
}
// 読めた画像だけ返す。読み込み中・失敗時は null (ベクター描画へ)。
export function getFighterRender(charId: CharacterId): HTMLImageElement | null {
  const img = loadFighterRender(charId);
  if (!img || !img.complete || img.naturalWidth === 0) return null;
  return img;
}
// P0-G: キャッシュにある画像だけ返す (fetch は開始しない)。ロビーの
// 選択セルはこれで「読み込み済みのものだけ表示」にする。
export function getCachedFighterRender(charId: CharacterId): HTMLImageElement | null {
  const img = RENDER_CACHE.get(charId);
  if (!img || !img.complete || img.naturalWidth === 0) return null;
  return img;
}
