import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import zlib from "node:zlib";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const modules = new Map();
function loadTs(file) {
  if (modules.has(file)) return modules.get(file).exports;
  const mod = { exports: {} };
  modules.set(file, mod);
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: file,
  });
  const load = (name) => name.startsWith(".") || name.startsWith("@/")
    ? loadTs(name.startsWith("@/")
        ? fileURLToPath(new URL(`../src/${name.slice(2)}.ts`, import.meta.url))
        : resolve(dirname(file), name + ".ts"))
    : require(name);
  new Function("exports", "require", "module", outputText)(mod.exports, load, mod);
  return mod.exports;
}
const loadLib = (name) => loadTs(fileURLToPath(new URL(`../src/lib/${name}.ts`, import.meta.url)));
const { createMatch, stepMatch, createFighter } = loadLib("fighterEngine");
const { sparseEncodeFighter, restoreSparseState } = loadLib("fighterSparse");

const templates = new Map();
function template(charId) {
  if (!templates.has(charId)) templates.set(charId, createFighter(0, "", { x: 0, y: 0 }, 1, 3, charId, 0, -1));
  return templates.get(charId);
}
function sparseState(state) {
  return {
    ...state,
    replayFrames: [],
    fighters: state.fighters.map((f) => sparseEncodeFighter(f, template(f.charId))),
  };
}
function roundTrip(state) {
  const wire = JSON.parse(JSON.stringify({ state: sparseState(state), sparse: 1 }));
  return restoreSparseState(wire.state, createFighter);
}
function assertFightersEqual(actual, expected) {
  const exp = JSON.parse(JSON.stringify(expected));
  assert.equal(actual.length, exp.length);
  actual.forEach((f, i) => {
    for (const key of Object.keys(exp[i])) {
      assert.deepEqual(f[key], exp[i][key], `fighter ${i} key ${key}`);
    }
  });
}

test("sparse snapshot round-trips fighters exactly (1v1 fight, items)", () => {
  const s = createMatch({
    stageId: "battlefield",
    players: [{ name: "A", charId: "mario" }, { name: "B", charId: "link" }],
    stocks: 3, itemsOn: true,
  });
  for (let t = 0; t < 3600; t++) {
    stepMatch(s, 1000 / 120, [
      { right: t % 240 < 120, left: t % 240 >= 120, attack: t % 50 < 10, jump: t % 180 === 0 },
      { left: t % 240 < 120, right: t % 240 >= 120, special: t % 90 < 10, shield: t % 300 > 250 },
    ]);
    if (t % 120 === 0) assertFightersEqual(roundTrip(s).fighters, s.fighters);
  }
  assertFightersEqual(roundTrip(s).fighters, s.fighters);
});

test("sparse snapshot round-trips 8-player brawl and stamina/team fields", () => {
  const chars = ["mario", "link", "kirby", "fox", "pikachu", "samus", "yoshi", "dk"];
  const s = createMatch({
    stageId: "battlefield",
    players: chars.map((c, i) => ({ name: "P" + i, charId: c, team: i % 2 })),
    stocks: 3, itemsOn: true, teamMode: true, staminaHp: 150,
  });
  for (let t = 0; t < 2400; t++) {
    stepMatch(s, 1000 / 120, chars.map((_, i) => ({
      right: (t + i * 30) % 240 < 120, left: (t + i * 30) % 240 >= 120,
      attack: t % 40 < 8, special: t % 70 < 8, jump: t % 150 === i,
    })));
  }
  const restored = roundTrip(s);
  assertFightersEqual(restored.fighters, s.fighters);
  assert.equal(restored.fighters[0].hp, s.fighters[0].hp);
  assert.equal(restored.fighters[1].team, s.fighters[1].team);
});

test("sparse snapshot is much smaller than full state", () => {
  const s = createMatch({
    stageId: "battlefield",
    players: [{ name: "A", charId: "mario" }, { name: "B", charId: "link" }],
    stocks: 3,
  });
  for (let t = 0; t < 1200; t++) stepMatch(s, 1000 / 120, [{}, {}]);
  const full = JSON.stringify({ matchId: "x", state: { ...s, replayFrames: [] }, tick: 0, at: 0 });
  const sparse = JSON.stringify({ matchId: "x", state: sparseState(s), tick: 0, at: 0, sparse: 1 });
  assert.ok(sparse.length < full.length * 0.3, `sparse ${sparse.length} vs full ${full.length}`);
  assert.ok(zlib.deflateSync(sparse).length < sparse.length * 0.6);
});
