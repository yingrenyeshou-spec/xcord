import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { pushActivityUpdate, pushPresenceSettings } from "@/lib/realtimeNotify";
import { setUserActivities } from "@/lib/activityStore";
import bcrypt from "bcryptjs";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isValidDecorationId, sanitizeBadgeIds } from "@/lib/badges";
import { isRateLimited } from "@/lib/rateLimit";
import { isValidProfileImageUrl } from "@/lib/imagekitUrl";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { bioSchema, forbiddenControlChars, INSTAGRAM_HANDLE_RE, isValidAccentColor, isValidDisplayName, isValidThemeId, passwordSchema } from "@/lib/validation";
import { isReservedUsername } from "@/lib/reserved-paths";
import { isUsernameReservedForOther, reserveDeletedUsername, reserveOldUsername } from "@/lib/usernameReservation";
import { deleteImageKitAttachments } from "@/lib/imagekit-server";
import { ensureMutualFollowFriendship } from "@/lib/friends";
import { lockBlockPair } from "@/lib/blockPairLock";
import { lockAccountCredential } from "@/lib/accountCredentialLock";
import { notifyLiveFollow } from "@/lib/liveFollowNotify";

// 2026-12-12 連続スイープ 2341 #24: アバター/バナーに DM添付・動画・
// PDF 等の ImageKit URL を設定できていたため厳格判定を入れた。
// 2026-12-13 連続スイープ 0741 #8: 判定は lib/imagekitUrl.ts の
// isValidProfileImageUrl へ共有し、復旧経路も同じ判定を通す。

const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

const HANDLE_RE = /^[A-Za-z0-9_]{1,50}$/;

// 2026-11-29 連続スイープ 1541 #26: クライアントの normalizeSocialHandle
// (settings/page.tsx) と同じ正規化をサーバー側でも行う。
function normalizeSocialHandleServer(value: string): string {
  return value
    .trim()
    .replace(/^@+/, "")
    .replace(/^https?:\/\/(?:www\.)?(?:x\.com|twitter\.com|instagram\.com)\//i, "")
    .replace(/^@+/, "")
    .replace(/\s/g, "")
    .replace(/[?#].*$/, "")
    .replace(/\/$/, "");
}

// 2026-12-17 日次 #20: GET / PATCH 共通の返却項目。PATCH が全カラム
// (pinned*Ids・progressMigratedAt 等) を返していたため、必要項目に絞る。
const ME_SELECT = {
  id: true,
  username: true,
  displayName: true,
  bio: true,
  location: true,
  website: true,
  birthday: true,
  avatarUrl: true,
  bannerUrl: true,
  xHandle: true,
  instagramHandle: true,
  onboardingDone: true,
  theme: true,
  accentColor: true,
  uiMode: true,
  isPrivate: true,
  hideOnlineStatus: true,
  hideActivity: true,
  status: true,
  customStatus: true,
  avatarDecoration: true,
  badges: true,
  aiPersonaNotes: true,
  createdAt: true,
  isVerified: true,
  isAdmin: true,
  notifyLikes: true,
  notifyReposts: true,
  notifyReplies: true,
  notifyMentions: true,
  notifyFollows: true,
  notifyGameHosted: true,
  notifyAnnouncement: true,
  notifyPosts: true,
  notifyFollowRequests: true,
  notifyQuotes: true,
  notifyGroups: true,
  notifyBanner: true,
  sensitiveVisibility: true,
} as const;

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-07 連続スイープ 1541 #10: PATCH (30回/分) と同じく GET にも
  // 30回/分の制限を付ける。従来は GET だけ無制限だった。
  if (isRateLimited(`me-get:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 相互フォロー同期はここでは行わない（30秒ポーリングの GET が毎回書き込むため）。
  // 同期はログイン時（auth.ts の jwt コールバック）とフォロー成立時（follow ルート）で行う。
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: ME_SELECT,
  });
  // 2026-12-13 連続スイープ 1541 #57: ユーザー行が無いセッション
  // (削除直後など) で null を 200 で返さず、PATCH と同じ 404 にする。
  if (!user) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  return NextResponse.json(user);
}

export async function PATCH(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  // 2026-11-29 連続スイープ 0741 #6（1541 巡で対応）: currentPassword / newPassword が
  // 非文字列だと bcrypt.compare / bcrypt.hash が throw して 500 になる。
  // DELETE 側と同じく、文字列でなければ 400 を返す（数値 123456 は
  // String().length で 6 文字と判定されて素通りしていた）。
  if (body.currentPassword !== undefined && typeof body.currentPassword !== "string") {
    return NextResponse.json({ error: "現在のパスワードが正しくありません" }, { status: 400 });
  }
  if (body.newPassword !== undefined && typeof body.newPassword !== "string") {
    return NextResponse.json({ error: "新しいパスワードが正しくありません" }, { status: 400 });
  }
  // 2026-12-13 連続スイープ 1541 #56: 既知フィールドの型違いを
  // 無言で捨てて部分適用のまま ok:true にしない。型が違う項目が
  // 1つでもあれば全体を 400 にする (未知フィールドは将来互換の
  // ため従来どおり無視する)。null は「クリア」として受け付ける
  // 項目だけ許可する。
  if (typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  }
  const stringFields = ["displayName", "theme", "accentColor", "uiMode", "status", "aiPersonaNotes", "sensitiveVisibility", "username"] as const;
  const nullableStringFields = ["bio", "location", "website", "birthday", "avatarUrl", "bannerUrl", "xHandle", "instagramHandle", "customStatus", "avatarDecoration"] as const;
  const booleanFields = ["isPrivate", "hideOnlineStatus", "hideActivity", "notifyLikes", "notifyReposts", "notifyReplies", "notifyMentions", "notifyFollows", "notifyGameHosted", "notifyAnnouncement", "notifyPosts", "notifyFollowRequests", "notifyQuotes", "notifyGroups", "notifyBanner"] as const;
  for (const key of stringFields) {
    if (body[key] !== undefined && typeof body[key] !== "string") {
      return NextResponse.json({ error: `${key} の形式が不正です` }, { status: 400 });
    }
  }
  for (const key of nullableStringFields) {
    if (body[key] !== undefined && body[key] !== null && typeof body[key] !== "string") {
      return NextResponse.json({ error: `${key} の形式が不正です` }, { status: 400 });
    }
  }
  for (const key of booleanFields) {
    if (body[key] !== undefined && typeof body[key] !== "boolean") {
      return NextResponse.json({ error: `${key} の形式が不正です` }, { status: 400 });
    }
  }
  if (body.badges !== undefined && (!Array.isArray(body.badges) || body.badges.some((b: unknown) => typeof b !== "string"))) {
    return NextResponse.json({ error: "badges の形式が不正です" }, { status: 400 });
  }
  // 2026-11-29 連続スイープ 2341 #34: body 検証（パース＋必須フィールド
  // の存在確認）をレート制限より前に移す。従来は空／不正なリクエストでも
  // 30回/分の枠を消費していた。認証チェックの順序は変えない。
  // プロフィール更新は DB 書き込みを伴うため、1分に30回まで。
  if (isRateLimited(`me:patch:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "更新回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const data: any = {};
  if (typeof body.displayName === "string") {
    // 2026-12-08 連続スイープ 0741 #1: 他項目と同じく trim し、trim 後
    // 空文字は 400 にする。従来は生値のまま保存され、空白だけの表示名が
    // 通ってプロフィール名とアバターのイニシャルが空白になった。
    // 2026-11-29 連続スイープ 1541 #25: 上限超過は 400 にする（従来は黙って切り捨て）。
    const v = body.displayName.trim();
    if (v.length === 0) return NextResponse.json({ error: "表示名を入力してください" }, { status: 400 });
    if (v.length > 30) return NextResponse.json({ error: "表示名は30文字までです" }, { status: 400 });
    if (!forbiddenControlChars.test(v)) return NextResponse.json({ error: "表示名に制御文字は使用できません" }, { status: 400 });
    // 2026-12-17 日次 #20: ゼロ幅文字だけ・改行入りの表示名を弾く。
    if (!isValidDisplayName(v)) return NextResponse.json({ error: "表示名に使用できない文字が含まれています" }, { status: 400 });
    data.displayName = v;
  }
  if (typeof body.bio === "string") {
    // 2026-11-29 連続スイープ 1541 #25: 上限超過は 400 にする（従来は黙って切り捨て）。
    if (body.bio.trim().length > 160) return NextResponse.json({ error: "自己紹介は160文字までです" }, { status: 400 });
    const parsed = bioSchema.safeParse(body.bio);
    if (!parsed.success) return NextResponse.json({ error: "自己紹介に制御文字は使用できません" }, { status: 400 });
    data.bio = parsed.data ?? null;
  } else if (body.bio === null) {
    data.bio = null;
  }
  if (typeof body.location === "string") {
    // 2026-11-29 連続スイープ 1541 #25: 上限超過は 400 にする（従来は黙って切り捨て）。
    if (body.location.trim().length > 50) return NextResponse.json({ error: "場所は50文字までです" }, { status: 400 });
    const v = body.location.trim() || null;
    if (v !== null && !forbiddenControlChars.test(v)) return NextResponse.json({ error: "場所に制御文字は使用できません" }, { status: 400 });
    data.location = v;
  } else if (body.location === null) {
    data.location = null;
  }
  if (typeof body.website === "string") {
    // 2026-11-29 連続スイープ 1541 #25: 上限超過は 400 にする（従来は黙って切り捨て）。
    if (body.website.trim().length > 100) return NextResponse.json({ error: "ウェブサイトは100文字までです" }, { status: 400 });
    const w = body.website.trim();
    // 2026-11-27 連続スイープ #27: website にも他の項目と同じ制御文字チェックを付ける。
    if (w && !forbiddenControlChars.test(w)) return NextResponse.json({ error: "ウェブサイトに制御文字は使用できません" }, { status: 400 });
    // 2026-11-29 連続スイープ 1541 #26: new URL() + http(s) チェックで不正な URL は 400 にする。
    // スキーム無しは従来どおり https:// を付けて検証する。
    if (w) {
      // 2026-12-16 連続スイープ 0741 #4: 大文字スキーム
      // (HTTP://example.com) を https://HTTP://... にしない。
      const schemeMatch = w.match(/^https?:\/\//i);
      const candidate = schemeMatch
        ? schemeMatch[0].toLowerCase() + w.slice(schemeMatch[0].length)
        : `https://${w}`;
      let parsedUrl: URL | null = null;
      try { parsedUrl = new URL(candidate); } catch { parsedUrl = null; }
      if (!parsedUrl || (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") || !parsedUrl.hostname || parsedUrl.username || parsedUrl.password) {
        return NextResponse.json({ error: "ウェブサイトのURLが正しくありません" }, { status: 400 });
      }
      data.website = candidate;
    } else {
      data.website = null;
    }
  } else if (body.website === null) {
    data.website = null;
  }
  if (typeof body.birthday === "string" || body.birthday === null) {
    if (body.birthday === null) data.birthday = null;
    else {
      // 2026-11-29 連続スイープ 1541 #3: YYYY-MM-DD 形式以外は 400 で拒否する。
      // 従来は厳密チェックが YYYY-MM-DD のときだけ走り、"2020/02/30" や
      // "Feb 30 2020" が new Date() の繰り上がりで 2020-03-01 として保存されていた。
      // 年齢 13〜120 歳の範囲も要求する（13歳未満・120歳超は 400）。
      const dateOnly = body.birthday.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!dateOnly) return NextResponse.json({ error: "誕生日が正しくありません" }, { status: 400 });
      const [, y, m, day] = dateOnly;
      const year = Number(y), month = Number(m), date = Number(day);
      const check = new Date(Date.UTC(year, month - 1, date));
      if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== date) {
        return NextResponse.json({ error: "誕生日が正しくありません" }, { status: 400 });
      }
      const d = check;
      // 2026-12-16 連続スイープ 0741 #5: 年齢判定は Asia/Tokyo の
      // 日付で行う (UTC 基準だと JST 誕生日当日の朝まで判定がずれた)。
      const jstParts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
      }).formatToParts(new Date());
      const jst = Object.fromEntries(jstParts.map((part) => [part.type, Number(part.value)]));
      if (year > jst.year || (year === jst.year && (month > jst.month || (month === jst.month && date > jst.day)))) {
        return NextResponse.json({ error: "誕生日に未来の日付は指定できません" }, { status: 400 });
      }
      let age = jst.year - year;
      if (jst.month < month || (jst.month === month && jst.day < date)) age -= 1;
      if (age < 13 || age > 120) return NextResponse.json({ error: "誕生日が正しくありません" }, { status: 400 });
      data.birthday = d;
    }
  }
  // 2026-11-20 07:41 #1: avatarUrl / bannerUrl は ImageKit (+Giphy) ホスト限定。
  // 任意の外部ホストを許すと、プロフィール・アバターを見る全員のブラウザが
  // 攻撃者サーバーへ GET し、IP・UA・閲覧時刻が漏れる (トラッキングピクセル)。
  // アップロード経路は既に ImageKit 経由のため UI の動線は壊れない。
  // 空文字はクリア (null)。許可外ホストは 400 で拒否する。
  // 2026-11-26 日次 #2: B1以前に保存された任意ホストのアバター／バナーを
  // 持つユーザーが、表示名だけの変更でも 400 で弾かれてプロフィール編集が
  // 全面不能になっていた。未変更の既存値（DBに残っている値そのもの）は
  // allowlist 対象外にする。変更した値だけ従来どおり検証する。
  // （0741 #1 の allowlist 化そのものは維持し、変更時のみ弾く。）
  let currentUrls: { avatarUrl: string | null; bannerUrl: string | null } | null = null;
  const getCurrentUrls = async () => {
    if (!currentUrls) {
      currentUrls = await prisma.user.findUnique({ where: { id: session.user.id }, select: { avatarUrl: true, bannerUrl: true } });
    }
    return currentUrls;
  };
  if (typeof body.avatarUrl === "string") {
    const v = body.avatarUrl.trim();
    // 2026-11-29 連続スイープ 1541 #25: 上限超過は 400 にする（従来は黙って切り捨て）。
    // 未変更の既存値（DBに残っている値そのもの）は従来どおり通す。
    if (v.length > 1000) {
      const cur = await getCurrentUrls();
      if (!cur || cur.avatarUrl !== v) return NextResponse.json({ error: "アバター画像のURLが長すぎます" }, { status: 400 });
    }
    if (v === "") data.avatarUrl = null;
    else {
      const cur = await getCurrentUrls();
      if (cur && cur.avatarUrl === v) {
        // 未変更の既存値は通す（書き換えないので data には入れない）。
      } else if (!isValidProfileImageUrl(v)) return NextResponse.json({ error: "アバター画像はアップロードした画像を指定してください" }, { status: 400 });
      else data.avatarUrl = v;
    }
  } else if (body.avatarUrl === null) {
    data.avatarUrl = null;
  }
  if (typeof body.bannerUrl === "string") {
    const v = body.bannerUrl.trim();
    // 2026-11-29 連続スイープ 1541 #25: 上限超過は 400 にする（従来は黙って切り捨て）。
    // 未変更の既存値（DBに残っている値そのもの）は従来どおり通す。
    if (v.length > 1000) {
      const cur = await getCurrentUrls();
      if (!cur || cur.bannerUrl !== v) return NextResponse.json({ error: "バナー画像のURLが長すぎます" }, { status: 400 });
    }
    if (v === "") data.bannerUrl = null;
    else {
      const cur = await getCurrentUrls();
      if (cur && cur.bannerUrl === v) {
        // 未変更の既存値は通す（書き換えないので data には入れない）。
      } else if (!isValidProfileImageUrl(v)) return NextResponse.json({ error: "バナー画像はアップロードした画像を指定してください" }, { status: 400 });
      else data.bannerUrl = v;
    }
  } else if (body.bannerUrl === null) {
    data.bannerUrl = null;
  }
  // 2026-11-29 連続スイープ 1541 #26: ハンドルもクライアントと同じ正規化をサーバー側で行い、
  // 文字種 ^[A-Za-z0-9_]{1,50}$ を要求する。#25 と整合し、50 文字超も 400 にする
  // （従来は trim／@除去／slice のみで、空白・?#・末尾 / 入りも通っていた）。
  if (typeof body.xHandle === "string" || body.xHandle === null) {
    const raw = body.xHandle === null ? "" : normalizeSocialHandleServer(body.xHandle);
    if (raw.length > 50) return NextResponse.json({ error: "Xハンドルは50文字までです" }, { status: 400 });
    const v = raw || null;
    if (v !== null && !HANDLE_RE.test(v)) return NextResponse.json({ error: "Xハンドルは英数字と _ のみ使用できます" }, { status: 400 });
    if (v !== null && !forbiddenControlChars.test(v)) return NextResponse.json({ error: "Xハンドルに制御文字は使用できません" }, { status: 400 });
    data.xHandle = v;
  }
  if (typeof body.instagramHandle === "string" || body.instagramHandle === null) {
    const raw = body.instagramHandle === null ? "" : normalizeSocialHandleServer(body.instagramHandle);
    if (raw.length > 50) return NextResponse.json({ error: "Instagramハンドルは50文字までです" }, { status: 400 });
    const v = raw || null;
    // 2026-12-17 日次 #13: Instagram はピリオド入り可 (専用正規表現)。
    if (v !== null && !INSTAGRAM_HANDLE_RE.test(v)) return NextResponse.json({ error: "Instagramハンドルは英数字と _ と . のみ使用できます" }, { status: 400 });
    if (v !== null && !forbiddenControlChars.test(v)) return NextResponse.json({ error: "Instagramハンドルに制御文字は使用できません" }, { status: 400 });
    data.instagramHandle = v;
  }
  // theme は既定の6種のみ、accentColor は #RRGGBB 形式のみ。
  // 任意の文字列を許すと、プロフィールカードの linear-gradient() 補間経由で
  // CSS インジェクション (url() による他サーバーへの GET = トラッキング) が成立する。
  if (typeof body.theme === "string") {
    if (!isValidThemeId(body.theme)) return NextResponse.json({ error: "テーマが不正です" }, { status: 400 });
    data.theme = body.theme;
  }
  if (typeof body.accentColor === "string") {
    if (!isValidAccentColor(body.accentColor)) return NextResponse.json({ error: "アクセントカラーは #RRGGBB 形式で指定してください" }, { status: 400 });
    data.accentColor = body.accentColor;
  }
  // 2026-11-28 0741 #5: 不正な enum 値は 400 を返す (従来は無言で
  // 捨てていた。theme は既に同じ扱いで 400 を返す)。
  if (typeof body.uiMode === "string") {
    if (!["discord", "x", "hybrid"].includes(body.uiMode)) return NextResponse.json({ error: "UIモードが不正です" }, { status: 400 });
    data.uiMode = body.uiMode;
  }
  if (typeof body.isPrivate === "boolean") data.isPrivate = body.isPrivate;
  if (typeof body.hideOnlineStatus === "boolean") data.hideOnlineStatus = body.hideOnlineStatus;
  // 2026-12-10 連続スイープ 1541 #1: 「アクティビティを公開しない」を
  // サーバー側 (User.hideActivity) で持つ。従来は端末ローカルのみで、
  // 他端末からはアクティビティが配信され続けた。hideOnlineStatus と同形。
  if (typeof body.hideActivity === "boolean") data.hideActivity = body.hideActivity;
  if (typeof body.status === "string") {
    if (!["online", "idle", "dnd"].includes(body.status)) return NextResponse.json({ error: "ステータスが不正です" }, { status: 400 });
    data.status = body.status;
  }
  if (typeof body.customStatus === "string") {
    // 2026-11-29 連続スイープ 1541 #25: 上限超過は 400 にする（従来は黙って切り捨て）。
    if (body.customStatus.trim().length > 100) return NextResponse.json({ error: "ステータスは100文字までです" }, { status: 400 });
    const v = body.customStatus.trim() || null;
    if (v !== null && !forbiddenControlChars.test(v)) return NextResponse.json({ error: "ステータスに制御文字は使用できません" }, { status: 400 });
    data.customStatus = v;
  } else if (body.customStatus === null) {
    data.customStatus = null;
  }
  if (typeof body.aiPersonaNotes === "string") {
    // 2026-11-29 連続スイープ 1541 #25: 上限超過は 400 にする（従来は黙って切り捨て）。
    if (body.aiPersonaNotes.length > 12000) return NextResponse.json({ error: "AI向けデータは12000文字までです" }, { status: 400 });
    const v = body.aiPersonaNotes;
    if (!forbiddenControlChars.test(v)) return NextResponse.json({ error: "AI向けデータに制御文字は使用できません" }, { status: 400 });
    data.aiPersonaNotes = v;
  }
  if (typeof body.avatarDecoration === "string" || body.avatarDecoration === null) {
    // 2026-12-13 連続スイープ 1541 #56: 不正なデコレーション ID も
    // theme 等の enum と同じく 400 にする (従来は無言で捨てて
    // ok:true だった)。null は明示の解除として残す。
    if (body.avatarDecoration !== null && !isValidDecorationId(body.avatarDecoration)) {
      return NextResponse.json({ error: "デコレーションが不正です" }, { status: 400 });
    }
    data.avatarDecoration = body.avatarDecoration;
  }
  if (Array.isArray(body.badges)) data.badges = sanitizeBadgeIds(body.badges);
  for (const key of ["notifyLikes", "notifyReposts", "notifyReplies", "notifyMentions", "notifyFollows", "notifyGameHosted", "notifyAnnouncement", "notifyPosts", "notifyFollowRequests", "notifyQuotes", "notifyGroups", "notifyBanner"] as const) {
    if (typeof body[key] === "boolean") data[key] = body[key];
  }
  if (typeof body.sensitiveVisibility === "string") {
    if (!["show", "blur", "hide"].includes(body.sensitiveVisibility)) return NextResponse.json({ error: "表示設定が不正です" }, { status: 400 });
    data.sensitiveVisibility = body.sensitiveVisibility;
  }

  const requestedUsername = typeof body.username === "string" ? body.username.trim().toLowerCase() : null;
  const wantsPasswordChange = !!body.newPassword;

  // 2026-11-29 連続スイープ 2341 #35: 現在名と同じ username は改名なし
  // として扱い、パスワードチェックをスキップする。従来は非空なら
  // wantsUsernameChange が true になり、変更がないのに現在のパスワードを
  // 要求して 400 になっていた。スキップの範囲はユーザー名が現在と同一の
  // 場合に限定し、他のフィールドのパスワード要求ルールは変えない。
  // 判定に me.username が要るため、username 指定時はここで me を読む。
  let me: any = null;
  let wantsUsernameChange = false;
  if (requestedUsername) {
    me = await prisma.user.findUnique({ where: { id: session.user.id } });
    if (!me) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
    wantsUsernameChange = requestedUsername !== me.username;
  }

  // パスワード変更は currentPassword の総当たりを防ぐため、1時間に5回まで。
  // 2026-12-12 連続スイープ 2341 #3: username 変更時の照合にも同じ
  // 再認証バケットを適用する。従来は改名経路が PATCH 全体の 30回/分
  // だけで、セッション奪取者が推測パスワードを 1,800回/時試行できた。
  if ((wantsPasswordChange || wantsUsernameChange) && isRateLimited(`password-change:${session.user.id}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "パスワード変更の試行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  if (wantsUsernameChange || wantsPasswordChange) {
    if (!me) {
      me = await prisma.user.findUnique({ where: { id: session.user.id } });
      if (!me) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
    }
    const ok = await bcrypt.compare(body.currentPassword || "", me.passwordHash);
    if (!ok) return NextResponse.json({ error: "現在のパスワードが違います" }, { status: 400 });
  }

  if (requestedUsername && me && requestedUsername !== me.username) {
    if (!USERNAME_RE.test(requestedUsername)) {
      return NextResponse.json({ error: "ユーザー名は英小文字・数字・_ の3〜20文字で入力してください" }, { status: 400 });
    }
    // 2026-12-12 連続スイープ 2341 #23: 予約語 (admin/support/everyone
    // 等) と、他ユーザーの旧名予約中 (30日) の名前は使えない。
    if (isReservedUsername(requestedUsername)) {
      return NextResponse.json({ error: "そのユーザー名は使用できません" }, { status: 400 });
    }
    const exists = await prisma.user.findUnique({ where: { username: requestedUsername }, select: { id: true } });
    if (exists && exists.id !== session.user.id) {
      return NextResponse.json({ error: "そのユーザー名は既に使われています" }, { status: 400 });
    }
    if (await isUsernameReservedForOther(requestedUsername, session.user.id)) {
      return NextResponse.json({ error: "そのユーザー名はしばらく使用できません" }, { status: 400 });
    }
    data.username = requestedUsername;
  }

  if (body.newPassword) {
    // 2026-11-29 連続スイープ 1541 #5: passwordSchema（min 8・max 128）を適用する。
    // 従来は下限 6 文字のみで上限がなく、bcrypt が 72 バイト超を黙って切り捨てて
    // 末尾だけ違う長いパスワード同士が同じハッシュで認証できていた。
    // 非文字列は上の 0741 #6 チェックで既に 400 済みのため、ここでは文字列として扱える。
    if (!passwordSchema.safeParse(body.newPassword).success) {
      return NextResponse.json({ error: "パスワードは8文字以上128文字以内・72バイト以内で入力してください" }, { status: 400 });
    }
    // 2026-12-10 日次 #4: 現在のパスワードと同じ新パスワードは 400 にする。
    // 従来は通って「変更した」表示が出るのに実質無変更で、他端末が全て
    // ログアウトし変更枠も1回消費した。現パスワードの照合は上で済んで
    // いるため、この比較は推測オラクルにならない（照合前に置くと現在の
    // パスワードを知らない攻撃者の推測オラクルになるため置かない）。
    if (await bcrypt.compare(body.newPassword, me.passwordHash)) {
      return NextResponse.json({ error: "新しいパスワードが現在のものと同じです" }, { status: 400 });
    }
    data.passwordHash = await bcrypt.hash(body.newPassword, 10);
  }

  // 2026-11-27 連続スイープ #12: 空／無効のみのボディでは data が {} になり
  // Prisma の検証エラーで 500 になるため、更新項目が無ければ 400 を返す。
  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "変更する項目がありません" }, { status: 400 });
  }

  // 2026-12-12 連続スイープ 2341 #6: user.update・公開化時の一括承認・
  // パスワード変更時のセッション失効を単一トランザクションにする。
  // 2026-12-13 連続スイープ 1541 #34/#35/K2: 現在値 (username・
  // passwordHash・isPrivate・旧アバター/バナー) は Tx 内で読み直す。
  // 改名・パスワード変更は「照合した時点の username/passwordHash」
  // を条件にした updateMany (CAS) で行い、並行 PATCH が先に変えて
  // いたら 409 にする (後勝ち上書き・旧名予約の取りこぼし防止)。
  // 鍵解除の一括承認はミュート・ブロック相手を除外し、承認後に
  // 相互フォローのフレンド同期を行う。
  // 2026-12-15 連続スイープ 0741 #3: 改名時は Tx の前に旧 username
  // を本人名義で予約する。従来はコミット後・フレンド同期後だった
  // ため、予約前に第三者が旧名で登録/改名して即時なりすましできる
  // 窓があった (削除経路は事前予約済み)。Tx が失敗しても本人の
  // 現在名の予約が残るだけで害はない (本人の改名戻しは通る)。
  // 予約失敗時は従来どおりコミット後に再試行し、成否を応答に含める。
  let oldUsernameReserved = false;
  if (data.username && me?.username && me.username !== data.username) {
    oldUsernameReserved = await reserveOldUsername(String(me.username), session.user.id);
  }
  let updated: any;
  let previousUrls: { avatarUrl: string | null; bannerUrl: string | null } | null = null;
  let approvedRequesterIds: string[] = [];
  try {
    const txResult = await prisma.$transaction(async (tx) => {
      // 2026-12-13 連続スイープ 2341 #2: パスワード変更時は認証情報
      // ロックを先に取る。トークン発行・activate・端末ログアウトも
      // 同じロック内で再確認するため、失効コミット後に有効な
      // トークン／セッションが作られる競合を塞ぐ。
      if (body.newPassword) await lockAccountCredential(tx, session.user.id);
      const current = await tx.user.findUnique({
        where: { id: session.user.id },
        select: { username: true, passwordHash: true, isPrivate: true, avatarUrl: true, bannerUrl: true },
      });
      if (!current) throw new Error("ME_NOT_FOUND");
      const sensitiveChange = !!(data.username || body.newPassword);
      if (sensitiveChange && me && (current.username !== me.username || current.passwordHash !== me.passwordHash)) {
        throw new Error("ME_CONFLICT");
      }
      const where: any = { id: session.user.id };
      if (sensitiveChange && me) {
        where.username = me.username;
        where.passwordHash = me.passwordHash;
      }
      const res = await tx.user.updateMany({ where, data });
      if (res.count === 0) {
        const stillThere = await tx.user.findUnique({ where: { id: session.user.id }, select: { id: true } });
        throw new Error(stillThere ? "ME_CONFLICT" : "ME_NOT_FOUND");
      }
      const user = await tx.user.findUnique({ where: { id: session.user.id }, select: ME_SELECT });
      if (!user) throw new Error("ME_NOT_FOUND");
      const approvedIds: string[] = [];
      // 2026-11-20 07:41 #4: 鍵解除 (公開化) したら、残っている
      // フォロー申請を承認する (Follow 化して申請行を消す)。
      // 通知は送らない (公開化という本人の操作による一括承認のため)。
      // K2: 自分がミュートしている相手・ブロック関係の相手の申請は
      // 一括承認の対象から外し、pending のまま残す。
      if (body.isPrivate === false && current.isPrivate) {
        // 2026-12-13 連続スイープ 2341 #4: 申請者ごとに block-pair
        // ロックを取る (申請者 ID 順で取得しデッドロックを避ける)。
        // 従来はロックなしで、ブロック掃除の後に一括承認が走ると
        // ブロック相手がフォロワー化して復活した。ロック取得後に
        // pending を読み直し、ブロック確認もロック内で行う。
        const pendingRequesters = await tx.followRequest.findMany({
          where: { targetId: session.user.id, status: "pending" },
          select: { requesterId: true },
        });
        const lockedRequesterIds = new Set(pendingRequesters.map((pend) => pend.requesterId));
        for (const requesterId of [...lockedRequesterIds].sort()) {
          await lockBlockPair(tx, session.user.id, requesterId);
        }
        // ロック取得後に届いた新規申請は今回の一括承認対象にしない
        // (その申請者との block-pair ロックを持っていないため。
        // pending のまま残し、手動承認／再フォローに任せる)。
        const pendings = (await tx.followRequest.findMany({
          where: { targetId: session.user.id, status: "pending" },
          select: { id: true, requesterId: true },
        })).filter((pend) => lockedRequesterIds.has(pend.requesterId));
        if (pendings.length > 0) {
          const requesterIds = pendings.map((pend) => pend.requesterId);
          const [mutes, blocks] = await Promise.all([
            tx.mute.findMany({
              where: { muterId: session.user.id, mutedId: { in: requesterIds } },
              select: { mutedId: true },
            }),
            tx.block.findMany({
              where: {
                OR: [
                  { blockerId: session.user.id, blockedId: { in: requesterIds } },
                  { blockedId: session.user.id, blockerId: { in: requesterIds } },
                ],
              },
              select: { blockerId: true, blockedId: true },
            }),
          ]);
          const excluded = new Set<string>([
            ...mutes.map((m) => m.mutedId),
            ...blocks.map((b) => (b.blockerId === session.user.id ? b.blockedId : b.blockerId)),
          ]);
          const targets = pendings.filter((pend) => !excluded.has(pend.requesterId));
          if (targets.length > 0) {
            await tx.follow.createMany({
              data: targets.map((pend) => ({ followerId: pend.requesterId, followingId: session.user.id })),
              skipDuplicates: true,
            });
            await tx.followRequest.deleteMany({ where: { id: { in: targets.map((pend) => pend.id) } } });
            // 承認済みになった申請の follow_request 通知行も消す。
            await tx.notification.deleteMany({
              where: {
                type: "follow_request",
                recipientId: session.user.id,
                actorId: { in: targets.map((pend) => pend.requesterId) },
              },
            });
            approvedIds.push(...targets.map((pend) => pend.requesterId));
          }
        }
      }
      if (body.newPassword) {
        // パスワード変更時は、他の端末のログインセッションとアカウント
        // 切替トークンをすべて無効化する。現在のセッションだけは残す。
        const currentSid = (session.user as any).sid as string | undefined;
        await tx.loginSession.deleteMany({
          where: currentSid
            ? { userId: session.user.id, id: { not: currentSid } }
            : { userId: session.user.id },
        });
        await tx.accountSwitchToken.deleteMany({ where: { userId: session.user.id } });
        // 2026-12-12 連続スイープ 2341 #5: 未使用の復旧コードも失効
        // させる。残すと盗んだセッションで発行したコードがパスワード
        // 変更後も 7 日有効なままになる。
        await tx.accountRecoveryToken.deleteMany({
          where: { userId: session.user.id, usedAt: null },
        });
        // 2026-12-14 連続スイープ 2341 #1: プッシュ購読も全削除する。
        // 残すと失効した他端末へ DM 本文入りの通知が届き続ける。
        // 現端末のローカル購読自体は残るため、設定画面が変更成功後に
        // transferPushToCurrentUser で再登録する (deviceId 付き)。
        await tx.pushSubscription.deleteMany({ where: { userId: session.user.id } });
      } else if (data.username) {
        // 2026-11-22 2341 #1: ユーザー名変更時は未使用の復旧コード行の
        // username も更新する (改名後の復旧を可能にするため)。
        await tx.accountRecoveryToken.updateMany({
          where: { userId: session.user.id, usedAt: null },
          data: { username: data.username },
        });
      }
      return {
        user,
        previousUrls:
          "avatarUrl" in data || "bannerUrl" in data
            ? { avatarUrl: current.avatarUrl, bannerUrl: current.bannerUrl }
            : null,
        approvedIds,
      };
    });
    updated = txResult.user;
    previousUrls = txResult.previousUrls;
    approvedRequesterIds = txResult.approvedIds;
  } catch (err: any) {
    // 2026-12-13 連続スイープ 1541 #57: ユーザー行が無い場合は 404。
    if (err?.message === "ME_NOT_FOUND") {
      return NextResponse.json({ error: "見つかりません" }, { status: 404 });
    }
    // 1541 #34: 並行 PATCH が先に改名・パスワード変更していた場合。
    if (err?.message === "ME_CONFLICT") {
      return NextResponse.json({ error: "他の端末で変更されました。再読み込みしてください" }, { status: 409 });
    }
    // 並走する PATCH が先に同じユーザー名を取った場合 (P2002) は 409 にする (500 にしない)。
    if (err?.code === "P2002") {
      return NextResponse.json({ error: "そのユーザー名は既に使われています" }, { status: 409 });
    }
    throw err;
  }
  // 2026-12-13 連続スイープ 1541 #35: 一括承認で相互フォローに
  // なった相手のフレンド同期 (Friendship 作成・申請状態の同期)。
  // ensureMutualFollowFriendship は全体 prisma を使うため、Follow が
  // コミットされた後に呼ぶ。失敗しても公開化自体は成功扱いにする。
  for (const requesterId of approvedRequesterIds) {
    try {
      await ensureMutualFollowFriendship(session.user.id, requesterId);
    } catch {
      // 同期はログイン時・フォロー成立時にも行われるため握りつぶす。
    }
  }
  // 鍵解除の一括承認で成立したフォローも、配信中なら知らせる。
  // 2026-12-16 連続スイープ 0741 #9: 件数分の連続発火を避け1回に集約する。
  if (approvedRequesterIds.length > 0) {
    await notifyLiveFollow({
      followerId: approvedRequesterIds[0],
      followingId: session.user.id,
      bulkCount: approvedRequesterIds.length,
    });
  }
  // 2026-12-11 連続スイープ 0741 #4: hideActivity を ON にしたら、開いて
  // いる他人の画面に残っているアクティビティを消す合図を送る。
  if (data.hideActivity === true) {
    setUserActivities(session.user.id, []);
    void pushActivityUpdate(session.user.id, [], true);
  }
  // 2026-12-12 連続スイープ 2341 #23: 手放した旧 username を 30日間
  // 予約する (第三者の即時再利用によるなりすまし防止)。
  // 2026-12-13 連続スイープ 1541 #34: 予約に失敗したら応答に含める
  // (従来は握りつぶして ok:true だけ返していた)。
  let usernameReservationFailed = false;
  if (data.username && me?.username && me.username !== data.username && !oldUsernameReserved) {
    // #3: Tx 前の予約が失敗していた場合のみ再試行する。
    usernameReservationFailed = !(await reserveOldUsername(String(me.username), session.user.id));
  }
  // 2026-12-12 連続スイープ 2341 #24: 差し替え/削除された旧アバター・
  // バナーを ImageKit から消す。2026-12-13 連続スイープ 1541 #26:
  // 参照確認は deleteImageKitAttachments 側の共通ヘルパー
  // (isAttachmentUrlReferenced、全モデル横断) に寄せる。従来の
  // User/Post だけの確認ではリストバナー等で使われている同一 URL
  // を消して壊していた。
  if (previousUrls) {
    const staleUrls = Array.from(
      new Set(
        [previousUrls.avatarUrl, previousUrls.bannerUrl].filter(
          (u): u is string => !!u && u !== updated.avatarUrl && u !== updated.bannerUrl
        )
      )
    );
    for (const staleUrl of staleUrls) {
      try {
        await deleteImageKitAttachments([staleUrl]);
      } catch {
        // 旧画像の削除失敗でプロフィール更新自体は失敗させない。
      }
    }
  }
  // 2026-11-22 0741 #3: 改名時に自分の bio・自分へのメンションがある投稿本文・
  // 自分の保存済み検索の `@旧名` / `from:旧名` を新名へ置換する。
  // 置換しないと過去投稿・bio のメンションが 404 リンクになり、
  // `from:旧名` の保存済み検索が 0 件を返す。
  // 2026-11-29 連続スイープ 2341 #13: 書き換えをバッチ化する。従来は
  // postMention 全件→投稿ごとに findUnique＋update を逐次実行し、
  // 全体を try/catch で握りつぶしていた。100 件ずつのチャンクで
  // regexp_replace の一括 UPDATE にし、1000 件で打ち切る。
  // Postgres の正規表現は先読みを使えないため、後続文字を
  // `([^a-zA-Z0-9_]|$)` で取って置換に `\1` で戻す（@旧名2 への誤置換を防ぐ）。
  // 失敗は握りつぶさず mentionRewrite としてレスポンスに返す。
  // バックグラウンドジョブへの移行はしない（同期バッチ化で十分と判断）。
  // 改名自体の成功は維持する（書き換え失敗でも ok: true を返す）。
  let mentionRewrite: { attempted: number; succeeded: number; failed: number } | null = null;
  if (data.username && me?.username && me.username !== data.username) {
    const oldName = String(me.username);
    const newName = String(data.username);
    const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const mentionPattern = `@${escapeRegExp(oldName)}([^a-zA-Z0-9_]|$)`;
    const mentionReplacement = `@${newName}\\1`;
    const MENTION_REWRITE_CHUNK_SIZE = 100;
    const MENTION_REWRITE_MAX_POSTS = 1000;
    let attempted = 0;
    let succeeded = 0;
    let extraFailed = 0;
    // bio は 1 件だけのため従来どおり単発更新する。
    try {
      const cur = await prisma.user.findUnique({ where: { id: session.user.id }, select: { bio: true } });
      if (cur?.bio) {
        const nextBio = cur.bio.replace(new RegExp(`@${escapeRegExp(oldName)}(?![a-zA-Z0-9_])`, "gi"), `@${newName}`);
        if (nextBio !== cur.bio) {
          await prisma.user.update({ where: { id: session.user.id }, data: { bio: nextBio } });
          // 2026-12-17 日次 #20: 応答の user.bio にも書き換え後を
          // 反映する。従来は旧メンション入りの bio が返り、フォームに
          // 戻って次回保存で旧名が復活した。
          updated.bio = nextBio;
        }
      }
    } catch {
      extraFailed += 1;
    }
    try {
      const mentions = await prisma.postMention.findMany({
        where: { userId: session.user.id },
        select: { postId: true },
      });
      const mentionedPostIds = Array.from(new Set(mentions.map((m) => m.postId)));
      attempted = mentionedPostIds.length;
      const targetIds = mentionedPostIds.slice(0, MENTION_REWRITE_MAX_POSTS);
      for (let i = 0; i < targetIds.length; i += MENTION_REWRITE_CHUNK_SIZE) {
        const chunk = targetIds.slice(i, i + MENTION_REWRITE_CHUNK_SIZE);
        try {
          const affected = await prisma.$executeRaw`
            UPDATE "Post"
            SET content = regexp_replace(content, ${mentionPattern}, ${mentionReplacement}, 'gi')
            WHERE id IN (${Prisma.join(chunk)}) AND content ~* ${mentionPattern}`;
          succeeded += Number(affected);
        } catch {
          // このチャンク分は failed に回る（attempted - succeeded で集計）。
        }
      }
      // 保存済み検索は最大 25 件のため 1 回の一括 UPDATE で十分。
      // 2026-12-10 連続スイープ 1541 #5: 裸の `@旧名` も新名へ置換する。
      // コメントの主張どおり `@旧名` / `from:旧名` の両方を書き換える
      // (従来は from: のみで、保存済み検索 `@旧名` が改名後に 0 件になった)。
      // 後続文字ガードは投稿本文の mentionPattern と同じ
      // (`@旧名2`・`@adam` への誤置換を防ぐ)。
      const atPattern = `@${escapeRegExp(oldName)}([^a-zA-Z0-9_]|$)`;
      try {
        const searchPattern = `from:${escapeRegExp(oldName)}([^a-zA-Z0-9_]|$)`;
        await prisma.$executeRaw`
          UPDATE "SavedSearch"
          SET query = regexp_replace(query, ${searchPattern}, ${`from:${newName}\\1`}, 'gi')
          WHERE "userId" = ${session.user.id} AND query ~* ${searchPattern}`;
        await prisma.$executeRaw`
          UPDATE "SavedSearch"
          SET query = regexp_replace(query, ${atPattern}, ${`@${newName}\\1`}, 'gi')
          WHERE "userId" = ${session.user.id} AND query ~* ${atPattern}`;
      } catch {
        extraFailed += 1;
      }
    } catch {
      // postMention の読み取り失敗時は attempted のまま failed に回る。
    }
    mentionRewrite = { attempted, succeeded, failed: attempted - succeeded + extraFailed };
  }
  // 在席情報はAPI(DB)を正として、Socket.IOサーバー側へ直接反映する
  if (typeof data.hideOnlineStatus === "boolean" || typeof data.status === "string") {
    pushPresenceSettings(session.user.id, { hidden: data.hideOnlineStatus, status: data.status });
  }
  // 2026-12-17 日次 #20: updated は ME_SELECT で取得済み
  // (パスワードハッシュ等の全カラム返却をやめる)。
  const safeUser = updated;
  // 2026-11-29 連続スイープ 2341 #13: 改名時のメンション書き換え結果を
  // 返す（失敗があればクライアントに分かるようにする）。
  return NextResponse.json({ ok: true, user: safeUser, ...(mentionRewrite ? { mentionRewrite } : {}), ...(usernameReservationFailed ? { usernameReservationFailed: true } : {}) });
}

// 2026-12-13 連続スイープ 0741 #4: attachmentMeta / story meta /
// extrasDraft の JSON から添付 URL (url・posterUrl・images) を集める。
function collectMetaUrls(meta: unknown, out: (string | null | undefined)[]): void {
  if (!meta || typeof meta !== "object") return;
  if (Array.isArray(meta)) {
    for (const item of meta) collectMetaUrls(item, out);
    return;
  }
  const m = meta as Record<string, unknown>;
  if (typeof m.url === "string") out.push(m.url);
  if (typeof m.posterUrl === "string") out.push(m.posterUrl);
  if (Array.isArray(m.images)) {
    for (const u of m.images) if (typeof u === "string") out.push(u);
  }
  if (m.attachmentMeta) collectMetaUrls(m.attachmentMeta, out);
}

export async function DELETE(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-29 連続スイープ 2341 #34: body 検証（パース＋必須フィールド
  // の存在確認）をレート制限より前に移す。従来は空／不正な DELETE でも
  // 5回/時の枠を消費し、空の DELETE を5回送ると本物の削除が1時間できなく
  // なっていた。認証チェックの順序は変えない。
  let body: any = null;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const currentPassword = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  if (!currentPassword) return NextResponse.json({ error: "現在のパスワードが必要です" }, { status: 400 });
  // パスワード総当たりを防ぐため、1時間に5回まで。
  if (isRateLimited(`account-delete:${session.user.id}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "削除の試行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  const me = await prisma.user.findUnique({ where: { id: session.user.id } });
  if (!me) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const ok = await bcrypt.compare(currentPassword, me.passwordHash);
  if (!ok) return NextResponse.json({ error: "現在のパスワードが違います" }, { status: 400 });

  const myId = session.user.id;
  // 2026-12-13 連続スイープ 1541 #23/#24/#27/#28/#36/#55:
  // 事前チェック (所有サーバーのメンバー数・最後の管理者)・
  // 添付収集・Wiki/トーナメントの譲渡をすべて削除 Tx 内で行う。
  // 従来は判定・収集が Tx 外で、競合で他メンバー入りサーバー/
  // グループごと消えたり添付が残ったりした。対象行 (User・
  // Server・GroupConversation・WikiPage・Tournament) は
  // SELECT ... FOR UPDATE でロックし、メンバー参加・譲渡との
  // 競合を塞ぐ。添付収集は画像あり行だけに絞り、カーソルで
  // 500件ずつチャンク収集する (無制限全件取得の解消)。
  let attachmentUrlsToClean: (string | null | undefined)[] = [];
  let deletedUsername = me.username;
  // 2026-12-14 連続スイープ 2341 #2: 削除 Tx の前に現在 username を
  // 本人 userId で 7 日予約する。Tx 内の生 SQL はテーブル未着地時に
  // Tx 全体を abort させるため外で予約するが、予約→削除の順なら
  // 「削除済みで未予約」の窓は生まれない (予約中も本人の行が存在し、
  // 登録・改名は従来どおり塞がれる)。削除が失敗しても本人の現在名
  // の予約が残るだけで害はない (本人の復旧・改名戻しは通る)。
  let usernameReserved = await reserveDeletedUsername(me.username, myId);
  try {
    const deleteResult = await prisma.$transaction(
      async (tx) => {
        // アカウント削除同士を直列化する (最後の管理者判定のため)。
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"account-delete"}))`;
        const lockedMe = await tx.$queryRaw<Array<{ id: string; username: string; passwordHash: string; isAdmin: boolean; avatarUrl: string | null; bannerUrl: string | null }>>`
          SELECT id, username, "passwordHash", "isAdmin", "avatarUrl", "bannerUrl" FROM "User" WHERE id = ${myId} FOR UPDATE`;
        if (lockedMe.length === 0) throw new Error("DELETE_NOT_FOUND");
        const meRow = lockedMe[0];
        // パスワード照合後に変更されていたら、古いパスワードでの
        // 削除を止める。
        if (meRow.passwordHash !== me.passwordHash) throw new Error("DELETE_PASSWORD_CHANGED");
        // #36: 最後の管理者は削除できない (管理者0人を防ぐ)。
        if (meRow.isAdmin) {
          const admins = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM "User" WHERE "isAdmin" = true FOR UPDATE`;
          if (admins.length <= 1) {
            throw new Error("DELETE_BLOCKED:唯一の管理者のため削除できません。先に他のユーザーを管理者にしてください");
          }
        }
        // 他のメンバーがいるサーバーのオーナーは削除できない。
        // サーバーは ownerId が onDelete: Cascade のため、削除すると
        // サーバーごと消えて他メンバーに影響する。譲渡
        // (/api/servers/[id]/transfer) かサーバー削除を先に行ってもらう。
        // メンバーが自分だけのサーバーはカスケードで一緒に消えて問題ない。
        await tx.$queryRaw`SELECT id FROM "Server" WHERE "ownerId" = ${myId} FOR UPDATE`;
        const ownedServers = await tx.server.findMany({
          where: { ownerId: myId },
          select: { id: true, name: true, iconUrl: true, bannerUrl: true, _count: { select: { members: true } } },
        });
        const blocking = ownedServers.filter((sv) => sv._count.members > 1);
        if (blocking.length > 0) {
          throw new Error(
            `DELETE_BLOCKED:他のメンバーがいるサーバーのオーナーのため削除できません。先にサーバーを譲渡または削除してください: ${blocking.map((sv) => sv.name).slice(0, 3).join("、")}`
          );
        }
        // 自分が作ったグループは作成者を他のメンバーへ譲る (グループ自体は残す)。
        await tx.$queryRaw`SELECT id FROM "GroupConversation" WHERE "creatorId" = ${myId} FOR UPDATE`;
        const createdGroups = await tx.groupConversation.findMany({
          where: { creatorId: myId },
          select: { id: true, iconUrl: true, _count: { select: { members: true } } },
        });

        // ---- 添付 URL のチャンク収集 (#27/#28) ----
        const urls: (string | null | undefined)[] = [
          meRow.avatarUrl,
          meRow.bannerUrl,
          ...ownedServers.filter((sv) => sv._count.members <= 1).flatMap((sv) => [sv.iconUrl, sv.bannerUrl]),
          ...createdGroups.filter((g) => g._count.members <= 1).map((g) => g.iconUrl),
        ];
        const collectChunked = async <T extends { id: string }>(
          fetchPage: (cursor: string | null) => Promise<T[]>,
          pick: (row: T) => void
        ) => {
          let cursor: string | null = null;
          for (;;) {
            const rows = await fetchPage(cursor);
            if (rows.length === 0) break;
            for (const row of rows) pick(row);
            if (rows.length < 500) break;
            cursor = rows[rows.length - 1].id;
          }
        };
        // ゴミ箱入り (deletedAt 付き) の投稿も含めるため deletedAt を明示する
        // (prisma 拡張の自動 deletedAt: null を回避)。
        await collectChunked(
          (cursor) =>
            tx.post.findMany({
              where: {
                authorId: myId,
                AND: [
                  { OR: [{ deletedAt: null }, { deletedAt: { not: null } }] },
                  { OR: [{ imageUrl: { not: null } }, { images: { isEmpty: false } }, { attachmentMeta: { not: Prisma.DbNull } }] },
                ],
                ...(cursor ? { id: { gt: cursor } } : {}),
              },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, imageUrl: true, images: true, attachmentMeta: true },
            }),
          (r) => {
            urls.push(r.imageUrl, ...r.images);
            collectMetaUrls(r.attachmentMeta, urls);
          }
        );
        await collectChunked(
          (cursor) =>
            tx.postEdit.findMany({
              where: { editorId: myId, images: { isEmpty: false }, ...(cursor ? { id: { gt: cursor } } : {}) },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, images: true },
            }),
          (r) => urls.push(...r.images)
        );
        await collectChunked(
          (cursor) =>
            tx.story.findMany({
              where: { authorId: myId, ...(cursor ? { id: { gt: cursor } } : {}) },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, mediaUrl: true, meta: true },
            }),
          (r) => {
            urls.push(r.mediaUrl);
            collectMetaUrls(r.meta, urls);
          }
        );
        await collectChunked(
          (cursor) =>
            tx.directMessage.findMany({
              where: {
                AND: [
                  { OR: [{ senderId: myId }, { receiverId: myId }] },
                  { OR: [{ imageUrl: { not: null } }, { images: { isEmpty: false } }] },
                ],
                ...(cursor ? { id: { gt: cursor } } : {}),
              },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, imageUrl: true, images: true },
            }),
          (r) => urls.push(r.imageUrl, ...r.images)
        );
        await collectChunked(
          (cursor) =>
            tx.groupMessage.findMany({
              where: {
                senderId: myId,
                OR: [{ imageUrl: { not: null } }, { images: { isEmpty: false } }],
                ...(cursor ? { id: { gt: cursor } } : {}),
              },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, imageUrl: true, images: true },
            }),
          (r) => urls.push(r.imageUrl, ...r.images)
        );
        await collectChunked(
          (cursor) =>
            tx.channelMessage.findMany({
              where: {
                userId: myId,
                OR: [{ imageUrl: { not: null } }, { images: { isEmpty: false } }, { webhookAvatarUrl: { not: null } }],
                ...(cursor ? { id: { gt: cursor } } : {}),
              },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, imageUrl: true, images: true, webhookAvatarUrl: true },
            }),
          (r) => urls.push(r.imageUrl, ...r.images, r.webhookAvatarUrl)
        );
        await collectChunked(
          (cursor) =>
            tx.scheduledPost.findMany({
              where: {
                authorId: myId,
                OR: [{ images: { isEmpty: false } }, { attachmentMeta: { not: Prisma.DbNull } }],
                ...(cursor ? { id: { gt: cursor } } : {}),
              },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, images: true, attachmentMeta: true },
            }),
          (r) => {
            urls.push(...r.images);
            collectMetaUrls(r.attachmentMeta, urls);
          }
        );
        await collectChunked(
          (cursor) =>
            tx.postDraft.findMany({
              where: {
                userId: myId,
                OR: [
                  { images: { isEmpty: false } },
                  { attachmentMeta: { not: Prisma.DbNull } },
                  { extrasDraft: { not: Prisma.DbNull } },
                ],
                ...(cursor ? { id: { gt: cursor } } : {}),
              },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, images: true, attachmentMeta: true, extrasDraft: true },
            }),
          (r) => {
            urls.push(...r.images);
            collectMetaUrls(r.attachmentMeta, urls);
            collectMetaUrls(r.extrasDraft, urls);
          }
        );
        await collectChunked(
          (cursor) =>
            tx.userList.findMany({
              where: { ownerId: myId, bannerUrl: { not: null }, ...(cursor ? { id: { gt: cursor } } : {}) },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, bannerUrl: true },
            }),
          (r) => urls.push(r.bannerUrl)
        );
        await collectChunked(
          (cursor) =>
            tx.webhook.findMany({
              where: { creatorId: myId, avatarUrl: { not: null }, ...(cursor ? { id: { gt: cursor } } : {}) },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, avatarUrl: true },
            }),
          (r) => urls.push(r.avatarUrl)
        );
        await collectChunked(
          (cursor) =>
            tx.gameStep.findMany({
              where: { authorId: myId, imageUrl: { not: null }, ...(cursor ? { id: { gt: cursor } } : {}) },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, imageUrl: true },
            }),
          (r) => urls.push(r.imageUrl)
        );
        // #28: 絵文字・サウンド・トーナメント候補画像も収集する。
        // 絵文字/候補は行が残る場合 (譲渡されたサーバー/トーナメント)
        // 削除後の参照確認で保護される。
        await collectChunked(
          (cursor) =>
            tx.serverEmoji.findMany({
              where: { creatorId: myId, ...(cursor ? { id: { gt: cursor } } : {}) },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, imageUrl: true },
            }),
          (r) => urls.push(r.imageUrl)
        );
        await collectChunked(
          (cursor) =>
            tx.serverSound.findMany({
              where: { createdById: myId, ...(cursor ? { id: { gt: cursor } } : {}) },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, audioUrl: true },
            }),
          (r) => urls.push(r.audioUrl)
        );
        await collectChunked(
          (cursor) =>
            tx.tournamentCandidate.findMany({
              where: {
                imageUrl: { not: null },
                OR: [{ nominatorId: myId }, { tournament: { creatorId: myId } }],
                ...(cursor ? { id: { gt: cursor } } : {}),
              },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, imageUrl: true },
            }),
          (r) => urls.push(r.imageUrl)
        );

        // 2026-12-15 連続スイープ 0741 #2: LogClip・BdrPost の
        // メディアも収集する。行は user.delete のカスケードで消える
        // ため、収集しないと前後カメラ写真・クリップが ImageKit に
        // 残り、URL を知る者が削除後も到達できた。
        await collectChunked(
          (cursor) =>
            tx.logClip.findMany({
              where: { authorId: myId, ...(cursor ? { id: { gt: cursor } } : {}) },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, mediaUrl: true },
            }),
          (r) => urls.push(r.mediaUrl)
        );
        await collectChunked(
          (cursor) =>
            tx.bdrPost.findMany({
              where: { authorId: myId, ...(cursor ? { id: { gt: cursor } } : {}) },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, frontUrl: true, backUrl: true },
            }),
          (r) => urls.push(r.frontUrl, r.backUrl)
        );
        // 2026-12-17 日次 #12: LiveStream サムネイル・RealMoji・
        // BdrReaction 写真・ダウンロード曲 (音声/ジャケット) も収集する。
        // 行は user.delete のカスケードで消えるため、収集しないと
        // ImageKit に残り URL を知る者が削除後も到達できた。
        await collectChunked(
          (cursor) =>
            tx.liveStream.findMany({
              where: { creatorId: myId, thumbnailUrl: { not: null }, ...(cursor ? { id: { gt: cursor } } : {}) },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, thumbnailUrl: true },
            }),
          (r) => urls.push(r.thumbnailUrl)
        );
        await collectChunked(
          (cursor) =>
            tx.bdrRealmoji.findMany({
              where: { userId: myId, ...(cursor ? { id: { gt: cursor } } : {}) },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, imageUrl: true },
            }),
          (r) => urls.push(r.imageUrl)
        );
        await collectChunked(
          (cursor) =>
            tx.bdrReaction.findMany({
              where: { userId: myId, imageUrl: { not: null }, ...(cursor ? { id: { gt: cursor } } : {}) },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, imageUrl: true },
            }),
          (r) => urls.push(r.imageUrl)
        );
        await collectChunked(
          (cursor) =>
            tx.userTrack.findMany({
              where: { userId: myId, ...(cursor ? { id: { gt: cursor } } : {}) },
              orderBy: { id: "asc" },
              take: 500,
              select: { id: true, audioUrl: true, coverUrl: true },
            }),
          (r) => urls.push(r.audioUrl, r.coverUrl)
        );

        // ---- グループ作成者の譲渡 ----
        for (const g of createdGroups) {
          const next = await tx.groupMember.findFirst({
            where: { conversationId: g.id, userId: { not: myId } },
            orderBy: [{ isAdmin: "desc" }, { joinedAt: "asc" }],
            select: { userId: true },
          });
          if (next) {
            await tx.groupConversation.update({ where: { id: g.id }, data: { creatorId: next.userId } });
          }
        }
        // 2026-11-20 07:41 #7: 自分が唯一の管理者のグループ (作成者でないものも
        // 含む) は、最も古い残存メンバーを管理者に昇格させる。
        const adminGroups = await tx.groupMember.findMany({
          where: { userId: myId, isAdmin: true },
          select: { conversationId: true },
        });
        for (const g of adminGroups) {
          const otherAdmin = await tx.groupMember.findFirst({
            where: { conversationId: g.conversationId, userId: { not: myId }, isAdmin: true },
            select: { id: true },
          });
          if (otherAdmin) continue;
          const oldest = await tx.groupMember.findFirst({
            where: { conversationId: g.conversationId, userId: { not: myId } },
            orderBy: { joinedAt: "asc" },
            select: { id: true },
          });
          if (oldest) {
            await tx.groupMember.update({ where: { id: oldest.id }, data: { isAdmin: true } });
          }
        }

        // ---- #24: Wiki 記事の作成者譲渡 ----
        // 他人の編集が入った記事を丸ごと消さない。最も編集回数の多い
        // 他編集者へ作成者を譲り、譲渡先が無い記事だけ削除する
        // (マイグレーション回避のため FK は変えない)。
        await tx.$queryRaw`SELECT id FROM "WikiPage" WHERE "createdById" = ${myId} FOR UPDATE`;
        let wikiCursor: string | null = null;
        for (;;) {
          const pages = await tx.wikiPage.findMany({
            where: { createdById: myId, ...(wikiCursor ? { id: { gt: wikiCursor } } : {}) },
            orderBy: { id: "asc" },
            take: 200,
            select: { id: true, updatedById: true },
          });
          if (pages.length === 0) break;
          for (const page of pages) {
            const editors = await tx.wikiRevision.groupBy({
              by: ["editorId"],
              where: { pageId: page.id, editorId: { not: myId } },
              _count: { _all: true },
              orderBy: { _count: { editorId: "desc" } },
              take: 1,
            });
            const nextCreator =
              editors[0]?.editorId ?? (page.updatedById && page.updatedById !== myId ? page.updatedById : null);
            if (nextCreator) {
              await tx.wikiPage.update({ where: { id: page.id }, data: { createdById: nextCreator } });
            } else {
              await tx.wikiPage.delete({ where: { id: page.id } });
            }
          }
          if (pages.length < 200) break;
          wikiCursor = pages[pages.length - 1].id;
        }

        // ---- #24: トーナメントの作成者譲渡 ----
        // 進行中トーナメントを丸ごと消さない。候補の推薦者・投票者
        // (参加者) のうち最も早い他ユーザーへ譲り、譲渡先が無い
        // 場合のみ削除する。
        await tx.$queryRaw`SELECT id FROM "Tournament" WHERE "creatorId" = ${myId} FOR UPDATE`;
        let tournamentCursor: string | null = null;
        for (;;) {
          const tournaments = await tx.tournament.findMany({
            where: { creatorId: myId, ...(tournamentCursor ? { id: { gt: tournamentCursor } } : {}) },
            orderBy: { id: "asc" },
            take: 200,
            select: { id: true },
          });
          if (tournaments.length === 0) break;
          for (const t of tournaments) {
            const nominator = await tx.tournamentCandidate.findFirst({
              where: { tournamentId: t.id, nominatorId: { not: null }, AND: [{ nominatorId: { not: myId } }] },
              orderBy: { createdAt: "asc" },
              select: { nominatorId: true },
            });
            let nextCreator = nominator?.nominatorId ?? null;
            if (!nextCreator) {
              const voter = await tx.tournamentVote.findFirst({
                where: { match: { tournamentId: t.id }, userId: { not: myId } },
                orderBy: { createdAt: "asc" },
                select: { userId: true },
              });
              nextCreator = voter?.userId ?? null;
            }
            if (nextCreator) {
              await tx.tournament.update({ where: { id: t.id }, data: { creatorId: nextCreator } });
            } else {
              await tx.tournament.delete({ where: { id: t.id } });
            }
          }
          if (tournaments.length < 200) break;
          tournamentCursor = tournaments[tournaments.length - 1].id;
        }

        // User への FK がない行はカスケードで消えないため、ここで明示的に掃除する。
        // AccountRecoveryToken はあえて残す: 復旧フロー (/recover) がこの行を鍵に
        // アカウントを再作成するため。消すと復旧が不可能になる。
        await tx.gameResult.deleteMany({ where: { userId: myId } });
        await tx.gameProgress.deleteMany({ where: { userId: myId } });
        // 2026-12-12 連続スイープ 2341 #12: FighterReplay は User への
        // FK が無く (userId 文字列のみ) カスケードしないため明示削除する。
        await tx.fighterReplay.deleteMany({ where: { userId: myId } });
        await tx.fighterRating.deleteMany({ where: { userId: myId } });
        // 2026-12-16 連続スイープ 0741 #2: TetrisRating /
        // FighterReplayYeah も User への FK が無く残っていた
        // (ランキング母集団への残留・復旧時の旧レーティング復活)。
        await tx.tetrisRating.deleteMany({ where: { userId: myId } });
        await tx.fighterReplayYeah.deleteMany({ where: { userId: myId } });
        await tx.stageSpeaker.deleteMany({ where: { userId: myId } });
        await tx.postMention.deleteMany({ where: { userId: myId } });
        // #28: ServerSound は FK が無く行が孤児化するため明示削除する。
        await tx.serverSound.deleteMany({ where: { createdById: myId } });
        // #55: 伝言ゲームのチェーン起点 (FK なし) を匿名化する。
        await tx.gameChain.updateMany({ where: { originUserId: myId }, data: { originUserId: "" } });
        // #55: サポートチケットは保持期限の仕様が未定のため行は残し、
        // username・連絡先・理由・件名・手順を匿名化する
        // (userId は削除時に SetNull される)。
        await tx.supportTicket.updateMany({
          where: { userId: myId },
          data: { username: "(deleted)", contactInfo: "", reason: "", title: "", steps: "" },
        });
        // 投稿・DM・フォロー・通知・セッション等はすべて onDelete: Cascade/SetNull で
        // 連鎖削除される (LoginSession が消えるため、残った JWT も API で 401 になる)。
        await tx.user.delete({ where: { id: myId } });
        return { urls, username: meRow.username };
      },
      { maxWait: 10_000, timeout: 60_000 },
    );
    attachmentUrlsToClean = deleteResult.urls;
    deletedUsername = deleteResult.username;
  } catch (err: any) {
    if (err?.message === "DELETE_NOT_FOUND") {
      return NextResponse.json({ error: "見つかりません" }, { status: 404 });
    }
    if (err?.message === "DELETE_PASSWORD_CHANGED") {
      return NextResponse.json({ error: "現在のパスワードが違います" }, { status: 400 });
    }
    if (typeof err?.message === "string" && err.message.startsWith("DELETE_BLOCKED:")) {
      return NextResponse.json({ error: err.message.slice("DELETE_BLOCKED:".length) }, { status: 400 });
    }
    throw err;
  }
  // 2026-12-14 連続スイープ 2341 #2: Tx 内で確定した最終 username を
  // 改めて 7 日予約する (削除直前に改名が並走していた場合の取りこぼし
  // 防止と、期限の起点を削除時点に合わせるため)。旧名の予約行は
  // 従来どおり消すが、現在名の予約だけは残す。テーブル未着地でも
  // 削除自体を失敗させないよう Tx 外でベストエフォートにし、成否は
  // 応答に含める。
  const postDeleteReserved = await reserveDeletedUsername(deletedUsername, myId);
  usernameReserved =
    deletedUsername === me.username ? postDeleteReserved || usernameReserved : postDeleteReserved;
  try {
    await prisma.$executeRaw`
      DELETE FROM "UsernameReservation"
      WHERE "userId" = ${myId} AND username <> ${deletedUsername}`;
  } catch {
    // テーブル未着地など。旧名の予約行は期限切れで自然に無効になる。
  }

  // 添付掃除はベストエフォート (失敗してもアカウント削除自体は完了扱い)。
  // 2026-12-13 連続スイープ 0741 #4: 削除前に、残った行が同じ URL を
  // 参照していないか全モデル横断で一括確認する (他ユーザーが同じ URL を
  // アバター・投稿等に使っている場合は消さない)。参照確認に失敗した
  // 場合は安全側に倒して一切消さない。メッセージ系の参照は
  // deleteImageKitAttachments 側でも再確認される (#voice 変種含む)。
  try {
    const urls = [...new Set(attachmentUrlsToClean.filter((u): u is string => typeof u === "string" && u.length > 0))];
    const referenced = new Set<string>();
    const urlSet = new Set(urls);
    const markRows = (rows: Record<string, unknown>[], fields: string[]) => {
      for (const row of rows) {
        for (const field of fields) {
          const v = row[field];
          if (typeof v === "string" && urlSet.has(v)) referenced.add(v);
          if (Array.isArray(v)) {
            for (const u of v) if (typeof u === "string" && urlSet.has(u)) referenced.add(u);
          }
        }
      }
    };
    for (let i = 0; i < urls.length; i += 500) {
      const chunk = urls.slice(i, i + 500);
      const inChunk = { in: chunk };
      const hasChunk = { hasSome: chunk };
      const [
        userRefs,
        postRefs,
        postEditRefs,
        storyRefs,
        dmRefs,
        gmRefs,
        cmRefs,
        scheduledRefs,
        draftRefs,
        listRefs,
        serverRefs,
        groupRefs,
        webhookRefs,
        emojiRefs,
        soundRefs,
        gameStepRefs,
        candidateRefs,
        logClipRefs,
        bdrRefs,
        liveStreamRefs,
        bdrRealmojiRefs,
        bdrReactionRefs,
        userTrackRefs,
      ] = await Promise.all([
        prisma.user.findMany({ where: { OR: [{ avatarUrl: inChunk }, { bannerUrl: inChunk }] }, select: { avatarUrl: true, bannerUrl: true } }),
        prisma.post.findMany({
          where: {
            AND: [
              { OR: [{ deletedAt: null }, { deletedAt: { not: null } }] },
              { OR: [{ imageUrl: inChunk }, { images: hasChunk }] },
            ],
          },
          select: { imageUrl: true, images: true },
        }),
        prisma.postEdit.findMany({ where: { images: hasChunk }, select: { images: true } }),
        prisma.story.findMany({ where: { mediaUrl: inChunk }, select: { mediaUrl: true } }),
        prisma.directMessage.findMany({ where: { OR: [{ imageUrl: inChunk }, { images: hasChunk }] }, select: { imageUrl: true, images: true } }),
        prisma.groupMessage.findMany({ where: { OR: [{ imageUrl: inChunk }, { images: hasChunk }] }, select: { imageUrl: true, images: true } }),
        prisma.channelMessage.findMany({
          where: { OR: [{ imageUrl: inChunk }, { images: hasChunk }, { webhookAvatarUrl: inChunk }] },
          select: { imageUrl: true, images: true, webhookAvatarUrl: true },
        }),
        prisma.scheduledPost.findMany({ where: { images: hasChunk }, select: { images: true } }),
        prisma.postDraft.findMany({ where: { images: hasChunk }, select: { images: true } }),
        prisma.userList.findMany({ where: { bannerUrl: inChunk }, select: { bannerUrl: true } }),
        prisma.server.findMany({ where: { OR: [{ iconUrl: inChunk }, { bannerUrl: inChunk }] }, select: { iconUrl: true, bannerUrl: true } }),
        prisma.groupConversation.findMany({ where: { iconUrl: inChunk }, select: { iconUrl: true } }),
        prisma.webhook.findMany({ where: { avatarUrl: inChunk }, select: { avatarUrl: true } }),
        prisma.serverEmoji.findMany({ where: { imageUrl: inChunk }, select: { imageUrl: true } }),
        prisma.serverSound.findMany({ where: { audioUrl: inChunk }, select: { audioUrl: true } }),
        prisma.gameStep.findMany({ where: { imageUrl: inChunk }, select: { imageUrl: true } }),
        prisma.tournamentCandidate.findMany({ where: { imageUrl: inChunk }, select: { imageUrl: true } }),
        // #2: 他ユーザーの LogClip/BdrPost が同じ URL を参照して
        // いる場合は消さない (収集側と対で追加)。
        prisma.logClip.findMany({ where: { mediaUrl: inChunk }, select: { mediaUrl: true } }),
        prisma.bdrPost.findMany({
          where: { OR: [{ frontUrl: inChunk }, { backUrl: inChunk }] },
          select: { frontUrl: true, backUrl: true },
        }),
        // 2026-12-17 日次 #12: 他ユーザーの配信サムネイル・
        // RealMoji 等が同じ URL を参照している場合は消さない。
        prisma.liveStream.findMany({ where: { thumbnailUrl: inChunk }, select: { thumbnailUrl: true } }),
        prisma.bdrRealmoji.findMany({ where: { imageUrl: inChunk }, select: { imageUrl: true } }),
        prisma.bdrReaction.findMany({ where: { imageUrl: inChunk }, select: { imageUrl: true } }),
        prisma.userTrack.findMany({
          where: { OR: [{ audioUrl: inChunk }, { coverUrl: inChunk }] },
          select: { audioUrl: true, coverUrl: true },
        }),
      ]);
      markRows(userRefs as never, ["avatarUrl", "bannerUrl"]);
      markRows(postRefs as never, ["imageUrl", "images"]);
      markRows(postEditRefs as never, ["images"]);
      markRows(storyRefs as never, ["mediaUrl"]);
      markRows(dmRefs as never, ["imageUrl", "images"]);
      markRows(gmRefs as never, ["imageUrl", "images"]);
      markRows(cmRefs as never, ["imageUrl", "images", "webhookAvatarUrl"]);
      markRows(scheduledRefs as never, ["images"]);
      markRows(draftRefs as never, ["images"]);
      markRows(listRefs as never, ["bannerUrl"]);
      markRows(serverRefs as never, ["iconUrl", "bannerUrl"]);
      markRows(groupRefs as never, ["iconUrl"]);
      markRows(webhookRefs as never, ["avatarUrl"]);
      markRows(emojiRefs as never, ["imageUrl"]);
      markRows(soundRefs as never, ["audioUrl"]);
      markRows(gameStepRefs as never, ["imageUrl"]);
      markRows(candidateRefs as never, ["imageUrl"]);
      markRows(logClipRefs as never, ["mediaUrl"]);
      markRows(bdrRefs as never, ["frontUrl", "backUrl"]);
      markRows(liveStreamRefs as never, ["thumbnailUrl"]);
      markRows(bdrRealmojiRefs as never, ["imageUrl"]);
      markRows(bdrReactionRefs as never, ["imageUrl"]);
      markRows(userTrackRefs as never, ["audioUrl", "coverUrl"]);
    }
    const deletable = urls.filter((u) => !referenced.has(u));
    for (let i = 0; i < deletable.length; i += 10) {
      await Promise.all(deletable.slice(i, i + 10).map((u) => deleteImageKitAttachments([u])));
    }
  } catch {
    // 参照確認・削除の失敗でアカウント削除自体は失敗させない。
  }

  return NextResponse.json({ ok: true, ...(usernameReserved ? {} : { usernameReservationFailed: true }) });
}
