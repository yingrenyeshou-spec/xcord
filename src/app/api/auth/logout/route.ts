import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isSameOriginRequest } from "@/lib/sameOrigin";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";

// POST /api/auth/logout — 現在のセッション (LoginSession 行) を無効化する。
// JWT 自体はクライアントの Cookie 削除だけでは失効せず、maxAge (30日) まで
// ベアラートークンとして使えてしまう。サーバー側の LoginSession 行を消すと、
// セッションコールバックがその sid を無効と判定するため、盗まれたトークンで
// API を呼び続けられなくなる。AccountSwitcher のログアウト時に signOut() の
// 直前に呼ぶこと。失敗してもログアウト自体は止めない (クライアント側で握りつぶす)。
//
// 加えて、そのユーザー＋その端末の AccountSwitchToken 行も削除する
// (設計書 §1.5-1 の欠陥修正: 従来は LoginSession 行だけを消し、切り替え
// トークンが残っていたため、ログアウト後も同じブラウザの誰かが保存済み
// アカウントをタップすればパスワードなしで復帰できてしまった)。
// これにより「ログアウトしたら復帰手段も消える」を実現する。
// 端末はセッションの sid に紐付く LoginSession.deviceId から取得する。
// 他端末の切り替えトークンは残す (他端末でのワンタップ切り替えは維持)。
// 2026-11-28 0141 連続スイープ #2: ミドルウェアは /api/auth を CSRF チェック
// より前に素通りさせるため、ここで自オリジン確認を行う (account-switch の
// 3ルートと同じパターン。Origin・Referer が無いサーバー間呼び出しは通す)。
export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: "オリジンが一致しません" }, { status: 403 });
  }
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ ok: true });
  const userId = session.user.id;
  // 2026-12-12 連続スイープ 1541 #1: クライアントが切り離したこの端末の
  // プッシュ購読 endpoint が渡されたら、サーバー行も削除する
  // (クライアント側 DELETE が失敗した場合の手当て)。自分の行のみ。
  // body 無し・不正 JSON は従来どおり無視する。
  // 2026-12-12 連続スイープ 1741 #7: 生 req.json() はチャンク転送で
  // ミドルウェアの Content-Length 上限を回避でき無制限に読めてしまうため、
  // parseJsonBody の小さい上限 (8KiB。pushEndpoint は最大2048字) で読む。
  // 上限超過 (JsonBodyTooLargeError)・パース失敗 (null) は無視して
  // ログアウト自体は続行する。
  try {
    const body = (await parseJsonBody(req, 8192).catch((e) => {
      if (isJsonBodyTooLargeError(e)) return null;
      throw e;
    })) as { pushEndpoint?: unknown } | null;
    const pushEndpoint = typeof body?.pushEndpoint === "string" ? body.pushEndpoint.trim() : "";
    if (pushEndpoint && pushEndpoint.length <= 2048) {
      await prisma.pushSubscription
        .deleteMany({ where: { userId, endpoint: pushEndpoint } })
        .catch(() => {});
    }
  } catch {}
  const sid = (session.user as any).sid as string | undefined;
  let deviceId: string | null | undefined;
  if (sid) {
    const row = await prisma.loginSession.findUnique({ where: { id: sid } }).catch(() => null);
    deviceId = row?.deviceId;
    // deleteMany で冪等に (既に消えていてもエラーにしない)。他人の行は消さない。
    await prisma.loginSession.deleteMany({ where: { id: sid, userId } }).catch(() => {});
  }
  if (deviceId) {
    // 通常系: この端末分の切り替えトークンだけを削除する。
    await prisma.accountSwitchToken.deleteMany({ where: { userId, deviceId } }).catch(() => {});
  } else {
    // sid が無い (古い JWT)・LoginSession 行が無い・行の deviceId が null の
    // 場合は端末を特定できない。復帰手段を残さないことを優先し、そのユーザー
    // の全端末分の切り替えトークンを削除する。他端末のワンタップ切り替えも
    // 消えるが、ログアウト操作の時点で「このアカウントの復帰手段を消す」のが
    // 仕様であり、再ログインすればトークンは再発行される。
    await prisma.accountSwitchToken.deleteMany({ where: { userId } }).catch(() => {});
  }
  return NextResponse.json({ ok: true });
}
