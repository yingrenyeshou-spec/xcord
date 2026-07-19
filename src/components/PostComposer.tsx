"use client";
import { useState } from "react";
import { ImagePlus, Send } from "lucide-react";
import { getSocket } from "@/lib/socket";
import ImageUploadButton from "./ImageUploadButton";
import MentionInput from "./MentionInput";
import CharCountRing from "./CharCountRing";
import { runChatCommand } from "@/lib/chatCommands";

export default function PostComposer({ onPosted }: { onPosted: (p: any) => void }) {
  const [content, setContent] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  const submit = async () => {
    if ((!content.trim() && images.length === 0) || loading || content.length > 500) return;
    setLoading(true);
    const finalContent = runChatCommand(content) ?? content;
    const res = await fetch("/api/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: finalContent, images }),
    });
    const data = await res.json();
    setLoading(false);
    if (res.ok) {
      setContent("");
      setImages([]);
      const { _notif, ...post } = data;
      onPosted({ ...post, liked: false, reposted: false, bookmarked: false });
      getSocket().emit("post:new", post);
      // 投稿通知をONにしているフォロワーへ、画面バナーで即時に知らせる
      if (_notif?.recipients?.length) {
        const actor = post.author;
        for (const uid of _notif.recipients) {
          getSocket().emit("notify", {
            to: uid,
            notification: {
              type: "post",
              actor: { id: actor?.id, username: actor?.username, displayName: actor?.displayName, avatarUrl: actor?.avatarUrl },
              entityId: post.id,
              preview: _notif.preview,
              createdAt: new Date().toISOString(),
              read: false,
            },
          });
        }
      }
    }
  };

  return (
    <div className="composer-shell border-b border-app px-4 py-3">
      <MentionInput
        multiline
        rows={4}
        className="input min-h-[104px] resize-none text-[17px] leading-7"
        placeholder="いまどうしてる？"
        value={content}
        onChange={setContent}
        maxLength={500}
        onSubmit={submit}
      />
      <div className="mt-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 text-muted">
          <div className="inline-flex items-center gap-2 rounded-full border border-app px-3 py-1.5">
            <ImagePlus size={16} />
            <span className="text-sm">画像</span>
          </div>
          <ImageUploadButton images={images} setImages={setImages} />
        </div>
        <div className="flex items-center gap-3 ml-auto">
          <CharCountRing length={content.length} max={500} />
          <button onClick={submit} disabled={loading || content.length > 500 || (!content.trim() && images.length === 0)} className="btn flex items-center gap-1.5 min-w-[92px] justify-center">
            <Send size={14} /> {loading ? "送信中" : "投稿"}
          </button>
        </div>
      </div>
    </div>
  );
}
