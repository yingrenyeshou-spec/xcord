import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { logImageUrlSchema } from "@/lib/validation";
import { hasImageExtension } from "@/lib/imagekitUrl";
import { BDR_REACTION_EMOJIS } from "@/lib/bdrReactions";

const isBaseEmoji = (v: unknown): v is string =>
  typeof v === "string" && (BDR_REACTION_EMOJIS as readonly string[]).includes(v);

// GET: 自分の自作絵文字 { realmojis: { "❤️": url, ... } }
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  if (isRateLimited(`bdr:realmoji:get:${meId}`, 60, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const rows = await prisma.bdrRealmoji.findMany({
    where: { userId: meId },
    select: { emoji: true, imageUrl: true },
    take: 20,
  });
  const realmojis: Record<string, string> = {};
  for (const r of rows) realmojis[r.emoji] = r.imageUrl;
  return NextResponse.json({ realmojis });
}

// POST {emoji, url}: 自撮り写真を絵文字に割り当てる (作り直しは差し替え)
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  if (isRateLimited(`bdr:realmoji:set:${meId}`, 30, 60 * 60_000)) {
    return NextResponse.json({ error: "作りすぎです。少し待ってください" }, { status: 429 });
  }
  let body: any;
  try { body = await parseJsonBody(req); }
  catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!isBaseEmoji(body?.emoji)) return NextResponse.json({ error: "絵文字を選んでください" }, { status: 400 });
  const url = logImageUrlSchema.safeParse(body?.url);
  if (!url.success || !hasImageExtension(url.data)) return NextResponse.json({ error: "写真を確認してください" }, { status: 400 });
  const row = await prisma.bdrRealmoji.upsert({
    where: { userId_emoji: { userId: meId, emoji: body.emoji } },
    create: { userId: meId, emoji: body.emoji, imageUrl: url.data },
    update: { imageUrl: url.data },
    select: { emoji: true, imageUrl: true },
  });
  // 既に付けている同じ絵文字の反応 (今日分) も新しい写真に差し替える。
  await prisma.bdrReaction.updateMany({
    where: { userId: meId, emoji: row.emoji },
    data: { imageUrl: row.imageUrl },
  }).catch(() => {});
  return NextResponse.json({ emoji: row.emoji, imageUrl: row.imageUrl });
}

// DELETE ?emoji=❤️ : 自作絵文字を消して標準の絵文字に戻す
export async function DELETE(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  if (isRateLimited(`bdr:realmoji:del:${meId}`, 60, 60 * 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます" }, { status: 429 });
  }
  const emoji = new URL(req.url).searchParams.get("emoji");
  if (!isBaseEmoji(emoji)) return NextResponse.json({ error: "絵文字を選んでください" }, { status: 400 });
  await prisma.bdrRealmoji.deleteMany({ where: { userId: meId, emoji } });
  await prisma.bdrReaction.updateMany({ where: { userId: meId, emoji }, data: { imageUrl: null } }).catch(() => {});
  return NextResponse.json({ ok: true });
}
