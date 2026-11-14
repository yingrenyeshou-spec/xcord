// /games の合言葉ゲート。合言葉そのものはサーバー側の環境変数
// GAMES_PASSCODE にだけ置く（コードには書かない）。
// 通過済みの印は NEXTAUTH_SECRET の HMAC を入れた httpOnly クッキー。
// 未設定ならゲートは開いたまま（誰でも入れる）。
import crypto from "node:crypto";
import { secretsEqual } from "./internalAuth";

export const GAMES_GATE_COOKIE = "xcord-games";
/** クッキー有効期間 (30日。ログインセッションと同じ)。 */
export const GAMES_GATE_MAX_AGE = 60 * 60 * 24 * 30;

/** 合言葉が設定されている場合 true。未設定ならゲートは開いたまま。 */
export function isGamesPasscodeConfigured(): boolean {
  return Boolean(process.env.GAMES_PASSCODE);
}

/** 通過済みクッキーの値。NEXTAUTH_SECRET が無ければ null（発行できない）。 */
export function gamesGateCookieValue(): string | null {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) return null;
  return crypto.createHmac("sha256", secret).update("xcord-games-ok").digest("hex");
}

/** クッキーの HMAC を検証する。 */
export function isGamesGateCookieValid(value: string | null | undefined): boolean {
  const expected = gamesGateCookieValue();
  if (!expected) return false;
  return secretsEqual(value, expected);
}
