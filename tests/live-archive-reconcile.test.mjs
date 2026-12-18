import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

test("archive reconciliation runs on the server and is exposed as an internal endpoint", () => {
  const server = read("../server.js");
  const route = read("../src/app/api/internal/live-archives-reconcile/route.ts");
  const archive = read("../src/lib/liveArchive.ts");
  assert.match(server, /scheduleLiveArchiveReconcile\(\);/);
  assert.match(server, /\/api\/internal\/live-archives-reconcile/);
  assert.match(route, /secretsEqual\(provided, expected\)/);
  assert.match(route, /reconcileLiveArchives/);
  assert.match(archive, /export async function reconcileLiveArchives/);
  assert.match(archive, /classifyLiveArchiveEgress/);
});

test("archive playback supports download and archive list includes live recordings", () => {
  const playback = read("../src/app/api/live/rooms/[id]/archive/route.ts");
  const list = read("../src/app/api/live/archives/route.ts");
  const ui = read("../src/components/live/LiveArchives.tsx");
  assert.match(playback, /searchParams\.get\("download"\)/);
  assert.match(playback, /attachment; filename=/);
  assert.match(list, /status: \{ in: \["live", "ended"\] \}/);
  assert.match(ui, /download=1/);
  assert.match(ui, /storageConfigured/);
  assert.match(ui, /LIVE_ARCHIVE_S3_BUCKET/);
});

test("archive setup docs describe the storage path, metadata and recovery", () => {
  const docs = read("../docs/LIVE_ARCHIVES_SETUP.md");
  assert.match(docs, /live-archives\/<creatorId>\/<streamId>\//);
  assert.match(docs, /archiveObjectKey/);
  assert.match(docs, /reconcile|照合/);
  assert.match(docs, /ダウンロード/);
});

test("OBS ingress defaults to the lighter balanced preset while keeping high available", () => {
  const server = read("../src/lib/liveKitServer.ts");
  const client = read("../src/components/live/LiveRoomClient.tsx");
  assert.match(server, /DEFAULT_OBS_QUALITY_PRESET: ObsQualityPreset = "balanced"/);
  assert.match(client, /useState<"high" \| "balanced" \| "light">\("balanced"\)/);
  assert.match(server, /width: 1920, height: 1080, bitrate: 8_000_000/);
});
