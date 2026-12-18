// フォートナイトのジャムトラック（N-33／N-44・2026-12-18 0502、N-45・2026-12-18 1502）。
// 本家には Jam Track 種別があり、エモートホイールの Jam Tracks タブや
// ロッカーで再生できる。xcord には種別自体が無かったため、まず
// レジストリ（曲目・価格・期限・音源の有無）を置く。
//
// 実音源が無い曲はシンセで捏造しない（Deck The Wall 保留と同じ方針）。
// 音源は /music の仕組みから取得する（2026-12-18 ユーザー指示
// 「ジャムトラックはみゅーじっくからしゅとくして」）：musicAsin に
// iTunes の曲 ID（"itunes-<trackId>"）を持たせ、サーバー
// （/api/games/fortnite-jamtrack）が /music の取得済み音源
// （UserTrack）を引く。無ければ曲追加と同じ経路（iTunes メタデータ＋
// 公式音源の長さ照合）で取得して UserTrack に保存し、以降は全員が
// その音源を参照する（二重保持しない・音質は取得時のまま）。
// musicAsin も audioUrl も無い曲（Deck The Wall）は購入不可のまま。

/** ジャムトラック1曲。未確認項目は null（推測で埋めない）。 */
export interface JamTrackDef {
  id: string;
  /** 曲名（公式名）。 */
  name: string;
  /** アーティスト名。未確認は null。 */
  artist: string | null;
  /** Vコイン価格。未発表は null。購入は Vコイン（ゲーム内獲得のみ）。 */
  price: number | null;
  /** ショップ掲載の開始日（JST 暦日）。プレゼント報酬等は null。 */
  shopFrom: string | null;
  /** ショップ掲載の終了日（JST 暦日、この日まで）。無期限・未確認は null。 */
  shopUntil: string | null;
  /** 実音源の URL（静的ファイルがある場合のみ）。通常は null。 */
  audioUrl: string | null;
  /**
   * /music から取得するための iTunes 曲 ID（"itunes-<trackId>"）。
   * iTunes に無い曲（Fortnite オリジナル等）は null で購入不可。
   */
  musicAsin: string | null;
  /** 入手経路の補足（プレゼント報酬など）。なければ null。 */
  note: string | null;
}

/**
 * 登録済みジャムトラック。
 * - Naughty List／Milk N Cookies：2026-12-17 ショップ投入、各500
 *   V-Bucks、12月24日まで（hubnite／locker.gg のショップ集計。
 *   Epic 公式の価格発表は未確認）。
 * - ACELERADA：2026-12-18 のショップ集計複数で掲載確定（500
 *   V-Bucks、sma$her & MXZI）。正確な掲載終了日と Epic 公式の価格
 *   発表は未確認のため shopUntil は null（推測で埋めない）。
 * - Deck The Wall：Winterfest プレゼント報酬（fortniteWinterfest.ts
 *   index 13、held）。価格・期限はショップ品ではないため null。
 */
export const JAM_TRACKS: readonly JamTrackDef[] = [
  {
    id: "naughty-list",
    name: "Naughty List",
    artist: "Bigger Story Music",
    price: 500,
    shopFrom: "2026-12-17",
    shopUntil: "2026-12-24",
    audioUrl: null,
    musicAsin: "itunes-1848001723",
    note: null,
  },
  {
    id: "milk-n-cookies",
    name: "Milk N Cookies",
    artist: "Coi Leray ft. Lucky Daye",
    price: 500,
    shopFrom: "2026-12-17",
    shopUntil: "2026-12-24",
    audioUrl: null,
    musicAsin: "itunes-6828155289",
    note: null,
  },
  {
    id: "acelerada",
    name: "ACELERADA",
    artist: "sma$her & MXZI",
    price: 500,
    shopFrom: "2026-12-18",
    shopUntil: null,
    audioUrl: null,
    musicAsin: "itunes-1869782491",
    note: null,
  },
  {
    id: "deck-the-wall",
    name: "Deck The Wall",
    artist: null,
    price: null,
    shopFrom: null,
    shopUntil: null,
    audioUrl: null,
    musicAsin: null,
    note: "Winterfest プレゼント報酬",
  },
];

/** id からジャムトラックを引く。無ければ undefined。 */
export function getJamTrackById(
  id: string | null | undefined,
): JamTrackDef | undefined {
  if (typeof id !== "string" || id.length === 0) return undefined;
  return JAM_TRACKS.find((t) => t.id === id);
}

/** JST 暦日（YYYY-MM-DD）。 */
function jstDateKey(date: Date): string {
  const jst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  const y = jst.getUTCFullYear();
  const m = String(jst.getUTCMonth() + 1).padStart(2, "0");
  const d = String(jst.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * その日にショップへ並ぶジャムトラック（掲載期間内のみ）。
 * プレゼント報酬（shopFrom が null）はショップに出ない。
 */
export function getJamTrackShopItems(date: Date = new Date()): JamTrackDef[] {
  const today = jstDateKey(date);
  return JAM_TRACKS.filter(
    (t) =>
      t.shopFrom !== null &&
      today >= t.shopFrom &&
      (t.shopUntil === null || today <= t.shopUntil),
  ).map((t) => ({ ...t }));
}

/**
 * 今買えるか。価格が確定していて、音源の取得経路（静的 audioUrl か
 * /music の musicAsin）がある曲だけ true。取得経路が無い曲を
 * 売らないための関門（N-44）。実際の音源取得は購入・試聴時に
 * サーバーが行い、失敗したら Vコインは引かれない。
 */
export function isJamTrackPurchasable(track: JamTrackDef): boolean {
  return track.price !== null && (track.audioUrl !== null || track.musicAsin !== null);
}

// ---- 所持（ローカル保存。他のコスメと同じ方式） ----

const OWNED_STORAGE_KEY = "xcord:fortnite:jamtracks";

function readOwnedIds(): string[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(OWNED_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string");
  } catch {
    return [];
  }
}

/** ジャムトラックを所持しているか。 */
export function isJamTrackOwned(id: string): boolean {
  return readOwnedIds().includes(id);
}

/** 所持済みのジャムトラック id 一覧。 */
export function getOwnedJamTrackIds(): string[] {
  return readOwnedIds().filter((id) => getJamTrackById(id) !== undefined);
}

/** ジャムトラックを解放する（購入・報酬付与時）。既所持なら false。 */
export function unlockJamTrack(id: string): boolean {
  if (!getJamTrackById(id)) return false;
  const owned = readOwnedIds();
  if (owned.includes(id)) return false;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(OWNED_STORAGE_KEY, JSON.stringify([...owned, id]));
    }
  } catch {
    // 保存失敗時は無視（他コスメと同じ）。
  }
  return true;
}
