import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canExposeLiveOg } from "@/lib/liveStreamState";

// 配信の共有リンク着地点。(main) の外に置く理由は invite / tournaments と同じ:
// (main)/layout.tsx の未ログイン→/login リダイレクトを避け、
// OGP クローラと未ログインの人にも配信カードを見せるため。
// ログイン済みならそのまま配信ページへ送る。
// フォロワー限定・非公開アカウント・終了済みの配信はタイトル等を出さない。

type Ctx = { params: Promise<{ id: string }> };

async function loadPublicStream(id: string) {
  try {
    const stream = await prisma.liveStream.findUnique({
      where: { id },
      select: {
        id: true, title: true, description: true, status: true,
        visibility: true, category: true, thumbnailUrl: true,
        creator: { select: { username: true, displayName: true, avatarUrl: true, isPrivate: true } },
      },
    });
    if (!stream || !canExposeLiveOg(stream)) return null;
    return stream;
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: Ctx): Promise<Metadata> {
  const { id } = await params;
  const stream = await loadPublicStream(id);
  const url = `/share/live/${encodeURIComponent(id)}`;
  if (!stream) {
    return {
      title: "ライブ配信 | xcord",
      description: "xcordのライブ配信",
      openGraph: { title: "ライブ配信 | xcord", description: "xcordのライブ配信", url, type: "website" },
      twitter: { card: "summary", title: "ライブ配信 | xcord", description: "xcordのライブ配信" },
    };
  }
  const creatorName = stream.creator.displayName || stream.creator.username;
  const title = `${stream.title} | ${creatorName}のライブ配信`;
  const description =
    stream.description ||
    `${creatorName}がxcordで${stream.category}を配信${stream.status === "live" ? "中" : "予定"}。コメントや字幕付きで見られます。`;
  const images = stream.thumbnailUrl
    ? [stream.thumbnailUrl]
    : stream.creator.avatarUrl
      ? [stream.creator.avatarUrl]
      : undefined;
  return {
    title,
    description,
    openGraph: { title, description, url, type: "website", images },
    twitter: { card: images ? "summary_large_image" : "summary", title, description, images },
  };
}

export default async function LiveSharePage({ params }: Ctx) {
  const { id } = await params;
  const session = await getServerSession(authOptions);
  if (session?.user?.id) redirect(`/live/${encodeURIComponent(id)}`);

  const stream = await loadPublicStream(id);
  const loginHref = `/login?callbackUrl=${encodeURIComponent(`/live/${id}`)}`;
  return (
    <main className="flex min-h-dvh items-center justify-center bg-neutral-950 px-4 py-10 text-white">
      <section className="w-full max-w-xl overflow-hidden rounded-3xl bg-neutral-900 shadow-2xl ring-1 ring-white/15">
        <div className="relative aspect-video bg-black">
          {stream?.thumbnailUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={stream.thumbnailUrl} alt="" className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full items-center justify-center bg-gradient-to-br from-rose-900 via-neutral-900 to-indigo-950 text-5xl font-black text-rose-400">
              LIVE
            </div>
          )}
          {stream?.status === "live" && (
            <span className="absolute left-3 top-3 rounded-md bg-rose-600 px-2.5 py-1 text-xs font-black tracking-wider">
              LIVE 配信中
            </span>
          )}
          {stream?.status === "starting" && (
            <span className="absolute left-3 top-3 rounded-md bg-amber-500 px-2.5 py-1 text-xs font-black tracking-wider text-black">
              まもなく開始
            </span>
          )}
        </div>
        <div className="p-6">
          {stream ? (
            <>
              <p className="text-xs font-extrabold tracking-widest text-rose-400">{stream.category}</p>
              <h1 className="mt-1.5 text-2xl font-black leading-tight">{stream.title}</h1>
              <p className="mt-2 text-sm font-bold text-white/70">
                {stream.creator.displayName || stream.creator.username}（@{stream.creator.username}）
              </p>
              {stream.description && (
                <p className="mt-3 whitespace-pre-wrap text-sm font-medium leading-relaxed text-white/85">
                  {stream.description}
                </p>
              )}
            </>
          ) : (
            <>
              <h1 className="text-2xl font-black leading-tight">この配信は表示できません</h1>
              <p className="mt-2 text-sm font-medium text-white/70">
                終了した配信か、公開範囲が限定されている配信です。ログインすると見られる場合があります。
              </p>
            </>
          )}
          <Link
            href={loginHref}
            className="mt-6 block rounded-xl bg-rose-600 px-5 py-3 text-center font-extrabold shadow-lg shadow-rose-600/30 transition hover:bg-rose-500"
          >
            ログインして配信を見る
          </Link>
        </div>
      </section>
    </main>
  );
}
