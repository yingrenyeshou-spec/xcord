import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import LoginForm from "@/components/LoginForm";

// ホーム画面に追加したショートカットが /login を直接指していても、
// 有効なセッションがあればログイン画面を出さずに /home へ通す。
// ただし ?add=1 (アカウント追加モード) のときは、ログイン済みでも
// フォームを表示する (今のアカウントは保存済みのまま残る)。
export default async function LoginPage({
  searchParams,
}: {
  searchParams?: Promise<{ add?: string; username?: string }>;
}) {
  const params = await searchParams;
  const isAddMode = params?.add === "1";
  const session = await getServerSession(authOptions);
  if (session?.user && !isAddMode) redirect("/home");
  return <LoginForm isAddMode={isAddMode} />;
}
