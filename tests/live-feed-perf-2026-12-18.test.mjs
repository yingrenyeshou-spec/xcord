// 1本目（ライブ配信の重さ＋おすすめ新着順）の回帰テスト。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const F = loadTs("src/lib/feedChronology.ts");
const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("おすすめ順序は反応数ではなく新着順で、同一時刻はID降順", () => {
  const rows = [
    { id: "old-popular", createdAt: "2026-12-18T00:00:00.000Z", reactions: [{ emoji: "❤️", count: 999 }] },
    { id: "same-a", createdAt: "2026-12-18T01:00:00.000Z" },
    { id: "same-z", createdAt: "2026-12-18T01:00:00.000Z" },
    { id: "new", createdAt: "2026-12-18T02:00:00.000Z" },
  ];
  assert.deepEqual(
    F.sortFeedRowsChronologically(rows).map((r) => r.id),
    ["new", "same-z", "same-a", "old-popular"],
  );
});

test("アナウンス先頭表示は1時間以内・最大5件で、除外と可視性を通す", () => {
  const now = Date.parse("2026-12-18T12:00:00.000Z");
  const rows = Array.from({ length: 8 }, (_, i) => ({
    id: `ann-${i}`,
    authorId: i === 7 ? "blocked" : "admin",
    isAnnouncement: true,
    createdAt: new Date(now - i * 60_000).toISOString(),
  }));
  rows.push({ id: "ann-old", authorId: "admin", isAnnouncement: true, createdAt: new Date(now - 61 * 60_000).toISOString() });
  rows.push({ id: "ann-hidden", authorId: "admin", isAnnouncement: true, createdAt: new Date(now).toISOString() });
  rows.push({ id: "ann-private", authorId: "admin", isAnnouncement: true, createdAt: new Date(now).toISOString() });

  const selected = F.selectAnnouncementBoost(rows, now, {
    excludedAuthorIds: new Set(["blocked"]),
    hiddenPostIds: new Set(["ann-hidden"]),
    canView: (row) => row.id !== "ann-private",
  });
  assert.deepEqual(selected.map((r) => r.id), ["ann-0", "ann-1", "ann-2", "ann-3", "ann-4"]);

  const sorted = F.sortFeedRowsChronologically([
    ...selected,
    { id: "newer-post", createdAt: new Date(now + 60_000).toISOString() },
    { id: "ann-5", isAnnouncement: true, createdAt: new Date(now - 5 * 60_000).toISOString() },
  ]);
  assert.deepEqual(sorted.slice(0, 5).map((r) => r.id), selected.map((r) => r.id));
  assert.equal(sorted[5].id, "newer-post");
});

test("投稿・リポスト混在と同一時刻境界でもページングに重複・欠落がない", () => {
  const base = Date.parse("2026-12-18T12:00:00.000Z");
  const all = [];
  for (let i = 0; i < 173; i++) {
    // 境界に同一ミリ秒が集中する形にする。
    const at = new Date(base - Math.floor(i / 17) * 1000).toISOString();
    if (i % 3 === 0) {
      all.push({ id: `post-${String(i).padStart(3, "0")}`, repostId: `repost-${String(900 - i).padStart(3, "0")}`, repostedBy: { id: "u" }, createdAt: at, _sortAt: at });
    } else {
      all.push({ id: `post-${String(i).padStart(3, "0")}`, createdAt: at, _sortAt: at });
    }
  }
  const sorted = F.sortFeedRowsChronologically(all);
  const seen = [];
  let cursorAt = null;
  let cursorIds = null;
  for (let pageNo = 0; pageNo < 10; pageNo++) {
    const rest = cursorAt
      ? sorted.filter((row) => F.isAfterSplitFeedCursor(row, cursorAt, cursorIds))
      : sorted;
    const page = rest.slice(0, 50);
    if (page.length === 0) break;
    seen.push(...page.map((r) => r.repostId || r.id));
    const last = page[page.length - 1];
    cursorAt = last._sortAt || last.createdAt;
    cursorIds = F.feedCursorIdsAt(page, cursorAt);
    const encoded = F.encodeFeedCursorId(cursorIds);
    assert.deepEqual(F.parseFeedCursorIds(encoded), { ...cursorIds, encoded: true });
  }
  assert.equal(seen.length, all.length);
  assert.equal(new Set(seen).size, all.length);
  assert.deepEqual(new Set(seen), new Set(all.map((r) => r.repostId || r.id)));
});

test("おすすめAPIとホームにスコア並べ替えの残骸がない", () => {
  const route = read("src/app/api/posts/route.ts");
  const home = read("src/app/(main)/home/page.tsx");
  assert.doesNotMatch(route, /scoreOf|engagement|freshBonus|ownBonus/);
  assert.doesNotMatch(home, /おすすめはスコア順|おすすめのランキング|重み付きランキング/);
  assert.doesNotMatch(home, /scopeRef\.current === "recommended"\) return list/);
  assert.match(route, /selectAnnouncementBoost/);
  assert.match(home, /sortFeedRowsChronologically/);
});

test("ブラウザ配信はカメラ・画面共有・既定設定とも単一エンコード", () => {
  const client = read("src/components/live/LiveRoomClient.tsx");
  assert.equal((client.match(/simulcast: false/g) || []).length, 3);
  assert.doesNotMatch(client, /simulcast: true|videoSimulcastLayers|screenShareSimulcastLayers/);
});

test("非表示映像は配信者・共同配信者・OBSでも受信停止し、最前面消失時に再開する", () => {
  const client = read("src/components/live/LiveRoomClient.tsx");
  assert.match(client, /if \(!isTopTrack\) \{ pub\.setEnabled\(false\); return; \}/);
  assert.doesNotMatch(client, /!isTopTrack && !\(isHostRef\.current/);
  assert.ok((client.match(/applyQualityToAll\(qualityRef\.current\)/g) || []).length >= 5);
  assert.match(client, /adaptiveStream: \{ pixelDensity: Math\.min\(1\.25/);
  assert.match(client, /dynacast: true/);
});

test("字幕・経過時間・統計・実効画質の更新範囲が親全体から分離されている", () => {
  const client = read("src/components/live/LiveRoomClient.tsx");
  const shared = read("src/components/live/LiveRoomShared.tsx");
  const caption = read("src/components/live/LiveCaptionOverlay.tsx");
  const statsPanel = read("src/components/live/LiveStatsPanel.tsx");

  // 親に残る interval は状態ポーリングと字幕heartbeatだけ。
  assert.equal((client.match(/window\.setInterval/g) || []).length, 2);
  assert.match(caption, /useSyncExternalStore/);
  assert.match(shared, /export function LiveElapsed/);
  assert.match(shared, /export function LiveEffectiveQuality/);
  assert.match(shared, /export function LiveStatsOverlay/);
  assert.match(shared, /document\.hidden \|\| inFlightRef\.current/);
  assert.match(client, /loadInFlightRef/);
  assert.match(client, /loadChatInFlightRef/);
  assert.match(statsPanel, /inFlight\.current/);
  assert.match(statsPanel, /if \(!document\.hidden\) void read\(\)/);
});
