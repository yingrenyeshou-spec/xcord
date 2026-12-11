import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { safeText } from "@/lib/validation";
import { isRateLimited } from "@/lib/rateLimit";

// P2-4: サーバーフォルダ (ユーザー単位)。
// GET: 自分のフォルダ一覧 (作成順)。POST { name }: 作成 (同名は 400)。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const folders = await prisma.serverFolder.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "asc" },
    include: { _count: { select: { members: true } } },
  });
  return NextResponse.json(folders);
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #7: サーバーフォルダの作成は 30回/分まで
  if (isRateLimited(`server-folder-create:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  }
  const name = String(body?.name || "").trim().slice(0, 30);
  if (!name) return NextResponse.json({ error: "フォルダ名が必要です" }, { status: 400 });
  if (!safeText(30).safeParse(name).success) {
    return NextResponse.json({ error: "フォルダ名に制御文字は使用できません" }, { status: 400 });
  }
  const count = await prisma.serverFolder.count({ where: { userId: session.user.id } });
  if (count >= 20) {
    return NextResponse.json({ error: "フォルダは 20 個までです" }, { status: 400 });
  }
  const existing = await prisma.serverFolder.findUnique({
    where: { userId_name: { userId: session.user.id, name } },
    select: { id: true },
  });
  if (existing) return NextResponse.json({ error: "同じ名前のフォルダがあります" }, { status: 400 });
  try {
    const folder = await prisma.serverFolder.create({
      data: { userId: session.user.id, name },
    });
    return NextResponse.json(folder, { status: 201 });
  } catch (err) {
    return prismaErrorResponse(err, "POST /api/server-folders");
  }
}
