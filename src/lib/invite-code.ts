import crypto from "crypto";

// 招待リンク用のランダムコードを生成する。
// 紛らわしい文字 (0/O, 1/l/I) を除いた英数字のみを使う。
const ALPHABET = "23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ";

export function generateInviteCode(length = 8): string {
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return out;
}
