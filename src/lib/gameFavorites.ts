// お気に入りゲーム (2026-12-15 ユーザー要望「お気に入りゲーム上に表示できるように」)。
// 保存先は既存のゲーム進行サーバー保存 (GameProgress) の game="favorite-games"。
// アカウントごとにサーバー保存されるので端末を変えても残る。migration 不要。
// 未ログイン (/games は合言葉なしで開ける) のときだけ端末内 localStorage に保存する。

export const FAVORITE_GAMES_KEY = "favorite-games";
const LOCAL_KEY = "xcord.games.favorites.v1";

/** 保存データ (unknown) から有効なゲームIDだけを順序付きで取り出す。重複・未知IDは落とす。 */
export function parseFavoriteIds(data: unknown, validIds: readonly string[]): string[] {
  const raw =
    data && typeof data === "object" && Array.isArray((data as { ids?: unknown }).ids)
      ? ((data as { ids: unknown[] }).ids as unknown[])
      : Array.isArray(data)
        ? data
        : [];
  const valid = new Set(validIds);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string" || !valid.has(v) || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

/** お気に入りを付け外しする。付けたときは末尾 (お気に入り内の最後) に入る。 */
export function toggleFavoriteId(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}

/** お気に入り内で1つ上 (dir=-1) / 下 (dir=1) へ動かす。端ではそのまま。 */
export function moveFavoriteId(ids: readonly string[], id: string, dir: -1 | 1): string[] {
  const i = ids.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return [...ids];
  const out = [...ids];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** 一覧の並び: お気に入り (保存順) が上、残りは元の順。 */
export function sortByFavorites<T extends { id: string }>(games: readonly T[], favoriteIds: readonly string[]): T[] {
  const rank = new Map(favoriteIds.map((id, i) => [id, i]));
  return [...games].sort((a, b) => {
    const ra = rank.get(a.id);
    const rb = rank.get(b.id);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return 0; // Array.prototype.sort は安定ソートなので元の順が保たれる
  });
}

export type FavoriteSource = "server" | "local";
export type FavoriteLoad = { ids: string[]; source: FavoriteSource } | null; // null = 取得失敗 (上書き保存しない)

function readLocal(validIds: readonly string[]): string[] {
  try {
    const raw = window.localStorage.getItem(LOCAL_KEY);
    return raw ? parseFavoriteIds(JSON.parse(raw), validIds) : [];
  } catch {
    return [];
  }
}

/** サーバーから読む。未ログイン (401) のときだけ端末内保存を読む。通信失敗時は null。 */
export async function loadFavoriteGames(validIds: readonly string[]): Promise<FavoriteLoad> {
  try {
    const res = await fetch(`/api/account/progress?game=${FAVORITE_GAMES_KEY}`);
    if (res.status === 401) return { ids: readLocal(validIds), source: "local" };
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as { data?: unknown } | null;
    return { ids: parseFavoriteIds(json?.data ?? null, validIds), source: "server" };
  } catch {
    return null;
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingIds: string[] | null = null;

function putFavoriteGames(ids: string[], retry: boolean): void {
  void fetch(`/api/account/progress?game=${FAVORITE_GAMES_KEY}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: { ids } }),
    keepalive: true,
  })
    .then((res) => {
      // 保存APIは10回/分。429 のときは窓が空く頃に1回だけ再送する
      // (その間に新しい変更があればそちらの保存が優先される)。
      if (res.status === 429 && retry && pendingIds === null) {
        pendingIds = ids;
        saveTimer = setTimeout(() => {
          saveTimer = null;
          const next = pendingIds;
          pendingIds = null;
          if (next) putFavoriteGames(next, false);
        }, 11_000);
      }
    })
    .catch(() => {
      // 通信失敗時は次回変更時にまとめて送られる。画面は止めない。
    });
}

/** 保存する。サーバー保存は600msデバウンスでまとめる (☆連打でレート制限に当たらない)。 */
export function saveFavoriteGames(ids: readonly string[], source: FavoriteSource): void {
  if (source === "local") {
    try {
      window.localStorage.setItem(LOCAL_KEY, JSON.stringify({ ids: [...ids] }));
    } catch {
      // プライベートモード等で書けなくても画面は止めない。
    }
    return;
  }
  pendingIds = [...ids];
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const next = pendingIds;
    pendingIds = null;
    if (next) putFavoriteGames(next, true);
  }, 600);
}
