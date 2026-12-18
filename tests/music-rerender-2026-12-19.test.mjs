import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const page = read("../src/app/(main)/music/page.tsx");
const mini = read("../src/components/GlobalMusicMiniPlayer.tsx");
const progress = read("../src/components/MusicProgress.tsx");
const lyricsFloat = read("../src/components/LyricsFloat.tsx");

test("/music: 進捗・時刻をページ全体の state に持たない (2Hz 全体再描画の隔離)", () => {
  assert.ok(!page.includes("setProgress("), "page must not set progress state");
  assert.ok(!page.includes("setTimes("), "page must not set times state");
  assert.ok(page.includes("<MusicProgressBar"), "progress bar child is used");
  assert.ok(page.includes("<MusicTimeLabel"), "time label child is used");
  assert.ok(page.includes("<LyricsFloatLive"), "lyrics position is isolated in child");
});

test("/music: 閉じた子 (歌詞・NowPlaying・MV) はマウントしない", () => {
  assert.ok(page.includes("{lyricsFloatOpen && ("));
  assert.ok(page.includes("{nowPlayingOpen && ("));
  assert.ok(page.includes("{mvSong && ("));
});

test("ミニプレイヤー: 同値ガードで進捗イベントの全体再描画を止める", () => {
  assert.ok(mini.includes("samePlayerState(prev, st) ? prev : st"));
  assert.ok(!mini.includes("setProgress("));
  assert.ok(mini.includes("<MusicProgressBar"));
  assert.ok(mini.includes("<MusicTimeLabel"));
  assert.ok(mini.includes("<MiniMediaSession"), "media session position isolated");
});

test("ミニプレイヤー: 閉じた子はマウントせず、MV は遅延読み込み", () => {
  assert.ok(mini.includes('pathname !== "/music" && lyricsOpen && ('));
  assert.ok(mini.includes("{nowPlayingOpen && ("));
  assert.ok(mini.includes("{mvSong && ("));
  assert.ok(mini.includes('dynamic(() => import("@/components/MvPlayer")'));
  assert.ok(!mini.includes('from "@/components/MvShelf"'), "mv list must not pull MvPlayer statically");
});

test("進捗の子: 自己購読＋同値ガード", () => {
  assert.ok(progress.includes("subscribeIllitPlayerProgress"));
  assert.ok(progress.includes("prev === next ? prev : next"));
  assert.ok(lyricsFloat.includes("LyricsFloatLive"));
  assert.ok(lyricsFloat.includes("subscribeIllitPlayerProgress"));
});

test("壊してはいけない条件: ダッキング・歌詞開閉の保存が残っている", () => {
  assert.ok(mini.includes("DUCK_FACTOR = 0.35"));
  assert.ok(mini.includes("saveLyricsFloatOpen(true)"));
  assert.ok(page.includes("saveLyricsFloatOpen(next)"));
});
