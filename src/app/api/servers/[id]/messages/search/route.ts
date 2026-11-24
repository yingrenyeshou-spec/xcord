import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewChannel } from "@/lib/permissions";
import { getAttachmentKind } from "@/lib/attachments";
import { isRateLimited } from "@/lib/rateLimit";

// GET /api/servers/[id]/messages/search?q=<検索語>&before=<ISO>&beforeId=<id>
// サーバー内のメッセージを検索する（Discord の検索ボックス相当）。
// 演算子: from:ユーザー名 / has:image|video|file|link / before:YYYY-MM-DD / after:YYYY-MM-DD
// 閲覧できるチャンネルのみ対象。ブロックしたユーザーのメッセージは除外する。
const URL_RE = /https?:\/\/\S+/;

function parseQuery(q: string) {
  const tokens = q.split(/\s+/).filter(Boolean);
  const text: string[] = [];
  let from: string | null = null;
  let has: string | null = null;
  let before: Date | null = null;
  let after: Date | null = null;
  for (const t of tokens) {
    const m = t.match(/^from:(.+)$/i);
    if (m) { from = m[1]; continue; }
    const hm = t.match(/^has:(image|video|file|link)$/i);
    if (hm) { has = hm[1].toLowerCase(); continue; }
    const bm = t.match(/^before:(\d{4}-\d{2}-\d{2})$/);
    if (bm) { const d = new Date(`${bm[1]}T23:59:59.999Z`); if (!Number.isNaN(d.getTime())) before = d; continue; }
    const am = t.match(/^after:(\d{4}-\d{2}-\d{2})$/);
    if (am) { const d = new Date(`${am[1]}T00:00:00.000Z`); if (!Number.isNaN(d.getTime())) after = d; continue; }
    text.push(t);
  }
  return { text: text.join(" ") || null, from, has, before, after };
}

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") || "").trim();
  if (!q) return NextResponse.json({ results: [], hasMore: false });
  const { text, from, has, before, after } = parseQuery(q);
  if (!text && !from && !has && !before && !after) return NextResponse.json({ results: [], hasMore: false });

  // INPUT #11: 重い検索 (最大 200 件取得＋JS フィルタ) に 30回/分。
  if (isRateLimited(`msg-search:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "検索回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const beforeParam = searchParams.get("before");
  const beforeDate = beforeParam && !Number.isNaN(Date.parse(beforeParam)) ? new Date(beforeParam) : null;
  const beforeIdParam = searchParams.get("beforeId");
  const limit = Math.min(50, Math.max(1, Number(searchParams.get("limit")) || 25));

  const server = await prisma.server.findUnique({
    where: { id: params.id },
    include: {
      channels: { select: { id: true, name: true, type: true, isPrivate: true, allowedRoles: { select: { roleId: true } }, allowedMembers: { select: { serverMemberId: true } } } },
    },
  });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const meMember = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: me, serverId: params.id } },
    include: { roles: { include: { role: true } } },
  });
  if (!meMember) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  const myRoles = meMember.roles.map((r) => r.role);
  const isOwner = server.ownerId === me;
  const visibleChannelIds = server.channels
    .filter((c) => canViewChannel(c, { isOwner, roles: myRoles, serverMemberId: meMember.id }))
    .map((c) => c.id);
  if (visibleChannelIds.length === 0) return NextResponse.json({ results: [], hasMore: false });
  const channelById = new Map(server.channels.map((c) => [c.id, c]));

  const blocks = await prisma.block.findMany({ where: { blockerId: me }, select: { blockedId: true } });
  const blockedIds = new Set(blocks.map((b) => b.blockedId));

  // has: は添付ファイルの拡張子で判定するため、DB では絞れず JS で後処理する。
  // その分だけ広め（200件）に取り、フィルタ後に limit 件へ絞る。
  // カーソル（before）と日付演算子（before:/after:）はどちらも createdAt を使うため AND で合成する。
  const and: any[] = [];
  if (beforeDate) {
    if (beforeIdParam) {
      and.push({ OR: [{ createdAt: { lt: beforeDate } }, { createdAt: beforeDate, id: { lt: beforeIdParam } }] });
    } else {
      and.push({ createdAt: { lt: beforeDate } });
    }
  }
  if (before || after) {
    and.push({ createdAt: { ...(before ? { lte: before } : {}), ...(after ? { gte: after } : {}) } });
  }
  const where: any = {
    channelId: { in: visibleChannelIds },
    ...(and.length ? { AND: and } : {}),
    ...(text ? { content: { contains: text, mode: "insensitive" } } : {}),
    ...(from
      ? {
          user: {
            OR: [
              { username: { contains: from, mode: "insensitive" } },
              { displayName: { contains: from, mode: "insensitive" } },
            ],
          },
        }
      : {}),
  };
  const window_ = await prisma.channelMessage.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 200,
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      channel: { select: { id: true, name: true, type: true } },
    },
  });

  const filtered = window_.filter((m) => {
    if (blockedIds.has(m.userId)) return false;
    if (!has) return true;
    const urls = [...(m.images || []), ...(m.imageUrl ? [m.imageUrl] : [])];
    if (has === "image") return urls.some((u) => getAttachmentKind(u) === "image");
    if (has === "video") return urls.some((u) => getAttachmentKind(u) === "video");
    if (has === "file") return urls.some((u) => getAttachmentKind(u) === "file");
    if (has === "link") return URL_RE.test(m.content);
    return true;
  });
  const results = filtered.slice(0, limit);
  // 2026-11-24 日次 #13: hasMore はフィルタ後の件数だけでは決めない。
  // 200 件ウィンドウが満杯（＝DB 側に続きがありうる）なら、フィルタ後の
  // 件数が limit 以下でも hasMore: true にする。ウィンドウ外の一致を見落とさないため。
  return NextResponse.json({ results, hasMore: filtered.length > limit || window_.length >= 200 });
}
