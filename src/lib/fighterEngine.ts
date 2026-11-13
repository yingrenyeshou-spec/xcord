// スマブラ風 対戦アクションの「基盤」となるゲームエンジン。
// 描画から独立した純粋なロジック (固定タイムステップ) なので、
// - ローカル対戦 (この中で 2P / CPU)
// - 将来のオンライン対戦 (同じ step() をサーバー / クライアントで回す)
// のどちらでもそのまま使える。DOM / Canvas に一切依存しない。
//
// 設計方針:
// - 物理は 120Hz 固定ステップ。実時間は stepFrames() が吸収する。
// - 攻撃は「発生 (startup) → 判定 (active) → 硬直 (recovery)」の 3 段。
// - ダメージ % が高いほど吹っ飛びが大きくなる (本家と同じ考え方)。
// - ストック制。場外に出たら 1 ストック失って復帰する。
// - オリジナルのキャラクター・技名のみを使う (任天堂の素材/名称は使わない)。

export type Vec2 = { x: number; y: number };

export type StagePlatform = {
  /** 左上の座標とサイズ */ x: number; y: number; w: number; h: number;
  /** true = 上から乗れる足場 (すり抜け)。false = 壁としても機能する */ oneWay: boolean;
};

export type StageDef = {
  id: string;
  name: string;
  /** ワールド座標の広さ (カメラの基準) */
  width: number;
  height: number;
  platforms: StagePlatform[];
  spawns: [Vec2, Vec2];
  blast: { left: number; right: number; top: number; bottom: number };
  /** 背景の雰囲気 (描画側で使う) */
  theme: "dusk" | "sky" | "ember";
};

export const STAGES: StageDef[] = [
  {
    id: "harbor",
    name: "夕暮れの波止場",
    width: 1280,
    height: 720,
    platforms: [
      { x: 150, y: 560, w: 980, h: 160, oneWay: false },
      { x: 300, y: 420, w: 220, h: 18, oneWay: true },
      { x: 760, y: 420, w: 220, h: 18, oneWay: true },
      { x: 545, y: 300, w: 190, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 380, y: 480 },
      { x: 900, y: 480 },
    ],
    blast: { left: -260, right: 1540, top: -320, bottom: 980 },
    theme: "dusk",
  },
  {
    id: "skyline",
    name: "空中庭園",
    width: 1280,
    height: 720,
    platforms: [
      { x: 240, y: 570, w: 800, h: 150, oneWay: false },
      { x: 150, y: 400, w: 180, h: 18, oneWay: true },
      { x: 950, y: 400, w: 180, h: 18, oneWay: true },
      { x: 545, y: 330, w: 190, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 430, y: 490 },
      { x: 850, y: 490 },
    ],
    blast: { left: -240, right: 1520, top: -340, bottom: 1000 },
    theme: "sky",
  },
  {
    id: "forge",
    name: "溶鉱炉",
    width: 1280,
    height: 720,
    platforms: [
      { x: 120, y: 550, w: 1040, h: 170, oneWay: false },
      { x: 250, y: 390, w: 190, h: 18, oneWay: true },
      { x: 840, y: 390, w: 190, h: 18, oneWay: true },
      { x: 520, y: 260, w: 240, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 360, y: 470 },
      { x: 920, y: 470 },
    ],
    blast: { left: -250, right: 1530, top: -300, bottom: 1010 },
    theme: "ember",
  },
];

export function getStage(id: string): StageDef {
  return STAGES.find((s) => s.id === id) ?? STAGES[0];
}

export type FighterInput = {
  left: boolean;
  right: boolean;
  /** 押した瞬間だけ true (押しっぱなしは不可)。jumpBuffered で数フレーム保持する。 */
  jump: boolean;
  /** 押した瞬間だけ true */
  attack: boolean;
  /** 押した瞬間だけ true (下入力 = 踏みつけ / 急降下) */
  down: boolean;
  /** 押している間シールド */
  shield: boolean;
};

export const EMPTY_INPUT: FighterInput = {
  left: false, right: false, jump: false, attack: false, down: false, shield: false,
};

export type AttackKind = "jab" | "dash" | "air" | "special";

export type AttackDef = {
  kind: AttackKind;
  /** 発生・判定・硬直 (秒) */
  startup: number; active: number; recovery: number;
  damage: number; baseKb: number; growthKb: number; lift: number;
  /** 判定の広さ (攻撃者の中心からの前方オフセット, 半径) */
  reach: number; radius: number;
  cooldown: number;
  /** 溜め中の移動速度の倍率 */
  moveScale: number;
};

export const ATTACKS: Record<AttackKind, AttackDef> = {
  jab: { kind: "jab", startup: 0.045, active: 0.075, recovery: 0.16, damage: 7, baseKb: 190, growthKb: 2.4, lift: 130, reach: 34, radius: 30, cooldown: 0.1, moveScale: 0 },
  dash: { kind: "dash", startup: 0.07, active: 0.1, recovery: 0.22, damage: 11, baseKb: 260, growthKb: 3.1, lift: 160, reach: 46, radius: 34, cooldown: 0.2, moveScale: 0.55 },
  air: { kind: "air", startup: 0.05, active: 0.11, recovery: 0.19, damage: 9, baseKb: 210, growthKb: 2.8, lift: 90, reach: 26, radius: 36, cooldown: 0.12, moveScale: 0.9 },
  special: { kind: "special", startup: 0.16, active: 0.09, recovery: 0.3, damage: 17, baseKb: 340, growthKb: 3.8, lift: 210, reach: 52, radius: 52, cooldown: 1.1, moveScale: 0.35 },
};

export type FighterState = {
  id: number;
  name: string;
  x: number; y: number;
  vx: number; vy: number;
  w: number; h: number;
  facing: 1 | -1;
  damage: number;
  stocks: number;
  grounded: boolean;
  jumpsLeft: number;
  /** 攻撃の経過時間 (null = 攻撃していない) */
  attack: { kind: AttackKind; t: number; hits: boolean } | null;
  attackCooldown: number;
  hitstun: number;
  invuln: number;
  shield: number;
  /** このフレームでシールドを張っているか (入力から決まる) */
  shielding: boolean;
  respawn: number;
  flashing: number;
  lastHitBy: number | null;
  /** 直近の入力ジャンプ保持 */
  jumpBuffer: number;
  /** このフレームで押されたか (入力のエッジ検出用) */
  prevAttack: boolean;
  prevJump: boolean;
  koCount: number;
  dealt: number;
  taken: number;
};

export type HitEvent = {
  attacker: number;
  victim: number;
  damage: number;
  x: number;
  y: number;
  kb: number;
  heavy: boolean;
};

export type KoEvent = { fighter: number; by: number | null; x: number; y: number };

export type MatchState = {
  stageId: string;
  fighters: FighterState[];
  time: number;
  frame: number;
  over: boolean;
  winner: number | null;
  hitEvents: HitEvent[];
  koEvents: KoEvent[];
  /** 画面の揺れ (0..1)。描画側が減衰させる */
  shake: number;
};

const STEP = 1 / 120;
const GRAVITY = 2600;
const MAX_FALL = 1250;
const WALK_SPEED = 330;
const RUN_ACCEL = 2600;
const AIR_ACCEL = 1500;
const GROUND_FRICTION = 3000;
const AIR_FRICTION = 380;
const JUMP_VY = -880;
const DOUBLE_JUMP_VY = -790;
const FAST_FALL_VY = 1500;
const MAX_HORIZONTAL = 700;
const RESPAWN_INVULN = 1.6;
const SHIELD_DAMAGE_SCALE = 0.55;
const SHIELD_KB_SCALE = 0.45;
const SHIELD_DRAIN = 1.1;
const SHIELD_REGEN = 0.6;

export const FIGHTER_W = 46;
export const FIGHTER_H = 66;

export function createFighter(id: number, name: string, spawn: Vec2, facing: 1 | -1, stocks = 3): FighterState {
  return {
    id, name,
    x: spawn.x, y: spawn.y - FIGHTER_H,
    vx: 0, vy: 0,
    w: FIGHTER_W, h: FIGHTER_H,
    facing,
    damage: 0,
    stocks,
    grounded: false,
    jumpsLeft: 2,
    attack: null,
    attackCooldown: 0,
    hitstun: 0,
    invuln: 0,
    shield: 100,
    shielding: false,
    respawn: 0,
    flashing: 0,
    lastHitBy: null,
    jumpBuffer: 0,
    prevAttack: false,
    prevJump: false,
    koCount: 0,
    dealt: 0,
    taken: 0,
  };
}

export function createMatch(opts: {
  stageId: string;
  p1Name?: string;
  p2Name?: string;
  stocks?: number;
}): MatchState {
  const stage = getStage(opts.stageId);
  const stocks = Math.max(1, Math.min(5, opts.stocks ?? 3));
  return {
    stageId: stage.id,
    fighters: [
      createFighter(1, opts.p1Name ?? "プレイヤー1", stage.spawns[0], 1, stocks),
      createFighter(2, opts.p2Name ?? "プレイヤー2", stage.spawns[1], -1, stocks),
    ],
    time: 0,
    frame: 0,
    over: false,
    winner: null,
    hitEvents: [],
    koEvents: [],
    shake: 0,
  };
}

function approach(value: number, target: number, delta: number): number {
  if (value < target) return Math.min(target, value + delta);
  if (value > target) return Math.max(target, value - delta);
  return target;
}

/** 矩形の重なり判定 (中心座標) */
function circleHitsBox(cx: number, cy: number, r: number, f: FighterState): boolean {
  const box = { left: f.x, right: f.x + f.w, top: f.y, bottom: f.y + f.h };
  const nx = Math.max(box.left, Math.min(cx, box.right));
  const ny = Math.max(box.top, Math.min(cy, box.bottom));
  const dx = cx - nx;
  const dy = cy - ny;
  return dx * dx + dy * dy <= r * r;
}

/** 攻撃の判定位置 (攻撃者の中心 + 前方オフセット) */
export function hitboxCenter(f: FighterState, def: AttackDef): Vec2 {
  return { x: f.x + f.w / 2 + f.facing * def.reach, y: f.y + f.h * 0.42 };
}

/** 1 フレームぶん進める。外部からは stepMatch() を推奨。 */
function tickOnce(state: MatchState, inputs: [FighterInput, FighterInput]) {
  const stage = getStage(state.stageId);
  state.frame += 1;
  state.time += STEP;

  for (const f of state.fighters) {
    const input = inputs[f.id - 1] ?? EMPTY_INPUT;
    f.attackCooldown = Math.max(0, f.attackCooldown - STEP);
    f.hitstun = Math.max(0, f.hitstun - STEP);
    f.invuln = Math.max(0, f.invuln - STEP);
    f.flashing = Math.max(0, f.flashing - STEP);
    f.jumpBuffer = Math.max(0, f.jumpBuffer - STEP);

    if (f.respawn > 0) {
      f.respawn = Math.max(0, f.respawn - STEP);
      continue;
    }

    const attacking = !!f.attack;
    const def = f.attack ? ATTACKS[f.attack.kind] : null;
    const canAct = f.hitstun <= 0;
    const moveScale = def && f.attack ? def.moveScale : 1;

    // ---- シールド ----
    if (canAct && input.shield && f.grounded && !attacking) {
      f.shield = Math.max(0, f.shield - SHIELD_DRAIN * 60 * STEP);
      f.vx = approach(f.vx, 0, GROUND_FRICTION * STEP);
    } else {
      f.shield = Math.min(100, f.shield + SHIELD_REGEN * 60 * STEP);
    }
    const shielding = canAct && input.shield && f.shield > 0 && f.grounded && !attacking;
    f.shielding = shielding;

    // ---- 移動 ----
    if (canAct && !shielding) {
      const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      if (dir !== 0 && moveScale > 0) {
        f.vx = approach(f.vx, dir * WALK_SPEED * moveScale, (f.grounded ? RUN_ACCEL : AIR_ACCEL) * STEP);
        if (!attacking) f.facing = dir > 0 ? 1 : -1;
      } else if (f.grounded) {
        f.vx = approach(f.vx, 0, GROUND_FRICTION * STEP);
      } else {
        f.vx = approach(f.vx, 0, AIR_FRICTION * STEP);
      }
    } else if (f.grounded) {
      f.vx = approach(f.vx, 0, GROUND_FRICTION * STEP);
    }

    // ---- ジャンプ ----
    if (input.jump && !f.prevJump) f.jumpBuffer = 0.11;
    if (canAct && f.jumpBuffer > 0) {
      if (f.grounded) {
        f.vy = JUMP_VY;
        f.grounded = false;
        f.jumpsLeft = 1;
        f.jumpBuffer = 0;
      } else if (f.jumpsLeft > 0) {
        f.vy = DOUBLE_JUMP_VY;
        f.jumpsLeft -= 1;
        f.jumpBuffer = 0;
        f.flashing = 0.12;
      }
    }
    if (input.down && !f.grounded && f.vy > -200) f.vy = Math.min(FAST_FALL_VY, f.vy + GRAVITY * 1.6 * STEP);

    // ---- 攻撃開始 ----
    if (canAct && input.attack && !f.prevAttack && f.attackCooldown <= 0 && !attacking && !shielding) {
      const kind: AttackKind = !f.grounded ? "air" : Math.abs(f.vx) > 240 ? "dash" : "jab";
      f.attack = { kind, t: 0, hits: false };
      if (kind === "dash") f.vx = f.facing * 420;
    }

    // ---- 攻撃の進行 ----
    if (f.attack) {
      const d = ATTACKS[f.attack.kind];
      f.attack.t += STEP;
      if (!f.attack.hits && f.attack.t >= d.startup && f.attack.t <= d.startup + d.active) {
        const center = hitboxCenter(f, d);
        const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0);
        if (victim && victim.invuln <= 0 && circleHitsBox(center.x, center.y, d.radius, victim)) {
          // シールド中はダメージと吹っ飛びを軽減する
          const victimShielding = victim.shielding && victim.shield > 0;
          const dmgScale = victimShielding ? SHIELD_DAMAGE_SCALE : 1;
          const kbScale = victimShielding ? SHIELD_KB_SCALE : 1;
          const dmg = d.damage * dmgScale;
          const dir = f.facing;
          victim.damage = Math.min(999, victim.damage + dmg);
          f.dealt += dmg;
          victim.taken += dmg;
          f.attack.hits = true;
          if (victimShielding) {
            // シールドで受け止めた: ダメージは軽減、吹っ飛びは無し、シールドを削る
            victim.shield = Math.max(0, victim.shield - dmg * 2.4);
            victim.vx = dir * 120;
            victim.vy = 0;
            victim.hitstun = 0.06;
            victim.flashing = 0.08;
            state.hitEvents.push({
              attacker: f.id, victim: victim.id, damage: Math.round(dmg), x: center.x, y: center.y, kb: 0, heavy: false,
            });
          } else {
            const kb = (d.baseKb + victim.damage * d.growthKb) * kbScale;
            victim.vx = dir * kb * 0.62;
            victim.vy = -Math.max(60, kb * 0.4) - d.lift * 0.35;
            victim.grounded = false;
            victim.hitstun = Math.min(0.9, 0.1 + kb * 0.0016);
            victim.attack = null;
            victim.jumpsLeft = Math.max(victim.jumpsLeft, 1);
            victim.lastHitBy = f.id;
            victim.flashing = 0.1;
            state.hitEvents.push({
              attacker: f.id, victim: victim.id, damage: Math.round(dmg), x: center.x, y: center.y,
              kb: Math.round(kb), heavy: kb > 420 || d.kind === "special",
            });
            state.shake = Math.min(1, state.shake + Math.min(0.9, kb / 700));
          }
        }
      }
      if (f.attack && f.attack.t >= d.startup + d.active + d.recovery) {
        f.attack = null;
        f.attackCooldown = d.cooldown;
      }
    }

    // ---- 物理 ----
    f.vy = Math.min(MAX_FALL, f.vy + GRAVITY * STEP);
    f.vx = Math.max(-MAX_HORIZONTAL, Math.min(MAX_HORIZONTAL, f.vx));
    const prevBottom = f.y + f.h;
    f.x += f.vx * STEP;
    f.y += f.vy * STEP;

    // 壁 (oneWay=false の足場は横からも当たる)
    for (const p of stage.platforms) {
      if (p.oneWay) continue;
      const overlapX = f.x + f.w > p.x && f.x < p.x + p.w;
      const overlapY = f.y + f.h > p.y && f.y < p.y + p.h;
      if (!overlapY) continue;
      // 上から乗る
      if (f.vy >= 0 && prevBottom <= p.y + 6 && overlapX) {
        f.y = p.y - f.h;
        f.vy = 0;
        f.grounded = true;
        f.jumpsLeft = 2;
        continue;
      }
      if (!overlapX) continue;
      // 横から入った場合は押し出す
      if (f.x + f.w / 2 < p.x + p.w / 2) {
        f.x = p.x - f.w;
        if (f.vx > 0) f.vx = 0;
      } else {
        f.x = p.x + p.w;
        if (f.vx < 0) f.vx = 0;
      }
    }

    // すり抜け足場 (下からは通れる)
    if (f.vy >= 0) {
      for (const p of stage.platforms) {
        if (!p.oneWay) continue;
        const overlapX = f.x + f.w > p.x + 4 && f.x < p.x + p.w - 4;
        if (!overlapX) continue;
        if (prevBottom <= p.y + 2 && f.y + f.h >= p.y) {
          f.y = p.y - f.h;
          f.vy = 0;
          f.grounded = true;
          f.jumpsLeft = 2;
        }
      }
    }
    if (!f.grounded && Math.abs(f.vy) < 1) f.grounded = false;
    // 足場から落ちた判定
    if (f.grounded) {
      const supported = stage.platforms.some(
        (p) => f.x + f.w > p.x + 2 && f.x < p.x + p.w - 2 && Math.abs(f.y + f.h - p.y) < 3,
      );
      if (!supported) f.grounded = false;
    }

    // ---- 場外 (KO) ----
    const b = stage.blast;
    if (f.x + f.w < b.left || f.x > b.right || f.y > b.bottom || f.y + f.h < b.top) {
      f.stocks -= 1;
      f.koCount += 1;
      state.koEvents.push({ fighter: f.id, by: f.lastHitBy, x: f.x, y: f.y });
      state.shake = 1;
      if (f.stocks <= 0) {
        f.stocks = 0;
        f.respawn = 0;
        state.over = true;
        state.winner = f.id === 1 ? 2 : 1;
      } else {
        const spawn = stage.spawns[f.id - 1];
        f.x = spawn.x;
        f.y = spawn.y - f.h;
        f.vx = 0;
        f.vy = 0;
        f.damage = 0;
        f.respawn = 0.9;
        f.invuln = RESPAWN_INVULN;
        f.grounded = false;
        f.jumpsLeft = 2;
        f.hitstun = 0;
        f.attack = null;
        f.lastHitBy = null;
      }
    }

    f.prevAttack = input.attack;
    f.prevJump = input.jump;
  }

  state.hitEvents.length = Math.min(state.hitEvents.length, 12);
}

/**
 * 実時間を固定ステップに分割して進める。
 * @param dtMs 前フレームからの経過ミリ秒 (タブ復帰時などの巨大な値は丸める)
 * @returns 実行したステップ数
 */
export function stepMatch(state: MatchState, dtMs: number, inputs: [FighterInput, FighterInput], maxSteps = 6): number {
  if (state.over) return 0;
  const clamped = Math.max(0, Math.min(120, dtMs)) / 1000;
  let remaining = clamped;
  let steps = 0;
  while (remaining >= STEP && steps < maxSteps) {
    tickOnce(state, inputs);
    remaining -= STEP;
    steps += 1;
    if (state.over) break;
  }
  return steps;
}

/** 描画側でイベントを消費する (多重表示を防ぐ)。 */
export function drainEvents(state: MatchState): { hits: HitEvent[]; kos: KoEvent[] } {
  const hits = state.hitEvents.slice();
  const kos = state.koEvents.slice();
  state.hitEvents.length = 0;
  state.koEvents.length = 0;
  return { hits, kos };
}

// ---- 簡易 CPU ----
// 本格的な AI ではなく「基盤」として動く相手。難易度で反応速度と攻撃頻度を変える。
export type CpuLevel = "easy" | "normal" | "hard";

const CPU_PROFILE: Record<CpuLevel, { react: number; aggro: number; jumpChance: number; shieldChance: number }> = {
  easy: { react: 0.28, aggro: 0.35, jumpChance: 0.2, shieldChance: 0.05 },
  normal: { react: 0.16, aggro: 0.6, jumpChance: 0.4, shieldChance: 0.18 },
  hard: { react: 0.08, aggro: 0.85, jumpChance: 0.6, shieldChance: 0.35 },
};

export function cpuInput(state: MatchState, self: FighterState, level: CpuLevel, t: number): FighterInput {
  const p = CPU_PROFILE[level];
  const foe = state.fighters.find((f) => f.id !== self.id);
  if (!foe || state.over) return EMPTY_INPUT;
  const dx = foe.x + foe.w / 2 - (self.x + self.w / 2);
  const dy = foe.y - self.y;
  const dist = Math.abs(dx);
  const dir = dx > 0 ? 1 : -1;
  // 時間で揺らぐ擬似ランダム (Math.random を毎フレーム使うと暴れるため)
  const noise = Math.sin(t * 3.1 + self.id * 1.7);
  const reacting = noise > -1 + p.react * 2;
  const away = Math.abs(self.x + self.w / 2 - getStage(state.stageId).width / 2) > 520;

  const input: FighterInput = { ...EMPTY_INPUT };
  if (!reacting) return input;

  // 場外に出そうなら中央へ戻る
  if (away && !self.grounded) {
    input.left = self.x > getStage(state.stageId).width / 2;
    input.right = !input.left;
    input.jump = true;
    return input;
  }

  if (dist > 70) {
    input.left = dir < 0;
    input.right = dir > 0;
  }
  if (dy < -70 && self.grounded && Math.sin(t * 1.7 + self.id) > 1 - p.jumpChance) input.jump = true;
  if (!self.grounded && self.vy > 200 && self.jumpsLeft > 0 && dist > 90 && Math.random() < 0.03) input.jump = true;
  if (dist < 86 && self.attackCooldown <= 0 && self.hitstun <= 0) {
    // 攻撃の頻度を aggro で調整
    if (Math.random() < 0.5 * p.aggro + 0.02) input.attack = true;
  }
  if (dist < 54 && Math.random() < p.shieldChance * 0.02) input.shield = true;
  return input;
}

/** 表示用: ダメージ % に応じた色。 */
export function damageColor(damage: number): string {
  if (damage < 40) return "#e8f0ff";
  if (damage < 80) return "#ffd166";
  if (damage < 120) return "#ff9f43";
  if (damage < 180) return "#ff6b6b";
  return "#ff2e63";
}
