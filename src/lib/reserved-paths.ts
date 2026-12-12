// アプリの既存のトップレベルルート一覧。
// 短縮招待リンク (discord.gg 風の `/{code}`) やバニティコードの重複防止のため、
// これらの文字列は招待コードとして使えない/URLからの自動判定対象にしない。
// 新しくトップレベルにルートを追加したときは、ここにも追記すること。
export const RESERVED_TOP_LEVEL_PATHS = [
  "login",
  "register",
  "recover",
  "admin",
  "bookmarks",
  "dm",
  "explore",
  "friends",
  "games",
  "groups",
  "home",
  "invite",
  "lists",
  "music",
  "notifications",
  "post",
  "profile",
  "scheduled",
  "servers",
  "settings",
  "support",
  "studio",
  "videos",
  "api",
];

export function isReservedTopLevelPath(segment: string): boolean {
  return RESERVED_TOP_LEVEL_PATHS.includes(segment.toLowerCase());
}

// 2026-12-12 連続スイープ 2341 #23: username として使えない予約語。
// トップレベルルートと衝突する名前 (admin / support 等) に加え、
// 特殊メンション・システム系の名前を弾く。登録・改名の両方で使う。
export const RESERVED_USERNAMES = [
  ...RESERVED_TOP_LEVEL_PATHS,
  "everyone",
  "here",
  "system",
  "official",
  "xcord",
  "help",
  "moderator",
  "staff",
  "root",
  "null",
  "undefined",
  "anonymous",
  "deleted",
  "user",
];

export function isReservedUsername(username: string): boolean {
  return RESERVED_USERNAMES.includes(username.toLowerCase());
}

// 招待リンクの OGP 用: クローラ (X / Discord / LINE) は Cookie を持たないため、
// 未認証のままだと middleware の /login リダイレクトでプレビューが出ない。
// 認証なしで通してよいのは招待の着地ページだけ:
//   - /invite/[code] (コード付きのみ。/invite 自体は対象外)
//   - /[code] (短縮リンク。既存のトップレベルルートと衝突しない1セグメントのみ)
// それ以外 (/games や /servers/[id] など) は false のまま認証必須。
// 参加処理 (POST /api/invites/[code]) は別経路のため、この判定では開かない。
export function isPublicInvitePath(pathname: string): boolean {
  if (pathname === "/invite" || pathname.startsWith("/invite/")) {
    const code = pathname.slice("/invite/".length);
    return code.length > 0 && !code.includes("/");
  }
  if (!pathname.startsWith("/") || pathname === "/") return false;
  const segment = pathname.slice(1);
  if (segment.length === 0 || segment.includes("/")) return false;
  return !isReservedTopLevelPath(segment);
}
