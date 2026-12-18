import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const shop = loadTs("src/lib/fortniteShop.ts");
const cosmetics = loadTs("src/lib/fortniteCosmetics.ts");

// 2026-12-18 12:00 JST = 03:00 UTC（投入直後）
const during = new Date("2026-12-18T03:00:00Z");

test("L-58 Winterfest 2026 shop has 20 slots with confirmed prices", () => {
  const items = shop.getWinterfest2026Shop(during);
  assert.equal(items.length, 20);
  assert.equal(new Set(items.map((i) => i.slotId)).size, 20);
  const byName = new Map(items.map((i) => [i.name, i]));
  assert.equal(byName.get("Tuff & Rudy Bundle").price, 1800);
  assert.equal(byName.get("Tuff & Rudy Bundle").originalPrice, 3400);
  assert.equal(byName.get("Tuff").price, 1200);
  assert.equal(byName.get("Rudy").price, 1200);
  assert.equal(byName.get("Sharpflake").price, 300);
  assert.equal(byName.get("Winterfest Cookie Tin").price, 300);
  assert.equal(byName.get("Winterfest Cookie").price, 500);
  assert.equal(byName.get("Flakey Night").price, 500);
  assert.equal(byName.get("Flakey the Snowbird Bundle").price, 1500);
  assert.equal(byName.get("Flakey the Snowbird").price, 1200);
  assert.equal(byName.get("Guffmas Tree Bundle").price, 1600);
  assert.equal(byName.get("Guffmas Tree").price, 1200);
  assert.equal(byName.get("Winterfest Bushranger").price, 800);
  assert.equal(byName.get("Elf on the Shelf").price, 1200);
  assert.equal(byName.get("ELFCALIBUR").price, 800);
  // 開始前は空、12月21日9:00 JST 以降は12月20日組が消える
  assert.equal(shop.getWinterfest2026Shop(new Date("2026-12-17T03:00:00Z")).length, 0);
  const after20 = shop.getWinterfest2026Shop(new Date("2026-12-21T01:00:00Z"));
  assert.ok(after20.every((i) => i.saleEndLabel === "12月25日9:00まで"));
  assert.equal(after20.length, 9);
  assert.equal(shop.getWinterfest2026Shop(new Date("2026-12-25T01:00:00Z")).length, 0);
});

test("L-58 wraps and wrap bundles are display-only, others purchasable", () => {
  const items = shop.getWinterfest2026Shop(during);
  for (const item of items) {
    const expected = item.kind !== "wrap" && item.kind !== "bundle";
    assert.equal(shop.isWinterfest2026ShopPurchasable(item, during), expected, item.slotId);
  }
  // 購入不可枠は買えず、理由が返る
  const wrap = shop.buyWinterfest2026ShopItem("wf2026-flakey-night-wrap", during.getTime());
  assert.equal(wrap.ok, false);
  const bundle = shop.buyWinterfest2026ShopItem("wf2026-tuff-rudy-bundle", during.getTime());
  assert.equal(bundle.ok, false);
});

test("L-58 catalog registration exists for purchasable slots", () => {
  const items = shop.getWinterfest2026Shop(during);
  for (const item of items.filter((i) => i.catalogId !== null)) {
    const exists =
      cosmetics.SKINS.some((s) => s.id === item.catalogId) ||
      cosmetics.SIDEKICKS.some((s) => s.id === item.catalogId) ||
      cosmetics.PICKAXES.some((s) => s.id === item.catalogId) ||
      cosmetics.BACK_BLINGS.some((s) => s.id === item.catalogId);
    assert.ok(exists, `${item.slotId} -> ${item.catalogId}`);
    if (item.includedBackBlingId) {
      assert.ok(
        cosmetics.BACK_BLINGS.some((s) => s.id === item.includedBackBlingId),
        item.includedBackBlingId,
      );
    }
  }
});

test("L-58 shop UI renders Winterfest 2026 section", () => {
  const ui = readFileSync(
    new URL("../src/components/games/FortniteShop.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(ui.includes("getWinterfest2026Shop"));
  assert.ok(ui.includes("fortnite-shop-winterfest2026-"));
  assert.ok(ui.includes("Winterfest 2026 新規枠"));
});
