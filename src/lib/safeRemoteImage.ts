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
      ["224.0.0.0", 4],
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
    ].some((item) => ipv6InPrefix(normalized, [...item.bytes, ...Array(12).fill(0)], item.bits));
  }
  return true;
}

function normalizeHost(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, "");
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
export async function resolvePublicAddressForHost(hostname: string): Promise<ResolvedAddress> {
  if (net.isIP(hostname)) {
    if (isForbiddenAddress(hostname)) throw new Error("内部ネットワークのアドレスは利用できません");
    return { address: hostname, family: net.isIP(hostname) as 4 | 6 };
  }
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  const addresses = records.map((r) => ({ address: r.address, family: r.family as 4 | 6 }));
  if (!addresses.length || addresses.some((r) => isForbiddenAddress(r.address))) {
    throw new Error("宛先アドレスが安全ではありません");
  }
  return addresses[0];
}

async function resolvePublicAddress(hostname: string): Promise<ResolvedAddress> {
  if (!isAllowedHost(hostname)) throw new Error("編集元画像のホストは許可されていません");
  return resolvePublicAddressForHost(hostname);
}

function requestImage(url: URL, resolved: ResolvedAddress): Promise<{ status: number; contentType: string; location: string | null; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        protocol: "https:",
        hostname: url.hostname,
        port: 443,
        path: `${url.pathname || "/"}${url.search}`,
        method: "GET",
        lookup: (_hostname, _options, callback) => callback(null, resolved.address, resolved.family),
        servername: url.hostname,
        headers: {
          Accept: "image/jpeg,image/png,image/gif,image/webp",
          "User-Agent": "Xcord-SafeImageFetcher/1.0",
        },
        timeout: REQUEST_TIMEOUT_MS,
      },
      (response) => {
        const contentType = (response.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
        const location = typeof response.headers.location === "string" ? response.headers.location : null;
        if ([301, 302, 303, 307, 308].includes(response.statusCode || 0)) {
          response.resume();
          resolve({ status: response.statusCode || 0, contentType, location, body: Buffer.alloc(0) });
          return;
        }
        if (response.statusCode !== 200) {
          response.resume();
          resolve({ status: response.statusCode || 0, contentType, location, body: Buffer.alloc(0) });
          return;
        }
        if (!ALLOWED_IMAGE_TYPES.has(contentType)) {
          response.resume();
          reject(new Error("編集元URLが対応画像ではありません"));
          return;
        }
        const length = Number(response.headers["content-length"] || 0);
        if (Number.isFinite(length) && length > MAX_IMAGE_BYTES) {
          response.resume();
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
    req.on("timeout", () => req.destroy(new Error("編集元画像の取得がタイムアウトしました")));
    req.on("error", reject);
    req.end();
  });
}

export async function fetchTrustedImage(rawUrl: string): Promise<{ mimeType: string; buffer: Buffer }> {
  let current = new URL(rawUrl);
  if (current.username || current.password) throw new Error("認証情報付きURLは利用できません");
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    if (current.protocol !== "https:") throw new Error("編集元画像のURLはHTTPSのみ利用できます");
    if (current.port && current.port !== "443") throw new Error("443番ポート以外のURLは利用できません");
    const resolved = await resolvePublicAddress(current.hostname);
    const response = await requestImage(current, resolved);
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
  timeoutMs: number,
): Promise<{ status: number; contentType: string; location: string | null; body: Buffer }> {
  const isHttps = url.protocol === "https:";
  const lib = isHttps ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port ? Number(url.port) : isHttps ? 443 : 80,
        path: `${url.pathname || "/"}${url.search}`,
        method: "GET",
        lookup: (_hostname, _options, callback) => callback(null, resolved.address, resolved.family),
        ...(isHttps ? { servername: url.hostname } : {}),
        headers: {
          Accept: "text/html,application/json,text/*,*/*;q=0.1",
          "User-Agent": "Xcord-SafeFetcher/1.0",
        },
        timeout: timeoutMs,
      } as any,
      (response) => {
        const contentType = (response.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
        const location = typeof response.headers.location === "string" ? response.headers.location : null;
        if ([301, 302, 303, 307, 308].includes(response.statusCode || 0)) {
          response.resume();
          resolve({ status: response.statusCode || 0, contentType, location, body: Buffer.alloc(0) });
          return;
        }
        if (response.statusCode !== 200) {
          response.resume();
          resolve({ status: response.statusCode || 0, contentType, location, body: Buffer.alloc(0) });
          return;
        }
        const length = Number(response.headers["content-length"] || 0);
        if (Number.isFinite(length) && length > maxBytes) {
          response.resume();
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
  if (Number.isFinite(len) && len > maxBytes) throw new Error(`応答が大きすぎます (${len} bytes)`);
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

async function fetchPinnedRaw(
  rawUrl: string,
  opts: { maxBytes?: number; timeoutMs?: number; maxRedirects?: number } = {},
): Promise<{ finalUrl: string; status: number; contentType: string; body: Buffer }> {
  const maxBytes = opts.maxBytes ?? MAX_FETCH_TEXT_BYTES;
  const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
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
    const resolved = await resolvePublicAddressForHost(current.hostname);
    const response = await requestPinned(current, resolved, maxBytes, timeoutMs);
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
