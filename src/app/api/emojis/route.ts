import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

// 自分が参加している全サーバーのカスタム絵文字をまとめて返す(投稿・メッセージでの利用/表示用)
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json([], { status: 200 });

  const memberships = await prisma.serverMember.findMany({
    where: { userId: session.user.id },
    select: { serverId: true },
  });
  const serverIds = memberships.map((m) => m.serverId);
  if (serverIds.length === 0) return NextResponse.json([]);

  const emojis = await prisma.serverEmoji.findMany({
    where: { serverId: { in: serverIds } },
    include: { server: { select: { name: true } } },
    orderBy: { createdAt: "asc" },
  });
  // B1以前の任意ホスト絵文字はレスポンスから落とす (描画側でも弾くが、
  // ここで落とすことで QuickEmojiBar / RoleIcon 等の全利用箇所を覆う)。
  // 既存分はフラグが無くても URL が .gif ならアニメーション絵文字として扱う。
  return NextResponse.json(emojis.filter((e) => isAllowedPostImageUrl(e.imageUrl)).map((e) => ({
    ...e,
    animated: e.animated || /\.gif(\?|$)/i.test(e.imageUrl),
  })));
}
