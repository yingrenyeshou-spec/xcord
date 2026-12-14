// ファイター フレーム manifest 一括インデックス (2026-12-14 試合前ロード短縮)。
//
// 従来は VS画面のゲートで技ごとに manifest.json を読んでいた
// (2人で約110〜126リクエスト・1.7〜1.9MB。manifest は整形済み JSON で
// source/src/t 等の制作メモまで含むため大きい)。描画とゲートが実際に
// 使うのは file / f / feet_offset_y / bbox / canvas / cycle だけなので、
// サーバー側で public/fighter-frames/<char>/*/manifest.json を読み、
// その項目だけを配列化して 1 リクエストで返す (2人分で raw 約0.3MB・
// gzip 約0.06MB)。クライアント (fighterFrameLoader) はこれで manifest
// キャッシュを種付けし、技ごとの manifest fetch と 404 を無くす。
// API が失敗した場合はクライアントが従来の技ごと取得へ戻るため、
// このルートが無くても試合は始まる (後方互換)。
//
// フレーム素材はデプロイでしか変わらないため、キャラ単位でプロセス内
// キャッシュする (デプロイ = プロセス再起動で自然に更新される)。
// 返す内容は公開静的ファイル (/fighter-frames/*) の要約のみで、
// 認証は要らない (/games は合言葉なし公開)。
import { NextResponse } from "next/server";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// [canvas, cycle, [[f, file, feet_offset_y, bbox], ...]]
type CompactMove = [number | null, number | null, Array<[number, string, number, number[] | null]>];
type CompactChar = Record<string, CompactMove>;

const CHAR_ID_RE = /^[a-zA-Z0-9]{1,32}$/;
const MOVE_RE = /^[a-zA-Z0-9_]{1,40}$/;
const MAX_CHARS = 8;

const cache = new Map<string, Promise<CompactChar | null>>();

async function buildCharIndex(charId: string): Promise<CompactChar | null> {
  const base = path.join(process.cwd(), "public", "fighter-frames", charId);
  let entries;
  try {
    entries = await readdir(base, { withFileTypes: true });
  } catch {
    return null;
  }
  const out: CompactChar = {};
  const moves = entries
    .filter((e) => e.isDirectory() && MOVE_RE.test(e.name))
    .map((e) => e.name)
    .sort();
  await Promise.all(
    moves.map(async (move) => {
      try {
        const text = await readFile(path.join(base, move, "manifest.json"), "utf8");
        const man = JSON.parse(text) as {
          canvas?: unknown;
          cycle?: unknown;
          frames?: Array<{ f?: unknown; file?: unknown; feet_offset_y?: unknown; bbox?: unknown }>;
        };
        if (!Array.isArray(man.frames)) return;
        const frames: CompactMove[2] = [];
        for (const fr of man.frames) {
          if (typeof fr.file !== "string" || !fr.file) continue;
          frames.push([
            typeof fr.f === "number" ? fr.f : frames.length + 1,
            fr.file,
            typeof fr.feet_offset_y === "number" ? fr.feet_offset_y : 96,
            Array.isArray(fr.bbox) && fr.bbox.every((v) => typeof v === "number")
              ? (fr.bbox as number[])
              : null,
          ]);
        }
        if (!frames.length) return;
        out[move] = [
          typeof man.canvas === "number" ? man.canvas : null,
          typeof man.cycle === "number" ? man.cycle : null,
          frames,
        ];
      } catch {
        // manifest が無い・壊れている技は含めない (クライアントは
        // その技を「絵なし」として扱う。従来の 404 と同じ)。
      }
    }),
  );
  return Object.keys(out).length ? out : null;
}

function charIndex(charId: string): Promise<CompactChar | null> {
  let hit = cache.get(charId);
  if (!hit) {
    hit = buildCharIndex(charId);
    cache.set(charId, hit);
    // 読めなかったキャラは保持しない (素材追加後の再試行を妨げない)。
    void hit.then((v) => {
      if (v == null && cache.get(charId) === hit) cache.delete(charId);
    });
  }
  return hit;
}

export async function GET(req: Request): Promise<NextResponse> {
  const url = new URL(req.url);
  const raw = url.searchParams.get("chars") ?? "";
  const ids = [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))]
    .filter((id) => CHAR_ID_RE.test(id))
    .slice(0, MAX_CHARS);
  if (!ids.length) {
    return NextResponse.json({ chars: {} }, { status: 400 });
  }
  const chars: Record<string, CompactChar> = {};
  await Promise.all(
    ids.map(async (id) => {
      const idx = await charIndex(id);
      if (idx) chars[id] = idx;
    }),
  );
  return NextResponse.json(
    { chars },
    {
      headers: {
        // フレーム本体 (/fighter-frames/*) と同じ鮮度。内容が同じパスで
        // 差し替わるため immutable にはしない。
        "Cache-Control": "public, max-age=3600",
      },
    },
  );
}
