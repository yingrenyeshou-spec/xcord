import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import LoginForm from "@/components/LoginForm";

// ホーム画面に追加したショートカットが /login を直接指していても、
// 有効なセッションがあればログイン画面を出さずに /home へ通す。
export default async function LoginPage() {
  const session = await getServerSession(authOptions);
  if (session?.user) redirect("/home");
  return <LoginForm />;
}
