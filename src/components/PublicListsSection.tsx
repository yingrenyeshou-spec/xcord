"use client";
import useSWR from "swr";
import Link from "next/link";
import { Globe, ListPlus } from "lucide-react";
import Avatar from "@/components/Avatar";
import { useSession } from "next-auth/react";

// 2026-11-22 1541 #13 と同じく、失敗時に throw する。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    // 2026-12-17 日次 #20: 本文のエラーとステータスを保持する。
    // 404/403 (鍵・ブロック等の非公開) と通信・サーバー失敗を
    // 呼び出し側で区別するため。
    const data: any = await r.json().catch(() => null);
    const err: any = new Error(data?.error || `読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

// 2026-12-12 日次 #12: 他人のプロフィールに出す公開リスト一覧 (読み取り専用)。
// 自分のプロフィールは ListsSection (管理付き) を使う。公開リストが
// 1件も無い・読めない (404 等) ときは何も出さない。
export default function PublicListsSection({ username }: { username: string }) {
  // 2026-12-07 blitz C2 (2341 #9): 429 時に無限リトライしないよう
  // shouldRetryOnError: false を付ける。
  // 2026-12-14 連続スイープ 2341 #5: SWR キーに閲覧者 ID を含める。
  // 公開リストの可視性は閲覧者で変わる (鍵・ブロック・ミュート) ため、
  // 切替直後に旧アカウント向けの一覧を表示しない。
  const { data: session, status: sessionStatus } = useSession();
  const viewerKey = sessionStatus === "loading" ? null : ((session?.user as any)?.id as string | undefined) ?? "anon";
  const { data: lists, error: listsError, mutate } = useSWR(
    username && viewerKey ? [`/api/users/${username}/lists`, viewerKey] : null,
    fetcher,
    { shouldRetryOnError: false }
  );
  const items: any[] = Array.isArray(lists) ? lists : [];
  // 読めない (鍵アカ・ブロック等の 404/403) ときは欄自体を出さない。
  // 2026-12-17 日次 #20: それ以外の失敗 (429/500/通信) は無言で消さず、
  // 欄にエラーと再読み込みを出す (公開リストが無いのか失敗なのか
  // 区別できなかった)。
  if (listsError && ((listsError as any)?.status === 404 || (listsError as any)?.status === 403)) return null;
  if (!listsError && lists && items.length === 0) return null;
  return (
    <section className="border-t border-app mt-5 pt-4">
      <div className="flex items-center justify-between px-1 mb-2">
        <h2 className="font-bold flex items-center gap-2"><ListPlus size={18} /> 公開リスト</h2>
      </div>
      {listsError && !lists ? (
        <div className="text-sm text-muted px-1">
          {(listsError as any)?.message || "公開リストの読み込みに失敗しました"}
          <button className="underline ml-2" onClick={() => mutate()}>再読み込み</button>
        </div>
      ) : !lists && <div className="text-sm text-muted px-1">読み込み中...</div>}
      <div className="space-y-1">
        {items.map((l: any) => (
          <Link key={l.id} href={`/lists/${l.id}`} className="flex items-center gap-3 px-3 py-2 rounded-2xl hover:bg-tertiary">
            <Avatar src={l.owner?.avatarUrl} name={l.owner?.displayName} size={36} className="shrink-0" />
            <span className="flex-1 min-w-0">
              <span className="font-medium truncate flex items-center gap-1.5">
                {l.name}
                <span className="inline-flex items-center gap-0.5 text-[10px] text-muted shrink-0" title="公開リスト"><Globe size={11} /> 公開</span>
              </span>
              <span className="text-xs text-muted truncate block">
                メンバー {(l.memberCount ?? l._count?.members) ?? 0}人
                {l.description ? ` · ${l.description}` : ""}
              </span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
