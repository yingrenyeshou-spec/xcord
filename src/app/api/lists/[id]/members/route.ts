import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// P2-3: リストへのメンバー追加・削除。すべて所有者のみ。
// POST { username } — username で指定して追加 (自分自身も追加できる)。
// DELETE ?userId= — メンバーを外す。
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await params;
  // 2026-12-13 連続スイープ 2341 #57: 試行制限は 1MB ボディのパース前に
  // 置く。従来は制限超過でも毎回パースしていた (空送信で枠を消費する
  // 点は、不正ボディ連打でパースを踏ませない方を優先する)。
  if (isRateLimited(`list-member-add:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "追加が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-12 日次 #13: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  // DM ルートと同じ方式。不正 JSON・空ボディは parseJsonBody が null を返すため、
  // 従来と同じ「リクエストの形式が不正です」400 にする。
  let body: any = null;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  // 2026-11-20 07:41 #17: ユーザー名は小文字で保存されているため、入力も
  // 小文字化して照合する (@Alice でも見つかる)。
  // 2026-12-13 連続スイープ 0741 #42: username の型・長さを検証する。
  // 従来は String() 型強制で最大1MB文字列がそのまま DB 照合へ行っていた。
  // ユーザー名は最大20文字 (usernameSchema) のため、@ 付きでも21文字まで。
  if (typeof body?.username !== "string") {
    return NextResponse.json({ error: "ユーザー名が必要です" }, { status: 400 });
  }
  const username = body.username.trim().replace(/^@/, "").toLowerCase();
  if (!username) return NextResponse.json({ error: "ユーザー名が必要です" }, { status: 400 });
  if (username.length > 20) {
    return NextResponse.json({ error: "ユーザー名が長すぎます" }, { status: 400 });
  }
  const list = await prisma.userList.findUnique({
    where: { id },
    include: { _count: { select: { members: true } } },
  });
  if (!list || list.ownerId !== session.user.id) {
    return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  }
  const target = await prisma.user.findUnique({
    where: { username },
    select: { id: true, username: true, displayName: true, avatarUrl: true },
  });
  if (!target) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  // ブロック関係がある相手はリストに追加できない (フォロー POST と同じ双方向確認)。
  const blocked = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: target.id },
        { blockerId: target.id, blockedId: session.user.id },
      ],
    },
    select: { id: true },
  });
  // 2026-12-12 連続スイープ 2341 #39: ブロック関係を明示エラーで
  // 返すと、存在しないユーザーの 404 と区別できて存在確認になる。
  // 不存在と同じ 404・同じ文言に寄せる (追加できないこと自体は同じ)。
  if (blocked) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  // 2026-11-28 日次 #16: 500 件上限のチェックは新規追加のときだけ行う。
  // 従来はリスト取得直後の早期チェックで、既存メンバーの再追加も弾いていた。
  // トランザクション内の数え直しがレース対策の本丸で、ここは高速化の目安。
  const alreadyMemberFast = await prisma.userListMember.findUnique({
    where: { listId_userId: { listId: id, userId: target.id } },
    select: { userId: true },
  });
  if (!alreadyMemberFast && list._count.members >= 500) {
    return NextResponse.json({ error: "リストのメンバーは 500 人までです" }, { status: 400 });
  }
  // 2026-11-28 日次 #16: try の外の 201 返却でも alreadyMember を読むため、
  // 結果は try の外で宣言する。
  let result: { added: boolean; alreadyMember: boolean } | null = null;
  try {
    // 2026-11-20 07:41 #14: 500 件上限のチェック→追加のレースを防ぐため、
    // リスト単位のアドバイザリロックで直列化してから件数を数え直す
    // (channels/route.ts と同じ方式)。upsert は冪等だが、別ユーザーの
    // 並走追加では件数チェックだけでは防げない。
    // 2026-11-28 日次 #16: 既存メンバーかどうかをロック内で確認して返す。
    // upsert は冪等で既存か分からないため、再追加が無言の 201 成功になっていた。
    // 500 件上限のチェックは新規追加のときだけ行う（既存の再追加は枠を使わない）。
    result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"list-members:" + id}))`;
      const existing = await tx.userListMember.findUnique({
        where: { listId_userId: { listId: id, userId: target.id } },
        select: { userId: true },
      });
      if (!existing) {
        const count = await tx.userListMember.count({ where: { listId: id } });
        if (count >= 500) return { added: false, alreadyMember: false };
      }
      await tx.userListMember.upsert({
        where: { listId_userId: { listId: id, userId: target.id } },
        create: { listId: id, userId: target.id },
        update: {},
      });
      return { added: true, alreadyMember: !!existing };
    });
    if (!result.added) {
      return NextResponse.json({ error: "リストのメンバーは 500 人までです" }, { status: 400 });
    }
  } catch (err) {
    return prismaErrorResponse(err, "POST /api/lists/[id]/members");
  }
  return NextResponse.json({ ok: true, user: target, alreadyMember: result?.alreadyMember ?? false }, { status: 201 });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await params;
  const { searchParams } = new URL(req.url);
  const userId = (searchParams.get("userId") || "").trim();
  if (!userId) return NextResponse.json({ error: "userId が必要です" }, { status: 400 });
  // 2026-12-13 連続スイープ 2341 #58: cuid 長 (25文字) 超過は 400。
  if (userId.length > 25) return NextResponse.json({ error: "userId が不正です" }, { status: 400 });
  // 2026-11-29 連続スイープ 2341 S5: userId 検証をレート制限より前に移す。
  // 従来は欠落した削除でも 10回/分の枠を消費していた。認証チェックの
  // 順序は変えない。
  // 2026-11-21 B2 (daily #17): メンバー削除の連打を防ぐ (POST と同じ 10回/分)。
  if (isRateLimited(`list-member-remove:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "削除が多すぎます。少し待ってください" }, { status: 429 });
  }
  const list = await prisma.userList.findUnique({ where: { id }, select: { ownerId: true } });
  if (!list || list.ownerId !== session.user.id) {
    return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  }
  await prisma.userListMember.deleteMany({ where: { listId: id, userId } });
  return NextResponse.json({ ok: true });
}
