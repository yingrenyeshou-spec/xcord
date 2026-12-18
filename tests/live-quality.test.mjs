import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourcePath = fileURLToPath(new URL("../src/lib/liveQuality.ts", import.meta.url));
const source = readFileSync(sourcePath, "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const moduleRef = { exports: {} };
new Function("module", "exports", compiled)(moduleRef, moduleRef.exports);
const quality = moduleRef.exports;

test("auto quality requests 1080p for fullscreen-height playback", () => {
  assert.deepEqual(quality.autoQualityDimensions(1920, 960, 1), { width: 1920, height: 1080 });
  assert.deepEqual(quality.autoQualityDimensions(1920, 900, 1), { width: 1280, height: 720 });
});

test("auto quality rounds a normal player up to a real simulcast layer", () => {
  assert.deepEqual(quality.autoQualityDimensions(960, 540, 1), { width: 1280, height: 720 });
});

test("auto quality respects high-DPI mobile displays without exceeding 1080p", () => {
  // DPR は帯域節約のため 1.25 倍で頭打ち (以前は最大2倍)。
  assert.deepEqual(quality.autoQualityDimensions(390, 220, 3), { width: 640, height: 360 });
  assert.deepEqual(quality.autoQualityDimensions(1920, 1400, 3), { width: 1920, height: 1080 });
});

test("chooses the nearest available simulcast layer at or below the requested limit", () => {
  assert.equal(quality.nearestLayerHeight(1080, [360, 720, 1080]), 1080);
  assert.equal(quality.nearestLayerHeight(800, [360, 720, 1080]), 720);
  assert.equal(quality.nearestLayerHeight(240, [360, 720, 1080]), 360);
});

test("formats effective resolution and frame rate", () => {
  assert.equal(quality.formatEffectiveQuality(1920, 1080, 59.6), "1080p・60fps");
  assert.equal(quality.formatEffectiveQuality(1280, 720, null), "720p");
});

test("does not advertise a resolution above the known source ceiling", () => {
  assert.equal(quality.isLiveQualityDisabled("1080", 720), true);
  assert.equal(quality.isLiveQualityDisabled("720", 720), false);
  assert.equal(quality.isLiveQualityDisabled("auto", 360), false);
});

test("caps auto quality to 360p on constrained or data-saver connections", () => {
  assert.equal(quality.isConstrainedNetwork({ saveData: true }), true);
  assert.equal(quality.isConstrainedNetwork({ effectiveType: "3g" }), true);
  assert.equal(quality.isConstrainedNetwork({ effectiveType: "4g" }), false);
  assert.equal(quality.isConstrainedNetwork(null), false);
});
