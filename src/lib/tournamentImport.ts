// インポートの共通処理 (2026-12-07 A班)。
// 既存の進行中トーナメントへの上書きはしない。常に新規トーナメントとして復元する。
// 候補はすべて承認待ち (pending) として復元し、復元先の作成者が改めて承認する
// (C班 parseTournamentImport の仕様)。ブラケット (matches) は復元しない
// (start で作り直す)。設定は export の tournament.settings があれば引き継ぐ。
import { prisma } from "@/lib/prisma";
import { parseTournamentImport } from "@/lib/tournamentTypes";
import { normalizeTournamentSettings, parseTournamentSize } from "@/lib/tournamentServer";

export async function importTournamentFromExport(raw: unknown, ownerId: string) {
  const parsed = parseTournamentImport(raw);
  if (!parsed.ok || !parsed.data) return { error: parsed.error ?? "JSON の形式が正しくありません" } as const;
  const data = parsed.data;
  const rawSettings = (raw as Record<string, unknown>)?.tournament &&
    typeof (raw as Record<string, unknown>).tournament === "object"
    ? ((raw as Record<string, unknown>).tournament as Record<string, unknown>).settings
    : undefined;
  const sizeBody = rawSettings && typeof rawSettings === "object" && typeof (rawSettings as any).size === "number"
    ? { size: (rawSettings as any).size }
    : { size: 8 };
  const { size } = parseTournamentSize(sizeBody);
  const { settings } = normalizeTournamentSettings(
    rawSettings && typeof rawSettings === "object" ? { settings: rawSettings, size } : { size },
    size,
  );
  const created = await prisma.$transaction(async (tx) => {
    const t = await tx.tournament.create({
      data: {
        title: data.title,
        description: data.description,
        status: "collecting",
        size,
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
          imageUrl: c.imageUrl ?? null,
          status: "pending",
          nominatorId: ownerId,
        })),
      });
    }
    return t;
  });
  return { tournament: created } as const;
}
