import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const shop = loadTs("src/lib/fortniteShop.ts");
const cosmetics = loadTs("src/lib/fortniteCosmetics.ts");

test("L-56 vehicle bundles: prices/dates confirmed, purchase held (no vehicle kind)", () => {
  const during = new Date("2026-12-18T04:00:00Z");
  const items = shop.getVehicleShop(during);
  assert.equal(items.length, 2);
  const mcqueen = items.find((i) => i.slotId.includes("mcqueen"));
  assert.equal(mcqueen.price, 2700);
  assert.equal(mcqueen.saleEndMs, Date.UTC(2027, 0, 1, 0, 0, 0));
  const ford = items.find((i) => i.slotId.includes("ford"));
  assert.equal(ford.price, 2200);
  // 車コスメ種別が無い間は売らない（使えない品は売らない）
  assert.ok(items.every((i) => shop.isVehicleShopPurchasable(i) === false));
  // Ford は12月27日以降、McQueen は1月1日以降に欄から消える
  assert.equal(shop.getVehicleShop(new Date("2026-12-28T00:00:00Z")).length, 1);
  assert.equal(shop.getVehicleShop(new Date("2027-01-02T00:00:00Z")).length, 0);
  const sections = shop.getShopSections(during);
  assert.equal(sections.find((s) => s.id === "vehicle").count, 2);
});

test("L-54 catalog entries exist with sale end; back bling is a shop kind", () => {
  assert.equal(cosmetics.getSkinById("doctor-doom-doomsday").price, 1500);
  assert.equal(cosmetics.getSkinById("cyclops-doomsday").limitedUntil, Date.UTC(2027, 0, 2));
  assert.equal(cosmetics.getBackBlingById("backbling-doctor-dooms-book-of-spells").price, 300);
  assert.equal(cosmetics.isBackBlingPurchasable("backbling-scorched-sentinel-head", new Date("2026-12-18T00:00:00Z")), true);
  assert.equal(cosmetics.isBackBlingPurchasable("backbling-scorched-sentinel-head", new Date("2027-01-03T00:00:00Z")), false);
  assert.equal(shop.getCosmeticDef("backBling", "backbling-doctor-dooms-book-of-spells").price, 300);
  assert.equal(shop.SHOP_KIND_LABELS.backBling, "バックブリング");
});

test("L-54/L-56 shop UI wires doomsday buy + vehicle section", () => {
  const ui = readFileSync(
    new URL("../src/components/games/FortniteShop.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(ui.includes("buyDoomsdayShopItem"));
  assert.ok(ui.includes("buyDoomsdayBundle"));
  assert.ok(ui.includes("fortnite-shop-vehicle-"));
  assert.ok(ui.includes("Lightning McQueen"));
});
