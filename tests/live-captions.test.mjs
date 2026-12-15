import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourcePath = fileURLToPath(new URL("../src/lib/liveCaptions.ts", import.meta.url));
const source = readFileSync(sourcePath, "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
  },
}).outputText;
const moduleRef = { exports: {} };
new Function("module", "exports", compiled)(moduleRef, moduleRef.exports);
const captions = moduleRef.exports;

test("normalizes full-width spaces and repeated whitespace", () => {
  assert.equal(captions.normalizeCaptionRaw("　こんにちは　　世界\n"), "こんにちは 世界");
});

test("corrects common gaming terms without losing the sentence", () => {
  assert.equal(
    captions.cleanCaptionText("てとりすで全消しした", { final: true }),
    "テトリスで全消しした。",
  );
});

test("uses recognized vocabulary when alternatives have close confidence", () => {
  const selected = captions.chooseBestCaptionAlternative([
    { transcript: "てとりす", confidence: 0.62 },
    { transcript: "テトリス", confidence: 0.58 },
  ]);
  assert.equal(selected.transcript, "テトリス");
});

test("filters a one-character false recognition", () => {
  assert.equal(captions.cleanCaptionText("あ", { final: true }), "");
});

test("adds question punctuation to a final question", () => {
  assert.ok(captions.cleanCaptionText("これどうすればいいかな", { final: true }).endsWith("？"));
});

test("removes overlap when recognition restarts", () => {
  assert.equal(
    captions.dedupeCaptionOverlap("今日はテトリスをやります", "テトリスをやります次はスマブラ"),
    "次はスマブラ",
  );
});

test("keeps a stable interim caption when a partial result suddenly shrinks", () => {
  assert.equal(
    captions.stabilizeInterim("今日はテトリスをやります", "今日"),
    "今日はテトリスをやります",
  );
});

test("splits a long caption into at most two readable lines", () => {
  const lines = captions.splitCaptionLines("今日はテトリスをやってからスマブラもやります", 12);
  assert.equal(lines.length, 2);
  assert.ok(lines.every((line) => line.length > 0));
});

test("keeps short captions visible for less time than long captions", () => {
  assert.ok(
    captions.captionDisplayMs("はい") <
      captions.captionDisplayMs("今日はテトリスをやってからスマブラもやります"),
  );
});
