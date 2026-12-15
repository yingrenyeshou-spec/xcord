import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { DISAPPEAR_SECONDS_OPTIONS } from "@/lib/dmPrivacy";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

// GET /api/dm/[userId]/privacy — この相手との DM のプライバシー設定。
// POST /api/dm/[userId]/privacy { disappearSeconds?, screenshotProtection? } — 変更。
// disappearSeconds は送信者が送るメッセージの消去までの秒数 (0 = 消えない)。
// screenshotProtection はスクショ防止 (サーバーは保存・返却のみで、制御はクライアント側)。
export async function GET(_req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-12-12 連続スイープ 2141 DM #13: グループ版 GET と同じく
  // ユーザー単位 30回/分。従来は無制限だった。キーは POST の
  // dm-privacy (10回/分) と分け、取得で変更枠を食わないようにする。
  if (isRateLimited(`dm-privacy-get:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const partner = await prisma.user.findUnique({ where: { id: params.userId }, select: { id: true } });
  if (!partner) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  // 2026-12-15 連続スイープ 0541 DM #7: GET にも POST と同じ
  // 双方向ブロック確認を入れる。従来はブロック相手・無関係相手にも
  // 相手側のスクショ防止設定 (partnerScreenshotProtection) を返した。
  if (params.userId !== me) {
    const blocked = await prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: me, blockedId: params.userId },
          { blockerId: params.userId, blockedId: me },
        ],
      },
      select: { id: true },
    });
    if (blocked) return NextResponse.json({ error: "このユーザーとの DM は利用できません" }, { status: 403 });
  }
  const [setting, partnerSetting] = await Promise.all([
    prisma.dMNotifySetting.findUnique({
      where: { userId_partnerId: { userId: me, partnerId: params.userId } },
    }),
    prisma.dMNotifySetting.findUnique({
      where: { userId_partnerId: { userId: params.userId, partnerId: me } },
      select: { screenshotProtection: true },
    }),
  ]);
  // 2026-12-14 連続スイープ 1341 #6: スクショ防止は両方向 OR で
  // 返す。従来は自分の行だけ返し、有効化した本人の画面にしか
  // 効かなかった (プッシュ/一覧秘匿の「どちらかON」と不整合)。
  // 自分の設定値は ownScreenshotProtection で別に返す (トグル表示用)。
  const ownScreenshotProtection = setting?.screenshotProtection ?? false;
  const partnerScreenshotProtection = partnerSetting?.screenshotProtection ?? false;
  return NextResponse.json({
    level: setting?.level ?? "all",
    disappearSeconds: setting?.disappearSeconds ?? 0,
    screenshotProtection: ownScreenshotProtection || partnerScreenshotProtection,
    ownScreenshotProtection,
    partnerScreenshotProtection,
  });
}

export async function POST(req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  if (params.userId === me) return NextResponse.json({ error: "自分自身には設定できません" }, { status: 400 });
  // 2026-11-29 連続スイープ 2141 #19: グループプライバシー POST と同じく
  // ユーザー単位 10回/分まで。
  if (isRateLimited(`dm-privacy:${me}`, 10, 60_000)) {
    return NextResponse.json({ error: "プライバシー設定の変更が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  // 2026-11-29 連続スイープ 2141 #19: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const data: { disappearSeconds?: number; screenshotProtection?: boolean } = {};
  if (body.disappearSeconds !== undefined) {
    const seconds = Number(body.disappearSeconds);
    if (!Number.isInteger(seconds) || !(DISAPPEAR_SECONDS_OPTIONS as readonly number[]).includes(seconds)) {
      return NextResponse.json(
        { error: "disappearSeconds は 0 / 10 / 60 / 3600 / 86400 / 604800 のいずれかです" },
        { status: 400 }
      );
    }
    data.disappearSeconds = seconds;
  }
  if (body.screenshotProtection !== undefined) {
    if (typeof body.screenshotProtection !== "boolean") {
      return NextResponse.json({ error: "screenshotProtection は boolean です" }, { status: 400 });
    }
    data.screenshotProtection = body.screenshotProtection;
  }
  // 2026-11-23 2141 #4: 認識できるフィールドが無いと data={} のまま
  // upsert され、Prisma のクライアント検証で弾かれて 500 になる。
  // グループ設定 PATCH (1341 #10) と同じく、空なら 400 を返す。
  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "変更する項目がありません" }, { status: 400 });
  }
  const partner = await prisma.user.findUnique({ where: { id: params.userId }, select: { id: true } });
  if (!partner) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  const blocked = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: me, blockedId: params.userId },
        { blockerId: params.userId, blockedId: me },
      ],
    },
  });
  if (blocked) return NextResponse.json({ error: "このユーザーとの DM は利用できません" }, { status: 403 });
  const setting = await prisma.dMNotifySetting.upsert({
    where: { userId_partnerId: { userId: me, partnerId: params.userId } },
    update: data,
    create: { userId: me, partnerId: params.userId, ...data },
  });
  const partnerSetting = await prisma.dMNotifySetting.findUnique({
    where: { userId_partnerId: { userId: params.userId, partnerId: me } },
    select: { screenshotProtection: true },
  });
  const partnerScreenshotProtection = partnerSetting?.screenshotProtection ?? false;
  return NextResponse.json({
    level: setting.level,
    disappearSeconds: setting.disappearSeconds,
    screenshotProtection: setting.screenshotProtection || partnerScreenshotProtection,
    ownScreenshotProtection: setting.screenshotProtection,
    partnerScreenshotProtection,
  });
}
