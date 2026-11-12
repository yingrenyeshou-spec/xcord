import { NextResponse } from "next/server";
import { runAutoPostOnce } from "@/lib/aiAutoPost";
import { logger } from "@/lib/logger";
import { secretsEqual } from "@/lib/internalAuth";

// server.js(カスタムサーバー、Next.jsの外側の素のNodeプロセス)は
// src/lib 配下のTypeScript(AI呼び出し・Socket.IOプッシュ)を直接importできないため、
// オートポストのスケジューラ(CHECK_INTERVAL_MSごとの定期チェック)からは
// 同一プロセス内の自分自身へこのエンドポイントを叩いてもらう
// (/api/internal/daily-digest と同じ構成)。
// 外部から誰でも叩けると意図しないタイミングで投稿を発生させられてしまうため、
// server.js が起動時に生成するプロセス内シークレットで簡易的に保護する。
export async function POST(req: Request) {
  const expected = process.env.INTERNAL_API_SECRET;
  const provided = req.headers.get("x-internal-secret");
  // C8: 定数時間比較にする (従来の !== はタイミング攻撃の手がかりになる)
  if (!secretsEqual(provided, expected)) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  try {
    const result = await runAutoPostOnce(false);
    return NextResponse.json(result);
  } catch (err) {
    logger.error("internal/autopost failed", { message: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "投稿に失敗しました" }, { status: 500 });
  }
}
