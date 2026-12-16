import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { notifyNotificationsRemoved, pushGroupMemberRemoved, pushGroupMessage, pushGroupUpdated, pushNotification, pushUnreadChanged } from "@/lib/realtimeNotify";
import { encrypt } from "@/lib/dmCrypto";
import { decryptMessage } from "@/lib/dmPrivacy";
import { isRateLimited } from "@/lib/rateLimit";
import { getNotifyExcludedRecipientIds, shouldNotify } from "@/lib/notifyPrefs";
import { groupNameSchema } from "@/lib/validation";
import { isValidProfileImageUrl } from "@/lib/imagekitUrl";
import { removePinnedGroupId, removePinnedGroupIdForAll } from "@/lib/groupPins";
import { refreshGroupMemberHash } from "@/lib/groupMemberHash";
import { deleteImageKitAttachments } from "@/lib/imagekit-server";
import { hasActiveTimeout } from "@/lib/timeout";

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;

// 2026-12-11 連続スイープ 1341 #10: メンバー一覧はオーナー→管理人→参加順。
// creatorId は親 (GroupConversation) の列のため Prisma の orderBy だけでは
// 表現できず、取得後にサーバー側で並べ替える (API の返却順を正とし、
// クライアント側でのソートはしない)。
function sortGroupMembers<T extends { userId: string; isAdmin: boolean; joinedAt: Date | string }>(
  members: T[],
  creatorId: string
): T[] {
  return [...members].sort((a, b) => {
    const aOwner = a.userId === creatorId ? 0 : 1;
    const bOwner = b.userId === creatorId ? 0 : 1;
    if (aOwner !== bOwner) return aOwner - bOwner;
    if (a.isAdmin !== b.isAdmin) return a.isAdmin ? -1 : 1;
    return new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime();
  });
}

async function ensureMember(conversationId: string, userId: string) {
  const member = await prisma.groupMember.findUnique({ where: { conversationId_userId: { conversationId, userId } } });
  return !!member;
}

// 2026-12-09 日次 #5: システムメッセージ行を作る (ChannelMessage.isSystem と同型)。
// 加入・退出・キック・名前変更・オーナー譲渡を履歴に残す。通常メッセージと同じく
// 本文は暗号化して保存し、復号して配信する。expiresAt は付けない (履歴として残す)。
// 配信・未読はブロック関係のあるメンバーを除く (通常メッセージ送信時と同じ除外)。
// 失敗しても本体の操作は成功しているため、内部で握りつぶして throw しない。
async function createGroupSystemMessage(conversationId: string, actorId: string, text: string) {
  try {
    const msg = await prisma.groupMessage.create({
      data: { conversationId, senderId: actorId, content: encrypt(text), isSystem: true },
      include: { sender: { select: userSelect } },
    });
    const view = decryptMessage(msg);
    const members = await prisma.groupMember.findMany({ where: { conversationId }, select: { userId: true } });
    const recipientIds = members.map((m) => m.userId).filter((id) => id !== actorId);
    let audienceIds = recipientIds;
    if (recipientIds.length > 0) {
      const blocks = await prisma.block.findMany({
        where: {
          OR: [
            { blockerId: actorId, blockedId: { in: recipientIds } },
            { blockerId: { in: recipientIds }, blockedId: actorId },
          ],
        },
        select: { blockerId: true, blockedId: true },
      });
      const blocked = new Set<string>();
      for (const b of blocks) blocked.add(b.blockerId === actorId ? b.blockedId : b.blockerId);
      audienceIds = recipientIds.filter((id) => !blocked.has(id));
    }
    pushGroupMessage(conversationId, view, [actorId, ...audienceIds]);
    pushUnreadChanged(audienceIds, { kind: "group", conversationId });
  } catch (e) {
    console.error("[createGroupSystemMessage] failed", e);
  }
}

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-12 連続スイープ 0541 グループ #12: 兄弟 GET (グループ一覧・
  // 履歴・検索) と同じくユーザー単位 30回/分。従来は無制限だった
  // (メンバー全員 include の重い取得)。
  if (isRateLimited(`group-detail:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  }
  const group = await prisma.groupConversation.findUnique({
    where: { id: params.id },
    // 2026-12-06 1341 #3: メンバー行は user・isAdmin・joinedAt だけ返す。
    // 従来は include で GroupMember の全スカラー (notifyLevel・
    // disappearSeconds・screenshotProtection・lastReadAt) が全員分返っていた。
    include: { members: { select: { userId: true, isAdmin: true, joinedAt: true, user: { select: userSelect } } } },
  });
  if (!group) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  return NextResponse.json({ ...group, members: sortGroupMembers(group.members, group.creatorId) });
}

// onlyAdminsInvite の変更はオーナーのみ
export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-24 1341 #10: 設定変更の連打で pushGroupUpdated が全員に撒かれ、
  // 全員の画面が mutateGroup で再取得するのを防ぐ。招待 20回/分・任命／
  // キック 10回/分と同じ書き方で、ユーザー単位 10回/分まで。
  if (isRateLimited(`group-settings:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "グループ設定の変更が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  if (!(await ensureMember(params.id, session.user.id))) {
    return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  }
  // 2026-12-16 連続スイープ 2141 #13: lib/timeout.ts の設計どおり
  // タイムアウト中はサイト全体の書き込みを止める (設定変更も含む)。
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中はグループ設定を変更できません" }, { status: 403 });
  }
  let body;
  try {
    body = (await parseJsonBody(req)) as Record<string, any> | null;
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body || typeof body !== "object") return NextResponse.json({ error: "JSONが不正です" }, { status: 400 });
  // 2026-11-22 05:41 #7: グループ名・アイコンの変更は管理人／オーナー限定にする。
  // 従来はメンバーなら誰でも上書きでき、オーナーの決めた名前・アイコンを
  // 任意のメンバーが変えられた (onlyAdminsInvite だけがオーナー限定だった)。
  // 管理人かどうかは GroupMember.isAdmin、オーナーは creatorId で見る
  // (作成時にオーナーは isAdmin=true だが、譲渡で creatorId が移った後継者は
  // isAdmin ではない場合があるため両方を見る)。
  // 2026-12-13 連続スイープ 0541 #13: name / iconUrl の null (削除) も
  // 変更として扱い、権限確認の対象にする (従来は string のときだけで、
  // null は無視されて名前・アイコンを消せなかった)。
  if (typeof body.name === "string" || typeof body.iconUrl === "string" || body.name === null || body.iconUrl === null) {
    const [member, conversation] = await Promise.all([
      prisma.groupMember.findUnique({
        where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
        select: { isAdmin: true },
      }),
      prisma.groupConversation.findUnique({ where: { id: params.id }, select: { creatorId: true } }),
    ]);
    const canEditProfile = !!member?.isAdmin || conversation?.creatorId === session.user.id;
    if (!canEditProfile) {
      return NextResponse.json({ error: "グループ名・アイコンの変更は管理人のみ行えます" }, { status: 403 });
    }
  }
  const data: any = {};
  if (typeof body.name === "string") {
    // 作成時と同じ groupNameSchema を通す (制御文字チェック)。
    const nameRaw = body.name.slice(0, 50).trim();
    if (nameRaw && !groupNameSchema.safeParse(nameRaw).success) {
      return NextResponse.json({ error: "グループ名に制御文字は使用できません" }, { status: 400 });
    }
    data.name = nameRaw || null;
  } else if (body.name === null) {
    data.name = null;
  }
  // B1 (2026-11-21 01:41 #5): グループアイコンも投稿画像と同じ allowlist で弾く。
  // safeHref + https だけだと任意ホストが通り、グループアイコンが
  // トラッキングピクセルになる。
  // 2026-12-14 連続スイープ 2141 #21: アバター/バナーと同じ厳格判定
  // (isValidProfileImageUrl) にする。従来の isAllowedPostImageUrl
  // だけでは DM フォルダ配下・非画像拡張子の URL をアイコンに設定
  // でき、DM 添付が最大100人のメンバー全員に露出していた。
  if (typeof body.iconUrl === "string") {
    const iconUrl = body.iconUrl.trim().slice(0, 1000);
    if (iconUrl && !isValidProfileImageUrl(iconUrl)) {
      return NextResponse.json({ error: "グループアイコンはアップロードした画像を指定してください" }, { status: 400 });
    }
    data.iconUrl = iconUrl || null;
  } else if (body.iconUrl === null) {
    data.iconUrl = null;
  }
  if (typeof body.onlyAdminsInvite === "boolean") {
    const conversation = await prisma.groupConversation.findUnique({
      where: { id: params.id },
      select: { creatorId: true },
    });
    if (conversation?.creatorId !== session.user.id) {
      return NextResponse.json({ error: "この設定の変更はオーナーのみ行えます" }, { status: 403 });
    }
    data.onlyAdminsInvite = body.onlyAdminsInvite;
  }
  // 2026-11-23 1341 #10: 認識できるフィールドが無いと data={} のまま
  // update され、Prisma のクライアント検証で弾かれて 500 になる。兄弟
  // ルートと同じく、空なら 400 を返す。
  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "変更する項目がありません" }, { status: 400 });
  }
  // 2026-12-09 日次 #5: 名前変更を履歴に残すため、変更前の名前を
  // update の前に取る (update 後の読み直しでは旧名が取れない)。
  // 2026-12-10 連続スイープ 0541 #10: アイコン・招待制限の変更も
  // 履歴に残すため、変更前の値も一緒に取る。
  // 2026-12-12 連続スイープ 2141 #14: 権限確認 (上の読み取り) と書き込みが
  // 原子的でなく、確認後に解任・キック・オーナー譲渡されても設定変更が
  // 通っていた。権限を updateMany の where 条件に入れて単一文で判定する
  // (メンバーであること常時、名前・アイコンは管理人／オーナー、
  // onlyAdminsInvite はオーナーのみ)。旧値は同じトランザクション内で
  // 更新前に取る。
  const settingsResult = await prisma.$transaction(async (tx) => {
    const old =
      "name" in data || "iconUrl" in data || "onlyAdminsInvite" in data
        ? await tx.groupConversation.findUnique({
            where: { id: params.id },
            select: { name: true, iconUrl: true, onlyAdminsInvite: true, creatorId: true },
          })
        : null;
    // 2026-12-16 連続スイープ 2141 #12: 実際に変わる項目だけ更新する。
    // 無変更の PATCH でも update + pushGroupUpdated で全メンバーの画面が
    // 再取得していた。無変更なら権限だけ再確認して現行値を返し、
    // 配信も履歴も出さない。
    const changedData: any = {};
    if (old) {
      if ("name" in data && data.name !== old.name) changedData.name = data.name;
      if ("iconUrl" in data && data.iconUrl !== old.iconUrl) changedData.iconUrl = data.iconUrl;
      if ("onlyAdminsInvite" in data && data.onlyAdminsInvite !== old.onlyAdminsInvite) {
        changedData.onlyAdminsInvite = data.onlyAdminsInvite;
      }
    }
    if (old && Object.keys(changedData).length === 0) {
      const meNow = await tx.groupMember.findUnique({
        where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
        select: { isAdmin: true },
      });
      const permitted =
        !!meNow &&
        (!("name" in data || "iconUrl" in data) || meNow.isAdmin || old.creatorId === session.user.id) &&
        (!("onlyAdminsInvite" in data) || old.creatorId === session.user.id);
      if (!permitted) return { group: null, oldValues: old, changed: false };
      const current = await tx.groupConversation.findUnique({ where: { id: params.id } });
      return { group: current, oldValues: old, changed: false };
    }
    const res = await tx.groupConversation.updateMany({
      where: {
        id: params.id,
        AND: [
          { members: { some: { userId: session.user.id } } },
          ...("name" in data || "iconUrl" in data
            ? [{ OR: [{ creatorId: session.user.id }, { members: { some: { userId: session.user.id, isAdmin: true } } }] }]
            : []),
          ...("onlyAdminsInvite" in data ? [{ creatorId: session.user.id }] : []),
        ],
      },
      data: changedData,
    });
    if (res.count === 0) return { group: null, oldValues: old, changed: false };
    const updated = await tx.groupConversation.findUnique({ where: { id: params.id } });
    return { group: updated, oldValues: old, changed: true };
  });
  if (!settingsResult.group) {
    // 0件 = 確認と書き込みの間に権限を失った (解任・キック・譲渡)。
    // 理由に合う文言で 403 を返す。
    const [memberNow, conversationNow] = await Promise.all([
      prisma.groupMember.findUnique({
        where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
        select: { isAdmin: true },
      }),
      prisma.groupConversation.findUnique({ where: { id: params.id }, select: { creatorId: true } }),
    ]);
    if (!memberNow) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
    if ("onlyAdminsInvite" in data && conversationNow?.creatorId !== session.user.id) {
      return NextResponse.json({ error: "この設定の変更はオーナーのみ行えます" }, { status: 403 });
    }
    return NextResponse.json({ error: "グループ名・アイコンの変更は管理人のみ行えます" }, { status: 403 });
  }
  const oldValues = settingsResult.oldValues;
  const oldName = "name" in data ? oldValues?.name ?? null : undefined;
  const group = settingsResult.group;
  // 2026-12-09 日次 #5: 名前変更を履歴に残す (実際に変わったときのみ)。
  if (oldName !== undefined && oldName !== group.name) {
    const actor = await prisma.user.findUnique({ where: { id: session.user.id }, select: { displayName: true } });
    const actorName = actor?.displayName || "誰か";
    await createGroupSystemMessage(
      params.id,
      session.user.id,
      oldName && group.name
        ? `${actorName}さんがグループ名を「${oldName}」から「${group.name}」に変更しました`
        : group.name
          ? `${actorName}さんがグループ名を「${group.name}」に設定しました`
          : `${actorName}さんがグループ名を削除しました`
    );
  }
  // 2026-12-10 連続スイープ 0541 #10: アイコン変更・招待制限の変更も
  // 名前変更と同じく履歴に残す (実際に変わったときのみ)。無いと後から
  // 入った人やオフラインの人が変更に気づけない。
  const actorForProfileChange = "iconUrl" in data || "onlyAdminsInvite" in data
    ? (await prisma.user.findUnique({ where: { id: session.user.id }, select: { displayName: true } }))?.displayName || "誰か"
    : null;
  if (actorForProfileChange && "iconUrl" in data && (oldValues?.iconUrl ?? null) !== group.iconUrl) {
    await createGroupSystemMessage(
      params.id,
      session.user.id,
      group.iconUrl
        ? `${actorForProfileChange}さんがグループアイコンを変更しました`
        : `${actorForProfileChange}さんがグループアイコンを削除しました`
    );
  }
  if (actorForProfileChange && "onlyAdminsInvite" in data && oldValues?.onlyAdminsInvite !== group.onlyAdminsInvite) {
    await createGroupSystemMessage(
      params.id,
      session.user.id,
      group.onlyAdminsInvite
        ? `${actorForProfileChange}さんがメンバーの招待を管理人のみに制限しました`
        : `${actorForProfileChange}さんがメンバーの招待の制限を解除しました`
    );
  }
  // 2026-11-19 13:41 #12: 名前・アイコン・onlyAdminsInvite の変更を
  // 他のメンバーが見ている画面へ即時反映する (group:updated → mutateGroup())。
  // #12: 無変更の PATCH では配信しない。
  if (settingsResult.changed) pushGroupUpdated(params.id);
  return NextResponse.json(group);
}

// グループを退出する
export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-10 連続スイープ 1741 #7: 退出 DELETE に 10回/分のレート制限を付ける
  // (PATCH の group-settings と同じ 10回/分。退出トランザクション自体は変更なし)。
  if (isRateLimited(`group-leave:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const conversation = await prisma.groupConversation.findUnique({
    where: { id: params.id },
    select: { id: true, creatorId: true, name: true },
  });
  if (!conversation) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  // 2026-11-19 13:41 #11: 退出＋譲渡を $transaction で包む。
  // 別クエリだった頃は、選ばれた後継者が findFirst と update の間に
  // 退出すると creatorId が退出済みユーザーを指したままになり、
  // グループがオーナー不在 (管理不能) になった。並走するグループ削除で
  // update が P2025 → 500 になる問題も、updateMany / deleteMany
  // (件数で結果を見るため行が無くても throw しない) で回避する。
  const result = await prisma.$transaction(async (tx) => {
    // 2026-12-12 連続スイープ 2141 #3: 譲渡・キックと同じ advisory lock で
    // 直列化し、creatorId はトランザクション内で読み直す。従来は
    // トランザクション前の読み取りで自動譲渡要否を判定していたため、
    // その間に自分へ譲渡されると自動譲渡が走らず creatorId が退出済みの
    // 自分を指したままになり、逆に自分から譲渡済みだと新オーナーを
    // 上書きして自動譲渡していた。
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"group-creator:" + params.id}))`;
    const deleted = await tx.groupMember.deleteMany({ where: { conversationId: params.id, userId: session.user.id } });
    // 非メンバー(既に退出済み含む)の退出は 403。count を見ずに ok:true を返すと
    // 誤操作が成功に見え、pushGroupMemberRemoved まで発火してしまう。
    if (deleted.count === 0) return { notMember: true, attachmentUrls: [] as string[] };
    const remaining = await tx.groupMember.count({ where: { conversationId: params.id } });
    if (remaining === 0) {
      // 2026-12-15 連続スイープ 0541 #8: グループ削除 (cascade で
      // メッセージ行も消える) の前に添付・アイコンの URL を収集し、
      // 削除後に参照確認付きで ImageKit からも消す。従来はピン・
      // 通知の掃除だけで、添付・アイコンが CDN に残り続けた。
      const [convRow, attachmentRows] = await Promise.all([
        tx.groupConversation.findUnique({ where: { id: params.id }, select: { iconUrl: true } }),
        tx.groupMessage.findMany({
          where: {
            conversationId: params.id,
            OR: [{ imageUrl: { not: null } }, { images: { isEmpty: false } }],
          },
          select: { imageUrl: true, images: true },
        }),
      ]);
      const attachmentUrls = [
        convRow?.iconUrl,
        ...attachmentRows.flatMap((m) => [m.imageUrl, ...(m.images || [])]),
      ].filter((u): u is string => typeof u === "string" && u.length > 0);
      await tx.groupConversation.deleteMany({ where: { id: params.id } });
      return {
        notMember: false,
        deletedGroup: true,
        successorId: null as string | null,
        attachmentUrls: [...new Set(attachmentUrls)],
      };
    }
    let successorId: string | null = null;
    const current = await tx.groupConversation.findUnique({
      where: { id: params.id },
      select: { creatorId: true },
    });
    if (current?.creatorId === session.user.id) {
      // オーナー退出時: 管理人を優先し、次に最古参の残りメンバーへ creatorId を自動譲渡する。
      // 譲渡しないと管理人の任命・招待制限の変更が誰にもできなくなりグループが管理不能になる。
      // 後継者がまだメンバーであることを update の条件に含め、並走する退出で
      // 譲渡が空振りしたら次の後継者を選び直す (最大で残り人数分まで試す)。
      for (let attempt = 0; attempt < remaining; attempt++) {
        const successor = await tx.groupMember.findFirst({
          // 2026-12-16 日次 #6: 自動後継者に Bot を選ばない。
          where: { conversationId: params.id, user: { isBot: false } },
          orderBy: [{ isAdmin: "desc" }, { joinedAt: "asc" }],
          select: { userId: true },
        });
        if (!successor) break;
        const transferred = await tx.groupConversation.updateMany({
          where: { id: params.id, creatorId: session.user.id, members: { some: { userId: successor.userId } } },
          data: { creatorId: successor.userId },
        });
        if (transferred.count > 0) {
          successorId = successor.userId;
          break;
        }
        // 空振り = 後継者がこのトランザクションの直前に退出した。
        // 次のループで findFirst が最新の残りメンバーを拾い直す。
      }
    }
    // 2026-12-10 連続スイープ 0541 #2: 退出と同じトランザクション内で
    // memberHash を現メンバー集合から再計算する。更新しないと、退出で
    // 減った集合のハッシュが作成時のまま残り、後から元の集合での新規
    // 作成が P2002 → 409 で弾かれる。
    await refreshGroupMemberHash(tx, params.id);
    return { notMember: false, deletedGroup: false, successorId, attachmentUrls: [] as string[] };
  });
  if (result.notMember) {
    return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  }
  // 2026-12-16 連続スイープ 0541 #2: 追い出しを掃除より先に実行する。
  // 掃除 (ピン・通知・履歴) が失敗しても退出者が部屋・通話に残らない。
  void pushGroupMemberRemoved(params.id, session.user.id, "left")
    .then(() => (global as any)._notifyGroupCallEndedIfEmpty?.(params.id))
    .catch(() => {});
  try {
  // 2026-11-24 0541 #5: 退出した本人の pinnedGroupIds から当該 ID を除去する。
  // グループ自体が削除された (最後の1人の退出) 場合は全員のピンから除去する。
  // 残すと死んだ ID がピン上限 20 件のカウントに含まれ続ける。
  if (result.deletedGroup) {
    await removePinnedGroupIdForAll(params.id);
    // #8: DB 削除後に添付・アイコンを消す。deleteImageKitAttachments は
    // 全モデル横断の参照確認付き (転送先・アバター等で使用中なら残す)
    // で throw しない。
    // 2026-12-16 連続スイープ 2141 #16: 添付が数千件あると退出 DELETE が
    // 分単位ブロックしていたため、応答を待たずバックグラウンドで全件
    // 処理する (件数上限は付けない＝取りこぼさない。helper 内で並行度を
    // 制限しつつ全 URL を処理し、結果をログに残す。プロセス再起動で
    // 中断した分は CDN 上の孤児として残るが、従来もタイムアウトで
    // 同じだった)。
    const urls = result.attachmentUrls;
    if (urls.length > 0) {
      void deleteImageKitAttachments(urls)
        .then((r) => console.log("[group delete] attachment cleanup done", { groupId: params.id, total: urls.length, ...r }))
        .catch((e) => console.error("[group delete] attachment cleanup failed", e));
    }
  } else {
    await removePinnedGroupId(session.user.id, params.id);
  }
  // 2026-11-22 0741 #9: 退出した本人の、このグループへの招待／任命／解任
  // 行はもう開けないため消す。グループ自体が削除された場合は全員分の
  // 同種の行を消す（削除済みグループへのデッドリンク防止）。
  const removedGroupNotifWhere = {
    // 2026-12-16 連続スイープ 2141 #9: group_message (メンション) も消す。
    type: { in: ["group_invite", "group_admin_promoted", "group_admin_demoted", "group_owner_transferred", "group_call_started", "group_call_ended", "group_message"] },
    entityId: params.id,
    ...(result.deletedGroup ? {} : { recipientId: session.user.id }),
  };
  const removedGroupNotifRows = await prisma.notification
    .findMany({ where: removedGroupNotifWhere, select: { recipientId: true } })
    .catch(() => [] as { recipientId: string }[]);
  const removedGroupNotifs = await prisma.notification.deleteMany({ where: removedGroupNotifWhere });
  // 2026-12-13 連続スイープ 1541 #16: ベルキャッシュ・他端末も更新する。
  if (removedGroupNotifs.count > 0) {
    notifyNotificationsRemoved(removedGroupNotifRows.map((r) => r.recipientId));
  }
  // 2026-11-23 2141 #11: オーナー自動譲渡のとき新オーナーへ通知を送る。
  // 従来は group:updated の無言の更新だけで、後継者は自分がオーナーに
  // なったことに気付かなかった。任命／解任と同じ方式 (DB行＋プッシュ、
  // ミュート・グループ通知OFFの相手には送らない)。
  if (result.successorId) {
    const successorId = result.successorId;
    const excluded = await getNotifyExcludedRecipientIds(session.user.id, [successorId]);
    // 2026-12-13 連続スイープ 1541 #13: グループ内ミュート (notifyLevel "none") を見る。
    const successorMember = await prisma.groupMember.findUnique({
      where: { conversationId_userId: { conversationId: params.id, userId: successorId } },
      select: { notifyLevel: true },
    });
    if (successorMember?.notifyLevel !== "none" && !excluded.has(successorId) && (await shouldNotify(successorId, "group_owner_transferred"))) {
      // 2026-12-16 連続スイープ 0741 #11: 作成を await し、成功したときだけ
      // バナー/Push を送る (作成失敗時の push だけ・幽霊行を防ぐ)。
      let successorNotifCreated = false;
      try {
        await prisma.notification.create({
          data: {
            type: "group_owner_transferred",
            recipientId: successorId,
            actorId: session.user.id,
            entityId: params.id,
            contextLabel: conversation.name || "グループ",
            preview: "グループのオーナーになりました",
          },
        });
        successorNotifCreated = true;
      } catch {
        // 通知行が作れなければ push も送らない (譲渡自体は成立している)。
      }
      if (successorNotifCreated) pushNotification({
        recipientId: successorId,
        type: "group_owner_transferred",
        actorId: session.user.id,
        entityId: params.id,
        contextLabel: conversation.name || "グループ",
        preview: "グループのオーナーになりました",
      }).catch(() => {});
    }
  }
  // 退出した本人のソケットを group 部屋から外し、退出を通知する (キックと同じ経路)。
  // (内部で失敗しても退出自体は成功しているため、レスポンスは待たない)
  // 2026-12-09 日次 #5: 退出・オーナー自動譲渡を履歴に残す (グループが
  // 残る場合のみ。最後の1人の退出でグループ自体が消えた場合は不要)。
  if (!result.deletedGroup) {
    const [leaveActor, successorUser] = await Promise.all([
      prisma.user.findUnique({ where: { id: session.user.id }, select: { displayName: true } }),
      result.successorId
        ? prisma.user.findUnique({ where: { id: result.successorId }, select: { displayName: true } })
        : Promise.resolve(null),
    ]);
    const actorName = leaveActor?.displayName || "誰か";
    await createGroupSystemMessage(params.id, session.user.id, `${actorName}さんがグループを退出しました`);
    if (result.successorId) {
      await createGroupSystemMessage(
        params.id,
        session.user.id,
        `${actorName}さんがグループのオーナーを${successorUser?.displayName || "誰か"}さんに譲渡しました`
      );
    }
  }
  } catch (e) {
    // #2: 掃除は best-effort。退出自体は確定済みのため成功を返す。
    console.error("[group leave cleanup] failed", e);
  }
  return NextResponse.json({ ok: true });
}
