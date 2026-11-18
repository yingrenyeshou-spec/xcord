import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import SidebarNav from "@/components/SidebarNav";
import ServerRail from "@/components/ServerRail";
import MobileServerStrip from "@/components/MobileServerStrip";
import RealtimeConnector from "@/components/RealtimeConnector";
import GlobalCallManager from "@/components/GlobalCallManager";
import TopBannerCenter from "@/components/TopBannerCenter";
import UiModeApplier from "@/components/UiModeApplier";
import DiscordToast from "@/components/DiscordToast";
import DbDownBanner from "@/components/DbDownBanner";
import VoiceStatusBar from "@/components/VoiceStatusBar";
import QuickSwitcher from "@/components/QuickSwitcher";
import IllitBgmPlayer from "@/components/IllitBgmPlayer";
import ShortcutsHelp from "@/components/ShortcutsHelp";
import ComposePostModal from "@/components/ComposePostModal";
import { VoiceCallProvider } from "@/contexts/VoiceCallContext";

export default async function MainLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect("/login");

  // DBが落ちていてもログイン状態は維持する。セッションはJWT（Cookie）のため
  // DB不要だが、ここの findUnique が投げると全ページが500になる。
  // DBダウン時はデフォルト表示でシェルを出し、DbDownBanner が復旧待ちを伝える。
  let me: { uiMode?: string | null; theme?: string | null; accentColor?: string | null; hideOnlineStatus?: boolean | null; status?: string | null } | null = null;
  try {
    me = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { uiMode: true, theme: true, accentColor: true, hideOnlineStatus: true, status: true },
    });
  } catch {
    me = null;
  }
  const uiMode = me?.uiMode || "discord";

  return (
    <VoiceCallProvider>
      <div className="app-shell flex h-dvh bg-primary" data-ui-mode={uiMode}>
        <UiModeApplier uiMode={uiMode} theme={me?.theme} accentColor={me?.accentColor} />
        <ServerRail uiMode={uiMode} />
        <SidebarNav uiMode={uiMode} />
        {/* RealtimeConnector を children より前に置く: Reactはエフェクトを子から順に実行するため、
            ここで先にマウントしておくことで自分の join:user (オンライン登録) が、
            メンバー一覧などの presence:subscribe より先に処理される */}
        <RealtimeConnector userId={session.user.id} uiMode={uiMode} hiddenOnlineStatus={!!me?.hideOnlineStatus} initialStatus={me?.status || "online"} />
        <main className="flex-1 overflow-hidden flex flex-col min-w-0 pb-[env(safe-area-inset-bottom,0px)] md:pb-0 app-main">
          <DbDownBanner />
          <MobileServerStrip uiMode={uiMode} />
          {children}
        </main>
        <GlobalCallManager />
        {/* ILLIT BGM のグローバルプレイヤー (設定がオンのときだけ鳴る。描画なし) */}
        <IllitBgmPlayer />
        {/* 画面上部バナー（通話・DM・通知）。通常画面用。フルスクリーン中は描画を止め、ゲーム内ホストが出す */}
        <TopBannerCenter placement="app" />
        <DiscordToast />
        <VoiceStatusBar />
        <QuickSwitcher />
        <ShortcutsHelp />
        <ComposePostModal />
      </div>
    </VoiceCallProvider>
  );
}