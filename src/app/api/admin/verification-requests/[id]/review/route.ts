import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { forbiddenControlChars } from "@/lib/validation";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

// 管理者用：認証バッジ申請の審査。承認すると User.isVerified を付与する。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  // C5: JWT クレームではなく DB の isAdmin を再確認する (降格したら即座に権限を失う)。
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "管理者専用です" }, { status: 403 });
  // 2026-11-27 連続スイープ #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const action = body.action;
  if (action !== "approve" && action !== "reject") {
    return NextResponse.json({ error: "action が不正です" }, { status: 400 });
  }
  const request = await prisma.verificationRequest.findUnique({ where: { id: params.id } });
  if (!request) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (request.status !== "pending") {
    return NextResponse.json({ error: "すでに審査済みです" }, { status: 400 });
  }
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : null;
  // 2026-11-27 連続スイープ #20: adminNote は申請者に表示されるため、制御文字を 400 にする。
  if (note !== null && !forbiddenControlChars.test(note)) {
    return NextResponse.json({ error: "審査メモに制御文字は使用できません" }, { status: 400 });
  }
  // 2026-11-22 2341 #3: 審査と同時に、同ユーザーの他の審査待ち行を掃除する
  // (二重申請レースで重複した行。承認済みユーザーに stale な審査待ち行が
  // 残ると管理者一覧に並び続ける)。却下時も同様に掃除し、再申請は審査済みの
  // この行を基準に 7 日制限がかかる。
  // 2026-11-26 日次 #12: isVerified の付与も同じトランザクションに入れる
  // (user.update だけ失敗するとバッジなしの承認済み状態になるため)。
  const ops: any[] = [
    prisma.verificationRequest.update({
      where: { id: params.id },
      data: {
        status: action === "approve" ? "approved" : "rejected",
        adminNote: note || null,
        reviewedBy: session.user.id,
        reviewedAt: new Date(),
      },
    }),
    prisma.verificationRequest.deleteMany({
      where: { userId: request.userId, status: "pending", id: { not: params.id } },
    }),
  ];
  if (action === "approve") {
    ops.push(prisma.user.update({ where: { id: request.userId }, data: { isVerified: true } }));
  }
  const [updated] = await prisma.$transaction(ops);
  return NextResponse.json(updated);
}
