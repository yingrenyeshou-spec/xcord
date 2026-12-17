// /music の「探しやすさ」と「おすすめ」。
// お気に入り・再生履歴は localStorage にだけ保存する (サーバーには送らない)。
// リズムゲームのプレイは、リズムゲーム本体が既に保存しているベストスコア
// (xcord:rhythm:best:<songId>:<difficulty>) を読むだけ (書き込みなし)。
import {
  ALL_MUSIC_SONGS,
  getMusicArtist,
  getMusicSong,
  getMusicSongsByArtist,
  isMusicSongPlayable,
  playableMusicSongs,
  type MusicArtistId,
  type MusicSong,
} from "./musicLibrary";
import { getPlayLogStats, loadSkipCounts, type SkipCount } from "./musicPlayLog";

const FAVORITES_KEY = "xcord:music-favorites";
const HISTORY_KEY = "xcord:music-history";
/** 再生履歴は最大 200 曲まで (古いものから捨てる)。 */
const HISTORY_MAX_SONGS = 200;

export interface PlayHistoryEntry {
  /** 再生回数。 */
  count: number;
  /** 最後に再生した時刻 (ms)。 */
  lastPlayedAt: number;
}

export type PlayHistory = Record<string, PlayHistoryEntry>;

function readJson<T>(key: string, fallback: T): T {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 保存できなくても表示は続ける */
  }
}

// ---- お気に入り ----

/** お気に入りの曲 id 一覧 (保存順)。 */
export function loadFavorites(): string[] {
  const list = readJson<string[]>(FAVORITES_KEY, []);
  if (!Array.isArray(list)) return [];
  return list.filter((id) => typeof id === "string" && !!getMusicSong(id));
}

export function saveFavorites(ids: string[]): void {
  writeJson(FAVORITES_KEY, ids);
}

/** お気に入りの追加・解除。新しい一覧を返す。 */
export function toggleFavorite(ids: string[], songId: string): string[] {
  if (ids.includes(songId)) return ids.filter((id) => id !== songId);
  return [...ids, songId];
}

// ---- 再生履歴 (/music での再生) ----

export function loadPlayHistory(): PlayHistory {
  const h = readJson<PlayHistory>(HISTORY_KEY, {});
  if (!h || typeof h !== "object") return {};
  return h;
}

/** 1 再生を記録する。曲が変わったときだけ呼ぶこと (連打防止は呼び出し側)。
 * /music・ミニプレイヤー・アーティストページの 3 か所から呼ばれるため、
 * 同じ曲の 30 秒以内の重複記録はここで弾く (再生回数の二重カウント防止)。 */
const lastRecordedAt = new Map<string, number>();
export function recordMusicPlay(songId: string): void {
  const now = Date.now();
  const prevAt = lastRecordedAt.get(songId);
  if (prevAt !== undefined && now - prevAt < 30_000) return;
  lastRecordedAt.set(songId, now);
  const h = loadPlayHistory();
  const prev = h[songId];
  h[songId] = { count: (prev?.count ?? 0) + 1, lastPlayedAt: Date.now() };
  const entries = Object.entries(h).sort((a, b) => b[1].lastPlayedAt - a[1].lastPlayedAt);
  const trimmed: PlayHistory = {};
  for (const [id, e] of entries.slice(0, HISTORY_MAX_SONGS)) trimmed[id] = e;
  writeJson(HISTORY_KEY, trimmed);
}

// ---- 減衰付き再生回数・スキップ・スコア (おすすめ v2・ミックス用) ----

/** 減衰の半減期 (14 日)。再生回数は指数減衰で、古い再生ほど軽く見る。 */
export const DECAY_HALF_LIFE_MS = 14 * 24 * 60 * 60 * 1000;
/** スキップの有効期間 (30 日)。この期間内のスキップだけ減点・除外に使う。 */
export const SKIP_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** 直近 30 日でこの回数以上スキップされた曲はおすすめ・ミックスから外す。 */
export const SKIP_EXCLUDE_COUNT = 2;

/** 減衰付き再生回数: count * 0.5^((now - lastPlayedAt) / 14日)。
 * PlayHistory の形は変えない (マイグレーション不要)。 */
export function decayedPlayCount(entry: PlayHistoryEntry, now = Date.now()): number {
  if (!entry || entry.count <= 0) return 0;
  // 時計のずれで未来の時刻が入っていても 0 日前として扱う。
  const ageMs = Math.max(0, now - entry.lastPlayedAt);
  return entry.count * Math.pow(0.5, ageMs / DECAY_HALF_LIFE_MS);
}

/** 直近 30 日のスキップ回数 (期間外のスキップは 0 扱い)。 */
export function getRecentSkipCount(
  skips: Record<string, SkipCount>,
  songId: string,
  now = Date.now(),
): number {
  const s = skips[songId];
  if (!s || s.count <= 0) return 0;
  if (now - s.lastSkippedAt > SKIP_WINDOW_MS) return 0;
  return s.count;
}

/** 直近 30 日で 2 回以上スキップされた曲はおすすめ・ミックスから外す。 */
export function isSongSkipExcluded(
  skips: Record<string, SkipCount>,
  songId: string,
  now = Date.now(),
): boolean {
  return getRecentSkipCount(skips, songId, now) >= SKIP_EXCLUDE_COUNT;
}

/** 明るくキャッチーな曲 (ユーザーの好み：IVE「Looks Can Kill」・
 * H2H「ICONIC HEART」系統を優先)。人気の明るい曲は id で指定し、
 * それ以外は明るい系統のアーティスト + BPM 110 以上で判定する。 */
const BRIGHT_CATCHY_SONG_IDS = new Set([
  "ive-looks-can-kill",
  "h2h-iconic-heart",
  "magnetic",
  "aespa-supernova",
  "aespa-whiplash",
  "newjeans-how-sweet",
  "newjeans-super-shy",
  "twice-what-is-love",
  "twice-fancy",
  "ive-bang-bang",
  "lucky-girl-syndrome",
  "h2h-focus",
]);
const BRIGHT_CATCHY_ARTISTS: MusicArtistId[] = [
  "illit",
  "aespa",
  "h2h",
  "ive",
  "newjeans",
  "twice",
  "lessera",
  "yena",
  "tws",
  "a2o",
  "xg",
  "hana",
  "kiiikiii",
];
export function isBrightCatchy(song: MusicSong): boolean {
  if (BRIGHT_CATCHY_SONG_IDS.has(song.id)) return true;
  return BRIGHT_CATCHY_ARTISTS.includes(song.artist) && song.bpm >= 110;
}

/** BPM・キーの類似度 (0〜0.5)。BPM 差 10 以内なら +0.3、キーが同じなら +0.2。 */
export function similarTempoKeyScore(seed: MusicSong | undefined, song: MusicSong): number {
  if (!seed || seed.id === song.id) return 0;
  let score = 0;
  if (Math.abs(seed.bpm - song.bpm) <= 10) score += 0.3;
  if (seed.key && song.key && seed.key === song.key) score += 0.2;
  return score;
}

/** スコア計算の共通コンテキスト。 */
export interface SongScoreContext {
  history: PlayHistory;
  favoriteArtists: Set<MusicArtistId>;
  /** 類似度の基準曲 (最後に再生した曲)。 */
  seedSong: MusicSong | undefined;
  skips: Record<string, SkipCount>;
  now: number;
}

function loadScoreContext(now = Date.now()): SongScoreContext {
  const history = loadPlayHistory();
  const favorites = loadFavorites();
  const favoriteArtists = new Set<MusicArtistId>();
  for (const id of favorites) {
    const s = getMusicSong(id);
    if (s) favoriteArtists.add(s.artist);
  }
  // シード曲 = 最後に再生した曲。
  let seedSong: MusicSong | undefined;
  let latest = 0;
  for (const [id, e] of Object.entries(history)) {
    if (e.lastPlayedAt > latest) {
      const s = getMusicSong(id);
      if (s) {
        latest = e.lastPlayedAt;
        seedSong = s;
      }
    }
  }
  return { history, favoriteArtists, seedSong, skips: loadSkipCounts(), now };
}

/** 再設計書 §4.2 のスコア式。
 * score = 2.0*decayedPlayCount + 1.5*favArtist + 1.0*sameArtist(seed)
 *   + 0.8*sameAlbum(seed) + 0.5*similarTempoKey + 0.5*isNew
 *   + 0.8*brightCatchy - 1.0*skipped(直近30日・最大2回分) */
export function scoreSong(song: MusicSong, ctx: SongScoreContext): number {
  const entry = ctx.history[song.id];
  const decayed = entry ? decayedPlayCount(entry, ctx.now) : 0;
  const isNew = entry ? 0 : 0.5;
  const favArtist = ctx.favoriteArtists.has(song.artist) ? 1.5 : 0;
  const sameArtist =
    ctx.seedSong && ctx.seedSong.artist === song.artist ? 1.0 : 0;
  const sameAlbum =
    ctx.seedSong &&
    ctx.seedSong.artist === song.artist &&
    ctx.seedSong.album === song.album
      ? 0.8
      : 0;
  const tempoKey = similarTempoKeyScore(ctx.seedSong, song);
  const bright = isBrightCatchy(song) ? 0.8 : 0;
  const skipped = Math.min(getRecentSkipCount(ctx.skips, song.id, ctx.now), 2);
  return (
    2.0 * decayed +
    favArtist +
    sameArtist +
    sameAlbum +
    tempoKey +
    isNew +
    bright -
    1.0 * skipped
  );
}

/** 「今週の発見」用の発見スコア。§4.2 の好み・類似度はそのままに、
 * 再生回数の項を反転させる (未再生・低再生ほど高く、聴き込み済みは下げる)。 */
function discoveryScore(song: MusicSong, ctx: SongScoreContext): number {
  const entry = ctx.history[song.id];
  const decayed = entry ? decayedPlayCount(entry, ctx.now) : 0;
  const isNew = entry ? 0 : 0.5;
  const favArtist = ctx.favoriteArtists.has(song.artist) ? 1.5 : 0;
  const sameArtist =
    ctx.seedSong && ctx.seedSong.artist === song.artist ? 1.0 : 0;
  const sameAlbum =
    ctx.seedSong &&
    ctx.seedSong.artist === song.artist &&
    ctx.seedSong.album === song.album
      ? 0.8
      : 0;
  const tempoKey = similarTempoKeyScore(ctx.seedSong, song);
  const bright = isBrightCatchy(song) ? 0.8 : 0;
  const skipped = Math.min(getRecentSkipCount(ctx.skips, song.id, ctx.now), 2);
  return (
    favArtist +
    sameArtist +
    sameAlbum +
    tempoKey +
    isNew +
    bright -
    2.0 * decayed -
    1.0 * skipped
  );
}

/** ミックス名 (保存キーと UI で共通)。 */
export const WEEKLY_DISCOVERY_MIX_NAME = "今週の発見";
export const FAVORITES_MIX_NAME = "お気に入りミックス";

/** 「今週の発見」: 未再生・再生回数の少ない曲を中心に 30 曲。
 * 発見スコア順 + 1 アーティスト最大 2 件の多様性キャップ。
 * キャップで足りなければキャップ無しで補完する (必ず 30 件を狙う)。 */
export function buildWeeklyDiscoveryMix(count = 30): string[] {
  const ctx = loadScoreContext();
  const scored = playableMusicSongs()
    .filter((s) => !isSongSkipExcluded(ctx.skips, s.id, ctx.now))
    .map((s) => ({ song: s, score: discoveryScore(s, ctx) }))
    .sort((a, b) => b.score - a.score || a.song.id.localeCompare(b.song.id));
  const out: string[] = [];
  const used = new Set<string>();
  const artistCounts = new Map<MusicArtistId, number>();
  const take = (withCap: boolean) => {
    for (const { song } of scored) {
      if (out.length >= count) break;
      if (used.has(song.id)) continue;
      if (withCap && (artistCounts.get(song.artist) ?? 0) >= 2) continue;
      used.add(song.id);
      artistCounts.set(song.artist, (artistCounts.get(song.artist) ?? 0) + 1);
      out.push(song.id);
    }
  };
  take(true);
  if (out.length < count) take(false);
  return out.slice(0, count);
}

/** 「お気に入りミックス」: お気に入りと同アーティスト・よく聴く系統の曲 20 曲。
 * (1) お気に入りそのもの (保存順) → (2) §4.2 スコア順で補完
 * (多様性キャップ 2 件/アーティスト) → (3) 人気曲で補完。 */
export function buildFavoritesMix(count = 20): string[] {
  const ctx = loadScoreContext();
  const out: string[] = [];
  const used = new Set<string>();
  const artistCounts = new Map<MusicArtistId, number>();
  const pushId = (id: string) => {
    const s = getMusicSong(id);
    if (!s || used.has(s.id) || !isMusicSongPlayable(s)) return;
    if (isSongSkipExcluded(ctx.skips, s.id, ctx.now)) return;
    used.add(s.id);
    artistCounts.set(s.artist, (artistCounts.get(s.artist) ?? 0) + 1);
    out.push(s.id);
  };
  // (1) お気に入りそのもの (保存順。キャップは適用しない)。
  for (const id of loadFavorites()) {
    if (out.length >= count) break;
    pushId(id);
  }
  if (out.length < count) {
    // (2) §4.2 スコア順で補完 (お気に入り分も含めて 1 アーティスト最大 2 件)。
    const scored = playableMusicSongs()
      .filter((s) => !used.has(s.id) && !isSongSkipExcluded(ctx.skips, s.id, ctx.now))
      .map((s) => ({ song: s, score: scoreSong(s, ctx) }))
      .sort((a, b) => b.score - a.score || a.song.id.localeCompare(b.song.id));
    for (const { song } of scored) {
      if (out.length >= count) break;
      if ((artistCounts.get(song.artist) ?? 0) >= 2) continue;
      pushId(song.id);
    }
  }
  if (out.length < count) {
    // (3) 足りなければ人気曲で補完。
    for (const id of POPULAR_SONG_IDS) {
      if (out.length >= count) break;
      pushId(id);
    }
  }
  return out.slice(0, count);
}

// ---- リズムゲームで遊んだ曲 (ベストスコアの存在で判定) ----

/** リズムゲームで 1 回でも遊んだ (ベストスコアが残っている) 曲 id。 */
export function getRhythmPlayedSongIds(): Set<string> {
  const out = new Set<string>();
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return out;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith("xcord:rhythm:best:")) continue;
      if (Number(localStorage.getItem(key) ?? 0) <= 0) continue;
      // xcord:rhythm:best:<songId>:<difficulty>
      const parts = key.split(":");
      const songId = parts[3];
      if (songId && getMusicSong(songId)) out.add(songId);
    }
  } catch {
    /* 読めなくてもおすすめは作れる */
  }
  return out;
}

/** 最近再生した曲 (lastPlayedAt 順。データは既にある履歴から読むだけ)。 */
export function getRecentPlayedSongs(limit = 10): MusicSong[] {
  const history = loadPlayHistory();
  return Object.entries(history)
    .sort((a, b) => b[1].lastPlayedAt - a[1].lastPlayedAt)
    .slice(0, limit)
    .map(([id]) => getMusicSong(id))
    .filter((s): s is MusicSong => !!s && isMusicSongPlayable(s));
}

/** リズムゲームで遊んだ曲の、遊んだ中で一番上の難易度
 * (xcord:rhythm:best:<songId>:<difficulty> のキーから読む。譜面生成はしない)。 */
export type RhythmDifficultyId = "easy" | "normal" | "hard" | "expert";
const DIFFICULTY_ORDER: RhythmDifficultyId[] = ["easy", "normal", "hard", "expert"];
export function getRhythmBestDifficultyBySong(): Record<string, RhythmDifficultyId> {
  const out: Record<string, RhythmDifficultyId> = {};
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return out;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith("xcord:rhythm:best:")) continue;
      if (Number(localStorage.getItem(key) ?? 0) <= 0) continue;
      // xcord:rhythm:best:<songId>:<difficulty>
      const parts = key.split(":");
      const songId = parts[3];
      const diff = parts[4] as RhythmDifficultyId;
      if (!songId || !DIFFICULTY_ORDER.includes(diff) || !getMusicSong(songId)) continue;
      const prev = out[songId];
      if (!prev || DIFFICULTY_ORDER.indexOf(diff) > DIFFICULTY_ORDER.indexOf(prev)) {
        out[songId] = diff;
      }
    }
  } catch {
    /* 読めなくても表示は続ける */
  }
  return out;
}

/** 自動再生キュー (シンプル版): 最後の曲と同じアーティストの曲 →
 * 人気曲 → その他の再生できる曲の順で、20 曲程度を集める。 */
export function buildAutoplayQueue(seedSongId: string, count = 20): string[] {
  const seed = getMusicSong(seedSongId);
  const out: string[] = [];
  const used = new Set<string>([seedSongId]);
  const push = (song: MusicSong | undefined) => {
    if (!song || used.has(song.id) || !isMusicSongPlayable(song)) return;
    if (out.length >= count) return;
    used.add(song.id);
    out.push(song.id);
  };
  if (seed) {
    // (1) 同じアーティストの他の曲 (Bgm 配列順)。
    for (const s of getMusicSongsByArtist(seed.artist)) push(s);
    // (2) 同じアルバムの曲 (他アーティストの同名アルバムは混ざらないよう
    // アーティストが同じものだけ。実質 (1) と同じ範囲だが順序を寄せる)。
    for (const s of getMusicSongsByArtist(seed.artist)) {
      if (s.album === seed.album) push(s);
    }
  }
  // (3) 人気曲。
  for (const id of POPULAR_SONG_IDS) push(getMusicSong(id));
  // (4) 足りない分は再生できる曲からライブラリ順に埋める。
  if (out.length < count) {
    for (const s of ALL_MUSIC_SONGS) push(s);
  }
  return out;
}

/** カタカナ→ひらがな (ア U+30A2 → あ U+3042 の 0x60 ずらし)。 */
function katakanaToHiragana(s: string): string {
  return s.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/** 検索用の正規化：NFKC・小文字化・かな統一・長音除去・区切り文字除去。 */
export function normalizeSearchText(s: string): string {
  return katakanaToHiragana(s.normalize("NFKC").toLowerCase())
    .replace(/ー/g, "")
    .replace(/[\s\-_・!！?？♡♥'’"“”()（）[\]【】.,、。~〜:：/&+]/g, "");
}

/** アーティスト名の別表記 (ローマ字・かな・略称)。検索用。 */
const ARTIST_ALIASES: Partial<Record<MusicArtistId, string[]>> = {
  illit: ["アイリット"],
  aespa: ["エスパ"],
  h2h: ["hearts2hearts", "ハーツトゥーハーツ", "ハーツ2ハーツ"],
  ive: ["アイヴ", "アイブ"],
  newjeans: ["ニュージーンズ", "njz"],
  "ichijo-yuu": ["一条ゆう", "いちじょうゆう"],
  vaundy: ["バウンディ"],
  "ayumu-imazu": ["今津歩", "いまづあゆむ"],
  "mrs-green-apple": ["ミセスグリーンアップル", "ミセス", "mrs", "mga"],
  milk: ["ミルク"],
  befirst: ["ビーファースト"],
  xg: ["エックスジー"],
  "ae-group": ["aぇgroup", "ええぐるーぷ"],
  hana: ["ハナ"],
  genin: ["原因は自分にある", "げんいんはじぶんにある"],
  tws: ["トゥアス"],
  issue: ["イッシュー", "is:sue"],
  twice: ["トゥワイス"],
  yoasobi: ["ヨアソビ"],
  riize: ["ライズ"],
  lessera: ["ルセラフィム", "ルセラ"],
  yena: ["イェナ", "チェイェナ"],
  kingnu: ["キングヌー", "きんぐぬー"],
};

/** 日本語タイトルの曲の読み (ひらがなで打っても見つかるように)。 */
const SONG_READINGS: Record<string, string[]> = {
  "a2o-dancing-in-the-dark": ["だんしんぐいんざだーく"],
  "a2o-i-follow": ["あいふぉろー"],
  "a2o-melody": ["めろでぃ"],
  "a2o-moonlight-shadow": ["むーんらいとしゃどう"],
  "a2o-neon": ["ねおん"],
  "a2o-paparazzi-arrive": ["ぱぱらっつぃあらいう゛"],
  "a2o-rain-on-my-parade": ["れいんおんまいぱれーど"],
  "a2o-superstar": ["すーぱーすたー"],
  "a2o-very-first-love": ["う゛ぇりーふぁーすとらう゛"],
  "a2o-while-were-young": ["ほわいるうぃあやんぐ"],
  "ae-group-beginning": ["びぎにんぐ"],
  "ayumu-imazu-musubi": ["むすび"],
  "genin-lovelyson": ["らぶりーずん"],
  "higedan-115man-kiro-no-film": ["ひゃくじゅうごまんきろのふぃるむ"],
  "higedan-anarchy": ["あなーきー"],
  "higedan-chessboard": ["ちぇすぼーど"],
  "higedan-cry-baby": ["くらいべいびー"],
  "higedan-hello": ["はろー"],
  "higedan-i-love": ["あいらぶ"],
  "higedan-laughter": ["らふたー"],
  "higedan-mixed-nuts": ["みっくすなっつ"],
  "higedan-no-doubt": ["のーだうと"],
  "higedan-pretender": ["ぷりてんだー"],
  "higedan-shukumei": ["しゅくめい"],
  "higedan-soul-soup": ["そうるすーぷ"],
  "higedan-subtitle": ["さぶたいとる"],
  "higedan-tattoo": ["たとぅー"],
  "higedan-universe": ["ゆにばーす"],
  "higedan-yesterday": ["いえすたでい"],
  "ichijo-yuu-tamagawa": ["たまがわでこいしたい", "たまがわ"],
  "kingnu-chameleon": ["かめれおん"],
  "kingnu-doron": ["どろん"],
  "kingnu-hakujitsu": ["はくじつ"],
  "kingnu-hikoutei": ["ひこうてい"],
  "kingnu-ichizu": ["いちず"],
  "kingnu-kasa": ["かさ"],
  "kingnu-prayer-x": ["ぷれいやーえっくす"],
  "kingnu-sakayume": ["さかゆめ"],
  "kingnu-specialz": ["すぺしゃるず"],
  "kingnu-teenager-forever": ["てぃーねいじゃーふぉーえばー"],
  "lessera-1-800-hot-n-fun": ["わんえいとおーほっとあんふぁん"],
  "lessera-ash": ["あっしゅ"],
  "lessera-blue-flame": ["ぶるーふれーむ"],
  "lessera-boompala": ["ぶーんぱら"],
  "lessera-celebration": ["せれぶれーしょん"],
  "lessera-come-over": ["かむおーばー"],
  "lessera-different": ["でぃふぁれんと"],
  "lessera-eve-psyche": ["いーぶさいき", "いゔさいき"],
  "lessera-good-parts": ["ぐっどぱーつ"],
  "lessera-iconic-by-mistake": ["あいこにっくばいみすていく"],
  "lessera-impurities": ["いんぴゅりてぃーず"],
  "lessera-made-my-night": ["めいどまいないと"],
  "lessera-smart": ["すまーと"],
  "lessera-sour-grapes": ["さわーぐれーぷす"],
  "lessera-spaghetti": ["すぱげってぃ"],
  "lessera-unforgiven": ["あんふぉーぎヴん"],
  "milk-iijan": ["いいじゃん"],
  "milk-zattsu-choujou": ["ざっつちょうじょう"],
  "mrs-green-apple-cinderella": ["しんでれら"],
  "mrs-green-apple-dance-hall": ["だんすほーる"],
  "twice-alcohol-free": ["あるこーるふりー"],
  "twice-bdz": ["びーでぃーぜっと"],
  "twice-cry-for-me": ["くらいふぉーみー"],
  "twice-heart-shaker": ["はーとせいかー"],
  "twice-knock-knock": ["のっくのっく"],
  "twice-like-ooh-ahh": ["らいくおーあー"],
  "twice-more-and-more": ["もああんどもあ"],
  "twice-one-more-time": ["わんもあたいむ"],
  "twice-scientist": ["さいえんてぃすと"],
  "twice-signal": ["しぐなる"],
  "vaundy-chainsaw-blood": ["ちぇーんそーぶらっど"],
  "vaundy-fukakouryoku": ["ふかこうりょく"],
  "vaundy-hanauranai": ["はなうらない"],
  "vaundy-kaiju-no-hanauta": ["かいじゅうのはなうた"],
  "vaundy-koikaze-ni-nosete": ["こいかぜにのせて"],
  "vaundy-nakijizo": ["なきじぞう"],
  "vaundy-napori": ["なぽり"],
  "vaundy-odori-ko": ["おどりこ"],
  "vaundy-shiawase": ["しわあわせ"],
  "vaundy-sonna-bitter-na-hanashi": ["そんなびったーなはなし"],
  "vaundy-time-paradox": ["たいむぱらどっくす"],
  "vaundy-tokyo-flash": ["とうきょうふらっしゅ"],
  "yena-catch-catch": ["きゃっちきゃっち"],
  "yena-dna": ["でぃーえぬえー"],
  "yena-good-morning": ["ぐっどもーにんぐ"],
  "yena-hate-rodrigo": ["へいとろどりーご"],
  "yena-love-war": ["らぶうぉー"],
  "yena-nemonemo": ["ねもねも"],
  "yena-smartphone": ["すまーとふぉん"],
  "yena-smiley": ["すまいりー"],
  "yoasobi-idol": ["あいどる"],
};

/** 曲が検索クエリに合うか (曲名・読み・アルバム・キー・アーティスト名・別表記・曲 id)。 */
export function songMatchesQuery(song: MusicSong, rawQuery: string): boolean {
  const q = normalizeSearchText(rawQuery.trim());
  if (!q) return true;
  const artist = getMusicArtist(song.artist);
  const haystacks = [
    song.title,
    ...(SONG_READINGS[song.id] ?? []),
    song.album,
    song.key,
    song.id,
    artist.name,
    artist.id,
    ...(ARTIST_ALIASES[song.artist] ?? []),
  ];
  return haystacks.some((h) => normalizeSearchText(h).includes(q));
}

// ---- おすすめ ----

/** 履歴がないときの人気曲 (ユーザーの好み：IVE・H2H のタイトル曲、明るくキャッチーな曲を中心に)。 */
const POPULAR_SONG_IDS = [
  "magnetic",
  "aespa-supernova",
  "h2h-iconic-heart",
  "ive-looks-can-kill",
  "twice-what-is-love",
  "newjeans-how-sweet",
  "lucky-girl-syndrome",
  "aespa-whiplash",
  "h2h-focus",
  "ive-bang-bang",
  "twice-fancy",
  "newjeans-super-shy",
  // 人気曲リストの更新 (King Gnu / Vaundy / ヒゲダン追加)。
  "kingnu-hakujitsu",
  "vaundy-kaiju-no-hanauta",
  "higedan-pretender",
];

export interface RecommendedSong {
  song: MusicSong;
  /** なぜおすすめかの理由 (表示用)。 */
  reason: string;
}

/** 人気の曲 (P1-5 のシェルフ用)。手書きの人気曲リスト + 再生回数上位で補う。 */
export function getPopularSongs(limit = 15): MusicSong[] {
  const out: MusicSong[] = [];
  const used = new Set<string>();
  for (const id of POPULAR_SONG_IDS) {
    const s = getMusicSong(id);
    if (s && isMusicSongPlayable(s) && !used.has(s.id)) {
      used.add(s.id);
      out.push(s);
    }
  }
  if (out.length < limit) {
    const history = loadPlayHistory();
    const top = Object.entries(history)
      .sort((a, b) => b[1].count - a[1].count || b[1].lastPlayedAt - a[1].lastPlayedAt)
      .map(([id]) => getMusicSong(id))
      .filter((s): s is MusicSong => !!s && isMusicSongPlayable(s) && !used.has(s.id));
    for (const s of top) {
      if (out.length >= limit) break;
      used.add(s.id);
      out.push(s);
    }
  }
  return out.slice(0, limit);
}

/** プレイ傾向・お気に入り・リズムゲームからおすすめを作る。履歴がなければ人気曲。
 * 1 アーティスト最大 2 件の多様性キャップ付き。seed を変えると人気曲の
 * 埋め合わせの順番が変わる (更新ボタン用)。 */
export function buildRecommendations(seed = 0): RecommendedSong[] {
  const history = loadPlayHistory();
  const favorites = loadFavorites();
  const rhythmPlayed = getRhythmPlayedSongIds();
  // スキップ減点用 (ログ班の musicPlayLog.ts。まだスタブでも import は解決する)。
  const skips = loadSkipCounts();
  const now = Date.now();
  const hasSignal =
    Object.keys(history).length > 0 || favorites.length > 0 || rhythmPlayed.size > 0;

  const out: RecommendedSong[] = [];
  const used = new Set<string>();
  const artistCounts = new Map<MusicArtistId, number>();
  const push = (song: MusicSong | undefined, reason: string) => {
    if (!song || used.has(song.id) || !isMusicSongPlayable(song)) return;
    // 直近 30 日で 2 回以上スキップされた曲は外す。
    if (isSongSkipExcluded(skips, song.id, now)) return;
    // 多様性キャップ: 1 アーティスト最大 2 件まで。
    if ((artistCounts.get(song.artist) ?? 0) >= 2) return;
    used.add(song.id);
    artistCounts.set(song.artist, (artistCounts.get(song.artist) ?? 0) + 1);
    out.push({ song, reason });
  };

  if (hasSignal) {
    // シード曲 = 最後に再生した曲 (類似度の基準)。
    const seedSong = getRecentPlayedSongs(1)[0];
    // (1) よく聴く曲 (減衰付き再生回数順。古い再生ほど軽く見る)。
    const topPlayed = Object.entries(history)
      .sort(
        (a, b) =>
          decayedPlayCount(b[1], now) - decayedPlayCount(a[1], now) ||
          b[1].lastPlayedAt - a[1].lastPlayedAt,
      )
      .slice(0, 3)
      .map(([id]) => getMusicSong(id));
    for (const s of topPlayed) push(s, "よく聴いています");

    // (2) よく聴くアーティストの他の曲 (減衰付き合計順)。
    // 同じアーティスト内ではシード曲と BPM・キーが近い曲を先にする。
    const artistDecayed = new Map<MusicArtistId, number>();
    for (const [id, h] of Object.entries(history)) {
      const s = getMusicSong(id);
      if (!s) continue;
      artistDecayed.set(s.artist, (artistDecayed.get(s.artist) ?? 0) + decayedPlayCount(h, now));
    }
    const topArtist = [...artistDecayed.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (topArtist) {
      const siblings = [...getMusicSongsByArtist(topArtist)].sort(
        (a, b) => similarTempoKeyScore(seedSong, b) - similarTempoKeyScore(seedSong, a),
      );
      for (const s of siblings) {
        if (out.length >= 8) break;
        push(s, `${getMusicArtist(topArtist).name}をよく聴いています`);
      }
    }

    // (3) お気に入りと同じアーティストの曲。
    for (const favId of favorites.slice(0, 3)) {
      if (out.length >= 8) break;
      const fav = getMusicSong(favId);
      if (!fav) continue;
      const sibling = getMusicSongsByArtist(fav.artist).find(
        (s) => s.id !== fav.id && !used.has(s.id),
      );
      push(sibling, `お気に入りの「${fav.title}」と同じ${getMusicArtist(fav.artist).name}`);
    }

    // (4) リズムゲームで遊んだ曲と同じアーティストの曲。
    for (const playedId of [...rhythmPlayed].slice(0, 2)) {
      if (out.length >= 8) break;
      const played = getMusicSong(playedId);
      if (!played) continue;
      const sibling = getMusicSongsByArtist(played.artist).find(
        (s) => s.id !== played.id && !used.has(s.id),
      );
      push(sibling, `リズムゲームで「${played.title}」を遊んでいます`);
    }
  }

  // (5) 足りない分は人気曲で埋める (初回はここだけになる)。
  // seed で開始位置をずらす (更新ボタンで別の組み合わせを出すため)。
  const popular = POPULAR_SONG_IDS.length > 0
    ? [...POPULAR_SONG_IDS.slice(seed % POPULAR_SONG_IDS.length), ...POPULAR_SONG_IDS.slice(0, seed % POPULAR_SONG_IDS.length)]
    : POPULAR_SONG_IDS;
  for (const id of popular) {
    if (out.length >= 10) break;
    push(getMusicSong(id), hasSignal ? "人気の曲" : "みんなに人気の曲");
  }
  return out.slice(0, 10);
}

/** アーティストの代表カバー (そのアーティストで最初にカバーがある曲)。 */
export function getArtistCover(artistId: MusicArtistId): string | undefined {
  return getMusicSongsByArtist(artistId).find((s) => !!s.cover)?.cover;
}

/** アーティストごとの再生回数合計 (人気順ソート用)。 */
export function getArtistPlayCounts(): Record<string, number> {
  const history = loadPlayHistory();
  const counts: Record<string, number> = {};
  for (const [id, h] of Object.entries(history)) {
    const s = getMusicSong(id);
    if (!s) continue;
    counts[s.artist] = (counts[s.artist] ?? 0) + h.count;
  }
  return counts;
}

// ---- 最近 30 日でよく聴いた曲 (musicPlayLog.ts の集計を使う) ----

/** 直近 30 日の再生回数上位の曲 (再生できる曲だけ。履歴が空なら [])。 */
export function getTopPlayedSongs30d(limit = 10): { song: MusicSong; count: number }[] {
  const stats = getPlayLogStats();
  const out: { song: MusicSong; count: number }[] = [];
  for (const { songId, count } of stats.topSongs30d) {
    const song = getMusicSong(songId);
    if (!song || !isMusicSongPlayable(song)) continue;
    out.push({ song, count });
    if (out.length >= limit) break;
  }
  return out;
}

// ---- 最近の検索 (localStorage xcord:music:recent-searches) ----

/** 最近の検索語の保存キー・最大件数。 */
export const RECENT_SEARCHES_KEY = "xcord:music:recent-searches";
export const RECENT_SEARCHES_MAX = 8;

/** 純粋関数: 検索語を先頭に追加し、重複を除いて最大件数に切る。 */
export function addRecentSearch(list: readonly string[], term: string, max = RECENT_SEARCHES_MAX): string[] {
  const t = term.trim();
  if (!t) return [...list];
  const rest = list.filter((s) => s !== t);
  return [t, ...rest].slice(0, max);
}

/** 純粋関数: 検索語を 1 件だけ除く。 */
export function removeRecentSearchItem(list: readonly string[], term: string): string[] {
  return list.filter((s) => s !== term);
}

/** 最近の検索語一覧 (壊れた JSON は空扱い)。 */
export function loadRecentSearches(): string[] {
  const list = readJson<string[]>(RECENT_SEARCHES_KEY, []);
  if (!Array.isArray(list)) return [];
  return list.filter((s) => typeof s === "string" && s.trim().length > 0).slice(0, RECENT_SEARCHES_MAX);
}

/** 検索実行時に 1 語保存する。新しい一覧を返す。 */
export function saveRecentSearch(term: string): string[] {
  const next = addRecentSearch(loadRecentSearches(), term);
  writeJson(RECENT_SEARCHES_KEY, next);
  return next;
}

/** 最近の検索語を 1 件削除する。新しい一覧を返す。 */
export function removeRecentSearch(term: string): string[] {
  const next = removeRecentSearchItem(loadRecentSearches(), term);
  writeJson(RECENT_SEARCHES_KEY, next);
  return next;
}

// ---- EASY の曲 (ノーツ数が少ない順) ----

/** EASY 譜面のノーツ数つきの曲。 */
export interface EasySongEntry {
  song: MusicSong;
  /** EASY 譜面のノーツ数 (generateChart の notes の件数)。少ないほど易しい。 */
  noteCount: number;
}

/** 純粋関数: ノーツ数が少ない順 (同数は id 順) に並べ、上位 n 曲まで。 */
export function sortEasySongsByNoteCount(
  entries: readonly EasySongEntry[],
  limit = 20,
): EasySongEntry[] {
  return [...entries]
    .sort((a, b) => a.noteCount - b.noteCount || a.song.id.localeCompare(b.song.id))
    .slice(0, limit);
}
