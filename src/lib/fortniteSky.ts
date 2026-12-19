// フォートナイトの空（2026-12-19 見た目作り直し）。
// 旧実装は scene.background の単色（0x87ceeb）＋同色フォグだけで、
// バスから見ると島が霧に溶けて何も見えなかった。
// ここでは本家寄りの空を作る：
// ・天頂→水平線のグラデーションを持つ空ドーム（シェーダ1枚）
// ・太陽（円盤＋にじみ）と、太陽方向に寄せた水平線の暖色
// ・立体感のある雲（扁平な球を束ねたインスタンス。決定的配置）
// ・遠景の島影（水平線のシルエット）
// すべて見た目のみ。判定・数値には触らない。three は動的 import の
// 呼び出し側から渡す（fortniteWorld.ts と同じ作法）。
import type * as ThreeModule from "three";

export type SkyThreeNS = typeof ThreeModule;

/** 空の色（フォグ色と水平線色を揃えるための共通値）。 */
export const SKY_HORIZON_COLOR = 0xcfe9f7;
export const SKY_ZENITH_COLOR = 0x2f7fd0;
export const FOG_COLOR = 0xbfe0f2;

/** 決定的な疑似乱数（配置を毎回同じにする）。 */
function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface FortniteSky {
  group: InstanceType<ThreeModule["Group"]>;
  /** 雲をゆっくり流す（dt 秒）。毎フレーム呼んでよい軽さ。 */
  update: (dt: number) => void;
}

/**
 * 空一式を作る。
 * quality: "low" では雲の数を減らし、遠景の島影を省く（弱いPC対策）。
 * sunDirection は dirLight の位置（300,500,200）と揃える。
 */
export function buildFortniteSky(
  THREE: SkyThreeNS,
  quality: "low" | "medium" | "high" = "high",
): FortniteSky {
  const group = new THREE.Group();
  group.name = "fortnite-sky";
  const sunDir = new THREE.Vector3(300, 500, 200).normalize();

  // ---- 空ドーム（グラデーション＋太陽のにじみ） ----
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      zenith: { value: new THREE.Color(SKY_ZENITH_COLOR) },
      horizon: { value: new THREE.Color(SKY_HORIZON_COLOR) },
      sunDir: { value: sunDir },
      sunTint: { value: new THREE.Color(0xffe9b8) },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      varying vec3 vDir;
      uniform vec3 zenith;
      uniform vec3 horizon;
      uniform vec3 sunDir;
      uniform vec3 sunTint;
      void main() {
        float h = clamp(vDir.y, -0.08, 1.0);
        float t = pow(1.0 - max(h, 0.0), 2.2);
        vec3 col = mix(zenith, horizon, t);
        float sunAmt = max(dot(normalize(vDir), sunDir), 0.0);
        col += sunTint * pow(sunAmt, 90.0) * 0.55;
        col += sunTint * pow(sunAmt, 8.0) * 0.16;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(2600, 24, 14), skyMat);
  dome.name = "sky-dome";
  dome.renderOrder = -10;
  group.add(dome);

  // ---- 太陽の円盤 ----
  const sun = new THREE.Mesh(
    new THREE.CircleGeometry(90, 24),
    new THREE.MeshBasicMaterial({ color: 0xfff6d8, fog: false }),
  );
  sun.position.copy(sunDir).multiplyScalar(2400);
  sun.lookAt(0, 0, 0);
  sun.name = "sun";
  group.add(sun);

  // ---- 雲（扁平な球の束をインスタンス化） ----
  const rng = mulberry(20261219);
  const cloudCount = quality === "low" ? 26 : quality === "medium" ? 44 : 64;
  const puffsPerCloud = 4;
  const cloudGeo = new THREE.SphereGeometry(1, 10, 7);
  const cloudMat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.92,
    emissive: 0x8899aa,
    emissiveIntensity: 0.35,
    fog: false,
  });
  const clouds = new THREE.InstancedMesh(
    cloudGeo,
    cloudMat,
    cloudCount * puffsPerCloud,
  );
  clouds.name = "clouds";
  const dummy = new THREE.Object3D();
  const cloudCenters: { x: number; y: number; z: number; s: number }[] = [];
  let idx = 0;
  for (let c = 0; c < cloudCount; c++) {
    const angle = rng() * Math.PI * 2;
    const radius = 250 + rng() * 1500;
    const cx = Math.cos(angle) * radius;
    const cz = Math.sin(angle) * radius;
    const cy = 300 + rng() * 190;
    const scale = 46 + rng() * 90;
    cloudCenters.push({ x: cx, y: cy, z: cz, s: scale });
    for (let p = 0; p < puffsPerCloud; p++) {
      const off = (p - (puffsPerCloud - 1) / 2) * scale * 0.62;
      dummy.position.set(
        cx + off + (rng() - 0.5) * scale * 0.4,
        cy + (rng() - 0.5) * scale * 0.16,
        cz + (rng() - 0.5) * scale * 0.7,
      );
      dummy.scale.set(
        scale * (0.75 + rng() * 0.5),
        scale * (0.2 + rng() * 0.1),
        scale * (0.5 + rng() * 0.35),
      );
      dummy.rotation.set(0, rng() * Math.PI, 0);
      dummy.updateMatrix();
      clouds.setMatrixAt(idx++, dummy.matrix);
    }
  }
  clouds.instanceMatrix.needsUpdate = true;
  group.add(clouds);

  // ---- 遠景の島影（水平線のシルエット。low では省く） ----
  if (quality !== "low") {
    const isleMat = new THREE.MeshBasicMaterial({
      color: 0x7fa8c4,
      fog: false,
      transparent: true,
      opacity: 0.75,
    });
    const isleRng = mulberry(7712);
    for (let i = 0; i < 9; i++) {
      const angle = (i / 9) * Math.PI * 2 + isleRng() * 0.4;
      const radius = 2050 + isleRng() * 250;
      const w = 320 + isleRng() * 520;
      const h = 60 + isleRng() * 130;
      const isle = new THREE.Mesh(new THREE.ConeGeometry(w, h, 7), isleMat);
      isle.position.set(Math.cos(angle) * radius, h * 0.32, Math.sin(angle) * radius);
      isle.scale.z = 0.55;
      isle.rotation.y = isleRng() * Math.PI;
      isle.name = "distant-isle";
      group.add(isle);
    }
  }

  let drift = 0;
  const update = (dt: number) => {
    // 雲全体をゆっくり回す（行列の再計算なしで済む）。
    drift += dt * 0.0016;
    clouds.rotation.y = drift;
  };

  return { group, update };
}
