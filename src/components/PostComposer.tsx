"use client";
// Composer: いま投稿するもの、下書きから復元したもの、引用リポスト、
// 投票、公開範囲(親しい友達 含む)、画像のみ引用 のすべてを1画面で扱う。
//
// 主な特徴:
// - 8秒ごとに自動下書き(isAuto)を保存 (差分があるときのみ)
// - 「下書きに保存」で手動下書きを別途保存
// - 「公開範囲」に close = 親しい友達 を選べる (バッジで強調表示)
// - 「投票」を追加すると2〜4選択肢の投票がその場で作れる
// - quotePostId が入っている場合は引用モード (normal / image-only) を切替可能
import { useEffect, useMemo, useRef, useState } from "react";
import { ImagePlus, Send, Vote, Sparkles, Save, X, Image as ImageIcon } from "lucide-react";
import { getSocket } from "@/lib/socket";
import ImageUploadButton from "./ImageUploadButton";
import MentionInput from "./MentionInput";
import CharCountRing from "./CharCountRing";
import { runChatCommand } from "@/lib/chatCommands";
import VisibilityPicker, { Visibility } from "./VisibilityPicker";
import PollComposer, { DEFAULT_POLL, PollComposerValue } from "./PollComposer";
import DraftsMenu, { DraftRecord } from "./DraftsMenu";

type QuoteTarget = {
  id: string;
  content: string;
  images: string[];
  imageUrl?: string | null;
  author: { username: string; displayName: string; avatarUrl?: string | null };
};

export default function PostComposer({
  onPosted,
  parentId,
  quote,
  defaultVisibility = "public",
  compact = false,
}: {
  onPosted: (p: any) => void;
  parentId?: string;
  quote?: QuoteTarget | null;
  defaultVisibility?: Visibility;
  compact?: boolean;
}) {
  const [content, setContent] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [visibility, setVisibility] = useState<Visibility>(defaultVisibility);
  const [poll, setPoll] = useState<PollComposerValue | null>(null);
  const [quoteMode, setQuoteMode] = useState<"normal" | "image-only">("normal");
  const [loading, setLoading] = useState(false);
  const [savedIndicator, setSavedIndicator] = useState<null | "auto" | "manual">(null);
  const [consumeDraftId, setConsumeDraftId] = useState<string | null>(null);
  const autoDraftIdRef = useRef<string | null>(null);
  const lastSavedRef = useRef<string>("");

  const quotedImages = useMemo(() => {
    if (!quote) return [] as string[];
    return quote.images?.length ? quote.images : (quote.imageUrl ? [quote.imageUrl] : []);
  }, [quote]);

  const canSubmit =
    !loading &&
    content.length <= 500 &&
    (content.trim().length > 0 || images.length > 0 || !!quote || !!poll);

  // --------- 下書きの自動保存 ---------
  useEffect(() => {
    const snapshot = JSON.stringify({ content, images, visibility, poll, quoteMode, quoteId: quote?.id ?? null, parentId: parentId ?? null });
    if (snapshot === lastSavedRef.current) return;
    if (!content.trim() && images.length === 0 && !poll) return; // 空の下書きは作らない

    const t = window.setTimeout(async () => {
      try {
        const body = {
          content,
          images,
          visibility,
          quotePostId: quote?.id || null,
          quoteMode: quote ? quoteMode : "none",
          replyToId: parentId || null,
          pollDraft: poll,
          isAuto: true,
        };
        const res = await fetch("/api/drafts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (res.ok) {
          const data = await res.json();
          autoDraftIdRef.current = data?.id ?? autoDraftIdRef.current;
          lastSavedRef.current = snapshot;
          setSavedIndicator("auto");
          window.setTimeout(() => setSavedIndicator(null), 1200);
        }
      } catch { /* 通信失敗は無視 */ }
    }, 8000);
    return () => window.clearTimeout(t);
  }, [content, images, visibility, poll, quoteMode, quote?.id, parentId]);

  const saveManualDraft = async () => {
    if (!content.trim() && images.length === 0 && !poll) return;
    const body = {
      content,
      images,
      visibility,
      quotePostId: quote?.id || null,
      quoteMode: quote ? quoteMode : "none",
      replyToId: parentId || null,
      pollDraft: poll,
      isAuto: false,
    };
    const res = await fetch("/api/drafts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (res.ok) {
      setSavedIndicator("manual");
      window.setTimeout(() => setSavedIndicator(null), 1500);
    }
  };

  const restoreDraft = (d: DraftRecord) => {
    setContent(d.content || "");
    setImages(d.images || []);
    setVisibility((d.visibility as Visibility) || "public");
    setQuoteMode(d.quoteMode === "image-only" ? "image-only" : "normal");
    setPoll(d.pollDraft && d.pollDraft.options ? d.pollDraft as PollComposerValue : null);
    setConsumeDraftId(d.id);
  };

  const submit = async () => {
    if (!canSubmit) return;
    setLoading(true);
    const finalContent = runChatCommand(content) ?? content;
    let pollPayload: any = null;
    if (poll) {
      const cleaned = poll.options.map((s) => s.trim()).filter(Boolean);
      if (cleaned.length < 2) {
        alert("投票には選択肢が2つ以上必要です");
        setLoading(false);
        return;
      }
      pollPayload = { ...poll, options: cleaned };
    }
    const res = await fetch("/api/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: finalContent,
        images,
        visibility,
        parentId: parentId || null,
        quotePostId: quote?.id || null,
        quoteMode: quote ? quoteMode : "none",
        poll: pollPayload,
        consumeDraftId: consumeDraftId || autoDraftIdRef.current,
      }),
    });
    const data = await res.json();
    setLoading(false);
    if (!res.ok) {
      alert(data.error || "投稿に失敗しました");
      return;
    }
    // 送信成功 → composer をリセット
    setContent("");
    setImages([]);
    setPoll(null);
    setQuoteMode("normal");
    setVisibility(defaultVisibility);
    setConsumeDraftId(null);
    autoDraftIdRef.current = null;
    lastSavedRef.current = "";
    const { _notif, ...post } = data;
    onPosted({ ...post, liked: false, reposted: false, bookmarked: false });
    getSocket().emit("post:new", post);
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
  };

  const placeholder = parentId
    ? "返信をポスト"
    : visibility === "close"
    ? "親しい友達だけに共有..."
    : visibility === "self"
    ? "自分だけに残しておくメモ..."
    : "いまどうしてる？";

  const showQuotePreview = !!quote;

  return (
    <div className={`composer-shell border-b border-app px-4 py-3 ${compact ? "py-2" : ""}`}>
      {/* 下書き/投票ヘッダ */}
      <div className="flex items-center gap-2 flex-wrap mb-2">
        <VisibilityPicker value={visibility} onChange={setVisibility} />
        {!parentId && <DraftsMenu onRestore={restoreDraft} />}
        {savedIndicator && (
          <span className={`text-[11px] font-medium inline-flex items-center gap-1 ${savedIndicator === "auto" ? "text-muted" : "text-[var(--accent)]"}`}>
            <Sparkles size={12} />
            {savedIndicator === "auto" ? "自動保存しました" : "下書きを保存しました"}
          </span>
        )}
      </div>

      <MentionInput
        multiline
        rows={compact ? 3 : 4}
        className={`input ${compact ? "min-h-[80px]" : "min-h-[104px]"} resize-none text-[17px] leading-7`}
        placeholder={placeholder}
        value={content}
        onChange={setContent}
        maxLength={500}
        onSubmit={submit}
      />

      {/* 引用プレビュー + 引用モード切替 */}
      {showQuotePreview && quote && (
        <div className="mt-3 rounded-2xl border border-app p-3 bg-tertiary/30">
          <div className="text-xs text-muted flex items-center gap-2 flex-wrap">
            <span className="font-medium text-primary">{quote.author.displayName}</span>
            <span>@{quote.author.username}</span>
          </div>
          {quoteMode === "normal" ? (
            <>
              <div className="mt-1 text-sm whitespace-pre-wrap break-words line-clamp-3">{quote.content}</div>
              {quotedImages.length > 0 && (
                <div className="mt-2 grid grid-cols-2 gap-1 max-w-xs">
                  {quotedImages.slice(0, 4).map((src, i) => (
                    <img key={i} src={src} className="rounded-lg object-cover w-full aspect-square" alt="" />
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="mt-2 grid grid-cols-2 gap-1 max-w-xs">
              {quotedImages.slice(0, 4).map((src, i) => (
                <img key={i} src={src} className="rounded-lg object-cover w-full aspect-square" alt="" />
              ))}
              {quotedImages.length === 0 && (
                <div className="col-span-2 text-xs text-muted italic">この投稿には画像がありません</div>
              )}
            </div>
          )}
          {quotedImages.length > 0 && (
            <div className="mt-2 flex items-center gap-1 text-[11px]">
              <button
                type="button"
                onClick={() => setQuoteMode("normal")}
                className={`px-2.5 py-1 rounded-full border ${quoteMode === "normal" ? "border-[var(--accent)] text-[var(--accent)] bg-[var(--accent)]/10" : "border-app text-muted hover:text-primary"}`}
              >
                通常引用
              </button>
              <button
                type="button"
                onClick={() => setQuoteMode("image-only")}
                className={`px-2.5 py-1 rounded-full border inline-flex items-center gap-1 ${quoteMode === "image-only" ? "border-[var(--accent)] text-[var(--accent)] bg-[var(--accent)]/10" : "border-app text-muted hover:text-primary"}`}
              >
                <ImageIcon size={11} /> 画像のみ引用
              </button>
            </div>
          )}
        </div>
      )}

      {/* 投票エディタ */}
      {poll && (
        <PollComposer
          value={poll}
          onChange={setPoll}
          onClose={() => setPoll(null)}
        />
      )}

      {/* アクションバー */}
      <div className="mt-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1.5 text-muted flex-wrap">
          <ImageUploadButton images={images} setImages={setImages} />
          <button
            type="button"
            onClick={() => setPoll(poll ? null : { ...DEFAULT_POLL })}
            className={`icon-action icon-action-round transition-colors ${poll ? "text-[var(--accent)]" : "hover:text-[var(--accent)]"}`}
            style={{ "--hover-bg": "rgba(88,101,242,.12)" } as React.CSSProperties}
            title={poll ? "投票を削除" : "投票を作成"}
            disabled={!!parentId}
          >
            {poll ? <X size={18} /> : <Vote size={18} />}
          </button>
          <button
            type="button"
            onClick={saveManualDraft}
            disabled={!content.trim() && images.length === 0 && !poll}
            className="icon-action icon-action-round hover:text-[var(--accent)] disabled:opacity-40"
            style={{ "--hover-bg": "rgba(88,101,242,.12)" } as React.CSSProperties}
            title="この内容を下書きに保存"
          >
            <Save size={17} />
          </button>
        </div>
        <div className="flex items-center gap-3 ml-auto">
          <CharCountRing length={content.length} max={500} />
          <button
            onClick={submit}
            disabled={!canSubmit}
            className="btn flex items-center gap-1.5 min-w-[92px] justify-center"
          >
            <Send size={14} /> {loading ? "送信中" : (parentId ? "返信" : "投稿")}
          </button>
        </div>
      </div>
    </div>
  );
}
