import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const src = readFileSync(fileURLToPath(new URL("../src/lib/liveCaptionSpeakers.ts", import.meta.url)), "utf8");
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const m = { exports: {} };
new Function("module", "exports", js)(m, m.exports);
const s = m.exports;
const ms = () => 3000;

test("OBS identity maps to host key and shares the host colour", () => {
  assert.equal(s.captionSpeakerKey("u1:obs"), "u1");
  assert.equal(s.captionSpeakerKey("u1"), "u1");
  assert.equal(s.captionSpeakerColor("u1:obs", ["u1", "u2"]).id, s.CAPTION_SPEAKER_COLORS[0].id);
});

test("two speakers get different colours in order", () => {
  const a = s.captionSpeakerColor("u1", ["u1", "u2"]);
  const b = s.captionSpeakerColor("u2", ["u1", "u2"]);
  assert.notEqual(a.text, b.text);
  assert.equal(b.id, s.CAPTION_SPEAKER_COLORS[1].id);
});

test("unknown speaker colour is stable", () => {
  assert.equal(s.captionSpeakerColor("zzz", ["u1"]).id, s.captionSpeakerColor("zzz", ["u1"]).id);
});

test("one speaker's packet never erases the other speaker", () => {
  let st = [];
  st = s.applyCaptionPacket(st, { speakerId: "u1", name: "A", final: "こんにちは", interim: "" }, 1000, ms);
  st = s.applyCaptionPacket(st, { speakerId: "u2", name: "B", final: "", interim: "どうも" }, 1100, ms);
  st = s.applyCaptionPacket(st, { speakerId: "u2", name: "B", final: "どうもです", interim: "" }, 1200, ms);
  const v = s.visibleCaptionSpeakers(st, ["u1", "u2"]);
  assert.deepEqual(v.map((x) => x.id), ["u1", "u2"]);
  assert.equal(v[0].final, "こんにちは");
  assert.equal(v[1].final, "どうもです");
});

test("empty packet clears only that speaker's interim", () => {
  let st = s.applyCaptionPacket([], { speakerId: "u1", name: "A", final: "確定", interim: "途中" }, 0, ms);
  st = s.applyCaptionPacket(st, { speakerId: "u1", name: "A", final: "", interim: "" }, 10, ms);
  assert.equal(st[0].final, "確定");
  assert.equal(st[0].interim, "");
});

test("empty packet for unknown speaker is a no-op (same reference)", () => {
  const st = [];
  assert.equal(s.applyCaptionPacket(st, { speakerId: "u9", name: "", final: "", interim: "" }, 0, ms), st);
});

test("prune drops expired text and speakers, keeps live ones, stable reference when unchanged", () => {
  let st = s.applyCaptionPacket([], { speakerId: "u1", name: "A", final: "あ", interim: "" }, 0, ms);
  st = s.applyCaptionPacket(st, { speakerId: "u2", name: "B", final: "", interim: "い" }, 0, ms);
  assert.equal(s.pruneCaptionSpeakers(st, 1000), st);
  // 確定字幕は 3000ms、途中字幕は CAPTION_INTERIM_MS (3500ms) まで保持する。
  assert.equal(s.pruneCaptionSpeakers(st, 2000), st);
  assert.deepEqual(s.pruneCaptionSpeakers(st, 3200).map((x) => x.id), ["u2"]);
  assert.equal(s.pruneCaptionSpeakers(st, 3600).length, 0);
  assert.equal(s.nextCaptionExpiry(st), 3000);
  assert.equal(s.nextCaptionExpiry([]), null);
});

test("visible list is capped and ordered host-first", () => {
  let st = [];
  ["u4", "u3", "u2", "u1"].forEach((id, i) => {
    st = s.applyCaptionPacket(st, { speakerId: id, name: id, final: "x", interim: "" }, i, ms);
  });
  const v = s.visibleCaptionSpeakers(st, ["u1", "u2", "u3", "u4"], 3);
  assert.equal(v.length, 3);
  assert.deepEqual(v.map((x) => x.id), ["u1", "u2", "u3"]);
});

test("label truncation", () => {
  assert.equal(s.captionSpeakerLabel("  "), "");
  assert.equal(s.captionSpeakerLabel("あいうえおかきくけこさしすせそ", 5), "あいうえ…");
});

// --- callAudioMixer pure helpers ---
const mixSrc = readFileSync(fileURLToPath(new URL("../src/lib/callAudioMixer.ts", import.meta.url)), "utf8");
const mixJs = ts.transpileModule(mixSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const mm = { exports: {} };
new Function("module", "exports", mixJs)(mm, mm.exports);
const mixer = mm.exports;
const fakeStream = (ids, state = "live") => ({ getAudioTracks: () => ids.map((id) => ({ id, readyState: state })) });

test("audio track signature ignores order and ended tracks", () => {
  assert.equal(mixer.audioTrackSignature(fakeStream(["b", "a"])), "a,b");
  assert.equal(mixer.audioTrackSignature(fakeStream(["a"], "ended")), "");
  assert.equal(mixer.audioTrackSignature(null), "");
});

test("mixer volume is clamped", () => {
  assert.equal(mixer.clampMixerVolume(5), 2);
  assert.equal(mixer.clampMixerVolume(-1), 0);
  assert.equal(mixer.clampMixerVolume(NaN), 1);
  assert.equal(mixer.clampMixerVolume(0.5), 0.5);
});

// --- co-host helpers ---
const chSrc = readFileSync(fileURLToPath(new URL("../src/lib/liveCoHosts.ts", import.meta.url)), "utf8");
const chJs = ts.transpileModule(chSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const cm = { exports: {} };
new Function("module", "exports", chJs)(cm, cm.exports);

test("coHost ids: dedupe, drop creator/non-strings, cap at max", () => {
  const out = cm.exports.normalizeCoHostIds(["a", "a", "host", 3, "b", "c", "d", ""], "host");
  assert.deepEqual(out, ["a", "b", "c"]);
  assert.deepEqual(cm.exports.normalizeCoHostIds("x", "host"), []);
  assert.deepEqual(cm.exports.liveSpeakerOrder("host", ["a"]), ["host", "a"]);
  assert.equal(cm.exports.isLiveCoHost(["a"], "a"), true);
  assert.equal(cm.exports.isLiveCoHost(undefined, "a"), false);
});

// --- camera flip helpers ---
const cdSrc = readFileSync(fileURLToPath(new URL("../src/lib/callDevices.ts", import.meta.url)), "utf8");
const cdJs = ts.transpileModule(cdSrc, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const cd = { exports: {} };
new Function("module", "exports", cdJs)(cd, cd.exports);

test("camera facing from label (EN/JP)", () => {
  assert.equal(cd.exports.cameraFacingFromLabel("camera2 0, facing back"), "back");
  assert.equal(cd.exports.cameraFacingFromLabel("camera2 1, facing front"), "front");
  assert.equal(cd.exports.cameraFacingFromLabel("背面カメラ"), "back");
  assert.equal(cd.exports.cameraFacingFromLabel("前面カメラ"), "front");
  assert.equal(cd.exports.cameraFacingFromLabel(""), "unknown");
});

test("next camera flips front<->back, cycles when unknown, null when single", () => {
  const cams = [{ deviceId: "a", label: "Front Camera" }, { deviceId: "b", label: "Back Camera" }];
  assert.equal(cd.exports.nextCameraDeviceId(cams, "a"), "b");
  assert.equal(cd.exports.nextCameraDeviceId(cams, "b"), "a");
  const unk = [{ deviceId: "x" }, { deviceId: "y" }, { deviceId: "z" }];
  assert.equal(cd.exports.nextCameraDeviceId(unk, "y"), "z");
  assert.equal(cd.exports.nextCameraDeviceId(unk, "z"), "x");
  assert.equal(cd.exports.nextCameraDeviceId(unk, null), "y");
  assert.equal(cd.exports.nextCameraDeviceId([{ deviceId: "a" }], "a"), null);
});
