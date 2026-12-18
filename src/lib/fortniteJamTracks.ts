// フォートナイトのジャムトラック（N-33／N-44・2026-12-18 0502、N-45・2026-12-18 1502）。
// 本家には Jam Track 種別があり、エモートホイールの Jam Tracks タブや
// ロッカーで再生できる。xcord には種別自体が無かったため、まず
// レジストリ（曲目・価格・期限・音源の有無）を置く。
//
// 実音源が無い曲はシンセで捏造しない（Deck The Wall 保留と同じ方針）。
// audioUrl が null の間は購入不可で、ショップには枠だけ出す。
// 実音源を確保したら audioUrl を入れるだけで購入可能に切り替わる
// （購入・所持・再生の配線はそのとき N-33 として実装する）。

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
  /** 実音源の URL。未確保は null（この間は購入不可）。 */
  audioUrl: string | null;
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
 * 今買えるか。価格が確定していて、実音源がある曲だけ true。
 * 音源が無い曲を売らないための関門（N-44）。
 */
export function isJamTrackPurchasable(track: JamTrackDef): boolean {
  return track.price !== null && track.audioUrl !== null;
}
