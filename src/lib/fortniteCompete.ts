// フォートナイトの Compete（競技）タブ：大会・イベントの一覧とブックマーク、
// 参加登録・スコア集計・リーダーボード。
// 2026-11-25 2302 #9（ロビーに Compete タブがない）。
// 0902 #11：参加ボタン・スコア集計・リーダーボードを追加した。
// 大会はローカル開催（この端末だけで行う模擬大会）で、本物のサーバー大会では
// ない。スコアは大会期間中にプレイした試合の結果（キル・順位・生存）から算出し、
// リーダーボードはプレイヤー＋ボット参加者のスコアで作る。ボットのスコアは
// 決定的な疑似スコア（実データではない）。賞品は Vコイン（ゲーム内通貨）のみ。
// リアルマネーの賞品は扱わない。
// 保存先: localStorage "xcord:fortnite:compete:bookmarks"（ブックマークした
// イベント id の配列）、"xcord:fortnite:compete:registrations"（参加登録と
// 試合記録）、"xcord:fortnite:compete:notified-starts"（開始通知済みの
// イベント id）。SSR 安全。

import type { GameMode } from "./fortniteTypes";
import { mulberry32 } from "./fortniteTypes";
import {
  unlockPickaxe,
  unlockSkin,
  unlockSpray,
} from "./fortniteCosmetics";

export type CompeteEventStatus = "upcoming" | "live" | "ended";

/** 大会報酬で付与するコスメ1件（L-57 Chani Cup）。 */
export interface CompeteRewardGrant {
  kind: "skin" | "pickaxe" | "spray";
  /** fortniteCosmetics の各カタログ id。 */
  cosmeticId: string;
  label: string;
}

/**
 * 大会報酬の定義（L-57）。kind "points" は合計スコア到達で即受け取り可、
 * "top" は大会終了後に順位表の上位 topRank 位以内で受け取り可。
 * 本家の入賞ライン・到達ポイントは未確認のため、数値は xcord ローカル
 * 大会の基準（公式値ではない）。
 */
export interface CompeteRewardDef {
  id: string;
  label: string;
  kind: "points" | "top";
  /** kind "points" の到達合計スコア。 */
  pointThreshold?: number;
  /** kind "top" の入賞ライン（この順位以内）。 */
  topRank?: number;
  grants: CompeteRewardGrant[];
}

export interface CompeteEventDef {
  id: string;
  name: string;
  /** ソロ／デュオ／スクワッド。 */
  format: string;
  /** 対象モード。 */
  mode: GameMode;
  /** 開始日時（ISO文字列・ローカル時刻として扱う）。 */
  startsAt: string;
  /** 終了日時（ISO文字列）。 */
  endsAt: string;
  /** 賞品（Vコインのみ）。 */
  prize: string;
  /** 概要。 */
  desc: string;
  /** タッチ操作限定の枠か（L-57 Chani Cup Mobile）。 */
  touchOnly?: boolean;
  /**
   * 同じ大会の別枠を束ねるキー（L-57）。タッチ操作の試合は touchOnly 枠に
   * だけ記録し、通常枠と二重記録しない。
   */
  cupGroup?: string;
  /** 大会報酬（L-57 Chani Cup）。無い大会は賞品表示のみ。 */
  rewards?: CompeteRewardDef[];
}

/**
 * Chani Cup の報酬（L-57、2026-12-18 本家確定：上位入賞で
 * Chani (Dune 3) Outfit＋Chani's Crysknife、ポイント到達で
 * Determined Chani Spray）。入賞ライン・到達ポイント・地域別開始時刻は
 * 未確認のため、数値は xcord ローカル大会の基準として置く
 * （上位3位以内／合計100点。公式値が分かったら差し替える）。
 */
export const CHANI_CUP_REWARDS: CompeteRewardDef[] = [
  {
    id: "chani-cup-top",
    label: "上位入賞（3位以内）",
    kind: "top",
    topRank: 3,
    grants: [
      { kind: "skin", cosmeticId: "chani-dune3", label: "Chani (Dune 3)" },
      {
        kind: "pickaxe",
        cosmeticId: "pickaxe-chanis-crysknife",
        label: "Chani's Crysknife",
      },
    ],
  },
  {
    id: "chani-cup-points",
    label: "ポイント到達（合計100点）",
    kind: "points",
    pointThreshold: 100,
    grants: [
      {
        kind: "spray",
        cosmeticId: "spray-determined-chani",
        label: "Determined Chani スプレー",
      },
    ],
  },
];

/**
 * 開催予定の大会・イベント（実データではなく予定の表示）。
 * 日付は固定値のため、開催日を過ぎると ended になる。新しい大会の
 * 実データを入れる場合はこの配列を差し替えること。
 */
export const COMPETE_EVENTS: CompeteEventDef[] = [
  {
    // L-57（2026-12-18）：本家は12月18日に Chani Cup を開催し、上位入賞で
    // Chani (Dune 3)＋Chani's Crysknife、ポイント到達で Determined Chani
    // Spray が報酬。地域別開始時刻・入賞ライン・到達ポイントは未確認のため、
    // xcord では12月18日いっぱいのローカル大会として開く（時刻・基準は
    // ローカル値で公式値ではない）。
    id: "chani-cup",
    name: "Chani Cup",
    format: "ソロ",
    mode: "br",
    startsAt: "2026-12-18T00:00:00",
    endsAt: "2026-12-18T23:59:59",
    prize:
      "上位入賞：Chani (Dune 3)＋Chani's Crysknife／ポイント到達：Determined Chani スプレー",
    desc: "Dune: Part Three の Chani Cup。上位3試合の合計スコアで競う。合計100点でスプレー、終了時に3位以内なら Chani とクリスナイフがもらえる（xcord ローカル基準）。",
    cupGroup: "chani-cup",
    rewards: CHANI_CUP_REWARDS,
  },
  {
    // L-57：本家にはタッチ操作限定の Mobile 枠が別にある。タッチ操作の
    // 試合だけがこちらに記録される（通常枠と二重記録しない）。
    id: "chani-cup-mobile",
    name: "Chani Cup Mobile",
    format: "ソロ（タッチ操作限定）",
    mode: "br",
    startsAt: "2026-12-18T00:00:00",
    endsAt: "2026-12-18T23:59:59",
    prize:
      "上位入賞：Chani (Dune 3)＋Chani's Crysknife／ポイント到達：Determined Chani スプレー",
    desc: "タッチ操作限定の Chani Cup Mobile 枠。タッチ操作でプレイした試合だけが記録される。報酬は通常枠と同じ。",
    touchOnly: true,
    cupGroup: "chani-cup",
    rewards: CHANI_CUP_REWARDS,
  },
  {
    id: "weekly-cup-solo",
    name: "ウィークリーカップ（ソロ）",
    format: "ソロ",
    mode: "br",
    startsAt: "2026-12-05T19:00:00",
    endsAt: "2026-12-05T22:00:00",
    prize: "優勝 1,000 Vコイン",
    desc: "毎週土曜夜のソロ大会。3試合の合計順位で競う。",
  },
  {
    id: "zero-build-cup-duo",
    name: "ゼロビルドカップ（デュオ）",
    format: "デュオ",
    mode: "zeroBuild",
    startsAt: "2026-12-12T19:00:00",
    endsAt: "2026-12-12T22:00:00",
    prize: "優勝 1,000 Vコイン",
    desc: "建築なしのデュオ大会。味方ボットとのチームで参加する。",
  },
  {
    id: "duel-championship",
    name: "1v1チャンピオンシップ",
    format: "ソロ（1v1）",
    mode: "duel",
    startsAt: "2026-12-19T18:00:00",
    endsAt: "2026-12-19T21:00:00",
    prize: "優勝 800 Vコイン",
    desc: "1v1のトーナメント形式。先取5の勝ち抜き戦。",
  },
  {
    id: "creative-build-contest",
    name: "クリエ建築コンテスト",
    format: "ソロ（クリエ）",
    mode: "creative",
    startsAt: "2026-12-26T10:00:00",
    endsAt: "2026-12-27T10:00:00",
    prize: "入賞 500 Vコイン",
    desc: "テーマに沿って島を作る建築コンテスト。審査基準は未定。",
  },
];

const COMPETE_BOOKMARKS_KEY = "xcord:fortnite:compete:bookmarks";

/** イベントの開催状態（現在時刻との比較。純粋関数）。 */
export function getCompeteEventStatus(
  event: CompeteEventDef,
  now: Date = new Date(),
): CompeteEventStatus {
  const t = now.getTime();
  if (t < Date.parse(event.startsAt)) return "upcoming";
  if (t <= Date.parse(event.endsAt)) return "live";
  return "ended";
}

export const COMPETE_STATUS_LABELS: Record<CompeteEventStatus, string> = {
  upcoming: "開催予定",
  live: "開催中",
  ended: "終了",
};

/** イベント一覧（状態付き。開催中→開催予定→終了の順）。 */
export function getCompeteEvents(now: Date = new Date()): {
  event: CompeteEventDef;
  status: CompeteEventStatus;
}[] {
  const order: Record<CompeteEventStatus, number> = {
    live: 0,
    upcoming: 1,
    ended: 2,
  };
  return COMPETE_EVENTS.map((event) => ({
    event,
    status: getCompeteEventStatus(event, now),
  })).sort(
    (a, b) =>
      order[a.status] - order[b.status] ||
      Date.parse(a.event.startsAt) - Date.parse(b.event.startsAt),
  );
}

function loadBookmarks(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(COMPETE_BOOKMARKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    // 実在するイベントの id だけ残す。
    return parsed.filter(
      (id): id is string =>
        typeof id === "string" &&
        COMPETE_EVENTS.some((e) => e.id === id),
    );
  } catch {
    return [];
  }
}

function saveBookmarks(ids: string[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(COMPETE_BOOKMARKS_KEY, JSON.stringify(ids));
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

/** ブックマークしたイベント id 一覧。 */
export function getCompeteBookmarks(): string[] {
  return loadBookmarks();
}

/** ブックマーク済みか。 */
export function isCompeteBookmarked(eventId: string): boolean {
  return loadBookmarks().includes(eventId);
}

/**
 * ブックマークの追加／解除を切り替える。
 * 返り値は切り替え後の状態（true = ブックマーク済み）。
 * 存在しないイベント id は false。
 * ブックマークした大会の開始時は、サイトを開いている間に Compete 画面で
 * お知らせが出る（getCompeteStartNotifications）。
 */
export function toggleCompeteBookmark(eventId: string): boolean {
  if (!COMPETE_EVENTS.some((e) => e.id === eventId)) return false;
  const list = loadBookmarks();
  const idx = list.indexOf(eventId);
  if (idx >= 0) {
    list.splice(idx, 1);
    saveBookmarks(list);
    return false;
  }
  list.push(eventId);
  saveBookmarks(list);
  return true;
}

// ================= 参加登録・スコア集計・リーダーボード（0902 #11） =================

const COMPETE_REGISTRATIONS_KEY = "xcord:fortnite:compete:registrations";
const COMPETE_NOTIFIED_KEY = "xcord:fortnite:compete:notified-starts";

/** 大会で数える試合の上限（本家のウィークリーカップは「3試合の合計順位で競う」ため、最もスコアが高い3試合の合計とする）。 */
export const COMPETE_COUNTED_MATCHES = 3;

/** 1試合分の大会スコアの入力（既存の試合結果から算出）。 */
export interface CompeteMatchStats {
  kills: number;
  placement: number;
  survivalTime: number;
  /** プレイしたモード（大会の対象モードと一致する試合だけ集計する）。 */
  mode: GameMode;
  /**
   * タッチ操作でプレイしたか（L-57 Mobile 枠判定）。省略時は端末の
   * ポインタ種別から判定する。
   */
  touch?: boolean;
}

/** この端末がタッチ操作主体か（L-57。SSR・テスト環境では false）。 */
export function isTouchDevice(): boolean {
  try {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return window.matchMedia("(pointer: coarse)").matches;
    }
    return typeof navigator !== "undefined" && navigator.maxTouchPoints > 0;
  } catch {
    return false;
  }
}

/** 大会に記録された1試合。 */
export interface CompeteMatchEntry {
  playedAt: string;
  kills: number;
  placement: number;
  survivalTime: number;
  score: number;
}

/** 参加登録（試合記録つき）。 */
export interface CompeteRegistration {
  registeredAt: string;
  matches: CompeteMatchEntry[];
  /** 受け取り済みの大会報酬 id（L-57）。旧保存には無い。 */
  claimedRewards?: string[];
}

/** 順位ポイント（1位 100／2〜5位 70／6〜10位 50／11〜25位 25／26位以下 10）。 */
export function calcCompetePlacementPoints(placement: number): number {
  if (!Number.isFinite(placement) || placement <= 0) return 0;
  if (placement === 1) return 100;
  if (placement <= 5) return 70;
  if (placement <= 10) return 50;
  if (placement <= 25) return 25;
  return 10;
}

/**
 * 1試合分の大会スコア（0902 #11）。
 * 順位ポイント＋キル×10＋生存ボーナス（floor(min(生存,300)/60)×5）。
 * クリエ（建築コンテスト）は審査制のためスコアは 0（集計対象外）。
 */
export function calcCompeteMatchScore(stats: CompeteMatchStats): number {
  if (stats.mode === "creative") return 0;
  const kills = Math.max(0, Math.floor(stats.kills));
  const survival = Math.max(0, stats.survivalTime);
  const survivalBonus = Math.floor(Math.min(survival, 300) / 60) * 5;
  return calcCompetePlacementPoints(stats.placement) + kills * 10 + survivalBonus;
}

function loadRegistrations(): Record<string, CompeteRegistration> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(COMPETE_REGISTRATIONS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, CompeteRegistration> = {};
    for (const [id, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!COMPETE_EVENTS.some((e) => e.id === id)) continue;
      if (!v || typeof v !== "object") continue;
      const reg = v as Partial<CompeteRegistration>;
      out[id] = {
        registeredAt: typeof reg.registeredAt === "string" ? reg.registeredAt : "",
        claimedRewards: Array.isArray(reg.claimedRewards)
          ? reg.claimedRewards.filter(
              (r): r is string => typeof r === "string",
            )
          : [],
        matches: Array.isArray(reg.matches)
          ? reg.matches.filter(
              (m): m is CompeteMatchEntry =>
                !!m &&
                typeof m === "object" &&
                typeof (m as CompeteMatchEntry).score === "number",
            )
          : [],
      };
    }
    return out;
  } catch {
    return {};
  }
}

function saveRegistrations(regs: Record<string, CompeteRegistration>): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(COMPETE_REGISTRATIONS_KEY, JSON.stringify(regs));
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

/** 参加登録済みのイベント id 一覧。 */
export function getCompeteRegistrations(): string[] {
  return Object.keys(loadRegistrations());
}

/** 参加登録済みか。 */
export function isCompeteRegistered(eventId: string): boolean {
  return eventId in loadRegistrations();
}

/** 参加登録を取得する（未登録は null）。 */
export function getCompeteRegistration(eventId: string): CompeteRegistration | null {
  return loadRegistrations()[eventId] ?? null;
}

/**
 * 大会に参加登録する。開催前・開催中の大会だけ登録できる。
 * 終了した大会・存在しない大会は false。
 */
export function registerForCompeteEvent(eventId: string, now: Date = new Date()): boolean {
  const event = COMPETE_EVENTS.find((e) => e.id === eventId);
  if (!event) return false;
  if (getCompeteEventStatus(event, now) === "ended") return false;
  const regs = loadRegistrations();
  if (regs[eventId]) return true;
  regs[eventId] = { registeredAt: now.toISOString(), matches: [] };
  saveRegistrations(regs);
  return true;
}

/** 参加登録を取り消す（試合記録も一緒に消える）。未登録なら false。 */
export function unregisterFromCompeteEvent(eventId: string): boolean {
  const regs = loadRegistrations();
  if (!regs[eventId]) return false;
  delete regs[eventId];
  saveRegistrations(regs);
  return true;
}

/**
 * 大会期間中の1試合を記録する。参加登録済み・開催中・対象モード一致の
 * 場合だけ記録し、算出したスコアを返す。条件を満たさない場合は null
 * （理由は error に入る）。クリエの建築コンテストは審査制のため
 * スコア集計の対象外（error: "creative-no-score"）。
 */
export function recordCompeteMatch(
  eventId: string,
  stats: CompeteMatchStats,
  now: Date = new Date(),
): { score: number } | { error: string } {
  const event = COMPETE_EVENTS.find((e) => e.id === eventId);
  if (!event) return { error: "not-found" };
  if (event.mode === "creative") return { error: "creative-no-score" };
  const regs = loadRegistrations();
  const reg = regs[eventId];
  if (!reg) return { error: "not-registered" };
  if (getCompeteEventStatus(event, now) !== "live") return { error: "not-live" };
  if (stats.mode !== event.mode) return { error: "mode-mismatch" };
  const touch = stats.touch ?? isTouchDevice();
  if (event.touchOnly && !touch) return { error: "touch-only" };
  const score = calcCompeteMatchScore(stats);
  reg.matches.push({
    playedAt: now.toISOString(),
    kills: Math.max(0, Math.floor(stats.kills)),
    placement: Math.max(0, Math.floor(stats.placement)),
    survivalTime: Math.max(0, Math.floor(stats.survivalTime)),
    score,
  });
  saveRegistrations(regs);
  return { score };
}

/**
 * 1試合の結果を、開催中で対象モードが一致する参加登録済みの大会すべてに
 * 記録する（FortniteGame の試合終了時に呼ぶ）。1試合で複数大会に記録される
 * ことはない（期間が重なる大会は対象モードが別）が、将来の重なりにも対応する。
 */
export function recordMatchToLiveCompeteEvents(
  stats: CompeteMatchStats,
  now: Date = new Date(),
): { eventId: string; score: number }[] {
  const out: { eventId: string; score: number }[] = [];
  const touch = stats.touch ?? isTouchDevice();
  const registered = getCompeteRegistrations();
  // L-57：同じ cupGroup にタッチ限定枠が参加登録済みで開催中なら、
  // タッチ操作の試合はその枠にだけ記録する（通常枠と二重記録しない）。
  const touchCupGroups = new Set(
    registered
      .map((id) => COMPETE_EVENTS.find((e) => e.id === id))
      .filter(
        (e): e is CompeteEventDef =>
          !!e && !!e.touchOnly && !!e.cupGroup &&
          getCompeteEventStatus(e, now) === "live",
      )
      .map((e) => e.cupGroup as string),
  );
  for (const eventId of registered) {
    const event = COMPETE_EVENTS.find((e) => e.id === eventId);
    if (!event || event.mode !== stats.mode) continue;
    if (getCompeteEventStatus(event, now) !== "live") continue;
    if (
      touch &&
      !event.touchOnly &&
      event.cupGroup &&
      touchCupGroups.has(event.cupGroup)
    ) {
      continue;
    }
    const res = recordCompeteMatch(eventId, stats, now);
    if ("score" in res) out.push({ eventId, score: res.score });
  }
  return out;
}

/** 大会の合計スコア（最もスコアが高い COMPETE_COUNTED_MATCHES 試合の合計）。 */
export function calcCompeteTotalScore(reg: CompeteRegistration): number {
  return [...reg.matches]
    .map((m) => m.score)
    .sort((a, b) => b - a)
    .slice(0, COMPETE_COUNTED_MATCHES)
    .reduce((n, s) => n + s, 0);
}

/**
 * リーダーボード用のボット参加者名（本家の命名規則「二つの単語＋数字」に寄せた
 * ローカル用の名前。fortniteBots.ts の BOT_NAMES とは別に、Compete 専用の
 * 小さい一覧を使う）。ボットのスコアはイベント id を seed にした決定的な
 * 疑似スコアで、同じ大会ではいつ見ても同じ順位表になる。
 */
export const COMPETE_BOT_NAMES: string[] = [
  "GhostChicken12",
  "TurboNinja07",
  "ShadowWolf19",
  "NovaKnight88",
  "BlazeTiger27",
  "FrostFalcon64",
  "PixelPirate42",
  "StormRider31",
];

export interface CompeteLeaderboardRow {
  rank: number;
  name: string;
  isPlayer: boolean;
  totalScore: number;
  matches: number;
}

function seedFromString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * 大会のリーダーボード（0902 #11）。プレイヤー（参加登録済みの場合）と
 * ボット参加者 7名のスコアを合計スコア順に並べる。ボットのスコアは決定的な
 * 疑似スコア（実データではない）。クリエの建築コンテストは審査制のため
 * scored: false を返し、順位表は作らない。
 */
export function getCompeteLeaderboard(
  eventId: string,
): { scored: boolean; rows: CompeteLeaderboardRow[] } {
  const event = COMPETE_EVENTS.find((e) => e.id === eventId);
  if (!event) return { scored: false, rows: [] };
  if (event.mode === "creative") return { scored: false, rows: [] };
  const rng = mulberry32(seedFromString(eventId));
  const botCount = 7;
  const rows: CompeteLeaderboardRow[] = [];
  for (let i = 0; i < botCount; i++) {
    // ボット1人あたり1〜3試合、1試合30〜180点の疑似スコア。
    const matches = 1 + Math.floor(rng() * 3);
    let total = 0;
    for (let m = 0; m < matches; m++) total += 30 + Math.floor(rng() * 151);
    rows.push({
      rank: 0,
      name: COMPETE_BOT_NAMES[i % COMPETE_BOT_NAMES.length],
      isPlayer: false,
      totalScore: total,
      matches,
    });
  }
  const reg = getCompeteRegistration(eventId);
  if (reg) {
    rows.push({
      rank: 0,
      name: "あなた",
      isPlayer: true,
      totalScore: calcCompeteTotalScore(reg),
      matches: reg.matches.length,
    });
  }
  rows.sort((a, b) => b.totalScore - a.totalScore || a.name.localeCompare(b.name));
  rows.forEach((r, i) => {
    r.rank = i + 1;
  });
  return { scored: true, rows };
}

// ================= 大会報酬（L-57 Chani Cup） =================

export interface CompeteRewardState {
  reward: CompeteRewardDef;
  /** 今受け取れるか（未受け取りで条件達成）。 */
  eligible: boolean;
  /** 受け取り済みか。 */
  claimed: boolean;
  /** 現在の合計スコア（points 報酬の進捗表示用）。 */
  totalScore: number;
  /** 現在の順位（top 報酬の進捗表示用。未参加・試合なしは null）。 */
  rank: number | null;
}

/**
 * 大会報酬の状態（L-57）。points 報酬は合計スコアが到達値以上で
 * 受け取り可。top 報酬は大会終了後、順位表で入賞ライン以内なら
 * 受け取り可（開催中は順位が確定しないため受け取れない）。
 */
export function getCompeteRewardStates(
  eventId: string,
  now: Date = new Date(),
): CompeteRewardState[] {
  const event = COMPETE_EVENTS.find((e) => e.id === eventId);
  if (!event || !event.rewards) return [];
  const reg = getCompeteRegistration(eventId);
  const totalScore = reg ? calcCompeteTotalScore(reg) : 0;
  const board = getCompeteLeaderboard(eventId);
  const playerRow = board.rows.find((r) => r.isPlayer);
  const rank = reg && reg.matches.length > 0 && playerRow ? playerRow.rank : null;
  const claimed = new Set(reg?.claimedRewards ?? []);
  const ended = getCompeteEventStatus(event, now) === "ended";
  return event.rewards.map((reward) => {
    const isClaimed = claimed.has(reward.id);
    const met =
      reward.kind === "points"
        ? !!reg && totalScore >= (reward.pointThreshold ?? Infinity)
        : ended && rank !== null && rank <= (reward.topRank ?? 0);
    return {
      reward,
      eligible: met && !isClaimed,
      claimed: isClaimed,
      totalScore,
      rank,
    };
  });
}

/**
 * 受け取れる大会報酬をすべて付与する（L-57）。付与したコスメの
 * 表示名一覧を返す。受け取り済みは二重付与しない（unlock 系も冪等）。
 * 参加登録が無い・条件未達成の場合は空配列。
 */
export function claimCompeteRewards(
  eventId: string,
  now: Date = new Date(),
): string[] {
  const states = getCompeteRewardStates(eventId, now).filter((s) => s.eligible);
  if (states.length === 0) return [];
  const regs = loadRegistrations();
  const reg = regs[eventId];
  if (!reg) return [];
  const granted: string[] = [];
  for (const state of states) {
    for (const grant of state.reward.grants) {
      if (grant.kind === "skin") unlockSkin(grant.cosmeticId);
      else if (grant.kind === "pickaxe") unlockPickaxe(grant.cosmeticId);
      else unlockSpray(grant.cosmeticId);
      granted.push(grant.label);
    }
  }
  reg.claimedRewards = [
    ...new Set([
      ...(reg.claimedRewards ?? []),
      ...states.map((s) => s.reward.id),
    ]),
  ];
  saveRegistrations(regs);
  return granted;
}

// ================= 開始通知（ブックマークした大会） =================

function loadNotifiedStarts(): Record<string, string> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(COMPETE_NOTIFIED_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function saveNotifiedStarts(map: Record<string, string>): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(COMPETE_NOTIFIED_KEY, JSON.stringify(map));
  } catch {
    // 保存失敗時は無視。
  }
}

export interface CompeteStartNotification {
  eventId: string;
  name: string;
  startsAt: string;
  /** "starting-soon"＝15分以内に開始、"started"＝開始から15分以内。 */
  kind: "starting-soon" | "started";
}

/**
 * ブックマークした大会の開始通知（0902 #11）。
 * 開始15分前〜開始15分以内のブックマーク済み大会を返す。各大会は1回だけ
 * 返す（返した大会は通知済みとして保存する）。サイトを開いている間に
 * Compete 画面が定期的に呼ぶことを想定している。サイトを閉じている間の
 * 開始は通知できない（ローカル開催のため）。
 */
export function getCompeteStartNotifications(
  now: Date = new Date(),
): CompeteStartNotification[] {
  const notified = loadNotifiedStarts();
  const bookmarks = loadBookmarks();
  const out: CompeteStartNotification[] = [];
  let changed = false;
  for (const event of COMPETE_EVENTS) {
    if (!bookmarks.includes(event.id)) continue;
    if (notified[event.id]) continue;
    const start = Date.parse(event.startsAt);
    const diff = start - now.getTime();
    if (diff <= 15 * 60 * 1000 && diff > -15 * 60 * 1000) {
      out.push({
        eventId: event.id,
        name: event.name,
        startsAt: event.startsAt,
        kind: diff >= 0 ? "starting-soon" : "started",
      });
      notified[event.id] = now.toISOString();
      changed = true;
    }
  }
  if (changed) saveNotifiedStarts(notified);
  return out;
}
