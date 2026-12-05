import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { forbiddenControlChars } from "@/lib/validation";

// GET /api/me/muted-words → 自分のミュートワード一覧
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const words = await prisma.mutedWord.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
    select: { id: true, word: true, createdAt: true },
  });
  return NextResponse.json({ words });
}

// POST /api/me/muted-words  body: { word }
// 上限 100 語 (保存した検索 25 件・リスト 50 個などと同様の上限)。
// 既存ワードの再登録は件数に数えない。
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-29 連続スイープ 1541 #23: 空・制御文字チェックをレート制限より先に行う。
  // 従来は空送信でも枠を消費していた。
  const body = await req.json().catch(() => ({}));
  // 2026-11-29 連続スイープ 2341 #33: 上限を超える入力は 400 にする。
  // 従来は slice(0, 100) で黙って切り捨てて保存していたため、ユーザーは
  // 全文が保存されたと思い込んでいた。
  const rawWord = typeof body.word === "string" ? body.word.trim() : "";
  if (rawWord.length > 100) return NextResponse.json({ error: "ミュートワードは100文字までです" }, { status: 400 });
  const word = rawWord;
  if (!word) return NextResponse.json({ error: "単語を入力してください" }, { status: 400 });
  if (!forbiddenControlChars.test(word)) {
    return NextResponse.json({ error: "制御文字は使用できません" }, { status: 400 });
  }
  if (isRateLimited(`muted-words:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const existing = await prisma.mutedWord.findUnique({
    where: { userId_word: { userId: session.user.id, word } },
    select: { id: true },
  });
  // 2026-11-22 2341 #4: 件数確認→作成のレースを防ぐため、ユーザー単位の
  // アドバイザリロックで直列化してから件数を数え直す
  // (saved-searches / close-friends と同じ方式)。並走する追加で
  // 100 件を超えて登録できていた。
  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"muted-words:" + session.user.id}))`;
      if (!existing) {
        const count = await tx.mutedWord.count({ where: { userId: session.user.id } });
        if (count >= 100) throw new Error("MUTED_WORDS_LIMIT");
      }
      return tx.mutedWord.upsert({
        where: { userId_word: { userId: session.user.id, word } },
        update: {},
        create: { userId: session.user.id, word },
        select: { id: true, word: true, createdAt: true },
      });
    });
  } catch (err: any) {
    if (err?.message === "MUTED_WORDS_LIMIT") {
      return NextResponse.json({ error: "ミュートワードは 100 個までです" }, { status: 400 });
    }
    throw err;
  }
  return NextResponse.json({ word: created });
}

// DELETE /api/me/muted-words  body: { id }
export async function DELETE(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  if (typeof body.id !== "string") return NextResponse.json({ error: "指定が不正です" }, { status: 400 });
  await prisma.mutedWord.deleteMany({ where: { id: body.id, userId: session.user.id } });
  return NextResponse.json({ ok: true });
}
