// ビクトリークラウン（C-54・Infinite S1 v44.00 で仕様変更）。
// 本家（Epic 公式 v44.00 パッチノート QoL 項目・2026-12-06）：
//   "Victory Crowns can no longer be carried or worn, and picking one up
//   uses it right away to fully restore Health and Shield."
// すなわち王冠は持ち運び・装備ができなくなり、拾った瞬間に体力・
// シールドを全回復する消耗品になった。従来の仕様（次試合への持ち越し・
// クラウン付き勝利「クラウンド・ビクトリーロイヤル」・所持中のキル／
// 生存ボーナス XP・任意ドロップ）はすべて廃止された。
// 旧仕様の名残：localStorage キー "xcord.fortnite.victoryCrown.v1" に
// 残っている持ち越し状態はもう読まない（残置しても無害）。
// 王冠の出現元：新仕様では Infinite（Run 中のプレイヤー）を倒すと
// 王冠を落とす（Polygon・Infinite S1 解説）。xcord には Run の仕組み
// （C-57）がまだ無いため、当面は少数のボットを「王冠保持者」として
// 立て、その撃破時に王冠を落とす（fortniteEngine.ts の試合開始時）。
// C-57 の実装時に本物の Infinite へ置き換えること。
// C-33（王冠の任意ドロップ）は前提が無くなったため廃止：
// 持てないものは落とせない。拾得時の回復量・条件の詳細（満タン時の
// 拾得可否など）は公式発表にないため、回復アイテムと同じ扱い
// （体力・シールドのどちらかが減っているときだけ拾う）にする。
// 注意：既存の「クラウン」スプレー絵柄（fortniteCosmetics.ts）とは別物。

import { MAX_HP, MAX_SHIELD } from "./fortniteCombat";

/** 地面に落ちたクラウンが消えるまでの時間（秒。本家は1分）。 */
export const CROWN_EXPIRE_SECONDS = 60;

/** クラウンの拾得半径（m。リブートカードと同じ 2.5m）。 */
export const CROWN_PICKUP_RADIUS = 2.5;

/**
 * 王冠の拾得（C-54・v44.00）：拾った瞬間に体力・シールドを全回復する。
 * 戻り値は実際に回復した量（満タンなら 0）。回復アイテムと同じ扱いで、
 * 体力・シールドとも満タンの者は拾わない（呼び出し側で判定すること）。
 */
export function applyCrownPickup(f: {
  hp: number;
  shield: number;
}): { hpHealed: number; shieldHealed: number } {
  const hpHealed = Math.max(0, MAX_HP - f.hp);
  const shieldHealed = Math.max(0, MAX_SHIELD - f.shield);
  f.hp = MAX_HP;
  f.shield = MAX_SHIELD;
  return { hpHealed, shieldHealed };
}
