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
