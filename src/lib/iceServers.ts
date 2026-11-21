// WebRTC の ICE サーバー構成（ボイスチャンネル用 useVoiceChannel と
// DM通話用 useWebRTCCall で共有）。
//
// STUN は常時 2つ。TURN は環境変数が設定されている場合だけ追加する。
// 学校など制限の強いネットワーク（symmetric NAT）では STUN だけでは
// 繋がらないため、TURN が無いとボイス／DM通話のどちらも不通になる。
// 未設定の環境では従来通り STUN のみになる。
//
// 必要な環境変数（Render の Environment Variables に設定する。値は
// TURN プロバイダー（例：Cloudflare Calls / Twilio / Xirsys 等）から取得する）:
//   NEXT_PUBLIC_TURN_URL        例: turn:turn.example.com:3478?transport=udp
//   NEXT_PUBLIC_TURN_USERNAME
//   NEXT_PUBLIC_TURN_CREDENTIAL
// NEXT_PUBLIC_* はビルド時にクライアントへ埋め込まれるため、URL・認証情報が
// ブラウザから見える点に注意（TURN の認証情報は使い捨て／短命のものを使うこと）。

const TURN_URL = process.env.NEXT_PUBLIC_TURN_URL?.trim();
const TURN_USERNAME = process.env.NEXT_PUBLIC_TURN_USERNAME?.trim();
const TURN_CREDENTIAL = process.env.NEXT_PUBLIC_TURN_CREDENTIAL?.trim();

export function getIceServers(): RTCIceServer[] {
  return [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    ...(TURN_URL
      ? [{ urls: TURN_URL, username: TURN_USERNAME || undefined, credential: TURN_CREDENTIAL || undefined }]
      : []),
  ];
}
