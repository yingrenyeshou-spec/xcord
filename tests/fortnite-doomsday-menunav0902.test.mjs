import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const shop = loadTs("src/lib/fortniteShop.ts");
const nav = loadTs("src/lib/fortniteMenuNav.ts");

test("L-54 Doomsday shop: 7 items + bundle, prices confirmed, purchasable", () => {
  const items = shop.getDoomsdayShop();
  assert.equal(items.length, 7);
  const skins = items.filter((i) => i.kind === "skin");
  assert.deepEqual(
    skins.map((i) => i.name),
    ["Doctor Doom (Avengers: Doomsday)", "Cyclops (Avengers: Doomsday)"],
  );
  assert.ok(skins.every((i) => i.price === 1500 && i.includedBackBlingId));
  // 単品合計は5,200（アウトフィット1,500にバックブリング300が付属するため、
  // 本家の「単品合計4,600」は付属分を二重に数えない計算）
  assert.equal(items.reduce((sum, i) => sum + i.price, 0), 5200);
  assert.equal(shop.DOOMSDAY_BUNDLE.price, 2400);
  assert.equal(shop.DOOMSDAY_BUNDLE.originalPrice, 4600);
  const during = new Date("2026-12-18T04:00:00Z");
  assert.ok(items.every((i) => shop.isDoomsdayShopPurchasable(i, during) === true));
  // 販売終了（2027-01-02 00:00 UTC）後は買えない
  const after = new Date("2027-01-02T00:00:01Z");
  assert.ok(items.every((i) => shop.isDoomsdayShopPurchasable(i, after) === false));
  const sections = shop.getShopSections(during);
  const section = sections.find((s) => s.id === "doomsday");
  assert.ok(section);
  assert.equal(section.count, 8);
});

test("L-54 shop UI renders Doomsday section with buy buttons", () => {
  const ui = readFileSync(
    new URL("../src/components/games/FortniteShop.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(ui.includes("getDoomsdayShop"));
  assert.ok(ui.includes("fortnite-shop-doomsday-"));
  assert.ok(ui.includes("Avengers: Doomsday"));
});

test("L-55 menu nav direction: D-pad first, then left stick dominant axis", () => {
  const none = { buttons: [], axes: [0, 0] };
  assert.equal(nav.menuNavDirFromPad(none), null);
  const dpad = { buttons: [], axes: [0, 0] };
  dpad.buttons[15] = true;
  assert.equal(nav.menuNavDirFromPad(dpad), "right");
  // D-pad がスティックより優先
  assert.equal(nav.menuNavDirFromPad({ buttons: dpad.buttons, axes: [0, 1] }), "right");
  assert.equal(nav.menuNavDirFromPad({ buttons: [], axes: [0.9, 0.2] }), "right");
  assert.equal(nav.menuNavDirFromPad({ buttons: [], axes: [-0.9, 0.2] }), "left");
  assert.equal(nav.menuNavDirFromPad({ buttons: [], axes: [0.2, -0.9] }), "up");
  assert.equal(nav.menuNavDirFromPad({ buttons: [], axes: [0.2, 0.9] }), "down");
  // デッドゾーン内は無入力
  assert.equal(nav.menuNavDirFromPad({ buttons: [], axes: [0.4, -0.4] }), null);
});

test("L-55 spatial pick chooses nearest in direction, -1 when none", () => {
  // 2x2 グリッド
  const rects = [
    { left: 0, top: 0, width: 100, height: 50 },
    { left: 120, top: 0, width: 100, height: 50 },
    { left: 0, top: 70, width: 100, height: 50 },
    { left: 120, top: 70, width: 100, height: 50 },
  ];
  assert.equal(nav.pickMenuNavTarget(rects, 0, "right"), 1);
  assert.equal(nav.pickMenuNavTarget(rects, 0, "down"), 2);
  assert.equal(nav.pickMenuNavTarget(rects, 3, "left"), 2);
  assert.equal(nav.pickMenuNavTarget(rects, 3, "up"), 1);
  assert.equal(nav.pickMenuNavTarget(rects, 1, "right"), -1);
  assert.equal(nav.pickMenuNavTarget(rects, 0, "up"), -1);
  assert.equal(nav.pickMenuNavTarget([], 0, "down"), -1);
});

test("L-55 direction repeat: immediate, then delay, then interval", () => {
  const state = { dir: null, sinceMs: 0, lastMoveMs: 0 };
  assert.equal(nav.shouldMenuNavMove(state, "down", 1000), true);
  assert.equal(nav.shouldMenuNavMove(state, "down", 1100), false);
  assert.equal(nav.shouldMenuNavMove(state, "down", 1399), false);
  assert.equal(nav.shouldMenuNavMove(state, "down", 1400), true);
  assert.equal(nav.shouldMenuNavMove(state, "down", 1450), false);
  assert.equal(nav.shouldMenuNavMove(state, "down", 1530), true);
  // 方向が変われば即移動、離せばリセット
  assert.equal(nav.shouldMenuNavMove(state, "right", 1540), true);
  assert.equal(nav.shouldMenuNavMove(state, null, 1550), false);
  assert.equal(state.dir, null);
  assert.equal(nav.shouldMenuNavMove(state, "right", 1560), true);
});

test("L-55 lobby wires pad menu nav (LB/RB tabs, B back, hold-to-buy)", () => {
  const lobby = readFileSync(
    new URL("../src/components/games/FortniteLobby.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(lobby.includes("useFortniteMenuNav(lobbyRef"));
  assert.ok(lobby.includes("onTabPrev"));
  assert.ok(lobby.includes("onTabNext"));
  assert.ok(lobby.includes("onBack"));
  const hook = readFileSync(
    new URL("../src/components/games/useFortniteMenuNav.ts", import.meta.url),
    "utf8",
  );
  assert.ok(hook.includes("getGamepads"));
  assert.ok(hook.includes("data-hold-to-buy") || hook.includes("holdToBuy"));
  const shopUi = readFileSync(
    new URL("../src/components/games/FortniteShop.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(shopUi.includes('data-hold-to-buy="true"'));
});
