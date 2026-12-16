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

test("contains the full Smash roster and a broad move glossary", () => {
  const stats = captions.getCaptionVocabularyStats();
  assert.ok(stats.fighters >= 85, `expected broad fighter roster, got ${stats.fighters}`);
  assert.ok(stats.specialMoves >= 150, `expected broad move vocabulary, got ${stats.specialMoves}`);
  assert.ok(stats.techTerms >= 100, `expected broad competitive vocabulary, got ${stats.techTerms}`);
  assert.ok(stats.canonicalTerms >= 400, `expected hundreds of known terms, got ${stats.canonicalTerms}`);
  assert.ok(captions.SMASH_FIGHTERS.includes("ソラ"));
  assert.ok(captions.SMASH_FIGHTERS.includes("スティーブ"));
  assert.ok(captions.SMASH_FIGHTERS.includes("アレックス"));
  assert.ok(captions.SMASH_FIGHTERS.includes("ホムラ"));
  assert.ok(captions.SMASH_FIGHTERS.includes("ヒカリ"));
});

test("normalizes Smash fighter and signature-move pronunciations", () => {
  assert.equal(
    captions.applyCaptionDictionary("きゃぷてんふぁるこんのふぁるこんぱんち"),
    "キャプテン・ファルコンのファルコンパンチ",
  );
  assert.equal(
    captions.applyCaptionDictionary("そらでさいそくふうじんけん"),
    "ソラで最速風神拳",
  );
  assert.equal(
    captions.applyCaptionDictionary("みすたーげーむあんどうぉっち"),
    "Mr.ゲーム&ウォッチ",
  );
  assert.equal(captions.applyCaptionDictionary("だーくさむす"), "ダークサムス");
});

test("builds bounded context hints with dynamic streamer and participant names first", () => {
  const hints = captions.buildCaptionRecognitionHints(["ゆうせい", "Yusei", "Xcord"], 260);
  assert.equal(hints[0].phrase, "ゆうせい");
  assert.ok(hints.some((hint) => hint.phrase === "Yusei"));
  assert.ok(hints.some((hint) => hint.phrase === "マリオ"));
  assert.ok(hints.some((hint) => hint.phrase === "ソラ"));
  assert.ok(hints.some((hint) => hint.phrase === "そら"));
  assert.ok(hints.length <= 260);
});

test("normalizes and deduplicates dynamic participant names", () => {
  assert.deepEqual(
    captions.normalizeCaptionNameHints([
      " ゆうせい ",
      "ゆうせい",
      "Yusei",
      "",
      "https://example.com",
      "www.example.com",
      "A\u0001B",
      null,
    ]),
    ["ゆうせい", "Yusei", "AB"],
  );
});

test("prefers a currently relevant username when otherwise similar candidates compete", () => {
  const selected = captions.chooseBestCaptionAlternative(
    [
      { transcript: "ゆうせいさんです", confidence: 0.52 },
      { transcript: "優勢さんです", confidence: 0.62 },
    ],
    "",
    ["ゆうせい"],
  );
  assert.equal(selected.transcript, "ゆうせいさんです");
});


test("does not split ordinary words when adding commas", () => {
  const where = captions.cleanCaptionText("どこから来たのか知りたいです", { final: true });
  assert.ok(where.includes("どこから") && !where.includes("、"), where);
  const nothing = captions.cleanCaptionText("なんでもないよ", { final: true });
  assert.ok(nothing.includes("なんでも") && !nothing.includes("、"), nothing);
});

test("puts the comma after a connective particle, not before it", () => {
  assert.equal(captions.cleanCaptionText("行ったけど勝った", { final: true }), "行ったけど、勝った！");
  assert.equal(captions.cleanCaptionText("楽しみなので早く始めよう", { final: true }), "楽しみなので、早く始めよう。");
});

test("does not break a sentence-final particle off a connective", () => {
  assert.equal(captions.cleanCaptionText("そうなんだけどね", { final: true }), "そうなんだけどね。");
});

test("keeps あと and まず inside words instead of inserting a period", () => {
  assert.equal(captions.cleanCaptionText("ちょっとあとでね", { final: true }), "ちょっとあとでね。");
  assert.equal(captions.cleanCaptionText("まずは見てください", { final: true }), "まずは見てください。");
});

test("still starts a new sentence at a conjunction after a sentence ending", () => {
  assert.equal(
    captions.cleanCaptionText("ありがとうございますそして次はスマブラです", { final: true }),
    "ありがとうございます。そして次はスマブラです。",
  );
});
