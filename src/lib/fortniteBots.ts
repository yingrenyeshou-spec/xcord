// フォートナイト：ボットAI（99体）。
// 契約（fortniteTypes.ts）通り、BOT_NAMES / createBots / updateBots を export する。
// 他モジュール（combat / build / terrain）は import せず、GameState の構造だけに依存する。
// updateBots は updateGame の末尾で呼ばれ、次フレーム用の input を書き込む。
// グライダー降下中はエンジンの stepGliding が f.yaw を直接読むため、
// 降下中の旋回は input.yaw と f.yaw の両方に書く。

import type { FighterState, GameState, Input, LootItem } from "./fortniteTypes";

export const BOT_NAMES: string[] = [
  "たける", "ゆうた", "しょうた", "かいと", "りょう", "はると", "そら", "だいき",
  "けんた", "ゆうき", "たくみ", "しんや", "かずき", "ひろと", "まさと", "りく",
  "あおい", "ゆい", "さくら", "はな", "みお", "あかり", "ゆな", "れな",
  "ShadowX", "NoScope", "xX_Slayer_Xx", "DarkKnight", "ProGamer99", "LootGoblin",
  "BuildMaster", "SnipeGod", "TurboKid", "PixelWarrior", "NovaStrike", "GhostRider",
  "IronFist", "QuickShot", "StormChaser", "LuckySeven", "NightOwl", "BlazeFire",
  "FrostBite", "ThunderBolt", "SilentStorm", "MegaMan", "CyberNinja", "DragonSlayer",
  "WolfPack", "EagleEye", "RocketMan", "StarDust", "MoonLight", "SunBurst",
  "クラフト職人", "建築王", "芋男", "初狩り職人", "ストーム博士", "宝箱ハンター",
  "グレネード王子", "スナイパーの弟子", "走り屋", "隠密部隊", "チキンディナー", "ビクロイ請負人",
  "ぴよぴよ", "もちもち", "ぐでたま", "ねこまる", "いぬまる", "ぺんぎん",
  "Zer0", "Vortex", "Reaper", "Phoenix", "Titan", "Hunter", "Ranger", "Viper",
  "Falcon", "Cobra", "Panther", "Tiger", "Lion", "Bear", "Shark", "Eagle",
  "Ace", "King", "Queen", "Jack", "Joker", "Rogue", "Mage", "Archer",
  "Knight", "Samurai", "Ronin", "Shogun", "Ninja", "Pirate", "Viking", "Wizard",
  "たぬき", "きつね", "うさぎ", "くま", "しか", "とら", "へび", "かえる",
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

function hasAnyHeal(bot: FighterState): boolean {
  return Object.values(bot.heals).some((n) => (n ?? 0) > 0);
}

function nearestEnemy(state: GameState, bot: FighterState, maxDist: number): FighterState | null {
  let best: FighterState | null = null;
  let bestD = maxDist;
  const all: FighterState[] = [state.player, ...state.bots];
  for (const f of all) {
    if (f === bot || !f.alive || f.gliding) continue;
    const d = dist2(bot.pos.x, bot.pos.z, f.pos.x, f.pos.z);
    if (d < bestD) {
      bestD = d;
      best = f;
    }
  }
  return best;
}

function nearestLoot(state: GameState, bot: FighterState, maxDist: number): LootItem | null {
  let best: LootItem | null = null;
  let bestD = maxDist;
  for (const l of state.loot) {
    const d = dist2(bot.pos.x, bot.pos.z, l.pos.x, l.pos.z);
    if (d < bestD) {
      bestD = d;
      best = l;
    }
  }
  return best;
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
    bots.push({
      id: `bot-${i}`,
      name: names[i % names.length],
      isBot: true,
      skill,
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

export function updateBots(state: GameState, dt: number): void {
  for (const bot of state.bots) {
    if (!bot.alive) continue;
    const input = neutralInput();
    input.yaw = bot.yaw;

    // ---- 降下中：最寄りのルートへ向けて滑空する ----
    if (bot.gliding) {
      const target = nearestLoot(state, bot, 500);
      if (target) {
        const y = yawTo(bot.pos.x, bot.pos.z, target.pos.x, target.pos.z);
        bot.yaw = y;
        input.yaw = y;
      }
      bot.input = input;
      continue;
    }

    const skill = bot.skill;
    const enemy = nearestEnemy(state, bot, 70);
    const enemyDist = enemy ? dist2(bot.pos.x, bot.pos.z, enemy.pos.x, enemy.pos.z) : Infinity;
    // 発見距離：skill が高いほど遠くから見つける（skill 0.2→24m、1.0→60m）。
    const spotDist = 15 + skill * 45;
    const seesEnemy = enemy !== null && enemyDist <= spotDist;
    const stormDist = dist2(bot.pos.x, bot.pos.z, state.storm.center.x, state.storm.center.z);
    const outsideStorm = stormDist > state.storm.radius * 0.95;

    // ---- 回復：体力が低く、敵が近くにいなければ回復する ----
    if (bot.hp < 40 && hasAnyHeal(bot) && bot.healingLeft <= 0 && enemyDist > 30) {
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

    // ---- 戦闘 ----
    if (seesEnemy && enemy && hasWeapon(bot)) {
      const aimYaw =
        yawTo(bot.pos.x, bot.pos.z, enemy.pos.x, enemy.pos.z) +
        (Math.random() * 2 - 1) * (1 - skill) * 0.18;
      input.yaw = aimYaw;
      input.pitch = 0;
      // skill が低いほど発射が間欠になる（反応の遅さを再現）。
      if (Math.random() < 0.35 + skill * 0.65) input.firing = true;
      // 距離を保つ：近すぎれば後退、遠ければ接近。左右にジグザグする。
      if (enemyDist < 12) input.moveZ = -0.6;
      else if (enemyDist > 40) input.moveZ = 1;
      else input.moveZ = 0.3;
      input.moveX = Math.sin(state.time * 2 + bot.skill * 10) > 0 ? 0.7 : -0.7;
      input.sprint = enemyDist > 30;
      // skill 0.7 以上は戦闘中にたまに壁を建てる。
      if (skill >= 0.7 && enemyDist < 25 && Math.random() < dt * 0.4) {
        if (!bot.buildMode) input.toggleBuild = true;
        input.buildPiece = "wall";
        input.placeBuild = true;
      }
      bot.input = input;
      continue;
    }

    // ---- ストーム外：中心へ向かう（戦闘中以外は最優先） ----
    if (outsideStorm) {
      const y = yawTo(bot.pos.x, bot.pos.z, state.storm.center.x, state.storm.center.z);
      input.yaw = y;
      input.moveZ = 1;
      input.sprint = true;
      bot.input = input;
      continue;
    }

    // ---- 武器がない：最寄りのルートへ向かう ----
    if (!hasWeapon(bot)) {
      const loot = nearestLoot(state, bot, 120);
      if (loot) {
        input.yaw = yawTo(bot.pos.x, bot.pos.z, loot.pos.x, loot.pos.z);
        input.moveZ = 1;
        input.sprint = true;
        bot.input = input;
        continue;
      }
    }

    // ---- 素材がない：近くの収穫できるプロップへ向かい、つるはしを振る ----
    const totalMat = bot.materials.wood + bot.materials.brick + bot.materials.metal;
    if (totalMat < 30) {
      let best: { x: number; z: number } | null = null;
      let bestD = 60;
      for (const p of state.world.props) {
        if (!p.harvestMaterial) continue;
        const d = dist2(bot.pos.x, bot.pos.z, p.x, p.z);
        if (d < bestD) {
          bestD = d;
          best = p;
        }
      }
      if (best) {
        input.yaw = yawTo(bot.pos.x, bot.pos.z, best.x, best.z);
        if (bestD > 3) {
          input.moveZ = 1;
        } else {
          input.harvest = true;
        }
        bot.input = input;
        continue;
      }
    }

    // ---- 待機：武器あり・ストーム内・敵なし → 最寄りのルートへゆっくり移動 ----
    const loot = nearestLoot(state, bot, 80);
    if (loot) {
      input.yaw = yawTo(bot.pos.x, bot.pos.z, loot.pos.x, loot.pos.z);
      input.moveZ = 1;
      // 建築モードに入っていたら抜ける。
      if (bot.buildMode) input.toggleBuild = true;
    } else {
      // 何もなければストーム中心寄りに少し移動して待つ。
      input.yaw = yawTo(bot.pos.x, bot.pos.z, state.storm.center.x, state.storm.center.z);
      input.moveZ = 0.3;
    }
    bot.input = input;
  }
}
