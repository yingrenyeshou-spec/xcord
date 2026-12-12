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
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { bioSchema, forbiddenControlChars, isValidAccentColor, isValidThemeId, passwordSchema } from "@/lib/validation";
import { isReservedUsername } from "@/lib/reserved-paths";
import { isUsernameReservedForOther, reserveOldUsername } from "@/lib/usernameReservation";
import { deleteImageKitAttachments } from "@/lib/imagekit-server";

// 2026-12-12 連続スイープ 2341 #24: アバター/バナーに DM添付・動画・
// PDF 等の ImageKit URL を設定できていた。許可ホスト判定に加え、
// 画像拡張子 (アップロード検証で許可される jpeg/png/gif/webp) で
// あることと、DM フォルダ配下でないことを要求する。Giphy は GIF
// ピッカー由来のため従来どおり許可する。
function isValidProfileImageUrl(v: string): boolean {
  if (!isAllowedPostImageUrl(v)) return false;
  try {
    const u = new URL(v);
    const host = u.hostname.toLowerCase();
    if (host === "giphy.com" || host.endsWith(".giphy.com")) return true;
    const segments = u.pathname.toLowerCase().split("/").filter(Boolean);
    if (segments.includes("dm")) return false;
    const last = segments[segments.length - 1] || "";
    return /\.(jpe?g|png|gif|webp)$/.test(last);
  } catch {
    return false;
  }
}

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
    select: {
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
    },
  });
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
    data.displayName = v;
  }
  if (typeof body.bio === "string") {
    // 2026-11-29 連続スイープ 1541 #25: 上限超過は 400 にする（従来は黙って切り捨て）。
    if (body.bio.trim().length > 160) return NextResponse.json({ error: "自己紹介は160文字までです" }, { status: 400 });
    const parsed = bioSchema.safeParse(body.bio);
    if (!parsed.success) return NextResponse.json({ error: "自己紹介に制御文字は使用できません" }, { status: 400 });
    data.bio = parsed.data ?? null;
  }
  if (typeof body.location === "string") {
    // 2026-11-29 連続スイープ 1541 #25: 上限超過は 400 にする（従来は黙って切り捨て）。
    if (body.location.trim().length > 50) return NextResponse.json({ error: "場所は50文字までです" }, { status: 400 });
    const v = body.location.trim() || null;
    if (v !== null && !forbiddenControlChars.test(v)) return NextResponse.json({ error: "場所に制御文字は使用できません" }, { status: 400 });
    data.location = v;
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
      const candidate = w.startsWith("http://") || w.startsWith("https://") ? w : `https://${w}`;
      let parsedUrl: URL | null = null;
      try { parsedUrl = new URL(candidate); } catch { parsedUrl = null; }
      if (!parsedUrl || (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") || !parsedUrl.hostname || parsedUrl.username || parsedUrl.password) {
        return NextResponse.json({ error: "ウェブサイトのURLが正しくありません" }, { status: 400 });
      }
      data.website = candidate;
    } else {
      data.website = null;
    }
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
      if (d.getTime() > Date.now()) return NextResponse.json({ error: "誕生日に未来の日付は指定できません" }, { status: 400 });
      const today = new Date();
      let age = today.getUTCFullYear() - year;
      if (today.getUTCMonth() + 1 < month || (today.getUTCMonth() + 1 === month && today.getUTCDate() < date)) age -= 1;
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
    if (v !== null && !HANDLE_RE.test(v)) return NextResponse.json({ error: "Instagramハンドルは英数字と _ のみ使用できます" }, { status: 400 });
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
  }
  if (typeof body.aiPersonaNotes === "string") {
    // 2026-11-29 連続スイープ 1541 #25: 上限超過は 400 にする（従来は黙って切り捨て）。
    if (body.aiPersonaNotes.length > 12000) return NextResponse.json({ error: "AI向けデータは12000文字までです" }, { status: 400 });
    const v = body.aiPersonaNotes;
    if (!forbiddenControlChars.test(v)) return NextResponse.json({ error: "AI向けデータに制御文字は使用できません" }, { status: 400 });
    data.aiPersonaNotes = v;
  }
  if (typeof body.avatarDecoration === "string" || body.avatarDecoration === null) {
    // 2026-11-28 0741 #5: 不正な値は無視する (従来は null を代入して
    // 装備中のデコレーションを消していた)。null は明示の解除として残す。
    if (body.avatarDecoration === null || isValidDecorationId(body.avatarDecoration)) {
      data.avatarDecoration = body.avatarDecoration;
    }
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
      return NextResponse.json({ error: "パスワードは8文字以上128文字以内で入力してください" }, { status: 400 });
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

  // 2026-11-20 07:41 #4: 公開化する際は、公開化前の isPrivate を覚えておく
  // (更新後に読むと既に false になっているため)。
  let wasPrivate = false;
  if (body.isPrivate === false) {
    const current = await prisma.user.findUnique({ where: { id: session.user.id }, select: { isPrivate: true } });
    wasPrivate = !!current?.isPrivate;
  }

  // 2026-11-27 連続スイープ #12: 空／無効のみのボディでは data が {} になり
  // Prisma の検証エラーで 500 になるため、更新項目が無ければ 400 を返す。
  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "変更する項目がありません" }, { status: 400 });
  }

  // 2026-12-12 連続スイープ 2341 #24: 差し替え/削除で旧アバター・
  // バナーを消すため、更新前の URL を控える。
  const previousUrls =
    "avatarUrl" in data || "bannerUrl" in data ? await getCurrentUrls() : null;

  // 2026-12-12 連続スイープ 2341 #6: user.update・公開化時の一括承認・
  // パスワード変更時のセッション失効を単一トランザクションにする。
  // 従来は先に user.update してから後段処理を行う非原子構成で、失効に
  // 失敗すると「500 なのにパスワード変更済み・攻撃者セッション残留」、
  // 公開化の承認に失敗すると再送しても申請が永久に承認されなかった。
  let updated: any;
  try {
    updated = await prisma.$transaction(async (tx) => {
      const user = await tx.user.update({ where: { id: session.user.id }, data });
      // 2026-11-20 07:41 #4: 鍵解除 (公開化) したら、残っている
      // フォロー申請を全て承認する (Follow 化して申請行を消す)。
      // 通知は送らない (公開化という本人の操作による一括承認のため)。
      if (body.isPrivate === false && wasPrivate) {
        const pendings = await tx.followRequest.findMany({
          where: { targetId: session.user.id, status: "pending" },
          select: { id: true, requesterId: true },
        });
        if (pendings.length > 0) {
          await tx.follow.createMany({
            data: pendings.map((pend) => ({ followerId: pend.requesterId, followingId: session.user.id })),
            skipDuplicates: true,
          });
          await tx.followRequest.deleteMany({ where: { id: { in: pendings.map((pend) => pend.id) } } });
          // 承認済みになった申請の follow_request 通知行も消す。
          await tx.notification.deleteMany({
            where: {
              type: "follow_request",
              recipientId: session.user.id,
              actorId: { in: pendings.map((pend) => pend.requesterId) },
            },
          });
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
      } else if (data.username) {
        // 2026-11-22 2341 #1: ユーザー名変更時は未使用の復旧コード行の
        // username も更新する (改名後の復旧を可能にするため)。
        await tx.accountRecoveryToken.updateMany({
          where: { userId: session.user.id, usedAt: null },
          data: { username: data.username },
        });
      }
      return user;
    });
  } catch (err: any) {
    // 並走する PATCH が先に同じユーザー名を取った場合 (P2002) は 409 にする (500 にしない)。
    if (err?.code === "P2002") {
      return NextResponse.json({ error: "そのユーザー名は既に使われています" }, { status: 409 });
    }
    throw err;
  }
  // 2026-12-11 連続スイープ 0741 #4: hideActivity を ON にしたら、開いて
  // いる他人の画面に残っているアクティビティを消す合図を送る。
  if (data.hideActivity === true) {
    setUserActivities(session.user.id, []);
    void pushActivityUpdate(session.user.id, [], true);
  }
  // 2026-12-12 連続スイープ 2341 #23: 手放した旧 username を 30日間
  // 予約する (第三者の即時再利用によるなりすまし防止)。
  if (data.username && me?.username && me.username !== data.username) {
    await reserveOldUsername(String(me.username), session.user.id);
  }
  // 2026-12-12 連続スイープ 2341 #24: 差し替え/削除された旧アバター・
  // バナーを ImageKit から消す (既存の deleteImageKitAttachments を
  // 接続。メッセージ添付としての参照は同関数が確認する)。他の
  // ユーザーのプロフィールや投稿から参照されている URL は消さない。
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
        const [userRef, postRef] = await Promise.all([
          prisma.user.findFirst({
            where: { OR: [{ avatarUrl: staleUrl }, { bannerUrl: staleUrl }] },
            select: { id: true },
          }),
          prisma.post.findFirst({
            where: { OR: [{ imageUrl: staleUrl }, { images: { has: staleUrl } }] },
            select: { id: true },
          }),
        ]);
        if (!userRef && !postRef) await deleteImageKitAttachments([staleUrl]);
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
  // パスワードハッシュなどの機密項目をレスポンスに含めない
  const { passwordHash: _ph, ...safeUser } = updated as any;
  // 2026-11-29 連続スイープ 2341 #13: 改名時のメンション書き換え結果を
  // 返す（失敗があればクライアントに分かるようにする）。
  return NextResponse.json({ ok: true, user: safeUser, ...(mentionRewrite ? { mentionRewrite } : {}) });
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

  // 他のメンバーがいるサーバーのオーナーは削除できない。サーバーは ownerId が
  // onDelete: Cascade のため、削除するとサーバーごと消えて他メンバーに影響する。
  // 譲渡 (/api/servers/[id]/transfer) かサーバー削除を先に行ってもらう。
  // メンバーが自分だけのサーバーはカスケードで一緒に消えて問題ない。
  const ownedServers = await prisma.server.findMany({
    where: { ownerId: session.user.id },
    select: { id: true, name: true, _count: { select: { members: true } } },
  });
  const blocking = ownedServers.filter((s) => s._count.members > 1);
  if (blocking.length > 0) {
    return NextResponse.json(
      { error: `他のメンバーがいるサーバーのオーナーのため削除できません。先にサーバーを譲渡または削除してください: ${blocking.map((s) => s.name).slice(0, 3).join("、")}` },
      { status: 400 },
    );
  }

  // 自分が作ったグループは作成者を他のメンバーへ譲る (グループ自体は残す)。
  // 譲らないと creatorId が onDelete: Cascade でグループごと消えてしまう。
  // 譲る相手がいないグループはカスケードで一緒に消えて問題ない。
  const createdGroups = await prisma.groupConversation.findMany({
    where: { creatorId: session.user.id },
    select: { id: true },
  });
  const myId = session.user.id;

  await prisma.$transaction(
    async (tx) => {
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
      // 含む) は、最も古い残存メンバーを管理者に昇格させる。昇格させないと
      // 管理者 0 人になり、招待・キック等の管理操作が誰にもできなくなる。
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
      // User への FK がない行はカスケードで消えないため、ここで明示的に掃除する。
      // AccountRecoveryToken はあえて残す: 復旧フロー (/recover) がこの行を鍵に
      // アカウントを再作成するため。消すと復旧が不可能になる。
      await tx.gameResult.deleteMany({ where: { userId: myId } });
      await tx.gameProgress.deleteMany({ where: { userId: myId } });
      // 2026-12-12 連続スイープ 2341 #12: FighterReplay は User への
      // FK が無く (userId 文字列のみ) カスケードしないため明示削除する。
      // 残すと削除後も共有リプレイ (最大20件×2MB) が取得できてしまう。
      await tx.fighterReplay.deleteMany({ where: { userId: myId } });
      await tx.fighterRating.deleteMany({ where: { userId: myId } });
      await tx.stageSpeaker.deleteMany({ where: { userId: myId } });
      await tx.postMention.deleteMany({ where: { userId: myId } });
      // 投稿・DM・フォロー・通知・セッション等はすべて onDelete: Cascade/SetNull で
      // 連鎖削除される (LoginSession が消えるため、残った JWT も API で 401 になる)。
      await tx.user.delete({ where: { id: myId } });
    },
    { maxWait: 10_000, timeout: 60_000 },
  );

  return NextResponse.json({ ok: true });
}
