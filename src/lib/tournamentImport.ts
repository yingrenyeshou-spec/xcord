// インポートの共通処理 (2026-12-07 A班)。
// 既存の進行中トーナメントへの上書きはしない。常に新規トーナメントとして復元する。
// 候補はすべて承認待ち (pending) として復元し、復元先の作成者が改めて承認する
// (C班 parseTournamentImport の仕様)。ブラケット (matches) は復元しない
// (start で作り直す)。設定は export の tournament.settings があれば引き継ぐ。
import { prisma } from "@/lib/prisma";
import { parseTournamentImport } from "@/lib/tournamentTypes";
import { normalizeTournamentSettings } from "@/lib/tournamentServer";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

export async function importTournamentFromExport(raw: unknown, ownerId: string) {
  const parsed = parseTournamentImport(raw);
  if (!parsed.ok || !parsed.data) return { error: parsed.error ?? "JSON の形式が正しくありません" } as const;
  const data = parsed.data;
  const rawSettings = (raw as Record<string, unknown>)?.tournament &&
    typeof (raw as Record<string, unknown>).tournament === "object"
    ? ((raw as Record<string, unknown>).tournament as Record<string, unknown>).settings
    : undefined;
  // 2026-12-07 D班: settings.size が旧エクスポートに残っていても無視する
  // (normalizeTournamentSettings が size を読まない)。参加人数は固定しない。
  // 2026-12-07 F班: 過去の voteStartAt でも受け入れる (復元のため。
  // export 時は未来だった開始時刻が import 時には過去になっているのが普通。
  // 過去時刻は votingOpen=true になるので、復元直後から投票可)。
  // 不正な形式の voteStartAt は normalize が null に落とす (復元は続ける)。
  // 2026-12-07 連続スイープ 1741 #3: 設定のエラーは黙殺せず 400 で返す。
  // 従来は { settings } だけを取り出してエラーを捨てていたため、例えば
  // firstToVotes: 10^15 + winMode: "firstTo" がエラーにもかかわらず保存された。
  const { settings, errors: settingsErrors } = normalizeTournamentSettings(
    rawSettings && typeof rawSettings === "object" ? { settings: rawSettings } : {},
    { allowPastVoteStartAt: true },
  );
  if (settingsErrors.length > 0) return { error: settingsErrors.join(" / ") } as const;
  const created = await prisma.$transaction(async (tx) => {
    const t = await tx.tournament.create({
      data: {
        title: data.title,
        description: data.description,
        status: "collecting",
        settings: settings as any,
        creatorId: ownerId,
      },
    });
    if (data.candidates.length > 0) {
      await tx.tournamentCandidate.createMany({
        data: data.candidates.map((c) => ({
          tournamentId: t.id,
          name: c.name,
          className: c.className,
          grade: c.grade,
          note: c.note ?? null,
          // 新規#3: インポートでも候補画像は公開判定のみ通し、
          // 外部・私的フォルダ URL は落として復元を続ける。
          imageUrl:
            c.imageUrl && c.imageUrl.length <= 2048 && isAllowedPostImageUrl(c.imageUrl)
              ? c.imageUrl
              : null,
          status: "pending",
          nominatorId: ownerId,
        })),
      });
    }
    return t;
  });
  return { tournament: created } as const;
}
