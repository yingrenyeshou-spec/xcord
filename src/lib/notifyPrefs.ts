import { prisma } from "./prisma";

const PREF_FIELD: Record<string, "notifyLikes" | "notifyReposts" | "notifyReplies" | "notifyMentions" | "notifyFollows" | "notifyGameHosted" | "notifyAnnouncement" | "notifyPosts" | "notifyFollowRequests" | "notifyQuotes" | "notifyGroups"> = {
  like: "notifyLikes",
  reaction: "notifyLikes",
  repost: "notifyReposts",
  comment: "notifyReplies",
  mention: "notifyMentions",
  follow: "notifyFollows",
  // 2026-12-07 blitz C1 (2341 #6): フレンド申請の承認通知はフォロー通知と
  // 同じトグルで黙らせられる (専用トグル用の新カラムは作らない)。
  friend_accepted: "notifyFollows",
  // 2026-11-20 日次スイープ #9: ゲーム開催通知の ON/OFF。
  game_hosted: "notifyGameHosted",
  // 2026-11-21 B2 日次スイープ #1: 管理者からの全体通知 (announcement) のオプトアウト。
  announcement: "notifyAnnouncement",
  // 2026-11-22 0741 #14: 投稿通知（購読中のユーザーの新規投稿）の全体 OFF。
  post: "notifyPosts",
  // 2026-11-22 0741 #21: フォロー申請だけを黙らせる専用トグル。
  follow_request: "notifyFollowRequests",
  // 2026-11-22 0741 #15: 引用だけを黙らせる専用トグル。
  quote: "notifyQuotes",
  // 2026-11-22 0741 #4/#7: グループの招待・管理人任命／解任の通知。
  group_invite: "notifyGroups",
  group_admin_promoted: "notifyGroups",
  group_admin_demoted: "notifyGroups",
  // 2026-11-23 2141 #11: オーナー自動譲渡の通知も同じグループ通知の括り。
  group_owner_transferred: "notifyGroups",
  // 2026-12-08 連続スイープ 0741 #3: グループ通話の開始通知も同じ
  // グループ通知の括り。従来は項目がなく、グループ通知をOFFにしても
  // 通話開始だけ出続けた。
  group_call_started: "notifyGroups",
 // 2026-12-10 連続スイープ 1541 #4: 終了通知も開始と同じグループ通知の括り。
 group_call_ended: "notifyGroups",
  // 2026-12-09 連続スイープ 0741 #4: 通報解決の通知も全体通知
  // (notifyAnnouncement) の括り。従来は項目がなく、全体通知をOFFに
  // しても通報解決だけ出続けた。新カラムは作らない (既存カラム再利用)。
  report_resolved: "notifyAnnouncement",
  // 2026-12-10 日次 #5・#7・#8: 認証審査の結果・通報による削除の作者通知・
  // パスワードリセットの通知も同じ括り (report_resolved と同じ流儀で
  // 新カラムは作らない)。
  verification_reviewed: "notifyAnnouncement",
  report_removed: "notifyAnnouncement",
  // 2026-12-16 連続スイープ 0741 #8: password_reset はセッション
  // 全失効を伴うセキュリティ通知のため PREF_FIELD に入れず常時通知する
  // (全体通知 OFF で消えていた)。
  // 2026-12-14 連続スイープ 2341 #10: BeReal (bdr_post) 投稿通知も
  // 投稿通知 (notifyPosts) の括り。従来は項目が無く、投稿通知を OFF に
  // しても bdr_post だけ出続けた (新カラムは作らない)。
  bdr_post: "notifyPosts",
};

// 通知タイプごとのON/OFF設定を見て、送るべきかどうかを判定する。
// dm / channel_message はそもそも通知一覧に残さない方針のため対象外(常に許可)。
export async function shouldNotify(recipientId: string, type: string): Promise<boolean> {
  const field = PREF_FIELD[type];
  if (!field) return true;
  const user = await prisma.user.findUnique({ where: { id: recipientId }, select: { [field]: true } as any });
  return (user as any)?.[field] !== false;
}

// 複数の受信者から、設定でOFFにしていない人だけを絞り込む
export async function filterNotifiable(recipientIds: string[], type: string): Promise<string[]> {
  const field = PREF_FIELD[type];
  if (!field || recipientIds.length === 0) return recipientIds;
  const users = await prisma.user.findMany({
    where: { id: { in: recipientIds }, [field]: false } as any,
    select: { id: true },
  });
  const off = new Set(users.map((u) => u.id));
  return recipientIds.filter((id) => !off.has(id));
}

// 2026-11-22 2341 #7: 投稿メンションの isNotifyExcluded と同じ判定
// (双方向ブロック＋受信者による送信者のミュート) を、送信者と候補者
// の間で一括で調べ、除外対象の受信者 ID 集合を返す。チャンネル
// メンション (通常送信・転送) で使う。
export async function getNotifyExcludedRecipientIds(
  senderId: string,
  candidateIds: string[]
): Promise<Set<string>> {
  if (candidateIds.length === 0) return new Set();
  const [blocks, mutes] = await Promise.all([
    prisma.block.findMany({
      where: {
        OR: [
          { blockerId: senderId, blockedId: { in: candidateIds } },
          { blockerId: { in: candidateIds }, blockedId: senderId },
        ],
      },
      select: { blockerId: true, blockedId: true },
    }),
    prisma.mute.findMany({
      where: { muterId: { in: candidateIds }, mutedId: senderId },
      select: { muterId: true },
    }),
  ]);
  const excluded = new Set<string>();
  for (const b of blocks) {
    excluded.add(b.blockerId === senderId ? b.blockedId : b.blockerId);
  }
  for (const m of mutes) excluded.add(m.muterId);
  return excluded;
}
