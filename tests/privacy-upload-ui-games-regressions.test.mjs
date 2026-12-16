import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

test("scheduled close-friends delivery uses the shared private-account audience resolver", () => {
  const source = read("../src/app/api/internal/scheduled-posts/route.ts");
  assert.match(source, /import \{ postAudienceUserIds,/);
  assert.match(source, /postAudienceUserIds\(sp\.authorId,\s*"close"\)/);
  assert.match(source, /pushPostToUsers\([\s\S]{0,500}targets,[\s\S]{0,100}allowPrivateAuthor: true/);
  assert.doesNotMatch(source, /sp\.visibility === "close"[\s\S]{0,900}prisma\.closeFriend/);
});

test("reply edit reads parent visibility even when the parent is soft-deleted", () => {
  const source = read("../src/app/api/posts/[id]/route.ts");
  const visibilityOffset = source.indexOf("let visibility: PostVisibility");
  const clampStart = source.indexOf("if (post.parentId)", visibilityOffset);
  const clampEnd = source.indexOf("// 11:41 #4", clampStart);
  assert.ok(visibilityOffset >= 0 && clampStart > visibilityOffset && clampEnd > clampStart);
  const clampBlock = source.slice(clampStart, clampEnd);
  assert.match(clampBlock, /prisma\.post\.findFirst\(\{[\s\S]*?where:\s*\{\s*id:\s*post\.parentId,[\s\S]*?deletedAt:\s*\{\s*not:\s*null\s*\}/);
  assert.match(clampBlock, /select:\s*\{\s*visibility:\s*true\s*\}/);
  assert.doesNotMatch(clampBlock, /prisma\.post\.findUnique/);
});

test("compose modal refuses to close while sending or uploading", () => {
  const modal = read("../src/components/ComposePostModal.tsx");
  const composer = read("../src/components/PostComposer.tsx");
  assert.match(modal, /if \(composerBusyRef\.current\)/);
  assert.match(modal, /disabled=\{composerBusy\}/);
  assert.match(composer, /onBusyChange\?\.\(true\)/);
  assert.match(composer, /sendLockRef\.current \|\| uploadingCountRef\.current > 0/);
});

test("post edit and quote image upload use functional React state setters", () => {
  const source = read("../src/components/PostCard.tsx");
  assert.match(source, /images=\{editImages\}[\s\S]{0,120}setImages=\{\(updater\)\s*=>\s*\{[\s\S]{0,500}editStateRef\.current\.images/);
  assert.match(source, /images=\{quoteImages\}[\s\S]{0,120}setImages=\{\(updater\)\s*=>\s*\{[\s\S]{0,350}quoteStateRef\.current\.images/);
  assert.match(source, /setEditMeta\(\(prev\) =>/);
  assert.match(source, /setQuoteMeta\(\(prev\) =>/);
  assert.doesNotMatch(source, /\(updater as \(prev: string\[\]\) => string\[\]\)\(editImages\)/);
  assert.doesNotMatch(source, /\(updater as \(prev: string\[\]\) => string\[\]\)\(quoteImages\)/);
});

test("mobile Studio action participates in the tab row without absolute overlap", () => {
  const source = read("../src/app/(main)/home/page.tsx");
  const studio = source.slice(source.indexOf('href="/studio"') - 100, source.indexOf('href="/studio"') + 500);
  assert.match(studio, /min-w-\[44px\]/);
  assert.doesNotMatch(studio, /absolute right-12/);
});

test("clicker number formatting falls back to exponent notation beyond Td", () => {
  const source = read("../src/components/games/ClickerGame.tsx");
  const match = source.match(/export function formatNumber\(n: number\): string \{[\s\S]*?\n\}/);
  assert.ok(match, "formatNumber function is present");
  const compiled = ts.transpileModule(match[0], {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const moduleRef = { exports: {} };
  new Function("module", "exports", compiled)(moduleRef, moduleRef.exports);
  const formatNumber = moduleRef.exports.formatNumber;
  assert.equal(formatNumber(1e42), "1.00Td");
  assert.equal(formatNumber(5e46), "5.00e+46");
  assert.equal(formatNumber(1e60), "1.00e+60");
});

test("clicker save parser does not truncate coins at the old display-unit ceiling", () => {
  const source = read("../src/lib/clickerSave.ts");
  assert.match(source, /base\.coins = Math\.min\(num\(p\.coins\), 1e100\)/);
  assert.doesNotMatch(source, /base\.coins = Math\.min\(num\(p\.coins\), 1e42\)/);
});
