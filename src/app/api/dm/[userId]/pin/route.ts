import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// DM欄でこの相手とのDMをピン留め/解除する
export async function POST(_: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-29 連続スイープ 2141 #20: ピン留め／解除の連打で user 行の
  // 書き込みを繰り返せないよう、ユーザー単位 10回/分まで。
  // DMリアクションは 40回/30秒だが、ピン切替は頻度が低い操作のため
  // 他の DM 設定系（通知・プライバシー）と同じ 10回/分にした。
  if (isRateLimited(`dm-pin:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "ピン留めの変更が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const me = await prisma.user.findUnique({ where: { id: session.user.id }, select: { pinnedDmIds: true } });
  if (!me) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });

  const isPinned = me.pinnedDmIds.includes(params.userId);
  const pinnedDmIds = isPinned
    ? me.pinnedDmIds.filter((id) => id !== params.userId)
    : [...me.pinnedDmIds, params.userId];

  await prisma.user.update({ where: { id: session.user.id }, data: { pinnedDmIds } });

  return NextResponse.json({ pinned: !isPinned });
}
