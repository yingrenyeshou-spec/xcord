import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";

/**
 * DM / グループDM のメッセージ本文の保存時暗号化 (AES-256-GCM)。
 *
 * 形式: "dm1:" + base64(iv 12B + authTag 16B + ciphertext)。
 * "dm1:" マーカーが無い文字列は暗号文ではないとみなし、そのまま返す。
 * これにより暗号化前の平文行もそのまま読める (段階的移行)。
 *
 * 鍵: DM_ENCRYPTION_KEY (64 文字の hex = 32 バイト) があればそれを使う。
 * 未設定の場合は NEXTAUTH_SECRET から SHA-256 で派生させる (固定ソルト
 * "xcord-dm-encryption-v1")。専用キーの設定が望ましいが、フォールバックでも
 * NEXTAUTH_SECRET が漏れない限り復号できない。
 * 注意: 鍵を変えると過去の暗号文は復号できなくなる (decrypt は入力をそのまま返す)。
 *
 * Fail-closed (V-H6): 両方の秘密が無い環境では、公開定数
 * `SHA-256("xcord-dm-encryption-v1:")` を鍵にしてはいけないため、起動時
 * (import 時) と getKey() の両方で例外を投げる。DM_ENCRYPTION_KEY の
 * 設定自体は必須にしない (本番は render.yaml の generateValue で
 * NEXTAUTH_SECRET が必ず設定されるため)。`next build` 中はルートモジュール
 * の実行を伴わないので、ビルドを壊さないよう NEXT_PHASE で除外する。
 */
const PREFIX = "dm1:";

function requireConfiguredKey(): void {
  const hex = process.env.DM_ENCRYPTION_KEY;
  if (hex && /^[0-9a-fA-F]{64}$/.test(hex)) return;
  if (process.env.NEXTAUTH_SECRET) return;
  throw new Error(
    "DM encryption key is not configured: set DM_ENCRYPTION_KEY (64 hex chars) or NEXTAUTH_SECRET",
  );
}

// 起動時チェック (ビルド中を除く)。
if (process.env.NEXT_PHASE !== "phase-production-build") {
  requireConfiguredKey();
}

function getKey(): Buffer {
  const hex = process.env.DM_ENCRYPTION_KEY;
  if (hex && /^[0-9a-fA-F]{64}$/.test(hex)) return Buffer.from(hex, "hex");
  // フォールバック: NEXTAUTH_SECRET から派生。NEXTAUTH_SECRET 自体は鍵として使わず、
  // 用途別の固定ソルトを混ぜて SHA-256 で 32 バイトへ落とし込む。
  // 両方とも無い場合はここでも fail-closed (公開定数を鍵にしない)。
  requireConfiguredKey();
  return createHash("sha256")
    .update(`xcord-dm-encryption-v1:${process.env.NEXTAUTH_SECRET || ""}`)
    .digest();
}

/** 平文 → 暗号文 (base64)。空文字はそのまま返す (画像のみメッセージ用)。 */
export function encrypt(text: string): string {
  if (!text) return text;
  const key = getKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return PREFIX + Buffer.concat([iv, tag, ciphertext]).toString("base64");
}

/** 暗号文 → 平文。暗号文の形でなければ入力をそのまま返す (旧平文行の互換用)。 */
export function decrypt(b64: string): string {
  if (!b64 || !b64.startsWith(PREFIX)) return b64;
  try {
    const buf = Buffer.from(b64.slice(PREFIX.length), "base64");
    if (buf.length < 28) return b64; // iv(12) + tag(16) に満たない = 壊れた値
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ciphertext = buf.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", getKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    // 鍵違い・破損などで復号できない場合は暗号文のまま返す (画面を落とさない)。
    return b64;
  }
}
