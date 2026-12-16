import { prisma } from "./prisma";
import { decryptForDisplay } from "./dmCrypto";
import { dmRequestNeeded } from "./dmRequests";
import { sendWebPushToUser } from "./webPush";
import { invalidateNotificationCountCache } from "./notificationCountCache";

// 2026-12-12 連続スイープ 2341 #25: 平文メッセージ通知の種別。
// チャンネル／グループの全員へ届くため、オフライン者全員への
// Web Push 増幅 (500 人サーバーで 1 メッセージ最大約 500 件) を
// 防ぐべく Web Push 対象外にする (ソケットのバナー・OS通知・
// 効果音は従来通り)。メンションは type: "mention" で別経路のため
// Web Push は維持される。グループ内メンションは type が
// group_message のままのため、呼び出し側が forceWebPush で明示する。
const PLAIN_MESSAGE_TYPES = new Set(["channel_message", "group_message"]);
// 2026-12-12 連続スイープ 2341 #30: バッジ件数に影響しない種別。
// これらでは生成時のキャッシュ無効化をしない (平文ファンアウトで
// 全員のキャッシュを毎回捨てると 30 秒キャッシュが無意味になる)。
// 無音内部種別 (dm_request 等) も通知行を作らないため対象外。
const COUNT_NEUTRAL_TYPES = new Set([
  "channel_message",
  "group_message",
  "dm_request",
  "dm_request_accepted",
  "dm_request_cancelled",
  "friend_request",
]);

// 2026-12-12 日次 #1 (通知班): Web Push 通知タップ時の遷移先。
// 通知一覧ページの linkFor と同じ行き先にする (messageId 付きは該当
// メッセージへ直行)。分からなければ通知一覧へ逃がす。
function webPushUrlFor(params: {
  type: string;
  entityId?: string | null;
  serverId?: string | null;
  channelId?: string | null;
  messageId?: string | null;
  actorId?: string | null;
  actor?: { username?: string | null } | null;
}): string {
  const { type, entityId, serverId, channelId, messageId } = params;
  if (type === "bdr_post") return "/log?tab=bdr";
  if (type === "dm") return params.actorId ? `/dm/${params.actorId}` : "/notifications";
  if ((type === "mention" || type === "channel_message") && serverId && entityId) {
    return messageId
      ? `/servers/${serverId}/channels/${entityId}?message=${messageId}`
      : `/servers/${serverId}/channels/${entityId}`;
  }
  // 2026-12-13 連続スイープ 1541 #21: announcement も投稿へ (一覧 linkFor と同じ)。
  // group_call_ended は終わった通話への誘導にせず通知一覧へ (バナー側 toastMeta と同じ)。
  if (type === "group_call_ended") return "/notifications";
  if (type === "like" || type === "reaction" || type === "repost" || type === "comment" || type === "post" || type === "mention" || type === "announcement") {
    return entityId ? `/post/${entityId}` : "/notifications";
  }
  if (type === "follow" || type === "friend_accepted") {
    return params.actor?.username ? `/profile/${params.actor.username}` : "/notifications";
  }
  if (type === "follow_request") return "/settings?tab=privacy";
  if (type === "game_hosted") {
    return serverId && channelId && entityId
      ? `/servers/${serverId}/channels/${channelId}?game=${entityId}`
      : "/notifications";
  }
  // 2026-12-16 日次 #9: グループメンションは該当メッセージへ直行する。
  if (type.startsWith("group_") && entityId) return messageId ? `/groups/${entityId}?message=${messageId}` : `/groups/${entityId}`;
  return "/notifications";
}

// 2026-12-12 連続スイープ 1541 #12: Web Push のタグ。バナー側
// toastTag (RealtimeConnector) と同じ粒度 (DM=相手、グループ=会話、
// チャンネル=チャンネル、それ以外=種別+対象/相手) にし、ページ側
// OS 通知と衝突しないよう notif- 接頭辞を付ける。
function webPushTagFor(params: {
  type: string;
  entityId?: string | null;
  actorId?: string | null;
}): string {
  switch (params.type) {
    case "dm":
      return `notif-dm-${params.actorId || ""}`;
    case "group_message":
      return `notif-grp-${params.entityId || ""}`;
    case "channel_message":
    case "mention":
      return `notif-ch-${params.entityId || params.actorId || ""}`;
    default:
      return `notif-${params.type}-${params.entityId || params.actorId || ""}`;
  }
}

/**
 * これまで like / reaction / repost / follow / comment(返信) / mention(投稿本文でのメンション)
 * の各通知は Prisma で DB に保存されるだけで、リアルタイムには一切プッシュされていなかった。
 * (通知一覧を開いた時 or ポーリングでしか気づけず、DiscordやXに比べて反映が遅い原因になっていた)
 *
 * このプロジェクトは Next.js と Socket.IO を同一プロセス・同一ポートで動かすカスタムサーバー
 * (server.js) 構成のため、API Route からも `global._io` 経由で直接ソケットへプッシュできる。
 * DB保存と同じ場所で呼び出すことで、通知の種類を問わず確実に即時反映されるようにする。
 */
export async function pushNotification(params: {
  recipientId: string;
  type: string;
  actorId?: string | null;
  entityId?: string | null;
  preview?: string | null;
  serverId?: string | null;
  // ゲーム開催通知 (game_hosted) など、遷移先にチャンネルが必要な
  // 種別用の任意項目。DB の Notification 行には保存しない
  // (ソケット配信のペイロードにだけ載せる)。
  channelId?: string | null;
  contextLabel?: string | null;
  // 2026-12-09 連続スイープ 0741 #1: チャンネルメンション通知の
  // 遷移先に該当メッセージへの ?message= を付けるため、対象
  // メッセージ ID をペイロードに載せる (DB 行の messageId と同じ値)。
  // 投稿メンションでは未使用 (entityId=投稿ID のまま /post/ へ)。
  messageId?: string | null;
  // 2026-11-22 0741 #15: 引用の repost 行はバナーで「引用しました」と
  // 表示するため、引用かどうかをペイロードに載せる。
  isQuote?: boolean;
  // 2026-12-12 連続スイープ 2341 #25: 平文種別 (channel_message /
  // group_message) でも Web Push する明示指定。グループ内メンション
  // のように種別が平文と同一でもメンション相当の宛先だけに使う。
  forceWebPush?: boolean;
  // 2026-12-13 連続スイープ 0741 #17: サーバー／チャンネルミュート中の
  // メンション用。DB 行と赤バッジは作るがバナー・OS通知・効果音・
  // Web Push は出さない。バッジ件数キャッシュの無効化だけ行う。
  silent?: boolean;
  // 2026-12-10 連続スイープ 2341 #5: 返信 (comment) の親投稿ID。
  // entityId は返信自身の投稿IDのため、親スレッドを開いていても
  // 閲覧中判定が外れてバナー・OS通知・効果音が鳴っていた。親投稿IDを
  // ペイロードに載せ、クライアントは親スレッドURLで判定する。
  parentId?: string | null;
  actor?: { id: string; username: string; displayName: string; avatarUrl: string | null; isVerified?: boolean | null; isAdmin?: boolean | null } | null;
}) {
  try {
    // actor をあらかじめ持っている場合(例: 一斉配信で同じ送信者を何百人にも送る場合)は
    // 呼び出し側から渡してもらい、受信者ごとにDB問い合わせが走らないようにする
    let actor = params.actor ?? null;
    if (actor === null && params.actorId) {
      actor = await prisma.user.findUnique({
        where: { id: params.actorId },
        select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, isAdmin: true },
      });
    }
    // 2026-12-12 連続スイープ 2341 #30: 通知生成時に受信者の
    // バッジ件数キャッシュを無効化する。従来は既読化側でしか
    // 無効化されず、新着が最大 30 秒バッジに反映されなかった。
    // 件数に影響しない平文・無音内部種別では捨てない。
    // 2026-12-16 日次 #9: messageId 付き group_message はメンションの
    // DB行を持つため、バッジ件数キャッシュも無効化する。
    if (!COUNT_NEUTRAL_TYPES.has(params.type) || (params.type === "group_message" && params.messageId)) {
      invalidateNotificationCountCache(params.recipientId);
    }
    // 2026-12-12 日次 #1 (通知班): Web Push (タブを閉じていても届く)。
    // ソケットが無い環境でも送る。VAPID 未設定・購読無しの環境では
    // 送信側でスキップする。成否は本来の通知処理を止めない (await しない)。
    // actor 解決の後で行い、タイトルに表示名を載せる。
    // 2026-12-12 連続スイープ 2341 #25: 平文チャンネル／グループ
    // メッセージは全員ファンアウトのため Web Push 対象外
    // (forceWebPush 明示時のみ送る。メンション種別は対象のまま)。
    if (!params.silent && (!PLAIN_MESSAGE_TYPES.has(params.type) || params.forceWebPush)) {
      void sendWebPushToUser(params.recipientId, {
        title: actor?.displayName || "xcord",
        body: params.preview || params.contextLabel || "新しい通知があります",
        url: webPushUrlFor({ ...params, actor }),
        // 2026-12-12 連続スイープ 1541 #4: 無音内部種別の判定用に種別を渡す。
        type: params.type,
        // 2026-12-12 連続スイープ 1541 #12: タグは種別単位ではなく
        // 相手/チャンネル/会話単位にする (バナー側 toastTag と同じ粒度)。
        // 種別単位だと別相手・別チャンネルの通知が上書きで消えていた。
        tag: webPushTagFor(params),
      }).catch(() => {});
    }
    if (params.silent) return;
    const io = (global as any)._io;
    if (!io) return; // ローカルの `next dev` 単体起動時など、Socket.IOが無い環境では何もしない

    io.to(`user:${params.recipientId}`).emit("notification:new", {
      type: params.type,
      actorId: params.actorId || null,
      actor,
      entityId: params.entityId || null,
      preview: params.preview || null,
      serverId: params.serverId || null,
      channelId: params.channelId || null,
      messageId: params.messageId || null,
      contextLabel: params.contextLabel || null,
      isQuote: params.isQuote || false,
      parentId: params.parentId || null,
      createdAt: new Date().toISOString(),
      read: false,
    });
  } catch (err) {
    // 通知プッシュの失敗は本来のAPI処理(いいね自体など)を失敗させてはいけないため握りつぶす
    console.error("[pushNotification] failed", err);
  }
}

// 投稿とチャンネルメッセージは、DBへの保存が成功したサーバー側から配信する。
// クライアント起点の emit に依存しないため、複数端末・AI投稿・通信再接続時にも
// 同じ経路で確実にリアルタイム反映できる。
/**
 * timeline ルームはログイン中の全員が参加できるため、ここへ流す前に必ず通す共通ガード。
 * - 鍵アカウント (isPrivate) の投稿は、REST 側では非フォロワーに見えないのに
 *   ソケットだけ本文ごと全員へ届いてしまっていたため、配信対象から外す。
 *   (リポストは reposter 側が鍵アカウントでも同様に外す)
 * - 投票の myVotes は「配信元ユーザー本人の投票先」なので、他人へは空にして送る
 *   (トップの投票だけでなく引用先の投票も同様)。
 * 鍵かどうか判別できない場合 (author に isPrivate が無い) は DB で確認し、
 * 確認できなければ安全側 (配信しない) に倒す。
 * 戻り値が null のときは配信しない。
 */
// 2026-12-10 連続スイープ 1141 #2/#5: targeted 配信 (pushPostToUsers) では
// 呼び出し側が DB のフォロー関係・親しい友達・リスト所有者で配信先を検証済み
// のため、鍵アカ作者／鍵アカのリポスターでも落とさない。timeline ルーム全体へ
// 流す pushPost は従来どおり鍵アカを落とす (非フォロワーへ漏らさないため)。
// 引用の非公開除去・myVotes 空化は targeted でもそのまま行う。
async function guardTimelinePost(post: any, opts?: { allowPrivateAuthor?: boolean }): Promise<any | null> {
  if (!post) return null;
  if (!opts?.allowPrivateAuthor) {
    if (post.author?.isPrivate === true || post.repostedBy?.isPrivate === true) return null;
    if (post.author?.isPrivate === undefined) {
      const authorId = post.authorId || post.author?.id;
      if (!authorId) return null;
      const row = await prisma.user.findUnique({ where: { id: authorId }, select: { isPrivate: true } }).catch(() => null);
      if (!row || row.isPrivate) return null;
    }
  }
  // 2026-11-20 11:41 #3: 引用先の visibility が public でない引用と、
  // 引用元の作者が鍵アカウントの引用は配信ペイロードから除去する。
  // REST の shapePost は非フォロワーに quotePost を null にして隠すが、
  // ソケットは timeline ルーム全員へ届くため、ここで落とさないと
  // フォロワー限定・鍵アカの引用文が漏れる。ルーム内ではフォロワー
  // かどうかを区別できないため、鍵アカの引用は全員分を除去する
  // (安全側)。公開引用・引用なしは従来通り送る。
  let safePost = post;
  // 2026-12-12 連続スイープ 1941 #3: ゴミ箱 (deletedAt 付き) の引用先も除去する。
  // REST の shape は削除済み引用を null + quoteHidden にするのに、ライブ配信
  // (復元・編集・リポスト) だけ削除済み引用の本文・画像・投票が漏れていた。
  if (post.quotePost && (post.quotePost.visibility !== "public" || post.quotePost.author?.isPrivate === true || post.quotePost.deletedAt)) {
    // 2026-12-04 連続スイープ 1141 #7: 引用を除去するとき quoteHidden も立てる。
    // 立てないと PostCard は引用枠も「表示できません」注記も出さず、引用コメント
    // だけが残る (REST の shapePost は立てるためリロードすると注記が出る)。
    safePost = { ...post, quotePost: null, quoteHidden: true };
  }
  // 2026-12-09 連続スイープ 1941 #2: 引用先の投票の myVotes も空にする。
  // トップだけ空にしても、引用枠の PollDisplay (readOnly) が引用者の票に
  // ✓ を付けて他人の画面に漏れる (REST は閲覧者別に整形するためリロードで直る)。
  // 2026-12-16 連続スイープ 0341 #5: 冪等キー (clientRequestId) は
  // 配信ペイロードに含めない (作成・詳細・編集の除去方針と統一。
  // 復元・リポスト・削除時の親配信は投稿行をそのまま spread していた)。
  // 引用先の行にも同じキーが付いているため両方落とす。
  let next = safePost;
  if (next.clientRequestId !== undefined || next.quotePost?.clientRequestId !== undefined) {
    next = {
      ...next,
      clientRequestId: undefined,
      ...(next.quotePost ? { quotePost: { ...next.quotePost, clientRequestId: undefined } } : {}),
    };
  }
  if (next.poll && Array.isArray(next.poll.myVotes) && next.poll.myVotes.length > 0) {
    next = { ...next, poll: { ...next.poll, myVotes: [] } };
  }
  if (next.quotePost?.poll && Array.isArray(next.quotePost.poll.myVotes) && next.quotePost.poll.myVotes.length > 0) {
    next = { ...next, quotePost: { ...next.quotePost, poll: { ...next.quotePost.poll, myVotes: [] } } };
  }
  return next;
}

export async function pushPost(post: any): Promise<void> {
  try {
    const io = (global as any)._io;
    if (!io) return;
    const safe = await guardTimelinePost(post);
    if (!safe) return;
    io.to("timeline").emit("post:new", safe);
  } catch (err) {
    console.error("[pushPost] failed", err);
  }
}

// 2026-11-23 19:41 #3: 親しい友達 (visibility=close) 投稿の配信。
// timeline ルームは全員が参加するため close 投稿は流せず、対象者
// (投稿者が親しい友達に指定した人) の `user:<id>` ルームへ個別に送る。
// guardTimelinePost は鍵アカ・非公開引用の除去だけ行い、close 自体は
// 弾かない (送信先が閲覧可の対象者に限られるため)。
export async function pushPostToUsers(post: any, userIds: string[], opts?: { allowPrivateAuthor?: boolean }): Promise<void> {
  try {
    const io = (global as any)._io;
    if (!io || !userIds || userIds.length === 0) return;
    const safe = await guardTimelinePost(post, opts);
    if (!safe) return;
    for (const id of new Set(userIds)) {
      io.to(`user:${id}`).emit("post:new", safe);
    }
  } catch (err) {
    console.error("[pushPostToUsers] failed", err);
  }
}

/**
 * 返信のリアルタイム配信 (2026-11-20 11:41 #2)。
 * 詳細ページは post:deleted / post:updated しか購読しておらず、
 * 他人の新規返信がライブで届かなかったため、返信作成時にも
 * イベント `post:reply` を送る。ペイロードは { post } で、post は
 * pushPost と同じ整形済み投稿オブジェクト (parentId を含む)。
 * 配信先は timeline ルーム (詳細ページも参加している) で、公開返信
 * のみ送る。限定返信の本文を全員へ送らないため (pushPostUpdated と
 * 同じ条件)。quotePost は guardTimelinePost で #3 と同じく
 * 非公開引用を除去したものになる。
 */
/**
 * いいね/リポスト/引用件数のライブ更新 (2026-11-20 11:41 #10)。
 * reaction / repost ルートに重複実装されていたものをここへ集約
 * (2026-11-20 バックエンド小修正)。ペイロードは { postId, likes, reposts, quotes?, superLikes? } で、
 * ホーム／詳細ページの PostCard が `post:counts` として購読する。
 * quotes は渡されたときだけ含める (2026-11-28 0341 #13: 引用作成時に
 * 引用元へ最新の件数を配信し、詳細ページの「件の引用」をライブ更新する)。
 * superLikes も渡されたときだけ含める (2026-12-04 1141 #15: リアクション
 * 変更時にスーパーいいね件数を配信し、カードの表示をライブ更新する)。
 * 配信先は下記 #17 のとおり投稿の可視範囲で決める。
 */
// 2026-12-14 連続スイープ 1941 #17: 件数配信の送り先を投稿の可視範囲で
// 決める共通処理。public かつ非鍵アカ作者のときだけ timeline ルーム全体へ
// 送り、限定投稿 (followers/close/self)・鍵アカ作者の public 投稿・
// ゴミ箱入り投稿は閲覧可の層 (postAudienceUserIds / フォロワー＋作者)
// ＋行為者本人の user:<id> ルームへ targeted 配信する。従来は限定投稿の
// いいね/リポスト件数が timeline 全員へ届き、読めない人にも件数の増減が
// 漏れていた (投票集計の targeted 切替と非対称だった)。
// 投稿行の取得に失敗したら fail-closed で行為者本人だけに送る。
async function emitPostCounts(postId: string, payload: Record<string, unknown>, actorId?: string | null): Promise<void> {
  const io = (global as any)._io;
  if (!io) return;
  const rows = await prisma
    .$queryRaw<{ visibility: string; authorId: string; deletedAt: Date | null; authorPrivate: boolean }[]>`
      SELECT p.visibility, p."authorId", p."deletedAt", u."isPrivate" AS "authorPrivate"
      FROM "Post" p JOIN "User" u ON u.id = p."authorId"
      WHERE p.id = ${postId}
    `
    .catch(() => null);
  if (rows === null) {
    if (actorId) io.to(`user:${actorId}`).emit("post:counts", payload);
    return;
  }
  if (rows.length === 0) return;
  const { visibility, authorId, deletedAt, authorPrivate } = rows[0];
  const isPublic = !["followers", "close", "self"].includes(visibility);
  if (!deletedAt && isPublic && !authorPrivate) {
    io.to("timeline").emit("post:counts", payload);
    return;
  }
  let targets: string[];
  if (isPublic) {
    const followers = await prisma.follow
      .findMany({ where: { followingId: authorId }, select: { followerId: true } })
      .catch(() => [] as { followerId: string }[]);
    targets = [...followers.map((f) => f.followerId), authorId];
  } else {
    targets = await postAudienceUserIds(authorId, visibility);
  }
  if (actorId) targets.push(actorId);
  for (const id of new Set(targets)) {
    io.to(`user:${id}`).emit("post:counts", payload);
  }
}

export async function pushPostCounts(
  postId: string,
  likes: number,
  reposts: number,
  quotes?: number,
  superLikes?: number,
  opts?: { actorId?: string | null }
): Promise<void> {
  try {
    await emitPostCounts(
      postId,
      { postId, likes, reposts, ...(typeof quotes === "number" ? { quotes } : {}), ...(typeof superLikes === "number" ? { superLikes } : {}) },
      opts?.actorId
    );
  } catch (err) {
    console.error("[pushPostCounts] failed", err);
  }
}

// 2026-12-14 連続スイープ 1941 #8: post:reply ペイロードの組み立てを
// timeline 配信 (pushPostReply) と targeted 配信 (pushPostReplyToUsers) で
// 共有する。allowPrivateAuthor のときは鍵アカ作者でも落とさない
// (呼び出し側が送り先を閲覧可の層に検証済みの場合のみ)。
async function buildPostReplyPayload(
  post: any,
  opts?: { allowPrivateAuthor?: boolean }
): Promise<{ post: any; rootPostId: string; ancestorIds: string[] } | null> {
  if (!post || !post.parentId) return null;
  const safe = await guardTimelinePost(post, opts);
  if (!safe) return null;
  // 2026-11-21 B8 #5: ネストした返信（返信への返信）も詳細ページへ
  // ライブで届けるため、ルート投稿（スレッドの最上位）の ID を載せる。
  // 2026-12-10 連続スイープ 1141 #12: 親チェーンを最大 50 段まで辿る
  // (従来は 12 段で、13 段以上の深い返信が真のルートに届かなかった)。
  // 訪問済み集合で parentId の循環による無限ループも防ぐ。
  // 途中で親が見つからなければ直近の親をルートとする。
  let rootPostId: string = safe.parentId;
  let cursorParentId: string | null | undefined = safe.parentId;
  const visitedParentIds = new Set<string>();
  for (let guard = 0; guard < 50 && cursorParentId; guard += 1) {
    if (visitedParentIds.has(cursorParentId)) break;
    visitedParentIds.add(cursorParentId);
    let parent = await prisma.post.findUnique({ where: { id: cursorParentId }, select: { id: true, parentId: true } }).catch(() => null);
    if (!parent) {
      // 2026-12-10 連続スイープ 0341 #3: 途中の祖先が削除済みだと
      // findUnique は Prisma 拡張 (src/lib/prisma.ts) により null を返すため、
      // ウォークが生き残っている最深の祖先で止まり、rootPostId が誤判定になる。
      // 削除済み行として再取得してウォークを続ける (deletedAt を明示すると
      // 拡張の除外が外れる。internal/scheduled-posts/route.ts と同じ抜け道)。
      // 削除済み祖先の parentId が取れなければ直近の生存祖先をルートとする
      // (従来通り)。削除済み祖先を経由して辿れた場合、rootPostId は真の
      // スレッドルートになる。
      parent = await prisma.post.findFirst({ where: { id: cursorParentId, deletedAt: { not: null } }, select: { id: true, parentId: true } }).catch(() => null);
    }
    if (!parent) break;
    rootPostId = parent.id;
    cursorParentId = parent.parentId;
  }
  // 2026-12-10 連続スイープ 1941 #4: 祖先チェーンも載せる。rootPostId は
  // スレッドの真のルートだけを見るため、表示中の投稿が返信 (X) のとき
  // X の子孫への新規返信が詳細ページで破棄されていた。visitedParentIds は
  // 上の 50 段ウォークが実際に辿った祖先 (直接の親→…→ルート) そのもの
  // なので、チェーンはウォークと整合する (50 段を超える祖先は従来通り
  // 届かない。削除済み祖先は再取得で辿れており、行が見つからなかった
  // 祖先 ID も論理的な祖先としてチェーンに入るが、削除済み投稿の詳細
  // ページは開けないため受信側で誤って採用されることはない)。
  // 2026-12-11 連続スイープ 0341 #11: ネスト返信の「@X への返信」ラベル用に、
  // 直接の親の作者名をペイロードへ載せる。クライアントは threadAuthorByIdRef
  // に無い親 (101件目以降への返信など) だとラベルを付けられず、REST 再取得分
  // と食い違うため。親が見つからなければ付けない (従来通り)。
  let replyPost = safe;
  try {
    const directParent = await prisma.post
      .findUnique({ where: { id: safe.parentId }, select: { author: { select: { username: true } } } })
      .catch(() => null);
    if (directParent?.author?.username) replyPost = { ...safe, replyToUsername: directParent.author.username };
  } catch {
    /* 付けられなければ従来通り */
  }
  return { post: replyPost, rootPostId, ancestorIds: Array.from(visitedParentIds) };
}

export async function pushPostReply(post: any): Promise<void> {
  if (!post || !post.parentId || post.visibility !== "public") return;
  try {
    const io = (global as any)._io;
    if (!io) return;
    const payload = await buildPostReplyPayload(post);
    if (!payload) return;
    io.to("timeline").emit("post:reply", payload);
  } catch (err) {
    console.error("[pushPostReply] failed", err);
  }
}

// 2026-12-14 連続スイープ 1941 #8: 限定返信・鍵アカ返信の targeted 配信。
// pushPostReply は public かつ非鍵アカの返信しか timeline へ送れないため、
// 限定返信 (followers/close/self) と鍵アカ作者の public 返信は詳細ページへ
// ライブで届かなかった。呼び出し側が閲覧可の層 (フォロワー／親しい友達／
// 作者本人) を DB で検証して userIds に渡すこと。ペイロードは
// pushPostReply と同形 ({ post, rootPostId, ancestorIds })。
export async function pushPostReplyToUsers(post: any, userIds: string[]): Promise<void> {
  if (!post || !post.parentId || !userIds || userIds.length === 0) return;
  try {
    const io = (global as any)._io;
    if (!io) return;
    const payload = await buildPostReplyPayload(post, { allowPrivateAuthor: true });
    if (!payload) return;
    for (const id of new Set(userIds)) {
      io.to(`user:${id}`).emit("post:reply", payload);
    }
  } catch (err) {
    console.error("[pushPostReplyToUsers] failed", err);
  }
}

// 2026-12-08 0341 #6: 限定返信の件数だけを親へ配信する (本文を含まない)。
// pushPostReply は public 以外を返さないため、post:counts { replies } で送る。
export async function pushPostReplyCount(
  parentId: string,
  replies: number,
  opts?: { actorId?: string | null; targetUserIds?: string[] }
): Promise<void> {
  try {
    const io = (global as any)._io;
    if (!io) return;
    // 2026-12-14 連続スイープ 1941 #8: 呼び出し側が送り先を検証済みなら
    // その層だけへ送る (限定返信の復元など)。未指定時は #17 と同じく
    // 親投稿の可視範囲で決める (限定・鍵アカの親の返信件数を timeline
    // 全員へ流さない)。
    if (opts?.targetUserIds) {
      for (const id of new Set(opts.targetUserIds)) {
        io.to(`user:${id}`).emit("post:counts", { postId: parentId, replies });
      }
      return;
    }
    await emitPostCounts(parentId, { postId: parentId, replies }, opts?.actorId);
  } catch (err) {
    console.error("[pushPostReplyCount] failed", err);
  }
}

export function pushChannelMessage(message: any, channelId: string) {
  try {
    const io = (global as any)._io;
    if (!io) return;
    io.to(`channel:${channelId}`).emit("channel:new", message);
  } catch (err) {
    console.error("[pushChannelMessage] failed", err);
  }
}

/**
 * チャンネルメッセージの編集・ピン留め切替のリアルタイム配信 (2026-11-23 RT-P0-1)。
 * pushChannelMessage と同じ `channel:<id>` ルームへ、更新済みメッセージ全文を
 * `channel:edit` で送る。PATCH は user / reactions を含まない生行を返すため、
 * 受信側は既存メッセージへマージする (DM の dm:edited と同じ方式)。
 */
export function pushChannelMessageEdited(message: any, channelId: string) {
  try {
    const io = (global as any)._io;
    if (!io) return;
    io.to(`channel:${channelId}`).emit("channel:edit", message);
  } catch (err) {
    console.error("[pushChannelMessageEdited] failed", err);
  }
}

/**
 * チャンネルメッセージの削除のリアルタイム配信 (2026-11-23 RT-P0-1)。
 * ペイロードは { id } のみ (DM の dm:deleted と同じ)。
 */
export function pushChannelMessageDeleted(channelId: string, msgId: string) {
  try {
    const io = (global as any)._io;
    if (!io) return;
    io.to(`channel:${channelId}`).emit("channel:delete", { id: msgId });
  } catch (err) {
    console.error("[pushChannelMessageDeleted] failed", err);
  }
}

// AIが生成した投稿・チャンネルメッセージも通常投稿と同じ配信経路へ統一する。
// 19:41 #1: AI 返信は元投稿の visibility を引き継ぐため、限定投稿への
// 返信が timeline ルーム全体へ漏れる。作成時と同じ条件
// (公開トップレベル投稿のみ) で配信する。AI 返信は常に返信
// (parentId 付き) のため、実質ここからは配信されない
// (通常の返信は POST /api/posts から post:reply で配信される)。
// AI 自動投稿・サイト更新 (トップレベル公開) は従来通り配信される。
export function pushAiPost(post: any) {
  if (!post || post.parentId || post.visibility !== "public") return;
  void pushPost(post);
}

export function pushAiChannelMessage(message: any, channelId: string) {
  pushChannelMessage(message, channelId);
}

/**
 * DM通話ログ(発信/不在着信/応答/終了)の作成・更新を、発信者・着信者の両方へ即時プッシュする。
 * これまでDMページは60秒ポーリング (`refreshInterval: 60000`) でしか通話履歴を取得しておらず、
 * かつ実際に再取得をトリガーする仕組み(`dm:call-ended` イベント)もどこからも発火されていなかった
 * ため、「不在着信がDMに表示されるのが遅い」原因になっていた。DBへの書き込みと同じ場所で
 * 呼び出すことで、双方の画面(DM一覧・DM会話)に即座に反映される。
 */
export function pushDmCallUpdate(params: {
  fromId: string;
  toId: string;
  callId: string;
  // 通話の状態。"end" かつ status が missed の時、着信側に「不在着信」通知を出すために使う
  phase?: "start" | "answer" | "end";
  status?: string;
  video?: boolean;
  fromName?: string | null;
}) {
  try {
    const io = (global as any)._io;
    if (!io) return; // ローカルの `next dev` 単体起動時など、Socket.IOが無い環境では何もしない
    const payload = {
      callId: params.callId,
      fromId: params.fromId,
      toId: params.toId,
      phase: params.phase ?? null,
      status: params.status ?? null,
      video: !!params.video,
      fromName: params.fromName ?? null,
    };
    io.to(`user:${params.fromId}`).emit("dm:call-log", payload);
    io.to(`user:${params.toId}`).emit("dm:call-log", payload);
  } catch (err) {
    console.error("[pushDmCallUpdate] failed", err);
  }
}

export function pushServerEvent(serverId: string, event: string, payload: any = {}) {
  try {
    const io = (global as any)._io;
    if (!io || !serverId) return;
    io.to(`server:${serverId}`).emit(event, { serverId, ...payload });
  } catch (err) {
    console.error(`[pushServerEvent] failed`, err);
  }
}
export function pushUserEvent(userId: string, event: string, payload: any = {}) {
  try {
    const io = (global as any)._io;
    if (!io || !userId) return;
    io.to(`user:${userId}`).emit(event, payload);
  } catch (err) {
    console.error(`[pushUserEvent] failed`, err);
  }
}


/**
 * DM のリアルタイム配信。
 * - メッセージ申請が承認前 (受信者が送信者をフォローしておらず、申請が accepted でない)
 *   のときは、受信者へ `dm:new` も `notification:new` (type dm) も送らない。
 *   承認前の本文がトースト／OS通知や開いている会話画面に漏れるのを防ぐ。
 *   送信者本人の端末へは `dm:new` を送る (POST のレスポンスでも楽観追加されるが、
 *   送信者の別端末にも即時反映させるため)。
 * - 受信者の通知設定が "none" のときは `notification:new` のみ送らない
 *   (会話を開いていれば `dm:new` で即時反映される)。
 * - 2026-11-23 設定班 0741 #2: 受信者が送信者をミュートしている場合も
 *   `notification:new` を送らない。/api/unread・/api/dm はミュート相手の
 *   未読を 0 化済みのため、従来はバッジは出ないのにバナーと OS通知だけ
 *   鳴る不整合になっていた。`dm:new` 自体は送る (会話を開いているときの
 *   即時反映のため。ミュートは受信側の通知抑制で、送信の遮断ではない)。
 * - 承認状況・設定の判定に失敗した場合は fail-closed (受信者へ配信しない)。
 */
/**
 * DM の既読を送信者へリアルタイムに知らせる (2026-11-26 1341 #4)。
 * 従来は既読化時に pushUnreadChanged([me]) だけで、送信者側の「既読」
 * 表示は SWR の 30 秒ポーリングまで付かなかった。pushDmMessage と同じ
 * `dm:<id1>:<id2>` 部屋へ送るため、会話を開いている送信者の画面に即届く。
 * ペイロードは { readerId, partnerId, readAt }。受信側は readerId が
 * 相手（＝自分が送ったメッセージを読んだ人）のときだけ、自分の送信分を
 * read:true に楽観更新する。承認前・ブロック時は read ルートが早期 return
 * するため、ここは呼ばれない（嘘の既読を送らない）。
 */
export function pushDmRead(readerId: string, partnerId: string) {
  try {
    const io = (global as any)._io;
    if (!io || !readerId || !partnerId) return;
    const room = [readerId, partnerId].sort().join(":");
    // 2026-12-14 連続スイープ 1341 次点: dm 部屋だけだと会話を開いて
    // いない側 (DM一覧・別端末) に既読が届かず最大60秒古いままだった。
    // 両者の user: 部屋も含め、1回の io.to([...]) で重複排除して送る。
    io.to([`dm:${room}`, `user:${readerId}`, `user:${partnerId}`]).emit("dm:read", { readerId, partnerId, readAt: new Date().toISOString() });
  } catch (err) {
    console.error("[pushDmRead] failed", err);
  }
}

export async function pushDmMessage(message: any) {
  if (!message?.senderId || !message?.receiverId) return;
  const io = (global as any)._io;
  // 本文は保存時に暗号化されているため、ソケット配信では復号したものを送る
  // (decrypt は平文をそのまま返すので、呼び出し側で復号済みでも安全)。
  const view = {
    ...message,
    content: decryptForDisplay(message.content ?? ""),
    replyTo: message.replyTo ? { ...message.replyTo, content: decryptForDisplay(message.replyTo.content ?? "") } : message.replyTo,
  };
  let needsRequest = true;
  let muted = false;
  // 2026-12-13 連続スイープ 2141 #18: 新着配信だけブロック確認が無く、
  // 送信処理中に受信者がブロックすると履歴 403 なのに dm:new＋本文
  // バナー＋Push が届いた。編集・削除・リアクション共通ゲート
  // (dmLiveDeliveryNeedsRequest) と同じく双方向ブロックを見て、
  // ブロック時は送信者本人の端末にだけ送る (fail-closed)。
  let blockedPair = false;
  // 2026-12-13 連続スイープ 0541 #25: 消えるメッセージ (expiresAt 付き) や
  // スクショ防止ONの会話では、Web Push 通知に本文を入れない (期限後も
  // 通知に本文が残ってしまうため)。判定できない場合は安全側で隠す。
  let hidePushBody = !!view.expiresAt;
  try {
    const [requestNeeded, blockRow] = await Promise.all([
      dmRequestNeeded(message.senderId, message.receiverId),
      prisma.block.findFirst({
        where: {
          OR: [
            { blockerId: message.senderId, blockedId: message.receiverId },
            { blockerId: message.receiverId, blockedId: message.senderId },
          ],
        },
        select: { id: true },
      }),
    ]);
    needsRequest = requestNeeded;
    blockedPair = !!blockRow;
    if (blockedPair) needsRequest = true;
    if (!needsRequest) {
      // 2026-12-14 連続スイープ 1341 次点: 二次チェック (ミュート・
      // スクショ防止) の失敗を外側 catch に流すと needsRequest=false の
      // まま muted=false で通知・Push まで fail-open していた。二次
      // チェック失敗時は通知・Push だけ止める (dm:new 自体は申請判定
      // 済みのため送る)。
      try {
      const [setting, senderSetting, mutedByReceiver] = await Promise.all([
        prisma.dMNotifySetting.findUnique({
          where: { userId_partnerId: { userId: message.receiverId, partnerId: message.senderId } },
          select: { level: true, screenshotProtection: true },
        }),
        prisma.dMNotifySetting.findUnique({
          where: { userId_partnerId: { userId: message.senderId, partnerId: message.receiverId } },
          select: { screenshotProtection: true },
        }),
        // 2026-11-23 設定班 0741 #2: 受信者による送信者のミュートも見る。
        prisma.mute.findFirst({
          where: { muterId: message.receiverId, mutedId: message.senderId },
          select: { id: true },
        }),
      ]);
      muted = setting?.level === "none" || !!mutedByReceiver;
      if (setting?.screenshotProtection || senderSetting?.screenshotProtection) hidePushBody = true;
      } catch (secondaryErr) {
        console.error("[pushDmMessage] mute/privacy check failed", secondaryErr);
        muted = true;
        hidePushBody = true;
      }
    }
  } catch (err) {
    console.error("[pushDmMessage] request/mute check failed", err);
    hidePushBody = true;
    // fail-closed: 承認状況が分からなければ受信者へ配信しない
  }
  if (!needsRequest) {
    const room = [message.senderId, message.receiverId].sort().join(":");
    // 2026-12-14 連続スイープ 2141 #24: 成立済み会話でも dm: 部屋
    // だけでなく両者の user: 部屋へも送る (編集・削除・既読・
    // リアクションと同じ)。従来は送信者の他端末・DM一覧に届かず、
    // 最大60秒古いプレビューだった。1回の io.to([...]) で重複排除。
    if (io) io.to([`dm:${room}`, `user:${message.senderId}`, `user:${message.receiverId}`]).emit("dm:new", view);
    if (!muted) {
      // 2026-12-13 連続スイープ 1541 #1: 消える/スクショ防止メッセージは
      // バナー・OS通知でも本文を出さない (Web Push の hidePushBody と同じ判定)。
      // hidePreview を付け、クライアントは定型文に差し替える。
      if (io) io.to(`user:${message.receiverId}`).emit("notification:new", { type: "dm", from: message.senderId, message: view, hidePreview: hidePushBody });
      // 2026-12-12 日次 #1 (通知班): DM も Web Push で届ける
      // (ミュート/通知なしの相手には送らない。成否は処理を止めない)。
      void (async () => {
        const sender = await prisma.user.findUnique({
          where: { id: message.senderId },
          select: { displayName: true },
        }).catch(() => null);
        await sendWebPushToUser(message.receiverId, {
          title: sender?.displayName || "xcord",
          body: hidePushBody
            ? "新しいメッセージが届きました"
            : (view.content || "").slice(0, 140) || "新しいメッセージが届きました",
          url: `/dm/${message.senderId}`,
          // 2026-12-12 連続スイープ 1541 #4/#12: 種別を渡し (dnd 抑制は
          // 送信側で判定)、タグは相手単位にする (別相手の DM が
          // 上書きで消えないように)。
          type: "dm",
          tag: `notif-dm-${message.senderId}`,
        });
      })().catch(() => {});
    }
  } else {
    // 承認前は受信者に届けないが、送信者本人の全端末へは即時反映させる
    if (io) io.to(`user:${message.senderId}`).emit("dm:new", view);
  }
  // 未読バッジは /api/unread・/api/dm 側が申請中／DM通知なし／ミュートを
  // 除外して集計するため、ここは送ってよい (内容は含まず、再取得した数が
  // 0 ならバッジは出ない)。
  // 2026-11-29 連続スイープ 1541 #37: 従来このコメントはミュート除外を
  // バッジ側が行うと主張していたが、実際は /api/unread・/api/dm が
  // prisma.mute を参照しておらず主張は誤りだった。本修正で両 API に
  // ミュート除外を追加し、コメントの主張どおりにした。
  // #18: ブロック時は未読の合図も送らない (バッジ集計は除外済みだが、
  // 新着のタイミング自体をブロック相手へ知らせない)。
  // 2026-12-14 連続スイープ 1341 次点: 申請中・クールダウン中
  // (needsRequest) は未読の合図も送らない。バッジ集計は除外済みでも、
  // unread:changed のタイミング自体で送信時刻が受信者に漏れていた。
  if (io && !blockedPair && !needsRequest) io.to(`user:${message.receiverId}`).emit("unread:changed", { kind: "dm", partnerId: message.senderId });
}

/**
 * 未読数が変わった可能性があることを、対象ユーザーの全端末へ知らせる。
 * クライアントは受け取ると /api/unread などを再取得して、赤バッジを最新化する。
 * 既読API(自分の他の端末のバッジを消す)や、チャンネル新着(メンバー全員のバッジを増やす)で使う。
 */
export function pushUnreadChanged(userIds: string[], payload: Record<string, any> = {}) {
  try {
    const io = (global as any)._io;
    if (!io || !userIds?.length) return;
    const rooms = Array.from(new Set(userIds)).map((id) => `user:${id}`);
    io.to(rooms).emit("unread:changed", payload);
  } catch (err) {
    console.error("[pushUnreadChanged] failed", err);
  }
}

/**
 * ステータス(オンライン/退席中/取り込み中)・オンライン非表示の設定変更を、
 * Socket.IOサーバー側の在席情報へ直接反映する。クライアントのemitに頼ると、
 * 古いタブの設定で上書きされたり、emit自体が欠落して表示がずれるため、APIが正とする。
 */
// 2026-12-13 連続スイープ 0741 #23: 通知行を削除した側の共通後処理。
// 生成時 (pushNotification) と違い削除経路はバッジ件数キャッシュの
// 無効化も他端末への unread:changed も無く、ベル件数が最大30秒
// 古いままだった。削除した受信者全員分をここでまとめて行う。
export function notifyNotificationsRemoved(userIds: string[]) {
  const ids = Array.from(new Set((userIds || []).filter(Boolean)));
  if (ids.length === 0) return;
  for (const id of ids) invalidateNotificationCountCache(id);
  pushUnreadChanged(ids, { kind: "notifications" });
}

export function pushPresenceSettings(userId: string, settings: { hidden?: boolean; status?: string }) {
  try {
    const ctl = (global as any)._presenceControl;
    if (!ctl || !userId) return;
    ctl.apply(userId, settings);
  } catch (err) {
    console.error("[pushPresenceSettings] failed", err);
  }
}

// 2026-12-13 1341 #13: DM のライブ配信ゲート (リアクション・編集・削除
// 共通)。
// 2026-12-14 連続スイープ 1341 #3: フォロー判定は「受信者が行為者を
// フォロー」方向だけに限定する。従来の対称判定 (どちらかのフォロー)
// では、A が B をフォローしただけで申請中 (pending) の A→B 編集本文・
// リアクション・削除が承認前の B へライブで漏れた。accepted は
// どちら向きでも成立済み会話として通す (承認した側が返信前に操作
// しても相手に届く)。ブロックと却下・取消クールダウン (24h) は
// 除外する。hiddenCheck があれば、取消・却下前のメッセージ自体は
// 承認後も相手へライブ配信しない (2026-12-13 1341 #3)。
// 例外時は fail-closed (true) を返す。
async function dmLiveDeliveryNeedsRequest(
  senderId: string,
  receiverId: string,
  hiddenCheck?: { fromUserId: string; toUserId: string; createdAt: Date | string } | null
): Promise<boolean> {
  try {
    const [blocked, follows, accepted, declinedRows, hiddenRow] = await Promise.all([
      prisma.block.findFirst({
        where: { OR: [{ blockerId: senderId, blockedId: receiverId }, { blockerId: receiverId, blockedId: senderId }] },
        select: { id: true },
      }),
      prisma.follow.findUnique({
        where: { followerId_followingId: { followerId: receiverId, followingId: senderId } },
        select: { followerId: true },
      }),
      prisma.dMRequest.findFirst({
        where: {
          OR: [{ fromUserId: senderId, toUserId: receiverId }, { fromUserId: receiverId, toUserId: senderId }],
          status: "accepted",
        },
        select: { id: true },
      }),
      prisma.dMRequest.findMany({
        where: {
          OR: [{ fromUserId: senderId, toUserId: receiverId }, { fromUserId: receiverId, toUserId: senderId }],
          status: { in: ["declined", "cancelled"] },
        },
        select: { declinedAt: true, createdAt: true },
      }),
      hiddenCheck
        ? prisma.dMRequest.findUnique({
            where: { fromUserId_toUserId: { fromUserId: hiddenCheck.fromUserId, toUserId: hiddenCheck.toUserId } },
            select: { hiddenBeforeAt: true },
          })
        : Promise.resolve(null),
    ]);
    if (
      hiddenCheck &&
      hiddenRow?.hiddenBeforeAt &&
      new Date(hiddenCheck.createdAt).getTime() <= hiddenRow.hiddenBeforeAt.getTime()
    ) {
      return true;
    }
    const declinedInCooldown = !accepted && declinedRows.some((r) => {
      const declinedAt = r.declinedAt ?? r.createdAt;
      return declinedAt && Date.now() - new Date(declinedAt).getTime() < 24 * 60 * 60 * 1000;
    });
    return !!blocked || declinedInCooldown || (!follows && !accepted);
  } catch (err) {
    console.error("[dmLiveDeliveryNeedsRequest] request check failed", err);
    return true;
  }
}

export async function pushDmReaction(senderId: string, receiverId: string, data: any) {
  const io = (global as any)._io;
  if (!io || !senderId || !receiverId) return;
  // 21:41 #3 (ソケット側): 承認前は受信者へ送らず、送信者本人の端末に
  // だけ送る (ブロック/承認前の相手にリアクションがライブで届かない
  // ようにする)。呼び出し元は await していないため、内部で例外を
  // 握りつぶして未処理の rejected promise にしない。
  // 2026-12-13 連続スイープ 0541 #24: 対称判定 (上の共通ゲート)。
  // 2026-12-13 1341 #3: 取消・却下前のメッセージへのリアクションも
  // 相手へ出さないため、対象メッセージの送信方向・時刻で境界を見る。
  let hiddenCheck: { fromUserId: string; toUserId: string; createdAt: Date } | null = null;
  // 2026-12-14 連続スイープ 1341 次点: 境界 (hiddenBeforeAt) の
  // 二次チェック失敗・対象不在を握りつぶすと境界なし判定で
  // fail-open していた。確認できない場合は行為者本人だけへ送る。
  let hiddenCheckFailed = false;
  if (data?.messageId) {
    try {
      const target = await prisma.directMessage.findUnique({
        where: { id: data.messageId },
        select: { senderId: true, receiverId: true, createdAt: true },
      });
      if (target) hiddenCheck = { fromUserId: target.senderId, toUserId: target.receiverId, createdAt: target.createdAt };
      else hiddenCheckFailed = true;
    } catch {
      hiddenCheckFailed = true;
    }
  }
  const needsRequest = hiddenCheckFailed || (await dmLiveDeliveryNeedsRequest(senderId, receiverId, hiddenCheck));
  try {
    if (!needsRequest) {
      io.to([`dm:${[senderId, receiverId].sort().join(":")}`, `user:${senderId}`, `user:${receiverId}`]).emit("dm:reaction", data);
    } else {
      io.to(`user:${senderId}`).emit("dm:reaction", data);
    }
  } catch (err) {
    console.error("[pushDmReaction] failed", err);
  }
}

/**
 * グループへの招待を、グループ部屋の全員へ即時反映する
 * (2026-11-19 13:41 #4)。ペイロードはページ班との取り決め通り
 * { groupId, userId }。
 * 2026-11-24 1341 #11: 招待された本人はまだ group:<id> 部屋に入って
 * いないため、部屋への emit だけでは届かない。本人の user:<id> 部屋
 * (全ソケットが接続時に参加) へも同じイベントを送り、画面側の
 * onMemberAdded 内の自分向け「グループに追加されました」トーストが
 * 発火するようにする。招待の通知 (pushNotification) とは別経路。
 * 既存メンバーへの再招待は API 側で alreadyMember として弾かれるため、
 * 二重トーストにはならない。
 */
/**
 * グループの変更をメンバー全員の user:<id> 部屋へも送る。
 * group:<id> 部屋だけでは、グループ画面を開いていないメンバー
 * (DM一覧の RealtimeConnector) に届かないため。
 * 2026-12-07 連続スイープ 2141 #6: DM一覧のグループ名・アイコン・人数を
 * 最大60秒のポーリング待ちなしに更新する。
 * 注意: group:member-removed には使わないこと。VoiceCallContext の受信処理は
 * userId を見ず、通話中のグループと一致すれば leave() するため、残り全員へ
 * 送ると通話中の全員が通話から抜けてしまう。
 */
// 2026-12-13 1341 #23: group:<id> 部屋・メンバー全員の user:<id> 部屋・
// 追加対象本人の user:<id> 部屋を 1 回の io.to([...rooms]) で指定する。
// 従来は経路ごとに別々に emit していたため、複数部屋に入っている
// 同じソケットへ 2〜3 重に届いた。io.to(配列) は部屋をまたいでも
// ソケットごとに 1 回だけ配信する。メンバー取得に失敗した場合は
// group 部屋＋追加対象本人だけへ送る (招待対象本人はまだ group 部屋に
// 入っていないため user: 部屋が必須)。
function emitToGroupRooms(
  conversationId: string,
  event: string,
  payload: Record<string, unknown>,
  extraUserIds: string[] = []
) {
  const emit = (memberIds: string[]) => {
    const io = (global as any)._io;
    if (!io) return;
    const rooms = [
      `group:${conversationId}`,
      ...Array.from(new Set([...memberIds, ...extraUserIds])).map((id) => `user:${id}`),
    ];
    try {
      io.to(rooms).emit(event, payload);
    } catch {}
  };
  prisma.groupMember
    .findMany({ where: { conversationId }, select: { userId: true } })
    .then((members) => emit(members.map((m) => m.userId)))
    .catch(() => emit([]));
}

// 2026-12-13 1341 #24: 追加対象は複数人を受け付け、ペイロードに
// userIds (全員) を入れる。userId は従来互換で先頭の1人。
// グループ作成時に全員分を1回で送れるようにするため。
export function pushGroupMemberAdded(conversationId: string, userId: string | string[]) {
  try {
    const io = (global as any)._io;
    const userIds = (Array.isArray(userId) ? userId : [userId]).filter(Boolean);
    if (!io || !conversationId || userIds.length === 0) return;
    emitToGroupRooms(
      conversationId,
      "group:member-added",
      { groupId: conversationId, userId: userIds[0], userIds },
      userIds
    );
  } catch (err) {
    console.error("[pushGroupMemberAdded] failed", err);
  }
}

/**
 * グループ名・アイコン・onlyAdminsInvite・プライバシーの変更を、
 * グループ部屋の全員へ即時反映する (2026-11-19 13:41 #12)。
 * ペイロードはページ班との取り決め通り { groupId }。
 * クライアント側は group:updated を受けて mutateGroup() する。
 */
export function pushGroupUpdated(conversationId: string) {
  try {
    const io = (global as any)._io;
    if (!io || !conversationId) return;
    // 2026-12-07 連続スイープ 2141 #6: DM一覧の RealtimeConnector にも
    // 届けるためメンバー全員の user: 部屋も含める。
    // 2026-12-13 1341 #23: 1 回の io.to([...rooms]) にまとめて重複排除。
    emitToGroupRooms(conversationId, "group:updated", { groupId: conversationId });
  } catch (err) {
    console.error("[pushGroupUpdated] failed", err);
  }
}

/**
 * グループメッセージのソケット配信。
 * 2026-11-24 1341 #6: ブロック関係のあるメンバーへは届けない。部屋全体への
 * emit だと除外できないため、audienceUserIds が渡された場合は各人の
 * user:<id> 部屋へ個別に送る (通知の pushNotification と同じ方式。
 * 画面側はイベント名 "group:new" で受けるため、部屋が変わっても同じ
 * ハンドラで処理される)。省略時は従来通り group:<id> 部屋全体へ送る。
 */
export function pushGroupMessage(conversationId: string, message: any, audienceUserIds?: string[]) {
  // 本文は保存時に暗号化されているため、ソケット配信では復号したものを送る
  // (decrypt は平文をそのまま返すので、呼び出し側で復号済みでも安全)。
  const view = message
    ? {
        ...message,
        content: decryptForDisplay(message.content ?? ""),
        replyTo: message.replyTo ? { ...message.replyTo, content: decryptForDisplay(message.replyTo.content ?? "") } : message.replyTo,
      }
    : message;
  try {
    const io = (global as any)._io;
    if (!io) return;
    if (audienceUserIds && audienceUserIds.length > 0) {
      // 2026-12-14 連続スイープ 1341 #5: 引用元送信者をブロックして
      // いる受信者には引用 (全文・画像) を除いたビューを送る。従来は
      // 送信者とのブロックだけ除外し、引用経由でブロック相手の全文が
      // ライブ配信されていた。判定失敗時は全員分の引用を除く
      // (fail-closed)。
      const replySenderId = view?.replyTo?.sender?.id || view?.replyTo?.senderId || null;
      if (!replySenderId || view.replyTo?.deleted || view.replyTo?.expired) {
        for (const userId of audienceUserIds) {
          io.to(`user:${userId}`).emit("group:new", { conversationId, message: view });
        }
        return;
      }
      const stripped = { ...view, replyTo: { id: view.replyTo.id, deleted: true } };
      void (async () => {
        let blockedRecipients = new Set<string>();
        try {
          // 2026-12-16 日次 #17: 引用ブロック判定は双方向 (履歴GETと揃える)。
          // 被ブロック者へも引用全文をライブ配信しない。
          const blocks = await prisma.block.findMany({
            where: {
              OR: [
                { blockerId: { in: audienceUserIds }, blockedId: replySenderId },
                { blockerId: replySenderId, blockedId: { in: audienceUserIds } },
              ],
            },
            select: { blockerId: true, blockedId: true },
          });
          blockedRecipients = new Set(
            blocks.map((b) => (b.blockerId === replySenderId ? b.blockedId : b.blockerId))
          );
        } catch (err) {
          console.error("[pushGroupMessage] reply block check failed", err);
          blockedRecipients = new Set(audienceUserIds);
        }
        for (const userId of audienceUserIds) {
          io.to(`user:${userId}`).emit("group:new", {
            conversationId,
            message: blockedRecipients.has(userId) ? stripped : view,
          });
        }
      })();
    } else {
      // audience 未指定の部屋全体配信では受信者ごとの判定ができない
      // ため、引用がある場合は引用を除いて送る (fail-closed)。
      const safeView = view?.replyTo && !view.replyTo.deleted && !view.replyTo.expired
        ? { ...view, replyTo: { id: view.replyTo.id, deleted: true } }
        : view;
      io.to(`group:${conversationId}`).emit("group:new", { conversationId, message: safeView });
    }
  } catch (err) {
    console.error("[pushGroupMessage] failed", err);
  }
}

/**
 * DM メッセージの編集・削除も、送信者・受信者の両画面へ即時反映する。
 * pushDmMessage と同じ申請ゲート: 承認前は受信者へ送らず、送信者本人の端末にだけ送る
 * (承認前に受信者が編集後の本文だけ見ることがないようにする)。
 */
export async function pushDmMessageEdited(message: any) {
  const io = (global as any)._io;
  if (!io || !message?.senderId || !message?.receiverId || !message?.id) return;
  const view = {
    ...message,
    content: decryptForDisplay(message.content ?? ""),
    replyTo: message.replyTo ? { ...message.replyTo, content: decryptForDisplay(message.replyTo.content ?? "") } : message.replyTo,
  };
  // 2026-12-13 1341 #13: 方向依存の dmRequestNeeded から対称判定へ。
  // 取消・却下前のメッセージの編集本文も相手へ出さない (#3)。
  const needsRequest = await dmLiveDeliveryNeedsRequest(message.senderId, message.receiverId, {
    fromUserId: message.senderId,
    toUserId: message.receiverId,
    createdAt: message.createdAt,
  });
  if (!needsRequest) {
    const room = [message.senderId, message.receiverId].sort().join(":");
    // 2026-12-14 連続スイープ 1341 次点: dm 部屋だけだと会話を開いて
    // いない側の DM一覧プレビューが最大60秒古いままだった。両者の
    // user: 部屋も含めて1回で送る (RealtimeConnector が一覧へ転送)。
    io.to([`dm:${room}`, `user:${message.senderId}`, `user:${message.receiverId}`]).emit("dm:edited", view);
  } else {
    io.to(`user:${message.senderId}`).emit("dm:edited", view);
  }
}

export async function pushDmMessageDeleted(senderId: string, receiverId: string, msgId: string, createdAt?: Date | string) {
  const io = (global as any)._io;
  if (!io || !senderId || !receiverId || !msgId) return;
  const payload = { id: msgId, senderId, receiverId };
  // 2026-12-13 1341 #13: 編集・リアクションと同じ対称判定。
  const needsRequest = await dmLiveDeliveryNeedsRequest(
    senderId,
    receiverId,
    createdAt ? { fromUserId: senderId, toUserId: receiverId, createdAt } : null
  );
  if (!needsRequest) {
    const room = [senderId, receiverId].sort().join(":");
    io.to([`dm:${room}`, `user:${senderId}`, `user:${receiverId}`]).emit("dm:deleted", payload);
  } else {
    io.to(`user:${senderId}`).emit("dm:deleted", payload);
  }
}

export function pushGroupMessageEdited(conversationId: string, message: any) {
  const view = message
    ? {
        ...message,
        content: decryptForDisplay(message.content ?? ""),
        replyTo: message.replyTo ? { ...message.replyTo, content: decryptForDisplay(message.replyTo.content ?? "") } : message.replyTo,
      }
    : message;
  const io = (global as any)._io;
  if (!io) return;
  // 2026-12-14 連続スイープ 1341 #5/次点: group 部屋だけだと
  // グループ画面を開いていないメンバーの DM一覧プレビューが古いまま
  // だったため、メンバー全員の user: 部屋へも送る。引用元送信者を
  // ブロックしているメンバーには引用を除いたビューを送る (#5)。
  // メンバー・ブロック判定に失敗したら配信しない (fail-closed)。
  void (async () => {
    try {
      const members = await prisma.groupMember.findMany({
        where: { conversationId },
        select: { userId: true },
      });
      let memberIds = members.map((m) => m.userId);
      // 編集本文は、送信者とブロック関係のあるメンバーへは送らない
      // (新規送信の audience 除外と同じ線引き)。
      if (view?.senderId && memberIds.length > 0) {
        const senderBlocks = await prisma.block.findMany({
          where: {
            OR: [
              { blockerId: view.senderId, blockedId: { in: memberIds } },
              { blockerId: { in: memberIds }, blockedId: view.senderId },
            ],
          },
          select: { blockerId: true, blockedId: true },
        });
        const excluded = new Set<string>();
        for (const b of senderBlocks) excluded.add(b.blockerId === view.senderId ? b.blockedId : b.blockerId);
        memberIds = memberIds.filter((id) => id === view.senderId || !excluded.has(id));
      }
      const replySenderId = view?.replyTo?.sender?.id || view?.replyTo?.senderId || null;
      let blockedRecipients = new Set<string>();
      if (replySenderId && !view.replyTo?.deleted && !view.replyTo?.expired && memberIds.length > 0) {
        const blocks = await prisma.block.findMany({
          where: { blockerId: { in: memberIds }, blockedId: replySenderId },
          select: { blockerId: true },
        });
        blockedRecipients = new Set(blocks.map((b) => b.blockerId));
      }
      const stripped = view?.replyTo ? { ...view, replyTo: { id: view.replyTo.id, deleted: true } } : view;
      // group 部屋と user: 部屋の両方に入っているソケットへ二重に
      // 届かないよう、引用ありの場合は user: 部屋だけへ個別配信する。
      // 引用なしは部屋＋user: を1回の io.to([...]) で重複排除する。
      if (replySenderId && !view.replyTo?.deleted && !view.replyTo?.expired) {
        for (const userId of memberIds) {
          io.to(`user:${userId}`).emit("group:edited", {
            conversationId,
            message: blockedRecipients.has(userId) ? stripped : view,
          });
        }
      } else {
        for (const userId of memberIds) {
          io.to(`user:${userId}`).emit("group:edited", { conversationId, message: view });
        }
      }
    } catch (err) {
      console.error("[pushGroupMessageEdited] failed", err);
    }
  })();
}

export function pushGroupMessageDeleted(conversationId: string, msgId: string) {
  // 次点: DM一覧プレビュー更新のためメンバー全員の user: 部屋へも。
  emitToGroupRooms(conversationId, "group:deleted", { conversationId, id: msgId });
}

/**
 * サーバーキック／BAN／退出時に、対象ユーザーをそのサーバーの全ボイス
 * 部屋と voice-list: 購読 (および server: / channel: 部屋) から追い出す
 * (2026-12-13 連続スイープ 0541 #1)。従来はメンバー削除・通知掃除・
 * イベント送信のみで、キック後もボイスで聞く・話す・画面共有が無期限に
 * 続き、購読情報も漏れていた (グループ側 pushGroupMemberRemoved には
 * 追い出しがあったのにサーバー側に無かった)。
 * 本体は server.js の evictServerVoiceUser (global._evictServerVoiceUser)。
 * voice:join の挿入とユーザー単位ロックで直列化するため、参加処理と
 * 競合しても追い出しが後勝ちする。server.js が動いていない環境
 * (next dev 単体) では global._voiceRooms / _io で最低限の追い出しを行う。
 */
export async function pushServerMemberRemoved(serverId: string, userId: string): Promise<void> {
  if (!serverId || !userId) return;
  try {
    const evict = (global as any)._evictServerVoiceUser;
    if (typeof evict === "function") {
      await evict(userId, serverId, { reason: "removed", scope: "server" });
      return;
    }
    const io = (global as any)._io;
    if (!io) return;
    const channels = await prisma.channel
      .findMany({ where: { serverId }, select: { id: true, type: true } })
      .catch(() => [] as { id: string; type: string }[]);
    const voiceRooms = (global as any)._voiceRooms as Map<string, Map<string, any>> | undefined;
    for (const channel of channels) {
      if (channel.type === "voice" || channel.type === "stage") {
        const room = voiceRooms?.get(channel.id);
        if (room) {
          const removedSocketIds: string[] = [];
          for (const [socketId, participant] of Array.from(room.entries())) {
            if (participant?.userId !== userId) continue;
            removedSocketIds.push(socketId);
            room.delete(socketId);
            const live = io.sockets.sockets.get(socketId);
            if (live) {
              live.leave(`voice:${channel.id}`);
              if (live.data?.voiceChannelId === channel.id) live.data.voiceChannelId = null;
              live.emit("voice:join-denied", { channelId: channel.id, reason: "removed" });
            }
          }
          if (removedSocketIds.length > 0) {
            if (room.size === 0) voiceRooms?.delete(channel.id);
            for (const socketId of removedSocketIds) {
              io.to(`voice:${channel.id}`).emit("voice:peer-left", { socketId });
            }
            const participants = Array.from(room.values()).map((participant) => {
              const out: Record<string, unknown> = {};
              for (const [key, value] of Object.entries(participant || {})) {
                if (!key.startsWith("_")) out[key] = value;
              }
              return out;
            });
            io.to(`voice:${channel.id}`).emit("voice:state", { channelId: channel.id, participants });
            io.to(`voice-list:${channel.id}`).emit("voice:state", { channelId: channel.id, participants });
          }
        }
      }
    }
    const sockets = await io.in(`user:${userId}`).fetchSockets().catch(() => []);
    for (const fetched of sockets) {
      const live = io.sockets.sockets.get(fetched.id);
      if (!live) continue;
      for (const channel of channels) {
        live.leave(`voice-list:${channel.id}`);
        live.leave(`channel:${channel.id}`);
      }
      live.leave(`server:${serverId}`);
    }
  } catch (err) {
    console.error("[pushServerMemberRemoved] failed", err);
  }
}

/**
 * プライベート権限の剥奪・ロール変更後に、閲覧権を失った人をボイス部屋・
 * voice-list: 購読・channel: 部屋から追い出す再確認 (0541 #1)。
 * 本体は server.js の recheckServerVoiceAccess。fire-and-forget で呼ぶ。
 */
export function recheckServerVoiceAccess(serverId: string): void {
  if (!serverId) return;
  try {
    const recheck = (global as any)._recheckServerVoiceAccess;
    if (typeof recheck === "function") void recheck(serverId);
  } catch (err) {
    console.error("[recheckServerVoiceAccess] failed", err);
  }
}

/**
 * キックされたメンバーを group:<id> のソケット部屋から外す。
 * 外さないと、開いたままのグループ画面へ復号済みの新着メッセージが
 * 送られ続けてしまう (REST はキック後に 403 になるがソケット配信は止まらない)。
 * game:kick と同じ fetchSockets + leave の経路。失敗してもキック自体は
 * 成功しているため握りつぶす。あわせて本人へ group:member-removed を送り、
 * クライアント側でも部屋を抜けて案内を出せるようにする。
 * A1 (2026-11-19): グループ通話 (voice:group:<id>) からも外す。
 * 外さないと voiceRooms に残り、voice:signal 等が通り続けて会話を
 * 聞き続け・話し続けられる。voice:leave / disconnect と同じく
 * voice:peer-left + group:call-state を送る。
 */
// 2026-12-13 日次 低優先e: reason で「自分で退出 (left)」と「削除された
// (removed)」を区別して本人へ伝える (従来は退出でも削除表示だった)。
export async function pushGroupMemberRemoved(conversationId: string, userId: string, reason: "left" | "removed" = "removed") {
  const io = (global as any)._io;
  if (!io || !conversationId || !userId) return;
  // 2026-12-13 連続スイープ 0541 #1/#8: join:group / voice:join の
  // 確認〜参加と同じロックを最初から取り、追い出しが後勝ちするようにする。
  let releaseVoiceLock: (() => void) | null = null;
  try {
    const acquire = (global as any)._acquireVoiceUserLock;
    if (typeof acquire === "function") releaseVoiceLock = await acquire(userId);
  } catch {}
  try {
    const sockets = await io.in(`group:${conversationId}`).fetchSockets();
    for (const s of sockets) {
      if (s.data?.userId === userId) {
        const live = io.sockets.sockets.get(s.id);
        if (live) live.leave(`group:${conversationId}`);
      }
    }
  } catch (err) {
    console.error("[pushGroupMemberRemoved] evict failed", err);
  }
  // A1 (2026-11-19): キック／退会した人をグループ通話からも外す。
  // voiceRooms は server.js が global._voiceRooms に公開している
  // (server.js:41)。部屋から外すだけでは voiceRooms に残り、
  // voice:signal / voice:toggle-audio / voice:audio-level が通り続けるため、
  // voiceRooms からも削除し、残りの参加者へ voice:peer-left と
  // group:call-state を送る (voice:leave / disconnect と同じ配信)。
  // 2026-12-13 連続スイープ 0541 #1: voice-list:group:<id> 購読も外す
  // (従来は購読が残り、キック後も参加者・ミュート／カメラ／共有／
  // 発言レベルが届き続けた)。voice:join の挿入と同じロックを取り、
  // 参加処理と競合しても追い出しが後勝ちするようにする。
  try {
    const voiceChannelId = `group:${conversationId}`;
    const voiceRooms = (global as any)._voiceRooms as Map<string, Map<string, any>> | undefined;
    const room = voiceRooms?.get(voiceChannelId);
    if (room) {
      const removedSocketIds: string[] = [];
      for (const [socketId, participant] of room.entries()) {
        if (participant?.userId !== userId) continue;
        removedSocketIds.push(socketId);
        room.delete(socketId);
        const live = io.sockets.sockets.get(socketId);
        if (live) {
          live.leave(`voice:${voiceChannelId}`);
          // 切断時の掃除 (server.js disconnect) が二重に走らないよう、
          // 参加中のボイス部屋記録を消しておく。
          if (live.data?.voiceChannelId === voiceChannelId) live.data.voiceChannelId = null;
          live.emit("voice:join-denied", { channelId: voiceChannelId, reason: "removed" });
        }
      }
      if (removedSocketIds.length > 0) {
        if (room.size === 0) voiceRooms.delete(voiceChannelId);
        for (const socketId of removedSocketIds) {
          io.to(`voice:${voiceChannelId}`).emit("voice:peer-left", { socketId });
        }
        // broadcastGroupCallState (server.js) と同じ配信。残りの参加者一覧を
        // グループ部屋へ送り、通話中バナーからも消す。
        // 2026-12-14 連続スイープ 2141 #1: 受信者ごとにブロック相手を
        // 除外する server.js 側の配信を使う。無い環境 (next dev 単体) では
        // ここでも同じ除外をしてから送る (DBエラー時は空の fail-closed)。
        const broadcastGroupCallState = (global as any)._broadcastGroupCallState;
        if (typeof broadcastGroupCallState === "function") {
          void broadcastGroupCallState(voiceChannelId);
        } else {
          const participants = Array.from(room.values()).map((p) => ({
            userId: p.userId,
            displayName: p.displayName,
            avatarUrl: p.avatarUrl,
          }));
          const participantIds = [...new Set(participants.map((p) => p.userId).filter(Boolean))];
          const rows = participantIds.length
            ? await prisma.block.findMany({
                where: { OR: [{ blockerId: { in: participantIds } }, { blockedId: { in: participantIds } }] },
                select: { blockerId: true, blockedId: true },
              }).catch(() => null)
            : [];
          const sockets = await io.in(`group:${conversationId}`).fetchSockets().catch(() => null);
          if (rows === null || !sockets) {
            io.to(`group:${conversationId}`).emit("group:call-state", { groupId: conversationId, participants: [] });
          } else {
            for (const fetched of sockets) {
              const recipientId = fetched.data?.userId;
              const visible = participants.filter(
                (p) => p.userId === recipientId ||
                  (recipientId && !rows.some(
                    (r) => (r.blockerId === recipientId && r.blockedId === p.userId) ||
                      (r.blockerId === p.userId && r.blockedId === recipientId),
                  )),
              );
              io.to(fetched.id).emit("group:call-state", { groupId: conversationId, participants: visible });
            }
          }
        }
        // 0541 #18: 部屋が空になったら終了判定も呼ぶ (呼び出し側ルートも
        // 呼ぶが、ここでも保証する。二重発火は server.js 側で防がれる)。
        if (room.size === 0) (global as any)._notifyGroupCallEndedIfEmpty?.(conversationId);
      }
    }
    // 本人の全ソケットから voice-list: 購読を外す (通話参加者でなくても
    // 購読だけしている場合があるため、部屋の有無に関わらず行う)。
    const userSockets = await io.in(`user:${userId}`).fetchSockets().catch(() => []);
    for (const fetched of userSockets) {
      const live = io.sockets.sockets.get(fetched.id);
      if (live) live.leave(`voice-list:group:${conversationId}`);
    }
  } catch (err) {
    console.error("[pushGroupMemberRemoved] voice evict failed", err);
  } finally {
    releaseVoiceLock?.();
  }
  try {
    // 2026-11-21 21:41 #5: 本人への通知に userId を付ける
    // (ページ側が自分か他人かを区別できるようにする)。
    io.to(`user:${userId}`).emit("group:member-removed", { conversationId, userId, reason });
  } catch (err) {
    console.error("[pushGroupMemberRemoved] notify failed", err);
  }
  // 2026-11-21 21:41 #5: 残りメンバーへも group:updated を送り、
  // メンバーリストと人数を即時更新させる。group:member-removed を
  // group:<id> 部屋へ送る方式は取らない: VoiceCallContext.tsx:257 の
  // group:member-removed 受信処理は userId を見ず、通話中のグループと
  // 一致すれば leave() するため、部屋全体へ送るとキック／退出のたびに
  // 通話中の全員が通話から抜けてしまう (同ファイルは本ラウンドの編集対象外)。
  // group:updated はページ側の onGroupUpdated が mutateGroup() するだけの
  // 安全な経路で、目的 (残りメンバーの一覧更新) を満たす。
  // 2026-12-07 連続スイープ 2141 #6: DM一覧の RealtimeConnector にも届ける
  // (member-removed 自体は残りメンバーへ送らない。VoiceCallContext の受信処理が
  // userId を見ずに leave() するため)。
  try {
    // 2026-12-13 1341 #23: pushGroupUpdated と同じく1回の配信にまとめる。
    emitToGroupRooms(conversationId, "group:updated", { groupId: conversationId });
  } catch (err) {
    console.error("[pushGroupMemberRemoved] group update failed", err);
  }
}

/**
 * 投稿の削除・編集をタイムラインへ即時反映する (pushPost と同じ配信先・同じ型)。
 * 呼出元は投稿の DELETE / PATCH ルート (別担当)。削除は本文を含まないため
 * { postId } だけを送る。
 */
export async function pushPostDeleted(postId: string): Promise<void> {
  try {
    const io = (global as any)._io;
    if (!io) return;
    io.to("timeline").emit("post:deleted", { postId });
  } catch (err) {
    console.error("[pushPostDeleted] failed", err);
  }
}

/**
 * リポストの解除をタイムラインへ即時反映する
 * (2026-11-17 19:41 連続スイープ #2)。解除したリポスト行
 * (repostedBy 付き) が他人の一覧に残り続けてしまうため、
 * repostId で該当行だけ外してもらう。作成時の post:new と同じ配信先。
 */
export async function pushPostRepostRemoved(repostId: string): Promise<void> {
  try {
    const io = (global as any)._io;
    if (!io) return;
    io.to("timeline").emit("post:repost-removed", { repostId });
  } catch (err) {
    console.error("[pushPostRepostRemoved] failed", err);
  }
}

export async function pushPostUpdated(post: any): Promise<void> {
  // 19:41 #1: フォロワー限定・親しい友達・自分だけの投稿の編集内容が
  // timeline ルーム全体へ漏れないよう、visibility が public のものだけ配信する。
  // 2026-12-10 連続スイープ 0341 #1: 返信 (parentId 付き) の編集も配信する。
  // 従来は parentId があると早期 return し、返信の編集が開いている詳細ページへ
  // ライブで届かなかった。PATCH ルートは返信の編集でもここを呼んでいるため、
  // このガードを外すだけで届く。ホームの onUpdated はフィード行 (トップレベル)
  // か引用先に一致したときだけマージするため、返信行がフィードへ誤挿入される
  // ことはない (引用先として含まれる場合は引用ブロックが更新される)。
  // 限定返信の編集は visibility ガードで弾かれる (残件: 可視性ゲート付きの
  // 個別配信は PATCH ルート側の分岐が必要なため次回ラウンドの課題)。
  if (!post || post.visibility !== "public") return;
  try {
    const io = (global as any)._io;
    if (!io) return;
    const safe = await guardTimelinePost(post);
    if (!safe) return;
    io.to("timeline").emit("post:updated", safe);
  } catch (err) {
    console.error("[pushPostUpdated] failed", err);
  }
}

/**
 * 限定投稿の閲覧可の層 (配信先ユーザー ID) を返す (2026-12-11 連続スイープ 0341 #7/#8)。
 * followers → 作者のフォロワー、close → 作者の親しい友達、self → 作者のみ。
 * 作者本人を常に含める (別タブの自分の画面にも届ける。0341 #6 と同型)。
 * DB 取得に失敗した場合は作者本人のみ (fail-closed: 漏らすより届かない方を選ぶ)。
 */
export async function postAudienceUserIds(authorId: string, visibility: string): Promise<string[]> {
  try {
    if (visibility === "followers") {
      const rows = await prisma.follow
        .findMany({ where: { followingId: authorId }, select: { followerId: true } })
        .catch(() => [] as { followerId: string }[]);
      return [...new Set([...rows.map((r) => r.followerId), authorId])];
    }
    if (visibility === "close") {
      const rows = await prisma.closeFriend
        .findMany({ where: { ownerId: authorId }, select: { targetId: true } })
        .catch(() => [] as { targetId: string }[]);
      const targetIds = rows.map((r) => r.targetId);
      // 鍵アカ作者の close 投稿は canInteractWithPost / フィードとも
      // 「親しい友達 かつ フォロワー」だけが見られる。親しい友達指定
      // だけの非フォロワーへ配信・通知 preview を広げないよう交差させる
      // (repost の close 分岐と同じ判定)。
      const author = await prisma.user
        .findUnique({ where: { id: authorId }, select: { isPrivate: true } })
        .catch(() => null);
      if (!author) return [authorId];
      if (!author.isPrivate) return [...new Set([...targetIds, authorId])];
      const follows = await prisma.follow
        .findMany({ where: { followingId: authorId, followerId: { in: targetIds } }, select: { followerId: true } })
        .catch(() => [] as { followerId: string }[]);
      return [...new Set([...follows.map((f) => f.followerId), authorId])];
    }
    return [authorId];
  } catch {
    return [authorId];
  }
}

/**
 * 限定投稿の編集を閲覧可の層へ個別配信する (2026-12-11 連続スイープ 0341 #8)。
 * pushPostUpdated は public のものだけ timeline ルームへ送るため、限定返信の
 * 編集は開いている詳細ページへ届かなかった。呼び出し側が DB で配信先を検証済み
 * (フォロワー／親しい友達) のため、guardTimelinePost は鍵アカ・非公開引用の
 * 除去だけ行う (pushPostToUsers と同じ条件)。
 */
export async function pushPostUpdatedToUsers(post: any, userIds: string[], opts?: { allowPrivateAuthor?: boolean }): Promise<void> {
  try {
    const io = (global as any)._io;
    if (!io || !userIds || userIds.length === 0) return;
    const safe = await guardTimelinePost(post, opts);
    if (!safe) return;
    for (const id of new Set(userIds)) {
      io.to(`user:${id}`).emit("post:updated", safe);
    }
  } catch (err) {
    console.error("[pushPostUpdatedToUsers] failed", err);
  }
}

/**
 * 限定投稿の投票合計を閲覧可の層へ個別配信する (2026-12-11 連続スイープ 0341 #7)。
 * public 投稿は timeline ルームへ "poll:updated" を送るが、限定投稿は読めない人へ
 * 途中経過が漏れるため送れない。呼び出し側が DB で配信先を検証済み。
 * ペイロードは public 版と同じく myVotes を空にする (受け取り側が自分の票を温存する)。
 */
export function pushPollUpdatedToUsers(postId: string, poll: any, userIds: string[]): void {
  try {
    const io = (global as any)._io;
    if (!io || !userIds || userIds.length === 0) return;
    for (const id of new Set(userIds)) {
      io.to(`user:${id}`).emit("poll:updated", { postId, poll });
    }
  } catch (err) {
    console.error("[pushPollUpdatedToUsers] failed", err);
  }
}

/**
 * 公開 → 限定へ可視性を狭めた編集をタイムラインへ即時反映する
 * (2026-11-17 11:41 #1)。限定化した投稿は他人の一覧に残り続けて
 * しまうため、削除相当のイベントで一覧から外してもらう。
 * authorId を含めるのは、投稿者本人の一覧からは外さないため
 * (本人は自分の限定投稿を今も見られる)。
 */
export async function pushPostVisibilityNarrowed(postId: string, authorId: string, visibility?: string): Promise<void> {
  try {
    const io = (global as any)._io;
    if (!io) return;
    // 2026-11-23 日次 #2: 新しい公開範囲も送る。受信側は「まだ見られる範囲」
    // (公開→フォロワー限定でフォロワーの一覧等) なら行を残せる。
    io.to("timeline").emit("post:visibility-narrowed", { postId, authorId, visibility });
  } catch (err) {
    console.error("[pushPostVisibilityNarrowed] failed", err);
  }
}
/**
 * グループリアクションのソケット配信。
 * 2026-11-26 0541 #9: pushGroupMessage と同じく、audienceUserIds が
 * 渡された場合は各人の user:<id> 部屋へ個別に送る (ブロック関係のある
 * メンバーへリアクターの名前・ID が漏れないようにする)。省略時は従来通り
 * group:<id> 部屋全体へ送る。
 */
export function pushGroupReaction(conversationId: string, data: any, audienceUserIds?: string[]) {
  try {
    const io = (global as any)._io;
    if (!io) return;
    // 2026-12-13 連続スイープ 2141 #26: 空配列 (配信先なし) と未指定
    // (部屋全体) を区別する。従来は空配列でも部屋全体へフォールバック
    // し、キック競合で audience が空になるとブロック相手全員へ
    // リアクター ID・絵文字が漏れた。
    if (audienceUserIds !== undefined) {
      for (const userId of audienceUserIds) {
        io.to(`user:${userId}`).emit("group:reaction", data);
      }
    } else {
      io.to(`group:${conversationId}`).emit("group:reaction", data);
    }
  } catch (err) {
    console.error("[pushGroupReaction] failed", err);
  }
}
export function pushChannelReaction(channelId: string, data: any) { (global as any)._io?.to(`channel:${channelId}`).emit("channel:reaction", data); }

/**
 * ストーリー/ノートの配信先 (user:<id> ルーム) を可視範囲から決める。
 * 返り値 null = 全員 (public)。それ以外は配信先ユーザー ID の一覧
 * (本人を含む)。DB 取得に失敗した場合はフォロワーのみに絞る
 * (fail-closed: 漏らすより届かない方を選ぶ)。
 */
async function storyAudienceIds(authorId: string, visibility: string | undefined): Promise<string[] | null> {
  const v = visibility || "followers";
  if (v === "public") return null;
  if (v === "close") {
    const rows = await prisma.closeFriend
      .findMany({ where: { ownerId: authorId }, select: { targetId: true } })
      .catch(() => []);
    return [authorId, ...rows.map((r) => r.targetId)];
  }
  // "followers" (および未知の値) はフォロワーのみ。
  const rows = await prisma.follow
    .findMany({ where: { followingId: authorId }, select: { followerId: true } })
    .catch(() => []);
  return [authorId, ...rows.map((r) => r.followerId)];
}

export async function pushNoteUpdate(authorId: string, note: any | null) {
  const io = (global as any)._io;
  if (!io || !authorId) return;
  try {
    // 削除通知 (note: null) は内容を含まないため全員へ。
    if (!note) { io.emit("note:new", { authorId, note }); return; }
    const audience = await storyAudienceIds(authorId, note?.visibility);
    if (!audience) { io.emit("note:new", { authorId, note }); return; }
    io.to(audience.map((id) => `user:${id}`)).emit("note:new", { authorId, note });
  } catch (err) {
    console.error("[pushNoteUpdate] failed", err);
    // 配信先の決定に失敗したら本人にだけ送る (fail-closed)。
    try { io.to(`user:${authorId}`).emit("note:new", { authorId, note }); } catch {}
  }
}

export async function pushStoryUpdate(authorId: string, story: any | null) {
  const io = (global as any)._io;
  if (!io || !authorId) return;
  try {
    // 削除通知 (story: null) は内容を含まないため全員へ。
    if (!story) { io.emit("story:new", { authorId, story }); return; }
    const audience = await storyAudienceIds(authorId, story?.visibility);
    if (!audience) { io.emit("story:new", { authorId, story }); return; }
    io.to(audience.map((id) => `user:${id}`)).emit("story:new", { authorId, story });
  } catch (err) {
    console.error("[pushStoryUpdate] failed", err);
    // 配信先の決定に失敗したら本人にだけ送る (fail-closed)。
    try { io.to(`user:${authorId}`).emit("story:new", { authorId, story }); } catch {}
  }
}

/**
 * アクティビティ（音楽・ゲーム・通話中）のソケット配信 (2026-11-23 RT-P1-1)。
 * POST /api/presence/activity がメモリ保持した直後に呼ぶ。送信は変化時のみ＋
 * 45秒ハートビートのため頻度は低い。ペイロードは { userId, activities }。
 * activities が空配列のときは表示を消す合図。
 * 追加位置: ファイル末尾・pushStoryUpdate の直後 (B班。A班も同ファイルへ
 * 関数を追加するため、マージ時はこの位置を基準にすること)。
 *
 * 2026-12-10 連続スイープ 1541 #2: GET と同じ canViewPosts 相当で
 * ファンアウトを絞る。従来は io.emit 全体へ送り、ブロックした相手や
 * 鍵アカの非フォロワーのソケットにも届いていた。
 * - 鍵アカ: フォロワー＋本人の user: ルームだけへ送る。
 * - 公開アカ: 作者にブロックされた相手の user: ルームを io.except で除く。
 * - hideActivity 設定中 (#1): 配信しない (POST 側でも破棄する二重ガード)。
 * - 配信先の決定に失敗したら本人にだけ送る (fail-closed)。
 * 2026-12-11 連続スイープ 0741 #4: force=true のときは hideActivity の
 * ガードを越えて空配列の消去合図を送る。「アクティビティを公開しない」
 * を ON にした直後の消去だけがこの経路で、通常の配信は従来どおり
 * hideActivity 時に送らない。
 */
export async function pushActivityUpdate(userId: string, activities: import("./activity").ActivityItem[], force = false) {
  try {
    const io = (global as any)._io;
    if (!io || !userId) return;
    const payload = { userId, activities: activities ?? [] };
    let author: { isPrivate: boolean; hideActivity: boolean } | null = null;
    try {
      author = await prisma.user.findUnique({
        where: { id: userId },
        select: { isPrivate: true, hideActivity: true },
      });
    } catch {
      author = null;
    }
    if (!author) {
      // 配信先の決定に失敗したら本人にだけ送る (fail-closed)。
      io.to(`user:${userId}`).emit("activity:update", payload);
      return;
    }
    if (author.hideActivity && !force) return;
    if (author.isPrivate) {
      const rows = await prisma.follow
        .findMany({ where: { followingId: userId }, select: { followerId: true } })
        .catch(() => []);
      const rooms = [userId, ...rows.map((r) => r.followerId)].map((id) => `user:${id}`);
      io.to(rooms).emit("activity:update", payload);
      return;
    }
    const blocked = await prisma.block
      .findMany({ where: { blockerId: userId }, select: { blockedId: true } })
      .catch(() => []);
    if (blocked.length === 0) {
      io.emit("activity:update", payload);
      return;
    }
    io.except(blocked.map((b) => `user:${b.blockedId}`)).emit("activity:update", payload);
  } catch (err) {
    console.error("[pushActivityUpdate] failed", err);
  }
}
