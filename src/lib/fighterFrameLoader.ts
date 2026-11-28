// VS画面のフレーム読み込み待ち (Team A 2026-11-27、Team 1 が 2026-11-27 に範囲拡大・欠け計数)。
// 契約: 選択キャラ分の manifest + 待ち範囲内のコマを読み、全部終わったら resolve する。
// 待ち範囲 (NEW22): 基本状態は先頭 60 コマまで (60fps で 1 秒分)、攻撃技は先頭 6 コマ。
// 全コマ待ちは現実的でないため (2人で最大 2003 コマ・約 28MB。rob 1070 コマ・15.6MB、
// krool 933 コマ・12.4MB、マリオ 979 コマ・12.1MB)。基本状態の全コマ待ちも、マリオだけ
// 動画ダンプ (platdrop 208F・dash 173F・airdrift 125F) で 841 コマ・10.2MB になるため、
// 基本状態にも 60 コマの上限を付ける (60 コマ超の基本状態フォルダはこの 3 件のみ)。
// 1コマ欠けても全体は reject しない (欠けた分は done 扱いにして進む)。欠けたコマ数は
// missing として数え、進捗と getFighterFrameLoadState で返す (NEW23)。
// FighterGame.tsx の FRAME_IMG_CACHE とは別経路の fetch だが、同じ URL を読むため
// ブラウザの HTTP キャッシュが効き、描画側の後続 fetch はキャッシュヒットになる。
// Team B が本モジュールを置き換える場合はこのファイルごと差し替え可
// (export する型・関数名は契約通りなので FighterGame.tsx 側の変更は不要)。

export interface FighterFrameLoadProgress {
  loaded: number;
  total: number;
  charId: string;
  /** 待ち範囲内で読み込みに失敗したコマ数 (fetch 失敗・デコード失敗)。 */
  missing: number;
}

// FighterGame.tsx の FRAME_STATE_NAME / FRAME_MOVE_NAME と同じフォルダ名。
// (FighterGame 側は export していないため、値が変わったら両方を直すこと)。
const LOADER_MOVES: string[] = [
  // 基本状態
  "idle", "walk", "run", "dash", "airdrift", "fullhop", "crouch", "shield",
  "jumpsquat", "ledge", "platdrop", "shorthop", "doublejump", "fastfall",
  "airdodge", "helpless", "wallcling", "walljump", "landlag", "turnaround", "footstool",
  // 攻撃
  "jab", "dashAttack", "fair", "nair", "bair", "uair", "dair",
  "ftilt", "utilt", "dtilt", "fsmash", "usmash", "dsmash",
  "neutralB", "sideB", "upB", "downB",
  // カズヤのコマンド技・斜め強・しゃがみジャブ (Team B 2026-11-27 追加。
  // FighterGame.tsx の FRAME_PRELOAD_MOVES 相当にするための補完。無いと
  // カズヤのこれらの技の先頭コマが待ちの対象から漏れる)。
  "uftilt", "dftilt", "crouchJab",
  "wgf", "ewgf", "demonGodFist", "dragonUppercut", "gatesOfHell",
  "rageDrive", "spinningDemon", "doubleDashAttack",
  "grab", "fthrow", "bthrow", "uthrow", "dthrow", "pummel",
];

const FIRST_N = 6;
// 基本状態の待ち上限 (60fps で 1 秒分。NEW22)。
// 基本状態は試合中ずっと出るため全コマ待つが、60 コマ超はマリオの動画ダンプ
// (platdrop 208F・dash 173F・airdrift 125F) だけで、実プレイでは 1 秒を超える
// 別コマは出ないため上限を付ける。超えた分は試合中の段階取得に回る。
const BASIC_FIRST_N = 60;
const BASIC_MOVES = new Set([
  "idle", "walk", "run", "dash", "airdrift", "fullhop", "crouch", "shield",
  "jumpsquat", "ledge", "platdrop", "shorthop", "doublejump", "fastfall",
  "airdodge", "helpless", "wallcling", "walljump", "landlag", "turnaround", "footstool",
]);
// 同時 fetch 数 (1キャラ 55技 × 先頭コマを一気に読まないための上限)。
// DRAWP-T1-9item1: 8 → 16 (2人で約800コマの待ちを短くする。学校PCでも
// 1ホストあたりの並列上限内に収まる)。
const CONCURRENCY = 16;

// シンク (DRAWP-T1-9item1): 読み込んだコマの Image をゲーム側の FRAME_IMG_CACHE へ
// 渡すためのフック。従来は Image を作ってデコードしたあと破棄しており、ゲーム側が
// 同じ URL をもう一度 fetch + デコードし直していた (VS 待ちが長いのに試合開始後も
// 絵が出ない原因)。シンク未登録の間は従来通り破棄する。
export type FighterFrameSink = (charId: string, move: string, file: string, img: HTMLImageElement) => void;
let frameSink: FighterFrameSink | null = null;
export function registerFighterFrameSink(sink: FighterFrameSink | null): void {
  frameSink = sink;
}

type CharLoad = { loaded: number; total: number; done: boolean; missing: number };
const LOAD_STATE = new Map<string, CharLoad>();

type ManifestJson = { frames?: Array<{ file: string }> };

async function fetchManifest(charId: string, move: string): Promise<ManifestJson | null> {
  try {
    const r = await fetch(`/fighter-frames/${charId}/${move}/manifest.json`);
    if (!r.ok) return null;
    return (await r.json()) as ManifestJson;
  } catch {
    return null;
  }
}

// 1コマを読む (base64 テキスト → data URI → decode)。読めたら true、失敗したら false。
function loadFrame(charId: string, move: string, file: string): Promise<boolean> {
  return fetch(`/fighter-frames/${charId}/${move}/${file}`)
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error("frame not found"))))
    .then((b64) => {
      const img = new Image();
      img.src = `data:image/${file.includes(".webp.") ? "webp" : "png"};base64,${b64.trim()}`;
      const decoded = img.decode ? img.decode().catch(() => undefined) : Promise.resolve();
      // decode が 5 秒経っても終わらない環境では complete 判定に任せて先へ進む。
      return Promise.race([
        decoded,
        new Promise<void>((resolve) => setTimeout(resolve, 5000)),
      ]).then(() => {
        // デコード済みの Image をゲーム側のキャッシュへ渡す (破棄しない)。
        frameSink?.(charId, move, file, img);
        return true;
      });
    })
    .catch(() => false);
}

export async function loadFighterFramesForChars(
  charIds: string[],
  onProgress?: (p: FighterFrameLoadProgress) => void,
): Promise<void> {
  if (typeof window === "undefined") return;
  const ids = [...new Set(charIds.filter(Boolean))];
  if (!ids.length) return;
  // 既に読み込み済みのキャラは再 fetch せず、保存した合計を集計に含める。
  const todo = ids.filter((id) => !LOAD_STATE.get(id)?.done);
  let loaded = 0;
  let total = 0;
  let missing = 0;
  for (const id of ids) {
    const st = LOAD_STATE.get(id);
    if (st?.done) {
      loaded += st.loaded;
      total += st.total;
      missing += st.missing;
    }
  }
  if (!todo.length) {
    onProgress?.({ loaded, total, missing, charId: ids[ids.length - 1] ?? "" });
    return;
  }
  try {
    // manifest を読んで総コマ数を決める (404 の技は 0 コマ扱い)。
    const jobs: { charId: string; move: string; file: string }[] = [];
    const manifests = await Promise.all(
      todo.flatMap((charId) =>
        LOADER_MOVES.map(async (move) => ({ charId, move, man: await fetchManifest(charId, move) })),
      ),
    );
    for (const { charId, move, man } of manifests) {
      const frames = man?.frames ?? [];
      // 基本状態は先頭 60 コマまで、攻撃技は先頭 6 コマまで (NEW22)。
      const n = BASIC_MOVES.has(move) ? BASIC_FIRST_N : FIRST_N;
      for (const fr of frames.slice(0, n)) jobs.push({ charId, move, file: fr.file });
    }
    total += jobs.length;
    for (const id of todo) LOAD_STATE.set(id, { loaded: 0, total: 0, done: false, missing: 0 });
    // 総コマ数をキャラ別に振り分けて保存する (getFighterFrameLoadState 用)。
    for (const j of jobs) {
      const st = LOAD_STATE.get(j.charId);
      if (st) st.total += 1;
    }
    onProgress?.({ loaded, total, missing, charId: todo[0] ?? "" });
    // ワーカープールで順に読む。
    let next = 0;
    const workers = Array.from({ length: Math.min(CONCURRENCY, Math.max(1, jobs.length)) }, async () => {
      while (next < jobs.length) {
        const job = jobs[next];
        next += 1;
        if (!job) break;
        const ok = await loadFrame(job.charId, job.move, job.file);
        loaded += 1;
        const st = LOAD_STATE.get(job.charId);
        if (st) {
          st.loaded += 1;
          if (!ok) {
            // 欠けたコマは進捗の分母・分子には含めたまま、missing として数える (NEW23)。
            st.missing += 1;
            missing += 1;
          }
        }
        onProgress?.({ loaded, total, missing, charId: job.charId });
      }
    });
    await Promise.all(workers);
  } catch {
    // 1コマ欠けても全体は reject しない。
  } finally {
    for (const id of todo) {
      const st = LOAD_STATE.get(id);
      if (st) {
        // 欠けた分は done 扱いにする (進捗の分母・分子を合わせて先へ進む)。
        st.loaded = st.total;
        st.done = true;
      }
    }
    loaded = total;
    onProgress?.({ loaded, total, missing, charId: todo[todo.length - 1] ?? "" });
  }
}

export function getFighterFrameLoadState(charIds: string[]): { loaded: number; total: number; done: boolean; missing: number } {
  const ids = [...new Set(charIds.filter(Boolean))];
  let loaded = 0;
  let total = 0;
  let missing = 0;
  let done = ids.length > 0;
  for (const id of ids) {
    const st = LOAD_STATE.get(id);
    if (!st) {
      done = false;
      continue;
    }
    loaded += st.loaded;
    total += st.total;
    missing += st.missing;
    if (!st.done) done = false;
  }
  return { loaded, total, done, missing };
}
