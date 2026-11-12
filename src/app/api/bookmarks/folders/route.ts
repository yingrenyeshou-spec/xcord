import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// P1-13: 自分のブックマークフォルダ一覧 ({ folder, count })。
// 空フォルダは存在しない (フォルダはブックマークが 1 件以上ある場合にだけ存在する)。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const groups = await prisma.bookmark.groupBy({
    by: ["folder"],
    where: { userId: session.user.id },
    _count: { folder: true },
    orderBy: { folder: "asc" },
  });

  return NextResponse.json(
    groups.map((g) => ({ folder: g.folder, count: g._count.folder }))
  );
}
