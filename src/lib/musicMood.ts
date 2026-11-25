// 「気分で選ぶ」シェルフ用の純粋関数。
// 判定は曲データの BPM・キーだけから行う (人の感覚とずれる場合がある)。
// 音源・歌詞・譜面は読まないので、テストしやすい純粋関数のままにする。

/** 気分グルーピングに必要な最小の曲情報。 */
export interface MoodSongInput {
  id: string;
  bpm: number;
  /** 原曲のキー (表示用)。例: "C major" / "A minor (推定)"。 */
  key: string;
}

export type MoodId = "bright" | "relaxed" | "energetic" | "mellow";

export interface MoodGroupMeta {
  id: MoodId;
  title: string;
  description: string;
}

/**
 * 気分グループの定義 (表示順)。
 * 判定ルール (BPM・キーからの推定であり、人の感覚とずれる場合がある):
 * - 速い・盛り上がる: BPM 130 以上 (キー不問)
 * - ゆったり: BPM 100 未満 (キー不問)
 * - 明るい: BPM 110 以上かつメジャー系のキー
 * - しっとり: マイナー系のキー (上記に当てはまらないもの)
 * 優先順位は 速い → ゆったり → 明るい → しっとり。1 曲は最大 1 グループ。
 */
export const MOOD_GROUP_META: MoodGroupMeta[] = [
  { id: "bright", title: "明るい", description: "BPM 110 以上・メジャー系" },
  { id: "relaxed", title: "ゆったり", description: "BPM 100 未満" },
  { id: "energetic", title: "速い・盛り上がる", description: "BPM 130 以上" },
  { id: "mellow", title: "しっとり", description: "マイナー系" },
];

export interface MoodGroup<T extends MoodSongInput> {
  id: MoodId;
  title: string;
  description: string;
  songs: T[];
}

/** キー文字列がメジャー系か ("C major" / "B♭ major" など)。 */
export function isMajorKey(key: string): boolean {
  return /major/i.test(key);
}

/** キー文字列がマイナー系か ("A minor" / "C# minor" など)。 */
export function isMinorKey(key: string): boolean {
  return /minor/i.test(key);
}

/** 1 曲の気分を判定する。どのグループにも当てはまらなければ null。 */
export function classifyMood(song: MoodSongInput): MoodId | null {
  const bpm = song.bpm;
  if (!Number.isFinite(bpm)) return null;
  // 優先順位: 速い → ゆったり → 明るい → しっとり。
  if (bpm >= 130) return "energetic";
  if (bpm < 100) return "relaxed";
  if (bpm >= 110 && isMajorKey(song.key)) return "bright";
  if (isMinorKey(song.key)) return "mellow";
  return null;
}

/** 曲一覧を気分グループに分ける。空のグループは出さない。 */
export function groupSongsByMood<T extends MoodSongInput>(songs: readonly T[]): MoodGroup<T>[] {
  const buckets = new Map<MoodId, T[]>();
  for (const song of songs) {
    const mood = classifyMood(song);
    if (!mood) continue;
    const list = buckets.get(mood);
    if (list) list.push(song);
    else buckets.set(mood, [song]);
  }
  const out: MoodGroup<T>[] = [];
  for (const meta of MOOD_GROUP_META) {
    const list = buckets.get(meta.id);
    if (list && list.length > 0) {
      out.push({ id: meta.id, title: meta.title, description: meta.description, songs: list });
    }
  }
  return out;
}
