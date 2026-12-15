import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isRateLimited } from "@/lib/rateLimit";
import { RHYTHM_ONSETS } from "@/lib/rhythmOnsets";
import { RHYTHM_KEY_POINTS } from "@/lib/rhythmKeyPoints";
import { RHYTHM_SONGS, generateChart, rhythmSongById } from "@/lib/rhythmCharts";

// リズム譜面データの曲別取得 (P-01)。
// 全曲分のオンセット (約490KB) + キーポイント (約200KB) をクライアントの
// 初期バンドルに入れず、曲選択後に対象曲の分だけ (平均約1.9KB) を返す。
// 値は rhythmOnsets.ts / rhythmKeyPoints.ts のデータそのままで、
// 譜面生成・判定タイミング・金ノーツは従来と同一。
//   GET /api/rhythm-chart?songId=<曲ID>  -> { songId, onsets, keyPoints }
//   GET /api/rhythm-chart?easyCounts=1   -> { counts: { 曲ID: EASYノーツ数 } }
// easyCounts はミュージックの EASY シェルフ用。全曲の譜面生成を
// サーバー側で行い、件数だけを返す (クライアントで全曲分を取らない)。
// 認証はミドルウェア (未認証 401) に加え、他ルートと同じくここでも確認する。

let easyCountsCache: Record<string, number> | null = null;

function easyNoteCounts(): Record<string, number> {
  if (easyCountsCache) return easyCountsCache;
  const counts: Record<string, number> = {};
  for (const song of RHYTHM_SONGS) {
    counts[song.id] = generateChart(song, "easy", RHYTHM_ONSETS[song.id] ?? null).notes.length;
  }
  easyCountsCache = counts;
  return counts;
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`rhythm-chart:${userId}`, 600, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  // 譜面データはデプロイで変わりうるため、ブラウザには再検証させる
  // (セッション内の再取得はクライアント側キャッシュで抑える)。
  const headers = { "Cache-Control": "private, no-cache" };
  if (searchParams.get("easyCounts") === "1") {
    return NextResponse.json({ counts: easyNoteCounts() }, { headers });
  }
  const songId = searchParams.get("songId") || "";
  if (!songId || !rhythmSongById(songId)) {
    return NextResponse.json({ error: "曲が見つかりません" }, { status: 404 });
  }
  return NextResponse.json(
    {
      songId,
      onsets: RHYTHM_ONSETS[songId] ?? null,
      keyPoints: RHYTHM_KEY_POINTS[songId] ?? [],
    },
    { headers },
  );
}
