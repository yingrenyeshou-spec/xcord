// discord.gg 風の短縮招待リンク用ルート (例: https://<ドメイン>/abc123)。
// (main) の外に置く: (main)/layout.tsx は未ログインを /login へリダイレクトするため、
// 中に置いたままでは Cookie を持たない OGP クローラ (X / Discord / LINE) が
// プレビューを取得できない。ここは認証シェルを通さず、generateMetadata が
// 招待内容から動的な OGP を返す。参加処理は InviteLanding 内の
// POST /api/invites/[code] (認証必須) のままで、フローは変えていない。
// login / settings / servers など既存のトップレベルルートは Next.js の
// ルーティングで常にこの動的ルートより優先されるため衝突しない
// (予約語一覧は src/lib/reserved-paths.ts)。
import type { Metadata } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import InviteLanding from "@/components/InviteLanding";
import { resolveInvitePreview } from "@/lib/invitePreview";
import { buildInviteMetadata } from "@/lib/inviteMetadata";

export async function generateMetadata({ params }: { params: Promise<{ code: string }> }): Promise<Metadata> {
  const { code } = await params;
  return buildInviteMetadata(await resolveInvitePreview(code));
}

export default async function ShortInvitePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const session = await getServerSession(authOptions);
  const preview = await resolveInvitePreview(code);
  return (
    <InviteLanding
      code={code}
      initialPreview={preview.status === "unknown" ? null : preview}
      isLoggedIn={!!session?.user}
    />
  );
}
