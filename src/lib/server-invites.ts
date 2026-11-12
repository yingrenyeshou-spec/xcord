import { prisma } from "@/lib/prisma";
import { generateInviteCode } from "@/lib/invite-code";
import { isReservedTopLevelPath } from "@/lib/reserved-paths";

const MAX_ATTEMPTS = 10;

export async function generateAvailableInviteCode(): Promise<string> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const code = generateInviteCode();
    if (isReservedTopLevelPath(code)) continue;
    const existing = await prisma.server.findUnique({
      where: { inviteCode: code },
      select: { id: true },
    });

    if (!existing) return code;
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
