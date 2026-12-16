import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const map = loadTs("src/lib/fortniteMap.ts");
const spectate = loadTs("src/lib/fortniteSpectate.ts");
const online = loadTs("src/lib/fortniteOnlineApply.ts");

test("map close key follows configured binding, not fixed M", () => {
  // 既定（M）では M と Esc で閉じる
  assert.equal(map.isMapCloseCode("KeyM", ["KeyM"]), true);
  assert.equal(map.isMapCloseCode("Escape", ["KeyM"]), true);
  assert.equal(map.isMapCloseCode("KeyN", ["KeyM"]), false);
  // キーを N に変更したら M では閉じず、N と Esc で閉じる
  assert.equal(map.isMapCloseCode("KeyM", ["KeyN"]), false);
  assert.equal(map.isMapCloseCode("KeyN", ["KeyN"]), true);
  assert.equal(map.isMapCloseCode("Escape", ["KeyN"]), true);
  // 副キーも効く
  assert.equal(map.isMapCloseCode("KeyB", ["KeyN", "KeyB"]), true);
});

test("full map is rendered even when minimap is off", () => {
  const game = readFileSync(new URL("../src/components/games/FortniteGame.tsx", import.meta.url), "utf8");
  const overlay = readFileSync(new URL("../src/components/games/FortniteMapOverlay.tsx", import.meta.url), "utf8");
  // 親の描画条件に minimap トグルが含まれていない（全体マップが消えない）
  assert.ok(!game.includes('screen === "paused") && settings.hudToggles.minimap'));
  assert.ok(game.includes("showMinimap={settings.hudToggles.minimap}"));
  // オーバーレイ側はミニマップだけを条件描画する
  assert.ok(overlay.includes("{showMinimap && ("));
  assert.ok(overlay.includes('data-testid="fortnite-fullmap"'));
});

test("map click converts display position to world pin coordinates", () => {
  // 表示 320px・内部 640px。中央クリックはワールド中心
  const rect = { left: 100, top: 50, width: 320, height: 320 };
  const center = map.mapClickToWorld(260, 210, rect, 640);
  assert.equal(center.x, 0);
  assert.equal(center.z, 0);
  // 左上は (-1000,-1000)、右下は (1000,1000)
  const tl = map.mapClickToWorld(100, 50, rect, 640);
  assert.equal(tl.x, -1000);
  assert.equal(tl.z, -1000);
  const br = map.mapClickToWorld(420, 370, rect, 640);
  assert.equal(br.x, 1000);
  assert.equal(br.z, 1000);
  // 範囲外は端にクランプ
  const out = map.mapClickToWorld(9999, -9999, rect, 640);
  assert.equal(out.x, 1000);
  assert.equal(out.z, -1000);
  // worldToMap と往復一致
  const w = map.mapClickToWorld(180, 290, rect, 640);
  const back = map.worldToMap(w.x, w.z, 640);
  assert.ok(Math.abs(back.x - 160) < 0.001);
  assert.ok(Math.abs(back.y - 480) < 0.001);
});

function fakeCtx() {
  const noop = () => {};
  return new Proxy(
    {},
    {
      get: (t, k) => {
        if (k in t) return t[k];
        return noop;
      },
      set: (t, k, v) => {
        t[k] = v;
        return true;
      },
    },
  );
}

test("minimap background is cached per world and size", () => {
  const canvases = [];
  globalThis.document = {
    createElement: () => {
      const c = { width: 0, height: 0, getContext: () => fakeCtx() };
      canvases.push(c);
      return c;
    },
  };
  try {
    map.resetFortniteMapBackgroundStats();
    let heightCalls = 0;
    const world = {
      heightAt: () => {
        heightCalls++;
        return 10;
      },
      lakes: [],
      rivers: [],
      roads: [],
      bridges: [],
      pois: [],
      landmarks: [],
    };
    const input = {
      size: 200,
      world,
      player: { x: 0, z: 0 },
      yaw: 0,
      storm: {
        enabled: false,
        center: { x: 0, y: 0, z: 0 },
        radius: 0,
        targetCenter: { x: 0, y: 0, z: 0 },
        targetRadius: 0,
        phaseIndex: 0,
        timer: 0,
        state: "waiting",
        surgeTimer: 0,
        surgeThreshold: 50,
      },
      bots: [],
      rebootVans: [],
      marker: null,
      showLabels: false,
      showTerrain: true,
    };
    const g = fakeCtx();
    for (let i = 0; i < 10; i++) map.drawFortniteMap(g, input);
    const stats = map.fortniteMapBackgroundStats();
    assert.equal(stats.misses, 1);
    assert.equal(stats.hits, 9);
    // 地形サンプリングは初回256回だけ（10回描いても増えない）
    assert.equal(stats.terrainSamples, 256);
    // 新しいワールド（新しい試合）では背景を作り直す
    const world2 = { ...world };
    map.drawFortniteMap(g, { ...input, world: world2 });
    assert.equal(map.fortniteMapBackgroundStats().misses, 2);
    // サイズが違えば別キャッシュ
    map.drawFortniteMap(g, { ...input, size: 640, showLabels: true });
    assert.equal(map.fortniteMapBackgroundStats().misses, 3);
  } finally {
    delete globalThis.document;
  }
});

test("peer interpolation smooths 20Hz positions and resets on respawn", () => {
  const interp = new online.FortnitePeerInterpolator(100);
  interp.push({ x: 0, y: 0, z: 0 }, 0, 1000, { alive: true, round: 1 });
  interp.push({ x: 10, y: 0, z: 0 }, Math.PI / 2, 1050, { alive: true, round: 1 });
  interp.push({ x: 20, y: 0, z: 0 }, Math.PI, 1100, { alive: true, round: 1 });
  // 表示時刻 1075（1175-100）は 1050 と 1100 の中間
  const mid = interp.sample(1175);
  assert.ok(Math.abs(mid.x - 15) < 0.001);
  assert.ok(Math.abs(mid.yaw - (Math.PI * 3) / 4) < 0.001);
  // 死亡でリセット
  interp.push({ x: 20, y: 0, z: 0 }, 0, 1150, { alive: false, round: 1 });
  assert.equal(interp.sample(1200), null);
  // ラウンド切替で古い位置から滑らない
  interp.push({ x: 100, y: 0, z: 100 }, 0, 2000, { alive: true, round: 2 });
  const after = interp.sample(2100);
  assert.equal(after.x, 100);
  // ワープ級の跳びでも補間しない
  interp.push({ x: 500, y: 0, z: 500 }, 0, 2050, { alive: true, round: 2 });
  assert.equal(interp.sample(2150).x, 500);
});

test("spectate target selection cycles and falls through on elimination", () => {
  const allies = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.equal(spectate.pickSpectateTarget(allies, null).id, "a");
  assert.equal(spectate.pickSpectateTarget(allies, "b").id, "b");
  // 選択中の味方が脱落したら次の生存者（先頭）へ
  assert.equal(spectate.pickSpectateTarget([{ id: "a" }, { id: "c" }], "b").id, "a");
  assert.equal(spectate.pickSpectateTarget([], "b"), null);
  // 前後切替と回り込み
  assert.equal(spectate.cycleSpectateId(allies, "a", 1), "b");
  assert.equal(spectate.cycleSpectateId(allies, "c", 1), "a");
  assert.equal(spectate.cycleSpectateId(allies, "a", -1), "c");
  assert.equal(spectate.cycleSpectateId(allies, null, 1), "b");
  assert.equal(spectate.cycleSpectateId([], "a", 1), null);
});
