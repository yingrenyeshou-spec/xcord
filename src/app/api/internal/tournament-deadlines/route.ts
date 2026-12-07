// トーナメントの締切の自動処理 (2026-12-07 A班)。
// server.js の予約投稿チェック (60秒ごと) と同じ流儀で、server.js から
// 内部 API として叩かれる。締切を過ぎた open の対戦をすべて確定させる。
// GET / 詳細取得 / 投票時にも遅延判定で同じ処理が走るため、ここが止まっても
// 締切の確定は遅れるだけで止まらない。
import { NextResponse } from "next/server";
import { secretsEqual } from "@/lib/internalAuth";
import { settleDueMatches } from "@/lib/tournamentServer";

export async function POST(req: Request) {
  const expected = process.env.INTERNAL_API_SECRET;
  const provided = req.headers.get("x-internal-secret");
  if (!secretsEqual(provided, expected)) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  const settled = await settleDueMatches();
  return NextResponse.json({ settled: settled.length, matchIds: settled });
}
