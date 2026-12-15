import { AccessToken, DataPacket_Kind, RoomServiceClient } from "livekit-server-sdk";

export type LiveKitConfig = { url: string; httpUrl: string; apiKey: string; apiSecret: string };

export function getLiveKitConfig(): LiveKitConfig | null {
  const url = (process.env.LIVEKIT_URL || "").trim();
  const apiKey = (process.env.LIVEKIT_API_KEY || "").trim();
  const apiSecret = (process.env.LIVEKIT_API_SECRET || "").trim();
  if (!url || !apiKey || !apiSecret || !/^wss?:\/\//i.test(url)) return null;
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
  token.addGrant({ roomJoin: true, room: roomName, canPublish, canPublishData: false, canSubscribe: true });
  return token.toJwt();
}

export async function broadcastLiveChat(roomName: string, message: unknown): Promise<void> {
  const service = liveKitRoomService();
  if (!service) return;
  const payload = new TextEncoder().encode(JSON.stringify({ type: "chat", message }));
  await service.sendData(roomName, payload, DataPacket_Kind.RELIABLE, { topic: "xcord-live-chat" });
}
