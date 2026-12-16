// ライブ配信の詳細設定（カテゴリ・タグ・コメント/字幕既定など）の共通定義。
// クライアント（作成/編集フォーム）とサーバー（検証）の両方から使う純粋関数だけを置く。

export const LIVE_CATEGORIES = [
  "雑談",
  "ゲーム",
  "テトリス",
  "スマブラ",
  "リズム",
  "フォートナイト",
  "マリオ",
  "音楽",
  "勉強",
  "その他",
] as const;

export type LiveCategory = (typeof LIVE_CATEGORIES)[number];

export type LiveSettingsInput = {
  title: string;
  description: string;
  category: string;
  thumbnailUrl: string | null;
  tags: string[];
  visibility: "public" | "followers";
  chatEnabled: boolean;
  captionsDefault: boolean;
  archiveEnabled: boolean;
};

export const LIVE_TAG_MAX = 5;
export const LIVE_TAG_LENGTH_MAX = 20;

/** タグ入力（文字列 or 配列）を正規化する。# は外し、重複・空・長すぎを落とす。 */
export function normalizeLiveTags(raw: unknown): string[] {
  const parts: string[] = Array.isArray(raw)
    ? raw.filter((v): v is string => typeof v === "string")
    : typeof raw === "string"
      ? raw.split(/[,、\s]+/)
      : [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of parts) {
    const tag = sanitizeSingleLine(part).replace(/^[#＃]+/, "").slice(0, LIVE_TAG_LENGTH_MAX);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length >= LIVE_TAG_MAX) break;
  }
  return tags;
}

/** 1行入力用: 制御文字・改行を取り除き、連続する空白を1つにまとめる。 */
export function sanitizeSingleLine(raw: unknown): string {
  if (typeof raw !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s{2,}/g, " ").trim();
}

export function normalizeLiveCategory(raw: unknown): LiveCategory {
  return (LIVE_CATEGORIES as readonly string[]).includes(raw as string)
    ? (raw as LiveCategory)
    : "雑談";
}

/**
 * 設定入力を検証・正規化する。thumbnailUrl の許可判定は呼び出し側
 * （サーバーは isAllowedPostImageUrl）で行うため、ここでは形だけ見る。
 */
export function parseLiveSettings(
  body: any,
): { ok: true; value: LiveSettingsInput } | { ok: false; error: string } {
  const title = sanitizeSingleLine(body?.title);
  const description = typeof body?.description === "string" ? body.description.replace(/\r\n?/g, "\n").trim() : "";
  if (!title || title.length > 100) return { ok: false, error: "タイトルは1〜100文字で入力してください" };
  if (description.length > 500) return { ok: false, error: "説明は500文字以内で入力してください" };
  const thumbnailRaw = typeof body?.thumbnailUrl === "string" ? body.thumbnailUrl.trim() : "";
  if (thumbnailRaw.length > 1000) return { ok: false, error: "サムネイルURLが不正です" };
  return {
    ok: true,
    value: {
      title,
      description,
      category: normalizeLiveCategory(body?.category),
      thumbnailUrl: thumbnailRaw || null,
      tags: normalizeLiveTags(body?.tags),
      visibility: body?.visibility === "followers" ? "followers" : "public",
      chatEnabled: body?.chatEnabled !== false,
      captionsDefault: body?.captionsDefault !== false,
      // Record by default, but let the streamer opt out before going live.
      archiveEnabled: body?.archiveEnabled !== false,
    },
  };
}

// コメント欄の名前色。暗い背景の上でも読める明るい色だけを使う。
export const LIVE_NAME_COLORS = [
  "#fda4af", // rose-300
  "#fcd34d", // amber-300
  "#6ee7b7", // emerald-300
  "#7dd3fc", // sky-300
  "#c4b5fd", // violet-300
  "#f9a8d4", // pink-300
  "#5eead4", // teal-300
  "#fdba74", // orange-300
  "#a5b4fc", // indigo-300
  "#bef264", // lime-300
] as const;

/** ユーザー名から安定した名前色を決める（同じ人は常に同じ色）。 */
export function liveNameColor(username: string): string {
  let hash = 0;
  for (let i = 0; i < username.length; i++) hash = (hash * 31 + username.charCodeAt(i)) >>> 0;
  return LIVE_NAME_COLORS[hash % LIVE_NAME_COLORS.length];
}

/** 配信開始からの経過時間を 1:23:45 / 12:34 形式にする。 */
export function formatLiveElapsed(startedAt: string | null | undefined, nowMs: number): string {
  if (!startedAt) return "";
  const diff = Math.max(0, Math.floor((nowMs - new Date(startedAt).getTime()) / 1000));
  const h = Math.floor(diff / 3600);
  const m = Math.floor((diff % 3600) / 60);
  const s = diff % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
