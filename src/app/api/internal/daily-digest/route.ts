import { NextResponse } from "next/server";
import { publishPendingSiteUpdates } from "@/lib/siteUpdates";
import { logger } from "@/lib/logger";
import { secretsEqual } from "@/lib/internalAuth";

// server.js(カスタムサーバー、Next.jsの外側の素のNodeプロセス)は
// src/lib 配下のTypeScript(AI呼び出し・Socket.IOプッシュ)を直接importできないため、
// 日次スケジューラ(JST 24:00)からは同一プロセス内の自分自身へこのエンドポイントを叩いてもらう。
// 外部から誰でも叩けると「未投稿分を管理者の意図しないタイミングで投稿させる」いたずらが
// 可能になってしまうため、server.js が起動時に生成するプロセス内シークレットで簡易的に保護する。
export async function POST(req: Request) {
  const expected = process.env.INTERNAL_API_SECRET;
  const provided = req.headers.get("x-internal-secret");
  // C8: 定数時間比較にする (従来の !== はタイミング攻撃の手がかりになる)
  if (!secretsEqual(provided, expected)) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  try {
    const result = await publishPendingSiteUpdates();
    return NextResponse.json(result);
  } catch (err) {
    logger.error("internal/daily-digest failed", { message: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "投稿に失敗しました" }, { status: 500 });
  }
}
