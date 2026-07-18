import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import SidebarNav from "@/components/SidebarNav";
import ServerRail from "@/components/ServerRail";
import RealtimeConnector from "@/components/RealtimeConnector";
import GlobalCallManager from "@/components/GlobalCallManager";
import UiModeApplier from "@/components/UiModeApplier";
import DiscordToast from "@/components/DiscordToast";
import VoiceStatusBar from "@/components/VoiceStatusBar";
import { VoiceCallProvider } from "@/contexts/VoiceCallContext";

export default async function MainLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect("/login");

  const me = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { uiMode: true, theme: true, accentColor: true, hideOnlineStatus: true },
  });
  const uiMode = me?.uiMode || "hybrid";

  return (
    <VoiceCallProvider>
      <div className="flex h-screen bg-primary" data-ui-mode={uiMode}>
        <UiModeApplier uiMode={uiMode} theme={me?.theme} accentColor={me?.accentColor} />
        {uiMode !== "x" && <ServerRail />}
        <SidebarNav uiMode={uiMode} />
        <main className="flex-1 overflow-hidden flex flex-col min-w-0 pb-20 md:pb-0">{children}</main>
        <RealtimeConnector userId={session.user.id} uiMode={uiMode} hiddenOnlineStatus={!!me?.hideOnlineStatus} />
        <GlobalCallManager />
        <DiscordToast />
        <VoiceStatusBar />
      </div>
    </VoiceCallProvider>
  );
}
