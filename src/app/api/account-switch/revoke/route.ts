import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { createHash } from "crypto";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { isSameOriginRequest } from "@/lib/sameOrigin";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// POST /api/account-switch/revoke — 保存済みアカウントの「端末から削除」。
// localStorage のエントリ削除だけでは DB の AccountSwitchToken が 14 日間
// 有効なまま残り、トークンを知る者 (localStorage を復元できる者) が
// パスワードなしで復帰できてしまう欠陥 (設計書 §1.5-2) を塞ぐ。
// 自分の行しか消せない: userId はセッションから取り、ボディの username が
// そのユーザーのものであることを検証する。端末は x-xcord-device-id ヘッダー
// から取得し、その端末分の行だけを削除する (他端末の保存は残す)。
// ログアウト時の無効化は POST /api/auth/logout が別途行う。
// 2026-12-12 連続スイープ 2341 #15: 現在ログイン中でない保存アカウント
// (別アカウントでログイン中・ログアウト状態) は上の経路で失効できず
// 14日有効なトークンが残っていた。switchToken 自体の提示を認可として
// その1本だけ削除できる経路を追加する (トークンは 32byte ランダムの
// 秘密であり、提示できる者は activate でログイン自体ができるため、
// 削除だけを許しても権限は増えない)。総当たり対策に IP 単位 10回/分
// (activate と同じ値) を付け、存在しないトークンでも同じ ok を返す
// (列挙オラクルにしない)。
export async function POST(req: Request) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: "オリジンが一致しません" }, { status: 403 });
  }
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }

  const switchToken = typeof body?.switchToken === "string" ? body.switchToken : "";
  if (switchToken) {
    const ip = getClientIp(req.headers);
    if (isRateLimited(`account-switch-revoke-token:${ip}`, 10, 60_000)) {
      return NextResponse.json({ error: "試行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
    }
    if (switchToken.length >= 20) {
      const tokenHash = createHash("sha256").update(switchToken).digest("hex");
      await prisma.accountSwitchToken.deleteMany({ where: { tokenHash } }).catch(() => {});
    }
    return NextResponse.json({ ok: true });
  }

  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // token ルートと同じ制限値 (ユーザー単位 10回/分)。
  if (isRateLimited(`account-switch-revoke:${userId}`, 10, 60_000)) {
    return NextResponse.json({ error: "試行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  const username = typeof body?.username === "string" ? body.username.trim().toLowerCase() : "";
  if (!username) return NextResponse.json({ error: "username が必要です" }, { status: 400 });
  // username がセッションのユーザー本人のものであることを検証する。
  // 他人の username を指定しても自分の行しか消えない (存在しない username
  // も同じ 403 を返し、ユーザー名の列挙にはならない)。
  const target = await prisma.user.findUnique({ where: { username } }).catch(() => null);
  if (!target || target.id !== userId) {
    return NextResponse.json({ error: "自分のアカウント以外は削除できません" }, { status: 403 });
  }
  const deviceId = req.headers.get("x-xcord-device-id")?.trim().slice(0, 120) || null;
  if (!deviceId) {
    // 端末を特定できないまま全端末分を消すと、他端末の保存済みアカウントまで
    // 壊してしまうため拒否する。クライアントは ensureDeviceId() で必ず送る。
    // ログアウト時の全端末削除は POST /api/auth/logout の責務。
    return NextResponse.json({ error: "端末情報が必要です" }, { status: 400 });
  }
  // 冪等に (既に消えていてもエラーにしない)。
  await prisma.accountSwitchToken.deleteMany({ where: { userId, deviceId } }).catch(() => {});
  return NextResponse.json({ ok: true });
}
