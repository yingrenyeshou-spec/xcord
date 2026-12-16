"use client";
// 保存済みの下書き一覧を開き、選んで復元 / 削除するメニュー。
// PostComposer のヘッダに配置し、バッジで下書き件数を表示する。
import { useEffect, useRef, useState } from "react";
import { FileText, Trash2, RefreshCw, ChevronDown, Save } from "lucide-react";
import { formatClockTime } from "@/lib/utils";

export type DraftRecord = {
  id: string;
  content: string;
  images: string[];
  visibility: string;
  quotePostId: string | null;
  quoteMode: string;
  replyToId: string | null;
  pollDraft: any;
  isAuto: boolean;
  updatedAt: string;
  createdAt: string;
};

export default function DraftsMenu({
  onRestore,
  // 2026-11-27 AI-UI 第3波 B-C02: 手動保存の移行先。ツールバーから外した
  // Save ボタンの代わりに、メニュー内から保存できる。任意 props。
  onSave,
  onSaveDisabled = false,
  // 2026-12-13 連続スイープ 1941 #13: アップロード中・送信中は復元を
  // 無効化する (完了した添付が復元先へ混入するのを防ぐ)。
  restoreDisabled = false,
  compact = false,
}: {
  onRestore: (d: DraftRecord) => void;
  onSave?: () => void;
  onSaveDisabled?: boolean;
  restoreDisabled?: boolean;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [drafts, setDrafts] = useState<DraftRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  // 読み込みの競合対策: 遅れて届いた古い応答が新しい一覧 (削除後など) を
  // 上書きして消した下書きが復活しないよう、最新の要求だけ反映する。
  const loadSeqRef = useRef(0);
  const deletingIdsRef = useRef<Set<string>>(new Set());

  // 2026-11-24 19:41 #16: 通信失敗時に未処理の reject になっていた
  // (try/finally のみで catch が無く、useEffect／onClick から漏れていた)。
  // 401等の非配列レスポンスでも drafts を壊さず、エラー表示を出す。
  const load = async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const res = await fetch("/api/drafts");
      const data = await res.json();
      if (seq !== loadSeqRef.current) return;
      if (Array.isArray(data)) {
        setDrafts(data);
        setLoadError(false);
      } else {
        setLoadError(true);
      }
    } catch {
      if (seq === loadSeqRef.current) setLoadError(true);
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  };

  // 外側クリック / Escape で閉じる。Escape はモーダル側へ伝播させない
  // (メニューだけ閉じるつもりが投稿モーダルごと閉じないため)。
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    load();
    const t = setInterval(load, 60_000); // 別タブでの更新を軽く同期 (15秒→60秒)
    return () => clearInterval(t);
  }, []);

  const remove = async (id: string) => {
    if (deletingIdsRef.current.has(id)) return;
    // 2026-11-23 日次 #12: 1クリックで即削除だったため、確認を挟む
    // (削除した下書きの復元手段はない)。
    if (!window.confirm("この下書きを削除しますか？")) return;
    deletingIdsRef.current.add(id);
    // 2026-11-23 0341 #22: 楽観削除の失敗時は行を戻して知らせる
    // (従来はレスポンスを見ず、失敗しても消えたままに見えた)。
    const target = drafts.find((d) => d.id === id);
    setDrafts((prev) => prev.filter((d) => d.id !== id));
    // 削除中の一覧再取得でこの行が復活しないよう、進行中の読み込みを無効化する。
    loadSeqRef.current += 1;
    try {
      const res = await fetch(`/api/drafts/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("delete failed");
      // コンポーザー側の保存済み扱い (autoDraftId / consumeDraftId) を解く。
      window.dispatchEvent(new CustomEvent("app:draft-deleted", { detail: { id } }));
    } catch {
      if (target) setDrafts((prev) => [target, ...prev]);
      alert("下書きの削除に失敗しました。通信状態を確認してください");
    } finally {
      deletingIdsRef.current.delete(id);
    }
  };

  const manualCount = drafts.filter((d) => !d.isAuto).length;
  const autoDraft = drafts.find((d) => d.isAuto);

  return (
    <div className="relative inline-block" ref={rootRef}>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); if (!open) load(); }}
        className="inline-flex items-center gap-1.5 rounded-full border border-app px-3 py-1.5 text-xs font-medium hover:bg-tertiary transition-colors"
        title="保存済みの下書きを開く"
      >
        <FileText size={13} />
        下書き
        {manualCount > 0 && (
          <span className="ml-0.5 rounded-full bg-[var(--accent)] text-white px-1.5 py-[1px] text-[11px] tabular-nums font-bold">
            {manualCount}
          </span>
        )}
        <ChevronDown size={12} className="opacity-60" />
      </button>
      {open && (
        <div className="absolute left-0 top-full mt-2 w-80 max-w-[85vw] rounded-2xl border border-app bg-secondary shadow-2xl overflow-hidden z-50 flex flex-col max-h-[70dvh]">
          <div className="px-3 py-2 text-[11px] font-bold text-muted uppercase tracking-wider border-b border-app flex items-center">
            <span>保存済み下書き</span>
            <button type="button" onClick={load} className="ml-auto icon-action icon-action-round text-muted hover:text-primary" title="更新">
              <RefreshCw size={12} />
            </button>
          </div>
          {onSave && (
            <button
              type="button"
              onClick={() => { onSave(); setOpen(false); }}
              disabled={onSaveDisabled}
              className="w-full flex items-center gap-2 px-3 py-2.5 text-xs font-medium text-primary hover:bg-tertiary transition-colors disabled:opacity-50 border-b border-app"
            >
              <Save size={13} />
              下書きに保存
            </button>
          )}
          <div className="max-h-80 min-h-0 overflow-y-auto overscroll-contain">
            {loading && <div className="px-3 py-4 text-xs text-muted">読み込み中...</div>}
            {!loading && loadError && (
              <div className="px-3 py-4 text-xs text-muted">下書きを読み込めませんでした。通信を確認してもう一度お試しください。</div>
            )}
            {!loading && !loadError && drafts.length === 0 && (
              <div className="px-3 py-4 text-xs text-muted">保存された下書きはまだありません。</div>
            )}
            {autoDraft && (
              <div className="border-b border-app/60 bg-tertiary/30 flex items-start gap-2 px-3 py-2.5">
                <button
                  type="button"
                  disabled={restoreDisabled}
                  title={restoreDisabled ? "アップロード中・送信中は復元できません" : undefined}
                  onClick={() => { onRestore(autoDraft); setOpen(false); }}
                  className="flex-1 text-left min-w-0 disabled:opacity-50"
                >
                  <div className="text-[11px] text-[var(--accent)] font-bold mb-0.5">自動保存された下書き</div>
                  <div className="text-xs text-primary line-clamp-2 whitespace-pre-wrap break-words">
                    {autoDraft.content || <span className="text-muted italic">(本文なし)</span>}
                  </div>
                  <div className="mt-1 text-[11px] text-muted flex items-center gap-2 flex-wrap">
                    {formatClockTime(autoDraft.updatedAt, true)}
                    {/* 2026-11-28 0341 #11: 自動下書き行にも手動行と同じ
                        画像／投票バッジを出す (従来は本文＋時刻だけで、
                        画像・投票付きか分からなかった)。 */}
                    {autoDraft.images?.length > 0 && <span className="text-[11px]">🖼 {autoDraft.images.length}</span>}
                    {autoDraft.pollDraft && <span className="text-[11px]">📊 投票</span>}
                  </div>
                </button>
                {/* 2026-12-04 1141 #9: 自動下書き行にも手動行と同じ削除ボタン
                    (同じ remove: 確認ダイアログ＋楽観削除＋失敗時復元)。 */}
                <button
                  type="button"
                  onClick={() => remove(autoDraft.id)}
                  className="icon-action icon-action-round text-muted hover:text-red-400"
                  title="この下書きを削除"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            )}
            {drafts.filter((d) => !d.isAuto).map((d) => (
              <div key={d.id} className="border-b border-app/40 last:border-b-0 flex items-start gap-2 px-3 py-2.5 hover:bg-tertiary transition-colors">
                <button
                  type="button"
                  disabled={restoreDisabled}
                  title={restoreDisabled ? "アップロード中・送信中は復元できません" : undefined}
                  onClick={() => { onRestore(d); setOpen(false); }}
                  className="flex-1 text-left min-w-0 disabled:opacity-50"
                >
                  <div className="text-xs text-primary line-clamp-2 whitespace-pre-wrap break-words">
                    {d.content || <span className="text-muted italic">(本文なし)</span>}
                  </div>
                  <div className="mt-1 text-[11px] text-muted flex items-center gap-2 flex-wrap">
                    {formatClockTime(d.updatedAt, true)}
                    {d.images?.length > 0 && <span className="text-[11px]">🖼 {d.images.length}</span>}
                    {d.pollDraft && <span className="text-[11px]">📊 投票</span>}
                    {d.visibility === "close" && <span className="text-[11px] text-[#4CC38A]">親しい友達</span>}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => remove(d.id)}
                  className="icon-action icon-action-round text-muted hover:text-red-400"
                  title="この下書きを削除"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
