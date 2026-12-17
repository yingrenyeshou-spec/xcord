import { z } from "zod";
import { isAllowedPostImageUrl, isAllowedGiphyMediaUrl, hasImageExtension } from "./imagekitUrl";
import { SUPER_PREFIX } from "./superReaction";

export const forbiddenControlChars = /^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u0080-\u009F\u202A-\u202E\u2066-\u2069]*$/u;
export const safeText = (max: number) =>
  z.string().trim().min(1).max(max).regex(forbiddenControlChars, "制御文字は使用できません");

// 2026-12-12 連続スイープ 2341 #23: 登録最大24字・改名最大20字の
// 不整合を 20字に統一する (登録画面・改名・メンション抽出はいずれも
// 20字上限)。既存の 21〜24字ユーザーはログイン・表示に影響しない。
export const usernameSchema = z.string().trim().min(3).max(20).regex(/^[a-z0-9_]+$/i);

// 2026-12-12 連続スイープ 2341 #21: SNS ハンドルの正規化・検証を
// PATCH /api/me と共通化する (登録・復旧経路が無検証で迂回できた)。
export function normalizeSocialHandle(value: string): string {
  return value
    .trim()
    .replace(/^@+/, "")
    .replace(/^https?:\/\/(?:www\.)?(?:x\.com|twitter\.com|instagram\.com)\//i, "")
    .replace(/^@+/, "")
    .replace(/\s/g, "")
    .replace(/[?#].*$/, "")
    .replace(/\/$/, "");
}
export const SOCIAL_HANDLE_RE = /^[A-Za-z0-9_]{1,50}$/;
// 2026-12-17 日次 #13: Instagram のユーザー名はピリオドを含む
// (先頭・末尾・連続ピリオドは不可)。X と共通の正規表現では
// ピリオド入りハンドルが登録できず、プロフィール保存全体が失敗した。
export const INSTAGRAM_HANDLE_RE = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;
/** 正規化済みハンドルが有効ならその値、空なら null、不正なら undefined。 */
export function parseSocialHandle(
  value: string | null | undefined,
  kind: "x" | "instagram" = "x"
): string | null | undefined {
  if (value == null) return null;
  const normalized = normalizeSocialHandle(value);
  if (!normalized) return null;
  if (normalized.length > 50) return undefined;
  const re = kind === "instagram" ? INSTAGRAM_HANDLE_RE : SOCIAL_HANDLE_RE;
  return re.test(normalized) ? normalized : undefined;
}
// 2026-12-17 日次 #20: 表示名はゼロ幅文字だけ・改行入りを弾く
// (無名表示・レイアウト崩れになる。絵文字の ZWJ 結合は壊さない
// よう、ゼロ幅文字そのものではなく「可視文字が無い」場合だけ弾く)。
export function isValidDisplayName(value: string): boolean {
  if (/[\r\n]/.test(value)) return false;
  return value.replace(/[\s\u00AD\u180E\u200B-\u200D\u2060\uFEFF]/g, "").length > 0;
}
export const displayNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(30)
  .regex(forbiddenControlChars, "制御文字は使用できません")
  .refine(isValidDisplayName, "表示名に使用できない文字が含まれています");
// 2026-12-13 連続スイープ 1541 #29: bcrypt は 72 バイト超を黙って
// 切り捨てるため、新規パスワード (登録・変更・復旧) は UTF-8 で
// 72 バイト以内を要求する。ログイン照合 (auth.ts の bcrypt.compare)
// にはこのスキーマを使わないため、72 バイト超の既存パスワードの
// ユーザーも従来どおりログインできる (変更時に初めて上限がかかる)。
export const passwordSchema = z
  .string()
  .min(8)
  .max(128)
  .refine((v) => new TextEncoder().encode(v).length <= 72, "パスワードは72バイト以内で入力してください");

// アクセントカラーは #RRGGBB 形式のみ。任意の文字列を許すと、プロフィール
// カードの linear-gradient() 補間経由で CSS インジェクション (url() による
// 他サーバーへの GET = トラッキング) が成立するため。
export const ACCENT_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const isValidAccentColor = (v: unknown): v is string => typeof v === "string" && ACCENT_COLOR_RE.test(v);

// テーマは既定の6種のみ (設定画面の THEMES と同じ id)。
export const THEME_IDS = ["dark", "light", "midnight", "ocean", "forest", "rose"] as const;
export type ThemeId = (typeof THEME_IDS)[number];
export const isValidThemeId = (v: unknown): v is ThemeId =>
  typeof v === "string" && (THEME_IDS as readonly string[]).includes(v);
export const bioSchema = z.string().trim().max(160).regex(forbiddenControlChars).optional().nullable();
// 2026-12-16 日次 次点: ゼロ幅文字だけ/改行入りの名前は無名表示になるため弾く。
export const groupNameSchema = safeText(50).refine(
  (v) => !/[\u200B-\u200D\uFEFF\r\n]/.test(v) && v.replace(/[\u200B-\u200D\uFEFF\s]/g, "").length > 0,
  "グループ名に使用できない文字が含まれています"
);
export const channelNameSchema = safeText(40);
export const titleSchema = safeText(120);
export const contentSchema = safeText(500);
export const commentSchema = safeText(500);
export const dmSchema = safeText(2000);

// 伝言ゲーム: お題・推測文は最大 140 文字 (監査 §8.6)。制御文字チェックは safeText と同じ。
export const gameTextSchema = safeText(140);
export const gameCreateSchema = z.object({
  channelId: z.string().cuid(),
  roundLength: z.union([z.literal(30), z.literal(60), z.literal(90)]).default(60),
  maxPlayers: z.number().int().min(2).max(30).default(10),
});
// C1 (2026-11-19): 投稿・DM・チャンネル・グループ・ストーリーの画像 URL は
// ImageKit + Giphy のみに限定する。従来は https?:// 形式のみで、API を直接叩けば
// 任意ホストの URL を画像として投稿でき、閲覧者全員のブラウザが攻撃者サーバーへ
// GET して IP・UA・閲覧時刻を漏らす (トラッキングピクセル) ため。
// アバター / サーバーバナー / 絵文字 / サーバーアイコン / リストバナーも同じ判定を使う (各ルート + 下の bannerUrlSchema)。
// AI 画像は /api/ai/image が ImageKit へ保存し直してから URL を返すため
// ImageKit のみで足りる (Pollinations はサーバー側取得のみ)。
// GIF は GifPicker が Giphy メディア URL (media.giphy.com) を images に入れる
// 正規フローがあるため Giphy も許可する。
// 既存の外部 URL 投稿は描画側 (PostImages / AttachmentGrid / StoryViewer 等) で
// isAllowedPostImageUrl により表示しない (データは消さない)。
export const imageUrlSchema = z
  .string()
  .url()
  .max(2048)
  .refine((v) => isAllowedPostImageUrl(v), "ImageKit または Giphy の画像 URL を指定してください");
export const imageUrlsSchema = z.array(imageUrlSchema).max(4).default([]);

// 2026-12-15 連続スイープ 0941 B班 #1: 私的フォルダ (dm/・logs/) は
// 公開面の imageUrlSchema では弾く。正規の私的面だけ専用スキーマを使う:
// DM/グループ添付は dm/ のみ、今ログ/BeReal は logs/ のみ許可する
// (dm/ 画像を今ログへ、logs/ 画像を DM へ流用する横展開も防ぐ)。
// チャンネル送信は dmCreateSchema (公開判定) のまま。
export const dmImageUrlSchema = z
  .string()
  .url()
  .max(2048)
  .refine(
    (v) => isAllowedPostImageUrl(v, { allowPrivateFolders: ["dm"] }),
    "ImageKit または Giphy の画像 URL を指定してください"
  );
export const dmImageUrlsSchema = z.array(dmImageUrlSchema).max(4).default([]);
// 2026-12-16 日次 #8: dm/ フォルダの添付はアップロードした本人だけが
// 投稿できる。アップロード時のファイル名は `<userId>-<時刻>.<ext>`
// (/api/upload) のため、dm/ 直下のファイル名で所有者を判定できる。
// 他人の消えるメッセージの添付 URL をコピーして期限なしで再投稿する
// 恒久化を塞ぐ。公開フォルダ/Giphy は従来通り通す。
export function dmAttachmentsOwnedBy(urls: (string | null | undefined)[], userId: string): boolean {
  return urls.every((url) => {
    if (!url) return true;
    let segments: string[];
    try {
      // 2026-12-16 連続スイープ 2141 #18: imagekitUrl.ts の
      // hasDisallowedPrivateFolder と同じくセグメントをデコード
      // してから判定する。従来は生セグメント比較のため %64m
      // (="dm") 等のエンコード済みフォルダ名で所有権チェックを
      // 迂回できた (CDN がデコードして解決する場合)。デコード
      // 結果に区切り文字が含まれる形 (%64m%2f<file> 等) も
      // 分割して同じ判定に載せる。
      segments = new URL(url).pathname
        .split("/")
        .filter(Boolean)
        .flatMap((seg) => {
          let decoded = seg;
          try { decoded = decodeURIComponent(seg); } catch {}
          return decoded.split(/[\\/]/).filter(Boolean);
        });
    } catch {
      return false;
    }
    const dmIndex = segments.findIndex((seg) => seg.toLowerCase() === "dm");
    if (dmIndex === -1) return true;
    const fileName = segments[dmIndex + 1] || "";
    return fileName.startsWith(`${userId}-`);
  });
}
// 2026-12-16 連続スイープ 0941 #7: 今ログ/BeReal は画像か動画だけ。
// .pdf/.zip/.txt 等をメディアとして保存できないよう拡張子も見る
// (画像/動画の振り分け自体は各ルートで mediaType と照合する)。
const VIDEO_EXTENSION_RE = /\.(?:mp4|m4v|webm|mov|mkv|3gp|3gpp|avi)$/i;
export function hasVideoExtension(url: string): boolean {
  try {
    const segments = new URL(url).pathname.split("/").filter(Boolean);
    return VIDEO_EXTENSION_RE.test(segments[segments.length - 1] || "");
  } catch {
    return false;
  }
}
export const logImageUrlSchema = z
  .string()
  .url()
  .max(2048)
  .refine(
    (v) =>
      isAllowedPostImageUrl(v, { allowPrivateFolders: ["logs"] }) &&
      (hasImageExtension(v) || hasVideoExtension(v)),
    "ImageKit または Giphy の画像 URL を指定してください"
  );

export const attachmentMetaSchema = z
  .array(
    z.object({
      url: imageUrlSchema,
      kind: z.enum(["image", "video", "file"]),
      mime: z.string().max(100).optional().nullable(),
      sizeBytes: z.number().int().nonnegative().optional().nullable(),
      // 連続スイープ 1741 #9: 保存される表示用メタの durationSec を投稿上限
      // POST_VIDEO_MAX_SECONDS (140秒) でクランプする (拒否ではなくクランプ)。
      // transform は nonnegative 検証の後で走るため、負数は従来通り失敗し、
      // 未指定・null は従来通り通る。
      durationSec: z.number().nonnegative().optional().nullable().transform((v) => (v == null ? v : Math.min(v, 140))),
      width: z.number().int().positive().optional().nullable(),
      height: z.number().int().positive().optional().nullable(),
      posterUrl: imageUrlSchema.optional().nullable(),
      alt: z.string().max(200).regex(forbiddenControlChars).optional().nullable(),
    })
    // 2026-12-16 連続スイープ 0941 #7: kind と拡張子の食い違いを弾く
    // (kind=image で .mp4/.pdf/.zip、kind=video で非動画、poster の
    // 非画像)。kind=file は従来どおり添付として許可する。
    .refine(
      (m) =>
        (m.kind !== "image" || hasImageExtension(m.url)) &&
        (m.kind !== "video" || hasVideoExtension(m.url)) &&
        (!m.posterUrl || hasImageExtension(m.posterUrl)),
      "添付の種類とファイル形式が一致しません"
    )
  )
  .max(4)
  .optional();

// ---- リアクション絵文字の検証 (17:41 11-15 #3 / 17:41 11-16 #1) ----
// 投稿・チャンネル・DM・グループの 4 つのリアクションルートで共通。
// 任意の16文字テキスト (例: 「荒らし」) をリアクションチップにできないようにする。
// 有効なのは次の 2 形式のみ:
//  - Unicode 絵文字 1 文字 (ZWJ 連結・肌色修飾・VS16・国旗・キーキャップも 1 書記素)
//  - カスタム絵文字の `:name:` 形式 (絵文字ピッカーは `:${name}:` を送る)
// 判定は Intl.Segmenter の書記素単位 + Extended_Pictographic で行うため、
// ピッカーの 299 文字はすべて通る (⌚⭐⭕ 等も Extended_Pictographic)。
// カスタム絵文字名は作成側 (servers/[id]/emojis) と表示側 (tokenizeContent)
// とも 20 字まで。従来は上限が無く、長さ検査の無い DM/グループ/チャンネル
// リアクション経路では約1MBの :aaa...: がそのまま保存・配信された。
const CUSTOM_EMOJI_RE = /^:[a-zA-Z0-9_]{1,20}:$/;
export function isValidReactionEmoji(value: string): boolean {
  const raw = (value || "").trim();
  if (!raw) return false;
  // 2026-12-15 連続スイープ 0941 C班 #2: 長さ上限を segmenter より前に
  // 掛ける (従来は約1MB入力で書記素を全件実体化し数百ms〜秒級かかった。
  // 正規の最長は super: + :20字: = 28字、ZWJ絵文字も64字に収まる)。
  if (raw.length > 64) return false;
  // スーパーリアクション（superReaction.ts）の `super:` プレフィックス付きも通す。
  // 本体がカスタム絵文字の場合はプレフィックス付きだと16文字制限に引っかかるため、
  // UI側ではUnicode絵文字だけをスーパー対象にしている。
  const emoji = raw.startsWith(SUPER_PREFIX) ? raw.slice(SUPER_PREFIX.length) : raw;
  if (!emoji) return false;
  if (CUSTOM_EMOJI_RE.test(emoji)) return true;
  // Unicode 絵文字は書記素クラスタがちょうど 1 つで、絵文字の基字を含むものだけ。
  const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
  const segments = [...segmenter.segment(emoji)];
  if (segments.length !== 1) return false;
  const cluster = segments[0].segment;
  if (/\p{Extended_Pictographic}/u.test(cluster)) return true;
  if (/^\p{Regional_Indicator}{2}$/u.test(cluster)) return true; // 国旗 (🇯🇵 等)
  if (/^[#*0-9]\uFE0F?\u20E3$/u.test(cluster)) return true; // キーキャップ (1️⃣ 等)
  if (/^[©®]\uFE0F?$/u.test(cluster)) return true; // ©️ ®️ (絵文字表示になる)
  return false;
}

// P1-2: 動画メタデータ (ストーリー用。投稿用は attachmentMetaSchema を使う)
export const storyMetaSchema = z
  .object({
    // 連続スイープ 1741 #9: 保存される表示用メタの durationSec をストーリー上限
    // STORY_VIDEO_MAX_SECONDS (60秒) でクランプする (拒否ではなくクランプ)。
    // transform は nonnegative 検証の後で走るため、負数は従来通り失敗し、
    // 未指定・null は従来通り通る。
    durationSec: z.number().nonnegative().optional().nullable().transform((v) => (v == null ? v : Math.min(v, 60))),
    width: z.number().int().positive().optional().nullable(),
    height: z.number().int().positive().optional().nullable(),
    mime: z.string().max(100).optional().nullable(),
    sizeBytes: z.number().int().nonnegative().optional().nullable(),
    // P2-2: 動画ポスター (ImageKit 変換 URL。無ければ null)。
    posterUrl: imageUrlSchema.optional().nullable(),
  })
  .optional()
  .nullable();

// P1-9: 投稿の編集 (本文・画像・公開範囲・返信制限・センシティブ)。引用・投票は編集対象外 (作成時のまま)。
export const postEditSchema = z.object({
  content: z.string().trim().max(500).regex(forbiddenControlChars).optional(),
  images: imageUrlsSchema.optional(),
  visibility: z.string().optional(),
  attachmentMeta: attachmentMetaSchema,
  // 11:41 #4: 返信制限・センシティブも編集できるようにする (作成時と同じ選択肢)。
  replyPolicy: z.enum(["everyone", "following", "mentioned"]).optional(),
  isSensitive: z.boolean().optional(),
});

export const postCreateSchema = z
  .object({
    content: z.string().trim().max(500).regex(forbiddenControlChars).default(""),
  // AI Studio回答カード用の全文。一般投稿の本文とは別に保存する。
  aiAnswer: z.string().trim().min(1).max(8000).regex(forbiddenControlChars).optional().nullable(),
  // 2026-11-17 11:41 #2: aiAnswer の出所トークン (/api/ai/chat が
  // サーバー発行する HMAC。無い・不一致の aiAnswer は投稿ルートで拒否する)。
  aiAnswerToken: z.string().max(256).optional().nullable(),
  images: imageUrlsSchema,
  imageUrl: imageUrlSchema.optional().nullable(),
  // P1-2: 添付メタデータ。images に含まれない URL のものはサーバー側で落とす。
  attachmentMeta: attachmentMetaSchema,
  quotePostId: z.string().cuid().optional().nullable(),
  quoteMode: z.enum(["normal", "image-only", "none"]).default("normal"),
  isAnnouncement: z.boolean().optional(),
  // センシティブな内容を含む投稿（投稿者が指定）。返信・引用・予約では無指定（false）。
  isSensitive: z.boolean().optional().default(false),
  visibility: z.string().optional(),
  // 返信を許可する範囲（"everyone" | "following" | "mentioned"）。
  replyPolicy: z.enum(["everyone", "following", "mentioned"]).optional().default("everyone"),
  consumeDraftId: z.string().cuid().optional().nullable(),
  // 2026-12-15 連続スイープ 0341 #4: 作成の冪等キー。同じ送信の再送では
  // 同じキーを使い回す (クライアントが送信内容ごとに生成・保持する)。
  clientRequestId: z.string().min(8).max(128).regex(/^[A-Za-z0-9_-]+$/).optional().nullable(),
  parentId: z.string().cuid().optional().nullable(),
  poll: z
    .object({
      // 2026-11-20 19:41 #2: 質問は UI が「任意」表示のため空を許可する。
      // 従来は safeText(140) (min 1) で、質問なしの投票は投稿全体が 400 になった。
      question: z.string().trim().max(140).regex(forbiddenControlChars, "制御文字は使用できません").default(""),
      options: z.array(safeText(60)).min(2).max(4),
      durationHours: z.number().int().min(1).max(168).default(24),
      multiSelect: z.boolean().default(false),
    })
    .optional()
    .nullable(),
})
  // 日次 11-16 #4: X では投票に画像は付けられない。投票と画像の同時指定は 400 にする。
  // 2026-11-20 03:41 #12: レガシー imageUrl との併用も弾く (images だけ見ると通る)。
  .refine((v) => !(v.poll && ((v.images && v.images.length > 0) || v.imageUrl)), {
    message: "投票と画像は同時に指定できません",
    path: ["poll"],
  })
  // 2026-11-23 0341 #15: 返信に投票は付けられない (UI は返信で投票ボタンを
  // 隠しているが、API 経由では作れてしまっていた。投票＋画像と同じ形の漏れ)。
  .refine((v) => !(v.poll && v.parentId), {
    message: "返信に投票は付けられません",
    path: ["poll"],
  });

export const storyCreateSchema = z.object({
  mediaUrl: imageUrlSchema.optional().nullable(),
  mediaType: z.enum(["image", "video"]).default("image"),
  caption: z.string().trim().max(200).regex(forbiddenControlChars).optional().nullable(),
  // P1-2: 動画メタデータ (クライアントの事前チェックで取得したもの)
  meta: storyMetaSchema,
  // テキストストーリーの既定グラデーションは40文字を超えるため、
  // 長さだけで弾かず、安全なhexカラーのlinear-gradient形式に限定する。
  bgColor: z.string().trim().max(160).regex(/^linear-gradient\(135deg,(?:#[0-9a-fA-F]{6},){1,3}#[0-9a-fA-F]{6}\)$/).optional().nullable(),
  visibility: z.enum(["public", "followers", "close"]).default("public"),
});

export const noteCreateSchema = z.object({
  text: safeText(60),
  // GIF は GIPHY ピッカー (/api/gifs) が返す media.giphy.com の URL のみ。
  // 任意ホストを許すとノートを見た全員のブラウザが攻撃者サーバーへ GET する
  // (トラッキングピクセル。投稿画像の isAllowedPostImageUrl と同じ理由)。
  // 空文字は null 扱い (GIF 解除)。
  gifUrl: z
    .preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? null : v),
      z
        .string()
        .trim()
        .max(2048)
        .refine((u) => {
          try {
            const parsed = new URL(u);
            if (parsed.protocol !== "https:") return false;
            if (parsed.username || parsed.password) return false;
            // 2026-12-15 連続スイープ 0141 #8/#9: %2f/%5c/%2e 含みパスと
            // 原寸レンディションは拒否し、縮小レンディションのみ許可
            // (投稿画像側 isAllowedPostImageUrl と同型。ポート 443 限定も
            // isAllowedGiphyMediaUrl 内で検査する)。
            if (/%(?:2f|5c|2e)/i.test(u.split(/[?#]/)[0])) return false;
            return isAllowedGiphyMediaUrl(parsed);
          } catch {
            return false;
          }
        }, "GIPHY の GIF URL を指定してください")
        .nullable(),
    )
    .optional()
    .nullable(),
  // 曲 id は音楽ライブラリに存在するものだけ。存在確認は API 側で動的に行う
  // (zod にはライブラリ全体を載せない)。空文字は null 扱い (曲解除)。
  songId: z
    .preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? null : v),
      z.string().trim().min(1).max(100).nullable(),
    )
    .optional()
    .nullable(),
  visibility: z.enum(["followers", "close"]).default("followers"),
});

export const dmCreateSchema = z.object({
  content: z.string().trim().max(2000).regex(forbiddenControlChars).default(""),
  images: imageUrlsSchema,
  imageUrl: imageUrlSchema.optional().nullable(),
  replyToId: z.string().cuid().optional().nullable(),
  // 2026-12-15 連続スイープ 0541 DM #5: 冪等キー (クライアント生成)。
  clientMessageId: z
    .string()
    .trim()
    .min(8)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional()
    .nullable(),
});

// 2026-12-15 連続スイープ 0941 B班 #1: DM/グループ専用。dm/ フォルダの
// 添付を許可する。チャンネル送信・webhook・bot は公開判定の
// dmCreateSchema のまま使い、dm/ 画像をチャンネルへ流用できないようにする。
export const dmPrivateCreateSchema = dmCreateSchema.extend({
  images: dmImageUrlsSchema,
  imageUrl: dmImageUrlSchema.optional().nullable(),
});

// リストのバナー URL: 公開リスト閲覧者全員のブラウザが読み込むため、
// 投稿画像と同じく ImageKit + Giphy のみに限定する
// (B1 2026-11-21 01:41 #6。旧: safeHref + https 限定で任意ホストが通り、
// バナーがトラッキングピクセルになった)。
export const bannerUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((v) => isAllowedPostImageUrl(v), "ImageKit または Giphy の画像 URL を指定してください");

// P2-3: ユーザーリスト (名前・説明) とハイライト (タイトル)。
// リストもハイライトも所有者だけが作成・編集・削除できる。
export const userListCreateSchema = z.object({
  name: z.string().trim().min(1).max(50).regex(forbiddenControlChars),
  description: z.string().trim().max(200).regex(forbiddenControlChars).optional().nullable(),
  isPublic: z.boolean().optional(),
  bannerUrl: bannerUrlSchema.optional().nullable(),
});

export const userListPatchSchema = z.object({
  name: z.string().trim().min(1).max(50).regex(forbiddenControlChars).optional(),
  description: z.string().trim().max(200).regex(forbiddenControlChars).optional().nullable(),
  isPublic: z.boolean().optional(),
  bannerUrl: bannerUrlSchema.optional().nullable(),
});

export const highlightCreateSchema = z.object({
  title: z.string().trim().min(1).max(30).regex(forbiddenControlChars),
  storyIds: z.array(z.string().cuid()).min(1).max(50),
});

export const highlightPatchSchema = z.object({
  title: z.string().trim().min(1).max(30).regex(forbiddenControlChars).optional(),
  coverStoryId: z.string().cuid().optional().nullable(),
});

// ---- Wiki (2026-12-09 Team A) ----
// slug は URL 用の英数・ハイフン小文字 (例: "smash-bros")。
export const wikiSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug は英小文字・数字・ハイフンのみで指定してください");

export const wikiPageCreateSchema = z.object({
  title: z.string().trim().min(1).max(100).regex(forbiddenControlChars, "制御文字は使用できません"),
  slug: wikiSlugSchema.optional(),
  content: z.string().trim().min(1).max(50000).regex(forbiddenControlChars, "制御文字は使用できません"),
  summary: z.string().trim().max(200).regex(forbiddenControlChars, "制御文字は使用できません").optional().nullable(),
});

export const wikiPageUpdateSchema = z.object({
  content: z.string().trim().min(1).max(50000).regex(forbiddenControlChars, "制御文字は使用できません").optional(),
  summary: z.string().trim().max(200).regex(forbiddenControlChars, "制御文字は使用できません").optional().nullable(),
  editSummary: z.string().trim().max(200).regex(forbiddenControlChars, "制御文字は使用できません").optional().nullable(),
  // 2026-12-11 Wiki 改善第1波: status / title / baseUpdatedAt / isProtected を追加。
  // content 未指定の PATCH (公開・タイトル・保護切替のみ) も受け付ける。
  status: z.enum(["draft", "published"]).optional(),
  title: z.string().trim().min(1).max(100).regex(forbiddenControlChars, "制御文字は使用できません").optional(),
  baseUpdatedAt: z.string().optional(),
  isProtected: z.boolean().optional(),
});

export const wikiRevertSchema = z.object({
  revisionId: z.string().cuid(),
});
