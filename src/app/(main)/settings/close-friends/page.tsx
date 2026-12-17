"use client";
// 親しい友達 (Close Friends) 管理ページ
// - 現在指定中の相手を一覧・解除
// - ユーザー名で検索して追加 (相手には通知されない)
import useSWR from "swr";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Star, X, Search, ArrowLeft } from "lucide-react";
import Avatar from "@/components/Avatar";
import { useSession } from "next-auth/react";

// 2026-11-22 1541 #12: 失敗時に throw する。従来は {error} が [] 扱いになり、
  // 一覧取得失敗時に「まだ誰も追加されていません」と誤表示された。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`読み込みに失敗しました (${r.status})`);
  return r.json();
};

export default function CloseFriendsSettingsPage() {
  // 2026-12-13 連続スイープ 2341 #1: SWR キーに閲覧者 ID を含め、
  // 切替直後に旧アカウントの一覧を表示・操作させない。
  const { data: session, status: sessionStatus } = useSession();
  const viewerId = (session?.user as any)?.id as string | undefined;
  const { data, error, mutate, isLoading: swrLoading } = useSWR(
    viewerId ? ["/api/close-friends", viewerId] : null,
    fetcher,
    { shouldRetryOnError: false, dedupingInterval: 0 }
  );
  const isLoading = sessionStatus === "loading" || swrLoading;
  // 2026-11-30 連続スイープ 2341 #27: 検索結果から自分を除外するための
  // 現在のユーザー名（API 側は依頼者を除外しない）。
  const { data: me, error: meError, isLoading: meLoading } = useSWR(
    viewerId ? ["/api/me", viewerId] : null,
    fetcher,
    { shouldRetryOnError: false, dedupingInterval: 0 }
  );
  const [q, setQ] = useState("");
  const [results, setResults] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  // 2026-12-12 連続スイープ 2341 #24: 行単位の集合にする (単一値共有
  // だと他行の完了が実行中行のガードを外す)。
  const [adding, setAdding] = useState<Set<string>>(new Set());
  const [addError, setAddError] = useState("");
  const [removeError, setRemoveError] = useState("");
  // 2026-11-29 連続スイープ 1541 #31: 解除中のユーザー名 (二重送信ガード)。
  const [removing, setRemoving] = useState<Set<string>>(new Set());
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 2026-11-29 連続スイープ 1541 #30: 検索の連番。遅れて届いた先行クエリの
  // 応答は現在のクエリと一致しないため破棄する。
  const searchSeq = useRef(0);
  // 2026-12-16 連続スイープ 0741 #3: アカウント切替時に検索結果等の
  // ローカル state が旧アカウントのまま残らないよう破棄する。
  useEffect(() => {
    ++searchSeq.current;
    if (searchTimer.current) clearTimeout(searchTimer.current);
    setQ("");
    setResults([]);
    setSearching(false);
    setSearchError("");
    setAdding(new Set());
    setAddError("");
    setRemoveError("");
    setRemoving(new Set());
  }, [viewerId]);

  // 2026-11-30 連続スイープ 2341 #28: user が null の行を落とす。従来は
  // c.user.id を無条件に参照し、削除済みユーザー等の不整合行が1つあると
  // ページ全体がクラッシュした。
  const list: any[] = (Array.isArray(data) ? data : []).filter((c) => c?.user);
  const closeIds = new Set(list.map((c) => c.user.id));
  // 2026-11-30 連続スイープ 2341 #27: 検索結果から自分を除外する。
  // 従来は自分にも「追加」ボタンが出て、押すとサーバーの 400 になった。
  // 2026-12-10 連続スイープ 0741 #11: /api/me の読み込みが終わるまで
  // 検索結果を表示しない。読み込み中は me が null のため自己フィルタが
  // 効かず、自分の行に「追加」ボタンが出ていた。me の読み込み失敗時は
  // 検索自体は使えるようフィルタ無しで表示する。
  const meReady = !!me || !!meError;
  const visibleResults = meReady ? results.filter((u) => u.username !== me?.username) : [];

  const search = async (value: string) => {
    setQ(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    if (!value.trim()) {
      // 2026-11-30 連続スイープ 2341 #10: 空入力では連番を進めて飛行中の
      // 検索を無効化し、エラーと検索中表示も消す。従来はタイマー解除と
      // setResults だけで、発火済みの fetch が古い結果を復活させた。
      ++searchSeq.current;
      setSearchError("");
      setSearching(false);
      setResults([]);
      return;
    }
    // 入力のたびに API を叩かないよう 300ms 待つ。
    // 2026-11-29 連続スイープ 1541 #30: 連番でレースガードする。従来は
    // 解決時に無条件で setResults し、遅い先行クエリが新しい結果を上書きした。
    const seq = ++searchSeq.current;
    searchTimer.current = setTimeout(async () => {
      // 2026-12-08 連続スイープ 0741 #8: 新クエリの検索開始時に旧結果を
      // 消す（ServerSearchModal と同じ方式）。従来は読み込み中も旧結果が
      // 表示され続け、速くタップすると別人に「追加」を押しかねなかった。
      setResults([]);
      setSearching(true);
      setSearchError("");
      try {
        const res = await fetch(`/api/users/search?q=${encodeURIComponent(value.trim())}&includeMuted=1`);
        if (!res.ok) throw new Error(`検索に失敗しました (${res.status})`);
        const data = await res.json();
        if (seq !== searchSeq.current) return;
        setResults(Array.isArray(data) ? data.slice(0, 8) : []);
      } catch {
        if (seq !== searchSeq.current) return;
        // 2026-11-22 1541 #12: 検索の失敗を無言の 0 件とせず、エラーを表示する。
        setSearchError("検索に失敗しました。もう一度お試しください");
        setResults([]);
      } finally {
        if (seq === searchSeq.current) setSearching(false);
      }
    }, 300);
  };

  const add = async (username: string) => {
    // 2026-11-30 連続スイープ 2341 #26: remove と同じ形の二重送信ガード。
    // 従来は adding のチェックなしに setAdding し、再描画前のダブル
    // クリックで POST が2発飛んだ。
    if (adding.has(username)) return;
    const seqAtStart = searchSeq.current;
    setAdding((prev) => new Set(prev).add(username));
    setAddError("");
    try {
      const res = await fetch("/api/close-friends", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAddError(data.error || "追加に失敗しました");
        return;
      }
      // 2026-12-13 連続スイープ 1541 #47: 再取得完了まで busy を
      // 保持する（先に解除すると二重クリックでエラー表示になった）。
      // 2026-12-17 日次 #16: 追加自体は成功しているため、再取得の失敗で
      // catch に落として「追加に失敗しました」と誤表示しない
      // (blocked/muted と同じ方式)。一覧の再取得失敗は error 表示側に出る。
      await mutate().catch(() => {});
      // 2026-12-12 連続スイープ 2341 #24: 保留中の検索タイマーを止め、
      // 飛行中の検索も無効化する。従来は追加成功で消した検索結果が
      // タイマー発火で復活した。追加中に新たに入力していた場合
      // (連番が進んでいる) はその入力・検索を消さない。
      if (searchSeq.current === seqAtStart) {
        if (searchTimer.current) clearTimeout(searchTimer.current);
        ++searchSeq.current;
        setSearching(false);
        setQ("");
        setResults([]);
      }
    } catch {
      // 2026-11-29 連続スイープ 0741 #9（1541 巡で対応）: 従来は try/finally のみで
      // fetch throw 時に未処理 reject になり、addError も表示されなかった。
      setAddError("追加に失敗しました");
    } finally {
      setAdding((prev) => { const next = new Set(prev); next.delete(username); return next; });
    }
  };

  const remove = async (username: string) => {
    // 2026-11-29 連続スイープ 1541 #31: 解除中のユーザー名で二重送信を
    // ガードする (add の adding と同じ形)。従来は busy state がなく、
    // ダブルクリックで DELETE が2発飛び、2発目の 404 で removeError が立った。
    if (removing.has(username)) return;
    setRemoving((prev) => new Set(prev).add(username));
    setRemoveError("");
    try {
      const res = await fetch(`/api/close-friends/${username}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setRemoveError(data.error || "解除に失敗しました");
        return;
      }
      // 2026-12-17 日次 #16: 解除自体は成功しているため、再取得の失敗で
      // 「解除に失敗しました」と誤表示しない (add と同じ方式)。
      await mutate().catch(() => {});
    } catch {
      setRemoveError("解除に失敗しました。通信を確認してもう一度お試しください");
    } finally {
      setRemoving((prev) => { const next = new Set(prev); next.delete(username); return next; });
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-5xl mx-auto w-full space-y-6">
      <div>
        <Link href="/settings" className="text-sm accent hover:underline inline-flex items-center gap-1">
          <ArrowLeft size={13} /> 設定に戻る
        </Link>
      </div>

      <div className="card">
        <div className="flex items-start gap-3">
          <span
            className="mt-0.5 w-10 h-10 rounded-full inline-flex items-center justify-center shrink-0"
            style={{ background: "rgba(76,195,138,.18)", color: "#4CC38A" }}
          >
            <Star size={18} fill="currentColor" />
          </span>
          <div>
            <h1 className="text-lg font-bold">親しい友達</h1>
            <p className="text-sm text-muted mt-1">
              ここに追加した相手だけが、あなたの
              <span className="mx-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border border-app text-[11px]" style={{ color: "#4CC38A" }}>
                <Star size={11} fill="currentColor" /> 親しい友達
              </span>
              限定の投稿を見られます。追加や解除は相手に通知されません。
            </p>
          </div>
        </div>
      </div>

      {/* 追加 */}
      <div className="card">
        <h2 className="text-sm font-bold mb-2 flex items-center gap-1.5">
          <Search size={14} /> 追加する
        </h2>
        <input
          className="input w-full"
          placeholder="ユーザー名で検索 (例: yuki)"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
        {searching && <div className="text-xs text-muted mt-2">検索中…</div>}
        {!meReady && results.length > 0 && !searching && <div className="text-xs text-muted mt-2">読み込み中…</div>}
        {searchError && <div className="text-xs text-red-500 mt-2">{searchError}</div>}
        {addError && <div className="text-xs text-red-500 mt-2">{addError}</div>}
        {visibleResults.length > 0 && (
          <div className="mt-3 rounded-xl border border-app divide-y divide-app overflow-hidden">
            {visibleResults.map((u) => {
              const already = closeIds.has(u.id);
              return (
                <div key={u.id} className="flex items-center gap-3 px-3 py-2">
                  <Avatar src={u.avatarUrl} name={u.displayName} size={36} />
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold text-sm truncate">{u.displayName}</div>
                    <div className="text-xs text-muted truncate">@{u.username}</div>
                  </div>
                  {already ? (
                    <span className="text-[11px] text-muted">追加済み</span>
                  ) : (
                    <button
                      onClick={() => add(u.username)}
                      disabled={adding.has(u.username)}
                      className="btn py-1 px-3 text-xs inline-flex items-center gap-1"
                    >
                      <Star size={12} /> 追加
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 現在の親しい友達 */}
      <div className="card">
        <h2 className="text-sm font-bold mb-2 flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5">
            <Star size={14} style={{ color: "#4CC38A" }} fill="currentColor" />
            親しい友達に指定中
          </span>
          <span className="text-xs text-muted tabular-nums">{list.length} 人</span>
        </h2>
        {removeError && <div className="text-xs text-red-500 mt-2">{removeError}</div>}
        {error && (
          <div className="text-xs text-red-500">
            親しい友達の読み込みに失敗しました
            <button onClick={() => mutate()} className="block mt-1 text-[var(--accent)] hover:underline">再試行する</button>
          </div>
        )}
        {isLoading && <div className="text-xs text-muted">読み込み中…</div>}
        {!isLoading && !error && list.length === 0 && (
          <div className="text-sm text-muted py-4 text-center">
            まだ誰も追加されていません。上の検索から追加してください。
          </div>
        )}
        <div className="divide-y divide-app">
          {list.map((c) => (
            <div key={c.id} className="flex items-center gap-3 py-2">
              <Link href={`/profile/${c.user.username}`} className="shrink-0">
                <Avatar src={c.user.avatarUrl} name={c.user.displayName} size={40} />
              </Link>
              <div className="flex-1 min-w-0">
                <Link href={`/profile/${c.user.username}`} className="font-semibold text-sm hover:underline">
                  {c.user.displayName}
                </Link>
                <div className="text-xs text-muted truncate">@{c.user.username}</div>
              </div>
              <button
                onClick={() => remove(c.user.username)}
                disabled={removing.has(c.user.username)}
                className="icon-action icon-action-round text-muted hover:text-red-400 disabled:opacity-50"
                title="親しい友達から解除"
                aria-label={`${c.user.displayName}を親しい友達から解除`}
              >
                <X size={16} />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
