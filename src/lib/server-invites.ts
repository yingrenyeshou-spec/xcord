import { prisma } from "@/lib/prisma";
import { generateInviteCode } from "@/lib/invite-code";
import { isReservedTopLevelPath } from "@/lib/reserved-paths";

const MAX_ATTEMPTS = 10;

export async function generateAvailableInviteCode(): Promise<string> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const code = generateInviteCode();
    if (isReservedTopLevelPath(code)) continue;
    // 2026-12-15 日次 低優先: 恒久コードの生成・再生成でも期限付き招待
    // (ServerInvite) と衝突しないようにする (解決側は ServerInvite 優先の
    // ため、衝突するとリンク先が化ける)。
    const [existing, existingExtra] = await Promise.all([
      prisma.server.findUnique({
        where: { inviteCode: code },
        select: { id: true },
      }),
      prisma.serverInvite.findUnique({ where: { code }, select: { id: true } }),
    ]);

    if (!existing && !existingExtra) return code;
  }

  throw new Error("招待コードを生成できませんでした");
}

// F6: 期限付き・回数制限付きの招待コード用。従来の Server.inviteCode
// (恒久コード) と ServerInvite.code の両方と衝突しないコードを生成する。
export async function generateAvailableServerInviteCode(): Promise<string> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const code = generateInviteCode();
    if (isReservedTopLevelPath(code)) continue;
    const [legacy, extra] = await Promise.all([
      prisma.server.findUnique({ where: { inviteCode: code }, select: { id: true } }),
      prisma.serverInvite.findUnique({ where: { code }, select: { id: true } }),
    ]);
    if (!legacy && !extra) return code;
  }

  throw new Error("招待コードを生成できませんでした");
}
