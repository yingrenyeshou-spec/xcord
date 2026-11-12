"use client";
// Composer: X (Twitter) に近い横並びアバター+入力エリアのレイアウト。
// - アバターが左、テキストエリアが右(Xと同じ構造)
// - ツールバーは入力欄の下に横並び
// - 投票ボタンはラベル付きで視認性向上
// - 公開範囲は「全員」ピルとして控えめに表示
// - 自動下書き(8秒ごと差分保存)継続
import { useEffect, useMemo, useRef, useState } from "react";
import { Vote, Sparkles, Save, X, FileText } from "lucide-react";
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
import { getAttachmentKind, getAttachmentFileName } from "@/lib/attachments";
import { type AttachmentMeta } from "@/lib/videoLimits";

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
  // P1-2: 添付の動画メタデータ (アップロード時の事前チェックで取得)。
  // 投稿作成時に attachmentMeta としてサーバーへ送る。画像を外したら対応する
  // メタデータも一緒になくす (removeImage を参照)。
  const [attachmentMeta, setAttachmentMeta] = useState<AttachmentMeta[]>([]);
  const [videoWarning, setVideoWarning] = useState<string | null>(null);
  const [visibility, setVisibility] = useState<Visibility>(defaultVisibility);
  const [poll, setPoll] = useState<PollComposerValue | null>(null);
  const [quoteMode, setQuoteMode] = useState<"normal" | "image-only">("normal");
  const [loading, setLoading] = useState(false);
  const [savedIndicator, setSavedIndicator] = useState<null | "auto" | "manual">(null);
  const [consumeDraftId, setConsumeDraftId] = useState<string | null>(null);
  const [quoteDraft, setQuoteDraft] = useState<QuoteTarget | null>(quote ?? null);
  const activeQuote = quoteDraft;
  const [focused, setFocused] = useState(false);
  const autoDraftIdRef = useRef<string | null>(null);
  const lastSavedRef = useRef<string>("");
  const submittingRef = useRef(false);

  useEffect(() => {
    setQuoteDraft(quote ?? null);
  }, [quote?.id]);

  const quotedImages = useMemo(() => {
    if (!activeQuote) return [] as string[];
    return activeQuote.images?.length ? activeQuote.images : (activeQuote.imageUrl ? [activeQuote.imageUrl] : []);
  }, [activeQuote]);

  const canSubmit =
    !loading &&
    content.length <= 500 &&
    (content.trim().length > 0 || images.length > 0 || !!activeQuote || !!poll);

  // --------- 自動下書き ---------
  useEffect(() => {
    const snapshot = JSON.stringify({ content, images, visibility, poll, quoteMode, quoteId: activeQuote?.id ?? null, parentId: parentId ?? null });
    if (snapshot === lastSavedRef.current) return;
    if (!content.trim() && images.length === 0 && !poll && !activeQuote) return;
    const t = window.setTimeout(async () => {
      try {
        const res = await fetch("/api/drafts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content, images, visibility, quotePostId: activeQuote?.id || null, quoteMode: activeQuote ? quoteMode : "none", replyToId: parentId || null, pollDraft: poll, isAuto: true }),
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
  }, [content, images, visibility, poll, quoteMode, activeQuote?.id, parentId]);

  const saveManualDraft = async () => {
    if (!content.trim() && images.length === 0 && !poll && !activeQuote) return;
    const res = await fetch("/api/drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, images, visibility, quotePostId: activeQuote?.id || null, quoteMode: activeQuote ? quoteMode : "none", replyToId: parentId || null, pollDraft: poll, isAuto: false }),
    });
    if (res.ok) { setSavedIndicator("manual"); window.setTimeout(() => setSavedIndicator(null), 1500); }
  };

  const restoreDraft = async (d: DraftRecord) => {
    setContent(d.content || "");
    setImages(d.images || []);
    setVisibility((d.visibility as Visibility) || "public");
    setQuoteMode(d.quoteMode === "image-only" ? "image-only" : "normal");
    setPoll(d.pollDraft && d.pollDraft.options ? d.pollDraft as PollComposerValue : null);
    setConsumeDraftId(d.id);
    if (d.quotePostId) {
      try {
        const res = await fetch(`/api/posts?scope=ids&ids=${encodeURIComponent(d.quotePostId)}`);
        const rows = await res.json();
        const p = Array.isArray(rows) ? rows[0] : null;
        if (res.ok && p) {
          setQuoteDraft({
            id: p.id,
            content: p.content || "",
            images: p.images || (p.imageUrl ? [p.imageUrl] : []),
            imageUrl: p.imageUrl,
            author: {
              username: p.author?.username || "",
              displayName: p.author?.displayName || "ユーザー",
              avatarUrl: p.author?.avatarUrl || null,
            },
          });
        } else {
          setQuoteDraft(null);
          alert("引用元の投稿を読み込めませんでした。公開範囲や削除状態を確認してください。");
        }
      } catch {
        setQuoteDraft(null);
        alert("引用元の投稿を読み込めませんでした。通信状態を確認してください。");
      }
    } else {
      setQuoteDraft(null);
    }
  };

  const submit = async () => {
    // React stateの反映前に連打されても二重投稿しないようrefでもロックする。
    if (!canSubmit || submittingRef.current) return;
    submittingRef.current = true;
    setLoading(true);
    try {
      const finalContent = runChatCommand(content) ?? content;
      let pollPayload: any = null;
      if (poll) {
        const cleaned = poll.options.map((s) => s.trim()).filter(Boolean);
        if (cleaned.length < 2) {
          alert("投票には選択肢が2つ以上必要です");
          return;
        }
        pollPayload = { ...poll, options: cleaned };
      }
      const res = await fetch("/api/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: finalContent, images, visibility, parentId: parentId || null, quotePostId: activeQuote?.id || null, quoteMode: activeQuote ? quoteMode : "none", poll: pollPayload, consumeDraftId: consumeDraftId || autoDraftIdRef.current, attachmentMeta: attachmentMeta.filter((m) => images.includes(m.url)) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || "投稿に失敗しました。時間をおいて再度お試しください");
        return;
      }
      setContent(""); setImages([]); setAttachmentMeta([]); setVideoWarning(null); setPoll(null); setQuoteMode("normal");
      setVisibility(defaultVisibility); setConsumeDraftId(null);
      autoDraftIdRef.current = null; lastSavedRef.current = "";
      const { _notif, ...post } = data;
      onPosted({ ...post, liked: false, reposted: false, bookmarked: false });
    } catch (error) {
      console.error("[PostComposer] submit failed", error);
      alert("通信に失敗しました。入力内容は残しているので、接続を確認して再度お試しください。");
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  };

  const placeholder = parentId
    ? "返信をポスト"
    : visibility === "close" ? "親しい友達だけに共有..."
    : visibility === "self" ? "自分だけのメモ..."
    : "いまどうしてる？";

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
            {images.map((src, i) => {
              const kind = getAttachmentKind(src);
              return (
                <div key={`${src}-${i}`} className="relative group rounded-2xl overflow-hidden min-h-16 bg-tertiary">
                  {kind === "image" ? (
                    <img src={src} className="w-full max-h-64 object-contain" alt="添付画像" />
                  ) : kind === "video" ? (
                    <video src={src} controls preload="metadata" className="w-full max-h-64 bg-black" />
                  ) : (
                    <div className="flex items-center gap-2 p-3 text-sm text-primary">
                      <FileText size={20} className="shrink-0" />
                      <span className="truncate">{getAttachmentFileName(src)}</span>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const removed = images[i];
                      setImages(prev => prev.filter((_, j) => j !== i));
                      setAttachmentMeta(prev => prev.filter((m) => m.url !== removed));
                    }}
                    className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/70 text-white flex items-center justify-center opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
                    aria-label="添付ファイルを削除"
                  >
                    <X size={14} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* 引用プレビュー */}
        {activeQuote && (
          <div className="mt-2 rounded-2xl border border-app p-3 bg-tertiary/20 text-sm">
            <div className="flex items-center gap-1.5 text-muted text-xs mb-1">
              <Avatar src={activeQuote.author.avatarUrl} name={activeQuote.author.displayName} size={16} />
              <span className="font-semibold text-primary">{activeQuote.author.displayName}</span>
              <span>@{activeQuote.author.username}</span>
            </div>
            {quoteMode === "normal" && (
              <p className="line-clamp-2 text-primary/90">{activeQuote.content}</p>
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
            <ImageUploadButton
              images={images}
              setImages={setImages}
              className="x-tool-btn"
              onMeta={(meta) => setAttachmentMeta((prev) => [...prev, ...meta])}
              onVideoWarning={(w) => setVideoWarning(w)}
            />
            {videoWarning && <span className="text-[11px] text-amber-300 self-center px-1">{videoWarning}</span>}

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
