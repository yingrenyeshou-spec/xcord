"use client";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { Plus, Trash2, Play } from "lucide-react";
import StoryViewerModal from "@/components/StoryViewerModal";
import {isAllowedPostImageUrl, optimizedImageUrl} from "@/lib/imagekitUrl";

// 2026-11-23 設定班 2341 #3: !r.ok 時に throw する strict fetcher。
// 従来は 401/500 時に {error} を返して highlights が undefined のまま
// 「読み込み中...」で固まっていた。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`読み込みに失敗しました (${r.status})`);
  return r.json();
};

// P2-3: プロフィールのハイライト行。
// 丸いカバー + タイトルを並べ、タップで StoryViewerModal を開く。
// 閲覧者に見られるストーリーだけが API から返ってくる (見られるものが無い
// ハイライト自体も返ってこない)。自分のプロフィールでは作成・削除もできる。
export default function HighlightsSection({ user, isMe }: { user: any; isMe: boolean }) {
  const { data: highlights, error: highlightsError, mutate } = useSWR(
    user?.id ? `/api/highlights?userId=${user.id}` : null,
    fetcher,
    { shouldRetryOnError: false }
  );
  const [viewing, setViewing] = useState<any | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  // 2026-11-29 連続スイープ 1541 #33: 削除中のハイライト id (連打ガード)。
  // 2026-12-12 連続スイープ 2341 #24: 行単位の集合にする。
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const { data: mineData, error: mineError, mutate: mutateMine } = useSWR(showForm && isMe ? "/api/stories/mine" : null, fetcher, { shouldRetryOnError: false });
  // 2026-12-09 連続スイープ 1541 #7: /api/stories/mine は {items, hasMore,
  // nextCursor, nextCursorId} を返す。旧形式 (配列) も読める。
  const mine: any[] = Array.isArray(mineData) ? mineData : (mineData?.items ?? []);
  const [extraMine, setExtraMine] = useState<any[]>([]);
  const [loadingMoreMine, setLoadingMoreMine] = useState(false);
  const [hasMoreMine, setHasMoreMine] = useState(false);
  const [moreMineError, setMoreMineError] = useState<string | null>(null);
  const loadMineGenRef = useRef(0);
  // 2026-12-12 連続スイープ 2341 #24: ユーザー切替でモーダル・フォーム・
  // 追加ページをリセットする。従来は旧ユーザーのハイライトモーダルが
  // 新ユーザーの名前で開いたままになった。
  useEffect(() => {
    loadMineGenRef.current++;
    setViewing(null);
    setShowForm(false);
    setTitle("");
    setSelected(new Set());
    setError(null);
    setExtraMine([]);
    setHasMoreMine(false);
    setLoadingMoreMine(false);
  }, [user?.id]);
  useEffect(() => {
    if (mineData) setHasMoreMine(Array.isArray(mineData) ? false : !!mineData.hasMore);
  }, [mineData]);
  const loadMoreMine = async () => {
    if (loadingMoreMine || !hasMoreMine) return;
    const gen = loadMineGenRef.current;
    const all = [...mine, ...extraMine];
    const last = all[all.length - 1];
    if (!last?.createdAt) return;
    setLoadingMoreMine(true);
    setMoreMineError(null);
    try {
      const data = await fetcher(`/api/stories/mine?cursor=${encodeURIComponent(last.createdAt)}&cursorId=${encodeURIComponent(last.id)}`);
      if (gen !== loadMineGenRef.current) return;
      const list = Array.isArray(data) ? data : (data?.items ?? []);
      setExtraMine((prev) => {
        const existing = new Set([...mine, ...prev].map((s: any) => s.id));
        return [...prev, ...list.filter((s: any) => !existing.has(s.id))];
      });
      setHasMoreMine(Array.isArray(data) ? false : !!data.hasMore);
    } catch {
      if (gen === loadMineGenRef.current) setMoreMineError("追加の読み込みに失敗しました");
    } finally {
      if (gen === loadMineGenRef.current) setLoadingMoreMine(false);
    }
  };

  // 2026-12-10 連続スイープ 0741 #7: フォームを閉じるときにタイトル・
  // 選択・エラーもリセットする。従来は開閉だけで、閉じて再度開くと
  // 前回の選択（最大50件）が残ったままになり、意図しないストーリー
  // 入りのハイライトを誤作成する恐れがあった。
  // 2026-12-10 連続スイープ 1541 #7: 追加ページ分のストーリーもリセットする。
  // 従来は extraMine / hasMoreMine が残り、再度開くと前回の追加ページが並んだ。
  const toggleForm = () => {
    if (showForm) {
      loadMineGenRef.current++;
      setTitle("");
      setSelected(new Set());
      setError(null);
      setExtraMine([]);
      setHasMoreMine(false);
      setLoadingMoreMine(false);
    }
    setShowForm((v) => !v);
  };

  const toggleSelect = (id: string) => {
    // 2026-11-30 連続スイープ 2341 #22: 50 件上限（highlightCreateSchema
    // と同じ）。従来は上限チェックがなく、51 件以上選ぶと送信後に
    // サーバーで失敗した。
    if (!selected.has(id) && selected.size >= 50) {
      setError("ハイライトは1つあたり50件までです");
      return;
    }
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // #43: 現在のプロフィール所有者 id（応答適用時の世代チェック用）。
  const ownerIdRef = useRef(user?.id);
  ownerIdRef.current = user?.id;
  const formRef = useRef({ title, selected });
  formRef.current = { title, selected };
  const createHighlight = async () => {
    const t = title.trim();
    if (!t || selected.size === 0 || busy) return;
    // 2026-12-13 連続スイープ 1541 #43: 送信値と所有者を控える。
    const sentTitle = title;
    const sentSelected = new Set(selected);
    const ownerAtStart = user?.id;
    // 2026-11-30 連続スイープ 2341 #22: 念のため送信前にも上限を守る。
    if (selected.size > 50) {
      setError("ハイライトは1つあたり50件までです");
      return;
    }
    setBusy(true);
    setError(null);
    // 2026-11-23 設定班 2341 #3: try/finally 化し、通信失敗でも
    // 作成ボタンが押せる状態に戻るようにする。
    try {
      const res = await fetch("/api/highlights", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: t, storyIds: Array.from(sentSelected) }),
      });
      const data = await res.json().catch(() => ({}));
      // #43: ユーザー切替中の応答を新ユーザーに適用しない。
      if (ownerIdRef.current !== ownerAtStart) return;
      if (!res.ok) {
        setError(data.error || "作成に失敗しました");
        return;
      }
      // #43: 送信中に編集した項目は消さず、フォームも閉じない。
      const cur = formRef.current;
      const selectedSame = cur.selected.size === sentSelected.size && Array.from(cur.selected).every((id) => sentSelected.has(id));
      if (cur.title === sentTitle) setTitle("");
      if (selectedSame) setSelected(new Set());
      if (cur.title === sentTitle && selectedSame) setShowForm(false);
      // 2026-12-10 連続スイープ 2341 #2: 作成成功時も追加ページ分を
      // リセットする。従来は toggleForm の閉じる操作にしかリセットが
      // 無く、作成成功で閉じた場合は次回開いたときに古い追加ページが並んだ。
      loadMineGenRef.current++;
      setExtraMine([]);
      setHasMoreMine(false);
      setLoadingMoreMine(false);
      await mutate();
    } catch {
      if (ownerIdRef.current === ownerAtStart) setError("通信に失敗しました。もう一度お試しください");
    } finally {
      setBusy(false);
    }
  };

  const deleteHighlight = async (id: string, hTitle: string) => {
    // 2026-11-29 連続スイープ 1541 #33: createHighlight と同じ try/catch +
    // busy ガードを付ける。従来は fetch(DELETE) を素で await し、通信失敗は
    // 未処理 reject でエラー表示なし、ダブルクリックで 2 回目の DELETE が
    // 404 になり削除成功後に「削除に失敗しました」が出た。
    if (deletingIds.has(id)) return;
    if (!confirm(`ハイライト「${hTitle}」を削除しますか? 中のストーリー本体は消えません。`)) return;
    setDeletingIds((prev) => new Set(prev).add(id));
    setError(null);
    try {
      const res = await fetch(`/api/highlights/${id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "削除に失敗しました");
        return;
      }
      await mutate();
    } catch {
      setError("通信に失敗しました。もう一度お試しください");
    } finally {
      setDeletingIds((prev) => { const next = new Set(prev); next.delete(id); return next; });
    }
  };

  const coverOf = (h: any) => {
    if (!h.items?.length) return null;
    const cover = h.items.find((it: any) => it.id === h.coverStoryId) || h.items[0];
    // #19: posterUrl も描画時に allowlist を通す (旧行の任意ホスト対策)。
    if (cover.mediaType === "video") return { kind: "video" as const, url: cover.posterUrl && isAllowedPostImageUrl(cover.posterUrl) ? cover.posterUrl : null };
    // C1 (2026-11-19): 修正前に保存された外部ホストのストーリー画像はカバーに表示しない。
    return { kind: "image" as const, url: isAllowedPostImageUrl(cover.mediaUrl) ? cover.mediaUrl : null };
  };

  return (
    <section className="border-t border-app mt-5 pt-4">
      <div className="flex items-center justify-between px-1 mb-3">
        <h2 className="font-bold">ハイライト</h2>
        {isMe && (
          <button onClick={toggleForm} className="text-sm text-[var(--accent)] hover:underline">
            {showForm ? "閉じる" : "+ 新しいハイライト"}
          </button>
        )}
      </div>

      {error && !showForm && <div className="text-sm text-red-400 px-1 mb-2">{error}</div>}

      {showForm && isMe && (
        <div className="mb-4 px-1 space-y-3">
          <input
            className="input w-full"
            placeholder="ハイライトのタイトル (例: 旅行)"
            value={title}
            disabled={busy}
            maxLength={30}
            onChange={(e) => setTitle(e.target.value)}
          />
          {!mineData && !mineError && <div className="text-sm text-muted">ストーリーを読み込んでいます...</div>}
          {mineError && <div className="text-sm text-red-400">ストーリーの読み込みに失敗しました<button className="underline ml-2" onClick={() => mutateMine()}>再読み込み</button></div>}
          {mine?.length === 0 && extraMine.length === 0 && <div className="text-sm text-muted">ストーリーがまだありません</div>}
          <div className="flex gap-2 overflow-x-auto pb-1">
            {[...mine, ...extraMine.filter((s: any) => !mine.some((q: any) => q.id === s.id))].map((s: any) => {
              const isSelected = selected.has(s.id);
              return (
                <button
                  key={s.id}
                  onClick={() => toggleSelect(s.id)}
                  disabled={busy || (!isSelected && selected.size >= 50)}
                  className={`relative w-16 h-16 rounded-2xl overflow-hidden shrink-0 border-2 disabled:opacity-50 ${isSelected ? "border-[var(--accent)]" : "border-transparent"}`}
                  title={s.expired ? "期限切れのストーリー" : "公開中のストーリー"}
                >
                  {s.mediaType === "video" ? (
                    <span className="w-full h-full bg-tertiary flex items-center justify-center text-muted"><Play size={18} /></span>
                  ) : s.mediaUrl && isAllowedPostImageUrl(s.mediaUrl) ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img loading="lazy" src={optimizedImageUrl(s.mediaUrl, 128)} className="w-full h-full object-cover" alt="" />
                  ) : (
                    <span className="w-full h-full flex items-center justify-center text-xs p-1" style={{ background: s.bgColor || undefined }}>{s.caption || "テキスト"}</span>
                  )}
                  {s.expired && <span className="absolute bottom-0 inset-x-0 text-[11px] text-center bg-black/60 text-white">期限切れ</span>}
                  {isSelected && <span className="absolute top-1 right-1 w-4 h-4 rounded-full accent-bg text-white text-[11px] flex items-center justify-center">✓</span>}
                </button>
              );
            })}
          </div>
          {moreMineError && <div className="text-sm text-red-400">{moreMineError}</div>}
          {hasMoreMine && (
            <button onClick={loadMoreMine} disabled={loadingMoreMine} className="text-sm text-muted hover:text-primary disabled:opacity-50">
              {loadingMoreMine ? "読み込み中…" : "古いストーリーをもっと見る"}
            </button>
          )}
          {error && <div className="text-sm text-red-400">{error}</div>}
          {/* 2026-11-30 連続スイープ 2341 #22: 上限到達時はその旨を表示する。 */}
          {selected.size >= 50 && <div className="text-xs text-muted">50件までです。これ以上は選択できません</div>}
          <button onClick={createHighlight} disabled={busy || !title.trim() || selected.size === 0} className="btn disabled:opacity-50">
            ハイライトを作成 ({selected.size}件)
          </button>
        </div>
      )}

      {!highlights && !highlightsError && <div className="text-sm text-muted px-1">読み込み中...</div>}
      {highlightsError && <div className="text-sm text-red-400 px-1">ハイライトの読み込みに失敗しました<button className="underline ml-2" onClick={() => mutate()}>再読み込み</button></div>}
      {highlights?.length === 0 && <div className="text-sm text-muted px-1">まだハイライトがありません。</div>}
      <div className="flex gap-4 overflow-x-auto pb-1 px-1">
        {highlights?.map((h: any) => {
          const cover = coverOf(h);
          return (
            <div key={h.id} className="relative shrink-0 w-[72px] text-center">
              <button
                onClick={() => setViewing(h)}
                className="w-16 h-16 rounded-full overflow-hidden border-2 border-[var(--accent)] mx-auto block bg-tertiary"
                title={h.title}
              >
                {cover?.kind === "image" && cover.url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img loading="lazy" src={optimizedImageUrl(cover.url, 128)} className="w-full h-full object-cover" alt="" />
                ) : (
                  <span className="w-full h-full flex items-center justify-center text-muted"><Play size={18} /></span>
                )}
              </button>
              <div className="text-xs mt-1 truncate">{h.title}</div>
              <div className="text-[11px] text-muted">{h.visibleCount}件</div>
              {isMe && (
                <button
                  onClick={() => deleteHighlight(h.id, h.title)}
                  disabled={deletingIds.has(h.id)}
                  className="absolute top-0 right-0 w-5 h-5 rounded-full bg-black/70 text-white flex items-center justify-center disabled:opacity-50"
                  title="ハイライトを削除"
                  aria-label="ハイライトを削除"
                >
                  <Trash2 size={11} />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {viewing && (
        <StoryViewerModal
          groups={[{ author: { id: user.id, username: user.username, displayName: user.displayName, avatarUrl: user.avatarUrl }, items: viewing.items }]}
          startGroupIndex={0}
          onClose={() => setViewing(null)}
        />
      )}
    </section>
  );
}
