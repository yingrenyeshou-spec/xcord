"use client";
import { swrRequestUrl } from "@/lib/swrUrl";
import { useRef, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import Avatar from "@/components/Avatar";
import { useSession } from "next-auth/react";

// 2026-11-29 連続スイープ 0741 #7（1541 巡で対応）: 失敗時に throw する strictFetcher にする。
// 従来は {error} が data 扱いになり、読込失敗時に無言の空白になった。
// 他のカード（MutedWordsManager 等）と同じ形に統一する。
const fetcher = async (key: string | readonly unknown[]) => {
  const r = await fetch(swrRequestUrl(key));
  if (!r.ok) throw new Error(`読み込みに失敗しました (${r.status})`);
  return r.json();
};

// ブロック中/ミュート中の一覧管理ページ
export default function BlockedMutedPage() {
  // 2026-12-09 連続スイープ 0741 #5: 429 時に無限リトライしないよう
  // shouldRetryOnError: false を付ける (lists/page.tsx と同じ方式)。
  // 2026-12-13 連続スイープ 2341 #1: SWR キーに閲覧者 ID を含め、
  // 切替直後に旧アカウントの一覧を表示・操作させない。
  const { data: session, status: sessionStatus } = useSession();
  const viewerId = (session?.user as any)?.id as string | undefined;
  const { data, error, mutate, isLoading: swrLoading } = useSWR(
    viewerId ? ["/api/me/blocks", viewerId] : null,
    fetcher,
    { shouldRetryOnError: false, dedupingInterval: 0 }
  );
  const isLoading = sessionStatus === "loading" || swrLoading;
  // 2026-11-30 連続スイープ 2341 #30: 操作単位の busy キー
  // (`block:${username}` / `mute:${username}`)。従来は busyUser を
  // 共有し、同じユーザーのブロック解除とミュート解除が互いに
  // 黙って捨てられた。
  // 2026-12-12 連続スイープ 2341 #24: 操作単位の集合にする (単一値共有
  // だと他行の完了が実行中行のガードを外す)。
  const [busyKeys, setBusyKeys] = useState<Set<string>>(new Set());
  // 2026-12-10 日次 #17: 解除失敗は window.alert() ではなく、親しい友達
  // ページの removeError と同じくインラインのエラー行＋再試行ボタンにする。
  const [blockError, setBlockError] = useState<{ username: string; message: string } | null>(null);
  const [muteError, setMuteError] = useState<{ username: string; message: string } | null>(null);

  // 2026-12-09 連続スイープ 0741 #2: ブロック／ミュートそれぞれに
  // カーソル式「もっと見る」を付ける (DevicesTab と同じ方式)。
  // API は { blocked, muted, hasMore, nextCursor, nextCursorId,
  // muteHasMore, muteNextCursor, muteNextCursorId } を返す。
  // 注意: /api/me/blocks はユーザー情報だけを返し、ブロック行の
  // createdAt を含まないため、カーソルは items から作らず
  // サーバー返却の nextCursor／nextCursorId を使う。
  const [extraBlocked, setExtraBlocked] = useState<any[]>([]);
  const [extraMuted, setExtraMuted] = useState<any[]>([]);
  const [loadingMoreBlocked, setLoadingMoreBlocked] = useState(false);
  const [loadingMoreMuted, setLoadingMoreMuted] = useState(false);
  const [moreBlockedError, setMoreBlockedError] = useState(false);
  const [moreMutedError, setMoreMutedError] = useState(false);
  const [extraBlockHasMore, setExtraBlockHasMore] = useState<boolean | null>(null);
  const [extraMuteHasMore, setExtraMuteHasMore] = useState<boolean | null>(null);
  const blockCursorRef = useRef<{ cursor: string | null; cursorId: string | null } | null>(null);
  const muteCursorRef = useRef<{ cursor: string | null; cursorId: string | null } | null>(null);

  // 2026-12-12 連続スイープ 2341 #16: 世代トークン。解除で読み直す前に
  // 飛行していた「もっと見る」の応答が解除済み行を復活させない。
  const blockGenRef = useRef(0);
  const muteGenRef = useRef(0);
  const blocked: any[] = data?.blocked ?? [];
  const muted: any[] = data?.muted ?? [];
  // 2341 #16: 境界ずれの重複は描画時に id で dedup する。
  const dedupById = (list: any[]) => {
    const seen = new Set<string>();
    return list.filter((u: any) => !seen.has(u.id) && (seen.add(u.id), true));
  };
  const allBlocked = dedupById([...blocked, ...extraBlocked]);
  const allMuted = dedupById([...muted, ...extraMuted]);
  const blockHasMore = extraBlockHasMore ?? !!data?.hasMore;
  const muteHasMore = extraMuteHasMore ?? !!data?.muteHasMore;
  const blockCursor = blockCursorRef.current?.cursor ?? data?.nextCursor ?? null;
  const blockCursorId = blockCursorRef.current?.cursorId ?? data?.nextCursorId ?? null;
  const muteCursor = muteCursorRef.current?.cursor ?? data?.muteNextCursor ?? null;
  const muteCursorId = muteCursorRef.current?.cursorId ?? data?.muteNextCursorId ?? null;

  const loadMoreBlocked = async () => {
    if (loadingMoreBlocked || !blockHasMore || !blockCursor) return;
    const gen = blockGenRef.current;
    setLoadingMoreBlocked(true);
    setMoreBlockedError(false);
    try {
      const q = new URLSearchParams({ cursor: blockCursor, ...(blockCursorId ? { cursorId: blockCursorId } : {}) });
      const page = await fetcher(`/api/me/blocks?${q.toString()}`);
      if (gen !== blockGenRef.current) return;
      const list = Array.isArray(page?.blocked) ? page.blocked : [];
      setExtraBlocked((prev) => {
        const existing = new Set([...blocked, ...prev].map((u: any) => u.id));
        return [...prev, ...list.filter((u: any) => !existing.has(u.id))];
      });
      if (page?.hasMore && page?.nextCursor) {
        blockCursorRef.current = { cursor: page.nextCursor, cursorId: page.nextCursorId ?? null };
        setExtraBlockHasMore(true);
      } else {
        blockCursorRef.current = null;
        setExtraBlockHasMore(false);
      }
    } catch {
      if (gen === blockGenRef.current) setMoreBlockedError(true);
    } finally {
      if (gen === blockGenRef.current) setLoadingMoreBlocked(false);
    }
  };
  const loadMoreMuted = async () => {
    if (loadingMoreMuted || !muteHasMore || !muteCursor) return;
    const gen = muteGenRef.current;
    setLoadingMoreMuted(true);
    setMoreMutedError(false);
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
        setExtraMuteHasMore(true);
      } else {
        muteCursorRef.current = null;
        setExtraMuteHasMore(false);
      }
    } catch {
      if (gen === muteGenRef.current) setMoreMutedError(true);
    } finally {
      if (gen === muteGenRef.current) setLoadingMoreMuted(false);
    }
  };

  const unblock = async (username: string) => {
    if (busyKeys.has(`block:${username}`)) return;
    setBusyKeys((prev) => new Set(prev).add(`block:${username}`));
    setBlockError(null);
    try {
      // 2026-12-09 連続スイープ 0741 #2: 送信前の fresh チェックをやめる。
      // action:"unblock" は解除専用で冪等 (既に解除済みなら何もしない) のため
      // トグル誤爆の心配がない。従来のチェックは先頭 200 件しか見ないため、
      // 2 ページ目以降のユーザーの解除を誤ってスキップしていた。
      const res = await fetch(`/api/users/${username}/block`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "unblock" }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        // DevicesTab の logout と同じく追加ページも取り直す
        // (解除済み行が追加ページに残らないよう)。
        blockGenRef.current++;
        setExtraBlocked([]);
        blockCursorRef.current = null;
        setExtraBlockHasMore(null);
        setLoadingMoreBlocked(false);
        // 2026-12-13 連続スイープ 2341 #13: 再取得完了まで busy を保持する。
        await mutate().catch(() => {});
      }
      else setBlockError({ username, message: data.error || "ブロックの変更に失敗しました" });
      // 2026-12-10 日次 #17: catch 時も alert ではなくインライン表示にする。
      // 従来は POST の fetch throw 時に busy が戻るだけで、無言失敗し行も残った。
    } catch {
      setBlockError({ username, message: "ブロックの解除に失敗しました。通信を確認してもう一度お試しください" });
    } finally {
      setBusyKeys((prev) => { const next = new Set(prev); next.delete(`block:${username}`); return next; });
    }
  };
  const unmute = async (username: string) => {
    if (busyKeys.has(`mute:${username}`)) return;
    setBusyKeys((prev) => new Set(prev).add(`mute:${username}`));
    setMuteError(null);
    try {
      // 2026-12-09 連続スイープ 0741 #2: unblock と同じく fresh チェックを
      // やめる (action:"unmute" は解除専用で冪等)。
      const res = await fetch(`/api/users/${username}/mute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "unmute" }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        muteGenRef.current++;
        setExtraMuted([]);
        muteCursorRef.current = null;
        setExtraMuteHasMore(null);
        setLoadingMoreMuted(false);
        await mutate().catch(() => {});
      }
      else setMuteError({ username, message: data.error || "ミュートの変更に失敗しました" });
      // 2026-12-10 日次 #17: catch 時も alert ではなくインライン表示にする
      // (従来は POST の fetch throw 時に無言失敗)。
    } catch {
      setMuteError({ username, message: "ミュートの解除に失敗しました。通信を確認してもう一度お試しください" });
    } finally {
      setBusyKeys((prev) => { const next = new Set(prev); next.delete(`mute:${username}`); return next; });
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
        <h2 className="text-lg font-bold mb-2">ブロック中のユーザー</h2>
        <div className="card divide-y divide-app">
          {/* 2026-11-29 連続スイープ 1541 #32: 読込中は「読み込み中…」を出す。
              従来は data が undefined の間は空のカードだけで、読込中か本当に
              空か区別できなかった (close-friends と同じ形)。 */}
          {isLoading && <div className="text-muted text-sm py-2">読み込み中…</div>}
          {!isLoading && allBlocked.length === 0 && <div className="text-muted text-sm py-2">なし</div>}
          {allBlocked.map((u: any) => (
            <div key={u.id} className="flex items-center justify-between py-2">
              <Link href={`/profile/${u.username}`} className="flex items-center gap-2">
                <Avatar src={u.avatarUrl} name={u.displayName} size={32} />
                <span>@{u.username}</span>
              </Link>
              <button onClick={() => unblock(u.username)} disabled={busyKeys.has(`block:${u.username}`)} className="btn-ghost text-sm border border-app disabled:opacity-50">解除</button>
            </div>
          ))}
          {moreBlockedError && <div className="text-sm text-red-400 py-2">追加の読み込みに失敗しました<button onClick={() => loadMoreBlocked()} className="underline ml-2">再試行</button></div>}
          {blockError && <div className="text-sm text-red-400 py-2">{blockError.message}<button onClick={() => unblock(blockError.username)} className="underline ml-2">再試行</button></div>}
          {blockHasMore && (
            <button onClick={() => loadMoreBlocked()} disabled={loadingMoreBlocked} className="text-sm accent disabled:opacity-50 py-2">
              {loadingMoreBlocked ? "読み込み中…" : "もっと見る"}
            </button>
          )}
        </div>
      </div>
      <div>
        <h2 className="text-lg font-bold mb-2">ミュート中のユーザー</h2>
        <div className="card divide-y divide-app">
          {/* 2026-11-29 連続スイープ 1541 #32: ブロック側と同じく読込中表示を出す。 */}
          {isLoading && <div className="text-muted text-sm py-2">読み込み中…</div>}
          {!isLoading && allMuted.length === 0 && <div className="text-muted text-sm py-2">なし</div>}
          {allMuted.map((u: any) => (
            <div key={u.id} className="flex items-center justify-between py-2">
              <Link href={`/profile/${u.username}`} className="flex items-center gap-2">
                <Avatar src={u.avatarUrl} name={u.displayName} size={32} />
                <span>@{u.username}</span>
              </Link>
              <button onClick={() => unmute(u.username)} disabled={busyKeys.has(`mute:${u.username}`)} className="btn-ghost text-sm border border-app disabled:opacity-50">解除</button>
            </div>
          ))}
          {moreMutedError && <div className="text-sm text-red-400 py-2">追加の読み込みに失敗しました<button onClick={() => loadMoreMuted()} className="underline ml-2">再試行</button></div>}
          {muteError && <div className="text-sm text-red-400 py-2">{muteError.message}<button onClick={() => unmute(muteError.username)} className="underline ml-2">再試行</button></div>}
          {muteHasMore && (
            <button onClick={() => loadMoreMuted()} disabled={loadingMoreMuted} className="text-sm accent disabled:opacity-50 py-2">
              {loadingMoreMuted ? "読み込み中…" : "もっと見る"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
