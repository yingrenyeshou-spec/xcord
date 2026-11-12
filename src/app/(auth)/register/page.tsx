import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import RegisterForm from "@/components/RegisterForm";

// ?add=1 (アカウント追加モード) のときは、ログイン済みでも登録フォームを
// 表示する (今のアカウントは保存済みのまま残る)。
export default async function RegisterPage({
  searchParams,
}: {
  searchParams?: Promise<{ add?: string }>;
}) {
  const params = await searchParams;
  const isAddMode = params?.add === "1";
  const session = await getServerSession(authOptions);
  if (session?.user && !isAddMode) redirect("/home");
  return <RegisterForm isAddMode={isAddMode} />;
}
