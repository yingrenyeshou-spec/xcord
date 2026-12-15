"use client";

import dynamic from "next/dynamic";
import { use } from "react";

// OBSカスタムブラウザドック専用ページ。(main) の外に置き、
// サイトのナビ・サイドバーを出さない。認可はURL内の
// 署名付き・期限付き・読み取り専用トークンをAPI側で検証する。
const LiveObsDockClient = dynamic(
  () => import("@/components/live/LiveObsDockClient"),
  { ssr: false }
);

export default function LiveDockPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return <LiveObsDockClient streamId={id} />;
}
