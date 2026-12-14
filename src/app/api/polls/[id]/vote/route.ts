// 投票エンドポイント
// POST /api/polls/[id]/vote  body: { optionIds: string[] }
//   - 単一選択の投票では、既存の自分の票をすべて削除してから1件だけ入れる
//   - 複数選択の投票では、送られてきた optionIds をそのまま自分の投票集合として上書き
//   - 期限切れの投票には投票不可
// GET  /api/polls/[id]/vote  現時点の集計 (匿名) を返す
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { shapePoll } from "@/lib/pollTypes";
import { postAudienceUserIds, pushPollUpdatedToUsers } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";
import { canInteractWithPost } from "@/lib/postAccess";
import { hasActiveTimeout } from "@/lib/timeout";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  // 2026-11-21 B8 #11: 全投票行ではなく「選択肢ごとの件数（_count）＋自分の投票」
  // だけ取得する（フィード・詳細と同じ shapePoll の _count 形式）。
  const poll = await prisma.poll.findUnique({
    where: { id: params.id },
    include: {
      options: { include: { _count: { select: { votes: true } } } },
      votes: meId ? { where: { userId: meId }, select: { optionId: true, userId: true } } : false,
    },
  });
  if (!poll) return NextResponse.json({ error: "投票が見つかりません" }, { status: 404 });
  // 2026-11-20 19:41 #16: JWT の isAdmin クレームは降格後も最大 30 日残るため、
  // 管理者判定は DB で再確認する (詳細 GET と同じ)。
  const isAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;
  // 19:41 #5: フォロワー限定・親しい友達限定の投票の途中経過が、
  // 見られなくなったはずの相手にも読めないよう、紐づく投稿の
  // 可視性・ブロック確認を通す (POST と同じ canInteractWithPost)。
  const post = await prisma.post.findUnique({
    where: { id: poll.postId },
    include: { author: { select: { isPrivate: true } } },
  });
  if (!post) return NextResponse.json({ error: "投票が見つかりません" }, { status: 404 });
  const allowed = await canInteractWithPost({
    meId,
    isAdmin,
    authorId: post.authorId,
    visibility: post.visibility,
    authorPrivate: post.author?.isPrivate,
  });
  if (!allowed) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });
  return NextResponse.json(shapePoll(poll, meId));
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-11-20 19:41 #6: タイムアウト中は投票できない (投稿・編集・リアクションと同じ)。
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中は投票できません" }, { status: 403 });
  }

  // 01:41 #4: 投票の連打で票を書き換え続けるのを防ぐ (30回/分)。
  if (isRateLimited(`poll-vote:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "投票が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-12-04 連続スイープ 1141 #20: 生 req.json() を parseJsonBody に寄せる
  // (1MB 上限・413)。不正 JSON は従来通り {} 扱い (有効な選択肢なしの 400 になる)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const optionIds: string[] = Array.isArray(body.optionIds) ? body.optionIds.filter((x: any) => typeof x === "string") : [];

  const poll = await prisma.poll.findUnique({
    where: { id: params.id },
    include: { options: { select: { id: true } } },
  });
  if (!poll) return NextResponse.json({ error: "投票が見つかりません" }, { status: 404 });
  // 03:41 #3 / 19:41 #5: 投票も紐づく投稿の可視性・ブロック確認を通す
  // (GET と同じ canInteractWithPost)。見られない投稿には投票できない。
  const post = await prisma.post.findUnique({
    where: { id: poll.postId },
    include: { author: { select: { isPrivate: true } } },
  });
  if (!post) return NextResponse.json({ error: "投票が見つかりません" }, { status: 404 });
  // 2026-11-20 19:41 #16: JWT の isAdmin クレームは降格後も最大 30 日残るため、
  // 管理者判定は DB で再確認する (詳細 GET と同じ)。
  const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
  const allowed = await canInteractWithPost({
    meId: session.user.id,
    isAdmin,
    authorId: post.authorId,
    visibility: post.visibility,
    authorPrivate: post.author?.isPrivate,
  });
  if (!allowed) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });
  if (poll.closesAt.getTime() <= Date.now()) {
    return NextResponse.json({ error: "この投票は締め切られています" }, { status: 400 });
  }

  // 2026-12-11 連続スイープ 1941 #8: 長さ検査の前に重複を除く。
  // 同じ選択肢を 2 回送っても実質 1 択なのに、従来は単一選択の 400
  // になっていた (保存側は skipDuplicates で無害化できる)。
  const validIds = new Set(poll.options.map((o) => o.id));
  const requested = [...new Set(optionIds.filter((id) => validIds.has(id)))];
  if (requested.length === 0) {
    return NextResponse.json({ error: "有効な選択肢がありません" }, { status: 400 });
  }
  if (!poll.multiSelect && requested.length > 1) {
    return NextResponse.json({ error: "この投票は単一選択です" }, { status: 400 });
  }

  // 自分の既存票を全削除 → 送られてきた optionIds を新規追加。
  // 2026-12-12 連続スイープ 1941 #14: バッチトランザクション (Read Committed)
  // では未投票状態で2タブ同時投票すると両方の削除が0件のまま別々の選択肢を
  // 挿入でき、単一選択でも1人に2票入った (ユニーク制約は
  // (pollId, userId, optionId) のみ)。DMピン／グループピンと同じく
  // Serializable＋P2034 リトライ (最大3回) で直列化する。tx 内で自分の票を
  // 先に読むことで述語ロックを張り、並行挿入を直列化失敗として検出させる。
  // 同じ選択肢への同時投票で P2002 になる場合も再試行する (再試行時は
  // 先行した票を削除してから入れるため後勝ちの1票に収束する)。
  // 2026-12-14 連続スイープ 1941 #7: 可視性・締切チェックと票の保存の
  // 間に投稿がゴミ箱入り／限定化／ブロック／締切跨ぎになっても票が
  // 成立していた。トランザクション内で投稿行・投票行を FOR UPDATE で
  // ロックし (reaction / repost の作成と同じ方式)、削除・visibility・
  // 締切・鍵アカ化・フォロー解除・ブロック/ミュートを再確認してから
  // 票を書き換える。ロック後に始まった削除・限定化はこの投票の後に
  // 直列化されるため、投票時点では見えていたものとして扱える。
  let voteOutcome: "ok" | "gone" | "closed" = "ok";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      voteOutcome = await prisma.$transaction(
        async (tx) => {
          const lockedPost = await tx.$queryRaw<{ deletedAt: Date | null; visibility: string; authorId: string }[]>`
            SELECT "deletedAt", visibility, "authorId" FROM "Post" WHERE id = ${poll.postId} FOR UPDATE
          `;
          if (
            lockedPost.length === 0 ||
            lockedPost[0].deletedAt ||
            lockedPost[0].visibility !== post.visibility ||
            lockedPost[0].authorId !== post.authorId
          ) {
            return "gone" as const;
          }
          const lockedPoll = await tx.$queryRaw<{ closesAt: Date }[]>`
            SELECT "closesAt" FROM "Poll" WHERE id = ${poll.id} FOR UPDATE
          `;
          if (lockedPoll.length === 0) return "gone" as const;
          if (new Date(lockedPoll[0].closesAt).getTime() <= Date.now()) return "closed" as const;
          // チェック後に変わりうる閲覧条件 (鍵アカ化・フォロー解除・
          // 親しい友達解除・ブロック/ミュート) も tx 内で見直す
          // (canInteractWithPost と同じ判定。管理者・作者本人は素通し)。
          if (!isAdmin && session.user.id !== post.authorId) {
            const author = await tx.user.findUnique({
              where: { id: post.authorId },
              select: { isPrivate: true },
            });
            if (!author) return "gone" as const;
            const needsFollow = author.isPrivate || post.visibility === "followers";
            if (needsFollow) {
              const follow = await tx.follow.findUnique({
                where: { followerId_followingId: { followerId: session.user.id, followingId: post.authorId } },
                select: { id: true },
              });
              if (!follow) return "gone" as const;
            }
            if (post.visibility === "close") {
              const close = await tx.closeFriend.findFirst({
                where: { ownerId: post.authorId, targetId: session.user.id },
                select: { id: true },
              });
              if (!close) return "gone" as const;
            }
            if (post.visibility === "self") return "gone" as const;
            const [block, mute] = await Promise.all([
              tx.block.findFirst({
                where: {
                  OR: [
                    { blockerId: session.user.id, blockedId: post.authorId },
                    { blockerId: post.authorId, blockedId: session.user.id },
                  ],
                },
                select: { id: true },
              }),
              tx.mute.findFirst({
                where: { muterId: session.user.id, mutedId: post.authorId },
                select: { id: true },
              }),
            ]);
            if (block || mute) return "gone" as const;
          }
          await tx.pollVote.findMany({
            where: { pollId: poll.id, userId: session.user.id },
            select: { id: true },
          });
          await tx.pollVote.deleteMany({ where: { pollId: poll.id, userId: session.user.id } });
          await tx.pollVote.createMany({
            data: requested.map((oid) => ({
              pollId: poll.id,
              optionId: oid,
              userId: session.user.id!,
            })),
            skipDuplicates: true,
          });
          return "ok" as const;
        },
        { isolationLevel: "Serializable" }
      );
      break;
    } catch (e: any) {
      if ((e?.code === "P2034" || e?.code === "P2002") && attempt < 2) continue;
      if (e?.code === "P2034" || e?.code === "P2002") {
        return NextResponse.json({ error: "混雑しています。もう一度お試しください" }, { status: 409 });
      }
      throw e;
    }
  }

  if (voteOutcome === "gone") {
    return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });
  }
  if (voteOutcome === "closed") {
    return NextResponse.json({ error: "この投票は締め切られています" }, { status: 400 });
  }

  const updated = await prisma.poll.findUnique({
    where: { id: poll.id },
    include: {
      options: { include: { _count: { select: { votes: true } } } },
      votes: { where: { userId: session.user.id }, select: { optionId: true, userId: true } },
    },
  });
  const shaped = shapePoll(updated, session.user.id);
  // 2026-12-10 連続スイープ 0341 #4: 投票合計をライブ配信する。
  // pushPostCounts と同形の小さな emit (global._io を取り、timeline ルームへ
  // "poll:updated" を送る。失敗時は握りつぶす)。realtimeNotify.ts へ hoist
  // する場合は別ラウンドで (同ファイルは他班が編集中のためここでは触らない)。
  // 配信は紐づく投稿が public のときに限る。限定投稿 (followers/close/self)
  // の途中経過は poll GET が canInteractWithPost で 403 にする設計のため、
  // timeline 全体への配信は読めない人に途中経過を漏らす。
  // 2026-12-11 連続スイープ 0341 #7: 限定投稿の投票合計は閲覧可の層へ
  // targeted 配信する (下の else if)。public 版と同じく myVotes は空にする。
  // ペイロードの poll は POST が返す shapePoll と同じ整形済み投票だが、
  // myVotes だけ空にする。投票者の myVotes をそのまま送ると、受け取った
  // 全員の PollDisplay が「自分が投票した」と誤認して結果表示＋選択済み
  // マークになってしまうため。受け取り側は自分の myVotes を温存して
  // マージする (PostCard / PollDisplay 参照)。
  // 2026-12-14 連続スイープ 1941 #7: 配信先は投票後に取り直した投稿の
  // 状態で決める。コミット直後に限定化・鍵アカ化・ゴミ箱入りした場合に
  // チェック時点の public 判定で timeline 全体へ途中経過を流さない。
  const freshPost = await prisma.post
    .findUnique({
      where: { id: post.id },
      select: { id: true, authorId: true, visibility: true, author: { select: { isPrivate: true } } },
    })
    .catch(() => null);
  if (shaped && freshPost && freshPost.visibility === "public" && !freshPost.author?.isPrivate) {
    try {
      const io = (global as any)._io;
      if (io) io.to("timeline").emit("poll:updated", { postId: post.id, poll: { ...shaped, myVotes: [] } });
    } catch {
      /* ソケットが無い環境 (next dev 単体起動時など) では何もしない */
    }
  } else if (shaped && freshPost && freshPost.visibility === "public" && freshPost.author?.isPrivate) {
    // 鍵アカ作者の public 投稿は非フォロワーに見られないため、投票の
    // 質問・選択肢・途中経過を timeline 全体へ流さない。フォロワー＋
    // 作者本人＋投票者へ targeted 配信する (投稿作成の鍵アカ分岐と同じ)。
    try {
      const followers = await prisma.follow
        .findMany({ where: { followingId: post.authorId }, select: { followerId: true } })
        .catch(() => [] as { followerId: string }[]);
      pushPollUpdatedToUsers(post.id, { ...shaped, myVotes: [] }, [
        ...followers.map((f) => f.followerId),
        post.authorId,
        session.user.id,
      ]);
    } catch {
      /* 配信失敗は投票自体を失敗させない */
    }
  } else if (shaped && freshPost && freshPost.visibility !== "public") {
    // 2026-12-11 連続スイープ 0341 #7: 限定投稿の投票合計も閲覧可の層へ
    // targeted 配信する (フォロワー／親しい友達＋作者本人)。timeline ルーム全体へ
    // 送ると読めない人に途中経過が漏れるため送れない。従来は投票者本人の
    // POST レスポンスだけが更新され、投票者以外はずっと古い合計のままだった。
    try {
      const audience = await postAudienceUserIds(freshPost.authorId, freshPost.visibility);
      pushPollUpdatedToUsers(post.id, { ...shaped, myVotes: [] }, audience);
    } catch {
      /* ソケットが無い環境では何もしない */
    }
  }
  return NextResponse.json(shaped);
}
