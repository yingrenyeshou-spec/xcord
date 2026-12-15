"use client";
import { swrRequestUrl } from "@/lib/swrUrl";
import { useRef, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import Avatar from "@/components/Avatar";
import { useSession } from "next-auth/react";

// 2026-11-29 連続スイープ 0741 #7（1541 巡で対応）: 失敗時に throw する strictFetcher にする。
// 従来は {error} が data 扱いになり、読込失敗時に無言の空白になった。
// ブロック一覧 (settings/blocked) と同じ形に統一する。
const fetcher = async (key: string | readonly unknown[]) => {
  const r = await fetch(swrRequestUrl(key));
  if (!r.ok) throw new Error(`読み込みに失敗しました (${r.status})`);
  return r.json();
};

// ミュート中のユーザー一覧。ブロック一覧 (settings/blocked) と同じ
// /api/me/blocks を使い、ミュート側だけを表示する。
export default function MutedPage() {
  // 2026-12-09 連続スイープ 0741 #5: 429 時に無限リトライしないよう
  // shouldRetryOnError: false を付ける (lists/page.tsx と同じ方式)。
  // 2026-12-13 連続スイープ 2341 #1: SWR キーに閲覧者 ID を含める。
  const { data: session, status: sessionStatus } = useSession();
  const viewerId = (session?.user as any)?.id as string | undefined;
  const { data, error, mutate, isLoading: swrLoading } = useSWR(
    viewerId ? ["/api/me/blocks", viewerId] : null,
    fetcher,
    { shouldRetryOnError: false, dedupingInterval: 0 }
  );
  const isLoading = sessionStatus === "loading" || swrLoading;
  // B2 (2026-11-18 23:41): ミュート API はトグル式のため、解除の連打で
  // 解除→再ミュートと反転する。送信中のユーザー名を保持しガードする。
  // 2026-12-13 連続スイープ 1541 K4: blocked と同じ行単位 Set にする
  // （単一値だと他行の完了が実行中行のガードを外した）。
  const [busyUsers, setBusyUsers] = useState<Set<string>>(new Set());
  // 2026-12-10 日次 #17: 解除失敗は window.alert() ではなく、親しい友達
  // ページの removeError と同じくインラインのエラー行＋再試行ボタンにする。
  const [unmuteError, setUnmuteError] = useState<{ username: string; message: string } | null>(null);

  // 2026-12-09 連続スイープ 0741 #2: ミュート側にカーソル式「もっと見る」
  // を付ける (DevicesTab・settings/blocked と同じ方式)。
  // 注意: /api/me/blocks はユーザー情報だけを返し、ミュート行の
  // createdAt を含まないため、カーソルは items から作らず
  // サーバー返却の muteNextCursor／muteNextCursorId を使う。
  const [extraMuted, setExtraMuted] = useState<any[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const [extraHasMore, setExtraHasMore] = useState<boolean | null>(null);
  const muteCursorRef = useRef<{ cursor: string | null; cursorId: string | null } | null>(null);
  // K4: 世代トークン。解除で読み直す前に飛行していた「もっと見る」の
  // 応答が解除済み行を復活させない（blocked と同じ方式）。
  const muteGenRef = useRef(0);

  const muted: any[] = data?.muted ?? [];
  const allMuted = [...muted, ...extraMuted.filter((u: any) => !muted.some((q: any) => q.id === u.id))];
  const muteHasMore = extraHasMore ?? !!data?.muteHasMore;
  const muteCursor = muteCursorRef.current?.cursor ?? data?.muteNextCursor ?? null;
  const muteCursorId = muteCursorRef.current?.cursorId ?? data?.muteNextCursorId ?? null;

  const loadMoreMuted = async () => {
    if (loadingMore || !muteHasMore || !muteCursor) return;
    const gen = muteGenRef.current;
    setLoadingMore(true);
    setMoreError(false);
    try {
      const q = new URLSearchParams({ muteCursor, ...(muteCursorId ? { muteCursorId } : {}) });
      const page = await fetcher(`/api/me/blocks?${q.toString()}`);
      if (gen !== muteGenRef.current) return;
      const list = Array.isArray(page?.muted) ? page.muted : [];
      setExtraMuted((prev) => {
        const existing = new Set([...muted, ...prev].map((u: any) => u.id));
        return [...prev, ...list.filter((u: any) => !existing.has(u.id))];
      });
      if (page?.muteHasMore && page?.muteNextCursor) {
        muteCursorRef.current = { cursor: page.muteNextCursor, cursorId: page.muteNextCursorId ?? null };
        setExtraHasMore(true);
      } else {
        muteCursorRef.current = null;
        setExtraHasMore(false);
      }
    } catch {
      if (gen === muteGenRef.current) setMoreError(true);
    } finally {
      if (gen === muteGenRef.current) setLoadingMore(false);
    }
  };

  const unmute = async (username: string) => {
    if (busyUsers.has(username)) return;
    setBusyUsers((prev) => new Set(prev).add(username));
    setUnmuteError(null);
    try {
      // 2026-12-09 連続スイープ 0741 #2: 送信前の fresh チェックをやめる。
      // action:"unmute" は解除専用で冪等 (既に解除済みなら何もしない) のため
      // トグル誤爆の心配がない。従来のチェックは先頭 200 件しか見ないため、
      // 2 ページ目以降のユーザーの解除を誤ってスキップしていた。
      const res = await fetch(`/api/users/${username}/mute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "unmute" }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        // DevicesTab の logout と同じく追加ページも取り直す
        // (解除済み行が追加ページに残らないよう)。K4: 世代を進めて
        // 飛行中の「もっと見る」応答を破棄する。
        muteGenRef.current++;
        setExtraMuted([]);
        muteCursorRef.current = null;
        setExtraHasMore(null);
        setLoadingMore(false);
        // 2026-12-13 連続スイープ 2341 #13: 再取得完了まで busy を保持する。
        await mutate().catch(() => {});
      }
      else setUnmuteError({ username, message: data.error || "ミュートの変更に失敗しました" });
      // 2026-12-10 日次 #17: catch 時も alert ではなくインライン表示にする。
      // 従来は POST の fetch throw 時に busy が戻るだけで、無言失敗し行も残った。
    } catch {
      setUnmuteError({ username, message: "ミュートの解除に失敗しました。通信を確認してもう一度お試しください" });
    } finally {
      setBusyUsers((prev) => { const next = new Set(prev); next.delete(username); return next; });
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-5xl mx-auto w-full space-y-6">
      <div>
        <Link href="/settings" className="text-sm accent hover:underline">← 設定に戻る</Link>
      </div>
      {error && (
        <div className="card text-sm text-red-400 p-4">
          一覧の読み込みに失敗しました <button onClick={() => mutate()} className="underline">再試行</button>
        </div>
      )}
      <div>
        <h2 className="text-lg font-bold mb-2">ミュート中のユーザー</h2>
        <div className="card divide-y divide-app">
          {/* 2026-11-29 連続スイープ 1541 #32: 読込中は「読み込み中…」を出す
              (blocked ページと同じ。従来は空のカードだけだった)。 */}
          {isLoading && <div className="text-muted text-sm py-2">読み込み中…</div>}
          {!isLoading && allMuted.length === 0 && <div className="text-muted text-sm py-2">なし</div>}
          {allMuted.map((u: any) => (
            <div key={u.id} className="flex items-center justify-between py-2">
              <Link href={`/profile/${u.username}`} className="flex items-center gap-2">
                <Avatar src={u.avatarUrl} name={u.displayName} size={32} />
                <span>@{u.username}</span>
              </Link>
              <button onClick={() => unmute(u.username)} disabled={busyUsers.has(u.username)} className="btn-ghost text-sm border border-app disabled:opacity-50">解除</button>
            </div>
          ))}
          {moreError && <div className="text-sm text-red-400 py-2">追加の読み込みに失敗しました<button onClick={() => loadMoreMuted()} className="underline ml-2">再試行</button></div>}
          {unmuteError && <div className="text-sm text-red-400 py-2">{unmuteError.message}<button onClick={() => unmute(unmuteError.username)} className="underline ml-2">再試行</button></div>}
          {muteHasMore && (
            <button onClick={() => loadMoreMuted()} disabled={loadingMore} className="text-sm accent disabled:opacity-50 py-2">
              {loadingMore ? "読み込み中…" : "もっと見る"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
