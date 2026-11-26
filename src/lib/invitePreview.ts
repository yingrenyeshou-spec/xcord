// 招待リンクのプレビュー解決 (サーバー側専用)。
// OGP (generateMetadata) と着地ページの初期表示の両方から使う。
// 解決ロジックは GET /api/invites/[code] と同じ順序:
//   1. 期限付き・回数制限付きの ServerInvite を探す (期限切れ・回数超過は無効)
//   2. なければ従来の Server.inviteCode (恒久コード) にフォールバックする
// 参加処理そのものは触らない (POST /api/invites/[code] は従来通り認証必須)。
// DB が落ちている等、解決できなかった場合は status: "unknown" を返し、
// 呼び出し側は従来のクライアント取得 (SWR) にフォールバックする。
// 決して例外を投げない (generateMetadata が投げるとページ全体が 500 になるため)。
import { cache } from "react";
import { prisma } from "./prisma";

export type InvitePreview =
  | {
      status: "ok";
      serverId: string;
      serverName: string;
      description: string | null;
      iconUrl: string | null;
      ownerDisplayName: string | null;
      ownerUsername: string | null;
      memberCount: number;
      channelCount: number;
      expiresAt: Date | null;
      usesLeft: number | null;
    }
  | { status: "invalid" }
  | { status: "unknown" };

function isInviteUsable(invite: { expiresAt: Date | null; maxUses: number | null; uses: number }): boolean {
  if (invite.expiresAt && new Date(invite.expiresAt) <= new Date()) return false;
  if (invite.maxUses !== null && invite.uses >= invite.maxUses) return false;
  return true;
}

async function resolveInvitePreviewUncached(code: string): Promise<InvitePreview> {
  try {
    let serverId: string | null = null;
    let expiresAt: Date | null = null;
    let usesLeft: number | null = null;

    const extra = await prisma.serverInvite.findUnique({
      where: { code },
      select: { id: true, serverId: true, expiresAt: true, maxUses: true, uses: true },
    });
    if (extra) {
      if (!isInviteUsable(extra)) return { status: "invalid" };
      serverId = extra.serverId;
      expiresAt = extra.expiresAt;
      usesLeft = extra.maxUses === null ? null : Math.max(0, extra.maxUses - extra.uses);
    } else {
      const legacy = await prisma.server.findUnique({
        where: { inviteCode: code },
        select: { id: true },
      });
      if (!legacy) return { status: "invalid" };
      serverId = legacy.id;
    }

    const server = await prisma.server.findUnique({
      where: { id: serverId },
      select: {
        id: true,
        name: true,
        description: true,
        iconUrl: true,
        owner: { select: { username: true, displayName: true } },
        _count: { select: { members: true, channels: true } },
      },
    });
    if (!server) return { status: "invalid" };

    return {
      status: "ok",
      serverId: server.id,
      serverName: server.name,
      description: server.description,
      iconUrl: server.iconUrl,
      ownerDisplayName: server.owner?.displayName ?? null,
      ownerUsername: server.owner?.username ?? null,
      memberCount: server._count.members,
      channelCount: server._count.channels,
      expiresAt,
      usesLeft,
    };
  } catch {
    return { status: "unknown" };
  }
}

// 同一リクエスト内で generateMetadata とページ本体が呼んでも DB 問い合わせは1回。
export const resolveInvitePreview = cache(resolveInvitePreviewUncached);
