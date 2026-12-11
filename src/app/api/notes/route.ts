import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { noteCreateSchema } from "@/lib/validation";
import { getMusicSong } from "@/lib/musicLibrary";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { pushNoteUpdate } from "@/lib/realtimeNotify";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

const authorSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
} as const;

// GET: フォロー中 + 親しい友達(自分をclose指定している人) + 自分自身のノートを返す。
// DM一覧の上に出す想定なので、フォロー関係を軸にする(投稿のvisibilityとは向きが逆)。
export async function GET() {
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  if (!meId) return NextResponse.json([]);

  const [followingIds, closeFriendOwnerIds] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
  ]);

  const candidateIds = new Set<string>([meId, ...followingIds, ...closeFriendOwnerIds]);

  const notes = await prisma.note.findMany({
    where: {
      authorId: { in: Array.from(candidateIds) },
      expiresAt: { gt: new Date() },
    },
    include: { author: { select: authorSelect } },
    orderBy: { createdAt: "desc" },
  });

  const visible = notes.filter((n) => {
    if (n.authorId === meId) return true;
    if (n.visibility === "close") return closeFriendOwnerIds.has(n.authorId);
    return followingIds.has(n.authorId); // "followers"
  });

  return NextResponse.json(visible);
}

// POST: 自分のノートを作成/上書き(常に1件のみ。既存があれば置き換え、24時間で失効)
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  if (isRateLimited(`note:create:${session.user.id}`, 10, 10 * 60_000)) {
    return NextResponse.json({ error: "投稿が多すぎます。しばらくしてから再度お試しください" }, { status: 429 });
  }

  // 2026-11-27 連続スイープ #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }

  const parsed = noteCreateSchema.safeParse(body);
  if (!parsed.success) {
    const msg = parsed.error.issues[0]?.message;
    return NextResponse.json({ error: msg || "1〜60文字で入力してください" }, { status: 400 });
  }
  const { text, visibility } = parsed.data;
  // null / 未指定は「付けない/外す」。空文字はバリデーション側で null 化済み。
  const gifUrl = parsed.data.gifUrl ?? null;
  const songId = parsed.data.songId ?? null;
  // 曲 id はライブラリに存在するものだけ受け付ける。
  if (songId && !getMusicSong(songId)) {
    return NextResponse.json({ error: "指定された曲が見つかりません" }, { status: 400 });
  }
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  try {
    const note = await prisma.note.upsert({
      where: { authorId: session.user.id },
      create: { authorId: session.user.id, text, gifUrl, songId, visibility, expiresAt },
      update: { text, gifUrl, songId, visibility, expiresAt, createdAt: new Date() },
      include: { author: { select: authorSelect } },
    });
    pushNoteUpdate(session.user.id, note);
    return NextResponse.json(note);
  } catch (err) {
    return prismaErrorResponse(err, "POST /api/notes");
  }
}

export async function DELETE() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0941 #10: ノート全削除は 10回/分まで (作成 POST には 10回/10分あり)。
  if (isRateLimited(`note:delete-all:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  try {
    await prisma.note.deleteMany({ where: { authorId: session.user.id } });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return prismaErrorResponse(err, "DELETE /api/notes");
  }
}
