import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// GET /api/dm/[userId]/request → 自分と相手の間のメッセージ申請の状態。
// { status: "pending" | "accepted" | "declined" | "cancelled" | null, direction: "incoming" | "outgoing" | null }
// 2026-12-13 1341 #3: cancelled は送信者が取り消した状態 (却下とは別)。
export async function GET(_req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  const other = params.userId;

  // 2026-12-11 連続スイープ 2141 #6: 申請状態 GET にも他の DM GET と同じ
  // 30回/分を付ける（履歴 GET・/api/dm 一覧・requests 一覧と同型）。
  if (isRateLimited(`dm-request-state:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "申請状態の取得が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-11-22 1341 #9: ブロック関係では申請の有無・状態・方向が読めないようにする。
  // 承認 POST 側は 11-21 #7 で修正済みだったが、GET 側に確認が無く、ブロックした側・
  // された側のどちらからでも {status, direction} が読めた。
  const targetUser = await prisma.user.findUnique({ where: { id: other }, select: { id: true } });
  if (!targetUser) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: me, blockedId: other },
        { blockerId: other, blockedId: me },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のため表示できません" }, { status: 403 });

  // 2026-12-06 1341 #1: 両方向に DMRequest 行があると findFirst の返り値が
  // 不定になり、却下済みの古い行が返ると承認バナーが出ないまま履歴 GET が
  // 403 になる。相手からの pending (incoming) を明示的に先に見る。
  // 無ければ従来通りどちらかの方向の行を返す。
  const incomingPending = await prisma.dMRequest.findFirst({
    where: { fromUserId: other, toUserId: me, status: "pending" },
    select: { status: true, fromUserId: true },
  });
  // 2026-12-08 0541 #3: フォールバックにも orderBy を付ける。無いと古い
  // 却下行が返り、生きている承認待ちのバナーが消えることがある。
  // 2026-12-11 連続スイープ 0541 DM #3: フォールバックでも pending を
  // 優先する。両方向に行があると、却下済みの新しい行が生きている pending
  // を隠し、「承認待ち」バナーと取り消しボタンが消える。pending が
  // どちら向きにも無いときだけ最新の行を返す。
  const pendingEither = await prisma.dMRequest.findFirst({
    where: {
      OR: [{ fromUserId: me, toUserId: other }, { fromUserId: other, toUserId: me }],
      status: "pending",
    },
    orderBy: { createdAt: "desc" },
    select: { status: true, fromUserId: true },
  });
  // 2026-12-14 連続スイープ 1341 次点: accepted は、より新しい
  // declined / cancelled より優先する。従来は最新行を返し、成立済み
  // 会話なのに却下表示・バナーが出ることがあった。
  const acceptedEither = await prisma.dMRequest.findFirst({
    where: {
      OR: [{ fromUserId: me, toUserId: other }, { fromUserId: other, toUserId: me }],
      status: "accepted",
    },
    orderBy: { createdAt: "desc" },
    select: { status: true, fromUserId: true },
  });
  const request =
    incomingPending ??
    pendingEither ??
    acceptedEither ??
    (await prisma.dMRequest.findFirst({
      where: { OR: [{ fromUserId: me, toUserId: other }, { fromUserId: other, toUserId: me }] },
      orderBy: { createdAt: "desc" },
      select: { status: true, fromUserId: true },
    }));
  if (!request) return NextResponse.json({ status: null, direction: null });
  return NextResponse.json({
    status: request.status,
    direction: request.fromUserId === me ? "outgoing" : "incoming",
  });
}
