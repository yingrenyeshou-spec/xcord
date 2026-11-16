import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { normalizeVisibility } from "@/lib/visibility";
import { attachmentMetaSchema, contentSchema } from "@/lib/validation";
import { hasActiveTimeout } from "@/lib/timeout";

const MAX_SCHEDULE_DAYS = 30;
const MAX_ACTIVE = 100;

// GET /api/scheduled-posts → 自分の予約投稿一覧（日時順）
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const posts = await prisma.scheduledPost.findMany({
    where: { authorId: session.user.id },
    orderBy: { scheduledAt: "asc" },
  });
  return NextResponse.json({ posts });
}

// POST /api/scheduled-posts  body: { content, images?, attachmentMeta?, visibility?, replyPolicy?, scheduledAt }
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  if (isRateLimited(`schedule-post:${me}`, 20, 3_600_000)) {
    return NextResponse.json({ error: "予約の回数が多すぎます。しばらく待ってください" }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  const content = typeof body.content === "string" ? body.content.trim().slice(0, 500) : "";
  // 19:41 #4: 予約投稿も投稿作成と同じ制御文字チェックを受ける。
  // contentSchema は safeText(500) (制御文字を含むと 400)。
  if (content && !contentSchema.safeParse(content).success) {
    return NextResponse.json({ error: "制御文字は使用できません" }, { status: 400 });
  }
  // 19:41 #4: タイムアウト中の予約は 403 (投稿作成・編集と同じ)。
  if (await hasActiveTimeout(me)) {
    return NextResponse.json({ error: "タイムアウト中は予約投稿できません" }, { status: 403 });
  }
  const images = Array.isArray(body.images) ? body.images.filter((u: any) => typeof u === "string" && /^https?:\/\//.test(u)).slice(0, 4) : [];
  if (!content && images.length === 0) return NextResponse.json({ error: "投稿内容を入力してください" }, { status: 400 });

  const scheduledAt = new Date(body.scheduledAt);
  if (Number.isNaN(scheduledAt.getTime())) return NextResponse.json({ error: "予約日時が不正です" }, { status: 400 });
  const now = Date.now();
  if (scheduledAt.getTime() <= now) return NextResponse.json({ error: "予約日時は現在より後にしてください" }, { status: 400 });
  if (scheduledAt.getTime() > now + MAX_SCHEDULE_DAYS * 24 * 60 * 60 * 1000) {
    return NextResponse.json({ error: `予約できるのは${MAX_SCHEDULE_DAYS}日先までです` }, { status: 400 });
  }

  const activeCount = await prisma.scheduledPost.count({ where: { authorId: me } });
  if (activeCount >= MAX_ACTIVE) return NextResponse.json({ error: `予約投稿は${MAX_ACTIVE}件までです` }, { status: 400 });

  const attachmentMeta = attachmentMetaSchema.safeParse(body.attachmentMeta).success
    ? body.attachmentMeta.filter((m: any) => images.includes(m.url))
    : null;
  const visibility = normalizeVisibility(body.visibility);
  const replyPolicy = ["everyone", "following", "mentioned"].includes(body.replyPolicy) ? body.replyPolicy : "everyone";

  const created = await prisma.scheduledPost.create({
    data: { authorId: me, content, images, attachmentMeta, visibility, replyPolicy, scheduledAt },
  });
  return NextResponse.json({ ok: true, post: created });
}
