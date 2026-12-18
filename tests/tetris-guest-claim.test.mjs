// テトリス・ゲスト戦闘力の引き継ぎ (claim) 判定表のテスト (2026-12-18)。
// 対象: src/lib/tetrisGuestClaim.ts の decideTetrisGuestClaim (純関数)。
// API ルート側のトランザクション・条件付き更新はここでは扱わない。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { loadTs } = await import("./helpers/loadTs.mjs");
const { decideTetrisGuestClaim } = loadTs("src/lib/tetrisGuestClaim.ts");

const guest = (overrides = {}) => ({
  rating: 1720,
  wins: 12,
  losses: 8,
  peak: 1800,
  streak: 3,
  bestStreak: 5,
  ...overrides,
});
const account = (overrides = {}) => ({
  wins: 0,
  losses: 0,
  guestClaimedAt: null,
  ...overrides,
});

test("guest row missing or no matches -> no-guest-rating (枠不消費)", () => {
  assert.deepEqual(decideTetrisGuestClaim(null, null), { kind: "no-guest-rating" });
  assert.deepEqual(decideTetrisGuestClaim(undefined, account()), {
    kind: "no-guest-rating",
  });
  assert.deepEqual(
    decideTetrisGuestClaim(guest({ wins: 0, losses: 0 }), account()),
    { kind: "no-guest-rating" },
  );
});

test("no-guest-rating wins over already-claimed (claim 成功後の再送は冪等)", () => {
  // claim 成功でゲスト行は削除されるため、再送はここに落ちて ok:true。
  assert.deepEqual(
    decideTetrisGuestClaim(null, account({ guestClaimedAt: new Date() })),
    { kind: "no-guest-rating" },
  );
});

test("already claimed account -> already-claimed", () => {
  assert.deepEqual(
    decideTetrisGuestClaim(guest(), account({ guestClaimedAt: new Date() })),
    { kind: "already-claimed" },
  );
  // 戦績があっても理由は already-claimed が優先。
  assert.deepEqual(
    decideTetrisGuestClaim(
      guest(),
      account({ wins: 20, losses: 0, guestClaimedAt: "2026-12-18T00:00:00.000Z" }),
    ),
    { kind: "already-claimed" },
  );
});

test("account with existing record -> account-has-rating (枠不消費)", () => {
  assert.deepEqual(decideTetrisGuestClaim(guest(), account({ wins: 1 })), {
    kind: "account-has-rating",
  });
  assert.deepEqual(decideTetrisGuestClaim(guest(), account({ losses: 1 })), {
    kind: "account-has-rating",
  });
});

test("fresh account (no row / zero record) -> claim with guest rating", () => {
  assert.deepEqual(decideTetrisGuestClaim(guest(), null), {
    kind: "claim",
    rating: 1720,
  });
  assert.deepEqual(decideTetrisGuestClaim(guest(), account()), {
    kind: "claim",
    rating: 1720,
  });
  // 負けだけのゲストも引き継げる (wins+losses > 0 が条件)。
  assert.deepEqual(
    decideTetrisGuestClaim(guest({ wins: 0, losses: 3, rating: 1410 }), null),
    { kind: "claim", rating: 1410 },
  );
});

test("standalone origins: 旧・移行先の両方を固定許可する (3箇所同期)", () => {
  const { corsAllowedOrigins, isCorsOriginAllowed } = loadTs(
    "src/lib/tetrisStandaloneAuth.ts",
    {
      "next-auth": { getServerSession: async () => null },
      "next-auth/jwt": { decode: async () => null, encode: async () => "" },
      "./auth": { authOptions: {} },
      "./prisma": { prisma: {} },
    },
  );
  const oldOrigin = "https://tetris-standalone.onrender.com";
  const newOrigin = "https://tetris-standalone-s71a.onrender.com";
  assert.ok(corsAllowedOrigins().includes(oldOrigin));
  assert.ok(corsAllowedOrigins().includes(newOrigin));
  assert.equal(isCorsOriginAllowed(newOrigin), true);
  assert.equal(isCorsOriginAllowed("https://example.com"), false);

  // middleware (プリフライト) と server.js (Socket CORS) も同じ2件を持つ。
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  for (const rel of ["src/middleware.ts", "server.js"]) {
    const source = fs.readFileSync(path.join(repoRoot, rel), "utf8");
    assert.ok(source.includes(oldOrigin), `${rel} missing old origin`);
    assert.ok(source.includes(newOrigin), `${rel} missing new origin`);
  }
  // claim-guest / recover-guest はプリフライト許可パスに入っている。
  const middleware = fs.readFileSync(path.join(repoRoot, "src/middleware.ts"), "utf8");
  assert.ok(middleware.includes('"/api/tetris-standalone/claim-guest"'));
  assert.ok(middleware.includes('"/api/tetris-standalone/recover-guest"'));
});
