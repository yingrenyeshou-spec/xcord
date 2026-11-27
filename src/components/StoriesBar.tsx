"use client";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import { Plus } from "lucide-react";
import Avatar from "@/components/Avatar";
import StoryComposerModal from "@/components/StoryComposerModal";
import StoryViewerModal from "@/components/StoryViewerModal";
import { getSocket } from "@/lib/socket";
import { useMeCached } from "@/hooks/useSharedData";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function StoriesBar() {
  const { data: session } = useSession();
  const meId = session?.user?.id;
  // /api/me は SidebarNav が 120 秒でポーリングしているため、ここは
  // キャッシュ読み取りのみ (重複ポーリング防止)。
  const { data: meProfile } = useMeCached();
  const { data, mutate } = useSWR("/api/stories", fetcher, { refreshInterval: 60000 });
  const [composerOpen, setComposerOpen] = useState(false);
  const [viewerGroupIndex, setViewerGroupIndex] = useState<number | null>(null);

  const groups: any[] = Array.isArray(data) ? data : [];
  const myGroup = groups.find((g) => g.author.id === meId);
  const otherGroups = groups.filter((g) => g.author.id !== meId);

  useEffect(() => {
    const s = getSocket();
    const onNew = () => mutate();
    s.on("story:new", onNew);
    return () => { s.off("story:new", onNew); };
  }, [mutate]);

  if (!meId) return null;

  return (
    <div className="overflow-hidden border-b border-app">
    <div className="flex gap-3 overflow-x-auto px-4 py-3 scrollbar-thin">
      {/* 自分 */}
      <div
        className="flex flex-col items-center gap-1 shrink-0 w-16 cursor-pointer"
        role="button"
        tabIndex={0}
        aria-label={myGroup ? "自分のストーリーを見る" : "ストーリーを作成"}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (myGroup) setViewerGroupIndex(groups.indexOf(myGroup));
            else setComposerOpen(true);
          }
        }}
        onClick={() => {
          if (myGroup) setViewerGroupIndex(groups.indexOf(myGroup));
          else setComposerOpen(true);
        }}
      >
        <div className="relative stories-avatar-wrap">
          <div
            className="w-14 h-14 rounded-full p-[2px]"
            style={{ background: myGroup ? "linear-gradient(135deg,#F58529,#DD2A7B,#8134AF,#515BD4)" : "transparent" }}
          >
            <Avatar src={meProfile?.avatarUrl || session?.user?.image} name={meProfile?.displayName || session?.user?.name} size={52} className="ring-2 ring-app" />
          </div>
          <button
            onClick={(e) => { e.stopPropagation(); setComposerOpen(true); }}
            className="stories-add-button absolute bottom-0 right-0 z-20 accent-bg text-white rounded-full w-5 h-5 flex items-center justify-center border-2 border-primary shadow-md"
            title="ストーリーを追加"
          >
            <Plus size={12} />
          </button>
        </div>
        <span className="text-[11px] text-muted truncate w-full text-center">自分のストーリー</span>
      </div>

      {otherGroups.map((g) => {
        const idx = groups.indexOf(g);
        return (
          <button key={g.author.id} className="flex flex-col items-center gap-1 shrink-0 w-16" onClick={() => setViewerGroupIndex(idx)}>
            <div
              className="w-14 h-14 rounded-full p-[2px]"
              style={{ background: g.hasUnviewed ? "linear-gradient(135deg,#F58529,#DD2A7B,#8134AF,#515BD4)" : "var(--border-color, #40444b)" }}
            >
              <Avatar src={g.author.avatarUrl} name={g.author.displayName} size={52} className="ring-2 ring-app" />
            </div>
            <span className="text-[11px] truncate w-full text-center">{g.author.displayName}</span>
          </button>
        );
      })}

      {composerOpen && (
        <StoryComposerModal onClose={() => setComposerOpen(false)} onCreated={() => mutate()} />
      )}
      {viewerGroupIndex !== null && groups[viewerGroupIndex] && (
        <StoryViewerModal
          groups={groups}
          startGroupIndex={viewerGroupIndex}
          onClose={() => { setViewerGroupIndex(null); mutate(); }}
        />
      )}
    </div>
    </div>
  );
}
