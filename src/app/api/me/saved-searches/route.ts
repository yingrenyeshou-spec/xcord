import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { safeText } from "@/lib/validation";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { normalizeSavedSearchQuery } from "@/lib/savedSearchQuery";

// GET /api/me/saved-searches → 保存した検索一覧（新しい順）
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-12 連続スイープ 2341 #24: GET にも 30回/分の制限。
  if (isRateLimited(`saved-search:get:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const saved = await prisma.savedSearch.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
    select: { id: true, query: true, createdAt: true },
  });
  return NextResponse.json({ saved });
}

// POST /api/me/saved-searches  body: { query } （最大25件、重複は既存のものを返す）
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-29 連続スイープ 1541 #23: 空・制御文字チェックをレート制限より先に行う。
  // 従来は空送信でも枠を消費していた（10回/分のため空送信 10 回で正規の保存が 1 分間できなくなった）。
  // 2026-12-12 連続スイープ 2341 #14: parseJsonBody (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  // 2026-11-21 B2 (0741 #6): 検索自体が大文字小文字を区別しないため、
  // 保存時も小文字に正規化する ("IVE" と "ive" の二重保存を防ぐ)。
  // 既存の混在表記の行も拾えるよう、重複判定は insensitive で行う。
  // 2026-11-29 連続スイープ 2341 #33: 上限を超える入力は 400 にする。
  // 従来は slice(0, 200) で黙って切り捨てて保存していたため、ユーザーは
  // 全文が保存されたと思い込んでいた。
  const rawQuery = typeof body.query === "string" ? body.query.trim() : "";
  if (rawQuery.length > 200) return NextResponse.json({ error: "保存できる検索は200文字までです" }, { status: 400 });
  // 2026-12-07 連続スイープ 2341 #23: 内部の空白も1つの半角スペースに
  // 潰してから保存する（"a  b" と "a b"・全角スペース違いの二重保存を
  // 防ぐ。\s には全角スペース U+3000 も含まれる）。
  // 2026-12-15 連続スイープ 0741 #22: ただし引用符内の空白は保持する
  // (フレーズ検索の意味が変わるため。探索ページの判定と共有関数)。
  const query = normalizeSavedSearchQuery(rawQuery);
  if (!query) return NextResponse.json({ error: "検索語が必要です" }, { status: 400 });
  // 2026-11-27 連続スイープ #30: query に safeText(200) を適用する (既存の長さ上限 200 に合わせる)。
  if (!safeText(200).safeParse(query).success) {
    return NextResponse.json({ error: "検索語に制御文字は使用できません" }, { status: 400 });
  }
  // 保存した検索の作成は 1 分に 10 回まで (連打・並列リクエストのバースト防止)。
  if (isRateLimited(`saved-search:create:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "保存回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-11-20 07:41 #14: 件数チェック→作成のレースを防ぐため、ユーザー単位の
  // アドバイザリロックで直列化してから件数を数え直す (channels/route.ts と同じ方式)。
  let saved;
  let alreadySaved = false;
  try {
    saved = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"saved-search:" + session.user.id}))`;
      // 2026-12-13 連続スイープ 2341 #15: 既存確認もロック内で
      // 行う。従来はロック外で、上限付近の並行保存では既存行が
      // あるのに片方が上限エラーになった。
      const existing = await tx.savedSearch.findFirst({
        where: { userId: session.user.id, query: { equals: query, mode: "insensitive" } },
        select: { id: true, query: true, createdAt: true },
      });
      if (existing) {
        alreadySaved = true;
        return existing;
      }
      const count = await tx.savedSearch.count({ where: { userId: session.user.id } });
      if (count >= 25) throw new Error("SAVED_SEARCH_LIMIT");
      return tx.savedSearch.create({
        data: { userId: session.user.id, query },
        select: { id: true, query: true, createdAt: true },
      });
    });
  } catch (err: any) {
    if (err?.message === "SAVED_SEARCH_LIMIT") {
      return NextResponse.json({ error: "保存できる検索は25件までです" }, { status: 400 });
    }
    // 並走する POST が先に同じ検索を保存した場合 (P2002) は、既存行を返して 200 にする (500 にしない)。
    if (err?.code === "P2002") {
      const dup = await prisma.savedSearch.findUnique({
        where: { userId_query: { userId: session.user.id, query } },
        select: { id: true, query: true, createdAt: true },
      });
      if (dup) return NextResponse.json({ saved: dup, alreadySaved: true });
    }
    throw err;
  }
  return NextResponse.json(alreadySaved ? { saved, alreadySaved: true } : { saved });
}
