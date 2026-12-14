import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";

/**
 * DM / グループDM のメッセージ本文の保存時暗号化 (AES-256-GCM)。
 *
 * 形式:
 * - 新規: "dm2:<keyId>:<base64(iv 12B + authTag 16B + ciphertext)>"
 * - 旧:   "dm1:<base64(iv 12B + authTag 16B + ciphertext)>" (鍵 ID 無し)
 * "dm1:"/"dm2:" マーカーが無い文字列は暗号文ではないとみなし、そのまま返す。
 * これにより暗号化前の平文行もそのまま読める (段階的移行)。
 *
 * 鍵 (2026-11-22 05:41 #6: 鍵ローテーション対応):
 * - 現行鍵: DM_ENCRYPTION_KEY (64 文字の hex = 32 バイト)、鍵 ID "k1"。
 *   未設定の場合は NEXTAUTH_SECRET から SHA-256 で派生させる (固定ソルト
 *   "xcord-dm-encryption-v1")。専用キーの設定が望ましいが、フォールバックでも
 *   NEXTAUTH_SECRET が漏れない限り復号できない。
 * - 旧鍵 (復号専用): DM_ENCRYPTION_KEY_OLD (64 文字の hex)、鍵 ID "k0"。
 *   鍵を変えるときは、変える前の DM_ENCRYPTION_KEY の値を
 *   DM_ENCRYPTION_KEY_OLD に入れてから DM_ENCRYPTION_KEY を新しい値にする。
 *   そうすれば過去の暗号文も復号できる (dm2 は鍵 ID で鍵を引き、dm1 は
 *   全ての既知の鍵を順に試す)。旧鍵を残さずに鍵を変えると、従来通り
 *   過去の暗号文は復号できなくなる (decrypt は入力をそのまま返す)。
 * - 派生鍵 (復号専用・移行用): NEXTAUTH_SECRET から派生した鍵、鍵 ID "legacy"。
 *   DM_ENCRYPTION_KEY を後から設定した場合でも、設定前に派生鍵で暗号化された
 *   過去の dm1 暗号文を読めるよう、復号候補に残す。
 *
 * Fail-closed (V-H6): 両方の秘密が無い環境では、公開定数
 * `SHA-256("xcord-dm-encryption-v1:")` を鍵にしてはいけないため、起動時
 * (import 時) と getKey() の両方で例外を投げる。DM_ENCRYPTION_KEY の
 * 設定自体は必須にしない (本番は render.yaml の generateValue で
 * NEXTAUTH_SECRET が必ず設定されるため)。`next build` 中はルートモジュール
 * の実行を伴わないので、ビルドを壊さないよう NEXT_PHASE で除外する。
 */
const PREFIX = "dm1:";
const PREFIX_V2 = "dm2:";

const KEY_ID_CURRENT = "k1";
const KEY_ID_OLD = "k0";
const KEY_ID_LEGACY = "legacy";

function requireConfiguredKey(): void {
  // 2026-12-14 連続スイープ 1341 次点: 設定済みだが形式不正な鍵を
  // 無言で無視して派生鍵へフォールバックすると、意図と違う鍵で
  // 暗号化が進み、後で正しい鍵に直した時点で過去分が読めなくなる。
  // 設定されているのに不正なら fail-closed で例外にする。
  const hex = process.env.DM_ENCRYPTION_KEY;
  if (hex && !/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("DM_ENCRYPTION_KEY is malformed: expected 64 hex chars");
  }
  const oldHex = process.env.DM_ENCRYPTION_KEY_OLD;
  if (oldHex && !/^[0-9a-fA-F]{64}$/.test(oldHex)) {
    throw new Error("DM_ENCRYPTION_KEY_OLD is malformed: expected 64 hex chars");
  }
  if (hex) return;
  if (process.env.NEXTAUTH_SECRET) return;
  throw new Error(
    "DM encryption key is not configured: set DM_ENCRYPTION_KEY (64 hex chars) or NEXTAUTH_SECRET",
  );
}

// 起動時チェック (ビルド中を除く)。
if (process.env.NEXT_PHASE !== "phase-production-build") {
  requireConfiguredKey();
}

/** NEXTAUTH_SECRET から派生した鍵 (DM_ENCRYPTION_KEY 未設定時の現行鍵でもある)。 */
function deriveLegacyKey(): Buffer {
  // 両方とも無い場合はここでも fail-closed (公開定数を鍵にしない)。
  requireConfiguredKey();
  return createHash("sha256")
    .update(`xcord-dm-encryption-v1:${process.env.NEXTAUTH_SECRET || ""}`)
    .digest();
}

type KeyEntry = { id: string; key: Buffer };

/**
 * 既知の鍵を「暗号化に使う現行鍵が先頭」で返す。
 * - 先頭: DM_ENCRYPTION_KEY があればそれ (k1)、無ければ派生鍵 (legacy)。
 * - 2番目以降 (復号専用): DM_ENCRYPTION_KEY_OLD (k0)、および現行鍵が
 *   DM_ENCRYPTION_KEY の場合の派生鍵 (legacy。設定前に暗号化された dm1 用)。
 * 形式が不正な環境変数は例外にする (無言フォールバックで意図と
 * 違う鍵で暗号化が進むのを防ぐ。2026-12-14 1341 次点)。
 */
function getKnownKeys(): KeyEntry[] {
  requireConfiguredKey();
  const keys: KeyEntry[] = [];
  const hex = process.env.DM_ENCRYPTION_KEY;
  if (hex && /^[0-9a-fA-F]{64}$/.test(hex)) {
    keys.push({ id: KEY_ID_CURRENT, key: Buffer.from(hex, "hex") });
  } else {
    keys.push({ id: KEY_ID_LEGACY, key: deriveLegacyKey() });
  }
  const oldHex = process.env.DM_ENCRYPTION_KEY_OLD;
  if (oldHex && /^[0-9a-fA-F]{64}$/.test(oldHex)) {
    keys.push({ id: KEY_ID_OLD, key: Buffer.from(oldHex, "hex") });
  }
  // 現行鍵が DM_ENCRYPTION_KEY の場合、設定前に派生鍵で暗号化された
  // dm1 暗号文の復号用に派生鍵も候補に入れる。
  if (keys[0].id === KEY_ID_CURRENT && process.env.NEXTAUTH_SECRET) {
    keys.push({ id: KEY_ID_LEGACY, key: deriveLegacyKey() });
  }
  return keys;
}

/** 暗号化に使う現行鍵 (先頭)。 */
function getKey(): Buffer {
  return getKnownKeys()[0].key;
}

function tryDecryptWithKey(buf: Buffer, key: Buffer): string | null {
  try {
    if (buf.length < 28) return null; // iv(12) + tag(16) に満たない = 壊れた値
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ciphertext = buf.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** 平文 → 暗号文 (base64)。空文字はそのまま返す (画像のみメッセージ用)。 */
export function encrypt(text: string): string {
  if (!text) return text;
  const known = getKnownKeys();
  const { id, key } = known[0];
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX_V2}${id}:` + Buffer.concat([iv, tag, ciphertext]).toString("base64");
}

/**
 * 暗号文 → 平文。暗号文の形でなければ入力をそのまま返す (旧平文行の互換用)。
 * dm2 は鍵 ID で鍵を引き、見つからなければ全ての既知の鍵を試す。
 * dm1 (鍵 ID 無し) は全ての既知の鍵を順に試す (ローテーション前の暗号文用)。
 * どの鍵でも復号できない場合は暗号文のまま返す (画面を落とさない)。
 */
export function decrypt(b64: string): string {
  if (!b64) return b64;
  const known = getKnownKeys();
  if (b64.startsWith(PREFIX_V2)) {
    const rest = b64.slice(PREFIX_V2.length);
    const sep = rest.indexOf(":");
    if (sep > 0) {
      const keyId = rest.slice(0, sep);
      const buf = Buffer.from(rest.slice(sep + 1), "base64");
      const ordered = [...known].sort((a, b) => (a.id === keyId ? -1 : b.id === keyId ? 1 : 0));
      for (const { key } of ordered) {
        const out = tryDecryptWithKey(buf, key);
        if (out !== null) return out;
      }
    }
    return b64;
  }
  if (!b64.startsWith(PREFIX)) return b64;
  const buf = Buffer.from(b64.slice(PREFIX.length), "base64");
  for (const { key } of known) {
    const out = tryDecryptWithKey(buf, key);
    if (out !== null) return out;
  }
  // 鍵違い・破損などで復号できない場合は暗号文のまま返す (画面を落とさない)。
  return b64;
}

/** 画面表示用の復号プレースホルダ (2026-12-10 連続スイープ 1341 #5)。 */
export const DM_DECRYPT_FAILED_PLACEHOLDER = "復号できませんでした";

/**
 * 画面表示用の復号。暗号文の形 (dm1:/dm2: 始まり) なのにどの鍵でも
 * 復号できない場合は暗号文をそのまま返さずプレースホルダにする。
 * 鍵ローテーション失敗時に Base64 暗号文が一覧・会話・検索結果に
 * 漏れるのを防ぐ。平文・復号成功時は decrypt と同じ結果を返す。
 * 注意: 平文メッセージが dm1:/dm2: で始まる場合 (実質あり得ないが)、
 * 復号できなければプレースホルダになる。
 */
export function decryptForDisplay(text: string): string {
  if (!text) return text;
  const out = decrypt(text);
  if (out === text && (text.startsWith(PREFIX_V2) || text.startsWith(PREFIX))) {
    return DM_DECRYPT_FAILED_PLACEHOLDER;
  }
  return out;
}
