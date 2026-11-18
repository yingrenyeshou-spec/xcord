// カスタムサーバー: Next.js と Socket.IO を同じHTTPサーバー・同じポートで動かす。
//
// 以前は Next.js (PORT) と Socket.IO (SOCKET_PORT=3001) を別プロセス・別ポートで
// 起動していたが、Renderなどのホスティングでは1つのWebサービスにつき
// 外部公開されるポートは1つだけのため、SOCKET_PORT側は外から一切アクセスできず
// Socket.IO接続が常に失敗していた(＝オンライン状態が誰にも反映されない、
// リアルタイム通知が届かないなどの原因)。
// この構成では単一のHTTPサーバーにSocket.IOをアタッチし、Next.jsのリクエストと
// 同じポート・同じオリジンで待ち受けることで、本番環境でも確実に接続できるようにする。

const { createServer } = require("http");
const { parse } = require("url");
const next = require("next");

// HTTPSリダイレクト: Render.comはリバースプロキシ経由でHTTPS終端するため
// x-forwarded-proto ヘッダーで判定する
const { Server } = require("socket.io");
const { getToken } = require("next-auth/jwt");
const { PrismaClient } = require("@prisma/client");
const { startExternalBackupWorker } = require("./src/lib/externalBackupWorker");
const { startBootRecovery } = require("./src/lib/bootRecovery");

const prisma = new PrismaClient();

// "npm run start" は --prod を渡して明示的に本番モードにする(cross-platformに
// NODE_ENV=production を設定できない環境があるため引数で判定する)
if (process.argv.includes("--prod") && !process.env.NODE_ENV) {
  process.env.NODE_ENV = "production";
}

const dev = process.env.NODE_ENV !== "production";
const hostname = process.env.HOST || "0.0.0.0";
const port = parseInt(process.env.PORT || "3000", 10);

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

const voiceRooms = new Map();
// 日次 2026-11-17 #23: REST ルート（ステージ昇格・挙手）からボイス参加状態を
// 読めるよう公開する。同一プロセスのため API ルートから global 経由で見える。
global._voiceRooms = voiceRooms;
const callRooms = new Map();
const onlineUsers = new Map();
const visibleUsers = new Map();
// 在席状況(online/idle/dnd)。「オフラインとして表示」は visibleUsers 側で扱う。
const userStatus = new Map();
const presenceSockets = new Map(); // userId -> Map(socketId, { hidden })
// 切断してもすぐには「オフライン」にせず、再接続の猶予を与えるための保留時間。
// 電波の弱いモバイル回線やスリープ復帰による瞬断で「オンラインなのにオフライン表示」
// になってしまう問題を防ぐ。
const OFFLINE_GRACE_MS = 12000;

// --- Xcordアカウントによる「アップデート内容」の毎日24:00(日本時間)自動投稿 ---
// 管理画面(/admin)で貯めた SiteUpdateNote のうち未投稿の分をまとめて1件の投稿にし、
// @Xcord アカウントから投稿する。貯まっている内容が無い日は何もしない。
//
// 実際の集計・AIによる告知文の作文・投稿・通知プッシュは src/lib/siteUpdates.ts
// (Next.js側、TypeScript)で行う。server.js はNext.jsの外側にある素のNodeプロセスで
// AI呼び出し用のTSモジュールを直接importできないため、同一プロセス内の自分自身へ
// 内部APIエンドポイント(/api/internal/daily-digest)を叩くだけの薄いトリガーに留める。
// 外部から内部APIを呼び出されないよう、RenderのSecret Environment Variableで
// 固定管理したシークレットを使用する。本番で未設定の場合は安全側に倒して起動を止める。
if (process.env.NODE_ENV === "production" && !process.env.INTERNAL_API_SECRET) {
  throw new Error("INTERNAL_API_SECRET is required in production");
}
if (!process.env.INTERNAL_API_SECRET) {
  process.env.INTERNAL_API_SECRET = require("crypto").randomBytes(24).toString("hex");
}

const DAY_MS = 24 * 60 * 60 * 1000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

function msUntilNextJstMidnight() {
  const now = new Date();
  const jstNow = new Date(now.getTime() + JST_OFFSET_MS);
  const nextJstMidnightUtcMs = Date.UTC(
    jstNow.getUTCFullYear(),
    jstNow.getUTCMonth(),
    jstNow.getUTCDate() + 1,
    0, 0, 0, 0
  );
  const nextMidnightRealMs = nextJstMidnightUtcMs - JST_OFFSET_MS;
  return Math.max(1000, nextMidnightRealMs - now.getTime());
}

async function postDailyUpdateDigest() {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/internal/daily-digest`, {
      method: "POST",
      headers: { "x-internal-secret": process.env.INTERNAL_API_SECRET },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      process.stderr.write(`[error] postDailyUpdateDigest: internal API returned ${res.status} ${JSON.stringify(body)}\n`);
      return;
    }
    if (body?.posted) {
      process.stdout.write(`[info] site update digest posted (${body.noteCount} notes)\n`);
    }
  } catch (err) {
    process.stderr.write(`[error] postDailyUpdateDigest failed: ${err instanceof Error ? err.message : String(err)}\n`);
  }
}

function scheduleDailyUpdateDigest() {
  const delay = msUntilNextJstMidnight();
  const timer = setTimeout(function run() {
    postDailyUpdateDigest().finally(() => {
      const timer2 = setInterval(() => postDailyUpdateDigest().catch(() => {}), DAY_MS);
      if (typeof timer2.unref === "function") timer2.unref();
    });
  }, delay);
  if (typeof timer.unref === "function") timer.unref();
}

// --- Xcordアカウントによる自主投稿(オートポスト)の定期チェック ---
// 管理画面(/admin)で有効化されている場合のみ、CHECK_INTERVAL_MSごとに
// 「前回投稿からinterval分以上経っているか」を内部APIに判定・投稿させる。
// 以前は GET /api/posts (タイムライン取得)にsetIntervalの起動を相乗りさせていたが、
// 起動トリガーが分かりにくいため、daily-digestと同じ「server.jsから内部APIを叩く」
// 方式に統一した。実際の判定・生成・投稿は src/lib/aiAutoPost.ts (Next.js側、TypeScript)で行う。
const AUTOPOST_CHECK_INTERVAL_MS = 5 * 60 * 1000; // src/lib/aiAutoPost.ts の CHECK_INTERVAL_MS と揃える

async function checkAutoPost() {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/internal/autopost`, {
      method: "POST",
      headers: { "x-internal-secret": process.env.INTERNAL_API_SECRET },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      process.stderr.write(`[error] checkAutoPost: internal API returned ${res.status} ${JSON.stringify(body)}\n`);
      return;
    }
    if (body?.posted) {
      process.stdout.write(`[info] auto-post published (postId=${body.postId})\n`);
    }
  } catch (err) {
    process.stderr.write(`[error] checkAutoPost failed: ${err instanceof Error ? err.message : String(err)}\n`);
  }
}

function scheduleAutoPostCheck() {
  const timer = setInterval(() => checkAutoPost().catch(() => {}), AUTOPOST_CHECK_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();
  // 起動直後にも1回チェックしておく(前回投稿から十分な時間が経っていれば早めに投稿される)
  checkAutoPost().catch(() => {});
}

// --- 予約投稿の定期公開チェック ---
// /api/internal/autopost と同じ「server.jsから内部APIを叩く」方式。
// 60秒ごとに予約時刻を過ぎた予約投稿を公開させる。
const SCHEDULED_POST_CHECK_INTERVAL_MS = 60 * 1000;

async function publishDueScheduledPosts() {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/internal/scheduled-posts`, {
      method: "POST",
      headers: { "x-internal-secret": process.env.INTERNAL_API_SECRET },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      process.stderr.write(`[error] publishDueScheduledPosts: internal API returned ${res.status} ${JSON.stringify(body)}\n`);
      return;
    }
    if (body?.published > 0) {
      process.stdout.write(`[info] scheduled posts published: ${body.published}\n`);
    }
  } catch (err) {
    process.stderr.write(`[error] publishDueScheduledPosts failed: ${err instanceof Error ? err.message : String(err)}\n`);
  }
}

function scheduleScheduledPostPublish() {
  const timer = setInterval(() => publishDueScheduledPosts().catch(() => {}), SCHEDULED_POST_CHECK_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();
  // 起動直後にも1回チェックしておく(再起動中に時刻を迎えた予約を遅れず公開する)
  publishDueScheduledPosts().catch(() => {});
}

// --- 消えるメッセージの定期削除 ---
// expiresAt を過ぎた DM / グループDM を DB から削除する。
// 表示側の API は期限切れをフィルタしているが、削除しないと DB に残り続けるため
// 5 分ごとに掃除する (他のスケジューラと同じ setInterval + unref 方式)。
const EXPIRED_DM_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

async function cleanupExpiredDmMessages() {
  try {
    const now = new Date();
    const [dm, gm] = await Promise.all([
      prisma.directMessage.deleteMany({ where: { expiresAt: { lte: now } } }),
      prisma.groupMessage.deleteMany({ where: { expiresAt: { lte: now } } }),
    ]);
    if (dm.count + gm.count > 0) {
      process.stdout.write(`[info] expired DM cleanup: ${dm.count} dm + ${gm.count} group messages deleted\n`);
    }
    // E5 (196S P1 C-P1-1 残り): 陳腐化した ringing 通話ログの掃除。
    // 発信側の呼び出しタイムアウトは60秒のため、90秒以上 ringing のままの
    // ログは両クライアントの終了処理が届かなかったもの。不在着信として
    // missed にする (endedAt を入れる)。5分ごとのこの掃除で回収する。
    const staleCallCutoff = new Date(now.getTime() - 90 * 1000);
    const staleCalls = await prisma.dMCallLog.updateMany({
      where: { status: "ringing", startedAt: { lte: staleCallCutoff } },
      data: { status: "missed", endedAt: now },
    });
    if (staleCalls.count > 0) {
      process.stdout.write(`[info] stale ringing call logs: ${staleCalls.count} marked as missed\n`);
    }
  } catch (err) {
    process.stderr.write(`[error] cleanupExpiredDmMessages failed: ${err instanceof Error ? err.message : String(err)}\n`);
  }
}

function scheduleExpiredDmCleanup() {
  const timer = setInterval(() => cleanupExpiredDmMessages().catch(() => {}), EXPIRED_DM_CLEANUP_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();
  // 起動直後にも1回掃除しておく(スリープ中に期限を迎えたものを遅れず消す)
  cleanupExpiredDmMessages().catch(() => {});
}

app.prepare().then(() => {
  // Renderでは自動でRENDER_EXTERNAL_URLが提供されるため、手動で
  // NEXTAUTH_URLを設定し忘れても同一オリジンのAuth/Socket.IOが壊れないようにする。
  if (!process.env.NEXTAUTH_URL && process.env.RENDER_EXTERNAL_URL) {
    process.env.NEXTAUTH_URL = String(process.env.RENDER_EXTERNAL_URL).replace(/\/$/, "");
  }

  const httpServer = createServer((req, res) => {
    // Render.com 経由のHTTPアクセスをHTTPSへ301リダイレクト
    // (x-forwarded-proto = http の場合のみ。localhostは除外)
    const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
    if (process.env.NODE_ENV === "production" && forwardedProto === "http") {
      const configuredOrigin = process.env.NEXTAUTH_URL || process.env.RENDER_EXTERNAL_URL || "";
      try {
        const trustedOrigin = new URL(configuredOrigin);
        if (trustedOrigin.protocol !== "https:") throw new Error("trusted origin must be https");
        const incoming = new URL(req.url || "/", "http://xcord.invalid");
        const location = new URL(`${incoming.pathname}${incoming.search}`, trustedOrigin).toString();
        res.writeHead(301, { Location: location, "Content-Length": "0" });
        res.end();
        return;
      } catch {
        // Fail closed: never construct a redirect from Host/X-Forwarded-Host.
        res.statusCode = 400;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end("Invalid HTTPS redirect configuration");
        return;
      }
    }
    const parsedUrl = parse(req.url, true);
    handle(req, res, parsedUrl);
  });

  const allowedOrigins = [
    process.env.NEXTAUTH_URL || process.env.RENDER_EXTERNAL_URL,
    ...(process.env.CORS_ALLOWED_ORIGINS || "").split(","),
  ]
    .filter((origin) => typeof origin === "string" && origin.length > 0)
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter(Boolean);
  // 未設定でも同一オリジンのアプリは起動できるようにする。外部オリジンを許可する場合は
  // NEXTAUTH_URLまたはCORS_ALLOWED_ORIGINSをRenderのSecret Environment Variableへ設定する。
  const socketCorsOrigin = process.env.NODE_ENV === "production"
    ? (allowedOrigins.length > 0 ? allowedOrigins : false)
    : true;
  if (process.env.NODE_ENV === "production" && allowedOrigins.length === 0) {
    console.warn("NEXTAUTH_URL/CORS_ALLOWED_ORIGINS is not set; Socket.IO CORS is disabled");
  }
  const io = new Server(httpServer, {
    cors: { origin: socketCorsOrigin, methods: ["GET", "POST"] },
    maxHttpBufferSize: 5e6,
    pingInterval: 25000,
    pingTimeout: 60000,
  });

  // API Route (いいね/リポスト/フォロー/メンションなど) から直接プッシュ通知できるように、
  // 同一Nodeプロセス内で共有できる global に io を公開する。
  // (このプロジェクトはNext.jsとSocket.IOを同一プロセス・同一ポートで動かすカスタムサーバー構成のため、
  //  API Route側から global._io 経由で安全に参照できる)
  global._io = io;

  // HTTPサーバーがlistenした後に内部APIを叩く。起動直後はNext.jsがまだ受け付けられず
  // checkAutoPost/daily-digest の一時的な fetch failed を発生させることがあるため、
  // スケジューラはlisten完了後に開始する。DBバックアップはHTTPに依存しないため別途即時開始。
  startExternalBackupWorker();
  // DBダウン状態で起動した場合の自動復旧：DBが復旧した時点で
  // migrate deploy + B2 restore をバックグラウンドで再実行する。
  startBootRecovery();

  // 伝言ゲーム: 前回起動時に進行中だったゲームは、再起動で setTimeout が消えて
  // 再開できない。起動時にまとめて cancelled にする (監査 §8.4 の初期実装の方針)。
  // 進行中ゲームの参加者には再接続時の game:state 取得で cancelled が見える。
  prisma.game
    .updateMany({ where: { status: { in: ["prompt", "drawing", "guessing", "reveal"] } }, data: { status: "cancelled", stepEndsAt: null } })
    .then((r) => { if (r.count > 0) process.stdout.write(`[info] cancelled ${r.count} in-progress game(s) on startup\n`); })
    .catch((err) => process.stderr.write(`[error] failed to cancel in-progress games on startup: ${err instanceof Error ? err.message : String(err)}\n`));

  function broadcastVoiceState(channelId) {
    const room = voiceRooms.get(channelId);
    const participants = room ? Array.from(room.values()) : [];
    io.to(`voice:${channelId}`).emit("voice:state", { channelId, participants });
    io.to(`voice-list:${channelId}`).emit("voice:state", { channelId, participants });
  }

  // グループ通話の参加状態をグループの部屋へ知らせる（通話中バナー用）。
  function broadcastGroupCallState(channelId) {
    if (!channelId.startsWith("group:")) return;
    const groupId = channelId.slice(6);
    const room = voiceRooms.get(channelId);
    const participants = room
      ? Array.from(room.values()).map((p) => ({ userId: p.userId, displayName: p.displayName, avatarUrl: p.avatarUrl }))
      : [];
    io.to(`group:${groupId}`).emit("group:call-state", { groupId, participants });
  }

  // ---- 在席情報 ----
  // 「非表示」「ステータス」はユーザー単位の設定(タブ単位ではない)。DB(User.hideOnlineStatus / status)を正とし、
  // 最初のソケット接続時にDBから読み込む。以前はタブごとに持っていたため、古いタブのSSR時の値で
  // 非表示やステータスが勝手に元へ戻る問題があった。
  const userHidden = new Map();
  const offlineTimers = new Map(); // userId -> 切断猶予タイマー

  function getStatus(userId) { return userStatus.get(userId) || "online"; }

  // 猶予期間中(切断直後)はオンライン扱い。再接続の瞬断で一瞬オフライン表示になるのを防ぐ
  function isUserOnline(userId) {
    if (userHidden.get(userId)) return false;
    const sockets = presenceSockets.get(userId);
    return (!!sockets && sockets.size > 0) || offlineTimers.has(userId);
  }

  function emitPresence(userId) {
    // P1-7: 従来は io.emit で全接続ソケットへ送っていた。
    // presence:subscribe でこのユーザーを購読しているソケットと、ユーザー本人の
    // ソケット (user:<id> 部屋) だけに絞る。購読していないクライアントには届かないが、
    // usePresence / usePresenceStatus は表示対象を必ず subscribe するため、
    // 画面上の挙動は変わらない。
    const payload = { userId, online: isUserOnline(userId), status: getStatus(userId) };
    const watchers = presenceWatchers.get(userId);
    if (watchers) {
      for (const socketId of watchers) io.to(socketId).emit("presence:update", payload);
    }
    io.to(`user:${userId}`).emit("presence:update", payload);
  }

  // P1-7: presence の購読関係 (userId -> そのユーザーを購読している socketId の集合)。
  // presence:subscribe / unsubscribe と切断時に更新する。
  // 注意: 複数のフックが同じソケットを共有し、それぞれ 30 秒ごとに再購読する。
  // そのため購読集合は「和集合」で持ち、subscribe は追加、unsubscribe は指定 ID の
  // 除去とする (置き換えにすると、他のフックの購読が再購読のたびに消えてしまう)。
  // 残る課題: 2 つのフックが同じ ID を購読している場合、片方の unmount で
  // もう片方の購読も外れる。もう片方は次の 30 秒の再購読で復帰し、その間の
  // 更新はスナップショットで補う (挙動の劣化は一時的)。
  const presenceWatchers = new Map(); // userId -> Set(socketId)
  function addPresenceWatching(socket, userIds) {
    const ids = [...new Set((userIds || []).filter((id) => typeof id === "string" && id))].slice(0, 2000);
    const current = new Set(socket.data.presenceWatching || []);
    for (const id of ids) {
      if (current.has(id)) continue;
      current.add(id);
      let set = presenceWatchers.get(id);
      if (!set) { set = new Set(); presenceWatchers.set(id, set); }
      set.add(socket.id);
    }
    socket.data.presenceWatching = [...current].slice(0, 2000);
  }
  function removePresenceWatching(socket, userIds) {
    const prev = socket.data.presenceWatching || [];
    const remove = userIds && userIds.length > 0 ? new Set(userIds.filter((id) => typeof id === "string" && id)) : null;
    const next = remove ? prev.filter((id) => !remove.has(id)) : [];
    // remove 指定がない場合 (切断時など) は全解除
    for (const id of prev) {
      if (remove && !remove.has(id)) continue;
      const set = presenceWatchers.get(id);
      if (set) {
        set.delete(socket.id);
        if (set.size === 0) presenceWatchers.delete(id);
      }
    }
    socket.data.presenceWatching = next;
  }

  function normalizeStatus(status) {
    return ["online", "idle", "dnd"].includes(status) ? status : "online";
  }

  function registerPresenceSocket(socket, userId) {
    const pending = offlineTimers.get(userId);
    if (pending) { clearTimeout(pending); offlineTimers.delete(userId); }
    let sockets = presenceSockets.get(userId);
    const isFirst = !sockets || sockets.size === 0;
    if (!sockets) { sockets = new Map(); presenceSockets.set(userId, sockets); }
    sockets.set(socket.id, {});
    socket.data.initialJoin = true;
    // 他のタブが既に接続中ならその設定(最新)を維持し、最初の接続の時だけDBの値を採用する
    if (isFirst && !pending) {
      userHidden.set(userId, !!socket.data.hidden);
      userStatus.set(userId, normalizeStatus(socket.data.status));
    }
    emitPresence(userId);
  }

  function setUserHidden(userId, hidden) {
    userHidden.set(userId, !!hidden);
    emitPresence(userId);
  }

  function setUserStatus(userId, status) {
    userStatus.set(userId, normalizeStatus(status));
    emitPresence(userId);
  }

  function removePresenceSocket(socket) {
    const userId = socket.data.userId; if (!userId) return;
    // 購読関係もここで外す (切断したソケットに presence:update を送らない)。
    removePresenceWatching(socket);
    const sockets = presenceSockets.get(userId); if (!sockets) return;
    sockets.delete(socket.id);
    if (sockets.size > 0) return; // 別のタブ/端末が残っていればオンラインのまま
    presenceSockets.delete(userId);
    // すぐにはオフラインにせず猶予を置く(猶予中はisUserOnlineがtrueを返すので、
    // その間に取得したスナップショットでもオフラインに見えない)
    const prev = offlineTimers.get(userId);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      offlineTimers.delete(userId);
      const current = presenceSockets.get(userId);
      if (current && current.size > 0) return; // 再接続済み
      emitPresence(userId);
      // 次回接続時にDBから読み直すので、メモリ上の設定は破棄する
      userHidden.delete(userId);
      userStatus.delete(userId);
    }, OFFLINE_GRACE_MS);
    timer.unref?.();
    offlineTimers.set(userId, timer);
  }

  // API(/api/me)からの設定変更を直接反映するためのフック
  global._presenceControl = {
    apply(userId, settings) {
      const connected = (presenceSockets.get(userId)?.size ?? 0) > 0 || offlineTimers.has(userId);
      if (!connected) return; // 未接続なら次回接続時にDBから読むので不要
      if (typeof settings.status === "string") userStatus.set(userId, normalizeStatus(settings.status));
      if (typeof settings.hidden === "boolean") userHidden.set(userId, settings.hidden);
      emitPresence(userId);
    },
    isOnline: (userId) => isUserOnline(userId),
  };

  io.use(async (socket, next) => {
    try {
      // middleware.ts と同じ理由: Cookie名判定を auth.ts (NODE_ENV基準) に揃える
      const token = await getToken({
        req: socket.request,
        secret: process.env.NEXTAUTH_SECRET,
        secureCookie: process.env.NODE_ENV === "production",
      });
      const expMs = typeof token?.exp === "number" ? token.exp * 1000 : 0;
      if (!token?.id || (expMs && expMs <= Date.now())) return next(new Error("unauthorized"));
      // 在席情報の初期値はDBから取得する(非表示ユーザーが接続直後に一瞬オンラインに見えるのを防ぐ)。
      // ユーザーが削除済みの場合は接続を拒否する。
      const presenceUser = await prisma.user.findUnique({
        where: { id: token.id },
        select: { hideOnlineStatus: true, status: true, displayName: true, username: true },
      });
      if (!presenceUser) return next(new Error("unauthorized"));
      socket.data.hidden = !!presenceUser.hideOnlineStatus;
      socket.data.status = presenceUser.status;
      // P1-7: 表示名を接続時に1回だけ取得してキャッシュする。
      // channel:typing / call:invite は従来イベントごとに user.findUnique していた。
      socket.data.displayName = presenceUser.displayName || presenceUser.username || "ユーザー";
      socket.data.username = presenceUser.username;
      socket.data.userId = token.id;
      socket.data.isAdmin = !!token.isAdmin;
      socket.data.tokenExpiresAt = expMs;
      // V-H4: ログアウトで LoginSession 行が消えるため、sid 付きトークンは行の
      // 存在も確認する (REST の session コールバックと同じ判定)。sid が無い
      // 古いトークンは exp のみで判定する (REST と同じく)。
      const sid = typeof token?.sid === "string" ? token.sid : null;
      if (sid) {
        const sessionRow = await prisma.loginSession
          .findUnique({ where: { id: sid }, select: { id: true } })
          .catch(() => null);
        if (!sessionRow) return next(new Error("unauthorized"));
        socket.data.sessionId = sid;
      }
      return next();
    } catch (error) {
      process.stderr.write(`[error] socket auth failed ${error instanceof Error ? error.message : String(error)}\n`);
      return next(new Error("unauthorized"));
    }
  });

  function isSocketTokenValid(socket) {
    const exp = socket.data.tokenExpiresAt;
    if (exp && exp <= Date.now()) {
      socket.emit("auth:expired");
      socket.disconnect(true);
      return false;
    }
    // V-H4: 定期チェックで失効が判明したセッション (ログアウト済み)。
    if (socket.data.sessionRevoked) return false;
    return !!socket.data.userId;
  }

  // V-H4: ログアウト後の既存ソケットを回収する定期チェック。
  // isSocketTokenValid は同期関数 (全イベントのホットパス) のため DB を見られない。
  // その代わり 5 分ごとに全接続ソケットの LoginSession 行を一括で確認し、
  // 行が消えた (ログアウト済み) ソケットを切断する。ログアウトから最大 5 分で
  // ソケットも失効する (従来は JWT の maxAge 30 日まで生き続けた)。
  // DB エラー時は切断しない (誤切断防止)。
  setInterval(() => {
    (async () => {
      try {
        const sockets = [...io.sockets.sockets.values()];
        const withSession = sockets.filter((s) => typeof s.data?.sessionId === "string");
        if (withSession.length === 0) return;
        const rows = await prisma.loginSession
          .findMany({ where: { id: { in: withSession.map((s) => s.data.sessionId) } }, select: { id: true } })
          .catch(() => null);
        if (!rows) return;
        const alive = new Set(rows.map((r) => r.id));
        for (const s of withSession) {
          if (!alive.has(s.data.sessionId)) {
            s.data.sessionRevoked = true;
            try { s.emit("auth:expired"); } catch {}
            s.disconnect(true);
          }
        }
      } catch (err) {
        process.stderr.write(`[error] session sweep failed: ${err instanceof Error ? err.message : String(err)}\n`);
      }
    })();
  }, 5 * 60 * 1000).unref();

  async function canJoinChannel(userId, channelId) {
    const channel = await prisma.channel.findUnique({
      where: { id: channelId },
      select: {
        serverId: true,
        isPrivate: true,
        allowedRoles: { select: { roleId: true } },
        allowedMembers: { select: { serverMemberId: true } },
        server: { select: { ownerId: true } },
      },
    });
    if (!channel) return false;
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId, serverId: channel.serverId } },
      include: { roles: { include: { role: true } } },
    });
    if (!member) return false;
    if (!channel.isPrivate) return true;
    if (channel.server.ownerId === userId) return true;
    const roles = member.roles.map((r) => r.role);
    if (roles.some((r) => r.permissions.includes("MANAGE_CHANNELS"))) return true;
    const allowedRoleIds = new Set(channel.allowedRoles.map((a) => a.roleId));
    if (roles.some((r) => allowedRoleIds.has(r.id))) return true;
    const allowedMemberIds = new Set(channel.allowedMembers.map((a) => a.serverMemberId));
    return allowedMemberIds.has(member.id);
  }

  // ステージの発言可否 (日次 2026-11-18 #1)。ステージ型チャンネルでは
  // スピーカー (StageSpeaker 行／オーナー／MANAGE_CHANNELS 持ち) だけが
  // 発言できる (src/lib/stage.ts と同じ定義)。ステージ以外は制限なし。
  // 戻り値: true = 発言可、false = ステージの聴衆 (発言不可)。
  // チャンネルが読めないときは既存動作を保つため true を返す。
  async function canSpeakInVoiceChannel(userId, channelId) {
    const channel = await prisma.channel.findUnique({
      where: { id: channelId },
      select: { serverId: true, type: true, server: { select: { ownerId: true } } },
    }).catch(() => null);
    if (!channel || channel.type !== "stage") return true;
    if (channel.server.ownerId === userId) return true;
    const speaker = await prisma.stageSpeaker.findUnique({
      where: { channelId_userId: { channelId, userId } },
      select: { id: true },
    }).catch(() => null);
    if (speaker) return true;
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId, serverId: channel.serverId } },
      include: { roles: { include: { role: true } } },
    }).catch(() => null);
    if (!member) return false;
    return member.roles.some((r) => r.role.permissions.includes("MANAGE_CHANNELS"));
  }

  async function canJoinGroup(userId, conversationId) {
    return !!(await prisma.groupConversation.findFirst({ where: { id: conversationId, members: { some: { userId } } }, select: { id: true } }));
  }

  // DM通話の発信可否 (ソケット側の call:invite / call:join 用)。REST の
  // POST /api/dm/[userId]/call は areFriends のみを判定するが、ソケットは
  // 直接叩けるためここでも同じゲートを掛ける。さらにブロック (どちら向きでも)
  // があれば着信を鳴らさない。areFriends と違い書き込みはしない
  // (相互フォローなら Friendship 行が無くても可とする)。
  async function canCallBetween(a, b) {
    if (!a || !b || a === b) return false;
    const blocked = await prisma.block.findFirst({
      where: { OR: [{ blockerId: a, blockedId: b }, { blockerId: b, blockedId: a }] },
      select: { id: true },
    }).catch(() => null);
    if (blocked) return false;
    const [userAId, userBId] = a < b ? [a, b] : [b, a];
    const friendship = await prisma.friendship.findUnique({
      where: { userAId_userBId: { userAId, userBId } },
      select: { id: true },
    }).catch(() => null);
    if (friendship) return true;
    const [fwd, rev] = await Promise.all([
      prisma.follow.findUnique({ where: { followerId_followingId: { followerId: a, followingId: b } }, select: { followerId: true } }).catch(() => null),
      prisma.follow.findUnique({ where: { followerId_followingId: { followerId: b, followingId: a } }, select: { followerId: true } }).catch(() => null),
    ]);
    return !!(fwd && rev);
  }

  // startOutgoingCall のフォールバック callId ([idA, idB].sort().join("-") + "-" + Date.now())
  // から通話相手のペアを取り出す。DMCallLog が無い通話 (REST への POST が失敗した
  // ときのフォールバック) の call:join 判定に使う。形式が違えば null。
  function parseFallbackCallId(callId) {
    if (typeof callId !== "string") return null;
    const parts = callId.split("-");
    if (parts.length !== 3 || !parts[0] || !parts[1] || !/^\d+$/.test(parts[2])) return null;
    return { a: parts[0], b: parts[1] };
  }

  // フォールバック callId が (me, other) のペアの通話のものか。
  // ログが無い通話の call:cancel / call:decline で、call:join と同じ
  // 検証 (ペアの一方が自分でもう一方が相手) に使う。
  function isFallbackCallPair(callId, me, other) {
    const pair = parseFallbackCallId(callId);
    if (!pair) return false;
    return (pair.a === me && pair.b === other) || (pair.b === me && pair.a === other);
  }

  // ---- 伝言ゲーム (Gartic Phone 風・Normal モードのみ) ----
  // 進行ルールは src/lib/gameState.ts と同一。規則を変更する場合は両方を同時に
  // 変更すること。サーバー (このマネージャ) が唯一の時計を持つ。クライアントの
  // タイマーは表示だけ。課題 (誰がどのチェーンの何を描く/書くか) は各プレイヤー
  // の user:<id> 部屋へ個別に送り、game:<id> ルーム全体には送らない。
  // (発表前にお題・絵が他のプレイヤーに漏れないようにするため)。
  // ステップの種類: step 0=お題(文)、奇数=絵、偶数(2以上)=推測文。全 N ステップで一周。
  // ステップ s で order[p] はチェーン (p - s + N) % N を担当する。
  const GAME_TEXT_RE = /^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]*$/u;
  const GAME_ACTIVE = new Set(["prompt", "drawing", "guessing"]);
  const gameTimers = new Map(); // gameId -> タイマー (ステップ締め切り)
  const gameRevealIndex = new Map(); // gameId -> 発表中チェーンの index
  // P2-7: 観戦者 (gameId -> Set<userId>)。インメモリのみ (再起動で消える)。
  // REST (src/lib/gameApi.ts) からも読めるよう global に公開する
  // (同一プロセスのカスタムサーバー前提。REST の発表閲覧判定に使う)。
  const gameSpectators = new Map();
  global._gameSpectators = gameSpectators;
  function addGameSpectator(gameId, userId) {
    let set = gameSpectators.get(gameId);
    if (!set) { set = new Set(); gameSpectators.set(gameId, set); }
    set.add(userId);
  }
  function removeGameSpectator(gameId, userId) {
    const set = gameSpectators.get(gameId);
    if (!set) return;
    set.delete(userId);
    if (set.size === 0) gameSpectators.delete(gameId);
  }
  function removeGameSpectatorFromAll(userId) {
    for (const [gameId, set] of Array.from(gameSpectators.entries())) {
      set.delete(userId);
      if (set.size === 0) gameSpectators.delete(gameId);
    }
  }
  const gameRateBuckets = new Map(); // 簡易レート制限 (src/lib/rateLimit.ts と同じ形)
  function gameRateLimited(key, limit, windowMs) {
    const now = Date.now();
    const stamps = (gameRateBuckets.get(key) || []).filter((t) => now - t < windowMs);
    if (stamps.length >= limit) { gameRateBuckets.set(key, stamps); return true; }
    stamps.push(now);
    gameRateBuckets.set(key, stamps);
    // キーが無限に増えないよう、1000件を超えたら期限切れのキーを掃除する。
    if (gameRateBuckets.size > 1000) {
      for (const [k, v] of gameRateBuckets) {
        if (!v.length || now - v[v.length - 1] >= windowMs) gameRateBuckets.delete(k);
      }
    }
    return false;
  }
  function gameStepKind(stepIndex) {
    if (stepIndex === 0) return "prompt";
    return stepIndex % 2 === 1 ? "drawing" : "guessing";
  }
  function gameStepDbKind(stepIndex) {
    return gameStepKind(stepIndex) === "drawing" ? "drawing" : "prompt";
  }
  function gameChainIndexForPlayer(playerIndex, stepIndex, total) {
    return (((playerIndex - stepIndex) % total) + total) % total;
  }
  function gameAssigneeIndexForChain(chainIndex, stepIndex, total) {
    return (chainIndex + stepIndex) % total;
  }
  function clearGameTimer(gameId) {
    const t = gameTimers.get(gameId);
    if (t) { clearTimeout(t); gameTimers.delete(gameId); }
  }
  async function loadGameFull(gameId) {
    return prisma.game.findUnique({
      where: { id: gameId },
      include: {
        players: { include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } }, orderBy: { joinedAt: "asc" } },
        chains: { include: { steps: { orderBy: { stepIndex: "asc" } } }, orderBy: { position: "asc" } },
      },
    }).catch(() => null);
  }
  function gameOrderOf(game) {
    return [...(game.players || [])].sort((a, b) => new Date(a.joinedAt) - new Date(b.joinedAt));
  }
  function gameTotalStepsOf(game) {
    return game.chains?.length > 0 ? game.chains.length : (game.players?.length || 0);
  }
  function serializeGamePublic(game) {
    return {
      id: game.id, serverId: game.serverId, channelId: game.channelId, hostId: game.hostId,
      status: game.status, roundLength: game.roundLength, maxPlayers: game.maxPlayers,
      currentStep: game.currentStep, totalSteps: gameTotalStepsOf(game),
      stepEndsAt: game.stepEndsAt ? new Date(game.stepEndsAt).toISOString() : null,
      players: gameOrderOf(game).map((p) => ({
        userId: p.userId, displayName: p.user?.displayName || "ユーザー", username: p.user?.username || "",
        avatarUrl: p.user?.avatarUrl || null, isHost: !!p.isHost,
        joinedAt: p.joinedAt instanceof Date ? p.joinedAt.toISOString() : String(p.joinedAt),
        leftAt: p.leftAt ? (p.leftAt instanceof Date ? p.leftAt.toISOString() : String(p.leftAt)) : null,
      })),
      submittedUserIds: submittedUserIdsOf(game),
    };
  }
  function assignmentOf(game, userId) {
    if (!GAME_ACTIVE.has(game.status)) return null;
    const order = gameOrderOf(game);
    const myIndex = order.findIndex((p) => p.userId === userId);
    if (myIndex < 0 || order[myIndex].leftAt) return null;
    const n = order.length;
    if (n === 0) return null;
    const stepIndex = game.currentStep;
    const chainPosition = gameChainIndexForPlayer(myIndex, stepIndex, n);
    const chain = (game.chains || []).find((c) => c.position === chainPosition);
    if (!chain) return null;
    let sourceText = null;
    let sourceImageUrl = null;
    if (stepIndex > 0) {
      const prev = (chain.steps || []).find((s) => s.stepIndex === stepIndex - 1);
      if (gameStepKind(stepIndex) === "drawing") sourceText = prev?.text ?? null;
      else sourceImageUrl = prev?.imageUrl ?? null;
    }
    const submitted = (chain.steps || []).some((s) => s.stepIndex === stepIndex && s.authorId === userId);
    return { chainId: chain.id, chainPosition, stepIndex, kind: gameStepKind(stepIndex), sourceText, sourceImageUrl, submitted };
  }
  function submittedUserIdsOf(game) {
    if (!GAME_ACTIVE.has(game.status)) return [];
    const order = gameOrderOf(game);
    const ids = [];
    for (let i = 0; i < order.length; i++) {
      const p = order[i];
      if (p.leftAt) continue;
      const chainPosition = gameChainIndexForPlayer(i, game.currentStep, order.length);
      const chain = (game.chains || []).find((c) => c.position === chainPosition);
      if (chain?.steps?.some((s) => s.stepIndex === game.currentStep && s.authorId === p.userId)) ids.push(p.userId);
    }
    return ids;
  }
  function buildRevealChains(game) {
    const order = gameOrderOf(game);
    const names = new Map(order.map((p) => [p.userId, p.user?.displayName || p.user?.username || "ユーザー"]));
    const total = gameTotalStepsOf(game);
    return [...(game.chains || [])].sort((a, b) => a.position - b.position).map((chain) => {
      const steps = [];
      for (let s = 0; s < total; s++) {
        const step = (chain.steps || []).find((x) => x.stepIndex === s);
        if (step) {
          steps.push({ stepIndex: s, kind: step.kind === "drawing" ? "drawing" : "prompt", authorId: step.authorId, authorName: names.get(step.authorId) || null, text: step.text ?? null, imageUrl: step.imageUrl ?? null, missing: false, missingReason: null });
        } else {
          const assignee = order[gameAssigneeIndexForChain(chain.position, s, order.length)];
          steps.push({ stepIndex: s, kind: gameStepDbKind(s), authorId: assignee?.userId || null, authorName: assignee ? (names.get(assignee.userId) || null) : null, text: null, imageUrl: null, missing: true, missingReason: assignee?.leftAt ? "離脱" : "未提出" });
        }
      }
      return { chainId: chain.id, position: chain.position, originUserId: chain.originUserId, originName: names.get(chain.originUserId) || null, steps };
    });
  }
  function emitGameState(game) {
    // 公開 state はゲームルームだけでなく、チャンネルルームにも送る。
    // 参加していないメンバーは game:<id> に入っていないため、従来は招待カード・
    // ヘッダーボタンが「ロビー」のまま更新されず、開始中だと分からなかった。
    // 課題 (game:step-assigned) は user 部屋への個別送信のままなので漏れない。
    const state = serializeGamePublic(game);
    io.to(`game:${game.id}`).emit("game:state", state);
    if (game.channelId) io.to(`channel:${game.channelId}`).emit("game:state", state);
  }
  function emitGameAssignments(game) {
    // 課題は各プレイヤーの user 部屋へ個別に送る (ルーム全体には送らない)。
    for (const p of gameOrderOf(game)) {
      if (p.leftAt) continue;
      const assignment = assignmentOf(game, p.userId);
      if (assignment) io.to(`user:${p.userId}`).emit("game:step-assigned", { gameId: game.id, assignment });
    }
  }
  function emitGameReveal(game, index) {
    const chains = buildRevealChains(game);
    const chain = chains[index] || null;
    io.to(`game:${game.id}`).emit("game:reveal", { gameId: game.id, index, total: chains.length, chain, chains });
  }
  function scheduleGameStepTimer(game) {
    clearGameTimer(game.id);
    if (!GAME_ACTIVE.has(game.status) || !game.stepEndsAt) return;
    const delay = Math.max(1000, new Date(game.stepEndsAt).getTime() - Date.now());
    // タイマーが担当するステップを固定する。発火が遅れて loadGameFull を待つ間に
    // 提出でステップが進んでいた場合、古いタイマーが新しいステップを即座に進めて
    // 1ステップ飛ばすのを防ぐ (advanceGameStep の expectedStep チェック)。
    const step = game.currentStep;
    const timer = setTimeout(() => { advanceGameStep(game.id, step).catch((e) => process.stderr.write(`[error] advanceGameStep failed: ${e instanceof Error ? e.message : String(e)}\n`)); }, delay);
    timer.unref?.();
    gameTimers.set(game.id, timer);
  }
  async function postGameSystemMessage(game, kind, actorName) {
    try {
      const content = kind === "invite"
        ? `🎮 ${actorName}さんが伝言ゲームを始めました！ロビーから参加できます。【game:${game.id}】`
        : `🎮 伝言ゲームが終わりました！結果を見ることができます。【game:${game.id}】`;
      const message = await prisma.channelMessage.create({
        data: { channelId: game.channelId, userId: game.hostId, content, isSystem: true },
        include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
      });
      io.to(`channel:${game.channelId}`).emit("channel:new", message);
    } catch (e) {
      process.stderr.write(`[error] postGameSystemMessage failed: ${e instanceof Error ? e.message : String(e)}\n`);
    }
  }
  async function allSubmitted(game) {
    const order = gameOrderOf(game).filter((p) => !p.leftAt);
    if (order.length === 0) return false;
    return order.every((p) => {
      const a = assignmentOf(game, p.userId);
      return !!a?.submitted;
    });
  }
  // ステップ進行。expectedStep が渡された場合 (ステップタイマーからの呼び出し) は
  // そのステップのままのときだけ進める。タイマーが発火して loadGameFull を待つ間に
  // 提出でステップが進んでいたら、古いタイマーは何もしない (1ステップ飛ばし防止)。
  // さらに更新自体も条件付き (updateMany + count === 0 で中止) にし、タイマーと
  // 提出 (maybeAdvanceGame) が同時に同じステップを進めようとした場合の二重進行も防ぐ
  // (finishGame と同じパターン)。
  async function advanceGameStep(gameId, expectedStep) {
    const game = await loadGameFull(gameId);
    if (!game || !GAME_ACTIVE.has(game.status)) return;
    if (expectedStep !== undefined && game.currentStep !== expectedStep) return;
    const total = gameTotalStepsOf(game);
    if (game.currentStep + 1 >= total) {
      // 最終ステップが閉じた → 発表へ。未提出の分は欠けたまま (止めない)。
      clearGameTimer(gameId);
      const updated = await prisma.game.updateMany({
        where: { id: gameId, currentStep: game.currentStep, status: game.status },
        data: { status: "reveal", stepEndsAt: null },
      });
      if (updated.count === 0) return;
      gameRevealIndex.set(gameId, 0);
      const fresh = await loadGameFull(gameId);
      if (!fresh) return;
      emitGameState(fresh);
      io.to(`game:${gameId}`).emit("game:step-complete", { gameId, stepIndex: game.currentStep });
      emitGameReveal(fresh, 0);
      return;
    }
    const nextStep = game.currentStep + 1;
    const stepEndsAt = new Date(Date.now() + game.roundLength * 1000);
    const updated = await prisma.game.updateMany({
      where: { id: gameId, currentStep: game.currentStep, status: game.status },
      data: { currentStep: nextStep, status: gameStepKind(nextStep), stepEndsAt },
    });
    if (updated.count === 0) return;
    const fresh = await loadGameFull(gameId);
    if (!fresh) return;
    io.to(`game:${gameId}`).emit("game:step-complete", { gameId, stepIndex: game.currentStep });
    emitGameState(fresh);
    emitGameAssignments(fresh);
    scheduleGameStepTimer(fresh);
  }
  async function maybeAdvanceGame(gameId) {
    const game = await loadGameFull(gameId);
    if (!game || !GAME_ACTIVE.has(game.status)) return;
    if (await allSubmitted(game)) await advanceGameStep(gameId);
  }
  // REST ルート（Next.js API）からも呼べるよう global に出す（D-7）。
  // game:leave はソケット側で maybeAdvanceGame を呼ぶが、REST 離脱は server.js の
  // クロージャに届かず、次の提出かタイマーまで進行が止まっていた。
  global._maybeAdvanceGame = maybeAdvanceGame;
  // REST 開始 (POST /api/games/[id]/start) からも呼べるようタイマー登録を
  // global に出す。REST 経由で開始したゲームも時間切れで進むようにするため。
  global._scheduleGameStepTimer = scheduleGameStepTimer;
  async function finishGame(gameId) {
    // 二重実行ガード：reveal → finished への遷移を条件付き更新で1回だけ通す。
    // game:next の並行呼び出しで「終わりました」メッセージが重複するのを防ぐ。
    const updated = await prisma.game.updateMany({ where: { id: gameId, status: "reveal" }, data: { status: "finished", stepEndsAt: null } });
    if (updated.count === 0) return;
    clearGameTimer(gameId);
    gameRevealIndex.delete(gameId);
    gameSpectators.delete(gameId); // P2-7: 終了したら観戦登録も消す
    const fresh = await loadGameFull(gameId);
    if (fresh) {
      emitGameState(fresh);
      await postGameSystemMessage(fresh, "results", fresh.players?.find((p) => p.isHost)?.user?.displayName || "ホスト");
    }
    io.to(`game:${gameId}`).emit("game:ended", { gameId, reason: "finished" });
    if (fresh?.channelId) io.to(`channel:${fresh.channelId}`).emit("game:ended", { gameId, reason: "finished" });
  }
  async function cancelGame(gameId, reason) {
    clearGameTimer(gameId);
    gameRevealIndex.delete(gameId);
    gameSpectators.delete(gameId); // P2-7: 中止したら観戦登録も消す
    await prisma.game.update({ where: { id: gameId }, data: { status: "cancelled", stepEndsAt: null } }).catch(() => null);
    // 中止も state を送らないと招待カードが「ロビー／プレイ中」のまま残る。
    const fresh = await loadGameFull(gameId).catch(() => null);
    if (fresh) emitGameState(fresh);
    io.to(`game:${gameId}`).emit("game:ended", { gameId, reason });
    if (fresh?.channelId) io.to(`channel:${fresh.channelId}`).emit("game:ended", { gameId, reason });
  }
  async function transferGameHost(game) {
    // ホストが離脱・キックされたら参加順で次の在籍プレイヤーへ。誰もいなければキャンセル。
    const fresh = await loadGameFull(game.id);
    if (!fresh) return null;
    const active = gameOrderOf(fresh).filter((p) => !p.leftAt);
    if (active.length === 0) { await cancelGame(game.id, "all-left"); return null; }
    const hostActive = active.some((p) => p.userId === fresh.hostId);
    if (hostActive) return fresh;
    const nextHost = active[0];
    await prisma.game.update({ where: { id: game.id }, data: { hostId: nextHost.userId } });
    await prisma.gamePlayer.updateMany({ where: { gameId: game.id }, data: { isHost: false } });
    await prisma.gamePlayer.update({ where: { id: nextHost.id }, data: { isHost: true } });
    return loadGameFull(game.id);
  }

  // 発表を1つ進める (game:next の本体)。発表 index はこのプロセス内の
  // gameRevealIndex にしかないため、REST ルートからも呼べるよう関数化し、
  // global._gameRevealNext として公開する。
  async function advanceGameReveal(gameId, userId) {
    const game = await loadGameFull(gameId);
    if (!game) return { ok: false, error: "not-found" };
    if (game.hostId !== userId) return { ok: false, error: "not-host" };
    if (game.status !== "reveal") return { ok: false, error: "not-reveal" };
    const total = gameTotalStepsOf(game);
    const next = (gameRevealIndex.get(gameId) || 0) + 1;
    if (next >= total) { await finishGame(gameId); return { ok: true, gameId, finished: true }; }
    gameRevealIndex.set(gameId, next);
    emitGameReveal(game, next);
    return { ok: true, gameId, index: next };
  }
  // REST ルート（Next.js API）からも呼べるよう global に出す（D-7 と同じ形）。
  global._gameRevealNext = advanceGameReveal;


  // ---- スマッシュ対戦 オンライン (fighter:*) ----
  // サーバー権威の 1v1 対戦。エンジンは src/lib/fighterEngine.ts +
  // src/lib/fighterCharacters.ts の CommonJS 移植。server.js は
  // plain JS しか require できないため、Gartic と同じくロジックを
  // ここに持つ (ルール変更時は src/lib/fighterEngine.ts と
  // src/lib/fighterCharacters.ts と server.js の 3 か所を直すこと)。
  // クライアントは送られてくるスナップショットをそのまま描画するだけ
  // (ロールバックネットコード無し。遅延時は表示が少し遅れるが、
  // 判定は常にサーバー側なのでズレは生じない)。
  // 移植方法: tsc (transpileModule) で型を落とし、識別子に fighter /
  // FIGHTER_ 接頭辞を付けてここへ直結したもの。手書きの差分はない。
  /** フレーム数 (60fps) を秒に変換する。エンジンは 120Hz で回るが、
  // フレームデータは本家と同じ 60fps 換算で持つ (1f = 2 ティック)。
  // エンジン側は秒数からフレーム数を再計算するため、ここは秒数が正本。 */
  const fighterFr = (frames) => frames / 60;
  const FIGHTER_CHARACTERS = {
      mario: {
          id: "mario", name: "マリオ", nameEn: "Mario", desc: "バランス型のオールラウンダー。ファイアボールで牽制し、スーパージャンプパンチで復帰。",
          weight: 98, walkSpeed: 1.0, runSpeed: 1.5, dashSpeed: 1.65, traction: 2140, airSpeed: 1.03, airAccel: 1679, dashFrames: 10, fallSpeed: 1.0, jumpVel: -874, doubleJumpVel: -874, gravity: 1.0, jumps: 1,
          canWallJump: true,
          dodges: { spot: [20, 3, 17], rollFwd: [29, 4, 15], rollBack: [34, 5, 16], air: [52, 3, 29] },
          // S-M4 (2026-11-17・manifest 136): 方向別空中回避の総F (UFD)。スポット回避の
          // 総Fも本家値 20F に訂正 (旧 25F は誤り)。
          airDodgeDirTotals: { down: 71, diagDown: 77, side: 87, diagUp: 102, up: 116 },
          dodgeStale: { spot: 25, rollFwd: 35, rollBack: 41, air: 57 },
          w: 54, h: 78,
          grabReach: { stand: 112, dash: 121, pivot: 168 },
          // 床起き上がり攻撃 (C-MA15。Dragdown): 仰向け 7% F19-25・総 45F、うつ伏せ 7% F16-22・総 45F。
          getupAttack: { back: { damage: 7, startF: 19, endF: 25, totalF: 45 }, front: { damage: 7, startF: 16, endF: 22, totalF: 45 } },
          // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 21F・後転 22F、うつ伏せ 前転 19F・後転 24F。
          getupRollIntang: { back: { fwd: 21, back: 22 }, front: { fwd: 19, back: 24 } },
          // 弱の連段 (C-MA11。UFD): 弱1 2.2% F2-3・総 19F (F5 から弱2へ)、弱2 1.7% F2-3・総 21F (F6 から弱3へ)、弱3 4.0% F3-4・総 33F。
          // 全段 桜井角度 361° (196Y。Kurogane Hammer の解説でマリオの弱1・弱2 は 361° と明記。弱3 も同角度)。
          // 旧は角度未指定で、既定の打ち上げ (vy ≈ -190) が相手を空中に浮かせ、空気抵抗の弱い空中で
          // ~35px 漂わせて弱3 が空振りしていた (196K の押し出し 4.5px は副因)。361° なら低%は
          // ほぼ水平 (0°) に滑り、地上摩擦 (2400) で ~11px しか動かず弱3 が届く。
          jabChain: { stages: [{ damage: 2.2, startupF: 2, activeF: 2, recoveryF: 15, chainFromF: 5, baseKb: 204, growthKb: 0.31, angleDeg: 361 }, { damage: 1.7, startupF: 2, activeF: 2, recoveryF: 17, chainFromF: 6, baseKb: 204, growthKb: 0.28, angleDeg: 361 }, { damage: 4.0, startupF: 3, activeF: 2, recoveryF: 28, baseKb: 598, growthKb: 1.20, angleDeg: 361 }] },
          colors: { main: "#e52521", dark: "#8f130f", light: "#ff7a6e", accent: "#2563eb", skin: "#ffcf9e" },
          // カラー8色 (196F。SmashWiki オルトコスチューム準拠: 赤/黄(ワリオ)/茶(フォアマンスパイク)/青/緑(ルイージ)/黒/ピンク/白(ウェディング))。
          palettes: [{ name: "赤", filter: "", main: "#e52521" }, { name: "黄", filter: "hue-rotate(49deg)", main: "#ffd60a" }, { name: "茶", filter: "hue-rotate(27deg)", main: "#8d5524" }, { name: "青", filter: "hue-rotate(220deg)", main: "#2563eb" }, { name: "緑", filter: "hue-rotate(130deg)", main: "#2f9e44" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "ピンク", filter: "hue-rotate(339deg)", main: "#ff8fb3" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }],
          moves: {
              // 弱攻撃: 本家は 3 連ジャブ (2.2/1.7/4.0%、発生 2/2/3F、総 19/21/33F)。
              // 連段は jabChain (上のキャラ定義) で実装。ここの単発定義は崖上がり攻撃の
              // ジャブ流用と、連段を使わない場合のフォールバック (総 19F。jabChain 第1段と同じ 2.2%/2F/19F。138 で訂正)。
              jab: { damage: 2.2, baseKb: 204, growthKb: 0.31, angleDeg: 361, startup: fighterFr(2), active: fighterFr(2), recovery: fighterFr(15) },
              // 強攻撃 (チルト): 方向を押しながら攻撃をタップで即発動。横強は中距離の牽制、
              // 上強は速い対空、下強は低い牽制。
              ftilt: { damage: 7, startup: fighterFr(5), active: fighterFr(3), recovery: fighterFr(17), baseKb: 361, growthKb: 2.38, angleDeg: 361, lift: 120, reach: 42, radius: 32 }, // 本家: 7%・361°・BKB 55・KBG 70 → 比率法 361/2.38 (141式 543/1.57 は低%で過大評価のため比率法へ)
              utilt: { damage: 5.5, startup: fighterFr(5), active: fighterFr(7), recovery: fighterFr(17), baseKb: 320, growthKb: 2.6, lift: 220, reach: 30, radius: 38 }, // 持続 7F (C-MA10。本家 F5-11、総 29F)。196A: baseKb 320 (旧 220)。上強→空上のためヒットストゥンを ~17.8F→~25.5F に延長 (被害者 10.5% 時)。旧 220 では上強の総 29F に対しヒットストゥン 17.8F しかなく、マリオ行動可前に被害者が復帰・落下して空上が繋がらなかった。本家 BKB28/KBG130 (Kurogane Hammer) からの実ヒットストゥン ~22.5F に近い値。
              dtilt: { damage: 7, startup: fighterFr(5), active: fighterFr(3), recovery: fighterFr(19), baseKb: 200, growthKb: 2.4, lift: 80, reach: 40, radius: 30 }, // 遠は 5.0% (近/遠の2段階は位置で変わるため代表値 7.0%)
              // ダッシュ攻撃: 本家は前半 8.0% (6-9F) / 後半 6.0% (10-25F)。後半は
              // 別ダメージだが hits[] にすると二重ヒットになるため、判定窓だけ本家通りに
              // 伸ばし単発 8.0% とする (後半ダメージは未再現)。
              dash: { shieldBonus: 1, damage: 8, angleDeg: 50, baseKb: 575, growthKb: 1.62, shieldstunMult: 1.875, startup: fighterFr(6), active: fighterFr(20), recovery: fighterFr(11), hits: [{ damage: 8, startupF: 6, activeF: 4, angleDeg: 50, baseKb: 575, growthKb: 1.62, shieldstunMult: 1.875 }, { damage: 6, startupF: 10, activeF: 16, angleDeg: 48, baseKb: 563, growthKb: 0.91, shieldstunMult: 1.875 }] }, // 前半 8% F6-9 / 後半 6% F10-25 (S-M7。本家)。196Z3 5-3: 角度 50°/48°・BKB100/KBG43/30 → 比率法 575/1.62・563/0.91。シールドストゥン倍率 1.875 (Dragdown)
              fsmash: { effect: "flame", damage: 14.7, tip: 17.8, baseKb: 350, growthKb: 4.3, reach: 48, radius: 36, startup: fighterFr(15), active: fighterFr(3), recovery: fighterFr(29) }, // 遠 17.8%・持続 3F (C-MA13。本家 F15-17、総 47F)
              usmash: { damage: 14, baseKb: 393, growthKb: 3.76, angleDeg: 83, vyMult: 2.87, lift: 260, startup: fighterFr(9), active: fighterFr(4), recovery: fighterFr(26) }, // 本家: 14%・83°・BKB 32・KBG 94 → 換算 393/3.76 (旧 340/既定 4.3)。vyMult 2.87 (既定 2.5): 上ブラスト -480 (1040px) で撃墜境界を ~105% にする較正値。速度 +12% → 上昇 +26%。持続 4F (C-MA13。本家 F9-12、総 39F)。頭部無敵 9-12F はエンジン側で実装
              dsmash: { damage: 10, baseKb: 330, startup: fighterFr(5), active: fighterFr(2), recovery: fighterFr(36), backDamage: 12, backFrame: 14, backAngleDeg: 30 }, // 前 F5-6・後ろ F14 のみ 12%・角度 30° (C-MA9。本家、総 43F)
              // 空中攻撃 (本家フレームデータ準拠): 空Nはセックスキック (判定が長く残る)、
              // 空前は 16F 発生・14%、空後は 6F 発生・10.5%、空上は 4F 発生・7%、
              // 空下は多段ヒット (メテオではない)。オートキャンセル窓あり。
              nair: { damage: 8, startup: fighterFr(3), active: fighterFr(25), recovery: fighterFr(17), landingLagF: 6, autocancel: [[1, 2], [39, Infinity]], hits: [{ damage: 8, startupF: 3, activeF: 3 }, { damage: 5, startupF: 6, activeF: 22 }] }, // 序盤 8% F3-5・後半 5% F6-27 (C-MA14。本家、総 45F)
              // 空前: 序盤 12% F16 (非メテオ)、クリーン 14% F17-20 (メテオ)、終盤 10% F21 (C-MA8。本家 UFD、総 59F・着地隙 17F)。
              fair: { damage: 14, reach: 40, startup: fighterFr(16), active: fighterFr(6), recovery: fighterFr(37), landingLagF: 17, autocancel: [[1, 2], [43, Infinity]], hits: [{ damage: 12, startupF: 16, activeF: 1 }, { damage: 14, startupF: 17, activeF: 4, spike: true }, { damage: 10, startupF: 21, activeF: 1 }] },
              bair: { damage: 10.5, startup: fighterFr(6), active: fighterFr(5), recovery: fighterFr(22), landingLagF: 6, autocancel: [[1, 5], [19, Infinity]], hits: [{ damage: 10.5, startupF: 6, activeF: 2 }, { damage: 7, startupF: 8, activeF: 3 }] }, // 序盤 10.5% F6-7・後半 7% F8-10 (C-MA14。本家、総 33F)
              uair: { damage: 7, lift: 220, baseKb: 500, startup: fighterFr(4), active: fighterFr(4), recovery: fighterFr(22), landingLagF: 6, autocancel: [[17, Infinity]] }, // 持続 4F (C-MA14。本家 F4-7、総 30F)。196A: baseKb 500 (既定 230→500)。空上連 (ラダー) のため。347 ではヒットストゥン 28F は足りたが打ち上げ高さ (~46px) がマリオの小ジャンプ頂点 (~83px) に届かず、1段目で被害者がマリオより下に落ちて 2段目が届かなかった。500 で打ち上げ ~90px・ヒットストゥン ~40F (被害者 12% 時) となり、2段目以降が繋がる。成長率 2.8 のまま。高%での吹っ飛びは本家より強めになる可能性あり (要再測定)。
              dair: { damage: 12.5, startup: fighterFr(5), active: fighterFr(18), recovery: fighterFr(14), landingLagF: 15, autocancel: [[1, 4], [33, Infinity]], hits: [{ damage: 1.3, startupF: 5, activeF: 2 }, { damage: 1.3, startupF: 7, activeF: 2 }, { damage: 1.3, startupF: 9, activeF: 2 }, { damage: 1.3, startupF: 11, activeF: 2 }, { damage: 1.3, startupF: 13, activeF: 2 }, { damage: 5.5, startupF: 23, activeF: 2 }], landingHit: { damage: 2.0, radius: 60 } }, // 多段 1.3% (C-MA12。本家、合計 12.0%)
          },
          specials: {
              neutral: { shieldBonus: -2.5, effect: "flame", name: "ファイアボール", desc: "炎の玉を飛ばす", behavior: "fireball", damage: 5, baseKb: 200, growthKb: 2.0, lift: 60, startup: fighterFr(17), active: fighterFr(4), recovery: fighterFr(28), reach: 34, radius: 26, projectile: "fireball", projSpeed: 540, projGravity: 120 }, // 遠は 4.0% (C-MA2: エンジン側で距離減衰)。寿命 71F・バウンド・ヒットラグ 0.6 はエンジン側で実装
              side: { shieldBonus: 4, name: "スーパーケープ", desc: "飛び道具を跳ね返す", behavior: "cape", damage: 7, baseKb: 260, growthKb: 2.6, lift: 120, startup: fighterFr(12), active: fighterFr(3), recovery: fighterFr(20), reach: 46, radius: 40, fixedKb: 80, angleDeg: 110, reflectWindow: [9 / 60, 20 / 60], reflectDmgMult: 1.5, reflectSpeedMult: 1.0, reflectLifeMult: 0.75, reflectMaxDmg: 50 }, // 攻撃 F12-14・反射 F9-20 (C-MA3)、反射倍率 1.5/1.0/0.75・上限 50% (C-MA4)、固定ふっとび 80・角度 110° (C-MA5)。総 35F (UFD。旧 36F は 1F 長かった)。空中ストールはエンジン側 (C-MA6)
              up: { name: "スーパージャンプパンチ", desc: "上昇しながらコイン連打", behavior: "punchRise", damage: 11, baseKb: 300, growthKb: 3.4, lift: 320, startup: fighterFr(3), active: fighterFr(18), recovery: fighterFr(17), landingLagF: 30, reach: 30, radius: 44, hits: [{ damage: 5.0, startupF: 3, activeF: 4, fixedKb: 160 }, { damage: 0.6, startupF: 7, activeF: 2, fixedKb: 180 }, { damage: 0.6, startupF: 9, activeF: 2, fixedKb: 180 }, { damage: 0.6, startupF: 11, activeF: 2, fixedKb: 170 }, { damage: 0.6, startupF: 13, activeF: 2, fixedKb: 110 }, { damage: 0.6, startupF: 15, activeF: 2, fixedKb: 110 }, { damage: 3.0, startupF: 17, activeF: 2 }] }, // 初段 160・多段 180/180/170/110/110 は固定ふっとび (C-MA7。Dragdown は多段に 180/170/110 の 3 値を挙げるため、5 段への割り当ては近似)。〆は通常ふっとび
              down: { name: "F.L.U.D.D.", desc: "ポンプの水で相手を押し出す", behavior: "fludd", damage: 0, baseKb: 0, growthKb: 0, lift: 0, startup: fighterFr(2), active: fighterFr(26), recovery: fighterFr(20), reach: 120, radius: 40, fixedKb: 70 }, // C-MA1: 本家 SP の下Bはポンプ。ため最大 100F・ため入り 19F・総 48F/67F・水流は固定ふっとび 70。ため・発射フレームはエンジン側 (fighterAttackDefOf) で調整
          },
      },
      link: {
          id: "link", name: "リンク", nameEn: "Link", desc: "剣のリーチが長い重装戦士。弓・ブーメラン・爆弾の3つの飛び道具を持つ。",
          weight: 104, walkSpeed: 1.06, runSpeed: 1.31, dashSpeed: 1.69, traction: 1530, fastFallMult: 1.9, airSpeed: 0.788, airAccel: 1049, dashFrames: 12, fallSpeed: 1.067, jumpVel: -802, doubleJumpVel: -819, gravity: 1.1, jumps: 1,
          canWallJump: false,
          dodges: { spot: [21, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [49, 3, 30] },
          // S-M4 (2026-11-17・manifest 136): スポット回避の総Fを本家値 21F に訂正
          // (旧 26F は誤り)。無方向空中回避の無敵は UFD 3–30F (2026-11-18・manifest 172
          // で訂正。136 の「3–25F」は誤りだった。UFD Link ページで確認済み)。
          airDodgeDirTotals: { down: 69, diagDown: 74, side: 82, diagUp: 95, up: 108 },
          dodgeStale: { spot: 26, rollFwd: 36, rollBack: 42, air: 54 },
          w: 61, h: 93,
          grabReach: { stand: 103, dash: 112, pivot: 154 },
          // 床起き上がり攻撃 (Dragdown): 仰向け 7% F17-22・総 45F、うつ伏せ 7% F17-22・総 45F。
          getupAttack: { back: { damage: 7, startF: 17, endF: 22, totalF: 45 }, front: { damage: 7, startF: 17, endF: 22, totalF: 45 } },
          // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 24F・後転 31F、うつ伏せ 前転 19F・後転 25F。
          getupRollIntang: { back: { fwd: 24, back: 31 }, front: { fwd: 19, back: 25 } },
          // 弱の連段 (S-M8。UFD): 弱1 3.0% F7-8・総 23F (F12 から弱2へ)、弱2 3.0% F5-6・総 25F (F8 から弱3へ)、弱3 4.0% F6-7・総 34F。弱3は BKB70/KBG70・角度 30° (C-L15。換算 442/1.59)。
          jabChain: { stages: [{ damage: 3.0, startupF: 7, activeF: 2, recoveryF: 14, chainFromF: 12 }, { damage: 3.0, startupF: 5, activeF: 2, recoveryF: 18, chainFromF: 8 }, { damage: 4.0, startupF: 6, activeF: 2, recoveryF: 26, baseKb: 442, growthKb: 1.59, angleDeg: 30 }] },
          colors: { main: "#2f9e44", dark: "#1b5e20", light: "#8ce99a", accent: "#b08968", skin: "#ffcf9e" },
          // カラー8色 (196F。SmashWiki 準拠: 緑(クラシック)/青(チャンピオン)/赤(ハイリアン)/灰(鬼神)/藍(近衛)/ティール(トワイライト)/白(スカイウォード)/黒(ダークリンク))。
          palettes: [{ name: "緑", filter: "", main: "#2f9e44" }, { name: "青", filter: "hue-rotate(90deg)", main: "#2563eb" }, { name: "赤", filter: "hue-rotate(230deg)", main: "#e52521" }, { name: "灰", filter: "grayscale(1) brightness(0.85)", main: "#9aa0a6" }, { name: "藍", filter: "hue-rotate(109deg)", main: "#3d3d8f" }, { name: "ティール", filter: "hue-rotate(44deg)", main: "#0f766e" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }],
          moves: {
              // 弱攻撃: 本家は 3 連ジャブ (3.0/3.0/4.0%、発生 7/5/6F、総 23/25/34F)。
              // 連段は jabChain (上のキャラ定義) で実装。ここの単発定義はフォールバック。
              jab: { effect: "slash", damage: 3, reach: 40, startup: fighterFr(7), active: fighterFr(2), recovery: fighterFr(14) },
              // 強攻撃: 剣のリーチが長い分、発生は遅め・威力は高め。
              ftilt: { effect: "slash", damage: 13, startup: fighterFr(15), active: fighterFr(5), recovery: fighterFr(19), baseKb: 373, growthKb: 4.65, angleDeg: 361, lift: 120, reach: 56, radius: 32 }, // 本家: 13%・361°・BKB 55・KBG 82 → 比率法 373/4.65。持続 F15-19 (5F)・総 39F (C-L14)
              utilt: { effect: "slash", damage: 11, startup: fighterFr(8), active: fighterFr(5), recovery: fighterFr(22), baseKb: 240, growthKb: 2.8, lift: 220, reach: 40, radius: 38 }, // 持続 F8-12 (5F)・総 35F (C-L14)
              dtilt: { effect: "slash", damage: 9, startup: fighterFr(10), active: fighterFr(2), recovery: fighterFr(18), baseKb: 220, growthKb: 2.6, lift: 80, reach: 48, radius: 30 }, // 持続 F10-11 (2F)・総 30F (C-L14)
              // ダッシュ攻撃: 本家は先端 14.0% / 中間 13.0% / 根元 12.0% (20-23F)。角度は
              // 先端 45° / 中間 50° / 根元 55°。tip の仕組みで 2 区域のみ表現 (近 13% / 遠 14%。根元 12% は近似で 13%)。角度は中間の 50° を代表値とする (C-L15)。
              dash: { shieldBonus: 1, effect: "slash", damage: 13, tip: 14, angleDeg: 50, baseKb: 528, growthKb: 4.36, shieldstunMult: 1.4, startup: fighterFr(20), active: fighterFr(4), recovery: fighterFr(32) }, // 判定 [20-24]→[20-23] (S-M7。本家)。総 56F 維持。196Z3 5-3: 中間 13%・50°・BKB85/KBG77 → 比率法 528/4.36 (先端 14%・45°・BKB70/KBG85 → 456/5.14 は tip 共有のため def は中間値)。シールドストゥン倍率 1.4 (Dragdown)
              // 前スマッシュ: 本家は 2 段攻撃。1 段目 7.0% (刃) / 14.0% (先端) F17-18・総 50F、
              // F22 から再押しで 2 段目 13.0% (遠) / 12.0% (近) F10-11 (2段目開始から)・総 60F。
              // 2段目は requiresPress (再押し時のみ。engine 側で F22-31 の再押しを検出)。
              // 1段目のみなら totalOverride で総 50F。2段目ありは総 60F。角度は 1段目 69°/361°/60°
              // (段別角度なしのため未反映)・2段目 48° (段別 angleDeg)。
              // ソードビーム (0% 時のみ。ためで 5〜13%・寿命 32〜40F・初速 2.4〜3.4単位/F) は engine 側で生成 (C-L6)。
              fsmash: { effect: "slash", damage: 20, baseKb: 360, growthKb: 4.2, reach: 62, radius: 34, startup: fighterFr(17), active: fighterFr(12), recovery: fighterFr(31), hits: [{ damage: 7.0, tip: 14, startupF: 17, activeF: 2 }, { damage: 12.0, tip: 13, startupF: 32, activeF: 2, angleDeg: 48, requiresPress: true }] },
              usmash: { effect: "slash", damage: 18, baseKb: 350, lift: 260, startup: fighterFr(10), active: fighterFr(36), recovery: fighterFr(31), hits: [{ damage: 4.0, startupF: 10, activeF: 6, fixedKb: 55, hitstunMod: 3, vyMult: 1, lift: 0, angleDeg: 90 }, { damage: 3.0, startupF: 25, activeF: 6, fixedKb: 55, hitstunMod: 3, vyMult: 1, lift: 0, angleDeg: 90 }, { damage: 9.0, tip: 11, startupF: 41, activeF: 5, angleDeg: 80, baseKb: 413, growthKb: 4.72 }] }, // 1-2段目: F10-15・F25-30 (6F化)・固定KB 55 (C-L8。FKB 55/38/28 は部位別 (剣/腕/体) のため代表値 55)。1-2段目は vyMult 1・lift 0・角度 90° で相手を真上に打ち上げ、その場に留める (旧は角度なしで前方へ飛ばし、2段目が届かなかった)。angleDeg 90 は推測 (本家の 1・2段目の角度は未入手。真上に打ち上げることで多段が繋がる)。3段目: 剣 11.0% / 腕 10.0% / 体 9.0% (tip で 2 区域。腕 10% は未表現)。角度 80°・BKB 60／KBG 96 → 比率法 413／4.72。1-2段のヒットストゥン補正 +3F (S-HM1。本家 Hitstun 表)
              dsmash: { effect: "slash", damage: 16, baseKb: 340, angleDeg: 78, startup: fighterFr(12), active: fighterFr(2), recovery: fighterFr(42), backDamage: 12, backFrames: [24, 25], backAngleDeg: 30 }, // 前 16% F12-13・78° / 後ろ 12% F24-25・30°セミスパイク (C-L7。本家 Dragdown/UFD。138 で入った backFrames/backAngleDeg を使用)
              // 空中攻撃 (本家フレームデータ準拠): 空Nはセックスキック、下空中は剣を下へ
              // 突き刺すメテオ (18%)。ジャンプが低く落下が速い = 復帰は弱め (本家通り)。
              nair: { effect: "slash", damage: 11, damageFalloff: [{ damage: 6, fromF: 9 }], startup: fighterFr(7), active: fighterFr(25), recovery: fighterFr(6), landingLagF: 6, autocancel: [[1, 3], [36, Infinity]] }, // 196A: 11% F7-8 / 6% F9-31 (UFD。旧は 11% 一律)
              fair: { effect: "slash", damage: 18, reach: 56, startup: fighterFr(16), active: fighterFr(11), recovery: fighterFr(24), landingLagF: 11, autocancel: [[53, Infinity]], hits: [{ damage: 8.0, startupF: 16, activeF: 2, baseKb: 193, growthKb: 1.06 }, { damage: 10.0, startupF: 24, activeF: 2 }] }, // 1段目 8.0% は BKB31/KBG28 → 換算 193/1.06 (C-L15)。2段目へ繋ぎやすくするため弱めに
              bair: { effect: "slash", damage: 12, reach: 52, startup: fighterFr(6), active: fighterFr(12), recovery: fighterFr(12), landingLagF: 6, autocancel: [[29, Infinity]], hits: [{ damage: 5.0, startupF: 6, activeF: 3, fixedKb: 50 }, { damage: 7.0, startupF: 15, activeF: 3 }] }, // 1段目 5.0% は固定ふっとび FKB50/36 (C-L15。代表値 50)
              uair: { effect: "slash", damage: 15, damageFalloff: [{ damage: 13, fromF: 14 }], lift: 220, startup: fighterFr(11), active: fighterFr(30), recovery: fighterFr(18), landingLagF: 14, autocancel: [[1, 10], [43, Infinity]] }, // 196A: 15% F11-13 / 13% F14-40 (UFD。旧は 15% 一律)
              dair: { effect: "slash", damage: 18, startup: fighterFr(14), active: fighterFr(51), recovery: fighterFr(14), landingLagF: 19, autocancel: [[1, 9], [65, Infinity]], spike: true, hits: [{ damage: 18, startupF: 14, activeF: 6, spike: true }, { damage: 15, startupF: 20, activeF: 45, spike: false, angleDeg: 60 }] }, // クリーン 18% F14-19 メテオ / 後半 15% F20-64 角度 60° (C-L10。メテオは前半のみ。ポゴ再ヒットは未再現)
          },
          specials: {
              neutral: { name: "弓矢", desc: "速い矢を放つ", behavior: "arrow", damage: 4, baseKb: 220, growthKb: 2.4, lift: 80, startup: fighterFr(16), active: fighterFr(3), recovery: fighterFr(25), reach: 34, radius: 8, projectile: "arrow", projSpeed: 950, projGravity: 60 }, // ため矢 (C-L3。本家: 4〜12%・速度 950〜3500px/s・発生 16〜52F・総 44〜80F。矢の寿命 46F・判定半径 8px。ためはエンジン側で実装)
              side: { shieldBonus: -4, name: "ブーメラン", desc: "投げると戻ってくる", behavior: "boomerang", damage: 8, baseKb: 240, growthKb: 2.6, lift: 100, startup: fighterFr(27), active: fighterFr(4), recovery: fighterFr(14), reach: 34, radius: 23, projectile: "boomerang", projSpeed: 640, projGravity: 0 }, // クリーン 8%・後半 6%・戻り 3%。スマッシュ投げ 9.6%・1個制限・キャッチ 9F はエンジン側で実装 (C-L1)
              up: { effect: "slash", name: "回転斬り", desc: "地上はその場で回転、空中は上昇斬り", behavior: "spinAttack", damage: 14, baseKb: 320, growthKb: 3.6, lift: 300, startup: fighterFr(7), active: fighterFr(33), recovery: fighterFr(36), landingLagF: 30, reach: 32, radius: 48, hits: [{ damage: 14, startupF: 7, activeF: 2, carry: false }, { damage: 12, startupF: 9, activeF: 5, carry: false }, { damage: 9, startupF: 14, activeF: 10, carry: false }, { damage: 7, startupF: 24, activeF: 16, carry: false }] }, // 地上は減衰 14->12->9->7% (F7-8/9-13/14-23/24-39)。ため (最大 60F・最大 1.6倍で 22.4%) はエンジン側で実装 (C-L4)。空中版は fighterAttackDefOf で分離 (S-M9。初段 4% / 多段 2% / 最終 4%、総 79F)
              down: { name: "爆弾", desc: "爆弾を投げる。もう一度下Bで起爆", behavior: "bomb", damage: 7, baseKb: 300, growthKb: 3.2, lift: 200, startup: fighterFr(17), active: fighterFr(4), recovery: fighterFr(18), reach: 34, radius: 30, projectile: "bomb", projSpeed: 420, projGravity: 900 }, // リモートボム (C-L2。本家: 手動起爆・爆発 30秒後・持ち主にも当たる・爆風半径 約82px・投げヒット 1%。発生 17F (爆発 F12-13)・総 39F。旧 44F は 5F 長かった)
          },
      },
      pikachu: {
          id: "pikachu", name: "ピカチュウ", nameEn: "Pikachu", desc: "素早く軽い電気ネズミ。でんきショックで牽制し、そらをとぶで自在に復帰。",
          weight: 79, walkSpeed: 1.11, runSpeed: 1.74, dashSpeed: 1.69, traction: 2310, airSpeed: 0.816, airAccel: 1889, dashFrames: 13, fallSpeed: 1.033, jumpVel: -902, doubleJumpVel: -902, gravity: 1.09, jumps: 1,
          canWallJump: true,
          dodges: { spot: [19, 3, 16], rollFwd: [28, 4, 14], rollBack: [33, 4, 15], air: [50, 2, 26] },
          // S-M4 (2026-11-17・manifest 136): スポット回避の総Fを本家値 19F に訂正 (旧 24F は誤り)。
          airDodgeDirTotals: { down: 69, diagDown: 76, side: 85, diagUp: 97, up: 109 },
          dodgeStale: { spot: 24, rollFwd: 34, rollBack: 40, air: 55 },
          w: 49, h: 52,
          grabReach: { stand: 111, dash: 107, pivot: 147 },
          // 床起き上がり攻撃 (Dragdown): 仰向け 7% F16-22・総 45F、うつ伏せ 7% F16-22・総 45F。
          getupAttack: { back: { damage: 7, startF: 16, endF: 22, totalF: 45 }, front: { damage: 7, startF: 16, endF: 22, totalF: 45 } },
          // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 14F・後転 19F、うつ伏せ 前転 19F・後転 19F。
          getupRollIntang: { back: { fwd: 14, back: 19 }, front: { fwd: 19, back: 19 } },
          // 弱の連段 (S-M8。UFD): 弱1 1.4% F2-3・総 17F (F7 から弱2へ)、弱2 1.2%
          // F2-3・総 17F。UFD にラピッドジャブの記載はないため、弱2 段を loop
          // させて繰り返す (196W・C-P4)。旧は 1.4% の単段ループだった。
          jabChain: { stages: [{ damage: 1.4, startupF: 2, activeF: 2, recoveryF: 13, chainFromF: 7 }, { damage: 1.2, startupF: 2, activeF: 2, recoveryF: 13, chainFromF: 7, loop: true }] },
          colors: { main: "#ffd60a", dark: "#b89b00", light: "#fff3a3", accent: "#ff6b6b", skin: "#ffd60a" },
          // カラー8色 (196F。本家は主に帽子の色違い。体色の hue-rotate は近似)。
          palettes: [{ name: "黄", filter: "", main: "#ffd60a" }, { name: "赤", filter: "hue-rotate(311deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(171deg)", main: "#2563eb" }, { name: "緑", filter: "hue-rotate(81deg)", main: "#2f9e44" }, { name: "オレンジ", filter: "hue-rotate(341deg)", main: "#f08c21" }, { name: "紫", filter: "hue-rotate(212deg)", main: "#7c3aed" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }],
          moves: {
              // 弱攻撃: 本家は弱1 1.4% / 弱2 1.2% (発生 2F / 総 17F)。UFD にラピッド
              // ジャブの記載はないため弱2 をループさせる (196W・C-P4)。
              jab: { damage: 1.4, startup: fighterFr(2), active: fighterFr(2), recovery: fighterFr(13) },
              // 強攻撃: 小柄で素早い。トラクションは仕様書に記載がないため本家 Wiki 準拠の推定値 (0.11)。
              ftilt: { damage: 9, startup: fighterFr(6), active: fighterFr(3), recovery: fighterFr(20), baseKb: 176, growthKb: 4.16, angleDeg: 361, lift: 120, reach: 40, radius: 30 }, // 本家: 9%（上 10% / 下 8%）・361°・BKB 15・KBG 100 → 比率法 176/4.16。上 10% / 下 8% は角度違いで未再現
              utilt: { damage: 5, startup: fighterFr(7), active: fighterFr(7), recovery: fighterFr(12), baseKb: 210, growthKb: 2.5, lift: 220, reach: 30, radius: 36 },
              dtilt: { damage: 6, startup: fighterFr(7), active: fighterFr(2), recovery: fighterFr(9), baseKb: 200, growthKb: 2.4, lift: 80, reach: 38, radius: 30 },
              // ダッシュ攻撃: 本家は前半 11% / 後半 6% (発生 6F / 総 35F)。代表値 (前半) 11%。
              dash: { shieldBonus: 1, damage: 11, angleDeg: 60, baseKb: 458, growthKb: 4.32, shieldstunMult: 1.75, startup: fighterFr(6), active: fighterFr(7), recovery: fighterFr(22), hits: [{ damage: 11, startupF: 6, activeF: 3, angleDeg: 60, baseKb: 458, growthKb: 4.32, shieldstunMult: 1.75 }, { damage: 6, startupF: 9, activeF: 4, angleDeg: 70, baseKb: 582, growthKb: 1.51, shieldstunMult: 1.75 }] }, // 前半 11% F6-8 / 後半 6% F9-12 (S-M7。本家)。196Z3 5-3: 角度 60°/70°・BKB70/KBG88・BKB100/KBG50 → 比率法 458/4.32・582/1.51。シールドストゥン倍率 1.75 (Dragdown)
              fsmash: { damage: 18, baseKb: 340, growthKb: 4.2, startup: fighterFr(15), active: fighterFr(15), recovery: fighterFr(23) }, // 前半 15% / 後半 12% は窓違いで未再現 (クリーン 18%)
              usmash: { damage: 14, baseKb: 330, lift: 280, startup: fighterFr(10), active: fighterFr(8), recovery: fighterFr(26) }, // クリーン 14%・胴体。尻尾 13% / 中間 11% / 後半 7% は窓違いで未再現。138: 代表値を 11%→14% に訂正 (MOVE_ASSIGN P0-7)
              dsmash: { damage: 13, startup: fighterFr(8), active: fighterFr(16), recovery: fighterFr(41), hits: [{ damage: 2.0, startupF: 8, activeF: 2 }, { damage: 2.0, startupF: 11, activeF: 2 }, { damage: 2.0, startupF: 14, activeF: 2 }, { damage: 2.0, startupF: 17, activeF: 2 }, { damage: 2.0, startupF: 20, activeF: 2 }, { damage: 3.0, startupF: 23, activeF: 2 }] }, // 多段 2.0%x5 + フィニッシャー 3.0%
              // 空中攻撃 (本家フレームデータ準拠): 下空中は 13% メテオ。
              // ピカチュウの空中攻撃は電気属性 (ヒットラグ 1.5 倍)。
              nair: { damage: 8.6, startup: fighterFr(3), active: fighterFr(12), recovery: fighterFr(23), landingLagF: 9, autocancel: [[37, Infinity]], electric: true, hits: [{ damage: 1.7, startupF: 3, activeF: 4 }, { damage: 1.7, startupF: 9, activeF: 4 }, { damage: 1.7, startupF: 15, activeF: 4 }, { damage: 3.5, startupF: 21, activeF: 2 }] }, // 196A: 多段窓 F3-6/9-12/15-18/21-22 (UFD。旧 3F間隔 F3/6/9 はスマブラ4時代の値で F15-18 段が欠落)。196W・C-P1: 多段 1.8%→1.7% (合計 8.6%)
              fair: { damage: 11.3, startup: fighterFr(11), active: fighterFr(17), recovery: fighterFr(13), landingLagF: 12, autocancel: [[1, 4], [32, Infinity]], electric: true, hits: [{ damage: 1.3, startupF: 11, activeF: 3 }, { damage: 1.3, startupF: 14, activeF: 3 }, { damage: 1.3, startupF: 17, activeF: 3 }, { damage: 1.3, startupF: 20, activeF: 3 }, { damage: 1.3, startupF: 23, activeF: 3 }, { damage: 4.8, startupF: 27, activeF: 3 }] }, // 多段 1.3%x5 + フィニッシャー 4.8%。本家は初段 F11・総 41F (UFD。旧 F10・総 40F は誤り)。196W・C-P2: 多段 1.4%→1.3% (合計 11.3%)
              bair: { damage: 8.5, startup: fighterFr(4), active: fighterFr(22), recovery: fighterFr(17), landingLagF: 18, autocancel: [[1, 3], [38, Infinity]], electric: true, hits: [{ damage: 1.0, startupF: 4, activeF: 2 }, { damage: 1.0, startupF: 8, activeF: 2 }, { damage: 1.0, startupF: 12, activeF: 2 }, { damage: 1.0, startupF: 16, activeF: 2 }, { damage: 1.0, startupF: 20, activeF: 2 }, { damage: 3.5, startupF: 24, activeF: 2 }], landingHit: { damage: 4.0, radius: 60 } }, // 多段 1.0%x5 + フィニッシャー 3.5% + 着地 4.0%。196W・C-P3: 〆 3.6%→3.5% (合計 8.5%)
              uair: { damage: 6, lift: 230, startup: fighterFr(4), active: fighterFr(5), recovery: fighterFr(17), landingLagF: 14, autocancel: [[1, 3], [18, Infinity]], electric: true }, // 前半 6% / 中間 5% / 後半 4% は窓違いで未再現 (前半代表値)
              dair: { damage: 13, startup: fighterFr(14), active: fighterFr(13), recovery: fighterFr(20), landingLagF: 22, autocancel: [[38, Infinity]], spike: true, meteorFrames: [14, 15], electric: true, landingHit: { damage: 4.0, radius: 60 }, damageFalloff: [{ fromF: 16, damage: 12 }] }, // §4: メテオは最初の 2F (F14-15) のみ (本家)。後半 12% (F16〜) は通常判定。着地 4.0%。
          },
          specials: {
              neutral: { shieldBonus: -2.5, name: "でんきショック", desc: "地面を走る電気の玉", behavior: "thunderJolt", damage: 6, baseKb: 200, growthKb: 2.0, lift: 60, startup: fighterFr(19), active: fighterFr(4), recovery: fighterFr(28), reach: 34, radius: 26, projectile: "thunderJolt", projSpeed: 500, projGravity: 500 }, // 遠 4.8% は距離減衰で未再現
              side: { name: "ロケットずつき", desc: "体当たりで突進する", behavior: "dashHit", damage: 14, baseKb: 330, growthKb: 3.6, lift: 140, startup: fighterFr(18), active: fighterFr(35), recovery: fighterFr(43), reach: 40, radius: 40, electric: true }, // 本家名はロケットずつき (S-M9。旧名ボルテッカーはファイナルスマッシュの名前)。ためで 10-21.4% に変化・エンジンにため表現なし (中間値 14%)。電気属性あり (ヒットラグ 1.5 倍)。空中版は総 74F (fighterAttackDefOf で分離)
              up: { shieldBonus: 5, name: "そらをとぶ", desc: "2回すばやく移動する", behavior: "teleport", damage: 5, baseKb: 240, growthKb: 2.4, lift: 120, startup: fighterFr(15), active: fighterFr(21), recovery: fighterFr(16), landingLagF: 24, reach: 30, radius: 46, hits: [{ damage: 3.0, startupF: 15, activeF: 5 }, { damage: 2.0, startupF: 29, activeF: 5 }] }, // 2段ジップ 3.0% (F15-19) + 2.0% (F29-35)。本家は初段が強く後段が弱い (MOVE_ASSIGN P1-20・UFD。旧 2.0/3.0 は逆だった)。空中版の総 66F は未再現
              down: { name: "かみなり", desc: "空から雷を落とす", behavior: "thunder", damage: 8, baseKb: 300, growthKb: 3.4, lift: 260, startup: fighterFr(13), active: fighterFr(21), recovery: fighterFr(52), reach: 30, radius: 50 }, // 雷本体 8%。自分に当たるメテオ窓・衝撃波 15%・無敵 34-43F はエンジン未実装
          },
      },
      kirby: {
          id: "kirby", name: "カービィ", nameEn: "Kirby", desc: "5回ジャンプできる浮遊ファイター。吸い込んで星にして吐き出す。",
          weight: 79, walkSpeed: 0.83, runSpeed: 1.47, dashSpeed: 1.62, traction: 2430, airSpeed: 0.716, airAccel: 1994, dashFrames: 12, fallSpeed: 0.82, jumpVel: -628, doubleJumpVel: -573,
          // 空中ジャンプは本家通り (回を追うごとに低くなる)。以前は上ブラストが
          // 低かったため ×0.9 に弱めていたが、天井を上げたので本家の速度に戻す。
          doubleJumpVels: [-573, -537, -498, -457, -410],
          gravity: 0.74, jumps: 5,
          canWallJump: false,
          dodges: { spot: [21, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [62, 3, 29] },
          airDodgeDirTotals: { down: 82, diagDown: 91, side: 102, diagUp: 134, up: 141 },
          dodgeStale: { spot: 26, rollFwd: 35, rollBack: 41, air: 67 },
          w: 51, h: 54,
          grabReach: { stand: 117, dash: 126, pivot: 175 },
          // 床起き上がり攻撃 (Dragdown): 仰向け 7% F16-21・総 45F、うつ伏せ 7% F16-21・総 45F。
          getupAttack: { back: { damage: 7, startF: 16, endF: 21, totalF: 45 }, front: { damage: 7, startF: 16, endF: 21, totalF: 45 } },
          // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 18F・後転 20F、うつ伏せ 前転 23F・後転 28F。
          getupRollIntang: { back: { fwd: 18, back: 20 }, front: { fwd: 23, back: 28 } },
          // 弱の連段 (S-M8。UFD): 弱1 1.8% F2・総 14F (F4 から弱2へ)、弱2 1.6% F3・総 15F (F5 から連打へ)。
          // 連打ループ (0.2%) はエンジンに表現なしのため、3段目はフィニッシャー 3.0% F3-4・総 39F を置く (近似)。
          jabChain: { stages: [{ damage: 1.8, startupF: 2, activeF: 1, recoveryF: 11, chainFromF: 4 }, { damage: 1.6, startupF: 3, activeF: 1, recoveryF: 11, chainFromF: 5 }, { damage: 3.0, startupF: 3, activeF: 2, recoveryF: 34 }] },
          colors: { main: "#ff8fb3", dark: "#d6336c", light: "#ffc2d4", accent: "#4dabf7", skin: "#ff8fb3" },
          // カラー8色 (196F。SmashWiki 準拠: ピンク/黄(キービィ)/青(アイス)/赤(ファイア)/緑(プラズマ)/白(ゲームボーイ)/紫/黒)。
          palettes: [{ name: "ピンク", filter: "", main: "#ff8fb3" }, { name: "黄", filter: "hue-rotate(69deg)", main: "#ffd60a" }, { name: "青", filter: "hue-rotate(226deg)", main: "#4dabf7" }, { name: "赤", filter: "hue-rotate(21deg)", main: "#e52521" }, { name: "緑", filter: "hue-rotate(151deg)", main: "#2f9e44" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "紫", filter: "hue-rotate(281deg)", main: "#7c3aed" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }],
          moves: {
              jab: { damage: 1.8, startup: fighterFr(2), active: fighterFr(1), recovery: fighterFr(11) }, // 3連ジャブ (弱1 1.8% F2・総 14F、弱2 1.6% F3・総 15F、フィニッシャー 3.0% F3-4・総 39F)。連段は jabChain で実装 (S-M8)。
              // 強攻撃: 発生は速いがリーチは短い。
              ftilt: { damage: 8, startup: fighterFr(5), active: fighterFr(4), recovery: fighterFr(14), baseKb: 310, growthKb: 3.78, angleDeg: 361, lift: 120, reach: 36, radius: 30 }, // 本家: 8%（先端 7%）・361°・BKB 40・KBG 100 → 比率法 310/3.78。先端 7% は距離違いで未再現
              utilt: { damage: 5, startup: fighterFr(4), active: fighterFr(7), recovery: fighterFr(9), baseKb: 210, growthKb: 2.5, lift: 220, reach: 28, radius: 34 }, // 後半 4%。脚無敵 4-10F はエンジンに表現なし
              dtilt: { damage: 6, startup: fighterFr(4), active: fighterFr(3), recovery: fighterFr(13), baseKb: 190, growthKb: 2.3, lift: 80, reach: 34, radius: 28 },
              // ダッシュ攻撃: 本家は前半 12% / 中間 9% / 後半 6% (発生 9F / 総 51F)。代表値 (前半) 12%。
              dash: { shieldBonus: 1, damage: 12, angleDeg: 46, baseKb: 506, growthKb: 3.75, startup: fighterFr(9), active: fighterFr(26), recovery: fighterFr(16), hits: [{ damage: 12, startupF: 9, activeF: 9, angleDeg: 46, baseKb: 506, growthKb: 3.75 }, { damage: 9, startupF: 18, activeF: 9, angleDeg: 76, baseKb: 475, growthKb: 2.08 }, { damage: 6, startupF: 27, activeF: 8, angleDeg: 76, baseKb: 475, growthKb: 1.51 }] }, // 12% F9-17 / 9% F18-26 / 6% F27-34 (S-M7。本家)。196Z3 5-3: 角度 46°/76°/76°・BKB82/KBG71・BKB80/KBG50・BKB80/KBG50 → 比率法 506/3.75・475/2.08・475/1.51
              fsmash: { damage: 15, baseKb: 370, growthKb: 4.3, reach: 52, radius: 38, startup: fighterFr(13), active: fighterFr(7), recovery: fighterFr(27) }, // 後半 11% は窓違いで未再現 (前半代表値)
              usmash: { damage: 15, baseKb: 350, lift: 280, startup: fighterFr(12), active: fighterFr(5), recovery: fighterFr(28) },
              dsmash: { damage: 14, baseKb: 340, startup: fighterFr(7), active: fighterFr(13), recovery: fighterFr(30) }, // 脚無敵 2-11F はエンジンに表現なし
              // 空中攻撃 (本家フレームデータ準拠): 空Nは 8F 発生・10%、空後は 6F 発生・13%、
              // 空下は多段ドリル (メテオではない)。5 回ジャンプは回を追うごとに低くなる (本家通り)。
              nair: { damage: 10, damageFalloff: [{ damage: 8, fromF: 10 }, { damage: 6, fromF: 14 }, { damage: 4, fromF: 19 }], startup: fighterFr(8), active: fighterFr(25), recovery: fighterFr(19), landingLagF: 6, autocancel: [[1, 3], [49, Infinity]] }, // 196A: 10% F8-9 / 8% F10-13 / 6% F14-18 / 4% F19-32 (UFD。旧は 10% 一律)
              fair: { damage: 14, startup: fighterFr(10), active: fighterFr(18), recovery: fighterFr(19), landingLagF: 8, autocancel: [[1, 9], [41, Infinity]], hits: [{ damage: 4.0, startupF: 10, activeF: 2 }, { damage: 4.0, startupF: 17, activeF: 2 }, { damage: 6.0, startupF: 25, activeF: 3 }] }, // 196A: ヒット1・2 は F10-11/F17-18 (各2F。UFD。旧 3F は 1F 長い)。ヒット3 F25-27 は 3F のまま
              bair: { damage: 13, damageFalloff: [{ damage: 8, fromF: 9 }], startup: fighterFr(6), active: fighterFr(7), recovery: fighterFr(27), landingLagF: 10, autocancel: [[1, 2], [32, Infinity]] }, // 196A: 13% F6-8 / 8% F9-12 (UFD)。持続 4F→7F・後隙 30F→27F (総 40F 維持。旧は判定 F6-9 のみで F10-12 が欠落)
              uair: { damage: 10, lift: 220, startup: fighterFr(8), active: fighterFr(6), recovery: fighterFr(21), landingLagF: 7, autocancel: [[1, 7], [20, Infinity]] },
              dair: { damage: 8, startup: fighterFr(18), active: fighterFr(18), recovery: fighterFr(18), landingLagF: 16, autocancel: [[1, 17], [48, Infinity]], hits: [{ damage: 1.2, startupF: 18, activeF: 2 }, { damage: 1.2, startupF: 21, activeF: 2 }, { damage: 1.2, startupF: 24, activeF: 2 }, { damage: 1.2, startupF: 27, activeF: 2 }, { damage: 1.2, startupF: 30, activeF: 2 }, { damage: 2.0, startupF: 34, activeF: 1, spike: true }], landingHit: { damage: 2.0, radius: 60 } }, // §4: 多段ドリル 1.2%x5 + 2.0% + 着地 2.0% (UFD 準拠)。最終段 (F34, 2.0%) だけがメテオ (本家)。196A: 最終段は F34 のみ 1F (旧 2F は 1F 長い)
          },
          specials: {
              neutral: { name: "すいこみ", desc: "吸い込んで星にして吐く", behavior: "inhale", damage: 0, baseKb: 0, growthKb: 0, lift: 0, startup: fighterFr(10), active: fighterFr(35), recovery: fighterFr(22), reach: 56, radius: 40 }, // 吐き出し 6% / 星の体重依存 10-21% / コピー能力はエンジン未実装 (吐き出し等は engine 固定値)
              side: { name: "ハンマー", desc: "大きなハンマーを振り下ろす", behavior: "hammer", damage: 19, baseKb: 350, growthKb: 4.0, lift: 180, startup: fighterFr(11), active: fighterFr(2), recovery: fighterFr(41), reach: 53, radius: 42 }, // ためで 19-35% / SA 11-17F / 空中版はエンジンに表現なし。CHAR_SIZES_GRABS §4-1/§6: ハンマー先端 16.9u (絶対値)。スティーブ横スマ 19.1u→60px 基準で 53
              up: { name: "ファイナルカッター", desc: "上昇斬りと衝撃波", behavior: "finalCutter", damage: 5, baseKb: 300, growthKb: 3.4, lift: 300, startup: fighterFr(23), active: fighterFr(14), recovery: fighterFr(21), landingLagF: 30, reach: 30, radius: 46, hits: [{ damage: 5.0, startupF: 23, activeF: 2 }, { damage: 2.0, startupF: 41, activeF: 9, spike: true, fixedKb: 40 }] }, // §4: 上昇 5.0% (F23-24) + 降下 2.0% メテオ (固定ふっとび)。196W・C-K2: 降下 F37-46→F41-49 (UFD。旧は推測)。fixedKb 40 は推測のまま。衝撃波は engine 固定 6%
              down: { name: "ストーン", desc: "岩になって落下する", behavior: "stone", damage: 18, baseKb: 489, growthKb: 1.81, lift: 160, startup: fighterFr(11), active: fighterFr(30), recovery: fighterFr(19), landingLagF: 31, reach: 30, radius: 56, angleDeg: 0, shockwave: 14 }, // 本家 (UFD・MOVE_ASSIGN P1-18): 落下ヒット 18% (BKB 69・KBG 76・角度 0°・F29-46、engine 側で落下ヒットを実装。KB は比率法 442/5.75 を直値で使う) / 着地衝撃波 14% (BKB 86・KBG 30・セミスパイク、baseKb/growthKb は衝撃波の比率法 489/1.81) / 解除 31F (landingLagF) / アーマー閾値 地上 25%・空中 30% (engine 側 fighterArmorFor)
          },
      },
      donkeyKong: {
          id: "donkeyKong", name: "ドンキーコング", nameEn: "Donkey Kong", desc: "最重量級のパワーファイター。ためパンチは溜めるほど強烈。",
          weight: 127, walkSpeed: 1.16, runSpeed: 1.6, dashSpeed: 1.78, traction: 2580, airSpeed: 1.03, airAccel: 1259, dashFrames: 15, fallSpeed: 1.087, jumpVel: -837, doubleJumpVel: -855, shortJumpMult: 0.713, gravity: 0.98, jumps: 1,
          canWallJump: false,
          dodges: { spot: [21, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [48, 4, 32] },
          // S-M4 (2026-11-17・manifest 136): 方向別空中回避の総F (UFD)。
          airDodgeDirTotals: { down: 66, diagDown: 73, side: 82, diagUp: 88, up: 109 },
          dodgeStale: { spot: 26, rollFwd: 35, rollBack: 41, air: 53 },
          w: 86, h: 100,
          grabReach: { stand: 182, dash: 191, pivot: 255 },
          // 床起き上がり攻撃 (Dragdown): 仰向け 7% F18-24・総 45F、うつ伏せ 7% F18-24・総 45F。
          getupAttack: { back: { damage: 7, startF: 18, endF: 24, totalF: 45 }, front: { damage: 7, startF: 18, endF: 24, totalF: 45 } },
          // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 19F・後転 24F、うつ伏せ 前転 14F・後転 24F。
          getupRollIntang: { back: { fwd: 19, back: 24 }, front: { fwd: 14, back: 24 } },
          // 弱の連段 (S-M8。UFD): 弱1 4.0% F5-6・総 24F (F8 から弱2へ)、弱2 6.0% F4-6・総 31F。
          jabChain: { stages: [{ damage: 4.0, startupF: 5, activeF: 2, recoveryF: 17, chainFromF: 8 }, { damage: 6.0, startupF: 4, activeF: 3, recoveryF: 24 }] },
          colors: { main: "#8d5524", dark: "#5c3a1a", light: "#c08a4e", accent: "#e52521", skin: "#e8c39e" },
          // カラー8色 (196F)。
          palettes: [{ name: "茶", filter: "", main: "#8d5524" }, { name: "赤", filter: "hue-rotate(333deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(193deg)", main: "#2563eb" }, { name: "緑", filter: "hue-rotate(103deg)", main: "#2f9e44" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "黄", filter: "hue-rotate(22deg)", main: "#ffd60a" }, { name: "ピンク", filter: "hue-rotate(313deg)", main: "#ff8fb3" }],
          moves: {
              // 弱攻撃: 本家は 4.0% + 6.0% の 2 連ジャブ (発生 5F / 総 24F・31F)。
              jab: { damage: 4, startup: fighterFr(5), active: fighterFr(2), recovery: fighterFr(17) }, // 2連ジャブ (弱1 4.0% F5-6・総 24F、弱2 6.0% F4-6・総 31F)。連段は jabChain で実装 (S-M8)。
              // 強攻撃 (本家 UFD): 横強 8.0% / 7F / 34F、上強 10.0% / 5F / 38F、下強 6.0% / 6F / 24F。
              // 腕無敵・転倒 (下強 40%)・ヒットストゥン補正はエンジンに表現手段がないため未再現。
              ftilt: { damage: 8, startup: fighterFr(7), active: fighterFr(3), recovery: fighterFr(24), baseKb: 342, growthKb: 2.95, angleDeg: 361, lift: 120, reach: 52, radius: 36 }, // 本家: 8%（角度付き 9%）・361°・BKB 50・KBG 78 → 比率法 342/2.95
              utilt: { damage: 10, startup: fighterFr(5), active: fighterFr(7), recovery: fighterFr(26), baseKb: 260, growthKb: 3.0, lift: 220, reach: 36, radius: 40 }, // D7: 持続 4F→7F (本家)。総 38F 維持 (5+7+26)。
              dtilt: { damage: 6, startup: fighterFr(6), active: fighterFr(2), recovery: fighterFr(16), baseKb: 240, growthKb: 2.8, lift: 80, reach: 48, radius: 32 },
              // ダッシュ攻撃: 本家 12.0% (前半) / 9.0% (後半) / 9F / 34F。代表値 (クリーン) 12%。
              dash: { shieldBonus: 1, damage: 12, angleDeg: 53, baseKb: 498, growthKb: 2.43, startup: fighterFr(9), active: fighterFr(16), recovery: fighterFr(9), hits: [{ damage: 12, startupF: 9, activeF: 4, angleDeg: 53, baseKb: 498, growthKb: 2.43 }, { damage: 9, startupF: 13, activeF: 12, angleDeg: 45, baseKb: 378, growthKb: 2.49 }] }, // 前半 12% F9-12 / 後半 9% F13-24 (S-M7。本家)。総 34F 維持。196Z3 5-3: 角度 53°/45°・BKB85/KBG46・BKB60/KBG60 → 比率法 498/2.43・378/2.49
              // 横スマ: 本家 22.0% (遠) / 21.0% (近) / 22F / 54F。代表値 22%。
              fsmash: { damage: 22, baseKb: 400, growthKb: 4.6, reach: 56, radius: 40, startup: fighterFr(22), active: fighterFr(2), recovery: fighterFr(30) },
              // 上スマ: 本家 19.0% / 14F / 49F。下スマ: 本家 17.0% (拳前半) / 11F / 55F。
              usmash: { shieldBonus: 4, damage: 19, baseKb: 380, lift: 280, startup: fighterFr(14), active: fighterFr(2), recovery: fighterFr(33) },
              dsmash: { damage: 17, baseKb: 360, startup: fighterFr(11), active: fighterFr(4), recovery: fighterFr(40) }, // D8 未対応: 本家は 17/18/14% の 3 段階 (中央 18% が最強)。位置別ダメージの仕組みが必要なため単発 17% のまま (要フォローアップ)。
              // 空中攻撃 (本家フレームデータ準拠): 空前は 18F 発生・16% メテオ、
              // 空後は 7F 発生・13%、空上は 6F 発生・15%、空下は 14F 発生・13%
              // (メテオではない)。威力は全キャラ最大級だが発生が遅い。
              nair: { damage: 12, startup: fighterFr(10), active: fighterFr(17), recovery: fighterFr(11), landingLagF: 10, autocancel: [[1, 9], [27, Infinity]], damageFalloff: [{ fromF: 14, damage: 9 }] }, // D5: 12% (F10-13) / 9% (F14-26) の 2 段化。持続 F10-26 (17F)。総 38F 維持 (10+17+11)。
              // 空前: D4 (本家): 遅い判定 F21-23 だけがメテオ (13%)。持続を F18-23 (6F) に延ばし、
              // meteorFrames [21,23] で窓を限定。総 55F 維持 (18+6+31)。早い判定は 16%。
              fair: { damage: 16, reach: 48, startup: fighterFr(18), active: fighterFr(6), recovery: fighterFr(31), landingLagF: 17, autocancel: [[56, Infinity]], spike: true, meteorFrames: [21, 23], meteorDamage: 13 },
              bair: { damage: 13, reach: 48, startup: fighterFr(7), active: fighterFr(10), recovery: fighterFr(14), landingLagF: 11, autocancel: [[1, 6], [31, Infinity]] }, // D6: 持続 4F→10F (本家 F7-16)。総 31F 維持 (7+10+14)。
              uair: { damage: 13, lift: 230, startup: fighterFr(6), active: fighterFr(5), recovery: fighterFr(26), landingLagF: 15, autocancel: [[1, 5], [26, Infinity]] },
              // 空下: メテオ 270° (本家 UFD 14-54F)。判定窓 14-19F はその範囲内。
              dair: { damage: 16, startup: fighterFr(14), active: fighterFr(3), recovery: fighterFr(37), landingLagF: 14, spike: true, autocancel: [[1, 2], [50, Infinity]] },
          },
          specials: {
              neutral: { name: "ジャイアントパンチ", desc: "ためて放つ大パンチ", behavior: "chargePunch", damage: 28, baseKb: 29, growthKb: 8.27, lift: 200, startup: fighterFr(19), active: fighterFr(5), recovery: fighterFr(23), reach: 52, radius: 44 }, // フルチャージの値 (本家 BKB35/KBG73 → 比率法 29/8.27)。無ためは BKB45/KBG70 → 292/3.17。fighterAttackDefOf がため量で補間する (旧 420/4.4 は固定で無ためがフル並みに吹っ飛んでいた)。
              // 横必殺: D1 (本家): 発生 20F / 総 62F。ダッシュの惰性で素通りしないよう
              // エンジン側で開始時に横速度を止める (fighterEngine.ts の headbutt 開始処理)。
              // 総 F は 62F (20+8+34)。旧 8F 発生はダッシュの惰性対策の暫定だった。
              side: { name: "ヘッドバット", desc: "当てると相手を地面に埋める", behavior: "headbutt", damage: 10, baseKb: 200, growthKb: 2.2, lift: 100, startup: fighterFr(20), active: fighterFr(2), recovery: fighterFr(40), reach: 48, radius: 40 }, // D9 未対応: 空中版の弧の底だけがメテオ (スイートスポット)。位置・F が未確認のため空中版は通常判定のまま。判定 F20-21・総 62F (UFD)。
              up: { name: "スピニングコング", desc: "回転しながら上昇する", behavior: "spinningKong", damage: 15.5, baseKb: 300, growthKb: 3.4, lift: 300, startup: fighterFr(6), active: fighterFr(59), recovery: fighterFr(39), landingLagF: 38, reach: 34, radius: 50, hits: [{ damage: 5.0, startupF: 19, activeF: 1 }, { damage: 1.3, startupF: 25, activeF: 3 }, { damage: 1.3, startupF: 32, activeF: 2 }, { damage: 1.3, startupF: 40, activeF: 3 }, { damage: 1.3, startupF: 49, activeF: 2 }, { damage: 1.3, startupF: 55, activeF: 4 }, { damage: 4.0, startupF: 62, activeF: 1 }] },
              // D2: 地上版 9%→14% (本家)。空中版は 5%/6% (fighterAttackDefOf で 5.5% に上書き)。
              // D3: メテオは空中版の 2 段目だけ。エンジンの単発ショックウェーブは空中版を
              // メテオとし、地上版は通常判定にする (fighterEngine.ts の handSlap 適用で分岐)。
              down: { name: "ハンドスラップ", desc: "両手で地面を叩く衝撃波", behavior: "handSlap", damage: 14, baseKb: 260, growthKb: 2.8, lift: 160, startup: fighterFr(12), active: fighterFr(6), recovery: fighterFr(28), reach: 60, radius: 60, spike: true },
          },
      },
      fox: {
          id: "fox", name: "フォックス", nameEn: "Fox", desc: "最速クラスのスピードファイター。ブラスターで削り、ファイアフォックスで復帰。",
          weight: 77, walkSpeed: 1.3, runSpeed: 2.05, dashSpeed: 1.78, traction: 2410, airSpeed: 0.947, airAccel: 1889, dashFrames: 10, fallSpeed: 1.4, jumpVel: -1394, doubleJumpVel: -1433, shortJumpMult: 0.685, gravity: 2.64, jumps: 1,
          canWallJump: true,
          dodges: { spot: [18, 3, 14], rollFwd: [26, 4, 12], rollBack: [32, 4, 14], air: [38, 2, 26] },
          airDodgeDirTotals: { down: 54, diagDown: 59, side: 64, diagUp: 70, up: 75 },
          dodgeStale: { spot: 23, rollFwd: 32, rollBack: 39, air: 43 },
          w: 55, h: 79,
          grabReach: { stand: 103, dash: 112, pivot: 154 },
          // 床起き上がり攻撃 (Dragdown): 仰向け 7% F16-22・総 45F、うつ伏せ 7% F16-22・総 45F。
          getupAttack: { back: { damage: 7, startF: 16, endF: 22, totalF: 45 }, front: { damage: 7, startF: 16, endF: 22, totalF: 45 } },
          // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 19F・後転 20F、うつ伏せ 前転 19F・後転 24F。
          getupRollIntang: { back: { fwd: 19, back: 20 }, front: { fwd: 19, back: 24 } },
          // 弱の連段 (S-M8。UFD): 弱1 1.8% F2・総 17F (F5 から弱2へ)、弱2 1.0% F2・総 20F (F6 から連打へ)。
          // 連打ループ (0.6%) はエンジンに表現なしのため、3段目はフィニッシャー 2.0% F3・総 38F を置く (近似)。
          jabChain: { stages: [{ damage: 1.8, startupF: 2, activeF: 1, recoveryF: 14, chainFromF: 5 }, { damage: 1.0, startupF: 2, activeF: 1, recoveryF: 17, chainFromF: 6 }, { damage: 2.0, startupF: 3, activeF: 1, recoveryF: 34 }] },
          colors: { main: "#f08c21", dark: "#9c5510", light: "#ffc078", accent: "#ffffff", skin: "#f8f9fa" },
          // カラー8色 (196F)。
          palettes: [{ name: "オレンジ", filter: "", main: "#f08c21" }, { name: "赤", filter: "hue-rotate(330deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(190deg)", main: "#2563eb" }, { name: "緑", filter: "hue-rotate(100deg)", main: "#2f9e44" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "紫", filter: "hue-rotate(231deg)", main: "#7c3aed" }, { name: "黄", filter: "hue-rotate(19deg)", main: "#ffd60a" }],
          moves: {
              jab: { damage: 1.8, startup: fighterFr(2), active: fighterFr(1), recovery: fighterFr(14) }, // 3連ジャブ (弱1 1.8% F2・総 17F、弱2 1.0% F2・総 20F、フィニッシャー 2.0% F3・総 38F)。連段は jabChain で実装 (S-M8)。
              // 強攻撃: 全体的に速い。走行速度は全キャラ最速 (本家通り)。
              ftilt: { damage: 6, startup: fighterFr(6), active: fighterFr(3), recovery: fighterFr(14), baseKb: 291, growthKb: 2.42, angleDeg: 361, lift: 120, reach: 40, radius: 30 }, // 本家: 6%（角度付き 7%）・361°・BKB 40・KBG 80 → 比率法 291/2.42。角度付き 7% は未再現
              utilt: { damage: 6, startup: fighterFr(3), active: fighterFr(5), recovery: fighterFr(19), baseKb: 210, growthKb: 2.5, lift: 220, reach: 30, radius: 36 }, // 前半 6/7/8% / 後半 5/6% は部位・窓違いで未再現
              dtilt: { damage: 8, startup: fighterFr(7), active: fighterFr(2), recovery: fighterFr(18), baseKb: 200, growthKb: 2.4, lift: 80, reach: 38, radius: 30, hitstunMod: 3 }, // 下強のヒットストゥン補正 +3F (S-HM1。本家 Hitstun 表)
              // ダッシュ攻撃: 本家は前半 6% / 後半 4% (発生 4F / 総 31F)。代表値 (前半) 6%。
              dash: { shieldBonus: 1, damage: 6, angleDeg: 70, baseKb: 380, growthKb: 2.72, shieldstunMult: 1.75, startup: fighterFr(4), active: fighterFr(12), recovery: fighterFr(15), hits: [{ damage: 6, startupF: 4, activeF: 4, angleDeg: 70, baseKb: 380, growthKb: 2.72, shieldstunMult: 1.75 }, { damage: 4, startupF: 8, activeF: 8, angleDeg: 70, baseKb: 300, growthKb: 2.04, shieldstunMult: 1.75 }] }, // 前半 6% F4-7 / 後半 4% F8-15 (S-M7。本家)。196Z3 5-3: 角度 70°/70°・BKB55/KBG90・BKB40/KBG90 → 比率法 380/2.72・300/2.04。シールドストゥン倍率 1.75 (Dragdown)
              fsmash: { damage: 14, baseKb: 350, growthKb: 4.3, startup: fighterFr(13), active: fighterFr(4), recovery: fighterFr(28) },
              usmash: { damage: 16, baseKb: 350, lift: 300, startup: fighterFr(8), active: fighterFr(4), recovery: fighterFr(43) }, // 後半 11% は窓違いで未再現 (前半代表値)
              dsmash: { damage: 14, startup: fighterFr(6), active: fighterFr(2), recovery: fighterFr(44) }, // 内側 12%。脚無敵 6-7F / セミスパイク角度はエンジンに表現なし
              // 空中攻撃 (本家フレームデータ準拠): 空Nは 4F 発生・9%、空後は 9F 発生・13%、
              // 空下は多段ドリル (メテオではない)。落下速度は全キャラ最速。
              nair: { damage: 9, damageFalloff: [{ damage: 6, fromF: 7 }], startup: fighterFr(4), active: fighterFr(20), recovery: fighterFr(14), landingLagF: 7, autocancel: [[1, 3], [32, Infinity]] }, // 前半 9% (F4-6) / 後半 6% (F7-23)
              fair: { damage: 12.2, startup: fighterFr(7), active: fighterFr(21), recovery: fighterFr(15), landingLagF: 18, autocancel: [[46, Infinity]], hits: [{ damage: 1.8, startupF: 7, activeF: 2 }, { damage: 1.2, startupF: 11, activeF: 2 }, { damage: 1.7, startupF: 16, activeF: 2 }, { damage: 2.7, startupF: 21, activeF: 2 }, { damage: 4.8, startupF: 26, activeF: 2 }], landingHit: { damage: 2.0, radius: 60 } },
              bair: { damage: 13, startup: fighterFr(9), active: fighterFr(3), recovery: fighterFr(36), landingLagF: 9, autocancel: [[1, 6], [18, Infinity]] }, // 持続 F9-11
              uair: { damage: 15, startup: fighterFr(9), active: fighterFr(5), recovery: fighterFr(21), landingLagF: 13, autocancel: [[1, 8], [25, Infinity]], hits: [{ damage: 5.0, startupF: 9, activeF: 2 }, { damage: 10.0, startupF: 12, activeF: 2 }] }, // 2段 5.0% + 10.0%。本家は発生 9F・総 35F (UFD。旧 発生 7F・総 33F は誤り)
              dair: { damage: 11.4, startup: fighterFr(5), active: fighterFr(19), recovery: fighterFr(25), landingLagF: 17, autocancel: [[1, 4], [28, Infinity]], hits: [{ damage: 1.4, startupF: 5, activeF: 2 }, { damage: 1.4, startupF: 8, activeF: 2 }, { damage: 1.4, startupF: 11, activeF: 2 }, { damage: 1.4, startupF: 14, activeF: 2 }, { damage: 1.4, startupF: 17, activeF: 2 }, { damage: 1.4, startupF: 20, activeF: 2 }, { damage: 3.0, startupF: 23, activeF: 2 }], landingHit: { damage: 1.0, radius: 60 } }, // 多段 1.4%x6 + 3.0% + 着地 1.0% (UFD 準拠)
          },
          specials: {
              neutral: { name: "ブラスター", desc: "速いレーザーを連射", behavior: "blaster", damage: 3, baseKb: 120, growthKb: 1.2, lift: 40, startup: fighterFr(11), active: fighterFr(22), recovery: fighterFr(3), reach: 34, radius: 22, projectile: "blaster", projSpeed: 1150, projGravity: 0 }, // 近 3.0% / 遠 1.4% (MOVE_ASSIGN P1-19・UFD)。遠距離は engine 側で 1.4% に減衰 (300px〜、近似しきい値)。ひるみ無しは engine 側で flinchless 実装済み
              side: { name: "フォックスイリュージョン", desc: "幻影のダッシュ攻撃", behavior: "dashHit", damage: 8, angleDeg: 85, baseKb: 260, growthKb: 2.8, lift: 120, startup: fighterFr(25), active: fighterFr(5), recovery: fighterFr(25), landingLagF: 16, reach: 40, radius: 40, directProjectile: true }, // 直接飛び道具 (C-F1・196W。SmashWiki: 残像は反射不能の飛び道具・Direct。パリィ時は攻撃側変化なし／防御側 +8F。旧 indirect: true は誤りで防御側 +2F になっていた)。判定は F25-29。ダッシュ開始と判定開始を分ける手段がエンジンにないため突進開始も 25F になる。空中版の総 72F / ヒットラグ無しは未再現。C-F19: 地上版 85° (UFD。空中版 60° は engine 側の分岐で設定済み。旧は地上版の角度未設定で実効約 38-42°。KB 成長は未確認のため角度だけ直す)
              up: { shieldBonus: 5, name: "ファイアフォックス", desc: "炎をまとって狙った方向へ", behavior: "firefox", damage: 37.9, baseKb: 320, growthKb: 3.6, lift: 300, startup: fighterFr(43), active: fighterFr(44), recovery: fighterFr(4), landingLagF: 20, reach: 30, radius: 46, hits: [{ damage: 1.7, startupF: 20, activeF: 1 }, { damage: 1.7, startupF: 22, activeF: 1 }, { damage: 1.7, startupF: 24, activeF: 1 }, { damage: 1.7, startupF: 26, activeF: 1 }, { damage: 1.7, startupF: 28, activeF: 1 }, { damage: 1.7, startupF: 30, activeF: 1 }, { damage: 1.7, startupF: 32, activeF: 1 }, { damage: 16.0, startupF: 43, activeF: 4 }, { damage: 10.0, startupF: 47, activeF: 26 }] }, // ため 43F で発射。炎 1.7%x7 (F20-32) + 16.0% (F43-46) + 移動中 10.0% (F47-72)
              down: { name: "リフレクター", desc: "飛び道具を跳ね返すバリア", behavior: "reflector", damage: 2, baseKb: 220, growthKb: 2.4, lift: 100, startup: fighterFr(3), active: fighterFr(21), recovery: fighterFr(12), reach: 40, radius: 52 }, // 発生 3F (UFD。旧 4F は誤り)。総 36F。無敵 2-3F は engine 側で実装 (F2-3)。反射は F4-23。保持 / 空中滞空はエンジンに表現なし。反射窓は active 窓 (F3-23)。
          },
      },
      krool: {
          id: "krool", name: "キングクルール", nameEn: "King K. Rool", desc: "最重量級のワニの王。王冠と大砲、プロペラパック。",
          // 本家数値 (SmashWiki / UFD): 体重 133 (全キャラ最重)、走行 1.63、歩行 1.218、
          // 空中速度 1.122、落下速度 1.75、重力 0.105、フルジャンプ 34.35、2段ジャンプ 33.5。
          // engine 換算は既存キャラと同じ式 (walk = 本家/1.76、run = 本家×0.852、
          // airSpeed = 本家/1.208、fallSpeed = 本家/1.5、gravity = 本家/0.087、
          // jumpVel = √(2×2600×gravity×(単位×5.83)))。
          weight: 133, walkSpeed: 0.77, runSpeed: 1.267, dashSpeed: 1.652, traction: 2400, airSpeed: 0.83, airAccel: 1049, dashFrames: 10, fallSpeed: 1.133, jumpVel: -915, doubleJumpVel: -910, shortJumpMult: 0.64, gravity: 1.207, jumps: 1,
          canWallJump: false,
          // 回避 (本家 UFD 準拠): その場 23F (無敵 3-18)、前転 32F (4-16)、後転 37F (5-17)、空中 46F (4-30)。
          dodges: { spot: [23, 3, 18], rollFwd: [32, 4, 16], rollBack: [37, 5, 17], air: [46, 4, 30] },
          airDodgeDirTotals: { down: 64, diagDown: 74, side: 78, diagUp: 88, up: 102 },
          dodgeStale: { spot: 27, rollFwd: 36, rollBack: 41, air: 59 },
          w: 88, h: 92,
          grabReach: { stand: 187, dash: 144, pivot: 252 },
          // 床起き上がり攻撃 (Dragdown): 仰向け 7% F19-23・総 45F、うつ伏せ 7% F19-25・総 45F。
          getupAttack: { back: { damage: 7, startF: 19, endF: 23, totalF: 45 }, front: { damage: 7, startF: 19, endF: 25, totalF: 45 } },
          // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 21F・後転 22F、うつ伏せ 前転 19F・後転 24F。
          getupRollIntang: { back: { fwd: 21, back: 22 }, front: { fwd: 19, back: 24 } },
          // 弱の連段 (S-M8。UFD): 弱1 2.5% F4-5・総 24F、弱2 2.5% F3-4・総 27F、弱3 7.0% F5-8・総 33F。
          // chainFromF は UFD の移行フレームが DATA に無いため、判定終了+3F の近似値。
          jabChain: { stages: [{ damage: 2.5, startupF: 4, activeF: 2, recoveryF: 18, chainFromF: 8, hitstunMod: 4 }, { damage: 2.5, startupF: 3, activeF: 2, recoveryF: 22, chainFromF: 7, hitstunMod: 4 }, { damage: 7.0, startupF: 5, activeF: 4, recoveryF: 24 }] }, // 弱1-2 +4F (S-HM1。本家 Hitstun 表)
          colors: { main: "#4da53f", dark: "#2c6b24", light: "#9ed98e", accent: "#ffd60a", skin: "#5cb84a" },
          // カラー8色 (196F)。
          palettes: [{ name: "緑", filter: "", main: "#4da53f" }, { name: "赤", filter: "hue-rotate(249deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(109deg)", main: "#2563eb" }, { name: "紫", filter: "hue-rotate(150deg)", main: "#7c3aed" }, { name: "茶", filter: "hue-rotate(276deg)", main: "#8d5524" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "金", filter: "hue-rotate(292deg)", main: "#d4a017" }],
          moves: {
              // 弱攻撃: 本家は 2.5% / 2.5% / 7.0% の 3 連ジャブ (発生 4/3/5F / 総 24/27/33F)。
              jab: { damage: 2.5, startup: fighterFr(4), active: fighterFr(2), recovery: fighterFr(18), reach: 44, radius: 34 }, // 3連ジャブ (弱1 2.5% F4-5・総 24F、弱2 2.5% F3-4・総 27F、弱3 7.0% F5-8・総 33F)。連段は jabChain で実装 (S-M8)。
              // 強攻撃 (本家 UFD): 横強 11.0% (近) / 12F / 42F、ベリーアーマー F5-11 (engine 側)。
              // 上強 12.5% / 5F / 37F、下強 13.0% (クリーン) / 13F / 42F。下強の埋めは
              // engine の埋めがヘッドバット専用のため未再現。
              ftilt: { damage: 11, tip: 13, startup: fighterFr(12), active: fighterFr(2), recovery: fighterFr(28), baseKb: 415, growthKb: 3.73, angleDeg: 361, lift: 120, reach: 52, radius: 34 }, // 本家: 根元 11%・先端 13%・361°・BKB 64・KBG 76 → 比率法 415/3.73。判定 F12-13・総 42F (UFD。196C: 旧 active 3F/recovery 27F)
              utilt: { damage: 12.5, startup: fighterFr(5), active: fighterFr(9), recovery: fighterFr(23), baseKb: 250, growthKb: 2.9, lift: 230, reach: 34, radius: 40 }, // 判定 F5-6 (早) / F7-13 (遅)。総 37F (UFD。196C: 旧 active 4F/recovery 28F。遅い判定のダメージ減衰は未再現)
              // 下強は地上 8% + 埋め / 空中 13% で埋めなし (本家)。ダメージの切り替えと
              // 埋め・衝撃波はエンジン側 (fighterAttackDefOf / 汎用ヒット経路) で行う。def の 13% は空中版。
              dtilt: { damage: 13, startup: fighterFr(13), active: fighterFr(3), recovery: fighterFr(26), baseKb: 230, growthKb: 2.7, lift: 90, reach: 48, radius: 32 },
              // ダッシュ攻撃: 本家 15.0% (前半) / 7F / 60F、ベリーアーマー F7-28 (engine 側)。
              dash: { shieldBonus: 1, damage: 15, angleDeg: 45, baseKb: 486, growthKb: 3.92, shieldstunMult: 1.15, startup: fighterFr(7), active: fighterFr(19), recovery: fighterFr(34), lift: 150, reach: 52, radius: 38, hits: [{ damage: 15, startupF: 7, activeF: 8, angleDeg: 45, baseKb: 486, growthKb: 3.92, shieldstunMult: 1.15 }, { damage: 11, startupF: 15, activeF: 11, angleDeg: 45, baseKb: 480, growthKb: 2.70, shieldstunMult: 1.15 }] }, // 前半 15% F7-14 / 後半 11% F15-25 (S-M7。本家)。総 60F 維持。196Z3 5-3: 角度 45°/45°・BKB80/KBG61・BKB80/KBG55 → 比率法 486/3.92・480/2.70。シールドストゥン倍率 1.15 (Dragdown)
              // スマッシュ (本家 UFD): 前スマ 19.0% / 19F / 61F、上スマ 17.0% / 3.0% / 8.0% の
              // 3 段 (発生 6/19/22F / 総 71F)、下スマ 18.0% / 22F / 63F。
              fsmash: { damage: 19, baseKb: 380, growthKb: 4.5, reach: 58, radius: 40, startup: fighterFr(19), active: fighterFr(3), recovery: fighterFr(39) }, // 判定 F19-21・総 61F (UFD。196C: 旧 active 4F/recovery 38F)
              // 上スマ: 2段目 (3.0%) だけがメテオ (小)。段別 spike で再現。ベリーアーマー F6-19 (engine 側)。
              usmash: { damage: 28, baseKb: 360, lift: 280, startup: fighterFr(6), active: fighterFr(19), recovery: fighterFr(46), reach: 32, radius: 48, hits: [{ damage: 17.0, startupF: 6, activeF: 3 }, { damage: 3.0, startupF: 19, activeF: 3 }, { damage: 8.0, startupF: 22, activeF: 3 }] }, // §4: 2 段目 (F19, 3.0%) の spike を削除。SmashWiki「List of meteor smashes (SSBU)」にクルール上スマはなく、誤りの疑いが強いため (2026-11-18 確認)。
              dsmash: { shieldBonus: 10, damage: 18, baseKb: 350, startup: fighterFr(22), active: fighterFr(3), recovery: fighterFr(38), reach: 52, radius: 40 }, // 本体 F22-24・衝撃波 F25。総 63F (UFD。196C: 旧 active 4F/recovery 37F)
              // 空中攻撃 (本家フレームデータ準拠): 空Nは腹スピン 8F・10%、空前は王冠の薙ぎ払い 11F・13%、
              // 空後は後ろ蹴り 8F・13%、空上はアッパーカット 7F・12%、空下は踏みつけ 14F・14% メテオ。
              // メテオは本家でも空下のみだが、空後もメテオにするのはユーザーの要望
              // (engine 内ではリンク・ピカチュウの空下、DK の空前に次ぐ 5 件目)。
              nair: { damage: 12, startup: fighterFr(7), active: fighterFr(24), recovery: fighterFr(14), landingLagF: 9, autocancel: [[1, 3], [40, Infinity]] }, // 判定 F7-8 (早) / F9-30 (遅)。総 45F (UFD。196C: 旧 active 10F/recovery 28F。遅い判定のダメージ減衰は未再現)
              fair: { damage: 15.5, startup: fighterFr(11), active: fighterFr(7), recovery: fighterFr(36), landingLagF: 11, reach: 52, radius: 55, autocancel: [[1, 2], [40, Infinity]] }, // S-TH3: 埋め追撃のため判定を大きく。判定 F11 / F12-14 / F15-17。総 54F (UFD。196C: 旧 active 4F/recovery 39F)
              bair: { damage: 19, startup: fighterFr(18), active: fighterFr(3), recovery: fighterFr(28), landingLagF: 14, reach: 50, spike: true, autocancel: [[1, 4], [35, Infinity]] }, // 判定 F18-20・総 49F (UFD。196C: 旧 active 4F/recovery 27F)
              uair: { damage: 14, startup: fighterFr(7), active: fighterFr(13), recovery: fighterFr(51), landingLagF: 13, lift: 230, autocancel: [[1, 2], [70, Infinity]] }, // 判定 F7-13 (早) / F14-19 (遅)。総 71F (UFD。196C: 旧 active 5F/recovery 59F。遅い判定のダメージ減衰は未再現)
              dair: { damage: 12, startup: fighterFr(14), active: fighterFr(8), recovery: fighterFr(39), landingLagF: 14, spike: true, autocancel: [[1, 3], [40, Infinity]] }, // 判定 F14-15 (早) / F16-21 (遅)。総 61F (UFD。196C: 旧 active 4F/recovery 43F)
          },
          specials: {
              // 通常必殺: ブランダーバス (砲弾)。本家 (SmashWiki): 砲弾はまっすぐ飛んで
              // 徐々に減速し、13%・撃墜 130-150%。約 2 秒で消える。壁や相手に当たると
              // 落ちて、床に着くと消える (爆発はしない)。そのため projectile は専用の
              // "cannonball" (爆発なし・水平飛行) を使う。1 発制限は FIGHTER_PROJECTILE_CAPS
              // (cannonball: 1) で実装。B 押し続けで吸引 (エンジン側の vacuum)。
              // 角度 60°・BKB30/KBG70 → 比率法 228/3.96 (196Z3 2-2)。
              neutral: { name: "ブランダーバス", desc: "大砲の弾を放つ", behavior: "cannonball", damage: 13, baseKb: 228, growthKb: 3.96, lift: 120, angleDeg: 60, startup: fighterFr(25), active: fighterFr(4), recovery: fighterFr(36), reach: 34, radius: 26, projectile: "cannonball", projSpeed: 700, projGravity: 0 },
              // 横必殺: クラウナーラン (王冠ブーメラン)。本家 (SmashWiki / UFD): 往路 9%・
              // 復路 7%、投げたアイテムは 10.3%。王冠はブーメランのように戻り、受け取れ
              // なければ地面に落ちて誰でも拾えるアイテムになる。王冠が崖外に落ちるか
              // 地面で 12 秒経つとクルールの頭に新しい王冠が戻る。王冠がない間は横必殺は
              // 出せない (engine の crown 状態で管理)。projectile は専用の "crown"。
              side: { shieldBonus: -4.5, name: "クラウナーラン", desc: "王冠を投げると戻ってくる", behavior: "boomerang", damage: 9, baseKb: 250, growthKb: 2.8, lift: 110, startup: fighterFr(27), active: fighterFr(4), recovery: fighterFr(32), reach: 34, radius: 30, projectile: "crown", projSpeed: 660, projGravity: 0 },
              // 上必殺: プロペラパック。上昇系 (spinningKong と同じく判定中 vy=-430)。
              // ヒットは UFD 通り 11/26/41/56/71/86/101F の 7 段 (各 3.0%)、active は
              // fighterFr(95) で約 643px 上昇する。上昇速度 -430 は 2026-11-15 不満4点ラウンドの
              // 実測調整 (旧 -600 だと 2段ジャンプ併用で上ブラストを越えて自滅する)。
              // -430 だとフル復帰は全 9 ステージ生存し (余裕 49px)、2段ジャンプ併用の
              // 運搬で 0%・150% の被害者が上ブラストで死ぬ。地上のみの運搬は 150% でも
              // 足元 -386 までで死なないが、上げると復帰の自滅と両立しない (プローブ実測)。
              // 運搬で被害者をさらに高く上げるには吸引の位置制御の変更が必要 (別途)。
              up: { name: "プロペラパック", desc: "プロペラで大きく上昇する", behavior: "spinningKong", damage: 9, baseKb: 300, growthKb: 3.4, lift: 300, startup: fighterFr(11), active: fighterFr(95), recovery: fighterFr(26), landingLagF: 30, reach: 32, radius: 50, hits: [{ damage: 3.0, startupF: 11, activeF: 3 }, { damage: 3.0, startupF: 26, activeF: 3 }, { damage: 3.0, startupF: 41, activeF: 3 }, { damage: 3.0, startupF: 56, activeF: 3 }, { damage: 3.0, startupF: 71, activeF: 3 }, { damage: 3.0, startupF: 86, activeF: 3 }, { damage: 3.0, startupF: 101, activeF: 3 }] },
              // 下必殺: ガットチェック (MOVE_ASSIGN P1-2・UFD)。本家はカウンター (反射ではない):
              // 構え F5-28、反撃 1.5倍 (最低 12%・最大 50%)、無敵 F4-15、総 62F、相手を反転。
              // engine の counter 挙動 (マルスと同じ仕組み) で実装。反撃の KB は baseKb/growthKb (380/4.0)。
              down: { name: "ガットチェック", desc: "腹で受けて反撃するカウンター", behavior: "counter", damage: 12, baseKb: 380, growthKb: 4.0, lift: 140, startup: fighterFr(5), active: fighterFr(24), recovery: fighterFr(33), reach: 40, radius: 52, counterMult: 1.5 },
          },
      },
      steve: {
          id: "steve", name: "スティーブ", nameEn: "Steve", desc: "マイクラの冒険者。ツルハシとトロッコ、エリトラ。",
          // 本家数値 (SmashWiki / UFD): 体重 92、走行 1.53、歩行 0.97、空中速度 1.09、
          // 落下速度 1.55、重力 0.09、フルジャンプ 35.4。engine 換算は既存キャラと同じ式。
          weight: 92, walkSpeed: 0.725, runSpeed: 1.237, dashSpeed: 1.237, traction: 2200, airSpeed: 0.756, airAccel: 1049, dashFrames: 10, fallSpeed: 0.946, jumpVel: -529, doubleJumpVel: -617, shortJumpMult: 0.779, gravity: 0.805, jumps: 1,
          canWallJump: false,
          dodges: { spot: [20, 3, 17], rollFwd: [29, 4, 15], rollBack: [34, 5, 16], air: [54, 3, 30] },
          airDodgeDirTotals: { down: 75, diagDown: 82, side: 92, diagUp: 108, up: 121 },
          dodgeStale: { spot: 25, rollFwd: 35, rollBack: 41, air: 55 },
          w: 58, h: 78,
          grabReach: { stand: 298, dash: 118, pivot: 118 },
          // 床起き上がり攻撃 (Dragdown): 仰向け 7% F19-25・総 45F、うつ伏せ 7% F19-25・総 45F。
          getupAttack: { back: { damage: 7, startF: 19, endF: 25, totalF: 45 }, front: { damage: 7, startF: 19, endF: 25, totalF: 45 } },
          // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 21F・後転 22F、うつ伏せ 前転 19F・後転 24F。
          getupRollIntang: { back: { fwd: 21, back: 22 }, front: { fwd: 19, back: 24 } },
          colors: { main: "#3fa7d6", dark: "#2b6a8a", light: "#8ed0f0", accent: "#8b5a2b", skin: "#f0c08a" },
          // カラー8色 (196F。本家はスティーブ/アレックス/ゾンビ/エンダーマンの別人格4種×2色。モデル差し替えはできないため衣装色の近似。196E とは別レイヤー)。
          palettes: [{ name: "スティーブ", filter: "", main: "#3fa7d6" }, { name: "アレックス", filter: "hue-rotate(251deg)", main: "#7cb342" }, { name: "ゾンビ", filter: "hue-rotate(247deg)", main: "#4d7c0f" }, { name: "エンダーマン", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "赤", filter: "hue-rotate(163deg)", main: "#e52521" }, { name: "黄", filter: "hue-rotate(211deg)", main: "#ffd60a" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "紫", filter: "hue-rotate(63deg)", main: "#7c3aed" }],
          moves: {
              // 弱・横強・空N・空前・空後・上強・空上・ダッシュ・横スマは素材依存
              // (STEVE_SPEC §5。木・石・鉄・ダイヤ・素手・金の 6 列。エンジン側の
              // STEVE_TOOL_DAMAGE で切り替える。ここの値は §18 の回帰ガード用の代表値)。
              // 弱・横強・空Nの表は 138 で UFD 通りに訂正 ([3.4, 3.7, 4.0, 4.5, 2.7, 3.4]。
              // 旧 [2.7, 3.4, 3.7, 4.0, 2.72, 3.4] は木・石・鉄・ダイヤが 1 段弱かった)。
              jab: { damage: 3.4, startup: fighterFr(4), active: fighterFr(3), recovery: fighterFr(9), reach: 40, radius: 32 },
              ftilt: { damage: 3.4, startup: fighterFr(4), active: fighterFr(3), recovery: fighterFr(9), baseKb: 236, growthKb: 2.74, lift: 120, reach: 46, radius: 32 }, // 本家(木): 3.4%・BKB 20（対地）・KBG 134 → 比率法 236/2.74。対空は BKB 27・角度 45°。素材別ダメージは STEVE_TOOL_DAMAGE 参照
              utilt: { damage: 7.15, startup: fighterFr(6), active: fighterFr(4), recovery: fighterFr(6), baseKb: 230, growthKb: 2.7, lift: 220, reach: 32, radius: 36 },
              dtilt: { damage: 7.2, startup: fighterFr(12), active: fighterFr(28), recovery: fighterFr(12), baseKb: 210, growthKb: 2.5, lift: 80, reach: 42, radius: 30, hits: [{ damage: 0.8, startupF: 12, activeF: 3, indirect: true }, { damage: 6.4, startupF: 36, activeF: 4, indirect: true }] }, // 下強は間接・非飛び道具 (S-PR2b)。138: 最終段 F36-39 (本家は多段 F12-35 リヒット 6F 毎・最終 F36-39。リヒット構造はエンジン未対応のため単発のまま)。総 52F (UFD。196C: 旧 active 11F/recovery 29F)
              dash: { shieldBonus: 1, damage: 10.4, angleDeg: 50, baseKb: 427, growthKb: 3.09, startup: fighterFr(8), active: fighterFr(6), recovery: fighterFr(17), lift: 140, reach: 46, radius: 34, hits: [{ damage: 10.4, startupF: 8, activeF: 3, angleDeg: 50, baseKb: 427, growthKb: 3.09 }, { damage: 8.4, startupF: 11, activeF: 3, angleDeg: 50, baseKb: 408, growthKb: 2.28 }] }, // 前半/後半 (木 10.4/8.4%。素材別は STEVE_TOOL_DAMAGE[_LATE] で切替。S-M7)。196Z3 5-3: 角度 50°/50°・BKB68/KBG66・BKB66/KBG58 → 比率法 427/3.09・408/2.28
              fsmash: { damage: 16.5, baseKb: 360, growthKb: 4.3, reach: 60, radius: 36, startup: fighterFr(13), active: fighterFr(3), recovery: fighterFr(27) }, // CHAR_SIZES_GRABS §4-1/§6: 横スマ最遠端 19.1u (top基準)。リンク 62 とほぼ同長のため 60。判定 F13-15・総 43F (UFD。196C: 旧 active 4F/recovery 26F)
              usmash: { damage: 15.4, baseKb: 350, lift: 270, startup: fighterFr(8), active: fighterFr(43), recovery: fighterFr(25), hits: [{ damage: 1.0, startupF: 8, activeF: 3, indirect: true, fixedKb: 90, angleDeg: 105, vyMult: 1, lift: 0, carry: true }, { damage: 0.4, startupF: 14, activeF: 3, indirect: true, fixedKb: 60, angleDeg: 113, vyMult: 1, lift: 0, carry: true }, { shieldBonus: 1, damage: 14.0, startupF: 49, activeF: 2, indirect: true }] }, // 全段間接 (S-PR2: パリィ時 +2F)。138: 最終段 F49-50 (本家はマグマ F8-48 リヒット・最終 F49-50。リヒット構造はエンジン未対応のため単発のまま)。196Z3 3-1: 初段・マグマ段に固定 KB (本家 FKB 90/60) + carry (リンク上スマ方式) を入れ、相手をその場に留めて〆まで届かせる (旧は初段が吹っ飛ばし実質 1% だった)。総 76F (UFD。196C: 旧 active 15F/recovery 53F)
              dsmash: { damage: 14.6, baseKb: 340, startup: fighterFr(8), active: fighterFr(10), recovery: fighterFr(33), backDamage: 14, backFrame: 30, hits: [{ damage: 0.6, startupF: 8, activeF: 4, indirect: true }, { damage: 14.0, startupF: 12, activeF: 6, indirect: true }, { damage: 0.6, startupF: 26, activeF: 4, indirect: true, hitDir: "back" }, { damage: 14.0, startupF: 30, activeF: 6, indirect: true, hitDir: "back" }] }, // 下スマは間接・非飛び道具 (S-PR2b)。前: 多段 F8-11・最終 F12-17。後ろ: 多段 F26-29・最終 F30-35 (196Z3 3-2: hitDir "back" の段を追加。旧は後ろ側 0% だった。backDamage/backFrame は単発 dsmash 用で多段では読まれないため残置)。総 51F (UFD。196C: 旧 active 9F/recovery 34F・最終段 F14-16)
              // 空中攻撃: ツルハシの振り回し。空下は下向きの振り (メテオではない)。
              nair: { damage: 3.4, startup: fighterFr(4), active: fighterFr(3), recovery: fighterFr(10), landingLagF: 11 }, // 判定 F4-6・総 17F (UFD。196C: 旧 active 8F/recovery 5F)
              // 空前: 遅い判定 (10-11F) がメテオ 270°。エンジンに判定窓の仕組みが
              // ないため全判定に spike (近似)。
              fair: { damage: 10.5, startup: fighterFr(8), active: fighterFr(5), recovery: fighterFr(18), landingLagF: 12, autocancel: [[1, 2], [20, Infinity]], reach: 48, spike: true }, // AC 1-2/20+ (S-M12。本家)。判定 F8-9 (弱) / F10-12 (強メテオ)。総 31F / 着地隙 12F (UFD。196C: 旧 active 4F/recovery 19F)
              bair: { damage: 11.5, startup: fighterFr(12), active: fighterFr(5), recovery: fighterFr(30), landingLagF: 12, autocancel: [[1, 4], [22, Infinity]], reach: 52 }, // CHAR_SIZES_GRABS §4-2: 後空ツルハシ 9.8u は前空 9.0u より長い。判定 F12-13 (早) / F14-16 (遅)。AC 1-4/22+。総 47F / 着地隙 12F (UFD。196C: 旧 active 4F/recovery 31F)
              uair: { damage: 7.15, startup: fighterFr(4), active: fighterFr(5), recovery: fighterFr(4), landingLagF: 10, lift: 220 },
              // 空下: 本家 18.0% / 20F / 59F / 18F。金床 (鉄 1 を消費。鉄がないと 19F の失敗モーション)。
              // 着地した瞬間 (F1) に着地判定が出る (本家 §5)。着地判定は金床の胴体 10.0% とする。近似値（未確認）。
              // F25 から金床を飛び降りられる (ジャンプで技を中断する。エンジン側で実装)。
              dair: { shieldBonus: 2, damage: 18, startup: fighterFr(20), active: fighterFr(4), recovery: fighterFr(35), landingLagF: 18, landingHit: { damage: 10, radius: 60 }, indirect: true }, // 空下は間接・非飛び道具 (S-PR2b)。着地判定の分類は未確認のため本体のみ
          },
          specials: {
              // 通常必殺: 採掘・クラフト・ブロック (本家 §4)。地上で掘る・作業台の近くで作る・空中で置く。
              // 攻撃判定はない (behavior "mine" はエンジン側で近接ヒットから外す)。所要時間は
              // 地形 × ツールで変わるため、ここの総F (8+2+35=45F) は中立地形・木ツールの代表値
              // (UFD: 総 45F。旧 14F は大幅に速すぎた。ダイヤ 56F は素材別に要検討)。
              neutral: { name: "採掘", desc: "地形を掘って素材を集める。作業台の近くではクラフト、空中ではブロックを置く", behavior: "mine", damage: 0, baseKb: 260, growthKb: 2.5, lift: 100, startup: fighterFr(8), active: fighterFr(2), recovery: fighterFr(35), reach: 52, radius: 40 },
              // 横必殺: トロッコ (本家 §1)。乗って走る独立エンティティ。鉄 1 で出す。
              // damage 15.6%・発生 18F は §18 の回帰ガード用 (実際のダメージは速度依存でエンジン側で計算する)。
              side: { name: "トロッコ", desc: "トロッコに乗って走る。レールの上を高速で進み、ぶつかった相手をふっとばす", behavior: "minecart", damage: 15.6, baseKb: 280, growthKb: 3.2, lift: 140, startup: fighterFr(18), active: fighterFr(16), recovery: fighterFr(24), reach: 40, radius: 42 },
              // 上必殺: エリトラ (本家 §2)。ロケットで加速して滑空する。方向は始動時に固定する。
              // 多段ヒットは空中版: 前半 5.0% (F23-32)、後半 3.0% (F33-39)。着地隙 19F (地上版)。
              up: { name: "エリトラ", desc: "ロケットで加速してエリトラで滑空する。方向は始動時に決まる", behavior: "elytra", damage: 5.0, baseKb: 300, growthKb: 3.4, lift: 300, startup: fighterFr(23), active: fighterFr(17), recovery: fighterFr(26), landingLagF: 19, reach: 32, radius: 48, hits: [{ damage: 5.0, startupF: 23, activeF: 10 }, { damage: 3.0, startupF: 33, activeF: 7 }] },
              // 下必殺: TNT (本家 §3)。素材 50 ポイント分で設置する。感圧板・攻撃・時間経過で爆発する。
              // damage 28% は感圧板での起爆の近距離ダメージ (時間経過・攻撃での起爆は 20%)。
              down: { name: "TNT", desc: "TNT を設置する。感圧板・攻撃・時間経過で爆発し、自分にも当たる", behavior: "tnt", damage: 28, baseKb: 300, growthKb: 3.4, lift: 200, startup: fighterFr(18), active: fighterFr(1), recovery: fighterFr(7), reach: 50, radius: 44 }, // 196M: 発生 18F・総 26F (Smashboards 暫定フレームデータ: "TNT block begin to exist on f18", "shield as of f26"。旧 22F/総 24F は出典なし)。空中版は真下に置き (fighterPlaceSteveTnt で分離済み)、設置まで滞空する
          },
      },
      kazuya: {
          id: "kazuya", name: "カズヤ", nameEn: "Kazuya", desc: "鉄拳の格闘家。100%以上でレイジが発動する。",
          // 本家数値 (SmashWiki / UFD): 体重 113、走行 1.55、歩行 0.66、空中速度 0.89、
          // 落下速度 1.7、重力 0.108、フルジャンプ 18 (全キャラ最低) / 二段 49 (全キャラ最高)。
          // engine 換算は既存キャラと同じ式 (速度 ×0.85、ジャンプは v^2/(2・2600・重力) で単位換算)。
          weight: 113, walkSpeed: 0.563, runSpeed: 1.32, dashSpeed: 1.34, traction: 2300, airSpeed: 0.783, dashFrames: 10, fallSpeed: 1.133, jumpVel: -691, doubleJumpVel: -1140, shortJumpMult: 0.816, gravity: 1.26, jumps: 1,
          // ジャンプスクワット 7F (UFD。カズヤだけ全キャラ中最遅) / ヒットラグ 0.4 倍 (本家 §1)。
          jumpSquatF: 7, hitlagMult: 0.4,
          canWallJump: false,
          dodges: { spot: [20, 3, 17], rollFwd: [29, 4, 15], rollBack: [34, 5, 16], air: [47, 3, 30] },
          airDodgeDirTotals: { down: 64, diagDown: 72, side: 78, diagUp: 90, up: 100 },
          dodgeStale: { spot: 26, rollFwd: 35, rollBack: 41, air: 52 },
          w: 67, h: 86,
          grabReach: { stand: 142, dash: 133, pivot: 147 },
          // 床起き上がり攻撃 (Dragdown): 仰向け 7% F19-25・総 45F、うつ伏せ 7% F19-25・総 45F。
          getupAttack: { back: { damage: 7, startF: 19, endF: 25, totalF: 45 }, front: { damage: 7, startF: 19, endF: 25, totalF: 45 } },
          // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 21F・後転 22F、うつ伏せ 前転 19F・後転 24F。
          getupRollIntang: { back: { fwd: 21, back: 22 }, front: { fwd: 19, back: 24 } },
          // 弱の連段 (S-M8。UFD §2c): 10連フラッシュパンチ。全段のダメージ・発生・総Fは UFD 通り。
          // 10段目はガード不能 (K-NEW-6。UFD「Unblockable」。エンジンの unblockable 経由)。
          // 各段の chainFromF は UFD の移行フレーム。
          // 11段目は遅延フラッシュパンチコンボの〆 (K-NEW-5。UFD: A,A,遅らせ,A・9.0%・
          // 発生 7F・総 36F。弱2段目の F10 以降の A 押しで分岐する。風圧 F2-6 はエンジン側)。
          jabChain: { stages: [
                  // 弱のヒットストゥン補正 (S-HM1。本家 Hitstun 表。地上版の値。1段 8F・2段 11F・
                  // 5段 9F・6段 4F・7段 9F・8段 6F。3-4段・9-10段は表に値なし)。
                  { damage: 3.0, startupF: 6, activeF: 2, recoveryF: 14, chainFromF: 9, hitstunMod: 8 },
                  { damage: 3.0, startupF: 7, activeF: 2, recoveryF: 17, chainFromF: 9, hitstunMod: 11 },
                  { damage: 2.0, startupF: 7, activeF: 1, recoveryF: 22, chainFromF: 8 },
                  { damage: 3.0, startupF: 11, activeF: 2, recoveryF: 26, chainFromF: 12 },
                  { damage: 3.0, startupF: 12, activeF: 1, recoveryF: 26, chainFromF: 14, hitstunMod: 9 },
                  { damage: 4.0, startupF: 24, activeF: 2, recoveryF: 26, chainFromF: 24, hitstunMod: 4 },
                  { damage: 1.5, startupF: 14, activeF: 1, recoveryF: 27, chainFromF: 16, hitstunMod: 9 },
                  { damage: 1.5, startupF: 18, activeF: 1, recoveryF: 27, chainFromF: 18, hitstunMod: 6 },
                  { damage: 5.0, startupF: 16, activeF: 1, recoveryF: 31, chainFromF: 17 },
                  { damage: 12.0, startupF: 29, activeF: 1, recoveryF: 40, unblockable: true },
                  { damage: 9.0, startupF: 7, activeF: 2, recoveryF: 27, angleDeg: 361 },
              ] },
          colors: { main: "#5c2d91", dark: "#3a1c5c", light: "#9b7ed9", accent: "#e52521", skin: "#e8c39e" },
          // カラー8色 (196F)。
          palettes: [{ name: "紫", filter: "", main: "#5c2d91" }, { name: "赤", filter: "hue-rotate(93deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(313deg)", main: "#2563eb" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "緑", filter: "hue-rotate(223deg)", main: "#2f9e44" }, { name: "金", filter: "hue-rotate(135deg)", main: "#d4a017" }, { name: "ピンク", filter: "hue-rotate(73deg)", main: "#ff8fb3" }],
          moves: {
              jab: { damage: 3, startup: fighterFr(6), active: fighterFr(2), recovery: fighterFr(14), baseKb: 170, growthKb: 0.19, angleDeg: 361, reach: 40, radius: 32 }, // 本家は10連ジャブ (1段目 3.0%/6F/22F・BKB 30/KBG 10/角度 361°→比率法 170/0.19)。連段は jabChain で実装 (S-M8)。196Z3 追加1
              // 強攻撃: 鬼蹴り。脚無敵はエンジンに部分無敵がないため未実装。
              ftilt: { shieldBonus: 2, damage: 14.5, startup: fighterFr(12), active: fighterFr(5), recovery: fighterFr(23), baseKb: 266, growthKb: 4.43, angleDeg: 20, lift: 120, reach: 46, radius: 32 }, // 本家: 14.5%・BKB 37・KBG 71・角度 20°。判定 F12-16・総 40F (UFD。196C: 旧 active 3F/recovery 25F)
              utilt: { shieldBonus: 1, damage: 6, startup: fighterFr(9), active: fighterFr(4), recovery: fighterFr(16), baseKb: 384, growthKb: 0.15, angleDeg: 88, lift: 220, reach: 32, radius: 36, hits: [{ damage: 6.0, startupF: 9, activeF: 2, hitstunMod: 1, angleDeg: 88, baseKb: 384, growthKb: 0.15 }, { damage: 10.0, startupF: 14, activeF: 3, requiresPress: true, pressStage: 1, angleDeg: 81, baseKb: 498, growthKb: 3.08 }] }, // 本家は2段 (1段目 6.0% F9-10・総 29F / 2段目 10.0% F14-16・総 52F。UFD)。2段目は再押しで出る。1段目 BKB 71/KBG 5/角度 88°→比率法 384/0.15、2段目 BKB 81/KBG 68/角度 81°→498/3.08 (Dragdown 2026-11-18。196Z3 追加1)。1段目のヒットストゥン補正 +1 (地上。空中 +3 は表現なし)。
              // 斜め上強 ラウンドハウス→トリプルスピンキックス (UFD): 6.0/3.0/3.0/10.5%、
              // F14-16/30-31/50-51/68-70、総 42/64/81/101、角度 0/65/75/53° (地上)。
              // 1-3段目は固定KB 60/40/40・ヒットストゥン補正 +10。4段目は BKB 83/KBG 86
              // → 比率法 526/4.06。UFD と Dragdown の 1F 差 (3段目 49/50、4段目 67/68、
              // 総 100/101) は Dragdown 値を採用 (要確認)。2-4段目は再押しで出る。
              // reach 60 / radius 40 は 3・4段目の接続のための調整 (旧 46/34 では
              // 1・2段目で相手が前に滑り、3段目 F50 で判定円の縁を 4px はみ出して
              // 届かなかった。4段目 F68 ではさらに前に出るため 60/40 まで伸ばした。
              // リーチ・半径はエンジン近似値のため接続に合わせて調整)。
              uftilt: { damage: 10.5, startup: fighterFr(14), active: fighterFr(56), recovery: fighterFr(30), baseKb: 526, growthKb: 4.06, angleDeg: 53, lift: 120, reach: 60, radius: 40, hits: [
                      { damage: 6.0, startupF: 14, activeF: 3, fixedKb: 60, angleDeg: 0, hitstunMod: 10 },
                      { damage: 3.0, startupF: 30, activeF: 2, fixedKb: 40, angleDeg: 65, hitstunMod: 10, requiresPress: true, pressStage: 1 },
                      { damage: 3.0, startupF: 49, activeF: 2, fixedKb: 40, angleDeg: 75, hitstunMod: 10, requiresPress: true, pressStage: 2 },
                      { shieldBonus: 2, damage: 10.5, startupF: 67, activeF: 3, baseKb: 526, growthKb: 4.06, angleDeg: 53, requiresPress: true, pressStage: 3 },
                  ] },
              // しゃがみジャブ (UFD): 5.0%、F7-9、総 26F、角度 77°、BKB 40/KBG 12
              // → 比率法 225/0.32。ヒットストゥン補正 +22 (地上。空中 +16 は表現なし)。
              // KBG の 2 値目「12/10」の意味は要確認。F16 から再押し可 (バッファで連打)。
              // ダウン中のみ当たる別判定 (60 FKB/270°) は未実装。
              crouchJab: { shieldBonus: 2, damage: 5, startup: fighterFr(7), active: fighterFr(2), recovery: fighterFr(17), baseKb: 225, growthKb: 0.32, angleDeg: 77, lift: 100, reach: 40, radius: 30, hitstunMod: 22 },
              // しゃがみスピンキック (UFD「しゃがみ下後ろ」): 11.0%、F11-16、総 35F、
              // 角度 55°、BKB 78/KBG 10 → 比率法 427/0.49。
              crouchSpinKick: { shieldBonus: 2, damage: 11, startup: fighterFr(11), active: fighterFr(6), recovery: fighterFr(18), baseKb: 427, growthKb: 0.49, angleDeg: 55, lift: 100, reach: 44, radius: 32 },
              // トゥームストーンクラッシャー (UFD「しゃがみ下前」): 16.5%、F14-16、総 50F、
              // 角度 48°、BKB 70/KBG 64 → 比率法 436/4.48。ヒットストゥン補正 +11。
              // 前進する (moveScale 0.2 は横強と同じ値で置く。推測)。
              crouchDftilt: { shieldBonus: 4, damage: 16.5, startup: fighterFr(14), active: fighterFr(3), recovery: fighterFr(33), baseKb: 436, growthKb: 4.48, angleDeg: 48, lift: 140, reach: 48, radius: 34, hitstunMod: 11, moveScale: 0.2 },
              dtilt: { shieldBonus: 4, damage: 15, startup: fighterFr(16), active: fighterFr(3), recovery: fighterFr(26), baseKb: 468, growthKb: 0.96, angleDeg: 85, lift: 80, reach: 42, radius: 30, hitstunMod: 17 }, // 本家: 15.0%・BKB 85/KBG 15/角度 85°→比率法 468/0.96 (Dragdown 2026-11-18。196Z3 追加1)。下強のヒットストゥン補正 +17F (S-HM1。本家 Hitstun 表)
              dash: { shieldBonus: 1, damage: 14, angleDeg: 44, baseKb: 402, growthKb: 3.44, startup: fighterFr(15), active: fighterFr(5), recovery: fighterFr(27), lift: 140, reach: 46, radius: 34, hits: [{ damage: 14, startupF: 15, activeF: 2, angleDeg: 44, baseKb: 402, growthKb: 3.44 }, { damage: 16, startupF: 17, activeF: 3, angleDeg: 44, baseKb: 396, growthKb: 4.21 }] }, // 近 14% F15-16 / 遠 16% F17-19 (S-M7。本家。旧 active F15-20 は 1F 長い)。総 47F 維持。196Z3 5-3: 角度 44°・BKB65/KBG57・BKB65/KBG62 → 比率法 402/3.44・396/4.21 (近/遠の距離分割は 2 段 def では表現不可のため段で近似)
              fsmash: { shieldBonus: 5, damage: 23, tip: 26, baseKb: 328, growthKb: 5.95, angleDeg: 361, reach: 54, radius: 36, startup: fighterFr(25), active: fighterFr(2), recovery: fighterFr(40) }, // 本家は近 23.0% / 遠 26.0% (K-NEW-14。tip 機構で遠距離を 26% に。遠の KB は BKB 50/KBG 73→337/7.72 だが tip 機構に段別 KB がないため近の値で近似)。判定 F25-26・総 67F (UFD。196C: 旧 active 4F/recovery 38F)。弱 BKB 50/KBG 63/角度 361°→比率法 328/5.95 (Dragdown 2026-11-18。196Z3 追加1)。10%アーマー F7-24 は engine 側。
              usmash: { shieldBonus: 3, damage: 19, damageFalloff: [{ damage: 15, fromF: 15 }], baseKb: 407, growthKb: 4.92, angleDeg: 90, lift: 270, startup: fighterFr(12), active: fighterFr(5), recovery: fighterFr(30) }, // 本家は前半 19.0% / 後半 15.0% (K-NEW-14。判定 F12-16 のうち F15-16 を後半 15% に。区切りは UFD に記載なしのため近似)。前半 BKB 65/KBG 62/角度 90°→比率法 407/4.92 (Dragdown 2026-11-18。196Z3 追加1)。6%アーマー F7-11 は engine 側。
              dsmash: { shieldBonus: 15, damage: 17, damageFalloff: [{ damage: 15, fromF: 18 }, { damage: 13, fromF: 19 }], baseKb: 544, growthKb: 0.72, startup: fighterFr(17), active: fighterFr(3), recovery: fighterFr(26), spike: true }, // §4: 本家は常時メテオで全スマッシュ中最強のメテオ。判定 F17-19・総 46F (UFD。196C: 旧 active 4F/recovery 25F)。地上 BKB 100/KBG 10/角度 277°(メテオ)→比率法 544/0.72 (Dragdown 2026-11-18。196Z3 追加1。角度は spike:true が処理するため angleDeg は付けない)。本家は 17.0/15.0/13.0/11.0% (部位別。K-NEW-14: 時間減衰で F17=17%・F18=15%・F19=13% に近似。11% は空中・腕の部位別のため時間だけでは表現不可)。6%アーマー F7-15 は engine 側。
              // 空中攻撃: 蹴り中心。空N 前半はメテオ 270°。
              // 空N: 前半のクリーンヒット (本家 6-10F) がメテオ 270°。エンジンに
              // クリーンヒット窓の仕組みがないため全判定窓に spike を載せる (近似)。
              nair: { damage: 11, damageFalloff: [{ damage: 9, fromF: 10 }, { damage: 8, fromF: 13 }, { damage: 6, fromF: 15 }], startup: fighterFr(8), active: fighterFr(9), recovery: fighterFr(11), landingLagF: 7, baseKb: 441, growthKb: 3.44, spike: true, autocancel: [[25, Infinity]] }, // 本家は 11.0/9.0/8.0/6.0% (早→遅。K-NEW-15: 判定 F8-16 のうち F8-9=11%・F10-12=9%・F13-14=8%・F15-16=6% に。区切りは UFD に記載なしのため近似)。判定 F8-9 (クリーン) / F10-16 (遅い)。総 28F・AC 25+ (UFD。196C: 旧 active 8F/recovery 12F)。拳 (地上) BKB 70/KBG 70/角度 285°(メテオ)→比率法 441/3.44 (Dragdown 2026-11-18。196Z3 追加1。角度は spike:true が処理するため angleDeg は付けない)
              fair: { damage: 13, damageFalloff: [{ damage: 10, fromF: 10 }], startup: fighterFr(8), active: fighterFr(7), recovery: fighterFr(15), landingLagF: 10, baseKb: 286, growthKb: 3.62, angleDeg: 45, reach: 50, autocancel: [[25, Infinity]] }, // 本家は前半 13.0% / 後半 10.0% (K-NEW-15: 判定 F8-14 のうち F8-9=13%・F10-14=10%)。判定 F8-9 (早) / F10-14 (遅)。総 30F・AC 25+ (UFD。196C: 旧 active 4F/recovery 18F)。前半 BKB 42/KBG 64/角度 45°→比率法 286/3.62 (Dragdown 2026-11-18。196Z3 追加1)
              bair: { shieldBonus: 4, damage: 16, damageFalloff: [{ damage: 14, fromF: 14 }, { damage: 10, fromF: 16 }], startup: fighterFr(11), active: fighterFr(8), recovery: fighterFr(26), landingLagF: 10, baseKb: 285, growthKb: 5.03, angleDeg: 40, reach: 50, autocancel: [[1, 4], [35, Infinity]] }, // 本家は強 16.0% / 弱 14.0% / 遅い 10.0% (K-NEW-15: 判定 F11-18 のうち F11-13=16%・F14-15=14%・F16-18=10% に。区切りは UFD に記載なしのため近似)。判定 F11-13 (早) / F14-18 (遅)。総 45F・AC 1-4/35+ (UFD。196C: 旧 active 4F/recovery 30F)。BKB 40/KBG 74/角度 40°→比率法 285/5.03 (Dragdown 2026-11-18。196Z3 追加1)
              uair: { damage: 12, damageFalloff: [{ damage: 9, fromF: 7 }], startup: fighterFr(4), active: fighterFr(6), recovery: fighterFr(23), landingLagF: 8, baseKb: 417, growthKb: 3.86, angleDeg: 77, lift: 220, autocancel: [[30, Infinity]] }, // 本家は 12.0% (遅い 9.0%。K-NEW-15: 判定 F4-9 のうち F4-6=12%・F7-9=9%)。判定 F4-6 (早) / F7-9 (遅)。総 33F・AC 30+ (UFD。196C: 旧 active 5F/recovery 24F)。早い段 (地上) BKB 65/KBG 73/角度 77°→比率法 417/3.86 (Dragdown 2026-11-18。196Z3 追加1)
              dair: { damage: 21, startup: fighterFr(17), active: fighterFr(23), recovery: fighterFr(17), landingLagF: 35, autocancel: [[50, Infinity]], hits: [{ damage: 6.0, startupF: 17, activeF: 2, fixedKb: 80, angleDeg: 300 }, { damage: 15.0, startupF: 19, activeF: 21, baseKb: 432, growthKb: 3.85, angleDeg: 48 }], landingHit: { damage: 10.0, radius: 60, baseKb: 339, growthKb: 3.40, angleDeg: 50 } }, // 本家は初段 6.0% (F17-18) / 2段目 15.0% (F19-39) / 着地 10.0%。総 57F・AC 50+ (UFD。196C: 旧 active 5F/recovery 35F・2段目 activeF 3)。初段 空中 FKB 80/角度 300° (地上は FKB 55/70°)、落下段 BKB 70/KBG 60/角度 48°→432/3.85、着地 BKB 50/KBG 75/角度 50°→339/3.40 (Dragdown 2026-11-18。196Z3 追加1)
          },
          specials: {
              // 通常必殺: デビルブラスター (単発レーザー飛び道具。フォックスのブラスターとは別経路)。
              neutral: { name: "デビルブラスター", desc: "デビルアイからレーザーを放つ", behavior: "devilBlaster", damage: 11, baseKb: 461, growthKb: 1.72, angleDeg: 60, lift: 100, startup: fighterFr(27), active: fighterFr(3), recovery: fighterFr(52), reach: 34, radius: 24, projectile: "blaster", projSpeed: 1100, projGravity: 0 }, // 本家は地上 11.0/12.0/10.0% (通常/上/下)・空中 10.0%、単発、総 82F (地上) / 67F (空中)。3方向はエンジン未対応。196Y: フォックスの 3 連ブラスター流用をやめ、専用 behavior (単発・地上 11% / 空中 10%・ひるみあり) に分離。弾の kind は描画のため "blaster" のまま。BKB 80/KBG 35/角度 60°→比率法 461/1.72 (Dragdown 2026-11-18。196Z3 追加1)
              // 横必殺: デビルフィスト (S-M10。本家)。旧「地獄門」は横Bではなくコマンドつかみ
              // (↘↓↘ + つかみ) のワザで、横Bボタンに割り当てるのは誤り。地獄門はコマンド入力
              // (engine の ↘↓↘ + つかみ) で出す。デビルフィストは発生 16F・総 66F (地上) /
              // 68F (空中)、無敵 F6-9、近 11% F16 / 遠 6% F17-22。カズヤはこの技で
              // ヒットラグを受けない (シールドラグは受ける。noAttackerHitlag)。
              side: { name: "デビルフィスト", desc: "無敵で突き出すパンチ", behavior: "devilFist", damage: 11, baseKb: 475, growthKb: 2.45, angleDeg: 60, lift: 140, startup: fighterFr(16), active: fighterFr(7), recovery: fighterFr(43), reach: 44, radius: 36, hits: [{ damage: 11, startupF: 16, activeF: 1, baseKb: 475, growthKb: 2.45, angleDeg: 60 }, { damage: 6, startupF: 17, activeF: 6, baseKb: 393, growthKb: 2.27, angleDeg: 100 }], noAttackerHitlag: true }, // 強 11% BKB 80/KBG 50/角度 60°→475/2.45、弱 6% (地上) BKB 60/KBG 75/角度 100°→393/2.27 (Dragdown 2026-11-18。196Z3 追加1)
              // 上必殺: デビルウィングス (天上天下。上昇しながら多段ヒットし、頂点で 18% の〆。発生 12F・総 66F は本家と同じ)。
              up: { name: "デビルウィングス", desc: "上昇アッパーと頂点の〆", behavior: "devilWings", damage: 18, baseKb: 505, growthKb: 4.00, angleDeg: 76, lift: 300, startup: fighterFr(12), active: fighterFr(18), recovery: fighterFr(36), landingLagF: 24, reach: 30, radius: 46 }, // 〆 18% BKB 85/KBG 53/角度 76°→比率法 505/4.00 (Dragdown 2026-11-18。196Z3 追加1)
              // 下必殺: ヘヴンズドア (コマンドつかみ)。掴んで運び、頂点から叩きつける。投げ 17%。
              // 「風神ステップ」は本家ではクロウチダッシュ (→↓↘) の名前 (コマンド入力で出す)。
              down: { name: "ヘヴンズドア", desc: "掴んで運び、頂点から叩きつける", behavior: "heavensDoor", damage: 17, baseKb: 504, growthKb: 5.74, angleDeg: 361, lift: 200, startup: fighterFr(14), active: fighterFr(10), recovery: fighterFr(25), reach: 44, radius: 38 }, // 投げ 17% BKB 80/KBG 80/角度 361°→比率法 504/5.74 (Dragdown 2026-11-18。196Z3 追加1。投げの速度は engine の throwHit が def の KB から計算する)
          },
      },
      bowser: {
          id: "bowser", name: "クッパ", nameEn: "Bowser", desc: "最重量級の大魔王。甲羅の回転上昇とクッパボムの衝撃波を持つ。",
          // 本家数値 (SmashWiki / UFD): 体重 135 (クルールと並び最重)、走行 1.971、歩行 0.901、
          // 空中速度 1.155、落下速度 1.77、重力 0.125、フルジャンプ 33。engine 換算は既存キャラと同じ式。
          weight: 135, walkSpeed: 0.77, runSpeed: 1.68, dashSpeed: 1.92, traction: 2600, airSpeed: 1.009, airAccel: 1049, dashFrames: 13, fallSpeed: 1.179, jumpVel: -999, doubleJumpVel: -993, gravity: 1.437, jumps: 1,
          canWallJump: false,
          // 回避 (本家 UFD 準拠)。
          dodges: { spot: [23, 3, 18], rollFwd: [32, 4, 16], rollBack: [37, 5, 17], air: [46, 4, 32] },
          airDodgeDirTotals: { down: 63, diagDown: 67, side: 75, diagUp: 88, up: 95 },
          dodgeStale: { spot: 29, rollFwd: 38, rollBack: 43, air: 51 },
          w: 84, h: 112,
          grabReach: { stand: 187, dash: 200, pivot: 261 },
          // 床起き上がり攻撃 (Dragdown): 仰向け 7% F19-23・総 45F、うつ伏せ 7% F19-23・総 45F。
          getupAttack: { back: { damage: 7, startF: 19, endF: 23, totalF: 45 }, front: { damage: 7, startF: 19, endF: 23, totalF: 45 } },
          // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 19F・後転 27F、うつ伏せ 前転 27F・後転 19F。
          getupRollIntang: { back: { fwd: 19, back: 27 }, front: { fwd: 27, back: 19 } },
          // 弱の連段 (S-M8。UFD): 弱1 4.0% F7-8・総 25F (F10 から弱2へ。腕無敵 F7-8)、弱2 7.0% F9-11・総 25F (腕無敵 F9-11)。
          // 腕無敵はエンジンに表現なし (制限事項)。弱2は KB 換算ズレ (C-B13。比率 2.88 → baseKb 371)。
          jabChain: { stages: [{ damage: 4.0, startupF: 7, activeF: 2, recoveryF: 16, chainFromF: 10 }, { damage: 7.0, startupF: 9, activeF: 3, recoveryF: 13, baseKb: 371 }] },
          colors: { main: "#d9822b", dark: "#8a5a1a", light: "#f5c04e", accent: "#2f9e44", skin: "#f2c14e" },
          // カラー8色 (196F。SmashWiki 準拠: 緑(通常)/赤(トゲゾー)/青(初代)/黒/白(モートン)/茶/黄/橙(ギガクッパ風)。xcord の既定 main は甲羅の橙のため [0] は橙)。
          palettes: [{ name: "オレンジ", filter: "", main: "#d9822b" }, { name: "緑", filter: "hue-rotate(82deg)", main: "#4da53f" }, { name: "赤", filter: "hue-rotate(331deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(191deg)", main: "#2563eb" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "茶", filter: "hue-rotate(358deg)", main: "#8d5524" }, { name: "黄", filter: "hue-rotate(20deg)", main: "#ffd60a" }],
          moves: {
              jab: { damage: 4, startup: fighterFr(7), active: fighterFr(2), recovery: fighterFr(16), reach: 44, radius: 34 }, // 本家は2連 (1段目 4.0%/7F/25F、2段目 7.0%/9F)。連段は jabChain で実装 (S-M8)。
              // 強攻撃: 爪の薙ぎ払い。発生は遅いが威力は最大級。
              ftilt: { damage: 13, startup: fighterFr(10), active: fighterFr(5), recovery: fighterFr(22), baseKb: 320, growthKb: 4.75, angleDeg: 361, lift: 120, reach: 52, radius: 36 }, // 本家: 13%・361°・BKB 45・KBG 83。KB 換算 (C-B13。比率 7.38 → 320/4.75)。タフガイ 4% F7-9 は engine 側 (窓は startupF 基準の近似)。判定 F10-14・総 37F (UFD)。
              utilt: { damage: 11, startup: fighterFr(11), active: fighterFr(6), recovery: fighterFr(23), baseKb: 387, growthKb: 4.81, angleDeg: 100, lift: 230, reach: 36, radius: 40 }, // 本家: 11%・100°。KB 換算 (C-B13。比率 3.60 → 387/4.81)。タフガイ 4% F8-10 は engine 側。判定 F11-16・総 40F (UFD)。
              dtilt: { damage: 15, startup: fighterFr(10), active: fighterFr(8), recovery: fighterFr(27), baseKb: 240, growthKb: 2.8, lift: 90, reach: 48, radius: 32, hits: [{ damage: 7.0, startupF: 10, activeF: 3, fixedKb: 50 }, { damage: 8.0, startupF: 15, activeF: 3 }] }, // 本家は 7.0%/8.0% の2段。第1ヒットは固定KB 50 (C-B13。本家 50/30 FKB の代表値)。第1ヒットの内側角度 361/130° は段別角度なしのため未反映 (C-B14)。タフガイ 4% F7-9 は engine 側。
              dash: { shieldBonus: 1, damage: 12, startup: fighterFr(11), active: fighterFr(10), recovery: fighterFr(34), baseKb: 621, growthKb: 1.87, angleDeg: 80, lift: 150, reach: 52, radius: 38, hits: [{ damage: 12, startupF: 11, activeF: 4 }, { damage: 10, startupF: 15, activeF: 6, baseKb: 451, growthKb: 1.87 }] }, // 前半 12% F11-14 / 後半 10% F15-20 (S-M7。本家)。KB 換算 (C-B13。前半 621/1.87・後半 451/1.87)。角度 80° (C-B14)。総 55F 維持。
              fsmash: { damage: 23, baseKb: 226, growthKb: 9.36, angleDeg: 361, reach: 58, radius: 40, startup: fighterFr(22), active: fighterFr(4), recovery: fighterFr(43), hits: [{ damage: 20, tip: 23, startupF: 22, activeF: 2 }, { damage: 14, tip: 17, startupF: 24, activeF: 4, baseKb: 138, growthKb: 7.40 }] }, // 本家は前半 23.0/20.0% (遠/近) F22-23、後半 17.0/14.0% F24-27。角度 361° (C-B9)。KB 換算 (C-B13。前半 226/9.36・後半 138/7.40)。タフガイ 10% F17-19 は engine 側。
              usmash: { damage: 22, baseKb: 207, growthKb: 8.25, angleDeg: 90, lift: 280, startup: fighterFr(16), active: fighterFr(8), recovery: fighterFr(33), hits: [{ damage: 16, tip: 22, startupF: 16, activeF: 8 }, { damage: 12, startupF: 37, activeF: 1, baseKb: 228, growthKb: 3.70 }] }, // 本家は強 22.0% / 弱 16.0% F16-23 (90/85°) + 着地 12.0% F37 (70°)。着地ヒットの角度 70° は段別角度なしのため 90° で近似 (C-B10)。KB 換算 (C-B13。207/8.25)。着地ヒットは BKB30/KBG70 → 228/3.70。タフガイ 8% F11-13/28-31 は engine 側。
              dsmash: { damage: 16, baseKb: 403, growthKb: 5.91, angleDeg: 40, startup: fighterFr(12), active: fighterFr(3), recovery: fighterFr(57), backDamage: 15, backFrames: [28, 30] }, // 本家は前 16.0% F12-14 / 後 15.0% F28-30。角度は両方 40° (C-B11・C-B14)。KB 換算 (C-B13。403/5.91)。タフガイ 8% F5-11 は engine 側。
              // 空中攻撃: 空Nは甲羅スピン 6.0%×3、空下は前半メテオ 275°。威力は最大級だが発生が遅い。
              nair: { damage: 18, startup: fighterFr(8), active: fighterFr(22), recovery: fighterFr(17), landingLagF: 15, autocancel: [[1, 3], [41, Infinity]], angleDeg: 75, hits: [{ damage: 6.0, startupF: 8, activeF: 22, baseKb: 155, growthKb: 1.53 }, { damage: 6.0, startupF: 14, activeF: 16 }, { damage: 6.0, startupF: 18, activeF: 12, baseKb: 415, growthKb: 1.53 }] }, // 本家は 6.0%×3 (ヒット 8/14/18F。各 F29 まで持続)。判定 F8-29・総 47F (UFD)。角度 75° (C-B14)。KB 換算 (C-B13。1段目 155/1.53・3段目 415/1.53。2段目は一致のため汎用値のまま)。AC 1-3/41+。
              fair: { damage: 12, tip: 13, baseKb: 290, growthKb: 4.58, angleDeg: 361, startup: fighterFr(11), active: fighterFr(4), recovery: fighterFr(26), landingLagF: 14, reach: 54, autocancel: [[1, 3], [31, Infinity]] }, // 本家は遠 13.0% / 中 12.0% / 近 11.0% (C-B12。tip で 2 区域。近 11% は 12% で近似)。角度 361°。KB 換算 (C-B13。290/4.58)。AC 1-3/31+。発生は本家 F11・総 41F (UFD。旧 F10・総 40F は誤り)
              bair: { damage: 19, startup: fighterFr(9), active: fighterFr(3), recovery: fighterFr(32), landingLagF: 24, reach: 52, autocancel: [[1, 2], [31, Infinity]], angleDeg: 35 }, // AC 1-2/31+。角度 35° (C-B14)。KB は一致のため変更なし (C-B13)。判定 F9-11・総 44F (UFD)。
              uair: { damage: 15, startup: fighterFr(9), active: fighterFr(5), recovery: fighterFr(30), landingLagF: 17, lift: 230, autocancel: [[1, 2], [40, Infinity]], baseKb: 268, growthKb: 5.52, angleDeg: 85 }, // AC 1-2/40+。角度 85° (C-B14)。KB 換算 (C-B13。268/5.52)。
              // 空下: クリーンヒット 16% F17-24 がメテオ 275°、遅いヒット 16% F25-49 が角度 56°。
              // meteorFrames でメテオ窓を限定 (C-B7)。着地ヒット 2.0%。総 77F 維持 (17+33+27)。
              dair: { damage: 16, startup: fighterFr(17), active: fighterFr(33), recovery: fighterFr(27), landingLagF: 34, spike: true, meteorFrames: [17, 24], angleDeg: 56, autocancel: [[1, 13], [70, Infinity]], landingHit: { damage: 2.0, radius: 60 } }, // AC 1-13/70+。着地ヒットの持続は UFD 1-6F / Dragdown 1-3F で未検証。
          },
          specials: {
              // 通常必殺: ファイアブレス。炎の流れはエンジンに仕組みがないため、近距離
              // 多段ヒットの炎バースト (tornado 挙動) に簡略化。
              // ファイアブレス (C-B15。本家 UFD): 最初の炎は 23F、炎は 7F ごと 1.8%。
              // (発生 23F + 持続 23F + 後隙 31F = 総 77F)。B 押し続けで吐き続け、
              // 300F で劣化・700F 吐かなければ回復。角度は engine 側で入力から傾ける。
              neutral: { effect: "flame", name: "ファイアブレス", desc: "近距離に炎を吐く", behavior: "tornado", damage: 4, baseKb: 200, growthKb: 2.0, lift: 80, startup: fighterFr(23), active: fighterFr(23), recovery: fighterFr(31), reach: 60, radius: 56 },
              // 横必殺: フライングスラム (コマンドつかみ)。運び 0.35 秒で上昇し、
              // 着地で投げる。投げのダメージは落下距離で 18.0〜23.4%。
              side: { name: "フライングスラム", desc: "突進して掴み、上へ運んで叩きつける", behavior: "flyingSlam", damage: 18, baseKb: 340, growthKb: 3.8, lift: 220, startup: fighterFr(6), active: fighterFr(10), recovery: fighterFr(36), reach: 44, radius: 44 },
              // 上必殺: ワーリングフォートレス (地上はその場で回転、空中は上昇。空中で B 連打するとさらに上昇)。
              up: { name: "ワーリングフォートレス", desc: "甲羅で回転する", behavior: "fortress", damage: 13, baseKb: 320, growthKb: 3.6, lift: 300, startup: fighterFr(6), active: fighterFr(22), recovery: fighterFr(53), landingLagF: 18, reach: 34, radius: 52, hits: [{ damage: 1.0, startupF: 6, activeF: 3, fixedKb: 80 }, { damage: 1.0, startupF: 11, activeF: 3, fixedKb: 80 }, { damage: 1.0, startupF: 16, activeF: 3, fixedKb: 80 }, { damage: 1.0, startupF: 21, activeF: 3, fixedKb: 80 }, { damage: 1.0, startupF: 26, activeF: 3, fixedKb: 80 }, { damage: 1.0, startupF: 31, activeF: 3, fixedKb: 80 }, { damage: 1.0, startupF: 36, activeF: 3, fixedKb: 80 }, { damage: 6.0, startupF: 39, activeF: 3, baseKb: 402, growthKb: 4.23, angleDeg: 55 }] }, // 地上版 1.0%×7+6.0%=13.0%。多段は F6-38 (リヒット 5F)・固定KB 80 (C-B16。本家 80/120/50 FKB の代表値)。〆 6.0% は F39 (角度 55°・BKB50/KBG140 → 402/4.23)。各段のフレームは監査に記載がなく 6F 間隔の近似。空中版は 7.0%+1.0%×10+2.0%=19.0% (別値のため未反映)。active は 22F のまま (エンジンが上昇を active 窓に連動させるため、48F にすると復帰で上ブラストを越えて死ぬ。DK のスピニングコングは同じ理由でエンジン側に -550 の特別対応がある)。多段ヒットは active の縛りを受けず recovery 中も出るため、総 81F と各段のフレームは保たれる。総 81F = 6+22+53。
              // 下必殺: クッパボム (stone 挙動)。地上版は上昇 4% F11 → 落下 20% F37〜
              // (メテオ) → 着地 11% 衝撃波。空中版は落下 20% F31〜、総 55F。
              // 体当たり・衝撃波のタイミングはエンジン側で実装 (C-B3/C-B4)。
              down: { name: "クッパボム", desc: "急降下して着地で衝撃波", behavior: "stone", damage: 20, baseKb: 380, growthKb: 4.2, lift: 200, startup: fighterFr(11), active: fighterFr(24), recovery: fighterFr(31), landingLagF: 29, reach: 30, radius: 56, shockwave: 11 }, // 本家は上昇 4.0% (固定KB 60・ヒットストゥン補正 +8F) / 落下 20.0% / 着地 11.0%。着地隙は UFD 29F (Dragdown 56F は未検証)。
          },
      },
      ganondorf: {
          id: "ganondorf", name: "ガノンドロフ", nameEn: "Ganondorf", desc: "重量級の魔王。魔王拳の一撃は全キャラ最大級。",
          // 本家数値 (SmashWiki / UFD): 体重 118 (旧 135 は誤り。クッパ 135・クルール 133 より軽い)、走行 1.34、
          // 歩行 0.767、空中速度 0.83、落下速度 1.65、重力 0.108、フルジャンプ 25.49。
          // engine 換算は既存キャラと同じ式。
          weight: 118, walkSpeed: 0.65, runSpeed: 1.14, dashSpeed: 1.59, traction: 2500, airSpeed: 0.742, airAccel: 840, dashFrames: 15, fallSpeed: 1.099, jumpVel: -816, doubleJumpVel: -824, gravity: 1.241, jumps: 1,
          canWallJump: false,
          dodges: { spot: [23, 3, 18], rollFwd: [32, 4, 16], rollBack: [37, 5, 17], air: [46, 4, 32] },
          airDodgeDirTotals: { down: 66, diagDown: 73, side: 79, diagUp: 91, up: 103 },
          dodgeStale: { spot: 29, rollFwd: 38, rollBack: 43, air: 51 },
          w: 80, h: 114,
          grabReach: { stand: 131, dash: 140, pivot: 183 },
          // 床起き上がり攻撃 (Dragdown): 仰向け 7% F17-22・総 45F、うつ伏せ 7% F16-24・総 45F。
          getupAttack: { back: { damage: 7, startF: 17, endF: 22, totalF: 45 }, front: { damage: 7, startF: 16, endF: 24, totalF: 45 } },
          // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 23F・後転 19F、うつ伏せ 前転 19F・後転 25F。
          getupRollIntang: { back: { fwd: 23, back: 19 }, front: { fwd: 19, back: 25 } },
          colors: { main: "#3d3d5c", dark: "#232338", light: "#6b6b9e", accent: "#e52521", skin: "#d8b48f" },
          // カラー8色 (196F。既定が低彩度のため有彩色は hue-rotate + saturate(2) で彩度を補う)。
          palettes: [{ name: "黒紫", filter: "", main: "#3d3d5c" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "赤", filter: "hue-rotate(121deg) saturate(2)", main: "#e52521" }, { name: "青", filter: "hue-rotate(341deg) saturate(2)", main: "#2563eb" }, { name: "緑", filter: "hue-rotate(251deg) saturate(2)", main: "#2f9e44" }, { name: "紫", filter: "hue-rotate(22deg) saturate(2)", main: "#7c3aed" }, { name: "茶", filter: "hue-rotate(148deg) saturate(2)", main: "#8d5524" }, { name: "金", filter: "hue-rotate(163deg) saturate(2)", main: "#d4a017" }],
          moves: {
              jab: { damage: 11, startup: fighterFr(7), active: fighterFr(2), recovery: fighterFr(17), reach: 44, radius: 34, electric: true }, // 本家は電気属性。判定 F7-8・総 26F (UFD。196C: 旧 active 3F/recovery 16F)
              // 強攻撃: 重い一撃。発生は全キャラ最遅級だが威力は最大級。
              ftilt: { damage: 13, tip: 14, startup: fighterFr(10), active: fighterFr(3), recovery: fighterFr(26), baseKb: 245, growthKb: 4.65, angleDeg: 22, lift: 120, reach: 52, radius: 36 }, // 本家: 近 13.0% / 遠 14.0%・BKB 31・KBG 82・角度 22°（エンジンに角度経路なしのため未反映）→ 比率法 245/4.65
              utilt: { shieldBonus: 20, damage: 24, startup: fighterFr(60), active: fighterFr(4), recovery: fighterFr(31), baseKb: 270, growthKb: 3.1, lift: 230, reach: 36, radius: 40 }, // 本家はボルケーノキック (脚 24.0% / 遅い爆発 13.0%)。風圧・シールドダメージはエンジン未対応。
              dtilt: { damage: 14, startup: fighterFr(10), active: fighterFr(3), recovery: fighterFr(22), baseKb: 250, growthKb: 2.9, lift: 90, reach: 48, radius: 32 },
              dash: { shieldBonus: 1, damage: 15, angleDeg: 70, baseKb: 349, growthKb: 5.46, startup: fighterFr(10), active: fighterFr(10), recovery: fighterFr(17), lift: 150, reach: 52, radius: 38, hits: [{ damage: 15, startupF: 10, activeF: 3, angleDeg: 70, baseKb: 349, growthKb: 5.46 }, { damage: 11, startupF: 13, activeF: 7, angleDeg: 80, baseKb: 298, growthKb: 2.95, shieldstunMult: 1.3 }] }, // 前半 15% F10-12 / 後半 11% F13-19 (S-M7。本家)。総 37F 維持。196Z3 5-3: 角度 70°/80°・BKB50/KBG85・BKB45/KBG60 → 比率法 349/5.46・298/2.95。後半のシールドストゥン倍率 1.3 のみ (Dragdown の前半/後半シールドストゥン 14/13 は単一 m では再現不可のため後半だけ補正)
              fsmash: { effect: "darkness", damage: 24, baseKb: 430, growthKb: 4.7, reach: 58, radius: 40, startup: fighterFr(29), active: fighterFr(3), recovery: fighterFr(37) }, // 本家は 24.0% (ため最大 36.0%)。判定 F29-31・総 69F (UFD。196C: 旧 active 4F/recovery 36F)
              usmash: { effect: "darkness", damage: 24, baseKb: 390, lift: 280, startup: fighterFr(20), active: fighterFr(6), recovery: fighterFr(35) }, // 本家は遠 24.0% / 近 21.0%。判定 F20-25・総 61F (UFD。196C: 旧 active 5F/recovery 36F)
              dsmash: { effect: "darkness", damage: 5, semiSpike: true, baseKb: 370, startup: fighterFr(15), active: fighterFr(4), recovery: fighterFr(40), backDamage: 15, backFrame: 35 }, // 前 5% F15-18 (セミスパイク) / 後ろ 15% F35。総 59F (138: 前を追加。後ろ先端の角度・前 160°の後方送りはエンジンの semiSpike (前方15°) では表現できないため残課題)
              // 空中攻撃: 空Nは2段、空下は脚メテオ 270°。威力は最大級だが発生が遅い。
              nair: { damage: 19, startup: fighterFr(7), active: fighterFr(20), recovery: fighterFr(13), landingLagF: 10, autocancel: [[1, 4], [37, Infinity]], hits: [{ damage: 7.0, startupF: 7, activeF: 6 }, { damage: 12.0, startupF: 17, activeF: 10 }] }, // 本家は 1段目 7.0%/5.25% (F7-8/9-12) + 2段目 12.0%/9.0% (F17-18/19-26)。AC 1-3/37+。総 40F (UFD。196C: 旧 1段目 activeF 3・2段目 activeF 3・active 13F/recovery 20F。遅い判定のダメージ減衰は未再現)
              fair: { damage: 17, startup: fighterFr(14), active: fighterFr(6), recovery: fighterFr(24), landingLagF: 13, reach: 54, autocancel: [[1, 7], [45, Infinity]] }, // 本家は近 17.0% / 遠 18.0%。判定 F14-19・総 44F。AC 1-6/45+ (UFD。196C: 旧 active 4F/recovery 26F)
              bair: { damage: 18.5, startup: fighterFr(10), active: fighterFr(3), recovery: fighterFr(22), landingLagF: 11, reach: 52, autocancel: [[1, 7], [22, Infinity]] }, // 本家は強 18.5% / 弱 17.0%。判定 F10-12・総 35F。AC 1-6/22+ (UFD。196C: 旧 active 4F/recovery 21F)
              uair: { damage: 13, startup: fighterFr(8), active: fighterFr(9), recovery: fighterFr(16), landingLagF: 11, lift: 230, autocancel: [[25, Infinity]] }, // 本家は強 13.0%/12.0%、遅いヒットはセミスパイク。判定 F8-10/11-13/14-16・総 33F。AC 25+ (UFD。196C: 旧 active 5F/recovery 20F。遅い判定のダメージ減衰は未再現)
              dair: { damage: 19, startup: fighterFr(16), active: fighterFr(3), recovery: fighterFr(25), landingLagF: 16, spike: true, autocancel: [[1, 4], [32, Infinity]] }, // 本家は脚 19.0% / 腰 17.0%。判定 F16-18・総 44F。AC 1-3/32+ (UFD。196C: 旧 active 4F/recovery 24F)
          },
          specials: {
              // 通常必殺: 魔王拳。ため不可、発生 70F / 総 117F。地上 SA 11-67F は engine 側。
              // 反転 (F1-11 入力で +10F、37.0%) と空中版 38.0% はエンジン未対応。
              neutral: { effect: "darkness", name: "魔王拳", desc: "大きく振りかぶる必殺パンチ", behavior: "hammer", damage: 30, baseKb: 440, growthKb: 4.8, lift: 220, startup: fighterFr(70), active: fighterFr(4), recovery: fighterFr(43), reach: 56, radius: 44 },
              // 横必殺: 炎の獄衣 (コマンドつかみ)。地上版はもがき不可・投げ 12% (受け身可)、
              // 空中版はもがき可・投げ 15% (受け身不可)。
              side: { effect: "darkness", name: "炎の獄衣", desc: "突進して掴み、地面に叩きつける", behavior: "flameChoke", damage: 12, baseKb: 330, growthKb: 3.6, lift: 240, startup: fighterFr(16), active: fighterFr(15), recovery: fighterFr(28), reach: 44, radius: 42 },
              // 上必殺: ダークダイブ (コマンドつかみ。近くの相手を掴んで運び、頂点で爆発させる)。
              up: { effect: "electric", name: "ダークダイブ", desc: "相手を掴んで運び頂点で爆発", behavior: "darkDive", damage: 9, baseKb: 371, growthKb: 4.5, lift: 300, startup: fighterFr(14), active: fighterFr(22), recovery: fighterFr(30), landingLagF: 30, reach: 32, radius: 48 }, // 〆の KB は比率法 (BKB 50／KBG 108／d=9 → 371／4.5。旧 440／3.6 はレガシー)。ループ 1.9%×4 + 〆 9% = 16.6%。
              // 下必殺: ウィザードフット (stone 挙動: 空中では急降下の踏みつけ + 着地衝撃波、
              // 地上では即衝撃波。空中版の早いヒットはメテオ 290° (engine で体当たり判定を実装済み)。
              // 地上版総Fは UFD 60F を採用 (Dragdown 41F は未検証)。着地衝撃波 8.0%。
              down: { effect: "darkness", name: "ウィザードフット", desc: "急降下の踏みつけと衝撃波", behavior: "stone", damage: 16, baseKb: 340, growthKb: 3.6, lift: 160, startup: fighterFr(16), active: fighterFr(24), recovery: fighterFr(20), landingLagF: 25, reach: 30, radius: 56, shockwave: 8 }, // 空中版は fighterAttackDefOf で分離 (S-M9。総 57F / 着地隙 44F / 早 15% F16-18 / 遅 14% F19-29)。着地衝撃波は本家 8%。
          },
      },
      // ---- 2026-11-15 新キャラ (NEW_CHARS_2026-11-15.md) ----
      // engine 換算は既存キャラと同じ式 (walk = 本家×0.85、run = 本家×0.85、
      // airSpeed = 本家/1.208、fallSpeed = 本家/1.5、gravity = 本家/0.087、
      // jumpVel = √(2×2600×gravity×(単位×5.83))、traction ≈ 本家×24000)。
      falcon: {
          id: "falcon", name: "キャプテン・ファルコン", nameEn: "Captain Falcon", desc: "最速の走行と剛腕の一撃。ファルコンパンチとニーのキング。",
          // 本家数値 (SmashWiki / UFD): 体重 104、走行 2.552、歩行 0.987、初速 1.98、
          // 空中速度 1.22、落下速度 1.87、重力 0.12、フルジャンプ 33.65、2段ジャンプ 33.65。
          weight: 104, walkSpeed: 0.84, runSpeed: 2.17, dashSpeed: 1.68, traction: 2520, airSpeed: 1.04, airAccel: 1574, dashFrames: 15, fallSpeed: 1.24, jumpVel: -1041, doubleJumpVel: -1041, gravity: 1.38, jumps: 1,
          canWallJump: true,
          dodges: { spot: [21, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [42, 3, 30] },
          // S-M4 (2026-11-17・manifest 136): 方向別空中回避の総F (UFD)。
          airDodgeDirTotals: { down: 62, diagDown: 66, side: 72, diagUp: 85, up: 94 },
          dodgeStale: { spot: 26, rollFwd: 35, rollBack: 40, air: 47 },
          w: 64, h: 101, // h 90→101: Tuen 身長 5.0u × 20.26 (マリオ 78 基準)。旧 90 は小さすぎた。w 56→64: 196Z3 項目12 (CHAR_SIZES_GRABS 推奨値。つかみ実効リーチの是正)
          grabReach: { stand: 121, dash: 132, pivot: 182 }, // 本家 UFD/SmashWiki: 立ち 13.0u / ダッシュ 14.2u / ピボット 19.5u (2026-11-18 調査)
          // 床起き上がり攻撃 (Dragdown): 仰向け 6% F14-21・総 45F、うつ伏せ 7% F14-25・総 45F。
          getupAttack: { back: { damage: 6, startF: 14, endF: 21, totalF: 45 }, front: { damage: 7, startF: 14, endF: 25, totalF: 45 } },
          // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 23F・後転 19F、うつ伏せ 前転 19F・後転 25F。
          getupRollIntang: { back: { fwd: 23, back: 19 }, front: { fwd: 19, back: 25 } },
          // 弱の連段 (S-M8。UFD): 弱1 1.5% F3・総 17F (F5 から弱2へ)、弱2 1.5% F5・総 18F (F8 から弱3または連打へ)、弱3 5.0% F6-7・総 32F。
          // 連打ループ (0.6%)・フィニッシャー (3.0%) は弱3 (ジェントルマン) との選択肢のため、連段は弱3まで (近似)。
          jabChain: { stages: [{ damage: 1.5, startupF: 3, activeF: 1, recoveryF: 13, chainFromF: 5 }, { damage: 1.5, startupF: 5, activeF: 1, recoveryF: 12, chainFromF: 8, hitstunMod: 3 }, { damage: 5.0, startupF: 6, activeF: 2, recoveryF: 24, hitstunMod: 2 }] }, // 弱2 +3F・連打 +2F (S-HM1。本家 Hitstun 表)
          colors: { main: "#2b3a8f", dark: "#1a2460", light: "#6b7fd6", accent: "#ffd60a", skin: "#e8c39e" },
          // カラー8色 (196F。SmashWiki 準拠: 青/赤/緑/黒(ブラッドファルコン)/黄/紫/白/ピンク)。
          palettes: [{ name: "青", filter: "", main: "#2b3a8f" }, { name: "赤", filter: "hue-rotate(130deg)", main: "#e52521" }, { name: "緑", filter: "hue-rotate(260deg)", main: "#2f9e44" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "黄", filter: "hue-rotate(179deg)", main: "#ffd60a" }, { name: "紫", filter: "hue-rotate(31deg)", main: "#7c3aed" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "ピンク", filter: "hue-rotate(110deg)", main: "#ff8fb3" }],
          moves: {
              jab: { damage: 1.5, startup: fighterFr(3), active: fighterFr(1), recovery: fighterFr(13), reach: 36, radius: 30 }, // 3連ジャブ (弱1 1.5% F3・総 17F、弱2 1.5% F5・総 18F、弱3 5.0% F6-7・総 32F)。連段は jabChain で実装 (S-M8)。
              // 強攻撃: 下強はセミスパイク、上強はメテオ (地上の相手は跳ね返る)。
              ftilt: { damage: 8, tip: 9, startup: fighterFr(7), active: fighterFr(4), recovery: fighterFr(18), baseKb: 377, growthKb: 2.19, angleDeg: 361, lift: 120, reach: 44, radius: 32 }, // 本家: 根元 8%・先端 9%・361°・BKB 60・KBG 58 → 比率法 377/2.19。発生 7F・判定 F7-10。総 29F (S-M10。本家。旧 25F は 4F 短い)
              utilt: { damage: 11, startup: fighterFr(14), active: fighterFr(4), recovery: fighterFr(18), baseKb: 250, growthKb: 2.7, lift: 100, spike: true, reach: 34, radius: 40 }, // 発生 14F・メテオ 270°。総Fは近似値（未確認）
              dtilt: { damage: 10, startup: fighterFr(11), active: fighterFr(2), recovery: fighterFr(21), baseKb: 240, growthKb: 2.6, lift: 80, semiSpike: true, reach: 46, radius: 32 }, // 発生 11F・判定 F11-12・セミスパイク。総 34F (UFD。196C: 旧 active 3F/recovery 20F。recovery 22F は総 35F になるため 21F に修正)
              dash: { shieldBonus: 1, damage: 10, angleDeg: 65, baseKb: 545, growthKb: 3.04, shieldstunMult: 1.5, startup: fighterFr(7), active: fighterFr(10), recovery: fighterFr(17), lift: 150, reach: 48, radius: 34, hits: [{ damage: 10, startupF: 7, activeF: 3, angleDeg: 65, baseKb: 545, growthKb: 3.04, shieldstunMult: 1.5 }, { damage: 6, startupF: 10, activeF: 7, angleDeg: 65, baseKb: 545, growthKb: 2.02, shieldstunMult: 1.5 }] }, // 前半 10% F7-9 / 後半 6% F10-16。総 34F (S-M7。本家。旧 33F は 1F 短い)。196Z3 5-3: 角度 65°/65°・BKB90/KBG67 → 比率法 545/3.04・545/2.02。シールドストゥン倍率 1.5 (Dragdown。KBG は Dragdown の 67 を使用)
              fsmash: { damage: 19, tip: 20, startup: fighterFr(19), active: fighterFr(4), recovery: fighterFr(36), baseKb: 400, growthKb: 4.4, lift: 200, reach: 58, radius: 38 }, // 発生 19F。総 59F (S-M10。本家。旧 53F は 6F 短い)
              usmash: { damage: 20, startup: fighterFr(22), active: fighterFr(10), recovery: fighterFr(13), baseKb: 380, growthKb: 4.2, lift: 280, hits: [{ damage: 7, startupF: 22, activeF: 3 }, { damage: 13, startupF: 28, activeF: 3 }] }, // 1段目 7% (F22) + 2段目 13% (F28)。2段目クリーン 14% は未再現。総 45F (S-M10。本家。旧 58F は 13F 長い)
              dsmash: { damage: 14, startup: fighterFr(19), active: fighterFr(2), recovery: fighterFr(27), baseKb: 380, growthKb: 4.2, lift: 180, reach: 50, radius: 36, backDamage: 18, backFrames: [29, 30] }, // 前 14% F19-20・後ろ 18% F29-30 (backFrames 窓)。総 48F (UFD。196C: 旧 active 3F/recovery 26F)
              // 空中攻撃: 空Nは 2 段、空前はニー (スイート 22%・F14 の 1F のみ・電気・セミスパイク)。
              nair: { damage: 10, startup: fighterFr(7), active: fighterFr(9), recovery: fighterFr(23), landingLagF: 7, autocancel: [[1, 3], [32, Infinity]], hits: [{ damage: 4, startupF: 7, activeF: 2 }, { damage: 6, startupF: 13, activeF: 3 }] }, // 1段目 4% (F7-8) + 2段目 6% (F13-15)。着地隙 7F。総 39F (UFD。196C: 旧 1段目 activeF 3)
              fair: { damage: 6, tip: 22, tipFrom: 60, tipTo: 100, tipFrames: [14, 14], electric: true, semiSpike: true, damageFalloff: [{ damage: 3, fromF: 20 }], startup: fighterFr(14), active: fighterFr(17), recovery: fighterFr(14), landingLagF: 18, autocancel: [[1, 4], [42, Infinity]], baseKb: 300, growthKb: 3.4, lift: 120, reach: 40, radius: 32 }, // ニー: スイート 22% (F14 のみ) / 根元 6% / F20 から 3%。判定 F14-30・総 45F・着地隙 18F (S-M10。本家。旧 判定 F14-25・総 46F・着地隙 10F)。AC 1-4/42+ (S-M12。本家)
              bair: { damage: 8, tip: 13, startup: fighterFr(10), active: fighterFr(6), recovery: fighterFr(19), landingLagF: 10, autocancel: [[1, 4], [19, Infinity]], baseKb: 260, growthKb: 3.0, lift: 120, reach: 48, radius: 34 }, // 発生 10F・判定 F10-11 (早) / F12-15 (遅)。総 35F (UFD。196C: 旧 active 4F/recovery 21F)
              uair: { damage: 10, startup: fighterFr(7), active: fighterFr(6), recovery: fighterFr(18), landingLagF: 10, autocancel: [[24, Infinity]], baseKb: 250, growthKb: 3.0, lift: 220, reach: 34, radius: 38 }, // 前半 10% (後半 9% は未再現)。着地隙 10F (S-M10。本家。旧は landingLagF 未指定で 0F だった)。総Fは近似値（未確認）。AC 24+ (S-M12。本家。初期窓は報告書に無しのため後期窓のみ)
              dair: { damage: 14, startup: fighterFr(16), active: fighterFr(3), recovery: fighterFr(25), landingLagF: 12, autocancel: [[1, 3], [39, Infinity]], baseKb: 280, growthKb: 3.2, lift: 60, spike: true, reach: 34, radius: 36 }, // 発生 16F・判定 F16-18・メテオ (弱 10% は未再現)。総 44F・着地隙 12F (UFD。196C: 旧 active 4F/recovery 24F)
          },
          specials: {
              // 通常必殺: ファルコンパンチ。反転版は発生 62F / 総 117F / 地上 28% / 空中 25%。
              // 通常版は発生 53F / 総 103F / 地上 25% / 空中 22% (fighterAttackDefOf で切り替える)。
              // ヒット時はスペシャルズーム (N11)。ニーのヒットでは出ない。
              neutral: { effect: "flame", name: "ファルコンパンチ", desc: "溜めて放つ必殺パンチ。ヒット時はズーム演出", behavior: "falconPunch", damage: 25, baseKb: 440, growthKb: 4.6, lift: 220, startup: fighterFr(53), active: fighterFr(5), recovery: fighterFr(45), reach: 58, radius: 44 },
              // 横必殺: ラプターブースト。接触から 6F 後にヒット (地上 10%・上に跳ね上げ、
              // 空中 10%・メテオ)。地上空振り総 71F / 空中空振り総 44F・行動不能。
              // 10% 以下の攻撃に耐えるアーマー (F10–14) は engine 側。
              side: { effect: "flame", name: "ラプターブースト", desc: "突進して相手を打ち上げる", behavior: "raptorBoost", damage: 10, baseKb: 300, growthKb: 3.2, lift: 160, startup: fighterFr(10), active: fighterFr(16), recovery: fighterFr(45), reach: 44, radius: 40 },
              // 上必殺: ファルコンダイブ (コマンドつかみ)。掴みヒット 5% + 投げ 13%。
              // 投げたあとは上Bが回復する (engine 側)。総 54F は近似値（未確認）。
              up: { name: "ファルコンダイブ", desc: "相手を掴んで運び爆発させる", behavior: "falconDive", damage: 5, baseKb: 300, growthKb: 3.2, lift: 200, startup: fighterFr(14), active: fighterFr(17), recovery: fighterFr(23), landingLagF: 24, reach: 32, radius: 52 },
              // 下必殺: ファルコンキック。地上版は発生 13F / 判定 21F / 総 68F (15/11/7%)、
              // 空中版は発生 14F / 判定 14F / 総 56F (15/12/9%)。着地ヒット 9%。
              down: { effect: "flame", name: "ファルコンキック", desc: "炎をまとって滑るキック", behavior: "falconKick", damage: 15, baseKb: 320, growthKb: 3.4, lift: 140, startup: fighterFr(13), active: fighterFr(21), recovery: fighterFr(34), reach: 40, radius: 44, landingLagF: 35, damageFalloff: [{ damage: 11, fromF: 17 }, { damage: 7, fromF: 24 }], landingHit: { damage: 9, radius: 60 } }, // 着地隙 35F (S-M10。UFD。空中版で着地したときに適用。engine の着地処理で参照)
          },
      },
      samus: {
          id: "samus", name: "サムス", nameEn: "Samus", desc: "唯一の本格ゾーナー。チャージショットとミサイルで遠距離から削る。",
          // 本家数値 (SmashWiki / UFD): 体重 108、走行 1.654、歩行 1.121、初速 1.85、
          // 空中速度 1.103、落下速度 1.33、重力 0.075、フルジャンプ 28.44、2段ジャンプ 27.92。
          weight: 108, walkSpeed: 0.95, runSpeed: 1.41, dashSpeed: 1.59, traction: 1970, airSpeed: 0.937, airAccel: 1889, dashFrames: 10, fallSpeed: 0.89, jumpVel: -818, doubleJumpVel: -818, gravity: 0.86, jumps: 1,
          canWallJump: true,
          dodges: { spot: [21, 3, 17], rollFwd: [34, 4, 18], rollBack: [39, 5, 20], air: [56, 3, 29] },
          // S-M4 (2026-11-17・manifest 136): 方向別空中回避の総F (UFD)。
          airDodgeDirTotals: { down: 80, diagDown: 86, side: 96, diagUp: 113, up: 130 },
          dodgeStale: { spot: 26, rollFwd: 39, rollBack: 44, air: 57 },
          w: 67, h: 100, // h 88→100: Tuen 身長 4.925u × 20.26 (マリオ 78 基準)。w 56→67: 196Z3 項目12 (CHAR_SIZES_GRABS 推奨値。つかみ実効リーチの是正)
          grabReach: { stand: 373, dash: 373, pivot: 373 }, // 暫定値 (推測): SSB4 ランキング 40.0u ≒ 373px。Ultimate の実測値が不明のため暫定。旧ハードコード 220px は短すぎた
          // 床起き上がり攻撃 (Dragdown): 仰向け 7% F17-23・総 45F、うつ伏せ 7% F17-24・総 45F。
          getupAttack: { back: { damage: 7, startF: 17, endF: 23, totalF: 45 }, front: { damage: 7, startF: 17, endF: 24, totalF: 45 } },
          // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 14F・後転 20F、うつ伏せ 前転 19F・後転 22F。
          getupRollIntang: { back: { fwd: 14, back: 20 }, front: { fwd: 19, back: 22 } },
          // 弱の連段 (S-M8。UFD): 弱1 3.0% F3-4・総 17F (F15 から弱2へ)、弱2 8.0% F6-9・総 29F。
          jabChain: { stages: [{ damage: 3.0, startupF: 3, activeF: 2, recoveryF: 12, chainFromF: 15, hitstunMod: 4 }, { damage: 8.0, startupF: 6, activeF: 4, recoveryF: 19 }] },
          colors: { main: "#e8701a", dark: "#9a4a10", light: "#ffb27a", accent: "#ffd60a", skin: "#f0c08a" },
          // カラー8色 (196F。SmashWiki 準拠: オレンジ/赤/青/緑(ガンダム)/紫(グラビティスーツ)/白/黒/ピンク)。
          palettes: [{ name: "オレンジ", filter: "", main: "#e8701a" }, { name: "赤", filter: "hue-rotate(336deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(196deg)", main: "#2563eb" }, { name: "緑", filter: "hue-rotate(106deg)", main: "#2f9e44" }, { name: "紫", filter: "hue-rotate(237deg)", main: "#7c3aed" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "ピンク", filter: "hue-rotate(316deg)", main: "#ff8fb3" }],
          moves: {
              jab: { damage: 3, startup: fighterFr(3), active: fighterFr(2), recovery: fighterFr(12), reach: 40, radius: 32 }, // 2連ジャブ (弱1 3.0% F3-4・総 17F、弱2 8.0% F6-9・総 29F)。連段は jabChain で実装 (S-M8)。
              ftilt: { damage: 8, tip: 10, startup: fighterFr(8), active: fighterFr(3), recovery: fighterFr(22), baseKb: 257, growthKb: 4.16, angleDeg: 361, lift: 120, reach: 46, radius: 32 }, // 本家: 根元 8%・中間 9%・先端 10%・361°・BKB 30・KBG 根元80/中間・先端100 → 中間基準で比率法 257/4.16。総 33F
              utilt: { damage: 13, startup: fighterFr(15), active: fighterFr(4), recovery: fighterFr(20), baseKb: 250, growthKb: 2.7, lift: 200, spike: true, reach: 34, radius: 40 }, // 13/12%・メテオ 270° (地上の相手は跳ね返る)。総 39F
              dtilt: { damage: 12, startup: fighterFr(6), active: fighterFr(3), recovery: fighterFr(35), baseKb: 240, growthKb: 2.6, lift: 90, reach: 46, radius: 30 }, // 発生 6F。総 44F
              dash: { shieldBonus: 1, damage: 10, angleDeg: 55, baseKb: 514, growthKb: 4.08, startup: fighterFr(8), active: fighterFr(11), recovery: fighterFr(22), lift: 150, reach: 48, radius: 34, hits: [{ damage: 10, startupF: 8, activeF: 6, angleDeg: 55, baseKb: 514, growthKb: 4.08 }, { damage: 6, startupF: 14, activeF: 5, angleDeg: 55, baseKb: 514, growthKb: 2.72 }] }, // クリーン 10% F8-13 / 後半 6% F14-18 (S-M7。UFD/Dragdown)。総 41F 維持。196Z3 5-3: 角度 55°/55°・BKB80/KBG90 → 比率法 514/4.08・514/2.72
              fsmash: { damage: 12, tip: 14, startup: fighterFr(10), active: fighterFr(2), recovery: fighterFr(36), baseKb: 380, growthKb: 4.2, lift: 200, reach: 56, radius: 36 }, // 発生 10F。判定 F10-11・総 48F (UFD)。
              usmash: { damage: 18, startup: fighterFr(11), active: fighterFr(18), recovery: fighterFr(27), baseKb: 340, growthKb: 3.8, lift: 280, hits: [{ damage: 3, startupF: 11, activeF: 2 }, { damage: 3, startupF: 15, activeF: 2 }, { damage: 3, startupF: 19, activeF: 2 }, { damage: 3, startupF: 23, activeF: 2 }, { damage: 6, startupF: 27, activeF: 2 }] }, // 3%×4 + 6% = 18%。各段 F11-12/15-16/19-20/23-24/27-28。総 56F
              dsmash: { damage: 10, tip: 12, startup: fighterFr(9), active: fighterFr(2), recovery: fighterFr(33), baseKb: 360, growthKb: 4.1, lift: 180, reach: 50, radius: 34, backDamage: 12, backFrame: 17 }, // 前 10% F9-10 / 後ろ 12% F17。総 44F (138: 前後分離。active 11F→2F、recovery 24F→33F で総F維持)
              // 空中攻撃: 空Nは減衰 (10/9/8%)、空前・空上は多段、空後はチップ (14%)。
              nair: { damage: 10, damageFalloff: [{ damage: 9, fromF: 14 }, { damage: 8, fromF: 16 }], startup: fighterFr(8), active: fighterFr(15), recovery: fighterFr(22), landingLagF: 9, autocancel: [[1, 7], [35, Infinity]], baseKb: 240, growthKb: 2.8, lift: 120, reach: 40, radius: 36 }, // 10/9/8% (時間減衰で近似)。判定 F8-11/14-15/16-22・総 45F。AC 1-7/35+ (138。MOVE_ASSIGN P0-2)
              fair: { damage: 12.8, startup: fighterFr(6), active: fighterFr(26), recovery: fighterFr(27), landingLagF: 14, autocancel: [[47, Infinity]], baseKb: 240, growthKb: 2.8, lift: 120, hits: [{ damage: 3, startupF: 6, activeF: 2 }, { damage: 1.6, startupF: 12, activeF: 2 }, { damage: 1.6, startupF: 18, activeF: 2 }, { damage: 1.6, startupF: 24, activeF: 2 }, { damage: 5, startupF: 30, activeF: 2 }] }, // 初段 3% (F6-7) + 多段 1.6%×3 + 最終 5% (F30-31) = 12.8%。総 59F・着地隙 14F。AC 47+ (138。MOVE_ASSIGN P0-2)
              bair: { damage: 12, tip: 14, tipFrames: [9, 10], damageFalloff: [{ damage: 9, fromF: 11 }], startup: fighterFr(9), active: fighterFr(6), recovery: fighterFr(26), landingLagF: 14, autocancel: [[1, 8], [42, Infinity]], baseKb: 260, growthKb: 3.0, lift: 120, reach: 50, radius: 34 }, // クリーン 12/14% (F9-10) / 遅れ 9% (F11-14)。総 41F・着地隙 14F。AC 1-8/42+ (138。MOVE_ASSIGN P0-2)
              uair: { damage: 10.6, startup: fighterFr(5), active: fighterFr(13), recovery: fighterFr(21), landingLagF: 18, autocancel: [[1, 2], [34, Infinity]], baseKb: 240, growthKb: 2.8, lift: 220, hits: [{ damage: 3, startupF: 5, activeF: 2 }, { damage: 1.2, startupF: 7, activeF: 2, hitstunMod: -102 }, { damage: 1.2, startupF: 10, activeF: 2, hitstunMod: -102 }, { damage: 1.2, startupF: 13, activeF: 2, hitstunMod: -102 }, { damage: 4, startupF: 16, activeF: 2 }] }, // 初段 3% (F5) + 多段 1.2%×3 (F7/10/13) + 最終 4% (F16-17) = 10.6%。多段は UFD 1.2% 採用 (Dragdown は 1.3%)。総 39F・着地隙 18F。AC 1-2/34+ (138。MOVE_ASSIGN P0-2)。連携段のヒットストゥン補正 −102F (S-HM1。本家 Hitstun 表。連携が途切れないための負の補正)
              dair: { damage: 10, tip: 14, spike: true, meteorFrames: [19, 21], meteorDamage: 14, startup: fighterFr(17), active: fighterFr(7), recovery: fighterFr(24), landingLagF: 12, autocancel: [[1, 3], [34, Infinity]], baseKb: 280, growthKb: 3.2, lift: 60, reach: 34, radius: 38 }, // 序盤 10% (F17-18) / クリーン 14% メテオ (F19-21) / 終盤 10% (F22-23)。総 48F・着地隙 12F。AC 1-3/34+ (138。MOVE_ASSIGN P0-2)
          },
          specials: {
              // 通常必殺: チャージショット。B 長押しでため、離すと発射。
              // フルチャージは 125F / 28%。ダメージは 5%→28% に線形補間 (engine 側)。
              // ため中の被弾でチャージは全損する。フルチャージ時は発生 16F / 総 60F。
              // 無ため総 44F (138。エンジン fighterAttackDefOf の上書きも recovery 27F→40F に要変更)。
              neutral: { name: "チャージショット", desc: "ためて撃つ強力な弾。フルチャージは 28%", behavior: "chargeShot", damage: 5, baseKb: 200, growthKb: 2.0, lift: 100, startup: fighterFr(3), active: fighterFr(1), recovery: fighterFr(40), reach: 34, radius: 22, projectile: "chargeShot", projSpeed: 700, projGravity: 0 },
              // 横必殺: ミサイル。チルト入力でホーミングミサイル (8%、85F まで操舵)、
              // スマッシュ入力でスーパーミサイル (12%、直線・シールド削り 15)。
              side: { name: "ミサイル", desc: "追尾するミサイル。スマッシュ入力でスーパーミサイル", behavior: "homingMissile", damage: 8, baseKb: 280, growthKb: 3.0, lift: 120, startup: fighterFr(18), active: fighterFr(1), recovery: fighterFr(35), reach: 34, radius: 22, projectile: "homingMissile", projSpeed: 520, projGravity: 0 },
              // 上必殺: スクリューアタック。地上版は発生 4F / 判定 23F / 総 40F、
              // 空中版は発生 5F / 判定 24F / 総 49F / 12×1%。無敵は engine 側。
              up: { shieldBonus: 3, name: "スクリューアタック", desc: "回転しながら上昇する多段攻撃", behavior: "screwAttack", damage: 3, baseKb: 300, growthKb: 3.0, lift: 200, startup: fighterFr(4), active: fighterFr(23), recovery: fighterFr(13), landingLagF: 24, reach: 34, radius: 44, hits: [{ damage: 3, startupF: 4, activeF: 3, fixedKb: 200 }, { damage: 1, startupF: 7, activeF: 5, fixedKb: 180 }, { damage: 1, startupF: 12, activeF: 3, fixedKb: 100 }, { damage: 1, startupF: 15, activeF: 10, fixedKb: 40 }, { damage: 2, startupF: 25, activeF: 2, angleDeg: 70 }] }, // 地上版は本家の窓表に組み替え (S-RF1。Dragdown: 初段 F4-6・200、2段目 F7-11・180、3段目 F12-14・100、4段目 F15-24・40、〆 F25-26 は通常ふっとび。合計 8%)。空中版は engine 側で 12×1% (初段 115・多段 70)。C-SA13: フィニッシャー 70° (UFD。地上・空中両版。engine 側の空中版ヒットにも 70° を付ける。旧は角度未設定で実効約 40-45°)
              // 下必殺: ボム。発生 11F、信管 83F、爆発 5%。ボムジャンプは engine 側。
              // 接触 4% は爆発 5% に折り込む (近似値（未確認）)。地上総 47F / 空中総 48F。
              down: { name: "ボム", desc: "モーフボールになってボムを置く", behavior: "samusBomb", damage: 5, baseKb: 220, growthKb: 2.0, lift: 120, startup: fighterFr(11), active: fighterFr(1), recovery: fighterFr(35), reach: 34, radius: 22, projectile: "bomb", projSpeed: 0, projGravity: 900 },
          },
      },
      yoshi: {
          id: "yoshi", name: "ヨッシー", nameEn: "Yoshi", desc: "二段ジャンプアーマーとタマゴの万能ファイター。",
          // 本家数値 (SmashWiki / UFD): 体重 104、走行 2.046、歩行 1.208、初速 1.98、
          // 空中速度 1.344、落下速度 1.29、重力 0.08、フルジャンプ 29.43、2段ジャンプ 33.52。
          weight: 104, walkSpeed: 1.03, runSpeed: 1.74, dashSpeed: 1.68, traction: 2280, airSpeed: 1.143, airAccel: 2057, dashFrames: 14, fallSpeed: 0.86, jumpVel: -836, doubleJumpVel: -999, shortJumpMult: 0.632, gravity: 0.92, jumps: 1,
          canWallJump: false,
          dodges: { spot: [21, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [58, 3, 30] },
          // S-M4 (2026-11-17・manifest 136): 方向別空中回避の総F (UFD)。スポット回避の
          // 総Fも本家値 21F に訂正 (旧 26F は誤り)。
          airDodgeDirTotals: { down: 79, diagDown: 89, side: 107, diagUp: 116, up: 130 },
          dodgeStale: { spot: 26, rollFwd: 35, rollBack: 40, air: 63 },
          w: 46, h: 89, // h 64→89: Tuen 身長 4.4u × 20.26 (マリオ 78 基準)。旧 64 は小さすぎた (当たり判定が本家よりかなり小さい)。ただしヨッシーは姿勢が低いキャラのため、ECB 高さでの再確認が望ましい。w 52→46: 196Z3 項目12 (CHAR_SIZES_GRABS 推奨値の段階的適用。シールド半径が最小で過小評価の疑いのため 42 ではなく 46 で様子を見る)
          // つかみ (舌。S-M4・MOVE_ASSIGN P1-1): 本家は舌が長く、立ち 243px。
          // ダッシュ／ピボットは立ちからの比率 (243/112 = 2.17) で換算した近似値（未確認）。
          grabReach: { stand: 243, dash: 263, pivot: 365 },
          // 床起き上がり攻撃 (Dragdown): 仰向け 7% F14-21・総 45F、うつ伏せ 7% F14-25・総 45F。
          getupAttack: { back: { damage: 7, startF: 14, endF: 21, totalF: 45 }, front: { damage: 7, startF: 14, endF: 25, totalF: 45 } },
          // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 19F・後転 24F、うつ伏せ 前転 14F・後転 29F。
          getupRollIntang: { back: { fwd: 19, back: 24 }, front: { fwd: 14, back: 29 } },
          // 弱の連段 (S-M8。UFD): 弱1 3.0% F3・総 17F (F6 から弱2へ)、弱2 4.0% F3-4・総 19F。
          jabChain: { stages: [{ damage: 3.0, startupF: 3, activeF: 1, recoveryF: 13, chainFromF: 6 }, { damage: 4.0, startupF: 3, activeF: 2, recoveryF: 14 }] },
          colors: { main: "#3fae4a", dark: "#237a2e", light: "#8ce99a", accent: "#ff6b35", skin: "#fff3e0" },
          // カラー8色 (196F。SmashWiki 準拠: ヨッシーストーリーの体色バリエーション 緑/赤/青/黄/ピンク/水色/紫/黒)。
          palettes: [{ name: "緑", filter: "", main: "#3fae4a" }, { name: "赤", filter: "hue-rotate(235deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(95deg)", main: "#2563eb" }, { name: "黄", filter: "hue-rotate(284deg)", main: "#ffd60a" }, { name: "ピンク", filter: "hue-rotate(215deg)", main: "#ff8fb3" }, { name: "水色", filter: "hue-rotate(81deg)", main: "#4dabf7" }, { name: "紫", filter: "hue-rotate(136deg)", main: "#7c3aed" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }],
          moves: {
              jab: { damage: 3, startup: fighterFr(3), active: fighterFr(1), recovery: fighterFr(13), reach: 38, radius: 30 }, // 2連ジャブ (弱1 3.0% F3・総 17F、弱2 4.0% F3-4・総 19F)。連段は jabChain で実装 (S-M8)。
              ftilt: { damage: 8, startup: fighterFr(5), active: fighterFr(3), recovery: fighterFr(21), baseKb: 393, growthKb: 2.83, angleDeg: 88, lift: 120, reach: 44, radius: 32 }, // 本家: 8%・BKB 60・KBG 75・固定角 88°/85°（エンジンに角度経路なしのため未反映）→ 比率法 393/2.83。発生 5F。総 29F
              utilt: { damage: 7, startup: fighterFr(8), active: fighterFr(4), recovery: fighterFr(19), baseKb: 240, growthKb: 2.6, lift: 200, reach: 34, radius: 38 }, // 発生 8F。総 31F
              dtilt: { damage: 5, damageFalloff: [{ damage: 4, fromF: 10 }], startup: fighterFr(8), active: fighterFr(4), recovery: fighterFr(11), baseKb: 220, growthKb: 2.4, lift: 80, reach: 44, radius: 30 }, // 5/4.5/4% (中間 4.5% は未再現)。総 23F
              dash: { shieldBonus: 1, damage: 11, angleDeg: 65, baseKb: 524, growthKb: 2.21, startup: fighterFr(10), active: fighterFr(11), recovery: fighterFr(19), lift: 150, reach: 48, radius: 34, hits: [{ damage: 11, startupF: 10, activeF: 3, angleDeg: 65, baseKb: 524, growthKb: 2.21 }, { damage: 8, startupF: 13, activeF: 8, angleDeg: 65, baseKb: 523, growthKb: 1.66 }] }, // 前半 11% F10-12 / 後半 8% F13-20 (S-M7。本家)。総 40F 維持。196Z3 5-3: 角度 65°・BKB90/KBG45/44 → 比率法 524/2.21・523/1.66 (Dragdown。シールドストゥンは未確認のため m=1.0)
              fsmash: { damage: 14, tip: 15.5, startup: fighterFr(14), active: fighterFr(4), recovery: fighterFr(34), baseKb: 400, growthKb: 4.4, lift: 200, reach: 56, radius: 36 }, // 発生 14F。総 52F
              usmash: { damage: 12, tip: 14, startup: fighterFr(11), active: fighterFr(4), recovery: fighterFr(31), baseKb: 380, growthKb: 4.2, lift: 280, reach: 34, radius: 44 }, // 発生 11F。総 46F
              dsmash: { damage: 12, startup: fighterFr(7), active: fighterFr(18), recovery: fighterFr(24), baseKb: 360, growthKb: 4.1, lift: 180, reach: 50, radius: 34 }, // 前 12% (後ろ 10%・F22 は未再現)。総 49F
              // 空中攻撃: 空Nは減衰、空前はチップメテオ、空後は 3 段、空下は多段 13 ヒット。
              nair: { damage: 10, damageFalloff: [{ damage: 7, fromF: 5 }, { damage: 5, fromF: 12 }], startup: fighterFr(3), active: fighterFr(16), recovery: fighterFr(25), landingLagF: 7, autocancel: [[1, 2], [38, Infinity]], baseKb: 240, growthKb: 2.8, lift: 120, reach: 40, radius: 36 }, // 196A: 10% F3-4 / 7% F5-11 / 5% F12-25 (UFD。旧 fromF 8/14 は誤り)。AC 1-2/38+ (UFD。旧は欠落)。総 44F
              fair: { damage: 15, tip: 14, spike: true, meteorFrames: [16, 17], meteorDamage: 14, startup: fighterFr(16), active: fighterFr(5), recovery: fighterFr(22), landingLagF: 12, autocancel: [[1, 3], [40, Infinity]], baseKb: 280, growthKb: 3.2, lift: 120, reach: 48, radius: 34 }, // 内側 15%・メテオ 14% (F16–17)。総 43F。着地隙 12F (S-M12。本家。旧 9F は 3F 短い)。AC 1-3/40+ (S-M12。本家)
              bair: { damage: 12.5, startup: fighterFr(11), active: fighterFr(9), recovery: fighterFr(35), landingLagF: 11, autocancel: [[1, 5], [44, Infinity]], baseKb: 240, growthKb: 2.8, lift: 120, hits: [{ damage: 3.5, startupF: 11, activeF: 2 }, { damage: 3.5, startupF: 14, activeF: 2 }, { damage: 5.5, startupF: 18, activeF: 2 }] }, // 3.5/3.5/5.5% (F11/14/18)。総 55F。着地隙 11F (S-M12。本家。旧 10F は 1F 短い)。AC 1-5/44+ (S-M12。本家)
              uair: { damage: 12, startup: fighterFr(5), active: fighterFr(5), recovery: fighterFr(26), landingLagF: 8, autocancel: [[1, 4], [31, Infinity]], baseKb: 250, growthKb: 3.0, lift: 240, reach: 34, radius: 38 }, // 発生 5F。総 36F。AC 1-4/31+ (S-M12。本家)
              dair: { damage: 25, startup: fighterFr(16), active: fighterFr(26), recovery: fighterFr(14), landingLagF: 17, autocancel: [[50, Infinity]], baseKb: 240, growthKb: 2.8, lift: 120, landingHit: { damage: 1, radius: 60 }, hits: [{ damage: 2.3, startupF: 16, activeF: 2 }, { damage: 1.8, startupF: 18, activeF: 2 }, { damage: 2.3, startupF: 20, activeF: 2 }, { damage: 1.8, startupF: 22, activeF: 2 }, { damage: 2.3, startupF: 24, activeF: 2 }, { damage: 1.8, startupF: 26, activeF: 2 }, { damage: 1.9, startupF: 28, activeF: 2 }, { damage: 1.4, startupF: 30, activeF: 2 }, { damage: 1.9, startupF: 32, activeF: 2 }, { damage: 1.4, startupF: 34, activeF: 2 }, { damage: 1.9, startupF: 36, activeF: 2 }, { damage: 1.4, startupF: 38, activeF: 2 }, { damage: 2.8, startupF: 41, activeF: 1 }] }, // 多段 前半 2.3/1.8%×6 + 後半 1.9/1.4%×6 + 最終 2.8% (F41) = 25.0% + 着地 1%。発生フレームは近似値（未確認）。総 56F。着地隙 17F (S-M12。本家。旧 12F は 5F 短い)。AC 50+ (S-M12。本家。初期窓は報告書に無しのため後期窓のみ)
          },
          specials: {
              // 通常必殺: タマゴ産み。発生 19F、接続窓 19–22F、飲み込みダメージ 7%。
              // 成功時は総 62F、空振りは総 41F (engine 側で totalOverride)。
              neutral: { name: "タマゴ産み", desc: "相手をタマゴにしてしまう", behavior: "eggLay", damage: 7, baseKb: 0, growthKb: 0, lift: 0, startup: fighterFr(19), active: fighterFr(4), recovery: fighterFr(19), reach: 70, radius: 40 },
              // 横必殺: タマゴ転がし。発生 32F (MOVE_ASSIGN P1-1・UFD。旧 21F は誤り)、総 191F。接触ダメージ 10+速度。
              // 速度は 0.9 単位/F から +0.05/F、上限 4.0 (engine 側)。
              side: { name: "タマゴ転がし", desc: "タマゴになって転がる", behavior: "eggRoll", damage: 10, baseKb: 280, growthKb: 3.0, lift: 120, startup: fighterFr(32), active: fighterFr(159), recovery: fighterFr(0), reach: 40, radius: 40 },
              // 上必殺: タマゴ投げ。空中で使うとホップで上昇する (最大 3 回、engine 側)。
              // タマゴの角度は上 90° / 下 18° / それ以外 58°。速度 700 は近似値（未確認）。
              up: { name: "タマゴ投げ", desc: "タマゴを投げてホップで復帰", behavior: "eggThrow", damage: 6, baseKb: 260, growthKb: 2.8, lift: 160, startup: fighterFr(16), active: fighterFr(2), recovery: fighterFr(37), reach: 34, radius: 28, projectile: "egg", projSpeed: 700, projGravity: 900 }, // 発生 16F・総 55F (MOVE_ASSIGN P1-1・UFD。旧 14/42F は誤り)
              // 下必殺: ヨッシーボム。発生 7F、判定 40F、総 77F。跳びヒット 4% (F7)、
              // 落下ヒット 地上 15% (F27〜) / 空中 12% (F19〜)、着地ヒット 4%。
              down: { name: "ヨッシーボム", desc: "跳んで落下する爆発攻撃", behavior: "yoshiBomb", damage: 12, baseKb: 300, growthKb: 3.2, lift: 160, startup: fighterFr(7), active: fighterFr(40), recovery: fighterFr(30), landingLagF: 39, reach: 34, radius: 48, landingHit: { damage: 4, radius: 60 } },
          },
      },
      marth: {
          id: "marth", name: "マルス", nameEn: "Marth", desc: "剣先 (チップ) が命の剣士。遠くから一撃で決める。",
          // 本家数値 (SmashWiki / UFD): 体重 90、走行 1.964、歩行 1.575、初速 2.25、
          // 空中速度 1.08、落下速度 1.58、重力 0.075、フルジャンプ 28.5、2段ジャンプ 28.5。
          weight: 90, walkSpeed: 1.34, runSpeed: 1.67, dashSpeed: 1.92, traction: 2740, airSpeed: 0.917, airAccel: 1679, dashFrames: 10, fallSpeed: 1.05, jumpVel: -780, doubleJumpVel: -780, gravity: 0.86, jumps: 1,
          canWallJump: false,
          dodges: { spot: [20, 3, 17], rollFwd: [29, 4, 15], rollBack: [34, 5, 16], air: [52, 3, 29] },
          // S-M4 (2026-11-17・manifest 136): 方向別空中回避の総F (UFD)。スポット回避の
          // 総Fも本家値 20F に訂正 (旧 25F は誤り)。
          airDodgeDirTotals: { down: 69, diagDown: 79, side: 85, diagUp: 99, up: 116 },
          dodgeStale: { spot: 25, rollFwd: 34, rollBack: 39, air: 57 },
          w: 63, h: 95, // h 88→95: Tuen 身長 4.7u × 20.26 (マリオ 78 基準)。w 54→63: 196Z3 項目12 (CHAR_SIZES_GRABS 推奨値。つかみ実効リーチの是正。§51 ドルフィンの根元判定にも影響)
          grabReach: { stand: 103, dash: 116, pivot: 154 }, // 本家 UFD/SmashWiki: 立ち 11.0u / ダッシュ 12.4u (8.0.0 で射程強化) / ピボット 16.5u (2026-11-18 調査)
          // 床起き上がり攻撃 (Dragdown): 仰向け 7% F16-24・総 45F、うつ伏せ 7% F16-23・総 45F。
          getupAttack: { back: { damage: 7, startF: 16, endF: 24, totalF: 45 }, front: { damage: 7, startF: 16, endF: 23, totalF: 45 } },
          // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 19F・後転 19F、うつ伏せ 前転 19F・後転 24F。
          getupRollIntang: { back: { fwd: 19, back: 19 }, front: { fwd: 19, back: 24 } },
          // 弱の連段 (S-M8。UFD): 弱1 3.0% (近) / 5.0% (先端) F5-6・総 25F (F11 から弱2へ)、弱2 4.0% (近) / 6.0% (先端) F4-5・総 28F。
          jabChain: { stages: [{ damage: 3.0, startupF: 5, activeF: 2, recoveryF: 18, chainFromF: 11, tip: 5.0 }, { damage: 4.0, startupF: 4, activeF: 2, recoveryF: 22, tip: 6.0 }] },
          colors: { main: "#2b5f9e", dark: "#1a3a66", light: "#7aa5d6", accent: "#c9a227", skin: "#ffcf9e" },
          // カラー8色 (196F)。
          palettes: [{ name: "青", filter: "", main: "#2b5f9e" }, { name: "赤", filter: "hue-rotate(148deg)", main: "#e52521" }, { name: "緑", filter: "hue-rotate(278deg)", main: "#2f9e44" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "紫", filter: "hue-rotate(49deg)", main: "#7c3aed" }, { name: "金", filter: "hue-rotate(191deg)", main: "#d4a017" }, { name: "ピンク", filter: "hue-rotate(128deg)", main: "#ff8fb3" }],
          moves: {
              jab: { effect: "slash", damage: 3, tip: 5, startup: fighterFr(5), active: fighterFr(2), recovery: fighterFr(18), reach: 44, radius: 30 }, // 2連ジャブ (弱1 3/5% F5-6・総 25F、弱2 4/6% F4-5・総 28F)。連段は jabChain で実装 (S-M8)。
              ftilt: { effect: "slash", damage: 9, tip: 12, startup: fighterFr(8), active: fighterFr(4), recovery: fighterFr(21), baseKb: 228, growthKb: 2.91, angleDeg: 361, lift: 120, reach: 50, radius: 32 }, // 本家: 根元 9%・先端 12%・361°・BKB 30/55・KBG 70/85 → 根元基準で比率法 228/2.91（先端は TIPPER_KB 55/30・85/70 が engine 側で適用）。発生 8F・持続 F8-11。総 33F
              utilt: { effect: "slash", damage: 6, tip: 10, startup: fighterFr(6), active: fighterFr(7), recovery: fighterFr(20), baseKb: 444, growthKb: 3.03, lift: 200, reach: 36, radius: 38 }, // 6/10% (12.0.0 で先端 9%→10% に強化。旧 tip 9 は 12.0.0 以前の値で誤り)。根元 BKB 65／KBG 100 → 比率法 444／3.03 (旧 240／2.6 はレガシー)。持続 F6-12 (クリーン F6-8 + 残存 F9-12。後半は BKB 52 でやや弱いが単発モデルのためクリーン値で近似)。体 5% 段は未再現 (3ゾーン非対応。ダッシュ中間 10% と同じ扱い)。総 33F
              dtilt: { effect: "slash", damage: 7, tip: 10, startup: fighterFr(7), active: fighterFr(2), recovery: fighterFr(14), baseKb: 252, growthKb: 1.36, lift: 80, reach: 52, radius: 30 }, // 根元 BKB 40／KBG 40 → 比率法 252／1.36 (旧 220／2.4 はレガシー)。発生 7F。総 23F
              dash: { shieldBonus: 1, effect: "slash", damage: 9, tip: 13, angleDeg: 361, startup: fighterFr(13), active: fighterFr(4), recovery: fighterFr(32), baseKb: 245, growthKb: 2.49, lift: 150, reach: 50, radius: 32 }, // 9/10/13% (中間 10% は未再現)。剣部分 BKB 35／KBG 60 → 比率法 245／2.49 (旧 280／3.0 はレガシー)。持続 F13-16。総 49F。196Z3 5-3: 角度は体 361° (桜井角度。先端/根元 45° は tip 機構に段別角度がないため未表現)
              fsmash: { effect: "slash", damage: 13, tip: 18, startup: fighterFr(10), active: fighterFr(4), recovery: fighterFr(37), baseKb: 329, growthKb: 4.25, lift: 200, reach: 58, radius: 36 }, // 根元 BKB 48／KBG 75 → 比率法 329／4.25 (旧 390／4.3 はレガシー)。発生 10F。総 51F
              usmash: { effect: "slash", damage: 16, startup: fighterFr(13), active: fighterFr(5), recovery: fighterFr(40), baseKb: 327, growthKb: 5.09, lift: 280, hits: [{ damage: 3, startupF: 13, activeF: 2, indirect: true, angleDeg: 125 }, { damage: 13, startupF: 13, activeF: 5, tip: 17, angleDeg: 89 }] }, // 地上すくい 3% + 剣 13/17% (チップ 17%)。剣は F13-17 (5F)。剣 BKB 45／KBG 90 → 比率法 327／5.09 (旧 380／4.2 はレガシー)。総 58F。すくいのみ間接 (S-PR2: パリィ時 +2F)。C-M6: すくい部 125°・ブレード部 89° (UFD。旧は角度未設定で実効約 40-49°)
              dsmash: { effect: "slash", damage: 8, tip: 12, startup: fighterFr(6), active: fighterFr(2), recovery: fighterFr(47), baseKb: 360, growthKb: 4.1, lift: 180, reach: 50, radius: 34, backDamage: 12, backFrames: [21, 23], backTip: 17 }, // 前 8/12% F6-7 / 後ろ 12% F21-23・先端 17% (138: 後ろを追加。後ろ先端は backTip)。総 55F
              // 空中攻撃: 空Nは 2 段、空前・空後・空上はチップ、空下は F11 の 1F だけメテオ。
              nair: { effect: "slash", damage: 10.5, startup: fighterFr(6), active: fighterFr(16), recovery: fighterFr(27), landingLagF: 7, autocancel: [[47, Infinity]], baseKb: 240, growthKb: 2.8, lift: 120, hits: [{ damage: 3.5, startupF: 6, activeF: 2, tip: 5.0 }, { damage: 7, startupF: 15, activeF: 7, tip: 9.5 }] }, // 1段目 3.5/5% F6-7 + 2段目 7/9.5% (F15-21)。判定 F6-21・総 49F・着地隙 7F・AC F47〜 (UFD)。
              fair: { effect: "slash", damage: 8, tip: 11.5, startup: fighterFr(6), active: fighterFr(3), recovery: fighterFr(28), landingLagF: 10, autocancel: [[36, Infinity]], baseKb: 291, growthKb: 3.0, lift: 120, reach: 52, radius: 32 }, // 根元 BKB 40／KBG 80 → 比率法 291／3.00 (旧 250／3.0 はレガシー)。発生 6F・持続 F6-8。総 37F・着地隙 10F・AC F36〜
              bair: { effect: "slash", damage: 9, tip: 12.5, startup: fighterFr(7), active: fighterFr(5), recovery: fighterFr(27), landingLagF: 10, autocancel: [[1, 2], [32, Infinity]], baseKb: 296, growthKb: 3.5, lift: 120, reach: 50, radius: 32 }, // 根元 BKB 40／KBG 85 → 比率法 296／3.50 (旧 260／3.0 はレガシー)。発生 7F・持続 F7-11。総 39F・着地隙 10F・AC F1-2・F32〜
              uair: { effect: "slash", damage: 9.5, tip: 13, startup: fighterFr(5), active: fighterFr(5), recovery: fighterFr(35), landingLagF: 8, autocancel: [[1, 2], [38, Infinity]], baseKb: 291, growthKb: 3.45, lift: 240, reach: 34, radius: 38 }, // 根元 BKB 40／KBG 80 → 比率法 291／3.45 (旧 250／3.0 はレガシー)。発生 5F・持続 F5-9。総 45F・着地隙 8F・AC F1-2・F38〜
              dair: { effect: "slash", damage: 12, tip: 14, spike: true, meteorFrames: [11, 11], meteorDamage: 15, startup: fighterFr(9), active: fighterFr(5), recovery: fighterFr(45), landingLagF: 14, autocancel: [[1, 2], [55, Infinity]], baseKb: 228, growthKb: 3.67, lift: 60, reach: 34, radius: 38 }, // 12/14/15% (メテオ 15% はチップと同窓のため meteorDamage は現行エンジンでは tip に吸収される)。根元 BKB 30／KBG 70 → 比率法 228／3.67 (旧 280／3.2 はレガシー)。持続 F9-13。総 59F・AC F1-2・F55〜
          },
          specials: {
              // 通常必殺: シールドブレイカー。B 長押しでため、フルは 60F。
              // 未ため 8/9% → フル直前 17.44/19.62% → フル 22/24%。シールド削り 25→50。
              neutral: { effect: "slash", name: "シールドブレイカー", desc: "ためて放つ剣の一閃。シールドを砕く", behavior: "shieldBreaker", damage: 8, tip: 9, baseKb: 247, growthKb: 3.37, lift: 120, startup: fighterFr(8), active: fighterFr(2), recovery: fighterFr(29), reach: 52, radius: 34, shieldBonus: 25 }, // 根元 BKB 30／KBG 90 → 比率法 247／3.37 (旧 300／3.2 はレガシー)。放した後の持続 F8-9 (2F。本家通り。旧 4F は 2F 長かった)。総 39F
              // 横必殺: ダンシングブレイド。4 段の入力チェーン (各段の分岐・窓は danceStages)。
              // 1 段目: 2.5/3.0%・発生 9F・総 39F (空中 29F)。移行窓 12–30F。
              side: { shieldBonus: 1,
                  effect: "slash", name: "ダンシングブレイド", desc: "4 段の連続斬撃。方向で分岐する", behavior: "dancingBlade", damage: 2.5, tip: 3, baseKb: 200, growthKb: 2.0, lift: 60, startup: fighterFr(9), active: fighterFr(3), recovery: fighterFr(27), reach: 56, radius: 34, chainWindow: [12, 30],
                  danceStages: [
                      // 2 段目 (移行窓 8–29F)。下段はなく、下入力時は中立段になる。
                      {
                          neutral: { effect: "slash", name: "ダンシングブレイド 2 段目", desc: "中立", behavior: "dancingBlade", damage: 2.5, tip: 3, baseKb: 200, growthKb: 2.0, lift: 60, startup: fighterFr(5), active: fighterFr(3), recovery: fighterFr(30), reach: 56, radius: 34 },
                          up: { effect: "slash", name: "ダンシングブレイド 2 段目 (上)", desc: "上", behavior: "dancingBlade", damage: 2.5, tip: 3, baseKb: 200, growthKb: 2.0, lift: 60, startup: fighterFr(4), active: fighterFr(4), recovery: fighterFr(30), reach: 56, radius: 34 },
                          chainWindow: [8, 29],
                      },
                      // 3 段目 (移行窓 7–24F。中立 7F・上/下 8F は近似値（未確認）)。
                      {
                          neutral: { effect: "slash", name: "ダンシングブレイド 3 段目", desc: "中立", behavior: "dancingBlade", damage: 3, tip: 4, baseKb: 200, growthKb: 2.0, lift: 60, startup: fighterFr(4), active: fighterFr(3), recovery: fighterFr(36), reach: 56, radius: 34 },
                          up: { effect: "slash", name: "ダンシングブレイド 3 段目 (上)", desc: "上", behavior: "dancingBlade", damage: 3, tip: 4, baseKb: 200, growthKb: 2.0, lift: 60, startup: fighterFr(5), active: fighterFr(3), recovery: fighterFr(35), reach: 56, radius: 34 },
                          down: { effect: "slash", name: "ダンシングブレイド 3 段目 (下)", desc: "下", behavior: "dancingBlade", damage: 3, tip: 4, baseKb: 200, growthKb: 2.0, lift: 60, startup: fighterFr(5), active: fighterFr(3), recovery: fighterFr(35), reach: 56, radius: 34 },
                          chainWindow: [7, 24],
                      },
                      // 4 段目 (最終段)。中立 4/6%・発生 7F・総 55F、上 5/7%・発生 6F・総 44F、
                      // 下は多段 2%×4 + 最終 4/5%・発生 7F・総 74F。
                      {
                          neutral: { effect: "slash", name: "ダンシングブレイド 4 段目", desc: "中立", behavior: "dancingBlade", damage: 4, tip: 6, baseKb: 495, growthKb: 2.34, lift: 80, startup: fighterFr(7), active: fighterFr(3), recovery: fighterFr(45), reach: 56, radius: 34 }, // 根元 BKB 74／KBG 103 → 比率法 495／2.34 (旧 220／2.2 はレガシー)。
                          up: { effect: "slash", name: "ダンシングブレイド 4 段目 (上)", desc: "上", behavior: "dancingBlade", damage: 5, tip: 7, baseKb: 220, growthKb: 2.2, lift: 80, startup: fighterFr(6), active: fighterFr(5), recovery: fighterFr(33), reach: 56, radius: 34 },
                          down: { effect: "slash", name: "ダンシングブレイド 4 段目 (下)", desc: "下", behavior: "dancingBlade", damage: 2, baseKb: 200, growthKb: 2.0, lift: 60, startup: fighterFr(7), active: fighterFr(15), recovery: fighterFr(52), reach: 56, radius: 34, hits: [{ damage: 2, startupF: 7, activeF: 2, carry: true }, { damage: 2, startupF: 10, activeF: 2, carry: true }, { damage: 2, startupF: 13, activeF: 2, carry: true }, { damage: 2, startupF: 16, activeF: 2, carry: true }, { damage: 4, startupF: 19, activeF: 3, tip: 5 }] }, // 下 4 段目は多段 2%×4 + 最終 4/5%。ループ段は carry で相手を攻撃者中心へ吸着させ、最終段まで届かせる (本家は多段で相手をその場に留める)。
                          chainWindow: [0, 0],
                      },
                  ],
              },
              // 上必殺: ドルフィンスラッシュ。発生 5F / 判定 7F / 総 39F。11% → 7% に減衰。
              // 無敵は engine 側 (地上 4–5F / 空中 1–5F)。総 39F は FightCore・GIF (UFD は総F無し)。
              up: { effect: "slash", name: "ドルフィンスラッシュ", desc: "剣を振り上げて上昇する", behavior: "dolphinSlash", damage: 11, baseKb: 300, growthKb: 3.2, lift: 200, angleDeg: 361, rootAngleDeg: 76, tipFrom: 68, startup: fighterFr(5), active: fighterFr(7), recovery: fighterFr(27), landingLagF: 24, reach: 34, radius: 44, damageFalloff: [{ damage: 7, fromF: 7 }] }, // 先端 361° (桜井角度)・根元 76°。境界は中心間 68px (196Z3 §51。旧 50px は押し出し後の最小隣接 57.5px を下回り根元が到達不能だった)
              // 下必殺: カウンター。構え 6–27F、総 64F。反撃は max(8%, 1.2×相手の技)。
              // 飛び道具には反応しない (engine 側)。反撃の BKB 90 / KBG 60 は
              // engine 換算した近似値（未確認）を使う。
              down: { effect: "slash", name: "カウンター", desc: "相手の攻撃を受けて反撃する", behavior: "counter", damage: 8, baseKb: 539, growthKb: 2.27, lift: 180, startup: fighterFr(6), active: fighterFr(22), recovery: fighterFr(36), reach: 40, radius: 48 }, // 反撃 BKB 90／KBG 60 → 比率法 539／2.27 (旧 380／4.0 はレガシー)。
          },
      },
  };
  /** スティーブの素材別ダメージ (本家 STEVE_SPEC §5。UFD/Dragdown)。
      [木, 石, 鉄, ダイヤ, 素手, 金]。エンジン側の fighterAttackDefOf がツールの tier から切り替える。
      ここの値は試合中の実ダメージ。CHARACTERS.steve.moves の値は §18 の回帰ガード用の代表値のまま。
      空前・空後・ダッシュは前半|後半の 2 段があり、代表値として空前・空後・ダッシュは
      後半 (強い方) を使う。空前は後半がメテオ 270° (既定の spike)。
      金は「木並み」とする出典もあるが、仕様書 §5 の「金 3.4」を優先する。近似値（未確認）。
      138: 弱・横強・空Nを UFD 通り [3.4, 3.7, 4.0, 4.5, 2.7, 3.4] に訂正
      (旧 [2.7, 3.4, 3.7, 4.0, 2.72, 3.4] は木・石・鉄・ダイヤが 1 段弱かった。MOVE_ASSIGN P0-1)。 */
  const FIGHTER_STEVE_TOOL_DAMAGE = {
      jab: [3.4, 3.7, 4.0, 4.5, 2.7, 3.4],
      ftilt: [3.4, 3.7, 4.0, 4.5, 2.7, 3.4],
      nair: [3.4, 3.7, 4.0, 4.5, 2.7, 3.4],
      utilt: [6.5, 7.15, 7.8, 8.775, 5.2, 6.5],
      uair: [6.5, 7.15, 7.8, 8.775, 5.2, 6.5],
      dash: [10.4, 11.44, 12.48, 14.04, 8.32, 10.4],
      fsmash: [15.0, 16.5, 18.0, 20.25, 12.0, 15.0],
      fair: [12.0, 13.2, 14.4, 16.2, 9.6, 12.0],
      bair: [13.0, 14.3, 15.6, 17.55, 10.4, 13.0],
  };
  /** スティーブの素材別「後半」ダメージ (本家 DATA §6a。ダッシュ攻撃のみ後半が別値)。
      STEVE_TOOL_DAMAGE と同じ [木, 石, 鉄, ダイヤ, 素手, 金] の並び。
      前半に対する比率は全素材で 8.4/10.4 = 0.8077 と一定。 */
  const FIGHTER_STEVE_TOOL_DAMAGE_LATE = {
      dash: [8.4, 9.24, 10.08, 11.34, 6.72, 8.4],
  };
  /** スティーブの金のツール使用時のフレーム (本家 STEVE_SPEC):
      { startupF, totalF }。エンジン側の fighterAttackDefOf が発生・総Fを上書きする
      (recoveryF は totalF − startupF − activeF で再計算する)。 */
  const FIGHTER_STEVE_GOLD_FRAMES = {
      jab: { startupF: 3, totalF: 14 },
      ftilt: { startupF: 3, totalF: 14 },
      nair: { startupF: 3, totalF: 14 },
      utilt: { startupF: 4, totalF: 12 },
      uair: { startupF: 4, totalF: 11 },
      dash: { startupF: 8, totalF: 28 },
      fsmash: { startupF: 10, totalF: 35 },
      fair: { startupF: 8, totalF: 28 },
      bair: { startupF: 12, totalF: 41 },
  };
  const FIGHTER_CHARACTER_LIST = [
      FIGHTER_CHARACTERS.mario, FIGHTER_CHARACTERS.donkeyKong, FIGHTER_CHARACTERS.link,
      FIGHTER_CHARACTERS.samus, FIGHTER_CHARACTERS.yoshi, FIGHTER_CHARACTERS.kirby,
      FIGHTER_CHARACTERS.fox, FIGHTER_CHARACTERS.pikachu, FIGHTER_CHARACTERS.falcon,
      FIGHTER_CHARACTERS.bowser, FIGHTER_CHARACTERS.marth, FIGHTER_CHARACTERS.ganondorf,
      FIGHTER_CHARACTERS.krool, FIGHTER_CHARACTERS.steve, FIGHTER_CHARACTERS.kazuya,
  ]; // ファイター番号順 (138。SELECT_AUDIT P0-2。本家: 01 マリオ / 02 DK / 03 リンク / 04 サムス / 06 ヨッシー / 07 カービィ / 08 フォックス / 09 ピカチュウ / 12 ファルコン / 16 クッパ / 23 マルス / 26 ガノン / 72 クルール / 82 スティーブ / 85 カズヤ)
  /** シリーズ (セレクト画面のセル表示用。V-C3)。 */
  const FIGHTER_CHAR_SERIES = {
      mario: "マリオ", link: "ゼルダ", pikachu: "ポケモン", kirby: "カービィ",
      donkeyKong: "ドンキーコング", fox: "スターフォックス", krool: "ドンキーコング",
      steve: "マインクラフト", kazuya: "鉄拳", bowser: "マリオ", ganondorf: "ゼルダ",
      samus: "メトロイド", falcon: "F-ZERO", yoshi: "ヨッシー", marth: "ファイアーエムブレム",
  };
  /** 勝利ポーズの短いラベル (138。RESULTS_REPLAY §B-3。リザルト画面で勝者のポーズ横に表示する。UI 担当が参照)。
      本家の勝利ポーズ (各キャラ 3 種のうち代表的な 1 つ) を短い日本語で。 */
  const FIGHTER_VICTORY_POSES = {
      mario: "帽子を投げてキャッチ",
      donkeyKong: "胸をドンドン叩く",
      link: "剣を振って鞘に収める",
      samus: "アームキャノンを構えて立つ",
      yoshi: "くるくる回って喜ぶ",
      kirby: "くるくる踊る",
      fox: "ブラスターを構えてポーズ",
      pikachu: "飛び跳ねて「ピカ!」",
      falcon: "腕を突き出して決めポーズ",
      bowser: "大きく咆哮する",
      marth: "剣を天に掲げる",
      ganondorf: "腕を組んで不敵に笑う",
      krool: "王冠を直して高笑い",
      steve: "剣を振って構える",
      kazuya: "腕を組んでにらむ",
  };
  function fighterGetCharacter(id) {
      return (id && FIGHTER_CHARACTERS[id]) ?? FIGHTER_CHARACTERS.mario;
  }
  /** 旧3段階 (easy/normal/hard) を 1-9 レベルへ対応付ける。 */
  function fighterCpuLevelToNumber(level) {
      return level === "easy" ? 1 : level === "hard" ? 9 : 5;
  }
  function fighterCpuNumberLabel(level) {
      if (level <= 2)
          return "よわい";
      if (level <= 4)
          return "ふつう";
      if (level <= 6)
          return "つよい";
      if (level <= 8)
          return "とてもつよい";
      return "最強";
  }
  // スマブラ風 対戦アクションのゲームエンジン。
  // 描画から独立した純粋なロジック (固定タイムステップ 120Hz) なので、
  // - ローカル対戦 (2P / CPU)
  // - オンライン対戦 (同じ fighterStepMatch() をサーバー / クライアントで回す)
  // のどちらでもそのまま使える。DOM / Canvas に一切依存しない。
  //
  // キャラクターは任天堂キャラクター (ユーザー承認済み 2026-11-13)。
  // 描画アートはすべてオリジナルの Canvas ベクターアートで、公式素材は使わない。
  // キャラクターデータは src/lib/fighterCharacters.ts。
  //
  // 設計方針:
  // - 物理は 120Hz 固定ステップ。実時間は fighterStepMatch() が吸収する。
  // - 攻撃は「発生 (startup) → 判定 (active) → 硬直 (recovery)」の 3 段。
  // - ダメージ % が高いほど吹っ飛びが大きくなる (本家と同じ考え方)。
  // - ストック制。場外に出たら 1 ストック失って復帰する。
  // - スマッシュ攻撃はため可能 (押し続けるとため、離すと発射。短く押すと弱攻撃)。
  // - シールド・回避 (横回避/その場回避/空中回避)・つかみ・投げ・がけつかまり・
  //   ヒットラグ・ベクトル変更 (DI)・飛び道具・反射など、本家の細部を再現する。
  //
  // スケール (本家準拠の比率で設計):
  // - ワールド 1280x720。メイン足場の上面 y=560 が全ステージ共通の基準。
  // - ファイターの高さはマリオ 78px 基準 (カービィ 56 〜 DK 96)。メイン足場は
  //   約 11 マリオ身長分 (本家の終点は約 16 身長だが、撃墜が起きやすいよう少し狭め)。
  // - 横の足場はメインから 130px 上 (フルジャンプ約 195px で届く)、上の足場は
  //   250px 上 (二段ジャンプ/上必殺ワザ圏内)。
  // - ブラストゾーンはメイン足場の端から横 340px、上 600px、下 560px。
  //   旧版は横 210〜230px・下 340px と近すぎて、崖外に出た瞬間に即死していた
  //   (落下速度 1250px/s に対し下まで 0.27 秒しかなく、横へ戻る暇がない)。
  //   横 300px・下 520px なら 100% 前後でも二段ジャンプ+上必殺ワザで戻れた。
  //   本家は台地幅の 3 倍のブラスト幅 (戦場: 台地 160 に対し左右 ±240、
  //   上 192、下 -140) だが、固定カメラの 1280px ワールドでは本家通りの
  //   3 倍 (左右 ±1400px) にすると撃墜が起きなくなるため、旧値より少し広い
  //   中間値 (340/320/560) に留めていた。2026-11-13 の見直しで上だけ 600px に
  //   引き上げた (旧 320px ではカービィが地上から 3 回跳ぶだけで死に、
  //   上スマッシュも判定が届く前に天井に当たる感覚だったため)。
  //   上方向の撃墜力を保つため、上向きのワザには縦吹っ飛び倍率 vyMult を付けた
  //   (上スマッシュ 2.5・上空中 2.0・上必殺ワザ 2.2・上強攻撃 1.8)。
  //   吹っ飛び速度も本家並みに補正したため (横 0.62→0.9・縦 0.4→0.6)、
  //   中央からのスマッシュでも撃墜するようになった。
  // - フレームデータはすべて 60fps 換算 (1f = 2 ティック)。発生/判定/硬直の
  //   秒数はフレーム数から導く。後隙は recovery に含め、別途の cooldown は
  //   再攻撃の誤爆防止 (0.03秒) のみにした。
  // ステージ寸法ポリシー (2026-11-18 本家照合・改訂):
  // 本家 (SmashWiki / LVD 13.0.1 / Ruben 集計) の単位 u を xcord へ換算する。
  // 幾何 (主足場幅・足場の高さと幅・中心位置) は 5.375 px/u (戦場の下足場
  // 24.119u → 130px・上足場 47.189u → 254px が現行値と一致する既存の較正)。
  // ジャンプ高さは 5.83 px/u (11 キャラの実測で検証済み)。この 8.4% の差は
  // 既存のもので、今回のラウンドでは直さない。
  // ブラストは KO 測定で較正済みの絶対値をアンカーに、本家の「比率」だけを
  // 適用する (真の本家スケールにすると中央前スマの撃墜%が ~70% → ~150% になり、
  // 本家の ~74% と合わないため)。アンカー: 横は終点 240u → 半幅 810px
  // (3.375 px/u)、上は終点 180u → -480 (足場上 1040px、5.778 px/u)、
  // 下は終点 -140u → 1120 (足場下 560px、4.0 px/u)。各ステージは
  //   半幅 = 810 × (本家半幅u / 240)、上端 = 560 - 1040 × (本家上端u / 180)、
  //   下端 = 560 + 560 × (本家下端u / 140)
  // で決める。ブラスト全幅は主足場幅の 1.67〜2.07 倍 (全 9 ステージ)。
  // 上ブラスト -270 は本家の値ではなく (5.83 で 142.4u、5.375 で 154.4u)、
  // §6 のフル復帰 (クルール到達点 minFeet -477) を全ステージで破壊するため採用しない。
  // 上ブラストは全ステージ -480 以下 (クルール到達点 -477 より上) にすること。
  // 変形 (PS2・T&C) と風 (ドリーランド) は fightTime の純粋関数で決定的。
  // 酸 (ブリンスタ) は描画 (192) とセットでないと不公平なため未実装 (残課題)。
  // ヨッシーストーリーは傾斜主足場＋ランドル雲が 1 軸 sine の move 機構で
  // 表現できないため採用せず、夢の泉を harbor に当てた。
  const FIGHTER_STAGES = [
      {
          id: "harbor",
          name: "夢の泉",
          // 本家 Fountain of Dreams: 主足場 154u → 828px。3足場は戦場と同じ配置で、
          // 中央は静止、左右はゆっくり上下する (左 ~53秒・右 ~57秒で往復。本家は
          // 滞留パターンだが sine で近似)。上端で y=310 (上足場の直下)、下端で y=550
          // (主足場の直上まで沈む)。ブラストは本家 192/140/±240u。
          width: 1280,
          height: 720,
          platforms: [
              { x: 226, y: 560, w: 828, h: 160, oneWay: false },
              { x: 321, y: 430, w: 186, h: 18, oneWay: true, move: { axis: "y", amp: 120, period: 53, phase: 0 } },
              { x: 773, y: 430, w: 186, h: 18, oneWay: true, move: { axis: "y", amp: 120, period: 57, phase: -1 } },
              { x: 547, y: 306, w: 186, h: 18, oneWay: true },
          ],
          spawns: [
              { x: 380, y: 480 },
              { x: 900, y: 480 },
          ],
          blast: { left: -170, right: 1450, top: -549, bottom: 1120 },
          theme: "sky",
      },
      {
          id: "skyline",
          name: "タウンアンドシティ",
          // 本家 Town and City: 主足場 165u → 887px。変形ステージ。
          // Town 形 (30秒): 左右の足場は高く (y=306。二段ジャンプが必要な本家通り)、
          // 中央の足場が上下する (10秒周期)。→ 移動 10秒 (主足場のみ。乗っていた
          // ファイターは落下する。本家は乗り手を画面外へ運んで撃墜するが、今回は簡略化)
          // → City 形 (30秒): 2つの足場が横に往復し、中央で出会う (10秒周期・逆位相)。
          // ブラストは本家 195/118/±230u (天井が最も高い)。
          width: 1280,
          height: 720,
          platforms: [
              { x: 197, y: 560, w: 887, h: 160, oneWay: false },
              { x: 321, y: 306, w: 186, h: 18, oneWay: true },
              { x: 773, y: 306, w: 186, h: 18, oneWay: true },
              { x: 547, y: 390, w: 186, h: 18, oneWay: true, move: { axis: "y", amp: 60, period: 10, phase: 0 } },
          ],
          spawns: [
              { x: 430, y: 490 },
              { x: 850, y: 490 },
          ],
          blast: { left: -136, right: 1416, top: -567, bottom: 1032 },
          theme: "sky",
          transform: {
              baseDur: 30,
              forms: [
                  {
                      id: "transit",
                      dur: 10,
                      platforms: [
                          { x: 197, y: 560, w: 887, h: 160, oneWay: false },
                      ],
                  },
                  {
                      id: "city",
                      dur: 30,
                      platforms: [
                          { x: 197, y: 560, w: 887, h: 160, oneWay: false },
                          { x: 332, y: 410, w: 186, h: 18, oneWay: true, move: { axis: "x", amp: 120, period: 10, phase: 0 } },
                          { x: 762, y: 410, w: 186, h: 18, oneWay: true, move: { axis: "x", amp: 120, period: 10, phase: 5 } },
                      ],
                  },
                  {
                      id: "transit",
                      dur: 10,
                      platforms: [
                          { x: 197, y: 560, w: 887, h: 160, oneWay: false },
                      ],
                  },
              ],
          },
      },
      {
          id: "forge",
          name: "ブリンスタ",
          // 本家 Brinstar: 主足場 116u → 624px (全ステージで最狭)。3足場は戦場と同じ
          // 三角配置。ブラストは本家 185/±190u (全幅が最も狭い。早い撃墜のステージ)。
          // 下端は本家データなし (酸が覆うため到達しにくい) ので -140u 相当の 1120 を仮置き。
          // 酸の上昇は描画 (192) とセットでないと不公平なため未実装 (残課題)。
          width: 1280,
          height: 720,
          platforms: [
              { x: 328, y: 560, w: 624, h: 160, oneWay: false },
              { x: 321, y: 430, w: 186, h: 18, oneWay: true },
              { x: 773, y: 430, w: 186, h: 18, oneWay: true },
              { x: 547, y: 306, w: 186, h: 18, oneWay: true },
          ],
          spawns: [
              { x: 360, y: 470 },
              { x: 920, y: 470 },
          ],
          blast: { left: -1, right: 1281, top: -509, bottom: 1120 },
          theme: "ember",
      },
      {
          id: "battlefield",
          name: "戦場",
          // 本家 Battlefield: 主足場 160u → 860px。下足場 y=430 (24.119u)、
          // 上足場 y=306 (47.189u)、幅 186px (34.633u)、中心 ±226px (42.106u)。
          // ブラストは本家 192/140/±240u。
          width: 1280,
          height: 720,
          platforms: [
              { x: 210, y: 560, w: 860, h: 160, oneWay: false },
              { x: 321, y: 430, w: 186, h: 18, oneWay: true },
              { x: 773, y: 430, w: 186, h: 18, oneWay: true },
              { x: 547, y: 306, w: 186, h: 18, oneWay: true },
          ],
          spawns: [
              { x: 380, y: 480 },
              { x: 900, y: 480 },
          ],
          blast: { left: -170, right: 1450, top: -549, bottom: 1120 },
          theme: "sky",
      },
      {
          id: "final",
          name: "終点",
          // 本家 Final Destination: 主足場 160u → 860px (戦場と同じ長さ)。
          // 860 化は §12/§13/§21 の KO 境界を再測定する (本ラウンドで実施)。
          // 上ブラスト -480 は本家 180u (足場上 1040px) そのもの。-270 は本家の値ではなく、
          // §6 のフル復帰 (クルール到達点 minFeet -477) を破壊するため採用しない。
          // ブラストは本家 180/140/±240u。
          width: 1280,
          height: 720,
          platforms: [
              { x: 210, y: 560, w: 860, h: 160, oneWay: false },
          ],
          spawns: [
              { x: 380, y: 480 },
              { x: 900, y: 480 },
          ],
          blast: { left: -170, right: 1450, top: -480, bottom: 1120 },
          theme: "dusk",
      },
      {
          id: "smallbattle",
          name: "小さな戦場",
          // 本家 Small Battlefield: 主足場 160u → 860px (終点と同じ)。
          // 2足場は戦場より内寄せ (中心 ±216px)。ブラストは本家通り終点と同じ
          // 180/140/±240u。
          width: 1280,
          height: 720,
          platforms: [
              { x: 210, y: 560, w: 860, h: 160, oneWay: false },
              { x: 331, y: 430, w: 186, h: 18, oneWay: true },
              { x: 763, y: 430, w: 186, h: 18, oneWay: true },
          ],
          spawns: [
              { x: 440, y: 480 },
              { x: 840, y: 480 },
          ],
          blast: { left: -170, right: 1450, top: -480, bottom: 1120 },
          theme: "sky",
      },
      {
          id: "village",
          name: "すま村",
          // 本家 Smashville: 主足場 139.3u → 749px。動く足場は 1つ (幅 47.676u → 256px、
          // 高さ 28.798u → y=405)、20秒周期で横切る。本家の振幅 ±628px は xcord の
          // 1280 固定視野では大半が画面外になるため ±450px に圧縮 (主足場の全幅を
          // 横切り、視野内に収まる妥協値)。ブラストは本家 190/115/±229.5u。
          width: 1280,
          height: 720,
          platforms: [
              { x: 266, y: 560, w: 749, h: 160, oneWay: false },
              { x: 512, y: 405, w: 256, h: 18, oneWay: true, move: { axis: "x", amp: 450, period: 20, phase: 0 } },
          ],
          spawns: [
              { x: 380, y: 480 },
              { x: 900, y: 480 },
          ],
          blast: { left: -135, right: 1415, top: -538, bottom: 1020 },
          theme: "dusk",
      },
      {
          id: "stadium",
          name: "ポケモンスタジアム2",
          // 本家 Pokémon Stadium 2: 主足場 187.55u → 1008px (全ステージで最広)。
          // 基本形 60秒 → 4フォーム各 30秒 → 基本形 60秒 … の変形ステージ。
          // フォームの順番は本家ではサイクルごとにランダムだが、決定的にするため
          // Ground → Ice → Electric → Flying の固定順 (近似)。
          // 基本形の 2足場は y=414 (27.075u)、幅 166px (30.97u)、中心 ±218px (40.65u)。
          // ブラストは本家 180/125/±250u。
          width: 1280,
          height: 720,
          platforms: [
              { x: 136, y: 560, w: 1008, h: 160, oneWay: false },
              { x: 339, y: 414, w: 166, h: 18, oneWay: true },
              { x: 775, y: 414, w: 166, h: 18, oneWay: true },
          ],
          spawns: [
              { x: 400, y: 480 },
              { x: 880, y: 480 },
          ],
          blast: { left: -204, right: 1484, top: -480, bottom: 1060 },
          theme: "ember",
          transform: {
              baseDur: 60,
              forms: [
                  {
                      id: "ground",
                      dur: 30,
                      // Ground 形: 右側の土管 (下の長い足場 + 上の短い足場)。
                      // 位置・サイズは近似値 (未確認)。左の土の山は描画のみ (192 の領域)。
                      platforms: [
                          { x: 136, y: 560, w: 1008, h: 160, oneWay: false },
                          { x: 642, y: 479, w: 296, h: 18, oneWay: true },
                          { x: 723, y: 372, w: 134, h: 18, oneWay: true },
                      ],
                  },
                  {
                      id: "ice",
                      dur: 30,
                      // Ice 形: 足場は基本形と同じ (傾斜は近似で平ら)。地面が滑る
                      // (トラクション ×0.3)。本家は「滑りやすく、スキッドが伸びる」。
                      platforms: [
                          { x: 136, y: 560, w: 1008, h: 160, oneWay: false },
                          { x: 339, y: 414, w: 166, h: 18, oneWay: true },
                          { x: 775, y: 414, w: 166, h: 18, oneWay: true },
                      ],
                      frictionMult: 0.3,
                  },
                  {
                      id: "electric",
                      dur: 30,
                      // Electric 形: 下 1つ (y=447) + 上 1つ (y=327) の積み重ね +
                      // 左コンベア上の 1つ (y=414)。本家は 3つ目が左右どちらかの
                      // コンベア上に現れるが、決定的にするため左固定 (近似)。
                      // コンベアは主足場の両端 260px を外向きに 300px/s で流す
                      // (歩行 410px/s で逆らえる本家通り)。
                      platforms: [
                          { x: 136, y: 560, w: 1008, h: 160, oneWay: false },
                          { x: 542, y: 447, w: 204, h: 18, oneWay: true },
                          { x: 585, y: 327, w: 128, h: 18, oneWay: true },
                          { x: 339, y: 414, w: 166, h: 18, oneWay: true },
                      ],
                      conveyor: { edge: 260, speed: 300 },
                  },
                  {
                      id: "flying",
                      dur: 30,
                      // Flying 形: 足場なし (終点レイアウト)。上昇気流 (ジャンプが高く・
                      // 落下が遅くなる) は本家通りだが、重力まわりの改修が必要なため
                      // 今回は未実装 (残課題)。足場なしだけでも distinct。
                      platforms: [
                          { x: 136, y: 560, w: 1008, h: 160, oneWay: false },
                      ],
                  },
              ],
          },
      },
      {
          id: "steps",
          name: "ドリーランド",
          // 本家 Dream Land (64): 主足場 154u → 828px。3足場は戦場と同じ三角配置で
          // 静止 (本家は戦場の原型)。ウィスピーウッズの風が 24秒周期で 5秒だけ吹く
          // (向きはサイクルごとに左右交互。本家はランダム)。風は空中 180px/s・
          // 地上 80px/s へ寄せる。最上段の足場にいるファイターは風を受けない
          // (本家 SSB4 仕様)。ブラストは本家 192/140/±250u (横が最も広い)。
          width: 1280,
          height: 720,
          platforms: [
              { x: 226, y: 560, w: 828, h: 160, oneWay: false },
              { x: 321, y: 430, w: 186, h: 18, oneWay: true },
              { x: 773, y: 430, w: 186, h: 18, oneWay: true },
              { x: 547, y: 306, w: 186, h: 18, oneWay: true },
          ],
          spawns: [
              { x: 400, y: 480 },
              { x: 880, y: 480 },
          ],
          blast: { left: -204, right: 1484, top: -549, bottom: 1120 },
          theme: "sky",
          wind: { period: 24, blowDur: 5 },
      },
  ];
  function fighterGetStage(id) {
      return FIGHTER_STAGES.find((s) => s.id === id) ?? FIGHTER_STAGES[0];
  }
  const FIGHTER_EMPTY_INPUT = {
      left: false, right: false, jump: false, attack: false, down: false, shield: false,
      up: false, special: false, grab: false, taunt: false,
  };
  /** フレーム数 (60fps) から攻撃定義を作る。1f = 2 ティック (120Hz)。 */
  function fighterMkDef(kind, startupF, activeF, recoveryF, o) {
      return {
          kind,
          startup: startupF / 60, active: activeF / 60, recovery: recoveryF / 60,
          startupF, activeF, recoveryF,
          landingLagF: o.landingLagF ?? 0,
          autocancel: o.autocancel, electric: o.electric,
          hitlagMult: o.hitlagMult, hitstunMod: o.hitstunMod, angleDeg: o.angleDeg,
          hits: o.hits, reflectWindow: o.reflectWindow,
          shieldBonus: o.shieldBonus,
          damage: o.damage, baseKb: o.baseKb, growthKb: o.growthKb, lift: o.lift,
          vyMult: o.vyMult ?? 1,
          reach: o.reach, radius: o.radius,
          hitDir: o.hitDir, spike: o.spike,
          cooldown: o.cooldown ?? 0.03,
          moveScale: o.moveScale,
      };
  }
  const FIGHTER_ATTACKS = {
      // 弱攻撃: 発生 3f。ジャブは連打できる軽いワザ
      jab: fighterMkDef("jab", 3, 3, 9, { damage: 7, baseKb: 190, growthKb: 2.4, lift: 130, reach: 34, radius: 30, moveScale: 0 }),
      // ダッシュ攻撃: 発生 7f、後隙 18f
      dash: fighterMkDef("dash", 7, 5, 18, { damage: 11, baseKb: 260, growthKb: 3.1, lift: 160, reach: 46, radius: 34, moveScale: 0.55 }),
      // 空中弱攻撃 (汎用): 発生 5f、着地隙 8f
      air: fighterMkDef("air", 5, 6, 10, { damage: 9, baseKb: 210, growthKb: 2.8, lift: 90, reach: 26, radius: 36, landingLagF: 8, moveScale: 0.9 }),
      // 汎用スマッシュ (旧 special 種別。実質未使用だが念のため本家並みの後隙を付ける)
      special: fighterMkDef("special", 16, 4, 30, { damage: 17, baseKb: 350, growthKb: 3.8, lift: 210, reach: 52, radius: 52, moveScale: 0.35 }),
      // スマッシュ攻撃: 発生 14/11/9f、後隙 30/28/26f。空振りは確実に反撃される
      fsmash: fighterMkDef("fsmash", 14, 4, 30, { damage: 15, baseKb: 350, growthKb: 4.3, lift: 200, reach: 48, radius: 36, moveScale: 0 }),
      // 上スマッシュは縦吹っ飛び 2.5 倍 (上ブラストを引き上げても中央から 150〜170% で撃墜するため)。
      // 判定半径 46 は頭上中心のワイドな当たり判定で、背の低い相手 (カービィ) にも隣接で当たる。
      usmash: fighterMkDef("usmash", 11, 5, 28, { damage: 14, baseKb: 340, growthKb: 4.3, lift: 280, reach: 30, radius: 46, moveScale: 0, vyMult: 2.87 }), // vyMult 2.87 を全キャラへ一般化 (マリオの上スマで実測校正した値。旧 2.5 は上へのふっとびが弱かった。各キャラの上スマ撃墜%は要プローブ検証)
      dsmash: fighterMkDef("dsmash", 9, 4, 26, { damage: 13, baseKb: 330, growthKb: 4.2, lift: 180, reach: 44, radius: 38, moveScale: 0 }),
      // 強攻撃 (チルト): 発生 5-6f、後隙 12-13f。上強は上方向、下強は下方向の判定。
      ftilt: fighterMkDef("ftilt", 6, 3, 13, { damage: 8, baseKb: 220, growthKb: 2.6, lift: 120, reach: 42, radius: 32, moveScale: 0.2 }),
      utilt: fighterMkDef("utilt", 6, 4, 13, { damage: 8, baseKb: 220, growthKb: 2.6, lift: 200, reach: 30, radius: 38, moveScale: 0.2, hitDir: "up", vyMult: 1.8 }),
      dtilt: fighterMkDef("dtilt", 5, 3, 12, { damage: 7, baseKb: 200, growthKb: 2.4, lift: 100, reach: 40, radius: 30, moveScale: 0.2, hitDir: "down" }),
      // カズヤの斜め上強・しゃがみ攻撃 (本家 §14-9 / UFD)。基本定義 (カズヤの
      // moves で上書きする)。uftilt の総Fは 4段目まで出したときの 100F。
      // 1段目のみ 42F、2段目 64F、3段目 81F は totalOverride で切り替える。
      uftilt: fighterMkDef("uftilt", 14, 57, 30, { damage: 10.5, baseKb: 526, growthKb: 4.06, lift: 120, reach: 46, radius: 34, moveScale: 0.2 }),
      // しゃがみジャブ: 5%、発生 7F、総 26F。しゃがみ 6F 以上が条件 (進行側)。
      crouchJab: fighterMkDef("crouchJab", 7, 3, 16, { damage: 5, baseKb: 225, growthKb: 0.32, lift: 100, reach: 40, radius: 30, moveScale: 0 }),
      // しゃがみスピンキック: 11%、発生 11F、総 35F。しゃがみ下後ろ + A。
      crouchSpinKick: fighterMkDef("crouchSpinKick", 11, 6, 18, { damage: 11, baseKb: 427, growthKb: 0.49, lift: 100, reach: 44, radius: 32, moveScale: 0 }),
      // トゥームストーンクラッシャー: 16.5%、発生 14F、総 50F。しゃがみ下前 + A。
      // 前進する (moveScale 0.2 は横強と同じ値で置く。推測)。
      crouchDftilt: fighterMkDef("crouchDftilt", 14, 3, 33, { damage: 16.5, baseKb: 436, growthKb: 4.48, lift: 140, reach: 48, radius: 34, moveScale: 0.2 }),
      // 空中攻撃: 発生 6-12f + 着地隙 (本家と同じく空中攻撃は着地で隙をさらす)。
      // それぞれ判定の方向が違う: 空中ニュートラルは全方位 (セックスキックで判定が長く残る)、
      // 前空中は前方、後ろ空中は後方、上空中は上方、下空中は下方。
      nair: fighterMkDef("nair", 6, 10, 10, { damage: 9, baseKb: 210, growthKb: 2.8, lift: 90, reach: 0, radius: 40, landingLagF: 8, moveScale: 0.9, hitDir: "center" }),
      fair: fighterMkDef("fair", 9, 4, 14, { damage: 11, baseKb: 250, growthKb: 3.0, lift: 120, reach: 40, radius: 34, landingLagF: 11, moveScale: 0.9, hitDir: "front" }),
      bair: fighterMkDef("bair", 9, 4, 14, { damage: 11, baseKb: 260, growthKb: 3.0, lift: 110, reach: 40, radius: 34, landingLagF: 11, moveScale: 0.9, hitDir: "back" }),
      uair: fighterMkDef("uair", 7, 5, 12, { damage: 10, baseKb: 230, growthKb: 2.8, lift: 200, reach: 28, radius: 38, landingLagF: 9, moveScale: 0.9, hitDir: "up", vyMult: 2.0 }),
      dair: fighterMkDef("dair", 12, 5, 16, { damage: 11, baseKb: 240, growthKb: 3.0, lift: 60, reach: 28, radius: 38, landingLagF: 14, moveScale: 0.9, hitDir: "down" }),
      // 必殺ワザの既定値 (実際はキャラの SpecialDef から組み立てる)
      neutralB: fighterMkDef("neutralB", 12, 5, 22, { damage: 8, baseKb: 220, growthKb: 2.4, lift: 100, reach: 36, radius: 36, moveScale: 0.35 }),
      sideB: fighterMkDef("sideB", 10, 6, 24, { damage: 9, baseKb: 240, growthKb: 2.6, lift: 120, reach: 40, radius: 38, moveScale: 0.35 }),
      upB: fighterMkDef("upB", 6, 18, 24, { damage: 12, baseKb: 300, growthKb: 3.4, lift: 300, reach: 30, radius: 44, landingLagF: 15, moveScale: 0.2 }),
      downB: fighterMkDef("downB", 10, 7, 24, { damage: 10, baseKb: 260, growthKb: 2.8, lift: 140, reach: 34, radius: 44, moveScale: 0.3 }),
      // カズヤのコマンド入力ワザ (本家 §14-9)。ボタン版の通常ワザも残る (二段構え)。
      // 風神拳: 13.5%、発生 8F、総 35F。クロウチダッシュから A タップ。地上 BKB 102/KBG 88/角度 88°→比率法 629/5.15 (Dragdown 2026-11-18。196Z3 追加1。旧 320/3.6 @80° は 0% で 89% 弱かった)。
      // S-SH6: 風神拳のシールド削りは +4 (本家 Shield damage 表)。
      wgf: fighterMkDef("wgf", 8, 4, 23, { damage: 13.5, baseKb: 629, growthKb: 5.15, lift: 240, reach: 40, radius: 38, moveScale: 0.3, angleDeg: 88, shieldBonus: 4 }),
      // 電光風神拳: 14.5%、発生 8F、総 35F、電気属性。↘ と A の同時押し (3F 窓)。
      // ヒットストゥン補正 +16 (最風コンボ用。UFD のヒットストゥン表より。
      // 本家は 0% で最風→最風が繋がる。ヒットラグ ~9F を含むため +10 では足りず +16)。
      // 196C。地上 BKB 102/KBG 5/角度 88°→比率法 550/0.31 (Dragdown 2026-11-18。196Z3 追加1。旧 340/3.8 @80° は 0% で 89% 弱かった)。
      // S-SH6: 最風のシールド削りは +5 (本家 Shield damage 表)。
      ewgf: fighterMkDef("ewgf", 8, 4, 23, { damage: 14.5, baseKb: 550, growthKb: 0.31, lift: 260, reach: 40, radius: 38, moveScale: 0.3, electric: true, hitstunMod: 16, angleDeg: 88, shieldBonus: 5 }),
      // スピニングデーモン→レフトフック (K-NEW-2。UFD: 623B。1段目 7.0% F10-11・
      // 2段目 (レフトフック) 14.5% F34-35・総 66F。F4-9 無敵)。BKB/KBG は UFD に
      // 記載なしのため比率法で推定（未確認）。1段目は相手を留めるため小ふっとび
      // (baseKb 120。2段目の F34 に届くよう多段ヒットの持ちと同じ値)。
      spinningDemon: fighterMkDef("spinningDemon", 10, 26, 30, {
          damage: 14.5, baseKb: 432, growthKb: 4.87, lift: 200, reach: 44, radius: 40,
          moveScale: 0.3, angleDeg: 45,
          // S-SH6: スピニングデーモン→レフトフックのシールド削りは 1 段目 +2・
          // 2 段目 +4 (本家 Shield damage 表)。
          hits: [
              { damage: 7, startupF: 10, activeF: 2, baseKb: 120, growthKb: 1.2, angleDeg: 80, shieldBonus: 2 },
              { damage: 14.5, startupF: 34, activeF: 2, baseKb: 432, growthKb: 4.87, angleDeg: 45, shieldBonus: 4 },
          ],
      }),
      // ダブルダッシュアタック (K-NEW-3。UFD: 66A・18.0%・発生 13F・総 40F・
      // F7-17 で飛び道具を反射。ダッシュ入力の 2 回目から出るダッシュ攻撃の上位版)。
      // BKB/KBG は UFD に記載なしのため比率法で推定（未確認）。
      // S-SH6: ダブルダッシュアタック (レフトスプリッツキック) のシールド削りは
      // +3 (本家 Shield damage 表の「Left Splits Kick」)。
      doubleDashAttack: fighterMkDef("doubleDashAttack", 13, 5, 22, { damage: 18, baseKb: 432, growthKb: 5.67, lift: 140, reach: 48, radius: 34, moveScale: 0.55, angleDeg: 45, reflectWindow: [7 / 60, 17 / 60], shieldBonus: 3 }),
      // 龍の昇り蹴り (雷神拳): 22/18/16/14% (判定のタイミングで変わる)、発生 5F+15F、総 47F。
      // クロウチダッシュから A 長押し。ダメージは進行側でフレームから決める (def は早い段の 22%)。
      // 最速段 BKB 80/KBG 65/角度 60°→比率法 490/5.89 (Dragdown 2026-11-18。196Z3 追加1。旧 380/4.0 は 0% で 79% 弱かった)。
      // S-SH6: 雷神拳 (ドラゴンアッパーカット) のシールド削りは +5 (本家 Shield damage 表)。
      dragonUppercut: fighterMkDef("dragonUppercut", 20, 5, 22, { damage: 22, baseKb: 490, growthKb: 5.89, lift: 320, reach: 40, radius: 40, moveScale: 0.3, vyMult: 2.0, angleDeg: 60, shieldBonus: 5 }),
      // 魔神拳: 12%、発生 13F、総 40F、電気属性。しゃがみからの起き上がり攻撃。地上 BKB 60/KBG 50/角度 361°→比率法 369/2.64 (Dragdown 2026-11-18。196Z3 追加1。旧 280/3.2 は 0% で 76% 弱かった)。
      // S-SH6: 魔神拳のシールド削りは +5 (本家 Shield damage 表)。
      demonGodFist: fighterMkDef("demonGodFist", 13, 2, 25, { damage: 12, baseKb: 369, growthKb: 2.64, lift: 200, reach: 40, radius: 38, moveScale: 0.3, electric: true, angleDeg: 361, shieldBonus: 5 }),
      // 地獄門: 10% + 13% + 1% = 24%、発生 7F、総 36F。↘↓↘ + つかみのコマンドつかみ。
      // ダメージは進行側で段階的に与える (def は合計の 24%)。
      // def の KB は〆の 1% 投げの値: BKB 65/KBG 150/角度 165°→比率法 491/1.70 (Dragdown 2026-11-18。196Z3 追加1。旧 320/3.6 は 0% で 65% 弱かった。投げの速度は throwHit が def の KB から計算する。kbDamage は投げ時点の蓄積% + 1 を使うため、24% 分の蓄積は被害者の damage に既に入っている)。
      gatesOfHell: fighterMkDef("gatesOfHell", 7, 10, 19, { damage: 24, baseKb: 491, growthKb: 1.70, lift: 200, reach: 44, radius: 40, moveScale: 0.3, angleDeg: 165 }),
      // レイジドライブ: 投げ 14.3% / 周囲 12.6%、発生 14F、総 57F。
      // コマンド入力版 (→↓↘ + A) は発生 10F / 総 54F (fighterAttackDefOf で切り替える)。
      // 通常投げ 13% BKB 67/KBG 95/角度 60°→比率法 449/5.38 (Dragdown 2026-11-18。196Z3 追加1。旧 360/4.0 は 0% で 80% 弱かった。コマンド投げ 16% は BKB 55/KBG 95→385/6.46 で def は通常版で代用)。
      rageDrive: fighterMkDef("rageDrive", 14, 4, 39, { damage: 14.3, baseKb: 449, growthKb: 5.38, lift: 260, reach: 44, radius: 42, moveScale: 0.3, angleDeg: 60 }),
  };
  const FIGHTER_STEP = 1 / 120;
  /** 重力 px/s²。マリオの本家重力 0.087 u/F² = 1826 px/s² (S-M1)。
      旧値 2600 は本家の +42% で、滞空時間が約15%短かった。キャラ別は
      char.gravity (本家/0.087) を掛ける。ジャンプ速度は新重力に合わせて
      ×0.8381 に再調整済み (高さは変わらない)。 */
  const FIGHTER_GRAVITY = 1826;
  /** 最大落下速度 (px/s)。マリオの本家落下速度 1.5 単位/F = 525px/s を基準にし、
      キャラ別 fallSpeed を掛ける (本家 §7 と同じ比率)。旧値 1250 は本家の 2.4 倍で、
      落下・急降下が石のように速かった。 */
  const FIGHTER_MAX_FALL = 525;
  /** 急降下の速度 = 通常の最大落下速度の倍率 (本家と同じく 1.6 倍。カービィは 1.968 倍)。
      キャラごとの値は char.fastFallMult で持つ (既定 1.6)。 */
  const FIGHTER_FAST_FALL_MULT = 1.6;
  const FIGHTER_WALK_SPEED = 410;
  const FIGHTER_RUN_ACCEL = 2600;
  const FIGHTER_AIR_ACCEL = 1500;
  const FIGHTER_GROUND_FRICTION = 3000;
  const FIGHTER_AIR_FRICTION = 380;
  /** 方向空中回避の移動フェーズ (F)。本家 (SmashWiki「Air dodge」): 方向回避は勢いを
      受けてすぐ落下し始める。移動は最初の 24F だけで、その後は重力がかかる
      (崖つかみが 24F から可能になるのと同じ境界)。無方向回避は運動量を保つ。 */
  const AIR_DODGE_MOVE_F = 24;
  /** 方向空中回避の移動速度 (px/s)。本家 (SmashWiki「Air dodge」): 横回避の移動は
      約 114px (20u)。720 だとプローブ実測 94px だったため、線形に 873 へ上げる
      (720 × 114/94 = 873。移動は mvx に線形のため、移動距離も同じ比率で伸びる)。
      移動フェーズは AIR_DODGE_MOVE_F (24F) のみで、その後は重力がかかる。 */
  const AIR_DODGE_SPEED = 873;
  // 横速度の上限。1000 では投げの vx が 50% でもう飽和し (後ろ投げは全%で
  // vx -997 に張り付き、vy だけ伸びて角度が 19°→33° に立ち上がる「あがり」
  // の原因)、高%スマッシュも頭打ちになっていた。本家はふっとび速度が%と共に
  // 伸び続けるため 1400 に上げる。後ろ投げは 300% で vx -1836→-1400 となり
  // 角度の立ち上がりが抑えられ、中央撃墜が 130〜150% になる。
  const FIGHTER_MAX_HORIZONTAL = 1400;
  // 復活無敵は 120F (本家: 足場を降りてから 120F。FEEL_COMPLAINTS §3)。
  const FIGHTER_RESPAWN_INVULN = 2.0;
  /** サドンデスのボブ-omb初落下 (S-SD1): 本家 Ultimate はズーム完了 (660F = 11 秒)
      + 14 秒で初落下。xcord のシュリンクは 6 秒に短縮した仮置きのため、初落下の
      絶対時刻は本家通り 11 + 14 = 25 秒にする (旧 20 秒は Melee〜スマブラ4式)。 */
  const SUDDEN_DEATH_BOBOMB_FIRST_S = 25;
  /** シールドへのダメージ倍率 (本家: シールド体力 50 に対し被ダメージ ×1.19。
      こちらは体力 100 なので ×1.19 × 2 = 2.38)。シールドで受けた攻撃は % ダメージを受けない */
  const FIGHTER_SHIELD_DAMAGE_SCALE = 2.38;
  /** 極速ふっとびの Star / Screen KO 例外の閾値 (仕様編 S-A4: SmashWiki「Star KO」)。
      ブラスト通過時の速度がこれを超えると常にブラスト KO。測定値 (2026-11-15):
      マリオ上スマッシュ中央撃墜の通過速度は 250% で 1273px/s、300% で 2492px/s。
      閾値はその間の 2000px/s (本家の公開値はないため実測の近似値)。 */
  const FAST_KO_SPEED = 2000;
  /** シールドの減少速度。式は `X * 60 * FIGHTER_STEP` / ティック = X*60 / 秒。
      本家は 0.15/F (9/秒・体力 50) = 18/秒 (体力 100) なので X = 0.3 */
  const FIGHTER_SHIELD_DRAIN = 0.3;
  /** シールドの回復速度。本家は 0.08/F (4.8/秒・体力 50) = 9.6/秒 (体力 100) */
  const FIGHTER_SHIELD_REGEN = 0.16;
  const FIGHTER_W = 54;
  const FIGHTER_H = 78;
  function fighterCreateFighter(id, name, spawn, facing, stocks = 3, charId = "mario", staminaHp = 0) {
      const char = (0, fighterGetCharacter)(charId);
      return {
          id, name,
          charId: char.id,
          x: spawn.x, y: spawn.y - char.h,
          vx: 0, vy: 0,
          w: char.w, h: char.h,
          facing,
          damage: 0,
          // O-HP: 体力制では満タン HP で開始する (% 制では 0 のまま)。
          hp: staminaHp > 0 ? staminaHp : 0,
          stocks,
          grounded: false,
          jumpsLeft: char.jumps,
          attack: null,
          attackCooldown: 0,
          hitstun: 0,
          hitlag: 0,
          hitShake: 0,
          invuln: 0,
          shield: 100,
          shieldBreak: 0,
          shielding: false,
          dodge: null,
          airDodgeUsed: false,
          airDodgeStartT: -999,
          airDodgeDir: null,
          dodgeStreak: 0,
          dodgeLastT: -999,
          techBuffer: 0,
          techLockout: 0,
          techFlash: 0,
          techLockT: 0,
          techKind: null,
          meteorSlam: false,
          groundMeteor: false,
          downed: 0,
          downedLockT: 0,
          ledgeClimbLockT: 0,
          downedFace: "back",
          getupAttackT: 0,
          getupAttackHit: false,
          getupAttackDmg: 6,
          getupAttackStartF: 16,
          getupAttackEndF: 25,
          getupAttackTotalF: 45,
          getupAttackWins: [],
          getupAttackHitMask: 0,
          getupAttackBaseKb: 712,
          getupAttackGrowthKb: 1.08,
          getupAttackShieldBonus: 8,
          getupAttackAngleDeg: null,
          jabLocks: 0,
          diPending: false,
          sdiTick: 0,
          sdiDir: -1,
          sdiReadyAt: 0,
          asdiPending: false,
          shieldSdi: false,
          shieldAsdi: false,
          sdiHitCount: 0,
          sdiFreeT: 0,
          ceilingSdiUsed: false,
          balloonT: 0,
          balloonBoost: 1,
          footstoolT: 0,
          footstools: 0,
          footstoolLockout: 0,
          tumble: false,
          tumbleT: 0,
          launchSpeed: 0,
          staleQueue: [],
          ledge: null,
          ledgeCooldown: 0,
          ledgeGrabs: 0,
          tetherGrabs: 0,
          ledgeInvulnDelayT: 0,
          ledgeInvulnAmt: 0,
          tether: null,
          tetherUsed: 0,
          jumpSquat: 0,
          jumpBoostT: 0,
          jumpBoostVy: 0,
          jumpBoostEndVy: 0,
          pendingAerial: null,
          shieldDrop: 0,
          parryWindow: 0,
          parryFlash: 0,
          shieldHeld: 0,
          parryLockout: 0,
          shieldStunT: 0,
          prevShielding: false,
          grabbedBy: null,
          grabTimer: 0,
          grabElapsed: 0,
          grabbing: null,
          grabCooldown: 0,
          grabStartup: 0,
          grabActive: 0,
          grabWhiff: 0,
          grabKind: null,
          pummelCd: 0,
          grabImmune: 0,
          airT: 0,
          ledgeRegrabs: 0,
          ledgeGrabbed: false,
          ledgeAnimT: 0,
          diAngle: 0,
          diFlashT: 0,
          holdUsedAttack: false,
          holdUsedShield: false,
          holdUsedGrab: false,
          holdUsedSpecial: false,
          upBUsed: false,
          wallJumpUsed: false,
          wallJumps: 0,
          wallTechJumpT: 0,
          wallTechAway: 0,
          punchCharge: 0,
          punchCharging: false,
          punchPreChargeT: 0,
          punchCancelT: 0,
          samusCharge: 0,
          samusCharging: false,
          samusPreChargeT: 0,
          fluddCharge: 0,
          fluddCharging: false,
          fluddPreChargeT: 0,
          linkBowCharge: 0,
          linkBowCharging: false,
          linkBowPreChargeT: 0,
          breathHeat: 0,
          samusBallT: 0,
          danceStage: 1,
          danceBranch: null,
          danceStallUsed: false,
          capeStallUsed: false,
          capeStallT: 0,
          reflectorStallUsed: false,
          reflectorStallT: 0,
          jabStage: 0,
          platformT: 0,
          platformWaited: 0,
          shieldBreakerCharge: 0,
          shieldBreakerCharging: false,
          shieldBreakerAngle: 0,
          counterPending: null,
          counterPendingT: 0,
          djArmor: 0,
          djArmorT: 0,
          eggRoll: null,
          eggHops: 0,
          helpless: false,
          swallowed: null,
          swallowing: null,
          buried: 0,
          crumple: 0,
          storedKb: null,
          cargoCarry: false,
          cargo: false,
          throwAnim: null,
          cargoArmorT: 0,
          buryEscapeT: 0,
          mashCdT: 0,
          wallSplatT: 0,
          bounceVx: 0,
          bounceVy: 0,
          bounceLockT: 0,
          launchVy: 0,
          crown: "head",
          crownRespawnT: 0,
          heldCrownOf: null,
          armor: null,
          commandGrab: null,
          cmdHistory: [],
          crouchDashT: 0,
          cmdHoldAt: -1,
          crouchT: 0,
          uncrouchAt: -1,
          rage: false,
          rageUsed: false,
          rageTaken: 0,
          rageMissed: 0,
          sdiBlocked: false,
          tauntT: 0,
          fastFall: false,
          prevDown: false,
          prevLeft: false,
          prevRight: false,
          prevUp: false,
          runT: 0,
          flickPressAt: -1,
          flickPressDir: null,
          flickDir: null,
          flickReadyUntil: -1,
          flickWasRunning: false,
          runMemoryUntil: -1,
          dashing: false,
          dashT: 0,
          attackBuffer: 0,
          shieldBuffer: 0,
          grabBuffer: 0,
          specialBuffer: 0,
          attackEdgeAt: -1,
          landingLag: 0,
          dropThrough: 0,
          groundPlatform: -1,
          respawn: 0,
          koKind: null,
          koX: 0,
          koY: 0,
          flashing: 0,
          lastHitElectric: false,
          lastHitEffect: null,
          lastHitBy: null,
          jumpBuffer: 0,
          jumpFromTap: false,
          prevAttack: false,
          prevJump: false,
          prevShield: false,
          prevSpecial: false,
          prevGrab: false,
          prevTaunt: false,
          smashCharge: null,
          koCount: 0,
          kos: 0,
          dealt: 0,
          taken: 0,
          // スティーブ (本家 STEVE_SPEC §0/§4): 開始時の素材は土 36・木 18・鉄 3・
          // レッドストーン 2/3 (レッドストーンは 1/3 単位で数える)。ツールは木・耐久 100。
          steveMats: { dirt: 36, wood: 18, stone: 0, iron: 3, gold: 0, diamond: 0, redstone: 2 },
          steveTool: { tier: "wood", durability: 100 },
          steveElytraT: 0,
          steveElytraDir: null,
          steveRiding: false,
          steveFreefall: false,
          steveMineIdx: 0,
          cartCaptive: null,
          steveBlockLock: 0,
      };
  }
  function fighterCreateMatchState(opts) {
      const stage = fighterGetStage(opts.stageId);
      const stocks = Math.max(1, Math.min(9, opts.stocks ?? 3)); // P1-10: ストック 1〜9
      const staminaHp = [100, 150, 200, 250, 300].includes(opts.staminaHp ?? 0) ? (opts.staminaHp ?? 0) : 0;
      const p1 = fighterCreateFighter(1, opts.p1Name ?? "プレイヤー1", stage.spawns[0], 1, stocks, opts.p1Char ?? "mario", staminaHp);
      const p2 = fighterCreateFighter(2, opts.p2Name ?? "プレイヤー2", stage.spawns[1], -1, stocks, opts.p2Char ?? "link", staminaHp);
      const fighters = [p1, p2];
      // スティーブの作業台 (本家 §4): 試合開始時、スティーブの隣に出現する。
      // 両方スティーブの場合は P1 の隣だけ (steveBench は 1 個)。主足場の上に置く。
      const steveIdx = fighters.findIndex((f) => f.charId === "steve");
      const mainY = stage.platforms.find((p) => !p.oneWay)?.y ?? 560;
      const steveBench = steveIdx >= 0 ? {
          x: fighters[steveIdx].x + fighters[steveIdx].w / 2 + fighters[steveIdx].facing * 70,
          y: mainY - STEVE_BENCH_H / 2,
          hp: 30, owner: steveIdx, vy: 0,
      } : null;
      return {
          stageId: stage.id,
          platforms: stage.platforms.map((p) => ({ ...p })),
          basePlatforms: stage.platforms.map((p) => ({ ...p })),
          transformForm: null,
          transformDisabled: false,
          transformInitDone: false,
          stageFrictionMult: 1,
          windDir: 0,
          fighters,
          time: 0,
          frame: 0,
          over: false,
          winner: null,
          timeoutWin: false,
          hitEvents: [],
          koEvents: [],
          sds: [0, 0],
          recording: false,
          replayFrames: [],
          steveMinePops: [],
          shieldBreaks: [],
          techEvents: [],
          projectiles: [],
          crownItems: [],
          steveBlocks: [],
          steveTnts: [],
          steveCarts: [],
          steveBench,
          steveBenchRespawn: null,
          steveCartId: 0,
          steveBlockSeq: 0,
          shake: 0,
          countdown: 3.2,
          goTimer: 0,
          fightTime: 0,
          timeLimit: Math.max(0, Math.min(720, opts.timeLimit ?? 0)), // P1-10: 0〜720秒 (12分)
          staminaHp,
          v1Mult: opts.v1Mult ?? true,
          tapJump: opts.tapJump ?? true,
          stickSensitivity: opts.stickSensitivity ?? 1,
          suddenDeath: false,
          blastScale: 1,
          suddenDeathT: 0,
          bobOmb: null,
          bobOmbSpawned: false,
          bobOmbNextT: SUDDEN_DEATH_BOBOMB_FIRST_S, // サドンデス開始から 25 秒 (ズーム完了 11 秒 + 14 秒) で初落下、以後 5 秒ごと。
          slowmoT: 0,
          koZoom: null,
          /** スペシャルズーム (NEW_CHARS N11): ファルコンパンチのヒット時のみ出る
              決めポーズ演出。UI は t > 0 の間、x, y を中心にズームして描く */
          specialZoom: null,
          finishZoom: null,
          hitZoom: null,
          shakeKind: null,
          finishing: 0,
          finishingFrame: 0,
          projId: 1,
      };
  }
  // ================================================================
  // スティーブ (本家 STEVE_SPEC §0-§8。出典: UFD / Dragdown / SmashWiki)
  // 設置物は MatchState.steveBlocks / steveTnts / steveCarts / steveBench。
  // 「未確認」とある項目は近似値（未確認）と明記して合理的な値を選ぶ。
  // ================================================================
  /** スティーブの設置物のサイズ (px)。ブロック 54x54、トロッコ 64x40、TNT 40x40、作業台 54x40。
      ブロックの大きさ・トロッコの大きさは仕様書に数値がないため、スティーブの体幅 (54px) に合わせた。近似値（未確認）。 */
  const STEVE_BLOCK_W = 54;
  const STEVE_BLOCK_H = 54;
  const STEVE_CART_W = 64;
  const STEVE_CART_H = 40;
  const STEVE_CART_HP = 8.4; // 本家 8.4% のダメージで壊れる (旧 7 は誤り。MOVE_ASSIGN P1・SmashWiki)。
  const STEVE_CART_CAP = 1; // スティーブ1人あたり同時1台 (STEVE_HUD A-1: 「いっぱいある」を直す)。
  const STEVE_CART_STOP_DESPAWN = 3; // 空のトロッコが完全停止してから消えるまでの秒数 (本家の lifetime 示唆に沿う暫定値。正確な秒数は未確認)。
  const STEVE_CART_MAX_AGE = 30; // 空のトロッコの最長寿命 (秒)。止まらない場合の安全弁。
  const STEVE_BENCH_MINE_DMG = 10; // 採掘1回で作業台に与えるダメージ (STEVE_HUD A-3)。
  const STEVE_BENCH_MINE_REACH = 90; // 採掘が作業台に届く前方距離 (px)。
  const STEVE_TNT_SIZE = 40;
  const STEVE_BENCH_W = 54;
  const STEVE_BENCH_H = 40;
  /** ブロックの耐久 (本家 §4: 土 8・木 12・石 16・鉄 20)。 */
  const STEVE_BLOCK_HP = { dirt: 8, wood: 12, stone: 16, iron: 20 };
  /** TNT の素材ポイント (本家 §3: 土 2・木 5・石 5・鉄 10。50 ポイント分で 1 個)。 */
  const STEVE_TNT_POINTS = { dirt: 2, wood: 5, stone: 5, iron: 10 };
  /** ステージごとの地形 (本家 §4: 採掘で出る素材列が変わる)。
      SmashWiki「Mine / Craft / Create Block」のステージ対応表 (主足場の地形):
      Brinstar 主足場=鉄、Fountain of Dreams 主足場=土、Town and City=木、
      Dream Land 主足場=土、Smashville=木、PS2 基本形=石。終点・戦場・
      小戦場は無属性 (Battlefield/Ω 形は地形によらず中立列)。 */
  const STEVE_TERRAIN = {
      harbor: "iron", skyline: "dirt", forge: "wood",
      battlefield: "neutral", final: "neutral", smallbattle: "neutral",
      village: "wood", stadium: "stone", steps: "dirt",
  };
  /** 地形ごとの採掘の素材列 (本家 §4 / SmashWiki「Mine / Craft / Create Block」)。
      各地形に決まった 100 個の列があり、掘り進むと列に沿って素材が出る。
      使い切ると最初から繰り返す。組成は出現率 % と一致する
      (土 61/22/6/3/8、木 56/24/7/3/10、石 50/28/8/4/10、鉄 66/12/6/16、
      中立 21/17/17/26/7/3/9)。旧 STEVE_MINE_RATES (重み付き乱数) は本家と
      順番が違ったため置き換えた。 */
  const STEVE_MINE_COLUMNS = {
      dirt: [
          "dirt", "dirt", "iron", "dirt", "iron", "dirt", "dirt", "redstone", "dirt", "dirt", "iron", "dirt", "iron", "dirt", "iron", "dirt", "dirt", "redstone", "dirt", "gold", "dirt", "dirt", "iron", "dirt", "dirt",
          "iron", "dirt", "dirt", "iron", "dirt", "iron", "dirt", "diamond", "dirt", "dirt", "redstone", "dirt", "dirt", "gold", "dirt", "dirt", "iron", "dirt", "dirt", "iron", "dirt", "dirt", "gold", "dirt", "redstone",
          "dirt", "dirt", "iron", "dirt", "iron", "dirt", "dirt", "redstone", "dirt", "iron", "dirt", "iron", "dirt", "iron", "dirt", "diamond", "dirt", "redstone", "dirt", "iron", "dirt", "dirt", "iron", "dirt", "dirt",
          "gold", "dirt", "dirt", "iron", "dirt", "iron", "dirt", "dirt", "redstone", "dirt", "dirt", "gold", "dirt", "dirt", "iron", "dirt", "dirt", "iron", "dirt", "dirt", "gold", "dirt", "redstone", "dirt", "diamond",
      ],
      wood: [
          "wood", "wood", "iron", "wood", "iron", "wood", "redstone", "wood", "iron", "wood", "iron", "wood", "redstone", "wood", "wood", "iron", "wood", "gold", "wood", "iron", "wood", "redstone", "wood", "wood", "iron",
          "wood", "wood", "diamond", "wood", "iron", "wood", "gold", "wood", "redstone", "wood", "iron", "wood", "wood", "gold", "wood", "redstone", "wood", "iron", "wood", "gold", "wood", "iron", "wood", "wood", "diamond",
          "wood", "wood", "iron", "wood", "iron", "wood", "redstone", "wood", "iron", "wood", "iron", "wood", "redstone", "wood", "wood", "iron", "wood", "redstone", "wood", "iron", "wood", "gold", "wood", "wood", "iron",
          "wood", "wood", "diamond", "wood", "iron", "wood", "gold", "wood", "redstone", "wood", "iron", "wood", "wood", "gold", "wood", "redstone", "wood", "iron", "wood", "iron", "wood", "iron", "wood", "wood", "iron",
      ],
      stone: [
          "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "gold", "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "diamond", "stone", "iron", "stone",
          "iron", "stone", "redstone", "stone", "gold", "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "diamond", "stone", "iron", "stone", "gold", "stone", "iron", "stone", "gold", "stone", "iron", "stone", "iron",
          "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "gold", "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "diamond", "stone", "iron", "stone",
          "iron", "stone", "redstone", "stone", "gold", "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "diamond", "stone", "iron", "stone", "gold", "stone", "iron", "stone", "gold", "stone", "iron", "stone", "iron",
      ],
      iron: [
          "iron", "iron", "redstone", "iron", "iron", "iron", "redstone", "iron", "iron", "iron", "gold", "iron", "iron", "iron", "diamond", "iron", "iron", "iron", "redstone", "iron", "iron", "gold", "iron", "iron", "redstone",
          "iron", "iron", "redstone", "iron", "iron", "gold", "iron", "diamond", "iron", "iron", "gold", "iron", "redstone", "iron", "iron", "redstone", "iron", "gold", "iron", "iron", "redstone", "iron", "gold", "iron", "diamond",
          "iron", "iron", "redstone", "iron", "iron", "iron", "redstone", "iron", "iron", "iron", "gold", "iron", "iron", "iron", "diamond", "iron", "iron", "iron", "redstone", "iron", "iron", "gold", "iron", "iron", "redstone",
          "iron", "iron", "redstone", "iron", "iron", "gold", "iron", "diamond", "iron", "iron", "gold", "iron", "redstone", "iron", "iron", "redstone", "iron", "gold", "iron", "iron", "redstone", "iron", "gold", "iron", "diamond",
      ],
      neutral: [
          "dirt", "wood", "stone", "iron", "redstone", "wood", "iron", "dirt", "stone", "iron", "wood", "stone", "redstone", "wood", "stone", "iron", "dirt", "gold", "dirt", "redstone", "wood", "iron", "dirt", "iron", "dirt",
          "iron", "wood", "stone", "dirt", "diamond", "wood", "iron", "dirt", "iron", "stone", "redstone", "dirt", "iron", "stone", "gold", "wood", "iron", "dirt", "iron", "stone", "iron", "dirt", "redstone", "stone", "wood",
          "dirt", "iron", "wood", "redstone", "stone", "gold", "wood", "iron", "stone", "diamond", "stone", "redstone", "wood", "dirt", "stone", "iron", "wood", "iron", "dirt", "redstone", "wood", "iron", "dirt", "gold", "wood",
          "iron", "dirt", "redstone", "dirt", "iron", "wood", "iron", "dirt", "iron", "stone", "gold", "dirt", "iron", "stone", "diamond", "wood", "iron", "dirt", "iron", "stone", "gold", "dirt", "iron", "stone", "gold",
      ],
  };
  /** 地形ごとの採掘の所要時間 (本家 §4、フレーム。木ツール基準)。
      UFD の総 45F と Dragdown の 29/15/15/14/12/13F は食い違っており未解決のため、
      こちらは地形別の所要時間 (土 12F・木 14F・石 18F・鉄 24F・中立 14F) を使う。 */
  const STEVE_MINE_TIME = { dirt: 12, wood: 14, stone: 18, iron: 24, neutral: 14 };
  /** ツール tier ごとの採掘速度倍率 (本家 §4: 木 1.0・石 0.95・鉄 0.9・金 0.75・ダイヤ 0.85。素手 2.0)。 */
  const STEVE_TOOL_MINE_MULT = [1.0, 0.95, 0.9, 0.75, 0.85];
  /** ツール tier の列番号 (STEVE_TOOL_DAMAGE の [木, 石, 鉄, ダイヤ, 素手, 金] に対応)。 */
  function fighterSteveTierIdx(tier) {
      return tier === "wood" ? 0 : tier === "stone" ? 1 : tier === "iron" ? 2 : tier === "diamond" ? 3 : tier === "fist" ? 4 : 5;
  }
  /** ツール tier の耐久コスト列 ([木, 石, 鉄, ダイヤ, 金]。素手はコストなし)。 */
  function fighterSteveCostIdx(tier) {
      return tier === "wood" ? 0 : tier === "stone" ? 1 : tier === "iron" ? 2 : tier === "diamond" ? 3 : 4;
  }
  /** ワザごとのツール耐久コスト (本家 §4、耐久バー 0-100 に対する %)。
      [木, 石, 鉄, ダイヤ, 金]。鉄・ダイヤは同じ列。下強・上スマ・下スマは耐久を使わない。 */
  const STEVE_TOOL_COST_PCT = {
      jab: [8, 5, 2.5, 2.5, 8],
      ftilt: [8, 5, 2.5, 2.5, 8],
      nair: [8, 5, 2.5, 2.5, 8],
      utilt: [7.88, 6.47, 5.79, 5.79, 7.88],
      uair: [7.88, 6.47, 5.79, 5.79, 7.88],
      dash: [6.43, 5.29, 4.74, 4.74, 6.43],
      fair: [9.29, 7.65, 6.84, 6.84, 9.29],
      bair: [9.29, 7.65, 6.84, 6.84, 9.29],
      fsmash: [36, 35, 28, 28, 72],
  };
  /** 採掘 1 回あたりのツール耐久コスト (本家 §4: 木 3.57%・石 2.94%・鉄/ダイヤ 2.63%・金 3.57%)。 */
  const STEVE_MINE_COST_PCT = [3.57, 2.94, 2.63, 2.63, 3.57];
  /** レール 1 本 (60px) あたりの素材の持ち (本家 §1: 良い素材ほど 1 単位あたりの本数が多い。
      具体数は未確認。土 1 本・木 2 本・石 3 本・鉄 4 本とする。近似値（未確認）)。 */
  const STEVE_RAIL_DENSITY = { dirt: 1, wood: 2, stone: 3, iron: 4 };
  /** トロッコの最大速度 (px/s)。ファン計測で約 12 ブロック/秒 (本家 §1)。
      1 ブロック ≒ 54px とすると約 650px/s。700px/s とする。近似値（未確認）。 */
  const STEVE_CART_MAX_SPEED = 700;
  /** 動力レールの最大速度 (px/s)。具体数は未確認。近似値（未確認）。 */
  const STEVE_CART_POWERED_SPEED = 950;
  /** エリトラ滑空の持続時間 (秒)。本家 §2 は「数秒」とのみあり、正確な秒数は未確認。3.0 秒とする。近似値（未確認）。 */
  const STEVE_ELYTRA_DURATION = 3.0;
  /** エリトラのロケット加速の時間 (秒)。本家 §2 は「ロケットの残り F35-36」とのみあり、
      ロケットの総時間は未確認。21F (0.35 秒) とする。近似値（未確認）。 */
  const STEVE_ELYTRA_ROCKET_T = 21 / 60;
  /** TNT の信管の自然爆発までの時間 (秒)。本家 §8 の未確認事項。10 秒とする。近似値（未確認）。 */
  const STEVE_TNT_FUSE = 10;
  /** TNT の爆発範囲 (px)。本家 §8 の未確認事項。ボブ-omb 並みの 110px とする。近似値（未確認）。 */
  const STEVE_TNT_RADIUS = 110;
  /** ブロックの上限 (スティーブあたり)。本家 §4 は「上限があり、ステージ依存」とのみあり、
      具体数は未確認。8 個とする。近似値（未確認）。 */
  const STEVE_BLOCK_CAP = 8;
  function fighterSteveCartRect(c) {
      return { x: c.x - STEVE_CART_W / 2, y: c.y - STEVE_CART_H / 2, w: STEVE_CART_W, h: STEVE_CART_H };
  }
  function fighterSteveTntRect(t) {
      return { x: t.x - STEVE_TNT_SIZE / 2, y: t.y - STEVE_TNT_SIZE / 2, w: STEVE_TNT_SIZE, h: STEVE_TNT_SIZE };
  }
  function fighterSteveBenchRect(b) {
      return { x: b.x - STEVE_BENCH_W / 2, y: b.y - STEVE_BENCH_H / 2, w: STEVE_BENCH_W, h: STEVE_BENCH_H };
  }
  function fighterSteveMineTerrain(stageId) {
      return STEVE_TERRAIN[stageId] ?? "neutral";
  }
  /** 採掘で使う道具の種類 (本家 §4 / SmashWiki: 土＝シャベル・木＝斧・石／鉄＝
      ツルハシ。無属性はステージで決まり、終点はシャベル、戦場／小戦場は
      ツルハシ。UI が atk.mineTool を読む。 */
  function fighterSteveMineTool(terrain, stageId) {
      if (terrain === "dirt")
          return "shovel";
      if (terrain === "wood")
          return "axe";
      if (terrain === "neutral" && stageId === "final")
          return "shovel";
      return "pickaxe";
  }
  /** 素材ポップを 1 件追加する (138。100 件で古いものから切る)。 */
  function fighterPushSteveMinePop(state, mat) {
      state.steveMinePops.push({ mat, at: state.frame });
      if (state.steveMinePops.length > 100)
          state.steveMinePops.splice(0, state.steveMinePops.length - 100);
  }
  /** 採掘で次に得る素材 (本家 §4: 素材列の進行位置は steveMineIdx で保持する。
      列の steveMineIdx 番目を返し、100 個を使い切ると最初から繰り返す。
      進行位置は掘るのをやめても保持され、KO でリセットする (本家通り)。 */
  function fighterSteveMineNext(f, stageId) {
      const col = STEVE_MINE_COLUMNS[fighterSteveMineTerrain(stageId)] ?? STEVE_MINE_COLUMNS.neutral;
      return col[f.steveMineIdx % col.length];
  }
  /** ツールの耐久を減らす。0 になったら素手になる (本家 §4)。 */
  function fighterSteveSpendToolDurability(f, pct) {
      if (!f.steveTool || f.steveTool.tier === "fist")
          return;
      f.steveTool.durability = Math.max(0, f.steveTool.durability - pct);
      if (f.steveTool.durability <= 0) {
          f.steveTool.tier = "fist";
          f.steveTool.durability = 0;
      }
  }
  /** 通常攻撃の開始時のツール耐久消費 (本家 §4)。金床 (空下) は鉄 1 を消費する。 */
  function fighterSteveSpendToolOnAttack(f, kind) {
      if (f.charId !== "steve" || !f.steveTool)
          return;
      if (kind === "dair") {
          // 金床: 鉄 1 を消費する (本家 §5)。鉄がない場合は失敗モーション (attack.fail)。
          if (f.steveMats.iron >= 1) {
              f.steveMats.iron -= 1;
          }
          else if (f.attack) {
              f.attack.fail = true;
          }
          return;
      }
      const cost = STEVE_TOOL_COST_PCT[kind];
      if (!cost || f.steveTool.tier === "fist")
          return;
      fighterSteveSpendToolDurability(f, cost[fighterSteveCostIdx(f.steveTool.tier)]);
  }
  /** 採掘の完了: 素材を得て、ツールの耐久を消費する (本家 §4)。
      金は 4 個、レッドストーンは 3 個 (1/3 単位)、他は 1 個。 */
  function fighterSteveGrantMine(state, f, mat) {
      const m = (mat ?? fighterSteveMineNext(f, state.stageId));
      const qty = m === "gold" ? 4 : m === "redstone" ? 3 : 1;
      const cap = m === "gold" ? 12 : m === "diamond" ? 5 : m === "redstone" ? 15 : 100;
      f.steveMats[m] = Math.min(cap, f.steveMats[m] + qty);
      f.steveMineIdx += 1;
      // 素材ポップ (138): UI が読んでスティーブの頭上にアイコンを流す。
      fighterPushSteveMinePop(state, m);
      if (f.steveTool && f.steveTool.tier !== "fist") {
          fighterSteveSpendToolDurability(f, STEVE_MINE_COST_PCT[fighterSteveCostIdx(f.steveTool.tier)]);
      }
  }
  /** クラフトの素材コスト (本家 §4): 新規作成は木 2・石 1・鉄 4・金 4・ダイヤ 1、
      修理は木 1・石 1・鉄 2・金 4・ダイヤ 1。 */
  const STEVE_TIERS = ["wood", "stone", "iron", "gold", "diamond"];
  const STEVE_CRAFT_CREATE = { wood: 2, stone: 1, iron: 4, gold: 4, diamond: 1 };
  const STEVE_CRAFT_REPAIR = { wood: 1, stone: 1, iron: 2, gold: 4, diamond: 1 };
  /** クラフト (本家 §4): 最上位の素材から試し、作れる最高 tier を作る。同じ tier なら修理する。 */
  function fighterSteveCraft(state, f) {
      const mats = f.steveMats;
      const cur = f.steveTool.tier === "fist" ? -1 : STEVE_TIERS.indexOf(f.steveTool.tier);
      for (let t = 4; t >= 0; t--) {
          const tier = STEVE_TIERS[t];
          if (t > cur) {
              const cost = STEVE_CRAFT_CREATE[tier];
              if (mats[tier] >= cost) {
                  mats[tier] -= cost;
                  f.steveTool.tier = tier;
                  f.steveTool.durability = 100;
                  return;
              }
          }
          else if (t === cur && f.steveTool.durability < 100) {
              const cost = STEVE_CRAFT_REPAIR[tier];
              if (mats[tier] >= cost) {
                  mats[tier] -= cost;
                  f.steveTool.durability = 100;
                  return;
              }
          }
      }
  }
  /** 作業台の召喚・再出現のコスト (本家 §4: 木 2・石 4・鉄 1 のいずれか、優先度順)。
      戻り値がなければ素材不足で召喚できない。 */
  function fighterSteveBenchCost(f) {
      const m = f.steveMats;
      if (m.wood >= 2)
          return "wood";
      if (m.stone >= 4)
          return "stone";
      if (m.iron >= 1)
          return "iron";
      return null;
  }
  /** 作業台の近くにいるか (本家 §4: 作業台の近くで通常必殺を押すとクラフトになる)。
      作業台の矩形から 40px 以内。 */
  function fighterSteveNearBench(state, f) {
      const b = state.steveBench;
      if (!b)
          return false;
      const r = fighterSteveBenchRect(b);
      const gapX = Math.max(r.x - (f.x + f.w), f.x - (r.x + r.w), 0);
      const gapY = Math.max(r.y - (f.y + f.h), f.y - (r.y + r.h), 0);
      return gapX <= 40 && gapY <= 40;
  }
  /** TNT の素材ポイント合計 (本家 §3: 土 2・木 5・石 5・鉄 10)。 */
  function fighterSteveTntPoints(f) {
      const m = f.steveMats;
      return m.dirt * 2 + m.wood * 5 + m.stone * 5 + m.iron * 10;
  }
  /** TNT の素材 50 ポイント分を安い素材から消費する (本家 §3)。足りなければ false。 */
  function fighterSteveSpendTnt(f) {
      if (fighterSteveTntPoints(f) < 50)
          return false;
      let need = 50;
      const m = f.steveMats;
      for (const k of ["dirt", "wood", "stone", "iron"]) {
          const pts = STEVE_TNT_POINTS[k];
          while (need > 0 && m[k] > 0) {
              m[k] -= 1;
              need -= pts;
          }
          if (need <= 0)
              break;
      }
      return true;
  }
  /** TNT を設置する (本家 §3)。地上は前方に感圧板付き、空中は真下に落下させる。 */
  function fighterPlaceSteveTnt(state, f) {
      if (!fighterSteveSpendTnt(f))
          return;
      const cx = f.x + f.w / 2;
      if (f.grounded) {
          state.steveTnts.push({
              x: cx + f.facing * 55, y: f.y + f.h - STEVE_TNT_SIZE / 2,
              fuseT: STEVE_TNT_FUSE, owner: state.fighters.indexOf(f),
              vy: 0, grounded: true, plate: true, armed: false, dmgTaken: 0, byPlate: false, stepper: null,
          });
      }
      else {
          state.steveTnts.push({
              x: cx, y: f.y + f.h + STEVE_TNT_SIZE / 2,
              fuseT: STEVE_TNT_FUSE, owner: state.fighters.indexOf(f),
              vy: 0, grounded: false, plate: false, armed: false, dmgTaken: 0, byPlate: false, stepper: null,
          });
      }
  }
  /** TNT の爆発 (本家 §3)。感圧板での起爆は近距離 28%・遠距離 14%、
      時間経過・攻撃での起爆は近距離 20%・遠距離 10% (後者は出典がファンWikiのみのため未確認)。
      自分にもダメージが入る (本家では TNT は自分にも当たる)。
      感圧板を踏んだ相手はふっとびが軽減される (軽減率は未確認。×0.5 とする。近似値（未確認）)。 */
  function fighterExplodeSteveTnt(state, tnt) {
      state.steveTnts = state.steveTnts.filter((t) => t !== tnt);
      const byPlate = !!tnt.byPlate;
      const nearDmg = byPlate ? 28 : 20;
      const farDmg = byPlate ? 14 : 10;
      const attacker = state.fighters[tnt.owner] ?? state.fighters[0];
      for (const f of state.fighters) {
          if (f.stocks <= 0 || f.respawn > 0 || f.invuln > 0)
              continue;
          const dx = f.x + f.w / 2 - tnt.x;
          const dy = f.y + f.h / 2 - tnt.y;
          const dist = Math.hypot(dx, dy);
          if (dist > STEVE_TNT_RADIUS + 40)
              continue;
          const dmg = dist < STEVE_TNT_RADIUS / 2 ? nearDmg : farDmg;
          const kbScale = tnt.stepper === state.fighters.indexOf(f) ? 0.5 : 1;
          fighterApplyHit(state, attacker, f, {
              damage: dmg, baseKb: 300 * kbScale, growthKb: 3.4 * kbScale, lift: 200,
              dir: dx >= 0 ? 1 : -1, x: tnt.x, y: tnt.y, heavy: true,
          });
      }
      // 設置物も爆発で壊れる (ブロック・トロッコ・作業台)。
      fighterDamageSteveEntity(state, attacker, tnt.x, tnt.y, STEVE_TNT_RADIUS, 30);
      // 連鎖: 近くの TNT も誘爆する (本家 §3)。
      for (const other of [...state.steveTnts]) {
          if (Math.abs(other.x - tnt.x) < STEVE_TNT_RADIUS && Math.abs(other.y - tnt.y) < STEVE_TNT_RADIUS) {
              other.fuseT = Math.min(other.fuseT, 0.25);
          }
      }
      state.shake = 1;
      state.shakeKind = "large"; // TNT の大爆発
  }
  /** ブロックを置く (本家 §4)。空中で通常必殺を押すと真下に置く。
      素材は最も弱いものから消費する (土 2・木 2・石 1・鉄 1)。
      画面端の近く・崖から手を離した直後は置けない。既存のブロックは置き換える。 */
  function fighterPlaceSteveBlock(state, f) {
      const mats = f.steveMats;
      const order = [["dirt", 2], ["wood", 2], ["stone", 1], ["iron", 1]];
      let mat = null;
      let cost = 0;
      for (const [k, c] of order) {
          if (mats[k] >= c) {
              mat = k;
              cost = c;
              break;
          }
      }
      if (!mat)
          return;
      // 画面端の近くには置けない (本家 §4。端から 80px とする。近似値（未確認）)。
      const stage = fighterGetStage(state.stageId);
      const cx = f.x + f.w / 2;
      if (cx < 80 || cx > stage.width - 80)
          return;
      // 崖から手を離した後、着地するまでは置けない (本家 §4)。
      if (f.steveBlockLock > 0 && !f.grounded)
          return;
      mats[mat] -= cost;
      const bx = cx - STEVE_BLOCK_W / 2;
      const by = f.y + f.h;
      const existing = state.steveBlocks.find((b) => Math.abs(b.x - bx) < STEVE_BLOCK_W / 2 && Math.abs(b.y - by) < STEVE_BLOCK_H / 2);
      if (existing) {
          existing.hp = STEVE_BLOCK_HP[mat];
          existing.material = mat;
          return;
      }
      const mine = state.steveBlocks.filter((b) => b.owner === state.fighters.indexOf(f));
      if (mine.length >= STEVE_BLOCK_CAP) {
          const oldest = mine.reduce((a, b) => (a.seq ?? 0) < (b.seq ?? 0) ? a : b);
          state.steveBlocks = state.steveBlocks.filter((b) => b !== oldest);
      }
      state.steveBlockSeq += 1;
      state.steveBlocks.push({ x: bx, y: by, w: STEVE_BLOCK_W, h: STEVE_BLOCK_H, hp: STEVE_BLOCK_HP[mat], material: mat, owner: state.fighters.indexOf(f), seq: state.steveBlockSeq });
  }
  /** 作業台を召喚する (本家 §4: シールド＋必殺。古い作業台は消え、新しいものが出る)。 */
  function fighterSummonSteveBench(state, f) {
      const cost = fighterSteveBenchCost(f);
      if (!cost)
          return;
      f.steveMats[cost] -= cost === "wood" ? 2 : cost === "stone" ? 4 : 1;
      state.steveBench = {
          x: f.x + f.w / 2 + f.facing * 70,
          y: f.y + f.h - STEVE_BENCH_H / 2,
          hp: 30, owner: state.fighters.indexOf(f), vy: 0,
      };
  }
  /** 固体 (足場・ブロック) の上面を探す。x..x+w の下にある最も高い上面を返す。
      bottom (対象の下端) から 12px 以内にある上面だけを拾う。
      作業台は本家通り背景物なので含めない (STEVE_HUD A-3)。 */
  function fighterSteveSurfaceBelow(state, x, w, bottom) {
      let best = null;
      const consider = (top, px, pw) => {
          if (x + w > px && x < px + pw && bottom >= top && bottom <= top + 12) {
              if (best == null || top < best)
                  best = top;
          }
      };
      for (const p of state.platforms)
          consider(p.y, p.x, p.w);
      for (const b of state.steveBlocks)
          consider(b.y, b.x, b.w);
      return best;
  }
  /** 天井に当たったか (エリトラの自由落下用。本家 §2)。頭が固体の内側に入ったら当たったとみなす。 */
  function fighterSteveHitsCeiling(f, state) {
      if (f.vy >= 0)
          return false;
      for (const p of state.platforms) {
          if (p.oneWay)
              continue;
          if (f.x + f.w > p.x && f.x < p.x + p.w && f.y >= p.y && f.y <= p.y + p.h)
              return true;
      }
      for (const b of state.steveBlocks) {
          if (f.x + f.w > b.x && f.x < b.x + b.w && f.y >= b.y && f.y <= b.y + b.h)
              return true;
      }
      // 作業台は背景物なので天井にならない (STEVE_HUD A-3)。
      return false;
  }
  /** トロッコを出す (本家 §1)。鉄 1 を消費する。金＋レッドストーンがあれば動力レールで出す。
      上限: スティーブ1人あたり同時1台 (STEVE_HUD A-1)。新しいトロッコを出すと
      古いものは消える (鉄は返さない)。 */
  function fighterSpawnSteveCart(state, f) {
      f.steveMats.iron = Math.max(0, f.steveMats.iron - 1);
      const powered = f.steveMats.gold >= 1 && f.steveMats.redstone >= 1;
      if (powered) {
          f.steveMats.gold -= 1;
          f.steveMats.redstone -= 1;
      }
      state.steveCartId += 1;
      const idx = state.fighters.indexOf(f);
      for (const old of [...state.steveCarts]) {
          if (old.owner !== idx)
              continue;
          // 古いトロッコを消す。捕まっている相手は解放する (本家 §1 の解放と同じ)。
          // 乗っているのが出す本人なら速度キックはなし (直後に新しいトロッコに乗る)。
          if (old.rider != null && old.rider !== idx) {
              const r = state.fighters[old.rider];
              if (r) {
                  r.steveRiding = false;
                  r.vx = (old.dir ?? 1) * 200;
                  r.vy = -200;
              }
          }
          if (old.captive != null) {
              const v = state.fighters[old.captive];
              if (v) {
                  v.cartCaptive = null;
                  v.vx = (old.dir ?? 1) * 400;
                  v.vy = -300;
                  v.hitstun = 0.3;
              }
          }
          state.steveCarts = state.steveCarts.filter((c) => c !== old);
      }
      f.steveRiding = false;
      state.steveCarts.push({
          x: f.x + f.w / 2, y: f.y + f.h - STEVE_CART_H / 2,
          vx: f.facing * 560, hp: STEVE_CART_HP, rider: idx,
          owner: idx, id: state.steveCartId, mounts: 0, hitCd: 0, captive: null, captiveT: 0,
          poweredT: powered ? 2 : 0, railAcc: 0, railLeft: 0, grounded: true, dir: f.facing, capCount: 0, vy: 0,
          stopT: 0, ageT: 0,
      });
      f.steveRiding = true;
      f.cartCaptive = null;
  }
  /** トロッコから降りる (本家 §1)。jumpOff = ジャンプで降りる (5F の降車モーション)。 */
  function fighterSteveDismount(state, f, jumpOff) {
      const idx = state.fighters.indexOf(f);
      const cart = state.steveCarts.find((c) => c.rider === idx);
      if (cart)
          cart.rider = null;
      f.steveRiding = false;
      if (jumpOff) {
          const char = (0, fighterGetCharacter)(f.charId);
          f.vy = char.jumpVel * 0.9;
          f.grounded = false;
          f.groundPlatform = -1;
          f.landingLag = Math.max(f.landingLag, 5 / 60);
      }
  }
  /** トロッコを壊す (本家 §1)。乗っているスティーブ・捕まっている相手を解放する。
      スティーブ自身が壊した場合は鉄を回収できる。 */
  function fighterDestroySteveCart(state, cart, bySteve) {
      state.steveCarts = state.steveCarts.filter((c) => c !== cart);
      if (cart.rider != null) {
          const r = state.fighters[cart.rider];
          if (r) {
              r.steveRiding = false;
              r.vx = (cart.dir ?? 1) * 200;
              r.vy = -200;
          }
      }
      if (cart.captive != null) {
          const v = state.fighters[cart.captive];
          if (v) {
              v.cartCaptive = null;
              v.vx = (cart.dir ?? 1) * 400;
              v.vy = -300;
              v.hitstun = 0.3;
          }
      }
      if (bySteve && bySteve.charId === "steve" && cart.owner === state.fighters.indexOf(bySteve)) {
          bySteve.steveMats.iron = Math.min(100, bySteve.steveMats.iron + 1);
      }
  }
  /** レール 1 本 (60px) の素材を消費する (本家 §1)。良い素材ほど長持ちする。素材がなければ false。 */
  function fighterSteveSpendRail(f) {
      const m = f.steveMats;
      for (const k of ["dirt", "wood", "stone", "iron"]) {
          if (m[k] > 0) {
              m[k] = Math.max(0, m[k] - 1 / STEVE_RAIL_DENSITY[k]);
              return true;
          }
      }
      return false;
  }
  /** 攻撃がスティーブの設置物 (ブロック・TNT・トロッコ・作業台) に当たったときの処理。
      設置物には 0.3 秒のヒット間隔を設ける (1 振りで 1 回だけ当たる)。
      戻り値: 何かに当たったか。 */
  function fighterDamageSteveEntity(state, attacker, cx, cy, radius, dmg) {
      let hit = false;
      const circleRect = (r) => {
          const nx = Math.max(r.x, Math.min(cx, r.x + r.w));
          const ny = Math.max(r.y, Math.min(cy, r.y + r.h));
          const dx = cx - nx;
          const dy = cy - ny;
          return dx * dx + dy * dy <= radius * radius;
      };
      for (const b of [...state.steveBlocks]) {
          if ((b.hitCd ?? 0) > 0)
              continue;
          if (circleRect(b)) {
              b.hp -= dmg;
              b.hitCd = 0.3;
              if (b.hp <= 0)
                  state.steveBlocks = state.steveBlocks.filter((x) => x !== b);
              hit = true;
          }
      }
      for (const t of [...state.steveTnts]) {
          if ((t.hitCd ?? 0) > 0)
              continue;
          if (circleRect(fighterSteveTntRect(t))) {
              // 攻撃すると少し弾き飛ばされ、起爆タイマーが短くなる。20% を超えると爆発する (本家 §3)。
              t.dmgTaken = (t.dmgTaken ?? 0) + dmg;
              t.fuseT = Math.min(t.fuseT, 0.5);
              t.hitCd = 0.3;
              t.x += cx >= t.x ? 12 : -12;
              if ((t.dmgTaken ?? 0) >= 20)
                  fighterExplodeSteveTnt(state, t);
              hit = true;
          }
      }
      for (const c of [...state.steveCarts]) {
          if ((c.hitCd ?? 0) > 0)
              continue;
          if (circleRect(fighterSteveCartRect(c))) {
              c.hp -= dmg;
              c.hitCd = 0.3;
              if (c.hp <= 0)
                  fighterDestroySteveCart(state, c, attacker);
              hit = true;
          }
      }
      const bench = state.steveBench;
      if (bench && (bench.hitCd ?? 0) <= 0 && circleRect(fighterSteveBenchRect(bench))) {
          bench.hp -= dmg;
          bench.hitCd = 0.3;
          // 作業台への攻撃はヒットストップが半分になる (本家 §4)。
          attacker.hitlag = Math.max(attacker.hitlag, fighterHitlagSeconds(dmg, false, false, 1) * 0.5);
          if (bench.hp <= 0) {
              state.steveBench = null;
              state.steveBenchRespawn = { owner: bench.owner ?? 0, t: 4 };
          }
          hit = true;
      }
      return hit;
  }
  /** スティーブの設置物の毎ティック更新 (本家 §1-§4)。fighterTickOnce の末尾から呼ぶ。 */
  function fighterUpdateSteveEntities(state, inputs) {
      const stage = fighterGetStage(state.stageId);
      const b = stage.blast;
      // ---- トロッコ ----
      for (const cart of [...state.steveCarts]) {
          const rider = cart.rider != null ? state.fighters[cart.rider] : null;
          // 乗っているスティーブがふっとばされた・復活した・つかまれたら降ろす (本家 §1)。
          if (rider && (rider.hitstun > 0 || rider.stocks <= 0 || rider.respawn > 0 || rider.ledge || rider.grabbedBy != null)) {
              cart.rider = null;
              rider.steveRiding = false;
          }
          cart.hitCd = Math.max(0, (cart.hitCd ?? 0) - FIGHTER_STEP);
          cart.poweredT = Math.max(0, (cart.poweredT ?? 0) - FIGHTER_STEP);
          // 縦: 足場・ブロック・作業台の上に乗る。乗れなければ落下する (本家 §1: 崖から落ちる)。
          const surf = fighterSteveSurfaceBelow(state, cart.x - STEVE_CART_W / 2, STEVE_CART_W, cart.y + STEVE_CART_H / 2 + 6);
          if (surf != null && cart.y + STEVE_CART_H / 2 >= surf - 2) {
              cart.y = surf - STEVE_CART_H / 2;
              cart.vy = 0;
              cart.grounded = true;
          }
          else {
              cart.grounded = false;
              cart.vy = (cart.vy ?? 0) + FIGHTER_GRAVITY * FIGHTER_STEP;
              cart.y += (cart.vy ?? 0) * FIGHTER_STEP;
          }
          // 横: 操縦 (乗車中)・惰性 (空のトロッコ)。
          if (rider && cart.rider != null) {
              const inp = inputs[cart.rider] ?? FIGHTER_EMPTY_INPUT;
              const dir = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
              const maxSpd = (cart.poweredT ?? 0) > 0 ? STEVE_CART_POWERED_SPEED : STEVE_CART_MAX_SPEED;
              if (cart.grounded) {
                  if (dir !== 0) {
                      if (Math.sign(cart.vx) === dir || Math.abs(cart.vx) < 5) {
                          cart.dir = dir;
                          cart.vx = fighterApproach(cart.vx, dir * maxSpd, 1200 * FIGHTER_STEP);
                      }
                      else {
                          // 反対方向へ行くにはまず完全停止する必要がある (本家 §1)。
                          cart.vx = fighterApproach(cart.vx, 0, 600 * FIGHTER_STEP);
                      }
                  }
                  else {
                      // 操作しなくてもトロッコは転がり続ける (本家 §1)。方向を押したときだけ
                      // 加速・減速する (反対方向へは一度止まる必要がある)。摩擦はほぼなし。
                      cart.vx = fighterApproach(cart.vx, 0, 30 * FIGHTER_STEP);
                  }
                  // レール: 60px ごとに素材を消費する。素材が尽きるとレールが敷けず、止まる (本家 §1)。
                  const spd = Math.abs(cart.vx);
                  if (spd > 10 && (cart.poweredT ?? 0) <= 0) {
                      cart.railAcc = (cart.railAcc ?? 0) + spd * FIGHTER_STEP;
                      if ((cart.railAcc ?? 0) >= 60) {
                          cart.railAcc = 0;
                          if (!fighterSteveSpendRail(rider))
                              cart.vx = fighterApproach(cart.vx, 0, 600 * FIGHTER_STEP);
                      }
                  }
              }
              else {
                  cart.vx = fighterApproach(cart.vx, 0, FIGHTER_AIR_FRICTION * FIGHTER_STEP);
              }
          }
          else if (cart.grounded) {
              cart.vx = fighterApproach(cart.vx, 0, 400 * FIGHTER_STEP);
          }
          else {
              cart.vx = fighterApproach(cart.vx, 0, FIGHTER_AIR_FRICTION * FIGHTER_STEP);
          }
          cart.x += cart.vx * FIGHTER_STEP;
          // 壁に当たると反対方向へ跳ね返る (本家 §1)。
          // 作業台は壁にならない (低い机のためトロッコは通り抜ける。近似)。
          {
              const rect = fighterSteveCartRect(cart);
              const solids = [];
              for (const p of state.platforms)
                  if (!p.oneWay)
                      solids.push(p);
              for (const bl of state.steveBlocks)
                  solids.push(bl);
              for (const s of solids) {
                  if (rect.x + rect.w > s.x && rect.x < s.x + s.w && rect.y + rect.h > s.y + 8 && rect.y < s.y + s.h) {
                      if (rect.x + rect.w / 2 < s.x + s.w / 2)
                          cart.x = s.x - STEVE_CART_W / 2;
                      else
                          cart.x = s.x + s.w + STEVE_CART_W / 2;
                      cart.vx = -cart.vx;
                      cart.dir = cart.vx >= 0 ? 1 : -1;
                      break;
                  }
              }
          }
          // 崖外で消える。
          if (cart.x < b.left - 100 || cart.x > b.right + 100 || cart.y > b.bottom + 100 || cart.y < b.top - 100) {
              if (cart.rider != null) {
                  const r = state.fighters[cart.rider];
                  if (r)
                      r.steveRiding = false;
              }
              if (cart.captive != null) {
                  const v = state.fighters[cart.captive];
                  if (v)
                      v.cartCaptive = null;
              }
              state.steveCarts = state.steveCarts.filter((c) => c !== cart);
              continue;
          }
          // 寿命 (STEVE_HUD A-1: 「ずっと存在する」を直す)。
          // 空のトロッコは、完全停止してから 3 秒で消える。乗っている・捕まえている間は消えない。
          // 空のまま 30 秒経っても消える (止まらない場合の安全弁)。
          if (cart.rider == null) {
              cart.ageT = (cart.ageT ?? 0) + FIGHTER_STEP;
              if (cart.captive == null) {
                  if (cart.grounded && Math.abs(cart.vx) < 5)
                      cart.stopT = (cart.stopT ?? 0) + FIGHTER_STEP;
                  else
                      cart.stopT = 0;
                  if ((cart.stopT ?? 0) >= STEVE_CART_STOP_DESPAWN || (cart.ageT ?? 0) >= STEVE_CART_MAX_AGE) {
                      fighterDestroySteveCart(state, cart, null);
                      continue;
                  }
              }
          }
          else {
              cart.stopT = 0;
              cart.ageT = 0;
          }
          // 捕まっている相手のタイマー (本家 §1: 60F + 蓄積% × 0.7F − 2F/回。最短 50F)。
          if (cart.captive != null) {
              cart.captiveT = (cart.captiveT ?? 0) - FIGHTER_STEP;
              if ((cart.captiveT ?? 0) <= 0) {
                  const v = state.fighters[cart.captive];
                  cart.captive = null;
                  if (v) {
                      v.cartCaptive = null;
                      v.vx = (cart.dir ?? 1) * 400;
                      v.vy = -300;
                      v.hitstun = 0.3;
                      v.grounded = false;
                  }
              }
          }
          // 再搭乗 (本家 §1): 降りた後、同じトロッコに最大 2 回まで再搭乗できる。
          if (cart.rider == null && cart.captive == null) {
              const owner = state.fighters[cart.owner ?? 0];
              if (owner && owner.charId === "steve" && owner.stocks > 0 && owner.respawn <= 0 && owner.hitstun <= 0 && !owner.ledge && (cart.mounts ?? 0) < 2
                  && owner.x + owner.w > cart.x - STEVE_CART_W / 2 && owner.x < cart.x + STEVE_CART_W / 2
                  && owner.y + owner.h > cart.y - STEVE_CART_H / 2 && owner.y < cart.y + STEVE_CART_H / 2) {
                  cart.rider = cart.owner ?? 0;
                  cart.mounts = (cart.mounts ?? 0) + 1;
                  owner.steveRiding = true;
              }
          }
          // 空のトロッコ: 地上の相手を捕まえ、空中の相手をふっとばす (本家 §1)。
          if (cart.rider == null && cart.captive == null && (cart.hitCd ?? 0) <= 0) {
              for (let i = 0; i < state.fighters.length; i++) {
                  const f = state.fighters[i];
                  if (f.stocks <= 0 || f.respawn > 0 || f.invuln > 0 || f.ledge)
                      continue;
                  const overlap = f.x + f.w > cart.x - STEVE_CART_W / 2 && f.x < cart.x + STEVE_CART_W / 2
                      && f.y + f.h > cart.y - STEVE_CART_H / 2 && f.y < cart.y + STEVE_CART_H / 2;
                  if (!overlap)
                      continue;
                  if (f.grounded) {
                      const frames = Math.max(50, 60 + f.damage * 0.7 - 2 * (cart.capCount ?? 0));
                      cart.captive = i;
                      cart.captiveT = frames / 60;
                      cart.capCount = (cart.capCount ?? 0) + 1;
                      f.cartCaptive = cart.id ?? 0;
                      break;
                  }
                  else {
                      const owner = state.fighters[cart.owner ?? 0] ?? f;
                      fighterApplyHit(state, owner, f, {
                          damage: 7, baseKb: 260, growthKb: 3.0, lift: 120,
                          dir: cart.dir ?? 1, x: cart.x, y: cart.y, heavy: false,
                      });
                      cart.hitCd = 0.4;
                      break;
                  }
              }
          }
          // 乗車中のトロッコのヒット (本家 §1: 速度依存ダメージ。遅いほど 7.5%、速いほど 15.6%、動力レールは 19%)。
          if (cart.rider != null && rider && (cart.hitCd ?? 0) <= 0) {
              for (let i = 0; i < state.fighters.length; i++) {
                  if (i === cart.rider)
                      continue;
                  const f = state.fighters[i];
                  if (f.stocks <= 0 || f.respawn > 0 || f.invuln > 0 || f.ledge)
                      continue;
                  if (f.x + f.w > cart.x - STEVE_CART_W / 2 && f.x < cart.x + STEVE_CART_W / 2
                      && f.y + f.h > cart.y - STEVE_CART_H / 2 && f.y < cart.y + STEVE_CART_H / 2) {
                      const spd = Math.abs(cart.vx);
                      const dmg = (cart.poweredT ?? 0) > 0 ? 19 : 7.5 + Math.min(1, spd / STEVE_CART_MAX_SPEED) * 8.1;
                      fighterApplyHit(state, rider, f, {
                          damage: dmg, baseKb: 260, growthKb: 3.0, lift: 120,
                          dir: cart.dir ?? 1, x: cart.x, y: cart.y, heavy: dmg >= 12,
                      });
                      cart.hitCd = 0.4;
                      break;
                  }
              }
          }
          // ケープ / リフレクターで跳ね返す (本家 §1: 空のトロッコも飛び道具として反射可能。
          // 速度を保ったまま方向反転し、スティーブは操作を継続できる)。
          for (let i = 0; i < state.fighters.length; i++) {
              const f = state.fighters[i];
              if (i === cart.rider || f.respawn > 0 || !f.attack)
                  continue;
              const beh = f.attack.behavior;
              // ダブルダッシュアタック (K-NEW-3): F7-17 で飛び道具を反射する (def の reflectWindow)。
              if (beh !== "cape" && beh !== "reflector" && f.attack.kind !== "doubleDashAttack")
                  continue;
              const def = fighterAttackDefOf(f, f.attack.kind);
              // 反射窓 (C-MA3): ケープは反射 F9-20・接触 F12-14 で窓が違う。
              // reflectWindow があればそちらを使い、なければ技の判定窓。
              const rw = def.reflectWindow;
              const inReflect = rw ? (f.attack.t >= rw[0] && f.attack.t <= rw[1]) : (f.attack.t >= def.startup && f.attack.t <= def.startup + def.active);
              if (!inReflect)
                  continue;
              const cx = f.x + f.w / 2;
              const cy = f.y + f.h * 0.42;
              const dx = cart.x - cx;
              const dy = cart.y - cy;
              if (beh === "cape" && Math.sign(dx) !== f.facing)
                  continue;
              if (dx * dx + dy * dy < 90 * 90) {
                  cart.vx = -cart.vx;
                  cart.dir = cart.vx >= 0 ? 1 : -1;
                  if (cart.rider == null)
                      cart.owner = i;
                  break;
              }
          }
          // ライダーはトロッコの上に固定される (本家 §1)。
          if (cart.rider != null && rider) {
              rider.x = cart.x - rider.w / 2;
              rider.y = cart.y - STEVE_CART_H / 2 - rider.h;
              rider.vx = cart.vx;
              rider.vy = 0;
              rider.grounded = cart.grounded ?? false;
              rider.groundPlatform = -1;
          }
      }
      // ---- TNT ----
      for (const tnt of [...state.steveTnts]) {
          // 感圧板: 設置から 0.5 秒後に作動する (本家 §3。正確な時間は未確認。近似値（未確認）)。
          if (tnt.plate && !tnt.armed && tnt.fuseT <= STEVE_TNT_FUSE - 0.5)
              tnt.armed = true;
          // 落下 (空中設置)。足場・ブロック・作業台に着地する。
          if (!tnt.grounded) {
              tnt.vy = (tnt.vy ?? 0) + FIGHTER_GRAVITY * FIGHTER_STEP;
              tnt.y += (tnt.vy ?? 0) * FIGHTER_STEP;
              const rect = fighterSteveTntRect(tnt);
              const surf = fighterSteveSurfaceBelow(state, rect.x, rect.w, rect.y + rect.h + 6);
              if (surf != null && rect.y + rect.h >= surf - 2) {
                  tnt.y = surf - STEVE_TNT_SIZE / 2;
                  tnt.vy = 0;
                  tnt.grounded = true;
              }
          }
          // 感圧板: 誰かが踏むと起爆する (本家 §3)。トロッコが踏んでも起爆する。
          if (tnt.plate && tnt.armed && tnt.grounded) {
              let stepper = null;
              for (let i = 0; i < state.fighters.length; i++) {
                  const f = state.fighters[i];
                  if (f.stocks <= 0 || f.respawn > 0)
                      continue;
                  if (Math.abs(f.x + f.w / 2 - tnt.x) < 40 && Math.abs(f.y + f.h - (tnt.y + STEVE_TNT_SIZE / 2)) < 24) {
                      stepper = i;
                      break;
                  }
              }
              if (stepper == null) {
                  for (const c of state.steveCarts) {
                      if (Math.abs(c.x - tnt.x) < 50 && Math.abs(c.y + STEVE_CART_H / 2 - (tnt.y + STEVE_TNT_SIZE / 2)) < 24) {
                          stepper = -1;
                          break;
                      }
                  }
              }
              if (stepper != null) {
                  // 感圧板を押してから F13-15 に爆発判定が出る (本家 §3)。
                  tnt.fuseT = Math.min(tnt.fuseT, 14 / 60);
                  tnt.armed = false;
                  tnt.byPlate = true;
                  tnt.stepper = stepper >= 0 ? stepper : null;
              }
          }
          tnt.fuseT -= FIGHTER_STEP;
          if (tnt.fuseT <= 0)
              fighterExplodeSteveTnt(state, tnt);
      }
      // ---- ブロック ----
      for (const b of [...state.steveBlocks]) {
          b.hitCd = Math.max(0, (b.hitCd ?? 0) - FIGHTER_STEP);
          // 耐久の自然減少 (本家 §4: 0.02 HP/F。誰かが上に立っている・設置境界にあると ×8)。
          const stoodOn = state.fighters.some((f) => f.grounded && Math.abs(f.y + f.h - b.y) < 3 && f.x + f.w > b.x && f.x < b.x + b.w);
          b.hp -= stoodOn ? 0.08 : 0.01;
          // スティーブから横 150 単位 (約 875px)・縦 100 単位 (約 583px) 以上離れると
          // 耐久が即 3 になる (本家 §4)。
          const owner = state.fighters[b.owner ?? 0];
          if (owner && (Math.abs(owner.x + owner.w / 2 - (b.x + b.w / 2)) > 875 || Math.abs(owner.y + owner.h / 2 - (b.y + b.h / 2)) > 583)) {
              b.hp = Math.min(b.hp, 3);
          }
          if (b.hp <= 0)
              state.steveBlocks = state.steveBlocks.filter((x) => x !== b);
      }
      // ---- 作業台 ----
      for (const t of [...state.steveTnts])
          t.hitCd = Math.max(0, (t.hitCd ?? 0) - FIGHTER_STEP);
      const bench = state.steveBench;
      if (bench) {
          bench.hitCd = Math.max(0, (bench.hitCd ?? 0) - FIGHTER_STEP);
          // 落下 (召喚直後に足場がなければ落ちる)。下に固体がなければ崖外で消え、再出現する (本家 §4)。
          bench.vy = (bench.vy ?? 0) + FIGHTER_GRAVITY * FIGHTER_STEP;
          bench.y += (bench.vy ?? 0) * FIGHTER_STEP;
          const rect = fighterSteveBenchRect(bench);
          const surf = fighterSteveSurfaceBelow(state, rect.x, rect.w, rect.y + rect.h + 6);
          if (surf != null && rect.y + rect.h >= surf - 2) {
              bench.y = surf - STEVE_BENCH_H / 2;
              bench.vy = 0;
          }
          if (bench.y > b.bottom + 100 || bench.x < b.left - 100 || bench.x > b.right + 100) {
              state.steveBench = null;
              state.steveBenchRespawn = { owner: bench.owner ?? 0, t: 4 };
          }
      }
      // 作業台の再出現 (本家 §4 / STEVE_BENCH (b)-3: 壊されてから 4 秒後にスティーブの
      // 真上に自動で再出現するが、素材を消費する。木 2・石 4・鉄 1 の優先順。足りな
      // ければ素材が揃うまで待つ (タイマーは 0 のまま毎ティック再確認する))。
      if (!state.steveBench && state.steveBenchRespawn) {
          const rs = state.steveBenchRespawn;
          rs.t -= FIGHTER_STEP;
          if (rs.t <= 0) {
              const owner = state.fighters[rs.owner];
              if (owner && owner.stocks > 0) {
                  const cost = fighterSteveBenchCost(owner);
                  if (cost != null) {
                      owner.steveMats[cost] -= cost === "wood" ? 2 : cost === "stone" ? 4 : 1;
                      state.steveBench = { x: owner.x + owner.w / 2, y: owner.y - 60, hp: 30, owner: rs.owner, vy: 0 };
                      state.steveBenchRespawn = null;
                  }
                  // 素材不足のときは steveBenchRespawn を残し、次ティックも再確認する。
              }
              else {
                  state.steveBenchRespawn = null;
              }
          }
      }
  }
  function fighterApproach(value, target, delta) {
      if (value < target)
          return Math.min(target, value + delta);
      if (value > target)
          return Math.max(target, value - delta);
      return target;
  }
  /** 矩形の重なり判定 (中心座標) */
  /** 状態別の実効身長係数 (196Z3 1-1。本家: しゃがみ・ガード・ダウン・埋まりで
      ハートボックスの高さが変わる。旧仕様は全状態で立ちサイズ固定だったため、
      ダウン中のマリオ (描画 35px) に判定上端 78px の箱が付いていた)。
      係数は暫定値 (しゃがみはキャラ別 0.6〜0.78 の範囲で一律 0.7)。
      タンブル中は回転後の AABB に近似 (0.75)。 */
  function fighterStateHeightFactor(f) {
      if (f.downed > 0)
          return 0.3;
      if (f.buried > 0)
          return 0.3;
      // タンブル中は回転体のため高さはほぼ全身 (1.0)。0.75 倍にすると
      // スクリューアタック等の多段ヒットでタンブル突入後の段が外れる (§28)。
      if (f.tumble)
          return 1;
      if (f.shielding)
          return 0.88;
      if (f.crouchT > 0)
          return 0.7;
      return 1;
  }
  /** 実効ハートボックス (足元アンカー。ダウン・しゃがみ等は上端が下がる)。
      タンブル中は回転するため中心アンカーにする。 */
  function fighterHurtboxRect(f) {
      const effH = f.h * fighterStateHeightFactor(f);
      // 埋まりは頭・上半身が地上に出るため上端アンカー (足元アンカーだと頭が判定外になり
      // ジャブが当たらなくなる)。ダウン中は体が地面に横たわるため足元アンカー。
      // タンブル中は回転後 AABB に近似して中心アンカー。
      let top, bottom;
      if (f.tumble) {
          top = f.y + f.h / 2 - effH / 2;
          bottom = f.y + f.h / 2 + effH / 2;
      }
      else if (f.buried > 0) {
          top = f.y;
          bottom = f.y + effH;
      }
      else {
          top = f.y + f.h - effH;
          bottom = f.y + f.h;
      }
      return { left: f.x, right: f.x + f.w, top, bottom };
  }
  function fighterCircleHitsBox(cx, cy, r, f) {
      const box = fighterHurtboxRect(f);
      const nx = Math.max(box.left, Math.min(cx, box.right));
      const ny = Math.max(box.top, Math.min(cy, box.bottom));
      const dx = cx - nx;
      const dy = cy - ny;
      return dx * dx + dy * dy <= r * r;
  }
  /** 攻撃の判定位置。hitDir があればそれを優先する (後ろ空中は後方、空中ニュートラルは
      全方位 = 中心、上空中は頭上、下空中は足元)。未指定のワザは従来通りワザ種別で決める。 */
  function fighterHitboxCenter(f, def) {
      const dir = def.hitDir;
      if (def.kind === "usmash" || def.kind === "utilt") {
          // 地上上ワザ: 頭上中心だけだと、背の高い攻撃側の頭部より背の低い相手の頭が
          // 下にあり、横に隣接しても円が届かなかった (ドンキー utilt vs カービィ等)。
          // 前方の弧も覆うよう少し前に、短い相手にも当たるよう少し低めに置く。
          return { x: f.x + f.w / 2 + f.facing * def.reach * 0.1, y: f.y + f.h * 0.3 };
      }
      if (dir === "up" || def.kind === "uair") {
          // 頭上中心。y - 6 だと頭の真上だけで、背の低い相手 (カービィ) に隣接しても
          // 当たらなかったため、頭部〜上半身を覆う位置にした。
          return { x: f.x + f.w / 2, y: f.y + f.h * 0.15 };
      }
      if (dir === "back") {
          // 後方判定 (138): 下ワザ系は足元・それ以外は上半身の高さで後ろに出す。
          // dsmash の後ろ多段 (スティーブ下スマ後ろ) がこの分岐を使うため、
          // 下ワザ分岐より先に判定する (従来は dsmash が先に前方を返していた)。
          const low = def.kind === "dsmash" || def.kind === "dtilt" || def.kind === "dair";
          return { x: f.x + f.w / 2 - f.facing * def.reach, y: low ? f.y + f.h - 6 : f.y + f.h * 0.42 };
      }
      if (dir === "down" || def.kind === "dsmash" || def.kind === "dtilt" || def.kind === "dair") {
          // 前方・足元。下強攻撃や下スマッシュは前方にも届く (旧仕様は体の真下だけで届かなかった)。
          return { x: f.x + f.w / 2 + f.facing * def.reach, y: f.y + f.h - 6 };
      }
      if (dir === "center") {
          return { x: f.x + f.w / 2, y: f.y + f.h * 0.5 };
      }
      if (dir === "rise") {
          // 上昇系スピン (スクリューアタック): 判定は体中心の真上・前方オフセットなし。
          // 本家は回転しながら上昇し、真上の相手を吸い込む。汎用の前方オフセット
          // (facing×reach) を使うと、真上の相手への距離に横ズレが加わって判定が
          // 際どくなり、幅変更 (サムス 56→67、196Z3 項目12) だけで吸い込みが外れて
          // 多段が 12 段→6 段に崩れる (§28 回帰)。y は汎用と同じ h*0.42。
          return { x: f.x + f.w / 2, y: f.y + f.h * 0.42 };
      }
      return { x: f.x + f.w / 2 + f.facing * def.reach, y: f.y + f.h * 0.42 };
  }
  /** キャラのワザ上書きを反映した攻撃定義。
      上書きで秒数が変わった場合はフレーム数も秒数から再計算する。 */
  function fighterGetMoveDef(charId, kind) {
      const base = FIGHTER_ATTACKS[kind];
      const over = FIGHTER_CHARACTERS[charId]?.moves?.[kind];
      // 技ごとのヒットラグ倍率 h が未指定の場合、キャラ既定 (カズヤ 0.4 倍など) を使う。
      // 上書きがないキャラは base をそのまま返す (hitlagMult は未指定 = 1.0)。
      const charH = FIGHTER_CHARACTERS[charId]?.hitlagMult;
      if (!over && charH == null)
          return base;
      const merged = { ...base, ...over };
      if (merged.hitlagMult == null)
          merged.hitlagMult = charH ?? 1;
      if (over) {
          if (over.startup != null && over.startupF == null)
              merged.startupF = Math.round(over.startup * 60);
          if (over.active != null && over.activeF == null)
              merged.activeF = Math.round(over.active * 60);
          if (over.recovery != null && over.recoveryF == null)
              merged.recoveryF = Math.round(over.recovery * 60);
      }
      return merged;
  }
  function fighterSpecialDefOf(f, kind) {
      const s = (0, fighterGetCharacter)(f.charId).specials;
      return kind === "neutralB" ? s.neutral : kind === "sideB" ? s.side : kind === "upB" ? s.up : s.down;
  }
  function fighterBehaviorOf(f, kind) {
      if (kind === "neutralB" || kind === "sideB" || kind === "upB" || kind === "downB") {
          return fighterSpecialDefOf(f, kind).behavior;
      }
      return null;
  }
  /** チップ判定の距離 (NEW_CHARS N1): 攻撃者の中心から相手の中心までの距離が
      先端範囲 [tipFrom, tipTo] に入っているか。判定方向で測る
      (上・下は垂直距離、それ以外は水平距離)。 */
  function fighterIsTipDistance(f, victim, d) {
      if (d.tip == null)
          return false;
      const dir = d.hitDir;
      const cx = f.x + f.w / 2;
      const cy = f.y + f.h / 2;
      const vcx = victim.x + victim.w / 2;
      const vcy = victim.y + victim.h / 2;
      const dist = dir === "up" || dir === "down" ? Math.abs(vcy - cy) : Math.abs(vcx - cx);
      const tipFrom = d.tipFrom ?? d.reach + d.radius * 0.5;
      const tipTo = d.tipTo ?? Infinity;
      return dist >= tipFrom && dist <= tipTo;
  }
  /** マルスのチップ (剣先) の吹っ飛び倍率 (C-M1。本家 Dragdown の BKB/KBG 比)。
      先端はダメージだけでなく BKB/KBG も高い。比が未確認の技は横強の比を
      近似値として使う (チップが根元より強い方向は本家と同じ)。 */
  // マルスのチップ (剣先) の吹っ飛び倍率 (C-M1。本家 Kurogane Hammer の BKB/KBG 比)。
  // 先端はダメージだけでなく BKB/KBG も高い。比は技ごとに違うため、
  // 未確認の技に横強の比を流用してはいけない (旧フォールバックは全技に
  // {1.83, 1.21} を掛けており、上スマ先端 (本家 ×0.89) などが大幅に強すぎた)。
  const TIPPER_KB = {
      ftilt: { base: 55 / 30, growth: 85 / 70 },
      fsmash: { base: 80 / 48, growth: 80 / 75 },
      dash: { base: 95 / 35, growth: 55 / 60 },
      neutralB: { base: 60 / 30, growth: 100 / 90 },
      dance4neutral: { base: 85 / 74, growth: 125 / 103 },
      dtilt: { base: 50 / 40, growth: 1 },
      usmash: { base: 40 / 45, growth: 95 / 90 },
      bair: { base: 1, growth: 94 / 85 },
      uair: { base: 1, growth: 84 / 80 },
      dair: { base: 20 / 30, growth: 80 / 70 },
  };
  /** チップ時の baseKb/growthKb 倍率。チップのない技・マルス以外は null。 */
  function fighterTipperKbMult(f, kind) {
      if (f.charId !== "marth")
          return null;
      if (kind === "sideB") {
          // ダンシングブレイド 4 段目 (中立) のみチップ倍率がある (C-M1)。
          if (f.danceStage === 4 && (f.danceBranch === "neutral" || f.danceBranch == null))
              return TIPPER_KB.dance4neutral;
          return null;
      }
      // 比が未確認の技は倍率なし (null) を返す。横強の比の流用は誤りのため廃止。
      // (弱1/弱2・空N・下スマ前後・空前は段別・前後で比が違うため、単一の比では
      // 表現できない。現状は倍率なしとし、段別チップ絶対値への移行は別途行う)。
      return TIPPER_KB[kind] ?? null;
  }
  /** 部位別ダメージの解決 (NEW_CHARS N1)。d の tip / tipFrames / damageFalloff /
      meteorFrames を見て、そのヒットの実ダメージ・メテオ・電気・セミスパイクを返す。
      先端がある技は、先端に当たったときだけチップダメージ・メテオ・電気・
      セミスパイクが付く (マルス空下・ヨッシー空前・ファルコンのニー)。
      根元は通常判定になる。 */
  function fighterResolveZoneHit(f, victim, d, dmg, frame) {
      let damage = dmg;
      // 時間減衰 (ファルコンキック・サムス空N・ヨッシー空N など): 最後に当てはまる段を採用する。
      if (d.damageFalloff) {
          for (const fall of d.damageFalloff) {
              if (frame >= fall.fromF)
                  damage = fall.damage;
          }
      }
      // 吹っ飛び角度の既定: 技定義の angleDeg (フォックス空中イリュージョン 60° など)。
      // シールドブレイカーの角度変更 (C-M11): 上は急角度、下は浅い角度 (近似値)。
      let angleDeg = d.angleDeg;
      if (f.charId === "marth" && d.kind === "neutralB" && f.shieldBreakerAngle !== 0) {
          angleDeg = f.shieldBreakerAngle === 1 ? 60 : 15;
      }
      // ドルフィンスラッシュ (C-M10): 先端は桜井角度 (361°・地上の相手は水平)、
      // 根本は 74° で上へ。後半 (F7〜) は BKB20/KBG90 で吹っ飛びが弱い (前半 70/74)。
      // 先端・根元の境界は def の tipFrom (196Z3 §51)。旧 50px は押し出し後の
      // 最小隣接距離 (マルス 54 + リンク 61 の半幅和 57.5px) を下回り、根元が
      // 到達不能だった (先端・根元とも 43.6°)。tipFrom 68px なら隣接は根元、
      // 剣先 (78.5px) は先端になる。角度も def 参照 (先端 angleDeg・根元 rootAngleDeg)。
      if (f.charId === "marth" && d.kind === "upB") {
          const dist = Math.abs((victim.x + victim.w / 2) - (f.x + f.w / 2));
          const late = frame >= 7;
          const tipFrom = d.tipFrom ?? 50;
          return {
              damage,
              spike: false, electric: false, effect: d.effect, semiSpike: false, shieldBonus: d.shieldBonus ?? 0,
              baseKb: late ? d.baseKb * (20 / 70) : d.baseKb,
              growthKb: late ? d.growthKb * (90 / 74) : d.growthKb,
              angleDeg: dist >= tipFrom ? (d.angleDeg ?? 361) : (d.rootAngleDeg ?? 74),
          };
      }
      // メテオ窓 (マルス空下 F11 のみ・ヨッシー空前 F16–17 など): 窓の外は通常判定。
      const inMeteor = !d.meteorFrames || (frame >= d.meteorFrames[0] && frame <= d.meteorFrames[1]);
      const inTipFrames = !d.tipFrames || (frame >= d.tipFrames[0] && frame <= d.tipFrames[1]);
      if (d.tip != null) {
          if (inTipFrames && fighterIsTipDistance(f, victim, d)) {
              // チップ (C-M1): ダメージだけでなく baseKb/growthKb も上がる。
              const mult = fighterTipperKbMult(f, d.kind);
              return {
                  damage: d.tip,
                  spike: (d.spike ?? false) && inMeteor,
                  electric: !!d.electric,
                  effect: d.effect ?? (d.electric ? "electric" : undefined),
                  semiSpike: !!d.semiSpike,
                  shieldBonus: d.shieldBonus ?? 0,
                  baseKb: mult ? d.baseKb * mult.base : undefined,
                  growthKb: mult ? d.growthKb * mult.growth : undefined,
                  angleDeg,
              };
          }
          return { damage, spike: false, electric: false, effect: d.effect, semiSpike: false, shieldBonus: d.shieldBonus ?? 0, angleDeg };
      }
      return {
          damage: (d.spike && inMeteor && d.meteorDamage != null) ? d.meteorDamage : damage,
          spike: (d.spike ?? false) && inMeteor,
          electric: !!d.electric,
          effect: d.effect ?? (d.electric ? "electric" : undefined),
          semiSpike: !!d.semiSpike,
          shieldBonus: d.shieldBonus ?? 0,
          angleDeg,
      };
  }
  /** ダンシングブレイドの現在の段の移行受付窓 [開始F, 終了F] (NEW_CHARS N3)。
      4 段目は移行なしのため null。 */
  function fighterDanceChainWindow(f) {
      const spec = (0, fighterGetCharacter)(f.charId).specials.side;
      if (spec.behavior !== "dancingBlade")
          return null;
      if (f.danceStage === 1)
          return spec.chainWindow ?? null;
      const stage = spec.danceStages?.[f.danceStage - 2];
      return stage?.chainWindow ?? null;
  }
  /** ファイターの攻撃定義 (必殺ワザはキャラの SpecialDef から組み立てる)。 */
  function fighterAttackDefOf(f, kind) {
      if (kind === "neutralB" || kind === "sideB" || kind === "upB" || kind === "downB") {
          let spec = fighterSpecialDefOf(f, kind);
          // マルス ダンシングブレイド (NEW_CHARS N3): 段・分岐ごとの技データを使う。
          // danceStage 1 = 基本定義 (spec 本体)。2 段目以降は danceStages[段-2] の
          // neutral/up/down を次段の定義として使う (下段がない 2 段目は下入力で neutral)。
          if (spec.behavior === "dancingBlade" && f.danceStage > 1 && spec.danceStages) {
              const stage = spec.danceStages[f.danceStage - 2];
              const branch = f.danceBranch === "up" ? stage?.up :
                  f.danceBranch === "down" ? (stage?.down ?? stage?.neutral) : stage?.neutral;
              if (branch)
                  spec = branch;
          }
          const d = {
              kind, startup: spec.startup, active: spec.active, recovery: spec.recovery,
              startupF: Math.round(spec.startup * 60),
              activeF: Math.round(spec.active * 60),
              recoveryF: Math.round(spec.recovery * 60),
              landingLagF: spec.landingLagF ?? 0,
              damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
              // 上必殺ワザは縦吹っ飛び 2.2 倍 (上ブラストを引き上げても高%で上から撃墜するため)
              vyMult: kind === "upB" ? 2.2 : 1,
              reach: spec.reach, radius: spec.radius, cooldown: 0.03,
              // 上必殺ワザ中は横への操縦を残す (復帰でステージへ戻れるように)。他は 0.3。
              moveScale: kind === "upB" ? 0.6 : 0.3,
              // 技ごとのヒットラグ倍率 h。必殺ワザはキャラ既定を使う (カズヤ 0.4 倍など)。
              hitlagMult: (0, fighterGetCharacter)(f.charId).hitlagMult ?? 1,
              // 多段ヒット (本家 §14-2): DK 上B など。UI は hits の長さで多段を判定する。
              hits: spec.hits,
              // 必殺ワザのメテオ / 電気属性も SpecialDef から伝播させる。
              // (以前はここで落としていたため DK ハンドスラップのメテオや
              //  ピカチュウ ボルテッカーの電気属性がゲーム内で発火しなかった。)
              spike: spec.spike ?? false,
              electric: spec.electric ?? false,
              // ヒット火花の属性 (V-SP1) も SpecialDef から伝播させる。未指定時は
              // electric なら "electric" (ピカチュウ ボルテッカー等)。
              effect: spec.effect ?? (spec.electric ? "electric" : undefined),
              // 着地ヒット (NEW_CHARS: ファルコンキック 9% / ヨッシーボム 4%)。
              landingHit: spec.landingHit,
              // 飛び道具の種類 (NEW_CHARS: ホーミングミサイル / ボム / タマゴ投げ)。
              // 伝播させないとデータチェック (fighterAttackDefOf) で読めない。
              projectile: spec.projectile,
              // 部位別ダメージ (NEW_CHARS N1): チップ・減衰・メテオ窓・セミスパイク・
              // シールド削りも SpecialDef から伝播させる。
              tip: spec.tip, tipFrom: spec.tipFrom, tipTo: spec.tipTo, tipFrames: spec.tipFrames,
              damageFalloff: spec.damageFalloff,
              meteorFrames: spec.meteorFrames, meteorDamage: spec.meteorDamage,
              // 攻撃側だけヒットラグを受けない (カズヤ デビルフィスト。S-M10)。
              noAttackerHitlag: spec.noAttackerHitlag ?? false,
              semiSpike: spec.semiSpike, shieldBonus: spec.shieldBonus,
              // シールドストゥン倍率 m (196Z3 5-2)。SpecialDef から伝播させる。
              shieldstunMult: spec.shieldstunMult,
              // 間接・固定ふっとび・反射窓・反射倍率 (S-PR2b / S-RF1 / C-MA3 / C-MA4 / C-MA5)。
              // SpecialDef から伝播させる (以前は落としていたためケープの固定ふっとびや
              // 反射窓がゲーム内で発火しなかった)。
              indirect: spec.indirect, directProjectile: spec.directProjectile, fixedKb: spec.fixedKb, angleDeg: spec.angleDeg,
              // 根元の吹っ飛び角度 (196Z3 §51。ドルフィンスラッシュ)。SpecialDef から伝播させる。
              rootAngleDeg: spec.rootAngleDeg,
              reflectWindow: spec.reflectWindow,
              reflectDmgMult: spec.reflectDmgMult, reflectSpeedMult: spec.reflectSpeedMult,
              reflectLifeMult: spec.reflectLifeMult, reflectMaxDmg: spec.reflectMaxDmg,
              // カウンターの反撃倍率 (クルール ガットチェック 1.5倍・マルス 1.2倍)。
              counterMult: spec.counterMult,
          };
          if (spec.behavior === "chargePunch") {
              // ジャイアントパンチ (UFD): フルチャージは地上 28% / 空中 25%。
              // 無ため 10% は共通。半チャージは地上 19% / 空中 17.5%。
              const c = f.attack?.charge ?? 0;
              d.damage = f.grounded ? 10 + 18 * c : 10 + 15 * c;
              // 発生・総Fはため量で変わる (UFD): 無ためは発生 26F / 総 62F
              // (7F のため前ラグ込み)。フルチャージは発生 19F / 総 47F。
              if (c < 1) {
                  d.startup = 26 / 60;
                  d.startupF = 26;
                  d.recovery = 31 / 60;
                  d.recoveryF = 31;
              }
              // 吹っ飛びもため量で変わる (本家: 無ため BKB45/KBG70、フル BKB35/KBG73。
              // SSB4→SSBU 変更表)。旧: ため量に関わらず固定 420/4.4 で、無ためが
              // フル並みに吹っ飛んでいた。比率法 (2点較正) で換算:
              // growthKb = 7.555×(0.1+d/20)×KBG/100、baseKb = 5.65×(18×KBG/100+BKB)
              // −1.05×d×growthKb。定数は DK横強・フォックス横強・DKダッシュ攻撃など
              // 8技の実績値から逆算 (傾き係数 7.555 は 8技すべてで一致、換算 5.65 は
              // 平均で ±3% 以内)。地上フル: 29/8.27、無ため: 292/3.17。
              // 空中はダメージだけが 10+15c (本家: 空中フル 25%) で BKB/KBG は同じ。
              // 1.05 は新鮮な初撃の陳腐化ダメージ倍率 (kbDamage は与ダメ込みのため)。
              // ヒット適用部の kbScale (1+0.3c) はジャイアントパンチには掛けない
              // (chargeScale と同じく二重計算になるため。2026-11-18 DK NB ラウンド)。
              const bkb = 45 - 10 * c;
              const kbg = 70 + 3 * c;
              d.growthKb = 7.555 * (0.1 + d.damage / 20) * (kbg / 100);
              d.baseKb = 5.65 * (18 * (kbg / 100) + bkb) - 1.05 * d.damage * d.growthKb;
          }
          // ---- 2026-11-15 新キャラ (NEW_CHARS_2026-11-15.md) ----
          const air = !(f.attack?.grounded ?? f.grounded);
          if (spec.behavior === "chargeShot") {
              // チャージショット (N10): ため量で発生・総F・ダメージが線形に変わる。
              // フルチャージは発生 16F / 総 60F、無ためは発生 3F / 総 44F (MOVE_ASSIGN P0-8。UFD)。
              if ((f.samusCharge ?? 0) >= 1) {
                  d.startup = 16 / 60;
                  d.startupF = 16;
                  d.active = 1 / 60;
                  d.activeF = 1;
                  d.recovery = 43 / 60;
                  d.recoveryF = 43;
              }
              else {
                  d.startup = 3 / 60;
                  d.startupF = 3;
                  d.active = 1 / 60;
                  d.activeF = 1;
                  d.recovery = 40 / 60;
                  d.recoveryF = 40;
              }
          }
          if (spec.behavior === "arrow") {
              // 弓矢 (C-L3。本家): ため量で発生・総Fが変わる。無ため発生 16F / 総 44F、
              // フルため発生 52F / 総 80F (後隙 25F は共通)。ダメージ 4〜12%・速度は
              // 発生時に attack.charge から決める (報告書の「4 + 8×(ためF/60)」は
              // 端点 (フル 12%) と合わないため、ため量/36F で換算する)。
              const c = f.attack?.charge ?? 0;
              d.startup = (16 + 36 * c) / 60;
              d.startupF = Math.round(16 + 36 * c);
              d.recovery = 25 / 60;
              d.recoveryF = 25; // 総 44〜80F
          }
          if (spec.behavior === "bomb" && f.charId === "link" && f.attack?.bombDetonate) {
              // リモートボムの手動起爆 (C-L2。本家 UFD: 爆発 F12-13・総 39F・
              // 割り込み可 F40)。旧「アニメーション 60F」は行動可能フレームとは別物で、
              // 総 60F は 21F 長すぎた (2026-11-18 調査)。
              d.startup = 12 / 60;
              d.startupF = 12;
              d.active = 1 / 60;
              d.activeF = 1;
              d.recovery = 26 / 60;
              d.recoveryF = 26; // 総 39F
          }
          if (spec.behavior === "shieldBreaker") {
              // シールドブレイカー (N9): ため量でダメージ・チップ・シールド削りが上がる。
              // フルチャージは 22% / 先端 24% / 削り 50。未ためは 8% / 先端 9% / 削り 25。
              const c = f.shieldBreakerCharge ?? 0;
              if (c >= 1) {
                  d.damage = 22;
                  d.tip = 24;
              }
              else {
                  d.damage = 8 * (1 + 1.2 * c);
                  d.tip = 9 * (1 + 1.2 * c);
              }
              d.shieldBonus = 25 + 25 * c;
          }
          if (spec.behavior === "falconPunch") {
              // ファルコンパンチ (本家): 反転版は発生 62F / 総 117F / 地上 28% / 空中 25%。
              // 通常版は発生 53F / 総 103F / 地上 25% / 空中 22%。
              if (f.punchReversed) {
                  d.startup = 62 / 60;
                  d.startupF = 62;
                  d.active = 5 / 60;
                  d.activeF = 5;
                  d.recovery = 50 / 60;
                  d.recoveryF = 50;
                  d.damage = air ? 25 : 28;
                  // 反転版は KB も強い (UFD: BKB 17→25、KBG 22→25)。比率で換算する。
                  d.baseKb = d.baseKb * 25 / 17;
                  d.growthKb = d.growthKb * 25 / 22;
              }
              else {
                  d.startup = 53 / 60;
                  d.startupF = 53;
                  d.active = 5 / 60;
                  d.activeF = 5;
                  d.recovery = 45 / 60;
                  d.recoveryF = 45;
                  d.damage = air ? 22 : 25;
              }
          }
          if (spec.behavior === "hammer" && f.charId === "ganondorf" && kind === "neutralB") {
              // ワーロックパンチ (196N。UFD): 地上通常 30% / 発生 70F / 総 117F、反転 37% / 発生 80F / 総 127F。
              // 空中は通常 38% / 反転 40% (地上より強い)。KB も版で変わる (地上 BKB 15→16 / KBG 26→31、
              // 空中 BKB 16/16 / KBG 32→34)。反転の鎧は F21-75 (fighterArmorFor で切り替わる)。
              const rev = !!f.warlockReversed;
              d.startup = (rev ? 80 : 70) / 60;
              d.startupF = rev ? 80 : 70;
              d.active = 4 / 60;
              d.activeF = 4;
              d.recovery = 43 / 60;
              d.recoveryF = 43;
              d.damage = air ? (rev ? 40 : 38) : (rev ? 37 : 30);
              // KB は地上通常 (BKB 15 / KBG 26) を基準に比率換算する。
              const bkb = air ? 16 : (rev ? 16 : 15);
              const kbg = air ? (rev ? 34 : 32) : (rev ? 31 : 26);
              d.baseKb = d.baseKb * bkb / 15;
              d.growthKb = d.growthKb * kbg / 26;
          }
          if (spec.behavior === "falconKick") {
              // ファルコンキック (本家): 地上版は発生 13F / 判定 21F / 総 68F、
              // 空中版は発生 14F / 判定 14F / 総 56F。ダメージ減衰も段違い。
              if (air) {
                  d.startup = 14 / 60;
                  d.startupF = 14;
                  d.active = 14 / 60;
                  d.activeF = 14;
                  d.recovery = 28 / 60;
                  d.recoveryF = 28;
                  d.damageFalloff = [{ damage: 12, fromF: 19 }, { damage: 9, fromF: 25 }];
              }
          }
          if (spec.behavior === "spinAttack" && air) {
              // リンク回転斬り空中版 (S-M9。UFD): 初段 4.0% F8-9 / 多段 2.0% F12-13・
              // 16-17・19-20・22-23・26-27・31-32・38-39 / 最終 4.0% F47-49。着地隙 30F。
              // 総 91F (C-L5。UFD アニメーション長。本家 79F は誤り)。地上版は単発 14% (減衰あり)。
              // 前後ヒット分離 (C-L5): 後ヒット 2.0% は後方 (hitDir "back") で F12・19・26・38 の
              // 1F 後ろ (F13・20・27・39) に出す。多段ヒット経路は 1 段ずつ順に処理するため、
              // 同じ F の前後 2 段は前段が外すと後段の窓が過ぎて出ない。そのため後段を 1F ずらす。
              // 多段は isRise の既定で運ぶ (carry。オートリンク 367° 相当)。最終段は桜井角度・
              // ヒットラグ 2.0 倍。
              d.startup = 8 / 60;
              d.startupF = 8;
              d.active = 42 / 60;
              d.activeF = 42;
              d.recovery = 41 / 60;
              d.recoveryF = 41; // 総 91F
              d.damage = 4.0;
              d.hits = [{ damage: 4.0, startupF: 8, activeF: 2 }, { damage: 2.0, startupF: 12, activeF: 2 }, { damage: 2.0, startupF: 13, activeF: 2, hitDir: "back" }, { damage: 2.0, startupF: 16, activeF: 2 }, { damage: 2.0, startupF: 19, activeF: 2 }, { damage: 2.0, startupF: 20, activeF: 2, hitDir: "back" }, { damage: 2.0, startupF: 22, activeF: 2 }, { damage: 2.0, startupF: 26, activeF: 2 }, { damage: 2.0, startupF: 27, activeF: 2, hitDir: "back" }, { damage: 2.0, startupF: 31, activeF: 2 }, { damage: 2.0, startupF: 38, activeF: 2 }, { damage: 2.0, startupF: 39, activeF: 2, hitDir: "back" }, { damage: 4.0, startupF: 47, activeF: 3, angleDeg: 361, hitlagMult: 2.0 }];
          }
          if (spec.behavior === "spinningKong" && f.charId === "donkeyKong" && air) {
              // DK スピニングコング空中版 (S-M9。UFD): 初段 5.0% F4-6 / 多段 1.0% F10-12・
              // 13-14・15-17・18-19・20-21・22-24・25-26・27-29・30-31・32-33・34-36・
              // 37-38 / 最終 2.0% F39-43。着地隙 38F。総 84F は FightCore (UFD は総フレーム無し)。
              d.startup = 4 / 60;
              d.startupF = 4;
              d.active = 40 / 60;
              d.activeF = 40;
              d.recovery = 40 / 60;
              d.recoveryF = 40; // 総 84F
              d.damage = 5.0;
              d.hits = [{ damage: 5.0, startupF: 4, activeF: 3 }, { damage: 1.0, startupF: 10, activeF: 3 }, { damage: 1.0, startupF: 13, activeF: 2 }, { damage: 1.0, startupF: 15, activeF: 3 }, { damage: 1.0, startupF: 18, activeF: 2 }, { damage: 1.0, startupF: 20, activeF: 2 }, { damage: 1.0, startupF: 22, activeF: 3 }, { damage: 1.0, startupF: 25, activeF: 2 }, { damage: 1.0, startupF: 27, activeF: 3 }, { damage: 1.0, startupF: 30, activeF: 2 }, { damage: 1.0, startupF: 32, activeF: 2 }, { damage: 1.0, startupF: 34, activeF: 3 }, { damage: 1.0, startupF: 37, activeF: 2 }, { damage: 2.0, startupF: 39, activeF: 5 }];
          }
          if (spec.behavior === "fortress" && air) {
              // クッパ ワーリングフォートレス空中版 (S-M9。UFD §7b): 最初 7.0% F6-7 /
              // 多段 1.0%×10 (F8-11・12-15・16-19・20-23・24-27・28-31・32-35・36-39・
              // 40-43・44-47) / 最終 2.0% F48-51。着地隙 36F。総フレームは UFD に無し
              // (地上版 81F を維持)。active は 22F のまま (上昇を active 窓に連動させる
              // ため。hits[] は active の縛りを受けず recovery 中も出る)。
              d.damage = 7.0;
              d.landingLagF = 36;
              d.hits = [{ damage: 7.0, startupF: 6, activeF: 2 }, { damage: 1.0, startupF: 8, activeF: 4 }, { damage: 1.0, startupF: 12, activeF: 4 }, { damage: 1.0, startupF: 16, activeF: 4 }, { damage: 1.0, startupF: 20, activeF: 4 }, { damage: 1.0, startupF: 24, activeF: 4 }, { damage: 1.0, startupF: 28, activeF: 4 }, { damage: 1.0, startupF: 32, activeF: 4 }, { damage: 1.0, startupF: 36, activeF: 4 }, { damage: 1.0, startupF: 40, activeF: 4 }, { damage: 1.0, startupF: 44, activeF: 4 }, { damage: 2.0, startupF: 48, activeF: 4 }];
          }
          if (spec.behavior === "stone" && f.charId === "ganondorf" && air) {
              // ガノン ウィザードフット空中版 (S-M9。UFD §7c): 早いヒット 15.0% F16-18
              // (メテオ) / 遅いヒット 14.0% F19-29。総 57F・着地隙 44F。着地衝撃波 8%
              // (def の shockwave。F2-3 のタイミングは未再現で着地時に即発火)。
              d.startup = 16 / 60;
              d.startupF = 16;
              d.active = 14 / 60;
              d.activeF = 14;
              d.recovery = 27 / 60;
              d.recoveryF = 27; // 総 57F
              d.landingLagF = 44;
              d.damage = 15.0;
              d.hits = [{ damage: 15.0, startupF: 16, activeF: 3 }, { damage: 14.0, startupF: 19, activeF: 11 }];
          }
          if (spec.behavior === "stone" && f.charId === "bowser" && air) {
              // クッパボム空中版 (C-B4。本家 UFD): 落下 20% F31〜 (メテオ)、総 55F・
              // 着地隙 55F。旧は landingLagF が上書きされず地上版の 29F が使われていた
              // (2026-11-18 調査)。
              d.startup = 31 / 60;
              d.startupF = 31;
              d.active = 24 / 60;
              d.activeF = 24;
              d.recovery = 0;
              d.recoveryF = 0; // 総 55F
              d.landingLagF = 55;
              d.damage = 20.0;
          }
          if (spec.behavior === "stone" && f.charId === "kirby" && air) {
              // カービィ ストーン空中版 (UFD。196M): 落下ヒット 18% F29-47。変身は
              // F19 からアーマー (fighterArmorFor / fighterArmorAt で分離済み)。地上版は発生 11F・
              // 衝撃波 14% のため、空中版の判定窓だけ F29-47 へ移す。総 60F は維持
              // (29+19+12)。着地隙 31F (解除) は def のまま。落下ヒット自体は
              // 進行側 (frame >= 29) で既に F29 から出ていた。
              d.startup = 29 / 60;
              d.startupF = 29;
              d.active = 19 / 60;
              d.activeF = 19; // F29-47
              d.recovery = 12 / 60;
              d.recoveryF = 12; // 総 60F
              d.damage = 18; // 落下ヒット (def と同じ値だが明示する)
          }
          if (spec.behavior === "dashHit" && f.charId === "pikachu" && air) {
              // ピカチュウ スカルバッシュ空中版 (S-M9。UFD §7f): 総 74F (地上版 96F)。
              // 発生 18F・判定 F18-52 は地上版と同じ。recovery だけ 43F→21F。
              d.recovery = 21 / 60;
              d.recoveryF = 21; // 総 74F
          }
          if (spec.behavior === "homingMissile" && !f.attack?.superMissile && air) {
              // サムス ホーミングミサイル空中版 (S-M9。UFD §7g): 総 59F (地上版 54F)。
              // 発生 18F は同じ。recovery だけ 35F→40F。
              d.recovery = 40 / 60;
              d.recoveryF = 40; // 総 59F
          }
          if (spec.behavior === "homingMissile" && f.attack?.superMissile) {
              // サムス スーパーミサイル (UFD §7g): 着地隙 30F。旧は landingLagF 未指定で
              // 0.07 秒 (~4F) にフォールバックしていた (2026-11-18 調査)。
              // ホーミングミサイルは UFD に着地隙の記載なし ("--") のため現状維持。
              d.landingLagF = 30;
          }
          if (spec.behavior === "elytra" && !air) {
              // スティーブ エリトラ地上版 (S-M9。UFD §7d): 発生 28F・判定 F28-37 / F38-44。
              // 空中版は発生 23F・判定 F23-32 / F33-39 (def の値)。総フレーム・ダメージは
              // UFD に無しのため、active 17F・recovery 26F・ダメージ 5.0%/3.0% は空中版と同じ。
              d.startup = 28 / 60;
              d.startupF = 28;
              d.active = 17 / 60;
              d.activeF = 17;
              d.recovery = 26 / 60;
              d.recoveryF = 26; // 総 71F (近似。UFD に総フレーム無し)
              d.hits = [{ damage: 5.0, startupF: 28, activeF: 10 }, { damage: 3.0, startupF: 38, activeF: 7 }];
          }
          if (spec.behavior === "devilBlaster" && air) {
              // デビルブラスター空中版 (UFD。196N): 総 67F (地上版 82F)。発生 27F は共通。
              // ダメージは空中 10% (地上 11%)。弾のダメージは発射側 (devilBlaster 分岐) で
              // atk.grounded から決める。ここでは def の表示用ダメージも 10% にする。
              d.recovery = 37 / 60;
              d.recoveryF = 37; // 総 67F (27+3+37)
              d.damage = 10;
          }
          if (spec.behavior === "devilFist" && air) {
              // デビルフィスト空中版 (S-M10。本家): 総 68F (地上版 66F)。発生 16F・
              // 判定 F16 (11%) / F17-22 (6%) は地上版と同じ。recovery だけ 43F→45F。
              d.recovery = 45 / 60;
              d.recoveryF = 45; // 総 68F
          }
          if (spec.behavior === "heavensDoor" && air) {
              // カズヤ ヘヴンズドア空中版 (UFD。196M): 総 59F (地上版 49F)。
              // 発生 14F・判定 F14-23 (上昇つかみ) は共通。後隙だけ 25F→35F。
              // 空中版はレイジドライブにならない (開始側で地上限定にする)。
              d.recovery = 35 / 60;
              d.recoveryF = 35; // 総 59F
          }
          if (spec.behavior === "flameChoke" && air) {
              // ガノン フレイムチョーク空中版 (UFD §7): 着地隙 29F (特殊落下ありなら 20F。
              // エンジンは特殊落下を区別しないため 29F を採用)。旧は landingLagF 未指定で
              // 0.07 秒 (~4F) にフォールバックしていた (2026-11-18 調査)。
              d.landingLagF = 29;
          }
          if (spec.behavior === "raptorBoost") {
              // ラプターブースト (本家): 地上版は発生 10F / 判定 16F / 総 71F、
              // 空中版は発生 19F / 判定 16F / 総 44F・着地隙 22F。
              if (air) {
                  d.startup = 19 / 60;
                  d.startupF = 19;
                  d.recovery = 9 / 60;
                  d.recoveryF = 9;
                  // B4 (2026-11-18 調査): 空中版の着地隙 22F。旧は landingLagF 未指定で
                  // 0.07 秒 (~4F) にフォールバックしていた。
                  d.landingLagF = 22;
              }
          }
          if (spec.behavior === "handSlap" && air) {
              // DK ハンドスラップ空中版 (UFD。196M): 初段 5% F19-21 / 2段目 6%
              // F28-30 (メテオ)。総 49F・着地隙 10F。旧は発生 12F の単発 5.5% で、
              // 初段が 7F 早く、2段目のメテオ窓もなかった (2026-11-18 調査)。
              // 2段構造は進行側の窓表 (handSlapWin) で出す。ここでは枠だけ整える。
              d.startup = 19 / 60;
              d.startupF = 19;
              d.active = 12 / 60;
              d.activeF = 12; // F19-30
              d.recovery = 18 / 60;
              d.recoveryF = 18; // 総 49F
              d.landingLagF = 10;
              d.damage = 5; // 初段のダメージ (2段目は進行側で 6%)
          }
          if (spec.behavior === "hammer" && f.charId === "kirby" && air) {
              // カービィ ハンマー空中版 (UFD §7): 発生 28F / 総 71F (地上版 54F)。
              // 2段目 (F42) は未実装のため、1段目のみの近似。着地隙は UFD に記載なし。
              d.startup = 28 / 60;
              d.startupF = 28;
              d.recovery = 41 / 60;
              d.recoveryF = 41; // 総 71F (28+2+41)
          }
          if (spec.behavior === "screwAttack") {
              // スクリューアタック (本家): 地上版は発生 4F / 判定 23F / 総 40F、
              // 空中版は発生 5F / 判定 24F / 総 49F / 12×1%。無敵は進行側で付ける。
              if (air) {
                  d.startup = 5 / 60;
                  d.startupF = 5;
                  d.active = 24 / 60;
                  d.activeF = 24;
                  d.recovery = 20 / 60;
                  d.recoveryF = 20;
                  // 空中版は上昇スピン: 判定を体中心の真上に (hitDir "rise")。汎用の前方
                  // オフセット (reach 34) だと真上の相手への距離が横ズレ分だけ伸び、
                  // サムス幅 56→67 (196Z3 項目12) で 2 段目が 43.1px→44.4px と半径 44px を
                  // 超えて外れ、ヒットストップ＋運びが付かず多段が 6 段で途切れる (§28 回帰)。
                  // 地上版は従来通り前方オフセットのまま (前方の相手をすくうため)。
                  d.hitDir = "rise";
                  // 空中版の多段: 12×1% (F5, 7, 9, …, 27)。発生フレームは近似値（未確認）。
                  // 固定ふっとび (S-RF1。Dragdown): 初段 F5-10 は 115、多段 F11-26 は 70、
                  // 〆 F27-28 は通常ふっとび。
                  d.hits = Array.from({ length: 12 }, (_, i) => {
                      const sf = 5 + i * 2;
                      const fixedKb = sf <= 9 ? 115 : sf <= 25 ? 70 : undefined;
                      // 〆 (F27-28) は 70° (C-SA13。UFD。旧は角度未設定で実効約 40-45°)。
                      return { damage: 1, startupF: sf, activeF: 2, ...(fixedKb != null ? { fixedKb } : {}), ...(sf === 27 ? { angleDeg: 70 } : {}) };
                  });
              }
              else {
                  // 地上版の多段 (MOVE_ASSIGN P0-9。本家 UFD): 初段 3.0% (F4-6)＋多段
                  // 1.0% (F7-11 / F12-14 / F15-24)＋〆 2.0% (F25-26)。総 40F は def のまま。
                  // データ側 (SpecialDef.hits) に窓表がある場合はそちらを優先する
                  // (fixedKb 付きの本家窓表。S-RF1)。なければエンジンの窓表を使う。
                  if (!d.hits) {
                      d.hits = [
                          { damage: 3.0, startupF: 4, activeF: 3 },
                          { damage: 1.0, startupF: 7, activeF: 5 },
                          { damage: 1.0, startupF: 12, activeF: 3 },
                          { damage: 1.0, startupF: 15, activeF: 10 },
                          { damage: 2.0, startupF: 25, activeF: 2 },
                      ];
                  }
              }
          }
          if (spec.behavior === "fludd") {
              // F.L.U.D.D. (C-MA1。本家): 発射は発生 2F、総 48F (未ため) / 67F (フルチャージ)。
              // ため量は attack.charge (発射時に確定) で読む。後隙は 20F 固定。
              const c = f.attack?.charge ?? f.fluddCharge ?? 0;
              const totalF = Math.round(48 + 19 * c);
              d.startup = 2 / 60;
              d.startupF = 2;
              d.recovery = 20 / 60;
              d.recoveryF = 20;
              d.active = (totalF - 22) / 60;
              d.activeF = totalF - 22;
          }
          if (spec.behavior === "dashHit" && f.charId === "fox") {
              // フォックスイリュージョン (C-F3): 空中版は 5%・角度 60°・BK15/KS148・
              // 総 72F (地上版は 8%・85°・BK35/KS110・総 55F)。地上・空中で定義を分ける。
              if (air) {
                  d.damage = 5;
                  d.baseKb = 111; // 本家 BK15 (地上 35 からの比で換算)
                  d.growthKb = 3.77; // 本家 KS148 (地上 110 からの比で換算)
                  d.angleDeg = 60;
                  d.startup = 25 / 60;
                  d.startupF = 25;
                  d.active = 5 / 60;
                  d.activeF = 5;
                  d.recovery = 42 / 60;
                  d.recoveryF = 42; // 総 72F
              }
          }
          if (spec.behavior === "homingMissile" && f.attack?.superMissile) {
              // スーパーミサイル (C-SA9): 発生 21F・総 57F 地上 / 59F 空中
              // (ホーミングは発生 18F・総 54F)。
              d.startup = 21 / 60;
              d.startupF = 21;
              d.active = 1 / 60;
              d.activeF = 1;
              d.recovery = (air ? 37 : 35) / 60;
              d.recoveryF = air ? 37 : 35;
          }
          if (spec.behavior === "samusBomb") {
              // ボム (本家): 地上総 47F / 空中総 48F。
              if (air) {
                  d.recovery = 36 / 60;
                  d.recoveryF = 36;
              }
          }
          if (spec.behavior === "thunder" && air) {
              // ピカチュウ かみなり空中版 (UFD。196M): 総 74F (地上版 86F)。
              // 発生 13F・雷の発生位置は共通。後隙だけ 52F→40F。
              d.recovery = 40 / 60;
              d.recoveryF = 40; // 総 74F
          }
          if (spec.behavior === "dancingBlade") {
              // ダンシングブレイド (本家 / C-A2): 空中 1 段目は発生 9F / 判定 3F / 総 29F
              // (地上版は発生 9F / 判定 3F / 総 39F。2 段目以降は stage 定義のまま)。
              if (air && f.danceStage === 1) {
                  d.recovery = 17 / 60;
                  d.recoveryF = 17;
              }
          }
          return d;
      }
      if (kind === "rageDrive") {
          // レイジドライブ (本家 §14-9): コマンド入力版 (→↓↘ + A) は発生 10F / 総 54F。
          // ダメージは通常版と同じ値を使う (入力版のダメージは未確認のため)。
          const d = fighterGetMoveDef(f.charId, kind);
          if (f.attack?.command) {
              d.startup = 10 / 60;
              d.startupF = 10;
              d.active = 4 / 60;
              d.activeF = 4;
              d.recovery = 40 / 60;
              d.recoveryF = 40;
          }
          return d;
      }
      const d = { ...fighterGetMoveDef(f.charId, kind) };
      // 弱の連段 (C-MA11。本家: マリオは 3 連ジャブ)。jabStage が立っている間は
      // その段の定義を使う。段 0 (崖上がり攻撃など) は汎用の弱定義のまま。
      if (kind === "jab") {
          const stages = (0, fighterGetCharacter)(f.charId).jabChain?.stages;
          const st = stages?.[(f.jabStage ?? 0) - 1];
          if (st) {
              d.damage = st.damage;
              d.startup = st.startupF / 60;
              d.startupF = st.startupF;
              d.active = st.activeF / 60;
              d.activeF = st.activeF;
              d.recovery = st.recoveryF / 60;
              d.recoveryF = st.recoveryF;
              // 段別ふっとび (S-HM1相当: マリオは本家換算 1段 204/0.31・2段 204/0.28・
              // 3段 598/1.20。未指定の段は弱定義の baseKb/growthKb のまま)。
              if (st.baseKb != null)
                  d.baseKb = st.baseKb;
              if (st.growthKb != null)
                  d.growthKb = st.growthKb;
              // 段別吹っ飛び角度 (C-L15: リンク弱3段目 30°。未指定の段は技定義のまま)。
              if (st.angleDeg != null)
                  d.angleDeg = st.angleDeg;
              // 段別ヒットストゥン補正 (S-HM1: サムス弱1 +4F・ファルコン弱2 +3F・
              // クルール弱1-2 +4F など。未指定の段は弱定義の hitstunMod のまま)。
              if (st.hitstunMod != null)
                  d.hitstunMod = st.hitstunMod;
              // 段別ガード不能 (K-NEW-6: カズヤ弱10段目。未指定の段はガード可のまま)。
              if (st.unblockable != null)
                  d.unblockable = st.unblockable;
              // 連段の各段は単発ヒット。元の弱定義に hits[] があるキャラ (DK・クルールは
              // 旧「全段を1技の多段ヒットで表現」の名残) はここで消さないと二重ヒットになる。
              d.hits = undefined;
              // マルスのチップ (S-M8): 段ごとにチップダメージが違う (1段 5.0% / 2段 6.0%)。
              if (st.tip != null)
                  d.tip = st.tip;
          }
      }
      // サムスの Zエア (C-SA1): 2.5% (F8–15) + 4.0% (F16–19)、総 59F、着地隙 8F。
      // 空中つかみで出す汎用 "air" 攻撃をサムス専用の Zエア定義で上書きする。
      // (hits があるため hasMelee は false になり、多段ヒット経路で 2 段が出る)。
      if (f.charId === "samus" && kind === "air") {
          d.damage = 2.5;
          d.startup = 8 / 60;
          d.startupF = 8;
          d.active = 12 / 60;
          d.activeF = 12;
          d.recovery = 39 / 60;
          d.recoveryF = 39;
          d.landingLagF = 8;
          d.reach = 70; // グラップルビームの長いリーチ (近似値)
          d.radius = 22;
          d.hits = [{ damage: 2.5, startupF: 8, activeF: 8 }, { damage: 4.0, startupF: 16, activeF: 4 }];
      }
      // クルール下強は地上 8% + 埋め / 空中 13% で埋めなし (本家: 地上版は埋める)。
      // 地上かどうかは attack.grounded (未指定なら現在の grounded) で判定する。
      // (注: 必殺ワザ用の if ブロックの中に書くと通常技の dtilt では実行されないため、ここに置く)。
      if (f.charId === "krool" && kind === "dtilt") {
          const grounded = f.attack?.grounded ?? f.grounded;
          if (grounded)
              d.damage = 8;
      }
      // スティーブの素材別ダメージ・金ツールのフレーム (本家 STEVE_SPEC §5)。
      // steveTool がないファイター (フレームデータ表示・fix-check の defXX) は
      // 既定の代表値のまま (既存の §18 チェックを壊さない)。
      if (f.charId === "steve" && f.steveTool) {
          const broken = f.steveTool.tier === "fist" || f.steveTool.durability <= 0;
          const tier = broken ? "fist" : f.steveTool.tier;
          const table = FIGHTER_STEVE_TOOL_DAMAGE[kind];
          if (table)
              d.damage = table[fighterSteveTierIdx(tier)];
          // ジャブのヒットストゥン補正 (S-HM1・SmashWiki Hitstun 表: 素材ごとに
          // -10/-7/-5/-3。木 -10 / 石 -7 / 鉄 -5 / 金 -3。ダイヤは最強のため金と同じ -3、
          // 素手は表の -10* (no weapon) に従い -10。弱の全段に適用)。
          // 注: Hitstun 表の原文は "-10* (no weapon) -7/-5* (Stone/Gold) -5/-3* (other)" と
          // 曖昧だが、S-HM1 調査 (2026-11-17) の「木 -10 / 石 -7 / 鉄 -5 / 金 -3」を採用。
          if (kind === "jab") {
              const mod = { wood: -10, stone: -7, iron: -5, gold: -3, diamond: -3, fist: -10 };
              d.hitstunMod = mod[tier];
          }
          // ダッシュ攻撃の後半ヒット (S-M7): hits[] の 1 段目は前半、2 段目は後半の
          // 素材別ダメージに置き換える (木の代表値のままだと素材が変わっても後半が 8.4% 固定になる)。
          // d は fighterAttackDefOf 内のコピーなので hits を新配列で置き換えても元の def は汚染しない。
          if (table && d.hits && d.hits.length >= 2) {
              const lateTable = FIGHTER_STEVE_TOOL_DAMAGE_LATE[kind];
              if (lateTable) {
                  const ti = fighterSteveTierIdx(tier);
                  d.hits = d.hits.map((h, i) => ({ ...h, damage: i === 0 ? table[ti] : lateTable[ti] }));
              }
          }
          if (tier === "gold") {
              const gf = FIGHTER_STEVE_GOLD_FRAMES[kind];
              if (gf) {
                  d.startupF = gf.startupF;
                  d.startup = gf.startupF / 60;
                  d.recoveryF = Math.max(1, gf.totalF - gf.startupF - d.activeF);
                  d.recovery = d.recoveryF / 60;
              }
          }
      }
      return d;
  }
  /** UI 用のフレームデータ (60fps換算)。キャラ上書き・必殺ワザ込みの確定値。 */
  function fighterGetMoveFrameData(charId, kind) {
      // fighterAttackDefOf は FighterState を取るが、フレームデータの計算に必要なのは
      // charId と (ためパンチの) charge だけなので最小限のオブジェクトで十分。
      const d = fighterAttackDefOf({ charId, attack: null }, kind);
      return {
          kind,
          startupF: d.startupF, activeF: d.activeF, recoveryF: d.recoveryF,
          landingLagF: d.landingLagF,
          totalF: d.startupF + d.activeF + d.recoveryF,
          damage: d.damage, baseKb: d.baseKb, growthKb: d.growthKb,
          autocancel: d.autocancel,
      };
  }
  /** ヒットラグ (本家式: ⌊⌊(d×0.65＋6)⌋ × e × s⌋ フレーム)。
      d = 技のダメージ、e = 電気属性 1.5 倍、s = シールド時 0.67 倍。
      攻撃側と被弾側で同じフレーム数だけ凍結する。
      パリィの追加ヒットラグ (攻撃側 +14F / 防御側 +11F) は fighterApplyHit の
      パリィ分岐で加算する (FEEL_COMPLAINTS §3)。旧「パリィ時 0.3 倍」は
      方向が逆だったため廃止。 */
  /** ヒットラグ (本家式: ⌊⌊⌊(d×0.65+6)×h×e×s⌋×p⌋×c⌋、上限 30F)。
      h = 技ごとの倍率 (既定 1.0。カズヤは 0.2〜0.6 倍)、e = 電気 1.5 倍、
      s = シールド 0.67 倍、p = 人数倍率 (2P 対戦のみのため常に 1.0)、
      c = しゃがみキャンセル 0.67 倍 (本家では両者にかかる)。
      旧仕様は上限 0.35 秒 (21F) で h・c がなく、強いワザのヒットストップが短かった。
      実装上の注意: 本家の内側の floor は (d×0.65+6)×h×e×s 全体にかかるが、
      旧エンジン (基本部分を先に floor) との互換性を保つため基本部分だけ先に floor する。
      差は最大 1F。シールド時は h<1 を無視する (0 のままなら 0)。0 ダメージは 0F。
      カービィのストーンの ×1.2 (上限後・最大 36F) は fighterApplyHit 側で掛ける。 */
  function fighterHitlagSeconds(damage, electric, onShield, h = 1, crouch = false) {
      if (damage <= 0)
          return 0;
      if (onShield && h > 0 && h < 1)
          h = 1;
      const base = Math.floor(damage * 0.65 + 6);
      let frames = Math.floor(base * h * (electric ? 1.5 : 1) * (onShield ? 0.67 : 1));
      if (crouch)
          frames = Math.floor(frames * 0.67);
      return Math.min(30, frames) / 60;
  }
  /** ヒットストゥン (本家式: 0.4 × KB − 1 フレーム。ひるみだけ最低 4F)。
      こちらの KB は本家の約 5.4 倍のスケール (px 換算) なので割って換算する。
      バルーンふっとび (GAME_FEEL §2): 32F 超は 32 + 0.1455×(KB−82.5) で
      頭打ち (200KB で上限 49.1F。145KB なら 41F)。32F 以下は線形式のまま。
      S-HS1: 200KB 超は (KB−200)×0.25 で再伸長する (本家 Hitstun 記事:
      FAF80 の頭打ちの先は (KB−200)×0.25。250KB なら 61.6F、300KB なら 74.1F)。
      90F の上限 (Math.min(1.5, ...)) は残す。 */
  function fighterHitstunSeconds(kb) {
      const kbReal = kb / 5.4;
      let frames = 0.4 * kbReal - 1;
      if (frames > 32) {
          frames = kbReal > 200
              ? 32 + 0.1455 * (200 - 82.5) + (kbReal - 200) * 0.25
              : 32 + 0.1455 * (kbReal - 82.5);
      }
      return Math.max(4 / 60, Math.min(1.5, frames / 60));
  }
  /** 方向影響 DI (本家 §9)。ヒットストップの最終フレームのスティックで
      ふっとばし角度を最大 9.74° (0.17 rad) 回す。スティックがふっとばし方向と
      垂直のときに最大、平行のときは無効。ふっとばし角度が水平・垂直から 17° 以内の
      ときは効果が減る。タンブルしない弱いふっとばしには DI が効かない
      (diPending が立っているタンブル吹っ飛ばしにのみ適用する)。
      LSI (ふっとばし速度影響): 同じ最終フレームのスティック上下で速度を変える。
      上 = 最大 ×1.095、下 = 最大 ×0.92。ふっとばし角度が 65〜115° / 245〜295° の
      範囲では LSI は無効。角度は数学座標 (0°=右、90°=上) で計算する。 */
  function fighterApplyDi(f, input) {
      const speed = Math.hypot(f.vx, f.vy);
      if (speed <= 0)
          return;
      const sx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      const sy = (input.up ? 1 : 0) - (input.down ? 1 : 0);
      if (sx === 0 && sy === 0)
          return;
      // ふっとばし角度 (数学座標: 画面の vy は下が正なので符号を反転する)。
      const launchAngle = Math.atan2(-f.vy, f.vx);
      const deg = ((launchAngle * 180) / Math.PI + 360) % 360;
      // LSI: 上 ×1.095 / 下 ×0.92。上下方向のふっとばし (65-115° / 245-295°) では無効。
      const lsiDisabled = (deg >= 65 && deg <= 115) || (deg >= 245 && deg <= 295);
      let scale = 1;
      if (!lsiDisabled) {
          if (sy > 0)
              scale = 1.095;
          else if (sy < 0)
              scale = 0.92;
      }
      // DI: スティックのふっとばし方向に対する垂直成分で角度を回す。
      // 外積 (L×S) が正 = スティックがふっとばし方向から反時計回り = 角度を増やす向き。
      const lx = Math.cos(launchAngle);
      const ly = Math.sin(launchAngle);
      const perp = lx * sy - ly * sx;
      const nearestCardinal = Math.min(Math.abs(deg), Math.abs(deg - 90), Math.abs(deg - 180), Math.abs(deg - 270), Math.abs(deg - 360));
      const cardinalFalloff = Math.min(1, nearestCardinal / 17);
      const rot = 0.17 * Math.max(-1, Math.min(1, perp)) * cardinalFalloff;
      const newAngle = launchAngle + rot;
      const newSpeed = speed * scale;
      f.vx = Math.cos(newAngle) * newSpeed;
      f.vy = -Math.sin(newAngle) * newSpeed;
      if (Math.abs(rot) > 0.001) {
          // DI インジケータ (GAME_FEEL §4): DI が効いた瞬間だけ、最終ふっとばし角度に
          // 沿って青い光の筋を描く (UI が diAngle / diFlashT を読む)。
          f.diAngle = newAngle;
          f.diFlashT = 0.3;
      }
  }
  /** SDI 逓増の倍率 (S-SDI2 / 本家 §9): 連続して 5 ヒット受けるごとに、
      次の 5 ヒットの SDI 移動距離が 1.15 倍になる。1–5 ヒット目は 1.0 倍、
      6–10 ヒット目は 1.15 倍、11–15 ヒット目は 1.15² 倍…。 */
  function fighterSdiMagMult(f) {
      const tier = Math.max(0, Math.floor((f.sdiHitCount - 1) / 5));
      return Math.pow(1.15, tier);
  }
  /** ASDI (自動ずらし / S-ASDI・本家 §9)。ヒットラグ明けに、電気・麻痺・
      クランプル・オートシフト効果の技にのみ適用され、保持しているスティック
      方向へ自動でずれる。ふっとばし角度が垂直 (70°〜110°未満) の技には
      適用されない。移動量は SDI の約 2/3 (1.33 ユニット ≒ 8px) で、
      対象の技では 2 回分適用される (計 ≒ 16px)。SDI 逓増の倍率も掛かる。
      SDI 禁止 (EWGF) の技には適用されない。DI 適用前に呼ぶこと
      (ふっとばし角度を DI 適用前の速度から読むため)。 */
  function fighterApplyAsdi(f, input) {
      if (f.sdiBlocked)
          return;
      const sx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      const sy = (input.up ? 1 : 0) - (input.down ? 1 : 0);
      if (sx === 0 && sy === 0)
          return;
      // 垂直角度の除外: ふっとばし角度 70°〜110°未満は ASDI なし。
      const deg = ((Math.atan2(-f.vy, f.vx) * 180) / Math.PI + 360) % 360;
      if (deg >= 70 && deg < 110)
          return;
      // 8 方向に量子化し、SDI と同じく 1 回の移動量を上限とする。
      const mag = 8 * fighterSdiMagMult(f);
      let dx = sx * mag;
      let dy = -sy * mag;
      if (f.grounded && dy < 0)
          dy = 0;
      const len = Math.hypot(dx, dy);
      if (len > mag) {
          dx = (dx / len) * mag;
          dy = (dy / len) * mag;
      }
      // 2 回分適用 (本家: 電気等の技は ASDI が 2 回分)。
      f.x += dx * 2;
      f.y += dy * 2;
  }
  /** スマッシュ方向影響 SDI (本家 §9)。ヒットストップの 2F 目以降、新しい
      スティック方向が入るたびに 2 ユニット (約 12px) ずれる。入力間隔は 4F。
      地上にいる相手は上方向へは動けない。8 方向に量子化し、直前の方向と
      違う方向のときだけ有効 (四半円回しで連続入力できる)。
      シールド SDI (S-SH4 / 本家 §9): shieldSdi が立っている間は横方向のみ・
      2/3 の距離 (8px) で、4F 間隔の制限を受けない (新しい方向の規則だけ残る)。 */
  function fighterApplySdi(f, input, state) {
      if (f.sdiTick < 2)
          return;
      const shield = f.shieldSdi;
      const sx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      const sy = shield ? 0 : (input.up ? 1 : 0) - (input.down ? 1 : 0);
      if (sx === 0 && sy === 0)
          return;
      // 8 方向コード (0=右、1=右上、2=上、3=左上、4=左、5=左下、6=下、7=右下)。
      const dir = ((Math.round(Math.atan2(sy, sx) / (Math.PI / 4)) % 8) + 8) % 8;
      if (dir === f.sdiDir)
          return;
      if (!shield && state.fightTime < f.sdiReadyAt)
          return;
      f.sdiDir = dir;
      if (!shield)
          f.sdiReadyAt = state.fightTime + 4 / 60;
      // S-SDI2: 連続 5 ヒットごとに 1.15 倍逓増する。
      const mag = (shield ? 8 : 12) * fighterSdiMagMult(f);
      let dx = sx * mag;
      let dy = -sy * mag;
      if (f.grounded && dy < 0)
          dy = 0;
      const len = Math.hypot(dx, dy);
      if (len > mag) {
          dx = (dx / len) * mag;
          dy = (dy / len) * mag;
      }
      f.x += dx;
      f.y += dy;
  }
  /** 技の陳腐化 (本家 §8 / S-D9)。直近 9 回のヒットしたワザをキューに入れ、
      同じワザの繰り返しでダメージとノックバックを下げる。SmashWiki
      「Stale-move negation」の位置別減衰: キューの先頭 (直近) から
      0.09, 0.08545, 0.07635, 0.0679, 0.05945, 0.05035, 0.04255, 0.03345,
      0.025。同じワザが複数回ある場合はその位置の減衰を合計する。
      ダメージ倍率 = 1 − (合計減衰)。全 9 回同じワザなら 1 − 0.5305 = 0.4695 倍。
      キューに無いワザは新鮮で 1.05 倍 (Ultimate にも存在する。旧コメントの
      「1.05 倍はスマブラ for の仕様で Ultimate には無い」は誤り)。
      KB には陳腐化・新鮮さの 30% しか乗らない (SmashWiki「Knockback」)。
      完全陳腐化でも KB は約 0.84 倍、新鮮でも 1.015 倍。 */
  const FIGHTER_STALE_QUEUE_MAX = 9;
  const STALE_REDUCTORS = [0.09, 0.08545, 0.07635, 0.0679, 0.05945, 0.05035, 0.04255, 0.03345, 0.025];
  function fighterStaleDamageMult(f, kind) {
      let reduction = 0;
      let found = false;
      for (let i = 0; i < f.staleQueue.length; i++) {
          if (f.staleQueue[i] === kind) {
              reduction += STALE_REDUCTORS[i] ?? 0;
              found = true;
          }
      }
      if (!found)
          return 1.05;
      return 1 - reduction;
  }
  function fighterStaleKbMult(f, kind) {
      return 0.7 + 0.3 * fighterStaleDamageMult(f, kind);
  }
  function fighterPushStale(f, kind) {
      f.staleQueue.unshift(kind);
      if (f.staleQueue.length > FIGHTER_STALE_QUEUE_MAX)
          f.staleQueue.length = FIGHTER_STALE_QUEUE_MAX;
  }
  // 陳腐化の記録は同じ tick 内では 1 回だけ (本家: 1 回の使用で
  // 陳腐化スロットは 1 つ。直撃 + 衝撃波など複数ヒットでも 1 回)。
  // tick が変われば段ごとに記録する (弱 3 連のように段が進むごとに
  // 陳腐化するのが本家通り)。fighterApplyHit の各経路はこの関数を通す。
  // 攻撃インスタンスが不明な飛び道具などは従来通り毎回記録する。
  // 注: インスタンス単位 (1 回の使用で 1 回) にすると、スクリューアタック等
  // の多段ヒットの後段の KB が下がらず被害者が逃げて段数が減るため、
  // フレーム単位の従来通りとする。ヨッシーボムの落下ヒットはホップと
  // 同じ downB のため 1 段分だけ stale になる (合計 17.85%。本家の 19.95%
  // には届かないが、ホップが当たるようになったことで旧 15.75% から改善)。
  function fighterPushStaleOnce(f, kind, frame) {
      const atk = f.attack;
      if (atk && atk.kind === kind) {
          if (atk.stalePushFrame === frame)
              return;
          atk.stalePushFrame = frame;
      }
      fighterPushStale(f, kind);
  }
  /** ふっとばし速度の現在値 (S-D1b・T-1 / 本家 §9)。launchSpeed は被弾時の
      発射速度 (px/s)。SmashWiki「Hitstun」: 速度は 0.03×KB から毎フレーム
      0.051 単位ずつ減衰する。単位換算は KB チェーンからの近似: エンジン速度は
      KB×5.4×1.0817 (fighterApplyHit の逆算コメント参照) のため 1 単位 ≒ 194.7px/s、
      0.051 単位/F ≒ 596px/s²。換算は近似のため、しきい値も近似値として扱う。 */
  function fighterLaunchSpeedNow(f) {
      return Math.max(0, (f.launchSpeed ?? 0) - 596 * f.tumbleT);
  }
  /** 受け身不能しきい値 (T-1 / 本家 §5): ふっとばし速度 6 単位以上で受け身不可。
      6 単位 ≒ 6 × 194.7 = 1168px/s (換算は近似)。面に当たる瞬間の速度に
      床 0.9 倍・壁/天井 0.95 倍を掛けてから比較する (DrakRoar パラメータ表)。 */
  const TECH_SPEED_LIMIT = 1168;
  /** その場回避の全行動用FAF (フレーム。S-SP1。本家 UFD「攻撃FAF / 標準FAF」。
      攻撃用FAF はキャラデータ dodges.spot[0]、全行動用はちょうど +5F (全15キャラで確認済み:
      マリオ 20/25、リンク 21/26、ピカチュウ 19/24、カービィ 21/26、DK 21/26、
      フォックス 18/23、クルール 23/28、スティーブ 20/25、カズヤ 20/25、クッパ 23/28、
      ガノン 23/28、ファルコン 21/26、サムス 21/26、ヨッシー 21/26、マルス 20/25)。
      fighterCharacters.ts には触れないためエンジン側の表にする。 */
  const SPOT_DODGE_FULL_FAF = {
      mario: 25, link: 26, pikachu: 24, kirby: 26, donkeyKong: 26, fox: 23, krool: 28,
      steve: 25, kazuya: 25, bowser: 28, ganondorf: 28, falcon: 26, samus: 26, yoshi: 26, marth: 25,
  };
  /** 方向指定空中回避の無敵窓 [開始F, 終了F] (S-AD4。本家 UFD。全方向共通)。
      開始Fは無方向空中回避の開始Fと同じ、終了Fは開始+18 (3-21 / 2-19 / 4-22 の3種のみ)。
      マリオ 3-21、リンク 3-21、ピカチュウ 2-19、カービィ 3-21、DK 4-22、フォックス 2-19、
      クルール 4-22、スティーブ 3-21、カズヤ 3-21、クッパ 4-22、ガノン 4-22、
      ファルコン 3-21、サムス 3-21、ヨッシー 3-21、マルス 3-21。
      fighterCharacters.ts には触れないためエンジン側の表にする。 */
  const AIR_DODGE_DIR_INTANGIBLE = {
      mario: [3, 21], link: [3, 21], pikachu: [2, 19], kirby: [3, 21], donkeyKong: [4, 22], fox: [2, 19], krool: [4, 22],
      steve: [3, 21], kazuya: [3, 21], bowser: [4, 22], ganondorf: [4, 22], falcon: [3, 21], samus: [3, 21], yoshi: [3, 21], marth: [3, 21],
  };
  /** 回避の陳腐化 (本家 §5)。2 秒以内に回避を繰り返すと総フレームが増え、
      無敵窓が前後 2F ずつ短くなる。総フレームはキャラ別データ (dodgeStale)。
      空中回避はさらに移動距離が 33% 減る (stale)。呼び出し時に連打回数を更新する。
      S-SP1: その場回避は total = 攻撃用FAF、fullTotal = 全行動用FAF を返す。
      S-AD4: 方向指定空中回避の無敵窓はキャラ別 (AIR_DODGE_DIR_INTANGIBLE)。 */
  function fighterDodgeFramesFor(f, state, kind, back, airDir) {
      const char = (0, fighterGetCharacter)(f.charId);
      // 方向別空中回避 (本家 §14-8: UFD): 方向によって総Fが大きく違う (マリオ: 下 71F /
      // 上 116F、無方向 52F)。無敵窓は方向別がキャラ別で、無方向とは別
      // (FEEL_COMPLAINTS §3。旧コードは無方向の窓を流用し 8F 長かった)。
      // 陳腐化の総Fは方向別総Fに無方向の陳腐化ペナルティ (dodgeStale.air - dodges.air[0]) を足す。
      const airDirTotal = kind === "air" && airDir != null ? char.airDodgeDirTotals?.[airDir] : undefined;
      const base = kind === "spot" ? char.dodges.spot : kind === "roll" ? (back ? char.dodges.rollBack : char.dodges.rollFwd) : airDirTotal != null ? [airDirTotal, char.dodges.air[1], char.dodges.air[2]] : char.dodges.air;
      const staleTotal = kind === "spot" ? char.dodgeStale.spot : kind === "roll" ? (back ? char.dodgeStale.rollBack : char.dodgeStale.rollFwd) : airDirTotal != null ? airDirTotal + (char.dodgeStale.air - char.dodges.air[0]) : char.dodgeStale.air;
      // S-AD4: 方向指定空中回避の無敵窓はキャラ別 (全方向共通)。無方向はキャラ基礎値。
      const dirInv = kind === "air" && airDir != null ? (AIR_DODGE_DIR_INTANGIBLE[f.charId] ?? [3, 21]) : null;
      const invStartBase = dirInv ? dirInv[0] : base[1];
      const invEndBase = dirInv ? dirInv[1] : base[2];
      // S-SP1: その場回避の全行動用FAF (新鮮時)。陳腐化時は攻撃用・全行動用の両方が +5F。
      const spotFull = kind === "spot" ? (SPOT_DODGE_FULL_FAF[f.charId] ?? base[0] + 5) : base[0];
      const stale = f.dodgeStreak > 0 && state.fightTime - f.dodgeLastT < 2;
      f.dodgeLastT = state.fightTime;
      if (stale) {
          f.dodgeStreak += 1;
          const invStart = invStartBase + 2;
          const fullTotal = kind === "spot" ? staleTotal + 5 : staleTotal;
          return { total: staleTotal, fullTotal, invStart, invEnd: Math.max(invStart, invEndBase - 2), stale: true };
      }
      f.dodgeStreak = 1;
      return { total: base[0], fullTotal: spotFull, invStart: invStartBase, invEnd: invEndBase, stale: false };
  }
  /** つかみ保持時間 (GAME_FEEL §3: 本家式 90 + 1.7p F。p = 被害者の蓄積%。
      0% → 90F (1.5 秒)、100% → 260F (4.33 秒)。%が上がるほど長くなる。
      旧式 (1.4 − 0.006×dmg 秒) は本家と逆向きだったため廃止。
      SMASH_SPEC §5 の「%が上がるほど短くなる」は誤り。 */
  function fighterGrabHoldTime(victimDamage) {
      return (90 + 1.7 * victimDamage) / 60;
  }
  /** 崖無敵 (GAME_FEEL §4: 本家式 (60×(a/300)) + (44−(p/120×44)) + 19F。
      a = 空中滞在 F (最大 300)、p = 蓄積% (最大 120)。最小 23F・最大 123F。 */
  function fighterLedgeInvulnSeconds(airT, damage) {
      const a = Math.min(300, airT * 60);
      const p = Math.min(120, damage);
      const frames = (60 * (a / 300)) + (44 - (p / 120) * 44) + 19;
      return frames / 60;
  }
  /** つかみ判定 (地上の相手にキャラ別射程以内)。成功時はつかみ状態にする。
      射程は CharacterDef.grabReach の立ち値 (CHAR_SIZES_GRABS §3-3 の最遠端を
      マリオ 112px = 12.0u 基準で換算)。走行中 (f.dashing) はダッシュ値を
      使う。振り向きつかみはピボット値 (C-A4: grabKind で判別)。本家は判定先端が
      相手のハートボックスに触れれば成立するため、中心間射程に相手の体半径
      (victim.w / 2) を足す (196Z3 1-1。マリオ同士で実効 139px、本家 135px
      に対し +3%。旧中心間のみは本家より厳しい側の近似だった)。既存の §5
      回帰テスト (105px 届く／120px 届かない) は中心間 112px を固定しており、
      この変更で 120px が届くようになるため期待値の更新が必要 (別ラウンド)。 */
  function fighterTryGrabConnect(f, state) {
      const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && o.grabImmune <= 0 && !o.ledge && o.grabbedBy == null && o.swallowed == null && o.grounded && o.downed <= 0 && o.buried <= 0 && o.crumple <= 0);
      if (!victim)
          return false;
      const dx = victim.x + victim.w / 2 - (f.x + f.w / 2);
      const inFront = Math.sign(dx) === f.facing || Math.abs(dx) < 40;
      // スティーブの釣り竿つかみ (CHAR_SIZES_GRABS §3-3): テザーつかみで射程が
      // 長い。最遠端 31.9u → 298px (grabReach.stand)。ダッシュ／ピボットは
      // 近接枠 12.6u → 118px。
      // サムスのグラップルビーム (NEW_CHARS): テザーつかみで全キャラ最長の射程。
      // grabReach 373px は SSB4 ランキング 40.0u からの暫定値 (推測。Ultimate 実測なし)。
      // 旧ハードコード 220px は短すぎたため grabReach に移行 (2026-11-18 調査)。
      const gr = (0, fighterGetCharacter)(f.charId).grabReach;
      const gkind = f.grabKind ?? (f.dashing ? "dash" : "stand");
      const range = gr != null ? (gkind === "pivot" ? gr.pivot : gkind === "dash" ? gr.dash : gr.stand) : 112;
      // 相手の体半径を足す (196Z3 1-1。本家は判定先端が相手のハートボックスに
      // 触れれば成立する)。dy は実効ハートボックス (しゃがみ・ダウン等) で見る。
      const effH = victim.h * fighterStateHeightFactor(victim);
      const victimTop = victim.y + victim.h - effH;
      const dyEff = victimTop - f.y;
      if (Math.abs(dx) < range + victim.w / 2 && Math.abs(dyEff) < 60 && inFront) {
          f.grabbing = victim.id;
          victim.grabbedBy = f.id;
          victim.grabTimer = fighterGrabHoldTime(victim.damage);
          victim.grabElapsed = 0;
          victim.attack = null;
          victim.smashCharge = null;
          victim.grabStartup = 0;
          victim.tumble = false;
          victim.tumbleT = 0;
          victim.vx = 0;
          victim.vy = 0;
          // ヨッシーの二段ジャンプアーマーは攻撃 (つかみも含む) を出すと消える (NEW_CHARS N4)。
          f.djArmorT = 0;
          return true;
      }
      return false;
  }
  function fighterArmorFor(f, kind, def, grounded) {
      const c = f.charId;
      if (c === "donkeyKong") {
          // ジャイアントパンチの SA はフルチャージ時のみ (本家: フルチャージの
          // 地上 F9–20 / 空中 F15–20。無ためは SA なし。旧: ため量に関わらず出ていた)。
          if (kind === "neutralB" && (f.attack?.charge ?? 0) >= 1)
              return grounded ? { activeF: 9, endF: 20 } : { activeF: 15, endF: 20 };
          if (kind === "sideB")
              return { activeF: 5, endF: 14 };
          if (kind === "upB")
              return { activeF: 5, endF: 17 };
      }
      if (c === "kirby") {
          // ストーン (SSBU: 25% ダメージアーマー。変身中は 25% 超の一撃で割れ、
          // 割りの一撃はダメージ半分・ノックバックフル。FEEL_COMPLAINTS §3)。
          // 空中版は閾値 30% (UFD・MOVE_ASSIGN P1-18)。地上 25% / 空中 30%。
          // 空中開始 19-28F は別枠のスーパーアーマー (fighterArmorAt で扱う)。
          if (kind === "downB")
              return grounded ? { damageThreshold: 25, activeF: 11, endF: 9999 } : { damageThreshold: 30, activeF: 19, endF: 9999 };
          // ハンマー: 本家はフルチャージ時のみ SA。エンジンのハンマーはため不可のため常時とする。
          if (kind === "sideB")
              return { activeF: 11, endF: 17 };
      }
      if (c === "bowser") {
          // タフガイ (技中ダメージ基準アーマー。C-B2。本家 UFD: 発生前の窓)。
          // 横強 4% F7-9 / 上強 4% F8-10 / 下強 4% F7-9 / 横スマ 10% F17-19 /
          // 上スマ 8% F11-13 + 第2窓 F28-31 / 下スマ 8% F5-11。
          if (kind === "ftilt")
              return { damageThreshold: 4, activeF: 7, endF: 10 };
          if (kind === "utilt")
              return { damageThreshold: 4, activeF: 8, endF: 11 };
          if (kind === "dtilt")
              return { damageThreshold: 4, activeF: 7, endF: 10 };
          if (kind === "fsmash")
              return { damageThreshold: 10, activeF: 17, endF: 20 };
          if (kind === "usmash")
              return { damageThreshold: 8, activeF: 11, endF: 14, windows: [[11, 14], [28, 32]] };
          if (kind === "dsmash")
              return { damageThreshold: 8, activeF: 5, endF: 12 };
      }
      if (c === "ganondorf") {
          // ワーロックパンチ (UFD): 地上通常は鎧 F11-67、反転版は F21-75。空中は鎧なし (196N)。
          if (kind === "neutralB")
              return grounded ? (f.warlockReversed ? { activeF: 21, endF: 75 } : { activeF: 11, endF: 67 }) : null;
          if (kind === "sideB")
              return f.commandGrab ? { activeF: 17, endF: 40 } : null;
      }
      if (c === "krool") {
          // ベリーアーマー: フル SA。クラウナーランは 12% 閾値。
          if (kind === "ftilt")
              return { activeF: 5, endF: 11 };
          if (kind === "dash")
              return { activeF: 7, endF: 28 };
          if (kind === "usmash")
              return { activeF: 6, endF: 19 };
          if (kind === "dsmash")
              return { activeF: 8, endF: 21 };
          if (kind === "nair")
              return { activeF: 6, endF: 30 };
          if (kind === "uair")
              return { activeF: 7, endF: 20 };
          if (kind === "dair")
              return { activeF: 14, endF: 25 };
          if (kind === "sideB")
              return { damageThreshold: 12, activeF: 6, endF: 63 };
      }
      if (c === "kazuya") {
          if (kind === "fsmash")
              return { damageThreshold: 10, activeF: 7, endF: 24 };
          if (kind === "usmash")
              return { damageThreshold: 6, activeF: 7, endF: 11 };
          if (kind === "dsmash")
              return { damageThreshold: 6, activeF: 7, endF: 15 };
          if (kind === "downB")
              return { damageThreshold: 10, activeF: 5, endF: 13 };
          // レイジドライブ (UFD): 通常版は SA F5-13、コマンド入力版は SA F4-10。
          if (kind === "rageDrive")
              return f.attack?.command ? { activeF: 4, endF: 10 } : { activeF: 5, endF: 13 };
      }
      if (c === "falcon") {
          // ラプターブースト (本家: 10% 以下の攻撃に耐えるアーマー。開始 10F・終了 14F。
          // 窓のフレームは仕様書にないため近似値（未確認）)。
          if (kind === "sideB")
              return { damageThreshold: 10, activeF: 10, endF: 14 };
      }
      return null;
  }
  /** 現在の攻撃フレームでアーマーが有効か。f.armor にも同じ値が入る (UI 用)。 */
  function fighterArmorAt(f, frame) {
      if (!f.attack)
          return null;
      // カービィ・ストーン (SSBU): 空中変身開始 19-28F はスーパーアーマー (割れない)。
      if (f.charId === "kirby" && f.attack.kind === "downB" && !f.grounded && frame >= 19 && frame < 29) {
          return { activeF: 19, endF: 29 };
      }
      const def = fighterAttackDefOf(f, f.attack.kind);
      const spec = fighterArmorFor(f, f.attack.kind, def, f.attack.grounded ?? f.grounded);
      if (!spec)
          return null;
      // 複数窓 (C-B2: クッパ上スマの第2窓) がある技は、どれかの窓に入っていれば有効。
      if (spec.windows)
          return spec.windows.some(([a, b]) => frame >= a && frame < b) ? spec : null;
      return frame >= spec.activeF && frame < spec.endF ? spec : null;
  }
  /** 上Bの上昇速度 (px/s)。P1 個別化: 上昇系の上Bは全員 −800px/s で持続だけが
      違っていたが、本家は技ごとに初速・持続が違う。BOUNCE_FTILT_SHIELD §4
      (本家の上昇量は公表なし) のため、現状の実測値を維持しつつ、疑いのある
      ものだけ調整する。DK (−550)・クルール (−430) は 2026-11-15 の実測調整済み
      の値を維持する。ファルコンダイブは現状 27.4u と低すぎる疑いがあるため、
      同じコマンドつかみ上Bのダークダイブ並み (~50u) へ上げる (実測で調整)。
      上昇速度は 1 箇所に集約し、汎用上昇・ドルフィン・ファルコンダイブの
      各サイトから呼ぶ。 */
  function fighterUpBRiseSpeed(f, beh) {
      if (beh === "spinningKong")
          return f.charId === "donkeyKong" ? -550 : -430;
      // ファルコンダイブ: コマンドつかみ上B (ダークダイブと同じ枠)。
      // S-M1 (2026-11-17・manifest 136): 重力 2600→1826 で慣性上昇が増えたため
      // -1030→-885 に下げ、総上昇を旧値 (~298px) に戻す。
      if (beh === "falconDive")
          return -885;
      // ダークダイブ: 汎用 -800 だと重力訂正で総上昇が ~347px になり旧値 (~297px)
      // を超える。S-M1 (2026-11-17・manifest 136) で -720 に下げて旧値に戻す。
      if (beh === "darkDive")
          return -720;
      // ドルフィンスラッシュ (マルス上B。本家: 上昇量 約250-300px)。汎用 -800 だと
      // 上昇 7F で ~93px しか上がらないため -2200 にする (7F × 2200/60 ≈ 257px)。
      // 上昇後の 8F ホバー (vy=0) はそのまま。
      if (beh === "dolphinSlash")
          return -2200;
      // スクリューアタック (C-SA11。本家: 地上発は勢いよく上昇し、空中発は
      // 上昇が遅い)。地上 -800 / 空中 -600 (空中版の上昇量は未確認のため近似値)。
      // 攻撃開始時の grounded で判定する (上昇中に着地しても空中版のまま)。
      if (beh === "screwAttack")
          return (f.attack?.grounded ?? f.grounded) ? -800 : -600;
      return -800;
  }
  /** コマンドつかみの解放 (投げ・外れ・被弾・撃墜時): 掴まれた相手の grabbedBy を消し、
      掴んだ側の commandGrab を消す。 */
  function fighterReleaseCommandGrab(state, grabber) {
      const cg = grabber.commandGrab;
      if (!cg)
          return;
      const victim = state.fighters.find((o) => o.id === cg.target);
      if (victim && victim.grabbedBy === grabber.id)
          victim.grabbedBy = null;
      grabber.commandGrab = null;
  }
  /** コマンド投げの吹っ飛び速度を KB 式から計算する (fighterApplyHit と同じ式。196Z3 追加1)。
      本家は投げも KB 式で吹っ飛ぶため、固定速度だと高%で弱すぎる (ヘヴンズドアは
      100% で実質 38% 弱かった)。angleDeg 361° は投げでは常に空中扱い (38°) とする
      (投げは相手を浮かせてから打ち出すため)。kbDamage は加算後の蓄積%。
      戻り値は体重・レイジ込みの最終速度のため、throwHit には skipKbMult=true で渡す。 */
  function fighterKbThrowVelocity(baseKb, growthKb, angleDeg, kbDamage, victim, attacker, dir, vyMult = 1, lift = 0) {
      const char = (0, fighterGetCharacter)(victim.charId);
      const weightScale = Math.sqrt(100 / Math.max(50, char.weight));
      const rage = 1 + Math.min(0.1, Math.max(0, (attacker.damage - 35) / 115) * 0.1);
      const kb = (baseKb + kbDamage * growthKb) * weightScale * rage;
      const vxScale = vyMult > 1 ? 0.8 : 1;
      let ang = angleDeg;
      if (ang === 361)
          ang = 38; // 投げは常に空中扱い
      if (ang === 0 && kb / 5.4 >= 120)
          ang = 32;
      const rad = (ang * Math.PI) / 180;
      const vx0 = kb * 0.9 * vxScale;
      const vy0 = Math.max(60, kb * 0.6 * vyMult);
      const speed = Math.hypot(vx0, vy0);
      return { vx: dir * speed * Math.cos(rad), vy: -speed * Math.sin(rad) - lift * 0.5 };
  }
  /** コマンドつかみの投げを実行する (本家 §14-4)。技ごとに投げのダメージ・吹っ飛びが
      決まっている。投げた後は commandGrab を解放する。 */
  function fighterExecuteCommandGrabThrow(state, f) {
      const cg = f.commandGrab;
      if (!cg)
          return;
      const victim = state.fighters.find((o) => o.id === cg.target);
      if (!victim || victim.stocks <= 0 || victim.respawn > 0) {
          fighterReleaseCommandGrab(state, f);
          return;
      }
      const atk = f.attack;
      const beh = atk?.behavior ?? (atk ? fighterBehaviorOf(f, atk.kind) : null);
      const kind = atk?.kind;
      const cx = f.x + f.w / 2;
      const cy = f.y + f.h / 2;
      // 怒り (本家 §14-9): カズヤの怒り中は投げのダメージも ×1.1。
      const rageMult = f.charId === "kazuya" && f.rage ? 1.1 : 1;
      const throwHit = (dmg, vx, vy, stun, meteorSlam = false, effect, skipKbMult = false) => {
          const total = dmg * rageMult * fighterV1DamageMult(state);
          victim.damage = Math.min(999, victim.damage + total);
          f.dealt += total;
          victim.taken += total;
          if (victim.charId === "kazuya" && victim.rage)
              victim.rageTaken += total;
          // コマンド投げのふっとびにもレイジと体重係数を掛ける (S-RG3 / S-TH1)。
          // skipKbMult: 速度が既に KB 式 (体重・レイジ込み) の場合は二重に掛けない (196Z3 追加1)。
          const tm = skipKbMult ? 1 : fighterThrowKbMult(f, victim);
          victim.vx = vx * tm;
          victim.vy = vy * tm;
          victim.grounded = false;
          victim.groundPlatform = -1;
          victim.hitstun = stun;
          victim.tumble = true;
          victim.tumbleT = 0;
          victim.meteorSlam = meteorSlam;
          victim.lastHitBy = f.id;
          victim.flashing = 0.1;
          victim.diPending = false;
          state.hitEvents.push({
              attacker: f.id, victim: victim.id, damage: Math.round(total), x: cx, y: cy,
              kb: Math.round(Math.hypot(vx, vy)), heavy: true, effect,
          });
      };
      // S-SH6: 巻き込みヒットのシールド削り (本家 Shield damage 表: ヘヴンズドアと
      // レイジドライブの巻き込みは +1。フライングスラムの巻き込みは表に値なしのため +0)。
      const bystanderHit = (dmg, shieldBonus = 0) => {
          for (const o of state.fighters) {
              if (o === f || o === victim || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || o.ledge)
                  continue;
              const ocx = o.x + o.w / 2;
              const ocy = o.y + o.h / 2;
              if (Math.hypot(ocx - cx, ocy - cy) < 90) {
                  fighterApplyHit(state, f, o, {
                      damage: dmg * rageMult, baseKb: 300, growthKb: 3.4, lift: 200,
                      dir: ocx >= cx ? 1 : -1, x: cx, y: cy, heavy: true, vyMult: 2.0,
                      staleKind: atk?.kind, shieldBonus,
                  });
              }
          }
      };
      if (beh === "flyingSlam") {
          // フライングスラム: 落下距離で 18.0〜23.4% (本家 §14-4)。
          // 落下距離は頂点 (cgPeakY) から投げ時点の y (着地時は地面) まで。
          // 以前は掴み位置 (cgStartY) を使っていたため、掴んだ高さで
          // ダメージが変わらなかった。
          const fall = Math.max(0, f.y - (atk?.cgPeakY ?? f.y));
          const dmg = 18 + 5.4 * Math.min(1, fall / 600);
          throwHit(dmg, f.facing * 500, -620, 0.7);
          // スラム後の後隙 40F (C-B5。本家)。着地投げなら着地隙として、空中投げ
          // (フォールバック) なら攻撃硬直として付ける。足場への着地でキャンセル
          // できる本家仕様は未実装。
          if (f.grounded)
              f.landingLag = Math.max(f.landingLag, 40 / 60);
          f.attackCooldown = Math.max(f.attackCooldown, 40 / 60);
          // 巻き込みダメージ (C-B5。本家: 叩きつけは周囲にもダメージがある。
          // 値は報告書に無いため 10% で近似。ヘヴンズドアと同じ)。
          bystanderHit(10);
      }
      else if (beh === "flameChoke") {
          if (atk?.cgAir) {
              // 空中版: 15%、下へ叩きつける (受け身不可のメテオ叩きつけ)。
              throwHit(15, f.facing * 200, 700, 0.7, true);
          }
          else {
              // 地上版: 12%、地面に叩きつける (受け身可能。タンブル着地で受け身が取れる)。
              throwHit(12, f.facing * 250, 500, 0.6);
          }
      }
      else if (beh === "heavensDoor") {
          // ヘヴンズドア: 投げ 17% + 周囲 10%。投げの速度は def の KB から計算する
          // (196Z3 追加1。固定速度 (480, -680) は被害者%で伸びず、100% で実質 38% 弱かった)。
          const def = kind ? fighterAttackDefOf(f, kind) : null;
          const kd = victim.damage + 17 * rageMult;
          const v = def ? fighterKbThrowVelocity(def.baseKb, def.growthKb, def.angleDeg ?? 361, kd, victim, f, f.facing, 1, def.lift) : { vx: f.facing * 480, vy: -680 };
          throwHit(17, v.vx, v.vy, 0.75, false, undefined, true);
          bystanderHit(10, 1);
      }
      else if (beh === "falconDive") {
          // ファルコンダイブ (NEW_CHARS): 掴みヒット 5% + 爆発投げ 13%。
          // 投げたあとは上Bが回復する (本家と同じ)。
          throwHit(13, f.facing * 300, -750, 0.7);
          f.upBUsed = false;
          f.sideBLocked = false;
      }
      else if (kind === "rageDrive") {
          // レイジドライブ: 投げ 14.3% + 周囲 12.6%。当てたら怒りは終わる。
          // 叩きつけは赤いバースト (effect "rage"。本家は赤い衝撃エフェクト)。
          // 投げの速度は def の KB から計算する (196Z3 追加1。固定速度 (520, -700) は被害者%で伸びなかった)。
          const def = fighterAttackDefOf(f, kind);
          const kd = victim.damage + 14.3 * rageMult;
          const v = fighterKbThrowVelocity(def.baseKb, def.growthKb, def.angleDeg ?? 60, kd, victim, f, f.facing, 1, def.lift);
          throwHit(14.3, v.vx, v.vy, 0.75, false, "rage", true);
          bystanderHit(12.6, 1);
          // スペシャルズーム (K-NEW-16。本家 Special Zoom 対象)。ファイナル
          // カウントダウン中 (残り 5 秒) は無効 (近接ヒット側の noZoom と同じ)。
          if (!(state.timeLimit > 0 && state.timeLimit - state.fightTime < 5)) {
              state.specialZoom = { x: victim.x + victim.w / 2, y: victim.y + victim.h / 2, t: 0.35 };
          }
          f.rage = false;
          f.rageUsed = true;
          f.rageTaken = 0;
          f.rageMissed = 0;
      }
      else if (kind === "gatesOfHell") {
          // 地獄門: 〆の 1% + 後ろへ大きく吹っ飛ばす (深いセミスパイク)。
          // 投げの速度は def の KB (〆の 1% 投げの値) から計算する (196Z3 追加1)。
          // 角度 165° 自体が後ろ向きのため dir は f.facing のまま (cos165° < 0 で後ろへ飛ぶ)。
          // kbDamage は投げ時点の蓄積% + 1 (10% + 13% は被害者の damage に既に入っている)。
          const def = fighterAttackDefOf(f, kind);
          const kd = victim.damage + 1 * rageMult;
          const v = fighterKbThrowVelocity(def.baseKb, def.growthKb, def.angleDeg ?? 165, kd, victim, f, f.facing, 1, def.lift);
          throwHit(1, v.vx, v.vy, 0.7, false, undefined, true);
      }
      fighterReleaseCommandGrab(state, f);
  }
  /** コマンドつかみの接続 (本家 §14-4): 前方の相手を掴み、commandGrab を立てる。
      掴まれた相手は grabbedBy 経路で運ばれる (位置はそちらで決める)。
      grabTimer: もがきで抜けられるまでの時間 (秒)。999 = もがき不可。
      空中フレイムチョークだけ 0.8 秒 (もがき可能)。 */
  function fighterTryCommandGrabConnect(f, state, range, carryT, grabTimer = 999) {
      const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && o.grabImmune <= 0 && !o.ledge && o.grabbedBy == null && o.swallowed == null && o.buried <= 0 && o.crumple <= 0);
      if (!victim)
          return null;
      const def = f.attack ? fighterAttackDefOf(f, f.attack.kind) : fighterGetMoveDef(f.charId, "sideB");
      const center = fighterHitboxCenter(f, def);
      if (!fighterCircleHitsBox(center.x, center.y, range, victim))
          return null;
      victim.grabbedBy = f.id;
      victim.grabTimer = grabTimer;
      victim.grabElapsed = 0;
      victim.attack = null;
      victim.smashCharge = null;
      victim.grabStartup = 0;
      victim.tumble = false;
      victim.tumbleT = 0;
      victim.vx = 0;
      victim.vy = 0;
      f.commandGrab = { target: victim.id, carryT, throwT: 0 };
      return victim;
  }
  /** 方向入力をテンキー式コードに変換する (向き基準。6=前、2=下、3=斜め下前、
      1=斜め下後、4=後、8=上、9=斜め上前、7=斜め上後、5=無方向)。 */
  function fighterDirCodeOf(input, facing) {
      const sx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      const sy = (input.up ? 1 : 0) - (input.down ? 1 : 0);
      const fx = sx * facing; // 1 = 前、-1 = 後、0 = 無方向
      if (fx === 0 && sy === 0)
          return 5;
      if (fx === 1 && sy === 0)
          return 6;
      if (fx === -1 && sy === 0)
          return 4;
      if (fx === 0 && sy === 1)
          return 8;
      if (fx === 0 && sy === -1)
          return 2;
      if (fx === 1 && sy === 1)
          return 9;
      if (fx === 1 && sy === -1)
          return 3;
      if (fx === -1 && sy === 1)
          return 7;
      return 1;
  }
  /** コマンド入力の履歴照合 (カズヤ用。本家 §14-9): 直近の方向履歴 (無方向を除く)
      の末尾が pattern と一致し、最後の入力が window 秒以内なら true。
      各段の間隔は 0.25 秒以内。 */
  function fighterMatchCmdPattern(f, pattern, window, now) {
      const codes = f.cmdHistory.filter((h) => h.code !== 5).map((h) => h.code);
      const times = f.cmdHistory.filter((h) => h.code !== 5).map((h) => h.t);
      if (codes.length < pattern.length)
          return false;
      const tail = codes.slice(-pattern.length);
      for (let i = 0; i < pattern.length; i++) {
          if (tail[i] !== pattern[i])
              return false;
      }
      const tailTimes = times.slice(-pattern.length);
      if (now - tailTimes[tailTimes.length - 1] > window)
          return false;
      for (let i = 1; i < tailTimes.length; i++) {
          if (tailTimes[i] - tailTimes[i - 1] > 0.25)
              return false;
      }
      return true;
  }
  /** コマンド入力の履歴照合 (総時間窓つき。カズヤの風神ステップ用。本家 §14-9):
      直近の方向履歴 (無方向を除く) の末尾が pattern と一致し、最初の入力から
      最後の入力までが totalWindow 秒以内なら true。キーボードでは →↓↘ の
      ↓を素通りして →↘ (D → D+S) になるため [6, 3] も受け付ける。
      本家は最初の → 入力から 12F 以内のモーション (SmashWiki「Wind God Fist」)。
      厳密な末尾一致のため余分な入力があると出ない (部分列照合の fighterMatchCmdSubsequence を使うこと)。 */
  function fighterMatchCmdPatternTotal(f, pattern, totalWindow, now) {
      const hist = f.cmdHistory.filter((h) => h.code !== 5);
      if (hist.length < pattern.length)
          return false;
      const tail = hist.slice(-pattern.length);
      for (let i = 0; i < pattern.length; i++) {
          if (tail[i].code !== pattern[i])
              return false;
      }
      return now - tail[0].t <= totalWindow;
  }
  /** コマンド入力の部分列照合 (カズヤの風神ステップ用。本家 §14-9 / Dragdown。196Z3 追加2):
      直近の方向履歴 (無方向を除く) が ↘ (3) で終わり、そこから totalWindow 秒以内に
      前方スタート (6=→) または斜めスタート (3=↘→2=↓→3=↘) の部分列があれば true。
      本家は途中の余分な入力を許す (6236・63236・全回転でも出る。Dragdown)。
      厳密な末尾一致 (fighterMatchCmdPatternTotal) ではキーボードの余分な入力や
      ↓の素通りで出なかったため、部分列で判定する。ただし [3,3] の連打は
      2 (↓) がないため出ない (斜めスタートは [3,2,3] の形が必要)。
      持ちっぱなしの → (12F より前に押した →) は窓外のため出ない。
      (本家でも走行中→↓↘+A はコマンドにならない。新たに → をはじく必要がある。) */
  function fighterMatchCmdSubsequence(f, totalWindow, now) {
      const hist = f.cmdHistory.filter((h) => h.code !== 5);
      if (hist.length < 2)
          return false;
      const tail = hist[hist.length - 1];
      if (tail.code !== 3)
          return false; // 最後は ↘
      if (now - tail.t > totalWindow)
          return false;
      // (a) 前方スタート: tail より前に 6 (→) があり、6 から tail までが窓以内。
      //     途中の余分な入力は許す (6236・63236・全回転でも出る。本家)。
      for (let i = hist.length - 2; i >= 0; i--) {
          if (tail.t - hist[i].t > totalWindow)
              break;
          if (hist[i].code === 6)
              return true;
      }
      // (b) 斜めスタート: tail より前に 3 (↘) があり、その 3 と tail の間に 2 (↓) がある。
      //     [3,2,3] (本家)。3,3 の連打は 2 がないため出ない。
      let seen2 = false;
      for (let i = hist.length - 2; i >= 0; i--) {
          if (tail.t - hist[i].t > totalWindow)
              break;
          if (hist[i].code === 2)
              seen2 = true;
          if (hist[i].code === 3 && seen2)
              return true;
      }
      return false;
  }
  /** 地上受け身 (本家 §5)。11F 以内にシールドを押していた & 40F ロックアウト中でない
      & 空中回避着地でない & 吹っ飛ばされている、の全てを満たすときのみ成立。方向を押していれば前転・後転受け身、それ以外はその場受け身。
      §4: メテオの叩きつけ (meteorSlam) と地上メテオ (groundMeteor) は受け身不可
      (SmashWiki「Meteor Smash」: Ultimate では地上の相手へのメテオは受け身不可。
      旧 P1 コメント「受け身が取れる」はスマブラ4の仕様で誤りのため修正)。 */
  function fighterTryGroundTech(f, state, input) {
      // T-3: 空中回避→着地の自動受け身 (本家 §5: 回避開始から 15F 以内の着地は
      // 自動で受け身になる)。回避自体が入力のため、シールドの再押し (techBuffer)
      // は不要。15F を過ぎた空中回避着地は従来通り受け身不可 (着地隙になる)。
      const airDodgeAutoTech = f.dodge != null && f.dodge.kind === "air" &&
          state.fightTime - (f.airDodgeStartT ?? -999) <= 15 / 60;
      if (f.techLockout > 0)
          return false;
      if (!airDodgeAutoTech && (f.techBuffer <= 0 || (f.dodge != null && f.dodge.kind === "air")))
          return false;
      if (f.meteorSlam || f.groundMeteor)
          return false;
      if (!(f.hitstun > 0 || f.tumble))
          return false;
      // T-1: ふっとばし速度 6 単位 (≒1168px/s) 以上の状態で面に当たると受け身不可
      // (本家 §5)。床に当たる瞬間の速度に 0.9 倍を掛けてから比較する。
      // 換算は KB チェーンからの近似 (fighterLaunchSpeedNow 参照)。
      if (fighterLaunchSpeedNow(f) * 0.9 >= TECH_SPEED_LIMIT)
          return false;
      const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      f.techBuffer = 0;
      // 受け身でシールド入力を消費する (壁・天井受け身と同じ理由。受け身直後に
      // ジャンプしながらシールドを押しっぱなしにしていると、空中で意図しない
      // 空中回避が出てしまう)。バッファも 0 にする。
      f.shieldBuffer = 0;
      f.holdUsedShield = true;
      f.techLockout = 40 / 60;
      f.techFlash = 0.4;
      f.hitstun = 0;
      f.tumble = false;
      f.tumbleT = 0;
      f.meteorSlam = false;
      f.attack = null;
      f.dodge = null;
      if (dir !== 0) {
          const back = dir !== f.facing;
          // 前転・後転受け身の専用窓: F1 から 21F の無敵 (本家: その場受け身と同じく
          // 1F 目から無敵。FEEL_COMPLAINTS §3)。ロール回避窓の流用 (F4/F5 開始) をやめる。
          // 全体は本家の受け身ロール 40F (仕様編 S-A3: ロール回避の総F ~30F ではない。
          // dodge の dur が busy (行動ロック) とロール移動の両方を 40F にする)。
          // fighterDodgeFramesFor は回避の陳腐化の記録のためだけに呼ぶ (戻り値は使わない)。
          fighterDodgeFramesFor(f, state, "roll", back);
          f.dodge = { kind: "roll", dir: dir > 0 ? 1 : -1, t: 0, dur: 40 / 60, back, inv: [1, 21] };
          f.vx = dir * 640;
          // 前転・後転は 3 択の読み合い (R2): 向いている方向へ転がれば前転、逆なら後転。
          // UI は techKind "rollFwd" / "rollBack" を読んで描き分ける。
          f.techKind = back ? "rollBack" : "rollFwd";
      }
      else {
          f.invuln = Math.max(f.invuln, 0.35);
          // T-4: その場受け身は横ふっとび速度を ×0.1 にする (本家 passive_ground_damage_speed_mul)。
          // 完全停止 (旧 f.vx = 0) だと滑らずその場にピタリと止まり、テクチェイスの
          // 間合いが本家とずれる。0.1 倍だけ残す (滑って崖外へ落ちない程度の小ささ)。
          f.vx *= 0.1;
          // その場受け身の行動ロック (仕様編 S-A3: 本家は無敵 1-20F・27F から行動可・
          // 全体 36F。旧コードは無敵だけ付けて直後から行動できてしまった)。
          f.techLockT = 27 / 60;
          f.techKind = "inplace";
      }
      state.techEvents.push({ fighter: f.id, kind: f.techKind, x: f.x + f.w / 2, y: f.y + f.h });
      return true;
  }
  /** オートキャンセル判定: 技の経過フレームが AC 窓の中なら true。 */
  function fighterIsAutocancel(def, frame) {
      if (!def.autocancel)
          return false;
      return def.autocancel.some(([a, b]) => frame >= a && frame <= b);
  }
  /** 入力の方向から空中攻撃の種類を決める (本家と同じ)。
      下 = 空下、上 = 空上、進行方向と逆 = 空後、進行方向 = 空前、無方向 = 空N。 */
  function fighterAerialKindFromInput(f, input) {
      if (input.down)
          return "dair";
      if (input.up)
          return "uair";
      if (input.left || input.right) {
          return (input.left && f.facing === 1) || (input.right && f.facing === -1) ? "bair" : "fair";
      }
      return "nair";
  }
  function fighterTriggerShieldBreak(state, victim) {
      victim.shield = 0;
      // シールドブレイクの硬直は 400 - 蓄積% F (本家 furafura_frame。
      // 0% で 400F = 6.67 秒、100% で 300F、150% で 250F。下限 90F)。
      victim.shieldBreak = Math.max(90, 400 - victim.damage) / 60;
      victim.attack = null;
      victim.smashCharge = null;
      victim.punchCharging = false;
      // シールドブレイクでためが消える (本家: 被弾でためは完全消失)。
      victim.punchCharge = 0;
      // ブレイクで吹っ飛ぶ (本家: ふらふらで大きく浮き上がる。最大 44.1u = 1156px/s)。
      victim.vx = 0;
      victim.vy = -1156;
      victim.grounded = false;
      victim.groundPlatform = -1;
      state.shieldBreaks.push({ fighter: victim.id, x: victim.x + victim.w / 2, y: victim.y });
      state.shake = Math.min(1, state.shake + 0.5);
      state.shakeKind = "medium"; // シールドブレイク
  }
  /** ダメージ・吹っ飛び・ヒットラグ・シールド判定をまとめて適用する。 */
  /** 1v1 ダメージ倍率 (本家 §1-1): 2 人対戦では与ダメージ ×1.2 (アイテムなしのため常時)。
      ノックバックは倍率適用前のダメージで計算するため、KB を求める側は
      倍率を掛ける前の値 (加算前の蓄積% + 素の dmg) を使うこと。 */
  function fighterV1DamageMult(state) {
      if (state.v1Mult === false)
          return 1;
      return state.fighters.length === 2 ? 1.2 : 1;
  }
  function fighterApplyHit(state, attacker, victim, o) {
      if (victim.respawn > 0 || victim.invuln > 0 || victim.stocks <= 0 || victim.ledge)
          return;
      // 王冠を持っているときに被弾したら王冠を落とす (本家: アイテムは被弾で落とす)。
      if (victim.heldCrownOf != null)
          fighterDropHeldCrown(state, victim);
      // マルスのカウンター / クルールのガットチェック (NEW_CHARS N2・MOVE_ASSIGN P1-2):
      // 下Bの構え中に近接攻撃を受けたら、構えを消費して反撃する。飛び道具には反応しない
      // (本家と同じ)。カウンターの反撃自体 (noCounter) やつかみ・コマンドつかみは
      // fighterApplyHit を通らないため、ここでは対象外。スーパーアーマーより先に判定する。
      // 構え窓・反撃ダメージ・倍率・KB は技定義から (マルス F6-27・1.2倍・最小 8%、
      // クルール F5-28・1.5倍・最小 12%。最大 50% は共通)。
      if (!o.noCounter && !o.fromProjectile && victim.attack) {
          const vBeh = victim.attack.behavior ?? fighterBehaviorOf(victim, victim.attack.kind);
          const vFrame = victim.attack.t * 60;
          const vDef = vBeh === "counter" ? fighterAttackDefOf(victim, victim.attack.kind) : null;
          const winStart = vDef?.startupF ?? 6;
          const winEnd = vDef ? vDef.startupF + vDef.activeF - 1 : 27;
          if (vBeh === "counter" && vDef && vFrame >= winStart && vFrame <= winEnd) {
              // カウンター (C-M12。本家): 構え中 F5-6 は無敵 (マルス)。成立すると両者 21F
              // フリーズし、反撃ダメージはフリーズ明けに入る。ダメージは相手の技の
              // 倍率で最小は技ダメージ・最大 50%。反撃はアーマーを無視する (ヨッシーの
              // 二段ジャンプアーマー以外)。
              const counterDmg = Math.min(50, Math.max(vDef.damage, o.damage * (vDef.counterMult ?? 1.2)));
              const atkCx = attacker.x + attacker.w / 2;
              const vicCx = victim.x + victim.w / 2;
              const dirToAttacker = (atkCx >= vicCx ? 1 : -1);
              victim.attack = null;
              victim.attackCooldown = (victim.grounded ? 40 : 60) / 60;
              victim.invuln = 0.15;
              victim.facing = dirToAttacker;
              // 両者 21F フリーズ (ヒットラグ)。反撃の KB は技定義 (マルス・クルール共に
              // baseKb 380 / growthKb 4.0)。反撃自体はカウンターされない。
              victim.hitlag = Math.max(victim.hitlag, 21 / 60);
              attacker.hitlag = Math.max(attacker.hitlag, 21 / 60);
              victim.counterPending = {
                  victimId: attacker.id, damage: counterDmg, baseKb: vDef.baseKb, growthKb: vDef.growthKb, lift: 180,
                  dir: dirToAttacker, x: victim.x + victim.w / 2, y: victim.y + victim.h * 0.5,
              };
              victim.counterPendingT = 21 / 60;
              return;
          }
      }
      // 直近の被弾が電撃属性かどうかを覚える (UI の青い稲妻用。パリィはここで
      // return する前に flashing を立てないため、稲妻は出ない)。
      victim.lastHitElectric = !!o.electric;
      // 直近の被弾のヒット火花の属性 (V-SP1)。UI が火花の色・形を分けるために読む。
      victim.lastHitEffect = o.effect ?? null;
      // カズヤの怒り (本家 §14-9): 怒り中のカズヤの攻撃は全ダメージ ×1.1。
      const rageMult = attacker.charId === "kazuya" && attacker.rage ? 1.1 : 1;
      // 技の陳腐化 (本家 §8) の倍率。ヒット直前のキューで計算する (下の main path と
      // アーマー吸収の両方で使う。キューへの記録は各経路で行う)。
      // ダメージ倍率 (staleMult) と KB 倍率 (staleKb) は別 (S-D9: KB は 30% だけ)。
      // 同じ攻撃使用の同じ tick 内の複数ヒット (直撃 + 衝撃波など) はその tick の
      // 倍率を共有する (本家: 1 回の使用で陳腐化スロットは 1 つ。後続ヒットが自分で
      // 陳腐化して弱くなることはない)。tick が変われば再計算する (弱 3 連の
      // ように段が進むごとに陳腐化するのが本家通り)。
      let staleMult = o.staleKind ? fighterStaleDamageMult(attacker, o.staleKind) : 1;
      let staleKb = o.staleKind ? fighterStaleKbMult(attacker, o.staleKind) : 1;
      const atk0 = attacker.attack;
      if (o.staleKind && atk0 && atk0.kind === o.staleKind) {
          if (atk0.staleMult != null && atk0.staleFrame === state.frame) {
              staleMult = atk0.staleMult;
              staleKb = atk0.staleKb ?? staleKb;
          }
          else {
              atk0.staleMult = staleMult;
              atk0.staleKb = staleKb;
              atk0.staleFrame = state.frame;
          }
      }
      // 1v1 ダメージ倍率 (本家 §1-1): 表示%・dealt/taken だけ ×1.2。
      // KB 入力は倍率なし (下の damageBefore + 素の dmg を使う)。
      const v1Mult = fighterV1DamageMult(state);
      // ひるみなし (C-F5 ブラスター。本家: ダメージだけ入り、ふっとび・
      // ヒットストゥン・ヒットラグなし。シールドに当たっても削るだけで
      // シールドストゥンなし)。アーマー/シールド判定の前に処理する
      // (ブラスターはカウンター対象外の飛び道具のため、カウンター判定の後でもよい)。
      if (o.flinchless) {
          if (o.staleKind)
              fighterPushStaleOnce(attacker, o.staleKind, state.frame);
          const dmg = o.damage * staleMult * rageMult * v1Mult;
          if (victim.shielding && victim.shield > 0) {
              victim.shield = Math.max(0, victim.shield - (o.damage + (o.shieldBonus ?? 0)) * FIGHTER_SHIELD_DAMAGE_SCALE);
              if (victim.shield <= 0)
                  fighterTriggerShieldBreak(state, victim);
          }
          else {
              victim.damage = Math.min(999, victim.damage + dmg);
              attacker.dealt += dmg;
              victim.taken += dmg;
              if (victim.charId === "kazuya" && victim.rage)
                  victim.rageTaken += dmg;
          }
          victim.flashing = 0.08;
          state.hitEvents.push({
              attacker: attacker.id, victim: victim.id, damage: Math.round(dmg), x: o.x, y: o.y,
              kb: 0, heavy: false, electric: !!o.electric,
              effect: o.effect,
          });
          return;
      }
      // EWGF (本家 §14-9): シールド中の相手をシールドから弾き出す。ダメージは与えず
      // (本家: ガードされると相手はシールドから弾き出され、ダメージなしで大きく
      // 押し出される)、11F はシールドを張り直せない。従来はシールドを解除してから
      // そのまま HP ダメージを与えていた (本家と違う) ため、ここで return する。
      if (o.forceShield && victim.shielding) {
          victim.shielding = false;
          victim.shieldDrop = 11 / 60;
          victim.vx = o.dir * 520;
          victim.vy = 0;
          victim.hitstun = Math.max(victim.hitstun, 15 / 60);
          victim.flashing = 0.08;
          attacker.hitlag = Math.max(attacker.hitlag, fighterHitlagSeconds(o.damage, !!o.electric, true, o.hitlagMult ?? 1, !!o.crouch));
          attacker.hitShake = Math.max(attacker.hitShake, 0.35);
          state.hitEvents.push({
              attacker: attacker.id, victim: victim.id, damage: 0, x: o.x, y: o.y, kb: 0, heavy: false,
              electric: !!o.electric,
              effect: o.effect,
          });
          return;
      }
      // スーパーアーマー (本家 §14-3): アーマー窓の間はダメージだけ受け、吹っ飛び・
      // ヒットストゥン・ヒットラグは発生しない (攻撃は中断されない)。閾値つきアーマーは
      // そのダメージ以下の攻撃にだけ有効。アーマーで受けても陳腐化キューは回る。
      // カウンターの反撃 (ignoreArmor) はアーマーを無視する (C-M12。ヨッシーの
      // 二段ジャンプアーマーだけは後の DJ アーマー判定で別途処理される)。
      if (victim.attack && !o.ignoreArmor) {
          const spec = fighterArmorAt(victim, victim.attack.t * 60);
          if (spec && (spec.damageThreshold == null || o.damage <= spec.damageThreshold)) {
              if (o.staleKind)
                  fighterPushStaleOnce(attacker, o.staleKind, state.frame);
              const dmg = o.damage * staleMult * rageMult * v1Mult;
              victim.damage = Math.min(999, victim.damage + dmg);
              attacker.dealt += dmg;
              victim.taken += dmg;
              if (victim.charId === "kazuya" && victim.rage)
                  victim.rageTaken += dmg;
              state.hitEvents.push({
                  attacker: attacker.id, victim: victim.id, damage: Math.round(dmg), x: o.x, y: o.y, kb: 0, heavy: false,
                  effect: o.effect,
              });
              return;
          }
          // カービィ・ストーン (SSBU): 25% 超の一撃はアーマーを割り、ダメージ半分・
          // ノックバックフルで吹っ飛ぶ (SmashWiki「Stone」)。この後の通常ヒット経路で
          // 半分のダメージが適用される (ノックバックは o.damage ではなく KB から
          // 計算されるためフルで残る)。
          if (spec && spec.damageThreshold != null && victim.charId === "kirby" && victim.attack.kind === "downB") {
              o.damage = o.damage * 0.5;
          }
      }
      // DK 担ぎ投げ中の KB アーマー (本家: 担ぎ投げ中は KB アーマー 16。投げは中断されない)。
      // エンジンでは 12% 以下のダメージを吸収する近似 (クルール横Bの腹アーマーと同じ閾値)。
      // ダメージだけ受け、吹っ飛び・ヒットストゥン・ヒットラグは発生しない。
      if (victim.cargoArmorT > 0 && o.damage <= 12) {
          if (o.staleKind)
              fighterPushStaleOnce(attacker, o.staleKind, state.frame);
          const dmg = o.damage * staleMult * rageMult * v1Mult;
          victim.damage = Math.min(999, victim.damage + dmg);
          attacker.dealt += dmg;
          victim.taken += dmg;
          if (victim.charId === "kazuya" && victim.rage)
              victim.rageTaken += dmg;
          victim.flashing = 0.1;
          state.hitEvents.push({
              attacker: attacker.id, victim: victim.id, damage: Math.round(dmg), x: o.x, y: o.y, kb: 0, heavy: false,
              effect: o.effect,
          });
          return;
      }
      // スティーブのトロッコ乗車中 (本家 §1): 60 のふっとびアーマー。60% 以下の攻撃は
      // ダメージだけ受け、吹っ飛び・ヒットストゥン・ヒットラグは発生しない。
      // (アーマーの HP 制の部分「最初の 17F は 0 にならない」はエンジンでは再現しない。
      // 60 の閾値で統一する。近似値（未確認）。)
      if (victim.steveRiding && o.damage <= 60) {
          if (o.staleKind)
              fighterPushStaleOnce(attacker, o.staleKind, state.frame);
          const dmg = o.damage * staleMult * rageMult * v1Mult;
          victim.damage = Math.min(999, victim.damage + dmg);
          attacker.dealt += dmg;
          victim.taken += dmg;
          if (victim.charId === "kazuya" && victim.rage)
              victim.rageTaken += dmg;
          victim.flashing = 0.1;
          state.hitEvents.push({
              attacker: attacker.id, victim: victim.id, damage: Math.round(dmg), x: o.x, y: o.y, kb: 0, heavy: false,
              effect: o.effect,
          });
          return;
      }
      const victimShielding = victim.shielding && victim.shield > 0 && !o.unblockable;
      if (victimShielding) {
          // シールドで受けた攻撃は % ダメージを受けない (本家と同じ)。
          // シールド体力の減りは (被ダメージ + シールド削りボーナス) × 1.19
          // (SmashWiki「Shield damage」。こちらは体力 100 換算のため ×2.38)。
          // 旧式はボーナスに倍率を掛けていなかった (仕様編 S-A7)。
          // ボーナスはダメージと同じ単位 (マルスのシールドブレイカー: 未ため 25・フル 50。
          // SmashWiki「Shield damage」の Ultimate 表)。
          // S-SH3: シールドで受けた攻撃も陳腐化キューに入る (本家: Ultimate では
          // シールドヒットも陳腐化する)。d は陳腐化後のダメージで、シールド削り
          // ボーナスだけは陳腐化で減らない (SmashWiki「Shield damage」)。
          if (o.staleKind)
              fighterPushStaleOnce(attacker, o.staleKind, state.frame);
          const d = o.damage * staleMult;
          victim.shield = Math.max(0, victim.shield - (d + (o.shieldBonus ?? 0)) * FIGHTER_SHIELD_DAMAGE_SCALE);
          // シールドストゥン (196Z3 5-2。本家式: ⌊0.8 × d × t × m × p ＋ 2⌋F、上限 60F)。
          // t = 技種係数 (スマッシュ 0.725 / 空中 0.33 / その他 1.0)。飛び道具は t=1.0。
          // m = 技別倍率 (HitOpts.shieldstunMult。マリオ DA 1.875 等)。
          // p = 飛び道具は 0.29 (S-SH2 / 本家)。t または m が 1 以外なら p は不適用。
          // 旧 floor(0.8d+2) 固定は空前 13F (本家 5F)・DA −6F の誤りだった。
          let tCoef = 1.0;
          if (!o.fromProjectile) {
              const atkKind = attacker.attack?.kind;
              if (atkKind === "fsmash" || atkKind === "usmash" || atkKind === "dsmash")
                  tCoef = 0.725;
              else if (atkKind === "nair" || atkKind === "fair" || atkKind === "bair" || atkKind === "uair" || atkKind === "dair")
                  tCoef = 0.33;
          }
          // S-SH7: 着地ヒットは空中技の t=0.33 の対象外で t=1.0 (本家)。
          if (o.landingHit)
              tCoef = 1.0;
          const mCoef = o.shieldstunMult ?? 1;
          const pCoef = (o.indirect || o.fromProjectile) && tCoef === 1 && mCoef === 1 ? 0.29 : 1;
          victim.hitstun = Math.min(60, Math.floor(0.8 * d * tCoef * mCoef * pCoef + 2)) / 60;
          // S-SH1: シールドストゥン中もシールドを張ったままにする (本家: ストゥン中は
          // シールドを解除・傾け・落とすことはできない)。shieldStunT を hitstun と
          // 並行して減らし、shielding の判定で使う。多段技の 2 段目以降もシールドで受ける。
          victim.shieldStunT = victim.hitstun;
          // S-SH5: シールド押し出し (本家式: (シールドストゥン + 1) × 0.09 × shield、
          // 上限 1.3 単位/F)。shield は残りシールドの割合。1 単位 ≒ 540px/s (エンジンの
          // ステージ幅に合わせた換算。スマッシュ級で約 700px/s)。弱い技ほど押し出しが小さい。
          const shieldStunF = victim.hitstun * 60;
          const pushUnits = Math.min(1.3, (shieldStunF + 1) * 0.09 * (victim.shield / 100));
          victim.vx = o.dir * pushUnits * 540;
          victim.vy = 0;
          // 攻撃側にも小さい押し出し (本家: 防御側より小さい。正確な式は Shield ページの
          // 表が空欄のため未確認 — 防御側の 25% を暫定値とする。飛び道具は攻撃側に押し出しなし)。
          if (!o.fromProjectile)
              attacker.vx = -o.dir * pushUnits * 540 * 0.25;
          // S-SH4: シールド SDI / シールド ASDI の予約 (本家 §9)。シールドのヒットラグ
          // 中に横へずれる (シールド SDI)・ヒットラグ明けに半分の距離で自動シフトする
          // (シールド ASDI)。DI は立てない (シールド押し出しの角度を変えてはいけない)。
          victim.shieldSdi = true;
          victim.shieldAsdi = true;
          victim.sdiTick = 0;
          victim.sdiDir = -1;
          victim.sdiReadyAt = 0;
          victim.sdiBlocked = !!o.noSdi;
          victim.sdiHitCount++;
          // 通常シールドで受けた後はシールドストゥン終了 +3F までパリィ禁止
          // (本家: 多段技の各段パリィ防止。パリィはシールドストゥン終了 3F 後から再開)。
          victim.parryLockout = Math.max(victim.parryLockout, victim.hitstun + 3 / 60);
          victim.fastFall = false;
          victim.flashing = 0.08;
          // 攻撃側にもヒットラグ (シールドに当てた感触。シールド時 0.67 倍)。
          // ただし飛び道具は攻撃側にヒットラグを与えない (本家 Dragdown: "If the attack was a projectile, the user takes no hitstop")。
          if (!o.fromProjectile)
              attacker.hitlag = Math.max(attacker.hitlag, fighterHitlagSeconds(d, !!o.electric, true, o.hitlagMult ?? 1, !!o.crouch));
          // 防御側にもヒットラグ (196Z3 5-1。本家: シールドで受けた側も止まる。
          // 弱 4F・横強 6F・空N 7F・空前 10F・ファイアボール 6F。攻撃側と同じ値。
          // 飛び道具でも防御側は止まる (攻撃側だけヒットラグなし)。
          victim.hitlag = Math.max(victim.hitlag, fighterHitlagSeconds(d, !!o.electric, true, o.hitlagMult ?? 1, !!o.crouch));
          // デビルフィストのシールドヒット時後隙 (K-NEW-11。本家: シールドに当てると
          // 後隙 38-45F (密着ほど短い)。通常の後隙 23F より長いため totalOverride で
          // 総Fを伸ばす。距離は中心間 px、60px 以下で 38F、200px 以上で 45F)。
          if (attacker.charId === "kazuya" && attacker.attack?.kind === "sideB") {
              const df = fighterAttackDefOf(attacker, "sideB");
              const dist = Math.abs(victim.x + victim.w / 2 - (attacker.x + attacker.w / 2));
              const endlagF = 38 + Math.min(7, Math.max(0, (dist - 60) / 20));
              attacker.attack.totalOverride = (df.startupF + df.activeF + endlagF) / 60;
          }
          // シールドに当てた側も小さく揺れる (本家 B-2 の非対称性)。
          attacker.hitShake = Math.max(attacker.hitShake, 0.35);
          state.hitEvents.push({
              attacker: attacker.id, victim: victim.id, damage: 0, x: o.x, y: o.y, kb: 0, heavy: false,
              electric: !!o.electric,
              effect: o.effect,
          });
          if (victim.shield <= 0)
              fighterTriggerShieldBreak(state, victim);
          return;
      }
      if (victim.parryWindow > 0 && !o.unblockable) {
          // パリィ成立 (本家: SmashWiki「Perfect shield」): シールドダメージ・押し出しなし、
          // シールド解除の 11F も無くなるため即反撃できる。直接・非飛び道具は攻撃側 +14F・
          // 防御側 +11F、間接・非飛び道具は攻撃側 +14F・防御側 +2F の追加ヒットラグ (S-PR2)。
          // 旧「攻撃側 0.3 倍」は方向が逆だったため廃止 (FEEL_COMPLAINTS §3)。
          // 飛び道具は攻撃側は変化なし。防御側は間接 -1F、直接 +8F (S-DP1: direct フラグで区別)。
          // 飛び道具のパリィは攻撃側にヒットラグを与えない (本家: 飛び道具の使用者は hitstop を受けない)。
          // 防御側には 3F の行動可能無敵 (Dragdown: 3 frames of actionable intangibility)。
          const d = o.damage;
          const parryBase = fighterHitlagSeconds(d, !!o.electric, false, o.hitlagMult ?? 1, !!o.crouch);
          if (o.fromProjectile) {
              victim.hitlag = Math.max(victim.hitlag, o.directProjectile ? parryBase + 8 / 60 : Math.max(0, parryBase - 1 / 60));
          }
          else if (o.indirect) {
              attacker.hitlag = Math.max(attacker.hitlag, parryBase + 14 / 60);
              victim.hitlag = Math.max(victim.hitlag, parryBase + 2 / 60);
          }
          else {
              attacker.hitlag = Math.max(attacker.hitlag, parryBase + 14 / 60);
              victim.hitlag = Math.max(victim.hitlag, parryBase + 11 / 60);
          }
          attacker.hitShake = Math.max(attacker.hitShake, 0.35);
          // 3F の行動可能無敵はヒットラグ終了後に残るよう、防御側のヒットラグ分を加算する
          // (旧 3F はヒットラグ中に消費され、行動可能時には切れていた)。
          victim.invuln = Math.max(victim.invuln, victim.hitlag + 3 / 60);
          victim.shieldDrop = 0;
          victim.parryWindow = 0;
          victim.parryFlash = 0.4; // パリィ演出 (白い衝撃波リング。UI が読む)
          state.hitEvents.push({
              attacker: attacker.id, victim: victim.id, damage: 0, x: o.x, y: o.y, kb: 0, heavy: false, parry: true,
          });
          return;
      }
      // ダウン中の相手は埋められない (本家。例外はスネーク下投げのみで xcord にはいない)。
      // 転倒中の相手は埋め可だが、エンジンに転倒とダウンの区別がないためダウン一律不可とする。
      if (o.bury && victim.grounded && victim.downed <= 0) {
          // クルールの下強は既に埋まった相手にダメージを与えられない (本家)。
          if (victim.buried > 0 && attacker.charId === "krool" && attacker.attack?.kind === "dtilt")
              return;
          // 埋めヒットも通常ヒットと同じく陳腐化・怒りが掛かる (S-D9 修正。
          // 旧: 素のダメージのままで初回 1.05 倍もキュー記録もなかった)。
          if (o.staleKind)
              fighterPushStaleOnce(attacker, o.staleKind, state.frame);
          const buryDmg = o.damage * staleMult * rageMult * v1Mult;
          const damageBefore = victim.damage;
          victim.damage = Math.min(999, damageBefore + buryDmg);
          attacker.dealt += buryDmg;
          victim.taken += buryDmg;
          if (victim.charId === "kazuya" && victim.rage)
              victim.rageTaken += buryDmg;
          // 埋まり時間は本家式 55+1.5k+0.5p F (k = スマッシュのノックバック、p = 蓄積%)。
          // k は体重 100 固定で計算する (本家)。エンジンの kb は本家 KB × 5.4 で統一
          // されているため、エンジン kb / 5.4 が本家 KB (旧 /11.7 は他箇所と不一致で
          // k が 2.17 倍過小だった)。体重係数は掛けない。
          // KB 入力は倍率なしの加算後% (1v1 倍率: 埋め時間の KB 部分は素のダメージで計算)。
          const engKb = o.baseKb + (damageBefore + o.damage) * o.growthKb;
          const smashKb = engKb / 5.4;
          // ストック差による補正 (本家: 被害者 -1 ストック +8F、-2 以下 +12F、
          // +1 ストック -18F、+2 以上 -22F)。同ストックなら 0。
          const stockDiff = victim.stocks - attacker.stocks;
          const stockAdjF = stockDiff <= -2 ? 12 : stockDiff === -1 ? 8 : stockDiff === 1 ? -18 : stockDiff >= 2 ? -22 : 0;
          victim.buried = Math.max(1 / 60, (55 + 1.5 * smashKb + 0.5 * victim.damage + stockAdjF) / 60);
          victim.vx = 0;
          victim.vy = 0;
          victim.hitstun = 0.15;
          victim.flashing = 0.1;
          victim.smashCharge = null;
          victim.punchCharging = false;
          // 埋められてもためは消える (本家: 被弾でためは完全消失)。
          victim.punchCharge = 0;
          state.hitEvents.push({
              attacker: attacker.id, victim: victim.id, damage: Math.round(buryDmg), x: o.x, y: o.y, kb: 0, heavy: true,
              effect: o.effect,
          });
          return;
      }
      // 魔神拳のクランプル (本家 §14-9 / Fist-Down 効果 (2)): 魔神拳が当たると
      // 相手は電気に包まれて 61F 崩れ落ちる (SmashWiki Talk:Crumple: 61F クランプル
      // アニメーション、FAF 92)。ヒットラグは攻撃側・被弾側とも 30F (本家)。
      // 既にクランプル中の相手に当たると、クランプルが解けて通常攻撃として
      // 完全水平 (0°) に吹っ飛ばす (Fist-Down 記事)。埋めと同じ早期リターン経路。
      // 空中の相手もクランプルする (本家: 空中では麻痺して落下する)。
      if (o.staleKind === "demonGodFist" && victim.downed <= 0 && victim.buried <= 0) {
          if (victim.crumple <= 0) {
              if (o.staleKind)
                  fighterPushStaleOnce(attacker, o.staleKind, state.frame);
              const crumpleDmg = o.damage * staleMult * rageMult * v1Mult;
              victim.damage = Math.min(999, victim.damage + crumpleDmg);
              attacker.dealt += crumpleDmg;
              victim.taken += crumpleDmg;
              if (victim.charId === "kazuya" && victim.rage)
                  victim.rageTaken += crumpleDmg;
              // クランプル 61F (本家)。ヒットストップ中はタイマーを減らさないため
              // 実質 30F ヒットラグ + 61F クランプル = FAF 92 (本家通り)。
              victim.crumple = 61 / 60;
              victim.vx = 0;
              victim.vy = 0;
              victim.hitstun = 0;
              victim.flashing = 0.1;
              victim.smashCharge = null;
              victim.punchCharging = false;
              victim.punchCharge = 0;
              // 魔神拳のヒットラグ 30F (本家: 攻撃側・被弾側とも 30F)。
              victim.hitlag = Math.max(victim.hitlag, 30 / 60);
              attacker.hitlag = Math.max(attacker.hitlag, 30 / 60);
              state.hitEvents.push({
                  attacker: attacker.id, victim: victim.id, damage: Math.round(crumpleDmg), x: o.x, y: o.y,
                  kb: 0, heavy: true, electric: true, effect: "electric",
              });
              return;
          }
          // 既にクランプル中: クランプルを解除し、通常攻撃として水平に吹っ飛ばす。
          // (このまま通常経路へ落ちる。ヒットラグは電気の通常値 ~19F。)
          victim.crumple = 0;
          o.angleDeg = 0;
      }
      const char = (0, fighterGetCharacter)(victim.charId);
      const weightScale = Math.sqrt(100 / Math.max(50, char.weight));
      // 技の陳腐化 (本家 §8): 同じワザの繰り返しでダメージ・KB が下がる。
      // キューはヒット直前の状態で計算し、このヒットを記録する (staleMult は上で計算済み)。
      if (o.staleKind)
          fighterPushStaleOnce(attacker, o.staleKind, state.frame);
      // 埋まっている相手へのダメージ倍率は本家にない (旧 1.2 倍は出典なしのため削除。
      // SmashWiki の Buried ページに該当の記述なし。埋まり中の KB は蓄積される)。
      // タマゴ化された相手 (NEW_CHARS N7): タマゴ内の被ダメージは 0.66 倍。
      const eggMult = victim.swallowed?.egg ? 0.66 : 1;
      const dmg = o.damage * staleMult * rageMult * eggMult;
      // 1v1 ダメージ倍率 (本家 §1-1): 表示%・dealt/taken は ×1.2、KB 入力は倍率なし。
      // KB は「加算前の蓄積% + 素の dmg」で計算する (本家: 倍率適用前のダメージで
      // 計算するため撃墜%は変わらない。多段技の最終段だけ実質早く撃墜する)。
      const dealtDmg = dmg * v1Mult;
      const damageBefore = victim.damage;
      victim.damage = Math.min(999, damageBefore + dealtDmg);
      attacker.dealt += dealtDmg;
      victim.taken += dealtDmg;
      // カズヤの怒り (本家 §14-9): 怒り中に受けたダメージは怒りの終了条件に加算する。
      if (victim.charId === "kazuya" && victim.rage)
          victim.rageTaken += dealtDmg;
      // サムスのチャージショット (NEW_CHARS N10): チャージ中に被弾すると
      // 溜めたチャージはすべて失われる。ためていない保持中のチャージは残る
      // (仕様書 §2.1)。マルスのシールドブレイカーはためが止まるだけで量は残る。
      if (victim.samusCharging) {
          victim.samusCharging = false;
          victim.samusCharge = 0;
      }
      // リンクの弓矢のため (C-L3): 被弾でため量が消える (サムスのチャージショットと同型)。
      if (victim.linkBowCharging) {
          victim.linkBowCharging = false;
          victim.linkBowCharge = 0;
      }
      // マリオの F.L.U.D.D. (C-MA1): ため中に被弾すると溜めたチャージはすべて失われる
      // (サムスのチャージショットと同型)。
      if (victim.fluddCharging) {
          victim.fluddCharging = false;
          victim.fluddCharge = 0;
      }
      if (victim.shieldBreakerCharging)
          victim.shieldBreakerCharging = false;
      // 怒り (本家と同じ): 蓄積 35% から発生し、150% で最大 1.1 倍 (1 + (p-35)/115×0.1)。
      // ノックバックにのみ乗算。S-RG1: 旧式は 50% 開始だった (誤り)。
      const rage = 1 + Math.min(0.1, Math.max(0, (attacker.damage - 35) / 115) * 0.1);
      // しゃがみキャンセル (S-CC1): しゃがみ中に被弾するとふっとび 0.85 倍 (本家と同じ)。
      // ヒットラグ 0.67 倍は fighterHitlagSeconds の crouch 引数で既に処理されている。
      // KB 入力は倍率なしの加算後% (1v1 倍率: 撃墜%は変わらない)。
      const kbDamage = Math.min(999, damageBefore + dmg);
      // KB には陳腐化の 30% しか乗らない (S-D9)。ダメージ倍率 (staleMult) ではなく
      // KB 倍率 (staleKb = 0.7 + 0.3×s) を使う。新鮮な初撃は KB 1.015 倍。
      let kb = (o.baseKb + kbDamage * o.growthKb) * weightScale * rage * staleKb * (o.crouch ? 0.85 : 1);
      // 固定ふっとび (S-RF1。本家: レイジ・陳腐化・しゃがみ軽減・蓄積%は乗らない。
      // 体重係数だけが掛かる。Dragdown の値は本家 KB 単位のため ×5.4 でエンジン換算)。
      if (o.fixedKb != null) {
          kb = o.fixedKb * 5.4 * weightScale;
      }
      // ダメージだけ受け、ふっとび・ヒットストゥン・タンブルなし (N4/N7)。
      // ヒットラグとヒットイベントだけ出す。
      const absorbHit = () => {
          const hitlag = fighterHitlagSeconds(dmg, !!o.electric, false, o.hitlagMult ?? 1, !!o.crouch);
          victim.hitlag = Math.max(victim.hitlag, hitlag);
          // デビルフィスト (S-M10): 攻撃側だけヒットラグを受けない。
          attacker.hitlag = Math.max(attacker.hitlag, o.noAttackerHitlag ? 0 : hitlag);
          if (hitlag > 0) {
              victim.hitShake = Math.max(victim.hitShake, Math.min(1.5, 0.75 + dmg * 0.02));
              attacker.hitShake = Math.max(attacker.hitShake, 0.35);
          }
          state.hitEvents.push({
              attacker: attacker.id, victim: victim.id, damage: Math.round(dealtDmg), x: o.x, y: o.y,
              kb: 0, heavy: o.heavy, electric: !!o.electric,
              effect: o.effect,
          });
      };
      // タマゴ化された相手 (NEW_CHARS N7): ふっとび・ヒットストゥン・タンブルなし。
      // 被弾でタマゴの残り時間が (dmg×2)/60 秒短くなる。
      if (victim.swallowed?.egg) {
          if (victim.swallowed.eggT != null) {
              victim.swallowed.eggT = Math.max(0, victim.swallowed.eggT - (dealtDmg * 2) / 60);
          }
          absorbHit();
          return;
      }
      // ヨッシーの二段ジャンプアーマー (NEW_CHARS N4): 減算式プール 120 Smash KB
      // (= 648 engine KB)。被弾ごとに kb を引く。残り 0 以下なら全くひるまない。
      // 枠を超えた分だけふっとぶ (ただし最低 60 Smash KB ≒ 324 engine KB)。
      // 仕様書には「最低 60F のヒットスタン」とも書かれており食い違うため、
      // ここでは「最低 60KB 相当のふっとび」を採用した。近似値（未確認）。
      if (victim.djArmorT > 0 && victim.djArmor > 0) {
          victim.djArmor -= kb;
          if (victim.djArmor >= 0) {
              absorbHit();
              return;
          }
          kb = Math.max(-victim.djArmor, 324);
          victim.djArmor = 0;
          victim.djArmorT = 0;
      }
      // クッパのタフガイ・パッシブ (C-B1。本家: 常時発動のノックバック基準アーマー
      // 19KB。19KB 以下のふっとびではひるまない。技中のダメージ基準アーマーとは
      // 別物で、技中は二重になる (技中アーマーの判定は上で済んでいる)。
      // つかみは fighterApplyHit を通らないため防げない。しゃがみ中は kb に 0.85倍が
      // 既に掛かっているため実質の閾値が上がる (本家通り)。19×5.4≒103 engine KB)。
      // ダメージは上ですでに入っているため、ここではヒットイベントだけ出して返す。
      if (victim.charId === "bowser" && kb <= 19 * 5.4) {
          state.hitEvents.push({
              attacker: attacker.id, victim: victim.id, damage: Math.round(dealtDmg), x: o.x, y: o.y,
              kb: 0, heavy: false, electric: !!o.electric,
              effect: o.effect,
          });
          return;
      }
      // カズヤのタフボディ (K-NEW-1。本家: 常時発動のノックバック基準アーマー
      // 14KB。14KB 以下のふっとびではひるまない。クッパのタフガイと同じ仕組みで、
      // 閾値だけ 19→14。投げは fighterApplyHit を通らないため防げない。しゃがみ中は kb に
      // 0.85倍が既に掛かっているため実質の閾値が上がる (本家通り)。14×5.4≒76 engine KB)。
      // ダメージは上ですでに入っているため、ここではヒットイベントだけ出して返す。
      if (victim.charId === "kazuya" && kb <= 14 * 5.4) {
          state.hitEvents.push({
              attacker: attacker.id, victim: victim.id, damage: Math.round(dealtDmg), x: o.x, y: o.y,
              kb: 0, heavy: false, electric: !!o.electric,
              effect: o.effect,
          });
          return;
      }
      // 水平ふっとびの記録 (196Y。下の地上滑走判定で使う。桜井角度 361° は低 KB で
      // 0° に解決されるため、ここで解決後の角度を見る)。既定は false (メテオ・
      // 既定ふっとび・セミスパイクは浮かせる従来通り)。
      let flatGroundLaunch = false;
      if (o.spike) {
          if (victim.grounded) {
              // メテオの地上バウンド (本家 §2): 地上の相手は真下へは吹っ飛ばず、
              // その場で上へ跳ね返る。メテオ叩きつけにはならない。
              // §4: 地上に立っている相手へのメテオは受け身不可 (SmashWiki)。
              // バウンド後の着地も受け身できないよう groundMeteor を立てる。
              victim.vx = o.dir * kb * 0.15;
              victim.vy = -Math.max(120, kb * 0.45);
              victim.meteorSlam = false;
              victim.groundMeteor = true;
          }
          else {
              // メテオ: 横への吹っ飛びは小さく、真下へ強く叩き落とす (本家の下空中攻撃と同じ)。
              // 地面への叩きつけは受け身できない (本家 §5)。
              victim.vx = o.dir * kb * 0.25;
              victim.vy = Math.max(380, kb * 0.9);
              victim.meteorSlam = true;
              victim.groundMeteor = false;
          }
      }
      else {
          // 吹っ飛び速度は本家並みに大きく取る。横 0.7 では中央からのスマッシュが
          // 200% でも撃墜せず着地して止まってしまった (2026-11-14 測定: 中央横スマ
          // 無溜めで撃墜 200%、後ろ投げは 300% でも撃墜せず)。本家では中央横スマは
          // 100% 前後から撃墜圏内・150% でほぼ確実のため横 0.9 に戻す (旧調整でも
          // 0.9 で中央横スマ 112% 撃墜と確認済み)。60〜90% では弧が短く台上に着地
          // するため復帰は十分可能で、低%即死はしない。縦は vyMult で別途調整する。
          // DI はここでは掛けない (本家 §9: ヒットストップの最終フレームのスティックで
          // 決まるため、ヒットラグ明けに fighterApplyDi で回す)。旧仕様の即時 DI
          // (diX×150 / 上+120 / 下-80) は削除した。
          // 上方向に吹っ飛ばすワザ (vyMult > 1) は横へのふっとびを 0.8 倍に抑える。
          // 抑えないと上スマッシュが 61° の斜め打ち上げになり、横へ流れて 80% でも
          // 崖外へ出て撃墜してしまう (本家は上スマ ~85° で真上に上がる)。逆に
          // 1/√vyMult (0.63 倍) では横へ全く流れず上スマが 160% でも撃墜しなくなる
          // ため、0.8 倍が中庸 (角度 ~66°、中央撃墜は 120〜140% 前後)。
          // vyMult ≤ 1 の横・下ワザはそのまま。メテオ (spike) は別経路のため影響なし。
          const vxScale = (o.vyMult ?? 1) > 1 ? 0.8 : 1;
          if (o.angleDeg != null) {
              // 吹っ飛び角度の上書き (C-M10/C-M11)。361° は桜井角度 (本家 SmashWiki):
              // 地上の相手は KB<60 → 0°、60-88 → 0°→38° へ線形 (38×(KB-60)/28)、
              // KB≧88 → 38°。空中の相手は 38°。旧は地上常に 0°・空中常に 35° で、
              // KB 依存のランプがなかったため、横強が 0° のまま滑走して撃墜が遅れた
              // (マリオ横強の中央撃墜 ~240% の主因。摩擦は本家にもあるため触らない)。
              // kbReal はエンジン KB を本家 KB に戻した値 (÷5.4)。
              let ang = o.angleDeg;
              if (ang === 361) {
                  const kbReal = kb / 5.4;
                  if (victim.grounded) {
                      ang = kbReal < 60 ? 0 : kbReal >= 88 ? 38 : (38 * (kbReal - 60)) / 28;
                  }
                  else {
                      ang = 38;
                  }
              }
              // 角度 0° の技は KB≧120 で 32° になる (本家 桜井角度の規則)。
              if (ang === 0 && kb / 5.4 >= 120)
                  ang = 32;
              // 水平ふっとびの記録 (196Y。下の地上滑走判定で使う)。
              flatGroundLaunch = ang === 0;
              const rad = (ang * Math.PI) / 180;
              const vx0 = kb * 0.9 * vxScale;
              const vy0 = Math.max(60, kb * 0.6 * (o.vyMult ?? 1));
              const speed = Math.hypot(vx0, vy0);
              victim.vx = o.dir * speed * Math.cos(rad);
              victim.vy = -speed * Math.sin(rad) - o.lift * 0.5;
          }
          else if (o.semiSpike) {
              // セミスパイク (NEW_CHARS N1): 15° の低い角度で飛ぶ。横は通常通り、
              // 縦は tan(15°)=0.27 相当に抑える (ファルコンのニー・下強)。
              victim.vx = o.dir * kb * 0.9 * vxScale;
              victim.vy = -Math.max(30, kb * 0.24) - o.lift * 0.25;
          }
          else {
              victim.vx = o.dir * kb * 0.9 * vxScale;
              victim.vy = -Math.max(60, kb * 0.6 * (o.vyMult ?? 1)) - o.lift * 0.5;
          }
      }
      if (!o.spike) {
          victim.meteorSlam = false;
          victim.groundMeteor = false;
      }
      if (o.carry) {
          // 運び (本家 B-1: マリオのスーパージャンプパンチ)。多段ヒットの小ダメージは
          // ふっとびを完全固定にし、相手の蓄積%によらず同じように上に運ぶ。
          // 弱い%依存だけ残す (高%ほどほんの少しだけ速く上がる) が、相手が攻撃者より
          // 速く上がることはない (0.95〜1.00 倍) ため判定からすっぽ抜けない。
          // 横は攻撃者の中心へ吸着させ、縦は攻撃者の上昇速度に合わせる。
          const pct = 0.95 + Math.min(0.05, victim.damage * 0.00025);
          const acx = attacker.x + attacker.w / 2;
          const vcx = victim.x + victim.w / 2;
          victim.vx = Math.max(-140, Math.min(140, (acx - vcx) * 4));
          victim.vy = attacker.vy * pct;
      }
      // タンブル (本家 §1): 発射速度が 380px/s を超えるとタンブル状態になる。
      // 閾値は UI のタンブル描画 (空中 + ヒットストゥン + 速度 > 380) と同じ値。
      // 床バウンド判定用に、タンブル開始時の vy (下方向の打ち出し速度) を記録する。
      const launchSpeed = Math.hypot(victim.vx, victim.vy);
      // S-D1b・T-1: タンブル開始時のふっとばし速度を記録する。ヒットストゥン
      // キャンセルと受け身不能の判定は、この速度が減衰した現在値 (fighterLaunchSpeedNow) で行う。
      if (o.carry) {
          victim.tumble = false;
          victim.tumbleT = 0;
          victim.launchVy = 0;
          victim.launchSpeed = 0;
      }
      else if (launchSpeed > 380) {
          victim.tumble = true;
          victim.tumbleT = 0;
          victim.launchVy = victim.vy;
          victim.launchSpeed = launchSpeed;
      }
      else {
          victim.tumble = false;
          victim.tumbleT = 0;
          victim.launchVy = 0;
          victim.launchSpeed = 0;
      }
      // 埋めからの吹っ飛び出し (本家): KB 90 以上のヒットで埋めが解けてそのまま
      // 吹っ飛ぶ。KB 90 未満のヒットは KB が蓄積され (storedKb)、抜けた瞬間に
      // 適用される。蓄積は最後のヒットで上書きされる。発射はせず埋まったまま。
      if (victim.buried > 0) {
          const kbReal = kb / 5.4;
          if (kbReal >= 90) {
              victim.buried = 0;
              victim.storedKb = null;
          }
          else {
              victim.storedKb = {
                  vx: victim.vx, vy: victim.vy,
                  hitstun: Math.max(4 / 60, Math.min(1.5, fighterHitstunSeconds(kb) + (o.hitstunMod ?? 0) / 60)),
                  tumble: victim.tumble, launchVy: victim.launchVy,
              };
              victim.vx = 0;
              victim.vy = 0;
              victim.tumble = false;
              victim.tumbleT = 0;
              victim.launchVy = 0;
          }
      }
      // ジャブ・ロック (本家 §5 / T-7。SmashWiki「Lock」/
      // User:DrakRoar「SSB4 and SSBU parameters」): ダウン中の相手に、ふっとばしが
      // 弱く水平に近い (35° 以内) ヒットが当たると、その場でロックされ寝たままに
      // なる (吹っ飛ばされず、ダウン解除しない)。ロックの持続は弱ロック 12F
      // (KB 7〜15 未満) / 標準ロック 38F (KB 15 以上)。KB 7 未満はロックせず
      // 普通に立ち上がる (通常ヒット扱い)。2 回ロックされると次は浮く
      // (Ultimate のロック上限は 2 回。旧 3 回は誤り)。運びヒットはロックしない。
      // KB は本家単位 (エンジン kb ÷ 5.4) で判定する。角度はワザの角度で判定する
      // (エンジンの既定ふっとばしは弧を付けるため vy に -60 の床があり、速度
      // ベクトルでは弱いヒットほど角度が急に見えるため)。
      const wasDowned = victim.downed > 0;
      const kbReal = kb / 5.4;
      let lockAngleDeg;
      if (o.angleDeg != null)
          lockAngleDeg = o.angleDeg === 361 ? (victim.grounded ? 0 : 35) : o.angleDeg;
      else if (o.semiSpike)
          lockAngleDeg = 15;
      else if (o.spike)
          lockAngleDeg = 270;
      else
          lockAngleDeg = 0;
      const lockFlat = lockAngleDeg <= 35 || lockAngleDeg >= 325 || (lockAngleDeg >= 145 && lockAngleDeg <= 215);
      const jabLock = wasDowned && !victim.tumble && !o.carry && lockFlat && kbReal >= 7 && (victim.jabLocks ?? 0) < 2;
      if (jabLock) {
          victim.jabLocks = (victim.jabLocks ?? 0) + 1;
          // ジャブ・ロックでダウンをリセットする。時間はキャラ別 (S-DW1)。
          victim.downed = ((0, fighterGetCharacter)(victim.charId).downTimeF ?? 220) / 60;
          // ロック中は起き上がりオプションを選べない (弱 12F / 標準 38F)。
          victim.downedLockT = (kbReal >= 15 ? 38 : 12) / 60;
          victim.vx = 0;
          victim.vy = 0;
          victim.grounded = true;
          victim.groundPlatform = -1;
      }
      else if (victim.grounded && flatGroundLaunch && !victim.tumble && !wasDowned) {
          // 水平ふっとびの地上滑走 (本家。196Y): 桜井角度 361° (低 KB で 0°) や
          // 0° の技が地上の相手に当たっても、相手は浮かずにその場で滑る (本家では
          // 地上ヒットストゥンのまま滑走する)。旧は被弾で無条件に grounded=false に
          // し、約 8F 空中に浮いて空気抵抗 (380) で滑ったため、弱1・弱2 で ~38px も
          // 滑り弱3 が届かなかった。地上摩擦 (2400) なら ~11px/段で弱3 が繋がる。
          // vy の lift 由来の小さな上向き成分は消す (地上滑走のため)。
          // タンブルする強さ (launchSpeed > 380) や 38° へのランプ時はここに来ない。
          // ダウン中の相手は対象外 (ジャブ・ロックの上限 2 回を超えた 3 回目は
          // 打ち上げが正しい。滑走が発火するとダウン解除だけで浮かず §46I が壊れる)。
          victim.vy = 0;
          victim.downed = 0;
          victim.jabLocks = 0;
          victim.crumple = 0;
      }
      else {
          victim.grounded = false;
          victim.groundPlatform = -1;
          // 吹っ飛ばされたらダウン・起き上がり攻撃は解除される。
          victim.downed = 0;
          victim.jabLocks = 0;
          // クランプルも解除される (本家: クランプル中の相手への通常ヒットは吹っ飛ばす)。
          victim.crumple = 0;
      }
      victim.getupAttackT = 0;
      victim.fastFall = false;
      // ヒットストゥン (本家式: 0.4 × KB − 1F)。被弾で崖つかみ回数もリセット (本家と同じ)。
      // ジャブ・ロック中はヒットストゥンを付けない (寝たまま起き上がりを選べる)。
      // 技別補正 (S-HM1): hitstunMod (フレーム) を加算し、[4F, 90F] にクランプする。
      // 埋まったまま (KB 蓄積) の場合はヒットストゥンなし (抜けた瞬間に蓄積 KB と共に適用)。
      // KB 90 以上で埋めが解けた場合は buried が 0 になっているため通常通り。
      victim.hitstun = victim.buried > 0 ? 0 : jabLock ? 0 : Math.max(4 / 60, Math.min(1.5, fighterHitstunSeconds(kb) + (o.hitstunMod ?? 0) / 60));
      victim.ledgeGrabs = 0;
      victim.ledgeRegrabs = 0;
      victim.ledgeGrabbed = false;
      // 被弾後の崖つかみ不可 (仕様編 S-B1: SmashWiki「Edge」。被弾すると 55F の間、
      // 崖をつかめない。崖上がり等の 0.6 秒より長いため Math.max で上書きする)。
      victim.ledgeCooldown = Math.max(victim.ledgeCooldown, 30 / 60); // L-2: 被弾後の崖つかみ不可は 30F (本家 damage_cliff_no_catch_frame。旧 55F はスマブラ4の値)
      victim.pendingAerial = null;
      victim.jumpSquat = 0;
      victim.grabStartup = 0;
      if (!o.noInterrupt) {
          victim.attack = null;
          // 被弾で上B後の行動不能も解除される (本家と同じ。ヒットストゥン後は
          // 行動できるが、上Bは消費済みのまま)。
          victim.helpless = false;
          victim.smashCharge = null;
          victim.punchCharging = false;
          // ためパンチのためは被弾で完全消失 (本家。旧: ため量が残り再開できた)。
          victim.punchCharge = 0;
          // コマンドつかみ (本家 §14-4): 掴み手が吹っ飛ばされたら相手を解放する。
          if (victim.commandGrab)
              fighterReleaseCommandGrab(state, victim);
          // 通常つかみ・担ぎ (本家 §14-4 / P1): 担ぎ手 (DK) が吹っ飛ばされたら
          // 相手を落とす。grabbing を消すと次ティックのつかまれブロックが
          // grabbedBy を消して解放する (その場に残る)。cargo /
          // throwAnim も消す (投げモーション中の被弾は投げを中断する)。
          // 担ぎ投げ中の KB アーマー (cargoArmorT) で吸収されたヒットはここに来ない。
          // 本家「Grab release」: 掴み手がふっとびに入ると掴まれている相手は追加で 3% 受ける。
          if (victim.grabbing != null) {
              const held = state.fighters.find((o) => o.id === victim.grabbing);
              if (held) {
                  const relDmg = 3 * fighterV1DamageMult(state);
                  held.damage = Math.min(999, held.damage + relDmg);
                  held.taken += relDmg;
              }
              victim.grabbing = null;
              victim.cargo = false;
              victim.throwAnim = null;
          }
      }
      victim.jumpsLeft = Math.max(victim.jumpsLeft, 1);
      victim.lastHitBy = attacker.id;
      victim.flashing = 0.1;
      // ヒットラグ (本家式)。攻撃側と被弾側で同じフレーム数だけ凍結する。
      // 電気属性は 1.5 倍 (fighterHitlagSeconds 内で計算済み。本家 B-2)。
      // カービィのストーンは上限の後に ×1.2 (最大 36F。本家 §1)。
      let hitlag = fighterHitlagSeconds(dmg, !!o.electric, false, o.hitlagMult ?? 1, !!o.crouch);
      if (o.staleKind === "downB" && attacker.charId === "kirby")
          hitlag = Math.min(36 / 60, hitlag * 1.2);
      victim.hitlag = Math.max(victim.hitlag, hitlag);
      // デビルフィスト (S-M10): 攻撃側だけヒットラグを受けない (被弾側は通常通り)。
      attacker.hitlag = Math.max(attacker.hitlag, o.noAttackerHitlag ? 0 : hitlag);
      // DI / SDI の予約 (本家 §9): タンブルする吹っ飛ばしのみ、ヒットストップの
      // 最終フレームで DI を読む。運び・弱いふっとばし・ヒットラグ 0 の技には効かない。
      victim.diPending = victim.tumble && hitlag > 0;
      victim.sdiTick = 0;
      victim.sdiDir = -1;
      victim.sdiReadyAt = 0;
      // EWGF (本家 §14-9): このヒットストップでは SDI できない。
      victim.sdiBlocked = !!o.noSdi;
      // ASDI の予約 (S-ASDI): 電気属性の技 (effect が electric の場合も含む) で
      // ヒットラグがあるとき、ヒットラグ明けに自動シフトが待つ。麻痺・クランプル・
      // オートシフト効果のフラグは xcord には無いため、現状は電気のみが対象。
      // EWGF は電気だが sdiBlocked (noSdi) なので fighterApplyAsdi 側で弾かれる。
      victim.asdiPending = hitlag > 0 && (!!o.electric || o.effect === "electric");
      // SDI 逓増 (S-SDI2): ヒットラグのある被弾で連続ヒット数を 1 増やす。
      if (hitlag > 0)
          victim.sdiHitCount++;
      // 天井 SDI (S-SDI3): 新しい被弾で 1 回分を回復する (1 回の衝突につき 1 回)。
      victim.ceilingSdiUsed = false;
      // バルーンふっとばし (本家 §9): ヒットストゥン 32F 超のふっとばしは初速が上がり、
      // ヒットストゥンに比例した時間だけ急減速する (速く飛んで急に止まる)。
      // 速度倍率は圧縮前のヒットストゥン (線形 KB) で決める (速度側は従来通り。
      // 今回の変更はヒットストゥン側の頭打ちだけ)。運びには適用しない。
      // 減速は physics 側で boost² 倍にするため、飛ぶ距離はほぼ同じで撃墜%が変わらない。
      const rawFrames = 0.4 * (kb / 5.4) - 1;
      if (!o.carry && rawFrames > 32) {
          const boost = 1 + Math.min(0.6, (rawFrames - 32) * 0.01);
          victim.vx *= boost;
          victim.vy *= boost;
          // 減速期間も圧縮前のヒットストゥンで決める (頭打ちした値で決めると減速が
          // 短くなって飛距離が伸び、撃墜%が下がってしまう)。
          victim.balloonT = (rawFrames / 60) * 0.5;
          victim.balloonBoost = boost;
      }
      else {
          victim.balloonT = 0;
          victim.balloonBoost = 1;
      }
      // --- カメラ本家化 (CAMERA §33 / C5・C9・C11・C12、§37 で予測を物理化) ---
      // 撃墜予測: DI を考慮せず (本家の Finish Zoom と同じ)、ふっとびの初速と角度だけで
      // ブラスト到達を予測する。旧仕様は「重力のみ・空気摩擦なし・床なし」の保守的予測で、
      // 0% の横スマッシュでも 1.5 秒以内にブラスト到達と出て KO ズームが誤発火し、
      // 助かるヒットでもカメラがブラストへ寄って戻る「行って戻る」が起きていた。
      // 新仕様は実際の物理を再現する (空気摩擦 380・バルーン減速・重力・落下上限・
      // 足場への着地でふっとび終了)。弱いヒットは届かず、強いヒットだけが届く。
      // さらに撃墜確度ゲート: ブラスト到達がヒットストゥン終了前 (被害者が行動不能の間)
      // か、復帰手段がもう無い場合のみズームを立てる。助かるヒットではズームを出さない。
      // (撃墜そのものが起きた場合は KO 時に別途 koZoom が立つため、演出は残る)。
      // 除外: 決着済み・サドンデス中 (全員 1 ストックのため毎回「勝利確定」になってしまう)・
      // タイム制の残り 5 秒 (本家: ファイナルカウントダウン中は Special/Finish Zoom 無効)。
      if (!state.over && state.finishing <= 0 && !state.suddenDeath && victim.stocks > 0
          && !(state.timeLimit > 0 && state.timeLimit - state.fightTime < 5)) {
          const st = fighterGetStage(state.stageId);
          const bs = state.blastScale;
          const bcx = st.width / 2, bcy = st.height / 2;
          const bl = bcx + (st.blast.left - bcx) * bs;
          const br = bcx + (st.blast.right - bcx) * bs;
          const bt = bcy + (st.blast.top - bcy) * bs;
          const bb = bcy + (st.blast.bottom - bcy) * bs;
          const vchar = char;
          const grav = FIGHTER_GRAVITY * vchar.gravity;
          const maxFall = FIGHTER_MAX_FALL * vchar.fallSpeed;
          let px = victim.x + victim.w / 2, py = victim.y + victim.h / 2;
          let pvx = victim.vx, pvy = victim.vy;
          let bt2 = victim.balloonT;
          const boost = victim.balloonBoost;
          const hh = victim.h / 2;
          const plats = state.platforms;
          let crossed = false;
          let crossTicks = 0;
          for (let i = 0; i < 180; i++) {
              // 重力 (落下上限付き。物理側と同じ式)。
              // ヒットストゥン中 (DamageFly) は吹っ飛び速度を落下上限で頭打ちにしない
              // (物理側と同じ。メテオの高速落下を正しく予測するため)。
              if (victim.hitstun > 0 && victim.tumble)
                  pvy = pvy + grav * FIGHTER_STEP;
              else
                  pvy = Math.min(maxFall, pvy + grav * FIGHTER_STEP);
              // 空気抵抗 (横。操作不能時でも毎ティックかかる。物理側と同じ 380)。
              pvx = fighterApproach(pvx, 0, FIGHTER_AIR_FRICTION * FIGHTER_STEP);
              // バルーン減速 (本家 §9: 急減速の間は減速を boost² 倍。物理側と同じ)。
              if (bt2 > 0) {
                  const ex = boost * boost - 1;
                  pvx = fighterApproach(pvx, 0, FIGHTER_AIR_FRICTION * ex * FIGHTER_STEP);
                  if (pvy < 0)
                      pvy = fighterApproach(pvy, 0, grav * ex * FIGHTER_STEP);
                  bt2 -= FIGHTER_STEP;
              }
              const prevFeet = py + hh;
              px += pvx * FIGHTER_STEP;
              py += pvy * FIGHTER_STEP;
              // 着地: 落下中に足場の上面を横切れば着地 (ふっとびは終わり・撃墜ではない)。
              // 床がないと落下し続けて下ブラスト到達と誤判定してしまう。
              if (pvy > 0) {
                  let landed = false;
                  for (const pl of plats) {
                      if (prevFeet <= pl.y + 1 && py + hh >= pl.y && px >= pl.x && px <= pl.x + pl.w) {
                          landed = true;
                          break;
                      }
                  }
                  if (landed)
                      break;
              }
              if (px < bl || px > br || py > bb || py < bt) {
                  crossed = true;
                  crossTicks = i + 1;
                  break;
              }
          }
          if (crossed) {
              // 撃墜確度ゲート: ブラスト到達がヒットストゥン終了前 (0.1 秒の猶予付き) の
              // 場合のみズームを立てる。ヒットストゥン中は被害者は行動不能のため、到達前に
              // 動けない = 撃墜確定とみなせる。到達がヒットストゥン後なら、DI・ジャンプ・
              // 上Bで助かる可能性があるためズームを出さない。
              // 実測 (2026-11-15 プローブ): 150% 横スマッシュは到達 0.73 秒・ヒットストゥン 0.80 秒で
              // 通る。0%・50%・95% 横スマッシュは物理予測で到達せず、100% は到達 1.24 秒で
              // ヒットストゥン 0.71 秒を超えるため通らない (助かる可能性が高い)。
              const crossTime = crossTicks * FIGHTER_STEP;
              // 「復帰手段なし」による別条件は設けない。被弾でジャンプが復活する
              // (victim.jumpsLeft = max(…,1)。本家の被弾ジャンプ復活) ため、ヒット直後に
              // 復帰手段ゼロであることはこのエンジンでは起きない。ヒットストゥンの
              // ゲートが実質その判定を兼ねる。
              if (crossTime <= victim.hitstun + 0.1) {
                  // 中心は「予測される撃墜点と今の位置の中間」(画面内に収まりやすい。C5)。
                  const cxp = (victim.x + victim.w / 2 + px) / 2;
                  const cyp = (victim.y + victim.h / 2 + py) / 2;
                  if (victim.stocks === 1) {
                      // 勝利確定 KO: フィニッシュズーム (赤)。スローは UI 側 (slowmoRef) で出す
                      // (エンジンの slowmoT は決着 KO 時のみ。ヒット時に立てると fix-check の
                      // ヒットラグ計測が凍結する)。koZoom との多重掛けを防ぐため koZoom は消す。
                      state.finishZoom = { x: cxp, y: cyp, t: 0.5 };
                      state.koZoom = null;
                  }
                  else if (!state.koZoom) {
                      // 早期 KO ズーム: 撃墜確定「後」ではなく当たった瞬間から寄せる (C5)。
                      // t0 を持たせて UI が立ち上がりをイージングできるようにする。
                      state.koZoom = { x: cxp, y: cyp, t: 1.2, t0: 1.2 };
                  }
              }
          }
      }
      // ヒットズーム (C11): 重い一撃の瞬間の小ズーム (UI が ×1.05・0.15 秒で合成)。
      if (o.heavy || kb > 500)
          state.hitZoom = { t: 0.15 };
      // シェイクのパターン (C12): ノックバック量で大・中・小を決める (桜井式)。
      state.shakeKind = kb > 700 ? "large" : kb > 400 ? "medium" : "small";
      // 被弾でフットストゥールの連続回数をリセット (踏む側が殴られたら連鎖は切れる)。
      victim.footstools = 0;
      // ヒットストップの揺れ (本家 B-2): 受ける側を大きく・与える側を小さく。
      // 受ける側はダメージで揺れが大きくなる (~1.0 前後)、与える側は ~0.35。
      if (hitlag > 0) {
          victim.hitShake = Math.max(victim.hitShake, Math.min(1.5, 0.75 + dmg * 0.02));
          attacker.hitShake = Math.max(attacker.hitShake, 0.35);
      }
      state.hitEvents.push({
          attacker: attacker.id, victim: victim.id, damage: Math.round(dealtDmg), x: o.x, y: o.y,
          kb: Math.round(kb), heavy: o.heavy,
          electric: !!o.electric,
          effect: o.effect,
      });
      state.shake = Math.min(1, state.shake + Math.min(0.9, kb / 700));
  }
  /** 飛び道具の数制限 (本家 §7)。マリオのファイアボールは画面に最大 2 つまで。
      他の飛び道具は本家に数の指定がないため制限しない。 */
  const FIGHTER_PROJECTILE_CAPS = { fireball: 2, boomerang: 1, cannonball: 1 };
  function fighterSpawnProjectile(state, owner, kind, spec) {
      const cap = FIGHTER_PROJECTILE_CAPS[kind];
      if (cap != null) {
          const n = state.projectiles.filter((p) => p.owner === owner.id && p.kind === kind).length;
          if (n >= cap)
              return;
      }
      const cx = owner.x + owner.w / 2;
      const cy = owner.y + owner.h * 0.42;
      state.projectiles.push({
          id: state.projId++, owner: owner.id, kind,
          x: cx, y: cy, vx: spec.vx, vy: spec.vy ?? 0,
          damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
          radius: spec.radius, life: spec.life ?? 2.2, gravity: spec.gravity ?? 0,
          fuse: spec.fuse, blastRadius: spec.blastRadius, smashThrow: spec.smashThrow, hitsOwner: spec.hitsOwner, electric: spec.electric ?? false, effect: spec.effect, reflectable: true,
          direct: spec.direct,
          flinchless: spec.flinchless,
          crownOwner: spec.crownOwner,
          staleKind: spec.staleKind,
          shieldBonus: spec.shieldBonus,
          homeT: spec.homeT,
          // ファイアボールの距離減衰用に発生位置を記録する (C-MA2)。
          spawnX: cx,
          hitlagMult: spec.hitlagMult,
          angleDeg: spec.angleDeg,
          shieldstunMult: spec.shieldstunMult,
          reshoot: spec.reshoot,
          pierce: spec.pierce,
      });
  }
  function fighterExplodeBomb(state, p) {
      const owner = state.fighters.find((o) => o.id === p.owner);
      if (!owner)
          return;
      // 爆風半径 (C-L2: リンクのリモートボムは本家約 82px。未指定 = 110)。
      const blastR = p.blastRadius ?? 110;
      for (const f of state.fighters) {
          // リモートボムは持ち主にも当たる (C-L2。本家: 自爆復帰可)。サムスのボムは
          // hitsOwner が無いため従来通り持ち主を避ける。
          if ((!p.hitsOwner && f.id === p.owner) || f.respawn > 0 || f.invuln > 0 || f.stocks <= 0 || f.ledge)
              continue;
          const dx = f.x + f.w / 2 - p.x;
          // 爆風の判定は円 vs 判定ボックス。中心間距離だと爆風半径 110px に体の半幅が
          // 届かず、届くはずの端が当たらなかった。
          if (fighterCircleHitsBox(p.x, p.y, blastR, f)) {
              fighterApplyHit(state, owner, f, {
                  damage: p.damage, baseKb: p.baseKb, growthKb: p.growthKb, lift: p.lift,
                  dir: dx >= 0 ? 1 : -1, x: p.x, y: p.y, heavy: true, staleKind: p.staleKind,
                  fromProjectile: true, effect: p.effect,
              });
          }
      }
      // サムスのボムジャンプ (NEW_CHARS N12): ボムが爆発したとき、爆風から
      // 約 140px 以内にいるサムスは上に弾かれて (vy -520) 復帰に使える。
      // 上昇量は仕様書に数値がないため近似値（未確認）。
      if (owner.charId === "samus") {
          const odx = owner.x + owner.w / 2 - p.x;
          const ody = owner.y + owner.h / 2 - p.y;
          if (Math.hypot(odx, ody) < 140) {
              owner.vy = -520;
              owner.grounded = false;
              owner.groundPlatform = -1;
          }
      }
      state.shake = Math.min(1, state.shake + 0.4);
      state.shakeKind = "medium"; // ボムの爆発
  }
  /** ヨッシーのタマゴの爆発 (NEW_CHARS N6): 半径 40 の爆風 (6%)。持ち主には当たらない。
      寿命切れ・固い足場への接触で爆発する。相手への直接の接触は fighterUpdateProjectiles の
      汎用ヒットで処理する (同じ 6% が当たるため二重にはしない)。 */
  function fighterExplodeEgg(state, p) {
      const owner = state.fighters.find((o) => o.id === p.owner);
      if (!owner)
          return;
      for (const f of state.fighters) {
          if (f.id === p.owner || f.respawn > 0 || f.invuln > 0 || f.stocks <= 0 || f.ledge)
              continue;
          if (fighterCircleHitsBox(p.x, p.y, 40, f)) {
              const dx = f.x + f.w / 2 - p.x;
              fighterApplyHit(state, owner, f, {
                  damage: p.damage, baseKb: p.baseKb, growthKb: p.growthKb, lift: p.lift,
                  dir: dx >= 0 ? 1 : -1, x: p.x, y: p.y, heavy: false, fromProjectile: true,
                  staleKind: p.staleKind, effect: p.effect,
              });
          }
      }
  }
  /** ボブ-omb の爆発 (サドンデス)。通常のヒットパイプライン (fighterApplyHit) で
      半径内の両ファイターに大ダメージ・大ノックバックを与える。攻撃者は
      中立 (id 0) のため KO の功績は誰にも付かない。 */
  const bobOmbAttacker = { id: 0, damage: 0, dealt: 0, hitlag: 0 };
  function fighterExplodeBobOmb(state, b) {
      for (const f of state.fighters) {
          if (f.respawn > 0 || f.invuln > 0 || f.stocks <= 0 || f.ledge)
              continue;
          const dx = f.x + f.w / 2 - b.x;
          const dy = f.y + f.h / 2 - b.y;
          if (Math.abs(dx) < 220 && Math.abs(dy) < 180) {
              fighterApplyHit(state, bobOmbAttacker, f, {
                  damage: 25, baseKb: 520, growthKb: 4.0, lift: 320,
                  dir: dx >= 0 ? 1 : -1, x: b.x, y: b.y, heavy: true,
              });
          }
      }
      state.shake = 1;
      state.shakeKind = "large"; // ボブ-omb の大爆発
  }
  /** ストーン着地の衝撃波 (クッパボム 11% / ウィザードフット 8%。本家通り。
      カービィのストーンには衝撃波がないため SpecialDef.shockwave のない技は
      何もしない)。着地した瞬間に近くの相手へダメージ。攻撃処理側のチェックと
      着地処理側の両方から呼ぶ (着地ティックは攻撃が消えるため、片方だけでは
      発火しない)。 */
  function fighterFireStoneShockwave(state, f, def, kind) {
      // 着地衝撃波があるのはクッパボム 11%・ウィザードフット 8%・カービィのストーン 14%。
      // カービィのストーンは地上版も F11 で衝撃波が出る (UFD。2026-11-18 本家再現で修正)。
      // SpecialDef.shockwave がない技はここで何もしない。
      const spec = (kind === "neutralB" || kind === "sideB" || kind === "upB" || kind === "downB")
          ? fighterSpecialDefOf(f, kind)
          : null;
      const shockDmg = spec?.shockwave;
      if (shockDmg == null)
          return;
      for (const o of state.fighters) {
          if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || o.ledge)
              continue;
          const dx = o.x + o.w / 2 - (f.x + f.w / 2);
          if (Math.abs(dx) < 130 && Math.abs(o.y - f.y) < 80) {
              fighterApplyHit(state, f, o, {
                  damage: shockDmg, baseKb: def.baseKb, growthKb: def.growthKb, lift: def.lift,
                  dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: true, vyMult: def.vyMult,
                  // 衝撃波の角度は技定義から (カービィのストーンは angleDeg 0 = セミスパイク。
                  // クッパ・ガノンは angleDeg 未指定のため従来通り)。
                  angleDeg: def.angleDeg,
                  staleKind: kind,
              });
          }
      }
      state.shake = Math.min(1, state.shake + 0.4);
      state.shakeKind = "medium"; // タマゴの爆発
  }
  /** ダークダイブの〆 (ガノンドロフ)。運んだ相手だけに 9.0% の〆を出す。
      攻撃処理側の終了チェックと着地処理側の両方から呼ぶ (着地ティックは攻撃が
      消えるため、片方だけでは発火しない)。
      C-G14: 周囲 52px への 7.0% 爆発は本家にないため削除。7% は空振りアッパー
      (Uppercut 7.0%・角度 70°・F34-36) の値で、爆発として二重カウントされていた。
      空振りアッパー自体はこのエンジンには未実装 (別途対応が必要)。
      運んだ相手の合計 16.6% (多段 1.9%×4 + 〆 9.0%) は変わらない。 */
  function fighterExplodeDarkDive(state, f) {
      const d = fighterAttackDefOf(f, "upB");
      const cx = f.x + f.w / 2;
      const cy = f.y + f.h / 2;
      const carriedId = f.commandGrab?.target ?? null;
      for (const o of state.fighters) {
          if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || o.ledge)
              continue;
          // 運んだ相手だけが〆を受ける (掴んだままなので距離に関わらず当たる)。
          if (o.id !== carriedId)
              continue;
          const ocx = o.x + o.w / 2;
          const ocy = o.y + o.h / 2;
          fighterApplyHit(state, f, o, {
              // 〆は 9.0% (UFD)。Dragdown は 8.0% とする (未解決のため 9.0% を使う)。
              // 多段 1.9% ×4 と合わせると合計 16.6%。
              damage: 9, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
              dir: ocx >= cx ? 1 : -1, x: cx, y: cy, heavy: true, vyMult: d.vyMult,
              staleKind: "upB",
          });
      }
      // 運んでいた相手を解放する (掴み手の commandGrab を消す)。
      if (f.commandGrab)
          fighterReleaseCommandGrab(state, f);
      state.shake = Math.min(1, state.shake + 0.4);
      state.shakeKind = "medium"; // ダークダイブの爆発
  }
  /** 王冠が頭に戻るまでの時間 (本家 Crownerang: 地面で 12 秒、崖外に落ちても 12 秒)。 */
  const CROWN_RESPAWN_TIME = 12;
  /** 拾った王冠を投げたときのダメージ (本家 UFD: 投げアイテム 10.3%)。 */
  const CROWN_THROW_DAMAGE = 10.3;
  /** 王冠を落とし物として置く (投げた王冠が寿命・着地・被弾で落ちたとき)。
      armT は拾えるようになるまでの猶予 (秒)。被弾で落とした場合は落とした本人が
      その場で拾い直さないよう 0.6 秒つける。 */
  function fighterSpawnCrownItem(state, ownerId, x, y, vx, vy, armT = 0) {
      state.crownItems.push({ x, y, vx, vy, ownerId, life: CROWN_RESPAWN_TIME, grounded: false, armT });
      const owner = state.fighters.find((f) => f.id === ownerId);
      if (owner && owner.charId === "krool")
          owner.crown = "away";
  }
  /** 持っていた王冠を落とす (被弾・撃墜時)。少し弾き飛ばし、0.6 秒は拾えない。 */
  function fighterDropHeldCrown(state, f) {
      if (f.heldCrownOf == null)
          return;
      fighterSpawnCrownItem(state, f.heldCrownOf, f.x + f.w / 2, f.y, f.facing * 200, -380, 0.6);
      f.heldCrownOf = null;
  }
  /** 拾った王冠を投げる (本家: 投げアイテム 10.3%。投げた王冠はブーメランとして
      飛ぶが、戻るのは元のクルールに投げたときだけ。他人が投げた王冠は普通の
      アイテムとしてまっすぐ飛び、落ちる)。 */
  function fighterThrowHeldCrown(state, f) {
      if (f.heldCrownOf == null)
          return;
      const ownerId = f.heldCrownOf;
      f.heldCrownOf = null;
      fighterSpawnProjectile(state, f, "crown", {
          damage: CROWN_THROW_DAMAGE, baseKb: 250, growthKb: 2.8, lift: 110,
          vx: f.facing * 660, vy: 0, radius: 30, life: 2.2, gravity: 0,
          crownOwner: ownerId, staleKind: "sideB",
          // 王冠は直接飛び道具 (C-KR1c。本家: Direct。パリィ時は防御側 +8F)。
          direct: true,
      });
      const owner = state.fighters.find((o) => o.id === ownerId);
      if (owner && owner.charId === "krool")
          owner.crown = "away";
  }
  /** 王冠の落とし物を進める (毎ティック): 落下・着地・12 秒で頭に戻る・
      崖外で消滅して 12 秒後に頭に戻る・拾う。 */
  function fighterUpdateCrownItems(state) {
      const stage = fighterGetStage(state.stageId);
      const b = stage.blast;
      // 崖外に落ちて消えた王冠の復活タイマー (本家は 12 秒で頭に戻る)。
      for (const f of state.fighters) {
          if (f.charId !== "krool" || f.crown !== "gone")
              continue;
          f.crownRespawnT -= FIGHTER_STEP;
          if (f.crownRespawnT <= 0) {
              f.crown = "head";
              f.crownRespawnT = 0;
          }
      }
      for (const item of state.crownItems) {
          item.life -= FIGHTER_STEP;
          if (item.armT > 0)
              item.armT -= FIGHTER_STEP;
          if (!item.grounded) {
              item.vy = Math.min(item.vy + FIGHTER_GRAVITY * FIGHTER_STEP, 1400);
              item.x += item.vx * FIGHTER_STEP;
              item.y += item.vy * FIGHTER_STEP;
              // 足場に着地する (すり抜け足場にも乗る)。着地したら止まる。
              for (const pl of state.platforms) {
                  if (item.vy < 0)
                      break;
                  if (item.x > pl.x && item.x < pl.x + pl.w && item.y >= pl.y - 4 && item.y <= pl.y + pl.h + 8) {
                      item.y = pl.y;
                      item.vy = 0;
                      item.vx = 0;
                      item.grounded = true;
                      break;
                  }
              }
          }
          // 崖外に落ちた: 消えて、持ち主の頭に 12 秒で戻る (本家と同じ)。
          if (item.x < b.left - 40 || item.x > b.right + 40 || item.y > b.bottom + 40 || item.y + 8 < b.top - 40) {
              item.life = 0;
              const owner = state.fighters.find((f) => f.id === item.ownerId);
              if (owner && owner.charId === "krool" && owner.crown !== "head") {
                  owner.crown = "gone";
                  owner.crownRespawnT = CROWN_RESPAWN_TIME;
              }
              continue;
          }
          // 12 秒たった: 持ち主の頭に戻る (本家と同じ)。
          if (item.life <= 0) {
              const owner = state.fighters.find((f) => f.id === item.ownerId);
              if (owner && owner.charId === "krool")
                  owner.crown = "head";
              continue;
          }
          // 拾う。拾い猶予 (armT) が残っている間は拾えない (被弾で落とした本人が
          // その場で拾い直すのを防ぐ)。クルール本人が触れたら即頭に戻る (本家:
          // 自分の王冠はアイテムとして持てない)。他のファイター (別クルールの王冠を
          // 持つクルール含む) は拾って持つ。
          if (item.armT > 0)
              continue;
          for (const f of state.fighters) {
              if (f.respawn > 0 || f.stocks <= 0 || f.ledge)
                  continue;
              const cx = f.x + f.w / 2;
              const cy = f.y + f.h / 2;
              if (Math.abs(item.x - cx) < 46 && Math.abs(item.y - cy) < 56) {
                  if (f.charId === "krool" && f.id === item.ownerId) {
                      f.crown = "head";
                  }
                  else if (f.heldCrownOf == null) {
                      f.heldCrownOf = item.ownerId;
                  }
                  else {
                      continue;
                  }
                  // 王冠の拾いラグ (C-KR1b。本家: アイテムとして拾うと 28F の硬直。
                  // 攻撃中でなければ 28F の硬直を付ける (攻撃中はそのまま拾う))。
                  if (!f.attack)
                      f.attackCooldown = Math.max(f.attackCooldown, 28 / 60);
                  item.life = 0;
                  break;
              }
          }
      }
      state.crownItems = state.crownItems.filter((it) => it.life > 0);
  }
  /** ブーメランの段 (C-L1。本家: クリーン F27-36 / 後半 F37-71 (スマッシュ投げは
      F37-86) / 戻り F72-151 (スマッシュ投げは F87-192)。弾は攻撃 F27 に出るため、
      弾の年齢で判定する。総飛行はチルト 124F・スマッシュ 165F)。 */
  function fighterBoomerangPhase(p) {
      const totalF = p.smashThrow ? 165 : 124;
      const ageF = (totalF / 60 - p.life) * 60;
      if (ageF < 10)
          return 0;
      if (ageF < (p.smashThrow ? 60 : 45))
          return 1;
      return 2;
  }
  /** ブーメランの段別ダメージ (C-L1。本家: クリーン 8% (スマッシュ投げ 9.6%)・
      後半 6% (7.2%)・戻り 3.0%)。 */
  function fighterBoomerangDamage(p) {
      const phase = fighterBoomerangPhase(p);
      if (phase === 0)
          return p.damage;
      if (phase === 1)
          return p.damage * 0.75;
      return 3;
  }
  function fighterUpdateProjectiles(state) {
      const stage = fighterGetStage(state.stageId);
      const b = stage.blast;
      for (const p of state.projectiles) {
          p.life -= FIGHTER_STEP;
          if (p.fuse != null)
              p.fuse -= FIGHTER_STEP;
          // 王冠の寿命が尽きた (受け取れなかった): 地面に落ちて拾えるアイテムになる
          // (本家と同じ)。受け取りはこの後の steering で life=0 になるが、その王冠は
          // 同ティック末に消えるため、ここでは寿命切れだけを扱ってよい。
          if (p.kind === "crown" && p.life <= 0) {
              fighterSpawnCrownItem(state, p.crownOwner ?? p.owner, p.x, p.y, 0, 0);
              continue;
          }
          // 王冠は持ち主のクルールに投げられたときだけブーメランとして戻る (本家と同じ)。
          // 他人が投げた王冠は普通のアイテムとしてまっすぐ飛ぶ。
          const crownReturns = p.kind === "crown" && p.owner === (p.crownOwner ?? p.owner);
          // ブーメランの戻り (C-L1。本家: 戻りは攻撃 F72 (スマッシュ投げは F87) から。
          // 弾の年齢で判定する。チルト: 総飛行 124F・戻り開始は寿命 79/60 以下。
          // スマッシュ投げ: 総飛行 165F・戻り開始は寿命 105/60 以下)。
          const boomReturnLife = p.kind === "boomerang" ? (p.smashThrow ? 105 / 60 : 79 / 60) : 1.6;
          if ((p.kind === "boomerang" || crownReturns) && !p.returning && p.life < boomReturnLife) {
              p.returning = true;
              // 王冠は復路のダメージが 7% (本家 UFD)。
              if (p.kind === "crown")
                  p.damage = 7;
              // ブーメランの戻りは判定半径が小さい (本家: 戻り 3.6単位 ≈ 21px)。
              if (p.kind === "boomerang")
                  p.radius = 21;
          }
          if ((p.kind === "boomerang" || crownReturns) && p.returning) {
              const owner = state.fighters.find((f) => f.id === p.owner);
              if (owner) {
                  const dx = owner.x + owner.w / 2 - p.x;
                  const dy = owner.y + owner.h / 2 - p.y;
                  const d = Math.hypot(dx, dy) || 1;
                  p.vx = (dx / d) * 640;
                  p.vy = (dy / d) * 640;
                  if (d < 44) {
                      // 王冠を受け取った: 持ち主の頭に戻る (本家と同じ)。
                      if (p.kind === "crown" && owner.charId === "krool")
                          owner.crown = "head";
                      // 王冠のキャッチ (C-KR1b。本家: 戻った王冠を受け取ると 18F の硬直。
                      // 攻撃中でなければ 18F の硬直を付ける (攻撃中はそのまま消える))。
                      if (p.kind === "crown" && owner.charId === "krool" && !owner.attack)
                          owner.attackCooldown = Math.max(owner.attackCooldown, 18 / 60);
                      // ブーメランのキャッチ (C-L1。本家: 戻ると 9F のキャッチアニメ)。
                      // 攻撃中でなければ 9F の硬直を付ける (攻撃中はそのまま消える)。
                      if (p.kind === "boomerang" && !owner.attack)
                          owner.attackCooldown = Math.max(owner.attackCooldown, 9 / 60);
                      p.life = 0;
                  }
              }
          }
          // 砲弾の飛行中は水平飛行＋減速 (196Z3 2-2。本家: 重力 0・徐々に減速。
          // 700px/s で 2 秒に約 650px。0.9925/tick ≒ 0.985/F。落下モードでは減速しない)。
          if (p.kind === "cannonball" && !p.falling)
              p.vx *= 0.9925;
          p.vy += p.gravity * FIGHTER_STEP;
          const prevY = p.y;
          p.x += p.vx * FIGHTER_STEP;
          p.y += p.vy * FIGHTER_STEP;
          // ホーミングミサイル (NEW_CHARS N8): 有効時間中、最も近い相手へ弱く操舵する。
          // 操舵は 1.5 rad/s まで (弱い追尾。近似値（未確認）)。
          if (p.kind === "homingMissile" && (p.homeT ?? 0) > 0) {
              p.homeT = (p.homeT ?? 0) - FIGHTER_STEP;
              let best = null;
              let bestD = Infinity;
              for (const o of state.fighters) {
                  if (o.id === p.owner || o.respawn > 0 || o.stocks <= 0 || o.ledge)
                      continue;
                  const dd = Math.hypot(o.x + o.w / 2 - p.x, o.y + o.h / 2 - p.y);
                  if (dd < bestD) {
                      bestD = dd;
                      best = o;
                  }
              }
              if (best) {
                  const speed = Math.hypot(p.vx, p.vy) || 520;
                  const curA = Math.atan2(p.vy, p.vx);
                  const wantA = Math.atan2(best.y + best.h / 2 - p.y, best.x + best.w / 2 - p.x);
                  let diff = wantA - curA;
                  while (diff > Math.PI)
                      diff -= 2 * Math.PI;
                  while (diff < -Math.PI)
                      diff += 2 * Math.PI;
                  const maxTurn = 1.5 * FIGHTER_STEP;
                  const turn = Math.max(-maxTurn, Math.min(maxTurn, diff));
                  const na = curA + turn;
                  p.vx = Math.cos(na) * speed;
                  p.vy = Math.sin(na) * speed;
              }
          }
          // ヨッシーのタマゴのバウンド (NEW_CHARS N6): 落下中に足場の上面を
          // 横切ったら跳ねる (vy ×−0.8、最大 2 回、|vy| ≤ 560 のときだけ)。
          if (p.kind === "egg" && p.vy > 0 && (p.bounces ?? 0) < 2 && Math.abs(p.vy) <= 560) {
              for (const pl of state.platforms) {
                  if (p.x > pl.x && p.x < pl.x + pl.w && prevY <= pl.y && p.y >= pl.y) {
                      p.y = pl.y;
                      p.vy = -p.vy * 0.8;
                      p.bounces = (p.bounces ?? 0) + 1;
                      break;
                  }
              }
          }
          // マリオのファイアボールのバウンド (C-MA2。本家): 地面で跳ね、数回跳ねて消える。
          // タマゴの処理の流用 (vy ×−0.8、最大 3 回)。本家の正確な回数は出典がないため 3 回とする。
          if (p.kind === "fireball" && p.vy > 0 && (p.bounces ?? 0) < 3 && Math.abs(p.vy) <= 560) {
              for (const pl of state.platforms) {
                  if (p.x > pl.x && p.x < pl.x + pl.w && prevY <= pl.y && p.y >= pl.y) {
                      p.y = pl.y;
                      p.vy = -p.vy * 0.8;
                      p.bounces = (p.bounces ?? 0) + 1;
                      break;
                  }
              }
          }
          // 砲弾の着地 (196Z3 2-3。本家: 床に着くと約 30F 後に消える)。
          // 落下モードで足場の上面に着いたら静止し、寿命を 0.5 秒に詰める。
          if (p.kind === "cannonball" && p.falling && !p.landed && p.vy >= 0) {
              for (const pl of state.platforms) {
                  if (pl.oneWay)
                      continue;
                  if (p.x > pl.x && p.x < pl.x + pl.w && prevY <= pl.y && p.y >= pl.y) {
                      p.y = pl.y;
                      p.vx = 0;
                      p.vy = 0;
                      p.landed = true;
                      p.life = Math.min(p.life, 0.5);
                      break;
                  }
              }
          }
          if (p.kind === "bomb" && p.fuse != null && p.fuse <= 0) {
              fighterExplodeBomb(state, p);
              p.life = 0;
              continue;
          }
          // ヨッシーのタマゴは寿命切れで爆発する (NEW_CHARS N6)。
          if (p.kind === "egg" && p.life <= 0) {
              fighterExplodeEgg(state, p);
              continue;
          }
          if (p.life <= 0)
              continue;
          // ケープ / リフレクターで跳ね返す
          for (const f of state.fighters) {
              if (f.id === p.owner || f.respawn > 0 || !f.attack || !p.reflectable)
                  continue;
              const beh = f.attack.behavior;
              // ダブルダッシュアタック (K-NEW-3): F7-17 で飛び道具を反射する (def の reflectWindow)。
              if (beh !== "cape" && beh !== "reflector" && f.attack.kind !== "doubleDashAttack")
                  continue;
              const def = fighterAttackDefOf(f, f.attack.kind);
              // 反射窓 (C-MA3): ケープは反射 F9-20・接触 F12-14 で窓が違う。
              // reflectWindow があればそちらを使い、なければ技の判定窓。
              const rw = def.reflectWindow;
              const inReflect = rw ? (f.attack.t >= rw[0] && f.attack.t <= rw[1]) : (f.attack.t >= def.startup && f.attack.t <= def.startup + def.active);
              if (!inReflect)
                  continue;
              const cx = f.x + f.w / 2;
              const cy = f.y + f.h * 0.42;
              const dx = p.x - cx;
              const dy = p.y - cy;
              // マリオのケープは前方のみ (本家と同じ)。フォックスのリフレクターは全方位。
              if (beh === "cape" && Math.sign(dx) !== f.facing)
                  continue;
              if (dx * dx + dy * dy < 90 * 90) {
                  // 反射倍率 (C-MA4): 技別に持つ。ケープはダメージ 1.5・速度 1.0・寿命 0.75・
                  // 上限 50%。未指定時は汎用 (ダメージ 1.5・横 1.3/縦 0.5・寿命 min 2.5 秒)。
                  // 上限を超える弾は反射できない。
                  if (def.reflectMaxDmg != null && p.damage > def.reflectMaxDmg)
                      continue;
                  p.owner = f.id;
                  if (def.reflectSpeedMult != null) {
                      p.vx = -p.vx * def.reflectSpeedMult;
                      p.vy = -p.vy * def.reflectSpeedMult;
                  }
                  else {
                      p.vx = -p.vx * 1.3;
                      if (Math.abs(p.vx) < 200)
                          p.vx = (p.x >= cx ? 1 : -1) * 400;
                      p.vy = -p.vy * 0.5;
                  }
                  p.damage *= def.reflectDmgMult ?? 1.5;
                  p.life = def.reflectLifeMult != null ? p.life * def.reflectLifeMult : Math.min(p.life, 2.5);
                  p.returning = false;
              }
          }
          // ファイターに当たる
          for (const f of state.fighters) {
              if (f.id === p.owner && !p.hitsOwner)
                  continue;
              if (f.respawn > 0 || f.invuln > 0 || f.stocks <= 0 || f.ledge)
                  continue;
              // ハイリアの盾 (C-L13。本家): リンクが立ち・歩き・しゃがみ中に正面から
              // 飛んでくる飛び道具を盾で防ぐ (ダメージなし)。攻撃中・ダッシュ中・
              // シールド中・ヒットストゥン中は防がない。自分の飛び道具は防がない。
              // 盾の胴体ゾーン (上下 20px を除く) に当たった弾だけ防ぐ。
              // ボムの接触分岐より前に置く (ボムも盾で防げる。本家通り)。
              if (f.charId === "link" && f.id !== p.owner && !f.attack && f.grounded && !f.dashing && f.hitstun <= 0 && !f.shielding) {
                  const cx = f.x + f.w / 2;
                  if (Math.sign(p.x - cx) === f.facing && f.y + 20 <= p.y && p.y <= f.y + f.h - 20 && fighterCircleHitsBox(p.x, p.y, p.radius, f)) {
                      p.life = 0;
                      break;
                  }
              }
              if (p.kind === "bomb") {
                  // 爆弾は接触したときにだけ爆発する。以前は距離チェックなしで即 fighterExplodeBomb
                  // していたため、リンクの下Bもクルールの砲弾も投げた瞬間にその場で爆発していた。
                  // リンクのリモートボム (C-L2。本家): 接触では爆発せず、投げヒット 1% で
                  // 跳ね返る。持ち主への接触ヒットはない (爆発だけが持ち主に当たる)。
                  // サムスのボムは従来通り接触で爆発する。
                  if (fighterCircleHitsBox(p.x, p.y, p.radius, f)) {
                      const ownerF = state.fighters.find((o) => o.id === p.owner);
                      if (ownerF?.charId === "link" && f.id !== p.owner) {
                          p.hitIds = p.hitIds ?? [];
                          if (!p.hitIds.includes(f.id)) {
                              p.hitIds.push(f.id);
                              // 投げヒット 1.0%・ヒットラグ 0.6倍。BKB 10 / KBG 100 を
                              // 換算 (ftilt 換算式: baseKb 224 / growthKb 0.75)。
                              fighterApplyHit(state, ownerF, f, {
                                  damage: 1, baseKb: 224, growthKb: 0.75, lift: 60,
                                  dir: p.vx >= 0 ? 1 : -1, x: p.x, y: p.y, heavy: false,
                                  hitlagMult: 0.6, angleDeg: 361, staleKind: p.staleKind,
                                  fromProjectile: true,
                              });
                          }
                          // 跳ね返る (速度を反転・減衰させ、上へ少し弾く)。
                          p.vx = -p.vx * 0.5;
                          p.vy = -Math.abs(p.vy) * 0.5 - 120;
                          continue;
                      }
                      if (f.id === p.owner)
                          continue;
                      fighterExplodeBomb(state, p);
                      p.life = 0;
                      break;
                  }
                  continue;
              }
              // 飛び道具の判定は円 vs 判定ボックス。中心間距離だと横方向に 12px ほど
              // 早く当たる (体の半幅 27px の代わりに身長の半分 39px を使っていた)。
              if (fighterCircleHitsBox(p.x, p.y, p.radius, f)) {
                  // 王冠は飛びながら当たる (本家: 飛び道具ではなくヒットボックスを出す実体)。
                  // 同じ相手には 1 投げにつき 1 回だけ当て、飛び続ける。
                  if (p.kind === "crown") {
                      p.hitIds = p.hitIds ?? [];
                      if (p.hitIds.includes(f.id))
                          continue;
                      p.hitIds.push(f.id);
                  }
                  // 砲弾は同じ相手に 1 回だけ当たる (落下モードで同じ相手に複数回当たらないよう)。
                  if (p.kind === "cannonball") {
                      p.hitIds = p.hitIds ?? [];
                      if (p.hitIds.includes(f.id))
                          continue;
                      p.hitIds.push(f.id);
                  }
                  // ブーメラン (C-L1。本家): 往路・復路で別々に当たる。命中しても消えない。
                  // 段 (クリーン/後半/戻り) ごとにダメージが違い、同じ相手には各段 1 回だけ当たる。
                  if (p.kind === "boomerang") {
                      const phase = fighterBoomerangPhase(p);
                      p.hitIds = p.hitIds ?? [];
                      const key = f.id * 4 + phase;
                      if (p.hitIds.includes(key))
                          continue;
                      p.hitIds.push(key);
                  }
                  // 貫通 (K-NEW-10。デビルブラスター。本家: 複数の相手を貫通する。
                  // 同じ相手には 1 発につき 1 回だけ当たる)。
                  if (p.pierce) {
                      p.hitIds = p.hitIds ?? [];
                      if (p.hitIds.includes(f.id))
                          continue;
                      p.hitIds.push(f.id);
                  }
                  const owner = state.fighters.find((o) => o.id === p.owner) ?? f;
                  // ファイアボールの距離減衰 (C-MA2。本家: 近 5% / 遠 4%。発生位置から
                  // 250px 以上で 0.8 倍。反射後も比率は同じ。しきい値は近似値（未確認）)。
                  // フォックスのブラスターの距離減衰 (MOVE_ASSIGN P1-19。本家: 近 3.0% /
                  // 遠 1.4%。発生位置から 300px 以上で 1.4%。しきい値は近似値（未確認）)。
                  // カズヤのデビルブラスター (同じ blaster 弾・11%) には減衰しない。
                  // ブーメランは段別ダメージ (C-L1)。
                  const fbDmg = p.kind === "fireball" ? p.damage * (Math.abs(p.x - (p.spawnX ?? p.x)) >= 250 ? 0.8 : 1) : p.kind === "blaster" && owner.charId === "fox" ? (Math.abs(p.x - (p.spawnX ?? p.x)) >= 300 ? 1.4 : p.damage) : p.kind === "boomerang" ? fighterBoomerangDamage(p) : p.damage;
                  fighterApplyHit(state, owner, f, {
                      damage: fbDmg, baseKb: p.baseKb, growthKb: p.growthKb, lift: p.lift,
                      dir: p.vx >= 0 ? 1 : -1, x: p.x, y: p.y, heavy: fbDmg >= 12, electric: !!p.electric,
                      effect: p.effect,
                      // 吹っ飛び角度 (砲弾 60° など。未指定時は従来の vyMult/lift 式)。
                      angleDeg: p.angleDeg,
                      // シールドストゥン倍率 m (196Z3 5-2)。
                      shieldstunMult: p.shieldstunMult,
                      // ファイアボールのヒットラグ倍率 0.6 (C-MA2)。
                      hitlagMult: p.hitlagMult,
                      // かみなりの自己ヒット (F13-15 / F21-23) はメテオ 270° (本家 UFD §14-5)。
                      // エンジンの雷は 1 本の弾しかないため、自己ヒット全体をメテオにする。
                      // §4: 雲の判定もメテオ (本家)。相手が雲 (cloudY) の近く (±120px。
                      // 雲の大きさは推測) で当たったらメテオになる。
                      spike: p.kind === "thunderBolt" && (f.id === p.owner || (p.cloudY != null && Math.abs((f.y + f.h / 2) - p.cloudY) < 120)),
                      staleKind: p.staleKind,
                      // 飛び道具からのヒット (マルスのカウンターは飛び道具には反応しない。N2)。
                      // シールド削りボーナス (スーパーミサイル 15。N9)。
                      fromProjectile: true,
                      // 直接飛び道具 (S-DP1): カービィのファイナルカッターの波とクルールの王冠が true (C-KR1c)。
                      directProjectile: p.direct,
                      shieldBonus: p.shieldBonus,
                      // ひるみなし (C-F5 ブラスター)。
                      // かみなりの自己ヒット (196M): ボルトがピカチュウ自身に当たっても
                      // 技は中断されない (本家: 総 86F/74F は自己ヒット込みの値。放電は別途
                      // ヒットボックス)。ダメージだけ入り、ふっとび・ヒットストゥン・
                      // ヒットラグなし。相手に当たる場合は通常ヒット (ひるみあり)。
                      flinchless: !!p.flinchless || (p.kind === "thunderBolt" && f.id === p.owner),
                  });
                  // 貫通 (K-NEW-10): 通過ごとにダメージが 0.8 倍に減衰する (減衰量は
                  // UFD に記載なしのため近似（未確認）)。弾は消えずに飛び続ける。
                  if (p.pierce)
                      p.damage *= 0.8;
                  if (p.kind === "cannonball") {
                      // 砲弾は相手に当たっても消えず、落下モードへ (196Z3 2-3。本家:
                      // 当たると落ちる。判定を維持し、落下ヒット 9% で跳ね返る)。
                      if (!p.falling) {
                          p.falling = true;
                          p.vx *= 0.5;
                          p.vy = 0;
                          p.gravity = 700;
                          p.damage = 9;
                          p.baseKb = 227;
                          p.growthKb = 2.91;
                          p.angleDeg = 60;
                          p.life = Math.max(p.life, 0.8);
                      }
                      break;
                  }
                  if (p.kind !== "crown" && p.kind !== "boomerang" && !p.pierce) {
                      p.life = 0;
                      break;
                  }
              }
          }
          if (p.life <= 0)
              continue;
          // スティーブの設置物に当たる (本家: ブロック・TNT・トロッコ・作業台は飛び道具で壊せる)。
          if (p.kind !== "thunderBolt") {
              const owner = state.fighters.find((o) => o.id === p.owner);
              if (owner && fighterDamageSteveEntity(state, owner, p.x, p.y, p.radius, p.damage)) {
                  if (p.kind === "bomb")
                      fighterExplodeBomb(state, p);
                  else if (p.kind !== "crown")
                      p.life = 0;
              }
          }
          if (p.life <= 0)
              continue;
          // 壁に当たる (サンダーボルトはすり抜ける)
          if (p.kind !== "thunderBolt") {
              for (const pl of state.platforms) {
                  if (pl.oneWay)
                      continue;
                  if (p.x > pl.x && p.x < pl.x + pl.w && p.y > pl.y && p.y < pl.y + pl.h) {
                      if (p.kind === "bomb")
                          fighterExplodeBomb(state, p);
                      // 王冠が固い足場に当たった: 落ちて拾えるアイテムになる (本家と同じ)。
                      else if (p.kind === "crown")
                          fighterSpawnCrownItem(state, p.crownOwner ?? p.owner, p.x, Math.max(p.y, pl.y - 4), 0, 0);
                      // ヨッシーのタマゴは固い足場に当たると爆発する (NEW_CHARS N6)。
                      else if (p.kind === "egg")
                          fighterExplodeEgg(state, p);
                      // 砲弾は壁・足場に当たると落下モードへ (196Z3 2-3。本家: 当たると落ちる)。
                      // 足場の上に押し上げ、横速度を落として落下させる (着地で静止する)。
                      else if (p.kind === "cannonball" && !p.falling) {
                          p.falling = true;
                          p.y = pl.y;
                          p.vx *= 0.3;
                          p.vy = 0;
                          p.gravity = 700;
                          p.damage = 9;
                          p.baseKb = 227;
                          p.growthKb = 2.91;
                          p.angleDeg = 60;
                          p.life = Math.max(p.life, 0.8);
                          break;
                      }
                      p.life = 0;
                      break;
                  }
              }
          }
          if (p.life <= 0)
              continue;
          // 王冠が崖外に落ちた: 消えて、持ち主の頭に 12 秒で戻る (本家と同じ)。
          if (p.x < b.left - 100 || p.x > b.right + 100 || p.y < b.top - 100 || p.y > b.bottom + 100) {
              if (p.kind === "crown") {
                  const owner = state.fighters.find((f) => f.id === (p.crownOwner ?? p.owner));
                  if (owner && owner.charId === "krool" && owner.crown !== "head") {
                      owner.crown = "gone";
                      owner.crownRespawnT = CROWN_RESPAWN_TIME;
                  }
              }
              p.life = 0;
          }
      }
      state.projectiles = state.projectiles.filter((p) => p.life > 0);
  }
  function fighterMainPlatform(state) {
      let best = state.platforms[0];
      for (const p of state.platforms) {
          if (!p.oneWay && p.w > best.w)
              best = p;
      }
      return best;
  }
  /** 動く足場の現在位置を計算する (fightTime の純粋関数なので決定的)。 */
  function fighterPlatformPosAt(base, t) {
      if (!base.move)
          return { x: base.x, y: base.y };
      const phase = ((t + (base.move.phase ?? 0)) / base.move.period) * Math.PI * 2;
      const off = Math.sin(phase) * base.move.amp;
      return base.move.axis === "x" ? { x: base.x + off, y: base.y } : { x: base.x, y: base.y + off };
  }
  /** 動く足場を進め、乗っているファイターを一緒に運ぶ。
      描画側は state.platforms を読むため、見た目と判定は一致する。
      基準は state.basePlatforms (変形で差し替わる) を使う。静的な
      fighterGetStage().platforms は変形後に古くなるため使わない。 */
  function fighterUpdateMovingPlatforms(state) {
      const base = state.basePlatforms;
      for (let i = 0; i < state.platforms.length; i++) {
          const p = state.platforms[i];
          if (!p.move)
              continue;
          const pos = fighterPlatformPosAt(base[i], state.fightTime);
          const dx = pos.x - p.x;
          const dy = pos.y - p.y;
          if (dx === 0 && dy === 0)
              continue;
          p.x = pos.x;
          p.y = pos.y;
          for (const f of state.fighters) {
              if (f.grounded && f.groundPlatform === i) {
                  f.x += dx;
                  f.y += dy;
              }
          }
      }
  }
  /** 足場一覧が一致するか (UI の Ω/戦場化フォーム検出用)。長さ・位置・サイズ・
      すり抜け・move の有無を全て比べる。主足場だけでは T&C の戦場化フォーム
      (基本形と同じ [主+3足場]・主足場同一) を見分けられないため。 */
  function fighterSamePlatforms(a, b) {
      if (a.length !== b.length)
          return false;
      for (let i = 0; i < a.length; i++) {
          const x = a[i];
          const y = b[i];
          if (x.x !== y.x || x.y !== y.y || x.w !== y.w || x.h !== y.h || x.oneWay !== y.oneWay)
              return false;
          if (!!x.move !== !!y.move)
              return false;
      }
      return true;
  }
  /** 時刻 t (秒) における変形フォーム。null = 基本形。
      サイクルは「forms + 基本形」で繰り返す (T&C は Town → 移動 → City → 移動 →
      Town …、PS2 は基本形 60秒 → 4フォーム → 基本形 60秒 …)。 */
  function fighterTransformFormAt(tr, t) {
      if (t < tr.baseDur)
          return null;
      let cycleDur = tr.baseDur;
      for (const f of tr.forms)
          cycleDur += f.dur;
      let rem = (t - tr.baseDur) % cycleDur;
      for (const f of tr.forms) {
          if (rem < f.dur)
              return f;
          rem -= f.dur;
      }
      return null;
  }
  /** 時刻 t (秒) における風の向き (ドリーランド)。-1 = 左向き、0 = 無風、+1 = 右向き。
      サイクルごとに左右交互 (本家はランダム)。 */
  function fighterWindAt(stage, t) {
      const w = stage.wind;
      if (!w)
          return 0;
      const cyc = Math.floor(t / w.period);
      const ph = t - cyc * w.period;
      if (ph >= w.blowDur)
          return 0;
      return cyc % 2 === 0 ? -1 : 1;
  }
  /** ステージ変形を進める (fighterTickOnce の先頭で fighterUpdateMovingPlatforms の前に呼ぶ)。
      初回ティックで UI の Ω/戦場化フォーム適用を検出し (state.platforms が
      basePlatforms と違えば変形を無効化する)、フォーム境界で足場を差し替える。
      すり抜け足場に乗っていたファイターは一旦浮かせて落とし直す (主足場の
      ファイターはそのまま。足場が同じ位置に残る場合は次ティックで即着地する)。
      fightTime の純粋関数なので決定的。 */
  function fighterUpdateStageTransform(state) {
      const stage = fighterGetStage(state.stageId);
      const tr = stage.transform;
      if (!tr)
          return;
      if (state.transformDisabled)
          return;
      if (!state.transformInitDone) {
          state.transformInitDone = true;
          if (!fighterSamePlatforms(state.platforms, state.basePlatforms)) {
              state.transformDisabled = true;
              return;
          }
      }
      const form = fighterTransformFormAt(tr, state.fightTime);
      const formId = form ? form.id : null;
      state.stageFrictionMult = form?.frictionMult ?? 1;
      if (formId === state.transformForm)
          return;
      const plats = form ? form.platforms : stage.platforms;
      state.platforms = plats.map((p) => ({ ...p }));
      state.basePlatforms = plats.map((p) => ({ ...p }));
      const mainIdx = state.platforms.indexOf(fighterMainPlatform(state));
      for (const f of state.fighters) {
          if (f.grounded && f.groundPlatform !== mainIdx) {
              f.grounded = false;
              f.groundPlatform = -1;
          }
      }
      state.transformForm = formId;
  }
  /** ステージの環境効果 (風・コンベア) を適用する (fighterTickOnce の末尾で呼ぶ)。
      床が運ぶものは位置を直接ずらす (速度で寄せると地上トラクション
      (2400) に負けて流れないため)。空中の風だけは速度で寄せる。
      風 (ドリーランド): 地上は 40px/s でゆっくり流される (5秒で 200px。
      下足場からは落とされるが、主足場からは落ちない)。
      空中は ±180px/s へ 700px/s² で寄せる (空中摩擦 380 より強い)。
      最上段の足場にいるファイターは風を受けない (本家 SSB4 仕様)。
      コンベア (PS2 Electric): 主足場の両端ゾーンにいる地上のファイターを
      外向き 300px/s で運ぶ (歩行 410px/s で逆らえる)。 */
  function fighterApplyStageEffects(state) {
      const stage = fighterGetStage(state.stageId);
      const wind = fighterWindAt(stage, state.fightTime);
      state.windDir = wind;
      const tr = stage.transform;
      const form = tr ? fighterTransformFormAt(tr, state.fightTime) : null;
      if (wind === 0 && !form?.conveyor)
          return;
      let topPlatIdx = -1;
      let topY = Infinity;
      for (let i = 0; i < state.platforms.length; i++) {
          const p = state.platforms[i];
          if (p.oneWay && p.y < topY) {
              topY = p.y;
              topPlatIdx = i;
          }
      }
      const main = fighterMainPlatform(state);
      const mainIdx = state.platforms.indexOf(main);
      for (const f of state.fighters) {
          if (f.stocks <= 0 || f.respawn > 0)
              continue;
          if (wind !== 0 && !(f.grounded && f.groundPlatform === topPlatIdx)) {
              if (f.grounded) {
                  f.x += wind * 40 * FIGHTER_STEP;
              }
              else {
                  f.vx = fighterApproach(f.vx, wind * 180, 700 * FIGHTER_STEP);
              }
          }
          const cv = form?.conveyor;
          if (cv && f.grounded && f.groundPlatform === mainIdx) {
              const cx = f.x + f.w / 2;
              if (cx < main.x + cv.edge) {
                  f.x -= cv.speed * FIGHTER_STEP;
              }
              else if (cx > main.x + main.w - cv.edge) {
                  f.x += cv.speed * FIGHTER_STEP;
              }
          }
      }
  }
  /** がけからステージ上へ上がる (無敵付き)。invulnMult は崖上がり技の無敵倍率
      (GAME_FEEL §4: 再つかみ 1 回目 ×0.8、2 回目 ×0.5、3 回目以降 0)。 */
  function fighterClimbFromLedge(f, state, invulnMult = 1) {
      const main = fighterMainPlatform(state);
      const side = f.ledge?.side ?? 1;
      const inward = side === -1 ? 1 : -1;
      const edgeX = side === -1 ? main.x : main.x + main.w;
      f.x = edgeX + inward * 12 - f.w / 2;
      f.y = main.y - f.h;
      f.grounded = true;
      f.groundPlatform = state.platforms.indexOf(main);
      f.ledge = null;
      f.ledgeCooldown = 44 / 60; // L-2: 崖離し後の再つかみ不可は 44F (本家 cliff_no_catch_frame)
      f.ledgeGrabs = 0;
      // 崖上がりの無敵は崖つかみ無敵を「置き換える」(本家と同じ)。旧 Math.max は
      // 残存無敵を持ったまま地上に出るバグだった (FEEL_COMPLAINTS §3)。
      f.invuln = 0.4 * invulnMult;
      f.vx = 0;
      f.vy = 0;
      // スティーブ: 崖上がりで地上に戻ったので、ブロック設置の禁止を解除する (本家 §4)。
      f.steveBlockLock = 0;
      f.jumpsLeft = (0, fighterGetCharacter)(f.charId).jumps;
      f.upBUsed = false;
      f.sideBLocked = false;
      f.wallJumpUsed = false;
      f.wallJumps = 0;
      f.airDodgeUsed = false;
      f.capeStallUsed = false;
      f.reflectorStallUsed = false;
      f.airDodgeDir = null;
      f.downed = 0;
      f.getupAttackT = 0;
      f.tumble = false;
      f.tumbleT = 0;
      f.grabStartup = 0;
  }
  /** ジャンプ初速ブーストを開始する (S-M2。本家 jump_initial_y)。
      最初の 4F でこのジャンプの高度の 0.55 倍まで一気に上昇し、残り 0.45 倍を
      弾道で登る。vy は実際に使うジャンプ速度 (小ジャンプなら短縮後) を渡す。
      高さ H = vy²/(2g) はブーストの有無にかかわらず変わらない。 */
  function fighterStartJumpBoost(f, char, vy) {
      const g = FIGHTER_GRAVITY * char.gravity;
      const h = (vy * vy) / (2 * g);
      f.jumpBoostT = 4 / 60;
      f.jumpBoostVy = (0.55 * h) / (4 / 60);
      f.jumpBoostEndVy = Math.sqrt(2 * g * 0.45 * h);
  }
  /** 崖上がりのキャラ別データ (UFD stats「Ledge Stats」表。2026-11-18 調査)。
      通常上がり: 無敵F / 総F。ロール上がり: 無敵F (総 45F は全キャラ共通)。
      ジャンプ上がり: 無敵F / 行動可能F。崖攻撃: 無敵F (総 55F は全キャラ共通)。
      崖攻撃の判定窓は無敵の最後 3F (UFD 注記: "All Ledge Attacks hit on the
      last three frames of intangibility")。 */
  const LEDGE_DATA = {
      mario: { normalInvuln: 33, normalTotal: 34, rollInvuln: 25, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 26 },
      link: { normalInvuln: 33, normalTotal: 34, rollInvuln: 26, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 22 },
      pikachu: { normalInvuln: 31, normalTotal: 32, rollInvuln: 24, jumpInvuln: 11, jumpActionF: 13, attackInvuln: 25 },
      kirby: { normalInvuln: 32, normalTotal: 33, rollInvuln: 22, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 22 },
      donkeyKong: { normalInvuln: 33, normalTotal: 34, rollInvuln: 28, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 25 },
      fox: { normalInvuln: 33, normalTotal: 34, rollInvuln: 25, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 21 },
      krool: { normalInvuln: 33, normalTotal: 34, rollInvuln: 26, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 26 },
      steve: { normalInvuln: 33, normalTotal: 34, rollInvuln: 30, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 26 },
      kazuya: { normalInvuln: 33, normalTotal: 34, rollInvuln: 30, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 26 },
      bowser: { normalInvuln: 33, normalTotal: 34, rollInvuln: 24, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 24 },
      ganondorf: { normalInvuln: 32, normalTotal: 33, rollInvuln: 24, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 26 },
      samus: { normalInvuln: 31, normalTotal: 32, rollInvuln: 22, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 27 },
      falcon: { normalInvuln: 33, normalTotal: 34, rollInvuln: 23, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 24 },
      yoshi: { normalInvuln: 32, normalTotal: 33, rollInvuln: 22, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 22 },
      marth: { normalInvuln: 33, normalTotal: 34, rollInvuln: 27, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 25 },
  };
  /** 崖上がり攻撃のキャラ別ダメージ・ふっとび (D-2 / 本家: 全キャラ共通で 45°・
      BKB90・KBG20、ダメージはキャラ別 9〜10%。KB は比率法で換算:
      9% → baseKb 521・growthKb 0.83、10% → 519/0.91)。 */
  const LEDGE_ATTACK_DMG = {
      mario: { damage: 9, baseKb: 521, growthKb: 0.83 },
      donkeyKong: { damage: 10, baseKb: 519, growthKb: 0.91 },
      link: { damage: 9, baseKb: 521, growthKb: 0.83 },
      samus: { damage: 9, baseKb: 521, growthKb: 0.83 },
      fox: { damage: 9, baseKb: 521, growthKb: 0.83 },
      pikachu: { damage: 9, baseKb: 521, growthKb: 0.83 },
      falcon: { damage: 10, baseKb: 519, growthKb: 0.91 },
      bowser: { damage: 10, baseKb: 519, growthKb: 0.91 },
      ganondorf: { damage: 10, baseKb: 519, growthKb: 0.91 },
      krool: { damage: 10, baseKb: 519, growthKb: 0.91 },
      kazuya: { damage: 10, baseKb: 519, growthKb: 0.91 },
      steve: { damage: 9, baseKb: 521, growthKb: 0.83 },
      marth: { damage: 9, baseKb: 521, growthKb: 0.83 },
      yoshi: { damage: 9, baseKb: 521, growthKb: 0.83 },
      kirby: { damage: 9, baseKb: 521, growthKb: 0.83 },
  };
  /** つかみ発生 (キャラ別フレーム。本家 §14-1: UFD)。立ちつかみはこのフレーム数だけ
      遅れて判定する。クッパ・ガノンは CHAR_SIZES_GRABS §3-1 で発生 8F (8-10F)
      が確認されたため追加 (2026-11-15)。 */
  const GRAB_STARTUP_F = {
      mario: 6, link: 6, pikachu: 7, kirby: 6, donkeyKong: 8, fox: 6,
      krool: 8, steve: 13, kazuya: 7, bowser: 8, ganondorf: 8,
      // NEW_CHARS (2026-11-15): ファルコン 6F / マルス 6F / ヨッシー 14F (舌) /
      // サムス 15F (グラップルビーム。全キャラ最遅級)。
      falcon: 6, marth: 6, yoshi: 14, samus: 15,
  };
  /** つかみ空振り硬直 (C-L11。本家 UFD。フレーム単位。未指定キャラは 30F)。
      リンク: 立ち 34F / ダッシュ 42F / ピボット 37F (UFD の総フレーム相当)。 */
  // つかみ空振り硬直 (C-L11。本家 UFD。フレーム単位。値はアクティブ窓の「後」の硬直。
  // 総F (FAF) = 発生F + アクティブF + この値、になるよう設定する。旧: リンクのみ
  // FAF そのもの (34/42/37) が入っており、発生Fと二重計上で 5-9F 長かった。
  // 他キャラは既定 30F で、テザー組 (スティーブ・サムス) は本家より 12-20F 短かった。
  // (2026-11-18 調査: UFD の総F - 発生F - アクティブF。調査表の値は総F - 発生F
  // なので、ここではアクティブF (GRAB_ACTIVE_F) を引いた値を入れている)。
  const GRAB_WHIFF_F = {
      mario: { stand: 27, dash: 32, pivot: 25 },
      link: { stand: 27, dash: 32, pivot: 26 },
      pikachu: { stand: 27, dash: 31, pivot: 25 },
      kirby: { stand: 26, dash: 30, pivot: 24 },
      donkeyKong: { stand: 27, dash: 32, pivot: 26 },
      fox: { stand: 28, dash: 32, pivot: 26 },
      krool: { stand: 30, dash: 35, pivot: 29 },
      steve: { stand: 28, dash: 31, pivot: 27 },
      kazuya: { stand: 30, dash: 32, pivot: 31 },
      bowser: { stand: 29, dash: 34, pivot: 28 },
      ganondorf: { stand: 27, dash: 32, pivot: 26 },
      falcon: { stand: 27, dash: 32, pivot: 26 },
      samus: { stand: 36, dash: 42, pivot: 36 },
      marth: { stand: 26, dash: 31, pivot: 25 },
      yoshi: { stand: 26, dash: 32, pivot: 26 },
  };
  // つかみ判定のアクティブ窓 (フレーム。本家 UFD の判定持続)。
  // 2F: マリオ・リンク・ピカチュウ・カービィ・フォックス・カズヤ・ファルコン・マルス。
  // 3F: DK・クルール・クッパ・ガノン。8F: ヨッシー・サムス。15F: スティーブ。
  const GRAB_ACTIVE_F = {
      mario: 2, link: 2, pikachu: 2, kirby: 2, fox: 2, kazuya: 2, falcon: 2, marth: 2,
      donkeyKong: 3, krool: 3, bowser: 3, ganondorf: 3,
      yoshi: 8, samus: 8, steve: 15,
  };
  // ダッシュ/ピボットつかみの発生加算 (フレーム。本家 UFD)。
  // 既定はダッシュ +3F / ピボット +4F。ピカチュウ・フォックスは +4/+5、
  // カズヤ・サムス・ヨッシーは +2/+3 (2026-11-18 調査)。
  const GRAB_EXTRA_F = {
      pikachu: { dash: 4, pivot: 5 },
      fox: { dash: 4, pivot: 5 },
      kazuya: { dash: 2, pivot: 3 },
      samus: { dash: 2, pivot: 3 },
      yoshi: { dash: 2, pivot: 3 },
  };
  /** パンメルの間隔 (フレーム。本家 §7 / UFD「Pummel」の Total Frames 相当)。
      旧 0.3 秒 (18F) 固定は誤り。カズヤ 33F は全キャラ最遅 (パンメル 3.4% と
      引き換え)。未指定は 19F (マリオ準拠)。 */
  const PUMMEL_INTERVAL_F = {
      mario: 19, link: 18, pikachu: 16, kirby: 15, donkeyKong: 21, fox: 15,
      krool: 21, steve: 20, kazuya: 33, bowser: 21, ganondorf: 21,
      samus: 19, falcon: 19, yoshi: 19, marth: 19,
  };
  const FIGHTER_THROW_DEFS = {
      mario: {
          // 投げ全方向 (本家 UFD: 前 8.0%・45° / 後 11.0%・45° / 上 7.0%・90° /
          // 下 5.0%・68°)。旧: 後ろ投げしか定義がなく前・上・下は既定値 (9%/8%/8%)。
          // 角度は速度の大きさを維持して再計算 (前 765・後 728・下 700px/s)。
          // 後ろ投げ kbMult 1.14 は旧 21° での調整値 — 45° 化後の撃墜%は要再測定。
          f: { damage: 8, vx: 541, vy: -541, stun: 0.55 },
          // 後ろ投げ: 角度 45° 化で撃墜%が 86% まで早まったため kbMult 1.14→0.97
          // に下げて中央 ~160% に再調整 (実測)。本家: 中央 160% / 崖際 120%〜。
          // kbMult 1.08 は koEvents 判別の再実測に基づく (しきい値速度 ~1159 px/s。
          // 旧プローブの 159% は下ブラスト落下死の誤数で、真の境界は 214% だった)。
          // 後ろ投げ: kbRate 0.0074 (KBG 66 相当。既定 0.003 は伸びが浅すぎ、
          // 実KB は 0%→200% で 2.48 倍になるが既定では 1.6 倍しかない)。
          // kbMult 0.77 は無入力境界 ~127% を維持するための調整 (0% 初速
          // 560px/s)。復帰あり境界は ~254%→~200% 方向へ (manifest 170 実測)。
          b: { damage: 11, vx: 515, vy: -515, stun: 0.55, kbMult: 0.77, kbRate: 0.0074 },
          u: { damage: 7, vx: 80, vy: -820, stun: 0.6 },
          d: { damage: 5, vx: 100, vy: -534, stun: 0.65 }, // 196A: 下投げ→上強→空上を繋げるため初速 700→543px/s (角度 68°→79°)。旧 (262,-649) は被害者が 22F で 106px 離れ上強が届かず。(150,-534) では上強は繋がったが、上強中の 29F で被害者が横へ 136px 流れて空上が届かなかった。vx 100 にして横流れを抑え、上強後の被害者をマリオの空上圏内 (~80px) に留める。滞空 ~35F (頂点 78px=マリオ身長1個分)。本家 BKB40/KBG90 (Kurogane Hammer) からの SmashWiki 式は ~341px/s だが滞空 21F でマリオ行動前に着地するため、コンボ成立する実測値 543px/s を採用 (実KB ~93 相当)。
      },
      krool: {
          // 前投げ 52° (345, -441) = 560px/s。196H: 本家 KB 74.6 (0% 時・Kurogane
          // Hammer BKB 60 / KBG 55) からの換算値は 436px/s (268, -344) だが、
          // そのままでは滞空 ~23F で被害者が DA 判定前に着地し (タンブル着地で
          // ヒットストゥン消去・ダウン)、0% のコンボ自体が壊れる。600px/s では
          // 0% は繋がるが 30%・DI でも繋がりすぎ、436px/s では 0% が壊れるため、
          // 両者の中間 560px/s に較正。エンジンの重力 (1826) に対し 436px/s
          // では滞空が足りないため、196A のマリオ下投げ (実測 543px/s を採用)
          // と同じくコンボ成立を優先する。旧 (471, -603) 772.9px/s (実効 KB
          // 132.3・ヒットストゥン 38.7F) よりは弱く、ヒットストゥン ~34F
          // (本家 28.8F に近づく)。
          // kbRate 0.006 (KBG 55 相当。マリオ後ろ投げ KBG 66→0.0074 からの比例)
          // で%伸びを付け、~20% で前投げ→DA が切れる (SmashWiki)。
          // F24-26 の 7.0% 判定は巻き込みか前段ヒットか不明のため未追加 (要確認)。
          f: { damage: 10, vx: 345, vy: -441, stun: 0.55, kbRate: 0.006 },
          // 後ろ投げ 35° (596, -418)。本家は崖際 124% 撃墜 (SmashWiki)。
          // kbRate 0.0014 は崖際 ~124% に合わせた値 (koEvents 判別の実測:
          // しきい値速度 ~800 px/s)。ただし実KB の伸び (KBG 56 相当 0.0073)
          // より緩やか — エンジンの崖際→ブラスト距離 (490px) が本家より短く、
          // 実KB の傾きでは 0% でも崖際撃墜してしまう。0% の打ち上げ強さ
          // (691 px/s) を優先し、傾きを犠牲にした (中央撃墜は >320% になる)。
          b: { damage: 11, vx: 596, vy: -418, stun: 0.55, kbMult: 0.94, kbRate: 0.0014 },
          // 上投げ 16%。kbRate 0.0019 (初速 1500 が既に高いため、既定 0.0035 より
          // 緩やかにして中央 ~160% に調整。実測)。
          u: { damage: 16, vx: 80, vy: -1500, stun: 0.6, kbMult: 1.0, kbRate: 0.0019 },
          // 下投げは埋め (本家 5%。旧 6% は誤り。埋めは fighterReleaseThrow の bury 側で処理)。
          d: { damage: 5, vx: 0, vy: 0, stun: 0.5, bury: true },
      },
      kazuya: {
          // 前投げ: 本家は 5.0% (F11-12) + 5.0% (F39) + 投げ 2.0% (F42) = 12.0%。
          // 旧は F11 で 12% 全額 (解放Fも 11)。角度 40° (586, -492)。
          f: { damage: 2, vx: 586, vy: -492, stun: 0.55, hits: [{ frame: 11, damage: 5.0 }, { frame: 39, damage: 5.0 }] },
          // 後ろ投げ 58° (386, -617)。kbMult 1.39 は koEvents 判別の再実測に基づく
          // (しきい値速度 ~1523 px/s。旧プローブの 119% は下ブラスト落下死の誤数で、
          // 真の境界は 195% だった)。kbRate 0.0042 (KBG 340 相当の急な伸び)。
          b: { damage: 14, vx: 386, vy: -617, stun: 0.55, kbMult: 1.39, kbRate: 0.0042 }, // FIGHTER_MAX_HORIZONTAL 引き上げに伴い 1.45→1.15 (中央 120% 前後で撃墜)
          // 上投げ 76° (199, -799)。本家は投げ 2.0% (F14) + ブラスター 10.0% (F40) =
          // 12.0% だが、F40 の弾はリリース後のため hits では再現できない (未対応)。
          // 合計 12% は維持し、タイミングだけ旧通り F14 一括。
          u: { damage: 12, vx: 199, vy: -799, stun: 0.6 },
          // 下投げ: 本家は 7.0% (F34) + 投げ 1.0% (F35) = 8.0%・72°。
          // 旧は F34 で 8% 一括・90°。弱へのつなぎのため速さ 350 は維持。
          d: { damage: 1, vx: 108, vy: -333, stun: 0.6, hits: [{ frame: 34, damage: 7.0 }] },
      },
      steve: {
          // 前投げ: 本家は 3.0% (F13-14) + 投げ 6.0% (F14) = 9.0%・25°。
          f: { damage: 6, vx: 693, vy: -323, stun: 0.55, hits: [{ frame: 13, damage: 3.0 }] },
          // 後ろ投げ 55° (418, -596)。
          b: { damage: 10, vx: 418, vy: -596, stun: 0.55 },
          // 上投げ: 本家は 3.0% (F18-19) + 投げ 8.0% (F19) = 11.0%。
          u: { damage: 8, vx: 80, vy: -820, stun: 0.6, hits: [{ frame: 18, damage: 3.0 }] },
          // 下投げ: 本家は金床 7.0% (F15-22) + 投げ 8.0% (F20) = 15.0%・58°。
          // 金床なしは投げ 8.0% のみ。金床ヒットは needsIron (鉄がないと発火せず、
          // 発火時に鉄を 1 消費する。リリース側の鉄消費は廃止)。
          d: { damage: 8, vx: 371, vy: -594, stun: 0.65, hits: [{ frame: 15, damage: 7.0, needsIron: true }] },
      },
      // §14-6: 全キャラ分の投げデータ (UFD の投げ表)。vx/vy は既存キャラと同じ型。
      link: {
          // 前投げ: 本家は 3.0% (F12) + 2.5% (リリース F13) = 5.5% (C-L12)。角度 33°。
          f: { damage: 2.5, vx: 642, vy: -417, stun: 0.55, hits: [{ frame: 12, damage: 3.0 }] },
          // 後ろ投げ: 本家は 3.0% (F12) + 2.5% (リリース F14) = 5.5% (C-L12)。角度 130°。
          b: { damage: 2.5, vx: 468, vy: -558, stun: 0.55, hits: [{ frame: 12, damage: 3.0 }] },
          // 上投げ: 本家は 5.0% (F26) + 2.0% (リリース F28) = 7.0% (C-L12)。角度 90°。
          // kbRate 0.0053 (KBG 230 相当。既定 0.0035 では 385% まで撃墜しなかった)
          // で中央 ~256% に調整 (dump 参考値のため要確認)。
          u: { damage: 2.0, vx: 80, vy: -820, stun: 0.6, hits: [{ frame: 26, damage: 5.0 }], kbRate: 0.0053 },
          // 下投げ: 本家は 3.0% (F22) + 3.0% (リリース F24) = 6.0% (C-L12)。角度 83°。
          // リンクの下投げは投げ手のラグが 25F と長いため硬直 0.7s (S-TH3。0.65s では上空中が 1T 遅れた)。
          d: { damage: 3.0, vx: 85, vy: -695, stun: 0.7, hits: [{ frame: 22, damage: 3.0 }] },
      },
      pikachu: {
          // 前投げ: 本家は 2.0%×4 (F11-26) + 投げ 2.0% (F30) = 10.0%・45°。
          // 4 段の間隔は資料にないため 4F 間隔 (F11/15/19/23) で置く (推測)。
          f: { damage: 2, vx: 541, vy: -541, stun: 0.55, hits: [{ frame: 11, damage: 2.0 }, { frame: 15, damage: 2.0 }, { frame: 19, damage: 2.0 }, { frame: 23, damage: 2.0 }] },
          // 後ろ投げ 135° (515, -515)。
          b: { damage: 9, vx: 515, vy: -515, stun: 0.55 },
          // 上投げ: 本家は 3.0% (F14) + 投げ 5.0% (F16) = 8.0%。最強の撃墜投げ
          // (本家 ~160%)。kbRate 0.0086 (KBG 129 相当の急な伸び。既定 0.0035
          // では >320% まで撃墜しなかった) で中央 ~160% に調整 (実測)。
          u: { damage: 5, vx: 80, vy: -820, stun: 0.6, hits: [{ frame: 14, damage: 3.0 }], kbRate: 0.0086 },
          // 下投げ 83° (85, -695)。
          d: { damage: 5, vx: 85, vy: -695, stun: 0.65 },
      },
      kirby: {
          // 前投げ: 本家は 2.0% + 投げ 5.0% (F45) = 7.0%・75°。
          // 2.0% ヒットの F は資料にないため F40 で置く (推測)。
          f: { damage: 5, vx: 198, vy: -739, stun: 0.55, hits: [{ frame: 40, damage: 2.0 }] },
          // 後ろ投げ 130° (468, -558)。
          b: { damage: 8, vx: 468, vy: -558, stun: 0.55 },
          // 上投げ 78° (171, -806)。周囲への 7.0% (F45-53) は collateral で実装
          // (196W・C-K4。UFD: 投げ中にカービィの周囲にいる相手へ 7.0%。1v1 では
          // 影響なし)。半径 70px は推測 (UFD は「near Kirby」のみで数値なし)。
          u: { damage: 10, vx: 171, vy: -806, stun: 0.6, collateral: { frame: 45, damage: 7.0, radius: 70 } },
          // 下投げ: 本家は多段 1.0%×9 (F9-10/13-14/17-18/21-22/25-26/29-30/
          // 33-34/37-38/41-42) + 1.0% (F56-57) + 投げ 2.0% (F58) = 合計 12.0%
          // (SmashWiki・UFD。196W・C-K3。旧は多段 0.4%×9 を F47-55 に固めて
          // 合計約 6.6% だった)。解放 F58・行動可能 F88 は本家通り。
          // カービィの下投げは投げ手のラグが 30F と最長のため硬直 0.75s (S-TH3)。
          d: { damage: 2, vx: 318, vy: -624, stun: 0.75, hits: [{ frame: 9, damage: 1.0 }, { frame: 13, damage: 1.0 }, { frame: 17, damage: 1.0 }, { frame: 21, damage: 1.0 }, { frame: 25, damage: 1.0 }, { frame: 29, damage: 1.0 }, { frame: 33, damage: 1.0 }, { frame: 37, damage: 1.0 }, { frame: 41, damage: 1.0 }, { frame: 56, damage: 1.0 }] },
      },
      donkeyKong: {
          // 前投げは存在しない (前+攻撃 = 担ぎ移行 15F)。この f エントリは fighterThrowDefOf の
          // フォールバック用で、通常投げでは使わない。値は担ぎ前投げと同じ。
          f: { damage: 12, vx: 382, vy: -663, stun: 0.55 },
          // 後ろ投げは 40° (本家 BKB60/KBG65)。横成分 680 を保ち、縦に -570 を足す。
          b: { damage: 11, vx: 680, vy: -570, stun: 0.55 },
          // 上投げは 90° (本家 BKB70/KBG50)。
          u: { damage: 9, vx: 0, vy: -820, stun: 0.6 },
          // 下投げは桜井角度 (本家 BKB60/KBG50)。速度・角度は投げ進行側で % から計算する。
          // 0% の代表値: 速度 380・角度 10° → (374, -66)。
          d: { damage: 7, vx: 374, vy: -66, stun: 0.5 },
      },
      fox: {
          // 前投げ: 本家は 4.0% (F10) + 投げ 3.0% (F11) = 7.0%・40°。
          f: { damage: 3, vx: 586, vy: -492, stun: 0.55, hits: [{ frame: 10, damage: 4.0 }] },
          // 後ろ投げ 56° (407, -604)。本家は投げ 2.0% (F10) + ブラスター 2.0%×3
          // (F16/19/22) = 8.0% だが、F16 以後の弾はリリース後のため hits では
          // 再現できない (未対応)。合計 8% は維持し、タイミングだけ旧通り F10 一括。
          b: { damage: 8, vx: 407, vy: -604, stun: 0.55 },
          // フォックスの上投げは投げ手のラグが 43F と長いため硬直 0.9s (S-TH3)。
          // 本家の上投げ→上空中がつながるための硬直 (KB 由来のヒットストゥン相当)。
          // 本家は投げ 2.0% (F7) + ブラスター 2.0%×3 (F18/21/24) = 8.0% だが、
          // 後ろ投げと同じくリリース後の弾は未対応。合計 8% を F7 一括で維持。
          // kbRate 0.0041 (KBG 110 相当。既定 0.0035 では 344% まで撃墜しなかった)
          // で中央 ~294% に調整 (SmashWiki。実測)。
          u: { damage: 8, vx: 80, vy: -880, stun: 0.95, kbRate: 0.0041 }, // S-TH3: 0% で上空中が届くよう打ち上げを強化 (旧 -820 では被害者が着地してしまう。15% の -857 でつながるため -880 に)
          // 下投げ: 本家はブラスター 2.0%×3 (F26/29/32) + 投げ 1.0% (F34) = 7.0%・60°。
          // 旧は 3.0% 単発で合計が誤っていた。
          d: { damage: 1, vx: 350, vy: -606, stun: 0.65, hits: [{ frame: 26, damage: 2.0 }, { frame: 29, damage: 2.0 }, { frame: 32, damage: 2.0 }] },
      },
      bowser: {
          // 前投げ: 本家は 12.0%・45° (C-B17)。(541, -541) は 45°・速さ 765px/s。
          f: { damage: 12, vx: 541, vy: -541, stun: 0.55 },
          // 後ろ投げ: 本家は 12.0%・45° (C-B17)。(515, -515) は 45°・速さ 728px/s。
          b: { damage: 12, vx: 515, vy: -515, stun: 0.55 },
          // 上投げ: 本家は 0.5%×7 (F21-48) + 2.0% (F49-51) + 4.0% (F57-58) +
          // 投げ 2.0% (リリース F57) = 11.5% (C-B17)。0.5% 段は F21 から 4F 間隔。
          // 角度 82° (115, -816)。
          u: { damage: 2.0, vx: 115, vy: -816, stun: 0.6, hits: [{ frame: 21, damage: 0.5 }, { frame: 25, damage: 0.5 }, { frame: 29, damage: 0.5 }, { frame: 33, damage: 0.5 }, { frame: 37, damage: 0.5 }, { frame: 41, damage: 0.5 }, { frame: 45, damage: 0.5 }, { frame: 49, damage: 2.0 }, { frame: 57, damage: 4.0 }] },
          // 下投げ: 本家は 10.0% (F35-45) + 投げ 4.0% (リリース F37) = 14.0%・50°
          // (C-B17・C-B18)。(450, -536) は 50°・速さ 700px/s。横速度は下投げリリース側で出す。
          d: { damage: 4.0, vx: 450, vy: -536, stun: 0.65, hits: [{ frame: 35, damage: 10.0 }] },
      },
      ganondorf: {
          // 前投げ: 本家は 5.0% (F11-12) + 投げ 8.0% (F13) = 13.0%・43°。
          f: { damage: 8, vx: 559, vy: -522, stun: 0.55, hits: [{ frame: 11, damage: 5.0 }] },
          // 後ろ投げ: 本家は 5.0% (F12-13) + 投げ 5.0% (F14) = 10.0%・43°。
          b: { damage: 5, vx: 532, vy: -496, stun: 0.55, hits: [{ frame: 12, damage: 5.0 }] },
          // 上投げ: 本家は 10.0% (F11-12) + 投げ 3.0% (F13) = 13.0%。
          u: { damage: 3, vx: 80, vy: -820, stun: 0.6, hits: [{ frame: 11, damage: 10.0 }] },
          // 下投げ 65° (296, -634)。
          d: { damage: 7, vx: 296, vy: -634, stun: 0.65 },
      },
      // NEW_CHARS (2026-11-15。UFD の投げ表。vx/vy/stun は既存キャラの既定値)。
      samus: {
          // 前投げ 42° (568, -512)。
          f: { damage: 10, vx: 568, vy: -512, stun: 0.55 },
          // 後ろ投げ 40° (558, -468)。
          b: { damage: 10, vx: 558, vy: -468, stun: 0.55 },
          // 上投げ: 本家は 5.0% (F15) + 投げ 7.0% (F16) = 12.0%。
          u: { damage: 7, vx: 80, vy: -820, stun: 0.6, hits: [{ frame: 15, damage: 5.0 }] },
          // 下投げ 74° (193, -673)。
          d: { damage: 8, vx: 193, vy: -673, stun: 0.65 },
      },
      falcon: {
          // 前投げ 45° (541, -541)。
          f: { damage: 7.5, vx: 541, vy: -541, stun: 0.55 },
          // 後ろ投げ 135° (515, -515)。
          b: { damage: 7.5, vx: 515, vy: -515, stun: 0.55 },
          // 上投げ 84° (86, -819)。
          u: { damage: 9, vx: 86, vy: -819, stun: 0.6 },
          // 下投げ 68° (262, -649)。
          d: { damage: 6, vx: 262, vy: -649, stun: 0.65 },
      },
      marth: {
          // 前投げ 50° (492, -586)。
          f: { damage: 4, vx: 492, vy: -586, stun: 0.55 },
          // 後ろ投げ 140° (558, -468)。
          b: { damage: 4, vx: 558, vy: -468, stun: 0.55 },
          // 上投げ 93° (-43, -823)。投げ手のラグが 32F のため硬直 0.75s (S-TH3)。
          u: { damage: 5, vx: -43, vy: -823, stun: 0.75 },
          // 下投げ 100° (-122, -689)。
          d: { damage: 4, vx: -122, vy: -689, stun: 0.65 },
      },
      yoshi: {
          // 前投げ 45° (541, -541)。
          f: { damage: 9, vx: 541, vy: -541, stun: 0.55 },
          // 後ろ投げ 45° (515, -515)。
          b: { damage: 9, vx: 515, vy: -515, stun: 0.55 },
          u: { damage: 5, vx: 80, vy: -820, stun: 0.6 },
          // 下投げ 80° (122, -689)。
          d: { damage: 4, vx: 122, vy: -689, stun: 0.65 },
      },
  };
  const FIGHTER_PUMMEL_DMG = {
      krool: 1.6, kazuya: 3.4, steve: 1.5,
      // §14-6: ピカチュウ 1.0% / カービィ 1.0% / DK 1.6% / フォックス 1.0% /
      // クッパ 1.6% / ガノン 1.6% (UFD)。リンク・マリオは未指定 = 既定 1.3%。
      pikachu: 1.0, kirby: 1.0, donkeyKong: 1.6, fox: 1.0, bowser: 1.6, ganondorf: 1.6,
  };
  /** DK の担ぎ投げ (本家 §14-6: 担ぎ前 12% / 担ぎ後 13% / 担ぎ上 12% / 担ぎ下 11%)。
      cargoCarry が立っている (運びながら投げる) ときだけこちらを使う。 */
  const CARGO_THROW_DEFS = {
      donkeyKong: {
          // 担ぎ投げの角度は本家通り (前 60° / 後 72° / 上 92° / 下 46°)。
          // 速度は通常投げと別 (本家は投げごとに BKB/KBG が違う)。上 92° は真上から
          // 2° 後ろへ傾く (vx -29)。下 46° は速度 700・セミスパイク気味の斜め下。
          f: { damage: 12, vx: 382, vy: -663, stun: 0.55 },
          b: { damage: 13, vx: 225, vy: -693, stun: 0.55 },
          u: { damage: 12, vx: -29, vy: -823, stun: 0.6 },
          d: { damage: 11, vx: 486, vy: -503, stun: 0.5 },
      },
  };
  /** 全キャラの投げフレーム (S-M4。UFD の投げ表)。
      releaseF = 投げ成立フレーム (UFD の Hitbox Active の最終値。スティーブは
      「投げ成立」の値)。actF = 行動可能フレーム = UFD Total Frames + 1。
      DK の既存値で検証済み (通常 b: 39→40、u: 43→44、d: 54→55、担ぎ f: 45→46)。
      マリオ前投げは UFD 27 → actF 28 で、SmashWiki の Interruptible 28 と一致する
      (旧「FAF 37」は誤り。SmashWiki の Animation length 42 とも別物)。
      totalF は描画用の総フレーム。UFD に投げのアニメーション長はないため actF と
      同値にしておく (throwAnim.totalF は現在どこからも読まれない)。 */
  const THROW_FRAMES = {
      mario: { f: { releaseF: 13, actF: 28, totalF: 28 }, b: { releaseF: 44, actF: 60, totalF: 60 }, u: { releaseF: 18, actF: 40, totalF: 40 }, d: { releaseF: 18, actF: 40, totalF: 40 } },
      link: { f: { releaseF: 13, actF: 38, totalF: 38 }, b: { releaseF: 14, actF: 39, totalF: 39 }, u: { releaseF: 28, actF: 50, totalF: 50 }, d: { releaseF: 24, actF: 49, totalF: 49 } },
      pikachu: { f: { releaseF: 30, actF: 44, totalF: 44 }, b: { releaseF: 26, actF: 50, totalF: 50 }, u: { releaseF: 16, actF: 36, totalF: 36 }, d: { releaseF: 21, actF: 52, totalF: 52 } }, // 下投げ解放F 29→21 (スクリプト＋DrakRoar。UFD 29 と食い違うため要確認)
      kirby: { f: { releaseF: 45, actF: 59, totalF: 59 }, b: { releaseF: 41, actF: 50, totalF: 50 }, u: { releaseF: 51, actF: 87, totalF: 87 }, d: { releaseF: 58, actF: 88, totalF: 88 } }, // 上投げ解放F 58→51 (スクリプト＋DrakRoar。UFD 58 と食い違うため要確認)
      fox: { f: { releaseF: 11, actF: 34, totalF: 34 }, b: { releaseF: 10, actF: 50, totalF: 50 }, u: { releaseF: 7, actF: 50, totalF: 50 }, d: { releaseF: 34, actF: 55, totalF: 55 } },
      krool: { f: { releaseF: 28, actF: 40, totalF: 40 }, b: { releaseF: 32, actF: 63, totalF: 63 }, u: { releaseF: 67, actF: 104, totalF: 104 }, d: { releaseF: 40, actF: 74, totalF: 74 } },
      steve: { f: { releaseF: 14, actF: 50, totalF: 50 }, b: { releaseF: 24, actF: 35, totalF: 35 }, u: { releaseF: 19, actF: 48, totalF: 48 }, d: { releaseF: 20, actF: 30, totalF: 30 } },
      kazuya: { f: { releaseF: 42, actF: 76, totalF: 76 }, b: { releaseF: 46, actF: 84, totalF: 84 }, u: { releaseF: 14, actF: 76, totalF: 76 }, d: { releaseF: 34, actF: 55, totalF: 55 } }, // 前投げ解放F 11→42 (5%+5%+投げ2%)。上投げ actF 66→76 (DrakRoar FAF 76・スクリプト 75。UFD 総F 65 と食い違うため要確認)
      bowser: { f: { releaseF: 36, actF: 59, totalF: 59 }, b: { releaseF: 19, actF: 39, totalF: 39 }, u: { releaseF: 57, actF: 75, totalF: 75 }, d: { releaseF: 37, actF: 85, totalF: 85 } },
      ganondorf: { f: { releaseF: 13, actF: 40, totalF: 40 }, b: { releaseF: 14, actF: 50, totalF: 50 }, u: { releaseF: 13, actF: 44, totalF: 44 }, d: { releaseF: 23, actF: 40, totalF: 40 } },
      samus: { f: { releaseF: 16, actF: 42, totalF: 42 }, b: { releaseF: 12, actF: 50, totalF: 50 }, u: { releaseF: 16, actF: 42, totalF: 42 }, d: { releaseF: 21, actF: 38, totalF: 38 } },
      falcon: { f: { releaseF: 13, actF: 33, totalF: 33 }, b: { releaseF: 13, actF: 46, totalF: 46 }, u: { releaseF: 14, actF: 38, totalF: 38 }, d: { releaseF: 21, actF: 40, totalF: 40 } },
      yoshi: { f: { releaseF: 15, actF: 40, totalF: 40 }, b: { releaseF: 20, actF: 44, totalF: 44 }, u: { releaseF: 13, actF: 44, totalF: 44 }, d: { releaseF: 18, actF: 44, totalF: 44 } }, // 下投げ解放F 25→18 (スクリプト＋DrakRoar。UFD 25 と食い違うため要確認)
      marth: { f: { releaseF: 15, actF: 32, totalF: 32 }, b: { releaseF: 16, actF: 45, totalF: 45 }, u: { releaseF: 13, actF: 45, totalF: 45 }, d: { releaseF: 16, actF: 43, totalF: 43 } }, // 解放F 前 18→15・後 19→16・下 20→16 (スクリプト＋DrakRoar。UFD と食い違うため要確認)。行動可能F 前 35→32・下 47→43 (DrakRoar FAF 32/43。UFD 総F 前 34・下 46 と食い違う)
  };
  /** DK の通常投げのフレーム (UFD の投げ表: リリース F / 行動可能 F / 総 F)。
      行動可能 F = 投げ終わりに動けるまでの時間。releaseF で相手を放し、actF まで
      投げ手は動けない (本家通り。旧仕様は即リリースで 2F で動けた)。 */
  const DK_THROW_FRAMES = {
      b: { releaseF: 15, actF: 40, totalF: 65 },
      u: { releaseF: 14, actF: 44, totalF: 59 },
      d: { releaseF: 19, actF: 55, totalF: 64 },
      // 前投げは存在しない (前+攻撃 = 担ぎ移行)。未使用のフォールバック。
      f: { releaseF: 15, actF: 40, totalF: 65 },
  };
  /** DK の担ぎ投げのフレーム (UFD の投げ表)。担ぎ投げは投げモーション中に KB アーマー。 */
  const CARGO_THROW_FRAMES = {
      f: { releaseF: 15, actF: 46, totalF: 64 },
      b: { releaseF: 16, actF: 43, totalF: 59 },
      u: { releaseF: 15, actF: 30, totalF: 49 },
      d: { releaseF: 17, actF: 45, totalF: 59 },
  };
  /** 投げ定義を返す。未指定は既定値 (前/後 9%、上/下 8%、硬直 0.5〜0.6 秒)。 */
  function fighterThrowDefOf(charId, dir, cargo = false) {
      if (cargo) {
          const c = CARGO_THROW_DEFS[charId]?.[dir];
          if (c)
              return c;
      }
      const t = FIGHTER_THROW_DEFS[charId]?.[dir];
      if (t)
          return t;
      if (dir === "f")
          return { damage: 9, vx: 720, vy: -260, stun: 0.55 };
      if (dir === "b")
          return { damage: 9, vx: 680, vy: -260, stun: 0.55 };
      if (dir === "u")
          return { damage: 8, vx: 80, vy: -820, stun: 0.6 };
      // 下投げ既定 (S-TH3): 打ち上げ vy -350 では被害者が 11F で着地し、投げ手が
      // 行動可能になる 22F 後には地上で硬直中の被害者に上空中が届かない (上空中の
      // 判定は攻撃側の頭部付近のため)。本家では下投げの被害者は追撃時も空中にいる
      // ため、vy -700 (滞空 ~46F)・stun 0.6s (36F) にする。マリオがこの既定を使う。
      return { damage: 8, vx: 0, vy: -700, stun: 0.65 };
  }
  /** 投げのふっとび倍率 (S-RG3 / S-TH1。本家: 投げのふっとびにもレイジと体重係数が
      掛かる。レイジは攻撃者の蓄積% (35% 開始・最大 1.1 倍)、体重係数は被害者の体重
      (sqrt(100/weight))。fighterApplyHit の式と同じ。1v1 ダメージ倍率はふっとびには掛けない) */
  function fighterThrowKbMult(grabber, victim) {
      const rage = 1 + Math.min(0.1, Math.max(0, (grabber.damage - 35) / 115) * 0.1);
      const w = (0, fighterGetCharacter)(victim.charId)?.weight ?? 100;
      return rage * Math.sqrt(100 / Math.max(50, w));
  }
  // 埋めからの抜け (本家): 蓄積 KB があればその KB で吹っ飛ぶ。なければ 12F ラグ +
  // 自動ジャンプ (抜けジャンプはキャラの通常ジャンプ速度とする。推測)。
  function fighterBuryEscape(f) {
      f.buryEscapeT = 12 / 60;
      if (f.storedKb) {
          const s = f.storedKb;
          f.storedKb = null;
          f.vx = s.vx;
          f.vy = s.vy;
          f.hitstun = s.hitstun;
          f.tumble = s.tumble;
          f.tumbleT = 0;
          f.launchVy = s.launchVy;
          f.grounded = false;
          f.groundPlatform = -1;
      }
      else if (f.grounded) {
          const c = (0, fighterGetCharacter)(f.charId);
          f.vy = c.jumpVel ?? -300;
          f.grounded = false;
          f.groundPlatform = -1;
      }
  }
  function fighterReleaseThrow(state, grabber, victim, vx, vy, dmg, stun, vInput, bury = false, staleKind) {
      victim.grabbedBy = null;
      grabber.grabbing = null;
      grabber.grabCooldown = 0.3;
      // S-D9b: 投げも陳腐化対象 (本家: 投げ・パンメルも陳腐化する)。ダメージに
      // staleMult、ふっとび速度に fighterStaleKbMult を掛け、キューに記録する。
      // 方向別の投げは別ワザとして扱う (fthrow / bthrow / uthrow / dthrow)。
      const throwStaleMult = staleKind ? fighterStaleDamageMult(grabber, staleKind) : 1;
      const throwStaleKb = staleKind ? fighterStaleKbMult(grabber, staleKind) : 1;
      if (staleKind)
          fighterPushStaleOnce(grabber, staleKind, state.frame);
      vx *= throwStaleKb;
      vy *= throwStaleKb;
      // カズヤの怒り (本家 §14-9): 怒り中は投げのダメージも ×1.1。
      // 1v1 ダメージ倍率 (本家 §1-1): 投げのダメージも ×1.2。投げの吹っ飛びは
      // 呼び出し側が投げ前の蓄積%から計算済みのため、撃墜%は変わらない。
      const total = dmg * throwStaleMult * (grabber.charId === "kazuya" && grabber.rage ? 1.1 : 1) * fighterV1DamageMult(state);
      const damageBeforeThrow = victim.damage;
      victim.damage = Math.min(999, victim.damage + total);
      grabber.dealt += total;
      victim.taken += total;
      if (victim.charId === "kazuya" && victim.rage)
          victim.rageTaken += total;
      if (bury) {
          // 埋め投げ (クルール下投げ 6%): 投げ前の%で (60+0.75p)/60 秒 埋める (本家)。
          // 打ち上げない。相手は掴んだ側の足元に立ったまま埋まる (本家と同じ)。
          // (旧: 投げ後の%を使っており約 5.4F 過大評価だった)。
          victim.buried = (60 + 0.75 * damageBeforeThrow) / 60;
          victim.vx = 0;
          victim.vy = 0;
          victim.grounded = true;
          victim.hitstun = stun;
          victim.lastHitBy = grabber.id;
          victim.flashing = 0.1;
          victim.diPending = false;
          return;
      }
      victim.vx = vx;
      victim.vy = vy;
      victim.grounded = false;
      // 投げのヒットストゥンは本家と同じくふっとび (KB) に比例する (本家式 0.4×KB、
      // バルーン頭打ち + S-HS1 再伸長つき)。旧: 固定 stun (後ろ投げ 0.55s = 33F) のため
      // 高%でも 33F で行動可能になり、復帰 (操舵+ジャンプ+上B) で助かりすぎた。
      // マリオ後ろ投げの復帰あり境界が ~333% (本家 ~200%) だった主因。
      // 速度→KB の換算は fighterApplyHit の逆算 (速度 = KB×1.0817)。stun は最低値として残す
      // (弱い投げの既定ヒットストゥンを下回らない)。埋め投げは上の早期 return で別扱い。
      victim.hitstun = Math.max(stun, fighterHitstunSeconds(Math.hypot(vx, vy) / 1.0817));
      victim.lastHitBy = grabber.id;
      victim.flashing = 0.1;
      // 投げの DI (GAME_FEEL §3/§4): タンブルする投げのみ DI が効く。投げはヒットラグが
      // 無いため、投げの瞬間のスティックで角度・速度を変える (fighterApplyDi と同じ計算。
      // LSI も含む)。タンブルしない弱い投げは DI 不可。
      if (Math.hypot(vx, vy) > 380) {
          victim.tumble = true;
          victim.tumbleT = 0;
          if (vInput)
              fighterApplyDi(victim, vInput);
      }
      // 投げはヒットラグがないため DI の最終フレームは来ない。古い予約を消す。
      victim.diPending = false;
  }
  function fighterSyncEdges(f, input) {
      f.prevAttack = !!input.attack;
      f.prevJump = !!input.jump;
      f.prevShield = !!input.shield;
      f.prevSpecial = !!input.special;
      f.prevGrab = !!input.grab;
      f.prevTaunt = !!input.taunt;
      f.prevDown = !!input.down;
      f.prevLeft = !!input.left;
      f.prevRight = !!input.right;
      f.prevUp = !!input.up;
  }
  /** 受け身が成立するまでの時間 (秒)。ファイターが 11F 以内に地面・壁・天井に
      当たる場合、その時間を返す。当たらない場合は Infinity。
      シールドを押したとき、受け身が成立しそうなら空中回避より受け身を優先する
      (本家と同じく、着地直前のシールドは受け身になる。空中回避のヒットストゥン
      キャンセルが 13F から出せるため、優先順位を付けないとタンブル中の受け身が
      ほぼ不可能になってしまう)。 */
  function fighterTimeToSurface(f, state) {
      let best = Infinity;
      const g = FIGHTER_GRAVITY * (0, fighterGetCharacter)(f.charId).gravity;
      for (const p of state.platforms) {
          // 一方通行の足場は上から乗る (着地・受け身の対象) が、壁・天井は素通りする。
          // 旧仕様は oneWay を丸ごと無視したため、足場へ落ちる直前のシールドが
          // 受け身にならず空中回避 (ヒットストゥンキャンセル) になって場外へ飛んだ
          // (ボウザー L4)。地面の計算だけ oneWay にも適用する。
          const overlapX = f.x + f.w > p.x && f.x < p.x + p.w;
          const overlapY = f.y + f.h > p.y && f.y < p.y + p.h;
          if (overlapX && overlapY)
              return 0; // すでに壁・天井に接している
          // 地面 (上から乗る): 横が重なっていて、下へ向かっている (上昇中は戻ってくる時間も含む)
          if (overlapX && f.y + f.h <= p.y) {
              const dist = p.y - (f.y + f.h);
              const disc = f.vy * f.vy + 2 * g * dist;
              const t = (-f.vy + Math.sqrt(Math.max(0, disc))) / g;
              if (t >= 0)
                  best = Math.min(best, t);
          }
          if (p.oneWay)
              continue; // 壁・天井は一方通行を素通りする
          // 壁 (横から当たる): 縦が重なっていて、壁へ向かっている
          if (overlapY) {
              if (f.vx > 0 && f.x + f.w <= p.x) {
                  const t = (p.x - (f.x + f.w)) / f.vx;
                  if (t >= 0)
                      best = Math.min(best, t);
              }
              else if (f.vx < 0 && f.x >= p.x + p.w) {
                  const t = ((p.x + p.w) - f.x) / -f.vx;
                  if (t >= 0)
                      best = Math.min(best, t);
              }
          }
          // 天井 (下から当たる): 横が重なっていて、上へ向かっている。
          // 重力で止まる前に届かない場合は当たらない。
          if (overlapX && f.y >= p.y + p.h && f.vy < 0) {
              const dist = f.y - (p.y + p.h);
              const rise = (f.vy * f.vy) / (2 * g);
              if (dist <= rise) {
                  const t = (-f.vy - Math.sqrt(Math.max(0, f.vy * f.vy - 2 * g * dist))) / g;
                  if (t >= 0)
                      best = Math.min(best, t);
              }
          }
      }
      return best;
  }
  //** 壁に接しているか。戻り値は壁ジャンプで押し出す方向 (壁が右側なら -1、左側なら +1)。
  //    本家の壁ジャンプと同じく、壁に張り付いた状態でジャンプすると壁から離れる方向へ跳ぶ。 */
  function fighterWallSide(f, state) {
      if (f.grounded)
          return 0;
      for (const p of state.platforms) {
          if (p.oneWay)
              continue;
          const overlapY = f.y + f.h > p.y + 4 && f.y < p.y + p.h - 4;
          if (!overlapY)
              continue;
          // ファイターの右側が壁に接している → 左へ跳ぶ
          if (f.x + f.w >= p.x - 2 && f.x + f.w <= p.x + 10)
              return -1;
          // ファイターの左側が壁に接している → 右へ跳ぶ
          if (f.x <= p.x + p.w + 2 && f.x >= p.x + p.w - 10)
              return 1;
      }
      return 0;
  }
  /**
   * 同時 KO のサドンデス移行 (§42 GAME SET ガード)。
   * 決着が付いたのと同じティックで勝者側もストック 0 になった場合、本家通り
   * サドンデスへ移行する。最初の KO を取り消し (ストック・KO 数・KO イベントを
   * 戻す)、両者をスポーンに戻して 300% にする (時間切れの同点時と同じ初期化)。
   */
  function fighterStartSuddenDeathFromSimultaneousKO(state, second) {
      const loser = state.fighters.find((g) => g.id !== second.id);
      if (!loser)
          return;
      // 最初の KO を取り消す。
      loser.stocks += 1;
      loser.koCount = Math.max(0, loser.koCount - 1);
      // 撃墜数も戻す (P1)。最初の KO で加算された killer の kos を 1 戻す。
      if (loser.lastHitBy != null && loser.lastHitBy !== loser.id) {
          const killer = state.fighters.find((o) => o.id === loser.lastHitBy);
          if (killer)
              killer.kos = Math.max(0, killer.kos - 1);
      }
      else {
          // 自滅数も戻す (138)。最初の KO が自滅だった場合、sds を 1 戻す。
          const li = state.fighters.indexOf(loser);
          state.sds[li] = Math.max(0, state.sds[li] - 1);
      }
      for (let i = state.koEvents.length - 1; i >= 0; i--) {
          if (state.koEvents[i].fighter === loser.id) {
              state.koEvents.splice(i, 1);
              break;
          }
      }
      state.winner = null;
      state.finishing = 0;
      state.finishingFrame = 0;
      state.slowmoT = 0;
      state.timeoutWin = false;
      // サドンデス開始 (時間切れの同点時と同じ)。
      state.suddenDeath = true;
      state.suddenDeathT = 0;
      state.blastScale = 1;
      state.bobOmbNextT = SUDDEN_DEATH_BOBOMB_FIRST_S;
      state.shake = 1;
      state.shakeKind = "large";
      // 両者をスポーンに戻す (両方ブラスト外にいるため)。復活リセットと同じ要領で
      // 状態を整え、サドンデス開始の 300% にする。
      const stage = fighterGetStage(state.stageId);
      for (const f of state.fighters) {
          const spawn = stage.spawns[f.id - 1];
          f.x = spawn.x;
          f.y = spawn.y - f.h;
          f.vx = 0;
          f.vy = 0;
          f.damage = 300;
          f.hitstun = 0;
          f.flashing = 0;
          f.attack = null;
          f.smashCharge = null;
          f.dodge = null;
          f.punchCharging = false;
          f.punchCharge = 0;
          f.helpless = false;
          f.ledge = null;
          f.ledgeGrabs = 0;
          f.ledgeRegrabs = 0;
          f.ledgeGrabbed = false;
          f.respawn = 0;
          f.invuln = FIGHTER_RESPAWN_INVULN;
          f.grounded = false;
          f.groundPlatform = -1;
          f.fastFall = false;
          f.landingLag = 0;
          f.meteorSlam = false;
          f.tumble = false;
          f.tumbleT = 0;
          f.grabbedBy = null;
          f.grabbing = null;
          if (f.commandGrab)
              fighterReleaseCommandGrab(state, f);
      }
  }
  /** 1 フレームぶん進める。外部からは fighterStepMatch() を推奨。 */
  function fighterTickOnce(state, inputs) {
      const stage = fighterGetStage(state.stageId);
      state.frame += 1;
      state.time += FIGHTER_STEP;
      // 変形を進める (フォーム境界で足場を差し替える。カウントダウン中は
      // fightTime が止まるため変化しない)。動く足場の前に呼ぶこと。
      fighterUpdateStageTransform(state);
      // 動く足場を進める (カウントダウン中は fightTime が止まるため静止)
      fighterUpdateMovingPlatforms(state);
      if (state.koZoom) {
          state.koZoom.t -= FIGHTER_STEP;
          if (state.koZoom.t <= 0)
              state.koZoom = null;
      }
      // スペシャルズーム (NEW_CHARS N11): ファルコンパンチのヒット時の演出タイマー。
      if (state.specialZoom) {
          state.specialZoom.t -= FIGHTER_STEP;
          if (state.specialZoom.t <= 0)
              state.specialZoom = null;
      }
      // フィニッシュズーム・ヒットズーム (CAMERA §33)。
      if (state.finishZoom) {
          state.finishZoom.t -= FIGHTER_STEP;
          if (state.finishZoom.t <= 0)
              state.finishZoom = null;
      }
      if (state.hitZoom) {
          state.hitZoom.t -= FIGHTER_STEP;
          if (state.hitZoom.t <= 0)
              state.hitZoom = null;
      }
      // シェイクの減衰 (CAMERA §33 / C1): エンジンで減衰させる (4.8/秒。旧 UI 減衰 0.08/フレームと同じ速度)。
      // オンラインはサーバ (server.js の移植エンジン) が同じ fighterTickOnce を回すため、
      // サーバ側の shake もここで減衰する (C1 の根本修正。UI 側の減衰は二重になるため廃止)。
      state.shake = Math.max(0, state.shake - FIGHTER_STEP * 4.8);
      if (state.finishing > 0) {
          state.finishing -= FIGHTER_STEP;
          if (state.finishing <= 0) {
              state.over = true;
              state.finishing = 0;
          }
      }
      // カウントダウン中はファイターを動かさない
      if (state.countdown > 0) {
          state.countdown = Math.max(0, state.countdown - FIGHTER_STEP);
          if (state.countdown === 0)
              state.goTimer = 0.8;
          return;
      }
      if (state.goTimer > 0)
          state.goTimer = Math.max(0, state.goTimer - FIGHTER_STEP);
      state.fightTime += FIGHTER_STEP;
      for (const f of state.fighters) {
          const input = inputs[f.id - 1] ?? FIGHTER_EMPTY_INPUT;
          const char = (0, fighterGetCharacter)(f.charId);
          f.attackCooldown = Math.max(0, f.attackCooldown - FIGHTER_STEP);
          // やられポーズの保持 (本家 B-2 の 6 つ目): ヒットストップ中は
          // ヒットストゥンを減らさない (止まっている間は姿勢が変わらない)。
          if (f.hitlag <= 0)
              f.hitstun = Math.max(0, f.hitstun - FIGHTER_STEP);
          // パリィ禁止タイマーもシールドストゥンと並行して減らす (本家: ストゥン終了 +3F まで禁止)。
          if (f.hitlag <= 0)
              f.parryLockout = Math.max(0, f.parryLockout - FIGHTER_STEP);
          // SDI 逓増の途切れ (S-SDI2): ヒットストゥン・ヒットラグ・タンブル・DI 予約が
          // 全て無い状態が 0.25 秒続いたら、連続ヒット数をリセットする (コンボ終了)。
          // ラピッドジャブのヒット間の短い隙 (数F) ではリセットされない。
          if (f.sdiHitCount > 0 && f.hitstun <= 0 && f.hitlag <= 0 && !f.tumble && !f.diPending) {
              f.sdiFreeT += FIGHTER_STEP;
              if (f.sdiFreeT > 0.25) {
                  f.sdiHitCount = 0;
                  f.sdiFreeT = 0;
              }
          }
          else {
              f.sdiFreeT = 0;
          }
          f.invuln = Math.max(0, f.invuln - FIGHTER_STEP);
          // シールドストゥン (S-SH1): hitstun と並行して減らす。0 になればシールド解除可。
          if (f.shieldStunT > 0)
              f.shieldStunT = Math.max(0, f.shieldStunT - FIGHTER_STEP);
          // 崖つかみ無敵の遅延 (L-1): 2F 経ったら無敵を付ける。崖を離れていたら付けない。
          if (f.ledgeInvulnDelayT > 0) {
              f.ledgeInvulnDelayT = Math.max(0, f.ledgeInvulnDelayT - FIGHTER_STEP);
              if (f.ledgeInvulnDelayT <= 0) {
                  if (f.ledge && f.ledgeInvulnAmt > 0)
                      f.invuln = Math.max(f.invuln, f.ledgeInvulnAmt);
                  f.ledgeInvulnAmt = 0;
              }
          }
          // 壁受け身ジャンプの受付窓 (T-2): 5F で切れる。
          if (f.wallTechJumpT > 0)
              f.wallTechJumpT = Math.max(0, f.wallTechJumpT - FIGHTER_STEP);
          // 被弾フラッシュもヒットストップ中は減らさない (同上)。
          if (f.hitlag <= 0)
              f.flashing = Math.max(0, f.flashing - FIGHTER_STEP);
          f.parryFlash = Math.max(0, f.parryFlash - FIGHTER_STEP);
          f.grabImmune = Math.max(0, f.grabImmune - FIGHTER_STEP);
          f.diFlashT = Math.max(0, f.diFlashT - FIGHTER_STEP);
          f.ledgeAnimT = Math.max(0, f.ledgeAnimT - FIGHTER_STEP);
          // 空中滞在時間 (GAME_FEEL §4: 崖無敵式の a)。着地で 0 に戻し、崖の再つかみ回数もリセットする。
          if (f.grounded) {
              f.airT = 0;
              f.ledgeRegrabs = 0;
              f.ledgeGrabbed = false;
              f.tetherGrabs = 0;
              f.launchSpeed = 0;
          }
          else
              f.airT += FIGHTER_STEP;
          f.jumpBuffer = Math.max(0, f.jumpBuffer - FIGHTER_STEP);
          f.grabCooldown = Math.max(0, f.grabCooldown - FIGHTER_STEP);
          f.grabWhiff = Math.max(0, f.grabWhiff - FIGHTER_STEP);
          f.pummelCd = Math.max(0, f.pummelCd - FIGHTER_STEP);
          f.ledgeCooldown = Math.max(0, f.ledgeCooldown - FIGHTER_STEP);
          f.shieldDrop = Math.max(0, f.shieldDrop - FIGHTER_STEP);
          f.parryWindow = Math.max(0, f.parryWindow - FIGHTER_STEP);
          const sbWas = f.shieldBreak;
          f.shieldBreak = Math.max(0, f.shieldBreak - FIGHTER_STEP);
          // シールドブレイク中のマッシュ (本家: 1 入力で -3F。ふらふらから早く復帰)。
          if (f.shieldBreak > 0) {
              const mashSb = (input.attack && !f.prevAttack) || (input.jump && !f.prevJump) || (input.special && !f.prevSpecial) || (input.shield && !f.prevShield) ||
                  (input.left && !f.prevLeft) || (input.right && !f.prevRight) || (input.up && !f.prevUp) || (input.down && !f.prevDown);
              if (mashSb)
                  f.shieldBreak = Math.max(0, f.shieldBreak - 3 / 60);
          }
          // ブレイク終了でシールドは 75% まで回復 (本家 shield_reset = 37.5/50)。
          if (sbWas > 0 && f.shieldBreak <= 0)
              f.shield = Math.max(f.shield, 75);
          const buriedWas = f.buried;
          f.buried = Math.max(0, f.buried - FIGHTER_STEP);
          // 埋め時間の自然終了 (本家: 抜けると 12F 動けず、地上なら少し飛び出す)。
          // もがきで 0 になった場合は埋まりブロック側で同じ処理をする。
          // 蓄積 KB があれば抜けた瞬間に適用される。
          if (buriedWas > 0 && f.buried <= 0)
              fighterBuryEscape(f);
          const crumpleWas = f.crumple;
          // クランプルはヒットストップ中は減らさない (本家: 30F ヒットラグ + 61F
          // クランプル = FAF 92)。ヒットストゥンと同じゲート (hitlag <= 0)。
          if (f.hitlag <= 0)
              f.crumple = Math.max(0, f.crumple - FIGHTER_STEP);
          // クランプル終了 (本家: 終了後は受け身ミス状態。地上ならダウン、空中ならそのまま行動可)。
          if (crumpleWas > 0 && f.crumple <= 0 && f.grounded) {
              f.downed = ((0, fighterGetCharacter)(f.charId).downTimeF ?? 220) / 60;
          }
          f.cargoArmorT = Math.max(0, f.cargoArmorT - FIGHTER_STEP);
          f.buryEscapeT = Math.max(0, f.buryEscapeT - FIGHTER_STEP);
          f.footstoolT = Math.max(0, f.footstoolT - FIGHTER_STEP);
          f.footstoolLockout = Math.max(0, f.footstoolLockout - FIGHTER_STEP);
          f.balloonT = Math.max(0, f.balloonT - FIGHTER_STEP);
          f.tauntT = Math.max(0, f.tauntT - FIGHTER_STEP);
          // カズヤのデモンズラース (K-NEW-4。UFD: 横挑発の攻撃判定。F18 6%・F31 3%・
          // F47 6%・総 89F。判定は前方 50px・半径 42 の円で近似。F62 の 4 段目は
          // 出典のダメージが 3 値のみのため未実装。被弾中は発火しない)。
          if (f.charId === "kazuya" && f.tauntT > 0 && f.hitstun <= 0) {
              const tauntFrame = Math.floor((89 / 60 - f.tauntT) * 60);
              const tauntHits = [18, 31, 47];
              const tauntDmg = [6, 3, 6];
              const tidx = f.tauntHitIdx ?? 0;
              if (tidx < tauntHits.length && tauntFrame >= tauntHits[tidx]) {
                  f.tauntHitIdx = tidx + 1;
                  const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge);
                  if (victim) {
                      const cx = f.x + f.w / 2 + f.facing * 50;
                      const cy = f.y + f.h * 0.5;
                      if (fighterCircleHitsBox(cx, cy, 42, victim)) {
                          const vInput = inputs[victim.id - 1] ?? FIGHTER_EMPTY_INPUT;
                          fighterApplyHit(state, f, victim, {
                              damage: tauntDmg[tidx], baseKb: 260, growthKb: 2.8, lift: 120,
                              dir: f.facing, x: cx, y: cy, heavy: tidx === 2,
                              crouch: victim.grounded && !!vInput.down,
                              angleDeg: 361,
                          });
                      }
                  }
              }
          }
          f.landingLag = Math.max(0, f.landingLag - FIGHTER_STEP);
          f.dropThrough = Math.max(0, f.dropThrough - FIGHTER_STEP);
          // §38 T-1: ヒットストップ中は受け身バッファが減らない (本家: ヒットストップ中
          // に押した受け身は、ヒットストップが明けてからの 11F の窓として残る)。
          if (f.hitlag <= 0)
              f.techBuffer = Math.max(0, f.techBuffer - FIGHTER_STEP);
          f.techLockout = Math.max(0, f.techLockout - FIGHTER_STEP);
          f.techFlash = Math.max(0, f.techFlash - FIGHTER_STEP);
          f.techLockT = Math.max(0, f.techLockT - FIGHTER_STEP);
          f.ledgeClimbLockT = Math.max(0, f.ledgeClimbLockT - FIGHTER_STEP);
          f.attackBuffer = Math.max(0, f.attackBuffer - FIGHTER_STEP);
          f.shieldBuffer = Math.max(0, f.shieldBuffer - FIGHTER_STEP);
          f.grabBuffer = Math.max(0, f.grabBuffer - FIGHTER_STEP);
          f.specialBuffer = Math.max(0, f.specialBuffer - FIGHTER_STEP);
          // 壁スプラット (本家 §1 / P1): スプラットが終わったら反射速度で跳ね返る。
          // 残りヒットストゥンは ×0.8 (地上メテオには適用されないが、壁・天井は対象)。
          // バウンド後 18F は空中回避不可 (受け身は可)。
          if (f.wallSplatT > 0) {
              f.wallSplatT = Math.max(0, f.wallSplatT - FIGHTER_STEP);
              if (f.wallSplatT <= 0) {
                  f.vx = f.bounceVx;
                  f.vy = f.bounceVy;
                  f.bounceVx = 0;
                  f.bounceVy = 0;
                  f.hitstun *= 0.8;
                  f.bounceLockT = 18 / 60;
              }
          }
          f.bounceLockT = Math.max(0, f.bounceLockT - FIGHTER_STEP);
          // ヨッシーの二段ジャンプアーマーの有効時間 (NEW_CHARS N4)と
          // サムスのボムのモーフボール状態 (NEW_CHARS N12) を減らす。
          f.djArmorT = Math.max(0, f.djArmorT - FIGHTER_STEP);
          f.samusBallT = Math.max(0, f.samusBallT - FIGHTER_STEP);
          // サムスのチャージショットのため前ラグ (C-SA8: ため状態に入るまで 13F)。
          f.samusPreChargeT = Math.max(0, f.samusPreChargeT - FIGHTER_STEP);
          // DK ジャイアントパンチのキャンセル後隙 (シールド 4F / 空中ジャンプ 5F)。
          f.punchCancelT = Math.max(0, f.punchCancelT - FIGHTER_STEP);
          // リンクの弓矢のため前ラグ (C-L3: ため状態に入るまで 15F)。
          f.linkBowPreChargeT = Math.max(0, f.linkBowPreChargeT - FIGHTER_STEP);
          // ファイアブレスの劣化回復 (C-B15。本家: 700F 吐かなければ回復)。
          // 吐いている間は減らない (吐いている間は攻撃処理側で熱をためる)。
          if (f.breathHeat > 0 && !(f.attack?.behavior === "tornado" && f.charId === "bowser")) {
              f.breathHeat = Math.max(0, f.breathHeat - FIGHTER_STEP / (700 / 60));
          }
          // マリオの F.L.U.D.D. のため前ラグ (C-MA1: ため状態に入るまで 19F)。
          f.fluddPreChargeT = Math.max(0, f.fluddPreChargeT - FIGHTER_STEP);
          // マルスのカウンター遅延反撃 (C-M12): 21F フリーズと同時に減り、
          // 0 になったら反撃ダメージを入れる。タイマー欄はヒットストップ中も
          // 進むため、フリーズ明けちょうどにダメージが入る。
          if (f.counterPending && f.counterPendingT > 0) {
              f.counterPendingT = Math.max(0, f.counterPendingT - FIGHTER_STEP);
              if (f.counterPendingT <= 0) {
                  const cp = f.counterPending;
                  f.counterPending = null;
                  const victim = state.fighters.find((o) => o.id === cp.victimId);
                  if (victim && victim.stocks > 0 && victim.respawn <= 0) {
                      fighterApplyHit(state, f, victim, {
                          damage: cp.damage, baseKb: cp.baseKb, growthKb: cp.growthKb, lift: cp.lift,
                          dir: cp.dir, x: cp.x, y: cp.y, heavy: true, noCounter: true, staleKind: "downB",
                          ignoreArmor: true,
                      });
                  }
              }
          }
          // ---- 入力バッファ (本家は 9F = 0.15s。GAME_FEEL §2): 攻撃・シールド・つかみのエッジを覚える。
          // 硬直・ヒットラグ・着地隙の最中に押された入力も、明けた瞬間に実行される。
          // ホールドバッファ: 押しっぱなしの入力も 9F 窓で発火する。押している間は
          // 「まだ発火していない」限りバッファを立て直す。発火した入力 (holdUsed*) は
          // ボタンを離すまで立て直さない (本家と同じく 1 回だけ。連打・連続回避にならない)。
          if (input.attack && !f.prevAttack) {
              f.attackBuffer = 0.15;
              f.attackEdgeAt = state.fightTime;
              f.holdUsedAttack = false;
          }
          else if (input.attack && !f.holdUsedAttack)
              f.attackBuffer = 0.15;
          if (input.shield && !f.prevShield) {
              f.shieldBuffer = 0.15;
              f.holdUsedShield = false;
          }
          else if (input.shield && !f.holdUsedShield)
              f.shieldBuffer = 0.15;
          if (input.grab && !f.prevGrab) {
              f.grabBuffer = 0.15;
              f.holdUsedGrab = false;
          }
          else if (input.grab && !f.holdUsedGrab)
              f.grabBuffer = 0.15;
          // 必殺技の入力バッファ (P1): 攻撃・シールド・つかみと同じ 9F + ホールドバッファ。
          if (input.special && !f.prevSpecial) {
              f.specialBuffer = 0.15;
              f.holdUsedSpecial = false;
          }
          else if (input.special && !f.holdUsedSpecial)
              f.specialBuffer = 0.15;
          if (f.tumble)
              f.tumbleT += FIGHTER_STEP;
          // スーパーアーマー (本家 §14-3) の backstop: 攻撃していない間は f.armor を消す。
          // 攻撃中は進行側で毎ティック窓を計算して立てる。
          if (!f.attack)
              f.armor = null;
          // カズヤのコマンド入力 (本家 §14-9): 方向の変化をテンキー式コードで履歴に残す。
          // 623 (→↓↘) が揃ったらクロウチダッシュ (風神ステップ) を発動する。
          if (f.charId === "kazuya" && f.respawn <= 0 && f.stocks > 0) {
              const code = fighterDirCodeOf(input, f.facing);
              const last = f.cmdHistory[f.cmdHistory.length - 1];
              if (!last || last.code !== code) {
                  f.cmdHistory.push({ code, t: state.fightTime });
                  if (f.cmdHistory.length > 16)
                      f.cmdHistory.shift();
                  // 623 が揃った: 地上で行動できる状態ならクロウチダッシュ (総 19F)。
                  // 本家は最初の → 入力から 12F 以内のモーション。部分列照合のため
                  // 623・63・323・6236・63236・全回転でも出る (本家。196Z3 追加2)。
                  // キーボードでは ↓ を素通りして →↘ (D → D+S) になるため [6, 3] も
                  // 部分列に含まれる。持ちっぱなしの → (12F より前) は窓外で出ない。
                  if (code === 3 && f.grounded && !f.attack && !f.dodge && f.hitstun <= 0 && f.landingLag <= 0 && f.jumpSquat <= 0 && f.crouchDashT <= 0 &&
                      fighterMatchCmdSubsequence(f, 12 / 60, state.fightTime)) {
                      f.crouchDashT = 19 / 60;
                  }
              }
              // 0.5 秒より古い履歴は捨てる。
              while (f.cmdHistory.length > 0 && state.fightTime - f.cmdHistory[0].t > 0.5)
                  f.cmdHistory.shift();
              // 怒り (本家 §14-9): 100% 以上で発動 (1 ストックに 1 回)。全ダメージ ×1.1。
              if (!f.rage && !f.rageUsed && f.damage >= 100) {
                  f.rage = true;
                  f.rageTaken = 0;
                  f.rageMissed = 0;
              }
              // 怒りの終了 (本家式): (外したレイジドライブ数×110) + (怒り中の被ダメージ×17.6) ≥ 650。
              // 17.6 は 1v1 の値 (旧 11.22 はダブルス用で誤り)。0 回外しなら 36.93% の被ダメージで終わる。
              if (f.rage && (f.rageMissed * 110) + (f.rageTaken * 17.6) >= 650) {
                  f.rage = false;
                  f.rageUsed = true;
                  f.rageTaken = 0;
                  f.rageMissed = 0;
              }
          }
          // しゃがみ継続時間 (196Z3): 地上で下を押し続けている間だけ増える。
          // 旧仕様はカズヤ専用ブロックの内側にあり、カズヤ以外は下入力 30F 保持
          // しても crouchT が 0 のままだった (しゃがみ判定・しゃがみキャンセル・
          // 状態別ハートボックスが全キャラで死んでいた)。全キャラで数える。
          // しゃがみを離した時刻も覚える (魔神拳用。本家 §14-9: 解除から 19F 以内に
          // ニュートラル A で起き上がり攻撃。しゃがみ中の A ではない)。
          // uncrouchAt はカズヤしか読まないため、他キャラで立っても無害。
          if (f.grounded && input.down)
              f.crouchT += FIGHTER_STEP;
          else {
              if (f.grounded && f.crouchT > 0)
                  f.uncrouchAt = state.fightTime;
              f.crouchT = 0;
          }
          if (f.grounded) {
              f.tumble = false;
              f.tumbleT = 0;
              f.techBuffer = 0;
              f.diPending = false;
          }
          if (f.stocks <= 0)
              continue;
          if (f.respawn > 0) {
              f.respawn = Math.max(0, f.respawn - FIGHTER_STEP);
              if (f.respawn === 0) {
                  f.koKind = null; // 復活完了 (KO 種別をクリア)
                  // 復活台 (S-RP2。本家): 復活したら台の上で最大 5 秒待機できる。
                  // 復活無敵はフル 2.0 秒で付く (§32/§49B)。台の上では待機時間に
                  // 応じて短縮される値 (S-RP3: 最初の 120F は減衰なし、以後 0.5 倍で
                  // 減り最小 1.0 秒) を invuln に持ち、降りた後の無敵になる。
                  // 台ブロックが次ティックから動く。
                  f.platformT = 5.0;
                  f.platformWaited = 0;
                  f.invuln = Math.max(f.invuln, FIGHTER_RESPAWN_INVULN);
              }
              fighterSyncEdges(f, input);
              continue;
          }
          // ---- 復活台 (S-RP2。本家): KO 後、台の上で最大 5 秒待機できる。
          // 台の上では無敵。方向・ジャンプ・攻撃・必殺・シールド・つかみで降りる。
          // 降りた後の無敵は待機時間で短縮されるが、最初の 120F (2 秒) は減衰しない
          // (S-RP3 / 本家: 120F − max(0, 待機F − 120F) × 0.5、最小 60F)。
          // 5 秒放置で自動的に降りる (無敵 1.0 秒)。台の描画は V-RP1 (UI 側)。
          if (f.platformT > 0) {
              f.platformT = Math.max(0, f.platformT - FIGHTER_STEP);
              f.platformWaited += FIGHTER_STEP;
              // 台の上では無敵。invuln には「今降りた場合の残り無敵」を直接入れる。
              // 台ブロックは continue で通常の減衰を飛ばすため、max() だと 2.0 のまま
              // 減らない。降りる瞬間も同じ値。
              f.invuln = Math.max(1.0, FIGHTER_RESPAWN_INVULN - Math.max(0, f.platformWaited * 60 - 120) * 0.5 / 60);
              f.vx = 0;
              f.vy = 0;
              const drop = input.left || input.right || input.up || input.down ||
                  (input.jump && !f.prevJump) || (input.attack && !f.prevAttack) ||
                  (input.special && !f.prevSpecial) || (input.shield && !f.prevShield) ||
                  (input.grab && !f.prevGrab);
              if (drop || f.platformT <= 0) {
                  f.platformT = 0;
                  f.invuln = Math.max(f.invuln, Math.max(1.0, FIGHTER_RESPAWN_INVULN - Math.max(0, f.platformWaited * 60 - 120) * 0.5 / 60));
              }
              fighterSyncEdges(f, input);
              continue;
          }
          if (f.hitlag > 0) {
              f.hitlag = Math.max(0, f.hitlag - FIGHTER_STEP);
              // SDI (本家 §9): ヒットストップの 2F 目以降、新しいスティック方向でずらす。
              // EWGF (本家 §14-9) は SDI 禁止 (sdiBlocked が立っている間は SDI できない)。
              if ((f.diPending || f.shieldSdi) && !f.sdiBlocked) {
                  f.sdiTick++;
                  fighterApplySdi(f, input, state);
              }
              // ヒットストップが明けたら揺れも止める。明ける瞬間が DI の最終フレーム
              // (本家 §9): そのティックのスティックでふっとばし角度・速度を変える。
              if (f.hitlag <= 0) {
                  f.hitShake = 0;
                  // ASDI (S-ASDI): 電気等の技なら、DI 適用前に保持方向へ自動シフトする。
                  // ふっとばし角度を DI 適用前の速度から読むため、fighterApplyDi より先に呼ぶ。
                  // sdiBlocked を false にする前 (EWGF は ASDI も禁止のため) に判定する。
                  if (f.asdiPending) {
                      fighterApplyAsdi(f, input);
                      f.asdiPending = false;
                  }
                  // シールド ASDI (S-SH4 / 本家 §9): ヒットラグ明けのシールド反動初Fに、
                  // 保持している横方向へシールド SDI の半分の距離 (4px) だけ自動シフトする。
                  // シールド SDI のフラグもここで消す (シールド中は DI を適用しないため
                  // diPending は立てない — ふっとばし角度を変えてはいけない)。
                  if (f.shieldAsdi) {
                      const sdir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
                      if (sdir !== 0)
                          f.x += sdir * 4 * fighterSdiMagMult(f);
                      f.shieldAsdi = false;
                  }
                  f.shieldSdi = false;
                  f.sdiBlocked = false;
                  if (f.diPending) {
                      fighterApplyDi(f, input);
                      f.diPending = false;
                  }
              }
              // §38 T-1: ヒットストップ中に押したシールドは受け身の予約になる (本家:
              // Ultimate はヒットストップ中の受け身入力をバッファする)。fighterSyncEdges が
              // エッジを消費する前に予約する。ヒットストップ中はバッファが減らない
              // (タイマー減衰を hitlag 中は止めてある) ため、11F の窓が残る。
              if (input.shield && !f.prevShield && !f.grounded && (f.hitstun > 0 || f.tumble) && f.techLockout <= 0) {
                  f.techBuffer = 11 / 60;
              }
              fighterSyncEdges(f, input);
              continue;
          }
          // ---- つかまれている ----
          if (f.grabbedBy != null) {
              const grabber = state.fighters.find((o) => o.id === f.grabbedBy);
              // コマンドつかみ (本家 §14-4) は grabbing ではなく commandGrab で保持する。
              const cg = grabber?.commandGrab?.target === f.id ? grabber.commandGrab : null;
              if (!grabber || (grabber.grabbing !== f.id && !cg)) {
                  f.grabbedBy = null;
              }
              else {
                  // 投げモーション中はもがきで抜けられない (本家: 投げが始まったら確定。
                  // 担ぎ移行 (transition) は投げではないのでもがき可)。
                  const inThrow = !!grabber.throwAnim && !grabber.throwAnim.transition;
                  if (!inThrow) {
                      f.grabTimer -= FIGHTER_STEP;
                      f.grabElapsed += FIGHTER_STEP;
                      // もがき (GAME_FEEL §3: 本家式。スティック方向入力 −8F、ボタン入力 −14.4F。
                      // 切り捨て。最低 19F (つかみ開始から 19F 経つまでは抜けられない。
                      // タイマーの下限で止めるのではなく経過時間で判定する。
                      // 下限クランプだと連打のたびにタイマーが 19F に戻って永久に抜けなくなる)。
                      // コマンドつかみは基本もがき不可 (grabTimer 999) だが、空中フレイムチョークだけ
                      // 0.8 秒でもがきで抜けられる (本家 §14-4)。
                      if (!cg || f.grabTimer < 900) {
                          const mashDir = (input.left && !f.prevLeft) || (input.right && !f.prevRight) || (input.up && !f.prevUp) || (input.down && !f.prevDown);
                          const mashBtn = (input.attack && !f.prevAttack) || (input.jump && !f.prevJump) || (input.special && !f.prevSpecial) || (input.shield && !f.prevShield);
                          if (mashDir)
                              f.grabTimer -= 8 / 60;
                          if (mashBtn)
                              f.grabTimer -= 14.4 / 60;
                      }
                  }
                  // コマンドつかみで上に運ぶ技 (フライングスラム / ダークダイブ / ヘヴンズドア /
                  // レイジドライブ) は相手を掴んだ側の上に重ねる (ダークダイブの既存の配置と同じ)。
                  // それ以外 (フレイムチョーク / 地獄門 / 通常つかみ) は正面に抱える。
                  const cgBeh = cg && grabber.attack ? (grabber.attack.behavior ?? fighterBehaviorOf(grabber, grabber.attack.kind)) : null;
                  const cgAbove = !!cg && (cgBeh === "flyingSlam" || cgBeh === "darkDive" || cgBeh === "heavensDoor" || grabber.attack?.kind === "rageDrive");
                  if (cgAbove) {
                      f.x = grabber.x + grabber.w / 2 - f.w / 2;
                      f.y = grabber.y - 6;
                  }
                  else {
                      f.x = grabber.x + grabber.w / 2 + grabber.facing * 34 - f.w / 2;
                      // カーゴキャリー中は相手を背中に乗せる (本家と同じ)。それ以外は正面に抱える。
                      if (grabber.cargoCarry) {
                          f.x = grabber.x + grabber.w / 2 - grabber.facing * 34 - f.w / 2;
                          // 背中に乗せた相手は掴んだ側と同じ向きを向く (本家: カーゴで運ばれる
                          // 相手は DK と同じ方向を向く)。向きが逆だと、壁受け身後の崖つかみで
                          // 後ろ向きの 0.6倍範囲しか使えず、崖に届かない。
                          f.facing = grabber.facing;
                      }
                      // つかまれた相手の足を掴んだ側の足に合わせる (同じ地面に立たせる)。
                      // 以前は grabber.y + 4 だったため、背の高い相手ほど足場に深く食い込み、
                      // 投げ解放時の横からの押し出しでステージ端までテレポートしていた。
                      f.y = grabber.y + grabber.h - f.h;
                  }
                  f.vx = 0;
                  f.vy = 0;
                  if (!inThrow && f.grabTimer <= 0 && f.grabElapsed >= 19 / 60) {
                      f.grabbedBy = null;
                      grabber.grabbing = null;
                      if (grabber.commandGrab?.target === f.id)
                          grabber.commandGrab = null;
                      // もがき抜けにダメージはない (本家「Grab release」: 抜け出し自体は無傷。
                      // 3% は掴み手がふっとびに入ったときの解放ダメージで、fighterApplyHit 側で付ける。
                      // 旧: 投げモーション中 3%・担ぎ中 4% を付けていたが誤りのため廃止)。
                      grabber.cargo = false;
                      grabber.throwAnim = null;
                      // 担ぎ中に空中で抜けられた場合、二段ジャンプが使えるようになる
                      // (担ぎジャンプは二段ジャンプを消費しない。本家と同じ)。
                      if (grabber.charId === "donkeyKong" && !grabber.grounded) {
                          grabber.jumpsLeft = Math.max(grabber.jumpsLeft, 1);
                      }
                      // グラブリリース (本家「Grab release」: 地上・空中とも両者 29F の硬直。
                      // 旧: 被害者だけヒットストゥン 15F・掴み手は即行動可で、掴み手が有利すぎた)。
                      // 地上リリースは後ろへ滑る (vy 0)、空中リリースは後ろへ弧を描く。
                      f.vx = -grabber.facing * 260;
                      f.vy = grabber.grounded ? 0 : -160;
                      f.hitstun = 0;
                      f.techLockT = Math.max(f.techLockT, 29 / 60);
                      grabber.techLockT = Math.max(grabber.techLockT, 29 / 60);
                      // 解放後のつかみ無敵 (GAME_FEEL §3: 本家は 60F)。ヒットには無敵にならない
                      // (旧 0.3 秒の invuln は廃止。本家は抜けた直後から殴れる)。
                      f.grabImmune = 1.0;
                  }
                  fighterSyncEdges(f, input);
                  continue;
              }
          }
          // ---- スティーブのトロッコに捕まっている (本家 §1) ----
          if (f.cartCaptive != null) {
              const cart = state.steveCarts.find((c) => c.id === f.cartCaptive);
              if (!cart || cart.captive !== state.fighters.indexOf(f)) {
                  f.cartCaptive = null;
              }
              else {
                  // トロッコの中で運ばれる。入力 (連打) で脱出が早まる (本家 §1)。
                  f.x = cart.x - f.w / 2;
                  f.y = cart.y - STEVE_CART_H / 2 - f.h + 10;
                  f.vx = 0;
                  f.vy = 0;
                  const mash = (input.attack && !f.prevAttack) || (input.jump && !f.prevJump) || (input.special && !f.prevSpecial) || (input.shield && !f.prevShield);
                  if (mash)
                      cart.captiveT = Math.max(0, (cart.captiveT ?? 0) - 0.12);
              }
              fighterSyncEdges(f, input);
              continue;
          }
          // ---- カービィに吸い込まれている ----
          if (f.swallowed != null) {
              const sw = f.swallowed;
              const kirby = state.fighters.find((o) => o.id === sw.by);
              if (!kirby || kirby.swallowing !== f.id) {
                  f.swallowed = null;
              }
              else if (sw.egg) {
                  // ヨッシーのタマゴ化 (NEW_CHARS N7): タマゴはヨッシーにくっつかず、その場で
                  // 落下して主足場で止まる。タイマー (100+%×1.8F) が 0 で放出される。
                  sw.eggT = (sw.eggT ?? 0) - FIGHTER_STEP;
                  // 連打で抜ける (方向キー -7/60 秒、ボタン -12.6/60 秒)。
                  const mashDir = (input.left && !f.prevLeft) || (input.right && !f.prevRight) || (input.up && !f.prevUp) || (input.down && !f.prevDown);
                  const mashBtn = (input.attack && !f.prevAttack) || (input.jump && !f.prevJump) || (input.special && !f.prevSpecial) || (input.shield && !f.prevShield);
                  if (mashDir)
                      sw.eggT = Math.max(0, sw.eggT - 7 / 60);
                  if (mashBtn)
                      sw.eggT = Math.max(0, sw.eggT - 12.6 / 60);
                  // タマゴの落下と主足場での着地。
                  f.vy = Math.min(FIGHTER_MAX_FALL, f.vy + FIGHTER_GRAVITY * FIGHTER_STEP);
                  f.y += f.vy * FIGHTER_STEP;
                  const main = fighterMainPlatform(state);
                  if (f.y + f.h >= main.y && f.x + f.w > main.x && f.x < main.x + main.w && f.vy >= 0) {
                      f.y = main.y - f.h;
                      f.vy = 0;
                      f.grounded = true;
                      f.groundPlatform = -1;
                  }
                  else {
                      f.grounded = false;
                  }
                  f.vx = 0;
                  if ((sw.eggT ?? 0) <= 0) {
                      f.swallowed = null;
                      kirby.swallowing = null;
                      f.vy = -875;
                      f.grounded = false;
                      f.groundPlatform = -1;
                      f.invuln = 7 / 60;
                  }
                  fighterSyncEdges(f, input);
                  continue;
              }
              else {
                  sw.t -= FIGHTER_STEP;
                  f.x = kirby.x + kirby.w / 2 - f.w / 2;
                  f.y = kirby.y + kirby.h * 0.2 - f.h / 2;
                  f.vx = 0;
                  f.vy = 0;
                  if (sw.t <= 0) {
                      f.swallowed = null;
                      kirby.swallowing = null;
                      f.vx = kirby.facing * 300;
                      f.vy = -240;
                      f.hitstun = 0.3;
                  }
                  fighterSyncEdges(f, input);
                  continue;
              }
          }
          // ---- 埋まっている (連打で抜ける) ----
          if (f.buried > 0) {
              // もがき (本家): スティック入力 8F・ボタン入力 14.4F (基本 8F × 1.8 倍率)。
              // special ボタンも対象。クールダウン 1F (本家は同ボタン 1F・異ボタン 2F。
              // 簡略化して一律 1F)。旧: 全入力一律 10.8F・special 対象外・クールダウンなし。
              f.mashCdT = Math.max(0, f.mashCdT - FIGHTER_STEP);
              const stickMash = (input.left && !f.prevLeft) || (input.right && !f.prevRight) ||
                  (input.up && !f.prevUp) || (input.down && !f.prevDown);
              const btnMash = (input.attack && !f.prevAttack) || (input.jump && !f.prevJump) ||
                  (input.special && !f.prevSpecial);
              if (f.mashCdT <= 0 && (stickMash || btnMash)) {
                  let reduce = 0;
                  if (stickMash)
                      reduce += 8 / 60;
                  if (btnMash)
                      reduce += 14.4 / 60;
                  f.buried = Math.max(0, f.buried - reduce);
                  f.mashCdT = 1 / 60;
              }
              // もがきで埋まりが解けたら 12F の抜けラグ + 地上なら少し飛び出す (本家)。
              // タイマーで自然に解けた場合はタイマー減衰側で同じ処理をする。
              // 蓄積 KB があれば抜けた瞬間に適用される。
              if (f.buried <= 0)
                  fighterBuryEscape(f);
              f.vx = 0;
              fighterSyncEdges(f, input);
              continue;
          }
          // ---- クランプルしている (魔神拳の Fist-Down 効果。61F 崩れ落ち、動けない) ----
          // 本家: クランプル中は移動も行動もできない。ヒットストップ中はヒットストップ側の
          // continue が先に働くため、ここに来るのはヒットストップ明け。物理 (重力・位置)
          // は埋まりブロックより前で既に進んでいるため、空中の相手は落下しながら
          // クランプルする (本家: 空中では麻痺して落下する)。
          if (f.crumple > 0) {
              f.vx = 0;
              fighterSyncEdges(f, input);
              continue;
          }
          const wasGrounded = f.grounded;
          // 受け身の入力バッファ (本家 §5): 空中で吹っ飛ばされている間にシールドを
          // 押すと、着地・壁・天井に当たる 11F 前までの受け身が予約される。
          // §38 T-2 長押し受け身: シールドを押しっぱなしでも受け身が出る (本家は
          // シールドを長く押したまま着地しても受け身になる)。フレッシュなエッジは不要。
          if (!f.grounded && (f.hitstun > 0 || f.tumble) && input.shield && f.techLockout <= 0) {
              f.techBuffer = 11 / 60;
          }
          // ---- がけつかまり ----
          if (f.ledge) {
              f.ledge.t += FIGHTER_STEP;
              const inward = f.ledge.side === -1 ? 1 : -1;
              // 崖つかみアニメ (19F) の間は崖アクションが出せない (GAME_FEEL §4)。
              const animLocked = f.ledgeAnimT > 0;
              const wantJump = !animLocked && input.jump && !f.prevJump;
              const wantAttack = !animLocked && input.attack && !f.prevAttack;
              const towardStage = !animLocked && ((inward === 1 && input.right) || (inward === -1 && input.left));
              const wantRoll = !animLocked && input.shield && !f.prevShield;
              // 崖離し (GAME_FEEL §4: 下・崖と逆方向で崖を離れる。タンブルにならず即行動可)。
              const wantDrop = !animLocked && (input.down || (inward === 1 && input.left) || (inward === -1 && input.right));
              // 崖上がり技の無敵倍率 (GAME_FEEL §4: 再つかみ 1 回目 ×0.8、2 回目 ×0.5、3 回目以降 0)。
              const ledgeActMult = f.ledgeRegrabs === 0 ? 1 : f.ledgeRegrabs === 1 ? 0.8 : f.ledgeRegrabs === 2 ? 0.5 : 0;
              if (wantJump) {
                  f.ledge = null;
                  f.ledgeCooldown = 44 / 60; // L-2: 崖離し後の再つかみ不可は 44F (本家 cliff_no_catch_frame)
                  // §1: ジャンプ上がりはキャラ別ジャンプ初速 (マリオ -874 など。旧 -780 は
                  // 全キャラ固定で弱すぎた)。無敵はキャラ別 (12F、ピカチュウ 11F)。
                  // 行動可能まで 14F (ピカチュウ 13F) のロックを入れる (本家)。
                  const ld = LEDGE_DATA[f.charId] ?? LEDGE_DATA.mario;
                  f.vy = char.jumpVel;
                  f.vx = inward * 200;
                  // 崖ジャンプの無敵も置き換え (FEEL_COMPLAINTS §3)。
                  f.invuln = (ld.jumpInvuln / 60) * ledgeActMult;
                  f.ledgeClimbLockT = ld.jumpActionF / 60;
                  f.jumpsLeft = char.jumps;
                  // スティーブ: 崖から手を離した後、着地するまではブロックを置けない (本家 §4)。
                  if (f.charId === "steve")
                      f.steveBlockLock = 0.6;
              }
              else if (wantAttack) {
                  fighterClimbFromLedge(f, state, ledgeActMult);
                  // 崖上がり攻撃 (S-M3・§1。本家: 総 55F)。判定窓は無敵の最後 3F
                  // (UFD 注記)。床起き上がり攻撃のデータ流用をやめ、キャラ別に設定する
                  // (例: マリオ F24-26、リンク F20-22、サムス F25-27)。
                  // 100% 以上で遅くなる仕様は Smash 4 で廃止され、Ultimate は全%共通
                  // (SmashWiki「Edge attack」) のため slow 分岐を削除。
                  const ld = LEDGE_DATA[f.charId] ?? LEDGE_DATA.mario;
                  // D-2: 崖上がり攻撃のダメージ・ふっとびはキャラ別 (本家: 45°・BKB90・KBG20、
                  // ダメージ 9〜10%。LEDGE_ATTACK_DMG 表)。床起き上がり攻撃の値の仮置きをやめる。
                  const la = LEDGE_ATTACK_DMG[f.charId] ?? { damage: 9, baseKb: 521, growthKb: 0.83 };
                  f.getupAttackT = 55 / 60;
                  f.getupAttackDmg = la.damage;
                  f.getupAttackStartF = ld.attackInvuln - 2;
                  f.getupAttackEndF = ld.attackInvuln;
                  f.getupAttackTotalF = 55;
                  f.getupAttackHit = false;
                  // D-1: 崖上がり攻撃は無敵の最後 3F の 1 窓 (本家: 判定窓は無敵の最後 3F)。
                  f.getupAttackWins = [[ld.attackInvuln - 2, ld.attackInvuln]];
                  f.getupAttackHitMask = 0;
                  f.getupAttackBaseKb = la.baseKb;
                  f.getupAttackGrowthKb = la.growthKb;
                  f.getupAttackAngleDeg = 45;
                  // S-SH6: 崖上がり攻撃のシールド削りは +1 (本家 Shield damage 表)。
                  f.getupAttackShieldBonus = 1;
                  // 崖攻撃の無敵はキャラ別 (21〜27F) に置き換える。
                  f.invuln = (ld.attackInvuln / 60) * ledgeActMult;
              }
              else if (wantRoll) {
                  fighterClimbFromLedge(f, state, ledgeActMult);
                  // 崖ロール (S-M3・§1。本家: 総 45F)。地上ロールと同じ距離を転がるよう
                  // 初速を 640 × 地上ロールF / 45 にする (距離 = 初速 × 総F / 2)。
                  const rollF = char.dodges.rollFwd[0];
                  const vx0 = (640 * rollF) / 45;
                  f.dodge = { kind: "roll", dir: inward, t: 0, dur: 45 / 60, back: inward !== f.facing, mvx: vx0 };
                  // 崖ロールの無敵も置き換え (FEEL_COMPLAINTS §3)。§1: 無敵はキャラ別
                  // (22〜30F。旧 0.3s = 18F は本家より 4〜12F 短かった)。
                  const ld = LEDGE_DATA[f.charId] ?? LEDGE_DATA.mario;
                  f.invuln = (ld.rollInvuln / 60) * ledgeActMult;
                  f.vx = inward * vx0;
              }
              else if (wantDrop) {
                  f.ledge = null;
                  f.ledgeCooldown = 44 / 60; // L-2: 崖離し後の再つかみ不可は 44F (本家 cliff_no_catch_frame)
                  f.vy = 0;
                  f.vx = 0;
                  f.grounded = false;
                  // 崖を離した瞬間に崖無敵は即終了 (本家と同じ。FEEL_COMPLAINTS §3)。
                  f.invuln = 0;
                  // スティーブ: 崖から手を離した後、着地するまではブロックを置けない (本家 §4)。
                  if (f.charId === "steve")
                      f.steveBlockLock = 0.6;
              }
              else if (towardStage) {
                  fighterClimbFromLedge(f, state, ledgeActMult);
                  // 通常上がり (S-M3・§1。本家: 総F・無敵はキャラ別。マリオ 34F/33F、
                  // サムス・ピカチュウ 32F/31F、ヨッシー・カービィ・ガノン 33F/32F。
                  // 旧 32F/24F は本家より総 2F・無敵 7〜9F 短かった)。
                  const ld = LEDGE_DATA[f.charId] ?? LEDGE_DATA.mario;
                  f.ledgeClimbLockT = ld.normalTotal / 60;
                  f.invuln = (ld.normalInvuln / 60) * ledgeActMult;
              }
              else if (f.ledge.t > 6) {
                  // 自動落下 (§1。本家: 約 360F = 6 秒で % 非依存。旧「100% 以上で 5 秒」は
                  // Smash 4 以前の旧仕様。100% 未満の 6.5 秒も本家より長かった)。
                  const dropSide = f.ledge.side;
                  f.ledge = null;
                  f.ledgeCooldown = 44 / 60; // L-2: 崖離し後の再つかみ不可は 44F (本家 cliff_no_catch_frame)
                  f.grounded = false;
                  // 自動落下も崖離しと同じく無敵を消す (FEEL_COMPLAINTS §3)。
                  f.invuln = 0;
                  f.tumble = true;
                  f.tumbleT = 0;
                  f.vy = 0;
                  f.vx = dropSide === -1 ? -60 : 60;
                  // スティーブ: 崖から手を離した後、着地するまではブロックを置けない (本家 §4)。
                  if (f.charId === "steve")
                      f.steveBlockLock = 0.6;
              }
              fighterSyncEdges(f, input);
              continue;
          }
          const dizzy = f.shieldBreak > 0;
          const grabbing = f.grabbing != null;
          // DK カーゴキャリー: 担ぎ中に行動できる (歩行・ジャンプ)。攻撃・シールド・回避は出せない。
          // (旧: 通常つかみでも歩けた。 本家は担ぎ移行してからでないと歩けない)。
          const cargoAct = f.charId === "donkeyKong" && f.grabbing != null && f.cargo && f.hitstun <= 0 && !dizzy && f.tauntT <= 0 && f.landingLag <= 0 && f.grabStartup <= 0;
          // DK カーゴキャリー: 担ぎ中の UI 用フラグ (UI はこの間、相手を背中に描く)。
          f.cargoCarry = f.charId === "donkeyKong" && f.cargo;
          // canActBase: シールド解除の硬直を除いた行動可否。ジャンプ・つかみ・回避は
          // シールド解除中でも出せる (本家と同じ)。
          // ---- 投げモーション進行 (S-M4。本家: 投げはリリース F・総 F・行動不能時間を持つ) ----
          // リリース F で相手を放し、行動可能 F まで投げ手は動けない (canActBase の !throwAnim)。
          // fighterReleaseThrow で grabbing が消えた後も、行動可能 F まで進行する。
          // DK の担ぎ移行は 15F で担ぎ状態に入る。リリース前に相手が抜けたらモーション中断。
          // 非 DK も同じモーション制 (従来の即時リリースは廃止)。ふっとび計算は方向別の
          // 従来式をそのままリリース時に行う (被害者の蓄積%はつかみ中に変わらないため同じ値)。
          if (f.throwAnim) {
              const ta = f.throwAnim;
              // S-D9b: 方向別の投げは別ワザとして陳腐化する (fthrow / bthrow / uthrow / dthrow)。
              const throwKind = ta.dir === "f" ? "fthrow" : ta.dir === "b" ? "bthrow" : ta.dir === "u" ? "uthrow" : "dthrow";
              if (!ta.released) {
                  const victim = state.fighters.find((o) => o.id === f.grabbing);
                  if (!victim || victim.grabbedBy !== f.id) {
                      // 相手がもがきで抜けた (リリース前に投げモーションが中断)。モーションを消す。
                      // 担ぎも消す (担ぎ中の投げモーションなら相手がいなくなったため)。
                      f.throwAnim = null;
                      f.cargo = false;
                  }
                  else {
                      // 投げモーション中の無敵: 通常投げ・担ぎ移行は 1〜releaseF。
                      // 担ぎ投げは KB アーマー (cargoArmorT) で受ける。
                      if (ta.cargo && !ta.transition)
                          f.cargoArmorT = Math.max(f.cargoArmorT, FIGHTER_STEP * 2);
                      else
                          f.invuln = Math.max(f.invuln, FIGHTER_STEP * 2);
                      ta.t += FIGHTER_STEP;
                      const frame = ta.t * 60;
                      // 技中の多段ヒット (C-B17・C-L12): リリース前に各段のダメージを与える。
                      // 掴み中の相手なのでパンメルと同じ直接ダメージ方式 (fighterApplyHit は使わない。
                      // fighterApplyHit はヒットストゥン・速度・タンブルを立てて掴み状態を壊すため)。
                      // カズヤの怒り ×1.1・1v1 ×1.2 は投げダメージと同じ式 (fighterReleaseThrow 側)。
                      const tHits = fighterThrowDefOf(f.charId, ta.dir, ta.cargo).hits;
                      if (tHits && !ta.transition) {
                          let hi = ta.hitIdx ?? 0;
                          while (hi < tHits.length && frame >= tHits[hi].frame) {
                              // 金床ヒット (needsIron): 鉄がないと発火せず、発火時に鉄を 1 消費する
                              // (スティーブ下投げ。鉄がない場合は金床なし = 投げ 8.0% のみ)。
                              if (tHits[hi].needsIron) {
                                  if (f.charId === "steve" && f.steveMats.iron >= 1)
                                      f.steveMats.iron -= 1;
                                  else {
                                      hi += 1;
                                      continue;
                                  }
                              }
                              const tDmg = tHits[hi].damage * (f.charId === "kazuya" && f.rage ? 1.1 : 1) * fighterV1DamageMult(state);
                              victim.damage = Math.min(999, victim.damage + tDmg);
                              f.dealt += tDmg;
                              victim.taken += tDmg;
                              if (victim.charId === "kazuya" && victim.rage)
                                  victim.rageTaken += tDmg;
                              victim.hitlag = Math.max(victim.hitlag, 0.05);
                              f.hitlag = Math.max(f.hitlag, 0.03);
                              victim.hitShake = Math.max(victim.hitShake, 0.8);
                              f.hitShake = Math.max(f.hitShake, 0.35);
                              state.hitEvents.push({
                                  attacker: f.id, victim: victim.id, damage: 1,
                                  x: victim.x + victim.w / 2, y: victim.y, kb: 0, heavy: false,
                              });
                              hi += 1;
                          }
                          ta.hitIdx = hi;
                      }
                      // 投げ中の周囲への巻き込み (C-K4・196W): カービィ上投げは F45-53 に
                      // 周囲へ 7.0%。掴んだ相手 (grabbing) は対象外。クッパのフライング
                      // スラム巻き込み (B-F3) と同型だが、こちらは投げ進行中の 1 回発火。
                      // 窓 F45-53 は単発で近似 (再ヒット構造なし)。KB・半径は未確認のため
                      // 巻き込み既定値 (300/3.4・半径は def 指定)。
                      const tColl = fighterThrowDefOf(f.charId, ta.dir, ta.cargo).collateral;
                      if (tColl && !ta.transition && !ta.collateralDone && frame >= tColl.frame) {
                          ta.collateralDone = true;
                          const ccx = f.x + f.w / 2;
                          const ccy = f.y + f.h / 2;
                          for (const o of state.fighters) {
                              if (o === f || o.id === f.grabbing || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || o.ledge)
                                  continue;
                              const ocx = o.x + o.w / 2;
                              const ocy = o.y + o.h / 2;
                              if (Math.hypot(ocx - ccx, ocy - ccy) < tColl.radius) {
                                  fighterApplyHit(state, f, o, {
                                      damage: tColl.damage, baseKb: 300, growthKb: 3.4, lift: 200,
                                      dir: ocx >= ccx ? 1 : -1, x: ccx, y: ccy, heavy: true, vyMult: 2.0,
                                  });
                              }
                          }
                      }
                      if (frame >= ta.releaseF) {
                          ta.released = true;
                          if (ta.transition) {
                              // 担ぎ移行完了: 相手を背中に乗せる。ダメージ 0。
                              f.cargo = true;
                              const p = victim.damage;
                              const gF = victim.grabElapsed * 60;
                              // 担ぎ持続 = 通常つかみ ×11/6 から、つかみ開始からの経過を引く
                              // (0% で 165F)。下限はもがきの最低 19F。
                              victim.grabTimer = Math.max(19 / 60, ((90 + 1.7 * p) * 11 / 6 - gF) / 60);
                          }
                          else if (f.charId === "kazuya" && f.rage) {
                              // レイジドライブ (本家 §14-9): レイジ中の通常つかみからの投げは
                              // レイジドライブになる (投げの方向に関わらず)。投げモーションを
                              // やめ、レイジドライブ攻撃に移行して相手を掴んだまま上昇・叩きつける。
                              // (本家: 標準投げをバッファして怒りを温存することもできるが、
                              // 既定ではレイジドライブになる。バッファは未実装。)
                              f.throwAnim = null;
                              f.grabbing = null;
                              victim.grabTimer = 999;
                              victim.grabElapsed = 0;
                              f.commandGrab = { target: victim.id, carryT: 10, throwT: 0 };
                              f.attack = { kind: "rageDrive", t: 0, hits: false, grounded: true };
                          }
                          else if (f.charId === "donkeyKong") {
                              // DK の投げ (従来式: 桜井角度の下投げ、方向別レート)。
                              const t = fighterThrowDefOf(f.charId, ta.dir, ta.cargo);
                              const rate = t.kbRate ?? (ta.dir === "b" ? 0.003 : 0.0035);
                              // 投げのふっとびにレイジと体重係数を掛ける (S-RG3 / S-TH1)。
                              const k = (t.kbMult ?? 1) * (1 + victim.damage * rate) * fighterThrowKbMult(f, victim);
                              let vx;
                              let vy;
                              if (ta.dir === "d" && !ta.cargo) {
                                  // 桜井角度 (本家 Sakurai angle。地上: KB<60 で 0°、60–88 で
                                  // 1–38°、KB≥88 で 38°。空中は 38°)。エンジンでは蓄積%で
                                  // 10°→38° にランプする近似 (0% は 10° でわずかに浮く)。
                                  const angDeg = 10 + Math.min(28, victim.damage * 0.28);
                                  const ang = (angDeg * Math.PI) / 180;
                                  const speed = 380 * k;
                                  vx = f.facing * speed * Math.cos(ang);
                                  vy = -speed * Math.sin(ang);
                              }
                              else if (ta.dir === "b") {
                                  vx = -f.facing * t.vx * k;
                                  vy = t.vy * k;
                              }
                              else if (ta.dir === "u") {
                                  vx = f.facing * t.vx * k;
                                  vy = t.vy * k;
                              }
                              else {
                                  vx = f.facing * t.vx * k;
                                  vy = t.vy * k;
                              }
                              fighterReleaseThrow(state, f, victim, vx, vy, t.damage, t.stun, inputs[victim.id - 1] ?? FIGHTER_EMPTY_INPUT, t.bury, throwKind);
                              if (ta.cargo && ta.dir === "d") {
                                  // 担ぎ下投げの上ブースト (本家: F17 で横慣性が止まり上へ 1.5 の
                                  // ブースト。1.5u/F = 525px/s と解釈)。
                                  f.vx = 0;
                                  f.vy = -525;
                              }
                          }
                          else {
                              // 非 DK の投げ (S-M4)。下投げの金床・埋め、上投げ 0.0035・後ろ投げ 0.003・
                              // 前投げは kbRate 指定時のみ%伸び (未指定時は従来通り固定倍率)、
                              // という従来の即時リリース式をそのまま使う。
                              const t = fighterThrowDefOf(f.charId, ta.dir, false);
                              const vInput = inputs[victim.id - 1] ?? FIGHTER_EMPTY_INPUT;
                              if (ta.dir === "d") {
                                  // 下投げのダメージは fighterThrowDefOf の damage (スティーブ下投げは
                                  // 金床ヒットが F15 で鉄を消費済みのため、ここでの鉄消費はない)。
                                  const dmg = t.damage;
                                  // 下投げの横速度 (C-B18): クッパ下投げは 50° (vx 450) で斜めに
                                  // 飛ばす。他キャラの下投げは vx 0 のまま (DK は別経路)。
                                  fighterReleaseThrow(state, f, victim, f.facing * t.vx * fighterThrowKbMult(f, victim), t.vy * fighterThrowKbMult(f, victim), dmg, t.stun, vInput, t.bury, throwKind);
                              }
                              else if (ta.dir === "u") {
                                  const k = (t.kbMult ?? 1) * (1 + victim.damage * (t.kbRate ?? 0.0035)) * fighterThrowKbMult(f, victim);
                                  fighterReleaseThrow(state, f, victim, f.facing * t.vx * k, t.vy * k, t.damage, t.stun, vInput, false, throwKind);
                              }
                              else if (ta.dir === "f") {
                                  // 196H: kbRate 指定時は%伸びを付ける (クルール前投げ KBG 55 相当
                                  // 0.006)。未指定時は従来通り固定倍率のみ (kbRate ?? 0) のため
                                  // 他キャラの前投げは挙動不変。
                                  const k = (1 + victim.damage * (t.kbRate ?? 0)) * fighterThrowKbMult(f, victim);
                                  fighterReleaseThrow(state, f, victim, f.facing * t.vx * k, t.vy * k, t.damage, t.stun, vInput, false, throwKind);
                              }
                              else {
                                  const k = (t.kbMult ?? 1) * (1 + victim.damage * (t.kbRate ?? 0.003)) * fighterThrowKbMult(f, victim);
                                  fighterReleaseThrow(state, f, victim, -f.facing * t.vx * k, t.vy * k, t.damage, t.stun, vInput, false, throwKind);
                              }
                          }
                      }
                      if (frame >= ta.actF) {
                          // 行動可能フレーム: モーション終了。投げた場合は grabbing は
                          // 既に null (fighterReleaseThrow が消す)。担ぎ移行は cargo が立っている。
                          f.throwAnim = null;
                      }
                  }
              }
              else {
                  // リリース後: 行動可能 F まで進行する (無敵・アーマーはリリースで終わる)。
                  ta.t += FIGHTER_STEP;
                  if (ta.t * 60 >= ta.actF)
                      f.throwAnim = null;
              }
          }
          let canActBase = f.hitstun <= 0 && !dizzy && f.tauntT <= 0 && !grabbing && !f.punchCharging && f.punchCancelT <= 0 && !f.samusCharging && !f.fluddCharging && !f.linkBowCharging && !f.shieldBreakerCharging && !f.helpless && f.landingLag <= 0 && f.jumpSquat <= 0 && f.grabStartup <= 0 && f.grabWhiff <= 0 && f.downed <= 0 && f.crumple <= 0 && f.getupAttackT <= 0 && f.crouchDashT <= 0 && !f.steveFreefall && f.techLockT <= 0 && !f.throwAnim && f.buryEscapeT <= 0 && f.ledgeClimbLockT <= 0;
          let canAct = canActBase && f.shieldDrop <= 0;
          const attacking = !!f.attack;
          const def = f.attack ? fighterAttackDefOf(f, f.attack.kind) : null;
          const moveScale = f.punchCharging || f.samusCharging || f.fluddCharging || f.linkBowCharging || f.shieldBreakerCharging || f.smashCharge ? 0 : def && f.attack ? def.moveScale : 1;
          // ---- 回避 (シールドを押した瞬間の入力で決まる) ----
          // フレームデータはキャラ別 (本家準拠)。無敵は開始数F後から付くため、
          // 進行中に窓の間だけ invuln を更新する。方向空中回避は入力方向へ勢いがつく。
          // タンブル中の空中回避 (本家 §1): タンブル開始 40F 後から、ヒットストゥン中でも
          // 空中回避が出せる (ヒットストゥンキャンセル)。出したら硬直とタンブルが消える。
          // 旧 13F は本家より早すぎたため 40F に修正 (2026-11-18)。
          // ただし 11F 以内に地面・壁・天井に当たる場合は受け身が優先される
          // (このティックに押されたシールドで受け身の予約が入っているため)。
          // S-D1b: ヒットストゥンキャンセルにふっとび速度条件を追加 (本家 §9)。
          // 空中回避は 40F 以降かつ現在のふっとばし速度が 2.5 単位 (≒487px/s) 未満の
          // ときのみ可。速度は fighterLaunchSpeedNow (減衰モデル) で読む。換算は近似。
          const tumbleDodgeCancel = f.tumble && f.tumbleT >= 40 / 60 && !f.grounded && !f.airDodgeUsed && fighterTimeToSurface(f, state) > 11 / 60 && fighterLaunchSpeedNow(f) < 487;
          // 回避は (a) シールドの立ち上がり (バッファ付き) + そのときの方向、
          // (b) シールドを押している間に方向キーを新たに押したとき、のどちらでも出る
          // (本家と同じ。従来は (a) の順番しか受け付けなかった)。
          const dirEdge = (input.left && !f.prevLeft) || (input.right && !f.prevRight) || (input.down && !f.prevDown);
          const shieldHeldDodge = input.shield && f.prevShield && dirEdge;
          if ((canActBase || tumbleDodgeCancel) && (f.shieldBuffer > 0 || shieldHeldDodge) && !attacking && !f.smashCharge && !f.dodge) {
              f.shieldBuffer = 0;
              f.holdUsedShield = true;
              const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
              if (f.grounded) {
                  if (dir !== 0) {
                      const back = dir !== f.facing;
                      const fr = fighterDodgeFramesFor(f, state, "roll", back);
                      f.dodge = { kind: "roll", dir: dir > 0 ? 1 : -1, t: 0, dur: fr.total / 60, back, inv: [fr.invStart, fr.invEnd] };
                      f.vx = dir * 640;
                  }
                  else if (input.down) {
                      const fr = fighterDodgeFramesFor(f, state, "spot", false);
                      // S-SP1: その場回避は全行動用FAF (fullTotal) まで続き、攻撃だけ攻撃用FAF
                      // (total) から出せる。dur には全行動用FAF を入れる。
                      f.dodge = { kind: "spot", dir: f.facing, t: 0, dur: fr.fullTotal / 60, inv: [fr.invStart, fr.invEnd], attackCancelT: fr.total / 60 };
                  }
              }
              else if (!f.airDodgeUsed && f.bounceLockT <= 0) {
                  // バウンド後 18F は空中回避不可 (本家 §1 / P1。受け身は可)。
                  // 地上回避 (ロール・その場) にはロックアウトはない。
                  const dirX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
                  const dirY = (input.down ? 1 : 0) - (input.up ? 1 : 0);
                  const len = Math.hypot(dirX, dirY) || 1;
                  // 方向別空中回避の方向を決める (本家 §14-8)。UI は airDodgeDir を読む。
                  const airDir = dirY < 0 ? (dirX !== 0 ? "diagUp" : "up") :
                      dirY > 0 ? (dirX !== 0 ? "diagDown" : "down") :
                          dirX !== 0 ? "side" : null;
                  const fr = fighterDodgeFramesFor(f, state, "air", false, airDir);
                  f.airDodgeDir = airDir;
                  // 古い回避 (stale) は移動距離 -33% (本家 §5)。無方向回避は mvx/mvy が 0 のため影響なし。
                  // 方向回避のみ移動速度を 0.67 倍する (複合しない・固定 0.67 倍の近似)。
                  const dodgeSpeed = AIR_DODGE_SPEED * (fr.stale ? 0.67 : 1);
                  f.dodge = {
                      kind: "air", dir: dirX !== 0 ? (dirX > 0 ? 1 : -1) : f.facing, t: 0, dur: fr.total / 60,
                      mvx: (dirX / len) * dodgeSpeed, mvy: (dirY / len) * dodgeSpeed, inv: [fr.invStart, fr.invEnd],
                      // S-C3b: 着地隙を落下距離で決めるため開始時の高さを記録する。
                      startY: f.y,
                      // S-AD3: スリングショット (本家)。開始 3F は逆向きに小さく動く。
                      slingT: 3 / 60,
                  };
                  f.airDodgeUsed = true;
                  // T-3: 回避開始時刻を記録する。開始から 15F 以内の着地は自動受け身になる。
                  f.airDodgeStartT = state.fightTime;
                  f.fastFall = false;
                  // ヨッシーの二段ジャンプアーマーは空中回避を出すと消える (NEW_CHARS N4)。
                  f.djArmorT = 0;
              }
              if (f.tumble && f.dodge) {
                  f.hitstun = 0;
                  f.tumble = false;
                  f.tumbleT = 0;
              }
          }
          const busy = !!f.dodge || f.steveRiding;
          // S-SP1: 攻撃用の busy。 その場回避中は攻撃だけ攻撃用FAF (attackCancelT) から
          // 出せる (通常攻撃・必殺ワザ・王冠投げの開始判定で使う)。他行動は busy のまま
          // 全行動用FAF (dur) まで出せない。ロール・空中回避には攻撃キャンセルはない。
          const busyAttack = busy && !(f.dodge != null && f.dodge.kind === "spot" && f.dodge.t >= (f.dodge.attackCancelT ?? Number.POSITIVE_INFINITY));
          // ---- ダウン中 (受け身失敗後の寝た状態。本家 §5 / R2 動画学習) ----
          // 起き上がり攻撃 (攻撃)・起き上がりロール (方向を押す)・起き上がり (シールド or 上)。
          // どれも選ばなければ 3.67 秒 (220F) で自動起き上がり (小さな隙あり)。
          if (f.downed > 0) {
              // シールドブレイクからのダウン: ブレイク時間いっぱい寝たままにする
              // (downed は shieldBreak と一緒に減るため、ブレイク終了と同時に
              // 起き上がりに入る)。ブレイク中は起き上がり攻撃・ロール・立ち上がりを
              // 選べない (ふらふらはダウンから抜けられない。本家通り)。
              if (f.shieldBreak > 0)
                  f.downed = Math.max(f.downed, f.shieldBreak);
              f.downed -= FIGHTER_STEP;
              // ダウン開始から 25F は起き上がりオプションを選べない (S-DW1。本家:
              // 最小ダウン時間 25F。SmashWiki User:DrakRoar パラメータ表)。
              // ロック中は downed だけが減る。
              f.downedLockT = Math.max(0, (f.downedLockT ?? 0) - FIGHTER_STEP);
              if (f.downed <= 0) {
                  f.downed = 0;
                  f.jabLocks = 0;
                  // 起き上がり (本家: 全キャラ共通で全体 29F・無敵 1-22F。
                  // SmashWiki User:DrakRoar/Getup_option_data。旧 9F・無敵 0F は
                  // 本家より弱すぎた)。
                  f.landingLag = Math.max(f.landingLag, 29 / 60);
                  f.invuln = Math.max(f.invuln, 22 / 60);
              }
              else if (f.shieldBreak > 0) {
                  // ブレイク中は起き上がりを選べない (何もしない。downed が減るのを待つ)。
              }
              else if (f.downedLockT > 0) {
                  // 25F ロック中は起き上がりを選べない (何もしない。downed が減るのを待つ)。
              }
              else if (f.attackBuffer > 0) {
                  // 起き上がり攻撃: 反撃できるが隙も大きい限定オプション。
                  // キャラ別データ (C-MA15)。未指定は汎用 7%・総 45F・F16-25・無敵 25F
                  // (本家: 床起き上がり攻撃は全キャラ 7%・総 45F。キャプテン・
                  // ファルコンの仰向けのみ 6%。SmashWiki User:DrakRoar/Getup_option_data)。
                  const gu = (0, fighterGetCharacter)(f.charId).getupAttack?.[f.downedFace] ?? { damage: 7, startF: 16, endF: 25, totalF: 45 };
                  f.attackBuffer = 0;
                  f.holdUsedAttack = true;
                  f.downed = 0;
                  f.jabLocks = 0;
                  f.getupAttackT = gu.totalF / 60;
                  f.getupAttackDmg = gu.damage;
                  f.getupAttackStartF = gu.startF;
                  f.getupAttackEndF = gu.endF;
                  f.getupAttackTotalF = gu.totalF;
                  f.getupAttackHit = false;
                  // D-1: 起き上がり攻撃は前後 2 段 (本家: 仰向け [startF, startF+1] +
                  // [endF-1, endF]。マリオ仰向け 19-20F+24-25F、うつ伏せ 16-17F+21-22F)。
                  f.getupAttackWins = [[gu.startF, gu.startF + 1], [gu.endF - 1, gu.endF]];
                  f.getupAttackHitMask = 0;
                  // D-2: 床起き上がり攻撃のふっとびは従来値 (BKB80・KBG48 → 712/1.08)。
                  // 角度は従来通りエンジン既定 (null)。
                  f.getupAttackBaseKb = 712;
                  f.getupAttackGrowthKb = 1.08;
                  f.getupAttackAngleDeg = null;
                  // S-SH6: 床起き上がり攻撃のシールド削りは +8 (本家 Shield damage 表)。
                  f.getupAttackShieldBonus = 8;
                  // 起き上がり攻撃の無敵は判定終了まで (Dragdown Mario: 仰向け 1-25F・うつ伏せ 1-22F)。
                  f.invuln = Math.max(f.invuln, gu.endF / 60);
              }
              else if (input.left || input.right) {
                  // 起き上がりロール (本家: 全体 35F・無敵は 1F 開始、終了はキャラ別・
                  // 向き別。SmashWiki User:DrakRoar/Getup_option_data)。
                  // 回避ロールのフレーム (fighterDodgeFramesFor) は流用しない — 起き上がり
                  // ロールは回避の陳腐化を受けないため。全体も回避ロール (29F/34F)
                  // ではなく本家の 35F にする。
                  const dir = input.right ? 1 : -1;
                  const back = dir !== f.facing;
                  const gri = (0, fighterGetCharacter)(f.charId).getupRollIntang?.[f.downedFace] ?? { fwd: 22, back: 22 };
                  const rollInvEnd = back ? gri.back : gri.fwd;
                  f.dodge = { kind: "roll", dir: dir > 0 ? 1 : -1, t: 0, dur: 35 / 60, back, inv: [1, rollInvEnd] };
                  f.vx = dir * 640;
                  f.downed = 0;
                  f.jabLocks = 0;
              }
              else if (f.shieldBuffer > 0 || (input.up && !f.prevUp)) {
                  // 起き上がり (立ち上がり): 全体 29F・無敵 1-22F (本家。FEEL_COMPLAINTS §3)。
                  f.shieldBuffer = 0;
                  f.holdUsedShield = true;
                  f.downed = 0;
                  f.jabLocks = 0;
                  f.landingLag = Math.max(f.landingLag, 29 / 60);
                  f.invuln = Math.max(f.invuln, 22 / 60);
              }
          }
          // ---- 起き上がり攻撃の進行 (キャラ別データ。C-MA15: マリオ仰向け 7% F19-25・
          // うつ伏せ 7% F16-22・総 45F。未指定は汎用 7%・総 45F・F16-25) ----
          if (f.getupAttackT > 0) {
              f.getupAttackT -= FIGHTER_STEP;
              const elapsedF = (f.getupAttackTotalF / 60 - f.getupAttackT) * 60;
              // D-1: 起き上がり攻撃は前後 2 段 (本家: 各側 2F ずつの判定窓)。窓ごとに
              // 1 回だけ当たる (getupAttackHitMask)。getupAttackHit は UI 用に残す。
              // ふっとび方向は相手のいる側 (前後のどちらにいても当たる)。ふっとび・
              // 角度・シールド削りは開始時に設定した値を使う (D-2・S-SH6)。
              const wins = (f.getupAttackWins && f.getupAttackWins.length > 0)
                  ? f.getupAttackWins
                  : [[f.getupAttackStartF, f.getupAttackEndF]];
              for (let wi = 0; wi < wins.length; wi++) {
                  if (((f.getupAttackHitMask ?? 0) & (1 << wi)) !== 0)
                      continue;
                  const [ws, we] = wins[wi];
                  if (elapsedF < ws || elapsedF > we)
                      continue;
                  f.getupAttackHitMask = (f.getupAttackHitMask ?? 0) | (1 << wi);
                  f.getupAttackHit = true;
                  for (const o of state.fighters) {
                      if (o === f || o.respawn > 0 || o.stocks <= 0 || o.invuln > 0 || o.ledge)
                          continue;
                      const dx = o.x + o.w / 2 - (f.x + f.w / 2);
                      const dy = o.y - f.y;
                      if (Math.abs(dx) < 110 && Math.abs(dy) < 70) {
                          fighterApplyHit(state, f, o, {
                              damage: f.getupAttackDmg, baseKb: f.getupAttackBaseKb ?? 712, growthKb: f.getupAttackGrowthKb ?? 1.08, lift: 100,
                              angleDeg: f.getupAttackAngleDeg ?? undefined,
                              dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: false,
                              shieldBonus: f.getupAttackShieldBonus ?? 8,
                          });
                      }
                  }
              }
              if (f.getupAttackT <= 0)
                  f.getupAttackT = 0;
          }
          // ---- シールド ----
          // シールド中は体力が減る (約 5.56 秒で空になる)。使っていない間は回復する。
          // 解除硬直中 (shieldDrop) はシールドが下りているので減らない。
          // S-SH1: シールドストゥン中もシールドを張ったままにし、体力も減り続ける。
          // ストゥン中は回復しない (多段技の各段でシールドが回復するバグの修正)。
          const inShieldStun = f.shieldStunT > 0;
          if ((canActBase || inShieldStun) && !busy && (inShieldStun || input.shield) && f.shield > 0 && f.grounded && !attacking && !f.smashCharge && f.shieldDrop <= 0 && !f.dashing) {
              f.shield = Math.max(0, f.shield - FIGHTER_SHIELD_DRAIN * 60 * FIGHTER_STEP);
              // シールド中の滑りもキャラ別トラクション (本家と同じくリンクは滑りやすい)。
              // PS2 Ice 形では stageFrictionMult (0.3) で滑る。シールド押し出しの初速も
              // このトラクションで減衰する (本家と同じ)。
              f.vx = fighterApproach(f.vx, 0, (char.traction ?? 2400) * state.stageFrictionMult * FIGHTER_STEP);
          }
          else if (f.shieldBreak <= 0 && f.shieldStunT <= 0) {
              // シールドブレイク中は回復しない (本家: ふらふら中は shield が 0 のまま。
              // 終了時に 75% まで戻る。タイマー減衰側で処理)。
              f.shield = Math.min(100, f.shield + FIGHTER_SHIELD_REGEN * 60 * FIGHTER_STEP);
          }
          // シールド解除中 (11F) はシールドを張り直せない (本家: 解除硬直中はガードを張れない。
          // ジャンプ・つかみ・回避のみ shieldDrop を無視できる)。
          // S-SH1: シールドストゥン中は入力に関わらず shielding を維持する (本家:
          // ストゥン中はシールドを解除できない。解除はストゥン明けのフレームに持ち越す)。
          // S-SH8: 初速ダッシュ中はシールドを張れない (本家: 走行からは出せるが
          // 初速ダッシュからは出せない)。走行中 (dashing が切れた後) は出せる。
          const shielding = (canActBase || inShieldStun) && !busy && (inShieldStun || input.shield) && f.shield > 0 && f.grounded && !attacking && !f.smashCharge && f.shieldDrop <= 0 && !f.dashing;
          // シールドを「自分で離した」瞬間にパリィ受付 (5F) とシールド解除硬直 (11F) が始まる。
          // 被弾やブレイクでシールドが外れた場合は付かない (input.shield が押されたままのため)。
          // 本家: シールドは最低 3F 張らないと離してもパリィにならない (最速で張ってから 4F 目)。
          // 通常シールドで受けた後はシールドストゥン終了 +3F までパリィ禁止 (多段技の各段パリィ防止)。
          if (f.prevShielding && !shielding && !input.shield) {
              f.shieldDrop = 11 / 60;
              // 3F ちょうどの保持で浮動小数点誤差 (6tick の加算で 0.049999… になる) が出るため 1e-6 の余裕を見る。
              if (f.shieldHeld >= 3 / 60 - 1e-6 && f.parryLockout <= 0)
                  f.parryWindow = 5 / 60;
          }
          // シールドを張っている間だけ保持時間を数える (離したら 0 に戻る)。
          f.shieldHeld = shielding ? f.shieldHeld + FIGHTER_STEP : 0;
          f.prevShielding = shielding;
          f.shielding = shielding;
          if (shielding && f.shield <= 0 && f.shieldBreak <= 0)
              fighterTriggerShieldBreak(state, f);
          // ---- 回避の進行 ----
          // 回避は無敵が切れた後に後隙がある (本家と同じ)。総フレーム・無敵窓はキャラ別。
          // 方向空中回避は移動フェーズ (最初の 24F) だけ勢いで進み、その後は落下する
          // (本家: 勢いを受けてすぐ落下し始める)。無方向回避は運動量を保つ。
          if (f.dodge) {
              const d = f.dodge;
              d.t += FIGHTER_STEP;
              const dur = d.dur;
              // 無敵窓は dodge.inv (陳腐化後の値)。未指定の場合はキャラ基礎値 (崖上がりロールなど)。
              const dd = d.kind === "roll" ? (d.back ? char.dodges.rollBack : char.dodges.rollFwd) : d.kind === "spot" ? char.dodges.spot : char.dodges.air;
              const inv = d.inv ?? [dd[1], dd[2]];
              if (d.kind === "roll") {
                  // 崖ロールは mvx (初速 = 640 × 地上ロールF / 45) で距離を保つ (S-M3)。
                  f.vx = d.dir * (d.mvx ?? 640) * Math.max(0, 1 - d.t / dur);
              }
              else if (d.kind === "spot") {
                  f.vx = fighterApproach(f.vx, 0, FIGHTER_GROUND_FRICTION * FIGHTER_STEP);
              }
              else {
                  // 方向空中回避の移動フェーズ (最初の 24F): 勢いは 24F で 0 まで減衰する
                  // (本家: 方向回避の移動距離は約 20 単位。旧コードは全期間 720px/s を維持し
                  // 約 790px も飛んだ)。移動フェーズ終了後・無方向は vx を触らない
                  // (空気抵抗は移動セクションでかかり、無方向は運動量を保つ)。
                  const directional = (d.mvx ?? 0) !== 0 || (d.mvy ?? 0) !== 0;
                  // スリングショット (S-AD3。本家): 開始 3F は逆向きに小さく動く
                  // (約 25% の速度。正確な速度・フレーム数は出典がないため近似)。
                  if ((d.slingT ?? 0) > 0) {
                      d.slingT = Math.max(0, (d.slingT ?? 0) - FIGHTER_STEP);
                      f.vx = -(d.mvx ?? 0) * 0.25;
                  }
                  else if (directional && d.t * 60 < AIR_DODGE_MOVE_F) {
                      const moveK = Math.max(0, 1 - (d.t * 60) / AIR_DODGE_MOVE_F);
                      f.vx = (d.mvx ?? 0) * moveK;
                  }
              }
              if (d.t * 60 >= inv[0] && d.t * 60 <= inv[1])
                  f.invuln = Math.max(f.invuln, FIGHTER_STEP * 2);
              if (d.t >= dur) {
                  // 空中回避が終わったら方向も消す (UI は airDodgeDir を読む)。
                  if (d.kind === "air")
                      f.airDodgeDir = null;
                  f.dodge = null;
              }
          }
          // ---- つかみ中 (パンメル / 投げ) ----
          if (grabbing) {
              // 投げ手の無敵 (本家: 投げ開始〜相手を放すまで。FEEL_COMPLAINTS §3)。
              // xcord は投げモーションが無く解放が即時のため、つかみ保持中は毎ティック
              // 無敵を立て、投げが終わるまで保護する。パンメル中も無敵になる点は本家より強い近似。
              // DK は投げモーション制のため、無敵は投げモーション中のみ (進行側で立てる)。
              if (f.charId !== "donkeyKong")
                  f.invuln = Math.max(f.invuln, FIGHTER_STEP * 2);
              const victim = state.fighters.find((o) => o.id === f.grabbing);
              if (!victim || victim.grabbedBy !== f.id) {
                  f.grabbing = null;
                  // 担ぎ・投げモーション中に相手がいなくなったらモーションも消す。
                  // ただし投げモーションのリリース後ラグ中 (released=true) は消さない
                  // (S-TH2): fighterReleaseThrow で grabbing が消えた直後の同じティックに
                  // この分岐が走る。grabbing は進行前にキャプチャしたローカル変数の
                  // ため分岐に入り、actF までの行動不能が消えて投げ手がリリース直後
                  // から動けてしまう (投げ→追撃の猶予が actF−releaseF だけ水増し)。
                  // 進行側 (throwAnim) が actF で消すのでここでは残す。
                  if (!f.throwAnim || !f.throwAnim.released)
                      f.throwAnim = null;
                  if (f.charId === "donkeyKong")
                      f.cargo = false;
              }
              else if (f.attackBuffer > 0) {
                  f.attackBuffer = 0;
                  f.holdUsedAttack = true;
                  const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
                  // DK の投げはモーション制 (本家: リリース F・総 F・行動不能時間を持つ)。
                  // 前+攻撃 (担ぎ中でない) は担ぎ移行 15F (投げではない)。担ぎ中の無方向
                  // 攻撃は担ぎ前投げ (パンメルは出ない)。リリースは進行側 (throwAnim) で行う。
                  // 方向なしの通常つかみ (DK) は下のパンメルへ落ちる。モーション中は
                  // attackBuffer を捨てる (次の投げはモーションが終わるまで出ない)。
                  if (f.charId === "donkeyKong" && !f.throwAnim && (input.down || input.up || dir !== 0 || f.cargo)) {
                      const fr = f.cargo ? CARGO_THROW_FRAMES : DK_THROW_FRAMES;
                      let taDir;
                      let transition = false;
                      if (input.down)
                          taDir = "d";
                      else if (input.up)
                          taDir = "u";
                      else if (dir !== 0 && dir === f.facing && !f.cargo) {
                          taDir = "f";
                          transition = true;
                      }
                      else if (dir !== 0)
                          taDir = dir === f.facing ? "f" : "b";
                      else
                          taDir = "f"; // 担ぎ中の無方向攻撃 = 担ぎ前投げ
                      const frames = transition ? { releaseF: 15, actF: 15, totalF: 15 } : fr[taDir];
                      f.throwAnim = { dir: taDir, cargo: f.cargo, transition, t: 0, releaseF: frames.releaseF, actF: frames.actF, totalF: frames.totalF, released: false };
                      // モーション開始の瞬間から無敵 (通常投げ・担ぎ移行) または KB アーマー (担ぎ投げ)。
                      if (f.cargo && !transition)
                          f.cargoArmorT = Math.max(f.cargoArmorT, FIGHTER_STEP * 2);
                      else
                          f.invuln = Math.max(f.invuln, FIGHTER_STEP * 2);
                  }
                  else if (f.charId === "donkeyKong") {
                      // DK で上の投げモーションに入らなかった場合: モーション中 (入力を捨てる)
                      // または方向なしの通常つかみ (パンメル)。担ぎ中の無方向攻撃は
                      // 上の分岐で担ぎ前投げになるため、ここに来るのは通常つかみのみ。
                      if (f.throwAnim) { /* モーション中は入力を捨てる (既に消費済み) */ }
                      else if (f.pummelCd <= 0) {
                          f.pummelCd = (PUMMEL_INTERVAL_F[f.charId] ?? 19) / 60;
                          // S-D9b: パンメルも陳腐化対象 (本家: パンメルも陳腐化する)。
                          const pummelDmg = (FIGHTER_PUMMEL_DMG[f.charId] ?? 1.3) * fighterStaleDamageMult(f, "pummel") * fighterV1DamageMult(state);
                          fighterPushStaleOnce(f, "pummel", state.frame);
                          victim.damage = Math.min(999, victim.damage + pummelDmg);
                          f.dealt += pummelDmg;
                          victim.taken += pummelDmg;
                          if (victim.charId === "kazuya" && victim.rage)
                              victim.rageTaken += pummelDmg;
                          victim.hitlag = Math.max(victim.hitlag, 0.05);
                          f.hitlag = Math.max(f.hitlag, 0.03);
                          victim.hitShake = Math.max(victim.hitShake, 0.8);
                          f.hitShake = Math.max(f.hitShake, 0.35);
                          state.hitEvents.push({
                              attacker: f.id, victim: victim.id, damage: 1,
                              x: victim.x + victim.w / 2, y: victim.y, kb: 0, heavy: false,
                          });
                      }
                  }
                  else if (!f.throwAnim && (input.down || input.up || dir !== 0)) {
                      // 非 DK の投げもモーション制 (S-M4)。THROW_FRAMES のリリース F・行動可能 F
                      // を使い、リリースは進行側 (throwAnim) で行う。ふっとび計算は従来式のまま。
                      const taDir = input.down ? "d" : input.up ? "u" : dir === f.facing ? "f" : "b";
                      const frames = THROW_FRAMES[f.charId]?.[taDir] ?? { releaseF: 13, actF: 28, totalF: 28 };
                      f.throwAnim = { dir: taDir, cargo: false, transition: false, t: 0, releaseF: frames.releaseF, actF: frames.actF, totalF: frames.totalF, released: false };
                      // モーション開始の瞬間から無敵 (本家: 投げは 1〜releaseF が無敵)。
                      f.invuln = Math.max(f.invuln, FIGHTER_STEP * 2);
                  }
                  else if (f.throwAnim) {
                      // 投げモーション中は入力を捨てる (既に消費済み)。
                  }
                  else if (f.pummelCd <= 0) {
                      f.pummelCd = (PUMMEL_INTERVAL_F[f.charId] ?? 19) / 60;
                      // パンメルはキャラ別 (本家 §7: マリオ 1.3%、クルール 1.6%、
                      // スティーブ 1.5%、カズヤ 3.4% で全キャラ最強、ピカチュウ・カービィ・
                      // フォックス 1.0%、DK・クッパ・ガノン 1.6%)。未指定は 1.3%。
                      // カズヤの怒り (本家 §14-9): 怒り中はパンメルも ×1.1。
                      // S-D9b: パンメルも陳腐化対象 (本家: パンメルも陳腐化する)。
                      const pummelDmg = (FIGHTER_PUMMEL_DMG[f.charId] ?? 1.3) * fighterStaleDamageMult(f, "pummel") * (f.charId === "kazuya" && f.rage ? 1.1 : 1) * fighterV1DamageMult(state);
                      fighterPushStaleOnce(f, "pummel", state.frame);
                      victim.damage = Math.min(999, victim.damage + pummelDmg);
                      f.dealt += pummelDmg;
                      victim.taken += pummelDmg;
                      if (victim.charId === "kazuya" && victim.rage)
                          victim.rageTaken += pummelDmg;
                      victim.hitlag = Math.max(victim.hitlag, 0.05);
                      f.hitlag = Math.max(f.hitlag, 0.03);
                      // パンメルも小さなヒットストップ + 非対称の揺れ。
                      victim.hitShake = Math.max(victim.hitShake, 0.8);
                      f.hitShake = Math.max(f.hitShake, 0.35);
                      state.hitEvents.push({
                          attacker: f.id, victim: victim.id, damage: 1,
                          x: victim.x + victim.w / 2, y: victim.y, kb: 0, heavy: false,
                      });
                  }
              }
          }
          // ---- 吸い込み中 (吐く / 飲み込む) ----
          // カービィの吸い込み専用。ヨッシーのタマゴ産みも f.swallowing を使うが、
          // タマゴは吸い込みではないためこのブロックは発火させない (弱で吐き出し+
          // スター、必殺で飲み込みが誤発してタマゴが消えていた)。
          if (f.swallowing != null && f.charId === "kirby") {
              const victim = state.fighters.find((o) => o.id === f.swallowing);
              if (!victim || victim.swallowed == null) {
                  f.swallowing = null;
              }
              else if (f.attackBuffer > 0) {
                  f.attackBuffer = 0;
                  f.holdUsedAttack = true;
                  victim.swallowed = null;
                  f.swallowing = null;
                  victim.vx = f.facing * 760;
                  victim.vy = -320;
                  victim.grounded = false;
                  victim.damage = Math.min(999, victim.damage + 10 * fighterV1DamageMult(state));
                  f.dealt += 10 * fighterV1DamageMult(state);
                  victim.taken += 10 * fighterV1DamageMult(state);
                  victim.hitstun = 0.7;
                  victim.lastHitBy = f.id;
                  victim.flashing = 0.1;
                  fighterSpawnProjectile(state, f, "star", {
                      damage: 8, baseKb: 260, growthKb: 2.6, lift: 120,
                      vx: f.facing * 700, radius: 26, life: 1.2, gravity: 0,
                  });
              }
              else if (f.specialBuffer > 0) {
                  // 必殺で飲み込む (必殺バッファ P1 で拾う)。
                  f.specialBuffer = 0;
                  f.holdUsedSpecial = true;
                  victim.swallowed = null;
                  f.swallowing = null;
                  victim.damage = Math.min(999, victim.damage + 8 * fighterV1DamageMult(state));
                  f.dealt += 8 * fighterV1DamageMult(state);
                  victim.taken += 8 * fighterV1DamageMult(state);
                  victim.vy = -620;
                  victim.vx = f.facing * 120;
                  victim.grounded = false;
                  victim.hitstun = 0.5;
                  victim.lastHitBy = f.id;
              }
          }
          // ---- 移動 ----
          // 地上: 歩行 → 走行 (本家と同じ)。方向を押した瞬間は初速ダッシュで
          // バーストし、押し続けると走行速度まで加速する。離すとキャラ別トラクションで止まる。
          // 旧仕様は歩行速度までしか出ず、走行・ダッシュが存在しなかった。
          // PS2 Ice 形では stageFrictionMult (0.3) でトラクションが下がる (滑る)。
          const traction = (char.traction ?? 2400) * state.stageFrictionMult;
          if (canAct && !busy && !shielding) {
              const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
              if (dir !== 0 && moveScale > 0) {
                  if (f.grounded) {
                      // しゃがみ中は移動できない (仕様編 S-A2: SmashWiki「Crouch」。下を押しながら
                      // 左右を押しても歩行・走行しない。はいはいはキャラ別対応のため今回は未実装)。
                      // 攻撃中は moveScale が 0 でこのブロックに入らないため、下強・下スマッシュと競合しない。
                      // カズヤのクロウチダッシュはこの後の crouchDashT ブロックで速度を上書きするため影響なし。
                      if (input.down) {
                          f.vx = fighterApproach(f.vx, 0, traction * FIGHTER_STEP);
                          f.runT = 0;
                          f.dashing = false;
                          f.dashT = 0;
                      }
                      else {
                          const walkSpd = FIGHTER_WALK_SPEED * char.walkSpeed * moveScale;
                          const runSpd = FIGHTER_WALK_SPEED * (char.runSpeed ?? 1.5) * moveScale;
                          const dashSpd = FIGHTER_WALK_SPEED * (char.dashSpeed ?? 1.65) * moveScale;
                          const dirHeld = (dir > 0 && f.prevRight) || (dir < 0 && f.prevLeft);
                          const reversing = Math.sign(f.vx) !== 0 && Math.sign(f.vx) !== dir;
                          if (!dirHeld && Math.abs(f.vx) < walkSpd) {
                              // 初速ダッシュ: 静止状態からの押し始めはダッシュ速度まで一気に加速
                              f.vx = dir * dashSpd;
                              f.dashing = true;
                              f.dashT = 0;
                          }
                          else if (!dirHeld && reversing) {
                              // §5: 方向転換バースト (「後ろに下がるときにダッシュが歩きになる」の修正)。
                              // 逆方向を押した瞬間は初速ダッシュと同じバーストを出す。旧は 5200/s² の
                              // 緩い切り返しで約 14F 歩行速度帯に留まっていた。本家はダッシュ振り向き窓
                              // があるが、エンジンにはその状態がないためバーストで近似する。
                              f.vx = dir * dashSpd;
                              f.dashing = true;
                              f.dashT = 0;
                          }
                          else if (reversing) {
                              // 方向転換は速めに切り返す
                              f.vx = fighterApproach(f.vx, dir * runSpd, 5200 * FIGHTER_STEP);
                          }
                          else {
                              f.vx = fighterApproach(f.vx, dir * runSpd, FIGHTER_RUN_ACCEL * FIGHTER_STEP);
                          }
                          f.runT += FIGHTER_STEP;
                          // 地上での移動を 0.1 秒続ければ走行状態 (ダッシュ攻撃が出る)。
                          // 着地・攻撃後など、初速ダッシュを経ずに走り出したときの復帰用。
                          // dashT === 0 のときだけ新規ダッシュとして開始する (持続切れ後の再発火を防ぐ)。
                          if (f.runT > 0.1 && !f.dashing && f.dashT === 0) {
                              f.dashing = true;
                          }
                          // §5: ダッシュ持続 (キャラ別 dashFrames)。過ぎると走行へ移行し
                          // dashing が解除される。ダッシュ攻撃は初速ダッシュ／走行のどちらでも
                          // 出る (判定は runT > 0.05 かつ歩行速度以上)。
                          if (f.dashing) {
                              f.dashT += FIGHTER_STEP;
                              if (f.dashT >= (char.dashFrames ?? 10) / 60)
                                  f.dashing = false;
                          }
                          // 走行記憶: 走行中のはじき＋攻撃はダッシュ攻撃 (本家通り)。方向を
                          // 離すと runT/dashing は即リセットされるため、走行中だったことを
                          // 0.15 秒だけ覚えておく (§35)。条件はダッシュ攻撃と同じ
                          // (runT > 0.05 かつ歩行速度以上)。旧条件 (dashing && runT > 0.35)
                          // は dashFrames 導入後に両立不能となり、走行記憶が一切立たなくなった。
                          if (f.runT > 0.05 && Math.abs(f.vx) > FIGHTER_WALK_SPEED * char.walkSpeed)
                              f.runMemoryUntil = state.fightTime + 0.15;
                      }
                  }
                  else {
                      // 空中移動速度はキャラ別 (本家と同じく地上より遅いキャラが多い)。
                      // §5: 空中加速もキャラ別 (UFD stats 最大値。旧は全キャラ一律 1500)。
                      const spd = FIGHTER_WALK_SPEED * char.airSpeed * moveScale;
                      f.vx = fighterApproach(f.vx, dir * spd, (char.airAccel ?? FIGHTER_AIR_ACCEL) * FIGHTER_STEP);
                      f.runT = 0;
                      f.dashing = false;
                      f.dashT = 0;
                  }
                  // 向きは地上でしか変わらない (本家と同じ)。空中で方向キーを押しても
                  // 向きはジャンプしたときのままなので、後ろ+攻撃で空後が出る。
                  // しゃがみ中は向きも変わらない (仕様編 S-A2)。
                  if (!attacking && f.grounded && !input.down)
                      f.facing = dir > 0 ? 1 : -1;
              }
              else if (f.grounded) {
                  f.vx = fighterApproach(f.vx, 0, traction * FIGHTER_STEP);
                  f.runT = 0;
                  f.dashing = false;
                  f.dashT = 0;
              }
              else {
                  f.vx = fighterApproach(f.vx, 0, FIGHTER_AIR_FRICTION * FIGHTER_STEP);
              }
          }
          else if (f.grounded && !busy && !cargoAct) {
              f.vx = fighterApproach(f.vx, 0, traction * FIGHTER_STEP);
              f.runT = 0;
              f.dashing = false;
              f.dashT = 0;
          }
          else if (!f.grounded && !cargoAct) {
              // 空中では操作不能時 (ヒットストップ中など) でも空気抵抗で吹っ飛び速度は減衰する。
              // 旧仕様ではヒットストップ中に vx が一定のまま飛び続け、ブラストゾーンへ直行して即死していた。
              f.vx = fighterApproach(f.vx, 0, FIGHTER_AIR_FRICTION * FIGHTER_STEP);
              f.runT = 0;
              f.dashing = false;
              f.dashT = 0;
          }
          // ---- DK カーゴキャリー (本家 §5): ドンキーは担ぎ中に歩いて運べる。
          // 歩行のみ (走行なし) で速度は歩行の 1.1 倍 (旧 0.55 倍は逆で、本家より遅すぎた)。
          // 空中でも少し操縦できる。攻撃・シールド・回避は出せない (投げ・パンメルは使える)。
          // 投げモーション中は歩けない (本家: 投げ中は移動できない)。摩擦で止まる。
          if (cargoAct && !busy && f.jumpSquat <= 0) {
              if (f.throwAnim) {
                  if (f.grounded)
                      f.vx = fighterApproach(f.vx, 0, traction * FIGHTER_STEP);
                  else
                      f.vx = fighterApproach(f.vx, 0, FIGHTER_AIR_FRICTION * FIGHTER_STEP);
              }
              else {
                  const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
                  if (dir !== 0) {
                      if (f.grounded) {
                          const spd = FIGHTER_WALK_SPEED * char.walkSpeed * 1.1;
                          f.vx = fighterApproach(f.vx, dir * spd, FIGHTER_RUN_ACCEL * FIGHTER_STEP);
                          f.facing = dir > 0 ? 1 : -1;
                      }
                      else {
                          const spd = FIGHTER_WALK_SPEED * char.airSpeed * 0.7;
                          f.vx = fighterApproach(f.vx, dir * spd, (char.airAccel ?? FIGHTER_AIR_ACCEL) * FIGHTER_STEP);
                      }
                  }
                  else if (f.grounded) {
                      f.vx = fighterApproach(f.vx, 0, traction * FIGHTER_STEP);
                  }
                  else {
                      f.vx = fighterApproach(f.vx, 0, FIGHTER_AIR_FRICTION * FIGHTER_STEP);
                  }
              }
          }
          // ---- クロウチダッシュ (風神ステップ。本家 §14-9): 623 で発動する 19F のダッシュ。
          // 前方へダッシュ速度で進む。完全無敵は 2–4F (上半身無敵 1–12F は部分無敵のため
          // エンジンでは再現しない)。攻撃で風神拳・EWGF・龍の昇り蹴りへキャンセルできる。
          if (f.crouchDashT > 0) {
              f.crouchDashT = Math.max(0, f.crouchDashT - FIGHTER_STEP);
              f.vx = f.facing * FIGHTER_WALK_SPEED * (char.dashSpeed ?? 1.65);
              const cdElapsed = (19 / 60 - f.crouchDashT) * 60;
              if (cdElapsed >= 2 && cdElapsed < 4)
                  f.invuln = Math.max(f.invuln, 0.05);
          }
          // ---- ジャンプ (ジャンプスクワット: 本家と同じ 3F。カズヤだけ 7F) ----
          // ジャンプを押すとスクワットに入り、その後跳ぶ。スクワット終了時に
          // ジャンプをまだ押していればフルホップ、離していればショートホップ
          // (初速はフルホップの約 0.69 倍)。ジャンプ+攻撃の同時押しは
          // ショートホップ空中攻撃 (ダメージ 0.85 倍)。
          if (input.jump && !f.prevJump) {
              f.jumpBuffer = 0.15;
              f.jumpFromTap = false;
          }
          // 押しっぱなしのジャンプも、行動不能中 (回避・トロッコ) はバッファを維持する
          // (本家: ジャンプを押し続けると行動可能になった瞬間に跳ぶ。エッジだけだと
          // 回避中に押したジャンプが回避終了までに 0.15 秒で切れて跳べない)。
          else if (input.jump && busy) {
              f.jumpBuffer = 0.15;
              f.jumpFromTap = false;
          }
          // S-CTL1: タップジャンプ (本家: 上はじきでジャンプ。既定 ON)。
          // 発火は下のはじき検出ブロック (dirRelease) で行う。押下エッジで即発火
          // すると、上を保持しての上強がジャンプに吸われて空上になる (fix-check
          // §5/§35)。はじき=素早い押下→離脱なので、保持はチルト入力として扱う
          // (本家もスティックをゆっくり倒すとチルトになりジャンプしない)。
          // 攻撃・必殺を押している離脱は上強・上必殺を優先してジャンプにしない
          // (W+J = 上強のキーボード操作を壊さないため)。CPU は input.jump を
          // 直接立てるため影響なし。
          // スティーブのトロッコ (本家 §1): ジャンプで降りる (5F の降車モーション)。
          if (f.steveRiding && f.jumpBuffer > 0) {
              f.jumpBuffer = 0;
              f.jumpFromTap = false;
              fighterSteveDismount(state, f, true);
          }
          // 攻撃中のジャンプは出ない (本家と同じ。地上・空中の攻撃中にジャンプを押しても
          // 空中へは出ない。§53)。例外: フォックスのリフレクターは本家でジャンプ
          // キャンセル可 (C-F13)。クルールのガットチェックは同じ reflector 挙動だが
          // 本家でジャンプキャンセル不可のため、フォックスのみ対象。
          const reflectorJumpCancel = attacking && f.charId === "fox" && f.attack.kind === "downB" && fighterBehaviorOf(f, f.attack.kind) === "reflector";
          // ジャンプスクワット中の上攻撃キャンセル (本家: JC 上スマ・JC 上強)。
          // 上方向の攻撃は地上のチルト/スマッシュになる (はじき窓内ならスマッシュ、
          // 窓外ならチルト — 判定は後続の通常の攻撃開始ブロックに任せる)。
          // スマッシュ入力 (上はじき完了・上はじき保持中) はジャンプの由来を問わず
          // キャンセルする (本家の JC 上スマはジャンプボタンからでも出る)。
          // 保持だけの上攻撃 (チルト入力) はタップジャンプ由来のジャンプだけ
          // キャンセルする (ジャンプボタン由来は意図したジャンプのため、攻撃は
          // 従来通り空中攻撃の予約 = ショートホップ空上になる)。
          const jumpCancelUpAttack = f.attackBuffer > 0 &&
              (f.flickDir === "up" ||
                  (f.flickPressDir === "up" && state.fightTime - f.flickPressAt <= (4 * (state.stickSensitivity ?? 1)) / 60) ||
                  (input.up && f.jumpFromTap));
          let jumpCancelled = false;
          if (f.jumpSquat > 0) {
              f.jumpSquat -= FIGHTER_STEP;
              if (jumpCancelUpAttack && !f.pendingAerial) {
                  // ジャンプをやめ、地上攻撃へ。attackBuffer は消費せず、後続の
                  // 攻撃開始ブロックが同ティックにチルト/スマッシュ/DA を出す。
                  // canAct は jumpSquat>0 で false になっていたため、他の条件が
                  // 揃っていれば復帰させる (被弾中などは復帰しない。7846 行の式から
                  // jumpSquat の項だけを除いた再評価)。
                  f.jumpSquat = 0;
                  f.jumpBuffer = 0;
                  f.jumpFromTap = false;
                  f.pendingAerial = null;
                  jumpCancelled = true;
                  if (f.hitstun <= 0 && !dizzy && f.tauntT <= 0 && !grabbing && !f.punchCharging && f.punchCancelT <= 0 && !f.samusCharging && !f.fluddCharging && !f.linkBowCharging && !f.shieldBreakerCharging && !f.helpless && f.landingLag <= 0 && f.grabStartup <= 0 && f.grabWhiff <= 0 && f.downed <= 0 && f.crumple <= 0 && f.getupAttackT <= 0 && f.crouchDashT <= 0 && !f.steveFreefall && f.techLockT <= 0 && !f.throwAnim && f.buryEscapeT <= 0 && f.ledgeClimbLockT <= 0) {
                      canActBase = true;
                      canAct = f.shieldDrop <= 0;
                  }
              }
              else if (f.attackBuffer > 0 && !f.pendingAerial) {
                  // スクワット中の攻撃は「空中攻撃を出す」という予約だけする。
                  // 種類は離陸時の入力で決め直す (Space→W→J でも空上が出る)。
                  f.pendingAerial = fighterAerialKindFromInput(f, input);
                  f.attackBuffer = 0;
                  f.holdUsedAttack = true;
              }
              // 浮動小数点の誤差で 0.05 - 6/120 がごくわずかに正に残り、スクワットが
              // 1 ティック延びていた (3F → 実質 3.5F)。微小な残りは 0 とみなす。
              // 発動時に jumpSquat を 0 に戻さないと、翌ティックにもう一度発動して
              // ジャンプ初速が上書きされてしまう (フルホップが小ジャンプ化する)。
              if (!jumpCancelled && f.jumpSquat <= 1e-9) {
                  f.jumpSquat = 0;
                  f.jumpFromTap = false;
                  const short = !input.jump;
                  // 短ジャンプの速度倍率はキャラ別 (本家 FULL/SHORT 高さ比。
                  // DK 0.713 / Krool 0.640 / Steve 0.779 / Kazuya 0.816 / Yoshi 0.632、
                  // それ以外 0.69。JUMP_HEIGHTS 2026-11-15 §2)。
                  f.vy = char.jumpVel * (short ? (char.shortJumpMult ?? 0.69) : 1);
                  // ジャンプ初速ブースト (S-M2): 最初の 4F で 0.55×高度まで一気に上昇する。
                  // 小ジャンプも短縮後の高度でブーストする (本家の jump_initial_y は
                  // フル・小どちらにもかかる)。
                  fighterStartJumpBoost(f, char, f.vy);
                  f.grounded = false;
                  f.groundPlatform = -1;
                  // 担ぎ中のジャンプは 1 回のみ (本家: 担ぎジャンプは二段ジャンプを
                  // 消費しないが、担いでいる間は二段ジャンプが出せない)。
                  f.jumpsLeft = f.cargo ? 0 : char.jumps;
                  f.jumpBuffer = 0;
                  f.fastFall = false;
                  if (f.pendingAerial) {
                      // 離陸時の入力で種類を決め直す (押した瞬間の方向ではない)。
                      f.attack = { kind: fighterAerialKindFromInput(f, input), t: 0, hits: false, dmgScale: 0.85 };
                      f.pendingAerial = null;
                  }
              }
          }
          // T-2: 壁受け身ジャンプ (本家: 壁受け身後 5F 以内にジャンプ入力で壁から
          // 離れる方向へ跳ぶ。二段ジャンプを消費しない。全キャラ可 — 通常の壁ジャンプ
          // (canWallJump 限定) とは別物)。壁受け身の 6F 行動ロックを無視して出る
          // (ジャンプ自体が行動のため、ロックを消す)。
          if (f.wallTechJumpT > 0 && !f.grounded && f.jumpBuffer > 0 && !busy) {
              f.vy = char.jumpVel * 0.95;
              f.vx = f.wallTechAway * 420;
              f.facing = f.wallTechAway > 0 ? 1 : -1;
              f.wallTechJumpT = 0;
              f.jumpBuffer = 0;
              f.jumpFromTap = false;
              f.fastFall = false;
              f.techLockT = 0;
          }
          else if ((canActBase || cargoAct) && !busy && f.jumpBuffer > 0 && (!attacking || reflectorJumpCancel)) {
              if (reflectorJumpCancel)
                  f.attack = null; // リフレクターを解いてから跳ぶ
              if (f.grounded) {
                  if (jumpCancelUpAttack) {
                      // ジャンプ開始ティックに上攻撃が押された場合もジャンプキャンセル
                      // (上記参照)。ジャンプを出さず、attackBuffer を残して後続の
                      // 攻撃開始ブロックに地上攻撃を出させる。jumpBuffer も消す
                      // (残すと次ティックにスマッシュため中に跳んでしまう)。
                      f.jumpBuffer = 0;
                      f.jumpFromTap = false;
                  }
                  else {
                      f.jumpSquat = (char.jumpSquatF ?? 3) / 60;
                      f.jumpBuffer = 0;
                      if (f.attackBuffer > 0) {
                          f.pendingAerial = fighterAerialKindFromInput(f, input);
                          f.attackBuffer = 0;
                          f.holdUsedAttack = true;
                      }
                  }
              }
              else {
                  // 壁ジャンプ: 壁に張り付いた状態でジャンプすると壁から離れる方向へ跳ぶ
                  // (二段ジャンプを消費しない)。本家ではマリオ・ピカチュウ・フォックスのみ可。
                  const wdir = fighterWallSide(f, state);
                  if (wdir !== 0 && char.canWallJump) {
                      // 壁ジャンプの減衰 (本家 §3): 空中での連続壁ジャンプは初速が 0.96 倍ずつ減衰する。
                      // 1 回の制限は設けない (本家も壁ジャンプ自体は繰り返せる)。壁から離れるため
                      // 連続するには壁へ戻る必要があり、減衰と合わせて無限滞空にはならない。
                      const decay = Math.pow(0.96, f.wallJumps);
                      f.vy = char.jumpVel * 0.95 * decay;
                      f.vx = wdir * 420 * decay;
                      f.facing = wdir > 0 ? 1 : -1;
                      f.wallJumps += 1;
                      f.wallJumpUsed = true;
                      f.jumpBuffer = 0;
                      f.jumpFromTap = false;
                      f.fastFall = false;
                  }
                  else if (f.jumpsLeft > 0) {
                      // カービィの空中ジャンプは回を追うごとに低くなる (本家と同じ)
                      const idx = char.jumps - f.jumpsLeft;
                      const vel = char.doubleJumpVels
                          ? char.doubleJumpVels[Math.min(idx, char.doubleJumpVels.length - 1)]
                          : char.doubleJumpVel;
                      f.vy = vel;
                      // 二段ジャンプにも初速ブースト (S-M2)。
                      fighterStartJumpBoost(f, char, vel);
                      f.jumpsLeft -= 1;
                      f.jumpBuffer = 0;
                      f.jumpFromTap = false;
                      f.flashing = 0.12;
                      f.fastFall = false;
                      // ヨッシーの二段ジャンプアーマー (NEW_CHARS N4): 開始時にプール 120
                      // (engine KB 単位で 648) を設定。有効は 1–44F。攻撃や空中回避で消える。
                      if (f.charId === "yoshi") {
                          f.djArmor = 648;
                          f.djArmorT = 44 / 60;
                      }
                  }
              }
          }
          // ジャンプスクワットが始まったこのティックは canAct を更新する。
          // canAct はティック冒頭で計算済みのため、そのままだとスクワット開始と
          // 同じティックに攻撃・必殺ワザ・アピールなどが誤って出てしまう。
          if (f.jumpSquat > 0) {
              canActBase = false;
              canAct = false;
          }
          // ---- 急降下 (ファストフォール) ----
          // 空中で落下中に下を押した瞬間、落下速度を即座に 1.6 倍にする (本家と同じ)。
          // 押しっぱなしでは発動しない (頂点より前から下を押していても落ちない)。
          // 空中攻撃中は急降下を維持できる (本家の急降下空中攻撃と同じ)。
          if (canAct && !busy && !f.grounded && input.down && !f.prevDown && f.vy >= 0 && !f.fastFall) {
              f.fastFall = true;
              const ffVy = FIGHTER_MAX_FALL * char.fallSpeed * (char.fastFallMult ?? FIGHTER_FAST_FALL_MULT);
              f.vy = Math.max(f.vy, ffVy);
          }
          // ---- すり抜け足場から降りる ----
          // 地上で下を押した瞬間、乗っているすり抜け足場をすり抜けて降りる (本家と同じ)。
          // シールド+下はその場回避なので、回避中は発動しない。
          if (canAct && !busy && f.grounded && input.down && !f.prevDown && f.groundPlatform >= 0) {
              const gp = state.platforms[f.groundPlatform];
              if (gp && gp.oneWay) {
                  f.grounded = false;
                  f.groundPlatform = -1;
                  f.dropThrough = 0.25;
                  f.y += 4;
                  f.vy = Math.max(f.vy, 60);
              }
          }
          // ---- アピール ----
          if (canAct && !busy && input.taunt && !f.prevTaunt && f.grounded && !attacking) {
              // カズヤの横挑発は攻撃 (K-NEW-4。UFD: デモンズラース・総 89F・6/3/6%・
              // F18/31/47)。横挑発だけ攻撃化する手段がエンジンにないため、全ての
              // 挑発がデモンズラースになる (上・下挑発も攻撃化する制限あり)。
              f.tauntT = f.charId === "kazuya" ? 89 / 60 : 1.1;
              f.tauntHitIdx = 0;
          }
          // ---- DK ためパンチのチャージ (本家: B1回で自動ため開始、B再押しで発射。
          // リリースでは発射しない。フルチャージは 110F。サムスの chargeShot と同じ形)。
          // ため開始には 7F のため前ラグがある (本家: ため前 7F。P1)。
          // キャンセル (本家): シールド・つかみ・ジャンプでキャンセル可 (ため量は保持)。
          // シールド・つかみ・地上ジャンプは 4F、空中ジャンプは 5F の後隙
          // (UFD「4 to cancel with shield」、SmashWiki「空中ジャンプで 5F」)。
          // 後隙中は行動できない (punchCancelT)。ジャンプ・つかみはバッファ
          // (jumpBuffer/grabBuffer 0.15秒) が後隙明けに拾う。横スティックは
          // ロールになる (本家通り。下だけ押してもキャンセルにならない)。
          if (f.punchCharging) {
              // S-CTL1: タップジャンプ OFF のとき、上入力だけではジャンプキャンセルしない。
              const jumpEdge = (input.jump && !f.prevJump) || (state.tapJump !== false && input.up && !f.prevUp);
              const shieldEdge = (input.shield && !f.prevShield) || (input.grab && !f.prevGrab);
              const dirEdge = (input.left && !f.prevLeft) || (input.right && !f.prevRight);
              const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
              if (jumpEdge) {
                  // ジャンプキャンセル: 地上 4F / 空中 5F の後隙。ジャンプはバッファで後隙明けに出る。
                  f.punchCharging = false;
                  f.punchPreChargeT = 0;
                  f.punchCancelT = (f.grounded ? 4 : 5) / 60;
                  f.jumpBuffer = 0.15;
                  f.jumpFromTap = false;
              }
              else if (shieldEdge && dirEdge && dir !== 0 && f.grounded) {
                  // シールド+方向 = ロールキャンセル (本家)。ため量は保持。
                  f.punchCharging = false;
                  f.punchPreChargeT = 0;
                  f.holdUsedShield = true;
                  const back = dir !== f.facing;
                  const fr = fighterDodgeFramesFor(f, state, "roll", back);
                  f.dodge = { kind: "roll", dir: dir > 0 ? 1 : -1, t: 0, dur: fr.total / 60, back, inv: [fr.invStart, fr.invEnd] };
                  f.vx = dir * 640;
              }
              else if (shieldEdge && f.grounded) {
                  // シールド・つかみキャンセル: 4F の後隙。シールドは押しっぱなしなら
                  // 後隙明けに張られ、つかみは grabBuffer が後隙明けに拾う。
                  f.punchCharging = false;
                  f.punchPreChargeT = 0;
                  f.punchCancelT = 4 / 60;
              }
              else if (dirEdge && dir !== 0 && f.grounded) {
                  // 横スティックだけ = ロールキャンセル (本家)。ため量は保持。
                  f.punchCharging = false;
                  f.punchPreChargeT = 0;
                  const back = dir !== f.facing;
                  const fr = fighterDodgeFramesFor(f, state, "roll", back);
                  f.dodge = { kind: "roll", dir: dir > 0 ? 1 : -1, t: 0, dur: fr.total / 60, back, inv: [fr.invStart, fr.invEnd] };
                  f.vx = dir * 640;
              }
              else if (f.specialBuffer > 0) {
                  // B 再押しで発射 (ため量はそのまま)。リリースでは発射しない。
                  // 必殺バッファ (P1) で拾うため、硬直明けの再押しも発射できる。
                  f.specialBuffer = 0;
                  f.holdUsedSpecial = true;
                  f.punchCharging = false;
                  f.punchPreChargeT = 0;
                  f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "chargePunch", charge: f.punchCharge, grounded: f.grounded };
                  f.punchCharge = 0;
              }
              else if (f.punchPreChargeT > 0) {
                  // ため前ラグ (7F) の間はため量が増えない。
                  f.punchPreChargeT = Math.max(0, f.punchPreChargeT - FIGHTER_STEP);
              }
              else {
                  f.punchCharge = Math.min(1, f.punchCharge + FIGHTER_STEP / (110 / 60));
                  // 浮動小数点の累積誤差で 1.0 ちょうどにならない (220 tick 後に 0.9999999999999958) と
                  // fighterArmorFor / fighterAttackDefOf の `>= 1` が永遠に真にならないので、誤差範囲で 1 に丸める。
                  if (f.punchCharge > 1 - 1e-9)
                      f.punchCharge = 1;
              }
          }
          // ---- サムスのチャージショットのため (NEW_CHARS N10) ----
          // B 長押しでため続け、離すと発射する。シールド・つかみ・ジャンプ・方向の
          // 入力でキャンセルでき、ため量は保持される。再度 B で途中から再開できる。
          // フルチャージは 125F (約 2.08 秒)。ため中は移動できない。
          // ため状態に入るまで 13F の前ラグがある (C-SA8。本家: 13F かかる)。
          if (f.charId === "samus" && f.samusCharging) {
              const cancel = (input.shield && !f.prevShield) || (input.grab && !f.prevGrab) || (input.jump && !f.prevJump) ||
                  (input.left && !f.prevLeft) || (input.right && !f.prevRight) ||
                  (input.up && !f.prevUp) || (input.down && !f.prevDown);
              if (cancel) {
                  f.samusCharging = false;
                  f.samusPreChargeT = 0;
              }
              else if (input.special) {
                  // ため前ラグ中はため量が増えない (DK のためパンチと同型)。
                  if (f.samusPreChargeT <= 0) {
                      f.samusCharge = Math.min(1, f.samusCharge + FIGHTER_STEP / (125 / 60));
                  }
              }
              else {
                  f.samusCharging = false;
                  f.samusPreChargeT = 0;
                  f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "chargeShot", grounded: f.grounded };
              }
          }
          // ---- リンクの弓矢のため (C-L3。本家: F15-16 からため開始、フルチャージ 36F。
          // B 長押しでため続け、離すと発射する。サムスのチャージショットと同型だが、
          // キャンセル (シールド・つかみ・ジャンプ・方向) でため量は消える (本家通り)。
          // ため中は移動できない。ため量は attack.charge に渡す (発生・総F・ダメージ・速度)。
          if (f.charId === "link" && f.linkBowCharging) {
              const cancel = (input.shield && !f.prevShield) || (input.grab && !f.prevGrab) || (input.jump && !f.prevJump) ||
                  (input.left && !f.prevLeft) || (input.right && !f.prevRight) ||
                  (input.up && !f.prevUp) || (input.down && !f.prevDown);
              if (cancel) {
                  f.linkBowCharging = false;
                  f.linkBowPreChargeT = 0;
                  f.linkBowCharge = 0;
              }
              else if (input.special) {
                  // ため前ラグ中はため量が増えない (サムスのチャージショットと同型)。
                  if (f.linkBowPreChargeT <= 0) {
                      f.linkBowCharge = Math.min(1, f.linkBowCharge + FIGHTER_STEP / (36 / 60));
                      if (f.linkBowCharge > 1 - 1e-9)
                          f.linkBowCharge = 1;
                  }
              }
              else {
                  f.linkBowCharging = false;
                  f.linkBowPreChargeT = 0;
                  f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "arrow", charge: f.linkBowCharge, grounded: f.grounded };
                  f.linkBowCharge = 0;
              }
          }
          // ---- マリオの F.L.U.D.D. のため (C-MA1) ----
          // B 長押しでため続け、離すと発射する。キャンセルでため量は保持される。
          // フルチャージは 100F。ため中は移動できない (サムスのチャージショットと同型)。
          if (f.charId === "mario" && f.fluddCharging) {
              const cancel = (input.shield && !f.prevShield) || (input.grab && !f.prevGrab) || (input.jump && !f.prevJump) ||
                  (input.left && !f.prevLeft) || (input.right && !f.prevRight) ||
                  (input.up && !f.prevUp) || (input.down && !f.prevDown);
              if (cancel) {
                  f.fluddCharging = false;
                  f.fluddPreChargeT = 0;
              }
              else if (input.special) {
                  // ため前ラグ中はため量が増えない (サムスのチャージショットと同型)。
                  // 前ラグの減算はタイマー欄 (上の f.fluddPreChargeT) で行う。
                  if (f.fluddPreChargeT <= 0) {
                      f.fluddCharge = Math.min(1, f.fluddCharge + FIGHTER_STEP / (100 / 60));
                  }
              }
              else {
                  f.fluddCharging = false;
                  f.fluddPreChargeT = 0;
                  f.attack = { kind: "downB", t: 0, hits: false, behavior: "fludd", grounded: f.grounded, charge: f.fluddCharge };
                  f.fluddCharge = 0;
              }
          }
          // ---- マルスのシールドブレイカーのため (NEW_CHARS N9) ----
          // B 長押しでため続け、離すと発射する。キャンセルでため量は保持される。
          // フルチャージは 60F。ため中は移動できない。
          // 角度変更 (C-M11): 上/下入力はためキャンセルではなく角度変更になる
          // (本家: 上/下に角度変更可)。空中でためると空中運動量を失い、
          // リリース時に前方へ運動量が付く (未ため 0.5・フル 2.0 単位/F)。
          if (f.charId === "marth" && f.shieldBreakerCharging) {
              const cancel = (input.shield && !f.prevShield) || (input.grab && !f.prevGrab) || (input.jump && !f.prevJump) ||
                  (input.left && !f.prevLeft) || (input.right && !f.prevRight);
              // 上/下は角度変更 (ためは続く)。上 = 1、下 = -1。
              if (input.up && !f.prevUp)
                  f.shieldBreakerAngle = 1;
              if (input.down && !f.prevDown)
                  f.shieldBreakerAngle = -1;
              // 空中ためは運動量を失う (本家と同じ)。
              if (!f.grounded)
                  f.vx = fighterApproach(f.vx, 0, 1500 * FIGHTER_STEP);
              if (cancel) {
                  f.shieldBreakerCharging = false;
              }
              else if (input.special) {
                  f.shieldBreakerCharge = Math.min(1, f.shieldBreakerCharge + FIGHTER_STEP / (60 / 60));
                  // 浮動小数点の累積誤差で 1.0 ちょうどにならない (120 tick 後に
                  // 0.9999999999999989) と `>= 1` が永遠に真にならないので、誤差範囲で
                  // 1 に丸める (DK のためパンチと同じ 1 行スナップ。P1)。
                  if (f.shieldBreakerCharge > 1 - 1e-9)
                      f.shieldBreakerCharge = 1;
              }
              else {
                  f.shieldBreakerCharging = false;
                  // 空中リリースは前方へ運動量が付く (本家: 未ため 0.5・フル 2.0 単位/F
                  // ≒ 175〜700px/s)。地上リリースは運動量なし。
                  if (!f.grounded)
                      f.vx = f.facing * (175 + 525 * f.shieldBreakerCharge);
                  f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "shieldBreaker", grounded: f.grounded };
              }
          }
          // ---- スマッシュのため ----
          if (f.smashCharge) {
              const sc = f.smashCharge;
              sc.t += FIGHTER_STEP;
              f.vx = fighterApproach(f.vx, 0, FIGHTER_GROUND_FRICTION * FIGHTER_STEP);
              const released = !input.attack;
              const cancel = input.shield && !f.prevShield;
              if (cancel) {
                  f.smashCharge = null;
              }
              else if (released) {
                  // 離したらため量に応じたスマッシュ (ため量 0 でもスマッシュ。本家の通り)。
                  // 旧「0.12 秒未満はチルト」は廃止 (FEEL_COMPLAINTS §4)。
                  f.attack = { kind: sc.kind, t: 0, hits: false, charge: Math.min(1, sc.t) };
                  f.smashCharge = null;
              }
              else if (sc.t >= 1.0) {
                  f.attack = { kind: sc.kind, t: 0, hits: false, charge: 1 };
                  f.smashCharge = null;
              }
          }
          // ---- つかみ開始 (つかみボタン or シールド中に攻撃) ----
          // シールドつかみは 10F (本家: シールド解除 4F + 発生 6F。C-M14)。10F 後に判定し、相手が離れていれば空振りになる。
          const grabEdge = f.grabBuffer > 0 || (f.attackBuffer > 0 && f.shielding);
          // 地獄門はしゃがみダッシュ中でも出せる (196Z3 追加2)。323 の入力自体が
          // 風神ステップ (crouchDashT) を出すため、canActBase (crouchDashT <= 0 を含む)
          // だけだと 323+つかみが常に弾かれる。しゃがみダッシュ中は hitstun だけ別に確認する
          // (風神ステップは行動可能な状態からのみ出るため、他の canActBase 条件は満たされている)。
          const canActGates = canActBase || (f.crouchDashT > 0 && f.hitstun <= 0);
          // 地獄門 (本家 §14-9): ↘↓↘ + つかみでコマンドつかみが出る (通常つかみより優先)。
          // ボタン版の横必殺 (sideB) も同じワザ (二段構え)。
          if (f.charId === "kazuya" && canActGates && !busy && grabEdge && f.grounded && !attacking && !f.smashCharge && f.grabCooldown <= 0 && f.grabStartup <= 0 &&
              fighterMatchCmdPattern(f, [3, 2, 3], 0.25, state.fightTime)) {
              f.grabBuffer = 0;
              f.attackBuffer = 0;
              f.holdUsedGrab = true;
              f.holdUsedAttack = true;
              // 風神ステップをキャンセルして地獄門に入る。
              f.crouchDashT = 0;
              f.attack = { kind: "gatesOfHell", t: 0, hits: false, grounded: f.grounded };
          }
          else if (canActBase && !busy && grabEdge && f.grounded && !attacking && !f.smashCharge && f.grabCooldown <= 0 && f.grabStartup <= 0) {
              f.grabBuffer = 0;
              f.attackBuffer = 0;
              f.holdUsedGrab = true;
              f.holdUsedAttack = true;
              if (f.shielding) {
                  // シールドつかみ (S-M10。本家: シールド解除 4F + つかみ発生)。
                  // 発生はキャラ別 (GRAB_STARTUP_F)。マリオ 6+4=10F・サムス 15+4=19F・
                  // ヨッシー 14+4=18F・スティーブ 13+4=17F。旧 10F 固定は誤り。
                  f.grabStartup = ((GRAB_STARTUP_F[f.charId] ?? 6) + 4) / 60;
                  f.grabKind = "stand";
              }
              else {
                  // 立ちつかみはキャラ別発生 (本家 §14-1)。発生中は行動できない。
                  // 発生が明けたら下の発生待ちブロックが fighterTryGrabConnect を呼ぶ。
                  // ダッシュつかみ・振り向きつかみ (本家 §14-1 / C-A4): 走行中は発生 +3F、
                  // 振り向き (走行中に逆を向いてつかむ) は +4F。マルスは立ち 6F /
                  // ダッシュ 9F / 振り向き 10F (UFD)。向きの反転はそのティックの
                  // 入力反転でも拾う (向きが先に反転している場合があるため)。
                  const runDir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
                  const wasRunning = f.dashing || state.fightTime <= f.runMemoryUntil;
                  const pivoting = runDir !== 0 && wasRunning &&
                      (runDir !== f.facing || (runDir === -1 && f.prevRight) || (runDir === 1 && f.prevLeft));
                  const dashGrab = !pivoting && f.dashing;
                  f.grabKind = pivoting ? "pivot" : dashGrab ? "dash" : "stand";
                  const ex = GRAB_EXTRA_F[f.charId];
                  const extraF = f.grabKind === "pivot" ? (ex?.pivot ?? 4) : f.grabKind === "dash" ? (ex?.dash ?? 3) : 0;
                  const startupF = (GRAB_STARTUP_F[f.charId] ?? 0) + extraF;
                  if (startupF > 0) {
                      f.grabStartup = startupF / 60;
                  }
                  else if (!fighterTryGrabConnect(f, state)) {
                      // 発生 0 のキャラ (GRAB_STARTUP_F 未登録の新キャラのみ) は即判定。
                      // つかみ空振りは後隙 (C-L11。リンク 34/42/37F・他は 30F)。
                      const whiffF = GRAB_WHIFF_F[f.charId]?.[f.grabKind] ?? 30;
                      f.grabCooldown = whiffF / 60;
                      f.grabWhiff = whiffF / 60;
                      // カズヤの怒り (本家 §14-9): つかみを外すと怒りの終了条件に加算する。
                      if (f.charId === "kazuya" && f.rage)
                          f.rageMissed += 1;
                  }
              }
          }
          // サムスの空中つかみ (Zエア・テザー) (本家 §4 / C-A3): 空中でつかみを押すと
          // グラップルビームを出す。向いている側の崖に届けばテザーでつかまる。
          // 地面に触れずに 3 回まで (着地でリセット)。崖つかみ回数 (6 回制限) に加算。
          // 硬直 30F は grabStartup でロックし、外したら発生待ちが空振りにする。
          // Zエア (C-SA1。本家): 空中つかみは攻撃でもある (2.5% + 4.0%、総 59F)。
          // テザーと同時に Zエア攻撃 (kind "air") を出す。
          if (f.charId === "samus" && canActBase && !busy && grabEdge && !f.grounded && !attacking && !f.smashCharge && f.grabCooldown <= 0 && f.grabStartup <= 0 && !f.tether && f.tetherUsed < 3) {
              f.grabBuffer = 0;
              f.attackBuffer = 0;
              f.holdUsedGrab = true;
              f.holdUsedAttack = true;
              f.tetherUsed += 1;
              const main = fighterMainPlatform(state);
              const edgeX = f.facing === -1 ? main.x : main.x + main.w;
              f.tether = { t: 0, tx: edgeX, ty: main.y };
              f.grabStartup = 30 / 60;
              // Zエア攻撃 (fighterAttackDefOf でサムス専用の Zエア定義に上書きされる)。
              f.attack = { kind: "air", t: 0, hits: false, grounded: false };
          }
          // シールドつかみの発生待ち (判定は fighterTryGrabConnect で行う)
          if (f.grabStartup > 0) {
              f.grabStartup -= FIGHTER_STEP;
              if (f.grabStartup <= 0) {
                  f.grabStartup = 0;
                  if (f.tether) {
                      // サムスのテザー (C-A3): 空中つかみは崖へのテザーで、相手は掴まない。
                      // つかみ判定のアクティブ窓はなく、硬直 30F が明けたらそのまま空振り後隙。
                      const whiffF = GRAB_WHIFF_F[f.charId]?.[f.grabKind] ?? 30;
                      f.grabCooldown = whiffF / 60;
                      f.grabWhiff = whiffF / 60;
                  }
                  else {
                      // 発生が明けたらアクティブ窓を開始 (本家: 判定が 2-15F 出続ける)。
                      // 初回の判定は下のアクティブ窓ブロックが同ティックで行う。
                      f.grabActive = (GRAB_ACTIVE_F[f.charId] ?? 2) / 60;
                  }
              }
          }
          // つかみ判定のアクティブ窓 (本家: 発生Fから持続終了Fまで毎ティック判定)。
          // 窓の間に掴めればつかみ成立。窓が切れたら空振り後隙 (GRAB_WHIFF_F)。
          if (f.grabActive > 0) {
              f.grabActive -= FIGHTER_STEP;
              // サムスのテザー (C-A3): 空中つかみは崖へのテザーで、相手は掴まない。
              const grabbed = f.grounded && fighterTryGrabConnect(f, state);
              if (grabbed) {
                  f.grabActive = 0;
              }
              else if (f.grabActive <= 0) {
                  // つかみ空振りは後隙 (C-L11。GRAB_WHIFF_F は FAF - 発生F)。
                  const whiffF = GRAB_WHIFF_F[f.charId]?.[f.grabKind] ?? 30;
                  f.grabCooldown = whiffF / 60;
                  f.grabWhiff = whiffF / 60;
                  // カズヤの怒り (本家 §14-9): つかみを外すと怒りの終了条件に加算する。
                  if (f.charId === "kazuya" && f.rage)
                      f.rageMissed += 1;
              }
          }
          // ---- カズヤのコマンド入力ワザ (本家 §14-9) ----
          // クロウチダッシュ中の攻撃で風神拳・EWGF・龍の昇り蹴り・レイジドライブへキャンセルする。
          if (f.charId === "kazuya" && f.crouchDashT > 0 && !attacking && !f.smashCharge && !shielding) {
              // スピニングデーモン→レフトフック (K-NEW-2。UFD: 623B。しゃがみダッシュ中に
              // B を押すと出る。1段目 7.0% F10-11・2段目 14.5% F34-35・総 66F)。
              if (f.specialBuffer > 0) {
                  f.specialBuffer = 0;
                  f.holdUsedSpecial = true;
                  f.attack = { kind: "spinningDemon", t: 0, hits: false, grounded: f.grounded };
                  f.crouchDashT = 0;
                  f.cmdHoldAt = -1;
              }
              else if (f.rage && f.attackBuffer > 0) {
                  // 怒り中は A を押したら即レイジドライブ (コマンド入力版。発生 10F / 総 54F)。
                  f.attackBuffer = 0;
                  f.holdUsedAttack = true;
                  f.attack = { kind: "rageDrive", t: 0, hits: false, command: true, grounded: f.grounded };
                  f.crouchDashT = 0;
                  f.cmdHoldAt = -1;
              }
              else if (f.attackBuffer > 0 && f.cmdHoldAt < 0) {
                  // A を押した: EWGF かどうかを判定する。本家は ↘ の 2F 前・同時・2F 後の
                  // 5F 窓 (Dragdown「2F 以内」。SmashWiki は 3F 窓と書くが Dragdown の
                  // 「2F 以内」を採用。キーボードでは ±1F = 3F 窓は厳しすぎた。196Z3 追加2)。
                  // 攻撃ボタンを押した時刻と ↘ の入力時刻の差で判定する。
                  f.attackBuffer = 0;
                  f.holdUsedAttack = true;
                  const three = f.cmdHistory.filter((h) => h.code !== 5).slice(-1)[0];
                  const justFrame = three && three.code === 3 && f.attackEdgeAt >= 0 && Math.abs(f.attackEdgeAt - three.t) <= 2 / 60 + 1e-9;
                  if (justFrame) {
                      f.attack = { kind: "ewgf", t: 0, hits: false, grounded: f.grounded };
                      f.crouchDashT = 0;
                  }
                  else {
                      // タメ判定を開始する (A を離したら風神拳、5F 持ち続けたら龍の昇り蹴り)。
                      f.cmdHoldAt = state.fightTime;
                  }
              }
          }
          // タメ判定の解決: A を離したら風神拳、5F 持ち続けたら龍の昇り蹴り。
          // クロウチダッシュが終わる前に決まらなければ、その時点の A の状態で決める。
          if (f.charId === "kazuya" && f.cmdHoldAt >= 0 && !attacking) {
              if (!input.attack) {
                  f.attack = { kind: "wgf", t: 0, hits: false, grounded: f.grounded };
                  f.crouchDashT = 0;
                  f.cmdHoldAt = -1;
              }
              else if (state.fightTime - f.cmdHoldAt >= 5 / 60 || f.crouchDashT <= 0) {
                  f.attack = { kind: "dragonUppercut", t: 0, hits: false, grounded: f.grounded };
                  f.crouchDashT = 0;
                  f.cmdHoldAt = -1;
              }
          }
          // ---- 拾った王冠を投げる (本家: 投げアイテム。地上で攻撃を押すと投げる) ----
          // S-SP1: 投げアイテムも攻撃のため、その場回避の攻撃用FAFから出せる。
          if (f.heldCrownOf != null && canAct && !busyAttack && f.attackBuffer > 0 && !attacking && !shielding && !f.smashCharge && f.grounded) {
              f.attackBuffer = 0;
              f.holdUsedAttack = true;
              fighterThrowHeldCrown(state, f);
          }
          // ---- 通常攻撃の開始 ----
          // タンブル中の空中攻撃 (本家 §1): タンブル開始 45F 後から、ヒットストゥン中でも
          // 空中攻撃が出せる (ヒットストゥンキャンセル)。出したら硬直とタンブルが消える。
          // 旧 25F は本家より早すぎたため 45F に修正 (2026-11-18)。
          // S-D1b: 空中攻撃キャンセルも速度条件あり (本家 §9)。45F 以降かつ現在の
          // ふっとばし速度が 2 単位 (≒389px/s) 未満のときのみ可。換算は近似。
          const tumbleAerialCancel = f.tumble && f.tumbleT >= 45 / 60 && !f.grounded && fighterLaunchSpeedNow(f) < 389;
          // ---- はじき入力 (スマッシュ入力。本家: 方向をはじく＋攻撃) ----
          // 方向キーを押してから離すまでの時間が窓以内 (横 6F・縦 4F、感度「中」。
          // SMASH_ALL part-rules §2.1-2.2) なら、その直後の攻撃はスマッシュために
          // 入る。窓を超えた遅いはじきはチルトになる。方向を押したまま (離さずに)
          // 攻撃しても、押下エッジから窓以内ならスマッシュになる (196Z3 7-1。
          // 旧「方向＋攻撃の同時押しは常にチルト」は本家と逆だったため廃止)。
          // キーボードはスティックの倒し込み速度を測れないため、押下→離脱の時間を
          // 「はじき」とみなす。
          // 期限切れのはじきはここで消す (攻撃側で期限を見れば十分だが、状態の
          // 残りカスを残さない)。
          if (f.flickDir !== null && state.fightTime > f.flickReadyUntil) {
              f.flickDir = null;
              f.flickReadyUntil = -1;
          }
          {
              // S-CTL1: スティック感度 (低 0.5 / 中 1 / 高 1.5)。フリック判定の窓を
              // 感度倍する (中 = 横 6F / 縦 4F。低 = 横 3F / 縦 2F、高 = 横 9F / 縦 6F)。
              const sens = state.stickSensitivity ?? 1;
              const FLICK_WINDOW_SIDE = (6 * sens) / 60;
              const FLICK_WINDOW_VERT = (4 * sens) / 60;
              const flickDirNow = input.down ? "down" : input.up ? "up" : input.left || input.right ? "side" : null;
              const dirEdge = (input.right && !f.prevRight) || (input.left && !f.prevLeft) || (input.up && !f.prevUp) || (input.down && !f.prevDown);
              const dirRelease = (!input.right && f.prevRight) || (!input.left && f.prevLeft) || (!input.up && f.prevUp) || (!input.down && f.prevDown);
              if (dirEdge && flickDirNow !== null) {
                  // 押下開始: 走行中だったかを記憶する (走行記憶は 0.15 秒)。
                  f.flickPressAt = state.fightTime;
                  f.flickPressDir = flickDirNow;
                  f.flickWasRunning = state.fightTime <= f.runMemoryUntil;
              }
              if (dirRelease && f.flickPressDir !== null) {
                  const window = f.flickPressDir === "side" ? FLICK_WINDOW_SIDE : FLICK_WINDOW_VERT;
                  if (state.fightTime - f.flickPressAt <= window) {
                      f.flickDir = f.flickPressDir;
                      f.flickReadyUntil = state.fightTime + window;
                      // S-CTL1: タップジャンプは上はじきの完了で発動する (上記参照)。
                      // 攻撃・必殺を押している離脱は上強・上必殺を優先してジャンプにしない。
                      if (f.flickPressDir === "up" && state.tapJump !== false && !input.attack && !input.special) {
                          f.jumpBuffer = 0.15;
                          f.jumpFromTap = true;
                      }
                  }
                  f.flickPressAt = -1;
                  f.flickPressDir = null;
              }
          }
          // S-SP1: その場回避の攻撃用FAF からは攻撃が出せる (busyAttack)。
          if ((canAct || tumbleAerialCancel) && !busyAttack && f.attackBuffer > 0 && f.attackCooldown <= 0 && !attacking && !shielding && !f.smashCharge) {
              f.attackBuffer = 0;
              f.holdUsedAttack = true;
              // ダブルダッシュアタック (K-NEW-3。UFD: 66A。直近の方向履歴が 66
              // (2 回の前入力) ならカズヤはダッシュ攻撃の代わりに 66A を出す。
              // 通常の 1 回の前入力からのダッシュ攻撃はそのまま)。
              const doubleDash = f.charId === "kazuya" && fighterMatchCmdPattern(f, [6, 6], 20 / 60, state.fightTime);
              if (!f.grounded) {
                  f.attack = { kind: fighterAerialKindFromInput(f, input), t: 0, hits: false };
                  if (tumbleAerialCancel) {
                      f.hitstun = 0;
                      f.tumble = false;
                      f.tumbleT = 0;
                  }
              }
              else if (
              // カズヤのコマンド入力 (本家 §14-9 / 196Z3 追加2): クロウチダッシュの
              // モーション (→↓↘・↘↓↘・63・63236 等の部分列、12F 窓) が履歴にあり、
              // クロウチダッシュ中でない (既に終わった/出なかった) 場合に A を押すと、
              // 新たにクロウチダッシュを出してコマンド技へ繋げる。クロウチダッシュ中の
              // A は上の専用ブロックで処理済みのため、ここは crouchDashT <= 0 の場合のみ。
              // 通常技 (横強・下強・DA・スマッシュ) よりコマンド技を優先する。
              // 怒り中は即レイジドライブ、↘ と A の同時押し (±2F) は EWGF、
              // それ以外はタメ判定 (離したら風神拳、5F 持ち続けたら龍の昇り蹴り) へ。
              f.charId === "kazuya" && f.crouchDashT <= 0 && f.cmdHoldAt < 0 &&
                  fighterMatchCmdSubsequence(f, 12 / 60, state.fightTime)) {
                  if (f.rage) {
                      f.attack = { kind: "rageDrive", t: 0, hits: false, command: true, grounded: f.grounded };
                  }
                  else {
                      const three = f.cmdHistory.filter((h) => h.code !== 5).slice(-1)[0];
                      const justFrame = three && three.code === 3 && f.attackEdgeAt >= 0 && Math.abs(f.attackEdgeAt - three.t) <= 2 / 60 + 1e-9;
                      if (justFrame) {
                          f.attack = { kind: "ewgf", t: 0, hits: false, grounded: f.grounded };
                      }
                      else {
                          // タメ判定を開始する (A を離したら風神拳、5F 持ち続けたら龍の昇り蹴り)。
                          // クロウチダッシュを新たに出し、次ティック以降のタメ解決ブロックに任せる。
                          f.crouchDashT = 19 / 60;
                          f.cmdHoldAt = state.fightTime;
                      }
                  }
              }
              else if (
              // 魔神拳 (本家 §14-9): しゃがみを離してから 19F 以内にニュートラル A で
              // 出る起き上がり攻撃 (UFD)。しゃがみ中の A ではない (従来の条件は誤り)。
              f.charId === "kazuya" && !input.down && !input.left && !input.right && f.uncrouchAt >= 0 && state.fightTime - f.uncrouchAt <= 19 / 60) {
                  f.attack = { kind: "demonGodFist", t: 0, hits: false };
                  f.dgfReversed = false;
                  f.uncrouchAt = -1;
              }
              else if (
              // 方向保持中のスマッシュ (196Z3 7-1。本家: はじき＋攻撃)。
              // 方向を押したまま (離さずに) 攻撃しても、押下エッジから窓以内
              // (横 6F・縦 4F) ならスマッシュになる。旧仕様は「方向保持＋攻撃＝
              // 常にチルト」に決め打ちし、スマッシュは tap-tap (離してから攻撃)
              // のみだったため、本家式のはじき＋攻撃が 21/21 失敗していた。
              // 押下が同ティックの同時押しはチルト (§3「D+J 同時押しは横強」。
              // 同ティックは fightTime - flickPressAt = 0 になるため > 0 で除外)。
              // 走行中のはじきはダッシュ攻撃になる (本家通り)。DA 分岐より前に
              // 置く (DA 分岐は走行中の方向保持を横取りするため)。
              f.flickPressAt >= 0 && f.flickPressDir !== null &&
                  state.fightTime > f.flickPressAt &&
                  // S-CTL1: 方向保持スマッシュの窓もスティック感度で倍する
                  // (低 3F/2F・中 6F/4F・高 9F/6F)。離してから攻撃する側の窓と同じ値。
                  state.fightTime - f.flickPressAt <= (f.flickPressDir === "side" ? (6 * (state.stickSensitivity ?? 1)) / 60 : (4 * (state.stickSensitivity ?? 1)) / 60) &&
                  ((f.flickPressDir === "side" && (input.left || input.right)) ||
                      (f.flickPressDir === "up" && input.up) ||
                      (f.flickPressDir === "down" && input.down))) {
                  if (f.flickWasRunning) {
                      f.attack = { kind: doubleDash ? "doubleDashAttack" : "dash", t: 0, hits: false };
                      f.vx = f.facing * Math.max(420, Math.abs(f.vx));
                  }
                  else {
                      f.smashCharge = {
                          kind: f.flickPressDir === "side" ? "fsmash" : f.flickPressDir === "up" ? "usmash" : "dsmash",
                          t: 0,
                      };
                  }
                  f.flickPressAt = -1;
                  f.flickPressDir = null;
                  f.flickDir = null;
                  f.flickReadyUntil = -1;
              }
              else if (f.runT > 0.05 &&
                  ((input.left && f.prevLeft) || (input.right && f.prevRight))) {
                  // ダッシュ攻撃: 走行中 (初速ダッシュ／走行のどちらでも) に方向を
                  // 押したまま攻撃 (本家と同じ)。走り出し直後 5F 以内はダッシュ攻撃に
                  // ならず横強になる (FEEL_COMPLAINTS §4)。方向を前から押している
                  // ことが条件。旧条件 (dashing && runT > 0.35) は dashFrames 導入後に
                  // 両立不能となり、ダッシュ攻撃が一切出なくなったため修正 (§5)。
                  // 速度項 (|vx| > 歩行速度) は 2026-11-18 に除去: 地上攻撃直後は
                  // その攻撃の moveScale で vx が低く抑えられ (マリオ横強 moveScale 0.2
                  // → vx 123 < 閾値 410)、連続攻撃でダッシュ攻撃が横強に吸われた。
                  // runT は攻撃中も数え続けるため、runT + 方向保持 2ティックのみで
                  // 十分に走行を判定できる。
                  f.attack = { kind: doubleDash ? "doubleDashAttack" : "dash", t: 0, hits: false };
                  f.vx = f.facing * Math.max(420, Math.abs(f.vx));
              }
              else if (state.fightTime <= f.flickReadyUntil && f.flickDir !== null) {
                  // スマッシュ: はじき＋攻撃でために入る (本家通り)。
                  // 離すとため量に応じたスマッシュが出る (ため量 0 でもスマッシュ)。
                  // 走行中のはじきはダッシュ攻撃になる (本家通り。走行中に方向を
                  // 離しても runT/dashing は即リセットされるため、走行記憶で判定する)。
                  if (f.flickWasRunning) {
                      f.attack = { kind: doubleDash ? "doubleDashAttack" : "dash", t: 0, hits: false };
                      f.vx = f.facing * Math.max(420, Math.abs(f.vx));
                  }
                  else {
                      f.smashCharge = {
                          kind: f.flickDir === "side" ? "fsmash" : f.flickDir === "up" ? "usmash" : "dsmash",
                          t: 0,
                      };
                  }
                  f.flickDir = null;
                  f.flickReadyUntil = -1;
              }
              else {
                  const dir = input.down ? "down" : input.up ? "up" : input.left || input.right ? "side" : "neutral";
                  if (dir === "neutral") {
                      // 弱の連段 (C-MA11): 地上の弱は 1 段目から始める。
                      f.attack = { kind: "jab", t: 0, hits: false };
                      f.jabStage = 1;
                  }
                  else {
                      // カズヤの斜めチルト・しゃがみ攻撃 (本家 §14-9 / UFD)。
                      // しゃがみ攻撃は 6F 以上しゃがんでから (UFD。着地隙の後 3F の特例は未対応)。
                      // 下前=トゥームストーン、下後ろ=スピンキック、下のみ=ジャブ。
                      // 上前=斜め上強 (4 段)。斜め下・斜め下後ろ・斜め上後ろ・後ろ強は
                      // KB 未入手のため未実装で、現行の基本チルトにフォールバックする
                      // (下+前→下強、下+後ろ→下強、後ろ→横強、上+後ろ→上強)。
                      let kKind = null;
                      if (f.charId === "kazuya") {
                          const fwd = (input.right && f.facing === 1) || (input.left && f.facing === -1);
                          const back = (input.left && f.facing === 1) || (input.right && f.facing === -1);
                          if (input.down && f.crouchT >= 6 / 60) {
                              if (fwd)
                                  kKind = "crouchDftilt";
                              else if (back)
                                  kKind = "crouchSpinKick";
                              else
                                  kKind = "crouchJab";
                          }
                          else if (input.up && fwd) {
                              kKind = "uftilt";
                          }
                      }
                      // 強攻撃: 方向 + 攻撃の同時押しは常にチルト (FEEL_COMPLAINTS §4)。
                      // 旧「離すのが速ければチルト」は普通のタップ (0.12 秒超) でスマッシュに
                      // 化ける罠だったため廃止。方向を前から押していてもチルトになる。
                      f.attack = { kind: kKind ?? (dir === "side" ? "ftilt" : dir === "up" ? "utilt" : "dtilt"), t: 0, hits: false };
                      // 横強のダッシュ慣性除去 (P1): 走りながらの横強はダッシュ初速
                      // (~655px/s) が乗って実効リーチ 168px (本家並みの 101px の 1.66 倍)
                      // になっていた。発動時に慣性を切る (判定数値は触らない)。
                      if (f.attack.kind === "ftilt")
                          f.vx = 0;
                  }
              }
          }
          // ---- スティーブの作業台召喚 (本家 §4): シールド＋必殺で新しい作業台を召喚する。
          // 発生 7F、シールドドロップを無視する。コストは木 2・石 4・鉄 1 のいずれか。
          // 必殺バッファ (P1) で拾う。
          if (f.charId === "steve" && input.shield && f.specialBuffer > 0 && canActBase && !busy && !attacking && !f.smashCharge && fighterSteveBenchCost(f) != null) {
              f.specialBuffer = 0;
              f.holdUsedSpecial = true;
              f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "summonBench", grounded: f.grounded };
              f.fastFall = false;
          }
          // ---- 必殺ワザの開始 (必殺バッファ P1: 攻撃・シールド・つかみと同じ 9F) ----
          // S-SP1: 必殺ワザも攻撃のため、その場回避の攻撃用FAFから出せる (SMASH_SPEC §5)。
          if (canAct && !busyAttack && f.specialBuffer > 0 && !attacking && !shielding && !f.smashCharge) {
              if (!(f.upBUsed && !f.grounded)) {
                  // バッファを消費する (発火した入力はボタンを離すまで立て直さない)。
                  f.specialBuffer = 0;
                  f.holdUsedSpecial = true;
                  // 方向は現在の入力で決める。ただし入力がない場合、直前のはじき
                  // (flick) が残っていればその方向を使う (C-SA9: はじき+必殺で
                  // スーパーミサイル。はじきは方向を離した後に必殺を押すため、
                  // 現在の入力だけでは横必殺にならない)。はじきを使ったら消費する。
                  const flickDir = state.fightTime <= f.flickReadyUntil && f.flickDir !== null ? f.flickDir : null;
                  const dir = input.down ? "down" : input.up ? "up" : input.left || input.right ? "side" : flickDir ?? "neutral";
                  if (flickDir !== null && dir === flickDir) {
                      f.flickDir = null;
                      f.flickReadyUntil = -1;
                  }
                  const kind = dir === "neutral" ? "neutralB" : dir === "side" ? "sideB" : dir === "up" ? "upB" : "downB";
                  const spec = fighterSpecialDefOf(f, kind);
                  // カズヤの横必殺はデビルフィスト (S-M10。本家)。地獄門は横Bではなく
                  // コマンドつかみ (↘↓↘ + つかみ) のため、ここでは差し替えない。
                  if (f.charId === "kazuya" && kind === "downB" && f.rage && f.grounded) {
                      // 怒り中の地上版下Bはレイジドライブになる (本家 §14-9)。
                      // 空中版はレイジドライブにならない (SmashWiki「Using Heaven's Door
                      // in the air however won't turn it into a Rage Drive」。196M)。
                      f.attack = { kind: "rageDrive", t: 0, hits: false, grounded: f.grounded };
                      f.fastFall = false;
                  }
                  else if (spec.behavior === "chargePunch") {
                      if (f.punchCharge >= 1) {
                          f.attack = { kind, t: 0, hits: false, behavior: "chargePunch", charge: 1, grounded: f.grounded };
                          f.punchCharge = 0;
                          f.fastFall = false;
                      }
                      else {
                          f.punchCharging = true;
                          // ため前ラグ 7F (本家。P1)。ラグ中はため量が増えない。
                          f.punchPreChargeT = 7 / 60;
                      }
                  }
                  else if (spec.behavior === "chargeShot") {
                      // チャージショット (NEW_CHARS N10): フルチャージ時は即発射する。
                      // ためが足りなければため状態に入る (離すと発射)。
                      // ため状態に入るまで 13F の前ラグがある (C-SA8)。
                      if (f.samusCharge >= 1) {
                          f.attack = { kind, t: 0, hits: false, behavior: "chargeShot", grounded: f.grounded };
                          f.fastFall = false;
                      }
                      else {
                          f.samusCharging = true;
                          f.samusPreChargeT = 13 / 60;
                      }
                  }
                  else if (spec.behavior === "arrow") {
                      // 弓矢 (C-L3。本家: ためてから発射。フルチャージ時は即発射)。
                      // ためが足りなければため状態に入る (離すと発射。ため前ラグ 15F)。
                      if (f.linkBowCharge >= 1) {
                          f.attack = { kind, t: 0, hits: false, behavior: "arrow", charge: 1, grounded: f.grounded };
                          f.linkBowCharge = 0;
                          f.fastFall = false;
                      }
                      else {
                          f.linkBowCharging = true;
                          f.linkBowPreChargeT = 15 / 60;
                      }
                  }
                  else if (spec.behavior === "shieldBreaker") {
                      // シールドブレイカー (NEW_CHARS N9): フルチャージ時は即発射する。
                      // ためが足りなければため状態に入る (離すと発射)。ため開始で角度を
                      // 正面に戻す (C-M11)。
                      if (f.shieldBreakerCharge >= 1) {
                          f.attack = { kind, t: 0, hits: false, behavior: "shieldBreaker", grounded: f.grounded };
                          f.fastFall = false;
                      }
                      else {
                          f.shieldBreakerCharging = true;
                          f.shieldBreakerAngle = 0;
                      }
                  }
                  else if (spec.behavior === "fludd") {
                      // F.L.U.D.D. (C-MA1): フルチャージ時は即発射する。ためが足りなければ
                      // ため状態に入る (離すと発射)。ため状態に入るまで 19F の前ラグがある。
                      if (f.fluddCharge >= 1) {
                          f.attack = { kind, t: 0, hits: false, behavior: "fludd", charge: 1, grounded: f.grounded };
                          f.fluddCharge = 0;
                          f.fastFall = false;
                      }
                      else {
                          f.fluddCharging = true;
                          f.fluddPreChargeT = 19 / 60;
                      }
                  }
                  else if (kind === "sideB" && f.charId === "krool" && f.crown !== "head") {
                      // 王冠がない間はクラウナーランは出せない (本家と同じ)。入力は無視する。
                  }
                  else if (kind === "sideB" && f.charId === "steve" && f.steveMats.iron < 1) {
                      // トロッコ: 鉄がないと出せない (本家 §1)。15F の失敗モーション。
                      f.attack = { kind, t: 0, hits: false, behavior: "minecart", grounded: f.grounded, fail: true };
                      f.fastFall = false;
                  }
                  else if (kind === "downB" && f.charId === "steve" && fighterSteveTntPoints(f) < 50) {
                      // TNT: 素材 50 ポイント分がないと出せない (本家 §3)。15F の失敗モーション。
                      f.attack = { kind, t: 0, hits: false, behavior: "tnt", grounded: f.grounded, fail: true };
                      f.fastFall = false;
                  }
                  else if (kind === "sideB" && f.sideBLocked) {
                      // デビルウィングス後は着地まで横B不可 (K-NEW-7。本家)。入力は無視する。
                  }
                  else {
                      f.attack = { kind, t: 0, hits: false, behavior: spec.behavior, grounded: f.grounded };
                      f.fastFall = false;
                      // 反転フラグを初期化する (196N: 前回の反転が残らないように)。
                      if (spec.behavior === "falconPunch")
                          f.punchReversed = false;
                      if (spec.behavior === "hammer" && f.charId === "ganondorf" && kind === "neutralB")
                          f.warlockReversed = false;
                      // DK ヘッドバット (D1): 発生 20F のあいだダッシュの惰性で相手を
                      // 素通りしないよう、開始時に横速度を止める (本家は突進するが、
                      // エンジンのダッシュ速度では 20F で 240px 進み素通りしてしまう)。
                      // 判定 (reach 48 + radius 40 = 88px) が届く範囲では当たる。
                      if (kind === "sideB" && spec.behavior === "headbutt") {
                          f.vx = 0;
                      }
                      // ケープの空中ストール (C-MA6): 空中で初めて使うと落下が止まり前に進む。
                      if (kind === "sideB" && spec.behavior === "cape" && !f.grounded && !f.capeStallUsed) {
                          f.capeStallUsed = true;
                          f.capeStallT = 12 / 60;
                      }
                      // リフレクターの空中ストール (196M。本家: 空中で 1 回だけ落下が止まる。
                      // ケープのストール (C-MA6) と同型。持続 12F は近似値（未確認）)。
                      if (kind === "downB" && spec.behavior === "reflector" && !f.grounded && !f.reflectorStallUsed) {
                          f.reflectorStallUsed = true;
                          f.reflectorStallT = 12 / 60;
                      }
                      // ガットチェックの空中モメンタム停止 (196M。SmashWiki: "jumping with it
                      // halts all aerial momentum")。開始時に横・縦の速度を止める (一度だけ)。
                      if (kind === "downB" && spec.behavior === "counter" && f.charId === "krool" && !f.grounded) {
                          f.vx = 0;
                          f.vy = 0;
                      }
                      // タマゴ投げ (NEW_CHARS N6): 空中で何度でも使える (本家: 使用後に
                      // ヘルプレスにならない)。上Bとして消費しない。
                      if (kind === "upB" && spec.behavior !== "eggThrow")
                          f.upBUsed = true;
                      // デビルウィングス後は着地まで横B不可 (K-NEW-7。本家)。着地・崖つかみ・
                      // つかみ・復帰時に解除する (upBUsed を消す場所と同じ)。
                      if (kind === "upB" && spec.behavior === "devilWings")
                          f.sideBLocked = true;
                      // マルス ダンシングブレイド (NEW_CHARS N3): 段を 1 段目にリセットする。
                      if (spec.behavior === "dancingBlade") {
                          f.danceStage = 1;
                          f.danceBranch = null;
                      }
                      // サムスのミサイル (NEW_CHARS N8): はじき (スマッシュ入力) なら
                      // スーパーミサイル (直線・12%)、それ以外はホーミングミサイル (8%)。
                      // 方向＋必殺の同時押しはホーミング (本家と同じ。C-SA9)。
                      if (f.charId === "samus" && kind === "sideB") {
                          f.attack.superMissile = flickDir === "side";
                      }
                      // ブーメラン (C-L1。本家): はじき (スマッシュ入力) ならスマッシュ投げ (1.2倍・射程延長)。
                      if (f.charId === "link" && kind === "sideB") {
                          f.attack.smashThrow = flickDir === "side";
                      }
                      // リモートボム (C-L2。本家): 生きている爆弾があれば、もう一度下Bで手動起爆する
                      // (新しい爆弾は出さない)。爆弾がなければ通常通り出す。
                      if (kind === "downB" && f.charId === "link") {
                          const liveBomb = state.projectiles.find((p) => p.kind === "bomb" && p.owner === f.id && p.life > 0);
                          if (liveBomb)
                              f.attack.bombDetonate = true;
                      }
                      // ヨッシーのタマゴ投げ (NEW_CHARS N6): 空中で使うとホップで上昇する
                      // (1 回の空中滞在で最大 3 回。上昇量は式 1.5×0.8^hops + 0.8×yU、上限 1.5 単位/F)。
                      // 4 回目以降はホップしない (本家と同じ)。使用後にヘルプレスにならない。
                      // P1: 旧値は 2.5/上限 2.6 で 1 段目の上昇が 26.8u あり大きすぎた。
                      // 本家は小さなホップ + 滞空なので、1 段目の上昇を約 10u にする。
                      // S-M1 (2026-11-17・manifest 136): 基数 1.5→1.25 (重力訂正で弾道上昇が
                      // 増えたため。1 段目の上昇は旧値 ~55px を維持)。
                      // S-M1 (2026-11-17・manifest 136): 重力 2600→1826 でホップの弾道上昇が
                      // 増えたため、基数 1.5→1.25 に下げ 1 段目の上昇を旧値 (~55px) に戻す。
                      if (f.charId === "yoshi" && kind === "upB" && !f.grounded && f.eggHops < 3) {
                          const yU = -f.vy / 350;
                          const rise = Math.min(1.25, 1.25 * Math.pow(0.8, f.eggHops) + 0.8 * yU);
                          f.vy = -rise * 350;
                          f.eggHops += 1;
                      }
                  }
              }
          }
          // 地上攻撃の開始時に初速ダッシュのバースト速度を消す (ケープ至近距離ミス)。
          // 移動ブロックは攻撃開始より先に走るため、方向＋攻撃の同時押し (横必殺・
          // はじき＋攻撃) で初速ダッシュ (~655px/s) が発火し、トラクションがかかっても
          // 発生までの 12F で ~100px 滑って判定円が至近距離の相手を通り過ぎる
          // (ケープは相手の中心が 75px 以上離れないと当たらなかった。横スマッシュも同じ)。
          // 横強は P1 で同じ対応済み (発動時に vx=0)。ダッシュ攻撃は除外
          // (発動時に自前で vx を決める)。走り込みの慣性も切る (本家: 地上攻撃は
          // ダッシュの慣性を引き継がない。ダッシュ攻撃だけが慣性を使う)。
          // 突進系の必殺 (イリュージョン・ラプターブースト等) は進行側で絶対値の
          // vx を上書きするため、このゼロ化の影響を受けない。ダンシングブレイドも
          // 除外する (本家で前進する突進ワザで、ダッシュ慣性で前進する設計のため。
          // ゼロ化すると段 1 の判定が届かなくなる。§28)。
          if (f.attack && f.grounded && f.attack.t === 0 && f.attack.kind !== "dash" &&
              fighterBehaviorOf(f, f.attack.kind) !== "dancingBlade") {
              f.vx = 0;
              f.dashing = false;
              f.runT = 0;
          }
          // ---- 攻撃の進行 ----
          if (f.attack) {
              const atk = f.attack;
              const d = fighterAttackDefOf(f, atk.kind);
              const beh = atk.behavior ?? fighterBehaviorOf(f, atk.kind);
              const spec = atk.kind === "neutralB" || atk.kind === "sideB" || atk.kind === "upB" || atk.kind === "downB"
                  ? fighterSpecialDefOf(f, atk.kind)
                  : null;
              atk.t += FIGHTER_STEP;
              // リンク回転斬り (地上) のため (C-L4。本家: F3-4 からため可、最大 60F。
              // B を押し続けると F3 で止まってため続け、離すと回転する。ため量で
              // ダメージ 1〜1.6 倍 (最大 14×1.6 = 22.4%)。空中版はためなし)。
              if (beh === "spinAttack" && atk.grounded && !atk.spinReleased && atk.t >= 3 / 60) {
                  if (input.special && (atk.spinCharge ?? 0) < 1) {
                      atk.spinCharge = Math.min(1, (atk.spinCharge ?? 0) + FIGHTER_STEP / (60 / 60));
                      if ((atk.spinCharge ?? 0) > 1 - 1e-9)
                          atk.spinCharge = 1;
                      atk.t = 3 / 60;
                  }
                  else {
                      atk.spinReleased = true;
                      atk.dmgScale = 1 + 0.6 * (atk.spinCharge ?? 0);
                  }
              }
              // ファイアブレス (C-B15。本家): B を押し続ける限り吐き続ける。
              // アクティブ窓の終わり (F46) で B を押していれば、窓の始め (F23) へ
              // 戻してループする。離すと残り 31F の後隙に入る。
              if (beh === "tornado" && f.charId === "bowser" && atk.t >= d.startup + d.active && input.special) {
                  atk.t = d.startup;
                  atk.lastHitAt = atk.t;
              }
              // ファイアブレスの劣化 (C-B15。本家: 300F 吐き続けると劣化)。
              // 吐いている間 (アクティブ窓) だけ熱がたまる。回復は毎 tick 欄で行う。
              if (beh === "tornado" && f.charId === "bowser" && atk.t >= d.startup && atk.t < d.startup + d.active) {
                  f.breathHeat = Math.min(1, (f.breathHeat ?? 0) + FIGHTER_STEP / (300 / 60));
              }
              const inActive = atk.t >= d.startup && atk.t <= d.startup + d.active;
              // スティーブのツール耐久 (本家 §4): 攻撃を出したときに消費する。金床は鉄 1。
              if (f.charId === "steve" && !atk.toolSpent) {
                  atk.toolSpent = true;
                  fighterSteveSpendToolOnAttack(f, atk.kind);
              }
              const isRise = beh === "spinRise" || beh === "punchRise" || beh === "spinningKong" || beh === "finalCutter" || beh === "spinAttack" || beh === "fortress" || beh === "devilWings" || beh === "darkDive" || beh === "screwAttack";
              // 多段ヒット (本家 §14-2) の技は構造化された hits で判定するため、汎用の
              // 上昇系・トルネードの多段チックと単発判定から外す。
              const multiHits = d.hits;
              // ダークダイブは多段ヒットではなく頂点の爆発でダメージを取るため isMulti から外す。
              const isMulti = ((isRise && beh !== "darkDive") || beh === "tornado") && !multiHits;
              const isProjectileOnly = !!spec?.projectile || beh === "thunder";
              // エリトラは攻撃判定なし、ダークダイブは頂点の爆発のみ (近接ヒットなし)。
              // コマンドつかみ (フライングスラム・フレイムチョーク・ヘヴンズドア・
              // 地獄門・レイジドライブ・ファルコンダイブ) はつかみで判定するため近接ヒットなし。
              // 龍の昇り蹴りは判定のタイミングでダメージが変わるため専用の判定を使う。
              // マルスのカウンター (構えのみ)・タマゴ産み (つかみ判定)・タマゴ転がし・
              // ヨッシーボム (専用の跳び・落下ヒット)・ラプターブースト (接触後 6F 遅れの
              // ヒット) も汎用の近接ヒットは使わない (NEW_CHARS)。
              const hasMelee = !isMulti && !multiHits && beh !== "inhale" && beh !== "handSlap" && beh !== "stone" && beh !== "elytra" && beh !== "darkDive" && beh !== "flyingSlam" && beh !== "flameChoke" && beh !== "heavensDoor" && beh !== "falconDive" && beh !== "counter" && beh !== "raptorBoost" && beh !== "eggLay" && beh !== "eggRoll" && beh !== "yoshiBomb" && beh !== "minecart" && beh !== "mine" && beh !== "tnt" && beh !== "summonBench" && beh !== "fludd" && !isProjectileOnly && atk.kind !== "dragonUppercut" && atk.kind !== "gatesOfHell" && atk.kind !== "rageDrive";
              // スーパーアーマー (本家 §14-3): 窓の間だけ f.armor を立て、窓を過ぎたら null に
              // 戻す (UI は f.armor の有無で白い輪郭を描く)。攻撃が終わったら上の backstop で消える。
              f.armor = fighterArmorAt(f, atk.t * 60);
              // コマンドつかみ (本家 §14-4): 運びの残り時間を減らす。
              if (f.commandGrab)
                  f.commandGrab.carryT -= FIGHTER_STEP;
              // カズヤのコマンド入力ワザの無敵 (本家 §14-9): 部分無敵 (上半身・腕) は
              // エンジンに部分無敵がないため、該当フレームを全無敵で近似する。
              const frame = atk.t * 60;
              if (atk.kind === "wgf" && frame >= 1 && frame < 8)
                  f.invuln = Math.max(f.invuln, 0.05);
              if (atk.kind === "ewgf" && frame >= 1 && frame < 9)
                  f.invuln = Math.max(f.invuln, 0.05);
              // スピニングデーモン (K-NEW-2。UFD: 無敵 F4-9)。レフトフックまで含む。
              if (atk.kind === "spinningDemon" && frame >= 4 && frame < 10)
                  f.invuln = Math.max(f.invuln, 0.05);
              // トゥームストーンクラッシャー (K-NEW-9。UFD: 全身無敵 F5-14)。
              if (atk.kind === "crouchDftilt" && f.charId === "kazuya" && frame >= 5 && frame < 15)
                  f.invuln = Math.max(f.invuln, 0.05);
              // カズヤ下強 (K-NEW-9。UFD: 全身無敵 F13-15)。
              if (atk.kind === "dtilt" && f.charId === "kazuya" && frame >= 13 && frame < 16)
                  f.invuln = Math.max(f.invuln, 0.05);
              // 龍の昇り蹴り: 監査は 1–5F と 12–19F。SmashWiki は上半身 2–17F・全身 7–14F
              // とする (要再確認)。ここでは監査の窓を使う。
              if (atk.kind === "dragonUppercut" && ((frame >= 1 && frame < 6) || (frame >= 12 && frame < 20)))
                  f.invuln = Math.max(f.invuln, 0.05);
              if (atk.kind === "demonGodFist" && ((frame >= 2 && frame < 7) || (frame >= 13 && frame < 15)))
                  f.invuln = Math.max(f.invuln, 0.05);
              // レイジドライブ (UFD): 通常版は無敵 F1-4、コマンド入力版は無敵 F1-3。
              if (atk.kind === "rageDrive" && (atk.command ? (frame >= 1 && frame < 4) : (frame >= 1 && frame < 5)))
                  f.invuln = Math.max(f.invuln, 0.05);
              // デビルフィスト (S-M10。本家 §14-9): 無敵 F6-9。
              if (beh === "devilFist" && frame >= 6 && frame < 10)
                  f.invuln = Math.max(f.invuln, 0.05);
              // カウンター構えの無敵 (MOVE_ASSIGN P1-2・UFD): マルス F5-6、クルール F4-15。
              // 無敵中は被弾自体が通らないため、カウンターは無敵明けから発動する (本家と同じ)。
              // 0.05 固定だと短い窓 (マルス 2F) が 3F 伸びてしまうため、窓の残り時間ちょうどを入れる。
              if (beh === "counter" && f.charId === "marth" && frame >= 5 && frame < 7)
                  f.invuln = Math.max(f.invuln, (7 - frame) / 60);
              if (beh === "counter" && f.charId === "krool" && frame >= 4 && frame < 16)
                  f.invuln = Math.max(f.invuln, (16 - frame) / 60);
              // フォックスのリフレクター (MOVE_ASSIGN P1-19・UFD): 無敵 F2-3 (発生 4F の前)。
              // カウンターと同じく短い窓のため、窓の残り時間ちょうどを入れる。
              if (beh === "reflector" && f.charId === "fox" && frame >= 2 && frame < 4)
                  f.invuln = Math.max(f.invuln, (4 - frame) / 60);
              // ジャイアントパンチ (無ため): 本家は腕だけが無敵 F4–20 (部位無敵)。
              // xcord は胴体ひとつの判定しかないため、全身無敵にすると体への攻撃まで
              // 通らなくなり、無ためパンチがジャブで中断されなくなる (誤り)。部位無敵は
              // 再現できないため、ここでは無敵を付けない (体は攻撃可能 = 本家と同じ)。
              // フルチャージは SA F9–20 (fighterArmorFor) で受ける。
              // ---- 2026-11-15 新キャラの必殺ワザ (NEW_CHARS_2026-11-15.md) ----
              // 攻撃を出すとヨッシーの二段ジャンプアーマーは消える (本家 §4.5)。
              if (atk.t <= FIGHTER_STEP + 1e-9)
                  f.djArmorT = 0;
              // マルス ダンシングブレイド (N3): 移行受付窓中に必殺ボタンを押すと次の段へ。
              // 段が進むと atk.t を 0 に戻し、新しい段の発生から数え直す。
              // 分岐は入力方向で決める (上 / 下 / 無方向 = 中立)。2 段目に下段はなく、
              // 下入力時は中立段になる (fighterAttackDefOf でフォールバックする)。
              if (beh === "dancingBlade" && f.danceStage < 4 && f.specialBuffer > 0) {
                  const cw = fighterDanceChainWindow(f);
                  if (cw && frame >= cw[0] && frame <= cw[1]) {
                      // 必殺バッファ (P1) で拾う。窓が開く前に押した入力も、窓が開けば進む。
                      // 進むときだけバッファを消費する (窓外の入力は次の段では使わない)。
                      f.specialBuffer = 0;
                      f.holdUsedSpecial = true;
                      f.danceStage += 1;
                      f.danceBranch = input.up ? "up" : input.down ? "down" : "neutral";
                      atk.t = 0;
                      atk.hits = false;
                      atk.hitIdx = 0;
                      atk.spawned = false;
                  }
              }
              // ダンシングブレイドの空中滞空 (本家 / C-A2): 空中 1 段目は 1 回だけ
              // 落下が止まる (エアストール)。同じ空中で 2 回目は止まらない。
              if (beh === "dancingBlade" && f.danceStage === 1 && !atk.grounded) {
                  if (atk.t <= FIGHTER_STEP + 1e-9 && !f.danceStallUsed) {
                      f.danceStallUsed = true;
                      atk.danceStall = true;
                  }
                  if (atk.danceStall)
                      f.vy = 0;
              }
              // 弱の連段 (C-MA11。本家: マリオは 3 連ジャブ)。移行受付窓中に攻撃ボタンを
              // 押すと次の段へ。段が進むと atk.t を 0 に戻し、新しい段の発生から数え直す。
              // ダンシングブレイドと同型 (必殺バッファの代わりに攻撃バッファを使う)。
              // 押しっぱなし (holdUsedAttack) では進まない (もう一度押す必要がある)。
              if (atk.kind === "jab") {
                  const jabStages = (0, fighterGetCharacter)(f.charId).jabChain?.stages;
                  const cur = jabStages?.[f.jabStage - 1];
                  // loop 段 (ピカチュウの単発ループ型ジャブ): 最終段でも自分自身へ繋がる。
                  // カズヤ 10段目は 10連の〆で終端 (11段目の遅延〆へは 2段目からのみ分岐)。
                  const canChain = !!jabStages && f.jabStage >= 1 && (f.jabStage < jabStages.length || cur?.loop === true) && !(f.charId === "kazuya" && f.jabStage === 10);
                  if (canChain && f.attackBuffer > 0) {
                      const fromF = cur.chainFromF ?? 5;
                      const totalF = cur.startupF + cur.activeF + cur.recoveryF;
                      if (frame >= fromF && frame <= totalF) {
                          f.attackBuffer = 0;
                          f.holdUsedAttack = true;
                          // カズヤの遅延フラッシュパンチコンボ (K-NEW-5。本家: A,A,遅らせ,A。
                          // 弱2段目の F9 の A 押しは通常の 3段目へ、F10 以降の押しは 11段目
                          // (遅延〆 9.0%・総 36F) へ分岐する)。
                          if (f.charId === "kazuya" && f.jabStage === 2 && frame >= 10)
                              f.jabStage = 11;
                          else if (!cur.loop)
                              f.jabStage += 1;
                          atk.t = 0;
                          atk.hits = false;
                          atk.hitIdx = 0;
                          atk.spawned = false;
                          atk.windboxFired = false;
                      }
                  }
              }
              // リンク前スマ 2段目 (C-L9): 1段目のみなら総 50F、F22-31 の再押しで
              // 2段目 (F32-33) が出て総 60F。再押しは攻撃バッファで検出 (押しっぱなし
              // は holdUsedAttack で弾く。ダンシングブレイドと同型)。
              if (atk.kind === "fsmash" && f.charId === "link") {
                  if (atk.totalOverride == null)
                      atk.totalOverride = 50 / 60;
                  if (!atk.stage2Pressed && f.attackBuffer > 0 && frame >= 22 && frame < 32) {
                      atk.stage2Pressed = true;
                      atk.multiPress = 1;
                      atk.totalOverride = 60 / 60;
                      f.attackBuffer = 0;
                      f.holdUsedAttack = true;
                  }
                  // ソードビーム (C-L6): 0% 時のみ、F17 に発射。ダメージはためで
                  // 5〜13% (5 + 8×ため)、寿命 32〜40F、初速 2.4〜3.4 単位/F (換算
                  // 960〜1360px/s)、角度 45°・BKB 45・KBG 15 (換算 255/0.40)。
                  // UI に wave の描画しかないため kind "wave" を流用する。
                  if (!atk.beamSpawned && frame >= 17 && f.damage === 0) {
                      atk.beamSpawned = true;
                      const c = atk.charge ?? 0;
                      fighterSpawnProjectile(state, f, "wave", {
                          damage: 5 + 8 * c, baseKb: 255, growthKb: 0.4,
                          lift: 150, vx: f.facing * (960 + 400 * c), vy: 0, gravity: 0,
                          radius: 12 + 4 * c, life: (32 + 8 * c) / 60, staleKind: "fsmash",
                      });
                  }
              }
              // カズヤ斜め上強 (UFD): 4 回押し。1 段目のみ総 42F。F16-29 の再押しで
              // 2 段目 (F30) が出て総 64F、F31-48 の再押しで 3 段目 (F49) が出て総 81F、
              // F50-66 の再押しで 4 段目 (F67) が出て総 100F。再押し窓は各段の判定が
              // 終わってから次段の発生まで (推測。UFD に窓の記載なし)。196C: 旧 F50/F68/101F。
              // 再押しは攻撃バッファで検出 (押しっぱなしは holdUsedAttack で弾く。
              // リンク前スマと同型)。
              if (atk.kind === "uftilt" && f.charId === "kazuya") {
                  if (atk.totalOverride == null)
                      atk.totalOverride = 42 / 60;
                  const mp = atk.multiPress ?? 0;
                  if (mp === 0 && f.attackBuffer > 0 && frame >= 16 && frame < 30) {
                      atk.multiPress = 1;
                      atk.totalOverride = 64 / 60;
                      f.attackBuffer = 0;
                      f.holdUsedAttack = true;
                  }
                  else if (mp === 1 && f.attackBuffer > 0 && frame >= 31 && frame < 49) {
                      atk.multiPress = 2;
                      atk.totalOverride = 81 / 60;
                      f.attackBuffer = 0;
                      f.holdUsedAttack = true;
                  }
                  else if (mp === 2 && f.attackBuffer > 0 && frame >= 50 && frame < 67) {
                      atk.multiPress = 3;
                      atk.totalOverride = 100 / 60;
                      f.attackBuffer = 0;
                      f.holdUsedAttack = true;
                  }
              }
              // カズヤ上強 2 段目 (UFD): 1 段目のみ総 29F。F10-13 の再押しで 2 段目
              // (F14-16) が出て総 52F。2 段目の KB は未入手のため 1 段目のレガシー値
              // (240/2.8) を流用する (推測ではないが本家値ではない。注記)。
              if (atk.kind === "utilt" && f.charId === "kazuya") {
                  if (atk.totalOverride == null)
                      atk.totalOverride = 29 / 60;
                  if ((atk.multiPress ?? 0) === 0 && f.attackBuffer > 0 && frame >= 10 && frame < 14) {
                      atk.multiPress = 1;
                      atk.totalOverride = 52 / 60;
                      f.attackBuffer = 0;
                      f.holdUsedAttack = true;
                  }
              }
              // ファルコンパンチ: 発生 F1–11 の間に逆方向を弾くと B リバース。
              // 反転版は発生 62F / 総 117F (fighterAttackDefOf で切り替わる)。
              if (beh === "falconPunch" && !f.punchReversed && frame <= 11 &&
                  ((input.left && !f.prevLeft && f.facing === 1) || (input.right && !f.prevRight && f.facing === -1))) {
                  f.punchReversed = true;
                  f.facing = (f.facing * -1);
              }
              // ワーロックパンチ: 発生 F1–11 の間に逆方向を弾くと反転 (ファルコンパンチと同じ枠。
              // UFD: 反転版は発生 80F / 総 127F / 地上 37% / 空中 40%。fighterAttackDefOf で切り替わる)。
              if (beh === "hammer" && f.charId === "ganondorf" && atk.kind === "neutralB" && !f.warlockReversed && frame <= 11 &&
                  ((input.left && !f.prevLeft && f.facing === 1) || (input.right && !f.prevRight && f.facing === -1))) {
                  f.warlockReversed = true;
                  f.facing = (f.facing * -1);
              }
              // カズヤ魔人拳: 発生中 (F13 まで) に逆方向を弾くと反転する (本家: しゃがみ解除攻撃の
              // ターンアラウンド。ダメージ・KB は変わらない)。窓は発生全長 (F1–12)。
              if (atk.kind === "demonGodFist" && !f.dgfReversed && frame < 13 &&
                  ((input.left && !f.prevLeft && f.facing === 1) || (input.right && !f.prevRight && f.facing === -1))) {
                  f.dgfReversed = true;
                  f.facing = (f.facing * -1);
              }
              // 汎用 B リバース (本家 Ultimate: 必殺ワザ発動後 4F 以内に反対方向を弾くと
              // 向きが反転し、横の運動量も反転する。SmashWiki「B-reverse」)。
              // 対象外: ファルコンパンチ / ワーロックパンチ (専用の反転枠を持つ)、
              // F.L.U.D.D. (本家で B リバース不可)。
              if (!atk.breversed && frame <= 4 &&
                  (atk.kind === "neutralB" || atk.kind === "sideB" || atk.kind === "upB" || atk.kind === "downB") &&
                  beh !== "falconPunch" && !(beh === "hammer" && f.charId === "ganondorf") && beh !== "fludd" &&
                  ((input.left && !f.prevLeft && f.facing === 1) || (input.right && !f.prevRight && f.facing === -1))) {
                  atk.breversed = true;
                  f.facing = (f.facing * -1);
                  f.vx = -f.vx;
              }
              // ファルコンパンチ: 空中版は上下で一度だけ漂える (±200px/s。近似値（未確認）)。
              if (beh === "falconPunch" && !atk.grounded && !atk.punchBoosted && (input.up || input.down)) {
                  atk.punchBoosted = true;
                  f.vy += input.up ? -200 : 200;
              }
              // スクリューアタック / ドルフィンスラッシュの無敵 (本家: スクリューは
              // 地上 3–6F / 空中 3–4F、ドルフィンは地上 4–5F / 空中 1–5F)。
              if (beh === "screwAttack") {
                  const inv = atk.grounded ? [3, 6] : [3, 4];
                  if (frame >= inv[0] && frame <= inv[1])
                      f.invuln = Math.max(f.invuln, FIGHTER_STEP * 2);
              }
              if (beh === "dolphinSlash") {
                  const inv = atk.grounded ? [4, 5] : [1, 5];
                  if (frame >= inv[0] && frame <= inv[1])
                      f.invuln = Math.max(f.invuln, FIGHTER_STEP * 2);
              }
              // F.L.U.D.D. の水流 (C-MA1。本家): 判定中、正面の相手を水で押し出す。
              // ダメージ 0・固定ふっとび 70・角度 0°。0.12 秒ごとに押し直す。
              // 射程は 120 + 260×ため (近似値（未確認）)。縦方向は重ならない相手には当たらない。
              // 水流は風のような押し出しのためカウンターは発動しない (noCounter)。
              if (beh === "fludd" && inActive) {
                  atk.fluddPushT = (atk.fluddPushT ?? 0) - FIGHTER_STEP;
                  if ((atk.fluddPushT ?? 0) <= 0) {
                      atk.fluddPushT = 0.12;
                      const c = atk.charge ?? 0;
                      const range = 120 + 260 * c;
                      const mCx = f.x + f.w / 2;
                      for (const o of state.fighters) {
                          if (o === f || o.respawn > 0 || o.stocks <= 0 || o.invuln > 0 || o.ledge)
                              continue;
                          const oCx = o.x + o.w / 2;
                          const ahead = (oCx - mCx) * f.facing;
                          if (ahead <= 0 || ahead > range)
                              continue;
                          if (o.y + o.h < f.y || o.y > f.y + f.h)
                              continue;
                          fighterApplyHit(state, f, o, {
                              damage: 0, baseKb: 0, growthKb: 0, lift: 0,
                              dir: f.facing, x: oCx, y: o.y + o.h / 2, heavy: false,
                              // 水平に押す (角度 0°)。vyMult 0 で縦成分の膨らみを抑え、
                              // タンブルしにくくする (本家: 70 FKB はタンブルしない)。
                              angleDeg: 0, vyMult: 0, fixedKb: d.fixedKb ?? 70, noCounter: true,
                          });
                      }
                  }
              }
              // 風圧 (C-KR1a / K-NEW-5。本家: クルール王冠投げの手の風圧 F18-23・
              // 0%・FKV 30、カズヤ遅延〆の風圧 F2-6。FLUDD と同じ押し出しパターン。
              // 窓内で 1 回だけ発火する。射程は手の届く 90px で近似)。
              const windbox = (f.charId === "krool" && atk.kind === "sideB" && frame >= 18 && frame < 24) ||
                  (f.charId === "kazuya" && atk.kind === "jab" && f.jabStage === 11 && frame >= 2 && frame < 7);
              if (windbox && !atk.windboxFired) {
                  atk.windboxFired = true;
                  const wCx = f.x + f.w / 2;
                  for (const o of state.fighters) {
                      if (o === f || o.respawn > 0 || o.stocks <= 0 || o.invuln > 0 || o.ledge)
                          continue;
                      const oCx = o.x + o.w / 2;
                      const ahead = (oCx - wCx) * f.facing;
                      if (ahead <= 0 || ahead > 90)
                          continue;
                      if (o.y + o.h < f.y || o.y > f.y + f.h)
                          continue;
                      fighterApplyHit(state, f, o, {
                          damage: 0, baseKb: 0, growthKb: 0, lift: 0,
                          dir: f.facing, x: oCx, y: o.y + o.h / 2, heavy: false,
                          angleDeg: 361, vyMult: 0, fixedKb: 30, noCounter: true,
                      });
                  }
              }
              // ドルフィンスラッシュ: 判定中は上昇する (本家と同じく復帰ワザ)。
              // 上昇速度はワザ別 (P1: fighterUpBRiseSpeed)。
              if (beh === "dolphinSlash" && inActive) {
                  f.vy = fighterUpBRiseSpeed(f, beh);
                  // 角度変更 (C-M10。本家: 上昇方向を左右に角度変更できる)。
                  // 方向入力で上昇が少し傾く (近似値)。
                  const drift = (input.right ? 1 : 0) - (input.left ? 1 : 0);
                  if (drift !== 0)
                      f.vx = drift * 200;
              }
              // ドルフィンスラッシュ: 判定後はしばらく滞空してから落下する
              // (C-M10。本家: 上昇後にしばらく滞空してから落下する)。
              // 判定終了後の 8F は滞空 (vy=0)。地上では滞空しない。
              if (beh === "dolphinSlash" && !inActive && frame > 11 && frame <= 20 && !f.grounded)
                  f.vy = 0;
              // ファルコンダイブ (コマンドつかみ): 判定中は上昇しながら前方の相手を掴む。
              // 掴みヒットは 5%。投げ 13% は fighterExecuteCommandGrabThrow で行う。
              if (beh === "falconDive" && inActive && !f.commandGrab) {
                  f.vy = fighterUpBRiseSpeed(f, beh);
                  const v = fighterTryCommandGrabConnect(f, state, d.radius, 10);
                  if (v) {
                      fighterApplyHit(state, f, v, {
                          damage: 5, baseKb: 0, growthKb: 0, lift: 0,
                          dir: f.facing, x: f.x + f.w / 2, y: f.y + f.h * 0.5,
                          heavy: false, noInterrupt: true, staleKind: "upB",
                      });
                  }
              }
              if (beh === "falconDive" && f.commandGrab) {
                  f.vy = inActive ? fighterUpBRiseSpeed(f, beh) : 600;
              }
              // ラプターブースト: 判定中は前方へ突進する。触れた相手には 6F 後に
              // ヒットが出る (本家と同じ)。地上版は上に跳ね上げ、空中版はメテオ。
              if (beh === "raptorBoost" && inActive && !atk.raptorHit && !atk.hits) {
                  f.vx = f.facing * (atk.grounded ? 850 : 700);
                  if (!atk.grounded)
                      f.vy = 400;
                  const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge);
                  if (victim) {
                      const center = fighterHitboxCenter(f, d);
                      if (fighterCircleHitsBox(center.x, center.y, d.radius, victim)) {
                          atk.raptorHit = true;
                          atk.raptorHitAt = atk.t + 6 / 60;
                          atk.raptorVictim = victim.id;
                      }
                  }
              }
              if (beh === "raptorBoost" && atk.raptorHit && atk.t >= (atk.raptorHitAt ?? 0)) {
                  atk.raptorHit = false;
                  atk.hits = true;
                  // ヒット時 (地上版のみ) は総 28F で終わる (本家と同じ。空中版は 44F)。
                  // 総Fの上書きは fighterAttackDefOf の代わりに totalOverride で行う。
                  atk.totalOverride = atk.grounded ? 28 / 60 : 44 / 60;
                  // 接触時に掴んだ相手に出す (距離の再判定はしない。突進で通り過ぎた
                  // 後でも当たる — 本家は接触でヒットが確定する)。
                  const victim = state.fighters.find((o) => o.id === atk.raptorVictim && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge);
                  if (victim) {
                      const center = fighterHitboxCenter(f, d);
                      const vInput = inputs[victim.id - 1] ?? FIGHTER_EMPTY_INPUT;
                      fighterApplyHit(state, f, victim, {
                          damage: d.damage, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
                          dir: f.facing, x: center.x, y: center.y, heavy: true,
                          crouch: victim.grounded && !!vInput.down,
                          hitlagMult: d.hitlagMult ?? 1,
                          vyMult: atk.grounded ? 2.0 : 1,
                          spike: !atk.grounded,
                          effect: d.effect ?? (d.electric ? "electric" : undefined),
                          // ラプターブースト (地上) のヒットストゥン補正 +3F (S-HM1。本家 Hitstun 表)。
                          // 空中版 (メテオ) には補正なし。
                          hitstunMod: atk.grounded ? 3 : undefined,
                          staleKind: "sideB",
                      });
                  }
              }
              // ファルコンキック: 地上版は前方へ、空中版は斜め下へ突進する。
              if (beh === "falconKick" && inActive) {
                  f.vx = f.facing * (atk.grounded ? 780 : 600);
                  if (!atk.grounded)
                      f.vy = 500;
              }
              // ヨッシーボム: F7 で小さく跳び、跳びのヒット (4%) を出す。地上版のみ。
              // 空中版は跳ばない (本家 UFD: 空中版のダメージは落下 12% / 星 4% のみで
              // 上昇ヒットはない)。落下中は急降下気味に落ち、地上版 F27 / 空中版 F19
              // から落下ヒットが出る。
              if (beh === "yoshiBomb" && atk.grounded && frame >= 7 && frame < 9 && !atk.spawned) {
                  atk.spawned = true;
                  // 跳び (約56px)。本家 UFD の総 77F と着地隙 39F から逆算すると、
                  // 地上版は F38 ごろに着地する (F38 + 着地隙 39F = F77)。-434 だと
                  // 頂点 F22.5・着地 F38 になり、F27 には落下中 (vy>0) で落下ヒットが出る。
                  // 旧 jumpVel*1.18 (約289px・頂点 F42) は大きすぎ落下ヒットが F27 に
                  // 出ず F69 まで遅れ、空中版は 0 ダメージだった (196M 診断)。-240 は
                  // 逆に小さすぎ (約17px・着地 F24) で F27 より前に着地してしまった。
                  f.vy = -434;
                  f.grounded = false;
                  f.groundPlatform = -1;
                  for (const o of state.fighters) {
                      if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || o.ledge)
                          continue;
                      const dx = o.x + o.w / 2 - (f.x + f.w / 2);
                      // ホップヒットの判定は円 vs ハートボックス (196Z3 §28)。
                      // 旧「中心間 48px」は隣接する中心間 53px (ヨッシー w52 + マリオ w54
                      // の半幅和) より短く、幾何学的に絶対に当たらなかった (§46D と同根)。
                      // 相手の体の端 (中心から 26px) まで届くよう円 vs 箱にする。
                      if (fighterCircleHitsBox(f.x + f.w / 2, f.y + f.h * 0.5, 48, o)) {
                          fighterApplyHit(state, f, o, {
                              damage: 4, baseKb: 200, growthKb: 2.0, lift: 60,
                              // ホップは真上にポップアップさせる (196Z3 §28)。横に飛ばすと
                              // 落下ヒット (半径 48px) の圏外に逃げ、15% が当たらなくなる。
                              // 本家もホップはセットアップで、落下ヒットが本命。
                              angleDeg: 90,
                              dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y + f.h * 0.5,
                              heavy: false, staleKind: "downB",
                          });
                      }
                  }
              }
              if (beh === "yoshiBomb" && !f.grounded && f.vy > 0)
                  f.fastFall = true;
              if (beh === "yoshiBomb" && !atk.hits && frame >= (atk.grounded ? 27 : 19) && !f.grounded && f.vy > 0) {
                  const center = { x: f.x + f.w / 2, y: f.y + f.h };
                  const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge);
                  if (victim && fighterCircleHitsBox(center.x, center.y, d.radius, victim)) {
                      atk.hits = true;
                      // S-SH6: ヒップドロップ (下降ヒット) のシールド削りは +10
                      // (本家 Shield damage 表。着地爆発は別経路で +0 のまま)。
                      fighterApplyHit(state, f, victim, {
                          damage: atk.grounded ? 15 : 12, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
                          dir: f.facing, x: center.x, y: center.y, heavy: true, staleKind: "downB", shieldBonus: 10,
                      });
                  }
              }
              // タマゴ産み (NEW_CHARS N7): 接続窓 19–22F に前方の相手を飲み込む。
              // 成功するとタマゴ化し、総 62F。空振りは総 41F。
              if (beh === "eggLay" && inActive && !atk.eggHit && !f.swallowing) {
                  const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge && o.grabbedBy == null && o.swallowed == null && o.buried <= 0);
                  if (victim) {
                      const dx = victim.x + victim.w / 2 - (f.x + f.w / 2);
                      const dy = victim.y - f.y;
                      if (Math.abs(dx) < 70 && Math.abs(dy) < 60 && Math.sign(dx) === f.facing) {
                          // 飲み込みダメージ 7% (本家と同じ)。タマゴ化タイマーは
                          // 100+%×1.8F (被害者の蓄積%は 7% を加えた後の値)。
                          victim.damage = Math.min(999, victim.damage + 7 * fighterV1DamageMult(state));
                          f.dealt += 7 * fighterV1DamageMult(state);
                          victim.taken += 7 * fighterV1DamageMult(state);
                          state.hitEvents.push({
                              attacker: f.id, victim: victim.id, damage: 7, x: victim.x + victim.w / 2, y: victim.y, kb: 0, heavy: false,
                          });
                          victim.swallowed = { by: f.id, t: 1.6, egg: true, eggT: (100 + victim.damage * 1.8) / 60 };
                          f.swallowing = victim.id;
                          victim.attack = null;
                          victim.smashCharge = null;
                          atk.eggHit = true;
                          atk.totalOverride = 62 / 60;
                          f.invuln = 0.5;
                      }
                  }
              }
              if (beh === "eggLay" && !atk.eggHit && frame > 22 && atk.totalOverride == null) {
                  atk.totalOverride = 41 / 60;
              }
              // タマゴ転がし (NEW_CHARS N5): 転がりながら加速する (0.9 → 4.0 単位/F)。
              // 崖際では止まる (崖へ向かって操舵すれば落ちる)。ジャンプは 1 回まで。
              if (beh === "eggRoll") {
                  if (!f.eggRoll)
                      f.eggRoll = { t: 0, speed: 0.9, jumps: 1, hitAt: {} };
                  const er = f.eggRoll;
                  er.t += FIGHTER_STEP;
                  er.speed = Math.min(4.0, er.speed + 0.025);
                  const sdir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
                  if (sdir !== 0 && sdir !== f.facing)
                      f.facing = sdir;
                  const main = fighterMainPlatform(state);
                  const atEdge = f.grounded && ((f.facing === 1 && f.x + f.w >= main.x + main.w - 4) || (f.facing === -1 && f.x <= main.x + 4));
                  if (atEdge && sdir !== f.facing) {
                      f.vx = 0;
                  }
                  else {
                      f.vx = f.facing * er.speed * 350;
                  }
                  if (er.jumps > 0 && input.jump && !f.prevJump) {
                      er.jumps -= 1;
                      f.vy = char.jumpVel * 0.7;
                      f.grounded = false;
                      f.groundPlatform = -1;
                  }
                  // 接触ダメージ 10+速度 (0.3 秒に 1 回まで)。当たると速度が 1 下がる (最低 0.9)。
                  for (const o of state.fighters) {
                      if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || o.ledge)
                          continue;
                      if (state.fightTime < (er.hitAt[o.id] ?? 0))
                          continue;
                      const odx = o.x + o.w / 2 - (f.x + f.w / 2);
                      const ody = o.y + o.h / 2 - (f.y + f.h / 2);
                      if (Math.abs(odx) < 60 && Math.abs(ody) < 80) {
                          const rollDmg = Math.round(10 + er.speed);
                          er.hitAt[o.id] = state.fightTime + 0.3;
                          er.speed = Math.max(0.9, er.speed - 1);
                          fighterApplyHit(state, f, o, {
                              damage: rollDmg, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
                              dir: f.facing, x: f.x + f.w / 2, y: f.y + f.h * 0.5,
                              heavy: false, staleKind: "sideB",
                          });
                      }
                  }
                  // 必殺ボタン再押し・シールドで転がりをやめる (本家と同じ)。
                  // 必殺バッファ (P1) で拾う (少し早い再押しも 10F を過ぎれば止まる)。
                  const eggRollSpecialCancel = f.specialBuffer > 0 && frame > 10;
                  if (eggRollSpecialCancel || (input.shield && !f.prevShield)) {
                      if (eggRollSpecialCancel) {
                          f.specialBuffer = 0;
                          f.holdUsedSpecial = true;
                      }
                      f.eggRoll = null;
                      f.attack = null;
                  }
              }
              // 上昇系: 判定中は上昇し続ける。復帰を成立させるため上昇速度を上げる
              // (旧 -640 だと上昇量が ~190px しかなく、下ブラストゾーンまで届かなかった)。
              // ただし地上版スピン (リンク回転斬り・クッパ旋回要塞・DKスピニングコング) は
              // その場で回転し、上昇しない。クルールのプロペラパックは地上でも上昇する (本家と同じ)。
              const rising = isRise && inActive &&
                  !((beh === "spinAttack" || beh === "fortress") && atk.grounded) &&
                  !(beh === "spinningKong" && f.charId === "donkeyKong" && atk.grounded);
              // 上昇速度はワザ別: DK のスピニングコングは判定窓が 59F と長く、汎用の
              // -800 だとフル復帰 (ジャンプ + 2段ジャンプ + 上B) で上ブラストを越えて
              // しまう。-550 に抑えると深い位置からの復帰は維持しつつ
              // 上ブラストを越えない (判定中の上昇 + 終了後の慣性上昇を合わせても
              // 上ブラストに届かない)。クルールのプロペラパックは -430 (2026-11-15
              // 不満4点ラウンドで実測調整: -600 だと 2段ジャンプ併用で上ブラストを
              // 越えて自滅する。-430 (総上昇 643px) だとフル復帰は全 9 ステージ生存
              // (戦場の最高足元 -431・余裕 49px)、2段ジャンプ併用の運搬で 0%・150% の
              // 被害者とも上ブラストで死に、クルールは生存。地上のみの運搬は 150% でも
              // 足元 -386 まで (死なない) が、上昇量をさらに上げると復帰の自滅と両立
              // しないため -430 が上限 (-450 だと復帰余裕は 15px しかなく、上昇中に
              // 上Bを出すと自滅しかねない)。判定は足元ベース (f.y + f.h < blast.top)。
              // 運搬で被害者をさらに高く上げるには吸引の位置制御の変更が必要 (別途)。
              // 上昇速度はワザ別 (P1: fighterUpBRiseSpeed に集約。DK −550・クルール −430 は
              // 上記の実測調整値、その他は −800)。
              const riseSpeed = fighterUpBRiseSpeed(f, beh);
              if (rising)
                  f.vy = riseSpeed;
              // プロペラパックの巻き込み (クルールのみ): 判定中、近くにいる相手を上に運ぶ。
              // 風の判定で巻き込まれた相手はプロペラと一緒に上昇し、高% なら上ブラストまで
              // 運ばれて撃墜される (本家のプロペラパックと同じ)。
              // 吸着は発生 (startup) から行う (2026-11-18・manifest 172): 判定中だけだと、
              // ジャンプ併用時に発生中にクルールが被害者より高く上がってしまい吸着窓に
              // 届かない。発生開始時ならギャップは 73-84px で窓に入る (実測)。
              if (beh === "spinningKong" && f.charId === "krool" && (inActive || atk.t < d.startup)) {
                  const cx = f.x + f.w / 2;
                  // 吸着中心はクルールの頭上 (プロペラ位置)。相手がクルールより上に
                  // 運ばれ、相手だけが先に上ブラストを越える (本家の構造。FEEL_COMPLAINTS §1)。
                  const cy = f.y - 20;
                  const blastTop = fighterGetStage(state.stageId).blast.top;
                  // 運搬の最終ティック (次ティックでアクティブ窓を出る) ならリリース打ち上げ。
                  const isLastActive = atk.t + FIGHTER_STEP >= d.startup + d.active - 1e-9;
                  for (const o of state.fighters) {
                      if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || o.ledge)
                          continue;
                      const ocx = o.x + o.w / 2;
                      const ocy = o.y + o.h / 2;
                      // 吸着窓 (2026-11-18・manifest 172): 横 ±90、縦は cy-90 (上) 〜 cy+280 (下)。
                      // 下方向を広げたのは、2段ジャンプ併用時にクルールが被害者より 255px 上に
                      // いるため (実測。2段ジャンプ頂点で上Bを出したときのギャップ)。本家の
                      // プロペラパックの風判定も下方に広い。旧は縦も ±90 で、ジャンプ併用時に
                      // 届かなかった (manifest 168 の未解決)。
                      if (Math.abs(ocx - cx) < 90 && ocy > cy - 90 && ocy < cy + 280) {
                          // 被害者の足元が上ブラストに近い (80px以内) なら早期リリース:
                          // 被害者を打ち上げてクルールの上昇を止める。被害者だけが先に
                          // ブラストを越え、クルールは落下して生存する (本家の構造)。
                          // リリースは判定中のみ (発生中に nearBlast で誤って打ち上げない)。
                          const nearBlast = o.y + o.h < blastTop + 80;
                          if (inActive && (isLastActive || nearBlast)) {
                              // リリース打ち上げ (C-K15 修正 2026-11-18): 運搬の最後に被害者を
                              // 上に打ち上げる。打ち上げ速度は被害者のダメージに比例し、高%
                              // ほど強く、地上からの運搬でも 150% なら上ブラストに届く。
                              // クルール自身はここで上昇を止めて落下するため、運搬後に死なない。
                              // 既存の打ち上げ (7段目のヒット等) より弱くしない: 現在の vy が
                              // リリース速度より速い (上向きに強い) 場合はそちらを残す。
                              const releaseVy = -(500 + o.damage * 6);
                              if (o.vy > releaseVy) {
                                  o.vy = releaseVy;
                                  o.launchVy = releaseVy;
                              }
                              o.tumble = true;
                              o.tumbleT = 0;
                              o.hitstun = Math.max(o.hitstun, 0.5);
                              if (o.grounded) {
                                  o.grounded = false;
                                  o.groundPlatform = -1;
                              }
                              // 早期リリースならクルールの上昇も止める (アクティブ窓を終わらせる)。
                              if (nearBlast)
                                  atk.t = d.startup + d.active;
                          }
                          else {
                              // 発生中はクルールと同じ速度で上昇 (ジャンプの勢いで上がるため)。
                              // 判定中はプロペラの上昇速度 riseSpeed。
                              o.vy = inActive ? Math.min(o.vy, riseSpeed) : f.vy;
                              o.vx = fighterApproach(o.vx, (cx - ocx) * 2, 3000 * FIGHTER_STEP);
                              if (o.grounded) {
                                  o.grounded = false;
                                  o.groundPlatform = -1;
                              }
                              // 垂直位置制御 (C-K15 修正 2026-11-18): 被害者の中心をクルールの
                              // 頭上 (cy) に引き寄せる。従来は vy だけ -430 にするため被害者は
                              // 掴んだときの高さのままクルールと並走し、同時にブラストを越えて
                              // 共倒れした。本家では被害者はクルールの頭上まで吸い込まれる。
                              o.y += (cy - ocy) * 0.25;
                          }
                      }
                  }
              }
              // ---- キャラ別上Bの違い (本家準拠) ----
              // マリオのスーパージャンプパンチ: 発生 3〜6F は無敵 (本家と同じ)。
              if (beh === "punchRise" && f.charId === "mario" && atk.t >= 3 / 60 && atk.t <= 6 / 60) {
                  f.invuln = Math.max(f.invuln, 0.05);
              }
              // マリオの上スマッシュ: 頭部無敵 9-12F (C-MA13。本家)。
              // エンジンに部位無敵がないため、全身無敵で近似する (SJP の無敵と同じ扱い)。
              if (atk.kind === "usmash" && f.charId === "mario" && atk.t >= 9 / 60 && atk.t <= 12 / 60) {
                  f.invuln = Math.max(f.invuln, 0.05);
              }
              // カービィのファイナルカッター: 技中は着地時の衝撃波を待つ。
              // 技が終わってから着地した場合も波を出すため、フラグは着地まで残す。
              if (beh === "finalCutter")
                  f.cutterPending = true;
              // リンクの回転斬り (地上): その場で回転 (上昇しない)。
              if (beh === "spinAttack" && atk.grounded && inActive) {
                  f.vx = fighterApproach(f.vx, 0, 3000 * FIGHTER_STEP);
              }
              // DKのスピニングコング (地上): 前進しながら回転。空中: 左右に操縦できる。
              if (beh === "spinningKong" && f.charId === "donkeyKong" && inActive) {
                  const sdir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
                  if (atk.grounded) {
                      f.vx = fighterApproach(f.vx, (sdir !== 0 ? sdir : f.facing) * 380, 3000 * FIGHTER_STEP);
                  }
                  else if (sdir !== 0) {
                      f.vx = fighterApproach(f.vx, sdir * 520, 2600 * FIGHTER_STEP);
                  }
              }
              // スティーブのエリトラ (本家 §2): 始動時に方向を固定し、ロケットで加速して滑空する。
              // 方向は押している方向そのもの (上＋前なら斜め上前。上のみなら真上、前のみなら
              // 真横、無入力なら向いている方向)。向き (facing) ではなく入力で決まる。
              // 滑空は攻撃が終わった後も続く (下の「エリトラ滑空の継続」で処理する)。
              if (beh === "elytra" && !atk.spawned) {
                  atk.spawned = true;
                  const dxIn = (input.right ? 1 : 0) - (input.left ? 1 : 0);
                  const dyIn = (input.down ? 1 : 0) - (input.up ? 1 : 0);
                  // 上のみ・下のみのときは真上・真下 (向きは混ぜない)。無入力のときだけ
                  // 向いている方向へ。斜め入力は正規化する。
                  let rawDx = dxIn;
                  let rawDy = dyIn;
                  if (rawDx === 0 && rawDy === 0) {
                      rawDx = f.facing;
                      rawDy = 0;
                  }
                  const len = Math.hypot(rawDx, rawDy) || 1;
                  f.steveElytraDir = { x: rawDx / len, y: rawDy / len };
                  f.steveElytraT = STEVE_ELYTRA_DURATION;
                  f.steveFreefall = false;
              }
              if (beh === "elytra") {
                  f.steveElytraT = Math.max(0, f.steveElytraT - FIGHTER_STEP);
                  const dir = f.steveElytraDir ?? { x: f.facing, y: 0 };
                  if (atk.t < STEVE_ELYTRA_ROCKET_T) {
                      // ロケット加速 (最初の 21F)。本家は花火ロケットで任意の方向へ加速する。
                      f.vx = dir.x * 900;
                      f.vy = dir.y * 900;
                  }
                  else {
                      // 滑空: 発射方向に進み、左右の操舵で曲がれる (本家 §2)。
                      // 前滑空は速く (760)、上・斜め上は少し遅い (520)。
                      const glideSpd = dir.y === 0 ? 760 : 520;
                      const steerX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
                      const targetVx = steerX !== 0 ? steerX * glideSpd : dir.x * glideSpd;
                      f.vx = fighterApproach(f.vx, targetVx, 2600 * FIGHTER_STEP);
                      if (dir.y < 0) {
                          // 上滑空: 徐々に失速して落下に転じる (近似値（未確認）)。
                          const elapsed = STEVE_ELYTRA_DURATION - f.steveElytraT;
                          f.vy = Math.min(300, -520 + 420 * elapsed);
                      }
                      else if (dir.y > 0) {
                          // 下滑空: 斜め下へ急降下する。
                          f.vy = 560;
                      }
                      else {
                          // 前滑空: 横へ進みながらゆっくり沈む。上入力で少し上がり、下入力で沈む (本家 §2)。
                          f.vy = 40 + (input.up ? -160 : input.down ? 200 : 0);
                      }
                  }
                  // 固体に当たると自由落下 (本家 §2)。時間切れでも外れて自由落下する。
                  if (fighterWallSide(f, state) !== 0 || fighterSteveHitsCeiling(f, state)) {
                      f.steveElytraT = 0;
                      f.steveElytraDir = null;
                      f.steveFreefall = true;
                  }
                  else if (f.steveElytraT <= 0) {
                      f.steveElytraDir = null;
                      f.steveFreefall = true;
                  }
              }
              // クッパの旋回要塞 (地上): その場で回転しつつ前後に移動できる。
              if (beh === "fortress" && atk.grounded && inActive) {
                  const sdir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
                  if (sdir !== 0)
                      f.vx = fighterApproach(f.vx, sdir * 300, 2600 * FIGHTER_STEP);
              }
              // クッパの旋回要塞 (空中): B 連打でさらに上昇 (本家の B 連打と同じ)。
              // 必殺バッファ (P1) で拾う (1 回の連打 = 1 回のブースト)。
              if (beh === "fortress" && !atk.grounded && inActive && f.specialBuffer > 0) {
                  f.specialBuffer = 0;
                  f.holdUsedSpecial = true;
                  atk.boost = Math.min(0.36, (atk.boost ?? 0) + 0.12);
              }
              if (beh === "fortress" && !atk.grounded && (atk.boost ?? 0) > 0 && atk.t >= d.startup + d.active) {
                  f.vy = -800;
                  atk.boost = (atk.boost ?? 0) - FIGHTER_STEP;
              }
              // ガノンドロフのダークダイブ (本家 §14-4・MOVE_ASSIGN P1-17): つかみ窓 F14–28 で
              // 近くの相手を掴んで運び、掴み+17F で〆 (9.0%)、掴み+40F で終了 (UFD)。
              // 合計は多段 1.9%×4 + 〆 9.0% = 16.6%。つかみは commandGrab で管理し、
              // 運びの配置は grabbedBy 経路 (上に重ねる) で行う。
              // 〆の 9.0% は UFD の値。Dragdown は 8.0% とする (未解決のため 9.0% を使う)。
              // 本家に「掴み接続時の 7%」は存在しない (7% は外したときのアッパーのみ)。
              // 旧: 掴み時に 7% を与えていた (誤り) + ループ 5 回 (本家は 4 回) で合計 26.2% になっていた。
              if (beh === "darkDive" && inActive) {
                  const ddFrame = atk.t * 60;
                  if (!f.commandGrab && ddFrame >= 14 && ddFrame < 28) {
                      const grabbed = fighterTryCommandGrabConnect(f, state, 72, 10);
                      if (grabbed) {
                          // 掴み成立フレームを記録し、〆 (掴み+17F) と終了 (掴み+40F) を決める。
                          atk.ddGrabFrame = ddFrame;
                          atk.totalOverride = (ddFrame + 40) / 60;
                      }
                  }
                  // 〆 (掴み+17F): 頂点ではなく掴みから 17F 後に爆発させる (本家 UFD)。
                  if (f.commandGrab && atk.ddGrabFrame != null && !atk.ddFinisherDone && ddFrame - atk.ddGrabFrame >= 17) {
                      atk.ddFinisherDone = true;
                      fighterExplodeDarkDive(state, f);
                  }
                  const victim = f.commandGrab ? state.fighters.find((o) => o.id === f.commandGrab.target) : undefined;
                  if (victim && victim.stocks > 0 && victim.respawn <= 0) {
                      // 多段ヒット: 上昇中に 4F ごとに 1.9% (最大 4 回。本家 1.9%×4)。
                      // 運んでいる相手にだけ当たる。KB は比率法 (BKB 50／KBG 100 → 363／1.47)。
                      const hits = atk.hitIdx ?? 0;
                      if (hits < 4 && atk.t - (atk.lastHitAt ?? -1) >= 4 / 60) {
                          atk.lastHitAt = atk.t;
                          atk.hitIdx = hits + 1;
                          fighterApplyHit(state, f, victim, {
                              damage: 1.9, baseKb: 363, growthKb: 1.47, lift: 60,
                              dir: f.facing, x: f.x + f.w / 2, y: f.y, heavy: false, noInterrupt: true,
                              effect: d.effect ?? (d.electric ? "electric" : undefined),
                          });
                          // 掴まれた相手のヒットラグは消す。掴まれた側は grabbedBy 経路で
                          // 運び配置されるが、ヒットラグ中は相手の tick が止まって配置が
                          // 走らず、運びが遅れて見えるため。攻撃側 (ガノン) のヒットラグは残す。
                          victim.hitlag = 0;
                      }
                  }
                  // 外したときの 7% アッパー (F34–36): 掴めなかった場合だけ出る。
                  // 掴み成功後に〆で commandGrab が解放されても出ないよう、
                  // ddGrabFrame が立っている (掴みが成立した) 場合は出さない。
                  if (!f.commandGrab && atk.ddGrabFrame == null && !atk.hits && ddFrame >= 34 && ddFrame < 36) {
                      const other = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge);
                      if (other) {
                          const center = fighterHitboxCenter(f, d);
                          if (fighterCircleHitsBox(center.x, center.y, d.radius, other)) {
                              atk.hits = true;
                              fighterApplyHit(state, f, other, {
                                  damage: 7, baseKb: 260, growthKb: 2.8, lift: 200,
                                  dir: f.facing, x: center.x, y: center.y, heavy: false, vyMult: 2.0,
                                  staleKind: atk.kind,
                              });
                          }
                      }
                  }
              }
              // ファイアフォックス: ため中は静止、発射後は狙った方向へ。
              // 発射方向は発射時に固定する (本家と同じく、発射後にスティックを動かしても曲がらない)。
              // 入力なしは真上。従来は上のみでも前方へ飛んでいた (復帰で足場を外れて落下死する原因)。
              if (beh === "firefox" && atk.t < d.startup) {
                  f.vx = 0;
                  f.vy = 0;
              }
              if (beh === "firefox" && inActive) {
                  if (atk.dirX == null) {
                      let dirX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
                      let dirY = input.down ? 1 : input.up ? -1 : 0;
                      if (dirX === 0 && dirY === 0)
                          dirY = -1;
                      const len = Math.hypot(dirX, dirY) || 1;
                      atk.dirX = dirX / len;
                      atk.dirY = dirY / len;
                  }
                  // ファイアフォックス (C-F9。本家): 減速しながら飛ぶ。初速 1330px/s、
                  // 6F 後から 0.9^F で減速し、30F でダッシュ終了 (総移動 ~355px)。
                  // 従来の 950px/s 一定 × 44F は画面外まで飛んで撃墜していた。
                  // 30F 以降は速度を付けず、重力で落下する (本家と同じ)。
                  const dashFrame = frame - 43;
                  if (dashFrame < 30) {
                      const speed = dashFrame < 6 ? 1330 : 1330 * Math.pow(0.9, dashFrame - 6);
                      f.vx = (atk.dirX ?? 0) * speed;
                      f.vy = (atk.dirY ?? 0) * speed;
                  }
              }
              // ストーン: 急降下する (無敵はない。本家通り)。
              // カービィはアーマー (fighterArmorFor: 25% ダメージアーマー)、ガノン空中版と
              // クッパボムには無敵なし。旧「判定中ずっと全身無敵」はカテゴリ誤り
              // (FEEL_COMPLAINTS §3)。
              // クッパボム地上版は上昇中 (F11-36) は急降下しない (C-B3)。F37 から
              // 落下ヒットと共に急降下する (専用分岐で実装)。
              if (beh === "stone" && inActive && !(f.charId === "bowser" && (atk.grounded ?? f.grounded) && frame < 37)) {
                  f.vy = Math.min(1500, f.vy + FIGHTER_GRAVITY * 2 * FIGHTER_STEP);
              }
              // ウィザードフット空中版の体当たり (本家 §14-5: 空中版の早いヒット F16-18 が
              // メテオ 290°。Web 調査レポート §6 の「メテオではない」は誤りで、監査で訂正済み)。
              // カービィのストーン・クッパボムの落下体当たりはメテオではないためガノン限定。
              // 着地の衝撃波 (fighterFireStoneShockwave) とは別で、空中で当たったときだけ発火する。
              // メテオは F16–18 のみ (本家 UFD。旧: 判定窓全体 F16–40 がメテオで 8 倍長かった)。
              // F19 以降は通常の吹っ飛び (メテオではない)。stone は汎用ヒット (hasMelee) から
              // 外れているため、分岐自体を窓で止めると F19 以降のヒットが消えてしまう。
              // そのため分岐は窓全体で動かし、spike だけ窓で切り替える。
              if (beh === "stone" && f.charId === "ganondorf" && inActive && !f.grounded && !atk.hits) {
                  const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge);
                  if (victim) {
                      const center = fighterHitboxCenter(f, d);
                      if (fighterCircleHitsBox(center.x, center.y, d.radius, victim)) {
                          atk.hits = true;
                          // 空中ウィザードフット (S-M9/§7c): 早いヒット F16-18 は 15%・メテオ、
                          // 遅いヒット F19-29 は 14%・通常吹っ飛び。d.hits があればその窓の
                          // ダメージを使う (無ければ def の damage)。
                          const hitEntry = d.hits?.find((h) => frame >= h.startupF && frame < h.startupF + h.activeF);
                          fighterApplyHit(state, f, victim, {
                              damage: hitEntry ? hitEntry.damage : d.damage, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
                              dir: f.facing, x: center.x, y: center.y, heavy: true, spike: frame >= 16 && frame < 19,
                              staleKind: atk.kind,
                          });
                      }
                  }
              }
              // クッパボム (C-B3/C-B4。本家): 地上版は上昇 4% F11 (固定KB 60・真上 90°・
              // ヒットストゥン補正 +8F。C-B19) → 落下 20% F37〜 (メテオ) → 着地 11% 衝撃波。
              // 空中版は落下 20% F31〜 (メテオ)。上昇は約 68px (vy -500。フルジャンプの約 1/3)。
              // 着地時の衝撃波は着地処理側 (ストーン着地) で発火する。
              // メテオは本家 290°だが、エンジンのメテオは真下のため spike: true で近似する。
              if (beh === "stone" && f.charId === "bowser") {
                  if (atk.grounded) {
                      // 地上版: F11 に上昇開始。
                      if (frame >= 11 && !atk.stoneRisen) {
                          atk.stoneRisen = true;
                          f.vy = -500;
                          f.grounded = false;
                          f.groundPlatform = -1;
                      }
                      // 上昇ヒット 4% F11-12 (固定KB 60・真上 90°・ヒットストゥン補正 +8F)。
                      if (frame >= 11 && frame < 13 && !atk.stoneRiseHit) {
                          const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge);
                          if (victim) {
                              const center = fighterHitboxCenter(f, d);
                              if (fighterCircleHitsBox(center.x, center.y, d.radius, victim)) {
                                  atk.stoneRiseHit = true;
                                  fighterApplyHit(state, f, victim, {
                                      damage: 4, fixedKb: 60, baseKb: d.baseKb, growthKb: d.growthKb, lift: 200,
                                      dir: f.facing, x: center.x, y: center.y, heavy: false,
                                      angleDeg: 90, hitstunMod: 8, staleKind: atk.kind,
                                  });
                              }
                          }
                      }
                      // 落下ヒット 20% F37〜 (メテオ)。落下中は急降下加速する。
                      if (frame >= 37 && !f.grounded) {
                          f.vy = Math.min(1500, f.vy + FIGHTER_GRAVITY * 2 * FIGHTER_STEP);
                          if (!atk.stoneFallHit) {
                              const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge);
                              if (victim) {
                                  const center = fighterHitboxCenter(f, d);
                                  if (fighterCircleHitsBox(center.x, center.y, d.radius, victim)) {
                                      atk.stoneFallHit = true;
                                      fighterApplyHit(state, f, victim, {
                                          damage: 20, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
                                          dir: f.facing, x: center.x, y: center.y, heavy: true, spike: true,
                                          staleKind: atk.kind,
                                      });
                                  }
                              }
                          }
                      }
                  }
                  else if (frame >= 31 && !f.grounded && !atk.stoneFallHit) {
                      // 空中版: 落下ヒット 20% F31〜 (メテオ)。
                      const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge);
                      if (victim) {
                          const center = fighterHitboxCenter(f, d);
                          if (fighterCircleHitsBox(center.x, center.y, d.radius, victim)) {
                              atk.stoneFallHit = true;
                              fighterApplyHit(state, f, victim, {
                                  damage: 20, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
                                  dir: f.facing, x: center.x, y: center.y, heavy: true, spike: true,
                                  staleKind: atk.kind,
                              });
                          }
                      }
                  }
              }
              // カービィのストーン (MOVE_ASSIGN P1-18・UFD): 空中版の落下ヒット 18%
              // (BKB 69・KBG 76・角度 0°、F29-46)。落下中に 1 回だけ当たる (stoneFallHit)。
              // KB は比率法で換算した直値 (baseKb 442 / growthKb 5.75)。地上版は着地時の
              // 衝撃波 14% (fighterFireStoneShockwave) のみで、落下ヒットはない。
              if (beh === "stone" && f.charId === "kirby" && frame >= 29 && !f.grounded && !atk.stoneFallHit) {
                  const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge);
                  if (victim) {
                      const center = fighterHitboxCenter(f, d);
                      if (fighterCircleHitsBox(center.x, center.y, d.radius, victim)) {
                          atk.stoneFallHit = true;
                          fighterApplyHit(state, f, victim, {
                              damage: 18, baseKb: 442, growthKb: 5.75, lift: d.lift,
                              dir: f.facing, x: center.x, y: center.y, heavy: true,
                              angleDeg: 0, staleKind: atk.kind,
                          });
                      }
                  }
              }
              // DK ハンドスラップ (UFD。196M): 地上版は F12-13 / F23-24 の 2 窓
              // (各 14%。衝撃波は地上の相手にのみ当たる)。空中版は F19-21 の 5% +
              // F28-30 の 6% メテオ (2 段目だけメテオ)。窓ごとに 1 回だけ発火する
              // (handSlapWin)。旧は発生 F12 の単発 (地上 14% / 空中 5.5% 平均) で、
              // 地上版の F23-24 窓と空中版の 2 段構造・メテオがなかった。
              if (beh === "handSlap") {
                  const isAirHs = !(atk.grounded ?? f.grounded);
                  const hsWins = isAirHs
                      ? [{ damage: 5, fromF: 19, toF: 21, spike: false }, { damage: 6, fromF: 28, toF: 30, spike: true }]
                      : [{ damage: 14, fromF: 12, toF: 13, spike: false }, { damage: 14, fromF: 23, toF: 24, spike: false }];
                  const hsIdx = hsWins.findIndex((w) => frame >= w.fromF && frame <= w.toF);
                  if (hsIdx >= 0 && (atk.handSlapWin ?? -1) < hsIdx) {
                      atk.handSlapWin = hsIdx;
                      const win = hsWins[hsIdx];
                      for (const o of state.fighters) {
                          if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || o.ledge)
                              continue;
                          // 地上版の衝撃波は地上の相手にのみ当たる (本家)。空中版は誰にでも当たる。
                          if (!isAirHs && !o.grounded)
                              continue;
                          const dx = o.x + o.w / 2 - (f.x + f.w / 2);
                          // 空中版の縦判定は窓ごとに非対称 (196Y)。本家の判定は手 (handr/handl)
                          // に付いた半径 7u/8u (約 41/46px) の球で、手は振りの最中に頭〜胸の高さを
                          // 通る。旧の一律 |dy|<90 (DK の頭頂基準) では、1段目で真上に打ち上げられた
                          // 相手に 2段目が届かなかった (F19→F28 で DK が ~70px 落下し、相手は
                          // 上へ逃げて dy ≈ -140 になる)。1段目: dy ∈ [-120, +90]、2段目:
                          // dy ∈ [-160, +60]。地上版は従来通り |dy|<90 のまま。
                          const dy = o.y - f.y;
                          const dyOk = isAirHs
                              ? (hsIdx === 0 ? dy >= -120 && dy < 90 : dy >= -160 && dy < 60)
                              : Math.abs(dy) < 90;
                          if (Math.abs(dx) < 150 && dyOk) {
                              fighterApplyHit(state, f, o, {
                                  damage: win.damage, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
                                  dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: false, vyMult: d.vyMult,
                                  // 空中版 1段目は本家通り真上 (90°・SmashWiki)。旧は角度未指定で
                                  // 斜め前方へ打ち上げ、相手が前に流れて 2段目に届きにくかった。
                                  // 90° なら相手は DK の真上に留まり、落下中の相手には 2段目が繋がる。
                                  angleDeg: isAirHs && hsIdx === 0 ? 90 : undefined,
                                  // D3: DK ハンドスラップのメテオは空中版の 2 段目だけ。
                                  // 地上版は通常判定、空中版だけメテオにする。
                                  spike: isAirHs && win.spike,
                                  electric: !!d.electric,
                                  // DK ハンドスラップ (地上版) は間接・非飛び道具 (S-PR2b)。
                                  // 空中版は対象外のため地上のときだけ付ける。
                                  indirect: isAirHs ? undefined : true,
                                  staleKind: atk.kind,
                              });
                          }
                      }
                  }
              }
              // 突進系: 判定中は前方へ
              // フォックスイリュージョン (C-F2/C-F4。本家): 移動は F21 から始まり、
              // 判定は F25–29。突進速度 1220px/s で総移動 ~496px (終点の半分)。
              // 地上は始動中 (F21 未満) 静止する (走行の慣性を切る。本家と同じ)。
              // 空中は突進中の落下を緩和する (本家は空中でもほぼ水平に突進する)。
              // [S-M9 撤回 2026-11-17] DATA §7e の「F1 から突進」は誤読のため未実施。
              // 496px は突進 (F21-29・183px) + 滑り (~313px) の合計で、F0-24 の
              // 突進だけの距離ではない。F1 からの等速突進では総移動 (C-F2・~496px)
              // と当たるタイミング (C-F3・200px 先の相手に F25-29 で当たる) を
              // 両立できない (770px/s だと C-F2 は通るが C-F3 で通り過ぎて外れる)。
              // 正しい移動プロファイルには UFD に無いフレーム毎の移動データが必要。
              if (beh === "dashHit" && f.charId === "fox") {
                  if (atk.grounded && frame < 21)
                      f.vx = 0;
                  if (frame >= 21 && frame < 30) {
                      f.vx = f.facing * 1220;
                      if (!atk.grounded)
                          f.vy = Math.min(f.vy, 300);
                  }
              }
              else if (beh === "dashHit" && inActive) {
                  f.vx = f.facing * (f.charId === "pikachu" ? 880 : 780);
              }
              // リフレクター (C-F13。本家): B を押し続ける限り継続し、離すと
              // 終了する。保持中は判定窓 (F3–28) をループして反射し続ける。
              // 離したときは判定窓の末尾へ進み、後隙 (8F) だけ残して終わる。
              // ただしタップ (始動中に離す) は判定窓をフルに使う (ガットチェックの
              // 火の玉反射のため)。離しキャンセルは、B を判定窓に入ってから
              // 保持した後 (reflectorHeld) に離した場合だけ有効。
              if (beh === "reflector") {
                  const activeEnd = d.startup + d.active;
                  if (input.special && atk.t >= d.startup && atk.t < activeEnd) {
                      atk.reflectorHeld = true;
                  }
                  if (input.special && atk.t >= activeEnd) {
                      atk.t = d.startup;
                  }
                  else if (!input.special && atk.reflectorHeld && atk.t >= d.startup && atk.t < activeEnd) {
                      atk.t = activeEnd;
                  }
              }
              // ---- コマンドつかみ (本家 §14-4) ----
              // クッパのフライングスラム: 判定中は前方へ突進し、触れた相手を掴んで運ぶ。
              // 運び (0.35 秒) で上昇し、運びが終わると急降下して着地で投げる。
              // 投げのダメージは落下距離で 18.0〜23.4%。もがき不可。
              if (beh === "flyingSlam" && inActive && !f.commandGrab) {
                  f.vx = f.facing * 700;
                  const v = fighterTryCommandGrabConnect(f, state, d.radius, 0.35);
                  if (v) {
                      atk.cgStartY = f.y;
                      atk.cgPeakY = f.y;
                      // つかみ成功後に 23F 無敵 (C-B5。本家)。
                      f.invuln = Math.max(f.invuln, 23 / 60);
                  }
              }
              if (beh === "flyingSlam" && f.commandGrab) {
                  if (f.commandGrab.carryT > 0) {
                      // 運び: 上昇しながら最高位置を記録する。
                      f.vy = -750;
                      atk.cgPeakY = Math.min(atk.cgPeakY ?? f.y, f.y);
                      // 方向制御 (C-B5。本家: %が低い方が強く制御できる。クッパの%が低ければ
                      // クッパの入力で、相手の%が低ければ相手の入力で横へ運ぶ。制御の強さは
                      // %差で変わる。速度・強さの式は報告書に無いため近似)。
                      const victim = state.fighters.find((o) => o.id === f.commandGrab?.target);
                      if (victim) {
                          const diff = victim.damage - f.damage;
                          const controller = diff >= 0 ? f : victim;
                          const cInput = inputs[controller.id - 1] ?? FIGHTER_EMPTY_INPUT;
                          const steer = (cInput.right ? 1 : 0) - (cInput.left ? 1 : 0);
                          const strength = Math.min(1, 0.2 + Math.abs(diff) / 100);
                          f.vx = fighterApproach(f.vx, steer * 300 * strength, 3000 * FIGHTER_STEP);
                      }
                  }
                  else {
                      // 運びが終わったら急降下する。着地で投げる (justLanded で実行)。
                      // 横へ流れると足場を外れて落下するため、急降下中は横速度を止める。
                      f.vy = 525;
                      f.vx = 0;
                  }
              }
              // ガノンドロフのフレイムチョーク: 判定中は前方へ突進し、触れた相手を掴む。
              // 地上版はもがき不可・投げ 12% (受け身可)、空中版はもがき可・投げ 15% (受け身不可)。
              if (beh === "flameChoke" && inActive && !f.commandGrab) {
                  f.vx = f.facing * 780;
                  const air = !f.grounded;
                  const v = fighterTryCommandGrabConnect(f, state, d.radius, air ? 0.5 : 0.3, air ? 0.8 : 999);
                  if (v) {
                      atk.cgAir = air;
                      if (!air)
                          f.vx = f.facing * 120;
                  }
              }
              if (beh === "flameChoke" && f.commandGrab) {
                  if (atk.cgAir) {
                      // 空中版: 相手を下へ引きずりながら落下する。もがきで抜けられる。
                      f.vy = Math.max(f.vy, 500);
                      f.vx = f.facing * 120;
                  }
                  else {
                      // 地上版: その場で相手を地面に叩きつける。
                      f.vx = 0;
                  }
                  if (f.commandGrab.carryT <= 0) {
                      fighterExecuteCommandGrabThrow(state, f);
                  }
              }
              // カズヤのヘヴンズドア (本家 §14-4): 判定中は上昇しながら前方の相手を掴む。
              // 判定後は急降下し、着地で投げる (投げ 17% + 周囲 10%)。もがき不可。
              if (beh === "heavensDoor" && inActive && !f.commandGrab) {
                  f.vy = -750;
                  fighterTryCommandGrabConnect(f, state, d.radius, 10);
              }
              // ヘヴンズドアの空振り時・頂点アッパー (K-NEW-8。本家: 掴めなかった場合、
              // 頂点 (F24、判定 F14-23 の直後) でアッパーを出す。ガノンのダークダイブの
              // 空振りアッパーと同型。ダメージ 7%・角度 80° はガノンの値からの類推（未確認）)。
              if (beh === "heavensDoor" && !f.commandGrab && !atk.apexHit && atk.t * 60 >= 24) {
                  atk.apexHit = true;
                  const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge);
                  if (victim) {
                      const center = fighterHitboxCenter(f, d);
                      if (fighterCircleHitsBox(center.x, center.y, d.radius, victim)) {
                          const vInput = inputs[victim.id - 1] ?? FIGHTER_EMPTY_INPUT;
                          fighterApplyHit(state, f, victim, {
                              damage: 7, baseKb: 300, growthKb: 3.4, lift: 200,
                              dir: f.facing, x: center.x, y: center.y, heavy: false,
                              crouch: victim.grounded && !!vInput.down,
                              angleDeg: 80,
                          });
                      }
                  }
              }
              if (beh === "heavensDoor" && f.commandGrab) {
                  f.vy = inActive ? -750 : 600;
              }
              // カズヤのレイジドライブ (本家 §14-9): 判定中は上昇しながら前方の相手を掴む。
              // 判定後は急降下し、着地で投げる (投げ 14.3% + 周囲 12.6%)。当てたら怒りは終わる。
              if (atk.kind === "rageDrive" && inActive && !f.commandGrab) {
                  f.vy = -750;
                  fighterTryCommandGrabConnect(f, state, d.radius, 10);
              }
              if (atk.kind === "rageDrive" && f.commandGrab) {
                  f.vy = inActive ? -750 : 600;
              }
              // カズヤの地獄門 (本家 §14-9): つかみ→膝蹴り 10%→蹴り飛ばし 13%→投げ 1%。
              // つかみは判定中 (F7–17) に行い、運びはその場 (正面) で行う。
              if (atk.kind === "gatesOfHell" && inActive && !f.commandGrab) {
                  f.vx = f.facing * 120;
                  fighterTryCommandGrabConnect(f, state, d.radius, 0.3);
              }
              if (atk.kind === "gatesOfHell" && f.commandGrab) {
                  const gFrame = atk.t * 60;
                  const victim = state.fighters.find((o) => o.id === f.commandGrab.target);
                  const rageMultG = f.rage ? 1.1 : 1;
                  if (victim && victim.stocks > 0 && victim.respawn <= 0) {
                      const stage1 = atk.hitIdx ?? 0;
                      if (stage1 === 0 && gFrame >= 15) {
                          atk.hitIdx = 1;
                          const dmg = 10 * rageMultG * fighterV1DamageMult(state);
                          victim.damage = Math.min(999, victim.damage + dmg);
                          f.dealt += dmg;
                          victim.taken += dmg;
                          state.hitEvents.push({ attacker: f.id, victim: victim.id, damage: Math.round(dmg), x: f.x + f.w / 2, y: f.y, kb: 0, heavy: false });
                      }
                      else if (stage1 === 1 && gFrame >= 25) {
                          atk.hitIdx = 2;
                          const dmg = 13 * rageMultG * fighterV1DamageMult(state);
                          victim.damage = Math.min(999, victim.damage + dmg);
                          f.dealt += dmg;
                          victim.taken += dmg;
                          state.hitEvents.push({ attacker: f.id, victim: victim.id, damage: Math.round(dmg), x: f.x + f.w / 2, y: f.y, kb: 0, heavy: false });
                      }
                  }
                  if (gFrame >= 35) {
                      fighterExecuteCommandGrabThrow(state, f);
                  }
              }
              // 龍の昇り蹴り (本家 §14-9): 判定のタイミングでダメージが変わる
              // (20–21F: 22%、22–23F: 18%、24F: 16%、25F: 14%)。1 回だけ当たる。
              if (atk.kind === "dragonUppercut" && !atk.hits && inActive) {
                  const duFrame = Math.floor(atk.t * 60);
                  const duDmg = duFrame <= 21 ? 22 : duFrame <= 23 ? 18 : duFrame === 24 ? 16 : 14;
                  const center = fighterHitboxCenter(f, d);
                  const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge);
                  if (victim && fighterCircleHitsBox(center.x, center.y, d.radius, victim)) {
                      atk.hits = true;
                      const vInput = inputs[victim.id - 1] ?? FIGHTER_EMPTY_INPUT;
                      fighterApplyHit(state, f, victim, {
                          damage: duDmg, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
                          dir: f.facing, x: center.x, y: center.y, heavy: true,
                          crouch: victim.grounded && !!vInput.down,
                          hitlagMult: d.hitlagMult ?? 1,
                          vyMult: d.vyMult,
                          // 龍の昇り蹴りは本家で電気属性 (UFD「electrified jumping uppercut」)。
                          electric: true,
                          staleKind: atk.kind,
                      });
                  }
              }
              // そらをとぶ: 2 回のジップ (本家と同じく 2 回。1 回目は発生時、
              // 2 回目は 14F 後にその時のスティック方向へ)。従来は 1 回だけだった。
              // ジップは判定窓 (5F) かけて目的地へ高速移動させる (本家は瞬間移動だが、
              // 瞬間移動だと多段ハンドラの現在位置円では経路上の相手に当たらないため。
              // 高速移動なら円が経路をなぞり、途中の相手にも当たる)。
              if (beh === "teleport" && atk.t >= d.startup) {
                  const zips = atk.zips ?? 0;
                  const doZip = zips === 0 || (zips === 1 && atk.zipAt != null && atk.t >= atk.zipAt);
                  if (doZip) {
                      const dirX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
                      const dirY = input.down ? 1 : input.up ? -1 : 0;
                      // 真上ジップ (P1): 上だけを押したときは真上に飛ぶ (旧: 向きに
                      // フォールバックして斜め上になっていた)。下だけも真下。
                      // 無方向のときだけ向き＋上 (斜め上) にフォールバックする。
                      const dx = dirX !== 0 ? dirX : dirY !== 0 ? 0 : f.facing;
                      const dy = dirY !== 0 ? dirY : -1;
                      // C-A5: 2 段目のジップは 1 段目と 30° 以上方向が違わないと出ない (本家)。
                      // 同じ方向への 2 段ジップは出ない (cos 30° = 0.866 より角度が小さいと不発)。
                      let blocked = false;
                      if (zips === 0) {
                          atk.spawned = true;
                          atk.zips = 1;
                          atk.zipAt = atk.t + 14 / 60;
                          atk.zipDir = { x: dx * 230, y: dy * 150 };
                      }
                      else {
                          atk.zips = 2;
                          const zd = atk.zipDir;
                          const dot = zd ? (dx * 230 * zd.x + dy * 150 * zd.y) / (Math.hypot(dx * 230, dy * 150) * Math.hypot(zd.x, zd.y)) : 0;
                          blocked = dot > Math.cos((30 * Math.PI) / 180);
                      }
                      if (!blocked) {
                          // 目的地へ 5F (判定窓) かけて高速移動する。
                          let tx = Math.max(-100, Math.min(stage.width + 100 - f.w, f.x + dx * 230));
                          let ty = f.y + dy * 150;
                          // 下向きジップの着地点が固体足場の上面より下にめり込む場合は、
                          // 足場の上に着地させる (めり込んだままにすると横方向の押し出しで
                          // ステージ端へテレポートしてしまう)。
                          if (dy > 0) {
                              for (const p of state.platforms) {
                                  if (p.oneWay)
                                      continue;
                                  if (ty + f.h > p.y && f.y + f.h <= p.y + 2 && tx + f.w > p.x && tx < p.x + p.w) {
                                      ty = p.y - f.h;
                                      break;
                                  }
                              }
                          }
                          atk.zipFrom = { x: f.x, y: f.y };
                          atk.zipTo = { x: tx, y: ty };
                          atk.zipMoveStart = atk.t;
                          atk.zipMoveEnd = atk.t + 5 / 60;
                          f.vx = 0;
                          f.vy = 0;
                      }
                  }
                  // ジップ移動の進行 (判定窓のあいだ目的地へ線形に移動)。
                  if (atk.zipTo && atk.zipFrom && atk.zipMoveStart != null && atk.zipMoveEnd != null) {
                      const p = Math.min(1, (atk.t - atk.zipMoveStart) / (atk.zipMoveEnd - atk.zipMoveStart));
                      f.x = atk.zipFrom.x + (atk.zipTo.x - atk.zipFrom.x) * p;
                      f.y = atk.zipFrom.y + (atk.zipTo.y - atk.zipFrom.y) * p;
                      if (p >= 1) {
                          atk.zipFrom = undefined;
                          atk.zipTo = undefined;
                          atk.zipMoveStart = undefined;
                          atk.zipMoveEnd = undefined;
                      }
                  }
                  // 1段目ジップ後、2段目が出るまでホバーする (落下しない)。本家では
                  // 2段目の入力窓のあいだピカチュウは滞空する。落下すると着地で技が
                  // 終わり、2段目が出る前に終わってしまう (ヒットラグで遅れるため)。
                  if (atk.zips === 1 && atk.zipAt != null && atk.t < atk.zipAt && !atk.zipTo) {
                      f.vy = 0;
                  }
              }
              // 飛び道具・かみなり・ハンドスラップの発生
              if (!atk.spawned && atk.t >= d.startup && spec) {
                  // ブランダーバスの吸引 (196Z3 2-1。本家: B 押し続けで吸引。
                  // F25 (発生) で B を押していれば発射せず吸引に入る。離していれば
                  // 下の汎用経路で砲弾を発射する。吸引は最大 120F (totalOverride)。
                  if (spec.behavior === "cannonball" && f.charId === "krool" && !atk.vacuum && input.special) {
                      atk.spawned = true;
                      atk.vacuum = true;
                      atk.vacuumT = 0;
                      atk.totalOverride = atk.t + 120 / 60;
                  }
                  else if (spec.behavior === "thunder") {
                      atk.spawned = true;
                      state.projectiles.push({
                          id: state.projId++, owner: f.id, kind: "thunderBolt",
                          x: f.x + f.w / 2, y: f.y - 430, vx: 0, vy: 1500,
                          damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
                          radius: 40, life: 1.2, gravity: 0, hitsOwner: true, electric: true, reflectable: true, // S-RF2: 本家は反射可能 (SmashWiki「Reflection」)。
                          // S-SH6: サンダーの落雷のシールド削りは +1 (本家 Shield damage 表)。
                          // 放電 (相手に当たった後の雷) の +2 は別経路のため未配線 (要調査)。
                          staleKind: "downB", shieldBonus: 1, cloudY: f.y - 430, // §4: 雲の位置を記録 (雲の判定はメテオ)。
                      });
                  }
                  else if (spec.behavior === "devilBlaster") {
                      // デビルブラスター (本家・196Y): 単発。地上 11% / 空中 10% (UFD)。
                      // 発生 F27 (上の atk.t >= d.startup ゲートで決まる)。フォックスの
                      // ブラスター (10F に 1 発・3 連・ひるみ無し) とは別物で、こちらは
                      // ふっとび・ヒットストゥンありの通常の飛び道具 (flinchless を付けない)。
                      // 弾の kind は描画のため "blaster" のまま (UI は kind で描く)。
                      atk.spawned = true;
                      // デビルブラスターの狙い (K-NEW-10。UFD: 上狙い 12/11%・中 11/10%・
                      // 下狙い 10/9%。上は vy −400、下は vy +400 で斜めに飛ぶ)。
                      // 貫通 (K-NEW-10。本家: 複数の相手を貫通し、通過ごとに 0.8 倍に減衰。
                      // 減衰量は UFD に記載なしのため 0.8 で近似（未確認）)。
                      const aimUp = !!input.up;
                      const aimDown = !!input.down && !aimUp;
                      const blasterGrounded = atk.grounded ?? f.grounded;
                      fighterSpawnProjectile(state, f, "blaster", {
                          damage: aimUp ? (blasterGrounded ? 12 : 11) : aimDown ? (blasterGrounded ? 10 : 9) : (blasterGrounded ? 11 : 10),
                          baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
                          vx: f.facing * (spec.projSpeed ?? 1100), vy: aimUp ? -400 : aimDown ? 400 : 0,
                          radius: spec.radius,
                          // S-SH6: デビルブラスターのシールド削りは +5 (本家 Shield damage 表)。
                          life: 2.5, gravity: 0, staleKind: "neutralB", pierce: true, shieldBonus: 5,
                          angleDeg: spec.angleDeg, // 60° (本家)。無指定だと既定 ~34° になってしまう。
                      });
                  }
                  else if (spec.behavior === "blaster") {
                      // ブラスター (C-F5/C-F6。本家): 10F に 1 発、1 回の攻撃で 3 発まで。
                      // ひるみ・ふっとびなし (flinchless)。3 発撃ったら spawned にする。
                      const shotFrame = 11 + 10 * (atk.blasterShots ?? 0);
                      if (frame >= shotFrame && (atk.blasterShots ?? 0) < 3) {
                          atk.blasterShots = (atk.blasterShots ?? 0) + 1;
                          fighterSpawnProjectile(state, f, "blaster", {
                              damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
                              vx: f.facing * (spec.projSpeed ?? 1150), radius: spec.radius,
                              // S-SH6: ブラスターのシールド削りは -4 (0306 レポートの値。Shield
                              // damage 表の直接確認は Wolf の -4 のみのため、要再確認)。
                              life: 2.5, gravity: 0, flinchless: true, staleKind: "neutralB", shieldBonus: -4,
                          });
                          if ((atk.blasterShots ?? 0) >= 3)
                              atk.spawned = true;
                      }
                  }
                  else if (spec.projectile) {
                      if (spec.behavior === "bomb" && f.charId === "link" && atk.bombDetonate) {
                          // リモートボムの手動起爆 (C-L2。本家: もう一度下Bで起爆。爆発 F12-13)。
                          // 爆弾がある間は新しい爆弾は出さない (1個制限)。
                          if (!atk.spawned && frame >= 12) {
                              atk.spawned = true;
                              const liveBomb = state.projectiles.find((p) => p.kind === "bomb" && p.owner === f.id && p.life > 0);
                              if (liveBomb) {
                                  fighterExplodeBomb(state, liveBomb);
                                  liveBomb.life = 0;
                              }
                          }
                      }
                      else if (spec.behavior === "arrow") {
                          // 弓矢 (C-L3。本家): ため量でダメージ 4〜12%・速度 950〜3500px/s。
                          // 矢の寿命 46F・判定半径 8px (def)・ヒットラグ 0.8倍。
                          atk.spawned = true;
                          const c = atk.charge ?? 0;
                          fighterSpawnProjectile(state, f, "arrow", {
                              damage: Math.floor(4 + 8 * c), baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
                              vx: f.facing * (950 + 2550 * c), radius: spec.radius, life: 46 / 60, gravity: spec.projGravity ?? 60,
                              staleKind: "neutralB", hitlagMult: 0.8,
                          });
                      }
                      else {
                          atk.spawned = true;
                          if (spec.behavior === "chargeShot") {
                              // チャージショット (NEW_CHARS N10): ため量でダメージ・速度・
                              // 大きさ・ふっとびが線形に変わる (5%→28%、700→1000px/s)。
                              // 速度・大きさ・ふっとびは仕様書に数値がなく近似値（未確認）。
                              const c = f.samusCharge;
                              fighterSpawnProjectile(state, f, "chargeShot", {
                                  damage: 5 + 23 * c, baseKb: 200 + 200 * c, growthKb: 2.0 + 1.5 * c, lift: 120,
                                  vx: f.facing * (700 + 300 * c), radius: 16 + 14 * c,
                                  // S-SH6: チャージショットのシールド削りはため量で変わる (本家 Shield
                                  // damage 表: 未ため -2.5、フルため -7)。
                                  life: 2.5, gravity: 0, staleKind: "neutralB", shieldBonus: c >= 1 ? -7 : -2.5,
                              });
                              f.samusCharge = 0;
                              f.samusCharging = false;
                          }
                          else if (spec.behavior === "homingMissile" && atk.superMissile) {
                              // スーパーミサイル (NEW_CHARS N8): 直線で速い (900px/s)。12%、
                              // シールド削り 5 (SmashWiki「Shield damage」の Ultimate 表: Missile (Super) 5。
                              // 旧 15 は近似値（未確認）だった)。弾寿命は未確認のため汎用の 2.5 秒。
                              fighterSpawnProjectile(state, f, "superMissile", {
                                  damage: 12, baseKb: 300, growthKb: 3.2, lift: 120,
                                  vx: f.facing * 900, radius: 18, life: 2.5, gravity: 0,
                                  shieldBonus: 5, staleKind: "sideB",
                              });
                          }
                          else if (spec.behavior === "homingMissile") {
                              // ホーミングミサイル (NEW_CHARS N8): 8%、速度 520、85F まで操舵する。
                              // シールド削り 1 (SmashWiki「Shield damage」の Ultimate 表: Missile (homing) 1)。
                              fighterSpawnProjectile(state, f, "homingMissile", {
                                  damage: 8, baseKb: 280, growthKb: 3.0, lift: 120,
                                  vx: f.facing * 520, radius: 14, life: 2.5, gravity: 0,
                                  homeT: 85 / 60, shieldBonus: 1, staleKind: "sideB",
                              });
                          }
                          else if (spec.behavior === "samusBomb") {
                              // ボム (NEW_CHARS N12): 83F で自動爆発。接触 4% は爆発 5% に折り込む。
                              // モーフボール状態 (47F) は UI が描画に使う。
                              fighterSpawnProjectile(state, f, "bomb", {
                                  damage: 5, baseKb: 220, growthKb: 2.0, lift: 120,
                                  vx: 0, vy: 0, radius: 18, life: 2.0, gravity: 900,
                                  // S-SH6: ボムのシールド削りは +6 (本家 Shield damage 表)。
                                  fuse: 83 / 60, staleKind: "downB", shieldBonus: 6,
                              });
                              f.samusBallT = 47 / 60;
                          }
                          else if (spec.behavior === "eggThrow") {
                              // タマゴ投げ (NEW_CHARS N6): 角度は上 90° / 下 18° / それ以外 58°。
                              // 速度 700px/s、重力 900、寿命 46F は近似値（未確認）。
                              const angle = input.up ? 90 : input.down ? 18 : 58;
                              const rad = (angle * Math.PI) / 180;
                              fighterSpawnProjectile(state, f, "egg", {
                                  damage: 6, baseKb: 260, growthKb: 2.8, lift: 160,
                                  vx: f.facing * Math.cos(rad) * 700,
                                  vy: -Math.sin(rad) * 700,
                                  // S-SH6: タマゴ投げのシールド削りは -3 (本家 Shield damage 表)。
                                  radius: 22, life: 46 / 60, gravity: 900, staleKind: "upB", shieldBonus: -3,
                              });
                          }
                          else {
                              fighterSpawnProjectile(state, f, spec.projectile, {
                                  // ブーメラン (C-L1。本家): スマッシュ投げは 1.2倍 (8%→9.6%)。
                                  damage: spec.projectile === "boomerang" && atk.smashThrow ? spec.damage * 1.2 : spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
                                  vx: f.facing * (spec.projSpeed ?? 500),
                                  // ブーメラン (C-L1。本家): 上/下入力で角度を変える (±240px/s)。
                                  vy: spec.projectile === "bomb" ? -260 : spec.projectile === "boomerang" ? (input.up ? -240 : input.down ? 240 : 0) : 0,
                                  radius: spec.radius,
                                  // ファイアボールの寿命は 71F (C-MA2。本家: 技開始から 88F、発生 F17 から約 71F 後)。
                                  // ブーメラン (C-L1。本家): 総飛行はチルト 124F・スマッシュ投げ 165F
                                  // (発生 F27 から戻り終了 F151/F192 まで)。
                                  // リモートボム (C-L2。本家): 30秒残る。
                                  life: spec.projectile === "fireball" ? 71 / 60 : spec.projectile === "boomerang" ? (atk.smashThrow ? 165 / 60 : 124 / 60) : spec.projectile === "crown" ? 2.2 : spec.projectile === "bomb" ? 30 : spec.projectile === "cannonball" ? 2.0 : 2.5,
                                  gravity: spec.projGravity ?? 0,
                                  // リモートボム (C-L2。本家): 自動爆発は 30秒後。爆風半径 約82px。
                                  // 持ち主にも当たる (hitsOwner)。
                                  fuse: spec.projectile === "bomb" ? 30 : undefined,
                                  blastRadius: spec.projectile === "bomb" ? 82 : undefined,
                                  smashThrow: spec.projectile === "boomerang" ? !!atk.smashThrow : undefined,
                                  hitsOwner: spec.projectile === "bomb" ? true : undefined,
                                  electric: spec.projectile === "thunderJolt",
                                  // ヒット火花の属性 (V-SP1): ファイアボールは炎、でんきショックは電気。
                                  effect: spec.effect ?? (spec.electric || spec.projectile === "thunderJolt" ? "electric" : undefined),
                                  crownOwner: spec.projectile === "crown" ? f.id : undefined,
                                  // 王冠は直接飛び道具 (C-KR1c。本家: Direct。パリィ時は防御側 +8F)。
                                  direct: spec.projectile === "crown" ? true : undefined,
                                  staleKind: atk.kind,
                                  // ファイアボールのヒットラグ倍率 0.6 (C-MA2。Dragdown)。
                                  hitlagMult: spec.behavior === "fireball" ? 0.6 : undefined,
                                  // 吹っ飛び角度・シールドストゥン倍率 (196Z3 5-2・2-2。砲弾 60° など)。
                                  angleDeg: spec.angleDeg,
                                  shieldstunMult: spec.shieldstunMult,
                                  // S-SH6: 技別シールド削り (SpecialDef.shieldBonus。ファイアボール -2.5、
                                  // ブーメラン -4、王冠投げ -4.5、サンダージョルト -2.5 などはキャラ定義側)。
                                  shieldBonus: spec.shieldBonus,
                              });
                              // 王冠を投げた: 頭からなくなる (本家と同じ)。戻ってくる・拾う・
                              // 12 秒で頭に戻るのは王冠ロジック (fighterUpdateProjectiles / fighterUpdateCrownItems) が扱う。
                              if (spec.projectile === "crown" && f.charId === "krool")
                                  f.crown = "away";
                          }
                      }
                      // ハンドスラップは窓別ヒットのため専用ブロック (上の stone 付近) で扱う。
                      // ここ (単発の spawned チェーン) からは外した (196M。二重発火防止)。
                  }
              }
              // ブランダーバスの吸引 (F30-50 の B 入力。196Z3 2-1)。
              // 砲弾を発射した後、F30-50 に B を押すと吸引に入る (発射した砲弾を
              // 吸い戻して撃ち返す・相手を吸い込む)。B を押していなければ入らない。
              if (beh === "cannonball" && f.charId === "krool" && atk.spawned && !atk.vacuum && frame >= 30 && frame <= 50 && input.special) {
                  atk.vacuum = true;
                  atk.vacuumT = 0;
                  atk.totalOverride = atk.t + 120 / 60;
              }
              // ブランダーバスの吸引の進行 (196Z3 2-1。本家: B 押し続けで吸引。
              // 風で相手・飛び道具を引き寄せ、掴み箱で飲み込み、3 方向に吐き出す。
              // カービィ inhale の基盤 (swallowed / swallowing) を流用する)。
              if (beh === "cannonball" && f.charId === "krool" && atk.vacuum) {
                  atk.vacuumT = (atk.vacuumT ?? 0) + FIGHTER_STEP;
                  // 銃口: 体中心から前方 60px・高さ 42% (砲弾の発生位置と同じ高さ)。
                  const muzzle = { x: f.x + f.w / 2 + f.facing * 60, y: f.y + f.h * 0.42 };
                  // 風箱: 前方約 200px・上下 80px の相手を銃口へ引き寄せる (~150px/s)。
                  // 位置の引き寄せはステージの風と同じ方法 (x へ直接加算)。
                  for (const o of state.fighters) {
                      if (o === f || o.respawn > 0 || o.stocks <= 0 || o.invuln > 0 || o.ledge || o.grabbedBy != null || o.buried > 0 || o.crumple > 0)
                          continue;
                      const relX = (o.x + o.w / 2) - muzzle.x;
                      const relY = (o.y + o.h / 2) - muzzle.y;
                      if (Math.abs(relX) < 200 && Math.abs(relY) < 80 && (Math.sign(relX) === f.facing || Math.abs(relX) < 40)) {
                          o.x -= Math.sign(relX) * 150 * FIGHTER_STEP;
                          // 掴み箱: 銃口の近く (|relX|<50・|relY|<60) で飲み込む (1 人まで)。
                          if (Math.abs(relX) < 50 && Math.abs(relY) < 60 && o.swallowed == null && f.swallowing == null) {
                              o.swallowed = { by: f.id, t: 1.6 };
                              f.swallowing = o.id;
                              atk.vacuumSwallowT = 0;
                          }
                      }
                  }
                  // 飛び道具の吸引: 自分の砲弾は引き戻して 17% で撃ち返し、敵の弾は吸収して消す。
                  let absorbedOwnCannonball = false;
                  for (const p of state.projectiles) {
                      if (p.life <= 0)
                          continue;
                      const relX = p.x - muzzle.x;
                      const relY = p.y - muzzle.y;
                      // 遠くまで逃げた撃ち返し弾は再吸収可にする (reshoot を外す)。
                      if (Math.abs(relX) > 250 && p.reshoot)
                          p.reshoot = false;
                      // 撃ち返したばかりの砲弾は吸わない (再吸収ループ防止)。
                      if (p.reshoot)
                          continue;
                      if (Math.abs(relX) < 200 && Math.abs(relY) < 80 && (Math.sign(relX) === f.facing || Math.abs(relX) < 40)) {
                          if (p.kind === "cannonball" && p.owner === f.id) {
                              // 自分の砲弾は引き戻す。速度を銃口向きに上書きする (700px/s の
                              // 飛翔を 300px/s の引き寄せでは逆転できないため)。
                              p.vx = -f.facing * 500;
                              p.vy = 0;
                              p.gravity = 0;
                              if (Math.abs(relX) < 30 && Math.abs(relY) < 30) {
                                  p.life = 0;
                                  absorbedOwnCannonball = true;
                              }
                          }
                          else {
                              // 敵の飛び道具は銃口へ引き寄せ、届いたら消す。
                              p.x -= Math.sign(relX) * 300 * FIGHTER_STEP;
                              p.y -= Math.sign(relY) * 300 * FIGHTER_STEP;
                              if (Math.abs(muzzle.x - p.x) < 30 && Math.abs(muzzle.y - p.y) < 30)
                                  p.life = 0;
                          }
                      }
                  }
                  // 吸収した自分の砲弾は 17% で撃ち返す (BKB55/KBG87 → 377/6.24、角度 60°)。
                  // 死んだ砲弾は配列から抜いてから撃つ (fighterSpawnProjectile のキャップは
                  // life を見ないため、同ティックに撃つと 1 発制限に引っかかる)。
                  if (absorbedOwnCannonball) {
                      state.projectiles = state.projectiles.filter((p) => p.life > 0 || p.kind !== "cannonball" || p.owner !== f.id);
                      fighterSpawnProjectile(state, f, "cannonball", {
                          damage: 17, baseKb: 377, growthKb: 6.24, lift: 120,
                          vx: f.facing * 700, radius: 26, life: 2.0, gravity: 0,
                          angleDeg: 60, staleKind: "neutralB", reshoot: true,
                      });
                  }
                  // 飲み込み後の吐き出し: 飲んでから 21F で入力方向に吐き出す (12%)。
                  // 前: 42° BKB75/KBG69 → 467/3.65、上: 89° BKB90/KBG38 → 517/2.01、
                  // 後ろ: 42° BKB75/KBG48 → 447/2.54 (比率法換算)。
                  if (f.swallowing != null && atk.vacuumSwallowT != null) {
                      atk.vacuumSwallowT += FIGHTER_STEP;
                      if (atk.vacuumSwallowT >= 21 / 60) {
                          const v = state.fighters.find((o) => o.id === f.swallowing);
                          if (v && v.swallowed != null) {
                              const hDir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
                              const isBack = hDir === -f.facing;
                              const isUp = input.up;
                              const spitAngle = isUp ? 89 : 42;
                              const spitBase = isUp ? 517 : isBack ? 447 : 467;
                              const spitGrowth = isUp ? 2.01 : isBack ? 2.54 : 3.65;
                              const spitDir = (isBack ? -f.facing : f.facing);
                              v.swallowed = null;
                              f.swallowing = null;
                              atk.vacuumSwallowT = undefined;
                              fighterApplyHit(state, f, v, {
                                  damage: 12, baseKb: spitBase, growthKb: spitGrowth, lift: 0,
                                  dir: spitDir, x: muzzle.x, y: muzzle.y, heavy: false,
                                  staleKind: "neutralB", angleDeg: spitAngle,
                              });
                              // 吐き出したら吸引も攻撃も終わる。
                              atk.vacuum = false;
                              atk.totalOverride = atk.t;
                          }
                          else {
                              f.swallowing = null;
                              atk.vacuumSwallowT = undefined;
                          }
                      }
                  }
                  // 終了条件: B を離したか、最大 120F。飲み込み中は吐き出しまで続ける
                  // (最大で飲んでから 21F 延びる)。時間切れで飲み込み中の相手がいたら
                  // 吐き出さずに放す (ダメージなし・上に軽く弾く)。
                  const hasSwallowed = f.swallowing != null && atk.vacuumSwallowT != null;
                  if ((!input.special && !hasSwallowed) || ((atk.vacuumT ?? 0) >= 120 / 60 && !hasSwallowed)) {
                      if (f.swallowing != null) {
                          const v = state.fighters.find((o) => o.id === f.swallowing);
                          if (v) {
                              v.swallowed = null;
                              v.vx = f.facing * 300;
                              v.vy = -240;
                              v.hitstun = 0.3;
                          }
                          f.swallowing = null;
                          atk.vacuumSwallowT = undefined;
                      }
                      atk.vacuum = false;
                      atk.totalOverride = atk.t;
                  }
              }
              // ---- スティーブの必殺ワザ (本家 §1-§4) ----
              // トロッコ (横必殺): 発生が明けたらトロッコを出して乗る (本家 §1)。
              if (beh === "minecart" && !atk.spawned && !atk.fail && atk.t >= d.startup) {
                  atk.spawned = true;
                  fighterSpawnSteveCart(state, f);
              }
              // TNT の空中ストール (196M。SmashWiki: "using TNT while airborne will stall
              // Steve in the air momentarily")。設置 (F18) まで落下を止める。
              if (beh === "tnt" && !atk.grounded && !atk.fail && frame < d.startupF) {
                  f.vy = 0;
              }
              // TNT (下必殺): 発生が明けたら設置する (本家 §3)。
              if (beh === "tnt" && !atk.spawned && !atk.fail && atk.t >= d.startup) {
                  atk.spawned = true;
                  fighterPlaceSteveTnt(state, f);
              }
              // 作業台召喚 (シールド＋必殺): 発生 7F で新しい作業台を出す (本家 §4)。
              if (beh === "summonBench" && !atk.spawned && atk.t >= d.startup) {
                  atk.spawned = true;
                  fighterSummonSteveBench(state, f);
              }
              // 通常必殺 (採掘・クラフト・ブロック): モードを決める (本家 §4)。
              // 空中 = ブロック、作業台の近く = クラフト、それ以外 = 採掘。
              if (beh === "mine" && atk.steveMode == null) {
                  if (!f.grounded) {
                      atk.steveMode = "block";
                      atk.mineDur = 15 / 60;
                  }
                  else if (fighterSteveNearBench(state, f)) {
                      atk.steveMode = "craft";
                      atk.mineDur = 45 / 60;
                  }
                  else {
                      atk.steveMode = "mine";
                      const terrain = fighterSteveMineTerrain(state.stageId);
                      const baseF = STEVE_MINE_TIME[terrain];
                      const mult = f.steveTool.tier === "fist" ? 2.0 : STEVE_TOOL_MINE_MULT[fighterSteveTierIdx(f.steveTool.tier)];
                      atk.mineDur = (baseF * mult) / 60;
                      atk.mineMat = fighterSteveMineNext(f, state.stageId);
                      atk.mineTool = fighterSteveMineTool(terrain, state.stageId);
                      // 掘り終わり後の硬直 (138 / STEVE_BENCH (b)-11): 素材取得は mineDur
                      // だが総時間は本家 UFD 通り 45F (ダイヤ 56F)。素手×鉄 (48F) のように
                      // mineDur の方が長い場合は mineDur が総時間になる。
                      atk.mineTotal = Math.max((atk.mineMat === "diamond" ? 56 : 45) / 60, atk.mineDur);
                  }
              }
              if (beh === "mine" && atk.steveMode === "mine") {
                  // 採掘中はジャンプでだけ中断できる (本家 §4: 歩きながら掘り続け、ジャンプ
                  // だけがキャンセル)。移動入力では中断しない (neutralB の moveScale 0.35
                  // で歩きながら掘る。STEVE_BENCH (b)-5)。
                  if (input.jump && !f.prevJump) {
                      f.attack = null;
                      f.attackCooldown = 0.03;
                  }
                  else if (!atk.spawned && atk.t >= (atk.mineDur ?? 0)) {
                      atk.spawned = true;
                      // 採掘の完了: 前に作業台があれば、ツルハシで掘って壊す (STEVE_HUD A-3)。
                      // 作業台に 10 ダメージ。壊れたら木 1 を返す (マイクラでは掘ると回収できる)。
                      // 作業台が前にない場合は自分のブロックか地形から素材を得る。
                      let minedBench = false;
                      const bench = state.steveBench;
                      if (bench) {
                          const r = fighterSteveBenchRect(bench);
                          const zx0 = f.facing > 0 ? f.x + f.w : f.x - STEVE_BENCH_MINE_REACH;
                          const zx1 = f.facing > 0 ? f.x + f.w + STEVE_BENCH_MINE_REACH : f.x;
                          if (r.x + r.w > zx0 && r.x < zx1 && r.y + r.h > f.y - 10 && r.y < f.y + f.h + 10) {
                              minedBench = true;
                              bench.hp -= STEVE_BENCH_MINE_DMG;
                              bench.hitCd = 0.3;
                              if (bench.hp <= 0) {
                                  state.steveBench = null;
                                  state.steveBenchRespawn = { owner: bench.owner ?? 0, t: 4 };
                                  f.steveMats.wood = Math.min(100, f.steveMats.wood + 1);
                                  fighterPushSteveMinePop(state, "wood");
                              }
                          }
                      }
                      if (!minedBench) {
                          // 自分のブロックの上で掘るとブロックが壊れて素材は得られない
                          // (本家 §4 / STEVE_BENCH (b)-10)。
                          const ownBlock = state.steveBlocks.find((b) => f.grounded && Math.abs(f.y + f.h - b.y) < 3 && f.x + f.w > b.x && f.x < b.x + b.w);
                          if (ownBlock) {
                              ownBlock.hp = 0;
                          }
                          else {
                              fighterSteveGrantMine(state, f, atk.mineMat);
                          }
                      }
                      // NB 長押しで掘り続ける (138 / STEVE_BENCH (d)): B を押したままなら
                      // 間を置かずに次の採掘を開始する (次の素材・所要時間を決め直す)。
                      // 離していたらこのまま mineTotal (45F) まで硬直して技が終わる。
                      // 空中に落ちていたらループしない (空中で掘り続けるのを防ぐ)。
                      if (input.special && f.grounded) {
                          atk.t = 0;
                          atk.spawned = false;
                          const terrain = fighterSteveMineTerrain(state.stageId);
                          const baseF = STEVE_MINE_TIME[terrain];
                          const mult = f.steveTool.tier === "fist" ? 2.0 : STEVE_TOOL_MINE_MULT[fighterSteveTierIdx(f.steveTool.tier)];
                          atk.mineDur = (baseF * mult) / 60;
                          atk.mineMat = fighterSteveMineNext(f, state.stageId);
                          atk.mineTool = fighterSteveMineTool(terrain, state.stageId);
                          atk.mineTotal = Math.max((atk.mineMat === "diamond" ? 56 : 45) / 60, atk.mineDur);
                      }
                  }
              }
              if (beh === "mine" && atk.steveMode === "craft") {
                  // クラフト中はジャンプ・シールド・回避・攻撃でキャンセルできる (本家 §4)。
                  // キャンセルしても素材は失われない。
                  // 注意: 開始した必殺ボタン自身のエッジではキャンセルしない (開始と同ティックで
                  // 消えてしまうため)。6F 以降の必殺ボタンでキャンセルできる。
                  // 必殺バッファ (P1) で拾う。
                  const mineSpecialCancel = f.specialBuffer > 0 && atk.t >= 6 / 60;
                  if ((input.jump && !f.prevJump) || (input.shield && !f.prevShield) || (input.attack && !f.prevAttack) || mineSpecialCancel) {
                      if (mineSpecialCancel) {
                          f.specialBuffer = 0;
                          f.holdUsedSpecial = true;
                      }
                      f.attack = null;
                      f.attackCooldown = 0.03;
                  }
                  else if (!atk.spawned && atk.t >= (atk.mineDur ?? 0)) {
                      atk.spawned = true;
                      fighterSteveCraft(state, f);
                  }
              }
              if (beh === "mine" && atk.steveMode === "block") {
                  // ブロック設置: 発生 4F で真下に置く (本家 §4)。
                  if (!atk.spawned && atk.t >= 4 / 60) {
                      atk.spawned = true;
                      fighterPlaceSteveBlock(state, f);
                  }
              }
              // 金床 (空下): 最速で F25 から金床を飛び降りられる (本家 §5)。
              if (f.charId === "steve" && atk.kind === "dair" && !atk.fail && atk.t >= 25 / 60 && input.jump && !f.prevJump) {
                  f.attack = null;
                  f.jumpBuffer = 0.15;
                  f.jumpFromTap = false;
                  f.attackCooldown = 0.03;
              }
              // すいこみ: 前方の相手を吸い込む
              if (beh === "inhale" && inActive && f.swallowing == null) {
                  const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge && o.grabbedBy == null && o.swallowed == null && o.buried <= 0);
                  if (victim) {
                      const dx = victim.x + victim.w / 2 - (f.x + f.w / 2);
                      const dy = victim.y - f.y;
                      if (Math.abs(dx) < 90 && Math.abs(dy) < 60 && Math.sign(dx) === f.facing) {
                          victim.swallowed = { by: f.id, t: 1.6 };
                          f.swallowing = victim.id;
                          victim.attack = null;
                          victim.smashCharge = null;
                      }
                  }
              }
              // ストーン着地: 衝撃波 (地上で使った場合)。クッパボム地上版は着地時に
              // 衝撃波 (C-B3。本家)。F0 での即発火は誤りだったため、クッパはここで
              // 発火しない (上昇・落下を経て着地したときに発火する)。
              // カービィの地上版ストーンは着地ヒット F11 (UFD) のため、F11 未満では発火しない。
              // 空中版は着地した時点で F11 を過ぎているため影響なし。
              if (beh === "stone" && f.grounded && !atk.spawned && f.charId !== "bowser" && (f.charId !== "kirby" || atk.t * 60 >= 11)) {
                  atk.spawned = true;
                  fighterFireStoneShockwave(state, f, d, atk.kind);
              }
              // 多段ヒット (上昇系・トルネード): 0.09 秒ごとに小ダメージ
              // ファイアブレス (C-B15。本家): 炎は 7F ごとに 1.8%。旧 0.09秒 (5.4F)・
              // 3% は本家の約半分の間隔で 2倍近いダメージだった。劣化で最大半分になる。
              if (isMulti && inActive) {
                  const last = atk.lastHitAt ?? -1;
                  const tickInterval = beh === "tornado" && f.charId === "bowser" ? 7 / 60 : 0.09;
                  if (atk.t - last >= tickInterval) {
                      const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0);
                      if (victim && victim.invuln <= 0 && !victim.ledge) {
                          const center = fighterHitboxCenter(f, d);
                          // ファイアブレスの角度 (本家 §14-10: 上 50° / 下 40°)。スティック上下で
                          // 炎の向きとふっとばし角度が変わる。トルネード以外の多段ヒットには影響しない。
                          const tiltUp = beh === "tornado" && input.up;
                          const tiltDown = beh === "tornado" && input.down;
                          const hx = tiltUp ? center.x + f.facing * d.reach * 0.36 : tiltDown ? center.x + f.facing * d.reach * 0.42 : center.x;
                          const hy = tiltUp ? center.y - d.reach * 0.77 : tiltDown ? center.y + d.reach * 0.64 : center.y;
                          if (fighterCircleHitsBox(hx, hy, d.radius, victim)) {
                              atk.lastHitAt = atk.t;
                              fighterApplyHit(state, f, victim, {
                                  // 天上天下 (カズヤ) の多段は 5% ずつ (本家と同じく他の上Bより重い)。
                                  // ファイアブレス (C-B15。本家): 7F ごとに 1.8%。劣化 (breathHeat) で
                                  // 最大半分になる (劣化後のダメージは報告書に無いため 0.5倍で近似)。
                                  damage: beh === "devilWings" ? 5 : beh === "tornado" && f.charId === "bowser" ? 1.8 * (1 - 0.5 * (f.breathHeat ?? 0)) : 3, baseKb: 120, growthKb: 1.2,
                                  lift: tiltUp ? 140 : tiltDown ? 0 : 60,
                                  dir: f.facing, x: hx, y: hy, heavy: false, noInterrupt: true,
                                  vyMult: tiltUp ? 1.8 : tiltDown ? 0.5 : 1,
                                  shieldstunMult: d.shieldstunMult,
                                  // S-SH6: 技別シールド削り (多段チックも技全体の値。カズヤの
                                  // 天上天下・スピニングデーモンなど)。
                                  shieldBonus: d.shieldBonus ?? 0,
                                  // 上昇系の多段ヒットは相手を運ぶ (本家 B-1)。トルネード等は従来通り。
                                  // 地上版スピンはその場で回転するため運ばない。
                                  carry: rising,
                                  // クッパのファイアブレスは本家では間接飛び道具 (S-RF3)。
                                  // 飛び道具化は未実施のため、最低限パリィ (-1F) とカウンター不発を
                                  // 本家通りにする。反射・吸収は飛び道具実体がないため未対応 (残課題)。
                                  fromProjectile: beh === "tornado" && f.charId === "bowser",
                              });
                          }
                      }
                  }
              }
              // 多段ヒットの〆 (判定終了時に本ダメージ)。ファイアブレスには〆の一撃が
              // ない (C-B15。本家: 炎はチックだけで終わる)。
              if (isMulti && !atk.hits && atk.t >= d.startup + d.active && atk.t < d.startup + d.active + 0.12 && !(beh === "tornado" && f.charId === "bowser")) {
                  const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0);
                  if (victim && victim.invuln <= 0 && !victim.ledge) {
                      const center = fighterHitboxCenter(f, d);
                      // ファイアブレスの角度 (〆の一撃にも同じ傾きを適用する)。
                      const tiltUp = beh === "tornado" && input.up;
                      const tiltDown = beh === "tornado" && input.down;
                      const hx = tiltUp ? center.x + f.facing * d.reach * 0.36 : tiltDown ? center.x + f.facing * d.reach * 0.42 : center.x;
                      const hy = tiltUp ? center.y - d.reach * 0.77 : tiltDown ? center.y + d.reach * 0.64 : center.y;
                      if (fighterCircleHitsBox(hx, hy, d.radius, victim)) {
                          atk.hits = true;
                          const vInput = inputs[victim.id - 1] ?? FIGHTER_EMPTY_INPUT;
                          // デビルウィングスのフィニッシャー減衰 (K-NEW-13。本家: 〆のダメージは
                          // 発火フレームで変わる。F30-31 18%・F32-33 16%・F34 13%・F35-36 10%・
                          // F37 7%。フレームの区切りは UFD の窓表からの近似。F30 は発生 12F +
                          // 判定 18F の直後)。
                          const finFrame = Math.floor(atk.t * 60);
                          const finDmg = beh === "devilWings" ? (finFrame <= 31 ? 18 : finFrame <= 33 ? 16 : finFrame === 34 ? 13 : finFrame <= 36 ? 10 : 7) : d.damage;
                          fighterApplyHit(state, f, victim, {
                              damage: finDmg, baseKb: d.baseKb, growthKb: d.growthKb,
                              lift: tiltUp ? 140 : tiltDown ? 0 : d.lift,
                              dir: f.facing, x: hx, y: hy, heavy: true,
                              crouch: victim.grounded && !!vInput.down,
                              hitlagMult: d.hitlagMult ?? 1,
                              vyMult: tiltUp ? 1.8 : tiltDown ? 0.5 : d.vyMult,
                              staleKind: atk.kind,
                              shieldstunMult: d.shieldstunMult,
                              // クッパのファイアブレスは本家では間接飛び道具 (S-RF3。〆の一撃も同じ)。
                              fromProjectile: beh === "tornado" && f.charId === "bowser",
                          });
                      }
                  }
              }
              // 多段ヒット (本家 §14-2): 技ごとに決まったフレームで小ダメージを刻む。
              // 各段は自分の窓 [startupF, startupF+activeF) の中で一度だけ当たる。
              // 最終段以外は noInterrupt (相手の攻撃を中断せず、判定に留める)。
              // 運び系 (上昇系) の小ダメージは相手を運ぶ (carry)。陳腐化は最終段だけ。
              if (multiHits && !atk.hits) {
                  const mhFrame = atk.t * 60;
                  const idx = atk.hitIdx ?? 0;
                  if (idx < multiHits.length) {
                      const h = multiHits[idx];
                      // 再押し条件 (C-L9): 再押しがなければ、窓に入った時点でその段を飛ばす
                      // (リンク前スマ 2段目)。multiPress は攻撃進行側で立てる (再押し回数)。
                      // pressStage 未指定 = 1 回の再押しで出る。
                      if (h.requiresPress && (atk.multiPress ?? 0) < (h.pressStage ?? 1) && mhFrame >= h.startupF) {
                          atk.hitIdx = idx + 1;
                      }
                      else if (mhFrame >= h.startupF + h.activeF) {
                          atk.hitIdx = idx + 1;
                      }
                      else if (mhFrame >= h.startupF) {
                          // 段ごとの判定方向 (138): h.hitDir があればそれを優先する (スティーブ
                          // 下スマの後ろ多段)。未指定時は技の hitDir。
                          const segDir = h.hitDir ?? d.hitDir;
                          const center = fighterHitboxCenter(f, segDir != null ? { ...d, hitDir: segDir } : d);
                          const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge);
                          if (victim && fighterCircleHitsBox(center.x, center.y, d.radius, victim)) {
                              const last = idx === multiHits.length - 1;
                              const vInput = inputs[victim.id - 1] ?? FIGHTER_EMPTY_INPUT;
                              // 部位別ダメージ (NEW_CHARS N1): 多段の各段もチップ・セミスパイクを
                              // 解決する (マルス上スマ 2 段目のチップ 17%・空N 2 段目のチップ 9.5%)。
                              const mhIsTip = h.tip != null && fighterIsTipDistance(f, victim, d);
                              // ため倍率 (C-L16。本家: ためスマッシュはダメージ 1.5 倍。ジャイアント
                              // パンチはダメージに織り込み済みのため掛けない。通常経路と同じ式)。
                              // 地上回転斬りのためは spinCharge→dmgScale 経路のため atk.charge は
                              // 立たず、二重計算にならない。
                              const mhChargeScale = beh === "chargePunch" ? 1 : 1 + 0.5 * (atk.charge ?? 0);
                              const mhTip = mhIsTip ? h.tip * mhChargeScale : h.damage * mhChargeScale * (atk.dmgScale ?? 1);
                              // チップ (C-M1): 多段のチップ段も baseKb/growthKb が上がる。
                              const mhMult = mhIsTip ? fighterTipperKbMult(f, atk.kind) : null;
                              fighterApplyHit(state, f, victim, {
                                  damage: mhTip,
                                  baseKb: mhMult ? (h.baseKb ?? d.baseKb) * mhMult.base : (h.baseKb ?? d.baseKb),
                                  growthKb: mhMult ? (h.growthKb ?? d.growthKb) * mhMult.growth : (h.growthKb ?? d.growthKb),
                                  lift: h.lift ?? d.lift,
                                  dir: (segDir === "back" ? -f.facing : f.facing),
                                  x: center.x, y: center.y, heavy: last,
                                  crouch: victim.grounded && !!vInput.down,
                                  // 段別ヒットラグ (C-L5: リンク空中回転斬り最終段 2.0 倍)。
                                  hitlagMult: h.hitlagMult ?? d.hitlagMult ?? 1,
                                  noAttackerHitlag: d.noAttackerHitlag ?? false,
                                  spike: h.spike ?? d.spike,
                                  // 段別吹っ飛び角度 (C-L9/C-L10/C-B16: リンク前スマ 2段目 48°・
                                  // 空下後半 60°・クッパ要塞〆 55°・空中回転斬り最終 361°)。
                                  angleDeg: h.angleDeg ?? d.angleDeg,
                                  electric: h.electric ?? d.electric,
                                  effect: d.effect ?? (d.electric ? "electric" : undefined),
                                  semiSpike: h.semiSpike ?? d.semiSpike,
                                  // 段別縦ふっとび倍率 (リンク上スマ 1-2 段目は vyMult 1)。
                                  vyMult: h.vyMult ?? d.vyMult,
                                  noInterrupt: !last,
                                  carry: h.carry ?? (isRise && !last),
                                  staleKind: last ? atk.kind : undefined,
                                  // 間接・非飛び道具 (S-PR2): スティーブ上スマ全段・マルス上スマすくいのみ。
                                  indirect: h.indirect,
                                  // 固定ふっとび (S-RF1): マリオ SJP 初段・多段、サムス・スクリューアタック各段。
                                  fixedKb: h.fixedKb,
                                  // 技別ヒットストゥン補正 (S-HM1): 段別があれば段別、なければ技全体の値。
                                  hitstunMod: h.hitstunMod ?? d.hitstunMod,
                                  // シールドストゥン倍率 m (196Z3 5-2): 段別があれば段別、なければ技全体の値。
                                  shieldstunMult: h.shieldstunMult ?? d.shieldstunMult,
                                  // S-SH6: 技別シールド削り (段別があれば段別、なければ技全体の値。
                                  // カズヤの下段突き 2 段目 +13、スピニングデーモン→レフトフック
                                  // 1 段目 +2・2 段目 +4 など)。
                                  shieldBonus: h.shieldBonus ?? d.shieldBonus ?? 0,
                              });
                              atk.hitIdx = idx + 1;
                              if (last)
                                  atk.hits = true;
                          }
                      }
                  }
              }
              // 通常の近接ヒット判定
              // 下スマッシュの後ろ判定は専用のフレーム (backFrame / backFrames) でのみ当たる (C-MA9)。
              // 前判定は active 窓内のみ。backFrame/backFrames が未指定のキャラは従来通り (active 窓内)。
              // backFrames があれば窓 [開始F, 終了F]、なければ backFrame の 1F (138)。
              const bf = Math.floor(atk.t * 60);
              const dsmashBackF = d.kind === "dsmash" && (d.backFrames != null
                  ? (bf >= d.backFrames[0] && bf <= d.backFrames[1])
                  : (d.backFrame != null && bf === d.backFrame));
              if (hasMelee && !atk.hits && (inActive || dsmashBackF)) {
                  const center = fighterHitboxCenter(f, d);
                  const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0);
                  // 下スマッシュは本家と同じく後方にも判定がある (前方円だけだと後ろの相手に空振りする)。
                  let hitCenter = center;
                  let hitBack = false;
                  let hit = inActive && !!victim && victim.invuln <= 0 && !victim.ledge && fighterCircleHitsBox(center.x, center.y, d.radius, victim);
                  if (!hit && dsmashBackF && victim && victim.invuln <= 0 && !victim.ledge) {
                      const back = { x: f.x + f.w / 2 - f.facing * d.reach, y: f.y + f.h - 6 };
                      if (fighterCircleHitsBox(back.x, back.y, d.radius, victim)) {
                          hit = true;
                          hitBack = true;
                          hitCenter = back;
                      }
                  }
                  // ジャイアントパンチの肘判定 (本家: フルチャージは拳 28% / 肘 18% (地上)、
                  // 拳 25% / 肘 15% (空中) の 2 種。P1)。拳の円に当たらなくても、腕 (肘)
                  // の円に当たれば肘のダメージでヒットする。両方重なる場合は拳が優先する。
                  // 肘の円は体中心から後方へ reach の 55% の位置、半径 30 (196Z3 §46D)。
                  // 旧「拳の円の中心から後方 55%」は体中心から前方 23.4px にしかならず、
                  // 196K の押し出しで体中心から 32px 以上離れた地上の被害者に幾何学的に
                  // 届かなかった (肘は体中心から後方 6.6px まで)。体中心の後方に置くことで
                  // 体中心から後方 58.6px まで届く。
                  let hitElbow = false;
                  if (!hit && beh === "chargePunch" && victim && victim.invuln <= 0 && !victim.ledge) {
                      const elbow = { x: (f.x + f.w / 2) - f.facing * d.reach * 0.55, y: center.y };
                      if (fighterCircleHitsBox(elbow.x, elbow.y, 30, victim)) {
                          hit = true;
                          hitElbow = true;
                          hitCenter = elbow;
                      }
                  }
                  if (hit && victim) {
                      // スマッシュのためは 1.5 倍までダメージが上がる (本家と同じ)。
                      // ジャイアントパンチは fighterAttackDefOf ですでにチャージ量がダメージに
                      // 織り込まれている (地上 10 + 18c / 空中 10 + 15c) ため、ここでは掛けない (二重計算になる)。
                      // 肘は拳の 18/28 (地上)・15/25 (空中) 倍のダメージ (本家の比率。
                      // 無ための肘は 6.4% / 6.0% 相当。ふっとびは拳と同じ近似)。
                      const elbowScale = hitElbow ? ((atk.grounded ?? f.grounded) ? 18 / 28 : 15 / 25) : 1;
                      const chargeScale = beh === "chargePunch" ? 1 : 1 + 0.5 * (atk.charge ?? 0);
                      // ショートホップ空中攻撃はダメージ 0.85 倍 (本家と同じ)
                      // 下スマッシュの後ろ判定は専用ダメージ (C-MA9: マリオは後ろ 12%)。
                      const baseDmg = hitBack ? (d.backDamage ?? d.damage) : d.damage;
                      let dmg = baseDmg * chargeScale * elbowScale * (atk.dmgScale ?? 1);
                      // 風神拳・電光風神拳の空中版は −0.5% (K-NEW-12。UFD: 地上 13.5/14.5%・
                      // 空中 13.0/14.0%)。地上版はそのまま。なお本エンジンでは両技とも地上の
                      // クロウチダッシュからのみ始動するため、空中版は現状到達しない (将来の
                      // 空中始動に備えた配線)。
                      if ((atk.kind === "wgf" || atk.kind === "ewgf") && !(atk.grounded ?? f.grounded))
                          dmg -= 0.5;
                      // kbScale: ためスマッシュは baseKb が 1.3 倍まで上がる (本家と同じ)。
                      // ジャイアントパンチは fighterAttackDefOf ですでにため量が baseKb/growthKb に
                      // 織り込まれているため、ここでは掛けない (二重計算になる。2026-11-18
                      // DK NB ラウンド: 旧はフルで 0% の KB が本家の 1.19 倍になっていた)。
                      const kbScale = beh === "chargePunch" ? 1 : 1 + 0.3 * (atk.charge ?? 0);
                      const vInput = inputs[victim.id - 1] ?? FIGHTER_EMPTY_INPUT;
                      const isCape = beh === "cape";
                      // 後ろ空中は後方へ吹っ飛ばす (前方向に吹っ飛ばす旧仕様は誤り)。
                      // 後方ヒット (下スマッシュの後ろ側・後ろ空中) は外側へ吹っ飛ばす。
                      const hitDirSign = (d.hitDir === "back" || hitBack ? -f.facing : f.facing);
                      // 部位別ダメージ (NEW_CHARS N1): 剣先・ニーのスイートスポット・時間減衰・
                      // メテオ窓・シールド削りを解決する。フレームは攻撃開始からの 60fps
                      // 換算で、多段ヒットの mhFrame と同じ +1 なしの数え方 (atk.t×60)。
                      // (旧: +1 付きで、ニーの F14 のスイートスポットが当たる最初の
                      //  tick で 15 になって窓を外していた。)
                      const zoneFrame = Math.floor(atk.t * 60);
                      // 後ろ判定のチップ (138): マルス下スマ後ろは先端 17%。backTip があれば
                      // 後ろ判定のときだけ tip を置き換えた def で解決する。
                      const zoneDef = hitBack && d.backTip != null ? { ...d, tip: d.backTip } : d;
                      const zone = fighterResolveZoneHit(f, victim, zoneDef, dmg, zoneFrame);
                      fighterApplyHit(state, f, victim, {
                          damage: zone.damage, baseKb: (zone.baseKb ?? d.baseKb) * kbScale, growthKb: zone.growthKb ?? d.growthKb, lift: d.lift,
                          dir: hitDirSign, x: hitCenter.x, y: hitCenter.y,
                          heavy: d.baseKb * kbScale > 420 || atk.kind === "special",
                          crouch: victim.grounded && !!vInput.down,
                          hitlagMult: d.hitlagMult ?? 1,
                          // デビルフィスト (S-M10): 攻撃側だけヒットラグを受けない。
                          noAttackerHitlag: d.noAttackerHitlag ?? false,
                          // ガード不能 (K-NEW-6: カズヤ弱10段目。fighterAttackDefOf から写した値)。
                          unblockable: d.unblockable ?? false,
                          // クルール下強 (地上) は埋め (本家。ヘッドバットと同じ埋め経路)。
                          bury: beh === "headbutt" || (f.charId === "krool" && atk.kind === "dtilt" && (atk.grounded ?? f.grounded)),
                          spike: zone.spike,
                          electric: zone.electric,
                          effect: zone.effect,
                          semiSpike: zone.semiSpike,
                          shieldBonus: zone.shieldBonus,
                          // EWGF (本家 §14-9): シールド中の相手を弾き出し (ダメージなし)、
                          // このヒットストップでは SDI できない。従来は HitOpts に定義だけ
                          // あって誰も渡していなかった (デッドコード) ため、ここで配線する。
                          forceShield: atk.kind === "ewgf",
                          noSdi: atk.kind === "ewgf",
                          vyMult: d.vyMult,
                          // 下スマッシュの後ろ判定は専用角度 (C-MA9: マリオは後ろ 30°)。
                          angleDeg: hitBack ? (d.backAngleDeg ?? zone.angleDeg) : zone.angleDeg,
                          // 間接・非飛び道具 (S-PR2b): スティーブ空下など。
                          indirect: d.indirect,
                          // 直接飛び道具としての近接ヒット (C-F1・S-DP1): フォックスイリュージョン
                          // の残像。パリィ時は攻撃側変化なし／防御側 +8F (fighterApplyHit の飛び道具分岐)。
                          // カウンターも飛び道具には反応しない (本家通り)。
                          fromProjectile: d.directProjectile ?? false,
                          directProjectile: d.directProjectile,
                          // 固定ふっとび (S-RF1): ケープ攻撃 80 など。
                          fixedKb: d.fixedKb,
                          // 技別ヒットストゥン補正 (S-HM1)。
                          hitstunMod: d.hitstunMod,
                          // シールドストゥン倍率 m (196Z3 5-2)。
                          shieldstunMult: d.shieldstunMult,
                          staleKind: atk.kind,
                      });
                      // シールドブレイカーの頭部 1.15 倍 (C-M11。本家: 頭部に当たると
                      // ダメージのみ 1.15 倍。吹っ飛び・シールド削りは増えない)。
                      // 吹っ飛び・シールド削りを変えないため、fighterApplyHit の後でダメージだけ加算する。
                      // カービィは免疫 (本家と同じ)。
                      if (f.charId === "marth" && beh === "shieldBreaker" && victim.charId !== "kirby" &&
                          hitCenter.y < victim.y + victim.h * 0.3) {
                          const extra = zone.damage * 0.15 * fighterV1DamageMult(state);
                          victim.damage = Math.min(999, victim.damage + extra);
                          f.dealt += extra;
                          victim.taken += extra;
                      }
                      // クルール下強の衝撃波 (本家: 地面を叩いて衝撃波が走る。斜めに当たった
                      // 相手の周り 150px 以内の地上の相手に 7%)。エンジンに地を這う波の
                      // 仕組みはないため、直接ヒット時に周囲へ一度だけ radial で近似する。
                      if (f.charId === "krool" && atk.kind === "dtilt" && (atk.grounded ?? f.grounded) && !atk.spawned) {
                          atk.spawned = true;
                          for (const o of state.fighters) {
                              if (o === f || o === victim || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || o.ledge || !o.grounded)
                                  continue;
                              const dx = o.x + o.w / 2 - (victim.x + victim.w / 2);
                              if (Math.abs(dx) < 150 && Math.abs(o.y - victim.y) < 90) {
                                  fighterApplyHit(state, f, o, {
                                      damage: 7, baseKb: 200, growthKb: 2.0, lift: 80,
                                      dir: dx >= 0 ? 1 : -1, x: victim.x + victim.w / 2, y: victim.y, heavy: false,
                                      staleKind: atk.kind,
                                  });
                              }
                          }
                      }
                      // スペシャルズーム (NEW_CHARS N11 / CAMERA §33): 「遅くて当てにくい強技」のヒット時に出る。
                      // ニーのヒットでは出ない (本家と同じ)。UI が読んで青フラッシュ + 火花 + ズーム + スローを出す。
                      // 除外: タイム制の残り 5 秒 (本家: ファイナルカウントダウン中は Special/Finish Zoom 無効)。
                      // スローはファルコンパンチだけエンジンで立て、魔王拳・ジャイアントパンチは UI 側 (slowmoRef) で出す。
                      // (エンジンの slowmoT は fix-check のヒットラグ計測 — 魔王拳 46〜54 tick — を凍結させるため)。
                      const noZoom = state.timeLimit > 0 && state.timeLimit - state.fightTime < 5;
                      if (!noZoom && beh === "falconPunch") {
                          state.specialZoom = { x: victim.x + victim.w / 2, y: victim.y + victim.h / 2, t: 0.35 };
                          state.slowmoT = Math.max(state.slowmoT, 0.35);
                      }
                      else if (!noZoom && beh === "hammer" && f.charId === "ganondorf") {
                          // 魔王拳 (ワーロックパンチ)。カービィのハンマー (同じ behavior) では出ない (本家通り)。
                          state.specialZoom = { x: victim.x + victim.w / 2, y: victim.y + victim.h / 2, t: 0.35 };
                      }
                      else if (!noZoom && beh === "chargePunch" && (atk.charge ?? 0) >= 0.99) {
                          // フルチャージのジャイアントパンチ (本家 Special Zoom 対象)。
                          state.specialZoom = { x: victim.x + victim.w / 2, y: victim.y + victim.h / 2, t: 0.35 };
                      }
                      else if (!noZoom && f.charId === "kazuya" && atk.kind === "fsmash" && fighterIsTipDistance(f, victim, zoneDef)) {
                          // カズヤ横スマの甘い部分 (K-NEW-16。本家 Special Zoom 対象。遠距離 26%)。
                          state.specialZoom = { x: victim.x + victim.w / 2, y: victim.y + victim.h / 2, t: 0.35 };
                      }
                      if (isCape)
                          victim.facing = (f.facing * -1);
                      atk.hits = true;
                  }
                  else {
                      // スティーブの設置物に当たる (本家: ブロック・TNT・トロッコ・作業台は攻撃で壊せる)。
                      // 設置物には 0.3 秒のヒット間隔があるため、1 振りで 1 回だけ当たる。
                      const chargeScale = beh === "chargePunch" ? 1 : 1 + 0.5 * (atk.charge ?? 0);
                      fighterDamageSteveEntity(state, f, hitCenter.x, hitCenter.y, d.radius, d.damage * chargeScale * (atk.dmgScale ?? 1));
                  }
              }
              // コマンドつかみ (本家 §14-4): 運んで着地で投げるワザ (フライングスラム・
              // ヘヴンズドア・レイジドライブ・空中フレイムチョーク) は、空中で技時間が
              // 来ても着地まで攻撃を終わらせない。着地 (justLanded) で投げる。
              // 3 秒経っても着地しなければフォールバックで投げる (場外対策)。
              const cgBehEnd = f.attack ? (f.attack.behavior ?? fighterBehaviorOf(f, f.attack.kind)) : null;
              const deferCgEnd = !!f.commandGrab && !!f.attack && !f.grounded && f.attack.t < 3.0 &&
                  (cgBehEnd === "flyingSlam" || cgBehEnd === "heavensDoor" || cgBehEnd === "falconDive" || f.attack.kind === "rageDrive" || (cgBehEnd === "flameChoke" && f.attack.cgAir));
              // 採掘・クラフト・ブロックの所要時間は技データではなく atk.mineDur /
              // atk.mineTotal で決まる (本家 §4)。採掘は素材取得が mineDur、総時間が
              // mineTotal (45F・ダイヤ 56F)。クラフト 45F・ブロック 15F は mineDur のまま。
              // 失敗モーション (スティーブのトロッコ・TNT・金床) は 15F (金床は 19F) で終わる。
              // 技の総フレームの上書き (NEW_CHARS): ラプターブーストのヒット時短縮・
              // タマゴ産みの成功 (62F) / 空振り (41F) は totalOverride で決まる。
              const atkTotal = atk.totalOverride != null ? atk.totalOverride : atk.mineTotal != null ? atk.mineTotal : atk.mineDur != null ? atk.mineDur : d.startup + d.active + d.recovery;
              const failEnd = !!atk.fail && atk.t >= (atk.kind === "dair" ? 19 / 60 : 15 / 60);
              if (f.attack && (f.attack.t >= atkTotal || failEnd) && !deferCgEnd) {
                  const wasFinalCutter = f.attack.behavior === "finalCutter";
                  // ダークダイブは技終了時 (頂点) で爆発して運んだ相手を吹っ飛ばす (本家と同じ)。
                  // 〆済み (掴み+17F で発火) なら二重発火しない。
                  if (f.attack.behavior === "darkDive" && !f.attack.ddFinisherDone)
                      fighterExplodeDarkDive(state, f);
                  // コマンドつかみ (本家 §14-4): 技終了時にまだ運んでいる相手がいたら投げる
                  // (着地で投げられなかった場合のフォールバック)。フライングスラム・
                  // ヘヴンズドア・レイジドライブ・フレイムチョークが対象。
                  const hadCg = !!f.commandGrab;
                  if (f.commandGrab) {
                      const cgBeh = f.attack.behavior ?? fighterBehaviorOf(f, f.attack.kind);
                      if (cgBeh === "flyingSlam" || cgBeh === "heavensDoor" || cgBeh === "falconDive" || cgBeh === "flameChoke" || f.attack.kind === "rageDrive") {
                          fighterExecuteCommandGrabThrow(state, f);
                      }
                      else {
                          fighterReleaseCommandGrab(state, f);
                      }
                  }
                  // レイジドライブ (本家 §14-9): 外した (掴めなかった) 場合は怒りの終了条件に
                  // 加算する (本家式: (外した回数×110) + (受けたダメージ×11.22) ≥ 650 で怒り終了)。
                  if (f.attack.kind === "rageDrive" && f.charId === "kazuya" && f.rage && !hadCg) {
                      f.rageMissed += 1;
                  }
                  // ラプターブーストの空振り (NEW_CHARS): 空中版で誰にも当たらなかったら
                  // 行動不能になる (本家と同じ)。地上版・ヒット時は行動不能にならない。
                  if (f.attack.behavior === "raptorBoost" && !f.attack.grounded && !f.attack.hits) {
                      f.helpless = true;
                  }
                  // リンク空中回転斬り (C-L5(e)): 上Bを使い切ったら行動不能になる
                  // (本家と同じ。ヒットしても外しても。地上版はならない)。
                  if (f.attack.behavior === "spinAttack" && f.charId === "link" && !f.attack.grounded) {
                      f.helpless = true;
                  }
                  // 上Bは空中で終わると行動不能になる (本家と同じ。着地・崖つかみで回復)。
                  // ヨッシーのタマゴ投げは使用後に行動不能にならない (upBUsed も消費しない)。
                  // スティーブのエリトラは滑空終了時に自由落下 (steveFreefall) になるため、
                  // ここでは設定しない。地上で始めて空中で終わった上Bも対象 (現在地で判定)。
                  if (f.attack.kind === "upB" && !f.grounded) {
                      const upBeh = f.attack.behavior ?? fighterBehaviorOf(f, f.attack.kind);
                      // デビルウィングスは使用後に行動不能にならない (K-NEW-7。本家)。
                      if (upBeh !== "eggThrow" && upBeh !== "elytra" && upBeh !== "devilWings") {
                          f.helpless = true;
                      }
                  }
                  // タマゴ転がし (NEW_CHARS N5): 攻撃が終わったら転がり状態も解除する。
                  if (f.attack.behavior === "eggRoll")
                      f.eggRoll = null;
                  // マルスの空後 (C-M15。本家: 使用後にマルスが振り向く)。
                  if (f.charId === "marth" && f.attack.kind === "bair")
                      f.facing = (f.facing * -1);
                  // 弱の連段をリセットする (C-MA11)。次の弱は 1 段目から。
                  f.jabStage = 0;
                  // 反転フラグをクリアする (196N: 次の使用に残らないように。開始時にも初期化する)。
                  f.punchReversed = false;
                  f.warlockReversed = false;
                  f.dgfReversed = false;
                  f.attack = null;
                  f.armor = null;
                  // 攻撃直後は 16F フットストゥールできない (本家 §8)。
                  f.footstoolLockout = 16 / 60;
                  f.attackCooldown = d.cooldown;
                  if (wasFinalCutter && f.grounded) {
                      f.cutterPending = false;
                      fighterSpawnProjectile(state, f, "wave", {
                          damage: 6, baseKb: 200, growthKb: 2.0, lift: 80,
                          vx: f.facing * 420, radius: 26, life: 1.4, gravity: 0,
                          staleKind: "upB",
                          // S-DP1: ファイナルカッターの波は本家では直接飛び道具 (パリィ時 +8F)。
                          direct: true,
                      });
                  }
              }
          }
          // ---- スティーブのエリトラ滑空の継続 (本家 §2) ----
          // 攻撃が終わった後も滑空は続く。シールド・必殺でキャンセルして自由落下する。
          // 攻撃・回避・つかみを出すとエリトラが外れて落下する (横移動は維持できる)。
          // 崖つかまりは可能 (がけ判定は物理の後で行う)。
          if (f.charId === "steve" && f.steveElytraT > 0 && !f.attack && !f.grounded && !f.ledge && f.hitstun <= 0) {
              f.steveElytraT = Math.max(0, f.steveElytraT - FIGHTER_STEP);
              const dir = f.steveElytraDir ?? { x: f.facing, y: 0 };
              // 滑空: 攻撃中の滑空と同じ (発射方向に進み、左右の操舵で曲がれる)。
              const glideSpd = dir.y === 0 ? 760 : 520;
              const steerX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
              const targetVx = steerX !== 0 ? steerX * glideSpd : dir.x * glideSpd;
              f.vx = fighterApproach(f.vx, targetVx, 2600 * FIGHTER_STEP);
              if (dir.y < 0) {
                  const elapsed = STEVE_ELYTRA_DURATION - f.steveElytraT;
                  f.vy = Math.min(300, -520 + 420 * elapsed);
              }
              else if (dir.y > 0) {
                  f.vy = 560;
              }
              else {
                  f.vy = 40 + (input.up ? -160 : input.down ? 200 : 0);
              }
              if (fighterWallSide(f, state) !== 0 || fighterSteveHitsCeiling(f, state)) {
                  f.steveElytraT = 0;
                  f.steveElytraDir = null;
                  f.steveFreefall = true;
              }
              else if ((input.shield && !f.prevShield) || f.specialBuffer > 0) {
                  // 必殺バッファ (P1) で拾う (必殺で滑空をやめる)。
                  if (f.specialBuffer > 0) {
                      f.specialBuffer = 0;
                      f.holdUsedSpecial = true;
                  }
                  f.steveElytraT = 0;
                  f.steveElytraDir = null;
                  f.steveFreefall = true;
              }
              else if ((input.attack && !f.prevAttack) || (input.grab && !f.prevGrab)) {
                  f.steveElytraT = 0;
                  f.steveElytraDir = null;
                  f.steveFreefall = true;
              }
              else if (f.steveElytraT <= 0) {
                  f.steveElytraDir = null;
                  f.steveFreefall = true;
              }
          }
          // ---- 物理 ----
          // 落下速度・急降下の上限はキャラ別 (本家と同じ)。方向空中回避は移動フェーズ
          // (最初の 24F) だけ勢いで進み、その後は重力がかかる (本家: 勢いを受けてすぐ
          // 落下し始める)。無方向回避は運動量を保ち、重力がそのままかかる。
          const airDodgeNow = f.dodge && f.dodge.kind === "air" ? f.dodge : null;
          const airDodgeDir = airDodgeNow != null && ((airDodgeNow.mvx ?? 0) !== 0 || (airDodgeNow.mvy ?? 0) !== 0);
          const airDodgeMove = airDodgeDir && airDodgeNow != null && airDodgeNow.t * 60 < AIR_DODGE_MOVE_F;
          if (airDodgeMove && airDodgeNow) {
              const moveK = Math.max(0, 1 - (airDodgeNow.t * 60) / AIR_DODGE_MOVE_F);
              // スリングショット (S-AD3。本家): 開始 3F は逆向きに小さく動く。
              if ((airDodgeNow.slingT ?? 0) > 0) {
                  f.vy = -(airDodgeNow.mvy ?? 0) * 0.25;
              }
              else {
                  f.vy = (airDodgeNow.mvy ?? 0) * moveK;
              }
          }
          else {
              const maxFall = FIGHTER_MAX_FALL * char.fallSpeed;
              const ffVy = maxFall * (char.fastFallMult ?? FIGHTER_FAST_FALL_MULT);
              if (f.jumpBoostT > 0 && !f.grounded && f.hitstun <= 0 && !f.ledge && !f.tumble &&
                  !(f.attack && f.attack.kind.endsWith("B")) && !f.helpless) {
                  // ジャンプ初速ブースト中 (S-M2): 一定速度で上昇し、重力はかけない。
                  // 必殺ワザ (B系) が始まったらブーストは終わり (上Bの上昇に譲る)。
                  // 空中攻撃中は上昇が続く (本家と同じ)。
                  f.vy = -f.jumpBoostVy;
                  f.jumpBoostT -= FIGHTER_STEP;
                  if (f.jumpBoostT <= 0) {
                      f.jumpBoostT = 0;
                      f.vy = -f.jumpBoostEndVy;
                  }
              }
              else if (f.jumpBoostT > 0) {
                  // ブースト中断 (着地・被弾・崖つかみ・必殺ワザ)。このティックは通常の重力をかける。
                  f.jumpBoostT = 0;
                  if (f.hitstun > 0 && f.tumble) {
                      // ヒットストゥン中の落下速度に上限 (CPU 復帰死の修正): 重力で無制限に
                      // 加速すると、上に吹っ飛ばされたファイターが頂点から 2800px/s まで落ち、
                      // ヒットストゥンが終わる前にブラストへ直行する。打ち出し速度 (launchVy)
                      // か通常の最大落下速度の大きい方で頭打ちにする。メテオは launchVy
                      // (下向きの打ち出し速度) が上限になるため、バウンド (launchVy>=800 で
                      // 判定) は保たれる。上昇中 (vy<0) は上限に触れない。
                      f.vy = Math.min(Math.max(maxFall, f.launchVy), f.vy + FIGHTER_GRAVITY * char.gravity * FIGHTER_STEP);
                  }
                  else {
                      f.vy = Math.min(f.fastFall ? ffVy : maxFall, f.vy + FIGHTER_GRAVITY * char.gravity * FIGHTER_STEP);
                      if (f.charId === "samus" && f.samusBallT > 0)
                          f.vy = Math.min(f.vy, 280);
                  }
              }
              else if (f.hitstun > 0 && f.tumble) {
                  // ヒットストゥン中 (DamageFly): 吹っ飛び速度は落下上限で頭打ちにしない。
                  // 本家は打ち出し速度をそのまま保つ (重力はかかる)。これがないとメテオの
                  // 高速落下が FIGHTER_MAX_FALL (525) で潰れて床バウンドが一切起きない。
                  // ヒットストゥンが終われば (DamageFall) 通常の落下上限に戻る。
                  // ただし無制限に加速はさせない (上のブースト中断側と同じ上限):
                  // 上に吹っ飛ばされた場合は launchVy が負のため maxFall が上限になり、
                  // 頂点からの落下は通常の落下速度に収まる。メテオ (launchVy>=800) は
                  // launchVy が上限のためバウンド判定は保たれる。
                  f.vy = Math.min(Math.max(maxFall, f.launchVy), f.vy + FIGHTER_GRAVITY * char.gravity * FIGHTER_STEP);
              }
              else {
                  f.vy = Math.min(f.fastFall ? ffVy : maxFall, f.vy + FIGHTER_GRAVITY * char.gravity * FIGHTER_STEP);
                  // サムスのボム (C-SA12。本家: 空中ボムでモーフボール化し落下が遅くなる)。
                  // モーフボール中 (samusBallT > 0) は落下速度を 280px/s に抑える (近似値)。
                  if (f.charId === "samus" && f.samusBallT > 0)
                      f.vy = Math.min(f.vy, 280);
              }
          }
          f.vx = Math.max(-FIGHTER_MAX_HORIZONTAL, Math.min(FIGHTER_MAX_HORIZONTAL, f.vx));
          // ケープの空中ストール (C-MA6。本家): 空中初回使用時、落下が短時間止まり
          // 少し前に進む (12F・前進 150px/s。持続時間は出典がないため近似)。
          if (f.capeStallT > 0 && !f.grounded) {
              f.capeStallT = Math.max(0, f.capeStallT - FIGHTER_STEP);
              f.vy = 0;
              f.vx = f.facing * 150;
          }
          // リフレクターの空中ストール (196M。本家: 空中で 1 回だけ落下が止まる。
          // ケープと同型だが前進はしない。持続 12F は近似値（未確認）)。
          if (f.reflectorStallT > 0 && !f.grounded) {
              f.reflectorStallT = Math.max(0, f.reflectorStallT - FIGHTER_STEP);
              f.vy = 0;
          }
          // バルーンふっとばし (本家 §9): 急減速の間は減速を boost² 倍にする。
          // 初速が boost 倍・減速が boost² 倍のため、飛ぶ距離はほぼ同じで時間だけ短い
          // (速く飛んで急に止まる)。横は空気抵抗、上昇は重力に上乗せする。
          // 通常の空気抵抗・重力も毎ティックかかるため、ここでは差分だけ足す。
          if (!f.grounded && f.balloonT > 0) {
              const extra = f.balloonBoost * f.balloonBoost - 1;
              f.vx = fighterApproach(f.vx, 0, FIGHTER_AIR_FRICTION * extra * FIGHTER_STEP);
              if (f.vy < 0)
                  f.vy = fighterApproach(f.vy, 0, FIGHTER_GRAVITY * char.gravity * extra * FIGHTER_STEP);
          }
          // 壁スプラット中 (本家 §1 / P1): 壁・天井に張り付いて静止する。
          // 重力・空中回避・バルーンの速度もここで消し、位置を動かさない。
          if (f.wallSplatT > 0) {
              f.vx = 0;
              f.vy = 0;
          }
          const prevBottom = f.y + f.h;
          f.x += f.vx * FIGHTER_STEP;
          f.y += f.vy * FIGHTER_STEP;
          // T-5: ロールは崖端で止まる (本家: 崖端に向かって転がると崖端で止まる)。
          // ロール中 (受け身・起き上がり・回避・崖ロール) に地上の足場の端へ達したら
          // x を端で止め、vx を 0 にする (崖外へ落ちない)。ロール進行側が毎ティック
          // vx を入れ直すため、端では毎ティックこのクランプが効いて止まったままになる。
          if (f.dodge && f.dodge.kind === "roll" && f.grounded && f.groundPlatform >= 0) {
              const gp = state.platforms[f.groundPlatform];
              if (gp) {
                  const minX = gp.x;
                  const maxX = gp.x + gp.w - f.w;
                  if (f.x < minX) {
                      f.x = minX;
                      f.vx = 0;
                  }
                  else if (f.x > maxX) {
                      f.x = maxX;
                      f.vx = 0;
                  }
              }
          }
          // ---- フットストゥール (本家 §8): 空中で相手の頭上に着地すると、相手に
          // ダメージなしで踏みつけ、ジャンプのような跳ね返りを得る。相手は地上なら
          // その場で少し硬直し、空中なら下へ押し出される。がけつかまり中の相手も
          // 踏める (落とさない)。攻撃直後 16F は踏めず、連続 6 回まで。
          // 足が頭の面を上から横切ったティックだけ成立する (横から当たっただけでは不可)。
          // 横窓は足 (攻撃者の幅の 0.5倍) と頭 (被害者の幅の 0.5倍) の重なり
          // = (f.w + victim.w) / 4。旧 0.8*(w1+w2)/2 はマリオ同士で 43px あり、
          // 足が頭の横に完全に外れていても踏めてしまった (本家は「真上」からでないと踏めない)。
          if (!f.grounded && f.vy > 0 && !f.attack && f.hitstun <= 0 && f.footstoolLockout <= 0 && f.footstools < 6 && !f.ledge && f.respawn <= 0) {
              const victim = state.fighters.find((o) => o !== f && o.stocks > 0 && o.respawn <= 0 && o.invuln <= 0 && o.grabbedBy == null && o.swallowed == null);
              if (victim) {
                  const headY = victim.y;
                  const cx = f.x + f.w / 2;
                  const vcx = victim.x + victim.w / 2;
                  if (prevBottom <= headY + 4 && f.y + f.h >= headY - 2 && Math.abs(cx - vcx) < (f.w + victim.w) / 4) {
                      f.footstools += 1;
                      f.footstoolT = 0.3;
                      // 跳ね返りは回数を重ねるほど小さくなる (本家: 毎回 ~半分の高さ)。
                      f.vy = char.jumpVel * Math.max(0.15, 0.85 * Math.pow(0.5, f.footstools - 1));
                      if (victim.ledge) {
                          // がけつかまり中の相手は落とさない (本家と同じ)。
                      }
                      else if (victim.grounded) {
                          victim.hitstun = Math.max(victim.hitstun, 0.25);
                          victim.vx = 0;
                      }
                      else {
                          victim.vy = Math.max(victim.vy, 320);
                          victim.hitstun = Math.max(victim.hitstun, 0.3);
                          victim.grounded = false;
                      }
                      victim.footstools = 0;
                      victim.flashing = Math.max(victim.flashing, 0.08);
                  }
              }
          }
          // 着地直前の下方向速度 (床バウンド判定用。足場の衝突で vy が 0 にされる前に取る)。
          const landVy = f.vy;
          // 壁 (oneWay=false の足場は横からも当たる)
          for (let pi = 0; pi < state.platforms.length; pi++) {
              const p = state.platforms[pi];
              if (p.oneWay)
                  continue;
              const overlapX = f.x + f.w > p.x && f.x < p.x + p.w;
              const overlapY = f.y + f.h > p.y && f.y < p.y + p.h;
              if (!overlapY)
                  continue;
              // スプラット中は壁・天井に張り付いたまま (押し出し・着地をしない)。
              if (f.wallSplatT > 0)
                  continue;
              // 上から乗る
              if (f.vy >= 0 && prevBottom <= p.y + 6 && overlapX) {
                  f.y = p.y - f.h;
                  f.vy = 0;
                  f.grounded = true;
                  f.groundPlatform = pi;
                  f.jumpsLeft = char.jumps;
                  f.upBUsed = false;
                  f.sideBLocked = false;
                  f.wallJumpUsed = false;
                  f.wallJumps = 0;
                  f.airDodgeUsed = false;
                  f.capeStallUsed = false;
                  f.reflectorStallUsed = false;
                  continue;
              }
              if (!overlapX)
                  continue;
              // 上面から数 px しか食い込んでいない場合は横からの押し出しをしない
              // (つかみ解放直後など、上面に立っているものとして扱う。押し出すと
              // ステージ端までテレポートして投げの速度が消えてしまう)。
              if (f.y + f.h <= p.y + 8)
                  continue;
              // 壁・天井受け身 (本家 §5 / SmashWiki「Tech」): 吹っ飛ばされている間に壁・
              // 天井に当たる 11F 前にシールドを押していたら受け身が成立。受け身後は 40F
              // ロックアウト。壁・天井受け身はヒットストゥン中のみ成立する (地上受け身は
              // タンブルだけでも可だが、壁はヒットストゥンが切れたら受け身不可。本家通り)。
              // ジャンプを押していれば壁受け身ジャンプ (壁ジャンプと同じ速度で壁から離れる)。
              // 上向きに当たった場合は天井受け身 (下へ跳ね返る)。
              // 接触面の判定: 最も食い込みが小さい面が当たった面 (下の壁バウンドと同じ判定)。
              const penL = f.x + f.w - p.x;
              const penR = p.x + p.w - f.x;
              const penT = f.y + f.h - p.y;
              const penB = p.y + p.h - f.y;
              const minPen = Math.min(penL, penR, penT, penB);
              const hitCeiling = minPen === penB && f.vy < 0;
              // T-1: ふっとばし速度 6 単位 (≒1168px/s) 以上の状態で面に当たると受け身不可
              // (本家 §5)。壁・天井に当たる瞬間の速度に 0.95 倍を掛けてから比較する。
              // 換算は KB チェーンからの近似 (fighterLaunchSpeedNow 参照)。
              if (f.hitstun > 0 && f.techBuffer > 0 && f.techLockout <= 0 && fighterLaunchSpeedNow(f) * 0.95 < TECH_SPEED_LIMIT) {
                  const away = f.x + f.w / 2 < p.x + p.w / 2 ? -1 : 1;
                  f.techBuffer = 0;
                  // 受け身でシールド入力を消費する (本家: 受け身のためのシールド押しは
                  // 回避にはならない)。消費しないと、シールドを押しっぱなしにしていると
                  // 受け身の行動ロック明けに意図しない空中回避が出てしまう (shieldBuffer
                  // が長押しで更新されるため)。DK カーゴ崖受け身後の復帰を妨げていた。
                  // バッファも 0 にする (残っているとロック明けまでに減りきらない)。
                  f.shieldBuffer = 0;
                  f.holdUsedShield = true;
                  f.techLockout = 40 / 60;
                  f.techFlash = 0.4;
                  f.hitstun = 0;
                  f.tumble = false;
                  f.tumbleT = 0;
                  // 接触面の判定は受け身条件の直前で済ませてある (hitCeiling)。
                  // 上昇中でも横から当たれば壁受け身 (本家: 壁と天井は当たった面で区別する)。
                  // 旧 vy<0 だけの判定は、斜め上に壁へ当たった場合 (DK カーゴ前投げなど)
                  // を天井と誤認し、下向きに跳ね返して崖へ届かなくしていた。
                  if (hitCeiling) {
                      // 天井受け身: 無敵 1-17F (SmashWiki User:DrakRoar/Getup_option_data
                      // のルカリオ準拠値。壁 1-20F・天井 1-17F)。
                      f.invuln = Math.max(f.invuln, 17 / 60);
                      f.vy = 180;
                      f.vx = away * 200;
                      f.techKind = "ceiling";
                      // S-D5: 壁・天井受け身の行動ロックは 6F (本家: 壁受け身はすぐ行動可。
                      // 旧 27F は地上受け身の流用で長すぎた)。
                      f.techLockT = 6 / 60;
                  }
                  else if (input.jump || input.up) {
                      // 壁受け身ジャンプ: 無敵 0F (本家: Ultimate では誰も i フレームなし。
                      // FEEL_COMPLAINTS §3。旧 21F は与えすぎ)。ジャンプ自体が行動のため
                      // 行動ロックは付けない (T-3)。本家はジャンプボタン (押しっぱなし可)
                      // か上を押していれば壁ジャンプする (SmashWiki「Tech」)。
                      f.vy = char.jumpVel * 0.95;
                      f.vx = away * 420;
                      f.facing = away > 0 ? 1 : -1;
                      f.techKind = "wall";
                  }
                  else {
                      // 壁受け身: 無敵 1-20F (SmashWiki User:DrakRoar/Getup_option_data
                      // のルカリオ準拠値)。
                      f.invuln = Math.max(f.invuln, 20 / 60);
                      f.vy = -260;
                      f.vx = away * 300;
                      f.techKind = "wall";
                      // S-D5: 行動ロック 6F (本家: 壁受け身はすぐ行動可。旧 27F は
                      // 地上受け身の流用で長すぎた)。
                      f.techLockT = 6 / 60;
                      // T-2: 壁受け身ジャンプの 5F 後入力ウィンドウ (本家 passive_wall_stop_frame)。
                      // 受け身後 5F 以内にジャンプを押すと壁受け身ジャンプになる (ジャンプ側で処理)。
                      f.wallTechJumpT = 5 / 60;
                      f.wallTechAway = away;
                  }
                  state.techEvents.push({ fighter: f.id, kind: f.techKind, x: f.x + f.w / 2, y: f.y + f.h / 2 });
              }
              // 壁・天井バウンド (本家 §1 / P1): 受け身が入らなかった吹っ飛ばし中の
              // 壁・天井接触は、スプラット (ヒットストゥン×0.15F、2〜20F) の後に
              // 速度 ×0.95 で反射する。残りヒットストゥンは ×0.8 (スプラット終了時)。
              // バウンド後 18F は空中回避不可 (受け身は可)。受け身が成立した場合は
              // 上の受け身ブロックで運動量が吸収され、ここには来ない。
              if ((f.hitstun > 0 || f.tumble) && f.wallSplatT <= 0) {
                  const hitstunF = f.hitstun * 60;
                  const splatF = Math.max(2, Math.min(20, hitstunF * 0.15));
                  // 接触面の判定: 最も食い込みが小さい面が当たった面。
                  const penL = f.x + f.w - p.x;
                  const penR = p.x + p.w - f.x;
                  const penT = f.y + f.h - p.y;
                  const penB = p.y + p.h - f.y;
                  const minPen = Math.min(penL, penR, penT, penB);
                  f.wallSplatT = splatF / 60;
                  if (minPen === penB && f.vy < 0) {
                      // 天井 (下から当たった): 下向きに反射。
                      f.bounceVx = f.vx * 0.95;
                      f.bounceVy = -f.vy * 0.95;
                      // 天井 SDI (S-SDI3 / 本家 §9): 天井にぶつかる瞬間に左右を保持して
                      // いると 3 ユニット (SDI 2 ユニット ≒ 12px より少し多い ≒ 18px)
                      // ずれる。1 回の衝突につき 1 回のみ (ceilingSdiUsed で管理)。
                      // 受け身が成立した場合は上の受け身ブロックで吸収されここには来ない
                      // ため、受け身成功時は天井 SDI なし。受け身コードには触らない。
                      if (!f.ceilingSdiUsed) {
                          const sdir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
                          if (sdir !== 0) {
                              f.x += sdir * 18;
                              f.ceilingSdiUsed = true;
                          }
                      }
                  }
                  else {
                      // 壁: 横向きに反射 (天井以外は壁として扱う)。
                      f.bounceVx = -f.vx * 0.95;
                      f.bounceVy = f.vy * 0.95;
                  }
                  // スプラット中は押し出しをしない (張り付いたままにする)。
                  continue;
              }
              // 横から入った場合は押し出す
              if (f.x + f.w / 2 < p.x + p.w / 2) {
                  f.x = p.x - f.w;
                  if (f.vx > 0)
                      f.vx = 0;
              }
              else {
                  f.x = p.x + p.w;
                  if (f.vx < 0)
                      f.vx = 0;
              }
          }
          // すり抜け足場 (下からは通れる。降りる猶予中は乗らない)
          if (f.vy >= 0 && f.dropThrough <= 0) {
              for (let pi = 0; pi < state.platforms.length; pi++) {
                  const p = state.platforms[pi];
                  if (!p.oneWay)
                      continue;
                  const overlapX = f.x + f.w > p.x + 4 && f.x < p.x + p.w - 4;
                  if (!overlapX)
                      continue;
                  if (prevBottom <= p.y + 2 && f.y + f.h >= p.y) {
                      f.y = p.y - f.h;
                      f.vy = 0;
                      f.grounded = true;
                      f.groundPlatform = pi;
                      f.jumpsLeft = char.jumps;
                      f.upBUsed = false;
                      f.sideBLocked = false;
                      f.wallJumpUsed = false;
                      f.wallJumps = 0;
                      f.airDodgeUsed = false;
                      f.capeStallUsed = false;
                      f.reflectorStallUsed = false;
                  }
              }
          }
          // スティーブのブロック (本家 §4: 足場になる。崖つかまり判定はない)。
          // ブロックは左上＋w/h。groundPlatform = -2 はブロックの上。
          // 作業台は本家通り背景物で、横からも上からも当たり判定はない (STEVE_HUD A-3)。
          {
              const solids = [];
              for (const b of state.steveBlocks)
                  solids.push({ x: b.x, y: b.y, w: b.w, h: b.h, block: b });
              for (const s of solids) {
                  // 着地は「前ティックの足元が上面より上 かつ 今ティックの足元が上面に到達」
                  // の両方を満たすときだけ (すり抜け足場と同じ条件)。f.y + f.h >= s.y がないと、
                  // はるか上空 (vy=0 のエリトラ滑空など) にいるだけで上面へテレポートして
                  // 着地してしまう (本家: ブロックの上に乗るのは落下してきたときだけ)。
                  if (!f.grounded && f.vy >= 0 && prevBottom <= s.y + 6 && f.y + f.h >= s.y && f.x + f.w > s.x && f.x < s.x + s.w) {
                      f.y = s.y - f.h;
                      f.vy = 0;
                      f.grounded = true;
                      f.groundPlatform = -2;
                      f.jumpsLeft = char.jumps;
                      f.upBUsed = false;
                      f.sideBLocked = false;
                      f.wallJumpUsed = false;
                      f.wallJumps = 0;
                      f.airDodgeUsed = false;
                      f.capeStallUsed = false;
                      f.reflectorStallUsed = false;
                      continue;
                  }
                  if (f.y + f.h > s.y && f.y < s.y + s.h && f.x + f.w > s.x && f.x < s.x + s.w) {
                      // 下からジャンプでブロックを壊す (本家 §4)。
                      if (f.vy < 0 && f.y > s.y && s.block) {
                          s.block.hp -= 20;
                          if (s.block.hp <= 0)
                              state.steveBlocks = state.steveBlocks.filter((b) => b !== s.block);
                          f.vy = 0;
                          f.y = s.y + s.h;
                          continue;
                      }
                      if (f.x + f.w / 2 < s.x + s.w / 2) {
                          f.x = s.x - f.w;
                          if (f.vx > 0)
                              f.vx = 0;
                      }
                      else {
                          f.x = s.x + s.w;
                          if (f.vx < 0)
                              f.vx = 0;
                      }
                  }
              }
          }
          if (f.grounded) {
              const onBlock = state.steveBlocks.some((b) => f.x + f.w > b.x + 2 && f.x < b.x + b.w - 2 && Math.abs(f.y + f.h - b.y) < 3);
              const supported = state.platforms.some((p) => f.x + f.w > p.x + 2 && f.x < p.x + p.w - 2 && Math.abs(f.y + f.h - p.y) < 3) || onBlock;
              if (!supported) {
                  f.grounded = false;
                  f.groundPlatform = -1;
              }
          }
          // L-5: 地面を離れた直後の 9F 崖つかみ不可は削除。DrakRoar パラメータ表に
          // 該当するロックアウトはなく (崖離し 44F・被弾 30F のみ)、本家では歩いて
          // 崖外へ出て即戻って崖をつかむ動きが可能。旧コメントの「本家と同じルール」は誤り。
          const justLanded = !wasGrounded && f.grounded;
          // ---- 着地 ----
          if (justLanded) {
              f.fastFall = false;
              // 地面バウンド (本家 §1 / P1): 受け身が成立すればバウンドしない。
              // タンブル中に下方向の打ち出し速度 (launchVy) が 800px/s 以上で地面に
              // 当たると、床 ×0.9、地上メテオ ×0.8 で跳ね返る。BOUNCE_FTILT_SHIELD の
              // 「最小下方向初速 0.8」は吹っ飛びの初速 (下方向の打ち出し速度) であって
              // 落下速度ではない。落下速度で判定すると重力で加速した上向き・横向きの
              // 吹っ飛びまで跳ね返ってダウンしなくなるため、被弾時に記録した launchVy
              // (打ち出し時の vy) をしきい値に使う。跳ね返りの速度は着地時の実速度
              // (landVy) を ×0.9 / ×0.8 する。
              // D-3: タンブル中の下方向ふっとばし速度 0.8 以上で床に当たると跳ね返る
              // (本家 damage_fly_reflect_d_speed = 0.8)。ヒットストゥン終了後の
              // タンブル中も跳ね返る (旧「ヒットストゥン中のみ」は近似だった)。
              // launchVy は打ち出し時の vy で、バウンドで 0 になるため 1 回限り。
              // 800px/s というしきい値が本家の 0.8 に相当するかは単位換算が未確定のため
              // 既存の 800 を維持する (未確認)。
              const teched = fighterTryGroundTech(f, state, input);
              let bounced = false;
              if (!teched && f.tumble && f.launchVy >= 800) {
                  f.vy = -landVy * (f.meteorSlam ? 0.8 : 0.9);
                  f.grounded = false;
                  f.groundPlatform = -1;
                  // 地上メテオ以外は残りヒットストゥン ×0.8 (本家。地上メテオには適用されない)。
                  if (!f.meteorSlam)
                      f.hitstun *= 0.8;
                  f.bounceLockT = 18 / 60;
                  f.meteorSlam = false;
                  // バウンドで打ち出し速度は消化される (2 回目の着地は落下扱いで跳ね返らない)。
                  f.launchVy = 0;
                  bounced = true;
              }
              if (bounced) {
                  // バウンド: 着地扱いにしない (ジャンプ・上Bは回復しない、着地隙なし、
                  // ダウンにもならない)。tumble / hitstun はそのまま残し、次ティックから再び落下する。
              }
              else {
                  // ヨッシーのタマゴ投げのホップ回数は着地でリセット (NEW_CHARS N6)。
                  f.eggHops = 0;
                  // 地上メテオの受け身不可フラグは着地で解除 (次の着地には影響しない)。
                  f.groundMeteor = false;
                  // サムスのテザー回数・マルスの滞空は着地でリセット (C-A2 / C-A3)。
                  f.tetherUsed = 0;
                  f.tether = null;
                  f.danceStallUsed = false;
                  // ファルコンの行動不能 (空中ラプターブーストの空振り) は着地で回復。
                  f.helpless = false;
                  // ヨッシーの二段ジャンプアーマーは着地で消える (NEW_CHARS N4)。
                  f.djArmorT = 0;
                  // スティーブのエリトラ滑空・自由落下は着地で解除される (本家 §2)。
                  f.steveElytraT = 0;
                  f.steveElytraDir = null;
                  f.steveFreefall = false;
                  // 崖から手を離した後のブロック設置の禁止も着地で解除される (本家 §4)。
                  f.steveBlockLock = 0;
                  // 着地・被弾せずに崖をつかんだ回数をリセット (本家と同じ)
                  f.ledgeGrabs = 0;
                  // 着地でフットストゥールの連続回数をリセット (本家と同じ)。
                  f.footstools = 0;
                  // 受け身 (本家 §5): 予約が成立すれば着地隙なしで受け身を取る。
                  // タンブル着地 (受け身失敗) は通常より長い着地隙 (8F)。
                  // (teched はバウンド判定のためブロック冒頭で計算済み)
                  if (!teched && f.tumble) {
                      if (f.meteorSlam) {
                          // メテオ叩きつけで受け身を取らなかった場合 (P1 で受け身可能になった):
                          // 8F の着地隙 (ダウンにはならない)。強いメテオは上のバウンド判定で跳ね返る。
                          f.landingLag = Math.max(f.landingLag, 8 / 60);
                      }
                      else {
                          // 受け身失敗でダウン (本家 §5 / R2): その場で寝たままになり、起き上がり攻撃・
                          // 起き上がりロール・起き上がり (立ち上がり) を選べる。自動起き上がりまでの
                          // 時間は全キャラ共通 220F = 3.67 秒 (S-DW1。SmashWiki User:DrakRoar
                          // パラメータ表の down_frame。キャラ別ではなく全キャラ共通のため既定を
                          // 120F から 220F に訂正。downTimeF は個別上書き用の構造として残す)。
                          // 着地後 25F は起き上がりオプションを選べない (S-DW1。本家の最小
                          // ダウン時間 25F)。
                          // 伏せ向きの近似 (C-MA15。未確認): 攻撃者が正面にいれば仰向け、後ろなら
                          // うつ伏せ。本家は吹っ飛ばされた方向で決まるが、xcord は向きの記録が
                          // ないため攻撃者の位置で近似する。
                          const downChar = (0, fighterGetCharacter)(f.charId);
                          f.downed = (downChar.downTimeF ?? 220) / 60;
                          f.downedLockT = 25 / 60;
                          const downAtk = f.lastHitBy != null ? state.fighters.find((o) => o.id === f.lastHitBy) : null;
                          f.downedFace = downAtk && Math.sign(downAtk.x + downAtk.w / 2 - (f.x + f.w / 2)) !== f.facing ? "front" : "back";
                          f.hitstun = 0;
                      }
                  }
                  // シールドブレイクで吹っ飛んで着地したら、ブレイク時間いっぱいダウンする
                  // (本家: ブレイク → 吹っ飛び → 着地でダウンし、ふらふらが終わるまで寝たまま)。
                  if (f.shieldBreak > 0)
                      f.downed = Math.max(f.downed, f.shieldBreak);
                  f.tumble = false;
                  f.tumbleT = 0;
                  f.launchVy = 0;
                  f.meteorSlam = false;
                  if (!teched && f.dodge && f.dodge.kind === "air") {
                      // 空中回避中に着地すると着地隙 (本家と同じ)。方向回避は落下距離で 11〜19F
                      // (S-C3b。SmashWiki「Air dodge」: 落ちた距離が長いほど隙が小さい)。
                      // 開始時の高さ (startY) からの落下距離を 0〜420px で 19F→11F に線形補間。
                      // 距離→F の対応表は出典がないため近似 (両端は本家通り)。無方向は 10F 固定。
                      const directional = (f.dodge.mvx ?? 0) !== 0 || (f.dodge.mvy ?? 0) !== 0;
                      const fallen = f.y - (f.dodge.startY ?? f.y);
                      const dirLagF = Math.round(19 - 8 * Math.min(1, Math.max(0, fallen) / 420));
                      f.dodge = null;
                      f.airDodgeDir = null;
                      f.landingLag = Math.max(f.landingLag, (directional ? dirLagF : 10) / 60);
                  }
                  // 突進系 (C-F3 フォックスイリュージョン。本家): 空中で出して着地しても
                  // 技は続く (地上を滑走する)。着地でキャンセルされない (着地隙もない)。
                  const isDashHit = f.attack ? fighterBehaviorOf(f, f.attack.kind) === "dashHit" : false;
                  if (!teched && f.attack && !isDashHit) {
                      // 空中攻撃は着地隙、上必殺ワザは 15f、地上ワザは小さな隙。
                      // オートキャンセル窓で着地すると通常着地 (4F) になる (本家と同じ)。
                      // 着地隙の間は移動も含めて行動できない (本家と同じ)。
                      const wasUpB = f.attack.kind === "upB";
                      const isAerial = f.attack.kind === "nair" || f.attack.kind === "fair" || f.attack.kind === "bair" ||
                          f.attack.kind === "uair" || f.attack.kind === "dair";
                      const def = fighterAttackDefOf(f, f.attack.kind);
                      const frame = Math.floor(f.attack.t * 60) + 1;
                      // 上必殺ワザの着地隙は技ごとに決まっている (本家 §14-4: ダークダイブ 30F、
                      // デビルウィングス 24F)。未指定の上Bだけ従来の 15F (0.25 秒)。
                      // 下Bなどの必殺ワザ (S-M9/S-M10): 着地隙が def に指定されていればそれを使う
                      // (ファルコンキック 35F・クッパボム 29F・ウィザードフット空中 44F・
                      // ヨッシーボム 39F)。未指定の必殺ワザは従来の 0.07 秒。
                      const specialLag = !wasUpB && !isAerial && def.landingLagF > 0 ? def.landingLagF / 60 : 0.07;
                      const lag = wasUpB ? (def.landingLagF > 0 ? def.landingLagF / 60 : 0.25) : isAerial ? (fighterIsAutocancel(def, frame) ? 4 / 60 : def.landingLagF / 60) : specialLag;
                      f.landingLag = Math.max(f.landingLag, lag);
                      // ストーン着地: 衝撃波。空中から着地したティックはこの直後に攻撃が消えるため、
                      // 攻撃処理側の grounded チェックでは発火しない。着地処理で確実に発火させる
                      // (カービィのストーン / クッパボム / ウィザードフットの空中着地が 0 ダメージだったバグ)。
                      if (fighterBehaviorOf(f, f.attack.kind) === "stone" && !f.attack.spawned) {
                          f.attack.spawned = true;
                          fighterFireStoneShockwave(state, f, def, f.attack.kind);
                      }
                      // ファイナルカッター: 着地時に前方へ衝撃波を出す (本家と同じ)。
                      // 従来は技が自然終了するまで地上にいなければ波が出ず、空中で使うと
                      // ほぼ発火しなかった。
                      if (fighterBehaviorOf(f, f.attack.kind) === "finalCutter" && !f.attack.spawned) {
                          f.attack.spawned = true;
                          f.cutterPending = false;
                          fighterSpawnProjectile(state, f, "wave", {
                              damage: 6, baseKb: 200, growthKb: 2.0, lift: 80,
                              vx: f.facing * 420, radius: 26, life: 1.4, gravity: 0,
                              staleKind: "upB",
                              // S-DP1: ファイナルカッターの波は本家では直接飛び道具 (パリィ時 +8F)。
                              direct: true,
                          });
                      }
                      // ダークダイブ: 着地時も頂点と同じ爆発 (本家と同じ)。
                      // 〆済み (掴み+17F で発火) なら二重発火しない。
                      if (fighterBehaviorOf(f, f.attack.kind) === "darkDive" && !f.attack.ddFinisherDone)
                          fighterExplodeDarkDive(state, f);
                      // コマンドつかみ (本家 §14-4): 運んで着地したら投げる (フライングスラム・
                      // ヘヴンズドア・レイジドライブ・空中フレイムチョーク・ファルコンダイブ)。
                      if (f.commandGrab) {
                          const cgBeh = fighterBehaviorOf(f, f.attack.kind);
                          const cgKind = f.attack.kind;
                          if (cgBeh === "flyingSlam" || cgBeh === "heavensDoor" || cgBeh === "falconDive" || cgKind === "rageDrive" || (cgBeh === "flameChoke" && f.attack.cgAir)) {
                              fighterExecuteCommandGrabThrow(state, f);
                          }
                      }
                      // 着地ヒット (本家 §14-2): マリオ空下・フォックス空前の着地時に周囲へダメージ。
                      // 金床の失敗モーション (C-A6: 鉄なし) は金床が出ていないため着地ヒットも出ない。
                      if (def.landingHit && !f.attack.fail) {
                          for (const o of state.fighters) {
                              if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || o.ledge)
                                  continue;
                              const dx = o.x + o.w / 2 - (f.x + f.w / 2);
                              if (Math.abs(dx) < (def.landingHit.radius ?? 60) && Math.abs(o.y - f.y) < 80) {
                                  // S-SH7: 着地ヒットは地上技として扱い、空中技のシールドストゥン倍率
                                  // 0.33 は掛けない (landingHit: true)。
                                  fighterApplyHit(state, f, o, {
                                      damage: def.landingHit.damage, baseKb: def.landingHit.baseKb ?? def.baseKb, growthKb: def.landingHit.growthKb ?? def.growthKb, lift: def.landingHit.lift ?? def.lift,
                                      angleDeg: def.landingHit.angleDeg ?? def.angleDeg,
                                      dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: false, vyMult: def.vyMult, staleKind: f.attack.kind, landingHit: true,
                                  });
                              }
                          }
                      }
                      // マルスの空後 (C-M15): 着地でキャンセルされても振り向く。
                      if (f.charId === "marth" && f.attack.kind === "bair")
                          f.facing = (f.facing * -1);
                      f.attack = null;
                      // 着地で攻撃が消えた場合も 16F フットストゥールできない (本家 §8)。
                      f.footstoolLockout = 16 / 60;
                      f.attackCooldown = Math.max(f.attackCooldown, 0.03);
                  }
                  else if (!teched) {
                      // ファイナルカッター: 技が終わった後の着地でも衝撃波を出す。
                      // 高い位置から使うと技終了までに着地しないため、フラグが残っている。
                      if (f.cutterPending) {
                          f.cutterPending = false;
                          fighterSpawnProjectile(state, f, "wave", {
                              damage: 6, baseKb: 200, growthKb: 2.0, lift: 80,
                              vx: f.facing * 420, radius: 26, life: 1.4, gravity: 0,
                              staleKind: "upB",
                              // S-DP1: ファイナルカッターの波は本家では直接飛び道具 (パリィ時 +8F)。
                              direct: true,
                          });
                      }
                      // 空振り着地も硬着地 4F の隙がある (本家と同じ)
                      f.landingLag = Math.max(f.landingLag, 4 / 60);
                  }
              } // else (バウンドしなかった場合の着地処理) の終わり
          }
          // ---- がけつかまり判定 ----
          // がけのマグネット範囲は本家並みに広く取る (旧: 横 42px・縦 -14〜+80px では
          // 落下速度 1250px/s だと 0.08 秒で通り過ぎてしまい、つかめず即死していた)。
          // タマゴ転がし中はがけをつかめない (NEW_CHARS N5)。
          // 下入力中は崖を自動でつかまない (仕様編 S-B2: SmashWiki「Edge」。
          // 崖離し (f.ledge がある側の wantDrop) とは別経路のため競合しない)。
          // サムスのテザー (C-A3): グラップルビームが伸びている間はテザー射程 220px・
          // 下方 160px まで崖をつかめる (通常は 70px / 110px)。向いている側の崖だけ
          // (グラップルは前方向に伸びる)。着地・被弾・タンブルで消え、0.5 秒で切れる。
          if (f.tether) {
              f.tether.t += FIGHTER_STEP;
              if (f.grounded || f.hitstun > 0 || f.tumble || f.tether.t >= 0.5)
                  f.tether = null;
          }
          // 空中回避中の崖つかみ (S-AD2 / 本家: SmashWiki「Air dodge」)。
          // 方向回避は 25F から、無方向は回避が終わるまで (終われば f.dodge は null になる)。
          const airDodge = f.dodge && f.dodge.kind === "air" ? f.dodge : null;
          const dodgeBlocksLedge = !!airDodge &&
              (((airDodge.mvx ?? 0) === 0 && (airDodge.mvy ?? 0) === 0) || airDodge.t < 25 / 60);
          // 必殺ワザ中の崖つかみ制限 (C-M10 / C-F14。本家: ドルフィンスラッシュは
          // 前 F8 / 後ろ F41 から、フォックスイリュージョンは F25 から崖をつかめる)。
          // それより前は崖をつかめない (すり抜ける)。前向き = 崖のある側を向いている。
          const specialBlocksLedge = (() => {
              if (!f.attack)
                  return false;
              const atk = f.attack;
              if (atk.kind === "upB" && f.charId === "marth") {
                  const main = fighterMainPlatform(state);
                  const cx = f.x + f.w / 2;
                  const side = (cx - main.x) <= ((main.x + main.w) - cx) ? -1 : 1;
                  const front = f.facing === side;
                  return front ? atk.t < 8 / 60 : atk.t < 41 / 60;
              }
              if (atk.kind === "upB" && f.charId === "link") {
                  // リンク回転斬り (C-L5(d)。本家 UFD): 向いている側の崖は F15 まで /
                  // 逆側の崖は F34 までつかめない。マルスと同じ向き判定。
                  const main = fighterMainPlatform(state);
                  const cx = f.x + f.w / 2;
                  const side = (cx - main.x) <= ((main.x + main.w) - cx) ? -1 : 1;
                  const front = f.facing === side;
                  return front ? atk.t < 15 / 60 : atk.t < 34 / 60;
              }
              if (atk.kind === "sideB" && f.charId === "fox") {
                  return atk.t < 25 / 60;
              }
              return false;
          })();
          if (!f.grounded && !f.ledge && f.ledgeCooldown <= 0 && f.respawn <= 0 && f.hitstun <= 0 && f.crumple <= 0 && !f.eggRoll && !input.down && !dodgeBlocksLedge && !specialBlocksLedge) {
              const main = fighterMainPlatform(state);
              const cx = f.x + f.w / 2;
              const topY = main.y;
              const tethered = !!f.tether;
              // 崖スナップ範囲 (本家: ECB 基準)。前向きの横 = 半幅 + 約 1.5u (30px)。
              // 下方は頭頂が崖より 56px (約 2.8u) まで。旧 70/110 は体の端が 43px・
              // 頭頂が 110px (足が 2.3 体分下) 離れていても吸い付き、瞬間移動に見えた。
              const frontReachX = tethered ? 220 : f.w / 2 + 30;
              const reachX = frontReachX;
              const reachY = tethered ? 160 : 56;
              if (f.y > topY - 24 && f.y < topY + reachY) {
                  const dLeft = Math.abs(cx - main.x);
                  const dRight = Math.abs(cx - (main.x + main.w));
                  // 崖つかみは最大 6 回まで (本家と同じ)。7 回目はすり抜ける。
                  // 後ろ向きの崖は前向きの 0.6倍の範囲 (本家 SmashWiki「Edge」)。
                  // 左端の崖は右向き (facing 1) が前向き、右端の崖は左向き (-1) が前向き。
                  const reachLeft = tethered ? reachX : (f.facing === 1 ? frontReachX : frontReachX * 0.6);
                  const reachRight = tethered ? reachX : (f.facing === -1 ? frontReachX : frontReachX * 0.6);
                  const near = tethered
                      ? (f.facing === -1 ? dLeft < reachX : dRight < reachX)
                      : (dLeft < reachLeft || dRight < reachRight);
                  // L-4: テザーの崖つかみ上限は 3 回 (本家 air_lasso_catch_num)。通常は 6 回。
                  if (near && (tethered ? f.tetherGrabs < 3 : f.ledgeGrabs < 6)) {
                      const side = tethered ? f.facing : (dLeft <= dRight ? -1 : 1);
                      // 崖トランプ: 相手が崖をつかんでいたら無敵なしで落とす (本家と同じ)
                      const holder = state.fighters.find((o) => o !== f && o.ledge && o.ledge.side === side);
                      if (holder) {
                          holder.ledge = null;
                          holder.invuln = 0;
                          holder.vx = side === -1 ? -160 : 160;
                          holder.vy = 0;
                          holder.grounded = false;
                          holder.ledgeCooldown = 44 / 60; // L-2: 崖離し後の再つかみ不可は 44F
                          // L-3: 崖奪いされた側は 28F 操作不能 (本家 cliff_robbed_no_control_frame)。
                          // techLockT は canActBase に含まれるため、28F の間は行動できない。
                          holder.techLockT = Math.max(holder.techLockT, 28 / 60);
                      }
                      const edgeX = side === -1 ? main.x : main.x + main.w;
                      f.x = edgeX - f.w / 2;
                      f.y = topY - 2;
                      f.vx = 0;
                      f.vy = 0;
                      f.grounded = false;
                      f.groundPlatform = -1;
                      f.fastFall = false;
                      f.ledge = { side: side, t: 0 };
                      if (tethered)
                          f.tetherGrabs += 1;
                      else
                          f.ledgeGrabs += 1;
                      // 崖無敵 (GAME_FEEL §4): 初回は本家式、着地・被弾なしの再つかみは無敵なし。
                      // 崖上がり技の無敵倍率・つかみアニメの遅延も再つかみ回数で決まる。
                      const regrab = f.ledgeGrabbed;
                      f.ledgeRegrabs = regrab ? f.ledgeRegrabs + 1 : 0;
                      f.ledgeGrabbed = true;
                      // L-1: 崖つかみ直後は 2F だけ無敵が遅れて付く (2 フレームパニッシュ。
                      // 本家 cliff_catch_move_frame = 2F)。L-4: テザーの再つかみも無敵あり。
                      if (!regrab || tethered) {
                          f.ledgeInvulnDelayT = 2 / 60;
                          f.ledgeInvulnAmt = fighterLedgeInvulnSeconds(f.airT, f.damage);
                      }
                      // 崖つかみアニメの速度 (本家 SmashWiki「Edge」表: 1・2 回目は 1倍速、
                      // 3 回目 0.9375倍、4 回目 0.875倍、5 回目 0.8125倍、6 回目 0.75倍)。
                      // 旧式は 2 回目から遅くしていた (1 回分のずれ)。
                      const animSpeed = 1 - 0.0625 * Math.max(0, Math.min(4, f.ledgeRegrabs - 1));
                      f.ledgeAnimT = (19 / 60) / animSpeed;
                      f.jumpsLeft = char.jumps;
                      f.upBUsed = false;
                      f.sideBLocked = false;
                      f.wallJumpUsed = false;
                      f.wallJumps = 0;
                      // 崖つかまりでテザー回数・滞空も回復する (C-A2 / C-A3: ジャンプと同様)。
                      f.tetherUsed = 0;
                      f.danceStallUsed = false;
                      f.tumble = false;
                      f.tumbleT = 0;
                      f.grabStartup = 0;
                      f.tether = null;
                      f.attack = null;
                      f.smashCharge = null;
                      // スティーブのエリトラ滑空・自由落下は崖つかまりで解除される (本家 §2)。
                      // 崖つかまり中はブロックを置けない (着地するまで)。
                      f.steveElytraT = 0;
                      f.steveElytraDir = null;
                      f.steveFreefall = false;
                      // 上B後の行動不能も崖つかまりで解除される (本家と同じ。崖上がり後に
                      // 通常通り動ける。旧: 解除されず、崖上がり後も動けないままだった)。
                      f.helpless = false;
                      f.steveBlockLock = 0.6;
                      f.punchCharging = false;
                      f.jumpSquat = 0;
                      f.pendingAerial = null;
                  }
              }
          }
          // ---- 場外 (KO) ----
          const b = stage.blast;
          const bs = state.blastScale;
          const bcx = stage.width / 2;
          const bcy = stage.height / 2;
          const bl = bcx + (b.left - bcx) * bs;
          const br = bcx + (b.right - bcx) * bs;
          const bt = bcy + (b.top - bcy) * bs;
          const bb = bcy + (b.bottom - bcy) * bs;
          // §42 GAME SET ガード: 決着 (finishing 1 秒) 中は場外 KO を無効にする。
          // 決着が付いた勝者がブラスト外に飛んでいてもストックは減らない
          // (本家: GAME SET で画面が止まればその後の場外は無効)。
          // 同じティックの同時 KO だけは本家通りサドンデスへ移行する。
          if (state.finishing > 0 && state.finishingFrame === state.frame && f.stocks <= 1 && !state.over
              && (f.x + f.w < bl || f.x > br || f.y > bb || f.y + f.h < bt)) {
              if (state.suddenDeath) {
                  // サドンデス中の同時 KO (S-SD4): 本家は試合終了・勝者をランダムで決める。
                  // サドンデスは再発火しない (旧コードは fighterStartSuddenDeathFromSimultaneousKO を
                  // 呼んでサドンデスに戻していた)。finishing / finishingFrame / slowmoT は
                  // このティックの KO 処理で既にセット済み (同じ値) のため、勝者だけ上書きする。
                  const winner = state.fighters[(state.frame * 2654435761 >>> 0) % state.fighters.length];
                  state.winner = winner.id;
              }
              else {
                  fighterStartSuddenDeathFromSimultaneousKO(state, f);
              }
          }
          if (!state.over && state.finishing <= 0 && (f.x + f.w < bl || f.x > br || f.y > bb || f.y + f.h < bt)) {
              f.stocks = Math.max(0, f.stocks - 1);
              f.koCount += 1;
              // 撃墜数 (KO 数。結果画面用。P1): 最後に当てた相手に 1 加算する。
              // 自滅 (lastHitBy が自分 or null) は誰にも加算しない。
              if (f.lastHitBy != null && f.lastHitBy !== f.id) {
                  const killer = state.fighters.find((o) => o.id === f.lastHitBy);
                  if (killer)
                      killer.kos += 1;
              }
              else {
                  // 自滅数 (SD 数。結果画面の SDs 表示用。138): 自滅は自分のスロットに加算する。
                  state.sds[state.fighters.indexOf(f)] += 1;
              }
              // コマンドつかみ (本家 §14-4): 撃墜された掴み手は相手を解放する。
              if (f.commandGrab)
                  fighterReleaseCommandGrab(state, f);
              // KO の種類 (CAMERA §33 / C10): 上ブラスト越えは Star / Screen をランダムで
              // (本家はほぼランダム。frame ハッシュで決める)、横・下はブラスト KO。
              // サドンデス中・残り 5 秒は Star / Screen KO なし (本家 §1.6)。
              // 極速ふっとびの例外 (仕様編 S-A4: SmashWiki「Star KO」): ブラスト通過時の
              // 速度が FAST_KO_SPEED を超えると Star / Screen にはならず常にブラスト KO。
              const crossedTop = f.y + f.h < bt;
              const noStarScreen = state.suddenDeath || (state.timeLimit > 0 && state.timeLimit - state.fightTime < 5);
              const tooFast = Math.hypot(f.vx, f.vy) > FAST_KO_SPEED;
              const koKind = crossedTop && !noStarScreen && !tooFast
                  ? ((state.frame * 2654435761) >>> 0) % 2 === 0 ? "star" : "screen"
                  : "blast";
              f.koKind = koKind;
              f.koX = f.x + f.w / 2;
              f.koY = f.y + f.h / 2;
              state.koEvents.push({ fighter: f.id, by: f.lastHitBy, x: f.x, y: f.y, kind: koKind });
              state.shake = 1;
              state.shakeKind = "large";
              const koT = f.stocks === 0 ? 1.0 : 0.6;
              state.koZoom = { x: f.x + f.w / 2, y: f.y + f.h / 2, t: koT, t0: koT };
              if (f.stocks <= 0) {
                  f.respawn = 0;
                  if (state.finishing <= 0 && !state.over) {
                      state.finishing = 1.0;
                      state.finishingFrame = state.frame;
                      state.slowmoT = 1.0;
                      state.winner = f.id === 1 ? 2 : 1;
                  }
              }
              else {
                  const spawn = stage.spawns[f.id - 1];
                  f.x = spawn.x;
                  f.y = spawn.y - f.h;
                  f.vx = 0;
                  f.vy = 0;
                  f.damage = 0;
                  // 復活までの時間 (CAMERA §33 / C10): Star KO は約 2 秒 (最長)、Screen KO はそれより速く、
                  // ブラスト KO は 1.0 秒 (従来通り)。本家: Screen KO は Star KO より速い。
                  f.respawn = koKind === "star" ? 2.0 : koKind === "screen" ? 1.2 : 1.0;
                  // 復活無敵はここではセットしない (S-C4 修正): 復活待ちの間に減り続けると
                  // Star KO では復活時点で 0F になる。復活完了時 (下の respawn 処理) でセットする。
                  f.grounded = false;
                  f.groundPlatform = -1;
                  f.fastFall = false;
                  f.landingLag = 0;
                  f.dropThrough = 0;
                  f.jumpsLeft = char.jumps;
                  f.upBUsed = false;
                  f.sideBLocked = false;
                  f.wallJumpUsed = false;
                  f.wallJumps = 0;
                  f.airDodgeUsed = false;
                  f.capeStallUsed = false;
                  f.reflectorStallUsed = false;
                  f.hitstun = 0;
                  f.crumple = 0;
                  f.attack = null;
                  f.smashCharge = null;
                  f.punchCharging = false;
                  f.punchCharge = 0;
                  // チャージのリセット (NEW_CHARS N10/N9): サムスのチャージショットと
                  // マルスのシールドブレイカーのためは撃墜 (リスポーン) で失われる。
                  f.samusCharging = false;
                  f.samusCharge = 0;
                  f.samusBallT = 0;
                  // マリオの F.L.U.D.D. のためも撃墜で失われる (C-MA1)。復活台もリセットする。
                  f.fluddCharging = false;
                  f.fluddCharge = 0;
                  f.platformT = 0;
                  f.platformWaited = 0;
                  f.shieldBreakerCharging = false;
                  f.shieldBreakerCharge = 0;
                  f.djArmor = 0;
                  f.djArmorT = 0;
                  f.eggRoll = null;
                  f.eggHops = 0;
                  f.helpless = false;
                  f.ledge = null;
                  f.ledgeGrabs = 0;
                  f.ledgeRegrabs = 0;
                  f.ledgeGrabbed = false;
                  f.grabImmune = 0;
                  f.diFlashT = 0;
                  f.jumpSquat = 0;
                  f.pendingAerial = null;
                  f.dodge = null;
                  f.staleQueue = [];
                  f.techBuffer = 0;
                  f.techLockout = 0;
                  f.techFlash = 0;
                  f.techLockT = 0;
                  f.techKind = null;
                  // C-A2/C-A3/C-A4/T-7: テザー・滞空・つかみ種別・ジャブ・ロック回数をリセット。
                  f.tether = null;
                  f.tetherUsed = 0;
                  f.danceStallUsed = false;
                  f.grabKind = null;
                  f.jabLocks = 0;
                  f.meteorSlam = false;
                  f.diPending = false;
                  f.sdiTick = 0;
                  f.sdiDir = -1;
                  f.sdiReadyAt = 0;
                  f.sdiBlocked = false;
                  f.asdiPending = false;
                  f.sdiHitCount = 0;
                  f.sdiFreeT = 0;
                  f.ceilingSdiUsed = false;
                  f.armor = null;
                  f.commandGrab = null;
                  f.cmdHistory = [];
                  f.crouchDashT = 0;
                  f.cmdHoldAt = -1;
                  f.crouchT = 0;
                  // 怒り (本家 §14-9): 1 ストックに 1 回。新しいストックでは使い切りも解除する。
                  f.rage = false;
                  f.rageUsed = false;
                  f.rageTaken = 0;
                  f.rageMissed = 0;
                  // スティーブ (本家 §4 / STEVE_BENCH (b)-4): KO されても素材は保持する。
                  // 鉄だけ 3 未満なら 3 に補充する。ツールは木に戻り、採掘の進行位置は
                  // リセットされる (本家通り)。トロッコ・エリトラ・捕獲も解除する。
                  f.steveMats.iron = Math.max(f.steveMats.iron, 3);
                  f.steveTool = { tier: "wood", durability: 100 };
                  f.steveElytraT = 0;
                  f.steveElytraDir = null;
                  f.steveRiding = false;
                  f.steveFreefall = false;
                  f.steveMineIdx = 0;
                  f.cartCaptive = null;
                  f.steveBlockLock = 0;
                  for (const c of state.steveCarts) {
                      if (c.rider === state.fighters.indexOf(f))
                          c.rider = null;
                      if (c.captive === state.fighters.indexOf(f))
                          c.captive = null;
                  }
                  f.balloonT = 0;
                  f.balloonBoost = 1;
                  f.footstoolT = 0;
                  f.footstools = 0;
                  f.footstoolLockout = 0;
                  f.tumble = false;
                  f.tumbleT = 0;
                  f.dodgeStreak = 0;
                  f.dodgeLastT = -999;
                  f.grabStartup = 0;
                  f.grabbedBy = null;
                  f.grabbing = null;
                  f.swallowed = null;
                  f.swallowing = null;
                  f.lastHitBy = null;
                  for (const o of state.fighters) {
                      if (o.grabbing === f.id)
                          o.grabbing = null;
                      if (o.swallowing === f.id)
                          o.swallowing = null;
                      if (o.commandGrab?.target === f.id)
                          o.commandGrab = null;
                  }
                  // 王冠を持って撃墜されたら落とす (復活地点に落ちる。簡略化)。
                  if (f.heldCrownOf != null)
                      fighterDropHeldCrown(state, f);
                  // クルールの新しいストックでは王冠は頭に戻る。場にあった自分の王冠
                  // (飛び道具・落とし物・他人の手持ち) は消える。
                  if (f.charId === "krool") {
                      f.crown = "head";
                      f.crownRespawnT = 0;
                      state.projectiles = state.projectiles.filter((p) => !(p.kind === "crown" && (p.crownOwner ?? p.owner) === f.id));
                      state.crownItems = state.crownItems.filter((it) => it.ownerId !== f.id);
                      for (const o of state.fighters)
                          if (o.heldCrownOf === f.id)
                              o.heldCrownOf = null;
                  }
              }
          }
          fighterSyncEdges(f, input);
      }
      // 体の押し出し (本家: 地上で体が重なると横に押し合う。196K バグ2)。
      // 従来はファイター同士の体の当たり判定がなく、歩いてすり抜けて同じ位置に
      // 立てたため、マルスとファルコンが一体化して見えた。地上で両者とも生きて
      // いて、つかみ・運び・崖・ダウン・埋まり中でない場合だけ、重なりを半分ずつ
      // 横に解消する。空中では押し出さない (コンボを壊さない。本家も空中の
      // 押し出しは地上ほど強くない)。1v1 のペアで判定する。
      {
          const [pa, pb] = state.fighters;
          if (pa && pb) {
              const solid = (f) => f.stocks > 0 && f.respawn <= 0 && f.grounded && !f.ledge &&
                  f.grabbedBy == null && f.swallowed == null && f.grabbing == null &&
                  f.throwAnim == null && !f.cargo && f.commandGrab?.target == null &&
                  f.downed <= 0 && f.buried <= 0 && f.crumple <= 0;
              if (solid(pa) && solid(pb)) {
                  const ox = Math.min(pa.x + pa.w, pb.x + pb.w) - Math.max(pa.x, pb.x);
                  const oy = Math.min(pa.y + pa.h, pb.y + pb.h) - Math.max(pa.y, pb.y);
                  if (ox > 0 && oy > 0) {
                      const push = ox / 2;
                      const aLeft = pa.x + pa.w / 2 < pb.x + pb.w / 2;
                      if (aLeft) {
                          pa.x -= push;
                          pb.x += push;
                      }
                      else {
                          pa.x += push;
                          pb.x -= push;
                      }
                  }
              }
          }
      }
      fighterUpdateProjectiles(state);
      // 王冠の落とし物 (本家 Crownerang): 落下・着地・拾う・12 秒で頭に戻る・崖外で消滅。
      fighterUpdateCrownItems(state);
      // スティーブの設置物 (本家 §1-§4): トロッコ・TNT・ブロック・作業台の更新。
      fighterUpdateSteveEntities(state, inputs);
      // 虫眼鏡ダメージ (CAMERA §33 / C3): 画面外 (カメラ境界の外) にいる間 1.2%/秒 (1v1)。
      // カメラ式は UI と同じ (2人の中点・距離ズーム・クランプ)。150% で止まる (本家)。
      // 復活中・ストック 0・決着後・カウントダウン中は対象外。
      if (!state.over && state.finishing <= 0 && state.countdown <= 0) {
          const fa = state.fighters[0], fb = state.fighters[1];
          const lmx = (fa.x + fa.w / 2 + fb.x + fb.w / 2) / 2;
          const lmy = (fa.y + fa.h / 2 + fb.y + fb.h / 2) / 2;
          const ldist = Math.hypot(fa.x - fb.x, (fa.y - fb.y) * 0.7);
          const lscale = Math.min(1.45, Math.max(0.95, 1.38 - ldist * 0.0004));
          const lcamX = Math.min(960, Math.max(320, lmx));
          const lcamY = Math.min(460, Math.max(280, lmy));
          const halfW = 640 / lscale, halfH = 360 / lscale;
          for (const f of state.fighters) {
              if (f.stocks <= 0 || f.respawn > 0 || f.damage >= 150)
                  continue;
              const ccx = f.x + f.w / 2, ccy = f.y + f.h / 2;
              const off = ccx < lcamX - halfW || ccx > lcamX + halfW || ccy < lcamY - halfH || ccy > lcamY + halfH;
              if (off)
                  f.damage = Math.min(150, f.damage + 1.2 * FIGHTER_STEP);
          }
      }
      // ---- サドンデス (制限時間切れ) ----
      // 時間切れの勝敗判定 (仕様編 §2: 本家はストック差 → ダメージ差 → 同点のみサドンデス。
      // 旧コードは無条件サドンデスだった)。勝者が決まれば決着 KO と同じ 1 秒の間
      // (finishing + slowmo) を置いて "GAME!" になる。timeoutWin は UI の「時間切れ」表示用。
      if (!state.over && state.finishing <= 0 && state.timeLimit > 0 && !state.suddenDeath && state.fightTime >= state.timeLimit) {
          const [a, b] = state.fighters;
          const leader = a.stocks !== b.stocks ? (a.stocks > b.stocks ? a : b)
              : a.damage !== b.damage ? (a.damage < b.damage ? a : b) : null;
          if (leader) {
              state.winner = leader.id;
              state.timeoutWin = true;
              state.finishing = 1.0;
              state.finishingFrame = state.frame;
              state.slowmoT = 1.0;
          }
          else {
              state.suddenDeath = true;
              state.suddenDeathT = 0;
              // ブラストゾーンはここから徐々に縮む (下のスクリーンシュリンクで 1.0 → 0.72)。
              state.blastScale = 1;
              state.bobOmbNextT = SUDDEN_DEATH_BOBOMB_FIRST_S;
              // S-SD5: サドンデスでは全員が 1 ストック・300% になる (本家: 1 ストック勝負。
              // 先に当てた方が勝ち)。ストックを 1 にしないと、サドンデス中の撃墜で復活して
              // 試合が続いてしまう。
              for (const f of state.fighters) {
                  if (f.stocks > 0) {
                      f.damage = 300;
                      f.stocks = 1;
                  }
              }
              state.shake = 1;
              state.shakeKind = "large";
          }
      }
      // サドンデスの進行: スクリーンシュリンク + ボブ-omb (本家 §3 / CAMERA §33)。
      if (state.suddenDeath && !state.over && state.finishing <= 0) {
          state.suddenDeathT += FIGHTER_STEP;
          // スクリーンシュリンク (CAMERA §33 / C17): スクイッドシスターズの数値 (660F) を
          // xcord のステージ幅に合わせて 6 秒 (360F。仮置き 300〜400F) に短縮。
          // カメラ側も blastScale に連動してズームインする (UI の Screen Shrink)。
          state.blastScale = Math.max(0.72, 1 - 0.28 * Math.min(1, state.suddenDeathT / 6));
          // ボブ-omb: 本家 Ultimate はズーム完了 (660F = 11 秒) + 14 秒後 (開始 25 秒) に初落下し、以後 5 秒ごと (本家は繰り返し落下)。
          if (state.suddenDeathT >= state.bobOmbNextT) {
              state.bobOmbNextT += 5;
              state.bobOmbSpawned = true;
              if (!state.bobOmb) {
                  const main = fighterMainPlatform(state);
                  const bx = main.x + 80 + ((state.frame * 7919) % Math.max(1, main.w - 160));
                  state.bobOmb = { x: bx, y: -60, vy: 0 };
              }
          }
          if (state.bobOmb) {
              const b = state.bobOmb;
              b.vy += FIGHTER_GRAVITY * FIGHTER_STEP;
              b.y += b.vy * FIGHTER_STEP;
              const main = fighterMainPlatform(state);
              if (b.y >= main.y && b.x >= main.x && b.x <= main.x + main.w) {
                  fighterExplodeBobOmb(state, b);
                  state.bobOmb = null;
              }
              else if (b.y > 1200) {
                  // ステージを外れて落下した (爆発しない)
                  state.bobOmb = null;
              }
          }
      }
      // ステージの環境効果 (風・コンベア)。カウントダウン中はここまで来ない
      // (上の early return) ため、カウントダウン中にファイターは流されない。
      fighterApplyStageEffects(state);
      state.hitEvents.length = Math.min(state.hitEvents.length, 12);
      // ---- 体力制 (O-HP) ----
      // HP を damage と同期し (復活時の damage=0 リセットも含む)、HP が 0 に
      // なったら撃墜する。場外 KO ブロック (仕様ラウンドの範囲) は直接触らない
      // ため、ブラスト左端の外へ送って既存の場外 KO 経路で撃墜させる
      // (次のティックの場外 KO ブロックで stocks-1・復活まで処理される)。
      // 同時 KO の場合 (このティックに決着が付いた) は本家 §42 通りサドンデスへ。
      // サドンデス中は体力制 KO をしない (ブラスト KO のみ。体力制サドンデスの
      // 本家仕様は未確認のため。HUD の HP は 0 のままになる点も含め既知の制限)。
      if (state.staminaHp > 0 && !state.over) {
          const st = fighterGetStage(state.stageId);
          const bs = state.blastScale;
          const bcx = st.width / 2;
          const bl = bcx + (st.blast.left - bcx) * bs;
          for (const f of state.fighters) {
              f.hp = Math.max(0, state.staminaHp - f.damage);
              if (f.hp > 0 || f.stocks <= 0 || f.respawn > 0 || state.suddenDeath)
                  continue;
              if (state.finishing > 0) {
                  // このティックに決着が付いた同時 KO ならサドンデスへ (本家 §42)。
                  // それ以外 (決着後 1 秒の finishing 中) は % 制と同じく場外 KO 無効。
                  if (state.finishingFrame === state.frame && f.stocks <= 1) {
                      fighterStartSuddenDeathFromSimultaneousKO(state, f);
                  }
                  continue;
              }
              f.x = bl - f.w - 1;
              f.vx = -1000;
              f.vy = 0;
          }
      }
  }
  /**
   * 実時間を固定ステップに分割して進める。
   * @param dtMs 前フレームからの経過ミリ秒 (タブ復帰時などの巨大な値は丸める)
   * @returns 実行したステップ数
   */
  function fighterStepMatch(state, dtMs, inputs, maxSteps = 6) {
      if (state.over)
          return 0;
      if (state.slowmoT > 0)
          state.slowmoT = Math.max(0, state.slowmoT - dtMs / 1000);
      const scale = state.slowmoT > 0 ? 0.35 : 1;
      const clamped = (Math.max(0, Math.min(120, dtMs)) / 1000) * scale;
      let remaining = clamped;
      let steps = 0;
      while (remaining >= FIGHTER_STEP && steps < maxSteps) {
          fighterTickOnce(state, inputs);
          remaining -= FIGHTER_STEP;
          steps += 1;
          if (state.over)
              break;
      }
      // リプレイ記録 (138): 入力ペア＋進んだティック数を append する。
      // 0 ティック進まなかった呼び出しは再現に寄与しないため記録しない。
      // 入力はコピーする (呼び出し側が同じオブジェクトを使い回すため)。
      if (state.recording && steps > 0) {
          state.replayFrames.push({ a: { ...inputs[0] }, b: { ...inputs[1] }, n: steps });
      }
      return steps;
  }
  /** 描画側でイベントを消費する (多重表示を防ぐ)。受け身 (techs) もここで返す。
      UI は ev.techs を読んで受け身の演出 (フラッシュ等) を描く。f.techFlash /
      f.techKind でも同じ情報が読める。 */
  function fighterDrainEvents(state) {
      const hits = state.hitEvents.slice();
      const kos = state.koEvents.slice();
      const breaks = state.shieldBreaks.slice();
      const techs = state.techEvents.slice();
      state.hitEvents.length = 0;
      state.koEvents.length = 0;
      state.shieldBreaks.length = 0;
      state.techEvents.length = 0;
      return { hits, kos, breaks, techs };
  }
  const FIGHTER_CPU_PROFILE = {
      easy: { react: 0.28, aggro: 0.35, jumpChance: 0.2, shieldChance: 0.05 },
      normal: { react: 0.16, aggro: 0.6, jumpChance: 0.4, shieldChance: 0.18 },
      hard: { react: 0.08, aggro: 0.85, jumpChance: 0.6, shieldChance: 0.35 },
  };
  /** 試合ごとの CPU の思考状態。MatchState をキーにするので試合が終われば破棄される。 */
  const cpuBrains = new WeakMap();
  function fighterGetCpuBrain(state, self) {
      let per = cpuBrains.get(state);
      if (!per) {
          per = new Map();
          cpuBrains.set(state, per);
      }
      let b = per.get(self.id);
      if (!b) {
          b = { mode: "wait", modeUntil: 0, lastAction: "none", sameStreak: 0, shieldUntil: 0, shuffleDir: 1, defendRoll: false, defendSpot: false, defendAirDodge: false, parryAttempt: false, parryFor: null, edgeguard: false, grabAt: -10, grabThrowDir: null, grabPummels: 0, crouchUntil: 0, lastAttackAt: -10, modeKey: null, modeMistake: false, decisionDelayUntil: 0, prevFoeAttack: false, ledgeChoice: null, ledgeActAt: 0, smashSeq: null, techDir: null, specialCooldownUntil: 0 };
          per.set(self.id, b);
      }
      return b;
  }
  /** 復帰の着地予測 (§37): 現在の速度 (ドリフトなし) で主足場の高さまで落ちたときの
      x と、そこまでの時間 (秒) を返す。すでに足場より下にいる場合は landed=false と
      して返す (落下だけでは着地できない)。CPU の復帰判断で使う。 */
  function fighterPredictLanding(state, self) {
      const stage = fighterGetStage(state.stageId);
      const plat = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
      const ch = (0, fighterGetCharacter)(self.charId);
      const grav = FIGHTER_GRAVITY * ch.gravity;
      const maxFall = FIGHTER_MAX_FALL * ch.fallSpeed;
      let vy = self.vy, y = self.y + self.h, x = self.x + self.w / 2;
      let t = 0;
      // すでに足場より下: 落下では戻れない (ジャンプ・上Bが要る)。
      if (y > plat.y)
          return { x, t: 0, landed: false };
      while (t < 3 && y < plat.y) {
          vy = Math.min(maxFall, vy + grav * FIGHTER_STEP);
          y += vy * FIGHTER_STEP;
          x += self.vx * FIGHTER_STEP;
          t += FIGHTER_STEP;
      }
      return { x, t, landed: y >= plat.y };
  }
  function fighterCpuInputWithProfile(state, self, p, t, levelNum = 5) {
      const foe = state.fighters.find((f) => f.id !== self.id);
      if (!foe || state.over)
          return FIGHTER_EMPTY_INPUT;
      const brain = fighterGetCpuBrain(state, self);
      // k = 0 (Lv1) → 1 (Lv9)。判断の速さ・ミスの多さ・守りのうまさをここから決める。
      const k = (levelNum - 1) / 8;
      const pace = 1.35 - 0.6 * k; // モード持続時間の倍率 (低レベルほど長くボーッとする)
      const stage = fighterGetStage(state.stageId);
      const cx = self.x + self.w / 2;
      const dx = foe.x + foe.w / 2 - cx;
      const dy = foe.y - self.y;
      const dist = Math.abs(dx);
      const dir = dx > 0 ? 1 : -1;
      const centerX = stage.width / 2;
      const away = Math.abs(cx - centerX) > 520;
      const input = { ...FIGHTER_EMPTY_INPUT };
      // ---- 復帰は最優先・反応ゲートを通さない (場外でボーッとして死なないように) ----
      // 到達計算 (§37): 旧仕様は「場外にいれば毎ティック jump」を出し続けて二段ジャンプを
      // 即連打消費し、逆に真上に高く吹っ飛ぶと条件を満たさず y>432 になるまで何もしなかった。
      // 新仕様は着地予測で「ドリフトだけで届くか」「跳ぶ必要があるか」を見て、必要なとき
      // だけジャンプ・上Bを使う。
      const platMain = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
      // 崖つかまり中は復帰しない (崖にいるファイターは足が足場より下にあるため、
      // fighterPredictLanding が landed=false を返して willMiss になり、誤って復帰分岐が
      // 発火して崖分岐に届かなくなる。崖つかまりは安全なため復帰の対象外)。
      // ---- ヒットストゥンキャンセルの空中回避 (本家 §1): 吹っ飛びで横ブラストへ
      // 向かっているとき、無方向の空中回避でヒットストゥンを解除し、横の勢いを殺す。
      // 旧仕様の受け身分岐は 260px 以内ならシールドを押し、方向付きの空中回避に
      // なって場外へ 1000px も飛んで自滅した (ヨッシー L1)。ニュートラル回避は
      // その場で止まるため、ステージを飛び越えない。解除後は復帰分岐がジャンプ・
      // 上Bで戻る。受け身の直前 (11F以内) には押さない (受け身が優先される)。
      if (!self.grounded && !self.ledge && self.tumble && self.hitstun > 0 && self.tumbleT >= 40 / 60 && !self.airDodgeUsed) { // 40F: 本家ヒットストゥンキャンセル (旧 13F は早すぎた)
          const tts = fighterTimeToSurface(self, state);
          // ブラストまでの時間 (直線近似。バルーンで減速するため実際はもう少し長い)。
          const blastX = self.vx > 0 ? stage.blast.right : stage.blast.left;
          const distToBlast = self.vx > 0 ? blastX - cx : cx - blastX;
          const timeToBlast = Math.abs(self.vx) > 0 ? distToBlast / Math.abs(self.vx) : Infinity;
          // 横に速く飛んでいて、ヒットストゥンが終わる前にブラストへ届く場合だけ回避する。
          if (Math.abs(self.vx) > 300 && timeToBlast < self.hitstun && tts > 11 / 60) {
              input.shield = true; // 無方向 = ニュートラル空中回避 (勢いを殺すだけ)
              brain.techDir = null;
              brain.smashSeq = null;
              // このティックは方向を付けない (復帰分岐のドリフト方向が付くと方向回避に
              // なって 1000px も飛ぶ)。ニュートラル回避だけを出して即返す。
              return input;
          }
      }
      // ---- 受け身 (本家 §5 / T-4): タンブル中に地面・壁が近ければシールドを押す ----
      // 長押し受け身 (T-2) があるため、シールドを押したままにすると着地で受け身が取れる。
      // ヒットストップ中に押した分は T-1 の予約になる。復帰分岐より前に置く
      // (壁受け身で跳ね返ってから復帰するため)。シールドだけを足し、ジャンプ・上Bの
      // 判断は復帰分岐が続けて行う (早期 return にも載る)。
      if (!self.grounded && !self.ledge && (self.tumble || self.hitstun > 0)) {
          // 受け身は衝突の直前 (11F以内) にだけシールドを押す。早すぎるとシールドが
          // 空中回避 (ヒットストゥンキャンセル) になって場外へ飛んで死ぬ: ヨッシーの
          // 空中回避は横 107F・落下せず 1000px も進むため、ステージを飛び越えて
          // 自滅する (2026-11-17 の CPU 復帰プローブで確認)。fighterTimeToSurface は主足場の
          // 地面・壁・天井までの時間で、エンジンが空中回避の判定に使うのと同じ関数・
          // 同じ 11F 境界のため、ここで押せば回避にならず受け身の予約になる。
          const tts = fighterTimeToSurface(self, state);
          const nearSurface = tts <= 11 / 60;
          // fighterTimeToSurface は一方通行の足場の着地も見るため、別途の nearOneWay は不要
          // (旧仕様の 60px マージンはエンジンの受け身判定と一致せず、足場の手前で
          // シールドを押して方向付き空中回避になる原因だった)。
          if (nearSurface) {
              input.shield = true;
              // CPU-13 受け身の択: 相手から離れる方向へ転がる (その場受け身は減らす)。
              // レベル依存の確率で転がりを選ぶ (Lv1 約 40% → Lv9 約 90%)。決めた択は
              // 受け身が取れるまで保持する (毎ティック振り直さない)。方向は関数の最後で
              // 改めて載せる (モードの移動入力で上書きされないように)。スマッシュの入力列は
              // 受け身を優先して消す (吹っ飛び中にスマッシュは出ない)。
              // ただし表面まで 5F より遠いときは転がらない (その場受け身): 11F 以内の
              // 判定でも、漂って足場を外すとシールドが空中回避になり、転がり方向が
              // 付いて方向回避で場外へ飛ぶ (ボウザー L4)。5F 以内なら確実に着地する。
              if (brain.techDir == null) {
                  const rollP = tts <= 5 / 60 ? 0.4 + 0.5 * k : 0;
                  if (Math.random() < rollP) {
                      // 70% は相手から離れる方向、30% はランダム。
                      brain.techDir = Math.random() < 0.7 ? (dir > 0 ? -1 : 1) : (Math.random() < 0.5 ? -1 : 1);
                  }
                  else {
                      brain.techDir = 0;
                  }
              }
              brain.smashSeq = null;
          }
          else {
              brain.techDir = null;
          }
      }
      else {
          brain.techDir = null;
      }
      // CPU-11 SDI (本家 §9): ヒットストップ中はステージの方向へ SDI を保持する
      // (生存 SDI)。旧仕様は 8 方向を 4F ごとに回す「四半円回し」だったが、円を
      // 描くため正味の移動がほぼ 0 になり、生存に寄与しなかった。方向を保持し続けると
      // 1 ヒットストップで最大 12px ずれる (本家と同じ)。横はステージ中央へ、
      // 縦は足場より下で落下中なら上へ (下ブラストから逃げる)。上に吹っ飛ばされた
      // ときは縦 SDI を入れない (上ブラストへ近づくため)。
      // 受け身のシールドは上の tech 分岐で既にセット済みのため残す。
      if (self.hitlag > 0 && self.diPending && !self.sdiBlocked) {
          const towardCenter = cx < platMain.x + platMain.w / 2;
          const belowTop = self.y + self.h > platMain.y;
          input.left = !towardCenter;
          input.right = towardCenter;
          input.up = belowTop && self.vy > 0;
          input.down = false;
          return input;
      }
      if (!self.grounded && !self.ledge) {
          const land = fighterPredictLanding(state, self);
          const edgeDist = cx < platMain.x ? platMain.x - cx : cx > platMain.x + platMain.w ? cx - (platMain.x + platMain.w) : 0;
          // ドリフトで届く横速度の上限 (横入力を押し続けたときの最大横速度)。
          const maxAirX = FIGHTER_WALK_SPEED * (0, fighterGetCharacter)(self.charId).airSpeed;
          // 落下で着地できるか (予測着地が足場の上か)。届かない場合は復帰が必要。
          const willMiss = !land.landed || land.x < platMain.x - 20 || land.x > platMain.x + platMain.w + 20;
          const mustRecover = away || willMiss || (self.y > stage.height * 0.6 && self.jumpsLeft === 0);
          if (mustRecover) {
              brain.mode = "recover";
              // CPU-6 崖狙い復帰: 足場より下にいるときは最寄りの崖へ (崖つかみ)。
              // 上にいるときは中央へ (足場の上に着地)。旧仕様は常に中央へ向かうため、
              // 崖の下から真横に進んで崖つかみ判定を逃していた。
              const belowTop = self.y + self.h > platMain.y;
              let toward;
              if (belowTop) {
                  const dLeft = Math.abs(cx - platMain.x);
                  const dRight = Math.abs(cx - (platMain.x + platMain.w));
                  const edgeX = dLeft <= dRight ? platMain.x : platMain.x + platMain.w;
                  toward = edgeX > cx ? 1 : -1;
              }
              else {
                  toward = cx < platMain.x + platMain.w / 2 ? 1 : -1;
              }
              // 足場の真下にいるときは上Bを出さない (足場の裏にぶつかる)。まず最寄りの
              // 崖へドリフトしてから上Bを出す。
              const underPlatform = cx > platMain.x && cx < platMain.x + platMain.w && self.y + self.h > platMain.y;
              // CPU-7 頂点上B: 上Bは頂点付近か落下中で出す。上昇中 (vy <= -100) に出すと
              // 上Bの上昇速度が打ち上げ速度より遅く高さを失う。ただしブラスト間際で
              // 待てないときは即出す (足がブラスト底から 150px 以内で、上昇も遅いときだけ。
              // ジャンプ直後の高速上昇中は待つ — 上Bで上昇を潰すと届かなくなる)。
              const tooLow = self.y + self.h > stage.blast.bottom - 150 && self.vy > -200;
              const upBReady = self.vy > -100 || tooLow;
              // CPU-8 壁ジャンプ: 壁に張り付いていて壁ジャンプ可のキャラなら、ジャンプを
              // 押すと壁ジャンプが出る (二段ジャンプを消費しない)。上Bより先に使う。
              const charDef = (0, fighterGetCharacter)(self.charId);
              const touchingWall = (() => {
                  if (self.grounded || !charDef.canWallJump)
                      return false;
                  for (const p of stage.platforms) {
                      if (p.oneWay)
                          continue;
                      const overlapY = self.y + self.h > p.y + 4 && self.y < p.y + p.h - 4;
                      if (!overlapY)
                          continue;
                      if (self.x + self.w >= p.x - 2 && self.x + self.w <= p.x + 10)
                          return true;
                      if (self.x <= p.x + p.w + 2 && self.x >= p.x + p.w - 10)
                          return true;
                  }
                  return false;
              })();
              // CPU-8 テザー (サムス): 崖の射程 (横 220px・下 160px) に入っていて崖の
              // 方向を向いていれば、つかみを押してテザーで崖をつかむ。上Bより優先する。
              const tetherRange = self.charId === "samus" && !self.tether && self.tetherUsed < 3 &&
                  self.y > platMain.y - 24 && self.y < platMain.y + 160 &&
                  ((self.facing === -1 && Math.abs(cx - platMain.x) < 200) ||
                      (self.facing === 1 && Math.abs(cx - (platMain.x + platMain.w)) < 200));
              // ドリフトだけで届く見込みがある (着地予測までの時間×最大横速度で届く) なら
              // ジャンプせず、足場のほうへ横入力だけ続ける (二段ジャンプを温存する)。
              const driftEnough = land.landed && edgeDist <= Math.max(0, maxAirX * land.t) * 0.9;
              // ヒットストゥン中はジャンプ・上B・つかみのエッジ入力が効かず、押しても
              // バッファ (0.15 秒) が切れてヒットストゥン終了後に跳べなくなる (L4 の死因)。
              // ヒットストゥン中はドリフトだけし、エッジ入力は終了後に限定する。
              if (self.hitstun > 0) {
                  input.left = toward < 0;
                  input.right = toward > 0;
              }
              else if (tetherRange) {
                  input.grab = true;
                  input.left = toward < 0;
                  input.right = toward > 0;
              }
              else if (touchingWall && upBReady && self.jumpsLeft <= 0) {
                  // 壁ジャンプは二段ジャンプが残っていないときの無料の上昇 (上Bの温存)。
                  // 壁から離れる方向へ跳ぶため、その後は toward へドリフトして崖をつかむ。
                  input.jump = true;
                  input.left = toward < 0;
                  input.right = toward > 0;
              }
              else if (driftEnough) {
                  input.left = toward < 0;
                  input.right = toward > 0;
              }
              else if (self.jumpsLeft > 0 && self.vy > -100) {
                  // 頂点付近か落下中で、ドリフトだけでは届かない: ジャンプを 1 回だけ使う。
                  // 上昇中 (vy <= -100) は頂点まで待ってから跳ぶ (無駄跳びをしない)。
                  input.jump = true;
                  input.left = toward < 0;
                  input.right = toward > 0;
              }
              else if (self.jumpsLeft > 0) {
                  // 上昇中: 横入力で寄せながら頂点を待つ。
                  input.left = toward < 0;
                  input.right = toward > 0;
              }
              else if (!underPlatform && self.jumpsLeft <= 0 && edgeDist > 100 && belowTop && (self.charId === "fox" || self.charId === "falcon" || self.charId === "ganondorf") && t >= (brain.specialCooldownUntil ?? 0)) {
                  // 横Bで横の間合いを詰める (196Z3 項目14)。フォックス・ファルコン・
                  // ガノンの横Bは横復帰。ジャンプを使い切って崖まで横に遠いときに使う。
                  // 横Bで崖へ寄せ、届いたら上Bで上がる。クールダウンで連発を防ぐ。
                  input.special = true;
                  input.left = toward < 0;
                  input.right = toward > 0;
                  brain.specialCooldownUntil = t + 1.5;
              }
              else if (self.charId === "yoshi" && belowTop && self.jumpsLeft <= 0 && self.vy > 0 && t >= (brain.specialCooldownUntil ?? 0)) {
                  // 下Bで上に跳ぶ (196Z3 項目14)。ヨッシーボムは F7 で小さく跳ぶ (-434)。
                  // 崖の下で落ちているときに下Bで高さを稼ぐ。クールダウンで連発を防ぐ。
                  input.special = true;
                  input.down = true;
                  brain.specialCooldownUntil = t + 1.5;
              }
              else if (!underPlatform && upBReady) {
                  input.special = true;
                  input.up = true;
                  input.left = toward < 0;
                  input.right = toward > 0;
              }
              else {
                  // 足場の真下で上Bが出せない、または上昇中で上Bを待つ: 崖へドリフトする。
                  input.left = toward < 0;
                  input.right = toward > 0;
              }
              return input;
          }
      }
      if (brain.mode === "recover" && self.grounded) {
          brain.mode = "wait";
          brain.modeUntil = t + 0.4 * pace;
      }
      // ---- スマッシュ入力シーケンス (§37): はじき＋攻撃の 3 tick の列を出す。----
      // 旧仕様は CPU が方向を押し続けるだけで、はじき入力を作る経路がなくスマッシュが
      // 撃てなかった (ダッシュ攻撃も同様)。シーケンス中は他の判断を通さない。
      // 崖をつかんだらシーケンスを消す (崖上でスマッシュは出ない)。
      if (self.ledge)
          brain.smashSeq = null;
      if (brain.smashSeq) {
          const sq = brain.smashSeq;
          if (sq.step === 0) {
              // 方向を 1 tick 押す (はじきの押下エッジ)。
              if (sq.dir === "side") {
                  input.left = dir < 0;
                  input.right = dir > 0;
              }
              else if (sq.dir === "up")
                  input.up = true;
              else
                  input.down = true;
              sq.step = 1;
          }
          else if (sq.step === 1) {
              // 離す 1 tick (はじきの離脱エッジ。ここで flickDir が立つ)。何も押さない。
              sq.step = 2;
          }
          else {
              // はじき直後に攻撃 (無方向ではじきの対象方向のスマッシュが出る。
              // カズヤの下スマッシュは魔神拳になるため方向付きで出す)。
              input.attack = true;
              if (self.charId === "kazuya" && sq.dir === "down")
                  input.down = true;
              brain.smashSeq = null;
              brain.lastAttackAt = t;
          }
          return input;
      }
      // ---- 崖分岐 (§37): 崖つかまり中の入力はレベルで択を使い分ける。----
      // 旧仕様は fighterCpuInputWithProfile に ledge 分岐がなく、崖つかまり中の CPU は通常モードの
      // 副作用 (待機モードのランダムな前後ステップで崖から落ちる等) でしか動かなかった。
      // 崖ジャンプはここでしか出ない。
      if (self.ledge) {
          // 19F の崖つかみアニメ中は入力できない (engine がロックする)。
          if (self.ledgeAnimT > 0)
              return input;
          if (!brain.ledgeChoice) {
              // 択を決める。高レベルほど崖ジャンプ・崖ロールを使い、低レベルは崖上がりが多い。
              const r = Math.random();
              const jumpP = 0.05 + 0.2 * k;
              const rollP = 0.05 + 0.15 * k;
              const attackP = 0.2 - 0.05 * k;
              // 択の区間は合計 1.00 に正規化する (§38: 旧式は climb 0.45 + attack + roll + jump
              // = 1.10 で jump の実効確率が 15% だった。climb は残りで決める。
              // Lv9: climb 0.40 / attack 0.15 / roll 0.20 / jump 0.25)。
              const climbP = 1 - jumpP - rollP - attackP;
              brain.ledgeChoice = r < climbP ? "climb" : r < climbP + attackP ? "attack" : r < climbP + attackP + rollP ? "roll" : r < climbP + attackP + rollP + jumpP ? "jump" : "climb";
              // レベルで待つ時間を変える (低レベルほど様子見が長い)。自動崖落ち (6.5 秒 / 100% 以上で 5 秒)
              // より前に動く。
              brain.ledgeActAt = t + (0.5 - 0.35 * k) * (0.5 + Math.random());
          }
          if (t < brain.ledgeActAt)
              return input; // 様子見 (何もしない)
          const choice = brain.ledgeChoice;
          brain.ledgeChoice = null;
          // 崖上がりは内側方向、崖ロールはシールド、崖攻撃は攻撃、崖ジャンプはジャンプ。
          const inward = self.ledge.side === -1 ? 1 : -1;
          if (choice === "climb") {
              input.left = inward < 0;
              input.right = inward > 0;
          }
          else if (choice === "attack") {
              input.attack = true;
          }
          else if (choice === "roll") {
              input.shield = true;
          }
          else {
              input.jump = true;
          }
          return input;
      }
      brain.ledgeChoice = null; // 崖を離れたら択を消す
      // ---- 反応遅延: 新しい脅威にはレベル依存で遅れて反応する (§37) ----
      // 旧仕様は sin 波 (noise = sin(t*3.1 + id*1.7)) で周期約 2.03 秒の決定論的な波を
      // 作り、Lv5 では約 27% の時間 EMPTY_INPUT を返して棒立ちになっていた。
      // 新仕様は「相手の攻撃開始」を検知した瞬間に反応遅延を設定し、その間は
      // モード切替と守り割り込みだけ遅らせる。現在の行動は続けるため「凍らない」。
      // 反応遅延はレベル依存 (Lv1 約 0.26s = 31F、Lv5 約 0.17s = 20F、Lv9 約 0.08s = 10F)。
      // 完璧なフレーム反応はしない (高レベルでも遅延あり)。
      const reactDelay = 0.26 - 0.18 * k;
      const foeAttacking = !!foe.attack;
      if (foeAttacking && !brain.prevFoeAttack && dist < 300) {
          brain.decisionDelayUntil = Math.max(brain.decisionDelayUntil, t + reactDelay);
      }
      brain.prevFoeAttack = foeAttacking;
      // ---- つかみ中 (CPU-9): 投げの判断。旧仕様はつかみ中の分岐がなく、CPU は
      // 相手をつかんだままパンメルを繰り返すかランダムな攻撃を出し、相手が
      // マッシュで抜けるまで投げなかった。ここで投げの方向を決めて投げる。
      // 低% は下投げ (コンボ始動)、高% は最寄りの崖へ (撃墜)、相手が上にいれば
      // 上投げ (対空)。投げる前に低% なら 1 回だけパンメルする。DK は前投げが
      // 担ぎ移行になるため、撃墜は後ろ投げにする。
      if (self.grabbing) {
          // 投げモーション中は入力を待つ (モーションが終わるまで投げは出ない)。
          if (self.throwAnim)
              return input;
          const victim = state.fighters.find((o) => o.id === self.grabbing);
          if (victim && victim.grabbedBy === self.id) {
              if (brain.grabAt < 0 || brain.grabThrowDir == null) {
                  brain.grabAt = t;
                  brain.grabPummels = 0;
                  // 撃墜% なら最寄りの崖へ、相手が上にいれば上投げ、それ以外は下投げ。
                  const vdx = victim.x + victim.w / 2 - cx;
                  const vdy = victim.y - self.y;
                  if (victim.damage >= 90) {
                      const edgeDir = cx < platMain.x + platMain.w / 2 ? -1 : 1; // 最寄りの崖の方向
                      const fwd = edgeDir === self.facing ? "f" : "b";
                      brain.grabThrowDir = self.charId === "donkeyKong" && fwd === "f" ? "b" : fwd;
                  }
                  else if (vdy < -60) {
                      brain.grabThrowDir = "u";
                  }
                  else {
                      brain.grabThrowDir = "d";
                  }
              }
              const held = t - brain.grabAt;
              const throwDir = brain.grabThrowDir;
              // 低% でまだパンメルしていなければ、0.15 秒後に 1 回だけパンメルする。
              if (victim.damage < 50 && brain.grabPummels < 1 && held > 0.15) {
                  brain.grabPummels += 1;
                  input.attack = true; // 無方向の攻撃 = パンメル
                  return input;
              }
              // 0.3 秒経ったら投げる (相手のマッシュ抜けより前に)。
              if (held > 0.3 && throwDir) {
                  input.attack = true;
                  if (throwDir === "u")
                      input.up = true;
                  else if (throwDir === "d")
                      input.down = true;
                  else if (throwDir === "f") {
                      input.left = self.facing < 0;
                      input.right = self.facing > 0;
                  }
                  else {
                      input.left = self.facing > 0;
                      input.right = self.facing < 0;
                  }
                  brain.grabAt = -10;
                  brain.grabThrowDir = null;
                  brain.lastAttackAt = t;
                  return input;
              }
              // 投げるまでの間は相手を保持する (何もしない)。
              return input;
          }
          brain.grabAt = -10;
          brain.grabThrowDir = null;
      }
      else {
          brain.grabAt = -10;
          brain.grabThrowDir = null;
      }
      // ---- 守りの割り込み: 相手の攻撃に反応してシールド／ロール／ジャンプで逃げる ----
      // 反応遅延中 (新しい脅威に反応する前) は割り込まない。
      if (brain.mode !== "defend" && brain.mode !== "recover" &&
          self.hitstun <= 0 && !self.attack &&
          foe.attack && foe.attack.t > reactDelay && dist < 170 &&
          t >= brain.decisionDelayUntil &&
          Math.random() < 0.02 + p.shieldChance * 0.45) {
          brain.mode = "defend";
          brain.modeUntil = t + (0.25 + Math.random() * 0.35) * pace;
          // CPU-3 スポット回避: 地上で相手の攻撃に反応したとき、ロールではなく
          // その場回避を選ぶことがある (Lv1 約 10% → Lv9 約 30%)。スポット回避を
          // 選んだらロールはしない。
          brain.defendSpot = self.grounded && Math.random() < 0.1 + 0.2 * k;
          brain.defendRoll = !brain.defendSpot && Math.random() < 0.2 + p.dodgeChance;
          // CPU-2 意図的な空中回避: 空中で相手の攻撃に反応したとき、足場の上にいて
          // 着地できる場合だけ、ステージ中央への空中回避を選ぶ (場外では使わない。
          // 場外で回避すると自滅するため、復帰分岐に任せる)。
          brain.defendAirDodge = !self.grounded && !self.airDodgeUsed &&
              self.y + self.h <= platMain.y + 10 &&
              cx > platMain.x - 200 && cx < platMain.x + platMain.w + 200 &&
              Math.random() < 0.05 + 0.25 * k;
          brain.shieldUntil = brain.modeUntil;
      }
      // ---- モード決定 (期限切れのときだけ。決めたらその間はその行動を続ける) ----
      // 反応遅延中は切替だけ遅らせる (現在のモードを続ける。凍らない)。
      if (t >= brain.modeUntil && t < brain.decisionDelayUntil) {
          brain.modeUntil = brain.decisionDelayUntil;
      }
      if (t >= brain.modeUntil) {
          const r = Math.random();
          const chanceDist = foe.downed > 0 ? 320 : 260;
          // CPU-5 エッジガード: 相手が場外で復帰中なら、崖際で待つだけでなく攻撃に出る。
          // CPU が地上にいて、相手が崖の近く (200px 以内) で足場より下にいれば、
          // レベル依存の確率で崖際へ行って攻撃する (下強・下スマッシュで崖下を叩く)。
          const foeOffstage = !foe.grounded && !foe.ledge &&
              (foe.x + foe.w < platMain.x || foe.x > platMain.x + platMain.w || foe.y + foe.h > platMain.y);
          const foeNearEdge = foeOffstage &&
              Math.min(Math.abs(foe.x + foe.w / 2 - platMain.x), Math.abs(foe.x + foe.w / 2 - (platMain.x + platMain.w))) < 200 &&
              foe.y + foe.h > platMain.y - 100;
          if (!foeNearEdge)
              brain.edgeguard = false;
          if (foeNearEdge && self.grounded && Math.random() < 0.15 + 0.35 * k) {
              brain.mode = "attack";
              brain.modeUntil = t + 0.4 * pace;
              brain.edgeguard = true;
          }
          else if ((foe.hitstun > 0.12 || foe.downed > 0) && dist < chanceDist) {
              // 相手がのけぞっている・ダウンしている = チャンス。間合いを詰める
              // (T-4: ダウン中の相手は hitstun が 0 のため従来は見逃していた)。
              // ダウン中は追い続けるため、通常より遠く (320px) からでも近づく。
              brain.mode = "fighterApproach";
              brain.modeUntil = t + 0.5 * pace;
          }
          else if (t - brain.lastAttackAt < 0.5 * pace) {
              // 攻撃直後: 間を置く (攻めっぱなしにしない)
              brain.mode = r < 0.55 ? "retreat" : "wait";
              brain.modeUntil = t + (0.3 + Math.random() * 0.5) * pace;
              brain.shuffleDir = r < 0.5 ? 1 : -1;
          }
          else if (dist > 220) {
              brain.mode = r < 0.8 ? "fighterApproach" : "wait";
              brain.modeUntil = t + (0.4 + Math.random() * 0.6) * pace;
              brain.shuffleDir = r < 0.5 ? 1 : -1;
          }
          else if (dist > 110) {
              brain.mode = r < 0.55 ? "fighterApproach" : "wait";
              brain.modeUntil = t + (0.3 + Math.random() * 0.5) * pace;
              brain.shuffleDir = r < 0.5 ? 1 : -1;
          }
          else {
              // 攻撃間合い: 下がる／待つ／攻める。攻める確率は aggro で変わる
              // (Lv1 約 26% → Lv5 約 38% → Lv9 約 50%。残りは待つか下がる)
              // たまに予測シールド (相手が目の前にいるときにシールドを構える。人間もやる)。
              if (Math.random() < 0.12) {
                  brain.mode = "defend";
                  brain.modeUntil = t + (0.25 + Math.random() * 0.3) * pace;
                  brain.defendRoll = false;
                  brain.defendSpot = false;
                  brain.defendAirDodge = false;
                  brain.shieldUntil = brain.modeUntil;
              }
              else {
                  const attackP = 0.2 + 0.55 * p.aggro;
                  if (r < 0.3) {
                      brain.mode = "retreat";
                      brain.modeUntil = t + (0.25 + Math.random() * 0.4) * pace;
                  }
                  else if (r < 0.3 + (1 - attackP) * 0.7) {
                      brain.mode = "wait";
                      brain.modeUntil = t + (0.3 + Math.random() * 0.5) * pace;
                      brain.shuffleDir = r < 0.5 ? 1 : -1;
                  }
                  else {
                      brain.mode = "attack";
                      brain.modeUntil = t + 0.2;
                  }
              }
          }
      }
      // ---- モード別の行動 ----
      // ミスはモード突入時に 1 回だけ決める (§37)。ティック単位で判定すると向きが
      // 1 tick だけ反転して振り向きモーション (0.13 秒の潰れ) が頻発する。モード中は
      // 同じ向きを保つ。低レベルほどミスが多い (Lv1 約 24% → Lv9 約 2%)。
      if (brain.modeKey !== brain.mode) {
          brain.modeKey = brain.mode;
          brain.modeMistake = Math.random() < 0.24 * (1 - k) + 0.02;
          // CPU-10 しゃがみ: 様子見モードに入ったとき、25% の確率で 0.3〜0.7 秒しゃがむ
          // (高い攻撃をかわす・しゃがみキャンセルでふっとびを軽減する)。
          if (brain.mode === "wait") {
              brain.crouchUntil = Math.random() < 0.25 ? t + 0.3 + Math.random() * 0.4 : 0;
          }
          else {
              brain.crouchUntil = 0;
          }
      }
      const mistake = brain.modeMistake;
      switch (brain.mode) {
          case "fighterApproach": {
              const d = mistake ? -dir : dir;
              if (dist > 90) {
                  input.left = d < 0;
                  input.right = d > 0;
              }
              else {
                  brain.mode = "attack";
                  brain.modeUntil = t + 0.2;
              }
              if (dy < -70 && self.grounded && Math.random() < p.jumpChance * 0.02)
                  input.jump = true;
              if (!self.grounded && self.vy > 200 && self.jumpsLeft > 0 && dist > 90 && Math.random() < 0.03)
                  input.jump = true;
              // 横Bで間合いを詰める (196Z3 項目14)。地上・中距離でたまに横Bを使う。
              // 方向は接近方向と同じ (相手向き)。クールダウンで連発を防ぐ。
              if (self.grounded && dist >= 120 && dist <= 200 && t >= (brain.specialCooldownUntil ?? 0) && Math.random() < 0.02 + 0.03 * k) {
                  input.special = true;
                  input.left = d < 0;
                  input.right = d > 0;
                  brain.specialCooldownUntil = t + 1.5 + Math.random() * 1.5;
              }
              break;
          }
          case "wait": {
              // その場で待つ／ゆっくり前後する。攻撃はしない (様子見)。
              // CPU-10 しゃがみ: しゃがみ時間中は下を押し続ける (動かない)。
              if (self.grounded && t < brain.crouchUntil) {
                  input.down = true;
                  break;
              }
              if (Math.random() < 0.3) {
                  input.left = brain.shuffleDir < 0;
                  input.right = brain.shuffleDir > 0;
              }
              // 遠距離ではたまに飛び道具。横Bも使う (196Z3 項目14)。横Bは相手の方向へ。
              // クールダウンで連発を防ぐ。
              if (dist > 150 && dist < 420 && Math.random() < p.specialChance * 0.01) {
                  input.special = true;
                  if (t >= (brain.specialCooldownUntil ?? 0) && Math.random() < 0.2 + 0.3 * k) {
                      input.left = dir < 0;
                      input.right = dir > 0;
                      brain.specialCooldownUntil = t + 1.5 + Math.random() * 1.5;
                  }
              }
              break;
          }
          case "retreat": {
              input.left = dir > 0;
              input.right = dir < 0;
              break;
          }
          case "defend": {
              if (self.grounded) {
                  // CPU-4 パリィ: 相手の攻撃が判定中で近ければ、攻撃ごとに 1 回だけ
                  // パリィを試みる (シールドを離す)。成功すれば 5F のパリィ窓が開く。
                  // 失敗すればシールドを離した隙に被弾する (人間と同じリスク)。
                  // 反応遅延のため、速い攻撃には間に合わず遅い攻撃にだけ成功しやすい。
                  if (foe.attack) {
                      if (brain.parryFor !== foe.attack) {
                          brain.parryFor = foe.attack;
                          brain.parryAttempt = Math.random() < 0.03 + 0.15 * k;
                      }
                      if (brain.parryAttempt) {
                          const def = fighterAttackDefOf(foe, foe.attack.kind);
                          const atkF = foe.attack.t * 60;
                          if (atkF >= def.startupF && atkF < def.startupF + def.activeF && dist < 140) {
                              // シールドを離してパリィを狙う (このティックはシールドを張らない)。
                              input.shield = false;
                              brain.shieldUntil = 0;
                              brain.parryAttempt = false;
                              break;
                          }
                      }
                  }
                  input.shield = true;
                  brain.shieldUntil = Math.max(brain.shieldUntil, t + 0.1);
                  if (brain.defendSpot) {
                      // CPU-3 スポット回避: シールド + 下 (無方向) でその場回避。
                      input.down = true;
                  }
                  else if (brain.defendRoll) {
                      input.left = dir > 0;
                      input.right = dir < 0;
                  }
              }
              else if (brain.defendAirDodge && !self.airDodgeUsed) {
                  // CPU-2 意図的な空中回避: ステージ中央へ方向回避する (足場の上に着地する)。
                  input.shield = true;
                  input.left = cx > platMain.x + platMain.w / 2;
                  input.right = cx < platMain.x + platMain.w / 2;
                  brain.defendAirDodge = false;
              }
              else if (self.jumpsLeft > 0 && Math.random() < 0.3) {
                  input.jump = true;
                  input.left = dir > 0;
                  input.right = dir < 0;
              }
              break;
          }
          case "attack": {
              if (dist > 150) {
                  // 離されすぎたら攻撃せず詰め直す
                  brain.mode = "fighterApproach";
                  brain.modeUntil = t + 0.3 * pace;
                  break;
              }
              // CPU-5 エッジガード: 相手が崖の下で復帰中なら、下強・下スマッシュで崖下を叩く。
              // 下スマッシュは高% のときだけ (はじき＋攻撃のシーケンスで出す)。
              if (brain.edgeguard && dy > 30) {
                  if (foe.damage >= 80 && Math.random() < 0.1 + 0.3 * k) {
                      brain.smashSeq = { dir: "down", step: 0 };
                      brain.modeUntil = t + 0.1;
                  }
                  else {
                      input.attack = true;
                      input.down = true; // 下強
                      brain.lastAttackAt = t;
                      brain.mode = Math.random() < 0.5 ? "retreat" : "wait";
                      brain.modeUntil = t + (0.35 + Math.random() * 0.55) * pace;
                      brain.shuffleDir = Math.random() < 0.5 ? 1 : -1;
                  }
                  brain.edgeguard = false;
                  break;
              }
              if (self.attackCooldown > 0 || self.hitstun > 0 || self.attack)
                  break;
              // ダッシュ攻撃 (§37): 走行中 (runT > 0.05) は方向を押したまま攻撃を出すと
              // ダッシュ攻撃が出る。旧仕様は CPU が攻撃ボタンを押すときに方向を 30% の確率でしか
              // 添えず、走行中でもダッシュ攻撃にならなかった。速度項 (|vx| > 歩行速度) は
              // 2026-11-18 に除去: 地上攻撃直後は moveScale で vx が低く抑えられ、
              // 連続攻撃でダッシュ攻撃が横強に吸われるため (プレイヤー側と同じ理由)。
              if (self.runT > 0.05 && dist <= 150) {
                  input.attack = true;
                  input.left = dir < 0;
                  input.right = dir > 0;
                  brain.lastAttackAt = t;
                  brain.mode = Math.random() < 0.5 ? "retreat" : "wait";
                  brain.modeUntil = t + (0.35 + Math.random() * 0.55) * pace;
                  brain.shuffleDir = Math.random() < 0.5 ? 1 : -1;
                  break;
              }
              // スマッシュ (§37): 相手が高%・近距離のとき、はじき＋攻撃の入力シーケンスを組む。
              // レベルが高いほどスマッシュを使う (Lv1 約 5% → Lv9 約 30%)。相手が上にいれば
              // 上スマッシュ、たまに下スマッシュ、それ以外は横スマッシュ (相手の方向)。
              if (foe.damage >= 50 && dist < 120 && Math.random() < 0.05 + 0.25 * k) {
                  const sdir = dy < -80 ? "up" : (Math.random() < 0.15 ? "down" : "side");
                  brain.smashSeq = { dir: sdir, step: 0 };
                  // シーケンスの 3 tick の間はモードを切り替えない。
                  brain.modeUntil = t + 0.1;
                  break;
              }
              // 1 回だけ攻撃して、すぐ様子見／下がりへ。同じ行動の連打をしない。
              const r = Math.random();
              let action;
              if (dist < 60 && r < 0.12 + 0.1 * k)
                  action = "grab";
              else if (dist >= 40 && r < 0.5)
                  action = "special";
              else
                  action = "attack";
              if (action === brain.lastAction)
                  brain.sameStreak++;
              else {
                  brain.lastAction = action;
                  brain.sameStreak = 1;
              }
              if (brain.sameStreak >= 3) {
                  brain.mode = "wait";
                  brain.modeUntil = t + 0.5 * pace;
                  brain.lastAction = "none";
                  brain.sameStreak = 0;
                  break;
              }
              if (action === "grab")
                  input.grab = true;
              else if (action === "special") {
                  input.special = true;
                  // 横B・下Bの選択 (196Z3 項目14。本家: CPU も横B・下Bを使う。
                  // 旧仕様は NB (無方向) と上B (dy<-60) しか出さず、Lv9・15,000 サンプルで
                  // 横B・下Bが 0 回だった。状況で使い分け、クールダウンで連発を防ぐ)。
                  // 横B: 同じ高さ・中距離で間合いを詰める。下B: 近距離・地上で下B。
                  if (t >= (brain.specialCooldownUntil ?? 0)) {
                      if (dist >= 60 && dist <= 150 && Math.abs(dy) < 60 && Math.random() < 0.25 + 0.35 * k) {
                          input.left = dir < 0;
                          input.right = dir > 0;
                          brain.specialCooldownUntil = t + 1.5 + Math.random() * 1.5;
                      }
                      else if (self.grounded && dist < 90 && Math.abs(dy) < 50 && Math.random() < 0.15 + 0.25 * k) {
                          input.down = true;
                          brain.specialCooldownUntil = t + 1.5 + Math.random() * 1.5;
                      }
                      else if (dy < -60) {
                          input.up = true;
                      }
                  }
                  else if (dy < -60) {
                      input.up = true;
                  }
              }
              else {
                  input.attack = true;
                  if (Math.random() < 0.3) {
                      input.left = dir < 0;
                      input.right = dir > 0;
                  }
              }
              brain.lastAttackAt = t;
              // T-4: 相手がまだダウンしているなら追い続ける (ジャブ・ロックで固める)。
              // そうでなければ様子見／下がりへ。
              if (foe.downed > 0) {
                  brain.mode = "fighterApproach";
                  brain.modeUntil = t + 0.35 * pace;
              }
              else {
                  brain.mode = Math.random() < 0.5 ? "retreat" : "wait";
                  brain.modeUntil = t + (0.35 + Math.random() * 0.55) * pace;
              }
              brain.shuffleDir = Math.random() < 0.5 ? 1 : -1;
              break;
          }
          case "recover":
              break;
      }
      // CPU-13 受け身の択: 決めた方向をモードの移動入力より優先する。
      // (tech 分岐で決めただけでは、後のモード分岐が左右入力を上書きして
      // その場受け身のはずが転がりになったり、転がりがその場になったりする。
      // 0 のときは方向を消してその場受け身にする。)
      // ヒットストップ中は上の SDI 分岐が先に return するため、ここには来ない
      // (SDI 方向が優先され、受け身の方向は次のティックで改めて載る)。
      if (brain.techDir != null) {
          input.left = brain.techDir < 0;
          input.right = brain.techDir > 0;
      }
      // CPU-12 崖端停止 (小): 場外の相手を追うとき、崖の外へ歩き出さない。
      // 復帰・崖分岐はこの関数より前の return で処理済みのため、ここに来るのは地上の
      // モード行動のみ。初速ダッシュ (静止からの一気加速) も見込み、停止位置の
      // 見込みが崖を超えるときに入力を切る。相手がステージ上にいる場合は通常通り
      // (崖際の攻防を妨げない)。
      if (self.grounded && self.groundPlatform === stage.platforms.indexOf(platMain)) {
          const foeOffstage = foe.x + foe.w < platMain.x || foe.x > platMain.x + platMain.w;
          if (foeOffstage) {
              const ch = (0, fighterGetCharacter)(self.charId);
              const traction = ch.traction ?? 2400;
              const dashSpd = FIGHTER_WALK_SPEED * (ch.dashSpeed ?? 1.65);
              if (input.right) {
                  const v = Math.max(self.vx, dashSpd);
                  if (self.x + self.w + (v * v) / (2 * traction) > platMain.x + platMain.w - 12)
                      input.right = false;
              }
              if (input.left) {
                  const v = Math.max(-self.vx, dashSpd);
                  if (self.x - (v * v) / (2 * traction) < platMain.x + 12)
                      input.left = false;
              }
          }
      }
      // 余裕があるときはアピール (上級のみ)
      if (levelNum >= 7 && foe.damage > 130 && Math.random() < 0.002)
          input.taunt = true;
      return input;
  }
  function fighterCpuInput(state, self, level, t) {
      const base = FIGHTER_CPU_PROFILE[level];
      const levelNum = level === "easy" ? 1 : level === "hard" ? 9 : 5;
      return fighterCpuInputWithProfile(state, self, { ...base, dodgeChance: 0.08, specialChance: 0.1 }, t, levelNum);
  }
  /** CPU レベル 1-9 (1 = よわい、5 = ふつう、9 = 最強)。 */
  function fighterCpuInputByLevel(state, self, level, t) {
      const lv = Math.max(1, Math.min(9, Math.round(level)));
      const k = (lv - 1) / 8;
      const p = {
          react: 0.3 + (0.05 - 0.3) * k,
          aggro: 0.3 + (0.95 - 0.3) * k,
          jumpChance: 0.15 + (0.7 - 0.15) * k,
          shieldChance: 0.05 + (0.45 - 0.05) * k,
          dodgeChance: 0.02 + (0.28 - 0.02) * k,
          specialChance: 0.05 + (0.45 - 0.05) * k,
      };
      return fighterCpuInputWithProfile(state, self, p, t, lv);
  }
  /** 表示用: ダメージ % に応じた色 (本家と同じく連続グラデーション)。
      白 (低%) → 黄 → 赤 → 暗い赤 (約 300% で最も暗くなる)。 */
  function fighterDamageColor(damage) {
      const stops = [
          [0, 255, 255, 255], // 白
          [80, 255, 215, 0], // 黄
          [150, 255, 68, 68], // 赤
          [300, 110, 10, 30], // 暗い赤 (マローン)
      ];
      const d = Math.max(0, damage);
      for (let i = 0; i < stops.length - 1; i++) {
          const [p0, r0, g0, b0] = stops[i];
          const [p1, r1, g1, b1] = stops[i + 1];
          if (d <= p1) {
              const k = (d - p0) / (p1 - p0);
              const r = Math.round(r0 + (r1 - r0) * k);
              const g = Math.round(g0 + (g1 - g0) * k);
              const b = Math.round(b0 + (b1 - b0) * k);
              return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
          }
      }
      const [, r, g, b] = stops[stops.length - 1];
      return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
  }

  // ---- 対戦の管理 (インメモリ) ----
  const fighterMatches = new Map();
  const FIGHTER_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const FIGHTER_DISCONNECT_GRACE_MS = 10000;
  const FIGHTER_IDLE_MS = 5 * 60 * 1000;
  // R-P1-6: 終了後の試合 (リマッチ待ち) の保持期間。180 秒 (結果画面で
  // 考える時間 + リマッチの往復分)。fighterEndMatch の rematchExpiresAt
  // と掃除スイープで同じ値を使う。
  const FIGHTER_REMATCH_TTL_MS = 180 * 1000;

  function fighterMakeCode() {
    let code = "";
    do {
      code = "";
      for (let i = 0; i < 6; i++) code += FIGHTER_CODE_CHARS[Math.floor(Math.random() * FIGHTER_CODE_CHARS.length)];
    } while (fighterMatches.has(code));
    return code;
  }

  function fighterMatchOf(socket) {
    const id = socket.data ? socket.data.fighterMatchId : null;
    if (!id) return null;
    return fighterMatches.get(id) || null;
  }

  function fighterCleanup(match) {
    if (!match) return;
    if (match.interval) clearInterval(match.interval);
    match.interval = null;
    fighterStopNetLoop(match);
    if (match.disconnectTimers) match.disconnectTimers.forEach((t) => { if (t) clearTimeout(t); });
    match.disconnectTimers = [null, null];
    fighterMatches.delete(match.id);
  }

  // ---- オンライン遅延 (139 P0-0/P0-B/P0-C/P0-D/P0-E/P0-F) ----
  // 遅延ベース方式 (本家スマブラSPと同じ)。サーバーが正本で、入力はティック刻みで
  // キューに入れ、D フレーム遅らせて適用する。D・K はサーバーだけが決める。
  const FIGHTER_STEP_MS = FIGHTER_STEP * 1000; // 8.333...ms
  const FIGHTER_DELAY_MIN = 4;
  const FIGHTER_DELAY_MAX = 12;
  const FIGHTER_NET_MS = 2000; // RTT計測・netstats・D再計算の間隔
  const FIGHTER_RTT_HISTORY = 10;

  // P0-F: K = D × 8.333 + 41 (ms)。D=4 のとき 74ms。
  function fighterDisplayMs(delayFrames) {
    return Math.round(delayFrames * FIGHTER_STEP_MS + 41);
  }

  // 90パーセンタイル (直近10回分の RTT の代表値)。サンプルが無ければ null。
  function fighterRtt90(rttMs) {
    if (!rttMs || !rttMs.length) return null;
    const sorted = [...rttMs].sort((a, b) => a - b);
    return sorted[Math.max(0, Math.ceil(0.9 * sorted.length) - 1)];
  }

  // P0-E §3.3.2: D = clamp(ceil((遅い方の片道 + 16) / 8.333), 4, 12)。
  // RTT サンプルがどちらのスロットにも無ければ null (D は変えない)。
  function fighterComputeDelayFrames(match) {
    const r0 = fighterRtt90(match.players[0] && match.players[0].rttMs);
    const r1 = fighterRtt90(match.players[1] && match.players[1].rttMs);
    const rtts = [r0, r1].filter((v) => typeof v === "number");
    if (!rtts.length) return null;
    const oneWayMax = Math.max(...rtts) / 2;
    return Math.max(FIGHTER_DELAY_MIN, Math.min(FIGHTER_DELAY_MAX, Math.ceil((oneWayMax + 16) / FIGHTER_STEP_MS)));
  }

  // P0-D: 入力をティック付きでキューへ入れる (ティック昇順を保つ。重複は上書き)。
  function fighterQueueInput(match, slot, tick, input) {
    const q = match.inputQueue[slot];
    if (q.length === 0) { q.push({ tick, input }); return; }
    for (let i = q.length - 1; i >= 0; i--) {
      if (q[i].tick === tick) { q[i].input = input; return; }
      if (q[i].tick < tick) { q.splice(i + 1, 0, { tick, input }); break; }
      if (i === 0) { q.unshift({ tick, input }); break; }
    }
    // リングバッファ 240 エントリ (2秒分)。古いものから捨てる。
    while (q.length > 240) q.shift();
  }

  // P0-D: ステップ N で使う入力を決める。刻みが N-D 以下の最新のキュー入力。
  // 無ければ直前に適用した入力を保持し、ドロップとして数える。
  function fighterResolveInput(match, slot, targetTick) {
    // ティック付き入力を送ってこない旧クライアントは、従来通り最新入力を使う。
    if (!match.hasTickedInput || !match.hasTickedInput[slot]) return match.inputs[slot];
    const q = match.inputQueue[slot];
    let best = null;
    for (let i = 0; i < q.length; i++) {
      if (q[i].tick <= targetTick) best = q[i];
      else break;
    }
    if (best) match.lastApplied[slot] = best.input;
    // 適用済みエントリ (tick < N-D) を掃除する。best が掃除されても
    // lastApplied に残っているため、次のステップの保持フォールバックは壊れない。
    while (q.length && q[0].tick < targetTick) q.shift();
    if (best) return best.input;
    match.dropCount[slot] = (match.dropCount[slot] || 0) + 1;
    if (!match.dropAt[slot]) match.dropAt[slot] = [];
    match.dropAt[slot].push(Date.now());
    if (match.dropAt[slot].length > 500) match.dropAt[slot].splice(0, match.dropAt[slot].length - 500);
    return match.lastApplied[slot] || match.inputs[slot];
  }

  function fighterStartNetLoop(match) {
    if (match.netInterval) return;
    match.netInterval = setInterval(() => {
      try { fighterNetTick(match); } catch { /* noop */ }
    }, FIGHTER_NET_MS);
    if (match.netInterval.unref) match.netInterval.unref();
  }

  function fighterStopNetLoop(match) {
    if (match && match.netInterval) { clearInterval(match.netInterval); match.netInterval = null; }
  }

  // P0-B/P0-E/P0-F: 2秒ごとの RTT 計測・netstats 配信・D 再計算・緊急ルール。
  function fighterNetTick(match) {
    if (!match || !fighterMatches.has(match.id)) { fighterStopNetLoop(match); return; }
    if (match.status === "over") { fighterStopNetLoop(match); return; }
    const now = Date.now();
    // simTick の履歴 (緊急ルールの分母 = 直近10秒のステップ数に使う)。
    if (!match.tickHistory) match.tickHistory = [];
    match.tickHistory.push({ at: now, tick: match.simTick || 0 });
    while (match.tickHistory.length > 8) match.tickHistory.shift();
    // RTT 計測: 各プレイヤーへ fighter:ping を送り、ack までの時間を測る。
    // (クライアントは fighterNet.ts で即 ack を返す。旧クライアントは ack しない
    // ため RTT が付かないだけで、試合は従来通り動く)。
    for (let slot = 0; slot < 2; slot++) {
      const p = match.players[slot];
      if (!p || !p.socketId) continue;
      const s = io.sockets.sockets.get(p.socketId);
      if (!s) continue;
      const sentAt = Date.now();
      try {
        s.emit("fighter:ping", { t: sentAt }, () => {
          if (!fighterMatches.has(match.id)) return;
          const rtt = Date.now() - sentAt;
          if (!Number.isFinite(rtt) || rtt < 0 || rtt > 10000) return;
          if (!p.rttMs) p.rttMs = [];
          p.rttMs.push(rtt);
          while (p.rttMs.length > FIGHTER_RTT_HISTORY) p.rttMs.shift();
        });
      } catch { /* ソケットが死んでいたら計測を飛ばす */ }
    }
    // D の再計算 (§3.3.2/§3.3.3)。上げるのは即座、下げるのは5秒以上
    // 変わっていないときだけ1Fずつ。
    const computed = fighterComputeDelayFrames(match);
    if (typeof computed === "number") {
      const cur = match.delayFrames || FIGHTER_DELAY_MIN;
      if (computed > cur) {
        match.delayFrames = computed;
        match.lastDelayChangeAt = now;
        io.to("fighter:" + match.id).emit("fighter:delay", { delayFrames: match.delayFrames, displayMs: fighterDisplayMs(match.delayFrames) });
      } else if (computed < cur && now - (match.lastDelayChangeAt || 0) >= 5000) {
        match.delayFrames = cur - 1;
        match.lastDelayChangeAt = now;
        io.to("fighter:" + match.id).emit("fighter:delay", { delayFrames: match.delayFrames, displayMs: fighterDisplayMs(match.delayFrames) });
      }
    }
    // 緊急ルール (§3.3.4): 直近10秒のドロップ率が 5% を超えたら即 +1F (上限12F)。
    if (match.status === "fighting" && (match.delayFrames || FIGHTER_DELAY_MIN) < FIGHTER_DELAY_MAX) {
      const winStart = now - 10000;
      const hist = match.tickHistory;
      let steps10s = 0;
      for (let i = 0; i < hist.length; i++) {
        if (hist[i].at >= winStart) { steps10s = (match.simTick || 0) - hist[i].tick; break; }
      }
      // 履歴が10秒分たまっていない (試合開始直後) 場合は分母を経過時間から推定する。
      if (steps10s <= 0 && match.fightStartedAt) {
        steps10s = Math.floor((now - match.fightStartedAt) / 1000 * 120);
      }
      if (steps10s >= 120) {
        for (let slot = 0; slot < 2; slot++) {
          const drops = (match.dropAt[slot] || []).filter((t) => t >= winStart).length;
          if (drops / steps10s > 0.05) {
            match.delayFrames = Math.min(FIGHTER_DELAY_MAX, (match.delayFrames || FIGHTER_DELAY_MIN) + 1);
            match.lastDelayChangeAt = now;
            io.to("fighter:" + match.id).emit("fighter:delay", { delayFrames: match.delayFrames, displayMs: fighterDisplayMs(match.delayFrames) });
            break;
          }
        }
      }
      // dropAt の古い記録を掃除する。
      for (let slot = 0; slot < 2; slot++) {
        if (match.dropAt[slot]) match.dropAt[slot] = match.dropAt[slot].filter((t) => t >= winStart);
      }
    }
    // netstats を両者へ送る。
    const rtts = [0, 1].map((slot) => {
      const p = match.players[slot];
      const arr = p && p.rttMs;
      return arr && arr.length ? arr[arr.length - 1] : null;
    });
    io.to("fighter:" + match.id).emit("fighter:netstats", {
      rtt: rtts,
      delayFrames: match.delayFrames || FIGHTER_DELAY_MIN,
      displayMs: fighterDisplayMs(match.delayFrames || FIGHTER_DELAY_MIN),
      drops: [match.dropCount[0] || 0, match.dropCount[1] || 0],
    });
  }

  // 139 P0-H: 切断ペナルティの判定 (サーバー側のみ)。
  // 直近30試合のうち reason="disconnect" の回数を数える。
  // 3回以上で警告、5回以上は直近の切断から30分間の利用停止。
  async function fighterCheckDisconnectPenalty(userId) {
    try {
      const rows = await prisma.gameResult.findMany({
        where: { userId, game: "fighter" },
        orderBy: { createdAt: "desc" },
        take: 30,
        select: { reason: true, createdAt: true },
      });
      const disconnectRows = rows.filter((r) => r.reason === "disconnect");
      const disconnects = disconnectRows.length;
      if (disconnects >= 5 && disconnectRows.length) {
        const latest = disconnectRows[0];
        const suspendedUntil = new Date(latest.createdAt).getTime() + 30 * 60 * 1000;
        if (Date.now() < suspendedUntil) {
          return { blocked: true, warning: true, disconnects, suspendedUntil };
        }
      }
      return { blocked: false, warning: disconnects >= 3, disconnects };
    } catch (e) {
      process.stderr.write("[error] fighter penalty check failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
      // DB が読めなければペナルティ無しとして通す (誤ブロックを防ぐ)。
      return { blocked: false, warning: false, disconnects: 0 };
    }
  }

  // ---- O-GRIEF: 放置・連続自滅の検出と利用停止 (本家 Quickplay §Overview) ----
  // 本家は切断の繰り返しに加え、試合中の放置・連続自滅を検出すると
  // クイックプレイ・オンライントーナメント・バトルアリーナを一時的に
  // 利用停止にし、繰り返すほど停止期間が長くなる。xcord は切断ペナルティ
  // (P1-5) と同系統の設計にする: 直近30試合で 3回以上は警告、5回以上は
  // 直近の違反から30分間の利用停止 (作成・参加・クイックプレイの全入口でゲート)。
  // しきい値 (誤検出を避けるため控えめ):
  // - 放置: まったく入力なし (全10項目 false) が 30 秒以上続く。
  //   技を出さずに歩き回るだけなら入力はあるため対象外。
  // - 連続自滅: 1試合で 3 回以上の自滅、または自滅 2 回以上の試合が
  //   3 試合連続 (後者はインメモリの streak で追う。再起動でリセットされる)。
  const FIGHTER_IDLE_THRESHOLD_MS = 30 * 1000;
  const FIGHTER_SD_MATCH_THRESHOLD = 3;
  const FIGHTER_SD_STREAK_MIN = 2;
  const FIGHTER_SD_STREAK_MATCHES = 3;
  const FIGHTER_SD_STREAK_TTL_MS = 24 * 60 * 60 * 1000;
  // 自滅の連続記録 (userId → { count, updatedAt })。インメモリのみ。
  const fighterSdStreak = new Map();

  // O-GRIEF: 入力が1つでも押されているか (全項目 false = 無入力)。
  function fighterInputHasPress(input) {
    return !!(input && (input.left || input.right || input.jump || input.attack || input.down || input.shield || input.up || input.special || input.grab || input.taunt));
  }

  // O-GRIEF: 放置・連続自滅ペナルティの判定 (切断ペナルティと同系統)。
  // 直近30試合のうち reason="idle" / "repeated-sd" の回数を数える。
  async function fighterCheckGriefPenalty(userId) {
    try {
      const rows = await prisma.gameResult.findMany({
        where: { userId, game: "fighter" },
        orderBy: { createdAt: "desc" },
        take: 30,
        select: { reason: true, createdAt: true },
      });
      const griefRows = rows.filter((r) => r.reason === "idle" || r.reason === "repeated-sd");
      const griefs = griefRows.length;
      if (griefs >= 5 && griefRows.length) {
        const latest = griefRows[0];
        const suspendedUntil = new Date(latest.createdAt).getTime() + 30 * 60 * 1000;
        if (Date.now() < suspendedUntil) {
          return { blocked: true, warning: true, griefs, suspendedUntil };
        }
      }
      return { blocked: false, warning: griefs >= 3, griefs };
    } catch (e) {
      process.stderr.write("[error] fighter grief penalty check failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
      // DB が読めなければペナルティ無しとして通す (誤ブロックを防ぐ)。
      return { blocked: false, warning: false, griefs: 0 };
    }
  }

  // O-GRIEF: 切断ペナルティと放置・自滅ペナルティを合わせた入場ゲート。
  // どちらかが利用停止ならブロックする。警告文は原因別に組み立てる。
  async function fighterCheckPlayGate(userId) {
    const [disc, grief] = await Promise.all([
      fighterCheckDisconnectPenalty(userId),
      fighterCheckGriefPenalty(userId),
    ]);
    const blocked = disc.blocked || grief.blocked;
    const suspendedUntil = Math.max(
      disc.blocked && disc.suspendedUntil ? disc.suspendedUntil : 0,
      grief.blocked && grief.suspendedUntil ? grief.suspendedUntil : 0,
    ) || undefined;
    // 利用停止の理由: 両方なら "both"、片方だけならその理由。
    const suspendReason = disc.blocked && grief.blocked ? "both" : disc.blocked ? "disconnect" : grief.blocked ? "grief" : null;
    const warning = disc.warning || grief.warning;
    const warningText = disc.warning && grief.warning
      ? "切断や放置・自滅が多いです。繰り返すと一時的にオンライン対戦ができなくなります。"
      : disc.warning
        ? "切断が多いです。繰り返すと一時的にオンライン対戦ができなくなります。"
        : grief.warning
          ? "放置や自滅が多いです。繰り返すと一時的にオンライン対戦ができなくなります。"
          : "";
    return {
      blocked, suspendedUntil, suspendReason, warning, warningText,
      disconnects: disc.disconnects || 0, disconnectWarning: !!disc.warning,
      griefs: grief.griefs || 0, griefWarning: !!grief.warning,
    };
  }

  // O-GRIEF: ゲートの警告を ack に載せる形にする (切断・放置/自滅の両対応)。
  // warning が無ければ空オブジェクト (従来の warningPart と同じ使い勝手)。
  function fighterGateWarningPart(gate) {
    if (!gate || !gate.warning) return {};
    return {
      ...(gate.disconnectWarning ? { disconnectWarning: true, disconnects: gate.disconnects } : {}),
      ...(gate.griefWarning ? { griefWarning: true, griefs: gate.griefs } : {}),
      warning: gate.warningText,
    };
  }

  // O-GRIEF: 利用停止の拒否応答 (理由が放置・自滅のときは専用エラーコード)。
  function fighterSuspendedReply(gate) {
    return {
      ok: false,
      error: gate.suspendReason === "grief" ? "suspended-grief" : "suspended",
      suspendedUntil: gate.suspendedUntil,
      ...(gate.suspendReason === "grief" ? { grief: true } : {}),
    };
  }

  // O-GRIEF: 一時停止中の時間は放置に数えない。停止直前までの無入力継続時間を
  // 最大値へ反映し、再開後に新しく測り直す (ポーズを挟んだ誤検出を防ぐ)。
  function fighterSnapshotGriefIdle(match) {
    if (!match || !match.lastNonEmptyInputAt || !match.maxIdleMs) return;
    const now = Date.now();
    for (let slot = 0; slot < 2; slot++) {
      const lastInput = match.inputs ? match.inputs[slot] : null;
      if (lastInput && !fighterInputHasPress(lastInput)) {
        const base = match.lastNonEmptyInputAt[slot] || match.fightStartedAt || now;
        if (now - base > (match.maxIdleMs[slot] || 0)) match.maxIdleMs[slot] = now - base;
      }
      match.lastNonEmptyInputAt[slot] = now;
    }
  }

  // O-GRIEF: 試合終了時の放置・連続自滅の判定。スロット別に違反理由を返す
  // (null = 違反なし、"idle" = 放置、"repeated-sd" = 連続自滅)。
  // 放置が自滅より優先される (理由は1行に1つしか載せられないため)。
  function fighterDetectGrief(match) {
    const out = [null, null];
    if (!match || !match.players) return out;
    const now = Date.now();
    const sds = (match.state && Array.isArray(match.state.sds)) ? match.state.sds : [0, 0];
    for (let slot = 0; slot < 2; slot++) {
      const p = match.players[slot];
      if (!p || !p.userId) continue;
      // 放置: 最大の無入力継続時間。最後の入力が空なら終了時点までの分も加える。
      let idleMs = (match.maxIdleMs && match.maxIdleMs[slot]) || 0;
      const lastInput = match.inputs ? match.inputs[slot] : null;
      if (lastInput && !fighterInputHasPress(lastInput)) {
        const base = (match.lastNonEmptyInputAt && match.lastNonEmptyInputAt[slot]) || match.fightStartedAt || now;
        idleMs = Math.max(idleMs, now - base);
      }
      const isIdle = idleMs >= FIGHTER_IDLE_THRESHOLD_MS;
      // 連続自滅: 1試合 3 回以上。streak は違反の有無に関わらず更新する。
      const sd = sds[slot] || 0;
      const isSdMatch = sd >= FIGHTER_SD_MATCH_THRESHOLD;
      let isSdStreak = false;
      if (sd >= FIGHTER_SD_STREAK_MIN) {
        const prev = fighterSdStreak.get(p.userId);
        const count = (prev && now - prev.updatedAt < FIGHTER_SD_STREAK_TTL_MS) ? prev.count + 1 : 1;
        fighterSdStreak.set(p.userId, { count, updatedAt: now });
        isSdStreak = count >= FIGHTER_SD_STREAK_MATCHES;
      } else {
        fighterSdStreak.set(p.userId, { count: 0, updatedAt: now });
      }
      if (isIdle) out[slot] = "idle";
      else if (isSdMatch || isSdStreak) out[slot] = "repeated-sd";
      // 違反を記録したら streak は振り出しに戻す (同じ行為の二重計上を防ぐ)。
      if (out[slot]) fighterSdStreak.set(p.userId, { count: 0, updatedAt: now });
    }
    return out;
  }

  // ---- クイックプレイ (P1-1 GSP＋マッチメイキング) ----
  // サーバー側のインメモリキュー (fighterMatches とは別の Map)。
  // entry: { userId, socketId, charId, stocks, timeLimit, rating, elite,
  //          stageWishes, joinedAt, rttMs, lastPingAt }。
  const fighterQuickplayQueue = new Map();
  const FIGHTER_RATING_INITIAL = 1500; // Elo 初期レート
  const FIGHTER_RATING_K = 32; // Elo K値
  const FIGHTER_QP_RTT_MAX_MS = 300; // §3.3.4: これを超える回線は参加不可
  const FIGHTER_QP_SWEEP_MS = 5000; // マッチング試行・状態通知の間隔
  const FIGHTER_QP_PING_MS = 10000; // キュー待機中の RTT 再計測の間隔

  // P1-1: Elo レートの期待勝率。Ra が Rb に勝つ確率。
  function fighterEloExpected(ra, rb) {
    return 1 / (1 + Math.pow(10, (rb - ra) / 400));
  }

  // P1-1: 1人のレートを取得する。未プレイのキャラは初期レート 1500。
  // DB が読めなければ初期レートとして扱う (キュー入れを止めない)。
  async function fighterGetRating(userId, charId) {
    try {
      const row = await prisma.fighterRating.findUnique({ where: { userId_charId: { userId, charId } } });
      return row ? row.rating : FIGHTER_RATING_INITIAL;
    } catch {
      return FIGHTER_RATING_INITIAL;
    }
  }

  // O-ELITE-WIN: レートと勝敗数を一緒に取る (エリート判定の勝率補正用)。
  // DB が読めなければ初期レート・0 勝 0 敗として扱う。
  async function fighterGetRatingRow(userId, charId) {
    try {
      const row = await prisma.fighterRating.findUnique({ where: { userId_charId: { userId, charId } }, select: { rating: true, wins: true, losses: true } });
      return row ? { rating: row.rating, wins: row.wins, losses: row.losses } : { rating: FIGHTER_RATING_INITIAL, wins: 0, losses: 0 };
    } catch {
      return { rating: FIGHTER_RATING_INITIAL, wins: 0, losses: 0 };
    }
  }

  // O-RGSP: ロースターGSP (全15キャラの戦闘力の平均)。未プレイキャラは
  // 初期レート 1500 として計算する (本家は全キャラの GSP からロースター
  // GSP が決まり、高いほど未プレイキャラの初期 GSP も高くなる)。
  // DB が読めなければ 1500。
  async function fighterGetRosterGsp(userId) {
    try {
      const rows = await prisma.fighterRating.findMany({ where: { userId }, select: { charId: true, rating: true } });
      const byChar = new Map(rows.map((r) => [r.charId, r.rating]));
      const ids = Object.keys(FIGHTER_CHARACTERS);
      let sum = 0;
      for (const id of ids) sum += typeof byChar.get(id) === "number" ? byChar.get(id) : FIGHTER_RATING_INITIAL;
      return ids.length > 0 ? Math.round(sum / ids.length) : FIGHTER_RATING_INITIAL;
    } catch {
      return FIGHTER_RATING_INITIAL;
    }
  }

  // P1-1: 試合終了時に両者のレートを更新する (Elo, K=32)。
  // winner: 1/2 (勝ったスロット+1)、0 = 引き分け (0.5 勝ち扱い)。
  // 切断による敗北もレートに反映する (本家と同じ。切断で負け逃れはできない)。
  // 戻り値は各スロットの { slot, userId, charId, before, after, delta }。
  // DB が読めなければ空配列を返し、試合の終了自体は止めない。
  async function fighterUpdateRatings(match, winner) {
    try {
      const entries = [];
      for (let slot = 0; slot < 2; slot++) {
        const p = match.players[slot];
        if (!p || !p.userId) return [];
        const charId = (match.state && match.state.fighters && match.state.fighters[slot] && match.state.fighters[slot].charId) || "mario";
        entries.push({ slot, userId: p.userId, charId });
      }
      if (entries.length < 2) return [];
      const rows = [];
      const before = [];
      for (const e of entries) {
        const row = await prisma.fighterRating.findUnique({ where: { userId_charId: { userId: e.userId, charId: e.charId } } });
        rows.push(row);
        before.push(row ? row.rating : FIGHTER_RATING_INITIAL);
      }
      const out = [];
      for (let i = 0; i < 2; i++) {
        const e = entries[i];
        const score = winner === 0 ? 0.5 : winner === i + 1 ? 1 : 0;
        const expected = fighterEloExpected(before[i], before[1 - i]);
        const after = Math.round(before[i] + FIGHTER_RATING_K * (score - expected));
        const winInc = score === 1 ? 1 : 0;
        const lossInc = score === 0 ? 1 : 0;
        if (rows[i]) {
          await prisma.fighterRating.update({ where: { id: rows[i].id }, data: { rating: after, wins: { increment: winInc }, losses: { increment: lossInc } } });
        } else {
          await prisma.fighterRating.create({ data: { userId: e.userId, charId: e.charId, rating: after, wins: winInc, losses: lossInc } });
        }
        out.push({ slot: i + 1, userId: e.userId, charId: e.charId, before: before[i], after, delta: after - before[i],
          // O-ELITE-WIN: 試合前後の勝敗数 (fighterEndMatch のエリート出入り判定で
          // 勝率補正を試合前後それぞれに掛けるため)。
          winsBefore: rows[i] ? rows[i].wins : 0, lossesBefore: rows[i] ? rows[i].losses : 0,
          winsAfter: (rows[i] ? rows[i].wins : 0) + winInc, lossesAfter: (rows[i] ? rows[i].losses : 0) + lossInc });
      }
      return out;
    } catch (e) {
      process.stderr.write("[error] fighter ratings failed: " + (e instanceof Error ? e.message : String(e)) + "\\n");
      return [];
    }
  }

  // P1-1: キューから抜ける。reason があればそのソケットへ通知する。
  function fighterQuickplayRemove(userId, reason) {
    const entry = fighterQuickplayQueue.get(userId);
    if (!entry) return false;
    fighterQuickplayQueue.delete(userId);
    if (reason && entry.socketId) {
      const s = io.sockets.sockets.get(entry.socketId);
      if (s) s.emit("fighter:quickplay-removed", { reason });
    }
    return true;
  }

  // P1-1: 待機時間に応じたレート差の許容幅。±200 から始め、30秒ごとに
  // ±100 ずつ広げ、最大 ±600 まで。
  function fighterQuickplayAllowedDiff(entry, now) {
    const waitSec = Math.max(0, Math.floor((now - entry.joinedAt) / 1000));
    return Math.min(600, 200 + 100 * Math.floor(waitSec / 30));
  }

  // O-RULEMATCH: ルール (ストック・制限時間・体力制) の近さ。0 = 同じルール。
  // スコア = ストック差×60 + 制限時間差(秒)/4 + 体力制の違い (両方体力制で
  // HP が違う: 150、片方だけ体力制: 300)。許容値は待機時間で緩和する
  // (fighterQuickplayAllowedDiff と同じ 30 秒ごとの緩和パターン)。
  // ruleAny (ルールおまかせ) の側は相手のルールを採用するため常に適合。
  function fighterRuleScore(a, b) {
    const stockDiff = Math.abs((a.stocks ?? 3) - (b.stocks ?? 3));
    const timeDiff = Math.abs((a.timeLimit ?? 420) - (b.timeLimit ?? 420));
    let staminaScore = 0;
    const sa = a.staminaHp ?? 0, sb = b.staminaHp ?? 0;
    if (sa !== sb) staminaScore = sa > 0 && sb > 0 ? 150 : 300;
    return stockDiff * 60 + timeDiff / 4 + staminaScore;
  }
  function fighterRuleAllowedDiff(entry, now) {
    const waitSec = Math.max(0, Math.floor((now - entry.joinedAt) / 1000));
    return Math.min(300, 60 + 60 * Math.floor(waitSec / 30));
  }
  function fighterRulesCompatible(a, b, now) {
    if (a.ruleAny || b.ruleAny) return true;
    const score = fighterRuleScore(a, b);
    const allowed = Math.min(fighterRuleAllowedDiff(a, now), fighterRuleAllowedDiff(b, now));
    return score <= allowed;
  }

  // P1-1/§3.3.4: ソケットへ fighter:ping を送り、ack までの RTT を測る。
  // 2秒以内に ack が返らなければ null (回線が悪すぎて計測できない)。
  function fighterMeasureRtt(socket) {
    return new Promise((resolve) => {
      let done = false;
      const sentAt = Date.now();
      const timer = setTimeout(() => { if (!done) { done = true; resolve(null); } }, 2000);
      if (timer.unref) timer.unref();
      try {
        socket.emit("fighter:ping", { t: sentAt }, () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(Date.now() - sentAt);
        });
      } catch {
        if (!done) { done = true; clearTimeout(timer); resolve(null); }
      }
    });
  }

  // P1-1: キュー待機中の RTT 再計測。300ms超ならキューから外して知らせる。
  function fighterQuickplayPingEntry(entry) {
    const s = io.sockets.sockets.get(entry.socketId);
    if (!s) { fighterQuickplayQueue.delete(entry.userId); return; }
    entry.lastPingAt = Date.now();
    const sentAt = Date.now();
    try {
      s.emit("fighter:ping", { t: sentAt }, () => {
        const cur = fighterQuickplayQueue.get(entry.userId);
        if (!cur || cur.socketId !== entry.socketId) return;
        const rtt = Date.now() - sentAt;
        cur.rttMs = rtt;
        if (rtt > FIGHTER_QP_RTT_MAX_MS) fighterQuickplayRemove(entry.userId, "unstable");
      });
    } catch { /* ソケットが死んでいたら次回の掃除で外れる */ }
  }

  // P1-1: キューで組んだ2人の試合を作る (fighter:create と同じ試合オブジェクト)。
  // 両者に fighter:start を直接送る (コードは発行するが入室は不要)。
  function fighterStartQuickplayMatch(entryA, entryB) {
    const sa = io.sockets.sockets.get(entryA.socketId);
    const sb = io.sockets.sockets.get(entryB.socketId);
    if (!sa || !sb) {
      if (!sa) fighterQuickplayQueue.delete(entryA.userId);
      if (!sb) fighterQuickplayQueue.delete(entryB.userId);
      return false;
    }
    // どちらかが既に別の対戦に入っていたら組まない (キューから外す)。
    if ((sa.data && sa.data.fighterMatchId) || (sb.data && sb.data.fighterMatchId)) {
      if (sa.data && sa.data.fighterMatchId) fighterQuickplayQueue.delete(entryA.userId);
      if (sb.data && sb.data.fighterMatchId) fighterQuickplayQueue.delete(entryB.userId);
      return false;
    }
    fighterQuickplayQueue.delete(entryA.userId);
    fighterQuickplayQueue.delete(entryB.userId);
    // P1-3: 両者のステージ希望でステージを決める。両方希望なし (旧クライアント)
    // の場合は全ステージからランダム (現行通り)。
    const resolvedStage = fighterResolveStageWishes(entryA.stageWishes, entryB.stageWishes);
    const stageId = resolvedStage || FIGHTER_STAGES[Math.floor(Math.random() * FIGHTER_STAGES.length)].id;
    // ルールはストックの少ない方・時間の短い方に合わせる
    // (時間なし=0 は最も長い扱い。両方なしなら 0)。
    // O-QOFF: ルールおまかせの側は相手のルールをそのまま採用する。
    // 両方おまかせなら既定の 3ストック・7分 (O-RULE: 本家の範囲に時間なしは無い)。
    const stocks = entryA.ruleAny ? (entryB.ruleAny ? 3 : entryB.stocks) : entryB.ruleAny ? entryA.stocks : Math.min(entryA.stocks, entryB.stocks);
    const timeLimit = entryA.ruleAny
      ? (entryB.ruleAny ? 420 : entryB.timeLimit)
      : entryB.ruleAny
        ? entryA.timeLimit
        : entryA.timeLimit === 0
          ? entryB.timeLimit
          : entryB.timeLimit === 0
            ? entryA.timeLimit
            : Math.min(entryA.timeLimit, entryB.timeLimit);
    // O-HP: 体力制の折衷。両方体力制なら HP の小さい方、片方だけなら
    // 体力制の側の HP を採用する (ストックの Math.min と同じ考え方。
    // ルール一致条件で違う体力制同士は 120 秒待ちまで当たらないため、
    // ここはフォールバック)。
    const staminaHp = entryA.staminaHp > 0 && entryB.staminaHp > 0
      ? Math.min(entryA.staminaHp, entryB.staminaHp)
      : (entryA.staminaHp > 0 ? entryA.staminaHp : (entryB.staminaHp > 0 ? entryB.staminaHp : 0));
    const id = fighterMakeCode();
    const nameA = (sa.data && sa.data.displayName) || "プレイヤー1";
    const nameB = (sb.data && sb.data.displayName) || "プレイヤー2";
    // P1-4: 両者エリートのときだけエリート対戦。リマッチ可否は試合終了時に
    // エリートの出入りも含めて fighterEndMatch で決め直す。
    const elite = !!entryA.elite && !!entryB.elite;
    const match = {
      id, status: "fighting", stageId, quickplay: true, elite,
      rematchAllowed: !elite,
      // R-P1-1: 最初に選んだルール (リマッチはこの値で再戦する。
      // state.fighters[].stocks は試合中に減る「残りストック」のため使わない)。
      stocks, timeLimit, staminaHp,
      state: fighterCreateMatchState({ stageId, p1Name: nameA, p2Name: nameB, p1Char: entryA.charId, p2Char: entryB.charId, stocks, timeLimit, staminaHp }),
      // 196F: 両スロットのカラー番号 [1P, 2P]。fighter:start で両者に送る。
      colors: [typeof entryA.color === "number" ? entryA.color : 0, typeof entryB.color === "number" ? entryB.color : 0],
      players: [
        // 入場時に測った RTT を初期値として入れておく (初回 D の計算に使う)。
        { userId: entryA.userId, socketId: sa.id, name: nameA, slot: 1, rttMs: typeof entryA.rttMs === "number" ? [entryA.rttMs] : [] },
        { userId: entryB.userId, socketId: sb.id, name: nameB, slot: 2, rttMs: typeof entryB.rttMs === "number" ? [entryB.rttMs] : [] },
      ],
      inputs: [{ ...FIGHTER_EMPTY_INPUT }, { ...FIGHTER_EMPTY_INPUT }],
      seqs: [0, 0],
      createdAt: Date.now(), lastActive: Date.now(),
      interval: null, tickCount: 0, lastTickAt: 0,
      disconnectTimers: [null, null],
      // 139 P0-0/P0-D/P0-E: ティック・遅延・入力キューの状態。
      accMs: 0, simTick: 0, delayFrames: FIGHTER_DELAY_MIN,
      inputQueue: [[], []], lastApplied: [{ ...FIGHTER_EMPTY_INPUT }, { ...FIGHTER_EMPTY_INPUT }],
      dropCount: [0, 0], dropAt: [[], []], hasTickedInput: [false, false],
      lastDelayChangeAt: 0, netInterval: null,
      // P0-H: ペナルティ判定用の時刻 (試合開始・各スロットの切断)。
      fightStartedAt: Date.now(), disconnectStartedAt: [0, 0], tickHistory: [],
    };
    fighterMatches.set(id, match);
    sa.data.fighterMatchId = id;
    sb.data.fighterMatchId = id;
    sa.join("fighter:" + id);
    sb.join("fighter:" + id);
    io.to(sa.id).emit("fighter:start", { matchId: id, stageId, you: 1, opponentName: nameB, opponentId: entryB.userId, quickplay: true, elite, colors: match.colors });
    io.to(sb.id).emit("fighter:start", { matchId: id, stageId, you: 2, opponentName: nameA, opponentId: entryA.userId, quickplay: true, elite, colors: match.colors });
    fighterStartLoop(match);
    fighterStartNetLoop(match);
    fighterBroadcast(match);
    return true;
  }

  // O-BLK: ブロック関係のある相手の一覧 (両方向: 自分がブロックした相手 +
  // 自分をブロックした相手)。キュー入り時に1回だけ取り、キュー項目に載せる
  // (マッチング走査のたびに DB を叩かない)。DB が読めなければ空集合
  // (キュー入れを止めない)。ブロックはキュー入り後に変わっても次回まで
  // 反映されない (参加時に取り直すのは fighter:join のみ)。
  async function fighterGetBlockedIds(userId) {
    try {
      const rows = await prisma.block.findMany({
        where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
        select: { blockerId: true, blockedId: true },
      });
      const out = new Set();
      for (const r of rows) {
        if (r.blockerId !== userId) out.add(r.blockerId);
        if (r.blockedId !== userId) out.add(r.blockedId);
      }
      return out;
    } catch {
      return new Set();
    }
  }

  // O-BLK: どちらかが相手をブロックしていたら当たらない (本家通り)。
  // キュー項目に blockedIds が無い (旧サーバー由来) 場合はブロックなし扱い。
  function fighterIsBlockedPair(a, b) {
    return !!((a.blockedIds && a.blockedIds.has(b.userId)) || (b.blockedIds && b.blockedIds.has(a.userId)));
  }

  // O-BLK: どちらか一方が相手をブロックしているか (コード招待戦の参加時)。
  // DB が読めなければブロックなし扱い (参加を止めない)。
  async function fighterIsBlocked(userIdA, userIdB) {
    try {
      const row = await prisma.block.findFirst({
        where: { OR: [{ blockerId: userIdA, blockedId: userIdB }, { blockerId: userIdB, blockedId: userIdA }] },
      });
      return !!row;
    } catch {
      return false;
    }
  }

  // O-REG: 南米の IANA タイムゾーン (America/ のうち南米のもの)。
  // それ以外の America/・Canada/・US/ は北米扱い。
  const FIGHTER_REGION_SOUTH_AMERICA = new Set([
    "America/Araguaina", "America/Argentina/Buenos_Aires", "America/Argentina/Catamarca",
    "America/Argentina/Cordoba", "America/Argentina/Jujuy", "America/Argentina/La_Rioja",
    "America/Argentina/Mendoza", "America/Argentina/Rio_Gallegos", "America/Argentina/Salta",
    "America/Argentina/San_Juan", "America/Argentina/San_Luis", "America/Argentina/Tucuman",
    "America/Argentina/Ushuaia", "America/Asuncion", "America/Bahia", "America/Belem",
    "America/Boa_Vista", "America/Bogota", "America/Campo_Grande", "America/Caracas",
    "America/Cayenne", "America/Coyhaique", "America/Cuiaba", "America/Fortaleza",
    "America/Guayaquil", "America/Guyana", "America/La_Paz", "America/Lima",
    "America/Maceio", "America/Manaus", "America/Montevideo", "America/Noronha",
    "America/Paramaribo", "America/Porto_Alegre", "America/Porto_Velho", "America/Punta_Arenas",
    "America/Recife", "America/Rio_Branco", "America/Santarem", "America/Santiago",
    "America/Sao_Paulo", "Atlantic/Stanley",
  ]);

  // O-REG: IANA タイムゾーンから大まかな地域を推定する (本家は同じ地域を
  // 優先する)。クライアントが Intl.DateTimeFormat().resolvedOptions().timeZone
  // を送る。未知・未送信は "" (地域不明 = 従来通り、誰とでも当たる)。
  function fighterRegionFromTimeZone(tz) {
    if (typeof tz !== "string" || !tz) return "";
    if (tz.startsWith("Asia/")) return "asia";
    if (tz.startsWith("Europe/")) return "europe";
    if (tz.startsWith("Africa/")) return "africa";
    if (tz.startsWith("Australia/") || tz.startsWith("Pacific/")) return "oceania";
    if (tz.startsWith("America/") || tz.startsWith("Canada/") || tz.startsWith("US/") || tz.startsWith("Mexico/")) {
      return FIGHTER_REGION_SOUTH_AMERICA.has(tz) ? "south-america" : "north-america";
    }
    if (tz === "Atlantic/Reykjavik" || tz === "Atlantic/Faroe" || tz === "Atlantic/Madeira" || tz === "Atlantic/Canary" || tz === "Atlantic/Azores") return "europe";
    if (tz === "Atlantic/Bermuda") return "north-america";
    return "";
  }

  // O-REG: 地域の相性。どちらか不明なら誰とでも当たる (従来通り)。
  function fighterRegionsCompatible(a, b) {
    if (!a.region || !b.region) return true;
    return a.region === b.region;
  }

  // P1-1: キューから条件の合う2人を探して試合を作る。
  // レート差は両者の許容幅の小さい方まで。古い順に見る。
  // P1-4: エリートはエリート同士で当てる。クラスが違う場合、エリート側が
  // 60秒以上待っていた場合のみ通常と当てる (本家のフォールバック)。
  // O-REG: 同じ地域の相手を優先する (1巡目は地域が合う相手だけ、2巡目は
  // 地域を問わず。本家は近い地域を優先するが、違う地域とも当たる)。
  // O-BLK: どちらかが相手をブロックしていたら当たらない (本家通り)。
  function fighterQuickplayTryMatch() {
    const entries = [...fighterQuickplayQueue.values()].sort((a, b) => a.joinedAt - b.joinedAt);
    const now = Date.now();
    for (let i = 0; i < entries.length; i++) {
      const a = entries[i];
      if (!fighterQuickplayQueue.has(a.userId)) continue;
      for (let pass = 0; pass < 2; pass++) {
        let matched = false;
        for (let j = i + 1; j < entries.length; j++) {
          const b = entries[j];
          if (!fighterQuickplayQueue.has(b.userId)) continue;
          if (a.userId === b.userId) continue;
          if (fighterIsBlockedPair(a, b)) continue;
          if (pass === 0 && !fighterRegionsCompatible(a, b)) continue;
          if (!!a.elite !== !!b.elite) {
            const eliteEntry = a.elite ? a : b;
            if (now - eliteEntry.joinedAt < FIGHTER_ELITE_FALLBACK_WAIT_MS) continue;
          }
          const allowed = Math.min(fighterQuickplayAllowedDiff(a, now), fighterQuickplayAllowedDiff(b, now));
          if (Math.abs(a.rating - b.rating) > allowed) continue;
          // O-RULEMATCH: ルール (ストック・制限時間・体力制) が近い相手を優先する。
          // 待機時間で緩和するため、長く待てばルールの違う相手とも当たる。
          if (!fighterRulesCompatible(a, b, now)) continue;
          if (fighterStartQuickplayMatch(a, b)) { matched = true; break; }
        }
        if (matched) break;
      }
    }
  }

  // P1-1: 5秒ごとのキュー掃除・マッチング・状態通知。
  function fighterQuickplaySweep() {
    const now = Date.now();
    for (const entry of [...fighterQuickplayQueue.values()]) {
      const s = io.sockets.sockets.get(entry.socketId);
      if (!s || (s.data && s.data.fighterMatchId)) { fighterQuickplayQueue.delete(entry.userId); continue; }
      // 待機中の RTT 再計測 (10秒ごと)。300ms超なら外す。
      if (!entry.lastPingAt || now - entry.lastPingAt >= FIGHTER_QP_PING_MS) {
        fighterQuickplayPingEntry(entry);
        if (!fighterQuickplayQueue.has(entry.userId)) continue;
      }
      // 待機中の表示 (待機 N秒・推定レート差 ±M)。P1-4: エリートかどうかも載せる。
      // 196O: 待機中の人数も載せる (自分を含む。1人なら相手がいないことが分かる)。
      const waitSec = Math.max(0, Math.floor((now - entry.joinedAt) / 1000));
      s.emit("fighter:quickplay-status", { waitSec, allowedDiff: fighterQuickplayAllowedDiff(entry, now), elite: !!entry.elite, queueSize: fighterQuickplayQueue.size });
    }
    fighterQuickplayTryMatch();
  }

  function fighterBroadcast(match) {
    // P0-C: スナップショットに tick (simTick) と送信時刻を載せる。
    io.to("fighter:" + match.id).emit("fighter:state", { matchId: match.id, state: match.state, tick: match.simTick || 0, at: Date.now() });
  }

  async function fighterEndMatch(match, winner, reason) {
    if (!match || match.status === "over") return;
    match.status = "over";
    if (match.interval) { clearInterval(match.interval); match.interval = null; }
    fighterStopNetLoop(match);
    match.state.over = true;
    match.state.winner = winner;
    match.lastActive = Date.now();
    // P1-1: レートを更新してから結果を送る (戦闘力の増減を結果画面に出すため)。
    // レート更新の失敗は試合の終了を止めない (fighterUpdateRatings が [] を返す)。
    // 本家通り、戦闘力が動くのはクイックプレイのみ。フレンドコード対戦では動かない。
    const ratingDeltas = match.quickplay ? await fighterUpdateRatings(match, winner) : [];
    // P1-4: エリートの出入りとリマッチ可否。エリート対戦、またはこの試合で
    // エリートに入った・追い出された場合はリマッチ不可 (本家 v4.0.0〜)。
    // eliteBefore/eliteAfter は結果画面のエリート通知 (P2-3) 用に載せる。
    let eliteChanged = false;
    if (match.quickplay && ratingDeltas.length === 2) {
      for (const d of ratingDeltas) {
        // O-ELITE-WIN: エリートの出入り判定にも勝率補正を掛ける (試合前後の
        // 勝敗数をそれぞれ使う)。
        d.eliteBefore = fighterIsElite(d.charId, d.before, d.winsBefore, d.lossesBefore);
        d.eliteAfter = fighterIsElite(d.charId, d.after, d.winsAfter, d.lossesAfter);
        // O-RGSP: 試合後のロースターGSP (結果画面用)。
        d.rosterGsp = await fighterGetRosterGsp(d.userId);
        if (d.eliteBefore !== d.eliteAfter) eliteChanged = true;
      }
    }
    match.rematchAllowed = !(match.elite || eliteChanged);
    // R-P1-2/R-P1-6/R-P1-7: 終了情報を試合オブジェクトに残す (再参加時の
    // fighter:end 再送・リマッチ期限の UI 表示・引き分け表示の土台)。
    // リマッチの有効期限は終了から FIGHTER_REMATCH_TTL_MS (180 秒)。
    match.endInfo = { winner, reason: reason || "ko", ratings: ratingDeltas, quickplay: !!match.quickplay, elite: !!match.elite, rematchAllowed: match.rematchAllowed, draw: winner === 0, rematchExpiresAt: Date.now() + FIGHTER_REMATCH_TTL_MS };
    io.to("fighter:" + match.id).emit("fighter:end", { matchId: match.id, winner, reason: reason || "ko", ratings: ratingDeltas, quickplay: !!match.quickplay, elite: !!match.elite, rematchAllowed: match.rematchAllowed, draw: winner === 0, rematchExpiresAt: match.endInfo.rematchExpiresAt });
    // P0-2: オンライン結果を DB に記録する (サーバー側が正本。クライアント側の
    // reportGameResult は二重記録になるため FighterOnline からは呼ばない)。
    // P0-H: 終了理由も一緒に記録する (切断ペナルティの集計に使う)。
    // O-GRIEF: 放置・連続自滅の判定。違反したスロットの行に理由を載せ、
    // 切断ペナルティと同じ仕組みで後から利用停止の判定に使う。
    const griefBySlot = fighterDetectGrief(match);
    recordFighterResults(match, winner, reason, griefBySlot).catch((e) => {
      process.stderr.write("[error] fighter results failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
    });
  }

  // ---- エリートスマッシュ (P1-4) ----
  // 本家ルール: キャラごとに戦闘力上位 5% がエリート。人口 20人未満のキャラは
  // レート 2000 以上がエリート。しきい値は 1日1回再計算して DB に保存する。
  const FIGHTER_ELITE_MIN_PLAYERS = 20; // この人数未満のキャラはしきい値 2000 (固定)
  const FIGHTER_ELITE_SMALL_THRESHOLD = 2000;
  const FIGHTER_ELITE_TOP_FRAC = 0.05; // 上位 5%
  const FIGHTER_ELITE_RECALC_MS = 24 * 60 * 60 * 1000; // 1日1回
  const FIGHTER_ELITE_FALLBACK_WAIT_MS = 60 * 1000; // エリートが通常と当たるまでの待機 (本家のフォールバック)

  // P1-4: エリートしきい値のインメモリキャッシュ (charId → { threshold, playerCount, updatedAt })。
  // DB (FighterEliteThreshold) が正本。起動時に読み込み、1日1回再計算して更新する。
  const fighterEliteThresholds = new Map();
  let fighterEliteLastRecalcAt = 0;

  // P1-4: そのキャラ・レートがエリートかどうか。しきい値が未計算のキャラは 2000 で判定する。
  // O-ELITE-WIN: 勝率も資格に影響する (本家 Elite Smash)。本家の具体的な
  // 計算式は非公開のため近似: 勝率 50% を基準に、実効レートへ ±100 までの
  // 補正を掛ける (勝率 75% で +100、25% で -100)。試合数が少ない
  // (20 戦未満) ほど補正を小さくし、始めたばかりのプレイヤーが数戦の
  // 勝率で大きく動かないようにする。wins/losses を渡さない呼び出しは
  // 従来通りレートのみで判定する。
  function fighterIsElite(charId, rating, wins, losses) {
    const t = fighterEliteThresholds.get(charId);
    const threshold = t ? t.threshold : FIGHTER_ELITE_SMALL_THRESHOLD;
    let eff = rating;
    if (typeof wins === "number" && typeof losses === "number") {
      const games = wins + losses;
      if (games > 0) {
        const winRate = wins / games;
        const confidence = Math.min(1, games / 20);
        eff = rating + Math.max(-100, Math.min(100, (winRate - 0.5) * 400)) * confidence;
      }
    }
    return eff >= threshold;
  }

  // P1-4: 全キャラのエリートしきい値を再計算して DB とキャッシュに保存する。
  // 人数 >= 20: 上位 5% の境目 (降順で ceil(n*0.05) 番目のレート。同じレートなら
  // その全員がエリートになる)。人数 < 20: しきい値 2000 (固定)。
  // DB が読めなければ何もしない (キャッシュのまま。次回の再計算で再試行)。
  async function fighterRecalcEliteThresholds() {
    try {
      const rows = await prisma.fighterRating.findMany({ select: { charId: true, rating: true } });
      const byChar = new Map();
      for (const r of rows) {
        if (!byChar.has(r.charId)) byChar.set(r.charId, []);
        byChar.get(r.charId).push(r.rating);
      }
      for (const [charId, ratings] of byChar) {
        ratings.sort((a, b) => b - a);
        const n = ratings.length;
        const threshold = n >= FIGHTER_ELITE_MIN_PLAYERS
          ? ratings[Math.max(0, Math.ceil(n * FIGHTER_ELITE_TOP_FRAC) - 1)]
          : FIGHTER_ELITE_SMALL_THRESHOLD;
        await prisma.fighterEliteThreshold.upsert({
          where: { charId },
          update: { threshold, playerCount: n },
          create: { charId, threshold, playerCount: n },
        });
        fighterEliteThresholds.set(charId, { threshold, playerCount: n, updatedAt: Date.now() });
      }
      fighterEliteLastRecalcAt = Date.now();
      process.stdout.write(`[info] fighter elite thresholds recalculated: ${byChar.size} chars\n`);
      return true;
    } catch (e) {
      process.stderr.write("[error] fighter elite recalc failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
      return false;
    }
  }

  // P1-4: 起動時に DB のしきい値をキャッシュへ読み込む。最終再計算時刻も復元する。
  async function fighterLoadEliteThresholds() {
    try {
      const rows = await prisma.fighterEliteThreshold.findMany();
      let latest = 0;
      for (const r of rows) {
        fighterEliteThresholds.set(r.charId, { threshold: r.threshold, playerCount: r.playerCount, updatedAt: r.updatedAt ? r.updatedAt.getTime() : 0 });
        if (r.updatedAt) latest = Math.max(latest, r.updatedAt.getTime());
      }
      if (latest > 0) fighterEliteLastRecalcAt = latest;
      return true;
    } catch {
      return false;
    }
  }

  // ---- ピックフロー (P1-3) ----
  // P1-3: ステージ希望の正規化 (最大3件・重複除去・不正IDを落とす)。
  // クライアントも同じ正規化をするが、サーバー側でも必ず行う。
  // 196F: カラー番号 (0-7) をペイロードから読む。未指定・不正値は 0 (通常色)。
  function fighterColorOf(payload) {
    return typeof payload?.color === "number" && Number.isFinite(payload.color)
      ? Math.max(0, Math.min(7, Math.floor(payload.color))) : 0;
  }
  function fighterSanitizeStageWishes(wishes) {
    if (!Array.isArray(wishes)) return [];
    const out = [];
    for (const w of wishes) {
      if (typeof w !== "string") continue;
      if (!FIGHTER_STAGES.some((s) => s.id === w)) continue;
      if (out.includes(w)) continue;
      out.push(w);
      if (out.length >= 3) break;
    }
    return out;
  }

  // P1-3: 両者のステージ希望を解決する。重なりがあればその中からランダム、
  // 無ければ両者の和集合からランダム、両方空なら null (全ステージからランダムの合図)。
  // クライアント (fighterNet.ts) の resolveStageWishes と同じロジック。
  function fighterResolveStageWishes(creator, joiner) {
    const a = fighterSanitizeStageWishes(creator);
    const b = fighterSanitizeStageWishes(joiner);
    if (a.length === 0 && b.length === 0) return null;
    const overlap = a.filter((s) => b.includes(s));
    const pool = overlap.length > 0 ? overlap : [...new Set([...a, ...b])];
    return pool[Math.floor(Math.random() * pool.length)];
  }

  // オンライン対戦の結果を GameResult に書き込む (勝者 win / 敗者 loss、両切断は draw)。
  // P0-H: reason も記録する。"disconnect" は切断した側 (敗者) の行だけに付き、
  // 勝者の行は "opponent-left" になる (相手が切断したため勝った)。
  // "disconnect-both" は両行に付くが、ペナルティの集計では数えない。
  // 試合開始から10秒以内の切断はペナルティの回数に入れないため、敗者の行も
  // "opponent-left" として記録する (切断時刻は fighterLeaveMatch が残す)。
  // サーバー再起動による切断は、インメモリの試合ごと消えて fighterEndMatch が
  // 走らないため、そもそも行が作られず数えられない (自動的に除外される)。
  async function recordFighterResults(match, winner, reason, griefBySlot) {
    try {
      const rows = [];
      const startedAt = match.fightStartedAt || 0;
      const loserSlot = winner === 1 ? 1 : 0;
      const discAt = match.disconnectStartedAt ? (match.disconnectStartedAt[loserSlot] || 0) : 0;
      const earlyDisconnect = reason === "disconnect" && startedAt > 0 && discAt > 0 && discAt - startedAt < 10000;
      for (let slot = 0; slot < 2; slot++) {
        const p = match.players[slot];
        const other = match.players[slot === 0 ? 1 : 0];
        if (!p || !p.userId) continue;
        const result = winner === 0 ? "draw" : winner === slot + 1 ? "win" : "loss";
        const dealt = match.state && match.state.fighters && match.state.fighters[slot]
          ? Math.round(match.state.fighters[slot].dealt || 0) : 0;
        let rowReason = reason || "ko";
        if (reason === "disconnect") {
          rowReason = earlyDisconnect ? "opponent-left" : (slot === loserSlot ? "disconnect" : "opponent-left");
        }
        // R-P1-5: 明示的な退出も切断ペナルティの対象にする (負け逃げ防止。
        // 本家は途中退出も切断と同じ扱い)。開始 10 秒以内の退出は対象外
        // (切断と同じ)。対戦中 (fighting) の退出のみ対象で、一時停止中
        // (相手が既に切断済み) の退出は対象外。fighterLeaveMatch が
        // fighting 時の退出だけ時刻 (discAt) を残してある。
        if (reason === "opponent-left" && slot === loserSlot && startedAt > 0 && discAt > 0 && discAt - startedAt >= 10000) {
          rowReason = "disconnect";
        }
        // O-GRIEF: 自分で切断した行 (disconnect / disconnect-both) は切断
        // ペナルティの集計を優先し、通常終了の行だけ違反理由で上書きする。
        if (griefBySlot && griefBySlot[slot] && rowReason !== "disconnect" && rowReason !== "disconnect-both") {
          rowReason = griefBySlot[slot];
        }
        rows.push({ userId: p.userId, game: "fighter", result, score: dealt, opponentId: other && other.userId ? other.userId : null, reason: rowReason });
      }
      if (rows.length) await prisma.gameResult.createMany({ data: rows });
    } catch (e) {
      process.stderr.write("[error] fighter results failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
    }
  }

  function fighterStartLoop(match) {
    if (match.interval) return;
    match.lastTickAt = Date.now();
    // tickCount はインターバル回数。ゲームティックは match.simTick。
    match.tickCount = 0;
    match.interval = setInterval(() => {
      const now = Date.now();
      const dtMs = now - (match.lastTickAt || now);
      match.lastTickAt = now;
      // P0-0: ポーズ中はアキュムレータを捨てる (復帰時の入力バースト防止)。
      // lastTickAt はポーズ中も更新し続けているため、復帰時の dt バーストも無い。
      if (match.status !== "fighting") { match.accMs = 0; return; }
      // P0-0: 8ms間隔で呼び、アキュムレータで120Hzのステップに変換する。
      // (従来は fighterStepMatch に dtMs を渡すだけで、8ms < 8.333ms のため
      // 余りが捨てられ、実質シミュレーション速度がタイマージッタ依存だった)。
      match.accMs = (match.accMs || 0) + dtMs;
      if (match.accMs > 100) match.accMs = 50;
      // スローモーション (KO 時のみエンジンが立てる) は fighterStepMatch と同じ扱い:
      // slowmoT を実時間で減らし、ステップ1回あたりのコストを 1/0.35 倍にする。
      if (match.state.slowmoT > 0) match.state.slowmoT = Math.max(0, match.state.slowmoT - dtMs / 1000);
      const scale = match.state.slowmoT > 0 ? 0.35 : 1;
      const stepMs = FIGHTER_STEP_MS / scale;
      let steps = 0;
      // リプレイ記録 (138) は入力ペアの連続ランごとに1行にする
      // (fighterStepMatch と同じ {a, b, n} の形)。
      let runA = null, runB = null, runN = 0;
      const flushRun = () => {
        if (runN > 0 && match.state.recording) {
          match.state.replayFrames.push({ a: { ...runA }, b: { ...runB }, n: runN });
        }
        runN = 0;
      };
      while (match.accMs >= stepMs && steps < 6 && !match.state.over) {
        match.accMs -= stepMs;
        // P0-D: ステップ N (= simTick+1) ではティック N-D の入力を適用する。
        const targetTick = (match.simTick || 0) + 1 - (match.delayFrames || FIGHTER_DELAY_MIN);
        const in0 = fighterResolveInput(match, 0, targetTick);
        const in1 = fighterResolveInput(match, 1, targetTick);
        fighterTickOnce(match.state, [in0, in1]);
        match.simTick = (match.simTick || 0) + 1;
        steps += 1;
        if (runN > 0 && runA === in0 && runB === in1) runN += 1;
        else { flushRun(); runA = in0; runB = in1; runN = 1; }
      }
      flushRun();
      match.lastActive = now;
      match.tickCount = (match.tickCount || 0) + 1;
      // スナップショットは 30Hz (120Hz の 4 ティックごと)。
      if (match.tickCount % 4 === 0) fighterBroadcast(match);
      if (match.state.over) {
        fighterBroadcast(match);
        // 時間切れの勝敗は reason "timeout" で送る (エンジンの timeoutWin フラグで判定)。
        fighterEndMatch(match, match.state.winner, match.state.timeoutWin ? "timeout" : "ko");
      }
    }, 8);
    if (match.interval.unref) match.interval.unref();
  }

  // ソケットが対戦から抜ける。reason: "leave" (明示) / "disconnect" (切断)。
  // - 待機中: 作成者の明示 leave でのみ部屋を消す (切断は 5 分の掃除に任せ、復帰できる)。
  // - 対戦中: 明示 leave は即不戦敗。切断は 10 秒の猶予を置き、復帰しなければ不戦敗。
  function fighterLeaveMatch(socket, match, reason) {
    const slot = match.players.findIndex((p) => p && p.userId === socket.data.userId);
    if (slot < 0) return;
    const player = match.players[slot];
    if (player.socketId === socket.id) player.socketId = null;
    if (socket.data.fighterMatchId === match.id) socket.data.fighterMatchId = null;
    try { socket.leave("fighter:" + match.id); } catch { /* noop */ }
    match.lastActive = Date.now();
    if (match.status === "waiting") {
      if (reason === "leave" && slot === 0) fighterCleanup(match);
      return;
    }
    if (match.status !== "fighting" && match.status !== "paused") {
      // O-REM1: 試合終了後 (over) に抜けた場合も、残った側へ知らせる。
      // リマッチ待ちの相手が無言で抜けても、待ち表示が残り続けないようにする。
      // (抜けたソケットは既に room から出ているため、届くのは残った側だけ)。
      if (match.status === "over") {
        io.to("fighter:" + match.id).emit("fighter:opponent-left", { matchId: match.id });
      }
      return;
    }
    const other = slot === 0 ? 1 : 0;
    if (reason === "leave") {
      // R-P1-5: 明示的な退出の時刻を残す (開始 10 秒以内の退出はペナルティ
      // 対象外にするための判定に使う。切断と同じ扱い)。対戦中 (fighting)
      // の退出だけ残し、一時停止中 (相手が既に切断済み) の退出は残さない。
      if (match.status === "fighting") {
        if (!match.disconnectStartedAt) match.disconnectStartedAt = [0, 0];
        match.disconnectStartedAt[slot] = Date.now();
      }
      fighterEndMatch(match, other + 1, "opponent-left");
      return;
    }
    if (match.disconnectTimers[slot]) clearTimeout(match.disconnectTimers[slot]);
    // P0-H: 切断が起きた時刻を残す (試合開始から10秒以内の切断は
    // ペナルティの回数に入れないための判定に使う)。
    if (!match.disconnectStartedAt) match.disconnectStartedAt = [0, 0];
    match.disconnectStartedAt[slot] = Date.now();
    // P0-4: 切断中は試合を一時停止する (ティックは status !== "fighting" で止まる)。
    // 切れた側の最後の入力が押されっぱなしになるのも防ぐため入力を空にする。
    if (match.status === "fighting") {
      // O-GRIEF: 一時停止中の時間は放置に数えない (停止直前までを確定させる)。
      fighterSnapshotGriefIdle(match);
      match.status = "paused";
      match.inputs[slot] = { ...FIGHTER_EMPTY_INPUT };
      io.to("fighter:" + match.id).emit("fighter:opponent-disconnected", { matchId: match.id, slot: slot + 1 });
    }
    match.disconnectTimers[slot] = setTimeout(() => {
      match.disconnectTimers[slot] = null;
      const p = match.players[slot];
      if (!p || p.socketId) return;
      if (match.status !== "fighting" && match.status !== "paused") return;
      const otherP = match.players[other];
      if (!otherP || !otherP.socketId) {
        // 両方切れている: 不在の相手を勝者にしない。引き分けで終える。
        fighterEndMatch(match, 0, "disconnect-both");
      } else {
        fighterEndMatch(match, other + 1, "disconnect");
      }
    }, FIGHTER_DISCONNECT_GRACE_MS);
    if (match.disconnectTimers[slot].unref) match.disconnectTimers[slot].unref();
  }

  // 5 分間動きのない対戦 (待機中・終了後) を掃除する。
  setInterval(() => {
    const now = Date.now();
    for (const match of [...fighterMatches.values()]) {
      const idleMs = now - match.lastActive;
      // R-P1-6: 終了後の試合はリマッチ待ちのため 180 秒保持する
      // (FIGHTER_REMATCH_TTL_MS。旧 60 秒では結果画面で考える間に消えた)。
      if (match.status === "over" ? idleMs > FIGHTER_REMATCH_TTL_MS : idleMs > FIGHTER_IDLE_MS) fighterCleanup(match);
    }
    // O-GRIEF: 自滅 streak の古い記録を掃除する (24時間以上前のもの)。
    for (const [userId, rec] of [...fighterSdStreak.entries()]) {
      if (now - rec.updatedAt > FIGHTER_SD_STREAK_TTL_MS) fighterSdStreak.delete(userId);
    }
  }, 60 * 1000).unref();

  // P1-1: クイックプレイのキュー掃除・マッチング・状態通知 (5秒ごと)。
  setInterval(() => {
    try { fighterQuickplaySweep(); } catch { /* noop */ }
  }, FIGHTER_QP_SWEEP_MS).unref();

  // P1-4: エリートしきい値の読み込みと再計算。起動時に DB から読み込み、
  // 空か 24時間以上古ければすぐ再計算する。その後は 1時間ごとに確認して
  // 24時間以上経っていたら再計算する (1日1回)。
  fighterLoadEliteThresholds().then(() => {
    if (fighterEliteThresholds.size === 0 || Date.now() - fighterEliteLastRecalcAt >= FIGHTER_ELITE_RECALC_MS) {
      fighterRecalcEliteThresholds().catch(() => {});
    }
  }).catch(() => {});
  setInterval(() => {
    try {
      if (Date.now() - fighterEliteLastRecalcAt >= FIGHTER_ELITE_RECALC_MS) fighterRecalcEliteThresholds().catch(() => {});
    } catch { /* noop */ }
  }, 60 * 60 * 1000).unref();

  io.on("connection", (socket) => {
    process.stdout.write(`[info] socket connected ${socket.id}\n`);
    // 認証済みソケットは接続直後から本人のuser roomへ参加し、
    // サーバー一覧変更通知をjoin:user前でも受信できるようにする。
    // presenceもここで先に登録する。Reactの子コンポーネントが
    // presence:subscribeを親のRealtimeConnectorより先に送る場合があり、
    // join:user待ちだと自分を含むオンライン一覧が一時的に0になる。
    if (isSocketTokenValid(socket) && socket.data.userId) {
      socket.join(`user:${socket.data.userId}`);
      registerPresenceSocket(socket, socket.data.userId);
    }

    // 在席情報(非表示/ステータス)はDBとサーバー側のユーザー設定が正。
    // クライアントがSSR時の古い値を送ってきても上書きしない(接続・再接続のたびに
    // 「非表示」や「取り込み中」が元に戻る原因だった)。
    socket.on("join:user", () => {
      if (!isSocketTokenValid(socket) || !socket.data.userId) return;
      socket.join(`user:${socket.data.userId}`);
      if (!socket.data.initialJoin) registerPresenceSocket(socket, socket.data.userId);
    });

    socket.on("presence:visibility", (payload) => {
      if (!socket.data.userId || typeof payload?.hidden !== "boolean") return;
      setUserHidden(socket.data.userId, payload.hidden);
    });

    // オンライン/退席中/取り込み中の切り替え(Discord風のステータスピッカーから送信)
    socket.on("presence:set-status", (payload) => {
      if (!socket.data.userId || typeof payload?.status !== "string") return;
      setUserStatus(socket.data.userId, payload.status);
    });

    socket.on("presence:subscribe", (payload) => {
      if (!isSocketTokenValid(socket)) return;
      const ids = Array.isArray(payload?.userIds)
        ? [...new Set(payload.userIds.filter((id) => typeof id === "string" && id))].slice(0, 2000)
        : [];
      // P1-7: 購読関係を記録する。emitPresence はこの集合 + 本人の部屋だけに送る。
      // 複数のフックが同じソケットを共有するため、購読は和集合で追加する
      // (置き換えると他のフックの購読が消える。詳細は addPresenceWatching を参照)。
      addPresenceWatching(socket, ids);
      // `queried` を付けて返す: 複数のフックが同じソケットのスナップショットを受け取るため、
      // 受信側は「問い合わせた範囲のID」だけを更新する(他フックの結果で自分の一覧がオフラインに戻るのを防ぐ)
      socket.emit("presence:snapshot", {
        userIds: ids.filter(isUserOnline),
        statuses: Object.fromEntries(ids.map((id) => [id, getStatus(id)])),
        queried: ids,
      });
    });
    // P1-7: 従来は no-op だった。購読解除時は emitPresence の送付先から外す。
    // フックは unmount 時に { userIds } を付けて送る。
    socket.on("presence:unsubscribe", (payload) => {
      removePresenceWatching(socket, Array.isArray(payload?.userIds) ? payload.userIds : undefined);
    });

    socket.on("join:dm", ({ a, b }) => {
      if (!isSocketTokenValid(socket)) return;
      if (a && b && [a, b].includes(socket.data.userId)) {
        const room = [a, b].sort().join(":");
        socket.join(`dm:${room}`);
      }
    });

    socket.on("join:channel", async (channelId, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      if (!isSocketTokenValid(socket) || !channelId) {
        reply({ ok: false, error: "unauthorized" });
        return;
      }
      if (await canJoinChannel(socket.data.userId, channelId)) {
        socket.join(`channel:${channelId}`);
        reply({ ok: true });
      } else {
        socket.emit("room:denied", { type: "channel", id: channelId });
        reply({ ok: false, error: "denied" });
      }
    });
    socket.on("leave:channel", (channelId) => {
      if (channelId) socket.leave(`channel:${channelId}`);
    });

    socket.on("join:timeline", () => socket.join("timeline"));
    socket.on("join:server", async (serverId, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!serverId || !isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const member = await prisma.serverMember.findUnique({
          where: { userId_serverId: { userId: socket.data.userId, serverId } },
          select: { id: true },
        });
        if (!member) return reply({ ok: false, error: "denied" });
        socket.join(`server:${serverId}`);
        reply({ ok: true });
      } catch {
        reply({ ok: false, error: "failed" });
      }
    });
    socket.on("leave:server", (serverId) => {
      if (serverId) socket.leave(`server:${serverId}`);
    });

    socket.on("join:group", async (conversationId) => {
      if (!isSocketTokenValid(socket) || !conversationId) return;
      if (await canJoinGroup(socket.data.userId, conversationId)) {
        socket.join(`group:${conversationId}`);
        // 既に通話中なら、開いた直後からバナーが出るよう今の参加状態を1回送る。
        const room = voiceRooms.get(`group:${conversationId}`);
        if (room && room.size > 0) {
          socket.emit("group:call-state", {
            groupId: conversationId,
            participants: Array.from(room.values()).map((p) => ({ userId: p.userId, displayName: p.displayName, avatarUrl: p.avatarUrl })),
          });
        }
      } else socket.emit("room:denied", { type: "group", id: conversationId });
    });
    socket.on("leave:group", (conversationId) => {
      if (conversationId) socket.leave(`group:${conversationId}`);
    });

    // ---- 伝言ゲーム (game:*) ----
    // すべて game:<gameId> 部屋内。認証は接続時の io.use 済みで、各イベントでも
    // canJoinChannel() でチャンネル参加権限を確認し、提出系は GamePlayer の在籍も確認する。
    // 課題 (game:step-assigned) は user 部屋へ個別送信し、ルーム全体には送らない。
    socket.on("game:create", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        if (gameRateLimited(`game:create:${userId}`, 5, 60 * 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const channelId = typeof payload?.channelId === "string" ? payload.channelId : "";
        const roundLength = [30, 60, 90].includes(payload?.roundLength) ? payload.roundLength : 60;
        const maxPlayers = Number.isInteger(payload?.maxPlayers) ? Math.min(30, Math.max(2, payload.maxPlayers)) : 10;
        if (!channelId || !(await canJoinChannel(userId, channelId))) return reply({ ok: false, error: "denied" });
        const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { serverId: true } });
        if (!channel) return reply({ ok: false, error: "not-found" });
        const existing = await prisma.game.findFirst({
          where: { channelId, status: { in: ["lobby", "prompt", "drawing", "guessing", "reveal"] } },
          select: { id: true },
        });
        if (existing) return reply({ ok: false, error: "already-running", gameId: existing.id });
        const game = await prisma.game.create({
          data: {
            serverId: channel.serverId, channelId, hostId: userId, status: "lobby",
            roundLength, maxPlayers,
            players: { create: { userId, isHost: true } },
          },
        });
        await postGameSystemMessage(game, "invite", socket.data.displayName || "誰か");
        socket.join(`game:${game.id}`);
        const fresh = await loadGameFull(game.id);
        if (fresh) emitGameState(fresh);
        reply({ ok: true, gameId: game.id });
      } catch (e) {
        process.stderr.write(`[error] game:create failed: ${e instanceof Error ? e.message : String(e)}\n`);
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("game:join", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const gameId = typeof payload?.gameId === "string" ? payload.gameId : (typeof payload === "string" ? payload : "");
        const userId = socket.data.userId;
        if (gameRateLimited(`game:join:${userId}`, 10, 10 * 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        if (!(await canJoinChannel(userId, game.channelId))) return reply({ ok: false, error: "denied" });
        if (game.status !== "lobby") return reply({ ok: false, error: "already-started" });
        const existing = (game.players || []).find((p) => p.userId === userId);
        const activeCount = (game.players || []).filter((p) => !p.leftAt).length;
        if (!existing && activeCount >= game.maxPlayers) return reply({ ok: false, error: "full" });
        // 並行して呼ばれても安全なよう upsert にする (REST 参加と同時実行される)。
        // 既存なら復帰 (leftAt を消す)、無ければ新規作成。@@unique([gameId, userId])。
        await prisma.gamePlayer.upsert({
          where: { gameId_userId: { gameId, userId } },
          update: { leftAt: null },
          create: { gameId, userId },
        });
        socket.join(`game:${gameId}`);
        const fresh = await loadGameFull(gameId);
        if (fresh) emitGameState(fresh);
        reply({ ok: true, gameId });
      } catch (e) {
        process.stderr.write(`[error] game:join failed: ${e instanceof Error ? e.message : String(e)}\n`);
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("game:leave", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const gameId = typeof payload?.gameId === "string" ? payload.gameId : (typeof payload === "string" ? payload : "");
        const userId = socket.data.userId;
        if (gameRateLimited(`game:leave:${userId}`, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        const me = (game.players || []).find((p) => p.userId === userId);
        if (!me || me.leftAt) return reply({ ok: true, gameId });
        socket.leave(`game:${gameId}`);
        await prisma.gamePlayer.update({ where: { id: me.id }, data: { leftAt: new Date() } });
        // 進行中の離脱: その人のチェーンは残りのプレイヤーで回し続け、
        // 担当ステップはスキップ扱い (GameStep 無しで次へ進む)。
        const after = await transferGameHost(game);
        if (after) {
          if (GAME_ACTIVE.has(after.status)) {
            await maybeAdvanceGame(gameId);
            // ホスト交代だけでも画面に反映する（maybeAdvanceGame が
            // 何も進めなかった場合、ここで送らないと王冠・進行権が
            // 次の提出/タイマーまで古いままになる）。
            const latest = await loadGameFull(gameId);
            if (latest) emitGameState(latest);
          } else emitGameState(after);
        }
        reply({ ok: true, gameId });
      } catch (e) {
        process.stderr.write(`[error] game:leave failed: ${e instanceof Error ? e.message : String(e)}\n`);
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("game:kick", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const gameId = typeof payload?.gameId === "string" ? payload.gameId : "";
        const targetId = typeof payload?.userId === "string" ? payload.userId : "";
        const userId = socket.data.userId;
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        if (game.hostId !== userId) return reply({ ok: false, error: "not-host" });
        const target = (game.players || []).find((p) => p.userId === targetId);
        if (!target || target.leftAt || targetId === userId) return reply({ ok: false, error: "invalid-target" });
        await prisma.gamePlayer.update({ where: { id: target.id }, data: { leftAt: new Date() } });
        // キックされた人のソケットを game ルームから外す。
        try {
          const sockets = await io.in(`game:${gameId}`).fetchSockets();
          for (const s of sockets) {
            if (s.data?.userId === targetId) {
              const live = io.sockets.sockets.get(s.id);
              if (live) live.leave(`game:${gameId}`);
            }
          }
        } catch { /* ルーム退出の失敗は致命傷ではない (次の state で弾かれる) */ }
        io.to(`user:${targetId}`).emit("game:kicked", { gameId });
        const after = await transferGameHost(game);
        if (after) {
          if (GAME_ACTIVE.has(after.status)) {
            await maybeAdvanceGame(gameId);
            // ホスト交代だけでも画面に反映する（maybeAdvanceGame が
            // 何も進めなかった場合、ここで送らないと王冠・進行権が
            // 次の提出/タイマーまで古いままになる）。
            const latest = await loadGameFull(gameId);
            if (latest) emitGameState(latest);
          } else emitGameState(after);
        }
        reply({ ok: true, gameId });
      } catch (e) {
        process.stderr.write(`[error] game:kick failed: ${e instanceof Error ? e.message : String(e)}\n`);
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("game:start", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const gameId = typeof payload?.gameId === "string" ? payload.gameId : (typeof payload === "string" ? payload : "");
        const userId = socket.data.userId;
        if (gameRateLimited(`game:start:${userId}`, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        if (game.hostId !== userId) return reply({ ok: false, error: "not-host" });
        if (game.status !== "lobby") return reply({ ok: false, error: "already-started" });
        const order = gameOrderOf(game).filter((p) => !p.leftAt);
        if (order.length < 2) return reply({ ok: false, error: "need-players" });
        // ロビーのメンバーに「開始中…」を見せる (ホストの開始ボタンと同じ
        // タイミング)。game:state が届くか失敗して state が送られるまで表示する。
        io.to(`game:${gameId}`).emit("game:starting", { gameId });
        if (game.channelId) io.to(`channel:${game.channelId}`).emit("game:starting", { gameId });
        // チェーンは開始時の人数分。position = 開始時のプレイヤー順序。
        // createMany と status 更新は1トランザクションにまとめる（途中で止まると
        // チェーンだけ残った開始不能なゲームになる）。再試行で unique に当たらない
        // よう skipDuplicates も付ける。
        // 196V (P2-15): 開始の二重実行で stepEndsAt が書き直されないよう、
        // status 更新を条件付き (updateMany + status: "lobby") にする。
        // ソケット開始と REST 開始が同時にロビー判定を通過しても、片方だけが
        // 通り、もう片方は already-started になる (advanceGameStep と同じパターン)。
        const stepEndsAt = new Date(Date.now() + game.roundLength * 1000);
        const started = await prisma.$transaction(async (tx) => {
          const updated = await tx.game.updateMany({
            where: { id: gameId, status: "lobby" },
            data: { status: "prompt", currentStep: 0, stepEndsAt },
          });
          if (updated.count === 0) return false;
          await tx.gameChain.createMany({
            data: order.map((p, i) => ({ gameId, originUserId: p.userId, position: i })),
            skipDuplicates: true,
          });
          return true;
        });
        if (!started) return reply({ ok: false, error: "already-started" });
        const fresh = await loadGameFull(gameId);
        if (!fresh) return reply({ ok: false, error: "failed" });
        emitGameState(fresh);
        emitGameAssignments(fresh);
        scheduleGameStepTimer(fresh);
        reply({ ok: true, gameId });
      } catch (e) {
        process.stderr.write(`[error] game:start failed: ${e instanceof Error ? e.message : String(e)}\n`);
        // 開始中の表示を今の状態で消す (失敗してもロビーに戻る。成功して
        // いた場合は prompt の state が届く)。
        const f = await loadGameFull(gameId).catch(() => null);
        if (f) emitGameState(f);
        reply({ ok: false, error: "failed" });
      }
    });

    async function submitGameText(socket, payload, acknowledge, expectedKind) {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const gameId = typeof payload?.gameId === "string" ? payload.gameId : "";
        const text = typeof payload?.text === "string" ? payload.text.trim() : "";
        const userId = socket.data.userId;
        if (gameRateLimited(`game:submit:${userId}`, 20, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        if (!text || text.length > 140 || !GAME_TEXT_RE.test(text)) return reply({ ok: false, error: "invalid-text" });
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        const assignment = assignmentOf(game, userId);
        if (!assignment) return reply({ ok: false, error: "not-player" });
        // submit-prompt は step 0 のお題、submit-guess は推測文ステップでのみ有効。
        if (assignment.kind !== expectedKind) return reply({ ok: false, error: "wrong-step" });
        const existing = await prisma.gameStep.findFirst({ where: { chainId: assignment.chainId, stepIndex: assignment.stepIndex } });
        // 196V (P2-16): 提出済みのステップへの再提出は拒否する (同一著者の
        // 上書きも不可)。並行する2つの提出が両方チェックをすり抜けた場合は
        // upsert で同一内容が書き込まれるだけなので、P2002 回避のための
        // upsert はそのまま残す。
        if (existing) return reply({ ok: false, error: "already-submitted" });
        // 並行する2つの提出で片方の create が unique 違反 (P2002) になり
        // 「失敗しました」と誤表示されるのを防ぐため upsert にする。
        await prisma.gameStep.upsert({
          where: { chainId_stepIndex: { chainId: assignment.chainId, stepIndex: assignment.stepIndex } },
          update: { text },
          create: { chainId: assignment.chainId, stepIndex: assignment.stepIndex, kind: gameStepDbKind(assignment.stepIndex), authorId: userId, text },
        });
        const fresh = await loadGameFull(gameId);
        if (fresh) emitGameState(fresh);
        reply({ ok: true, gameId, submitted: true });
        await maybeAdvanceGame(gameId);
      } catch (e) {
        process.stderr.write(`[error] game:submit-text failed: ${e instanceof Error ? e.message : String(e)}\n`);
        reply({ ok: false, error: "failed" });
      }
    }
    socket.on("game:submit-prompt", (payload, acknowledge) => submitGameText(socket, payload, acknowledge, "prompt"));
    socket.on("game:submit-guess", (payload, acknowledge) => submitGameText(socket, payload, acknowledge, "guessing"));

    socket.on("game:submit-drawing", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const gameId = typeof payload?.gameId === "string" ? payload.gameId : "";
        const imageUrl = typeof payload?.imageUrl === "string" ? payload.imageUrl : "";
        const userId = socket.data.userId;
        if (gameRateLimited(`game:submit:${userId}`, 20, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        // 描画は /api/upload ("games") 経由の PNG のみ。ImageKit の URL が
        // 設定済みならそのホストに限定し、外部 URL の差し替えを防ぐ。
        let urlOk = /^https:\/\//i.test(imageUrl) && imageUrl.length <= 2048;
        if (urlOk && process.env.IMAGEKIT_URL_ENDPOINT) {
          try {
            const expected = new URL(String(process.env.IMAGEKIT_URL_ENDPOINT).replace(/\/$/, ""));
            urlOk = new URL(imageUrl).hostname === expected.hostname;
          } catch { urlOk = false; }
        }
        if (!urlOk) return reply({ ok: false, error: "invalid-image" });
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        const assignment = assignmentOf(game, userId);
        if (!assignment) return reply({ ok: false, error: "not-player" });
        if (assignment.kind !== "drawing") return reply({ ok: false, error: "wrong-step" });
        const existing = await prisma.gameStep.findFirst({ where: { chainId: assignment.chainId, stepIndex: assignment.stepIndex } });
        // 196V (P2-16): 提出済みのステップへの再提出は拒否する (同一著者の
        // 上書きも不可)。並行する2つの提出が両方チェックをすり抜けた場合は
        // upsert で同一内容が書き込まれるだけなので、P2002 回避のための
        // upsert はそのまま残す。
        if (existing) return reply({ ok: false, error: "already-submitted" });
        // 並行する2つの提出で片方の create が unique 違反 (P2002) になり
        // 「失敗しました」と誤表示されるのを防ぐため upsert にする。
        await prisma.gameStep.upsert({
          where: { chainId_stepIndex: { chainId: assignment.chainId, stepIndex: assignment.stepIndex } },
          update: { imageUrl },
          create: { chainId: assignment.chainId, stepIndex: assignment.stepIndex, kind: "drawing", authorId: userId, imageUrl },
        });
        const fresh = await loadGameFull(gameId);
        if (fresh) emitGameState(fresh);
        reply({ ok: true, gameId, submitted: true });
        await maybeAdvanceGame(gameId);
      } catch (e) {
        process.stderr.write(`[error] game:submit-drawing failed: ${e instanceof Error ? e.message : String(e)}\n`);
        reply({ ok: false, error: "failed" });
      }
    });

    // 発表の進行: ホストが 1 チェーンずつ進める。全チェーンを見終わったら finished。
    socket.on("game:next", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        if (gameRateLimited(`game:next:${socket.data.userId}`, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const gameId = typeof payload?.gameId === "string" ? payload.gameId : (typeof payload === "string" ? payload : "");
        reply(await advanceGameReveal(gameId, socket.data.userId));
      } catch (e) {
        process.stderr.write(`[error] game:next failed: ${e instanceof Error ? e.message : String(e)}\n`);
        reply({ ok: false, error: "failed" });
      }
    });

    // 発表の再送 (発表中の参加者が再接続したとき等)。発表中でなければ何もしない。
    // P2-7: 観戦者も再送を受け取れる (観戦登録済みのチャンネルメンバーのみ)。
    socket.on("game:reveal", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const gameId = typeof payload?.gameId === "string" ? payload.gameId : (typeof payload === "string" ? payload : "");
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        if (game.status !== "reveal") return reply({ ok: false, error: "not-reveal" });
        const isPlayer = (game.players || []).some((p) => p.userId === socket.data.userId);
        const isSpectator = !isPlayer && !!gameSpectators.get(gameId)?.has(socket.data.userId);
        if (!isPlayer && !isSpectator) return reply({ ok: false, error: "denied" });
        emitGameReveal(game, gameRevealIndex.get(gameId) || 0);
        reply({ ok: true, gameId });
      } catch {
        reply({ ok: false, error: "failed" });
      }
    });

    // 再接続時の復帰: 現在の state と自分の課題を再送する。提出済みかどうかは
    // GameStep の有無で判定するため、再接続後に二重提出にはならない
    // (提出済みのステップは上書き更新になる)。
    socket.on("game:sync", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const gameId = typeof payload?.gameId === "string" ? payload.gameId : (typeof payload === "string" ? payload : "");
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        if (!(await canJoinChannel(socket.data.userId, game.channelId))) return reply({ ok: false, error: "denied" });
        const isPlayer = (game.players || []).some((p) => p.userId === socket.data.userId && !p.leftAt);
        if (isPlayer) socket.join(`game:${gameId}`);
        socket.emit("game:state", serializeGamePublic(game));
        if (isPlayer) {
          const assignment = assignmentOf(game, socket.data.userId);
          if (assignment) socket.emit("game:step-assigned", { gameId, assignment });
          if (game.status === "reveal") emitGameReveal(game, gameRevealIndex.get(gameId) || 0);
        }
        reply({ ok: true, gameId });
      } catch {
        reply({ ok: false, error: "failed" });
      }
    });

    // P2-7: 観戦 (read-only)。進行中・発表中のゲームを、チャンネルが見られる
    // メンバーが提出なしで見られるようにする。game:<id> ルームに参加するため
    // 公開 state (game:state) と発表 (game:reveal) は届くが、課題
    // (game:step-assigned) は user:<id> 部屋への個別送信のため観戦者には届かない。
    // 提出ハンドラは assignmentOf が null なら拒否するため、観戦者は提出できない。
    // ロビー (参加するなら game:join) と終了済み (結果は REST で見られる) は対象外。
    socket.on("game:watch", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const gameId = typeof payload?.gameId === "string" ? payload.gameId : (typeof payload === "string" ? payload : "");
        const userId = socket.data.userId;
        if (gameRateLimited(`game:watch:${userId}`, 10, 10 * 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        if (!(await canJoinChannel(userId, game.channelId))) return reply({ ok: false, error: "denied" });
        if (!GAME_ACTIVE.has(game.status) && game.status !== "reveal") return reply({ ok: false, error: "not-watchable" });
        const isPlayer = (game.players || []).some((p) => p.userId === userId && !p.leftAt);
        if (isPlayer) return reply({ ok: false, error: "already-player" });
        socket.join(`game:${gameId}`);
        addGameSpectator(gameId, userId);
        socket.emit("game:state", serializeGamePublic(game));
        if (game.status === "reveal") emitGameReveal(game, gameRevealIndex.get(gameId) || 0);
        reply({ ok: true, gameId });
      } catch (e) {
        process.stderr.write(`[error] game:watch failed: ${e instanceof Error ? e.message : String(e)}\\n`);
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("game:unwatch", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        const gameId = typeof payload?.gameId === "string" ? payload.gameId : (typeof payload === "string" ? payload : "");
        if (gameId) {
          socket.leave(`game:${gameId}`);
          removeGameSpectator(gameId, socket.data.userId);
        }
        reply({ ok: true, gameId });
      } catch {
        reply({ ok: false, error: "failed" });
      }

    // ---- スマッシュ対戦 オンライン (fighter:*) ----
    // サーバー権威: エンジンはサーバー側だけで回し、30Hz でスナップショットを送る。
    // クライアントは描画のみ (ロールバック無し)。
    socket.on("fighter:create", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        if (gameRateLimited("fighter:create:" + userId, 5, 60 * 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        // P0-H + O-GRIEF: 切断・放置/自滅ペナルティのゲート (5回以上で30分間の利用停止)。
        const gate = await fighterCheckPlayGate(userId);
        if (gate.blocked) return reply(fighterSuspendedReply(gate));
        // 既存の対戦に参加中なら先に抜ける (途中なら不戦敗)。
        const prev = fighterMatchOf(socket);
        if (prev) fighterLeaveMatch(socket, prev, "leave");
        // P1-1: クイックプレイのキューに入っていたら抜ける (自作ルーム優先)。
        fighterQuickplayRemove(userId);
        const stageId = typeof payload?.stageId === "string" && fighterGetStage(payload.stageId).id === payload.stageId
          ? payload.stageId
          : FIGHTER_STAGES[Math.floor(Math.random() * FIGHTER_STAGES.length)].id;
        // P1 のキャラクター (指定なし・不正値はマリオ)。
        const p1Char = typeof payload?.charId === "string" && FIGHTER_CHARACTERS[payload.charId]
          ? payload.charId
          : "mario";
        const p1Color = fighterColorOf(payload);
        const id = fighterMakeCode();
        const name = socket.data.displayName || "プレイヤー1";
        // ルール (クライアントが送る。なければ既定 3ストック・時間なし)。
        // P1-10: ストック 1〜9・時間 0〜720秒 (12分) まで受け付ける。
        const stocks = typeof payload?.stocks === "number" ? Math.max(1, Math.min(9, Math.floor(payload.stocks))) : 3;
        const timeLimit = typeof payload?.timeLimit === "number" ? Math.max(0, Math.min(720, Math.floor(payload.timeLimit))) : 0;
        // O-HP: 体力制 (0 = % 制、100/150/200/250/300)。コード招待戦でも選べる。
        // ローカル対戦も同じ createMatch の staminaHp で選べる (UI は視覚ラウンド)。
        const staminaHp = [100, 150, 200, 250, 300].includes(Math.floor(payload?.staminaHp ?? 0)) ? Math.floor(payload.staminaHp) : 0;
        // S-CTL1: タップジャンプ・スティック感度 (作成者の設定が部屋全体に適用)。
        // 不正値は既定 (ON・中) に寄せる。
        const tapJump = typeof payload?.tapJump === "boolean" ? payload.tapJump : true;
        const stickSensitivity = [0.5, 1, 1.5].includes(payload?.stickSensitivity) ? payload.stickSensitivity : 1;
        // P1-3: 作成者のステージ希望 (第1〜第3希望) を保存する。stageId は
        // 引き続き仮のステージとして使う (参加者が来るまで決まらないため)。
        const stageWishes = fighterSanitizeStageWishes(payload?.stageWishes);
        const match = {
          id, status: "waiting", stageId, stageWishes,
          // R-P1-1: 最初に選んだルール (リマッチはこの値で再戦する。
          // state.fighters[].stocks は試合中に減る「残りストック」のため使わない)。
          stocks, timeLimit, staminaHp, tapJump, stickSensitivity,
          state: fighterCreateMatchState({ stageId, p1Name: name, p2Name: "対戦相手", p1Char, stocks, timeLimit, staminaHp, tapJump, stickSensitivity }),
          // 196F: 両スロットのカラー番号 [1P, 2P]。fighter:start で両者に送る。
          colors: [p1Color, 0],
          players: [
            { userId, socketId: socket.id, name, slot: 1, rttMs: [] },
            null,
          ],
          inputs: [{ ...FIGHTER_EMPTY_INPUT }, { ...FIGHTER_EMPTY_INPUT }],
          seqs: [0, 0],
          createdAt: Date.now(), lastActive: Date.now(),
          interval: null, tickCount: 0, lastTickAt: 0,
          disconnectTimers: [null, null],
          // 139 P0-0/P0-D/P0-E: ティック・遅延・入力キューの状態。
          accMs: 0, simTick: 0, delayFrames: FIGHTER_DELAY_MIN,
          inputQueue: [[], []], lastApplied: [{ ...FIGHTER_EMPTY_INPUT }, { ...FIGHTER_EMPTY_INPUT }],
          dropCount: [0, 0], dropAt: [[], []], hasTickedInput: [false, false],
          lastDelayChangeAt: 0, netInterval: null,
          // P0-H: ペナルティ判定用の時刻 (試合開始・各スロットの切断)。
          fightStartedAt: 0, disconnectStartedAt: [0, 0], tickHistory: [],
        };
        fighterMatches.set(id, match);
        socket.data.fighterMatchId = id;
        socket.join("fighter:" + id);
        // P0-B: ロビー待機中の RTT も測っておく (初期 D の計算に使う)。
        fighterStartNetLoop(match);
        // P0-H: 警告 (3回以上) は成功応答に載せる (クライアントがロビーで表示する)。
        reply({ ok: true, matchId: id, url: "/games?fighter=" + id, ...fighterGateWarningPart(gate) });
      } catch (e) {
        process.stderr.write("[error] fighter:create failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("fighter:join", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        const code = (typeof payload?.matchId === "string" ? payload.matchId : (typeof payload === "string" ? payload : "")).trim().toUpperCase();
        const match = fighterMatches.get(code);
        if (!match) return reply({ ok: false, error: "not-found" });
        const prev = fighterMatchOf(socket);
        if (prev && prev !== match) fighterLeaveMatch(socket, prev, "leave");
        // P1-1: クイックプレイのキューに入っていたら抜ける (コード参加優先)。
        fighterQuickplayRemove(userId);
        const name = socket.data.displayName || "プレイヤー2";
        const existingSlot = match.players.findIndex((p) => p && p.userId === userId);
        if (existingSlot >= 0) {
          // 切断からの復帰 (同じユーザー)。
          const p = match.players[existingSlot];
          if (match.disconnectTimers[existingSlot]) { clearTimeout(match.disconnectTimers[existingSlot]); match.disconnectTimers[existingSlot] = null; }
          p.socketId = socket.id;
          // O-SEQ1: 再参加時はサーバー側の入力 seq を 0 へ戻す。
          // クライアントは startInputLoop() のたびに seq=0 から送り直すため、
          // リセットしないと切断前の seq 値に追いつくまで全入力が捨てられる
          // (切断前のプレイ時間とほぼ同じ秒数だけ操作不能になる)。
          match.seqs[existingSlot] = 0;
          match.inputs[existingSlot] = { ...FIGHTER_EMPTY_INPUT };
          // P0-D/P0-0: 復帰時はキューを空にし、accMs を捨てる
          // (復帰前の古い入力は使わない。§3.3.4)。
          match.inputQueue[existingSlot] = [];
          match.lastApplied[existingSlot] = { ...FIGHTER_EMPTY_INPUT };
          match.accMs = 0;
          p.name = name;
          match.state.fighters[existingSlot].name = name;
          socket.data.fighterMatchId = match.id;
          socket.join("fighter:" + match.id);
          match.lastActive = Date.now();
          fighterStartNetLoop(match);
          // P0-4: 切断猶予中の一時停止から復帰する。
          if (match.status === "paused") {
            match.status = "fighting";
            io.to("fighter:" + match.id).emit("fighter:opponent-reconnected", { matchId: match.id, slot: existingSlot + 1 });
          }
          io.to(socket.id).emit("fighter:state", { matchId: match.id, state: match.state, tick: match.simTick || 0, at: Date.now() });
          // R-P1-2: 終了済みの試合への再参加なら fighter:end を再送する
          // (終了の瞬間に切断していた場合、結果画面が出ないため)。
          if (match.status === "over" && match.endInfo) {
            io.to(socket.id).emit("fighter:end", { matchId: match.id, ...match.endInfo });
          }
          return reply({ ok: true, matchId: match.id, you: existingSlot + 1, started: match.status !== "waiting", stageId: match.stageId, ...(match.status === "over" && match.endInfo ? { over: true, endInfo: match.endInfo } : {}) });
        }
        if (match.status !== "waiting") return reply({ ok: false, error: "already-started" });
        if (match.players[1]) return reply({ ok: false, error: "full" });
        // O-GHOST1: 作成者が待機中に切断していたら、幽霊試合を作らない。
        // players[0].socketId が null = 作成者のソケットが無い (切断済み)。
        // 作成者が戻れば socketId が復活し、再び参加できる。
        if (match.players[0] && !match.players[0].socketId) return reply({ ok: false, error: "creator-gone" });
        // P0-H + O-GRIEF: 切断・放置/自滅ペナルティのゲート (新規参加のみ。既存スロットへの復帰は
        // 対象外で、自分の試合に戻れなくなるのを防ぐ)。
        const gate = await fighterCheckPlayGate(userId);
        if (gate.blocked) return reply(fighterSuspendedReply(gate));
        // O-BLK: ブロック関係のある相手の部屋には入れない (本家通り)。
        // 新規参加のみ。既存スロットへの復帰は対象外 (上記の復帰分岐で
        // 既に返っているため、ここには来ない)。
        const hostId = match.players[0] ? match.players[0].userId : null;
        if (hostId && hostId !== userId && (await fighterIsBlocked(userId, hostId))) {
          return reply({ ok: false, error: "blocked", ...fighterGateWarningPart(gate) });
        }
        match.players[1] = { userId, socketId: socket.id, name, slot: 2, rttMs: [] };
        // P2 のキャラクター指定があれば反映する (指定なし・旧クライアントは
        // 作成時の既定 (リンク) のまま)。まだ試合が始まっていないため、
        // ファイターを作り直しても安全 (体格・ジャンプ回数もキャラ準拠)。
        if (typeof payload?.charId === "string" && FIGHTER_CHARACTERS[payload.charId]) {
          const stage = fighterGetStage(match.stageId);
          // O-HP: 体力制のときは P2 も満タン HP で作り直す (移植エンジンが
          // staminaHp を受け取るのはパイプライン実行後。それまでは無視される)。
          match.state.fighters[1] = fighterCreateFighter(2, name, stage.spawns[1], -1, match.state.fighters[1].stocks, payload.charId, match.staminaHp ?? match.state.staminaHp ?? 0);
        } else {
          match.state.fighters[1].name = name;
        }
        // 196F: P2 のカラー番号を記録する。
        if (!match.colors) match.colors = [0, 0];
        match.colors[1] = fighterColorOf(payload);
        // P1-3: 両者のステージ希望でステージを決め直す。決まったステージが
        // 作成者の仮ステージと違う場合は、試合状態をそのステージで作り直す
        // (キャラ・ストック・制限時間は引き継ぐ)。両方希望なし (旧クライアント)
        // の場合は null が返り、作成者のステージのままにする。
        const resolvedStage = fighterResolveStageWishes(match.stageWishes, payload?.stageWishes);
        if (resolvedStage && resolvedStage !== match.stageId) {
          const p1Char = match.state.fighters[0] ? match.state.fighters[0].charId : "mario";
          const p2Char = match.state.fighters[1] ? match.state.fighters[1].charId : "link";
          const stocks = match.state.fighters[0] ? match.state.fighters[0].stocks : 3;
          const timeLimit = match.state.timeLimit ?? 0;
          const staminaHp = match.staminaHp ?? match.state.staminaHp ?? 0;
          // S-CTL1: 作成者のタップジャンプ・感度を引き継ぐ。
          const tapJump = match.tapJump ?? match.state.tapJump ?? true;
          const stickSensitivity = match.stickSensitivity ?? match.state.stickSensitivity ?? 1;
          match.stageId = resolvedStage;
          match.state = fighterCreateMatchState({
            stageId: resolvedStage, stocks, timeLimit, staminaHp, tapJump, stickSensitivity,
            p1Name: match.players[0] ? match.players[0].name : "プレイヤー1", p2Name: name,
            p1Char, p2Char,
          });
        }
        match.status = "fighting";
        match.lastActive = Date.now();
        // P0-H: 試合開始時刻を残す (10秒以内の切断はペナルティ対象外)。
        match.fightStartedAt = Date.now();
        match.tickHistory = [];
        socket.data.fighterMatchId = match.id;
        socket.join("fighter:" + match.id);
        const p1 = match.players[0];
        if (p1 && p1.socketId) io.to(p1.socketId).emit("fighter:start", { matchId: match.id, stageId: match.stageId, you: 1, opponentName: name, opponentId: userId, colors: match.colors ?? [0, 0] });
        io.to(socket.id).emit("fighter:start", { matchId: match.id, stageId: match.stageId, you: 2, opponentName: p1 ? p1.name : "プレイヤー1", opponentId: p1 ? p1.userId : null, colors: match.colors ?? [0, 0] });
        fighterStartLoop(match);
        fighterStartNetLoop(match);
        fighterBroadcast(match);
        reply({ ok: true, matchId: match.id, you: 2, started: true, stageId: match.stageId, ...fighterGateWarningPart(gate) });
      } catch (e) {
        process.stderr.write("[error] fighter:join failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // R-P1-3: 自分が参加中の対戦を探して復帰する (クイックプレイはコードが
    // ないため、fighter:start を取り逃すと試合に戻れなかった)。
    // ページリロード後やマッチ直後の切断時にクライアントが呼ぶ。
    // 見つかれば matchId を返し、クライアントは fighter:join で再参加する。
    // 終了済みの試合でも endInfo を返し、結果画面を出せるようにする。
    socket.on("fighter:recover", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        for (const match of fighterMatches.values()) {
          const slot = match.players.findIndex((p) => p && p.userId === userId);
          if (slot < 0) continue;
          return reply({ ok: true, matchId: match.id, you: slot + 1, stageId: match.stageId, quickplay: !!match.quickplay, started: match.status !== "waiting", over: match.status === "over", ...(match.status === "over" && match.endInfo ? { endInfo: match.endInfo } : {}) });
        }
        return reply({ ok: false, error: "no-match" });
      } catch {
        reply({ ok: false, error: "failed" });
      }
    });

    // ---- クイックプレイ (P1-1 GSP＋マッチメイキング) ----
    socket.on("fighter:quickplay", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        if (gameRateLimited("fighter:quickplay:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        // P0-H + O-GRIEF: 切断・放置/自滅ペナルティのゲート (クイックプレイも対象)。
        const gate = await fighterCheckPlayGate(userId);
        if (gate.blocked) return reply(fighterSuspendedReply(gate));
        const warningPart = fighterGateWarningPart(gate);
        // 対戦中ならキューに入れない。待機中の自作ルームは抜けてから入る。
        const prev = fighterMatchOf(socket);
        if (prev) {
          if (prev.status === "fighting" || prev.status === "paused") return reply({ ok: false, error: "in-match", ...warningPart });
          fighterLeaveMatch(socket, prev, "leave");
        }
        const charId = typeof payload?.charId === "string" && FIGHTER_CHARACTERS[payload.charId] ? payload.charId : "mario";
        // O-RULE: クイックプレイのルールは本家の範囲 (ストック 1〜3本・制限時間 3:00〜7:00)。
        // なし=0 は最も長い 7:00 に、1〜2分は 3:00 に、9〜12分は 7:00 に寄せる。
        // コード招待戦 (fighter:create) は従来の広い範囲のまま。
        const stocks = typeof payload?.stocks === "number" ? Math.max(1, Math.min(3, Math.floor(payload.stocks))) : 3;
        const timeLimit = typeof payload?.timeLimit === "number"
          ? (Math.floor(payload.timeLimit) === 0 ? 420 : Math.max(180, Math.min(420, Math.floor(payload.timeLimit))))
          : 420;
        // O-HP: 体力制の希望 (0 = % 制、100/150/200/250/300)。それ以外は 0 に寄せる。
        const staminaHp = [100, 150, 200, 250, 300].includes(Math.floor(payload?.staminaHp ?? 0)) ? Math.floor(payload.staminaHp) : 0;
        // §3.3.4: 入場時の RTT を測る。300ms超・計測不能なら入れない。
        const rtt = await fighterMeasureRtt(socket);
        if (rtt === null || rtt > FIGHTER_QP_RTT_MAX_MS) {
          return reply({ ok: false, error: "unstable", ...warningPart });
        }
        // O-BLK: ブロック関係をキュー入り時に1回だけ取る (マッチング走査では
        // DB を叩かない)。O-REG: タイムゾーンから地域を推定して保存する。
        // O-ELITE-WIN: 勝敗数も一緒に取り、エリート判定に勝率補正を掛ける。
        const [ratingRow, blockedIds] = await Promise.all([fighterGetRatingRow(userId, charId), fighterGetBlockedIds(userId)]);
        const rating = ratingRow.rating;
        const region = fighterRegionFromTimeZone(payload?.timeZone);
        // P1-4: このキャラでエリートかどうかをキュー入り時に判定して持つ。
        const elite = fighterIsElite(charId, ratingRow.rating, ratingRow.wins, ratingRow.losses);
        // P1-3: ステージ希望 (第1〜第3希望) をキュー項目に保存する。
        const stageWishes = fighterSanitizeStageWishes(payload?.stageWishes);
        // O-QOFF: ルールおまかせのときは相手のルールを採用する
        // (下記 fighterStartQuickplayMatch。ルールは送られてこない)。
        const ruleAny = payload?.ruleAny === true;
        const entry = { userId, socketId: socket.id, charId, stocks, timeLimit, staminaHp, rating, elite, stageWishes, ruleAny, region, blockedIds, joinedAt: Date.now(), rttMs: rtt, lastPingAt: Date.now(), color: fighterColorOf(payload) };
        fighterQuickplayQueue.set(userId, entry);
        fighterQuickplayTryMatch();
        if (!fighterQuickplayQueue.has(userId)) {
          // すぐマッチした場合は fighter:start が既に送られている。
          return reply({ ok: true, matched: true, elite, ...warningPart });
        }
        reply({ ok: true, queued: true, rating, elite, allowedDiff: 200, ...warningPart });
      } catch (e) {
        process.stderr.write("[error] fighter:quickplay failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("fighter:quickplay-cancel", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const removed = fighterQuickplayRemove(socket.data.userId);
        reply({ ok: true, removed });
      } catch {
        reply({ ok: false, error: "failed" });
      }
    });

    // P1-1: 自分のキャラ別レート一覧を返す (ロビーの戦闘力表示用)。
    // P1-4: 各キャラがエリートかどうかも載せる (選択画面のハイライト用)。
    socket.on("fighter:ratings", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const rows = await prisma.fighterRating.findMany({ where: { userId: socket.data.userId }, select: { charId: true, rating: true, wins: true, losses: true } });
        // O-RGSP: ロースターGSP (全キャラの平均。未プレイは 1500) も載せる。
        const rosterGsp = await fighterGetRosterGsp(socket.data.userId);
        reply({ ok: true, ratings: rows.map((r) => ({ ...r, elite: fighterIsElite(r.charId, r.rating, r.wins, r.losses) })), rosterGsp });
      } catch (e) {
        process.stderr.write("[error] fighter:ratings failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("fighter:input", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const match = fighterMatchOf(socket);
        if (!match || match.status !== "fighting") return;
        const slot = match.players.findIndex((p) => p && p.userId === socket.data.userId);
        if (slot < 0 || match.players[slot].socketId !== socket.id) return;
        // P1-2: 入力のビットパック。bits は10項目の真偽値を1数値に詰めたもの
        // (left=1, right=2, jump=4, attack=8, down=16, shield=32, up=64,
        //  special=128, grab=256, taunt=512)。旧形式 (input オブジェクト) も
        // 受け付ける (移行期間の互換性。旧クライアントがいる間は両方を受け入れる)。
        // 1023 を超えるビットは無視する (未知のフラグが来ても壊れない)。
        let raw = null;
        if (payload && typeof payload.bits === "number" && Number.isFinite(payload.bits)) {
          const b = Math.floor(payload.bits) & 0x3ff;
          raw = {
            left: !!(b & 1), right: !!(b & 2), jump: !!(b & 4), attack: !!(b & 8),
            down: !!(b & 16), shield: !!(b & 32), up: !!(b & 64), special: !!(b & 128),
            grab: !!(b & 256), taunt: !!(b & 512),
          };
        } else if (payload && typeof payload.input === "object") {
          raw = payload.input;
        }
        if (!raw) return;
        const seq = typeof payload.seq === "number" ? payload.seq : 0;
        if (seq < match.seqs[slot]) return; // 古い入力は捨てる
        match.seqs[slot] = seq;
        // 入力は boolean 10 項目だけを採用し、未知のフィールドは無視する。
        // 旧クライアントは 6 項目だけ送ってくる (残りは false 扱い)。
        const input = {
          left: !!raw.left, right: !!raw.right, jump: !!raw.jump,
          attack: !!raw.attack, down: !!raw.down, shield: !!raw.shield,
          // O-TAUNT2: アピール禁止はクイックプレイ限定 (本家通り)。
          // コード対戦 (アリーナ相当) では taunt を通す。
          // (クライアント側 fighterNet.ts も taunt を落としているため、
          //  コード対戦で実際にアピールするにはそちらの対応も必要。残り。)
          up: !!raw.up, special: !!raw.special, grab: !!raw.grab, taunt: !match.quickplay && !!raw.taunt,
        };
        // O-GRIEF: 放置検出用の入力履歴。非空の入力が来たら最終入力時刻を
        // 更新し、空入力が続く時間を最大放置時間として記録する。
        // クライアントは 60Hz で最新入力を繰り返し送る (空入力も含む) ため、
        // 途切れなく測れる。初回は試合開始時刻を基準にする。
        const nowMs = Date.now();
        if (!match.lastNonEmptyInputAt) match.lastNonEmptyInputAt = [match.fightStartedAt || nowMs, match.fightStartedAt || nowMs];
        if (!match.maxIdleMs) match.maxIdleMs = [0, 0];
        if (fighterInputHasPress(input)) {
          match.lastNonEmptyInputAt[slot] = nowMs;
        } else {
          const idleBase = match.lastNonEmptyInputAt[slot] || match.fightStartedAt || nowMs;
          const curIdleMs = nowMs - idleBase;
          if (curIdleMs > (match.maxIdleMs[slot] || 0)) match.maxIdleMs[slot] = curIdleMs;
        }
        // P0-D: ティック付き入力はキューへ入れる。ティック無し (旧クライアント) は
        // そのまま最新入力として使う (互換性のため、キューには入れない)。
        if (typeof payload.tick === "number" && Number.isFinite(payload.tick)) {
          const tick = Math.floor(payload.tick);
          const d = match.delayFrames || FIGHTER_DELAY_MIN;
          // P0-E: 不正防止。未来すぎる刻み・古すぎる刻みは捨てる。
          // D はサーバーの値だけを見る (クライアントの申告は無視する)。
          // (捨てた入力は match.inputs にも残さない。ティック付きスロットの
          // フォールバック経由で適用されるのを防ぐため)。
          if (tick > (match.simTick || 0) + 30) return;
          if (tick < (match.simTick || 0) - d - 60) return;
          match.hasTickedInput[slot] = true;
          match.inputs[slot] = input;
          fighterQueueInput(match, slot, tick, input);
        } else {
          match.inputs[slot] = input;
        }
        match.lastActive = Date.now();
      } catch { /* 入力の不正値は無視する */ }
    });

    socket.on("fighter:leave", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        const match = fighterMatchOf(socket);
        if (match) fighterLeaveMatch(socket, match, "leave");
        // P1-1: キュー待機中なら抜ける (ロビーに戻るボタン用)。
        fighterQuickplayRemove(socket.data.userId);
        reply({ ok: true });
      } catch {
        reply({ ok: false, error: "failed" });
      }
    });

    // P0-3: リマッチ (本家と同じ部屋・同じキャラ・同じステージで再戦)。
    // クライアント (fighterNet.ts) の契約: requestRematch は { matchId } を ack 付きで送り、
    // respondRematch は { matchId, accept } を送る。承諾で同部屋を再構築し fighter:start を
    // 両者に送る。拒否は fighter:rematch-declined を申し込み側へ送る。
    socket.on("fighter:rematch", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // R-P1-8: リマッチも利用停止ゲートの対象 (切断・放置/自滅で停止中の
        // プレイヤーがリマッチで再戦できないようにする)。
        const gate = await fighterCheckPlayGate(socket.data.userId);
        if (gate.blocked) return reply(fighterSuspendedReply(gate));
        const match = fighterMatchOf(socket);
        if (!match) return reply({ ok: false, error: "not-in-match" });
        const slot = match.players.findIndex((p) => p && p.userId === socket.data.userId);
        if (slot < 0) return reply({ ok: false, error: "not-in-match" });
        const other = slot === 0 ? 1 : 0;
        const otherP = match.players[other];
        if (!otherP || !otherP.socketId) return reply({ ok: false, error: "opponent-gone" });
        // P1-4: エリート対戦、またはこの試合でエリートに入った・追い出された
        // 場合はリマッチ不可 (本家 v4.0.0〜)。fighterEndMatch が決めた
        // match.rematchAllowed が正本。フレンド対戦は undefined のため通る。
        if (match.rematchAllowed === false) return reply({ ok: false, error: "elite-no-rematch" });
        const fromName = socket.data.displayName || "相手";
        if (payload && payload.accept === true) {
          // 両者承諾の競合 (両方がほぼ同時に accept): 再構築済みなら何もせず成功を返す。
          if (match.status === "fighting" && match.rematchAt && Date.now() - match.rematchAt < 10000) {
            return reply({ ok: true, rematched: true });
          }
          if (match.status !== "over") return reply({ ok: false, error: "not-over" });
          // R-P1-4: 承諾時点でも相手のソケットが生きているか確認する
          // (申し込み後の切断で socketId が古いまま残っている場合に備える。
          // ハンドラ先頭の opponent-gone チェックに加え、実在するソケットか
          // どうかまで見る)。
          if (!otherP.socketId || !io.sockets.sockets.get(otherP.socketId)) return reply({ ok: false, error: "opponent-gone" });
          // P1-3: 敗者のカウンターピックとキャラ変え再戦。
          // 敗者は試合結果 (match.state.winner) から分かる。勝者の指名は無視する。
          // 引き分け (winner 0) は敗者がいないので指名なし。
          const loserSlot = match.state.winner === 1 ? 1 : match.state.winner === 2 ? 0 : -1;
          const savedReq = match.rematchRequests || [null, null];
          // 敗者の指名: 保存した申し込み (敗者が申込者) を優先し、なければ
          // 承諾側の指名 (敗者が承諾者) を使う。
          // O-QCHAR: クイックプレイのリマッチは敗者のステージ指名なし (本家通り)。
          let pickedStage = null;
          if (!match.quickplay && (loserSlot === 0 || loserSlot === 1)) {
            if (savedReq[loserSlot] && savedReq[loserSlot].stageId) pickedStage = savedReq[loserSlot].stageId;
            else if (slot === loserSlot && typeof payload?.stageId === "string" && fighterGetStage(payload.stageId).id === payload.stageId) pickedStage = payload.stageId;
          }
          // キャラ変え再戦: どちらかが changeChar を申し込んだ場合のみ。
          // 各スロットの新しいキャラ (指定がなければ今のキャラ)。
          // O-QCHAR: クイックプレイのリマッチでキャラ変更はできない (本家通り)。
          const isChangeChar = !match.quickplay && (!!(savedReq[0] && savedReq[0].changeChar) || !!(savedReq[1] && savedReq[1].changeChar));
          const newChars = [0, 1].map((s) => {
            if (savedReq[s] && savedReq[s].changeChar && savedReq[s].charId && FIGHTER_CHARACTERS[savedReq[s].charId]) return savedReq[s].charId;
            if (isChangeChar && s === slot && typeof payload?.charId === "string" && FIGHTER_CHARACTERS[payload.charId]) return payload.charId;
            return match.state.fighters[s] ? match.state.fighters[s].charId : "mario";
          });
          if (pickedStage) match.stageId = pickedStage;
          // 承諾: 同じ部屋・同じステージ・同じキャラ (ストック数も同じ) で再戦する。
          // P1-3: 指名があればそのステージ、changeChar なら新しいキャラで作り直す。
          const p1Char = newChars[0];
          const p2Char = newChars[1];
          // R-P1-1: リマッチは「最初に選んだ」ストック数・制限時間・体力制で
          // 再戦する (前試合の残りストックではない)。初期ルールは試合作成時に
          // match.stocks / match.timeLimit / match.staminaHp に残してある。
          const stocks = typeof match.stocks === "number" ? match.stocks : (match.state.fighters[0] ? match.state.fighters[0].stocks : 3);
          const timeLimit = typeof match.timeLimit === "number" ? match.timeLimit : (match.state.timeLimit ?? 0);
          const staminaHp = typeof match.staminaHp === "number" ? match.staminaHp : (match.state.staminaHp ?? 0);
          // S-CTL1: リマッチは作成者のタップジャンプ・感度で再戦する。
          const tapJump = typeof match.tapJump === "boolean" ? match.tapJump : (match.state.tapJump ?? true);
          const stickSensitivity = typeof match.stickSensitivity === "number" ? match.stickSensitivity : (match.state.stickSensitivity ?? 1);
          const p1 = match.players[0];
          const p2 = match.players[1];
          match.state = fighterCreateMatchState({
            stageId: match.stageId, stocks, timeLimit, staminaHp, tapJump, stickSensitivity,
            p1Name: p1 ? p1.name : "プレイヤー1", p2Name: p2 ? p2.name : "プレイヤー2",
            p1Char, p2Char,
          });
          match.status = "fighting";
          match.rematchAt = Date.now();
          // 196F: リマッチのカラー。申し込み・承諾で送られた色があれば採用し、
          // なければ前試合の色を維持する。
          if (!match.colors) match.colors = [0, 0];
          [0, 1].forEach((s) => {
            const req = (match.rematchRequests || [null, null])[s];
            if (req && typeof req.color === "number") match.colors[s] = Math.max(0, Math.min(7, Math.floor(req.color)));
            else if (s === slot && typeof payload?.color === "number") match.colors[s] = fighterColorOf(payload);
          });
          // P1-3: 申し込み条件は使い切ったので消す (次の試合のリマッチ用に fresh にする)。
          match.rematchRequests = [null, null];
          match.inputs = [{ ...FIGHTER_EMPTY_INPUT }, { ...FIGHTER_EMPTY_INPUT }];
          match.seqs = [0, 0];
          match.tickCount = 0;
          // P0-I: リマッチで simTick・キュー・accMs を初期化する
          // (D・RTT は同じ回線・同じ相手のため引き継ぐ)。
          match.simTick = 0;
          match.accMs = 0;
          match.inputQueue = [[], []];
          match.lastApplied = [{ ...FIGHTER_EMPTY_INPUT }, { ...FIGHTER_EMPTY_INPUT }];
          match.dropCount = [0, 0];
          match.dropAt = [[], []];
          match.hasTickedInput = [false, false];
          match.fightStartedAt = Date.now();
          match.disconnectStartedAt = [0, 0];
          // O-GRIEF: 新しい試合のため放置の履歴を振り出しに戻す。
          match.lastNonEmptyInputAt = [Date.now(), Date.now()];
          match.maxIdleMs = [0, 0];
          match.tickHistory = [];
          match.lastActive = Date.now();
          if (match.disconnectTimers[0]) { clearTimeout(match.disconnectTimers[0]); match.disconnectTimers[0] = null; }
          if (match.disconnectTimers[1]) { clearTimeout(match.disconnectTimers[1]); match.disconnectTimers[1] = null; }
          if (p1 && p1.socketId) io.to(p1.socketId).emit("fighter:start", { matchId: match.id, stageId: match.stageId, you: 1, opponentName: p2 ? p2.name : "プレイヤー2", opponentId: p2 ? p2.userId : null, colors: match.colors ?? [0, 0] });
          if (p2 && p2.socketId) io.to(p2.socketId).emit("fighter:start", { matchId: match.id, stageId: match.stageId, you: 2, opponentName: p1 ? p1.name : "プレイヤー1", opponentId: p1 ? p1.userId : null, colors: match.colors ?? [0, 0] });
          fighterStartLoop(match);
          fighterStartNetLoop(match);
          fighterBroadcast(match);
          return reply({ ok: true, rematched: true });
        }
        if (payload && payload.accept === false) {
          if (match.status !== "over") return reply({ ok: false, error: "not-over" });
          io.to(otherP.socketId).emit("fighter:rematch-declined", { matchId: match.id, fromName });
          return reply({ ok: true, declined: true });
        }
        if (match.status !== "over") return reply({ ok: false, error: "not-over" });
        // P1-3: 申し込み側の条件 (敗者のカウンターピック・キャラ変え再戦) を
        // スロット別に保存し、相手への通知にも同じ3項目を載せる。
        // (両者がほぼ同時に申し込んだ場合も、スロット別なら上書きしない。)
        // O-QCHAR: クイックプレイの申し込みでは指名・キャラ変更を送っても
        // 無視する (本家通り。サーバー側で落とすので旧クライアントでも安全)。
        const reqStageId = !match.quickplay && typeof payload?.stageId === "string" && fighterGetStage(payload.stageId).id === payload.stageId ? payload.stageId : null;
        const reqChangeChar = !match.quickplay && payload?.changeChar === true;
        const reqCharId = !match.quickplay && typeof payload?.charId === "string" && FIGHTER_CHARACTERS[payload.charId] ? payload.charId : null;
        const reqColor = fighterColorOf(payload);
        if (!match.rematchRequests) match.rematchRequests = [null, null];
        match.rematchRequests[slot] = { stageId: reqStageId, changeChar: reqChangeChar, charId: reqCharId, color: reqColor };
        // R-P1-6: リマッチ申し込み中は試合を掃除しない (申し込みから承諾までの
        // 猶予を延ばす。終了後の保持期限は FIGHTER_REMATCH_TTL_MS)。
        match.lastActive = Date.now();
        io.to(otherP.socketId).emit("fighter:rematch-request", {
          matchId: match.id, fromName,
          ...(reqStageId ? { stageId: reqStageId } : {}),
          ...(reqChangeChar ? { changeChar: true } : {}),
          ...(reqCharId ? { charId: reqCharId } : {}),
        });
        return reply({ ok: true, requested: true });
      } catch (e) {
        process.stderr.write("[error] fighter:rematch failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });
    });
    // P1-7: 従来はイベントごとに宛先ユーザーの存在確認で DB を叩いていた。
    // 宛先が存在しなければ `user:<to>` 部屋は空で emit はどこにも届かないため、
    // 確認クエリは不要。挙動は同じ (存在しない相手への typing は誰にも見えない)。
    socket.on("dm:typing", async ({ to, active = true }) => {
      if (!isSocketTokenValid(socket) || !to) return;
      // 2秒以内の再送は捨てる (voice:audio-level と同じ転送スロットル)。
      // 停止 (active: false) は即通す (入力中表示の消え遅れを防ぐ)。
      if (active !== false) {
        const now = Date.now();
        if (now - (socket.data._lastDmTypingAt || 0) < 2000) return;
        socket.data._lastDmTypingAt = now;
      }
      // ブロック関係・非フレンドには「入力中…」を見せない (call:invite と同じゲート)。
      // P1-7 の存在確認の省略とは別問題で、関係性の確認は残す。
      if (!(await canCallBetween(socket.data.userId, to))) return;
      io.to(`user:${to}`).emit("dm:typing", { from: socket.data.userId, active: active !== false });
    });

    socket.on("channel:typing", async ({ channelId, active = true }) => {
      if (!isSocketTokenValid(socket) || !channelId) return;
      // dm:typing と同じく 2秒以内の再送は捨てる。停止は即通す。
      if (active !== false) {
        const now = Date.now();
        if (now - (socket.data._lastChannelTypingAt || 0) < 2000) return;
        socket.data._lastChannelTypingAt = now;
      }
      if (!(await canJoinChannel(socket.data.userId, channelId))) return;
      // P1-7: 表示名は接続時にキャッシュしたものを使う (イベントごとの DB クエリをやめる)。
      // canJoinChannel の権限確認は残す (チャンネル参加権限は変わりうるため)。
      const name = socket.data.displayName || "ユーザー";
      socket.to(`channel:${channelId}`).emit("channel:typing", { channelId, userId: socket.data.userId, name, active: active !== false });
    });

    socket.on("call:invite", async ({ to, callId, video }) => {
      if (!isSocketTokenValid(socket) || !to || !callId) return;
      const caller = socket.data.userId;
      // ソケットは直接叩けるため REST と同じ発信ゲートを掛ける。DMCallLog の有無だけでは
      // 不十分 (startOutgoingCall は POST 失敗時にクライアント生成の callId で
      // フォールバック発信するため、ログが無くても正規の通話がありうる)。そのため
      // フレンド関係＋ブロック無しで判定する (REST の areFriends と同条件＋ブロック)。
      if (!(await canCallBetween(caller, to))) return;
      // REST の通話開始と同じ 5回/分で発信者を制限する (ソケット直叩きでの連打防止)。
      if (gameRateLimited(`call:invite:${caller}`, 5, 60 * 1000)) return;
      // P1-7: 表示名は接続時のキャッシュを使う (イベントごとの DB クエリをやめる)。
      io.to(`user:${to}`).emit("call:incoming", { from: caller, fromName: socket.data.displayName || "通話", callId, video: !!video });
    });
    socket.on("call:cancel", async ({ to, callId }) => {
      if (!isSocketTokenValid(socket) || !to || !callId) return;
      const me = socket.data.userId;
      const record = await prisma.dMCallLog.findFirst({ where: { id: callId, fromId: me, toId: to }, select: { id: true } }).catch(() => null);
      // 日次 2026-11-18 #19: ログが無い通話は startOutgoingCall のフォールバック
      // callId の場合のみで、call:join と同じ検証 (ペアの一方が自分でもう一方が
      // to、かつ通話可) をして中継する。検証に通らなければ無言で捨てる。
      if (!record && (!isFallbackCallPair(callId, me, to) || !(await canCallBetween(me, to)))) return;
      io.to(`user:${to}`).emit("call:cancelled", { callId });
    });
    socket.on("call:decline", async ({ to, callId }) => {
      if (!isSocketTokenValid(socket) || !to || !callId) return;
      const me = socket.data.userId;
      const record = await prisma.dMCallLog.findFirst({ where: { id: callId, fromId: to, toId: me }, select: { id: true } }).catch(() => null);
      // 日次 2026-11-18 #19: call:cancel と同じくフォールバック通話も中継する。
      if (!record && (!isFallbackCallPair(callId, me, to) || !(await canCallBetween(me, to)))) return;
      io.to(`user:${to}`).emit("call:declined", { callId });
    });
    socket.on("call:join", async ({ callId }) => {
      if (!isSocketTokenValid(socket) || !callId) return;
      const userId = socket.data.userId;
      // 通話部屋への参加も発信者ごとに制限する (invite と同じ 5回/分)。
      if (gameRateLimited(`call:join:${userId}`, 5, 60 * 1000)) return;
      // 当事者以外はシグナリング部屋に入れない。DMCallLog がある通話は
      // ログの from/to かつ応答前・通話中 (ringing/completed) のときだけ許可する。
      // ログが無い通話は startOutgoingCall のフォールバック callId の場合のみで、
      // callId に埋め込まれたペアの一方が自分で、もう一方がフレンド (ブロック無し)
      // のときだけ許可する。予測可能なフォールバック id を他人が推測して入るのを防ぐ。
      const log = await prisma.dMCallLog.findFirst({ where: { id: callId }, select: { fromId: true, toId: true, status: true } }).catch(() => null);
      if (log) {
        if (log.fromId !== userId && log.toId !== userId) return;
        if (log.status !== "ringing" && log.status !== "completed") return;
      } else {
        const pair = parseFallbackCallId(callId);
        if (!pair) return;
        if (pair.a !== userId && pair.b !== userId) return;
        const other = pair.a === userId ? pair.b : pair.a;
        if (!(await canCallBetween(userId, other))) return;
      }
      socket.join(`call:${callId}`);
      if (!callRooms.has(callId)) callRooms.set(callId, new Map());
      callRooms.get(callId).set(socket.id, userId);
      socket.to(`call:${callId}`).emit("call:peer-joined", { socketId: socket.id, userId });
    });
    socket.on("call:signal", ({ callId, targetSocketId, signal }) => {
      if (!isSocketTokenValid(socket) || !callId || !targetSocketId) return;
      const room = callRooms.get(callId);
      if (!room?.has(socket.id) || !room.has(targetSocketId)) return;
      io.to(targetSocketId).emit("call:signal", { fromSocketId: socket.id, signal, userId: socket.data.userId });
    });
    socket.on("call:leave", ({ callId }) => {
      socket.leave(`call:${callId}`);
      const room = callRooms.get(callId);
      if (room) {
        room.delete(socket.id);
        if (room.size === 0) callRooms.delete(callId);
      }
      // C-P0-1: 以前は socketId だけを送っており、CallModal が読む callId が
      // 無かったため「相手が切っても自分のモーダルが閉じない」不具合があった。
      // socketId は useWebRTCCall が PeerConnection の特定に使うため残す。
      socket.to(`call:${callId}`).emit("call:peer-left", { socketId: socket.id, callId });
    });

    socket.on("voice:subscribe", async ({ channelIds }) => {
      if (!isSocketTokenValid(socket)) return;
      // C2 (2026-11-19): 配列に上限を付ける。無制限だと数万件の ID を
      // 1 回で送られ、1 件ごとに DB 権限チェックを逐次 await してしまう。
      // presence:subscribe と同じ考え方 (あちらは 2000 件)。
      // 購読は通常サーバー内のチャンネル数程度なので 200 で十分。
      const ids = Array.isArray(channelIds) ? channelIds.filter(Boolean).slice(0, 200) : [];
      for (const channelId of ids) {
        if (typeof channelId !== "string") continue;
        // 在席の購読も参加と同じ権限チェックが必要。チェック無しで join すると
        // 非公開ボイスに誰がいるか (参加者一覧・マイク/カメラ状態) が漏れる。
        // グループ通話 (group:<groupId>) はグループのメンバーシップで判定する
        // (voice:join と同じ分岐)。
        const allowed = channelId.startsWith("group:")
          ? await canJoinGroup(socket.data.userId, channelId.slice(6))
          : await canJoinChannel(socket.data.userId, channelId);
        if (!allowed) continue;
        socket.join(`voice-list:${channelId}`);
        broadcastVoiceState(channelId);
      }
    });
    socket.on("voice:unsubscribe", ({ channelIds }) => {
      // C2 (2026-11-19): subscribe と同じく 200 件で切る。
      const ids = Array.isArray(channelIds) ? channelIds.filter(Boolean).slice(0, 200) : [];
      ids.forEach((channelId) => socket.leave(`voice-list:${channelId}`));
    });

    socket.on("voice:join", async ({ channelId, name, video, audio = true, displayName, avatarUrl }) => {
      if (!isSocketTokenValid(socket) || !channelId) return;
      // グループ通話 (B-32): group:<groupId> はチャンネルではなくグループ会話の
      // 音声ルーム。参加チェックはグループのメンバーシップで行う。
      const isGroupCall = channelId.startsWith("group:");
      if (isGroupCall) {
        if (!(await canJoinGroup(socket.data.userId, channelId.slice(6)))) return;
      } else if (!(await canJoinChannel(socket.data.userId, channelId))) return;
      const userId = socket.data.userId;
      // F3: タイムアウト中はそのサーバーのボイスに参加できない。
      // (テキスト投稿は既にチャンネル側で制限されていたが、ボイスは無制限だった)
      const voiceChannel = await prisma.channel.findUnique({
        where: { id: channelId },
        select: { serverId: true, userLimit: true },
      }).catch(() => null);
      if (voiceChannel) {
        const voiceMember = await prisma.serverMember.findUnique({
          where: { userId_serverId: { userId, serverId: voiceChannel.serverId } },
          select: { timeoutUntil: true },
        }).catch(() => null);
        if (voiceMember?.timeoutUntil && new Date(voiceMember.timeoutUntil) > new Date()) {
          socket.emit("voice:join-denied", { channelId, reason: "timeout", timeoutUntil: voiceMember.timeoutUntil });
          return;
        }
        // B-39: 人数制限（0 = 無制限）。同じユーザーの再参加は数えない。
        if (voiceChannel.userLimit > 0) {
          const room = voiceRooms.get(channelId);
          const distinctUsers = room ? new Set(Array.from(room.values()).map((p) => p.userId)) : new Set();
          if (!distinctUsers.has(userId) && distinctUsers.size >= voiceChannel.userLimit) {
            socket.emit("voice:join-denied", { channelId, reason: "full", userLimit: voiceChannel.userLimit });
            return;
          }
        }
      }
      const actor = await prisma.user.findUnique({ where: { id: userId }, select: { username: true, displayName: true, avatarUrl: true } });
      const resolvedName = actor?.username || "user";
      const resolvedDisplayName = actor?.displayName || resolvedName;
      const resolvedAvatarUrl = actor?.avatarUrl || null;
      // 日次 2026-11-18 #1: ステージの聴衆は参加時からミュート (audio=true で
      // 参加されてもサーバー側で false にする)。発言可否は audio-level 用に
      // ソケットへ記録しておく (昇格・降格時は次の toggle-audio で更新)。
      const canSpeak = await canSpeakInVoiceChannel(userId, channelId);
      socket.data.voiceCanSpeak = canSpeak;
      const joinedAudio = audio !== false && canSpeak;
      socket.join(`voice:${channelId}`);
      socket.data.voiceChannelId = channelId;
      if (!voiceRooms.has(channelId)) voiceRooms.set(channelId, new Map());
      voiceRooms.get(channelId).set(socket.id, {
        socketId: socket.id,
        userId,
        name: resolvedName,
        displayName: resolvedDisplayName,
        avatarUrl: resolvedAvatarUrl,
        video: !!video,
        audio: joinedAudio,
        screenSharing: false,
      });
      socket.to(`voice:${channelId}`).emit("voice:peer-joined", {
        socketId: socket.id,
        userId,
        name: resolvedName,
        displayName: resolvedDisplayName,
        avatarUrl: resolvedAvatarUrl,
        video: !!video,
        audio: joinedAudio,
        screenSharing: false,
      });
      broadcastVoiceState(channelId);
      broadcastGroupCallState(channelId);
    });
    socket.on("voice:signal", async ({ channelId, targetSocketId, signal }) => {
      if (!isSocketTokenValid(socket) || !channelId || !targetSocketId || !signal) return;
      const room = voiceRooms.get(channelId);
      if (!room?.has(socket.id) || !room.has(targetSocketId)) return;
      io.to(targetSocketId).emit("voice:signal", { fromSocketId: socket.id, signal });
    });
    socket.on("voice:toggle-video", ({ channelId, video }) => {
      const room = voiceRooms.get(channelId);
      if (room?.has(socket.id)) {
        room.get(socket.id).video = !!video;
        broadcastVoiceState(channelId);
      }
    });
    socket.on("voice:toggle-audio", async ({ channelId, audio }) => {
      const room = voiceRooms.get(channelId);
      if (room?.has(socket.id)) {
        // 日次 2026-11-18 #1: ステージの聴衆はサーバー側でミュートを強制する。
        // クライアント側の強制ミュートは PTT (Vキー) 経路では audioEnabled が
        // 変わらないため発火せず、すり抜けていた。強制した結果はそのまま
        // 全員へ配信し、クライアントの表示もミュートに揃える。
        const canSpeak = await canSpeakInVoiceChannel(socket.data.userId, channelId);
        socket.data.voiceCanSpeak = canSpeak;
        const nextAudio = !!audio && canSpeak;
        room.get(socket.id).audio = nextAudio;
        // ミュート / 解除をクライアントへ即時反映(発言中リングを手放す等の判断に使う)
        io.to(`voice:${channelId}`).emit("voice:audio-changed", {
          socketId: socket.id,
          userId: room.get(socket.id).userId,
          audio: nextAudio,
        });
        broadcastVoiceState(channelId);
      }
    });
    // 各クライアントがローカルで計測したマイクレベルを ~10fps で受け取り、
    // 同じチャンネルの全クライアントへ転送する。
    // 配信先で「喋っている人だけ枠を緑に光らせる」のトリガーとして使う。
    // P1-7: サーバー側で最大 5/s/人にスロットルする (200ms 間隔)。
    // クライアントは 100ms ごとに送ってくるが、間のイベントは捨て、最新の
    // レベルだけ speakingLevel に書き戻す (次の voice:state で流れるため、
    // 発言中リングの見た目は 5fps でもほぼ変わらない)。沈黙 (level 0) は
    // スロットルを待たずに即転送し、喋り終わりが遅れて見えるのを防ぐ。
    socket.on("voice:audio-level", ({ channelId, level }) => {
      const clamped = Math.min(1, Math.max(0, Number(level) || 0));
      const room = voiceRooms.get(channelId);
      if (!room?.has(socket.id)) return;
      const participant = room.get(socket.id);
      if (participant.audio === false) return; // ミュート中は喋っていても反映しない
      // 日次 2026-11-18 #1: ステージの聴衆のレベルは送らない。join 時に記録した
      // 発言可否を見る (DB 問い合わせなし。昇格・降格時は次の toggle-audio で更新)。
      if (socket.data.voiceCanSpeak === false) return;
      // room の参加者情報にも書き戻しておき、次の voice:state ブロードキャストでもこの値が流れるようにする。
      // そうしないと「ボイスチャンネルには参加していないがメンバー一覧を見ている人」のリストで、
      // speakingLevel が常に0になり、枠が緑に光らない。
      participant.speakingLevel = clamped;
      const now = Date.now();
      const sinceLast = now - (participant._lastAudioLevelAt || 0);
      if (clamped > 0 && sinceLast < 200) return; // 5/s を超える分は転送しない (最新値は speakingLevel に残る)
      participant._lastAudioLevelAt = now;
      io.to(`voice:${channelId}`).emit("voice:audio-level", {
        socketId: socket.id,
        userId: participant.userId,
        level: clamped,
      });
      // チャンネルリストを購読している側(bボイス未参加でサーバを見ているブラウザ)にも
      // 同じイベントを流して、参加者のアバターを発光させる。
      io.to(`voice-list:${channelId}`).emit("voice:audio-level", {
        socketId: socket.id,
        userId: participant.userId,
        level: clamped,
      });
      if (!participant._lastAudioBroadcastAt || now - participant._lastAudioBroadcastAt > 200) {
        participant._lastAudioBroadcastAt = now;
        broadcastVoiceState(channelId);
      }
    });
    socket.on("voice:toggle-screenshare", ({ channelId, screenSharing }) => {
      const room = voiceRooms.get(channelId);
      if (room?.has(socket.id)) {
        room.get(socket.id).screenSharing = !!screenSharing;
        broadcastVoiceState(channelId);
      }
    });
    socket.on("voice:leave", ({ channelId }) => {
      socket.leave(`voice:${channelId}`);
      const room = voiceRooms.get(channelId);
      if (room) {
        room.delete(socket.id);
        if (room.size === 0) voiceRooms.delete(channelId);
      }
      socket.to(`voice:${channelId}`).emit("voice:peer-left", { socketId: socket.id });
      broadcastVoiceState(channelId);
      broadcastGroupCallState(channelId);
    });

    socket.on("disconnect", () => {
      // スマッシュ対戦: 切断時は 10 秒の猶予付きで不戦敗扱いにする。
      try {
        const fMatch = fighterMatchOf(socket);
        if (fMatch) fighterLeaveMatch(socket, fMatch, "disconnect");
      } catch { /* noop */ }
      // P1-1: キュー待機中の切断もキューから抜ける。
      try { fighterQuickplayRemove(socket.data.userId); } catch { /* noop */ }
      const vc = socket.data.voiceChannelId;
      if (vc) {
        const room = voiceRooms.get(vc);
        if (room) {
          room.delete(socket.id);
          if (room.size === 0) voiceRooms.delete(vc);
        }
        socket.to(`voice:${vc}`).emit("voice:peer-left", { socketId: socket.id });
        broadcastVoiceState(vc);
        broadcastGroupCallState(vc);
      }
      for (const [callId, room] of callRooms.entries()) {
        if (room.has(socket.id)) {
          room.delete(socket.id);
          // C-P0-1: call:leave と同じく callId を同梱する（上記参照）
          socket.to(`call:${callId}`).emit("call:peer-left", { socketId: socket.id, callId });
          if (room.size === 0) callRooms.delete(callId);
        }
      }
      removePresenceSocket(socket);
      removeGameSpectatorFromAll(socket.data.userId); // P2-7: 観戦登録を掃除
      process.stdout.write(`[info] socket disconnected ${socket.id}\n`);
    });
  });

  httpServer.listen(port, hostname, () => {
    process.stdout.write(`[info] Ready on http://${hostname}:${port} (Next.js + Socket.IO, dev=${dev})\n`);
    scheduleDailyUpdateDigest();
    scheduleAutoPostCheck();
    scheduleScheduledPostPublish();
    scheduleExpiredDmCleanup();
  });
});
