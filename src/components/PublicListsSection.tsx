"use client";
import useSWR from "swr";
import Link from "next/link";
import { Globe, ListPlus } from "lucide-react";
import Avatar from "@/components/Avatar";

// 2026-11-22 1541 #13 と同じく、失敗時に throw する。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`読み込みに失敗しました (${r.status})`);
  return r.json();
};

// 2026-12-12 日次 #12: 他人のプロフィールに出す公開リスト一覧 (読み取り専用)。
// 自分のプロフィールは ListsSection (管理付き) を使う。公開リストが
// 1件も無い・読めない (404 等) ときは何も出さない。
export default function PublicListsSection({ username }: { username: string }) {
  // 2026-12-07 blitz C2 (2341 #9): 429 時に無限リトライしないよう
  // shouldRetryOnError: false を付ける。
  const { data: lists, error: listsError, mutate } = useSWR(
    username ? `/api/users/${username}/lists` : null,
    fetcher,
    { shouldRetryOnError: false }
  );
  const items: any[] = Array.isArray(lists) ? lists : [];
  // 読めない (鍵アカ・ブロック等の 404) ときは欄自体を出さない。
  if (listsError) return null;
  if (lists && items.length === 0) return null;
  return (
    <section className="border-t border-app mt-5 pt-4">
      <div className="flex items-center justify-between px-1 mb-2">
        <h2 className="font-bold flex items-center gap-2"><ListPlus size={18} /> 公開リスト</h2>
      </div>
      {!lists && <div className="text-sm text-muted px-1">読み込み中...</div>}
      <div className="space-y-1">
        {items.map((l: any) => (
          <Link key={l.id} href={`/lists/${l.id}`} className="flex items-center gap-3 px-3 py-2 rounded-2xl hover:bg-tertiary">
            <Avatar src={l.owner?.avatarUrl} name={l.owner?.displayName} size={36} className="shrink-0" />
            <span className="flex-1 min-w-0">
              <span className="font-medium truncate flex items-center gap-1.5">
                {l.name}
                <span className="inline-flex items-center gap-0.5 text-[11px] text-muted shrink-0" title="公開リスト"><Globe size={11} /> 公開</span>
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
