"use client";
// Composer: X (Twitter) に近い横並びアバター+入力エリアのレイアウト。
// - アバターが左、テキストエリアが右(Xと同じ構造)
// - ツールバーは入力欄の下に横並び
// - 投票ボタンはラベル付きで視認性向上
// - 公開範囲は「全員」ピルとして控えめに表示
// - 自動下書き(8秒ごと差分保存)継続
import { useEffect, useMemo, useRef, useState } from "react";
import { ImagePlus, Vote, Sparkles, Save, X, Image as ImageIcon, ChevronDown, Send } from "lucide-react";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import Avatar from "./Avatar";
import ImageUploadButton from "./ImageUploadButton";
import MentionInput from "./MentionInput";
import CharCountRing from "./CharCountRing";
import { runChatCommand } from "@/lib/chatCommands";
import VisibilityPicker, { Visibility } from "./VisibilityPicker";
import PollComposer, { DEFAULT_POLL, PollComposerValue } from "./PollComposer";
import DraftsMenu, { DraftRecord } from "./DraftsMenu";

const fetcher = (u: string) => fetch(u).then(r => r.json());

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
  const { data: session } = useSession();
  const { data: me } = useSWR(session?.user ? "/api/me" : null, fetcher);

  const [content, setContent] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [visibility, setVisibility] = useState<Visibility>(defaultVisibility);
  const [poll, setPoll] = useState<PollComposerValue | null>(null);
  const [quoteMode, setQuoteMode] = useState<"normal" | "image-only">("normal");
  const [loading, setLoading] = useState(false);
  const [savedIndicator, setSavedIndicator] = useState<null | "auto" | "manual">(null);
  const [consumeDraftId, setConsumeDraftId] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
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

  // --------- 自動下書き ---------
  useEffect(() => {
    const snapshot = JSON.stringify({ content, images, visibility, poll, quoteMode, quoteId: quote?.id ?? null, parentId: parentId ?? null });
    if (snapshot === lastSavedRef.current) return;
    if (!content.trim() && images.length === 0 && !poll) return;
    const t = window.setTimeout(async () => {
      try {
        const res = await fetch("/api/drafts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content, images, visibility, quotePostId: quote?.id || null, quoteMode: quote ? quoteMode : "none", replyToId: parentId || null, pollDraft: poll, isAuto: true }),
        });
        if (res.ok) {
          const data = await res.json();
          autoDraftIdRef.current = data?.id ?? autoDraftIdRef.current;
          lastSavedRef.current = snapshot;
          setSavedIndicator("auto");
          window.setTimeout(() => setSavedIndicator(null), 1200);
        }
      } catch { /* 無視 */ }
    }, 8000);
    return () => window.clearTimeout(t);
  }, [content, images, visibility, poll, quoteMode, quote?.id, parentId]);

  const saveManualDraft = async () => {
    if (!content.trim() && images.length === 0 && !poll) return;
    const res = await fetch("/api/drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, images, visibility, quotePostId: quote?.id || null, quoteMode: quote ? quoteMode : "none", replyToId: parentId || null, pollDraft: poll, isAuto: false }),
    });
    if (res.ok) { setSavedIndicator("manual"); window.setTimeout(() => setSavedIndicator(null), 1500); }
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
      if (cleaned.length < 2) { alert("投票には選択肢が2つ以上必要です"); setLoading(false); return; }
      pollPayload = { ...poll, options: cleaned };
    }
    const res = await fetch("/api/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: finalContent, images, visibility, parentId: parentId || null, quotePostId: quote?.id || null, quoteMode: quote ? quoteMode : "none", poll: pollPayload, consumeDraftId: consumeDraftId || autoDraftIdRef.current }),
    });
    const data = await res.json();
    setLoading(false);
    if (!res.ok) { alert(data.error || "投稿に失敗しました"); return; }
    setContent(""); setImages([]); setPoll(null); setQuoteMode("normal");
    setVisibility(defaultVisibility); setConsumeDraftId(null);
    autoDraftIdRef.current = null; lastSavedRef.current = "";
    const { _notif, ...post } = data;
    onPosted({ ...post, liked: false, reposted: false, bookmarked: false });
  };

  const placeholder = parentId
    ? "返信をポスト"
    : visibility === "close" ? "親しい友達だけに共有..."
    : visibility === "self" ? "自分だけのメモ..."
    : "いまどうしてる？";

  const visibilityLabel = visibility === "close" ? "親しい友達" : visibility === "self" ? "自分のみ" : "全員";

  return (
    <div className={`x-composer ${compact ? "x-composer-compact" : ""}`}>
      {/* ===== 左: アバター ===== */}
      <div className="x-composer-avatar">
        <Avatar
          src={me?.avatarUrl || session?.user?.image}
          name={me?.displayName || session?.user?.name}
          size={compact ? 36 : 40}
        />
        {/* 返信スレッドのとき縦線 */}
        {parentId && <span className="x-composer-thread-line" />}
      </div>

      {/* ===== 右: 入力エリア + ツールバー ===== */}
      <div className="x-composer-body">

        {/* 公開範囲ピル(Xの「全員が返信できます」相当。フォーカス時のみ表示) */}
        {(focused || content || visibility !== "public") && (
          <div className="x-composer-audience">
            <VisibilityPicker value={visibility} onChange={setVisibility} compact />
            {!parentId && (
              <DraftsMenu onRestore={restoreDraft} compact />
            )}
          </div>
        )}

        {/* テキスト入力 */}
        <MentionInput
          multiline
          rows={compact ? 2 : 3}
          className="x-composer-input"
          placeholder={placeholder}
          value={content}
          onChange={setContent}
          maxLength={500}
          onSubmit={submit}
          onFocus={() => setFocused(true)}
        />

        {/* 画像プレビュー */}
        {images.length > 0 && (
          <div className={`x-composer-images grid gap-2 mt-2 ${images.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}>
            {images.map((src, i) => (
              <div key={i} className="relative group rounded-2xl overflow-hidden aspect-video bg-tertiary">
                <img src={src} className="w-full h-full object-cover" alt="" />
                <button
                  type="button"
                  onClick={() => setImages(prev => prev.filter((_, j) => j !== i))}
                  className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/60 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                  aria-label="画像を削除"
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* 引用プレビュー */}
        {quote && (
          <div className="mt-2 rounded-2xl border border-app p-3 bg-tertiary/20 text-sm">
            <div className="flex items-center gap-1.5 text-muted text-xs mb-1">
              <Avatar src={quote.author.avatarUrl} name={quote.author.displayName} size={16} />
              <span className="font-semibold text-primary">{quote.author.displayName}</span>
              <span>@{quote.author.username}</span>
            </div>
            {quoteMode === "normal" && (
              <p className="line-clamp-2 text-primary/90">{quote.content}</p>
            )}
            {quotedImages.length > 0 && (
              <div className="mt-1.5 grid grid-cols-2 gap-1 max-w-[200px]">
                {quotedImages.slice(0, 4).map((src, i) => (
                  <img key={i} src={src} className="rounded-lg object-cover w-full aspect-square" alt="" />
                ))}
              </div>
            )}
            {quotedImages.length > 0 && (
              <div className="mt-1.5 flex gap-1">
                {["normal","image-only"].map(m => (
                  <button key={m} type="button" onClick={() => setQuoteMode(m as any)}
                    className={`text-[11px] px-2.5 py-1 rounded-full border transition-colors ${quoteMode === m ? "border-[var(--accent)] text-[var(--accent)]" : "border-app text-muted hover:text-primary"}`}>
                    {m === "normal" ? "通常引用" : "画像のみ"}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 投票エディタ */}
        {poll && (
          <div className="mt-2">
            <PollComposer value={poll} onChange={setPoll} onClose={() => setPoll(null)} />
          </div>
        )}

        {/* 自動保存インジケーター */}
        {savedIndicator && (
          <p className={`text-[11px] mt-1 flex items-center gap-1 ${savedIndicator === "auto" ? "text-muted" : "text-[var(--accent)]"}`}>
            <Sparkles size={11} />
            {savedIndicator === "auto" ? "下書きに自動保存" : "下書きを保存しました"}
          </p>
        )}

        {/* ===== ツールバー ===== */}
        <div className="x-composer-toolbar">
          <div className="x-composer-tools">
            {/* 画像 */}
            <ImageUploadButton images={images} setImages={setImages} className="x-tool-btn" />

            {/* 投票 — アイコン+テキストで分かりやすく */}
            {!parentId && (
              <button
                type="button"
                onClick={() => setPoll(poll ? null : { ...DEFAULT_POLL })}
                className={`x-tool-btn x-tool-poll ${poll ? "active" : ""}`}
                title={poll ? "投票を削除" : "投票を追加"}
              >
                {poll ? <X size={18} /> : <Vote size={18} />}
                <span className="x-tool-label">{poll ? "投票を削除" : "投票"}</span>
              </button>
            )}

            {/* 下書き手動保存 */}
            <button
              type="button"
              onClick={saveManualDraft}
              disabled={!content.trim() && images.length === 0 && !poll}
              className="x-tool-btn"
              title="下書きに保存"
            >
              <Save size={17} />
            </button>
          </div>

          {/* 右: 文字カウント + 投稿ボタン */}
          <div className="x-composer-send">
            {content.length > 400 && (
              <CharCountRing length={content.length} max={500} />
            )}
            <button
              onClick={submit}
              disabled={!canSubmit}
              className="x-post-btn press-scale"
            >
              {loading ? "送信中…" : parentId ? "返信" : "投稿する"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
