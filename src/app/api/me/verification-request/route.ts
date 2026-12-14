import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { forbiddenControlChars } from "@/lib/validation";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// 認証バッジの申請（B-48）。自分の申請状態の確認と新規申請。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-07 blitz C1 (2341 #13): 兄弟ルートと同じユーザー単位
  // 30回/分のバケットを付ける。POST の `verification-request:` バケット
  // (3回/日) とは別キーにする (状態確認の連打で申請枠を食い潰さないため)。
  if (isRateLimited(`verification-request-get:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const me = await prisma.user.findUnique({ where: { id: session.user.id }, select: { isVerified: true } });
  // 2026-12-13 連続スイープ 0741 #13: 申請者本人に必要なフィールドだけ
  // 返す。従来は select なしで審査者のユーザー ID (reviewedBy) まで
  // 申請者に渡っていた。
  const latest = await prisma.verificationRequest.findFirst({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
    select: { id: true, status: true, reason: true, adminNote: true, createdAt: true, reviewedAt: true },
  });
  return NextResponse.json({ isVerified: !!me?.isVerified, request: latest });
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-29 連続スイープ 0741 #8: reason の必須・制御文字チェックは
  // レート制限より先に行う。従来は空の申請でも 400 になる前に枠を消費し、
  // 空送信 3 回で当日は正しい申請もできなくなっていた。
  // 2026-12-12 連続スイープ 2341 #14: parseJsonBody (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  // 2026-11-29 連続スイープ 1541 #24: reason は文字列を要求する。従来は
  // String() 強制で reason: 12345 が "12345"、{} が "[object Object]" として正規の申請
  // として保存されていた。空文字・配列は従来どおり 400。
  if (typeof body.reason !== "string") return NextResponse.json({ error: "申請理由を書いてください" }, { status: 400 });
  // 2026-12-13 連続スイープ 1541 #58: 500字超は無言切り捨てせず 400。
  if (body.reason.trim().length > 500) {
    return NextResponse.json({ error: "申請理由は500文字までです" }, { status: 400 });
  }
  const reason = body.reason.trim();
  if (!reason) return NextResponse.json({ error: "申請理由を書いてください" }, { status: 400 });
  if (!forbiddenControlChars.test(reason)) return NextResponse.json({ error: "申請理由に制御文字は使用できません" }, { status: 400 });
  // 申請は 1 日 3 回まで。
  if (isRateLimited(`verification-request:${session.user.id}`, 3, 24 * 60 * 60_000)) {
    return NextResponse.json({ error: "申請回数が多すぎます。明日以降にお試しください" }, { status: 429 });
  }
  // 2026-11-22 2341 #3: pending 確認→作成のレースを防ぐため、ユーザー単位の
  // アドバイザリロックで直列化してから pending を数え直す
  // (saved-searches と同じ方式)。上の早期チェックは通常時の高速路で、
  // ここでの再確認がレースを塞ぐ。二重申請が残っても審査時に掃除する
  // (review route 側の対応と併用)。
  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"verification-request:" + session.user.id}))`;
      // 2026-12-13 連続スイープ 2341 #10: isVerified・却下後7日も
      // ロック内で再確認する。従来は pending のみで、審査承認・
      // 却下と競合すると認証済み／却下直後の再申請が通った。
      // 早期 DB 確認は廃止し、検証→試行制限→ロック内確認の順にする。
      const meInTx = await tx.user.findUnique({
        where: { id: session.user.id },
        select: { isVerified: true },
      });
      if (meInTx?.isVerified) throw new Error("VERIFICATION_ALREADY_VERIFIED");
      const pendingInTx = await tx.verificationRequest.findFirst({
        where: { userId: session.user.id, status: "pending" },
      });
      if (pendingInTx) throw new Error("VERIFICATION_PENDING");
      const latestRejected = await tx.verificationRequest.findFirst({
        where: { userId: session.user.id, status: "rejected" },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true, reviewedAt: true },
      });
      const rejectedAt = latestRejected?.reviewedAt ?? latestRejected?.createdAt;
      if (rejectedAt && Date.now() - new Date(rejectedAt).getTime() < 7 * 24 * 60 * 60_000) {
        throw new Error("VERIFICATION_REJECTED_COOLDOWN");
      }
      return tx.verificationRequest.create({
        data: { userId: session.user.id, reason },
      });
    });
  } catch (err: any) {
    if (err?.message === "VERIFICATION_ALREADY_VERIFIED") {
      return NextResponse.json({ error: "すでに認証済みです" }, { status: 400 });
    }
    if (err?.message === "VERIFICATION_PENDING") {
      return NextResponse.json({ error: "審査中の申請があります" }, { status: 400 });
    }
    if (err?.message === "VERIFICATION_REJECTED_COOLDOWN") {
      return NextResponse.json({ error: "却下された申請の再申請は7日後から可能です" }, { status: 400 });
    }
    throw err;
  }
  return NextResponse.json(created, { status: 201 });
}
