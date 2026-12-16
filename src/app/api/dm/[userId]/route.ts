import { getClientIp } from "@/lib/clientIp";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { dmPrivateCreateSchema, dmAttachmentsOwnedBy } from "@/lib/validation";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { pushDmMessage } from "@/lib/realtimeNotify";
import { hasActiveTimeout } from "@/lib/timeout";
import { advanceCooldownHiddenBefore, cancelledHiddenPartnerIds, declinedHiddenPartnerIds, dmHiddenBeforeAt, ensureDMRequest, hasIncomingPendingDmRequest } from "@/lib/dmRequests";
import { isBlockedPair, lockBlockPair } from "@/lib/blockPairLock";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { encrypt } from "@/lib/dmCrypto";
import { decryptMessage, decryptMessages, getDmExpiresAt, notExpiredWhere } from "@/lib/dmPrivacy";
import { parseQuery } from "@/lib/messageSearchQuery";
import { getAttachmentKind } from "@/lib/attachments";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { escapeLikePattern } from "@/lib/likeEscape";

// 引用元 (replyTo) にも期限切れフィルタを付ける (V-M5)。notExpiredWhere() は
// 呼び出し時の時刻で評価する必要があるため、include は関数化する。
// 期限切れの引用元は replyTo: null として返る (親の全文が蘇らない)。
function replyInclude(hidden?: { senderId: string; before: Date } | null) {
  return {
    replyTo: {
      // 2026-12-13 1341 #3: 取消・却下前の相手のメッセージは引用経由でも
      // 出さない (replyTo: null になり墓石表示に流れる)。
      where: hidden
        ? { AND: [notExpiredWhere(), { NOT: { senderId: hidden.senderId, createdAt: { lte: hidden.before } } }] }
        : notExpiredWhere(),
      select: {
        id: true,
        content: true,
        images: true,
        // 2026-12-14 連続スイープ 1341 #15: 引用元の期限を返し、
        // 画面側で期限到達時に墓石化・返信バナー解除できるようにする。
        expiresAt: true,
        senderId: true,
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

  // 2026-12-11 連続スイープ 2141 #6: 履歴 GET にも他の DM GET と同じ
  // 30回/分を付ける（/api/dm 一覧・requests 一覧・検索 q 経路・通話ログ
  // GET と同型。従来は履歴 GET と申請状態 GET だけ制限が無かった）。
  if (isRateLimited(`dm-history:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "履歴の取得が多すぎます。少し待ってください" }, { status: 429 });
  }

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
  // 2026-12-13 1341 #3: 取り消された側は、送信者をフォロー中でも
  // 表示しない (却下のフォロー例外を取消には適用しない)。取り消した
  // 送信者本人は cancelledHiddenPartnerIds に入らないため閲覧できる。
  const cancelledHidden = await cancelledHiddenPartnerIds(me);
  if (cancelledHidden.includes(other)) {
    return NextResponse.json({ error: "メッセージ申請が取り消されたため表示できません" }, { status: 403 });
  }
  if (declinedHidden.includes(other) && !followsSender) {
    return NextResponse.json({ error: "メッセージ申請が却下されたため表示できません" }, { status: 403 });
  }
  // 2026-12-13 1341 #3: 再申請・承認後も、取消・却下 (とクールダウン中
  // の送信) より前に相手が送った分は出さない。検索・around・通常取得の
  // 全経路に同じ境界を付ける。
  const hiddenBefore = await dmHiddenBeforeAt(other, me);
  const hiddenClause = hiddenBefore
    ? [{ NOT: { senderId: other, receiverId: me, createdAt: { lte: hiddenBefore } } }]
    : [];
  const replyHidden = hiddenBefore ? { senderId: other, before: hiddenBefore } : null;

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
  const qParam = (searchParams.get("q") || "").trim();
  // 2026-12-13 連続スイープ 2341 #53: 200字超過は無言で切り捨てず 400。
  if (qParam.length > 200) return NextResponse.json({ error: "検索クエリは200字までです" }, { status: 400 });
  if (qParam) {
    if (isRateLimited(`dm-msg-search:${me}`, 30, 60_000)) {
      return NextResponse.json({ error: "検索回数が多すぎます。少し待ってください" }, { status: 429 });
    }
    // 2026-12-11 連続スイープ 1341 #6: グループ検索と同じ parseQuery
    // (has:/from:/since:/until: 演算子。誤用は 400 で知らせる)。
    // 従来はクエリ全体を小文字化して部分一致するだけで、演算子は無言で
    // 0 件になっていた。
    const parsed = parseQuery(qParam);
    if (parsed.error) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const { text, quotedText, from, since, until, has } = parsed;
    if (text.length === 0 && !from && !since && !until && !has) return NextResponse.json({ results: [], hasMore: false, nextCursorCreatedAt: null, nextCursorId: null });
    // グループ検索と同じく、from: のユーザーが存在しないときは 400。
    // 1:1 の会話のため、存在するが会話の相手でない from: は
    // フィルタで 0 件になる (誤用ではないため 400 にしない)。
    if (from) {
      // 2026-12-13 連続スイープ 1541 #62: 存在確認に除外集合 (双方向
      // ブロック＋ミュート) を当てる。従来は全ユーザー対象で、除外相手の
      // 存在確認オラクルになっていた (チャンネル・グループ検索と同じ)。
      const excludedIds = await getExcludedAuthorIds(me);
      // 2026-12-13 連続スイープ 2341 #47: 自分と会話相手は除外集合から
      // 外す。ミュートした相手でもキーワード検索では結果が返るのに
      // from:相手 だけ「見つかりません」400 になっていた (1:1 の会話
      // 相手の存在は既知のため、存在オラクルにはならない)。
      excludedIds.delete(me);
      excludedIds.delete(other);
      const fromExists = await prisma.user.findFirst({
        where: {
          ...(excludedIds.size > 0 ? { id: { notIn: Array.from(excludedIds) } } : {}),
          OR: [
            { username: { contains: escapeLikePattern(from), mode: "insensitive" } },
            { displayName: { contains: escapeLikePattern(from), mode: "insensitive" } },
          ],
        },
        select: { id: true },
      });
      if (!fromExists) return NextResponse.json({ error: `from: に指定したユーザーが見つかりません: ${from}` }, { status: 400 });
    }
    const pairWhere = {
      OR: [
        { senderId: me, receiverId: other },
        { senderId: other, receiverId: me },
      ],
    };
    // 2026-12-09 日次 #4: ?q= にも before／beforeId カーソルを付ける。
    // 従来は常に直近 500 件の窓だけを見て最大 50 件で打ち切り、続きを取る
    // 手段が無かった。カーソルがあれば窓を古い方へずらして次の 500 件を見る。
    // before の 400 判定は上の共通処理で済ませてある。
    const window_ = await prisma.directMessage.findMany({
      where: {
        AND: [
          pairWhere,
          ...(beforeDate
            ? [
                beforeIdParam
                  ? { OR: [{ createdAt: { lt: beforeDate } }, { createdAt: beforeDate, id: { lt: beforeIdParam } }] }
                  : { createdAt: { lt: beforeDate } },
              ]
            : []),
          notExpiredWhere(),
          ...hiddenClause,
          // since:/until: はグループ検索と同じく DB 側で日付絞り込みする。
          ...(since || until
            ? [{ createdAt: { ...(since ? { gte: since } : {}), ...(until ? { lte: until } : {}) } }]
            : []),
        ],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 500,
      include: {
        sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
        reactions: { select: { userId: true, emoji: true } },
        ...replyInclude(replyHidden),
      },
    });
    const needles = text.map((t) => t.toLowerCase());
    // 2026-12-09 日次 #13: 「画像」「写真」「添付」等の検索語は添付あり
    // メッセージにもヒットさせる（チャンネル検索 2026-12-08 #20 と同型）。
    // 従来は本文のみの includes 判定で、本文が空の画像・GIF・ボイスだけの
    // メッセージは一致し得なかった。
    // 2026-12-14 連続スイープ 2341 #24: 引用符で囲んだ "画像" 等は
    // リテラル検索の意図なので添付検索への変換対象から外す
    // (チャンネル検索 2341 #50 と同型。parseQuery の quotedText で判別)。
    const singleQuoted =
      needles.length === 1 && (quotedText ?? []).some((qt) => qt.toLowerCase() === needles[0]);
    const wantsAttachment = !singleQuoted && needles.length === 1 && /^(画像|写真|添付|イメージ|images?|photos?|pics?|動画|ビデオ|videos?|ファイル|files?)$/i.test(needles[0]);
    const hasAttachment = (m: any) => (Array.isArray(m.images) && m.images.length > 0) || !!m.imageUrl;
    // 2026-12-10 連続スイープ 0541 #9 [Low]: 「ボイス」「音声」等の検索語は
    // ボイスメッセージにもヒットさせる。ボイスは本文空＋#voice 付き URL で
    // 保存されるため本文検索では一致し得ない（日次 #13 の残り）。
    // 添付全般ではなく #voice 付きのものだけを対象にする（「ボイス」で
    // 画像までヒットしないようにする）。
    const wantsVoice = !singleQuoted && needles.length === 1 && /^(ボイス|音声|voice|audio)$/i.test(needles[0]);
    const hasVoice = (m: any) =>
      [...(Array.isArray(m.images) ? m.images : []), ...(m.imageUrl ? [m.imageUrl] : [])].some(
        (u: any) => typeof u === "string" && u.includes("#voice")
      );
    // 「画像」等の添付検索はボイスだけのメッセージにヒットさせない
    // （ボイスも images に URL を持つため、区別しないと「画像」でボイス
    // まで返ってしまう。ボイスは上の wantsVoice 側の語で探す）。
    const hasNonVoiceAttachment = (m: any) =>
      [...(Array.isArray(m.images) ? m.images : []), ...(m.imageUrl ? [m.imageUrl] : [])].some(
        (u: any) => typeof u === "string" && !u.includes("#voice")
      );
    // 演算子のみの検索 (text なし) では本文フィルタを掛けず、from:/has:
    // だけで絞る。「画像」「ボイス」等の単語の特別扱いは残す。
    const fromNeedle = from ? from.toLowerCase() : null;
    const matched = decryptMessages(window_).filter((m: any) => {
      if (fromNeedle) {
        const name = `${m.sender?.username || ""} ${m.sender?.displayName || ""}`.toLowerCase();
        if (!name.includes(fromNeedle)) return false;
      }
      if (needles.length > 0) {
        // 2026-12-13 連続スイープ 1541 #66: 各キーワードを AND で判定。
        const contentHit = needles.every((n) => (m.content || "").toLowerCase().includes(n));
        const attachmentHit = wantsAttachment && hasAttachment(m) && hasNonVoiceAttachment(m);
        const voiceHit = wantsVoice && hasVoice(m);
        if (!contentHit && !attachmentHit && !voiceHit) return false;
      }
      // 2026-12-07 連続スイープ 2141 #5 と同型の has: 判定
      // (グループ検索・チャンネル検索と同じ getAttachmentKind)。
      if (has) {
        const urls = [...(Array.isArray(m.images) ? m.images : []), ...(m.imageUrl ? [m.imageUrl] : [])];
        if (has === "image" && !urls.some((u) => getAttachmentKind(u) === "image")) return false;
        if (has === "video" && !urls.some((u) => getAttachmentKind(u) === "video")) return false;
        if (has === "file" && !urls.some((u) => getAttachmentKind(u) === "file")) return false;
        if (has === "link" && !/https?:\/\/\S+/.test(m.content || "")) return false;
        if (has === "voice" && !urls.some((u: any) => typeof u === "string" && u.includes("#voice"))) return false;
      }
      return true;
    });
    // 2026-12-14 連続スイープ 2341 #18: スクショ防止ON (自分・相手
    // どちらか) の会話と消えるメッセージ (expiresAt 付き) は、検索結果
    // プレビューに本文・添付を出さない (DM一覧プレビュー 2141 #20・
    // グループ検索と同じ定型文マスク。一致判定自体は従来通り行い、
    // 該当メッセージは履歴画面で保護モードのまま開ける)。引用元だけが
    // 消えるメッセージの場合も引用プレビューをマスクする。
    const screenshotRow = await prisma.dMNotifySetting.findFirst({
      where: {
        screenshotProtection: true,
        OR: [
          { userId: me, partnerId: other },
          { userId: other, partnerId: me },
        ],
      },
      select: { userId: true },
    });
    const screenshotProtection = !!screenshotRow;
    const results = (await withReplyTombstones(matched.slice(0, 50))).map((m: any) => {
      if (screenshotProtection || m.expiresAt) {
        return { ...m, content: "メッセージ", images: [], imageUrl: null, replyTo: null, hidePreview: true };
      }
      if (m.replyTo?.expiresAt) {
        return { ...m, replyTo: { ...m.replyTo, content: "メッセージ", images: [], hidePreview: true } };
      }
      return m;
    });
    // hasMore: 51件目以降がある場合に加え、窓が満杯（500件）なら一致0件
    // でも true にする（窓より古い一致がまだある可能性がある。
    // チャンネル検索 2026-12-09 連続スイープ 0741 #6 と同型。
    // 2026-12-11 連続スイープ 2141 #2: 旧条件は window_.length >= 500
    // かつ matched.length > 0 で、0件の窓で行き止まりになっていた）。
    // 2026-12-12 連続スイープ 0541 DM #2: 次窓のカーソルをサーバーが返す。
    // 従来はクライアントが表示済み最古一致（0件時は読み込み済み履歴の最古）
    // をカーソルにしていたため、新規一致0件の窓ではカーソルが進まず同じ
    // 窓を繰り返し要求した。一致が50件を超える場合は51件目以降を取りこぼ
    // さないよう50件目の一致を、それ以下（窓内の一致を全て返した場合）は
    // 窓末尾（最古の行）を次カーソルにする。窓が空なら null。
    const nextCursorRow = matched.length > 50 ? results[results.length - 1] : window_[window_.length - 1];
    return NextResponse.json({
      results,
      screenshotProtection,
      hasMore: matched.length > 50 || window_.length >= 500,
      windowLimited: window_.length >= 500,
      searched: window_.length,
      nextCursorCreatedAt: nextCursorRow ? new Date(nextCursorRow.createdAt).toISOString() : null,
      nextCursorId: nextCursorRow ? nextCursorRow.id : null,
    });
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
      ) ||
      // 2026-12-13 1341 #3: 取消・却下前の相手の分は around でも出さない。
      (hiddenBefore && target.senderId === other && target.createdAt <= hiddenBefore)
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
      ...replyInclude(replyHidden),
    };
    const older = await prisma.directMessage.findMany({
      where: {
        AND: [
          pairWhere,
          { OR: [{ createdAt: { lt: target.createdAt } }, { createdAt: target.createdAt, id: { lte: target.id } }] },
          notExpiredWhere(),
          ...hiddenClause,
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
          ...hiddenClause,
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
        ...hiddenClause,
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 50,
    include: {
      sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      reactions: { select: { userId: true, emoji: true } },
      ...replyInclude(replyHidden),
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
  // 2026-12-14 連続スイープ 1341 次点: 試行レート制限を DB 照会の
  // 前に置く (無効な送信先・ブロック相手への試行でも DB を叩き
  // 続けられないようにする)。通常の送信制限 (下) はそのまま。
  const attemptIp = getClientIp(req.headers);
  if (isRateLimited(`dm:attempt:user:${session.user.id}`, 30, 10_000) || isRateLimited(`dm:attempt:ip:${attemptIp}`, 90, 10_000)) {
    return NextResponse.json({ error: "メッセージの送信間隔が短すぎます" }, { status: 429 });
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

  // 2026-12-09 日次 #12: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  // DM編集ルートと同じ方式。
  let rawBody: unknown;
  try {
    rawBody = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const parsed = dmPrivateCreateSchema.safeParse(rawBody ?? null);
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  const body = parsed.data;
  const content = body.content;
  const images = body.images;
  // 2026-12-15 連続スイープ 0541 DM #5: 冪等キー。応答喪失時の
  // 再送で同じキーが来たら、保存済みの行をそのまま返す (二重送信
  // 防止)。別相手への同じキー再利用は 409。
  const clientMessageId = body.clientMessageId || null;
  if (clientMessageId) {
    const existingDm = await prisma.directMessage.findUnique({
      where: { senderId_clientMessageId: { senderId: session.user.id, clientMessageId } },
      include: {
        sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
        ...replyInclude(),
      },
    });
    if (existingDm) {
      if (existingDm.receiverId !== params.userId) {
        return NextResponse.json({ error: "冪等キーが別の送信で使われています" }, { status: 409 });
      }
      return NextResponse.json(decryptMessage({ ...existingDm, reactions: [] }));
    }
  }
  const replyToId = body.replyToId || null;
  if (!content.trim() && images.length === 0 && !body.imageUrl) return NextResponse.json({ error: "内容が空です" }, { status: 400 });
  // 2026-12-16 日次 #8: 他人の dm/ 添付 URL の再投稿を拒否する (グループと同型)。
  if (!dmAttachmentsOwnedBy([...images, body.imageUrl], session.user.id)) {
    return NextResponse.json({ error: "この添付ファイルは送信できません" }, { status: 403 });
  }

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
    // 2026-12-13 1341 #3: 取消・却下前のメッセージへ返信すると引用で
    // 本文が相手へ復活する。返信先の送信者→受信者方向の境界以前なら弾く。
    const replyHiddenBefore = await dmHiddenBeforeAt(replyTarget.senderId, replyTarget.receiverId);
    if (replyHiddenBefore && replyTarget.createdAt <= replyHiddenBefore) {
      return NextResponse.json({ error: "返信先メッセージが見つかりません" }, { status: 400 });
    }
    // 2026-12-14 連続スイープ 2141 #16: 承認前 (相手→自分 pending・
    // 未フォロー) の会話への返信引用を止める。履歴・既読・リアクション
    // は止まるのに返信だけ素通りし、応答の引用 (replyTo) で承認前
    // 本文が受信者に読めた。下の Tx 内でも再確認する。
    if (await hasIncomingPendingDmRequest(session.user.id, params.userId)) {
      return NextResponse.json({ error: "メッセージ申請の承認が必要です" }, { status: 403 });
    }
    safeReplyToId = replyTarget.id;
  }

  // 2026-11-19 13:41 #9: 作成と配信で try/catch を分ける。
  // 作成自体が失敗した場合は従来通り 500 (下の catch)。
  // 配信ステップ (ensureDMRequest / pushDmMessage) の失敗では 500 を
  // 返さない。メッセージは保存済みのため、作成済みメッセージを 200 で
  // 返し、再送による重複送信と「送信に失敗しました」の誤表示を防ぐ。
  // 2026-12-14 連続スイープ 1341 #19: 申請行をメッセージ保存より
  // 先に作る。従来は保存→申請行作成の順で、承認前本文が一瞬
  // 読める窓があり、申請行作成に失敗すると無ゲートのまま200で
  // 恒常公開されていた。ensureDMRequest が失敗したら保存しない。
  // 2026-12-14 連続スイープ 2141 #19: ensure 自体も block-pair
  // ロック内 Tx で実行する。ロック外だとブロック掃除 (ロック内
  // cancelled 化) の後に ensure が pending 行を後生えさせ、送信は
  // 403 でも申請が残って解除後に古い申請・プレビューが復活した。
  let dm;
  const deferredNotify: Array<() => Promise<void>> = [];
  try {
    // 消えるメッセージ: 送信者のこの会話での設定が > 0 なら expiresAt を付ける。
    // 本文は保存時に暗号化する (空文字は画像のみメッセージのため暗号化しない)。
    const expiresAt = await getDmExpiresAt(session.user.id, params.userId);
    const storedContent = content ? encrypt(content) : content;
    dm = await prisma.$transaction(async (tx) => {
      // 次点: ブロック競合で通常送信が保存されるのを防ぐ。ブロック
      // ルートと同じペア単位 advisory lock を取り、Tx 内でブロックを
      // 再確認してから作る (ブロック作成と直列化される)。
      await lockBlockPair(tx, session.user.id, params.userId);
      if (await isBlockedPair(tx, session.user.id, params.userId)) throw new Error("DM_SEND_BLOCKED");
      // #16: 返信引用の pending ゲートもロック内 Tx で再確認する
      // (事前確認後に相手の申請が pending 化する競合対策)。
      if (safeReplyToId && (await hasIncomingPendingDmRequest(session.user.id, params.userId, tx))) {
        throw new Error("DM_SEND_REPLY_PENDING");
      }
      // #19 (2141): 申請行作成も同じ Tx 内・保存前に行う。失敗すれば
      // Tx ごとロールバックし、メッセージは保存されない。新規 pending
      // 通知はコミット後へ遅らせる。
      const requestRow = await ensureDMRequest(session.user.id, params.userId, {
        client: tx,
        deferNotify: (fn) => deferredNotify.push(fn),
      });
      const created = await tx.directMessage.create({
        data: {
          senderId: session.user.id,
          receiverId: params.userId,
          content: storedContent,
          expiresAt,
          imageUrl: images[0] || body.imageUrl || null,
          images,
          replyToId: safeReplyToId,
          clientMessageId,
        },
        include: {
          sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
          ...replyInclude(),
        },
      });
      // 0541 DM #1: クールダウン中なら境界を作成時刻まで進める
      // (同一 Tx。進めないと再承認後にこの本文が相手へ漏れる)。
      await advanceCooldownHiddenBefore(tx, requestRow, created.createdAt);
      return created;
    });
  } catch (error: any) {
    if (error?.message === "DM_SEND_BLOCKED") {
      return NextResponse.json({ error: "ブロック関係のためDMを送信できません" }, { status: 403 });
    }
    if (error?.message === "DM_REQUEST_RATE_LIMITED") {
      return NextResponse.json({ error: "メッセージ申請が多すぎます。しばらくしてからお試しください" }, { status: 429 });
    }
    if (error?.message === "DM_SEND_REPLY_PENDING") {
      return NextResponse.json({ error: "メッセージ申請の承認が必要です" }, { status: 403 });
    }
    // 0541 DM #5: 同じ冪等キーの並行送信が先に保存していた場合は
    // その行を返す (ユニーク制約違反を 500 にしない)。
    if (clientMessageId && error?.code === "P2002") {
      const existingDm = await prisma.directMessage.findUnique({
        where: { senderId_clientMessageId: { senderId: session.user.id, clientMessageId } },
        include: {
          sender: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
          ...replyInclude(),
        },
      });
      if (existingDm && existingDm.receiverId === params.userId) {
        return NextResponse.json(decryptMessage({ ...existingDm, reactions: [] }));
      }
      if (existingDm) {
        return NextResponse.json({ error: "冪等キーが別の送信で使われています" }, { status: 409 });
      }
    }
    return prismaErrorResponse(error, "dm.create");
  }

  // Tx コミット後に新規 pending 通知を送る (#19)。
  for (const fn of deferredNotify) await fn();
  // レスポンスとソケット配信は復号したものを使う (暗号文をクライアントに返さない)。
  const view = decryptMessage({ ...dm, reactions: [] });
  try {
    await pushDmMessage(view);
  } catch (deliveryError) {
    // 配信の失敗はメッセージ自体の保存を無かったことにしない。
    // ソケット未配信の分は次回の一覧取得で拾えるため、ここでは握りつぶして
    // 作成済みメッセージを 200 で返す。
    console.error("[dm.create] delivery failed, message already saved", deliveryError);
  }
  return NextResponse.json(view);
}
