// 共同配信者 (2人以上で配信) の共通ロジック。サーバー検証とUIの両方で使う純粋関数。

export const LIVE_COHOST_MAX = 3;

/** 入力を ID 配列へ正規化: 文字列のみ・重複除去・配信者本人除外・最大人数で打ち切り。 */
export function normalizeCoHostIds(raw: unknown, creatorId: string): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string") continue;
    const id = v.trim();
    if (!id || id.length > 64 || id === creatorId || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= LIVE_COHOST_MAX) break;
  }
  return out;
}

export function isLiveCoHost(coHostIds: readonly string[] | null | undefined, userId: string): boolean {
  return !!coHostIds && coHostIds.includes(userId);
}

/** 話者の並び: 配信者が先頭、その後に共同配信者。色の割り当て順に使う。 */
export function liveSpeakerOrder(creatorId: string, coHostIds: readonly string[] | null | undefined): string[] {
  return [creatorId, ...(coHostIds ?? [])];
}
