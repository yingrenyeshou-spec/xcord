import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

async function load(path) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
}

test("曲の絞り込み: 長さの境界と組み合わせ", async () => {
  const { EMPTY_MUSIC_FILTERS: E, matchesMusicFilters: m } = await load("../src/lib/musicFilters.ts");
  const ctx = { hasMv: (id) => id === "a", rhythmIds: new Set(["a"]), playCount: (id) => (id === "a" ? 2 : 0) };
  const song = (id, durationSec, year = 2024) => ({ id, durationSec, year });
  assert.equal(m(song("a", 180), { ...E, length: "short" }, ctx), false);
  assert.equal(m(song("a", 180), { ...E, length: "mid" }, ctx), true);
  assert.equal(m(song("a", 240), { ...E, length: "long" }, ctx), false);
  assert.equal(m(song("a"), { ...E, length: "mid" }, ctx), false);
  assert.equal(m(song("a", 200), { ...E, mv: true, rhythm: true, year: 2024 }, ctx), true);
  assert.equal(m(song("a", 200), { ...E, unplayed: true }, ctx), false);
  assert.equal(m(song("b", 200), { ...E, unplayed: true }, ctx), true);
});

test("Wiki の履歴は重複せず上限を守る", async () => {
  const { pushWikiEntry, wikiReadMinutes } = await load("../src/lib/wikiLocal.ts");
  const e = (slug) => ({ slug, title: slug });
  assert.deepEqual(pushWikiEntry([e("a"), e("b")], e("b"), 2), [e("b"), e("a")]);
  assert.deepEqual(pushWikiEntry([e("a"), e("b")], e("c"), 2), [e("c"), e("a")]);
  assert.equal(wikiReadMinutes(0), 1);
  assert.equal(wikiReadMinutes(501), 2);
});

test("トーナメント一覧の検索・状態・並び替え", async () => {
  const { selectTournaments } = await load("../src/lib/tournamentList.ts");
  const list = [
    { id: "1", title: "ABC杯", status: "finished", createdAt: "2026-03", candidateCount: 9 },
    { id: "2", title: "春", status: "running", createdAt: "2026-01", candidateCount: 1 },
  ];
  const ids = (o) => selectTournaments(list, { query: "", status: "all", sort: "active", ...o }).map((t) => t.id);
  assert.deepEqual(ids({}), ["2", "1"]);
  assert.deepEqual(ids({ sort: "new" }), ["1", "2"]);
  assert.deepEqual(ids({ sort: "candidates" }), ["1", "2"]);
  assert.deepEqual(ids({ query: "ａｂｃ" }), ["1"]);
  assert.deepEqual(ids({ status: "running" }), ["2"]);
});
