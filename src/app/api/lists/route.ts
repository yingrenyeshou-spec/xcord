import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { userListCreateSchema } from "@/lib/validation";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// P2-3: ユーザーリスト (X のリスト相当)。
// リストもメンバーも所有者だけが見られる (公開リストは作らない)。
// GET: 自分のリスト一覧 (メンバー数 + 先頭 5 人の表示名付き)。
// POST: 作成 { name, description? }。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-28 日次 #20: 一覧系 GET も他フィードと同じ 30回/分に制限する。
  // 従来は制限が無く、プロフィールの ListsSection 等からの連打が素通りした。
  if (isRateLimited(`list-get:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const lists = await prisma.userList.findMany({
    where: { ownerId: session.user.id },
    orderBy: { createdAt: "desc" },
    include: {
      _count: { select: { members: true } },
      members: {
        orderBy: { addedAt: "desc" },
        take: 5,
        include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
      },
    },
  });
  return NextResponse.json(lists);
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // リスト作成は 1 分に 10 回まで (連打・並列リクエストのバースト防止)。
  if (isRateLimited(`list:create:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "作成回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-12 日次 #13: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  // DM ルートと同じ方式。
  let rawBody: unknown;
  try {
    rawBody = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const parsed = userListCreateSchema.safeParse(rawBody ?? null);
  if (!parsed.success) return NextResponse.json({ error: "入力内容が不正です" }, { status: 400 });
  // 2026-11-21 B2 (0741 #8): 50 件上限のチェック→作成のレースを防ぐため、
  // ユーザー単位のアドバイザリロックで直列化してから件数を数え直す
  // (保存済み検索・メンバー追加と同じ方式)。
  try {
    const list = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"list-create:" + session.user.id}))`;
      const count = await tx.userList.count({ where: { ownerId: session.user.id } });
      if (count >= 50) throw new Error("LIST_LIMIT");
      return tx.userList.create({
        data: {
          ownerId: session.user.id,
          name: parsed.data.name,
          description: parsed.data.description ?? null,
          isPublic: parsed.data.isPublic ?? false,
          bannerUrl: parsed.data.bannerUrl ?? null,
        },
      });
    });
    return NextResponse.json(list, { status: 201 });
  } catch (err: any) {
    if (err?.message === "LIST_LIMIT") {
      return NextResponse.json({ error: "リストは 50 個までです" }, { status: 400 });
    }
    return prismaErrorResponse(err, "POST /api/lists");
  }
}
