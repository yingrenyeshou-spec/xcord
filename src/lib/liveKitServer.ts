import { createHash, createHmac } from "node:crypto";
import {
  AccessToken, AudioCodec, DataPacket_Kind, EgressClient, EncodedFileOutput, IngressAudioEncodingOptions,
  IngressAudioOptions, IngressClient, IngressInput, IngressVideoEncodingOptions, IngressVideoOptions,
  RoomServiceClient, S3Upload, VideoCodec,
} from "livekit-server-sdk";

export type LiveKitConfig = { url: string; httpUrl: string; apiKey: string; apiSecret: string };

// LIVEKIT_URL は wss:// 形式が正だが、管理画面から https:// 形式や
// スキームなし・引用符付き・末尾スラッシュ付きで貼られることがある。
// 「全部入れてあるのに未設定扱い」にならないよう、ここで正規化する。
export function normalizeLiveKitUrl(raw: string | undefined): string {
  let url = (raw || "").trim().replace(/^["']|["']$/g, "").trim();
  if (!url) return "";
  if (/^https:\/\//i.test(url)) url = `wss://${url.slice("https://".length)}`;
  else if (/^http:\/\//i.test(url)) url = `ws://${url.slice("http://".length)}`;
  else if (!/^wss?:\/\//i.test(url)) url = `wss://${url}`;
  return url.replace(/\/+$/, "");
}

export function getLiveKitConfig(): LiveKitConfig | null {
  const url = normalizeLiveKitUrl(process.env.LIVEKIT_URL);
  const apiKey = (process.env.LIVEKIT_API_KEY || "").trim().replace(/^["']|["']$/g, "");
  const apiSecret = (process.env.LIVEKIT_API_SECRET || "").trim().replace(/^["']|["']$/g, "");
  if (!url || !apiKey || !apiSecret || !/^wss?:\/\/[^/\s]+/i.test(url)) return null;
  return {
    url,
    httpUrl: url.replace(/^wss:/i, "https:").replace(/^ws:/i, "http:"),
    apiKey,
    apiSecret,
  };
}

export function liveKitRoomService(config = getLiveKitConfig()): RoomServiceClient | null {
  if (!config) return null;
  return new RoomServiceClient(config.httpUrl, config.apiKey, config.apiSecret);
}

export async function createLiveKitToken({
  identity, name, roomName, canPublish,
}: { identity: string; name: string; roomName: string; canPublish: boolean }): Promise<string> {
  const config = getLiveKitConfig();
  if (!config) throw new Error("ライブ配信サービスが設定されていません");
  const token = new AccessToken(config.apiKey, config.apiSecret, { identity, name, ttl: "2h" });
  token.addGrant({ roomJoin: true, room: roomName, canPublish, canPublishData: canPublish, canSubscribe: true });
  return token.toJwt();
}

export async function broadcastLiveEvent(roomName: string, event: unknown): Promise<void> {
  const service = liveKitRoomService();
  if (!service) return;
  const payload = new TextEncoder().encode(JSON.stringify(event));
  await service.sendData(roomName, payload, DataPacket_Kind.RELIABLE, { topic: "xcord-live-chat" });
}

export async function broadcastLiveChat(roomName: string, message: unknown): Promise<void> {
  await broadcastLiveEvent(roomName, { type: "chat", message });
}

export function liveKitMissingEnv(): string[] {
  const missing: string[] = [];
  if (!/^wss?:\/\/[^/\s]+/i.test(normalizeLiveKitUrl(process.env.LIVEKIT_URL))) missing.push("LIVEKIT_URL");
  if (!(process.env.LIVEKIT_API_KEY || "").trim()) missing.push("LIVEKIT_API_KEY");
  if (!(process.env.LIVEKIT_API_SECRET || "").trim()) missing.push("LIVEKIT_API_SECRET");
  return missing;
}

export function liveKitIngressClient(config = getLiveKitConfig()): IngressClient | null {
  if (!config) return null;
  return new IngressClient(config.httpUrl, config.apiKey, config.apiSecret);
}


// OBSから届いた映像を、ゲーム配信向け1080p60・高ビットレートで
// LiveKitへ再エンコードする。3層simulcastで回線の細い視聴者にも対応し、
// 視聴者は画質選択で下げられる。OBS側の入力がこの解像度/FPS/
// ビットレート未満なら、Ingress側で引き上げはできない。
// 注意: VideoQuality は livekit-server-sdk から export されていない
// （@livekit/protocol 側のみ）ため、quality は数値で指定する
// （LOW=0 / MEDIUM=1 / HIGH=2）。importするとbuildが落ちる（78352eca）。
//
// 2026-12-16 プリセット: 1080p60×3層の再エンコードはIngress側の負荷が高く、
// 長時間配信でOBS→LiveKit間の遅延・カクつきの一因になりうる。配信者が
// 「軽量」「超軽量」を選べるようにした。既定は 2026-12-18 に
// DEFAULT_OBS_QUALITY_PRESET ("balanced") へ変更 (下の定義を参照)。
export type ObsQualityPreset = "high" | "balanced" | "light";
export const OBS_QUALITY_PRESETS: readonly ObsQualityPreset[] = ["high", "balanced", "light"];
export function parseObsQualityPreset(raw: unknown): ObsQualityPreset | null {
  return typeof raw === "string" && (OBS_QUALITY_PRESETS as readonly string[]).includes(raw) ? (raw as ObsQualityPreset) : null;
}

// 2026-12-18 軽量化: 新規作成時の既定を「バランス (720p60・2層)」へ変更した。
// 高画質 (1080p60・3層・8Mbps) は従来どおり選択できる。既定でも配信者の
// エンコード負荷と視聴者の帯域が下がり、重いときは「軽量」を選べる。
// 定義自体は出荷前チェック (scripts/live-release-gate.cjs) が参照するため
// high を先頭に残す。
export const DEFAULT_OBS_QUALITY_PRESET: ObsQualityPreset = "balanced";
const OBS_SPEC_HIGH = { frameRate: 60, layers: [
  { quality: 2, width: 1920, height: 1080, bitrate: 8_000_000 },
  { quality: 1, width: 1280, height: 720, bitrate: 4_000_000 },
  { quality: 0, width: 640, height: 360, bitrate: 1_000_000 },
] };
const OBS_SPEC_BALANCED = { frameRate: 60, layers: [
  { quality: 2, width: 1280, height: 720, bitrate: 5_000_000 },
  { quality: 0, width: 640, height: 360, bitrate: 1_000_000 },
] };
const OBS_SPEC_LIGHT = { frameRate: 30, layers: [
  { quality: 2, width: 1280, height: 720, bitrate: 3_000_000 },
  { quality: 0, width: 640, height: 360, bitrate: 800_000 },
] };

// 2026-12-17 音質: 音声オプション未指定だとLiveKit既定（DTX有効・低ビットレート）で
// 再エンコードされ、勝手にノイズキャンセルされたような途切れ・こもりになる。
// ゲーム音・音楽も流れる配信なので、Opusステレオ256kbps・DTX無効で固定する。
export const OBS_AUDIO_BITRATE = 256_000;
export const OBS_AUDIO_CHANNELS = 2;

function obsIngressAudioOptions(): IngressAudioOptions {
  return new IngressAudioOptions({
    encodingOptions: {
      case: "options",
      value: new IngressAudioEncodingOptions({
        audioCodec: AudioCodec.OPUS,
        bitrate: OBS_AUDIO_BITRATE,
        disableDtx: true,
        channels: OBS_AUDIO_CHANNELS,
      }),
    },
  });
}

// 既存Ingressの音声設定が高音質設定と一致しているか（再利用時に更新が要るか判定）。
export function obsIngressAudioNeedsUpdate(info: { audio?: IngressAudioOptions } | null | undefined): boolean {
  const enc = info?.audio?.encodingOptions;
  if (!enc || enc.case !== "options") return true;
  const v = enc.value;
  return v.audioCodec !== AudioCodec.OPUS || v.bitrate < OBS_AUDIO_BITRATE
    || v.disableDtx !== true || v.channels !== OBS_AUDIO_CHANNELS;
}

function obsIngressVideoOptions(preset: ObsQualityPreset = DEFAULT_OBS_QUALITY_PRESET): IngressVideoOptions {
  const spec = preset === "balanced" ? OBS_SPEC_BALANCED : preset === "light" ? OBS_SPEC_LIGHT : OBS_SPEC_HIGH;
  return new IngressVideoOptions({
    encodingOptions: {
      case: "options",
      value: new IngressVideoEncodingOptions({
        videoCodec: VideoCodec.H264_BASELINE,
        frameRate: spec.frameRate,
        layers: spec.layers,
      }),
    },
  });
}

export async function createObsIngress(roomName: string, creatorId: string, name: string, preset: ObsQualityPreset = DEFAULT_OBS_QUALITY_PRESET) {
  const client = liveKitIngressClient();
  if (!client) throw new Error("ライブ配信サービスが設定されていません");
  return client.createIngress(IngressInput.RTMP_INPUT, {
    name: `xcord-obs-${roomName}`,
    roomName,
    participantIdentity: `${creatorId}:obs`,
    participantName: name,
    enableTranscoding: true,
    audio: obsIngressAudioOptions(),
    video: obsIngressVideoOptions(preset),
  });
}

export async function deleteObsIngress(ingressId: string | null | undefined): Promise<void> {
  if (!ingressId) return;
  const client = liveKitIngressClient();
  if (!client) return;
  await client.deleteIngress(ingressId).catch(() => undefined);
}

// 既存Ingressの取得（685ccf34 の再利用フロー用）。無ければ null。
export async function getObsIngress(ingressId: string) {
  const client = liveKitIngressClient();
  if (!client || !ingressId) return null;
  const list = await client.listIngress({ ingressId }).catch(() => []);
  return list.find((info) => info.ingressId === ingressId) ?? list[0] ?? null;
}

// 既存Ingressを別ルームへ付け替える（キーは維持）。画質設定も
// 1080p60・3層へ揃えるので、再利用時にも高画質設定が効く。
export async function updateObsIngress(
  ingressId: string, roomName: string, creatorId: string, name: string,
  preset: ObsQualityPreset | null = DEFAULT_OBS_QUALITY_PRESET, existingVideo?: IngressVideoOptions,
) {
  const client = liveKitIngressClient();
  if (!client) throw new Error("ライブ配信サービスが設定されていません");
  return client.updateIngress(ingressId, {
    name: `xcord-obs-${roomName}`,
    roomName,
    participantIdentity: `${creatorId}:obs`,
    participantName: name,
    enableTranscoding: true,
    audio: obsIngressAudioOptions(),
    // 画質プリセット未指定の更新（音質設定の反映など）では既存の映像設定を保つ。
    video: preset ? obsIngressVideoOptions(preset) : (existingVideo ?? obsIngressVideoOptions()),
  });
}

export type LiveArchiveStorageConfig = {
  bucket: string;
  accessKey: string;
  secret: string;
  region: string;
  endpoint: string;
};

export function liveArchiveMissingEnv(): string[] {
  const missing: string[] = [];
  if (!(process.env.LIVE_ARCHIVE_S3_BUCKET || "").trim()) missing.push("LIVE_ARCHIVE_S3_BUCKET");
  if (!(process.env.LIVE_ARCHIVE_S3_ACCESS_KEY || "").trim()) missing.push("LIVE_ARCHIVE_S3_ACCESS_KEY");
  if (!(process.env.LIVE_ARCHIVE_S3_SECRET || "").trim()) missing.push("LIVE_ARCHIVE_S3_SECRET");
  if (!(process.env.LIVE_ARCHIVE_S3_ENDPOINT || "").trim()) missing.push("LIVE_ARCHIVE_S3_ENDPOINT");
  return missing;
}

export function getLiveArchiveStorageConfig(): LiveArchiveStorageConfig | null {
  const bucket = (process.env.LIVE_ARCHIVE_S3_BUCKET || "").trim();
  const accessKey = (process.env.LIVE_ARCHIVE_S3_ACCESS_KEY || "").trim();
  const secret = (process.env.LIVE_ARCHIVE_S3_SECRET || "").trim();
  const endpointRaw = (process.env.LIVE_ARCHIVE_S3_ENDPOINT || "").trim().replace(/\/+$/, "");
  const region = (process.env.LIVE_ARCHIVE_S3_REGION || "us-west-004").trim();
  if (!bucket || !accessKey || !secret || !endpointRaw || !region) return null;
  try {
    const endpoint = new URL(endpointRaw);
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password) return null;
    return { bucket, accessKey, secret, region, endpoint: endpoint.origin + endpoint.pathname.replace(/\/+$/, "") };
  } catch {
    return null;
  }
}

export function liveArchiveStorageReady(): boolean {
  return getLiveArchiveStorageConfig() !== null;
}

export async function startLiveArchiveEgress(roomName: string, objectKey: string) {
  const livekit = getLiveKitConfig();
  const storage = getLiveArchiveStorageConfig();
  if (!livekit) throw new Error("LiveKitが設定されていません");
  if (!storage) throw new Error("アーカイブ保存先が未設定です");
  const egress = new EgressClient(livekit.httpUrl, livekit.apiKey, livekit.apiSecret);
  const file = new EncodedFileOutput({
    filepath: objectKey,
    output: {
      case: "s3",
      value: new S3Upload({
        accessKey: storage.accessKey,
        secret: storage.secret,
        bucket: storage.bucket,
        region: storage.region,
        endpoint: storage.endpoint,
        forcePathStyle: true,
      }),
    },
  });
  return egress.startRoomCompositeEgress(roomName, file, { layout: "speaker" });
}

export async function stopLiveArchiveEgress(egressId: string | null | undefined): Promise<void> {
  if (!egressId) return;
  const livekit = getLiveKitConfig();
  if (!livekit) return;
  const egress = new EgressClient(livekit.httpUrl, livekit.apiKey, livekit.apiSecret);
  await egress.stopEgress(egressId);
}

/**
 * Look up LiveKit Egress jobs for reconciliation. Returns [] when LiveKit is
 * not configured so callers can skip gracefully.
 */
export async function listLiveArchiveEgresses(options: { egressId?: string; roomName?: string; active?: boolean }): Promise<any[]> {
  const livekit = getLiveKitConfig();
  if (!livekit) return [];
  const egress = new EgressClient(livekit.httpUrl, livekit.apiKey, livekit.apiSecret);
  return egress.listEgress(options as any);
}

function awsEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase());
}

function hmacSha256(key: Buffer | string, value: string): Buffer {
  return createHmac("sha256", key).update(value).digest();
}

export function createLiveArchiveDownloadUrl(objectKey: string, expiresInSeconds = 300, method: "GET" | "HEAD" | "DELETE" = "GET"): string {
  const storage = getLiveArchiveStorageConfig();
  if (!storage) throw new Error("アーカイブ保存先が未設定です");
  const endpoint = new URL(storage.endpoint);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${storage.region}/s3/aws4_request`;
  const expires = Math.max(60, Math.min(900, Math.floor(expiresInSeconds)));
  const basePath = endpoint.pathname.replace(/\/+$/, "");
  const objectPath = objectKey.split("/").filter(Boolean).map(awsEncode).join("/");
  const canonicalUri = `${basePath}/${awsEncode(storage.bucket)}/${objectPath}`;
  const query = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${storage.accessKey}/${scope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expires)],
    ["X-Amz-SignedHeaders", "host"],
  ].sort(([a], [b]) => a.localeCompare(b));
  const canonicalQuery = query.map(([key, value]) => `${awsEncode(key)}=${awsEncode(value)}`).join("&");
  const canonicalRequest = [
    method, canonicalUri, canonicalQuery, `host:${endpoint.host}\n`, "host", "UNSIGNED-PAYLOAD",
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256", amzDate, scope, createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  const kDate = hmacSha256(`AWS4${storage.secret}`, dateStamp);
  const kRegion = hmacSha256(kDate, storage.region);
  const kService = hmacSha256(kRegion, "s3");
  const signingKey = hmacSha256(kService, "aws4_request");
  const signature = hmacSha256(signingKey, stringToSign).toString("hex");
  return `${endpoint.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}


export type LiveArchiveObjectHead = { exists: boolean; sizeBytes: bigint | null };

/** HEAD the archive object. Returns null when storage is not configured. */
export async function headLiveArchiveObject(objectKey: string): Promise<LiveArchiveObjectHead | null> {
  if (!liveArchiveStorageReady()) return null;
  const url = createLiveArchiveDownloadUrl(objectKey, 120, "HEAD");
  const res = await fetch(url, { method: "HEAD", cache: "no-store", redirect: "error" });
  if (res.status === 404) return { exists: false, sizeBytes: null };
  if (!res.ok) throw new Error(`アーカイブ保存先の確認に失敗しました (${res.status})`);
  const len = res.headers.get("content-length");
  let sizeBytes: bigint | null = null;
  if (len && /^\d+$/.test(len)) { try { sizeBytes = BigInt(len); } catch { sizeBytes = null; } }
  return { exists: true, sizeBytes };
}

/**
 * Delete the archive object from S3-compatible storage.
 * Returns "skipped" when storage is not configured (caller decides whether
 * the DB row may be cleared anyway), "deleted" on success/already-gone.
 */
export async function deleteLiveArchiveObject(objectKey: string): Promise<"deleted" | "skipped"> {
  if (!liveArchiveStorageReady()) return "skipped";
  const url = createLiveArchiveDownloadUrl(objectKey, 120, "DELETE");
  const res = await fetch(url, { method: "DELETE", cache: "no-store", redirect: "error" });
  // S3 DELETE is idempotent: 204/200 success, 404 means already gone.
  if (res.ok || res.status === 404) return "deleted";
  throw new Error(`アーカイブ動画の削除に失敗しました (${res.status})`);
}
