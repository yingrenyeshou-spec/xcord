// POST /api/account/migrate { progress: { [game]: data }, draft?: string }
// → 一度だけの取り込み。
// - サーバー側に既に GameProgress 行がある、または
//   User.progressMigratedAt が設定済みの場合は取り込まず { ok, skipped: true }。
// - 取り込みは各 gameKey につきサーバー側に既存行が無いものだけ入れる (上書きしない)。
// - 取り込み成功時に progressMigratedAt を設定する
//   (カラム未着地の間はベストエフォートで、設定できなくても取り込み自体は成功とする)。
// - 下書きも既存の自動下書き行が無い場合のみ入れる (上書きしない)。
// - draft は Team C クライアントが null を送る場合があるため null は「無し」と扱う。
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { forbiddenControlChars } from "@/lib/validation";
import {
  err,
  findAccountDraft,
  getProgressMigratedAt,
  isValidGameKey,
  jsonByteSize,
  MAX_DATA_BYTES,
  MAX_DRAFT_CHARS,
  readJsonBody,
  requireUserId,
  setProgressMigratedAt,
  unauth,
} from "@/lib/accountSyncServer";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// 2026-11-27 0941 #5: 進捗エントリの件数上限。1件 256KB・2MB ボディでも
// 約21万件が入るため、件数自体を 100 件に制限する (通常の取り込みは
// ゲーム数十件以下のはずで、100 件あれば十分)。
// NOTE: route.ts では任意の export const は Next の型検査で弾かれるため
// export しない (このファイル内でのみ使う)。
const MAX_MIGRATE_ENTRIES = 100;

export async function POST(req: Request) {
  const userId = await requireUserId();
  if (!userId) return unauth();

  // 2026-11-27 0941 #11: アカウント同期の書き込みにも軽いレート制限を付ける (10回/分)。
  if (isRateLimited(`account:migrate:${userId}`, 10, 60_000)) {
    return err(429, "取り込みの回数が多すぎます。しばらく待ってからお試しください");
  }

  const parsed = await readJsonBody(req);
  if (parsed.ok === false) return parsed.res; // tsconfig は strict:false のため !parsed.ok では絞り込めない (Team C 修正)
  const body = (parsed.body ?? {}) as Record<string, unknown>;

  if (!isPlainObject(body.progress)) {
    return err(400, "progress はオブジェクトが必要です");
  }
  const progress = body.progress;

  // 2026-11-27 0941 #5: 件数上限 (検証ループの前に弾く)。
  if (Object.keys(progress).length > MAX_MIGRATE_ENTRIES) {
    return err(400, `進捗は ${MAX_MIGRATE_ENTRIES} 件までです`);
  }

  // 検証: gameKey 形式・data サイズ・draft 長さ。
  for (const [game, data] of Object.entries(progress)) {
    if (!isValidGameKey(game)) {
      return err(400, `game が不正です: ${game} ([a-z0-9-_]、最大64文字)`);
    }
    if (jsonByteSize(data) > MAX_DATA_BYTES) {
      return err(413, `data が大きすぎます: ${game} (上限 256KB)`);
    }
  }
  const draft = body.draft ?? null;
  if (draft !== null && typeof draft !== "string") {
    return err(400, "draft は文字列が必要です");
  }
  if (typeof draft === "string" && draft.length > MAX_DRAFT_CHARS) {
    return err(400, "draft が長すぎます (上限 5000文字)");
  }
  // 2026-11-27 0941 #15 (migrate 分): 下書き保存時にも制御文字チェックを適用する。
  if (typeof draft === "string" && draft !== "" && !forbiddenControlChars.test(draft)) {
    return err(400, "draft に制御文字は使用できません");
  }

  // 二重取り込み防止: フラグ設定済み、または既存行ありならスキップ。
  const migratedAt = await getProgressMigratedAt(userId);
  const existingCount = await prisma.gameProgress.count({ where: { userId } });
  if (migratedAt || existingCount > 0) {
    return NextResponse.json({ ok: true, skipped: true });
  }

  // 既存行が無いものだけ入れる (競合時は skipDuplicates で二重挿入を防ぐ)。
  const entries = Object.entries(progress);
  let imported = 0;
  if (entries.length > 0) {
    const result = await prisma.gameProgress.createMany({
      data: entries.map(([game, data]) => ({
        userId,
        game,
        data: data as never,
      })),
      skipDuplicates: true,
    });
    imported = result.count;
  }

  let draftImported = false;
  if (typeof draft === "string" && draft !== "") {
    const existingDraft = await findAccountDraft(userId);
    if (!existingDraft) {
      await prisma.postDraft.create({
        data: { userId, content: draft, isAuto: true },
      });
      draftImported = true;
    }
  }

  const flagSet = await setProgressMigratedAt(userId);
  return NextResponse.json({ ok: true, skipped: false, imported, draftImported, flagSet });
}
