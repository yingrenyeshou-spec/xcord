// フォートナイト：スカイダイビング描画・トイ相互作用の純粋ヘルパー
// （0502 Team A・2026-11-27）。描画ループ（FortniteGame.tsx）から呼ぶ
// 判定だけを集めたもので、THREE やエンジンには依存しない。
// プローブ（fortnite-probe-emotes-sound-teamA-2026-11-27.cjs）が
// このモジュールを直接 require して各分岐を検証する。

/** 描画ポーズ判定に必要なファイターの状態の最小形。 */
export type SkydivingPoseFighter = {
  gliding: boolean;
  skydiving?: boolean;
};

/** コントレイル／ボット風音の判定に必要なファイターの状態の最小形。 */
export type ContrailFighter = {
  alive: boolean;
  gliding: boolean;
  skydiving?: boolean;
};

/** トイのボールの最小形（FortniteGame.tsx の toysRef の要素と同形）。 */
export type ToyBall = {
  /** 中心位置（THREE の Vector3 と同形）。 */
  mesh: { position: { x: number; y: number; z: number } };
  /** 中心の半径（m）。 */
  radius: number;
  /** 速度（m/s）。 */
  vx: number;
  vy: number;
  vz: number;
  /** 投げた時刻（performance.now・ms）。 */
  thrownAt: number;
  /** 地面で止まったか。 */
  resting: boolean;
  /** 体当たりで弾いた最後の時刻（ms）。 */
  lastBodyBounceAt?: number;
  /** ツルハシで弾き返した最後の時刻（ms）。 */
  lastPickaxeHitAt?: number;
};

/** トイ相互作用の判定に必要なファイターの最小形。 */
export type ToyFighter = {
  pos: { x: number; y: number; z: number };
  alive: boolean;
  /** つるはしの振りモーションの残り時間（秒）。 */
  pickaxeSwingLeft?: number;
};

/** トイを拾い直せる条件（0502 A-4）：投げてからこの時間（ms）が経ち、 */
export const TOY_PICKUP_MIN_AGE_MS = 800;
/** 速度がこの値（m/s）未満で、 */
export const TOY_PICKUP_MAX_SPEED = 1;
/** プレイヤーからこの距離（m）以内にいること。 */
export const TOY_PICKUP_DIST = 1.3;
/** トイの体当たりの再判定間隔（ms）。重なり中の毎フレーム連打を防ぐ。 */
export const TOY_BODY_BOUNCE_COOLDOWN_MS = 250;
/** ツルハシで弾き返せる射程（m。収穫の届く距離よりやや広め）。 */
export const TOY_PICKAXE_RANGE = 2.4;
/** ツルハシで弾き返したあとの再判定間隔（ms。1振りで1回だけ）。 */
export const TOY_PICKAXE_COOLDOWN_MS = 400;
/** 体当たり・ツルハシで弾いたときの最低の横速度（m/s）。 */
export const TOY_BOUNCE_MIN_SPEED = 2;
/** ツルハシで弾き返したときの横速度（m/s）と上向きの初速（m/s）。 */
export const TOY_PICKAXE_HIT_SPEED = 8;
export const TOY_PICKAXE_HIT_POP = 5;

/**
 * スカイダイビング／グライダーの描画ポーズの種類を決める（0502 A-1）。
 * エンジンはスカイダイビング中に skydiving=true・gliding=false を立てる
 * ため、skydiving を先に見る。グライダー展開中の急降下（vy が大きく
 * マイナス）でもスカイダイビングポーズにはならない（旧来の vy 判定は廃止）。
 */
export function skydivingPoseKind(
  f: SkydivingPoseFighter,
): "skydiving" | "glider" | "none" {
  if (f.skydiving) return "skydiving";
  if (f.gliding) return "glider";
  return "none";
}

/**
 * コントレイルを出すか（0502 A-2・17巡 E-2）。
 * 本家はスカイダイビング（自由落下）中のみ。グライダーを開いた瞬間に
 * 軌跡は消える（「When you pull your glider, they dissipate」）。
 * 旧来の「グライダー展開中も出す」は本家と違うため廃止。
 * グライダー風音（shouldPlayBotGliderWind）は別物で、展開中も鳴らす。
 */
export function shouldShowContrail(f: ContrailFighter): boolean {
  return f.alive && f.skydiving === true;
}

/**
 * ボットのグライダー風音の対象か（0502 A-3）。グライダー展開中の
 * ボットだけでなく、スカイダイビング中のボットも風音の対象になる。
 * エンジンはボットにも skydiving を立てる（stepBus の自動降下・
 * バス終端の自動降下）。自キャラは playerFallingFast 分岐で別途鳴る。
 */
export function shouldPlayBotGliderWind(b: ContrailFighter): boolean {
  return b.alive && (b.gliding || b.skydiving === true);
}

/**
 * プレイヤーがトイを拾い直せるか（0502 A-4）。
 * 止まりかけた（速度 1m/s 未満）ボールに近づいたら拾える。投げた直後
 * （800ms 以内）は拾えないため、自分の投げたボールが即回収されない。
 */
export function toyPickupCheck(
  t: ToyBall,
  player: ToyFighter,
  now: number,
): boolean {
  if (!player.alive) return false;
  if (now - t.thrownAt < TOY_PICKUP_MIN_AGE_MS) return false;
  const speed = Math.hypot(t.vx, t.vy, t.vz);
  if (speed >= TOY_PICKUP_MAX_SPEED) return false;
  const dx = t.mesh.position.x - player.pos.x;
  const dz = t.mesh.position.z - player.pos.z;
  if (Math.hypot(dx, dz) >= TOY_PICKUP_DIST) return false;
  const dy = t.mesh.position.y - (player.pos.y + 0.9);
  return Math.abs(dy) < 1.5;
}

/**
 * ボールがファイター（プレイヤー・生存ボット）に触れたら弾く（0502 A-4）。
 * ファイターから離れる方向へ横速度を与え、上向きに少し跳ねさせる。
 * 止まっているボールに歩いて触れても最低 2m/s で転がり出す。
 * 弾いたら true を返す（速度を書き換えた場合のみ）。
 */
export function toyBodyBounce(
  t: ToyBall,
  fighters: ToyFighter[],
  now: number,
): boolean {
  if (now - t.thrownAt < 150) return false;
  if (now - (t.lastBodyBounceAt ?? 0) < TOY_BODY_BOUNCE_COOLDOWN_MS) {
    return false;
  }
  const p = t.mesh.position;
  for (const f of fighters) {
    if (!f.alive) continue;
    const dx = p.x - f.pos.x;
    const dz = p.z - f.pos.z;
    const hd = Math.hypot(dx, dz);
    if (hd >= t.radius + 0.55) continue;
    if (p.y < f.pos.y - 0.2 || p.y > f.pos.y + 1.9) continue;
    const inv = hd > 0.001 ? 1 / hd : 0;
    const hSpeed = Math.hypot(t.vx, t.vz);
    const sp = Math.max(hSpeed * 0.85, TOY_BOUNCE_MIN_SPEED);
    t.vx = dx * inv * sp;
    t.vz = dz * inv * sp;
    t.vy = Math.max(t.vy, 1.5);
    t.resting = false;
    t.lastBodyBounceAt = now;
    return true;
  }
  return false;
}

/**
 * プレイヤーのツルハシの振りでボールを弾き返す（0502 A-4）。
 * 振っている最中（pickaxeSwingLeft > 0）に射程 2.4m 以内のボールが
 * あれば、プレイヤーから離れる方向へ 8m/s・上向き 5m/s で弾く。
 * 1振りで1回だけ（400ms の再判定間隔）。
 */
export function toyPickaxeDeflect(
  t: ToyBall,
  player: ToyFighter,
  now: number,
): boolean {
  if ((player.pickaxeSwingLeft ?? 0) <= 0) return false;
  if (!player.alive) return false;
  if (now - t.thrownAt < 150) return false;
  if (now - (t.lastPickaxeHitAt ?? 0) < TOY_PICKAXE_COOLDOWN_MS) {
    return false;
  }
  const p = t.mesh.position;
  const dx = p.x - player.pos.x;
  const dz = p.z - player.pos.z;
  const hd = Math.hypot(dx, dz);
  if (hd >= TOY_PICKAXE_RANGE) return false;
  const dy = p.y - (player.pos.y + 0.9);
  if (Math.abs(dy) >= 2.2) return false;
  const inv = hd > 0.001 ? 1 / hd : 0;
  const hSpeed = Math.hypot(t.vx, t.vz);
  const sp = Math.max(hSpeed, TOY_PICKAXE_HIT_SPEED);
  t.vx = dx * inv * sp;
  t.vz = dz * inv * sp;
  t.vy = TOY_PICKAXE_HIT_POP;
  t.resting = false;
  t.lastPickaxeHitAt = now;
  return true;
}
