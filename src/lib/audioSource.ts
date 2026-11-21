// 音源の解決: MEGA FLAC (ロスレス) と Git Opus の切り替え口。
//
// 方針 (設計書 4.3 + フォルダ対応 v2):
// - 曲ごとに MEGA のフォルダ内ファイルがあるかどうかを megaFlac.ts の
//   対応表で見る。エントリがある曲は MEGA の FLAC、無い曲は従来の
//   Git Opus (.b64)。
// - フォルダ内の曲を単独リンク (mega.nz/file/<handle>#<key>) に直すと
//   MEGA は ENOENT を返すため、公開リンクは使わない。代わりに
//   MEGA 直APIの g コマンドで DL 用 URL を取り、暗号化バイト列を
//   GET して WebCrypto AES-CTR で復号する (megajs は使わない。
//   megajs の loadAttributes は ca:1 付きで古いスナップショットを
//   返す罠があるため、フォルダの列挙も直APIで行う — 列挙は
//   mega-folder-extract-v2.cjs 参照)。
// - MEGA からの取得に失敗したら Git Opus にフォールバックする
//   (エラー画面は出さない。音質バッジが Opus になるだけ)。
// - リズムの offset・BPM・durationSec は変わらない (同じマスター)。
import { getMegaFlacEntry, MEGA_FOLDER_HANDLE, type MegaFlacEntry } from "./megaFlac";

/** 音源の種類。 */
export type AudioSourceKind = "git-opus" | "mega-flac" | "mega-flac-16";

/** 解決済みの音源 (同期・表引きだけ。ネットワークは使わない)。 */
export interface ResolvedAudioSource {
  kind: AudioSourceKind;
  /** 表示用ラベル: "Opus" / "24/96" / "24/48" / "16/44.1"。 */
  qualityLabel: string;
  /** MEGA フォルダ対応エントリ。Git Opus のときは null。 */
  megaEntry: MegaFlacEntry | null;
}

/** MEGA API (g コマンド) が終わるまでの上限 (ms)。
 *  DL 用 URL の発行だけなので短め。超えたら Opus にフォールバックする。 */
export const MEGA_FLAC_TIMEOUT_MS = 180_000;

/** MEGA の暗号化ファイル本体の GET が終わるまでの上限 (ms)。
 *  最大 124MB の FLAC を想定し、遅い回線でも届くよう 5 分。
 *  超えたら Opus にフォールバックする (エラー画面は出さない)。 */
export const MEGA_FLAC_DOWNLOAD_TIMEOUT_MS = 300_000;

/** MEGA 直APIのエンドポイント。公開フォルダのためログインは要らない。
 *  Access-Control-Allow-Origin: * のためブラウザから直接呼べる。 */
const MEGA_API_URL = "https://g.api.mega.co.nz/cs";

/** 音質ラベルをサンプリング周波数とビット深度から作る
 *  ("24/96" / "24/48" / "16/44.1")。 */
export function flacQualityLabel(sampleRate: number, bits: number): string {
  const khz = sampleRate >= 1000 ? sampleRate / 1000 : sampleRate;
  const khzStr = Number.isInteger(khz) ? String(khz) : khz.toFixed(1);
  return `${bits}/${khzStr}`;
}

/** 曲の音源を解決する (同期・表引きだけ。ネットワークは使わない)。
 *  MEGA エントリがある曲は FLAC、無い曲は Git Opus。
 *  引数は id だけ見る (IllitSong / MusicSong のどちらでも呼べる)。 */
export function resolveAudioSource(song: { id: string }): ResolvedAudioSource {
  const entry = getMegaFlacEntry(song.id);
  if (entry) {
    const kind: AudioSourceKind = entry.bits >= 24 ? "mega-flac" : "mega-flac-16";
    return {
      kind,
      qualityLabel: flacQualityLabel(entry.sampleRate, entry.bits),
      megaEntry: entry,
    };
  }
  return { kind: "git-opus", qualityLabel: "Opus", megaEntry: null };
}

/** 曲の表示用音質 (バッジ用)。MEGA エントリがある曲はその音質、
 *  無い曲は "Opus"。エントリ未定の曲は Opus と表示する
 *  (実際に流れるのも Opus のため)。 */
export function getAudioQuality(song: { id: string }): string {
  return resolveAudioSource(song).qualityLabel;
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/** base64url (MEGA のファイルキー形式) をバイト列に直す。 */
function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const std = s.replace(/-/g, "+").replace(/_/g, "/");
  const padded = std + "=".repeat((4 - (std.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** MEGA のファイルキー (32 バイト) から AES 鍵 (16 バイト) を取り出す。
 *  megajs の unmergeKeyMac と同じ: 前半 16 バイトと後半 16 バイトの XOR。 */
function megaAesKey(key32: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = key32[i] ^ key32[16 + i];
  return out;
}

/** MEGA の暗号化バイト列を WebCrypto AES-CTR で復号する。
 *  megajs の CTR クラスと同じ計算: AES 鍵 = unmerge(key)[0:16]、
 *  IV = key[16:24] + 8 ゼロバイト。WebCrypto の length: 64 は
 *  カウンタの低位 64 ビットだけを進める指定で、ファイルが
 *  2^68 バイト未満なら Node の aes-128-ctr (128 ビット全体を
 *  進める) と同一の結果になる。 */
export async function decryptMegaFlacBytes(cipher: Uint8Array, keyB64: string): Promise<Uint8Array> {
  const key32 = b64urlToBytes(keyB64);
  if (key32.length !== 32) {
    throw new Error("MEGA ファイルキーの長さが 32 バイトではありません");
  }
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("WebCrypto が使えません (非セキュアコンテキストの可能性)");
  }
  const aesKey = megaAesKey(key32);
  const iv = new Uint8Array(16);
  iv.set(key32.slice(16, 24), 0);
  const cryptoKey = await subtle.importKey("raw", aesKey, { name: "AES-CTR" }, false, ["decrypt"]);
  // subtle.decrypt は ArrayBuffer バックのビューしか受けないためコピーする。
  const cipherCopy: Uint8Array<ArrayBuffer> = new Uint8Array(cipher);
  const plain = await subtle.decrypt({ name: "AES-CTR", counter: iv, length: 64 }, cryptoKey, cipherCopy);
  return new Uint8Array(plain);
}

/** フォルダ内の子ファイルの DL 用 URL を取る (g コマンド)。
 *  共有フォルダの子はフォルダ経由でしか落とせないため、URL の
 *  クエリにフォルダハンドル (n=DqoCGYoB)、body の n にファイル
 *  ハンドルを入れる。ssl: 2 で https の DL 用 URL を取る
 *  (ssl: 0 だと http になり、https ページから混在コンテンツで
 *  ブロックされる)。 */
export async function getMegaDownloadUrl(handle: string): Promise<{ url: string; size: number }> {
  const id = Math.floor(Math.random() * 1e9);
  const res = await fetch(`${MEGA_API_URL}?id=${id}&n=${MEGA_FOLDER_HANDLE}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify([{ a: "g", g: 1, ssl: 2, n: handle }]),
  });
  if (!res.ok) {
    throw new Error(`MEGA API が HTTP ${res.status} を返しました`);
  }
  const json = (await res.json()) as Array<{ g?: string; s?: number; e?: number }>;
  const first = Array.isArray(json) ? json[0] : undefined;
  if (!first || typeof first.g !== "string" || !first.g.startsWith("https://")) {
    throw new Error(`MEGA の DL 用 URL が取れませんでした (e=${first?.e ?? "?"})`);
  }
  return { url: first.g, size: first.s ?? 0 };
}

/** MEGA フォルダ内の FLAC を取得して復号する。
 *  失敗したら throw する (呼び出し側で Opus にフォールバックする)。 */
export async function fetchMegaFlacBytes(entry: MegaFlacEntry): Promise<Uint8Array> {
  const { url, size } = await withTimeout(
    getMegaDownloadUrl(entry.handle),
    MEGA_FLAC_TIMEOUT_MS,
    "MEGA DL 用 URL の取得がタイムアウトしました",
  );
  if (size !== 0 && size !== entry.size) {
    throw new Error(`MEGA のファイルサイズが対応表と違います (api=${size}, table=${entry.size})`);
  }
  const res = await withTimeout(
    fetch(url),
    MEGA_FLAC_DOWNLOAD_TIMEOUT_MS,
    "MEGA FLAC の取得がタイムアウトしました",
  );
  if (!res.ok) {
    throw new Error(`MEGA FLAC の取得に失敗しました (HTTP ${res.status})`);
  }
  const cipher = new Uint8Array(await res.arrayBuffer());
  if (cipher.length !== entry.size) {
    throw new Error(`MEGA FLAC のサイズが対応表と違います (${cipher.length} != ${entry.size})`);
  }
  const plain = await decryptMegaFlacBytes(cipher, entry.key);
  if (plain.length < 4 || plain[0] !== 0x66 || plain[1] !== 0x4c || plain[2] !== 0x61 || plain[3] !== 0x43) {
    throw new Error("復号した FLAC の先頭が fLaC ではありません");
  }
  return plain;
}

export interface AudioLoadResult {
  kind: AudioSourceKind;
  qualityLabel: string;
  /** MEGA FLAC の中身 (復号済み)。Opus フォールバックのときは null。 */
  flacBytes: Uint8Array | null;
}

/** 曲の音源を読み込む。MEGA FLAC があればそれを試し、失敗したら
 *  Git Opus にフォールバックする (flacBytes: null を返す。
 *  呼び出し側は従来の getIllitAudioUrl 経由で Opus を読む)。
 *  megaFetch を差し替えられるのは Node での単体確認用。 */
export async function loadAudioWithFallback(
  song: { id: string },
  megaFetch: (entry: MegaFlacEntry) => Promise<Uint8Array> = fetchMegaFlacBytes,
): Promise<AudioLoadResult> {
  const resolved = resolveAudioSource(song);
  if (resolved.kind === "git-opus" || !resolved.megaEntry) {
    return { kind: "git-opus", qualityLabel: "Opus", flacBytes: null };
  }
  try {
    const bytes = await megaFetch(resolved.megaEntry);
    if (!bytes || bytes.length === 0) {
      throw new Error("MEGA FLAC が空でした");
    }
    return { kind: resolved.kind, qualityLabel: resolved.qualityLabel, flacBytes: bytes };
  } catch (err) {
    // MEGA の転送量制限 (無料枠は IP あたり約 5GB/6 時間) や
    // ネットワーク・復号の失敗は、ここで Opus に落とす。
    // エラー画面は出さない (音質バッジが Opus になるだけ)。
    try {
      console.warn(`[audioSource] MEGA FLAC の取得に失敗したため Opus にフォールバックします (${song.id}):`, err);
    } catch {
      /* ログが出せなくても進む */
    }
    return { kind: "git-opus", qualityLabel: "Opus", flacBytes: null };
  }
}
