import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const shop = loadTs("src/lib/fortniteShop.ts");

test("Dune Wave 2 shop has 8 slots in reported composition", () => {
  const items = shop.getDuneWave2Shop();
  assert.equal(items.length, 8);
  const byKind = {};
  for (const item of items) byKind[item.kind] = (byKind[item.kind] ?? 0) + 1;
  assert.deepEqual(byKind, {
    skin: 2,
    backBling: 2,
    pickaxe: 2,
    emote: 1,
    wrap: 1,
  });
  // slotId は一意
  assert.equal(new Set(items.map((i) => i.slotId)).size, 8);
});

test("Emperor Atreides, Chani and Crysknife names confirmed; prices stay unannounced", () => {
  const items = shop.getDuneWave2Shop();
  const named = items.filter((i) => i.name !== null);
  // L-57（2026-12-18）：Chani (Dune 3) と Chani's Crysknife は Chani Cup
  // 報酬として名前が確定した。価格は依然未発表。
  assert.equal(named.length, 3);
  const bySlot = Object.fromEntries(items.map((i) => [i.slotId, i]));
  assert.equal(bySlot["dune-emperor-atreides"].name, "エンペラー・アトレイデス");
  assert.equal(bySlot["dune-skin-2"].name, "Chani (Dune 3)");
  assert.equal(bySlot["dune-skin-2"].catalogId, "chani-dune3");
  assert.equal(bySlot["dune-pickaxe-1"].name, "Chani's Crysknife");
  assert.equal(bySlot["dune-pickaxe-1"].catalogId, "pickaxe-chanis-crysknife");
  // 価格は公式未発表のため全枠 null（推測で埋めない）。価格が無い間は
  // 名前・カタログが揃った枠も購入できない。
  assert.ok(items.every((i) => i.price === null));
  assert.ok(items.every((i) => !shop.isDuneWave2Purchasable(i)));
});

test("unannounced Dune slots cannot be purchased yet", () => {
  for (const item of shop.getDuneWave2Shop()) {
    assert.equal(shop.isDuneWave2Purchasable(item), false);
    const result = shop.buyDuneWave2ShopItem(item.slotId);
    assert.equal(result.ok, false);
    assert.equal(result.reason, "まだ販売されていません");
  }
  assert.equal(shop.buyDuneWave2ShopItem("dune-unknown").ok, false);
});

test("Dune section is listed in shop sections with 8 offers", () => {
  const sections = shop.getShopSections(new Date("2026-12-17T04:00:00Z"));
  const dune = sections.find((s) => s.id === "dune");
  assert.ok(dune);
  assert.equal(dune.count, 8);
});

test("shop UI renders Dune section as coming soon, not buyable", () => {
  const ui = readFileSync(
    new URL("../src/components/games/FortniteShop.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(ui.includes("getDuneWave2Shop"));
  assert.ok(ui.includes("fortnite-shop-dune-"));
  assert.ok(ui.includes("近日登場"));
  assert.ok(ui.includes("価格未発表"));
});
