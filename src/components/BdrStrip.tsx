"use client";
// ホーム上部の BeReal 帯 (2026-12-14 作り直し)。
// 見る側が見たくなる・目に入るための導線:
// - 友達が今日投稿したら輪になって並ぶ。自分が未投稿ならぼかしチラ見せ。
// - 自分の輪を押せばそのまま撮影へ (合図の時刻に縛られない)。
import Link from "next/link";
import useSWR from "swr";
import { Camera, Flame } from "lucide-react";
import Avatar from "@/components/Avatar";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

// 2026-12-15 連続スイープ 0941 B班 新規#1: BeReal 写真は logs/ 配下
// (自アカウント) のみ描画する (DayLog と同判定。保存済みの dm/・
// 他アカウント・外部 URL をホーム表示で読み込まない)。
function isBdrPhotoUrl(url: unknown): url is string {
  return typeof url === "string" && isAllowedPostImageUrl(url, { allowPrivateFolders: ["logs"] });
}

const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) return null;
  return r.json().catch(() => null);
};

export default function BdrStrip() {
  const { data } = useSWR("/api/bdr", fetcher, { refreshInterval: 60000 });
  if (!data) return null;
  const mine = data.mine;
  const friends: any[] = mine ? data.friends ?? [] : data.teasers ?? [];
  const posted = data.friendPostedCount ?? friends.length;
  // 誰も投稿してなくて自分もまだなら、帯は小さく1行だけ (邪魔にしない)。
  const quiet = !mine && posted === 0;

  return (
    <div className="border-b border-app px-4 py-3">
      <div className="flex items-center gap-3 overflow-x-auto scrollbar-thin">
        <Link href="/log?tab=bdr" className="flex shrink-0 flex-col items-center gap-1" aria-label={mine ? "自分のBeRealを見る" : "BeRealを撮る"}>
          <span className="relative block">
            <span
              className="block rounded-full p-[2.5px]"
              style={{ background: mine ? "linear-gradient(135deg,#111,#555)" : "conic-gradient(from 210deg,#f59e0b,#ef4444,#8b5cf6,#f59e0b)" }}
            >
              {isBdrPhotoUrl(mine?.backUrl) ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={mine.backUrl} alt="" className="h-14 w-14 rounded-full object-cover ring-2 ring-app" />
              ) : (
                <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black text-white ring-2 ring-app">
                  <Camera size={22} />
                </span>
              )}
            </span>
            {!mine && posted > 0 && (
              <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-[11px] font-bold text-white">
                {posted}
              </span>
            )}
          </span>
          <span className="w-16 truncate text-center text-[11px] font-bold">
            {mine ? "投稿済み" : "今を撮る"}
          </span>
        </Link>

        {friends.slice(0, 12).map((p: any) => (
          <Link key={p.id} href="/log?tab=bdr" className="flex shrink-0 flex-col items-center gap-1">
            <span className="relative block rounded-full p-[2.5px]" style={{ background: "linear-gradient(135deg,#111,#777)" }}>
              {mine && isBdrPhotoUrl(p.backUrl) ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={p.backUrl} alt="" className="h-14 w-14 rounded-full object-cover ring-2 ring-app" />
              ) : (
                <span className="relative block h-14 w-14 overflow-hidden rounded-full ring-2 ring-app">
                  <Avatar src={p.author?.avatarUrl} name={p.author?.displayName} size={56} className="scale-125 blur-[6px]" />
                  <span className="absolute inset-0 bg-black/25" />
                </span>
              )}
            </span>
            <span className="w-16 truncate text-center text-[11px] text-muted">
              {p.author?.displayName}{p.scene ? `・${p.scene}` : ""}
            </span>
          </Link>
        ))}

        <div className="min-w-0 shrink pl-1">
          <p className="truncate text-sm font-bold">
            {mine
              ? posted > 0 ? `友達${posted}人の今日が見えるよ` : "友達の今日を待ってるよ"
              : posted > 0 ? `友達${posted}人が今日を投稿済み` : "今日のBeReal、まだ誰も撮ってない"}
          </p>
          <p className="truncate text-xs text-muted">
            {mine ? "撮り直しもできるよ" : quiet ? "いつでも撮れる。学校でも家でも" : "撮ると見えるようになるよ"}
            {data.streak > 1 && (
              <span className="ml-2 inline-flex items-center gap-0.5 font-bold text-orange-500">
                <Flame size={12} /> {data.streak}日連続
              </span>
            )}
          </p>
        </div>
      </div>
    </div>
  );
}
