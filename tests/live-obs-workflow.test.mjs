import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

test("OBS publish action starts the room and the configured browser caption flow together", () => {
  const source = read("../src/components/live/LiveRoomClient.tsx");
  assert.match(source, /async function startObsWithCaptions\(\)[\s\S]*?await join\("obs"\)[\s\S]*?if \(!captioning\) await toggleCaptions\(\)/);
  assert.match(source, /onClick=\{\(\) => void startObsWithCaptions\(\)\}[\s\S]{0,180}OBS配信＋字幕を開始/);
  assert.match(source, /字幕表示\{captionsOn \? "ON" : "OFF"\}/);
});

test("auto live quality uses the actual device pixel ratio instead of forcing 2x", () => {
  const source = read("../src/components/live/LiveRoomClient.tsx");
  assert.match(source, /window\.devicePixelRatio \|\| 1/);
  assert.match(source, /adaptiveStream:\s*\{\s*pixelDensity:\s*window\.devicePixelRatio \|\| 1/);
  assert.doesNotMatch(source, /clientHeight \|\| 720,\s*2,\s*\)\)/);
});

test("live list clock updates are isolated from the full stream list", () => {
  const source = read("../src/components/live/LiveIndex.tsx");
  assert.match(source, /function LiveElapsed\(/);
  assert.match(source, /<LiveElapsed startedAt=\{stream\.startedAt\} \/>/);
  assert.match(source, /if \(refreshInFlightRef\.current\) return;/);
  assert.doesNotMatch(source, /setNow\(Date\.now\(\)\), 1000/);
});

test("OBS dock does not poll or scroll while the browser document is hidden", () => {
  const source = read("../src/components/live/LiveObsDockClient.tsx");
  assert.match(source, /function DockElapsed\(/);
  assert.match(source, /if \(document\.hidden\) return;/);
  assert.match(source, /if \(document\.hidden \|\| pollInFlightRef\.current\) return;/);
  assert.match(source, /document\.addEventListener\("visibilitychange", onVisibility\)/);
  assert.doesNotMatch(source, /setNow\(Date\.now\(\)\), 1000/);
});

test("voice speaking meter uses a low-frequency timer instead of a per-frame loop", () => {
  const source = read("../src/hooks/useVoiceActivity.ts");
  assert.match(source, /setInterval\\(tick, 50\\)/);
  assert.doesNotMatch(source, /requestAnimationFrame\\(tick\\)/);
  assert.match(source, /if \\(document\\.hidden\\)/);
});
