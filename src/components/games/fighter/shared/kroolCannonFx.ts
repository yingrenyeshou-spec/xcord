// キングクルールのブランダーバス演出 (2本目: キングクルール3点 c)。
//
// ローカル (FighterGame.tsx) とオンライン (FighterOnline.tsx) は描画関数を
// それぞれ持っているため、演出だけをこの 1 ファイルに置いて両方から同じ関数を
// 呼ぶ (見た目を食い違わせない)。描画のみで、判定・ダメージ・速度は変えない。
//
// 砲身そのものはキャラ絵 (public/fighter-frames/krool/neutralB) に含まれて
// いるため、ここでは拡大しない。代わりに
//   - 砲口の口径 (暗い銃口 + 縁の照り返し) を重ねて砲身を太く見せる
//   - 発射の反動 (体を数 px 後ろへ)
//   - 発射炎・白煙・火花
//   - 弾の軌跡と速度線 (700px/s の速さが読める)
// を足して「撃った手応え」を出す。
type Ctx2D = CanvasRenderingContext2D;

/** ブランダーバスの発射フレーム (engine の startup 25F)。 */
const FIRE_T = 25 / 60;
/** 反動を見せる長さ (秒)。 */
const RECOIL_DUR = 6 / 60;
/** 砲口の位置 (キャラ中心からの前方向 = f.w 比、足元からの高さ = f.h 比)。 */
const MUZZLE_FWD = 0.34;
const MUZZLE_UP = 0.52;

type FighterLike = {
  charId: string;
  facing: 1 | -1;
  x: number; y: number; w: number; h: number;
  attack?: { kind: string; t: number } | null;
};

function neutralBFireAge(f: FighterLike): number {
  // 発射からの経過秒。neutralB 以外・発射前は -1。
  if (!f.attack || f.attack.kind !== "neutralB") return -1;
  const age = f.attack.t - FIRE_T;
  return age < 0 ? -1 : age;
}

/** 発射の反動 (px)。体を撃った方向と逆へ少しだけ下げる (描画のみ)。 */
export function kroolCannonRecoilPx(f: FighterLike): number {
  if (f.charId !== "krool") return 0;
  const age = neutralBFireAge(f);
  if (age < 0 || age > RECOIL_DUR) return 0;
  // 立ち上がり 1F で最大、その後なめらかに戻す。
  const k = 1 - age / RECOIL_DUR;
  return -f.facing * 7 * k * k;
}

/** 砲口の中心 (ステージ座標)。cx は体の中心 x。 */
export function kroolMuzzlePoint(f: FighterLike, cx: number): { x: number; y: number } {
  return { x: cx + f.facing * f.w * MUZZLE_FWD, y: f.y + f.h * MUZZLE_UP };
}

/**
 * 砲口の演出。f.attack (neutralB) の発射からの経過で炎→煙→口径の照り返しを描く。
 * cx / cy は体の中心 (ヒットストップ揺れ込み)。呼び出し側の ctx 変換に依存しない。
 */
export function drawKroolCannonFx(ctx: Ctx2D, f: FighterLike, t: number, cx: number): void {
  if (f.charId !== "krool") return;
  const age = neutralBFireAge(f);
  if (age < 0) return;
  const m = kroolMuzzlePoint(f, cx);
  const facing = f.facing;
  const u = f.h / 66;
  ctx.save();
  // 1) 口径 (暗い銃口 + 縁の照り返し)。撃つ前から見える分は発射後も薄く残す。
  ctx.globalAlpha = Math.max(0.25, 1 - age / 0.4);
  ctx.fillStyle = "#1a1a20";
  ctx.beginPath();
  ctx.ellipse(m.x, m.y, 5.5 * u, 8.5 * u, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "rgba(210,215,225,0.75)";
  ctx.lineWidth = 1.6 * u;
  ctx.stroke();
  // 2) 発射炎 (0〜4F)。白 → 黄 → 橙の三層。砲口から前方向へ伸びる。
  if (age < 4 / 60) {
    const k = 1 - age / (4 / 60);
    const flare = (14 + 22 * k) * u;
    ctx.globalAlpha = 0.95;
    ctx.translate(m.x, m.y);
    ctx.scale(facing, 1);
    const g = ctx.createRadialGradient(0, 0, 1, 0, 0, flare);
    g.addColorStop(0, "rgba(255,255,255,0.95)");
    g.addColorStop(0.45, "rgba(255,214,10,0.85)");
    g.addColorStop(1, "rgba(255,106,0,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(flare * 0.35, 0, flare, flare * 0.62, 0, 0, Math.PI * 2);
    ctx.fill();
    // 火花 (8 本。砲口から扇状に飛ぶ)。
    ctx.strokeStyle = "rgba(255,214,10,0.9)";
    ctx.lineWidth = 1.6 * u;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + t * 12;
      const r0 = flare * 0.5;
      const r1 = flare * (1.1 + 0.5 * k);
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0 * 0.55);
      ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1 * 0.55);
      ctx.stroke();
    }
    ctx.restore();
    ctx.save();
  }
  // 3) 白煙 (0〜0.35 秒)。砲口から前に流れながら膨らみ、薄くなる。
  if (age < 0.35) {
    const p = age / 0.35;
    ctx.globalAlpha = 0.5 * (1 - p);
    ctx.fillStyle = "#ffffff";
    for (let i = 0; i < 3; i++) {
      const ph = p - i * 0.12;
      if (ph <= 0) continue;
      const r = (8 + 26 * ph) * u;
      const px = m.x + facing * (10 + 44 * ph) * u;
      const py = m.y - (4 + 14 * ph) * u;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/**
 * 砲弾の軌跡と速度線。発射直後は砲口の煙、飛行中は残像を描く。
 * p は engine の飛び道具 (x, y, vx, vy, radius, life)。寿命 2.0 秒開始。
 */
export function drawCannonballShotFx(
  ctx: Ctx2D,
  p: { x: number; y: number; vx: number; vy: number; radius: number; life: number },
): void {
  const age = Math.max(0, 2.0 - p.life);
  const r = p.radius;
  ctx.save();
  // 発射直後 (0.1 秒) の白煙 (旧実装より濃く・大きく)。
  if (age < 0.12) {
    const k = 1 - age / 0.12;
    ctx.globalAlpha = 0.42 * k;
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(p.x - p.vx * 0.02, p.y - r * 0.2, r * (0.6 + 1.1 * (1 - k)), 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.26 * k;
    ctx.beginPath();
    ctx.arc(p.x - p.vx * 0.045, p.y + r * 0.2, r * (0.9 + 1.6 * (1 - k)), 0, Math.PI * 2);
    ctx.fill();
  }
  const sp = Math.hypot(p.vx, p.vy);
  if (sp > 1) {
    // 残像 (進行方向の後ろに 4 つ。速度が速いほど伸びる)。
    const dx = p.vx / sp;
    const dy = p.vy / sp;
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = "#2a2a33";
    for (let i = 1; i <= 4; i++) {
      const back = r * (0.9 + i * 0.85);
      ctx.beginPath();
      ctx.arc(p.x - dx * back, p.y - dy * back, r * (1 - i * 0.18), 0, Math.PI * 2);
      ctx.fill();
    }
    // 速度線 (2 本)。
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.lineWidth = 2;
    for (let i = -1; i <= 1; i += 2) {
      const ox = -dy * r * 0.55 * i;
      const oy = dx * r * 0.55 * i;
      ctx.beginPath();
      ctx.moveTo(p.x - dx * r * 1.2 + ox, p.y - dy * r * 1.2 + oy);
      ctx.lineTo(p.x - dx * r * 3.4 + ox, p.y - dy * r * 3.4 + oy);
      ctx.stroke();
    }
  }
  ctx.restore();
}
