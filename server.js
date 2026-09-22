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

  function broadcastVoiceState(channelId) {
    const room = voiceRooms.get(channelId);
    const participants = room ? Array.from(room.values()) : [];
    io.to(`voice:${channelId}`).emit("voice:state", { channelId, participants });
    io.to(`voice-list:${channelId}`).emit("voice:state", { channelId, participants });
  }

  function getStatus(userId) { return userStatus.get(userId) || "online"; }

  function emitPresence(userId) {
    const sockets = presenceSockets.get(userId);
    if (!sockets || sockets.size === 0) return io.emit("presence:update", { userId, online: false, status: getStatus(userId) });
    const online = Array.from(sockets.values()).some((state) => !state.hidden);
    io.emit("presence:update", { userId, online, status: getStatus(userId) });
  }

  function registerPresenceSocket(socket, userId, hidden, status) {
    let sockets = presenceSockets.get(userId);
    if (!sockets) { sockets = new Map(); presenceSockets.set(userId, sockets); }
    sockets.set(socket.id, { hidden: !!hidden });
    socket.data.initialJoin = true; socket.data.hidden = !!hidden;
    if (!userStatus.has(userId)) userStatus.set(userId, ["online","idle","dnd"].includes(status) ? status : "online");
    emitPresence(userId);
  }

  function setSocketVisibility(socket, hidden) {
    const userId = socket.data.userId; const sockets = userId && presenceSockets.get(userId);
    if (!sockets?.has(socket.id)) return;
    sockets.get(socket.id).hidden = !!hidden; socket.data.hidden = !!hidden; emitPresence(userId);
  }

  function setUserStatus(userId, status) {
    const next = ["online","idle","dnd"].includes(status) ? status : "online";
    userStatus.set(userId,next); emitPresence(userId);
  }

  function removePresenceSocket(socket) {
    const userId = socket.data.userId; if (!userId) return;
    const sockets = presenceSockets.get(userId); if (!sockets) return;
    sockets.delete(socket.id); if (sockets.size === 0) presenceSockets.delete(userId);
    // 切断したsocket.idを記録し、grace period後もそのIDが残っていない場合のみofflineにする。
    // reconnect時に別のsocketがすでに登録されている場合はofflineにしない(race condition修正)。
    const disconnectedId = socket.id;
    setTimeout(() => {
      const current = presenceSockets.get(userId);
      // 新しいソケットがいれば何もしない、0なら確定でoffline
      if (!current || current.size === 0) emitPresence(userId);
      else if (current.has(disconnectedId)) {
        // あり得ないはずだが念のため削除してoffline判定
        current.delete(disconnectedId);
        if (current.size === 0) { presenceSockets.delete(userId); emitPresence(userId); }
      }
      // 別のソケットがいる場合はonlineのままなので何もしない
    }, OFFLINE_GRACE_MS).unref?.();
  }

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

  io.on("connection", (socket) => {
    process.stdout.write(`[info] socket connected ${socket.id}\n`);
    // 認証済みソケットは接続直後から本人のuser roomへ参加し、
    // サーバー一覧変更通知をjoin:user前でも受信できるようにする。
    // presenceもここで先に登録する。Reactの子コンポーネントが
    // presence:subscribeを親のRealtimeConnectorより先に送る場合があり、
    // join:user待ちだと自分を含むオンライン一覧が一時的に0になる。
    if (isSocketTokenValid(socket) && socket.data.userId) {
      socket.join(`user:${socket.data.userId}`);
      registerPresenceSocket(socket, socket.data.userId, false, "online");
    }

    socket.on("join:user", (payload) => {
      if (!isSocketTokenValid(socket) || !socket.data.userId) return;
      const userId = socket.data.userId;
      const hidden = !!payload?.hidden;
      const status = typeof payload?.status === "string" ? payload.status : "online";
      socket.join(`user:${userId}`);
      if (!socket.data.initialJoin) registerPresenceSocket(socket, userId, hidden, status);
      else {
        setSocketVisibility(socket, hidden);
        setUserStatus(userId, status);
      }
    });

    socket.on("presence:visibility", ({ hidden }) => {
      setSocketVisibility(socket, hidden);
    });

    // オンライン/退席中/取り込み中の切り替え(Discord風のステータスピッカーから送信)
    socket.on("presence:set-status", ({ status }) => {
      if (!socket.data.userId) return;
      setUserStatus(socket.data.userId, status);
    });

    socket.on("presence:subscribe", ({ userIds }) => {
      if (!isSocketTokenValid(socket)) return;
      const ids = Array.isArray(userIds) ? [...new Set(userIds.filter(Boolean))] : [];
      const visibleIds = ids.filter((id) => {
        const sockets = presenceSockets.get(id);
        return !!sockets && sockets.size > 0 && Array.from(sockets.values()).some((state) => !state.hidden);
      });
      socket.emit("presence:snapshot", {
        userIds: visibleIds,
        statuses: Object.fromEntries(ids.map((id) => [id, getStatus(id)])),
      });
      // 購読したユーザー自身がオンラインなら、自分を含む全員へpresence:updateを再送
      // (タブ切り替え・再接続後の表示ズレを防ぐ)
      const selfId = socket.data.userId;
      if (selfId && ids.includes(selfId)) {
        const selfSockets = presenceSockets.get(selfId);
        if (selfSockets && selfSockets.size > 0) {
          const selfOnline = Array.from(selfSockets.values()).some((s) => !s.hidden);
          if (selfOnline) io.emit("presence:update", { userId: selfId, online: true, status: getStatus(selfId) });
        }
      }
    });
    socket.on("presence:unsubscribe", () => {});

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
      if (await canJoinGroup(socket.data.userId, conversationId)) socket.join(`group:${conversationId}`);
      else socket.emit("room:denied", { type: "group", id: conversationId });
    });
    socket.on("leave:group", (conversationId) => {
      if (conversationId) socket.leave(`group:${conversationId}`);
    });
    socket.on("dm:typing", async ({ to, active = true }) => {
      if (!isSocketTokenValid(socket) || !to) return;
      const target = await prisma.user.findUnique({ where: { id: to }, select: { id: true } }).catch(() => null);
      if (!target) return;
      io.to(`user:${to}`).emit("dm:typing", { from: socket.data.userId, active: active !== false });
    });

    socket.on("channel:typing", async ({ channelId, active = true }) => {
      if (!isSocketTokenValid(socket) || !channelId || !(await canJoinChannel(socket.data.userId, channelId))) return;
      const actor = await prisma.user.findUnique({ where: { id: socket.data.userId }, select: { username: true, displayName: true } }).catch(() => null);
      const name = actor?.displayName || actor?.username || "ユーザー";
      socket.to(`channel:${channelId}`).emit("channel:typing", { channelId, userId: socket.data.userId, name, active: active !== false });
    });

    socket.on("call:invite", async ({ to, callId, video }) => {
      if (!isSocketTokenValid(socket) || !to || !callId) return;
      const caller = socket.data.userId;
      const user = await prisma.user.findUnique({ where: { id: caller }, select: { username: true, displayName: true } });
      io.to(`user:${to}`).emit("call:incoming", { from: caller, fromName: user?.displayName || user?.username || "通話", callId, video: !!video });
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
      if (!isSocketTokenValid(socket) || !channelId || !(await canJoinChannel(socket.data.userId, channelId))) return;
      const userId = socket.data.userId;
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
      if (!participant._lastAudioBroadcastAt || Date.now() - participant._lastAudioBroadcastAt > 80) {
        participant._lastAudioBroadcastAt = Date.now();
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
      }
      for (const [callId, room] of callRooms.entries()) {
        if (room.has(socket.id)) {
          room.delete(socket.id);
          socket.to(`call:${callId}`).emit("call:peer-left", { socketId: socket.id });
          if (room.size === 0) callRooms.delete(callId);
        }
      }
      removePresenceSocket(socket);
      process.stdout.write(`[info] socket disconnected ${socket.id}\n`);
    });
  });

  httpServer.listen(port, hostname, () => {
    process.stdout.write(`[info] Ready on http://${hostname}:${port} (Next.js + Socket.IO, dev=${dev})\n`);
    scheduleDailyUpdateDigest();
    scheduleAutoPostCheck();
  });
});
