import type { Metadata } from "next";
import TournamentDetail from "@/components/tournaments/TournamentDetail";
import TopBannerCenter from "@/components/TopBannerCenter";

// (main) の外に置く理由は src/app/invite/[code]/page.tsx と同じ:
// (main)/layout.tsx の未ログイン→/login リダイレクトを避け、ゲスト
// (未ログイン) でも詳細・候補一覧・推薦フォームを開けるようにするため。
// URL は /tournaments/[id] のまま変わらない。
// TopBannerCenter は (main) レイアウトの外では描かれないため、ここで
// 直接置く (推薦後のトースト表示用。セッション不要のクライアント部品)。
export default function TournamentDetailPage() {
  return (
    <>
      <TopBannerCenter placement="app" />
      <TournamentDetail />
    </>
  );
}

// 共有リンクのカード表示用。A班の API ができていればタイトルを取る。
// 取れなければ汎用の文言にする。
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const title = "トーナメント";
  const description = "ノリチガ決定トーナメント";
  const base = process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL || "";
  try {
    if (base) {
      const res = await fetch(`${base.replace(/\/$/, "")}/api/tournaments/${id}`, { next: { revalidate: 60 } });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        const t = data?.tournament ?? data;
        if (t?.title) {
          return {
            title: `${t.title} | トーナメント`,
            description: typeof t.description === "string" && t.description ? t.description : description,
            openGraph: {
              title: t.title,
              description: typeof t.description === "string" && t.description ? t.description : description,
              url: `/tournaments/${id}`,
            },
          };
        }
      }
    }
  } catch {
    // API 未実装・取得失敗時は汎用メタデータにフォールバックする。
  }
  return {
    title: `${title} | xcord`,
    description,
    openGraph: { title, description, url: `/tournaments/${id}` },
  };
}
