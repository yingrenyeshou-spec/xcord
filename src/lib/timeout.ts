// F3: サーバータイムアウトの適用範囲。従来はチャンネルのテキスト投稿
// (src/app/api/channels/[id]/messages/route.ts) でしか timeoutUntil を
// 見ていなかったため、タイムアウト中のユーザーが DM・グループ・投稿・
// リアクション・ボイス参加を続けられた。
//
// 設計判断: タイムアウトはサーバー単位で付与されるが、書き込み系の
// ブロックは「いずれかのサーバーで有効なタイムアウトがある」場合に
// サイト全体の書き込み (DM / グループ / 投稿作成 / 投稿リアクション) を
// 止める。理由は監査の指摘 (F3) が「タイムアウト中のユーザーが
// 続けられる」こと自体を問題としており、サーバー外への逃げ道を残すと
// 制限の意味がないため。ボイス参加だけはサーバー単位 (そのサーバーの
// メンバーシップの timeoutUntil) で判定する (server.js の voice:join)。
// 解除・自分の既存データの削除 (リアクション取消等) はブロックしない。
import { prisma } from "./prisma";

export async function getActiveTimeout(userId: string) {
  return prisma.serverMember.findFirst({
    where: { userId, timeoutUntil: { gt: new Date() } },
    select: { id: true, serverId: true, timeoutUntil: true },
  });
}

export async function hasActiveTimeout(userId: string): Promise<boolean> {
  return !!(await getActiveTimeout(userId));
}

export async function isTimedOutInServer(userId: string, serverId: string): Promise<boolean> {
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    select: { timeoutUntil: true },
  });
  return !!member?.timeoutUntil && new Date(member.timeoutUntil) > new Date();
}
