import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { secretsEqual } from "@/lib/internalAuth";
import { isRateLimited } from "@/lib/rateLimit";
import { logger } from "@/lib/logger";
import { extractMentions } from "@/lib/mentions";
import { filterNotifiable, shouldNotify } from "@/lib/notifyPrefs";
import { pushNotification, pushPost, pushPostToUsers } from "@/lib/realtimeNotify";
import { canViewPost, getCloseFriendOwnerIds, getFollowingIds, normalizeVisibility } from "@/lib/visibility";
import { hasActiveTimeout } from "@/lib/timeout";
import { getExcludedAuthorIds } from "@/lib/postAccess";

// src/app/api/posts/route.ts の canViewPrivateAccount と同じ判定
// (鍵アカの投稿は、フォロワー・本人・管理者だけが引用できる)。
// src/lib/visibility.ts には無いため、ここで最小限に実装する。
function canViewPrivateAccount({
  meId,
  isAdmin,
  authorId,
  authorPrivate,
  allowedAuthorIds,
}: {
  meId?: string;
  isAdmin?: boolean;
  authorId: string;
  authorPrivate?: boolean | null;
  allowedAuthorIds: Set<string>;
}) {
  if (isAdmin) return true;
  if (!authorPrivate) return true;
  if (meId && meId === authorId) return true;
  return allowedAuthorIds.has(authorId);
}

// src/app/api/posts/route.ts の recipientCanViewNewPost と同じ判定。
// 2026-11-23 設定班 0741 #1: visibility が public でも、投稿者が鍵アカなら
// 非フォロワーには見られない。authorIsPrivate を渡すと予約1件につき
// 1回の取得で済む (渡さない場合は都度取得する)。
async function recipientCanViewPublishedPost(recipientId: string, authorId: string, visibility: string, authorIsPrivate?: boolean | null): Promise<boolean> {
  const isPrivate = authorIsPrivate ?? (await prisma.user.findUnique({ where: { id: authorId }, select: { isPrivate: true } }))?.isPrivate ?? false;
  if (isPrivate && recipientId !== authorId) {
    const [recipient, followingIds] = await Promise.all([
      prisma.user.findUnique({ where: { id: recipientId }, select: { isAdmin: true } }),
      getFollowingIds(recipientId),
    ]);
    if (!recipient?.isAdmin && !followingIds.has(authorId)) return false;
  }
  if (normalizeVisibility(visibility) === "public") return true;
  const [recipient, followingIds, closeFriendOwnerIds] = await Promise.all([
    prisma.user.findUnique({ where: { id: recipientId }, select: { isAdmin: true } }),
    getFollowingIds(recipientId),
    getCloseFriendOwnerIds(recipientId),
  ]);
  return canViewPost({
    meId: recipientId,
    isAdmin: recipient?.isAdmin ?? false,
    authorId,
    visibility,
    followingIds,
    closeFriendOwnerIds,
  });
}

// 2026-12-14 連続スイープ 1941 #21: 開始カーソル回転用。前回実行で
// 最後に調べた行 (scheduledAt, id) をモジュール内に保持し、次回はその
// 次から走査して末尾まで行ったら先頭へ回り込む。延期行が先頭 1000 件を
// 塞いでも、次回以降の実行でその先の公開可能行へ到達できる。
// scheduledAt 自体は動かさない (ユーザーが指定した予約時刻の表示と、
// 引用不可 24 時間で引用を外す判定の起点を壊さないため)。
// プロセス再起動で null に戻るが、その場合は先頭から 1 周すれば再び
// 回転が始まる (再起動が毎回起きる環境では従来動作に戻るだけ)。
let scheduledScanCursor: { scheduledAt: Date; id: string } | null = null;

// server.js の定期チェック（60秒ごと）から叩かれる内部 API。
// 予約時刻を過ぎた予約投稿を最大20件まで公開する。
// /api/internal/autopost と同じ構成（server.js から内部 API を叩く）。
export async function POST(req: Request) {
  const expected = process.env.INTERNAL_API_SECRET;
  const provided = req.headers.get("x-internal-secret");
  if (!secretsEqual(provided, expected)) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  // 2026-12-12 連続スイープ 1741 #8: 全体RL (60回/分)。シークレット検証の
  // 後に置く: 検証前だと未認証者が枠を枯渇させて正規の server.js 呼び出しを
  // 止められてしまう。シークレット漏洩・server.js 側バグ時の増幅を頭打ちにする。
  if (isRateLimited("internal:scheduled-posts", 60, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます" }, { status: 429 });
  }

  try {
    // 2026-11-29 日次 #17: 詰まった予約 (タイムアウト中・引用が見られない) が
    // 先頭 20 件を塞ぐと、21 件目以降が永久に公開されない (starvation)。
    // 取得枠を 100 件に広げるだけでは、延期行が先頭 100 件を塞ぐと
    // 101 件目以降が同じ starvation に遭う (2026-12-10 連続スイープ 0341 #6)。
    // scheduledAt 昇順＋ id 昇順の複合カーソルでページングし、公開可能
    // 20 件が集まるまで次頁へ進む。延期行は残したまま次頁を読む。
    // 1 回の実行で読むのは最大 1000 件まで（無限ループ防止）。
    // 1 回の実行で公開する件数は従来通り最大 20 件。
    // 2026-12-14 連続スイープ 1941 #21: カーソルは毎回先頭ではなく、
    // 前回最後に調べた行の次から始める (開始カーソル回転)。延期行が
    // 先頭 1000 件を塞ぐと従来は毎回同じ 1000 件だけを読み飛ばし、
    // 1001 件目以降が永久に公開されなかった (1 人上限 100 件のため
    // 10 人分で到達する)。末尾まで読んだら先頭へ回り込み、開始位置
    // 以前の行も同じ実行内で調べる (合計は従来通り最大 1000 件)。
    const MAX_PUBLISH_PER_RUN = 20;
    const PAGE_SIZE = 100;
    const MAX_EXAMINED_PER_RUN = 1000;
    const now = new Date();

    const publishedIds: string[] = [];
    const scanStart = scheduledScanCursor;
    // "after": 開始位置より後ろを読む。"wrap": 末尾まで読んだので
    // 先頭から開始位置まで (開始行自体を含む) を読む。
    let phase: "after" | "wrap" = "after";
    let cursor: { scheduledAt: Date; id: string } | null = scanStart;
    let wrapCursor: { scheduledAt: Date; id: string } | null = null;
    let lastProcessed: { scheduledAt: Date; id: string } | null = null;
    let examined = 0;
    while (publishedIds.length < MAX_PUBLISH_PER_RUN && examined < MAX_EXAMINED_PER_RUN) {
      const and: any[] = [];
      if (phase === "after" && cursor) {
        and.push({
          OR: [
            { scheduledAt: { gt: cursor.scheduledAt } },
            { scheduledAt: cursor.scheduledAt, id: { gt: cursor.id } },
          ],
        });
      }
      if (phase === "wrap" && scanStart) {
        and.push({
          OR: [
            { scheduledAt: { lt: scanStart.scheduledAt } },
            { scheduledAt: scanStart.scheduledAt, id: { lte: scanStart.id } },
          ],
        });
        if (wrapCursor) {
          and.push({
            OR: [
              { scheduledAt: { gt: wrapCursor.scheduledAt } },
              { scheduledAt: wrapCursor.scheduledAt, id: { gt: wrapCursor.id } },
            ],
          });
        }
      }
      const page = await prisma.scheduledPost.findMany({
        where: {
          scheduledAt: { lte: now },
          ...(and.length > 0 ? { AND: and } : {}),
        },
        orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
        take: PAGE_SIZE,
      });
      if (page.length === 0) {
        if (phase === "after" && scanStart) {
          phase = "wrap";
          continue;
        }
        break;
      }
      examined += page.length;
      const lastRow = page[page.length - 1];
      if (phase === "after") {
        cursor = { scheduledAt: lastRow.scheduledAt, id: lastRow.id };
      } else {
        wrapCursor = { scheduledAt: lastRow.scheduledAt, id: lastRow.id };
      }
      for (const sp of page) {
        if (publishedIds.length >= MAX_PUBLISH_PER_RUN) break;
        // 公開・延期・失敗のどれでも「調べた」行として回転位置を進める。
        // 公開上限で未処理のまま残った行は進めない (次回そこから読む)。
        lastProcessed = { scheduledAt: sp.scheduledAt, id: sp.id };
        try {
          // 2026-11-20 03:41 #15: タイムアウト中は公開を延期する
          // (行は削除せず残し、次回の公開処理で再試行される)。
          if (await hasActiveTimeout(sp.authorId)) {
            logger.warn("scheduled-post publish deferred: author timed out", { scheduledPostId: sp.id, authorId: sp.authorId });
            continue;
          }
          // 2026-11-23 設定班 0741 #1: 鍵アカ判定のため、予約者の isPrivate を
          // 1件につき1回だけ取得し、下の通知判定 (3箇所) で使い回す。
          const spAuthorIsPrivate = (await prisma.user.findUnique({ where: { id: sp.authorId }, select: { isPrivate: true } }))?.isPrivate ?? false;
          // 2026-11-19 03:41 連続スイープ D1: 予約時の引用・センシティブ指定を公開時に引き継ぐ。
          // 予約後に引用元が削除されていたら引用なしで公開する (外部キーなしのため dangling を残さない)。
          let publishQuotePostId: string | null = sp.quotePostId || null;
          if (publishQuotePostId) {
            const quoted = await prisma.post.findUnique({
              where: { id: publishQuotePostId },
              include: { author: { select: { id: true, isPrivate: true } } },
            });
            // 2026-11-29 連続スイープ1941 #3: ソフト削除された引用元は
            // findUnique(include) では deletedAt が返らず素通りしていたため、
            // ここで確認する。削除されていたら引用なしで公開する
            // (コメントの「削除されていたら引用なしで公開する」の意図通り)。
            const quotedDeleted = quoted
              ? await prisma.post.findFirst({
                  where: { id: publishQuotePostId, deletedAt: { not: null } },
                  select: { id: true },
                })
              : null;
            if (!quoted || quotedDeleted) {
              if (quotedDeleted) {
                logger.warn("scheduled-post publish: quote source deleted", { scheduledPostId: sp.id, quotePostId: publishQuotePostId });
              }
              publishQuotePostId = null;
            } else {
              // 2026-11-20 03:41 #10: 公開時も通常投稿 (posts/route.ts:1107-1131)
              // と同じ引用チェックを適用する。予約後に引用元が見られなくなった
              // (鍵アカ化・限定化・close/self 化) 場合は公開せずスキップし、
              // 行は残して次回以降に再試行されるようにする。
              const [author, followingIds, closeFriendOwnerIds, excludedAuthorIds] = await Promise.all([
                prisma.user.findUnique({ where: { id: sp.authorId }, select: { isAdmin: true } }),
                getFollowingIds(sp.authorId),
                getCloseFriendOwnerIds(sp.authorId),
                // 2026-12-13 連続スイープ 1941 #2: 公開時も通常投稿と同じく
                // ブロック／ミュート除外集合を通す (予約後にブロック／ミュート
                // 関係になった引用がそのまま公開されていた)。
                getExcludedAuthorIds(sp.authorId),
              ]);
              const quoteAccountAllowed = canViewPrivateAccount({
                meId: sp.authorId,
                isAdmin: !!author?.isAdmin,
                authorId: quoted.authorId,
                authorPrivate: quoted.author.isPrivate,
                allowedAuthorIds: followingIds,
              });
              const quoteVisibilityAllowed = canViewPost({
                meId: sp.authorId,
                isAdmin: !!author?.isAdmin,
                authorId: quoted.authorId,
                visibility: quoted.visibility,
                followingIds,
                closeFriendOwnerIds,
              });
              if (
                !quoteAccountAllowed ||
                !quoteVisibilityAllowed ||
                ["close", "self"].includes(quoted.visibility) ||
                (!author?.isAdmin && quoted.authorId !== sp.authorId && excludedAuthorIds.has(quoted.authorId))
              ) {
                // 2026-11-21 B8 #4: 引用元が見られなくなった予約は、予約時刻から
                // 24時間以上過ぎたら引用を外して公開する（60秒ごとの再試行が
                // 永遠に続いて永久に公開されないのを防ぐ。鍵アカ化・限定化は
                // 恒久化しうるため、回数ではなく経過時間で判断する）。
                const overdueMs = Date.now() - new Date(sp.scheduledAt).getTime();
                if (overdueMs > 24 * 60 * 60 * 1000) {
                  logger.warn("scheduled-post publish: quote dropped after 24h overdue", { scheduledPostId: sp.id, quotePostId: publishQuotePostId });
                  publishQuotePostId = null;
                } else {
                  logger.warn("scheduled-post publish skipped: quote no longer viewable", { scheduledPostId: sp.id, quotePostId: publishQuotePostId });
                  continue;
                }
              }
              // 2026-11-20 11:41 #19: 引用の引用は禁止 (通常投稿と同じ)。
              // 予約作成時に弾くのが本筋だが、修正前に作られた予約の
              // 公開時は引用を外して公開する (引用元が削除された場合と
              // 同じ扱い)。内側の引用が無言で落ちるのを防ぐ。
              if (publishQuotePostId && quoted.quotePostId) {
                logger.warn("scheduled-post publish: quote-of-quote dropped", { scheduledPostId: sp.id, quotePostId: publishQuotePostId });
                publishQuotePostId = null;
              }
            }
          }
          // 2026-12-09 連続スイープ 1941 #4: 本文・画像なしの予約は公開しない
          // (通常投稿の 0341 #4 と同じ。作成・編集時に弾くのが本筋だが、
          // 修正前に作られた空引用の予約がワーカー経由で公開されるのを防ぐ。
          // 引用が外れて空になった場合も同じく弾く。行は残し、ユーザーが
          // 予約一覧から編集・取消できるようにする)。
          const hasPublishBody = (sp.content || "").trim() || (sp.images || []).length > 0;
          if (!hasPublishBody) {
            logger.warn("scheduled-post publish skipped: empty post", { scheduledPostId: sp.id, authorId: sp.authorId });
            continue;
          }
          const txResult = await prisma.$transaction(async (tx) => {
            // 2026-12-12 連続スイープ 1941 #15: 公開前に予約行を「claim」する。
            // 読んだ版 (updatedAt＋編集可能な全項目) と一致する行だけを削除
            // できたら公開に進む。読んでからここまでの間に編集 (本文・日時・
            // 公開範囲など) や取消が入っていたら0件になり、古い内容での
            // 公開や編集の無言消失を防いで次回実行に回す (日時を未来へ
            // 変更した場合は次回も対象外になる)。claim 削除を先に行うため、
            // 公開トランザクション中に来た編集／取消は行ロックで待ち、
            // コミット後に0件 (404) になる。途中で失敗すればロールバックで
            // 予約行は戻るため、投稿の二重公開・消失は起きない。
            const claimed = await tx.scheduledPost.deleteMany({
              where: {
                id: sp.id,
                authorId: sp.authorId,
                updatedAt: sp.updatedAt,
                content: sp.content,
                scheduledAt: sp.scheduledAt,
                visibility: sp.visibility,
                replyPolicy: sp.replyPolicy,
                quotePostId: sp.quotePostId,
                quoteMode: sp.quoteMode,
                isSensitive: sp.isSensitive,
              },
            });
            if (claimed.count === 0) return null;
            const post = await tx.post.create({
              data: {
                content: sp.content,
                imageUrl: sp.images[0] || null,
                images: sp.images,
                attachmentMeta: Array.isArray(sp.attachmentMeta)
                  ? (sp.attachmentMeta as any[]).filter((m: any) => sp.images.includes(m.url))
                  : null,
                authorId: sp.authorId,
                visibility: sp.visibility,
                replyPolicy: sp.replyPolicy,
                quotePostId: publishQuotePostId,
                // 2026-11-20 03:41 #13: 予約時に保存された quoteMode を使う
                // ("image-only" のみ引き継ぎ、それ以外は "normal")。
                quoteMode: publishQuotePostId ? (sp.quoteMode === "image-only" ? "image-only" : "normal") : "none",
                isSensitive: sp.isSensitive,
              },
              include: {
                author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
                _count: { select: { reposts: true, replies: true } },
                quotePost: { select: { id: true, content: true, images: true, imageUrl: true, createdAt: true, authorId: true, isAnnouncement: true, visibility: true, isSensitive: true, author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } } } },
              },
            });

            // 2026-12-13 連続スイープ 0341 #1: メンション通知はここでは作らず、
            // 対象だけ集めてトランザクション後に送る。通常投稿
            // (posts/route.ts の notifiedRecipientIds) の優先順位
            // (引用→返信→購読者→メンション) に合わせ、引用・購読者で
            // 通知済みの相手へメンション通知を重ねないため。予約投稿は
            // トップレベル固定で返信通知は無い。PostMention 行は従来通り
            // ここで全員分作る (返信制限の判定用)。
            let mentionNotifyTargets: string[] = [];
            // メンション：PostMention 行 + 通知対象の収集（通常投稿と同じ扱い）。
            const mentionedUsernames = extractMentions(sp.content, { specialMentionsEnabled: true });
            if (mentionedUsernames.length > 0) {
              const mentionedUsers = await tx.user.findMany({
                where: { username: { in: mentionedUsernames }, id: { not: sp.authorId } },
                select: { id: true },
              });
              if (mentionedUsers.length > 0) {
                await tx.postMention.createMany({
                  data: mentionedUsers.map((u) => ({ postId: post.id, userId: u.id })),
                  skipDuplicates: true,
                });
                const targets = await filterNotifiable(mentionedUsers.map((u) => u.id), "mention");
                // 2026-11-20 03:41 #11: 公開時も通常投稿 (posts/route.ts:1311-1345、
                // F-P1-1) と同じ可視性＋ブロック／ミュート判定を通す。
                // 見られない相手には通知を送らず、preview も付けない。
                // なお PostMention 行は返信制限の判定に使うため、通知対象外でも作る。
                let notifyTargets = targets;
                if (notifyTargets.length > 0) {
                  const viewable: string[] = [];
                  for (const id of notifyTargets) {
                    if (await recipientCanViewPublishedPost(id, sp.authorId, sp.visibility, spAuthorIsPrivate)) viewable.push(id);
                  }
                  if (viewable.length > 0) {
                    const [blockedByTargets, blockedByAuthor, mutedByTargets] = await Promise.all([
                      prisma.block.findMany({ where: { blockerId: { in: viewable }, blockedId: sp.authorId }, select: { blockerId: true } }),
                      prisma.block.findMany({ where: { blockerId: sp.authorId, blockedId: { in: viewable } }, select: { blockedId: true } }),
                      prisma.mute.findMany({ where: { muterId: { in: viewable }, mutedId: sp.authorId }, select: { muterId: true } }),
                    ]);
                    const excluded = new Set<string>([
                      ...blockedByTargets.map((b) => b.blockerId),
                      ...blockedByAuthor.map((b) => b.blockedId),
                      ...mutedByTargets.map((m) => m.muterId),
                    ]);
                    notifyTargets = viewable.filter((id) => !excluded.has(id));
                  } else {
                    notifyTargets = [];
                  }
                }
                // 2026-12-13 連続スイープ 0341 #1: 20人上限は引用・購読者との
                // 重複排除の後に当てる (通常投稿と同じ。実際に通知する人数)。
                mentionNotifyTargets = notifyTargets;
              }
            }

            return { post, mentionNotifyTargets };
          });
          if (!txResult) {
            logger.warn("scheduled-post publish deferred: edited or cancelled concurrently", { scheduledPostId: sp.id });
            continue;
          }
          const result = txResult.post;
          // 2026-12-13 連続スイープ 0341 #1: 同一投稿で受信者が重なると
          // 引用・購読者・メンションの通知が二重・三重に届いていた
          // (通常投稿は 2026-12-12 2341 #28 で統一済み、ワーカー未移植)。
          // 優先順位は通常投稿と同じ引用→購読者→メンションとし、1人1件にする。
          // ゲート (通知設定・ブロック/ミュート) で送らなかった相手は集合に
          // 入れないため、後段の種別で送れる場合はそちらで届く。
          const notifiedRecipientIds = new Set<string>();

          // 2026-11-20 03:41 #14: 予約経由の引用でも、通常投稿
          // (posts/route.ts:1214-1231) と同じく引用元へ type "repost" の通知を送る
          // (可視性に応じた preview ガード付き)。公開範囲に関わらず送る。
          // 2026-11-22 0741 #15: 引用は専用の notifyQuotes でゲートする。
          if (publishQuotePostId && result.quotePost && result.quotePost.authorId !== sp.authorId && !notifiedRecipientIds.has(result.quotePost.authorId) && (await shouldNotify(result.quotePost.authorId, "quote"))) {
            // 2026-11-20 11:41 #1: 通常投稿 (posts/route.ts の
            // isNotifyExcluded) と同じブロック/ミュート除外を適用する。
            // 引用元が予約者をブロック/ミュート、または予約者が引用元を
            // ブロックしていても、予約経由の引用で通知が届いていた。
            // 同ファイル内のメンション通知・購読者通知は既にこの除外を
            // 通しているため、引用通知だけが置き去りだった。
            const [blockedByRecipient, blockedByAuthor, mutedByRecipient] = await Promise.all([
              prisma.block.findFirst({ where: { blockerId: result.quotePost.authorId, blockedId: sp.authorId }, select: { id: true } }),
              prisma.block.findFirst({ where: { blockerId: sp.authorId, blockedId: result.quotePost.authorId }, select: { id: true } }),
              prisma.mute.findFirst({ where: { muterId: result.quotePost.authorId, mutedId: sp.authorId }, select: { id: true } }),
            ]);
            const quoteNotifyExcluded = !!(blockedByRecipient || blockedByAuthor || mutedByRecipient);
            if (!quoteNotifyExcluded) {
              // 2026-12-13 連続スイープ 1941 #7: 通常投稿 (posts/route.ts の
              // 引用通知) と同じく、見られない限定引用では通知行もプッシュも
              // 作らない (preview null でも存在と件数が漏れていた)。DB 行にも
              // preview を保存する (従来は無く通知一覧に本文が出なかった)。
              const recipientCanView = await recipientCanViewPublishedPost(result.quotePost.authorId, sp.authorId, sp.visibility, spAuthorIsPrivate);
              if (recipientCanView) {
                await prisma.notification.create({
                  data: { type: "repost", recipientId: result.quotePost.authorId, actorId: sp.authorId, entityId: result.id, preview: sp.content ? sp.content.slice(0, 140) : null },
                });
                await pushNotification({
                  recipientId: result.quotePost.authorId,
                  type: "repost",
                  actorId: sp.authorId,
                  entityId: result.id,
                  preview: sp.content ? sp.content.slice(0, 140) : null,
                  isQuote: true,
                });
                notifiedRecipientIds.add(result.quotePost.authorId);
              }
            }
          }

          if (sp.visibility === "public") {
            pushPost({ ...result, poll: null, reactions: [], liked: false, reposted: false, bookmarked: false });
            // 2026-12-10 連続スイープ 1941 #3: 鍵アカの公開予約投稿は pushPost では
            // guardTimelinePost が落とすため、通常投稿 (posts/route.ts) と同じく
            // フォロワーへ targeted 配信する。予約には onPosted が無いため
            // 作者本人も送り先に含める (close / followers 分岐と同じ)。
            if (spAuthorIsPrivate) {
              const pubTargets = await prisma.follow
                .findMany({ where: { followingId: sp.authorId }, select: { followerId: true } })
                .catch(() => [] as { followerId: string }[]);
              await pushPostToUsers(
                { ...result, poll: null, reactions: [], liked: false, reposted: false, bookmarked: false },
                [...pubTargets.map((t) => t.followerId), sp.authorId],
                { allowPrivateAuthor: true }
              );
            }
            // 11:41 #1: 予約投稿の公開時も、通常投稿と同じく投稿通知の購読者へ通知する。
            // 予約投稿は常にトップレベルなので、条件は公開範囲だけで十分。
            const subs = await prisma.postNotifySubscription.findMany({
              where: { targetId: sp.authorId },
              select: { subscriberId: true },
            });
            if (subs.length > 0) {
              // 2026-11-20 07:41 #2: 配信時も通常投稿と同じ可視性＋ブロック/ミュート
              // 除外を通す。購読後にブロックされても通知が届かないようにする。
              let subIds = subs.map((s) => s.subscriberId);
              const viewable: string[] = [];
              for (const id of subIds) {
                if (await recipientCanViewPublishedPost(id, sp.authorId, sp.visibility, spAuthorIsPrivate)) viewable.push(id);
              }
              if (viewable.length > 0) {
                const [blockedBySubs, blockedByAuthor, mutedBySubs] = await Promise.all([
                  prisma.block.findMany({ where: { blockerId: { in: viewable }, blockedId: sp.authorId }, select: { blockerId: true } }),
                  prisma.block.findMany({ where: { blockerId: sp.authorId, blockedId: { in: viewable } }, select: { blockedId: true } }),
                  prisma.mute.findMany({ where: { muterId: { in: viewable }, mutedId: sp.authorId }, select: { muterId: true } }),
                ]);
                const excluded = new Set<string>([
                  ...blockedBySubs.map((b) => b.blockerId),
                  ...blockedByAuthor.map((b) => b.blockedId),
                  ...mutedBySubs.map((m) => m.muterId),
                ]);
                subIds = viewable.filter((id) => !excluded.has(id));
              } else {
                subIds = [];
              }
              // 2026-11-22 0741 #14: 投稿通知を全体 OFF にしている購読者には送らない。
              if (subIds.length > 0) subIds = await filterNotifiable(subIds, "post");
              // 2026-12-13 連続スイープ 0341 #1: 引用で通知済みの購読者は除く。
              if (subIds.length > 0) subIds = subIds.filter((id) => !notifiedRecipientIds.has(id));
              if (subIds.length > 0) {
                await prisma.notification.createMany({
                  data: subIds.map((id) => ({
                    type: "post",
                    recipientId: id,
                    actorId: sp.authorId,
                    entityId: result.id,
                    preview: sp.content ? sp.content.slice(0, 140) : null,
                  })),
                });
                // 2026-12-13 連続スイープ 1541 #17: 100件チャンク＋actor 渡し。
                for (let ci = 0; ci < subIds.length; ci += 100) {
                  const chunk = subIds.slice(ci, ci + 100);
                  await Promise.all(
                    chunk.map((id) =>
                      pushNotification({
                        recipientId: id,
                        type: "post",
                        actorId: sp.authorId,
                        actor: result.author,
                        entityId: result.id,
                        preview: sp.content ? sp.content.slice(0, 140) : null,
                      })
                    )
                  );
                }
                for (const id of subIds) notifiedRecipientIds.add(id);
              }
            }
          } else if (sp.visibility === "close") {
            // 2026-11-26 11:41 #2: 親しい友達限定の予約投稿も、通常投稿
            // (posts/route.ts:1980-1989) と同じく closeFriend 対象の
            // `user:<id>` ルームへ pushPostToUsers でライブ配信する。
            // 予約投稿は常にトップレベルなので parentId の判定は不要。
            // 購読者への投稿通知は通常投稿同様 public のみが対象のため、
            // ここでは送らない。
            const targets = await prisma.closeFriend
              .findMany({ where: { ownerId: sp.authorId }, select: { targetId: true } })
              .catch(() => [] as { targetId: string }[]);
            // 2026-12-07 blitz 1941 #3: targets に作者本人を含める。通常投稿は
            // PostComposer の onPosted で即時反映されるため送り先に含めないが、
            // 予約の公開時には onPosted が存在しない (従来は作者だけリロード必須だった)。
            await pushPostToUsers(
              { ...result, poll: null, reactions: [], liked: false, reposted: false, bookmarked: false },
              [...targets.map((t) => t.targetId), sp.authorId],
              { allowPrivateAuthor: true }
            );
          } else if (sp.visibility === "followers") {
            // 2026-12-04 連続スイープ 1141 #2: フォロワー限定の予約投稿も、
            // 通常投稿 (posts/route.ts) と同じくフォロワーの `user:<id>`
            // ルームへ pushPostToUsers でライブ配信する。
            // 購読者への投稿通知は通常投稿同様 public のみが対象のため送らない。
            const targets = await prisma.follow
              .findMany({ where: { followingId: sp.authorId }, select: { followerId: true } })
              .catch(() => [] as { followerId: string }[]);
            // 2026-12-07 blitz 1941 #3: targets に作者本人を含める (close 分岐と同じ理由)。
            await pushPostToUsers(
              { ...result, poll: null, reactions: [], liked: false, reposted: false, bookmarked: false },
              [...targets.map((t) => t.followerId), sp.authorId],
              { allowPrivateAuthor: true }
            );
          } else if (sp.visibility === "self") {
            // 2026-12-08 0341 #3: 自分のみの予約投稿も作者本人の `user:<id>`
            // ルームへライブ配信する (従来は self 分岐が無く、公開時刻に
            // なっても作者のホームにはリロードまで出なかった)。
            await pushPostToUsers(
              { ...result, poll: null, reactions: [], liked: false, reposted: false, bookmarked: false },
              [sp.authorId],
              { allowPrivateAuthor: true }
            );
          }
          // 2026-12-13 連続スイープ 0341 #1: メンション通知は最後に送る
          // (通常投稿の優先順位。引用・購読者で通知済みの相手は除く)。
          // 2026-11-22 0741 #13: 1投稿のメンション通知は最大20人まで
          // （通常投稿と同じ。PostMention 行は全員分作成済み）。
          const mentionTargets = txResult.mentionNotifyTargets
            .filter((id) => !notifiedRecipientIds.has(id))
            .slice(0, 20);
          if (mentionTargets.length > 0) {
            // 2026-12-07 blitz 2341 #7: メンション通知行にプレビューが
            // 無く、通知一覧に本文が出なかった。pushNotification 側と
            // 同じ preview を保存する。
            await prisma.notification.createMany({
              data: mentionTargets.map((id) => ({
                type: "mention",
                recipientId: id,
                actorId: sp.authorId,
                entityId: result.id,
                preview: sp.content ? sp.content.slice(0, 140) : null,
              })),
            });
            await Promise.all(
              mentionTargets.map((id) =>
                pushNotification({
                  recipientId: id,
                  type: "mention",
                  actorId: sp.authorId,
                  actor: result.author,
                  entityId: result.id,
                  preview: sp.content ? sp.content.slice(0, 140) : null,
                })
              )
            );
          }
          publishedIds.push(result.id);
        } catch (err) {
          logger.error("scheduled-post publish failed", { scheduledPostId: sp.id, message: err instanceof Error ? err.message : String(err) });
        }
      }
      if (publishedIds.length >= MAX_PUBLISH_PER_RUN || examined >= MAX_EXAMINED_PER_RUN) break;
      // 取得枠に満たない頁はその区間の末尾。後半区間なら先頭へ回り込み、
      // 回り込み区間なら 1 周完了。
      if (page.length < PAGE_SIZE) {
        if (phase === "after" && scanStart) {
          phase = "wrap";
          continue;
        }
        break;
      }
    }
    // 次回は今回最後に調べた行の次から始める (1941 #21)。
    if (lastProcessed) scheduledScanCursor = lastProcessed;

    return NextResponse.json({ published: publishedIds.length, ids: publishedIds });
  } catch (err) {
    logger.error("internal/scheduled-posts failed", { message: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "予約投稿の公開に失敗しました" }, { status: 500 });
  }
}
