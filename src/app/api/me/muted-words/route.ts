import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { forbiddenControlChars } from "@/lib/validation";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// GET /api/me/muted-words → 自分のミュートワード一覧
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-06 連続スイープ 0741 #12: POST と同じ 30回/分のユーザー単位
  // バケットを GET にも付ける (リスト取得の連打で制限を食い潰さないため)。
  // 2026-12-12 連続スイープ 2341 #24: GET と POST でバケットを分ける
  // (取得の連打で追加枠を食い潰さないため)。
  if (isRateLimited(`muted-words-get:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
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
  // 2026-12-12 連続スイープ 2341 #14: parseJsonBody (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  // 2026-11-29 連続スイープ 2341 #33: 上限を超える入力は 400 にする。
  // 従来は slice(0, 100) で黙って切り捨てて保存していたため、ユーザーは
  // 全文が保存されたと思い込んでいた。
  const rawWord = typeof body.word === "string" ? body.word.trim() : "";
  if (rawWord.length > 100) return NextResponse.json({ error: "ミュートワードは100文字までです" }, { status: 400 });
  // 2026-12-06 連続スイープ 0741 #9: 保存時に小文字化する (保存済み検索と
  // 同じ方式)。一致判定は両辺を小文字化した部分一致のため、「Cat」と
  // 「cat」が別行として 2 枠消費するのを防ぐ。
  const word = rawWord.toLowerCase();
  if (!word) return NextResponse.json({ error: "単語を入力してください" }, { status: 400 });
  if (!forbiddenControlChars.test(word)) {
    return NextResponse.json({ error: "制御文字は使用できません" }, { status: 400 });
  }
  if (isRateLimited(`muted-words:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 既存の大文字混じり行 ("Cat") も大文字小文字を区別せず拾い、重複登録
  // しない (保存済み検索と同じ insensitive 判定)。マイグレーション無しで
  // 吸収する: 一致判定は小文字化のため、既存行の表記が残ってもフィルタ
  // 効果は同じ。既存行がある場合はそれを返し、件数にも数えない。
  const existing = await prisma.mutedWord.findFirst({
    where: { userId: session.user.id, word: { equals: word, mode: "insensitive" } },
    select: { id: true, word: true, createdAt: true },
  });
  if (existing) return NextResponse.json({ word: existing });
  // 2026-11-22 2341 #4: 件数確認→作成のレースを防ぐため、ユーザー単位の
  // アドバイザリロックで直列化してから件数を数え直す
  // (saved-searches / close-friends と同じ方式)。並走する追加で
  // 100 件を超えて登録できていた。
  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"muted-words:" + session.user.id}))`;
      // 2026-12-13 連続スイープ 1541 #50: ロック内で既存確認をやり直す。
      // 従来は上限ちょうどで同じ単語が並走登録されると、片方が
      // 冪等応答でなく上限エラーになっていた。
      const existingInTx = await tx.mutedWord.findFirst({
        where: { userId: session.user.id, word: { equals: word, mode: "insensitive" } },
        select: { id: true, word: true, createdAt: true },
      });
      if (existingInTx) return existingInTx;
      const count = await tx.mutedWord.count({ where: { userId: session.user.id } });
      if (count >= 100) throw new Error("MUTED_WORDS_LIMIT");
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
  // 2026-12-12 連続スイープ 2341 #14/#24: parseJsonBody 化＋DELETE
  // にも 30回/分の制限 (従来は無制限)。
  if (isRateLimited(`muted-words-delete:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (typeof body.id !== "string") return NextResponse.json({ error: "指定が不正です" }, { status: 400 });
  await prisma.mutedWord.deleteMany({ where: { id: body.id, userId: session.user.id } });
  return NextResponse.json({ ok: true });
}
