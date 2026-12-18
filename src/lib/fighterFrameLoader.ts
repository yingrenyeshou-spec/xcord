// VS画面のフレーム読み込み待ち (Team A 2026-11-27、Team 1 が 2026-11-27 に範囲拡大・欠け計数)。
// 契約: 選択キャラ分の manifest + 待ち範囲内のコマを読み、全部終わったら resolve する。
// 待ち範囲 (2026-12-14 体感改善 → 同日 待ち量削減): 基本状態は先頭 8 コマ、
// 回避・崖行動は先頭 8 コマ、入場は先頭 4 コマ、攻撃技は先頭 3 コマだけ待つ
// (直前は基本16・回避/崖12・入場8で 2 人 12.5〜12.8MB・約900〜1,010リクエスト、
// 削減後は 8.9〜9.0MB・615〜702リクエスト。実測は
// round-fighter-loading-A-measure.py)。削った分 (基本9〜16・回避/崖9〜12・
// 入場5〜8コマ目) はゲート通過直後に fill 取得 (同時4件まで) で試合中に揃える。
// 成立根拠: 描画側 getFighterFrameByFolderName は未到着コマを到着済み直前コマ
// 保持で出し、試合中 bg 段階取得 (6コマ/120ms/技) と選択画面の基本先読み
// (先頭16コマ) も並行して埋める。循環する walk/run/dash だけは位相コマ未到着
// 時に run→idle へ落ちる (空白にはならない) ため、fill が届くまで後半位相が
// 待機絵になる場合がある。旧々: 基本 60・攻撃 6 で 2 人 1,200〜1,600 コマ・
// 15〜23MB 待ち。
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
//
// ロード改善班 (2026-12-14) の変更:
// - manifest 全件待ち → パイプライン化: manifest が届いた技から即コマ取得を開始。
//   優先順位は 基本状態 > 回避・崖 > 入場(entrance 先頭4) > 攻撃 >
//   fill(削った分の後回し) > 結果画面系(後回し)。
//   同じ優先度内はコマ番号順 (全技の1コマ目が8コマ目より先) で、試合開始直後の
//   どの行動にも絵がある状態を早く作る。manifest 自体も同じ優先順で取る。
// - カズヤ専用16技はカズヤのときだけ manifest を取る (他キャラでは全て404だった。
//   2026-12-14 実測: chrom vs link で manifest 141件中44件が404 → 111件中12件)。
// - fetch にタイムアウト + リトライ (指数バックオフ・上限あり。404は即 missing)。
//   従来はタイムアウト無しで、1件ハングすると VS画面が上限タイマーまで固まった。
// - manifest / 取得済みコマ / 読み込み中キャラの重複排除とキャッシュ再利用
//   (同時呼び出し・再戦・相手だけ交代で二度読みしない)。
// - 欠けたコマだけ次回呼び出しで再試行する (途中失敗からの再開)。
// - onProgress は100ms間引き (従来はコマ毎発火で、呼び出し側の setState が
//   1試合あたり約900回走り巨大コンポーネントを再描画していた)。
// - 勝利・シールドブレイク等の先頭コマはゲート通過後に低並列で後回し取得する
//   (待ちには含めない。試合中の帯域を圧迫しないよう同時3件まで)。
// - 試合前ロード短縮班 (2026-12-14 夜): manifest 一括インデックス化
//   (/api/fighter/frame-index。2人で約110〜126リクエスト・1.7〜1.9MB →
//   1リクエスト・gzip約0.06MB。失敗時は技ごと取得へ戻る)。待ち量は
//   基本8→6・回避/崖8→6・攻撃3→2 (fill は基本16・回避/崖12・入場8・
//   攻撃6まで後回し取得)。同時fetch 16→24、fill同時 4→8、
//   ゲートコマ fetchPriority=high / fill・後回し=low。
// - 待ち量削減班 (2026-12-14): 基本16→8・回避/崖12→8・入場8→4 (攻撃3据え置き)。
//   削った分はゲート通過直後に fill 取得 (同時4件まで、結果画面系より先) で
//   旧ゲート量 (基本16・回避/崖12・入場8) まで試合中に揃える。VS最低表示と
//   カウントダウンの間はゲーム側 bg が止まっているため、その空き帯域で進む。

export interface FighterFrameLoadProgress {
  loaded: number;
  total: number;
  charId: string;
  /** 待ち範囲内で読み込みに失敗したコマ数 (fetch 失敗・デコード失敗)。 */
  missing: number;
}

/** テスト用のタイミング注入 (既定は本番値。VsGate のタイマー注入と同じ扱い)。 */
export interface FighterFrameLoadOptions {
  manifestTimeoutMs?: number;
  frameTimeoutMs?: number;
  /** 失敗時の追加試行回数 (404 は再試行しない)。 */
  retries?: number;
  backoffBaseMs?: number;
  progressIntervalMs?: number;
}

// FighterGame.tsx の FRAME_STATE_NAME / FRAME_MOVE_NAME と同じフォルダ名。
// (FighterGame 側は export していないため、値が変わったら両方を直すこと)。
const BASIC_MOVES_LIST: string[] = [
  "idle", "walk", "run", "dash", "airdrift", "fullhop", "crouch", "shield",
  "jumpsquat", "ledge", "platdrop", "shorthop", "doublejump", "fastfall",
  "airdodge", "helpless", "wallcling", "walljump", "landlag", "turnaround", "footstool",
];
const EARLY_MOVES_LIST: string[] = [
  "rollForward", "rollBack", "spotdodge", "ledgeAttack", "ledgeRoll", "ledgeJump",
];
const ATTACK_MOVES_LIST: string[] = [
  "jab", "dashAttack", "fair", "nair", "bair", "uair", "dair",
  "ftilt", "utilt", "dtilt", "fsmash", "usmash", "dsmash",
  "neutralB", "sideB", "upB", "downB",
  // V-2911-NEW254/NEW250: スマッシュため・しゃがみ歩き (選択キャラ分のみ)。
  "fsmash_charge", "usmash_charge", "dsmash_charge", "crouchwalk",
  "grab", "fthrow", "bthrow", "uthrow", "dthrow", "pummel",
];
// カズヤのコマンド技・斜め強・しゃがみジャブ等 (2026-12-14 実測で全20キャラ中
// カズヤだけがフォルダを持つことを確認。他キャラ分は manifest 404 の無駄読みだった)。
const KAZUYA_MOVES_LIST: string[] = [
  "uftilt", "dftilt", "crouchJab",
  // V-2911-NEW255: カズヤ斜め強4技 + crouchSpinKick。
  "btilt", "dbtilt", "ubtilt", "crouchDftilt", "crouchSpinKick",
  "wgf", "ewgf", "demonGodFist", "dragonUppercut", "gatesOfHell",
  "rageDrive", "spinningDemon", "doubleDashAttack",
];
// キャラ限定フォルダ (NEW261)。該当キャラのときだけ待ち対象に足す。
const CHAR_EXTRA_MOVES: Record<string, string[]> = {
  joker: ["jab_arsene", "fsmash_arsene", "nair_arsene"],
  samus: ["zair", "neutralBCharge"],
  chrom: ["neutralBCharge"],
  kazuya: KAZUYA_MOVES_LIST,
};
// ゲート通過後に後回しで温める技 (結果画面・まれな状態)。待ちには含めない。
const DEFERRED_MOVES: string[] = [
  "victory1", "victory2", "victory3", "shieldBreak", "getupAttack", "parry", "clap",
];

// 攻撃技の待ち上限 (2026-12-14 試合前ロード短縮: 3 → 2)。発生前の序盤
// 2コマで開始でき、3コマ目以降は fill (先頭6コマまで) と試合中の段階
// 取得で埋まる。直前コマ保持があるため空白にはならない。
const FIRST_N = 2;
// 基本状態の待ち上限 (2026-12-14: 60 → 16 → 8 → 6)。循環アニメは先頭数コマで
// 開始でき、1ショット状態も直前コマ保持で成立するため、7コマ目以降は
// ゲート後の fill 取得と試合中の段階取得に回す。
const BASIC_FIRST_N = 6;
// 回避・崖行動の待ち上限 (12 → 8 → 6)。総F (30〜56F) の序盤だけ待てば
// 開始直後の使用に足り、続きは直前コマ保持 + fill で埋まる。
const EARLY_FIRST_N = 6;
// 入場絵の待ち上限 (8 → 4)。カウントダウン中に出るため基本・回避の次に取る。
const ENTRANCE_FIRST_N = 4;
const DEFERRED_FIRST_N = 6;
// fill 取得の到達点。基本・回避/崖・入場は旧ゲート量、攻撃はゲーム側
// プリロードの先頭コマ数 (FRAME_PRELOAD_FIRST_N=6) まで試合中に揃える。
const BASIC_FILL_N = 16;
const EARLY_FILL_N = 12;
const ENTRANCE_FILL_N = 8;
const ATTACK_FILL_N = 6;

const BASIC_MOVES = new Set(BASIC_MOVES_LIST);
const EARLY_MOVES = new Set(EARLY_MOVES_LIST);

// 優先度 (小さいほど先)。manifest は同じ優先度でコマより先 (idx=-1)。
const TIER_BASIC = 0;
const TIER_EARLY = 1;
const TIER_ENTRANCE = 2;
const TIER_ATTACK = 3;
// ゲートで削った分の後回し取得。試合開始直後の行動に効くため結果画面系より先。
// 攻撃の fill は基本・回避・入場の fill の後 (開始直後は移動・回避が先)。
const TIER_FILL = 4;
const TIER_FILL_ATTACK = 5;
const TIER_DEFERRED = 6;

function moveTier(move: string): number {
  if (BASIC_MOVES.has(move)) return TIER_BASIC;
  if (EARLY_MOVES.has(move)) return TIER_EARLY;
  if (move === "entrance") return TIER_ENTRANCE;
  return TIER_ATTACK;
}
function moveWaitN(move: string): number {
  if (BASIC_MOVES.has(move)) return BASIC_FIRST_N;
  if (EARLY_MOVES.has(move)) return EARLY_FIRST_N;
  if (move === "entrance") return ENTRANCE_FIRST_N;
  return FIRST_N;
}
/** fill 取得の到達コマ数。 */
function moveFillN(move: string): number {
  if (BASIC_MOVES.has(move)) return BASIC_FILL_N;
  if (EARLY_MOVES.has(move)) return EARLY_FILL_N;
  if (move === "entrance") return ENTRANCE_FILL_N;
  return ATTACK_FILL_N;
}
function moveFillTier(move: string): number {
  return BASIC_MOVES.has(move) || EARLY_MOVES.has(move) || move === "entrance"
    ? TIER_FILL
    : TIER_FILL_ATTACK;
}
function gateMovesFor(charId: string): string[] {
  return [
    ...BASIC_MOVES_LIST,
    ...EARLY_MOVES_LIST,
    "entrance",
    ...ATTACK_MOVES_LIST,
    ...(CHAR_EXTRA_MOVES[charId] ?? []),
  ];
}

// 同時 fetch 数 (manifest + コマ合計)。DRAWP-T1-9item1: 8 → 16。
// 2026-12-14 試合前ロード短縮: manifest が一括インデックス化されて
// ゲートはほぼコマだけになったため 16 → 24 (HTTP/2 多重化前提。
// 1コマ平均約13KBのため帯域律速の回線では同時数を上げても悪化しない)。
const CONCURRENCY = 24;
// manifest は1件が大きい (実測 平均12KB・最大48KB) ため同時数を絞り、
// コマ取得の帯域・接続を圧迫しない。
const MANIFEST_CONCURRENCY = 8;
// fill 取得の同時数。VS最低表示・カウントダウン中はゲーム側 bg が止まって
// いるため空き帯域を使える。待ち量削減で fill 分が増えたため 4 → 8
// (オンラインの入力・スナップショットは小さいため圧迫しない)。
const FILL_CONCURRENCY = 8;
// 後回し取得の同時数 (試合中の帯域を圧迫しない)。
const DEFERRED_CONCURRENCY = 3;

const DEFAULT_MANIFEST_TIMEOUT_MS = 3000;
const DEFAULT_FRAME_TIMEOUT_MS = 5000;
const DEFAULT_RETRIES = 2;
const DEFAULT_BACKOFF_BASE_MS = 300;
const DEFAULT_PROGRESS_INTERVAL_MS = 100;

// シンク (DRAWP-T1-9item1): 読み込んだコマの Image をゲーム側の FRAME_IMG_CACHE へ
// 渡すためのフック。従来は Image を作ってデコードしたあと破棄しており、ゲーム側が
// 同じ URL をもう一度 fetch + デコードし直していた (VS 待ちが長いのに試合開始後も
// 絵が出ない原因)。シンク未登録の間は従来通り破棄する。
export type FighterFrameSink = (charId: string, move: string, file: string, img: HTMLImageElement) => void;
let frameSink: FighterFrameSink | null = null;
export function registerFighterFrameSink(sink: FighterFrameSink | null): void {
  frameSink = sink;
}

/** ゲーム側 manifest キャッシュへ種付けするための形 (FighterGame /
 *  FighterOnline の FighterFrameManifest と同じ項目)。 */
export type FighterFrameManifestSeed = {
  char: string;
  move: string;
  canvas?: number;
  cycle?: number;
  frames: Array<{ f: number; file: string; feet_offset_y: number; anchor_x?: number; bbox: [number, number, number, number] }>;
};
export type FighterFrameManifestSink = (charId: string, move: string, man: FighterFrameManifestSeed) => void;
let manifestSink: FighterFrameManifestSink | null = null;
export function registerFighterFrameManifestSink(sink: FighterFrameManifestSink | null): void {
  manifestSink = sink;
  // 登録前に一括インデックスで取得済みの分も渡す (選択画面の先行読み込み等)。
  if (sink) {
    for (const [key, man] of INDEX_SEEDS) {
      const slash = key.indexOf("/");
      sink(key.slice(0, slash), key.slice(slash + 1), man);
    }
  }
}

type FrameJob = { charId: string; move: string; file: string; tier: number; idx: number };
type CharLoad = {
  loaded: number;
  total: number;
  done: boolean;
  missing: number;
  /** 欠けたコマ (次回呼び出しでこれだけ再試行する)。 */
  missingJobs: FrameJob[];
};
const LOAD_STATE = new Map<string, CharLoad>();
/** 読み込み中のキャラ (同時呼び出しは同じ Promise に合流し二度読みしない)。 */
const INFLIGHT = new Map<string, Promise<void>>();
/** 取得済みコマ (再戦・相手交代・後回しとの重複で再 fetch しない)。 */
const FRAME_DONE = new Set<string>();
/** 後回し取得を投入済みのキャラ。 */
const DEFERRED_QUEUED = new Set<string>();

type ManifestJson = FighterFrameManifestSeed;
/** manifest キャッシュ。成功だけ保持し、失敗は次回再試行できるよう捨てる。 */
const MANIFEST_CACHE = new Map<string, Promise<ManifestJson | null>>();
/** 一括インデックス取得済みキャラ (このキャラの技一覧は確定しているため、
 *  インデックスに無い技は manifest fetch せず「絵なし」として扱う)。 */
const INDEX_KNOWN = new Set<string>();
/** 一括インデックスで得た manifest (manifestシンクへの後渡し用)。 */
const INDEX_SEEDS = new Map<string, FighterFrameManifestSeed>();
const INDEX_INFLIGHT = new Map<string, Promise<boolean>>();

function frameKey(charId: string, move: string, file: string): string {
  return `${charId}/${move}/${file}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type FetchResult = { ok: true; text: string; notFound?: false } | { ok: false; notFound: boolean };

async function fetchTextOnce(url: string, timeoutMs: number, priority?: "high" | "low"): Promise<FetchResult> {
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    // fetchPriority は対応ブラウザだけが解釈する (未対応は無視される)。
    const init: RequestInit & { priority?: string } = {};
    if (ctrl) init.signal = ctrl.signal;
    if (priority) init.priority = priority;
    const r = await fetch(url, init);
    if (r.status === 404) return { ok: false, notFound: true };
    if (!r.ok) return { ok: false, notFound: false };
    return { ok: true, text: await r.text() };
  } catch {
    // ネットワーク失敗・タイムアウト (abort) は再試行対象。
    return { ok: false, notFound: false };
  } finally {
    if (timer != null) clearTimeout(timer);
  }
}

/** タイムアウト + 指数バックオフ再試行つき fetch。404 は再試行せず即返す。 */
async function fetchTextRetry(
  url: string,
  timeoutMs: number,
  retries: number,
  backoffBaseMs: number,
  priority?: "high" | "low",
): Promise<FetchResult> {
  let last: FetchResult = { ok: false, notFound: false };
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) {
      await sleep(backoffBaseMs * 2 ** (attempt - 1) + Math.random() * 100);
    }
    const cur = await fetchTextOnce(url, timeoutMs, priority);
    last = cur;
    if (cur.ok) return cur;
    if (cur.notFound) return cur;
  }
  return last;
}

function fetchManifest(
  charId: string,
  move: string,
  opts: Required<FighterFrameLoadOptions>,
): Promise<ManifestJson | null> {
  const key = `${charId}/${move}`;
  const hit = MANIFEST_CACHE.get(key);
  if (hit) return hit;
  // 一括インデックスで技一覧が確定していて、その技が無い = フォルダ無し。
  // 従来の manifest 404 fetch を出さない。
  if (INDEX_KNOWN.has(charId)) return Promise.resolve(null);
  const p = (async (): Promise<ManifestJson | null> => {
    const r = await fetchTextRetry(
      `/fighter-frames/${charId}/${move}/manifest.json`,
      opts.manifestTimeoutMs,
      opts.retries,
      opts.backoffBaseMs,
    );
    if (!r.ok) return null;
    try {
      return JSON.parse(r.text) as ManifestJson;
    } catch {
      return null;
    }
  })();
  MANIFEST_CACHE.set(key, p);
  // 失敗 (404・通信断) は保持しない。次回呼び出しで再試行できるようにする。
  void p.then((man) => {
    if (man == null && MANIFEST_CACHE.get(key) === p) MANIFEST_CACHE.delete(key);
  });
  return p;
}

/**
 * manifest 一括インデックス (/api/fighter/frame-index) を取得して
 * MANIFEST_CACHE とゲーム側 manifest キャッシュへ種付けする
 * (2026-12-14 試合前ロード短縮)。従来の技ごと manifest は 2人で
 * 約110〜126リクエスト・1.7〜1.9MB あり、ゲートの約2割を占めていた。
 * 一括取得は 1 リクエスト・gzip 約0.06MB。失敗したら false を返し、
 * 呼び出し側は従来の技ごと取得へ戻る (試合は止まらない)。
 */
function ensureFrameIndex(
  charIds: string[],
  opts: Required<FighterFrameLoadOptions>,
): Promise<void> {
  const want = charIds.filter((id) => !INDEX_KNOWN.has(id));
  if (!want.length) return Promise.resolve();
  const pending = want
    .map((id) => INDEX_INFLIGHT.get(id))
    .filter((v): v is Promise<boolean> => v != null);
  const fresh = want.filter((id) => !INDEX_INFLIGHT.has(id));
  if (fresh.length) {
    const job = (async (): Promise<boolean> => {
      const r = await fetchTextRetry(
        `/api/fighter/frame-index?chars=${fresh.map(encodeURIComponent).join(",")}`,
        Math.max(opts.manifestTimeoutMs, 3000),
        1,
        opts.backoffBaseMs,
        "high",
      );
      if (!r.ok) return false;
      let data: { chars?: Record<string, Record<string, unknown>> };
      try {
        data = JSON.parse(r.text) as typeof data;
      } catch {
        return false;
      }
      if (!data.chars || typeof data.chars !== "object") return false;
      for (const charId of fresh) {
        const moves = data.chars[charId];
        if (!moves || typeof moves !== "object") continue;
        for (const [move, compact] of Object.entries(moves)) {
          if (!Array.isArray(compact) || compact.length < 3) continue;
          const [canvas, cycle, rawFrames] = compact as [
            number | null,
            number | null,
            Array<[number, string, number, number[] | null]>,
          ];
          if (!Array.isArray(rawFrames)) continue;
          const man: FighterFrameManifestSeed = {
            char: charId,
            move,
            frames: rawFrames
              .filter((fr) => Array.isArray(fr) && typeof fr[1] === "string")
              .map((fr) => ({
                f: typeof fr[0] === "number" ? fr[0] : 1,
                file: fr[1],
                feet_offset_y: typeof fr[2] === "number" ? fr[2] : 96,
                bbox: (Array.isArray(fr[3]) && fr[3].length === 4
                  ? fr[3]
                  : [0, 0, 0, 0]) as [number, number, number, number],
              })),
          };
          if (typeof canvas === "number") man.canvas = canvas;
          if (typeof cycle === "number") man.cycle = cycle;
          if (!man.frames.length) continue;
          const key = `${charId}/${move}`;
          if (!MANIFEST_CACHE.has(key)) MANIFEST_CACHE.set(key, Promise.resolve(man));
          INDEX_SEEDS.set(key, man);
          manifestSink?.(charId, move, man);
        }
        INDEX_KNOWN.add(charId);
      }
      return true;
    })().catch(() => false);
    for (const id of fresh) {
      INDEX_INFLIGHT.set(id, job);
      void job.finally(() => {
        if (INDEX_INFLIGHT.get(id) === job) INDEX_INFLIGHT.delete(id);
      });
    }
    pending.push(job);
  }
  return Promise.all(pending).then(() => undefined);
}

// 1コマを読む (base64 テキスト → data URI → decode)。読めたら true、失敗したら false。
async function loadFrame(
  job: FrameJob,
  opts: Required<FighterFrameLoadOptions>,
): Promise<boolean> {
  const key = frameKey(job.charId, job.move, job.file);
  if (FRAME_DONE.has(key)) return true;
  const r = await fetchTextRetry(
    `/fighter-frames/${job.charId}/${job.move}/${job.file}`,
    opts.frameTimeoutMs,
    opts.retries,
    opts.backoffBaseMs,
    job.tier <= TIER_ATTACK ? "high" : "low",
  );
  if (!r.ok || !r.text.trim()) return false;
  try {
    const img = new Image();
    img.src = `data:image/${job.file.includes(".webp.") ? "webp" : "png"};base64,${r.text.trim()}`;
    const decoded = img.decode ? img.decode().catch(() => undefined) : Promise.resolve();
    // decode が 5 秒経っても終わらない環境では complete 判定に任せて先へ進む。
    await Promise.race([
      decoded,
      new Promise<void>((resolve) => setTimeout(resolve, 5000)),
    ]);
    // デコード済みの Image をゲーム側のキャッシュへ渡す (破棄しない)。
    frameSink?.(job.charId, job.move, job.file, img);
    FRAME_DONE.add(key);
    return true;
  } catch {
    return false;
  }
}

// --- 優先度つきスケジューラ (全呼び出しで共有し、同時 fetch 数を守る) ---
type Task = {
  tier: number;
  idx: number;
  seq: number;
  kind: "manifest" | "frame";
  run: () => Promise<void>;
};
const taskQueue: Task[] = [];
let taskSeq = 0;
let activeTasks = 0;
let activeManifests = 0;
let activeDeferred = 0;
let activeFill = 0;

function enqueueTask(task: Omit<Task, "seq">): void {
  taskQueue.push({ ...task, seq: taskSeq });
  taskSeq += 1;
  pumpTasks();
}

function pumpTasks(): void {
  while (activeTasks < CONCURRENCY && taskQueue.length > 0) {
    // 実行可能な中で最も優先度が高いものを選ぶ (待ち行列は最大でも千件規模)。
    let best = -1;
    for (let i = 0; i < taskQueue.length; i += 1) {
      const t = taskQueue[i] as Task;
      if (t.kind === "manifest" && activeManifests >= MANIFEST_CONCURRENCY) continue;
      if (t.tier === TIER_DEFERRED && activeDeferred >= DEFERRED_CONCURRENCY) continue;
      if ((t.tier === TIER_FILL || t.tier === TIER_FILL_ATTACK) && activeFill >= FILL_CONCURRENCY) continue;
      if (best < 0) {
        best = i;
        continue;
      }
      const b = taskQueue[best] as Task;
      if (
        t.tier < b.tier ||
        (t.tier === b.tier && (t.idx < b.idx || (t.idx === b.idx && t.seq < b.seq)))
      ) {
        best = i;
      }
    }
    if (best < 0) return;
    const [task] = taskQueue.splice(best, 1);
    if (!task) return;
    activeTasks += 1;
    if (task.kind === "manifest") activeManifests += 1;
    if (task.tier === TIER_DEFERRED) activeDeferred += 1;
    if (task.tier === TIER_FILL || task.tier === TIER_FILL_ATTACK) activeFill += 1;
    void task
      .run()
      .catch(() => undefined)
      .finally(() => {
        activeTasks -= 1;
        if (task.kind === "manifest") activeManifests -= 1;
        if (task.tier === TIER_DEFERRED) activeDeferred -= 1;
        if (task.tier === TIER_FILL || task.tier === TIER_FILL_ATTACK) activeFill -= 1;
        pumpTasks();
      });
  }
}

type ProgressCtx = {
  loaded: number;
  total: number;
  missing: number;
  lastEmitAt: number;
  emit: (charId: string, force?: boolean) => void;
};

function makeProgressCtx(
  onProgress: ((p: FighterFrameLoadProgress) => void) | undefined,
  intervalMs: number,
): ProgressCtx {
  const ctx: ProgressCtx = {
    loaded: 0,
    total: 0,
    missing: 0,
    lastEmitAt: 0,
    emit: (charId, force) => {
      if (!onProgress) return;
      const now = Date.now();
      if (!force && now - ctx.lastEmitAt < intervalMs) return;
      ctx.lastEmitAt = now;
      onProgress({ loaded: ctx.loaded, total: ctx.total, missing: ctx.missing, charId });
    },
  };
  return ctx;
}

function charState(charId: string): CharLoad {
  let st = LOAD_STATE.get(charId);
  if (!st) {
    st = { loaded: 0, total: 0, done: false, missing: 0, missingJobs: [] };
    LOAD_STATE.set(charId, st);
  }
  return st;
}

/** 1キャラ分のゲート読み込み。欠け再試行だけの場合は manifest を読まない。 */
function loadCharGate(
  charId: string,
  ctx: ProgressCtx,
  opts: Required<FighterFrameLoadOptions>,
): Promise<void> {
  const existing = INFLIGHT.get(charId);
  if (existing) return existing;
  const st = charState(charId);
  const promise = new Promise<void>((resolve) => {
    let pending = 0;
    let manifestsLeft = 0;
    const maybeDone = () => {
      if (pending === 0 && manifestsLeft === 0) resolve();
    };
    const enqueueFrame = (job: FrameJob, isRetry: boolean) => {
      pending += 1;
      enqueueTask({
        tier: job.tier,
        idx: job.idx,
        kind: "frame",
        run: async () => {
          const ok = await loadFrame(job, opts);
          if (isRetry) {
            // 再試行分は loaded/total に数え直さない (前回計上済み)。
            ctx.loaded += 1;
            if (ok) {
              st.missing = Math.max(0, st.missing - 1);
              ctx.missing = Math.max(0, ctx.missing - 1);
            } else {
              st.missingJobs.push(job);
            }
          } else {
            st.loaded += 1;
            ctx.loaded += 1;
            if (!ok) {
              // 欠けたコマは進捗の分母・分子には含めたまま、missing として数える (NEW23)。
              st.missing += 1;
              ctx.missing += 1;
              st.missingJobs.push(job);
            }
          }
          ctx.emit(charId);
          pending -= 1;
          maybeDone();
        },
      });
    };
    if (st.done && st.missingJobs.length > 0) {
      // 途中失敗からの再開: 欠けたコマだけ再試行する。
      const retryJobs = st.missingJobs;
      st.missingJobs = [];
      ctx.total += retryJobs.length;
      ctx.missing += st.missing;
      for (const job of retryJobs) enqueueFrame(job, true);
      maybeDone();
      return;
    }
    const moves = gateMovesFor(charId);
    manifestsLeft = moves.length;
    for (const move of moves) {
      const tier = moveTier(move);
      enqueueTask({
        tier,
        idx: -1,
        kind: "manifest",
        run: async () => {
          const man = await fetchManifest(charId, move, opts);
          const frames = man?.frames ?? [];
          const n = moveWaitN(move);
          for (let i = 0; i < Math.min(n, frames.length); i += 1) {
            const fr = frames[i] as { file: string };
            st.total += 1;
            ctx.total += 1;
            enqueueFrame({ charId, move, file: fr.file, tier, idx: i }, false);
          }
          manifestsLeft -= 1;
          ctx.emit(charId);
          maybeDone();
        },
      });
    }
    maybeDone();
  })
    .catch(() => undefined)
    .finally(() => {
      st.done = true;
      if (INFLIGHT.get(charId) === promise) INFLIGHT.delete(charId);
    });
  INFLIGHT.set(charId, promise);
  return promise;
}

/**
 * ゲート通過後の後回し取得 (待ちには含めない)。
 * 1) fill: 待ち量削減でゲートから外したコマ (基本9〜16・回避/崖9〜12・
 *    入場5〜8コマ目) を旧ゲート量まで同時4件で揃える。manifest はゲートで
 *    取得済みのキャッシュだけ使い、新規 manifest 要求は出さない (404 だった
 *    技はキャッシュに無いため自動で飛ばす)。取得済みコマは FRAME_DONE で
 *    飛ばし、ゲーム側 bg 段階取得とは HTTP キャッシュ + シンクで重複が吸収
 *    される。失敗しても missing には数えない (描画側 bg が取り直す)。
 * 2) 結果画面系 (victory 等) の先頭コマを同時3件で温める。
 */
function queueDeferred(charId: string, opts: Required<FighterFrameLoadOptions>): void {
  if (DEFERRED_QUEUED.has(charId)) return;
  DEFERRED_QUEUED.add(charId);
  for (const move of gateMovesFor(charId)) {
    const fillN = moveFillN(move);
    const waitN = moveWaitN(move);
    if (fillN <= waitN) continue;
    if (!MANIFEST_CACHE.has(`${charId}/${move}`) && !INDEX_KNOWN.has(charId)) continue;
    const fillTier = moveFillTier(move);
    enqueueTask({
      tier: fillTier,
      idx: -1,
      kind: "manifest",
      run: async () => {
        const man = await fetchManifest(charId, move, opts);
        const frames = man?.frames ?? [];
        for (let i = waitN; i < Math.min(fillN, frames.length); i += 1) {
          const fr = frames[i] as { file: string };
          const job: FrameJob = { charId, move, file: fr.file, tier: fillTier, idx: i };
          enqueueTask({
            tier: fillTier,
            idx: i,
            kind: "frame",
            run: async () => {
              await loadFrame(job, opts);
            },
          });
        }
      },
    });
  }
  for (const move of DEFERRED_MOVES) {
    enqueueTask({
      tier: TIER_DEFERRED,
      idx: -1,
      kind: "manifest",
      run: async () => {
        const man = await fetchManifest(charId, move, opts);
        const frames = man?.frames ?? [];
        for (let i = 0; i < Math.min(DEFERRED_FIRST_N, frames.length); i += 1) {
          const fr = frames[i] as { file: string };
          const job: FrameJob = { charId, move, file: fr.file, tier: TIER_DEFERRED, idx: i };
          enqueueTask({
            tier: TIER_DEFERRED,
            idx: i,
            kind: "frame",
            run: async () => {
              await loadFrame(job, opts);
            },
          });
        }
      },
    });
  }
}

export async function loadFighterFramesForChars(
  charIds: string[],
  onProgress?: (p: FighterFrameLoadProgress) => void,
  options?: FighterFrameLoadOptions,
): Promise<void> {
  if (typeof window === "undefined") return;
  const ids = [...new Set(charIds.filter(Boolean))];
  if (!ids.length) return;
  const opts: Required<FighterFrameLoadOptions> = {
    manifestTimeoutMs: options?.manifestTimeoutMs ?? DEFAULT_MANIFEST_TIMEOUT_MS,
    frameTimeoutMs: options?.frameTimeoutMs ?? DEFAULT_FRAME_TIMEOUT_MS,
    retries: options?.retries ?? DEFAULT_RETRIES,
    backoffBaseMs: options?.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS,
    progressIntervalMs: options?.progressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS,
  };
  const ctx = makeProgressCtx(onProgress, opts.progressIntervalMs);
  const todo: string[] = [];
  for (const id of ids) {
    const st = LOAD_STATE.get(id);
    if (st?.done && st.missing === 0 && !INFLIGHT.has(id)) {
      // 読み込み済みキャラは再 fetch せず、保存した合計を集計に含める (再戦)。
      ctx.loaded += st.loaded;
      ctx.total += st.total;
    } else {
      todo.push(id);
    }
  }
  ctx.emit(todo[0] ?? ids[ids.length - 1] ?? "", true);
  if (todo.length > 0) {
    // manifest 一括インデックスを先に取る (1リクエスト)。失敗時は
    // loadCharGate 内の技ごと manifest 取得へ自動で戻る。API が遅い
    // 場合にゲート全体を止めないよう、1.5秒で見切って並行させる
    // (後から届いた分はキャッシュ種付けとして効く)。
    await Promise.race([ensureFrameIndex(todo, opts), sleep(1500)]);
    // 1コマ欠けても全体は reject しない (各キャラ側で吸収する)。
    await Promise.all(todo.map((id) => loadCharGate(id, ctx, opts)));
  }
  ctx.loaded = Math.max(ctx.loaded, ctx.total);
  ctx.emit(ids[ids.length - 1] ?? "", true);
  // fill (削った分) と結果画面系はゲート通過後に後回しで取得する。
  for (const id of ids) queueDeferred(id, opts);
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
    // 欠けが残っているキャラは未完了扱い (次回呼び出しで欠けだけ再試行する)。
    if (!st.done || st.missing > 0 || INFLIGHT.has(id)) done = false;
  }
  return { loaded, total, done, missing };
}
