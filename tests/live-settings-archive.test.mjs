import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourcePath = fileURLToPath(new URL("../src/lib/liveSettings.ts", import.meta.url));
const source = readFileSync(sourcePath, "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const moduleRef = { exports: {} };
new Function("module", "exports", compiled)(moduleRef, moduleRef.exports);
const { parseLiveSettings } = moduleRef.exports;

test("archive recording is enabled by default for new live rooms", () => {
  const parsed = parseLiveSettings({ title: "スマブラ配信" });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.value.archiveEnabled, true);
});

test("streamer can opt out of archive recording before the room starts", () => {
  const parsed = parseLiveSettings({ title: "録画しない配信", archiveEnabled: false });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.value.archiveEnabled, false);
});

test("archive setting only accepts explicit false as opt-out", () => {
  for (const value of [undefined, null, 0, "false", true]) {
    const parsed = parseLiveSettings({ title: "ライブ", archiveEnabled: value });
    assert.equal(parsed.ok, true);
    assert.equal(parsed.value.archiveEnabled, true);
  }
});
