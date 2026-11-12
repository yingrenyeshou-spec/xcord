import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// POST /api/admin/reports/[id]/resolve  body: { action: "dismiss" | "remove" }
// "dismiss" = 問題なしとして閉じる。"remove" = 通報対象の投稿/メッセージを削除する。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id || !session.user.isAdmin) return NextResponse.json({ error: "管理者のみ利用できます" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const action = body.action;
  if (action !== "dismiss" && action !== "remove") return NextResponse.json({ error: "指定が不正です" }, { status: 400 });

  const report = await prisma.report.findUnique({ where: { id: params.id } });
  if (!report) return NextResponse.json({ error: "通報が見つかりません" }, { status: 404 });
  if (report.status !== "open") return NextResponse.json({ error: "既に対応済みです" }, { status: 400 });

  if (action === "remove") {
    if (report.targetType === "post") {
      await prisma.post.deleteMany({ where: { id: report.targetId } });
    } else if (report.targetType === "channel_message") {
      await prisma.channelMessage.deleteMany({ where: { id: report.targetId } });
    } else {
      return NextResponse.json({ error: "ユーザーの通報は削除で対応できません（ブロック等で対応してください）" }, { status: 400 });
    }
  }

  const updated = await prisma.report.update({
    where: { id: params.id },
    data: { status: action === "remove" ? "removed" : "dismissed", resolvedById: session.user.id, resolvedAt: new Date() },
    select: { id: true, status: true },
  });
  return NextResponse.json({ ok: true, ...updated });
}
