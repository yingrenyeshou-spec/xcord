"use strict";
// フォートナイト Plan B：サーバー権威 1v1 オンライン対戦のシミュレーション。
// 2026-11-25・オンライン神改善ラウンド C班（Plan B 土台）。
//
// 位置づけ：
// - server.js から require する純粋 JS（依存なし・TS 不要・Node 直実行可）。
//   server.js は CommonJS で TS の fortniteEngine.ts を import できないため、
//   オンライン用の最小シムをここに切り出した。ローカルの 1v1（Plan A・
//   fortniteDuel.ts）のルールを土台にしている。
// - クライアントは入力だけ送る。位置・向き・体力・武器・スコアはすべて
//   ここ（サーバー）が決める。クライアントから送られた位置・体力は
//   一切信用しない（そもそも受け取らない）。
// - 対象は 1v1 デュエル（40×40m アリーナ・先取5・サイフォン・3秒
//   カウントダウン・撃破後 3秒でラウンドリセット）だけ。大人数・
//   BR（バス・ストーム・ルート・建築）・ボイス・観戦は対象外で、
//   次ラウンドに回す。
//
// ローカルエンジン（fortniteEngine.ts）からの流用・近似：
// - 移動：歩行 6m/s・ダッシュ 8m/s・照準 ×0.55・しゃがみ ×0.5・
//   ジャンプ初速 9m/s・重力 -25m/s^2・スタミナ（消費20/s・回復15/s）は
//   エンジンと同じ値。アリーナのクランプ ±19.5m も同じ。
// - 武器：AR（30ダメ・5.5発/秒・30発・マガジン・リロード2.75秒・
//   減衰 [[50,1],[75,0.8],[95,0.66]]）とポンプ（9ダメ×10ペレット・
//   0.7発/秒・5発・1発1.016秒リロード・減衰 [[7,1],[10,0.78],[15,0.49],
//   [31,0]]）は fortniteCombat.ts と同じ値。装備時間は 0.25秒の近似
//   （エンジンの EQUIP_TIME_BY_KIND は種別ごとの値で、ここでは一律）。
// - 命中：エンジンの rayHitFighter（カプセル＋頭部判定）の近似として、
//   視線と標的中心の角度＋遮蔽物（中央の壁2枚）の線分-AABB 判定で決める。
//   ヘッドショットは頭部球（中心 y+1.55・半径 0.25m）への命中で決める。
//   ポンプの最低 3ペレット保証はエンジンと同じ。
// - 地面は y=0 の平坦アリーナ。ローカルのデュエルアリーナは地形の
//   heightAt を使うが、サーバーは地形を持たない。クライアント側で
//   スナップショットの y に現地の heightAt を足して描く（描画上の
//   浮き沈みを防ぐための補正。相対位置は変わらない）。
// - 未実装（次ラウンド）：建築・つるはし・回復アイテム・宝箱・
//   エモート・リスポーン中の移動・ピックアップ。撃っても建築物は
//   ないため、弾は遮蔽壁と相手だけに当たる。

const TICK_MS = 50;
const TICK_RATE = 20;
/** 切断からの再参加猶予（マリオ協力・リズム対戦と同じ 30秒）。 */
const DISCONNECT_GRACE_MS = 30 * 1000;
/** 終了した試合をメモリに残す時間（遅れて届くスナップショット用）。 */
const ENDED_KEEP_MS = 60 * 1000;
/** 待機中の部屋の放置タイムアウト（マリオ協力と同じ 30分）。 */
const IDLE_MS = 30 * 60 * 1000;
/** 先取の既定値（fortniteDuel.ts DUEL_FIRST_TO_DEFAULT と同じ）。 */
const FIRST_TO_DEFAULT = 5;
/** ラウンド開始のバリア＋カウントダウン（秒。fortniteDuel.ts と同じ）。 */
const COUNTDOWN_SEC = 3;
/** 撃破後のラウンドリセットまでの待ち時間（秒。同じ）。 */
const RESPAWN_DELAY_SEC = 3;
/** サイフォン（撃破回復：体力＋50・シールド＋50。同じ）。 */
const SIPHON_HP = 50;
const SIPHON_SHIELD = 50;
/** アリーナの半辺（m）・外周の余白（fortniteDuel.ts と同じ）。 */
const ARENA_HALF = 20;
const ARENA_MARGIN = 0.5;
/** スポーン位置：中心から ±15m（fortniteDuel.ts と同じ）。 */
const SPAWN_DISTANCE = 15;

const WALK_SPEED = 6;
const SPRINT_SPEED = 8;
const AIM_MOVE_MULT = 0.55;
const CROUCH_MOVE_MULT = 0.5;
const JUMP_SPEED = 9;
const GRAVITY = -25;
const STAMINA_MAX = 100;
const STAMINA_DRAIN_PER_SEC = 20;
const STAMINA_REGEN_PER_SEC = 15;
const EYE_HEIGHT = 1.5;
const BODY_CENTER_Y = 1.0;
const BODY_RADIUS = 0.7;
const CROUCH_CENTER_Y = 0.7;
const CROUCH_RADIUS = 0.55;
const HEAD_CENTER_Y = 1.55;
const HEAD_RADIUS = 0.25;
const EQUIP_TIME_SEC = 0.25;
/** 1ティックで処理する最大ステップ数（ラグ時の暴走防止）。 */
const MAX_STEPS_PER_TICK = 5;

/** 武器テーブル（fortniteCombat.ts の ar-common / shotgun-common と同値）。 */
const WEAPONS = {
  "ar-common": {
    defId: "ar-common",
    name: "アサルトライフル",
    damage: 30,
    headshotMult: 1.5,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.75,
    reloadPerShell: 0,
    range: 50,
    spread: 0.02,
    pellets: 1,
    auto: true,
    ammoType: "medium",
    falloff: [[50, 1], [75, 0.8], [95, 0.66]],
  },
  "shotgun-common": {
    defId: "shotgun-common",
    name: "ポンプショットガン",
    damage: 9,
    headshotMult: 1.5,
    fireRate: 0.7,
    magSize: 5,
    reloadTime: 5.08,
    reloadPerShell: 1.016,
    range: 7,
    spread: 0.09,
    pellets: 10,
    auto: false,
    ammoType: "shells",
    falloff: [[7, 1], [10, 0.78], [15, 0.49], [31, 0]],
  },
};

/**
 * 中央の遮蔽物（壁ピース2枚。fortniteDuel.ts DUEL_COVER_POSITIONS gx=±2,
 * gz=0。1セル=4mのため中心 x=±8m、幅4m・奥行4m・高さ4mの AABB とする）。
 */
const COVER_WALLS = [
  { minX: -10, maxX: -6, minZ: -2, maxZ: 2, minY: 0, maxY: 4 },
  { minX: 6, maxX: 10, minZ: -2, maxZ: 2, minY: 0, maxY: 4 },
];

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}
function isFiniteNumber(v) {
  return typeof v === "number" && Number.isFinite(v);
}
/** 減衰テーブル（[距離m, 倍率] の折れ線。最終点を超えたら最終倍率で固定）。 */
function falloffMult(def, dist) {
  const pts = def.falloff;
  if (!pts || pts.length === 0) return dist <= def.range ? 1 : 0.5;
  if (dist <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (dist <= pts[i][0]) {
      const [d0, m0] = pts[i - 1];
      const [d1, m1] = pts[i];
      const t = (dist - d0) / Math.max(1e-9, d1 - d0);
      return m0 + (m1 - m0) * t;
    }
  }
  return pts[pts.length - 1][1];
}
/** エイム方向（fortniteEngine.ts aimDir と同じ式）。 */
function aimDir(yaw, pitch) {
  const cp = Math.cos(pitch);
  return { x: -Math.sin(yaw) * cp, y: Math.sin(pitch), z: -Math.cos(yaw) * cp };
}
/** 線分 p0→p1 が AABB に当たるか（スラブ法）。当たれば 0..1 の t を返す。 */
function segmentHitsBox(p0, p1, b) {
  let tMin = 0;
  let tMax = 1;
  const d = { x: p1.x - p0.x, y: p1.y - p0.y, z: p1.z - p0.z };
  const axes = [
    [p0.x, d.x, b.minX, b.maxX],
    [p0.y, d.y, b.minY, b.maxY],
    [p0.z, d.z, b.minZ, b.maxZ],
  ];
  for (const [o, dd, mn, mx] of axes) {
    if (Math.abs(dd) < 1e-9) {
      if (o < mn || o > mx) return null;
    } else {
      let t1 = (mn - o) / dd;
      let t2 = (mx - o) / dd;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return null;
    }
  }
  return tMin;
}

function makeCode() {
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return code;
}

/** デュエル装備（fortniteDuel.ts giveDuelLoadout と同じ構成）。 */
function giveDuelLoadout(f) {
  f.slots = [
    { defId: "shotgun-common", ammoInMag: 5 },
    { defId: "ar-common", ammoInMag: 30 },
  ];
  f.currentSlot = 0;
  f.ammo = { medium: 30, shells: 30 };
  f.equipUntil = 0;
  f.reloadingUntil = 0;
  f.reloadingShell = false;
  f.lastShotAt = -10;
  f.prevFiring = false;
}

function makeFighter(slot, userId, name, side) {
  const x = side === 0 ? -SPAWN_DISTANCE : SPAWN_DISTANCE;
  const f = {
    slot,
    id: userId,
    name,
    isBot: false,
    teamId: 0,
    pos: { x, y: 0, z: 0 },
    yaw: side === 0 ? -Math.PI / 2 : Math.PI / 2,
    pitch: 0,
    hp: 100,
    shield: 0,
    alive: true,
    kills: 0,
    grounded: true,
    vy: 0,
    stamina: STAMINA_MAX,
    crouching: false,
    aiming: false,
    firing: false,
    slots: [],
    currentSlot: 0,
    ammo: { medium: 30, shells: 30 },
    equipUntil: 0,
    reloadingUntil: 0,
    reloadingShell: false,
    lastShotAt: -10,
    prevFiring: false,
    damageDealt: 0,
    lastDamagedAt: 0,
  };
  giveDuelLoadout(f);
  return f;
}

/**
 * 試合を作る。phase: "waiting"（相手待ち）→ "countdown" → "fighting" →
 * "respawn"（撃破後の待ち。リセット時は countdown に戻る）→ "ended"。
 */
function createOnlineMatch(roomId, hostUserId, hostName, firstTo) {
  const ft = firstTo === 7 || firstTo === 10 ? firstTo : FIRST_TO_DEFAULT;
  const now = Date.now();
  return {
    roomId,
    code: roomId,
    firstTo: ft,
    createdAt: now,
    lastActive: now,
    host: { userId: hostUserId, name: hostName, socketId: null, ready: false, connected: false },
    guest: null,
    phase: "waiting",
    countdownLeft: 0,
    respawnLeft: 0,
    round: 1,
    scores: [0, 0],
    winnerId: null,
    winnerSlot: -1,
    startTime: 0,
    endTime: null,
    endedAt: null,
    fighters: [makeFighter(0, hostUserId, hostName, 0), null],
    inputs: [null, null],
    seq: 0,
    killFeed: [],
    events: [],
    lastTickAt: now,
    tickAccMs: 0,
  };
}

/** ゲスト枠を作る（join 時に呼ぶ）。 */
function addGuest(match, guestUserId, guestName) {
  match.guest = { userId: guestUserId, name: guestName, socketId: null, ready: false, connected: false };
  match.fighters[1] = makeFighter(1, guestUserId, guestName, 1);
  match.lastActive = Date.now();
}

/** スロット 0=ホスト / 1=ゲストの参加者情報を返す。 */
function slotOf(match, userId) {
  if (match.host.userId === userId) return 0;
  if (match.guest && match.guest.userId === userId) return 1;
  return -1;
}

/**
 * クライアント入力の検証・正規化。位置・体力などの状態値は受け取らない。
 * 不正な値はクランプ／既定値に寄せ、オブジェクトでなければ null を返す。
 * slot は 1..2（武器スロット）のみ有効。それ以外は 0（変更なし）に寄せる。
 * （つるはしスロット 6・建築・回復などの入力は Plan B v1 では送らない。
 * 送られてもここで落とす。）
 */
function validateOnlineInput(raw) {
  if (!raw || typeof raw !== "object") return null;
  const num = (v, dflt, lo, hi) => (isFiniteNumber(v) ? clamp(v, lo, hi) : dflt);
  const bool = (v) => v === true;
  const slot = Number.isInteger(raw.slot) ? clamp(raw.slot, 0, 6) : 0;
  return {
    moveX: num(raw.moveX, 0, -1, 1),
    moveZ: num(raw.moveZ, 0, -1, 1),
    yaw: num(raw.yaw, 0, -Math.PI * 4, Math.PI * 4),
    pitch: num(raw.pitch, 0, -1.6, 1.6),
    firing: bool(raw.firing),
    jump: bool(raw.jump),
    sprint: bool(raw.sprint),
    reload: bool(raw.reload),
    aiming: bool(raw.aiming),
    crouchHeld: raw.crouchHeld === undefined ? undefined : bool(raw.crouchHeld),
    slot: slot === 1 || slot === 2 ? slot : 0,
  };
}

/** 移動などは最新状態で上書きし、単発操作だけ次の対戦ティックまで保持。 */
function applyOnlineInput(match, slotIndex, rawInput) {
  const input = validateOnlineInput(rawInput);
  if (!input) return false;
  const previous = match.inputs[slotIndex];
  if (match.phase === "fighting") {
    input.reload ||= previous?.reload ?? false;
    input.slot ||= previous?.slot ?? 0;
  } else {
    input.reload = false;
    input.slot = 0;
  }
  match.inputs[slotIndex] = input;
  match.lastActive = Date.now();
  return true;
}

function resetRound(match) {
  for (let i = 0; i < 2; i++) {
    const f = match.fighters[i];
    if (!f) continue;
    const spawn = makeFighter(i, f.id, f.name, i);
    // スコア・キル数は引き継ぐ（位置・体力・装備だけ戻す）。
    spawn.kills = f.kills;
    spawn.damageDealt = f.damageDealt;
    match.fighters[i] = spawn;
    match.inputs[i] = null;
  }
  match.phase = "countdown";
  match.countdownLeft = COUNTDOWN_SEC;
  match.respawnLeft = 0;
}

/** 両者が ready ならカウントダウンを開始する。 */
function startOnlineMatch(match, nowMs) {
  if (match.phase !== "waiting") return false;
  if (!match.host.ready || !match.guest || !match.guest.ready) return false;
  match.phase = "countdown";
  match.countdownLeft = COUNTDOWN_SEC;
  match.startTime = nowMs / 1000;
  match.lastTickAt = Date.now();
  match.tickAccMs = 0;
  return true;
}

function stepMovement(match, f, input, dt) {
  if (!input) input = { moveX: 0, moveZ: 0, yaw: f.yaw, pitch: f.pitch, firing: false, jump: false, sprint: false, reload: false, aiming: false, slot: 0 };
  f.yaw = input.yaw;
  f.pitch = input.pitch;
  f.aiming = !!input.aiming;
  f.crouching = input.crouchHeld === undefined ? f.crouching : !!input.crouchHeld;
  // 武器切替（1..2）。切替時は 0.25秒の装備時間（近似値）。
  if (input.slot >= 1 && input.slot <= 2) {
    const next = input.slot - 1;
    if (next !== f.currentSlot) {
      f.currentSlot = next;
      f.equipUntil = match.time + EQUIP_TIME_SEC;
      f.reloadingUntil = 0;
      f.reloadingShell = false;
    }
  }
  const sprinting = !!input.sprint && !f.aiming && !f.crouching && !input.firing && (f.stamina ?? 0) > 0;
  if (sprinting) {
    f.stamina = Math.max(0, (f.stamina ?? STAMINA_MAX) - STAMINA_DRAIN_PER_SEC * dt);
  } else {
    f.stamina = Math.min(STAMINA_MAX, (f.stamina ?? STAMINA_MAX) + STAMINA_REGEN_PER_SEC * dt);
  }
  let mx = clamp(input.moveX, -1, 1);
  let mz = clamp(input.moveZ, -1, 1);
  const len = Math.hypot(mx, mz);
  if (len > 1) { mx /= len; mz /= len; }
  let speed = sprinting ? SPRINT_SPEED : WALK_SPEED;
  if (!sprinting) {
    if (f.aiming) speed *= AIM_MOVE_MULT;
    if (f.crouching) speed *= CROUCH_MOVE_MULT;
  }
  const fw = { x: -Math.sin(f.yaw), z: -Math.cos(f.yaw) };
  const rt = { x: Math.cos(f.yaw), z: -Math.sin(f.yaw) };
  const bound = ARENA_HALF - ARENA_MARGIN;
  f.pos.x = clamp(f.pos.x + (rt.x * mx + fw.x * mz) * speed * dt, -bound, bound);
  f.pos.z = clamp(f.pos.z + (rt.z * mx + fw.z * mz) * speed * dt, -bound, bound);
  // ジャンプ・重力（地面 y=0 の平坦アリーナ）。
  if (f.grounded && input.jump) {
    f.vy = JUMP_SPEED;
    f.grounded = false;
  }
  if (!f.grounded) {
    f.vy += GRAVITY * dt;
    f.pos.y += f.vy * dt;
    if (f.pos.y <= 0) {
      f.pos.y = 0;
      f.vy = 0;
      f.grounded = true;
    }
  }
}

function startReload(f, def, nowSec) {
  const reserve = f.ammo[def.ammoType] ?? 0;
  if (reserve <= 0) return false;
  if (f.slots[f.currentSlot].ammoInMag >= def.magSize) return false;
  if (def.reloadPerShell > 0) {
    f.reloadingShell = true;
    f.reloadingUntil = nowSec + def.reloadPerShell;
  } else {
    f.reloadingShell = false;
    f.reloadingUntil = nowSec + def.reloadTime;
  }
  return true;
}

function completeReloadIfDue(f, nowSec) {
  if (!f.reloadingUntil || nowSec < f.reloadingUntil) return;
  const inst = f.slots[f.currentSlot];
  if (!inst) { f.reloadingUntil = 0; return; }
  const def = WEAPONS[inst.defId];
  if (!def) { f.reloadingUntil = 0; return; }
  if (f.reloadingShell) {
    // ポンプ：1発ずつ。弾倉が満タンか予備弾が尽きたら終了。
    inst.ammoInMag += 1;
    f.ammo[def.ammoType] = Math.max(0, (f.ammo[def.ammoType] ?? 0) - 1);
    if (inst.ammoInMag >= def.magSize || (f.ammo[def.ammoType] ?? 0) <= 0) {
      f.reloadingUntil = 0;
      f.reloadingShell = false;
    } else {
      f.reloadingUntil = nowSec + def.reloadPerShell;
    }
  } else {
    const need = def.magSize - inst.ammoInMag;
    const take = Math.min(need, f.ammo[def.ammoType] ?? 0);
    inst.ammoInMag += take;
    f.ammo[def.ammoType] = Math.max(0, (f.ammo[def.ammoType] ?? 0) - take);
    f.reloadingUntil = 0;
  }
}

/** 視線と標的の角度判定＋遮蔽壁の線分判定で命中を決める。 */
function resolveShot(match, shooter, target, def, nowSec) {
  const origin = { x: shooter.pos.x, y: shooter.pos.y + EYE_HEIGHT, z: shooter.pos.z };
  const centerY = target.pos.y + (target.crouching ? CROUCH_CENTER_Y : BODY_CENTER_Y);
  const radius = target.crouching ? CROUCH_RADIUS : BODY_RADIUS;
  const to = { x: target.pos.x - origin.x, y: centerY - origin.y, z: target.pos.z - origin.z };
  const dist = Math.hypot(to.x, to.y, to.z);
  if (dist < 0.5 || dist > 120) return { hit: false, dist };
  const mult = falloffMult(def, dist);
  if (mult <= 0) return { hit: false, dist };
  // 遮蔽壁：壁までの t が標的までの t より手前なら遮られる。
  const targetPoint = { x: target.pos.x, y: centerY, z: target.pos.z };
  for (const wall of COVER_WALLS) {
    const t = segmentHitsBox(origin, targetPoint, wall);
    if (t !== null && t < 1) return { hit: false, dist, blocked: true };
  }
  const dir = aimDir(shooter.yaw, shooter.pitch);
  const dot = (to.x * dir.x + to.y * dir.y + to.z * dir.z) / dist;
  const angle = Math.acos(clamp(dot, -1, 1));
  const allowed = Math.atan2(radius, dist) + def.spread;
  if (angle > allowed) return { hit: false, dist };
  // ヘッドショット：頭部球（中心 y+1.55・半径 0.25m）への角度判定。
  const headTo = { x: target.pos.x - origin.x, y: target.pos.y + HEAD_CENTER_Y - origin.y, z: target.pos.z - origin.z };
  const headDist = Math.hypot(headTo.x, headTo.y, headTo.z);
  const headDot = (headTo.x * dir.x + headTo.y * dir.y + headTo.z * dir.z) / headDist;
  const headAngle = Math.acos(clamp(headDot, -1, 1));
  const headshot = headAngle <= Math.atan2(HEAD_RADIUS, headDist) + def.spread;
  return { hit: true, dist, mult, headshot };
}

function applyDamage(match, target, rawDamage, isHeadshot, def, shooter) {
  const dmg = Math.round(rawDamage * (isHeadshot ? def.headshotMult : 1));
  let rest = dmg;
  const fromShield = Math.min(target.shield, rest);
  target.shield -= fromShield;
  rest -= fromShield;
  target.hp = Math.max(0, target.hp - rest);
  target.lastDamagedAt = match.time;
  shooter.damageDealt = (shooter.damageDealt ?? 0) + dmg;
  return dmg;
}

function handleKill(match, victim, killer, weaponName) {
  const killerSlot = killer.slot;
  const victimSlot = victim.slot;
  match.scores[killerSlot] += 1;
  killer.kills += 1;
  match.killFeed.push({ killer: killer.name, victim: victim.name, weaponName, at: match.time });
  if (match.killFeed.length > 5) match.killFeed.shift();
  match.events.push({ type: "kill", killerSlot, victimSlot, weaponName, at: match.time });
  // サイフォン（撃破回復）。
  killer.hp = Math.min(100, killer.hp + SIPHON_HP);
  killer.shield = Math.min(100, killer.shield + SIPHON_SHIELD);
  const won = match.scores[killerSlot] >= match.firstTo;
  if (won) {
    match.phase = "ended";
    match.winnerId = killer.id;
    match.winnerSlot = killerSlot;
    match.endTime = match.time;
    match.endedAt = Date.now();
    match.events.push({ type: "ended", winnerSlot: killerSlot, winnerId: killer.id });
  } else {
    match.round += 1;
    match.phase = "respawn";
    match.respawnLeft = RESPAWN_DELAY_SEC;
  }
}

function tryFire(match, shooter, target, input, nowSec) {
  const inst = shooter.slots[shooter.currentSlot];
  shooter.firing = !!input.firing;
  if (!inst) { shooter.prevFiring = !!input.firing; return; }
  const def = WEAPONS[inst.defId];
  if (!def) { shooter.prevFiring = !!input.firing; return; }
  completeReloadIfDue(shooter, nowSec);
  if (input.reload && !shooter.reloadingUntil && inst.ammoInMag < def.magSize) {
    startReload(shooter, def, nowSec);
  }
  const wantFire = !!input.firing;
  // ポンプ（非オート）はトリガーの立ち上がりでのみ発射する。
  const edge = def.auto ? wantFire : wantFire && !shooter.prevFiring;
  shooter.prevFiring = wantFire;
  if (!edge) return;
  if (shooter.reloadingUntil) return;
  if (nowSec < (shooter.equipUntil ?? 0)) return;
  if (nowSec - shooter.lastShotAt < 1 / def.fireRate - 1e-9) return;
  if (inst.ammoInMag <= 0) {
    startReload(shooter, def, nowSec);
    return;
  }
  inst.ammoInMag -= 1;
  shooter.lastShotAt = nowSec;
  match.events.push({ type: "shot", by: shooter.slot, weaponDefId: def.defId, at: match.time });
  if (!target || !target.alive) return;
  const res = resolveShot(match, shooter, target, def, nowSec);
  if (!res.hit) return;
  if (def.pellets <= 1) {
    const dealt = def.damage * res.mult;
    applyDamage(match, target, dealt, res.headshot, def, shooter);
    match.events.push({ type: "hit", by: shooter.slot, victimSlot: target.slot, damage: Math.round(dealt * (res.headshot ? def.headshotMult : 1)), headshot: res.headshot });
  } else {
    // ポンプ：8ペレットを拡散円錐内で抽選する。中心が円錐内なら最低3発は当たる
    // （エンジンの最低ペレット保証と同じ）。
    const allowed = Math.atan2(BODY_RADIUS, res.dist) + def.spread;
    let hits = 0;
    for (let i = 0; i < def.pellets; i++) {
      const jitter = Math.abs((Math.random() * 2 - 1) * def.spread * 2);
      if (jitter <= allowed) hits += 1;
    }
    if (hits < 3) hits = 3;
    const dealt = def.damage * hits * res.mult;
    applyDamage(match, target, dealt, false, def, shooter);
    match.events.push({ type: "hit", by: shooter.slot, victimSlot: target.slot, damage: Math.round(dealt), headshot: false, pellets: hits });
  }
  if (!target.alive || target.hp <= 0) {
    target.alive = false;
    target.hp = 0;
    handleKill(match, target, shooter, def.name);
  }
}

/** 固定 50ms ステップで試合を進める。起きたイベントの配列を返す。 */
function tickOnlineMatch(match, nowMs) {
  const now = nowMs || Date.now();
  if (match.phase === "waiting" || match.phase === "ended") {
    match.lastTickAt = now;
    return [];
  }
  let elapsed = now - (match.lastTickAt || now);
  match.lastTickAt = now;
  if (elapsed < 0) elapsed = 0;
  if (elapsed > 1000) elapsed = 1000; // 長時間の停止は 1秒分だけ進める
  match.tickAccMs += elapsed;
  let steps = 0;
  while (match.tickAccMs >= TICK_MS && steps < MAX_STEPS_PER_TICK) {
    match.tickAccMs -= TICK_MS;
    steps += 1;
    stepOnlineMatch(match, TICK_MS / 1000);
    if (match.phase === "ended") break;
  }
  if (steps >= MAX_STEPS_PER_TICK) match.tickAccMs = 0;
  const events = match.events;
  match.events = [];
  return events;
}

function stepOnlineMatch(match, dt) {
  match.time = (match.time ?? 0) + dt;
  if (match.phase === "countdown") {
    match.countdownLeft -= dt;
    if (match.countdownLeft <= 0) {
      match.countdownLeft = 0;
      match.phase = "fighting";
    }
    return;
  }
  if (match.phase === "respawn") {
    match.respawnLeft -= dt;
    if (match.respawnLeft <= 0) resetRound(match);
    return;
  }
  if (match.phase !== "fighting") return;
  const nowSec = match.time;
  const f0 = match.fighters[0];
  const f1 = match.fighters[1];
  if (!f0 || !f1) return;
  for (const f of [f0, f1]) {
    if (!f.alive) continue;
    const input = match.inputs[f.slot];
    stepMovement(match, f, input, dt);
  }
  // 発射（撃破で phase が変わったらもう一方の発射は止める）。
  if (f0.alive) tryFire(match, f0, f1, match.inputs[0] || {}, nowSec);
  if (match.phase === "fighting" && f1.alive) tryFire(match, f1, f0, match.inputs[1] || {}, nowSec);
  // 受信が途切れても単発操作を次のティックで繰り返さない。
  for (const input of match.inputs) {
    if (input) {
      input.reload = false;
      input.slot = 0;
    }
  }
  // リロード完了の後処理（発射しなかった側も進める）。
  for (const f of [f0, f1]) {
    if (f.alive) completeReloadIfDue(f, nowSec);
  }
}

function fighterSnapshot(f) {
  if (!f) return null;
  const inst = f.slots[f.currentSlot] || null;
  const def = inst ? WEAPONS[inst.defId] : null;
  return {
    slot: f.slot,
    id: f.id,
    name: f.name,
    isBot: false,
    pos: { x: f.pos.x, y: f.pos.y, z: f.pos.z },
    yaw: f.yaw,
    pitch: f.pitch,
    hp: Math.round(f.hp),
    shield: Math.round(f.shield),
    alive: f.alive,
    kills: f.kills,
    currentSlot: f.currentSlot,
    weaponDefId: inst ? inst.defId : null,
    ammoInMag: inst ? inst.ammoInMag : 0,
    ammoReserve: def ? (f.ammo[def.ammoType] ?? 0) : 0,
    slots: f.slots.map((s) => (s ? { defId: s.defId, ammoInMag: s.ammoInMag } : null)),
    crouching: !!f.crouching,
    aiming: !!f.aiming,
    firing: !!f.firing,
    grounded: !!f.grounded,
    damageDealt: f.damageDealt ?? 0,
  };
}

/**
 * スナップショット（20Hz で両者へ送る）。events は前回スナップショット
 * 以降の出来事（kill / shot / hit / ended）。クライアントは seq で
 * 古いスナップショットを捨てられる。
 */
function onlineSnapshot(match, events) {
  match.seq += 1;
  return {
    roomId: match.roomId,
    seq: match.seq,
    time: match.time ?? 0,
    phase: match.phase,
    countdownLeft: Math.max(0, match.countdownLeft),
    respawnLeft: Math.max(0, match.respawnLeft),
    round: match.round,
    firstTo: match.firstTo,
    scores: [...match.scores],
    winnerId: match.winnerId,
    winnerSlot: match.winnerSlot,
    fighters: [fighterSnapshot(match.fighters[0]), fighterSnapshot(match.fighters[1])],
    killFeed: match.killFeed.slice(-5),
    events: events || [],
  };
}

module.exports = {
  TICK_MS,
  TICK_RATE,
  DISCONNECT_GRACE_MS,
  ENDED_KEEP_MS,
  IDLE_MS,
  FIRST_TO_DEFAULT,
  COUNTDOWN_SEC,
  RESPAWN_DELAY_SEC,
  SIPHON_HP,
  SIPHON_SHIELD,
  ARENA_HALF,
  ARENA_MARGIN,
  SPAWN_DISTANCE,
  WEAPONS,
  COVER_WALLS,
  makeCode,
  createOnlineMatch,
  addGuest,
  slotOf,
  validateOnlineInput,
  applyOnlineInput,
  startOnlineMatch,
  tickOnlineMatch,
  onlineSnapshot,
  resetRound,
  falloffMult,
  segmentHitsBox,
};
