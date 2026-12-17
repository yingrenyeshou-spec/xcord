import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";
import { forbiddenControlChars } from "@/lib/validation";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

// サイトのアップデート内容のキュー管理。ここに貯めた内容を、
// 1日1回(24:00・日本時間)にXcordアカウントがまとめて投稿する(src/lib/siteUpdates.ts)。
export async function GET(req: Request) {
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  if (!(await requireAdminSession())) return NextResponse.json({ error: "権限なし" }, { status: 403 });

  // 2026-11-26 日次 #11: 未投稿メモを先に返す。日次投稿は古い未投稿 30 件から
  // 投稿するため、従来の最新 50 件打ち切りでは古い未投稿メモが管理画面に
  // 出なくなり削除もできなくなっていた。カーソルページングも併せて付け、
  // 50 件を超えた分は「もっと見る」で辿れるようにする。
  // 2026-12-17 日次 #4: Postgres の ASC は既定で NULLS LAST のため、
  // postedAt:"asc" だけでは未投稿が最後に回っていた。nulls:"first" を
  // 明示し、投稿済み最新5件は別クエリで desc 取得して postedNotes で返す
  // (一覧の先頭50件から slice すると最古の投稿済みが出てしまうため)。
  const url = new URL(req.url);
  const cursor = url.searchParams.get("cursor") || undefined;
  // 2026-11-27 連続スイープ #18: 存在しない cursor では Prisma が P2025 を
  // 投げて 500 になるため、400 に変換する。
  let notes;
  try {
    notes = await prisma.siteUpdateNote.findMany({
      orderBy: [{ postedAt: { sort: "asc", nulls: "first" } }, { createdAt: "desc" }],
      take: 50,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
  } catch (e: any) {
    if (e?.code === "P2025") return NextResponse.json({ error: "指定されたカーソルが見つかりません" }, { status: 400 });
    throw e;
  }
  const postedNotes = await prisma.siteUpdateNote.findMany({
    where: { postedAt: { not: null } },
    orderBy: [{ postedAt: "desc" }, { createdAt: "desc" }],
    take: 5,
  });
  const nextCursor = notes.length === 50 ? notes[notes.length - 1].id : null;
  return NextResponse.json({ notes, nextCursor, postedNotes });
}

export async function POST(req: Request) {
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  const session = await requireAdminSession();
  if (!session?.user?.id) return NextResponse.json({ error: "権限なし" }, { status: 403 });

  // 2026-11-26 日次 #8: 放送 (broadcast) と同じく作成レート制限を付ける
  // (侵害・誤動作した管理者による連打防止。放送と同じ 5 回/時)。
  if (isRateLimited(`admin-update-notes:${session.user.id}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "お知らせメモの追加回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  // 2026-11-27 連続スイープ #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const content = String(body.content || "").trim().slice(0, 300);
  if (!content) return NextResponse.json({ error: "内容が空です" }, { status: 400 });
  // 2026-11-26 日次 #8: 放送と同じく制御文字を 400 にする。メモ内容は
  // siteUpdates.ts で AI 告知文に整形され @Xcord の公開投稿になるため。
  if (!forbiddenControlChars.test(content)) {
    return NextResponse.json({ error: "内容に制御文字は使用できません" }, { status: 400 });
  }

  const note = await prisma.siteUpdateNote.create({ data: { content } });
  return NextResponse.json(note);
}
