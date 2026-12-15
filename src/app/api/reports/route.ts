import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { safeText } from "@/lib/validation";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

const TARGET_TYPES = new Set(["post", "user", "channel_message"]);
const REASONS = new Set(["スパム", "嫌がらせ・いじめ", "不適切なコンテンツ", "なりすまし", "その他"]);

// POST /api/reports  body: { targetType, targetId, reason, details? }
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  if (isRateLimited(`report:${me}`, 10, 3_600_000)) {
    return NextResponse.json({ error: "通報の送信回数が多すぎます。しばらく待ってください" }, { status: 429 });
  }

  // 2026-12-15 連続スイープ 0141 #1: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413。
  // チャンク転送でも上限が効く)。不正 JSON・空ボディは従来通り {} 扱い。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const targetType = typeof body.targetType === "string" ? body.targetType : "";
  const targetId = typeof body.targetId === "string" ? body.targetId : "";
  const reason = typeof body.reason === "string" ? body.reason : "";
  // 2026-11-27 連続スイープ #29: details に safeText(500) を適用する (既存の長さ上限 500 に合わせる)。
  const details = typeof body.details === "string" ? body.details.trim().slice(0, 500) : null;
  if (details && !safeText(500).safeParse(details).success) {
    return NextResponse.json({ error: "通報内容に制御文字は使用できません" }, { status: 400 });
  }
  if (!TARGET_TYPES.has(targetType) || !targetId) return NextResponse.json({ error: "通報対象が不正です" }, { status: 400 });
  if (!REASONS.has(reason)) return NextResponse.json({ error: "通報理由を選択してください" }, { status: 400 });

  // 対象が存在するか確認する（存在しない ID の通報は受け付けない）。
  const exists =
    targetType === "post"
      ? await prisma.post.findUnique({ where: { id: targetId }, select: { id: true } })
      : targetType === "user"
        ? await prisma.user.findUnique({ where: { id: targetId }, select: { id: true } })
        : await prisma.channelMessage.findUnique({ where: { id: targetId }, select: { id: true } });
  if (!exists) return NextResponse.json({ error: "通報対象が見つかりません" }, { status: 404 });
  if (targetType === "user" && targetId === me) return NextResponse.json({ error: "自分を通報することはできません" }, { status: 400 });

  // 対応中の通報が既にある場合は重複して作らない。
  const existing = await prisma.report.findFirst({ where: { reporterId: me, targetType, targetId, status: "open" }, select: { id: true } });
  if (existing) return NextResponse.json({ alreadyReported: true, id: existing.id });

  // 2026-12-13 連続スイープ 0341 #20: 上の findFirst チェックだけでは
  // 同時通報 (2タブ等) で両方が通過して重複していた。部分ユニーク
  // インデックス (migration 20261213040000_report_open_unique) で
  // open の重複を DB 側でも弾き、P2002 は既存チェックと同じ
  // alreadyReported 応答にする (マイグレーション未適用時は従来通り)。
  try {
    const report = await prisma.report.create({
      data: { reporterId: me, targetType, targetId, reason, details: details || null },
      select: { id: true, createdAt: true },
    });
    return NextResponse.json({ ok: true, id: report.id });
  } catch (e: any) {
    if (e?.code === "P2002") {
      const raced = await prisma.report.findFirst({
        where: { reporterId: me, targetType, targetId, status: "open" },
        select: { id: true },
      });
      if (raced) return NextResponse.json({ alreadyReported: true, id: raced.id });
    }
    throw e;
  }
}
