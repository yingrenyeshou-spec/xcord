// テトリス独立サイトのゲスト名チェック (2026-12-15)。
//
// ゲスト名は重複禁止 (ユーザー要望): 既存ユーザーの username /
// displayName、予約語、現在接続中 (＋切断後30分の猶予) の他のゲスト名、
// 戦闘力ランキングに載っている他のゲスト名 (TetrisGuestRating.nameKey) と
// 重なる名前は使えない。接続時の強制チェックと予約は server.js の
// acceptGuest が行い、ここは入力時の事前チェック用 API が使う。
// 正規化ルールは server.js の normalizeGuestNameKey と揃えること
// (NFKC → 小文字化 → 空白・ゼロ幅・双方向制御文字を除去)。

import { createHash } from "crypto";
import { prisma } from "./prisma";

/** ゲスト名の上限 (文字単位)。server.js / 独立サイト側と揃える。 */
export const GUEST_NAME_MAX = 12;

/** なりすまし防止の予約語 (正規化キーで比較)。server.js と揃える。 */
export const GUEST_NAME_RESERVED = new Set([
  "ゲスト",
  "guest",
  "運営",
  "管理者",
  "公式",
  "admin",
  "administrator",
  "system",
  "xcord",
]);

/** 表示用に整える: 制御文字除去・最大12文字・前後空白除去。 */
export function sanitizeGuestName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.replace(
    /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g,
    "",
  );
  return Array.from(cleaned.trim()).slice(0, GUEST_NAME_MAX).join("").trim();
}

/** 重複判定用のキー。全角/半角・大文字小文字・空白の違いを同一視する。 */
export function normalizeGuestNameKey(name: string): string {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, "");
}

export type GuestNameCheck =
  | { ok: true; name: string }
  | { ok: false; name: string; reason: "empty" | "reserved" | "taken-user" | "taken-guest" | "too-long" };

const USER_NAME_KEYS_CACHE_MS = 60_000;
let userNameKeysCache: { at: number; keys: Set<string> } | null = null;
let userNameKeysInflight: Promise<Set<string>> | null = null;

async function cachedUserNameKeys(): Promise<Set<string>> {
  const now = Date.now();
  if (userNameKeysCache && now - userNameKeysCache.at < USER_NAME_KEYS_CACHE_MS) {
    return userNameKeysCache.keys;
  }
  if (!userNameKeysInflight) {
    userNameKeysInflight = (async () => {
      const users = await prisma.user.findMany({
        select: { username: true, displayName: true },
        take: 10000,
      });
      const keys = new Set<string>();
      for (const u of users) {
        keys.add(normalizeGuestNameKey(u.username));
        if (u.displayName) keys.add(normalizeGuestNameKey(u.displayName));
      }
      userNameKeysCache = { at: Date.now(), keys };
      return keys;
    })().finally(() => {
      userNameKeysInflight = null;
    });
  }
  return userNameKeysInflight;
}

type GuestNameRegistry = {
  isTakenByOther: (key: string, guestId: string) => boolean;
};

/** server.js が global に置く接続中ゲスト名の予約表 (同一プロセス前提)。 */
function guestNameRegistry(): GuestNameRegistry | null {
  const reg = (globalThis as Record<string, unknown>)._tetrisGuestNameRegistry;
  if (
    reg &&
    typeof reg === "object" &&
    typeof (reg as GuestNameRegistry).isTakenByOther === "function"
  ) {
    return reg as GuestNameRegistry;
  }
  return null;
}

/**
 * ゲスト名が使えるか判定する (予約はしない。予約は接続時に server.js が
 * 原子的に行うため、チェック通過後に他のゲストが先に取る可能性はある)。
 * guestId は自分の再接続・名前変更を自分自身と重複扱いしないために使う。
 */
export async function checkGuestName(
  rawName: unknown,
  guestId: string,
): Promise<GuestNameCheck> {
  // 2026-12-16 連続スイープ 0941 #9: 巨大文字列を全体正規化してから
  // 12字に切る前に、64字超は即拒否する。
  if (typeof rawName === "string" && rawName.length > 64) {
    return { ok: false, name: "", reason: "too-long" };
  }
  const name = sanitizeGuestName(rawName);
  if (!name) return { ok: false, name, reason: "empty" };
  const key = normalizeGuestNameKey(name);
  if (!key) return { ok: false, name, reason: "empty" };
  if (GUEST_NAME_RESERVED.has(key)) return { ok: false, name, reason: "reserved" };

  const registry = guestNameRegistry();
  if (registry?.isTakenByOther(key, guestId)) {
    return { ok: false, name, reason: "taken-guest" };
  }

  // ランキングに載っているゲストの名前は永続的にそのゲストのもの。
  // 自分自身 (同じ guestId のハッシュ) なら再使用できる。
  const persistedOwner = await prisma.tetrisGuestRating.findUnique({
    where: { nameKey: key },
    select: { guestKeyHash: true },
  });
  if (persistedOwner) {
    const myHash = guestId
      ? createHash("sha256").update(guestId).digest("hex")
      : "";
    if (persistedOwner.guestKeyHash !== myHash) {
      return { ok: false, name, reason: "taken-guest" };
    }
  }

  // 既存ユーザーの username / displayName との重複。NFKC 等の表記ゆれまで
  // 見るため全件を正規化して比較する。2026-12-16 連続スイープ 0941 #9:
  // 未認証で叩けるため、正規化済み名前集合を 60 秒キャッシュする
  // (server.js 側と同じ間隔。従来は毎回全ユーザー走査だった)。
  const takenKeys = await cachedUserNameKeys();
  if (takenKeys.has(key)) {
    return { ok: false, name, reason: "taken-user" };
  }
  return { ok: true, name };
}
