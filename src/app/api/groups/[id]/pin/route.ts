import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// グループピンの上限 (2026-11-17 13:41 #5)。無制限に増やすと一覧上部の
// ピン留め表示が肥大化するため、DM一覧の並び替えの意味も薄れる。
const MAX_PINNED_GROUPS = 20;

// DM欄でこのグループDMをピン留め/解除する
export async function POST(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-29 連続スイープ 2141 #21: ピン留め／解除の連打で user 行の
  // 書き込みを繰り返せないよう、ユーザー単位 10回/分まで
  // （DMピン #20・グループ既読 #4 と同じ 10回/分）。
  if (isRateLimited(`group-pin:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "ピン留めの変更が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  // 2026-12-13 連続スイープ 0541 #29: pinnedGroupIds は配列の
  // read-modify-write のため、別グループのピン切替と並走すると後勝ちで
  // 片方の変更が消えていた (lost update)。ユーザー単位の advisory lock
  // で直列化し、読み直しから書き戻しまでを 1 トランザクションで行う。
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"group-pin:" + session.user.id}))`;
    const membership = await tx.groupMember.findFirst({
      where: { conversationId: params.id, userId: session.user.id },
    });
    if (!membership) return { status: 403 as const, error: "このグループの参加者ではありません" };

    const me = await tx.user.findUnique({ where: { id: session.user.id }, select: { pinnedGroupIds: true } });
    if (!me) return { status: 404 as const, error: "ユーザーが見つかりません" };

    const isPinned = me.pinnedGroupIds.includes(params.id);
    // 2026-11-24 0541 #5: 上限判定は「実在し、自分が今もメンバーのグループ」
    // だけを数える。退出・キック・グループ削除で掃除されずに残った死んだ ID
    // (当該 ID は退出／キック時にも除去する) が上限に含まれ、実際はピンが
    // 少なくても新規ピン留めが 400 になるのを防ぐ。ついでに死んだ ID は
    // この書き戻しで一緒に落とす。
    const livePins = await tx.groupMember.findMany({
      where: { userId: session.user.id, conversationId: { in: me.pinnedGroupIds } },
      select: { conversationId: true },
    });
    const livePinnedIds = livePins.map((m) => m.conversationId);
    // 解除はいつでもできる。上限を超える追加だけ 400 にする。
    if (!isPinned && livePinnedIds.length >= MAX_PINNED_GROUPS) {
      return { status: 400 as const, error: `ピン留めは${MAX_PINNED_GROUPS}件までです` };
    }
    const pinnedGroupIds = isPinned
      ? livePinnedIds.filter((id) => id !== params.id)
      : [...livePinnedIds, params.id];

    const updated = await tx.user.updateMany({ where: { id: session.user.id }, data: { pinnedGroupIds } });
    if (updated.count === 0) return { status: 404 as const, error: "ユーザーが見つかりません" };
    return { status: 200 as const, pinned: !isPinned };
  });
  if (result.status !== 200) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ pinned: result.pinned });
}
