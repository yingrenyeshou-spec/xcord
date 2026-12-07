import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import SidebarNav from "@/components/SidebarNav";
import ServerRail from "@/components/ServerRail";
import MobileServerStrip from "@/components/MobileServerStrip";
import RealtimeConnector from "@/components/RealtimeConnector";
import TabTitleNotifier from "@/components/TabTitleNotifier";
import RankWatchdog from "@/components/RankWatchdog";
import GlobalCallManager from "@/components/GlobalCallManager";
import GameVideoCall from "@/components/GameVideoCall";
import GameWaitFloat from "@/components/GameWaitFloat";
import TopBannerCenter from "@/components/TopBannerCenter";
import UiModeApplier from "@/components/UiModeApplier";
import DbDownBanner from "@/components/DbDownBanner";
import VoiceStatusBar from "@/components/VoiceStatusBar";
import VoiceResidentAudio from "@/components/VoiceResidentAudio";
import QuickSwitcher from "@/components/QuickSwitcher";
import ShortcutsHelp from "@/components/ShortcutsHelp";
import GlobalShortcuts from "@/components/GlobalShortcuts";
import ComposePostModal from "@/components/ComposePostModal";
import { VoiceCallProvider } from "@/contexts/VoiceCallContext";

export default async function MainLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect("/login");

  // DBが落ちていてもログイン状態は維持する。セッションはJWT（Cookie）のため
  // DB不要だが、ここの findUnique が投げると全ページが500になる。
  // DBダウン時はデフォルト表示でシェルを出し、DbDownBanner が復旧待ちを伝える。
  let me: { uiMode?: string | null; theme?: string | null; accentColor?: string | null; hideOnlineStatus?: boolean | null; status?: string | null; notifyBanner?: boolean | null } | null = null;
  try {
    me = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { uiMode: true, theme: true, accentColor: true, hideOnlineStatus: true, status: true, notifyBanner: true },
    });
  } catch {
    me = null;
  }
  // 既定はハイブリッド。DB値が無い・古い行でも hybrid になる。
  const uiMode = me?.uiMode || "hybrid";

  return (
    <VoiceCallProvider>
      <div className="app-shell flex h-dvh bg-primary" data-ui-mode={uiMode}>
        <UiModeApplier uiMode={uiMode} theme={me?.theme} accentColor={me?.accentColor} />
        <ServerRail uiMode={uiMode} />
        <SidebarNav uiMode={uiMode} />
        {/* RealtimeConnector を children より前に置く: Reactはエフェクトを子から順に実行するため、
            ここで先にマウントしておくことで自分の join:user (オンライン登録) が、
            メンバー一覧などの presence:subscribe より先に処理される */}
        <RealtimeConnector userId={session.user.id} uiMode={uiMode} hiddenOnlineStatus={!!me?.hideOnlineStatus} initialStatus={me?.status || "online"} notifyBanner={me?.notifyBanner !== false} />
        {/* D2: タブのタイトル／ファビコン通知 (Discord風)。未読メンション数と赤ドット。 */}
        <TabTitleNotifier />
        {/* ランキング抜かれ通知の常時監視（5 分おきに自分の順位を確認）。ゲーム中も動く */}
        <RankWatchdog />
        <main className="flex-1 overflow-hidden flex flex-col min-w-0 pb-[env(safe-area-inset-bottom,0px)] md:pb-0 app-main">
          <DbDownBanner />
          <MobileServerStrip uiMode={uiMode} />
          {children}
        </main>
        <GlobalCallManager />
        {/* 2026-11-24 calls-persist B: ゲーム内ビデオ通話をここに1つだけ置く。
            従来は GamesHub の2ブランチ＋GamePanel に分散マウントされ、ハブ⇔
            ゲーム切替で再マウントされて開いていた通話ウィンドウが閉じていた。
            通話の実体は context 層のため移動は表示層だけの問題。open state
            はレイアウト層で維持される。注意：フローティング入口ボタンは
            (main) 内の全ページで表示されるようになる（従来は /games と
            伝言ゲームのチャンネル画面のみ）。 */}
        <GameVideoCall />
        {/* 伝言ゲームのロビー待機中フローティング表示。画面遷移しても残る。 */}
        <GameWaitFloat />
        {/* ILLIT BGM のグローバルプレイヤーはルートレイアウト (src/app/layout.tsx)
            に置いてある。(main) の外へ移動しても音楽が途切れないようにするため。 */}
        {/* 画面上部バナー（通話・DM・通知・エラー）。通常画面用。フルスクリーン中は描画を止め、ゲーム内ホストが出す */}
        {/* D4: 通知は上部バナーの1系統に統一。旧・左下トースト (DiscordToast) は廃止し、app:toast も TopBannerCenter が受け取る */}
        <TopBannerCenter placement="app" />
        <VoiceStatusBar />
        {/* 2026-12-07 blitz I班 #2: ボイスチャンネル参加中の常駐・隠し音声層。
            レイアウト層に置き、ページを移動しても相手の声が聞こえ続ける。
            唯一の再生口（PeerTile 側の <video> は muted）。 */}
        <VoiceResidentAudio />
        <QuickSwitcher />
        <ShortcutsHelp />
        <GlobalShortcuts />
        <ComposePostModal />
      </div>
    </VoiceCallProvider>
  );
}