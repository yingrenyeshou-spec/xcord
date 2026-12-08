// フォートナイト：ボットAI（99体）。
// 契約（fortniteTypes.ts）通り、BOT_NAMES / createBots / updateBots を export する。
// 他モジュール（build / terrain）は import せず、GameState の構造だけに依存する。
// 例外：fortniteCombat の getWeapon だけ import する（0702 #1・セミオート武器の
// トリガー引き直しに現武器の auto / fireRate が要る。combat は型のみ import
// するため循環参照は無い）。
// updateBots は updateGame の末尾で呼ばれ、次フレーム用の input を書き込む。
// グライダー降下中はエンジンの stepGliding が f.yaw を直接読むため、
// 降下中の旋回は input.yaw と f.yaw の両方に書く。

import type { FighterState, GameState, Input, LootItem } from "./fortniteTypes";
import { isTeammate, nearestDownedTeammate } from "./fortniteTypes";
import { getWeapon } from "./fortniteCombat";

/**
 * ボット名（2026-11-25・1702 Team B #15、2026-11-27・1302 Team A B-2 で改訂）。
 * 本家（Fortnite Wiki「Bots」の Username List）は「二単語＋1〜2桁の数字」が
 * 多いがそれだけではなく、数字なし（CrepeSalad 等）・3桁（AtTheBeach321）・
 * 4桁（SpiffyPowder6866）・スペース入り（Brauny Banana）・特殊文字入り
 * （&darkBeast&）が混ざっている。「AIs」ページも "often having two words in
 * camel case followed by a 1 or 2 digit number" と「しばしば」と書くのみ。
 * そのため 105 名のうち 14 名を実在の本家名に入れ替え、パターンを混ぜた
 * （数字なし 10＝うちスペース入り 2・特殊文字 1 を含む、3桁以上 4、
 * 残り 91 が従来の「二単語＋1〜2桁」型）。
 * createBots は重複なしで割り当てるため 99 体分より多めに入れてある。
 * 名前は表示専用（キルフィードは React のテキスト描画で、スペースや & は
 * そのまま表示される。ID・キーとしては使われない）ため、スペース・& は安全。
 */
export const BOT_NAMES: string[] = [
  "GhostChicken12", "BellyFlop40", "KittyCat80", "TurboNinja07", "LuckyStriker23",
  "SilentHunter55", "IronBear34", "ShadowWolf19", "PixelPirate42", "NovaKnight88",
  "StormRider31", "BlazeTiger27", "FrostFalcon64", "ThunderBolt09", "MegaMage73",
  "CyberSamurai15", "DragonKing99", "WolfPack21", "EagleEye47", "RocketMan58",
  "StarDancer66", "MoonKnight03", "SunnyBaker77", "NightOwl29", "CrimsonShark52",
  "GoldenTiger11", "SilverFox36", "HappyClown84", "CrazyBuilder45", "SneakyRogue62",
  "BraveLion18", "ChillyPenguin25", "MuddyFarmer91", "FunkyDancer13", "SaltySailor48",
  "SweatyGamer05", "DustyDriver39", "RustyKnight72", "PeppyPilot26", "JollyFisher54",
  "Meshuncle", "QuietSniper61", "WildPanther33", "CalmWizard17", "BoldArcher79",
  "SwiftJumper44", "CleverFox22", "MightyTitan69", "GentleGiant04", "RapidRacer95",
  "CosmicStar71", "ElectricEel28", "FrozenYeti16", "HiddenNinja93", "JumpyFrog51",
  "KindBaker82", "LazyLion37", "MagicMage14", "NobleKnight60", "OceanRider85",
  "ProudEagle10", "QuickFox76", "RoyalKing02", "SleepyBear63", "TinyTitan41",
  "UltraWolf30", "VividViper57", "WittyWizard24", "YoungHero68", "ZestyZebra90",
  "ArcticFox01", "BananaBandit32", "CandyClown49", "DaringDiver75", "EchoHunter20",
  "FancyFisher43", "GrumpyBear06", "HastyHawk59", "IcyImpala81", "JazzyJumper35",
  "KeenKangaroo97", "LunarWolf50", "MellowMage87", "NiftyNinja38", "OnyxOwl70",
  "PluckyPilot46", "A Sweaty Dog", "&darkBeast&", "SassyShark67", "TidyTiger78",
  "UrbanUmpire89", "CrepeSalad", "WindyWizard65", "DoubleDaring", "YummyBaker21",
  "ZippyZebra56", "SpiffyPowder6866", "AboveMule633", "AtTheBeach321", "HotelBlankets",
  "LuckyNumber4279", "Brauny Banana", "BoldPrediction", "BrainInvader", "FlimsyGoat",
];

function neutralInput(): Input {
  return {
    moveX: 0,
    moveZ: 0,
    yaw: 0,
    pitch: 0,
    firing: false,
    jump: false,
    sprint: false,
    reload: false,
    slot: 0,
    toggleBuild: false,
    buildPiece: null,
    buildMaterial: null,
    placeBuild: false,
    harvest: false,
    useHeal: false,
  };
}

/** from→to を向く yaw（forwardOf(yaw) = (-sin, -cos) に合わせる）。 */
function yawTo(ax: number, az: number, bx: number, bz: number): number {
  return Math.atan2(-(bx - ax), -(bz - az));
}

function dist2(ax: number, az: number, bx: number, bz: number): number {
  return Math.hypot(bx - ax, bz - az);
}

function hasWeapon(bot: FighterState): boolean {
  return bot.slots.some((s) => s !== null);
}

/**
 * 回復に使えるアイテムがあるか（2302 #2・#4）。
 * pickHealKind（fortniteEngine.ts）と同じ選択順（HP→シールド）で、
 * 実際に使える種類があるときだけ true。アイテムはあるのに該当する
 * ゲージが満タンで pickHealKind が null を返す場合に、useHeal を
 * 立てて立ち止まるだけの空振りを防ぐ。
 */
function usableHealKind(bot: FighterState): boolean {
  if (
    bot.hp < 100 &&
    ((bot.heals.medkit ?? 0) > 0 || (bot.heals.bandage ?? 0) > 0)
  ) {
    return true;
  }
  if (
    bot.shield < 100 &&
    ((bot.heals.shield ?? 0) > 0 || (bot.heals.minis ?? 0) > 0)
  ) {
    return true;
  }
  return false;
}

/**
 * 着地直後の猶予判定（2026-11-27 開始直後の死亡対応）。
 * プレイヤーが着地してから LANDING_GRACE_SECONDS 秒以内で、
 * 着地後に攻撃（発射）もしていない場合に true。
 * true のあいだ、ボットの敵走査はプレイヤーを標的・脅威から外す。
 * 攻撃するか時間が過ぎれば猶予は終わる。ボット同士には適用しない
 * （プレイヤー限定）。
 * 2026-12-08 チケット cmxdxq5ea000vwus7sxt8xha3：旧式は「武器を1つも
 * 持たない」ことも条件にしていたため、着地して武器を拾った瞬間に
 * 猶予が切れ、拾った直後に先に降りたボットに撃たれて即死していた。
 * 武器拾得では猶予を切らない（拾うこと自体が猶予の目的のため）。
 * 発射したら猶予終了のままなので、無敵のまま撃つことはできない。
 * エンジン側の被弾防止（fortniteEngine.ts の isPlayerInLandingGrace）
 * と同義にすること。
 */
function isPlayerInLandingGrace(state: GameState, f: FighterState): boolean {
  if (f !== state.player) return false;
  const landAt = f.lastLandAt ?? -Infinity;
  if (!(state.time - landAt < LANDING_GRACE_SECONDS)) return false;
  if ((f.lastFiredAt ?? -Infinity) > landAt) return false;
  return true;
}

/**
 * (x, z) から一番近い敵を探す。味方（excludeTeam が true のとき bot と
 * isTeammate な者）は標的から外す。gliding 中の者は狙わない。
 * プレイヤー死亡時は味方ボットも通常の敵ボットと同じ扱いにするため、
 * 呼び出し側が excludeTeam=false を渡す（その場合は味方も標的になりうる）。
 */
function nearestEnemyTo(
  state: GameState,
  bot: FighterState,
  x: number,
  z: number,
  maxDist: number,
  excludeTeam: boolean,
  /** true のとき視線（#7）が通る敵だけを対象にする。距離順に調べ、最初に
   *  視線が通った敵を返す（丘の向こうの最寄り敵を飛ばして遠くの見える敵を拾う）。 */
  requireLos = false,
): FighterState | null {
  const all: FighterState[] = [state.player, ...state.bots];
  if (!requireLos) {
    let best: FighterState | null = null;
    let bestD = maxDist;
    for (const f of all) {
      // 2026-12-08 チケット cmxdxq5ea000vwus7sxt8xha3：スカイダイビング中
      // もグライダー中と同じく狙わない。空中に無防備で晒されている
      // 降下中のプレイヤーを、先に降りて武器を拾ったボットが撃てる
      // 状態だった（開始直後の即死の一因）。
      if (f === bot || !f.alive || f.gliding || f.skydiving) continue;
      if (excludeTeam && isTeammate(bot, f)) continue;
      if (isPlayerInLandingGrace(state, f)) continue;
      const d = dist2(x, z, f.pos.x, f.pos.z);
      if (d < bestD) {
        bestD = d;
        best = f;
      }
    }
    return best;
  }
  const cands: { f: FighterState; d: number }[] = [];
  for (const f of all) {
    // 2026-12-08 チケット cmxdxq5ea000vwus7sxt8xha3：スカイダイビング中
    // も狙わない（上の requireLos=false 分岐と同じ理由）。
    if (f === bot || !f.alive || f.gliding || f.skydiving) continue;
    if (excludeTeam && isTeammate(bot, f)) continue;
    if (isPlayerInLandingGrace(state, f)) continue;
    const d = dist2(x, z, f.pos.x, f.pos.z);
    if (d < maxDist) cands.push({ f, d });
  }
  cands.sort((a, b) => a.d - b.d);
  for (const c of cands) {
    if (hasLineOfSight(state, bot, c.f)) return c.f;
  }
  return null;
}

function nearestEnemy(
  state: GameState,
  bot: FighterState,
  maxDist: number,
  excludeTeam = true,
  requireLos = false,
): FighterState | null {
  return nearestEnemyTo(state, bot, bot.pos.x, bot.pos.z, maxDist, excludeTeam, requireLos);
}

/**
 * 最寄りのルート。anchor が指定されればその点から anchor.max 以内の物だけ
 * を対象にする（味方ボットがプレイヤーから 60m 以上離れるルートを狙わない用）。
 * B-1・2026-11-27 Team A：弾薬（kind "ammo"）は対象から外す。
 * 本家（Fortnite Wiki「AIs」— "Searching Ammo Crates and not picking up
 * the ammo"）通りボットは弾薬を拾わない（pickUp の case "ammo" がボットに
 * false を返す・0302 A-2）。弾薬を返すと、武器なし分岐・待機分岐が拾えない
 * 弾薬へ向かい続け、その場で足踏みする。ボットのリロードは無限予備弾薬
 * （#11）のため弾薬は不要。nearestLoot の呼び出しは3か所すべてボット専用
 * （グライダー・武器なし・待機）で、プレイヤー側の拾得経路は別（stepPickups
 * → pickUp）のため、ここでの除外はプレイヤーの挙動を変えない。
 */
function nearestLoot(
  state: GameState,
  bot: FighterState,
  maxDist: number,
  anchor?: { x: number; z: number; max: number },
): LootItem | null {
  let best: LootItem | null = null;
  let bestD = maxDist;
  for (const l of state.loot) {
    if (l.kind === "ammo") continue;
    if (anchor && dist2(anchor.x, anchor.z, l.pos.x, l.pos.z) > anchor.max) continue;
    const d = dist2(bot.pos.x, bot.pos.z, l.pos.x, l.pos.z);
    if (d < bestD) {
      bestD = d;
      best = l;
    }
  }
  return best;
}

/**
 * 視線判定・反応遅延・エモート用のボットごとの記憶（2026-11-25・1702 Team B）。
 * GameState をシリアライズ可能に保つため FighterState には置かず WeakMap に置く。
 * spottedAt/ spottedId = 最後に敵を「見た」時刻とその敵 id（#9 反応遅延用）。
 * lastKills = 前ティックのキル数（#14 キル時エモートの検出用）。
 * emoteUntil / nextCrouchAt / crouchUntil = エモート・しゃがみのタイマー。
 */
interface BotMemory {
  spottedAt: number;
  spottedId: string | null;
  lastKills: number;
  emoteUntil: number;
  nextCrouchAt: number;
  crouchUntil: number;
  /** 次にスライドを試みてよい時刻（B-6・28巡）。0 = いつでも可。 */
  nextSlideAt: number;
  /** 2x1ボックス建築の残り手順（0302 #6）。null = ボックス建築中でない。 */
  boxQueue: BoxStep[] | null;
  /** 現在のボックス手順を保持しているティック数（設置されるまで待つ用）。 */
  boxStepTicks: number;
  /**
   * セミオート武器の最後のトリガー引き直し時刻（0702 #1）。
   * エンジンが非オート武器を立ち上がりエッジでのみ発射するため、
   * ボットも発射間隔が空いたらトリガーを離して引き直す必要がある。
   */
  lastTriggerAt: number;
  /**
   * 壁の立ち往生・迂回（2302 #1）。lastX/lastZ/lastPosAt/stuckSecs =
   * 1秒ごとの進捗で「進めていない時間」を測る。detour = 迂回中の目標
   * （ドア前・角）とその期限・到着半径。null = 迂回中でない。
   * 到着半径は角だけ 1.2m に絞る（角の迂回点は角から 3m 外なので、
   * 2.5m だと角を回る前に「到着」してドア迂回へ戻り、裏壁へ逆戻りする
   * 無限ループになる。ドア前は 2.5m でよい）。
   */
  lastX: number;
  lastZ: number;
  lastPosAt: number;
  stuckSecs: number;
  detour: { x: number; z: number; until: number; arriveR: number } | null;
}
/** 2x1ボックス建築の1手順（0302 #6）。wall は yaw 方向の前方1セルに置く。 */
type BoxStep = { piece: "wall" | "floor" | "roof"; yaw: number };
const botMemory = new WeakMap<FighterState, BotMemory>();
function memoryOf(bot: FighterState): BotMemory {
  let m = botMemory.get(bot);
  if (!m) {
    m = {
      spottedAt: -1000,
      spottedId: null,
      lastKills: 0,
      emoteUntil: 0,
      nextCrouchAt: 0,
      crouchUntil: 0,
      nextSlideAt: 0,
      boxQueue: null,
      boxStepTicks: 0,
      lastTriggerAt: -1000,
      lastX: 0,
      lastZ: 0,
      lastPosAt: -1000,
      stuckSecs: 0,
      detour: null,
    };
    botMemory.set(bot, m);
  }
  return m;
}

/** 発見距離（#8）：skill 0.2→47m、0.5→80m、1.0→135m。旧式は最大60m。 */
export const BOT_SPOT_DIST_BASE = 25;
export const BOT_SPOT_DIST_PER_SKILL = 110;
/**
 * 戦闘中のスライド（B-6・28巡。以下すべて設計値）。
 * 本家はボットが戦闘中の移動にスライドを混ぜる（コミュニティのボット
 * 見分け方インフォグラフィック2件のみが根拠で、Wiki「Bots」にスライドの
 * 記載はないため確度：中。頻度は控えめにしている）。
 * - BOT_SLIDE_RATE_PER_SEC：接近中にスライドを試みる頻度（/秒）。
 * - BOT_SLIDE_COOLDOWN_SEC：次のスライドまでの最短間隔（＋0〜同秒のランダム）。
 * - BOT_SLIDE_MIN_DIST／MAX_DIST：スライドを試みる敵との距離（m）。
 */
export const BOT_SLIDE_RATE_PER_SEC = 0.4;
export const BOT_SLIDE_COOLDOWN_SEC = 6;
export const BOT_SLIDE_MIN_DIST = 12;
export const BOT_SLIDE_MAX_DIST = 40;
/** 標的探索の上限距離（#8）：旧式 70m → 150m。 */
export const BOT_ENEMY_SEARCH_DIST = 150;
/**
 * 着地直後の猶予（2026-11-27 開始直後の死亡対応。チケット班の指示 §3）。
 * プレイヤーが着地してからこの秒数のあいだ、武器を持たず・攻撃もして
 * いなければ、ボットはそのプレイヤーを標的にしない。
 * 5秒は仮定値（チケット班の指示は 5〜8秒）。本家に同仕様の出典はない。
 * なおチケット班のレポートは resolveBotTarget（910行目付近）を標的選定と
 * 書いているが、resolveBotTarget は壁迂回の「移動目標」を返す関数で、
 * 戦闘の標的選定は nearestEnemy／nearestEnemyTo（＋脅威判定の
 * nearestLiveEnemy）が担う。猶予はその3走査に入れる。
 */
export const LANDING_GRACE_SECONDS = 5;
/** 反応遅延（#9）：1.0 - skill*0.7 秒（skill 1.0→0.3秒、0.2→0.86秒）。 */
export function botReactionDelay(skill: number): number {
  return 1.0 - skill * 0.7;
}

/** 武器 defId（"ar-common" 等）の先頭が武器種。combat への import なしで判別する。 */
function weaponKindOf(defId: string): string {
  return defId.split("-")[0] ?? "";
}

/**
 * 距離に応じた最適スロット（#1）。
 * 12m未満→ショットガン、12〜40m→AR/SMG、40m超→AR/スナイパー。
 * 該当種が無ければ AR → 任意の武器 → 現在スロットの順でフォールバック。
 * 戻り値はスロット index（0..4）。武器が無ければ -1。
 */
function bestSlotForRange(bot: FighterState, dist: number): number {
  const kinds =
    dist < 12 ? ["shotgun"] : dist <= 40 ? ["ar", "smg"] : ["ar", "sniper"];
  for (const kind of kinds) {
    for (let i = 0; i < bot.slots.length; i++) {
      const s = bot.slots[i];
      if (s && weaponKindOf(s.defId) === kind) return i;
    }
  }
  for (let i = 0; i < bot.slots.length; i++) {
    const s = bot.slots[i];
    if (s && weaponKindOf(s.defId) === "ar") return i;
  }
  for (let i = 0; i < bot.slots.length; i++) {
    if (bot.slots[i]) return i;
  }
  return -1;
}

/**
 * 建築に使える素材を選ぶ（#12）。木材が BUILD_COST（10）未満なら
 * レンガ→鉄の順で代替する。どれも足りなければ null。
 */
function chooseBuildMaterial(bot: FighterState): "wood" | "brick" | "metal" | null {
  if ((bot.materials.wood ?? 0) >= 10) return "wood";
  if ((bot.materials.brick ?? 0) >= 10) return "brick";
  if ((bot.materials.metal ?? 0) >= 10) return "metal";
  return null;
}

/** ボットの所持素材の合計（0302 #6：ボックス建築の可否判定用）。 */
function totalMaterials(bot: FighterState): number {
  return (
    (bot.materials.wood ?? 0) +
    (bot.materials.brick ?? 0) +
    (bot.materials.metal ?? 0)
  );
}

/** 2x1ボックス建築の対象 skill（0302 #6）。これ未満は従来通り1枚ずつ建てる。 */
export const BOT_BOX_MIN_SKILL = 0.7;
/** 撃たれた直後とみなす窓（0302 #6）：lastDamagedAt からこの秒数以内。 */
export const BOT_BOX_TRIGGER_DAMAGE_WINDOW_SEC = 2.0;
/** 体力がこの値未満でもボックス建築を始める（0302 #6）。 */
export const BOT_BOX_TRIGGER_HP = 80;
/** ボックス建築に必要な素材（0302 #6）：床＋壁4枚＋屋根＝6ピース×10。 */
export const BOT_BOX_MIN_MATERIALS = 60;
/**
 * ボットの収穫の打ち切り値（B-5・2026-11-28 23巡）。本家 Wiki「Bots」は
 * 倒したボットが "usually have plenty of Materials" とするが、旧式は
 * 合計30で収穫を打ち切っており、壁3〜4枚分しか持たなかった。
 * 2x1ボックス建築に必要な BOT_BOX_MIN_MATERIALS = 60 に届くよう、
 * 調査の推奨 100〜200 の中間値 150 とした。1振り約9〜16素材のため
 * 150 まで貯めるのに約10〜16振り（約10〜16秒）かかる。
 * 建築頻度・バランスへの影響：素材は建築で消費される（1ピース10・
 * ボックス1回60）ため、150あっても最大15ピース分で頭打ちになり、
 * 収穫し直さない限り建築し続けられない。素材ルートの拾得は別枠。
 */
export const BOT_HARVEST_MATERIAL_CAP = 150;
/** ボックスの1手順が置かれずにスキップされるまでのティック数（0302 #6）。
 * ターボ建築は 0.05秒間隔のため、通常は数ティックで置かれる。
 * 既に同種ピースがある・素材切れ等のときの無限待ち防止。 */
export const BOT_BOX_STEP_TIMEOUT_TICKS = 12;
/** ダウン中のボットが敵から逃げ始める距離（0302 #7）。 */
export const DOWNED_FLEE_DIST = 40;
/**
 * ダウン中の転がり（A-3・2026-11-27 Team A。Chapter 7 Season 1 以降）。
 * 本家（Fortnite Wiki「Bots」）：ボットはダウン中に「後ろ向きに這い、
 * プレイヤーや他のボットから転がって離れる」。
 * トリガー：生きた敵が DOWNED_ROLL_TRIGGER_DIST 以内にいるときだけ
 * 転がる（遠くの敵に転がる必要はない）。1回の転がりは
 * DOWNED_ROLL_DURATION_SEC 秒、速度はエンジン側の DOWNED_ROLL_SPEED
 * （6.5m/s・這いの約2.7倍）。次の転がりまでは
 * DOWNED_ROLL_COOLDOWN_SEC 秒の間隔を空ける。
 */
export const DOWNED_ROLL_TRIGGER_DIST = 12;
export const DOWNED_ROLL_DURATION_SEC = 0.7;
export const DOWNED_ROLL_COOLDOWN_SEC = 4;

/**
 * 2x1ボックス建築の手順（0302 #6）。
 * 本家（Fortnite Wiki「Bots」・Chapter 7 Season 1 以降）の基本の防御形。
 * 床→4方向の壁→屋根の順で、自分のいるセルを囲う。
 * 壁は yaw で向きを変えて前方1セルに置く（fortniteBuild.ts の
 * pieceTarget と同じ約束：yaw=0→-Z、π/2→-X、π→+Z、-π/2→+X）。
 * 屋根は足元セル・段+1、床は足元セルなので yaw は使わない（0 固定）。
 */
function boxSteps(): BoxStep[] {
  return [
    { piece: "floor", yaw: 0 },
    { piece: "wall", yaw: 0 },
    { piece: "wall", yaw: Math.PI / 2 },
    { piece: "wall", yaw: Math.PI },
    { piece: "wall", yaw: -Math.PI / 2 },
    { piece: "roof", yaw: 0 },
  ];
}

/**
 * ボックスの1手順が既に置かれているか（0302 #6）。
 * pieceTarget と同じ計算をボット側で再現する（ボットは build を
 * import しない契約のため）。1セル=4m、1段=4m。
 * 置かれていれば次へ進む・置かれていなければ同じ手順を保持し続ける
 * （ターボ建築 0.05秒間隔のため、毎ティック切り替えると置き損ねる）。
 */
function boxStepDone(state: GameState, bot: FighterState, step: BoxStep): boolean {
  const gx = Math.round(bot.pos.x / 4);
  const gz = Math.round(bot.pos.z / 4);
  const groundY = state.world.heightAt(bot.pos.x, bot.pos.z);
  const level = Math.max(0, Math.round((bot.pos.y - groundY) / 4));
  let tx = gx;
  let tz = gz;
  let tl = level;
  if (step.piece === "wall") {
    tx = gx + Math.round(-Math.sin(step.yaw));
    tz = gz + Math.round(-Math.cos(step.yaw));
  } else if (step.piece === "roof") {
    tl = level + 1;
  }
  return state.pieces.some(
    (p) => p.type === step.piece && p.gx === tx && p.gz === tz && p.level === tl,
  );
}

/**
 * ボットが自分の建てたボックスの中にいるか（2302 #4）。
 * boxStepDone を 6 手順すべてに流用し、床・4方向の壁・屋根が
 * 全部そろっているときだけ true。箱の外に出れば false に戻る。
 * 呼び出しは回復可否の判定時に限る（毎ティック全ボットでは走査
 * しない。state.pieces の走査が最大 6 回だが、回復候補のボット・
 * 敵が近いときに限られる）。
 */
function isInBox(state: GameState, bot: FighterState): boolean {
  return boxSteps().every((step) => boxStepDone(state, bot, step));
}

/**
 * 生きた敵だけを探す（0302 #7：ダウン中の敵からは逃げない）。
 * nearestEnemy と同じ走査だが、downed=true の者を対象から外す。
 */
function nearestLiveEnemy(
  state: GameState,
  bot: FighterState,
  maxDist: number,
  excludeTeam: boolean,
): FighterState | null {
  const all: FighterState[] = [state.player, ...state.bots];
  let best: FighterState | null = null;
  let bestD = maxDist;
  for (const f of all) {
    // 2026-12-08 チケット cmxdxq5ea000vwus7sxt8xha3：スカイダイビング中
    // も狙わない（nearestEnemyTo と同じ理由）。
    if (f === bot || !f.alive || f.gliding || f.skydiving || f.downed === true) continue;
    if (excludeTeam && isTeammate(bot, f)) continue;
    if (isPlayerInLandingGrace(state, f)) continue;
    const d = dist2(bot.pos.x, bot.pos.z, f.pos.x, f.pos.z);
    if (d < bestD) {
      bestD = d;
      best = f;
    }
  }
  return best;
}

/**
 * 2点間の視線が通っているか（#7・発見用）。
 * 眼（from.y+1.5）から相手の胸（to.y+1.0）へ線分を引き、
 * 地形・建物・プロップ・建築ピースのいずれかに遮られれば false。
 * 地形は 4m 刻みで heightAt と比較する（丘の稜線越しを防ぐ）。
 * 建物は回転を考慮した AABB 近似、プロップは円柱近似（木・岩・車のみ。
 * 低木は視線を遮らない）、ピースは球近似（中心±2.8m）で判定する。
 * 始点が建物・プロップの内側にある場合はその障害物を無視する
 * （建物の壁はすり抜け可能なため、屋内にいるボットの視線を殺さない）。
 */
export function hasLineOfSight(
  state: GameState,
  from: FighterState,
  to: FighterState,
): boolean {
  const ax = from.pos.x;
  const ay = from.pos.y + 1.5;
  const az = from.pos.z;
  const bx = to.pos.x;
  const by = to.pos.y + 1.0;
  const bz = to.pos.z;
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const len = Math.hypot(dx, dy, dz);
  if (len < 0.001) return true;
  // ---- 地形 ----
  const steps = Math.max(1, Math.ceil(len / 4));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = ax + dx * t;
    const z = az + dz * t;
    const y = ay + dy * t;
    if (state.world.heightAt(x, z) > y + 0.1) return false;
  }
  const minX = Math.min(ax, bx) - 3;
  const maxX = Math.max(ax, bx) + 3;
  const minZ = Math.min(az, bz) - 3;
  const maxZ = Math.max(az, bz) + 3;
  // ---- 建物（AABB 近似） ----
  for (const b of state.world.buildings) {
    if (b.x < minX || b.x > maxX || b.z < minZ || b.z > maxZ) continue;
    const baseY = state.world.heightAt(b.x, b.z);
    const topY = baseY + b.floors * 3.2;
    if (Math.max(ay, by) < baseY || Math.min(ay, by) > topY) continue;
    const c = Math.abs(Math.cos(b.rotY));
    const s = Math.abs(Math.sin(b.rotY));
    const hx = (b.w * c + b.d * s) / 2;
    const hz = (b.w * s + b.d * c) / 2;
    // 2D 線分と AABB のスラブ法。始点が内側なら無視する。
    let t0 = 0;
    let t1 = 1;
    let ok = true;
    for (const [o, d, lo, hi] of [
      [ax, dx, b.x - hx, b.x + hx],
      [az, dz, b.z - hz, b.z + hz],
    ] as const) {
      if (Math.abs(d) < 1e-9) {
        if (o < lo || o > hi) {
          ok = false;
          break;
        }
      } else {
        let ta = (lo - o) / d;
        let tb = (hi - o) / d;
        if (ta > tb) {
          const tmp = ta;
          ta = tb;
          tb = tmp;
        }
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
        if (t0 > t1) {
          ok = false;
          break;
        }
      }
    }
    if (!ok || t0 <= 0) continue;
    const tm = (t0 + t1) / 2;
    const yMid = ay + dy * tm;
    if (yMid > baseY - 1 && yMid < topY) return false;
  }
  // ---- プロップ（円柱近似） ----
  for (const p of state.world.props) {
    if (p.kind === "bush") continue;
    if (p.x < minX || p.x > maxX || p.z < minZ || p.z > maxZ) continue;
    const radius = p.kind === "tree" ? 0.9 * p.scale : p.kind === "rock" ? 1.6 * p.scale : 2.0 * p.scale;
    const topY = p.y + (p.kind === "tree" ? 6 * p.scale : p.kind === "rock" ? 2 * p.scale : 1.6 * p.scale);
    if (Math.max(ay, by) < p.y || Math.min(ay, by) > topY) continue;
    // 線分への最接近点（2D）。
    const segLen2 = dx * dx + dz * dz;
    if (segLen2 < 1e-9) continue;
    let t = ((p.x - ax) * dx + (p.z - az) * dz) / segLen2;
    t = Math.max(0, Math.min(1, t));
    if (t <= 0.05) continue; // 始点直近のプロップは無視する。
    const cx = ax + dx * t;
    const cz = az + dz * t;
    if (Math.hypot(p.x - cx, p.z - cz) >= radius) continue;
    const yAt = ay + dy * t;
    if (yAt < topY) return false;
  }
  // ---- 建築ピース（球近似。エディットの穴は無視＝保守的に遮るとみなす） ----
  for (const piece of state.pieces) {
    const px = piece.gx * 4;
    const pz = piece.gz * 4;
    if (px < minX || px > maxX || pz < minZ || pz > maxZ) continue;
    const py = state.world.heightAt(px, pz) + piece.level * 4 + 2;
    const segLen2 = dx * dx + dy * dy + dz * dz;
    let t = ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / segLen2;
    t = Math.max(0, Math.min(1, t));
    if (t <= 0.02) continue;
    const cx = ax + dx * t;
    const cy = ay + dy * t;
    const cz = az + dz * t;
    if (Math.hypot(px - cx, py - cy, pz - cz) < 2.8) return false;
  }
  return true;
}

/** 最寄りの未開封の宝箱（#2）。 */
function nearestUnopenedChestFor(
  state: GameState,
  bot: FighterState,
  maxDist: number,
  anchor?: { x: number; z: number; max: number },
): { x: number; z: number } | null {
  let best: { x: number; z: number } | null = null;
  let bestD = maxDist;
  for (const c of state.chests) {
    if (c.opened) continue;
    if (anchor && dist2(anchor.x, anchor.z, c.pos.x, c.pos.z) > anchor.max) continue;
    const d = dist2(bot.pos.x, bot.pos.z, c.pos.x, c.pos.z);
    if (d < bestD) {
      bestD = d;
      best = c.pos;
    }
  }
  return best;
}

/**
 * グライダー中の POI 指向（#16）。
 * 最寄りの POI を選び、その中心から 200m 以内のルートのうち
 * POI 中心に一番近いものを目的地にする。ルートが無ければ POI 中心自体へ。
 * POI が無ければ null（従来の最寄りルートへフォールバックする）。
 */
function nearestPoiLootTarget(
  state: GameState,
  bot: FighterState,
): { x: number; z: number } | null {
  if (state.world.pois.length === 0) return null;
  let poi: { x: number; z: number } | null = null;
  let bestPoiD = Infinity;
  for (const p of state.world.pois) {
    const d = dist2(bot.pos.x, bot.pos.z, p.x, p.z);
    if (d < bestPoiD) {
      bestPoiD = d;
      poi = p;
    }
  }
  if (!poi) return null;
  let best: { x: number; z: number } | null = null;
  let bestD = Infinity;
  for (const l of state.loot) {
    // B-1・2026-11-27 Team A：弾薬は降下目標からも外す（nearestLoot と同じ理由。
    // ボットは弾薬を拾わないため、弾薬の場所へ降りても武器がないままになる）。
    if (l.kind === "ammo") continue;
    const dPoi = dist2(poi.x, poi.z, l.pos.x, l.pos.z);
    if (dPoi > 200) continue;
    if (dPoi < bestD) {
      bestD = dPoi;
      best = l.pos;
    }
  }
  return best ?? poi;
}

/**
 * 進行方向の段差でジャンプすべきか（#4）。
 * 地形は滑らかで 1.5m 先の上りは実測で最大 0.09m しかないため、
 * 地形の段差（0.5m 以上）だけではまず発火しない。実質の段差は
 * POI 建物のポーチ（高さ 0.6m／1.0m）で、前方 1.5m にその上面が
 * あればジャンプする（マントル上限 1.2m の範囲でよじ登る）。
 */
function shouldJump(state: GameState, bot: FighterState, yaw: number): boolean {
  if (!bot.grounded) return false;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const aheadX = bot.pos.x + fx * 1.5;
  const aheadZ = bot.pos.z + fz * 1.5;
  const rise =
    state.world.heightAt(aheadX, aheadZ) - state.world.heightAt(bot.pos.x, bot.pos.z);
  if (rise > 0.5) return true;
  // 建物のポーチ（低い段差）：前方 1.5m の点が段の上面の範囲内で、
  // 段の上面が足元より 0.4〜1.2m 高ければジャンプする。
  for (const b of state.world.buildings) {
    if (Math.abs(b.x - aheadX) > 20 || Math.abs(b.z - aheadZ) > 20) continue;
    const baseY = state.world.heightAt(b.x, b.z);
    for (const st of b.steps ?? []) {
      const cos = Math.cos(b.rotY);
      const sin = Math.sin(b.rotY);
      const cx = b.x + st.dx * cos - st.dz * sin;
      const cz = b.z + st.dx * sin + st.dz * cos;
      const lx = (aheadX - cx) * cos + (aheadZ - cz) * sin;
      const lz = -(aheadX - cx) * sin + (aheadZ - cz) * cos;
      if (Math.abs(lx) > st.w / 2 + 0.3 || Math.abs(lz) > st.d / 2 + 0.3) continue;
      const stepRise = baseY + st.h - bot.pos.y;
      if (stepRise > 0.4 && stepRise <= 1.2) return true;
    }
  }
  return false;
}

/** ボットのエモートの長さ（#14）。ループしないもの 2.0秒、ループするもの 3.0秒。 */
export const BOT_EMOTE_ONE_SHOT_SECONDS = 2.0;
export const BOT_EMOTE_LOOP_SECONDS = 3.0;
const BOT_EMOTE_LOOP_IDS = new Set(["dance", "floss", "robot", "spin", "conga", "high-five"]);
/**
 * トラバーサルエモートの id（A-10・2026-11-27 1502）。
 * fortniteEmotes.ts の EMOTES の traversal: true と同期させること
 * （BOT_EMOTE_LOOP_IDS と同じくローカルの写し。ボット側は emotes を
 * import しない契約のため、ここで持つ。現行は conga のみ）。
 */
const BOT_TRAVERSAL_EMOTE_IDS = new Set(["conga"]);
/**
 * トラバーサルエモート中のボットの移動速度（m/s。A-10）。
 * エンジンの JOG_SPEED（fortniteEngine.ts:258・2m/s）と同じ値。
 * 本家 Wiki「Movement」表でエモート可の移動状態は Jogging (Slow) 2m/s のみ。
 */
export const BOT_TRAVERSAL_EMOTE_JOG_SPEED = 2;
/**
 * エンジンの歩行速度 WALK_SPEED（fortniteEngine.ts:179・5.48m/s）の写し。
 * input.moveZ の比率計算用（2 / 5.48 ≒ 0.365 で約 2m/s になる）。
 * エンジンは input の大きさを速度に反映する（len <= 1 は正規化しない）。
 */
const BOT_WALK_SPEED = 5.48;
/** キル時・待機時に出すエモートの候補（fortniteEmotes.ts の EMOTES の id）。 */
const BOT_KILL_EMOTES = ["cheer", "taunt", "dance", "laugh"];
const BOT_IDLE_EMOTES = ["wave", "dance", "bow"];

/** ボットにエモートを開始させる（#14）。二重書きする：
 * - bot.emoteId / bot.emoteStartedAt：Team B 自前の状態（ゲーム内時刻 state.time・秒。
 *   updateBots の期限切れ判定が読む）。
 * - bot.emote：Team C のフィールド（シンクロ参加・ミミック・ボットのダンス描画が読む）。
 *   startedAt は performance.now()（ms・壁時計）でなければならない。
 *   state.time（ゲーム内秒）を入れると描画側の (now - startedAt)/1000 が
 *   数千秒になり、nearestDancingBot の 0〜30秒フィルタで弾かれて
 *   シンクロ参加・ミミックが動かないままになる（Team C の型コメント通り）。
 */
function startBotEmote(state: GameState, bot: FighterState, emoteId: string): void {
  bot.emoteId = emoteId;
  bot.emoteStartedAt = state.time;
  bot.emote = {
    id: emoteId,
    startedAt: typeof performance !== "undefined" ? performance.now() : Date.now(),
  };
  memoryOf(bot).emoteUntil =
    state.time + (BOT_EMOTE_LOOP_IDS.has(emoteId) ? BOT_EMOTE_LOOP_SECONDS : BOT_EMOTE_ONE_SHOT_SECONDS);
}

/** ボットのエモート状態を両フィールドともクリアする（#14・Team C すり合わせ）。 */
function clearBotEmote(bot: FighterState): void {
  bot.emoteId = null;
  bot.emoteStartedAt = undefined;
  bot.emote = null;
}

/**
 * ボットのアウトフィット候補（28巡 B-8）。
 * SKINS（fortniteCosmetics.ts）の id と一致させること。描画側は
 * getSkinById(id) で色を引く。本家はボットごとに別アウトフィットを使う
 * （Wiki「Bots」Cosmetics 節「Bots will use a set number of cosmetics,
 * ranging from Recruit Outfits to even in rare occasions Unreleased
 * Cosmetics」）。コラボ・パス限定も含めた全スキンから選ぶ（本家も
 * 未発売コスメをボットが使うことがあるため）。
 * 注意：ここに無い id を追加しないこと。SKINS に新スキンが増えたら
 * こちらにも追加すること。2026-12-04 L-35：チョッパーはスキンから
 * サイドキックに移行したため SKINS から外れ、ここからも外した
 * （ボットの skinId は描画で getSkinById 解決されない＝BOT_COLORS
 * で色を付けるため、生成・描画とも壊れないことを確認済み）。
 */
export const BOT_OUTFIT_IDS: readonly string[] = [
  "default", "ranger", "striker", "pop", "snow", "shadow", "midnight",
  "legend", "surfer", "sunset", "pixel", "ember", "volt", "ninja",
  "aurora", "galaxy", "coral-pop", "frost-ranger", "golden-volt",
  "shadow-pixel", "mint-surfer", "crimson-aurora", "midnight-galaxy",
  "sunset-ember", "luffy", "nami", "usopp", "zoro", "sanji",
  "buggy", "ace", "robin", "kawaii-leader", "buccaneer-jones",
  "charlotte-sensei", "captain-x",
];

/**
 * ボットのバックブリング候補（28巡 B-8）。
 * バックブリングのカタログ自体が xcord に存在しないため、ボット用の
 * プールをここで定義する（全て設計値）。shape は描画側が解釈する
 * 簡易形状（pack＝リュック、cape＝マント、shield＝盾、wings＝翼、
 * quiver＝矢筒、satchel＝肩掛け袋）。本家のバックブリングの形状・色の
 * 実値は未確認のため、実物と一致しないものがある。
 */
export interface BotBackblingDef {
  id: string;
  name: string;
  shape: "pack" | "cape" | "shield" | "wings" | "quiver" | "satchel";
  color: string;
}
export const BOT_BACKBLINGS: readonly BotBackblingDef[] = [
  { id: "bb-pack-ridge", name: "リュック", shape: "pack", color: "#7c5a3a" },
  { id: "bb-cape-crimson", name: "マント", shape: "cape", color: "#b91c1c" },
  { id: "bb-shield-round", name: "円盾", shape: "shield", color: "#94a3b8" },
  { id: "bb-wings-angel", name: "翼", shape: "wings", color: "#f8fafc" },
  { id: "bb-quiver-hunter", name: "矢筒", shape: "quiver", color: "#92400e" },
  { id: "bb-satchel-scout", name: "肩掛け袋", shape: "satchel", color: "#3f6212" },
  { id: "bb-pack-neon", name: "ネオンリュック", shape: "pack", color: "#22d3ee" },
  { id: "bb-cape-shadow", name: "影マント", shape: "cape", color: "#1f2937" },
  { id: "bb-shield-tower", name: "塔盾", shape: "shield", color: "#78350f" },
  { id: "bb-wings-bat", name: "コウモリ翼", shape: "wings", color: "#312e81" },
  { id: "bb-pack-tank", name: "酸素タンク", shape: "pack", color: "#0e7490" },
  { id: "bb-cape-banner", name: "旗", shape: "cape", color: "#166534" },
];

/** 文字列の簡易ハッシュ（FNV-1a）。B-8 の割り当てに使う。 */
function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function createBots(count: number, rng: () => number): FighterState[] {
  // 名前をシャッフルして重複なしで割り当てる。
  const names = [...BOT_NAMES];
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [names[i], names[j]] = [names[j], names[i]];
  }
  const bots: FighterState[] = [];
  for (let i = 0; i < count; i++) {
    // skill 分布：0.2〜0.5 が約6割、0.5〜0.8 が約3割、0.8〜1.0 が約1割。
    const r = rng();
    let skill: number;
    if (r < 0.6) skill = 0.2 + rng() * 0.3;
    else if (r < 0.9) skill = 0.5 + rng() * 0.3;
    else skill = 0.8 + rng() * 0.2;
    // バトルパスレベル（16巡 B-3。本家はキルフィードでボットのBPレベルが見える）。
    // 分布の本家出典はないため skill と同じ 60/30/10 の重みで割り振る
    // （低レベル 1〜30 が約6割、中 31〜70 が約3割、高 71〜100 が約1割）。
    // 実ロビーも低レベルが多数・高レベルは少数という想定の設計値。
    const lr = rng();
    let battlePassLevel: number;
    if (lr < 0.6) battlePassLevel = 1 + Math.floor(rng() * 30);
    else if (lr < 0.9) battlePassLevel = 31 + Math.floor(rng() * 40);
    else battlePassLevel = 71 + Math.floor(rng() * 30);
    bots.push({
      id: `bot-${i}`,
      name: names[i % names.length],
      isBot: true,
      skill,
      battlePassLevel,
      // B-8（28巡）：アウトフィット一式とバックブリングを割り当てる。
      // 名前＋通し番号のハッシュで決めるため、createBots の rng 消費量は
      // 変わらない（既存プローブの再現性に影響しない）。名前は試合ごとに
      // シャッフルされるため、同じ番号でも試合ごとに違う組み合わせになる。
      skinId:
        BOT_OUTFIT_IDS[
          hashStr(names[i % names.length] + "#" + i) % BOT_OUTFIT_IDS.length
        ],
      backblingId:
        BOT_BACKBLINGS[
          hashStr("bb#" + i + "#" + names[i % names.length]) %
            BOT_BACKBLINGS.length
        ].id,
      pos: { x: 0, y: 300, z: 0 },
      yaw: rng() * Math.PI * 2,
      hp: 100,
      shield: 0,
      alive: true,
      kills: 0,
      grounded: false,
      vy: 0,
      slots: [null, null, null, null, null],
      currentSlot: 0,
      materials: { wood: 0, brick: 0, metal: 0 },
      ammo: { light: 0, medium: 0, heavy: 0, shells: 0 },
      heals: {},
      buildMode: false,
      selectedPiece: "wall",
      selectedMaterial: "wood",
      healingLeft: 0,
      healingKind: null,
      input: neutralInput(),
      gliding: false,
      lastDamagedAt: -1000,
    });
  }
  return bots;
}

/**
 * ストームの移動先（#6・#10）。次の円の中心 targetCenter を使う。
 * Team A が試合開始時に targetCenter を決める前提だが、無い場合の
 * フォールバックとして targetCenter が現在の円の内側になければ
 * 現在の中心を使う（初期値 (0,0) は中心と同一なので同じ結果になる）。
 */
/**
 * 直線 (ax,az)→(bx,bz) が建物の壁を横切るか。横切るなら迂回先を返す
 * （2302 #1・ボット用。fortniteEngine.ts の resolveBuildingWallCollision
 * と同じ幾何（建物ローカル座標・外形の矩形・ドア開口部）で見る。
 * ボット側はエンジン import 禁止の契約（ファイル先頭）のため自前実装）。
 * - 標的が建物の内側なら、その建物の最も近いドアの前（外側 1.5m）。
 *   ただし進路が正面のドア開口部を通る場合は壁を横切らない（null）。
 * - 標的が建物の外側なら、直線が入る側の角の外側（対角へ 3m）。
 * - 始点・終点とも建物の内側なら壁は横切らない。
 * - 屋根の上（feetY が屋根上面以上）のときは壁が遮らないため null。
 * 壁の破壊はしない（本家ボットは壁をつるはしで壊して入ることもあるが、
 * 建物の壁に耐久・破壊の仕組みが無く、今回の範囲では迂回で対応する）。
 */
function botWallDetourTarget(
  state: GameState,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  feetY: number,
  /** true のとき、標的が建物の中でもドアではなく角へ迂回する
   * （ドアの正面軸上で壁に正対して滑れないときのフォールバック）。 */
  cornerOnly = false,
): { x: number; z: number; kind: "door" | "corner"; buildingIndex: number } | null {
  let best: {
    t: number;
    detour: { x: number; z: number; kind: "door" | "corner"; buildingIndex: number };
  } | null = null;
  for (let bi = 0; bi < state.world.buildings.length; bi++) {
    const b = state.world.buildings[bi];
    const cos = Math.cos(b.rotY);
    const sin = Math.sin(b.rotY);
    const baseY = state.world.heightAt(b.x, b.z);
    const topY = baseY + b.floors * 3.2;
    if (feetY >= topY - 0.05) continue;
    // 建物ローカル座標へ（回転の逆変換）。
    const alx = (ax - b.x) * cos + (az - b.z) * sin;
    const alz = -(ax - b.x) * sin + (az - b.z) * cos;
    const blx = (bx - b.x) * cos + (bz - b.z) * sin;
    const blz = -(bx - b.x) * sin + (bz - b.z) * cos;
    const hw = b.w / 2;
    const hd = b.d / 2;
    const inside = (x: number, z: number): boolean =>
      Math.abs(x) <= hw && Math.abs(z) <= hd;
    const aIn = inside(alx, alz);
    const bIn = inside(blx, blz);
    if (aIn && bIn) continue;
    // 線分と矩形の交わり（スラブ法）。入る t0・出る t1 を求める。
    const ddx = blx - alx;
    const ddz = blz - alz;
    let t0 = 0;
    let t1 = 1;
    let ok = true;
    for (const [o, d, lo, hi] of [
      [alx, ddx, -hw, hw],
      [alz, ddz, -hd, hd],
    ] as const) {
      if (Math.abs(d) < 1e-9) {
        if (o < lo || o > hi) {
          ok = false;
          break;
        }
      } else {
        let ta = (lo - o) / d;
        let tb = (hi - o) / d;
        if (ta > tb) {
          const tmp = ta;
          ta = tb;
          tb = tmp;
        }
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
        if (t0 > t1) {
          ok = false;
          break;
        }
      }
    }
    if (!ok || t0 >= 1 || t1 <= 0) continue;
    if (best && t0 >= best.t) continue;
    // 正面のドア開口部を通る進路は壁を横切らない（ドアから入る・出る）。
    // 入る点（t0）・出る点（t1）のうち、正面（lz = +hd）のものを見る。
    const throughDoor = (t: number): boolean => {
      const ex = alx + ddx * t;
      const ez = alz + ddz * t;
      if (ez < hd - 1e-6) return false;
      for (const d of state.doors) {
        if (d.buildingIndex !== bi) continue;
        const doorDx = (d.x - b.x) * cos + (d.z - b.z) * sin;
        if (Math.abs(ex - doorDx) <= d.width / 2) return true;
      }
      return false;
    };
    if (!aIn && bIn && throughDoor(t0)) continue;
    if (aIn && !bIn && throughDoor(t1)) continue;
    // 入る点（ローカル）に最も近い角。外側へ 3m ずらして迂回先にする。
    // 3m 外なのは、角を回る前に「到着」扱いにならないため（到着半径は
    // 角 1.2m。裏壁に沿って滑る最接近は 2.6m 以上あり、角を回らないと
    // 1.2m 以内に入れない）。2m では到着半径 2.5m と干渉してループした。
    const ex = alx + ddx * t0;
    const ez = alz + ddz * t0;
    const corner = (): { x: number; z: number } => {
      const clx = (ex >= 0 ? hw : -hw) + (ex >= 0 ? 3 : -3);
      const clz = (ez >= 0 ? hd : -hd) + (ez >= 0 ? 3 : -3);
      return {
        x: b.x + clx * cos - clz * sin,
        z: b.z + clx * sin + clz * cos,
      };
    };
    let detour: {
      x: number;
      z: number;
      kind: "door" | "corner";
      buildingIndex: number;
    };
    if (bIn && !cornerOnly) {
      // 標的は建物の中：最も近いドアの前へ（ドアが無ければ最も近い角へ）。
      let door: { x: number; z: number } | null = null;
      let bestD = Infinity;
      for (const d of state.doors) {
        if (d.buildingIndex !== bi) continue;
        const dd = Math.hypot(d.x - ax, d.z - az);
        if (dd < bestD) {
          bestD = dd;
          door = d;
        }
      }
      if (door) {
        // 正面の外向き法線（-sin rotY, cos rotY）へ 1.5m 出た点。
        const nx = -Math.sin(b.rotY);
        const nz = Math.cos(b.rotY);
        detour = {
          x: door.x + nx * 1.5,
          z: door.z + nz * 1.5,
          kind: "door",
          buildingIndex: bi,
        };
      } else {
        const c = corner();
        detour = { x: c.x, z: c.z, kind: "corner", buildingIndex: bi };
      }
    } else {
      const c = corner();
      detour = { x: c.x, z: c.z, kind: "corner", buildingIndex: bi };
    }
    best = { t: t0, detour };
  }
  return best ? best.detour : null;
}

/**
 * 壁の迂回つきの移動目標（2302 #1）。
 * 直進で建物の壁にぶつかる進路で、1秒以上ほとんど進めていない
 * （立ち往生）場合に、ドア前または角への迂回目標を返す。
 * 迂回目標に着いたら、まだ壁が進路にある場合は次の迂回をすぐ決める
 * （壁に張り付いて止まるのを防ぐ）。進路が開けたら迂回をやめる。
 * 移動する分岐からのみ呼ぶこと（立ち止まる分岐では呼ばない）。
 */
function resolveBotTarget(
  state: GameState,
  bot: FighterState,
  tx: number,
  tz: number,
): { x: number; z: number } {
  const mem = memoryOf(bot);
  const now = state.time;
  // グライダー中だけ素通りする。ジャンプ中（空中）でも迂回へ操舵する：
  // 前壁の前で段差ジャンプを繰り返すと、空中で素通りして宝箱方向
  // （壁）へ戻り、着地→ジャンプ→壁方向のループでドアへ進めなくなる
  // ため（2302 #1・H の失敗）。空中でも立ち往生の計測は続ける。
  if (bot.gliding) return { x: tx, z: tz };
  // 進捗の記録：1秒ごとに移動量を見る。0.5m 未満なら立ち往生を加算する。
  if (now - mem.lastPosAt >= 1) {
    const moved = Math.hypot(bot.pos.x - mem.lastX, bot.pos.z - mem.lastZ);
    mem.stuckSecs = moved < 0.5 ? mem.stuckSecs + (now - mem.lastPosAt) : 0;
    mem.lastX = bot.pos.x;
    mem.lastZ = bot.pos.z;
    mem.lastPosAt = now;
  }
  // 迂回中：着いたら次の迂回（まだ壁が進路にあれば）へ、進路が開けたら直進へ。
  if (mem.detour) {
    // 迂回中にさらに立ち往生したら、ドアではなく角への迂回に切り替える
    // （ドアの正面軸上で壁に正対すると滑らず、ドア迂回だけでは抜けられない）。
    if (mem.stuckSecs >= 1) {
      const cornerDet = botWallDetourTarget(
        state,
        bot.pos.x,
        bot.pos.z,
        tx,
        tz,
        bot.pos.y,
        true,
      );
      mem.stuckSecs = 0;
      if (cornerDet) {
        mem.detour = { x: cornerDet.x, z: cornerDet.z, until: now + 8, arriveR: 1.2 };
        return { x: cornerDet.x, z: cornerDet.z };
      }
    }
    const d = Math.hypot(mem.detour.x - bot.pos.x, mem.detour.z - bot.pos.z);
    const det = botWallDetourTarget(
      state,
      bot.pos.x,
      bot.pos.z,
      tx,
      tz,
      bot.pos.y,
    );
    if (d <= mem.detour.arriveR) {
      mem.detour = det
        ? { x: det.x, z: det.z, until: now + 8, arriveR: det.kind === "corner" ? 1.2 : 2.5 }
        : null;
      if (mem.detour) return { x: mem.detour.x, z: mem.detour.z };
    } else if (now > mem.detour.until || !det) {
      mem.detour = null;
    } else {
      return { x: mem.detour.x, z: mem.detour.z };
    }
  }
  // 立ち往生（1秒以上進めていない）＋壁が進路にある → 迂回を決める。
  if (mem.stuckSecs >= 1) {
    const det = botWallDetourTarget(
      state,
      bot.pos.x,
      bot.pos.z,
      tx,
      tz,
      bot.pos.y,
    );
    if (det) {
      mem.detour = { x: det.x, z: det.z, until: now + 8, arriveR: det.kind === "corner" ? 1.2 : 2.5 };
      mem.stuckSecs = 0;
      return { x: det.x, z: det.z };
    }
  }
  return { x: tx, z: tz };
}

function stormTarget(state: GameState): { x: number; z: number } {
  // S-2・2026-11-27 Team B：常に次の円の中心（targetCenter）へ向かう。
  // 旧フォールバック（次の中心と現在中心の距離が現在半径を超えると
  // 現在の中心を返す）は外した。終盤の移動フェーズで次の安全圏へ
  // 事前に寄れるようになる。
  // 注意点（調査ファイルの指摘）：待機中に円外のボットが次の円へ直行すると
  // 現行の安全圏を横切る経路になる。また待機中の待機移動（moveZ 0.3）が
  // 次の中心へ向かうため、円内にいるボットが待機中に現行の円から出て
  // ストームダメージを受けながら次の円へ向かうことがある。待機フェーズの
  // 移動量は小さい（0.3倍速）うえ円外に出れば逃走分岐が全速で次の円へ
  // 向かわせるため被害は限定的と判断し、今回はフォールバック除去のみを
  // 行う。待機中の円内待機を現行の円内に留める制御は次ラウンド検討。
  // S-5・2026-11-27 Team A：上記の「次ラウンド検討」は待機分岐側で対応済み。
  // 待機中の drift は目標（次の円の中心）が現行円の内側にあるときだけ行い、
  // 目標が円外ならその場に留まる（待機分岐のガード参照）。
  return { x: state.storm.targetCenter.x, z: state.storm.targetCenter.z };
}

export function updateBots(state: GameState, dt: number): void {
  for (const bot of state.bots) {
    if (!bot.alive) continue;
    const input = neutralInput();
    input.yaw = bot.yaw;
    const mem = memoryOf(bot);

    // ---- エモートの期限切れ（#14） ----
    if (bot.emoteId && state.time >= mem.emoteUntil) {
      clearBotEmote(bot);
    }
    // キル検出（#14）：前ティックより kills が増えていればキル直後。
    const justKilled = bot.kills > mem.lastKills;
    mem.lastKills = bot.kills;

    // 味方ボット（プレイヤーと teamId を共有し、プレイヤーが生存中）の
    // 専用行動フラグ。プレイヤー死亡時は false になり、通常の敵ボットと
    // 同じ行動（最寄りの敵・ルート・ストーム回避）になる。
    // A-4・2026-11-27 Team A：味方ボットを作らないため、現在は常に false
    // （人間同士のチーム／フィル機能が着いたときのために分岐自体は残す）。
    // 敵ボット（teamId=0）は isTeammate が常に false なので常に false。
    const allyActive = isTeammate(bot, state.player) && state.player.alive;

    // 標的・脅威からの味方除外フラグ（ボット専用スクワッド・2026-11-27
    // Team B）。allyActive はプレイヤーとの同チームに依存するため、
    // ボット専用スクワッドでは常に false になり、スクワッドメイトが
    // 標的・脅威として扱われてしまう（nearestEnemy／nearestLiveEnemy
    // が味方を返し、ボットが味方を撃とうとする・ダウン中に味方から
    // 逃げようとする）。そのため除外判定だけはプレイヤーに依存せず、
    // 生存中のボット同士のスクワッドメイトがいるかどうかで決める。
    // プレイヤーと同チームのボット（Plan A）は従来通り allyActive を
    // 使う（プレイヤー死亡時は従来通り味方も標的になりうる）。
    // ソロ（teamId=0）では isTeammate が常に false なので従来通り
    // 何も除外しない。プレイヤーへの追従・降下目標などの allyActive
    // の使い方は変えない。
    const hasBotSquadmate =
      (bot.teamId ?? 0) !== 0 &&
      !isTeammate(bot, state.player) &&
      state.bots.some((b) => b !== bot && b.alive && isTeammate(bot, b));
    const excludeTeam = allyActive || hasBotSquadmate;

    // ---- 降下中（#16：POI 指向。1302 Team B #5：距離に応じたピッチ） ----
    if (bot.gliding) {
      // 目的地（味方ボットはプレイヤー位置、敵ボットは最寄りPOI／ルート）。
      let target: { x: number; z: number } | null = null;
      if (allyActive && (state.player.gliding || state.player.grounded)) {
        // 味方ボット：プレイヤーが降下中ならプレイヤーの位置へ、着地済みなら
        // その着地点へ向けて滑空する。プレイヤーがバス搭乗中（gliding でも
        // grounded でもない）なら従来通り最寄りのルートへ。
        target = { x: state.player.pos.x, z: state.player.pos.z };
      } else {
        // 最寄りの POI 中心付近のルートへ寄せる（無ければ POI 中心へ。
        // POI が無ければ従来通り最寄りのルート 500m へ）。
        const poiTarget = nearestPoiLootTarget(state, bot);
        const lootTarget = poiTarget ? null : nearestLoot(state, bot, 500);
        target =
          poiTarget ??
          (lootTarget ? { x: lootTarget.pos.x, z: lootTarget.pos.z } : null);
      }
      if (target) {
        const y = yawTo(bot.pos.x, bot.pos.z, target.x, target.z);
        bot.yaw = y;
        input.yaw = y;
      }
      // ピッチ（ダイブ／滑空）：本家はボットもダイブする（vintageisthenewold
      // 「How can you tell the difference between a real player and a bot in
      // Fortnite?」— "Bots also dive and glide straight"）。目的地までの
      // 水平距離に応じて pitch を変える。遠ければ下向きにダイブして早く
      // 降り、近ければ上向きの低速滑空で目的地へ寄せる。目的地が無いときは
      // 緩いダイブ（-0.6）。エンジンの stepGliding は pitch ±1.2 で降下
      // 6〜18m/s・前進 4〜12m/sのため、この範囲はプレイヤーと同じ速度域に
      // 収まる（pitch +0.8 → 降下8m/s・前進5.3m/s、pitch -1.0 → 降下17m/s・
      // 前進11.3m/s）。
      const targetDist = target
        ? Math.hypot(target.x - bot.pos.x, target.z - bot.pos.z)
        : Infinity;
      input.pitch =
        targetDist === Infinity
          ? -0.6
          : Math.min(0.8, Math.max(-1.0, 0.8 - (targetDist / 400) * 1.8));
      bot.input = input;
      continue;
    }

    // ---- ダウン中の這い＋転がり（0302 #7・A-3） ----
    // 本家（Fortnite Wiki「Bots」）：ボットはダウン中、後ろ向きに這ったり、
    // プレイヤーや他のボットから転がって離れたりする。
    // 最寄りの生きた敵が DOWNED_FLEE_DIST 以内にいれば、その敵を向いたまま
    // 後退する（＝後ろ向きに這って敵から離れる）。敵がいなければ従来通り
    // 円中心へ、ダウン味方がいればその味方へ這う。
    // 這い速度はエンジン側の現行値のまま（歩行の40%・2.4m/s）。
    // 転がり（A-3）：生きた敵が DOWNED_ROLL_TRIGGER_DIST 以内にいれば
    // 一定間隔で敵から離れる方向へ素早く転がる。転がり中は bot の
    // downedRollUntil を立て、エンジン側が速度を DOWNED_ROLL_SPEED
    // （6.5m/s）に上げる。転がり中は這いの分岐に入らない。
    if (bot.downed === true) {
      if (bot.emoteId) clearBotEmote(bot);
      const threat = nearestLiveEnemy(state, bot, DOWNED_FLEE_DIST, excludeTeam);
      if ((bot.downedRollUntil ?? 0) <= state.time && threat) {
        const threatD = dist2(bot.pos.x, bot.pos.z, threat.pos.x, threat.pos.z);
        if (
          threatD <= DOWNED_ROLL_TRIGGER_DIST &&
          state.time >= (bot.downedRollNextAt ?? 0)
        ) {
          bot.downedRollUntil = state.time + DOWNED_ROLL_DURATION_SEC;
          bot.downedRollNextAt = state.time + DOWNED_ROLL_COOLDOWN_SEC;
        }
      }
      if ((bot.downedRollUntil ?? 0) > state.time) {
        // 転がり中：敵から離れる方向を向いて前進する（這いの後退とは逆向き）。
        // 敵がいなければ（倒された等）現在の向きのまま前進する。
        if (threat) {
          input.yaw = yawTo(bot.pos.x, bot.pos.z, threat.pos.x, threat.pos.z) + Math.PI;
        }
        input.moveZ = 1;
        bot.input = input;
        continue;
      }
      if (threat) {
        const y = yawTo(bot.pos.x, bot.pos.z, threat.pos.x, threat.pos.z);
        input.yaw = y;
        input.moveZ = -1;
      } else {
        const sDist = dist2(bot.pos.x, bot.pos.z, state.storm.center.x, state.storm.center.z);
        if (sDist > state.storm.radius * 0.95) {
          const t = stormTarget(state);
          const rt = resolveBotTarget(state, bot, t.x, t.z);
          const y = yawTo(bot.pos.x, bot.pos.z, rt.x, rt.z);
          input.yaw = y;
          input.moveZ = 1;
        } else {
          // ダウン味方へ這う（ボット専用スクワッド・2026-11-27 Team B：
          // allyActive ゲートを外した。nearestDownedTeammate が isTeammate
          // で絞るため、ソロでは null になって従来通り何もしない）。
          const downed = nearestDownedTeammate(state, bot, 200);
          if (downed) {
            const y = yawTo(bot.pos.x, bot.pos.z, downed.pos.x, downed.pos.z);
            input.yaw = y;
            input.moveZ = 1;
          }
        }
      }
      bot.input = input;
      continue;
    }

    const skill = bot.skill;
    // プレイヤー死亡時は味方ボットも通常の敵ボットと同じ標的選定
    // （excludeTeam=false：元味方も標的になりうる）。
    // 標的探索の上限は 150m（#8。旧式 70m）。発見そのものは視線付き。
    const enemy = nearestEnemy(state, bot, BOT_ENEMY_SEARCH_DIST, excludeTeam);
    const enemyDist = enemy ? dist2(bot.pos.x, bot.pos.z, enemy.pos.x, enemy.pos.z) : Infinity;
    // 味方ボット：プレイヤーから 70m 以内にいる敵を優先的に狙う
    // （プレイヤーと同じ敵への集中攻撃）。いなければ自分から一番近い敵。
    let combatEnemy = nearestEnemy(state, bot, BOT_ENEMY_SEARCH_DIST, excludeTeam, true);
    let combatDist = combatEnemy
      ? dist2(bot.pos.x, bot.pos.z, combatEnemy.pos.x, combatEnemy.pos.z)
      : Infinity;
    if (allyActive) {
      const focus = nearestEnemyTo(
        state,
        bot,
        state.player.pos.x,
        state.player.pos.z,
        BOT_ENEMY_SEARCH_DIST,
        true,
        true,
      );
      if (focus) {
        combatEnemy = focus;
        combatDist = dist2(bot.pos.x, bot.pos.z, focus.pos.x, focus.pos.z);
      }
    }
    // 発見距離（#8）：skill が高いほど遠くから見つける（skill 0.2→47m、1.0→135m）。
    const spotDist = BOT_SPOT_DIST_BASE + skill * BOT_SPOT_DIST_PER_SKILL;
    const seesEnemy = combatEnemy !== null && combatDist <= spotDist;
    // 反応遅延（#9）：敵を初めて見た時刻を記録し、skill に応じた
    // 0.3〜1.0秒の間は狙うだけで撃たない。標的が変わる・見失うと計測し直す。
    if (combatEnemy) {
      if (mem.spottedId !== combatEnemy.id) {
        mem.spottedId = combatEnemy.id;
        mem.spottedAt = state.time;
      }
    } else {
      mem.spottedId = null;
    }
    const reacted =
      combatEnemy !== null &&
      state.time - mem.spottedAt >= botReactionDelay(skill);
    const stormDist = dist2(bot.pos.x, bot.pos.z, state.storm.center.x, state.storm.center.z);
    const outsideStorm = stormDist > state.storm.radius * 0.95;

    // エモート中はストーム外なら即中断する（円内へ逃げるのを優先）。
    if (bot.emoteId && outsideStorm) {
      clearBotEmote(bot);
    }
    // エモート中はその場で立ち止まる（移動・発射しない）。
    // ただしトラバーサルエモート（A-10・2026-11-27 1502）は移動しながら踊る：
    // 前進のみ・ジョグ速度（2m/s）相当で進み続ける。向きは現在の yaw のまま
    // （目標への操舵はしない。踊りながら進むだけ）。
    // 速度の出し方：エンジンの stepMovement は input の大きさを速度に反映
    // する（len <= 1 は正規化しない）ため、moveZ = 2 / 5.48 ≒ 0.365 で
    // 約 2m/s（= JOG_SPEED）になる。発射はしない。
    if (bot.emoteId && state.time < mem.emoteUntil) {
      if (BOT_TRAVERSAL_EMOTE_IDS.has(bot.emoteId)) {
        input.yaw = bot.yaw;
        input.moveZ = BOT_TRAVERSAL_EMOTE_JOG_SPEED / BOT_WALK_SPEED;
        bot.input = input;
        continue;
      }
      bot.input = input;
      continue;
    }

    // ---- ストーム外：戦闘・回復より円内への移動を最優先（#6・#10） ----
    // 敵ボットも含め全員が次の円の中心（targetCenter）へ向かう。
    // 移動と照準は同じ yaw を使うため、逃走中に撃つと円へ向かわなくなる。
    // そのため円外では撃たずに逃げる（移動の優先を徹底する）。
    if (outsideStorm) {
      // ボックス建築中なら中断する（円内への逃走を優先。0302 #6）。
      mem.boxQueue = null;
      const t = stormTarget(state);
      const rt = resolveBotTarget(state, bot, t.x, t.z);
      const y = yawTo(bot.pos.x, bot.pos.z, rt.x, rt.z);
      input.yaw = y;
      input.moveZ = 1;
      input.sprint = true;
      if (shouldJump(state, bot, y)) input.jump = true;
      bot.input = input;
      continue;
    }

    // ---- 宝箱チャンネル中の Eキー長押し（B-4・2026-11-28 23巡） ----
    // stepBotChests（fortniteEngine.ts）が宝箱・弾薬箱・補給物資の開封を
    // startInteract の 1.0秒チャンネルで開始する。チャンネル中は Eキー
    // （interactHeld）を押し続けないと updateInteract が即キャンセル
    // するため、ここで長押ししてその場に立ち止まる（移動入力はエンジンの
    // stepMovement がインタラクト中に無効化するため、moveZ=0 は保険）。
    // ストーム外への逃走はこのより前で処理されるため、円外では逃げるのを
    // 優先し、チャンネルは updateInteract の範囲外判定で切れる。
    if (
      bot.interact &&
      (bot.interact.kind === "chest" || bot.interact.kind === "container")
    ) {
      input.interactHeld = true;
      input.moveZ = 0;
      input.moveX = 0;
      input.firing = false;
      bot.input = input;
      continue;
    }

    // ---- 蘇生（DBNO・2026-11-26 A班）：ダウンした味方がいれば蘇生を最優先 ----
    // ストーム外への逃走より後（円外では逃げるのを優先）、戦闘・回復より前。
    // ダウン味方の近くへ移動し、2.5m 以内で Eキー（interactHeld）を長押しする。
    // プレイヤーがダウン中（alive=true のまま）の場合も対象になる。
    // ボット専用スクワッド（2026-11-27 Team B）：旧条件は allyActive
    // （プレイヤーとの同チーム）でゲートされており、ボット専用スクワッド
    // では常に false になってボットがスクワッドメイトを蘇生しに行かな
    // かった。nearestDownedTeammate が isTeammate で絞るため、ゲートを
    // 外してもソロボットは対象が null になって従来通り蘇生しない。
    // ダウンした敵ボット・ダウンしたプレイヤー（味方ではない）も対象外。
    const downedMate = nearestDownedTeammate(state, bot, 200);
    if (downedMate) {
      const d = dist2(bot.pos.x, bot.pos.z, downedMate.pos.x, downedMate.pos.z);
      const rt = resolveBotTarget(state, bot, downedMate.pos.x, downedMate.pos.z);
      const y = yawTo(bot.pos.x, bot.pos.z, rt.x, rt.z);
      input.yaw = y;
      if (d <= 2.5) {
        input.interactHeld = true;
        input.moveZ = 0;
        input.moveX = 0;
      } else {
        input.moveZ = 1;
        input.sprint = true;
        if (shouldJump(state, bot, y)) input.jump = true;
      }
      bot.input = input;
      continue;
    }

    // ---- キル時エモート（#14）：敵が見えず安全なら 35% でエモート ----
    if (justKilled && !seesEnemy && Math.random() < 0.35) {
      startBotEmote(
        state,
        bot,
        BOT_KILL_EMOTES[Math.floor(Math.random() * BOT_KILL_EMOTES.length)],
      );
      bot.input = input;
      continue;
    }

    // ---- 回復：体力が低く、敵が近くにいなければ回復する ----
    // 2302 #2：シールドの事前飲み。旧条件は HP40 未満のときだけで、
    // HP100・シールド0のボットはシールドポーションを持っていても飲ま
    // なかった。敵が遠い（30m超）安全なときは、HP回復だけでなく
    // シールドが減っているときも飲む（usableHealKind が HP→シールドの
    // 順で使える種類があることを確認する）。HPが減っていて安全なときの
    // HP回復も同じ条件で発火する（旧条件の HP40 未満は包含される）。
    // 2302 #4：箱の中での回復。HP40〜80のボットは箱を建てても回復
    // ブロックが発火しなかった。箱の中（isInBox）にいるときは敵が
    // 近くても回復する（本家「箱を建てて中で回復する」）。箱の中かどう
    // かの判定は敵が近いときにだけ走査する（敵が遠ければ不要）。
    // なお本家ボットの正確な発動条件（満タンHP時に飲むか）の出典は
    // 見つかっていないため未確認（報告書参照）。
    if (
      bot.healingLeft <= 0 &&
      usableHealKind(bot) &&
      (enemyDist > 30 || isInBox(state, bot))
    ) {
      input.useHeal = true;
      bot.input = input;
      continue;
    }

    // ---- 武器なしの近接戦闘：敵が 4m 以内にいればつるはしで殴る ----
    // （エンジンのつるはし近接攻撃は武器なしのとき input.firing で発動する。
    //  武器なしのボットが敵の目の前で無抵抗だと不自然なため、至近距離だけ反撃する。
    //  遠くの武装した敵へ突っ込むことはしない。
    //  注意：grounded 必須。バス搭乗中・グライダー中は全員が同じ座標にいるため、
    //  ここに grounded 条件がないとバスの上で99人が互いを殴って即死する。）
    if (enemy && enemyDist < 4 && !hasWeapon(bot) && bot.grounded && enemy.grounded) {
      input.yaw = yawTo(bot.pos.x, bot.pos.z, enemy.pos.x, enemy.pos.z);
      input.firing = true;
      input.moveZ = 1;
      bot.input = input;
      continue;
    }

    // ---- 2x1ボックス建築（0302 #6） ----
    // 本家（Fortnite Wiki「Bots」・Chapter 7 Season 1 以降）の基本の防御形。
    // 撃たれた直後（2秒以内）にボックス建築を開始し、床→4方向の壁→屋根を
    // 複数ティックに分けて置く（ターボ建築は 0.05秒間隔のため、置かれるまで
    // 同じ手順を保持する）。
    // 戦闘ブロックの前に置く理由：自分の壁が視線を遮ると戦闘ブロックを抜けて
    // しまい、開始・継続の判定が止まるため（デバッグで確認。壁1枚で視線が
    // 遮られ、ボックスが始まらないままになる）。開始後はここで最後まで続け、
    // その間は撃たず・動かない（置くセルがずれないようにする）。
    // ストーム外への逃走・蘇生・回復はこのより前で処理されるため、そちらが優先。
    // skill が低いボットは従来通り戦闘中の1枚ずつの建築のみ。
    // 開始条件：skill 0.7 以上・素材 60 以上・ゼロビルドでないこと＋
    // （撃たれた直後で敵が 60m 以内）または（HP80 未満で敵が 25m 以内）。
    if (skill >= BOT_BOX_MIN_SKILL && state.mode !== "zeroBuild") {
      if (!mem.boxQueue) {
        const recentlyShot =
          state.time - bot.lastDamagedAt <= BOT_BOX_TRIGGER_DAMAGE_WINDOW_SEC;
        if (
          ((recentlyShot && enemyDist <= 60) ||
            (bot.hp < BOT_BOX_TRIGGER_HP && enemyDist < 25)) &&
          totalMaterials(bot) >= BOT_BOX_MIN_MATERIALS &&
          Math.random() < dt * 2.0
        ) {
          mem.boxQueue = boxSteps();
          mem.boxStepTicks = 0;
        }
      }
      if (mem.boxQueue) {
        // 現在の手順が置かれたか確認し、置かれていれば次へ進む。
        // 置かれずにタイムアウトした手順は飛ばす（既に同種ピースがある等）。
        const head = mem.boxQueue[0];
        if (head && boxStepDone(state, bot, head)) {
          mem.boxQueue.shift();
          mem.boxStepTicks = 0;
        } else if (head) {
          mem.boxStepTicks++;
          if (mem.boxStepTicks > BOT_BOX_STEP_TIMEOUT_TICKS) {
            mem.boxQueue.shift();
            mem.boxStepTicks = 0;
          }
        }
        const cur = mem.boxQueue[0];
        if (!cur) {
          mem.boxQueue = null;
        } else {
          const mat = chooseBuildMaterial(bot);
          if (!mat) {
            mem.boxQueue = null;
          } else {
            if (!bot.buildMode) input.toggleBuild = true;
            input.buildMaterial = mat;
            input.buildPiece = cur.piece;
            input.placeBuild = true;
            // 壁のときだけ壁の向きを向く。床・屋根のときは今の向きのまま。
            if (cur.piece === "wall") input.yaw = cur.yaw;
            // 建築中は撃たない・動かない。
            input.firing = false;
            input.moveX = 0;
            input.moveZ = 0;
            input.sprint = false;
            bot.input = input;
            continue;
          }
        }
      }
    }

    // ---- 戦闘（味方ボットはプレイヤー近くの敵への集中攻撃対象を使う） ----
    if (seesEnemy && combatEnemy && hasWeapon(bot)) {
      // 壁の迂回（2302 #1）：敵が建物の中・壁の向こうで進めないときは、
      // 撃つのをやめてドア／角への迂回を優先する。
      const combatMove = resolveBotTarget(
        state,
        bot,
        combatEnemy.pos.x,
        combatEnemy.pos.z,
      );
      if (
        combatMove.x !== combatEnemy.pos.x ||
        combatMove.z !== combatEnemy.pos.z
      ) {
        input.yaw = yawTo(bot.pos.x, bot.pos.z, combatMove.x, combatMove.z);
        input.moveZ = 1;
        input.moveX = 0;
        input.sprint = true;
        input.firing = false;
        if (shouldJump(state, bot, input.yaw)) input.jump = true;
        bot.input = input;
        continue;
      }
      // 武器切替（#1）：距離に応じたスロットへ持ち替える。
      const best = bestSlotForRange(bot, combatDist);
      if (best >= 0 && best !== bot.currentSlot) input.slot = best + 1;
      const aimYaw =
        yawTo(bot.pos.x, bot.pos.z, combatEnemy.pos.x, combatEnemy.pos.z) +
        (Math.random() * 2 - 1) * (1 - skill) * 0.18;
      input.yaw = aimYaw;
      // 照準（#3）：敵との高低差からピッチを計算する（旧式は pitch = 0 固定）。
      // 狙うのは敵の胸（pos.y+1.0）、撃ち出しは自分の目（pos.y+1.5）。
      const dy = combatEnemy.pos.y + 1.0 - (bot.pos.y + 1.5);
      input.pitch = Math.max(
        -1.0,
        Math.min(
          1.0,
          Math.atan2(dy, Math.max(combatDist, 0.1)) +
            (Math.random() * 2 - 1) * (1 - skill) * 0.05,
        ),
      );
      // 反応遅延（#9）：見つけた直後は撃たない。skill が低いほど発射が間欠になる。
      // セミオート武器（0702 #1）：エンジンが立ち上がりエッジでのみ発射するため、
      // 非オート武器は発射間隔が空いてから1ティックだけトリガーを立てる
      // （引き直し）。立て続けると skill 1.0 のボットが1発で止まる。
      // オート武器は従来通り押しっぱなしでよい。
      if (reacted && Math.random() < 0.35 + skill * 0.65) {
        let trigger = true;
        const cur = bot.slots[bot.currentSlot];
        if (cur) {
          const def = getWeapon(cur.defId);
          if (!def.auto) {
            trigger = state.time - mem.lastTriggerAt >= 1 / def.fireRate;
            if (trigger) mem.lastTriggerAt = state.time;
          }
        }
        if (trigger) input.firing = true;
      }
      // 距離を保つ：近すぎれば後退、遠ければ接近。左右にジグザグする。
      if (combatDist < 12) input.moveZ = -0.6;
      else if (combatDist > 40) input.moveZ = 1;
      else input.moveZ = 0.3;
      input.moveX = Math.sin(state.time * 2 + bot.skill * 10) > 0 ? 0.7 : -0.7;
      input.sprint = combatDist > 30;
      // スライド（B-6・28巡）：戦闘中の接近時にダッシュ＋しゃがみトグルを
      // 同ティックで出し、スライドに入る。エンジンのスライド条件は
      // 「ダッシュ中のしゃがみトグル」（fortniteEngine.ts のしゃがみ処理）
      // のため、sprint を立てた同ティックで crouchToggle を立てる必要がある。
      // 旧式はしゃがみを接近・中距離のときだけ使い、そのとき sprint は
      // false だったため構造的にスライドできなかった。
      // スライドの開始にはエンジンの isSprinting が要り、射撃中はダッシュ
      // できないため、スライドを決めたティックだけ射撃を1ティック止める
      // （本家もスライド開始には射撃をやめる必要がある。スライド中は
      // エンジンの既存ルールで射撃できるため、翌ティックから撃ち続ける）。
      // 回復中・スタミナ切れ・空中・建築中は試みない。
      let slidThisTick = false;
      if (
        !bot.sliding &&
        !bot.crouching &&
        bot.grounded &&
        combatDist > BOT_SLIDE_MIN_DIST &&
        combatDist <= BOT_SLIDE_MAX_DIST &&
        (bot.stamina ?? 100) > 0 &&
        state.time >= mem.nextSlideAt &&
        Math.random() < dt * BOT_SLIDE_RATE_PER_SEC
      ) {
        input.sprint = true;
        input.crouchToggle = true;
        input.firing = false;
        mem.nextSlideAt =
          state.time +
          BOT_SLIDE_COOLDOWN_SEC +
          Math.random() * BOT_SLIDE_COOLDOWN_SEC;
        slidThisTick = true;
      }
      // しゃがみ（#4）：戦闘中にたまにしゃがむ。ダッシュ中（30m超）は
      // しゃがみトグルがスライドになるため、接近・中距離のときだけ。
      // しゃがみ中は 1.5〜3.5秒で立ち上がり、2〜6秒後にまたしゃがむ。
      // スライドしたティックは通常のしゃがみ分岐を出さない（トグルの二重発行を防ぐ）。
      if (!slidThisTick) {
        if (bot.crouching && state.time >= mem.crouchUntil) {
          input.crouchToggle = true;
          mem.nextCrouchAt = state.time + 2 + Math.random() * 4;
        } else if (
          !bot.crouching &&
          combatDist <= 30 &&
          combatDist > 12 &&
          state.time >= mem.nextCrouchAt &&
          Math.random() < dt * 0.25
        ) {
          input.crouchToggle = true;
          mem.crouchUntil = state.time + 1.5 + Math.random() * 2;
        }
      }
      // 建築（#5・#12）：skill 0.7 以上は戦闘中にたまに1枚ずつ建てる。
      // 2x1ボックス建築（0302 #6）は戦闘ブロックの前で処理する。
      // 敵が 3m 以上上にいれば階段で高所を取る。近距離は壁で防御、
      // 中距離は 40% で階段（高所取り）、25% で床（頭上の cover）、残り壁。
      if (skill >= 0.7 && combatDist < 25 && Math.random() < dt * 0.4) {
        const mat = chooseBuildMaterial(bot);
        if (mat) {
          if (!bot.buildMode) input.toggleBuild = true;
          input.buildMaterial = mat;
          if (combatEnemy.pos.y > bot.pos.y + 3) input.buildPiece = "stair";
          else if (combatDist < 15) input.buildPiece = "wall";
          else {
            const r = Math.random();
            input.buildPiece = r < 0.4 ? "stair" : r < 0.65 ? "floor" : "wall";
          }
          input.placeBuild = true;
        }
      }
      bot.input = input;
      continue;
    }

    // ---- 追従：敵が見えず、プレイヤーから 25m より遠ければプレイヤーへ向かう ----
    if (allyActive && !seesEnemy) {
      const dPlayer = dist2(bot.pos.x, bot.pos.z, state.player.pos.x, state.player.pos.z);
      if (dPlayer > 25) {
        const rt = resolveBotTarget(state, bot, state.player.pos.x, state.player.pos.z);
        const y = yawTo(bot.pos.x, bot.pos.z, rt.x, rt.z);
        input.yaw = y;
        input.moveZ = 1;
        input.sprint = true;
        if (shouldJump(state, bot, y)) input.jump = true;
        bot.input = input;
        continue;
      }
    }

    // 味方ボットはプレイヤーから 60m 以上離れるルート／プロップを狙わない。
    const allyAnchor = allyActive
      ? { x: state.player.pos.x, z: state.player.pos.z, max: 60 }
      : undefined;

    // ---- 武器がない：最寄りのルートへ向かう ----
    if (!hasWeapon(bot)) {
      const loot = nearestLoot(state, bot, 120, allyAnchor);
      if (loot) {
        const rt = resolveBotTarget(state, bot, loot.pos.x, loot.pos.z);
        const y = yawTo(bot.pos.x, bot.pos.z, rt.x, rt.z);
        input.yaw = y;
        input.moveZ = 1;
        input.sprint = true;
        if (shouldJump(state, bot, y)) input.jump = true;
        bot.input = input;
        continue;
      }
    }

    // ---- 素材がない：近くの収穫できるプロップへ向かい、つるはしを振る ----
    const totalMat = bot.materials.wood + bot.materials.brick + bot.materials.metal;
    if (totalMat < BOT_HARVEST_MATERIAL_CAP) {
      let best: { x: number; z: number } | null = null;
      let bestD = 60;
      for (const p of state.world.props) {
        if (!p.harvestMaterial) continue;
        if (allyAnchor && dist2(allyAnchor.x, allyAnchor.z, p.x, p.z) > allyAnchor.max) continue;
        const d = dist2(bot.pos.x, bot.pos.z, p.x, p.z);
        if (d < bestD) {
          bestD = d;
          best = p;
        }
      }
      if (best) {
        const rt = resolveBotTarget(state, bot, best.x, best.z);
        const y = yawTo(bot.pos.x, bot.pos.z, rt.x, rt.z);
        input.yaw = y;
        if (bestD > 3) {
          input.moveZ = 1;
          if (shouldJump(state, bot, y)) input.jump = true;
        } else {
          input.harvest = true;
        }
        bot.input = input;
        continue;
      }
    }

    // ---- 宝箱へ向かう（#2）：未開封の宝箱を目的地候補に加える ----
    // 武器あり・ストーム内・敵なしのときに 150m 以内の宝箱へ向かう。
    // そばを通りかかれば1.0秒チャンネルで開封する仕組み（stepBotChests）は従来通り。
    const chest = nearestUnopenedChestFor(state, bot, 150, allyAnchor);
    if (chest) {
      const rt = resolveBotTarget(state, bot, chest.x, chest.z);
      const y = yawTo(bot.pos.x, bot.pos.z, rt.x, rt.z);
      input.yaw = y;
      input.moveZ = 1;
      input.sprint = true;
      if (shouldJump(state, bot, y)) input.jump = true;
      bot.input = input;
      continue;
    }

    // ---- 待機：武器あり・ストーム内・敵なし → 最寄りのルートへゆっくり移動 ----
    // 現在スロットが空なら最初の武器スロットへ持ち替える（#1 の整備）。
    if (hasWeapon(bot) && !bot.slots[bot.currentSlot]) {
      const first = bot.slots.findIndex((s) => s !== null);
      if (first >= 0) input.slot = first + 1;
    }
    const loot = nearestLoot(state, bot, 80, allyAnchor);
    if (loot) {
      const rt = resolveBotTarget(state, bot, loot.pos.x, loot.pos.z);
      const y = yawTo(bot.pos.x, bot.pos.z, rt.x, rt.z);
      input.yaw = y;
      input.moveZ = 1;
      if (shouldJump(state, bot, y)) input.jump = true;
      // 建築モードに入っていたら抜ける。
      if (bot.buildMode) input.toggleBuild = true;
    } else {
      // 何もなければ次の円の中心寄りに少し移動して待つ（#6）。
      // S-5・2026-11-27 Team A：次の円の中心が現行円の内側にあるときだけ
      // drift する。移動フェーズ（7〜11）では次の中心が現行円の外に出うる
      // ため、ガードなしだと円内のボットが待機中に円外へ歩き出して
      // ストームダメージ（5〜10%/秒）を無為に受ける。目標が現行円の外なら
      // その場に留まる（本家は待機中に次の円へ動くかはプレイヤー自身の判断で、
      // 縮小開始前にストームへ入る必要はない）。
      // 目標が円内なら、円内の点から円内の点への直線は円内に収まるため安全。
      // フェーズ1〜6は次の中心が現行中心と同一（内包）のため従来通り drift する。
      // 円外への逃走分岐・ダウン中の這いは別分岐（stormTarget を直接使う）のため
      // このガードの影響を受けない。
      const t = stormTarget(state);
      const targetInCircle =
        dist2(state.storm.center.x, state.storm.center.z, t.x, t.z) <=
        state.storm.radius;
      if (targetInCircle) {
        const rt = resolveBotTarget(state, bot, t.x, t.z);
        const y = yawTo(bot.pos.x, bot.pos.z, rt.x, rt.z);
        input.yaw = y;
        input.moveZ = 0.3;
        if (shouldJump(state, bot, y)) input.jump = true;
      } else {
        // 円外の目標へは drift しない（その場待機）。
        input.moveZ = 0;
      }
      // 待機時エモート（#14）：何もないとき低確率（約2%/秒）でエモートする。
      if (!bot.emoteId && Math.random() < dt * 0.02) {
        startBotEmote(
          state,
          bot,
          BOT_IDLE_EMOTES[Math.floor(Math.random() * BOT_IDLE_EMOTES.length)],
        );
        input.moveZ = 0;
      }
    }
    bot.input = input;
  }
}
