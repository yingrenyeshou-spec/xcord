"use client";
import { useParams } from "next/navigation";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import PostCard from "@/components/PostCard";
import { getSocket } from "@/lib/socket";
import { startOutgoingCall } from "@/components/GlobalCallManager";
import Link from "next/link";
import { useRef, useState } from "react";
import { MoreHorizontal, Phone, Video, MessageCircle, UserPlus, UserCheck, UserX, Clock } from "lucide-react";
import { useScrollMemory } from "@/hooks/useScrollMemory";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function ProfilePage() {
  const params = useParams();
  const username = params?.username as string;
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id;
  const meName = session?.user?.name || "";
  const { data: user, mutate } = useSWR(`/api/users/${username}`, fetcher);
  const [tab, setTab] = useState<"posts" | "likes">("posts");
  const { data: posts, mutate: mutatePosts } = useSWR(
    user ? `/api/posts?scope=${tab === "likes" ? "likes" : "user"}&userId=${user.id}` : null,
    fetcher
  );
  const [following, setFollowing] = useState<boolean | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pinLoading, setPinLoading] = useState(false);
  const [friendBusy, setFriendBusy] = useState(false);
  const [callDenied, setCallDenied] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const pinnedIds: string[] = user?.pinnedPostIds || [];
  const { data: pinnedPosts, mutate: mutatePinned } = useSWR(
    tab === "posts" && pinnedIds.length > 0 ? `/api/posts?scope=ids&ids=${pinnedIds.join(",")}` : null,
    fetcher
  );

  // フレンド関係の状態(自分→相手)を取得 → ボタンのラベル/アクションの切替
  const { data: friendStatus, mutate: mutateFriend } = useSWR(
    user && meId !== user.id ? `/api/friends/status/${username}` : null, fetcher
  );

  const togglePin = async (postId: string) => {
    if (pinLoading) return;
    setPinLoading(true);
    const res = await fetch(`/api/posts/${postId}/pin`, { method: "POST" });
    const data = await res.json();
    setPinLoading(false);
    if (res.ok) {
      mutate();
      mutatePinned();
    } else if (data.error) {
      alert(data.error);
    }
  };

  useScrollMemory(scrollRef, `profile:${username}:${tab}`, !!posts);

  const isMe = meId === user?.id;
  const isFollowing = following ?? user?.isFollowing;
  const isFriend = !!friendStatus?.isFriend;
  const hasMutualFollow = !!friendStatus?.mutual;

  const toggleFollow = async () => {
    const res = await fetch(`/api/users/${username}/follow`, { method: "POST" });
    const data = await res.json();
    if (res.ok) {
      setFollowing(data.following);
      // フォロー側の状態に応じて、相互フォロー成立 → 自動フレンドを反映
      if (data.following) getSocket().emit("notify", { to: user.id, notification: { type: "follow" } });
      mutate();
      mutateFriend();
    } else alert(data.error);
  };

  const sendFriendRequest = async () => {
    if (friendBusy) return;
    setFriendBusy(true);
    const res = await fetch(`/api/friends/request/${username}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "" }),
    });
    setFriendBusy(false);
    if (res.ok) mutateFriend();
    else alert((await res.json()).error || "送信に失敗しました");
  };

  const removeFriend = async () => {
    if (friendBusy) return;
    if (!confirm("フレンドを解除しますか?")) return;
    setFriendBusy(true);
    const res = await fetch("/api/friends", {
      method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ otherId: user.id }),
    });
    setFriendBusy(false);
    const data = await res.json();
    if (!res.ok) alert(data.error || "解除に失敗しました");
    else mutateFriend();
  };

  // 通話はフレンド同士のみ許可。サーバ/API側でも gating し、クライアントでも事前チェックして理由を提示する
  const tryCall = async (video: boolean) => {
    setCallDenied(false);
    if (!isFriend) {
      setCallDenied(true);
      return;
    }
    startOutgoingCall(user.id, user.displayName, video, meId, meName);
  };

  const toggleBlock = async () => {
    const res = await fetch(`/api/users/${username}/block`, { method: "POST" });
    if (res.ok) { mutate(); setMenuOpen(false); }
  };
  const toggleMute = async () => {
    const res = await fetch(`/api/users/${username}/mute`, { method: "POST" });
    if (res.ok) { mutate(); setMenuOpen(false); }
  };

  if (!user) return <div className="p-8 text-muted animate-fade-in">読み込み中...</div>;

  // フレンドボタンの表示切替
  const renderFriendButton = () => {
    if (!friendStatus) return <button className="btn-ghost border border-app text-sm" disabled>...</button>;
    if (friendStatus.isFriend) {
      // フレンド成立済み: 相互フォロー中は解除ボタンを無効化(setMessage で理由を案内)
      return (
        <button onClick={removeFriend} disabled={friendBusy || hasMutualFollow}
          title={hasMutualFollow ? "相互フォロー中はフレンドを解除できません" : "フレンド解除"}
          className={`btn-ghost border border-app text-sm flex items-center gap-1 ${hasMutualFollow ? "opacity-50 cursor-not-allowed" : ""}`}>
          <UserCheck size={14} /> フレンド
        </button>
      );
    }
    if (friendStatus.state === "request-sent") {
      return (
        <button disabled className="btn-ghost border border-app text-sm flex items-center gap-1 opacity-70">
          <Clock size={14} /> 申請中
        </button>
      );
    }
    if (friendStatus.state === "request-received") {
      return (
        <Link href="/friends" className="btn border border-app text-sm flex items-center gap-1">
          <UserPlus size={14} /> 申請を承認
        </Link>
      );
    }
    return (
      <button onClick={sendFriendRequest} disabled={friendBusy} className="btn border border-app text-sm flex items-center gap-1">
        <UserPlus size={14} /> フレンド申請
      </button>
    );
  };

  return (
    <div ref={scrollRef} className="flex-1 overflow-y-auto">
      <div className="h-32 bg-gradient-to-r from-purple-600 to-blue-600" style={{ backgroundImage: user.bannerUrl ? `url(${user.bannerUrl})` : undefined, backgroundSize: "cover" }} />
      <div className="px-4">
        <div className="flex items-end justify-between -mt-10">
          <div className="w-24 h-24 rounded-full accent-bg border-4 border-primary flex items-center justify-center text-white text-3xl font-bold">
            {user.avatarUrl ? <img src={user.avatarUrl} className="w-full h-full rounded-full object-cover" alt="" /> : user.displayName?.[0]}
          </div>
          <div className="flex items-center gap-2">
            {isMe ? (
              <Link href="/settings" className="btn-ghost border border-app">プロフィール編集</Link>
            ) : (
              <>
                <button onClick={() => tryCall(false)} className="btn-ghost border border-app p-2" title={isFriend ? "音声通話" : "フレンドになると通話できます"}><Phone size={16} className={!isFriend ? "opacity-50" : ""} /></button>
                <button onClick={() => tryCall(true)} className="btn-ghost border border-app p-2" title={isFriend ? "ビデオ通話" : "フレンドになると通話できます"}><Video size={16} className={!isFriend ? "opacity-50" : ""} /></button>
                <Link href={`/dm/${user.id}`} className="btn-ghost border border-app p-2" title="DM"><MessageCircle size={16} /></Link>
                <button onClick={toggleFollow} className={isFollowing ? "btn-ghost border border-app" : "btn"}>
                  {isFollowing ? "フォロー中" : "フォロー"}
                </button>
                {renderFriendButton()}
                <div className="relative">
                  <button onClick={() => setMenuOpen(!menuOpen)} className="btn-ghost border border-app p-2"><MoreHorizontal size={16} /></button>
                  {menuOpen && (
                    <div className="absolute right-0 mt-1 bg-secondary border border-app rounded-lg shadow-xl z-20 w-40 overflow-hidden">
                      <button onClick={toggleMute} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary">
                        {user.isMuted ? "ミュート解除" : "ミュートする"}
                      </button>
                      <button onClick={toggleBlock} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary text-red-400">
                        {user.isBlocked ? "ブロック解除" : "ブロックする"}
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
        {callDenied && (
          <div className="mt-2 text-sm text-red-400 bg-red-400/10 border border-red-400/30 rounded p-2 flex items-center gap-2">
            <UserX size={14} />
            このユーザーとはフレンドではないため通話できません。先にフレンド申請を送ってください。
          </div>
        )}
        {hasMutualFollow && isFriend && (
          <div className="mt-2 text-xs text-muted">相互フォロー中のため、フレンドの自動管理が有効です(フォローを外すとフレンドも解除できます)</div>
        )}
        <div className="mt-3">
          <div className="text-xl font-bold">{user.displayName}</div>
          <div className="text-muted">@{user.username}</div>
          {isFriend && <div className="text-xs accent mt-1">✓ フレンド</div>}
          {user.isBlocked && <div className="text-xs text-red-400 mt-1">このユーザーをブロック中です</div>}
          {user.blockedByThem && <div className="text-xs text-red-400 mt-1">このユーザーからブロックされています</div>}
          {user.bio && <div className="mt-2 whitespace-pre-wrap">{user.bio}</div>}
          <div className="flex gap-4 mt-3 text-sm">
            <span><strong>{user._count.following}</strong> <span className="text-muted">フォロー中</span></span>
            <span><strong>{user._count.followers}</strong> <span className="text-muted">フォロワー</span></span>
            <span><strong>{user._count.posts}</strong> <span className="text-muted">投稿</span></span>
          </div>
        </div>
      </div>
      <div className="border-t border-app mt-4">
        <div className="flex border-b border-app">
          <button onClick={() => setTab("posts")}
            className={`flex-1 py-3 text-sm font-medium border-b-2 transition-colors press-scale ${tab === "posts" ? "border-[var(--accent)] text-primary" : "border-transparent text-muted hover:text-primary"}`}>
            投稿
          </button>
          <button onClick={() => setTab("likes")}
            className={`flex-1 py-3 text-sm font-medium border-b-2 transition-colors press-scale ${tab === "likes" ? "border-[var(--accent)] text-primary" : "border-transparent text-muted hover:text-primary"}`}>
            いいね
          </button>
        </div>
        <div key={tab} className="animate-fade-in">
          {!posts && (
            <div className="p-4 space-y-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex gap-3">
                  <div className="w-10 h-10 rounded-full skeleton shrink-0" />
                  <div className="flex-1 space-y-2 py-1">
                    <div className="h-3 w-32 rounded skeleton" />
                    <div className="h-3 w-full rounded skeleton" />
                  </div>
                </div>
              ))}
            </div>
          )}
          {tab === "posts" && pinnedPosts?.length > 0 && (
            <div className="border-b border-app">
              {pinnedPosts.map((p: any, i: number) => (
                <PostCard
                  key={`pin-${p.id}`}
                  post={p}
                  onDelete={() => { mutatePosts(); mutatePinned(); }}
                  index={i}
                  pinned
                  onTogglePin={isMe ? () => togglePin(p.id) : undefined}
                  pinDisabled={pinLoading}
                />
              ))}
            </div>
          )}
          {posts?.length === 0 && (
            <div className="p-8 text-center text-muted">{tab === "likes" ? "まだいいねした投稿がありません" : "まだ投稿がありません"}</div>
          )}
          {posts
            ?.filter((p: any) => tab !== "posts" || !pinnedIds.includes(p.id))
            .map((p: any, i: number) => (
              <PostCard
                key={p.repostId ? `rp-${p.repostId}` : p.id}
                post={p}
                onDelete={() => mutatePosts()}
                index={i}
                onTogglePin={isMe && tab === "posts" ? () => togglePin(p.id) : undefined}
                pinDisabled={pinLoading}
              />
            ))}
        </div>
      </div>
    </div>
  );
}
