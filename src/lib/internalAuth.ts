// C8: 内部 API シークレットの定数時間比較。`!==` は不一致位置で
// 返るまでの時間が変わり、タイミング攻撃の手がかりになる。
// 長さの違いをタイミングで漏らさないよう、両方を SHA-256 にしてから
// crypto.timingSafeEqual で比較する (常に同じ長さ)。
import crypto from "node:crypto";

export function secretsEqual(provided: string | null | undefined, expected: string | null | undefined): boolean {
  if (!provided || !expected) return false;
  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}
