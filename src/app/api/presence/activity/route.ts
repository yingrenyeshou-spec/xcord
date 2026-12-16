import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isRateLimited } from "@/lib/rateLimit";
import { requireAdminSession } from "@/lib/requireAdmin";
import { getUserActivities, sanitizeActivities, setUserActivities } from "@/lib/activityStore";
import { pushActivityUpdate } from "@/lib/realtimeNotify";

// Discord風アクティビティ表示 (A): メモリ保持の共有ストア。
// server.js の presence:{online,status} には activity 欄がないため (server.js は
// 別班が編集中で触れない)、この API 経由でアクティビティを共有する。DBは使わない。
// 在席情報と同じく揮発性でよく、TTL 90秒で自然に消える。
//
// 2026-12-10 連続スイープ 1541 #2: GET はプロフィール／streak API と同じ
// canViewPosts 相当でゲートする。ブロックした相手（blockedByThem）・鍵アカの
// 非フォロワーには空を返す。従来はログイン検査のみで、ブロックした相手や
// 鍵アカの非フォロワーにも今何をしているかが丸見えだった。

// 2141 通話 #3: 通話中アクティビティのラベルを汎用表記に寄せる
// (POST 側と、修正前に保存された残存エントリの GET 側の両方)。
function genericVoiceActivities<T extends { type: string; label: string; detail?: string }>(
  items: T[],
): T[] {
  return items.map((item) =>
    item.type === "voice"
      ? {
          ...item,
          label:
            item.label === "DM通話" || item.label === "グループ通話"
              ? item.label
              : "ボイスチャンネル",
          detail: undefined,
        }
      : item,
  );
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id as string;
  // 2026-12-12 連続スイープ 2341 #13: 取得系にも制限を付ける。
  // useActivity は表示コンポーネントごとに初回＋フォーカス復帰で
  // 取得するため、他 GET の 30回/分より緩い 60回/分にする。
  if (isRateLimited(`presence-activity-get:${meId}`, 60, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const idsParam = new URL(req.url).searchParams.get("ids") || "";
  const ids = idsParam
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 200);
  const raw = getUserActivities(ids);
  const targetIds = Object.keys(raw);
  if (targetIds.length === 0) return NextResponse.json({ activities: {} });

  // 自分・管理者は常に閲覧可。それ以外は対象ユーザーの isPrivate・
  // フォロー関係・ブロック関係で絞る（streak API と同じゲート）。
  const isLiveAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;
  const targets = await prisma.user.findMany({
    where: { id: { in: targetIds } },
    select: { id: true, isPrivate: true, hideActivity: true },
  });
  const byId = new Map(targets.map((u) => [u.id, u]));
  const others = targetIds.filter((id) => id !== meId);
  const [follows, blockedBy] = await Promise.all([
    others.length > 0
      ? prisma.follow.findMany({
          where: { followerId: meId, followingId: { in: others } },
          select: { followingId: true },
        })
      : Promise.resolve([] as { followingId: string }[]),
    others.length > 0
      ? prisma.block.findMany({
          where: { blockerId: { in: others }, blockedId: meId },
          select: { blockerId: true },
        })
      : Promise.resolve([] as { blockerId: string }[]),
  ]);
  const following = new Set(follows.map((f) => f.followingId));
  const blockedByThem = new Set(blockedBy.map((b) => b.blockerId));

  const out: Record<string, (typeof raw)[string]> = {};
  for (const id of targetIds) {
    const u = byId.get(id);
    if (!u) continue;
    // 2026-12-10 連続スイープ 1541 #1: hideActivity 設定中は配信しない
    // （POST 側で破棄するが、設定直前の残存エントリもここで落とす）。
    if (u.hideActivity) continue;
    if (id === meId || isLiveAdmin) {
      out[id] = genericVoiceActivities(raw[id]);
      continue;
    }
    if (blockedByThem.has(id)) continue;
    if (u.isPrivate && !following.has(id)) continue;
    out[id] = genericVoiceActivities(raw[id]);
  }
  return NextResponse.json({ activities: out });
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const userId = session.user.id as string;
  // 連打防止: 1ユーザー 10秒に5回まで (通常は変化時のみ + 45秒ハートビート)。
  if (isRateLimited(`activity-post:${userId}`, 5, 10_000)) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }
  let body: unknown;
  try {
    body = await parseJsonBody(req, 4096);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "too_large" }, { status: 413 });
    return NextResponse.json({ error: "bad_json" }, { status: 400 });
  }
  const sanitized = sanitizeActivities((body as { activities?: unknown } | null)?.activities);
  if (sanitized === null) return NextResponse.json({ error: "bad_activities" }, { status: 400 });
  // 2026-12-16 連続スイープ 2141 通話 #3: 通話中アクティビティに
  // 非公開チャンネル名・グループ名を載せない。閲覧ゲートは鍵アカ／
  // ブロックのみで、非メンバーにも名前が配信されていた。クライアント
  // 側も汎用表記にするが、改変クライアント対策にサーバーでも寄せる。
  const items = genericVoiceActivities(sanitized);
  // 2026-12-10 連続スイープ 1541 #1: hideActivity 設定中は投稿を破棄する。
  // クライアントは localStorage でも送信を止めるが、他端末（設定を知らない
  // 端末）のハートビート投稿もここで止める。残存エントリも消す。
  const me = await prisma.user
    .findUnique({ where: { id: userId }, select: { hideActivity: true } })
    .catch(() => null);
  if (me?.hideActivity) {
    setUserActivities(userId, []);
    // 2026-12-11 連続スイープ 0741 #4: ストアを消すだけでなく、開いて
    // いる他人の画面の表示も消す合図を送る。従来はここで return する
    // だけで、受信側はフォーカス復帰まで古い表示のままだった。
    // hideActivity 時の配信ガードを越えるため force=true で送る。
    void pushActivityUpdate(userId, [], true);
    return NextResponse.json({ ok: true, hidden: true });
  }
  setUserActivities(userId, items);
  // 2026-11-23 RT-P1-1: メモリ保持だけでなくソケットでも即配信する。
  // 受信側 (useActivity) は activity:update を購読して即時更新する。
  // 失敗しても POST 自体は成功させる (push 側で握りつぶされる)。
  void pushActivityUpdate(userId, items);
  return NextResponse.json({ ok: true });
}
