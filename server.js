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
    return !!socket.data.userId;
  }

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

  async function canJoinGroup(userId, conversationId) {
    return !!(await prisma.groupConversation.findFirst({ where: { id: conversationId, members: { some: { userId } } }, select: { id: true } }));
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
    const timer = setTimeout(() => { advanceGameStep(game.id).catch((e) => process.stderr.write(`[error] advanceGameStep failed: ${e instanceof Error ? e.message : String(e)}\n`)); }, delay);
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
  async function advanceGameStep(gameId) {
    const game = await loadGameFull(gameId);
    if (!game || !GAME_ACTIVE.has(game.status)) return;
    const total = gameTotalStepsOf(game);
    if (game.currentStep + 1 >= total) {
      // 最終ステップが閉じた → 発表へ。未提出の分は欠けたまま (止めない)。
      clearGameTimer(gameId);
      await prisma.game.update({ where: { id: gameId }, data: { status: "reveal", stepEndsAt: null } });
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
    await prisma.game.update({
      where: { id: gameId },
      data: { currentStep: nextStep, status: gameStepKind(nextStep), stepEndsAt },
    });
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
        const stepEndsAt = new Date(Date.now() + game.roundLength * 1000);
        await prisma.$transaction([
          prisma.gameChain.createMany({
            data: order.map((p, i) => ({ gameId, originUserId: p.userId, position: i })),
            skipDuplicates: true,
          }),
          prisma.game.update({ where: { id: gameId }, data: { status: "prompt", currentStep: 0, stepEndsAt } }),
        ]);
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
        if (existing && existing.authorId !== userId) return reply({ ok: false, error: "already-submitted" });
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
        if (existing && existing.authorId !== userId) return reply({ ok: false, error: "already-submitted" });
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
    });
    // P1-7: 従来はイベントごとに宛先ユーザーの存在確認で DB を叩いていた。
    // 宛先が存在しなければ `user:<to>` 部屋は空で emit はどこにも届かないため、
    // 確認クエリは不要。挙動は同じ (存在しない相手への typing は誰にも見えない)。
    socket.on("dm:typing", ({ to, active = true }) => {
      if (!isSocketTokenValid(socket) || !to) return;
      io.to(`user:${to}`).emit("dm:typing", { from: socket.data.userId, active: active !== false });
    });

    socket.on("channel:typing", async ({ channelId, active = true }) => {
      if (!isSocketTokenValid(socket) || !channelId || !(await canJoinChannel(socket.data.userId, channelId))) return;
      // P1-7: 表示名は接続時にキャッシュしたものを使う (イベントごとの DB クエリをやめる)。
      // canJoinChannel の権限確認は残す (チャンネル参加権限は変わりうるため)。
      const name = socket.data.displayName || "ユーザー";
      socket.to(`channel:${channelId}`).emit("channel:typing", { channelId, userId: socket.data.userId, name, active: active !== false });
    });

    socket.on("call:invite", ({ to, callId, video }) => {
      if (!isSocketTokenValid(socket) || !to || !callId) return;
      const caller = socket.data.userId;
      // P1-7: 表示名は接続時のキャッシュを使う (イベントごとの DB クエリをやめる)。
      io.to(`user:${to}`).emit("call:incoming", { from: caller, fromName: socket.data.displayName || "通話", callId, video: !!video });
    });
    socket.on("call:cancel", async ({ to, callId }) => {
      if (!isSocketTokenValid(socket) || !to || !callId) return;
      const record = await prisma.dMCallLog.findFirst({ where: { id: callId, fromId: socket.data.userId, toId: to }, select: { id: true } }).catch(() => null);
      if (!record) return;
      io.to(`user:${to}`).emit("call:cancelled", { callId });
    });
    socket.on("call:decline", async ({ to, callId }) => {
      if (!isSocketTokenValid(socket) || !to || !callId) return;
      const record = await prisma.dMCallLog.findFirst({ where: { id: callId, fromId: to, toId: socket.data.userId }, select: { id: true } }).catch(() => null);
      if (!record) return;
      io.to(`user:${to}`).emit("call:declined", { callId });
    });
    socket.on("call:join", ({ callId }) => {
      if (!isSocketTokenValid(socket) || !callId) return;
      const userId = socket.data.userId;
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
      socket.to(`call:${callId}`).emit("call:peer-left", { socketId: socket.id });
    });

    socket.on("voice:subscribe", ({ channelIds }) => {
      const ids = Array.isArray(channelIds) ? channelIds.filter(Boolean) : [];
      ids.forEach((channelId) => {
        socket.join(`voice-list:${channelId}`);
        broadcastVoiceState(channelId);
      });
    });
    socket.on("voice:unsubscribe", ({ channelIds }) => {
      const ids = Array.isArray(channelIds) ? channelIds.filter(Boolean) : [];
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
        audio: audio !== false,
        screenSharing: false,
      });
      socket.to(`voice:${channelId}`).emit("voice:peer-joined", {
        socketId: socket.id,
        userId,
        name: resolvedName,
        displayName: resolvedDisplayName,
        avatarUrl: resolvedAvatarUrl,
        video: !!video,
        audio: audio !== false,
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
    socket.on("voice:toggle-audio", ({ channelId, audio }) => {
      const room = voiceRooms.get(channelId);
      if (room?.has(socket.id)) {
        room.get(socket.id).audio = !!audio;
        // ミュート / 解除をクライアントへ即時反映(発言中リングを手放す等の判断に使う)
        io.to(`voice:${channelId}`).emit("voice:audio-changed", {
          socketId: socket.id,
          userId: room.get(socket.id).userId,
          audio: !!audio,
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
          socket.to(`call:${callId}`).emit("call:peer-left", { socketId: socket.id });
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
