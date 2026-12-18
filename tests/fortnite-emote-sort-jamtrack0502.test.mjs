import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const emotes = loadTs("src/lib/fortniteEmotes.ts");
const jam = loadTs("src/lib/fortniteJamTracks.ts");

test("E-44 sort options: custom/name/rarity/latest, invalid falls back to custom", () => {
  assert.deepEqual(
    emotes.EMOTE_WHEEL_SORT_OPTIONS.map((o) => o.id),
    ["custom", "name", "rarity", "latest"],
  );
  assert.equal(emotes.normalizeEmoteWheelSort("name"), "name");
  assert.equal(emotes.normalizeEmoteWheelSort("series"), "custom");
  assert.equal(emotes.normalizeEmoteWheelSort(undefined), "custom");
  assert.equal(emotes.normalizeEmoteWheelSort(42), "custom");
});

test("E-44 sortEmoteIds: custom keeps order, rarity high first, latest newest first", () => {
  const ids = ["wave", "robot", "cheer", "taunt"];
  // wave=common, robot=epic, cheer=uncommon, taunt=epic
  assert.deepEqual(emotes.sortEmoteIds(ids, "custom"), ids);
  assert.deepEqual(emotes.sortEmoteIds(ids, "rarity"), [
    "robot",
    "taunt",
    "cheer",
    "wave",
  ]);
  const owned = ["wave", "cheer", "robot"];
  assert.deepEqual(emotes.sortEmoteIds(ids, "latest", owned), [
    "robot",
    "cheer",
    "wave",
    "taunt", // 未所持は最後
  ]);
  // 元の配列を変えない
  assert.deepEqual(ids, ["wave", "robot", "cheer", "taunt"]);
});

test("E-44 sortEmoteIds: name sort is stable and covers every id", () => {
  const ids = emotes.EMOTES.map((e) => e.id);
  const sorted = emotes.sortEmoteIds(ids, "name", ids);
  assert.equal(sorted.length, ids.length);
  assert.deepEqual([...sorted].sort(), [...ids].sort());
  const names = sorted.map((id) => emotes.getEmoteById(id).name);
  const expected = [...names].sort((a, b) => a.localeCompare(b, "ja"));
  assert.deepEqual(names, expected);
});

test("E-44 favorite wheel page applies the sort setting", () => {
  const src = readFileSync(
    new URL("../src/lib/fortniteEmotes.ts", import.meta.url),
    "utf8",
  );
  assert.ok(src.includes("getSortedFavoriteEmoteIds()"));
  const locker = readFileSync(
    new URL("../src/components/games/FortniteLocker.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(locker.includes("fortnite-emote-sort-"));
  assert.ok(locker.includes("setEmoteWheelSort(opt.id)"));
});

test("N-44/N-45 jam tracks: 3 shop tracks 500 V-coins, no audio = not purchasable", () => {
  const shop = jam.getJamTrackShopItems(new Date("2026-12-18T00:00:00+09:00"));
  assert.deepEqual(
    shop.map((t) => t.name),
    ["Naughty List", "Milk N Cookies", "ACELERADA"],
  );
  assert.ok(shop.every((t) => t.price === 500));
  assert.ok(shop.every((t) => t.audioUrl === null));
  assert.ok(shop.every((t) => jam.isJamTrackPurchasable(t) === false));
  // Naughty List／Milk N Cookies は12月24日まで。
  assert.deepEqual(
    shop.slice(0, 2).map((t) => t.shopUntil),
    ["2026-12-24", "2026-12-24"],
  );
});

test("N-45 ACELERADA: listed Dec 18, artist confirmed, end date unconfirmed (null)", () => {
  const t = jam.getJamTrackById("acelerada");
  assert.ok(t);
  assert.equal(t.artist, "sma$her & MXZI");
  assert.equal(t.price, 500);
  assert.equal(t.shopFrom, "2026-12-18");
  // 正確な掲載終了日は未確認。推測で埋めず null のまま。
  assert.equal(t.shopUntil, null);
  assert.equal(t.audioUrl, null);
  assert.equal(jam.isJamTrackPurchasable(t), false);
  // 12月17日時点ではまだ並ばない。
  const before = jam.getJamTrackShopItems(new Date("2026-12-17T12:00:00+09:00"));
  assert.ok(!before.some((x) => x.id === "acelerada"));
});

test("N-44 jam track shop window: Dec 17-24 JST for the Winterfest pair", () => {
  assert.equal(
    jam.getJamTrackShopItems(new Date("2026-12-16T23:59:00+09:00")).length,
    0,
  );
  assert.equal(
    jam.getJamTrackShopItems(new Date("2026-12-24T23:59:00+09:00")).length,
    3,
  );
  // 12月25日以降は Winterfest 2曲が消え、終了日未確認の ACELERADA だけ残る。
  assert.deepEqual(
    jam
      .getJamTrackShopItems(new Date("2026-12-25T00:00:00+09:00"))
      .map((t) => t.id),
    ["acelerada"],
  );
});

test("N-44 Deck The Wall registered as present reward, not in shop, artist unconfirmed", () => {
  const deck = jam.getJamTrackById("deck-the-wall");
  assert.ok(deck);
  assert.equal(deck.price, null);
  assert.equal(deck.artist, null);
  assert.equal(deck.audioUrl, null);
  const shop = jam.getJamTrackShopItems(new Date("2026-12-20T12:00:00+09:00"));
  assert.ok(!shop.some((t) => t.id === "deck-the-wall"));
  // 音源が入れば購入可能になる関門の確認
  assert.equal(
    jam.isJamTrackPurchasable({ ...deck, price: 500, audioUrl: "/x.mp3" }),
    true,
  );
});
