"use client";

import { useParams } from "next/navigation";
import InviteLanding from "@/components/InviteLanding";

// discord.gg 風の短縮招待リンク用ルート。
// 例: https://<自分のドメイン>/abc123 だけで /invite/abc123 と同じ招待ページを表示する。
// login / settings / servers など既存のトップレベルルートは Next.js のルーティングで
// 常にこの動的ルートより優先されるため衝突しない
// (予約語一覧は src/lib/reserved-paths.ts、バニティコード設定時のバリデーションにも使用)。
export default function ShortInvitePage() {
  const params = useParams();
  const code = params?.code as string;
  return <InviteLanding code={code} />;
}
