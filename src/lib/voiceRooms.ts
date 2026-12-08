// ボイス参加状態の読み取り（日次 2026-11-17 #23）。
// 参加状態は server.js のモジュールローカル voiceRooms Map にしかないため、
// server.js 側で global._voiceRooms として公開している。カスタムサーバー経由
// （本番・開発の通常起動）では同一プロセスのため読める。global が無い環境
// （next dev の単体起動など）では判定できないため false を返す（fail-closed。
// 2026-12-08 日次 #27: 従来の true（fail-open）だと、ボイス不参加者の
// 挙手・昇格が通ってしまった）。
export function isUserInVoiceChannel(channelId: string, userId: string): boolean {
  const rooms = (globalThis as any)._voiceRooms as
    | Map<string, Map<string, { userId: string }>>
    | undefined;
  if (!rooms) return false;
  const room = rooms.get(channelId);
  if (!room) return false;
  for (const p of room.values()) {
    if (p.userId === userId) return true;
  }
  return false;
}
