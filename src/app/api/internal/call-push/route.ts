import { NextResponse } from "next/server";
import { secretsEqual } from "@/lib/internalAuth";
import { isRateLimited } from "@/lib/rateLimit";
import { sendWebPushToUser } from "@/lib/webPush";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// 通話の Web Push 送信 (2026-12-12 連続スイープ 1541 #5)。
// グループ通話開始・DM 着信は server.js (Socket.IO) 側で発生し、
// TS の src/lib/webPush.ts を直接 require できないため、他の内部 API
// (daily-digest / autopost / trash-purge 等) と同じ「server.js から
// 自分自身の内部 API を叩く」方式で Web Push へ橋渡しする。
// 内部 API。INTERNAL_API_SECRET (x-internal-secret ヘッダ) が必須で、
// 外部からは任意ユーザーへプッシュできない。
// オンライン中・DND 等の抑制は送信側 (sendWebPushToUser) の責務。
// 宛先の絞り込み (ブロック・ミュート・通知レベル) は呼び出し側
// (server.js) が既存の通知行・着信ゲートと同じ範囲で行う。

const MAX_RECIPIENTS = 500;

export async function POST(req: Request) {
  const expected = process.env.INTERNAL_API_SECRET;
  const provided = req.headers.get("x-internal-secret");
  if (!secretsEqual(provided, expected)) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  // 2026-12-12 連続スイープ 1741 #8: 全体RL (60回/分)。シークレット検証の
  // 後に置く: 検証前だと未認証者が枠を枯渇させて正規の server.js 呼び出しを
  // 止められてしまう。シークレット漏洩・server.js 側バグ時の増幅を頭打ちにする。
  if (isRateLimited("internal:call-push", 60, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます" }, { status: 429 });
  }
  // 2026-12-13 連続スイープ 2141 #30: 生 req.json() を parseJsonBody に
  // 寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "不正なリクエストです" }, { status: 400 });
  }
  const rawIds: unknown[] = Array.isArray(body.userIds) ? body.userIds : [];
  const filteredIds = rawIds.filter(
    (id): id is string =>
      typeof id === "string" && id.length > 0 && id.length <= 128,
  );
  const userIds: string[] = Array.from(new Set(filteredIds)).slice(
    0,
    MAX_RECIPIENTS,
  );
  if (userIds.length === 0) {
    return NextResponse.json({ ok: true, sent: 0, skipped: true });
  }
  const title =
    typeof body.title === "string" && body.title ? body.title.slice(0, 100) : "xcord";
  const text =
    typeof body.body === "string" && body.body
      ? body.body.slice(0, 200)
      : "着信中";
  // 遷移先は同一オリジンの相対パスのみ許可する (//host 形式の
  // プロトコル相対 URL や外部 URL へ飛ばせない)。
  // 2026-12-13 連続スイープ 2141 #52: "/\evil.example" はブラウザが
  // プロトコル相対 URL として解釈するため、バックスラッシュも弾く。
  const url =
    typeof body.url === "string" &&
    body.url.startsWith("/") &&
    !body.url.startsWith("//") &&
    !body.url.includes("\\") &&
    body.url.length <= 512
      ? body.url
      : "/notifications";
  const tag =
    typeof body.tag === "string" && body.tag ? body.tag.slice(0, 128) : "call";
  // 2026-12-13 連続スイープ 0741 #24: グループ通話「終了」は
  // group_call_ended として送り TTL 300 秒 (webPush.ts の定義) を
  // 使う。それ以外 (開始・DM着信) は従来どおり call (TTL 60 秒)。
  const pushType = body.type === "group_call_ended" ? "group_call_ended" : "call";

  // 2026-12-12 連続スイープ 1741 #8: 同時実行は20件までのチャンクに分ける
  // (最大500人×10購読の無制限並行送信を防ぐ)。1件の失敗は従来どおりその
  // 宛先だけ skipped にし、全体は落とさない。
  const results: { sent: number; skipped: boolean }[] = [];
  for (let i = 0; i < userIds.length; i += 20) {
    const chunk = userIds.slice(i, i + 20);
    results.push(
      ...(await Promise.all(
        chunk.map((userId) =>
          // 2026-12-12 連続スイープ 2341 #29: 通話であることを種別で
          // 渡し、TTL 60 秒・urgency high にする (この経路はグループ
          // 通話開始と DM 着信専用のため種別は固定でよい)。
          sendWebPushToUser(userId, { title, body: text, url, tag, type: pushType }).catch(
            () => ({ sent: 0, skipped: true }),
          ),
        ),
      )),
    );
  }
  const sent = results.reduce((sum, r) => sum + (r?.sent || 0), 0);
  return NextResponse.json({ ok: true, sent, recipients: userIds.length });
}
