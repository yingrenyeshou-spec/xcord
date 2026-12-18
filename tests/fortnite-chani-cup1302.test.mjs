// L-57 Chani Cup（2026-12-18）の回帰テスト。
// 本家確定：12月18日開催、上位入賞で Chani (Dune 3)＋Chani's Crysknife、
// ポイント到達で Determined Chani Spray、タッチ操作限定の Mobile 枠あり。
// 入賞ライン・到達ポイント・地域別時刻は未確認のため xcord ローカル基準
// （上位3位以内／合計100点／12月18日いっぱい）で実装している。
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./helpers/loadTs.mjs";

const compete = loadTs("src/lib/fortniteCompete.ts");
const cosmetics = loadTs("src/lib/fortniteCosmetics.ts");

function withStorage(fn) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  try {
    return fn(store);
  } finally {
    delete globalThis.localStorage;
  }
}

const DURING = new Date("2026-12-18T12:00:00");
const AFTER = new Date("2026-12-19T00:00:01");

test("Chani Cup and Mobile bracket exist on Dec 18 with confirmed rewards", () => {
  const cup = compete.COMPETE_EVENTS.find((e) => e.id === "chani-cup");
  const mobile = compete.COMPETE_EVENTS.find((e) => e.id === "chani-cup-mobile");
  assert.ok(cup);
  assert.ok(mobile);
  assert.equal(mobile.touchOnly, true);
  assert.equal(compete.getCompeteEventStatus(cup, DURING), "live");
  assert.equal(compete.getCompeteEventStatus(cup, AFTER), "ended");
  const grants = cup.rewards.flatMap((r) => r.grants.map((g) => g.cosmeticId));
  assert.deepEqual(grants.sort(), [
    "chani-dune3",
    "pickaxe-chanis-crysknife",
    "spray-determined-chani",
  ]);
  // 報酬コスメはカタログ登録済み・非売品
  const skin = cosmetics.SKINS.find((s) => s.id === "chani-dune3");
  assert.equal(skin.name, "Chani (Dune 3)");
  assert.equal(skin.passOnly, true);
  assert.ok(cosmetics.PICKAXES.some((p) => p.id === "pickaxe-chanis-crysknife" && p.passOnly));
  assert.ok(cosmetics.SPRAYS.some((s) => s.id === "spray-determined-chani" && s.passOnly));
});

test("points reward grants spray at 100 total, once only", () => {
  withStorage(() => {
    assert.equal(compete.registerForCompeteEvent("chani-cup", DURING), true);
    // 1位100点＋生存ボーナスで100点到達
    const rec = compete.recordCompeteMatch(
      "chani-cup",
      { kills: 0, placement: 1, survivalTime: 0, mode: "br", touch: false },
      DURING,
    );
    assert.equal(rec.score, 100);
    const states = compete.getCompeteRewardStates("chani-cup", DURING);
    const points = states.find((s) => s.reward.kind === "points");
    const top = states.find((s) => s.reward.kind === "top");
    assert.equal(points.eligible, true);
    // 上位報酬は終了前は受け取れない
    assert.equal(top.eligible, false);
    assert.deepEqual(compete.claimCompeteRewards("chani-cup", DURING), [
      "Determined Chani スプレー",
    ]);
    assert.equal(cosmetics.isSprayOwned("spray-determined-chani"), true);
    // 二重受け取りなし
    assert.deepEqual(compete.claimCompeteRewards("chani-cup", DURING), []);
  });
});

test("top reward grants outfit and crysknife after the cup ends if in top 3", () => {
  withStorage(() => {
    compete.registerForCompeteEvent("chani-cup", DURING);
    // 高スコア3試合で順位表上位に入る
    for (let i = 0; i < 3; i++) {
      compete.recordCompeteMatch(
        "chani-cup",
        { kills: 20, placement: 1, survivalTime: 300, mode: "br", touch: false },
        DURING,
      );
    }
    const states = compete.getCompeteRewardStates("chani-cup", AFTER);
    const top = states.find((s) => s.reward.kind === "top");
    assert.ok(top.rank !== null && top.rank <= 3, `rank=${top.rank}`);
    assert.equal(top.eligible, true);
    const granted = compete.claimCompeteRewards("chani-cup", AFTER);
    assert.ok(granted.includes("Chani (Dune 3)"));
    assert.ok(granted.includes("Chani's Crysknife"));
    assert.equal(cosmetics.isSkinOwned("chani-dune3"), true);
    assert.equal(cosmetics.isPickaxeOwned("pickaxe-chanis-crysknife"), true);
    assert.deepEqual(compete.claimCompeteRewards("chani-cup", AFTER), []);
  });
});

test("mobile bracket only records touch matches and does not double-record", () => {
  withStorage(() => {
    compete.registerForCompeteEvent("chani-cup", DURING);
    compete.registerForCompeteEvent("chani-cup-mobile", DURING);
    // 非タッチ試合は Mobile 枠に記録されない
    const rejected = compete.recordCompeteMatch(
      "chani-cup-mobile",
      { kills: 1, placement: 10, survivalTime: 120, mode: "br", touch: false },
      DURING,
    );
    assert.equal(rejected.error, "touch-only");
    // タッチ試合は Mobile 枠だけに記録される（通常枠と二重記録しない）
    const recorded = compete.recordMatchToLiveCompeteEvents(
      { kills: 1, placement: 10, survivalTime: 120, mode: "br", touch: true },
      DURING,
    );
    assert.deepEqual(recorded.map((r) => r.eventId), ["chani-cup-mobile"]);
    // 非タッチ試合は通常枠に記録される
    const recorded2 = compete.recordMatchToLiveCompeteEvents(
      { kills: 1, placement: 10, survivalTime: 120, mode: "br", touch: false },
      DURING,
    );
    assert.deepEqual(recorded2.map((r) => r.eventId), ["chani-cup"]);
  });
});
