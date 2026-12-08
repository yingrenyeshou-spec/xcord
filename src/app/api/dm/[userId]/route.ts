import { getClientIp } from "@/lib/clientIp";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { dmCreateSchema } from "@/lib/validation";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { pushDmMessage } from "@/lib/realtimeNotify";
import { hasActiveTimeout } from "@/lib/timeout";
import { declinedHiddenPartnerIds, ensureDMRequest } from "@/lib/dmRequests";
import { encrypt } from "@/lib/dmCrypto";
import { decryptMessage, decryptMessages, getDmExpiresAt, notExpiredWhere } from "@/lib/dmPrivacy";

// 引用元 (replyTo) にも期限切れフィルタを付ける (V-M5)。notExpiredWhere() は
// 呼び出し時の時刻で評価する必要があるため、include は関数化する。
// 期限切れの引用元は replyTo: null として返る (親の全文が蘇らない)。
function replyInclude() {
  return {
    replyTo: {
      where: notExpiredWhere(),
      select: {
        id: true,
        content: true,
        images: true,
        sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      },
    },
  };
}

// 2026-12-07 連続スイープ 0541 #10: 返信の墓石。replyToId が残っているのに
// replyTo が解決できないメッセージへ { deleted: true } / { expired: true }
// の墓石を付ける。replyTo 自己参照 FK は外してあるため（migration
// 20261207060000_reply_tombstone_drop_reply_fk）、親のハードデリート後も
// replyToId が残り、ここで検出できる。期限切れの返信先も notExpiredWhere()
// で replyTo: null になるため墓石の対象に含め、文言で削除と区別する。
// 判定は未解決の replyToId を1回の findMany でまとめて行う（行が無ければ
// 削除済み、行があり expiresAt 切れなら期限切れ）。復号後に呼ぶこと。
// グループ版（groups/[id]/messages/route.ts）と同一の方式。
async function withReplyTombstones(messages: any[]): Promise<any[]> {
  const unresolved = [...new Set(messages.filter((m) => m.replyToId && !m.replyTo).map((m) => m.replyToId as string))];
  if (unresolved.length === 0) return messages;
  const targets = await prisma.directMessage.findMany({ where: { id: { in: unresolved } }, select: { id: true, expiresAt: true } });
  const byId = new Map(targets.map((t) => [t.id, t]));
  const now = new Date();
  return messages.map((m) => {
    if (!m.replyToId || m.replyTo) return m;
    const target = byId.get(m.replyToId);
    const expired = !!target && !!target.expiresAt && target.expiresAt <= now;
    return { ...m, replyTo: { id: m.replyToId, ...(expired ? { expired: true } : { deleted: true }) } };
  });
}

export async function GET(req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  const other = params.userId;

  // 2026-11-29 連続スイープ 2141 #12: 存在しないユーザー ID の履歴 GET は
  // 404 を返す（POST と同じ）。無いと画面が「会話を始めよう」の空表示＋
  // 生きたコンポーザーを出し、送信して初めて POST の 404 が出る。
  // 画面側の「ユーザーが見つかりません」表示は別班（E班）が担当。
  const recipient = await prisma.user.findUnique({ where: { id: other }, select: { id: true } });
  if (!recipient) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });

  // B6: POST と同じく、ブロック関係がある相手の履歴は返さない。
  // 従来の GET はブロック確認なしに最大 200 件返し、既読まで付けていた。
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: me, blockedId: other },
        { blockerId: other, blockedId: me },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のため表示できません" }, { status: 403 });

  // 承認前の DM は受信者に履歴を見せない (申請制の「承認するまで内容を見せない」を守る)。
  // 自分宛ての pending 申請 (other → me) があるときだけ 403 にする。
  // 送信者本人 (me → other の pending) の閲覧は許可する。
  // (申請行そのものが無い古い会話は対象外にするため、dmRequestNeeded ではなく
  //  pending 行の有無で判定する)
  // 2026-11-29 連続スイープ 2141 #11: GET 側のみの修正。
  // pending 行が残っていても、受信者 (me) が送信者 (other) をフォロー中なら
  // 申請は不要（dmRequestNeeded と同じ判定）なので pending を無視する。
  // フォロー経路への DMRequest 更新は入れない（フォロー API の
  // トランザクションを触らないため）。
  const [incomingPending, followsSender] = await Promise.all([
    prisma.dMRequest.findFirst({
      where: { fromUserId: other, toUserId: me, status: "pending" },
      select: { id: true },
    }),
    prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: me, followingId: other } },
      select: { followerId: true },
    }),
  ]);
  if (incomingPending && !followsSender) {
    return NextResponse.json({ error: "メッセージ申請の承認が必要です" }, { status: 403 });
  }

  // 2026-12-06 日次スイープ #2: 却下済みの会話は両者とも履歴を読めない
  // （「削除する」を押しても全履歴が読めていた穴）。ただしどちら向きかに
  // pending / accepted があればそちらを優先する（再申請・承認済み・却下した
  // 側からの再開）。フォロー中は pending と同じく申請不要のため除外する。
  // クールダウン中の送信者からのメッセージは保存だけされ、ライブ配信も
  // dmRequestNeeded が止めるため、却下した側には届かない。
  const declinedHidden = await declinedHiddenPartnerIds(me);
  if (declinedHidden.includes(other) && !followsSender) {
    return NextResponse.json({ error: "メッセージ申請が却下されたため表示できません" }, { status: 403 });
  }

  // P0-7: カーソルページング（チャンネル/グループと同じ契約）。
  // `before=<ISO時刻>` でそれより前の 50 件を新しい順に取り、時系列に反転して返す。
  const { searchParams } = new URL(req.url);
  const beforeParam = searchParams.get("before");
  const beforeDate =
    beforeParam && !Number.isNaN(Date.parse(beforeParam)) ? new Date(beforeParam) : null;
  const beforeIdParam = searchParams.get("beforeId");
  // 2026-12-08 連続スイープ 0941 #1: 解析不能な before / before なしの孤立した
  // beforeId は 400 にする (従来は黙って 1 ページ目を返し直していた)。
  if (beforeParam && Number.isNaN(Date.parse(beforeParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  if (!beforeParam && beforeIdParam) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }

  // 2026-12-07 連続スイープ 2141 #11: 会話内検索 (?q=)。グループ検索と同じく
  // 直近 500 件を復号してから JS で絞る (DM本文は暗号化のため DB 側の
  // contains 検索はできない)。ブロック／承認待ち／却下の 403 ゲートは上で
  // 済ませてある。結果は新しい順に最大 50 件。
  const qParam = (searchParams.get("q") || "").trim().slice(0, 200);
  if (qParam) {
    if (isRateLimited(`dm-msg-search:${me}`, 30, 60_000)) {
      return NextResponse.json({ error: "検索回数が多すぎます。少し待ってください" }, { status: 429 });
    }
    const pairWhere = {
      OR: [
        { senderId: me, receiverId: other },
        { senderId: other, receiverId: me },
      ],
    };
    const window_ = await prisma.directMessage.findMany({
      where: { AND: [pairWhere, notExpiredWhere()] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 500,
      include: {
        sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
        reactions: { select: { userId: true, emoji: true } },
        ...replyInclude(),
      },
    });
    const needle = qParam.toLowerCase();
    const matched = decryptMessages(window_).filter((m: any) => (m.content || "").toLowerCase().includes(needle));
    const results = await withReplyTombstones(matched.slice(0, 50));
    return NextResponse.json({ results, hasMore: matched.length > 50, windowLimited: window_.length >= 500, searched: window_.length });
  }

  // 2026-11-17 13:41 #2: around — 指定メッセージを含む前後 12 件＋対象（計 25 件）。
  // 返信ジャンプで、最新 50 件に無い古いメッセージへ飛ぶため (チャンネルと同じ仕組み)。
  const aroundParam = searchParams.get("around");
  if (aroundParam) {
    // 2026-11-21 21:41 #8: 対象取得にも期限切れフィルタを付ける。
    // findUnique は where に一意キーしか取れないため findFirst に変え、
    // notExpiredWhere() を AND する。期限切れなら target が null になり
    // 下の [] 返却に流れる (前後 12/13 件のクエリと同じ条件)。
    const target = await prisma.directMessage.findFirst({
      where: { id: aroundParam, AND: [notExpiredWhere()] },
      select: { id: true, senderId: true, receiverId: true, createdAt: true },
    });
    if (
      !target ||
      !(
        (target.senderId === me && target.receiverId === other) ||
        (target.senderId === other && target.receiverId === me)
      )
    ) {
      return NextResponse.json([]);
    }
    const pairWhere = {
      OR: [
        { senderId: me, receiverId: other },
        { senderId: other, receiverId: me },
      ],
    };
    const aroundInclude = {
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      reactions: { select: { userId: true, emoji: true } },
      ...replyInclude(),
    };
    const older = await prisma.directMessage.findMany({
      where: {
        AND: [
          pairWhere,
          { OR: [{ createdAt: { lt: target.createdAt } }, { createdAt: target.createdAt, id: { lte: target.id } }] },
          notExpiredWhere(),
        ],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 13,
      include: aroundInclude,
    });
    const newer = await prisma.directMessage.findMany({
      where: {
        AND: [
          pairWhere,
          { OR: [{ createdAt: { gt: target.createdAt } }, { createdAt: target.createdAt, id: { gt: target.id } }] },
          notExpiredWhere(),
        ],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 12,
      include: aroundInclude,
    });
    return NextResponse.json(await withReplyTombstones(decryptMessages([...older.reverse(), ...newer])));
  }

  const messages = await prisma.directMessage.findMany({
    where: {
      AND: [
        {
          OR: [
            { senderId: me, receiverId: other },
            { senderId: other, receiverId: me },
          ],
        },
        // 複合カーソル (createdAt, id)。同一ミリ秒のメッセージが複数あると
        // createdAt だけでは境界が欠落するため、beforeId があれば第2キーにする。
        ...(beforeDate
          ? [
              beforeIdParam
                ? { OR: [{ createdAt: { lt: beforeDate } }, { createdAt: beforeDate, id: { lt: beforeIdParam } }] }
                : { createdAt: { lt: beforeDate } },
            ]
          : []),
        // 消えるメッセージ: 期限切れのものは表示しない
        notExpiredWhere(),
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 50,
    include: {
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      reactions: { select: { userId: true, emoji: true } },
      ...replyInclude(),
    },
  });

  // 2026-11-23 1341 #5: 履歴 GET での自動既読化をやめた。従来は初回表示
  // (before なし) のたびに既読化していたため、バックグラウンドタブで開いた
  // だけ (中クリック・セッション復元・30秒ごとの SWR 再取得) でも、見てい
  // ないのに送信者側へ「既読」が付いた。既読化は可視性チェック付きの
  // POST /api/dm/[userId]/read (DM画面の markRead) だけに集約する。
  // (markRead は画面を開いた時・タブに戻った時・新着受信時に走るため、
  // 実際に見た場合の既読は従来通り付く。)

  return NextResponse.json(await withReplyTombstones(decryptMessages(messages.reverse())));
}

export async function POST(req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  if (params.userId === session.user.id) {
    return NextResponse.json({ error: "自分自身にはDMを送信できません" }, { status: 400 });
  }

  const recipient = await prisma.user.findUnique({ where: { id: params.userId }, select: { id: true } });
  if (!recipient) {
    return NextResponse.json({ error: "送信先ユーザーが見つかりません" }, { status: 404 });
  }

  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: params.userId },
        { blockerId: params.userId, blockedId: session.user.id },
      ],
    },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のためDMを送信できません" }, { status: 403 });

  // F3: タイムアウト中は DM を送信できない (従来はチャンネル投稿のみ制限されていた)
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中はメッセージを送信できません" }, { status: 403 });
  }

  const ip = getClientIp(req.headers);
  if (isRateLimited(`dm:user:${session.user.id}`, 10, 10_000) || isRateLimited(`dm:ip:${ip}`, 30, 10_000)) {
    return NextResponse.json({ error: "メッセージの送信間隔が短すぎます" }, { status: 429 });
  }

  const parsed = dmCreateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const body = parsed.data;
  const content = body.content;
  const images = body.images;
  const replyToId = body.replyToId || null;
  if (!content.trim() && images.length === 0 && !body.imageUrl) return NextResponse.json({ error: "内容が空です" }, { status: 400 });

  let safeReplyToId: string | null = null;
  if (replyToId) {
    // V-M5: 期限切れメッセージへの返信自体も認めない。
    const replyTarget = await prisma.directMessage.findFirst({
      where: {
        AND: [
          {
            id: replyToId,
            OR: [
              { senderId: session.user.id, receiverId: params.userId },
              { senderId: params.userId, receiverId: session.user.id },
            ],
          },
          notExpiredWhere(),
        ],
      },
    });
    if (!replyTarget) return NextResponse.json({ error: "返信先メッセージが見つかりません" }, { status: 400 });
    safeReplyToId = replyTarget.id;
  }

  // 2026-11-19 13:41 #9: 作成と配信で try/catch を分ける。
  // 作成自体が失敗した場合は従来通り 500 (下の catch)。
  // 配信ステップ (ensureDMRequest / pushDmMessage) の失敗では 500 を
  // 返さない。メッセージは保存済みのため、作成済みメッセージを 200 で
  // 返し、再送による重複送信と「送信に失敗しました」の誤表示を防ぐ。
  let dm;
  try {
    // 消えるメッセージ: 送信者のこの会話での設定が > 0 なら expiresAt を付ける。
    // 本文は保存時に暗号化する (空文字は画像のみメッセージのため暗号化しない)。
    const expiresAt = await getDmExpiresAt(session.user.id, params.userId);
    const storedContent = content ? encrypt(content) : content;
    dm = await prisma.$transaction(async (tx) =>
      tx.directMessage.create({
        data: {
          senderId: session.user.id,
          receiverId: params.userId,
          content: storedContent,
          expiresAt,
          imageUrl: images[0] || body.imageUrl || null,
          images,
          replyToId: safeReplyToId,
        },
        include: {
          sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
          ...replyInclude(),
        },
      })
    );
  } catch (error) {
    return prismaErrorResponse(error, "dm.create");
  }

  // レスポンスとソケット配信は復号したものを使う (暗号文をクライアントに返さない)。
  const view = decryptMessage({ ...dm, reactions: [] });
  try {
    // フォロー外からの DM はメッセージ申請になる（承認されるまで相手の一覧に出ない）。
    // 承認前の本文がトースト等に漏れないよう、申請を先に作ってから配信する。
    await ensureDMRequest(session.user.id, params.userId);
    await pushDmMessage(view);
  } catch (deliveryError) {
    // 配信の失敗はメッセージ自体の保存を無かったことにしない。
    // ソケット未配信の分は次回の一覧取得で拾えるため、ここでは握りつぶして
    // 作成済みメッセージを 200 で返す。
    console.error("[dm.create] delivery failed, message already saved", deliveryError);
  }
  return NextResponse.json(view);
}
