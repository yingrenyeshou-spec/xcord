import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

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
  const load = (name) => name.startsWith(".") ? loadTs(resolve(dirname(file), name + ".ts")) : require(name);
  new Function("exports", "require", "module", outputText)(mod.exports, load, mod);
  return mod.exports;
}
const loadLib = (name) => loadTs(fileURLToPath(new URL(`../src/lib/${name}.ts`, import.meta.url)));
const { FortniteFramePacer } = loadLib("fortniteFramePacer");
const { FortniteOnlineInputBuffer } = loadLib("fortniteOnlineApply");
const { createMatch, stepMatch } = loadLib("fighterEngine");
const online = require("../src/lib/fortniteOnlineServer.js");

for (const [displayRate, cap] of [[60, 30], [60, 60], [144, 60], [165, 120], [60, 120]]) {
  test(`Fortnite frame limiter: ${displayRate}Hz display, ${cap}fps cap`, () => {
    const pacer = new FortniteFramePacer();
    let drawn = 0;
    for (let i = 0; i < displayRate * 5; i++) {
      if (pacer.shouldDraw(1000 + i * 1000 / displayRate, cap)) drawn++;
    }
    assert.equal(drawn, Math.min(displayRate, cap) * 5);
  });
}

test("Fortnite frame limiter recovers after suspension and setting changes", () => {
  const pacer = new FortniteFramePacer();
  assert.equal(pacer.shouldDraw(100, 30), true);
  assert.equal(pacer.shouldDraw(101, 30), false);
  assert.equal(pacer.shouldDraw(10100, 30), true);
  assert.equal(pacer.shouldDraw(10101, 30), false);
  assert.equal(pacer.shouldDraw(10102, 0), true);
  assert.equal(pacer.shouldDraw(10103, 0), true);
  assert.equal(pacer.shouldDraw(10104, 60), true);
  assert.equal(pacer.shouldDraw(10105, 60), false);
});

const local = { moveX: 0, moveZ: 0, yaw: 0, pitch: 0, firing: false, jump: false, sprint: false, reload: false, slot: 0 };
test("Fortnite online client retains reload and newest valid slot until send", () => {
  const buffer = new FortniteOnlineInputBuffer();
  buffer.sample({ ...local, firing: true, reload: true, slot: 1 });
  buffer.sample({ ...local, slot: 2 });
  const packet = buffer.sample({ ...local, yaw: 1, moveX: 0.5, slot: 6 });
  assert.equal(packet.slot, 2);
  assert.equal(packet.reload, true);
  assert.equal(packet.firing, false);
  assert.equal(packet.moveX, 0.5);
  assert.equal(packet.yaw, 1);
  buffer.clear();
  const next = buffer.sample(local);
  assert.equal(next.slot, 0);
  assert.equal(next.reload, false);
});

test("Fortnite online server preserves actions between packets and consumes them once", () => {
  const match = online.createOnlineMatch({ roomId: "test", hostId: "p1", hostName: "P1" });
  online.addGuest(match, "p2", "P2");
  match.phase = "fighting";
  match.lastTickAt = 1000;
  const player = match.fighters[0];
  player.slots[1].ammoInMag -= 1;
  online.applyOnlineInput(match, 0, { ...local, reload: true, slot: 2 });
  online.applyOnlineInput(match, 0, { ...local, yaw: 0.5 });
  online.tickOnlineMatch(match, 1000 + online.TICK_MS);
  assert.equal(player.currentSlot, 1);
  assert.ok(player.reloadingUntil > 0);
  assert.equal(player.yaw, 0.5);
  assert.equal(match.inputs[0].reload, false);
  assert.equal(match.inputs[0].slot, 0);
  player.reloadingUntil = 0;
  online.tickOnlineMatch(match, 1000 + 2 * online.TICK_MS);
  assert.equal(player.reloadingUntil, 0);
});

const idle = { left: false, right: false, jump: false, attack: false, down: false, shield: false };
test("Smash: short jump isn't read until a tick exists and is recorded for replay", () => {
  const m = createMatch({ stageId: "battlefield", matchSeed: 7 });
  m.countdown = 0;
  m.recording = true;
  let pending = true;
  let reads = 0;
  const getInputs = () => {
    reads++;
    const jump = pending;
    pending = false;
    return [{ ...idle, jump }, idle];
  };
  assert.equal(stepMatch(m, 2, getInputs), 0);
  assert.equal(stepMatch(m, 2, getInputs), 0);
  assert.equal(reads, 0);
  assert.equal(m.replayFrames.length, 0);
  assert.equal(stepMatch(m, 5, getInputs), 1);
  assert.equal(reads, 1);
  assert.equal(m.replayFrames[0].a.jump, true);
  assert.equal(m.replayFrames[0].n, 1);
  assert.equal(stepMatch(m, 10, getInputs), 1);
  assert.equal(reads, 2);
  assert.equal(m.replayFrames[1].a.jump, false);
});

test("Smash: lazy inputs produce the same state as replay-style explicit inputs", () => {
  const a = createMatch({ stageId: "battlefield", matchSeed: 7 });
  const b = createMatch({ stageId: "battlefield", matchSeed: 7 });
  a.countdown = b.countdown = 0;
  const inputs = [{ ...idle, right: true }, idle];
  for (const step of [2, 5, 13, 9, 4, 15, 32]) {
    assert.equal(stepMatch(a, step, () => inputs), stepMatch(b, step, inputs));
  }
  assert.deepEqual(a, b);
});
