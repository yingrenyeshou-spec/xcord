import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// GET /api/users/[username]/mutual-servers → 自分と相手の共通サーバー。
// 自分がメンバーであるサーバーのみ返す（相手の所属サーバー一覧を漏らさない）。
export async function GET(_req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  // 2026-11-29 連続スイープ 2341 #20: 標準のユーザー単位レート制限
  // （他ルートと同じ 30回/分）を付ける。従来は制限なしで共通サーバーを
  // 無制限に列挙できた。
  if (isRateLimited(`mutual-servers:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-11-29 連続スイープ 1541 #28: 検索に .toLowerCase() を付ける。
  // 従来はこのエンドポイントだけ大文字小文字を区別していた。
  const target = await prisma.user.findUnique({ where: { username: params.username.toLowerCase() }, select: { id: true } });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === me) return NextResponse.json({ servers: [] });

  // 2026-11-29 連続スイープ 2341 #20: どちらかのブロックがあるときは
  // 403 を返す。従来はブロックした相手でも共有サーバーを探れた。
  const blocked = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: me, blockedId: target.id },
        { blockerId: target.id, blockedId: me },
      ],
    },
    select: { id: true },
  });
  if (blocked) return NextResponse.json({ error: "ブロック関係のため共通サーバーを見ることができません" }, { status: 403 });

  const myServers = await prisma.serverMember.findMany({ where: { userId: me }, select: { serverId: true } });
  const myServerIds = myServers.map((s) => s.serverId);
  if (myServerIds.length === 0) return NextResponse.json({ servers: [] });

  // 2026-11-29 連続スイープ 2341 #20: 件数上限を 100 件にする。
  // 従来は take なしで共通サーバーを全件返していた。
  const mutual = await prisma.serverMember.findMany({
    where: { userId: target.id, serverId: { in: myServerIds } },
    select: { server: { select: { id: true, name: true, iconUrl: true } } },
    orderBy: { joinedAt: "asc" },
    take: 100,
  });
  return NextResponse.json({ servers: mutual.map((m) => m.server) });
}
