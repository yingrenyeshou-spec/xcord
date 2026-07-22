// アプリの既存のトップレベルルート一覧。
// 短縮招待リンク (discord.gg 風の `/{code}`) やバニティコードの重複防止のため、
// これらの文字列は招待コードとして使えない/URLからの自動判定対象にしない。
// 新しくトップレベルにルートを追加したときは、ここにも追記すること。
export const RESERVED_TOP_LEVEL_PATHS = [
  "login",
  "register",
  "admin",
  "bookmarks",
  "dm",
  "explore",
  "friends",
  "groups",
  "home",
  "invite",
  "notifications",
  "post",
  "profile",
  "servers",
  "settings",
  "support",
  "studio",
  "api",
];

export function isReservedTopLevelPath(segment: string): boolean {
  return RESERVED_TOP_LEVEL_PATHS.includes(segment.toLowerCase());
}
