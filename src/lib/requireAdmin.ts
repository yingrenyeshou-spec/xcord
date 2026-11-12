// C5: 管理者権限の再確認。JWT の isAdmin クレームはログイン時にコピーされた
// 古い値のまま最大 30 日有効なため、管理者ルートでは信じない。
// 毎回 DB の User.isAdmin を読み直す (降格したら即座に権限を失う)。
import { getServerSession } from "next-auth";
import { authOptions } from "./auth";
import { prisma } from "./prisma";

export async function requireAdminSession() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return null;
  const user = await prisma.user
    .findUnique({ where: { id: session.user.id }, select: { isAdmin: true } })
    .catch(() => null);
  if (!user?.isAdmin) return null;
  return session;
}
