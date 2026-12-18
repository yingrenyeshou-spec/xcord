import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

// /profile（ユーザー名なし）に来たら、ログイン中のユーザーの現在の username を
// DB から引いて /profile/<username> へ転送する。
// サイドバーの「プロフィール」リンクをここに統一することで、セッションの name が
// 古い（ユーザー名変更直後など）・未取得のときに /profile/undefined や
// /profile/ へ飛んで「見つかりません」になるのを防ぐ。
export default async function MyProfileRedirectPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect("/login");

  let username: string | null = null;
  try {
    const me = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { username: true },
    });
    username = me?.username || null;
  } catch {
    // DB 到達不能でもログイン状態は維持し、ホームへ逃がす
    username = null;
  }
  if (!username) redirect("/home");
  redirect(`/profile/${encodeURIComponent(username)}`);
}
