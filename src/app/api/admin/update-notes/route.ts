import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";

// サイトのアップデート内容のキュー管理。ここに貯めた内容を、
// 1日1回(24:00・日本時間)にXcordアカウントがまとめて投稿する(src/lib/siteUpdates.ts)。
export async function GET() {
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  if (!(await requireAdminSession())) return NextResponse.json({ error: "権限なし" }, { status: 403 });

  const notes = await prisma.siteUpdateNote.findMany({
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return NextResponse.json(notes);
}

export async function POST(req: Request) {
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  if (!(await requireAdminSession())) return NextResponse.json({ error: "権限なし" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const content = String(body.content || "").trim().slice(0, 300);
  if (!content) return NextResponse.json({ error: "内容が空です" }, { status: 400 });

  const note = await prisma.siteUpdateNote.create({ data: { content } });
  return NextResponse.json(note);
}
