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
const crypto = require("crypto");
const next = require("next");

// HTTPSリダイレクト: Render.comはリバースプロキシ経由でHTTPS終端するため
// x-forwarded-proto ヘッダーで判定する
const { Server } = require("socket.io");
const { getToken } = require("next-auth/jwt");
const { PrismaClient } = require("@prisma/client");
const { startExternalBackupWorker } = require("./src/lib/externalBackupWorker");
const { startBootRecovery } = require("./src/lib/bootRecovery");
// フォートナイト Plan B：サーバー権威 1v1 オンライン対戦のシミュレーション
// （2026-11-25・オンライン神改善ラウンド C班）。純粋 JS・依存なし。
const fortniteOnline = require("./src/lib/fortniteOnlineServer");
const tableTennisOnline = require("./src/lib/tableTennisServer");
// テトリス戦闘力のK値・敗北上限 (Codex 2026-12-17 c1123370/6234e65b)。
const { tetrisRatingK, capTetrisLoss } = require("./src/lib/tetrisRatingMath");
// 反復切断ペナルティ (Codex 2026-12-17 009c7295)。
const {
  TETRIS_RATING_HISTORY_WINDOW,
  hasRepeatedTetrisDisconnect,
  applyTetrisDisconnectPenalty,
  tetrisHistoryReason,
  tetrisHistoryMatchId,
  tetrisRatingHistoryKey,
} = require("./src/lib/tetrisDisconnectPolicy");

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
// 2026-12-14 連続スイープ 2141 #12: DM発信POST (REST) からフォールバック
// 通話 (DBログ無し) の在籍を見られるよう公開する。POST の二重発信ガードは
// DMCallLog しか見ず、フォールバック通話中でも第三者への着信を作れた。
global._callRooms = callRooms;
// 2026-11-21-2141-server #4: グループ通話 (group:<id>) の人数上限。
// サーバー通話の userLimit と同じく Discord 風に 25 人。
const GROUP_VOICE_USER_LIMIT = 25;
// 2026-11-19 13:41 #2: DM通話の切断猶予タイマー (キー `${callId}:${userId}`)。
// 切断時に即 call:peer-left を送らず 8 秒待ち、その間に同じユーザーが
// 同じ callRoom へ call:join で戻ってくればタイマーを解除する。
// タイマーは発火・解除のいずれかで必ず Map から消す (リーク防止)。
// 発火時に callRooms に部屋が無ければ通話は正常終了済みのため送らない。
const CALL_PEER_LEFT_GRACE_MS = 8000;
const callPeerLeftTimers = new Map();
// 2026-12-13 連続スイープ 2141 #17: 再接続免除は初回試行で消費する。
// 従来は成功時のみタイマーが消えたため、拒否される join を猶予8秒間
// レート制限なしに連打して DB 照会一式を繰り返せた。使用済みキーは
// タイマー発火・参加成功・次の切断で消す。
const callRejoinExemptionUsed = new Set();
// 2026-12-11 連続スイープ 2141 通話 #12: 呼び出し中 (ringing) の DM通話の
// 発信者→受信者の記録 (callId -> { from, to, createdAt })。call:invite 時に
// 作り、応答 (2人目の call:join)・call:cancel / call:decline・発信者の
// call:leave・切断救済の発火で消す。発信者がクラッシュ等で切断すると
// beforeunload の call:cancel が届かず、受信者はまだ通話部屋に入って
// いないため call:peer-left も届かない。切断ハンドラがこの記録から受信者へ
// call:cancelled を送る。フォールバック callId (DB ログ無し) でも救済できる
// よう DB ではなくメモリで持つ。エントリは最大 90 秒 (呼び出し上限 60 秒＋
// 受信者側 70 秒バックストップ＋余裕) で陳腐化する。
const pendingDmCallInvites = new Map();
// 2141 #12: 呼び出し中フォールバック通話も POST 側の二重発信ガードで見る。
global._pendingDmCallInvites = pendingDmCallInvites;
// 2026-12-13 連続スイープ 0541 #30: 応答済みフォールバック通話 (DB ログ
// 無し) の記録。callId の生成時刻だけでは長時間通話の再接続と古い通話の
// 再入室を区別できないため、2 人が揃った時点で記録し、部屋が空になったら
// 消す。call:join の古い通話判定で使う。
const activeFallbackCallIds = new Map(); // callId -> 応答時刻
// 部屋が空になっても 60 秒は記録を残す (両者が同時に切断して再接続する
// 場合に、長時間通話でも戻れるように)。その後は古い通話として弾く。
const activeFallbackCleanupTimers = new Map(); // callId -> 掃除タイマー
function scheduleActiveFallbackCleanup(callId) {
  // 2026-12-13 連続スイープ 2141 #34: ハンドルを callId 単位で保持し、
  // 再入室時に解除できるようにする。従来は解除できず、空→60秒内に
  // 再入室して通話を続けても旧タイマーが記録を消し、後の同時切断で
  // 再 join が古い通話として拒否された。再スケジュール時は旧タイマーを
  // 取り消して二重発火も防ぐ。
  cancelActiveFallbackCleanup(callId);
  const t = setTimeout(() => {
    if (activeFallbackCleanupTimers.get(callId) === t) {
      activeFallbackCleanupTimers.delete(callId);
      activeFallbackCallIds.delete(callId);
    }
  }, 60 * 1000);
  if (t.unref) t.unref();
  activeFallbackCleanupTimers.set(callId, t);
}
function cancelActiveFallbackCleanup(callId) {
  const t = activeFallbackCleanupTimers.get(callId);
  if (t) {
    clearTimeout(t);
    activeFallbackCleanupTimers.delete(callId);
  }
}
// 呼び出しキャンセル救済の猶予タイマー (キー callId)。猶予中に誰かが
// call:join で戻ってきたら解除する (callPeerLeftTimers と同型)。
const callCancelledTimers = new Map();
// 2026-12-09 日次 #8: ボイス切断の猶予タイマー (キー `${channelId}:${userId}`)。
// DM通話の callPeerLeftTimers と同型。切断時に即 voice:peer-left を送らず
// 8 秒待ち、その間に同じユーザーが voice:join で戻ってくれば解除する。
// タイマーは発火・解除のいずれかで必ず Map から消す (リーク防止)。
const voicePeerLeftTimers = new Map();
// 2141 #17: call 側と同型 (voice:join の再接続免除も初回試行で消費)。
const voiceRejoinExemptionUsed = new Set();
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

// --- BeReal 合図通知チェック (2026-12-14 今ログ) ---
// 60秒ごとに内部APIへ判定させる。合図時刻は日付から決定的に決まり、
// 送信済みマーカー (BdrPromptLog) で1日1回だけ送る。
async function checkBdrPrompt() {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/internal/bdr-prompt`, {
      method: "POST",
      headers: { "x-internal-secret": process.env.INTERNAL_API_SECRET },
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body?.sent > 0) {
      process.stdout.write(`[info] BeReal prompt push sent: ${body.sent}\n`);
    }
  } catch (err) {
    process.stderr.write(`[error] checkBdrPrompt failed: ${err instanceof Error ? err.message : String(err)}\n`);
  }
}

function scheduleBdrPromptCheck() {
  const timer = setInterval(() => checkBdrPrompt().catch(() => {}), 60 * 1000);
  if (typeof timer.unref === "function") timer.unref();
  checkBdrPrompt().catch(() => {});
}

// --- 期限切れ DM 掃除用の ImageKit 削除 (2026-11-27 1341 #1, Team A) ---
// server.js は plain node (CommonJS) で直実行され ts-node が無いため、
// TS の src/lib/imagekit-server.ts (deleteImageKitAttachments) を
// require できない。そのため同じ方式 (URL→filePath 逆引き→listFiles→
// deleteFile) を CommonJS でここに持つ。正本は imagekit-server.ts。
// 初期化は遅延 (環境変数未設定でも起動・掃除を壊さない)。throw しない。
let _expiredCleanupImageKit = null;
let _expiredCleanupImageKitTried = false;

function getExpiredCleanupImageKit() {
  if (_expiredCleanupImageKit) return _expiredCleanupImageKit;
  if (_expiredCleanupImageKitTried) return null;
  _expiredCleanupImageKitTried = true;
  try {
    const publicKey = process.env.IMAGEKIT_PUBLIC_KEY;
    const privateKey = process.env.IMAGEKIT_PRIVATE_KEY;
    const urlEndpoint = process.env.IMAGEKIT_URL_ENDPOINT;
    if (!publicKey || !privateKey || !urlEndpoint) return null;
    const ImageKit = require("imagekit");
    _expiredCleanupImageKit = new ImageKit({ publicKey, privateKey, urlEndpoint });
    return _expiredCleanupImageKit;
  } catch {
    return null;
  }
}

// 公開 CDN URL から ImageKit 内の filePath (例: "/dm/abc-123.jpg") を抜く。
// 自分のエンドポイント配下でない URL・不正な URL は null。
// ボイス URL の "#voice" 断片・クエリは除去する (imagekit-server.ts と同じ)。
function extractExpiredImageKitFilePath(url) {
  try {
    const endpoint = process.env.IMAGEKIT_URL_ENDPOINT;
    if (!endpoint) return null;
    const clean = url.split("#")[0].split("?")[0];
    const base = endpoint.replace(/\/$/, "");
    if (!clean.startsWith(base + "/")) return null;
    const filePath = clean.slice(base.length);
    if (!filePath || filePath.endsWith("/")) return null;
    return filePath;
  } catch {
    return null;
  }
}

// 公開 URL 指定で 1 件削除する。fileId を listFiles で逆引きする。throw しない。
async function deleteExpiredImageKitFileByUrl(url) {
  const filePath = extractExpiredImageKitFilePath(url);
  if (!filePath) return false;
  const slash = filePath.lastIndexOf("/");
  const folder = slash > 0 ? filePath.slice(0, slash) : "/";
  const name = filePath.slice(slash + 1);
  try {
    const ik = getExpiredCleanupImageKit();
    if (!ik) return false;
    const files = await ik.listFiles({ path: folder, name, limit: 1 });
    const match = files.find((f) => f.filePath === filePath);
    if (!match) return false;
    await ik.deleteFile(match.fileId);
    return true;
  } catch (err) {
    process.stderr.write(`[warn] expired cleanup: ImageKit delete failed for ${url}: ${err instanceof Error ? err.message : String(err)}\n`);
    return false;
  }
}

// メッセージの添付 URL 群 (imageUrl + images[]) をまとめて削除する。
// 1 件でも失敗しても他は続行し、最後に件数を返す。throw しないため
// 呼び出し側は DB 削除・掃除の残りを止めない。
// 2026-12-10 連続スイープ 1341 #1: 転送で共有された添付 URL の参照確認
// (src/lib/imagekit-server.ts の isAttachmentUrlReferenced と同型)。
// ボイス URL は "#voice" 付きで保存されるため 3 バリアントで照合する。
async function isExpiredAttachmentUrlReferenced(url) {
  if (!url) return false;
  // 2026-12-15 連続スイープ 0541 DM #2: DM/Group/Channel の3表だけでなく
  // src/lib/imagekit-server.ts と同じ全モデルを横断確認する。従来は
  // アバター・投稿画像・グループアイコンと同じ URL を消えるメッセージに
  // 添付すると、期限切れ掃除が実ファイルを消していた。クエリ違い
  // (?tr=...)・フラグメント違いも正規化パスで同一視する (スカラー列は
  // 前方一致、images[] 配列列は unnest の生 SQL)。
  const clean = url.split("#")[0].split("?")[0];
  const variants = [...new Set([url, clean, `${clean}#voice`])];
  const inV = { in: variants };
  const scalarMatch = (field) => ({
    OR: [
      { [field]: inV },
      { [field]: { startsWith: `${clean}?` } },
      { [field]: { startsWith: `${clean}#` } },
    ],
  });
  const sel = { id: true };
  const imageArrayTables = ["Post", "PostEdit", "DirectMessage", "GroupMessage", "ChannelMessage", "ScheduledPost", "PostDraft"];
  const refs = await Promise.all([
    prisma.user.findFirst({ where: { OR: [scalarMatch("avatarUrl"), scalarMatch("bannerUrl")] }, select: sel }),
    prisma.post.findFirst({ where: scalarMatch("imageUrl"), select: sel }),
    prisma.story.findFirst({ where: scalarMatch("mediaUrl"), select: sel }),
    prisma.directMessage.findFirst({ where: scalarMatch("imageUrl"), select: sel }),
    prisma.groupMessage.findFirst({ where: scalarMatch("imageUrl"), select: sel }),
    prisma.channelMessage.findFirst({ where: { OR: [scalarMatch("imageUrl"), scalarMatch("webhookAvatarUrl")] }, select: sel }),
    prisma.userList.findFirst({ where: scalarMatch("bannerUrl"), select: sel }),
    prisma.server.findFirst({ where: { OR: [scalarMatch("iconUrl"), scalarMatch("bannerUrl")] }, select: sel }),
    prisma.groupConversation.findFirst({ where: scalarMatch("iconUrl"), select: sel }),
    prisma.webhook.findFirst({ where: scalarMatch("avatarUrl"), select: sel }),
    prisma.serverEmoji.findFirst({ where: scalarMatch("imageUrl"), select: sel }),
    prisma.serverSound.findFirst({ where: scalarMatch("audioUrl"), select: sel }),
    prisma.gameStep.findFirst({ where: scalarMatch("imageUrl"), select: sel }),
    prisma.tournamentCandidate.findFirst({ where: scalarMatch("imageUrl"), select: sel }),
    prisma.note.findFirst({ where: scalarMatch("gifUrl"), select: sel }),
    prisma.logClip.findFirst({ where: scalarMatch("mediaUrl"), select: sel }),
    prisma.bdrPost.findFirst({ where: { OR: [scalarMatch("frontUrl"), scalarMatch("backUrl")] }, select: sel }),
    ...imageArrayTables.map((table) =>
      prisma
        .$queryRawUnsafe(
          `SELECT 1 AS hit FROM "${table}" WHERE EXISTS (
             SELECT 1 FROM unnest("images") AS u
             WHERE split_part(split_part(u, '#', 1), '?', 1) = $1
           ) LIMIT 1`,
          clean
        )
        .then((rows) => (Array.isArray(rows) && rows.length > 0 ? { id: "array-ref" } : null))
    ),
  ]);
  return refs.some(Boolean);
}

// 2026-12-15 連続スイープ 0541 DM #6: アップロード台帳の定期掃除。
// /api/upload が記録した台帳のうち、7日以上どこからも参照されて
// いない分 (送らなかった DM 添付など) を ImageKit から消す。
// 参照が確認できた行は採用済みとして台帳から外す。1時間に1回・
// 1回100件まで。台帳テーブル未着地 (マイグレーション前) では
// クエリが失敗するが、掃除全体を止めないよう握りつぶす。
const ORPHAN_UPLOAD_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const ORPHAN_UPLOAD_INTERVAL_MS = 60 * 60 * 1000;
let lastOrphanUploadCleanupAt = 0;

async function cleanupOrphanUploads(now) {
  if (now.getTime() - lastOrphanUploadCleanupAt < ORPHAN_UPLOAD_INTERVAL_MS) return;
  lastOrphanUploadCleanupAt = now.getTime();
  let rows;
  try {
    rows = await prisma.uploadLedger.findMany({
      where: { createdAt: { lte: new Date(now.getTime() - ORPHAN_UPLOAD_MIN_AGE_MS) }, attempts: { lt: 5 } },
      orderBy: { createdAt: "asc" },
      take: 100,
      select: { id: true, url: true },
    });
  } catch {
    return; // テーブル未着地など。次回に再試行する。
  }
  let deleted = 0;
  let adopted = 0;
  for (const row of rows) {
    let referenced = true;
    try {
      referenced = await isExpiredAttachmentUrlReferenced(row.url);
    } catch {
      referenced = true; // 確認失敗時は安全側 (消さない・台帳も残す)
      continue;
    }
    if (referenced) {
      await prisma.uploadLedger.delete({ where: { id: row.id } }).catch(() => {});
      adopted += 1;
      continue;
    }
    // 削除直前に再確認 (確認〜削除の間に参照が付く競合対策)。
    let referencedAgain = true;
    try {
      referencedAgain = await isExpiredAttachmentUrlReferenced(row.url);
    } catch {
      continue;
    }
    if (referencedAgain) continue;
    if (await deleteExpiredImageKitFileByUrl(row.url)) {
      await prisma.uploadLedger.delete({ where: { id: row.id } }).catch(() => {});
      deleted += 1;
    } else {
      // 失敗が続く行で掃除が詰まらないよう試行回数を数える (5回で対象外)。
      await prisma.uploadLedger
        .update({ where: { id: row.id }, data: { attempts: { increment: 1 } } })
        .catch(() => {});
    }
  }
  if (deleted > 0 || adopted > 0) {
    process.stdout.write(`[info] orphan upload cleanup: deleted=${deleted} adopted=${adopted}\n`);
  }
}

async function deleteExpiredImageKitAttachments(urls) {
  const targets = [...new Set(urls.filter((u) => typeof u === "string" && u.length > 0))];
  let deleted = 0;
  let failed = 0;
  let skipped = 0;
  for (const url of targets) {
    // 他のメッセージ行 (転送先コピーなど) が参照している間は消さない。
    // 参照確認が失敗したら安全側 (消さない) に倒す。
    let referenced = true;
    try {
      referenced = await isExpiredAttachmentUrlReferenced(url);
    } catch (err) {
      process.stderr.write(`[warn] expired cleanup: reference check failed, skipping delete for ${url}: ${err instanceof Error ? err.message : String(err)}\n`);
    }
    if (referenced) { skipped += 1; continue; }
    // 2026-12-11 連続スイープ 2141 通話 #13: 削除直前にもう一度参照確認をする。
    // 最初の確認から削除までのあいだに転送が同じ URL を参照する行を作ると、
    // 転送先コピーの添付が壊れる。確認が失敗したら安全側（消さない）に倒す。
    let referencedAgain = true;
    try {
      referencedAgain = await isExpiredAttachmentUrlReferenced(url);
    } catch (err) {
      process.stderr.write(`[warn] expired cleanup: re-check failed, skipping delete for ${url}: ${err instanceof Error ? err.message : String(err)}\n`);
    }
    if (referencedAgain) { skipped += 1; continue; }
    if (await deleteExpiredImageKitFileByUrl(url)) deleted += 1;
    else failed += 1;
  }
  return { deleted, failed, skipped };
}

// --- 消えるメッセージの定期削除 ---
// expiresAt を過ぎた DM / グループDM を DB から削除する。
// 表示側の API は期限切れをフィルタしているが、削除しないと DB に残り続けるため
// 2026-11-24 calls-persist N-2: 5分ごとだと陳腐 ringing の missed 化が
// 最大約5分遅れ、終わったはずの通話の不在着信バナーが後から出て sticky
// で残った。1分ごとにし、遅れを最大約1分に縮める。期限切れDMの削除も
// 同じ間隔になるが、削除は冪等で軽いクエリのため問題ない。
const EXPIRED_DM_CLEANUP_INTERVAL_MS = 60 * 1000;
// 2026-12-15 連続スイープ 0541 #14: 期限切れ掃除はバッチ化し、
// 実行中フラグで重複実行を防ぐ (添付削除が長引くと 1 分間隔の
// 次回実行と重なり、同じ行・添付を二重処理していた)。
const EXPIRED_CLEANUP_BATCH_SIZE = 200;
const EXPIRED_CLEANUP_MAX_BATCHES = 25; // 1 回の実行で最大 5000 件/種
let expiredDmCleanupRunning = false;

async function cleanupExpiredDmMessages() {
  if (expiredDmCleanupRunning) return;
  expiredDmCleanupRunning = true;
  try {
    await cleanupExpiredDmMessagesInner();
  } finally {
    expiredDmCleanupRunning = false;
  }
}

async function cleanupExpiredDmMessagesInner() {
  try {
    const now = new Date();
    // 2026-11-27 1341 #1 (Team A): 削除前に対象行の添付 URL を取る。
    // deleteMany は削除行の imageUrl/images[] を返さないため、先に
    // findMany で期限切れ行だけ取得する (DM・グループ両方)。
    // 0541 #14: 無制限 findMany + 全件 deleteMany をやめ、200 件ずつの
    // バッチで取得→削除→添付掃除を繰り返す (1 回最大 25 バッチ。
    // 残りは次回実行で処理する)。削除は取得した ID に限定する。
    let dmDeleted = 0;
    let gmDeleted = 0;
    const ikTotals = { deleted: 0, failed: 0, skipped: 0 };
    for (const model of [prisma.directMessage, prisma.groupMessage]) {
      for (let batch = 0; batch < EXPIRED_CLEANUP_MAX_BATCHES; batch++) {
        const expired = await model.findMany({
          where: { expiresAt: { lte: now } },
          select: { id: true, imageUrl: true, images: true },
          orderBy: { expiresAt: "asc" },
          take: EXPIRED_CLEANUP_BATCH_SIZE,
        });
        if (expired.length === 0) break;
        const deleted = await model.deleteMany({
          where: { id: { in: expired.map((m) => m.id) }, expiresAt: { lte: now } },
        });
        if (model === prisma.directMessage) dmDeleted += deleted.count;
        else gmDeleted += deleted.count;
        // 手動削除と同じく DB 削除の後に ImageKit 添付も消す
        // (helper は throw しない)。
        const attachmentUrls = expired.flatMap((m) => [m.imageUrl, ...(m.images || [])]);
        if (attachmentUrls.some((u) => typeof u === "string" && u.length > 0)) {
          const ikResult = await deleteExpiredImageKitAttachments(attachmentUrls).catch(() => ({ deleted: 0, failed: 0, skipped: 0 }));
          ikTotals.deleted += ikResult.deleted;
          ikTotals.failed += ikResult.failed;
          ikTotals.skipped += ikResult.skipped;
        }
        if (expired.length < EXPIRED_CLEANUP_BATCH_SIZE) break;
      }
    }
    if (dmDeleted + gmDeleted > 0) {
      process.stdout.write(`[info] expired DM cleanup: ${dmDeleted} dm + ${gmDeleted} group messages deleted\n`);
    }
    if (ikTotals.deleted > 0 || ikTotals.failed > 0 || ikTotals.skipped > 0) {
      process.stdout.write(`[info] expired DM cleanup: ImageKit attachments deleted=${ikTotals.deleted} failed=${ikTotals.failed} skipped=${ikTotals.skipped}\n`);
    }
    // 0541 DM #6: 未参照アップロードの台帳掃除 (内部で1時間ゲート)。
    await cleanupOrphanUploads(now).catch(() => {});
    // E5 (196S P1 C-P1-1 残り): 陳腐化した ringing 通話ログの掃除。
    // 発信側の呼び出しタイムアウトは60秒のため、90秒以上 ringing のままの
    // ログは両クライアントの終了処理が届かなかったもの。不在着信として
    // missed にする (endedAt を入れる)。1分ごとのこの掃除で回収する。
    const staleCallCutoff = new Date(now.getTime() - 90 * 1000);
    // 2026-11-23 RT-P1-7: missed 化した通話を両者へ即プッシュする。
    // updateMany は更新行の fromId/toId を返さないため、先に findMany で
    // 対象を取得する。
    const staleCallRows = await prisma.dMCallLog.findMany({
      where: { status: "ringing", startedAt: { lte: staleCallCutoff } },
      select: { id: true, fromId: true, toId: true, video: true },
      orderBy: { startedAt: "asc" },
      take: 500, // 0541 #14: 無制限取得を避ける (残りは次回)
    });
    // 2026-12-07 blitz 2141 #2: callRooms に部屋が残っている通話 (接続中の
    // 通話で accept の PATCH が失われたもの) は対象から外す。直後の幽霊
    // completed 掃除と同じガード (callRooms はトップレベルのため直接見える)。
    const liveStaleCallRows = staleCallRows.filter((c) => !callRooms.has(c.id));
    const staleCalls = await prisma.dMCallLog.updateMany({
      where: { id: { in: liveStaleCallRows.map((c) => c.id) }, status: "ringing" },
      data: { status: "missed", endedAt: now },
    });
    if (staleCalls.count > 0) {
      process.stdout.write(`[info] stale ringing call logs: ${staleCalls.count} marked as missed\n`);
      // findMany→updateMany の間に PATCH end が届いた行には誤って missed を
      // 送らないよう、今回の掃除で missed にした行だけを再取得する
      // (endedAt が今回の now と一致する行)。
      const missedRows = await prisma.dMCallLog.findMany({
        where: { id: { in: liveStaleCallRows.map((c) => c.id) }, status: "missed", endedAt: now },
        select: { id: true, fromId: true, toId: true, video: true },
      });
      // 発信者名をまとめて取得する (RealtimeConnector の不在着信バナーが
      // fromName を表示に使う。無ければ「だれか」にフォールバックされる)。
      const callerNames = new Map(
        (await prisma.user.findMany({
          where: { id: { in: [...new Set(missedRows.map((c) => c.fromId))] } },
          select: { id: true, displayName: true },
        })).map((u) => [u.id, u.displayName])
      );
      // 2026-11-19 の PATCH /api/dm/[userId]/call と同じペイロード形。
      // dm:call-log は server.js 内では emit されていないため (grep 0件)、
      // pushDmCallUpdate (realtimeNotify.ts、API ルート用) ではなく
      // ここでは直接 io.to(...).emit する。
      // server.js 内の既存パターンは io.to(`user:${to}`).emit(...) (server.js:26029 等)。
      // io は app.prepare() コールバック内の const (server.js:312) で
      // このトップレベル関数からは見えないため global._io を使う
      // (server.js:338 で global._io = io)。
      const io = global._io;
      if (io) {
        for (const call of missedRows) {
          const payload = {
            callId: call.id,
            fromId: call.fromId,
            toId: call.toId,
            phase: "end",
            status: "missed",
            video: call.video,
            fromName: callerNames.get(call.fromId) ?? null,
          };
          io.to(`user:${call.fromId}`).emit("dm:call-log", payload);
          io.to(`user:${call.toId}`).emit("dm:call-log", payload);
          // 着信側の未読バッジ (不在着信の件数) を更新させる。
          // PATCH 側は pushUnreadChanged([record.toId], { kind: "dm", partnerId: record.fromId })。
          io.to(`user:${call.toId}`).emit("unread:changed", { kind: "dm", partnerId: call.fromId });
        }
      }
    }
    // 2026-11-26 0541 #1 [Med]: 幽霊「通話中」ログの掃除。両者が「切る」を
    // 押さずタブを閉じると誰も PATCH end を送らず、completed＋endedAt 未設定の
    // ログが残る。findActiveDmCall / POST ガードはそれを 24時間以内の有効な
    // 通話と扱うため、以後すべての新規発信が 409 になる。
    // 応答から 10分以上経ったものを終了済み (endedAt を立てる) にする。
    // ただし通話中の通話 (callRooms に部屋が残っているもの) は対象外にする:
    // 10分を超える正規の長電話を誤って終わらせると、切断後の再入室が
    // call:join の endedAt チェックで拒否されてしまうため。
    // フォールバック callId の通話は DMCallLog が無いのでここでは対象外。
    const staleActiveCutoff = new Date(now.getTime() - 10 * 60 * 1000);
    const staleActiveRows = await prisma.dMCallLog.findMany({
      where: { status: "completed", endedAt: null, answeredAt: { lte: staleActiveCutoff } },
      select: { id: true, fromId: true, toId: true, video: true, answeredAt: true },
      orderBy: { answeredAt: "asc" },
      take: 500, // 0541 #14: 無制限取得を避ける (残りは次回)
    });
    // callRooms はトップレベル (server.js:46) のためこの関数から直接見える。
    const ghostRows = staleActiveRows.filter((c) => !callRooms.has(c.id));
    if (ghostRows.length > 0) {
      // 行ごとに行う (durationSec は answeredAt からの通話時間で決まるため
      // updateMany の一括 data では付けられない)。幽霊行は稀なので負荷は無視できる。
      // 2026-12-13 連続スイープ 0541 #30: findMany と更新の間に PATCH end が
      // 届いた行を無条件 update で上書きしない。未終了の completed を
      // 条件にした updateMany (CAS) にし、実際に閉じた行だけ通知する。
      const closedGhostRows = [];
      for (const call of ghostRows) {
        // 2026-12-13 連続スイープ 2141 #43: 抽出後に再入室した進行中
        // 通話を終了扱いにしない。更新直前に部屋の有無を再確認する
        // (抽出時点の ghostRows フィルタだけでは再入室割り込みを拾えない)。
        if (callRooms.has(call.id)) continue;
        const durationSec = call.answeredAt
          ? Math.max(0, Math.floor((now.getTime() - call.answeredAt.getTime()) / 1000))
          : 0;
        const updated = await prisma.dMCallLog.updateMany({
          where: { id: call.id, status: "completed", endedAt: null },
          data: { endedAt: now, durationSec },
        }).catch(() => ({ count: 0 }));
        if (updated.count > 0) closedGhostRows.push(call);
      }
      if (closedGhostRows.length > 0) {
        process.stdout.write(`[info] stale completed call logs: ${closedGhostRows.length} closed (endedAt set)\n`);
      }
      const io = global._io;
      if (io) {
        for (const call of closedGhostRows) {
          const payload = {
            callId: call.id,
            fromId: call.fromId,
            toId: call.toId,
            phase: "end",
            status: "completed",
            video: call.video,
            fromName: null,
          };
          io.to(`user:${call.fromId}`).emit("dm:call-log", payload);
          io.to(`user:${call.toId}`).emit("dm:call-log", payload);
        }
      }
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

// --- 投稿ゴミ箱の定期パージ (B1, 2026-11-21) ---
// 30日を超えたゴミ箱投稿を完全削除する。POST /api/internal/trash-purge と
// 同じ処理 (src/lib/postTrash.ts の TRASH_RETENTION_DAYS = 30日)。
// 他の定期処理と同じ「server.js から内部 API を叩く」方式
// (autopost / 予約投稿と同じ)。6時間ごと + 起動直後に1回。
const TRASH_PURGE_INTERVAL_MS = 6 * 60 * 60 * 1000;

async function purgeTrashedPosts() {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/internal/trash-purge`, {
      method: "POST",
      headers: { "x-internal-secret": process.env.INTERNAL_API_SECRET },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      process.stderr.write(`[error] purgeTrashedPosts: internal API returned ${res.status} ${JSON.stringify(body)}\n`);
      return;
    }
    if (body?.purged > 0) {
      process.stdout.write(`[info] trash purge: ${body.purged} posts deleted\n`);
    }
  } catch (err) {
    process.stderr.write(`[error] purgeTrashedPosts failed: ${err instanceof Error ? err.message : String(err)}\n`);
  }
}

function scheduleTrashPurge() {
  const timer = setInterval(() => purgeTrashedPosts().catch(() => {}), TRASH_PURGE_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();
  // 起動直後にも1回掃除しておく (スリープ中に期限を迎えたものを遅れず消す)
  purgeTrashedPosts().catch(() => {});
}

// --- ライブアーカイブの照合 (2026-12-18) ---
// webhook 取りこぼし・Egress 起動失敗・終了後の処理残りを 60 秒ごとに回収する。
// 実処理は src/lib/liveArchive.ts の reconcileLiveArchives (TypeScript側)。
const LIVE_ARCHIVE_RECONCILE_INTERVAL_MS = 60 * 1000;

async function reconcileLiveArchivesInternal() {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/internal/live-archives-reconcile`, {
      method: "POST",
      headers: { "x-internal-secret": process.env.INTERNAL_API_SECRET },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      process.stderr.write(`[error] reconcileLiveArchives: internal API returned ${res.status} ${JSON.stringify(body)}\n`);
      return;
    }
    const changed = (body.started || 0) + (body.stopped || 0) + (body.finalized || 0) + (body.recovered || 0) + (body.failed || 0);
    if (changed > 0) {
      process.stdout.write(`[info] live archive reconcile: started=${body.started || 0} stopped=${body.stopped || 0} finalized=${body.finalized || 0} recovered=${body.recovered || 0} failed=${body.failed || 0}\n`);
    }
  } catch (err) {
    process.stderr.write(`[error] reconcileLiveArchives failed: ${err instanceof Error ? err.message : String(err)}\n`);
  }
}

function scheduleLiveArchiveReconcile() {
  const timer = setInterval(() => reconcileLiveArchivesInternal().catch(() => {}), LIVE_ARCHIVE_RECONCILE_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();
  // 起動直後にも1回 (スリープ・再起動中に終わった配信のアーカイブを回収する)
  reconcileLiveArchivesInternal().catch(() => {});
}

// --- 通話の Web Push 橋渡し (2026-12-12 連続スイープ 1541 #5) ---
// グループ通話開始・DM 着信はタブを閉じていると socket だけでは
// 気づけないため、内部 API (/api/internal/call-push) 経由で
// src/lib/webPush.ts の sendWebPushToUser を呼ぶ (daily-digest 等と
// 同じ方式)。fire-and-forget: 成否は通話処理を止めない。
// オンライン中・DND 等の抑制は送信側 (webPush.ts) の責務。
function postCallPush(userIds, payload) {
  if (!Array.isArray(userIds) || userIds.length === 0) return;
  fetch(`http://127.0.0.1:${port}/api/internal/call-push`, {
    method: "POST",
    headers: {
      "x-internal-secret": process.env.INTERNAL_API_SECRET,
      "content-type": "application/json",
    },
    body: JSON.stringify({ userIds, ...payload }),
  })
    .then(async (res) => {
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        process.stderr.write(`[error] postCallPush: internal API returned ${res.status} ${JSON.stringify(body)}\n`);
      }
    })
    .catch((err) => {
      process.stderr.write(`[error] postCallPush failed: ${err instanceof Error ? err.message : String(err)}\n`);
    });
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
    // テトリス独立サイトは本番ドメイン確定のため固定で許可する
    // (環境変数 CORS_ALLOWED_ORIGINS の追加待ちで対戦・ログインが
    // 弾かれないように。API 側 tetrisStandaloneAuth と同じ Origin)。
    "https://tetris-standalone.onrender.com",
    // 移行先 (2026-12-18)。旧 Origin も残す (両サイト並行稼働のため)。
    // API 側 tetrisStandaloneAuth / middleware.ts と同じリスト。
    "https://tetris-standalone-s71a.onrender.com",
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
    // 2026-12-17: WebSocket の perMessageDeflate を有効化 (socket.io v4 は
    // 既定で無効)。ファイターの疎化スナップショット (約3.4KB) が約1.3KBに
    // なり、モバイル回線の詰まりを減らす。threshold 1024 で小さい通常
    // メッセージ (DM・通知) は圧縮せず CPU を使わない。level 1 は実測で
    // 1件あたり約0.3ms (30Hzでも1接続あたり毎秒約9ms) と軽く、遅延は
    // 増えない。polling 接続では効かないが疎化自体が効く。
    perMessageDeflate: { threshold: 1024, zlibDeflateOptions: { level: 1 } },
    pingInterval: 25000,
    pingTimeout: 60000,
    // 多層防御: ブラウザが付ける Origin が自サイト (許可リスト or 同一ホスト) 以外なら接続を拒否する。
    // Origin が無いリクエスト (ネイティブ/テストクライアント) は従来どおり通す
    // (どちらにせよセッション Cookie の検証が io.use で行われる)。開発時は無効。
    allowRequest: (req, callback) => {
      if (!process.env.NODE_ENV || process.env.NODE_ENV !== "production") return callback(null, true);
      const origin = req.headers.origin;
      if (!origin) return callback(null, true);
      try {
        const o = new URL(origin);
        const normalized = o.origin;
        const sameHost = !!req.headers.host && o.host.toLowerCase() === String(req.headers.host).toLowerCase();
        if (sameHost || allowedOrigins.includes(normalized)) return callback(null, true);
      } catch { /* 不正な Origin は拒否 */ }
      return callback("origin not allowed", false);
    },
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

  // 伝言ゲーム: ゴーストロビーの自己修復 (2026-11-20 日次 #1)。
  // lobby のまま誰も在籍していないロビーは、再起動後も 409 で新規作成を
  // 弾き続ける (cancelEmptyLobby は読み取り時しか畳まない)。
  // 2026-11-27 日次 #5: 24 時間以上活動のないロビーは在籍者が 2 人以上でも
  // 畳む (再起動で切断猶予タイマーが消えたロビーが永久に 409 を塞ぐため)。
  // 最終活動 = Game.updatedAt と在籍者の最新 joinedAt の遅い方。
  prisma.game.findMany({ where: { status: "lobby" }, include: { players: { select: { leftAt: true, joinedAt: true } } } })
    .then(async (lobbies) => {
      const now = Date.now();
      const zombieIds = lobbies.filter((g) => {
        const active = (g.players || []).filter((p) => !p.leftAt);
        if (active.length === 0) return true;
        const lastActive = Math.max(
          new Date(g.updatedAt).getTime(),
          ...active.map((p) => new Date(p.joinedAt).getTime()),
        );
        return now - lastActive > 24 * 60 * 60 * 1000;
      }).map((g) => g.id);
      if (zombieIds.length === 0) return;
      // 2026-12-18 日次 #20 関連: 読み取り後に開始されていたら中止しない。
      await prisma.game.updateMany({ where: { id: { in: zombieIds }, status: "lobby" }, data: { status: "cancelled", stepEndsAt: null } });
      process.stdout.write(`[info] cancelled ${zombieIds.length} empty lobb(y/ies) on startup\n`);
    })
    .catch((err) => process.stderr.write(`[error] failed to heal empty lobbies on startup: ${err instanceof Error ? err.message : String(err)}\n`));

  // 2026-12-13 連続スイープ 0541 #30: participant にはスロットル用の
  // _lastToggle*At 等の内部タイムスタンプが載るため、配信前に _ 始まりの
  // キーを落とす (voice:state に内部状態を混ぜない)。
  function publicVoiceParticipant(participant) {
    const out = {};
    for (const [key, value] of Object.entries(participant || {})) {
      if (!key.startsWith("_")) out[key] = value;
    }
    return out;
  }
  function broadcastVoiceState(channelId) {
    // 2026-12-14 連続スイープ 2141 #1: グループ通話の参加者一覧は
    // 受信者ごとにブロック関係の相手を除外して送る (voice:state が
    // group:call-state と同じく名前・アバター・状態を漏らしていた)。
    if (typeof channelId === "string" && channelId.startsWith("group:")) {
      void broadcastGroupVoiceState(channelId);
      return;
    }
    const room = voiceRooms.get(channelId);
    const participants = room ? Array.from(room.values()).map(publicVoiceParticipant) : [];
    io.to(`voice:${channelId}`).emit("voice:state", { channelId, participants });
    io.to(`voice-list:${channelId}`).emit("voice:state", { channelId, participants });
  }

  // 2026-12-13 連続スイープ 0541 #1/#8: ボイス参加の最終確認〜挿入と、
  // キック／BAN／タイムアウト／権限剥奪時の追い出しをユーザー単位で
  // 直列化するロック。権限チェック (DB) と挿入の間に追い出しが割り込むと
  // 追い出し済みの部屋へ後から入れてしまう (TOCTOU) ため、両側が同じ
  // ロックを取る。取得待ちは Promise チェーン、解放漏れ対策に 15 秒で
  // 自動解放する (通常の保持は DB 照会数件分で終わる)。
  const voiceUserLocks = new Map(); // userId -> Promise (チェーン末尾)
  function acquireVoiceUserLock(userId) {
    const prev = voiceUserLocks.get(userId) || Promise.resolve();
    let releaseInner;
    const current = new Promise((resolve) => { releaseInner = resolve; });
    const chained = prev.then(() => current);
    voiceUserLocks.set(userId, chained);
    return prev.then(() => {
      let done = false;
      // 2026-12-13 連続スイープ 2141 #52(a): 15秒の自動解放は DB 停滞時に
      // 保持者がまだ処理中でも後続を通してしまい、直列化 (追い出しと
      // join 挿入の後勝ち保証) が崩れた。解放漏れ対策は残しつつ、保持中は
      // 15秒ごとに最大 120 秒まで延長して後続を待たせる。120 秒を超えたら
      // 解放漏れとみなして解放し、Map エントリも消す (従来は自動解放時に
      // Map が残り続けた)。
      let extensions = 0;
      let timer = null;
      const armTimer = () => {
        timer = setTimeout(() => {
          if (done) return;
          extensions++;
          if (extensions < 8) {
            if (extensions === 1) {
              process.stderr.write(`[warn] voice user lock held over 15s (userId=${userId}), extending\n`);
            }
            armTimer();
            return;
          }
          done = true;
          process.stderr.write(`[warn] voice user lock auto-released after 120s (userId=${userId})\n`);
          releaseInner();
          if (voiceUserLocks.get(userId) === chained) voiceUserLocks.delete(userId);
        }, 15 * 1000);
        if (timer.unref) timer.unref();
      };
      armTimer();
      return () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        releaseInner();
        if (voiceUserLocks.get(userId) === chained) voiceUserLocks.delete(userId);
      };
    });
  }
  // realtimeNotify.ts の pushGroupMemberRemoved からも同じロックを取るため公開する。
  global._acquireVoiceUserLock = acquireVoiceUserLock;

  // 2026-12-13 連続スイープ 2141 #5/#6: voice:join / voice:subscribe
  // 処理中のユーザーをチャンネル単位で登録する。権限再確認スイープと
  // チャンネル削除の追い出しは在室者・購読者しか候補に含めなかったため、
  // 処理中に権限剥奪・削除が完了すると古い判定のまま挿入された。
  // 候補に進行中ユーザーを含めれば、再確認側がユーザー単位ロックで
  // 挿入完了を待ってから追い出せる (挿入前の場合は join 側のロック内
  // 再確認が新しい権限で弾く)。
  const voiceAccessInFlight = new Map(); // channelId -> Map(userId -> 件数)
  function registerVoiceAccessInFlight(channelId, userId) {
    let byUser = voiceAccessInFlight.get(channelId);
    if (!byUser) { byUser = new Map(); voiceAccessInFlight.set(channelId, byUser); }
    byUser.set(userId, (byUser.get(userId) || 0) + 1);
  }
  function unregisterVoiceAccessInFlight(channelId, userId) {
    const byUser = voiceAccessInFlight.get(channelId);
    if (!byUser) return;
    const next = (byUser.get(userId) || 0) - 1;
    if (next <= 0) byUser.delete(userId);
    else byUser.set(userId, next);
    if (byUser.size === 0) voiceAccessInFlight.delete(channelId);
  }
  function voiceAccessInFlightUserIds(channelId) {
    const byUser = voiceAccessInFlight.get(channelId);
    return byUser ? Array.from(byUser.keys()) : [];
  }

  // 2026-12-13 連続スイープ 2141 #35: 切断猶予中 (8秒) のボイス
  // ゴーストは本人の DM 発信・応答を塞がない。切断済みソケットの
  // エントリは同一ユーザー分に限り無視する (接続中の別タブ在籍は
  // 従来通り塞ぐ)。
  function isUserInVoiceRoom(userId) {
    for (const room of voiceRooms.values()) {
      for (const [sid, participant] of room.entries()) {
        if (participant.userId !== userId) continue;
        const live = io.sockets.sockets.get(sid);
        if (live?.connected) return true;
      }
    }
    return false;
  }
  // 発信者が別相手との通話部屋にいるか (同じ相手との部屋は再送のため通す)。
  function isUserInOtherCallRoom(userId, peerId) {
    for (const room of callRooms.values()) {
      let inRoom = false;
      let otherPeer = false;
      for (const uid of room.values()) {
        if (uid === userId) inRoom = true;
        else if (uid !== peerId) otherPeer = true;
      }
      if (inRoom && otherPeer) return true;
    }
    return false;
  }

  // 2026-12-13 連続スイープ 0541 #16: 再接続直後は join の DB 処理が
  // 終わる前に toggle 系 (カメラ／画面共有／ミュート／デフン) が届き、
  // 部屋未在籍のため捨てられていた。join 進行中のソケット宛ての状態
  // イベントは保留し、挿入直後に適用する (voice / DM通話とも)。
  function stashPendingVoiceState(socket, channelId, patch) {
    if (!socket.data._voiceJoinInFlight?.has(channelId)) return false;
    if (!socket.data._pendingVoiceState) socket.data._pendingVoiceState = new Map();
    const prev = socket.data._pendingVoiceState.get(channelId) || {};
    socket.data._pendingVoiceState.set(channelId, { ...prev, ...patch });
    return true;
  }
  function stashPendingCallState(socket, callId, patch) {
    if (!socket.data._callJoinInFlight?.has(callId)) return false;
    if (!socket.data._pendingCallState) socket.data._pendingCallState = new Map();
    const prev = socket.data._pendingCallState.get(callId) || {};
    socket.data._pendingCallState.set(callId, { ...prev, ...patch });
    return true;
  }

  // 2026-12-14 連続スイープ 1341 #2: join/subscribe 処理中の leave/
  // unsubscribe を失わないための取消意図。参加系ハンドラは開始時に
  // ソケット単位の連番を取り、離脱系は「その時点までの試行」を取消済みに
  // する。挿入直前に自分の連番が取消済みか確認し、取消済みなら挿入しない
  // (退出表示なのに後からゴースト参加者が入るのを防ぐ)。離脱後に始まった
  // 再参加は新しい連番になるため取消の影響を受けない。別タブ (別ソケット)
  // の参加は対象外。試行が無い ID への離脱では記録を作らない (連打で
  // Map を肥大化させない)。
  function beginJoinAttempt(socket, kind, id) {
    if (!socket.data._joinAttemptSeq) socket.data._joinAttemptSeq = new Map();
    const key = `${kind}:${id}`;
    const seq = (socket.data._joinAttemptSeq.get(key) || 0) + 1;
    socket.data._joinAttemptSeq.set(key, seq);
    return seq;
  }
  function markJoinAttemptCancelled(socket, kind, id) {
    const key = `${kind}:${id}`;
    const seq = socket.data._joinAttemptSeq?.get(key);
    if (!seq) return;
    if (!socket.data._joinCancelledSeq) socket.data._joinCancelledSeq = new Map();
    socket.data._joinCancelledSeq.set(key, seq);
  }
  function isJoinAttemptCancelled(socket, kind, id, seq) {
    return (socket.data._joinCancelledSeq?.get(`${kind}:${id}`) || 0) >= seq;
  }
  function finishJoinAttempt(socket, kind, id, seq) {
    const key = `${kind}:${id}`;
    // より新しい試行が始まっていたら、その試行の終了時に掃除する。
    if (socket.data._joinAttemptSeq?.get(key) !== seq) return;
    socket.data._joinAttemptSeq.delete(key);
    socket.data._joinCancelledSeq?.delete(key);
  }

  // 2026-12-13 連続スイープ 0541 #1: 対象ユーザーを1つのボイス部屋から
  // 追い出す共通処理 (voiceRooms 削除・voice: 部屋離脱・join-denied 通知・
  // peer-left・状態配信)。voice-list: 購読や channel: 部屋の掃除は
  // 呼び出し側がまとめて行う。戻り値は追い出したソケット数。
  function evictUserFromVoiceChannel(userId, channelId, opts = {}) {
    const room = voiceRooms.get(channelId);
    if (!room) return 0;
    let evicted = 0;
    for (const [sid, participant] of Array.from(room.entries())) {
      if (participant.userId !== userId) continue;
      room.delete(sid);
      const targetSocket = io.sockets.sockets.get(sid);
      if (targetSocket) {
        targetSocket.leave(`voice:${channelId}`);
        if (targetSocket.data) {
          // disconnect 掃除が二重に peer-left を送らないようにする。
          if (targetSocket.data.voiceChannelId === channelId) targetSocket.data.voiceChannelId = null;
          targetSocket.data.voiceCanSpeak = false;
        }
        if (opts.notifyDenied !== false && sid !== opts.exceptSocketId) {
          targetSocket.emit("voice:join-denied", {
            channelId,
            reason: opts.reason || "removed",
            ...(opts.timeoutUntil ? { timeoutUntil: new Date(opts.timeoutUntil).toISOString() } : {}),
          });
        }
      }
      io.to(`voice:${channelId}`).emit("voice:peer-left", { socketId: sid });
      evicted++;
    }
    if (evicted > 0) {
      if (room.size === 0) voiceRooms.delete(channelId);
      broadcastVoiceState(channelId);
      broadcastGroupCallState(channelId);
    }
    return evicted;
  }

  // 2026-12-13 連続スイープ 0541 #17: 別タブ・切断猶予ゴースト含め、
  // 同一ユーザーが他チャンネルのボイス部屋に残っていたら追い出す
  // (voice:join の挿入直前に呼ぶ。複数ボイス同時参加の防止)。
  function evictUserFromOtherVoiceChannels(userId, keepChannelId, keepSocketId) {
    for (const channelId of Array.from(voiceRooms.keys())) {
      if (channelId === keepChannelId) continue;
      const room = voiceRooms.get(channelId);
      if (!room || !Array.from(room.values()).some((p) => p.userId === userId)) continue;
      evictUserFromVoiceChannel(userId, channelId, { reason: "replaced", exceptSocketId: keepSocketId });
      // 猶予タイマー・再接続免除記録も消す (ゴーストの peer-left 二重送信と
      // 旧部屋への免除付き再参加を防ぐ)。
      const timerKey = `${channelId}:${userId}`;
      const timer = voicePeerLeftTimers.get(timerKey);
      if (timer) { clearTimeout(timer); voicePeerLeftTimers.delete(timerKey); }
      voiceRejoinGrace.delete(timerKey);
      voiceRejoinExemptionUsed.delete(timerKey);
    }
  }

  // 2026-12-16 連続スイープ 2141 通話 #1: ボイスモデレーション
  // (切断・サーバーミュート) のサーバー側状態。従来は API が本人へ
  // voice:moderation を送る協調方式だけで、即時再参加・即時ミュート解除・
  // 改変クライアントの無視が可能だった。切断は同一チャンネルへの
  // 再参加を 60 秒止め、サーバーミュートは 10 分間 (解除操作が無いため
  // 期限付き。unmute アクションでも消せる) join/toggle-audio/
  // audio-level/signal(SDP音声方向)/サウンドボードで強制する。
  // 状態はメモリのみ (再起動で消える。voiceRooms と同じ揮発性)。
  const VOICE_MODERATION_DISCONNECT_COOLDOWN_MS = 60 * 1000;
  const VOICE_SERVER_MUTE_MS = 10 * 60 * 1000;
  const voiceModerationCooldowns = new Map(); // `${channelId}:${userId}` -> 期限ms
  const voiceServerMutes = new Map(); // `${channelId}:${userId}` -> 期限ms
  function voiceModerationUntil(map, channelId, userId) {
    const key = `${channelId}:${userId}`;
    const until = map.get(key) || 0;
    if (until && until <= Date.now()) { map.delete(key); return 0; }
    return until;
  }
  function voiceModerationCooldownUntil(channelId, userId) {
    return voiceModerationUntil(voiceModerationCooldowns, channelId, userId);
  }
  function voiceServerMuteUntil(channelId, userId) {
    return voiceModerationUntil(voiceServerMutes, channelId, userId);
  }
  function isVoiceServerMuted(channelId, userId) {
    return voiceServerMuteUntil(channelId, userId) > Date.now();
  }
  // サウンドボード play ルートから確認できるよう公開する。
  global._isVoiceServerMuted = isVoiceServerMuted;
  // voice-moderation API ルートから呼ぶ。在室 (接続中ソケット) でなければ
  // present:false を返し、ルート側がエラーにする (不在でも ok:true だった)。
  // join 挿入と同じユーザー単位ロックで直列化し、競合しても後勝ちする。
  async function applyVoiceModeration(userId, channelId, action) {
    if (!userId || !channelId) return { present: false };
    const release = await acquireVoiceUserLock(userId);
    try {
      const room = voiceRooms.get(channelId);
      // 切断猶予中のゴーストも参加者一覧に見えているため対象にする
      // (再接続で戻ってきてもクールダウン/ミュートが効く)。
      const entries = room
        ? Array.from(room.entries()).filter(([, participant]) => participant.userId === userId)
        : [];
      const present = entries.length > 0;
      const key = `${channelId}:${userId}`;
      if (action === "unmute") {
        const cleared = voiceServerMutes.delete(key);
        return { present, cleared };
      }
      if (!present) return { present: false };
      if (action === "disconnect") {
        const cooldownUntil = Date.now() + VOICE_MODERATION_DISCONNECT_COOLDOWN_MS;
        voiceModerationCooldowns.set(key, cooldownUntil);
        evictUserFromVoiceChannel(userId, channelId, { reason: "moderation" });
        const timer = voicePeerLeftTimers.get(key);
        if (timer) { clearTimeout(timer); voicePeerLeftTimers.delete(key); }
        voiceRejoinGrace.delete(key);
        voiceRejoinExemptionUsed.delete(key);
        return { present: true, cooldownUntil };
      }
      if (action === "mute") {
        const mutedUntil = Date.now() + VOICE_SERVER_MUTE_MS;
        voiceServerMutes.set(key, mutedUntil);
        for (const [sid, participant] of entries) {
          participant.audio = false;
          participant.speakingLevel = 0;
          io.to(`voice:${channelId}`).emit("voice:audio-changed", { socketId: sid, userId, audio: false });
          io.to(`voice:${channelId}`).emit("voice:audio-level", { socketId: sid, userId, level: 0 });
          io.to(`voice-list:${channelId}`).emit("voice:audio-level", { socketId: sid, userId, level: 0 });
        }
        broadcastVoiceState(channelId);
        return { present: true, mutedUntil };
      }
      return { present };
    } finally {
      release();
    }
  }
  global._applyVoiceModeration = applyVoiceModeration;

  // 2026-11-24 0541 #14: 200msスロットルで弾かれた toggle の trailing 送信。
  // channelId ごとにタイマーを1つだけ持つ (連打しても trailing は1回)。
  // 即時ブロードキャストが走った時点で最新状態は送り済みのため、保留中の
  // trailing は取り消してよい (cancelTrailingBroadcastVoiceState)。
  const voiceTrailingBroadcastTimers = new Map(); // channelId -> タイマー
  // 2026-12-13 連続スイープ 2141 #44: voice:audio-level の全体状態配信は
  // チャンネル単位で最大 5回/秒に集約する (従来は参加者ごとに 200ms
  // 間隔で配信し、25人で 125回/秒に増幅した)。trailing 配信も同じ
  // 時刻を更新し、直後の audio-level が重ねて配信しないようにする。
  const voiceAudioLevelBroadcastAt = new Map(); // channelId -> 最終配信時刻
  function scheduleTrailingBroadcastVoiceState(channelId) {
    if (voiceTrailingBroadcastTimers.has(channelId)) return;
    const t = setTimeout(() => {
      voiceTrailingBroadcastTimers.delete(channelId);
      voiceAudioLevelBroadcastAt.set(channelId, Date.now());
      broadcastVoiceState(channelId);
    }, 200);
    if (t.unref) t.unref();
    voiceTrailingBroadcastTimers.set(channelId, t);
  }
  function cancelTrailingBroadcastVoiceState(channelId) {
    const t = voiceTrailingBroadcastTimers.get(channelId);
    if (t) {
      clearTimeout(t);
      voiceTrailingBroadcastTimers.delete(channelId);
    }
  }

  // 2026-12-07 blitz J班 #16: DM通話の状態シグナル (call:screen-share /
  // call:video / call:audio) の trailing 再送。voice 側の
  // scheduleTrailingBroadcastVoiceState と同じ考え方だが、DM側は参加者状態を
  // サーバーで保持しない (中継のみ) ため、弾かれた最新のペイロードを
  // ソケットごとに保持して 200ms 後に1回だけ送り直す。kind ごとに
  // タイマーは1つ (連打しても trailing は1回、ペイロードは最新に上書き)。
  // 即時送信が走った時点で最新状態は送り済みのため、保留中の trailing は
  // 取り消す (cancelTrailingCallSignal)。タイマー発火時に通話部屋に
  // いなければ送らない (抜けた後・別通話へ移った後の誤送信を防ぐ)。
  function scheduleTrailingCallSignal(socket, kind, callId, payload) {
    if (!socket.data._trailingCallSignals) socket.data._trailingCallSignals = {};
    const pending = socket.data._trailingCallSignals[kind];
    if (pending) {
      // タイマーは既存の1本を使い回し、ペイロードだけ最新に差し替える。
      pending.callId = callId;
      pending.payload = payload;
      return;
    }
    const entry = { callId, payload, timer: null };
    entry.timer = setTimeout(() => {
      if (socket.data._trailingCallSignals?.[kind] === entry) delete socket.data._trailingCallSignals[kind];
      const room = callRooms.get(entry.callId);
      if (!room?.has(socket.id)) return;
      socket.to(`call:${entry.callId}`).emit(`call:${kind}`, { ...entry.payload, fromSocketId: socket.id, userId: socket.data.userId });
    }, 200);
    if (entry.timer.unref) entry.timer.unref();
    socket.data._trailingCallSignals[kind] = entry;
  }
  function cancelTrailingCallSignal(socket, kind) {
    const pending = socket.data._trailingCallSignals?.[kind];
    if (pending) {
      clearTimeout(pending.timer);
      delete socket.data._trailingCallSignals[kind];
    }
  }
  function cancelAllTrailingCallSignals(socket) {
    const pending = socket.data._trailingCallSignals;
    if (!pending) return;
    for (const kind of Object.keys(pending)) cancelTrailingCallSignal(socket, kind);
  }

  // [2141-group-block-helpers-begin]
  // 2026-12-14 連続スイープ 2141 #1: ブロック関係 (双方向) の共通判定。
  // DB エラー時は fail-closed: blockedUserIdsFor は null、isBlockedPair は
  // true を返す (取得失敗でブロック相手を通さない)。
  async function blockedUserIdsFor(userId) {
    try {
      const rows = await prisma.block.findMany({
        where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
        select: { blockerId: true, blockedId: true },
      });
      return new Set(rows.map((r) => (r.blockerId === userId ? r.blockedId : r.blockerId)));
    } catch {
      return null;
    }
  }
  async function isBlockedPair(a, b) {
    if (!a || !b || a === b) return false;
    try {
      const row = await prisma.block.findFirst({
        where: { OR: [{ blockerId: a, blockedId: b }, { blockerId: b, blockedId: a }] },
        select: { id: true },
      });
      return !!row;
    } catch {
      return true;
    }
  }
  // 参加者同士のブロック行を1クエリで取る (受信者ごとの除外用)。
  // DB エラー時は null (呼び出し側が fail-closed で空/本人だけにする)。
  async function blockRowsAmong(userIds) {
    const ids = [...new Set(userIds.filter(Boolean))];
    if (ids.length === 0) return [];
    try {
      return await prisma.block.findMany({
        where: { OR: [{ blockerId: { in: ids } }, { blockedId: { in: ids } }] },
        select: { blockerId: true, blockedId: true },
      });
    } catch {
      return null;
    }
  }
  function isBlockedPairInRows(rows, a, b) {
    if (!a || !b || a === b) return false;
    return rows.some(
      (r) => (r.blockerId === a && r.blockedId === b) || (r.blockerId === b && r.blockedId === a),
    );
  }
  // グループ通話部屋に userId とブロック関係の参加者がいるか。
  // true=いる / false=いない / null=DBエラー (join 側は fail-closed で拒否)。
  // onlyEarlierPeers 時は自分より先に参加した相手だけ見る (同時 join の
  // 競合で後から入った側だけを分離するため。_joinedAt 無しは先行扱い)。
  async function groupCallHasBlockedPeer(userId, channelId, opts = {}) {
    const room = voiceRooms.get(channelId);
    if (!room || room.size === 0) return false;
    let selfJoinedAt = null;
    if (opts.onlyEarlierPeers) {
      const self = opts.socketId ? room.get(opts.socketId) : null;
      if (!self) return false;
      selfJoinedAt = typeof self._joinedAt === "number" ? self._joinedAt : null;
    }
    const otherIds = [...new Set(
      Array.from(room.values())
        .filter((p) => p.userId !== userId)
        .filter((p) => !opts.onlyEarlierPeers || selfJoinedAt === null ||
          typeof p._joinedAt !== "number" || p._joinedAt < selfJoinedAt)
        .map((p) => p.userId),
    )];
    if (otherIds.length === 0) return false;
    const blockedIds = await blockedUserIdsFor(userId);
    if (!blockedIds) return null;
    return otherIds.some((id) => blockedIds.has(id));
  }
  // 通話中にブロックされた場合の分離: 同じグループ通話に両者がいたら
  // ブロックした側を退出させる (ブロックされた側を追い出すとブロックが
  // 相手に伝わり、制裁にもなるため。ブロックした側は再参加も join 側の
  // 双方向確認で弾かれる)。ブロック API のコミット後に呼ぶ。
  async function separateBlockedGroupCall(blockerId, blockedId) {
    if (!blockerId || !blockedId || blockerId === blockedId) return 0;
    let evicted = 0;
    for (const channelId of Array.from(voiceRooms.keys())) {
      if (!channelId.startsWith("group:")) continue;
      const room = voiceRooms.get(channelId);
      if (!room) continue;
      const userIds = new Set(Array.from(room.values()).map((p) => p.userId));
      if (userIds.has(blockerId) && userIds.has(blockedId)) {
        evicted += evictUserFromVoiceChannel(blockerId, channelId, { reason: "blocked" });
      }
    }
    return evicted;
  }
  global._separateBlockedGroupCall = separateBlockedGroupCall;
  // [2141-group-block-helpers-end]

  // 2141 #1: 非同期の受信者別配信が古い状態で上書きしないよう連番で守る。
  const groupVoiceStateSeq = new Map(); // channelId -> 連番
  const groupCallStateSeq = new Map(); // groupId -> 連番
  async function broadcastGroupVoiceState(channelId) {
    const seq = (groupVoiceStateSeq.get(channelId) || 0) + 1;
    groupVoiceStateSeq.set(channelId, seq);
    const room = voiceRooms.get(channelId);
    const participants = room ? Array.from(room.values()).map(publicVoiceParticipant) : [];
    if (participants.length === 0) {
      io.to(`voice:${channelId}`).emit("voice:state", { channelId, participants });
      io.to(`voice-list:${channelId}`).emit("voice:state", { channelId, participants });
      return;
    }
    const rows = await blockRowsAmong(participants.map((p) => p.userId));
    const socketLists = await Promise.all([
      io.in(`voice:${channelId}`).fetchSockets().catch(() => null),
      io.in(`voice-list:${channelId}`).fetchSockets().catch(() => null),
    ]);
    if (groupVoiceStateSeq.get(channelId) !== seq) return;
    if (!socketLists[0] || !socketLists[1]) {
      io.to(`voice:${channelId}`).emit("voice:state", { channelId, participants: [] });
      io.to(`voice-list:${channelId}`).emit("voice:state", { channelId, participants: [] });
      return;
    }
    const seen = new Set();
    for (const fetched of [...socketLists[0], ...socketLists[1]]) {
      if (seen.has(fetched.id)) continue;
      seen.add(fetched.id);
      const recipientId = fetched.data?.userId;
      const visible = participants.filter(
        (p) => p.userId === recipientId ||
          (rows !== null && recipientId && !isBlockedPairInRows(rows, recipientId, p.userId)),
      );
      io.to(fetched.id).emit("voice:state", { channelId, participants: visible });
    }
  }

  // グループ通話の参加状態をグループの部屋へ知らせる（通話中バナー用）。
  // 2141 #1: 受信者ごとにブロック関係の参加者を除外する。DB エラー時は
  // fail-closed で空一覧を送る (古いバナーにブロック相手を残さない)。
  async function broadcastGroupCallState(channelId) {
    if (typeof channelId !== "string") return;
    if (!channelId.startsWith("group:")) return;
    const groupId = channelId.slice(6);
    const seq = (groupCallStateSeq.get(groupId) || 0) + 1;
    groupCallStateSeq.set(groupId, seq);
    const room = voiceRooms.get(channelId);
    const participants = room
      ? Array.from(room.values()).map((p) => ({ userId: p.userId, displayName: p.displayName, avatarUrl: p.avatarUrl }))
      : [];
    if (participants.length === 0) {
      io.to(`group:${groupId}`).emit("group:call-state", { groupId, participants });
      maybeNotifyGroupCallEnded(groupId);
      return;
    }
    const rows = await blockRowsAmong(participants.map((p) => p.userId));
    const sockets = await io.in(`group:${groupId}`).fetchSockets().catch(() => null);
    if (groupCallStateSeq.get(groupId) !== seq) return;
    if (rows === null || !sockets) {
      io.to(`group:${groupId}`).emit("group:call-state", { groupId, participants: [] });
      return;
    }
    for (const fetched of sockets) {
      const recipientId = fetched.data?.userId;
      const visible = participants.filter(
        (p) => p.userId === recipientId ||
          (recipientId && !isBlockedPairInRows(rows, recipientId, p.userId)),
      );
      io.to(fetched.id).emit("group:call-state", { groupId, participants: visible });
    }
  }
  global._broadcastGroupCallState = broadcastGroupCallState;

  // 2026-12-07 blitz J班 #20: グループ通話の開始通知。部屋が空→1人目に
  // なったときだけ、開始した本人以外の全メンバーへ送る (voice:join 末尾から呼ぶ)。
  // GroupMember.notifyLevel を尊重する: "none" は完全ミュート (何も送らない)、
  // "mentions" は開始イベントだけ (通話開始はメンションではないため通知行は
  // 作らない)、"all" は開始イベント＋通知行＋ notification:new
  // (既存の通知バッジ／OS通知／一覧の経路へ載せる。受信側の表示は
  // RealtimeConnector.tsx・notifications/page.tsx の group_call_started
  // 対応で受ける)。DND (取り込み中) はクライアント側の notification:new
  // ハンドラが muted() で OS通知・バナー・効果音を抑えるため、サーバー側では
  // 見ない。着信音 (ループするリング) は鳴らさない — 鳴らすには
  // GlobalCallManager 相当の受信側＋複数人・DND の扱いの設計が要るため
  // 本ラウンドの範囲外とし、残課題として報告する。
  // 再接続フラップで開始通知が連発しないよう、同一グループは 60 秒に1回まで。
  const groupCallStartNotifiedAt = new Map(); // groupId -> 最終開始通知時刻
  async function notifyGroupCallStarted(channelId, starter) {
    try {
      const groupId = channelId.slice(6);
      const now = Date.now();
      // 2026-12-12 連続スイープ 0541 通話 #10: 60秒スロットル中も
      // group:call-started のイベント自体は送り続ける。抑えるのは通知行
      // （＋ notification:new）の作成だけ。従来の早期 return だと通話再開
      // 時の開始イベントが出ず、DM一覧の通話中バッジの復活が active-calls
      // の30秒ポーリングまで遅れた。スロットル時刻は通知を出したときだけ
      // 進める（抑制中に進めると通知の間隔が延びる）。
      const throttled = now - (groupCallStartNotifiedAt.get(groupId) || 0) < 60 * 1000;
      // 2026-12-07 連続スイープ 0541 #8: 終了時の参加者判定のため進行中の
      // 記録だけは残す（スロットル中もここは走らせる）。
      const callEntry = ensureGroupCallInProgress(groupId, starter);
      const conversation = await prisma.groupConversation.findUnique({
        where: { id: groupId },
        select: { id: true, name: true, members: { select: { userId: true, notifyLevel: true } } },
      }).catch(() => null);
      if (!conversation) return;
      // 2026-12-11 連続スイープ 0541 グループ #8: スロットル時刻は会話の
      // 存在確認の後に設定する。従来は DB 取得より先に設定していたため、
      // 取得失敗／会話なしで return してもスロットルが残り、60秒以内の
      // 再参加で開始通知が出なかった。通知ループの前（＝存在確認の直後）
      // に置くことで、連発防止の役割は保つ。
      // スロットル中は時刻を進めない（通知の60秒間隔は最後の通知起点で測る）。
      if (!throttled) {
        groupCallStartNotifiedAt.set(groupId, now);
        if (groupCallStartNotifiedAt.size > 1000) {
          for (const [gid, t] of groupCallStartNotifiedAt) {
            if (now - t >= 60 * 1000) groupCallStartNotifiedAt.delete(gid);
          }
        }
      }
      const groupName = conversation.name || "グループ";
      const starterName = starter.displayName || starter.name || "だれか";
      // 2026-12-08 連続スイープ 0741 #3: グループ通知をOFFにしている
      // メンバーには通話開始の通知行を作らない（notifyPrefs の
      // group_call_started → notifyGroups と同じ括り。server.js からは
      // TS の shouldNotify を require できないため、notifyGroups を直読みする）。
      // 「group:call-started」イベント自体は送り続ける（グループ画面内の
      // 通話中表示用で、通知レベルに関わらず送る従来の扱い）。
      const prefRows = await prisma.user.findMany({
        where: { id: { in: (conversation.members || []).map((m) => m.userId) } },
        select: { id: true, notifyGroups: true },
      }).catch(() => []);
      const groupsOff = new Set(prefRows.filter((u) => u.notifyGroups === false).map((u) => u.id));
      // 2026-12-09 連続スイープ 2141 #4 [Low]: 開始者とブロック関係にある
      // メンバーには通話開始の通知も開始イベントも送らない（グループ送信
      // POST と同じ双方向ブロック確認。ブロックの趣旨は相手の存在を意識
      // させないことのため、通知行だけでなくイベント自体も送らない）。
      const callBlocks = await prisma.block.findMany({
        where: {
          OR: [
            { blockerId: starter.userId, blockedId: { in: (conversation.members || []).map((m) => m.userId) } },
            { blockerId: { in: (conversation.members || []).map((m) => m.userId) }, blockedId: starter.userId },
          ],
        },
        select: { blockerId: true, blockedId: true },
      }).catch(() => []);
      const blockedByStarter = new Set(callBlocks.map((b) => (b.blockerId === starter.userId ? b.blockedId : b.blockerId)));
      // 2026-12-12 連続スイープ 2341 #33: 開始者をミュートしている
      // メンバーには通話開始の通知行・バナー・Web Push を送らない
      // (グループメッセージ通知と同じ扱い。group:call-started の
      // ライブ状態イベント自体は従来通り送る)。
      const callMutes = await prisma.mute.findMany({
        where: { muterId: { in: (conversation.members || []).map((m) => m.userId) }, mutedId: starter.userId },
        select: { muterId: true },
      }).catch(() => []);
      const mutedStarter = new Set(callMutes.map((m) => m.muterId));
      const room = voiceRooms.get(channelId);
      const participants = room
        ? Array.from(room.values()).map((p) => ({ userId: p.userId, displayName: p.displayName, avatarUrl: p.avatarUrl }))
        : [];
      // 2026-12-15 連続スイープ 0541 #9: participants は受信者ごとに
      // ブロック関係の参加者を除外する (broadcastGroupCallState と同型)。
      // 従来は開始者との関係だけ見て全受信者に同じ一覧を送っていたため、
      // DB 照会中に参加したブロック相手が開始イベントに含まれていた。
      // DB エラー時は fail-closed で本人以外を出さない。
      const participantBlockRows = await blockRowsAmong([
        ...(conversation.members || []).map((m) => m.userId),
        ...participants.map((p) => p.userId),
      ]);
      // 2026-12-13 連続スイープ 0541 #21: 開始通知は非同期のため、DB 照会の
      // 間に通話が終了していると「終了しました」の後に「開始しました」
      // 通知・Web Push が届き未読に残った。配信直前に進行中記録が同一
      // 世代で、部屋が空でないことを確認する (終了・再開始で世代が
      // 変わっていたら送らない)。
      const stillOngoing = () =>
        groupCallInProgress.get(groupId) === callEntry &&
        (voiceRooms.get(channelId)?.size || 0) > 0;
      if (!stillOngoing()) return;
      const preview = `${starterName}さんがグループ通話を開始しました`;
      // 2026-12-12 連続スイープ 1541 #5: Web Push の宛先は通知行と
      // 同じ範囲 (スロットル・通知レベル・グループ通知OFF・ブロックを
      // 通過したメンバー) にし、ループ後にまとめて送る。
      const callPushUserIds = [];
      for (const member of conversation.members || []) {
        // 通知行作成の await の間に終了したら残りを送らない (0541 #21)。
        // 2026-12-14 連続スイープ 2341 #11: return ではなく break にし、
        // 既に作成済みの開始行の Web Push (ループ後の postCallPush) を
        // 送ってから抜ける (終了側 2341 #21 と同形)。従来は途中終了で
        // 作成済み分まで Push が欠落していた。残りへの開始イベントは
        // 終了済みのため送らない (group:call-ended が届く)。
        if (!stillOngoing()) break;
        if (!member.userId || member.userId === starter.userId) continue;
        // 2026-12-09 連続スイープ 2141 #4: 開始者とブロック関係のメンバーは除外。
        if (blockedByStarter.has(member.userId)) continue;
        // "none" はミュート: 通知行も開始イベントも送らない。
        if (member.notifyLevel === "none") continue;
        // 開始イベントは通知レベルに関わらず送る (将来の受信側が
        // グループ画面外でも通話中表示を出せるようにする。現行の
        // クライアントはまだ購読していない)。
        io.to(`user:${member.userId}`).emit("group:call-started", {
          groupId,
          startedBy: starter.userId,
          startedByName: starterName,
          startedByAvatarUrl: starter.avatarUrl || null,
          participants: participants.filter(
            (p) => p.userId === member.userId ||
              (participantBlockRows !== null && !isBlockedPairInRows(participantBlockRows, member.userId, p.userId)),
          ),
        });
        // 2026-12-12 連続スイープ 0541 通話 #10: スロットル中は通知行を
        // 作らない（開始イベント自体は上で送り済み）。
        if (throttled) continue;
        // "mentions" は通話開始では通知しない (メンションではないため)。
        if (member.notifyLevel === "mentions") continue;
        // 2026-12-08 連続スイープ 0741 #3: グループ通知OFFのメンバーには
        // 通知行を作らない（上の groupsOff 参照）。
        if (groupsOff.has(member.userId)) continue;
        // 2026-12-12 連続スイープ 2341 #33: 開始者をミュート中の
        // メンバーにも通知行を作らない（上の mutedStarter 参照）。
        if (mutedStarter.has(member.userId)) continue;
        // "all": 通知行を作り、既存の notification:new 経路で届ける
        // (pushNotification と同じペイロード形。server.js からは
        // realtimeNotify.ts を require できないため直書きする)。
        const startedRow = await prisma.notification.create({
          data: {
            type: "group_call_started",
            recipientId: member.userId,
            actorId: starter.userId,
            entityId: groupId,
            contextLabel: groupName,
            preview,
          },
        }).catch(() => null);
        // 2026-12-13 連続スイープ 2341 #21: 行作成の await 中に通話が
        // 終了すると、終了側の掃除 (deleteMany) をすり抜けた開始行が
        // 未読に残り、その後に「開始しました」バナーも届いていた。
        // 作成後に再確認し、終わっていたら作った行を消して抜ける。
        if (!stillOngoing()) {
          if (startedRow?.id) {
            await prisma.notification.deleteMany({ where: { id: startedRow.id } }).catch(() => {});
          }
          if (global._invalidateNotificationCountCache) global._invalidateNotificationCountCache(member.userId);
          io.to(`user:${member.userId}`).emit("unread:changed", { kind: "notifications" });
          // 2026-12-14 連続スイープ 2341 #11: この行は消したが、
          // 作成済み分の Push はループ後に出すため break で抜ける。
          break;
        }
        // 2026-12-15 連続スイープ 0741 #14: 通知行の作成に失敗した
        // 相手にはバナー・Web Push も送らない (従来は行が無いのに
        // バナーと Push だけ届き、一覧・バッジと食い違っていた)。
        if (!startedRow?.id) continue;
        // 2026-12-13 連続スイープ 0741 #23: 直書き作成でもバッジ
        // 件数キャッシュを捨てる (フックは notificationCountCache.ts)。
        if (global._invalidateNotificationCountCache) global._invalidateNotificationCountCache(member.userId);
        // 0541 #21: 開始行が作れた相手だけ終了通知の対象にする。
        callEntry.startNotifiedUserIds.add(member.userId);
        callPushUserIds.push(member.userId);
        io.to(`user:${member.userId}`).emit("notification:new", {
          type: "group_call_started",
          actorId: starter.userId,
          actor: { id: starter.userId, username: starter.name || null, displayName: starterName, avatarUrl: starter.avatarUrl || null },
          entityId: groupId,
          contextLabel: groupName,
          preview,
          createdAt: new Date().toISOString(),
          read: false,
        });
      }
      // 2026-12-14 連続スイープ 2341 #11: 途中終了 (break) でも
      // 作成済み開始行の Push は出す。従来は stillOngoing の再確認で
      // return し、行とバナーは届いたのに Push だけ欠落していた。
      postCallPush(callPushUserIds, {
        title: starterName,
        body: preview,
        url: `/groups/${groupId}`,
        tag: `call-group-${groupId}`,
      });
    } catch (err) {
      process.stderr.write(`[error] notifyGroupCallStarted failed: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }

  // 2026-12-07 連続スイープ 0541 #8: 進行中のグループ通話の記録。
  // groupId -> { startedAt, starterId, starterName, participants: Set<userId> }
  // 終了時に「参加しなかったメンバー」を特定するために使う。サーバー再起動で
  // 消える (再起動中に終わった通話は終了通知なし。開始通知と同じ扱い)。
  const groupCallInProgress = new Map();
  function ensureGroupCallInProgress(groupId, starter) {
    let entry = groupCallInProgress.get(groupId);
    if (!entry) {
      entry = {
        startedAt: Date.now(),
        starterId: starter?.userId || null,
        starterName: starter?.displayName || starter?.name || "だれか",
        participants: new Set(),
        // 2026-12-15 連続スイープ 0541 #21: 開始通知行を実際に
        // 受け取ったメンバー。スロットルで開始通知が出なかった回は
        // 終了通知だけ届くことがないよう、終了側はこの集合で絞る。
        startNotifiedUserIds: new Set(),
      };
      groupCallInProgress.set(groupId, entry);
      if (groupCallInProgress.size > 1000) {
        const now = Date.now();
        for (const [gid, e] of groupCallInProgress) {
          if (now - e.startedAt >= 24 * 60 * 60 * 1000) groupCallInProgress.delete(gid);
        }
      }
    }
    // 現在の在室者を参加済みに加える (再接続フラップで開始通知が
    // 抑制された場合でも、既に通話中の人を参加済みとして扱う)。
    const room = voiceRooms.get(`group:${groupId}`);
    if (room) {
      for (const p of room.values()) {
        if (p?.userId) entry.participants.add(p.userId);
      }
    }
    return entry;
  }

  // 2026-12-07 連続スイープ 0541 #8: 部屋が空になったときの終了通知。
  // broadcastGroupCallState から呼ぶ (voice:leave / disconnect /
  // チャンネル移動 / 追い出しの全経路がここを通る)。キック／退出による
  // 追い出し (realtimeNotify.ts の pushGroupMemberRemoved) は server.js の
  // broadcastGroupCallState を通らないため、API ルート側から
  // global._notifyGroupCallEndedIfEmpty で同じ判定を呼べるように公開する。
  function maybeNotifyGroupCallEnded(groupId) {
    if (!groupId || !groupCallInProgress.has(groupId)) return;
    const room = voiceRooms.get(`group:${groupId}`);
    if (room && room.size > 0) return;
    void notifyGroupCallEnded(groupId);
  }
  async function notifyGroupCallEnded(groupId) {
    const entry = groupCallInProgress.get(groupId);
    if (!entry) return;
    // 先に消す (二重発火防止。通知作成に失敗しても再送しない)。
    groupCallInProgress.delete(groupId);
    // 2026-12-10 連続スイープ 1341 通話 #10: 終了処理の開始時刻。
    // 再参加があった場合、deleteMany の対象はこの時刻以前に作られた
    // 開始行だけにする (新通話の開始行を消さないための第2の防壁。
    // 第1は下の世代チェック: 再参加で新エントリができたら終了通知自体を出さない)。
    const endedAtMs = Date.now();
    try {
      const conversation = await prisma.groupConversation.findUnique({
        where: { id: groupId },
        select: { id: true, name: true, members: { select: { userId: true, notifyLevel: true } } },
      }).catch(() => null);
      if (!conversation) return;
      const groupName = conversation.name || "グループ";
      const starterName = entry.starterName || "だれか";
      const endedAt = new Date().toISOString();
      // 2026-12-10 連続スイープ 1341 通話 #10: 再参加チェック (世代トークン)。
      // 終了処理の await の隙間に誰かが入り直すと ensureGroupCallInProgress
      // が新エントリを作る。そのまま進むと新通話の開始行を deleteMany で
      // 消し、新参加者へ「終了しました」行を誤送する。新エントリがある
      // 場合は旧通話の終了通知を出さない (新通話の終了は新エントリ側の
      // 処理が担う)。
      if (groupCallInProgress.has(groupId)) return;
      // 2026-12-09 連続スイープ 2141 #4 [Low]: 開始者とブロック関係にある
      // メンバーには通話終了の通知も終了イベントも送らない（開始と同じ）。
      // starterId が無い場合はブロック確認をせず全員に送る（従来通り）。
      const endBlocks = entry.starterId
        ? await prisma.block.findMany({
            where: {
              OR: [
                { blockerId: entry.starterId, blockedId: { in: (conversation.members || []).map((m) => m.userId) } },
                { blockerId: { in: (conversation.members || []).map((m) => m.userId) }, blockedId: entry.starterId },
              ],
            },
            select: { blockerId: true, blockedId: true },
          }).catch(() => [])
        : [];
      const blockedByStarter = new Set(endBlocks.map((b) => (b.blockerId === entry.starterId ? b.blockedId : b.blockerId)));
      // 2026-12-10 連続スイープ 1341 通話 #10: 再参加チェック (世代トークン。上と同じ)。
      if (groupCallInProgress.has(groupId)) return;
      // 2026-12-10 連続スイープ 0741 #3: グループ通知をOFFにしている
      // メンバーには通話終了の通知行を作らない（開始側と同形。終了側は
      // 開始時の未読行を先に削除してから作り直すため、チェックが無いと
      // OFFの人にも終了のたびに新しい行＋ notification:new ＋バッジが
      // 出てしまう。server.js からは TS の shouldNotify を require
      // できないため、notifyGroups を直読みする）。
      const endPrefRows = await prisma.user.findMany({
        where: { id: { in: (conversation.members || []).map((m) => m.userId) } },
        select: { id: true, notifyGroups: true },
      }).catch(() => []);
      const groupsOff = new Set(endPrefRows.filter((u) => u.notifyGroups === false).map((u) => u.id));
      // 2026-12-12 連続スイープ 2341 #33: 開始者をミュートしている
      // メンバーには通話終了の通知行・バナーも送らない (開始側と
      // 同形。group:call-ended のライブ状態イベントは従来通り)。
      // starterId が無い場合はミュート確認をせず全員に送る。
      const endMutes = entry.starterId
        ? await prisma.mute.findMany({
            where: { muterId: { in: (conversation.members || []).map((m) => m.userId) }, mutedId: entry.starterId },
            select: { muterId: true },
          }).catch(() => [])
        : [];
      const mutedStarter = new Set(endMutes.map((m) => m.muterId));
      // 2026-12-10 連続スイープ 1341 通話 #10: 再参加チェック (世代トークン。上と同じ)。
      // ここが deleteMany 直前の最後の関門。ここを抜けた後は同期的に
      // deleteMany を呼ぶため、再参加が割り込む余地はない。
      if (groupCallInProgress.has(groupId)) return;
      // 2026-12-07 連続スイープ 2341 #11: 通話終了時に、開始時の未読
      // group_call_started 行を削除する（game_hosted の終了時削除と同形）。
      // 残すと終わった通話の「開始しました」行がバッジに残り続ける。
      // 終了を知らせる行は下のループで参加しなかった人にだけ作り直す。
      await prisma.notification.deleteMany({
        where: { type: "group_call_started", entityId: groupId, read: false, createdAt: { lte: new Date(endedAtMs) } },
      }).catch(() => {});
      // 削除した分のバッジを即更新する（参加した人には新規行が無いため）。
      // 2026-12-13 連続スイープ 0741 #23: unread:changed だけでは
      // 30秒キャッシュが古い件数を返し続けるためキャッシュも捨てる。
      for (const member of conversation.members || []) {
        if (!member.userId) continue;
        if (global._invalidateNotificationCountCache) global._invalidateNotificationCountCache(member.userId);
        io.to(`user:${member.userId}`).emit("unread:changed", { kind: "notifications" });
      }
      // 2026-12-10 連続スイープ 1541 #4: 終了は専用型 group_call_ended
      // で送る (従来は group_call_started を使い回し、一覧・バナー・OS通知
      // が全て「開始しました」と表示されていた)。開始時の未読行の deleteMany
      // (上) は group_call_started のまま (過去の開始行を消すため)。
      const preview = `${starterName}さんが開始したグループ通話が終了しました`;
      // 2026-12-13 連続スイープ 0741 #24: 終了通知も Web Push する
      // (開始と同じ call-push 経由。宛先は通知行と同じ範囲)。
      const endedPushUserIds = [];
      for (const member of conversation.members || []) {
        if (!member.userId) continue;
        // 2026-12-09 連続スイープ 2141 #4: 開始者とブロック関係のメンバーは除外。
        if (blockedByStarter.has(member.userId)) continue;
        // "none" は完全ミュート: 終了イベントも送らない (開始と同じ)。
        if (member.notifyLevel === "none") continue;
        // 2026-12-10 連続スイープ 1341 通話 #10: ループ中の再参加チェック。
        // 作成ループは await を挟むため、途中で入り直した人の分だけでも
        // 誤送しないよう、1人ごとに新エントリの有無を見てから送る。
        // 2026-12-13 連続スイープ 2341 #21: return ではなく break にし、
        // 既に作成済みの終了行の Web Push (ループ後の postCallPush) を
        // 送ってから抜ける。
        if (groupCallInProgress.has(groupId)) break;
        // 終了イベントは通知レベルに関わらず送る (開始と同じく、DM一覧の
        // 通話中バッジを消すためのライブ状態。通知行とは別経路)。
        // これが無いと "mentions" のメンバーのバッジが残り続ける。
        io.to(`user:${member.userId}`).emit("group:call-ended", { groupId, endedAt });
        // 通知行は "all" のみ (開始と同じ方針。通話終了はメンションでは
        // ないため "mentions" には行を作らない)。通話中に一度でも参加した
        // 人には不要なため除く。
        if (member.notifyLevel !== "all") continue;
        if (entry.participants.has(member.userId)) continue;
        // 0541 #21: スロットル等で開始通知を受けていない相手には
        // 終了通知行・バナー・Push を出さない (終了イベント自体は
        // 上で送信済みのため通話中バッジは消える)。
        if (!entry.startNotifiedUserIds?.has(member.userId)) continue;
        // 2026-12-10 連続スイープ 0741 #3: グループ通知OFFのメンバーには
        // 終了の通知行を作らない（開始側と同形）。group:call-ended
        // イベントは上の方で既に送っているため、通話中バッジの消去は
        // 従来通り行われる。
        if (groupsOff.has(member.userId)) continue;
        // 2026-12-12 連続スイープ 2341 #33: 開始者をミュート中の
        // メンバーにも終了の通知行を作らない（上の mutedStarter 参照）。
        if (mutedStarter.has(member.userId)) continue;
        const endedRow = await prisma.notification.create({
          data: {
            type: "group_call_ended",
            recipientId: member.userId,
            actorId: entry.starterId || null,
            entityId: groupId,
            contextLabel: groupName,
            preview,
          },
        }).catch(() => null);
        // 2026-12-13 連続スイープ 2341 #21: 行作成の await 中に再参加
        // して新通話が始まっていたら、旧通話の終了行は陳腐化している
        // ため消し、バナーも出さずに抜ける (作成済み分の Push は
        // ループ後の postCallPush で送る)。
        if (groupCallInProgress.has(groupId)) {
          if (endedRow?.id) {
            await prisma.notification.deleteMany({ where: { id: endedRow.id } }).catch(() => {});
          }
          if (global._invalidateNotificationCountCache) global._invalidateNotificationCountCache(member.userId);
          break;
        }
        // 2026-12-15 連続スイープ 0741 #14: 終了行の作成に失敗した
        // 相手にはバナー・Web Push も送らない (開始側と同形)。
        if (!endedRow?.id) continue;
        if (global._invalidateNotificationCountCache) global._invalidateNotificationCountCache(member.userId);
        endedPushUserIds.push(member.userId);
        io.to(`user:${member.userId}`).emit("notification:new", {
          type: "group_call_ended",
          actorId: entry.starterId || null,
          actor: { id: entry.starterId || null, username: null, displayName: starterName, avatarUrl: null },
          entityId: groupId,
          contextLabel: groupName,
          preview,
          createdAt: endedAt,
          read: false,
        });
      }
      postCallPush(endedPushUserIds, {
        title: starterName,
        body: preview,
        url: `/groups/${groupId}`,
        tag: `call-group-${groupId}`,
        type: "group_call_ended",
      });
    } catch (err) {
      process.stderr.write(`[error] notifyGroupCallEnded failed: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  global._notifyGroupCallEndedIfEmpty = (groupId) => {
    maybeNotifyGroupCallEnded(groupId);
  };

  // 2026-12-13 連続スイープ 0541 #1: サーバーキック／BAN／退出／
  // タイムアウト時に、対象ユーザーをそのサーバーの全ボイス部屋と
  // voice-list: 購読から追い出す共通関数。従来はタイムアウト時のみ
  // ボイス部屋から追い出し、キック／BAN／退出後も聞く・話す・画面共有が
  // 無期限に続き、voice-list: 購読から参加者・ミュート／カメラ／共有／
  // 発言レベルが届き続けた (グループ側 pushGroupMemberRemoved には
  // 追い出しがあったのにサーバー側に無かった)。
  // scope="server" (キック／BAN／退出): server: / channel: 部屋からも外す。
  // scope="voice" (タイムアウト): メンバーのままなのでテキスト側の部屋は
  // 残し、ボイス部屋と voice-list: 購読だけ外す。
  // voice:join の最終確認〜挿入と同じユーザー単位ロックを取り、参加処理と
  // 競合しても追い出しが後勝ちする (0541 #8 の TOCTOU 対策)。
  // API ルートからは realtimeNotify.ts の pushServerMemberRemoved 経由、
  // タイムアウトは従来通り global._evictTimedOutVoiceUser 経由で呼ぶ。
  async function evictServerVoiceUser(userId, serverId, opts = {}) {
    if (!userId || !serverId) return 0;
    const release = await acquireVoiceUserLock(userId);
    try {
      const channels = await prisma.channel.findMany({
        where: { serverId },
        select: { id: true, type: true },
      }).catch(() => []);
      const voiceChannelIds = channels
        .filter((c) => c.type === "voice" || c.type === "stage")
        .map((c) => c.id);
      let evicted = 0;
      for (const channelId of voiceChannelIds) {
        evicted += evictUserFromVoiceChannel(userId, channelId, {
          reason: opts.reason || "removed",
          timeoutUntil: opts.timeoutUntil,
        });
        // 切断猶予タイマー・再接続免除記録も消す (追い出し後の免除付き
        // 再参加と、ゴーストの peer-left 二重送信を防ぐ)。
        const timerKey = `${channelId}:${userId}`;
        const timer = voicePeerLeftTimers.get(timerKey);
        if (timer) { clearTimeout(timer); voicePeerLeftTimers.delete(timerKey); }
        voiceRejoinGrace.delete(timerKey);
        voiceRejoinExemptionUsed.delete(timerKey);
      }
      // 本人の全ソケットから購読・部屋を外す (voice-list: は全チャンネル分。
      // 購読はボイス以外でも join できてしまうため型で絞らない)。
      const sockets = await io.in(`user:${userId}`).fetchSockets().catch(() => []);
      for (const fetched of sockets) {
        const live = io.sockets.sockets.get(fetched.id);
        if (!live) continue;
        for (const channel of channels) {
          live.leave(`voice-list:${channel.id}`);
          if (opts.scope !== "voice") live.leave(`channel:${channel.id}`);
        }
        if (opts.scope !== "voice") live.leave(`server:${serverId}`);
        if (live.data && voiceChannelIds.includes(live.data.voiceChannelId)) {
          live.data.voiceChannelId = null;
          live.data.voiceCanSpeak = false;
        }
      }
      return evicted;
    } catch (err) {
      process.stderr.write(`[error] evictServerVoiceUser failed: ${err instanceof Error ? err.message : String(err)}\n`);
      return 0;
    } finally {
      release();
    }
  }
  global._evictServerVoiceUser = evictServerVoiceUser;

  // 日次 2026-11-24 #2 (a): タイムアウト付与時に通話中の対象者を追い出す。
  // 2026-12-13 0541 #1: voice-list: 購読の掃除も含む共通関数へ寄せた
  // (従来は購読が残り、タイムアウト後も参加者情報が届き続けた)。
  function evictTimedOutVoiceUser(userId, serverId, timeoutUntil) {
    return evictServerVoiceUser(userId, serverId, { reason: "timeout", timeoutUntil, scope: "voice" });
  }
  global._evictTimedOutVoiceUser = evictTimedOutVoiceUser;

  // 2026-12-13 連続スイープ 0541 #1: プライベート権限の剥奪・ロール変更後に
  // 閲覧権を失った人を、ボイス部屋・voice-list: 購読・channel: 部屋から
  // 追い出す再確認スイープ。チャンネル権限 PATCH・ロール外し・ロール
  // 編集／削除の各ルートから realtimeNotify.ts の
  // recheckServerVoiceAccess 経由で呼ぶ (fire-and-forget)。
  // 候補は非公開チャンネルとボイス／ステージの在室者・購読者だけに絞り、
  // ユーザー単位ロックの中で canJoinChannel を再確認してから追い出す
  // (voice:join の挿入と競合しても後勝ちする)。
  async function recheckServerVoiceAccess(serverId, attempt = 0) {
    if (!serverId) return 0;
    let evicted = 0;
    let hadFailure = false;
    try {
      const channels = await prisma.channel.findMany({
        where: { serverId, OR: [{ isPrivate: true }, { type: { in: ["voice", "stage"] } }] },
        select: { id: true, type: true },
      }).catch(() => null);
      // 2026-12-16 連続スイープ 0541 #9: DB例外を空配列に潰して無言終了
      // しない。失敗時は遅延リトライし、権限剥奪の追い出しを完遂する。
      if (!channels) {
        if (attempt < 3) {
          const t = setTimeout(() => { void recheckServerVoiceAccess(serverId, attempt + 1); }, 5000 * (attempt + 1));
          if (t.unref) t.unref();
        }
        return 0;
      }
      for (const channel of channels) {
        const candidateIds = new Set();
        const room = voiceRooms.get(channel.id);
        if (room) for (const participant of room.values()) candidateIds.add(participant.userId);
        // 2141 #5: join/subscribe 処理中も候補に含める (ロックで挿入を待つ)。
        for (const uid of voiceAccessInFlightUserIds(channel.id)) candidateIds.add(uid);
        for (const roomName of [`voice-list:${channel.id}`, `channel:${channel.id}`]) {
          const sockets = await io.in(roomName).fetchSockets().catch(() => []);
          for (const s of sockets) if (s.data?.userId) candidateIds.add(s.data.userId);
        }
        for (const userId of candidateIds) {
          const release = await acquireVoiceUserLock(userId);
          try {
            const allowed = await canJoinChannel(userId, channel.id);
            const isVoice = channel.type === "voice" || channel.type === "stage";
            if (!allowed) {
              if (isVoice) evicted += evictUserFromVoiceChannel(userId, channel.id, { reason: "removed" });
              const sockets = await io.in(`user:${userId}`).fetchSockets().catch(() => []);
              for (const fetched of sockets) {
                const live = io.sockets.sockets.get(fetched.id);
                if (!live) continue;
                live.leave(`voice-list:${channel.id}`);
                live.leave(`channel:${channel.id}`);
              }
            } else if (isVoice && (await isTimedOutInServer(userId, serverId))) {
              evicted += evictUserFromVoiceChannel(userId, channel.id, { reason: "timeout" });
              const sockets = await io.in(`user:${userId}`).fetchSockets().catch(() => []);
              for (const fetched of sockets) {
                const live = io.sockets.sockets.get(fetched.id);
                if (live) live.leave(`voice-list:${channel.id}`);
              }
            } else if (channel.type === "stage") {
              // 2026-12-13 1341 #6: ロール剥奪・オーナー譲渡でステージ
              // 発言権を失っても、閲覧権が残ると追い出されず話し続けられた。
              // 在室者について canSpeak を再計算し、キャッシュ
              // (socket.data.voiceCanSpeak) を同期したうえで、発言不可なら
              // audio/video/screenSharing を強制 OFF して配信する。
              const stageRoom = voiceRooms.get(channel.id);
              const entries = stageRoom
                ? Array.from(stageRoom.entries()).filter(([, p]) => p.userId === userId)
                : [];
              if (entries.length > 0) {
                const canSpeak = await canSpeakInVoiceChannel(userId, channel.id);
                let changed = false;
                for (const [sid, participant] of entries) {
                  const live = io.sockets.sockets.get(sid);
                  if (live?.data) live.data.voiceCanSpeak = canSpeak;
                  // 2141 #2: 受信側トラック破棄の判定用に participant へも同期する。
                  if (participant.canSpeak !== canSpeak) changed = true;
                  participant.canSpeak = canSpeak;
                  participant._canSpeakCacheValue = canSpeak;
                  participant._canSpeakCacheAt = Date.now();
                  if (!canSpeak && (participant.audio || participant.video || participant.screenSharing)) {
                    participant.audio = false;
                    participant.video = false;
                    participant.screenSharing = false;
                    participant.speakingLevel = 0;
                    changed = true;
                    io.to(`voice:${channel.id}`).emit("voice:audio-changed", { socketId: sid, userId, audio: false });
                    io.to(`voice:${channel.id}`).emit("voice:audio-level", { socketId: sid, userId, level: 0 });
                    io.to(`voice-list:${channel.id}`).emit("voice:audio-level", { socketId: sid, userId, level: 0 });
                  }
                }
                if (changed) broadcastVoiceState(channel.id);
              }
            }
          } catch (err) {
            // 2026-12-14 連続スイープ 2141 #13: 1人のDB例外でスイープ
            // 全体を止めない。対象者は次回トリガーで再確認する。
            hadFailure = true;
            process.stderr.write(`[error] recheckServerVoiceAccess user failed: ${err instanceof Error ? err.message : String(err)}\n`);
          } finally {
            release();
          }
        }
      }
    } catch (err) {
      hadFailure = true;
      process.stderr.write(`[error] recheckServerVoiceAccess failed: ${err instanceof Error ? err.message : String(err)}\n`);
    }
    if (hadFailure && attempt < 3) {
      const t = setTimeout(() => { void recheckServerVoiceAccess(serverId, attempt + 1); }, 5000 * (attempt + 1));
      if (t.unref) t.unref();
    }
    return evicted;
  }
  global._recheckServerVoiceAccess = recheckServerVoiceAccess;

  // 日次 2026-12-08 #2: ボイス／ステージチャンネル削除時に通話中の参加者全員を
  // 追い出す。チャンネル DELETE ルートから global._evictVoiceChannel 経由で呼ぶ。
  // 参加者のクライアントは voice:join-denied (reason=channel-deleted) を受け、
  // useVoiceChannel の onJoinDenied がマイクを止めて通話から抜ける
  // （VoiceCallContext の app:voice-join-denied 経由で target も消える）。
  // 2026-12-13 0541 #1/#8: 削除済みチャンネルの墓標を同期で立て、進行中の
  // voice:join が挿入直前チェックで弾けるようにする。参加者の追い出しは
  // ユーザー単位ロック経由 (join 挿入との競合対策)、voice-list: / channel:
  // 購読も掃除する。
  const deletedVoiceChannels = new Set();
  function evictVoiceChannel(channelId) {
    try {
      if (!channelId) return 0;
      deletedVoiceChannels.add(channelId);
      const tombstoneTimer = setTimeout(() => deletedVoiceChannels.delete(channelId), 60 * 1000);
      if (tombstoneTimer.unref) tombstoneTimer.unref();
      const room = voiceRooms.get(channelId);
      // 2026-12-13 連続スイープ 2141 #6: join 処理中の新規参加者も
      // 追い出し対象に含める (開始時点スナップショットだけでは
      // 取りこぼして削除済みチャンネルにゴーストが残った)。
      const participantIds = Array.from(new Set([
        ...(room ? Array.from(room.values()).map((p) => p.userId) : []),
        ...voiceAccessInFlightUserIds(channelId),
      ]));
      void (async () => {
        let evicted = 0;
        const evictOne = async (userId) => {
          const release = await acquireVoiceUserLock(userId);
          try {
            evicted += evictUserFromVoiceChannel(userId, channelId, { reason: "channel-deleted" });
            const timerKey = `${channelId}:${userId}`;
            const timer = voicePeerLeftTimers.get(timerKey);
            if (timer) { clearTimeout(timer); voicePeerLeftTimers.delete(timerKey); }
            voiceRejoinGrace.delete(timerKey);
            voiceRejoinExemptionUsed.delete(timerKey);
          } finally {
            release();
          }
        };
        for (const userId of participantIds) await evictOne(userId);
        // 2141 #6: 追い出し中に挿入された残りも拾い、最後に voiceRooms
        // エントリ自体を消す (削除済みチャンネルにゴーストを残さない)。
        const remainingRoom = voiceRooms.get(channelId);
        if (remainingRoom && remainingRoom.size > 0) {
          const remainingIds = Array.from(new Set(Array.from(remainingRoom.values()).map((p) => p.userId)));
          for (const userId of remainingIds) await evictOne(userId);
        }
        voiceRooms.delete(channelId);
        for (const roomName of [`voice-list:${channelId}`, `channel:${channelId}`, `voice:${channelId}`]) {
          const sockets = await io.in(roomName).fetchSockets().catch(() => []);
          for (const fetched of sockets) {
            const live = io.sockets.sockets.get(fetched.id);
            if (live) live.leave(roomName);
          }
        }
        broadcastVoiceState(channelId);
        broadcastGroupCallState(channelId);
        return evicted;
      })().catch((err) => {
        process.stderr.write(`[error] evictVoiceChannel failed: ${err instanceof Error ? err.message : String(err)}\n`);
      });
      return participantIds.length;
    } catch (err) {
      process.stderr.write(`[error] evictVoiceChannel failed: ${err instanceof Error ? err.message : String(err)}\n`);
      return 0;
    }
  }
  global._evictVoiceChannel = evictVoiceChannel;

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
    // 2026-12-12 連続スイープ 1741 #3: ID は join:channel と同じ 128字上限。
    // 上限 2000件は Map 挿入前に判定する。従来は全件 Map へ入れてから保持リスト
    // だけ slice(0, 2000) していたため、溢れた分が切断時クリーンアップ
    // (removePresenceWatching は保持リストしか辿らない) で消えず永久に残った。
    const ids = [...new Set((userIds || []).filter((id) => typeof id === "string" && id && id.length <= 128))].slice(0, 2000);
    const current = new Set(socket.data.presenceWatching || []);
    for (const id of ids) {
      if (current.has(id)) continue;
      if (current.size >= 2000) break;
      current.add(id);
      let set = presenceWatchers.get(id);
      if (!set) { set = new Set(); presenceWatchers.set(id, set); }
      set.add(socket.id);
    }
    // slice しない: current と presenceWatchers の中身を一致させ、保持リストに
    // 載っていない購読が Map に残る状態を作らない (新規追加は上の break で上限済み)。
    socket.data.presenceWatching = [...current];
  }
  function removePresenceWatching(socket, userIds) {
    const prev = socket.data.presenceWatching || [];
    // 2026-12-12 連続スイープ 1741 #6: ハンドラ側でも切るが、ここでも
    // slice(0, 2000) + 128字上限で防御する (切断時の全解除 = userIds なしは対象外)。
    const remove = userIds && userIds.length > 0 ? new Set(userIds.slice(0, 2000).filter((id) => typeof id === "string" && id && id.length <= 128)) : null;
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
    // 2026-12-13 日次 #15: 表示用在席 (isOnline) と違い、オンライン
    // 非表示 (hideOnlineStatus) でもソケット接続があれば true。
    // Web Push の二重通知抑制はこちらで判定する (非表示中もバナー・
    // OS通知は届くため)。切断猶予中も isUserOnline と同じく接続扱い。
    isConnected: (userId) =>
      (presenceSockets.get(userId)?.size ?? 0) > 0 || offlineTimers.has(userId),
  };

  // 2026-12-13 ソケット監査 #6: ハンドシェイク (io.use) に IP 単位の
  // レート制限とユーザー単位の同時ソケット上限が無く、接続連打で
  // getToken + DB 2 クエリを無制限に走らせられた／1 ユーザーが
  // ソケットを無制限に張れた。IP は src/lib/clientIp.ts と同じ判定
  // (TRUSTED_PROXY_HOPS 設定時は X-Forwarded-For の右から N 番目、
  // 未設定時は先頭。未設定のままでは先頭が偽装可能なため本番では
  // TRUSTED_PROXY_HOPS の設定が前提。clientIp.ts の注意と同じ)。
  // 学校 NAT のように同一 IP を多人数で共有する環境でも通常の
  // 一斉接続・再接続が当たらないよう 240回/分と緩めに取る。
  // 同時ソケットは 10 本まで (タブ複数＋端末複数を許容する水準)。
  const socketHandshakeBuckets = new Map(); // ip -> 接続試行時刻[]
  let lastSocketHandshakeSweepAt = 0;
  const socketCountByUser = new Map(); // userId -> 同時ソケット数
  const netIsIP = require("net").isIP;
  function socketHandshakeIp(socket) {
    const headers = socket.request?.headers || {};
    const xff = typeof headers["x-forwarded-for"] === "string" ? headers["x-forwarded-for"] : "";
    const list = xff.split(",").map((v) => v.trim()).filter(Boolean).slice(0, 20);
    const hopsRaw = Number.parseInt(process.env.TRUSTED_PROXY_HOPS || "", 10);
    const hops = Number.isFinite(hopsRaw) && hopsRaw > 0 && hopsRaw <= 10 ? hopsRaw : 0;
    let candidate = "";
    if (list.length > 0) {
      candidate = hops > 0 ? list[Math.max(0, list.length - hops)] : list[0];
    } else if (typeof headers["x-real-ip"] === "string") {
      candidate = headers["x-real-ip"].trim();
    }
    if (candidate && netIsIP(candidate)) return candidate;
    const remote = socket.handshake?.address || socket.request?.socket?.remoteAddress || "";
    return remote && netIsIP(remote) ? remote : "unknown";
  }
  function socketHandshakeRateLimited(ip) {
    const now = Date.now();
    const stamps = (socketHandshakeBuckets.get(ip) || []).filter((t) => now - t < 60 * 1000);
    if (stamps.length >= 240) { socketHandshakeBuckets.set(ip, stamps); return true; }
    stamps.push(now);
    socketHandshakeBuckets.set(ip, stamps);
    // キーが無限に増えないよう掃除するが、全走査は最大 1回/分に間引く (#8 と同型)。
    if (socketHandshakeBuckets.size > 1000 && now - lastSocketHandshakeSweepAt >= 60 * 1000) {
      lastSocketHandshakeSweepAt = now;
      for (const [k, v] of socketHandshakeBuckets) {
        if (!v.length || now - v[v.length - 1] >= 60 * 1000) socketHandshakeBuckets.delete(k);
      }
    }
    return false;
  }


  // ---- テトリス独立サイト / ゲスト対戦 (2026-12-15) ----
  // 独立サイト (別ドメイン) は handshake auth.token に短命トークンを、
  // 未ログイン時は auth.guest=true + auth.guestId / auth.guestName を
  // 送る。ゲストは tetris:* イベントのみ許可するが、戦闘力・勝敗・
  // ランキングにはログイン済みと同じく反映される (2026-12-15 方針変更。
  // ゲスト戦をフリー対戦にしない)。
  // 内部IDは guest:<guestId>。guestId 自体は秘密 (知っていればその
  // ゲストとして再接続できる) なので、DB には sha256 ハッシュだけを
  // 保存し、公開IDもその先頭12桁にマスクして出す。
  const GUEST_SOCKET_LIMIT_PER_IP = 5;
  const GUEST_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
  const guestSocketCountByIpHash = new Map(); // ipHash -> 同時ゲストソケット数
  function isGuestUserId(userId) {
    return typeof userId === "string" && userId.startsWith("guest:");
  }
  function tetrisGuestKeyHash(userIdOrGuestId) {
    const guestId = isGuestUserId(userIdOrGuestId)
      ? userIdOrGuestId.slice("guest:".length)
      : String(userIdOrGuestId || "");
    return crypto.createHash("sha256").update(guestId).digest("hex");
  }
  function tetrisGuestPublicId(userId) {
    if (!isGuestUserId(userId)) return userId;
    return "guest:" + tetrisGuestKeyHash(userId).slice(0, 12);
  }
  // IP は生値を保持・保存せず、同一IP判定用のハッシュだけを使う。
  function tetrisIpHash(ip) {
    if (!ip || ip === "unknown") return "unknown";
    return crypto.createHash("sha256").update("tetris-ip:" + ip).digest("hex").slice(0, 32);
  }
  function sanitizeGuestName(rawName, guestId) {
    let name = typeof rawName === "string" ? rawName : "";
    // 制御文字・ゼロ幅・双方向制御文字を除去する (表示崩し・なりすまし防止)。
    name = name.replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, "");
    // サロゲートペアを割らないよう文字単位で最大12文字。
    name = Array.from(name.trim()).slice(0, 12).join("").trim();
    if (!name) name = "ゲスト" + String(guestId || "").slice(-4);
    return name;
  }
  // ---- ゲスト名の重複禁止 (2026-12-15 ユーザー要望) ----
  // 既存ユーザーの username / displayName、予約語、接続中 (＋切断後
  // 30分の猶予) の他のゲスト名、戦闘力ランキングに載っている他の
  // ゲスト名 (TetrisGuestRating.nameKey) と重なる名前は使えない。
  // 接続中の予約はここで原子的に行う (確認と登録の間に await を挟まない)。
  // 事前チェック API (src/lib/guestName.ts) と正規化・予約語を揃えること。
  const GUEST_NAME_RESERVED = new Set([
    "ゲスト", "guest", "運営", "管理者", "公式",
    "admin", "administrator", "system", "xcord",
  ]);
  const GUEST_NAME_GRACE_MS = 30 * 60 * 1000;
  // 正規化キー -> { guestId, count (接続中ソケット数), expiresAt }
  const guestNameReservations = new Map();
  function normalizeGuestNameKey(name) {
    return String(name || "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\s\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, "");
  }
  function guestNameTakenByOther(key, guestId, now) {
    if (guestNameReservations.size > 5000) {
      for (const [k, v] of guestNameReservations) {
        if (v.count <= 0 && v.expiresAt <= now) guestNameReservations.delete(k);
      }
    }
    const r = guestNameReservations.get(key);
    if (!r) return false;
    if (r.count <= 0 && r.expiresAt <= now) {
      guestNameReservations.delete(key);
      return false;
    }
    return r.guestId !== guestId;
  }
  // 既存ユーザー名の正規化キー集合 (60秒キャッシュ。ゲスト接続のたびに
  // 全ユーザーを引かないため)。DB 障害時は古いキャッシュを使い、
  // キャッシュが無ければ null (呼び出し側で fail-closed にする)。
  let guestUserNameKeysCache = { at: 0, keys: null };
  async function guestUserNameKeys() {
    const now = Date.now();
    if (guestUserNameKeysCache.keys && now - guestUserNameKeysCache.at < 60 * 1000) {
      return guestUserNameKeysCache.keys;
    }
    try {
      const users = await prisma.user.findMany({
        select: { username: true, displayName: true },
      });
      const keys = new Set();
      for (const u of users) {
        keys.add(normalizeGuestNameKey(u.username));
        if (u.displayName) keys.add(normalizeGuestNameKey(u.displayName));
      }
      guestUserNameKeysCache = { at: now, keys };
      return keys;
    } catch {
      return guestUserNameKeysCache.keys;
    }
  }
  // 事前チェック API から接続中ゲスト名を見られるよう公開する
  // (API Route は同一プロセス。global._io 等と同じ方式)。
  global._tetrisGuestNameRegistry = {
    isTakenByOther: (key, guestId) =>
      guestNameTakenByOther(key, guestId, Date.now()),
  };
  // オンライン対戦はゲスト含みでも全て ranked (2026-12-15)。
  // players は試合プレイヤーでもキューエントリでもよい。
  function tetrisMatchRanked(players) {
    return Array.isArray(players) && players.length >= 2
      && players.every((pl) => pl && typeof pl.userId === "string" && pl.userId.length > 0);
  }

  // ---- OBSドック読み取り専用ソケット (2026-12-17) ----
  // handshake auth.dockToken (src/lib/liveDockToken.ts と同じ署名形式) で
  // 対象配信のチャット等を受信だけできる。userId は付けない
  // (配信者本人として扱うと送信・モデレーション等の全イベントが
  // 通ってしまうため)。受信パケットは io.on("connection") 冒頭の
  // フィルタで disconnect 系以外を全て落とす。部屋は視聴者向け
  // live:<id> と分けた live-dock:<id> のみ (参加はサーバー側で行い、
  // クライアントからの join は受け付けない)。
  const LIVE_DOCK_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
  const LIVE_DOCK_ENDED_GRACE_MS = 60 * 60 * 1000;
  const LIVE_DOCK_SOCKET_LIMIT_PER_STREAM = 5;
  const liveDockSocketCountByStream = new Map(); // streamId -> 同時ドックソケット数
  // liveDockToken.ts の verifyLiveDockToken と判定を揃えること。
  function verifyLiveDockHandshakeToken(token) {
    const secret = process.env.NEXTAUTH_SECRET;
    if (!secret || secret.length < 16) return null;
    if (typeof token !== "string" || !token || token.length > 2048) return null;
    const dot = token.lastIndexOf(".");
    if (dot <= 0 || dot === token.length - 1) return null;
    const encoded = token.slice(0, dot);
    const signature = token.slice(dot + 1);
    const expected = crypto.createHmac("sha256", secret)
      .update(`xcord-live-dock-v1\n${encoded}`)
      .digest("base64url");
    const actualBuf = Buffer.from(signature);
    const expectedBuf = Buffer.from(expected);
    if (actualBuf.length !== expectedBuf.length) return null;
    if (!crypto.timingSafeEqual(actualBuf, expectedBuf)) return null;
    let payload;
    try {
      payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    } catch {
      return null;
    }
    const now = Date.now();
    if (
      !payload || payload.v !== 1 || payload.scope !== "live-dock-read"
      || typeof payload.streamId !== "string" || !payload.streamId || payload.streamId.length > 128
      || typeof payload.creatorId !== "string" || !payload.creatorId || payload.creatorId.length > 128
      || !Number.isInteger(payload.version) || payload.version < 0
      || typeof payload.iat !== "number" || typeof payload.exp !== "number"
      || !Number.isFinite(payload.iat) || !Number.isFinite(payload.exp)
      || payload.iat > now + 60 * 1000
      || payload.exp <= now
      || payload.exp - payload.iat > LIVE_DOCK_TOKEN_TTL_MS
    ) {
      return null;
    }
    return payload;
  }

  io.use(async (socket, next) => {
    try {
      // #6: 認証 (getToken + DB) の前に IP 単位で間引く。
      if (socketHandshakeRateLimited(socketHandshakeIp(socket))) {
        return next(new Error("rate-limited"));
      }
      // 2026-11-19 オンライン対戦のブロッカー修正: next-auth の getToken は
      // req.cookies (パース済みオブジェクト) しか見ず、req.headers.cookie を
      // パースしない。socket.request は素の IncomingMessage で cookies が無い
      // ため、ブラウザが Cookie ヘッダーで送るセッションが常に読めず、全ての
      // ソケット接続が unauthorized で弾かれていた (オンライン対戦・通話・
      // DM着信などがそもそも動かない原因)。ここで Cookie ヘッダーをパースして
      // req.cookies を補う。Bearer ヘッダー経由は従来通り getToken が読む。
      if (!socket.request.cookies) {
        const parsedCookies = {};
        const rawCookie = (socket.request.headers && socket.request.headers.cookie) || "";
        for (const part of rawCookie.split(";")) {
          const eq = part.indexOf("=");
          if (eq > 0) {
            const cookieName = part.slice(0, eq).trim();
            if (cookieName) {
              try { parsedCookies[cookieName] = decodeURIComponent(part.slice(eq + 1).trim()); }
              catch { parsedCookies[cookieName] = part.slice(eq + 1).trim(); }
            }
          }
        }
        socket.request.cookies = parsedCookies;
      }
      // テトリス独立サイト (2026-12-15): handshake auth.token があれば
      // それを最優先で検証する。getToken は Bearer ヘッダーを読むため、
      // トークンを Authorization: Bearer に載せた疑似 req を渡す
      // (cookies は空にして Cookie より優先させる)。トークンが無効なら
      // 従来の Cookie / Bearer ヘッダー経路へフォールバックするので、
      // 既存クライアントの挙動は不変。
      // ゲスト (auth.guest === true) は、トークンも Cookie も有効で
      // なかった場合にだけ許可する。ゲストは tetris:* のみ
      // (io.on("connection") 冒頭のパケットフィルタ) で、在席登録は
      // しない。同一IPの同時ゲストソケットは5本まで (ユーザー単位の
      // 上限とは別カウンタ。ハンドシェイクIPレート制限は共通)。
      const handshakeAuth = (socket.handshake && socket.handshake.auth) || {};
      const handshakeToken = typeof handshakeAuth.token === "string" ? handshakeAuth.token.trim() : "";
      // OBSドック (2026-12-17): auth.dockToken があればドックとしてだけ
      // 認証する。無効でもセッション／ゲストへフォールバックしない
      // (OBS内ブラウザに配信者のCookieが残っていても、ドック接続が
      // 本人のフル権限ソケットに化けないようにする)。
      if (typeof handshakeAuth.dockToken === "string" && handshakeAuth.dockToken) {
        const dockPayload = verifyLiveDockHandshakeToken(handshakeAuth.dockToken.trim());
        if (!dockPayload) return next(new Error("unauthorized"));
        const dockStream = await prisma.liveStream.findUnique({
          where: { id: dockPayload.streamId },
          select: { id: true, creatorId: true, dockTokenVersion: true, status: true, endedAt: true },
        }).catch(() => null);
        if (
          !dockStream
          || dockStream.creatorId !== dockPayload.creatorId
          || dockStream.dockTokenVersion !== dockPayload.version
          || (dockStream.status === "ended" && dockStream.endedAt
            && Date.now() - dockStream.endedAt.getTime() > LIVE_DOCK_ENDED_GRACE_MS)
        ) {
          return next(new Error("unauthorized"));
        }
        // await の後に切断されていたら数えずに弾く (カウンタ漏れ防止。
        // ゲスト／認証済み経路と同じ)。
        if (socket.client?.conn?.readyState !== "open") return next(new Error("unauthorized"));
        const dockCount = liveDockSocketCountByStream.get(dockPayload.streamId) || 0;
        if (dockCount >= LIVE_DOCK_SOCKET_LIMIT_PER_STREAM) {
          return next(new Error("too-many-connections"));
        }
        liveDockSocketCountByStream.set(dockPayload.streamId, dockCount + 1);
        let dockCountReleased = false;
        const releaseDockCount = () => {
          if (dockCountReleased) return;
          dockCountReleased = true;
          const n = (liveDockSocketCountByStream.get(dockPayload.streamId) || 1) - 1;
          if (n <= 0) liveDockSocketCountByStream.delete(dockPayload.streamId);
          else liveDockSocketCountByStream.set(dockPayload.streamId, n);
        };
        socket.once("disconnect", releaseDockCount);
        socket.client.conn.once("close", releaseDockCount);
        socket.data.isLiveDock = true;
        socket.data.dockStreamId = dockPayload.streamId;
        socket.data.dockTokenVersion = dockPayload.version;
        // 読み取り専用の要: userId は付けない。isSocketTokenValid を
        // 見る既存イベントは全て弾かれ、在席登録もされない。
        socket.data.userId = null;
        socket.data.username = null;
        socket.data.displayName = null;
        socket.data.hidden = true;
        socket.data.status = "online";
        socket.data.isGuest = false;
        socket.data.isAdmin = false;
        delete socket.data.sessionId;
        socket.data.tokenExpiresAt = dockPayload.exp;
        // トークン期限で切断する (再接続時は再検証される)。
        const dockExpiryTimer = setTimeout(() => {
          try { socket.emit("auth:expired"); } catch { /* noop */ }
          socket.disconnect(true);
        }, Math.max(0, dockPayload.exp - Date.now()));
        if (typeof dockExpiryTimer.unref === "function") dockExpiryTimer.unref();
        socket.once("disconnect", () => clearTimeout(dockExpiryTimer));
        return next();
      }
      const acceptGuest = async () => {
        if (handshakeAuth.guest !== true) return false;
        const guestId = typeof handshakeAuth.guestId === "string" ? handshakeAuth.guestId : "";
        if (!/^[A-Za-z0-9_-]{16,64}$/.test(guestId)) {
          next(new Error("unauthorized"));
          return true;
        }
        // 認証済み経路と同じく、切断済みソケットは数えずに弾く
        // (disconnect が発火せずカウンタが漏れるため)。
        if (socket.client?.conn?.readyState !== "open") {
          next(new Error("unauthorized"));
          return true;
        }
        const guestIpHash = tetrisIpHash(socketHandshakeIp(socket));
        const currentGuestCount = guestSocketCountByIpHash.get(guestIpHash) || 0;
        if (currentGuestCount >= GUEST_SOCKET_LIMIT_PER_IP) {
          next(new Error("too-many-connections"));
          return true;
        }
        // ゲスト名の重複禁止 (2026-12-15): 予約語・既存ユーザー名・
        // 他のゲスト名 (接続中＋ランキング永続分) と重なったら接続を
        // 拒否する (クライアントは guest-name-taken を受けて名前変更を
        // 促す)。名前未指定なら保存済みゲスト名を優先し、自動名が
        // 重なった場合は末尾を変えて空きを探す。
        const guestKeyHash = tetrisGuestKeyHash(guestId);
        const rawGuestName = typeof handshakeAuth.guestName === "string"
          ? handshakeAuth.guestName.trim() : "";
        let guestDisplayName = sanitizeGuestName(handshakeAuth.guestName, guestId);
        const [userNameKeys, existingGuestRating] = await Promise.all([
          guestUserNameKeys(),
          prisma.tetrisGuestRating.findUnique({
            where: { guestKeyHash },
            select: { displayName: true, nameKey: true },
          }).catch(() => undefined),
        ]);
        if (!userNameKeys || existingGuestRating === undefined) {
          // 既存ユーザー名・永続ゲスト名を確認できない間は
          // なりすましを防ぐため弾く。
          next(new Error("guest-name-check-failed"));
          return true;
        }
        if (!rawGuestName && existingGuestRating?.displayName) {
          guestDisplayName = sanitizeGuestName(existingGuestRating.displayName, guestId);
        }
        let guestNameKey = normalizeGuestNameKey(guestDisplayName);
        const persistedNameOwner = await prisma.tetrisGuestRating.findUnique({
          where: { nameKey: guestNameKey },
          select: { guestKeyHash: true },
        }).catch(() => undefined);
        if (persistedNameOwner === undefined) {
          next(new Error("guest-name-check-failed"));
          return true;
        }
        const persistedConflictKeys = new Set();
        if (persistedNameOwner && persistedNameOwner.guestKeyHash !== guestKeyHash) {
          persistedConflictKeys.add(guestNameKey);
        }
        const nameConflict = (key) =>
          GUEST_NAME_RESERVED.has(key)
          || userNameKeys.has(key)
          || persistedConflictKeys.has(key)
          || guestNameTakenByOther(key, guestId, Date.now());
        if (nameConflict(guestNameKey)) {
          if (rawGuestName) {
            next(new Error("guest-name-taken"));
            return true;
          }
          const candidates = [];
          for (let i = 0; i < 20; i++) {
            const suffix = crypto.createHash("sha256")
              .update(guestId + ":" + i).digest("hex").slice(0, 4);
            const candidate = "ゲスト" + suffix;
            candidates.push({ candidate, candidateKey: normalizeGuestNameKey(candidate) });
          }
          const candidateOwners = await prisma.tetrisGuestRating.findMany({
            where: { nameKey: { in: candidates.map((c) => c.candidateKey) } },
            select: { nameKey: true, guestKeyHash: true },
          }).catch(() => undefined);
          if (candidateOwners === undefined) {
            next(new Error("guest-name-check-failed"));
            return true;
          }
          for (const owner of candidateOwners) {
            if (owner.guestKeyHash !== guestKeyHash) persistedConflictKeys.add(owner.nameKey);
          }
          let resolved = false;
          for (const { candidate, candidateKey } of candidates) {
            if (!nameConflict(candidateKey)) {
              guestDisplayName = candidate;
              guestNameKey = candidateKey;
              resolved = true;
              break;
            }
          }
          if (!resolved) {
            next(new Error("guest-name-taken"));
            return true;
          }
        }
        // await の後に切断されていたら数えずに弾く (カウンタ漏れ防止)。
        if (socket.client?.conn?.readyState !== "open") {
          next(new Error("unauthorized"));
          return true;
        }
        // ここから先は await なし: 名前予約と IP カウンタを原子的に
        // 確定させる (並行ハンドシェイクでも重複・上限超過しない)。
        if (guestNameTakenByOther(guestNameKey, guestId, Date.now())) {
          next(new Error("guest-name-taken"));
          return true;
        }
        const currentGuestCountAfter = guestSocketCountByIpHash.get(guestIpHash) || 0;
        if (currentGuestCountAfter >= GUEST_SOCKET_LIMIT_PER_IP) {
          next(new Error("too-many-connections"));
          return true;
        }
        const reservation = guestNameReservations.get(guestNameKey);
        if (reservation && reservation.guestId === guestId) {
          reservation.count += 1;
          reservation.expiresAt = Infinity;
        } else {
          guestNameReservations.set(guestNameKey, {
            guestId, count: 1, expiresAt: Infinity,
          });
        }
        let guestNameReleased = false;
        const releaseGuestName = () => {
          if (guestNameReleased) return;
          guestNameReleased = true;
          const r = guestNameReservations.get(guestNameKey);
          if (!r || r.guestId !== guestId) return;
          r.count = Math.max(0, r.count - 1);
          // 切断後30分は同じ名前を他のゲストが取れない (なりすまし防止)。
          // 同じ guestId の再接続はその間も同じ名前で戻れる。
          if (r.count <= 0) r.expiresAt = Date.now() + GUEST_NAME_GRACE_MS;
        };
        socket.once("disconnect", releaseGuestName);
        socket.client.conn.once("close", releaseGuestName);
        guestSocketCountByIpHash.set(guestIpHash, currentGuestCountAfter + 1);
        let guestCountReleased = false;
        const releaseGuestCount = () => {
          if (guestCountReleased) return;
          guestCountReleased = true;
          const n = (guestSocketCountByIpHash.get(guestIpHash) || 1) - 1;
          if (n <= 0) guestSocketCountByIpHash.delete(guestIpHash);
          else guestSocketCountByIpHash.set(guestIpHash, n);
        };
        socket.once("disconnect", releaseGuestCount);
        socket.client.conn.once("close", releaseGuestCount);
        socket.data.userId = `guest:${guestId}`;
        socket.data.displayName = guestDisplayName;
        socket.data.guestKeyHash = guestKeyHash;
        socket.data.guestNameKey = guestNameKey;
        socket.data.tetrisIpHash = guestIpHash;
        socket.data.username = null;
        socket.data.hidden = true;
        socket.data.status = "online";
        socket.data.isGuest = true;
        socket.data.isAdmin = false;
        delete socket.data.sessionId;
        socket.data.tokenExpiresAt = Date.now() + GUEST_TOKEN_TTL_MS;
        next();
        return true;
      };
      // middleware.ts と同じ理由: Cookie名判定を auth.ts (NODE_ENV基準) に揃える
      let token = null;
      if (handshakeToken && handshakeToken.length <= 8192) {
        token = await getToken({
          req: {
            headers: { ...(socket.request.headers || {}), authorization: `Bearer ${handshakeToken}` },
            cookies: {},
          },
          secret: process.env.NEXTAUTH_SECRET,
          secureCookie: process.env.NODE_ENV === "production",
        }).catch(() => null);
      }
      if (!token?.id) {
        token = await getToken({
          req: socket.request,
          secret: process.env.NEXTAUTH_SECRET,
          secureCookie: process.env.NODE_ENV === "production",
        });
      }
      const expMs = typeof token?.exp === "number" ? token.exp * 1000 : 0;
      if (!token?.id || (expMs && expMs <= Date.now())) {
        if (await acceptGuest()) return;
        return next(new Error("unauthorized"));
      }
      // 在席情報の初期値はDBから取得する(非表示ユーザーが接続直後に一瞬オンラインに見えるのを防ぐ)。
      // ユーザーが削除済みの場合は接続を拒否する。
      const presenceUser = await prisma.user.findUnique({
        where: { id: token.id },
        select: { hideOnlineStatus: true, status: true, displayName: true, username: true },
      });
      if (!presenceUser) {
        if (await acceptGuest()) return;
        return next(new Error("unauthorized"));
      }
      socket.data.hidden = !!presenceUser.hideOnlineStatus;
      socket.data.status = presenceUser.status;
      // P1-7: 表示名を接続時に1回だけ取得してキャッシュする。
      // channel:typing / call:invite は従来イベントごとに user.findUnique していた。
      socket.data.displayName = presenceUser.displayName || presenceUser.username || "ユーザー";
      socket.data.username = presenceUser.username;
      socket.data.userId = token.id;
      socket.data.isAdmin = !!token.isAdmin;
      socket.data.isGuest = false;
      socket.data.tokenExpiresAt = expMs;
      // V-H4: ログアウトで LoginSession 行が消えるため、sid 付きトークンは行の
      // 存在も確認する (REST の session コールバックと同じ判定)。sid が無い
      // 古いトークンは exp のみで判定する (REST と同じく)。
      const sid = typeof token?.sid === "string" ? token.sid : null;
      if (sid) {
        const sessionRow = await prisma.loginSession
          .findUnique({ where: { id: sid }, select: { id: true } })
          .catch(() => null);
        if (!sessionRow) {
          if (await acceptGuest()) return;
          return next(new Error("unauthorized"));
        }
        socket.data.sessionId = sid;
      }
      // #6: ユーザー単位の同時ソケット上限 (10 本)。確認と加算の間に
      // await を挟まないため、並行ハンドシェイクでも上限を超えない。
      // 認証の await 中に切断済みのソケットは数えずに弾く (切断済みだと
      // disconnect が発火せずカウンタが漏れる。socket.io の _onclose は
      // 未接続ソケットでは何もしない)。
      if (socket.client?.conn?.readyState !== "open") return next(new Error("unauthorized"));
      const currentSocketCount = socketCountByUser.get(token.id) || 0;
      if (currentSocketCount >= 10) return next(new Error("too-many-connections"));
      socketCountByUser.set(token.id, currentSocketCount + 1);
      let socketCountReleased = false;
      const releaseSocketCount = () => {
        if (socketCountReleased) return;
        socketCountReleased = true;
        const n = (socketCountByUser.get(token.id) || 1) - 1;
        if (n <= 0) socketCountByUser.delete(token.id);
        else socketCountByUser.set(token.id, n);
      };
      // 通常切断は disconnect、接続完了前の切断は engine の close で拾う。
      socket.once("disconnect", releaseSocketCount);
      socket.client.conn.once("close", releaseSocketCount);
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
    // ゲスト (2026-12-15): LoginSession は無いため、接続から12時間の
    // tokenExpiresAt 内であれば有効とする (exp チェックは上)。
    if (socket.data.isGuest) return !!socket.data.userId;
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
        // 2026-12-15 日次 #1: 上書きだけの行 (canView=false) は閲覧許可ではない。
        allowedRoles: { select: { roleId: true, canView: true } },
        allowedMembers: { select: { serverMemberId: true, canView: true } },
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
    const allowedRoleIds = new Set(channel.allowedRoles.filter((a) => a.canView !== false).map((a) => a.roleId));
    if (roles.some((r) => allowedRoleIds.has(r.id))) return true;
    const allowedMemberIds = new Set(channel.allowedMembers.filter((a) => a.canView !== false).map((a) => a.serverMemberId));
    return allowedMemberIds.has(member.id);
  }

  // 日次 2026-11-24 #2: サーバーのタイムアウト中かどうか。
  // voice:join 時のチェック (server.js:29781 付近) と同じ判定を
  // toggle-audio / audio-level / toggle-video / toggle-screenshare
  // でも使うため共通化する (参加後にタイムアウトされた場合に備える)。
  async function isTimedOutInServer(userId, serverId) {
    if (!userId || !serverId) return false;
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId, serverId } },
      select: { timeoutUntil: true },
    }).catch(() => null);
    return !!(member?.timeoutUntil && new Date(member.timeoutUntil) > new Date());
  }

  // ステージの発言可否 (日次 2026-11-18 #1)。ステージ型チャンネルでは
  // スピーカー (StageSpeaker 行／オーナー／MANAGE_CHANNELS 持ち) だけが
  // 発言できる (src/lib/stage.ts と同じ定義)。ステージ以外は制限なし。
  // 戻り値: true = 発言可、false = ステージの聴衆 (発言不可)。
  // 2026-12-13 1341 #4: group: 以外でチャンネルが無い (削除済み・取得失敗)
  // ときは fail-closed で false。従来は true を返し、サーバー／チャンネル
  // 削除後も toggle 系で発言を続けられた。group: 通話はチャンネル行が
  // 無いのが正常なため true のまま。
  async function canSpeakInVoiceChannel(userId, channelId) {
    const channel = await prisma.channel.findUnique({
      where: { id: channelId },
      select: { serverId: true, type: true, server: { select: { ownerId: true } } },
    }).catch(() => null);
    // 日次 2026-11-24 #2 (b): タイムアウト中はステージ／ボイスを問わず
    // 発言できない。toggle-audio がこれを見るため、通話中にタイムアウト
    // されたユーザーはミュート解除できなくなる (解除済みの音声は
    // audio-level 側の再確認と (a) の追い出しで止める)。
    if (channel?.serverId && (await isTimedOutInServer(userId, channel.serverId))) return false;
    if (!channel) return typeof channelId === "string" && channelId.startsWith("group:");
    if (channel.type !== "stage") return true;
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

  // 2026-12-16 連続スイープ 0541 #9/#14: toggle/signal でも参加資格を
  // 5秒キャッシュ付きで再確認する。権限剥奪時の追い出しが失敗しても、
  // 次の toggle / offer・answer で即 evict される。DB例外時は誤追い出し
  // を避けて通す (recheck 側のリトライが担う)。
  async function voiceAccessStillAllowed(participant, userId, channelId) {
    const now = Date.now();
    if (participant._accessCacheAt && now - participant._accessCacheAt < 5000) {
      return participant._accessCacheValue !== false;
    }
    let allowed;
    try {
      allowed = typeof channelId === "string" && channelId.startsWith("group:")
        ? await canJoinGroup(userId, channelId.slice("group:".length))
        : await canJoinChannel(userId, channelId);
    } catch {
      return true;
    }
    participant._accessCacheAt = now;
    participant._accessCacheValue = !!allowed;
    return !!allowed;
  }

  // #14: canSpeak の DB 照会を参加者ごとに5秒キャッシュする。
  async function canSpeakCached(participant, userId, channelId) {
    const now = Date.now();
    if (participant._canSpeakCacheAt && now - participant._canSpeakCacheAt < 5000) {
      return participant._canSpeakCacheValue !== false;
    }
    const value = await canSpeakInVoiceChannel(userId, channelId);
    participant._canSpeakCacheAt = Date.now();
    participant._canSpeakCacheValue = !!value;
    return !!value;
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
      select: { id: true, source: true },
    }).catch(() => null);
    if (friendship) {
      // 2026-11-24 0541 #1 (バックストップ): 自動成立の Friendship 行は
      // 相互フォローが前提。フォロー解除時に行を消すのが本筋だが、この修正
      // より前に陳腐化した行が DB にあると、ここだけで true になって通話が
      // 通ってしまう。相互フォローが切れていたら行を消して false を返す。
      // 手動のフレンド申請で成立した行はフォローと独立のためそのまま通す。
      // (REST 側の areFriends にも同じ判定がある)
      if (friendship.source === "auto-mutual-follow") {
        const [fwd, rev] = await Promise.all([
          prisma.follow.findUnique({ where: { followerId_followingId: { followerId: a, followingId: b } }, select: { followerId: true } }).catch(() => null),
          prisma.follow.findUnique({ where: { followerId_followingId: { followerId: b, followingId: a } }, select: { followerId: true } }).catch(() => null),
        ]);
        if (!fwd || !rev) {
          await prisma.friendship.delete({ where: { id: friendship.id } }).catch(() => null);
          return false;
        }
      }
      return true;
    }
    const [fwd, rev] = await Promise.all([
      prisma.follow.findUnique({ where: { followerId_followingId: { followerId: a, followingId: b } }, select: { followerId: true } }).catch(() => null),
      prisma.follow.findUnique({ where: { followerId_followingId: { followerId: b, followingId: a } }, select: { followerId: true } }).catch(() => null),
    ]);
    return !!(fwd && rev);
  }

  // 2026-11-24 0541 #12: ユーザーの未終了DM通話を探す (ringing 90秒以内／
  // 未終了の completed)。call:invite の二重発信ガード (1341 #1) と
  // voice:join の DM通話中ガードで共用する。completed＋endedAt 未設定が
  // クラッシュ等で残ると永久に弾いてしまうため、応答から 24時間以内の
  // ものだけ見る。excludeUserId を渡すとその相手との通話は除外する
  // (同じ相手への再送は通すため)。
  async function findActiveDmCall(userId, excludeUserId) {
    const ringingCutoff = new Date(Date.now() - 90 * 1000);
    const activeCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const otherTo = excludeUserId ? { not: excludeUserId } : null;
    const otherFrom = excludeUserId ? { not: excludeUserId } : null;
    return prisma.dMCallLog.findFirst({
      where: {
        OR: [
          { fromId: userId, ...(otherTo ? { toId: otherTo } : {}), status: "ringing", startedAt: { gt: ringingCutoff } },
          { ...(otherFrom ? { fromId: otherFrom } : {}), toId: userId, status: "ringing", startedAt: { gt: ringingCutoff } },
          { fromId: userId, ...(otherTo ? { toId: otherTo } : {}), status: "completed", endedAt: null, answeredAt: { gt: activeCutoff } },
          { ...(otherFrom ? { fromId: otherFrom } : {}), toId: userId, status: "completed", endedAt: null, answeredAt: { gt: activeCutoff } },
        ],
      },
      select: { id: true },
    }).catch(() => null);
  }

  // DM の入力中表示 (dm:typing) のゲート (2026-11-21-2141-server #9)。
  // 従来は canCallBetween (Friendship または相互フォロー) を使っていたため、
  // DM 申請で承認された非フォロワー間では入力中表示が一切出なかった。
  // DM 送信・承認はフォローを要求しないため、ここは「ブロック無し＋
  // DM申請が不要／承認済み」にする。条件は src/lib/dmRequests.ts の
  // dmRequestNeeded と同じ (受信者が送信者をフォロー、または申請が承認済み)。
  // 2026-12-14 連続スイープ 1341 #3: フォロー判定は「受信者が行為者を
  // フォローしている」方向だけに限定する (dmRequests.ts の
  // dmRequestNeeded と同じ)。従来の対称判定 (どちらか一方がフォロー) では、
  // 申請者 A が B をフォローしているだけで承認前の B が join:dm で部屋に
  // 入れ、編集・リアクション・削除のライブ配信が承認前に届いた。
  // 承認済み (accepted) 申請は従来通り両方向を見る (ensureDMRequest が
  // 両方向 accepted を作る運用だが、片方向だけ残っている場合にも通す)。
  // ブロック・却下クールダウン・取消の判定も従来通り両方向。
  // 呼び出し側は (行為者, 受信者) の順で渡す: dm:typing は (送信者, 宛先)、
  // join:dm は (相手, 自分) — 部屋に入る自分がライブ更新の受信者のため。
  // server.js は TS を require できないため同じクエリを直書きする。
  async function canDmTypeBetween(actorId, recipientId) {
    const a = actorId;
    const b = recipientId;
    if (!a || !b || a === b) return false;
    // 2026-12-14 連続スイープ 2141 #23: DBエラー時は fail-closed。
    // 従来は catch で null/[] に潰し、ブロック・却下・取消クエリが
    // 失敗してもフォロー/accepted で通していた。undefined/null を
    // エラーの番兵として区別し、1件でも失敗したら false にする。
    const blocked = await prisma.block.findFirst({
      where: { OR: [{ blockerId: a, blockedId: b }, { blockerId: b, blockedId: a }] },
      select: { id: true },
    }).catch(() => undefined);
    if (blocked === undefined || blocked) return false;
    const [follows, req, declinedRows, cancelledOrPendingRows] = await Promise.all([
      prisma.follow.findFirst({ where: { followerId: recipientId, followingId: actorId }, select: { followerId: true } }).catch(() => undefined),
      prisma.dMRequest.findFirst({ where: { OR: [{ fromUserId: a, toUserId: b }, { fromUserId: b, toUserId: a }], status: "accepted" }, select: { id: true } }).catch(() => undefined),
      // 2026-12-07 連続スイープ 0541 #4: クールダウン内の却下行があれば
      // 入力中表示を出さない。判定は src/lib/dmRequests.ts の
      // DM_DECLINE_COOLDOWN_MS (24h)＋declinedAt と同じ (server.js は
      // TS を require できないため直書きする。declinedAt が無い旧行は
      // 作成時刻を却下時刻とみなすのも dmRequests.ts と同じ)。
      prisma.dMRequest.findMany({ where: { OR: [{ fromUserId: a, toUserId: b }, { fromUserId: b, toUserId: a }], status: "declined" }, select: { declinedAt: true, createdAt: true } }).catch(() => null),
      // 2026-12-13 連続スイープ 2141 #19: 取消 (cancelled) 行も見る。
      // 履歴 GET は取消をフォロー中でも 403 にするのに、ここは取消を
      // 見ず join:dm / dm:typing がフォロー例外で通っていた。
      prisma.dMRequest.findMany({ where: { OR: [{ fromUserId: a, toUserId: b }, { fromUserId: b, toUserId: a }], status: { in: ["cancelled", "pending"] } }, select: { status: true } }).catch(() => null),
    ]);
    if (follows === undefined || req === undefined || declinedRows === null || cancelledOrPendingRows === null) {
      return false;
    }
    // 取消があるペアは、承認済み・再申請中 (pending) でない限り弾く
    // (src/lib/dmRequests.ts の hiddenPartnerSets と同じ例外)。
    if (!req && Array.isArray(cancelledOrPendingRows) &&
        cancelledOrPendingRows.some((r) => r.status === "cancelled") &&
        !cancelledOrPendingRows.some((r) => r.status === "pending")) {
      return false;
    }
    // 承認済みの申請があるペアは却下行が残っていても通す (逆方向の
    // accepted が立った後の古い declined 行を踏まないため)。
    if (!req && Array.isArray(declinedRows)) {
      const now = Date.now();
      const declinedInCooldown = declinedRows.some((r) => {
        const declinedAt = r.declinedAt ?? r.createdAt;
        return declinedAt && now - new Date(declinedAt).getTime() < 24 * 60 * 60 * 1000;
      });
      if (declinedInCooldown) return false;
    }
    return !!follows || !!req;
  }

  // 2026-12-13 連続スイープ 0541 #29: channel:typing / group:typing は
  // 部屋全体へ送っていたため、ブロック関係の相手にも入力中表示が届いた
  // (dm:typing は canDmTypeBetween でブロックを除外済み)。部屋の
  // ソケットを列挙し、送信者とブロック関係 (どちら向きでも) の相手を
  // 除いて個別に送る。ブロック一覧はソケットごとに 5 秒キャッシュする
  // (typing は 2 秒スロットル付きのため DB 負荷は小さい)。
  async function emitTypingExcludingBlocked(socket, roomName, eventName, payload) {
    const me = socket.data.userId;
    const now = Date.now();
    let blockedIds = socket.data._typingBlockedIds;
    if (!blockedIds || now - (socket.data._typingBlockedAt || 0) > 5000) {
      const rows = await prisma.block.findMany({
        where: { OR: [{ blockerId: me }, { blockedId: me }] },
        select: { blockerId: true, blockedId: true },
      }).catch(() => null);
      // 取得失敗時は前回キャッシュがあればそれを使い、無ければ送らない
      // (ブロック相手への漏れより表示欠けを優先する)。
      if (rows) {
        blockedIds = new Set(rows.map((r) => (r.blockerId === me ? r.blockedId : r.blockerId)));
        socket.data._typingBlockedIds = blockedIds;
        socket.data._typingBlockedAt = now;
      } else if (!blockedIds) {
        return;
      }
    }
    const sockets = await io.in(roomName).fetchSockets().catch(() => []);
    for (const fetched of sockets) {
      if (fetched.id === socket.id) continue;
      const targetUserId = fetched.data?.userId;
      if (!targetUserId || blockedIds.has(targetUserId)) continue;
      io.to(fetched.id).emit(eventName, payload);
    }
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

  // ---- 伝言ゲーム (Gartic Phone 風・4モード: normal / secret / knockoff / score) ----
  // 進行ルールは src/lib/gameState.ts と同一。規則を変更する場合は両方を同時に
  // 変更すること。サーバー (このマネージャ) が唯一の時計を持つ。クライアントの
  // タイマーは表示だけ。課題 (誰がどのチェーンの何を描く/書くか) は各プレイヤー
  // の user:<id> 部屋へ個別に送り、game:<id> ルーム全体には送らない。
  // (発表前にお題・絵が他のプレイヤーに漏れないようにするため)。
  // ステップの種類: step 0=お題(文)、奇数=絵、偶数(2以上)=推測文。全 N ステップで一周。
  // Knock-Off だけ例外で step 0=絵、step 1=別チェーンの絵の模写、step 2 以降は通常進行。
  // ステップ s で order[p] はチェーン (p - s + N) % N を担当する。
  // カスタムお題がある Normal / Secret / Score は開始時に step 0 を埋めて step 1 から始める。
  // Secret は発表中 (reveal) の作者名を隠し、終了 (finished) 後に開示する。
  // Score は発表ペイロードにチェーンごとのスコアと順位を付ける (DB には保存しない)。
  // 2026-11-27 連続スイープ #3: C1 (\u0080-\u009F)・双方向オーバーライド
  // (\u202A-\u202E)・双方向アイソレート (\u2066-\u2069) も弾く
  // (src/lib/validation.ts の forbiddenControlChars・gameApi.ts と同じ)。
  const GAME_TEXT_RE = /^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u0080-\u009F\u202A-\u202E\u2066-\u2069]*$/u;
  const GAME_ACTIVE = new Set(["prompt", "drawing", "guessing"]);
  // 2026-12-15 連続スイープ 0941 B班 #2: 描画 URL は自アカウント配下
  // games/ フォルダの PNG のみ (src/lib/imagekitUrl.ts の
  // isAllowedGameDrawingUrl と同規則)。従来はホスト一致のみで、
  // 他アカウント ImageKit・dm/ 画像・任意拡張子・?tr= 変換・
  // userinfo・別ポートが提出できた。エンドポイント未設定・共有ホストで
  // アカウントを特定できない場合は fail-closed。
  function isValidGameDrawingUrl(imageUrl) {
    if (typeof imageUrl !== "string" || !imageUrl || imageUrl.length > 2048) return false;
    if (/[\s"'()<>`\\]/.test(imageUrl)) return false;
    const rawPath = imageUrl.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/, "").split(/[?#]/)[0];
    if (/%(?:2f|5c|2e)/i.test(rawPath)) return false;
    const endpoint = process.env.IMAGEKIT_URL_ENDPOINT;
    if (!endpoint) return false;
    try {
      const expected = new URL(String(endpoint).replace(/\/$/, ""));
      if (expected.protocol !== "https:") return false;
      const u = new URL(imageUrl);
      if (u.protocol !== "https:" || u.username || u.password) return false;
      if (u.port && u.port !== "443") return false;
      if (u.search || u.hash) return false;
      const host = u.hostname.toLowerCase().replace(/\.$/, "");
      const expectedHost = expected.hostname.toLowerCase().replace(/\.$/, "");
      if (host !== expectedHost) return false;
      const baseSegments = expected.pathname.replace(/\/$/, "").split("/").filter(Boolean);
      if (baseSegments.length === 0) {
        // パス無しエンドポイント: カスタムドメインならホスト一致で特定
        // できるが、ik.imagekit.io 等の共有ホストでは特定できない。
        if (expectedHost === "ik.imagekit.io" || expectedHost.endsWith(".imagekit.io")) return false;
      }
      const segments = u.pathname.split("/").filter(Boolean);
      if (baseSegments.some((seg, i) => segments[i] !== seg)) return false;
      const rest = segments.slice(baseSegments.length);
      return rest.length === 2 && rest[0] === "games" && /\.png$/i.test(rest[1]);
    } catch { return false; }
  }
  const gameTimers = new Map(); // gameId -> タイマー (ステップ締め切り)
  const gameRevealIndex = new Map(); // gameId -> 発表中チェーンの index
  // 切断後の離脱猶予タイマー (2026-11-20 日次 #1)。`${gameId}:${userId}` -> タイマー。
  // ホストが切断しても、猶予 (10 秒) 内に game:sync / game:join で戻れば
  // 離脱扱いにならない。猶予を過ぎたら applyGameLeave で離脱＋ホスト交代する。
  const gameDisconnectTimers = new Map();
  const GAME_DISCONNECT_GRACE_MS = 10 * 1000;
  function cancelGameDisconnectTimer(gameId, userId) {
    const key = `${gameId}:${userId}`;
    const t = gameDisconnectTimers.get(key);
    if (t) { clearTimeout(t); gameDisconnectTimers.delete(key); }
  }
  // REST 参加/離脱 (src/app/api/games/[id]/join・leave) からも切断猶予タイマーを
  // 解除できるよう global に出す (2026-11-27 日次 #7)。
  global._cancelGameDisconnectTimer = cancelGameDisconnectTimer;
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
  let lastGameRateBucketSweepAt = 0; // #8: 掃除 (Map 全走査) の間引き用
  // 2026-12-07 blitz J班 #18: voice:join の再接続時再送の免除用。
  // 切断時に `${channelId}:${userId}` -> 切断時刻を記録し、猶予内 (30秒) の
  // voice:join はレート制限の対象外にする (call:join の callPeerLeftTimers
  // 免除と同型。猶予はソケット再接続の再送が届くまでの余裕)。
  // 明示の voice:leave では記録しない (leave 後の再参加は新規参加として制限する)。
  const VOICE_REJOIN_GRACE_MS = 30 * 1000;
  const voiceRejoinGrace = new Map(); // `${channelId}:${userId}` -> 切断時刻
  // 2026-11-19: call:invite の初回送信済み callId (再送はレート制限の対象外にするため)。
  // 発信側は5秒おきに同じ callId を再送する (相手の瞬断・読み込み中に備えた設計) が、
  // 5回/分の制限だと15秒で再送が全て捨てられ、相手が15秒以降に再接続しても着信が届かない。
  // 新規 callId の初回だけ制限し、同じ callId の再送は制限しない
  // (新規 callId の連打は従来通り 5回/分で防げる)。90秒で消す (呼び出し上限60秒＋余裕)。
  // 2026-12-13 連続スイープ 0541 #2: キーは caller:to:callId、値は最終
  // 送信時刻。従来は caller:callId の Set で宛先を含まず、同じ callId を
  // 別フレンドへ順に送っても再送免除され複数人を制限なしに鳴らせた。
  // 同一キーでも最低 4 秒間隔未満の再送は捨てる (正規の再送は 5 秒おき)。
  const seenCallInviteIds = new Map();
  // 2026-12-13 1341 #1: 拒否・キャンセル・応答・終了が確定した callId の
  // 墓標。ログ通話は status でも弾けるが、PATCH end が socket の
  // decline/cancel より遅れる競合と、status の無いフォールバック通話では
  // 同じ callId の invite 再送で再び鳴らせてしまうため、確定時点で
  // seen キーを消して墓標を立てる (10 分。invite の有効窓 90 秒より十分長い)。
  const endedCallInviteIds = new Map();
  function markCallInviteEnded(callId, callerId, calleeId) {
    if (!callId) return;
    if (callerId && calleeId) {
      seenCallInviteIds.delete(`${callerId}:${calleeId}:${callId}`);
      seenCallInviteIds.delete(`${calleeId}:${callerId}:${callId}`);
    } else {
      for (const key of Array.from(seenCallInviteIds.keys())) {
        if (key.endsWith(`:${callId}`)) seenCallInviteIds.delete(key);
      }
    }
    if (endedCallInviteIds.has(callId)) return;
    endedCallInviteIds.set(callId, Date.now());
    const t = setTimeout(() => endedCallInviteIds.delete(callId), 10 * 60 * 1000);
    if (t.unref) t.unref();
    if (endedCallInviteIds.size > 1000) {
      const oldestKey = endedCallInviteIds.keys().next().value;
      if (oldestKey && oldestKey !== callId) endedCallInviteIds.delete(oldestKey);
    }
  }
  function gameRateLimited(key, limit, windowMs) {
    const now = Date.now();
    const stamps = (gameRateBuckets.get(key) || []).filter((t) => now - t < windowMs);
    if (stamps.length >= limit) { gameRateBuckets.set(key, stamps); return true; }
    stamps.push(now);
    gameRateBuckets.set(key, stamps);
    // キーが無限に増えないよう、1000件を超えたら期限切れのキーを掃除する。
    // 2026-12-13 連続スイープ 0141 #1: 掃除の保持期間は最長ウィンドウ
    // (1時間。game:create / fighter:create 等の 5回/時) に固定する。
    // 従来は今回の呼び出しの windowMs で判定していたため、1秒系イベント
    // (fighter:input・シグナル中継) の呼び出しで、最終記録から1秒以上
    // 経った全バケットが消え、5回/時等の長い制限が実質リセットされていた
    // (REST 側 src/lib/rateLimit.ts の 2341 #2 修正の双子漏れ)。
    // 2026-12-13 ソケット監査 #8: 1000件超の間は毎呼び出しで Map 全体を
    // 走査していた (fighter:input 等の高頻度イベントで O(件数) が常時掛かる)。
    // 掃除は最大 1回/分に間引く。期限切れキーが最大 1 分残るだけ。
    if (gameRateBuckets.size > 1000 && now - lastGameRateBucketSweepAt >= 60 * 1000) {
      lastGameRateBucketSweepAt = now;
      for (const [k, v] of gameRateBuckets) {
        if (!v.length || now - v[v.length - 1] >= 60 * 60 * 1000) gameRateBuckets.delete(k);
      }
    }
    return false;
  }
  // 2026-12-14 連続スイープ 0941 #12: matchId/code の正規化は長さ検査の
  // 後にする。従来は trim().toUpperCase() が先で、約5MBの文字列コピーを
  // 128字検査の前に繰り返せた。不正な長さは null、未指定・非文字列は ""。
  function normalizeMatchCodeId(value) {
    if (typeof value !== "string") return "";
    if (value.length > 128) return null;
    return value.trim().toUpperCase();
  }
  // #12: tetris:state (10Hz) / tetris:garbage (消去ごと) は試合中の
  // 正規送信が多いため全体に10〜30回/分のRLは付けられない。不正
  // ペイロードだけを数え、30回/分を超えたら検証前に落とす。
  function invalidAttemptLimitExceeded(socket, kind) {
    const stamps = socket.data._invalidAttemptStamps?.[kind];
    if (!stamps) return false;
    const now = Date.now();
    while (stamps.length && now - stamps[0] >= 60 * 1000) stamps.shift();
    return stamps.length >= 30;
  }
  function recordInvalidAttempt(socket, kind) {
    if (!socket.data._invalidAttemptStamps) socket.data._invalidAttemptStamps = {};
    const stamps = socket.data._invalidAttemptStamps[kind] || (socket.data._invalidAttemptStamps[kind] = []);
    stamps.push(Date.now());
    if (stamps.length > 30) stamps.splice(0, stamps.length - 30);
  }
  // シグナリング中継のガード (2026-11-20): offer/answer/candidate 以外・
  // 64KB 超・高頻度 (call 30/s・voice 60/s) の signal は捨てる。
  // 無検証だと 5MB のペイロードを高速連投して相手ブラウザへ押し付けられる。
  // クライアントが送るのは offer/answer/candidate の3種だけ
  // (useVoiceChannel.ts / useWebRTCCall.ts)。
  function isSignalRelayAllowed(signal, kind, socketId, targetSocketId) {
    if (!signal || typeof signal !== "object") return false;
    if (signal.type !== "offer" && signal.type !== "answer" && signal.type !== "candidate") return false;
    // 2026-12-13 ソケット監査 #4: サイズ検査の JSON.stringify (最大 5MB の
    // ペイロードを毎回文字列化) がレート制限より前にあり、制限枠の外で
    // CPU を焼けた。レート制限を先に判定し、サイズ超過分も枠に数える。
    // レート制限は (送信者, 宛先) 単位。ソケット単位だとメッシュ参加時の
    // ICE 候補バースト (相手数 × 10件超) がまとめて落ち、特定ピアの
    // 接続が失敗する。宛先単位なら各ピアに 60/s の枠があり、洪水も
    // 1相手あたりにしか届かない。
    const limit = kind === "voice" ? 60 : 30;
    if (gameRateLimited("signal:" + kind + ":" + socketId + ":" + targetSocketId, limit, 1000)) return false;
    // 2026-12-13 連続スイープ 0541 #30: 宛先単位だけだとメッシュ参加時に
    // 宛先数 × 60/s まで増幅できた。送信者全体でも上限を掛ける
    // (25 人メッシュ参加時の offer＋ICE 候補バーストが収まる水準)。
    if (gameRateLimited("signal-total:" + socketId, 600, 1000)) return false;
    let size = 0;
    try { size = JSON.stringify(signal).length; } catch { return false; }
    if (size > 65536) return false;
    return true;
  }
  // [2141-sdp-helper-begin]
  // 2026-12-14 連続スイープ 2141 #2: 非スピーカー (ステージ聴衆・
  // タイムアウト中) の offer/answer は、全メディア m-line が
  // recvonly/inactive のときだけ中継する。direction 行が無い m-line は
  // SDP 既定の sendrecv として扱う。SDP が読めなければ false。
  function sdpDirectionsAllowReceiveOnly(signal) {
    const sdp = typeof signal?.sdp === "string" ? signal.sdp : signal?.sdp?.sdp;
    if (typeof sdp !== "string" || !sdp) return false;
    let sessionDirection = null;
    const sections = [];
    let current = null;
    for (const rawLine of sdp.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith("m=")) {
        current = { media: line.slice(2).split(" ")[0], direction: null };
        sections.push(current);
      } else if (line === "a=sendrecv" || line === "a=sendonly" ||
                 line === "a=recvonly" || line === "a=inactive") {
        const direction = line.slice(2);
        if (current) current.direction = direction;
        else sessionDirection = direction;
      }
    }
    if (sections.length === 0) return false;
    return sections.every((section) => {
      if (section.media === "application") return true;
      const direction = section.direction || sessionDirection || "sendrecv";
      return direction === "recvonly" || direction === "inactive";
    });
  }
  // 2026-12-16 連続スイープ 2141 通話 #1: サーバーミュート中は SDP の
  // 音声 m-line が recvonly/inactive (または音声 m-line 無し) のときだけ
  // 中継する。映像・画面共有の方向は問わない (ミュートは音声だけ)。
  function sdpAudioReceiveOnly(signal) {
    const sdp = typeof signal?.sdp === "string" ? signal.sdp : signal?.sdp?.sdp;
    if (typeof sdp !== "string" || !sdp) return false;
    let sessionDirection = null;
    const sections = [];
    let current = null;
    for (const rawLine of sdp.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith("m=")) {
        current = { media: line.slice(2).split(" ")[0], direction: null };
        sections.push(current);
      } else if (line === "a=sendrecv" || line === "a=sendonly" ||
                 line === "a=recvonly" || line === "a=inactive") {
        const direction = line.slice(2);
        if (current) current.direction = direction;
        else sessionDirection = direction;
      }
    }
    return sections
      .filter((section) => section.media === "audio")
      .every((section) => {
        const direction = section.direction || sessionDirection || "sendrecv";
        return direction === "recvonly" || direction === "inactive";
      });
  }
  // [2141-sdp-helper-end]
  // 2026-12-13 ソケット監査 #4: mario:snapshot の要素の深さ・キー数制限。
  // 正規スナップショット (src/lib/marioCoop.ts serializeCoopSnapshot) は
  // 深さ 3 (snap > 配列 > 要素)・1オブジェクト最大 17キー・配列最大
  // 5000件 (gridDiff)。余分な深い入れ子や巨大オブジェクトをそのまま
  // ゲストへ中継しないよう、少し余裕を持った上限で弾く。走査自体が
  // 攻撃面にならないよう反復スタック＋総コンテナ数上限で打ち切る。
  function isMarioSnapshotShapeBounded(snap) {
    const stack = [[snap, 1]];
    let containers = 0;
    while (stack.length > 0) {
      const [value, depth] = stack.pop();
      if (!value || typeof value !== "object") continue;
      if (depth > 4) return false;
      containers += 1;
      if (containers > 20000) return false;
      if (Array.isArray(value)) {
        if (value.length > 5000) return false;
        for (const item of value) {
          if (item && typeof item === "object") stack.push([item, depth + 1]);
        }
      } else {
        let keys = 0;
        for (const key in value) {
          keys += 1;
          if (keys > 32) return false;
          const item = value[key];
          if (item && typeof item === "object") stack.push([item, depth + 1]);
        }
      }
    }
    return true;
  }
  // ---- Gartic モード (2026-11-24 A班: G-01/G-02/G-04/G-06/G-07/G-09) ----
  // src/lib/gameState.ts と同じ規則の JS 再実装。規則を変更する場合は両方を同時に変更すること。
  // [gartic-modes-begin]
  const fs = require("fs");
  const path = require("path");
  // 固定お題リストは src/lib/garticPrompts.ts から起動時に読み取る (単一の真実の源)。
  // 読めなければ内蔵の小リストにフォールバックする (お題が無ければ進行が止まるため)。
  function loadGarticFixedPrompts() {
    try {
      const src = fs.readFileSync(path.join(__dirname, "src", "lib", "garticPrompts.ts"), "utf8");
      const list = [...src.matchAll(/^\s*"((?:[^"\\]|\\.)*)",?\s*$/gm)].map((m) => m[1]).filter((s) => s.length > 0 && s.length <= 140);
      if (list.length >= 20) return list;
    } catch { /* フォールバックへ */ }
    return ["宇宙でラーメンを食べる猫", "サーフィンするペンギン", "バレエを踊るゾウ", "サングラスをかけた犬", "空を飛ぶカメ", "ギターを弾くゴリラ", "雪だるまと友達になったシロクマ", "マラソン中のナマケモノ", "忍者になったハムスター", "王冠をかぶったカエル"];
  }
  const GARTIC_FIXED_PROMPTS = loadGarticFixedPrompts();
  // 2026-11-27 日次 #2: gameState.ts と同じ 9 モードを認める
  // (旧 3 モード版は sandwich / animation / speedrun / crowd / solo を
  // 無言で normal に落としていた)。
  function normalizeGarticMode(mode) {
    return mode === "secret" || mode === "knockoff" || mode === "score" || mode === "sandwich" || mode === "animation" || mode === "speedrun" || mode === "crowd" || mode === "solo" ? mode : "normal";
  }
  function parseCustomPrompts(raw) {
    const lines = Array.isArray(raw) ? raw.flatMap((s) => String(s ?? "").split("\n")) : String(raw ?? "").split("\n");
    const seen = new Set();
    const out = [];
    for (const line of lines) {
      const t = line.trim();
      if (!t || seen.has(t)) continue;
      seen.add(t);
      out.push(t.slice(0, 140));
      if (out.length >= 200) break;
    }
    return out;
  }
  function pickGamePrompts(customRaw, count, rng) {
    const random = rng || Math.random;
    const out = [];
    const seen = new Set();
    const push = (p) => { if (seen.has(p)) return false; seen.add(p); out.push(p); return true; };
    for (const p of parseCustomPrompts(customRaw)) {
      if (out.length >= count) return out;
      push(p);
    }
    if (out.length >= count) return out;
    const fixed = [...GARTIC_FIXED_PROMPTS];
    for (let i = fixed.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      const tmp = fixed[i]; fixed[i] = fixed[j]; fixed[j] = tmp;
    }
    for (const p of fixed) {
      if (out.length >= count) break;
      push(p);
    }
    return out;
  }
  function djb2Hash(key) {
    let h = 5381;
    for (let i = 0; i < key.length; i++) h = ((h << 5) + h + key.charCodeAt(i)) >>> 0;
    return h;
  }
  function knockoffSubjectForChain(gameId, chainPosition, totalChains, customRaw) {
    const custom = parseCustomPrompts(customRaw);
    const pool = custom.length > 0 ? custom : GARTIC_FIXED_PROMPTS;
    const used = new Set();
    let picked = pool[0];
    for (let c = 0; c <= chainPosition; c++) {
      let idx = djb2Hash(`${gameId}:${c}`) % pool.length;
      if (used.size < pool.length) {
        while (used.has(idx)) idx = (idx + 1) % pool.length;
      }
      used.add(idx);
      if (c === chainPosition) picked = pool[idx];
    }
    return picked;
  }
  // ステップ s の秒数。絵なら drawSeconds、文 (お題・推測) なら guessSeconds。未指定なら roundLength。
  function gameStepSecondsFor(game, stepIndex, mode) {
    const kind = gameStepKind(stepIndex, mode);
    const raw = kind === "drawing" ? (game.drawSeconds ?? game.roundLength) : (game.guessSeconds ?? game.roundLength);
    const n = Number(raw);
    if (!Number.isFinite(n)) return game.roundLength;
    return Math.min(300, Math.max(10, Math.floor(n)));
  }
  function sanitizeGameCreateOptions(body) {
    const sec = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.min(300, Math.max(10, Math.floor(v))) : null);
    const mode = normalizeGarticMode(body?.mode);
    // 2026-11-27 日次 #2: Speedrun は描画・推測とも 15 秒に強制する
    // (gameState.ts の sanitize と同じ。ホスト指定値は無視)。
    if (mode === "speedrun") {
      return {
        mode,
        customPrompts: parseCustomPrompts(typeof body?.customPrompts === "string" ? body.customPrompts : "").join("\n"),
        drawSeconds: 15,
        guessSeconds: 15,
      };
    }
    return {
      mode,
      customPrompts: parseCustomPrompts(typeof body?.customPrompts === "string" ? body.customPrompts : "").join("\n"),
      drawSeconds: sec(body?.drawSeconds),
      guessSeconds: sec(body?.guessSeconds),
    };
  }
  // 2026-11-27 日次 #3: gameState.ts の gameTotalStepsFor / REST 開始と同一。
  // 開始時に作るチェーン数。sandwich → 2*playerCount、solo → 6、それ以外 → playerCount。
  function gameTotalStepsFor(mode, playerCount) {
    const m = normalizeGarticMode(mode);
    if (m === "sandwich") return 2 * playerCount;
    if (m === "solo") return 6;
    return playerCount;
  }
  // 2026-11-27 日次 #3: REST 開始 (src/app/api/games/[id]/start/route.ts) と同一の
  // モード別開始人数。solo → 1 人以上で可、crowd → 9 人以上が必要、それ以外は 2 人以上。
  function gameMinPlayersFor(mode) {
    const m = normalizeGarticMode(mode);
    if (m === "solo") return 1;
    if (m === "crowd") return 9;
    return 2;
  }
  function buildGameStartPlan(game, playerCount, now) {
    const mode = normalizeGarticMode(game.mode);
    const custom = parseCustomPrompts(game.customPrompts);
    const at = now || Date.now();
    const chainCount = gameTotalStepsFor(mode, playerCount);
    // Solo は 1 人でもカスタムお題の事前配布をする (prefill 1 件)。
    if (mode !== "knockoff" && custom.length > 0 && (playerCount >= 2 || mode === "solo")) {
      const step = 1;
      return { status: gameStepKind(step, mode), currentStep: step, stepEndsAt: new Date(at + gameStepSecondsFor(game, step, mode) * 1000), chainCount, prefillPrompts: pickGamePrompts(custom, playerCount) };
    }
    const step = 0;
    return { status: gameStepKind(step, mode), currentStep: step, stepEndsAt: new Date(at + gameStepSecondsFor(game, step, mode) * 1000), chainCount, prefillPrompts: null };
  }
  // 空白を除いた正規化レーベンシュタイン類似度 (GameRevealModal の textSimilarity と同一)。
  function garticTextSimilarity(a, b) {
    const s = String(a).replace(/\s+/g, "");
    const t = String(b).replace(/\s+/g, "");
    if (s === t) return 1;
    if (s.length === 0 || t.length === 0) return 0;
    const dp = Array.from({ length: t.length + 1 }, (_, j) => j);
    for (let i = 1; i <= s.length; i++) {
      let prev = dp[0];
      dp[0] = i;
      for (let j = 1; j <= t.length; j++) {
        const cur = dp[j];
        dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (s[i - 1] === t[j - 1] ? 0 : 1));
        prev = cur;
      }
    }
    return 1 - dp[t.length] / Math.max(s.length, t.length);
  }
  // 各チェーンのスコアと順位 (結果表示用。DB には保存しない)。
  function computeGarticScores(chains) {
    const rows = chains.map((chain) => {
      const first = (chain.steps.find((s) => s.stepIndex === 0) || {}).text ?? null;
      const textSteps = chain.steps.filter((s) => s.kind === "prompt" && s.stepIndex >= 2 && s.text);
      const last = textSteps.length > 0 ? textSteps[textSteps.length - 1].text : null;
      const score = first && last ? Math.round(garticTextSimilarity(first, last) * 100) : null;
      return { chainId: chain.chainId, position: chain.position, score, rank: null, firstPrompt: first, lastGuess: last };
    });
    const scored = rows.filter((r) => r.score !== null).sort((a, b) => b.score - a.score);
    let prevScore = null;
    let prevRank = 0;
    scored.forEach((r, i) => {
      if (prevScore !== null && r.score === prevScore) r.rank = prevRank;
      else { r.rank = i + 1; prevRank = i + 1; prevScore = r.score; }
    });
    return rows.sort((a, b) => a.position - b.position);
  }
  function hashStringSeed(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  // 決定的シャッフル (mulberry32)。同じ seed 文字列ならいつも同じ並びになる (再送でも変わらない)。
  function shuffleWithSeed(arr, seedStr) {
    const out = [...arr];
    let seed = hashStringSeed(seedStr);
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = seed;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }
  // [gartic-modes-end]
  function gameStepKind(stepIndex, mode) {
    if (normalizeGarticMode(mode) === "knockoff") {
      // G-07: s=0 は絵 (自由に描く)、s=1 は絵 (模写)。s>=2 は通常の交互進行。
      if (stepIndex === 0 || stepIndex === 1) return "drawing";
    }
    if (stepIndex === 0) return "prompt";
    return stepIndex % 2 === 1 ? "drawing" : "guessing";
  }
  function gameStepDbKind(stepIndex, mode) {
    return gameStepKind(stepIndex, mode) === "drawing" ? "drawing" : "prompt";
  }
  // 回転の規則は全モード共通 (Knock-Off で変わるのは種類と元ネタのチェーンだけ)。
  // mode 引数は gameState.ts との対応付けのためのもので、値は使わない。
  function gameChainIndexForPlayer(playerIndex, stepIndex, total, _mode) {
    return (((playerIndex - stepIndex) % total) + total) % total;
  }
  function gameAssigneeIndexForChain(chainIndex, stepIndex, total, _mode) {
    return (chainIndex + stepIndex) % total;
  }
  // ステップ s の課題の元ネタがあるチェーン。Knock-Off の s=1 だけ 1 つ前のチェーンの s=0 の絵を模写する。
  function gameSourceChainIndex(chainPosition, stepIndex, total, mode) {
    if (normalizeGarticMode(mode) === "knockoff" && stepIndex === 1) {
      return (((chainPosition - 1) % total) + total) % total;
    }
    return chainPosition;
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
      status: game.status,
      // G-01/G-09: モードとフェーズ別秒数も公開する (customPrompts の生リストは出さない。
      // お題の内容がロビーで漏れると、開始時のお題がバレてしまうため)。
      mode: normalizeGarticMode(game.mode),
      roundLength: game.roundLength, drawSeconds: game.drawSeconds ?? null, guessSeconds: game.guessSeconds ?? null,
      maxPlayers: game.maxPlayers,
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
    const mode = normalizeGarticMode(game.mode);
    const stepIndex = game.currentStep;
    const chainPosition = gameChainIndexForPlayer(myIndex, stepIndex, n, mode);
    const chain = (game.chains || []).find((c) => c.position === chainPosition);
    if (!chain) return null;
    const kind = gameStepKind(stepIndex, mode);
    const isCopyStep = mode === "knockoff" && stepIndex === 1;
    const sourceChainPosition = gameSourceChainIndex(chainPosition, stepIndex, n, mode);
    const sourceChain = sourceChainPosition === chainPosition
      ? chain
      : (game.chains || []).find((c) => c.position === sourceChainPosition);
    let sourceText = null;
    let sourceImageUrl = null;
    if (stepIndex === 0 && mode === "knockoff") {
      // G-07: 最初の絵の描くお題 (決定的に決まる。カスタム優先、なければ固定リスト)。
      sourceText = knockoffSubjectForChain(game.id, chainPosition, n, game.customPrompts);
    } else if (stepIndex > 0) {
      const prev = (sourceChain?.steps || []).find((s) => s.stepIndex === stepIndex - 1);
      if (isCopyStep) sourceImageUrl = prev?.imageUrl ?? null;
      else if (kind === "drawing") sourceText = prev?.text ?? null;
      else sourceImageUrl = prev?.imageUrl ?? null;
    }
    const submitted = (chain.steps || []).some((s) => s.stepIndex === stepIndex && s.authorId === userId);
    return { chainId: chain.id, chainPosition, stepIndex, kind, sourceText, sourceImageUrl, sourceChainPosition, isCopyStep, submitted };
  }
  function submittedUserIdsOf(game) {
    if (!GAME_ACTIVE.has(game.status)) return [];
    const order = gameOrderOf(game);
    const mode = normalizeGarticMode(game.mode);
    const ids = [];
    for (let i = 0; i < order.length; i++) {
      const p = order[i];
      if (p.leftAt) continue;
      const chainPosition = gameChainIndexForPlayer(i, game.currentStep, order.length, mode);
      const chain = (game.chains || []).find((c) => c.position === chainPosition);
      if (chain?.steps?.some((s) => s.stepIndex === game.currentStep && s.authorId === p.userId)) ids.push(p.userId);
    }
    return ids;
  }
  function buildRevealChains(game) {
    const order = gameOrderOf(game);
    const names = new Map(order.map((p) => [p.userId, p.user?.displayName || p.user?.username || "ユーザー"]));
    const total = gameTotalStepsOf(game);
    const mode = normalizeGarticMode(game.mode);
    // G-06: Secret の発表中は作者を隠す。終了 (finished) 後は開示する
    // (この関数は reveal ペイロード用で、finished の結果は REST が返す)。
    const hideAuthors = mode === "secret" && game.status === "reveal";
    const chains = [...(game.chains || [])].sort((a, b) => a.position - b.position).map((chain) => {
      const steps = [];
      for (let s = 0; s < total; s++) {
        const step = (chain.steps || []).find((x) => x.stepIndex === s);
        if (step) {
          steps.push({ stepIndex: s, kind: step.kind === "drawing" ? "drawing" : "prompt", authorId: hideAuthors ? null : step.authorId, authorName: hideAuthors ? null : (names.get(step.authorId) || null), text: step.text ?? null, imageUrl: step.imageUrl ?? null, missing: false, missingReason: null });
        } else {
          const assignee = order[gameAssigneeIndexForChain(chain.position, s, order.length, mode)];
          steps.push({ stepIndex: s, kind: gameStepDbKind(s, mode), authorId: hideAuthors ? null : (assignee?.userId || null), authorName: hideAuthors ? null : (assignee ? (names.get(assignee.userId) || null) : null), text: null, imageUrl: null, missing: true, missingReason: assignee?.leftAt ? "離脱" : "未提出" });
        }
      }
      return { chainId: chain.id, position: chain.position, originUserId: hideAuthors ? "" : chain.originUserId, originName: hideAuthors ? null : (names.get(chain.originUserId) || null), steps };
    });
    // G-06: Secret の発表中はチェーンの並び順も決定的にシャッフルする (再送でも同じ並び)。
    // 2026-12-18 日次 #17: position もシャッフル後の連番に付け替える。
    // 元の position は開始時のプレイヤー順序そのものなので、そのまま出すと
    // 公開 players 順から担当者 (作者) が一意に特定できてしまう。
    return hideAuthors
      ? shuffleWithSeed(chains, `secret:${game.id}`).map((chain, i) => ({ ...chain, position: i }))
      : chains;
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
  function buildGameRevealPayload(game, index) {
    const chains = buildRevealChains(game);
    const chain = chains[index] || null;
    const mode = normalizeGarticMode(game.mode);
    // G-06: Secret の発表中は作者隠し。G-04: Score はチェーンごとのスコアと順位を付ける。
    const authorsHidden = mode === "secret" && game.status === "reveal";
    const scores = mode === "score" ? computeGarticScores(chains) : null;
    return { gameId: game.id, index, total: chains.length, chain, chains, mode, authorsHidden, scores };
  }
  function emitGameReveal(game, index) {
    io.to(`game:${game.id}`).emit("game:reveal", buildGameRevealPayload(game, index));
  }
  // 発表の再送 (2026-11-20 日次 #4)。再接続時の再送は要求者にだけ送り、
  // ルーム全体への送付は発表の進行 (game:next / ステップの発表遷移) に限定する。
  // 従来は再送のたびに全員へ全チェーンが再送され、帯域の無駄と発表画面の
  // チラつきの原因になっていた。
  function emitGameRevealTo(socket, game, index) {
    socket.emit("game:reveal", buildGameRevealPayload(game, index));
  }
  function scheduleGameStepTimer(game) {
    clearGameTimer(game.id);
    if (!GAME_ACTIVE.has(game.status) || !game.stepEndsAt) return;
    const delay = Math.max(1000, new Date(game.stepEndsAt).getTime() - Date.now());
    // タイマーが担当するステップを固定する。発火が遅れて loadGameFull を待つ間に
    // 提出でステップが進んでいた場合、古いタイマーが新しいステップを即座に進めて
    // 1ステップ飛ばすのを防ぐ (advanceGameStep の expectedStep チェック)。
    const step = game.currentStep;
    const timer = setTimeout(() => {
      advanceGameStep(game.id, step).then((result) => {
        // DB の一時的な失敗で進めなかった場合は、短い遅延で最新状態から
        // やり直す (2026-11-20 日次 #6)。進んでいた・終わっていた場合は
        // 何もしない (古いタイマーの誤作動防止は expectedStep が担う)。
        if (result === "failed") retryGameStepTimer(game.id, 0);
      }).catch((e) => {
        process.stderr.write(`[error] advanceGameStep failed: ${e instanceof Error ? e.message : String(e)}\n`);
        retryGameStepTimer(game.id, 0);
      });
    }, delay);
    timer.unref?.();
    gameTimers.set(game.id, timer);
  }
  // ステップタイマーの再試行 (2026-11-20 日次 #6)。
  // タイマー発火時に DB の一時的な失敗で進めなかった場合、2 秒後に最新状態から
  // やり直す (最大 3 回)。ステップが進んでいたら新しい締め切りでタイマーを
  // 組み直し、進んでいなければもう一度 advance を試みる。発表へ遷移済みなら
  // 発表の再送だけする (遷移直後の load 失敗で emit が漏れた場合の救済)。
  function retryGameStepTimer(gameId, attempt) {
    if (attempt >= 3) return;
    const t = setTimeout(() => {
      loadGameFull(gameId).then((g) => {
        if (!g) { retryGameStepTimer(gameId, attempt + 1); return; }
        if (g.status === "reveal") {
          emitGameState(g);
          emitGameReveal(g, gameRevealIndex.get(gameId) || 0);
          return;
        }
        if (!GAME_ACTIVE.has(g.status)) return;
        if (g.stepEndsAt && new Date(g.stepEndsAt).getTime() > Date.now()) {
          scheduleGameStepTimer(g);
          return;
        }
        // 2026-12-18 日次 #5: ここでも確認したステップを渡し、読み取り後に
        // 提出で進んでいたステップを重ねて進めない。
        advanceGameStep(gameId, g.currentStep).then((result) => {
          if (result === "failed") retryGameStepTimer(gameId, attempt + 1);
        }).catch((e) => {
          process.stderr.write(`[error] advanceGameStep retry failed: ${e instanceof Error ? e.message : String(e)}\n`);
          retryGameStepTimer(gameId, attempt + 1);
        });
      }).catch(() => retryGameStepTimer(gameId, attempt + 1));
    }, 2000);
    t.unref?.();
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
  // 戻り値: "ok" (進んだ・既に進んでいた・対象外)、"failed" (DB 読み込みの
  // 一時的な失敗。タイマー側が retryGameStepTimer で再試行する)。
  async function advanceGameStep(gameId, expectedStep) {
    const game = await loadGameFull(gameId);
    if (!game) return "failed";
    if (!GAME_ACTIVE.has(game.status)) return "ok";
    if (expectedStep !== undefined && game.currentStep !== expectedStep) return "ok";
    const total = gameTotalStepsOf(game);
    if (game.currentStep + 1 >= total) {
      // 最終ステップが閉じた → 発表へ。未提出の分は欠けたまま (止めない)。
      clearGameTimer(gameId);
      const updated = await prisma.game.updateMany({
        where: { id: gameId, currentStep: game.currentStep, status: game.status },
        data: { status: "reveal", stepEndsAt: null },
      });
      if (updated.count === 0) return "ok";
      gameRevealIndex.set(gameId, 0);
      const fresh = await loadGameFull(gameId);
      if (!fresh) return "failed";
      emitGameState(fresh);
      io.to(`game:${gameId}`).emit("game:step-complete", { gameId, stepIndex: game.currentStep });
      emitGameReveal(fresh, 0);
      return "ok";
    }
    const nextStep = game.currentStep + 1;
    const mode = normalizeGarticMode(game.mode);
    const stepEndsAt = new Date(Date.now() + gameStepSecondsFor(game, nextStep, mode) * 1000);
    const updated = await prisma.game.updateMany({
      where: { id: gameId, currentStep: game.currentStep, status: game.status },
      data: { currentStep: nextStep, status: gameStepKind(nextStep, mode), stepEndsAt },
    });
    if (updated.count === 0) return "ok";
    const fresh = await loadGameFull(gameId);
    if (!fresh) return "failed";
    io.to(`game:${gameId}`).emit("game:step-complete", { gameId, stepIndex: game.currentStep });
    emitGameState(fresh);
    emitGameAssignments(fresh);
    scheduleGameStepTimer(fresh);
    return "ok";
  }
  async function maybeAdvanceGame(gameId) {
    const game = await loadGameFull(gameId);
    if (!game || !GAME_ACTIVE.has(game.status)) return;
    // 2026-12-18 日次 #5: 全員提出を確認したステップを expectedStep として
    // 渡す。確認と進行の間にタイマーが進めていたら、advanceGameStep は
    // 何もしない (誰も提出していない次のステップまで飛ばさない)。
    if (await allSubmitted(game)) await advanceGameStep(gameId, game.currentStep);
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
    // 2026-12-11 連続スイープ 1541 #5: 終了したゲームの開催通知も消す。
    // キャンセル時 (gameApi.ts の cancelEmptyLobby / cancelGame) と同じ。
    // 従来は finishGame に deleteMany が無く、終了済みゲームの game_hosted 行が
    // 先頭ページを埋め、「まだ通知はありません」と「もっと見る」が同時に出た。
    await prisma.notification.deleteMany({ where: { type: "game_hosted", entityId: gameId } }).catch(() => null);
    const fresh = await loadGameFull(gameId);
    if (fresh) {
      emitGameState(fresh);
      await postGameSystemMessage(fresh, "results", fresh.players?.find((p) => p.isHost)?.user?.displayName || "ホスト");
    }
    io.to(`game:${gameId}`).emit("game:ended", { gameId, reason: "finished" });
    if (fresh?.channelId) io.to(`channel:${fresh.channelId}`).emit("game:ended", { gameId, reason: "finished" });
  }
  async function cancelGame(gameId, reason, expectedStatus) {
    // expectedStatus が渡された場合は、そのステータスのときだけ中止する
    // (TTL クリーンアップ用。読み取りと中止の間に開始されていたら中止しない)。
    if (expectedStatus) {
      const updated = await prisma.game.updateMany({ where: { id: gameId, status: expectedStatus }, data: { status: "cancelled", stepEndsAt: null } });
      if (updated.count === 0) return;
    } else {
      // 2026-12-18 日次 #20: 終了済み (finished) / 中止済み (cancelled) は
      // 中止に戻さない。全員 leave した終了済みゲームが cancelled に戻り、
      // 結果アルバムの扱いが変わっていた。条件付き更新で原子的に弾く。
      const updated = await prisma.game.updateMany({
        where: { id: gameId, status: { notIn: ["finished", "cancelled"] } },
        data: { status: "cancelled", stepEndsAt: null },
      }).catch(() => null);
      if (!updated || updated.count === 0) return;
    }
    clearGameTimer(gameId);
    gameRevealIndex.delete(gameId);
    gameSpectators.delete(gameId); // P2-7: 中止したら観戦登録も消す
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
    if (active.length === 0) {
      // 2026-12-18 日次 #20: 終了済みゲームは全員 leave しても cancelled に
      // 戻さない (cancelGame 側でも弾くが、ここで state 配信のため fresh を返す)。
      if (fresh.status === "finished" || fresh.status === "cancelled") return fresh;
      await cancelGame(game.id, "all-left");
      return null;
    }
    const hostActive = active.some((p) => p.userId === fresh.hostId);
    if (hostActive) return fresh;
    const nextHost = active[0];
    await prisma.game.update({ where: { id: game.id }, data: { hostId: nextHost.userId } });
    await prisma.gamePlayer.updateMany({ where: { gameId: game.id }, data: { isHost: false } });
    await prisma.gamePlayer.update({ where: { id: nextHost.id }, data: { isHost: true } });
    return loadGameFull(game.id);
  }

  // 離脱の本体 (game:leave と切断時の離脱で共通)。ソケットのルーム退出は
  // 呼び出し側で行う (切断時はソケットが既に無いため)。
  // leftAt を立て、ホスト交代し、進行中なら全員提出済みか確認して進める。
  async function applyGameLeave(gameId, userId) {
    const game = await loadGameFull(gameId);
    if (!game) return false;
    const me = (game.players || []).find((p) => p.userId === userId);
    if (!me || me.leftAt) return false;
    // 2026-12-18 日次 #2/#7: leftAt 更新は Game 行ロックの中で行い、開始
    // トランザクションと直列化する。開始が先なら leftAt 行は残り (通常の
    // 進行中離脱)、離脱が先なら開始側が leftAt 行を除外・削除できる。
    const left = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw`SELECT id FROM "Game" WHERE id = ${gameId} FOR UPDATE`;
      if (!locked || locked.length === 0) return false;
      const current = await tx.gamePlayer.findUnique({ where: { gameId_userId: { gameId, userId } } });
      if (!current || current.leftAt) return false;
      await tx.gamePlayer.update({ where: { id: current.id }, data: { leftAt: new Date() } });
      return true;
    });
    if (!left) return false;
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
    return true;
  }

  // 発表を1つ進める (game:next の本体)。発表 index はこのプロセス内の
  // gameRevealIndex にしかないため、REST ルートからも呼べるよう関数化し、
  // global._gameRevealNext として公開する。
  async function advanceGameReveal(gameId, userId) {
    const game = await loadGameFull(gameId);
    if (!game) return { ok: false, error: "not-found" };
    // 2026-12-18 日次 #17: サーバーから除名・退出したホストが発表を
    // 進められないよう、チャンネル参加権限も確認する (socket / REST 共通)。
    if (!(await canJoinChannel(userId, game.channelId))) return { ok: false, error: "denied" };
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
  // REST ルート（Next.js API）からも呼べるよう global に出す（D-7 と同じ形）。
  // leave/kick の REST 版が最後の 1 人で cancelled にするとき、タイマー・
  // 発表 index・観戦登録の後始末もされるようにするため (2026-11-20 日次 #5)。
  global._cancelGame = cancelGame;

  // ゴーストロビーの TTL クリーンアップ (2026-11-20 日次 #1)。
  // 10 分おきに、0 人ロビーと、24 時間以上放置されたロビーを畳む。
  // 2026-11-27 日次 #5: 2 人以上のロビーにも TTL を付ける。サーバー再起動で
  // 切断猶予タイマーが消えると、2 人以上が在籍扱いのまま誰も戻らないロビーが
  // 残り、そのチャンネルで新規作成が永久に 409 になるため。
  // 最終活動 = Game.updatedAt と在籍者の最新 joinedAt の遅い方
  // (参加だけでは Game 行が更新されないため joinedAt も見る)。
  // cancelGame の expectedStatus ガードで、読み取り後に開始されていた
  // ゲームは中止しない。
  const GAME_LOBBY_TTL_MS = 24 * 60 * 60 * 1000;
  async function cleanupStaleGameLobbies() {
    try {
      const lobbies = await prisma.game.findMany({
        where: { status: "lobby" },
        select: { id: true, updatedAt: true, players: { select: { leftAt: true, joinedAt: true } } },
      });
      const now = Date.now();
      const staleIds = lobbies.filter((g) => {
        const active = (g.players || []).filter((p) => !p.leftAt);
        if (active.length === 0) return true;
        const lastActive = Math.max(
          new Date(g.updatedAt).getTime(),
          ...active.map((p) => new Date(p.joinedAt).getTime()),
        );
        return now - lastActive > GAME_LOBBY_TTL_MS;
      }).map((g) => g.id);
      for (const id of staleIds) await cancelGame(id, "lobby-expired", "lobby");
      if (staleIds.length > 0) process.stdout.write(`[info] cancelled ${staleIds.length} stale game lobb(y/ies)\n`);
    } catch (e) {
      process.stderr.write(`[error] cleanupStaleGameLobbies failed: ${e instanceof Error ? e.message : String(e)}\n`);
    }
  }
  const gameLobbyCleanupTimer = setInterval(() => { cleanupStaleGameLobbies().catch(() => {}); }, 10 * 60 * 1000);
  gameLobbyCleanupTimer.unref?.();


  // ---- スマッシュ対戦 オンライン (fighter:*) ----
  // サーバー権威の 1v1 対戦。エンジンは src/lib/fighterEngine.ts +
  // src/lib/fighterCharacters.ts から scripts/gen-fighter-server.cjs で
  // 自動生成した server/fighterEngine.generated.cjs を使う。
  // ルール変更は TS 側だけ直し、生成し直すこと (prebuild でも自動生成)。
  // クライアントは送られてくるスナップショットをそのまま描画するだけ
  // (ロールバックネットコード無し。遅延時は表示が少し遅れるが、
  // 判定は常にサーバー側なのでズレは生じない)。
  const {
    FIGHTER_CHARACTERS, FIGHTER_CHARACTER_LIST, FIGHTER_EMPTY_INPUT,
    FIGHTER_STAGES, FIGHTER_STEP, fighterCpuInputByLevel,
    fighterCreateFighter, fighterCreateMatchState, fighterGetStage,
    fighterShareStock, fighterStepMatch, fighterTickOnce,
  } = require("./server/fighterEngine.generated.cjs");

  // ---- 対戦の管理 (インメモリ) ----
  const fighterMatches = new Map();
  const FIGHTER_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  // N-GRACE30: 切断グレース 30 秒。本家にグレースの概念はなく、切断者は
  // 即 CPU に置き換わる。xcord は 30 秒を意図的な xcord 仕様として維持
  // する (再入場による復帰の一時停止＋復帰を前提にするため)。なお CPU
  // 代打は実装済み (N-2306-NEW8: 切断から 3 秒で Lv5 の CPU が代打。
  // 人間が1人も残らなければ引き分けで終える)。グレース中に相手が戻ら
  // なければ現行通り不戦敗で終える。
  const FIGHTER_DISCONNECT_GRACE_MS = 30000;
  // N-2306-NEW8: 切断者の CPU 交代までの待ち時間 (本家 SmashWiki
  // 「Quickplay」: 切断者の代わりに CPU が入るまで「数秒」かかる。
  // その間は試合を止めたままにする。3秒で代打に入る)。
  const FIGHTER_CPU_TAKEOVER_MS = 3000;
  // N-2306-NEW1: アリーナのローテーションの選択肢 (本家「Battle Arena」)。
  const FIGHTER_ARENA_ROTATIONS = ["top-two-leave", "top-one-leaves", "bottom-two-leave", "bottom-one-leaves", "winner-leaves", "loser-leaves"];
  // N-2306-NEW1: 待機列の上限 (8人。リング 8人分と同数)。
  const FIGHTER_ARENA_QUEUE_MAX = 8;
  // N-2306-NEW3: アリーナログの上限 (50件。arena-info では直近 30 件を送る)。
  const FIGHTER_ARENA_LOG_MAX = 50;
  // N-2306-NEW3: アリーナの定型文 (id はクライアントの ARENA_CANNED_MESSAGES と共通)。
  // 注意: 定型文の本家文言一覧は SmashWiki に載っていないため、実機で
  // 確認できる一般的な文言の日本語訳で実装している (本家と文言が違う可能性がある)。
  const FIGHTER_ARENA_CANNED_MESSAGES = [
    { id: "hello", text: "よろしくお願いします！" },
    { id: "gg", text: "おつかれさまでした！" },
    { id: "one-more", text: "もう1試合いきます！" },
    { id: "break", text: "休憩します" },
    { id: "thanks", text: "ありがとうございました！" },
    { id: "wait", text: "ちょっと待ってください" },
    { id: "nice", text: "ナイスファイト！" },
    { id: "goodbye", text: "抜けます、ありがとうございました" },
  ];
  // O-NEW133: 試合前/試合後のアピール定型文カタログ (id はクライアントの
  // TAUNT_MESSAGES_START/END と共通。本家全文未取得のため xcord 独自文言。
  // 追加はカタログ追記のみで済む形にする)。
  const FIGHTER_TAUNT_MESSAGES_START = [
    { id: "start-hello", text: "よろしくお願いします!" },
    { id: "start-ikuzo", text: "いくぞ!" },
    { id: "start-makenai", text: "負けないぞ!" },
    { id: "start-tanoshimou", text: "楽しもう!" },
    { id: "start-honki", text: "本気でいきます!" },
    { id: "start-otenki", text: "いい試合にしましょう!" },
    { id: "start-makenaide", text: "お手柔らかに!" },
    { id: "start-zenryoku", text: "全力でぶつかります!" },
    { id: "start-wakuwaku", text: "ワクワクしてきた!" },
    { id: "start-junbi", text: "準備はいい?" },
    { id: "start-ganbaru", text: "がんばるぞ!" },
    { id: "start-nice", text: "ナイスファイトを!" },
  ];
  const FIGHTER_TAUNT_MESSAGES_END = [
    { id: "end-gg", text: "おつかれさまでした!" },
    { id: "end-arigato", text: "ありがとうございました!" },
    { id: "end-nice", text: "ナイスファイト!" },
    { id: "end-tsuyoi", text: "強かった!" },
    { id: "end-onemore", text: "もう1試合いきます!" },
    { id: "end-kuyashii", text: "くやしい!" },
    { id: "end-yatta", text: "やった!" },
    { id: "end-tanoshikatta", text: "楽しかった!" },
    { id: "end-mata", text: "また対戦しましょう!" },
    { id: "end-goodgame", text: "いい試合でした!" },
    { id: "end-tsugi", text: "次は負けない!" },
    { id: "end-otsukare", text: "おつかれさま!" },
  ];
  // O-NEW132: 過去の対戦相手の保持上限 (本家: 直近100人)。
  const FIGHTER_PAST_OPPONENTS_MAX = 100;
  const FIGHTER_IDLE_MS = 5 * 60 * 1000;
  // R-P1-6: 終了後の試合 (リマッチ待ち) の保持期間。180 秒 (結果画面で
  // 考える時間 + リマッチの往復分)。fighterEndMatch の rematchExpiresAt
  // と掃除スイープで同じ値を使う。
  const FIGHTER_REMATCH_TTL_MS = 180 * 1000;
  // N-0706-NEW5: アリーナのタイプ (本家「Battle Arena」の8種のうち amiibo
  // バトルを除く7種。xcord に amiibo がないため対象外)。
  const FIGHTER_ARENA_TYPES = ["open", "veteran", "glory", "casual", "playground", "beginners", "elite"];
  // N-2811-NEW7: アリーナの公開範囲 (本家「Battle Arena」Visibility 節:
  // Public / Friends の2択。xcord は非公開 (コード参加のみ) を加えた3値)。
  const FIGHTER_ARENA_VISIBILITIES = ["public", "friends", "private"];
  // N-2811-NEW3: アリーナ種別の色 (本家「Battle Arena」Type 節の色。
  // 16進値は xcord 側で色名に合わせた近似値。表示への配線は
  // FighterOnline.tsx 側 (3人目への申し送り)。amiibo バトルは xcord に
  // 種別自体が無いため含まない (N-1506-NEW5 のまま)。
  const FIGHTER_ARENA_TYPE_COLORS = {
    open: "#f97316", // All Skill Levels (橙)
    veteran: "#ef4444", // Veteran Players (赤)
    glory: "#a855f7", // Glorious Smashers (紫)
    casual: "#3b82f6", // Anything Goes (青)
    playground: "#84cc16", // Playground (黄緑)
    beginners: "#808000", // Beginners Only (オリーブ)
    elite: "#eab308", // Elite Only (黄)
  };
  function fighterArenaTypeColor(v) {
    const t = fighterSanitizeArenaType(v);
    return FIGHTER_ARENA_TYPE_COLORS[t] || FIGHTER_ARENA_TYPE_COLORS.open;
  }
  // N-0706-NEW8: ランダムリプレイ観戦の予想・プレディクションポイント。
  // 予想: `${userId}\n${replayId}` -> { winner, at } (メモリのみ・TTL掃除)。
  // ポイント: userId -> { points, streak }。
  // O-NEW204: 閲覧済み履歴とポイントは DB (FighterSpecSeen /
  // FighterSpecPoints) に永続化する。再起動・デプロイ・スリープ復帰で
  // 結果既知のリプレイが再抽選されたりポイント・連勝が消えたりしない
  // ようにする。メモリ Map はキャッシュとして残し、初回アクセス時に
  // DB から復元 (fighterSpecEnsureLoaded)、更新時に DB へ書く。
  // DB 書き込み失敗は握り潰す (メモリ側で処理は継続する)。
  const fighterSpecPredictions = new Map();
  // O-NEW227: ack タイムアウト後の再試行で部屋・キュー・リマッチ申込が
  // 二重化しないよう、クライアント生成の操作ID (__opId) で短期 dedupe
  // する。同じ userId+イベント+opId の再送には、処理中なら完了を待って
  // 同じ ack を返し、完了済みなら保存した ack をそのまま返す (60秒)。
  const fighterOpDedupe = new Map();
  function fighterOpDedupeBegin(userId, event, payload) {
    const opId = payload && typeof payload === "object" && typeof payload.__opId === "string"
      && /^[A-Za-z0-9_-]{8,64}$/.test(payload.__opId) ? payload.__opId : null;
    if (!opId) return null;
    const key = userId + "\n" + event + "\n" + opId;
    const now = Date.now();
    for (const [k, v] of fighterOpDedupe) if (now - v.at > 60000) fighterOpDedupe.delete(k);
    const existing = fighterOpDedupe.get(key);
    if (existing) return { cachedPromise: existing.promise };
    let resolveFn = null;
    const promise = new Promise((res) => { resolveFn = res; });
    const entry = { at: now, promise, result: undefined };
    fighterOpDedupe.set(key, entry);
    return {
      finish: (result) => {
        if (entry.result !== undefined) return;
        entry.result = result;
        resolveFn(result);
      },
    };
  }
  const fighterSpecPoints = new Map();
  // O-NEW129: spec-random で発行した (userId, replayId) の登録。発行されて
  // いないリプレイへの予想は受け付けない (結果を知っている試合を一覧・
  // replay-get 経由で予想する経路を閉じる)。掃除は予想 Map と同じ TTL。
  const fighterSpecIssued = new Map();
  // O-NEW199: 閲覧済みリプレイ履歴 (userId -> Map<replayId, at>)。
  // spec-random の抽選・replay-get・予想・終了のいずれかで内容を見た
  // リプレイは再抽選しない (結果を知った状態で再予想してポイントを
  // 稼ぐ経路を閉じる)。メモリ上限: 1ユーザー直近500件・全体5000
  // ユーザー (どちらも古い順に落とす LRU)。O-NEW204: DB には全件残り、
  // spec-random の除外は DB 全件とメモリの和集合で行うため、LRU から
  // 落ちた分も再抽選されない。
  const FIGHTER_SPEC_SEEN_PER_USER_MAX = 500;
  const FIGHTER_SPEC_SEEN_USERS_MAX = 5000;
  const fighterSpecSeen = new Map();
  const fighterSpecLoadedUsers = new Set(); // O-NEW204: DB 復元済み userId
  const fighterSpecLoading = new Map(); // O-NEW204: userId -> Promise (復元の重複防止)
  const fighterSpecLoadFailedAt = new Map(); // O-NEW204: userId -> 失敗時刻 (再試行間隔)
  function fighterSpecMarkSeen(userId, replayId) {
    if (!userId || typeof replayId !== "string" || !replayId || replayId.length > 64) return Promise.resolve();
    let seen = fighterSpecSeen.get(userId);
    if (seen) fighterSpecSeen.delete(userId); // LRU: 直近利用を末尾へ
    else seen = new Map();
    seen.delete(replayId);
    seen.set(replayId, Date.now());
    while (seen.size > FIGHTER_SPEC_SEEN_PER_USER_MAX) seen.delete(seen.keys().next().value);
    fighterSpecSeen.set(userId, seen);
    while (fighterSpecSeen.size > FIGHTER_SPEC_SEEN_USERS_MAX) fighterSpecSeen.delete(fighterSpecSeen.keys().next().value);
    // O-NEW204: DB へも書く。await する呼び出し側は永続化完了を待てる。
    // 失敗はここで握り潰す (await しない側でも未処理拒否にならない)。
    const model = prisma.fighterSpecSeen;
    if (!model) return Promise.resolve();
    return model.upsert({
      where: { userId_replayId: { userId, replayId } },
      create: { userId, replayId },
      update: { seenAt: new Date() },
    }).then(() => {}, () => {});
  }
  function fighterSpecSeenIds(userId) {
    const seen = fighterSpecSeen.get(userId);
    return seen ? [...seen.keys()] : [];
  }
  // O-NEW204: 閲覧済み (直近500件) とポイントを DB からメモリへ復元する。
  // 復元済みなら即 return。失敗時は復元済みにせず、60秒空けて再試行する
  // (マイグレーション未適用の間も処理自体はメモリのみで継続する)。
  function fighterSpecEnsureLoaded(userId) {
    if (!userId || fighterSpecLoadedUsers.has(userId)) return Promise.resolve();
    const loading = fighterSpecLoading.get(userId);
    if (loading) return loading;
    if (Date.now() - (fighterSpecLoadFailedAt.get(userId) || 0) < 60 * 1000) return Promise.resolve();
    const p = (async () => {
      try {
        const [seenRows, pointsRow] = await Promise.all([
          prisma.fighterSpecSeen.findMany({ where: { userId }, orderBy: { seenAt: "desc" }, take: FIGHTER_SPEC_SEEN_PER_USER_MAX, select: { replayId: true, seenAt: true } }),
          prisma.fighterSpecPoints.findUnique({ where: { userId }, select: { points: true, streak: true } }),
        ]);
        // 復元前にメモリへ記録された分 (replay-get 等) は新しいので優先し、
        // DB 分は古い順に足して LRU の並び (古い→新しい) を保つ。
        const mem = fighterSpecSeen.get(userId);
        const merged = new Map();
        for (let i = seenRows.length - 1; i >= 0; i--) {
          const r = seenRows[i];
          if (r && typeof r.replayId === "string" && r.replayId) merged.set(r.replayId, r.seenAt instanceof Date ? r.seenAt.getTime() : Date.now());
        }
        if (mem) for (const [id, at] of mem) { merged.delete(id); merged.set(id, at); }
        while (merged.size > FIGHTER_SPEC_SEEN_PER_USER_MAX) merged.delete(merged.keys().next().value);
        if (merged.size) {
          fighterSpecSeen.delete(userId);
          fighterSpecSeen.set(userId, merged);
          while (fighterSpecSeen.size > FIGHTER_SPEC_SEEN_USERS_MAX) fighterSpecSeen.delete(fighterSpecSeen.keys().next().value);
        }
        if (pointsRow && !fighterSpecPoints.has(userId)) {
          fighterSpecPoints.set(userId, { points: pointsRow.points ?? 0, streak: pointsRow.streak ?? 0 });
        }
        fighterSpecLoadedUsers.add(userId);
        while (fighterSpecLoadedUsers.size > 10000) fighterSpecLoadedUsers.delete(fighterSpecLoadedUsers.values().next().value);
        fighterSpecLoadFailedAt.delete(userId);
      } catch {
        fighterSpecLoadFailedAt.set(userId, Date.now());
      } finally {
        fighterSpecLoading.delete(userId);
      }
    })();
    fighterSpecLoading.set(userId, p);
    return p;
  }
  // O-NEW204: ポイント・連勝を DB へ書く (失敗しても落とさない)。
  function fighterSpecSavePoints(userId) {
    const cur = fighterSpecPoints.get(userId);
    const model = prisma.fighterSpecPoints;
    if (!userId || !cur || !model) return Promise.resolve();
    return model.upsert({
      where: { userId },
      create: { userId, points: cur.points, streak: cur.streak },
      update: { points: cur.points, streak: cur.streak },
    }).then(() => {}, () => {});
  }
  // O-NEW206: ユーザー単位の直列化ロック (count→create 等の非原子区間を
  // 同一ユーザーで直列にする。単一プロセス前提)。
  function fighterWithUserLock(locks, userId, fn) {
    const prev = locks.get(userId) || Promise.resolve();
    let release;
    const cur = new Promise((resolve) => { release = resolve; });
    const chain = prev.then(() => cur);
    locks.set(userId, chain);
    return prev.then(fn).finally(() => {
      release();
      if (locks.get(userId) === chain) locks.delete(userId);
    });
  }
  const fighterReplayUploadLocks = new Map(); // O-NEW206
  // O-NEW129: リプレイ data から結果系フィールドを除去して返す (浅いコピー。
  // 元の row.data は書き換えない)。結果系フィールドを data に足したら
  // ここにも足すこと。
  // O-NEW179: 返却リプレイはホワイトリスト化する (任意フィールド hint/endInfo
  // 等へ勝者を埋め込んでも返らない)。正規フィールドは fighterInputReplay.ts の
  // InputReplayData のみ。players/frames/入力の入れ子も同じく絞る。
  const FIGHTER_REPLAY_TOP_KEYS = ["version", "matchId", "stageId", "stageForm", "players", "stocks", "timeLimit", "timeBattle", "handicaps", "underdogBoost", "staminaHp", "fsMeterOn", "itemsOn", "teamMode", "teamAttack", "launchRate", "hazardsOn", "tapJump", "stickSensitivity", "abSmash", "matchSeed", "colors", "total", "truncated", "frames"]; // O-NEW201: timeBattle/handicaps/underdogBoost も通す
  const FIGHTER_REPLAY_INPUT_KEYS = ["left", "right", "jump", "attack", "down", "shield", "up", "special", "grab", "taunt", "tauntDir", "stickX", "stickY"];
  function fighterWhitelistReplayInput(inp) {
    if (!inp || typeof inp !== "object" || Array.isArray(inp)) return inp;
    const out = {};
    for (const k of FIGHTER_REPLAY_INPUT_KEYS) if (k in inp) out[k] = inp[k];
    return out;
  }
  function fighterStripReplayResult(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return data;
    const copy = {};
    for (const k of FIGHTER_REPLAY_TOP_KEYS) if (k in data) copy[k] = data[k];
    if (Array.isArray(copy.players)) {
      copy.players = copy.players.map((pl) => {
        if (!pl || typeof pl !== "object" || Array.isArray(pl)) return pl;
        const out = {};
        for (const k of ["name", "charId", "team", "isCpu", "cpuLevel"]) if (k in pl) out[k] = pl[k];
        if (pl.ctl && typeof pl.ctl === "object" && !Array.isArray(pl.ctl)) {
          out.ctl = {};
          for (const k of ["tapJump", "stickSensitivity", "abSmash"]) if (k in pl.ctl) out.ctl[k] = pl.ctl[k];
        }
        return out;
      });
    }
    if (Array.isArray(copy.frames)) {
      copy.frames = copy.frames.map((f) => {
        if (!f || typeof f !== "object" || Array.isArray(f)) return f;
        const out = {};
        if ("n" in f) out.n = f.n;
        if ("a" in f) out.a = fighterWhitelistReplayInput(f.a);
        if ("b" in f) out.b = fighterWhitelistReplayInput(f.b);
        if (Array.isArray(f.inputs)) out.inputs = f.inputs.map(fighterWhitelistReplayInput);
        return out;
      });
    }
    return copy;
  }
  // 2026-11-27 入力処理 #9: 予想 Map の TTL 掃除 (10分)。
  // spec-predict は置くだけで、spec-finish されなければ永遠に残る。
  // 10分おきに 10分以上古い予想を消す (replayId/winner の長さ制限と
  // 合わせて Map の無制限膨張を防ぐ)。
  const FIGHTER_SPEC_PREDICTION_TTL_MS = 10 * 60 * 1000;
  setInterval(() => {
    const now = Date.now();
    // O-NEW213: 有効期限は再生時間に合わせた expiresAt を優先する
    // (長いリプレイ・一時停止でも10分で消えない。旧レコードは従来TTL)。
    for (const [key, pred] of fighterSpecPredictions) {
      const exp = pred && typeof pred.expiresAt === "number" ? pred.expiresAt : (pred && typeof pred.at === "number" ? pred.at + FIGHTER_SPEC_PREDICTION_TTL_MS : 0);
      if (exp && now > exp) fighterSpecPredictions.delete(key);
    }
    for (const [key, issued] of fighterSpecIssued) {
      const exp = issued && typeof issued.expiresAt === "number" ? issued.expiresAt : (issued && typeof issued.at === "number" ? issued.at + FIGHTER_SPEC_PREDICTION_TTL_MS : 0);
      if (exp && now > exp) fighterSpecIssued.delete(key);
    }
  }, 10 * 60 * 1000).unref();

  // P-D2: スマブラオンライン試合の DB 永続化 (デプロイ・スリープでの
  // サーバー再起動で対戦中の試合が途中で終わらないようにする)。
  // 試合状態は約 10KB の JSON。5 秒ごとに upsert し、起動時・再参加時に
  // 復元する。保存はベストエフォートで、失敗しても対戦は続く。
  const FIGHTER_PERSIST_INTERVAL_MS = 5000;
  const FIGHTER_PERSIST_RESTORE_TTL_MS = 15 * 60 * 1000; // 復元対象は15分以内のスナップショット
  const FIGHTER_PERSIST_GRACE_MS = 120 * 1000; // 復元後、戻ってこない側を待つ猶予
  // ONL-NEW-18: オンライン対戦のプロトコルバージョン (クライアントが
  // fighterNet.ts の FIGHTER_PROTOCOL_VERSION と同じ値を送る。違う数値
  // なら旧クライアントとして拒否する。未送信の旧クライアントは通す)。
  const FIGHTER_PROTOCOL_VERSION = 1;
  // V-2417-NEW1: オンラインのポーズ (本家スマブラSP「Rules」Ultimate・Advanced の Pausing)。
  // 1回のポーズは最大 60 秒で自動再開。1試合あたり各プレイヤー最大 3 回まで。
  // ポーズ／再開は fighter:input の bits のビット12 (4096)／ビット13 (8192)。
  // ビット10-11 は挑発の方向 (tauntDir) のため使えない。
  const FIGHTER_PAUSE_MAX_MS = 60 * 1000;
  const FIGHTER_PAUSE_MAX_COUNT = 3;
  const FIGHTER_PAUSE_BIT = 4096; // fighter:input の bits のビット12
  const FIGHTER_RESUME_BIT = 8192; // fighter:input の bits のビット13

  // ---- マリオ協力プレイ (mario:*) ----
  // ホスト権威: P1 (ホスト) のブラウザがシミュレーションを回し、P2 は入力だけ送る。
  // ホストが 15Hz でスナップショットを送り、ゲストは描画のみ。
  // サーバーは中継のみ (シミュレーションはしない)。部屋は最大2人。
  const marioCoopRooms = new Map();
  // 切断時の再参加猶予 (30秒)。猶予内に同じユーザーが戻れば部屋に復帰し、
  // 相手へ mario:peer-joined を再送する。猶予切れで mario:peer-left を送る。
  const MARIO_COOP_DISCONNECT_GRACE_MS = 30 * 1000;
  // 協力部屋の放置タイムアウト (30分)。待機中のホストは何も送らないため
  // lastActive が進まず、5分では招待リンクを貼って友達が開くまでに部屋が
  // 消えてしまった。放置部屋は最大30分メモリに残るだけ (Map 1件分) なので
  // 実害はない。切断時の30秒猶予 (MARIO_COOP_DISCONNECT_GRACE_MS) とは別物。
  const MARIO_COOP_IDLE_MS = 30 * 60 * 1000;
  // mario:input のレート制限 (1ソケットあたり秒40回)。
  const MARIO_COOP_INPUT_RATE_PER_SEC = 40;

  function marioCoopMakeCode() {
    let code = "";
    do {
      code = "";
      for (let i = 0; i < 6; i++) code += FIGHTER_CODE_CHARS[Math.floor(Math.random() * FIGHTER_CODE_CHARS.length)];
    } while (marioCoopRooms.has(code));
    return code;
  }

  function marioCoopRoomOf(socket) {
    const id = socket.data ? socket.data.marioCoopRoomId : null;
    if (!id) return null;
    return marioCoopRooms.get(id) || null;
  }

  function marioCoopCleanup(room) {
    if (!room) return;
    if (room.disconnectTimers) {
      if (room.disconnectTimers.host) clearTimeout(room.disconnectTimers.host);
      if (room.disconnectTimers.guest) clearTimeout(room.disconnectTimers.guest);
      room.disconnectTimers = { host: null, guest: null };
    }
    marioCoopRooms.delete(room.roomId);
  }

  // 明示的な退出 (mario:leave / 新しい部屋を作る・入るときの古い部屋からの退出)。
  // ホストが抜けたら部屋は続けられない (ホスト権威のため) ので部屋ごと消す。
  // ゲストが抜けたら相手へ mario:peer-left を送り、スロットを空ける。
  function marioCoopLeaveRoom(socket, room, reason) {
    const userId = socket.data.userId;
    const slot = room.hostId === userId ? 1 : room.guestId === userId ? 2 : 0;
    if (slot === 0) return;
    const key = slot === 1 ? "host" : "guest";
    if (room.disconnectTimers && room.disconnectTimers[key]) {
      clearTimeout(room.disconnectTimers[key]);
      room.disconnectTimers[key] = null;
    }
    if (slot === 1) room.hostSocketId = null;
    else room.guestSocketId = null;
    if (socket.data.marioCoopRoomId === room.roomId) socket.data.marioCoopRoomId = null;
    try { socket.leave("mario:" + room.roomId); } catch { /* noop */ }
    room.lastActive = Date.now();
    if (reason !== "leave") return;
    const otherSocketId = slot === 1 ? room.guestSocketId : room.hostSocketId;
    if (otherSocketId) io.to(otherSocketId).emit("mario:peer-left", { roomId: room.roomId, slot });
    if (slot === 1) {
      marioCoopCleanup(room);
    } else {
      room.guestId = null;
      room.guestName = null;
      room.guestSocketId = null;
    }
  }

  // 切断時の処理。ソケットだけ外し、30秒の再参加猶予タイマーを仕掛ける。
  // 猶予内に同じユーザーが mario:join で戻ればタイマーを解除し、相手へ
  // mario:peer-joined を再送する (join 側)。猶予切れで相手へ
  // mario:peer-left を送る。ホストの猶予切れは部屋ごと消す。
  function marioCoopHandleDisconnect(socket, room) {
    const userId = socket.data.userId;
    const slot = room.hostId === userId ? 1 : room.guestId === userId ? 2 : 0;
    if (slot === 0) return;
    const key = slot === 1 ? "host" : "guest";
    if (slot === 1) room.hostSocketId = null;
    else room.guestSocketId = null;
    if (socket.data.marioCoopRoomId === room.roomId) socket.data.marioCoopRoomId = null;
    try { socket.leave("mario:" + room.roomId); } catch { /* noop */ }
    room.lastActive = Date.now();
    if (!room.disconnectTimers) room.disconnectTimers = { host: null, guest: null };
    if (room.disconnectTimers[key]) clearTimeout(room.disconnectTimers[key]);
    room.disconnectTimers[key] = setTimeout(() => {
      room.disconnectTimers[key] = null;
      const sid = slot === 1 ? room.hostSocketId : room.guestSocketId;
      if (sid) return; // 再参加済み
      const otherSocketId = slot === 1 ? room.guestSocketId : room.hostSocketId;
      if (otherSocketId) io.to(otherSocketId).emit("mario:peer-left", { roomId: room.roomId, slot });
      if (slot === 1) {
        marioCoopCleanup(room);
      } else {
        room.guestId = null;
        room.guestName = null;
        room.guestSocketId = null;
      }
    }, MARIO_COOP_DISCONNECT_GRACE_MS);
    if (room.disconnectTimers[key].unref) room.disconnectTimers[key].unref();
  }

  // 30 分間動きのない協力部屋を掃除する。
  setInterval(() => {
    const now = Date.now();
    for (const room of [...marioCoopRooms.values()]) {
      if (now - room.lastActive > MARIO_COOP_IDLE_MS) marioCoopCleanup(room);
    }
  }, 60 * 1000).unref();

  // ---- リズム対戦 (versus) の部屋管理 ----
  // マリオ協力 (marioCoopRooms) と同じ作り: サーバーは中継のみ。
  // 判定・譜面は各クライアントがローカルで回すため、サーバーは
  // 進行 (時刻・判定数) と合意・妨害の検証だけを行う。
  const rhythmVersusRooms = new Map();
  // 切断時の再参加猶予 (30秒)。マリオ協力と同じ。
  const RHYTHM_VERSUS_DISCONNECT_GRACE_MS = 30 * 1000;
  // 対戦部屋の放置タイムアウト (30分)。マリオ協力と同じ。
  const RHYTHM_VERSUS_IDLE_MS = 30 * 60 * 1000;
  // 進行の中継レート制限 (1ソケットあたり秒10回。クライアントは
  // 約200ms間隔 = 5Hz で送るため、余裕を見て 10/s)。
  const RHYTHM_VERSUS_PROGRESS_RATE_PER_SEC = 10;
  const RHYTHM_VERSUS_DIFFICULTIES = ["easy", "normal", "hard", "expert"];

  function rhythmVersusMakeCode() {
    let code = "";
    do {
      code = "";
      for (let i = 0; i < 5; i++) code += FIGHTER_CODE_CHARS[Math.floor(Math.random() * FIGHTER_CODE_CHARS.length)];
    } while (rhythmVersusRooms.has(code));
    return code;
  }

  function rhythmVersusRoomOf(socket) {
    const id = socket.data ? socket.data.rhythmVersusRoomId : null;
    if (!id) return null;
    return rhythmVersusRooms.get(id) || null;
  }

  function rhythmVersusCleanup(room) {
    if (!room) return;
    if (room.disconnectTimers) {
      if (room.disconnectTimers.host) clearTimeout(room.disconnectTimers.host);
      if (room.disconnectTimers.guest) clearTimeout(room.disconnectTimers.guest);
      room.disconnectTimers = { host: null, guest: null };
    }
    rhythmVersusRooms.delete(room.roomId);
  }

  // ---- リズム対戦 (versus) の勝敗・没収 (2026-11-27 日次 #7・#17) ----
  // 勝敗の決定 (両者の結果が揃ったとき)。同点は "draw"。
  function rhythmVersusDecideWinner(room) {
    if (!room.hostResult || !room.guestResult) return null;
    if (room.hostResult.score === room.guestResult.score) return "draw";
    return room.hostResult.score > room.guestResult.score ? "host" : "guest";
  }

  // rhythm:result の送信 (勝者 + 没収情報を付ける)。送信したら phase を done にする。
  // 没収の場合、残った側の結果がまだ無ければ winner は没収から決める。
  function rhythmVersusEmitResult(room, forfeit) {
    let winner = rhythmVersusDecideWinner(room);
    if (!winner && forfeit) winner = forfeit.slot === 1 ? "guest" : "host";
    room.phase = "done";
    io.to("rhythm:" + room.roomId).emit("rhythm:result", {
      roomId: room.roomId,
      host: room.hostResult,
      guest: room.guestResult,
      winner,
      ...(forfeit ? { forfeit } : {}),
    });
    return winner;
  }

  // プレイ中の没収。抜けた側に結果が無く、相手が残っていれば没収結果を送る。
  // 抜けた側が既に結果を送り済みなら没収にせず false を返す (呼び出し側が
  // 部屋を残し、相手の finish を待つ)。発火条件は phase === "playing"
  // (rhythm:begin 送信後の 3 秒カウントダウン中を含む。合意フェーズは対象外)。
  function rhythmVersusForfeit(room, leaverKey, reason) {
    if (!room || room.phase !== "playing") return false;
    if (room[leaverKey + "Result"]) return false;
    const otherKey = leaverKey === "host" ? "guest" : "host";
    const otherSocketId = otherKey === "host" ? room.hostSocketId : room.guestSocketId;
    if (!otherSocketId) return false;
    const slot = leaverKey === "host" ? 1 : 2;
    rhythmVersusEmitResult(room, { slot, reason });
    return true;
  }

  // 明示的な退出 (rhythm:leave / 新しい部屋を作る・入るときの古い部屋からの退出)。
  // ホストが抜けたら部屋ごと消す。ゲストが抜けたらスロットを空ける。
  function rhythmVersusLeaveRoom(socket, room, reason) {
    const userId = socket.data.userId;
    const slot = room.hostId === userId ? 1 : room.guestId === userId ? 2 : 0;
    if (slot === 0) return;
    const key = slot === 1 ? "host" : "guest";
    if (room.disconnectTimers && room.disconnectTimers[key]) {
      clearTimeout(room.disconnectTimers[key]);
      room.disconnectTimers[key] = null;
    }
    if (slot === 1) room.hostSocketId = null;
    else room.guestSocketId = null;
    if (socket.data.rhythmVersusRoomId === room.roomId) socket.data.rhythmVersusRoomId = null;
    try { socket.leave("rhythm:" + room.roomId); } catch { /* noop */ }
    room.lastActive = Date.now();
    if (reason !== "leave") return;
    const otherSocketId = slot === 1 ? room.guestSocketId : room.hostSocketId;
    if (otherSocketId) io.to(otherSocketId).emit("rhythm:peer-left", { roomId: room.roomId, slot });
    // プレイ中の退出は没収扱い (2026-11-27 日次 #17)。没収結果を送ったら部屋を畳む。
    if (room.phase === "playing") {
      if (rhythmVersusForfeit(room, key, "leave")) {
        rhythmVersusCleanup(room);
        return;
      }
      // 抜けた側が結果を送り済みなら没収にせず、部屋を残して相手の finish を待つ
      // (ホストが先に終えて抜けても、残った側の finish で通常結果が出る)。
      if (room[key + "Result"]) {
        if (slot === 2) {
          room.guestId = null;
          room.guestName = null;
          room.guestSocketId = null;
        }
        return;
      }
    }
    if (slot === 1) {
      rhythmVersusCleanup(room);
    } else {
      room.guestId = null;
      room.guestName = null;
      room.guestSocketId = null;
    }
  }

  // 切断時の処理。ソケットだけ外し、30秒の再参加猶予タイマーを仕掛ける。
  // 猶予内に同じユーザーが rhythm:join で戻ればタイマーを解除し、相手へ
  // rhythm:peer-joined を再送する (join 側)。猶予切れで相手へ
  // rhythm:peer-left を送る。ホストの猶予切れは部屋ごと消す。
  function rhythmVersusHandleDisconnect(socket, room) {
    const userId = socket.data.userId;
    const slot = room.hostId === userId ? 1 : room.guestId === userId ? 2 : 0;
    if (slot === 0) return;
    const key = slot === 1 ? "host" : "guest";
    if (slot === 1) room.hostSocketId = null;
    else room.guestSocketId = null;
    if (socket.data.rhythmVersusRoomId === room.roomId) socket.data.rhythmVersusRoomId = null;
    try { socket.leave("rhythm:" + room.roomId); } catch { /* noop */ }
    room.lastActive = Date.now();
    if (!room.disconnectTimers) room.disconnectTimers = { host: null, guest: null };
    if (room.disconnectTimers[key]) clearTimeout(room.disconnectTimers[key]);
    room.disconnectTimers[key] = setTimeout(() => {
      room.disconnectTimers[key] = null;
      const sid = slot === 1 ? room.hostSocketId : room.guestSocketId;
      if (sid) return; // 再参加済み
      const otherSocketId = slot === 1 ? room.guestSocketId : room.hostSocketId;
      if (otherSocketId) io.to(otherSocketId).emit("rhythm:peer-left", { roomId: room.roomId, slot });
      // プレイ中の切断 (猶予切れ) は没収扱い (2026-11-27 日次 #17)。
      // カウントダウン中 (begin 済み・phase=playing) を含む。没収結果を
      // 送ったら部屋を畳む。抜けた側が結果を送り済みなら没収にせず、
      // 部屋を残して相手の finish を待つ。
      if (room.phase === "playing") {
        if (rhythmVersusForfeit(room, key, "disconnect")) {
          rhythmVersusCleanup(room);
          return;
        }
        if (room[key + "Result"]) return;
      }
      if (slot === 1) {
        rhythmVersusCleanup(room);
      } else {
        room.guestId = null;
        room.guestName = null;
        room.guestSocketId = null;
      }
    }, RHYTHM_VERSUS_DISCONNECT_GRACE_MS);
    if (room.disconnectTimers[key].unref) room.disconnectTimers[key].unref();
  }

  // 30 分間動きのない対戦部屋を掃除する。
  setInterval(() => {
    const now = Date.now();
    for (const room of [...rhythmVersusRooms.values()]) {
      if (now - room.lastActive > RHYTHM_VERSUS_IDLE_MS) rhythmVersusCleanup(room);
    }
  }, 60 * 1000).unref();

  // ---- フォートナイト Plan B：サーバー権威 1v1 オンライン対戦 (2026-11-25・C班) ----
  // rhythmVersus と同じ作り：1プロセス内の Map 部屋＋30秒の切断猶予＋
  // レート制限＋ack。違う点：サーバーが試合そのものを回す
  // （fortniteOnlineServer.js・20Hzティック）。クライアントは入力だけ送り、
  // 位置・向き・体力・武器・スコアはすべてサーバーが決め、20Hz の
  // スナップショット（fortnite:snapshot）で両者へ送る。クライアントから
  // 送られた位置・体力は一切信用しない（そもそも受け取らない）。
  // 対象は 1v1 デュエルだけ。大人数・BR・ボイス・観戦は次ラウンド。
  const fortniteOnlineRooms = new Map();
  const FORTNITE_ONLINE_DISCONNECT_GRACE_MS = fortniteOnline.DISCONNECT_GRACE_MS;
  const FORTNITE_ONLINE_IDLE_MS = fortniteOnline.IDLE_MS;
  // 入力のレート制限（1ソケットあたり秒30回。クライアントは 20Hz で送る）。
  const FORTNITE_ONLINE_INPUT_RATE_PER_SEC = 30;

  function fortniteOnlineRoomOf(socket) {
    const id = socket.data ? socket.data.fortniteOnlineRoomId : null;
    if (!id) return null;
    return fortniteOnlineRooms.get(id) || null;
  }

  function fortniteOnlineCleanup(match) {
    if (!match) return;
    if (match.disconnectTimers) {
      if (match.disconnectTimers.host) clearTimeout(match.disconnectTimers.host);
      if (match.disconnectTimers.guest) clearTimeout(match.disconnectTimers.guest);
      match.disconnectTimers = { host: null, guest: null };
    }
    fortniteOnlineRooms.delete(match.roomId);
  }

  // 1ティック進めてスナップショットを部屋全員へ送る（20Hz の心臓部）。
  function fortniteOnlineEmitSnapshot(match) {
    const events = fortniteOnline.tickOnlineMatch(match, Date.now());
    const snap = fortniteOnline.onlineSnapshot(match, events);
    io.to("fortnite:" + match.roomId).emit("fortnite:snapshot", snap);
    return snap;
  }

  // 猶予切れ・明示退出による不戦勝。残った側を勝者にして最終スナップ
  // ショット＋ fortnite:forfeit を送る（残った側は結果画面へ進む）。
  function fortniteOnlineForfeit(match, goneSlot) {
    if (!match || match.phase === "ended") return;
    const winnerSlot = goneSlot === 0 ? 1 : 0;
    const winner = match.fighters[winnerSlot];
    match.phase = "ended";
    match.winnerSlot = winnerSlot;
    match.winnerId = winner ? winner.id : null;
    match.endTime = match.time ?? 0;
    match.endedAt = Date.now();
    match.events.push({ type: "forfeit", winnerSlot, loserSlot: goneSlot });
    io.to("fortnite:" + match.roomId).emit("fortnite:forfeit", {
      roomId: match.roomId,
      slot: goneSlot,
      winnerSlot,
      reason: "disconnect",
    });
    const snap = fortniteOnline.onlineSnapshot(match, match.events.splice(0));
    io.to("fortnite:" + match.roomId).emit("fortnite:snapshot", snap);
  }

  // 明示的な退出（fortnite:leave / 新しい部屋を作る・入るときの古い部屋
  // からの退出）。待機中ならホストは部屋ごと消す・ゲストは枠を空ける。
  // 試合中なら残った側の不戦勝にする。
  function fortniteOnlineLeaveRoom(socket, match, reason) {
    const userId = socket.data.userId;
    const slot = fortniteOnline.slotOf(match, userId);
    if (slot < 0) return;
    const key = slot === 0 ? "host" : "guest";
    if (match.disconnectTimers && match.disconnectTimers[key]) {
      clearTimeout(match.disconnectTimers[key]);
      match.disconnectTimers[key] = null;
    }
    const me = slot === 0 ? match.host : match.guest;
    if (me) {
      me.socketId = null;
      me.connected = false;
    }
    if (socket.data.fortniteOnlineRoomId === match.roomId) socket.data.fortniteOnlineRoomId = null;
    try { socket.leave("fortnite:" + match.roomId); } catch { /* noop */ }
    match.lastActive = Date.now();
    if (reason !== "leave") return;
    const other = slot === 0 ? match.guest : match.host;
    if (other && other.socketId) {
      io.to(other.socketId).emit("fortnite:peer-left", { roomId: match.roomId, slot });
    }
    if (match.phase === "waiting") {
      if (slot === 0) {
        fortniteOnlineCleanup(match);
      } else {
        match.guest = null;
        match.fighters[1] = null;
      }
      return;
    }
    if (match.phase !== "ended") fortniteOnlineForfeit(match, slot);
  }

  // 切断時の処理。ソケットだけ外し、30秒の再参加猶予タイマーを仕掛ける。
  // 猶予内に同じユーザーが fortnite:join で戻ればタイマーを解除し、相手へ
  // fortnite:peer-joined を再送する（join 側）。猶予切れで相手へ
  // fortnite:peer-left を送り、試合中なら不戦勝、待機中ならホストは部屋ごと
  // 消す・ゲストは枠を空ける。
  function fortniteOnlineHandleDisconnect(socket, match) {
    const userId = socket.data.userId;
    const slot = fortniteOnline.slotOf(match, userId);
    if (slot < 0) return;
    const key = slot === 0 ? "host" : "guest";
    const me = slot === 0 ? match.host : match.guest;
    if (me) {
      me.socketId = null;
      me.connected = false;
    }
    if (socket.data.fortniteOnlineRoomId === match.roomId) socket.data.fortniteOnlineRoomId = null;
    try { socket.leave("fortnite:" + match.roomId); } catch { /* noop */ }
    match.lastActive = Date.now();
    if (!match.disconnectTimers) match.disconnectTimers = { host: null, guest: null };
    if (match.disconnectTimers[key]) clearTimeout(match.disconnectTimers[key]);
    const other = slot === 0 ? match.guest : match.host;
    if (other && other.socketId) {
      io.to(other.socketId).emit("fortnite:peer-left", {
        roomId: match.roomId,
        slot,
        graceMs: FORTNITE_ONLINE_DISCONNECT_GRACE_MS,
      });
    }
    match.disconnectTimers[key] = setTimeout(() => {
      match.disconnectTimers[key] = null;
      if (me && me.socketId) return; // 再参加済み
      if (match.phase === "waiting") {
        if (slot === 0) {
          fortniteOnlineCleanup(match);
        } else {
          match.guest = null;
          match.fighters[1] = null;
        }
        return;
      }
      if (match.phase === "ended") return;
      fortniteOnlineForfeit(match, slot);
    }, FORTNITE_ONLINE_DISCONNECT_GRACE_MS);
    if (match.disconnectTimers[key].unref) match.disconnectTimers[key].unref();
  }

  // 20Hz のティック＋放置掃除（全オンライン試合を1本のタイマーで回す）。
  // waiting は掃除だけ、ended は60秒保持してから消す（遅れて届く
  // スナップショット／再参加のため）。
  setInterval(() => {
    const now = Date.now();
    for (const match of [...fortniteOnlineRooms.values()]) {
      try {
        if (match.phase === "ended") {
          if (match.endedAt && now - match.endedAt > fortniteOnline.ENDED_KEEP_MS) {
            fortniteOnlineCleanup(match);
          }
          continue;
        }
        if (match.phase === "waiting") {
          if (now - match.lastActive > FORTNITE_ONLINE_IDLE_MS) fortniteOnlineCleanup(match);
          continue;
        }
        fortniteOnlineEmitSnapshot(match);
        if (now - match.lastActive > FORTNITE_ONLINE_IDLE_MS) fortniteOnlineCleanup(match);
      } catch (e) {
        process.stderr.write("[error] fortnite online tick failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
      }
    }
  }, fortniteOnline.TICK_MS).unref();

  // ===== 卓球オンライン 1v1（tableTennisServer.js。フォートナイト Plan B と同じ構成）=====
  // 部屋はサーバープロセス内の Map。20Hz ティックでスナップショットを配信する。
  // クライアントは入力（tabletennis:input）だけ送り、位置・スコアはスナップショットで受け取る。
  const TABLETENNIS_ONLINE_DISCONNECT_GRACE_MS = tableTennisOnline.DISCONNECT_GRACE_MS;
  const TABLETENNIS_ONLINE_IDLE_MS = tableTennisOnline.IDLE_MS;
  const TABLETENNIS_ONLINE_INPUT_RATE_PER_SEC = 30;

  const tableTennisOnlineRooms = new Map();

  function tableTennisOnlineRoomOf(socket) {
    const id = socket.data.tableTennisOnlineRoomId;
    if (!id) return null;
    return tableTennisOnlineRooms.get(id) || null;
  }

  function tableTennisOnlineCleanup(match) {
    if (!match) return;
    if (match.disconnectTimers) {
      if (match.disconnectTimers.host) clearTimeout(match.disconnectTimers.host);
      if (match.disconnectTimers.guest) clearTimeout(match.disconnectTimers.guest);
      match.disconnectTimers = { host: null, guest: null };
    }
    tableTennisOnlineRooms.delete(match.roomId);
  }

  // 1ティック進めてスナップショットを部屋全員へ送る（20Hz の心臓部）。
  function tableTennisOnlineEmitSnapshot(match) {
    const events = tableTennisOnline.tickMatch(match, Date.now());
    const snap = tableTennisOnline.matchSnapshot(match, events);
    io.to("tabletennis:" + match.roomId).emit("tabletennis:snapshot", snap);
    return snap;
  }

  // 猶予切れ・明示退出による不戦勝。残った側を勝者にして最終スナップ
  // ショット＋ tabletennis:forfeit を送る（残った側は結果画面へ進む）。
  function tableTennisOnlineForfeit(match, goneSlot) {
    if (!match || match.phase === "ended") return;
    if (!tableTennisOnline.forfeitMatch(match, goneSlot)) return;
    const winnerSlot = goneSlot === 0 ? 1 : 0;
    io.to("tabletennis:" + match.roomId).emit("tabletennis:forfeit", {
      roomId: match.roomId,
      slot: goneSlot,
      winnerSlot,
      reason: "disconnect",
    });
    const snap = tableTennisOnline.matchSnapshot(match, match.events.splice(0));
    io.to("tabletennis:" + match.roomId).emit("tabletennis:snapshot", snap);
  }

  // 明示的な退出（tabletennis:leave / 新しい部屋を作る・入るときの古い部屋
  // からの退出）。待機中ならホストは部屋ごと消す・ゲストは枠を空ける。
  // 試合中なら残った側の不戦勝にする。
  function tableTennisOnlineLeaveRoom(socket, match, reason) {
    const userId = socket.data.userId;
    const slot = tableTennisOnline.slotOf(match, userId);
    if (slot < 0) return;
    const key = slot === 0 ? "host" : "guest";
    if (match.disconnectTimers && match.disconnectTimers[key]) {
      clearTimeout(match.disconnectTimers[key]);
      match.disconnectTimers[key] = null;
    }
    const me = slot === 0 ? match.host : match.guest;
    if (me) {
      me.socketId = null;
      me.connected = false;
    }
    if (socket.data.tableTennisOnlineRoomId === match.roomId) socket.data.tableTennisOnlineRoomId = null;
    try { socket.leave("tabletennis:" + match.roomId); } catch { /* noop */ }
    match.lastActive = Date.now();
    if (reason !== "leave") return;
    const other = slot === 0 ? match.guest : match.host;
    if (other && other.socketId) {
      io.to(other.socketId).emit("tabletennis:peer-left", { roomId: match.roomId, slot });
    }
    if (match.phase === "waiting") {
      if (slot === 0) {
        tableTennisOnlineCleanup(match);
      } else {
        match.guest = null;
        match.paddles[1] = null;
      }
      return;
    }
    if (match.phase !== "ended") tableTennisOnlineForfeit(match, slot);
  }

  // 切断時の処理。ソケットだけ外し、30秒の再参加猶予タイマーを仕掛ける。
  // 猶予内に同じユーザーが tabletennis:join で戻ればタイマーを解除し、相手へ
  // tabletennis:peer-joined を再送する（join 側）。猶予切れで相手へ
  // tabletennis:peer-left を送り、試合中なら不戦勝、待機中ならホストは部屋ごと
  // 消す・ゲストは枠を空ける。
  function tableTennisOnlineHandleDisconnect(socket, match) {
    const userId = socket.data.userId;
    const slot = tableTennisOnline.slotOf(match, userId);
    if (slot < 0) return;
    const key = slot === 0 ? "host" : "guest";
    const me = slot === 0 ? match.host : match.guest;
    if (me) {
      me.socketId = null;
      me.connected = false;
    }
    if (socket.data.tableTennisOnlineRoomId === match.roomId) socket.data.tableTennisOnlineRoomId = null;
    try { socket.leave("tabletennis:" + match.roomId); } catch { /* noop */ }
    match.lastActive = Date.now();
    if (!match.disconnectTimers) match.disconnectTimers = { host: null, guest: null };
    if (match.disconnectTimers[key]) clearTimeout(match.disconnectTimers[key]);
    const other = slot === 0 ? match.guest : match.host;
    if (other && other.socketId) {
      io.to(other.socketId).emit("tabletennis:peer-left", {
        roomId: match.roomId,
        slot,
        graceMs: TABLETENNIS_ONLINE_DISCONNECT_GRACE_MS,
      });
    }
    match.disconnectTimers[key] = setTimeout(() => {
      match.disconnectTimers[key] = null;
      if (me && me.socketId) return; // 再参加済み
      if (match.phase === "waiting") {
        if (slot === 0) {
          tableTennisOnlineCleanup(match);
        } else {
          match.guest = null;
          match.paddles[1] = null;
        }
        return;
      }
      if (match.phase === "ended") return;
      tableTennisOnlineForfeit(match, slot);
    }, TABLETENNIS_ONLINE_DISCONNECT_GRACE_MS);
    if (match.disconnectTimers[key].unref) match.disconnectTimers[key].unref();
  }

  // 20Hz のティック＋放置掃除（全オンライン試合を1本のタイマーで回す）。
  // waiting は掃除だけ、ended は60秒保持してから消す（遅れて届く
  // スナップショット／再参加のため）。
  setInterval(() => {
    const now = Date.now();
    for (const match of [...tableTennisOnlineRooms.values()]) {
      try {
        if (match.phase === "ended") {
          if (match.endedAt && now - match.endedAt > tableTennisOnline.ENDED_KEEP_MS) {
            tableTennisOnlineCleanup(match);
          }
          continue;
        }
        if (match.phase === "waiting") {
          if (now - match.lastActive > TABLETENNIS_ONLINE_IDLE_MS) tableTennisOnlineCleanup(match);
          continue;
        }
        tableTennisOnlineEmitSnapshot(match);
        if (now - match.lastActive > TABLETENNIS_ONLINE_IDLE_MS) tableTennisOnlineCleanup(match);
      } catch (e) {
        process.stderr.write("[error] tabletennis online tick failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
      }
    }
  }, tableTennisOnline.TICK_MS).unref();

  function fighterMakeCode() {
    let code = "";
    do {
      code = "";
      for (let i = 0; i < 5; i++) code += FIGHTER_CODE_CHARS[Math.floor(Math.random() * FIGHTER_CODE_CHARS.length)];
    } while (fighterMatches.has(code));
    return code;
  }

  function fighterMatchOf(socket) {
    const id = socket.data ? socket.data.fighterMatchId : null;
    if (!id) return null;
    return fighterMatches.get(id) || null;
  }

  // N-ARENA: バトルアリーナ (観戦) 用ヘルパー。観戦者は試合のプレイヤー
  // としては扱わず、socket.data.fighterSpectateId で別管理する。
  // パスワードは平文で持たず、試合ごとの salt 付き SHA-256 ハッシュで比較する。
  function fighterArenaPasswordHash(password, salt) {
    if (!salt) return null;
    return crypto.createHash("sha256").update(salt + ":" + String(password ?? "")).digest("hex");
  }
  // O-NEW184: アリーナパスワード試行の入口横断共通制限。入口 (join /
  // spectate / arena-join-queue) ごとに別キーだったため、入口を変えると
  // 実質試行回数が増えていた。失敗回数をユーザー×アリーナで共通に数え
  // (10回/分)、アリーナ全体でも上限を掛ける (60回/分・複数アカウント対策)。
  // 成功したらユーザー分の失敗記録は消す。
  const fighterArenaPwFailures = new Map(); // key -> number[] (失敗時刻)
  function fighterArenaPwBucket(key, now) {
    const arr = (fighterArenaPwFailures.get(key) || []).filter((t) => now - t < 60 * 1000);
    if (arr.length > 0) fighterArenaPwFailures.set(key, arr);
    else fighterArenaPwFailures.delete(key);
    return arr;
  }
  function fighterArenaPwLimited(userId, matchId) {
    const now = Date.now();
    return fighterArenaPwBucket("u:" + userId + ":" + matchId, now).length >= 10
      || fighterArenaPwBucket("a:" + matchId, now).length >= 60;
  }
  function fighterArenaPwRecordFailure(userId, matchId) {
    const now = Date.now();
    for (const key of ["u:" + userId + ":" + matchId, "a:" + matchId]) {
      const arr = fighterArenaPwBucket(key, now);
      arr.push(now);
      fighterArenaPwFailures.set(key, arr);
    }
    if (fighterArenaPwFailures.size > 2000) {
      for (const key of [...fighterArenaPwFailures.keys()]) fighterArenaPwBucket(key, now);
    }
  }
  function fighterArenaPwRecordSuccess(userId, matchId) {
    fighterArenaPwFailures.delete("u:" + userId + ":" + matchId);
  }
  // 照合共通処理: "ok" | "wrong-password" | "rate-limited"
  function fighterArenaCheckPassword(match, userId, rawPw) {
    if (!match || !match.arenaPasswordHash) return "ok";
    if (fighterArenaPwLimited(userId, match.id)) return "rate-limited";
    const pwStr = typeof rawPw === "string" ? rawPw : (typeof rawPw === "number" ? String(rawPw) : "");
    if (fighterArenaPasswordHash(pwStr, match.arenaPasswordSalt) !== match.arenaPasswordHash) {
      fighterArenaPwRecordFailure(userId, match.id);
      return "wrong-password";
    }
    fighterArenaPwRecordSuccess(userId, match.id);
    return "ok";
  }
  function fighterSpectateOf(socket) {
    const id = socket.data ? socket.data.fighterSpectateId : null;
    if (!id) return null;
    return fighterMatches.get(id) || null;
  }
  function fighterSpectatorList(match) {
    if (!match) return [];
    if (!Array.isArray(match.spectators)) match.spectators = [];
    return match.spectators;
  }
  // O-NEW105: アリーナの総人数 (対戦者・待機列・観戦者・観戦待ちの
  // ユーザーID の重複を除いた人数)。観戦しながら待機列に入れるため
  // (N-2306-NEW4)、素朴な加算では二重計数になる。協力プレイの同一
  // ユーザー (2スロット) も 1人と数える。切断猶予中のスロットも在籍。
  function fighterArenaTotalCount(match) {
    if (!match) return 0;
    const ids = new Set();
    if (Array.isArray(match.players)) for (const p of match.players) if (p && p.userId) ids.add(p.userId);
    if (Array.isArray(match.waitingQueue)) for (const q of match.waitingQueue) if (q && q.userId) ids.add(q.userId);
    for (const s of fighterSpectatorList(match)) if (s && s.userId) ids.add(s.userId);
    if (Array.isArray(match.pendingSpectators)) for (const q of match.pendingSpectators) if (q && q.userId) ids.add(q.userId);
    return ids.size;
  }
  // O-NEW105: 総人数の上限 = maxPlayers (本家 Battle Arena の最大人数
  // 2〜8人はアリーナ総人数)。アリーナのみ。非アリーナは従来通り。
  function fighterArenaIsFull(match) {
    if (!match || !match.arena) return false;
    const maxPlayers = typeof match.maxPlayers === "number" ? match.maxPlayers : 2;
    return fighterArenaTotalCount(match) >= maxPlayers;
  }
  // O-NEW128: 戦闘力変動は本人の分だけ配信する。他者の分は {slot, charId}
  // のみに絞る (結果再表示の勝敗・キャラ表示にはそれで足りる)。
  // match.endInfo 本体は全員分のまま保持し、配信時にここを通す。
  // userId が null (観戦者向け) のときは全員分を絞る。
  function fighterEndInfoFor(endInfo, userId) {
    if (!endInfo || !Array.isArray(endInfo.ratings)) return endInfo;
    return {
      ...endInfo,
      ratings: endInfo.ratings.map((r) => (
        r && userId && r.userId === userId ? r : { slot: r ? r.slot : 0, charId: r ? r.charId : "" }
      )),
    };
  }
  // N-ARENA: 観戦スナップショット (軽量)。state 全体は送らず、描画に必要な
  // フィールドだけ抜き出す。1回の組み立てで全観戦者へ同じものを送る。
  function fighterBuildSpecSnapshot(match) {
    const st = match.state || {};
    const fighters = (st.fighters || []).map((f, i) => {
      const p = (match.players || [])[i];
      // N-ARENA: 観戦画面の姿勢表示用ラベル (コスト小の派生値。攻撃中は技名付き)。
      let label = "idle";
      if (f.eliminated || (f.stocks || 0) <= 0) label = "eliminated";
      else if (f.respawn > 0) label = "respawn";
      else if (f.ledge) label = "ledge";
      else if (f.attack && f.attack.kind) label = "attack:" + f.attack.kind;
      else if (f.hitstun > 0) label = "hitstun";
      else if (f.tumble) label = "tumble";
      else if (f.dodge) label = "dodge";
      else if (f.shielding) label = "shield";
      else if (f.downed) label = "downed";
      else if (f.crouchT > 0) label = "crouch";
      else if (!f.grounded) label = "air";
      else if (Math.abs(f.vx || 0) > 50) label = "run";
      return {
        slot: i + 1, name: (p && p.name) || f.name || "", charId: f.charId || "",
        pct: typeof f.damage === "number" ? Math.round(f.damage * 10) / 10 : 0,
        stocks: f.stocks || 0,
        x: typeof f.x === "number" ? Math.round(f.x) : 0,
        y: typeof f.y === "number" ? Math.round(f.y) : 0,
        facing: f.facing || 1, state: label,
      };
    });
    const timeLeft = st.timeLimit > 0
      ? Math.max(0, Math.round((st.timeLimit - (st.fightTime || 0)) * 10) / 10) : null;
    return {
      matchId: match.id, status: match.status, stageId: match.stageId,
      tick: match.simTick || 0, at: Date.now(),
      timeLeft, fighters, over: !!st.over, winner: st.winner || 0, jokerFsDirect: !!st.jokerFsDirect,
    };
  }
  function fighterEmitArenaUpdate(match) {
    if (!match) return;
    const payload = {
      matchId: match.id,
      // O-NEW111: 参加者一覧にチーム色 (0=赤/1=青、-1=なし) を載せる
      // (ロビーのチーム色バッジ用)。
      players: match.players.map((p, i) => (p ? { slot: p.slot, name: p.name, userId: p.userId, team: Array.isArray(match.teams) ? (match.teams[i] ?? -1) : -1 } : null)),
      // O-NEW111: チーム戦かどうかも配信する (参加者が部屋の形式を知るため)。
      teamMode: !!match.teamMode,
      // O-NEW107: 味方攻撃も配信する。
      teamAttack: !!match.teamAttack,
      spectators: fighterSpectatorList(match).map((s) => ({ userId: s.userId, name: s.name })),
      // O-NEW121: 観戦待ち (次試合から観戦) も配信する (ホストが把握・キックできる)。
      pendingSpectators: (Array.isArray(match.pendingSpectators) ? match.pendingSpectators : []).map((sp) => ({ userId: sp.userId, name: sp.name })),
      spectatorCount: fighterSpectatorList(match).length, status: match.status,
      // O-NEW171: 保留中ルールも配信する (次試合で突然変わらないように)。
      pendingRules: fighterPendingArenaRulesPayload(match),
      // N-2306-NEW1/3/5: 待機列・ログ・ローテーション・タイプも載せる。
      waitingQueue: fighterArenaQueueList(match),
      arenaLog: Array.isArray(match.arenaLog) ? match.arenaLog.slice(-30) : [],
      rotation: fighterSanitizeArenaRotation(match.rotation, match.teamMode, match.maxPlayers),
      arenaType: fighterSanitizeArenaType(match.arenaType),
      arenaTypeColor: fighterArenaTypeColor(match.arenaType),
      // N-0706-NEW6/NEW7: 部屋BGM (ロビー曲)・ボイスチャットの可否も載せる。
      bgm: fighterSanitizeArenaBgm(match.bgm),
      voiceEnabled: !!match.voiceEnabled,
    };
    fighterEmitToArenaMembers(match, "fighter:arena-update", payload);
  }
  // N-ARENA: 観戦者を外すだけの処理。fighterAfterFighterGone / fighterEndMatch /
  // レディアップ / リマッチには一切触れない (試合への影響なし)。
  function fighterRemoveSpectator(match, socket, reason, opts) {
    if (!match || !socket) return false;
    // N-2306-NEW7: 観戦待ち (pendingSpectators) にいる場合も外す
    // (試合中の入室で次試合まで待たされている人。観戦リストにはいない)。
    if (Array.isArray(match.pendingSpectators)) {
      const pidx = match.pendingSpectators.findIndex((s) => s.socketId === socket.id);
      if (pidx >= 0) {
        match.pendingSpectators.splice(pidx, 1);
        if (socket.data && socket.data.fighterSpectateId === match.id) socket.data.fighterSpectateId = null;
        try { socket.leave("fighter-spec:" + match.id); } catch { /* noop */ }
        match.lastActive = Date.now();
        fighterEmitArenaUpdate(match);
        // O-NEW175: メンバーでなくなったらボイス在籍も外す (待機列等に
        // 残っている間は fighterArenaVoiceRemoveSocket が残す)。
        if (!(opts && opts.keepVoice)) fighterArenaVoiceRemoveSocket(match, socket.id, reason === "kicked");
        return true;
      }
    }
    const list = fighterSpectatorList(match);
    const idx = list.findIndex((s) => s.socketId === socket.id);
    if (idx < 0) {
      if (socket.data && socket.data.fighterSpectateId === match.id) socket.data.fighterSpectateId = null;
      if (!(opts && opts.keepVoice)) fighterArenaVoiceRemoveSocket(match, socket.id, reason === "kicked");
      return false;
    }
    list.splice(idx, 1);
    if (socket.data && socket.data.fighterSpectateId === match.id) socket.data.fighterSpectateId = null;
    try { socket.leave("fighter-spec:" + match.id); } catch { /* noop */ }
    match.lastActive = Date.now();
    fighterEmitArenaUpdate(match);
    // O-NEW175: 同上。
    if (!(opts && opts.keepVoice)) fighterArenaVoiceRemoveSocket(match, socket.id, reason === "kicked");
    return true;
  }
  function fighterArenaInfoPayload(match) {
    const host = match.players && match.players[0];
    // O-NEW111: 参加者一覧にチーム色を載せる (参加前確認・ロビーのバッジ用)。
    const players = match.players.map((p, i) => (p ? { slot: p.slot, name: p.name, userId: p.userId, team: Array.isArray(match.teams) ? (match.teams[i] ?? -1) : -1 } : null));
    return {
      matchId: match.id, status: match.status, arena: !!match.arena,
      // N-ARENA-MISMATCH: 部屋が存在する場合は exists: true を必ず載せる
      // (クライアントの getArenaInfo / handleArenaInfoCheck が !exists で
      // 常にエラー側へ行くのを防ぐ)。
      exists: true,
      stageId: match.stageId,
      hasPassword: !!match.arenaPasswordHash,
      // N-2811-NEW7: 公開範囲 (3値)。isPublic は旧クライアント互換のため
      // 一覧側に残してあるが、arena-info 側は visibility のみ載せる。
      visibility: fighterSanitizeArenaVisibility(match.arenaVisibility, match.isPublic),
      rules: {
        stocks: match.stocks, timeLimit: match.timeLimit, stageId: match.stageId,
        // S-2911-NEW154: タイム戦 (true のとき無限ストック・ポイント制)。
        timeBattle: !!match.timeBattle,
        stageMode: fighterSanitizeStageMode(match.stageMode), maxPlayers: match.players.length,
        firstTo: match.firstTo ?? 0, handicaps: match.handicaps ?? [], underdogBoost: !!match.underdogBoost,
        // O-NEW111: チーム戦かどうか (参加前確認・ロビー表示・参加時の
        // チーム選択表示に使う。従来は無く、参加者は形式を知れなかった)。
        teamMode: !!match.teamMode,
        // O-NEW107: 味方攻撃 (チーム戦のときだけ意味を持つ)。
        teamAttack: !!match.teamAttack,
        // N-2306-NEW1/5: ローテーション・タイプもルールに載せる。
        rotation: fighterSanitizeArenaRotation(match.rotation, match.teamMode, match.maxPlayers),
        arenaType: fighterSanitizeArenaType(match.arenaType),
        arenaTypeColor: fighterArenaTypeColor(match.arenaType),
        // N-0706-NEW6/NEW7: 部屋BGM (ロビー曲)・ボイスチャットの可否。
        bgm: fighterSanitizeArenaBgm(match.bgm),
        voiceEnabled: !!match.voiceEnabled,
        // S-2911-NEW219 段階B: 体力制・FSメーター・ふっとび率・ハザードも
        // 参加者・観戦者に見えるよう載せる。
        staminaHp: match.staminaHp ?? match.state?.staminaHp ?? 0,
        fsMeterOn: !!match.fsMeterOn,
        launchRate: match.launchRate ?? match.state?.launchRate ?? 1,
        hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true,
      },
      // N-2306-NEW1/3/5: 待機列・ログ・試合数・連勝数。
      waitingQueue: fighterArenaQueueList(match),
      arenaLog: Array.isArray(match.arenaLog) ? match.arenaLog.slice(-30) : [],
      arenaBattles: match.arenaBattles || 0,
      arenaStreaks: fighterArenaStreaksList(match),
      players,
      // N-ARENA-MISMATCH: players と同じ配列を arenaPlayers でも送る
      // (クライアントが res.arenaPlayers を読む箇所があるため)。
      arenaPlayers: players,
      spectatorCount: fighterSpectatorList(match).length,
      // O-NEW121: 観戦者・観戦待ちも arena-info で返す (キック用 userId 付き)。
      spectators: fighterSpectatorList(match).map((sp) => ({ userId: sp.userId, name: sp.name })),
      pendingSpectators: (Array.isArray(match.pendingSpectators) ? match.pendingSpectators : []).map((sp) => ({ userId: sp.userId, name: sp.name })),
      maxSpectators: typeof match.maxSpectators === "number" ? match.maxSpectators : 8,
      // O-NEW171: 保留中ルール (次の試合から適用) も返す。
      pendingRules: fighterPendingArenaRulesPayload(match),
      hostName: host ? host.name : null,
      // N-0706-NEW6/NEW7: 部屋BGM (ロビー曲)・ボイスチャットの可否 (トップレベルにも載せる)。
      bgm: fighterSanitizeArenaBgm(match.bgm),
      voiceEnabled: !!match.voiceEnabled,
    };
  }

  // N-2306-NEW1: ローテーションの値を正規化する (不正値は既定へ)。
  // チーム戦は Winner / Loser Leaves のみ (それ以外は loser-leaves へ)。
  // チーム戦以外で Winner / Loser Leaves は bottom-one-leaves へ。
  // N-2811-NEW2: 1対1 (playerCount === 2) では Top Two / Bottom Two Leave
  // は本家で選択不可のため One Leave へ寄せる (SmashWiki「Battle Arena」
  // Rotation 節)。playerCount が渡されない呼び出しでは従来通り変換しない。
  // UI 側の選択不可表示は FighterOnline.tsx 側 (3人目への申し送り)。
  function fighterSanitizeArenaRotation(v, teamMode, playerCount) {
    let r = typeof v === "string" && FIGHTER_ARENA_ROTATIONS.includes(v) ? v : "bottom-one-leaves";
    if (teamMode) {
      if (r !== "winner-leaves" && r !== "loser-leaves") r = "loser-leaves";
    } else if (r === "winner-leaves" || r === "loser-leaves") {
      r = "bottom-one-leaves";
    }
    if (playerCount === 2) {
      if (r === "top-two-leave") r = "top-one-leaves";
      if (r === "bottom-two-leave") r = "bottom-one-leaves";
    }
    return r;
  }
  // N-2306-NEW5 / N-0706-NEW5: アリーナのタイプを正規化する (不正値は open へ)。
  // 本家「Battle Arena」の8種のうち amiibo バトルを除く7種を受け付ける。
  // ゲート (入場制限) が必要なのは beginners / elite のみで、他はラベルとして通す。
  function fighterSanitizeArenaType(v) {
    return typeof v === "string" && FIGHTER_ARENA_TYPES.includes(v) ? v : "open";
  }
  // N-2811-NEW7: アリーナの公開範囲を正規化する (不正値は isPublic
  // (旧クライアント) が true なら public、それ以外は private へ寄せる。
  // 旧セーブ・旧クライアント互換: visibility が無い match は isPublic で読む)。
  function fighterSanitizeArenaVisibility(v, isPublic) {
    if (typeof v === "string" && FIGHTER_ARENA_VISIBILITIES.includes(v)) return v;
    return isPublic === true ? "public" : "private";
  }
  // N-0706-NEW6: アリーナの部屋BGM (ロビー曲) を正規化する。曲リスト自体は
  // ハードコードせず、クライアントが既存のステージBGMから決める識別子を
  // 短い文字列 [a-z0-9-]・最大64文字として受け付ける。それ以外は "default" に寄せる。
  function fighterSanitizeArenaBgm(v) {
    if (typeof v !== "string") return "default";
    const s = v.trim().toLowerCase();
    return /^[a-z0-9-]{1,64}$/.test(s) ? s : "default";
  }
  // O-NEW109: 操作設定 (タップジャンプ・スティック感度・A+Bスマッシュ) の
  // 正規化。不正値は既定 (ON・中・OFF) に寄せる。プレイヤー別に保持する。
  function fighterSanitizeCtl(payload) {
    return {
      tapJump: typeof payload?.tapJump === "boolean" ? payload.tapJump : true,
      stickSensitivity: [0.5, 1, 1.5].includes(payload?.stickSensitivity) ? payload.stickSensitivity : 1,
      abSmash: payload?.abSmash === true,
    };
  }
  // O-NEW109: スロット保持の ctl をファイターへ直接写す (参加・昇格の
  // 作り直し直後用。再構築を待たずに反映するため)。ctl が無ければ何も
  // しない (エンジンの state フォールバックに任せる)。
  function fighterApplyCtlToFighter(match, slot) {
    const ctl = match && match.players && match.players[slot] ? match.players[slot].ctl : null;
    const f = match && match.state && Array.isArray(match.state.fighters) ? match.state.fighters[slot] : null;
    if (!ctl || !f) return;
    if (typeof ctl.tapJump === "boolean") f.tapJump = ctl.tapJump;
    if (typeof ctl.stickSensitivity === "number") f.stickSensitivity = ctl.stickSensitivity;
    if (typeof ctl.abSmash === "boolean") f.abSmash = ctl.abSmash;
  }
  // O-NEW109: 状態再構築の players[] 要素へ載せる ctl 部分 (スロットに
  // ctl が無ければ空オブジェクト = 未指定で state フォールバック)。
  function fighterCtlSpread(match, slot) {
    const ctl = match && match.players && match.players[slot] ? match.players[slot].ctl : null;
    if (!ctl) return {};
    return { tapJump: ctl.tapJump, stickSensitivity: ctl.stickSensitivity, abSmash: ctl.abSmash };
  }
  // N-2306-NEW3: アリーナログに1行追加する (上限 50 件で古いものから捨てる)。
  function fighterArenaLogPush(match, kind, text, name) {
    if (!match) return;
    if (!Array.isArray(match.arenaLog)) match.arenaLog = [];
    match.arenaLog.push({ at: Date.now(), kind, text, ...(name ? { name } : {}) });
    if (match.arenaLog.length > FIGHTER_ARENA_LOG_MAX) match.arenaLog.splice(0, match.arenaLog.length - FIGHTER_ARENA_LOG_MAX);
  }
  // N-2306-NEW1: 待機列をクライアント向けの形にする (1 始まりの順番付き)。
  function fighterArenaQueueList(match) {
    const q = Array.isArray(match.waitingQueue) ? match.waitingQueue : [];
    return q.map((e, i) => ({ userId: e.userId, name: e.name, position: i + 1 }));
  }
  // N-2306-NEW3: 連勝数をクライアント向けの形にする (連勝が多い順)。
  function fighterArenaStreaksList(match) {
    const st = match.arenaStreaks || {};
    // O-NEW77: 個人成績 (wins/losses/games) も載せる。旧記録 (数値なし) は 0。
    return Object.entries(st).map(([userId, v]) => ({ userId, name: v.name, streak: v.streak, wins: v.wins || 0, losses: v.losses || 0, games: v.games || 0 }))
      .sort((a, b) => (b.wins - a.wins) || (b.streak - a.streak));
  }
  // N-2306-NEW1/2/3: アリーナの全員へ送る (対戦者ルーム・観戦ルームに加え、
  // 待機列・観戦待ちのソケットへ直接送る。待機列の人は fighter: ルームに
  // いないため、ルーム送信だけでは届かない)。
  function fighterEmitToArenaMembers(match, event, payload) {
    if (!match) return;
    try { io.to("fighter:" + match.id).emit(event, payload); } catch { /* noop */ }
    try { io.to("fighter-spec:" + match.id).emit(event, payload); } catch { /* noop */ }
    const ids = new Set();
    if (Array.isArray(match.waitingQueue)) for (const q of match.waitingQueue) if (q.socketId) ids.add(q.socketId);
    if (Array.isArray(match.pendingSpectators)) for (const q of match.pendingSpectators) if (q.socketId) ids.add(q.socketId);
    for (const id of ids) {
      try { io.to(id).emit(event, payload); } catch { /* noop */ }
    }
  }
  // N-2306-NEW5: そのユーザーがエリートのファイターを1つでも持つか。
  // fighterRating の全行を調べ、1つでもエリートなら true。
  async function fighterUserHasAnyElite(userId) {
    try {
      const rows = await prisma.fighterRating.findMany({ where: { userId } });
      for (const row of rows) {
        if (fighterIsElite(row.charId, row.rating, row.wins, row.losses)) return true;
      }
      return false;
    } catch { return false; }
  }
  // N-2306-NEW5: アリーナのタイプによる入場チェック。通れば null、
  // 弾く場合はエラー文字列 ("not-elite" / "is-elite") を返す。
  // N-0706-NEW5: ゲートが必要なのは beginners / elite のみ。他のタイプは
  // ラベルのためゲート無しで通す (DB への問い合わせもしない)。
  async function fighterArenaCheckTypeGate(match, userId) {
    if (!match || !match.arena) return null;
    const t = fighterSanitizeArenaType(match.arenaType);
    if (t !== "elite" && t !== "beginners") return null;
    const hasElite = await fighterUserHasAnyElite(userId);
    if (t === "elite" && !hasElite) return "not-elite";
    if (t === "beginners" && hasElite) return "is-elite";
    return null;
  }
  // N-2811-NEW7: アリーナの公開範囲による入場チェック。通れば null、
  // 弾く場合はエラー文字列 ("not-friend") を返す。friends のときだけ
  // 作成者のフレンド以外を弾く (作成者本人は通す)。public / private は
  // ゲート無しで通す (private はコード参加のみで、一覧には載らない)。
  // DB 失敗時はフレンド一覧が空になり、作成者以外は弾かれる (fail-closed)。
  async function fighterArenaCheckVisibilityGate(match, userId) {
    if (!match || !match.arena) return null;
    if (fighterSanitizeArenaVisibility(match.arenaVisibility, match.isPublic) !== "friends") return null;
    const hostId = match.hostUserId || (match.players && match.players[0] ? match.players[0].userId : null);
    if (!hostId || hostId === userId) return null;
    const friendIds = await fighterFriendUserIds(hostId);
    return friendIds.includes(userId) ? null : "not-friend";
  }
  // N-2811-NEW4: 公開アリーナ一覧の1件分 (コード・パスワード類は含めない)。
  // hasPassword だけ載せ、入室時の照合は従来の fighter:join が行う。
  function fighterArenaListEntry(match) {
    const host = match.players && match.players[0];
    const playerCount = Array.isArray(match.players) ? match.players.filter((p) => p).length : 0;
    const queueCount = Array.isArray(match.waitingQueue) ? match.waitingQueue.length : 0;
    return {
      matchId: match.id,
      hostName: host ? host.name : null,
      hostUserId: match.hostUserId || (host ? host.userId : null),
      arenaType: fighterSanitizeArenaType(match.arenaType),
      arenaTypeColor: fighterArenaTypeColor(match.arenaType),
      maxPlayers: typeof match.maxPlayers === "number" ? match.maxPlayers : (Array.isArray(match.players) ? match.players.length : 2),
      playerCount, queueCount,
      // O-NEW105: 総人数と観戦待ち人数 (一覧の総人数表示用)。
      totalCount: fighterArenaTotalCount(match),
      pendingCount: Array.isArray(match.pendingSpectators) ? match.pendingSpectators.length : 0,
      spectatorCount: fighterSpectatorList(match).length,
      maxSpectators: typeof match.maxSpectators === "number" ? match.maxSpectators : 8,
      status: match.status,
      hasPassword: !!match.arenaPasswordHash,
      stocks: match.stocks, timeLimit: match.timeLimit,
      // S-2911-NEW154: タイム戦 (true のとき無限ストック・ポイント制)。
      timeBattle: !!match.timeBattle,
      stageMode: fighterSanitizeStageMode(match.stageMode),
      teamMode: !!match.teamMode,
      // S-2911-NEW219 段階B: 体力制・FS・ふっとび率・ハザードも一覧に載せる。
      staminaHp: match.staminaHp ?? match.state?.staminaHp ?? 0,
      fsMeterOn: !!match.fsMeterOn,
      launchRate: match.launchRate ?? match.state?.launchRate ?? 1,
      hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true,
      isPublic: !!match.isPublic,
      // N-2811-NEW7: 公開範囲 (3値)。isPublic は旧クライアント互換のため残す。
      visibility: fighterSanitizeArenaVisibility(match.arenaVisibility, match.isPublic),
      createdAt: match.createdAt || 0,
    };
  }
  // N-2811-NEW4: アリーナ一覧の絞り込み＋振り分け (純粋計算。ソケット
  // ハンドラとプローブで共用)。public = 公開アリーナ、friends = フレンド
  // (friendIds) のホストのアリーナ (公開範囲が public / friends のもの。
  // N-2811-NEW7: private はコード参加のみで一覧には載せない。NEW4 当時は
  // friends のアリーナを公開設定に関わらず載せていたが、3値化に伴い
  // private は載せない方へ寄せた。フレンドに見せたい場合は friends を選ぶ)。
  // 満員 (O-NEW105: 総人数が最大人数に達したもの)・終了済みは除く。
  // 新しい順、各50件まで。
  function fighterFilterArenaList(matches, opts) {
    const friendIds = (opts && opts.friendIds) || new Set();
    const wantType = opts && opts.arenaType;
    const wantMax = opts && opts.maxPlayers;
    const wantTeam = opts && typeof opts.teamMode === "boolean" ? opts.teamMode : null;
    const pub = [];
    const friends = [];
    for (const match of matches) {
      if (!match || !match.arena || match.status === "over") continue;
      const playerCount = Array.isArray(match.players) ? match.players.filter((p) => p).length : 0;
      const queueCount = Array.isArray(match.waitingQueue) ? match.waitingQueue.length : 0;
      const maxPlayers = typeof match.maxPlayers === "number" ? match.maxPlayers : (Array.isArray(match.players) ? match.players.length : 2);
      // O-NEW105: 総人数が上限のアリーナはリングに空きがあっても
      // 新規入室できないため一覧から除く。
      if (fighterArenaTotalCount(match) >= maxPlayers) continue;
      if (wantType && fighterSanitizeArenaType(match.arenaType) !== wantType) continue;
      if (wantMax && maxPlayers !== wantMax) continue;
      if (wantTeam !== null && !!match.teamMode !== wantTeam) continue;
      const entry = fighterArenaListEntry(match);
      const hostId = entry.hostUserId;
      // N-2811-NEW7: フレンドのホストのアリーナは friends 欄へ (公開範囲が
      // public / friends のものだけ。private は一覧に出さない)。それ以外で
      // 公開のものだけ public 欄へ (friends 欄と public 欄は重複しない)。
      const vis = fighterSanitizeArenaVisibility(match.arenaVisibility, match.isPublic);
      if (hostId && friendIds.has(hostId)) {
        if (vis !== "private") friends.push(entry);
      } else if (vis === "public") pub.push(entry);
    }
    const byNew = (a, b) => (b.createdAt || 0) - (a.createdAt || 0);
    pub.sort(byNew);
    friends.sort(byNew);
    return { public: pub.slice(0, 50), friends: friends.slice(0, 50) };
  }
  // N-2811-NEW4: そのユーザーのフレンドの userId 一覧 (Friendship 行 +
  // 相互フォロー。ブロック関係は除く)。DB 失敗時は空配列 (公開一覧だけ返す)。
  // 自動成立 (auto-mutual-follow) の陳腐化した行は拾わない (canCallBetween
  // のバックストップと同じ考え方。相互フォロー側で拾うため漏れはない)。
  async function fighterFriendUserIds(userId) {
    try {
      const [ships, myFollows, blocked] = await Promise.all([
        prisma.friendship.findMany({ where: { OR: [{ userAId: userId }, { userBId: userId }] }, select: { userAId: true, userBId: true, source: true } }).catch(() => []),
        prisma.follow.findMany({ where: { followerId: userId }, select: { followingId: true } }).catch(() => []),
        prisma.block.findMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] }, select: { blockerId: true, blockedId: true } }).catch(() => []),
      ]);
      const ids = new Set();
      for (const s of ships || []) {
        if (s.source === "auto-mutual-follow") continue;
        if (s.userAId && s.userAId !== userId) ids.add(s.userAId);
        if (s.userBId && s.userBId !== userId) ids.add(s.userBId);
      }
      const following = (myFollows || []).map((f) => f.followingId).filter(Boolean);
      if (following.length > 0) {
        const mutual = await prisma.follow.findMany({ where: { followerId: { in: following }, followingId: userId }, select: { followerId: true } }).catch(() => []);
        for (const m of mutual || []) if (m.followerId) ids.add(m.followerId);
      }
      for (const b of blocked || []) {
        if (b.blockerId) ids.delete(b.blockerId);
        if (b.blockedId) ids.delete(b.blockedId);
      }
      ids.delete(userId);
      return [...ids];
    } catch { return []; }
  }
  // N-0706-NEW7: アリーナ内ボイスチャット (シグナリングの中継のみ。新規の
  // 通話基盤は作らず、音声自体はクライアント同士の WebRTC で行う)。
  // 通話ルームはアリーナごとのインメモリ Map で管理する (永続化しない。
  // 再起動で切れるのが前提)。キーはアリーナID、値は
  // socketId -> { socketId, userId, name, muted }。
  const fighterArenaVoiceRooms = new Map();
  function fighterArenaVoiceRoom(arenaId) {
    if (!fighterArenaVoiceRooms.has(arenaId)) fighterArenaVoiceRooms.set(arenaId, new Map());
    return fighterArenaVoiceRooms.get(arenaId);
  }
  function fighterArenaVoicePeersList(arenaId) {
    const room = fighterArenaVoiceRooms.get(arenaId);
    if (!room) return [];
    return [...room.values()].map((p) => ({ socketId: p.socketId, userId: p.userId, name: p.name, muted: !!p.muted }));
  }
  function fighterEmitArenaVoicePeers(match) {
    if (!match) return;
    try { io.to("fighter-voice:" + match.id).emit("fighter:arena-voice-peers", { arenaId: match.id, peers: fighterArenaVoicePeersList(match.id) }); } catch { /* noop */ }
  }
  // N-0706-NEW7: アリーナの通話ルームを解散する (部屋の削除時・ボイス OFF 時)。
  function fighterArenaVoiceClear(arenaId) {
    const room = fighterArenaVoiceRooms.get(arenaId);
    if (!room) return;
    // O-NEW211: 解散通知は leave より前に送る (後だと空ルーム宛てで届かない)。
    try { io.to("fighter-voice:" + arenaId).emit("fighter:arena-voice-peers", { arenaId, peers: [], dissolved: true }); } catch { /* noop */ }
    for (const sid of [...room.keys()]) {
      const s = io.sockets.sockets.get(sid);
      if (s) { try { s.leave("fighter-voice:" + arenaId); } catch { /* noop */ } }
    }
    fighterArenaVoiceRooms.delete(arenaId);
  }
  // N-0706-NEW7: ソケット切断時に通話ルームから外す (残りへ peers を再配信)。
  function fighterArenaVoiceDisconnectCleanup(socket) {
    if (!socket) return;
    for (const [arenaId, room] of [...fighterArenaVoiceRooms.entries()]) {
      if (!room.has(socket.id)) continue;
      room.delete(socket.id);
      try { socket.leave("fighter-voice:" + arenaId); } catch { /* noop */ }
      if (room.size === 0) { fighterArenaVoiceRooms.delete(arenaId); continue; }
      const match = fighterMatches.get(arenaId);
      if (match) fighterEmitArenaVoicePeers(match);
    }
  }
  // N-0706-NEW7: そのソケットがアリーナの参加者か (対戦者・観戦者・待機列・
  // 観戦待ちのいずれか)。通話への参加条件に使う。
  function fighterArenaIsMember(match, socket) {
    if (!match || !socket || !socket.data || !socket.data.userId) return false;
    const uid = socket.data.userId;
    if (match.players && match.players.some((p) => p && p.userId === uid)) return true;
    if (fighterSpectatorList(match).some((s) => s.userId === uid)) return true;
    if (Array.isArray(match.waitingQueue) && match.waitingQueue.some((q) => q.userId === uid)) return true;
    if (Array.isArray(match.pendingSpectators) && match.pendingSpectators.some((q) => q.userId === uid)) return true;
    return false;
  }
  // O-NEW172: 待機列在籍中の切断は順番を即消さず、切断猶予 (対戦の
  // FIGHTER_DISCONNECT_GRACE_MS と同じ 30 秒) の間だけ保持する。猶予内に
  // 再接続 (fighter:spectate / fighter:arena-join-queue 再送) すれば
  // socketId を差し替えて同じ順番で継続し、猶予切れは掃除で外す。
  const FIGHTER_ARENA_QUEUE_GRACE_MS = 30000;
  function fighterArenaQueueEntryInGrace(q) {
    return !!(q && q.disconnectedAt && Date.now() - q.disconnectedAt < FIGHTER_ARENA_QUEUE_GRACE_MS
      && !(q.socketId && io.sockets.sockets.get(q.socketId)));
  }
  // O-NEW175: アリーナボイスの在籍をサーバー側で外す。force でなければ
  // まだアリーナのメンバー (対戦者・観戦者・待機列・観戦待ちのいずれか)
  // の間は残す (観戦しながら待機列、等の併存で音声を切らないため)。
  // キック・明示退出は force で外し、シグナリング中継を止める。
  function fighterArenaVoiceRemoveSocket(match, socketId, force) {
    if (!match || !socketId) return false;
    const room = fighterArenaVoiceRooms.get(match.id);
    if (!room || !room.has(socketId)) return false;
    const peer = room.get(socketId);
    if (!force && peer && peer.userId && fighterArenaIsMember(match, { data: { userId: peer.userId } })) return false;
    if (peer && peer._arenaVoiceStateTimer) { clearTimeout(peer._arenaVoiceStateTimer); peer._arenaVoiceStateTimer = null; }
    room.delete(socketId);
    const s = io.sockets.sockets.get(socketId);
    if (s) { try { s.leave("fighter-voice:" + match.id); } catch { /* noop */ } }
    if (room.size === 0) fighterArenaVoiceRooms.delete(match.id);
    else fighterEmitArenaVoicePeers(match);
    return true;
  }
  function fighterArenaVoiceRemoveUser(match, userId, force) {
    if (!match || !userId) return false;
    const room = fighterArenaVoiceRooms.get(match.id);
    if (!room) return false;
    let removed = false;
    for (const [sid, peer] of [...room.entries()]) {
      if (peer && peer.userId === userId && fighterArenaVoiceRemoveSocket(match, sid, force)) removed = true;
    }
    return removed;
  }
  // O-NEW169: 所属の排他。入口 (作成・参加・観戦・待機列・QP) ごとに
  // 解除範囲が不揃いで、対戦中に別アリーナを観戦すると入力が全破棄され、
  // 複数アリーナの待機列に同時在籍して昇格が所属を奪う経路があった。
  // 確定時にこのヘルパーで他所属を全て解除する。同一アリーナ内の
  // 観戦＋待機列の併存は opts で維持できる。
  // O-NEW171: 保留中ルール (次の試合から適用) を参加者へ見せる形にする。
  // O-NEW181: 試合中のルール変更は全項目を保留する (次の試合から適用)。
  // 保留対象キー一覧 (fighter:arena-rules と共有)。
  const FIGHTER_ARENA_RULE_KEYS = ["stocks", "timeLimit", "timeBattle", "stageMode", "maxSpectators", "firstTo", "underdogBoost", "handicaps", "teamMode", "teamAttack", "rotation", "arenaType", "bgm", "voiceEnabled", "staminaHp", "fsMeterOn", "launchRate", "hazardsOn"];
  function fighterPendingArenaRulesPayload(match) {
    const p = match && match._pendingArenaRules;
    if (!p || typeof p !== "object") return null;
    const out = {};
    if (typeof p.stocks === "number") out.stocks = Math.max(1, Math.min(99, Math.floor(p.stocks)));
    if (typeof p.timeLimit === "number") out.timeLimit = Math.max(0, Math.min(5940, Math.floor(p.timeLimit)));
    if (typeof p.timeBattle === "boolean") out.timeBattle = p.timeBattle;
    if (typeof p.stageMode === "string") out.stageMode = fighterSanitizeStageMode(p.stageMode);
    if (typeof p.teamMode === "boolean") out.teamMode = p.teamMode;
    if (typeof p.teamAttack === "boolean") out.teamAttack = p.teamAttack;
    if (typeof p.firstTo === "number") out.firstTo = [0, 2, 3, 5].includes(Math.floor(p.firstTo)) ? Math.floor(p.firstTo) : 0;
    if (typeof p.rotation === "string") out.rotation = fighterSanitizeArenaRotation(p.rotation, typeof p.teamMode === "boolean" ? p.teamMode : match.teamMode, match.maxPlayers);
    if (typeof p.maxSpectators === "number") out.maxSpectators = Math.max(0, Math.min(8, Math.floor(p.maxSpectators)));
    if (typeof p.underdogBoost === "boolean") out.underdogBoost = p.underdogBoost;
    if (Array.isArray(p.handicaps)) out.handicaps = p.handicaps.slice(0, 8).map((h) => typeof h === "number" ? Math.max(0, Math.min(300, Math.floor(h))) : 0);
    if (typeof p.arenaType === "string") out.arenaType = fighterSanitizeArenaType(p.arenaType);
    if (typeof p.bgm === "string") out.bgm = fighterSanitizeArenaBgm(p.bgm);
    if (typeof p.voiceEnabled === "boolean") out.voiceEnabled = p.voiceEnabled;
    if (typeof p.staminaHp === "number") out.staminaHp = [100, 150, 200, 250, 300].includes(Math.floor(p.staminaHp)) ? Math.floor(p.staminaHp) : 0;
    if (typeof p.fsMeterOn === "boolean") out.fsMeterOn = p.fsMeterOn;
    if (typeof p.launchRate === "number" && Number.isFinite(p.launchRate)) out.launchRate = Math.round(Math.max(0.5, Math.min(2.0, p.launchRate)) * 10) / 10;
    if (typeof p.hazardsOn === "boolean") out.hazardsOn = p.hazardsOn;
    return Object.keys(out).length > 0 ? out : null;
  }
  // O-NEW172: 再接続時に待機列エントリの socketId を差し替えて順番を
  // 継続する。猶予で昇格が止まっていた空きスロットがあれば昇格も再開する。
  function fighterArenaRebindQueue(match, socket) {
    if (!match || !socket || !socket.data || !Array.isArray(match.waitingQueue)) return null;
    const q = match.waitingQueue.find((e) => e && e.userId === socket.data.userId);
    if (!q) return null;
    q.socketId = socket.id;
    delete q.disconnectedAt;
    if (match.status === "waiting") {
      match.players.forEach((pp, i) => { if (!pp) fighterArenaPromoteQueueToSlot(match, i); });
    }
    return match.waitingQueue.indexOf(q) + 1;
  }
  function fighterOtherPlayerMatch(socket, keepMatch) {
    const uid = socket && socket.data ? socket.data.userId : null;
    if (!uid) return null;
    let first = null;
    for (const m of fighterMatches.values()) {
      if (keepMatch && m === keepMatch) continue;
      if (Array.isArray(m.players) && m.players.some((pp) => pp && pp.userId === uid)) {
        // 対戦中の所属を優先して返す (入口の in-match 判定用)。
        if (m.status === "fighting" || m.status === "paused") return m;
        if (!first) first = m;
      }
    }
    return first;
  }
  function fighterClearOtherAffiliations(socket, keepMatch, opts) {
    const o = opts || {};
    const uid = socket && socket.data ? socket.data.userId : null;
    if (!uid) return;
    // 対戦者としての他所属を抜ける (呼び出し側で fighting/paused の
    // 拒否判定が要る入口は事前に fighterOtherPlayerMatch で弾くこと)。
    // 先に一覧化してから抜ける (over は退出後もスロットが残るため、
    // 再走査すると同じ試合を繰り返し拾う)。
    const prevMatches = [...fighterMatches.values()].filter((m) => m !== keepMatch
      && Array.isArray(m.players) && m.players.some((pp) => pp && pp.userId === uid));
    for (const prev of prevMatches) fighterLeaveMatch(socket, prev, "leave");
    // 観戦・観戦待ち (fighterRemoveSpectator が両方を外す)。
    const spec = fighterSpectateOf(socket);
    if (spec && (spec !== keepMatch || o.clearSpectateInKeep)) {
      fighterRemoveSpectator(spec, socket, "leave", { keepVoice: spec === keepMatch });
    }
    // 待機列・観戦待ちの残り (観戦解除で消えた分は二重にならない)。
    for (const m of fighterMatches.values()) {
      let changed = false;
      if (Array.isArray(m.waitingQueue) && !(m === keepMatch && o.keepQueueInKeep)) {
        const before = m.waitingQueue.length;
        m.waitingQueue = m.waitingQueue.filter((q) => q.userId !== uid);
        if (m.waitingQueue.length !== before) changed = true;
      }
      if (Array.isArray(m.pendingSpectators) && !(m === keepMatch && o.keepPendingInKeep)) {
        const before = m.pendingSpectators.length;
        m.pendingSpectators = m.pendingSpectators.filter((q) => q.userId !== uid);
        if (m.pendingSpectators.length !== before) changed = true;
      }
      // fighterSpectateId が指していないアリーナに残った観戦者登録も外す。
      if (m !== keepMatch && Array.isArray(m.spectators) && m.spectators.some((sp) => sp && sp.userId === uid)) {
        m.spectators = m.spectators.filter((sp) => !sp || sp.userId !== uid);
        changed = true;
      }
      if (changed) {
        m.lastActive = Date.now();
        fighterEmitArenaUpdate(m);
        // O-NEW175: 所属が無くなったらボイス在籍も外す。
        fighterArenaVoiceRemoveUser(m, uid, false);
      }
    }
    if (socket.data && socket.data.fighterSpectateId && (!keepMatch || socket.data.fighterSpectateId !== keepMatch.id || o.clearSpectateInKeep)) {
      socket.data.fighterSpectateId = null;
    }
    if (!o.keepQp) fighterQuickplayRemove(uid);
  }
  // O-NEW169: 待機列昇格の候補が他所属 (他試合の対戦者・QPキュー) に
  // 移っていないか。await (ペナルティゲート) 中の移動で所属を奪わない。
  // O-NEW182: ユーザー単位の所属確認。QP待機中に別タブ/別socketで
  // アリーナ・コード対戦・観戦・待機列へ入っていると、QP開始時に
  // 所属を上書きして幽霊スロットが残る。開始直前に全試合を走査する。
  function fighterUserHasAffiliation(userId) {
    if (!userId) return false;
    for (const m of fighterMatches.values()) {
      if (Array.isArray(m.players) && m.players.some((pp) => pp && pp.userId === userId)) return true;
      if (Array.isArray(m.waitingQueue) && m.waitingQueue.some((q) => q && q.userId === userId)) return true;
      if (Array.isArray(m.spectators) && m.spectators.some((q) => q && q.userId === userId)) return true;
      if (Array.isArray(m.pendingSpectators) && m.pendingSpectators.some((q) => q && q.userId === userId)) return true;
    }
    return false;
  }
  function fighterQueueCandidateMovedOn(match, userId) {
    if (!userId) return true;
    if (fighterQuickplayQueue.has(userId)) return true;
    // O-NEW218: 同じアリーナのリングに既にいる人は待機列から昇格させない
    // (重複エントリの2件目が別スロットへ入り、協力でないのに同一
    // ユーザーが2スロットを占有するのを防ぐ)。
    if (match && Array.isArray(match.players) && match.players.some((pp) => pp && pp.userId === userId)) return true;
    for (const m of fighterMatches.values()) {
      if (m === match) continue;
      if (Array.isArray(m.players) && m.players.some((pp) => pp && pp.userId === userId)) return true;
    }
    return false;
  }
  // N-2306-NEW1: ローテーションで抜けるスロットを決める (純粋計算)。
  // 順位はストック多→少、蓄積%少→多。チーム戦はチーム単位の合計で順位を付ける。
  // 返すのはスロット番号の配列 (抜ける順)。待機列の人数での上限は
  // fighterArenaApplyRotation 側で掛ける。
  function fighterArenaRotationLeavers(match) {
    if (!match || !match.state || !Array.isArray(match.state.fighters)) return [];
    const fighters = match.state.fighters;
    const n = match.players ? match.players.length : fighters.length;
    const alive = [];
    for (let i = 0; i < n; i++) {
      if (fighters[i]) alive.push(i);
    }
    if (alive.length === 0) return [];
    const rotation = fighterSanitizeArenaRotation(match.rotation, match.teamMode, match.maxPlayers);
    if (match.teamMode) {
      const teamScore = new Map();
      for (const i of alive) {
        const t = fighters[i].team ?? -1;
        const cur = teamScore.get(t) || { stocks: 0, damage: 0, slots: [] };
        cur.stocks += fighters[i].stocks || 0;
        cur.damage += fighters[i].damage || 0;
        cur.slots.push(i);
        teamScore.set(t, cur);
      }
      const teams = [...teamScore.entries()].sort((a, b) => (b[1].stocks - a[1].stocks) || (a[1].damage - b[1].damage));
      if (rotation === "winner-leaves") return teams.length > 0 ? [...teams[0][1].slots] : [];
      if (rotation === "loser-leaves") return teams.length > 0 ? [...teams[teams.length - 1][1].slots] : [];
      return [];
    }
    const ranked = [...alive].sort((a, b) => {
      const sa = fighters[a], sb = fighters[b];
      if ((sb.stocks || 0) !== (sa.stocks || 0)) return (sb.stocks || 0) - (sa.stocks || 0);
      return (sa.damage || 0) - (sb.damage || 0);
    });
    if (rotation === "top-two-leave") return ranked.slice(0, 2);
    if (rotation === "top-one-leaves") return ranked.slice(0, 1);
    if (rotation === "bottom-two-leave") return ranked.slice(-2);
    if (rotation === "bottom-one-leaves") return ranked.slice(-1);
    return [];
  }
  // O-NEW112: 作り直したファイターにそのスロットのダメージハンデを再適用する。
  // ハンデは状態生成時 (fighterCreateMatchState) にしか適用されないため、
  // 参加・昇格・繰り上げの作り直しで開始%が0に戻るのを防ぐ。「設定」で
  // あって「加算」ではないため二重適用しても同じ値になる。クランプは
  // エンジン側の適用と同じ 0〜300・整数化。体力制でもエンジンは
  // f.damage に設定する (hp は満タンのまま) ため同じ扱いにする。
  function fighterApplyHandicap(match, slot) {
    const f = match && match.state && match.state.fighters && match.state.fighters[slot];
    if (!f) return;
    const h = Array.isArray(match.handicaps) ? match.handicaps[slot] : 0;
    f.damage = Math.max(0, Math.min(300, Math.floor(typeof h === "number" ? h : 0)));
  }
  // N-2306-NEW1/2: アリーナの試合状態を現在のメンバーで作り直す
  // (ローテーション・ルール変更でメンバー・ルールが変わったとき)。
  // 名前・キャラ・チームを引き継ぎ、ストック・制限時間は match の値を使う。
  // mkPlayers を渡すとその一覧で作り直す (ローテーションの入れ替え用)。
  // O-NEW165: 試合中に変更された teamMode/firstTo/rotation/maxSpectators は
  // 進行中の決着判定へ漏らさず、次の試合の再構築時に適用する。
  function fighterApplyPendingArenaRules(match) {
    const raw = match && match._pendingArenaRules;
    if (!raw) return;
    match._pendingArenaRules = null;
    // O-NEW181: 全項目を正規化済み値で適用する (次の試合の再構築直前)。
    const p = fighterPendingArenaRulesPayload({ ...match, _pendingArenaRules: raw }) || {};
    if (typeof p.stocks === "number") match.stocks = p.stocks;
    if (typeof p.timeLimit === "number") match.timeLimit = p.timeLimit;
    if (typeof p.timeBattle === "boolean") match.timeBattle = p.timeBattle;
    if (typeof p.stageMode === "string") match.stageMode = p.stageMode;
    if (typeof p.maxSpectators === "number") match.maxSpectators = p.maxSpectators;
    if (typeof p.firstTo === "number") match.firstTo = p.firstTo;
    if (typeof p.underdogBoost === "boolean") match.underdogBoost = p.underdogBoost;
    if (Array.isArray(p.handicaps)) match.handicaps = p.handicaps;
    if (typeof p.arenaType === "string") match.arenaType = p.arenaType;
    if (typeof p.bgm === "string") match.bgm = p.bgm;
    if (typeof p.voiceEnabled === "boolean") {
      match.voiceEnabled = p.voiceEnabled;
      if (!p.voiceEnabled) fighterArenaVoiceClear(match.id);
    }
    if (typeof p.staminaHp === "number") match.staminaHp = p.staminaHp;
    if (typeof p.fsMeterOn === "boolean") match.fsMeterOn = p.fsMeterOn;
    if (typeof p.launchRate === "number") match.launchRate = p.launchRate;
    if (typeof p.hazardsOn === "boolean") match.hazardsOn = p.hazardsOn;
    if (typeof p.teamMode === "boolean") {
      const v = p.teamMode && match.players.length === 4;
      if (v !== !!match.teamMode) {
        match.teamMode = v;
        const prevTeams = Array.isArray(match.teams) ? match.teams : [];
        match.teams = Array.from({ length: match.players.length }, (_, i) => (v ? (prevTeams[i] === 0 || prevTeams[i] === 1 ? prevTeams[i] : (i < 2 ? 0 : 1)) : -1));
      }
    }
    if (typeof p.teamAttack === "boolean" && match.teamMode) match.teamAttack = p.teamAttack;
    if (typeof p.rotation === "string") match.rotation = fighterSanitizeArenaRotation(p.rotation, match.teamMode, match.maxPlayers);
    else if (typeof p.teamMode === "boolean") match.rotation = fighterSanitizeArenaRotation(match.rotation, match.teamMode, match.players.length);
    if (!match.teamMode) match.teamAttack = false;
  }
  function fighterArenaRebuildState(match, mkPlayersOverride) {
    if (!match || !match.state) return;
    fighterApplyPendingArenaRules(match); // O-NEW165
    const n = match.players.length;
    const stOpts = {
      stageId: match.stageId, stocks: match.stocks, timeLimit: match.timeLimit,
      // S-2911-NEW154: タイム戦 (match.timeBattle が無ければ前試合の state から引く)。
      timeBattle: match.timeBattle ?? match.state?.timeBattle ?? false,
      staminaHp: match.staminaHp ?? match.state.staminaHp ?? 0,
      tapJump: match.tapJump ?? match.state.tapJump ?? true,
      stickSensitivity: match.stickSensitivity ?? match.state.stickSensitivity ?? 1,
      abSmash: match.abSmash ?? match.state.abSmash ?? false,
      fsMeterOn: !!match.fsMeterOn, itemsOn: !!match.itemsOn, teamMode: !!match.teamMode,
      // O-NEW107: 味方攻撃を再構築でも引き継ぐ。
      teamAttack: !!match.teamAttack,
      launchRate: match.launchRate ?? match.state?.launchRate ?? 1,
      hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true,
      handicaps: match.handicaps, underdogBoost: !!match.underdogBoost,
    };
    const mkPlayers = (mkPlayersOverride || match.state.fighters.map((f, i) => ({
      name: match.players[i] ? match.players[i].name : (f ? f.name : "対戦相手"),
      charId: f ? f.charId : "link",
      team: Array.isArray(match.teams) ? (match.teams[i] ?? -1) : (f ? (f.team ?? -1) : -1),
    }))).map((pl, i) => ({ ...pl, ...fighterCtlSpread(match, i) }));
    match.state = n === 2
      ? fighterCreateMatchState({ ...stOpts, p1Name: mkPlayers[0].name, p2Name: mkPlayers[1].name, p1Char: mkPlayers[0].charId, p2Char: mkPlayers[1].charId, p1Ctl: match.players[0]?.ctl, p2Ctl: match.players[1]?.ctl })
      : fighterCreateMatchState({ ...stOpts, players: mkPlayers });
    // 新しい試合のため入力・タイマー類を振り出しに戻す。
    match.inputs = Array.from({ length: n }, () => ({ ...FIGHTER_EMPTY_INPUT }));
    match.seqs = Array.from({ length: n }, () => 0);
    match.inputQueue = Array.from({ length: n }, () => []);
    match.lastApplied = Array.from({ length: n }, () => ({ ...FIGHTER_EMPTY_INPUT }));
    match.dropCount = Array.from({ length: n }, () => 0);
    match.dropAt = Array.from({ length: n }, () => []);
    match.hasTickedInput = Array.from({ length: n }, () => false);
    match.disconnectStartedAt = Array.from({ length: n }, () => 0);
    match.cpuSlots = Array.from({ length: n }, () => false);
    match.disconnectInfos = []; // O-NEW134
    match.tauntSent = {}; // O-NEW133
    if (Array.isArray(match.cpuTakeoverTimers)) match.cpuTakeoverTimers.forEach((t) => { if (t) clearTimeout(t); });
    match.cpuTakeoverTimers = Array.from({ length: n }, () => null);
    match.rematchRequests = Array.from({ length: n }, () => null);
    match.readyAt = Array.from({ length: n }, () => 0);
    match.simTick = 0;
    match.accMs = 0;
    // V-2417-NEW1: 新しい試合のためポーズの状態を振り出しに戻す。
    if (match.pauseTimer) { clearTimeout(match.pauseTimer); match.pauseTimer = null; }
    match.pauseCount = [0, 0];
    match.pauseTick = -1;
    match.pauseUntilMs = 0;
    match.userPausedBy = null; match.disconnectPausedSlots = []; // O-NEW216
    match.tickCount = 0;
    match.lastNonEmptyInputAt = Array.from({ length: n }, () => Date.now());
    match.maxIdleMs = Array.from({ length: n }, () => 0);
    match.tickHistory = [];
    if (Array.isArray(match.disconnectTimers)) match.disconnectTimers.forEach((t) => { if (t) clearTimeout(t); });
    match.disconnectTimers = Array.from({ length: n }, () => null);
  }
  // O-NEW203: ステージ希望は誰の希望か分かる形 (userId -> stageId) で
  // 持つ。旧形式 (stageId だけの配列。旧スナップショット復元) は持ち主が
  // 特定できないため捨てる (現在の参加者でない人の希望が抽選・交代順に
  // 残らないようにするため)。
  function fighterStagePicksMap(match) {
    const raw = match ? match.stagePicks : null;
    const out = {};
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [uid, stageId] of Object.entries(raw)) {
        if (typeof uid === "string" && uid && typeof stageId === "string" && fighterGetStage(stageId).id === stageId) out[uid] = stageId;
      }
    }
    if (match) match.stagePicks = out;
    return out;
  }
  function fighterSetStagePick(match, userId, stageId) {
    if (!match || !userId || typeof stageId !== "string" || fighterGetStage(stageId).id !== stageId) return;
    fighterStagePicksMap(match)[userId] = stageId;
  }
  function fighterDeleteStagePick(match, userId) {
    if (!match || !userId) return;
    delete fighterStagePicksMap(match)[userId];
  }
  // O-NEW203: 現在の参加者 (players スロット在籍者) でない人の希望を外す。
  // 退出・キック・ローテーションの各所でも消すが、抽選直前のここが最終防衛。
  function fighterPruneStagePicks(match) {
    const picks = fighterStagePicksMap(match);
    const current = new Set((match.players || []).filter((pl) => pl && pl.userId).map((pl) => pl.userId));
    for (const uid of Object.keys(picks)) if (!current.has(uid)) delete picks[uid];
    return picks;
  }
  // O-NEW203: 現在の参加者の希望をスロット順に返す。同じステージを複数人が
  // 希望した場合は従来通り1件に潰す (choice の確率・take-turns の交代順を
  // 現在の参加者分については従来挙動のままにする)。
  function fighterCurrentStagePicks(match) {
    const picks = fighterPruneStagePicks(match);
    const out = [];
    for (const pl of match.players || []) {
      if (!pl || !pl.userId) continue;
      const stageId = picks[pl.userId];
      if (stageId && !out.includes(stageId)) out.push(stageId);
    }
    return out;
  }
  // O-NEW119: 待機列からリングへ入る人のカラー・ステージ希望を引き継ぐ
  // (従来はカラーが 0 にリセット／前任者のまま残り、希望は捨てられていた)。
  function fighterArenaApplyQueueMemberPrefs(match, slot, member) {
    if (!match || !member) return;
    if (!match.colors) match.colors = Array.from({ length: match.players.length }, () => 0);
    match.colors[slot] = typeof member.color === "number" ? Math.max(0, Math.min(7, Math.floor(member.color))) : 0;
    if (match.stageMode === "choice" && typeof member.stageId === "string") {
      fighterSetStagePick(match, member.userId, member.stageId); // O-NEW203
    }
  }
  // N-2306-NEW1: アリーナのローテーションを適用する (試合終了時)。
  // 順位で抜ける人を決め、待機列の先頭と入れ替える。待機列がいなければ
  // 何もしない (同じメンバーで続ける)。抜ける人数は待機列の人数まで
  // (交代できる分だけ抜ける。リングの人数は変わらない)。
  // 死んだソケットの待機列エントリは先に捨てる (人数を正しく数えるため)。
  // { leavers, joiners } (名前の配列) を返す。回転しなければ null。
  // N-2515-NEW-A: 非同期化し、ローテーションでのリング入りにもペナルティ
  // ゲートを掛ける (指定の2箇所と同型の抜け道のため。呼び出し元は async の
  // fighterEndMatch だけなので await できる)。停止中の待機者はリングへ
  // 入れず、待機列から外して本人へ知らせる。抜けた人 (leavers) は待機列の
  // 後ろへ回すため、昇格の候補は leavers 追加前の待機者だけに限る。
  async function fighterArenaApplyRotation(match) {
    if (!match || !match.arena) return null;
    if (!Array.isArray(match.waitingQueue)) match.waitingQueue = [];
    // O-NEW172: 切断猶予中の待機者は順番を保持する (死ソケットでも落とさない)。
    match.waitingQueue = match.waitingQueue.filter((q) => (q.socketId && io.sockets.sockets.get(q.socketId)) || fighterArenaQueueEntryInGrace(q));
    const queue = match.waitingQueue;
    if (queue.length === 0) return null;
    const waiterCount = queue.length;
    const leavers = fighterArenaRotationLeavers(match);
    if (!leavers || leavers.length === 0) return null;
    const swapCount = Math.min(leavers.length, queue.length);
    const leaving = leavers.slice(0, swapCount);
    const leaverNames = [];
    const joinerNames = [];
    // 抜ける人を待機列の後ろへ (ソケットは生きたまま残す。後で再び
    // リングへ入るときに使う)。リングの紐付けだけ外す。
    for (const slot of leaving) {
      const p = match.players[slot];
      if (!p) continue;
      leaverNames.push(p.name);
      const charId = (match.state && match.state.fighters && match.state.fighters[slot] && match.state.fighters[slot].charId) || "mario";
      queue.push({ userId: p.userId, socketId: p.socketId || null, name: p.name, charId, color: Array.isArray(match.colors) ? (match.colors[slot] ?? 0) : 0, joinedAt: Date.now(), ctl: p.ctl });
      const s = p.socketId ? io.sockets.sockets.get(p.socketId) : null;
      if (s) {
        try { s.leave("fighter:" + match.id); } catch { /* noop */ }
        if (s.data && s.data.fighterMatchId === match.id) s.data.fighterMatchId = null;
        // N-2306-NEW1: 抜けた本人へ直接知らせる (待機列へ移動したことと順番)。
        try { io.to(s.id).emit("fighter:arena-left-ring", { matchId: match.id, position: queue.length - swapCount }); } catch { /* noop */ }
      }
      match.players[slot] = null;
    }
    // 待機列の先頭から空きスロットへ入れる。死ソケット・停止中の候補は
    // 飛ばして次の待機者を当てる (leavers 追加前の待機者まで)。
    let taken = 0;
    const heldGrace = [];
    for (const slot of leaving) {
      let member = null;
      while (taken < waiterCount && queue.length > 0) {
        const cand = queue.shift();
        taken += 1;
        const cs = cand.socketId ? io.sockets.sockets.get(cand.socketId) : null;
        // O-NEW172: 猶予中の切断者は順番を保持したまま今回だけ飛ばす。
        if (!cs && fighterArenaQueueEntryInGrace(cand)) { heldGrace.push(cand); continue; }
        if (!cs || !cand.userId) continue;
        // O-NEW169: 他所属へ移った候補はリングへ入れない。
        if (fighterQueueCandidateMovedOn(match, cand.userId)) continue;
        const gate = await fighterCheckPlayGate(cand.userId);
        if (fighterQueueCandidateMovedOn(match, cand.userId)) continue;
        if (gate.blocked) {
          try { io.to(cand.socketId).emit("fighter:arena-queue-blocked", { matchId: match.id, error: gate.suspendReason === "grief" ? "suspended-grief" : "suspended", suspendedUntil: gate.suspendedUntil || null }); } catch { /* noop */ }
          continue;
        }
        member = cand;
        break;
      }
      if (!member) continue;
      const s = io.sockets.sockets.get(member.socketId);
      if (!s) continue;
      match.players[slot] = { userId: member.userId, socketId: member.socketId, name: member.name, slot: slot + 1, rttMs: [], ctl: member.ctl };
      s.data.fighterMatchId = match.id;
      try { s.join("fighter:" + match.id); } catch { /* noop */ }
      joinerNames.push(member.name);
      // N-2306-NEW1/4: リングに入った本人へ直接知らせる (自動でリマッチ申し込みするため)。
      try { io.to(member.socketId).emit("fighter:arena-joined-ring", { matchId: match.id, slot: slot + 1 }); } catch { /* noop */ }
      // 観戦中だったら観戦を外す (プレイヤーとして入るため)。
      const specMatch = fighterSpectateOf(s);
      if (specMatch) fighterRemoveSpectator(specMatch, s, "leave");
      // 新しいメンバーのキャラでファイターを作り直す (次の状態再構築で読む)。
      const stage = fighterGetStage(match.stageId);
      const spawn = (match.state.matchSpawns && match.state.matchSpawns[slot]) || stage.spawns[slot] || stage.spawns[0];
      const mainPlat = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
      const mainCx = mainPlat ? mainPlat.x + mainPlat.w / 2 : stage.width / 2;
      if (match.state.fighters && match.state.fighters[slot]) {
        match.state.fighters[slot] = fighterCreateFighter(slot + 1, member.name, spawn, spawn.x < mainCx ? 1 : -1, match.state.fighters[slot].stocks, member.charId || "mario", match.staminaHp ?? match.state.staminaHp ?? 0);
        // O-NEW112: 作り直しで消えた開始%を戻す (直後の再構築でも同じ値)。
        fighterApplyHandicap(match, slot);
        fighterApplyCtlToFighter(match, slot);
      }
      fighterArenaApplyQueueMemberPrefs(match, slot, member);
    }
    // O-NEW172: 猶予中の待機者を元の順番で先頭へ戻す。
    if (heldGrace.length > 0) queue.unshift(...heldGrace);
    // O-NEW203: ローテーションでリングを外れた人のステージ希望は外す
    // (昇格した人の希望は fighterArenaApplyQueueMemberPrefs で入っている)。
    fighterPruneStagePicks(match);
    // 状態を新しいメンバーで作り直す (次のリマッチが新しいキャラで始まるように)。
    fighterArenaRebuildState(match);
    return { leavers: leaverNames, joiners: joinerNames };
  }
  // N-2806-NEW1: レディアップ期限切れの処理 (アリーナのみ。本家 Battle
  // Arena: 準備しなかった者・辞退した者は列の最後尾へ送られ、代わりの
  // 待機列プレイヤーがリングに入る)。fighterStartLoop の readyDeadline
  // 期限切れ時に呼ぶ (非同期。呼び出し元は await せず、進行中フラグで
  // 直列化する)。
  // - 未準備者を待機列の最後尾へ送る (ソケットは生きたまま残す)。
  // - 期限切れ「前」に待機列にいた人だけを先頭からリングへ入れる
  //   (今送った未準備者が即リングへ戻らないようにする。
  //   fighterArenaApplyRotation の waiterCount と同じ考え方)。
  // - リングが全て埋まれば fighterBeginMatch で新しいレディアップを
  //   始める。埋まらなければ待機状態へ戻し、ホストの開始待ちにする
  //   (明示の辞退時と同じ)。
  async function fighterArenaReadyExpiry(match) {
    if (!match || !match.arena) return;
    if (!Array.isArray(match.waitingQueue)) match.waitingQueue = [];
    // 死ソケットの待機者を落とす (fighterArenaApplyRotation と同じ)。
    // O-NEW172: 切断猶予中の待機者は順番を保持する (死ソケットでも落とさない)。
    match.waitingQueue = match.waitingQueue.filter((q) => (q.socketId && io.sockets.sockets.get(q.socketId)) || fighterArenaQueueEntryInGrace(q));
    const queue = match.waitingQueue;
    const waiterCount = queue.length;
    const unreadySlots = [];
    for (let i = 0; i < match.players.length; i++) {
      const p = match.players[i];
      if (p && !(match.readyAt && match.readyAt[i])) unreadySlots.push(i);
    }
    if (unreadySlots.length === 0) return;
    const leaverNames = [];
    const moved = [];
    for (const slot of unreadySlots) {
      const p = match.players[slot];
      if (!p) continue;
      leaverNames.push(p.name);
      const charId = (match.state && match.state.fighters && match.state.fighters[slot] && match.state.fighters[slot].charId) || "mario";
      const entry = { userId: p.userId, socketId: p.socketId || null, name: p.name, charId, color: Array.isArray(match.colors) ? (match.colors[slot] ?? 0) : 0, joinedAt: Date.now(), ctl: p.ctl };
      queue.push(entry);
      moved.push(entry);
      const s = p.socketId ? io.sockets.sockets.get(p.socketId) : null;
      if (s) {
        try { s.leave("fighter:" + match.id); } catch { /* noop */ }
        if (s.data && s.data.fighterMatchId === match.id) s.data.fighterMatchId = null;
      }
      match.players[slot] = null;
      if (match.colors) match.colors[slot] = 0;
      const st = match.state;
      if (st && st.fighters && st.fighters[slot]) {
        const stage = fighterGetStage(match.stageId);
        const spawn = (st.matchSpawns && st.matchSpawns[slot]) || stage.spawns[slot] || stage.spawns[0];
        const mainPlat = stage.platforms.find((pp) => !pp.oneWay) ?? stage.platforms[0];
        const mainCx = mainPlat ? mainPlat.x + mainPlat.w / 2 : stage.width / 2;
        st.fighters[slot] = fighterCreateFighter(slot + 1, "対戦相手", spawn, spawn.x < mainCx ? 1 : -1, st.fighters[slot].stocks, "link", match.staminaHp ?? st.staminaHp ?? 0);
      }
      if (match.inputs) match.inputs[slot] = { ...FIGHTER_EMPTY_INPUT };
      if (match.disconnectTimers && match.disconnectTimers[slot]) { clearTimeout(match.disconnectTimers[slot]); match.disconnectTimers[slot] = null; }
      if (match.hasPressed) match.hasPressed[slot] = false;
      if (match.lastNonEmptyInputAt) match.lastNonEmptyInputAt[slot] = Date.now();
    }
    // 期限切れ前に待機列にいた人だけを先頭からリングへ入れる。
    const joinerNames = [];
    let taken = 0;
    const heldGrace = [];
    for (const slot of unreadySlots) {
      let member = null;
      while (taken < waiterCount && queue.length > 0) {
        const cand = queue.shift();
        taken += 1;
        const cs = cand.socketId ? io.sockets.sockets.get(cand.socketId) : null;
        // O-NEW172: 猶予中の切断者は順番を保持したまま今回だけ飛ばす。
        if (!cs && fighterArenaQueueEntryInGrace(cand)) { heldGrace.push(cand); continue; }
        if (!cs || !cand.userId) continue;
        // O-NEW169: 他所属へ移った候補はリングへ入れない。
        if (fighterQueueCandidateMovedOn(match, cand.userId)) continue;
        // DB エラー時はゲートを通す (切断セッション確認と同じ fail-open)。
        let gate = null;
        try { gate = await fighterCheckPlayGate(cand.userId); } catch { gate = null; }
        // O-NEW218: await 中にリング入り・他所属へ移っていたら入れない。
        if (fighterQueueCandidateMovedOn(match, cand.userId)) continue;
        if (gate && gate.blocked) {
          try { io.to(cand.socketId).emit("fighter:arena-queue-blocked", { matchId: match.id, error: gate.suspendReason === "grief" ? "suspended-grief" : "suspended", suspendedUntil: gate.suspendedUntil || null }); } catch { /* noop */ }
          continue;
        }
        member = cand;
        break;
      }
      if (!member) continue;
      const s = io.sockets.sockets.get(member.socketId);
      if (!s) continue;
      match.players[slot] = { userId: member.userId, socketId: member.socketId, name: member.name, slot: slot + 1, rttMs: [], ctl: member.ctl };
      s.data.fighterMatchId = match.id;
      try { s.join("fighter:" + match.id); } catch { /* noop */ }
      joinerNames.push(member.name);
      try { io.to(member.socketId).emit("fighter:arena-joined-ring", { matchId: match.id, slot: slot + 1 }); } catch { /* noop */ }
      const specMatch = fighterSpectateOf(s);
      if (specMatch) fighterRemoveSpectator(specMatch, s, "leave");
      const stage = fighterGetStage(match.stageId);
      const spawn = (match.state.matchSpawns && match.state.matchSpawns[slot]) || stage.spawns[slot] || stage.spawns[0];
      const mainPlat = stage.platforms.find((pp) => !pp.oneWay) ?? stage.platforms[0];
      const mainCx = mainPlat ? mainPlat.x + mainPlat.w / 2 : stage.width / 2;
      if (match.state.fighters && match.state.fighters[slot]) {
        match.state.fighters[slot] = fighterCreateFighter(slot + 1, member.name, spawn, spawn.x < mainCx ? 1 : -1, match.state.fighters[slot].stocks, member.charId || "mario", match.staminaHp ?? match.state.staminaHp ?? 0);
        // O-NEW112: 繰り上げ作り直しで消えた開始%を戻す。
        fighterApplyHandicap(match, slot);
        fighterApplyCtlToFighter(match, slot);
      }
      fighterArenaApplyQueueMemberPrefs(match, slot, member);
    }
    // O-NEW172: 猶予中の待機者を元の順番で先頭へ戻す。
    if (heldGrace.length > 0) queue.unshift(...heldGrace);
    // 待機列の最後尾へ送った未準備者へ、最終位置を送る。
    for (const entry of moved) {
      const pos = queue.indexOf(entry);
      if (pos < 0 || !entry.socketId) continue;
      try { io.to(entry.socketId).emit("fighter:arena-left-ring", { matchId: match.id, position: pos + 1 }); } catch { /* noop */ }
    }
    fighterArenaLogPush(match, "rotation", joinerNames.length > 0
      ? `レディアップ期限切れ: ${leaverNames.join("、")} が待機列へ、${joinerNames.join("、")} がリングへ`
      : `レディアップ期限切れ: ${leaverNames.join("、")} が待機列へ`, "");
    fighterEmitLobby(match);
    fighterEmitArenaUpdate(match);
    // 処理中に試合が消えていたら (全員切断などでクリーンアップ済み) 何もしない。
    if (fighterMatches.get(match.id) !== match) return;
    const filled = match.players.filter((p) => p).length;
    if (filled >= 2 && filled === match.players.length) {
      // リングが埋まった: 新しいレディアップで試合を始め直す。
      fighterBeginMatch(match);
    } else {
      // リングが埋まらなかった: 待機状態へ戻し、ホストの開始待ちにする
      // (明示の辞退時と同じ)。
      match.readyDeadline = 0;
      match.readyAt = Array.from({ length: match.players.length }, () => 0);
      match.status = "waiting";
      match.lastActive = Date.now();
      try { io.to("fighter:" + match.id).emit("fighter:ready-done", { matchId: match.id }); } catch { /* noop */ }
      fighterEmitLobby(match);
    }
  }
  // N-2306-NEW4: 待機列の先頭を空きスロットへ入れる (待機中に誰かが抜けた
  // とき)。ソケットが死んでいる人は飛ばす。観戦中だったら観戦を外す。
  // 入れたらロビー・観戦更新を送る。入れたメンバーを返す (いなければ null)。
  // N-2515-NEW-A: 非同期化し、昇格時にペナルティゲートを再確認する
  // (fighterCheckPlayGate は DB を読むため async。呼び出し元は同期関数の
  // ため await せずに呼ぶ — 失敗はこの関数内で握りつぶして null を返す)。
  // 停止中の候補は待機列から外し、本人へ知らせて次の候補へ進む。
  // 同じスロットへの昇格が重ならないよう進行中フラグで直列化する。
  async function fighterArenaPromoteQueueToSlot(match, slot) {
    if (!match || !match.arena || match.status !== "waiting") return null;
    if (!Array.isArray(match.waitingQueue) || match.waitingQueue.length === 0) return null;
    if (!match.players || match.players[slot]) return null;
    if (!match._promotePending) match._promotePending = {};
    if (match._promotePending[slot]) return null;
    match._promotePending[slot] = true;
    try {
      let member = null;
      while (match.waitingQueue.length > 0) {
        const cand = match.waitingQueue[0];
        const s = cand.socketId ? io.sockets.sockets.get(cand.socketId) : null;
        // O-NEW172: 先頭が切断猶予中なら順番を守って昇格を待つ
        // (再接続時の fighterArenaRebindQueue が昇格を再開する)。
        if (!s && fighterArenaQueueEntryInGrace(cand)) return null;
        if (!s || !cand.userId) { match.waitingQueue.shift(); continue; }
        // O-NEW169: 他所属へ移った候補は外して次へ進む。
        if (fighterQueueCandidateMovedOn(match, cand.userId)) { match.waitingQueue.shift(); continue; }
        const gate = await fighterCheckPlayGate(cand.userId);
        if (fighterQueueCandidateMovedOn(match, cand.userId)) {
          const movedIdx = match.waitingQueue.indexOf(cand);
          if (movedIdx >= 0) match.waitingQueue.splice(movedIdx, 1);
          continue;
        }
        // O-NEW164: await 中に列・スロット・状態が変わっていたら、無関係な
        // 先頭を消したり埋まったスロットを上書きしたりしない。
        if (match.status !== "waiting" || match.players[slot]) return null;
        const candIdx = match.waitingQueue.indexOf(cand);
        if (candIdx < 0) continue;
        match.waitingQueue.splice(candIdx, 1);
        if (gate.blocked) {
          try { io.to(cand.socketId).emit("fighter:arena-queue-blocked", { matchId: match.id, error: gate.suspendReason === "grief" ? "suspended-grief" : "suspended", suspendedUntil: gate.suspendedUntil || null }); } catch { /* noop */ }
          continue;
        }
        member = cand;
        break;
      }
      if (!member) return null;
    const memberSocket = io.sockets.sockets.get(member.socketId);
    if (!memberSocket) return null;
    if (match.status !== "waiting" || match.players[slot]) return null; // O-NEW164
    // O-NEW175: 先にリング所属にしてから観戦を外す (同一アリーナの
    // ボイス在籍がメンバー判定で切れないようにする)。
    match.players[slot] = { userId: member.userId, socketId: member.socketId, name: member.name, slot: slot + 1, rttMs: [], ctl: member.ctl };
    memberSocket.data.fighterMatchId = match.id;
    try { memberSocket.join("fighter:" + match.id); } catch { /* noop */ }
    const specMatch = fighterSpectateOf(memberSocket);
    if (specMatch) fighterRemoveSpectator(specMatch, memberSocket, "leave");
    const stage = fighterGetStage(match.stageId);
    const spawn = (match.state.matchSpawns && match.state.matchSpawns[slot]) || stage.spawns[slot] || stage.spawns[0];
    const mainPlat = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
    const mainCx = mainPlat ? mainPlat.x + mainPlat.w / 2 : stage.width / 2;
    if (match.state.fighters && match.state.fighters[slot]) {
      match.state.fighters[slot] = fighterCreateFighter(slot + 1, member.name, spawn, spawn.x < mainCx ? 1 : -1, match.state.fighters[slot].stocks, member.charId || "mario", match.staminaHp ?? match.state.staminaHp ?? 0);
      // O-NEW112: 昇格作り直しで消えた開始%を戻す。
      fighterApplyHandicap(match, slot);
      fighterApplyCtlToFighter(match, slot);
    }
    fighterArenaApplyQueueMemberPrefs(match, slot, member);
      match.lastActive = Date.now();
      fighterArenaLogPush(match, "join", `${member.name} が待機列からリングに入りました`, member.name);
      fighterEmitLobby(match);
      fighterEmitArenaUpdate(match);
      return member;
    } catch (e) {
      process.stderr.write("[error] fighterArenaPromoteQueueToSlot failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
      return null;
    } finally {
      match._promotePending[slot] = false;
    }
  }
  // N-2306-NEW7: 観戦待ち (pendingSpectators) を観戦者へ昇格させる
  // (次の試合の開始時)。上限 (maxSpectators) に達していたら残りは待機のまま。
  // 昇格した人へは現在の状態を1回送る (観戦画面がすぐ出るように)。
  function fighterPromotePendingSpectators(match) {
    if (!match || !Array.isArray(match.pendingSpectators) || match.pendingSpectators.length === 0) return;
    const maxSpec = typeof match.maxSpectators === "number" ? match.maxSpectators : 8;
    const list = fighterSpectatorList(match);
    let promoted = 0;
    while (match.pendingSpectators.length > 0 && list.length < maxSpec) {
      const cand = match.pendingSpectators[0];
      const s = cand.socketId ? io.sockets.sockets.get(cand.socketId) : null;
      // O-NEW178: 切断猶予中の先頭は順番を守って昇格を待つ (待機列と同じ)。
      if (!s && fighterArenaQueueEntryInGrace(cand)) break;
      if (!s) { match.pendingSpectators.shift(); continue; }
      match.pendingSpectators.shift();
      list.push({ socketId: cand.socketId, userId: cand.userId, name: cand.name, joinedAt: cand.joinedAt || Date.now() });
      if (s.data) s.data.fighterSpectateId = match.id;
      try { s.join("fighter-spec:" + match.id); } catch { /* noop */ }
      try { io.to(cand.socketId).emit("fighter:spec-state", fighterBuildSpecSnapshot(match)); } catch { /* noop */ }
      promoted += 1;
    }
    if (promoted > 0) {
      match.lastActive = Date.now();
      fighterEmitArenaUpdate(match);
    }
  }
  // N-2306-NEW8: 切断スロットの CPU 交代タイマーを付ける。3秒経っても
  // 戻らなければ CPU (Lv5) が代打で操作し、止まっていた試合を再開する。
  // 人間が1人も残らなければ CPU 同士にせず引き分けで終える。
  // O-NEW134: 切断・明示退出の記録 (GSP 凍結判定用)。同じスロットは
  // 最初の記録を残す (途中切断か決着後 ragequit かは最初の時点で決まる)。
  // 復帰したら fighterClearDisconnect で消す。
  function fighterRecordDisconnect(match, slot) {
    if (!match || typeof slot !== "number" || slot < 0) return;
    if (!Array.isArray(match.disconnectInfos)) match.disconnectInfos = [];
    if (match.disconnectInfos.some((d) => d && d.slot === slot)) return;
    const f = match.state && match.state.fighters ? match.state.fighters[slot] : null;
    match.disconnectInfos.push({
      slot,
      at: Date.now(),
      stateOver: !!(match.state && match.state.over),
      loserEliminated: !!(f && (f.eliminated || (f.stocks || 0) <= 0)),
    });
  }
  function fighterClearDisconnect(match, slot) {
    if (!match || !Array.isArray(match.disconnectInfos)) return;
    match.disconnectInfos = match.disconnectInfos.filter((d) => !d || d.slot !== slot);
  }
  // O-NEW216: ポーズの原因を分離する。ユーザーポーズ (userPausedBy) と
  // 切断ポーズ (disconnectPausedSlots) は独立に積み上がり、status は
  // どちらか残っている間だけ "paused" になる。従来は同じ status を
  // 共用していたため、ユーザーポーズ中の相手切断→CPU代打再開で
  // ポーズメニューが残り続け、逆に切断ポーズを resume ビットで
  // 解除して不在の相手を殴れた。
  function fighterDisconnectPausedSlots(match) {
    if (!Array.isArray(match.disconnectPausedSlots)) match.disconnectPausedSlots = [];
    return match.disconnectPausedSlots;
  }
  function fighterSyncPauseStatus(match) {
    if (!match || (match.status !== "fighting" && match.status !== "paused")) return false;
    const paused = match.userPausedBy != null || fighterDisconnectPausedSlots(match).length > 0;
    const next = paused ? "paused" : "fighting";
    const changed = match.status !== next;
    match.status = next;
    return changed;
  }
  function fighterClearUserPause(match) {
    if (!match) return;
    match.userPausedBy = null;
    match.pauseUntilMs = 0;
    if (match.pauseTimer) { clearTimeout(match.pauseTimer); match.pauseTimer = null; }
  }
  function fighterResetPauseCauses(match) {
    if (!match) return;
    fighterClearUserPause(match);
    match.disconnectPausedSlots = [];
  }
  // 切断ポーズの原因を外し、試合が実際に再開したら fighter:resumed を
  // 送る (ポーズメニュー・再接続バナーの固着防止)。ユーザーポーズが
  // 残っている間は再開しない (メニューもそのまま)。
  function fighterReleaseDisconnectPause(match, slots) {
    if (!match) return;
    const causes = fighterDisconnectPausedSlots(match);
    for (const sl of slots) {
      const i = causes.indexOf(sl);
      if (i >= 0) causes.splice(i, 1);
    }
    if (fighterSyncPauseStatus(match) && match.status === "fighting") {
      try { io.to("fighter:" + match.id).emit("fighter:resumed", { matchId: match.id, tick: match.simTick || 0, auto: true }); } catch { /* noop */ }
    }
  }
  function fighterScheduleCpuTakeover(match, slot) {
    if (!match || !match.players || !match.players[slot]) return;
    if (!match.cpuTakeoverTimers) match.cpuTakeoverTimers = Array.from({ length: match.players.length }, () => null);
    if (match.cpuTakeoverTimers[slot]) clearTimeout(match.cpuTakeoverTimers[slot]);
    match.cpuTakeoverTimers[slot] = setTimeout(() => {
      match.cpuTakeoverTimers[slot] = null;
      const p = match.players[slot];
      if (!p || p.socketId) return; // 戻ってきた
      if (match.status !== "fighting" && match.status !== "paused") return;
      if (!match.cpuSlots) match.cpuSlots = Array.from({ length: match.players.length }, () => false);
      if (match.cpuSlots[slot]) return;
      const anyHuman = match.players.some((q) => q && q.socketId);
      if (!anyHuman) { fighterEndMatch(match, 0, "disconnect-both"); return; }
      match.cpuSlots[slot] = true;
      fighterRecordDisconnect(match, slot); // O-NEW134
      // O-NEW216: 外すのは切断ポーズの原因だけ。ユーザーポーズが
      // 残っていれば試合は止まったまま (メニューから再開できる)。
      fighterReleaseDisconnectPause(match, [slot]);
      match.lastActive = Date.now();
      try { io.to("fighter:" + match.id).emit("fighter:cpu-takeover", { matchId: match.id, slot: slot + 1, name: p.name }); } catch { /* noop */ }
      try { io.to("fighter-spec:" + match.id).emit("fighter:cpu-takeover", { matchId: match.id, slot: slot + 1, name: p.name }); } catch { /* noop */ }
      fighterBroadcast(match);
    }, FIGHTER_CPU_TAKEOVER_MS);
    if (match.cpuTakeoverTimers[slot].unref) match.cpuTakeoverTimers[slot].unref();
  }
  // N-2306-NEW1/7: 切断したソケットを待機列・観戦待ちから外す
  // (全アリーナを走査する。切断ハンドラから呼ぶ)。
  function fighterArenaDisconnectCleanup(socket) {
    if (!socket || !socket.data || !socket.data.userId) return;
    const userId = socket.data.userId;
    for (const m of fighterMatches.values()) {
      let changed = false;
      if (Array.isArray(m.waitingQueue)) {
        // O-NEW172: 待機列は即削除せず切断猶予 (30秒) の間順番を保持する。
        // O-NEW162/166: 再接続済み (新ソケット) の登録は旧ソケットの
        // 切断で触らない (socketId 一致分だけ猶予入りする)。
        let graced = false;
        for (const q of m.waitingQueue) {
          if (q && q.socketId === socket.id && !q.disconnectedAt) { q.disconnectedAt = Date.now(); graced = true; }
        }
        if (graced) {
          // 猶予切れで先頭が詰まらないよう、期限に掃除＋昇格を試みる。
          const timer = setTimeout(() => {
            if (fighterMatches.get(m.id) !== m || !Array.isArray(m.waitingQueue)) return;
            const before = m.waitingQueue.length;
            m.waitingQueue = m.waitingQueue.filter((q) => !q.disconnectedAt
              || Date.now() - q.disconnectedAt < FIGHTER_ARENA_QUEUE_GRACE_MS
              || (q.socketId && io.sockets.sockets.get(q.socketId)));
            if (m.waitingQueue.length === before) return;
            fighterEmitArenaUpdate(m);
            if (m.status === "waiting") m.players.forEach((pp, i) => { if (!pp) fighterArenaPromoteQueueToSlot(m, i); });
          }, FIGHTER_ARENA_QUEUE_GRACE_MS + 100);
          if (timer.unref) timer.unref();
        }
      }
      // O-NEW178: 観戦者・観戦待ちも待機列と同じ切断猶予 (30秒) を持つ。
      // 即削除すると再接続時の socket 差し替え (fighter:spectate の既存
      // 分岐) の対象自体が消え、瞬断で観戦枠・順序を失っていた。
      let specGraced = false;
      for (const listName of ["spectators", "pendingSpectators"]) {
        if (!Array.isArray(m[listName])) continue;
        for (const q of m[listName]) {
          if (q && q.socketId === socket.id && !q.disconnectedAt) { q.disconnectedAt = Date.now(); specGraced = true; }
        }
      }
      if (specGraced) {
        const timer = setTimeout(() => {
          if (fighterMatches.get(m.id) !== m) return;
          let removed = false;
          for (const listName of ["spectators", "pendingSpectators"]) {
            if (!Array.isArray(m[listName])) continue;
            const before = m[listName].length;
            m[listName] = m[listName].filter((q) => !q.disconnectedAt
              || Date.now() - q.disconnectedAt < FIGHTER_ARENA_QUEUE_GRACE_MS
              || (q.socketId && io.sockets.sockets.get(q.socketId)));
            if (m[listName].length !== before) removed = true;
          }
          if (!removed) return;
          fighterEmitArenaUpdate(m);
          // 観戦枠が空いたら、試合中でなければ観戦待ちを昇格させる。
          if (m.status !== "fighting" && m.status !== "paused") fighterPromotePendingSpectators(m);
        }, FIGHTER_ARENA_QUEUE_GRACE_MS + 100);
        if (timer.unref) timer.unref();
      }
      if (changed) fighterEmitArenaUpdate(m);
    }
  }

  function fighterCleanup(match) {
    if (!match) return;
    if (match.interval) clearInterval(match.interval);
    match.interval = null;
    fighterStopNetLoop(match);
    if (match.disconnectTimers) match.disconnectTimers.forEach((t) => { if (t) clearTimeout(t); });
    match.disconnectTimers = [null, null];
    // N-2306-NEW8: CPU 交代タイマーも片付ける。
    if (match.cpuTakeoverTimers) match.cpuTakeoverTimers.forEach((t) => { if (t) clearTimeout(t); });
    match.cpuTakeoverTimers = [null, null];
    // V-2417-NEW1: ポーズの自動再開タイマーも片付ける。
    if (match.pauseTimer) { clearTimeout(match.pauseTimer); match.pauseTimer = null; }
    // N-2306-NEW7: 観戦待ちの紐付けも片付ける。
    if (Array.isArray(match.pendingSpectators)) {
      for (const sp of match.pendingSpectators) {
        const s = sp.socketId ? io.sockets.sockets.get(sp.socketId) : null;
        if (s) {
          try {
            if (s.data && s.data.fighterSpectateId === match.id) s.data.fighterSpectateId = null;
            s.leave("fighter-spec:" + match.id);
          } catch { /* noop */ }
        }
      }
      match.pendingSpectators = [];
    }
    // N-ARENA: 観戦者の紐付けも片付ける (残ったソケットの fighterSpectateId
    // が死んだ試合を指し続けないようにする。専用タイマーは作っていないため
    // clear 対象は無い)。
    if (Array.isArray(match.spectators)) {
      for (const sp of match.spectators) {
        const s = sp.socketId ? io.sockets.sockets.get(sp.socketId) : null;
        if (s) {
          try {
            if (s.data && s.data.fighterSpectateId === match.id) s.data.fighterSpectateId = null;
            s.leave("fighter-spec:" + match.id);
          } catch { /* noop */ }
        }
      }
      match.spectators = [];
    }
    // N-0706-NEW7: アリーナ通話ルームも解散する (試合が消えたら通話も切る)。
    fighterArenaVoiceClear(match.id);
    fighterMatches.delete(match.id);
    // P-D2: 試合が消えたら永続化スナップショットも消す。
    fighterDeletePersistedMatch(match.id);
  }

  // P-D2: シリアライズ可能なスナップショットを作る。state はそのまま
  // JSON 化できる (fighter:state でも毎回送っている) が、一時的な配列
  // だけ空にする (演出イベント・リプレイ記録は復元に不要で肥大化の原因)。
  function fighterMatchSnapshotData(match) {
    let stateJson = null;
    try {
      const clean = { ...(match.state || {}) };
      clean.recording = false;
      clean.replayFrames = [];
      clean.hitEvents = [];
      clean.koEvents = [];
      clean.shieldBreaks = [];
      clean.techEvents = [];
      clean.steveMinePops = [];
      stateJson = JSON.parse(JSON.stringify(clean));
    } catch {
      return null;
    }
    return {
      version: 1,
      id: match.id,
      status: match.status,
      stageId: match.stageId,
      stageForm: fighterSanitizeStageForm(match.stageForm),
      stageWishes: Array.isArray(match.stageWishes) ? [...match.stageWishes] : [],
      // N-0706-NEW2/NEW6/NEW7: リマッチの再抽選・部屋BGM・ボイス設定も保存する。
      qpStageWishes: Array.isArray(match.qpStageWishes) ? match.qpStageWishes.map((w) => [...(w || [])]) : [],
      qpStageForms: Array.isArray(match.qpStageForms) ? [...match.qpStageForms] : [],
      bgm: fighterSanitizeArenaBgm(match.bgm),
      voiceEnabled: !!match.voiceEnabled,
      // N-HOSTSTAGE / N-QP-FSITEM / N-QP-TEAM: ステージ種別・希望・FS・
      // アイテム・チーム戦も保存する (復元後の再戦・開始時に使う)。
      stageMode: fighterSanitizeStageMode(match.stageMode),
      stagePicks: { ...fighterStagePicksMap(match) }, // O-NEW203: userId -> stageId
      fsMeterOn: !!match.fsMeterOn,
      itemsOn: !!match.itemsOn,
      teamMode: !!match.teamMode,
      // O-NEW107: 味方攻撃も保存する (旧スナップショットは無し = オフ)。
      teamAttack: !!match.teamAttack,
      launchRate: typeof match.launchRate === "number" ? match.launchRate : 1,
      hazardsOn: match.hazardsOn !== false,
      teams: Array.isArray(match.teams) ? [...match.teams] : null,
      quickplay: !!match.quickplay,
      elite: !!match.elite,
      rematchAllowed: !!match.rematchAllowed,
      stocks: match.stocks,
      timeLimit: match.timeLimit,
      staminaHp: match.staminaHp,
      tapJump: match.tapJump,
      stickSensitivity: match.stickSensitivity,
      abSmash: !!match.abSmash,
      colors: Array.isArray(match.colors) ? [...match.colors] : [0, 0],
      // O-NEW109: スロットごとの操作設定も保存する。
      players: (match.players || []).map((p) => (p ? { userId: p.userId, name: p.name, slot: p.slot, ...(p.ctl ? { ctl: p.ctl } : {}) } : null)),
      inputs: match.inputs,
      seqs: match.seqs,
      simTick: match.simTick || 0,
      delayFrames: match.delayFrames,
      inputQueue: match.inputQueue,
      lastApplied: match.lastApplied,
      dropCount: match.dropCount,
      hasTickedInput: match.hasTickedInput,
      fightStartedAt: match.fightStartedAt || 0,
      disconnectStartedAt: match.disconnectStartedAt || [0, 0],
      disconnectInfos: Array.isArray(match.disconnectInfos) ? match.disconnectInfos : [], // O-NEW134
      // O-NEW216: ポーズ原因も保存する (復元後に原因が混線しないように)。
      userPausedBy: typeof match.userPausedBy === "number" ? match.userPausedBy : null,
      disconnectPausedSlots: Array.isArray(match.disconnectPausedSlots) ? [...match.disconnectPausedSlots] : [],
      restoreGraceUntil: match.restoreGraceUntil || 0,
      endInfo: match.endInfo || null,
      rematchExpiresAt: match.endInfo ? match.endInfo.rematchExpiresAt : 0,
      rematchRequests: Array.isArray(match.rematchRequests) ? [...match.rematchRequests] : [null, null],
      lastNonEmptyInputAt: match.lastNonEmptyInputAt || null,
      maxIdleMs: match.maxIdleMs || [0, 0],
      createdAt: match.createdAt || Date.now(),
      lastActive: match.lastActive || Date.now(),
      // O-NEW170: アリーナ属性・協力・セット戦等も保存する (従来は復元で
      // 非アリーナ化し、待機列・ローテーション・協力相方が消えていた)。
      // パスワードは平文でなく salt 付きハッシュのまま保存する
      // (保存しないと復元後にパスワード無しで入れてしまうため)。
      arena: !!match.arena,
      hostUserId: match.hostUserId || null,
      maxPlayers: typeof match.maxPlayers === "number" ? match.maxPlayers : (match.players || []).length,
      maxSpectators: typeof match.maxSpectators === "number" ? match.maxSpectators : 8,
      spectators: fighterSpectatorList(match).map((sp) => ({ userId: sp.userId, name: sp.name, joinedAt: sp.joinedAt || 0 })),
      waitingQueue: (Array.isArray(match.waitingQueue) ? match.waitingQueue : []).map((q) => ({
        userId: q.userId, name: q.name, charId: q.charId, stageId: q.stageId ?? null,
        color: typeof q.color === "number" ? q.color : 0, joinedAt: q.joinedAt || 0,
        ...(q.ctl ? { ctl: q.ctl } : {}),
      })),
      pendingSpectators: (Array.isArray(match.pendingSpectators) ? match.pendingSpectators : []).map((sp) => ({ userId: sp.userId, name: sp.name, joinedAt: sp.joinedAt || 0 })),
      rotation: fighterSanitizeArenaRotation(match.rotation, match.teamMode, match.maxPlayers),
      arenaType: fighterSanitizeArenaType(match.arenaType),
      arenaVisibility: fighterSanitizeArenaVisibility(match.arenaVisibility, match.isPublic),
      isPublic: !!match.isPublic,
      arenaPasswordHash: match.arenaPasswordHash || null,
      arenaPasswordSalt: match.arenaPasswordSalt || null,
      arenaLog: Array.isArray(match.arenaLog) ? match.arenaLog.slice(-FIGHTER_ARENA_LOG_MAX) : [],
      arenaBattles: match.arenaBattles || 0,
      arenaLogBattleNo: match.arenaLogBattleNo || 0,
      arenaStreaks: match.arenaStreaks && typeof match.arenaStreaks === "object" ? match.arenaStreaks : {},
      coop: !!match.coop,
      firstTo: match.firstTo ?? 0,
      handicaps: Array.isArray(match.handicaps) ? [...match.handicaps] : [],
      underdogBoost: !!match.underdogBoost,
      timeBattle: match.timeBattle ?? match.state?.timeBattle ?? false,
      setWins: Array.isArray(match.setWins) ? [...match.setWins] : null,
      cpuSlots: Array.isArray(match.cpuSlots) ? match.cpuSlots.map((v) => !!v) : [],
      kickedUserIds: match.kickedUserIds instanceof Set ? [...match.kickedUserIds] : [],
      pendingArenaRules: match._pendingArenaRules && typeof match._pendingArenaRules === "object" ? { ...match._pendingArenaRules } : null,
      qpMode: match.qpMode === "time" ? "time" : "stock",
      stageOrderIdx: match.stageOrderIdx || 0,
      stageTurnIdx: match.stageTurnIdx || 0,
      state: stateJson,
    };
  }

  // P-D2: 試合を DB へ保存する (ベストエフォート)。対戦中・一時停止中・終了済み（リマッチ枠の間）。
  // 進行中の保存があれば飛ばす (多重 upsert 防止)。失敗はログだけで
  // 試合を止めない (同じ試合の失敗ログは 60 秒に 1 回まで)。
  function fighterPersistMatch(match) {
    if (!match || (match.status !== "fighting" && match.status !== "paused" && match.status !== "over")) return;
    if (match.persisting) return;
    if (!prisma || !prisma.fighterMatchSnapshot) return;
    const data = fighterMatchSnapshotData(match);
    if (!data) return;
    match.persisting = true;
    match.lastPersistAt = Date.now();
    let payload = data;
    try { payload = JSON.parse(JSON.stringify(data)); } catch { match.persisting = false; return; }
    // P-D2: 終了シグナル時の書き出し待ちのため、進行中の保存を覚えておく。
    match.persistPromise = prisma.fighterMatchSnapshot.upsert({
      where: { code: match.id },
      update: { status: match.status, data: payload },
      create: { code: match.id, status: match.status, data: payload },
    }).catch((e) => {
      const now = Date.now();
      if (now - (match.lastPersistErrorAt || 0) > 60 * 1000) {
        match.lastPersistErrorAt = now;
        process.stderr.write("[error] fighter persist failed " + match.id + ": " + (e instanceof Error ? e.message : String(e)) + "\n");
      }
    }).finally(() => { match.persisting = false; match.persistPromise = null; });
  }

  // P-D2: 永続化スナップショットを消す (試合終了・掃除時)。失敗は無視する。
  function fighterDeletePersistedMatch(code) {
    if (!code || !prisma || !prisma.fighterMatchSnapshot) return;
    prisma.fighterMatchSnapshot.delete({ where: { code } }).catch(() => {});
  }

  // N-2306-NEW-A: 試合終了時に、その試合の共有リプレイ行へ勝者をバックフィル
  // する (試合中にアップロードされた行は winner が無いため。アップロード時に
  // 試合が終わっていれば fighter:replay-upload がその場で刻む)。
  // サーバーが刻んだ勝者 (winnerByServer) がある行は触らない。クライアント
  // 送りの winner だけがある行はサーバー正本で上書きする (偽装防止)。
  // 失敗しても試合終了の流れは止めない (呼び出し側は待たない)。
  // N-2506-NEW-C: 2位も一緒にバックフィルする (secondPlaceByServer が目印)。
  // 勝者だけ刻み済みの行にも 2位だけ追記する (両方刻み済みの行だけ触らない)。
  async function fighterBackfillReplayWinners(matchId, winner, secondPlace) {
    if (!matchId || !Number.isInteger(winner)) return;
    const secondOk = Number.isInteger(secondPlace) && secondPlace > 0;
    try {
      const rows = await prisma.fighterReplay.findMany({
        where: { data: { path: ["matchId"], equals: matchId } },
        select: { id: true, data: true },
      });
      for (const row of rows) {
        const d = row.data && typeof row.data === "object" && !Array.isArray(row.data) ? row.data : null;
        if (!d) continue;
        const winnerDone = d.winnerByServer === true && Number.isInteger(d.winner);
        const secondDone = d.secondPlaceByServer === true && Number.isInteger(d.secondPlace);
        if (winnerDone && (!secondOk || secondDone)) continue;
        const next = { ...d };
        if (!winnerDone) { next.winner = winner; next.winnerByServer = true; }
        if (secondOk && !secondDone) { next.secondPlace = secondPlace; next.secondPlaceByServer = true; }
        await prisma.fighterReplay.update({ where: { id: row.id }, data: { data: next } });
      }
    } catch (e) {
      process.stderr.write("[fighter] replay winner backfill failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
    }
  }

  // P-D2: 復元後の猶予タイマーを仕掛ける (戻ってこない側の処理。
  // fighterLeaveMatch の切断タイマーと同じ結末: 片方だけなら相手の勝ち、
  // 両方なら引き分け)。
  function fighterArmRestoreGrace(match, slot) {
    if (!match || !match.disconnectTimers) return;
    if (match.disconnectTimers[slot]) clearTimeout(match.disconnectTimers[slot]);
    match.disconnectTimers[slot] = setTimeout(() => {
      match.disconnectTimers[slot] = null;
      const p = match.players[slot];
      if (!p || p.socketId) return;
      if (match.status !== "fighting" && match.status !== "paused") return;
      // N-FFA-ONLINE: 復元猶予切れも共通処理へ (1v1 では従来通り)。
      fighterAfterFighterGone(match, slot, "disconnect");
    }, Math.max(0, (match.restoreGraceUntil || Date.now() + FIGHTER_PERSIST_GRACE_MS) - Date.now()));
    if (match.disconnectTimers[slot].unref) match.disconnectTimers[slot].unref();
  }

  // P-D2: スナップショットデータから試合オブジェクトを復元して
  // fighterMatches へ入れる。状態は一時停止 (paused) から始め、両スロットに
  // 復元後の猶予 (120 秒) を仕掛ける。再参加があれば join 側がタイマーを
  // 解除して再開する。不正なデータなら null を返す。
  function fighterRestoreMatchFromData(code, data) {
    try {
      if (!data || data.version !== 1 || !data.state || !Array.isArray(data.players)) return null;
      if (data.restoreGraceUntil && Date.now() > data.restoreGraceUntil) { fighterDeletePersistedMatch(code); return null; }
      // NEW-2: 終了済みスナップショットはリマッチ期限切れなら復元しない。
      if (data.status === "over" && data.rematchExpiresAt && Date.now() > data.rematchExpiresAt) { fighterDeletePersistedMatch(code); return null; }
      if (fighterMatches.has(code)) return fighterMatches.get(code);
      // N-FFA-ONLINE: 復元する配列は保存時の人数 (data.players.length) で作る。
      // 旧 1v1 スナップショットは 2 要素のため、従来通り。
      const nRestore = Array.isArray(data.players) ? data.players.length : 2;
      // O-NEW170: アリーナ属性等の復元 (旧スナップショットは未定義のため
      // 既定値に寄せる)。観戦者・待機列・観戦待ちは socketId を持たず
      // disconnectedAt から切断猶予 (30秒) の間に再接続で差し替える。
      const restoreNow = Date.now();
      const restoreName = (v) => (typeof v === "string" && v ? v.slice(0, 64) : "参加者");
      const restoreSpectators = (Array.isArray(data.spectators) ? data.spectators : [])
        .filter((sp) => sp && typeof sp.userId === "string" && sp.userId)
        .slice(0, 8)
        .map((sp) => ({ socketId: null, userId: sp.userId, name: restoreName(sp.name), joinedAt: sp.joinedAt || restoreNow, disconnectedAt: restoreNow }));
      const restorePending = (Array.isArray(data.pendingSpectators) ? data.pendingSpectators : [])
        .filter((sp) => sp && typeof sp.userId === "string" && sp.userId)
        .slice(0, 8)
        .map((sp) => ({ socketId: null, userId: sp.userId, name: restoreName(sp.name), joinedAt: sp.joinedAt || restoreNow, disconnectedAt: restoreNow }));
      const restoreQueue = (Array.isArray(data.waitingQueue) ? data.waitingQueue : [])
        .filter((q) => q && typeof q.userId === "string" && q.userId)
        .slice(0, FIGHTER_ARENA_QUEUE_MAX)
        .map((q) => ({
          userId: q.userId, socketId: null, name: restoreName(q.name),
          charId: typeof q.charId === "string" && Object.hasOwn(FIGHTER_CHARACTERS, q.charId) ? q.charId : "mario",
          stageId: typeof q.stageId === "string" && fighterGetStage(q.stageId).id === q.stageId ? q.stageId : null,
          color: typeof q.color === "number" ? Math.max(0, Math.min(7, Math.floor(q.color))) : 0,
          joinedAt: q.joinedAt || restoreNow,
          ...(q.ctl ? { ctl: fighterSanitizeCtl(q.ctl) } : {}),
          disconnectedAt: restoreNow,
        }));
      const restoreStreaks = {};
      if (data.arenaStreaks && typeof data.arenaStreaks === "object" && !Array.isArray(data.arenaStreaks)) {
        for (const [uid, v] of Object.entries(data.arenaStreaks).slice(0, 64)) {
          if (!v || typeof v !== "object") continue;
          restoreStreaks[uid] = {
            name: restoreName(v.name),
            streak: typeof v.streak === "number" ? Math.floor(v.streak) : 0,
            wins: typeof v.wins === "number" ? Math.max(0, Math.floor(v.wins)) : 0,
            losses: typeof v.losses === "number" ? Math.max(0, Math.floor(v.losses)) : 0,
            games: typeof v.games === "number" ? Math.max(0, Math.floor(v.games)) : 0,
          };
        }
      }
      const restorePendingRules = (() => {
        const p = data.pendingArenaRules;
        if (!p || typeof p !== "object" || Array.isArray(p)) return null;
        const out = {};
        // O-NEW181: 全項目を復元する (型だけ確認し、値は適用時に正規化)。
        for (const k of FIGHTER_ARENA_RULE_KEYS) {
          const v = p[k];
          if (typeof v === "boolean" || typeof v === "number" || typeof v === "string" || Array.isArray(v)) out[k] = v;
        }
        return Object.keys(out).length > 0 ? out : null;
      })();
      const match = {
        id: code,
        status: data.status === "over" ? "over" : "paused",
        stageId: data.stageId,
        stageForm: fighterSanitizeStageForm(data.stageForm),
        stageWishes: Array.isArray(data.stageWishes) ? data.stageWishes : [],
        // N-0706-NEW2/NEW6/NEW7: リマッチの再抽選・部屋BGM・ボイス設定も戻す。
        qpStageWishes: Array.isArray(data.qpStageWishes) ? data.qpStageWishes : [],
        qpStageForms: Array.isArray(data.qpStageForms) ? data.qpStageForms : [],
        bgm: fighterSanitizeArenaBgm(data.bgm),
        voiceEnabled: !!data.voiceEnabled,
        // N-HOSTSTAGE / N-QP-FSITEM / N-QP-TEAM: 復元時に新フィールドも戻す
        // (旧スナップショットは未定義のため既定値に寄せる。state 本体は
        // data.state に fsMeterOn・fighters[].team ごと入っている)。
        stageMode: fighterSanitizeStageMode(data.stageMode),
        stagePicks: (data.stagePicks && typeof data.stagePicks === "object" && !Array.isArray(data.stagePicks)) ? { ...data.stagePicks } : {}, // O-NEW203: 旧配列形式は持ち主不明のため捨てる
        fsMeterOn: !!data.fsMeterOn,
        itemsOn: !!data.itemsOn,
        teamMode: !!data.teamMode,
        // O-NEW107: 味方攻撃を戻す (旧スナップショットは undefined → false)。
        teamAttack: !!data.teamAttack,
        launchRate: data.launchRate ?? data.state?.launchRate ?? 1,
        hazardsOn: data.hazardsOn ?? data.state?.hazardsOn ?? true,
        teams: Array.isArray(data.teams) ? data.teams : (data.state && Array.isArray(data.state.fighters) ? data.state.fighters.map((f) => (f && typeof f.team === "number" ? f.team : -1)) : null),
        quickplay: !!data.quickplay,
        elite: !!data.elite,
        rematchAllowed: !!data.rematchAllowed,
        pausing: false, // O-NEW84: オンライン対戦ではポーズ不可 (復元時も。スナップショットに旧 pausing が残っていても無視する)。
        stocks: data.stocks,
        timeLimit: data.timeLimit,
        staminaHp: data.staminaHp,
        tapJump: data.tapJump,
        stickSensitivity: data.stickSensitivity,
        // O-NEW109: match 側 abSmash の読み戻し欠けを補う。
        abSmash: !!data.abSmash,
        state: data.state,
        colors: Array.isArray(data.colors) ? data.colors : [0, 0],
        players: data.players.map((p, s) => {
          return p && p.userId ? { userId: p.userId, socketId: null, name: p.name || "プレイヤー", slot: s + 1, rttMs: [], ...(p.ctl ? { ctl: fighterSanitizeCtl(p.ctl) } : {}) } : null;
        }),
        inputs: data.inputs || Array.from({ length: nRestore }, () => ({ ...FIGHTER_EMPTY_INPUT })),
        seqs: Array.isArray(data.seqs) ? data.seqs : Array.from({ length: nRestore }, () => 0),
        createdAt: data.createdAt || Date.now(),
        lastActive: Date.now(),
        interval: null, tickCount: 0, lastTickAt: Date.now(),
        disconnectTimers: Array.from({ length: nRestore }, () => null),
        accMs: 0, simTick: data.simTick || 0, delayFrames: data.delayFrames || FIGHTER_DELAY_MIN,
        inputQueue: Array.isArray(data.inputQueue) ? data.inputQueue : Array.from({ length: nRestore }, () => []),
        lastApplied: data.lastApplied || Array.from({ length: nRestore }, () => ({ ...FIGHTER_EMPTY_INPUT })),
        dropCount: Array.isArray(data.dropCount) ? data.dropCount : Array.from({ length: nRestore }, () => 0),
        dropAt: Array.from({ length: nRestore }, () => []),
        hasTickedInput: Array.isArray(data.hasTickedInput) ? data.hasTickedInput : Array.from({ length: nRestore }, () => false),
        lastDelayChangeAt: 0, netInterval: null,
        fightStartedAt: data.fightStartedAt || 0,
        disconnectStartedAt: Array.isArray(data.disconnectStartedAt) ? data.disconnectStartedAt : Array.from({ length: nRestore }, () => 0),
        disconnectInfos: Array.isArray(data.disconnectInfos) ? data.disconnectInfos.filter((d) => d && typeof d.slot === "number") : [], // O-NEW134
        // O-NEW216: 復元時は全員未接続のため、保存分に加えて全スロットを
        // 切断ポーズ原因にする (片方が戻っても相手不在で再開しない)。
        // ユーザーポーズは復元しない (メニューを出した本人がいないため)。
        userPausedBy: null,
        disconnectPausedSlots: data.status === "over" ? [] : data.players.map((pp, i) => (pp ? i : -1)).filter((i) => i >= 0),
        pauseTimer: null, pauseCount: [0, 0], pauseTick: -1, pauseUntilMs: 0,
        tickHistory: [],
        lastNonEmptyInputAt: Array.isArray(data.lastNonEmptyInputAt) ? data.lastNonEmptyInputAt : null,
        maxIdleMs: Array.isArray(data.maxIdleMs) ? data.maxIdleMs : Array.from({ length: nRestore }, () => 0),
        rematchRequests: Array.isArray(data.rematchRequests) ? data.rematchRequests : [null, null],
        endInfo: data.endInfo || null,
        // O-NEW170: アリーナ属性・協力・セット戦等の復元。
        arena: !!data.arena,
        hostUserId: typeof data.hostUserId === "string" ? data.hostUserId : null,
        maxPlayers: [2, 3, 4, 5, 6, 7, 8].includes(Math.floor(data.maxPlayers ?? 0)) ? Math.floor(data.maxPlayers) : nRestore,
        maxSpectators: typeof data.maxSpectators === "number" ? Math.max(0, Math.min(8, Math.floor(data.maxSpectators))) : 8,
        spectators: restoreSpectators,
        waitingQueue: restoreQueue,
        pendingSpectators: restorePending,
        rotation: fighterSanitizeArenaRotation(data.rotation, !!data.teamMode, data.maxPlayers),
        arenaType: fighterSanitizeArenaType(data.arenaType),
        arenaVisibility: fighterSanitizeArenaVisibility(data.arenaVisibility, data.isPublic),
        isPublic: !!data.isPublic,
        arenaPasswordHash: typeof data.arenaPasswordHash === "string" && /^[0-9a-f]{64}$/.test(data.arenaPasswordHash) ? data.arenaPasswordHash : null,
        arenaPasswordSalt: typeof data.arenaPasswordSalt === "string" && /^[0-9a-f]{16}$/.test(data.arenaPasswordSalt) ? data.arenaPasswordSalt : null,
        arenaLog: (Array.isArray(data.arenaLog) ? data.arenaLog : []).slice(-FIGHTER_ARENA_LOG_MAX)
          .filter((e) => e && typeof e === "object")
          .map((e) => ({
            at: typeof e.at === "number" ? e.at : restoreNow,
            kind: typeof e.kind === "string" ? e.kind.slice(0, 32) : "info",
            text: typeof e.text === "string" ? e.text.slice(0, 200) : "",
            ...(typeof e.name === "string" && e.name ? { name: e.name.slice(0, 64) } : {}),
          })),
        arenaBattles: typeof data.arenaBattles === "number" ? Math.max(0, Math.floor(data.arenaBattles)) : 0,
        arenaLogBattleNo: typeof data.arenaLogBattleNo === "number" ? Math.max(0, Math.floor(data.arenaLogBattleNo)) : 0,
        arenaStreaks: restoreStreaks,
        coop: !!data.coop || (Array.isArray(data.players) && data.players.some((pp, i) => pp && data.players.some((qq, j) => j > i && qq && qq.userId === pp.userId))),
        firstTo: [0, 2, 3, 5].includes(Math.floor(data.firstTo ?? 0)) ? Math.floor(data.firstTo) : 0,
        handicaps: (Array.isArray(data.handicaps) ? data.handicaps : []).slice(0, 8)
          .map((h) => (typeof h === "number" ? Math.max(0, Math.min(300, Math.floor(h))) : 0)),
        underdogBoost: !!data.underdogBoost,
        timeBattle: data.timeBattle ?? data.state?.timeBattle ?? false,
        setWins: Array.isArray(data.setWins) ? data.setWins.slice(0, 8).map((v) => (typeof v === "number" ? Math.max(0, Math.floor(v)) : 0)) : null,
        cpuSlots: Array.from({ length: nRestore }, (_, i) => !!(Array.isArray(data.cpuSlots) && data.cpuSlots[i])),
        cpuTakeoverTimers: Array.from({ length: nRestore }, () => null),
        kickedUserIds: new Set((Array.isArray(data.kickedUserIds) ? data.kickedUserIds : [])
          .filter((v) => typeof v === "string" && v).slice(0, 64)),
        _pendingArenaRules: restorePendingRules,
        qpMode: data.qpMode === "time" ? "time" : "stock",
        stageOrderIdx: typeof data.stageOrderIdx === "number" ? Math.max(0, Math.floor(data.stageOrderIdx)) : 0,
        stageTurnIdx: typeof data.stageTurnIdx === "number" ? Math.max(0, Math.floor(data.stageTurnIdx)) : 0,
        persisting: false,
        lastPersistAt: Date.now(),
      };
      fighterMatches.set(code, match);
      // P-D2: 復元期限は初回復元時に決め、再起動を繰り返しても延ばさない。
      // (期限を DB へ即書き込まないと、起動のたびに 120 秒がリセットされ
      // 戻らない試合の行が残り続ける。)
      if (data.restoreGraceUntil) match.restoreGraceUntil = data.restoreGraceUntil;
      else match.restoreGraceUntil = Date.now() + FIGHTER_PERSIST_GRACE_MS;
      fighterPersistMatch(match);
      // 全スロットとも未接続のため、復元後の猶予を全員に仕掛ける。
      // (片方でも戻れば join 側が解除し、status を fighting に戻す)
      // NEW-2: 終了済み試合には猶予タイマーやティックループは不要。
      if (data.status !== "over") {
        for (let s = 0; s < match.players.length; s++) fighterArmRestoreGrace(match, s);
        fighterStartLoop(match);
      }
      fighterStartNetLoop(match);
      return match;
    } catch {
      return null;
    }
  }

  // P-D2: 指定コードの試合を DB から復元する (fighter:join のフォールバック用)。
  async function fighterRestoreOneMatch(code) {
    if (!code) return null;
    const existing = fighterMatches.get(code);
    if (existing) return existing;
    if (!prisma || !prisma.fighterMatchSnapshot) return null;
    try {
      const row = await prisma.fighterMatchSnapshot.findUnique({ where: { code } });
      if (!row || !row.data) return null;
      if (row.updatedAt && Date.now() - new Date(row.updatedAt).getTime() > FIGHTER_PERSIST_RESTORE_TTL_MS) {
        fighterDeletePersistedMatch(code);
        return null;
      }
      return fighterRestoreMatchFromData(row.code, row.data);
    } catch {
      return null;
    }
  }

  // P-D2: ユーザーが参加中の試合を DB から探して復元する (fighter:recover 用)。
  async function fighterRestoreMatchForUser(userId) {
    if (!prisma || !prisma.fighterMatchSnapshot) return null;
    try {
      // B1 (2026-11-21 01:41 #10): 全表スキャンをやめ、復元期限内 (15分) の
      // 新しい行だけを最大 100 件読む。ユーザー絞り込みは data (Json) 内の
      // players を見るため DB 側ではできず、100 件以内でメモリ照合する
      // (真の DB 絞り込みには playerIds 列の追加が必要 = schema 変更のため別途)。
      const rows = await prisma.fighterMatchSnapshot.findMany({
        where: { updatedAt: { gte: new Date(Date.now() - FIGHTER_PERSIST_RESTORE_TTL_MS) } },
        orderBy: { updatedAt: "desc" },
        take: 100,
      });
      const now = Date.now();
      for (const row of rows) {
        const data = row.data;
        if (!data || !Array.isArray(data.players)) continue;
        if (!data.players.some((p) => p && p.userId === userId)) continue;
        if (row.updatedAt && now - new Date(row.updatedAt).getTime() > FIGHTER_PERSIST_RESTORE_TTL_MS) continue;
        const match = fighterRestoreMatchFromData(row.code, data);
        if (match) return match;
      }
      return null;
    } catch {
      return null;
    }
  }

  // P-D2: 起動時に DB から対戦中の試合をすべて復元する。古い行は削除する。
  async function fighterRestoreMatches() {
    if (!prisma || !prisma.fighterMatchSnapshot) return 0;
    try {
      const rows = await prisma.fighterMatchSnapshot.findMany({ orderBy: { updatedAt: "desc" } });
      let restored = 0;
      const now = Date.now();
      for (const row of rows) {
        if (!row.data || (row.updatedAt && now - new Date(row.updatedAt).getTime() > FIGHTER_PERSIST_RESTORE_TTL_MS)) {
          fighterDeletePersistedMatch(row.code);
          continue;
        }
        // P-D2: 復元期限を過ぎた行は復元せず消す (再起動のたびに猶予が
        // リセットされて戻らない試合が残り続けるのを防ぐ)。
        if (row.data.restoreGraceUntil && now > row.data.restoreGraceUntil) {
          fighterDeletePersistedMatch(row.code);
          continue;
        }
        if (fighterRestoreMatchFromData(row.code, row.data)) restored += 1;
      }
      if (restored > 0) process.stdout.write(`[info] fighter matches restored from DB: ${restored}\n`);
      return restored;
    } catch (e) {
      process.stderr.write("[error] fighter restore failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
      return 0;
    }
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
    // N-FFA-ONLINE: 全スロットの RTT (90パーセンタイル) のうち最大のものを見る。
    // 1v1 では従来の r0/r1 と同一。
    const rtts = match.players.map((p) => fighterRtt90(p && p.rttMs)).filter((v) => typeof v === "number");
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
    // N-2306-NEW8: CPU 代打のスロットは CPU 入力を返す (切断者の代わりに
    // CPU が操作する。キューは使わない。脱落済みのファイターは空入力)。
    if (match.cpuSlots && match.cpuSlots[slot] && match.state && match.state.fighters && match.state.fighters[slot] && !match.state.fighters[slot].eliminated) {
      return fighterCpuInputByLevel(match.state, match.state.fighters[slot], 5, targetTick / 120);
    }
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
    // N-HEAVY (2026-11-23): ドロップの内訳を数える (debug-stats 用)。
    // empty = キューが空 (入力が本当に届いていない。緊急ルールの分母は
    // こちらだけ)。future = キューに未来ティックの入力しかない
    // (クライアントの 60Hz 送信が 120Hz の刻みを 1 刻み飛ばす位相の穴。
    // 実測で全ドロップの約97%、差は常にちょうど 1 刻み。D を上げても
    // 減らない — 実測で D 4→12 の間に未来ドロップは増え続けた — ため
    // 緊急ルールの分母にしない)。
    if (!match.dropWhy) match.dropWhy = { empty: [], future: [] };
    if (q.length === 0) {
      match.dropWhy.empty[slot] = (match.dropWhy.empty[slot] || 0) + 1;
      if (!match.dropAt[slot]) match.dropAt[slot] = [];
      match.dropAt[slot].push(Date.now());
      if (match.dropAt[slot].length > 500) match.dropAt[slot].splice(0, match.dropAt[slot].length - 500);
    } else {
      match.dropWhy.future[slot] = (match.dropWhy.future[slot] || 0) + 1;
      // 診断: 未来ドロップ時のキュー先頭ティックと targetTick の差 (直近5件)。
      const gap = q[0].tick - targetTick;
      if (!match.futureGaps) match.futureGaps = [];
      match.futureGaps.push(gap);
      if (match.futureGaps.length > 5) match.futureGaps.shift();
    }
    match.dropCount[slot] = (match.dropCount[slot] || 0) + 1;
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
    for (let slot = 0; slot < match.players.length; slot++) {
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
    // N-HEAVY (2026-11-23): dropAt には空キューのドロップ (入力が本当に
    // 届いていない) だけが入る。未来ティックのみのドロップは刻み位相の穴
    // によるもので D を上げても減らないため、ここでは数えない。
    // 2026-11-20: 5秒分 (600ステップ) たまるまで発火しない。試合開始直後は
    // 分母が小さく、カウントダウン中のドロップでドロップ率が 5% を超えて
    // D が無駄に上がる (localhost でも 4→9 まで上がった) ため。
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
      if (steps10s >= 600) {
        // N-FFA-ONLINE: 全スロットのドロップ率を見る (1v1 では従来通り 2 スロット)。
        for (let slot = 0; slot < match.players.length; slot++) {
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
      for (let slot = 0; slot < match.players.length; slot++) {
        if (match.dropAt[slot]) match.dropAt[slot] = match.dropAt[slot].filter((t) => t >= winStart);
      }
    }
    // netstats を全員へ送る。
    // O-NEW124: 表示 RTT は単発サンプルではなく遅延D決定と同じ p90
    // (fighterRtt90)。未計測は null のまま (クライアントは非表示)。
    const rtts = match.players.map((p) => fighterRtt90(p && p.rttMs));
    io.to("fighter:" + match.id).emit("fighter:netstats", {
      rtt: rtts,
      delayFrames: match.delayFrames || FIGHTER_DELAY_MIN,
      displayMs: fighterDisplayMs(match.delayFrames || FIGHTER_DELAY_MIN),
      drops: match.players.map((_, s) => match.dropCount[s] || 0),
    });
    // P-D2: 対戦中の試合を DB へ定期保存する (再起動で消えないようにする)。
    if ((match.status === "fighting" || match.status === "paused") && Date.now() - (match.lastPersistAt || 0) >= FIGHTER_PERSIST_INTERVAL_MS) {
      fighterPersistMatch(match);
    }
  }

  // N-ESC: 違反回数に応じた利用停止期間の段階表 (本家 Quickplay §Overview)。
  // 本家は切断・放置の繰り返しで停止期間が長くなる。幅はコミュニティ報告値
  // (初回 約26〜30分 → 45〜47分 → 約1時間) で、公式値は非公開のため近似。
  // 切断ペナルティ・放置/自滅ペナルティの両方で使う。停止の発動回数は
  // 呼び出し側で決める (切断 3回以上 / 放置・自滅 5回以上)。
  function fighterEscalatedSuspensionMs(violations) {
    if (violations >= 9) return 60 * 60 * 1000;
    if (violations >= 7) return 45 * 60 * 1000;
    return 30 * 60 * 1000;
  }

  // 139 P0-H: 切断ペナルティの判定 (サーバー側のみ)。
  // 直近30試合のうち reason="disconnect" の回数を数える。
  // 2回以上で警告、3回以上は直近の切断から利用停止。期間は繰り返し回数で
  // エスカレートする (N-ESC: 3〜6回=30分 / 7〜8回=45分 / 9回以上=60分)。
  // N-2906-NEW5: 初回停止をコミュニティ報告の 3回に合わせた (旧 5回)。
  // 出典は FAQ・体験談のみで信頼度は低〜中のため、公式値が出れば見直す。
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
      if (disconnects >= 3 && disconnectRows.length) {
        const latest = disconnectRows[0];
        const suspendedUntil = new Date(latest.createdAt).getTime() + fighterEscalatedSuspensionMs(disconnects);
        if (Date.now() < suspendedUntil) {
          return { blocked: true, warning: true, disconnects, suspendedUntil };
        }
      }
      return { blocked: false, warning: disconnects >= 2, disconnects };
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
  // 直近の違反から利用停止 (期間は N-ESC の段階表でエスカレート)。
  // (作成・参加・クイックプレイの全入口でゲート)。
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
        const suspendedUntil = new Date(latest.createdAt).getTime() + fighterEscalatedSuspensionMs(griefs);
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
    // N-FFA-ONLINE: 全スロットの放置時間を確定する (1v1 では従来通り 2 スロット)。
    for (let slot = 0; slot < match.players.length; slot++) {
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
    if (!match || !match.players) return [null, null];
    // N-FFA-ONLINE: スロット数分の配列を用意する (1v1 では従来通り 2 要素)。
    const out = Array.from({ length: match.players.length }, () => null);
    const now = Date.now();
    const sds = (match.state && Array.isArray(match.state.sds)) ? match.state.sds : [0, 0];
    for (let slot = 0; slot < match.players.length; slot++) {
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
  const FIGHTER_RATING_K = 32; // Elo 基準K値 (配置戦・上位で変動。fighterRatingK)
  const FIGHTER_RATING_MIN = 100; // 戦闘力フロア (これ以下には下がらない)
  const FIGHTER_RATING_MAX = 4000; // 戦闘力キャップ
  const FIGHTER_PROVISIONAL_GAMES = 10; // 配置戦 (この試合数未満は K が大きい)
  const FIGHTER_DISCONNECT_PENALTY = 8; // 切断・明示退出の敗北への追加減点
  const FIGHTER_VOID_MS = 8000; // 開始直後 (カウントダウン含む) の切断終了は無効試合
  const FIGHTER_PAIR_WINDOW_MS = 30 * 60 * 1000; // 同一相手連戦の減衰が効く時間窓
  // 戦闘力ランク (UI 班と共通仕様)。[到達値, 名前] を昇順に並べる。
  // <1000 ブロンズ / <1300 シルバー / <1500 ゴールド / <1700 プラチナ /
  // <1900 ダイヤ / <2100 マスター / <2300 グランドマスター / >=2300 レジェンド。
  const FIGHTER_RANK_BANDS = [
    [0, "ブロンズ"], [1000, "シルバー"], [1300, "ゴールド"], [1500, "プラチナ"],
    [1700, "ダイヤ"], [1900, "マスター"], [2100, "グランドマスター"], [2300, "レジェンド"],
  ];
  // rating -> { rank, nextRankAt }。nextRankAt は次ランク到達値 (最上位は null)。
  function fighterRankOf(rating) {
    const r = typeof rating === "number" && Number.isFinite(rating) ? rating : FIGHTER_RATING_INITIAL;
    let idx = 0;
    for (let i = 0; i < FIGHTER_RANK_BANDS.length; i++) if (r >= FIGHTER_RANK_BANDS[i][0]) idx = i;
    return {
      rank: FIGHTER_RANK_BANDS[idx][1],
      nextRankAt: idx + 1 < FIGHTER_RANK_BANDS.length ? FIGHTER_RANK_BANDS[idx + 1][0] : null,
    };
  }
  // K値: 配置戦 (10戦未満) は 48 で早く適正帯へ、上位 (2100+) は 24 で安定、
  // それ以外は基準 32。格上勝ちほど多くもらえるのは期待値側で効く。
  function fighterRatingK(games, rating) {
    if (games < FIGHTER_PROVISIONAL_GAMES) return 48;
    return rating >= 2100 ? 24 : FIGHTER_RATING_K;
  }
  // 同一相手との連戦減衰 (談合・稼ぎ防止)。30分以内の再戦は増減が
  // 1 -> 0.7 -> 0.5 倍に減る。インメモリ (再起動でリセットされるが、
  // 稼ぎ防止としては十分。テトリスのリマッチ減衰と同方式)。
  const fighterPairHistory = new Map(); // "userA|userB" (昇順) -> { count, lastAt }
  function fighterPairKey(a, b) { return a < b ? a + "|" + b : b + "|" + a; }
  function fighterPairDecayMult(userA, userB, now) {
    const h = fighterPairHistory.get(fighterPairKey(userA, userB));
    if (!h || now - h.lastAt > FIGHTER_PAIR_WINDOW_MS) return 1;
    return h.count <= 0 ? 1 : h.count === 1 ? 0.7 : 0.5;
  }
  function fighterPairRecord(userA, userB, now) {
    const key = fighterPairKey(userA, userB);
    const h = fighterPairHistory.get(key);
    if (!h || now - h.lastAt > FIGHTER_PAIR_WINDOW_MS) fighterPairHistory.set(key, { count: 1, lastAt: now });
    else { h.count += 1; h.lastAt = now; }
    if (fighterPairHistory.size > 5000) {
      for (const [k, v] of fighterPairHistory) if (now - v.lastAt > FIGHTER_PAIR_WINDOW_MS) fighterPairHistory.delete(k);
    }
  }
  const FIGHTER_QP_RTT_MAX_MS = 300; // §3.3.4: これを超える回線は参加不可
  const FIGHTER_QP_SWEEP_MS = 5000; // マッチング試行・状態通知の間隔
  const FIGHTER_QP_PING_MS = 10000; // キュー待機中の RTT 再計測の間隔

  // P1-1: Elo レートの期待勝率。Ra が Rb に勝つ確率。
  function fighterEloExpected(ra, rb) {
    return 1 / (1 + Math.pow(10, (rb - ra) / 400));
  }

  // P1-1: 1人のレートを取得する。未プレイのキャラは初期レート 1500。
  // DB が読めなければ初期レートとして扱う (キュー入れを止めない)。
  // O-INITRATING: 未プレイキャラの初期レートは一律1500ではなくロースター
  // 平均 (本家はロースターGSPが高いほど未プレイキャラの初期GSPも高い)。
  // fighterGetRosterGsp は未プレイを1500として平均するため、1キャラで
  // 強くなれば別キャラの初戦も強い相手と当たる。DB が読めなければ 1500。
  async function fighterGetRating(userId, charId) {
    try {
      const row = await prisma.fighterRating.findUnique({ where: { userId_charId: { userId, charId } } });
      if (row) return row.rating;
      return await fighterGetRosterGsp(userId);
    } catch {
      return FIGHTER_RATING_INITIAL;
    }
  }

  // O-ELITE-WIN: レートと勝敗数を一緒に取る (エリート判定の勝率補正用)。
  // DB が読めなければ初期レート・0 勝 0 敗として扱う。
  // O-INITRATING: 行が無いときの rating はロースター平均 (上記参照)。
  async function fighterGetRatingRow(userId, charId) {
    try {
      const row = await prisma.fighterRating.findUnique({ where: { userId_charId: { userId, charId } }, select: { rating: true, wins: true, losses: true } });
      if (row) return { rating: row.rating, wins: row.wins, losses: row.losses };
      return { rating: await fighterGetRosterGsp(userId), wins: 0, losses: 0 };
    } catch {
      return { rating: FIGHTER_RATING_INITIAL, wins: 0, losses: 0 };
    }
  }

  // O-RGSP: ロースターGSP (全20キャラの戦闘力の平均)。未プレイキャラは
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

  // P1-1: 試合終了時に全員のレートを更新する (Elo)。
  // winner: 1..N (勝ったスロット+1)、0 = 引き分け (0.5 勝ち扱い)。
  // - 増減 = K × (score - 期待勝率) × 同一相手減衰。格上に勝つほど期待勝率が
  //   低いため多くもらえ、格下に負けるほど多く失う (Elo 期待値)。
  // - K は配置戦 48 / 通常 32 / 2100+ は 24 (fighterRatingK)。
  // - 3連勝目から連勝ボーナス +2 ずつ (最大 +8、切断絡みの試合では付かない)。
  // - 切断・明示退出者は敗北 + 追加減点 8。残った側は凍結 (O-NEW134、本家
  //   通り)。決着確定後の ragequit だけ勝者にも通常加算する。
  // - 開始 8 秒以内の切断・退出・desync 終了は無効試合 (全員凍結)。
  //   desync・両者切断・協力プレイも全員凍結。
  // - 戦闘力は 100〜4000 にクランプ。勝ちは最低 +1、負けは最低 -1。
  // 戻り値は各スロットの { slot, userId, charId, before, after, delta, rank,
  //   rankBefore, nextRankAt, peak, streak, bestStreak, ... }。
  // DB が読めなければ空配列を返し、試合の終了自体は止めない。
  // O-NEW183: 戦闘力更新の原子化。同一ユーザーの試合が同時終了すると
  // 古い before 基準で上書きし合うため、ユーザー単位の直列化ロックで
  // 読み→計算→書きを一続きにする (単一プロセス前提。書き込み自体も
  // 下のトランザクション+upsert で部分更新・初回作成競合を防ぐ)。
  const fighterRatingLocks = new Map(); // userId -> Promise (直列化チェーン)
  async function fighterUpdateRatings(match, winner, reason) {
    const userIds = [...new Set((match && Array.isArray(match.players) ? match.players : [])
      .filter((pl) => pl && pl.userId).map((pl) => pl.userId))].sort();
    const releases = [];
    try {
      for (const uid of userIds) {
        const prev = fighterRatingLocks.get(uid) || Promise.resolve();
        let release;
        const cur = new Promise((resolve) => { release = resolve; });
        const chain = prev.then(() => cur);
        fighterRatingLocks.set(uid, chain);
        await prev;
        releases.push(() => {
          release();
          // 自分のチェーンが末尾のままなら掃除する。
          if (fighterRatingLocks.get(uid) === chain) fighterRatingLocks.delete(uid);
        });
      }
      return await fighterUpdateRatingsInner(match, winner, reason);
    } finally {
      for (const r of releases.reverse()) r();
    }
  }
  async function fighterUpdateRatingsInner(match, winner, reason) {
    try {
      const entries = [];
      // N-FFA-ONLINE: 全スロットのレートを取る (1v1 では従来通り 2 スロット)。
      for (let slot = 0; slot < match.players.length; slot++) {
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
        // O-INITRATING: 行が無い初戦の before もロースター平均 (上記参照)。
        // 1500 固定だと初戦の Elo 計算の基準がズレる。
        before.push(row ? row.rating : await fighterGetRosterGsp(e.userId));
      }
      // N-TEAM-WIN: チーム戦では勝敗をチーム単位で決める (本家 SmashWiki
      // 「Team Battle」: 勝利チームの全員が勝利ポーズ = 全員が勝者)。
      // winningTeam は勝者スロットのチーム。-1 = チームなし (FFA/1v1)。
      const winningTeam = match.teamMode && winner > 0 && match.state && match.state.fighters && match.state.fighters[winner - 1]
        ? (match.state.fighters[winner - 1].team ?? -1)
        : -1;
      const teamOfSlot = (slotIdx) => (match.teamMode && match.state && match.state.fighters && match.state.fighters[slotIdx]
        ? (match.state.fighters[slotIdx].team ?? -1) : -1);
      // O-NEW134: 切断スロットの集合 (disconnectInfos + CPU 代打スロット)。
      const disconnectInfos = Array.isArray(match.disconnectInfos) ? match.disconnectInfos : [];
      // O-NEW220: 3人以上で「脱落済み」の退出・切断は決着後 ragequit
      // ではない。試合は続いており、本人は既に負けが確定しているため、
      // 凍結解除・追加ペナルティ・CPU代打の敗北上書きの対象から外す
      // (チーム戦でチームが勝てば脱落済み切断者も勝利扱い)。1v1 では
      // 脱落＝決着なので従来通り ragequit として扱う。
      const eliminatedDisconnectSlots = new Set(
        entries.length > 2
          ? disconnectInfos.filter((d) => d && d.loserEliminated).map((d) => d.slot)
          : []);
      const meaningfulDisconnectInfos = disconnectInfos.filter((d) => d && !eliminatedDisconnectSlots.has(d.slot));
      const disconnectedSlots = new Set(meaningfulDisconnectInfos.map((d) => d.slot));
      if (Array.isArray(match.cpuSlots)) match.cpuSlots.forEach((v, idx) => { if (v && !eliminatedDisconnectSlots.has(idx)) disconnectedSlots.add(idx); });
      const anyDisconnect = disconnectedSlots.size > 0;
      const ragequit = meaningfulDisconnectInfos.some((d) => d && (d.stateOver || d.loserEliminated));
      // 短時間試合の無効化: 開始 (fightStartedAt、カウントダウン含む) から
      // 8 秒以内の切断・退出・desync 終了は事故として全員凍結する。切断は
      // 10 秒の復帰猶予後に終了するため、終了時刻ではなく最初の切断記録
      // 時刻で判定する。KO・タイムアップ決着は対象外 (短くても正規決着)。
      const fightStart = match.fightStartedAt || match.createdAt || 0;
      const firstDisconnectAt = meaningfulDisconnectInfos.reduce(
        (min, d) => (d && typeof d.at === "number" && d.at > 0 ? Math.min(min, d.at) : min), Infinity);
      const shortMatch = fightStart > 0 && reason !== "ko" && reason !== "timeout"
        && Math.min(Date.now(), firstDisconnectAt) - fightStart < FIGHTER_VOID_MS;
      // 同一相手連戦の減衰は 1v1 のみ (FFA・チーム戦は相手が特定できない)。
      const now = Date.now();
      const decayMult = entries.length === 2
        ? fighterPairDecayMult(entries[0].userId, entries[1].userId, now) : 1;
      const out = [];
      const ratingWrites = []; // O-NEW183: 全員分を集めてから一括で書く
      let ratedSomeone = false;
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        const isWinnerSlot = winningTeam >= 0 ? teamOfSlot(i) === winningTeam : winner === i + 1;
        let score = winner === 0 ? 0.5 : isWinnerSlot ? 1 : 0;
        if (reason === "disconnect-both") score = 0.5;
        // O-NEW185: desync の申告側に非がある場合 (fighterDeclareDesync が
        // match.desyncFaultSlot を立てる) は申告側だけ敗北として下げる。
        const desyncFault = reason === "desync" && Number.isInteger(match.desyncFaultSlot) ? match.desyncFaultSlot : -1;
        if (desyncFault >= 0 && i === desyncFault) score = 0;
        // O-NEW134: CPU 代打スロットは切断者本人のスロット。切断者は
        // 敗北として下げる (score 0)。両者切断は上の 0.5 のまま。
        if (reason !== "disconnect-both" && match.cpuSlots && match.cpuSlots[i] && !eliminatedDisconnectSlots.has(i)) score = 0;
        // N-FFA-ONLINE: 3〜8人乱闘は各対戦相手との期待勝率の平均を使う。
        // 1v1 では相手が1人のため従来の値と同一。
        // N-TEAM-WIN: チーム戦では相手チームのメンバーとの期待勝率の平均
        // (味方とは対戦しないため除外)。FFA/1v1 は従来通り全員との平均。
        let expected = 0;
        let oppCount = 0;
        for (let j = 0; j < before.length; j++) {
          if (j === i) continue;
          if (winningTeam >= 0 && teamOfSlot(j) === teamOfSlot(i)) continue;
          expected += fighterEloExpected(before[i], before[j]);
          oppCount += 1;
        }
        expected = oppCount > 0 ? expected / oppCount : 0.5;
        // 凍結判定: 協力 (O-NEW96)・両者切断・desync・短時間無効は全員凍結。
        // 途中切断・明示退出では切断者以外の全員を凍結する (O-NEW134)。
        // 決着確定後の切断 (ragequit) だけ凍結しない。
        const freezeByDisconnect = anyDisconnect && !disconnectedSlots.has(i) && !ragequit;
        // O-NEW185: 非のある desync では申告側以外を凍結し、申告側だけ
        // 敗北分を下げる (相手の戦闘力は上げない=談合・稼ぎ防止)。
        const freeze = reason === "disconnect-both"
          || (reason === "desync" && i !== desyncFault)
          || match.coop === true || shortMatch || freezeByDisconnect;
        const frozenReason = !freeze ? null
          : shortMatch ? "short-match"
          : reason === "desync" ? "desync"
          : reason === "disconnect-both" ? "disconnect-both"
          : match.coop === true ? "coop"
          : "opponent-disconnect";
        const winsBefore = rows[i] ? rows[i].wins : 0;
        const lossesBefore = rows[i] ? rows[i].losses : 0;
        const streakBefore = rows[i] && typeof rows[i].streak === "number" ? rows[i].streak : 0;
        const peakBefore = rows[i] && typeof rows[i].peak === "number" ? rows[i].peak : before[i];
        const bestStreakBefore = rows[i] && typeof rows[i].bestStreak === "number" ? rows[i].bestStreak : 0;
        const kFactor = fighterRatingK(winsBefore + lossesBefore, before[i]);
        let delta = 0;
        let streakBonus = 0;
        let upsetBonus = 0;
        let protection = 0;
        let comebackBonus = 0;
        let returnBonus = 0;
        let lossCushion = 0;
        let disconnectPenalty = 0;
        let after = before[i];
        let streakAfter = streakBefore;
        if (!freeze) {
          ratedSomeone = true;
          delta = Math.round(kFactor * (score - expected) * decayMult);
          if (score === 1) delta = Math.max(1, delta);
          if (score === 0) delta = Math.min(-1, delta);
          // 連勝ボーナス: 3連勝目から +2 ずつ最大 +8。切断絡みの試合
          // (ragequit 勝ち含む) では付かない。streak は符号付き (負=連敗中)。
          // O-NEW219: 連戦減衰を掛ける (従来はボーナスだけ減衰を迂回し、
          // 同じ相手から毎試合 最大+8 を稼ぎ続けられた)。FFA/チーム戦は
          // 相手全員とのペア減衰の最小値を使う (下の記録と対)。
          const winStreakAfter = streakBefore > 0 ? streakBefore + 1 : 1;
          if (score === 1 && !anyDisconnect && winStreakAfter >= 3) {
            let streakDecay = decayMult;
            if (entries.length > 2) {
              streakDecay = 1;
              for (let j = 0; j < entries.length; j++) {
                if (j === i || entries[j].userId === e.userId) continue;
                if (winningTeam >= 0 && teamOfSlot(j) === teamOfSlot(i)) continue;
                streakDecay = Math.min(streakDecay, fighterPairDecayMult(e.userId, entries[j].userId, now));
              }
            }
            streakBonus = Math.round(Math.min(8, (winStreakAfter - 2) * 2) * streakDecay);
            delta += streakBonus;
          }
          // 波 (2026-12-15、テトリスと同式・src/lib/ratingFun.ts):
          // 格上撃破 (差の1%・最大+2) / 格上相手の敗北保護 (差の1%・最大2) /
          // KO負けは最低でもK=32換算-5 (「43は上がりすぎ。1も下がらな過ぎ」
          // 指摘で弱めた。例: 400差格上撃破+31、400差格上に負け-5) /
          // 復活+4 (3連敗以上から) / 復帰+3 (最高から150以上低下) /
          // 連敗緩和 (3連敗目から2/4/6)。切断絡みでは付かない。
          if (!anyDisconnect && oppCount > 0) {
            let oppRatingSum = 0;
            for (let j = 0; j < before.length; j++) {
              if (j === i) continue;
              if (winningTeam >= 0 && teamOfSlot(j) === teamOfSlot(i)) continue;
              oppRatingSum += before[j];
            }
            const ratingDiff = oppRatingSum / oppCount - before[i]; // 正 = 相手が格上
            if (score === 1 && ratingDiff > 0) {
              upsetBonus = Math.round(Math.min(2, ratingDiff * 0.01) * (kFactor / 32) * decayMult);
              delta += upsetBonus;
            }
            if (score === 1) {
              if (streakBefore <= -3) comebackBonus = 4;
              if (peakBefore - before[i] >= 150) returnBonus = 3;
              if (comebackBonus + returnBonus > 6) returnBonus = Math.max(0, 6 - comebackBonus);
              comebackBonus = Math.round(comebackBonus * decayMult);
              returnBonus = Math.round(returnBonus * decayMult);
              delta += comebackBonus + returnBonus;
            }
            if (score === 0) {
              if (ratingDiff > 0) {
                protection = Math.round(Math.min(2, ratingDiff * 0.01) * (kFactor / 32) * decayMult);
              }
              const lossStreakAfter = streakBefore < 0 ? -streakBefore + 1 : 1;
              if (lossStreakAfter >= 3) lossCushion = Math.min(6, (lossStreakAfter - 2) * 2);
              // 保護+緩和でも KO 負けは最低 K=32換算-5 下がる
              // (格上に負けて-1で済むのは下がらな過ぎ、という指摘対応)。
              // 実効分だけ記録する。
              const lossFloor = Math.max(1, Math.round(5 * (kFactor / 32) * decayMult));
              const relief = Math.min(protection + lossCushion, Math.max(0, -delta - lossFloor));
              if (relief < protection + lossCushion) {
                lossCushion = Math.max(0, relief - protection);
                protection = Math.min(protection, relief);
              }
              delta += protection + lossCushion;
              if (delta > -lossFloor) delta = -lossFloor;
            }
          }
          // 切断ペナルティ: 切断・明示退出の敗北は追加で -8 (負け逃れ防止)。
          // O-NEW185: 非のある desync も同じペナルティ (偽申告の負け逃れ防止)。
          if (score === 0 && (disconnectedSlots.has(i) || i === desyncFault)) {
            disconnectPenalty = FIGHTER_DISCONNECT_PENALTY;
            delta -= disconnectPenalty;
          }
          after = Math.max(FIGHTER_RATING_MIN, Math.min(FIGHTER_RATING_MAX, before[i] + delta));
          delta = after - before[i];
          streakAfter = score === 1 ? (streakBefore > 0 ? streakBefore + 1 : 1)
            : score === 0 ? (streakBefore < 0 ? streakBefore - 1 : -1) : streakBefore;
        }
        const peakAfter = Math.max(peakBefore, after);
        const bestStreakAfter = Math.max(bestStreakBefore, streakAfter);
        // 凍結時は勝敗数・連勝・DB を一切動かさない (O-NEW134)。
        const winInc = freeze ? 0 : (score === 1 ? 1 : 0);
        const lossInc = freeze ? 0 : (score === 0 ? 1 : 0);
        if (!freeze) {
          ratingWrites.push({ userId: e.userId, charId: e.charId, after, winInc, lossInc, peakAfter, streakAfter, bestStreakAfter });
        }
        // NEW-5: GSP カウント表示用 (本家の戦闘力は自分より下の人数に近い
        // カウント表示)。gsp = そのキャラで自分よりレートが低い人数 + 1、
        // gspTotal = そのキャラのレート保有者数。しきい値 1000
        // (schema.prisma のコメント) を超えたキャラだけクライアントが
        // カウント表示に切り替える (人口が少ない間は Elo 表示のまま)。
        // O-NEW183: GSP カウントは書き込み確定後にまとめて取る (下記)。
        let gsp = null, gspTotal = null;
        const rankBefore = fighterRankOf(before[i]);
        const rankAfter = fighterRankOf(after);
        out.push({ slot: i + 1, userId: e.userId, charId: e.charId, before: before[i], after, delta, gsp, gspTotal,
          // ランク情報 (UI 共通仕様): 現在ランク・次ランク到達値・歴代最高・連勝。
          rank: rankAfter.rank, rankBefore: rankBefore.rank, nextRankAt: rankAfter.nextRankAt,
          rankUp: rankAfter.rank !== rankBefore.rank && after > before[i],
          rankDown: rankAfter.rank !== rankBefore.rank && after < before[i],
          provisionalLeft: Math.max(0, FIGHTER_PROVISIONAL_GAMES - (winsBefore + winInc + lossesBefore + lossInc)),
          peak: peakAfter, streak: streakAfter, bestStreak: bestStreakAfter,
          // 増減の内訳 (結果画面の説明用)。expected は試合前の期待勝率。
          expected: Math.round(expected * 1000) / 1000, kFactor, decayMult,
          streakBonus, upsetBonus, protection, comebackBonus, returnBonus, lossCushion, disconnectPenalty,
          // O-ELITE-WIN: 試合前後の勝敗数 (fighterEndMatch のエリート出入り判定で
          // 勝率補正を試合前後それぞれに掛けるため)。
          winsBefore, lossesBefore,
          winsAfter: winsBefore + winInc, lossesAfter: lossesBefore + lossInc,
          // 凍結の理由 (opponent-disconnect / short-match / desync /
          // disconnect-both / coop)。凍結でなければ載せない。
          ...(freeze ? { frozen: true, frozenReason } : {}) });
      }
      // O-NEW183: 全員分を1トランザクションで upsert する (途中失敗で
      // 一部だけ反映される部分更新と、初回行作成の一意制約競合を防ぐ)。
      if (ratingWrites.length > 0) {
        await prisma.$transaction(async (tx) => {
          for (const w of ratingWrites) {
            await tx.fighterRating.upsert({
              where: { userId_charId: { userId: w.userId, charId: w.charId } },
              create: { userId: w.userId, charId: w.charId, rating: w.after, wins: w.winInc, losses: w.lossInc, peak: w.peakAfter, streak: w.streakAfter, bestStreak: w.bestStreakAfter },
              update: { rating: w.after, wins: { increment: w.winInc }, losses: { increment: w.lossInc }, peak: w.peakAfter, streak: w.streakAfter, bestStreak: w.bestStreakAfter },
            });
          }
        });
      }
      for (const o of out) {
        try {
          o.gspTotal = await prisma.fighterRating.count({ where: { charId: o.charId } });
          const below = await prisma.fighterRating.count({ where: { charId: o.charId, rating: { lt: o.after } } });
          o.gsp = below + 1;
        } catch { /* カウント失敗時は null のまま (表示は Elo) */ }
      }
      // 連戦減衰の記録は「誰かのレートが実際に動いた 1v1」だけ数える
      // (無効・凍結のみの試合で減衰が進むと正規の再戦が痩せるため)。
      if (entries.length === 2 && ratedSomeone) {
        fighterPairRecord(entries[0].userId, entries[1].userId, now);
      } else if (entries.length > 2 && ratedSomeone) {
        // O-NEW219: FFA/チーム戦も対戦相手ペアを記録し、次回の連勝
        // ボーナス減衰に使う (味方同士・同一ユーザーは除く)。
        for (let a = 0; a < entries.length; a++) {
          for (let b = a + 1; b < entries.length; b++) {
            if (entries[a].userId === entries[b].userId) continue;
            if (winningTeam >= 0 && teamOfSlot(a) === teamOfSlot(b)) continue;
            fighterPairRecord(entries[a].userId, entries[b].userId, now);
          }
        }
      }
      return out;
    } catch (e) {
      process.stderr.write("[error] fighter ratings failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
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

  // P1-1: 待機時間に応じたレート差の許容幅。±150 から始め、15秒ごとに
  // ±50 ずつ段階的に広げ、格差上限 ±600 まで (135秒で上限)。
  // 最寄り選択 (fighterQuickplayTryMatch) と組み合わせ、待機が短いうちは
  // 近い戦闘力同士を優先し、長く待つほど相手の幅を広げる。
  function fighterQuickplayAllowedDiff(entry, now) {
    const waitSec = Math.max(0, Math.floor((now - entry.joinedAt) / 1000));
    return Math.min(600, 150 + 50 * Math.floor(waitSec / 15));
  }

  // O-NEW97: タイム制の制限時間を 120/150/180 のいずれかに寄せる (不正値は 180)。
  function fighterSnapQpTimeModeTime(v) {
    if (typeof v !== "number" || !Number.isFinite(v)) return 180;
    let best = 180, bestDiff = Math.abs(v - 180);
    for (const c of [120, 150]) { const d = Math.abs(v - c); if (d < bestDiff) { best = c; bestDiff = d; } }
    return best;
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
    // N-STAGEFORM: 形式の不一致はソフトな減点 (+30)。両方ランダムか同じ形式
    // なら 0。ルール一致のゲート (初期 60) を単独では超えないため、
    // 形式違いだけで当たらなくなることはない。
    let formScore = 0;
    const fa = fighterSanitizeStageForm(a.stageForm), fb = fighterSanitizeStageForm(b.stageForm);
    if (fa !== "random" && fb !== "random" && fa !== fb) formScore = 30;
    // N-QP-FSITEM / N-QP-TEAM: FSメーター・チーム戦の希望の不一致も
    // ソフトな減点 (+20 ずつ)。形式と同じく単独ではゲートを超えないため、
    // 希望違いだけで当たらなくなることはない (長く待てば当たる)。
    // S-ITEM-NEW5: itemsOn はマッチング条件から外す。アイテム本体が未実装で
    // 試合内容に一切影響しない設定の違いで加点するのは無意味なため。
    // アイテム実装時に戻すこと。
    let optionScore = 0;
    if (!!a.fsMeterOn !== !!b.fsMeterOn) optionScore += 20;
    if (!!a.teamMode !== !!b.teamMode) optionScore += 20;
    // S-2211-02/03-B: ふっとび率・ハザードの希望の不一致もソフトな減点 (+20 ずつ)。
    if ((typeof a.launchRate === "number" ? a.launchRate : 1) !== (typeof b.launchRate === "number" ? b.launchRate : 1)) optionScore += 20;
    if ((a.hazardsOn ?? true) !== (b.hazardsOn ?? true)) optionScore += 20;
    // R-1906-NEW3/NEW4: ハンデ・ブーストの希望の不一致もソフトな減点 (+20 ずつ)。
    if (!!a.underdogBoost !== !!b.underdogBoost) optionScore += 20;
    if (JSON.stringify(a.handicaps ?? []) !== JSON.stringify(b.handicaps ?? [])) optionScore += 20;
    // O-NEW97: タイム制とストック制は別モード (本家 Quickplay: タイム制は
    // 2:00/2:30/3:00・ストックなし、ストック制は 1〜3本・3:00〜7:00)。
    // モード違いは +1000 (許容値の最大 300 を超えるため絶対に当たらない)。
    // ruleAny の側は fighterRulesCompatible が先に true を返すため影響なし。
    const modeA = a.qpMode === "time" ? "time" : "stock";
    const modeB = b.qpMode === "time" ? "time" : "stock";
    const modeScore = modeA !== modeB ? 1000 : 0;
    return stockDiff * 60 + timeDiff / 4 + staminaScore + formScore + optionScore + modeScore;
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
    // O-NEW182: 対象socketだけでなくユーザー単位の所属 (別タブの試合・
    // 観戦・待機列) も開始直前に再確認し、競合側は明示的にキューから外す。
    {
      const busyA = (sa.data && sa.data.fighterMatchId) || fighterUserHasAffiliation(entryA.userId);
      const busyB = (sb.data && sb.data.fighterMatchId) || fighterUserHasAffiliation(entryB.userId);
      if (busyA || busyB) {
        if (busyA) fighterQuickplayRemove(entryA.userId, "in-match");
        if (busyB) fighterQuickplayRemove(entryB.userId, "in-match");
        return false;
      }
    }
    fighterQuickplayQueue.delete(entryA.userId);
    fighterQuickplayQueue.delete(entryB.userId);
    // O-NEW94: クイックプレイのステージは特定ステージの希望を使わない
    // (本家は形式希望のみ)。全ステージからランダムに決める。旧形式の
    // 希望がキューに残っていても無視する。
    let stageId = FIGHTER_STAGES[Math.floor(Math.random() * FIGHTER_STAGES.length)].id;
    // N-STAGEFORM: 両者の形式希望を解決する (P1-3 と同じルール)。
    const stageForm = fighterResolveStageForm(entryA.stageForm, entryB.stageForm);
    // N-STAGEFORM-SB: 形式が小戦場ならステージ自体を小戦場にする
    // (本家は形式選択でステージが決まる。希望が小戦場の場合は優先する)。
    if (stageForm === "smallbattle") stageId = "smallbattle";
    // ルールはストックの少ない方・時間の短い方に合わせる
    // (時間なし=0 は最も長い扱い。両方なしなら 0)。
    // O-QOFF: ルールおまかせの側は相手のルールをそのまま採用する。
    // 両方おまかせなら既定の 3ストック・7分 (O-RULE: 本家の範囲に時間なしは無い)。
    // O-NEW97: タイム制の試合はストック 99 本 (エンジン上限。実質無制限。
    // エンジンに真のタイム制 (KO数勝負) がないため、制限時間内に 99 本は
    // 使い切れず、時間切れ判定は残りストック数 = 被KO数の少なさで決まる。
    // 1v1 では KO数勝負と等価。HUD はストック 5 本超で「×N」表示のため破綻しない)。
    // モード違い同士は fighterRuleScore (+1000) で当たらないため、
    // おまかせ以外が両方タイム制のときだけタイム制になる。
    const qpMode = (!entryA.ruleAny && entryA.qpMode === "time") || (!entryB.ruleAny && entryB.qpMode === "time") ? "time" : "stock";
    const stocks = qpMode === "time" ? 99 : (entryA.ruleAny ? (entryB.ruleAny ? 3 : entryB.stocks) : entryB.ruleAny ? entryA.stocks : Math.min(entryA.stocks, entryB.stocks));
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
    // N-QP-FSITEM: FSメーター・アイテムは両方が希望したときだけ ON
    // (片方だけの希望では相手に押し付けない。ルールおまかせの側は相手の希望を採用)。
    const fsMeterOn = entryA.ruleAny ? (entryB.ruleAny ? false : !!entryB.fsMeterOn) : entryB.ruleAny ? !!entryA.fsMeterOn : (!!entryA.fsMeterOn && !!entryB.fsMeterOn);
    const itemsOn = entryA.ruleAny ? (entryB.ruleAny ? false : !!entryB.itemsOn) : entryB.ruleAny ? !!entryA.itemsOn : (!!entryA.itemsOn && !!entryB.itemsOn);
    // S-2211-02/03-B: ふっとび率・ハザードの解決。ふっとび率は両者が同じ値なら
    // その値、違えば 1.0。ハザードは両方が ON のときだけ ON (片方だけの希望では
    // 相手に押し付けない)。ルールおまかせの側は相手の値を採用する。
    const launchRateA = typeof entryA.launchRate === "number" ? entryA.launchRate : 1;
    const launchRateB = typeof entryB.launchRate === "number" ? entryB.launchRate : 1;
    const launchRate = entryA.ruleAny ? (entryB.ruleAny ? 1 : launchRateB) : entryB.ruleAny ? launchRateA : (launchRateA === launchRateB ? launchRateA : 1);
    const hazardsOn = entryA.ruleAny ? (entryB.ruleAny ? true : entryB.hazardsOn !== false) : entryB.ruleAny ? entryA.hazardsOn !== false : (entryA.hazardsOn !== false && entryB.hazardsOn !== false);
    // R-1906-NEW3/NEW4: ハンデは各プレイヤー自分の開始時ダメージ、ブーストは
    // 両方が希望したときだけ ON (おまかせ側は相手の希望を採用)。
    const handicaps = [entryA, entryB].map((e) => (Array.isArray(e.handicaps) && typeof e.handicaps[0] === "number" ? Math.max(0, Math.min(300, Math.floor(e.handicaps[0]))) : 0));
    const underdogBoost = entryA.ruleAny ? (entryB.ruleAny ? false : !!entryB.underdogBoost) : entryB.ruleAny ? !!entryA.underdogBoost : (!!entryA.underdogBoost && !!entryB.underdogBoost);
    const id = fighterMakeCode();
    const nameA = (sa.data && sa.data.displayName) || "プレイヤー1";
    const nameB = (sb.data && sb.data.displayName) || "プレイヤー2";
    // P1-4: 両者エリートのときだけエリート対戦。リマッチ可否は試合終了時に
    // エリートの出入りも含めて fighterEndMatch で決め直す。
    const elite = !!entryA.elite && !!entryB.elite;
    const match = {
      id, status: "fighting", stageId, stageForm, quickplay: true, elite,
      rematchAllowed: !elite,
      // N-0706-NEW2: リマッチ時のステージ再抽選用に両者の優先ルールを残す。
      qpStageWishes: [entryA.stageWishes, entryB.stageWishes],
      qpStageForms: [entryA.stageForm, entryB.stageForm],
      // R-P1-1: 最初に選んだルール (リマッチはこの値で再戦する。
      // state.fighters[].stocks は試合中に減る「残りストック」のため使わない)。
      // O-NEW97: qpMode も残す (タイム制のリマッチは再び 99 本で作り直すため)。
      qpMode, stocks, timeLimit, staminaHp, fsMeterOn, itemsOn, launchRate, hazardsOn, handicaps, underdogBoost, pausing: false, // O-NEW84: オンライン対戦ではポーズ不可。
      // V-2417-NEW1: ポーズの状態 (クイックプレイも部屋主ルールと同じ扱い)。
      pauseCount: [0, 0], pauseTick: -1, pauseTimer: null, pauseUntilMs: 0,
      userPausedBy: null, disconnectPausedSlots: [], // O-NEW216
      // O-NEW109: 各自の操作設定を渡す。O-NEW107: クイックプレイは
      // 味方攻撃を常にオフにする (本家通り。teamAttack を渡さない)。
      state: fighterCreateMatchState({ stageId, p1Name: nameA, p2Name: nameB, p1Char: entryA.charId, p2Char: entryB.charId, stocks, timeLimit, staminaHp, fsMeterOn, itemsOn, launchRate, hazardsOn, handicaps, underdogBoost, p1Ctl: entryA.ctl, p2Ctl: entryB.ctl }),
      // 196F: 両スロットのカラー番号 [1P, 2P]。fighter:start で両者に送る。
      colors: [typeof entryA.color === "number" ? entryA.color : 0, typeof entryB.color === "number" ? entryB.color : 0],
      players: [
        // 入場時に測った RTT を初期値として入れておく (初回 D の計算に使う)。
        { userId: entryA.userId, socketId: sa.id, name: nameA, slot: 1, rttMs: typeof entryA.rttMs === "number" ? [entryA.rttMs] : [], ctl: entryA.ctl },
        { userId: entryB.userId, socketId: sb.id, name: nameB, slot: 2, rttMs: typeof entryB.rttMs === "number" ? [entryB.rttMs] : [], ctl: entryB.ctl },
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
    // N-STAGEFORM: 解決した形式を試合状態の足場へ適用する。
    fighterApplyStageForm(match.state, stageId, stageForm);
    fighterMatches.set(id, match);
    sa.data.fighterMatchId = id;
    sb.data.fighterMatchId = id;
    sa.join("fighter:" + id);
    sb.join("fighter:" + id);
    io.to(sa.id).emit("fighter:start", { matchId: id, stageId, stageForm, you: 1, opponentName: nameB, opponentId: entryB.userId, quickplay: true, qpMode, elite, colors: match.colors, fsMeterOn, itemsOn, teamAttack: false, launchRate, hazardsOn, pausing: false });
    io.to(sb.id).emit("fighter:start", { matchId: id, stageId, stageForm, you: 2, opponentName: nameA, opponentId: entryA.userId, quickplay: true, qpMode, elite, colors: match.colors, fsMeterOn, itemsOn, teamAttack: false, launchRate, hazardsOn, pausing: false });
    // 2026-11-27: カウントダウン同期のためレディアップゲートを付ける
    // (fighterSetReadyGate: クイックプレイ 10秒・ready-wait 無し)。
    fighterSetReadyGate(match);
    fighterStartLoop(match);
    fighterStartNetLoop(match);
    fighterBroadcast(match);
    // P-D2: 開始直後の状態を保存する (開始直後の再起動にも備える)。
    fighterPersistMatch(match);
    return true;
  }

  // O-COOP: クイックプレイ協力 (2v2) の開始。2件の coop エントリーから
  // 4人のチーム戦を作る。スロット 1=A本人・2=A相方・3=B本人・4=B相方。
  // チームは [0, 0, 1, 1] 固定 (本家通り。ランダム化しない)。
  // 相方は同一端末のため同じソケットを共有する (players の userId が同じ)。
  // リマッチは不可 (FFA のリマッチ経路は 2ソケット/4スロットを扱えないため)。
  function fighterStartQuickplayCoopMatch(entryA, entryB) {
    const sockets = [io.sockets.sockets.get(entryA.socketId), io.sockets.sockets.get(entryB.socketId)];
    if (sockets.some((s) => !s)) {
      for (const e of [entryA, entryB]) if (!io.sockets.sockets.get(e.socketId)) fighterQuickplayQueue.delete(e.userId);
      return false;
    }
    // どちらかが既に別の対戦に入っていたら組まない (キューから外す)。
    // O-NEW182: ユーザー単位の所属も再確認する (1v1 経路と同じ)。
    {
      const busy = [entryA, entryB].map((e, i) => (sockets[i].data && sockets[i].data.fighterMatchId) || fighterUserHasAffiliation(e.userId));
      if (busy.some(Boolean)) {
        busy.forEach((b, i) => { if (b) fighterQuickplayRemove([entryA, entryB][i].userId, "in-match"); });
        return false;
      }
    }
    fighterQuickplayQueue.delete(entryA.userId);
    fighterQuickplayQueue.delete(entryB.userId);
    // O-NEW94: クイックプレイのステージは特定ステージの希望を使わない
    // (本家は形式希望のみ)。全ステージからランダムに決める。
    let stageId = FIGHTER_STAGES[Math.floor(Math.random() * FIGHTER_STAGES.length)].id;
    const stageForm = fighterResolveStageForms([entryA.stageForm, entryB.stageForm]); // O-NEW193
    if (stageForm === "smallbattle") stageId = "smallbattle";
    const fixed = [entryA, entryB].filter((e) => !e.ruleAny);
    // O-NEW97: タイム制はストック 99 本 (1v1 版と同じ理由)。
    const qpMode = fixed.length > 0 && fixed.every((e) => e.qpMode === "time") ? "time" : "stock";
    const stocks = qpMode === "time" ? 99 : (fixed.length > 0 ? Math.min(...fixed.map((e) => e.stocks)) : 3);
    const nonZeroTimes = fixed.map((e) => e.timeLimit).filter((t) => t > 0);
    const timeLimit = fixed.length === 0 ? 420 : nonZeroTimes.length > 0 ? Math.min(...nonZeroTimes) : 0;
    const hpVals = [entryA, entryB].map((e) => e.staminaHp || 0).filter((h) => h > 0);
    const staminaHp = hpVals.length > 0 ? Math.min(...hpVals) : 0;
    const fixedOpts = [entryA, entryB].filter((e) => !e.ruleAny);
    const fsMeterOn = fixedOpts.length > 0 ? fixedOpts.every((e) => !!e.fsMeterOn) : false;
    const itemsOn = fixedOpts.length > 0 ? fixedOpts.every((e) => !!e.itemsOn) : false;
    // S-2211-02/03-B: ふっとび率・ハザードの解決 (協力 2v2)。ふっとび率は
    // 両者が同じ値ならその値、違えば 1.0。ハザードは両方が ON のときだけ ON。
    const coopLaunchRates = fixedOpts.map((e) => (typeof e.launchRate === "number" ? e.launchRate : 1));
    const launchRate = fixedOpts.length > 0 && coopLaunchRates.every((v) => v === coopLaunchRates[0]) ? coopLaunchRates[0] : 1;
    const hazardsOn = fixedOpts.length > 0 ? fixedOpts.every((e) => e.hazardsOn !== false) : true;
    // R-1906-NEW3/NEW4: ハンデは各プレイヤー自分の開始時ダメージ (相方は本人と同じ)。
    const coopHandicaps = [entryA, entryB].map((e) => (Array.isArray(e.handicaps) && typeof e.handicaps[0] === "number" ? Math.max(0, Math.min(300, Math.floor(e.handicaps[0]))) : 0));
    const handicaps = [coopHandicaps[0], coopHandicaps[0], coopHandicaps[1], coopHandicaps[1]];
    const underdogBoost = fixedOpts.length > 0 ? fixedOpts.every((e) => !!e.underdogBoost) : false;
    const teamMode = true;
    const teams = [0, 0, 1, 1];
    const id = fighterMakeCode();
    const names = sockets.map((s, i) => (s.data && s.data.displayName) || `プレイヤー${i + 1}`);
    // N-2811-NEW8: Co-op の試合はエリート扱いにしない (本家「Quickplay」
    // Co-op 節: "Elite Smash is not used for Co-op")。両者エリートでも
    // elite は false (結果画面のエリート表示・リマッチ不可が付かない)。
    const elite = false;
    // 4スロット: 1=A本人・2=A相方・3=B本人・4=B相方。相方は同じソケット。
    const slotEntries = [entryA, entryA, entryB, entryB];
    const slotCharIds = [entryA.charId, entryA.coopCharId, entryB.charId, entryB.coopCharId];
    const match = {
      id, status: "fighting", stageId, stageForm, quickplay: true, elite,
      maxPlayers: 4, coop: true, qpMode,
      rematchAllowed: false,
      stocks, timeLimit, staminaHp, fsMeterOn, itemsOn, teamMode, launchRate, hazardsOn, handicaps, underdogBoost, teams, pausing: false, // O-NEW84: オンライン対戦ではポーズ不可 (従来は pausing 未設定でポーズ可だった)。
      // O-NEW109: 相方スロットは本人の ctl。O-NEW107: QP は味方攻撃オフ固定。
      state: fighterCreateMatchState({ stageId, players: slotCharIds.map((charId, i) => ({ name: names[i < 2 ? 0 : 1], charId, team: teams[i], ...(slotEntries[i].ctl || {}) })), stocks, timeLimit, staminaHp, fsMeterOn, itemsOn, teamMode, launchRate, hazardsOn, handicaps, underdogBoost }),
      colors: [entryA.color || 0, entryA.color || 0, entryB.color || 0, entryB.color || 0],
      players: slotEntries.map((e, i) => ({ userId: e.userId, socketId: sockets[i < 2 ? 0 : 1].id, name: names[i < 2 ? 0 : 1], slot: i + 1, rttMs: typeof e.rttMs === "number" ? [e.rttMs] : [], ctl: e.ctl })),
      inputs: slotEntries.map(() => ({ ...FIGHTER_EMPTY_INPUT })),
      seqs: slotEntries.map(() => 0),
      createdAt: Date.now(), lastActive: Date.now(),
      interval: null, tickCount: 0, lastTickAt: 0,
      disconnectTimers: slotEntries.map(() => null),
      accMs: 0, simTick: 0, delayFrames: FIGHTER_DELAY_MIN,
      inputQueue: slotEntries.map(() => []), lastApplied: slotEntries.map(() => ({ ...FIGHTER_EMPTY_INPUT })),
      dropCount: slotEntries.map(() => 0), dropAt: slotEntries.map(() => []), hasTickedInput: slotEntries.map(() => false),
      lastDelayChangeAt: 0, netInterval: null,
      fightStartedAt: Date.now(), disconnectStartedAt: slotEntries.map(() => 0), tickHistory: [],
    };
    fighterApplyStageForm(match.state, stageId, stageForm);
    fighterMatches.set(id, match);
    for (let i = 0; i < 2; i++) {
      sockets[i].data.fighterMatchId = id;
      sockets[i].join("fighter:" + id);
    }
    // 両ソケットへ fighter:start を送る (coop: true、coopSlot は本人の相方スロット)。
    // 対戦相手一覧には相方も含める (クライアントは coopSlot で相方を識別する)。
    for (let i = 0; i < 2; i++) {
      const you = i === 0 ? 1 : 3;
      const opponents = [];
      for (let j = 0; j < 4; j++) {
        if (j + 1 === you) continue; // 自分は対戦相手一覧に入れない (FFA と同じ)。
        const slotEntry = slotEntries[j];
        opponents.push({ name: names[j < 2 ? 0 : 1], userId: slotEntry.userId, slot: j + 1 });
      }
      io.to(sockets[i].id).emit("fighter:start", { matchId: id, stageId, stageForm, you, opponentName: opponents[0] ? opponents[0].name : "対戦相手", opponentId: opponents[0] ? opponents[0].userId : null, opponents, playerCount: 4, quickplay: true, qpMode, elite, colors: match.colors, fsMeterOn, itemsOn, teamMode, teamAttack: false, launchRate, hazardsOn, teams, coop: true, coopSlot: i === 0 ? 2 : 4, pausing: false });
    }
    // 2026-11-27: カウントダウン同期のためレディアップゲートを付ける
    // (fighterSetReadyGate: クイックプレイ 10秒・ready-wait 無し)。
    fighterSetReadyGate(match);
    fighterStartLoop(match);
    fighterStartNetLoop(match);
    fighterBroadcast(match);
    fighterPersistMatch(match);
    return true;
  }

  // N-FFA-ONLINE: クイックプレイ乱闘 (3〜8人) の開始。2 人版
  // (fighterStartQuickplayMatch) は触らず、別関数で一般化する。
  // ルールはストックの少ない方・時間の短い方に合わせる (2 人版と同じ考え方)。
  // リマッチは不可 (fighterEndMatch が rematchAllowed=false にする)。
  function fighterStartQuickplayFfaMatch(entries) {
    const sockets = entries.map((e) => io.sockets.sockets.get(e.socketId));
    for (let i = 0; i < entries.length; i++) {
      if (!sockets[i]) fighterQuickplayQueue.delete(entries[i].userId);
    }
    if (sockets.some((s) => !s)) return false;
    // どちらかが既に別の対戦に入っていたら組まない (キューから外す)。
    // O-NEW182: ユーザー単位の所属も再確認する (1v1 経路と同じ)。
    {
      const busy = entries.map((e, i) => (sockets[i].data && sockets[i].data.fighterMatchId) || fighterUserHasAffiliation(e.userId));
      if (busy.some(Boolean)) {
        busy.forEach((b, i) => { if (b) fighterQuickplayRemove(entries[i].userId, "in-match"); });
        return false;
      }
    }
    for (const e of entries) fighterQuickplayQueue.delete(e.userId);
    // O-NEW94: クイックプレイのステージは特定ステージの希望を使わない
    // (本家は形式希望のみ)。全ステージからランダムに決める。
    let stageId = FIGHTER_STAGES[Math.floor(Math.random() * FIGHTER_STAGES.length)].id;
    // O-NEW193: 形式は希望者全員から等確率で選ぶ (畳み込みの偏りを解消)。
    const stageForm = fighterResolveStageForms(entries.map((e) => e.stageForm));
    // N-STAGEFORM-SB: 形式が小戦場ならステージ自体を小戦場にする。
    if (stageForm === "smallbattle") stageId = "smallbattle";
    // ルール: おまかせ以外の中でストックの少ない方・時間の短い方に合わせる
    // (時間なし=0 は最も長い扱い。両方なしなら 0。全部おまかせなら既定)。
    const fixed = entries.filter((e) => !e.ruleAny);
    // O-NEW97: タイム制はストック 99 本 (1v1 版と同じ理由)。
    const qpMode = fixed.length > 0 && fixed.every((e) => e.qpMode === "time") ? "time" : "stock";
    const stocks = qpMode === "time" ? 99 : (fixed.length > 0 ? Math.min(...fixed.map((e) => e.stocks)) : 3);
    const nonZeroTimes = fixed.map((e) => e.timeLimit).filter((t) => t > 0);
    const timeLimit = fixed.length === 0 ? 420 : nonZeroTimes.length > 0 ? Math.min(...nonZeroTimes) : 0;
    // O-HP: 体力制の折衷。体力制希望があれば HP の小さい方、なければ % 制。
    const hpVals = entries.map((e) => e.staminaHp || 0).filter((h) => h > 0);
    const staminaHp = hpVals.length > 0 ? Math.min(...hpVals) : 0;
    // N-QP-FSITEM / N-QP-TEAM: FSメーター・アイテムはおまかせ以外全員が希望した
    // ときだけ ON (ルールおまかせは希望なし扱い)。チーム戦は 4 人全員が希望した
    // ときだけ ON (グループ分けで希望の違う相手とは組まないため、ここでは全員一致になる)。
    const fixedOpts = entries.filter((e) => !e.ruleAny);
    const fsMeterOn = fixedOpts.length > 0 ? fixedOpts.every((e) => !!e.fsMeterOn) : false;
    const itemsOn = fixedOpts.length > 0 ? fixedOpts.every((e) => !!e.itemsOn) : false;
    // S-2211-02/03-B: ふっとび率・ハザードの解決 (乱闘 3〜8人)。ふっとび率は
    // 全員が同じ値ならその値、1人でも違えば 1.0。ハザードは全員が ON のときだけ ON。
    const ffaLaunchRates = fixedOpts.map((e) => (typeof e.launchRate === "number" ? e.launchRate : 1));
    const launchRate = fixedOpts.length > 0 && ffaLaunchRates.every((v) => v === ffaLaunchRates[0]) ? ffaLaunchRates[0] : 1;
    const hazardsOn = fixedOpts.length > 0 ? fixedOpts.every((e) => e.hazardsOn !== false) : true;
    // R-1906-NEW3/NEW4: ハンデは各プレイヤー自分の開始時ダメージ、ブーストは
    // おまかせ以外全員が希望したときだけ ON。
    const handicaps = entries.map((e) => (Array.isArray(e.handicaps) && typeof e.handicaps[0] === "number" ? Math.max(0, Math.min(300, Math.floor(e.handicaps[0]))) : 0));
    const underdogBoost = fixedOpts.length > 0 ? fixedOpts.every((e) => !!e.underdogBoost) : false;
    const teamMode = entries.length === 4 && entries.every((e) => !!e.teamMode);
    // N-TEAM-ATK: チーム割り振りをランダム化する (本家通り。2v2 は [0,0,1,1] をシャッフル)。
    // クイックプレイのキュー項目にチーム希望はないため、希望との競合はない。
    // コード対戦 (アリーナ) は作成者・参加者がチームを選ぶため、そちらはランダム化しない。
    const teams = (() => {
      if (!teamMode) return entries.map(() => -1);
      const arr = [0, 0, 1, 1];
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return entries.map((_, i) => arr[i]);
    })();
    const id = fighterMakeCode();
    const names = sockets.map((s, i) => (s.data && s.data.displayName) || `プレイヤー${i + 1}`);
    // P1-4: 全員エリートのときだけエリート対戦。
    const elite = entries.every((e) => !!e.elite);
    const match = {
      id, status: "fighting", stageId, stageForm, quickplay: true, elite,
      maxPlayers: entries.length, qpMode,
      rematchAllowed: !elite,
      // N-0706-NEW2: リマッチ時のステージ再抽選用に全員の優先ルールを残す。
      qpStageWishes: entries.map((e) => e.stageWishes),
      qpStageForms: entries.map((e) => e.stageForm),
      stocks, timeLimit, staminaHp, fsMeterOn, itemsOn, teamMode, launchRate, hazardsOn, handicaps, underdogBoost, teams, pausing: false, // O-NEW84: オンライン対戦ではポーズ不可 (従来は pausing 未設定でポーズ可だった)。
      // O-NEW109: 各自の ctl。O-NEW107: QP は味方攻撃オフ固定。
      state: fighterCreateMatchState({ stageId, players: entries.map((e, i) => ({ name: names[i], charId: e.charId, team: teams[i], ...(e.ctl || {}) })), stocks, timeLimit, staminaHp, fsMeterOn, itemsOn, teamMode, launchRate, hazardsOn, handicaps, underdogBoost }),
      colors: entries.map((e) => (typeof e.color === "number" ? e.color : 0)),
      players: entries.map((e, i) => ({ userId: e.userId, socketId: sockets[i].id, name: names[i], slot: i + 1, rttMs: typeof e.rttMs === "number" ? [e.rttMs] : [], ctl: e.ctl })),
      inputs: entries.map(() => ({ ...FIGHTER_EMPTY_INPUT })),
      seqs: entries.map(() => 0),
      createdAt: Date.now(), lastActive: Date.now(),
      interval: null, tickCount: 0, lastTickAt: 0,
      disconnectTimers: entries.map(() => null),
      accMs: 0, simTick: 0, delayFrames: FIGHTER_DELAY_MIN,
      inputQueue: entries.map(() => []), lastApplied: entries.map(() => ({ ...FIGHTER_EMPTY_INPUT })),
      dropCount: entries.map(() => 0), dropAt: entries.map(() => []), hasTickedInput: entries.map(() => false),
      lastDelayChangeAt: 0, netInterval: null,
      fightStartedAt: Date.now(), disconnectStartedAt: entries.map(() => 0), tickHistory: [],
    };
    // N-STAGEFORM: 解決した形式を試合状態の足場へ適用する。
    fighterApplyStageForm(match.state, stageId, stageForm);
    fighterMatches.set(id, match);
    for (let i = 0; i < sockets.length; i++) {
      sockets[i].data.fighterMatchId = id;
      sockets[i].join("fighter:" + id);
    }
    for (let i = 0; i < sockets.length; i++) {
      const opponents = [];
      for (let j = 0; j < entries.length; j++) {
        if (j === i) continue;
        opponents.push({ name: names[j], userId: entries[j].userId, slot: j + 1 });
      }
      io.to(sockets[i].id).emit("fighter:start", { matchId: id, stageId, stageForm, you: i + 1, opponentName: opponents[0] ? opponents[0].name : "対戦相手", opponentId: opponents[0] ? opponents[0].userId : null, opponents, playerCount: entries.length, quickplay: true, qpMode, elite, colors: match.colors, fsMeterOn, itemsOn, teamMode, teamAttack: false, launchRate, hazardsOn, teams, pausing: false });
    }
    // 2026-11-27: カウントダウン同期のためレディアップゲートを付ける
    // (fighterSetReadyGate: クイックプレイ 10秒・ready-wait 無し)。
    fighterSetReadyGate(match);
    fighterStartLoop(match);
    fighterStartNetLoop(match);
    fighterBroadcast(match);
    // P-D2: 開始直後の状態を保存する (開始直後の再起動にも備える)。
    fighterPersistMatch(match);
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

  // O-NEW127: 「a から見て b と今の条件で組めるか」の述語 (待機表示の
  // 組める相手数用)。fighterQuickplayTryMatch の各パスの条件を写したもの:
  //  1v1 (playerCount 2・coop無し): b も同条件、ブロックでない、elite
  //    (不一致なら elite 側が60秒以上待機)、レート差、ルール適合。
  //    地域は tryMatch の2巡目で外れるため数える側では入れない
  //    (待てば組める相手を数える)。
  //  coop: b も coop、ブロックでない、地域適合 (coop パスは必須)、
  //    レート合算差、ルール適合 (elite 不問)。
  //  FFA (playerCount 3〜8): b が同人数・coop無し・チーム希望一致、
  //    ブロックでない、地域適合 (FFA パスは必須)、elite、レート差、ルール適合。
  // tryMatch 本体の条件を変えたらここも合わせること。
  function fighterQpCompatible(a, b, now) {
    if (!a || !b || a.userId === b.userId) return false;
    if (fighterIsBlockedPair(a, b)) return false;
    const eliteOk = !!a.elite === !!b.elite
      || now - (a.elite ? a : b).joinedAt >= FIGHTER_ELITE_FALLBACK_WAIT_MS;
    const ratingOk = Math.abs(a.rating - b.rating)
      <= Math.min(fighterQuickplayAllowedDiff(a, now), fighterQuickplayAllowedDiff(b, now));
    if (a.coopCharId) {
      if (!b.coopCharId) return false;
      if (!fighterRegionsCompatible(a, b)) return false;
      const gspA = (a.rating || 1500) + (a.coopRating || 1500);
      const gspB = (b.rating || 1500) + (b.coopRating || 1500);
      if (Math.abs(gspA - gspB) > Math.min(fighterQuickplayAllowedDiff(a, now), fighterQuickplayAllowedDiff(b, now))) return false;
      return fighterRulesCompatible(a, b, now);
    }
    if (b.coopCharId) return false;
    const pcA = a.playerCount || 2;
    const pcB = b.playerCount || 2;
    if (pcA === 2) {
      if (pcB !== 2) return false;
      return eliteOk && ratingOk && fighterRulesCompatible(a, b, now);
    }
    // FFA
    if (pcB !== pcA) return false;
    if (!!a.teamMode !== !!b.teamMode) return false;
    if (!fighterRegionsCompatible(a, b)) return false;
    return eliteOk && ratingOk && fighterRulesCompatible(a, b, now);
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
      // 最寄り選択: 条件を満たす候補の中で戦闘力差が一番小さい相手と組む
      // (同差なら長く待っている方)。古い順の a から処理するため、長く
      // 待った人ほど優先して近い相手を確保できる。
      for (let pass = 0; pass < 2; pass++) {
        let best = null;
        let bestDiff = Infinity;
        for (let j = i + 1; j < entries.length; j++) {
          const b = entries[j];
          if (!fighterQuickplayQueue.has(b.userId)) continue;
          if (a.userId === b.userId) continue;
          // N-FFA-ONLINE: 1v1 の組み合わせは playerCount 2 の entry 同士だけ
          // (3/4 人希望は下の FFA パスで組む)。
          if ((a.playerCount || 2) !== 2 || (b.playerCount || 2) !== 2) continue;
          // coop エントリーは下の coop パスで組む (playerCount 4 のはずだが防御)。
          if (a.coopCharId || b.coopCharId) continue;
          if (fighterIsBlockedPair(a, b)) continue;
          if (pass === 0 && !fighterRegionsCompatible(a, b)) continue;
          if (!!a.elite !== !!b.elite) {
            const eliteEntry = a.elite ? a : b;
            if (now - eliteEntry.joinedAt < FIGHTER_ELITE_FALLBACK_WAIT_MS) continue;
          }
          const allowed = Math.min(fighterQuickplayAllowedDiff(a, now), fighterQuickplayAllowedDiff(b, now));
          const diff = Math.abs(a.rating - b.rating);
          if (diff > allowed) continue;
          // O-RULEMATCH: ルール (ストック・制限時間・体力制) が近い相手を優先する。
          // 待機時間で緩和するため、長く待てばルールの違う相手とも当たる。
          if (!fighterRulesCompatible(a, b, now)) continue;
          if (diff < bestDiff) { best = b; bestDiff = diff; }
        }
        if (best && fighterStartQuickplayMatch(a, best)) break;
      }
    }
    // O-COOP: 協力プレイ (2v2) の組み合わせ。coop エントリー同士をペアにし、
    // 2件で 1つの 4人チーム戦を作る。GSP は2人分 (自分のキャラ＋協力キャラ) を
    // 合算して比較する (本家は GSP 合算マッチ)。ペアが揃わない coop エントリーは
    // キューに残す (ソロとは混ぜない。FFA パスでも組まない)。
    {
      const coopEntries = entries.filter((e) => e.coopCharId && fighterQuickplayQueue.has(e.userId));
      for (let i = 0; i < coopEntries.length; i++) {
        const ca = coopEntries[i];
        if (!fighterQuickplayQueue.has(ca.userId)) continue;
        // 最寄り選択: GSP 合算の差が一番小さい相手と組む (1v1 と同じ)。
        let bestCoop = null;
        let bestCoopDiff = Infinity;
        for (let j = i + 1; j < coopEntries.length; j++) {
          const cb = coopEntries[j];
          if (!fighterQuickplayQueue.has(cb.userId)) continue;
          if (ca.userId === cb.userId) continue;
          if (fighterIsBlockedPair(ca, cb)) continue;
          if (!fighterRegionsCompatible(ca, cb)) continue;
          // N-2811-NEW8: Co-op ではエリート判定を使わない (本家「Quickplay」
          // Co-op 節: "Elite Smash is not used for Co-op")。ソロ 1v1・
          // FFA パスのエリート一致チェックはそのまま残す。エリートの
          // 有無が違うペア同士も即座に組む (60秒のフォールバック待機なし)。
          const allowedCoop = Math.min(fighterQuickplayAllowedDiff(ca, now), fighterQuickplayAllowedDiff(cb, now));
          const gspA = (ca.rating || 1500) + (ca.coopRating || 1500);
          const gspB = (cb.rating || 1500) + (cb.coopRating || 1500);
          const diff = Math.abs(gspA - gspB);
          if (diff > allowedCoop) continue;
          if (!fighterRulesCompatible(ca, cb, now)) continue;
          if (diff < bestCoopDiff) { bestCoop = cb; bestCoopDiff = diff; }
        }
        if (bestCoop) fighterStartQuickplayCoopMatch(ca, bestCoop);
      }
    }
    // N-FFA-ONLINE: 3〜8人乱闘の組み合わせ (playerCount 3〜8 の entry 同士)。
    // 先頭から貪欲にグループを作る。グループ内は全ペアがブロック・地域・
    // エリート・レート・ルール適合のときだけ組む。人数が揃ったら開始する。
    // (coop エントリーは上の coop パスで組むため、ここでは除外する。)
    for (const target of [3, 4, 5, 6, 7, 8]) {
      const ffa = entries.filter((e) => !e.coopCharId && (e.playerCount || 2) === target && fighterQuickplayQueue.has(e.userId));
      if (ffa.length < target) continue;
      const group = [ffa[0]];
      // 最寄り選択: 種 (最古参) の戦闘力に近い候補から順に加える。
      const ffaByNear = ffa.slice(1).sort((x, y) => Math.abs(x.rating - ffa[0].rating) - Math.abs(y.rating - ffa[0].rating));
      for (let k = 0; k < ffaByNear.length && group.length < target; k++) {
        const cand = ffaByNear[k];
        if (group.some((g) => fighterIsBlockedPair(g, cand))) continue;
        if (group.some((g) => !fighterRegionsCompatible(g, cand))) continue;
        if (group.some((g) => !!g.elite !== !!cand.elite && now - (g.elite ? g : cand).joinedAt < FIGHTER_ELITE_FALLBACK_WAIT_MS)) continue;
        if (group.some((g) => Math.abs(g.rating - cand.rating) > Math.min(fighterQuickplayAllowedDiff(g, now), fighterQuickplayAllowedDiff(cand, now)))) continue;
        if (group.some((g) => !fighterRulesCompatible(g, cand, now))) continue;
        // N-QP-TEAM: チーム戦の希望が違う相手とは組まない (チーム希望者同士・
        // 非チーム希望者同士で分ける。ruleScore の減点だけでは待機中に混ざるため)。
        if (group.some((g) => !!g.teamMode !== !!cand.teamMode)) continue;
        group.push(cand);
      }
      if (group.length === target) fighterStartQuickplayFfaMatch(group);
    }
  }

  // P1-1: 5秒ごとのキュー掃除・マッチング・状態通知。
  function fighterQuickplaySweep() {
    const now = Date.now();
    for (const entry of [...fighterQuickplayQueue.values()]) {
      const s = io.sockets.sockets.get(entry.socketId);
      // O-NEW182: 別所属へ移った待機者も掃除で外す (開始直前確認の前倒し)。
      if (!s || (s.data && s.data.fighterMatchId) || fighterUserHasAffiliation(entry.userId)) { fighterQuickplayRemove(entry.userId, "in-match"); continue; }
      // 待機中の RTT 再計測 (10秒ごと)。300ms超なら外す。
      if (!entry.lastPingAt || now - entry.lastPingAt >= FIGHTER_QP_PING_MS) {
        fighterQuickplayPingEntry(entry);
        if (!fighterQuickplayQueue.has(entry.userId)) continue;
      }
      // 待機中の表示 (待機 N秒・推定レート差 ±M)。P1-4: エリートかどうかも載せる。
      // 196O: 待機中の人数も載せる (自分を含む。1人なら相手がいないことが分かる)。
      // O-NEW127: 今の条件で組める相手数 (自分を除く) も載せる。計算は
      // キュー人数の2乗になるため、200人超では省略して null を送る。
      const waitSec = Math.max(0, Math.floor((now - entry.joinedAt) / 1000));
      const matchableCount = fighterQuickplayQueue.size > 200
        ? null
        : [...fighterQuickplayQueue.values()].filter((other) => fighterQpCompatible(entry, other, now)).length;
      s.emit("fighter:quickplay-status", { waitSec, allowedDiff: fighterQuickplayAllowedDiff(entry, now), elite: !!entry.elite, queueSize: fighterQuickplayQueue.size, matchableCount });
    }
    fighterQuickplayTryMatch();
  }

  // N-DESYNC: スナップショットの簡易チェックサム (状態ハッシュ)。
  // クライアント (fighterNet.ts) の fighterStateChecksum と同一の式を使うこと。
  // 対象は tick + 各ファイターの x/y (整数化)・蓄積% (0.1刻み)・残ストック・
  // 復帰中フラグ。JSON 往復でも変わらない値だけを使う (float の誤差を避けるため丸める)。
  function fighterStateChecksum(state, tick) {
    let h = (tick | 0) >>> 0;
    const fs = (state && state.fighters) || [];
    for (let i = 0; i < fs.length; i++) {
      const f = fs[i] || {};
      h = (Math.imul(h, 31) + (Math.round(f.x) | 0)) >>> 0;
      h = (Math.imul(h, 31) + (Math.round(f.y) | 0)) >>> 0;
      h = (Math.imul(h, 31) + Math.round((f.damage || 0) * 10)) >>> 0;
      h = (Math.imul(h, 31) + ((f.stocks || 0) | 0)) >>> 0;
      h = (Math.imul(h, 31) + ((f.respawn || 0) > 0 ? 1 : 0)) >>> 0;
    }
    return h >>> 0;
  }

  // N-DESYNC: デシンク検出 (第2段階: 検出したらまず再同期を試みる。
  // N-DESYNC-RESYNC: ホスト (サーバー権威) の最新スナップショットを送り直し、
  // クライアントは状態を置き換えて続ける。30 秒以内に 3 回失敗したら
  // ノーコンテスト (winner 0, reason "desync") で終える。
  // サーバー権威のため真の状態分岐は起きにくいが、クライアントが古いスナップ
  // ショットを適用し続けたり、適用した状態がサーバーの送信と食い違ったり
  // した場合は試合を続けられない。クライアントは fighter:input に直近で
  // 適用したスナップショットの tick + チェックサム (ackTick/ackHash) を載せる。
  // - ハッシュ不一致 (同じティックで値が違う): 再同期を試みる (確定的な食い違い)。
  // - 陳腐化 (ackTick が 5 秒 = 600 ティック以上古い): 3 回連続 (約 3 秒) で再同期を試みる。
  // 旧クライアント (ack 無し)・切断中のスロットは対象外。再同期を 3 回失敗したら
  // 両者に fighter:desync を送り、ノーコンテストで終える。
  const FIGHTER_DESYNC_STALE_TICKS = 600; // 5 秒 (120Hz)
  const FIGHTER_DESYNC_STALE_CHECKS = 3;
  function fighterCheckDesync(match) {
    if (!match || match.status !== "fighting" || (match.state && match.state.over)) return;
    if (!match.stateHashByTick || match.stateHashByTick.size === 0) return;
    if (!match.desyncAck) return;
    let oldest = Infinity;
    for (const t of match.stateHashByTick.keys()) if (t < oldest) oldest = t;
    if (!match.desyncStaleCount) match.desyncStaleCount = Array.from({ length: match.players.length }, () => 0);
    // N-FFA-ONLINE: 全スロットを対象にする (1v1 では従来通り 2 スロット)。
    for (let slot = 0; slot < match.players.length; slot++) {
      const pl = match.players[slot];
      if (!pl || !pl.socketId) { match.desyncStaleCount[slot] = 0; continue; }
      const ack = match.desyncAck[slot];
      if (!ack || typeof ack.tick !== "number") continue;
      // ハッシュ不一致: バッファにあるティックで値が違う = 確定的な食い違い。
      if (match.stateHashByTick.has(ack.tick)) {
        if (match.stateHashByTick.get(ack.tick) !== ack.hash) {
          // N-DESYNC-RESYNC: 即終了せず、まず再同期を試みる。
          fighterRequestResync(match, slot, "mismatch");
          return;
        }
        match.desyncStaleCount[slot] = 0;
        continue;
      }
      // バッファに無いティック: 古すぎる (陳腐化) か、未来すぎる (不正・遅延)。
      // 未来のティックは入力側の P0-E と同じく無視する。古いものだけ数える。
      if (ack.tick < oldest) {
        match.desyncStaleCount[slot] += 1;
        if (match.desyncStaleCount[slot] >= FIGHTER_DESYNC_STALE_CHECKS) {
          fighterRequestResync(match, slot, "stale");
          return;
        }
      } else {
        match.desyncStaleCount[slot] = 0;
      }
    }
  }
  // N-DESYNC-RESYNC: デシンク検出時の再同期 (第2段階)。
  // 該当ソケットへサーバー権威の最新スナップショットを送り、クライアントは
  // その状態で置き換えて試合を続ける (fighterNet.ts の onResync が受ける)。
  // 再同期は 1 スロットあたり 2 秒に 1 回まで (連打で帯域を食わないように)。
  // 30 秒以内に 3 回失敗したら fighterDeclareDesync でノーコンテストにする。
  // 限界: クライアントのローカル入力予測は置き換えないため、再同期直後の
  // 1〜2 フレームは入力がずれる場合がある。3 回失敗時の終了は即時。
  const FIGHTER_RESYNC_COOLDOWN_MS = 2000;
  const FIGHTER_RESYNC_WINDOW_MS = 30000;
  const FIGHTER_RESYNC_MAX_IN_WINDOW = 3;
  function fighterRequestResync(match, slot, detail) {
    if (!match || match.status !== "fighting") return;
    const now = Date.now();
    if (!match.resyncLog) match.resyncLog = {};
    if (!match.resyncAt) match.resyncAt = {};
    // クールダウン中は数えない (同じ食い違いでの連打を防ぐ)。
    if (match.resyncAt[slot] && now - match.resyncAt[slot] < FIGHTER_RESYNC_COOLDOWN_MS) return;
    const log = (match.resyncLog[slot] || []).filter((t) => now - t < FIGHTER_RESYNC_WINDOW_MS);
    log.push(now);
    match.resyncLog[slot] = log;
    match.resyncAt[slot] = now;
    if (log.length >= FIGHTER_RESYNC_MAX_IN_WINDOW) {
      fighterDeclareDesync(match, slot, detail + "-resync-failed");
      return;
    }
    // 陳腐化カウンタをリセットする (再同期後は食い違いを数え直す)。
    if (match.desyncStaleCount) match.desyncStaleCount[slot] = 0;
    const pl = match.players[slot];
    if (pl && pl.socketId) {
      try {
        const resyncSocket = io.sockets.sockets.get(pl.socketId);
        const resyncPayload = fighterStatePayload(match, resyncSocket, null, null);
        io.to(pl.socketId).emit("fighter:resync", { matchId: match.id, slot: slot + 1, detail, state: resyncPayload.state, ...(resyncPayload.sparse ? { sparse: 1 } : {}), tick: match.simTick || 0, at: now });
      } catch { /* 送信失敗は無視する (次の検出で再試行する) */ }
    }
    // 全員へ最新のスナップショットも送る (他スロットの表示も合わせる)。
    fighterBroadcast(match);
  }
  // O-NEW185: 偽 desync ack 対策。ackHash はクライアント申告のため、
  // 意図的に誤ったハッシュを送り続ければ再同期失敗を自作してノーコンテスト
  // (戦闘力凍結) にできていた。次のいずれかなら申告側の非として敗北扱い
  // にする (相手は凍結・戦闘力は上がらない):
  //  (a) ハッシュ不一致で、他のスロットの ack が正常 (サーバー状態は
  //      健全で、食い違っているのは申告側だけと裏付けられる)。
  //  (b) 同一ユーザーの desync 終了が1時間以内に2回目 (陳腐化含む。
  //      1回目は従来通りノーコンテストで、正常な一時的 desync は壊さない)。
  const fighterDesyncHistory = new Map(); // userId -> number[] (desync 終了時刻)
  function fighterDeclareDesync(match, slot, detail) {
    if (!match || match.status === "over") return;
    const now = Date.now();
    const faultPlayer = match.players[slot];
    const faultUserId = faultPlayer ? faultPlayer.userId : null;
    // 他スロットの ack 健全性 (直近15秒・バッファと一致 or 陳腐化していない)。
    let opponentHealthy = false;
    if (Array.isArray(match.desyncAck) && match.stateHashByTick) {
      let oldest = Infinity;
      for (const t of match.stateHashByTick.keys()) if (t < oldest) oldest = t;
      for (let s2 = 0; s2 < match.players.length; s2++) {
        if (s2 === slot) continue;
        const ack = match.desyncAck[s2];
        if (!ack || typeof ack.tick !== "number" || !ack.at || now - ack.at > 15000) continue;
        if (match.stateHashByTick.has(ack.tick)) {
          if (match.stateHashByTick.get(ack.tick) === ack.hash) opponentHealthy = true;
        } else if (ack.tick >= oldest) opponentHealthy = true;
      }
    }
    let repeat = false;
    if (faultUserId) {
      const hist = (fighterDesyncHistory.get(faultUserId) || []).filter((t) => now - t < 60 * 60 * 1000);
      repeat = hist.length >= 1;
      hist.push(now);
      fighterDesyncHistory.set(faultUserId, hist);
      if (fighterDesyncHistory.size > 2000) {
        for (const [uid, arr] of [...fighterDesyncHistory.entries()]) {
          if (!arr.length || now - arr[arr.length - 1] >= 60 * 60 * 1000) fighterDesyncHistory.delete(uid);
        }
      }
    }
    const isMismatch = typeof detail === "string" && detail.startsWith("mismatch");
    const fault = !match.coop && ((isMismatch && opponentHealthy) || repeat);
    try {
      io.to("fighter:" + match.id).emit("fighter:desync", { matchId: match.id, slot: slot + 1, detail, fault });
    } catch { /* 送信失敗は無視する (終了自体は続ける) */ }
    if (!fault) { fighterEndMatch(match, 0, "desync"); return; }
    match.desyncFaultSlot = slot;
    // 勝者は申告側以外。1v1 は相手、FFA は申告側を除く最上位
    // (ストック多→蓄積%少。チーム戦は勝者なしで申告側だけ下げる)。
    let winner = 0;
    if (!match.teamMode && match.state && Array.isArray(match.state.fighters)) {
      const ranked = match.state.fighters.map((f, i) => i)
        .filter((i) => i !== slot && match.state.fighters[i] && match.players[i])
        .sort((a, b) => {
          const fa = match.state.fighters[a], fb = match.state.fighters[b];
          if ((fb.stocks || 0) !== (fa.stocks || 0)) return (fb.stocks || 0) - (fa.stocks || 0);
          return (fa.damage || 0) - (fb.damage || 0);
        });
      if (ranked.length > 0) winner = ranked[0] + 1;
    }
    fighterEndMatch(match, winner, "desync");
  }

  // N-HEAVY (2026-11-23): ライブ配信の state から replayFrames を除く。
  // replayFrames は録画用にサーバーメモリ (match.state) に残し続けるが、
  // 30Hz の配信に含めると試合が進むほど肥大化する (実測: 90秒で平均
  // 2.46MB)。JSON 化コストでイベントループが飽和し、sim が 120 ticks/s
  // → 40 ticks/s まで落ち、入力遅延が 207ms を超える。DB 保存時
  // (fighterMatchSnapshotData) と同じ扱いにする。チェックサムは
  // fighters のみを見るため影響なし。クライアント側は engineExtra で
  // replayFrames を ?? [] で受けるため空配列でも動く。fighter:replay /
  // 共有リプレイはサーバーメモリの match.state.replayFrames を読むため
  // 壊れない。浅いコピーで replayFrames だけ空配列に置き換える
  // (他フィールドは共有参照のまま。JSON 化コストは変わらない)。
  function fighterBroadcastState(match) {
    const s = match.state || {};
    return { ...s, replayFrames: [] };
  }

  // 疎化スナップショット (2026-12-17): ファイターのフィールドのうち
  // createFighter 初期値と等しいものを省いて送る。受信側
  // (src/lib/fighterSparse.ts) が初期値に重ねて戻す。1対1で約17.9KB →
  // 約3.4KB、30Hzで約540KB/秒 → 約100KB/秒。符号化+JSON化も全状態より
  // 軽い (実測 0.97ms → 0.54ms)。fighter:sparse-capable を送った
  // ソケットにだけ疎化し、旧クライアントには従来通り全状態を送る。
  // FIGHTER_SPARSE_KEEP は fighterSparse.ts と同一にすること。
  const FIGHTER_SPARSE_KEEP = new Set(["id", "name", "charId", "x", "y", "facing", "stocks", "hp", "team", "w", "h"]);
  const fighterSparseTemplates = new Map();
  function fighterSparseTemplate(charId) {
    let t = fighterSparseTemplates.get(charId);
    if (!t) {
      t = fighterCreateFighter(0, "", { x: 0, y: 0 }, 1, 3, charId || "mario", 0, -1);
      fighterSparseTemplates.set(charId, t);
    }
    return t;
  }
  function fighterSparseEncodeFighter(f) {
    const t = fighterSparseTemplate(f && f.charId);
    const out = {};
    for (const key of Object.keys(f || {})) {
      const value = f[key];
      if (FIGHTER_SPARSE_KEEP.has(key)) { out[key] = value; continue; }
      if (value === t[key]) continue;
      if (Array.isArray(value) && Array.isArray(t[key]) && value.length === 0 && t[key].length === 0) continue;
      out[key] = value;
    }
    return out;
  }
  function fighterSparseBroadcastState(match) {
    const s = match.state || {};
    return { ...s, replayFrames: [], fighters: (s.fighters || []).map(fighterSparseEncodeFighter) };
  }
  // ソケットの対応状況に応じた fighter:state ペイロードを作る。
  // sparseState / fullState は呼び出し側で1回だけ作って使い回す。
  function fighterStatePayload(match, socket, sparseState, fullState) {
    const base = { matchId: match.id, tick: match.simTick || 0, at: Date.now() };
    if (socket && socket.data && socket.data.fighterSparseCapable) {
      return { ...base, state: sparseState || fighterSparseBroadcastState(match), sparse: 1 };
    }
    return { ...base, state: fullState || fighterBroadcastState(match) };
  }


  // V-2417-NEW1 / FS-NEW5: 切り札 (Final Smash) の発動中かどうか。
  // V-2911-NEW204: ポーズを禁じるのはオールアウトアタック（ジョーカー）と
  // スーパーノヴァ（セフィロス。xcord 内のIDは "supernova"。本家のギガスラッシュ
  // 相当で、"gigaslash" はヒーローの切りふだで xcord の20キャラにいない）の
  // 2技の発動中のみ。それ以外の切りふだではポーズ可（禁じられるのはポーズ中の
  // カメラ操作だけ。クライアント側の isPauseBlockingFinalSmashActive と同じ判定）。
  // 旧版は fsTriggerT > 0 で全切りふだを弾いていたため本家より広かった。
  // fsStandby（メーター満タンの待機中）は発動中ではないため妨げない。
  // s.fsActive === true（将来の発動フラグ）はIDが付かないため2技か判定できず、
  // 現状サーバーがこのフラグを立てる箇所もないため見ない。
  function fighterIsFinalSmashActive(match) {
    const s = match.state;
    if (!s) return false;
    for (const f of s.fighters ?? []) {
      if (f.fsActive === "allOutAttack" || f.fsActive === "supernova") return true;
    }
    return false;
  }

  // V-2417-NEW1: ポーズ要求の処理 (fighter:input のフラグから呼ぶ)。
  // 確定したら最終スナップショットを送ってから fighter:paused を送る
  // (両クライアントが同じティックの同じ状態で止まる)。
  function fighterHandlePause(match, slot, socket) {
    if (match.userPausedBy != null) return; // 既にユーザーポーズ中 (二重要求は無視)
    // O-NEW216: 切断ポーズ中でもユーザーポーズは積める (原因分離)。
    if (match.status !== "fighting" && match.status !== "paused") {
      io.to(socket.id).emit("fighter:pause-rejected", { matchId: match.id, reason: "not-fighting" });
      return;
    }
    if (match.pausing === false) {
      io.to(socket.id).emit("fighter:pause-rejected", { matchId: match.id, reason: "pausing-off" });
      return;
    }
    if (match.state && match.state.countdown > 0) {
      io.to(socket.id).emit("fighter:pause-rejected", { matchId: match.id, reason: "countdown" });
      return;
    }
    if ((match.state?.fighters?.[slot]?.stocks ?? 0) <= 0) {
      io.to(socket.id).emit("fighter:pause-rejected", { matchId: match.id, reason: "no-stocks" });
      return;
    }
    if (fighterIsFinalSmashActive(match)) {
      io.to(socket.id).emit("fighter:pause-rejected", { matchId: match.id, reason: "final-smash" });
      return;
    }
    if ((match.pauseCount?.[slot] || 0) >= FIGHTER_PAUSE_MAX_COUNT) {
      io.to(socket.id).emit("fighter:pause-rejected", { matchId: match.id, reason: "limit" });
      return;
    }
    match.userPausedBy = slot; // O-NEW216
    fighterSyncPauseStatus(match);
    match.pauseTick = match.simTick || 0;
    if (!match.pauseCount) match.pauseCount = [0, 0];
    match.pauseCount[slot] = (match.pauseCount[slot] || 0) + 1;
    const untilMs = Date.now() + FIGHTER_PAUSE_MAX_MS;
    match.pauseUntilMs = untilMs;
    fighterBroadcast(match); // 最終スナップショット (停止ティックの状態)
    io.to("fighter:" + match.id).emit("fighter:paused", {
      matchId: match.id, by: slot + 1, tick: match.simTick || 0, untilMs,
      pausesLeft: FIGHTER_PAUSE_MAX_COUNT - match.pauseCount[slot],
    });
    if (match.pauseTimer) clearTimeout(match.pauseTimer);
    match.pauseTimer = setTimeout(() => {
      match.pauseTimer = null;
      if (match.userPausedBy == null) return;
      // O-NEW216: 外すのはユーザーポーズだけ。切断ポーズが残れば
      // 試合は止まったまま、メニューだけ閉じる (stillPaused)。
      match.userPausedBy = null;
      match.pauseUntilMs = 0;
      fighterSyncPauseStatus(match);
      io.to("fighter:" + match.id).emit("fighter:resumed", { matchId: match.id, tick: match.simTick || 0, auto: true, stillPaused: match.status === "paused" });
    }, FIGHTER_PAUSE_MAX_MS);
    if (match.pauseTimer.unref) match.pauseTimer.unref();
  }

  // V-2417-NEW1: 再開要求の処理 (ポーズした側・相手側のどちらでも送れる)。
  function fighterHandleResume(match, slot) {
    // O-NEW216: resume ビットで解けるのはユーザーポーズだけ。
    // 切断ポーズは復帰・CPU代打・猶予切れでしか解けない
    // (不在の相手を一方的に殴る経路を閉じる)。
    if (match.userPausedBy == null) return;
    fighterClearUserPause(match);
    fighterSyncPauseStatus(match);
    io.to("fighter:" + match.id).emit("fighter:resumed", { matchId: match.id, tick: match.simTick || 0, by: slot + 1, auto: false, stillPaused: match.status === "paused" });
  }

  function fighterBroadcast(match) {
    // P0-C: スナップショットに tick (simTick) と送信時刻を載せる。
    // 疎化対応ソケットには疎化状態、旧クライアントには全状態を送る
    // (符号化は各1回だけ。部屋は最大8人)。
    const room = io.sockets.adapter.rooms.get("fighter:" + match.id);
    if (room && room.size > 0) {
      let sparseState = null;
      let fullState = null;
      for (const socketId of room) {
        const s = io.sockets.sockets.get(socketId);
        if (!s) continue;
        if (s.data && s.data.fighterSparseCapable) {
          if (!sparseState) sparseState = fighterSparseBroadcastState(match);
        } else if (!fullState) {
          fullState = fighterBroadcastState(match);
        }
        s.emit("fighter:state", fighterStatePayload(match, s, sparseState, fullState));
      }
    }
    // N-DESYNC: 送ったスナップショットのチェックサムをティック付きで残す
    // (直近 5 秒分。クライアントの ack と突き合わせる)。
    if (!match.stateHashByTick) match.stateHashByTick = new Map();
    const bTick = match.simTick || 0;
    match.stateHashByTick.set(bTick, fighterStateChecksum(match.state, bTick));
    // 古いティックを掃除する (5 秒 = 600 ティックより古いもの)。
    if (match.stateHashByTick.size > 200) {
      for (const t of [...match.stateHashByTick.keys()]) {
        if (t < bTick - FIGHTER_DESYNC_STALE_TICKS) match.stateHashByTick.delete(t);
      }
    }
    // N-DESYNC: デシンク判定は 1 秒に 1 回まで (毎スナップショットは重いため)。
    if (match.status === "fighting" && (!match.lastDesyncCheckAt || Date.now() - match.lastDesyncCheckAt >= 1000)) {
      match.lastDesyncCheckAt = Date.now();
      fighterCheckDesync(match);
    }
  }

  // N-0706-SD-QUIRK (2026-11-24 ユーザー決定「サドンデスのクセを再現する」):
  // サドンデス中の同時 KO の勝者補正。エンジン内の S-SD4 分岐 (与ダメージ最多・
  // 同点は frame ハッシュ) は fighter-port の組み立て対象のため server.js では
  // 触らず、試合終了の単一の choke point である fighterEndMatch で補正する
  // (同じ決定則)。旧 N-0706-NEW1 (2207 の決定「早期脱落者を含めない」) は
  // このクセ再現により置き換える。
  // 本家のルール (SmashWiki「Sudden Death」L41-44): SSB4 と同じく与ダメージ最多
  // のプレイヤーが勝ち、同点はランダム。Ultimate では「サドンデス中に早く脱落
  // したプレイヤーがランダムに勝者に選ばれうる」。Trivia L159-160 (Smash 4):
  // サドンデス中に早く KO された Player 1 が、残り全員の同時 KO 時 (生存者なし)
  // に「more often than not」勝者として扱われる。なお MarioWiki「Sudden Death」
  // L49-50 は「Except in *Ultimate*, the winner may go to a player who was
  // eliminated early in Sudden Death.」とあり、Ultimate では早期脱落者が勝者に
  // なることは「例外＝起きない」と読める。SmashWiki とは真逆で、クセの有無は
  // 公開出典では決められない (実機検証が要る)。ここでは 2026-11-24 のユーザー
  // 決定「サドンデスのクセを再現する」に従い、SmashWiki 側の読みを採用する。
  // したがって勝者候補はサドンデス「参加者」に限るが、参加者ならサドンデス中に
  // 脱落していても候補に含める。サドンデス「前」に脱落した者は参加していない
  // ため候補から除く (SmashWiki L13: サドンデスは同点1位の者のみ)。
  // 選出はエンジン S-SD4 と同じ決定則 (候補の中でサドンデス中 KO数最多 →
  // 与ダメージ最多、同点は frame ハッシュ) とする。「早期脱落者優先」の確定ルールは出典にない
  // (Trivia は more often than not = しばしば、であって常に、ではない) ため
  // 採用しない。エンジンが既に最多 dealt で選んでいるため、参加者の脱落者が
  // 勝者の場合はそのまま残す (クセの再現はこの分岐が担う)。
  // なお dealt のサドンデス開始時リセットは選ばない: dealt は結果記録
  // (recordFighterResults の score) にも使うため、リセットすると試合全体の
  // 与ダメージが壊れる。脱落者の除外だけで十分なため片方だけ実施する。
  function fighterCorrectSuddenDeathWinner(match, winner) {
    if (!match || !match.state || !match.state.suddenDeath) return winner;
    if (typeof winner !== "number" || winner <= 0) return winner;
    const fighters = Array.isArray(match.state.fighters) ? match.state.fighters : [];
    const wf = fighters[winner - 1];
    if (!wf || (!wf.eliminated && (wf.stocks || 0) > 0)) return winner;
    // 勝者が脱落者の場合、参加者かどうかで扱いを分ける。
    const recorded = Array.isArray(match.state.suddenDeathParticipants) ? match.state.suddenDeathParticipants : null;
    // 記録がある場合: 参加者なら本家のクセ通りそのまま勝者とする。
    // サドンデス前脱落者なら、参加者の中で与ダメージ最多 (同点はエンジンと
    // 同じ frame ハッシュ) を勝者にし直す。全員同時 KO で生存者がいなくても、
    // 参加者は全員候補になる (旧フォールバック「生存者なし → 元の勝者」は、
    // 元の勝者がサドンデス前脱落者の場合があり得たため廃止)。
    if (recorded) {
      if (recorded.includes(winner)) return winner;
      // 生存している参加者がいればその中から選ぶ (本則: サドンデスは生き残った
      // 者の勝ち)。生存者がいない全員同時 KO のときだけ、サドンデス中に脱落
      // した参加者も候補にする (本家のクセ)。
      const aliveParticipants = fighters.filter((o) => o && recorded.includes(o.id) && !o.eliminated && (o.stocks || 0) > 0);
      const candidates = aliveParticipants.length > 0
        ? aliveParticipants
        : fighters.filter((o) => o && recorded.includes(o.id));
      if (candidates.length === 0) return winner;
      // S-2911-NEW150: KO数 → 与ダメージ → ランダムの順 (エンジン S-SD4 と同じ)。
      const topSdKos = Math.max(...candidates.map((o) => o.sdKos || 0));
      const koLeaders = candidates.filter((o) => (o.sdKos || 0) === topSdKos);
      const topDealt = Math.max(...koLeaders.map((o) => o.dealt || 0));
      const tied = koLeaders.filter((o) => (o.dealt || 0) === topDealt);
      const pick = tied[(match.state.frame * 2654435761 >>> 0) % tied.length];
      return pick ? pick.id : winner;
    }
    // 記録がない場合のフォールバック (旧スナップショットからの復元など):
    // 脱落時期を区別できないため旧挙動 (生存者の中で最多 dealt) に倒す。
    // 生存者がいなければ元の勝者を返す (旧フォールバック)。
    const alive = fighters.filter((o) => o && !o.eliminated && (o.stocks || 0) > 0);
    if (alive.length === 0) return winner;
    const topSdKos = Math.max(...alive.map((o) => o.sdKos || 0));
    const koLeaders = alive.filter((o) => (o.sdKos || 0) === topSdKos);
    const topDealt = Math.max(...koLeaders.map((o) => o.dealt || 0));
    const tied = koLeaders.filter((o) => (o.dealt || 0) === topDealt);
    const pick = tied[(match.state.frame * 2654435761 >>> 0) % tied.length];
    return pick ? pick.id : winner;
  }

  // N-0706-NEW4: 試合中のプレイヤーキックは「全員をアリーナへ戻す」扱いにする
  // (本家 SmashWiki「Battle Arena」)。試合自体を無かったことにし、勝敗・
  // レート・切断ペナルティの記録は一切付けない (fighterEndMatch /
  // recordFighterResults を呼ばない)。キックされた側のスロットを空け、残り
  // 全員を待機状態へ戻して試合状態を作り直す。キックされた側はアリーナから
  // 除名する (呼び出し側で fighter:kicked を送る)。待機列に人がいれば空き
  // スロットへ入れ、観戦者はそのまま残る。終了済みスナップショットも消す
  // (無効化した試合が fighter:recover で復元されないようにする)。
  function fighterArenaKickReturnToLobby(match, kickedSlotOrSlots) {
    // O-NEW217: 協力参加者は同一ユーザーの全スロットを空ける。
    const kickedSlots = Array.isArray(kickedSlotOrSlots) ? kickedSlotOrSlots : [kickedSlotOrSlots];
    if (!match) return;
    if (match.interval) { clearInterval(match.interval); match.interval = null; }
    fighterStopNetLoop(match);
    if (Array.isArray(match.disconnectTimers)) match.disconnectTimers.forEach((t) => { if (t) clearTimeout(t); });
    match.disconnectTimers = Array.from({ length: match.players.length }, () => null);
    if (Array.isArray(match.cpuTakeoverTimers)) match.cpuTakeoverTimers.forEach((t) => { if (t) clearTimeout(t); });
    match.cpuTakeoverTimers = Array.from({ length: match.players.length }, () => null);
    // ペナルティ判定の材料を残さない (この試合では記録を作らないため)。
    match.disconnectStartedAt = Array.from({ length: match.players.length }, () => 0);
    match.disconnectInfos = []; // O-NEW134
    match.tauntSent = {}; // O-NEW133
    match.readyDeadline = 0;
    match.readyAt = Array.from({ length: match.players.length }, () => 0);
    match.rematchRequests = Array.from({ length: match.players.length }, () => null);
    match.endInfo = null;
    fighterResetPauseCauses(match); // O-NEW216
    for (const kickedSlot of kickedSlots) {
      if (!match.players[kickedSlot]) continue;
      const s = match.players[kickedSlot].socketId ? io.sockets.sockets.get(match.players[kickedSlot].socketId) : null;
      if (s) {
        if (s.data && s.data.fighterMatchId === match.id) s.data.fighterMatchId = null;
        try { s.leave("fighter:" + match.id); } catch { /* noop */ }
      }
      match.players[kickedSlot] = null;
      if (match.colors) match.colors[kickedSlot] = 0;
      if (Array.isArray(match.cpuSlots)) match.cpuSlots[kickedSlot] = false;
    }
    match.status = "waiting";
    match.lastActive = Date.now();
    // 待機列の先頭を空きスロットへ入れる (キックで空いた分も含む)。
    for (const kickedSlot of kickedSlots) fighterArenaPromoteQueueToSlot(match, kickedSlot);
    // 試合状態を現在のメンバーで作り直す (ストック・% は振り出しに戻る)。
    fighterArenaRebuildState(match);
    fighterDeletePersistedMatch(match.id);
  }

  // N-2506-NEW-C: 2位スロットの算出 (4人乱闘の2位予想用)。
  // 順位付けは fighterArenaRotationLeavers と同じ規則 (ストック多→少、
  // 蓄積%少→多)。勝者を1位として先頭に置き、その次のスロットを2位とする
  // (サドンデス補正で勝者が順位規則の先頭と違う場合も、勝者を1位とする)。
  // チーム戦もスロット単位で付ける。引き分け (winner 0) は 0。
  function fighterComputeSecondPlace(match, winner) {
    if (!match || !match.state || !Array.isArray(match.state.fighters)) return 0;
    const fighters = match.state.fighters;
    if (fighters.length < 2 || !winner || winner <= 0) return 0;
    // N-2606-NEW5: サドンデス時は KO 時刻ベースで並べる (本家 SmashWiki「Sudden Death」:
    // 3人以上のサドンデスでは遅く KO された方が上位)。勝者以外を (1) サドンデス参加者が
    // 非参加者より上、(2) 参加者内は eliminatedFrame の遅い順、(3) 同時刻は開始前
    // ストック (非参加者。S-2911-NEW149 の preSuddenDeathStocks。記録がない場合は
    // 現ストック) → 蓄積% で並べる。eliminatedFrame -1 は未脱落 = 最後まで生き残った扱い
    // (Infinity) とする。記録がない旧スナップショットでは全員を参加者扱いにする。
    // サドンデス以外は従来のストック→蓄積%のまま変えない。
    if (match.state.suddenDeath) {
      const recorded = Array.isArray(match.state.suddenDeathParticipants) ? match.state.suddenDeathParticipants : null;
      const effFrame = (f) => { const ef = f.eliminatedFrame; return (typeof ef === "number" && ef >= 0) ? ef : Infinity; };
      const ranked = fighters.map((f, i) => i).filter((i) => fighters[i]).sort((a, b) => {
        const fa = fighters[a], fb = fighters[b];
        const pa = recorded ? (recorded.includes(fa.id) ? 0 : 1) : 0;
        const pb = recorded ? (recorded.includes(fb.id) ? 0 : 1) : 0;
        if (pa !== pb) return pa - pb;
        const ea = effFrame(fa), eb = effFrame(fb);
        if (ea !== eb) return eb - ea;
        // S-2911-NEW149: 同時刻脱落の非参加者は開始前ストック数で並べる
        // (preSuddenDeathStocks。参加者は記録されないため現ストックに倒す)。
        const preA = (typeof fa.preSuddenDeathStocks === "number" && fa.preSuddenDeathStocks > 0) ? fa.preSuddenDeathStocks : (fa.stocks || 0);
        const preB = (typeof fb.preSuddenDeathStocks === "number" && fb.preSuddenDeathStocks > 0) ? fb.preSuddenDeathStocks : (fb.stocks || 0);
        if (preB !== preA) return preB - preA;
        return (fa.damage || 0) - (fb.damage || 0);
      });
      const rest = ranked.filter((i) => i + 1 !== winner);
      return rest.length > 0 ? rest[0] + 1 : 0;
    }
    const ranked = fighters.map((f, i) => i).filter((i) => fighters[i]).sort((a, b) => {
      const sa = fighters[a], sb = fighters[b];
      if ((sb.stocks || 0) !== (sa.stocks || 0)) return (sb.stocks || 0) - (sa.stocks || 0);
      return (sa.damage || 0) - (sb.damage || 0);
    });
    const rest = ranked.filter((i) => i + 1 !== winner);
    return rest.length > 0 ? rest[0] + 1 : 0;
  }

  // O-NEW132 第2段階: 過去の対戦相手をサーバーに記録する (直近100人)。
  // 人間の対戦者同士の全ペアを双方向に upsert する。観戦者は players に
  // いないため記録されず、CPU 代打スロットは元が人間なので記録する。
  // 最初から CPU / 空きスロットは userId が無いため自然に除外される。
  // 勝敗: 勝者側 vs 非勝者側で wins/losses、それ以外 (引き分け・
  // 非勝者同士・同チーム) は draws。失敗しても試合終了は止めない。
  function fighterRecordPastOpponents(match, winner) {
    try {
      if (!match || !prisma || !prisma.fighterPastOpponent) return;
      const winningTeam = match.teamMode && winner > 0 && match.state && match.state.fighters && match.state.fighters[winner - 1]
        ? (match.state.fighters[winner - 1].team ?? -1) : -1;
      const slots = [];
      for (let slot = 0; slot < match.players.length; slot++) {
        const pl = match.players[slot];
        if (!pl || !pl.userId) continue;
        const f = match.state && match.state.fighters ? match.state.fighters[slot] : null;
        const isWinnerSide = winner > 0 && (winningTeam >= 0 ? (f && (f.team ?? -1) === winningTeam) : winner === slot + 1);
        slots.push({ slot, userId: pl.userId, charId: (f && f.charId) || "mario", isWinnerSide: !!isWinnerSide });
      }
      if (slots.length < 2) return;
      const pairs = [];
      for (const a of slots) {
        for (const b of slots) {
          if (a.slot === b.slot || a.userId === b.userId) continue;
          const outcome = a.isWinnerSide && !b.isWinnerSide ? "wins" : b.isWinnerSide && !a.isWinnerSide ? "losses" : "draws";
          pairs.push({ userId: a.userId, opponentId: b.userId, charId: b.charId, outcome });
        }
      }
      if (pairs.length === 0) return;
      const now = new Date();
      prisma.$transaction(async (tx) => {
        for (const pr of pairs) {
          await tx.fighterPastOpponent.upsert({
            where: { userId_opponentId: { userId: pr.userId, opponentId: pr.opponentId } },
            create: { userId: pr.userId, opponentId: pr.opponentId, charId: pr.charId, wins: pr.outcome === "wins" ? 1 : 0, losses: pr.outcome === "losses" ? 1 : 0, draws: pr.outcome === "draws" ? 1 : 0, lastPlayedAt: now },
            update: { charId: pr.charId, lastPlayedAt: now, [pr.outcome]: { increment: 1 } },
          });
        }
        // 上限100: lastPlayedAt 降順で101件目以降を消す。
        for (const userId of [...new Set(pairs.map((pr) => pr.userId))]) {
          const extra = await tx.fighterPastOpponent.findMany({
            where: { userId }, orderBy: [{ lastPlayedAt: "desc" }, { id: "desc" }],
            skip: FIGHTER_PAST_OPPONENTS_MAX, select: { id: true },
          });
          if (extra.length > 0) await tx.fighterPastOpponent.deleteMany({ where: { id: { in: extra.map((r) => r.id) } } });
        }
      }).catch((e) => {
        process.stderr.write("[error] fighter past opponents failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
      });
    } catch (e) {
      process.stderr.write("[error] fighter past opponents failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
    }
  }

  async function fighterEndMatch(match, winner, reason) {
    if (!match || match.status === "over") return;
    // N-0706-NEW1: サドンデス同時KOで脱落者が勝者に選ばれていたら補正する。
    winner = fighterCorrectSuddenDeathWinner(match, winner);
    // N-2506-NEW-C: 2位を補正済み勝者から算出する (endInfo・リプレイ行へ刻む)。
    const secondPlace = fighterComputeSecondPlace(match, winner);
    if (match.state) match.state.winner = winner;
    match.status = "over";
    // O-NEW176: 終了処理 (戦闘力更新・エリート判定・ローテーション) の
    // await 中はリマッチを受け付けない。前試合の endInfo / rematchAllowed
    // が残っていると旧値で判定してしまうため、ここで消して確定待ちにする。
    match._endPending = true;
    match.endInfo = null;
    match.rematchRequests = Array.from({ length: match.players.length }, () => null);
    if (match.interval) { clearInterval(match.interval); match.interval = null; }
    fighterStopNetLoop(match);
    match.state.over = true;
    match.state.winner = winner;
    match.lastActive = Date.now();
    // P1-1: レートを更新してから結果を送る (戦闘力の増減を結果画面に出すため)。
    // レート更新の失敗は試合の終了を止めない (fighterUpdateRatings が [] を返す)。
    // 本家通り、戦闘力が動くのはクイックプレイのみ。フレンドコード対戦では動かない。
    const ratingDeltas = match.quickplay ? await fighterUpdateRatings(match, winner, reason) : [];
    // P1-4: エリートの出入りとリマッチ可否。エリート対戦、またはこの試合で
    // エリートに入った・追い出された場合はリマッチ不可 (本家 v4.0.0〜)。
    // eliteBefore/eliteAfter は結果画面のエリート通知 (P2-3) 用に載せる。
    let eliteChanged = false;
    // N-FFA-ONLINE: レート更新が全員分あるときだけ判定する (1v1 では従来通り 2 人)。
    if (match.quickplay && ratingDeltas.length === match.players.length) {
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
    // N-FFA-UI: リマッチ可否はエリート規則のみで決める (3〜4人乱闘も
    // fighterRematchFfa で再構築できるようになったため、人数での一律不可は撤廃。
    // エリート対戦・この試合でエリートに入った/追い出された場合は従来通り不可)。
    match.rematchAllowed = !(match.elite || eliteChanged);
    // N-QP-TEAM: チーム戦の勝ちチーム (勝者スロットの team。チームなし・
    // 引き分けのときは -1)。結果画面のチーム表示用。
    const winningTeam = match.teamMode && winner > 0 && match.state && match.state.fighters && match.state.fighters[winner - 1]
      ? (match.state.fighters[winner - 1].team ?? -1)
      : -1;
    // R-P1-2/R-P1-6/R-P1-7: 終了情報を試合オブジェクトに残す (再参加時の
    // fighter:end 再送・リマッチ期限の UI 表示・引き分け表示の土台)。
    // リマッチの有効期限は終了から FIGHTER_REMATCH_TTL_MS (180 秒)。
    // R-1906-NEW7: 先に○勝 (セット戦)。勝者のセット勝利数を数え、N 勝でセット決着。
    // 引き分け (winner 0) は数えない。セット勝者は endInfo / fighter:end に載せる。
    // クイックプレイは firstTo 0 のため対象外 (セット戦はアリーナのリマッチまで)。
    let setWins = Array.isArray(match.setWins) ? [...match.setWins] : Array.from({ length: match.players.length }, () => 0);
    let setWinner = 0;
    if ((match.firstTo ?? 0) > 0 && winner > 0) {
      setWins[winner - 1] = (setWins[winner - 1] ?? 0) + 1;
      if (setWins[winner - 1] >= match.firstTo) setWinner = winner;
    }
    match.setWins = setWins;
    // O-NEW191: 終了時点の対戦者を刻む (ローテーションでリングが入れ替わっても
    // end 定型文はその試合の対戦者だけが送れるようにするため)。
    const tauntUserIds = [...new Set(match.players.filter((p) => p && p.userId).map((p) => p.userId))];
    // O-NEW200: 終了時点のスロット番号も刻む (ローテーションで待機列へ
    // 回った人の end 定型文 payload の slot が 0 にずれないようにする)。
    const tauntSlots = {};
    match.players.forEach((p, i) => { if (p && p.userId && tauntSlots[p.userId] === undefined) tauntSlots[p.userId] = i + 1; });
    match.endInfo = { winner, winningTeam, reason: reason || "ko", ratings: ratingDeltas, quickplay: !!match.quickplay, elite: !!match.elite, rematchAllowed: match.rematchAllowed, draw: winner === 0, rematchExpiresAt: Date.now() + FIGHTER_REMATCH_TTL_MS, firstTo: match.firstTo ?? 0, setWins, setWinner, secondPlace, jokerFsDirect: !!(match.state && match.state.jokerFsDirect), tauntUserIds, tauntSlots };
    // NEW-2: 終了した試合もリマッチ枠 (180秒) の間はスナップショットを残す
    // (再起動後に復元してリマッチできるようにする)。期限切れで消す。
    fighterPersistMatch(match);
    // N-2306-NEW-A: 試合中に上げられた共有リプレイへ勝者をバックフィルする。
    // 待たない (関数内で失敗を握りつぶす)。
    fighterBackfillReplayWinners(match.id, winner, secondPlace);
    setTimeout(() => fighterDeletePersistedMatch(match.id),
      Math.max(0, (match.endInfo ? match.endInfo.rematchExpiresAt : Date.now()) - Date.now())).unref?.();
    const endPayload = { matchId: match.id, winner, winningTeam, reason: reason || "ko", ratings: ratingDeltas, quickplay: !!match.quickplay, elite: !!match.elite, rematchAllowed: match.rematchAllowed, draw: winner === 0, rematchExpiresAt: match.endInfo.rematchExpiresAt, firstTo: match.firstTo ?? 0, setWins, setWinner, secondPlace, jokerFsDirect: !!(match.state && match.state.jokerFsDirect) };
    // O-NEW128: 戦闘力変動は本人の分だけ。各対戦者へ個別に絞って送り、
    // 観戦者には全員 {slot, charId} のみ送る (部屋一斉送信はしない)。
    for (const p of match.players) {
      if (p && p.socketId) {
        try { io.to(p.socketId).emit("fighter:end", fighterEndInfoFor(endPayload, p.userId)); } catch { /* noop */ }
      }
    }
    // N-ARENA: 観戦者にも結果を送る (観戦画面の結果表示用。試合への影響なし)。
    try { io.to("fighter-spec:" + match.id).emit("fighter:end", fighterEndInfoFor(endPayload, null)); } catch { /* noop */ }
    // N-2506-NEW-A/B: 観戦者へ決着時の最終 spec-state を必ず1回送る
    // (over=true が観戦者の結果画面のトリガー。従来は決着ティックの
    // 80msゲート次第で約1割しか届かなかった)。勝者補正はこの関数の先頭
    // (fighterCorrectSuddenDeathWinner) で済んでいるため、ここで送る
    // winner は補正済み (NEW-B も同時に解消)。アリーナのローテーション
    // (後続) は state を作り直して over/winner を消すため、必ずその前に送る。
    try { io.to("fighter-spec:" + match.id).emit("fighter:spec-state", fighterBuildSpecSnapshot(match)); } catch { /* noop */ }
    // P0-2: オンライン結果を DB に記録する (サーバー側が正本。クライアント側の
    // reportGameResult は二重記録になるため FighterOnline からは呼ばない)。
    // P0-H: 終了理由も一緒に記録する (切断ペナルティの集計に使う)。
    // O-GRIEF: 放置・連続自滅の判定。違反したスロットの行に理由を載せ、
    // 切断ペナルティと同じ仕組みで後から利用停止の判定に使う。
    const griefBySlot = fighterDetectGrief(match);
    recordFighterResults(match, winner, reason, griefBySlot).catch((e) => {
      process.stderr.write("[error] fighter results failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
    });
    // O-NEW132: 過去の対戦相手 (QP・アリーナ・コード対戦すべて)。
    // アリーナのローテーションで state が作り直される前に呼ぶ
    // (関数内で必要な値を同期的に取り出す)。
    fighterRecordPastOpponents(match, winner);
    // N-2306-NEW3: アリーナの試合数・連勝数を記録し、ログに残す。
    // N-2306-NEW1: 待機列がいればローテーションを適用する (試合終了時)。
    // (recordFighterResults の行は同期的に作り済みのため、ここで状態を
    // 作り直しても結果記録には影響しない。)
    if (match.arena) {
      match.arenaBattles = (match.arenaBattles || 0) + 1;
      if (!match.arenaStreaks) match.arenaStreaks = {};
      const winnerName = winner > 0 && match.state && match.state.fighters && match.state.fighters[winner - 1]
        ? (match.state.fighters[winner - 1].name || "") : "";
      const winnerUserId = winner > 0 && match.players[winner - 1] ? match.players[winner - 1].userId : null;
      for (let s = 0; s < match.players.length; s++) {
        const p = match.players[s];
        if (!p || !p.userId) continue;
        const isWin = winningTeam >= 0
          ? (match.state && match.state.fighters && match.state.fighters[s] && (match.state.fighters[s].team ?? -1) === winningTeam)
          : winner === s + 1;
        // O-NEW77: 個人成績。全参加者を記録し、引き分け (winner=0 かつ
        // winningTeam 無し) は games のみ加算する。
        const cur = match.arenaStreaks[p.userId] || { name: p.name, streak: 0, wins: 0, losses: 0, games: 0 };
        cur.name = p.name;
        cur.games = (cur.games || 0) + 1;
        if (isWin) { cur.streak += 1; cur.wins = (cur.wins || 0) + 1; }
        else if (winner > 0 || winningTeam >= 0) { cur.streak = 0; cur.losses = (cur.losses || 0) + 1; }
        match.arenaStreaks[p.userId] = cur;
      }
      const winStreak = winnerUserId && match.arenaStreaks[winnerUserId] ? match.arenaStreaks[winnerUserId].streak : 0;
      fighterArenaLogPush(match, "battle", winner > 0 ? `第${match.arenaBattles}試合: ${winnerName} の勝利${winStreak > 1 ? ` (${winStreak}連勝)` : ""}` : `第${match.arenaBattles}試合: 引き分け`);
      const rotated = await fighterArenaApplyRotation(match);
      if (rotated) {
        fighterArenaLogPush(match, "rotation", `ローテーション: ${rotated.leavers.join("、")} が待機列へ、${rotated.joiners.join("、")} がリングへ`);
        fighterEmitToArenaMembers(match, "fighter:arena-rotation", { matchId: match.id, leavers: rotated.leavers, joiners: rotated.joiners, queue: fighterArenaQueueList(match), rotation: match.rotation });
      }
      fighterEmitArenaUpdate(match);
    }
    // O-NEW176: endInfo・fighter:end・ローテーションまで確定した。
    match._endPending = false;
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

  // O-NEW94: 特定ステージの希望による解決 (旧 P1-3 の fighterResolveStageWishes /
  // fighterResolveStageWishesN) は廃止。クイックプレイのステージは形式希望
  // (fighterResolveStageForm) だけで決め、全ステージからランダムに選ぶ。
  // 旧形式の希望が送られてきても無視する。fighterSanitizeStageWishes は
  // コード対戦の作成時 (fighter:create) で使うため残す。
  // N-0706-NEW2: クイックプレイのリマッチ用ステージ再抽選 (本家は優先ルールに
  // 従って選び直す)。保存しておいた各プレイヤーの形式希望から初戦と
  // 同じ解決ルールで決め直す。ステージは全ステージからランダム。
  // 形式が小戦場ならステージ自体を小戦場にする (初戦と同じ)。
  // 再抽選の結果として前試合と同じステージになることもある (偶然)。
  function fighterPickQuickplayRematchStage(match) {
    // O-NEW94: リマッチも特定ステージの希望を使わない (本家は形式希望のみ)。
    // 保存済みの旧形式の希望 (qpStageWishes) があっても無視する。
    let stageId = FIGHTER_STAGES[Math.floor(Math.random() * FIGHTER_STAGES.length)].id;
    const forms = Array.isArray(match.qpStageForms) ? match.qpStageForms : [];
    const stageForm = fighterResolveStageForms(forms); // O-NEW193
    if (stageForm === "smallbattle") stageId = "smallbattle";
    return { stageId, stageForm: fighterSanitizeStageForm(stageForm) };
  }

  // N-STAGEFORM: クイックプレイのステージ形式 (本家 Quickplay §Preferred rules)。
  // 形式はランダム / ギミックなし / 戦場化 / 終点化。小戦場は xcord に
  // ステージ自体が無いため未対応 (UI にも載せない)。
  // - "random": 希望なし (ステージは希望通り、足場はそのまま)。
  // - "nogimmick": ギミックなし (動く足場を静止させる。ハザードオフ相当)。
  // - "omega": 終点化 (主足場のみ)。
  // - "battlefield": 戦場化 (戦場の3足場)。
  // S-2911-NEW209: omega/battlefield/nogimmick はギミック全除去として
  // hazardsOn を落とす (酸・風・風船・変形・コンベアも止める。本家
  // R-NEW466)。smallbattle はステージ自体の差し替えのため対象外。
  // クライアント表示は fighter:state の全状態配信 (hazardsOn/acidY/
  // balloons 込み) で同期されるため追加配線は不要。
  // クライアント (FighterOnline.tsx) の stageFormPlatforms と同じ幾何学。
  function fighterSanitizeStageForm(form) {
    // N-STAGEFORM-SB: 小戦場はステージ自体があるため対応する (本家と同じ)。
    return form === "nogimmick" || form === "omega" || form === "battlefield" || form === "smallbattle" ? form : "random";
  }
  // N-HOSTSTAGE: アリーナのステージ種別 (本家: ホストはステージそのものではなく
  // 種別だけを選ぶ)。choice = 各参加者が自分のステージを選ぶ / random = 全ステージ
  // からランダム / random-bf = 戦場化ランダム / random-omega = 終点化ランダム /
  // random-bf-omega = 戦場化・終点化のどちらかでランダム。
  function fighterSanitizeStageMode(mode) {
    return mode === "choice" || mode === "random-bf" || mode === "random-omega" || mode === "random-bf-omega" || mode === "in-order" || mode === "take-turns" ? mode : "random";
  }
  // P1-3 と同じ解決ルール: 両者同じ形式ならそれを、片方だけ指定ならそれを、
  // 違う形式同士ならその中からランダム、両方ランダムなら "random"。
  function fighterResolveStageForm(a, b) {
    const fa = fighterSanitizeStageForm(a);
    const fb = fighterSanitizeStageForm(b);
    if (fa !== "random" && fa === fb) return fa;
    const pool = [fa, fb].filter((f) => f !== "random");
    if (pool.length === 0) return "random";
    return pool[Math.floor(Math.random() * pool.length)];
  }
  // O-NEW193: 3人以上の形式希望は畳み込み (最後の希望者が50%になる偏り)
  // ではなく、希望者全員から等確率で1人を選んでその形式にする。
  function fighterResolveStageForms(forms) {
    const pool = (Array.isArray(forms) ? forms : [])
      .map((f) => fighterSanitizeStageForm(f))
      .filter((f) => f !== "random");
    if (pool.length === 0) return "random";
    return pool[Math.floor(Math.random() * pool.length)];
  }
  // N-STAGEFORM: 解決した形式を試合状態の足場へ適用する (サーバー権威のため
  // サーバー側でやる。クライアントはスナップショットの platforms を描くだけ)。
  // basePlatforms も同じ形にする (変形で元の足場へ戻るときに形式が崩れないように)。
  function fighterApplyStageForm(state, stageId, form) {
    if (!state || form === "random") return;
    const stage = fighterGetStage(stageId);
    if (!stage || !Array.isArray(stage.platforms) || stage.platforms.length === 0) return;
    let plats;
    if (form === "nogimmick") {
      plats = stage.platforms.map((p) => { const q = { ...p }; delete q.move; return q; });
    } else if (form === "omega") {
      const main = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
      const mainStill = { ...main };
      delete mainStill.move; // S-2911-NEW209: 主足場の move も除去して静止させる
      plats = [mainStill];
    } else if (form === "battlefield") {
      const main = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
      const mainStill = { ...main };
      delete mainStill.move;
      const topY = main.y - 250;
      const sideY = main.y - 130;
      plats = [
        mainStill,
        { x: main.x + 85, y: sideY, w: 230, h: 18, oneWay: true },
        { x: main.x + main.w - 315, y: sideY, w: 230, h: 18, oneWay: true },
        { x: main.x + (main.w - 230) / 2, y: topY, w: 230, h: 18, oneWay: true },
      ];
    } else if (form === "smallbattle") {
      // N-STAGEFORM-SB: 小戦場の足場にする。ステージ自体が小戦場なら
      // 既に同じ足場のため何も変わらない。別ステージの場合は足場だけ
      // 小戦場に置き換える (背景は元のステージのまま)。
      const sb = fighterGetStage("smallbattle");
      plats = (sb && Array.isArray(sb.platforms) ? sb.platforms : stage.platforms).map((p) => ({ ...p }));
    } else {
      return;
    }
    state.platforms = plats.map((p) => ({ ...p }));
    state.basePlatforms = plats.map((p) => ({ ...p }));
    // S-2911-NEW209: ギミック全除去 (smallbattle は対象外)。変形は
    // transformDisabled で確実に止める (skyline はハザードOFFでも変形が
    // 続く例外があり、basePlatforms も差し替え済みのため不一致検出では
    // 止まらない)。
    if (form === "omega" || form === "battlefield" || form === "nogimmick") {
      state.hazardsOn = false;
      state.transformDisabled = true;
      state.transformForm = null;
      state.windDir = 0;
      state.balloons = [];
    }
  }

  // オンライン対戦の結果を GameResult に書き込む (勝者 win / 敗者 loss、両切断は draw)。
  // P0-H: reason も記録する。"disconnect" は切断した側 (敗者) の行だけに付き、
  // 勝者の行は "opponent-left" になる (相手が切断したため勝った)。
  // "disconnect-both" は両行に付くが、ペナルティの集計では数えない。
  // N-GRACE10-EXEMPT: 試合開始 10 秒以内の切断免除は撤廃した (本家にない
  // xcord 独自仕様だったため)。切断・退出は開始からの経過時間に関わらず
  // ペナルティの対象になる (切断ペナルティの段階表 N-ESC は残す)。
  // サーバー再起動による切断は、インメモリの試合ごと消えて fighterEndMatch が
  // 走らないため、そもそも行が作られず数えられない (自動的に除外される)。
  async function recordFighterResults(match, winner, reason, griefBySlot) {
    try {
      const rows = [];
      // N-FFA-ONLINE: 切断したスロットの集合で判定する (1v1 では従来の loserSlot と同一)。
      // 切断時刻が残っているスロット = 自分で切断・退出した側。
      const discSlots = (match.disconnectStartedAt || []).map((t, i) => (t > 0 ? i : -1)).filter((i) => i >= 0);
      // N-TEAM-WIN: チーム戦では勝敗をチーム単位で決める (fighterUpdateRatings と同じ定義)。
      const winningTeam = match.teamMode && winner > 0 && match.state && match.state.fighters && match.state.fighters[winner - 1]
        ? (match.state.fighters[winner - 1].team ?? -1)
        : -1;
      const teamOfSlot = (slotIdx) => (match.teamMode && match.state && match.state.fighters && match.state.fighters[slotIdx]
        ? (match.state.fighters[slotIdx].team ?? -1) : -1);
      for (let slot = 0; slot < match.players.length; slot++) {
        const p = match.players[slot];
        // opponentId は勝者がいれば勝者、なければ最初の他人 (1v1 では従来通り相手)。
        // N-TEAM-WIN: opponentId は相手チームのメンバーを優先する (チーム戦)。
        const other = (winningTeam >= 0
          ? match.players.find((q, i) => q && q.userId && i !== slot && teamOfSlot(i) !== teamOfSlot(slot) && teamOfSlot(i) >= 0)
          : null)
          || match.players.find((q, i) => q && q.userId && i !== slot && (winner <= 0 || i + 1 === winner))
          || match.players.find((q, i) => q && q.userId && i !== slot);
        if (!p || !p.userId) continue;
        const isWinnerSlot = winningTeam >= 0 ? teamOfSlot(slot) === winningTeam : winner === slot + 1;
        const result = winner === 0 ? "draw" : isWinnerSlot ? "win" : "loss";
        // score は PostgreSQL bigint (int64)。NaN/Infinity/巨大値が混ざると
        // Prisma 変換で createMany 全体が落ちるため、有限値へ丸めて上限で止める。
        const dealtRaw = match.state && match.state.fighters && match.state.fighters[slot]
          ? Number(match.state.fighters[slot].dealt || 0) : 0;
        const dealt = Number.isFinite(dealtRaw)
          ? Math.max(0, Math.min(9_000_000_000_000_000_000, Math.round(dealtRaw))) : 0;
        let rowReason = reason || "ko";
        if (reason === "disconnect") {
          // N-GRACE10-EXEMPT: 開始からの経過時間に関わらず、切断した側は
          // "disconnect" (ペナルティ対象)、勝った側は "opponent-left"。
          rowReason = discSlots.includes(slot) ? "disconnect" : "opponent-left";
        }
        // R-P1-5: 明示的な退出も切断ペナルティの対象にする (負け逃げ防止。
        // 本家は途中退出も切断と同じ扱い)。対戦中 (fighting) の退出のみ対象で、
        // 一時停止中 (相手が既に切断済み) の退出は対象外。fighterLeaveMatch が
        // fighting 時の退出だけ時刻 (discAt) を残してある。
        // N-GRACE10-EXEMPT: 開始 10 秒以内の退出も対象にする (免除なし)。
        if (reason === "opponent-left" && discSlots.includes(slot) && (match.disconnectStartedAt[slot] || 0) > 0) {
          rowReason = "disconnect";
        }
        // N-2306-NEW8: CPU 代打のまま終わったスロットは切断扱いにする
        // (試合が KO で終わっても、切断した側のペナルティは残す。復帰して
        // CPU が外れたスロットは対象外)。
        if (discSlots.includes(slot) && match.cpuSlots && match.cpuSlots[slot]) {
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

  // N-2806-NEW3: アリーナのティックレート (SmashWiki「Battle Arena」
  // 9.0.0 節: 4人以下は 60Hz、5人以上は 30Hz)。
  // xcord のシミュレーションは 120Hz 固定のまま変えない (120Hz 前提で
  // 調整された物理・ヒットラグ・入力解決の決定論を壊すため)。
  // 人数で切り替えるのは配信 (スナップショット) の間隔だけ:
  // 4人以下は 2 ティックごと (≒60Hz)、5人以上は 4 ティックごと
  // (≒30Hz、従来通り)。観戦フィードは配信の半分のレートを保つ
  // (従来 80ms ゲート ≒12.5Hz = 配信 30Hz の半分。4人以下は 40ms)。
  // 人数はリングの参加人数 (match.players の非 null 数) で数える。
  function fighterBroadcastEvery(match) {
    const n = match.players ? match.players.filter((p) => p).length : 2;
    return n <= 4 ? 2 : 4;
  }
  function fighterSpecGateMs(match) {
    const n = match.players ? match.players.filter((p) => p).length : 2;
    return n <= 4 ? 40 : 80;
  }

  function fighterStartLoop(match) {
    // N-REPLAY-ONL2-S1: オンライン対戦の入力を記録する (fighter:replay 用)。
    // エンジンの既定は recording: false のままにする。2215 提案の通り既定を
    // !training に変えると、fix-check の match() ヘルパーが作る試合の
    // カウントダウン 385F 分まで記録されて §58A が 2件壊れる (len=505)。
    // サーバー側でだけ有効化すれば同じ効果が得られ、テスト・ローカル対戦は変わらない。
    if (match.state && !match.state.training) match.state.recording = true;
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
      // N-BGM2-2: アリーナ式レディアップ (コード対戦 15秒・クイックプレイ 10秒)。
      // readyDeadline が残っている間は、全員が準備完了するか期限切れまで
      // シミュレーションを進めない (カウントダウンも進まない)。解除時に fighter:ready-done を送る。
      if (match.readyDeadline) {
        const allReady = match.players.every((p, i) => !p || (match.readyAt && match.readyAt[i]));
        if (Date.now() >= match.readyDeadline || allReady) {
          // N-2806-NEW1: 期限切れで未準備者がいる場合 (アリーナのみ)。
          // 未準備者を待機列の最後尾へ送り、待機列先頭をリングに入れる
          // (本家 Battle Arena 通り)。クイックプレイ・コード対戦は
          // 待機列がないため従来通りそのまま開始する。
          if (!allReady && match.arena) {
            if (!match._readyExpiryRunning) {
              match._readyExpiryRunning = true;
              fighterArenaReadyExpiry(match).catch((e) => {
                process.stderr.write("[error] fighterArenaReadyExpiry failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
              }).finally(() => { match._readyExpiryRunning = false; });
            }
            match.accMs = 0;
            return;
          }
          match.readyDeadline = 0;
          io.to("fighter:" + match.id).emit("fighter:ready-done", { matchId: match.id });
        } else {
          match.accMs = 0;
          return;
        }
      }
      // N-ARENA: シミュレーション＋配信の計測開始 (fighter:debug-stats 用 EMA)。
      const tickStart = performance.now();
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
      // リプレイ記録 (138) は入力の連続ランごとに1行にする
      // (2人対戦は {a, b, n}、3人以上は {inputs, n} の形)。
      let runIns = null, runN = 0;
      const flushRun = () => {
        if (runN > 0 && match.state.recording) {
          if (match.players.length === 2) {
            match.state.replayFrames.push({ a: { ...runIns[0] }, b: { ...runIns[1] }, n: runN });
          } else {
            match.state.replayFrames.push({ inputs: runIns.map((inp) => ({ ...inp })), n: runN });
          }
        }
        runN = 0;
      };
      while (match.accMs >= stepMs && steps < 6 && !match.state.over) {
        match.accMs -= stepMs;
        // P0-D: ステップ N (= simTick+1) ではティック N-D の入力を適用する。
        const targetTick = (match.simTick || 0) + 1 - (match.delayFrames || FIGHTER_DELAY_MIN);
        // N-FFA-ONLINE: 全スロット分の入力を解決する (1v1 では従来通り 2 人)。
        const ins = [];
        for (let s = 0; s < match.players.length; s++) ins.push(fighterResolveInput(match, s, targetTick));
        fighterTickOnce(match.state, ins);
        match.simTick = (match.simTick || 0) + 1;
        steps += 1;
        // リプレイ記録は 2〜8 人対戦 (練習モードは recording が false のため記録しない)。
        // ランはスロットごとの参照一致で判定する (fighterResolveInput が
        // 同じ入力オブジェクトを使い回すため。2人版と同じ考え方)。
        if (runN > 0 && runIns && runIns.length === ins.length && runIns.every((r, i) => r === ins[i])) runN += 1;
        else { flushRun(); runIns = ins; runN = 1; }
      }
      flushRun();
      match.lastActive = now;
      match.tickCount = (match.tickCount || 0) + 1;
      // N-2806-NEW3: スナップショットの配信間隔は人数で切り替える
      // (4人以下は 2 ティックごと ≒60Hz、5人以上は 4 ティックごと
      // ≒30Hz。sim は 120Hz 固定のまま)。
      if (match.tickCount % fighterBroadcastEvery(match) === 0) fighterBroadcast(match);
      // N-ARENA: 観戦スナップショットは 80ms ゲート (約12.5Hz)。観戦者がいて
      // 対戦中のときだけ、1回組み立てて観戦専用ルームへ送る (対戦者向け
      // fighter:state 30Hz とは別経路。シミュレーションは回さない)。
      if (match.spectators && match.spectators.length > 0 && match.status === "fighting") {
        const nowMs = Date.now();
        // N-2806-NEW3: 観戦フィードの間隔も人数で切り替える
        // (4人以下は 40ms、5人以上は 80ms = 従来通り)。
        if (nowMs - (match.specLastSentAt || 0) >= fighterSpecGateMs(match)) {
          const specStart = performance.now();
          const snap = fighterBuildSpecSnapshot(match);
          match.specLastSentAt = nowMs;
          match.specEmits = (match.specEmits || 0) + 1;
          try { io.to("fighter-spec:" + match.id).emit("fighter:spec-state", snap); } catch { /* noop */ }
          const specMs = performance.now() - specStart;
          match.specEmitMs = match.specEmitMs ? match.specEmitMs * 0.9 + specMs * 0.1 : specMs;
        }
      }
      if (match.state.over) {
        fighterBroadcast(match);
        // 時間切れの勝敗は reason "timeout" で送る (エンジンの timeoutWin フラグで判定)。
        fighterEndMatch(match, match.state.winner, match.state.timeoutWin ? "timeout" : "ko");
      }
      // N-ARENA: 1インターバル分の処理時間 EMA (fighter:debug-stats 用)。
      const tickMs = performance.now() - tickStart;
      match.tickTimeMs = match.tickTimeMs ? match.tickTimeMs * 0.9 + tickMs * 0.1 : tickMs;
    }, 8);
    if (match.interval.unref) match.interval.unref();
  }

  // N-FFA-ONLINE: 1人が抜けた後の共通処理 (明示退出・切断タイマー切れ・復元猶予切れ)。
  // goneSlot のファイターを脱落扱い (stocks=0・eliminated) にする。
  // 残りが 1 人ならその勝ちで終え、0 人 (全員切断) なら引き分けで終える。
  // 2 人以上残れば試合は続く (止まっていたら再開する)。
  // 1v1 では従来の挙動と等価 (退出→相手の勝ち、両切断→引き分け)。
  function fighterAfterFighterGone(match, goneSlot, reason) {
    if (!match || match.status === "over") return;
    // O-NEW134: 脱落扱いに書き換える前に切断時点の状態を刻む
    // (書き換え後だと常に loserEliminated になってしまう)。
    fighterRecordDisconnect(match, goneSlot);
    const f = match.state && match.state.fighters && match.state.fighters[goneSlot];
    if (f) { f.stocks = 0; f.eliminated = true; }
    const liveFighters = (match.state && match.state.fighters ? match.state.fighters : [])
      .map((ff, i) => ({ ff, i }))
      .filter(({ ff }) => ff && !ff.eliminated && (ff.stocks || 0) > 0);
    const liveSockets = match.players.filter((p) => p && p.socketId);
    // O-COOP / N-TEAM-WIN: チーム戦で片方のチームが全滅したら、残ったチームの
    // 勝ちで決着する (本家: チーム戦は片チーム全滅で決着)。エンジンの KO 決着は
    // 「残り1人」基準のため、2人残る同チーム同士では決着せず、放置すると
    // タイムアップまで止まる。協力試合では 1人の退出で片チーム全滅になるため、
    // ここで決着させる。なお通常 KO による全滅 (エンジン内) は別途エンジン側の
    // 対応が必要 (残課題として報告に記録)。
    if (match.teamMode && match.state && match.state.fighters) {
      const liveTeams = new Set();
      for (const ff of match.state.fighters) {
        if (ff && !ff.eliminated && (ff.stocks || 0) > 0 && ff.team >= 0) liveTeams.add(ff.team);
      }
      if (liveTeams.size === 1) {
        const winFighter = match.state.fighters.find((ff) => ff && !ff.eliminated && (ff.stocks || 0) > 0);
        if (winFighter) { fighterEndMatch(match, winFighter.id, reason); return; }
      }
    }
    if (reason === "opponent-left") {
      if (liveFighters.length === 1) {
        fighterEndMatch(match, liveFighters[0].i + 1, "opponent-left");
        return;
      }
      if (liveFighters.length === 0) {
        fighterEndMatch(match, 0, "opponent-left");
        return;
      }
      // 2 人以上残る: 残りに抜けたことを知らせ、止まっていたら再開する。
      // O-NEW216: 外すのは抜けた人の切断ポーズ原因だけ (ユーザーポーズ
      // が残れば止まったまま)。明示退出でも原因が残っていれば外す。
      if (liveSockets.length > 0) fighterReleaseDisconnectPause(match, [goneSlot]);
      io.to("fighter:" + match.id).emit("fighter:player-left", { matchId: match.id, slot: goneSlot + 1 });
      return;
    }
    // reason === "disconnect": 切断タイマー切れ。
    if (liveSockets.length === 0) {
      fighterEndMatch(match, 0, "disconnect-both");
      return;
    }
    if (liveFighters.length <= 1) {
      fighterEndMatch(match, liveFighters.length === 1 ? liveFighters[0].i + 1 : 0, "disconnect");
      return;
    }
    if (liveSockets.length > 0) fighterReleaseDisconnectPause(match, [goneSlot]); // O-NEW216
  }

  // ソケットが対戦から抜ける。reason: "leave" (明示) / "disconnect" (切断)。
  // - 待機中: 作成者の明示 leave でのみ部屋を消す (切断は 5 分の掃除に任せ、復帰できる)。
  // - 対戦中: 明示 leave は即不戦敗。切断は 10 秒の猶予を置き、復帰しなければ不戦敗。
  // RT-P1-2: ロビーの参加者一覧を全員へ送る共通ヘルパー。
  // ペイロードは参加時の emit (fighter:join 内) と同一にすること。
  // (players はスロット順、空きは null。O-NEW107: teamAttack も載せる。)
  function fighterEmitLobby(match) {
    if (!match) return;
    // O-NEW111: ロビー参加者一覧にもチーム色を載せる (バッジ表示用)。
    const payload = { matchId: match.id, players: match.players.map((p, i) => (p ? { slot: p.slot, name: p.name, userId: p.userId, team: Array.isArray(match.teams) ? (match.teams[i] ?? -1) : -1 } : null)), maxPlayers: match.players.length, stageMode: fighterSanitizeStageMode(match.stageMode), teamMode: !!match.teamMode, teamAttack: !!match.teamAttack, staminaHp: match.staminaHp ?? match.state?.staminaHp ?? 0, fsMeterOn: !!match.fsMeterOn, launchRate: match.launchRate ?? match.state?.launchRate ?? 1, hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true, spectatorCount: fighterSpectatorList(match).length, spectators: fighterSpectatorList(match).map((s) => ({ userId: s.userId, name: s.name })), pendingSpectators: (Array.isArray(match.pendingSpectators) ? match.pendingSpectators : []).map((s) => ({ userId: s.userId, name: s.name })) };
    try {
      io.to("fighter:" + match.id).emit("fighter:lobby", payload);
    } catch { /* noop */ }
    // N-2306-NEW1/7: 待機列・観戦待ちの人にもロビーを直接送る
    // (fighter: ルームにいないため、ルーム送信だけでは届かない)。
    const ids = new Set();
    if (Array.isArray(match.waitingQueue)) for (const q of match.waitingQueue) if (q.socketId) ids.add(q.socketId);
    if (Array.isArray(match.pendingSpectators)) for (const q of match.pendingSpectators) if (q.socketId) ids.add(q.socketId);
    for (const id of ids) {
      try { io.to(id).emit("fighter:lobby", payload); } catch { /* noop */ }
    }
  }

  // NEW-C (1506フォローアップ): アリーナのステージ決定の共通解決
  // (fighterBeginMatch とリマッチで共用。重複実装しないこと)。
  // stageMode の値域は fighterSanitizeStageMode と同じ7値:
  // choice = 各参加者の希望 (stagePicks) からランダム / random = 全ステージ
  // からランダム / random-bf = 戦場化でランダム / random-omega = 終点化で
  // ランダム / random-bf-omega = 戦場化・終点化のどちらかでランダム。
  // R-1906-NEW6: in-order = 決まった順番 (FIGHTER_STAGES の並び順) で回す /
  // take-turns = 参加者の希望 (stagePicks) を参加順に交代で使う。
  // 「固定ステージ」に相当する独立値は無く、非ランダム系は choice のみ
  // (各自で選ぶ。実質その場で選んだステージになる)。
  // choice で希望が無ければ現在のステージのまま。
  // in-order / take-turns の進行カウンタ (stageOrderIdx / stageTurnIdx) は
  // 試合開始のたびに進む (旧スナップショットからの復元では 0 から始まる)。
  function fighterResolveArenaStage(match) {
    const stageMode = fighterSanitizeStageMode(match.stageMode);
    let stageId = match.stageId;
    let stageForm = "random";
    if (stageMode === "choice") {
      const picks = fighterCurrentStagePicks(match); // O-NEW203: 現在の参加者の希望だけ
      if (picks.length > 0) stageId = picks[Math.floor(Math.random() * picks.length)];
    } else if (stageMode === "in-order") {
      // R-1906-NEW6: 順番に (FIGHTER_STAGES の並び順で回す。
      // Battlefield & Ω は random-bf-omega が既に担っているため新設しない)。
      stageId = FIGHTER_STAGES[(match.stageOrderIdx ?? 0) % FIGHTER_STAGES.length].id;
      match.stageOrderIdx = (match.stageOrderIdx ?? 0) + 1;
    } else if (stageMode === "take-turns") {
      // R-1906-NEW6: 交代で (参加者の希望 stagePicks を参加順に交代で使う。
      // 希望が無ければ現在のステージのまま)。
      const picks = fighterCurrentStagePicks(match); // O-NEW203: 現在の参加者の希望だけ
      if (picks.length > 0) {
        stageId = picks[(match.stageTurnIdx ?? 0) % picks.length];
        match.stageTurnIdx = (match.stageTurnIdx ?? 0) + 1;
      }
    } else {
      stageId = FIGHTER_STAGES[Math.floor(Math.random() * FIGHTER_STAGES.length)].id;
      if (stageMode === "random-bf") stageForm = "battlefield";
      else if (stageMode === "random-omega") stageForm = "omega";
      else if (stageMode === "random-bf-omega") stageForm = Math.random() < 0.5 ? "battlefield" : "omega";
    }
    return { stageId, stageForm: fighterSanitizeStageForm(stageForm) };
  }
  // NEW-C: リマッチでステージを選び直すかどうか。choice (各自で選ぶ) は
  // 非ランダム系として選び直さず、従来通り同じステージのままにする。
  // R-1906-NEW6: in-order / take-turns も選び直す (決まった順番・交代で進む)。
  function fighterIsArenaRandomStageMode(match) {
    const stageMode = fighterSanitizeStageMode(match.stageMode);
    return stageMode === "random" || stageMode === "random-bf" || stageMode === "random-omega" || stageMode === "random-bf-omega" || stageMode === "in-order" || stageMode === "take-turns";
  }

  // 2026-11-27 クイックプレイのカウントダウン同期 (VS画面ラウンドの申し送り):
  // fighter:start と同時にカウントダウン (3.2秒) が走ると、VS画面のフレーム
  // 読み込み待ち (クイックプレイ上限 8秒) の間にカウントダウンを見逃し、試合
  // 開始直後の最大 ~4.8秒を操作できない。コード対戦と同じレディアップゲート
  // (fighterStartLoop 内の readyDeadline チェック) を付け、全員の
  // fighter:ready (フレーム読み込み完了の合図) か期限切れまでシミュレーション
  // を進めない。期限はクライアントの VS上限 8秒＋余裕でクイックプレイ 10秒、
  // コード対戦は従来通り 15秒。readyAt は毎回 0 に戻す (リマッチで前試合の
  // 完了が残っているとゲートが即開いてしまうため)。
  // クイックプレイでは fighter:ready-wait を送らない (アリーナ式の待機表示・
  // 辞退ボタンはコード対戦専用のため。送ると「15秒」表記や辞退時の待機戻りが
  // クイックプレイに合わない)。ready-wait 無しでも fighterStartLoop のゲート
  // は readyDeadline + readyAt だけで動く。
  function fighterSetReadyGate(match) {
    const deadlineMs = match.quickplay ? 10000 : 15000;
    match.readyDeadline = Date.now() + deadlineMs;
    match.readyAt = Array.from({ length: match.players.length }, () => 0);
    if (!match.quickplay) {
      io.to("fighter:" + match.id).emit("fighter:ready-wait", { matchId: match.id, deadline: match.readyDeadline, arena: !!match.arena, ready: match.players.map((p, i) => !p || !!(match.readyAt && match.readyAt[i])) });
    }
  }

  // N-ARENA: 試合開始の共通処理 (fighter:join の満員時と fighter:arena-start
  // で共用。ステージ決定・fighter:start 送信・15秒レディアップ・ループ開始)。
  function fighterBeginMatch(match) {
        fighterApplyPendingArenaRules(match); // O-NEW165: 次の試合から適用
        // O-NEW160: 協力かどうかは現在のスロット構成から決める (参加側協力・
        // 協力者退出後の単独参加のどちらでもずれない)。
        match.coop = match.players.some((p, i) => p && match.players.some((q, j) => j > i && q && q.userId === p.userId));
        match.endInfo = null; match.desyncFaultSlot = -1; // O-NEW176/185: 前試合の終了情報を残さない
        match.disconnectInfos = []; // O-NEW134: 新しい試合の切断記録は振り出し
        match.tauntSent = {}; // O-NEW133
        fighterResetPauseCauses(match); // O-NEW216: 前試合のポーズ原因を残さない
        match.status = "fighting";
        match.lastActive = Date.now();
        // P0-H: 試合開始時刻を残す (N-GRACE10-EXEMPT: 10秒免除は撤廃したため
        // ペナルティ判定には使わない。放置・緊急ルールの基準時刻として残す)。
        match.fightStartedAt = Date.now();
        // P-D2: 開始直後の状態を保存する (開始直後の再起動にも備える)。
        fighterPersistMatch(match);
        match.tickHistory = [];
        // N-HOSTSTAGE: 本家アリーナ通り、ホストのステージ決め打ちはしない。
        // 開始時に種別で決める: choice = 各参加者の希望 (stagePicks) から
        // ランダム / random = 全ステージからランダム / random-bf = 戦場化で
        // ランダム / random-omega = 終点化でランダム / random-bf-omega =
        // 戦場化・終点化のどちらかでランダム。決まったステージ・形式は
        // fighter:start で全員に送る。解決は NEW-C の共通ヘルパー
        // fighterResolveArenaStage (リマッチと共用)。
        const stageMode = fighterSanitizeStageMode(match.stageMode);
        const resolvedStage = fighterResolveArenaStage(match);
        const startStageId = resolvedStage.stageId;
        const stageForm = resolvedStage.stageForm;
        if (startStageId !== match.stageId) {
          // ステージが変わる場合は試合状態を作り直す (スポーン位置・
          // ブラストゾーン・Steve の地形などがステージ依存のため。クイック
          // プレイの resolvedStage と同じ作り直し)。名前・キャラ・チームは
          // 引き継ぐ (試合開始前でダメージはまだ無い)。
          const stocks0 = match.state.fighters[0] ? match.state.fighters[0].stocks : 3;
          const timeLimit0 = match.state.timeLimit ?? 0;
          // S-2911-NEW154: タイム戦 (前試合の state から引く)。
          const timeBattle0 = match.timeBattle ?? match.state?.timeBattle ?? false;
          const staminaHp0 = match.staminaHp ?? match.state.staminaHp ?? 0;
          const tapJump0 = match.tapJump ?? match.state.tapJump ?? true;
          const stickSensitivity0 = match.stickSensitivity ?? match.state.stickSensitivity ?? 1;
          const abSmash0 = match.abSmash ?? match.state.abSmash ?? false;
          match.stageId = startStageId;
          if (match.players.length === 2) {
            match.state = fighterCreateMatchState({
              stageId: startStageId, stocks: stocks0, timeLimit: timeLimit0, timeBattle: timeBattle0, staminaHp: staminaHp0, tapJump: tapJump0, stickSensitivity: stickSensitivity0, abSmash: abSmash0, fsMeterOn: !!match.fsMeterOn, itemsOn: !!match.itemsOn, teamMode: !!match.teamMode, teamAttack: !!match.teamAttack,
              launchRate: match.launchRate ?? match.state?.launchRate ?? 1, hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true,
              handicaps: match.handicaps, underdogBoost: !!match.underdogBoost,
              p1Name: match.players[0] ? match.players[0].name : "プレイヤー1", p2Name: match.players[1] ? match.players[1].name : "プレイヤー2",
              p1Char: match.state.fighters[0] ? match.state.fighters[0].charId : "mario", p2Char: match.state.fighters[1] ? match.state.fighters[1].charId : "link",
              p1Ctl: match.players[0]?.ctl, p2Ctl: match.players[1]?.ctl,
            });
          } else {
            const ffaPlayers = match.state.fighters.map((f, i) => ({
              name: match.players[i] ? match.players[i].name : "対戦相手",
              charId: f ? f.charId : "link",
              team: Array.isArray(match.teams) ? (match.teams[i] ?? -1) : (f ? (f.team ?? -1) : -1),
              ...fighterCtlSpread(match, i),
            }));
            match.state = fighterCreateMatchState({
              stageId: startStageId, stocks: stocks0, timeLimit: timeLimit0, timeBattle: timeBattle0, staminaHp: staminaHp0, tapJump: tapJump0, stickSensitivity: stickSensitivity0, abSmash: abSmash0, fsMeterOn: !!match.fsMeterOn, itemsOn: !!match.itemsOn, teamMode: !!match.teamMode, teamAttack: !!match.teamAttack,
              launchRate: match.launchRate ?? match.state?.launchRate ?? 1, hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true,
              handicaps: match.handicaps, underdogBoost: !!match.underdogBoost,
              players: ffaPlayers,
            });
          }
        }
        // O-NEW112: 開始時の保険。ステージ据え置きで状態を作り直さない
        // 場合、参加・昇格の作り直しで消えた開始%がそのまま始まって
        // いたため、全スロットへハンデを再適用する (「設定」なので
        // ステージ変更で作り直した場合も同じ値で二重適用にならない)。
        // 呼び出し元は全件開始遷移のみ (fighter:join 満員時・
        // fighter:arena-start (waiting 限定)・レディ期限切れでリングが
        // 埋まったときの始め直し。レディ待機中はシミュレーションが
        // 進まないためダメージは開始%のまま)。リマッチ・再入場は
        // ここを通らない。スーパーサドンデス (全員300%) では触らない。
        if (match.state && !match.state.superSudden && Array.isArray(match.state.fighters)) {
          for (let i = 0; i < match.state.fighters.length; i++) fighterApplyHandicap(match, i);
        }
        // O-NEW107/109: ステージ据え置きで作り直さない場合も、味方攻撃と
        // 各自の操作設定を現在の state へ反映する (ルール変更・参加直後)。
        if (match.state) {
          match.state.teamAttack = !!match.teamAttack;
          if (Array.isArray(match.state.fighters)) {
            for (let i = 0; i < match.state.fighters.length; i++) fighterApplyCtlToFighter(match, i);
          }
        }
        match.stageForm = stageForm;
        // N-STAGEFORM: 開始時に決まった形式をエンジンに適用する (戦場化・
        // 終点化の足場反映。クイックプレイと同じ fighterApplyStageForm)。
        fighterApplyStageForm(match.state, startStageId, stageForm);
        // P-D2: 決まったステージ・形式を保存し直す (開始直前の保存は決まる前の
        // ステージだったため)。
        fighterPersistMatch(match);
        // N-FFA-ONLINE: 全員へ fighter:start を送る (1v1 では従来通り 2 通)。
        // O-COOP-2: 協力試合ではソケットごとに 1 回だけ送る (2スロット分を
        // 2 回送ると後の方が mySlot を上書きしてしまう)。coopSlot は相方の
        // スロット (クイックプレイの協力と同じ形。you=1 なら coopSlot=2)。
        const emittedSockets = new Set();
        for (let s = 0; s < match.players.length; s++) {
          const pp = match.players[s];
          if (!pp || !pp.socketId) continue;
          if (match.coop && emittedSockets.has(pp.socketId)) continue;
          emittedSockets.add(pp.socketId);
          const coopSlot = match.coop ? match.players.findIndex((q, qi) => qi !== s && q && q.socketId === pp.socketId) + 1 : 0;
          const opponents = match.players.filter((q, qi) => q && qi !== s).map((q) => ({ name: q.name, userId: q.userId, slot: q.slot }));
          io.to(pp.socketId).emit("fighter:start", { matchId: match.id, stageId: startStageId, stageForm, you: s + 1, opponentName: opponents[0] ? opponents[0].name : "対戦相手", opponentId: opponents[0] ? opponents[0].userId : null, opponents, playerCount: match.players.length, colors: match.colors ?? [0, 0], fsMeterOn: !!match.fsMeterOn, itemsOn: !!match.itemsOn, teamMode: !!match.teamMode, teamAttack: !!match.teamAttack, launchRate: match.launchRate ?? match.state?.launchRate ?? 1, hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true, teams: Array.isArray(match.teams) ? [...match.teams] : null, stageMode, pausing: match.pausing !== false, ...(match.coop && coopSlot > 0 ? { coop: true, coopSlot } : {}) });
        }
        // N-BGM2-2: アリーナ式レディアップ (本家 SmashWiki「Battle Arena」:
        // 開始時に全員へ 15 秒の準備時間)。fighter:start は送り済みで、
        // クライアントは fighter:ready を返す。全員そろうか 15 秒経てば
        // fighterStartLoop のゲート (P6) が開く。共通ヘルパー
        // fighterSetReadyGate に集約 (クイックプレイは 10秒・ready-wait 無し)。
        fighterSetReadyGate(match);
        fighterStartLoop(match);
        fighterStartNetLoop(match);
        fighterBroadcast(match);
        // N-2306-NEW7: 次の試合が始まったら、待機していた観戦希望者を
        // 観戦者にする (試合中の入室は次試合まで待たせる)。
        fighterPromotePendingSpectators(match);
        // N-2811-NEW5: 試合開始の自動ログ (本家「Battle Arena」6.0.0:
        // "The battle has started")。終了ログ (fighterEndMatch) と同じ
        // kind "battle"・同じ「第N試合:」形式。レディアップ期限切れで
        // fighterBeginMatch が同じ試合で2回呼ばれることがあるため、
        // 試合番号ごとの重複防止フラグ (arenaLogBattleNo) を付ける。
        if (match.arena) {
          const battleNo = (match.arenaBattles || 0) + 1;
          if (match.arenaLogBattleNo !== battleNo) {
            match.arenaLogBattleNo = battleNo;
            fighterArenaLogPush(match, "battle", `第${battleNo}試合: 対戦開始`);
          }
        }
    return { startStageId, stageForm };
  }

  function fighterLeaveMatch(socket, match, reason) {
    const slot = match.players.findIndex((p) => p && p.userId === socket.data.userId);
    if (slot < 0) return;
    const player = match.players[slot];
    // O-NEW162: 再接続で差し替わった旧ソケットの切断/退出は、現行スロットを
    // 消したり試合を止めたりしない。旧ソケット側の紐付けだけ掃除する。
    if (player.socketId && player.socketId !== socket.id) {
      if (socket.data.fighterMatchId === match.id) socket.data.fighterMatchId = null;
      try { socket.leave("fighter:" + match.id); } catch { /* noop */ }
      return;
    }
    if (player.socketId === socket.id) player.socketId = null;
    // O-COOP: 同じソケットのもう1スロット (相方)。協力試合でのみ存在する
    // (相方の socketId が残ると切断・再接続の紐付けがずれるため、ここで一緒に消す)。
    const coopSlot = match.players.findIndex((p, idx) => idx !== slot && p && p.userId === socket.data.userId);
    if (coopSlot >= 0 && match.players[coopSlot] && match.players[coopSlot].socketId === socket.id) match.players[coopSlot].socketId = null;
    if (socket.data.fighterMatchId === match.id) socket.data.fighterMatchId = null;
    try { socket.leave("fighter:" + match.id); } catch { /* noop */ }
    match.lastActive = Date.now();
    if (match.status === "waiting") {
      // RT-P1-2 (a): 作成者が抜けたら部屋が消えることを残りメンバーへ
      // 知らせてから消す (cleanup は Map から消すだけで emit しない)。
      // (1v1 待機中は作成者しかいないため、emit は誰にも届かないが無害。)
      if (reason === "leave" && slot === 0) {
        try { io.to("fighter:" + match.id).emit("fighter:room-closed", { matchId: match.id, reason: "creator-left" }); } catch { /* noop */ }
        fighterCleanup(match);
      }
      else if (reason === "leave") {
        // N-FFA-ONLINE: 作成者以外が待機中に抜けたらスロットを空ける
        // (部屋は残る。次に入る人がそのスロットを使う)。
        // 1v1 の待機部屋は作成者しかいないため、ここは乱闘のときだけ通る。
        match.players[slot] = null;
        if (match.colors) match.colors[slot] = 0;
        const st = match.state;
        if (st && st.fighters && st.fighters[slot]) {
          const stage = fighterGetStage(match.stageId);
          const spawn = (st.matchSpawns && st.matchSpawns[slot]) || stage.spawns[slot] || stage.spawns[0];
          const mainPlat = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
          const mainCx = mainPlat ? mainPlat.x + mainPlat.w / 2 : stage.width / 2;
          st.fighters[slot] = fighterCreateFighter(slot + 1, "対戦相手", spawn, spawn.x < mainCx ? 1 : -1, st.fighters[slot].stocks, "link", match.staminaHp ?? st.staminaHp ?? 0);
        }
        // O-NEW167: 協力の相方スロットも一緒に空ける (幽霊スロット防止)。
        if (coopSlot >= 0) {
          match.players[coopSlot] = null;
          if (match.colors) match.colors[coopSlot] = 0;
          if (st && st.fighters && st.fighters[coopSlot]) {
            st.fighters[coopSlot] = fighterCreateFighter(coopSlot + 1, "対戦相手", (st.matchSpawns && st.matchSpawns[coopSlot]) || fighterGetStage(match.stageId).spawns[coopSlot] || fighterGetStage(match.stageId).spawns[0], 1, st.fighters[coopSlot].stocks, "link", match.staminaHp ?? st.staminaHp ?? 0);
          }
        }
        // RT-P1-2 (b): 残りメンバーへ空いたスロットを知らせる。
        // N-2306-NEW4: 待機列の先頭を空きスロットへ入れる。
        fighterArenaPromoteQueueToSlot(match, slot);
        if (coopSlot >= 0) fighterArenaPromoteQueueToSlot(match, coopSlot);
        fighterEmitLobby(match);
      }
      // RT-P1-2 (c): 待機中の切断は即スロット空け＋ lobby 通知する。
      // 対戦中の 30 秒猶予 (FIGHTER_DISCONNECT_GRACE_MS) は進行中の試合を
      // 守るためのもので、待機中の部屋には不要。切れた本人が戻れば
      // fighter:join で最初の空きスロットに入り直せる (再参加経路の
      // existingSlot 復帰は使えなくなるが、charId / stageId / team は
      // join 時に送り直されるため復元される。スロット番号は変わりうる)。
      // 作成者 (slot 0) の切断でも部屋は残す。slot 0 に次に入った人が
      // 事実上の作成者になる (離脱時の部屋消去は slot 0 で判定するため)。
      else if (reason === "disconnect") {
        match.players[slot] = null;
        if (match.colors) match.colors[slot] = 0;
        const st = match.state;
        if (st && st.fighters && st.fighters[slot]) {
          const stage = fighterGetStage(match.stageId);
          const spawn = (st.matchSpawns && st.matchSpawns[slot]) || stage.spawns[slot] || stage.spawns[0];
          const mainPlat = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
          const mainCx = mainPlat ? mainPlat.x + mainPlat.w / 2 : stage.width / 2;
          st.fighters[slot] = fighterCreateFighter(slot + 1, "対戦相手", spawn, spawn.x < mainCx ? 1 : -1, st.fighters[slot].stocks, "link", match.staminaHp ?? st.staminaHp ?? 0);
        }
        // O-COOP: 相方スロットも同じ扱いにする (同じ端末のため)。
        if (coopSlot >= 0) {
          match.players[coopSlot] = null;
          if (match.colors) match.colors[coopSlot] = 0;
          if (st && st.fighters && st.fighters[coopSlot]) {
            st.fighters[coopSlot] = fighterCreateFighter(coopSlot + 1, "対戦相手", (st.matchSpawns && st.matchSpawns[coopSlot]) || fighterGetStage(match.stageId).spawns[coopSlot] || fighterGetStage(match.stageId).spawns[0], 1, st.fighters[coopSlot].stocks, "link", match.staminaHp ?? st.staminaHp ?? 0);
          }
        }
        // N-2306-NEW4: 待機列の先頭を空きスロットへ入れる。
        // O-NEW173: 協力の待機中切断でも相方スロット分まで昇格させる
        // (明示退出 O-NEW167 と同型。従来は相方が空いたままだった)。
        fighterArenaPromoteQueueToSlot(match, slot);
        if (coopSlot >= 0) fighterArenaPromoteQueueToSlot(match, coopSlot);
        fighterEmitLobby(match);
      }
      // O-NEW203: 待機中の退出・切断で空いたスロットの人のステージ希望は
      // 外す (昇格した待機者の希望は残る)。
      fighterPruneStagePicks(match);
      // O-NEW175: 待機中の離脱でメンバーでなくなったらボイスも外す。
      fighterArenaVoiceRemoveSocket(match, socket.id, reason === "disconnect");
      return;
    }
    if (match.status !== "fighting" && match.status !== "paused") {
      // O-REM1: 試合終了後 (over) に抜けた場合も、残った側へ知らせる。
      // リマッチ待ちの相手が無言で抜けても、待ち表示が残り続けないようにする。
      // (抜けたソケットは既に room から出ているため、届くのは残った側だけ)。
      if (match.status === "over") {
        io.to("fighter:" + match.id).emit("fighter:opponent-left", { matchId: match.id });
      }
      // O-NEW175: 明示退出・切断ではボイス在籍も外す (スロット自体は
      // 終了済み試合に残るためメンバー判定では外れない)。
      if (reason === "leave" || reason === "disconnect") fighterArenaVoiceRemoveSocket(match, socket.id, true);
      return;
    }
    // N-READY-LEAVE-1: レディアップ待機中 (readyDeadline が残っている間) の
    // 明示の退出は「辞退」として扱う。本家 Battle Arena 通り、辞退は敗北・
    // 切断ペナルティの対象外で、試合は終了せず部屋へ戻る。FFA では抜けた
    // スロットを空ける (待機中の leave と同じ扱い)。切断は別経路
    // (一時停止＋30秒グレース) のためここは reason === "leave" のみ。
    // 新規ソケットイベントは無し。残りメンバーへは既存の fighter:ready-done
    // (待機表示を消す) と fighter:lobby (参加者一覧の更新) で知らせる。
    // 期限切れ後 (readyDeadline が 0) は試合開始済みのため従来通り敗北扱い。
    if (reason === "leave" && match.readyDeadline && Date.now() < match.readyDeadline) {
      // 抜けたスロットを空ける (待機中の leave と同じ形)。
      match.players[slot] = null;
      if (match.colors) match.colors[slot] = 0;
      const st = match.state;
      if (st && st.fighters && st.fighters[slot]) {
        const stage = fighterGetStage(match.stageId);
        const spawn = (st.matchSpawns && st.matchSpawns[slot]) || stage.spawns[slot] || stage.spawns[0];
        const mainPlat = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
        const mainCx = mainPlat ? mainPlat.x + mainPlat.w / 2 : stage.width / 2;
        st.fighters[slot] = fighterCreateFighter(slot + 1, "対戦相手", spawn, spawn.x < mainCx ? 1 : -1, st.fighters[slot].stocks, "link", match.staminaHp ?? st.staminaHp ?? 0);
      }
      // O-COOP: 同じソケットのもう1スロット (相方) も一緒に空ける。
      if (coopSlot >= 0) {
        match.players[coopSlot] = null;
        if (match.colors) match.colors[coopSlot] = 0;
        if (st && st.fighters && st.fighters[coopSlot]) {
          st.fighters[coopSlot] = fighterCreateFighter(coopSlot + 1, "対戦相手", (st.matchSpawns && st.matchSpawns[coopSlot]) || fighterGetStage(match.stageId).spawns[coopSlot] || fighterGetStage(match.stageId).spawns[0], 1, st.fighters[coopSlot].stocks, "link", match.staminaHp ?? st.staminaHp ?? 0);
        }
      }
      // 空けたスロットの入力・切断タイマー・放置基準を片付ける
      // (次に入る人が fresh になるように)。
      if (match.inputs) {
        match.inputs[slot] = { ...FIGHTER_EMPTY_INPUT };
        if (coopSlot >= 0) match.inputs[coopSlot] = { ...FIGHTER_EMPTY_INPUT };
      }
      if (match.disconnectTimers) {
        if (match.disconnectTimers[slot]) { clearTimeout(match.disconnectTimers[slot]); match.disconnectTimers[slot] = null; }
        if (coopSlot >= 0 && match.disconnectTimers[coopSlot]) { clearTimeout(match.disconnectTimers[coopSlot]); match.disconnectTimers[coopSlot] = null; }
      }
      if (match.hasPressed) {
        match.hasPressed[slot] = false;
        if (coopSlot >= 0) match.hasPressed[coopSlot] = false;
      }
      if (match.lastNonEmptyInputAt) {
        match.lastNonEmptyInputAt[slot] = Date.now();
        if (coopSlot >= 0) match.lastNonEmptyInputAt[coopSlot] = Date.now();
      }
      // 試合を待機状態へ戻す。disconnectStartedAt は立てない (敗北・
      // ペナルティの対象外)。readyAt は全て 0 に戻し、次に部屋が埋まった
      // ときのレディアップが fresh になるようにする。
      match.readyDeadline = 0;
      match.readyAt = Array.from({ length: match.players.length }, () => 0);
      match.status = "waiting";
      match.lastActive = Date.now();
      try { io.to("fighter:" + match.id).emit("fighter:ready-done", { matchId: match.id }); } catch { /* noop */ }
      // N-2306-NEW4: 待機列の先頭を空きスロットへ入れる。
      // O-NEW173: レディアップ辞退でも協力の相方スロット分まで昇格させる。
      fighterArenaPromoteQueueToSlot(match, slot);
      if (coopSlot >= 0) fighterArenaPromoteQueueToSlot(match, coopSlot);
      // O-NEW175: 辞退でメンバーでなくなったらボイスも外す。
      fighterArenaVoiceRemoveSocket(match, socket.id, false);
      fighterEmitLobby(match);
      return;
    }
    if (reason === "leave") {
      // R-P1-5: 明示的な退出の時刻を残す (開始 10 秒以内の退出はペナルティ
      // 対象外にするための判定に使う。切断と同じ扱い)。対戦中 (fighting)
      // の退出だけ残し、一時停止中 (相手が既に切断済み) の退出は残さない。
      if (match.status === "fighting") {
        if (!match.disconnectStartedAt) match.disconnectStartedAt = Array.from({ length: match.players.length }, () => 0);
        match.disconnectStartedAt[slot] = Date.now();
        if (coopSlot >= 0) match.disconnectStartedAt[coopSlot] = Date.now();
      }
      // O-NEW175: 対戦中の明示退出でもボイス在籍を外す。
      fighterArenaVoiceRemoveSocket(match, socket.id, true);
      // N-FFA-ONLINE: 抜けた側を脱落扱いにし、残り人数で続行・決着を決める
      // (1v1 では従来通り相手の勝ち)。
      fighterAfterFighterGone(match, slot, "opponent-left");
      // O-COOP: 相方のファイターも一緒に脱落させる (同じ端末のため)。
      if (coopSlot >= 0) fighterAfterFighterGone(match, coopSlot, "opponent-left");
      return;
    }
    // N-2806-NEW4: ホストのパケット途絶 (切断) でアリーナを閉鎖する
    // (本家 11.0.0: ホストのパケットが途絶えるとアリーナ自体が
    // 閉鎖される)。明示の leave ではなく切断のみ。対戦中
    // (fighting/paused) のみ。待機中は従来通り (部屋は残る)。
    // Socket.IO の切断はハートビート途絶で検知されるため、
    // ここに来た時点でホストはしばらく無応答だったことになる。
    if (match.arena && (match.status === "fighting" || match.status === "paused")) {
      const hostId = match.hostUserId || (match.players[0] ? match.players[0].userId : null);
      if (hostId && hostId === socket.data.userId) {
        try { fighterEmitToArenaMembers(match, "fighter:room-closed", { matchId: match.id, reason: "host-disconnected" }); } catch { /* noop */ }
        fighterCleanup(match);
        return;
      }
    }
    // O-NEW175: 切断したソケットのボイス在籍は残さない (再接続時は
    // クライアントが入り直す。切断ハンドラ側の掃除と二重でも無害)。
    fighterArenaVoiceRemoveSocket(match, socket.id, true);
    if (match.disconnectTimers[slot]) clearTimeout(match.disconnectTimers[slot]);
    // P0-H: 切断が起きた時刻を残す (recordFighterResults が切断した側を
    // 判別するのに使う。N-GRACE10-EXEMPT: 10秒免除は撤廃したため時刻の
    // 差し引きには使わない)。
    if (!match.disconnectStartedAt) match.disconnectStartedAt = Array.from({ length: match.players.length }, () => 0);
    match.disconnectStartedAt[slot] = Date.now();
    if (coopSlot >= 0) match.disconnectStartedAt[coopSlot] = Date.now();
    // P0-4: 切断中は試合を一時停止する (ティックは status !== "fighting" で止まる)。
    // 切れた側の最後の入力が押されっぱなしになるのも防ぐため入力を空にする。
    // O-NEW216: ユーザーポーズ中でも切断原因を積んで通知する (従来は
    // status==="fighting" のときだけだったため、CPU代打再開時に
    // ポーズメニューが固着した)。
    // O-NEW220: 脱落済みスロットの切断では試合を止めない (FFAで残りの
    // 対戦を凍結しない)。相方が生きていれば相方分だけ止める。
    {
      const fighterAlive = (idx) => {
        const f = match.state && match.state.fighters ? match.state.fighters[idx] : null;
        return !f || (!f.eliminated && (f.stocks || 0) > 0);
      };
      const pauseSlots = [slot, ...(coopSlot >= 0 ? [coopSlot] : [])].filter(fighterAlive);
      if (match.status === "fighting" && pauseSlots.length > 0) {
        // O-GRIEF: 一時停止中の時間は放置に数えない (停止直前までを確定させる)。
        fighterSnapshotGriefIdle(match);
      }
      const causes = fighterDisconnectPausedSlots(match);
      for (const idx of pauseSlots) if (!causes.includes(idx)) causes.push(idx);
      fighterSyncPauseStatus(match);
      match.inputs[slot] = { ...FIGHTER_EMPTY_INPUT };
      if (coopSlot >= 0) match.inputs[coopSlot] = { ...FIGHTER_EMPTY_INPUT };
      if (pauseSlots.length > 0) {
        io.to("fighter:" + match.id).emit("fighter:opponent-disconnected", { matchId: match.id, slot: slot + 1 });
      }
    }
    // P-D2: 一時停止した試合をすぐ保存する (再起動しても復元できるように)。
    fighterPersistMatch(match);
    match.disconnectTimers[slot] = setTimeout(() => {
      match.disconnectTimers[slot] = null;
      const p = match.players[slot];
      if (!p || p.socketId) return;
      if (match.status !== "fighting" && match.status !== "paused") return;
      // N-2306-NEW8: CPU 代打が入っているスロットは脱落させない
      // (代打が試合を続ける)。人間が誰も残らなければ引き分けで終える。
      if (match.cpuSlots && match.cpuSlots[slot]) {
        const anyHuman = match.players.some((q) => q && q.socketId);
        if (!anyHuman) fighterEndMatch(match, 0, "disconnect-both");
        return;
      }
      // N-FFA-ONLINE: 切断猶予切れも共通処理へ (1v1 では従来通り)。
      fighterAfterFighterGone(match, slot, "disconnect");
    }, FIGHTER_DISCONNECT_GRACE_MS);
    if (match.disconnectTimers[slot].unref) match.disconnectTimers[slot].unref();
    // O-COOP: 相方スロットも同じ猶予で脱落タイマーを付ける (同じ端末のため)。
    if (coopSlot >= 0) {
      if (match.disconnectTimers[coopSlot]) clearTimeout(match.disconnectTimers[coopSlot]);
      match.disconnectTimers[coopSlot] = setTimeout(() => {
        match.disconnectTimers[coopSlot] = null;
        const p = match.players[coopSlot];
        if (!p || p.socketId) return;
        if (match.status !== "fighting" && match.status !== "paused") return;
        // N-2306-NEW8: CPU 代打が入っているスロットは脱落させない。
        if (match.cpuSlots && match.cpuSlots[coopSlot]) {
          const anyHuman = match.players.some((q) => q && q.socketId);
          if (!anyHuman) fighterEndMatch(match, 0, "disconnect-both");
          return;
        }
        fighterAfterFighterGone(match, coopSlot, "disconnect");
      }, FIGHTER_DISCONNECT_GRACE_MS);
      if (match.disconnectTimers[coopSlot].unref) match.disconnectTimers[coopSlot].unref();
    }
    // N-2306-NEW8: 切断者の CPU 交代 (本家「Quickplay」: 切断者の代わりに
    // CPU が入るまで「数秒」かかる。その間は試合を止めたままにする)。
    // 3秒経っても戻らなければ CPU が代打で操作し、試合を再開する。
    // O-NEW220: 脱落済みスロットにCPU代打は付けない (代打が脱落済み
    // ファイターを操作する意味がなく、敗北上書きの材料にもなる)。
    {
      const fighterAlive2 = (idx) => {
        const f = match.state && match.state.fighters ? match.state.fighters[idx] : null;
        return !f || (!f.eliminated && (f.stocks || 0) > 0);
      };
      if (fighterAlive2(slot)) fighterScheduleCpuTakeover(match, slot);
      if (coopSlot >= 0 && fighterAlive2(coopSlot)) fighterScheduleCpuTakeover(match, coopSlot);
    }
  }

  // N-FFA-UI: 3〜4人乱闘のリマッチ (B9)。2人専用の再構築とは別経路にする
  // (2人経路の rematchRequests [null, null]・loserSlot 0/1・other 固定は
  // そのまま残し、FFA だけこちらで扱う)。全員が申し込み (request) または
  // 承諾 (accept) を出したら同じ部屋で作り直す。敗者のカウンターピックは
  // なし (FFA に「敗者」はないため同じステージ)。キャラ変え再戦はコード
  // 対戦のみ (クイックプレイは本家通り不可)。
  async function fighterRematchFfa(socket, match, slot, payload, reply) {
    const n = match.players.length;
    const fromName = socket.data.displayName || "相手";
    // O-NEW176: 終了処理の確定前はリマッチ受付不可。
    if (match.status === "over" && (match._endPending || !match.endInfo)) return reply({ ok: false, error: "not-over" });
    // P1-4: エリート対戦・出入りではリマッチ不可 (本家 v4.0.0〜。2人経路と同じ)。
    if (match.rematchAllowed === false) return reply({ ok: false, error: "elite-no-rematch" });
    // NEW-2: リマッチ期限切れは拒否する。
    if (match.status === "over" && match.endInfo && match.endInfo.rematchExpiresAt && Date.now() > match.endInfo.rematchExpiresAt) return reply({ ok: false, error: "rematch-expired" });
    // 既に再戦済み (直近 10 秒以内の二重承諾) は成功扱いにする。
    if (match.status === "fighting" && match.rematchAt && Date.now() - match.rematchAt < 10000) {
      return reply({ ok: true, rematched: true });
    }
    if (match.status !== "over") return reply({ ok: false, error: "not-over" });
    // 断り: 申し込み済みの全員へ断りを送り、申し込みを消す。
    if (payload && payload.accept === false) {
      if (!match.rematchRequests) match.rematchRequests = Array.from({ length: n }, () => null);
      // O-NEW159: 申し込みが無いのに辞退通知だけ送ることはできない。
      if (!match.rematchRequests.some((r, s) => s !== slot && r)) return reply({ ok: false, error: "no-rematch-request" });
      for (let s = 0; s < n; s++) {
        if (s === slot) continue;
        const p = match.players[s];
        if (match.rematchRequests[s] && p && p.socketId) io.to(p.socketId).emit("fighter:rematch-declined", { matchId: match.id, fromName });
      }
      match.rematchRequests = Array.from({ length: n }, () => null);
      return reply({ ok: true, declined: true });
    }
    // 申し込み・承諾を保存する (クイックプレイでは指名・キャラ変更は無視)。
    // FFA は同じステージで再戦するため stageId は保存しない。
    const reqChangeChar = !match.quickplay && payload?.changeChar === true;
    const reqCharId = !match.quickplay && typeof payload?.charId === "string" && Object.hasOwn(FIGHTER_CHARACTERS, payload.charId) ? payload.charId : null;
    const reqColor = fighterColorOf(payload);
    if (!match.rematchRequests) match.rematchRequests = Array.from({ length: n }, () => null);
    // O-NEW167: 協力 (同一ユーザー2スロット) は相方分も申し込み済みにする。
    // O-NEW190: 相方スロットは本人の希望で上書きしない。相方用の希望
    // (coopCharId / coopColor) が送られたときだけそれを使い、無ければ
    // 現在の相方キャラ・色を保持する。
    const reqCoopCharId = !match.quickplay && typeof payload?.coopCharId === "string" && Object.hasOwn(FIGHTER_CHARACTERS, payload.coopCharId) ? payload.coopCharId : null;
    const reqCoopColor = typeof payload?.coopColor === "number" && Number.isFinite(payload.coopColor)
      ? Math.max(0, Math.min(7, Math.floor(payload.coopColor))) : null;
    match.players.forEach((p, s) => {
      if (s === slot) {
        match.rematchRequests[s] = { stageId: null, changeChar: reqChangeChar, charId: reqCharId, color: reqColor };
      } else if (p && p.userId === socket.data.userId) {
        const curCharId = match.state && match.state.fighters && match.state.fighters[s] ? match.state.fighters[s].charId : null;
        const curColor = Array.isArray(match.colors) && typeof match.colors[s] === "number" ? match.colors[s] : 0;
        match.rematchRequests[s] = {
          stageId: null,
          changeChar: !!reqCoopCharId,
          charId: reqCoopCharId || curCharId,
          color: reqCoopColor !== null ? reqCoopColor : curColor,
        };
      }
    });
    // 全員分そろったか (自分を含む全スロットが申し込み済み)。
    // N-FFA-REMATCH-1: 試合終了後に抜けたプレイヤー (socketId が null) の
    // スロットは除外する。除外しないと rematchRequests が null のままに
    // なり、allIn が永遠に false で残り全員が 180 秒間リマッチ不能になる。
    // 除外した先の opponent-gone チェックで即エラーが返る (2人経路と同じ扱い)。
    const allIn = match.players.every((p, s) => !p || !p.socketId || match.rematchRequests[s]);
    if (!allIn) {
      // まだそろわない: 申し込み済みでない他の全員へ申し込みを送る。
      match.lastActive = Date.now();
      for (let s = 0; s < n; s++) {
        if (s === slot) continue;
        const p = match.players[s];
        if (!p || !p.socketId) continue;
        if (match.rematchRequests[s]) continue;
        io.to(p.socketId).emit("fighter:rematch-request", {
          matchId: match.id, fromName,
          ...(reqChangeChar ? { changeChar: true } : {}),
          ...(reqCharId ? { charId: reqCharId } : {}),
        });
      }
      return reply({ ok: true, requested: true });
    }
    // 全員そろった: 生きているソケットが全員分あるか確認する。
    for (let s = 0; s < n; s++) {
      const p = match.players[s];
      if (!p || !p.socketId || !io.sockets.sockets.get(p.socketId)) return reply({ ok: false, error: "opponent-gone" });
    }
    // O-NEW186: 開始前に全参加者の利用停止ゲートを確認する (操作者本人
    // だけでは、停止中の相手が承諾経由で開始できてしまう)。
    for (const uid of [...new Set(match.players.filter((p) => p && p.userId).map((p) => p.userId))]) {
      if (uid === socket.data.userId) continue; // 本人はハンドラ先頭で確認済み
      const g = await fighterCheckPlayGate(uid);
      if (g.blocked) return reply({ ok: false, error: "opponent-suspended" });
      // await 中に終了状態が変わっていたら開始しない。
      if (match.status !== "over" || match._endPending) return reply({ ok: false, error: "not-over" });
    }
    fighterApplyPendingArenaRules(match); // O-NEW165
    // 再構築: 同じ部屋・同じルールで作り直す。
    // N-0706-NEW2: クイックプレイ乱闘のリマッチは優先ルールでステージを選び直す
    // (コード対戦は従来通り同じステージ)。
    // NEW-C (1506フォローアップ): アリーナのランダム系 (random / random-bf /
    // random-omega / random-bf-omega) もリマッチで選び直す (fighterBeginMatch
    // と同じ共通解決 fighterResolveArenaStage)。choice (各自で選ぶ) は
    // 従来通り同じステージ。コード対戦は対象外 (同じステージ維持)。
    if (match.quickplay) {
      const rs = fighterPickQuickplayRematchStage(match);
      match.stageId = rs.stageId;
      match.stageForm = rs.stageForm;
    } else if (match.arena && fighterIsArenaRandomStageMode(match)) {
      const rs = fighterResolveArenaStage(match);
      match.stageId = rs.stageId;
      match.stageForm = rs.stageForm;
    }
    const savedReq = match.rematchRequests;
    const stocks = typeof match.stocks === "number" ? match.stocks : 3;
    const timeLimit = typeof match.timeLimit === "number" ? match.timeLimit : (match.state.timeLimit ?? 0);
    // S-2911-NEW154: タイム戦 (リマッチも最初のルールで再戦する)。
    const timeBattle = match.timeBattle ?? match.state?.timeBattle ?? false;
    const staminaHp = typeof match.staminaHp === "number" ? match.staminaHp : (match.state.staminaHp ?? 0);
    const tapJump = typeof match.tapJump === "boolean" ? match.tapJump : (match.state.tapJump ?? true);
    const stickSensitivity = typeof match.stickSensitivity === "number" ? match.stickSensitivity : (match.state.stickSensitivity ?? 1);
    const abSmash = typeof match.abSmash === "boolean" ? match.abSmash : (match.state.abSmash ?? false);
    const newChars = match.players.map((p, s) => {
      if (savedReq[s] && savedReq[s].changeChar && savedReq[s].charId && Object.hasOwn(FIGHTER_CHARACTERS, savedReq[s].charId)) return savedReq[s].charId;
      return match.state.fighters[s] ? match.state.fighters[s].charId : "mario";
    });
    match.state = fighterCreateMatchState({
      stageId: match.stageId,
      players: match.players.map((p, s) => ({ name: p ? p.name : `プレイヤー${s + 1}`, charId: newChars[s], team: Array.isArray(match.teams) ? match.teams[s] : -1, ...fighterCtlSpread(match, s) })),
      stocks, timeLimit, timeBattle, staminaHp, tapJump, stickSensitivity, abSmash,
      fsMeterOn: !!match.fsMeterOn, itemsOn: !!match.itemsOn, teamMode: !!match.teamMode, teamAttack: !!match.teamAttack,
      launchRate: match.launchRate ?? match.state?.launchRate ?? 1, hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true,
      handicaps: match.handicaps, underdogBoost: !!match.underdogBoost,
    });
    // N-STAGEFORM: クイックプレイの形式を再戦にも引き継ぐ。
    fighterApplyStageForm(match.state, match.stageId, match.stageForm);
    match.status = "fighting";
    match.rematchAt = Date.now();
    match.endInfo = null; match.desyncFaultSlot = -1; // O-NEW176/185: 前試合の終了情報を残さない
    // 196F: リマッチのカラー。申し込み・承諾で送られた色があれば採用し、
    // なければ前試合の色を維持する。
    if (!match.colors) match.colors = Array.from({ length: n }, () => 0);
    for (let s = 0; s < n; s++) {
      const req = savedReq[s];
      if (req && typeof req.color === "number") match.colors[s] = Math.max(0, Math.min(7, Math.floor(req.color)));
    }
    // P1-3: 申し込み条件は使い切ったので消す (次の試合のリマッチ用に fresh にする)。
    match.rematchRequests = Array.from({ length: n }, () => null);
    match.inputs = Array.from({ length: n }, () => ({ ...FIGHTER_EMPTY_INPUT }));
    match.seqs = Array.from({ length: n }, () => 0);
    match.tickCount = 0;
    // P0-I: リマッチで simTick・キュー・accMs を初期化する
    // (D・RTT は同じ回線・同じ相手のため引き継ぐ)。
    match.simTick = 0;
    match.accMs = 0;
    // V-2417-NEW1: 新しい試合のためポーズの状態を振り出しに戻す。
    if (match.pauseTimer) { clearTimeout(match.pauseTimer); match.pauseTimer = null; }
    match.pauseCount = [0, 0];
    match.pauseTick = -1;
    match.pauseUntilMs = 0;
    match.userPausedBy = null; match.disconnectPausedSlots = []; // O-NEW216
    match.inputQueue = Array.from({ length: n }, () => []);
    match.lastApplied = Array.from({ length: n }, () => ({ ...FIGHTER_EMPTY_INPUT }));
    match.dropCount = Array.from({ length: n }, () => 0);
    match.dropAt = Array.from({ length: n }, () => []);
    match.hasTickedInput = Array.from({ length: n }, () => false);
    match.fightStartedAt = Date.now();
    match.disconnectStartedAt = Array.from({ length: n }, () => 0);
    // N-2306-NEW8: CPU 代打も新しい試合で振り出しに戻す。
    match.cpuSlots = Array.from({ length: n }, () => false);
    match.disconnectInfos = []; // O-NEW134
    match.tauntSent = {}; // O-NEW133
    // O-GRIEF: 新しい試合のため放置の履歴を振り出しに戻す。
    match.lastNonEmptyInputAt = Array.from({ length: n }, () => Date.now());
    match.maxIdleMs = Array.from({ length: n }, () => 0);
    match.tickHistory = [];
    match.lastActive = Date.now();
    for (let s = 0; s < n; s++) {
      if (match.disconnectTimers[s]) { clearTimeout(match.disconnectTimers[s]); match.disconnectTimers[s] = null; }
      // N-2306-NEW8: CPU 交代タイマーも片付ける。
      if (match.cpuTakeoverTimers && match.cpuTakeoverTimers[s]) { clearTimeout(match.cpuTakeoverTimers[s]); match.cpuTakeoverTimers[s] = null; }
    }
    // O-NEW168: 協力リマッチでも fighterBeginMatch と同じくソケットごとに
    // 1通だけ送り、coop/coopSlot を載せる。従来は全スロットへ送って
    // coop が無く、2通目で mySlot が相方に上書きされ相方が操作不能だった。
    match.coop = match.players.some((p, i) => p && match.players.some((q, j) => j > i && q && q.userId === p.userId));
    const rematchEmittedSockets = new Set();
    for (let s = 0; s < n; s++) {
      const p = match.players[s];
      if (!p || !p.socketId) continue;
      if (match.coop && rematchEmittedSockets.has(p.socketId)) continue;
      rematchEmittedSockets.add(p.socketId);
      const coopSlot = match.coop ? match.players.findIndex((q, qi) => qi !== s && q && q.socketId === p.socketId) + 1 : 0;
      const opponents = [];
      for (let j = 0; j < n; j++) {
        if (j === s) continue;
        const op = match.players[j];
        if (op) opponents.push({ name: op.name, userId: op.userId, slot: j + 1 });
      }
      io.to(p.socketId).emit("fighter:start", {
        matchId: match.id, stageId: match.stageId, stageForm: fighterSanitizeStageForm(match.stageForm),
        you: s + 1, opponentName: opponents[0] ? opponents[0].name : "対戦相手",
        opponentId: opponents[0] ? opponents[0].userId : null, opponents,
        playerCount: n, quickplay: !!match.quickplay, elite: !!match.elite, qpMode: match.qpMode === "time" ? "time" : "stock",
        colors: match.colors ?? Array.from({ length: n }, () => 0),
        fsMeterOn: !!match.fsMeterOn, itemsOn: !!match.itemsOn,
        teamMode: !!match.teamMode, teamAttack: !!match.teamAttack, teams: Array.isArray(match.teams) ? [...match.teams] : null,
        launchRate: match.launchRate ?? match.state?.launchRate ?? 1, hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true,
        stageMode: fighterSanitizeStageMode(match.stageMode), pausing: match.pausing !== false,
        ...(match.coop && coopSlot > 0 ? { coop: true, coopSlot } : {}),
      });
    }
    // 2026-11-27: リマッチも VS画面を経るためカウントダウン同期のゲートを付ける
    // (fighterSetReadyGate: クイックプレイ 10秒・コード対戦 15秒)。
    fighterSetReadyGate(match);
    fighterStartLoop(match);
    fighterStartNetLoop(match);
    fighterBroadcast(match);
    // N-2306-NEW7: 次の試合が始まったら、待機していた観戦希望者を観戦者にする。
    fighterPromotePendingSpectators(match);
    return reply({ ok: true, rematched: true });
  }

  // 5 分間動きのない対戦 (待機中・終了後) を掃除する。
  setInterval(() => {
    const now = Date.now();
    for (const match of [...fighterMatches.values()]) {
      // O-NEW172/170: 切断猶予を過ぎた待機列・観戦者・観戦待ちを外す
      // (復元直後の登録も disconnectedAt から同じ猶予で数える)。
      {
        let graceChanged = false;
        const expired = (e) => e && e.disconnectedAt && now - e.disconnectedAt >= FIGHTER_ARENA_QUEUE_GRACE_MS
          && !(e.socketId && io.sockets.sockets.get(e.socketId));
        if (Array.isArray(match.waitingQueue) && match.waitingQueue.some(expired)) {
          match.waitingQueue = match.waitingQueue.filter((q) => !expired(q));
          graceChanged = true;
        }
        if (Array.isArray(match.spectators) && match.spectators.some(expired)) {
          match.spectators = match.spectators.filter((sp) => !expired(sp));
          graceChanged = true;
        }
        if (Array.isArray(match.pendingSpectators) && match.pendingSpectators.some(expired)) {
          match.pendingSpectators = match.pendingSpectators.filter((sp) => !expired(sp));
          graceChanged = true;
        }
        if (graceChanged) {
          fighterEmitArenaUpdate(match);
          // 猶予切れで先頭が空いたら待機中の空きスロットへ昇格させる。
          if (match.status === "waiting") {
            match.players.forEach((pp, i) => { if (!pp) fighterArenaPromoteQueueToSlot(match, i); });
          }
        }
      }
      const idleMs = now - match.lastActive;
      // R-P1-6: 終了後の試合はリマッチ待ちのため 180 秒保持する
      // (FIGHTER_REMATCH_TTL_MS。旧 60 秒では結果画面で考える間に消えた)。
      if (match.status === "over" ? idleMs > FIGHTER_REMATCH_TTL_MS : idleMs > FIGHTER_IDLE_MS) {
        // RT-P1-2 (a'): 待機中の部屋が 5 分掃除で消えるときも、残りメンバーへ
        // 知らせる (終了後の掃除には送らない。結果画面と混同させないため)。
        if (match.status === "waiting") {
          try { io.to("fighter:" + match.id).emit("fighter:room-closed", { matchId: match.id, reason: "idle-timeout" }); } catch { /* noop */ }
        }
        fighterCleanup(match);
      }
    }
    // P-D2: 古い永続化スナップショットを掃除する (復元期限切れ)。
    if (prisma && prisma.fighterMatchSnapshot) {
      prisma.fighterMatchSnapshot.deleteMany({ where: { updatedAt: { lt: new Date(now - FIGHTER_PERSIST_RESTORE_TTL_MS) } } }).catch(() => {});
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


// ============================================================================
// テトリス・オンライン対戦 (B班 2026-12-07)
// 契約: ~/workspace/xcord-impl/tetris-online-contract.md (暫定 v1)
// - 試合はインメモリのみで管理する。サーバー再起動・デプロイで全試合・
//   待機キュー・部屋は消える。DB への永続化はしない (復元なし)。
// - 既存の fighter:* ハンドラは書き換えていない。tetris:* はこのブロックと
//   io.on("connection") 内の末尾 (disconnect の直前) にだけ追加してある。
// - 対戦結果の保存はサーバーでは行わない。tetris:result を受けた各クライ
//   アントが既存の reportGameResult("tetris", ...) で /api/games/results
//   へ送る (既存 GameResult 流用・マイグレーションなし)。
// ============================================================================
const TETRIS_PROTOCOL_VERSION = 1;
const TETRIS_CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // fighter と同じ (0/O・1/I 除外)
const TETRIS_GARBAGE_DELAY_MS = 600; // ガベージ到着までの遅延 (契約 §4)
const TETRIS_DISCONNECT_GRACE_MS = 8000; // 切断時の再接続猶予 (2026-12-17: モバイル回線の瞬断で負けにしないため3秒→8秒)
const TETRIS_STATE_TIMEOUT_MS = 25 * 1000; // 接続中なのにスナップショットが止まった側を負けにするまでの時間
const TETRIS_STATE_MIN_INTERVAL_MS = 100; // スナップショット中継は 10Hz 上限
const TETRIS_GARBAGE_MIN_INTERVAL_MS = 120; // ガベージ受理の最小間隔
const TETRIS_MAX_SCORE = 100_000_000; // /api/games/results の tetris 上限と同じ (2026-12-09: 旧 10_000_000 では正規のマラソン記録が弾かれていたため引き上げ)
const TETRIS_FINISHED_TTL_MS = 10 * 60 * 1000; // 終了済み試合の保持 (再戦用)
const TETRIS_WAITING_TTL_MS = 60 * 60 * 1000; // 誰も来ない部屋の保持

// ---- テトリス戦闘力 (2026-12-14、ゲスト対応 2026-12-15) ----
// オンライン対戦 (クイックマッチ・部屋・招待・リマッチ) が対象で、
// ゲストが絡んでもフリー対戦にしない。Elo 方式・シーズンなし。
// 表示定義は src/lib/tetrisRank.ts と揃えること。
const TETRIS_RATING_INITIAL = 1500;
const TETRIS_RATING_MIN = 100;
const TETRIS_RATING_MAX = 4000;
const TETRIS_PROVISIONAL_GAMES = 10; // 認定戦 (K が大きい)
// ゲスト戦の1日ゲイン上限は撤廃 (2026-12-16 ユーザー指示)。
// 勝てば上限なく戦闘力が上がる。同一相手減衰・新規ゲスト相手の
// 獲得減・8秒未満/無操作KO無効などの上限以外の対策は維持。
// 段位帯 (2026-12-18): 1800からVIP→魔境→神→桜井。表示側 tetrisRank.ts と一致させること。
const TETRIS_RANK_BANDS = [
  [3500, "桜井"], [3400, "神(3)"], [3300, "神(2)"],
  [3200, "神(1)"], [3100, "宇宙最強"], [3000, "地元最強"],
  [2900, "魔境卒業"], [2800, "魔境Lv.5"], [2700, "魔境Lv.4"],
  [2600, "魔境Lv.3"], [2500, "魔境Lv.2"], [2400, "魔境Lv.1"],
  [2300, "魔境まであと2-3勝"], [2200, "VIP街道爆進"], [2100, "一人前VIP"],
  [2000, "VIP不安定層"], [1900, "VIP入りたて"], [1800, "VIP"],
  [1700, "プラチナ"], [1500, "ゴールド"], [1300, "シルバー"],
  [1100, "ブロンズ"], [0, "アイアン"],
];
function tetrisRankName(rating) {
  for (const [min, name] of TETRIS_RANK_BANDS) if (rating >= min) return name;
  return "アイアン";
}
function tetrisEloExpected(ra, rb) {
  return 1 / (1 + Math.pow(10, (rb - ra) / 400));
}
// tetrisRatingK は src/lib/tetrisRatingMath.js から import (認定24/通常20/2100以上16)。
// 勝敗の増減を計算する純関数。winner/loser は { rating, wins, losses, streak }。
// - 開始8秒未満 (カウントダウン3秒込み) の決着は理由を問わず無効試合。
//   KO でも実プレイ5秒未満のトップアウトは意図的な自滅でしか起きない
//   (サブ垢で即死させて稼ぐ手口の封じ。事故・稼ぎ防止)。
// - 退出・切断勝ちは勝者の増加が半分、連勝ボーナスなし (敗者は通常通り減る)。
// - 同じ相手との連戦 (リマッチ＋30分以内の再マッチ) は増減が
//   1 → 0.8 → 0.65 → 0.5 → 0.4 倍に減衰する (サブ垢稼ぎ対策。
//   2026-12-17: 学校の友達同士の正常な連戦まで潰していたため緩和)。
// - 3連勝目から連勝ボーナス +2 ずつ (最大 +8)。KO勝ちのみ。
// - 格上撃破ボーナス: KOで格上に勝つと、戦闘力差の1%
//   (K=32換算で最大+2) が上乗せされる。格上の敗者も同じ分だけ余分に減る
//   (Kが違う場合は各自のKで換算)。退出・切断勝ちには付かない (稼ぎ防止)。
// - 格上相手の敗北保護: KOで格上に負けたとき、減少が
//   戦闘力差の1% (K=32換算で最大2) だけ軽くなる。退出・切断負けには付かない。
//   ただし KO 負けは最低でも K=32換算-5 下がる。
//   例 (K=32・初戦): 同格 +16/-16、100差格上撃破 +21、200差 +26、400差 +31。
//   逆に100差格上に負けたら -11、200差 -6、400差 -5。
// extraMult / winnerGainMult は旧・追加減衰用の引数 (互換のため残置)。
// 2026-12-17: ゲストと登録ユーザーで性能を変えない方針により、
// 新規ゲスト・同一IPによる勝者ゲイン減衰は廃止し、常に1で呼ぶ。
// 学校NATでは同一IPが正常な対戦でも一致するため、IPでは減衰しない。
// サブ垢稼ぎ対策は連戦減衰・無操作/短時間の無効試合・同一IPゲスト数上限で担う。
function tetrisComputeDeltas(winner, loser, reason, durationMs, rematchCount, extraMult, winnerGainMult) {
  if (durationMs < 8000) {
    return { voidMatch: true, voidReason: "short", winnerDelta: 0, loserDelta: 0, streakBonus: 0, upsetBonus: 0, protection: 0, comebackBonus: 0, returnBonus: 0, lossCushion: 0 };
  }
  const decayTable = [1, 0.8, 0.65, 0.5, 0.4];
  const mult = decayTable[Math.min(Math.max(0, rematchCount || 0), decayTable.length - 1)]
    * (typeof extraMult === "number" && extraMult > 0 && extraMult <= 1 ? extraMult : 1);
  const ew = tetrisEloExpected(winner.rating, loser.rating);
  const kw = tetrisRatingK(winner.wins + winner.losses, winner.rating);
  const kl = tetrisRatingK(loser.wins + loser.losses, loser.rating);
  let winnerDelta = Math.max(1, Math.round(kw * (1 - ew) * mult));
  let loserMagnitude = Math.max(1, Math.round(kl * (1 - ew) * mult)); // 敗者の期待勝率は 1-ew
  let streakBonus = 0;
  let upsetBonus = 0;
  let protection = 0;
  let comebackBonus = 0;
  let returnBonus = 0;
  let lossCushion = 0;
  const ratingDiff = loser.rating - winner.rating; // 正 = 勝者が格下 (格上撃破)
  if (reason === "ko") {
    // streak は符号付き (負 = 連敗中)。連勝数は正のときだけ数える。
    const streakAfter = (winner.streak || 0) > 0 ? winner.streak + 1 : 1;
    if (streakAfter >= 3) streakBonus = Math.round(Math.min(8, (streakAfter - 2) * 2) * mult);
    // 波 (2026-12-15、src/lib/ratingFun.ts と同式): 3連敗以上からの勝利は
    // 復活+4、歴代最高から150以上落ちた状態の勝利は復帰+3 (合計最大+6)。
    if ((winner.streak || 0) <= -3) comebackBonus = 4;
    if ((winner.peak || winner.rating) - winner.rating >= 150) returnBonus = 3;
    if (comebackBonus + returnBonus > 6) returnBonus = Math.max(0, 6 - comebackBonus);
    comebackBonus = Math.round(comebackBonus * mult);
    returnBonus = Math.round(returnBonus * mult);
    // 連敗の緩和: 3連敗目から減少を 2/4/6 軽くする。
    const lossStreakAfter = (loser.streak || 0) < 0 ? -loser.streak + 1 : 1;
    if (lossStreakAfter >= 3) {
      lossCushion = Math.min(6, (lossStreakAfter - 2) * 2);
    }
    if (ratingDiff > 0) {
      upsetBonus = Math.round(Math.min(2, ratingDiff * 0.01) * (kw / 32) * mult);
      loserMagnitude += Math.round(Math.min(2, ratingDiff * 0.01) * (kl / 32) * mult);
    } else if (ratingDiff < 0) {
      protection = Math.round(Math.min(2, -ratingDiff * 0.01) * (kl / 32) * mult);
    }
    // KO負けの下限: 最低でも K=32換算-5 (K・連戦減衰で比例)。
    // 保護・緩和はこの下限を割らない範囲でだけ効く (実効分だけ記録)。
    const lossFloor = Math.max(1, Math.round(5 * (kl / 32) * mult));
    let relief = Math.min(protection + lossCushion, Math.max(0, loserMagnitude - lossFloor));
    lossCushion = Math.max(0, relief - protection);
    protection = Math.min(protection, relief);
    loserMagnitude = Math.max(lossFloor, loserMagnitude - relief);
  } else {
    // 退出・切断勝ちは勝者の増加を半分にする。半減して 0 になっても
    // 勝ちは最低 +1 にする (格上すぎる勝利で 0 になる穴を防ぐ)。
    winnerDelta = Math.max(1, Math.floor(winnerDelta / 2));
  }
  // 敗北上限20 (Codex 2026-12-17)。反復切断の追加減点はこの後に乗る。
  loserMagnitude = capTetrisLoss(loserMagnitude);
  const gainMult = typeof winnerGainMult === "number" && winnerGainMult > 0 && winnerGainMult <= 1
    ? winnerGainMult : 1;
  const rawWinnerDelta = winnerDelta + streakBonus + upsetBonus + comebackBonus + returnBonus;
  return {
    voidMatch: false,
    winnerDelta: rawWinnerDelta > 0
      ? Math.max(1, Math.round(rawWinnerDelta * gainMult))
      : 0,
    loserDelta: -loserMagnitude,
    streakBonus: Math.round(streakBonus * gainMult),
    upsetBonus: Math.round(upsetBonus * gainMult),
    protection,
    comebackBonus: Math.round(comebackBonus * gainMult),
    returnBonus: Math.round(returnBonus * gainMult),
    lossCushion,
    winnerGainMult: gainMult,
  };
}
// 同一相手との連戦履歴 (サブ垢稼ぎ対策)。リマッチだけでなく、キューに
// 戻って同じ相手と再マッチした場合も減衰させる。30分窓・インメモリ
// (再起動でリセットされるが稼ぎ防止としては十分。fighter と同方式)。
const TETRIS_PAIR_WINDOW_MS = 30 * 60 * 1000;
const tetrisPairHistory = new Map(); // "公開ID|公開ID" (昇順) -> { count, lastAt }
function tetrisPairKey(a, b) {
  const pa = tetrisGuestPublicId(a);
  const pb = tetrisGuestPublicId(b);
  return pa < pb ? pa + "|" + pb : pb + "|" + pa;
}
function tetrisPairRecentCount(userA, userB, now) {
  const h = tetrisPairHistory.get(tetrisPairKey(userA, userB));
  if (!h || now - h.lastAt > TETRIS_PAIR_WINDOW_MS) return 0;
  return h.count;
}
function tetrisPairRecord(userA, userB, now) {
  const key = tetrisPairKey(userA, userB);
  const h = tetrisPairHistory.get(key);
  if (!h || now - h.lastAt > TETRIS_PAIR_WINDOW_MS) tetrisPairHistory.set(key, { count: 1, lastAt: now });
  else { h.count += 1; h.lastAt = now; }
  if (tetrisPairHistory.size > 5000) {
    for (const [k, v] of tetrisPairHistory) if (now - v.lastAt > TETRIS_PAIR_WINDOW_MS) tetrisPairHistory.delete(k);
  }
}
// 操作量の記録 (試合ごと)。moves は落下中ピースの横移動・回転の回数
// (スナップショットの active 変化から数える)、locks は固定報告の回数、
// states は受け取ったスナップショット数。どちらかが極端に動いていない
// 試合 (サブ垢を放置して勝つ/自滅させる) を無効にする判定に使う。
function tetrisNewActivity() {
  return { states: 0, moves: 0, locks: 0, prevActive: null };
}
// 極端な無操作か。誤判定を避けるため条件は厳しめ:
// 15秒以上 (カウントダウン込み)・スナップショット50件以上受けていて、
// ピースが4個以上固定されたのに横移動・回転が合計2回以下。
// 普通に遊べば数秒でこの回数を超える。旧クライアント等で
// スナップショットが来ていない場合は判定しない (unknown 扱い)。
function tetrisIsIdleActivity(activity, durationMs) {
  if (!activity || durationMs < 15000) return false;
  if (activity.states < 50 || activity.locks < 4) return false;
  return activity.moves <= 2;
}

// 待機時間に応じた戦闘力差の許容幅。±150 から 1 秒ごとに ±25 広がり、
// 25 秒待ったら誰とでも当たる (人が少ない時間帯でも試合が始まる)。
function tetrisMatchWindow(waitMs) {
  if (waitMs >= 25000) return Infinity;
  return Math.min(800, 150 + Math.floor(waitMs / 1000) * 25);
}
// キューから組むペアを選ぶ純関数。古い順に、許容幅内で一番近い相手と組む。
// 戻り値は [i, j] (i<j) か null。
function tetrisPickPair(queue, now) {
  for (let i = 0; i < queue.length; i++) {
    const a = queue[i];
    let best = -1;
    let bestDiff = Infinity;
    for (let j = i + 1; j < queue.length; j++) {
      const b = queue[j];
      if (a.userId === b.userId) continue;
      const diff = Math.abs((a.rating ?? TETRIS_RATING_INITIAL) - (b.rating ?? TETRIS_RATING_INITIAL));
      const window = Math.max(tetrisMatchWindow(now - a.enqueuedAt), tetrisMatchWindow(now - b.enqueuedAt));
      if (diff <= window && diff < bestDiff) { best = j; bestDiff = diff; }
    }
    if (best !== -1) return [i, best];
  }
  return null;
}
function tetrisRatingShape(row, isGuest) {
  return {
    rating: row.rating,
    wins: row.wins,
    losses: row.losses,
    peak: row.peak,
    streak: row.streak,
    bestStreak: row.bestStreak,
    isGuest: isGuest === true,
  };
}
async function tetrisGetRating(userId, options = {}) {
  const isGuest = isGuestUserId(userId);
  const fallback = {
    rating: TETRIS_RATING_INITIAL, wins: 0, losses: 0,
    peak: TETRIS_RATING_INITIAL, streak: 0, bestStreak: 0,
    isGuest,
  };
  try {
    if (isGuest) {
      const guestKeyHash = tetrisGuestKeyHash(userId);
      const displayName = sanitizeGuestName(options.name, userId.slice("guest:".length));
      const nameKey = normalizeGuestNameKey(displayName);
      const row = options.create === true
        ? await prisma.tetrisGuestRating.upsert({
            where: { guestKeyHash },
            create: {
              guestKeyHash,
              displayName,
              nameKey,
              lastIpHash: options.ipHash && options.ipHash !== "unknown" ? options.ipHash : null,
            },
            update: {
              displayName,
              nameKey,
              ...(options.ipHash && options.ipHash !== "unknown"
                ? { lastIpHash: options.ipHash } : {}),
            },
          })
        : await prisma.tetrisGuestRating.findUnique({ where: { guestKeyHash } });
      return row ? tetrisRatingShape(row, true) : fallback;
    }
    const row = await prisma.tetrisRating.findUnique({ where: { userId } });
    return row ? tetrisRatingShape(row, false) : fallback;
  } catch {
    // ゲスト名の競合 (接続確認後に他ゲストが先に永続予約) 等で
    // upsert が落ちたら、名前を更新せず既存行だけ読み直す。
    if (isGuest) {
      try {
        const row = await prisma.tetrisGuestRating.findUnique({
          where: { guestKeyHash: tetrisGuestKeyHash(userId) },
        });
        if (row) return tetrisRatingShape(row, true);
      } catch { /* 下の fallback へ */ }
    }
    return fallback; // migration 未着地・DB 不調でも対戦は止めない
  }
}

// ガベージ表 (契約 §4 v1。Tetris Wiki 一般表に準拠。コーディネーター裁定 2026-12-07)。
// 基本: Single 0 / Double 1 / Triple 2 / Tetris 4。
// T-Spin フル: Single 2 / Double 4 / Triple 6。ミニ: Single 0 / Double 1 / Triple 0
// (Wiki 一般表にミニ Triple の項目なしのため 0)。
// REN 加算はテトリス99 の階段表 (REN=combo-1: 0,1,1,2,2,3,3,4,4,4,5)、
// B2B +1 (難しい消去のとき)、パーフェクトクリア +10、1 回の送信は最大 20 行。
// エンジン側 garbageForClear (src/lib/tetrisEngine.ts) と同じ表にすること。
// b2b 引数は消去「前」の backToBack 状態。LockEvent.backToBack は消去後の値のため、
// ハンドラは前回報告の b2b を prevB2b として渡すこと (初回 Tetris に +1 しないため)。
function tetrisGarbageForClear(clear, prevB2b) {
  const lines = clear && clear.lines;
  const tspin = clear && clear.tspin;
  const combo = clear && clear.combo;
  const b2b = prevB2b === true;
  const pc = clear && clear.perfectClear;
  if (!Number.isInteger(lines) || lines < 0 || lines > 4) return null;
  if (tspin !== "none" && tspin !== "mini" && tspin !== "full") return null;
  if (!Number.isInteger(combo) || combo < 0 || combo > 99) return null;
  if (typeof clear.b2b !== "boolean" || typeof pc !== "boolean") return null;
  let base = 0;
  if (tspin === "none") base = [0, 0, 1, 2, 4][lines];
  else if (tspin === "full") base = [0, 2, 4, 6, 6][lines];
  else base = [0, 0, 1, 0, 0][lines]; // mini
  const renBonus = lines > 0 ? [0, 1, 1, 2, 2, 3, 3, 4, 4, 4, 5][Math.min(Math.max(0, combo - 1), 10)] : 0;
  const difficult = lines === 4 || (tspin !== "none" && lines > 0);
  const b2bBonus = b2b && difficult ? 1 : 0;
  const pcBonus = pc && lines > 0 ? 10 : 0;
  return Math.min(base + renBonus + b2bBonus + pcBonus, 20);
}

// 試合オブジェクト (インメモリ)。
// { id(=code), code, status: "waiting"|"ready"|"playing"|"finished",
//   players: [{userId,name,socketId,ready,lastStateSeq,lastStateAt,lastState,
//               lastGarbageSeq,lastGarbageAt,totalGarbageSent,prevB2b}|null, ...],
//   seed, createdAt, startedAt, finishedAt, winnerUserId, loserUserId,
//   rematchFrom: userId|null, disconnectTimers: { [userId]: Timeout } }
const tetrisMatches = new Map(); // code -> match
const tetrisQueue = []; // [{ socketId, userId, name, enqueuedAt }]

function tetrisMakeCode() {
  let code = "";
  do {
    code = "";
    for (let i = 0; i < 6; i++) code += TETRIS_CODE_CHARS[Math.floor(Math.random() * TETRIS_CODE_CHARS.length)];
  } while (tetrisMatches.has(code));
  return code;
}

function tetrisMakeSeed() {
  return Math.floor(Math.random() * 0x7fffffff);
}

function tetrisMatchOf(socket) {
  const id = socket.data ? socket.data.tetrisMatchId : null;
  if (!id) return null;
  return tetrisMatches.get(id) || null;
}

function tetrisPlayerSlot(match, userId) {
  if (!match) return -1;
  for (let i = 0; i < match.players.length; i++) {
    const p = match.players[i];
    if (p && p.userId === userId) return i;
  }
  return -1;
}

function tetrisOtherPlayer(match, userId) {
  if (!match) return null;
  for (const p of match.players) {
    if (p && p.userId !== userId) return p;
  }
  return null;
}

function tetrisPublicPlayer(p) {
  if (!p) return null;
  return {
    // ゲストの内部ID (guest:<秘密のguestId>) は出さず、決定的な
    // マスクID (guest:<sha256先頭12桁>) にする (2026-12-15)。
    userId: tetrisGuestPublicId(p.userId),
    isGuest: p.isGuest === true || isGuestUserId(p.userId),
    name: p.name,
    rating: typeof p.rating === "number" ? p.rating : null,
    wins: typeof p.wins === "number" ? p.wins : null,
    losses: typeof p.losses === "number" ? p.losses : null,
    streak: typeof p.streak === "number" ? p.streak : null,
  };
}

function tetrisNewPlayer(socket, ip) {
  return {
    userId: socket.data.userId,
    isGuest: socket.data.isGuest === true,
    name: socket.data.displayName || "プレイヤー",
    socketId: socket.id,
    ready: false,
    lastStateSeq: 0,
    lastStateAt: 0,
    lastState: null,
    lastGarbageSeq: 0,
    lastGarbageAt: 0,
    totalGarbageSent: 0,
    prevB2b: false,
    // 同一IP判定用ハッシュ (生IPは保持しない。公開情報にも出さない)。
    ipHash: tetrisIpHash(ip),
    activity: tetrisNewActivity(),
    // 受け予定ガベージ [{amount, readyAt}]。相殺・せり上がりの
    // サーバー側計算用 (クライアント申告の量は信用しない)。
    pendingGarbage: [],
    rating: null,
    wins: null,
    losses: null,
    streak: null,
  };
}

// プレイヤー表示用に戦闘力を読み込む (失敗しても対戦は続行)。
// ゲストはこの時点で永続行を作り、名前の永続予約と初期戦闘力1500を確定する。
async function tetrisAttachRating(player) {
  if (!player) return;
  const r = await tetrisGetRating(player.userId, {
    create: true,
    name: player.name,
    ipHash: player.ipHash,
  });
  player.rating = r.rating;
  player.wins = r.wins;
  player.losses = r.losses;
  player.streak = r.streak;
}

function tetrisClearDisconnectTimer(match, userId) {
  if (!match || !match.disconnectTimers) return;
  const t = match.disconnectTimers[userId];
  if (t) {
    clearTimeout(t);
    delete match.disconnectTimers[userId];
  }
}

function tetrisRemoveFromQueue(userId) {
  const idx = tetrisQueue.findIndex((q) => q.userId === userId);
  if (idx === -1) return false;
  tetrisQueue.splice(idx, 1);
  return true;
}

// 両者 ready なら試合開始する。開始時に両者へ tetris:start を送る。
function tetrisMaybeStart(match) {
  if (!match || match.status !== "ready") return false;
  if (match.players.length < 2 || !match.players[0] || !match.players[1]) return false;
  if (!match.players[0].ready || !match.players[1].ready) return false;
  match.status = "playing";
  match.startedAt = Date.now();
  for (const p of match.players) if (p) { p.activity = tetrisNewActivity(); p.lastStateAt = match.startedAt; }
  const startsAt = Date.now() + 3000; // 3 秒のカウントダウン表示用
  for (let i = 0; i < 2; i++) {
    const p = match.players[i];
    io.to(p.socketId).emit("tetris:start", {
      matchId: match.id,
      seed: match.seed,
      startsAt,
      youAre: i + 1,
      ranked: match.ranked === true && tetrisMatchRanked(match.players),
      opponent: tetrisPublicPlayer(match.players[1 - i]),
    });
  }
  return true;
}

// 勝敗を確定し、両者へ tetris:result を送る。試合は再戦用に残す。
function tetrisFinishMatch(match, winnerUserId, loserUserId, reason) {
  if (!match || match.status === "finished") return false;
  match.status = "finished";
  match.finishedAt = Date.now();
  match.winnerUserId = winnerUserId;
  match.loserUserId = loserUserId;
  match.rematchFrom = null;
  for (const p of match.players) {
    if (p) tetrisClearDisconnectTimer(match, p.userId);
  }
  const winner = match.players.find((p) => p && p.userId === winnerUserId);
  const loser = match.players.find((p) => p && p.userId === loserUserId);
  const payload = {
    matchId: match.id,
    // ゲストの秘密IDを漏らさないよう公開IDにマスクする (2026-12-15)。
    winnerUserId: tetrisGuestPublicId(winnerUserId),
    loserUserId: tetrisGuestPublicId(loserUserId),
    reason,
    ranked: match.ranked === true && tetrisMatchRanked(match.players),
    winnerScore: winner && winner.lastState ? winner.lastState.score : undefined,
    loserScore: loser && loser.lastState ? loser.lastState.score : undefined,
  };
  for (const p of match.players) {
    if (p) io.to(p.socketId).emit("tetris:result", payload);
  }
  if (match.ranked && tetrisMatchRanked(match.players) && !match.ratingApplied) {
    tetrisScheduleRating(match, winnerUserId, loserUserId, reason);
  }
  return true;
}

// 戦闘力の反映は DB の読み書きを伴う。試合終了の直後にリマッチや別マッチが
// 始まると、前の試合の反映が終わる前に次の試合が同じ行を読んで書き戻し、
// 変動が消えることがある (2026-12-18 修正)。反映は既存のユーザー単位
// 直列化 (tetrisApplyRating) に乗せ、一時的な DB エラーは 1 回だけ
// 3 秒後に再試行する。リマッチ受付は ratingPromise の完了を待つ。
function tetrisClearRatingRetryTimer(match) {
  if (match && match.ratingRetryTimer) {
    clearTimeout(match.ratingRetryTimer);
    match.ratingRetryTimer = null;
  }
}
function tetrisScheduleRating(match, winnerUserId, loserUserId, reason, attempt = 0) {
  if (!match || match.status !== "finished" || match.ratingApplied) return null;
  if (match.ranked !== true || !tetrisMatchRanked(match.players)) return null;
  const round = match.rematchCount || 0;
  const historyMatchId = tetrisHistoryMatchId(match.id, round);
  match.ratingApplied = true;
  tetrisClearRatingRetryTimer(match);
  const promise = tetrisApplyRating(match, winnerUserId, loserUserId, reason, historyMatchId);
  match.ratingPromise = promise;
  promise.catch((e) => {
    process.stderr.write("[error] tetris rating failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
    if (match.status === "finished" && (match.rematchCount || 0) === round) {
      match.ratingApplied = false;
      if (attempt < 1) {
        const timer = setTimeout(() => {
          match.ratingRetryTimer = null;
          if (match.status === "finished" && (match.rematchCount || 0) === round && !match.ratingApplied) {
            tetrisScheduleRating(match, winnerUserId, loserUserId, reason, attempt + 1);
          }
        }, 3000);
        if (timer.unref) timer.unref();
        match.ratingRetryTimer = timer;
      }
    }
  });
  return promise;
}

// 戦闘力更新の直列化 (2026-12-17): 2タブ・連続試合で同じユーザーの
// 更新が並行すると、古い値を読んだ側が新しい値を上書きしてしまう。
// ユーザー単位で順番待ちにする (両者分をまとめて確保し、デッドロック回避)。
const tetrisRatingChains = new Map(); // userId -> Promise (末尾)
function tetrisApplyRating(match, winnerUserId, loserUserId, reason, historyMatchId) {
  // 終了時刻・開始時刻・リマッチ回数は直列化前に確保する
  // (待っている間に再戦が始まって match 側が書き換わっても影響を受けない)。
  const snapshot = {
    finishedAt: match.finishedAt || Date.now(),
    startedAt: match.startedAt || 0,
    rematchCount: match.rematchCount || 0,
    historyMatchId: historyMatchId || tetrisHistoryMatchId(match.id, match.rematchCount || 0),
  };
  const keys = [winnerUserId, loserUserId];
  const prevs = keys.map((k) => tetrisRatingChains.get(k) || Promise.resolve());
  const run = Promise.all(prevs).then(
    () => tetrisApplyRatingInner(match, winnerUserId, loserUserId, reason, snapshot),
    () => tetrisApplyRatingInner(match, winnerUserId, loserUserId, reason, snapshot),
  );
  const tail = run.catch(() => {});
  for (const k of keys) tetrisRatingChains.set(k, tail);
  tail.then(() => {
    for (const k of keys) if (tetrisRatingChains.get(k) === tail) tetrisRatingChains.delete(k);
  });
  return run;
}

// オンライン対戦の結果を戦闘力へ反映し、両者へ tetris:rating を送る。
// ゲストもログイン済みもサーバー側で確定し、クライアント申告では動かせない。
async function tetrisApplyRatingInner(match, winnerUserId, loserUserId, reason, snapshot) {
  if (!match || match.ranked !== true || !tetrisMatchRanked(match.players)) return;
  const winnerPlayer = match.players.find((p) => p && p.userId === winnerUserId);
  const loserPlayer = match.players.find((p) => p && p.userId === loserUserId);
  const [w, l] = await Promise.all([
    tetrisGetRating(winnerUserId, {
      create: true,
      name: winnerPlayer && winnerPlayer.name,
      ipHash: winnerPlayer && winnerPlayer.ipHash,
    }),
    tetrisGetRating(loserUserId, {
      create: true,
      name: loserPlayer && loserPlayer.name,
      ipHash: loserPlayer && loserPlayer.ipHash,
    }),
  ]);
  const durationMs = Math.max(0, snapshot.finishedAt - (snapshot.startedAt || snapshot.finishedAt));
  const guestInvolved = w.isGuest === true || l.isGuest === true;
  // サブ垢対策: 同じ相手との連戦はリマッチでなくても減衰させる
  // (ゲスト/登録・単独版/xcord版で共通。減衰率は tetrisComputeDeltas)。
  const pairRecent = tetrisPairRecentCount(winnerUserId, loserUserId, Date.now());
  const effectiveRematch = Math.max(snapshot.rematchCount || 0, pairRecent);
  // 2026-12-17: ゲストだけ変動が小さい問題の修正。新規ゲスト相手の
  // 勝者ゲイン半減 (同一IPで1/4) と、同一IPの追加減衰を廃止した。
  // ゲスト対ゲスト/ゲスト対登録/登録対登録で同じ計算にする。
  const extraMult = 1;
  const winnerGainMult = 1;
  let d = tetrisComputeDeltas(
    w, l, reason, durationMs, effectiveRematch, extraMult, winnerGainMult,
  );
  // サブ垢対策3: どちらかの操作が極端に少ない KO は無効試合
  // (放置したサブ垢に勝つ / 自滅させる稼ぎを止める。勝敗数も動かさない)。
  if (!d.voidMatch && reason === "ko"
    && (tetrisIsIdleActivity(winnerPlayer && winnerPlayer.activity, durationMs)
      || tetrisIsIdleActivity(loserPlayer && loserPlayer.activity, durationMs))) {
    d = { voidMatch: true, voidReason: "idle", winnerDelta: 0, loserDelta: 0, streakBonus: 0, upsetBonus: 0, protection: 0, comebackBonus: 0, returnBonus: 0, lossCushion: 0, winnerGainMult };
  }
  // 反復切断ペナルティ (Codex 2026-12-17 009c7295): 直近15試合で
  // 2回目以降の切断は敗者-10・勝者+5 (短時間無効試合でも適用)。
  const winnerHistoryKey = tetrisRatingHistoryKey(
    winnerUserId, w.isGuest === true,
    w.isGuest === true ? tetrisGuestKeyHash(winnerUserId) : "",
  );
  const loserHistoryKey = tetrisRatingHistoryKey(
    loserUserId, l.isGuest === true,
    l.isGuest === true ? tetrisGuestKeyHash(loserUserId) : "",
  );
  if (reason === "disconnect") {
    const previous = await prisma.tetrisRatingHistory.findMany({
      where: { ratingUserKey: loserHistoryKey },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: TETRIS_RATING_HISTORY_WINDOW - 1,
      select: { reason: true },
    }).catch(() => []);
    d = applyTetrisDisconnectPenalty(d, hasRepeatedTetrisDisconnect(previous, reason));
  }
  if (!d.voidMatch) tetrisPairRecord(winnerUserId, loserUserId, Date.now());

  // ゲスト戦の1日ゲイン上限は撤廃済み (2026-12-16)。勝者ゲインは
  // そのまま全額反映する。

  const clamp = (v) => Math.min(TETRIS_RATING_MAX, Math.max(TETRIS_RATING_MIN, v));
  const wAfter = clamp(w.rating + d.winnerDelta);
  const lAfter = clamp(l.rating + d.loserDelta);
  const wStreak = d.voidMatch ? w.streak : (w.streak > 0 ? w.streak + 1 : 1);
  const lStreak = d.voidMatch ? l.streak : (l.streak < 0 ? l.streak - 1 : -1);

  if (!d.voidMatch) {
    const makeUpsert = (player, row, after, isWinner, streak) => {
      const wins = isWinner ? 1 : 0;
      const losses = isWinner ? 0 : 1;
      const peak = Math.max(row.peak, after);
      const bestStreak = Math.max(row.bestStreak, streak);
      if (row.isGuest) {
        const displayName = sanitizeGuestName(
          player && player.name,
          player.userId.slice("guest:".length),
        );
        const guestKeyHash = tetrisGuestKeyHash(player.userId);
        return prisma.tetrisGuestRating.upsert({
          where: { guestKeyHash },
          create: {
            guestKeyHash,
            displayName,
            nameKey: normalizeGuestNameKey(displayName),
            rating: after,
            wins,
            losses,
            peak: Math.max(TETRIS_RATING_INITIAL, after),
            streak,
            bestStreak: Math.max(0, streak),
            lastIpHash: player.ipHash && player.ipHash !== "unknown" ? player.ipHash : null,
          },
          update: {
            displayName,
            nameKey: normalizeGuestNameKey(displayName),
            rating: after,
            wins: { increment: wins },
            losses: { increment: losses },
            peak,
            streak,
            bestStreak,
            ...(player.ipHash && player.ipHash !== "unknown"
              ? { lastIpHash: player.ipHash } : {}),
          },
        });
      }
      return prisma.tetrisRating.upsert({
        where: { userId: player.userId },
        create: {
          userId: player.userId,
          rating: after,
          wins,
          losses,
          peak: Math.max(TETRIS_RATING_INITIAL, after),
          streak,
          bestStreak: Math.max(0, streak),
        },
        update: {
          rating: after,
          wins: { increment: wins },
          losses: { increment: losses },
          peak,
          streak,
          bestStreak,
        },
      });
    };
    await prisma.$transaction([
      makeUpsert(winnerPlayer, w, wAfter, true, wStreak),
      makeUpsert(loserPlayer, l, lAfter, false, lStreak),
      prisma.tetrisRatingHistory.createMany({
        data: [
          { matchId: snapshot.historyMatchId, ratingUserKey: winnerHistoryKey, reason: tetrisHistoryReason(winnerUserId, loserUserId, reason) },
          { matchId: snapshot.historyMatchId, ratingUserKey: loserHistoryKey, reason: tetrisHistoryReason(loserUserId, loserUserId, reason) },
        ],
        skipDuplicates: true,
      }),
    ]);
  } else {
    // 無効試合でも切断履歴は残す (反復切断判定のため)。
    await prisma.tetrisRatingHistory.createMany({
      data: [
        { matchId: snapshot.historyMatchId, ratingUserKey: winnerHistoryKey, reason: tetrisHistoryReason(winnerUserId, loserUserId, reason) },
        { matchId: snapshot.historyMatchId, ratingUserKey: loserHistoryKey, reason: tetrisHistoryReason(loserUserId, loserUserId, reason) },
      ],
      skipDuplicates: true,
    }).catch(() => {});
  }

  const info = (before, after, isWinner, wins, losses, streak, row) => ({
    matchId: match.id,
    ranked: true,
    guestMatch: guestInvolved,
    isGuest: row.isGuest === true,
    voidMatch: d.voidMatch,
    voidReason: d.voidMatch ? (d.voidReason || null) : null,
    before,
    after,
    delta: after - before,
    streakBonus: isWinner ? d.streakBonus : 0,
    upsetBonus: isWinner ? d.upsetBonus : 0,
    protection: isWinner ? 0 : d.protection,
    comebackBonus: isWinner ? d.comebackBonus : 0,
    returnBonus: isWinner ? d.returnBonus : 0,
    lossCushion: isWinner ? 0 : d.lossCushion,
    disconnectBonus: isWinner ? (d.disconnectBonus || 0) : 0,
    disconnectPenalty: isWinner ? 0 : (d.disconnectPenalty || 0),
    gainMultiplier: isWinner ? winnerGainMult : 1,
    provisionalLeft: Math.max(0, TETRIS_PROVISIONAL_GAMES - (wins + losses)),
    wins,
    losses,
    streak,
    rankUp: tetrisRankName(after) !== tetrisRankName(before) && after > before ? tetrisRankName(after) : null,
    rankDown: tetrisRankName(after) !== tetrisRankName(before) && after < before ? tetrisRankName(after) : null,
  });
  const wInfo = info(w.rating, wAfter, true, w.wins + (d.voidMatch ? 0 : 1), w.losses, wStreak, w);
  const lInfo = info(l.rating, lAfter, false, l.wins, l.losses + (d.voidMatch ? 0 : 1), lStreak, l);
  Object.assign(wInfo, {
    opponentName: loserPlayer ? loserPlayer.name : "相手",
    opponentIsGuest: l.isGuest === true,
    opponentBefore: l.rating,
    opponentAfter: lAfter,
    opponentDelta: lAfter - l.rating,
  });
  Object.assign(lInfo, {
    opponentName: winnerPlayer ? winnerPlayer.name : "相手",
    opponentIsGuest: w.isGuest === true,
    opponentBefore: w.rating,
    opponentAfter: wAfter,
    opponentDelta: wAfter - w.rating,
  });
  // 試合オブジェクト側の表示値も新しい戦闘力に揃える (リマッチ画面用)。
  for (const p of match.players) {
    if (!p) continue;
    const mine = p.userId === winnerUserId ? wInfo : lInfo;
    p.rating = mine.after;
    p.wins = mine.wins;
    p.losses = mine.losses;
    p.streak = mine.streak;
    io.to(p.socketId).emit("tetris:rating", mine);
  }
}

function tetrisDeleteMatch(match) {
  if (!match) return;
  tetrisClearRatingRetryTimer(match);
  for (const p of match.players) {
    if (p) tetrisClearDisconnectTimer(match, p.userId);
  }
  tetrisMatches.delete(match.id);
}

// 待機キューから戦闘力の近い同士でマッチを作る (クイックマッチ=ランク戦)。
function tetrisTryMatchQueue() {
  for (;;) {
    // 同一ユーザーの二重待機は古い方だけ残す。
    const seen = new Set();
    for (let i = tetrisQueue.length - 1; i >= 0; i--) {
      if (seen.has(tetrisQueue[i].userId)) tetrisQueue.splice(i, 1);
      else seen.add(tetrisQueue[i].userId);
    }
    const pair = tetrisPickPair(tetrisQueue, Date.now());
    if (!pair) return;
    const [ai, bi] = pair;
    const b = tetrisQueue[bi];
    const a = tetrisQueue[ai];
    tetrisQueue.splice(bi, 1);
    tetrisQueue.splice(ai, 1);
    const code = tetrisMakeCode();
    const mkPlayer = (q) => ({
      userId: q.userId,
      isGuest: q.isGuest === true || isGuestUserId(q.userId),
      name: q.name,
      socketId: q.socketId,
      ready: false,
      lastStateSeq: 0,
      lastStateAt: 0,
      lastState: null,
      lastGarbageSeq: 0,
      lastGarbageAt: 0,
      totalGarbageSent: 0,
      prevB2b: false,
      pendingGarbage: [],
      ipHash: q.ipHash || "unknown",
      activity: tetrisNewActivity(),
      // ゲストも永続戦闘力でマッチング・表示する。
      rating: q.rating ?? TETRIS_RATING_INITIAL,
      wins: q.wins ?? 0,
      losses: q.losses ?? 0,
      streak: q.streak ?? 0,
    });
    const match = {
      id: code,
      code,
      status: "ready",
      ranked: tetrisMatchRanked([a, b]),
      rematchCount: 0,
      ratingApplied: false,
      players: [mkPlayer(a), mkPlayer(b)],
      seed: tetrisMakeSeed(),
      createdAt: Date.now(),
      startedAt: 0,
      finishedAt: 0,
      winnerUserId: null,
      loserUserId: null,
      rematchFrom: null,
      disconnectTimers: {},
    };
    tetrisMatches.set(code, match);
    const sockA = io.sockets.sockets.get(a.socketId);
    const sockB = io.sockets.sockets.get(b.socketId);
    if (sockA) sockA.data.tetrisMatchId = code;
    if (sockB) sockB.data.tetrisMatchId = code;
    io.to(a.socketId).emit("tetris:matched", { matchId: code, code, ranked: match.ranked === true, opponent: tetrisPublicPlayer(match.players[1]), seed: match.seed, youAre: 1 });
    io.to(b.socketId).emit("tetris:matched", { matchId: code, code, ranked: match.ranked === true, opponent: tetrisPublicPlayer(match.players[0]), seed: match.seed, youAre: 2 });
  }
}

// 許容幅は待機時間で広がるため、キューが残っている間は定期的に組み直す。
setInterval(() => {
  try { if (tetrisQueue.length >= 2) tetrisTryMatchQueue(); } catch { /* noop */ }
}, 2000).unref();

// 切断時の処理。キューからは即外す。試合中は 8 秒の再接続猶予を設け,
// 猶予切れで切断側の負け (playing) / 試合破棄 (waiting・ready)。
function tetrisHandleDisconnect(socket) {
  const userId = socket.data ? socket.data.userId : null;
  if (!userId) return;
  tetrisRemoveFromQueue(userId);
  const match = tetrisMatchOf(socket);
  if (!match) return;
  const slot = tetrisPlayerSlot(match, userId);
  if (slot === -1) return;
  if (match.status === "finished") {
    // 終了済み: 再戦の猶予は残すため試合は消さない (TTL 掃除に任せる)。
    socket.data.tetrisMatchId = null;
    return;
  }
  const other = tetrisOtherPlayer(match, userId);
  const leftSocketId = socket.id;
  const timer = setTimeout(() => {
    try {
      const m = tetrisMatches.get(match.id);
      if (!m) return;
      const p = m.players[slot];
      // 猶予内に同じユーザーが戻ってソケットを差し替えていたら何もしない。
      if (!p || p.socketId !== leftSocketId) return;
      tetrisClearDisconnectTimer(m, userId);
      if (m.status === "playing") {
        const winner = tetrisOtherPlayer(m, userId);
        if (winner) tetrisFinishMatch(m, winner.userId, userId, "disconnect");
        if (winner) io.to(winner.socketId).emit("tetris:opponent-left", { matchId: m.id, reason: "disconnect" });
      } else {
        // waiting / ready: 試合を破棄して残った側へ通知する。
        tetrisDeleteMatch(m);
        if (other) io.to(other.socketId).emit("tetris:opponent-left", { matchId: match.id, reason: "disconnect" });
      }
    } catch (e) {
      process.stderr.write("[error] tetris disconnect timer failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
    }
  }, TETRIS_DISCONNECT_GRACE_MS);
  if (timer.unref) timer.unref();
  match.disconnectTimers[userId] = timer;
}

// 無通信監視 (2026-12-17): 接続中なのにスナップショットを止めた側
// (負けそうになって通信を止め、試合を終わらせない手口) を 25 秒で負けにする。
// 切断済みの場合は切断猶予 (8秒) 側が先に処理するので対象外。
setInterval(() => {
  try {
    const now = Date.now();
    for (const m of tetrisMatches.values()) {
      if (m.status !== "playing") continue;
      for (const p of m.players) {
        if (!p) continue;
        const lastAt = p.lastStateAt || m.startedAt || now;
        if (now - lastAt < TETRIS_STATE_TIMEOUT_MS) continue;
        if (!io.sockets.sockets.has(p.socketId)) continue; // 切断側は猶予タイマー担当
        const winner = tetrisOtherPlayer(m, p.userId);
        if (winner) {
          tetrisFinishMatch(m, winner.userId, p.userId, "disconnect");
          io.to(winner.socketId).emit("tetris:opponent-left", { matchId: m.id, reason: "disconnect" });
        }
        break;
      }
    }
  } catch { /* noop */ }
}, 5000).unref();

// 終了済み・放置された試合の掃除 (1 分ごと)。
setInterval(() => {
  try {
    const now = Date.now();
    for (const [code, m] of tetrisMatches.entries()) {
      if (m.status === "finished" && m.finishedAt && now - m.finishedAt > TETRIS_FINISHED_TTL_MS) {
        tetrisDeleteMatch(m);
      } else if ((m.status === "waiting" || m.status === "ready") && now - m.createdAt > TETRIS_WAITING_TTL_MS) {
        tetrisDeleteMatch(m);
      }
    }
  } catch { /* noop */ }
}, 60 * 1000).unref();

  io.on("connection", (socket) => {
    process.stdout.write(`[info] socket connected ${socket.id}\n`);
    // ゲスト (2026-12-15) は tetris:* イベントのみ許可する。それ以外は
    // ここで落とす (ack があればエラー応答する)。disconnect 系は
    // 切断時クリーンアップのため通す。トーナメント側の別 connection
    // ハンドラが登録する tournament:* もこのフィルタで落ちる
    // (socket.use は登録順によらず受信パケット全体に効く)。
    if (socket.data.isGuest) {
      socket.use((packet, nextPacket) => {
        const eventName = Array.isArray(packet) ? packet[0] : null;
        if (typeof eventName === "string"
          && (eventName.startsWith("tetris:")
            || eventName === "disconnect"
            || eventName === "disconnecting")) {
          return nextPacket();
        }
        const ack = Array.isArray(packet) ? packet[packet.length - 1] : null;
        if (typeof ack === "function") {
          try { ack({ ok: false, error: "guest-tetris-only" }); } catch { /* noop */ }
        }
        // nextPacket を呼ばずにパケットを捨てる。
        return undefined;
      });
    }
    // OBSドック (2026-12-17) は受信専用: クライアントからのイベントは
    // disconnect 系以外を全て落とす (送信・モデレーション・他部屋への
    // join をサーバー側で担保する)。対象部屋への参加はここで
    // サーバーが行うため、クライアントの join 送信は不要。
    if (socket.data.isLiveDock) {
      socket.use((packet, nextPacket) => {
        const eventName = Array.isArray(packet) ? packet[0] : null;
        if (eventName === "disconnect" || eventName === "disconnecting") {
          return nextPacket();
        }
        const ack = Array.isArray(packet) ? packet[packet.length - 1] : null;
        if (typeof ack === "function") {
          try { ack({ ok: false, error: "live-dock-read-only" }); } catch { /* noop */ }
        }
        return undefined;
      });
      if (typeof socket.data.dockStreamId === "string" && socket.data.dockStreamId) {
        socket.join(`live-dock:${socket.data.dockStreamId}`);
      }
    }
    // 認証済みソケットは接続直後から本人のuser roomへ参加し、
    // サーバー一覧変更通知をjoin:user前でも受信できるようにする。
    // presenceもここで先に登録する。Reactの子コンポーネントが
    // presence:subscribeを親のRealtimeConnectorより先に送る場合があり、
    // join:user待ちだと自分を含むオンライン一覧が一時的に0になる。
    // ゲストは在席登録も user room 参加もしない (2026-12-15)。
    if (!socket.data.isGuest && isSocketTokenValid(socket) && socket.data.userId) {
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
      // 2026-12-13 ソケット監査 #15: 兄弟 presence:subscribe/unsubscribe と
      // 同じくトークン再確認する (失効・ログアウト後の変更を受け付けない)。
      if (!isSocketTokenValid(socket) || typeof payload?.hidden !== "boolean") return;
      // 2026-12-10 連続スイープ 1741 #5: presence:subscribe と同じ 10回/分。
      // 従来は無制限で、1通ごとに全ウォッチャーへ presence:update が fan-out された。
      // 手動切替は稀なため通常の変更は引っかからない (表示挙動は変えない)。
      if (gameRateLimited("presence:visibility:" + socket.data.userId, 10, 60 * 1000)) return;
      setUserHidden(socket.data.userId, payload.hidden);
    });

    // オンライン/退席中/取り込み中の切り替え(Discord風のステータスピッカーから送信)
    socket.on("presence:set-status", (payload) => {
      // #15: presence:visibility と同じくトークン再確認する。
      if (!isSocketTokenValid(socket) || typeof payload?.status !== "string") return;
      // 2026-12-10 連続スイープ 1741 #5: presence:subscribe と同じ 10回/分。
      // 従来は無制限で、1通ごとに全ウォッチャーへ presence:update が fan-out された。
      // 手動切替・自動idleは稀なため通常の変更は引っかからない (表示挙動は変えない)。
      if (gameRateLimited("presence:set-status:" + socket.data.userId, 10, 60 * 1000)) return;
      setUserStatus(socket.data.userId, payload.status);
    });

    socket.on("presence:subscribe", (payload) => {
      if (!isSocketTokenValid(socket)) return;
      // 2026-12-08 連続スイープ 0141 #8: voice:subscribe と同じく 10回/分で
      // 制限する。従来は無制限で、1回あたり最大 2000件のスナップショットを
      // 繰り返し生成できた。購読は冪等で、次の画面表示・再接続で送り直される。
      if (gameRateLimited("presence:subscribe:" + socket.data.userId, 10, 60 * 1000)) return;
      // 2026-12-14 連続スイープ 0941 #17: slice を filter/Set 構築より前に
      // (約5MB配列を全件処理してから2000件に切っていた)。
      const ids = Array.isArray(payload?.userIds)
        ? [...new Set(payload.userIds.slice(0, 2000).filter((id) => typeof id === "string" && id && id.length <= 128))]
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
      // 2026-12-12 連続スイープ 1741 #6: subscribe と同じトークン再確認＋
      // 10回/分 RL＋配列上限 2000件。従来は無制限で、最大約5MBの配列から
      // Set を構築できた (removePresenceWatching 側にも同じ防御あり)。
      if (!isSocketTokenValid(socket)) return;
      if (gameRateLimited("presence:unsubscribe:" + socket.data.userId, 10, 60 * 1000)) return;
      removePresenceWatching(socket, Array.isArray(payload?.userIds) ? payload.userIds.slice(0, 2000) : undefined);
    });

    socket.on("join:dm", async ({ a, b } = {}, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      if (!isSocketTokenValid(socket)) { reply({ ok: false, error: "unauthorized" }); return; }
      // 2026-12-10 連続スイープ 1741 #9: join:channel / join:server / join:group と同じ
      // 128字ガード (cuid/UUID は短い)。長さ無制限のまま canDmTypeBetween の
      // DB クエリ＋肥大した部屋名キーに渡せた。既存の 10回/分 RL はそのまま残す。
      if (typeof a !== "string" || a.length > 128 || typeof b !== "string" || b.length > 128) {
        reply({ ok: false, error: "denied" });
        return;
      }
      // 2026-12-13 連続スイープ 0541 #29: 既に同じ部屋に入っている再送
      // (マウント＋再接続 effect の二重 emit) は制限枠を消費させない。
      // 制限に当たった場合は無言で落とさず room:denied＋ack で知らせる
      // (従来は無言で部屋参加が落ち、ライブ更新が止まったままだった)。
      if (a && b && [a, b].includes(socket.data.userId) &&
          socket.rooms.has(`dm:${[a, b].sort().join(":")}`)) {
        reply({ ok: true });
        return;
      }
      // 2026-12-06 1341 #4: join:dm にもレート制限を付ける (call:join と同じ
      // 方式で 10回/分)。従来は無制限で、1回あたり canDmTypeBetween の
      // 最大3クエリ (block＋follow＋DMRequest) が走った。
      if (gameRateLimited(`join:dm:${socket.data.userId}`, 10, 60 * 1000)) {
        socket.emit("room:denied", { type: "dm", id: [a, b].sort().join(":"), reason: "rate-limited" });
        reply({ ok: false, error: "rate-limited" });
        return;
      }
      if (a && b && [a, b].includes(socket.data.userId)) {
        // 2026-11-22 05:41 #5: ソケット部屋の参加にもブロック＋申請のゲートを付ける。
        // 従来はペアの一方であることしか確認せず、ブロックされた相手が dm: ルームに
        // 入ったままになれた。REST 側の拒否に依存せず、canDmTypeBetween と
        // 同じ条件で二重化する。dm:typing と同じゲート。
        // 2026-12-14 連続スイープ 1341 #3: 部屋に入る自分がライブ更新の
        // 受信者なので (相手=行為者, 自分=受信者) の順で渡す。ペイロードの
        // a/b の並びには依存しない (自分でない方を相手とする)。
        const dmOtherPartyId = a === socket.data.userId ? b : a;
        if (!(await canDmTypeBetween(dmOtherPartyId, socket.data.userId))) {
          socket.emit("room:denied", { type: "dm", id: [a, b].sort().join(":"), reason: "denied" });
          reply({ ok: false, error: "denied" });
          return;
        }
        const room = [a, b].sort().join(":");
        socket.join(`dm:${room}`);
        reply({ ok: true });
        return;
      }
      reply({ ok: false, error: "denied" });
    });

    socket.on("join:channel", async (channelId, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      if (!isSocketTokenValid(socket) || !channelId) {
        reply({ ok: false, error: "unauthorized" });
        return;
      }
      // 2026-11-27 入力処理 #25: ルーム ID は 128字以内 (cuid/UUID は短い)。
      // 長さ無制限のまま room:denied でエコーすると巨大な文字列を返す。
      // 128字超えは DB を引かず denied とし、エコーは 128字で切る。
      if (typeof channelId !== "string" || channelId.length > 128) {
        socket.emit("room:denied", { type: "channel", id: typeof channelId === "string" ? channelId.slice(0, 128) : "" });
        reply({ ok: false, error: "denied" });
        return;
      }
      // 2026-12-10 連続スイープ 0541 通話 #13: join:channel にも join:dm と
      // 同じ 10回/分を付ける (canJoinChannel は毎回 DB を引くため)。
      // クライアントは ack の ok だけを見るため rate-limited でも安全。
      if (gameRateLimited(`join:channel:${socket.data.userId}`, 10, 60 * 1000)) {
        reply({ ok: false, error: "rate-limited" });
        return;
      }
      // 0541 #1/#8: 権限確認〜参加を追い出しと同じロックで直列化する
      // (確認と参加の間にキック／権限剥奪が完了しても部屋に残らない)。
      const releaseJoinLock = await acquireVoiceUserLock(socket.data.userId);
      try {
        if (await canJoinChannel(socket.data.userId, channelId)) {
          socket.join(`channel:${channelId}`);
          reply({ ok: true });
        } else {
          socket.emit("room:denied", { type: "channel", id: channelId });
          reply({ ok: false, error: "denied" });
        }
      } catch {
        // 2141 #13: DB例外時は無応答にせず fail-closed で拒否を返す。
        socket.emit("room:denied", { type: "channel", id: channelId });
        reply({ ok: false, error: "denied" });
      } finally {
        releaseJoinLock();
      }
    });
    socket.on("leave:channel", (channelId) => {
      // 2026-12-13 ソケット監査 #15: 兄弟 join:* と同じくトークン再確認＋
      // ID 128字上限＋レート制限 (30回/分。join が 10回/分のため通常の
      // 画面遷移では当たらない)。長大 ID の部屋名生成と連打を止める。
      if (!isSocketTokenValid(socket)) return;
      if (typeof channelId !== "string" || !channelId || channelId.length > 128) return;
      if (gameRateLimited("leave:channel:" + socket.data.userId, 30, 60 * 1000)) return;
      socket.leave(`channel:${channelId}`);
    });

    // 2026-12-15 配信中フォロー通知: 視聴者側にもコメント欄の
    // システム行として出すため、配信ページを開いている人が入る部屋。
    // 可視条件は REST の canViewLiveStream と同じ（終了後は不可、
    // ブロック除外、フォロワー限定／鍵アカはフォロワーのみ）。
    socket.on("join:live", async (streamId, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      if (!isSocketTokenValid(socket) || !socket.data.userId) { reply({ ok: false, error: "unauthorized" }); return; }
      if (typeof streamId !== "string" || !streamId || streamId.length > 128) { reply({ ok: false, error: "denied" }); return; }
      if (socket.rooms.has(`live:${streamId}`)) { reply({ ok: true }); return; }
      if (gameRateLimited(`join:live:${socket.data.userId}`, 20, 60 * 1000)) { reply({ ok: false, error: "rate-limited" }); return; }
      try {
        const stream = await prisma.liveStream.findUnique({
          where: { id: streamId },
          select: { id: true, creatorId: true, status: true, visibility: true, creator: { select: { isPrivate: true } } },
        });
        if (!stream || stream.status === "ended") { reply({ ok: false, error: "denied" }); return; }
        if (stream.creatorId !== socket.data.userId) {
          const blocked = await prisma.block.findFirst({
            where: { OR: [
              { blockerId: socket.data.userId, blockedId: stream.creatorId },
              { blockerId: stream.creatorId, blockedId: socket.data.userId },
            ] },
            select: { id: true },
          });
          if (blocked) { reply({ ok: false, error: "denied" }); return; }
          if (stream.visibility === "followers" || stream.creator?.isPrivate) {
            const follow = await prisma.follow.findUnique({
              where: { followerId_followingId: { followerId: socket.data.userId, followingId: stream.creatorId } },
              select: { id: true },
            });
            if (!follow) { reply({ ok: false, error: "denied" }); return; }
          }
        }
        socket.join(`live:${streamId}`);
        reply({ ok: true });
      } catch {
        reply({ ok: false, error: "denied" });
      }
    });
    socket.on("leave:live", (streamId) => {
      if (!isSocketTokenValid(socket)) return;
      if (typeof streamId !== "string" || !streamId || streamId.length > 128) return;
      socket.leave(`live:${streamId}`);
    });

    socket.on("join:timeline", () => {
      // 2026-12-11 連続スイープ 1741 #10: 兄弟 join:dm / join:channel /
      // join:server / join:group と同じく、トークン再確認＋10回/分の
      // レート制限を付ける。認証の欠けではない (io.use が JWT 必須) が、
      // 兄弟だけ制限がある parity 欠けを埋める。
      if (!isSocketTokenValid(socket)) return;
      if (gameRateLimited(`join:timeline:${socket.data.userId}`, 10, 60 * 1000)) return;
      socket.join("timeline");
    });
    socket.on("join:server", async (serverId, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!serverId || !isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // 2026-12-10 連続スイープ 0941 #7: join:channel / join:group と同じ
        // 128字ガード＋10回/分のレート制限 (長さ無制限のまま DB を引けた)。
        if (typeof serverId !== "string" || serverId.length > 128) {
          socket.emit("room:denied", { type: "server", id: typeof serverId === "string" ? serverId.slice(0, 128) : "" });
          return reply({ ok: false, error: "denied" });
        }
        if (gameRateLimited("join:server:" + socket.data.userId, 10, 60 * 1000)) {
          return reply({ ok: false, error: "rate-limited" });
        }
        // 0541 #1/#8: join:channel と同じく確認〜参加をロックで直列化する。
        const releaseJoinLock = await acquireVoiceUserLock(socket.data.userId);
        try {
          const member = await prisma.serverMember.findUnique({
            where: { userId_serverId: { userId: socket.data.userId, serverId } },
            select: { id: true },
          });
          if (!member) return reply({ ok: false, error: "denied" });
          socket.join(`server:${serverId}`);
          reply({ ok: true });
        } finally {
          releaseJoinLock();
        }
      } catch {
        reply({ ok: false, error: "failed" });
      }
    });
    socket.on("leave:server", (serverId) => {
      // 2026-12-13 ソケット監査 #15: 兄弟 join:* と同じくトークン再確認＋
      // ID 128字上限＋レート制限 (30回/分。join が 10回/分のため通常の
      // 画面遷移では当たらない)。長大 ID の部屋名生成と連打を止める。
      if (!isSocketTokenValid(socket)) return;
      if (typeof serverId !== "string" || !serverId || serverId.length > 128) return;
      if (gameRateLimited("leave:server:" + socket.data.userId, 30, 60 * 1000)) return;
      socket.leave(`server:${serverId}`);
    });

    socket.on("join:group", async (conversationId, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      if (!isSocketTokenValid(socket) || !conversationId) { reply({ ok: false, error: "unauthorized" }); return; }
      // 2026-11-27 入力処理 #25: ルーム ID は 128字以内 (join:channel と同じ)。
      if (typeof conversationId !== "string" || conversationId.length > 128) {
        socket.emit("room:denied", { type: "group", id: typeof conversationId === "string" ? conversationId.slice(0, 128) : "", reason: "denied" });
        reply({ ok: false, error: "denied" });
        return;
      }
      // 2026-12-14 連続スイープ 1341 #7: 現在の通話参加状態を本人へ1回
      // 送る。参加者0人でも空の group:call-state を送る (従来は0人のとき
      // 何も送らず、終了済み通話のバナーが残ったままになった)。
      const emitCurrentGroupCallState = async () => {
        const room = voiceRooms.get(`group:${conversationId}`);
        let participants = room
          ? Array.from(room.values()).map((p) => ({ userId: p.userId, displayName: p.displayName, avatarUrl: p.avatarUrl }))
          : [];
        // 2141 #1: 本人への初期状態でもブロック相手を除外する
        // (DBエラー時は本人分だけの fail-closed)。
        if (participants.length > 0) {
          const blockedIds = await blockedUserIdsFor(socket.data.userId);
          participants = participants.filter(
            (p) => p.userId === socket.data.userId ||
              (blockedIds !== null && !blockedIds.has(p.userId)),
          );
        }
        socket.emit("group:call-state", {
          groupId: conversationId,
          participants,
        });
      };
      // 2026-12-13 連続スイープ 0541 #29: 既に参加済みの再送は制限枠を
      // 消費させず、制限に当たった場合は無言で落とさず room:denied＋ack で
      // 知らせる (従来は制限超過でライブ更新が無言停止した)。
      // 再送時も現在状態を返す (クライアント側の表示だけ初期化された場合に
      // 空/参加中のどちらでも揃えられるように。送信先は本人のみ)。
      // 2026-12-15 連続スイープ 0141 #17: 既参加の再送は通常の join 枠
      // (10回/分) は消費させないが、無制限にはしない。通話参加者がいる
      // 場合 emitCurrentGroupCallState が blockedUserIdsFor で毎回 DB を
      // 引くため、再送だけの緩い別枠 (30回/分・ユーザー単位) を付ける。
      // 超過時は部屋参加自体は維持したまま状態再送だけ省き ok を返す
      // (room:denied を返すとクライアントが再参加リトライを始めるため)。
      if (socket.rooms.has(`group:${conversationId}`)) {
        if (!gameRateLimited(`join:group:resend:${socket.data.userId}`, 30, 60 * 1000)) {
          // 2026-12-16 連続スイープ 2141 グループ #10: 既参加の再送でも
          // メンバーシップを再確認する。追い出し (部屋離脱) が失敗した
          // 非メンバーが再送のたび ok を受けて部屋に残り続け、自己回復
          // しなかった。非メンバーは部屋から外して denied を返す。
          // 確認〜離脱は追い出しと同じユーザー単位ロックで直列化する。
          const releaseResendLock = await acquireVoiceUserLock(socket.data.userId);
          try {
            const stillMember = await canJoinGroup(socket.data.userId, conversationId).catch(() => false);
            if (!stillMember) {
              socket.leave(`group:${conversationId}`);
              socket.emit("room:denied", { type: "group", id: conversationId, reason: "denied" });
              reply({ ok: false, error: "denied" });
              return;
            }
            await emitCurrentGroupCallState();
          } finally {
            releaseResendLock();
          }
        }
        reply({ ok: true });
        return;
      }
      // 2026-12-10 連続スイープ 0541 通話 #13: join:dm と同じ 10回/分
      // (canJoinGroup は毎回 DB へのメンバー確認を行うため)。
      if (gameRateLimited(`join:group:${socket.data.userId}`, 10, 60 * 1000)) {
        socket.emit("room:denied", { type: "group", id: conversationId, reason: "rate-limited" });
        reply({ ok: false, error: "rate-limited" });
        return;
      }
      // 0541 #1/#8: 確認〜参加をグループ追い出しと同じロックで直列化する。
      const releaseJoinLock = await acquireVoiceUserLock(socket.data.userId);
      try {
        if (await canJoinGroup(socket.data.userId, conversationId)) {
          socket.join(`group:${conversationId}`);
          // 開いた直後からバナーが正しく出るよう今の参加状態を1回送る
          // (0人なら空状態を送って古いバナーを消す。1341 #7)。
          await emitCurrentGroupCallState();
          reply({ ok: true });
        } else {
          socket.emit("room:denied", { type: "group", id: conversationId, reason: "denied" });
          reply({ ok: false, error: "denied" });
        }
      } catch {
        // 2141 #13: DB例外時は無応答にせず fail-closed で拒否を返す。
        socket.emit("room:denied", { type: "group", id: conversationId, reason: "denied" });
        reply({ ok: false, error: "denied" });
      } finally {
        releaseJoinLock();
      }
    });
    socket.on("leave:group", (conversationId) => {
      // 2026-12-13 ソケット監査 #15: 兄弟 join:* と同じくトークン再確認＋
      // ID 128字上限＋レート制限 (30回/分。join が 10回/分のため通常の
      // 画面遷移では当たらない)。長大 ID の部屋名生成と連打を止める。
      if (!isSocketTokenValid(socket)) return;
      if (typeof conversationId !== "string" || !conversationId || conversationId.length > 128) return;
      if (gameRateLimited("leave:group:" + socket.data.userId, 30, 60 * 1000)) return;
      socket.leave(`group:${conversationId}`);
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
        const channelId = typeof payload?.channelId === "string" ? payload.channelId : "";
        // 2026-12-15 連続スイープ 0141 #18: ID は RL・DB の前に 128字
        // ガード (game:unwatch と同じ上限。cuid/UUID は短い)。長大 ID を
        // Prisma 引数・部屋名へ渡さない。エラーは従来の不存在時と同じ。
        if (channelId.length > 128) return reply({ ok: false, error: "denied" });
        if (gameRateLimited(`game:create:${userId}`, 5, 60 * 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const roundLength = [30, 60, 90].includes(payload?.roundLength) ? payload.roundLength : 60;
        // G-01/G-02/G-09: モード・カスタムお題・フェーズ別秒数。未知値は normal・空・null に寄せる。
        const modeOpts = sanitizeGameCreateOptions(payload);
        // 2026-12-18 日次 #17: Solo は総ステップ固定 6 で 1 人専用。
        // maxPlayers を 1 に強制し、7 人以上で割り当てが壊れるのを防ぐ。
        const maxPlayers = modeOpts.mode === "solo"
          ? 1
          : (Number.isInteger(payload?.maxPlayers) ? Math.min(30, Math.max(2, payload.maxPlayers)) : 10);
        if (!channelId || !(await canJoinChannel(userId, channelId))) return reply({ ok: false, error: "denied" });
        const channel = await prisma.channel.findUnique({ where: { id: channelId }, select: { serverId: true } });
        if (!channel) return reply({ ok: false, error: "not-found" });
        const existing = await prisma.game.findFirst({
          where: { channelId, status: { in: ["lobby", "prompt", "drawing", "guessing", "reveal"] } },
          select: { id: true },
        });
        if (existing) return reply({ ok: false, error: "already-running", gameId: existing.id });
        // 進行中ゲームの判定と作成の間を並走されると 2 本できてしまうため、
        // 部分ユニークインデックス (Game_channelId_active_unique) で DB 側が
        // 弾く。P2002 なら先に作られたゲームを already-running で返す。
        let game;
        try {
          game = await prisma.game.create({
            data: {
              serverId: channel.serverId, channelId, hostId: userId, status: "lobby",
              roundLength, maxPlayers,
              mode: modeOpts.mode, customPrompts: modeOpts.customPrompts,
              drawSeconds: modeOpts.drawSeconds, guessSeconds: modeOpts.guessSeconds,
              players: { create: { userId, isHost: true } },
            },
          });
        } catch (e) {
          if (e && e.code === "P2002") {
            const raced = await prisma.game.findFirst({
              where: { channelId, status: { in: ["lobby", "prompt", "drawing", "guessing", "reveal"] } },
              select: { id: true },
            });
            return reply({ ok: false, error: "already-running", gameId: raced?.id });
          }
          throw e;
        }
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
        // 0141 #18: 128字超え ID は RL・DB 前に弾く (game:create 参照)。
        if (gameId.length > 128) return reply({ ok: false, error: "not-found" });
        const userId = socket.data.userId;
        if (gameRateLimited(`game:join:${userId}`, 10, 10 * 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        // 切断猶予タイマーが残っていれば解除する (再接続で戻ってきた)。
        cancelGameDisconnectTimer(gameId, userId);
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        if (!(await canJoinChannel(userId, game.channelId))) return reply({ ok: false, error: "denied" });
        // 2026-12-18 日次 #7: 判定→upsert を Game 行ロックのトランザクションで
        // 直列化し、status / 定員をロックの中で再確認する。開始・他参加と
        // 競合しても開始後参加・定員超過にならない。離脱済み既存者の復帰も
        // 定員チェックの対象にする (従来は素通りしていた)。
        const joined = await prisma.$transaction(async (tx) => {
          const locked = await tx.$queryRaw`SELECT id FROM "Game" WHERE id = ${gameId} FOR UPDATE`;
          if (!locked || locked.length === 0) return { ok: false, error: "not-found" };
          const current = await tx.game.findUnique({ where: { id: gameId }, include: { players: true } });
          if (!current) return { ok: false, error: "not-found" };
          if (current.status !== "lobby") return { ok: false, error: "already-started" };
          const existing = (current.players || []).find((p) => p.userId === userId);
          // 2026-11-20 日次スイープ #7: キックされたプレイヤーは再参加できない。
          if (existing?.kickedAt) return { ok: false, error: "kicked" };
          if (existing && !existing.leftAt) return { ok: true };
          const activeCount = (current.players || []).filter((p) => !p.leftAt).length;
          // 2026-12-18 日次 #17: Solo は作成前からあるゲームでも上限 1。
          const cap = normalizeGarticMode(current.mode) === "solo" ? 1 : current.maxPlayers;
          if (activeCount >= cap) return { ok: false, error: "full" };
          // 既存なら復帰 (leftAt を消す)、無ければ新規作成。@@unique([gameId, userId])。
          await tx.gamePlayer.upsert({
            where: { gameId_userId: { gameId, userId } },
            update: { leftAt: null },
            create: { gameId, userId },
          });
          return { ok: true };
        });
        if (!joined.ok) return reply(joined);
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
        // 0141 #18: 128字超え ID は RL・DB 前に弾く (game:create 参照)。
        if (gameId.length > 128) return reply({ ok: false, error: "not-found" });
        const userId = socket.data.userId;
        if (gameRateLimited(`game:leave:${userId}`, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        const me = (game.players || []).find((p) => p.userId === userId);
        if (!me || me.leftAt) return reply({ ok: true, gameId });
        socket.leave(`game:${gameId}`);
        cancelGameDisconnectTimer(gameId, userId);
        // 進行中の離脱: その人のチェーンは残りのプレイヤーで回し続け、
        // 担当ステップはスキップ扱い (GameStep 無しで次へ進む)。
        // 本体は applyGameLeave (切断時の離脱と共通)。
        await applyGameLeave(gameId, userId);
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
        // 0141 #18: 128字超え ID は RL・DB 前に弾く (game:create 参照)。
        if (gameId.length > 128) return reply({ ok: false, error: "not-found" });
        if (targetId.length > 128) return reply({ ok: false, error: "invalid-target" });
        const userId = socket.data.userId;
        // 2026-11-20 日次 #3: ソケット側のキックにも REST と同じ枠 (10回/分) を付ける。
        if (gameRateLimited(`game:kick:${userId}`, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        // 2026-12-18 日次 #17: 除名・退出したホストがキックできないよう
        // チャンネル参加権限も確認する。
        if (!(await canJoinChannel(userId, game.channelId))) return reply({ ok: false, error: "denied" });
        if (game.hostId !== userId) return reply({ ok: false, error: "not-host" });
        const target = (game.players || []).find((p) => p.userId === targetId);
        if (!target || target.leftAt || targetId === userId) return reply({ ok: false, error: "invalid-target" });
        // 2026-12-18 日次 #2: leftAt 更新は Game 行ロックの中で行い、開始
        // トランザクションと直列化する (applyGameLeave と同じ理由)。
        const kicked = await prisma.$transaction(async (tx) => {
          const locked = await tx.$queryRaw`SELECT id FROM "Game" WHERE id = ${gameId} FOR UPDATE`;
          if (!locked || locked.length === 0) return false;
          const current = await tx.game.findUnique({ where: { id: gameId }, select: { hostId: true } });
          if (!current || current.hostId !== userId) return false;
          const currentTarget = await tx.gamePlayer.findUnique({ where: { gameId_userId: { gameId, userId: targetId } } });
          if (!currentTarget || currentTarget.leftAt) return false;
          await tx.gamePlayer.update({ where: { id: currentTarget.id }, data: { leftAt: new Date(), kickedAt: new Date() } });
          return true;
        });
        if (!kicked) return reply({ ok: false, error: "invalid-target" });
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
      // catch でも参照するため gameId 抽出は try の外 (0141 C班申し送り修正)。
      const gameId = typeof payload?.gameId === "string" ? payload.gameId : (typeof payload === "string" ? payload : "");
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // 0141 #18: 128字超え ID は RL・DB 前に弾く (game:create 参照)。
        if (gameId.length > 128) return reply({ ok: false, error: "not-found" });
        const userId = socket.data.userId;
        if (gameRateLimited(`game:start:${userId}`, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        // 2026-12-18 日次 #17: 除名・退出したホストが開始できないよう
        // チャンネル参加権限も確認する。
        if (!(await canJoinChannel(userId, game.channelId))) return reply({ ok: false, error: "denied" });
        if (game.hostId !== userId) return reply({ ok: false, error: "not-host" });
        if (game.status !== "lobby") return reply({ ok: false, error: "already-started" });
        const order = gameOrderOf(game).filter((p) => !p.leftAt);
        // 2026-11-27 日次 #3: 開始人数はモード別 (REST 開始と同一)。
        // solo → 1 人以上で可、crowd → 9 人以上が必要、それ以外は 2 人以上。
        const minPlayers = gameMinPlayersFor(game.mode);
        if (order.length < minPlayers) return reply({ ok: false, error: "need-players" });
        // 2026-12-18 日次 #17: Solo は 1 人ちょうどでだけ開始できる
        // (上限強制前に作られた複数人ロビーもここで止める)。
        if (normalizeGarticMode(game.mode) === "solo" && order.length > 1) return reply({ ok: false, error: "too-many-players" });
        // ロビーのメンバーに「開始中…」を見せる (ホストの開始ボタンと同じ
        // タイミング)。game:state が届くか失敗して state が送られるまで表示する。
        io.to(`game:${gameId}`).emit("game:starting", { gameId });
        if (game.channelId) io.to(`channel:${game.channelId}`).emit("game:starting", { gameId });
        // チェーンは plan.chainCount 本 (sandwich → 2N、solo → 6、それ以外 → N)。
        // position = 開始時のプレイヤー順序の巡回 (applyGameStart と同一)。
        // (gameId, position) の一意制約のため position は重複しない。
        // createMany と status 更新は1トランザクションにまとめる（途中で止まると
        // チェーンだけ残った開始不能なゲームになる）。再試行で unique に当たらない
        // よう skipDuplicates も付ける。
        // 196V (P2-15): 開始の二重実行で stepEndsAt が書き直されないよう、
        // status 更新を条件付き (updateMany + status: "lobby") にする。
        // ソケット開始と REST 開始が同時にロビー判定を通過しても、片方だけが
        // 通り、もう片方は already-started になる (advanceGameStep と同じパターン)。
        // G-01/G-02/G-09: 開始プラン (モード別の初回 status・currentStep・締め切りと、
        // カスタムお題の step 0 事前配布) は buildGameStartPlan が決める。
        // REST 開始 (src/app/api/games/[id]/start/route.ts) と同一。
        // 2026-12-18 日次 #2/#7: Game 行ロックの中でプレイヤーを読み直し、
        // 在籍者だけで order を確定してから leftAt 済み行を削除する。
        // 割り当て (assignmentOf) は players 全員の順序で計算するため、
        // ロビー離脱・キック者の行が残るとチェーン本数と人数がずれて
        // assignment=null の人が出ていた。join / leave / kick も同じ
        // ロックを取るので、開始との競合で order がずれることはない。
        const started = await prisma.$transaction(async (tx) => {
          const locked = await tx.$queryRaw`SELECT id FROM "Game" WHERE id = ${gameId} FOR UPDATE`;
          if (!locked || locked.length === 0) return { ok: false, error: "not-found" };
          const current = await tx.game.findUnique({ where: { id: gameId } });
          if (!current) return { ok: false, error: "not-found" };
          if (current.hostId !== userId) return { ok: false, error: "not-host" };
          if (current.status !== "lobby") return { ok: false, error: "already-started" };
          const players = await tx.gamePlayer.findMany({ where: { gameId }, orderBy: { joinedAt: "asc" } });
          const order = players.filter((p) => !p.leftAt);
          if (order.length < gameMinPlayersFor(current.mode)) return { ok: false, error: "need-players" };
          if (normalizeGarticMode(current.mode) === "solo" && order.length > 1) return { ok: false, error: "too-many-players" };
          const plan = buildGameStartPlan(current, order.length);
          const updated = await tx.game.updateMany({
            where: { id: gameId, status: "lobby" },
            data: { status: plan.status, currentStep: plan.currentStep, stepEndsAt: plan.stepEndsAt },
          });
          if (updated.count === 0) return { ok: false, error: "already-started" };
          await tx.gamePlayer.deleteMany({ where: { gameId, leftAt: { not: null } } });
          const chainCount = plan.chainCount ?? order.length;
          await tx.gameChain.createMany({
            data: Array.from({ length: chainCount }, (_, i) => ({ gameId, originUserId: order[i % order.length].userId, position: i })),
            skipDuplicates: true,
          });
          if (plan.prefillPrompts) {
            const chains = await tx.gameChain.findMany({ where: { gameId }, orderBy: { position: "asc" } });
            // prefill は先頭 N (= order.length) チェーンにだけ step 0 行を作る
            // (applyGameStart と同一。余分なチェーンには作らない)。
            const prefillRows = chains
              .slice(0, order.length)
              .map((c, i) => {
                const text = plan.prefillPrompts[i];
                if (typeof text !== "string") return null;
                return { chainId: c.id, stepIndex: 0, kind: "prompt", authorId: c.originUserId, text };
              })
              .filter((r) => r !== null);
            if (prefillRows.length > 0) {
              await tx.gameStep.createMany({ data: prefillRows, skipDuplicates: true });
            }
          }
          return { ok: true };
        });
        if (!started.ok) {
          // 「開始中…」表示を現在の state で消してからエラーを返す。
          const f = await loadGameFull(gameId).catch(() => null);
          if (f) emitGameState(f);
          return reply(started);
        }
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

    // 2026-12-18 日次 #17: 提出の create を Game 行ロックの中で行い、
    // status / currentStep が割り当て判定時と一致すること・提出者が
    // 在籍中であることを再確認する。読み取りと create の間にステップが
    // 進んだ・発表/終了へ遷移した場合は wrong-step で弾き、遅延提出の
    // 行が遷移後に追加されないようにする (advanceGameStep の更新も
    // Game 行をロックするため直列化される)。REST 版は gameApi.ts。
    async function createGameStepChecked(game, assignment, userId, data) {
      try {
        return await prisma.$transaction(async (tx) => {
          const locked = await tx.$queryRaw`SELECT id FROM "Game" WHERE id = ${game.id} FOR UPDATE`;
          if (!locked || locked.length === 0) return { ok: false, error: "not-found" };
          const current = await tx.game.findUnique({ where: { id: game.id }, select: { status: true, currentStep: true } });
          if (!current || current.status !== game.status || current.currentStep !== assignment.stepIndex) {
            return { ok: false, error: "wrong-step" };
          }
          const me = await tx.gamePlayer.findUnique({ where: { gameId_userId: { gameId: game.id, userId } } });
          if (!me || me.leftAt) return { ok: false, error: "not-player" };
          await tx.gameStep.create({ data });
          return { ok: true };
        });
      } catch (e) {
        if (e && e.code === "P2002") return { ok: false, error: "already-submitted" };
        throw e;
      }
    }

    async function submitGameText(socket, payload, acknowledge, expectedKind) {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const gameId = typeof payload?.gameId === "string" ? payload.gameId : "";
        // 0141 #18: 128字超え ID は RL・DB 前に弾く (game:create 参照)。
        if (gameId.length > 128) return reply({ ok: false, error: "not-found" });
        const text = typeof payload?.text === "string" ? payload.text.trim() : "";
        const userId = socket.data.userId;
        if (gameRateLimited(`game:submit:${userId}`, 20, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        if (!text || text.length > 140 || !GAME_TEXT_RE.test(text)) return reply({ ok: false, error: "invalid-text" });
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        // 2026-11-27 日次 #37: game:sync / game:join と同じくチャンネル参加権限を
        // 確認する。開始後にサーバーから退出・除名されたプレイヤーの提出を弾く
        // (GamePlayer の割り当て確認は残す)。
        if (!(await canJoinChannel(userId, game.channelId))) return reply({ ok: false, error: "denied" });
        const assignment = assignmentOf(game, userId);
        if (!assignment) return reply({ ok: false, error: "not-player" });
        // submit-prompt は step 0 のお題、submit-guess は推測文ステップでのみ有効。
        if (assignment.kind !== expectedKind) return reply({ ok: false, error: "wrong-step" });
        const existing = await prisma.gameStep.findFirst({ where: { chainId: assignment.chainId, stepIndex: assignment.stepIndex } });
        // 196V (P2-16): 提出済みのステップへの再提出は拒否する (同一著者の
        // 上書きも不可)。
        if (existing) return reply({ ok: false, error: "already-submitted" });
        // 2026-11-27 日次 #36: 並行する2つの提出で後勝ちにならないよう create
        // 専用にする。片方が先に作ればもう片方は P2002 になり
        // already-submitted を返す (upsert の update はやめる。REST 側と同一の方針)。
        const submitMode = normalizeGarticMode(game.mode);
        const created = await createGameStepChecked(game, assignment, userId, {
          chainId: assignment.chainId, stepIndex: assignment.stepIndex, kind: gameStepDbKind(assignment.stepIndex, submitMode), authorId: userId, text,
        });
        if (!created.ok) return reply(created);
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
        // 0141 #18: 128字超え ID は RL・DB 前に弾く (game:create 参照)。
        if (gameId.length > 128) return reply({ ok: false, error: "not-found" });
        const imageUrl = typeof payload?.imageUrl === "string" ? payload.imageUrl : "";
        const userId = socket.data.userId;
        if (gameRateLimited(`game:submit:${userId}`, 20, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        // 描画は /api/upload ("games") 経由の PNG のみ。自アカウント配下
        // games/ フォルダ・PNG・クエリ無しまで検証する
        // (isValidGameDrawingUrl。REST 版 gameApi.ts と同規則)。
        if (!isValidGameDrawingUrl(imageUrl)) return reply({ ok: false, error: "invalid-image" });
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        // 2026-11-27 日次 #37: game:sync / game:join と同じくチャンネル参加権限を
        // 確認する。開始後にサーバーから退出・除名されたプレイヤーの提出を弾く
        // (GamePlayer の割り当て確認は残す)。
        if (!(await canJoinChannel(userId, game.channelId))) return reply({ ok: false, error: "denied" });
        const assignment = assignmentOf(game, userId);
        if (!assignment) return reply({ ok: false, error: "not-player" });
        if (assignment.kind !== "drawing") return reply({ ok: false, error: "wrong-step" });
        const existing = await prisma.gameStep.findFirst({ where: { chainId: assignment.chainId, stepIndex: assignment.stepIndex } });
        // 196V (P2-16): 提出済みのステップへの再提出は拒否する (同一著者の
        // 上書きも不可)。
        if (existing) return reply({ ok: false, error: "already-submitted" });
        // 2026-11-27 日次 #36: 並行する2つの提出で後勝ちにならないよう create
        // 専用にする。片方が先に作ればもう片方は P2002 になり
        // already-submitted を返す (upsert の update はやめる。REST 側と同一の方針)。
        // G-07: Knock-Off の step 0 は描くお題 (文) も一緒に残す。発表で「何を描いたか」、
        // Score の「最初のお題」として使う。s>=1 の絵には文は付けない。
        const drawMode = normalizeGarticMode(game.mode);
        const subjectText = drawMode === "knockoff" && assignment.stepIndex === 0 ? (assignment.sourceText ?? null) : null;
        const created = await createGameStepChecked(game, assignment, userId, {
          chainId: assignment.chainId, stepIndex: assignment.stepIndex, kind: "drawing", authorId: userId, imageUrl, text: subjectText,
        });
        if (!created.ok) return reply(created);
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
        // 0141 #18: 128字超え ID は RL・DB 前に弾く (game:create 参照)。
        if (gameId.length > 128) return reply({ ok: false, error: "not-found" });
        // 2026-11-27 日次 #6: Crowd は最大 30 チェーンで発表に 30 回の next を
        // 要するため、10回/分では発表が途中で止まる。60回/分に緩める (REST 版も同じ)。
        if (gameRateLimited(`game:next:${socket.data.userId}`, 60, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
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
        // 0141 #18: 128字超え ID は RL・DB 前に弾く (game:create 参照)。
        if (gameId.length > 128) return reply({ ok: false, error: "not-found" });
        // 2026-11-20 日次 #3: ソケット側の発表再送にも 10回/分 を付ける
        // (毎回 loadGameFull + 全チェーン再送のため連打されると重い)。
        if (gameRateLimited(`game:reveal:${socket.data.userId}`, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        // 2026-12-18 日次 #17: 除名・退出したプレイヤーが全チェーンを
        // 取得できないよう、チャンネル参加権限も確認する。
        if (!(await canJoinChannel(socket.data.userId, game.channelId))) return reply({ ok: false, error: "denied" });
        if (game.status !== "reveal") return reply({ ok: false, error: "not-reveal" });
        const isPlayer = (game.players || []).some((p) => p.userId === socket.data.userId);
        const isSpectator = !isPlayer && !!gameSpectators.get(gameId)?.has(socket.data.userId);
        if (!isPlayer && !isSpectator) return reply({ ok: false, error: "denied" });
        emitGameRevealTo(socket, game, gameRevealIndex.get(gameId) || 0);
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
        // 0141 #18: 128字超え ID は RL・DB 前に弾く (game:create 参照)。
        if (gameId.length > 128) return reply({ ok: false, error: "not-found" });
        // 2026-11-20 日次 #3: ソケット側の再同期にも 10回/分 を付ける。
        if (gameRateLimited(`game:sync:${socket.data.userId}`, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        // 切断猶予タイマーが残っていれば解除する (再接続で戻ってきた)。
        cancelGameDisconnectTimer(gameId, socket.data.userId);
        const game = await loadGameFull(gameId);
        if (!game) return reply({ ok: false, error: "not-found" });
        if (!(await canJoinChannel(socket.data.userId, game.channelId))) return reply({ ok: false, error: "denied" });
        const isPlayer = (game.players || []).some((p) => p.userId === socket.data.userId && !p.leftAt);
        if (isPlayer) socket.join(`game:${gameId}`);
        socket.emit("game:state", serializeGamePublic(game));
        if (isPlayer) {
          const assignment = assignmentOf(game, socket.data.userId);
          if (assignment) socket.emit("game:step-assigned", { gameId, assignment });
          if (game.status === "reveal") emitGameRevealTo(socket, game, gameRevealIndex.get(gameId) || 0);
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
        // 0141 #18: 128字超え ID は RL・DB 前に弾く (game:create 参照)。
        if (gameId.length > 128) return reply({ ok: false, error: "not-found" });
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
        if (game.status === "reveal") emitGameRevealTo(socket, game, gameRevealIndex.get(gameId) || 0);
        reply({ ok: true, gameId });
      } catch (e) {
        process.stderr.write(`[error] game:watch failed: ${e instanceof Error ? e.message : String(e)}\\n`);
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("game:unwatch", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        // 2026-12-13 ソケット監査 #15: トークン再確認＋ID 128字上限＋
        // レート制限 (30回/分)。ack には検証済み ID だけを返す
        // (従来は未検証の長大 gameId をそのままエコーしていた)。
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const gameId = typeof payload?.gameId === "string" ? payload.gameId : (typeof payload === "string" ? payload : "");
        if (!gameId || gameId.length > 128) return reply({ ok: false, error: "denied" });
        if (gameRateLimited("game:unwatch:" + socket.data.userId, 30, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        socket.leave(`game:${gameId}`);
        removeGameSpectator(gameId, socket.data.userId);
        reply({ ok: true, gameId });
      } catch {
        reply({ ok: false, error: "failed" });
      }
    });

    // ---- スマッシュ対戦 オンライン (fighter:*) ----
    // サーバー権威: エンジンはサーバー側だけで回し、30Hz でスナップショットを送る。
    // クライアントは描画のみ (ロールバック無し)。
    socket.on("fighter:create", async (payload, acknowledge) => {
      let reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        if (payload && typeof payload.protocolVersion === "number" && payload.protocolVersion !== FIGHTER_PROTOCOL_VERSION) return reply({ ok: false, error: "version-outdated" });
        const userId = socket.data.userId;
        // O-NEW227: 同じ操作IDの再送は前回の結果を返し、部屋を二重作成しない。
        const opDedupe = fighterOpDedupeBegin(userId, "fighter:create", payload);
        if (opDedupe && opDedupe.cachedPromise) return reply(await opDedupe.cachedPromise);
        if (opDedupe) { const rawReply = reply; reply = (res) => { opDedupe.finish(res); return rawReply(res); }; }
        if (gameRateLimited("fighter:create:" + userId, 5, 60 * 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        // P0-H + O-GRIEF: 切断・放置/自滅ペナルティのゲート (切断3回以上・放置/自滅5回以上で30分間の利用停止)。
        const gate = await fighterCheckPlayGate(userId);
        if (gate.blocked) return reply(fighterSuspendedReply(gate));
        // O-NEW116: 現在の所属からの離脱は、パスワード形式・elite/
        // beginners ゲート等の検証を全て通ってから行う (下の match 生成
        // 直前)。作成に失敗しても元の部屋・観戦・QPキューに残れる。
        const stageId = typeof payload?.stageId === "string" && fighterGetStage(payload.stageId).id === payload.stageId
          ? payload.stageId
          : FIGHTER_STAGES[Math.floor(Math.random() * FIGHTER_STAGES.length)].id;
        // P1 のキャラクター (指定なし・不正値はマリオ)。
        const p1Char = typeof payload?.charId === "string" && Object.hasOwn(FIGHTER_CHARACTERS, payload.charId)
          ? payload.charId
          : "mario";
        const p1Color = fighterColorOf(payload);
        const id = fighterMakeCode();
        const name = socket.data.displayName || "プレイヤー1";
        // ルール (クライアントが送る。なければ既定 3ストック・時間なし)。
        // P1-10: ストック 1〜99・時間 0〜5940秒 (99分) まで受け付ける (R-1906-NEW9)。
        const stocks = typeof payload?.stocks === "number" ? Math.max(1, Math.min(99, Math.floor(payload.stocks))) : 3;
        const timeLimit = typeof payload?.timeLimit === "number" ? Math.max(0, Math.min(5940, Math.floor(payload.timeLimit))) : 0;
        // S-2911-NEW154: タイム戦 (本家 Time)。true のとき無限ストック・
        // ポイント制 (fighterCreateMatchState が読む。制限時間の指定が
        // なければ既定 2:30)。送らなければストック戦。
        const timeBattle = payload?.timeBattle === true;
        // R-1906-NEW3/NEW4/NEW7: ダメージハンデ (スロット順 0〜300%)・
        // アンダードッグブースト・先に○勝 (0 = なし、2/3/5)。
        const handicaps = Array.isArray(payload?.handicaps) ? payload.handicaps.slice(0, 8).map((h) => typeof h === "number" ? Math.max(0, Math.min(300, Math.floor(h))) : 0) : [];
        const underdogBoost = payload?.underdogBoost === true;
        const firstTo = [2, 3, 5].includes(Math.floor(payload?.firstTo ?? 0)) ? Math.floor(payload.firstTo) : 0;
        // O-HP: 体力制 (0 = % 制、100/150/200/250/300)。コード招待戦でも選べる。
        // ローカル対戦も同じ createMatch の staminaHp で選べる (UI は視覚ラウンド)。
        const staminaHp = [100, 150, 200, 250, 300].includes(Math.floor(payload?.staminaHp ?? 0)) ? Math.floor(payload.staminaHp) : 0;
        // O-NEW109: 操作設定はプレイヤー別 (作成者自身の分。match 側の
        // 1組は state フォールバック値として残す)。
        const ctl = fighterSanitizeCtl(payload);
        const tapJump = ctl.tapJump;
        const stickSensitivity = ctl.stickSensitivity;
        const abSmash = ctl.abSmash;
        // O-NEW84: オンライン対戦ではポーズ不可。部屋主の設定は無視して常に OFF
        // (本家スマブラSP のオンライン対戦にポーズはない。V-2417-NEW1 の ON 既定は廃止)。
        const pausing = false;
        // P1-3: 作成者のステージ希望 (第1〜第3希望) を保存する。stageId は
        // 引き続き仮のステージとして使う (参加者が来るまで決まらないため)。
        const stageWishes = fighterSanitizeStageWishes(payload?.stageWishes);
        // N-FFA-ONLINE / N-FFA-58-S3: 3〜8人乱闘 (maxPlayers 2〜8。2 = 従来の 1v1)。
        // (payload.maxPlayers が無いときは 2。?? 2 を両方に付けないと NaN になる。)
        const maxPlayers = [2, 3, 4, 5, 6, 7, 8].includes(Math.floor(payload?.maxPlayers ?? 2)) ? Math.floor(payload?.maxPlayers ?? 2) : 2;
        // N-HOSTSTAGE: アリーナのステージ種別 (本家: 種別のみ選ぶ)。作成者の
        // stageId は choice のときの作成者自身の希望として stagePicks に残す
        // (それ以外の種別では開始時にランダムで決まるため使わない)。
        const stageMode = fighterSanitizeStageMode(payload?.stageMode);
        const stagePicks = { [userId]: stageId }; // O-NEW203: userId -> stageId
        // N-QP-FSITEM / N-QP-TEAM: FSメーター・アイテム・チーム戦 (コード対戦の
        // ルール選択)。チーム戦は 4人部屋 (2v2) のときだけ有効。
        const fsMeterOn = payload?.fsMeterOn === true;
        const itemsOn = payload?.itemsOn === true;
        const teamMode = payload?.teamMode === true && maxPlayers === 4;
        // O-NEW107: 味方攻撃 (チーム戦のときだけ。既定オフ。本家 Team
        // Battle: 既定オフ・オプションでオン。オンライン本家は常に無効
        // だが xcord はコード対戦/アリーナでホストがオンにできる)。
        const teamAttack = teamMode && payload?.teamAttack === true;
        // O-COOP-2: 協力プレイ (コード対戦でも組めるようにする。クイックプレイと
        // 同じくチーム戦 4人部屋のときだけ)。作成者はスロット 1+2 を占める。
        const coopCharId = teamMode && typeof payload?.coopCharId === "string" && Object.hasOwn(FIGHTER_CHARACTERS, payload.coopCharId)
          ? payload.coopCharId : null;
        // S-2211-02/03-B: ふっとび率・ハザード (コード対戦のルール選択)。
        // 不正値は既定 (1.0・ON) に寄せる (0.1 刻みに丸める)。
        const launchRate = typeof payload?.launchRate === "number"
          ? Math.round(Math.max(0.5, Math.min(2.0, payload.launchRate)) * 10) / 10 : 1;
        const hazardsOn = payload?.hazardsOn === false ? false : true;
        // N-ARENA: バトルアリーナ化 (arena: true のときだけ)。パスワードは
        // 数字のみ最大8桁。arena でない従来のコード対戦は一切変わらない。
        const isArena = payload?.arena === true;
        // N-2811-NEW4: 公開アリーナ (一覧に載せる)。既定は非公開 (コード参加のみ)
        // で、従来の挙動は変わらない。非アリーナのコード対戦では意味を持たない。
        // N-2811-NEW7: 公開範囲 (3値)。visibility があればそれを優先し、
        // 無ければ旧 isPublic から読む (旧クライアント互換)。isPublic は
        // 旧クライアント向けに残し、visibility から導出して常に一致させる。
        const arenaVisibility = isArena ? fighterSanitizeArenaVisibility(payload?.visibility, payload?.isPublic) : "private";
        const isPublic = arenaVisibility === "public";
        const maxSpectators = typeof payload?.maxSpectators === "number"
          ? Math.max(0, Math.min(8, Math.floor(payload.maxSpectators))) : 8;
        const arenaPwRaw = payload?.arenaPassword;
        const arenaPwStr = typeof arenaPwRaw === "string" ? arenaPwRaw
          : (typeof arenaPwRaw === "number" ? String(arenaPwRaw) : "");
        let arenaPasswordHash = null;
        let arenaPasswordSalt = null;
        if (isArena && arenaPwStr.length > 0) {
          if (!/^\d{1,8}$/.test(arenaPwStr)) return reply({ ok: false, error: "invalid-password" });
          arenaPasswordSalt = crypto.randomBytes(8).toString("hex");
          arenaPasswordHash = fighterArenaPasswordHash(arenaPwStr, arenaPasswordSalt);
        }
        // N-2306-NEW1: ローテーション (本家「Battle Arena」の6択。チーム戦は
        // Winner / Loser Leaves のみ、それ以外は既定の下位1人へ寄せる)。
        const rotation = fighterSanitizeArenaRotation(payload?.rotation, teamMode, maxPlayers);
        // N-2306-NEW5 / N-0706-NEW5: アリーナのタイプ (本家「Battle Arena」の
        // 8種のうち amiibo バトルを除く7種。ゲートが必要なのは elite / beginners
        // のみで、他のタイプはラベルとして通す)。
        // elite は作成者がエリートのファイターを1つでも持つことが条件、
        // beginners は持たないことが条件 (本家「Battle Arena」)。
        const arenaType = fighterSanitizeArenaType(payload?.arenaType);
        if (isArena && (arenaType === "elite" || arenaType === "beginners")) {
          const hasElite = await fighterUserHasAnyElite(userId);
          if (arenaType === "elite" && !hasElite) return reply({ ok: false, error: "not-elite" });
          if (arenaType === "beginners" && hasElite) return reply({ ok: false, error: "is-elite" });
        }
        // N-QP-TEAM: スロットごとのチーム (-1 = チームなし)。作成者は赤 (0) が
        // 既定で、UI で青 (1) も選べる。参加者は fighter:join で選ぶ。
        // O-NEW116: 検証を全て通ったので、ここで現在の所属を離脱する。
        // O-NEW169: 作成確定時に他所属 (他アリーナ待機列・観戦待ち含む)
        // を全て解除する (従来は待機列・観戦待ちが残り昇格で奪われた)。
        fighterClearOtherAffiliations(socket, null, {});
        const teams = Array.from({ length: maxPlayers }, () => -1);
        teams[0] = teamMode ? (payload?.team === 1 ? 1 : 0) : -1;
        // O-COOP-2: 協力のとき作成者の相方 (スロット2) も同じチームにする。
        if (coopCharId) teams[1] = teams[0];
        const match = {
          id, status: "waiting", stageId, stageWishes,
          // R-P1-1: 最初に選んだルール (リマッチはこの値で再戦する。
          // state.fighters[].stocks は試合中に減る「残りストック」のため使わない)。
          stocks, timeLimit, timeBattle, staminaHp, tapJump, stickSensitivity, abSmash, pausing,
          firstTo, handicaps, underdogBoost,
          // V-2417-NEW1: ポーズの状態 (pauseCount は試合ごとの回数)。
          pauseCount: [0, 0], pauseTick: -1, pauseTimer: null, pauseUntilMs: 0,
          userPausedBy: null, disconnectPausedSlots: [], // O-NEW216
          // N-FFA-ONLINE: 乱闘の人数 (2 = 従来の 1v1)。
          maxPlayers, stageMode, stagePicks, fsMeterOn, itemsOn, teamMode, teamAttack, launchRate, hazardsOn, teams, coop: !!coopCharId,
          // N-ARENA: アリーナ情報 (非アリーナでも値は入るが、挙動は変わらない)。
          arena: isArena, isPublic, arenaVisibility, hostUserId: userId, maxSpectators, spectators: [],
          // N-2306-NEW1/3/5/7/8: ローテーション・タイプ・待機列・ログ・
          // 試合数・連勝数・観戦待ち・CPU 代打 (アリーナ以外でも値は入るが
          // 挙動はアリーナのときだけ変わる)。
          rotation, arenaType, waitingQueue: [], pendingSpectators: [],
          // N-0706-NEW6/NEW7: 部屋BGM (ロビー曲)・ボイスチャットの可否。
          bgm: fighterSanitizeArenaBgm(payload?.bgm),
          voiceEnabled: payload?.voiceEnabled === true,
          arenaLog: [], arenaBattles: 0, arenaStreaks: {},
          setWins: null, // R-1906-NEW7: セット戦の勝利数 (スロット順。初回終了時に作る)。
          cpuSlots: Array.from({ length: maxPlayers }, () => false),
          cpuTakeoverTimers: Array.from({ length: maxPlayers }, () => null),
          arenaPasswordHash, arenaPasswordSalt,
          tickTimeMs: 0, specEmitMs: 0, specEmits: 0, specLastSentAt: 0,
          state: maxPlayers === 2
            ? fighterCreateMatchState({ stageId, p1Name: name, p2Name: "対戦相手", p1Char, stocks, timeLimit, timeBattle, staminaHp, tapJump, stickSensitivity, abSmash, fsMeterOn, itemsOn, teamMode, teamAttack, launchRate, hazardsOn, handicaps, underdogBoost, p1Ctl: ctl })
            : fighterCreateMatchState({ stageId, players: Array.from({ length: maxPlayers }, (_, i) => ({ name: i === 0 ? name : (coopCharId && i === 1 ? name : "対戦相手"), charId: i === 0 ? p1Char : (coopCharId && i === 1 ? coopCharId : "link"), team: teams[i], ...((i === 0 || (coopCharId && i === 1)) ? ctl : {}) })), stocks, timeLimit, timeBattle, staminaHp, tapJump, stickSensitivity, abSmash, fsMeterOn, itemsOn, teamMode, teamAttack, launchRate, hazardsOn, handicaps, underdogBoost }),
          // 196F: 各スロットのカラー番号。fighter:start で全員に送る。
          // O-NEW195: 作成 coop の相方 (スロット2) も本人の色にする (QP/join と統一)。
          colors: Array.from({ length: maxPlayers }, (_, i) => (i === 0 || (coopCharId && i === 1) ? p1Color : 0)),
          players: Array.from({ length: maxPlayers }, (_, i) => (i === 0 || (coopCharId && i === 1) ? { userId, socketId: socket.id, name, slot: i + 1, rttMs: [], ctl } : null)),
          inputs: Array.from({ length: maxPlayers }, () => ({ ...FIGHTER_EMPTY_INPUT })),
          seqs: Array.from({ length: maxPlayers }, () => 0),
          createdAt: Date.now(), lastActive: Date.now(),
          interval: null, tickCount: 0, lastTickAt: 0,
          disconnectTimers: Array.from({ length: maxPlayers }, () => null),
          // 139 P0-0/P0-D/P0-E: ティック・遅延・入力キューの状態。
          accMs: 0, simTick: 0, delayFrames: FIGHTER_DELAY_MIN,
          inputQueue: Array.from({ length: maxPlayers }, () => []), lastApplied: Array.from({ length: maxPlayers }, () => ({ ...FIGHTER_EMPTY_INPUT })),
          dropCount: Array.from({ length: maxPlayers }, () => 0), dropAt: Array.from({ length: maxPlayers }, () => []), hasTickedInput: Array.from({ length: maxPlayers }, () => false),
          lastDelayChangeAt: 0, netInterval: null,
          // P0-H: ペナルティ判定用の時刻 (試合開始・各スロットの切断)。
          fightStartedAt: 0, disconnectStartedAt: Array.from({ length: maxPlayers }, () => 0), tickHistory: [],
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
        if (payload && typeof payload.protocolVersion === "number" && payload.protocolVersion !== FIGHTER_PROTOCOL_VERSION) return reply({ ok: false, error: "version-outdated" });
        const userId = socket.data.userId;
        // B1 (2026-11-21 01:41 #10): 未知コード1回ごとに DB findUnique が走るため 10回/分で制限する。
        if (gameRateLimited("fighter:join:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = (typeof payload?.matchId === "string" ? payload.matchId : (typeof payload === "string" ? payload : "")).trim().toUpperCase();
        let match = fighterMatches.get(code);
        // P-D2: メモリに無ければ DB から復元を試みる (起動直後の再参加など)。
        if (!match) match = await fighterRestoreOneMatch(code);
        if (!match) return reply({ ok: false, error: "not-found" });
        // O-NEW89: 試合中にキックされたプレイヤーの再入場を拒否する
        // (本家 GameFAQs 報告: 試合中にホストに BAN されるとそのアリーナに
        // 再入場不可)。記録は match.kickedUserIds (アリーナ存続中のみ有効)。
        // レート制限の後・パスワード照合より前。ここで返すと現在の試合から
        // 抜ける前に拒否できる (副作用なし)。キックされた側のスロットは
        // 既に空いているため、復帰分岐 (existingSlot) には当たらない。
        if (match.kickedUserIds instanceof Set && match.kickedUserIds.has(userId)) return reply({ ok: false, error: "kicked" });
        // O-NEW116: 現在の所属からの離脱は全検証 (パスワード・満員・
        // 協力ペア・作成者不在・ペナルティ・タイプ・公開範囲・ブロック)
        // を通ってから行う (下の参加処理直前)。参加に失敗しても元の
        // 部屋・QPキューに残れる。復帰分岐 (existingSlot) は検証列の
        // 先頭のまま (同一試合への復帰で離脱しない)。
        const name = socket.data.displayName || "プレイヤー2";
        const existingSlot = match.players.findIndex((p) => p && p.userId === userId);
        if (existingSlot >= 0) {
          // O-NEW169: 復帰時も他所属を解除する (別アリーナ観戦の残りで
          // 自分の試合の入力が全破棄される状態を残さない)。
          fighterClearOtherAffiliations(socket, match, { clearSpectateInKeep: true });
          // 切断からの復帰 (同じユーザー)。
          const p = match.players[existingSlot];
          if (match.disconnectTimers[existingSlot]) { clearTimeout(match.disconnectTimers[existingSlot]); match.disconnectTimers[existingSlot] = null; }
          // N-2306-NEW8: CPU 代打が入っていたら外す (本人が戻ったため)。
          if (match.cpuTakeoverTimers && match.cpuTakeoverTimers[existingSlot]) { clearTimeout(match.cpuTakeoverTimers[existingSlot]); match.cpuTakeoverTimers[existingSlot] = null; }
          if (match.cpuSlots && match.cpuSlots[existingSlot]) {
            match.cpuSlots[existingSlot] = false;
            try { io.to("fighter:" + match.id).emit("fighter:cpu-return", { matchId: match.id, slot: existingSlot + 1, name }); } catch { /* noop */ }
            try { io.to("fighter-spec:" + match.id).emit("fighter:cpu-return", { matchId: match.id, slot: existingSlot + 1, name }); } catch { /* noop */ }
          }
          p.socketId = socket.id;
          // O-NEW134: 復帰したら切断記録を消す (相方スロットも)。
          fighterClearDisconnect(match, existingSlot);
          match.players.forEach((pp, idx) => { if (pp && pp.userId === userId) fighterClearDisconnect(match, idx); });
          // O-NEW109: 再参加時に操作設定を更新する (設定を変えて戻って
          // きた場合に反映。相方スロットも同じ設定)。payload に操作設定
          // が無い旧クライアントでは既存 ctl を壊さない。
          if (payload && (typeof payload.tapJump === "boolean" || typeof payload.stickSensitivity === "number" || typeof payload.abSmash === "boolean")) {
            const ctl = fighterSanitizeCtl(payload);
            p.ctl = ctl;
            match.players.forEach((pp, idx) => { if (pp && pp.userId === userId) pp.ctl = ctl; });
            for (let idx = 0; idx < match.players.length; idx++) {
              if (match.players[idx] && match.players[idx].userId === userId) fighterApplyCtlToFighter(match, idx);
            }
          }
          // O-COOP: 協力試合では同じユーザーのもう1スロット (相方) も復帰させる
          // (相方の socketId が null のままだと bits2 が無視されて相方が動けない)。
          match.players.forEach((pp, idx) => {
            if (idx === existingSlot || !pp || pp.userId !== userId) return;
            if (match.disconnectTimers[idx]) { clearTimeout(match.disconnectTimers[idx]); match.disconnectTimers[idx] = null; }
            // N-2306-NEW8: 相方スロットの CPU 代打も外す。
            if (match.cpuTakeoverTimers && match.cpuTakeoverTimers[idx]) { clearTimeout(match.cpuTakeoverTimers[idx]); match.cpuTakeoverTimers[idx] = null; }
            if (match.cpuSlots && match.cpuSlots[idx]) {
              match.cpuSlots[idx] = false;
              try { io.to("fighter:" + match.id).emit("fighter:cpu-return", { matchId: match.id, slot: idx + 1, name }); } catch { /* noop */ }
              try { io.to("fighter-spec:" + match.id).emit("fighter:cpu-return", { matchId: match.id, slot: idx + 1, name }); } catch { /* noop */ }
            }
            pp.socketId = socket.id;
            match.seqs[idx] = 0;
            match.inputs[idx] = { ...FIGHTER_EMPTY_INPUT };
            match.inputQueue[idx] = [];
            match.lastApplied[idx] = { ...FIGHTER_EMPTY_INPUT };
          });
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
          // NEW-1: 相手スロットに生きているソケットが無い場合は再開しない
          // (片方だけ戻って相手不在のまま最大30秒タダ殴りできるのを防ぐ)。
          // paused のままにし、戻ってきた側へ opponent-disconnected を送る。
          // 相手の切断タイマーが切れれば fighterLeaveMatch の結末
          // (片方だけなら相手の勝ち、両方なら引き分け) が付く。
          if (match.status === "paused") {
            // N-FFA-ONLINE: 自分以外に生きているソケットがあれば再開する
            // (1v1 では従来の相手スロット判定と同一)。
            // O-NEW216: 外すのは自分の切断ポーズ原因だけ。ユーザーポーズ
            // や他人の切断原因が残れば試合は止まったままにする。
            const anyOtherLive = match.players.some((p, i) => i !== existingSlot && p && (p.socketId || (match.cpuSlots && match.cpuSlots[i])));
            // 先に戻っていた人の原因も一緒に外す (その人は戻った時点で
            // 相手不在だったため原因が残っている)。CPU代打中の原因も外す。
            const liveSlots = match.players.map((p, i) => (p && (p.socketId || (match.cpuSlots && match.cpuSlots[i])) ? i : -1)).filter((i) => i >= 0);
            if (anyOtherLive) {
              fighterReleaseDisconnectPause(match, liveSlots);
              io.to("fighter:" + match.id).emit("fighter:opponent-reconnected", { matchId: match.id, slot: existingSlot + 1 });
            } else {
              io.to(socket.id).emit("fighter:opponent-disconnected", { matchId: match.id });
            }
          }
          io.to(socket.id).emit("fighter:state", fighterStatePayload(match, socket, null, null));
          // R-P1-2: 終了済みの試合への再参加なら fighter:end を再送する
          // (終了の瞬間に切断していた場合、結果画面が出ないため)。
          if (match.status === "over" && match.endInfo) {
            // O-NEW128: 再送でも本人の戦闘力変動だけに絞る。
            io.to(socket.id).emit("fighter:end", { matchId: match.id, ...fighterEndInfoFor(match.endInfo, userId) });
          }
          return reply({ ok: true, matchId: match.id, you: existingSlot + 1, started: match.status !== "waiting", stageId: match.stageId, ...(match.status === "over" && match.endInfo ? { over: true, endInfo: fighterEndInfoFor(match.endInfo, userId) } : {}) });
        }
        // N-2306-NEW1: ローテーションで待機列に移動した人は、リングへの
        // 再参加ではなく待機列にいることを伝える (fighter:join では入れない)。
        if (match.arena && Array.isArray(match.waitingQueue) && match.waitingQueue.some((q) => q.userId === userId)) {
          return reply({ ok: false, error: "rotated-out" });
        }
        // N-ARENA: パスワード付きアリーナへの新規参加は照合が必要
        // (復帰分岐は上の existingSlot で返っているため、ここは新規参加のみ)。
        if (match.arena && match.arenaPasswordHash) {
          const pwCheck = fighterArenaCheckPassword(match, userId, payload?.password ?? payload?.arenaPassword);
          if (pwCheck !== "ok") return reply({ ok: false, error: pwCheck });
        }
        if (match.status !== "waiting") return reply({ ok: false, error: "already-started" });
        // O-NEW105: アリーナ総人数の上限。既に数えられているメンバー
        // (観戦者・待機列・観戦待ち) のリング移動は総人数を変えないため通す。
        // 再参加 (existingSlot)・待機列 (rotated-out) は上で返っている。
        if (match.arena && !fighterArenaIsMember(match, socket) && fighterArenaIsFull(match)) return reply({ ok: false, error: "arena-full" });
        // N-FFA-ONLINE: 最初の空きスロットに入る (1v1 では従来通りスロット 2)。
        let emptySlot = match.players.findIndex((p) => !p);
        if (emptySlot < 0) return reply({ ok: false, error: "full" });
        // O-COOP-2: 協力参加 (チーム戦 4人部屋のときだけ)。同じチームの空きが
        // 2つ以上あれば両方を取る (本人+相方)。選んだチームに既にメンバーが
        // いる、または空きが 2つ未満の場合はエラーにする (相方と別チームに
        // なるのを防ぐ。作成者が協力で作った部屋では、残りの 2枠が相手チーム)。
        const coopCharId = match.teamMode && match.maxPlayers === 4 && typeof payload?.coopCharId === "string" && Object.hasOwn(FIGHTER_CHARACTERS, payload.coopCharId)
          ? payload.coopCharId : null;
        let coopSlot = -1;
        if (coopCharId) {
          const team = payload?.team === 1 ? 1 : 0;
          const members = match.players.filter((p, i) => p && (match.teams?.[i] ?? -1) === team).length;
          const emptySlots = match.players.map((p, i) => (!p ? i : -1)).filter((i) => i >= 0);
          if (members > 0 || emptySlots.length < 2) return reply({ ok: false, error: "coop-no-pair" });
          coopSlot = emptySlots[1];
        }
        // O-GHOST1: 作成者が待機中に切断していたら、幽霊試合を作らない。
        // players[0].socketId が null = 作成者のソケットが無い (切断済み)。
        // 作成者が戻れば socketId が復活し、再び参加できる。
        if (match.players[0] && !match.players[0].socketId) return reply({ ok: false, error: "creator-gone" });
        // P0-H + O-GRIEF: 切断・放置/自滅ペナルティのゲート (新規参加のみ。既存スロットへの復帰は
        // 対象外で、自分の試合に戻れなくなるのを防ぐ)。
        const gate = await fighterCheckPlayGate(userId);
        if (gate.blocked) return reply(fighterSuspendedReply(gate));
        // N-2306-NEW5: アリーナのタイプによる入場チェック (新規参加のみ)。
        if (match.arena) {
          const typeErr = await fighterArenaCheckTypeGate(match, userId);
          if (typeErr) return reply({ ok: false, error: typeErr, ...fighterGateWarningPart(gate) });
        }
        // N-2811-NEW7: アリーナの公開範囲による入場チェック (新規参加のみ。
        // friends のアリーナは作成者のフレンド以外を弾く)。
        if (match.arena) {
          const visErr = await fighterArenaCheckVisibilityGate(match, userId);
          if (visErr) return reply({ ok: false, error: visErr, ...fighterGateWarningPart(gate) });
        }
        // O-BLK: ブロック関係のある相手の部屋には入れない (本家通り)。
        // 新規参加のみ。既存スロットへの復帰は対象外 (上記の復帰分岐で
        // 既に返っているため、ここには来ない)。
        const hostId = match.players[0] ? match.players[0].userId : null;
        if (hostId && hostId !== userId && (await fighterIsBlocked(userId, hostId))) {
          return reply({ ok: false, error: "blocked", ...fighterGateWarningPart(gate) });
        }
        // O-NEW163: await 中に同時参加でスロットが埋まっていたら上書きしない。
        if (match.status !== "waiting") return reply({ ok: false, error: "already-started" });
        if (match.players.some((p) => p && p.userId === userId)) return reply({ ok: false, error: "already-joined" });
        if (match.players[emptySlot] || (coopSlot >= 0 && match.players[coopSlot])) {
          if (coopSlot >= 0) return reply({ ok: false, error: "coop-no-pair" });
          emptySlot = match.players.findIndex((p) => !p);
          if (emptySlot < 0) return reply({ ok: false, error: "full" });
        }
        // O-NEW116: 全検証を通ったので、ここで現在の所属を離脱する
        // (同一試合の場合は離脱を省略する。観戦解除も確定後に行う)。
        // O-NEW169: 参加確定時に他所属を全て解除する (他アリーナの
        // 待機列・観戦待ち含む。同一アリーナの観戦はリング入りで外す)。
        fighterClearOtherAffiliations(socket, match, { clearSpectateInKeep: true });
        // O-NEW109: 参加者自身の操作設定をスロットに保持する。
        const joinCtl = fighterSanitizeCtl(payload);
        match.players[emptySlot] = { userId, socketId: socket.id, name, slot: emptySlot + 1, rttMs: [], ctl: joinCtl };
        // 参加者のキャラクター指定があれば反映する (指定なし・旧クライアントは
        // 作成時の既定 (リンク) のまま)。まだ試合が始まっていないため、
        // ファイターを作り直しても安全 (体格・ジャンプ回数もキャラ準拠)。
        // スポーンはエンジンの matchSpawns (乱闘は主足場の中央±90) を使う。
        if (typeof payload?.charId === "string" && Object.hasOwn(FIGHTER_CHARACTERS, payload.charId)) {
          const stage = fighterGetStage(match.stageId);
          const spawn = (match.state.matchSpawns && match.state.matchSpawns[emptySlot]) || stage.spawns[emptySlot] || stage.spawns[0];
          const mainPlat = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
          const mainCx = mainPlat ? mainPlat.x + mainPlat.w / 2 : stage.width / 2;
          // O-HP: 体力制のときは参加者も満タン HP で作り直す (移植エンジンが
          // staminaHp を受け取るのはパイプライン実行後。それまでは無視される)。
          match.state.fighters[emptySlot] = fighterCreateFighter(emptySlot + 1, name, spawn, spawn.x < mainCx ? 1 : -1, match.state.fighters[emptySlot].stocks, payload.charId, match.staminaHp ?? match.state.staminaHp ?? 0);
        } else {
          match.state.fighters[emptySlot].name = name;
        }
        // O-NEW112: キャラ指定の作り直しで消えた開始%を戻す (指定なしでも、
        // 前任者の離脱で作り直された空きスロットを再利用する場合は同じく
        // 0%になっているため、どちらでも再適用する)。
        fighterApplyHandicap(match, emptySlot);
        // O-NEW109: 作り直し直後のファイターへ自分の操作設定を写す。
        fighterApplyCtlToFighter(match, emptySlot);
        // 196F: 参加者のカラー番号を記録する。
        if (!match.colors) match.colors = Array.from({ length: match.players.length }, () => 0);
        match.colors[emptySlot] = fighterColorOf(payload);
        // N-HOSTSTAGE: 参加者のステージ希望 (choice のときの自分の希望)。
        // stageId は決め打ちではなく stagePicks に追加し、開始時にその中から
        // ランダムで決める (本家アリーナの「Choice」)。
        if (match.stageMode === "choice" && typeof payload?.stageId === "string") {
          fighterSetStagePick(match, userId, payload.stageId); // O-NEW203
        }
        // N-QP-TEAM: 参加者のチーム選択 (チーム戦のときだけ。0=赤 / 1=青)。
        // fighterCreateFighter の直後 (上で作り直した場合は team=-1) に
        // 記録するため、ここで state 側にも反映する。
        if (match.teamMode) {
          if (!Array.isArray(match.teams)) match.teams = Array.from({ length: match.players.length }, () => -1);
          match.teams[emptySlot] = payload?.team === 1 ? 1 : 0;
          if (match.state.fighters[emptySlot]) match.state.fighters[emptySlot].team = match.teams[emptySlot];
        }
        // O-COOP-2: 相方スロットも同じユーザー・同じチームで埋める (ステージの
        // 再構築はこの後で走るが、players 指定で作り直すため相方のキャラ・
        // チームは引き継がれる)。
        if (coopSlot >= 0) {
          match.coop = true; // O-NEW160: 参加側協力でも相方を操作できるようにする
          match.players[coopSlot] = { userId, socketId: socket.id, name, slot: coopSlot + 1, rttMs: [], ctl: joinCtl };
          const stage = fighterGetStage(match.stageId);
          const spawn = (match.state.matchSpawns && match.state.matchSpawns[coopSlot]) || stage.spawns[coopSlot] || stage.spawns[0];
          const mainPlat = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
          const mainCx = mainPlat ? mainPlat.x + mainPlat.w / 2 : stage.width / 2;
          match.state.fighters[coopSlot] = fighterCreateFighter(coopSlot + 1, name, spawn, spawn.x < mainCx ? 1 : -1, match.state.fighters[coopSlot].stocks, coopCharId, match.staminaHp ?? match.state.staminaHp ?? 0);
          // O-NEW112: 協力相方の作り直しでも開始%を戻す。
          fighterApplyHandicap(match, coopSlot);
          fighterApplyCtlToFighter(match, coopSlot);
          if (!match.colors) match.colors = Array.from({ length: match.players.length }, () => 0);
          match.colors[coopSlot] = fighterColorOf(payload);
          if (match.teamMode) {
            match.teams[coopSlot] = match.teams[emptySlot];
            if (match.state.fighters[coopSlot]) match.state.fighters[coopSlot].team = match.teams[coopSlot];
          }
        }
        // O-NEW94: ステージの決め直しはしない (作成時のステージのまま)。
        // 旧 P1-3 の両者の希望による決め直しは廃止 (本家は形式希望のみ)。
        // N-HOSTSTAGE: コード対戦 (アリーナ相当) は本家通りホストのステージ
        // 決め打ちをしない。参加者の stageId は stagePicks に記録し、開始時に
        // 種別で決める (下記)。O-NEW94: クイックプレイも特定ステージの希望で
        // 決め直さない (作成時に形式希望だけで決めたステージのままにする)。
        const resolvedStage = null;
        if (resolvedStage && resolvedStage !== match.stageId) {
          const stocks = match.state.fighters[0] ? match.state.fighters[0].stocks : 3;
          const timeLimit = match.state.timeLimit ?? 0;
          // S-2911-NEW154: タイム戦 (前試合の state から引く)。
          const timeBattle = match.state.timeBattle ?? false;
          const staminaHp = match.staminaHp ?? match.state.staminaHp ?? 0;
          // S-CTL1: 作成者のタップジャンプ・感度を引き継ぐ。
          const tapJump = match.tapJump ?? match.state.tapJump ?? true;
          const stickSensitivity = match.stickSensitivity ?? match.state.stickSensitivity ?? 1;
          const abSmash = match.abSmash ?? match.state.abSmash ?? false;
          match.stageId = resolvedStage;
          if (match.players.length === 2) {
            const p1Char = match.state.fighters[0] ? match.state.fighters[0].charId : "mario";
            const p2Char = match.state.fighters[1] ? match.state.fighters[1].charId : "link";
            match.state = fighterCreateMatchState({
              stageId: resolvedStage, stocks, timeLimit, timeBattle, staminaHp, tapJump, stickSensitivity, abSmash,
              fsMeterOn: !!match.fsMeterOn, itemsOn: !!match.itemsOn, teamMode: !!match.teamMode, teamAttack: !!match.teamAttack,
              launchRate: match.launchRate ?? match.state?.launchRate ?? 1, hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true,
              p1Name: match.players[0] ? match.players[0].name : "プレイヤー1", p2Name: name,
              p1Char, p2Char, p1Ctl: match.players[0]?.ctl, p2Ctl: match.players[1]?.ctl,
            });
          } else {
            // N-FFA-ONLINE: 3〜4人乱闘は players 指定で作り直す
            // (全員の名前・キャラ・チームを引き継ぐ)。
            const ffaPlayers = match.state.fighters.map((f, i) => ({
              name: match.players[i] ? match.players[i].name : "対戦相手",
              charId: f ? f.charId : "link",
              team: Array.isArray(match.teams) ? (match.teams[i] ?? -1) : (f ? (f.team ?? -1) : -1),
              ...fighterCtlSpread(match, i),
            }));
            match.state = fighterCreateMatchState({
              stageId: resolvedStage, stocks, timeLimit, timeBattle, staminaHp, tapJump, stickSensitivity, abSmash,
              fsMeterOn: !!match.fsMeterOn, itemsOn: !!match.itemsOn, teamMode: !!match.teamMode, teamAttack: !!match.teamAttack,
              launchRate: match.launchRate ?? match.state?.launchRate ?? 1, hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true,
              players: ffaPlayers,
            });
          }
        }
        socket.data.fighterMatchId = match.id;
        socket.join("fighter:" + match.id);
        // N-FFA-ONLINE: 全スロットが埋まったら開始。まだ空きがあれば待機のまま
        // (1v1 では 2 人目が入った時点で埋まるため従来通り即開始)。
        // O-NEW108 (U2案A): アリーナは満員でも自動開始しない (本家に
        // 満員自動開始の記述なし。リング内の誰かが開始を押すまで待機)。
        // コード対戦 (非アリーナ) は現行通り満員で即開始する。
        const filledCount = match.players.filter((p) => p).length;
        if (filledCount < match.players.length || match.arena) {
          fighterEmitLobby(match);
          if (match.arena) fighterEmitArenaUpdate(match);
          return reply({ ok: true, matchId: match.id, you: emptySlot + 1, started: false, stageId: match.stageId, ...fighterGateWarningPart(gate) });
        }
        const { startStageId, stageForm } = fighterBeginMatch(match);
        reply({ ok: true, matchId: match.id, you: emptySlot + 1, started: true, stageId: startStageId, stageForm, ...fighterGateWarningPart(gate) });
      } catch (e) {
        process.stderr.write("[error] fighter:join failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // 疎化スナップショット対応の宣言 (2026-12-17)。送ったソケットにだけ
    // 初期値省略の状態を送る。旧クライアントは送らないため全状態のまま。
    socket.on("fighter:sparse-capable", () => {
      socket.data.fighterSparseCapable = true;
    });

    // R-P1-3: 自分が参加中の対戦を探して復帰する (クイックプレイはコードが
    // ないため、fighter:start を取り逃すと試合に戻れなかった)。
    // ページリロード後やマッチ直後の切断時にクライアントが呼ぶ。
    // 見つかれば matchId を返し、クライアントは fighter:join で再参加する。
    // 終了済みの試合でも endInfo を返し、結果画面を出せるようにする。
    socket.on("fighter:recover", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        if (payload && typeof payload.protocolVersion === "number" && payload.protocolVersion !== FIGHTER_PROTOCOL_VERSION) return reply({ ok: false, error: "version-outdated" });
        const userId = socket.data.userId;
        // B1 (2026-11-21 01:41 #10): 復元は DB スキャンを伴うため 10回/分で制限する。
        if (gameRateLimited("fighter:recover:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        // R-P1-2: 対戦中の試合を優先する。終了済みの古い試合が残っていると
        // (ロビーに戻った後も 180 秒は残る)、リロード時に古い結果画面へ
        // 戻ってしまうため。どちらも無ければ no-match。
        // O-NEW222: 優先順位は対戦中 (fighting/paused) > 待機中 (waiting)
        // > 終了済み。走査順で最初に見つかった待機部屋へ戻され、対戦中
        // 試合が放置される形にしない。各区分内では lastActive が新しい方。
        let overMatch = null;
        let activeMatch = null;
        let waitingMatch = null;
        for (const match of fighterMatches.values()) {
          const slot = match.players.findIndex((p) => p && p.userId === userId);
          if (slot < 0) continue;
          if (match.status === "fighting" || match.status === "paused") {
            if (!activeMatch || (match.lastActive || 0) > (activeMatch.match.lastActive || 0)) activeMatch = { match, slot };
            continue;
          }
          if (match.status !== "over") {
            if (!waitingMatch || (match.lastActive || 0) > (waitingMatch.match.lastActive || 0)) waitingMatch = { match, slot };
            continue;
          }
          // O-NEW197: 終了済みが複数残っていたら一番新しい方 (リマッチ期限が
          // 最も遅い方) を返す。古いアリーナ結果へ戻らないようにする。
          const exp = match.endInfo && typeof match.endInfo.rematchExpiresAt === "number" ? match.endInfo.rematchExpiresAt : (match.lastActive || 0);
          const curExp = overMatch && overMatch.match.endInfo && typeof overMatch.match.endInfo.rematchExpiresAt === "number"
            ? overMatch.match.endInfo.rematchExpiresAt : (overMatch ? (overMatch.match.lastActive || 0) : -1);
          if (!overMatch || exp > curExp) overMatch = { match, slot };
        }
        const liveMatch = activeMatch || waitingMatch;
        if (liveMatch) {
          const { match, slot } = liveMatch;
          return reply({ ok: true, matchId: match.id, you: slot + 1, stageId: match.stageId, quickplay: !!match.quickplay, started: match.status !== "waiting", over: false });
        }
        if (!overMatch) {
          // P-D2: メモリに無ければ DB から復元を試みる (起動直後の再参加など)。
          const restored = await fighterRestoreMatchForUser(userId);
          if (!restored) return reply({ ok: false, error: "no-match" });
          const slot = restored.players.findIndex((p) => p && p.userId === userId);
          return reply({ ok: true, matchId: restored.id, you: slot + 1, stageId: restored.stageId, quickplay: !!restored.quickplay, started: restored.status !== "waiting", over: restored.status === "over", ...(restored.status === "over" && restored.endInfo ? { endInfo: fighterEndInfoFor(restored.endInfo, userId) } : {}) });
        }
        {
          const { match, slot } = overMatch;
          return reply({ ok: true, matchId: match.id, you: slot + 1, stageId: match.stageId, quickplay: !!match.quickplay, started: match.status !== "waiting", over: true, ...(match.endInfo ? { endInfo: fighterEndInfoFor(match.endInfo, userId) } : {}) });
        }
      } catch {
        reply({ ok: false, error: "failed" });
      }
    });

    // N-2811-NEW4: 公開アリーナ一覧＋フレンドのアリーナ表示 (本家「Battle Arena」)。
    // 公開アリーナ (作成時に visibility=public) と、フレンドのホストの
    // アリーナ (公開範囲が public / friends のもの。N-2811-NEW7: private は
    // 一覧に出さない) を返す。コード・パスワード類は返さない。
    // フィルタ: arenaType / maxPlayers / teamMode。UI は FighterOnline.tsx 側。
    socket.on("fighter:list-arenas", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        if (payload && typeof payload.protocolVersion === "number" && payload.protocolVersion !== FIGHTER_PROTOCOL_VERSION) return reply({ ok: false, error: "version-outdated" });
        const userId = socket.data.userId;
        if (gameRateLimited("fighter:list-arenas:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const wantType = typeof payload?.arenaType === "string" && FIGHTER_ARENA_TYPES.includes(payload.arenaType) ? payload.arenaType : null;
        const wantMax = [2, 3, 4, 5, 6, 7, 8].includes(Math.floor(payload?.maxPlayers ?? 0)) ? Math.floor(payload.maxPlayers) : null;
        const wantTeam = typeof payload?.teamMode === "boolean" ? payload.teamMode : null;
        const friendIds = new Set(await fighterFriendUserIds(userId));
        const list = fighterFilterArenaList(fighterMatches.values(), { friendIds, arenaType: wantType, maxPlayers: wantMax, teamMode: wantTeam });
        return reply({ ok: true, public: list.public, friends: list.friends });
      } catch (e) {
        process.stderr.write("[error] fighter:list-arenas failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // ---- クイックプレイ (P1-1 GSP＋マッチメイキング) ----
    socket.on("fighter:quickplay", async (payload, acknowledge) => {
      let reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        if (payload && typeof payload.protocolVersion === "number" && payload.protocolVersion !== FIGHTER_PROTOCOL_VERSION) return reply({ ok: false, error: "version-outdated" });
        const userId = socket.data.userId;
        // O-NEW227: 同じ操作IDの再送は前回の結果を返し、キューへ二重登録しない。
        const opDedupe = fighterOpDedupeBegin(userId, "fighter:quickplay", payload);
        if (opDedupe && opDedupe.cachedPromise) return reply(await opDedupe.cachedPromise);
        if (opDedupe) { const rawReply = reply; reply = (res) => { opDedupe.finish(res); return rawReply(res); }; }
        if (gameRateLimited("fighter:quickplay:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        // P0-H + O-GRIEF: 切断・放置/自滅ペナルティのゲート (クイックプレイも対象)。
        const gate = await fighterCheckPlayGate(userId);
        if (gate.blocked) return reply(fighterSuspendedReply(gate));
        const warningPart = fighterGateWarningPart(gate);
        // 対戦中ならキューに入れない。待機中の自作ルームは、RTT 等の
        // 検証を通ってから抜ける (O-NEW116。検証失敗で元の部屋を失わない)。
        const prev = fighterMatchOf(socket);
        if (prev && (prev.status === "fighting" || prev.status === "paused")) return reply({ ok: false, error: "in-match", ...warningPart });
        const charId = typeof payload?.charId === "string" && Object.hasOwn(FIGHTER_CHARACTERS, payload.charId) ? payload.charId : "mario";
        // O-NEW117: ルールおまかせのときは人数・ステージ形式・協力の
        // 希望を使わない (UI の説明文・無効化と実挙動を揃える)。人数は
        // 1対1 (2人) を既定とする (マッチングのグループ分けが人数別の
        // ため「どの人数にも入れる」形にはできない。UI に明記する)。
        const ruleAny = payload?.ruleAny === true;
        // O-COOP: 協力プレイの相方キャラ (生の値。teamMode・playerCount 判明後に有効化する)。
        const coopCharIdRaw = typeof payload?.coopCharId === "string" && Object.hasOwn(FIGHTER_CHARACTERS, payload.coopCharId) ? payload.coopCharId : null;
        // O-NEW97: クイックプレイのルールはタイム制／ストック制の2系統
        // (本家 SmashWiki「Quickplay」: タイム制は 2:00/2:30/3:00・ストックなし、
        // ストック制は 1〜3本・3:00〜7:00)。旧クライアントや保存済みの無効な
        // 組み合わせ (ストック戦 2:00 等) はここで正規化する (ストック制 3:00)。
        // コード招待戦 (fighter:create) は従来の広い範囲のまま。
        const qpMode = payload?.qpMode === "time" ? "time" : "stock";
        const stocks = qpMode === "time" ? 3 : (typeof payload?.stocks === "number" ? Math.max(1, Math.min(3, Math.floor(payload.stocks))) : 3);
        const timeLimit = qpMode === "time"
          ? fighterSnapQpTimeModeTime(payload?.timeLimit)
          : (typeof payload?.timeLimit === "number"
            ? (Math.floor(payload.timeLimit) === 0 ? 420 : Math.max(180, Math.min(420, Math.floor(payload.timeLimit))))
            : 420);
        // O-HP: 体力制の希望 (0 = % 制、100/150/200/250/300)。それ以外は 0 に寄せる。
        // O-NEW189: ruleAny (ルールおまかせ) では体力制等の希望を受け付けない
        // (改造クライアントが相手へ体力制を押し付けられないようにする)。
        const staminaHp = !ruleAny && [100, 150, 200, 250, 300].includes(Math.floor(payload?.staminaHp ?? 0)) ? Math.floor(payload.staminaHp) : 0;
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
        // O-NEW94: クイックプレイは特定ステージの希望を受け付けない
        // (本家は形式希望のみ)。旧形式の希望が送られてきても無視し、
        // エラーにはしない。stageForm だけをキュー項目に保存する。
        const stageWishes = [];
        // N-STAGEFORM: ステージ形式の希望もキュー項目に保存する。
        const stageForm = ruleAny ? "random" : fighterSanitizeStageForm(payload?.stageForm);
        // N-FFA-ONLINE / N-FFA-58-S3: 乱闘の希望人数 (3〜8。それ以外は 1v1)。
        const playerCount = ruleAny ? 2 : ([3, 4, 5, 6, 7, 8].includes(Math.floor(payload?.playerCount ?? 2)) ? Math.floor(payload.playerCount) : 2);
        // N-QP-FSITEM / N-QP-TEAM: FSメーター・アイテム・チーム戦の希望
        // (クイックプレイのルール選択。本家はルールのトグル)。チーム戦は
        // 4人乱闘 (2v2) のときだけ有効 (1v1・3人では無効化する)。
        const fsMeterOn = !ruleAny && payload?.fsMeterOn === true; // O-NEW189
        const itemsOn = !ruleAny && payload?.itemsOn === true; // O-NEW189
        const teamMode = !ruleAny && payload?.teamMode === true && playerCount === 4;
        // S-2211-02/03-B: ふっとび率・ハザードの希望 (クイックプレイのルール選択)。
        // 不正値は既定 (1.0・ON) に寄せる (0.1 刻みに丸める)。
        const launchRate = !ruleAny && typeof payload?.launchRate === "number"
          ? Math.round(Math.max(0.5, Math.min(2.0, payload.launchRate)) * 10) / 10 : 1; // O-NEW189
        const hazardsOn = !ruleAny && payload?.hazardsOn === false ? false : true; // O-NEW189
        // R-1906-NEW3/NEW4: ダメージハンデ (自分の開始時ダメージ 0〜300%)・
        // アンダードッグブーストの希望 (クイックプレイのルール選択)。
        const handicaps = !ruleAny && Array.isArray(payload?.handicaps) ? payload.handicaps.slice(0, 1).map((h) => typeof h === "number" ? Math.max(0, Math.min(300, Math.floor(h))) : 0) : []; // O-NEW189
        const underdogBoost = !ruleAny && payload?.underdogBoost === true; // O-NEW189
        // O-COOP: 協力プレイの相方キャラ (チーム戦 4人・2v2 のときだけ有効)。
        const coopCharId = teamMode && coopCharIdRaw ? coopCharIdRaw : null;
        // O-COOP: 相方の GSP (協力キャラのレート。未プレイはロースターGSP)。
        // 相方は同一端末のため自分のアカウントに GSP がない。本家は GSP 合算マッチ。
        const coopRating = coopCharId ? (await fighterGetRatingRow(userId, coopCharId)).rating : null;
        // O-QOFF: ルールおまかせのときは相手のルールを採用する
        // (下記 fighterStartQuickplayMatch。ruleAny は上で判定済み)。
        // O-NEW174: await (ペナルティゲート・RTT・レート取得) の間に
        // 待機部屋が開始していたら、開始直後の試合を不戦敗で抜けず
        // in-match で返す (fighter:join の O-NEW163 再確認と同型)。
        const curPrev = fighterMatchOf(socket) || prev;
        const otherFighting = fighterOtherPlayerMatch(socket, null);
        if ((curPrev && (curPrev.status === "fighting" || curPrev.status === "paused"))
          || (otherFighting && (otherFighting.status === "fighting" || otherFighting.status === "paused"))) {
          return reply({ ok: false, error: "in-match", ...warningPart });
        }
        // O-NEW116/161/169: RTT 等の検証を通ったので、待機中の自作
        // ルーム・観戦・待機列・観戦待ちの所属を全て解除する。
        // O-NEW182: 再参加でキューエントリが差し替わる場合、旧socketへ
        // 明示的にキュー外れを通知する (旧画面が待機表示のまま残らない)。
        {
          const prevQp = fighterQuickplayQueue.get(userId);
          if (prevQp && prevQp.socketId && prevQp.socketId !== socket.id) {
            const oldSock = io.sockets.sockets.get(prevQp.socketId);
            if (oldSock) { try { oldSock.emit("fighter:quickplay-removed", { reason: "replaced" }); } catch { /* noop */ } }
          }
        }
        fighterClearOtherAffiliations(socket, null, {});
        // O-NEW109: 操作設定はルールではなく自分の設定のため、ruleAny
        // (おまかせ) のときも受け取る。
        const entry = { userId, socketId: socket.id, charId, stocks, timeLimit, qpMode, staminaHp, rating, elite, stageWishes, stageForm, ruleAny, playerCount, fsMeterOn, itemsOn, teamMode, launchRate, hazardsOn, handicaps, underdogBoost, coopCharId, coopRating, region, blockedIds, joinedAt: Date.now(), rttMs: rtt, lastPingAt: Date.now(), color: fighterColorOf(payload), ctl: fighterSanitizeCtl(payload) };
        fighterQuickplayQueue.set(userId, entry);
        fighterQuickplayTryMatch();
        if (!fighterQuickplayQueue.has(userId)) {
          // すぐマッチした場合は fighter:start が既に送られている。
          return reply({ ok: true, matched: true, rating, elite, ...fighterRankOf(rating), ...warningPart });
        }
        reply({ ok: true, queued: true, rating, elite, allowedDiff: fighterQuickplayAllowedDiff(entry, Date.now()), ...fighterRankOf(rating), ...warningPart });
      } catch (e) {
        process.stderr.write("[error] fighter:quickplay failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("fighter:quickplay-cancel", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // O-NEW226: キュー登録したソケット本人からの取消だけを受ける。
        // 別タブ・古い画面の取消で現行タブの待機を無言で消さない。
        const entry = fighterQuickplayQueue.get(socket.data.userId);
        if (!entry) return reply({ ok: true, removed: false });
        if (entry.socketId && entry.socketId !== socket.id) {
          return reply({ ok: false, error: "not-owner", removed: false });
        }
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
        // B1 (2026-11-21 01:41 #11): 1回あたり最大 ~34 クエリのため 10回/分で制限する。
        if (gameRateLimited("fighter:ratings:" + socket.data.userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const rows = await prisma.fighterRating.findMany({ where: { userId: socket.data.userId }, select: { charId: true, rating: true, wins: true, losses: true, peak: true, streak: true, bestStreak: true } });
        // O-RGSP: 総合戦闘力 = ロースターGSP (全キャラの平均。未プレイは 1500)。
        // NEW-5: 各行に GSP カウント表示用の gsp / gspTotal を載せる。
        // ランク情報 (rank / nextRankAt / peak / streak) も各行に載せる。
        // O-NEW209: ロースターGSP取得とキャラ別カウントを並列化する
        // (従来はキャラごとに count×2 を直列 await していた。結果は同じ)。
        const [rosterGsp, ratings] = await Promise.all([
          fighterGetRosterGsp(socket.data.userId),
          Promise.all(rows.map(async (r) => {
            let gsp = null, gspTotal = null;
            try {
              gspTotal = await prisma.fighterRating.count({ where: { charId: r.charId } });
              const below = await prisma.fighterRating.count({ where: { charId: r.charId, rating: { lt: r.rating } } });
              gsp = below + 1;
            } catch { /* カウント失敗時は null のまま */ }
            const rk = fighterRankOf(r.rating);
            return { ...r, elite: fighterIsElite(r.charId, r.rating, r.wins, r.losses), gsp, gspTotal, rank: rk.rank, nextRankAt: rk.nextRankAt };
          })),
        ]);
        const rosterRank = fighterRankOf(rosterGsp);
        // 最高キャラ (戦闘力が一番高いキャラ。未プレイなら null)。
        const best = ratings.reduce((m, r) => (!m || r.rating > m.rating ? r : m), null);
        const bestChar = best ? {
          charId: best.charId, rating: best.rating, wins: best.wins, losses: best.losses,
          peak: best.peak, streak: best.streak, bestStreak: best.bestStreak,
          rank: best.rank, nextRankAt: best.nextRankAt, elite: best.elite,
        } : null;
        reply({ ok: true, ratings, rosterGsp, rosterRank: rosterRank.rank, rosterNextRankAt: rosterRank.nextRankAt, bestChar });
      } catch (e) {
        process.stderr.write("[error] fighter:ratings failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("fighter:input", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        // 2026-12-08 連続スイープ 0141 #6: 他のゲーム入力は全て制限付き
        // (fortnite/tabletennis 30回/秒、mario 40回/秒) なのに fighter:input
        // だけ無制限だった。正規は 60Hz のため 120回/秒で制限する。
        if (gameRateLimited("fighter:input:" + socket.data.userId, 120, 1000)) return;
        // N-PROTO-INPUT: 入力にもプロトコルバージョン検査を入れる (入場系 4ハンドラと同一)。
        // バージョン未送信の旧クライアントは通す (移行期間の互換性)。
        if (payload && typeof payload.protocolVersion === "number" && payload.protocolVersion !== FIGHTER_PROTOCOL_VERSION) return;
        // N-ARENA: 観戦者は入力を送れない (防御。スロット検索でも弾かれるが明示する)。
        if (socket.data && socket.data.fighterSpectateId) return;
        const match = fighterMatchOf(socket);
        if (!match) return;
        const slot = match.players.findIndex((p) => p && p.userId === socket.data.userId);
        if (slot < 0 || match.players[slot].socketId !== socket.id) return;
        // V-2417-NEW1: ポーズ/再開フラグは status チェックより先に読む
        // (再開は status === "paused" のときに届くため)。
        // bits の 4096/8192 はマスク前の生の値から読む (下の 0xfff マスクでは落ちる)。
        if (payload && typeof payload.bits === "number" && Number.isFinite(payload.bits)) {
          const rawBits = Math.floor(payload.bits);
          if ((rawBits & FIGHTER_PAUSE_BIT) !== 0) fighterHandlePause(match, slot, socket);
          if ((rawBits & FIGHTER_RESUME_BIT) !== 0) fighterHandleResume(match, slot);
        }
        if (match.status !== "fighting") return;
        // N-DESYNC: クライアントが直近で適用したスナップショットの tick +
        // チェックサムを記録する (デシンク検出用。旧クライアントは送らない)。
        if (payload && typeof payload.ackTick === "number" && typeof payload.ackHash === "number") {
          // N-FFA-ONLINE: スロット数分の配列を用意する (1v1 では従来通り 2 要素)。
          if (!match.desyncAck) match.desyncAck = Array.from({ length: match.players.length }, () => null);
          while (match.desyncAck.length < match.players.length) match.desyncAck.push(null);
          const ackTick = Math.floor(payload.ackTick);
          if (ackTick >= 0 && ackTick <= (match.simTick || 0) + 30) {
            match.desyncAck[slot] = { tick: ackTick, hash: Math.floor(payload.ackHash) >>> 0, at: Date.now() };
          }
        }
        // P1-2: 入力のビットパック。bits は12項目の真偽値を1数値に詰めたもの
        // (left=1, right=2, jump=4, attack=8, down=16, shield=32, up=64,
        //  special=128, grab=256, taunt=512, tauntDir上=1024, tauntDir下=2048)。
        // 旧形式 (input オブジェクト) も受け付ける (移行期間の互換性。
        // 旧クライアントがいる間は両方を受け入れる)。
        // 4095 を超えるビットは通常入力としては無視する (未知のフラグが来ても壊れない)。
        // ただしビット12 (4096)・ビット13 (8192) はポーズ／再開フラグで、上で読む (V-2417-NEW1)。
        let raw = null;
        // N-2207-TAUNTDIR: ビットパックの値を入力組み立てでも使うため、ブロックスコープ外で持つ。
        let b = 0;
        if (payload && typeof payload.bits === "number" && Number.isFinite(payload.bits)) {
          b = Math.floor(payload.bits) & 0xffcfff;
          raw = {
            left: !!(b & 1), right: !!(b & 2), jump: !!(b & 4), attack: !!(b & 8),
            down: !!(b & 16), shield: !!(b & 32), up: !!(b & 64), special: !!(b & 128),
            grab: !!(b & 256), taunt: !!(b & 512),
          };
        } else if (payload && typeof payload.input === "object") {
          raw = payload.input;
        }
        if (!raw) return;
        const seq = typeof payload.seq === "number" && Number.isFinite(payload.seq) ? payload.seq : 0;
        // N-HEAVY (2026-11-23): 捨てた入力の内訳を数える (debug-stats 用)。
        if (!match.inputDiscard) match.inputDiscard = { future: [], old: [], seq: [] };
        if (seq < match.seqs[slot]) { match.inputDiscard.seq[slot] = (match.inputDiscard.seq[slot] || 0) + 1; return; } // 古い入力は捨てる
        match.seqs[slot] = seq;
        // 入力は boolean 10 項目だけを採用し、未知のフィールドは無視する。
        // 旧クライアントは 6 項目だけ送ってくる (残りは false 扱い)。
        const input = {
          left: !!raw.left, right: !!raw.right, jump: !!raw.jump,
          attack: !!raw.attack, down: !!raw.down, shield: !!raw.shield,
          // O-TAUNT2: アピール禁止はクイックプレイ限定 (本家通り)。
          // コード対戦 (アリーナ相当) では taunt を通す。
          up: !!raw.up, special: !!raw.special, grab: !!raw.grab, taunt: !match.quickplay && !!raw.taunt,
          // N-2207-TAUNTDIR: ビット 10-11 (上=1024・下=2048)。旧クライアントは送らないため side。
          tauntDir: (b & 1024) ? "up" : (b & 2048) ? "down" : (raw.tauntDir === "up" ? "up" : raw.tauntDir === "down" ? "down" : "side"),
          // DI/LSIアナログ量: bit14=stickX有無+15-18量子化、bit19=stickY有無+20-23量子化
          stickX: (b & 16384) ? (((b >> 15) & 15) - 7) / 7 : (typeof raw.stickX === "number" ? Math.max(-1, Math.min(1, raw.stickX)) : undefined),
          stickY: (b & 524288) ? (((b >> 20) & 15) - 7) / 7 : (typeof raw.stickY === "number" ? Math.max(-1, Math.min(1, raw.stickY)) : undefined),
        };
        // O-GRIEF: 放置検出用の入力履歴。非空の入力が来たら最終入力時刻を
        // 更新し、空入力が続く時間を最大放置時間として記録する。
        // クライアントは 60Hz で最新入力を繰り返し送る (空入力も含む) ため、
        // 途切れなく測れる。初回は試合開始時刻を基準にする。
        const nowMs = Date.now();
        // N-FFA-ONLINE: スロット数分の配列を用意する (1v1 では従来通り 2 要素)。
        if (!match.lastNonEmptyInputAt) match.lastNonEmptyInputAt = Array.from({ length: match.players.length }, () => match.fightStartedAt || nowMs);
        while (match.lastNonEmptyInputAt.length < match.players.length) match.lastNonEmptyInputAt.push(match.fightStartedAt || nowMs);
        if (!match.maxIdleMs) match.maxIdleMs = Array.from({ length: match.players.length }, () => 0);
        while (match.maxIdleMs.length < match.players.length) match.maxIdleMs.push(0);
        if (fighterInputHasPress(input)) {
          match.lastNonEmptyInputAt[slot] = nowMs;
          // N-BGM2-2: 入力を押したことを覚える (fighter:ready の基準時刻
          // 上書きは未入力のスロットだけにするため)。
          if (!match.hasPressed) match.hasPressed = Array.from({ length: match.players.length }, () => false);
          match.hasPressed[slot] = true;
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
          if (tick > (match.simTick || 0) + 30) { match.inputDiscard.future[slot] = (match.inputDiscard.future[slot] || 0) + 1; return; }
          if (tick < (match.simTick || 0) - d - 60) { match.inputDiscard.old[slot] = (match.inputDiscard.old[slot] || 0) + 1; return; }
          match.hasTickedInput[slot] = true;
          match.inputs[slot] = input;
          fighterQueueInput(match, slot, tick, input);
        } else {
          match.inputs[slot] = input;
        }
        // O-COOP: 協力試合では bits2 (相方の入力) を相方スロットへ適用する。
        // 相方スロットは同じ userId のもう1スロット。bits2 が無い旧クライアントは通さない。
        if (match.coop && payload && typeof payload.bits2 === "number" && Number.isFinite(payload.bits2)) {
          const coopSlot = match.players.findIndex((p, idx) => idx !== slot && p && p.userId === socket.data.userId);
          if (coopSlot >= 0 && match.players[coopSlot] && match.players[coopSlot].socketId === socket.id) {
            const b2 = Math.floor(payload.bits2) & 0xffcfff;
            const input2 = {
              left: !!(b2 & 1), right: !!(b2 & 2), jump: !!(b2 & 4), attack: !!(b2 & 8),
              down: !!(b2 & 16), shield: !!(b2 & 32), up: !!(b2 & 64), special: !!(b2 & 128),
              grab: !!(b2 & 256), taunt: !match.quickplay && !!(b2 & 512),
              tauntDir: (b2 & 1024) ? "up" : (b2 & 2048) ? "down" : "side",
              stickX: (b2 & 16384) ? (((b2 >> 15) & 15) - 7) / 7 : undefined,
              stickY: (b2 & 524288) ? (((b2 >> 20) & 15) - 7) / 7 : undefined,
            };
            match.inputs[coopSlot] = input2;
          }
        }
        match.lastActive = Date.now();
      } catch { /* 入力の不正値は無視する */ }
    });

    // N-BGM2-2: 対戦画面への到着通知 (fighter:ready)。クライアントが
    // fighter:start 時・再参加時・タブ復帰時に送る。到着時刻を記録し、
    // 開始時不在の時間を放置判定から除く (到着前に送られた空入力の
    // lastNonEmptyInputAt は試合開始時刻で初期化されるため、未入力の
    // スロットの基準時刻を到着時刻へ進める)。協力試合では同じソケットの
    // 全スロット (本人+相方) をまとめて到着扱いにする。
    socket.on("fighter:ready", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const match = fighterMatchOf(socket);
        if (!match || !match.state) return;
        const now = Date.now();
        if (!match.readyAt) match.readyAt = Array.from({ length: match.players.length }, () => 0);
        while (match.readyAt.length < match.players.length) match.readyAt.push(0);
        if (!match.hasPressed) match.hasPressed = Array.from({ length: match.players.length }, () => false);
        while (match.hasPressed.length < match.players.length) match.hasPressed.push(false);
        // 2026-12-08 連続スイープ 0141 #9: 今回新たに到着したスロットがあった
        // ときだけ fighter:ready-wait を送る (下の newlyReady)。
        let newlyReady = false;
        for (let slot = 0; slot < match.players.length; slot++) {
          const p = match.players[slot];
          if (!p || p.socketId !== socket.id) continue;
          if (!match.readyAt[slot]) {
            match.readyAt[slot] = now;
            newlyReady = true;
            // まだ何も押していないスロットは、放置の基準時刻を到着時刻へ進める。
            if (!match.lastNonEmptyInputAt) match.lastNonEmptyInputAt = Array.from({ length: match.players.length }, () => match.fightStartedAt || now);
            if (!match.hasPressed[slot] && match.lastNonEmptyInputAt) match.lastNonEmptyInputAt[slot] = now;
          }
        }
        // レディアップ待機中 (コード対戦) なら、準備状況を全員へ送り直す。
        // クイックプレイには送らない (アリーナ式の待機表示・辞退ボタンは
        // コード対戦専用のため。ゲート自体は readyDeadline + readyAt だけで動く)。
        // 2026-12-08 連続スイープ 0141 #9: readyAt を今セットしたときだけ
        // 送る。従来は呼ぶたびに全員へ fighter:ready-wait を再送していた。
        if (newlyReady && match.readyDeadline && !match.quickplay) {
          io.to("fighter:" + match.id).emit("fighter:ready-wait", { matchId: match.id, deadline: match.readyDeadline, arena: !!match.arena, ready: match.players.map((p, i) => !p || !!(match.readyAt && match.readyAt[i])) });
        }
      } catch { /* 到着通知の失敗は無視する */ }
    });

    // N-TEAM-SHARE: シェアストックの要求 (チームストック戦。借り手ストック 0・
    // 貸し手 2以上で譲渡。エンジン側 fighterShareStock と同じ条件)。
    socket.on("fighter:share-stock", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const match = fighterMatchOf(socket);
        if (!match || match.status !== "fighting") return reply({ ok: false, error: "no-match" });
        // O-NEW208: payload.matchId と現在の試合が一致しない操作は弾く
        // (古い画面のボタンが移行後の試合に効かないようにする)。
        if (!payload || payload.matchId !== match.id) return reply({ ok: false, error: "match-mismatch" });
        const slot = match.players.findIndex((p) => p && p.userId === socket.data.userId);
        if (slot < 0) return reply({ ok: false, error: "not-in-match" });
        const ok = fighterShareStock(match.state, match.state.fighters[slot].id);
        if (!ok) return reply({ ok: false, error: "cannot-share" });
        match.lastActive = Date.now();
        return reply({ ok: true });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    // N-REPLAY-ONL: オンライン対戦のリプレイ取得 (サーバー記録の入力ペア)。
    // 2人対戦のみ記録されている (3〜4人・練習モードは記録しない)。
    // 試合終了後に match.state が破棄される場合は no-replay を返す。
    // 取得サイズ上限 5000 件 (超えた分は末尾だけ返し、truncated を立てる)。
    socket.on("fighter:replay", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // 2026-12-11 連続スイープ 0141 #9: replay-list / replay-get /
        // replay-delete と同じ 10回/分 (無制限だと最大 5000 フレームの
        // 再シリアライズをソケット速度でポーリングできた)。
        if (gameRateLimited("fighter:replay:" + socket.data.userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        let match = fighterMatchOf(socket);
        // O-NEW122 (B案): 観戦者にも入力記録を返す。spectateId の残留で
        // 無関係な試合を取れないよう、観戦者・観戦待ちリストに本人が
        // 含まれる場合だけフォールバックする (待機列のみは対象外)。
        if (!match) {
          const specMatch = fighterSpectateOf(socket);
          if (specMatch) {
            const uid = socket.data.userId;
            const inSpec = fighterSpectatorList(specMatch).some((sp) => sp.userId === uid);
            const inPending = Array.isArray(specMatch.pendingSpectators)
              && specMatch.pendingSpectators.some((sp) => sp.userId === uid);
            if (inSpec || inPending) match = specMatch;
          }
        }
        if (!match || !match.state || !Array.isArray(match.state.replayFrames)) return reply({ ok: false, error: "no-replay" });
        const frames = match.state.replayFrames;
        const capped = frames.length > 5000 ? frames.slice(-5000) : frames;
        // N-REPLAY-ONL2-2: 再生用の試合設定も返す (ステージ・参加者・ルール・
        // matchSeed)。クライアントはこれで同じ試合を作り直して入力を再生する。
        // stocks/timeLimit/staminaHp は match オブジェクトの初期ルールを使う
        // (state.fighters[].stocks は試合中に減る「残りストック」のため使わない)。
        const st = match.state;
        const config = {
          stageId: match.stageId,
          stageForm: match.stageForm ?? "random",
          // O-NEW109: プレイヤー別の操作設定も載せる (スロット ctl →
          // ファイター値 → state 値の順。旧リプレイは state 値で再生)。
          // O-NEW201: CPU代打 (match.cpuSlots / fighters[].isCpu) も載せる。
          // cpuLevel は代打CPUの固定レベル5 (fighterResolveInput と同じ)。
          players: (st.fighters || []).map((f, i) => {
            const isCpu = !!((Array.isArray(match.cpuSlots) && match.cpuSlots[i]) || f.isCpu);
            return { name: f.name, charId: f.charId, team: f.team ?? -1, isCpu, ...(isCpu ? { cpuLevel: (Number.isInteger(match.players[i]?.cpuLevel) ? match.players[i].cpuLevel : (Number.isInteger(f.cpuLevel) ? f.cpuLevel : 5)) } : {}), ctl: fighterSanitizeCtl(match.players[i]?.ctl ?? { tapJump: f.tapJump ?? st.tapJump, stickSensitivity: f.stickSensitivity ?? st.stickSensitivity, abSmash: f.abSmash ?? st.abSmash }) };
          }),
          stocks: match.stocks ?? (st.fighters && st.fighters[0] ? st.fighters[0].stocks : 3),
          timeLimit: match.timeLimit ?? st.timeLimit ?? 0,
          // O-NEW201: タイム戦・ダメージハンデ・アンダードッグブーストも
          // 載せる (無いと別条件で再生される。match 側の保持値を優先し、
          // 無ければ state 側の実効値で補う)。
          timeBattle: match.timeBattle ?? st.timeBattle ?? false,
          handicaps: (Array.isArray(match.handicaps) ? match.handicaps : (Array.isArray(st.handicaps) ? st.handicaps : [])).slice(0, 8).map((h) => typeof h === "number" && Number.isFinite(h) ? Math.max(0, Math.min(300, Math.floor(h))) : 0),
          underdogBoost: match.underdogBoost ?? st.underdogBoost ?? false,
          staminaHp: match.staminaHp ?? st.staminaHp ?? 0,
          fsMeterOn: !!st.fsMeterOn,
          itemsOn: !!st.itemsOn,
          teamMode: !!match.teamMode,
          teamAttack: !!st.teamAttack,
          launchRate: st.launchRate ?? 1,
          hazardsOn: st.hazardsOn !== false,
          tapJump: st.tapJump !== false,
          stickSensitivity: st.stickSensitivity ?? 1,
          abSmash: !!st.abSmash,
          matchSeed: st.matchSeed ?? 0,
          colors: match.colors ?? [0, 0],
        };
        return reply({ ok: true, frames: capped, total: frames.length, truncated: frames.length > 5000, config });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    // N-REPLAY-SHARE-1 (2026-11-23): 共有リプレイの内容検証ヘルパー。
    // クライアント (fighterInputReplay.ts) の InputReplayData 形だけを通す。
    // 入力は 10 項目の真偽値が必須。tauntDir / stickY は任意
    // (サーバー記録は tauntDir 付き、CPU 枠や未入力スロットは無しの場合がある)。
    // それ以外のキーは捏造の疑いがあるため落とす。
    const FIGHTER_REPLAY_INPUT_BOOL_KEYS = ["left", "right", "jump", "attack", "down", "shield", "up", "special", "grab", "taunt"];
    function fighterIsValidReplayInput(inp) {
      if (!inp || typeof inp !== "object" || Array.isArray(inp)) return false;
      for (const k of FIGHTER_REPLAY_INPUT_BOOL_KEYS) {
        if (typeof inp[k] !== "boolean") return false;
      }
      if (inp.tauntDir !== undefined && inp.tauntDir !== "up" && inp.tauntDir !== "side" && inp.tauntDir !== "down") return false;
      if (inp.stickX !== undefined && (typeof inp.stickX !== "number" || !Number.isFinite(inp.stickX) || inp.stickX < -1 || inp.stickX > 1)) return false;
      if (inp.stickY !== undefined && (typeof inp.stickY !== "number" || !Number.isFinite(inp.stickY) || inp.stickY < -1 || inp.stickY > 1)) return false;
      for (const k of Object.keys(inp)) {
        if (!FIGHTER_REPLAY_INPUT_BOOL_KEYS.includes(k) && k !== "tauntDir" && k !== "stickY" && k !== "stickX") return false;
      }
      return true;
    }
    // N-REPLAY-SHARE-1: リプレイデータの内容検証。戻り値は null = 正常、
    // それ以外 = エラーコード (クライアントは汎用失敗表示のため "failed" に寄せる)。
    function fighterValidateReplayData(data) {
      if (!data || typeof data !== "object" || Array.isArray(data)) return "failed";
      if (data.version !== "online-input-v2" && data.version !== "online-input-v1") return "failed";
      if (typeof data.matchId !== "string" || !data.matchId || data.matchId.length > 64) return "failed";
      if (typeof data.stageId !== "string" || !FIGHTER_STAGES.some((s) => s.id === data.stageId)) return "failed";
      if (!Array.isArray(data.players) || data.players.length < 2 || data.players.length > 8) return "failed";
      const charIds = new Set(FIGHTER_CHARACTER_LIST.map((c) => c.id));
      for (const p of data.players) {
        if (!p || typeof p !== "object" || Array.isArray(p)) return "failed";
        if (typeof p.name !== "string" || !p.name || p.name.length > 100) return "failed";
        if (typeof p.charId !== "string" || !charIds.has(p.charId)) return "failed";
        if (p.team !== undefined && (!Number.isInteger(p.team) || p.team < -1 || p.team > 7)) return "failed";
        if (p.isCpu !== undefined && typeof p.isCpu !== "boolean") return "failed";
        if (p.cpuLevel !== undefined && (!Number.isInteger(p.cpuLevel) || p.cpuLevel < 1 || p.cpuLevel > 9)) return "failed";
        // O-NEW109: プレイヤー別操作設定 (任意。旧リプレイは無し)。
        if (p.ctl !== undefined) {
          if (!p.ctl || typeof p.ctl !== "object" || Array.isArray(p.ctl)) return "failed";
          if (p.ctl.tapJump !== undefined && typeof p.ctl.tapJump !== "boolean") return "failed";
          if (p.ctl.stickSensitivity !== undefined && p.ctl.stickSensitivity !== 0.5 && p.ctl.stickSensitivity !== 1 && p.ctl.stickSensitivity !== 1.5) return "failed";
          if (p.ctl.abSmash !== undefined && typeof p.ctl.abSmash !== "boolean") return "failed";
        }
      }
      // frames は fighter:replay の上限 (5000 件) と同じ上限。
      if (!Array.isArray(data.frames) || data.frames.length === 0 || data.frames.length > 5000) return "failed";
      let totalTicks = 0;
      for (const f of data.frames) {
        if (!f || typeof f !== "object" || Array.isArray(f)) return "failed";
        if (!Number.isInteger(f.n) || f.n < 1 || f.n > 1000000) return "failed";
        totalTicks += f.n;
        if (totalTicks > 2000000) return "failed";
        const hasAB = "a" in f && "b" in f;
        const hasInputs = Array.isArray(f.inputs);
        if (data.players.length === 2) {
          if (!hasAB || hasInputs) return "failed";
          if (!fighterIsValidReplayInput(f.a) || !fighterIsValidReplayInput(f.b)) return "failed";
        } else {
          if (!hasInputs || hasAB) return "failed";
          if (f.inputs.length !== data.players.length) return "failed";
          for (const inp of f.inputs) {
            if (!fighterIsValidReplayInput(inp)) return "failed";
          }
        }
      }
      // total は frames の n の合計と一致すること (クライアントの
      // buildInputReplayData がそう作る。fighter:replay の total は
      // フレーム件数なので別物)。
      if (typeof data.total !== "number" || data.total !== totalTicks) return "failed";
      if (data.truncated !== undefined && typeof data.truncated !== "boolean") return "failed";
      if (data.stageForm !== undefined && !["random", "nogimmick", "omega", "battlefield", "smallbattle"].includes(data.stageForm)) return "failed";
      if (data.stocks !== undefined && (!Number.isInteger(data.stocks) || data.stocks < 1 || data.stocks > 99)) return "failed";
      // O-NEW201: タイム戦・ハンデ・アンダードッグ (任意。旧リプレイは無し)。
      if (data.timeBattle !== undefined && typeof data.timeBattle !== "boolean") return "failed";
      if (data.underdogBoost !== undefined && typeof data.underdogBoost !== "boolean") return "failed";
      if (data.handicaps !== undefined && (!Array.isArray(data.handicaps) || data.handicaps.length > 8 || data.handicaps.some((h) => !Number.isInteger(h) || h < 0 || h > 300))) return "failed";
      if (data.timeLimit !== undefined && (!Number.isInteger(data.timeLimit) || data.timeLimit < 0 || data.timeLimit > 3600)) return "failed";
      if (data.staminaHp !== undefined && (!Number.isInteger(data.staminaHp) || data.staminaHp < 0 || data.staminaHp > 999)) return "failed";
      if (data.launchRate !== undefined && (typeof data.launchRate !== "number" || !Number.isFinite(data.launchRate) || data.launchRate < 0.1 || data.launchRate > 3)) return "failed";
      if (data.stickSensitivity !== undefined && data.stickSensitivity !== 0.5 && data.stickSensitivity !== 1 && data.stickSensitivity !== 1.5) return "failed";
      if (data.abSmash !== undefined && typeof data.abSmash !== "boolean") return "failed";
      if (data.matchSeed !== undefined && !Number.isInteger(data.matchSeed)) return "failed";
      if (data.colors !== undefined && (!Array.isArray(data.colors) || data.colors.length > data.players.length || data.colors.some((c) => !Number.isInteger(c) || c < 0 || c > 7))) return "failed";
      return null;
    }

    // N-REPLAY-ONL2-2: 共有リプレイの保存・一覧・取得・削除 (FighterReplay)。
    // 2306班のクライアント (fighterNet.ts) が呼ぶ ack 式 API。サーバー側は
    // 2306班のレポート §5 には無く、組み立て第6回で補完した (ハンドラ無しでは
    // ack が返らず 10〜20 秒タイムアウトで共有機能が全滅するため)。
    // 1件 2MB まで・1ユーザー 20件まで (2306班レポート §8.2 の設計)。
    // 取得は誰でも可、削除は所有者のみ。
    socket.on("fighter:replay-upload", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // N-REPLAY-SHARE-1: 連打防止。1人 10件/時 (通常は 1試合 1件)。
        // 削除→再アップの回し打ちもここで止まる (20件上限だけでは防げない)。
        // 失敗した試行も数える (不正ペイロードの連投も制限するため)。
        if (gameRateLimited("fighter:replay-upload:" + socket.data.userId, 10, 60 * 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const data = payload && payload.data;
        // O-NEW212: タイトルはホワイトリスト化前に取り出す (data.title は落ちる)。
        const replayTitleRaw = payload && typeof payload.title === "string" ? payload.title : (data && typeof data.title === "string" ? data.title : "");
        const replayTitle = replayTitleRaw.trim() ? replayTitleRaw.trim().slice(0, 100) : null;
        if (!data || typeof data !== "object" || !Array.isArray(data.frames) || data.frames.length === 0) return reply({ ok: false, error: "failed" });
        const size = Buffer.byteLength(JSON.stringify(data), "utf8");
        if (size > 2 * 1024 * 1024) return reply({ ok: false, error: "too-large" });
        // N-REPLAY-SHARE-1: 参加証明。matchId が無い・試合記録に
        // アップローダーがいない・試合がまだ始まっていない場合は拒否する。
        // ライブの試合 (結果画面の通常フローでは残っている) を優先し、
        // メモリに無ければ DB の試合スナップショット (再起動復元用) で確認する。
        // 試合が掃除された後の上げ直しはできない (証明の手段が無いため)。
        const matchId = typeof data.matchId === "string" ? data.matchId : "";
        if (!matchId) return reply({ ok: false, error: "failed" });
        let proof = null;
        const live = fighterMatches.get(matchId);
        if (live) {
          if (live.status !== "fighting" && live.status !== "paused" && live.status !== "over") return reply({ ok: false, error: "not-participant" });
          if (!(live.players || []).some((p) => p && p.userId === socket.data.userId)) return reply({ ok: false, error: "not-participant" });
          proof = {
            stageId: live.stageId,
            playerCount: (live.players || []).length,
            charIds: live.state && Array.isArray(live.state.fighters) ? live.state.fighters.map((f) => f && f.charId) : null,
            // O-NEW179: 名前欄への答え埋め込みを防ぐため正本の名前で上書きする。
            names: (live.players || []).map((pl) => (pl && typeof pl.name === "string" ? pl.name : null)),
            liveFrames: live.state && Array.isArray(live.state.replayFrames) ? live.state.replayFrames : null,
            // N-2306-NEW-A: 試合が終わっていれば勝者 (スロット番号 1始まり、
            // 0=引き分け)。終わっていなければ null (バックフィルに任せる)。
            winner: live.status === "over" && live.endInfo && Number.isInteger(live.endInfo.winner) ? live.endInfo.winner : null,
            // N-2506-NEW-C: 2位も同じく (終わっていなければバックフィルに任せる)。
            secondPlace: live.status === "over" && live.endInfo && Number.isInteger(live.endInfo.secondPlace) ? live.endInfo.secondPlace : null,
          };
        } else {
          let snap = null;
          try { snap = await prisma.fighterMatchSnapshot.findUnique({ where: { code: matchId } }); } catch { snap = null; }
          const snapData = snap && snap.data && typeof snap.data === "object" && !Array.isArray(snap.data) ? snap.data : null;
          const snapPlayers = snapData && Array.isArray(snapData.players) ? snapData.players : null;
          if (!snapData || !snapPlayers) return reply({ ok: false, error: "not-participant" });
          if (snapData.status !== "fighting" && snapData.status !== "paused" && snapData.status !== "over") return reply({ ok: false, error: "not-participant" });
          if (!snapPlayers.some((p) => p && p.userId === socket.data.userId)) return reply({ ok: false, error: "not-participant" });
          proof = {
            stageId: typeof snapData.stageId === "string" ? snapData.stageId : null,
            playerCount: snapPlayers.length,
            charIds: snapData.state && Array.isArray(snapData.state.fighters) ? snapData.state.fighters.map((f) => f && f.charId) : null,
            names: snapPlayers.map((pl) => (pl && typeof pl.name === "string" ? pl.name : null)),
            liveFrames: null,
            // N-2306-NEW-A: 終了済みスナップショットに勝者があれば刻む。
            winner: snapData.endInfo && Number.isInteger(snapData.endInfo.winner) ? snapData.endInfo.winner : null,
            // N-2506-NEW-C: 2位も同じく。
            secondPlace: snapData.endInfo && Number.isInteger(snapData.endInfo.secondPlace) ? snapData.endInfo.secondPlace : null,
          };
        }
        // N-REPLAY-SHARE-1: 内容検証 (スキーマ・形状・数値範囲)。
        const invalid = fighterValidateReplayData(data);
        if (invalid) return reply({ ok: false, error: invalid });
        // 証明した試合記録との突き合わせ (ステージ・人数・キャラ)。
        if (proof.stageId && data.stageId !== proof.stageId) return reply({ ok: false, error: "mismatch" });
        if (proof.playerCount && data.players.length !== proof.playerCount) return reply({ ok: false, error: "mismatch" });
        if (proof.charIds && (proof.charIds.length !== data.players.length || proof.charIds.some((c, i) => !c || c !== data.players[i].charId))) return reply({ ok: false, error: "mismatch" });
        // ライブ記録が残っている間は、アップロードされるフレームが
        // サーバー記録の末尾と完全一致すること (捏造フレームの混入を防ぐ)。
        // 取得→アップロードの間に試合が進むと末尾が変わるため、試合終了後
        // (記録が凍結した後) の通常フローでのみ一致する。
        if (proof.liveFrames && proof.liveFrames.length > 0) {
          if (data.frames.length > proof.liveFrames.length) return reply({ ok: false, error: "mismatch" });
          const tail = proof.liveFrames.slice(proof.liveFrames.length - data.frames.length);
          if (JSON.stringify(tail) !== JSON.stringify(data.frames)) return reply({ ok: false, error: "mismatch" });
        }
        const count = await prisma.fighterReplay.count({ where: { userId: socket.data.userId } });
        if (count >= 20) return reply({ ok: false, error: "limit" });
        // N-2306-NEW-A: 勝者をリプレイ行に刻む (サーバー正本。winnerByServer
        // が目印。0=引き分けも整数として刻む)。試合が終わっていれば
        // proof.winner が整数。終わっていなければクライアント送りの winner
        // (と偽装された目印) があっても捨て、試合終了時のバックフィルに任せる。
        if (Number.isInteger(proof.winner)) {
          data.winner = proof.winner;
          data.winnerByServer = true;
        } else {
          delete data.winner;
          delete data.winnerByServer;
        }
        // N-2506-NEW-C: 2位もリプレイ行に刻む (サーバー正本)。
        // 試合が終わっていなければバックフィルに任せる。
        if (Number.isInteger(proof.secondPlace) && proof.secondPlace > 0) {
          data.secondPlace = proof.secondPlace;
          data.secondPlaceByServer = true;
        } else {
          delete data.secondPlace;
          delete data.secondPlaceByServer;
        }
        // O-NEW179: 保存前にホワイトリスト化する (任意フィールドへ答えを
        // 埋め込んだ行を作らせない。winner/secondPlace はサーバー刻印分だけ残す)。
        {
          const clean = fighterStripReplayResult(data);
          if (Number.isInteger(data.winner)) { clean.winner = data.winner; clean.winnerByServer = true; }
          if (Number.isInteger(data.secondPlace)) { clean.secondPlace = data.secondPlace; clean.secondPlaceByServer = true; }
          if (Array.isArray(proof.names) && Array.isArray(clean.players)) {
            clean.players.forEach((pl, i) => { if (pl && proof.names[i]) pl.name = proof.names[i].slice(0, 100); });
          }
          for (const k of Object.keys(data)) delete data[k];
          Object.assign(data, clean);
        }
        // O-NEW206: 上限20件の最終確認と作成をユーザー単位で直列化する
        // (上の count は早期棄却用。同時アップロードで全員が count=19 を
        // 見て通過し上限を超える競合をここで閉じる)。
        const row = await fighterWithUserLock(fighterReplayUploadLocks, socket.data.userId, async () => {
          const c = await prisma.fighterReplay.count({ where: { userId: socket.data.userId } });
          if (c >= 20) return null;
          return prisma.fighterReplay.create({ data: {
            userId: socket.data.userId,
            title: replayTitle, // O-NEW212
            stageId: data.stageId,
            playerCount: data.players.length,
            data,
          } });
        });
        if (!row) return reply({ ok: false, error: "limit" });
        return reply({ ok: true, id: row.id });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    socket.on("fighter:replay-list", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // 2026-12-10 連続スイープ 0941 #8: fighter:replay-get と同じ 10回/分
        // (従来は無制限にポーリングできた。クエリ自体は take: 50 で bounded)。
        if (gameRateLimited("fighter:replay-list:" + socket.data.userId, 30, 60 * 1000)) return reply({ ok: false, error: "rate-limited" }); // O-NEW223: 続き読み込み分を見て30回/分
        // O-NEW102 第1段階: 検索・並べ替え・Hot! (Shared Content 相当)。
        // 無指定時は従来通り日付降順・最新50件 (後方互換)。
        // sort="recommended" は本家 "By Recommended" の定義が公開頁にないため
        // xcord 独自の近似 (直近7日の Yeah! 数降順＋新しさ)。
        // hot=true は直近7日の Yeah! 数5以上のみ (しきい値5・期間7日は
        // 本家の定義が未確認のため xcord 独自の暫定値)。
        const p = payload && typeof payload === "object" ? payload : {};
        const conds = [];
        if (typeof p.q === "string" && p.q.trim() && p.q.length <= 100) {
          conds.push({ title: { contains: p.q.trim(), mode: "insensitive" } });
        }
        if (typeof p.stageId === "string" && p.stageId && p.stageId.length <= 64) {
          conds.push({ stageId: p.stageId });
        }
        if (Number.isInteger(p.playerCount) && p.playerCount >= 1 && p.playerCount <= 8) {
          conds.push({ playerCount: p.playerCount });
        }
        const sort = p.sort === "popular" || p.sort === "recommended" ? p.sort : "date";
        const hot = p.hot === true;
        // O-NEW223: カーソルは並べ替え順ごとのキーで持つ。従来は日付順
        // 前提の絞り込みが人気順・おすすめ順にも AND され、重複・欠落
        // していた。date/popular は DB のキーセット条件、hot/recommended
        // はメモリ内ソート後に同じキーで続きを取る。
        const cursor = p.cursor && typeof p.cursor === "object" && Number.isFinite(p.cursor.createdAt) && p.cursor.createdAt > 0
          && typeof p.cursor.id === "string" && p.cursor.id && p.cursor.id.length <= 64
          ? p.cursor : null;
        if (cursor && !hot && sort !== "recommended") {
          const curDate = new Date(cursor.createdAt);
          if (sort === "popular" && Number.isFinite(cursor.yeahCount)) {
            const cy = Math.max(0, Math.floor(cursor.yeahCount));
            conds.push({ OR: [
              { yeahCount: { lt: cy } },
              { yeahCount: cy, createdAt: { lt: curDate } },
              { yeahCount: cy, createdAt: curDate, id: { lt: cursor.id } },
            ] });
          } else if (sort === "date") {
            conds.push({ OR: [{ createdAt: { lt: curDate } }, { createdAt: curDate, id: { lt: cursor.id } }] });
          }
        }
        const select = { id: true, title: true, stageId: true, playerCount: true, createdAt: true, userId: true, yeahCount: true };
        let rows;
        if (hot || sort === "recommended") {
          const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
          const groups = await prisma.fighterReplayYeah.groupBy({
            by: ["replayId"],
            where: { createdAt: { gte: since } },
            _count: { _all: true },
          });
          const recent = new Map(groups.map((g) => [g.replayId, g._count._all]));
          const candidateIds = groups
            .filter((g) => !hot || g._count._all >= 5)
            .sort((a, b) => b._count._all - a._count._all)
            .slice(0, 200)
            .map((g) => g.replayId);
          const candConds = [...conds, { id: { in: candidateIds } }];
          const candRows = candidateIds.length
            ? await prisma.fighterReplay.findMany({ where: { AND: candConds }, select })
            : [];
          if (hot) {
            rows = candRows;
          } else {
            // recommended: Yeah! 付き候補に加え、Yeah! なしの新しいものも混ぜる。
            const freshRows = await prisma.fighterReplay.findMany({
              where: conds.length ? { AND: conds } : undefined,
              orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 200, select,
            });
            const byId = new Map();
            for (const r of [...candRows, ...freshRows]) byId.set(r.id, r);
            rows = [...byId.values()];
          }
          rows.sort((a, b) => ((recent.get(b.id) || 0) - (recent.get(a.id) || 0))
            || (b.createdAt.getTime() - a.createdAt.getTime())
            || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
          // O-NEW223: カーソル位置より後ろだけを次の50件として返す。
          if (cursor) {
            const cr = Number.isFinite(cursor.recentYeah) ? Math.max(0, Math.floor(cursor.recentYeah)) : 0;
            rows = rows.filter((r) => {
              const rr = recent.get(r.id) || 0;
              if (rr !== cr) return rr < cr;
              if (r.createdAt.getTime() !== cursor.createdAt) return r.createdAt.getTime() < cursor.createdAt;
              return r.id < cursor.id;
            });
          }
          var hotRecent = recent;
          rows = rows.slice(0, 51);
        } else {
          rows = await prisma.fighterReplay.findMany({
            where: conds.length ? { AND: conds } : undefined,
            orderBy: sort === "popular"
              ? [{ yeahCount: "desc" }, { createdAt: "desc" }, { id: "desc" }]
              : [{ createdAt: "desc" }, { id: "desc" }],
            take: 51,
            select,
          });
        }
        const myYeahs = rows.length
          ? await prisma.fighterReplayYeah.findMany({
            where: { userId: socket.data.userId, replayId: { in: rows.map((r) => r.id) } },
            select: { replayId: true },
          })
          : [];
        const yeahedSet = new Set(myYeahs.map((y) => y.replayId));
        // O-NEW223: 51件目があれば次ページあり。nextCursor は最後の行の
        // 並べ替えキー (date/popular/hot/recommended 共通形式)。
        const hasMore = rows.length > 50;
        if (hasMore) rows = rows.slice(0, 50);
        const lastRow = rows[rows.length - 1];
        const nextCursor = hasMore && lastRow ? {
          createdAt: lastRow.createdAt.getTime(),
          id: lastRow.id,
          yeahCount: lastRow.yeahCount ?? 0,
          recentYeah: typeof hotRecent !== "undefined" && hotRecent ? (hotRecent.get(lastRow.id) || 0) : 0,
        } : null;
        return reply({ ok: true, nextCursor, entries: rows.map((r) => ({ id: r.id, title: r.title, stageId: r.stageId, playerCount: r.playerCount, createdAt: r.createdAt.getTime(), owner: r.userId === socket.data.userId, yeahCount: r.yeahCount ?? 0, yeahed: yeahedSet.has(r.id) })) });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    socket.on("fighter:replay-get", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // 2026-12-08 連続スイープ 0941 #4: 最大 2MB のリプレイ行を無制限に
        // 取得できた。10回/分で制限し、id は 64字までにする (replayId は
        // cuid/UUID の短い形。fighter:spec-predict と同じ流儀)。
        if (gameRateLimited("fighter:replay-get:" + socket.data.userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        if (!payload || typeof payload.id !== "string" || !payload.id || payload.id.length > 64) return reply({ ok: false, error: "failed" });
        const row = await prisma.fighterReplay.findUnique({ where: { id: payload.id } });
        if (!row) return reply({ ok: false, error: "not-found" });
        // O-NEW199: 全編を見られる経路なので閲覧済みに記録する (見た後に
        // spec-random で再抽選されて結果既知で予想できる経路を閉じる)。
        // O-NEW204: DB 永続化の完了まで待つ (失敗しても応答は止めない)。
        await fighterSpecMarkSeen(socket.data.userId, row.id);
        // O-NEW129: 勝者・2位は返さない (spec-random の答え除去の双子漏れ防止。
        // 再生に結果フィールドは不要)。
        return reply({ ok: true, data: fighterStripReplayResult(row.data) });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    socket.on("fighter:replay-delete", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // 2026-12-10 連続スイープ 1741 #4: fighter:replay-list / replay-get と同じ
        // 10回/分＋id 64字上限 (replayId は cuid/UUID の短い形)。
        if (gameRateLimited("fighter:replay-delete:" + socket.data.userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        if (!payload || typeof payload.id !== "string" || !payload.id || payload.id.length > 64) return reply({ ok: false, error: "failed" });
        const row = await prisma.fighterReplay.findUnique({ where: { id: payload.id }, select: { userId: true } });
        if (!row) return reply({ ok: false, error: "not-found" });
        if (row.userId !== socket.data.userId) return reply({ ok: false, error: "forbidden" });
        // O-NEW102: Yeah! 行も一緒に消す (残すと集計が壊れる)。
        await prisma.$transaction([
          prisma.fighterReplayYeah.deleteMany({ where: { replayId: payload.id } }),
          prisma.fighterReplay.delete({ where: { id: payload.id } }),
        ]);
        return reply({ ok: true });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    // O-NEW102 第1段階: 共有リプレイへの Yeah! (いいね) トグル。
    // 自分のリプレイにも付けられる (本家は自分の投稿にも Yeah! できる。
    // 弾く根拠は公開頁にない)。カウンタと行はトランザクションで同期する。
    socket.on("fighter:replay-yeah", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        if (gameRateLimited("fighter:replay-yeah:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        if (!payload || typeof payload.id !== "string" || !payload.id || payload.id.length > 64) return reply({ ok: false, error: "failed" });
        const result = await prisma.$transaction(async (tx) => {
          const row = await tx.fighterReplay.findUnique({ where: { id: payload.id }, select: { yeahCount: true } });
          if (!row) return null;
          const existing = await tx.fighterReplayYeah.findUnique({
            where: { replayId_userId: { replayId: payload.id, userId } },
            select: { id: true },
          });
          if (existing) {
            await tx.fighterReplayYeah.delete({ where: { id: existing.id } });
            // O-NEW205: 絶対値書き戻しだと同時操作で increment/decrement 分を
            // 上書きしてずれる。yeahCount > 0 の行だけを原子的に decrement
            // し (下限0を担保)、更新後の値を読み直して返す。
            await tx.fighterReplay.updateMany({
              where: { id: payload.id, yeahCount: { gt: 0 } },
              data: { yeahCount: { decrement: 1 } },
            });
            const after = await tx.fighterReplay.findUnique({ where: { id: payload.id }, select: { yeahCount: true } });
            return { yeahed: false, yeahCount: Math.max(0, after?.yeahCount ?? 0) };
          }
          await tx.fighterReplayYeah.create({ data: { replayId: payload.id, userId } });
          const updated = await tx.fighterReplay.update({
            where: { id: payload.id },
            data: { yeahCount: { increment: 1 } },
            select: { yeahCount: true },
          });
          return { yeahed: true, yeahCount: updated.yeahCount };
        });
        if (!result) return reply({ ok: false, error: "not-found" });
        return reply({ ok: true, yeahed: result.yeahed, yeahCount: result.yeahCount });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    // N-0706-NEW8: ランダムリプレイ観戦モード (本家「Spectator Mode」)。
    // 保存済み共有リプレイ (FighterReplay。fighter:replay-upload の保存場所と
    // 同じ) からランダムに1件を返す。無ければエラー "no-replay"。
    // アリーナ観戦への予想追加はしない (本家通り。ここは別モード)。
    socket.on("fighter:spec-random", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        if (gameRateLimited("fighter:spec-random:" + socket.data.userId, 20, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        // O-NEW129: 自分のアップロードは抽選対象から外す (結果を知っている
        // ため)。count と findMany の両方に同じ where を付ける。
        // O-NEW199: 閲覧済み (過去に発行・予想・終了・replay-get した分) も
        // 外す。対象が閲覧済みのみの場合は除外を緩めず no-replay を返す
        // (結果既知で予想してポイントを稼げる形にしない)。
        // 同時発行で同じ未閲覧リプレイを掴んだ場合は、発行直前の閲覧済み
        // 再確認で弾いて引き直す (最大3回)。
        // O-NEW204: 初回アクセス時に DB から復元し、除外は DB 全件と
        // メモリ LRU の和集合で行う (再起動・500件超でも再抽選しない)。
        // DB が読めなければメモリ分だけで継続する。
        await fighterSpecEnsureLoaded(socket.data.userId);
        let dbSeenIds = [];
        try {
          const dbSeen = await prisma.fighterSpecSeen.findMany({ where: { userId: socket.data.userId }, select: { replayId: true } });
          dbSeenIds = dbSeen.map((r) => r.replayId);
        } catch { dbSeenIds = []; }
        let row = null;
        for (let attempt = 0; attempt < 3 && !row; attempt++) {
          const seenIds = [...new Set([...dbSeenIds, ...fighterSpecSeenIds(socket.data.userId)])];
          // O-NEW221: タイトル付きリプレイは抽選対象から外す。タイトルは
          // 自由文で勝者を書けるため、一覧で見たタイトルから結果が
          // 分かる形にしない (一覧・検索・再生自体は従来通り)。
          const specWhere = { userId: { not: socket.data.userId }, OR: [{ title: null }, { title: "" }], ...(seenIds.length ? { id: { notIn: seenIds } } : {}) };
          const count = await prisma.fighterReplay.count({ where: specWhere });
          if (!count) return reply({ ok: false, error: "no-replay" });
          const skip = Math.floor(Math.random() * count);
          const rows = await prisma.fighterReplay.findMany({ where: specWhere, orderBy: { createdAt: "desc" }, skip, take: 1 });
          const cand = rows[0];
          if (!cand) return reply({ ok: false, error: "no-replay" });
          if (seenIds.includes(cand.id) || fighterSpecSeenIds(socket.data.userId).includes(cand.id)) continue;
          row = cand;
        }
        if (!row) return reply({ ok: false, error: "no-replay" });
        // O-NEW199: 発行した時点で閲覧済みに記録する (終了処理をせずに
        // 最後まで見て再抽選する経路も閉じる)。
        // O-NEW204: DB 永続化の完了まで待つ (失敗しても応答は止めない)。
        await fighterSpecMarkSeen(socket.data.userId, row.id);
        // O-NEW129: 発行登録 (この発行に対してだけ予想を受け付ける) と
        // 答え除去 (勝者・2位フィールドを返さない)。
        // O-NEW179: 予想期限を再生進行に結び付ける。全編を見てからの初回
        // 予想を防ぐため、発行から「再生時間 (total/120秒) の25%・30〜180秒」
        // 以内だけ予想を受け付ける (データ一括返却のため早送り自体は
        // サーバーでは止められない。答え埋め込み遮断が主対策)。
        const specTotalTicks = row.data && typeof row.data === "object" && typeof row.data.total === "number" ? row.data.total : 0;
        const predictWindowMs = Math.round(Math.max(30, Math.min(180, (specTotalTicks / 120) * 0.25)) * 1000);
        const predictDeadlineAt = Date.now() + predictWindowMs;
        // O-NEW213: 照合期限は再生時間＋30分 (最低30分・最大6時間)。
        const specExpiresAt = Date.now() + Math.min(6 * 60 * 60 * 1000, Math.max(30 * 60 * 1000, (specTotalTicks / 120) * 1000 + 30 * 60 * 1000));
        fighterSpecIssued.set(socket.data.userId + "\n" + row.id, { at: Date.now(), predictDeadlineAt, expiresAt: specExpiresAt });
        // O-NEW221: ack にタイトルを含めない (予想の答え漏洩経路)。
        return reply({ ok: true, id: row.id, stageId: row.stageId, playerCount: row.playerCount, createdAt: row.createdAt.getTime(), predictDeadlineAt, data: fighterStripReplayResult(row.data) });
      } catch { return reply({ ok: false, error: "failed" }); }
    });
    // N-0706-NEW8: 勝者予想の記録 (1ユーザー1リプレイにつき1件。O-NEW129:
    // spec-random 発行分のみ・勝者/2位それぞれ初回確定で変更不可)。
    // winner はリプレイのプレイヤースロット番号 (1始まり) または
    // userId のどちらでもよいが、spec-finish では同じ表記で送ること。
    // N-2506-NEW-C: 2位予想 (secondPlace) も受け付ける。勝者・2位の片方だけ
    // でもよい。2位予想の的中は 4人乱闘でのみ +100P (SmashWiki「Spectator
    // Mode」ギャラリー画像「Predicted 2nd place! +100P」。3人・2人乱闘での
    // 可否は未確認のため、4人以外では照合しない)。
    socket.on("fighter:spec-predict", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        if (gameRateLimited("fighter:spec-predict:" + socket.data.userId, 30, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const replayId = typeof payload?.replayId === "string" ? payload.replayId : "";
        const winner = payload?.winner;
        const secondPlace = payload?.secondPlace;
        // 2026-11-27 入力処理 #9: replayId は 64字以内、winner/secondPlace は
        // 文字列なら 100字以内。長さ無制限のまま Map のキー・値にすると
        // メモリが無制限に膨らむ (5MB の文字列 × 30回/分)。
        if (!replayId || replayId.length > 64) return reply({ ok: false, error: "failed" });
        const winnerOk = typeof winner === "number" || (typeof winner === "string" && winner.length <= 100);
        const secondOk = secondPlace === undefined || secondPlace === null || typeof secondPlace === "number" || (typeof secondPlace === "string" && secondPlace.length <= 100);
        if (!winnerOk && !(secondPlace !== undefined && secondPlace !== null)) return reply({ ok: false, error: "failed" });
        if (!secondOk) return reply({ ok: false, error: "failed" });
        const specKey = socket.data.userId + "\n" + replayId;
        // O-NEW129: spec-random で発行されたものだけ予想を受け付ける。
        const issuedRec = fighterSpecIssued.get(specKey);
        if (!issuedRec) return reply({ ok: false, error: "not-issued" });
        // O-NEW179: 期限切れ後の新規予想 (未選択側の追加含む) は受け付けない。
        // 同じ値の再送は冪等に通すため、期限判定は下のロック判定後に行う。
        // O-NEW129: 勝者・2位それぞれ初回に選んだ値で確定し、変更は受け付け
        // ない (未選択の側は後から追加可。同じ値の再送は冪等に成功)。
        // 送られていない側は既存値を保持する (片方だけの送信で他方を消さない)。
        const prevPred = fighterSpecPredictions.get(specKey);
        const nextWinner = winnerOk ? String(winner) : (prevPred ? prevPred.winner : null);
        const nextSecond = (secondPlace !== undefined && secondPlace !== null) ? String(secondPlace) : (prevPred ? prevPred.secondPlace : null);
        if (prevPred && prevPred.winner !== null && prevPred.winner !== undefined && winnerOk && String(winner) !== prevPred.winner) {
          return reply({ ok: false, error: "prediction-locked" });
        }
        if (prevPred && prevPred.secondPlace !== null && prevPred.secondPlace !== undefined && secondPlace !== undefined && secondPlace !== null && String(secondPlace) !== prevPred.secondPlace) {
          return reply({ ok: false, error: "prediction-locked" });
        }
        const addsNewPick = (!prevPred || prevPred.winner === null || prevPred.winner === undefined) && winnerOk
          || (!prevPred || prevPred.secondPlace === null || prevPred.secondPlace === undefined) && secondPlace !== undefined && secondPlace !== null;
        if (addsNewPick && issuedRec.predictDeadlineAt && Date.now() > issuedRec.predictDeadlineAt) {
          return reply({ ok: false, error: "prediction-too-late" });
        }
        // O-NEW225: 勝者と2位に同じスロットは指定できない (どちらかは
        // 必ず外れる予想を確定させない)。
        if (nextWinner !== null && nextWinner !== undefined
          && nextSecond !== null && nextSecond !== undefined
          && String(nextWinner) === String(nextSecond)) {
          return reply({ ok: false, error: "same-slot" });
        }
        fighterSpecPredictions.set(specKey, {
          winner: nextWinner,
          secondPlace: nextSecond,
          at: Date.now(),
          expiresAt: issuedRec.expiresAt, // O-NEW213
        });
        fighterSpecMarkSeen(socket.data.userId, replayId); // O-NEW199
        return reply({ ok: true, replayId, winner: nextWinner, secondPlace: nextSecond });
      } catch { return reply({ ok: false, error: "failed" }); }
    });
    // N-0706-NEW8: 観戦終了時の予想照合・ポイント付与 (本家「Spectator Mode」
    // の勝者予想が元ネタ。ポイント数 (正解 200pt + 連勝ごとに +300pt) は
    // SmashWiki「Prediction points」L14 の明記通り。上限 999,999pt は同 L19。
    // N-2506-NEW-C: 2位予想の的中は 4人乱闘でのみ +100P (同「Spectator Mode」
    // ギャラリー画像「Predicted 2nd place! +100P」)。連勝加算は勝者と同じ
    // +300×連勝 (勝者側に倍率はなく加算式のため)。
    // 不正解はペナルティなし・連勝リセット。予想が無ければ "no-prediction")。
    // NEW-A: 申告 winner だけではポイントを付けない。実際の勝者と申告が一致
    // する場合のみ付与する。照合先は (0) リプレイ行 data.winner (N-2306-NEW-A:
    // 試合終了時にサーバーが刻む。リプレイと一緒に残るため期限切れなし)、
    // (1) メモリ内の終了済み試合の endInfo (リマッチ期限の約180秒まで)、
    // (2) DB の FighterMatchSnapshot.data.endInfo (同じく約180秒)。
    // 実際の勝者が分からない場合 (リプレイ行なし・winner 未記録・試合記録が
    // 期限切れ等) はポイントを付けず "unverifiable" を返す (安全側に倒す)。
    // ポイントと連勝数はメモリ Map (userId キー) をキャッシュとし、
    // O-NEW204 で DB (FighterSpecPoints) にも永続化する。
    // 予想は照合後に消す (同じリプレイでの二重取り防止)。
    socket.on("fighter:spec-finish", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // 2026-12-11 連続スイープ 0941 #13: 兄弟 spec-predict と同じ 30回/分 (こちらだけ制限が無かった)。
        if (gameRateLimited("fighter:spec-finish:" + socket.data.userId, 30, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const replayId = typeof payload?.replayId === "string" ? payload.replayId : "";
        const winner = payload?.winner;
        // 2026-11-27 入力処理 #9: spec-predict と同じく 64字以内。
        if (!replayId || replayId.length > 64) return reply({ ok: false, error: "failed" });
        // N-2506-NEW-C: 勝者・2位の申告は片方だけでもよい (両方無ければ失敗)。
        // 申告が無い側は記録済みの予想をそのまま使う。
        if ((typeof winner !== "number" && typeof winner !== "string") && (typeof payload?.secondPlace !== "number" && typeof payload?.secondPlace !== "string")) return reply({ ok: false, error: "failed" });
        const key = socket.data.userId + "\n" + replayId;
        // O-NEW204: ポイント加算前に DB から復元する (再起動直後の初回
        // 終了処理で保存済みポイントを 0 起点で上書きしない)。
        await fighterSpecEnsureLoaded(socket.data.userId);
        await fighterSpecMarkSeen(socket.data.userId, replayId); // O-NEW199: 照合結果によらず閲覧済み
        const pred = fighterSpecPredictions.get(key);
        // O-NEW129: 照合の成否によらず発行登録は消す (終了後に予想を
        // 付け直す経路を閉じる)。
        fighterSpecIssued.delete(key);
        if (!pred) return reply({ ok: false, error: "no-prediction" });
        // O-NEW225: 予想は照合が確定するまで消さない。照合不能・DB
        // エラーでは予想を残し、記録が揃った後の再試行で照合できる
        // ようにする (予想値は確定済みのため付け替えはできない)。
        // 同時二重照合は処理中フラグで防ぐ。
        if (pred.finishing) return reply({ ok: false, error: "failed" });
        pred.finishing = true;
        const consumePrediction = () => { fighterSpecPredictions.delete(key); };
        const releasePrediction = () => { pred.finishing = false; };
        const claimed = (typeof winner === "number" || typeof winner === "string") ? String(winner) : pred.winner;
        const secondPlaceClaimed = (typeof payload?.secondPlace === "number" || typeof payload?.secondPlace === "string") ? String(payload.secondPlace) : pred.secondPlace;
        // N-2306-NEW-A: 実際の勝者はリプレイ行の winner (サーバーが刻んだもの。
        // winnerByServer が目印。修正前の行や偽装された winner は信用しない)
        // が第一。無ければ試合記録 (メモリ→DB スナップショット) で引く。
        // FighterReplay 行が無ければ照合不能のためポイントなし ("no-replay")。
        const replayRow = await prisma.fighterReplay.findUnique({ where: { id: replayId }, select: { data: true, playerCount: true } });
        if (!replayRow) { releasePrediction(); return reply({ ok: false, error: "no-replay" }); }
        const replayData = replayRow.data && typeof replayRow.data === "object" && !Array.isArray(replayRow.data) ? replayRow.data : null;
        const matchId = replayData && typeof replayData.matchId === "string" ? replayData.matchId : "";
        const playerCount = replayData && Array.isArray(replayData.players) ? replayData.players.length : replayRow.playerCount;
        let actualWinner = null;
        // (0) リプレイ行に刻まれた勝者 (N-2306-NEW-A。0=引き分けも整数として
        // 扱う。リプレイと一緒に残るため期限切れがない)。
        if (replayData && replayData.winnerByServer === true && Number.isInteger(replayData.winner)) {
          actualWinner = replayData.winner;
        } else if (matchId) {
          // (1) メモリ内の終了済み試合 (リマッチ待ちの間だけ残る。約180秒)。
          const live = fighterMatches.get(matchId);
          if (live && live.status === "over" && live.endInfo && Number.isInteger(live.endInfo.winner)) {
            actualWinner = live.endInfo.winner;
          } else {
            // (2) DB の試合スナップショット (リマッチ期限の約180秒で消える)。
            const snap = await prisma.fighterMatchSnapshot.findUnique({ where: { code: matchId } });
            const snapData = snap && snap.data && typeof snap.data === "object" && !Array.isArray(snap.data) ? snap.data : null;
            if (snapData && snapData.endInfo && Number.isInteger(snapData.endInfo.winner)) {
              actualWinner = snapData.endInfo.winner;
            }
          }
        }
        // N-2506-NEW-C: 実際の2位も同じ3段階で引く ((0) リプレイ行
        // data.secondPlace (secondPlaceByServer が目印)、(1) メモリの
        // endInfo.secondPlace、(2) DB スナップショットの endInfo.secondPlace)。
        let actualSecond = null;
        if (replayData && replayData.secondPlaceByServer === true && Number.isInteger(replayData.secondPlace)) {
          actualSecond = replayData.secondPlace;
        } else if (matchId) {
          const live2 = fighterMatches.get(matchId);
          if (live2 && live2.status === "over" && live2.endInfo && Number.isInteger(live2.endInfo.secondPlace)) {
            actualSecond = live2.endInfo.secondPlace;
          } else {
            const snap2 = await prisma.fighterMatchSnapshot.findUnique({ where: { code: matchId } });
            const snapData2 = snap2 && snap2.data && typeof snap2.data === "object" && !Array.isArray(snap2.data) ? snap2.data : null;
            if (snapData2 && snapData2.endInfo && Number.isInteger(snapData2.endInfo.secondPlace)) {
              actualSecond = snapData2.endInfo.secondPlace;
            }
          }
        }
        // 実際の勝者が分からない (試合記録が期限切れ・未記録等) 場合は安全側に
        // 倒し、ポイントを付けない。連勝も触らない (不正解扱いではない)。
        // ただし勝者予想が無く2位予想だけのときは、勝者の不明は2位の照合を
        // 妨げない (2位だけ別に判定する)。
        const hasWinnerPred = pred.winner !== null && pred.winner !== undefined;
        const hasSecondPred = pred.secondPlace !== null && pred.secondPlace !== undefined;
        if (hasWinnerPred && (actualWinner === null || actualWinner === undefined)) {
          releasePrediction();
          return reply({ ok: false, error: "unverifiable" });
        }
        if (!hasWinnerPred && hasSecondPred && (actualSecond === null || actualSecond === undefined)) {
          releasePrediction();
          return reply({ ok: false, error: "unverifiable" });
        }
        // 引き分け (winner 0) は勝者なし=検証済みの不正解。スロット範囲外の
        // 勝者は記録の不整合のため照合不能として扱う (安全側)。
        const slotOk = Number.isInteger(playerCount) && playerCount > 0
          ? actualWinner >= 1 && actualWinner <= playerCount
          : actualWinner >= 1 && actualWinner <= 8;
        // O-NEW180: 勝者予想が無く2位予想だけのとき actualWinner=null で
        // ここに落ちて2位照合まで unverifiable になっていた。勝者側の
        // 整合性チェックは勝者予想があるときだけ行う。
        if (hasWinnerPred && actualWinner !== 0 && !slotOk) {
          releasePrediction();
          return reply({ ok: false, error: "unverifiable" });
        }
        // N-2506-NEW-C: 2位の整合性 (勝者と同一・範囲外は記録の不整合のため
        // 2位だけ照合不能とする。勝者側の判定には影響させない)。
        const secondVerifiable = Number.isInteger(actualSecond) && actualSecond >= 1
          && actualSecond <= (Number.isInteger(playerCount) && playerCount > 0 ? playerCount : 8)
          && actualSecond !== actualWinner;
        // NEW-A: 申告と実際の勝者の食い違いはログに残す (不正申告の検出用)。
        // 勝者予想が無い (2位予想だけの) ときは申告が無いため警告しない。
        if (hasWinnerPred && claimed !== String(actualWinner)) {
          try {
            console.warn("[fighter:spec-finish] claimed winner mismatch", JSON.stringify({ userId: socket.data.userId, replayId, matchId, predicted: pred.winner, claimed, actual: actualWinner }));
          } catch { /* noop */ }
        }
        const cur = fighterSpecPoints.get(socket.data.userId) || { points: 0, streak: 0 };
        const winnerCorrect = hasWinnerPred && actualWinner !== 0 && pred.winner === claimed && claimed === String(actualWinner);
        // N-2506-NEW-C: 2位予想は 4人乱闘でのみ有効 (3人・2人乱闘での可否は
        // 未確認)。連勝加算は勝者予想と同じ式を使う — 勝者側に「倍率」はなく
        // 加算式 (200 + 300×連勝) のため、2位も同じ加算 (100 + 300×連勝) とする
        // (SmashWiki「Spectator Mode」L84-85 の一般ルール「連勝が長いほど次の
        // 予想で得られるポイントが増える」に沿う)。両方当たったときの加算は
        // 判定前の連勝数を両方に使う (片方の的中で連勝が伸びてからもう片方を
        // 計算する二重取りはしない)。連勝はどちらか一方が当たれば +1、
        // 評価できた予想が外れれば 0 にリセットする。
        let secondStatus = "none";
        let secondCorrect = null;
        let secondGained = 0;
        if (hasSecondPred) {
          if (playerCount !== 4) secondStatus = "unavailable";
          else if (!secondVerifiable) secondStatus = "unverifiable";
          else {
            secondCorrect = actualSecond !== 0 && pred.secondPlace === secondPlaceClaimed && secondPlaceClaimed === String(actualSecond);
            secondStatus = secondCorrect ? "correct" : "wrong";
            if (secondCorrect) secondGained = 100 + 300 * cur.streak;
          }
        }
        const correct = winnerCorrect || secondCorrect === true;
        let gained = 0;
        if (winnerCorrect) {
          // N-2306-NEW-B: ポイント数・上限とも SmashWiki「Prediction points」
          // (L14: 正解 200pt + 連勝ごとに +300pt、L19: 上限 999,999pt) 通り。
          gained += 200 + 300 * cur.streak;
        }
        gained += secondGained;
        if (gained > 0) {
          cur.points = Math.min(999999, cur.points + gained);
          cur.streak += 1;
        } else if ((hasWinnerPred && !winnerCorrect) || secondStatus === "wrong") {
          cur.streak = 0;
        }
        fighterSpecPoints.set(socket.data.userId, cur);
        await fighterSpecSavePoints(socket.data.userId); // O-NEW204: DB 永続化 (失敗しても応答は止めない)
        consumePrediction(); // O-NEW225: 照合確定後にだけ予想を消費する
        return reply({ ok: true, replayId, correct, gained, points: cur.points, streak: cur.streak, verified: true, winnerCorrect, secondCorrect, secondGained, secondStatus });
      } catch {
        // O-NEW225: DB 例外等でも予想を消費しない (再試行可能に残す)。
        try {
          const p2 = fighterSpecPredictions.get(socket.data.userId + "\n" + (typeof payload?.replayId === "string" ? payload.replayId : ""));
          if (p2) p2.finishing = false;
        } catch { /* noop */ }
        return reply({ ok: false, error: "failed" });
      }
    });

    // N-WARN-TIMING: 切断警告・利用停止のゲート照会 (ロビー表示・モード選択時用)。
    // 判定は既存の fighterCheckPlayGate を流用。1ソケットあたり 6秒に1回まで。
    socket.on("fighter:penalty-gate", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const nowMs = Date.now();
        if (socket.data.fighterPenaltyGateAt && nowMs - socket.data.fighterPenaltyGateAt < 6000) {
          return reply({ ok: false, error: "rate-limited" });
        }
        socket.data.fighterPenaltyGateAt = nowMs;
        const gate = await fighterCheckPlayGate(socket.data.userId);
        return reply({
          ok: true,
          blocked: !!gate.blocked,
          warning: !!gate.warning,
          warningText: gate.warningText || null,
          suspendedUntil: gate.suspendedUntil || null,
          suspendReason: gate.suspendReason || null,
          disconnects: gate.disconnects || 0,
          griefs: gate.griefs || 0,
        });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    // N-BGM: バックグラウンドマッチングのキュー維持。ファイター画面外でも
    // 30秒ごとに ping を送る想定。最終確認時刻を更新し、待機秒数を返す。
    // 1ソケットあたり 5秒に1回まで。キュー削除は従来通り (明示キャンセル・
    // 退出・切断・RTT不安定時のみ。時間経過だけでの削除はない)。
    socket.on("fighter:quickplay-ping", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const nowMs = Date.now();
        if (socket.data.fighterQuickplayPingAt && nowMs - socket.data.fighterQuickplayPingAt < 5000) {
          return reply({ ok: false, error: "rate-limited" });
        }
        socket.data.fighterQuickplayPingAt = nowMs;
        const entry = fighterQuickplayQueue.get(socket.data.userId);
        if (!entry) return reply({ ok: false, error: "not-queued" });
        entry.lastPingAt = Date.now();
        return reply({ ok: true, waitSec: Math.floor((Date.now() - entry.joinedAt) / 1000) });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    socket.on("fighter:leave", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        // N-ARENA: 観戦者だった場合は観戦解除として扱う (プレイヤー側の
        // leave 処理は呼ばない。試合への影響なし)。
        const specMatch = fighterSpectateOf(socket);
        if (specMatch) fighterRemoveSpectator(specMatch, socket, "leave");
        const match = fighterMatchOf(socket);
        if (match) fighterLeaveMatch(socket, match, "leave");
        // O-NEW169/175: ロビーへ戻る明示退出では待機列・観戦待ちの所属と
        // ボイス在籍も残さない (残ると昇格で所属を奪われ、キック後も
        // シグナリングを続けられる)。
        fighterClearOtherAffiliations(socket, null, {});
        if (specMatch) fighterArenaVoiceRemoveUser(specMatch, socket.data.userId, true);
        if (match) fighterArenaVoiceRemoveUser(match, socket.data.userId, true);
        // P1-1: キュー待機中なら抜ける (ロビーに戻るボタン用)。
        fighterQuickplayRemove(socket.data.userId);
        reply({ ok: true });
      } catch {
        reply({ ok: false, error: "failed" });
      }
    });

    // N-ARENA: 観戦参加 (バトルアリーナの観客席)。プレイヤーでないこと・
    // 観戦枠の空き・パスワードを照合し、観戦専用ルームへ入れる。
    socket.on("fighter:spectate", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        if (payload && typeof payload.protocolVersion === "number" && payload.protocolVersion !== FIGHTER_PROTOCOL_VERSION) return reply({ ok: false, error: "version-outdated" });
        const userId = socket.data.userId;
        if (gameRateLimited("fighter:spectate:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = (typeof payload?.code === "string" ? payload.code : (typeof payload?.matchId === "string" ? payload.matchId : "")).trim().toUpperCase();
        if (!code) return reply({ ok: false, error: "not-found" });
        let match = fighterMatches.get(code);
        if (!match) match = await fighterRestoreOneMatch(code);
        if (!match) return reply({ ok: false, error: "not-found" });
        // O-NEW89: 試合中にキックされたプレイヤーの観戦での再入場も拒否する
        // (記録は match.kickedUserIds。レート制限の後・パスワード照合より前)。
        if (match.kickedUserIds instanceof Set && match.kickedUserIds.has(userId)) return reply({ ok: false, error: "kicked" });
        if (match.players.some((p) => p && p.userId === userId)) return reply({ ok: false, error: "is-player" });
        // O-NEW169: 他試合で対戦中なら観戦に入れない (入ると
        // fighterSpectateId が立ち、自分の試合の入力が全て捨てられる)。
        const otherMatchSpec = fighterOtherPlayerMatch(socket, match);
        if (otherMatchSpec && (otherMatchSpec.status === "fighting" || otherMatchSpec.status === "paused")) {
          return reply({ ok: false, error: "in-match" });
        }
        const list = fighterSpectatorList(match);
        const existing = list.find((s) => s.userId === userId);
        if (existing) {
          // O-NEW169: 再参加時も他所属を解除する (同一アリーナの
          // 待機列は維持)。O-NEW172: 待機列の順番も継続する。
          fighterClearOtherAffiliations(socket, match, { keepQueueInKeep: true, keepPendingInKeep: true });
          fighterArenaRebindQueue(match, socket);
          // 再接続時の再参加: ソケットを差し替えて観戦を継続する。
          existing.socketId = socket.id;
          delete existing.disconnectedAt;
          socket.data.fighterSpectateId = match.id;
          socket.join("fighter-spec:" + match.id);
          io.to(socket.id).emit("fighter:spec-state", fighterBuildSpecSnapshot(match));
          return reply({ ok: true, ...fighterArenaInfoPayload(match) });
        }
        // O-NEW166: 観戦待ち中の再接続は socketId を差し替えて継続する
        // (already-queued で弾くと昇格時に死んだソケットとして捨てられる)。
        const pendingSelf = Array.isArray(match.pendingSpectators)
          ? match.pendingSpectators.find((sp) => sp.userId === userId) : null;
        if (pendingSelf) {
          fighterClearOtherAffiliations(socket, match, { keepQueueInKeep: true, keepPendingInKeep: true });
          fighterArenaRebindQueue(match, socket);
          pendingSelf.socketId = socket.id;
          delete pendingSelf.disconnectedAt;
          socket.data.fighterSpectateId = match.id;
          socket.join("fighter-spec:" + match.id);
          match.lastActive = Date.now();
          return reply({ ok: true, pendingSpectate: true, ...fighterArenaInfoPayload(match) });
        }
        // O-NEW105: アリーナ総人数の上限 (観戦者上限より根本の原因として
        // 先に返す)。既存観戦者の再接続は上で返っている。待機列・観戦待ち
        // のメンバーが観戦に回る場合は総人数を増やさないため通す。
        if (match.arena && !fighterArenaIsMember(match, socket) && fighterArenaIsFull(match)) return reply({ ok: false, error: "arena-full" });
        const maxSpec = typeof match.maxSpectators === "number" ? match.maxSpectators : 8;
        if (list.length >= maxSpec) return reply({ ok: false, error: "spectators-full" });
        // O-NEW114: 部外者も観客席に入れる (本家は入室した全員がまず
        // 待機エリアへ入り、観客席・待機列へ移動する。所属は入室の
        // 結果であって前提ではない)。キック・満員・パスワード・
        // タイプ・公開範囲・ブロックの各ゲートは従来通り残す。
        // 試合中の入室は pendingSpectators (次試合から観戦) のまま。
        if (match.arenaPasswordHash) {
          const pwCheck = fighterArenaCheckPassword(match, userId, payload?.password ?? payload?.arenaPassword);
          if (pwCheck !== "ok") return reply({ ok: false, error: pwCheck });
        }
        // N-2306-NEW5: アリーナのタイプによる入場チェック (観戦も対象)。
        if (match.arena) {
          const typeErr = await fighterArenaCheckTypeGate(match, userId);
          if (typeErr) return reply({ ok: false, error: typeErr });
        }
        // N-2811-NEW7: アリーナの公開範囲による入場チェック (観戦も対象。
        // friends のアリーナは作成者のフレンド以外を弾く。待機列に入れていない
        // 非フレンドは上の所属チェックで既に弾かれているため、ここは保険)。
        if (match.arena) {
          const visErr = await fighterArenaCheckVisibilityGate(match, userId);
          if (visErr) return reply({ ok: false, error: visErr });
        }
        // O-NEW114: ブロック関係のある相手のアリーナには観戦でも入れない
        // (fighter:join の O-BLK と同じ。部外者入室で開く経路を塞ぐ)。
        if (match.arena) {
          const hostId = match.hostUserId || (match.players[0] ? match.players[0].userId : null);
          if (hostId && hostId !== userId && (await fighterIsBlocked(userId, hostId))) return reply({ ok: false, error: "blocked" });
        }
        // O-NEW169: await 中に他試合が開始していたら観戦に入れない。
        // 確定時に他所属 (QP・他アリーナ待機列等) を全て解除する。
        // 同一アリーナの待機列は観戦と併存できるため維持する。
        const otherMatchSpecCommit = fighterOtherPlayerMatch(socket, match);
        if (otherMatchSpecCommit && (otherMatchSpecCommit.status === "fighting" || otherMatchSpecCommit.status === "paused")) {
          return reply({ ok: false, error: "in-match" });
        }
        fighterClearOtherAffiliations(socket, match, { keepQueueInKeep: true, keepPendingInKeep: true });
        fighterArenaRebindQueue(match, socket);
        const name = socket.data.displayName || "観戦者";
        // N-2306-NEW7: 試合中の入室は次の試合まで観戦できない (本家通り)。
        // 待機列 (pendingSpectators) に入れ、試合開始時に昇格させる。
        // 観戦上限は待機中も含めて数える (満員のまま待たせないため)。
        if (match.arena && (match.status === "fighting" || match.status === "paused")) {
          const pending = Array.isArray(match.pendingSpectators) ? match.pendingSpectators : (match.pendingSpectators = []);
          if (pending.some((s) => s.userId === userId)) return reply({ ok: false, error: "already-queued" });
          if (list.length + pending.length >= maxSpec) return reply({ ok: false, error: "spectators-full" });
          pending.push({ socketId: socket.id, userId, name, joinedAt: Date.now() });
          socket.data.fighterSpectateId = match.id;
          socket.join("fighter-spec:" + match.id);
          match.lastActive = Date.now();
          fighterEmitArenaUpdate(match);
          return reply({ ok: true, pendingSpectate: true, ...fighterArenaInfoPayload(match) });
        }
        list.push({ socketId: socket.id, userId, name, joinedAt: Date.now() });
        socket.data.fighterSpectateId = match.id;
        socket.join("fighter-spec:" + match.id);
        match.lastActive = Date.now();
        fighterEmitArenaUpdate(match);
        // 途中参加でも即画面が出るよう、現在の状態を1回送る。
        io.to(socket.id).emit("fighter:spec-state", fighterBuildSpecSnapshot(match));
        return reply({ ok: true, ...fighterArenaInfoPayload(match) });
      } catch (e) {
        process.stderr.write("[error] fighter:spectate failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // N-ARENA: 観戦を外す (試合への影響なし)。
    socket.on("fighter:unspectate", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // 2026-12-14 連続スイープ 0941 #12: RLなし＋正規化前長さ検査なし。
        if (gameRateLimited("fighter:unspectate:" + socket.data.userId, 30, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const id = normalizeMatchCodeId(payload?.matchId) || "";
        const match = (id ? fighterMatches.get(id) : null) || fighterSpectateOf(socket);
        if (!match) return reply({ ok: true, removed: false });
        const removed = fighterRemoveSpectator(match, socket, "leave");
        return reply({ ok: true, removed });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    // N-ARENA: 参加せずに部屋情報を返す (コード入力UIの参加前確認用)。
    socket.on("fighter:arena-info", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        if (gameRateLimited("fighter:arena-info:" + socket.data.userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = (typeof payload?.code === "string" ? payload.code : (typeof payload?.matchId === "string" ? payload.matchId : "")).trim().toUpperCase();
        if (!code) return reply({ ok: false, error: "not-found" });
        let match = fighterMatches.get(code);
        if (!match) match = await fighterRestoreOneMatch(code);
        if (!match) return reply({ ok: false, error: "not-found" });
        return reply({ ok: true, ...fighterArenaInfoPayload(match) });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    // N-ARENA: ホストによるキック。観戦者は観戦解除＋ fighter:kicked 通知、
    // プレイヤーは既存の leave 経路 (不戦敗扱いは従来通り)。
    socket.on("fighter:arena-kick", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // 2026-12-09 1741 #5: 兄弟のアリーナ系と同じ 10回/分で制限する。
        // 従来は無制限で、敵対的ホストが再参加してくる観戦者・待機列
        // メンバーを繰り返しキックしてアリーナ全員への配信を洪水にできた。
        if (gameRateLimited("fighter:arena-kick:" + socket.data.userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = (typeof payload?.matchId === "string" ? payload.matchId : "").trim().toUpperCase();
        const match = fighterMatches.get(code);
        if (!match) return reply({ ok: false, error: "not-found" });
        const hostId = match.hostUserId || (match.players[0] ? match.players[0].userId : null);
        if (!hostId || hostId !== socket.data.userId) return reply({ ok: false, error: "not-host" });
        const targetUserId = typeof payload?.targetUserId === "string" ? payload.targetUserId : "";
        if (!targetUserId || targetUserId === socket.data.userId) return reply({ ok: false, error: "invalid-target" });
        fighterDeleteStagePick(match, targetUserId); // O-NEW203: キック対象のステージ希望を外す
        // O-NEW188: 観戦＋待機列など複数所属している場合も全て外す
        // (最初に見つかった所属だけ外して戻ると、待機列から昇格できてしまう)。
        const kickedKinds = [];
        const notifiedSockets = new Set();
        const notifyKicked = (sid) => {
          if (!sid || notifiedSockets.has(sid)) return;
          notifiedSockets.add(sid);
          try { io.to(sid).emit("fighter:kicked", { matchId: match.id, reason: "kicked" }); } catch { /* noop */ }
        };
        {
          const specList = fighterSpectatorList(match);
          for (let i = specList.length - 1; i >= 0; i--) {
            if (specList[i].userId !== targetUserId) continue;
            const sp = specList[i];
            notifyKicked(sp.socketId);
            const targetSocket = sp.socketId ? io.sockets.sockets.get(sp.socketId) : null;
            if (targetSocket) {
              fighterRemoveSpectator(match, targetSocket, "kicked", { keepVoice: true });
              // fighterRemoveSpectator は観戦待ちを先に外すため、観戦リストに
              // 残っていたらここで外す (併存時の取り残し防止)。
              const remain = specList.indexOf(sp);
              if (remain >= 0) specList.splice(remain, 1);
            } else specList.splice(i, 1);
            if (!kickedKinds.includes("spectator")) kickedKinds.push("spectator");
          }
        }
        if (Array.isArray(match.waitingQueue)) {
          for (let i = match.waitingQueue.length - 1; i >= 0; i--) {
            if (match.waitingQueue[i].userId !== targetUserId) continue;
            notifyKicked(match.waitingQueue[i].socketId);
            match.waitingQueue.splice(i, 1);
            if (!kickedKinds.includes("queue")) kickedKinds.push("queue");
          }
        }
        if (Array.isArray(match.pendingSpectators)) {
          for (let i = match.pendingSpectators.length - 1; i >= 0; i--) {
            if (match.pendingSpectators[i].userId !== targetUserId) continue;
            const pm = match.pendingSpectators[i];
            notifyKicked(pm.socketId);
            const pSocket = pm.socketId ? io.sockets.sockets.get(pm.socketId) : null;
            if (pSocket) fighterRemoveSpectator(match, pSocket, "kicked", { keepVoice: true });
            else match.pendingSpectators.splice(i, 1);
            if (!kickedKinds.includes("spectator")) kickedKinds.push("spectator");
          }
        }
        if (kickedKinds.length > 0) fighterEmitArenaUpdate(match);
        // O-NEW217: 協力参加者は同一ユーザーの全スロットが対象
        // (最初の1つだけ空けると相方が残って除名が効かなかった)。
        const targetSlots = match.players.map((p, i) => (p && p.userId === targetUserId ? i : -1)).filter((i) => i >= 0);
        const slot = targetSlots.length > 0 ? targetSlots[0] : -1;
        if (slot < 0) {
          if (kickedKinds.length === 0) return reply({ ok: false, error: "not-found" });
          // O-NEW175/188: 全所属を外したのでボイス在籍も外す。
          fighterArenaVoiceRemoveUser(match, targetUserId, true);
          return reply({ ok: true, kicked: kickedKinds[0], kickedKinds });
        }
        const targetSocket = targetSlots.map((i) => match.players[i].socketId).filter(Boolean)
          .map((sid) => io.sockets.sockets.get(sid)).find(Boolean) || null;
        // O-NEW214: 切断猶予中・CPU代打中 (ソケット不在) でもスロット単位で
        // キックを進める。試合中アリーナは下の無効化経路がソケット不在でも
        // 動く。待機中・終了後はスロットを空けて除名を確定させる
        // (部分除名だけ先に確定する形にしない)。
        if (!targetSocket && !(match.arena && (match.status === "fighting" || match.status === "paused"))) {
          for (const i of targetSlots) {
            match.players[i] = null;
            if (match.colors) match.colors[i] = 0;
            if (Array.isArray(match.cpuSlots)) match.cpuSlots[i] = false;
          }
          fighterArenaVoiceRemoveUser(match, targetUserId, true);
          if (match.status === "waiting") {
            for (const i of targetSlots) fighterArenaPromoteQueueToSlot(match, i);
            fighterEmitLobby(match);
          }
          if (fighterMatches.has(match.id)) fighterEmitArenaUpdate(match);
          return reply({ ok: true, kicked: "player" });
        }
        // N-0706-NEW4: アリーナで試合中のプレイヤーキックは「全員をアリーナへ
        // 戻す」扱いにする (本家 SmashWiki「Battle Arena」)。試合は無かったことに
        // なり、キックされた側の敗北・切断ペナルティ記録は付けない (fighterEndMatch /
        // recordFighterResults を呼ばない)。待機中・試合終了後のキックと
        // 非アリーナのキックは従来通り leave 経路 (不戦敗扱い)。
        if (match.arena && (match.status === "fighting" || match.status === "paused")) {
          const kickedName = match.players[slot] ? match.players[slot].name : "";
          for (const i of targetSlots) notifyKicked(match.players[i] ? match.players[i].socketId : null); // O-NEW188/217
          // O-NEW89: 試合中のプレイヤーキックでは、キックされた userId を
          // このアリーナ (match オブジェクト) に記録し、同じアリーナへの
          // 再入場を拒否する (fighter:join / fighter:spectate /
          // fighter:arena-join-queue で "kicked" を返す)。
          // 本家側の根拠は GameFAQs 報告1件のみ (試合中のキックでは再入場
          // 不可)。試合外のキック (待機中・試合終了後の leave 経路、
          // 観戦者・待機列のキック) は本家側の再入場可否が未確認のため、
          // 今回は記録しない。
          // 記録はインメモリの Set で、アリーナ (match) が消えれば一緒に
          // 消える (アリーナ存続中のみ有効)。ホストがアリーナを作り直すと
          // 新しい match オブジェクトになるため記録は消えて再入場可になるが、
          // それは仕様とする。DB 復元された match には Set が無いため
          // ここで遅延初期化し、参加側は instanceof Set でガードする。
          if (!(match.kickedUserIds instanceof Set)) match.kickedUserIds = new Set();
          match.kickedUserIds.add(targetUserId);
          // O-NEW175: 試合中キックでもボイス在籍を外す (再入場禁止と対)。
          fighterArenaVoiceRemoveUser(match, targetUserId, true);
          fighterArenaKickReturnToLobby(match, targetSlots); // O-NEW217
          fighterArenaLogPush(match, "kick", `${kickedName} をキックしたため試合を中断しアリーナに戻りました`, socket.data.displayName || "ホスト");
          fighterEmitToArenaMembers(match, "fighter:arena-match-voided", { matchId: match.id, kickedUserId: targetUserId, kickedName });
          fighterEmitLobby(match);
          if (fighterMatches.has(match.id)) fighterEmitArenaUpdate(match);
          return reply({ ok: true, kicked: "player", matchVoided: true });
        }
        fighterLeaveMatch(targetSocket, match, "leave");
        // O-NEW175: キックされたプレイヤーのボイス在籍も外す。
        fighterArenaVoiceRemoveUser(match, targetUserId, true);
        if (fighterMatches.has(match.id)) fighterEmitArenaUpdate(match);
        return reply({ ok: true, kicked: "player" });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    // O-NEW90: ゲーム内からの通報 (ソケット経由)。本家は Vault → Records →
    // Past Opponents → Report で理由を選んで通報する (Nintendo Support
    // a_id/42814)。理由は本家の選択肢に合わせた次の5つだけ。
    // 既存の REST 通報 (src/app/api/reports/route.ts) と同じ規則:
    // 10回/時・ユーザー単位のレート制限、open の重複は作らない、対象の
    // 存在確認あり。モデレーション運用 (警告・利用停止) への接続は本ラウンド
    // では行わない。Report.status の dismissed / removed は既存の管理画面
    // フローで扱う想定で、ここでは open の Report 行を作るだけ。
    // エラーコードは A班との契約通り unauthorized / invalid-target /
    // already-reported / rate-limited / failed の5つだけを使う。
    // ペイロードの形式不正 (理由が5つ以外・details が500字超・details が
    // 文字列以外) は failed で返す (正規クライアントは理由を5つの選択肢から
    // しか送らないため到達しない想定)。
    socket.on("fighter:report-player", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        if (gameRateLimited("fighter:report-player:" + userId, 10, 60 * 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const targetUserId = typeof payload?.targetUserId === "string" ? payload.targetUserId : "";
        if (!targetUserId || targetUserId === userId) return reply({ ok: false, error: "invalid-target" });
        const reason = typeof payload?.reason === "string" ? payload.reason : "";
        if (!["不適切なニックネーム", "チート", "放置", "嫌がらせ", "その他"].includes(reason)) return reply({ ok: false, error: "failed" });
        const detailsRaw = typeof payload?.details === "string" ? payload.details.trim() : (payload?.details == null ? "" : null);
        if (detailsRaw === null) return reply({ ok: false, error: "failed" });
        // details は任意・500字まで。長い場合は切り捨てではなく拒否する
        // (REST 通報の safeText(500) と同じ上限。切り捨てはしない)。
        if (detailsRaw.length > 500) return reply({ ok: false, error: "failed" });
        const matchId = typeof payload?.matchId === "string" ? payload.matchId.trim().toUpperCase() : "";
        if (matchId) {
          // 試合指定あり: 報告者と対象の両方がその試合の参加者
          // (プレイヤー・待機列・観戦者・観戦待ち) である場合だけ
          // 受け付ける (O-NEW228: 接点のない第三者通報を防ぐ)。
          // メモリに無い試合 (未復元) は確認できないため invalid-target。
          const match = fighterMatches.get(matchId);
          if (!match) return reply({ ok: false, error: "invalid-target" });
          const memberIds = new Set([
            ...match.players.filter(Boolean).map((p) => p.userId),
            ...(Array.isArray(match.waitingQueue) ? match.waitingQueue.map((q) => q.userId) : []),
            ...fighterSpectatorList(match).map((s) => s.userId),
            ...(Array.isArray(match.pendingSpectators) ? match.pendingSpectators.map((q) => q.userId) : []),
          ]);
          if (!memberIds.has(targetUserId) || !memberIds.has(userId)) return reply({ ok: false, error: "invalid-target" });
        } else {
          // O-NEW228: 試合指定なしは過去の対戦相手 (FighterPastOpponent)
          // だけ受け付ける (過去一覧からの通報 O-NEW132 は維持)。
          const past = await prisma.fighterPastOpponent.findUnique({
            where: { userId_opponentId: { userId, opponentId: targetUserId } },
            select: { id: true },
          }).catch(() => null);
          if (!past) return reply({ ok: false, error: "invalid-target" });
        }
        const existing = await prisma.report.findFirst({ where: { reporterId: userId, targetType: "user", targetId: targetUserId, status: "open" }, select: { id: true } });
        if (existing) return reply({ ok: false, error: "already-reported" });
        const report = await prisma.report.create({
          data: { reporterId: userId, targetType: "user", targetId: targetUserId, reason, details: detailsRaw || (matchId ? `fighter match ${matchId}` : null) },
          select: { id: true },
        });
        return reply({ ok: true, id: report.id });
      } catch (e) {
        process.stderr.write("[error] fighter:report-player failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // O-NEW102 第1段階: 共有リプレイの通報。既存 Report 仕組みを流用し、
    // 自動処分は作らない (O-NEW90 と同じく Report 行の作成まで。管理者が
    // 既存フローで dismissed / removed を決める)。
    // O-NEW228: 自分のリプレイへの通報は受け付けない (自作自演の
    // 通報行を作れないようにする)。
    // 理由の文言は本家の通報理由が公開頁にないため暫定の3択。
    socket.on("fighter:replay-report", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        if (gameRateLimited("fighter:replay-report:" + userId, 10, 60 * 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        if (!payload || typeof payload.id !== "string" || !payload.id || payload.id.length > 64) return reply({ ok: false, error: "failed" });
        const reason = typeof payload.reason === "string" ? payload.reason : "";
        if (!["不適切な内容", "チート", "その他"].includes(reason)) return reply({ ok: false, error: "failed" });
        const detailsRaw = typeof payload.details === "string" ? payload.details.trim() : (payload.details == null ? "" : null);
        if (detailsRaw === null || detailsRaw.length > 500) return reply({ ok: false, error: "failed" });
        const row = await prisma.fighterReplay.findUnique({ where: { id: payload.id }, select: { id: true, userId: true } });
        if (!row) return reply({ ok: false, error: "not-found" });
        if (row.userId === userId) return reply({ ok: false, error: "invalid-target" }); // O-NEW228
        const existing = await prisma.report.findFirst({
          where: { reporterId: userId, targetType: "fighter_replay", targetId: payload.id, status: "open" },
          select: { id: true },
        });
        if (existing) return reply({ ok: false, error: "already-reported" });
        const report = await prisma.report.create({
          data: { reporterId: userId, targetType: "fighter_replay", targetId: payload.id, reason, details: detailsRaw || null },
          select: { id: true },
        });
        return reply({ ok: true, id: report.id });
      } catch (e) {
        process.stderr.write("[error] fighter:replay-report failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // N-ARENA: ホストによる早期開始 (2人以上そろっていれば開始できる)。
    // 空きスロットがあれば人数分に詰めてから、既存の開始＋15秒レディアップ
    // の仕組み (fighterBeginMatch) を再利用する。観戦者は人数に数えない。
    socket.on("fighter:arena-start", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // 2026-12-14 連続スイープ 0941 #12: RLなし＋正規化前長さ検査なし。
        if (gameRateLimited("fighter:arena-start:" + socket.data.userId, 30, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        if (payload && typeof payload.protocolVersion === "number" && payload.protocolVersion !== FIGHTER_PROTOCOL_VERSION) return reply({ ok: false, error: "version-outdated" });
        const code = normalizeMatchCodeId(payload?.matchId) || "";
        const match = fighterMatches.get(code);
        if (!match) return reply({ ok: false, error: "not-found" });
        // O-NEW108: 本家 Battle Arena はリング内の誰でも開始できる
        // (リング内の誰かが押すと開始し、全員に15秒レディアップ)。
        // ホスト限定をやめ、リング参加者なら誰でも開始できる。
        // 待機列・観戦者は開始できない (本家もリング内のみ)。
        // コード対戦 (非アリーナ) でも現行通りこのハンドラを使え、
        // リング参加者なら開始できる (満員自動開始が主経路のため
        // 影響は小さい。現行挙動を壊さない範囲でアリーナ限定にしない)。
        const inRing = match.players.some((p) => p && p.userId === socket.data.userId);
        if (!inRing) return reply({ ok: false, error: "not-in-ring" });
        if (match.status !== "waiting") return reply({ ok: false, error: "already-started" });
        const filledCount = match.players.filter((p) => p).length;
        if (filledCount < 2) return reply({ ok: false, error: "not-enough-players" });
        if (filledCount < match.players.length) {
          // 空きスロットを詰める (未参加スロットの「対戦相手」ダミーを
          // 含んだまま始めないよう、人数分の試合に作り直す)。
          const keep = match.players.map((p, i) => (p ? i : -1)).filter((i) => i >= 0);
          const oldFighters = match.state.fighters || [];
          const newPlayers = keep.map((oldIdx, ni) => ({ ...match.players[oldIdx], slot: ni + 1 }));
          const mkPlayers = keep.map((oldIdx) => ({
            name: match.players[oldIdx] ? match.players[oldIdx].name : (oldFighters[oldIdx] ? oldFighters[oldIdx].name : "対戦相手"),
            charId: oldFighters[oldIdx] ? oldFighters[oldIdx].charId : "link",
            team: Array.isArray(match.teams) ? (match.teams[oldIdx] ?? -1) : -1,
            ...fighterCtlSpread(match, oldIdx),
          }));
          match.players = newPlayers;
          if (Array.isArray(match.teams)) match.teams = keep.map((oldIdx) => match.teams[oldIdx]);
          if (Array.isArray(match.colors)) match.colors = keep.map((oldIdx) => match.colors[oldIdx] ?? 0);
          // O-NEW112: 空きスロットを詰めたらハンデもスロットに追随させる
          // (従来は teams/colors だけ詰め替えており、詰めた後の再構築・
          // 開始時再適用で別スロットの開始%が付いていた)。
          if (Array.isArray(match.handicaps)) match.handicaps = keep.map((oldIdx) => match.handicaps[oldIdx] ?? 0);
          const n = newPlayers.length;
          const stOpts = {
            stageId: match.stageId, stocks: match.stocks, timeLimit: match.timeLimit,
            // S-2911-NEW154: タイム戦 (match.timeBattle が無ければ前試合の state から引く)。
            timeBattle: match.timeBattle ?? match.state?.timeBattle ?? false,
            staminaHp: match.staminaHp ?? match.state.staminaHp ?? 0,
            tapJump: match.tapJump ?? match.state.tapJump ?? true,
            stickSensitivity: match.stickSensitivity ?? match.state.stickSensitivity ?? 1,
            abSmash: match.abSmash ?? match.state.abSmash ?? false,
            fsMeterOn: !!match.fsMeterOn, itemsOn: !!match.itemsOn, teamMode: !!match.teamMode,
            teamAttack: !!match.teamAttack,
            launchRate: match.launchRate ?? match.state?.launchRate ?? 1,
            hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true,
            handicaps: match.handicaps, underdogBoost: !!match.underdogBoost,
          };
          match.state = n === 2
            ? fighterCreateMatchState({ ...stOpts, p1Name: mkPlayers[0].name, p2Name: mkPlayers[1].name, p1Char: mkPlayers[0].charId, p2Char: mkPlayers[1].charId, p1Ctl: newPlayers[0]?.ctl, p2Ctl: newPlayers[1]?.ctl })
            : fighterCreateMatchState({ ...stOpts, players: mkPlayers });
          match.inputs = Array.from({ length: n }, () => ({ ...FIGHTER_EMPTY_INPUT }));
          match.seqs = Array.from({ length: n }, () => 0);
          match.inputQueue = Array.from({ length: n }, () => []);
          match.lastApplied = Array.from({ length: n }, () => ({ ...FIGHTER_EMPTY_INPUT }));
          match.dropCount = Array.from({ length: n }, () => 0);
          match.dropAt = Array.from({ length: n }, () => []);
          match.hasTickedInput = Array.from({ length: n }, () => false);
          match.disconnectTimers = Array.from({ length: n }, () => null);
          match.disconnectStartedAt = Array.from({ length: n }, () => 0);
          // N-2306-NEW8: CPU 代打の配列も人数に合わせる。
          match.cpuSlots = Array.from({ length: n }, () => false);
          match.disconnectInfos = []; // O-NEW134
          match.tauntSent = {}; // O-NEW133
          match.cpuTakeoverTimers = Array.from({ length: n }, () => null);
        }
        const { startStageId, stageForm } = fighterBeginMatch(match);
        return reply({ ok: true, matchId: match.id, started: true, stageId: startStageId, stageForm });
      } catch (e) {
        process.stderr.write("[error] fighter:arena-start failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // N-2306-NEW2: アリーナのルール変更 (ホストのみ。作成後でも可。
    // 本家 ver.6.0.0: 解散せずにルールを変更できる)。
    // 変更できるのはストック・制限時間・ステージ形式・観戦者上限・
    // ローテーション・タイプ。最大人数は変更できない (players 配列の
    // 作り直しが危険なため。変えたい場合は部屋を作り直す)。
    // 待機中は試合状態も作り直す。対戦中は次の試合から適用する。
    socket.on("fighter:arena-rules", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        if (gameRateLimited("fighter:arena-rules:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = (typeof payload?.matchId === "string" ? payload.matchId : "").trim().toUpperCase();
        const match = fighterMatches.get(code);
        if (!match) return reply({ ok: false, error: "not-found" });
        if (!match.arena) return reply({ ok: false, error: "not-arena" });
        const hostId = match.hostUserId || (match.players[0] ? match.players[0].userId : null);
        if (!hostId || hostId !== userId) return reply({ ok: false, error: "not-host" });
        if (typeof payload?.maxPlayers === "number") return reply({ ok: false, error: "cannot-change-players" });
        // O-NEW165/181: 試合中のルール変更は全項目を保留して次の試合から
        // 適用する (一部だけ即時反映されると表示・永続化・次試合で
        // 「今の試合」と「次の試合」のルールが混ざる)。
        // O-NEW171: 保留分もゲート (arenaType) を通ってから確定する。
        // 従来は検証前に書き込んでいたため、ゲート失敗でエラー返却しても
        // 保留分だけ残って次試合に無言適用されていた。
        let deferredRules = false;
        let deferredPending = null;
        // O-NEW202: 試合中なら全項目を保留へ回す処理。ゲート確認の await
        // 前だけでなく await 後にも呼ぶ (待機中に受け付け、資格確認中に
        // 試合が始まった変更が開始済み試合へ即時入りしないようにする)。
        const deferIfFighting = () => {
          if (deferredPending) return;
          if (match.status !== "fighting" && match.status !== "paused") return;
          const pending = {};
          let hasPending = false;
          for (const k of FIGHTER_ARENA_RULE_KEYS) {
            if (payload && k in payload) { pending[k] = payload[k]; hasPending = true; }
          }
          if (hasPending) {
            deferredPending = pending;
            // arenaType のゲート判定だけは保留前の値で先に行うため残す
            // (適用自体は保留側。下の nextArenaType 適用は deferred 時は行わない)。
            payload = { ...payload };
            for (const k of FIGHTER_ARENA_RULE_KEYS) { if (k !== "arenaType") delete payload[k]; }
          }
        };
        deferIfFighting();
        // O-NEW115: ルール変更は原子的に適用する。失敗しうるゲート
        // (arenaType の elite/beginners) は書き込みより前に全て確認し、
        // ゲート落ちのときはストック等も一切書き込まずに返す
        // (従来は書き込み後にゲートで返していたため、エラーでも
        // 一部のルールだけ無言で適用されていた)。
        let nextArenaType = null;
        if (typeof payload?.arenaType === "string") {
          const v = fighterSanitizeArenaType(payload.arenaType);
          if (v !== match.arenaType) {
            if (v === "elite" || v === "beginners") {
              const hasElite = await fighterUserHasAnyElite(userId);
              if (v === "elite" && !hasElite) return reply({ ok: false, error: "not-elite" });
              if (v === "beginners" && hasElite) return reply({ ok: false, error: "is-elite" });
            }
            nextArenaType = v;
          }
        }
        // O-NEW202: await (elite/beginners ゲート) の間に試合が始まって
        // いれば、ここで保留 (次の試合から) に回し直す。nextArenaType の
        // 即時適用は下の !deferredPending 条件で止まる。
        deferIfFighting();
        // O-NEW171: ゲートを通ったので保留分を確定し、表示用の変更文も作る。
        const deferredChanges = [];
        if (deferredPending) {
          match._pendingArenaRules = { ...(match._pendingArenaRules || {}), ...deferredPending };
          deferredRules = true;
          const pv = fighterPendingArenaRulesPayload(match) || {};
          if (typeof pv.teamMode === "boolean" && (pv.teamMode && match.players.length === 4) !== !!match.teamMode) {
            deferredChanges.push(`チーム戦 ${match.teamMode ? "ON" : "OFF"}→${pv.teamMode && match.players.length === 4 ? "ON" : "OFF"}`);
          }
          if (typeof pv.firstTo === "number" && pv.firstTo !== (match.firstTo ?? 0)) {
            deferredChanges.push(`先に${pv.firstTo === 0 ? "なし" : pv.firstTo + "勝"}`);
          }
          if (typeof pv.rotation === "string" && pv.rotation !== match.rotation) {
            deferredChanges.push(`ローテーション ${match.rotation}→${pv.rotation}`);
          }
          if (typeof pv.maxSpectators === "number" && pv.maxSpectators !== match.maxSpectators) {
            deferredChanges.push(`観戦者上限 ${match.maxSpectators}→${pv.maxSpectators}`);
          }
          // O-NEW181: 残りの保留項目も変更文に載せる。
          const deferredLabels = { stocks: "ストック", timeLimit: "制限時間", timeBattle: "対戦形式", stageMode: "ステージ", underdogBoost: "アンダードッグブースト", handicaps: "ダメージハンデ", teamAttack: "味方攻撃", arenaType: "タイプ", bgm: "部屋BGM", voiceEnabled: "ボイスチャット", staminaHp: "体力制", fsMeterOn: "FSメーター", launchRate: "ふっとび率", hazardsOn: "ハザード" };
          for (const [k, label] of Object.entries(deferredLabels)) {
            if (k in pv) deferredChanges.push(`${label}→${Array.isArray(pv[k]) ? pv[k].join("/") : pv[k]}`);
          }
          if (deferredChanges.length === 0) deferredChanges.push("保留中のルール");
        }
        const changes = [];
        if (typeof payload?.stocks === "number") {
          const v = Math.max(1, Math.min(99, Math.floor(payload.stocks)));
          if (v !== match.stocks) { changes.push(`ストック ${match.stocks}→${v}`); match.stocks = v; }
        }
        if (typeof payload?.timeLimit === "number") {
          const v = Math.max(0, Math.min(5940, Math.floor(payload.timeLimit)));
          if (v !== match.timeLimit) { changes.push(`制限時間 ${match.timeLimit === 0 ? "なし" : match.timeLimit + "秒"}→${v === 0 ? "なし" : v + "秒"}`); match.timeLimit = v; }
        }
        // S-2911-NEW154: タイム戦の切替 (本家 Time)。次の試合から適用される
        // (待機中は fighterArenaRebuildState で作り直すため即反映)。
        if (typeof payload?.timeBattle === "boolean") {
          if (payload.timeBattle !== !!match.timeBattle) { changes.push(`対戦形式 ${payload.timeBattle ? "タイム戦" : "ストック戦"}`); match.timeBattle = payload.timeBattle; }
        }
        if (typeof payload?.stageMode === "string") {
          const v = fighterSanitizeStageMode(payload.stageMode);
          if (v !== match.stageMode) { changes.push(`ステージ ${match.stageMode}→${v}`); match.stageMode = v; }
        }
        if (typeof payload?.maxSpectators === "number") {
          const v = Math.max(0, Math.min(8, Math.floor(payload.maxSpectators)));
          if (v !== match.maxSpectators) { changes.push(`観戦者上限 ${match.maxSpectators}→${v}`); match.maxSpectators = v; }
        }
        // R-1906-NEW7: 先に○勝 (0 = なし、2/3/5)。セット進行中の変更は次の試合から。
        if (typeof payload?.firstTo === "number") {
          const v = [0, 2, 3, 5].includes(Math.floor(payload.firstTo)) ? Math.floor(payload.firstTo) : 0;
          if (v !== (match.firstTo ?? 0)) { changes.push(`先に${v === 0 ? "なし" : v + "勝"}`); match.firstTo = v; }
        }
        // R-1906-NEW4: アンダードッグブーストの変更。
        if (typeof payload?.underdogBoost === "boolean") {
          if (payload.underdogBoost !== !!match.underdogBoost) { changes.push(`アンダードッグブースト ${payload.underdogBoost ? "ON" : "OFF"}`); match.underdogBoost = payload.underdogBoost; }
        }
        // R-1906-NEW3: ダメージハンデの変更 (スロット順 0〜300%)。
        if (Array.isArray(payload?.handicaps)) {
          const v = payload.handicaps.slice(0, 8).map((h) => typeof h === "number" ? Math.max(0, Math.min(300, Math.floor(h))) : 0);
          if (JSON.stringify(v) !== JSON.stringify(match.handicaps ?? [])) { changes.push("ダメージハンデを変更"); match.handicaps = v; }
        }
        // O-NEW111: チーム戦の切替 (4人部屋のみ)。rotation の正規化より
        // 前に処理し、同じリクエストで両方が来たら新しい teamMode で
        // rotation を正規化する。人数判定は現在のスロット数で行う
        // (早期開始で詰めた後は match.maxPlayers が旧定員のまま残るため)。
        // 試合中の切替は次試合から (リマッチ・再構築が match の値を読む)。
        if (typeof payload?.teamMode === "boolean") {
          const v = payload.teamMode && match.players.length === 4;
          if (v !== !!match.teamMode) {
            changes.push(`チーム戦 ${match.teamMode ? "ON" : "OFF"}→${v ? "ON" : "OFF"}`);
            match.teamMode = v;
            // teams を作り直す。ON 時は既存の有効値を残し、未設定スロットは
            // スロット順に 0,0,1,1 で埋める。OFF 時は全て -1。
            const prevTeams = Array.isArray(match.teams) ? match.teams : [];
            match.teams = Array.from({ length: match.players.length }, (_, i) => (v ? (prevTeams[i] === 0 || prevTeams[i] === 1 ? prevTeams[i] : (i < 2 ? 0 : 1)) : -1));
            // 現在の rotation が新しい形式に合わなければ寄せる (無言書き換えを
            // ルール変更ログの changes に載せて見えるようにする)。
            const r = fighterSanitizeArenaRotation(match.rotation, match.teamMode, match.players.length);
            if (r !== match.rotation) { changes.push(`ローテーション ${match.rotation}→${r}`); match.rotation = r; }
          }
        }
        if (typeof payload?.rotation === "string") {
          const v = fighterSanitizeArenaRotation(payload.rotation, match.teamMode, match.maxPlayers);
          if (v !== match.rotation) { changes.push(`ローテーション ${match.rotation}→${v}`); match.rotation = v; }
        }
        // O-NEW115: タイプのゲート確認は書き込み前に済んでいる
        // (nextArenaType)。ここでは適用だけを行う。
        if (nextArenaType !== null && !deferredPending) {
          changes.push(`タイプ ${match.arenaType}→${nextArenaType}`);
          match.arenaType = nextArenaType;
        }
        // N-0706-NEW6: 部屋BGM (ロビー曲) の変更。曲リストはハードコードせず、
        // クライアントが既存のステージBGMから決める識別子を受け付ける。
        if (typeof payload?.bgm === "string") {
          const v = fighterSanitizeArenaBgm(payload.bgm);
          if (v !== fighterSanitizeArenaBgm(match.bgm)) { changes.push(`部屋BGM ${fighterSanitizeArenaBgm(match.bgm)}→${v}`); match.bgm = v; }
        }
        // N-0706-NEW7: ボイスチャットの可否の変更。OFF にしたら通話ルームを解散する。
        if (typeof payload?.voiceEnabled === "boolean") {
          if (payload.voiceEnabled !== !!match.voiceEnabled) {
            changes.push(`ボイスチャット ${match.voiceEnabled ? "ON" : "OFF"}→${payload.voiceEnabled ? "ON" : "OFF"}`);
            match.voiceEnabled = payload.voiceEnabled;
            if (!payload.voiceEnabled) fighterArenaVoiceClear(match.id);
          }
        }
        // O-NEW107: 味方攻撃の変更 (チーム戦の部屋だけ。次の試合から
        // 適用。待機中は fighterArenaRebuildState で作り直すため即反映)。
        // 同じリクエストで teamMode を ON にした場合も新しい teamMode で判定する。
        if (typeof payload?.teamAttack === "boolean" && match.teamMode) {
          if (payload.teamAttack !== !!match.teamAttack) {
            changes.push(`味方攻撃 ${match.teamAttack ? "ON" : "OFF"}→${payload.teamAttack ? "ON" : "OFF"}`);
            match.teamAttack = payload.teamAttack;
          }
        }
        // チーム戦を OFF にしたら味方攻撃も OFF に戻す (無言書き換えを
        // changes に載せる)。
        if (!match.teamMode && match.teamAttack) {
          changes.push("味方攻撃 ON→OFF");
          match.teamAttack = false;
        }
        // S-2911-NEW219 段階B: 体力制・FSメーター・ふっとび率・ハザードの
        // 変更 (検証は fighter:create のコード対戦経路と同じ許可値・丸め。
        // 待機中は fighterArenaRebuildState が match の値で作り直すため
        // 即反映され、試合中は次の試合から適用される)。
        if (typeof payload?.staminaHp === "number") {
          const v = [100, 150, 200, 250, 300].includes(Math.floor(payload.staminaHp)) ? Math.floor(payload.staminaHp) : 0;
          if (v !== (match.staminaHp ?? 0)) { changes.push(`体力制 ${v === 0 ? "%制" : v + "HP"}`); match.staminaHp = v; }
        }
        if (typeof payload?.fsMeterOn === "boolean") {
          if (payload.fsMeterOn !== !!match.fsMeterOn) { changes.push(`FSメーター ${payload.fsMeterOn ? "ON" : "OFF"}`); match.fsMeterOn = payload.fsMeterOn; }
        }
        if (typeof payload?.launchRate === "number" && Number.isFinite(payload.launchRate)) {
          const v = Math.round(Math.max(0.5, Math.min(2.0, payload.launchRate)) * 10) / 10;
          if (v !== (match.launchRate ?? 1)) { changes.push(`ふっとび率 ${v.toFixed(1)}倍`); match.launchRate = v; }
        }
        if (typeof payload?.hazardsOn === "boolean") {
          if (payload.hazardsOn !== (match.hazardsOn !== false)) { changes.push(`ハザード ${payload.hazardsOn ? "ON" : "OFF"}`); match.hazardsOn = payload.hazardsOn; }
        }
        if (changes.length === 0 && !deferredRules) return reply({ ok: true, changed: false, deferred: false, ...fighterArenaInfoPayload(match) });
        // 待機中は試合状態も作り直す (ストック・制限時間の変更を反映)。
        if (match.status === "waiting") fighterArenaRebuildState(match);
        // O-NEW171: 保留のみの変更もログ・配信する (従来は無言で次試合に
        // 変わっていた。本家はルール変更をアリーナログ＋バナー表示)。
        const textParts = [];
        if (changes.length > 0) textParts.push(`ルール変更: ${changes.join("、")}`);
        if (deferredRules) textParts.push(`ルール変更（次の試合から）: ${deferredChanges.join("、")}`);
        const text = textParts.join(" / ");
        fighterArenaLogPush(match, "rules", text, socket.data.displayName || "ホスト");
        match.lastActive = Date.now();
        fighterEmitToArenaMembers(match, "fighter:arena-rules-changed", { matchId: match.id, rules: { stocks: match.stocks, timeLimit: match.timeLimit, timeBattle: !!match.timeBattle, stageMode: fighterSanitizeStageMode(match.stageMode), maxPlayers: match.players.length, maxSpectators: match.maxSpectators, rotation: match.rotation, arenaType: match.arenaType, teamMode: !!match.teamMode, teamAttack: !!match.teamAttack, bgm: fighterSanitizeArenaBgm(match.bgm), voiceEnabled: !!match.voiceEnabled, firstTo: match.firstTo ?? 0, handicaps: match.handicaps ?? [], underdogBoost: !!match.underdogBoost, staminaHp: match.staminaHp ?? match.state?.staminaHp ?? 0, fsMeterOn: !!match.fsMeterOn, launchRate: match.launchRate ?? match.state?.launchRate ?? 1, hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true }, pendingRules: fighterPendingArenaRulesPayload(match), deferred: deferredRules, byName: socket.data.displayName || "ホスト", text });
        fighterEmitArenaUpdate(match);
        fighterEmitLobby(match);
        return reply({ ok: true, changed: true, deferred: deferredRules, ...fighterArenaInfoPayload(match) });
      } catch (e) {
        process.stderr.write("[error] fighter:arena-rules failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // N-2306-NEW3: アリーナの定型文メッセージ (参加者・観戦者・待機列の
    // 誰でも送れる。1分10回まで)。
    socket.on("fighter:arena-message", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        if (gameRateLimited("fighter:arena-message:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = (typeof payload?.matchId === "string" ? payload.matchId : "").trim().toUpperCase();
        const match = fighterMatches.get(code);
        if (!match) return reply({ ok: false, error: "not-found" });
        if (!match.arena) return reply({ ok: false, error: "not-arena" });
        const isPlayer = match.players.some((p) => p && p.userId === userId);
        const isSpec = fighterSpectatorList(match).some((s) => s.userId === userId);
        const isQueued = Array.isArray(match.waitingQueue) && match.waitingQueue.some((q) => q.userId === userId);
        // O-NEW224: 試合中入室待ち (pendingSpectators) はまだ観客席に
        // 入っていないため送信対象から外す。
        if (!isPlayer && !isSpec && !isQueued) return reply({ ok: false, error: "not-in-arena" });
        const preset = FIGHTER_ARENA_CANNED_MESSAGES.find((m) => m.id === payload?.presetId);
        if (!preset) return reply({ ok: false, error: "invalid-message" });
        const name = socket.data.displayName || "参加者";
        // O-NEW224: 定型文ではアイドル掃除の lastActive を進めない
        // (5分に1回の定型文で放置部屋を無期限延命できない)。アリーナ
        // ログにも積まない (ルール変更等の証跡を定型文で押し流さない)。
        // 配信自体は従来通り全員へ届く。
        fighterEmitToArenaMembers(match, "fighter:arena-message", { matchId: match.id, userId, name, presetId: preset.id, text: preset.text, at: Date.now() });
        fighterEmitArenaUpdate(match);
        return reply({ ok: true });
      } catch (e) {
        process.stderr.write("[error] fighter:arena-message failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // O-NEW133: 試合前/試合後のアピール定型文 (O-NEW81/100 と一体)。
    // 対戦者のみ送信可 (観戦者は不可・観戦者へも流さない暫定)。
    // 窓: start はカウントダウン中〜開始直後 (fightTime 2秒まで)、
    // end は結果画面中 (status over かつリマッチ期限内)。
    // 制限: 1分10回 + 同一試合内は各 phase 1回まで (本家の連投制限は
    // 未確認のため荒らし防止の最小限)。
    // 共有範囲: 送信者の保存設定 (GameProgress game="fighter" の
    // tauntMessages.scope) が friends ならフレンドの受信者にだけ届ける。
    // ペイロードの scope は狭める方向のみ尊重する ("friends" 申告は
    // 保存値が all でも friends 扱い、"all" 申告でも保存値 friends を
    // 広げない)。保存値が読めない場合は狭い側 (friends) に倒す。
    // 送信者本人には常にエコーする。
    socket.on("fighter:taunt-message", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      // O-NEW200: 同一phase 1回制限の同期予約。await 前に立て、失敗・
      // ウィンドウ外で戻す (同時送信の両方が未送信チェックを通らない)。
      let tauntReservedMap = null;
      let tauntReservedKey = null;
      const releaseTauntReservation = () => {
        // 予約した時点のマップだけから消す (試合が入れ替わって tauntSent が
        // 作り直されていたら、新しい試合側の記録は触らない)。
        if (tauntReservedMap && tauntReservedKey) delete tauntReservedMap[tauntReservedKey];
        tauntReservedMap = null;
        tauntReservedKey = null;
      };
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        if (gameRateLimited("fighter:taunt-message:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = (typeof payload?.matchId === "string" ? payload.matchId : "").trim().toUpperCase();
        const match = fighterMatches.get(code);
        if (!match) return reply({ ok: false, error: "not-found" });
        const phase = payload?.phase === "start" || payload?.phase === "end" ? payload.phase : null;
        if (!phase) return reply({ ok: false, error: "invalid-phase" });
        const slot = match.players.findIndex((pl) => pl && pl.userId === userId);
        // O-NEW191: end は終了時点の対戦者集合で判定する。ローテーションで
        // 待機列へ回った leaver も送れ、試合していない新規リング参加者は送れない。
        const endParticipants = phase === "end" && match.endInfo && Array.isArray(match.endInfo.tauntUserIds)
          ? match.endInfo.tauntUserIds : null;
        if (endParticipants ? !endParticipants.includes(userId) : slot < 0) {
          return reply({ ok: false, error: "not-in-match" });
        }
        const catalog = phase === "start" ? FIGHTER_TAUNT_MESSAGES_START : FIGHTER_TAUNT_MESSAGES_END;
        const preset = catalog.find((m) => m.id === payload?.presetId);
        if (!preset) return reply({ ok: false, error: "invalid-message" });
        // O-NEW200: 送信可能ウィンドウ判定は関数化し、await 後にも再判定する。
        const tauntEndInfo = phase === "end" ? match.endInfo : null;
        const tauntInWindow = () => {
          if (phase === "start") {
            return (match.status === "fighting" || match.status === "paused")
              && !!(match.state && !match.state.over)
              && ((match.state.countdown || 0) > 0 || (match.state.fightTime || 0) <= 2);
          }
          // end は同じ試合の結果画面の間だけ (await 中に次の試合が始まって
          // endInfo が入れ替わったら不可)。
          return match.status === "over" && !!match.endInfo && match.endInfo === tauntEndInfo
            && typeof match.endInfo.rematchExpiresAt === "number"
            && Date.now() <= match.endInfo.rematchExpiresAt;
        };
        if (!tauntInWindow()) return reply({ ok: false, error: "invalid-timing" });
        if (!match.tauntSent || typeof match.tauntSent !== "object") match.tauntSent = {};
        const sentKey = userId + ":" + phase;
        if (match.tauntSent[sentKey]) return reply({ ok: false, error: "already-sent" });
        // O-NEW200: await (共有範囲・フレンド一覧取得) の前に同期的に予約する。
        const tauntSentMap = match.tauntSent;
        match.tauntSent[sentKey] = true;
        tauntReservedMap = tauntSentMap;
        tauntReservedKey = sentKey;
        // O-NEW200: 元のスロット番号を保持する (ローテーションで待機列へ
        // 回った終了時点の対戦者は現在の slot が -1 になるため、終了時点に
        // 刻んだ tauntSlots → endParticipants の並び順で補う)。
        const displaySlot = slot >= 0 ? slot + 1
          : (match.endInfo && match.endInfo.tauntSlots && Number.isInteger(match.endInfo.tauntSlots[userId])
            ? match.endInfo.tauntSlots[userId]
            : (endParticipants ? endParticipants.indexOf(userId) + 1 : 0));
        // 共有範囲の確定: 保存値 friends / 申告 friends のどちらかで
        // friends。保存値が読めなかった (DB 失敗) 場合は狭い側に倒す。
        // 保存行が無いのは未設定が通常のため既定 all のまま。
        let savedScope = null;
        let scopeReadFailed = false;
        try {
          const row = prisma && prisma.gameProgress
            ? await prisma.gameProgress.findUnique({ where: { userId_game: { userId, game: "fighter" } }, select: { data: true } })
            : null;
          const data = row && row.data && typeof row.data === "object" ? row.data : null;
          const tm = data && data.tauntMessages && typeof data.tauntMessages === "object" ? data.tauntMessages : data;
          if (tm && (tm.scope === "friends" || tm.scope === "all")) savedScope = tm.scope;
        } catch { scopeReadFailed = true; }
        const effectiveScope = savedScope === "friends" || payload?.scope === "friends" || scopeReadFailed
          ? "friends"
          : "all";
        let friendIds = null;
        if (effectiveScope === "friends") {
          friendIds = new Set(await fighterFriendUserIds(userId));
        }
        // O-NEW200: await 後に送信可能ウィンドウを再判定する。試合が
        // 入れ替わった (tauntSent が作り直された) 場合も不可。不可なら
        // 予約を戻して返す (送れなかった分は次に送れる)。
        if (match.tauntSent !== tauntSentMap || !tauntInWindow()) {
          releaseTauntReservation();
          return reply({ ok: false, error: "invalid-timing" });
        }
        // 予約を確定にする (以降の失敗で戻さない)。
        tauntReservedMap = null;
        tauntReservedKey = null;
        const name = socket.data.displayName || (slot >= 0 && match.players[slot] && match.players[slot].name) || "参加者";
        const out = { matchId: match.id, userId, name, slot: displaySlot, phase, presetId: preset.id, text: preset.text, at: Date.now() };
        const delivered = new Set();
        // O-NEW191: 配信先は現在のプレイヤーに加え、end の対戦者で待機列・
        // 観戦・観戦待ちへ回った人にも届ける (新規リング参加者には届けない)。
        const recipients = [...match.players];
        if (endParticipants) {
          for (const list of [match.waitingQueue, match.spectators, match.pendingSpectators]) {
            if (!Array.isArray(list)) continue;
            for (const q of list) if (q && endParticipants.includes(q.userId)) recipients.push(q);
          }
        }
        for (const pl of recipients) {
          if (!pl || !pl.socketId || delivered.has(pl.socketId)) continue;
          if (endParticipants && pl.userId !== userId && !endParticipants.includes(pl.userId)) continue;
          if (pl.userId !== userId && friendIds && !friendIds.has(pl.userId)) continue;
          delivered.add(pl.socketId);
          try { io.to(pl.socketId).emit("fighter:taunt-message", out); } catch { /* noop */ }
        }
        if (!delivered.has(socket.id)) {
          try { io.to(socket.id).emit("fighter:taunt-message", out); } catch { /* noop */ }
        }
        return reply({ ok: true });
      } catch (e) {
        releaseTauntReservation(); // O-NEW200: 失敗時は予約を戻す
        process.stderr.write("[error] fighter:taunt-message failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // N-2306-NEW4: 観戦から対戦に参加する (待機列経由)。
    // 待機中 (waiting) で空きスロットがあればリングに直接入れる
    // (action "join-ring" を返し、画面側が fighter:join を呼ぶ)。
    // 試合中・試合直後は待機列に入る (NEW1 のローテーションでリングへ)。
    // 観戦は続けたまま待機列に入れる (観戦しながら順番を待てる)。
    socket.on("fighter:arena-join-queue", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        if (gameRateLimited("fighter:arena-join-queue:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = (typeof payload?.matchId === "string" ? payload.matchId : "").trim().toUpperCase();
        const match = fighterMatches.get(code);
        if (!match) return reply({ ok: false, error: "not-found" });
        if (!match.arena) return reply({ ok: false, error: "not-arena" });
        // O-NEW89: 試合中にキックされたプレイヤーの待機列への再入場も拒否する
        // (記録は match.kickedUserIds。レート制限の後・タイプ/公開範囲ゲートより前)。
        if (match.kickedUserIds instanceof Set && match.kickedUserIds.has(userId)) return reply({ ok: false, error: "kicked" });
        if (match.players.some((p) => p && p.userId === userId)) return reply({ ok: false, error: "in-match" });
        // O-NEW169: 他試合で対戦中なら待機列にも入れない (昇格で
        // 進行中の所属が上書きされるため)。
        const otherMatchQueue = fighterOtherPlayerMatch(socket, match);
        if (otherMatchQueue && (otherMatchQueue.status === "fighting" || otherMatchQueue.status === "paused")) {
          return reply({ ok: false, error: "in-match" });
        }
        if (!Array.isArray(match.waitingQueue)) match.waitingQueue = [];
        if (match.waitingQueue.some((q) => q.userId === userId)) {
          // O-NEW169/172: 再送 (再接続含む) でも他所属を解除し、
          // 待機列エントリの socketId を差し替えて順番を継続する。
          fighterClearOtherAffiliations(socket, match, { keepQueueInKeep: true, keepPendingInKeep: true });
          fighterArenaRebindQueue(match, socket);
          // O-NEW109: 再送時に操作設定を更新する (設定変更後の再送用)。
          // O-NEW71: 待機列でのキャラ変更も再送で受ける (順番は維持。本家は
          // 待機エリアで優先キャラを変更できる。リング残留中の変更は未対応)。
          {
            const qe = match.waitingQueue.find((q) => q.userId === userId);
            if (qe && payload) {
              if (typeof payload.tapJump === "boolean" || typeof payload.stickSensitivity === "number" || typeof payload.abSmash === "boolean") qe.ctl = fighterSanitizeCtl(payload);
              if (typeof payload.charId === "string" && Object.hasOwn(FIGHTER_CHARACTERS, payload.charId)) qe.charId = payload.charId;
              if (typeof payload.stageId === "string" && fighterGetStage(payload.stageId).id === payload.stageId) qe.stageId = payload.stageId;
              if (typeof payload.color === "number") qe.color = fighterColorOf(payload);
              match.lastActive = Date.now();
              fighterEmitArenaUpdate(match);
            }
          }
          return reply({ ok: true, action: "already-queued", position: match.waitingQueue.findIndex((q) => q.userId === userId) + 1 });
        }
        // O-NEW114/O-NEW110: 部外者も待機列に入れるが、パスワード付き
        // アリーナでは照合が要る (従来は待機列だけ素通りだった)。
        // 観戦中から入る場合はクライアントが観戦時のパスワードを送る。
        if (match.arenaPasswordHash) {
          const pwCheck = fighterArenaCheckPassword(match, userId, payload?.password ?? payload?.arenaPassword);
          if (pwCheck !== "ok") return reply({ ok: false, error: pwCheck });
        }
        // N-2306-NEW5: アリーナのタイプによる入場チェック (待機列も対象)。
        const typeErr = await fighterArenaCheckTypeGate(match, userId);
        if (typeErr) return reply({ ok: false, error: typeErr });
        // N-2811-NEW7: アリーナの公開範囲による入場チェック (待機列も対象。
        // friends のアリーナは作成者のフレンド以外を弾く)。
        const visErr = await fighterArenaCheckVisibilityGate(match, userId);
        if (visErr) return reply({ ok: false, error: visErr });
        // N-2515-NEW-A: 切断・放置/自滅ペナルティのゲート (クイックプレイと
        // 同じ fighterCheckPlayGate。停止中は待機列に入れない)。
        const gate = await fighterCheckPlayGate(userId);
        if (gate.blocked) return reply(fighterSuspendedReply(gate));
        // O-NEW114: ブロック関係のある相手のアリーナには待機列でも入れない。
        {
          const hostId = match.hostUserId || (match.players[0] ? match.players[0].userId : null);
          if (hostId && hostId !== userId && (await fighterIsBlocked(userId, hostId))) return reply({ ok: false, error: "blocked" });
        }
        // O-NEW105: アリーナ総人数の上限 (メンバーでない人だけ弾く。
        // 観戦中の人の待機列入りは総人数を増やさない)。join-ring の
        // shortcut より前に置く (満員時にリングへ入れてはいけない)。
        if (!fighterArenaIsMember(match, socket) && fighterArenaIsFull(match)) return reply({ ok: false, error: "arena-full" });
        // 待機中で空きスロットがあれば、待機列に入れずリングへ直接案内する。
        if (match.status === "waiting" && match.players.some((p) => !p)) {
          return reply({ ok: true, action: "join-ring" });
        }
        if (match.waitingQueue.length >= FIGHTER_ARENA_QUEUE_MAX) return reply({ ok: false, error: "queue-full" });
        // O-NEW169: await 中に他試合が開始していたら待機列に入れない。
        // 確定時に他所属を全て解除する (同一アリーナの観戦は維持)。
        const otherMatchQueueCommit = fighterOtherPlayerMatch(socket, match);
        if (otherMatchQueueCommit && (otherMatchQueueCommit.status === "fighting" || otherMatchQueueCommit.status === "paused")) {
          return reply({ ok: false, error: "in-match" });
        }
        // O-NEW218: 確定直前に重複を再確認する。2タブ同時参加では
        // 両方とも冒頭の重複チェックを通過し、await の間に片方が
        // 登録を終えるため、ここで見直さないと2件入る。
        if (match.kickedUserIds instanceof Set && match.kickedUserIds.has(userId)) return reply({ ok: false, error: "kicked" });
        if (match.players.some((p) => p && p.userId === userId)) return reply({ ok: false, error: "in-match" });
        if (match.waitingQueue.some((q) => q.userId === userId)) {
          fighterClearOtherAffiliations(socket, match, { keepQueueInKeep: true, keepPendingInKeep: true });
          fighterArenaRebindQueue(match, socket);
          return reply({ ok: true, action: "already-queued", position: match.waitingQueue.findIndex((q) => q.userId === userId) + 1 });
        }
        fighterClearOtherAffiliations(socket, match, { keepQueueInKeep: true, keepPendingInKeep: true });
        const charId = typeof payload?.charId === "string" && Object.hasOwn(FIGHTER_CHARACTERS, payload.charId) ? payload.charId : "mario";
        const name = socket.data.displayName || "参加者";
        // O-NEW119: ステージ希望 (choice のときの自分の希望) とカラーを
        // 待機列エントリに保持し、昇格時に引き継ぐ。
        const stageId = typeof payload?.stageId === "string" && fighterGetStage(payload.stageId).id === payload.stageId ? payload.stageId : null;
        // O-NEW109: 待機列エントリにも自分の操作設定を保持する。
        match.waitingQueue.push({ userId, socketId: socket.id, name, charId, stageId, color: fighterColorOf(payload), joinedAt: Date.now(), ctl: fighterSanitizeCtl(payload) });
        match.lastActive = Date.now();
        fighterArenaLogPush(match, "join", `${name} が待機列に入りました`, name);
        fighterEmitArenaUpdate(match);
        return reply({ ok: true, action: "queued", position: match.waitingQueue.length });
      } catch (e) {
        process.stderr.write("[error] fighter:arena-join-queue failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // N-2306-NEW4: 待機列から抜ける。
    socket.on("fighter:arena-leave-queue", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // 2026-12-14 連続スイープ 0941 #12: RLなし＋正規化前長さ検査なし。
        if (gameRateLimited("fighter:arena-leave-queue:" + socket.data.userId, 30, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const userId = socket.data.userId;
        const code = normalizeMatchCodeId(payload?.matchId) || "";
        const match = fighterMatches.get(code);
        if (!match) return reply({ ok: false, error: "not-found" });
        if (!Array.isArray(match.waitingQueue)) return reply({ ok: false, error: "not-in-queue" });
        const idx = match.waitingQueue.findIndex((q) => q.userId === userId);
        if (idx < 0) return reply({ ok: false, error: "not-in-queue" });
        match.waitingQueue.splice(idx, 1);
        match.lastActive = Date.now();
        fighterEmitArenaUpdate(match);
        // O-NEW175: 待機列離脱でメンバーでなくなったらボイスも外す
        // (観戦中なら fighterArenaVoiceRemoveSocket が残す)。
        fighterArenaVoiceRemoveSocket(match, socket.id, false);
        return reply({ ok: true });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    // N-0706-NEW7: アリーナ内ボイスチャット (シグナリングの中継のみ。音声自体は
    // クライアント同士の WebRTC。サーバーは通話基盤を持たない)。
    // 通話ルームは `fighter-voice:<arenaId>`。参加はアリーナの参加者
    // (対戦者・観戦者・待機列・観戦待ち) のみで、voiceEnabled が OFF の
    // アリーナでは参加できない。アリーナに参加していないソケットからの
    // 要求は拒否する。
    // 入力処理 #13: arena 音声 ID の正規化。長さ検査を正規化 (trim/
    // toUpperCase) より先に行う normalizeMatchCodeId を使う (従来は
    // 最大約5MBの文字列をコピーしてから照合していた)。無効コード
    // (長すぎる・存在しない) の経路には緩いレート制限 (30回/分) を
    // 掛け、signal/state の無制限な照合連打を止める。正規の
    // シグナリング・ミュート送信は数えない。
    const fighterArenaVoiceCode = (payload) => {
      const raw = typeof payload?.arenaId === "string" ? payload.arenaId
        : (typeof payload?.matchId === "string" ? payload.matchId
        : (typeof payload?.code === "string" ? payload.code
        : (typeof payload === "string" ? payload : "")));
      return normalizeMatchCodeId(raw);
    };
    const fighterArenaVoiceInvalidCode = (socket, reply) => {
      if (invalidAttemptLimitExceeded(socket, "fighter:arena-voice")) return reply({ ok: false, error: "rate-limited" });
      recordInvalidAttempt(socket, "fighter:arena-voice");
      return reply({ ok: false, error: "not-found" });
    };
    socket.on("fighter:arena-voice-join", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // 2026-12-08 連続スイープ 0141 #10: 出入りの連打でルーム全員への
        // ピア一覧配信が洪水になるのを防ぐ (10回/分)。
        if (gameRateLimited("fighter:arena-voice-join:" + socket.data.userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = fighterArenaVoiceCode(payload);
        const match = code ? fighterMatches.get(code) : null;
        if (!match) return reply({ ok: false, error: "not-found" });
        if (!match.arena) return reply({ ok: false, error: "not-arena" });
        if (!fighterArenaIsMember(match, socket)) return reply({ ok: false, error: "not-in-arena" });
        if (!match.voiceEnabled) return reply({ ok: false, error: "voice-disabled" });
        // 2026-12-16 連続スイープ 2141 通話 #6: ブロック相手・他通話中・
        // 同一ユーザー複数タブを確認する。従来はブロック相手と P2P が
        // 張られ、サーバー/グループ/DM通話とマイクが二重に生き、再 join
        // で muted:false に上書きされた。
        const arenaVoiceUserId = socket.data.userId;
        if (isUserInVoiceRoom(arenaVoiceUserId)) return reply({ ok: false, error: "in-other-call" });
        for (const callRoom of callRooms.values()) {
          for (const uid of callRoom.values()) {
            if (uid === arenaVoiceUserId) return reply({ ok: false, error: "in-other-call" });
          }
        }
        for (const [otherArenaId, otherRoom] of fighterArenaVoiceRooms.entries()) {
          if (otherArenaId === match.id) continue;
          for (const [otherSid, otherPeer] of otherRoom.entries()) {
            if (otherPeer.userId === arenaVoiceUserId && io.sockets.sockets.get(otherSid)?.connected) {
              return reply({ ok: false, error: "in-other-call" });
            }
          }
        }
        // O-NEW194: ブロック確認の await 中にキック・voiceEnabled OFF・所属喪失が
        // 起きても参加できてしまわないよう、await の前後で再確認する。
        // await 中に新しいピアが入っていたら、その分もブロック確認し直す。
        const voiceJoinStillValid = () => fighterMatches.get(match.id) === match
          && match.arena && !!match.voiceEnabled
          && !(match.kickedUserIds instanceof Set && match.kickedUserIds.has(arenaVoiceUserId))
          && fighterArenaIsMember(match, socket)
          && !isUserInVoiceRoom(arenaVoiceUserId);
        let room = fighterArenaVoiceRoom(match.id);
        for (let attempt = 0; attempt < 3; attempt++) {
          const otherUserIds = [...new Set(
            Array.from(room.values()).map((peer) => peer.userId).filter((uid) => uid && uid !== arenaVoiceUserId),
          )];
          if (otherUserIds.length === 0) break;
          const blockedIds = await blockedUserIdsFor(arenaVoiceUserId);
          // DBエラー時 (null) は fail-closed。理由は汎用 denied にする。
          if (!blockedIds || otherUserIds.some((uid) => blockedIds.has(uid))) {
            return reply({ ok: false, error: "denied" });
          }
          if (!voiceJoinStillValid()) return reply({ ok: false, error: "not-in-arena" });
          room = fighterArenaVoiceRoom(match.id);
          const nowOtherIds = [...new Set(
            Array.from(room.values()).map((peer) => peer.userId).filter((uid) => uid && uid !== arenaVoiceUserId),
          )];
          if (nowOtherIds.every((uid) => otherUserIds.includes(uid))) break;
          if (attempt === 2) return reply({ ok: false, error: "denied" });
        }
        if (!voiceJoinStillValid()) return reply({ ok: false, error: "not-in-arena" });
        room = fighterArenaVoiceRoom(match.id);
        // 同一ユーザーの旧タブは置き換え、muted は引き継ぐ (再 join でも)。
        let inheritedMuted = false;
        for (const [sid, peer] of Array.from(room.entries())) {
          if (peer.userId !== arenaVoiceUserId) continue;
          if (peer.muted) inheritedMuted = true;
          if (sid !== socket.id) {
            if (peer._arenaVoiceStateTimer) { clearTimeout(peer._arenaVoiceStateTimer); peer._arenaVoiceStateTimer = null; }
            room.delete(sid);
            const oldSocket = io.sockets.sockets.get(sid);
            if (oldSocket) { try { oldSocket.leave("fighter-voice:" + match.id); } catch { /* noop */ } }
          }
        }
        room.set(socket.id, { socketId: socket.id, userId: arenaVoiceUserId, name: socket.data.displayName || "参加者", muted: inheritedMuted });
        try { socket.join("fighter-voice:" + match.id); } catch { /* noop */ }
        fighterEmitArenaVoicePeers(match);
        return reply({ ok: true, arenaId: match.id, peers: fighterArenaVoicePeersList(match.id) });
      } catch { return reply({ ok: false, error: "failed" }); }
    });
    socket.on("fighter:arena-voice-leave", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // 2026-12-08 連続スイープ 0141 #10: join と同じく 10回/分で制限する。
        if (gameRateLimited("fighter:arena-voice-leave:" + socket.data.userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = fighterArenaVoiceCode(payload);
        const match = code ? fighterMatches.get(code) : null;
        if (!match) return reply({ ok: false, error: "not-found" });
        const room = fighterArenaVoiceRooms.get(match.id);
        if (room && room.has(socket.id)) {
          room.delete(socket.id);
          if (room.size === 0) fighterArenaVoiceRooms.delete(match.id);
        }
        try { socket.leave("fighter-voice:" + match.id); } catch { /* noop */ }
        if (room && room.size > 0) fighterEmitArenaVoicePeers(match);
        return reply({ ok: true, arenaId: match.id, peers: fighterArenaVoicePeersList(match.id) });
      } catch { return reply({ ok: false, error: "failed" }); }
    });
    // N-0706-NEW7: 音声シグナリングの中継。送信者・宛先とも同じアリーナの
    // 通話ルームにいること。シグナルの形状・サイズ・レートは既存の
    // voice:signal と同じ検査 (isSignalRelayAllowed)。
    socket.on("fighter:arena-voice-signal", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const code = fighterArenaVoiceCode(payload);
        const match = code ? fighterMatches.get(code) : null;
        if (!match) return fighterArenaVoiceInvalidCode(socket, reply);
        const room = fighterArenaVoiceRooms.get(match.id);
        const to = typeof payload?.to === "string" ? payload.to : "";
        if (!room || !room.has(socket.id) || !to || !room.has(to)) return reply({ ok: false, error: "not-in-voice" });
        if (!payload || !payload.data) return reply({ ok: false, error: "failed" });
        if (!isSignalRelayAllowed(payload.data, "voice", socket.id, to)) return reply({ ok: false, error: "invalid-signal" });
        // 2141 通話 #6: 参加後にブロックされた場合も中継を止める
        // (宛先ごとに5秒キャッシュ。voice:signal と同型)。
        {
          const senderPeer = room.get(socket.id);
          const targetPeer = room.get(to);
          if (senderPeer && targetPeer && senderPeer.userId !== targetPeer.userId) {
            const now = Date.now();
            let cache = socket.data._fighterVoiceBlockCache?.get(to);
            if (!cache || cache.targetUserId !== targetPeer.userId || now - cache.at > 5000) {
              const blocked = await isBlockedPair(senderPeer.userId, targetPeer.userId);
              cache = { targetUserId: targetPeer.userId, blocked, at: now };
              if (!socket.data._fighterVoiceBlockCache) socket.data._fighterVoiceBlockCache = new Map();
              if (socket.data._fighterVoiceBlockCache.size > 64) socket.data._fighterVoiceBlockCache.clear();
              socket.data._fighterVoiceBlockCache.set(to, cache);
              const roomNow = fighterArenaVoiceRooms.get(match.id);
              if (!roomNow?.has(socket.id) || !roomNow.has(to)) return reply({ ok: false, error: "not-in-voice" });
            }
            if (cache.blocked) return reply({ ok: false, error: "denied" });
          }
        }
        io.to(to).emit("fighter:arena-voice-signal", { arenaId: match.id, from: socket.id, fromUserId: socket.data.userId, data: payload.data });
        return reply({ ok: true });
      } catch { return reply({ ok: false, error: "failed" }); }
    });
    // N-0706-NEW7: ミュート状態の変更。通話ルームの参加者の muted を更新し、
    // ルーム全員へ `fighter:arena-voice-state` を配信する。
    socket.on("fighter:arena-voice-state", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const code = fighterArenaVoiceCode(payload);
        const match = code ? fighterMatches.get(code) : null;
        if (!match) return fighterArenaVoiceInvalidCode(socket, reply);
        const room = fighterArenaVoiceRooms.get(match.id);
        if (!room || !room.has(socket.id)) return reply({ ok: false, error: "not-in-voice" });
        if (typeof payload?.muted !== "boolean") return reply({ ok: false, error: "failed" });
        const peer = room.get(socket.id);
        peer.muted = payload.muted;
        // 2026-12-08 連続スイープ 0141 #10: voice:toggle-deafen と同じ
        // 200ms 窓で間引く。弾いた分は 200ms 後に最新の状態を1回だけ送る
        // (trailing)。通話ルームを抜けた後の誤送信は在籍チェックで防ぐ。
        const now = Date.now();
        if (now - (peer._lastArenaVoiceStateAt || 0) < 200) {
          // 2026-12-14 連続スイープ 0941 #18: trailing タイマーは使い回す。
          // 従来は窓内の送信ごとに clearTimeout＋setTimeout を作り直し、
          // 連打でタイマー生成/破棄をパケットレートで繰り返せた。最新値は
          // peer.muted に書き戻し済みのため、既存タイマーが発火時に読む。
          if (!peer._arenaVoiceStateTimer) {
            peer._arenaVoiceStateTimer = setTimeout(() => {
              peer._arenaVoiceStateTimer = null;
              peer._lastArenaVoiceStateAt = Date.now();
              const r = fighterArenaVoiceRooms.get(match.id);
              if (!r || !r.has(socket.id)) return;
              try { io.to("fighter-voice:" + match.id).emit("fighter:arena-voice-state", { arenaId: match.id, socketId: socket.id, userId: socket.data.userId, name: peer.name, muted: peer.muted }); } catch { /* noop */ }
            }, 200 - (now - (peer._lastArenaVoiceStateAt || 0)));
            if (peer._arenaVoiceStateTimer.unref) peer._arenaVoiceStateTimer.unref();
          }
          return reply({ ok: true, arenaId: match.id, muted: peer.muted });
        }
        if (peer._arenaVoiceStateTimer) { clearTimeout(peer._arenaVoiceStateTimer); peer._arenaVoiceStateTimer = null; }
        peer._lastArenaVoiceStateAt = now;
        try { io.to("fighter-voice:" + match.id).emit("fighter:arena-voice-state", { arenaId: match.id, socketId: socket.id, userId: socket.data.userId, name: peer.name, muted: peer.muted }); } catch { /* noop */ }
        return reply({ ok: true, arenaId: match.id, muted: peer.muted });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    // N-ARENA: 計測値のデバッグ取得 (その試合のプレイヤーまたは観戦者のみ)。
    socket.on("fighter:debug-stats", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // 2026-12-12 連続スイープ 0941 #4: 兄弟 fighter:arena-info と同じ
        // 10回/分のレート制限を付ける。
        if (gameRateLimited("fighter:debug-stats:" + socket.data.userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = (typeof payload?.matchId === "string" ? payload.matchId : "").trim().toUpperCase();
        const match = fighterMatches.get(code);
        if (!match) return reply({ ok: false, error: "not-found" });
        const isPlayer = match.players.some((p) => p && p.userId === socket.data.userId);
        const isSpec = fighterSpectatorList(match).some((s) => s.userId === socket.data.userId);
        if (!isPlayer && !isSpec) return reply({ ok: false, error: "forbidden" });
        return reply({
          ok: true,
          tickTimeMs: Math.round((match.tickTimeMs || 0) * 1000) / 1000,
          specEmitMs: Math.round((match.specEmitMs || 0) * 1000) / 1000,
          specEmits: match.specEmits || 0, tickCount: match.tickCount || 0,
          simTick: match.simTick || 0, spectatorCount: fighterSpectatorList(match).length,
          // N-HEAVY (2026-11-23): ドロップ・入力破棄の内訳 (診断用)。
          dropCount: match.dropCount || [],
          dropWhy: match.dropWhy || { empty: [], future: [] },
          futureGaps: match.futureGaps || [],
          inputDiscard: match.inputDiscard || { future: [], old: [], seq: [] },
        });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    // P0-3: リマッチ (本家と同じ部屋・同じキャラ・同じステージで再戦)。
    // クライアント (fighterNet.ts) の契約: requestRematch は { matchId } を ack 付きで送り、
    // respondRematch は { matchId, accept } を送る。承諾で同部屋を再構築し fighter:start を
    // 両者に送る。拒否は fighter:rematch-declined を申し込み側へ送る。
    socket.on("fighter:rematch", async (payload, acknowledge) => {
      let reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // O-NEW227: 同じ操作IDの再送は前回の結果を返し、申込を二重化しない。
        const opDedupe = fighterOpDedupeBegin(socket.data.userId, "fighter:rematch", payload);
        if (opDedupe && opDedupe.cachedPromise) return reply(await opDedupe.cachedPromise);
        if (opDedupe) { const rawReply = reply; reply = (res) => { opDedupe.finish(res); return rawReply(res); }; }
        // ONL-NEW-17: リマッチ申し込みの連打をレート制限する。
        if (gameRateLimited("fighter:rematch:" + socket.data.userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        // R-P1-8: リマッチも利用停止ゲートの対象 (切断・放置/自滅で停止中の
        // プレイヤーがリマッチで再戦できないようにする)。
        const gate = await fighterCheckPlayGate(socket.data.userId);
        if (gate.blocked) return reply(fighterSuspendedReply(gate));
        // N-ARENA: 観戦者のリマッチ申し込みは却下する。
        if (socket.data && socket.data.fighterSpectateId) return reply({ ok: false, error: "not-in-match" });
        const match = fighterMatchOf(socket);
        if (!match) return reply({ ok: false, error: "not-in-match" });
        // O-NEW208: payload.matchId と現在の試合が一致しない操作は弾く
        // (古い結果画面の申込・承諾・辞退が移行後の試合に効かないように
        // する。3〜4人経路 fighterRematchFfa もこの照合を通る)。
        if (!payload || payload.matchId !== match.id) return reply({ ok: false, error: "match-mismatch" });
        const slot = match.players.findIndex((p) => p && p.userId === socket.data.userId);
        if (slot < 0) return reply({ ok: false, error: "not-in-match" });
        // O-NEW186: 現在の socket がそのスロットの socket でなければ
        // 申込・承諾・辞退できない (旧タブ/旧socketからの誤操作防止)。
        if (!match.players[slot] || match.players[slot].socketId !== socket.id) return reply({ ok: false, error: "not-in-match" });
        // O-NEW176: 終了処理 (endInfo 確定) 前はリマッチ受付不可。
        // 既に再戦開始済み (fighting + rematchAt 直近) の二重承諾だけは
        // 下の冪等分岐に任せる。
        if (match.status === "over" && (match._endPending || !match.endInfo)) return reply({ ok: false, error: "not-over" });
        // N-FFA-UI: 3〜4人乱闘のリマッチは専用経路 (fighterRematchFfa)。
        // 2人経路の other / loserSlot は 3〜4人では意味がないため分離する。
        if (match.players.length > 2) return fighterRematchFfa(socket, match, slot, payload, reply);
        const other = slot === 0 ? 1 : 0;
        const otherP = match.players[other];
        if (!otherP || !otherP.socketId) return reply({ ok: false, error: "opponent-gone" });
        // P1-4: エリート対戦、またはこの試合でエリートに入った・追い出された
        // 場合はリマッチ不可 (本家 v4.0.0〜)。fighterEndMatch が決めた
        // match.rematchAllowed が正本。フレンド対戦は undefined のため通る。
        if (match.rematchAllowed === false) return reply({ ok: false, error: "elite-no-rematch" });
        // NEW-2: リマッチ期限切れの申し込みは拒否する
        // (クライアントは期限表示で申し込みを止めるが、サーバー側でも弾く)。
        if (match.status === "over" && match.endInfo && match.endInfo.rematchExpiresAt && Date.now() > match.endInfo.rematchExpiresAt) return reply({ ok: false, error: "rematch-expired" });
        // 2026-11-19 両者同時申し込みは即承諾扱い。09:06スイープは「両者同時
        // 申し込みは即承諾扱い」と書いていたが実装が無く、両方が申し込み
        // (request) を送ると誰も承諾せず待機が詰まっていた (プローブで再現)。
        // 申し込みが来た時点で相手の申し込みが保存済みなら、自分の申し込みも
        // 保存してから承諾として扱う (下の承諾分岐が savedReq 両方を読むため)。
        // クライアント側の自動承諾 (FighterOnline) に頼らない。
        if (payload && payload.accept !== true && payload.accept !== false && match.status === "over") {
          const otherReq = (match.rematchRequests || [null, null])[other];
          if (otherReq) {
            if (!match.rematchRequests) match.rematchRequests = [null, null];
            match.rematchRequests[slot] = {
              stageId: !match.quickplay && typeof payload?.stageId === "string" && fighterGetStage(payload.stageId).id === payload.stageId ? payload.stageId : null,
              changeChar: !match.quickplay && payload?.changeChar === true,
              charId: !match.quickplay && typeof payload?.charId === "string" && Object.hasOwn(FIGHTER_CHARACTERS, payload.charId) ? payload.charId : null,
              color: fighterColorOf(payload),
            };
            payload = { ...payload, accept: true };
          }
        }
        const fromName = socket.data.displayName || "相手";
        if (payload && payload.accept === true) {
          // 両者承諾の競合 (両方がほぼ同時に accept): 再構築済みなら何もせず成功を返す。
          if (match.status === "fighting" && match.rematchAt && Date.now() - match.rematchAt < 10000) {
            return reply({ ok: true, rematched: true });
          }
          if (match.status !== "over") return reply({ ok: false, error: "not-over" });
          // O-NEW159: 相手の申し込みが無い accept で一方的に再戦を始めない
          // (両者同時申し込み経路は相手の申し込み保存済みのため通る)。
          if (!match.rematchRequests || !match.rematchRequests[other]) return reply({ ok: false, error: "no-rematch-request" });
          // O-NEW186: 開始前に相手の利用停止ゲートも確認する (本人分は
          // ハンドラ先頭で確認済み。停止中の相手を承諾で開始させない)。
          {
            const otherGate = await fighterCheckPlayGate(otherP.userId);
            if (otherGate.blocked) return reply({ ok: false, error: "opponent-suspended" });
            if (match.status !== "over" || match._endPending || !match.endInfo) return reply({ ok: false, error: "not-over" });
            if (!match.players[slot] || match.players[slot].socketId !== socket.id) return reply({ ok: false, error: "not-in-match" });
          }
          fighterApplyPendingArenaRules(match); // O-NEW165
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
            if (savedReq[s] && savedReq[s].changeChar && savedReq[s].charId && Object.hasOwn(FIGHTER_CHARACTERS, savedReq[s].charId)) return savedReq[s].charId;
            if (isChangeChar && s === slot && typeof payload?.charId === "string" && Object.hasOwn(FIGHTER_CHARACTERS, payload.charId)) return payload.charId;
            return match.state.fighters[s] ? match.state.fighters[s].charId : "mario";
          });
          if (pickedStage) match.stageId = pickedStage;
          // N-0706-NEW2: クイックプレイのリマッチは優先ルールでステージを選び直す
          // (敗者のカウンターピックは本家通りクイックプレイでは無し。コード対戦は
          // 従来通り指名があればそのステージ、なければ同じステージ)。
          // NEW-C (1506フォローアップ): アリーナのランダム系 (random / random-bf /
          // random-omega / random-bf-omega) もリマッチで選び直す (fighterBeginMatch
          // と同じ共通解決 fighterResolveArenaStage)。敗者のカウンターピックが
          // ある場合はそちらを優先する (従来の指名を潰さない)。choice (各自で
          // 選ぶ) は従来通り同じステージ。コード対戦は対象外 (同じステージ維持)。
          if (match.quickplay) {
            const rs = fighterPickQuickplayRematchStage(match);
            match.stageId = rs.stageId;
            match.stageForm = rs.stageForm;
          } else if (match.arena && !pickedStage && fighterIsArenaRandomStageMode(match)) {
            const rs = fighterResolveArenaStage(match);
            match.stageId = rs.stageId;
            match.stageForm = rs.stageForm;
          }
          // 承諾: 同じ部屋・同じステージ・同じキャラ (ストック数も同じ) で再戦する。
          // P1-3: 指名があればそのステージ、changeChar なら新しいキャラで作り直す。
          const p1Char = newChars[0];
          const p2Char = newChars[1];
          // R-P1-1: リマッチは「最初に選んだ」ストック数・制限時間・体力制で
          // 再戦する (前試合の残りストックではない)。初期ルールは試合作成時に
          // match.stocks / match.timeLimit / match.staminaHp に残してある。
          const stocks = typeof match.stocks === "number" ? match.stocks : (match.state.fighters[0] ? match.state.fighters[0].stocks : 3);
          const timeLimit = typeof match.timeLimit === "number" ? match.timeLimit : (match.state.timeLimit ?? 0);
          // S-2911-NEW154: タイム戦 (リマッチも最初のルールで再戦する)。
          const timeBattle = match.timeBattle ?? match.state?.timeBattle ?? false;
          const staminaHp = typeof match.staminaHp === "number" ? match.staminaHp : (match.state.staminaHp ?? 0);
          // S-CTL1: リマッチは作成者のタップジャンプ・感度で再戦する。
          const tapJump = typeof match.tapJump === "boolean" ? match.tapJump : (match.state.tapJump ?? true);
          const stickSensitivity = typeof match.stickSensitivity === "number" ? match.stickSensitivity : (match.state.stickSensitivity ?? 1);
          const abSmash = typeof match.abSmash === "boolean" ? match.abSmash : (match.state.abSmash ?? false);
          const p1 = match.players[0];
          const p2 = match.players[1];
          match.state = fighterCreateMatchState({
            stageId: match.stageId, stocks, timeLimit, timeBattle, staminaHp, tapJump, stickSensitivity, abSmash,
            fsMeterOn: !!match.fsMeterOn, itemsOn: !!match.itemsOn, teamMode: !!match.teamMode, teamAttack: !!match.teamAttack,
            launchRate: match.launchRate ?? match.state?.launchRate ?? 1, hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true,
            handicaps: match.handicaps, underdogBoost: !!match.underdogBoost,
            p1Name: p1 ? p1.name : "プレイヤー1", p2Name: p2 ? p2.name : "プレイヤー2",
            p1Char, p2Char, p1Ctl: p1?.ctl, p2Ctl: p2?.ctl,
          });
          // N-STAGEFORM: クイックプレイの形式を再戦にも引き継ぐ。
          fighterApplyStageForm(match.state, match.stageId, match.stageForm);
          match.status = "fighting";
          match.rematchAt = Date.now();
          match.endInfo = null; match.desyncFaultSlot = -1; // O-NEW176/185: 前試合の終了情報を残さない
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
          // V-2417-NEW1: 新しい試合のためポーズの状態を振り出しに戻す。
          if (match.pauseTimer) { clearTimeout(match.pauseTimer); match.pauseTimer = null; }
          match.pauseCount = [0, 0];
          match.pauseTick = -1;
          match.pauseUntilMs = 0;
          match.userPausedBy = null; match.disconnectPausedSlots = []; // O-NEW216
          match.inputQueue = [[], []];
          match.lastApplied = [{ ...FIGHTER_EMPTY_INPUT }, { ...FIGHTER_EMPTY_INPUT }];
          match.dropCount = [0, 0];
          match.dropAt = [[], []];
          match.hasTickedInput = [false, false];
          match.fightStartedAt = Date.now();
          match.disconnectStartedAt = [0, 0];
          // N-2306-NEW8: CPU 代打も新しい試合で振り出しに戻す。
          match.cpuSlots = [false, false];
          match.disconnectInfos = []; // O-NEW134
          match.tauntSent = {}; // O-NEW133
          // O-GRIEF: 新しい試合のため放置の履歴を振り出しに戻す。
          match.lastNonEmptyInputAt = [Date.now(), Date.now()];
          match.maxIdleMs = [0, 0];
          match.tickHistory = [];
          match.lastActive = Date.now();
          if (match.disconnectTimers[0]) { clearTimeout(match.disconnectTimers[0]); match.disconnectTimers[0] = null; }
          if (match.disconnectTimers[1]) { clearTimeout(match.disconnectTimers[1]); match.disconnectTimers[1] = null; }
          // N-2306-NEW8: CPU 交代タイマーも片付ける。
          if (match.cpuTakeoverTimers) { for (let s = 0; s < 2; s++) { if (match.cpuTakeoverTimers[s]) { clearTimeout(match.cpuTakeoverTimers[s]); match.cpuTakeoverTimers[s] = null; } } }
          if (p1 && p1.socketId) io.to(p1.socketId).emit("fighter:start", { matchId: match.id, stageId: match.stageId, stageForm: fighterSanitizeStageForm(match.stageForm), you: 1, opponentName: p2 ? p2.name : "プレイヤー2", opponentId: p2 ? p2.userId : null, quickplay: !!match.quickplay, elite: !!match.elite, qpMode: match.qpMode === "time" ? "time" : "stock", colors: match.colors ?? [0, 0], fsMeterOn: !!match.fsMeterOn, itemsOn: !!match.itemsOn, teamMode: !!match.teamMode, teamAttack: !!match.teamAttack, launchRate: match.launchRate ?? match.state?.launchRate ?? 1, hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true, teams: Array.isArray(match.teams) ? [...match.teams] : null, stageMode: fighterSanitizeStageMode(match.stageMode), pausing: match.pausing !== false });
          if (p2 && p2.socketId) io.to(p2.socketId).emit("fighter:start", { matchId: match.id, stageId: match.stageId, stageForm: fighterSanitizeStageForm(match.stageForm), you: 2, opponentName: p1 ? p1.name : "プレイヤー1", opponentId: p1 ? p1.userId : null, quickplay: !!match.quickplay, elite: !!match.elite, qpMode: match.qpMode === "time" ? "time" : "stock", colors: match.colors ?? [0, 0], fsMeterOn: !!match.fsMeterOn, itemsOn: !!match.itemsOn, teamMode: !!match.teamMode, teamAttack: !!match.teamAttack, launchRate: match.launchRate ?? match.state?.launchRate ?? 1, hazardsOn: match.hazardsOn ?? match.state?.hazardsOn ?? true, teams: Array.isArray(match.teams) ? [...match.teams] : null, stageMode: fighterSanitizeStageMode(match.stageMode), pausing: match.pausing !== false });
          // 2026-11-27: リマッチも VS画面を経るためカウントダウン同期のゲートを付ける
          // (fighterSetReadyGate: クイックプレイ 10秒・コード対戦 15秒)。
          fighterSetReadyGate(match);
          fighterStartLoop(match);
          fighterStartNetLoop(match);
          fighterBroadcast(match);
          // N-2306-NEW7: 次の試合が始まったら、待機していた観戦希望者を観戦者にする。
          fighterPromotePendingSpectators(match);
          return reply({ ok: true, rematched: true });
        }
        if (payload && payload.accept === false) {
          if (match.status !== "over") return reply({ ok: false, error: "not-over" });
          // O-NEW159: 申し込みが無いのに辞退通知だけ送ることはできない。
          if (!match.rematchRequests || !match.rematchRequests[other]) return reply({ ok: false, error: "no-rematch-request" });
          match.rematchRequests = [null, null];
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
        const reqCharId = !match.quickplay && typeof payload?.charId === "string" && Object.hasOwn(FIGHTER_CHARACTERS, payload.charId) ? payload.charId : null;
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

    // ---- マリオ協力プレイ (mario:*) ----
    // ホスト権威: P1 (ホスト) のブラウザがシミュレーションを回し、P2 は入力だけ送る。
    // サーバーは中継のみ (シミュレーションはしない)。部屋は最大2人。
    // fighter:* ハンドラと同じ認証・部屋管理パターン (isSocketTokenValid /
    // socket.data.userId / gameRateLimited / ack 付き reply)。
    socket.on("mario:create", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        if (gameRateLimited("mario:create:" + userId, 5, 60 * 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        // 既存の協力部屋に参加中なら先に抜ける。
        const prev = marioCoopRoomOf(socket);
        if (prev) marioCoopLeaveRoom(socket, prev, "leave");
        // ステージIDは "1-1" 形式 (末尾 -bonus あり) のみ受け付け、不正値は 1-1 に寄せる。
        const stageId = typeof payload?.stageId === "string" && /^(\d+-\d+(-bonus)?|coop-\d+)$/.test(payload.stageId)
          ? payload.stageId
          : "1-1";
        const roomId = marioCoopMakeCode();
        const name = socket.data.displayName || "プレイヤー1";
        const room = {
          roomId, code: roomId, hostId: userId, guestId: null, stageId,
          createdAt: Date.now(), lastActive: Date.now(),
          hostSocketId: socket.id, guestSocketId: null,
          hostName: name, guestName: null,
          disconnectTimers: { host: null, guest: null },
        };
        marioCoopRooms.set(roomId, room);
        socket.data.marioCoopRoomId = roomId;
        socket.join("mario:" + roomId);
        reply({ ok: true, roomId, code: roomId, url: "/games?marioCoop=" + roomId });
      } catch (e) {
        process.stderr.write("[error] mario:create failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("mario:join", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        // 2026-12-08 連続スイープ 0141 #7: fighter:join と同じ 10回/分の
        // 制限＋コード 128字上限。従来は無制限で、再参加のたびに相手へ
        // peer-joined を再送できた (5MB のコードも trim/toUpperCase していた)。
        if (gameRateLimited("mario:join:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = (typeof payload?.code === "string" ? payload.code : (typeof payload?.roomId === "string" ? payload.roomId : (typeof payload === "string" ? payload : ""))).trim().toUpperCase();
        if (code.length > 128) return reply({ ok: false, error: "not-found" });
        const room = marioCoopRooms.get(code);
        if (!room) return reply({ ok: false, error: "not-found" });
        const prev = marioCoopRoomOf(socket);
        if (prev && prev !== room) marioCoopLeaveRoom(socket, prev, "leave");
        const name = socket.data.displayName || "プレイヤー2";
        const existingSlot = room.hostId === userId ? 1 : room.guestId === userId ? 2 : 0;
        if (existingSlot > 0) {
          // 切断からの復帰 (同じユーザー)。30秒の猶予タイマーを解除する。
          const key = existingSlot === 1 ? "host" : "guest";
          if (room.disconnectTimers[key]) { clearTimeout(room.disconnectTimers[key]); room.disconnectTimers[key] = null; }
          if (existingSlot === 1) { room.hostSocketId = socket.id; room.hostName = name; }
          else { room.guestSocketId = socket.id; room.guestName = name; }
          socket.data.marioCoopRoomId = room.roomId;
          socket.join("mario:" + room.roomId);
          room.lastActive = Date.now();
          // 再参加したら相手へ mario:peer-joined を再送する。
          io.to("mario:" + room.roomId).emit("mario:peer-joined", { roomId: room.roomId, slot: existingSlot, name, stageId: room.stageId });
          return reply({ ok: true, roomId: room.roomId, slot: existingSlot, stageId: room.stageId, hostName: room.hostName, guestName: room.guestName });
        }
        if (room.guestId) return reply({ ok: false, error: "full" });
        // 作成者が待機中に切断していたら、幽霊部屋を作らない (fighter:join と同じ)。
        if (!room.hostSocketId) return reply({ ok: false, error: "creator-gone" });
        room.guestId = userId;
        room.guestSocketId = socket.id;
        room.guestName = name;
        socket.data.marioCoopRoomId = room.roomId;
        socket.join("mario:" + room.roomId);
        room.lastActive = Date.now();
        io.to("mario:" + room.roomId).emit("mario:peer-joined", { roomId: room.roomId, slot: 2, name, stageId: room.stageId });
        reply({ ok: true, roomId: room.roomId, slot: 2, stageId: room.stageId, hostName: room.hostName, guestName: name });
      } catch (e) {
        process.stderr.write("[error] mario:join failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // ゲスト→ホストへ入力を中継する。1ソケットあたり秒40回でレート制限。
    // bits は marioCoop.ts 側のビットマスク (left=1, right=2, jump=4, run=8,
    // down=16, jumpQueued=32)。未知のビットは落とす。
    socket.on("mario:input", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const room = marioCoopRoomOf(socket);
        if (!room) return;
        if (room.guestId !== socket.data.userId || room.guestSocketId !== socket.id) return;
        if (!room.hostSocketId) return;
        if (!payload || typeof payload.bits !== "number" || !Number.isFinite(payload.bits)) return;
        const now = Date.now();
        const win = socket.data._marioInputWindow;
        if (!win || now - win.at >= 1000) {
          socket.data._marioInputWindow = { at: now, count: 1 };
        } else {
          win.count += 1;
          if (win.count > MARIO_COOP_INPUT_RATE_PER_SEC) return;
        }
        io.to(room.hostSocketId).emit("mario:input", { roomId: room.roomId, bits: Math.floor(payload.bits) & 0x3f });
        room.lastActive = now;
      } catch { /* 入力の不正値は無視する */ }
    });

    // ホスト→ゲストへスナップショットを中継する。snap は不透明な JSON
    // (中身は触らない。ホストが 15Hz で送る)。
    // 2026-11-20: 無検証の中継だと、巨大配列を 15Hz で送ってゲストの
    // タブをフリーズさせられる。レート (30/s)・配列件数・バイト数
    // (128KB) を超えるものは捨てる。形の深い検証はゲスト側
    // applyCoopSnapshot の入り口でも行う。
    socket.on("mario:snapshot", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const room = marioCoopRoomOf(socket);
        if (!room) return;
        if (room.hostId !== socket.data.userId || room.hostSocketId !== socket.id) return;
        if (!room.guestSocketId) return;
        const snap = payload?.snap;
        if (!snap || typeof snap !== "object" || typeof snap.seq !== "number") return;
        if (!Array.isArray(snap.players) || snap.players.length !== 2) return;
        if (!Array.isArray(snap.enemies) || snap.enemies.length > 200) return;
        if (!Array.isArray(snap.mushrooms) || snap.mushrooms.length > 200) return;
        if (!Array.isArray(snap.fireballs) || snap.fireballs.length > 200) return;
        if (!Array.isArray(snap.coinsTaken) || snap.coinsTaken.length > 1000) return;
        if (!Array.isArray(snap.gridDiff) || snap.gridDiff.length > 5000) return;
        if (!Array.isArray(snap.gates) || snap.gates.length > 100) return;
        if (!Array.isArray(snap.lifts) || snap.lifts.length > 100) return;
        if (!Array.isArray(snap.events) || snap.events.length > 100) return;
        if (!snap.flag || typeof snap.flag !== "object") return;
        // レート制限: ホストは 15Hz で送る。ジッタ・バーストの余裕を見て 30/s。
        // #4: 深さ・キー数検査と JSON.stringify はレート制限の後に置く
        // (超過分も枠に数え、制限枠の外で走査・文字列化させない)。
        const now = Date.now();
        const win = socket.data._marioSnapshotWindow;
        if (!win || now - win.at >= 1000) {
          socket.data._marioSnapshotWindow = { at: now, count: 1 };
        } else {
          win.count += 1;
          if (win.count > 30) return;
        }
        if (!isMarioSnapshotShapeBounded(snap)) return;
        let size = 0;
        try { size = JSON.stringify(snap).length; } catch { return; }
        if (size > 131072) return;
        io.to(room.guestSocketId).emit("mario:snapshot", { roomId: room.roomId, snap });
        room.lastActive = now;
      } catch { /* 不正値は無視する */ }
    });

    // 両方向へゲーム内イベントを中継する (stage-start / pause / goal / death 等)。
    // evt は { type: string, ... } の形だけ確認し、中身はそのまま運ぶ。
    socket.on("mario:event", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const room = marioCoopRoomOf(socket);
        if (!room) return;
        const userId = socket.data.userId;
        const isHost = room.hostId === userId && room.hostSocketId === socket.id;
        const isGuest = room.guestId === userId && room.guestSocketId === socket.id;
        if (!isHost && !isGuest) return;
        if (!payload || typeof payload.evt !== "object" || payload.evt === null || typeof payload.evt.type !== "string") return;
        // 2026-11-20: 送れるのは fire / pause / stage-start の3種だけ。
        // それ以外 (未知の type) は捨てる。stageId が付く場合は文字列に限る
        // (中身の検証は受信側で行う)。
        if (payload.evt.type !== "fire" && payload.evt.type !== "pause" && payload.evt.type !== "stage-start") return;
        if (payload.evt.stageId !== undefined && typeof payload.evt.stageId !== "string") return;
        // レート制限: 離散イベントは数回/秒まで (10/s)。
        // 2026-12-13 ソケット監査 #4: サイズ検査の JSON.stringify より前に
        // 判定する (超過分も枠に数え、制限枠の外で文字列化させない)。
        const now = Date.now();
        const win = socket.data._marioEventWindow;
        if (!win || now - win.at >= 1000) {
          socket.data._marioEventWindow = { at: now, count: 1 };
        } else {
          win.count += 1;
          if (win.count > 10) return;
        }
        // 2026-11-20 (Claude #6 補完): stageId は文字列なら何でも通るため、巨大な文字列で
        // 5MB まで中継できてしまう。正規イベントは 200B 未満なので 16KB で十分。
        let evtSize = 0;
        try { evtSize = JSON.stringify(payload.evt).length; } catch { return; }
        if (evtSize > 16384) return;
        const target = isHost ? room.guestSocketId : room.hostSocketId;
        if (!target) return;
        io.to(target).emit("mario:event", { roomId: room.roomId, evt: payload.evt });
        room.lastActive = now;
      } catch { /* 不正値は無視する */ }
    });

    socket.on("mario:leave", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        const room = marioCoopRoomOf(socket);
        if (room) marioCoopLeaveRoom(socket, room, "leave");
        reply({ ok: true });
      } catch {
        reply({ ok: false, error: "failed" });
      }
    });
    // ---- リズム対戦 (versus) ----
    // 合意フロー: 曲は両者が 1 曲ずつ提案し、両方が OK した曲が決定。
    // 難易度は両者が同じものを選んだら決定。両方が準備完了したら
    // 3 秒後に同時スタート (startAt を両クライアントへ送る)。
    // 進行は中継のみ (検証は範囲・レートだけ)。妨害はサーバー側で
    // 「10 コンボ到達 + 5 秒クールダウン」を検証する。
    // #49: サーバー時計との差を測る ping。クライアントは合意フェーズ中に
    // 3 回送り、中央値を取って startAt (サーバー時刻) を自端末の時刻に
    // 直してから待つ。従来は startAt をクライアントの Date.now() と直接
    // 引き算していたため、時計のずれがそのまま開始ずれになっていた。
    // (t0: クライアント送信時刻、serverNow: サーバー受信時刻。往復の
    // 中点 (t0+t1)/2 を基準に差を取る NTP 式。)
    socket.on("rhythm:ping", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        if (gameRateLimited("rhythm:ping:" + socket.data.userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const t0 = typeof payload?.t0 === "number" && Number.isFinite(payload.t0) ? payload.t0 : null;
        return reply({ ok: true, t0, serverNow: Date.now() });
      } catch { return reply({ ok: false, error: "failed" }); }
    });

    socket.on("rhythm:create", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        if (gameRateLimited("rhythm:create:" + userId, 5, 60 * 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        // 既存の対戦部屋に参加中なら先に抜ける。
        const prev = rhythmVersusRoomOf(socket);
        if (prev) rhythmVersusLeaveRoom(socket, prev, "leave");
        const roomId = rhythmVersusMakeCode();
        const name = socket.data.displayName || "プレイヤー1";
        const room = {
          roomId, code: roomId, hostId: userId, guestId: null,
          createdAt: Date.now(), lastActive: Date.now(),
          hostSocketId: socket.id, guestSocketId: null,
          hostName: name, guestName: null,
          disconnectTimers: { host: null, guest: null },
          phase: "agree",
          hostSong: null, guestSong: null,
          songOk: { host: null, guest: null },
          decidedSong: null,
          hostDifficulty: null, guestDifficulty: null,
          decidedDifficulty: null,
          hostReady: false, guestReady: false,
          startAt: null,
          hostProgress: null, guestProgress: null,
          hostResult: null, guestResult: null,
          sabotageMark: { host: 0, guest: 0 },
          lastSabotageAt: { host: 0, guest: 0 },
          rematchWish: { host: false, guest: false },
        };
        rhythmVersusRooms.set(roomId, room);
        socket.data.rhythmVersusRoomId = roomId;
        socket.join("rhythm:" + roomId);
        reply({ ok: true, roomId, code: roomId });
      } catch (e) {
        process.stderr.write("[error] rhythm:create failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("rhythm:join", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        // 2026-12-08 連続スイープ 0141 #7: fighter:join と同じ 10回/分の
        // 制限＋コード 128字上限。従来は無制限で、再参加のたびに相手へ
        // peer-joined を再送できた。
        if (gameRateLimited("rhythm:join:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = (typeof payload?.code === "string" ? payload.code : (typeof payload?.roomId === "string" ? payload.roomId : (typeof payload === "string" ? payload : ""))).trim().toUpperCase();
        if (code.length > 128) return reply({ ok: false, error: "not-found" });
        const room = rhythmVersusRooms.get(code);
        if (!room) return reply({ ok: false, error: "not-found" });
        const prev = rhythmVersusRoomOf(socket);
        if (prev && prev !== room) rhythmVersusLeaveRoom(socket, prev, "leave");
        const name = socket.data.displayName || "プレイヤー2";
        const existingSlot = room.hostId === userId ? 1 : room.guestId === userId ? 2 : 0;
        if (existingSlot > 0) {
          // 切断からの復帰 (同じユーザー)。30秒の猶予タイマーを解除する。
          const key = existingSlot === 1 ? "host" : "guest";
          if (room.disconnectTimers[key]) { clearTimeout(room.disconnectTimers[key]); room.disconnectTimers[key] = null; }
          if (existingSlot === 1) { room.hostSocketId = socket.id; room.hostName = name; }
          else { room.guestSocketId = socket.id; room.guestName = name; }
          socket.data.rhythmVersusRoomId = room.roomId;
          socket.join("rhythm:" + room.roomId);
          room.lastActive = Date.now();
          // 再参加したら相手へ rhythm:peer-joined を再送する。
          io.to("rhythm:" + room.roomId).emit("rhythm:peer-joined", { roomId: room.roomId, slot: existingSlot, name });
          return reply({ ok: true, roomId: room.roomId, slot: existingSlot, hostName: room.hostName, guestName: room.guestName });
        }
        if (room.guestId) return reply({ ok: false, error: "full" });
        // 作成者が待機中に切断していたら、幽霊部屋を作らない (fighter:join と同じ)。
        if (!room.hostSocketId) return reply({ ok: false, error: "creator-gone" });
        room.guestId = userId;
        room.guestSocketId = socket.id;
        room.guestName = name;
        socket.data.rhythmVersusRoomId = room.roomId;
        socket.join("rhythm:" + room.roomId);
        room.lastActive = Date.now();
        io.to("rhythm:" + room.roomId).emit("rhythm:peer-joined", { roomId: room.roomId, slot: 2, name });
        reply({ ok: true, roomId: room.roomId, slot: 2, hostName: room.hostName, guestName: name });
      } catch (e) {
        process.stderr.write("[error] rhythm:join failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // 曲の提案 (自分の OK も同時に付く)。両者の OK が同じ曲に揃ったら決定。
    socket.on("rhythm:propose-song", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const room = rhythmVersusRoomOf(socket);
        if (!room || room.phase !== "agree" || room.decidedSong) return;
        const userId = socket.data.userId;
        const key = room.hostId === userId ? "host" : room.guestId === userId ? "guest" : null;
        if (!key) return;
        const songId = typeof payload?.songId === "string" ? payload.songId.trim() : "";
        if (!songId || songId.length > 80 || /[\u0000-\u001f]/.test(songId)) return;
        // B1 (2026-11-21 01:41 #12): 部屋全体へブロードキャストされるため 5回/秒で制限する。
        if (gameRateLimited("rhythm:propose-song:" + userId, 5, 1000)) return;
        room[key + "Song"] = songId;
        room.songOk[key] = songId;
        room.lastActive = Date.now();
        io.to("rhythm:" + room.roomId).emit("rhythm:song-proposed", { roomId: room.roomId, slot: key === "host" ? 1 : 2, songId });
        if (room.songOk.host && room.songOk.host === room.songOk.guest) {
          room.decidedSong = room.songOk.host;
          io.to("rhythm:" + room.roomId).emit("rhythm:song-decided", { roomId: room.roomId, songId: room.decidedSong });
        }
      } catch { /* 不正値は無視する */ }
    });

    // 相手の提案した曲に OK する。
    socket.on("rhythm:agree-song", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const room = rhythmVersusRoomOf(socket);
        if (!room || room.phase !== "agree" || room.decidedSong) return;
        const userId = socket.data.userId;
        const key = room.hostId === userId ? "host" : room.guestId === userId ? "guest" : null;
        if (!key) return;
        const songId = typeof payload?.songId === "string" ? payload.songId.trim() : "";
        if (!songId || songId.length > 80 || /[\u0000-\u001f]/.test(songId)) return;
        // どちらかの提案にしか OK できない (勝手な曲の決定を防ぐ)。
        // B1 (2026-11-21 01:41 #12): propose-song と同じく 5回/秒で制限する。
        if (gameRateLimited("rhythm:agree-song:" + userId, 5, 1000)) return;
        if (songId !== room.hostSong && songId !== room.guestSong) return;
        room.songOk[key] = songId;
        room.lastActive = Date.now();
        if (room.songOk.host && room.songOk.host === room.songOk.guest) {
          room.decidedSong = room.songOk.host;
          io.to("rhythm:" + room.roomId).emit("rhythm:song-decided", { roomId: room.roomId, songId: room.decidedSong });
        }
      } catch { /* 不正値は無視する */ }
    });

    // 難易度の選択。両者が同じ難易度を選んだら決定。
    socket.on("rhythm:pick-difficulty", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const room = rhythmVersusRoomOf(socket);
        if (!room || room.phase !== "agree" || room.decidedDifficulty) return;
        const userId = socket.data.userId;
        const key = room.hostId === userId ? "host" : room.guestId === userId ? "guest" : null;
        if (!key) return;
        const difficulty = typeof payload?.difficulty === "string" ? payload.difficulty : "";
        if (!RHYTHM_VERSUS_DIFFICULTIES.includes(difficulty)) return;
        // B1 (2026-11-21 01:41 #12): 部屋全体へブロードキャストされるため 5回/秒で制限する。
        if (gameRateLimited("rhythm:pick-difficulty:" + userId, 5, 1000)) return;
        room[key + "Difficulty"] = difficulty;
        room.lastActive = Date.now();
        io.to("rhythm:" + room.roomId).emit("rhythm:difficulty-picked", { roomId: room.roomId, slot: key === "host" ? 1 : 2, difficulty });
        if (room.hostDifficulty && room.hostDifficulty === room.guestDifficulty) {
          room.decidedDifficulty = room.hostDifficulty;
          io.to("rhythm:" + room.roomId).emit("rhythm:difficulty-decided", { roomId: room.roomId, difficulty: room.decidedDifficulty });
        }
      } catch { /* 不正値は無視する */ }
    });

    // 準備完了 (曲・難易度が決まった後)。両者揃ったら 3 秒後に同時スタート。
    socket.on("rhythm:ready", () => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const room = rhythmVersusRoomOf(socket);
        if (!room || room.phase !== "agree" || !room.decidedSong || !room.decidedDifficulty) return;
        const userId = socket.data.userId;
        const key = room.hostId === userId ? "host" : room.guestId === userId ? "guest" : null;
        if (!key) return;
        // B1 (2026-11-21 01:41 #12): 10回/分で制限する (連打しても状態は変わらないため)。
        if (gameRateLimited("rhythm:ready:" + userId, 10, 60 * 1000)) return;
        room[key + "Ready"] = true;
        room.lastActive = Date.now();
        if (room.hostReady && room.guestReady) {
          room.phase = "playing";
          room.startAt = Date.now() + 3000;
          io.to("rhythm:" + room.roomId).emit("rhythm:begin", {
            roomId: room.roomId,
            songId: room.decidedSong,
            difficulty: room.decidedDifficulty,
            startAt: room.startAt,
          });
        }
      } catch { /* 不正値は無視する */ }
    });

    // 進行の中継 (中身は範囲チェックだけ。判定はクライアント側)。
    // 10/s を超える送信は捨てる (クライアントは 5Hz で送る)。
    socket.on("rhythm:progress", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const room = rhythmVersusRoomOf(socket);
        if (!room || room.phase !== "playing") return;
        const userId = socket.data.userId;
        const key = room.hostId === userId ? "host" : room.guestId === userId ? "guest" : null;
        if (!key) return;
        const otherSocketId = key === "host" ? room.guestSocketId : room.hostSocketId;
        if (!otherSocketId) return;
        const num = (v, min, max) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null;
        const timeMs = num(payload?.timeMs, 0, 600000);
        const score = num(payload?.score, 0, 10000000);
        const combo = num(payload?.combo, 0, 100000);
        const maxCombo = num(payload?.maxCombo, 0, 100000);
        const misses = num(payload?.misses, 0, 100000);
        const bads = num(payload?.bads, 0, 100000);
        const accuracy = num(payload?.accuracy, 0, 1);
        const counts = payload?.counts;
        const countOk = counts && typeof counts === "object" &&
          ["perfect", "great", "good", "bad", "miss"].every((k) => num(counts[k], 0, 100000) !== null);
        if (timeMs === null || score === null || combo === null || maxCombo === null ||
            misses === null || bads === null || accuracy === null || !countOk) return;
        const now = Date.now();
        const win = socket.data._rhythmProgressWindow;
        if (!win || now - win.at >= 1000) {
          socket.data._rhythmProgressWindow = { at: now, count: 1 };
        } else {
          win.count += 1;
          if (win.count > RHYTHM_VERSUS_PROGRESS_RATE_PER_SEC) return;
        }
        // 2026-12-13 ソケット監査 #5: counts は検証済み 5 キーだけで
        // 再構築してから中継する (追加キーがそのまま相手へ流れていた)。
        const safeCounts = {
          perfect: counts.perfect,
          great: counts.great,
          good: counts.good,
          bad: counts.bad,
          miss: counts.miss,
        };
        const prog = { timeMs, score, combo, maxCombo, misses, bads, accuracy, counts: safeCounts };
        room[key + "Progress"] = prog;
        room.lastActive = now;
        io.to(otherSocketId).emit("rhythm:opponent-progress", {
          roomId: room.roomId,
          slot: key === "host" ? 1 : 2,
          ...prog,
        });
      } catch { /* 不正値は無視する */ }
    });

    // 妨害 (サーバー側で検証: 10 コンボ到達 + 5 秒クールダウン)。
    // 10 コンボの倍数を超えるたびに 1 回だけ使える (mark が最後に使った
    // 倍数を覚えているため、同じ倍数での連打は通らない)。
    // 2026-11-27 日次 #20: 成否を送り主に返す (ack / rejected)。
    // クライアントは ack 時にだけチャージを消費し、却下時はチャージが返る。
    socket.on("rhythm:sabotage", () => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const room = rhythmVersusRoomOf(socket);
        if (!room) return;
        const reject = (reason) => {
          try { socket.emit("rhythm:sabotage-rejected", { roomId: room.roomId, reason }); } catch { /* noop */ }
        };
        if (room.phase !== "playing") return reject("not-playing");
        const userId = socket.data.userId;
        const key = room.hostId === userId ? "host" : room.guestId === userId ? "guest" : null;
        if (!key) return reject("not-playing");
        const otherSocketId = key === "host" ? room.guestSocketId : room.hostSocketId;
        if (!otherSocketId) return reject("no-opponent");
        const prog = room[key + "Progress"];
        if (!prog || typeof prog.combo !== "number") return reject("no-progress");
        const mark = Math.floor(prog.combo / 10);
        if (mark <= room.sabotageMark[key]) return reject("combo");
        const now = Date.now();
        if (now - room.lastSabotageAt[key] < 5000) return reject("cooldown");
        room.sabotageMark[key] = mark;
        room.lastSabotageAt[key] = now;
        room.lastActive = now;
        try { socket.emit("rhythm:sabotage-ack", { roomId: room.roomId, mark }); } catch { /* noop */ }
        io.to(otherSocketId).emit("rhythm:sabotaged", { roomId: room.roomId, from: key === "host" ? 1 : 2 });
      } catch { /* 不正値は無視する */ }
    });

    // 結果の送信。両者揃ったら rhythm:result を部屋へ送る。
    socket.on("rhythm:finish", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const room = rhythmVersusRoomOf(socket);
        if (!room || room.phase !== "playing") return;
        const userId = socket.data.userId;
        const key = room.hostId === userId ? "host" : room.guestId === userId ? "guest" : null;
        if (!key) return;
        if (room[key + "Result"]) return; // 二重送信は無視
        const num = (v, min, max) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null;
        const score = num(payload?.score, 0, 10000000);
        const maxCombo = num(payload?.maxCombo, 0, 100000);
        const misses = num(payload?.misses, 0, 100000);
        const accuracy = num(payload?.accuracy, 0, 1);
        const rank = typeof payload?.rank === "string" && ["S", "A", "B", "C"].includes(payload.rank) ? payload.rank : null;
        if (score === null || maxCombo === null || misses === null || accuracy === null || !rank) return;
        const result = { score, maxCombo, misses, accuracy, rank };
        room[key + "Result"] = result;
        room.lastActive = Date.now();
        const otherSocketId = key === "host" ? room.guestSocketId : room.hostSocketId;
        if (otherSocketId) {
          io.to(otherSocketId).emit("rhythm:opponent-finished", { roomId: room.roomId, slot: key === "host" ? 1 : 2, ...result });
        }
        if (room.hostResult && room.guestResult) {
          // 勝者はサーバーが決める (同点は "draw")。両クライアントが同じ結果を見る。
          rhythmVersusEmitResult(room, null);
        }
      } catch { /* 不正値は無視する */ }
    });

    // もう一度対戦 (両者が希望したら合意フェーズに戻る)。
    socket.on("rhythm:rematch", () => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const room = rhythmVersusRoomOf(socket);
        if (!room || room.phase !== "done") return;
        const userId = socket.data.userId;
        const key = room.hostId === userId ? "host" : room.guestId === userId ? "guest" : null;
        if (!key) return;
        // B1 (2026-11-21 01:41 #12): 10回/分で制限する。
        if (gameRateLimited("rhythm:rematch:" + userId, 10, 60 * 1000)) return;
        if (room.rematchWish[key]) return;
        room.rematchWish[key] = true;
        room.lastActive = Date.now();
        const otherSocketId = key === "host" ? room.guestSocketId : room.hostSocketId;
        if (otherSocketId) {
          io.to(otherSocketId).emit("rhythm:rematch-wanted", { roomId: room.roomId, slot: key === "host" ? 1 : 2 });
        }
        if (room.rematchWish.host && room.rematchWish.guest) {
          room.phase = "agree";
          room.hostSong = null;
          room.guestSong = null;
          room.songOk = { host: null, guest: null };
          room.decidedSong = null;
          room.hostDifficulty = null;
          room.guestDifficulty = null;
          room.decidedDifficulty = null;
          room.hostReady = false;
          room.guestReady = false;
          room.startAt = null;
          room.hostProgress = null;
          room.guestProgress = null;
          room.hostResult = null;
          room.guestResult = null;
          room.sabotageMark = { host: 0, guest: 0 };
          room.lastSabotageAt = { host: 0, guest: 0 };
          room.rematchWish = { host: false, guest: false };
          io.to("rhythm:" + room.roomId).emit("rhythm:rematch", { roomId: room.roomId });
        }
      } catch { /* 不正値は無視する */ }
    });

    socket.on("rhythm:leave", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        const room = rhythmVersusRoomOf(socket);
        if (room) rhythmVersusLeaveRoom(socket, room, "leave");
        reply({ ok: true });
      } catch {
        reply({ ok: false, error: "failed" });
      }
    });

    // ---- フォートナイト Plan B：サーバー権威 1v1 オンライン対戦 (2026-11-25・C班) ----
    // 部屋コードは 6文字（fortniteOnlineServer.js の makeCode）。
    // クライアントは入力（fortnite:input）だけ送り、位置・体力・スコアは
    // 20Hz の fortnite:snapshot でサーバーから受け取る。
    socket.on("fortnite:create", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        if (gameRateLimited("fortnite:create:" + userId, 5, 60 * 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        // 既存のオンライン部屋に参加中なら先に抜ける。
        const prev = fortniteOnlineRoomOf(socket);
        if (prev) fortniteOnlineLeaveRoom(socket, prev, "leave");
        let roomId = fortniteOnline.makeCode();
        while (fortniteOnlineRooms.has(roomId)) roomId = fortniteOnline.makeCode();
        const firstTo = payload?.firstTo === 7 || payload?.firstTo === 10 ? payload.firstTo : 5;
        const name = socket.data.displayName || "プレイヤー1";
        const match = fortniteOnline.createOnlineMatch(roomId, userId, name, firstTo);
        match.host.socketId = socket.id;
        match.host.connected = true;
        match.disconnectTimers = { host: null, guest: null };
        fortniteOnlineRooms.set(roomId, match);
        socket.data.fortniteOnlineRoomId = roomId;
        socket.join("fortnite:" + roomId);
        reply({ ok: true, roomId, code: roomId, slot: 0, hostName: name, firstTo });
      } catch (e) {
        process.stderr.write("[error] fortnite:create failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("fortnite:join", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        // 2026-12-08 連続スイープ 0141 #7: fighter:join と同じ 10回/分の
        // 制限＋コード 128字上限 (server.js 側のハンドラのみ。フォートナイト
        // 本体の挙動は変えない)。従来は無制限で、再参加のたびに相手へ
        // peer-joined を再送できた。
        if (gameRateLimited("fortnite:join:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = (typeof payload?.code === "string" ? payload.code : (typeof payload?.roomId === "string" ? payload.roomId : (typeof payload === "string" ? payload : ""))).trim().toUpperCase();
        if (code.length > 128) return reply({ ok: false, error: "not-found" });
        const match = fortniteOnlineRooms.get(code);
        if (!match) return reply({ ok: false, error: "not-found" });
        const prev = fortniteOnlineRoomOf(socket);
        if (prev && prev !== match) fortniteOnlineLeaveRoom(socket, prev, "leave");
        const name = socket.data.displayName || "プレイヤー2";
        const existingSlot = fortniteOnline.slotOf(match, userId);
        if (existingSlot >= 0) {
          // 切断からの復帰（同じユーザー）。30秒の猶予タイマーを解除する。
          const key = existingSlot === 0 ? "host" : "guest";
          if (match.disconnectTimers && match.disconnectTimers[key]) {
            clearTimeout(match.disconnectTimers[key]);
            match.disconnectTimers[key] = null;
          }
          const me = existingSlot === 0 ? match.host : match.guest;
          if (me) {
            me.socketId = socket.id;
            me.connected = true;
            me.name = name;
          }
          const f = match.fighters[existingSlot];
          if (f) f.name = name;
          socket.data.fortniteOnlineRoomId = match.roomId;
          socket.join("fortnite:" + match.roomId);
          match.lastActive = Date.now();
          // 再参加したら相手へ fortnite:peer-joined を再送する。
          io.to("fortnite:" + match.roomId).emit("fortnite:peer-joined", { roomId: match.roomId, slot: existingSlot, name });
          return reply({
            ok: true,
            roomId: match.roomId,
            slot: existingSlot,
            hostName: match.host.name,
            guestName: match.guest ? match.guest.name : null,
            firstTo: match.firstTo,
            phase: match.phase,
          });
        }
        if (match.phase === "ended") return reply({ ok: false, error: "denied" });
        if (match.guest) return reply({ ok: false, error: "full" });
        // 作成者が待機中に切断していたら、幽霊部屋を作らない（rhythm:join と同じ）。
        if (!match.host.socketId) return reply({ ok: false, error: "creator-gone" });
        fortniteOnline.addGuest(match, userId, name);
        if (match.guest) {
          match.guest.socketId = socket.id;
          match.guest.connected = true;
        }
        socket.data.fortniteOnlineRoomId = match.roomId;
        socket.join("fortnite:" + match.roomId);
        match.lastActive = Date.now();
        io.to("fortnite:" + match.roomId).emit("fortnite:peer-joined", { roomId: match.roomId, slot: 1, name });
        reply({ ok: true, roomId: match.roomId, slot: 1, hostName: match.host.name, guestName: name, firstTo: match.firstTo, phase: match.phase });
      } catch (e) {
        process.stderr.write("[error] fortnite:join failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // 準備完了。両者揃ったらサーバーが 3 秒のカウントダウンを開始する。
    // ホストが先に ready しても、ゲストが来て ready するまで待つ。
    socket.on("fortnite:ready", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const match = fortniteOnlineRoomOf(socket);
        if (!match || match.phase !== "waiting") return;
        const userId = socket.data.userId;
        if (gameRateLimited("fortnite:ready:" + userId, 10, 60 * 1000)) return;
        const slot = fortniteOnline.slotOf(match, userId);
        if (slot < 0) return;
        const me = slot === 0 ? match.host : match.guest;
        if (!me) return;
        me.ready = true;
        match.lastActive = Date.now();
        if (fortniteOnline.startOnlineMatch(match, Date.now())) {
          // カウントダウン開始。最初のスナップショットをすぐ送る。
          fortniteOnlineEmitSnapshot(match);
        }
      } catch { /* 不正値は無視する */ }
    });

    // 入力の受付（20Hz・fire-and-forget）。位置・体力などの状態値は
    // 送られても読まない（fortniteOnlineServer.js の validateOnlineInput
    // が入力だけを検証・正規化する）。30/s を超える送信は捨てる。
    socket.on("fortnite:input", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const match = fortniteOnlineRoomOf(socket);
        if (!match) return;
        const userId = socket.data.userId;
        if (gameRateLimited("fortnite:input:" + userId, FORTNITE_ONLINE_INPUT_RATE_PER_SEC, 1000)) return;
        const slot = fortniteOnline.slotOf(match, userId);
        if (slot < 0) return;
        fortniteOnline.applyOnlineInput(match, slot, payload?.input);
      } catch { /* 不正値は無視する */ }
    });

    socket.on("fortnite:leave", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        const match = fortniteOnlineRoomOf(socket);
        if (match) fortniteOnlineLeaveRoom(socket, match, "leave");
        reply({ ok: true });
      } catch {
        reply({ ok: false, error: "failed" });
      }
    });


    // 卓球オンライン 1v1。部屋コードは 6文字（tableTennisServer.js の makeCode）。
    // クライアントは入力（tabletennis:input）だけ送り、位置・スコアは
    // 20Hz の tabletennis:snapshot でサーバーから受け取る。
    socket.on("tabletennis:create", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        if (gameRateLimited("tabletennis:create:" + userId, 5, 60 * 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        // 既存のオンライン部屋に参加中なら先に抜ける。
        const prev = tableTennisOnlineRoomOf(socket);
        if (prev) tableTennisOnlineLeaveRoom(socket, prev, "leave");
        let roomId = tableTennisOnline.makeCode();
        while (tableTennisOnlineRooms.has(roomId)) roomId = tableTennisOnline.makeCode();
        const name = socket.data.displayName || "プレイヤー1";
        const match = tableTennisOnline.createMatch(roomId, userId, name);
        match.host.socketId = socket.id;
        match.host.connected = true;
        tableTennisOnlineRooms.set(roomId, match);
        socket.data.tableTennisOnlineRoomId = roomId;
        socket.join("tabletennis:" + roomId);
        reply({ ok: true, roomId, code: roomId, slot: 0, hostName: name });
      } catch (e) {
        process.stderr.write("[error] tabletennis:create failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("tabletennis:join", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        // 2026-12-08 連続スイープ 0141 #7: fighter:join と同じ 10回/分の
        // 制限＋コード 128字上限。従来は無制限で、再参加のたびに相手へ
        // peer-joined を再送できた。
        if (gameRateLimited("tabletennis:join:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = (typeof payload?.code === "string" ? payload.code : (typeof payload?.roomId === "string" ? payload.roomId : (typeof payload === "string" ? payload : ""))).trim().toUpperCase();
        if (code.length > 128) return reply({ ok: false, error: "not-found" });
        const match = tableTennisOnlineRooms.get(code);
        if (!match) return reply({ ok: false, error: "not-found" });
        const prev = tableTennisOnlineRoomOf(socket);
        if (prev && prev !== match) tableTennisOnlineLeaveRoom(socket, prev, "leave");
        const name = socket.data.displayName || "プレイヤー2";
        const existingSlot = tableTennisOnline.slotOf(match, userId);
        if (existingSlot >= 0) {
          // 切断からの復帰（同じユーザー）。30秒の猶予タイマーを解除する。
          const key = existingSlot === 0 ? "host" : "guest";
          if (match.disconnectTimers && match.disconnectTimers[key]) {
            clearTimeout(match.disconnectTimers[key]);
            match.disconnectTimers[key] = null;
          }
          const me = existingSlot === 0 ? match.host : match.guest;
          if (me) {
            me.socketId = socket.id;
            me.connected = true;
            me.name = name;
          }
          socket.data.tableTennisOnlineRoomId = match.roomId;
          socket.join("tabletennis:" + match.roomId);
          match.lastActive = Date.now();
          // 再参加したら相手へ tabletennis:peer-joined を再送する。
          io.to("tabletennis:" + match.roomId).emit("tabletennis:peer-joined", { roomId: match.roomId, slot: existingSlot, name });
          return reply({
            ok: true,
            roomId: match.roomId,
            slot: existingSlot,
            hostName: match.host.name,
            guestName: match.guest ? match.guest.name : null,
            phase: match.phase,
          });
        }
        if (match.phase === "ended") return reply({ ok: false, error: "denied" });
        if (match.guest) return reply({ ok: false, error: "full" });
        // 作成者が待機中に切断していたら、幽霊部屋を作らない（fortnite:join と同じ）。
        if (!match.host.socketId) return reply({ ok: false, error: "creator-gone" });
        tableTennisOnline.addGuest(match, userId, name);
        if (match.guest) {
          match.guest.socketId = socket.id;
          match.guest.connected = true;
        }
        socket.data.tableTennisOnlineRoomId = match.roomId;
        socket.join("tabletennis:" + match.roomId);
        match.lastActive = Date.now();
        io.to("tabletennis:" + match.roomId).emit("tabletennis:peer-joined", { roomId: match.roomId, slot: 1, name });
        reply({ ok: true, roomId: match.roomId, slot: 1, hostName: match.host.name, guestName: name, phase: match.phase });
      } catch (e) {
        process.stderr.write("[error] tabletennis:join failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // 準備完了。両者揃ったらサーバーが 3 秒のカウントダウンを開始する。
    // ホストが先に ready しても、ゲストが来て ready するまで待つ。
    socket.on("tabletennis:ready", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const match = tableTennisOnlineRoomOf(socket);
        if (!match || match.phase !== "waiting") return;
        const userId = socket.data.userId;
        if (gameRateLimited("tabletennis:ready:" + userId, 10, 60 * 1000)) return;
        const slot = tableTennisOnline.slotOf(match, userId);
        if (slot < 0) return;
        const me = slot === 0 ? match.host : match.guest;
        if (!me) return;
        me.ready = true;
        match.lastActive = Date.now();
        if (tableTennisOnline.startMatch(match, Date.now())) {
          // カウントダウン開始。最初のスナップショットをすぐ送る。
          tableTennisOnlineEmitSnapshot(match);
        }
      } catch { /* 不正値は無視する */ }
    });

    // 入力の受付（20Hz・fire-and-forget）。位置・スコアなどの状態値は
    // 送られても読まない（tableTennisServer.js の validateInput
    // が入力だけを検証・正規化する）。30/s を超える送信は捨てる。
    socket.on("tabletennis:input", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        const match = tableTennisOnlineRoomOf(socket);
        if (!match) return;
        const userId = socket.data.userId;
        if (gameRateLimited("tabletennis:input:" + userId, TABLETENNIS_ONLINE_INPUT_RATE_PER_SEC, 1000)) return;
        const slot = tableTennisOnline.slotOf(match, userId);
        if (slot < 0) return;
        tableTennisOnline.applyInput(match, slot, payload?.input);
      } catch { /* 不正値は無視する */ }
    });

    socket.on("tabletennis:leave", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        const match = tableTennisOnlineRoomOf(socket);
        if (match) tableTennisOnlineLeaveRoom(socket, match, "leave");
        reply({ ok: true });
      } catch {
        reply({ ok: false, error: "failed" });
      }
    });

    // P1-7: 従来はイベントごとに宛先ユーザーの存在確認で DB を叩いていた。
    // 宛先が存在しなければ `user:<to>` 部屋は空で emit はどこにも届かないため、
    // 確認クエリは不要。挙動は同じ (存在しない相手への typing は誰にも見えない)。
    socket.on("dm:typing", async ({ to, active = true } = {}) => {
      if (!isSocketTokenValid(socket) || !to) return;
      // 2026-12-08 連続スイープ 0941 #2: channel:typing / group:typing と
      // 同じ型・長さガード。従来は truthy チェックだけで、最大約 5MB の
      // to が canDmTypeBetween の 4件の Prisma クエリにそのまま渡った。
      // 停止 (active: false) の扱いは下のスロットル参照 (0141 #3)。
      if (typeof to !== "string" || to.length > 128) return;
      // 2秒以内の再送は捨てる (voice:audio-level と同じ転送スロットル)。
      // 停止 (active: false) はこの2秒枠では止めない (入力中表示の
      // 消え遅れを防ぐ) が、無制限にはしない: 2026-12-15 連続スイープ
      // 0141 #3 で停止側だけの緩い別枠 (2回/秒・ユーザー単位) を付けた。
      // 従来は false 連投で canDmTypeBetween の DB 照会＋配信を
      // スロットルなしに叩けた。宛先を変えても枠は共有される。
      if (active !== false) {
        const now = Date.now();
        if (now - (socket.data._lastDmTypingAt || 0) < 2000) return;
        socket.data._lastDmTypingAt = now;
      } else if (gameRateLimited(`dm:typing-stop:${socket.data.userId}`, 2, 1000)) {
        return;
      }
      // 2026-11-21-2141-server #9: ゲートを canCallBetween (Friendship
      // または相互フォロー) から「ブロック無し＋DM申請が不要／承認済み」に
      // 変える。DM 送信・承認はフォローを要求しないのに typing だけ
      // 相互フォローを要求していたため、承認済みの非フォロワー間では
      // 入力中表示が一切出なかった。ブロック確認は残す。
      if (!(await canDmTypeBetween(socket.data.userId, to))) return;
      // 2026-12-16 連続スイープ 0541 #23: タイムアウト中は入力中表示も
      // 送らない (DM送信と同じ「いずれかのサーバーで有効」判定)。
      // active:false (停止) は表示を消すため通す。
      if (active !== false) {
        const timedOut = await prisma.serverMember.findFirst({
          where: { userId: socket.data.userId, timeoutUntil: { gt: new Date() } },
          select: { id: true },
        }).catch(() => null);
        if (timedOut) return;
      }
      io.to(`user:${to}`).emit("dm:typing", { from: socket.data.userId, active: active !== false });
    });

    socket.on("channel:typing", async ({ channelId, active = true } = {}) => {
      if (!isSocketTokenValid(socket) || !channelId) return;
      // 2026-12-07 blitz 1741 #5: group:typing と同じ型・長さガード。従来は
      // truthy チェックだけで、文字列でない channelId が canJoinChannel の
      // Prisma クエリで型検証エラーになり未処理 rejection になった。
      // active:false の扱いは下のスロットル参照 (0141 #3)。
      if (typeof channelId !== "string" || channelId.length > 128) return;
      // dm:typing と同じく 2秒以内の再送は捨てる。停止 (active: false)
      // は2秒枠では止めないが、2026-12-15 連続スイープ 0141 #3 で
      // 停止側だけの緩い別枠 (2回/秒・ユーザー単位) を付けた。従来は
      // false 連投で canJoinChannel＋ブロック照会＋配信を無制限に
      // 叩けた。チャンネルを変えても枠は共有される。
      if (active !== false) {
        const now = Date.now();
        if (now - (socket.data._lastChannelTypingAt || 0) < 2000) return;
        socket.data._lastChannelTypingAt = now;
      } else if (gameRateLimited(`channel:typing-stop:${socket.data.userId}`, 2, 1000)) {
        return;
      }
      if (!(await canJoinChannel(socket.data.userId, channelId))) return;
      // P1-7: 表示名は接続時にキャッシュしたものを使う (イベントごとの DB クエリをやめる)。
      // canJoinChannel の権限確認は残す (チャンネル参加権限は変わりうるため)。
      const name = socket.data.displayName || "ユーザー";
      // 0541 #29: ブロック関係の相手には入力中表示を送らない。
      await emitTypingExcludingBlocked(socket, `channel:${channelId}`, "channel:typing", { channelId, userId: socket.data.userId, name, active: active !== false });
    });

    // 2026-11-23 RT-P1-5: グループDMの入力中表示 (channel:typing と同じ仕組み)。
    // 配信先は group:<id> ルーム (join:group で参加済みのメンバーのみ)。
    socket.on("group:typing", async ({ groupId, active = true } = {}) => {
      if (!isSocketTokenValid(socket) || !groupId) return;
      // 2026-12-06 1341 #5: join:group と同じ型・長さガード。従来は truthy
      // チェックだけで、文字列でない groupId が canJoinGroup の Prisma
      // クエリで型検証エラーになり未処理 rejection になった。
      if (typeof groupId !== "string" || groupId.length > 128) return;
      // dm:typing / channel:typing と同じく 2秒以内の再送は捨てる。
      // 停止 (active: false) は2秒枠では止めないが、2026-12-15
      // 連続スイープ 0141 #3 で停止側だけの緩い別枠 (2回/秒・
      // ユーザー単位) を付けた。従来は false 連投で canJoinGroup＋
      // ブロック照会＋配信を無制限に叩けた。グループを変えても共有。
      if (active !== false) {
        const now = Date.now();
        if (now - (socket.data._lastGroupTypingAt || 0) < 2000) return;
        socket.data._lastGroupTypingAt = now;
      } else if (gameRateLimited(`group:typing-stop:${socket.data.userId}`, 2, 1000)) {
        return;
      }
      if (!(await canJoinGroup(socket.data.userId, groupId))) return;
      // 表示名は接続時にキャッシュしたものを使う (channel:typing と同じ)。
      const name = socket.data.displayName || "ユーザー";
      // 0541 #29: ブロック関係の相手には入力中表示を送らない。
      await emitTypingExcludingBlocked(socket, `group:${groupId}`, "group:typing", { groupId, userId: socket.data.userId, name, active: active !== false });
    });

    socket.on("call:invite", async ({ to, callId, video } = {}) => {
      if (!isSocketTokenValid(socket) || !to || !callId) return;
      // 2026-11-27 入力処理 #24: callId は 128字以内 (cuid/UUID は短い。
      // フォールバック callId も `a-b-時刻` の短い形)。長さ無制限のまま
      // 相手へ中継すると巨大な文字列を送りつけられる。
      if (typeof callId !== "string" || callId.length > 128) return;
      // 2026-12-09 1741 #4: callId と同じく to も型・長さガード。
      // 従来は truthy チェックだけで、巨大な to が Prisma クエリ・
      // 部屋名・失敗時のエコーに流れていた。
      if (typeof to !== "string" || to.length > 128) return;
      const caller = socket.data.userId;
      // 2026-12-13 連続スイープ 0141 #5: 新規 callId には DB ゲート群の
      // 前に緩い事前制限 (30回/分) を掛ける。従来は 5回/分の制限判定が
      // canCallBetween 等の DB 照会一式の後ろにあり、callId を変え続ける
      // と制限到達後も毎回 DB を叩けた。再送 (seenCallInviteIds 済み) は
      // 事前制限の対象外 (5秒おき再送を止めない)。本制限 5回/分は従来
      // どおりゲート通過後に判定する。
      // 2026-12-13 連続スイープ 0541 #2: 免除キーは caller:to:callId。
      // 同一キーでも前回送信から 4 秒未満の再送は DB 照会前に捨てる
      // (正規の再送は 5 秒おきのため影響なし)。
      const inviteSeenKey = `${caller}:${to}:${callId}`;
      const lastInviteAt = seenCallInviteIds.get(inviteSeenKey);
      if (lastInviteAt && Date.now() - lastInviteAt < 4000) return;
      if (!lastInviteAt &&
          gameRateLimited(`call:invite-pre:${caller}`, 30, 60 * 1000)) return;
      // 2026-12-13 連続スイープ 2141 #3: DB 照会前に caller 単位ロックを
      // 取り、invite 全体を直列化する。従来は seen 判定と登録の間に await
      // があり、同一 callId の同時送信で再送スロットルを、別フレンドへの
      // 同時送信で二重発信ガードを回避できた。voice:join 挿入・call:join
      // と同じロックのため、invite 処理中のボイス挿入とも競合しない
      // (最終段でも voiceRooms を再確認する)。
      const releaseInviteLock = await acquireVoiceUserLock(caller);
      try {
      // ロック待ちの間に先行 invite が seen を登録していたら、ここで
      // 再送スロットルを再判定して DB 照会前に捨てる。
      const lastInviteAtAfterLock = seenCallInviteIds.get(inviteSeenKey);
      if (lastInviteAtAfterLock && Date.now() - lastInviteAtAfterLock < 4000) return;
      // ソケットは直接叩けるため REST と同じ発信ゲートを掛ける。DMCallLog の有無だけでは
      // 不十分 (startOutgoingCall は POST 失敗時にクライアント生成の callId で
      // フォールバック発信するため、ログが無くても正規の通話がありうる)。そのため
      // フレンド関係＋ブロック無しで判定する (REST の areFriends と同条件＋ブロック)。
      if (!(await canCallBetween(caller, to))) return;
      // 2026-12-13 1341 #1: callId 自体を検証する。従来はフレンド関係
      // だけで任意 callId の着信を表示でき、拒否後も同じ callId の再送
      // (再送免除) で最大 90 秒鳴らし続けられた。ログ通話は
      // ringing・from/to 一致・開始 90 秒以内のみ、ログが無い場合は
      // フォールバック callId のペア一致＋生成 90 秒以内のみ通す
      // (未来時刻は時計ずれ 30 秒まで許容)。拒否・キャンセル・応答・
      // 終了の墓標 (endedCallInviteIds) がある callId は即弾く。
      if (endedCallInviteIds.has(callId)) {
        seenCallInviteIds.delete(inviteSeenKey);
        return;
      }
      const inviteLog = await prisma.dMCallLog.findFirst({
        where: { id: callId },
        select: { fromId: true, toId: true, status: true, startedAt: true, answeredAt: true, endedAt: true },
      }).catch(() => null);
      if (inviteLog) {
        const inviteAgeMs = inviteLog.startedAt
          ? Date.now() - new Date(inviteLog.startedAt).getTime()
          : Infinity;
        if (inviteLog.fromId !== caller || inviteLog.toId !== to ||
            inviteLog.status !== "ringing" || inviteLog.answeredAt || inviteLog.endedAt ||
            inviteAgeMs > 90 * 1000 || inviteAgeMs < -30 * 1000) {
          seenCallInviteIds.delete(inviteSeenKey);
          return;
        }
      } else {
        const fallbackStartedAtMs = isFallbackCallPair(callId, caller, to)
          ? Number(callId.split("-")[2])
          : NaN;
        const fallbackAgeMs = Date.now() - fallbackStartedAtMs;
        if (!Number.isFinite(fallbackStartedAtMs) ||
            fallbackAgeMs > 90 * 1000 || fallbackAgeMs < -30 * 1000) {
          seenCallInviteIds.delete(inviteSeenKey);
          return;
        }
      }
      // 2026-12-09 連続スイープ 2141 #5 [Low]: 受信者が発信者をミュートして
      // いる、または DM通知を「なし」にしているときは着信を鳴らさない
      // (REST の POST と同型。直叩き経路は REST のゲートを通らないため
      // ここでも確認する)。該当時は invite を捨てて不在着信ログだけ残す。
      // 60秒以内の同一ペアの不在着信ログがあれば作り直さない。
      const [calleeMutedCaller, calleeNotifySetting] = await Promise.all([
        prisma.mute.findFirst({ where: { muterId: to, mutedId: caller }, select: { id: true } }).catch(() => null),
        prisma.dMNotifySetting.findUnique({ where: { userId_partnerId: { userId: to, partnerId: caller } }, select: { level: true } }).catch(() => null),
      ]);
      if (calleeMutedCaller || calleeNotifySetting?.level === "none") {
        // 2026-12-13 連続スイープ 2141 #52(c): ミュート分岐は二重発信・
        // ボイス在籍・切断確認を経ずに不在着信ログを作っていた。既存の
        // ringing 通話 (同一相手含む) がある場合も別途 missed を作らない。
        if (!socket.connected) return;
        if (endedCallInviteIds.has(callId)) return;
        if (isUserInVoiceRoom(caller)) return;
        if (isUserInOtherCallRoom(caller, to)) return;
        for (const [pendingCallId, pendingInvite] of pendingDmCallInvites.entries()) {
          if (pendingCallId === callId) continue;
          if (Date.now() - pendingInvite.createdAt > 90 * 1000) continue;
          const involvesCaller = pendingInvite.from === caller || pendingInvite.to === caller;
          const otherParty = pendingInvite.from === caller ? pendingInvite.to : pendingInvite.from;
          if (involvesCaller && otherParty !== to) return;
        }
        if (await findActiveDmCall(caller, null)) return;
        // ミュート確認の DB 待ち間にキャンセル／拒否が確定していたら作らない。
        if (!socket.connected || endedCallInviteIds.has(callId)) return;
        // 2026-12-13 連続スイープ 0541 #30: ミュート相手への発信は本制限
        // (5回/分) の判定前に return していたため、callId を変え続ければ
        // 不在着信ログを作り続けられた。新規キーはここで本制限を消費する。
        if (!seenCallInviteIds.has(inviteSeenKey)) {
          if (gameRateLimited(`call:invite:${caller}`, 5, 60 * 1000)) return;
          seenCallInviteIds.set(inviteSeenKey, Date.now());
          const t = setTimeout(() => seenCallInviteIds.delete(inviteSeenKey), 90 * 1000);
          if (t.unref) t.unref();
        } else {
          seenCallInviteIds.set(inviteSeenKey, Date.now());
        }
        const recentMissed = await prisma.dMCallLog.findFirst({
          where: { fromId: caller, toId: to, status: "missed", startedAt: { gt: new Date(Date.now() - 60 * 1000) } },
          select: { id: true },
        }).catch(() => null);
        if (!recentMissed) {
          await prisma.dMCallLog.create({
            data: { fromId: caller, toId: to, video: !!video, status: "missed", endedAt: new Date() },
          }).catch(() => {});
        }
        return;
      }
      // 2026-11-23 1341 #1 [Med]: 通話中の二重発信ガード (サーバー側)。
      // クライアント側のガード (GlobalCallManager の activeCallIdForGuard)
      // はタブ単位のため、別タブなら2通話に同時参加できた。発信者が別相手
      // との通話中 (ringing 90秒以内／未終了の completed) なら無言で捨てる。
      // 同じ相手への再送は通す (別相手のログだけ見るため)。completed＋
      // endedAt 未設定がクラッシュ等で残ると永久に弾いてしまうため、応答
      // から 24時間以内のものだけ見る。判定は findActiveDmCall に集約
      // (voice:join の DM通話中ガードと共用)。
      const otherActiveCall = await findActiveDmCall(caller, to);
      if (otherActiveCall) return;
      // 2026-12-13 連続スイープ 2141 #4: emit 直前に墓標・ログ status・
      // ブロック／フレンド・ミュートを再確認する。従来は早い段階の確認
      // だけで、DB 待ち間に確定したキャンセル／拒否／ブロック／ミュート
      // の後でも着信を出し pending を復活させた。
      {
        const [finalLog, stillCanCall, finalMuted, finalNotify] = await Promise.all([
          prisma.dMCallLog.findFirst({
            where: { id: callId },
            select: { fromId: true, toId: true, status: true, answeredAt: true, endedAt: true },
          }).catch(() => null),
          canCallBetween(caller, to),
          prisma.mute.findFirst({ where: { muterId: to, mutedId: caller }, select: { id: true } }).catch(() => null),
          prisma.dMNotifySetting.findUnique({ where: { userId_partnerId: { userId: to, partnerId: caller } }, select: { level: true } }).catch(() => null),
        ]);
        if (endedCallInviteIds.has(callId)) {
          seenCallInviteIds.delete(inviteSeenKey);
          return;
        }
        if (!stillCanCall || finalMuted || finalNotify?.level === "none") return;
        if (inviteLog && (!finalLog || finalLog.fromId !== caller || finalLog.toId !== to ||
            finalLog.status !== "ringing" || finalLog.answeredAt || finalLog.endedAt)) {
          seenCallInviteIds.delete(inviteSeenKey);
          return;
        }
        if (!inviteLog && finalLog &&
            (finalLog.fromId !== caller || finalLog.toId !== to ||
             finalLog.status !== "ringing" || finalLog.answeredAt || finalLog.endedAt)) {
          seenCallInviteIds.delete(inviteSeenKey);
          return;
        }
      }
      // ここから emit までは await 無しの同期区間。墓標・部屋在籍・
      // pending・seen をこの区間で再確認してから予約する (#3/#4)。
      if (endedCallInviteIds.has(callId)) {
        seenCallInviteIds.delete(inviteSeenKey);
        return;
      }
      // DB ログが無いフォールバック通話 (POST 失敗時のクライアント生成
      // callId) でも二重発信を防ぐため、通話部屋の在籍も見る。発信者が
      // 別相手との通話部屋にいれば捨てる (同じ相手との部屋は再送のため通す)。
      if (isUserInOtherCallRoom(caller, to)) return;
      // 2026-11-24 0541 #12 (逆方向): ボイスチャンネル参加中に別タブから
      // DM通話を発信できてマイクが二重に生きるのを防ぐ。voiceRooms の
      // 在籍を確認し、どこかのボイスにいれば捨てる。クライアント側の
      // ガードは同一タブにしか届かないためサーバー側で見る。
      // 2141 #35: 切断猶予中の本人のゴーストは無視する。
      if (isUserInVoiceRoom(caller)) return;
      // 2026-11-19: 新規 callId の初回だけ 5回/分で制限し、同じ callId の
      // 再送は制限しない (上記の seenCallInviteIds を参照)。
      // 旧: 5回/分を全送信に掛けていたため、発信側の5秒おき再送が15秒で
      // 止まり、相手が15秒以降に再接続しても着信が届かなかった。
      // 2026-12-12 連続スイープ 1541 #5: Web Push は初回 invite の
      // ときだけ送る (発信側は 5 秒おきに再送するため、再送のたびに
      // 鳴らすと着信プッシュが連発する)。
      // 2026-12-13 1341 #2: DB 待ちの間に切断していたら、救済記録
      // (pendingDmCallInvites) を後から作って相手を鳴らし続けない。
      if (!socket.connected) return;
      // 2026-12-13 1341 #1: 部屋に入らない socket 直叩きで複数フレンドへ
      // 同時発信できないよう、呼び出し記録でも二重発信を見る (ログ通話は
      // findActiveDmCall が見るが、フォールバック通話は記録しか無い)。
      // 同じ相手との記録 (再送・逆向きの同時発信) は通す。
      for (const [pendingCallId, pendingInvite] of pendingDmCallInvites.entries()) {
        if (pendingCallId === callId) continue;
        if (Date.now() - pendingInvite.createdAt > 90 * 1000) continue;
        const involvesCaller = pendingInvite.from === caller || pendingInvite.to === caller;
        const otherParty = pendingInvite.from === caller ? pendingInvite.to : pendingInvite.from;
        if (involvesCaller && otherParty !== to) return;
      }
      const lastInviteAtFinal = seenCallInviteIds.get(inviteSeenKey);
      if (lastInviteAtFinal && Date.now() - lastInviteAtFinal < 4000) return;
      let isFirstCallInvite = false;
      if (!seenCallInviteIds.has(inviteSeenKey)) {
        if (gameRateLimited(`call:invite:${caller}`, 5, 60 * 1000)) return;
        isFirstCallInvite = true;
        const t = setTimeout(() => seenCallInviteIds.delete(inviteSeenKey), 90 * 1000);
        if (t.unref) t.unref();
      }
      // 最終送信時刻を更新する (4 秒未満再送の判定用。0541 #2)。
      seenCallInviteIds.set(inviteSeenKey, Date.now());
      // 2026-12-11 連続スイープ 2141 通話 #12: 呼び出し中の発信者→受信者を
      // メモリに記録する。発信者のクラッシュ時に切断ハンドラが受信者へ
      // call:cancelled を送るため。5秒おきの再送では初回の時刻を残す。
      const existingPendingInvite = pendingDmCallInvites.get(callId);
      // 2026-12-13 1341 #1: 既存の呼び出し記録が別ペアのものなら毒入れ
      // として着信自体を出さない (従来は記録を上書きしないだけで emit は
      // 通り、正規発信者の切断救済も潰れた)。上の callId 検証を通った
      // 正規の invite では、同じ callId の記録は必ず同じペアになる。
      if (existingPendingInvite &&
          (existingPendingInvite.from !== caller || existingPendingInvite.to !== to)) return;
      // 2141 #33: 発信者本人の invite (再送) は生存の証拠のため、
      // 切断救済タイマーが残っていれば解除する (再接続後に call:join
      // より先に invite 再送が届く場合に誤ってキャンセルしない)。
      const rescueTimer = callCancelledTimers.get(callId);
      if (rescueTimer) {
        clearTimeout(rescueTimer);
        callCancelledTimers.delete(callId);
      }
      pendingDmCallInvites.set(callId, {
        from: caller,
        to,
        createdAt: existingPendingInvite ? existingPendingInvite.createdAt : Date.now(),
      });
      if (pendingDmCallInvites.size > 1000) {
        const oldestKey = pendingDmCallInvites.keys().next().value;
        if (oldestKey && oldestKey !== callId) pendingDmCallInvites.delete(oldestKey);
      }
      // P1-7: 表示名は接続時のキャッシュを使う (イベントごとの DB クエリをやめる)。
      io.to(`user:${to}`).emit("call:incoming", { from: caller, fromName: socket.data.displayName || "通話", callId, video: !!video });
      // 2026-12-12 連続スイープ 1541 #5: タブを閉じていても気づける
      // よう Web Push でも知らせる。ミュート・DM通知なし・ブロックは
      // 上のゲートで既に弾いているため、ここでは相手へそのまま送る。
      if (isFirstCallInvite) {
        postCallPush([to], {
          title: socket.data.displayName || "通話",
          body: video ? "ビデオ通話で着信中" : "通話で着信中",
          url: `/dm/${caller}`,
          tag: `call-dm-${caller}`,
        });
      }
      } finally {
        releaseInviteLock();
      }
    });
    // 2026-12-13 連続スイープ 0541 #20: call:cancel / call:decline の共通判定。
    // 従来は記録の存在だけ見て中継していたため、応答後 (通話中) に送ると
    // 相手の通話中モーダルが落ちた。また pendingDmCallInvites.delete が
    // 検証前で、callId を知る第三者が切断救済記録だけ消せた。
    // 中継は呼び出し中 (ringing) のみ許可し、記録削除は当事者検証の後に行う。
    // 戻り値: "relay" = 中継可 / "answered" = 応答済み・終了済み (無言で捨てる。
    // cancel-failed を返すとクライアントが PATCH end で通話ログを終わらせて
    // しまうため返さない) / "invalid" = 当事者でない・検証失敗。
    async function verifyRingingCallEnd(me, to, callId, direction) {
      const record = await prisma.dMCallLog.findFirst({
        where: direction === "cancel"
          ? { id: callId, fromId: me, toId: to }
          : { id: callId, fromId: to, toId: me },
        select: { id: true, status: true, answeredAt: true, endedAt: true },
      }).catch(() => null);
      if (record) {
        const pending = pendingDmCallInvites.get(callId);
        const pendingMatches = pending &&
          ((direction === "cancel" && pending.from === me && pending.to === to) ||
           (direction === "decline" && pending.from === to && pending.to === me));
        if (record.status !== "ringing" || record.answeredAt || record.endedAt) {
          // 応答済みなら呼び出し記録は不要。当事者検証済みのため消してよい。
          if (pendingMatches) pendingDmCallInvites.delete(callId);
          // 2026-12-15 連続スイープ 0541 #16: 応答直後 (90秒以内) に
          // マイク取得失敗等で接続できず、通話部屋に2人揃っていない
          // 場合は終了を中継する。従来は中継されず発信側が60秒待ち
          // 続けた。2人揃った通話中は従来どおり中継しない
          // (call:leave が担う)。
          if (!record.endedAt && record.answeredAt &&
              Date.now() - new Date(record.answeredAt).getTime() < 90 * 1000) {
            const room = callRooms.get(callId);
            const distinctInRoom = room ? new Set(room.values()).size : 0;
            if (distinctInRoom < 2) return "relay";
          }
          return "answered";
        }
        if (pendingMatches) pendingDmCallInvites.delete(callId);
        return "relay";
      }
      // ログが無い通話はフォールバック callId の場合のみ (call:join と同じ
      // ペア検証＋通話可否)。応答済みかどうかは通話部屋と呼び出し記録で見る:
      // 2 人が部屋にいる／呼び出し記録が無い (応答時に消える) 場合は中継しない。
      if (!isFallbackCallPair(callId, me, to) || !(await canCallBetween(me, to))) return "invalid";
      // 2026-12-13 連続スイープ 2141 #52(b): フォールバック callId の
      // 未来時刻に下限が無く、未来の callId を先回りして cancel/decline
      // の墓標を立てられた。invite と同じく時計ずれ 30 秒までだけ許容する。
      const fallbackAgeMs = Date.now() - Number(callId.split("-")[2]);
      if (!Number.isFinite(fallbackAgeMs) || fallbackAgeMs < -30 * 1000) return "invalid";
      const room = callRooms.get(callId);
      const distinctInRoom = room ? new Set(room.values()).size : 0;
      if (distinctInRoom >= 2) return "answered";
      const pending = pendingDmCallInvites.get(callId);
      const pendingMatches = pending &&
        ((direction === "cancel" && pending.from === me && pending.to === to) ||
         (direction === "decline" && pending.from === to && pending.to === me));
      if (!pendingMatches) {
        // 記録が無いのは応答時削除のほか、サーバー再起動直後もありうる。
        // フォールバック callId の生成時刻が呼び出し上限 (90 秒) 内で
        // 部屋に2人いなければ、呼び出し中とみなして中継する。
        const startedAtMs = Number(callId.split("-")[2]);
        const startedAgeMs = Date.now() - startedAtMs;
        if (Number.isFinite(startedAtMs) && startedAgeMs >= -30 * 1000 && startedAgeMs < 90 * 1000) return "relay";
        return "answered";
      }
      pendingDmCallInvites.delete(callId);
      return "relay";
    }
    socket.on("call:cancel", async ({ to, callId } = {}) => {
      if (!isSocketTokenValid(socket) || !to || !callId) return;
      // 2026-11-27 入力処理 #24: callId は 128字以内 (invite と同じ)。
      if (typeof callId !== "string" || callId.length > 128) return;
      // 2026-12-09 1741 #4: callId と同じく to も型・長さガード (invite と同じ)。
      if (typeof to !== "string" || to.length > 128) return;
      const me = socket.data.userId;
      // 2026-12-04 1341 #13: call:invite／call:join と同じ 5回/分で制限する。
      // 従来は無制限で、連打のたびに DB 照会＋相手への call:cancelled 送信が走った。
      // 2026-12-14 連続スイープ 2141 次点: 本物の呼び出し中通話の終了通知は
      // 制限で無言で握り潰さない。呼び出し記録 (pendingDmCallInvites) が
      // 一致する cancel は制限対象外とし、制限に当たった分は
      // call:cancel-failed を返してクライアントの PATCH フォールバックへ
      // 回す。終了済み (墓標あり) の再送は通知済みのため無言で捨てる。
      if (endedCallInviteIds.has(callId)) return;
      const pendingCancelInvite = pendingDmCallInvites.get(callId);
      const pendingCancelMatches = pendingCancelInvite &&
        pendingCancelInvite.from === me && pendingCancelInvite.to === to;
      if (!pendingCancelMatches && gameRateLimited(`call:cancel:${me}`, 5, 60 * 1000)) {
        socket.emit("call:cancel-failed", { callId, to });
        return;
      }
      const verdict = await verifyRingingCallEnd(me, to, callId, "cancel");
      // 2026-11-24 calls-persist C-1: 検証に通らず捨てると相手の着信バナーが
      // 70秒バックストップまで残るため、発信者へ call:cancel-failed を返し
      // クライアント側が PATCH end で DMCallLog を終わらせる。応答済みの
      // 場合は返さない (0541 #20。PATCH end で通話中ログが終わってしまう)。
      if (verdict === "invalid") {
        socket.emit("call:cancel-failed", { callId, to });
        return;
      }
      // 2026-12-13 1341 #1: キャンセル確定で seen キーを消し墓標を立てる
      // (応答済み判定でも invite 再送を止める。当事者検証済みのため安全)。
      markCallInviteEnded(callId, me, to);
      if (verdict !== "relay") return;
      io.to(`user:${to}`).emit("call:cancelled", { callId });
    });
    socket.on("call:decline", async ({ to, callId } = {}) => {
      if (!isSocketTokenValid(socket) || !to || !callId) return;
      // 2026-11-27 入力処理 #24: callId は 128字以内 (invite と同じ)。
      if (typeof callId !== "string" || callId.length > 128) return;
      // 2026-12-09 1741 #4: callId と同じく to も型・長さガード (invite と同じ)。
      if (typeof to !== "string" || to.length > 128) return;
      const me = socket.data.userId;
      // 2026-12-04 1341 #13: call:cancel と同じく 5回/分で制限する。
      // 2141 次点: call:cancel と同じく、本物の呼び出しへの decline は
      // 制限対象外、制限に当たった分は call:decline-failed を返す。
      if (endedCallInviteIds.has(callId)) return;
      const pendingDeclineInvite = pendingDmCallInvites.get(callId);
      const pendingDeclineMatches = pendingDeclineInvite &&
        pendingDeclineInvite.from === to && pendingDeclineInvite.to === me;
      if (!pendingDeclineMatches && gameRateLimited(`call:decline:${me}`, 5, 60 * 1000)) {
        socket.emit("call:decline-failed", { callId, to });
        return;
      }
      const verdict = await verifyRingingCallEnd(me, to, callId, "decline");
      if (verdict === "invalid") {
        socket.emit("call:decline-failed", { callId, to });
        return;
      }
      // 2026-12-13 1341 #1: 拒否確定で seen キーを消し墓標を立てる
      // (同じ callId の再送で再び鳴らされないようにする)。
      markCallInviteEnded(callId, to, me);
      if (verdict !== "relay") return;
      io.to(`user:${to}`).emit("call:declined", { callId });
    });
    socket.on("call:join", async ({ callId } = {}) => {
      if (!isSocketTokenValid(socket) || !callId) return;
      // 2026-11-27 入力処理 #24: callId は 128字以内 (invite と同じ)。
      // join でも callId は callRooms のキー・call:join-denied のエコーに
      // 使われるため、ここでも制限する。
      if (typeof callId !== "string" || callId.length > 128) return;
      const userId = socket.data.userId;
      // 2026-12-13 連続スイープ 0541 #16: join 処理中に届く状態イベント
      // (call:video / call:audio / call:screen-share) を保留できるよう
      // 進行中として記録する。finally で必ず外し、参加できなかった
      // 場合は保留分も捨てる。
      if (!socket.data._callJoinInFlight) socket.data._callJoinInFlight = new Set();
      socket.data._callJoinInFlight.add(callId);
      // 2026-12-14 連続スイープ 1341 #2: 処理中の call:leave で取消できる
      // よう試行連番を取る (挿入直前に確認する)。
      const callJoinAttemptSeq = beginJoinAttempt(socket, "call", callId);
      try {
      // 通話部屋への参加も発信者ごとに制限する (invite と同じ 5回/分)。
      // 2026-11-19: 拒否を無言で捨てるとクライアントは「呼び出し中…」のまま
      // 60秒固まるため、call:join-denied を返してモーダルを閉じさせる。
      // 2026-11-19 通話徹底修正: 切断猶予中 (8秒) の再 join は制限の対象外にする。
      // 回線フラップで再接続を繰り返すと再 join が 5回/分に当たり、正規の復帰
      // まで拒否されて通話が切れてしまう。再 join は既に通話にいたユーザーの
      // 復帰であり、join 乱発の荒らしとは別物。猶予タイマーが残っている =
      // 直前に同じ通話から切断された証拠 (相手が残っている場合のみ仕掛かる)。
      const rejoinKey = `${callId}:${userId}`;
      // 2141 #17: 免除は初回試行で消費する (拒否されても消費)。
      const isReconnectRejoin = callPeerLeftTimers.has(rejoinKey) &&
        !callRejoinExemptionUsed.has(rejoinKey);
      if (isReconnectRejoin) callRejoinExemptionUsed.add(rejoinKey);
      if (!isReconnectRejoin && gameRateLimited(`call:join:${userId}`, 5, 60 * 1000)) {
        socket.emit("call:join-denied", { callId, reason: "rate-limited" });
        return;
      }
      // 当事者以外はシグナリング部屋に入れない。DMCallLog がある通話は
      // ログの from/to かつ応答前・通話中 (ringing/completed) のときだけ許可する。
      // ログが無い通話は startOutgoingCall のフォールバック callId の場合のみで、
      // callId に埋め込まれたペアの一方が自分で、もう一方がフレンド (ブロック無し)
      // のときだけ許可する。予測可能なフォールバック id を他人が推測して入るのを防ぐ。
      const log = await prisma.dMCallLog.findFirst({ where: { id: callId }, select: { fromId: true, toId: true, status: true, endedAt: true, startedAt: true, answeredAt: true } }).catch(() => null);
      let otherPartyId = null;
      if (log) {
        if (log.fromId !== userId && log.toId !== userId) {
          socket.emit("call:join-denied", { callId, reason: "denied" });
          return;
        }
        // 2026-11-23 1341 #2: 終了済み (endedAt あり) の通話には再入室できない。
        // PATCH end は status を completed のまま endedAt を立てるため、
        // status だけでは終了済みと分からず、相手が部屋に残っていると終了した
        // 通話が復活した。
        if (log.endedAt) {
          socket.emit("call:join-denied", { callId, reason: "ended" });
          return;
        }
        if (log.status !== "ringing" && log.status !== "completed") {
          socket.emit("call:join-denied", { callId, reason: "ended" });
          return;
        }
        otherPartyId = log.fromId === userId ? log.toId : log.fromId;
        // 2026-12-13 連続スイープ 0541 #30: ログがある通話でも、ブロック・
        // フレンド解除後は入室できないようにする (従来はフォールバック
        // 経路だけ canCallBetween を見ていた)。
        if (!(await canCallBetween(userId, otherPartyId))) {
          socket.emit("call:join-denied", { callId, reason: "denied" });
          return;
        }
        // 古い通話への入室を弾く: 呼び出し上限 (90 秒) を過ぎた ringing と、
        // 相手が部屋にいないまま 24 時間過ぎた completed は終了扱い
        // (相手が部屋にいる長電話の再接続は通す)。
        const peerInRoom = callRooms.get(callId)
          ? Array.from(callRooms.get(callId).values()).includes(otherPartyId)
          : false;
        if (log.status === "ringing" && log.startedAt &&
            Date.now() - new Date(log.startedAt).getTime() > 90 * 1000) {
          socket.emit("call:join-denied", { callId, reason: "ended" });
          return;
        }
        if (log.status === "completed" && !peerInRoom && log.answeredAt &&
            Date.now() - new Date(log.answeredAt).getTime() > 24 * 60 * 60 * 1000) {
          socket.emit("call:join-denied", { callId, reason: "ended" });
          return;
        }
      } else {
        const pair = parseFallbackCallId(callId);
        if (!pair) {
          socket.emit("call:join-denied", { callId, reason: "denied" });
          return;
        }
        if (pair.a !== userId && pair.b !== userId) {
          socket.emit("call:join-denied", { callId, reason: "denied" });
          return;
        }
        const other = pair.a === userId ? pair.b : pair.a;
        otherPartyId = other;
        if (!(await canCallBetween(userId, other))) {
          socket.emit("call:join-denied", { callId, reason: "denied" });
          return;
        }
        // 0541 #30: フォールバック callId の生成時刻が呼び出し上限を過ぎ、
        // 相手も部屋にいなければ古い通話として弾く (進行中は相手が在室)。
        const fallbackStartedAtMs = Number(callId.split("-")[2]);
        const fallbackPeerInRoom = callRooms.get(callId)
          ? Array.from(callRooms.get(callId).values()).includes(other)
          : false;
        // 2141 #52(b): 未来時刻も invite と同じ 30 秒制限で弾く。
        if (Number.isFinite(fallbackStartedAtMs) &&
            Date.now() - fallbackStartedAtMs < -30 * 1000) {
          socket.emit("call:join-denied", { callId, reason: "ended" });
          return;
        }
        if (!fallbackPeerInRoom && !activeFallbackCallIds.has(callId) &&
            Number.isFinite(fallbackStartedAtMs) &&
            Date.now() - fallbackStartedAtMs > 90 * 1000) {
          socket.emit("call:join-denied", { callId, reason: "ended" });
          return;
        }
      }
      // 2026-12-13 連続スイープ 0541 #8: ボイス参加の最終確認〜挿入と
      // 同じユーザー単位ロックを取り、DM通話とボイスの同時参加レースを
      // 直列化する。ロック内でもブロック／フレンド関係を再確認する。
      const releaseCallJoinLock = await acquireVoiceUserLock(userId);
      try {
      // 2026-12-13 連続スイープ 2141 #8: ロック待ち間に終了した通話へ
      // 入室できないよう、ロック内でログを再取得し終了墓標も弾く。
      // 従来は初期段のログ判定だけで、キャンセル＋PATCH end や decline
      // 割り込みで終了・拒否済みの通話へ入れた。応答確定でも墓標は立つ
      // ため、completed (未終了)／応答済みフォールバックの再入室は通す。
      {
        const freshLog = await prisma.dMCallLog.findFirst({
          where: { id: callId },
          select: { fromId: true, toId: true, status: true, endedAt: true, startedAt: true, answeredAt: true },
        }).catch(() => null);
        if (log && !freshLog) {
          socket.emit("call:join-denied", { callId, reason: "ended" });
          return;
        }
        if (freshLog) {
          if (freshLog.fromId !== userId && freshLog.toId !== userId) {
            socket.emit("call:join-denied", { callId, reason: "denied" });
            return;
          }
          otherPartyId = freshLog.fromId === userId ? freshLog.toId : freshLog.fromId;
          const freshPeerInRoom = callRooms.get(callId)
            ? Array.from(callRooms.get(callId).values()).includes(otherPartyId)
            : false;
          if (freshLog.endedAt ||
              (freshLog.status !== "ringing" && freshLog.status !== "completed") ||
              (freshLog.status === "ringing" && endedCallInviteIds.has(callId)) ||
              (freshLog.status === "ringing" && freshLog.startedAt &&
               Date.now() - new Date(freshLog.startedAt).getTime() > 90 * 1000) ||
              (freshLog.status === "completed" && !freshPeerInRoom && freshLog.answeredAt &&
               Date.now() - new Date(freshLog.answeredAt).getTime() > 24 * 60 * 60 * 1000)) {
            socket.emit("call:join-denied", { callId, reason: "ended" });
            return;
          }
        } else if (endedCallInviteIds.has(callId) && !activeFallbackCallIds.has(callId)) {
          socket.emit("call:join-denied", { callId, reason: "ended" });
          return;
        }
      }
      if (otherPartyId && !(await canCallBetween(userId, otherPartyId))) {
        socket.emit("call:join-denied", { callId, reason: "denied" });
        return;
      }
      // 2026-12-13 1341 #2: ロック待ち・DB 待ちの間に切断していたら
      // 部屋へ挿入しない (切断ハンドラは挿入前だと掃除できず、ゴースト
      // 参加者が残って本人のボイス参加・発信を塞ぎ続けた)。
      if (!socket.connected) return;
      // 2026-12-14 連続スイープ 1341 #2: 処理中に call:leave が来ていたら
      // 挿入しない (退出したはずのゴースト参加を防ぐ。クライアントは
      // 既に退出済みのため join-denied は送らない)。
      if (isJoinAttemptCancelled(socket, "call", callId, callJoinAttemptSeq)) return;
      // 2026-12-11 連続スイープ 0541 通話 #5: 別タブでボイスチャンネルに
      // 入ったまま DM通話に応答すると両方のマイクが生きる。voice:join の
      // DM通話中ガード（callRooms 走査）の逆方向。参加者がいずれかの
      // ボイス部屋（voiceRooms）か、別の DM通話（この callId 以外の
      // callRooms）にいれば拒否する。同じ callId への再 join・置き換えは
      // 下の既存処理が扱うため対象外。findActiveDmCall は使わない
      // （別件の着信中リングも拾ってしまい、応答自体を弾くため）。
      // 2141 #35: 切断猶予中の本人のボイスゴーストは無視する。
      if (isUserInVoiceRoom(userId)) {
        socket.emit("call:join-denied", { callId, reason: "voice-active" });
        return;
      }
      for (const [otherCallId, room] of callRooms.entries()) {
        if (otherCallId === callId) continue;
        for (const uid of room.values()) {
          if (uid === userId) {
            socket.emit("call:join-denied", { callId, reason: "dm-call-active" });
            return;
          }
        }
      }
      // 2026-11-21-2141-server #3 (DM通話側): 同じユーザーが同じ通話に
      // 2つのソケットで入るのを防ぐ。置き換え方式 (voice:join と同じ理由:
      // 拒否方式だと正規の再接続 — 旧ソケットの切断検知より先に新ソケットの
      // join が届くレース — まで弾いてしまうため)。旧ソケットを部屋から
      // 外し、join-denied (reason: replaced) を送る。旧ソケットへ
      // call:peer-left を送ると相手のモーダルが閉じてしまうため送らない
      // (新ソケットの call:peer-joined で相手は PC を張り直す)。
      // 旧ソケットのクライアントは join-denied で handleEnd → endCall し、
      // P2P のゴースト通話 (旧タブのマイク・カメラ) も閉じる。
      const existingCallRoom = callRooms.get(callId);
      if (existingCallRoom) {
        for (const [sid, uid] of Array.from(existingCallRoom.entries())) {
          if (uid === userId && sid !== socket.id) {
            existingCallRoom.delete(sid);
            const oldSocket = io.sockets.sockets.get(sid);
            if (oldSocket) {
              // 2026-12-13 1341 #29: 置き換えられた旧ソケットを call: 部屋
              // からも外す (従来は状態配信を受け続けていた。ボイス側と同型)。
              oldSocket.leave(`call:${callId}`);
              oldSocket.emit("call:join-denied", { callId, reason: "replaced" });
            }
          }
        }
      }
      socket.join(`call:${callId}`);
      if (!callRooms.has(callId)) callRooms.set(callId, new Map());
      callRooms.get(callId).set(socket.id, userId);
      // 2026-11-19 13:41 #2: 切断猶予中に同じユーザーが再 join したら、
      // 保留中の call:peer-left タイマーを解除する (再接続で通話が復帰する)。
      // これが無いと再接続直後に遅れて peer-left が届き通話が切れてしまう。
      const pendingPeerLeftKey = `${callId}:${userId}`;
      const pendingPeerLeftTimer = callPeerLeftTimers.get(pendingPeerLeftKey);
      if (pendingPeerLeftTimer) {
        clearTimeout(pendingPeerLeftTimer);
        callPeerLeftTimers.delete(pendingPeerLeftKey);
      }
      callRejoinExemptionUsed.delete(pendingPeerLeftKey);
      // 2141 #34: 再入室したらフォールバック記録の掃除タイマーを解除する。
      cancelActiveFallbackCleanup(callId);
      // 2026-12-11 連続スイープ 2141 通話 #12: 切断救済の
      // call:cancelled 猶予タイマーは発信者本人の再 join でのみ解除する。
      // 2026-12-13 連続スイープ 2141 #33: 従来は受信者の join でも解除
      // され、発信者クラッシュ後に応答した受信者が一人で待ち続けた。
      const pendingCancelledTimer = callCancelledTimers.get(callId);
      if (pendingCancelledTimer &&
          pendingDmCallInvites.get(callId)?.from === userId) {
        clearTimeout(pendingCancelledTimer);
        callCancelledTimers.delete(callId);
      }
      // 応答済み（2人目が参加）なら呼び出し記録は不要になる。
      if (callRooms.get(callId) && new Set(callRooms.get(callId).values()).size >= 2) {
        pendingDmCallInvites.delete(callId);
        // 2026-12-13 1341 #1: 応答確定で invite 再送を止める。
        markCallInviteEnded(callId, userId, otherPartyId);
        if (parseFallbackCallId(callId)) activeFallbackCallIds.set(callId, Date.now());
      }
      socket.to(`call:${callId}`).emit("call:peer-joined", { socketId: socket.id, userId });
      // 0541 #16: join 処理中に保留した状態イベントを挿入後に中継する
      // (再接続直後のカメラ／画面共有／ミュート状態が届くように)。
      const pendingCallState = socket.data._pendingCallState?.get(callId);
      if (pendingCallState) {
        socket.data._pendingCallState.delete(callId);
        if (pendingCallState.video !== undefined) {
          socket.to(`call:${callId}`).emit("call:video", { callId, video: pendingCallState.video, fromSocketId: socket.id, userId });
        }
        if (pendingCallState.audio !== undefined) {
          socket.to(`call:${callId}`).emit("call:audio", { callId, audio: pendingCallState.audio, fromSocketId: socket.id, userId });
        }
        if (pendingCallState.screenSharing !== undefined) {
          socket.to(`call:${callId}`).emit("call:screen-share", { fromSocketId: socket.id, screenSharing: pendingCallState.screenSharing, userId });
        }
      }
      } finally {
        releaseCallJoinLock();
      }
      } finally {
        socket.data._callJoinInFlight?.delete(callId);
        finishJoinAttempt(socket, "call", callId, callJoinAttemptSeq);
        if (!callRooms.get(callId)?.has(socket.id)) {
          socket.data._pendingCallState?.delete(callId);
        }
      }
    });
    socket.on("call:signal", ({ callId, targetSocketId, signal } = {}) => {
      // 2026-12-14 連続スイープ 0941 #16: ID型・長さガード (call:leave と同じ)。
      if (!isSocketTokenValid(socket) || typeof callId !== "string" || !callId || callId.length > 128 || typeof targetSocketId !== "string" || !targetSocketId || targetSocketId.length > 128) return;
      const room = callRooms.get(callId);
      if (!room?.has(socket.id) || !room.has(targetSocketId)) return;
      if (!isSignalRelayAllowed(signal, "call", socket.id, targetSocketId)) return;
      io.to(targetSocketId).emit("call:signal", { fromSocketId: socket.id, signal, userId: socket.data.userId });
    });
    // 2026-11-22 05:41 #16: DM通話の画面共有状態の明示シグナル。
    // 従来は受信側が ontrack のトラック ID をヒューリスティックで見分けていたため、
    // 相手がカメラOFFで開始してから画面共有すると画面トラックが「カメラ」と
    // 記録され、後で本物のカメラをONにすると逆に画面共有と誤読された。
    // 送信側が toggleScreenShare 時に状態を送り、サーバーは call:signal と
    // 同じく通話部屋の在籍者へだけ中継する (部屋外への漏れなし)。
    socket.on("call:screen-share", ({ callId, screenSharing } = {}) => {
      // 0941 #16: ID型・長さガード。
      if (!isSocketTokenValid(socket) || typeof callId !== "string" || !callId || callId.length > 128 || typeof screenSharing !== "boolean") return;
      const room = callRooms.get(callId);
      if (!room?.has(socket.id)) {
        // 0541 #16: join 処理中なら保留して挿入後に中継する。
        stashPendingCallState(socket, callId, { screenSharing });
        return;
      }
      // 2026-12-04 1341 #13: 連打で相手への中継が洪水にならないよう 200ms
      // 窓で間引く (voice:toggle-video 等と同じ)。
      // 2026-12-13 0541 #30: OFF も同じ窓で間引く (従来は OFF 無制限で
      // 相手へ洪水にできた)。弾いた分は trailing で最新状態を送るため
      // 止めた共有が残り続けることはない。
      // 2026-12-07 blitz J班 #16: 弾いた分は捨てっぱなしにしない。
      // voice 側の trailing と同じく 200ms 後に最新状態を1回だけ送り直す
      // (scheduleTrailingCallSignal)。即時送信が走った時点で最新状態は
      // 送り済みのため、保留中の trailing は取り消す。
      const now = Date.now();
      if (now - (socket.data._lastCallScreenShareAt || 0) < 200) {
        scheduleTrailingCallSignal(socket, "screen-share", callId, { screenSharing });
        return;
      }
      socket.data._lastCallScreenShareAt = now;
      cancelTrailingCallSignal(socket, "screen-share");
      socket.to(`call:${callId}`).emit("call:screen-share", { fromSocketId: socket.id, screenSharing, userId: socket.data.userId });
    });
    // 2026-11-24 0541 #13 (サーバー側のみ): DM通話のカメラON/OFF状態通知。
    // call:screen-share と同じ方式で通話部屋の在籍者へだけ中継する。
    // クライアント側 (toggleVideo の送信・受信時のアバター表示切替) は
    // C班が実装する。ペイロードは { callId, video: boolean } に
    // 識別用の fromSocketId / userId を付けた形。
    socket.on("call:video", ({ callId, video } = {}) => {
      // 0941 #16: ID型・長さガード。
      if (!isSocketTokenValid(socket) || typeof callId !== "string" || !callId || callId.length > 128 || typeof video !== "boolean") return;
      const room = callRooms.get(callId);
      if (!room?.has(socket.id)) {
        stashPendingCallState(socket, callId, { video });
        return;
      }
      // 2026-12-04 1341 #13: call:screen-share と同じく 200ms 窓で間引く。
      // 2026-12-13 0541 #30: OFF も間引く (trailing で最新状態を送る)。
      // 2026-12-07 blitz J班 #16: 弾いた分は 200ms 後に最新状態を1回だけ
      // 送り直す (scheduleTrailingCallSignal。call:screen-share と同じ)。
      const now = Date.now();
      if (now - (socket.data._lastCallVideoAt || 0) < 200) {
        scheduleTrailingCallSignal(socket, "video", callId, { callId, video });
        return;
      }
      socket.data._lastCallVideoAt = now;
      cancelTrailingCallSignal(socket, "video");
      socket.to(`call:${callId}`).emit("call:video", { callId, video, fromSocketId: socket.id, userId: socket.data.userId });
    });
    // 2026-11-29 2141 #16 (サーバー側のみ): DM通話のミュート／ミュート解除状態通知。
    // call:video と同じ方式で通話部屋の在籍者へだけ中継する (部屋外への漏れなし)。
    // 従来は toggleAudio がローカルのトラックだけを切り替え、相手にミュート状態が
    // 伝わらなかった。クライアント側 (toggleAudio の送信・受信時の
    // remoteAudioEnabled 状態とリモートタイルのマイクオフ表示) は C班が実装する。
    // ペイロードは { callId, audio: boolean } に識別用の fromSocketId / userId
    // を付けた形 (call:video と同じ)。
    socket.on("call:audio", ({ callId, audio } = {}) => {
      // 0941 #16: ID型・長さガード。
      if (!isSocketTokenValid(socket) || typeof callId !== "string" || !callId || callId.length > 128 || typeof audio !== "boolean") return;
      const room = callRooms.get(callId);
      if (!room?.has(socket.id)) {
        stashPendingCallState(socket, callId, { audio });
        return;
      }
      // 2026-12-04 1341 #13: call:screen-share と同じく 200ms 窓で間引く。
      // 2026-12-13 0541 #30: ミュート (OFF) も間引く。最初の OFF は窓外
      // なら即通し、連打分は trailing で最新状態を送るため、ミュート
      // 表示の遅れは最大 200ms に収まる。
      // 2026-12-07 blitz J班 #16: 弾いた分は 200ms 後に最新状態を1回だけ
      // 送り直す (scheduleTrailingCallSignal。call:screen-share と同じ)。
      const now = Date.now();
      if (now - (socket.data._lastCallAudioAt || 0) < 200) {
        scheduleTrailingCallSignal(socket, "audio", callId, { callId, audio });
        return;
      }
      socket.data._lastCallAudioAt = now;
      cancelTrailingCallSignal(socket, "audio");
      socket.to(`call:${callId}`).emit("call:audio", { callId, audio, fromSocketId: socket.id, userId: socket.data.userId });
    });
    socket.on("call:leave", ({ callId } = {}) => {
      // 2026-12-07 blitz J班 #16: 保留中の trailing 再送は通話を抜ける
      // 時点で取り消す (抜けた後の部屋へ遅れて状態が届くのを防ぐ。
      // タイマー側の部屋在籍チェックが第二の防壁)。
      cancelAllTrailingCallSignals(socket);
      // 2026-12-13 ソケット監査 #15: トークン再確認＋callId 128字上限
      // (call:join 等と同じ)＋レート制限 (30回/分。発信・参加が
      // 5回/分のため通常の退出では当たらない)。
      if (!isSocketTokenValid(socket)) return;
      if (typeof callId !== "string" || !callId || callId.length > 128) return;
      // 2026-12-14 連続スイープ 1341 #2: call:join 処理中なら取消意図を
      // 記録する (未挿入のまま下の除去だけでは後から挿入されてしまう)。
      markJoinAttemptCancelled(socket, "call", callId);
      // 2026-12-13 連続スイープ 2141 #42: 退出の除去はレート制限で
      // 握り潰さない。従来は偽 leave 30回で本物の退出が捨てられ部屋に
      // 残留した。peer-left は実際に在室していた場合のみ送るため、
      // 連打しても配信は増幅しない。
      socket.leave(`call:${callId}`);
      const room = callRooms.get(callId);
      // B1 (2026-11-21 01:41 #7): 通話にいない送信者の peer-left は送らない。
      // callId さえ分かれば他人の通話を切れてしまうため (フォールバック通話の
      // callId は [userIds] + 時刻で推測可能)。room にいる = 参加中の証拠。
      const wasInRoom = !!room?.has(socket.id);
      if (room) {
        room.delete(socket.id);
        if (room.size === 0) {
          callRooms.delete(callId);
          scheduleActiveFallbackCleanup(callId);
          // 2026-12-13 1341 #1: 部屋が空になったら通話終了として
          // seen キーを消し墓標を立てる (invite 再送で復活させない)。
          if (wasInRoom) markCallInviteEnded(callId, socket.data.userId, null);
          // 2026-12-11 連続スイープ 2141 通話 #12: 発信者が呼び出し中に
          // 抜けた場合、呼び出し記録も消す（切断救済の誤発火防止）。
          // call:cancel 経路では既に消えているため、ここは保険。
          // 2026-12-14 連続スイープ 2141 次点: 記録を無言で消すだけだと、
          // call:cancel がレート制限で落ちた場合に受信者の着信が
          // バックストップまで残る。呼び出し中の発信者の退出は
          // キャンセルとして受信者へ即通知してから記録を消す。
          const pendingInvite = pendingDmCallInvites.get(callId);
          if (pendingInvite?.from === socket.data.userId) {
            pendingDmCallInvites.delete(callId);
            if (wasInRoom && Date.now() - pendingInvite.createdAt <= 90 * 1000) {
              io.to(`user:${pendingInvite.to}`).emit("call:cancelled", { callId });
            }
          }
        }
      }
      if (!wasInRoom) return;
      // C-P0-1: 以前は socketId だけを送っており、CallModal が読む callId が
      // 無かったため「相手が切っても自分のモーダルが閉じない」不具合があった。
      // socketId は useWebRTCCall が PeerConnection の特定に使うため残す。
      socket.to(`call:${callId}`).emit("call:peer-left", { socketId: socket.id, callId });
    });

    socket.on("voice:subscribe", async ({ channelIds } = {}) => {
      if (!isSocketTokenValid(socket)) return;
      // 2026-12-07 blitz J班 #18: 購読の連打で 200件分の逐次 DB 権限チェックが
      // 洪水になるのを防ぐ (10回/分。サーバー画面の表示・再接続時の再購読は
      // この頻度に収まる)。制限に当たった分は無言で捨てる (購読は冪等で、
      // 次の画面表示・再接続で送り直されるため)。
      if (gameRateLimited(`voice:subscribe:${socket.data.userId}`, 10, 60 * 1000)) return;
      // C2 (2026-11-19): 配列に上限を付ける。無制限だと数万件の ID を
      // 1 回で送られ、1 件ごとに DB 権限チェックを逐次 await してしまう。
      // presence:subscribe と同じ考え方 (あちらは 2000 件)。
      // 購読は通常サーバー内のチャンネル数程度なので 200 で十分。
      // 2026-12-13 連続スイープ 0541 #30: 重複 ID・長大 ID で DB 照会と
      // 配信を増幅できないよう、型・長さ (128 字) で絞って重複を除く。
      // 既に購読済みの部屋は権限チェックも配信もしない (冪等な再送)。
      // 2026-12-13 連続スイープ 2141 #52(e): 先に slice してから
      // filter/Set 化する (従来は数十万件の全要素を処理してから切った)。
      const ids = Array.isArray(channelIds)
        ? [...new Set(channelIds.slice(0, 200).filter((id) => typeof id === "string" && id && id.length <= 128))]
        : [];
      // 2026-12-14 連続スイープ 1341 #2: 全 ID 分の試行連番をループ前に
      // 取る。逐次処理中に後ろの ID へ unsubscribe が来ても取消を記録
      // できるようにするため (挿入直前に確認する)。
      const subscribeAttemptSeqs = new Map(
        ids.map((id) => [id, beginJoinAttempt(socket, "voice-subscribe", id)]),
      );
      for (const channelId of ids) {
        if (socket.rooms.has(`voice-list:${channelId}`)) continue;
        // 2141 #5: subscribe 処理中として登録し、権限再確認・削除
        // 追い出しの候補に含める。
        registerVoiceAccessInFlight(channelId, socket.data.userId);
        // 在席の購読も参加と同じ権限チェックが必要。チェック無しで join すると
        // 非公開ボイスに誰がいるか (参加者一覧・マイク/カメラ状態) が漏れる。
        // グループ通話 (group:<groupId>) はグループのメンバーシップで判定する
        // (voice:join と同じ分岐)。
        // 0541 #1/#8: 確認〜購読を追い出しと同じロックで直列化する。
        const releaseSubscribeLock = await acquireVoiceUserLock(socket.data.userId);
        try {
          const allowed = channelId.startsWith("group:")
            ? await canJoinGroup(socket.data.userId, channelId.slice(6))
            : await canJoinChannel(socket.data.userId, channelId);
          if (!allowed) continue;
          // 2141 #6: 削除済みチャンネルへは購読しない (墓標を最終確認)。
          if (!channelId.startsWith("group:") && deletedVoiceChannels.has(channelId)) continue;
          // 2026-12-13 1341 #2: DB 待ちの間に切断していたら購読部屋へ
          // 入れない (ゴースト購読防止。join 系と同型)。
          if (!socket.connected) break;
          // 2026-12-14 連続スイープ 1341 #2: 処理中に unsubscribe が
          // 来ていたら購読部屋へ入れない (解除したはずの購読の復活防止)。
          if (isJoinAttemptCancelled(socket, "voice-subscribe", channelId, subscribeAttemptSeqs.get(channelId))) continue;
          socket.join(`voice-list:${channelId}`);
          // 2026-12-13 1341 #14: 初期状態は購読者本人にだけ返す。従来は
          // broadcastVoiceState で voice: / voice-list: 両部屋全員へ配信し、
          // 購読→解除→再購読のサイクルで全体配信を増幅できた。
          const subscribeRoom = voiceRooms.get(channelId);
          let subscribeParticipants = subscribeRoom
            ? Array.from(subscribeRoom.values()).map(publicVoiceParticipant)
            : [];
          // 2141 #1: グループ通話の初期一覧もブロック相手を除外する
          // (DBエラー時は本人分だけ＝実質空の fail-closed)。
          if (channelId.startsWith("group:") && subscribeParticipants.length > 0) {
            const blockedIds = await blockedUserIdsFor(socket.data.userId);
            subscribeParticipants = subscribeParticipants.filter(
              (p) => p.userId === socket.data.userId ||
                (blockedIds !== null && !blockedIds.has(p.userId)),
            );
          }
          socket.emit("voice:state", {
            channelId,
            participants: subscribeParticipants,
          });
        } catch (err) {
          // 2026-12-14 連続スイープ 2141 #13: DB例外時は購読させず
          // (fail-closed)、残りのチャンネルの購読処理は続ける。
          process.stderr.write(`[error] voice:subscribe failed: ${err instanceof Error ? err.message : String(err)}\n`);
        } finally {
          releaseSubscribeLock();
          unregisterVoiceAccessInFlight(channelId, socket.data.userId);
        }
      }
      for (const [id, seq] of subscribeAttemptSeqs) {
        finishJoinAttempt(socket, "voice-subscribe", id, seq);
      }
    });
    socket.on("voice:unsubscribe", ({ channelIds } = {}) => {
      // 2026-12-13 ソケット監査 #15: 兄弟 voice:subscribe と同じく
      // トークン再確認＋レート制限 (30回/分。購読解除は画面遷移の
      // たびに起きるため subscribe の 10回/分より緩める)。
      if (!isSocketTokenValid(socket)) return;
      // 2026-12-13 連続スイープ 2141 #42: 購読解除はレート制限で
      // 握り潰さない (偽 unsubscribe で本物の解除が捨てられ購読漏れが
      // 残った)。除去のみで配信は無いため連打でも増幅しない。
      // C2 (2026-11-19): subscribe と同じく 200 件で切る。
      // 0541 #30: subscribe と同じ型・長さ・重複除去。
      // 2141 #52(e): 先に slice してから filter/Set 化する。
      const ids = Array.isArray(channelIds)
        ? [...new Set(channelIds.slice(0, 200).filter((id) => typeof id === "string" && id && id.length <= 128))]
        : [];
      // 2026-12-14 連続スイープ 1341 #2: subscribe 処理中なら取消意図も
      // 記録する (未挿入のまま leave だけでは後から購読が復活する)。
      ids.forEach((channelId) => {
        markJoinAttemptCancelled(socket, "voice-subscribe", channelId);
        socket.leave(`voice-list:${channelId}`);
      });
    });

    socket.on("voice:join", async ({ channelId, name, video, audio = true, displayName, avatarUrl, screenSharing, deafened } = {}) => {
      // 2026-11-21-2141-server #15: ペイロードの video / screenSharing /
      // deafened は申告値のため保存・配信しない (初期値 false、toggle 系
      // イベントでだけ true になる)。ここでは受け取るだけで使わない。
      if (!isSocketTokenValid(socket) || !channelId) return;
      // 2026-12-08 連続スイープ 0941 #3: join:channel と同じ型・長さガード。
      // 従来は truthy チェックだけで、非文字列の channelId が下の
      // startsWith("group:") で throw した (再接続免除の Map キーにもなる前)。
      if (typeof channelId !== "string" || channelId.length > 128) return;
      // 2026-12-16 連続スイープ 2141 通話 #1: モデレーター切断の
      // クールダウン中は即時再参加できない (挿入直前にも再確認する)。
      {
        const cooldownUntil = voiceModerationCooldownUntil(channelId, socket.data.userId);
        if (cooldownUntil > Date.now()) {
          socket.emit("voice:join-denied", { channelId, reason: "moderation-cooldown", cooldownUntil: new Date(cooldownUntil).toISOString() });
          return;
        }
      }
      // 2026-12-13 連続スイープ 0541 #16: join 処理中に届く toggle 系を
      // 保留できるよう進行中として記録する。finally で必ず外し、参加
      // できなかった場合は保留分も捨てる。
      if (!socket.data._voiceJoinInFlight) socket.data._voiceJoinInFlight = new Set();
      socket.data._voiceJoinInFlight.add(channelId);
      // 2026-12-14 連続スイープ 1341 #2: 処理中の voice:leave で取消
      // できるよう試行連番を取る (挿入直前に確認する)。
      const voiceJoinAttemptSeq = beginJoinAttempt(socket, "voice", channelId);
      // 2141 #5/#6: 権限再確認・削除追い出しの候補に含めるため登録する。
      registerVoiceAccessInFlight(channelId, socket.data.userId);
      try {
      // 2026-12-07 blitz J班 #18: 参加の連打で DB 問い合わせ (canJoinChannel／
      // canJoinGroup、findActiveDmCall、チャンネル・ユーザー・発言可否) ＋
      // 全員へのブロードキャストが洪水になるのを防ぐ (call:join と同じ 5回/分)。
      // DB 問い合わせの前に弾く。制限に当たった場合は voice:join-denied
      // (reason: rate-limited) を返し、クライアントの参加待ちを解く
      // (無言で捨てると 5秒待ちの末に参加した扱いになるため)。
      // ただし切断猶予中の再接続は免除する (call:join の再参加免除と同型)。
      // 2026-12-13 連続スイープ 0541 #19: 免除は切断猶予タイマー
      // (voicePeerLeftTimers) が残る初回 join だけにする。従来は同一
      // ソケット再送・在室中の別タブ置き換え・切断後 30 秒内の再参加が
      // 毎回免除され、参加・退出・置き換えを無制限に繰り返せた。
      // 成功時は猶予記録を消すため免除は消費される (挿入部で削除)。
      {
        const joinUserId = socket.data.userId;
        // 2141 #17: 免除は初回試行で消費する (拒否されても消費)。
        const rejoinTimerKey = `${channelId}:${joinUserId}`;
        const isRejoin = voicePeerLeftTimers.has(rejoinTimerKey) &&
          !voiceRejoinExemptionUsed.has(rejoinTimerKey);
        if (isRejoin) voiceRejoinExemptionUsed.add(rejoinTimerKey);
        if (!isRejoin && gameRateLimited(`voice:join:${joinUserId}`, 5, 60 * 1000)) {
          socket.emit("voice:join-denied", { channelId, reason: "rate-limited" });
          return;
        }
      }
      // グループ通話 (B-32): group:<groupId> はチャンネルではなくグループ会話の
      // 音声ルーム。参加チェックはグループのメンバーシップで行う。
      const isGroupCall = channelId.startsWith("group:");
      if (isGroupCall) {
        if (!(await canJoinGroup(socket.data.userId, channelId.slice(6)))) {
          // 2026-11-19: 無言で return するとクライアントは joined=true のまま
          // 参加者0人の空ルーム表示になり「誰も見えない」不具合に見えるため、
          // 拒否を明示してクライアントに抜けさせる (onJoinDenied が処理する)。
          socket.emit("voice:join-denied", { channelId, reason: "denied" });
          return;
        }
      } else if (!(await canJoinChannel(socket.data.userId, channelId))) {
        socket.emit("voice:join-denied", { channelId, reason: "denied" });
        return;
      }
      const userId = socket.data.userId;
      // 2026-11-24 0541 #12: DM通話中に別タブからボイスチャンネルへ参加
      // できてマイクが二重に生きるのを防ぐ。同一タブ内のガード
      // (VoiceCallContext の dmCallActive) は別タブに届かないため、
      // サーバー側で発信者の未終了DM通話 (ringing／endedAt無しの
      // completed) を確認して拒否する。DB ログが無いフォールバック通話
      // は callRooms の在籍でも見る (call:invite と同じ)。
      if (await findActiveDmCall(userId, null)) {
        socket.emit("voice:join-denied", { channelId, reason: "dm-call-active" });
        return;
      }
      for (const callRoom of callRooms.values()) {
        for (const uid of callRoom.values()) {
          if (uid === userId) {
            socket.emit("voice:join-denied", { channelId, reason: "dm-call-active" });
            return;
          }
        }
      }
      // F3: タイムアウト中はそのサーバーのボイスに参加できない。
      // (テキスト投稿は既にチャンネル側で制限されていたが、ボイスは無制限だった)
      const voiceChannel = await prisma.channel.findUnique({
        where: { id: channelId },
        select: { serverId: true, userLimit: true, type: true },
      }).catch(() => null);
      // 2026-11-22 05:41 #14: voice:join は voice / stage 型のチャンネルだけ許可する。
      // 従来は type を確認せず、テキストチャンネル ID でも幽霊ボイスルームが
      // 開けて voice:state が voice-list:<textChannelId> へ配信された。
      // group: ルームはチャンネル行が無いため対象外 (voiceChannel が null のまま)。
      if (voiceChannel && voiceChannel.type !== "voice" && voiceChannel.type !== "stage") {
        socket.emit("voice:join-denied", { channelId, reason: "denied" });
        return;
      }
      if (voiceChannel) {
        const voiceMember = await prisma.serverMember.findUnique({
          where: { userId_serverId: { userId, serverId: voiceChannel.serverId } },
          select: { timeoutUntil: true },
        }).catch(() => null);
        if (voiceMember?.timeoutUntil && new Date(voiceMember.timeoutUntil) > new Date()) {
          socket.emit("voice:join-denied", { channelId, reason: "timeout", timeoutUntil: voiceMember.timeoutUntil });
          return;
        }
        // B-39: 人数制限。同じユーザーの再参加は数えない。
        // 2026-12-15 連続スイープ 0541 #18: 0 (制限なし)・50・99 の
        // 既存設定も実効上限25人にクランプする (P2P メッシュ破綻防止。
        // グループ通話の GROUP_VOICE_USER_LIMIT と同値)。
        {
          const effectiveUserLimit = voiceChannel.userLimit > 0
            ? Math.min(voiceChannel.userLimit, GROUP_VOICE_USER_LIMIT)
            : GROUP_VOICE_USER_LIMIT;
          const room = voiceRooms.get(channelId);
          const distinctUsers = room ? new Set(Array.from(room.values()).map((p) => p.userId)) : new Set();
          if (!distinctUsers.has(userId) && distinctUsers.size >= effectiveUserLimit) {
            socket.emit("voice:join-denied", { channelId, reason: "full", userLimit: effectiveUserLimit });
            return;
          }
        }
      }
      // 2026-11-21-2141-server #4: group: ルームにはチャンネル行が無い
      // ため上の userLimit チェックが丸ごとスキップされていた。
      // グループ通話にも上限 25 人を設ける (B-39 と同じ数え方で、
      // 同じユーザーの再参加は数えない)。
      if (isGroupCall) {
        const groupRoom = voiceRooms.get(channelId);
        const groupDistinctUsers = groupRoom ? new Set(Array.from(groupRoom.values()).map((p) => p.userId)) : new Set();
        if (!groupDistinctUsers.has(userId) && groupDistinctUsers.size >= GROUP_VOICE_USER_LIMIT) {
          socket.emit("voice:join-denied", { channelId, reason: "full", userLimit: GROUP_VOICE_USER_LIMIT });
          return;
        }
      }
      const actor = await prisma.user.findUnique({ where: { id: userId }, select: { username: true, displayName: true, avatarUrl: true } });
      const resolvedName = actor?.username || "user";
      const resolvedDisplayName = actor?.displayName || resolvedName;
      const resolvedAvatarUrl = actor?.avatarUrl || null;
      // 2026-12-13 連続スイープ 0541 #8: 権限チェックと挿入の間の TOCTOU
      // 対策。ここから挿入まではユーザー単位ロックを取り (追い出し・
      // DM通話参加と直列化)、挿入直前にメンバーシップ・タイムアウト・
      // DM通話中を再確認する。DB 待ちの間にキック・タイムアウト・
      // チャンネル削除・権限剥奪が完了していても挿入されない。
      const releaseVoiceJoinLock = await acquireVoiceUserLock(userId);
      try {
      {
        const stillAllowed = !deletedVoiceChannels.has(channelId) && (isGroupCall
          ? await canJoinGroup(userId, channelId.slice(6))
          : await canJoinChannel(userId, channelId));
        if (!stillAllowed) {
          socket.emit("voice:join-denied", { channelId, reason: "denied" });
          return;
        }
        // 2141 通話 #1: ロック待ち・DB待ちの間に切断モデレーションが
        // 入っていたら挿入しない (早期チェックだけでは競合で抜ける)。
        {
          const cooldownUntil = voiceModerationCooldownUntil(channelId, userId);
          if (cooldownUntil > Date.now()) {
            socket.emit("voice:join-denied", { channelId, reason: "moderation-cooldown", cooldownUntil: new Date(cooldownUntil).toISOString() });
            return;
          }
        }
        // 2026-12-14 連続スイープ 2141 #1: グループ通話はブロック関係
        // (双方向) の参加者が既にいたら参加させない。理由は汎用の
        // denied にし、誰とブロック関係かは明かさない。DBエラー時
        // (null) も fail-closed で拒否する。
        if (isGroupCall) {
          const blockedConflict = await groupCallHasBlockedPeer(userId, channelId);
          if (blockedConflict !== false) {
            socket.emit("voice:join-denied", { channelId, reason: "denied" });
            return;
          }
        }
        if (voiceChannel) {
          const freshChannel = await prisma.channel.findUnique({
            where: { id: channelId },
            select: { serverId: true, type: true },
          }).catch(() => null);
          if (!freshChannel || (freshChannel.type !== "voice" && freshChannel.type !== "stage")) {
            socket.emit("voice:join-denied", { channelId, reason: "denied" });
            return;
          }
          const freshMember = await prisma.serverMember.findUnique({
            where: { userId_serverId: { userId, serverId: freshChannel.serverId } },
            select: { timeoutUntil: true },
          }).catch(() => null);
          if (!freshMember) {
            socket.emit("voice:join-denied", { channelId, reason: "denied" });
            return;
          }
          if (freshMember.timeoutUntil && new Date(freshMember.timeoutUntil) > new Date()) {
            socket.emit("voice:join-denied", { channelId, reason: "timeout", timeoutUntil: freshMember.timeoutUntil });
            return;
          }
        }
        if (await findActiveDmCall(userId, null)) {
          socket.emit("voice:join-denied", { channelId, reason: "dm-call-active" });
          return;
        }
        for (const callRoom of callRooms.values()) {
          for (const uid of callRoom.values()) {
            if (uid === userId) {
              socket.emit("voice:join-denied", { channelId, reason: "dm-call-active" });
              return;
            }
          }
        }
        // 2141 #3: フォールバック通話の呼び出し記録 (pending) も見る。
        // invite は caller ロックを保持するため、invite 処理中に挿入が
        // 先行することはなく、invite 完了後はここで弾ける。
        for (const pendingInvite of pendingDmCallInvites.values()) {
          if (Date.now() - pendingInvite.createdAt > 90 * 1000) continue;
          if (pendingInvite.from === userId || pendingInvite.to === userId) {
            socket.emit("voice:join-denied", { channelId, reason: "dm-call-active" });
            return;
          }
        }
        // 2141 通話 #6: Fighterアリーナ通話中もマイク二重を防ぐ
        // (fighter 側 join の他通話チェックと対)。
        for (const arenaRoom of fighterArenaVoiceRooms.values()) {
          for (const [arenaSid, arenaPeer] of arenaRoom.entries()) {
            if (arenaPeer.userId === userId && io.sockets.sockets.get(arenaSid)?.connected) {
              socket.emit("voice:join-denied", { channelId, reason: "in-other-call" });
              return;
            }
          }
        }
      }
      // 日次 2026-11-18 #1: ステージの聴衆は参加時からミュート (audio=true で
      // 参加されてもサーバー側で false にする)。発言可否は audio-level 用に
      // ソケットへ記録しておく (昇格・降格時は次の toggle-audio で更新)。
      // 2026-12-13 連続スイープ 2141 #36: 最終人数判定は最新の
      // userLimit で、置き換え・旧チャンネル退出より前に行う。従来は
      // ロック前の古い userLimit で判定し、満員拒否でも既存の参加場所を
      // 失った。チャンネル実在・型もここで再取得する (#6)。
      let canSpeak;
      let finalUserLimit = GROUP_VOICE_USER_LIMIT;
      if (isGroupCall) {
        canSpeak = await canSpeakInVoiceChannel(userId, channelId);
      } else {
        const [speakResult, freshFinalChannel] = await Promise.all([
          canSpeakInVoiceChannel(userId, channelId),
          prisma.channel.findUnique({
            where: { id: channelId },
            select: { userLimit: true, type: true },
          }).catch(() => null),
        ]);
        canSpeak = speakResult;
        if (!freshFinalChannel ||
            (freshFinalChannel.type !== "voice" && freshFinalChannel.type !== "stage")) {
          socket.emit("voice:join-denied", { channelId, reason: "denied" });
          return;
        }
        // 0541 #18: 最終判定でも実効上限25人にクランプする。
        finalUserLimit = freshFinalChannel.userLimit > 0
          ? Math.min(freshFinalChannel.userLimit, GROUP_VOICE_USER_LIMIT)
          : GROUP_VOICE_USER_LIMIT;
      }
      // 2026-12-13 1341 #2: ロック待ち・DB 待ちの間に切断していたら
      // 挿入しない (切断ハンドラは voiceChannelId 代入前だと掃除できず、
      // ゴーストが userLimit を占有し続けた)。ここから挿入までは
      // await が無いため、この確認で足りる。
      if (!socket.connected) return;
      // 2026-12-14 連続スイープ 1341 #2: 処理中に voice:leave が来て
      // いたら挿入しない (退出したはずのゴースト参加・userLimit 占有・
      // 在室ガードによるブロックを防ぐ。クライアントは既に退出済みの
      // ため join-denied は送らない。置き換え・他チャンネル追い出しも
      // この確認より後なので、別タブの在室も壊さない)。
      if (isJoinAttemptCancelled(socket, "voice", channelId, voiceJoinAttemptSeq)) return;
      // 2141 #6: 削除墓標を挿入直前 (同期区間) で再確認する。
      if (!isGroupCall && deletedVoiceChannels.has(channelId)) {
        socket.emit("voice:join-denied", { channelId, reason: "denied" });
        return;
      }
      // 2141 #36: 最終人数判定。拒否時は既存の参加場所を一切触らない。
      if (finalUserLimit > 0) {
        const roomNow = voiceRooms.get(channelId);
        const distinctNow = roomNow
          ? new Set(Array.from(roomNow.values()).map((p) => p.userId))
          : new Set();
        if (!distinctNow.has(userId) && distinctNow.size >= finalUserLimit) {
          socket.emit("voice:join-denied", { channelId, reason: "full", userLimit: finalUserLimit });
          return;
        }
      }
      socket.data.voiceCanSpeak = canSpeak;
      // 2141 通話 #1: サーバーミュート中は再参加しても音声 OFF で入る。
      const joinedAudio = audio !== false && canSpeak && !isVoiceServerMuted(channelId, userId);
      // 2026-11-21-2141-server #3: 同じユーザーの2重参加を防ぐ。
      // 置き換え方式: 旧ソケットを部屋から外し、新ソケットを入れる。
      // 拒否方式だと正規の再接続 (旧ソケットの切断検知より先に新ソケットの
      // join が届くレース) まで弾いて通話が復帰しなくなるため。
      // 2タブ同時参加の場合は後から来たタブが生き残る。旧ソケットへは
      // voice:peer-left を送り (他参加者が古いピアを外せるようにする)、
      // voice:join-denied (reason: replaced) を送る (既存クライアントの
      // onJoinDenied がマイク／カメラを止めて抜ける)。
      // キック時の追い出し (realtimeNotify.ts の pushGroupMemberRemoved)
      // と同じく voiceChannelId を消し、後の disconnect 掃除が二重に
      // peer-left を送らないようにする。
      const prevVoiceRoom = voiceRooms.get(channelId);
      // 2026-12-14 連続スイープ 1341 #28: 「空→1人目」判定用の在籍
      // ユーザー数は置き換えで旧ソケットを消す前に数える。従来は消した
      // 後で数えていたため、1人グループ通話中の別タブ再参加 (置き換え) が
      // 「空→1人目」になり、60秒超で開始通知＋Push が再送された。
      const distinctUsersBeforeJoin = prevVoiceRoom
        ? new Set(Array.from(prevVoiceRoom.values()).map((p) => p.userId)).size
        : 0;
      if (prevVoiceRoom) {
        for (const [sid, p] of Array.from(prevVoiceRoom.entries())) {
          if (p.userId === userId && sid !== socket.id) {
            prevVoiceRoom.delete(sid);
            const oldSocket = io.sockets.sockets.get(sid);
            if (oldSocket) {
              oldSocket.leave(`voice:${channelId}`);
              if (oldSocket.data) oldSocket.data.voiceChannelId = null;
              oldSocket.emit("voice:join-denied", { channelId, reason: "replaced" });
            }
            io.to(`voice:${channelId}`).emit("voice:peer-left", { socketId: sid });
          }
        }
      }
      // 2026-11-23 1341 #3: 別チャンネルへの移動時は旧チャンネルから抜ける。
      // 従来は voiceChannelId を上書きするだけで、旧チャンネルの voiceRooms
      // エントリと voice:<old> ルームが残り、ゴースト参加者になった (切断
      // ハンドラも最新の voiceChannelId しか掃除しないため再起動まで消えない)。
      // 同じチャンネルへの再参加は上の置き換え処理が担うため、異なる場合のみ。
      const prevVoiceChannelId = socket.data.voiceChannelId;
      if (prevVoiceChannelId && prevVoiceChannelId !== channelId) {
        const prevRoom = voiceRooms.get(prevVoiceChannelId);
        if (prevRoom) {
          prevRoom.delete(socket.id);
          if (prevRoom.size === 0) voiceRooms.delete(prevVoiceChannelId);
        }
        socket.leave(`voice:${prevVoiceChannelId}`);
        socket.to(`voice:${prevVoiceChannelId}`).emit("voice:peer-left", { socketId: socket.id });
        broadcastVoiceState(prevVoiceChannelId);
        broadcastGroupCallState(prevVoiceChannelId);
      }
      socket.join(`voice:${channelId}`);
      socket.data.voiceChannelId = channelId;
      if (!voiceRooms.has(channelId)) voiceRooms.set(channelId, new Map());
      // 2141 #36: 人数判定は置き換え前の同期区間で済んでいるため、
      // ここでの再判定は不要 (判定から挿入まで await が無い)。
      // 2026-12-13 連続スイープ 0541 #17: 別タブ・切断猶予ゴースト含め、
      // 他チャンネルのボイス部屋に残る同一ユーザーを追い出す (従来は
      // 同一ソケットの旧チャンネル退出しか無く、複数ボイス同時参加できた)。
      evictUserFromOtherVoiceChannels(userId, channelId, socket.id);
      // 2026-12-07 blitz J班 #20: 「空→1人目」かでグループ通話の開始
      // 通知の発火を判定する。人数は置き換え前の distinct ユーザー数
      // (distinctUsersBeforeJoin。1341 #28) を使う。
      const wasEmptyBeforeJoin = distinctUsersBeforeJoin === 0;
      // 2026-12-09 日次 #8: 猶予内の再 voice:join で切断タイマーを取り消す
      // (DM通話の call:join 側の解除と同型。タイマー発火前に戻れば
      // voice:peer-left は送られず、他参加者には何も見えない)。
      {
        const pendingTimerKey = `${channelId}:${userId}`;
        const pendingTimer = voicePeerLeftTimers.get(pendingTimerKey);
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          voicePeerLeftTimers.delete(pendingTimerKey);
        }
        // 0541 #19: 成功時に猶予記録を消し、再接続免除を消費する。
        // 他チャンネル分の記録も消す (免除の使い回し防止)。
        for (const graceKey of Array.from(voiceRejoinGrace.keys())) {
          if (graceKey.endsWith(`:${userId}`)) voiceRejoinGrace.delete(graceKey);
        }
        voiceRejoinExemptionUsed.delete(pendingTimerKey);
      }
      voiceRooms.get(channelId).set(socket.id, {
        socketId: socket.id,
        userId,
        name: resolvedName,
        displayName: resolvedDisplayName,
        avatarUrl: resolvedAvatarUrl,
        // 2026-11-21-2141-server #15: join 時の video / screenSharing /
        // deafened 申告は信じない。初期値は全て false とし、実際にトラックを
        // 取得・開始したときにクライアントが送る voice:toggle-video /
        // voice:toggle-screenshare / voice:toggle-deafen だけを正とする
        // (toggle 系は getUserMedia / getDisplayMedia 成功後・ユーザー操作時に
        // 送られるため、join ペイロードの無条件の申告より実態に近い)。
        // 旧: 再接続の再送で送られた申告値を採用していた (11-20 05:41 #3 の
        // 修正)。そのため再接続時はクライアント側で join 直後に現在の状態を
        // toggle で送り直す必要がある (クライアント・フォローアップ要)。
        // なお悪意ある toggle 申告まではサーバー側だけでは防げない
        // (完全な検証には SDP の映像 m-line 検査が必要)。
        video: false,
        audio: joinedAudio,
        screenSharing: false,
        deafened: false,
        // 2141 #2: 受信側が非スピーカーのトラックを破棄できるよう
        // 発言可否を参加者情報にも載せる (昇格・降格時に同期する)。
        canSpeak,
        // 2141 #1: 同時 join 競合の分離判定用 (公開情報には出さない)。
        _joinedAt: Date.now(),
      });
      // 2026-12-07 連続スイープ 0541 #8: グループ通話への参加を記録する
      // (終了時に参加しなかったメンバーを特定するため。開始通知が
      // 60秒スロットルで抑制された通話でも、ここで進行中の記録を作る)。
      if (isGroupCall) {
        const entry = ensureGroupCallInProgress(channelId.slice(6), { userId, name: resolvedName, displayName: resolvedDisplayName });
        entry.participants.add(userId);
      }
      // 0541 #16: join 処理中に保留した toggle 系を挿入直後に適用する
      // (再接続直後のカメラ／画面共有／ミュート／デフン状態を反映)。
      // 発言不可 (ステージ聴衆・タイムアウト) の場合は ON 系を通さない。
      const joinedParticipant = voiceRooms.get(channelId)?.get(socket.id);
      const pendingVoiceState = socket.data._pendingVoiceState?.get(channelId);
      if (joinedParticipant && pendingVoiceState) {
        socket.data._pendingVoiceState.delete(channelId);
        if (pendingVoiceState.video !== undefined) joinedParticipant.video = !!pendingVoiceState.video && canSpeak;
        if (pendingVoiceState.screenSharing !== undefined) joinedParticipant.screenSharing = !!pendingVoiceState.screenSharing && canSpeak;
        if (pendingVoiceState.audio !== undefined) joinedParticipant.audio = !!pendingVoiceState.audio && canSpeak && !isVoiceServerMuted(channelId, userId);
        if (pendingVoiceState.deafened !== undefined) joinedParticipant.deafened = !!pendingVoiceState.deafened;
        if (!joinedParticipant.audio) joinedParticipant.speakingLevel = 0;
      }
      socket.to(`voice:${channelId}`).emit("voice:peer-joined", {
        socketId: socket.id,
        userId,
        name: resolvedName,
        displayName: resolvedDisplayName,
        avatarUrl: resolvedAvatarUrl,
        video: joinedParticipant?.video || false,
        audio: joinedParticipant ? joinedParticipant.audio : joinedAudio,
        screenSharing: joinedParticipant?.screenSharing || false,
        deafened: joinedParticipant?.deafened || false,
        canSpeak,
      });
      broadcastVoiceState(channelId);
      broadcastGroupCallState(channelId);
      // 2141 通話 #1: サーバーミュート中に再参加した本人へ状態を知らせる
      // (クライアントがマイクを閉じ音声トランシーバーを recvonly にする)。
      {
        const mutedUntil = voiceServerMuteUntil(channelId, userId);
        if (mutedUntil > Date.now()) {
          socket.emit("voice:moderation", { channelId, action: "mute", mutedUntil: new Date(mutedUntil).toISOString() });
        }
      }
      // 2141 #1: 同時 join の競合でブロック相手と同席してしまった場合は
      // 後から入った側を分離する (挿入前の確認だけでは両者が空部屋を
      // 見て同時に入るケースを塞げない。メディアは voice:signal 側の
      // 双方向確認でも止まる)。
      if (isGroupCall) {
        void (async () => {
          const conflict = await groupCallHasBlockedPeer(userId, channelId, {
            onlyEarlierPeers: true,
            socketId: socket.id,
          });
          if (conflict === true) {
            evictUserFromVoiceChannel(userId, channelId, { reason: "blocked" });
          }
        })().catch(() => {});
      }
      // 2026-12-07 blitz J班 #20: グループ通話の開始 (空→1人目) を、
      // グループ画面を開いていないメンバーにも知らせる。join 自体を遅らせない
      // よう非同期で走らせ、失敗は notifyGroupCallStarted 内で握りつぶす。
      if (isGroupCall && wasEmptyBeforeJoin) {
        notifyGroupCallStarted(channelId, { userId, name: resolvedName, displayName: resolvedDisplayName, avatarUrl: resolvedAvatarUrl });
      }
      } finally {
        releaseVoiceJoinLock();
      }
      } catch (err) {
        // 2026-12-14 連続スイープ 2141 #13: DB例外時は join-denied を
        // 返して fail-closed にする。従来は無応答で、クライアントが
        // 5秒待ちの末に参加した扱いになっていた。挿入済みなら
        // 拒否を送らない (参加確定後の配信例外で蹴らない)。
        process.stderr.write(`[error] voice:join failed: ${err instanceof Error ? err.message : String(err)}\n`);
        if (socket.connected && !voiceRooms.get(channelId)?.has(socket.id)) {
          socket.emit("voice:join-denied", { channelId, reason: "denied" });
        }
      } finally {
        socket.data._voiceJoinInFlight?.delete(channelId);
        finishJoinAttempt(socket, "voice", channelId, voiceJoinAttemptSeq);
        unregisterVoiceAccessInFlight(channelId, socket.data.userId);
        if (!voiceRooms.get(channelId)?.has(socket.id)) {
          socket.data._pendingVoiceState?.delete(channelId);
        }
      }
    });
    socket.on("voice:signal", async ({ channelId, targetSocketId, signal } = {}) => {
      // 2026-12-14 連続スイープ 0941 #16: ID型・長さガード (voice:leave と同じ)。
      if (!isSocketTokenValid(socket) || typeof channelId !== "string" || !channelId || channelId.length > 128 || typeof targetSocketId !== "string" || !targetSocketId || targetSocketId.length > 128 || !signal) return;
      const room = voiceRooms.get(channelId);
      if (!room?.has(socket.id) || !room.has(targetSocketId)) return;
      if (!isSignalRelayAllowed(signal, "voice", socket.id, targetSocketId)) return;
      // 2026-12-14 連続スイープ 2141 #1/#2: offer/answer の中継前に
      // (a) グループ通話では送信者と宛先のブロック関係 (双方向) を、
      // (b) 非スピーカー (ステージ聴衆・タイムアウト中) では SDP の
      // direction が recvonly/inactive のみであることを確認する。
      // 2026-12-16 連続スイープ 2141 通話 #2: ブロック確認はサーバー
      // ボイスにも広げ、candidate も含める (従来はサーバーボイスで
      // ブロック相手と P2P が張られ映像・画面共有・IP候補が渡った)。
      // ブロック判定は宛先ごとに5秒キャッシュする
      // (候補連打で DB を叩かない。通話中ブロックはクライアント側の
      // PC 破棄とこの中継停止で止まる)。
      {
        const sender0 = room.get(socket.id);
        const target0 = room.get(targetSocketId);
        if (sender0 && target0 && sender0.userId !== target0.userId) {
          const now = Date.now();
          let cache = socket.data._groupSignalBlockCache?.get(targetSocketId);
          if (!cache || cache.targetUserId !== target0.userId || now - cache.at > 5000) {
            const blocked = await isBlockedPair(sender0.userId, target0.userId);
            cache = { targetUserId: target0.userId, blocked, at: now };
            if (!socket.data._groupSignalBlockCache) socket.data._groupSignalBlockCache = new Map();
            if (socket.data._groupSignalBlockCache.size > 64) socket.data._groupSignalBlockCache.clear();
            socket.data._groupSignalBlockCache.set(targetSocketId, cache);
            const roomNow = voiceRooms.get(channelId);
            if (!roomNow?.has(socket.id) || !roomNow.has(targetSocketId)) return;
          }
          if (cache.blocked) return;
        }
      }
      if (signal.type === "offer" || signal.type === "answer") {
        const sender = room.get(socket.id);
        const canSpeak = typeof socket.data.voiceCanSpeak === "boolean"
          ? socket.data.voiceCanSpeak
          : sender?.canSpeak;
        if (canSpeak === false && !sdpDirectionsAllowReceiveOnly(signal)) return;
        // 2141 通話 #1: サーバーミュート中は音声送信方向の SDP を中継
        // しない (改変クライアントがマイクを開いても届かない)。
        if (isVoiceServerMuted(channelId, socket.data.userId) && !sdpAudioReceiveOnly(signal)) return;
        // #9: offer/answer でも参加資格を再確認し、剥奪済みなら追い出す。
        if (sender && !(await voiceAccessStillAllowed(sender, socket.data.userId, channelId))) {
          evictUserFromVoiceChannel(socket.data.userId, channelId, { reason: "removed" });
          return;
        }
        const roomAfterAccess = voiceRooms.get(channelId);
        if (!roomAfterAccess?.has(socket.id) || !roomAfterAccess.has(targetSocketId)) return;
      }
      io.to(targetSocketId).emit("voice:signal", { fromSocketId: socket.id, signal });
    });
    socket.on("voice:toggle-video", async ({ channelId, video } = {}) => {
      // 0541 #30: トークン失効後・退出後の遅延配信を防ぐ。
      // 0941 #16: ID型・長さガード (Map照会・保留stashより前)。
      if (!isSocketTokenValid(socket) || typeof channelId !== "string" || !channelId || channelId.length > 128) return;
      const room = voiceRooms.get(channelId);
      if (!room?.has(socket.id)) {
        // 0541 #16: join 処理中なら保留して挿入後に適用する。
        stashPendingVoiceState(socket, channelId, { video: !!video });
        return;
      }
      {
        const participant = room.get(socket.id);
        // 2026-12-11 連続スイープ 0141 #10: 200ms スロットルに弾かれる分は
        // canSpeak の DB 検索をしない (連打が DB クエリ連打になっていた)。
        // 前回確認した canSpeak (socket.data.voiceCanSpeak) を使い、最新値は
        // participant に書き戻すため trailing 送信で流れる。通る分は従来通り
        // fresh に確認する (join 時のキャッシュは昇格・降格で古くなるため
        // ここでは使わない、という 0541 #1 の方針を維持)。
        // 2026-11-23 0541 #1: ステージの聴衆はカメラを出せない。OFF にする
        // 分は通す (降格時に残った映像を消せるように)。
        // 2026-12-14 連続スイープ 1341 #24: 参加者単位の連番。非スロットル
        // 側の DB await 中に来た後続トグル (スロットル側が即書き込み) より
        // 古い試行は、await 復帰後に書き込み・配信・trailing 取消をしない。
        participant._toggleSeqVideo = (participant._toggleSeqVideo || 0) + 1;
        const toggleSeq = participant._toggleSeqVideo;
        const now = Date.now();
        const throttled = now - Math.max(participant._lastToggleVideoAt || 0, participant._lastToggleAnyAt || 0) < 200;
        // 2026-12-13 ソケット監査 #3: スロットル時刻は canSpeak の await
        // より前に確定させる。従来は await の後に書いていたため、await 中に
        // 届いた並行連打が全て「スロットル外」として素通りし、DB 検索と
        // ブロードキャストが連打分だけ走った。
        if (!throttled) { participant._lastToggleVideoAt = now; participant._lastToggleAnyAt = now; }
        // 2026-12-13 連続スイープ 2141 #7: canSpeak の await 前に
        // 発言可否キャッシュを控える。await 中にステージ降格の再計算
        // (recheckServerVoiceAccess) や stage.ts の降格同期がキャッシュを
        // 書き換えていたら、古い DB 判定ではなく最新のキャッシュを正と
        // し、降格後に発言 ON が上書き復活しないようにする。
        const canSpeakCacheBefore = socket.data.voiceCanSpeak;
        let canSpeak = throttled
          ? socket.data.voiceCanSpeak !== false
          : await canSpeakCached(participant, socket.data.userId, channelId);
        // await の間に退出・追い出しされていたら書かない・送らない。
        if (voiceRooms.get(channelId)?.get(socket.id) !== participant) return;
        // 1341 #24: await 中に新しいトグルが来ていたら古い値を書かない
        // (後続の OFF が先行 ON に上書きされ、trailing も取り消されていた)。
        if (participant._toggleSeqVideo !== toggleSeq) return;
        if (!throttled && socket.data.voiceCanSpeak !== canSpeakCacheBefore) {
          canSpeak = socket.data.voiceCanSpeak !== false;
        }
        // #9: 非スロットル toggle で参加資格を再確認し、剥奪済みなら追い出す。
        if (!throttled && !(await voiceAccessStillAllowed(participant, socket.data.userId, channelId))) {
          evictUserFromVoiceChannel(socket.data.userId, channelId, { reason: "removed" });
          return;
        }
        if (voiceRooms.get(channelId)?.get(socket.id) !== participant) return;
        socket.data.voiceCanSpeak = canSpeak;
        participant.canSpeak = canSpeak;
        participant._canSpeakCacheValue = canSpeak;
        participant._canSpeakCacheAt = Date.now();
        participant.video = !!video && canSpeak;
        // B1 (2026-11-21 01:41 #13): 連打で全状態ブロードキャストが洪水に
        // なるため 200ms 窓で間引く。最新値は participant に書き戻し済みの
        // ため、次の broadcastVoiceState で流れる (audio-level と同じ考え方)。
        // 2026-11-24 0541 #14: 弾いた分は捨てっぱなしにしない。200ms 後の
        // trailing broadcastVoiceState を1回だけ送る (チャンネルごとに
        // タイマーは1つ。無音の部屋では次の送信が無いため古い表示が残る)。
        if (throttled) {
          scheduleTrailingBroadcastVoiceState(channelId);
          return;
        }
        cancelTrailingBroadcastVoiceState(channelId);
        broadcastVoiceState(channelId);
      }
    });
    socket.on("voice:toggle-audio", async ({ channelId, audio } = {}) => {
      // 0941 #16: ID型・長さガード。
      if (!isSocketTokenValid(socket) || typeof channelId !== "string" || !channelId || channelId.length > 128) return;
      const room = voiceRooms.get(channelId);
      if (!room?.has(socket.id)) {
        stashPendingVoiceState(socket, channelId, { audio: !!audio });
        return;
      }
      {
        const participant = room.get(socket.id);
        // 2026-12-11 連続スイープ 0141 #10: toggle-video と同じく、200ms
        // スロットルに弾かれる分は canSpeak の DB 検索をしない。前回確認した
        // canSpeak (socket.data.voiceCanSpeak) を使う。通る分は従来通り
        // fresh に確認する (昇格・降格の反映を遅らせない)。
        // 日次 2026-11-18 #1: ステージの聴衆はサーバー側でミュートを強制する。
        // クライアント側の強制ミュートは PTT (Vキー) 経路では audioEnabled が
        // 変わらないため発火せず、すり抜けていた。強制した結果はそのまま
        // 全員へ配信し、クライアントの表示もミュートに揃える。
        // 2026-12-14 連続スイープ 1341 #24: toggle-video と同じ連番方式。
        participant._toggleSeqAudio = (participant._toggleSeqAudio || 0) + 1;
        const toggleSeq = participant._toggleSeqAudio;
        const now = Date.now();
        const throttled = now - Math.max(participant._lastToggleAudioAt || 0, participant._lastToggleAnyAt || 0) < 200;
        // 2026-12-13 ソケット監査 #3: スロットル時刻は canSpeak の await
        // より前に確定させる。従来は await の後に書いていたため、await 中に
        // 届いた並行連打が全て「スロットル外」として素通りし、DB 検索と
        // ブロードキャストが連打分だけ走った。
        if (!throttled) { participant._lastToggleAudioAt = now; participant._lastToggleAnyAt = now; }
        // 2026-12-13 連続スイープ 2141 #7: canSpeak の await 前に
        // 発言可否キャッシュを控える。await 中にステージ降格の再計算
        // (recheckServerVoiceAccess) や stage.ts の降格同期がキャッシュを
        // 書き換えていたら、古い DB 判定ではなく最新のキャッシュを正と
        // し、降格後に発言 ON が上書き復活しないようにする。
        const canSpeakCacheBefore = socket.data.voiceCanSpeak;
        let canSpeak = throttled
          ? socket.data.voiceCanSpeak !== false
          : await canSpeakCached(participant, socket.data.userId, channelId);
        if (voiceRooms.get(channelId)?.get(socket.id) !== participant) return;
        // 1341 #24: await 中に新しいトグルが来ていたら古い値を書かない。
        if (participant._toggleSeqAudio !== toggleSeq) return;
        if (!throttled && socket.data.voiceCanSpeak !== canSpeakCacheBefore) {
          canSpeak = socket.data.voiceCanSpeak !== false;
        }
        // #9: 非スロットル toggle で参加資格を再確認し、剥奪済みなら追い出す。
        if (!throttled && !(await voiceAccessStillAllowed(participant, socket.data.userId, channelId))) {
          evictUserFromVoiceChannel(socket.data.userId, channelId, { reason: "removed" });
          return;
        }
        if (voiceRooms.get(channelId)?.get(socket.id) !== participant) return;
        socket.data.voiceCanSpeak = canSpeak;
        participant.canSpeak = canSpeak;
        participant._canSpeakCacheValue = canSpeak;
        participant._canSpeakCacheAt = Date.now();
        // 2141 通話 #1: サーバーミュート中は自己解除できない。
        const nextAudio = !!audio && canSpeak && !isVoiceServerMuted(channelId, socket.data.userId);
        participant.audio = nextAudio;
        if (!nextAudio) {
          // 2026-11-23 2141 #3: ミュートした人の speakingLevel が room に
          // 残ったままだと、voice:audio-level が audio=false で早期 return
          // するため 0 に戻らず、後から参加した人に発言リングが付いたまま
          // 見える。ここで 0 にして即送る (解除時は次の audio-level で更新される)。
          participant.speakingLevel = 0;
        }
        // 2026-12-10 連続スイープ 1341 通話 #11: toggle-video／
        // toggle-screenshare／toggle-deafen と同じく 200ms 窓で間引く。
        // 最新値は participant に書き戻し済みのため、次の broadcastVoiceState
        // で流れる。弾いた分は 200ms 後の trailing 送信を1回だけ送る。
        // (間引かれた分の voice:audio-changed も trailing の voice:state で
        // 補完される。ミュート時の level 0 送出も同じく trailing まで遅れる。)
        if (throttled) {
          scheduleTrailingBroadcastVoiceState(channelId);
          return;
        }
        cancelTrailingBroadcastVoiceState(channelId);
        if (!nextAudio) {
          io.to(`voice:${channelId}`).emit("voice:audio-level", { socketId: socket.id, userId: participant.userId, level: 0 });
          io.to(`voice-list:${channelId}`).emit("voice:audio-level", { socketId: socket.id, userId: participant.userId, level: 0 });
        }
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
    socket.on("voice:audio-level", async ({ channelId, level } = {}) => {
      // 0941 #16: ID型・長さガード。
      if (!isSocketTokenValid(socket) || typeof channelId !== "string" || !channelId || channelId.length > 128) return;
      const clamped = Math.min(1, Math.max(0, Number(level) || 0));
      const room = voiceRooms.get(channelId);
      if (!room?.has(socket.id)) return;
      const participant = room.get(socket.id);
      if (participant.audio === false) return; // ミュート中は喋っていても反映しない
      // 2141 通話 #1: サーバーミュート中はレベルも流さない。
      if (isVoiceServerMuted(channelId, socket.data.userId)) return;
      // 日次 2026-11-18 #1: ステージの聴衆のレベルは送らない。join 時に記録した
      // 発言可否を見る (DB 問い合わせなし。昇格・降格時は次の toggle-audio で更新)。
      if (socket.data.voiceCanSpeak === false) return;
      // 日次 2026-11-24 #2 (b): タイムアウトは参加後に付くことがあるため、
      // join 時のキャッシュだけでは通話中のタイムアウトを止められない。
      // 5 秒に 1 回だけ DB で確認し、タイムアウト中ならレベルを流さず
      // ミュートへ落とす (追い出し本体は (a) の evict が担い、ここは
      // 追い出しが何らかの理由で届かなかった場合のバックストップ)。
      // グループ通話 (group:...) にはチャンネル行が無く対象外。
      {
        const checkNow = Date.now();
        if (!socket.data._lastVoiceTimeoutCheckAt || checkNow - socket.data._lastVoiceTimeoutCheckAt > 5000) {
          socket.data._lastVoiceTimeoutCheckAt = checkNow;
          const timedOutChannel = await prisma.channel.findUnique({
            where: { id: channelId },
            select: { serverId: true },
          }).catch(() => null);
          if (timedOutChannel?.serverId && (await isTimedOutInServer(socket.data.userId, timedOutChannel.serverId))) {
            socket.data.voiceCanSpeak = false;
            participant.canSpeak = false;
            participant._canSpeakCacheValue = false;
            participant._canSpeakCacheAt = Date.now();
            participant.audio = false;
            participant.speakingLevel = 0;
            io.to(`voice:${channelId}`).emit("voice:audio-level", { socketId: socket.id, userId: participant.userId, level: 0 });
            io.to(`voice-list:${channelId}`).emit("voice:audio-level", { socketId: socket.id, userId: participant.userId, level: 0 });
            io.to(`voice:${channelId}`).emit("voice:audio-changed", { socketId: socket.id, userId: participant.userId, audio: false });
            broadcastVoiceState(channelId);
            return;
          }
        }
      }
      // await (タイムアウト確認) の間に退出・追い出しされていたら送らない。
      if (voiceRooms.get(channelId)?.get(socket.id) !== participant) return;
      // 2141 #7: await 中に降格・強制ミュートされていたらレベルを
      // 書き戻さない (発言リングの復活防止)。
      if (participant.audio === false || socket.data.voiceCanSpeak === false) {
        participant.speakingLevel = 0;
        return;
      }
      // room の参加者情報にも書き戻しておき、次の voice:state ブロードキャストでもこの値が流れるようにする。
      // そうしないと「ボイスチャンネルには参加していないがメンバー一覧を見ている人」のリストで、
      // speakingLevel が常に0になり、枠が緑に光らない。
      participant.speakingLevel = clamped;
      const now = Date.now();
      const sinceLast = now - (participant._lastAudioLevelAt || 0);
      // 2026-12-13 連続スイープ 0141 #6: level 0 も間引き対象にする。
      // 従来は clamped > 0 のときだけ 200ms 間引きしていたため、level 0
      // の連打で voice: / voice-list: の2ルームへ無制限にブロードキャスト
      // できた。発話→無音の遷移 (前回送信が 0 でない) だけ即通し、0 の
      // 連続は 200ms 間引く。
      const prevSentLevel = participant._lastAudioLevelSent;
      if (sinceLast < 200 && !(clamped === 0 && prevSentLevel !== 0)) return; // 5/s を超える分は転送しない (最新値は speakingLevel に残る)
      participant._lastAudioLevelAt = now;
      participant._lastAudioLevelSent = clamped;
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
      // 2141 #44: 全体状態配信はチャンネル単位で最大 5回/秒に集約する。
      // 間引いた分は trailing で最新状態を 1回だけ送る。
      const lastChannelBroadcastAt = voiceAudioLevelBroadcastAt.get(channelId) || 0;
      if (now - lastChannelBroadcastAt >= 200) {
        voiceAudioLevelBroadcastAt.set(channelId, now);
        cancelTrailingBroadcastVoiceState(channelId);
        broadcastVoiceState(channelId);
      } else {
        scheduleTrailingBroadcastVoiceState(channelId);
      }
    });
    socket.on("voice:toggle-screenshare", async ({ channelId, screenSharing } = {}) => {
      // 0941 #16: ID型・長さガード。
      if (!isSocketTokenValid(socket) || typeof channelId !== "string" || !channelId || channelId.length > 128) return;
      const room = voiceRooms.get(channelId);
      if (!room?.has(socket.id)) {
        stashPendingVoiceState(socket, channelId, { screenSharing: !!screenSharing });
        return;
      }
      {
        const participant = room.get(socket.id);
        // 2026-12-11 連続スイープ 0141 #10: toggle-video と同じく、200ms
        // スロットルに弾かれる分は canSpeak の DB 検索をしない。前回確認した
        // canSpeak (socket.data.voiceCanSpeak) を使う。通る分は従来通り
        // fresh に確認する (昇格・降格の反映を遅らせない)。
        // 2026-11-23 0541 #1: ステージの聴衆は画面共有も出せない
        // (toggle-video と同じ方式。OFF にする分は通す)。
        // 2026-12-14 連続スイープ 1341 #24: toggle-video と同じ連番方式。
        participant._toggleSeqScreenshare = (participant._toggleSeqScreenshare || 0) + 1;
        const toggleSeq = participant._toggleSeqScreenshare;
        const now = Date.now();
        const throttled = now - Math.max(participant._lastToggleScreenshareAt || 0, participant._lastToggleAnyAt || 0) < 200;
        // 2026-12-13 ソケット監査 #3: スロットル時刻は canSpeak の await
        // より前に確定させる。従来は await の後に書いていたため、await 中に
        // 届いた並行連打が全て「スロットル外」として素通りし、DB 検索と
        // ブロードキャストが連打分だけ走った。
        if (!throttled) { participant._lastToggleScreenshareAt = now; participant._lastToggleAnyAt = now; }
        // 2026-12-13 連続スイープ 2141 #7: canSpeak の await 前に
        // 発言可否キャッシュを控える。await 中にステージ降格の再計算
        // (recheckServerVoiceAccess) や stage.ts の降格同期がキャッシュを
        // 書き換えていたら、古い DB 判定ではなく最新のキャッシュを正と
        // し、降格後に発言 ON が上書き復活しないようにする。
        const canSpeakCacheBefore = socket.data.voiceCanSpeak;
        let canSpeak = throttled
          ? socket.data.voiceCanSpeak !== false
          : await canSpeakCached(participant, socket.data.userId, channelId);
        if (voiceRooms.get(channelId)?.get(socket.id) !== participant) return;
        // 1341 #24: await 中に新しいトグルが来ていたら古い値を書かない。
        if (participant._toggleSeqScreenshare !== toggleSeq) return;
        if (!throttled && socket.data.voiceCanSpeak !== canSpeakCacheBefore) {
          canSpeak = socket.data.voiceCanSpeak !== false;
        }
        // #9: 非スロットル toggle で参加資格を再確認し、剥奪済みなら追い出す。
        if (!throttled && !(await voiceAccessStillAllowed(participant, socket.data.userId, channelId))) {
          evictUserFromVoiceChannel(socket.data.userId, channelId, { reason: "removed" });
          return;
        }
        if (voiceRooms.get(channelId)?.get(socket.id) !== participant) return;
        socket.data.voiceCanSpeak = canSpeak;
        participant.canSpeak = canSpeak;
        participant._canSpeakCacheValue = canSpeak;
        participant._canSpeakCacheAt = Date.now();
        participant.screenSharing = !!screenSharing && canSpeak;
        // B1 (2026-11-21 01:41 #13): toggle-video と同じく 200ms 窓で間引く。
        // 2026-11-24 0541 #14: 弾いた分は 200ms 後の trailing 送信を1回だけ送る。
        if (throttled) {
          scheduleTrailingBroadcastVoiceState(channelId);
          return;
        }
        cancelTrailingBroadcastVoiceState(channelId);
        broadcastVoiceState(channelId);
      }
    });
    // D5 (2026-11-21): スピーカーミュート（デフン）の切替。toggle-video と
    // 同じく 200ms 窓で間引く。最新値は participant に書き戻し済みの
    // ため、次の broadcastVoiceState でも流れる。
    socket.on("voice:toggle-deafen", ({ channelId, deafened } = {}) => {
      // 0941 #16: ID型・長さガード。
      if (!isSocketTokenValid(socket) || typeof channelId !== "string" || !channelId || channelId.length > 128) return;
      const room = voiceRooms.get(channelId);
      if (!room?.has(socket.id)) {
        stashPendingVoiceState(socket, channelId, { deafened: !!deafened });
        return;
      }
      {
        const participant = room.get(socket.id);
        participant.deafened = !!deafened;
        // 2026-11-24 0541 #14: 弾いた分は 200ms 後の trailing 送信を1回だけ送る。
        // (voice:deafen-changed 自体は trailing では再送しないが、state に
        // deafened が載るため表示は揃う)
        const now = Date.now();
        if (now - Math.max(participant._lastToggleDeafenAt || 0, participant._lastToggleAnyAt || 0) < 200) {
          scheduleTrailingBroadcastVoiceState(channelId);
          return;
        }
        participant._lastToggleDeafenAt = now;
        participant._lastToggleAnyAt = now;
        cancelTrailingBroadcastVoiceState(channelId);
        io.to(`voice:${channelId}`).emit("voice:deafen-changed", {
          socketId: socket.id,
          userId: participant.userId,
          deafened: !!deafened,
        });
        broadcastVoiceState(channelId);
      }
    });
    socket.on("voice:leave", ({ channelId } = {}) => {
      // B1 (2026-11-21 01:41 #1): channelId 無しだと末尾の
      // broadcastGroupCallState(undefined) が startsWith で投げるため先に返す。
      // (分割代入のデフォルトだけでは防げない本体側の throw。)
      // 2026-12-08 連続スイープ 0941 #3: 非文字列も同じく throw するため
      // 型・長さガードを追加する (join:channel と同じ形)。
      if (!channelId) return;
      if (typeof channelId !== "string" || channelId.length > 128) return;
      // 2026-12-14 連続スイープ 1341 #2: voice:join 処理中なら取消意図を
      // 記録する (未挿入のまま下の除去だけでは後から挿入されてしまう)。
      markJoinAttemptCancelled(socket, "voice", channelId);
      // 2026-12-08 0541 #5: 離脱そのものはレート制限の対象外にする。
      // 制限時に return すると部屋から外れず、チャンネル移動では切断掃除も
      // 走らないため旧チャンネルにゴースト参加者が残る。制限するのは重い
      // 全体ブロードキャストだけで、voice:peer-left は参加していた場合のみ送る
      // (離脱後は参加者でなくなるため、連打しても peer-left は洪水にならない)。
      const wasParticipant = socket.data.voiceChannelId === channelId || voiceRooms.get(channelId)?.has(socket.id);
      socket.leave(`voice:${channelId}`);
      // 2026-11-22 05:41 #15: voice:leave で socket.data.voiceChannelId を消す。
      // 消さないと後の切断時に古い ID を読んで voice:peer-left＋
      // broadcastVoiceState／broadcastGroupCallState を再送していた
      // (二重参加の置き換え経路だけが消していた)。別のチャンネルへ
      // 移り直した後の leave で新しい参加を消さないよう、同じ ID のときだけ消す。
      if (socket.data.voiceChannelId === channelId) socket.data.voiceChannelId = null;
      const room = voiceRooms.get(channelId);
      if (room) {
        room.delete(socket.id);
        if (room.size === 0) voiceRooms.delete(channelId);
      }
      if (wasParticipant) socket.to(`voice:${channelId}`).emit("voice:peer-left", { socketId: socket.id });
      // 2026-12-13 連続スイープ 0541 #18: グループ通話の終了判定は
      // レート制限で落とさない (最後の1人の退出が制限に当たると終了通知が
      // 出ず、次回に前回記録が混ざった)。参加していた場合のみ送るため
      // 連打でも洪水にならない。
      if (wasParticipant) broadcastGroupCallState(channelId);
      // 2026-12-13 ソケット監査 #15: 参加者でない送信者は任意の
      // channelId へ voice:state / group:call-state を配信できないように
      // する (従来は 10回/分の枠内で非参加者でも配信できた)。部屋からの
      // 除去自体は上で済んでいるため、ここで返してもゴーストは残らない。
      if (!wasParticipant) return;
      // 2026-12-13 連続スイープ 2141 #52(d): 状態配信はレート制限の
      // 対象外にする。従来は制限に当たると voice:state が送られず
      // 購読者リストが古いまま残った。参加していた場合のみ配信するため
      // 連打しても洪水にならない (2回目以降は wasParticipant=false)。
      broadcastVoiceState(channelId);
    });


    // ---- テトリス・オンライン対戦 (B班 2026-12-07) ----
    // 契約: ~/workspace/xcord-impl/tetris-online-contract.md (暫定 v1)。
    // 既存の fighter:* ハンドラは書き換えていない。ここから下が tetris:* のみ。
    socket.on("tetris:queue", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        if (payload && typeof payload.protocolVersion === "number" && payload.protocolVersion !== TETRIS_PROTOCOL_VERSION) return reply({ ok: false, error: "version-outdated" });
        const userId = socket.data.userId;
        if (gameRateLimited("tetris:queue:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const cur = tetrisMatchOf(socket);
        if (cur && cur.status !== "finished") return reply({ ok: false, error: "in-match" });
        if (cur && cur.status === "finished") socket.data.tetrisMatchId = null;
        const existing = tetrisQueue.find((q) => q.userId === userId);
        if (existing) return reply({ ok: true, queued: true, position: tetrisQueue.indexOf(existing) + 1, rating: existing.rating });
        // ゲストも永続戦闘力を読み込む (無ければ初期1500で作成)。
        // マッチングは固定1500ではなく実際の戦闘力で行う。
        const isGuest = socket.data.isGuest === true;
        const ipHash = tetrisIpHash(socketHandshakeIp(socket));
        const r = await tetrisGetRating(userId, {
          create: true,
          name: socket.data.displayName || "プレイヤー",
          ipHash,
        });
        const rating = r.rating;
        // 読み込み中に別タブ等でキュー入りしていたら二重に入れない。
        if (tetrisQueue.some((q) => q.userId === userId)) return reply({ ok: true, queued: true, rating });
        tetrisQueue.push({ socketId: socket.id, userId, isGuest, name: socket.data.displayName || "プレイヤー", enqueuedAt: Date.now(), rating, wins: r.wins, losses: r.losses, streak: r.streak, ipHash });
        tetrisTryMatchQueue();
        const pos = tetrisQueue.findIndex((q) => q.userId === userId);
        if (pos === -1) return reply({ ok: true, queued: false, matched: true, rating });
        return reply({ ok: true, queued: true, position: pos + 1, rating });
      } catch (e) {
        process.stderr.write("[error] tetris:queue failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("tetris:queue-cancel", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const removed = tetrisRemoveFromQueue(socket.data.userId);
        return reply({ ok: true, removed });
      } catch {
        return reply({ ok: false, error: "failed" });
      }
    });

    socket.on("tetris:create-room", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        if (payload && typeof payload.protocolVersion === "number" && payload.protocolVersion !== TETRIS_PROTOCOL_VERSION) return reply({ ok: false, error: "version-outdated" });
        const userId = socket.data.userId;
        if (gameRateLimited("tetris:create-room:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const cur = tetrisMatchOf(socket);
        if (cur && cur.status !== "finished") return reply({ ok: false, error: "in-match" });
        if (cur && cur.status === "finished") socket.data.tetrisMatchId = null;
        tetrisRemoveFromQueue(userId);
        const code = tetrisMakeCode();
        const match = {
          id: code,
          code,
          status: "waiting",
          // 部屋・招待対戦もオンライン対戦として戦闘力に反映する
          // (ゲストが絡んでもフリー対戦にしない)。
          ranked: true,
          rematchCount: 0,
          ratingApplied: false,
          players: [tetrisNewPlayer(socket, socketHandshakeIp(socket)), null],
          seed: tetrisMakeSeed(),
          createdAt: Date.now(),
          startedAt: 0,
          finishedAt: 0,
          winnerUserId: null,
          loserUserId: null,
          rematchFrom: null,
          disconnectTimers: {},
        };
        tetrisMatches.set(code, match);
        socket.data.tetrisMatchId = code;
        await tetrisAttachRating(match.players[0]);
        return reply({ ok: true, code, matchId: code, ranked: true, rating: match.players[0].rating });
      } catch (e) {
        process.stderr.write("[error] tetris:create-room failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // 部屋への参加。試合中の同一 userId からの参加は再接続の復帰として扱う
    // (ソケット差し替え + 切断タイマー解除 + 相手へ opponent-rejoined)。
    socket.on("tetris:join-room", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        if (payload && typeof payload.protocolVersion === "number" && payload.protocolVersion !== TETRIS_PROTOCOL_VERSION) return reply({ ok: false, error: "version-outdated" });
        const userId = socket.data.userId;
        if (gameRateLimited("tetris:join-room:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const code = (typeof payload?.code === "string" ? payload.code : (typeof payload?.matchId === "string" ? payload.matchId : "")).trim().toUpperCase();
        // 2026-12-07 連続スイープ 1741 #8: code は 128字まで (join:channel と同じ)。
        if (code.length > 128) return reply({ ok: false, error: "not-found" });
        if (!code) return reply({ ok: false, error: "not-found" });
        const match = tetrisMatches.get(code);
        if (!match) return reply({ ok: false, error: "not-found" });
        const slot = tetrisPlayerSlot(match, userId);
        if (slot !== -1) {
          // 再参加 (同一 userId)。ソケットを差し替えて続行する。
          const p = match.players[slot];
          tetrisClearDisconnectTimer(match, userId);
          p.socketId = socket.id;
          p.ipHash = tetrisIpHash(socketHandshakeIp(socket));
          socket.data.tetrisMatchId = match.id;
          const other = tetrisOtherPlayer(match, userId);
          if (other && match.status === "playing") io.to(other.socketId).emit("tetris:opponent-rejoined", { matchId: match.id, opponent: tetrisPublicPlayer(p) });
          return reply({ ok: true, rejoined: true, matchId: match.id, youAre: slot + 1, status: match.status, opponent: tetrisPublicPlayer(other) });
        }
        const cur = tetrisMatchOf(socket);
        if (cur && cur.id !== match.id && cur.status !== "finished") return reply({ ok: false, error: "in-match" });
        if (match.status === "finished") return reply({ ok: false, error: "not-found" });
        if (match.players[0] && match.players[1]) return reply({ ok: false, error: "room-full" });
        tetrisRemoveFromQueue(userId);
        const emptySlot = match.players[0] ? 1 : 0;
        match.players[emptySlot] = tetrisNewPlayer(socket, socketHandshakeIp(socket));
        match.status = "ready";
        match.createdAt = Date.now();
        socket.data.tetrisMatchId = match.id;
        const other = tetrisOtherPlayer(match, userId);
        await Promise.all([tetrisAttachRating(match.players[emptySlot]), tetrisAttachRating(other)]);
        if (other) io.to(other.socketId).emit("tetris:opponent-joined", { matchId: match.id, opponent: tetrisPublicPlayer(match.players[emptySlot]) });
        return reply({ ok: true, matchId: match.id, youAre: emptySlot + 1, ranked: match.ranked === true && tetrisMatchRanked(match.players), opponent: tetrisPublicPlayer(other) });
      } catch (e) {
        process.stderr.write("[error] tetris:join-room failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    socket.on("tetris:ready", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        // 2026-12-14 連続スイープ 0941 #12: RL追加＋正規化前に長さ検査。
        if (gameRateLimited("tetris:ready:" + userId, 30, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const matchId = normalizeMatchCodeId(payload?.matchId);
        if (matchId === null) return reply({ ok: false, error: "not-found" });
        const match = (matchId ? tetrisMatches.get(matchId) : null) || tetrisMatchOf(socket);
        if (!match) return reply({ ok: false, error: "not-found" });
        const slot = tetrisPlayerSlot(match, userId);
        if (slot === -1) return reply({ ok: false, error: "not-in-match" });
        if (match.status === "playing") return reply({ ok: true, ready: true, started: true });
        if (match.status === "finished") return reply({ ok: false, error: "already-finished" });
        if (match.status !== "ready") return reply({ ok: false, error: "waiting-opponent" });
        match.players[slot].ready = true;
        const started = tetrisMaybeStart(match);
        return reply({ ok: true, ready: true, started });
      } catch {
        return reply({ ok: false, error: "failed" });
      }
    });

    // 自分のボードスナップショットを受信し、相手へ中継する。10Hz 上限。
    // 不正なスナップショットは黙って捨てる (ack なし)。
    socket.on("tetris:state", (payload) => {
      try {
        if (!isSocketTokenValid(socket)) return;
        // 2026-12-14 連続スイープ 0941 #12: 正規は10Hzのため全体RLではなく
        // 試行スロットル (50ms) で検証経路全体を有界化し、不正ペイロードは
        // 下の invalidAttemptLimitExceeded (30回/分) でも制限する。
        // 従来は不正時に lastStateAt/seq が進まず検証が無制限だった。
        const attemptNow = Date.now();
        if (attemptNow - (socket.data._lastTetrisStateAttemptAt || 0) < 50) return;
        socket.data._lastTetrisStateAttemptAt = attemptNow;
        const userId = socket.data.userId;
        const matchId = normalizeMatchCodeId(payload?.matchId);
        if (matchId === null) return;
        const match = (matchId ? tetrisMatches.get(matchId) : null) || tetrisMatchOf(socket);
        if (!match || match.status !== "playing") return;
        const slot = tetrisPlayerSlot(match, userId);
        if (slot === -1) return;
        const p = match.players[slot];
        const other = tetrisOtherPlayer(match, userId);
        if (!other) return;
        // 0941 #12: 不正ペイロード30回/分超は検証前に落とす。
        if (invalidAttemptLimitExceeded(socket, "tetris:state")) return;
        const invalidState = () => { recordInvalidAttempt(socket, "tetris:state"); };
        const seq = payload?.seq;
        if (!Number.isInteger(seq) || seq <= p.lastStateSeq) return invalidState();
        const now = Date.now();
        if (now - p.lastStateAt < TETRIS_STATE_MIN_INTERVAL_MS) return;
        const board = payload?.board;
        if (!Array.isArray(board) || board.length !== 20) return invalidState();
        for (const row of board) {
          if (typeof row !== "string" || row.length !== 10 || !/^[.IOTSZJLG]{10}$/.test(row)) return invalidState();
        }
        const score = payload?.score;
        const lines = payload?.lines;
        const level = payload?.level;
        const combo = payload?.combo;
        const garbagePending = payload?.garbagePending;
        const alive = payload?.alive;
        if (!Number.isInteger(score) || score < 0 || score > TETRIS_MAX_SCORE) return invalidState();
        if (!Number.isInteger(lines) || lines < 0 || lines > 99999) return invalidState();
        if (!Number.isInteger(level) || level < 1 || level > 99) return invalidState();
        if (!Number.isInteger(combo) || combo < 0 || combo > 99) return invalidState();
        if (!Number.isInteger(garbagePending) || garbagePending < 0 || garbagePending > 999) return invalidState();
        if (typeof alive !== "boolean") return invalidState();
        // 落下中のピース (相手ボード表示用。board は固定ブロックのみのため
        // これが無いと相手ボードは固定されるまで何も見えない)。
        // 無い (旧クライアント) 場合は null として中継する。
        const rawActive = payload?.active ?? null;
        let active = null;
        if (rawActive !== null) {
          if (typeof rawActive !== "object") return invalidState();
          const aKind = rawActive.kind;
          const aRot = rawActive.rot;
          const aX = rawActive.x;
          const aY = rawActive.y;
          if (typeof aKind !== "string" || !/^[IOTSZJL]$/.test(aKind)) return invalidState();
          if (!Number.isInteger(aRot) || aRot < 0 || aRot > 3) return invalidState();
          if (!Number.isInteger(aX) || aX < -3 || aX > 9) return invalidState(); // 形状枠の左上座標のため壁際では負になる
          if (!Number.isInteger(aY) || aY < 0 || aY > 21) return invalidState();
          active = { kind: aKind, rot: aRot, x: aX, y: aY };
        }
        p.lastStateSeq = seq;
        p.lastStateAt = now;
        p.lastState = { score, lines, level, combo, garbagePending, alive };
        // 操作量 (サブ垢の放置判定用): 落下中ピースの横移動・回転を数える。
        // 新しいピースの出現 (y が戻る) や落下 (y だけ増える) は数えない。
        if (!p.activity) p.activity = tetrisNewActivity();
        p.activity.states += 1;
        if (active && p.activity.prevActive
          && active.kind === p.activity.prevActive.kind
          && active.y >= p.activity.prevActive.y
          && (active.x !== p.activity.prevActive.x || active.rot !== p.activity.prevActive.rot)) {
          p.activity.moves += 1;
        }
        p.activity.prevActive = active;
        io.to(other.socketId).emit("tetris:opponent-state", {
          matchId: match.id,
          seq,
          board,
          score,
          lines,
          level,
          combo,
          garbagePending,
          alive,
          active,
        });
      } catch { /* noop */ }
    });

    // 消去報告を受信し、サーバー側でガベージ量を再計算して遅延つきで相手へ送る。
    // クライアント申告の量は信用しない (ペイロードに量の欄自体がない)。
    socket.on("tetris:garbage", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        // 2026-12-14 連続スイープ 0941 #12: 消去ごとに届くため全体RLではなく
        // 試行スロットル (30ms) ＋不正30回/分 (下記) で検証経路を有界化する。
        const attemptNow = Date.now();
        if (attemptNow - (socket.data._lastTetrisGarbageAttemptAt || 0) < 30) return reply({ ok: false, error: "too-fast" });
        socket.data._lastTetrisGarbageAttemptAt = attemptNow;
        const userId = socket.data.userId;
        const matchId = normalizeMatchCodeId(payload?.matchId);
        if (matchId === null) return reply({ ok: false, error: "not-found" });
        const match = (matchId ? tetrisMatches.get(matchId) : null) || tetrisMatchOf(socket);
        if (!match) return reply({ ok: false, error: "not-found" });
        const slot = tetrisPlayerSlot(match, userId);
        if (slot === -1) return reply({ ok: false, error: "not-in-match" });
        if (match.status !== "playing") return reply({ ok: false, error: "not-playing" });
        const p = match.players[slot];
        const other = tetrisOtherPlayer(match, userId);
        if (!other) return reply({ ok: false, error: "not-playing" });
        // 0941 #12: 不正ペイロード30回/分超は検証前に落とす。
        if (invalidAttemptLimitExceeded(socket, "tetris:garbage")) return reply({ ok: false, error: "rate-limited" });
        const seq = payload?.seq;
        if (!Number.isInteger(seq) || seq <= p.lastGarbageSeq) { recordInvalidAttempt(socket, "tetris:garbage"); return reply({ ok: false, error: "invalid-clear" }); }
        // B2B 加算は消去前の状態で判定する (payload.b2b は消去後の値のため初回 Tetris
        // でも true になる)。前回報告の b2b を prevB2b として保持する。
        const garbage = tetrisGarbageForClear(payload, p.prevB2b === true);
        if (garbage === null) { recordInvalidAttempt(socket, "tetris:garbage"); return reply({ ok: false, error: "invalid-clear" }); }
        const now = Date.now();
        if (now - p.lastGarbageAt < TETRIS_GARBAGE_MIN_INTERVAL_MS) return reply({ ok: false, error: "too-fast" });
        if (!Array.isArray(p.pendingGarbage)) p.pendingGarbage = [];
        if (!Array.isArray(other.pendingGarbage)) other.pendingGarbage = [];
        // 本家の相殺・せり上がり (サーバー側計算):
        // - ライン消去あり: 攻撃はまず自分の受け予定を古い順に消し、
        //   余った分だけ相手へ送る。
        // - ライン消去なしの固定: 到着済み (readyAt 経過) の受け予定が
        //   盤面にせり上がるので、追跡から外す。遅延中は残る。
        let amount = garbage;
        let cancelled = 0;
        if (payload.lines > 0) {
          let rest = garbage;
          while (rest > 0 && p.pendingGarbage.length > 0) {
            const head = p.pendingGarbage[0];
            const take = Math.min(head.amount, rest);
            head.amount -= take;
            rest -= take;
            cancelled += take;
            if (head.amount <= 0) p.pendingGarbage.shift();
          }
          amount = rest;
        } else {
          p.pendingGarbage = p.pendingGarbage.filter((g) => g.readyAt > now);
        }
        // 累計レート検証: 試合経過 1 秒あたり 2 行 + 20 行の余裕を超えたら拒否する。
        const elapsedSec = Math.max(1, Math.floor((now - (match.startedAt || now)) / 1000));
        if (p.totalGarbageSent + amount > elapsedSec * 2 + 20) return reply({ ok: false, error: "invalid-clear" });
        p.lastGarbageSeq = seq;
        p.lastGarbageAt = now;
        p.totalGarbageSent += amount;
        if (!p.activity) p.activity = tetrisNewActivity();
        p.activity.locks += 1;
        p.prevB2b = payload.b2b === true;
        if (amount > 0) {
          // 受け予定は最大 12 行 (テトリス99)。超過分は消える。
          const pendingTotal = other.pendingGarbage.reduce((a, g) => a + g.amount, 0);
          const accepted = Math.min(amount, Math.max(0, 12 - pendingTotal));
          if (accepted > 0) {
            const readyAt = now + TETRIS_GARBAGE_DELAY_MS;
            other.pendingGarbage.push({ amount: accepted, readyAt });
            // 予告は即時に送り、at = せり上がり可能時刻。クライアントは
            // この間に相殺でき、色 (灰→黄→赤) で近さを表す。
            io.to(other.socketId).emit("tetris:garbage-incoming", { matchId: match.id, amount: accepted, at: readyAt });
          }
          return reply({ ok: true, garbage: accepted, cancelled });
        }
        return reply({ ok: true, garbage: 0, cancelled });
      } catch (e) {
        process.stderr.write("[error] tetris:garbage failed: " + (e instanceof Error ? e.message : String(e)) + "\n");
        reply({ ok: false, error: "failed" });
      }
    });

    // KO 申告。self-topout は申告者の負けとして受理。opponent-topout は
    // 相手の直近スナップショットが alive:false のときだけ受理する。
    socket.on("tetris:ko", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        // 0941 #12: RL追加＋正規化前に長さ検査。
        if (gameRateLimited("tetris:ko:" + userId, 30, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const matchId = normalizeMatchCodeId(payload?.matchId);
        if (matchId === null) return reply({ ok: false, error: "not-found" });
        const match = (matchId ? tetrisMatches.get(matchId) : null) || tetrisMatchOf(socket);
        if (!match) return reply({ ok: false, error: "not-found" });
        const slot = tetrisPlayerSlot(match, userId);
        if (slot === -1) return reply({ ok: false, error: "not-in-match" });
        if (match.status === "finished") return reply({ ok: false, error: "already-finished" });
        if (match.status !== "playing") return reply({ ok: false, error: "not-playing" });
        const other = tetrisOtherPlayer(match, userId);
        if (!other) return reply({ ok: false, error: "not-playing" });
        const kind = payload?.kind;
        if (kind === "self-topout") {
          tetrisFinishMatch(match, other.userId, userId, "ko");
          return reply({ ok: true, accepted: true });
        }
        if (kind === "opponent-topout") {
          const oppState = other.lastState;
          if (!oppState || oppState.alive !== false) return reply({ ok: false, error: "unverified" });
          tetrisFinishMatch(match, userId, other.userId, "ko");
          return reply({ ok: true, accepted: true });
        }
        return reply({ ok: false, error: "invalid-kind" });
      } catch {
        return reply({ ok: false, error: "failed" });
      }
    });

    // 再戦。finished の試合でのみ有効。要求 → 相手へ rematch-request。
    // 相手が accept:true → 新 seed で即 tetris:start。accept:false → 要求者へ declined。
    socket.on("tetris:rematch", async (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        // 0941 #12: RL追加＋正規化前に長さ検査。
        if (gameRateLimited("tetris:rematch:" + userId, 30, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const matchId = normalizeMatchCodeId(payload?.matchId);
        if (matchId === null) return reply({ ok: false, error: "not-found" });
        const match = (matchId ? tetrisMatches.get(matchId) : null) || tetrisMatchOf(socket);
        if (!match) return reply({ ok: false, error: "not-found" });
        const slot = tetrisPlayerSlot(match, userId);
        if (slot === -1) return reply({ ok: false, error: "not-in-match" });
        if (match.status !== "finished") return reply({ ok: false, error: "not-finished" });
        const other = tetrisOtherPlayer(match, userId);
        if (!other) return reply({ ok: false, error: "not-playing" });
        // 前の試合の戦闘力反映を待ってから再戦の受付へ進む (反映と次の
        // 試合の読み書きが競合して変動が消えるのを防ぐ)。
        if (match.status === "finished" && match.ratingPromise) {
          const pending = match.ratingPromise;
          try { await pending; } catch { /* 再試行側に任せる */ }
          if (match.status !== "finished") return reply({ ok: false, error: "not-finished" });
          if (match.ratingPromise === pending) match.ratingPromise = null;
        }
        // 相手が切断済みなら再戦を始めない (2026-12-17)。
        if (!io.sockets.sockets.has(other.socketId)) return reply({ ok: false, error: "opponent-disconnected" });
        const accept = payload?.accept;
        if (accept === true) {
          if (match.rematchFrom !== other.userId) return reply({ ok: false, error: "no-request" });
          match.seed = tetrisMakeSeed();
          match.rematchCount = (match.rematchCount || 0) + 1;
          match.ratingApplied = false;
          match.status = "playing";
          match.startedAt = Date.now();
          match.finishedAt = 0;
          match.winnerUserId = null;
          match.loserUserId = null;
          match.rematchFrom = null;
          for (const p of match.players) {
            if (!p) continue;
            p.ready = true;
            p.lastStateSeq = 0;
            p.lastStateAt = match.startedAt;
            p.lastState = null;
            p.lastGarbageSeq = 0;
            p.lastGarbageAt = 0;
            p.totalGarbageSent = 0;
            p.prevB2b = false;
            p.pendingGarbage = [];
            p.activity = tetrisNewActivity();
          }
          const startsAt = Date.now() + 3000;
          for (let i = 0; i < 2; i++) {
            const p = match.players[i];
            io.to(p.socketId).emit("tetris:start", { matchId: match.id, seed: match.seed, startsAt, youAre: i + 1, ranked: match.ranked === true && tetrisMatchRanked(match.players), opponent: tetrisPublicPlayer(match.players[1 - i]) });
          }
          return reply({ ok: true, accepted: true, started: true });
        }
        if (accept === false) {
          if (match.rematchFrom !== other.userId) return reply({ ok: false, error: "no-request" });
          io.to(other.socketId).emit("tetris:rematch-declined", { matchId: match.id });
          tetrisDeleteMatch(match);
          socket.data.tetrisMatchId = null;
          return reply({ ok: true, accepted: false });
        }
        // 要求 (accept 省略)。
        if (match.rematchFrom === userId) return reply({ ok: true, requested: true, already: true });
        if (match.rematchFrom === other.userId) return reply({ ok: false, error: "already-requested" });
        match.rematchFrom = userId;
        io.to(other.socketId).emit("tetris:rematch-request", { matchId: match.id, from: tetrisPublicPlayer(match.players[slot]) });
        return reply({ ok: true, requested: true });
      } catch {
        return reply({ ok: false, error: "failed" });
      }
    });

    socket.on("tetris:leave", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        // 0941 #12: RL追加＋正規化前に長さ検査。
        if (gameRateLimited("tetris:leave:" + userId, 30, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const matchId = normalizeMatchCodeId(payload?.matchId);
        if (matchId === null) return reply({ ok: true, left: false });
        const match = (matchId ? tetrisMatches.get(matchId) : null) || tetrisMatchOf(socket);
        if (!match) return reply({ ok: true, left: false });
        const slot = tetrisPlayerSlot(match, userId);
        if (slot === -1) return reply({ ok: true, left: false });
        const other = tetrisOtherPlayer(match, userId);
        tetrisClearDisconnectTimer(match, userId);
        socket.data.tetrisMatchId = null;
        if (match.status === "playing") {
          if (other) tetrisFinishMatch(match, other.userId, userId, "leave");
          if (other) io.to(other.socketId).emit("tetris:opponent-left", { matchId: match.id, reason: "leave" });
        } else if (match.status === "finished") {
          // 終了済み: 試合は再戦用に残す (TTL 掃除に任せる)。
        } else {
          tetrisDeleteMatch(match);
          if (other) io.to(other.socketId).emit("tetris:opponent-left", { matchId: match.id, reason: "leave" });
        }
        return reply({ ok: true, left: true });
      } catch {
        return reply({ ok: false, error: "failed" });
      }
    });

    // 切断後の再接続で試合へ復帰する (tetris:join-room と同じ再参加処理)。
    socket.on("tetris:recover", (payload, acknowledge) => {
      const reply = typeof acknowledge === "function" ? acknowledge : () => {};
      try {
        if (!isSocketTokenValid(socket)) return reply({ ok: false, error: "unauthorized" });
        const userId = socket.data.userId;
        // 2026-12-07 連続スイープ 1741 #6: join-room と同じ 10回/分。
        // 無いと対戦中に連打するたび相手へ opponent-rejoined が洪水する。
        if (gameRateLimited("tetris:recover:" + userId, 10, 60 * 1000)) return reply({ ok: false, error: "rate-limited" });
        const matchId = typeof payload?.matchId === "string" ? payload.matchId.trim().toUpperCase() : "";
        if (matchId.length > 128) return reply({ ok: false, error: "not-found" });
        const match = matchId ? tetrisMatches.get(matchId) : tetrisMatchOf(socket);
        if (!match) return reply({ ok: false, error: "not-found" });
        const slot = tetrisPlayerSlot(match, userId);
        if (slot === -1) return reply({ ok: false, error: "not-in-match" });
        const p = match.players[slot];
        tetrisClearDisconnectTimer(match, userId);
        // 1741 #6: ソケットが実際に変わったときだけ相手へ再参加を送る。
        // 同じソケットからの再送では通知しない (UI のちらつき防止)。
        const socketChanged = p.socketId !== socket.id;
        p.socketId = socket.id;
        p.ipHash = tetrisIpHash(socketHandshakeIp(socket));
        socket.data.tetrisMatchId = match.id;
        const other = tetrisOtherPlayer(match, userId);
        if (other && match.status === "playing" && socketChanged) io.to(other.socketId).emit("tetris:opponent-rejoined", { matchId: match.id, opponent: tetrisPublicPlayer(p) });
        return reply({ ok: true, matchId: match.id, youAre: slot + 1, status: match.status, seed: match.seed, opponent: tetrisPublicPlayer(other) });
      } catch {
        return reply({ ok: false, error: "failed" });
      }
    });

    // テトリス対戦の切断処理 (fighter:* の disconnect とは別リスナー。
    // 既存の disconnect ハンドラは書き換えていない)。
    socket.on("disconnect", () => {
      try { tetrisHandleDisconnect(socket); } catch { /* noop */ }
    });

    socket.on("disconnect", () => {
      // スマッシュ対戦: 切断時は 10 秒の猶予付きで不戦敗扱いにする。
      // N-ARENA: 観戦者の切断は試合に一切影響させない (観戦リストからのみ外す)。
      // O-NEW178: 観戦者・観戦待ちは即削除せず、下の
      // fighterArenaDisconnectCleanup で切断猶予 (30秒) に入れる
      // (再接続で fighter:spectate が socketId を差し替えて継続する)。
      // N-2306-NEW1/7: 待機列・観戦待ちからも外す (観戦していなくても)。
      try { fighterArenaDisconnectCleanup(socket); } catch { /* noop */ }
      // N-0706-NEW7: アリーナ通話ルームからも外す (残りへ peers を再配信)。
      try { fighterArenaVoiceDisconnectCleanup(socket); } catch { /* noop */ }
      try {
        const fMatch = fighterMatchOf(socket);
        if (fMatch) fighterLeaveMatch(socket, fMatch, "disconnect");
      } catch { /* noop */ }
      // 伝言ゲーム: 切断時は 10 秒の猶予付きで離脱扱いにする (2026-11-20 日次 #1)。
      // 猶予内に同じユーザーが game:sync / game:join で戻ればタイマーを解除する。
      // 猶予なしで即離脱すると瞬断だけでチェーンが欠け、ホストなら発表が
      // 永久に止まる (発表の進行はホスト限定のため)。離脱本体は game:leave と
      // 共通の applyGameLeave (leftAt 設定＋ホスト交代＋進行確認)。
      // 誰も残らなければ transferGameHost が cancelGame するので、
      // ゴーストロビーが新規作成を 409 で塞ぐこともなくなる。
      (async () => {
        try {
          const userId = socket.data.userId;
          if (!userId) return;
          const games = await prisma.gamePlayer.findMany({
            where: { userId, leftAt: null, game: { status: { in: ["lobby", "prompt", "drawing", "guessing", "reveal"] } } },
            select: { gameId: true },
          });
          for (const { gameId } of games) {
            // 2026-11-27 日次 #4: 同じユーザーの別ソケット (別タブ/端末) が
            // 生きていれば猶予タイマーを仕掛けない。切断したソケットは
            // removePresenceSocket (この IIFE の await の間に走る) で既に
            // presenceSockets から外れているため、ここで size > 0 なら
            // 生き残りのタブがあることになる。
            const liveSockets = presenceSockets.get(userId);
            if (liveSockets && liveSockets.size > 0) continue;
            const key = `${gameId}:${userId}`;
            const prev = gameDisconnectTimers.get(key);
            if (prev) clearTimeout(prev);
            const timer = setTimeout(() => {
              gameDisconnectTimers.delete(key);
              // 発火時にも生存ソケットを再確認する (猶予中に別タブが繋ぎ直し、
              // game:join / game:sync を送る前にタイマーが発火した場合)。
              const liveNow = presenceSockets.get(userId);
              if (liveNow && liveNow.size > 0) return;
              applyGameLeave(gameId, userId).catch((e) => process.stderr.write(`[error] game disconnect leave failed: ${e instanceof Error ? e.message : String(e)}\n`));
            }, GAME_DISCONNECT_GRACE_MS);
            if (timer.unref) timer.unref();
            gameDisconnectTimers.set(key, timer);
          }
        } catch { /* noop */ }
      })();
      // マリオ協力プレイ: 切断時は 30 秒の再参加猶予付きで peer-left を送る。
      // 猶予内に同じユーザーが mario:join で戻ればタイマーが解除され、
      // 相手へ mario:peer-joined が再送される。
      try {
        const mRoom = marioCoopRoomOf(socket);
        if (mRoom) marioCoopHandleDisconnect(socket, mRoom);
      } catch { /* noop */ }
      // リズム対戦: 切断時は 30 秒の再参加猶予付きで peer-left を送る。
      // 猶予内に同じユーザーが rhythm:join で戻ればタイマーが解除され、
      // 相手へ rhythm:peer-joined が再送される。
      try {
        const rRoom = rhythmVersusRoomOf(socket);
        if (rRoom) rhythmVersusHandleDisconnect(socket, rRoom);
      } catch { /* noop */ }
      // フォートナイト Plan B: 切断時は 30 秒の再参加猶予付きで peer-left を送る。
      // 猶予内に同じユーザーが fortnite:join で戻ればタイマーが解除され、
      // 相手へ fortnite:peer-joined が再送される。猶予切れで試合中なら不戦勝。
      try {
        const fnRoom = fortniteOnlineRoomOf(socket);
        if (fnRoom) fortniteOnlineHandleDisconnect(socket, fnRoom);
      } catch { /* noop */ }

      // 卓球オンライン 1v1: 切断時は 30 秒の再参加猶予付きで peer-left を送る。
      // 猶予内に同じユーザーが tabletennis:join で戻ればタイマーが解除され、
      // 相手へ tabletennis:peer-joined が再送される。猶予切れで試合中なら不戦勝。
      try {
        const ttRoom = tableTennisOnlineRoomOf(socket);
        if (ttRoom) tableTennisOnlineHandleDisconnect(socket, ttRoom);
      } catch { /* noop */ }

      // P1-1: キュー待機中の切断もキューから抜ける。
      try { fighterQuickplayRemove(socket.data.userId); } catch { /* noop */ }
      const vc = socket.data.voiceChannelId;
      if (vc) {
        // 2026-12-07 blitz J班 #18: 切断時刻を記録し、30秒以内の voice:join
        // 再送をレート制限から免除する (再接続時の復帰用。明示の voice:leave
        // では記録しない)。古いエントリは voice:join 側の読み取り時に
        // 期限切れとして扱い、Map が肥大化したらここで掃除する。
        voiceRejoinGrace.set(`${vc}:${socket.data.userId}`, Date.now());
        if (voiceRejoinGrace.size > 1000) {
          const now = Date.now();
          for (const [k, t] of voiceRejoinGrace) {
            if (now - t >= VOICE_REJOIN_GRACE_MS) voiceRejoinGrace.delete(k);
          }
        }
        const room = voiceRooms.get(vc);
        if (room?.has(socket.id)) {
          // 2026-12-09 日次 #8: 一瞬の回線フラップで即 voice:peer-left を
          // 送らない。DM通話 (callPeerLeftTimers) と同じ 8 秒の猶予を設け、
          // その間に同じユーザーが voice:join で戻ってくればタイマーを解除する。
          // 猶予中は部屋に残したままにし、他参加者には退出が見えない。
          // 部屋に自分しかいない場合は知らせる相手がいないため即掃除する。
          if (room.size <= 1) {
            room.delete(socket.id);
            voiceRooms.delete(vc);
            // 2026-12-14 連続スイープ 1341 #7: 1人だけの切断でも終了状態を
            // 配信する。ボイス部屋内に相手はいなくても、voice-list:
            // 購読者とグループメンバー (group:call-state 空＋
            // group:call-ended＋進行中記録の掃除) には知らせる必要がある。
            // 従来は部屋削除のみで終了が伝わらず、次回通話が旧記録を
            // 再利用していた。
            broadcastVoiceState(vc);
            broadcastGroupCallState(vc);
          } else {
            const voiceTimerKey = `${vc}:${socket.data.userId}`;
            const prevVoiceTimer = voicePeerLeftTimers.get(voiceTimerKey);
            if (prevVoiceTimer) clearTimeout(prevVoiceTimer);
            const leftSocketId = socket.id;
            const timer = setTimeout(() => {
              voicePeerLeftTimers.delete(voiceTimerKey);
              const r = voiceRooms.get(vc);
              // その間に明示の voice:leave・チャンネル移動・置き換えで
              // 抜けていれば、peer-left は送り済みのため送らない。
              if (!r || !r.has(leftSocketId)) return;
              r.delete(leftSocketId);
              if (r.size === 0) voiceRooms.delete(vc);
              // 切断済みソケットからは送れないため io 経由で部屋全体へ送る
              // (DM通話の call:peer-left と同じ)。
              io.to(`voice:${vc}`).emit("voice:peer-left", { socketId: leftSocketId });
              broadcastVoiceState(vc);
              broadcastGroupCallState(vc);
            }, CALL_PEER_LEFT_GRACE_MS);
            if (timer.unref) timer.unref();
            voicePeerLeftTimers.set(voiceTimerKey, timer);
          }
        }
      }
      // 2026-12-07 blitz J班 #16: DM通話の保留中 trailing 再送を取り消す
      // (切断後に遅れて状態が届くのを防ぐ。タイマー側の部屋在籍チェックが
      // 第二の防壁)。
      cancelAllTrailingCallSignals(socket);
      for (const [callId, room] of callRooms.entries()) {
        if (room.has(socket.id)) {
          // 2026-11-19 13:41 #2: 一瞬の切断で即 call:peer-left を送らない。
          // 8 秒の猶予を設け、その間に同じユーザーが同じ callRoom へ
          // call:join で戻ってくればタイマーを解除する (再接続時の再送で復帰)。
          // 残る相手がいない通話にはタイマーを仕掛けない。
          const peerUserId = room.get(socket.id);
          const leftSocketId = socket.id;
          room.delete(socket.id);
          if (room.size === 0) {
            callRooms.delete(callId);
            // 2026-12-11 連続スイープ 2141 通話 #12: 呼び出し中 (ringing) に
            // 発信者がクラッシュ／強制終了すると、beforeunload の call:cancel が
            // 届かず受信者の着信バナーが 70 秒鳴り続ける。受信者はまだ通話部屋に
            // 入っていないため call:peer-left も届かない。呼び出し記録が残って
            // いれば 8 秒の猶予後に受信者の user:<to> へ call:cancelled を送る。
            // 猶予中に発信者が再接続して call:join で戻ればタイマーは解除される。
            const pendingInvite = pendingDmCallInvites.get(callId);
            if (pendingInvite && pendingInvite.from === peerUserId && Date.now() - pendingInvite.createdAt <= 90 * 1000) {
              const prevCancelledTimer = callCancelledTimers.get(callId);
              if (prevCancelledTimer) clearTimeout(prevCancelledTimer);
              const cancelTimer = setTimeout(() => {
                callCancelledTimers.delete(callId);
                pendingDmCallInvites.delete(callId);
                // その間に通話が復活していれば（発信者の再 join 等）送らない。
                if (callRooms.has(callId)) return;
                // 2026-12-13 1341 #1: 切断救済の確定時点で墓標を立て、
                // 同じ callId の invite 再送で再び鳴らせない (impl7 再適用)。
                markCallInviteEnded(callId, pendingInvite.from, pendingInvite.to);
                io.to(`user:${pendingInvite.to}`).emit("call:cancelled", { callId });
              }, CALL_PEER_LEFT_GRACE_MS);
              if (cancelTimer.unref) cancelTimer.unref();
              callCancelledTimers.set(callId, cancelTimer);
            } else if (pendingInvite) {
              // 陳腐化した記録（90 秒超）や別人の記録は残さない。
              pendingDmCallInvites.delete(callId);
            }
            continue;
          }
          const timerKey = `${callId}:${peerUserId}`;
          const prevTimer = callPeerLeftTimers.get(timerKey);
          if (prevTimer) clearTimeout(prevTimer);
          const timer = setTimeout(() => {
            callPeerLeftTimers.delete(timerKey);
            // その間に通話が正常終了していれば部屋は無くなっているため送らない。
            if (!callRooms.has(callId)) return;
            // C-P0-1: call:leave と同じく callId を同梱する（上記参照）。
            // 切断済みソケットからは送れないため io 経由で部屋全体へ送る。
            io.to(`call:${callId}`).emit("call:peer-left", { socketId: leftSocketId, callId });
          }, CALL_PEER_LEFT_GRACE_MS);
          if (timer.unref) timer.unref();
          callPeerLeftTimers.set(timerKey, timer);
        }
      }
      removePresenceSocket(socket);
      removeGameSpectatorFromAll(socket.data.userId); // P2-7: 観戦登録を掃除
      process.stdout.write(`[info] socket disconnected ${socket.id}\n`);
    });
  });

  // P-D2: 起動時に DB から対戦中の試合を復元する (デプロイ・スリープで
  // 消えた試合を続きから再開できるようにする)。listen の前に走らせる
  // ことで、クライアントの再接続時には復元が済んでいる。
  fighterRestoreMatches().catch(() => {});

  // P-D2: 終了シグナル (Render のデプロイ・スリープ) で、対戦中の試合の
  // スナップショットを書き出してから終了する。pause-save は非同期 upsert
  // のため、そのまま死ぬと最後の保存が消えて復元が最大 5 秒巻き戻る。
  // 3 秒で打ち切って必ず終了する (ハングさせない)。
  let fighterShuttingDown = false;
  function fighterFlushPersistsAndExit() {
    if (fighterShuttingDown) return;
    fighterShuttingDown = true;
    const jobs = [];
    for (const m of fighterMatches.values()) {
      if (m.status !== "fighting" && m.status !== "paused") continue;
      fighterPersistMatch(m);
      if (m.persistPromise) jobs.push(m.persistPromise);
    }
    Promise.race([
      jobs.length ? Promise.allSettled(jobs) : Promise.resolve(),
      new Promise((r) => setTimeout(r, 3000)),
    ]).finally(() => process.exit(0));
  }
  // B1 (2026-11-21 01:41 #1): 予期しない例外でプロセスが落ちないようにする。
  // ソケットハンドラのペイロード無し分割代入は全てデフォルト付きに直したが、
  // 未知の経路の例外でも Render の再起動→インメモリ状態 (対戦・通話・部屋)
  // 全消滅を防ぐため、ログを残して処理を続ける。意図的な終了
  // (SIGTERM/SIGINT) は従来通り fighterFlushPersistsAndExit が扱う。
  process.on("uncaughtException", (err) => {
    process.stderr.write(`[error] uncaughtException: ${err instanceof Error ? err.stack || err.message : String(err)}\n`);
  });
  process.on("unhandledRejection", (reason) => {
    process.stderr.write(`[error] unhandledRejection: ${reason instanceof Error ? reason.stack || reason.message : String(reason)}\n`);
  });
  process.on("SIGTERM", fighterFlushPersistsAndExit);
  process.on("SIGINT", fighterFlushPersistsAndExit);

  httpServer.listen(port, hostname, () => {
    process.stdout.write(`[info] Ready on http://${hostname}:${port} (Next.js + Socket.IO, dev=${dev})\n`);
    scheduleDailyUpdateDigest();
    scheduleAutoPostCheck();
    scheduleScheduledPostPublish();
    scheduleBdrPromptCheck();
    scheduleExpiredDmCleanup();
    scheduleTrashPurge();
    scheduleLiveArchiveReconcile();
  });
});

// ============================================================================
// トーナメント (2026-12-07 A班)
// - クライアントは tournament:join { tournamentId } で tournament:{id}
//   ルームに入り、tournament:vote / tournament:update を受ける。
//   投票・確定の配信は API Route 側 (src/lib/tournamentServer.ts の
//   emitTournament) が global._io 経由で行う。ここでは参加・退出だけ扱う。
// - 締切の自動処理は、予約投稿と同じ流儀で 60 秒ごとに内部 API
//   POST /api/internal/tournament-deadlines を叩く (起動直後にも 1 回)。
// - 既存ハンドラは書き換えていない。io は app.prepare() 内の const のため、
//   global._io が設定されるのを待ってから接続ハンドラを登録する。
// ============================================================================
const TOURNAMENT_DEADLINE_CHECK_INTERVAL_MS = 60 * 1000;

async function checkTournamentDeadlines() {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/internal/tournament-deadlines`, {
      method: "POST",
      headers: { "x-internal-secret": process.env.INTERNAL_API_SECRET },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      process.stderr.write(`[error] checkTournamentDeadlines: internal API returned ${res.status} ${JSON.stringify(body)}\n`);
      return;
    }
    if (body?.settled > 0) {
      process.stdout.write(`[info] tournament deadlines settled: ${body.settled}\n`);
    }
  } catch (err) {
    process.stderr.write(`[error] checkTournamentDeadlines failed: ${err instanceof Error ? err.message : String(err)}\n`);
  }
}

function scheduleTournamentDeadlineCheck() {
  const timer = setInterval(() => checkTournamentDeadlines().catch(() => {}), TOURNAMENT_DEADLINE_CHECK_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();
  // 起動直後の 1 回は listen 完了を待ってから (即実行すると接続前に
  // fetch が失敗する。予約投稿は listen コールバック内から呼ぶため即実行でよいが、
  // ここはファイル末尾の追記で listen の外にあるため 5 秒遅らせる)。
  const first = setTimeout(() => checkTournamentDeadlines().catch(() => {}), 5000);
  if (typeof first.unref === "function") first.unref();
}

// 2026-12-12 連続スイープ 0941 #3: tournament:join のトークン再確認と
// レート制限。isSocketTokenValid / gameRateLimited は app.prepare().then()
// 内にあり module scope のここからは参照できないため、同等の
// module-scope 版を新設する (挙動は元の両関数と同一)。
const tournamentJoinRateBuckets = new Map();
function tournamentJoinRateLimited(key, limit, windowMs) {
  const now = Date.now();
  const stamps = (tournamentJoinRateBuckets.get(key) || []).filter((t) => now - t < windowMs);
  if (stamps.length >= limit) { tournamentJoinRateBuckets.set(key, stamps); return true; }
  stamps.push(now);
  tournamentJoinRateBuckets.set(key, stamps);
  // キーが無限に増えないよう、1000件を超えたら期限切れのキーを掃除する。
  if (tournamentJoinRateBuckets.size > 1000) {
    for (const [k, v] of tournamentJoinRateBuckets) {
      if (!v.length || now - v[v.length - 1] >= windowMs) tournamentJoinRateBuckets.delete(k);
    }
  }
  return false;
}
function isTournamentSocketTokenValid(socket) {
  const exp = socket.data.tokenExpiresAt;
  if (exp && exp <= Date.now()) {
    socket.emit("auth:expired");
    socket.disconnect(true);
    return false;
  }
  if (socket.data.sessionRevoked) return false;
  return !!socket.data.userId;
}

let _tournamentIoAttached = false;
function attachTournamentSocketHandlers() {
  if (_tournamentIoAttached) return;
  const io = global._io;
  if (!io) return;
  _tournamentIoAttached = true;
  io.on("connection", (socket) => {
    socket.on("tournament:join", (payload) => {
      const tournamentId = payload && typeof payload.tournamentId === "string" ? payload.tournamentId : null;
      if (!tournamentId) return;
      // 2026-12-07 連続スイープ 1741 #11: 部屋名は 128字まで (join:channel と同じ)。
      if (tournamentId.length > 128) return;
      // 2026-12-12 連続スイープ 0941 #3: トークン再確認＋10回/分制限
      // (公開ルームのためメンバーシップゲートは付けない)。
      if (!isTournamentSocketTokenValid(socket)) return;
      if (tournamentJoinRateLimited("tournament:join:" + socket.data.userId, 10, 60 * 1000)) return;
      socket.join(`tournament:${tournamentId}`);
    });
    socket.on("tournament:leave", (payload) => {
      const tournamentId = payload && typeof payload.tournamentId === "string" ? payload.tournamentId : null;
      if (!tournamentId) return;
      if (tournamentId.length > 128) return;
      socket.leave(`tournament:${tournamentId}`);
    });
  });
}

const _tournamentIoTimer = setInterval(() => {
  try {
    attachTournamentSocketHandlers();
  } catch {
    // io がまだ無い間は次回に持ち越す
  }
  if (_tournamentIoAttached) clearInterval(_tournamentIoTimer);
}, 1000);
if (typeof _tournamentIoTimer.unref === "function") _tournamentIoTimer.unref();
attachTournamentSocketHandlers();
scheduleTournamentDeadlineCheck();
