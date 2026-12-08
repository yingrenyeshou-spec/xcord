"use client";
// モバイル専用: Discordの「サーバーレール」をX風タイムラインの上に横並びで再現したもの。
// 下部の mobile-nav(Xのタブバー)とセットで使うことで、
// 「Xのタブバー + Discordのサーバー列」が同一画面に同居するハイブリッド構成になる。
// サーバー詳細画面内では従来通り縦のServerRailが出るため、ここでは表示しない。
import Link from "next/link";
import { usePathname } from "next/navigation";
import useSWR from "swr";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Compass, Settings, Sparkles } from "lucide-react";
import { getUiModeSpec } from "@/lib/uiModeSpec";
import dynamic from "next/dynamic";

// PERF-1207-A: サーバー作成モーダルは開くまで読まない (ServerRail と同じ)。
const CreateServerModal = dynamic(() => import("@/components/CreateServerModal"), { ssr: false });
import { useReadStatesCached } from "@/hooks/useSharedData";
import {isAllowedPostImageUrl, optimizedImageUrl} from "@/lib/imagekitUrl";

const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

export default function MobileServerStrip({ uiMode = "hybrid" }: { uiMode?: string }) {
  const spec = getUiModeSpec(uiMode);
  const pathname = usePathname();
  const router = useRouter();
  // サーバー一覧は軽量エンドポイント /api/servers/rail を使う (ServerRail・
  // SidebarNav と同じ SWR キー。5 分ポーリング＋ソケット更新を共有し、
  // ここからの追加リクエストは出ない)。使うのは id / name / iconUrl だけ。
  const { data: servers, mutate } = useSWR("/api/servers/rail", fetcher);
  // /api/read-states は ServerRail が 60 秒でポーリングしているため、ここは
  // キャッシュ読み取りのみ (重複ポーリング防止)。
  const { data: rs } = useReadStatesCached();
  const [showCreate, setShowCreate] = useState(false);
  // B班 2026-11-24: 今開いているサーバーをストリップ内にスクロールして見せる。
  // サーバーが多いと選択中が画面外に隠れたままになるため。
  const activeItemRef = useRef<HTMLAnchorElement | null>(null);
  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
  }, [pathname]);

  // Xモードでは意図的にDiscord要素(サーバー)を隠す設計を尊重し、ここでは出さない
  if (!spec.showMobileServerStrip) return null;
  // サーバー詳細/チャンネル画面では縦のServerRailが主役になるため重複表示しない。
  // DM個別チャット・グループチャットもフルスクリーン表示が優先のため同様に隠す。
  const isFullScreenChat =
    pathname?.startsWith("/servers") ||
    /^\/dm\/[^/]+$/.test(pathname || "") ||
    /^\/groups\/[^/]+$/.test(pathname || "");
  if (isFullScreenChat) return null;

  const serverUnread = new Map<string, { count: number; mentions: number }>();
  for (const s of rs?.servers || []) {
    serverUnread.set(s.serverId, { count: s.count || 0, mentions: s.mentions || 0 });
  }

  // /api/servers は 401 などで { error } を返すことがある。SWR の data に
  // そのまま入ると servers?.map が「b.map is not a function」で落ちるため、
  // 配列でなければ空扱いにする（fetcher が非 OK を throw するので通常は到達しない）。
  const serverList: any[] = Array.isArray(servers) ? servers : [];
  // (従来ここにあった名前 + 公開トグルのみのモーダルは削除)。
  return (
    <div className="mobile-server-strip md:hidden">
      <div className="mobile-server-strip-scroll no-scrollbar">
        {serverList.map((s: any) => {
          const unread = serverUnread.get(s.id) || { count: 0, mentions: 0 };
          const hasUnread = unread.count > 0;
          const mentionCount = unread.mentions;
          // B班 2026-11-24: 選択中のサーバーがどれか分かるようにする。
          // 従来は選択表示が無く、ストリップから今いるサーバーが分からなかった。
          const isActive = !!pathname?.startsWith(`/servers/${s.id}`);
          // B班 2026-11-24 後半: レールと同じく前回開いていたテキストチャンネルへ
          // 直行する（/servers/[id] の概要→リダイレクトの2段ホップを省く）。
          // 保存が無い/消えた場合はチャンネル画面側が先頭チャンネルへ振り分ける。
          let href = `/servers/${s.id}`;
          try {
            const last = typeof window !== "undefined" ? localStorage.getItem(`lastChannel:${s.id}`) : null;
            if (last) href = `/servers/${s.id}/channels/${last}`;
          } catch {}
          return (
            <Link
              key={s.id}
              ref={isActive ? activeItemRef : undefined}
              href={href}
              onMouseEnter={() => { try { router.prefetch(href); } catch {} }}
              onFocus={() => { try { router.prefetch(href); } catch {} }}
              aria-current={isActive ? "page" : undefined}
              className={`mobile-server-item ${isActive ? "is-active" : ""}`}
              title={s.name}
            >
              <span
                className="mobile-server-avatar"
                style={{ background: s.iconUrl && isAllowedPostImageUrl(s.iconUrl) ? undefined : "var(--bg-tertiary)" }}
              >
                {/* B1以前の任意ホストアイコンは描画せずイニシャルに落とす。 */}
                {s.iconUrl && isAllowedPostImageUrl(s.iconUrl) ? (
                  <img loading="lazy" src={optimizedImageUrl(s.iconUrl, 96)} className="w-full h-full rounded-[inherit] object-cover" alt="" />
                ) : (
                  s.name.slice(0, 2).toUpperCase()
                )}
                {mentionCount > 0 && <span className="mobile-server-badge">{mentionCount > 99 ? "99+" : mentionCount}</span>}
                {mentionCount === 0 && hasUnread && <span className="mobile-server-dot" />}
              </span>
              {/* B班 2026-11-24: 未読/選択中の白ピル（本家のレールと同じ表現）。 */}
              {(isActive || hasUnread) && (
                <span className={`mobile-server-pill ${isActive ? "is-active" : ""}`} aria-hidden="true" />
              )}
              {/* C-F2: サーバー名ラベルは出さない（アイコンのみ）。
                  名前は Link の title 属性で表示される。 */}
            </Link>
          );
        })}

        <button className="mobile-server-item" onClick={() => setShowCreate(true)}>
          <span className="mobile-server-avatar mobile-server-avatar-action">
            <Plus size={18} />
          </span>
          <span className="mobile-server-label">作成</span>
        </button>

        <Link href="/servers/discover" className="mobile-server-item">
          <span className="mobile-server-avatar mobile-server-avatar-action">
            <Compass size={18} />
          </span>
          <span className="mobile-server-label">探す</span>
        </Link>

        <Link href="/studio" className="mobile-server-item">
          <span className="mobile-server-avatar mobile-server-avatar-action">
            <Sparkles size={18} />
          </span>
          <span className="mobile-server-label">AI Studio</span>
        </Link>

        <Link href="/settings" className="mobile-server-item">
          <span className="mobile-server-avatar mobile-server-avatar-action">
            <Settings size={18} />
          </span>
          <span className="mobile-server-label">設定</span>
        </Link>
      </div>

      {showCreate && (
        <CreateServerModal
          onClose={() => setShowCreate(false)}
          onCreated={async (data) => {
            await mutate();
            if (data?.id) router.push(`/servers/${data.id}`);
          }}
        />
      )}
    </div>
  );
}
