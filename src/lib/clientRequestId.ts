// 2026-12-15 連続スイープ 0341 #4: 投稿・予約作成の冪等キー。
// 同じ送信内容 (signature) の再送では同じキーを使い回し、サーバー側の
// (authorId, clientRequestId) 一意制約で二重投稿を防ぐ。内容が変われば
// 新しいキーになる。成功したら clearClientRequestId で捨てること
// (捨てないと、後で同じ内容を意図的に再投稿したときに既存投稿が
// 返ってきて新しい投稿が作られない)。

export type ClientRequestIdSlot = { signature: string; key: string } | null;

export function newClientRequestId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
}

export function resolveClientRequestId(
  slot: { current: ClientRequestIdSlot },
  signature: string
): string {
  if (slot.current && slot.current.signature === signature) return slot.current.key;
  const key = newClientRequestId();
  slot.current = { signature, key };
  return key;
}

export function clearClientRequestId(
  slot: { current: ClientRequestIdSlot },
  signature: string
): void {
  if (slot.current && slot.current.signature === signature) slot.current = null;
}
