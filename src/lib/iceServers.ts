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
// 2026-12-15 連続スイープ 0541 #19: TURN 短命クレデンシャルは
// サーバー側 TTL 3600 秒。取得時刻を保持し、50 分を過ぎたら
// 再取得する (従来は無期限キャッシュで、1時間超開いたタブでは
// TURN 認証が切れて中継必須の回線で通話できなくなった)。
const ICE_CACHE_TTL_MS = 50 * 60 * 1000;
let cachedAt = 0;
let refreshTimer: number | null = null;
let inflight: Promise<RTCIceServer[]> | null = null;

function isCacheFresh(): boolean {
  return !!cached && Date.now() - cachedAt < ICE_CACHE_TTL_MS;
}

function scheduleIceRefresh(): void {
  if (typeof window === "undefined") return;
  if (refreshTimer !== null) window.clearTimeout(refreshTimer);
  // 通話していなくても期限前に取り直しておく (次回通話で即 TURN が使える)。
  refreshTimer = window.setTimeout(() => {
    refreshTimer = null;
    void ensureIceServers();
  }, ICE_CACHE_TTL_MS);
}

// TURN 込みの構成を API から取得してキャッシュする。成功時のみ
// キャッシュし、失敗 (未ログイン等) は次回呼び出しで再試行する。
export function ensureIceServers(): Promise<RTCIceServer[]> {
  if (isCacheFresh()) return Promise.resolve(cached as RTCIceServer[]);
  if (inflight) return inflight;
  if (typeof window === "undefined") return Promise.resolve(STUN_SERVERS);
  inflight = fetch("/api/ice-servers", { credentials: "same-origin" })
    .then(async (res) => {
      if (!res.ok) throw new Error(`ice-servers ${res.status}`);
      const data = await res.json();
      const servers = Array.isArray(data?.iceServers) ? data.iceServers : null;
      if (!servers || servers.length === 0) throw new Error("ice-servers empty");
      // 2026-12-15 ボイス班: urls の無い／型の違う要素を除く。そのまま
      // RTCPeerConnection へ渡すと生成自体が例外になり、全ピア接続が
      // 落ちる。使える要素が無ければ STUN のみへフォールバックする。
      const valid = servers.filter((srv: any) => {
        const urls = srv?.urls;
        return (typeof urls === "string" && urls.length > 0)
          || (Array.isArray(urls) && urls.length > 0 && urls.every((u: unknown) => typeof u === "string" && u.length > 0));
      });
      if (valid.length === 0) throw new Error("ice-servers invalid");
      cached = valid as RTCIceServer[];
      cachedAt = Date.now();
      scheduleIceRefresh();
      return cached;
    })
    // 再取得に失敗しても、まだ有効期限内の旧キャッシュがあればそれを使う
    // (50〜60 分の間は旧クレデンシャルも生きている)。
    .catch(() => cached ?? STUN_SERVERS)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function getIceServers(): RTCIceServer[] {
  // 期限切れ (50分超) でも同期 API のため旧キャッシュを返しつつ
  // 裏で再取得する。次の PC 生成からは新しいクレデンシャルになる。
  if (!isCacheFresh()) void ensureIceServers();
  return cached ?? STUN_SERVERS;
}

// ログイン済み画面ではモジュール読み込み時点で先読みしておく
// (通話開始までに TURN 構成が揃うように)。
if (typeof window !== "undefined") {
  void ensureIceServers();
}
