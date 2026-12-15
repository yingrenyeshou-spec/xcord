import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";

const MAX_IMAGE_BYTES = 8_500_000;
const MAX_REDIRECTS = 2;
const REQUEST_TIMEOUT_MS = 10_000;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

type ResolvedAddress = { address: string; family: 4 | 6 };

function ipv4ToNumber(value: string): number {
  return value.split(".").reduce((n, part) => n * 256 + Number(part), 0) >>> 0;
}

function inCidr4(value: string, network: string, prefix: number): boolean {
  const ip = ipv4ToNumber(value);
  const base = ipv4ToNumber(network);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ip & mask) === (base & mask);
}

function ipv6ToBytes(input: string): number[] | null {
  let value = input.toLowerCase();
  const zoneIndex = value.indexOf("%");
  if (zoneIndex !== -1) value = value.slice(0, zoneIndex);
  // 2026-12-13 連続スイープ: 埋め込み IPv4 表記 (64:ff9b::169.254.169.254
  // や ::127.0.0.1) はグループ判定で弾かれて素通りしていた。末尾の
  // ドット表記を16進2グループへ展開してから判定する。
  if (value.includes(".")) {
    const lastColon = value.lastIndexOf(":");
    if (lastColon === -1) return null;
    const v4 = value.slice(lastColon + 1);
    if (net.isIP(v4) !== 4) return null;
    const octets = v4.split(".").map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    value = `${value.slice(0, lastColon)}:${hi}:${lo}`;
  }
  if (!value.includes("::")) {
    const groups = value.split(":");
    if (groups.length !== 8) return null;
    const out: number[] = [];
    for (const group of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      const n = parseInt(group, 16);
      out.push((n >> 8) & 0xff, n & 0xff);
    }
    return out;
  }
  if (value.indexOf("::") !== value.lastIndexOf("::")) return null;
  const [left, right] = value.split("::");
  const leftGroups = left ? left.split(":") : [];
  const rightGroups = right ? right.split(":") : [];
  if (leftGroups.some((g) => !/^[0-9a-f]{1,4}$/.test(g)) || rightGroups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  if (leftGroups.length + rightGroups.length > 7) return null;
  const groups = [
    ...leftGroups,
    ...Array(8 - leftGroups.length - rightGroups.length).fill("0"),
    ...rightGroups,
  ];
  const out: number[] = [];
  for (const group of groups) {
    const n = parseInt(group || "0", 16);
    out.push((n >> 8) & 0xff, n & 0xff);
  }
  return out.length === 16 ? out : null;
}

function ipv6InPrefix(value: string, prefixBytes: number[], prefixBits: number): boolean {
  const bytes = ipv6ToBytes(value);
  if (!bytes) return false;
  const fullBytes = Math.floor(prefixBits / 8);
  const remaining = prefixBits % 8;
  for (let i = 0; i < fullBytes; i += 1) {
    if (bytes[i] !== prefixBytes[i]) return false;
  }
  if (remaining > 0) {
    const mask = (0xff << (8 - remaining)) & 0xff;
    if ((bytes[fullBytes] & mask) !== (prefixBytes[fullBytes] & mask)) return false;
  }
  return true;
}

export function isForbiddenAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) {
    return [
      ["0.0.0.0", 8],
      ["10.0.0.0", 8],
      ["100.64.0.0", 10],
      ["127.0.0.0", 8],
      ["169.254.0.0", 16],
      ["172.16.0.0", 12],
      ["192.0.0.0", 24],
      ["192.0.2.0", 24],
      ["192.168.0.0", 16],
      ["198.18.0.0", 15],
      ["198.51.100.0", 24],
      ["203.0.113.0", 24],
      ["192.88.99.0", 24], // 廃止済み 6to4 リレー anycast (2026-12-15 0941 C班 #4)
      ["224.0.0.0", 4],
      // 2026-12-13 連続スイープ: 240.0.0.0/4 (予約。255.255.255.255 含む)
      ["240.0.0.0", 4],
    ].some(([network, bits]) => inCidr4(address, String(network), Number(bits)));
  }
  if (family === 6) {
    const normalized = address.toLowerCase();
    if (normalized === "::" || normalized === "::1") return true;
    const bytes = ipv6ToBytes(normalized);
    if (bytes && bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
      const mapped = bytes.slice(12).join(".");
      if (mapped.split(".").every((part) => Number(part) >= 0 && Number(part) <= 255)) return isForbiddenAddress(mapped);
    }
    const mapped = normalized.startsWith("::ffff:") ? normalized.slice(7) : "";
    if (mapped && net.isIP(mapped) === 4) return isForbiddenAddress(mapped);
    return [
      { bytes: [0xfc, 0, 0, 0], bits: 7 }, // Unique local
      { bytes: [0xfe, 0x80, 0, 0], bits: 10 }, // Link local
      { bytes: [0xff, 0, 0, 0], bits: 8 }, // Multicast
      { bytes: [0x20, 0x01, 0x0d, 0xb8], bits: 32 }, // Documentation space
      // 2026-12-13 連続スイープ: 変換系プレフィックスは埋め込んだ IPv4
      // (内部アドレス含む) へ到達し得るため丸ごと遮断する。
      { bytes: [0x00, 0x64, 0xff, 0x9b], bits: 96 }, // NAT64 64:ff9b::/96
      { bytes: [0x00, 0x64, 0xff, 0x9b, 0x00, 0x01], bits: 48 }, // local-use NAT64 64:ff9b:1::/48
      { bytes: [0x20, 0x02, 0, 0], bits: 16 }, // 6to4 2002::/16
      { bytes: [0x20, 0x01, 0, 0], bits: 32 }, // Teredo 2001::/32
      { bytes: [0, 0, 0, 0], bits: 96 }, // ::/96 (IPv4-compatible 等。:: と ::1 含む)
      // 2026-12-15 連続スイープ 0941 C班 #4: 残っていた特殊レンジ。
      // fec0::/10 は廃止済みサイトローカルだが内部で使われ得る。
      { bytes: [0xfe, 0xc0, 0, 0], bits: 10 }, // Site-local (deprecated)
      { bytes: [0x01, 0, 0, 0, 0, 0, 0, 0], bits: 64 }, // Discard-only 100::/64
      { bytes: [0x20, 0x01, 0x00, 0x02], bits: 48 }, // Benchmarking 2001:2::/48
      { bytes: [0x20, 0x01, 0x00, 0x10], bits: 28 }, // ORCHID (deprecated) 2001:10::/28
      { bytes: [0x20, 0x01, 0x00, 0x20], bits: 28 }, // ORCHIDv2 2001:20::/28
      { bytes: [0x3f, 0xff, 0, 0], bits: 20 }, // Documentation 3fff::/20
      { bytes: [0x5f, 0x00, 0, 0], bits: 16 }, // SRv6 SIDs 5f00::/16
    ].some((item) => ipv6InPrefix(normalized, [...item.bytes, ...Array(12).fill(0)], item.bits));
  }
  return true;
}

// URL.hostname は IPv6 リテラルを "[2606:...]" と括弧付きで返す。
// そのまま dns.lookup / net.isIP / servername に渡すと解決に失敗し、
// 公開 IPv6 リテラル URL が一律取得不能だった (2026-12-15 0941 C班 #4)。
export function bareHostname(hostname: string): string {
  const host = hostname.trim();
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

function normalizeHost(value: string): string {
  return bareHostname(value).toLowerCase().replace(/\.$/, "");
}

function configuredAllowedHosts(): string[] {
  const configured: string[] = [];

  for (const raw of (process.env.AI_IMAGE_ALLOWED_HOSTS || "").split(",")) {
    const value = raw.trim();
    if (!value) continue;
    try {
      const candidate = value.includes("://") ? new URL(value) : new URL(`https://${value}`);
      if (candidate.protocol === "https:" && candidate.port && candidate.port !== "443") continue;
      configured.push(normalizeHost(candidate.hostname));
    } catch {
      // Ignore malformed optional allowlist entries.
    }
  }

  const imageKitEndpoint = process.env.IMAGEKIT_URL_ENDPOINT;
  if (imageKitEndpoint) {
    try {
      const u = new URL(imageKitEndpoint);
      if (u.protocol === "https:" && (!u.port || u.port === "443")) {
        configured.push(normalizeHost(u.hostname));
      }
    } catch {
      // Ignore malformed optional configuration.
    }
  }

  return [...new Set(configured.filter(Boolean))];
}

function isAllowedHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  const allowed = configuredAllowedHosts();
  return allowed.some((entry) => host === entry);
}

// C7: ホスト解決 + 解決先 IP のプライベート範囲チェック。
// fetch_url (aiTools.ts) からも使うため、画像用の許可ホスト制限なし版を
// 公開する。DNS リバインディング対策として、実際に接続する IP はこの
// 解決結果にピン留めし (lookup コールバック)、リダイレクト先でも毎回
// 解決し直す (fetchPinnedText 参照)。
export async function resolvePublicAddressForHost(
  rawHostname: string,
  deadlineAt?: number,
): Promise<ResolvedAddress> {
  const hostname = bareHostname(rawHostname);
  if (net.isIP(hostname)) {
    if (isForbiddenAddress(hostname)) throw new Error("内部ネットワークのアドレスは利用できません");
    return { address: hostname, family: net.isIP(hostname) as 4 | 6 };
  }
  // 2026-12-14 連続スイープ 0941 #11: DNS 解決にも全体デッドラインの
  // 残り時間を適用する (従来は解決が返らないと無期限に待った)。
  let records: Array<{ address: string; family: number }>;
  if (deadlineAt !== undefined) {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) throw new Error("取得がタイムアウトしました");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      records = await Promise.race([
        dns.lookup(hostname, { all: true, verbatim: true }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("取得がタイムアウトしました")), remainingMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  } else {
    records = await dns.lookup(hostname, { all: true, verbatim: true });
  }
  const addresses = records.map((r) => ({ address: r.address, family: r.family as 4 | 6 }));
  if (!addresses.length || addresses.some((r) => isForbiddenAddress(r.address))) {
    throw new Error("宛先アドレスが安全ではありません");
  }
  return addresses[0];
}

async function resolvePublicAddress(hostname: string, deadlineAt?: number): Promise<ResolvedAddress> {
  if (!isAllowedHost(hostname)) throw new Error("編集元画像のホストは許可されていません");
  return resolvePublicAddressForHost(hostname, deadlineAt);
}

function requestImage(
  url: URL,
  resolved: ResolvedAddress,
  deadlineAt: number,
): Promise<{ status: number; contentType: string; location: string | null; body: Buffer }> {
  return new Promise((resolvePromise, rejectPromise) => {
    // 2026-12-13 連続スイープ: timeout オプションは無通信タイマーのため、
    // 少しずつ流し続ける相手には効かない。開始時刻からの全体デッドライン
    // (リダイレクト全体で1つ) を別タイマーで持ち、超過で切断する。
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const resolve = (v: { status: number; contentType: string; location: string | null; body: Buffer }) => {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      resolvePromise(v);
    };
    const reject = (e: unknown) => {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      rejectPromise(e);
    };
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      reject(new Error("編集元画像の取得がタイムアウトしました"));
      return;
    }
    const req = https.request(
      {
        protocol: "https:",
        hostname: bareHostname(url.hostname),
        port: 443,
        path: `${url.pathname || "/"}${url.search}`,
        method: "GET",
        lookup: (_hostname, _options, callback) => callback(null, resolved.address, resolved.family),
        servername: bareHostname(url.hostname),
        headers: {
          Accept: "image/jpeg,image/png,image/gif,image/webp",
          "User-Agent": "Xcord-SafeImageFetcher/1.0",
        },
        timeout: remainingMs,
      },
      (response) => {
        const contentType = (response.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
        const location = typeof response.headers.location === "string" ? response.headers.location : null;
        if ([301, 302, 303, 307, 308].includes(response.statusCode || 0)) {
          response.destroy(); // #11: resume() の無期限ドレインをやめ即切断
          resolve({ status: response.statusCode || 0, contentType, location, body: Buffer.alloc(0) });
          return;
        }
        if (response.statusCode !== 200) {
          response.destroy(); // #11: resume() の無期限ドレインをやめ即切断
          resolve({ status: response.statusCode || 0, contentType, location, body: Buffer.alloc(0) });
          return;
        }
        if (!ALLOWED_IMAGE_TYPES.has(contentType)) {
          response.destroy(); // #11: resume() の無期限ドレインをやめ即切断
          reject(new Error("編集元URLが対応画像ではありません"));
          return;
        }
        const length = Number(response.headers["content-length"] || 0);
        if (Number.isFinite(length) && length > MAX_IMAGE_BYTES) {
          response.destroy(); // #11: resume() の無期限ドレインをやめ即切断
          reject(new Error("編集元画像が大きすぎます"));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        response.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_IMAGE_BYTES) {
            response.destroy(new Error("編集元画像が大きすぎます"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => resolve({ status: 200, contentType, location: null, body: Buffer.concat(chunks) }));
        response.on("error", reject);
      },
    );
    deadlineTimer = setTimeout(
      () => req.destroy(new Error("編集元画像の取得がタイムアウトしました")),
      remainingMs,
    );
    deadlineTimer.unref?.();
    req.on("timeout", () => req.destroy(new Error("編集元画像の取得がタイムアウトしました")));
    req.on("error", reject);
    req.end();
  });
}

export async function fetchTrustedImage(rawUrl: string): Promise<{ mimeType: string; buffer: Buffer }> {
  // 全体デッドラインはリダイレクト追従を含めて1つ (DNS 解決時間も含む)。
  const deadlineAt = Date.now() + REQUEST_TIMEOUT_MS;
  let current = new URL(rawUrl);
  if (current.username || current.password) throw new Error("認証情報付きURLは利用できません");
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    if (current.protocol !== "https:") throw new Error("編集元画像のURLはHTTPSのみ利用できます");
    if (current.port && current.port !== "443") throw new Error("443番ポート以外のURLは利用できません");
    const resolved = await resolvePublicAddress(current.hostname, deadlineAt);
    const response = await requestImage(current, resolved, deadlineAt);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (!response.location) throw new Error("編集元画像のリダイレクト先がありません");
      current = new URL(response.location, current);
      if (current.username || current.password) throw new Error("認証情報付きURLは利用できません");
      continue;
    }
    if (response.status !== 200) throw new Error(`編集元画像の取得に失敗しました (${response.status})`);
    return { mimeType: response.contentType, buffer: response.body };
  }
  throw new Error("編集元画像のリダイレクト回数が多すぎます");
}

// ---- C7: fetch_url 用の汎用ピン留めフェッチ ----
// 画像版と同じパターン: DNS 解決 → プライベート範囲を遮断 → 解決した IP に
// ピン留めして接続 (lookup) → リダイレクト先は毎回解決し直して再検証。
// http/https 両対応。本文は最大 1MB まで。許可ホストの制限はない
// (AI が任意の公開ページを読むためのツールなので) が、内部アドレスへは
// 解決・リダイレクトのどちらの経路でも到達できない。
const MAX_FETCH_TEXT_BYTES = 1_000_000;

function requestPinned(
  url: URL,
  resolved: ResolvedAddress,
  maxBytes: number,
  deadlineAt: number,
): Promise<{ status: number; contentType: string; location: string | null; body: Buffer }> {
  const isHttps = url.protocol === "https:";
  const lib = isHttps ? https : http;
  return new Promise((resolvePromise, rejectPromise) => {
    // requestImage と同じく全体デッドライン (無通信タイマーだけでは
    // 少しずつ流し続ける相手を切れない)。
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const resolve = (v: { status: number; contentType: string; location: string | null; body: Buffer }) => {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      resolvePromise(v);
    };
    const reject = (e: unknown) => {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      rejectPromise(e);
    };
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      reject(new Error("取得がタイムアウトしました"));
      return;
    }
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: bareHostname(url.hostname),
        port: url.port ? Number(url.port) : isHttps ? 443 : 80,
        path: `${url.pathname || "/"}${url.search}`,
        method: "GET",
        lookup: (_hostname, _options, callback) => callback(null, resolved.address, resolved.family),
        ...(isHttps ? { servername: bareHostname(url.hostname) } : {}),
        headers: {
          Accept: "text/html,application/json,text/*,*/*;q=0.1",
          "User-Agent": "Xcord-SafeFetcher/1.0",
        },
        timeout: remainingMs,
      } as any,
      (response) => {
        const contentType = (response.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
        const location = typeof response.headers.location === "string" ? response.headers.location : null;
        if ([301, 302, 303, 307, 308].includes(response.statusCode || 0)) {
          response.destroy(); // #11: resume() の無期限ドレインをやめ即切断
          resolve({ status: response.statusCode || 0, contentType, location, body: Buffer.alloc(0) });
          return;
        }
        if (response.statusCode !== 200) {
          response.destroy(); // #11: resume() の無期限ドレインをやめ即切断
          resolve({ status: response.statusCode || 0, contentType, location, body: Buffer.alloc(0) });
          return;
        }
        const length = Number(response.headers["content-length"] || 0);
        if (Number.isFinite(length) && length > maxBytes) {
          response.destroy(); // #11: resume() の無期限ドレインをやめ即切断
          reject(new Error("取得対象が大きすぎます"));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        response.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            response.destroy(new Error("取得対象が大きすぎます"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => resolve({ status: 200, contentType, location: null, body: Buffer.concat(chunks) }));
        response.on("error", reject);
      },
    );
    deadlineTimer = setTimeout(() => req.destroy(new Error("取得がタイムアウトしました")), remainingMs);
    deadlineTimer.unref?.();
    req.on("timeout", () => req.destroy(new Error("取得がタイムアウトしました")));
    req.on("error", reject);
    req.end();
  });
}

// ---- 固定ホスト向けの素の fetch でも使う共通ヘルパー ----
// 本文は上限付きで読む。Content-Length が分かれば読む前に弾き、
// ストリーム中もバイト数を数えて上限超過で打ち切る。
export async function readCappedBody(res: Response, maxBytes: number): Promise<Buffer> {
  const len = Number(res.headers.get("content-length") || 0);
  if (Number.isFinite(len) && len > maxBytes) {
    await res.body?.cancel().catch(() => {}); // #11: 読まない本文は即 cancel
    throw new Error(`応答が大きすぎます (${len} bytes)`);
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error(`応答が大きすぎます (${buf.length} bytes)`);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error(`応答が大きすぎます (>${maxBytes} bytes)`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

// 固定ホスト向け fetch の共通ヘルパー (2026-12-13 連続スイープ)。
// 従来の fetchWithTimeout (ai.ts / aiTools.ts) はヘッダ受信でタイマーを
// 解除していたため、本文読みが無期限・一部無上限だった。ここでは
// デッドラインを本文を読み切るまで保持し (超過で abort)、本文バイト数
// にも上限を付ける (超過で打ち切り)。呼び出し側は通常の Response と
// 同じく text() / json() / readCappedBody で読める。
export async function fetchWithDeadline(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  maxBodyBytes: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  let res: Response;
  try {
    // 2026-12-15 連続スイープ 0141 #15: リダイレクトは既定で追従しない
    // (manual)。fetch の既定 follow は Authorization 以外のカスタム
    // 認証ヘッダ (x-goog-api-key 等) をリダイレクト先へ送り続けるため、
    // 固定ホスト API が別ホストへ誘導されると鍵が漏れる。呼び出し側が
    // 明示的に redirect: "follow" を渡した場合だけ、同一オリジン
    // (scheme+host+port) 内のリダイレクトに限って最大 5 回追従する。
    // redirect: "error" の明示指定はそのまま尊重する。
    const followSameHost = init.redirect === "follow";
    let currentUrl = url;
    let currentInit: RequestInit = {
      ...init,
      redirect: init.redirect === "error" ? "error" : "manual",
    };
    for (let hop = 0; ; hop += 1) {
      res = await fetch(currentUrl, { ...currentInit, signal: controller.signal });
      if (!followSameHost || ![301, 302, 303, 307, 308].includes(res.status)) break;
      const location = res.headers.get("location");
      if (!location || hop >= 5) break;
      const next = new URL(location, currentUrl);
      if (next.origin !== new URL(currentUrl).origin) {
        await res.body?.cancel().catch(() => {});
        throw new Error("別ホストへのリダイレクトは許可されていません");
      }
      await res.body?.cancel().catch(() => {});
      const method = (currentInit.method || "GET").toUpperCase();
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        const headers = new Headers(currentInit.headers);
        headers.delete("content-type");
        headers.delete("content-length");
        currentInit = { ...currentInit, method: "GET", body: undefined, headers };
      } else if (
        currentInit.body != null &&
        typeof currentInit.body !== "string" &&
        !(currentInit.body instanceof URLSearchParams)
      ) {
        // 再送できない本文 (FormData / ストリーム等) は追従しない。
        throw new Error("リダイレクト時に本文を再送できません");
      }
      currentUrl = next.toString();
    }
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`timeout after ${timeoutMs}ms`);
    }
    throw err;
  }
  const declared = Number(res.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > maxBodyBytes) {
    clearTimeout(timer);
    await res.body?.cancel().catch(() => {});
    throw new Error(`応答が大きすぎます (${declared} bytes)`);
  }
  // 本文を持てないステータスはそのまま返す (new Response が投げるため)。
  if (!res.body || [101, 103, 204, 205, 304].includes(res.status)) {
    clearTimeout(timer);
    return res;
  }
  const reader = res.body.getReader();
  let total = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(streamController) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          clearTimeout(timer);
          streamController.close();
          return;
        }
        if (!value) return;
        total += value.length;
        if (total > maxBodyBytes) {
          clearTimeout(timer);
          await reader.cancel().catch(() => {});
          streamController.error(new Error(`応答が大きすぎます (>${maxBodyBytes} bytes)`));
          return;
        }
        streamController.enqueue(value);
      } catch (err) {
        // デッドライン超過による abort もここへ来る (本文読みの打ち切り)。
        clearTimeout(timer);
        streamController.error(
          err instanceof Error && err.name === "AbortError"
            ? new Error(`timeout after ${timeoutMs}ms`)
            : err,
        );
      }
    },
    async cancel(reason) {
      clearTimeout(timer);
      await reader.cancel(reason).catch(() => {});
    },
  });
  return new Response(stream, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

async function fetchPinnedRaw(
  rawUrl: string,
  opts: { maxBytes?: number; timeoutMs?: number; maxRedirects?: number } = {},
): Promise<{ finalUrl: string; status: number; contentType: string; body: Buffer }> {
  const maxBytes = opts.maxBytes ?? MAX_FETCH_TEXT_BYTES;
  const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
  // 全体デッドラインはリダイレクト追従を含めて1つ (DNS 解決時間も含む)。
  const deadlineAt = Date.now() + timeoutMs;
  const maxRedirects = opts.maxRedirects ?? MAX_REDIRECTS;
  let current = new URL(rawUrl);
  if (current.username || current.password) throw new Error("認証情報付きURLは利用できません");
  for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
    if (current.protocol !== "http:" && current.protocol !== "https:") {
      throw new Error("http/https のURLのみ取得できます");
    }
    // fetchTrustedImage と同じく既定ポート (http:80 / https:443) 以外は
    // 拒否する。任意ポートを許すと公開ホストのポート probe や非 HTTP
    // サービスへの固定 GET に使える。
    if (current.port && current.port !== (current.protocol === "https:" ? "443" : "80")) {
      throw new Error("既定ポート以外のURLは利用できません");
    }
    const resolved = await resolvePublicAddressForHost(current.hostname, deadlineAt);
    const response = await requestPinned(current, resolved, maxBytes, deadlineAt);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (!response.location) throw new Error("リダイレクト先がありません");
      current = new URL(response.location, current);
      if (current.username || current.password) throw new Error("認証情報付きURLは利用できません");
      continue;
    }
    return {
      finalUrl: current.toString(),
      status: response.status,
      contentType: response.contentType,
      body: response.body,
    };
  }
  throw new Error("リダイレクト回数が多すぎます");
}

export async function fetchPinnedText(
  rawUrl: string,
  opts: { maxBytes?: number; timeoutMs?: number; maxRedirects?: number } = {},
): Promise<{ finalUrl: string; status: number; contentType: string; text: string }> {
  const r = await fetchPinnedRaw(rawUrl, opts);
  return { finalUrl: r.finalUrl, status: r.status, contentType: r.contentType, text: r.body.toString("utf8") };
}

// 画像・音声などバイナリが必要な場合のピン留めフェッチ。DNS 解決・
// プライベート範囲遮断・IP ピン留め・リダイレクト再検証・サイズ上限は
// fetchPinnedText と同じ。本文は上限バイト数までしか読まない。
export async function fetchPinnedBuffer(
  rawUrl: string,
  opts: { maxBytes?: number; timeoutMs?: number; maxRedirects?: number } = {},
): Promise<{ finalUrl: string; status: number; contentType: string; buffer: Buffer }> {
  const r = await fetchPinnedRaw(rawUrl, opts);
  return { finalUrl: r.finalUrl, status: r.status, contentType: r.contentType, buffer: r.body };
}
