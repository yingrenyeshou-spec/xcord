import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const source = readFileSync(fileURLToPath(new URL("../src/lib/liveReconnect.ts", import.meta.url)), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const moduleRef = { exports: {} };
new Function("module", "exports", compiled)(moduleRef, moduleRef.exports);
const m = moduleRef.exports;

test("rejoin delay grows and gives up after the last step", () => {
  assert.equal(m.liveRejoinDelay(0), 1000);
  assert.equal(m.liveRejoinDelay(3), 8000);
  assert.equal(m.liveRejoinDelay(5), 30000);
  assert.equal(m.liveRejoinDelay(6), null);
  assert.equal(m.liveRejoinDelay(-1), null);
  assert.equal(m.liveRejoinDelay(1.5), null);
});

test("auto rejoin only for recoverable disconnect reasons", () => {
  assert.equal(m.shouldAutoRejoin("SERVER_SHUTDOWN"), true);
  assert.equal(m.shouldAutoRejoin("CONNECTION_TIMEOUT"), true);
  assert.equal(m.shouldAutoRejoin(undefined), true);
  for (const r of ["CLIENT_INITIATED", "DUPLICATE_IDENTITY", "PARTICIPANT_REMOVED", "ROOM_DELETED"]) {
    assert.equal(m.shouldAutoRejoin(r), false, r);
  }
});

test("banner text per connection state", () => {
  assert.equal(m.liveConnBanner("ok"), null);
  assert.equal(m.liveConnBanner("reconnecting"), "再接続中…");
  assert.equal(m.liveConnBanner("reconnecting", 2), "再接続中… (2回目)");
  assert.match(m.liveConnBanner("offline"), /オフライン/);
  assert.equal(m.liveConnBanner("lost"), "接続が切れました");
});

test("connection quality notice hides good quality", () => {
  assert.equal(m.connectionQualityNotice("excellent"), null);
  assert.equal(m.connectionQualityNotice("good"), null);
  assert.equal(m.connectionQualityNotice(undefined), null);
  assert.ok(m.connectionQualityNotice("poor"));
  assert.ok(m.connectionQualityNotice("lost"));
});

test("bitrate and packet loss math", () => {
  assert.equal(m.bitrateKbps(0, 250_000, 1000), 2000);
  assert.equal(m.bitrateKbps(500, 100, 1000), null);
  assert.equal(m.bitrateKbps(0, 100, 0), null);
  assert.equal(m.packetLossPercent({ received: 0, lost: 0 }, { received: 95, lost: 5 }), 5);
  assert.equal(m.packetLossPercent({ received: 10, lost: 1 }, { received: 10, lost: 1 }), null);
  assert.equal(m.packetLossPercent({ received: 10, lost: 5 }, { received: 5, lost: 5 }), null);
});
