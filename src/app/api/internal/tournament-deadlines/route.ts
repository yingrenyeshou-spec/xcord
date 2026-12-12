// トーナメントの締切の自動処理 (2026-12-07 A班)。
// server.js の予約投稿チェック (60秒ごと) と同じ流儀で、server.js から
// 内部 API として叩かれる。締切を過ぎた open の対戦をすべて確定させる。
// GET / 詳細取得 / 投票時にも遅延判定で同じ処理が走るため、ここが止まっても
// 締切の確定は遅れるだけで止まらない。
import { NextResponse } from "next/server";
import { secretsEqual } from "@/lib/internalAuth";
import { isRateLimited } from "@/lib/rateLimit";
import { settleDueMatches } from "@/lib/tournamentServer";

export async function POST(req: Request) {
  const expected = process.env.INTERNAL_API_SECRET;
  const provided = req.headers.get("x-internal-secret");
  if (!secretsEqual(provided, expected)) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  // 2026-12-12 連続スイープ 1741 #8: 全体RL (60回/分)。シークレット検証の
  // 後に置く: 検証前だと未認証者が枠を枯渇させて正規の server.js 呼び出しを
  // 止められてしまう。シークレット漏洩・server.js 側バグ時の増幅を頭打ちにする。
  if (isRateLimited("internal:tournament-deadlines", 60, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます" }, { status: 429 });
  }
  const settled = await settleDueMatches();
  return NextResponse.json({ settled: settled.length, matchIds: settled });
}
