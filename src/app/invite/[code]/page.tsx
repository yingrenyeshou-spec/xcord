// /invite/[code] 用ルート。短縮リンク /[code] と同じ着地ページ。
// (main) の外に置く理由は src/app/[code]/page.tsx と同じ:
// (main)/layout.tsx の未ログイン→/login リダイレクトを避け、Cookie を持たない
// OGP クローラ (X / Discord / LINE) にも generateMetadata の動的 OGP を返すため。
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

export default async function InvitePage({ params }: { params: Promise<{ code: string }> }) {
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
