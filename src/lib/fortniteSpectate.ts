// フォートナイト観戦対象の選択（純粋関数）。
// プレイヤー死亡後、生存中の味方のうち誰を見るかを決める。
// 選択した味方が脱落したら次の生存者へ自動で移る。

export interface SpectateCandidate {
  id: string;
}

/**
 * 観戦対象を選ぶ。selectedId の味方が生存中ならその味方、
 * そうでなければ生存中の先頭（いなければ null）。
 */
export function pickSpectateTarget<T extends SpectateCandidate>(
  aliveAllies: readonly T[],
  selectedId: string | null,
): T | null {
  if (aliveAllies.length === 0) return null;
  if (selectedId) {
    const found = aliveAllies.find((a) => a.id === selectedId);
    if (found) return found;
  }
  return aliveAllies[0];
}

/**
 * 前後の味方へ切り替えたときの新しい選択ID。
 * 現在の対象（選択が無効なら先頭）を基準に dir（+1=次、-1=前）だけ進み、
 * 端では反対側へ回り込む。生存者がいなければ null。
 */
export function cycleSpectateId(
  aliveAllies: readonly SpectateCandidate[],
  selectedId: string | null,
  dir: 1 | -1,
): string | null {
  if (aliveAllies.length === 0) return null;
  const current = pickSpectateTarget(aliveAllies, selectedId);
  const idx = current ? aliveAllies.findIndex((a) => a.id === current.id) : 0;
  const next = (idx + dir + aliveAllies.length) % aliveAllies.length;
  return aliveAllies[next].id;
}
