// アカウント切り替えトークンの有効期間 (使うたびに延長される)。
// 従来は 14 日で、2 週間触らないサブ垢は毎回パスワード入力になっていた。
// ログインセッションの Cookie (30 日) に合わせる。端末ごとに発行され、
// 別端末からは使えない仕様 (403) は変えていない。
export const SWITCH_TOKEN_TTL_DAYS = 30;
export const SWITCH_TOKEN_TTL_MS = SWITCH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
