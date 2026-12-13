// WebRTC の ICE サーバー構成（ボイスチャンネル用 useVoiceChannel と
// DM通話用 useWebRTCCall、アリーナボイス fighterNet で共有）。
//
// STUN は常時 2つ。TURN は認証必須 API (/api/ice-servers) 経由で取得する。
// 2026-12-13 連続スイープ: 従来は NEXT_PUBLIC_TURN_* で TURN 認証情報が
// クライアントバンドルへ埋め込まれ、未ログインの第三者にも丸見えだった
// (TURN リレーの無断利用 = 帯域の踏み台)。認証情報はサーバー側 env
// (TURN_URL / TURN_USERNAME / TURN_CREDENTIAL、任意で
// TURN_SHARED_SECRET による短命クレデンシャル) に置き、ログイン済み
// ユーザーへだけ API で渡す。
//
// getIceServers() は同期 API のまま (RTCPeerConnection 生成箇所3つが
// 同期のため)。モジュール読み込み時と各フックのマウント時に
// ensureIceServers() で先読みしてキャッシュし、通話開始時には
// TURN 込みの構成が返る。取得前・取得失敗時は STUN のみ (従来の
// TURN 未設定時と同じ挙動)。

const STUN_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

let cached: RTCIceServer[] | null = null;
let inflight: Promise<RTCIceServer[]> | null = null;

// TURN 込みの構成を API から取得してキャッシュする。成功時のみ
// キャッシュし、失敗 (未ログイン等) は次回呼び出しで再試行する。
export function ensureIceServers(): Promise<RTCIceServer[]> {
  if (cached) return Promise.resolve(cached);
  if (inflight) return inflight;
  if (typeof window === "undefined") return Promise.resolve(STUN_SERVERS);
  inflight = fetch("/api/ice-servers", { credentials: "same-origin" })
    .then(async (res) => {
      if (!res.ok) throw new Error(`ice-servers ${res.status}`);
      const data = await res.json();
      const servers = Array.isArray(data?.iceServers) ? data.iceServers : null;
      if (!servers || servers.length === 0) throw new Error("ice-servers empty");
      cached = servers as RTCIceServer[];
      return cached;
    })
    .catch(() => STUN_SERVERS)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function getIceServers(): RTCIceServer[] {
  if (!cached) void ensureIceServers();
  return cached ?? STUN_SERVERS;
}

// ログイン済み画面ではモジュール読み込み時点で先読みしておく
// (通話開始までに TURN 構成が揃うように)。
if (typeof window !== "undefined") {
  void ensureIceServers();
}
