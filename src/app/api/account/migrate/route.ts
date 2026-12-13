// POST /api/account/migrate { progress: { [game]: data }, draft?: string }
// → 一度だけの取り込み。
// - User.progressMigratedAt が設定済みの場合のみ取り込まず
//   { ok, skipped: true } (2026-12-12 2341 #22 で既存行ありの
//   全体スキップを廃止し、不足分だけ取り込むようにした)。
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
  isValidGameKey,
  jsonByteSize,
  MAX_DATA_BYTES,
  MAX_DRAFT_CHARS,
  MAX_PROGRESS_KEYS,
  MAX_PROGRESS_TOTAL_BYTES,
  readJsonBody,
  requireUserId,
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
    // 2026-12-13 連続スイープ 0741 #9: data: null は 400 (progress PUT と
    // 同じ。Json 列へ null を渡すと createMany が throw して 500 になる)。
    if (data === null || data === undefined) {
      return err(400, `data が必要です: ${game}`);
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

  // 2026-12-12 連続スイープ 2341 #22: アドバイザリロック＋単一 Tx で
  // 取り込む。従来は「既存行が1件でもあれば全体スキップ」＋非原子的で、
  // 部分失敗 (進捗だけ入って下書きが入らない等) の後は既存行があるため
  // 再送しても永久に取り込まれなかった。フラグ設定済みのときだけ
  // スキップし、既存キーは上書きせず不足分だけ入れる。フラグ設定も
  // 同じ Tx 内で行い、途中失敗時は全部ロールバックして再送できる。
  const entries = Object.entries(progress);
  const result = await prisma.$transaction(async (tx) => {
    // 2026-12-13 連続スイープ 1541 #39: migrate/progress/draft で
    // ロックキーを "account-sync:" に統一する。従来は別キーで、
    // 並走すると上限・重複チェックをすり抜けた。
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"account-sync:" + userId}))`;
    let migratedAt: Date | null = null;
    try {
      const rows = await tx.$queryRaw<Array<{ progressMigratedAt: Date | null }>>`
        SELECT "progressMigratedAt" FROM "User" WHERE id = ${userId}`;
      migratedAt = rows[0]?.progressMigratedAt ?? null;
    } catch {
      migratedAt = null;
    }
    if (migratedAt) return { skipped: true, imported: 0, draftImported: false, flagSet: true, skippedEntries: 0 };

    const existingRows = await tx.$queryRaw<Array<{ game: string; bytes: number }>>`
      SELECT game, octet_length(data::text) AS bytes FROM "GameProgress" WHERE "userId" = ${userId}`;
    const existingGames = new Set(existingRows.map((r) => r.game));
    let totalBytes = existingRows.reduce((sum, r) => sum + Number(r.bytes || 0), 0);
    let keyCount = existingRows.length;
    // 2341 #11: キー数・総量の上限を超える分は取り込まない。
    const toImport: { userId: string; game: string; data: never }[] = [];
    // 2026-12-13 連続スイープ 0741 #10: 上限超過で取り込めなかった件数。
    // スキップがある間は移行済みフラグを立てず、容量が空いた後の
    // 再送で残りを取り込めるようにする (既存キーの上書き回避は
    // スキップに数えない)。
    let skippedEntries = 0;
    for (const [game, data] of entries) {
      if (existingGames.has(game)) continue;
      const bytes = jsonByteSize(data);
      if (keyCount >= MAX_PROGRESS_KEYS) {
        skippedEntries += 1;
        continue;
      }
      if (totalBytes + bytes > MAX_PROGRESS_TOTAL_BYTES) {
        skippedEntries += 1;
        continue;
      }
      toImport.push({ userId, game, data: data as never });
      existingGames.add(game);
      keyCount += 1;
      totalBytes += bytes;
    }
    let imported = 0;
    if (toImport.length > 0) {
      const created = await tx.gameProgress.createMany({ data: toImport, skipDuplicates: true });
      imported = created.count;
    }

    let draftImported = false;
    if (typeof draft === "string" && draft !== "") {
      const existingDraft = await tx.postDraft.findFirst({
        where: { userId, isAuto: true },
        select: { id: true },
      });
      if (!existingDraft) {
        await tx.postDraft.create({ data: { userId, content: draft, isAuto: true } });
        draftImported = true;
      }
    }

    // 2026-12-13 連続スイープ 0741 #10: スキップ分がある間は
    // progressMigratedAt を立てない。従来は上限超過分を捨てたまま
    // フラグが立ち、再送しても skipped で残りを取り込めなかった。
    let flagSet = false;
    if (skippedEntries === 0) {
      try {
        await tx.$executeRaw`UPDATE "User" SET "progressMigratedAt" = NOW() WHERE id = ${userId}`;
        flagSet = true;
      } catch {
        flagSet = false;
      }
    }
    return { skipped: false, imported, draftImported, flagSet, skippedEntries };
  });
  return NextResponse.json({ ok: true, ...result });
}
