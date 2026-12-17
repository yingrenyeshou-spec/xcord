// ライブ配信が「他の人に見えない」系の不具合の回帰テスト。
import test from "node:test";
import assert from "node:assert/strict";
import { loadTs } from "./helpers/loadTs.mjs";

const S = loadTs("src/lib/liveStreamState.ts");
const HOST = "u1";

test("開始前の配信でも、OBS入力が居れば live へ昇格する", () => {
  assert.equal(S.shouldPromoteLiveStream("starting", [{ identity: `${HOST}:obs`, tracks: [] }], HOST), true);
});

test("開始前のまま配信者が映像を公開していたら live へ昇格する (PATCH 失敗対策)", () => {
  assert.equal(S.shouldPromoteLiveStream("starting", [{ identity: HOST, tracks: [{}] }], HOST), true);
});

test("配信者が入室しただけで何も公開していないなら昇格しない", () => {
  assert.equal(S.shouldPromoteLiveStream("starting", [{ identity: HOST, tracks: [] }], HOST), false);
  assert.equal(S.shouldPromoteLiveStream("starting", [{ identity: "viewer", tracks: [{}] }], HOST), false);
});

test("starting 以外は昇格判定しない", () => {
  for (const st of ["live", "ended", "scheduled"]) {
    assert.equal(S.shouldPromoteLiveStream(st, [{ identity: `${HOST}:obs`, tracks: [{}] }], HOST), false);
  }
});

test("配信者不在: 猶予を超えて連続して不在のときだけ終了扱いにする", () => {
  const m = new Map();
  const t0 = 1_000_000;
  assert.equal(S.shouldEndHostAbsentStream("s", "live", [], HOST, t0, m), false);
  assert.equal(S.shouldEndHostAbsentStream("s", "live", [], HOST, t0 + 30_000, m), false);
  // 連続して (短い間隔で) 観測し続けた場合
  let ended = false;
  for (let t = 60_000; t <= S.LIVE_HOST_ABSENT_GRACE_MS + 30_000 && !ended; t += 30_000) {
    ended = S.shouldEndHostAbsentStream("s", "live", [], HOST, t0 + t, m);
    if (t < S.LIVE_HOST_ABSENT_GRACE_MS) assert.equal(ended, false, `猶予内 (${t}ms) で終了扱いにした`);
  }
  assert.equal(ended, true);
});

test("配信者不在: 観測が途切れた間に戻っていた可能性があるなら、古い記録で即終了しない", () => {
  const m = new Map();
  const t0 = 5_000_000;
  // 一瞬の切断を 1 回だけ観測 → その後 10 分間だれも一覧を見なかった → 再び一瞬の切断を観測
  assert.equal(S.shouldEndHostAbsentStream("s", "live", [], HOST, t0, m), false);
  assert.equal(S.shouldEndHostAbsentStream("s", "live", [], HOST, t0 + 10 * 60_000, m), false,
    "間に配信者が居たかもしれないのに、一度の切断観測で終了扱いにした");
});

test("配信者不在: 配信者が戻れば記録は消える", () => {
  const m = new Map();
  S.shouldEndHostAbsentStream("s", "live", [], HOST, 1000, m);
  assert.equal(S.shouldEndHostAbsentStream("s", "live", [HOST], HOST, 2000, m), false);
  assert.equal(m.has("s"), false);
});

test("LiveKit 照会失敗 (null) や live 以外では終了判定しない", () => {
  assert.equal(S.shouldEndHostAbsentStream("s", "live", null, HOST, 0, new Map()), false);
  assert.equal(S.shouldEndHostAbsentStream("s", "starting", [], HOST, 0, new Map()), false);
});

test("withTimeout: 固まった照会は時間切れで例外にし、通常は結果を返す", async () => {
  assert.equal(await S.withTimeout(Promise.resolve(7), 50), 7);
  await assert.rejects(S.withTimeout(new Promise(() => {}), 20), /timeout/i);
});
