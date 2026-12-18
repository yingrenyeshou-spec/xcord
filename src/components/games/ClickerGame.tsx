"use client";
// クリッカーゲーム (作り込み版 v6・リニューアル)。
// - 手動クリック / 施設による自動生産 (アイドル収入)
// - コンボ (連打で威力アップ・段階ボーナス・ゆっくり減る) / クリティカル / 金のボーナス 9 種
//   (ラッキー / フィーバー x7 / クリックスストーム / 施設フィーバー / ジャックポット / ゴールドラッシュ / ラッキーコイン / メガラッキー / コンボブースト)
// - 金の連鎖 (金のボーナスを取ると 25% で次がすぐ来る・報酬 1.5 倍)
// - 転生 (プレステージ) / 覚醒 (アセンション: 転生のさらに上のリセット)
// - 転生ショップ 13 種 / 覚醒ショップ 12 種 / 施設専用強化 / 相乗強化 / 全体強化
// - マイルストーン 30 種 / 挑戦 20 種 / クエスト 10 件 (順番に進む・報酬はボタンで受け取る) / デイリーボーナス (連続ログイン)
// - 施設 40 個 / 施設レベルはティア制で上限なし (10Lv ごとにティアアップ・+10%→+18%→+28%→+38%/Lv)
// - 研究ツリー 20 件 (永続・共鳴の系統あり) / コレクション 5 セット (施設図鑑・自動) / 日替わりセール (毎日 3 施設が半額)
// - 庭園: 種を植えて育てる (コインの種・金の種・力の種・虹の種)。作物は転生・覚醒でリセット、力の種の永続ボーナスは残る
// - コインスキン 12 種 (見た目のみ) / 称号 18 個 (実績から計算)
// - コストの指数的スケーリング・一括購入 (×1 / ×10 / 最大) / 買える施設をまとめて買う
// - 実時間ベースのオフライン収入 (タブを閉じていた時間ぶんを上限つきで回収)
// - バージョン付きセーブ (v6・旧バージョンのセーブは読み込み時に破棄する。リニューアル前の記録は消える) + 破損データからの安全な復元
// - 効果音 (WebAudio のみ・音源ファイルなし。クリック音はコンボで音程が上がる。ミュート可)
// - 演出は控えめに: 全画面フラッシュなし・紙吹雪は転生/覚醒のみ・演出トグル (しっかり/控えめ)
// - パフォーマンス: 生産は 100ms ごとに溜めて 500ms ごとに反映、ショップの行は memo 化、
//   行の買い物の可否は 500ms 間引きした表示用コイン (shopSnap) で判定する
// 進捗は localStorage が正本で、ログイン時はアカウント同期でサーバーにも保存する
// (src/lib/accountSync.ts の saveProgress/loadProgress。競合は lastSeen が新しい方を勝ち)。
// オフライン時は localStorage に留め、復帰時に送る。
// 累計獲得は gameStats の updateScoreRecord("clicker:total") にも同期し、
// 既存の実績「小金持ち」「成金」を解除できるようにしている。
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import TopBannerCenter from "@/components/TopBannerCenter";
import FullscreenCallBar from "@/components/FullscreenCallBar";
import { updateScoreRecord, resetClickerRecord } from "@/lib/gameStats";
import { flushPendingSaves, loadProgress, saveProgress } from "@/lib/accountSync";
import {
  CLICKER_SERVER_SAVE_MS,
  SAVE_KEY,
  SAVE_VERSION,
  emptySave,
  hasValidClickerSave,
  loadClickerSave,
  parseClickerSave,
  pickClickerSave,
  saveClickerSave,
  saveTranscendBackup,
  type ClickerStyle,
  type Save,
} from "@/lib/clickerSave";
import { TIER_ICONS, tierForGame, type TierId } from "@/lib/rankTiers";
import {
  ASCENSION_BONUS_PER_COUNT,
  ASCENSION_MIN_PRESTIGES,
  ASCENSION_MIN_TOTAL,
  ASCENSION_SHOP,
  CHALLENGES,
  CLICK_UPGRADES,
  COIN_SKINS,
  COLLECTION_SETS,
  DAILY_BASE_MIN,
  FACILITY_UPGRADES,
  GENERATORS,
  GARDEN_PLOTS,
  GARDEN_PROD_CAP,
  GARDEN_SEEDS,
  GEN_CATEGORIES,
  GEN_LEVEL_MAX,
  GEN_LEVEL_TIER_NAMES,
  GLOBAL_UPGRADES,
  MILESTONES,
  PRESTIGE_MIN_TOTAL,
  PRESTIGE_SHOP,
  QUESTS,
  RESEARCH,
  RESEARCH_GROUPS,
  SYNERGY_UPGRADES,
  TITLES,
  TRANSCEND_MAX_TIER,
  ascensionGain,
  ascensionShopCost,
  canTranscend,
  clickerCompletion,
  collectionProgress,
  currentTitle,
  dailyDeals,
  dailyDealDiscount,
  dailyReward,
  genLevelBonus,
  genLevelCost,
  genLevelTier,
  prestigeShopCost,
  questProgress,
  tierMult,
  tierName,
  titleUnlocked,
  type AscensionShopItem,
  type Challenge,
  type CoinSkin,
  type CollectionSet,
  type GardenSeed,
  type Generator,
  type GlobalUpgrade,
  type PrestigeShopItem,
  type Quest,
  type ResearchItem,
  type SynergyUpgrade,
} from "@/lib/clickerContent";
/** 裏技 C1/C2（Team C）：777回目のクリック／コンボ111。判定は純粋関数に寄せてある。 */
import {
  checkLuckySeven,
  checkRepeatingCombo,
  luckySevenReward,
  markLuckySevenClaimed,
  repeatingComboBonus,
} from "@/lib/clickerSecrets";
import { BarChart3, ChevronDown, ChevronRight, Coins, Crown, FlaskConical, Flame, Gem, Gift, Lock, Maximize, Medal, Minimize, MousePointerClick, RotateCcw, Sparkles, Sprout, Star, Target, Timer, TrendingUp, Trophy, Wrench, type LucideIcon } from "lucide-react";

/** 効果音の ON/OFF の保存キー。ゲームのセーブとは別キー。 */
const SOUND_KEY = "xcord.clicker.sound";
/** 演出設定 (しっかり/控えめ) の保存キー。ゲームのセーブとは別キー。 */
const EFFECTS_KEY = "xcord.clicker.effects";
const TICK_MS = 100;

/** 勝負の状態 (賭け金は開始時に所持金から引かれる)。 */
type Wager = { bet: number; endsAt: number; clicks: number; rate: number };
/** ローカルセーブ (SAVE_KEY) の持ち主 (ユーザーID or "guest") を記録するキー。 */
const SAVE_OWNER_KEY = "xcord.clicker.save.owner";
const saveStashKey = (owner: string) => `xcord.clicker.save.${owner}`;
const wagerStorageKey = (owner: string) => `xcord.clicker.wager.${owner}`;

/**
 * 2026-12-18 日次 #4: ローカルセーブは1枠しかないため、持ち主が変わったら
 * 前の持ち主のセーブを退避し、新しい持ち主の退避分 (あれば) を戻す。
 * これをしないと A→B 切替で A の進捗が B の候補になり、B のサーバー
 * セーブへ上書きされる。未ログイン ("guest") → ログイン時は、その端末で
 * 遊んだ進捗を引き継ぐ (そのアカウントの退避分がある場合を除く)。
 */
function prepareLocalSaveForOwner(owner: string): void {
  try {
    const prevOwner = window.localStorage.getItem(SAVE_OWNER_KEY);
    if (prevOwner && prevOwner !== owner) {
      const adoptPrev =
        (prevOwner === "guest" || prevOwner === "auth") &&
        owner !== "guest" &&
        !window.localStorage.getItem(saveStashKey(owner));
      if (!adoptPrev) {
        const raw = window.localStorage.getItem(SAVE_KEY);
        if (raw) window.localStorage.setItem(saveStashKey(prevOwner), raw);
        const stash = window.localStorage.getItem(saveStashKey(owner));
        if (stash) window.localStorage.setItem(SAVE_KEY, stash);
        else window.localStorage.removeItem(SAVE_KEY);
      }
    }
    window.localStorage.setItem(SAVE_OWNER_KEY, owner);
  } catch {
    /* localStorage が使えなくても遊べる */
  }
}

/**
 * 2026-12-18 日次 #20: 勝負中に閉じても賭け金が没収されないよう、
 * 勝負の状態を持ち主ごとに保存する。再開時に残り時間があれば続行し、
 * 切れていれば賭け金を返金する (閉じている間はクリックできないため)。
 */
function persistWager(owner: string | null, w: Wager | null): void {
  if (!owner) return;
  try {
    if (w) window.localStorage.setItem(wagerStorageKey(owner), JSON.stringify(w));
    else window.localStorage.removeItem(wagerStorageKey(owner));
  } catch {
    /* 保存できなくても遊べる */
  }
}

function readWager(owner: string): Wager | null {
  try {
    const raw = window.localStorage.getItem(wagerStorageKey(owner));
    if (!raw) return null;
    const w = JSON.parse(raw) as Partial<Wager>;
    if (
      typeof w.bet !== "number" || !Number.isFinite(w.bet) || w.bet <= 0 ||
      typeof w.endsAt !== "number" || !Number.isFinite(w.endsAt) ||
      typeof w.clicks !== "number" || !Number.isFinite(w.clicks) || w.clicks < 0 ||
      typeof w.rate !== "number" || !Number.isFinite(w.rate)
    ) return null;
    return { bet: w.bet, endsAt: w.endsAt, clicks: Math.floor(w.clicks), rate: w.rate };
  } catch {
    return null;
  }
}
/** コンボが続く猶予 (この間隔以内にクリックするとコンボ継続) */
const COMBO_WINDOW_MS = 1500;
/** コンボブースト中の猶予倍率 */
const COMBO_BOOST_WINDOW_MULT = 2;
/** コンボが切れたあとの減り方 (毎秒この数だけ減る。いきなり 0 にはならない) */
const COMBO_DECAY_PER_SEC = 30;
/** コンボ 1 あたりの威力加算 (2026-11-27: 増えやすすぎたため 0.02 → 0.005) */
const COMBO_PER_CLICK = 0.005;
/** コンボ上限の初期値 */
const COMBO_BASE_CAP = 200;
/** コンボ段階ボーナス: 到達した段階で即コイン (クリック威力の倍率) + 通知 */
const COMBO_TIERS: { at: number; bonus: number; label: string }[] = [
  { at: 50, bonus: 10, label: "コンボ 50！" },
  { at: 100, bonus: 25, label: "コンボ 100！" },
  { at: 200, bonus: 50, label: "コンボ 200！" },
  { at: 300, bonus: 100, label: "コンボ 300！" },
  { at: 500, bonus: 200, label: "コンボ 500！" },
];
/** コンボ 100 以上でクリック威力 1.5 倍、300 以上で 2 倍 */
const COMBO_SURGE_100 = 1.5;
const COMBO_SURGE_300 = 2;
/** 転生ボーナスの逓減制 (2026-11-23: 転生ポイントのバランス修正)。
 * 1〜5回目は +20%/回、6〜15回目は +10%/回、16回目以降は +5%/回。
 * 序盤の手応えはそのままに、転生の連打だけで簡単になりすぎるのを抑える。 */
function prestigeMultForCount(prestiges: number): number {
  const n = Math.max(0, Math.floor(prestiges));
  return 1 + 0.2 * Math.min(n, 5) + 0.1 * Math.min(Math.max(n - 5, 0), 10) + 0.05 * Math.max(n - 15, 0);
}
/** 転生ボーナスの合計%表示用。 */
function prestigeBonusPercent(prestiges: number): number {
  return Math.round((prestigeMultForCount(prestiges) - 1) * 100);
}
/** 転生に必要な「今回の転生での累計獲得」 (2026-11-23: 転生回数でスケール)。
 * 1回目は 100万のまま。回数を重ねるほど要求量が 1.35 倍ずつ増え、
 * 永続倍率が上がっても転生の所要時間が秒単位まで崩壊しないようにする。
 * 覚醒で転生回数がリセットされると要求量も最初からになる。 */
function prestigeMinTotalForCount(prestiges: number): number {
  return PRESTIGE_MIN_TOTAL * Math.pow(1.35, Math.max(0, Math.floor(prestiges)));
}
/** 転生ポイントの獲得量 (要求量スケール込み)。
 * 式は clickerContent.ts の prestigeGain と同じ 4乗根
 * (floor((今回の累計獲得 / 要求量)^0.25) + 1) で、要求量だけが転生回数で変わる。
 * 最低ラインでの転生は常に 2pt。 */
function effectivePrestigeGain(totalEarnedRun: number, prestiges: number): number {
  const min = prestigeMinTotalForCount(prestiges);
  if (totalEarnedRun < min) return 0;
  return Math.floor(Math.pow(totalEarnedRun / min, 0.25)) + 1;
}
/** オフライン収入の上限の初期値 (時間) */
const OFFLINE_BASE_HOURS = 8;
/** 金のボーナスの表示時間 */
const GOLDEN_VISIBLE_MS = 13_000;
/** フィーバーの持続時間 (秒) と生産倍率 (2026-11-27: 増えやすすぎたため x7 → x3) */
const FRENZY_SECONDS = 30;
const FRENZY_MULT = 3;
/** クリティカル: 5% の確率でクリック威力 10 倍 */
const CRIT_CHANCE = 0.05;
const CRIT_MULT = 10;
/** クリックスストーム: 15 秒間クリック威力 5 倍 (2026-11-27: 増えやすすぎたため x10 → x5) */
const CLICK_STORM_SECONDS = 15;
const CLICK_STORM_MULT = 5;
/** 施設フィーバー: 30 秒間その施設の生産 10 倍 */
const BUILDING_FRENZY_SECONDS = 30;
const BUILDING_FRENZY_MULT = 10;
/** ラッキーコイン: 5 秒しか表示されない (急いでタップ) */
const LUCKY_COIN_VISIBLE_MS = 5_000;
/** ゴールドラッシュ: 60 秒間 生産 x3 */
const GOLD_RUSH_SECONDS = 60;
const GOLD_RUSH_MULT = 3;
/** ジャックポット: 3 時間ぶんの生産 (所持金の 25% が上限) */
const JACKPOT_MINUTES = 180;
/** メガラッキー: 10 分ぶんの生産 (所持金の 50% が上限) */
const MEGA_LUCKY_MINUTES = 600;
/** コンボブースト: 30 秒間 コンボの猶予 2 倍・コンボ上限 2 倍 */
const COMBO_BOOST_SECONDS = 30;
/** 金のボーナスの出現間隔 (秒・基本)。金のボーナス出現率で割って短くなる */
const GOLDEN_SPAWN_MIN_S = 45;
const GOLDEN_SPAWN_MAX_S = 120;
/** 金の連鎖: 金のボーナスを取るとこの確率で次が 10〜20 秒後に来る (報酬 1.5 倍) */
const GOLDEN_CHAIN_CHANCE = 0.25;
const GOLDEN_CHAIN_MULT = 1.5;

type GoldenType = "lucky" | "frenzy" | "clickStorm" | "buildingFrenzy" | "jackpot" | "goldRush" | "luckyCoin" | "megaLucky" | "comboBoost";

const GOLDEN_META: Record<GoldenType, { icon: string; label: string; chip: string }> = {
  lucky: { icon: "🌟", label: "金のボーナス", chip: "bg-gradient-to-br from-yellow-200 via-amber-400 to-orange-500 shadow-amber-500/50" },
  frenzy: { icon: "🔥", label: "フィーバー", chip: "bg-gradient-to-br from-red-300 via-orange-500 to-rose-600 shadow-orange-500/50" },
  clickStorm: { icon: "⚡", label: "クリックスストーム", chip: "bg-gradient-to-br from-cyan-200 via-sky-400 to-blue-600 shadow-sky-500/50" },
  buildingFrenzy: { icon: "🏭", label: "施設フィーバー", chip: "bg-gradient-to-br from-violet-300 via-purple-500 to-fuchsia-600 shadow-purple-500/50" },
  jackpot: { icon: "🎰", label: "ジャックポット", chip: "bg-gradient-to-br from-fuchsia-300 via-pink-500 to-purple-600 shadow-pink-500/50" },
  goldRush: { icon: "💰", label: "ゴールドラッシュ", chip: "bg-gradient-to-br from-amber-200 via-yellow-400 to-orange-500 shadow-amber-500/50" },
  luckyCoin: { icon: "🪙", label: "ラッキーコイン", chip: "bg-gradient-to-br from-yellow-100 via-amber-300 to-yellow-500 shadow-yellow-400/60" },
  megaLucky: { icon: "💎", label: "メガラッキー", chip: "bg-gradient-to-br from-cyan-100 via-sky-300 to-blue-500 shadow-sky-400/60" },
  comboBoost: { icon: "🌀", label: "コンボブースト", chip: "bg-gradient-to-br from-orange-200 via-amber-400 to-red-500 shadow-amber-500/50" },
};

/** 金のボーナスの出現率上限 (P0-2: 無限に積み上がると 0.1〜0.3 秒間隔で常駐化するため)。 */
const GOLDEN_RATE_CAP = 25;
/** スキル型ゴールデンのタイミング周期。リングの光 (animate-ping = 1秒) と同じ周期で、光が一番強い瞬間が周期の始まり。 */
const GOLDEN_TIMING_CYCLE_MS = 1000;
/** 周期のうち最初の 20% がジャスト (×3)、45% までがグッド (×2)。外しても通常報酬。 */
const GOLDEN_TIMING_PERFECT = 0.2;
const GOLDEN_TIMING_GOOD = 0.45;

/** 勝負：賭け金は所持金の最大 10% まで。60 秒間クリックして結果を決める (運だけではない)。 */
const WAGER_SECONDS = 60;
const WAGER_MAX_RATE = 0.1 as const;
const WAGER_CLICKS_SMALL = 15; // 小成功 (元金が戻る) のしきい値
const WAGER_CLICKS_WIN = 30; // 成功 (賭け金×1.2 + 生産×1.2) のしきい値
const WAGER_CLICKS_BIG = 60; // 大成功 (賭け金×1.5 + 生産×1.5) のしきい値
const WAGER_BIG_RETURN = 1.5;
const WAGER_WIN_RETURN = 1.2;
const WAGER_BIG_BOOST = 1.5;
const WAGER_WIN_BOOST = 1.2;
const WAGER_BOOST_SECONDS = 60;
/** 復帰ブースト：4 時間以上ぶりの復帰で 5 分間 生産×1.5 (ハンデ)。 */
const RETURN_BOOST_HOURS = 4;
const RETURN_BOOST_MULT = 1.5;
const RETURN_BOOST_SECONDS = 300;
/** 再出発ブースト：転生直後は 3 分間、覚醒直後は 5 分間 生産×2 (立ち上がりを速く)。 */
const REBIRTH_BOOST_MULT = 2;
const PRESTIGE_BOOST_SECONDS = 180;
const ASCENSION_BOOST_SECONDS = 300;

const CLICKER_STYLES: Record<ClickerStyle, { name: string; desc: string; click: number; prod: number; golden: number }> = {
  balanced: { name: "バランス型", desc: "クリック・生産・金のボーナスなし", click: 1, prod: 1, golden: 1 },
  click: { name: "連打型", desc: "クリック ×2・生産 ×0.8", click: 2, prod: 0.8, golden: 1 },
  idle: { name: "放置型", desc: "生産 ×2・クリック ×0.8", click: 0.8, prod: 2, golden: 1 },
  event: { name: "イベント型", desc: "金のボーナス ×2・クリック/生産 ×0.9", click: 0.9, prod: 0.9, golden: 2 },
};

function cost(base: number, growth: number, owned: number, count: number): number {
  if (count <= 0) return Infinity;
  const first = base * Math.pow(growth, owned);
  if (growth === 1) return first * count;
  return first * (Math.pow(growth, count) - 1) / (growth - 1);
}

function maxAffordable(base: number, growth: number, owned: number, coins: number): number {
  // 二分探索 (大きな所持数でも誤差が出ない)
  let lo = 0;
  let hi = 1;
  while (hi < 100_000 && cost(base, growth, owned, hi) <= coins) hi *= 2;
  hi = Math.min(hi, 100_000);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (cost(base, growth, owned, mid) <= coins) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return "0";
  // 10,000 未満は正確な整数で表示する (4,009 が "4.01K" になって
  // 10 コイン増えるまで表示が動かず「止まって見える」のを直す。2026-11-27)。
  if (n < 10) return n % 1 === 0 ? n.toFixed(0) : n.toFixed(1);
  if (n < 10000) return Math.floor(n).toLocaleString("en-US");
  const units = ["", "K", "M", "B", "T", "Qa", "Qi", "Sx", "Sp", "Oc", "No", "Dc", "Ud", "Dd", "Td"];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i += 1;
  }
  // 単位の上限 (Td) を超えたら指数表記にフォールバックする。
  // 以前は 50000Td のように桁が溢れて読めない表示になっていた。
  if (v >= 1000) return n.toExponential(2);
  return `${v.toFixed(v < 10 ? 2 : v < 100 ? 1 : 0)}${units[i]}`;
}

function formatDuration(sec: number): string {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}時間${m}分`;
  if (m > 0) return `${m}分${s % 60}秒`;
  return `${s}秒`;
}

/** 効果音 (WebAudio のみ・音源ファイルなし)。ユーザー操作のあとにだけ鳴らす。 */
let clickerAudioCtx: AudioContext | null = null;
function clickerTone(freq: number, durSec: number, type: OscillatorType, vol: number, delaySec = 0) {
  if (typeof window === "undefined") return;
  try {
    clickerAudioCtx ??= new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    const ctx = clickerAudioCtx;
    if (ctx.state === "suspended") void ctx.resume();
    const t0 = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + durSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + durSec + 0.02);
  } catch {
    /* 音が出なくても遊べる */
  }
}
/** クリック音。コンボが高いほど音程が上がる (ドーパミン用)。 */
function playClickSound(combo: number, quiet: boolean) {
  const base = 440 + Math.min(combo, 200) * 2;
  clickerTone(base, 0.06, "triangle", quiet ? 0.012 : 0.03);
}
/** クリティカル・金のボーナス・目標達成・転生の合図音。 */
function playChime(kind: "crit" | "golden" | "milestone" | "prestige", quiet: boolean) {
  const vol = quiet ? 0.02 : 0.05;
  if (kind === "crit") {
    clickerTone(1318, 0.12, "sine", vol);
    clickerTone(1760, 0.18, "sine", vol, 0.07);
  } else if (kind === "golden") {
    clickerTone(880, 0.12, "sine", vol);
    clickerTone(1174, 0.12, "sine", vol, 0.08);
    clickerTone(1568, 0.2, "sine", vol, 0.16);
  } else if (kind === "milestone") {
    clickerTone(523, 0.12, "triangle", vol);
    clickerTone(659, 0.12, "triangle", vol, 0.09);
    clickerTone(784, 0.12, "triangle", vol, 0.18);
    clickerTone(1046, 0.25, "triangle", vol, 0.27);
  } else {
    clickerTone(392, 0.14, "triangle", vol);
    clickerTone(523, 0.14, "triangle", vol, 0.1);
    clickerTone(659, 0.14, "triangle", vol, 0.2);
    clickerTone(784, 0.14, "triangle", vol, 0.3);
    clickerTone(1046, 0.3, "triangle", vol, 0.4);
  }
}

type Mults = {
  clickMult: number;
  prodMult: number;
  goldenRate: number;
  comboCap: number;
  offlineCapHours: number;
  /** クリック威力に加算する毎秒生産の割合 (0 = なし) */
  clickSyncRate: number;
  /** クリティカル率 (転生ショップ p_crit・研究 r_crit1 で上がる)。 */
  critChance: number;
  /** クリティカル倍率 (転生ショップ p_critMult・覚醒ショップ a_critMult で上がる)。 */
  critMult: number;
};

/** 転生・覚醒・マイルストーン・挑戦・ショップ・全体強化から倍率をまとめて計算する。 */
function computeMults(
  s: Pick<
    Save,
    | "prestiges"
    | "milestones"
    | "challenges"
    | "prestigeShop"
    | "globalUps"
    | "ascensions"
    | "ascensionShop"
    | "gens"
    | "research"
    | "gardenProdBonus"
    | "style"
    | "tier"
  >,
): Mults {
  let mClick = 1;
  let mProd = 1;
  let mGolden = 1;
  let mCombo = 1;
  let mOffline = 0;
  let critChanceBonus = 0;
  const applyReward = (kind: string, value: number) => {
    if (kind === "click") mClick *= value;
    else if (kind === "prod") mProd *= value;
    else if (kind === "golden") mGolden *= value;
    else if (kind === "combo") mCombo *= value;
    else if (kind === "offline") mOffline += value;
  };
  for (const id of s.milestones) {
    const m = MILESTONES.find((x) => x.id === id);
    if (m) applyReward(m.reward.kind, m.reward.value);
  }
  for (const id of s.challenges) {
    const c = CHALLENGES.find((x) => x.id === id);
    if (c) applyReward(c.reward.kind, c.reward.value);
  }
  // コレクション (施設図鑑): 施設をそろえると自動で永続ボーナス。セーブ項目は不要。
  for (const set of COLLECTION_SETS) {
    if (collectionProgress(set, s.gens).done) {
      for (const rw of set.rewards) applyReward(rw.kind, rw.value);
    }
  }
  // 研究ツリー: 永続ボーナス。転生・覚醒でも消えない。
  // "synergy" (共鳴の研究) は全生産に折り込む。
  for (const r of RESEARCH) {
    if (!s.research?.[r.id]) continue;
    if (r.kind === "critChance") critChanceBonus += r.value;
    else if (r.kind === "synergy") applyReward("prod", r.value);
    else applyReward(r.kind, r.value);
  }
  const shop = (id: string) => s.prestigeShop[id] ?? 0;
  const aShop = (id: string) => s.ascensionShop[id] ?? 0;
  // 転生・覚醒ショップを種類ごとにまとめて計算する (新しい商品を追加してもここは触らない)。
  const shopFactor = (kind: string) => {
    let f = 1;
    for (const it of PRESTIGE_SHOP) if (it.kind === kind) f *= 1 + it.valuePerLevel * shop(it.id);
    for (const it of ASCENSION_SHOP) if (it.kind === kind) f *= 1 + it.valuePerLevel * aShop(it.id);
    return f;
  };
  const shopAdd = (kind: string) => {
    let v = 0;
    for (const it of PRESTIGE_SHOP) if (it.kind === kind) v += it.valuePerLevel * shop(it.id);
    for (const it of ASCENSION_SHOP) if (it.kind === kind) v += it.valuePerLevel * aShop(it.id);
    return v;
  };
  const prestigeMult = prestigeMultForCount(s.prestiges);
  const ascensionMult = 1 + s.ascensions * ASCENSION_BONUS_PER_COUNT;
  // 超越ティア: ティアごとにクリック・全生産が永続で 2 倍 (ティア1 = ×2)。
  const tMult = tierMult(s.tier ?? 0);
  // プレイスタイル (型): 得意を伸ばし、苦手を少し弱くする。
  const sty = CLICKER_STYLES[s.style ?? "balanced"];
  const clickMult =
    prestigeMult *
    ascensionMult *
    tMult *
    mClick *
    shopFactor("click") *
    sty.click *
    (s.globalUps["g_click2"] ? 2 : 1) *
    (s.globalUps["g_click5"] ? 5 : 1) *
    (s.globalUps["g_click10"] ? 10 : 1);
  const prodMult =
    prestigeMult *
    ascensionMult *
    tMult *
    mProd *
    shopFactor("prod") *
    sty.prod *
    (1 + s.gardenProdBonus) *
    (s.globalUps["g_prod2"] ? 2 : 1) *
    (s.globalUps["g_prod2b"] ? 2 : 1) *
    (s.globalUps["g_prod3"] ? 3 : 1) *
    (s.globalUps["g_prod4"] ? 3 : 1);
  // P0-2: 出現率に上限を設ける (無限に積み上がると 0.1〜0.3 秒間隔で常駐化するため)。
  const goldenRate = Math.min(
    mGolden * shopFactor("golden") * sty.golden * (s.globalUps["g_luck"] ? 2 : 1) * (s.globalUps["g_luck2"] ? 2 : 1),
    GOLDEN_RATE_CAP,
  );
  const comboCap =
    Math.floor(COMBO_BASE_CAP * mCombo * shopFactor("combo")) +
    (s.globalUps["g_combo"] ? 100 : 0) +
    (s.globalUps["g_combo2"] ? 200 : 0);
  const offlineCapHours =
    OFFLINE_BASE_HOURS +
    mOffline +
    shopAdd("offline") +
    (s.globalUps["g_off12"] ? 4 : 0) +
    (s.globalUps["g_off24"] ? 4 : 0) +
    (s.globalUps["g_off48"] ? 8 : 0) +
    (s.globalUps["g_off96"] ? 16 : 0);
  // クリックの生産連動 (v6: 基本 0.1% が常時つく。2026-11-27: 増えやすすぎたため 0.2% → 0.1%)。
  const clickSyncRate = 0.001 + (s.globalUps["g_clickSync"] ? 0.01 : 0) + (s.globalUps["g_clickSync2"] ? 0.03 : 0);
  const critChance = CRIT_CHANCE + shopAdd("crit") + critChanceBonus;
  const critMult = CRIT_MULT + shopAdd("critMult");
  return { clickMult, prodMult, goldenRate, comboCap, offlineCapHours, clickSyncRate, critChance, critMult };
}

/** 施設 1 個あたりの倍率 (施設レベル +10〜38%/Lv・専用強化 ×2 と相乗強化)。 */
function genMult(genId: string, s: Pick<Save, "genUps" | "synergyUps" | "gens" | "genLevels">): number {
  // 施設レベルはティア制 (Lv.1〜10: +10%/Lv、11〜20: +18%/Lv、21〜30: +28%/Lv、31〜: +38%/Lv)。
  let m = 1 + genLevelBonus((s.genLevels ?? {})[genId] ?? 0);
  for (const u of FACILITY_UPGRADES) {
    if (u.genId === genId && (s.genUps[u.id] ?? 0) > 0) m *= u.mult;
  }
  for (const u of SYNERGY_UPGRADES) {
    if (u.genId === genId && (s.synergyUps[u.id] ?? 0) > 0) {
      const source = s.gens[u.sourceGenId] ?? 0;
      m *= Math.min(1 + u.perCount * source, u.cap);
    }
  }
  return m;
}

/** 毎秒生産 (施設フィーバー中の施設は 10 倍)。 */
function computePerSecond(
  s: Pick<Save, "gens" | "genUps" | "synergyUps" | "genLevels">,
  prodMult: number,
  buildingFrenzyGenId: string | null,
): number {
  let rate = 0;
  for (const g of GENERATORS) {
    let r = (s.gens[g.id] ?? 0) * g.rate * genMult(g.id, s);
    if (buildingFrenzyGenId === g.id) r *= BUILDING_FRENZY_MULT;
    rate += r;
  }
  return rate * prodMult;
}

/** 「次の目標」: いちばん近い未達成の目標を最大 3 つ返す (タップで該当タブに移動できる)。 */
function nextGoals(s: Save): { label: string; remaining: number; total: number; tab: Tab }[] {
  const candidates: { label: string; remaining: number; total: number; tab: Tab }[] = [];
  const locked = GENERATORS.find((g) => (s.gens[g.id] ?? 0) === 0 && s.totalEarned < g.unlockAt);
  if (locked) candidates.push({ label: `${locked.name}の解放`, remaining: locked.unlockAt - s.totalEarned, total: locked.unlockAt, tab: "play" });
  let bestGen: { label: string; remaining: number; total: number; tab: Tab } | null = null;
  for (const g of GENERATORS) {
    const owned = s.gens[g.id] ?? 0;
    if (s.totalEarned < g.unlockAt && owned === 0) continue;
    const c = cost(g.baseCost, g.growth, owned, 1);
    if (c > s.coins) {
      const r = c - s.coins;
      if (!bestGen || r < bestGen.remaining) bestGen = { label: `${g.name}を買う`, remaining: r, total: c, tab: "play" };
    }
  }
  if (bestGen) candidates.push(bestGen);
  const ms = MILESTONES.find((m) => !s.milestones.includes(m.id));
  if (ms) candidates.push({ label: `目標「${ms.title}」`, remaining: ms.target - s.totalEarned, total: ms.target, tab: "milestone" });
  if (effectivePrestigeGain(s.totalEarnedRun, s.prestiges) <= 0) {
    const pMin = prestigeMinTotalForCount(s.prestiges);
    candidates.push({ label: "転生", remaining: pMin - s.totalEarnedRun, total: pMin, tab: "prestige" });
  }
  if (candidates.length === 0) return [];
  candidates.sort((a, b) => a.remaining - b.remaining);
  return candidates.slice(0, 3);
}

type Tab = "play" | "upgrade" | "research" | "garden" | "prestige" | "milestone" | "challenge" | "stats";

const TABS: { id: Tab; label: string; icon: React.ReactNode }[] = [
  { id: "play", label: "施設", icon: <TrendingUp size={13} /> },
  { id: "upgrade", label: "強化", icon: <Wrench size={13} /> },
  { id: "research", label: "研究", icon: <FlaskConical size={13} /> },
  { id: "garden", label: "庭園", icon: <Sprout size={13} /> },
  { id: "prestige", label: "転生", icon: <RotateCcw size={13} /> },
  { id: "milestone", label: "目標", icon: <Trophy size={13} /> },
  { id: "challenge", label: "挑戦", icon: <Target size={13} /> },
  { id: "stats", label: "記録", icon: <BarChart3 size={13} /> },
];

// ---- ショップの行 (memo 化) ----
// 親が 100ms ごとに再描画されても、行の props が変わらなければ再描画しない。
// 行が見るコインは 500ms 間引きした shopSnap なので、クリックや生産ティックでは
// 行は再描画されず、フラッシュ (500ms ごと) か買い物・タブ切替のときだけ描画される。

type FacilityRowProps = {
  g: Generator;
  owned: number;
  shopSnap: { coins: number; totalEarned: number };
  buyAmount: 1 | 10 | 100;
  genUps: Record<string, number>;
  synergyUps: Record<string, number>;
  gens: Record<string, number>;
  genLevels: Record<string, number>;
  prodMult: number;
  effPerSecond: number;
  discount: number;
  buildingFrenzyGenId: string | null;
  flash: boolean;
  onBuy: (g: Generator, amount: 1 | 10 | 100) => void;
  onLevelUp: (g: Generator) => void;
};

const FacilityRow = memo(function FacilityRow({
  g,
  owned,
  shopSnap,
  buyAmount,
  genUps,
  synergyUps,
  gens,
  genLevels,
  prodMult,
  effPerSecond,
  discount,
  buildingFrenzyGenId,
  flash,
  onBuy,
  onLevelUp,
}: FacilityRowProps) {
  const n = buyAmount === 100 ? maxAffordable(g.baseCost, g.growth, owned, shopSnap.coins / discount) : buyAmount;
  const c = cost(g.baseCost, g.growth, owned, n) * discount;
  const canBuy = n > 0 && c <= shopSnap.coins;
  const affordProgress = Number.isFinite(c) && c > 0 ? Math.min(1, shopSnap.coins / c) : 0;
  const perUnit = g.rate * genMult(g.id, { genUps, synergyUps, gens, genLevels }) * prodMult * (buildingFrenzyGenId === g.id ? BUILDING_FRENZY_MULT : 1);
  const level = genLevels[g.id] ?? 0;
  const levelCost = genLevelCost(g, level);
  const canLevelUp = owned > 0 && levelCost <= shopSnap.coins;
  const tier = genLevelTier(level);
  const tierName = GEN_LEVEL_TIER_NAMES[tier];
  const nextTier = genLevelTier(level + 1);
  const tierUpNext = nextTier > tier;
  const timeToAfford = !canBuy && n > 0 && effPerSecond > 0 ? (c - shopSnap.coins) / effPerSecond : null;
  return (
    <div
      className={`rounded-2xl border transition-colors ${
        flash ? "ring-2 ring-amber-300 shadow-[0_0_24px_rgba(251,191,36,0.45)]" : ""
      } ${canBuy ? "game-chip hover:border-white/50" : "bg-white/5 border-white/10 opacity-60"}`}
    >
      <button type="button" disabled={!canBuy} onClick={() => onBuy(g, buyAmount)} className="w-full text-left p-3 pb-2">
        <span className="flex items-center gap-3">
          <span className="text-2xl w-9 text-center shrink-0" aria-hidden>
            {g.icon}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-bold text-white truncate">
              {g.name}{" "}
              <span key={owned} className="inline-block text-white/70 font-normal tabular-nums" style={flash ? { animation: "buyPop 0.4s ease-out" } : undefined}>
                ×{owned}
              </span>
              {discount < 1 && <span className="ml-1 rounded-full bg-amber-400 text-amber-950 text-[10px] font-black px-1.5 py-0.5">本日半額！</span>}
            </span>
            <span className="block text-[11px] text-white/70 truncate">{g.desc}</span>
            <span className="block text-[11px] text-white/70 tabular-nums mt-0.5">
              1個あたり 毎秒 +{formatNumber(perUnit)}
              {owned > 0 && ` ・ 合計 毎秒 +${formatNumber(perUnit * owned)}`}
            </span>
          </span>
          <span className="text-right shrink-0">
            <span className={`block text-sm font-black tabular-nums ${canBuy ? "text-amber-300" : "text-white/40"}`}>
              {n > 0 ? formatNumber(c) : "―"}
            </span>
            <span className="block text-[10px] text-white/45">{buyAmount === 100 ? `×${n}` : `×${buyAmount}`}</span>
            {flash && (
              <span className="block text-[10px] font-black text-amber-300" style={{ animation: "buyPop 0.4s ease-out" }}>
                購入！🎉
              </span>
            )}
            {!canBuy && n > 0 && affordProgress >= 0.8 && (
              <span className="block text-[10px] font-bold text-amber-300 animate-pulse">もう少し！ あと {formatNumber(c - shopSnap.coins)}</span>
            )}
            {!canBuy && n > 0 && affordProgress < 0.8 && (
              <span className="block text-[10px] text-white/45">
                あと {formatNumber(c - shopSnap.coins)}
                {timeToAfford !== null && timeToAfford < 86400 * 30 ? `（約${formatDuration(timeToAfford)}）` : ""}
              </span>
            )}
          </span>
        </span>
        <span className="block mt-2 h-1 rounded-full bg-white/10 overflow-hidden">
          <span className={`block h-full rounded-full ${canBuy ? "bg-amber-400" : "bg-white/30"}`} style={{ width: `${Math.round(affordProgress * 100)}%` }} />
        </span>
      </button>
      {/* 施設レベル (ティア制で上限なし) */}
      <div className="flex items-center justify-between gap-2 px-3 pb-3">
        <span className="text-[11px] font-bold text-white/70 tabular-nums">
          施設レベル Lv.{level}（{tierName}・生産 +{Math.round(genLevelBonus(level) * 100)}%）
          {tierUpNext && <span className="font-normal text-amber-300"> 次で{GEN_LEVEL_TIER_NAMES[nextTier]}にティアアップ！</span>}
        </span>
        {owned === 0 ? (
          <span className="text-[11px] text-white/60">施設を買うとレベルアップできるよ</span>
        ) : (
          <button
            type="button"
            disabled={!canLevelUp}
            onClick={() => onLevelUp(g)}
            className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-black tabular-nums ${
              canLevelUp ? "bg-amber-400 text-amber-950" : "bg-white/10 text-white/50"
            }`}
          >
            ⬆ レベルアップ {formatNumber(levelCost)}
          </button>
        )}
      </div>
    </div>
  );
});

type ClickUpgradeRowProps = {
  u: (typeof CLICK_UPGRADES)[number];
  owned: number;
  shopCoins: number;
  onBuy: (u: (typeof CLICK_UPGRADES)[number]) => void;
};

const ClickUpgradeRow = memo(function ClickUpgradeRow({ u, owned, shopCoins, onBuy }: ClickUpgradeRowProps) {
  const c = u.baseCost * Math.pow(u.growth, owned);
  const canBuy = c <= shopCoins;
  return (
    <button
      type="button"
      disabled={!canBuy}
      onClick={() => onBuy(u)}
      className={`w-full text-left rounded-2xl p-3 flex items-center gap-3 border transition-colors ${
        canBuy ? "game-chip hover:border-white/50" : "bg-white/5 border-white/10 opacity-60"
      }`}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold text-white truncate">
          {u.name} <span className="text-white/70 font-normal tabular-nums">Lv.{owned}</span>
        </span>
        <span className="block text-[11px] text-white/70">{u.desc}</span>
      </span>
      <span className={`text-sm font-black tabular-nums shrink-0 ${canBuy ? "text-amber-300" : "text-white/40"}`}>{formatNumber(c)}</span>
    </button>
  );
});

type GenUpRowProps = {
  u: (typeof FACILITY_UPGRADES)[number];
  owned: boolean;
  genOwned: number;
  shopCoins: number;
  onBuy: (id: string, cost: number) => void;
};

const GenUpRow = memo(function GenUpRow({ u, owned, genOwned, shopCoins, onBuy }: GenUpRowProps) {
  const canAfford = u.cost <= shopCoins;
  const unlocked = genOwned >= u.minOwned;
  const gen = GENERATORS.find((g) => g.id === u.genId);
  return (
    <button
      type="button"
      disabled={owned || !unlocked || !canAfford}
      onClick={() => onBuy(u.id, u.cost)}
      className={`w-full text-left rounded-2xl p-3 flex items-center gap-3 border transition-colors ${
        owned
          ? "bg-emerald-500/10 border-emerald-400/30"
          : unlocked && canAfford
            ? "game-chip hover:border-white/50"
            : "bg-white/5 border-white/10 opacity-60"
      }`}
    >
      <span className="text-2xl w-9 text-center shrink-0" aria-hidden>
        {gen?.icon ?? "🔧"}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold text-white truncate">
          {u.name} {owned && <span className="text-emerald-300 text-xs">購入済み ✓</span>}
        </span>
        <span className="block text-[11px] text-white/70">
          {owned ? u.desc : unlocked ? u.desc : `🔒 ${gen?.name ?? ""}を ${u.minOwned} 個所持で解放（現在 ${genOwned} 個）`}
        </span>
      </span>
      <span className={`text-sm font-black tabular-nums shrink-0 ${!owned && unlocked && canAfford ? "text-amber-300" : "text-white/40"}`}>
        {owned ? "―" : formatNumber(u.cost)}
      </span>
    </button>
  );
});

type SynergyUpRowProps = {
  u: SynergyUpgrade;
  owned: boolean;
  sourceOwned: number;
  shopCoins: number;
  onBuy: (u: SynergyUpgrade) => void;
};

const SynergyUpRow = memo(function SynergyUpRow({ u, owned, sourceOwned, shopCoins, onBuy }: SynergyUpRowProps) {
  const canAfford = u.cost <= shopCoins;
  const unlocked = sourceOwned >= u.minOwned;
  const target = GENERATORS.find((g) => g.id === u.genId);
  const source = GENERATORS.find((g) => g.id === u.sourceGenId);
  const currentMult = owned ? Math.min(1 + u.perCount * sourceOwned, u.cap) : 1;
  return (
    <button
      type="button"
      disabled={owned || !unlocked || !canAfford}
      onClick={() => onBuy(u)}
      className={`w-full text-left rounded-2xl p-3 flex items-center gap-3 border transition-colors ${
        owned
          ? "bg-emerald-500/10 border-emerald-400/30"
          : unlocked && canAfford
            ? "game-chip hover:border-white/50"
            : "bg-white/5 border-white/10 opacity-60"
      }`}
    >
      <span className="text-2xl w-9 text-center shrink-0" aria-hidden>
        {target?.icon ?? "🔗"}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold text-white truncate">
          {u.name} {owned && <span className="text-emerald-300 text-xs">購入済み ✓</span>}
        </span>
        <span className="block text-[11px] text-white/70">
          {owned
            ? `${u.desc}（現在 x${currentMult.toFixed(2)}）`
            : unlocked
              ? u.desc
              : `🔒 ${source?.name ?? ""}を ${u.minOwned} 個所持で解放（現在 ${sourceOwned} 個）`}
        </span>
      </span>
      <span className={`text-sm font-black tabular-nums shrink-0 ${!owned && unlocked && canAfford ? "text-amber-300" : "text-white/40"}`}>
        {owned ? "―" : formatNumber(u.cost)}
      </span>
    </button>
  );
});

type GlobalUpRowProps = {
  u: GlobalUpgrade;
  owned: boolean;
  prereqOk: boolean;
  prereqName?: string;
  shopCoins: number;
  onBuy: (u: GlobalUpgrade) => void;
};

const GlobalUpRow = memo(function GlobalUpRow({ u, owned, prereqOk, prereqName, shopCoins, onBuy }: GlobalUpRowProps) {
  const canAfford = u.cost <= shopCoins;
  return (
    <button
      type="button"
      disabled={owned || !prereqOk || !canAfford}
      onClick={() => onBuy(u)}
      className={`w-full text-left rounded-2xl p-3 flex items-center gap-3 border transition-colors ${
        owned
          ? "bg-emerald-500/10 border-emerald-400/30"
          : prereqOk && canAfford
            ? "game-chip hover:border-white/50"
            : "bg-white/5 border-white/10 opacity-60"
      }`}
    >
      <span className="text-2xl w-9 text-center shrink-0" aria-hidden>
        {u.icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold text-white truncate">
          {u.name} {owned && <span className="text-emerald-300 text-xs">購入済み ✓</span>}
        </span>
        <span className="block text-[11px] text-white/70">
          {owned ? u.desc : !prereqOk ? `🔒 「${prereqName ?? ""}」の購入が必要です` : u.desc}
        </span>
      </span>
      <span className={`text-sm font-black tabular-nums shrink-0 ${!owned && prereqOk && canAfford ? "text-amber-300" : "text-white/40"}`}>
        {owned ? "―" : formatNumber(u.cost)}
      </span>
    </button>
  );
});

type ShopItemRowProps = {
  item: PrestigeShopItem | AscensionShopItem;
  lv: number;
  cost: number;
  maxed: boolean;
  canBuy: boolean;
  accent: "violet" | "amber";
  onBuy: (item: PrestigeShopItem | AscensionShopItem) => void;
};

const ShopItemRow = memo(function ShopItemRow({ item, lv, cost, maxed, canBuy, accent, onBuy }: ShopItemRowProps) {
  return (
    <button
      type="button"
      disabled={!canBuy}
      onClick={() => onBuy(item)}
      className={`w-full text-left rounded-2xl p-3 flex items-center gap-3 border transition-colors ${
        canBuy ? "game-chip hover:border-white/50" : "bg-white/5 border-white/10 opacity-60"
      }`}
    >
      <span className="text-2xl w-9 text-center shrink-0" aria-hidden>
        {item.icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold text-white truncate">
          {item.name} <span className="text-white/70 font-normal tabular-nums">Lv.{lv}/{item.maxLevel}</span>
        </span>
        <span className="block text-[11px] text-white/70">{item.desc}</span>
      </span>
      <span
        className={`text-sm font-black tabular-nums shrink-0 ${
          canBuy ? (accent === "violet" ? "text-violet-300" : "text-amber-300") : "text-white/40"
        }`}
      >
        {maxed ? "MAX" : `${formatNumber(cost)} pt`}
      </span>
    </button>
  );
});

type MilestoneRowProps = {
  m: (typeof MILESTONES)[number];
  achieved: boolean;
  totalEarned: number;
};

const MilestoneRow = memo(function MilestoneRow({ m, achieved, totalEarned }: MilestoneRowProps) {
  const progress = Math.min(1, totalEarned / m.target);
  return (
    <div className={`rounded-2xl p-3 border ${achieved ? "bg-emerald-500/10 border-emerald-400/30" : "bg-white/5 border-white/10"}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-bold text-white truncate">
          {achieved ? "🏆 " : "🎯 "}
          {m.title}
        </span>
        <span className={`text-xs font-bold shrink-0 ${achieved ? "text-emerald-300" : "text-white/70"}`}>
          {achieved ? "達成済み ✓" : `あと ${formatNumber(m.target - totalEarned)}`}
        </span>
      </div>
      <div className="text-[11px] text-white/70 mt-0.5">{m.desc}</div>
      <div className="mt-1.5 h-1.5 rounded-full bg-white/10 overflow-hidden">
        <div
          className={`h-full rounded-full ${achieved ? "bg-emerald-400" : "bg-gradient-to-r from-amber-400 to-orange-400"}`}
          style={{ width: `${Math.round(progress * 100)}%` }}
        />
      </div>
      <div className="text-[10px] text-white/60 tabular-nums mt-1">累計 {formatNumber(m.target)} コイン</div>
    </div>
  );
});

type ChallengeRowProps = {
  c: Challenge;
  achieved: boolean;
  current: number;
};

const ChallengeRow = memo(function ChallengeRow({ c, achieved, current }: ChallengeRowProps) {
  const progress = Math.min(1, current / c.target);
  return (
    <div className={`rounded-2xl p-3 border ${achieved ? "bg-emerald-500/10 border-emerald-400/30" : "bg-white/5 border-white/10"}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-bold text-white truncate">
          {c.icon} {c.title}
        </span>
        <span className={`text-xs font-bold shrink-0 ${achieved ? "text-emerald-300" : "text-white/70"}`}>
          {achieved ? "達成済み ✓" : `${formatNumber(current)} / ${formatNumber(c.target)}`}
        </span>
      </div>
      <div className="text-[11px] text-white/70 mt-0.5">{c.desc}</div>
      <div className="mt-1.5 h-1.5 rounded-full bg-white/10 overflow-hidden">
        <div
          className={`h-full rounded-full ${achieved ? "bg-emerald-400" : "bg-gradient-to-r from-cyan-400 to-sky-400"}`}
          style={{ width: `${Math.round(progress * 100)}%` }}
        />
      </div>
      <div className="text-[10px] text-white/60 tabular-nums mt-1">
        報酬:{" "}
        {c.reward.kind === "click"
          ? "クリック威力"
          : c.reward.kind === "prod"
            ? "全生産"
            : c.reward.kind === "golden"
              ? "金のボーナス出現率"
              : c.reward.kind === "combo"
                ? "コンボ上限"
                : "オフライン上限"}{" "}
        x{c.reward.value} 倍
      </div>
    </div>
  );
});

type ResearchRowProps = {
  item: ResearchItem;
  owned: boolean;
  research: Record<string, number>;
  shopCoins: number;
  totalEarned: number;
  prestiges: number;
  ascensions: number;
  onBuy: (item: ResearchItem) => void;
};

const ResearchRow = memo(function ResearchRow({ item, owned, research, shopCoins, totalEarned, prestiges, ascensions, onBuy }: ResearchRowProps) {
  const prereq = item.requires ? RESEARCH.find((r) => r.id === item.requires) : undefined;
  const prereqOk = !prereq || (research[prereq.id] ?? 0) > 0;
  const unlocked =
    totalEarned >= item.unlockAt &&
    (item.unlockPrestiges == null || prestiges >= item.unlockPrestiges) &&
    (item.unlockAscensions == null || ascensions >= item.unlockAscensions);
  const canAfford = item.cost <= shopCoins;
  return (
    <button
      type="button"
      disabled={owned || !prereqOk || !unlocked || !canAfford}
      onClick={() => onBuy(item)}
      className={`w-full text-left rounded-2xl p-3 flex items-center gap-3 border transition-colors ${
        owned
          ? "bg-emerald-500/10 border-emerald-400/30"
          : prereqOk && unlocked && canAfford
            ? "game-chip hover:border-white/50"
            : "bg-white/5 border-white/10 opacity-60"
      }`}
    >
      <span className="text-2xl w-9 text-center shrink-0" aria-hidden>
        {item.icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold text-white truncate">
          {item.name} {owned && <span className="text-emerald-300 text-xs">研究済み ✓</span>}
        </span>
        <span className="block text-[11px] text-white/70">
          {owned
            ? item.desc
            : !prereqOk
              ? `🔒 「${prereq?.name ?? ""}」の研究が必要です`
              : !unlocked
                ? item.unlockPrestiges != null
                  ? `🔒 転生 ${item.unlockPrestiges} 回で解放`
                  : item.unlockAscensions != null
                    ? `🔒 覚醒 ${item.unlockAscensions} 回で解放`
                    : `🔒 累計 ${formatNumber(item.unlockAt)} コインで解放`
                : item.desc}
        </span>
      </span>
      <span className={`text-sm font-black tabular-nums shrink-0 ${!owned && prereqOk && unlocked && canAfford ? "text-amber-300" : "text-white/40"}`}>
        {owned ? "―" : formatNumber(item.cost)}
      </span>
    </button>
  );
});

type CollectionSetRowProps = {
  set: CollectionSet;
  gens: Record<string, number>;
};

const CollectionSetRow = memo(function CollectionSetRow({ set, gens }: CollectionSetRowProps) {
  const { done, progress } = collectionProgress(set, gens);
  return (
    <div className={`rounded-2xl p-3 border ${done ? "bg-emerald-500/10 border-emerald-400/30" : "bg-white/5 border-white/10"}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-bold text-white truncate">
          {set.icon} {set.name}
        </span>
        <span className={`text-xs font-bold shrink-0 ${done ? "text-emerald-300" : "text-white/70"}`}>
          {done ? "コンプリート ✓" : `${Math.round(progress * 100)}%`}
        </span>
      </div>
      <div className="text-[11px] text-white/70 mt-0.5">{set.desc}</div>
      <div className="mt-1.5 h-1.5 rounded-full bg-white/10 overflow-hidden">
        <div
          className={`h-full rounded-full ${done ? "bg-emerald-400" : "bg-gradient-to-r from-amber-400 to-orange-400"}`}
          style={{ width: `${Math.round(progress * 100)}%` }}
        />
      </div>
      <div className="text-[10px] text-white/60 tabular-nums mt-1">
        報酬:{" "}
        {set.rewards.map((rw) => `${rw.kind === "click" ? "クリック威力" : "全生産"} x${rw.value} 倍`).join(" + ")}
        {" ・ "}
        {set.reqs.map((req) => `${GENERATORS.find((g) => g.id === req.genId)?.name ?? req.genId} ${gens[req.genId] ?? 0}/${req.count}`).join(" ・ ")}
      </div>
    </div>
  );
});

/** TierId → lucide アイコン（絵文字禁止。対応表は rankTiers.ts の TIER_ICONS）。 */
const TIER_ICON_COMPONENTS = { Medal, Crown, Gem, Trophy, Star } as const;
export function tierIconForId(id: TierId): LucideIcon {
  return TIER_ICON_COMPONENTS[TIER_ICONS[id]];
}

/** /api/games/my-ranks の応答から clicker の全体順位を取り出す。圏外・未プレイ・不正な応答は null。 */
export function parseClickerRank(data: { ranks?: Record<string, unknown> } | null | undefined): number | null {
  const v = data && data.ranks ? data.ranks["clicker:all"] : undefined;
  return typeof v === "number" && Number.isFinite(v) && v >= 1 ? v : null;
}

/** Team C（ランキング工夫）：クリッカーの全体順位を小さく表示。
 * /api/games/my-ranks を開いたとき＋1分に1回だけ呼ぶ（常時ポーリングなし）。
 * 順位が無い（未プレイ・圏外）ときは何も出さない。 */
function MyClickerRank({ totalEarned, worldTier = 0 }: { totalEarned: number; worldTier?: number }) {
  const [rank, setRank] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch("/api/games/my-ranks", { credentials: "same-origin" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (alive) setRank(parseClickerRank(d));
        })
        .catch(() => {});
    };
    load();
    const t = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  if (rank === null) return null;
  const tier = tierForGame("clicker", { bestScore: totalEarned });
  const TierIcon = tierIconForId(tier.id);
  return (
    <div className="flex items-center gap-1.5 text-[11px] text-white/70">
      <Trophy size={12} className="text-amber-300" />
      <span>
        {tierName(worldTier)}・総合<span className="font-black text-amber-300">{rank}位</span>
      </span>
      <span
        className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-black"
        style={{ color: tier.color, background: tier.bg }}
      >
        <TierIcon size={12} />
        {tier.label}
      </span>
    </div>
  );
}

export default function ClickerGame() {
  const [state, setState] = useState<Save>(emptySave);
  const [loaded, setLoaded] = useState(false);
  /** アカウント同期用のセッション状態 (未ログイン時はサーバーへ送らない)。 */
  const { data: session, status: sessionStatus } = useSession();
  // 2026-12-18 日次 #4: 読み込み・同期はユーザーIDキーで行う。セッション
  // 確定前は null、未ログインは "guest"。ID が変わったら再ロードする。
  const sessionUserId = (session?.user as { id?: string } | undefined)?.id ?? null;
  const sessionKey =
    sessionStatus === "loading" ? null : sessionStatus === "authenticated" ? (sessionUserId ?? "auth") : "guest";
  // 一括購入の選択を次回訪問でも保持する (便利化)。
  const [buyAmount, setBuyAmount] = useState<1 | 10 | 100>(() => {
    if (typeof window === "undefined") return 1;
    try {
      const v = Number(window.localStorage.getItem("xcord.clicker.buyAmount"));
      return v === 10 || v === 100 ? v : 1;
    } catch {
      return 1;
    }
  });
  const changeBuyAmount = (n: 1 | 10 | 100) => {
    setBuyAmount(n);
    try { window.localStorage.setItem("xcord.clicker.buyAmount", String(n)); } catch { /* storage is optional */ }
  };
  const [tab, setTab] = useState<Tab>("play");
  /** 転生時に切り替えるプレイスタイルの予約 (null = 変更なし)。 */
  const [pendingStyle, setPendingStyle] = useState<ClickerStyle | null>(null);
  /** ショップ表示用のコイン・累計 (500ms 間引き。行の再描画を 2Hz に抑えるため) */
  const [shopSnap, setShopSnap] = useState({ coins: 0, totalEarned: 0 });
  const [pops, setPops] = useState<{ id: number; x: number; y: number; dx: number; text: string; crit: boolean }[]>([]);
  /** コインを押すたびに増える (押し込みアニメーションの再発火用) */
  const [pressCount, setPressCount] = useState(0);
  /** クリティカル時の画面端フラッシュ (タイムスタンプ) */
  const [critFlash, setCritFlash] = useState<number | null>(null);
  /** 達成・転生時の紙吹雪 */
  const [confetti, setConfetti] = useState<{ id: number; left: number; delay: number; dur: number; color: string; size: number }[]>([]);
  /** 毎秒生産・クリック威力が上がったときの数字ポップ用キー */
  const [perSecBumpKey, setPerSecBumpKey] = useState(0);
  const [clickPowBumpKey, setClickPowBumpKey] = useState(0);
  const [combo, setCombo] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [frenzyUntil, setFrenzyUntil] = useState(0);
  const [goldRushUntil, setGoldRushUntil] = useState(0);
  const [clickStormUntil, setClickStormUntil] = useState(0);
  const [buildingFrenzy, setBuildingFrenzy] = useState<{ genId: string; until: number } | null>(null);
  /** コンボブースト中 (30 秒間 コンボの猶予 2 倍・コンボ上限 2 倍)。 */
  const [comboBoostUntil, setComboBoostUntil] = useState(0);
  const [golden, setGolden] = useState<{ id: number; x: number; y: number; expiresAt: number; spawnedAt: number; type: GoldenType } | null>(null);
  /** 勝負 (60 秒間クリックしてゲージをためる。運だけではなく行動で結果が決まる)。 */
  const [wager, setWager] = useState<Wager | null>(null);
  /** 勝負で選んだ賭け率 (所持金の 1% / 5% / 10%)。 */
  const [wagerRate, setWagerRate] = useState<0.01 | 0.05 | 0.1>(0.05);
  /** 生産ブースト (勝負の成功報酬・おかえりブースト・再出発ブーストで共通利用。セッション限定)。 */
  const [boost, setBoost] = useState<{ until: number; mult: number; label: string } | null>(null);
  /** 復帰時の「おかえり」表示 (読み込み直後に一度だけ出す)。 */
  const [welcomeBack, setWelcomeBack] = useState<{ gained: number; minutes: number; boosted: boolean } | null>(null);
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const [dailyAvailable, setDailyAvailable] = useState(false);
  const [celebrate, setCelebrate] = useState<{ kind: "prestige" | "ascension" | "transcend"; text: string; sub: string } | null>(null);
  const [flashGen, setFlashGen] = useState<string | null>(null);
  /** 強化タブ: 関係ない強化をすべて表示するか (初期は関係あるものだけ) */
  const [showAllGenUps, setShowAllGenUps] = useState(false);
  const [showAllSynergyUps, setShowAllSynergyUps] = useState(false);
  /** 施設タブの絞り込み・並び替え */
  const [genFilter, setGenFilter] = useState<"all" | "affordable">("all");
  const [genSort, setGenSort] = useState<"default" | "efficiency" | "cheap">("default");
  /** 施設の分類の開閉 (手動で開閉した分類だけ覚える。未指定の分類は、持っている・解放済みの施設があれば開く) */
  const [openGenCats, setOpenGenCats] = useState<Record<string, boolean>>({});
  /** 演出設定 (しっかり/控えめ)。ゲームのセーブとは別キーで保存する。 */
  const [effects, setEffects] = useState<"full" | "calm">("full");
  /** 効果音の ON/OFF。ゲームのセーブとは別キーで保存する。 */
  const [soundOn, setSoundOn] = useState(true);
  /** 全画面モード */
  const [isFullscreen, setIsFullscreen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const effectsRef = useRef<"full" | "calm">("full");
  const popId = useRef(0);
  const stateRef = useRef<Save>(state);
  /** サーバー読み込みが済んだか (済むまでサーバーへ送らない)。 */
  const serverSyncedRef = useRef(false);
  /** 今の state を読み込んだ持ち主キー (ユーザーID / "guest")。 */
  const loadedForRef = useRef<string | null>(null);
  /** 読み込みが完了した持ち主キー (途中でセッションが変わって中断された
   * 読み込みを、同じキーに戻ったときにやり直せるように分ける)。 */
  const loadCompletedForRef = useRef<string | null>(null);
  /** 現在のセッションキー。保存系のガード判定に使う (レンダー中に更新し、
   * アカウント切替時の effect クリーンアップ保存が新アカウントへ
   * 旧 state を送らないようにする)。 */
  const sessionKeyRef = useRef<string | null>(null);
  sessionKeyRef.current = sessionKey;
  /** 最後にサーバーへ送った時刻 (30秒スロットル用)。 */
  const lastServerSaveRef = useRef(0);
  const comboRef = useRef(0);
  const lastClickRef = useRef(0);
  const clickTimesRef = useRef<number[]>([]);
  const frenzyUntilRef = useRef(0);
  const goldRushUntilRef = useRef(0);
  const clickStormUntilRef = useRef(0);
  const buildingFrenzyRef = useRef<{ genId: string; until: number } | null>(null);
  const comboBoostUntilRef = useRef(0);
  /** 今のコンボで到達済みの段階ボーナス (一番高い段階)。コンボが 0 になるとリセット。 */
  const comboTierHitRef = useRef(0);
  /** 裏技 C1 用：総クリック数を同期的に数える ref（連打でレンダーが追いつかない間も正確に）。 */
  const totalClicksRef = useRef(0);
  /** 裏技 C2 用：今の連鎖でゾロ目コンボのボーナスを出したか（連鎖が切れたらリセット）。 */
  const repeatingComboAwardedRef = useRef(false);
  /** 金の連鎖中 (次の金のボーナスは報酬 1.5 倍)。 */
  const chainRef = useRef(false);
  const soundRef = useRef(true);
  const goldenRef = useRef<{ id: number; x: number; y: number; expiresAt: number; spawnedAt: number; type: GoldenType } | null>(null);
  const wagerRef = useRef<Wager | null>(null);
  const boostRef = useRef<{ until: number; mult: number; label: string } | null>(null);
  const nextGoldenAtRef = useRef(0);
  const multsRef = useRef<Mults>(computeMults(emptySave()));
  const perSecondRef = useRef(0);
  const prevPerSecRef = useRef(0);
  const prevClickPowRef = useRef(0);
  /** 生産ループで溜めた未反映の生産 (500ms ごとに state へ反映) */
  const pendingRef = useRef({ coins: 0, earned: 0, earnedRun: 0, playSeconds: 0, bestPerSecond: 0 });
  const tickCountRef = useRef(0);
  /** 生産ループが最後に回った時刻 (タブ非表示・スリープの検出用)。 */
  const lastTickWallRef = useRef(0);
  /** 離席補填済みの時刻 (visibilitychange と大 dt の二重補填防止)。 */
  const awayCompensatedUntilRef = useRef(0);

  useEffect(() => {
    stateRef.current = state;
    // 裏技 C1 用：セーブ読み込み・転生リセット等で総クリック数が変わったら同期する。
    totalClicksRef.current = state.totalClicks;
  }, [state]);

  useEffect(() => {
    effectsRef.current = effects;
  }, [effects]);

  // 演出設定の読み込み + 全画面の状態同期
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(EFFECTS_KEY);
      if (saved === "calm" || saved === "full") {
        setEffects(saved);
        effectsRef.current = saved;
      }
      const soundSaved = window.localStorage.getItem(SOUND_KEY);
      if (soundSaved === "off") {
        setSoundOn(false);
        soundRef.current = false;
      }
    } catch {
      /* 読めなくても遊べる */
    }
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  /** 演出設定の切り替え (ゲームのセーブとは別キーに保存)。 */
  const setEffectsMode = useCallback((mode: "full" | "calm") => {
    setEffects(mode);
    effectsRef.current = mode;
    try {
      window.localStorage.setItem(EFFECTS_KEY, mode);
    } catch {
      /* 保存できなくても遊べる */
    }
  }, []);

  /** 効果音の ON/OFF (ゲームのセーブとは別キーに保存)。 */
  const setSoundMode = useCallback((on: boolean) => {
    setSoundOn(on);
    soundRef.current = on;
    try {
      window.localStorage.setItem(SOUND_KEY, on ? "on" : "off");
    } catch {
      /* 保存できなくても遊べる */
    }
  }, []);

  /** 全画面モードの切り替え (Escキーでも終了できる)。 */
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else if (rootRef.current) {
      // 2026-12-15: ハブ外枠 (見出し・戻る含む) を全画面にする。
      const target = rootRef.current.closest<HTMLElement>("[data-xcord-fullscreen-host]") ?? rootRef.current;
      target.requestFullscreen().catch(() => {});
    }
  }, []);

  const mults = useMemo(() => computeMults(state), [state]);

  useEffect(() => {
    multsRef.current = mults;
  }, [mults]);

  const baseClickPower = useMemo(() => {
    let power = 1;
    for (const u of CLICK_UPGRADES) power += (state.clickUps[u.id] ?? 0) * u.effect;
    return power * mults.clickMult;
  }, [state.clickUps, mults.clickMult]);

  const clickStormActive = now < clickStormUntil;
  const buildingFrenzyActive = buildingFrenzy !== null && now < buildingFrenzy.until;
  const perSecond = useMemo(
    () => computePerSecond(state, mults.prodMult, buildingFrenzyActive ? buildingFrenzy!.genId : null),
    [state, mults.prodMult, buildingFrenzyActive, buildingFrenzy],
  );

  useEffect(() => {
    perSecondRef.current = perSecond;
  }, [perSecond]);

  const comboBoostActive = now < comboBoostUntil;
  /** コンボブースト中はコンボ上限が 2 倍になる。 */
  const effComboCap = comboBoostActive ? mults.comboCap * 2 : mults.comboCap;
  /** コンボ 100 以上で 1.5 倍、300 以上で 2 倍の段階サージ。 */
  const comboSurgeMult = combo >= 300 ? COMBO_SURGE_300 : combo >= 100 ? COMBO_SURGE_100 : 1;
  const comboMult = (1 + Math.min(combo, effComboCap) * COMBO_PER_CLICK) * comboSurgeMult;
  const clickPower = (baseClickPower + perSecond * mults.clickSyncRate) * comboMult * (clickStormActive ? CLICK_STORM_MULT : 1);

  const frenzyActive = now < frenzyUntil;
  const goldRushActive = now < goldRushUntil;
  const boostActive = boost !== null && now < boost.until;
  const boostMult = boostActive ? boost!.mult : 1;
  const effPerSecond = perSecond * (frenzyActive ? FRENZY_MULT : 1) * (goldRushActive ? GOLD_RUSH_MULT : 1) * boostMult;
  const comboLeft = combo > 0 ? Math.max(0, (COMBO_WINDOW_MS - (now - lastClickRef.current)) / COMBO_WINDOW_MS) : 0;
  const comboTier = combo >= 500 ? "💥 神コンボ！" : combo >= 300 ? "🔥 超燃えてる！" : combo >= 200 ? "🔥 爆発的コンボ！" : combo >= 100 ? "🔥 燃えてる！" : combo >= 50 ? "✨ 熱い！" : combo >= 10 ? "✨ コンボ中" : combo > 0 ? "コンボ中" : "";
  /** 次のコンボ段階までの進み具合 (0〜1)。段階ボーナスのバー用。 */
  const nextComboTier = COMBO_TIERS.find((t) => combo < t.at) ?? null;
  const prevComboTierAt = [...COMBO_TIERS].reverse().find((t) => combo >= t.at)?.at ?? 0;
  const comboTierProgress = nextComboTier ? Math.min(1, (combo - prevComboTierAt) / (nextComboTier.at - prevComboTierAt)) : 1;

  /** 転生・覚醒のときだけ出す紙吹雪 (演出のみ・控えめモードでは出さない)。 */
  const spawnConfetti = useCallback(() => {
    if (effectsRef.current === "calm") return;
    const colors = ["#fbbf24", "#f59e0b", "#a78bfa", "#34d399", "#f472b6", "#38bdf8", "#facc15"];
    const pieces = Array.from({ length: 12 }, (_, i) => ({
      id: ++popId.current,
      left: Math.random() * 100,
      delay: Math.random() * 0.3,
      dur: 0.9 + Math.random() * 0.8,
      color: colors[i % colors.length],
      size: 6 + Math.random() * 8,
    }));
    setConfetti(pieces);
    setTimeout(() => setConfetti([]), 2000);
  }, []);

  /** 生産ブーストを付ける (既により強いブーストが残っているときはそちらを優先する)。 */
  const applyBoost = useCallback((mult: number, seconds: number, label: string) => {
    const cur = boostRef.current;
    if (cur && cur.until > Date.now() && cur.mult >= mult) return;
    const b = { until: Date.now() + seconds * 1000, mult, label };
    boostRef.current = b;
    setBoost(b);
  }, []);

  // 読み込み + オフライン収入 + デイリーボーナスの確認
  // アカウント同期: サーバー側の進捗も読み、lastSeen が新しい方を採用する
  // (同値・古い・不正な場合はローカル維持)。
  // 2026-12-18 日次 #4: ユーザーIDキーで読み込み、ID が変わるたびに同期
  // 状態をリセットして再ロードする (未ログインで開いて後からログインした
  // 場合・A→B 切替で他人の進捗を上書きする場合の両方を防ぐ)。読み込み中
  // にセッションが変わったら古い読み込みは破棄し、try/finally で
  // 「読み込み中…」固着を防ぐ。
  useEffect(() => {
    if (!sessionKey) return;
    if (loadCompletedForRef.current === sessionKey) return;
    const owner = sessionKey;
    // 同期状態のリセット (前の持ち主の state を新しい持ち主へ送らない)。
    loadedForRef.current = owner;
    serverSyncedRef.current = false;
    lastServerSaveRef.current = 0;
    pendingRef.current = { coins: 0, earned: 0, earnedRun: 0, playSeconds: 0, bestPerSecond: 0 };
    wagerRef.current = null;
    setWager(null);
    boostRef.current = null;
    setBoost(null);
    goldenRef.current = null;
    setGolden(null);
    comboRef.current = 0;
    setCombo(0);
    setWelcomeBack(null);
    setDailyAvailable(false);
    setLoaded(false);
    let alive = true;
    (async () => {
      let s: Save = emptySave();
      try {
        prepareLocalSaveForOwner(owner);
        s = loadClickerSave();
        if (owner !== "guest") {
          const serverData = await loadProgress("clicker", { allowCache: false });
          if (!alive) return;
          const serverSave = pickClickerSave(s, serverData, hasValidClickerSave());
          if (serverSave) {
            s = serverSave;
            saveClickerSave(s);
          }
          serverSyncedRef.current = true;
          // ローカルのティアがサーバーより大きい場合は、ローカルをサーバーへ即送信する
          // (超越後に別端末でティア 0 がサーバーへ書かれていた場合の復旧。1 秒間隔の
          // 定期保存でもいずれ送られるが、タブをすぐ閉じると届かないためここで送る)。
          const serverParsed = parseClickerSave(serverData);
          if (serverParsed && s.tier > serverParsed.tier) pushClickerProgress(s, true);
        }
        if (!alive) return;
        const m = computeMults(s);
        const rate = computePerSecond(s, m.prodMult, null);
        const elapsed = Math.max(0, (Date.now() - s.lastSeen) / 1000);
        if (elapsed > 60 && rate > 0) {
          const capped = Math.min(elapsed, m.offlineCapHours * 3600);
          const gained = rate * capped;
          s.coins += gained;
          s.totalEarned += gained;
          s.totalEarnedRun += gained;
          // 復帰時の「おかえり」表示 (カードで分かりやすく)。4 時間以上ぶりならおかえりブースト付き。
          const boosted = elapsed >= RETURN_BOOST_HOURS * 3600;
          setWelcomeBack({ gained, minutes: Math.floor(capped / 60), boosted });
          if (boosted) applyBoost(RETURN_BOOST_MULT, RETURN_BOOST_SECONDS, "おかえりブースト");
          // オフライン収入はトーストで知らせる (バナーはコインの位置を動かしてしまうため)。
          // ただしオフライン分で目標が達成される場合は、そちらのトーストを優先する。
          const hitMilestone = MILESTONES.some(
            (mi) => s.totalEarned - gained < mi.target && s.totalEarned >= mi.target && !s.milestones.includes(mi.id),
          );
          if (!hitMilestone) {
            setToast({
              id: Date.now(),
              text: `🌙 おかえり！ オフライン収入 +${formatNumber(gained)} コイン（${Math.floor(capped / 60)}分ぶん）`,
            });
          }
        }
        // 2026-12-18 日次 #20: 勝負中に閉じていた場合は、残り時間があれば
        // 勝負を再開し、切れていれば賭け金を返金する (没収しない)。
        const storedWager = readWager(owner);
        if (storedWager) {
          if (storedWager.endsAt > Date.now()) {
            wagerRef.current = storedWager;
            setWager(storedWager);
          } else {
            persistWager(owner, null);
            s.coins += storedWager.bet;
            setToast({
              id: Date.now(),
              text: `🎲 勝負の途中で閉じたため、賭け金 ${formatNumber(storedWager.bet)} コインを返金したよ`,
            });
          }
        }
        if (s.lastDaily !== new Date().toDateString()) setDailyAvailable(true);
        setState(s);
        stateRef.current = s;
        setShopSnap({ coins: s.coins, totalEarned: s.totalEarned });
        nextGoldenAtRef.current = Date.now() + (60 + Math.random() * 60) * 1000;
      } catch {
        // 読み込み失敗時もローカル分で遊べるようにする (固着防止)。
        if (alive) {
          setState(s);
          stateRef.current = s;
          setShopSnap({ coins: s.coins, totalEarned: s.totalEarned });
        }
      } finally {
        if (alive && sessionKeyRef.current === owner) {
          loadCompletedForRef.current = owner;
          setLoaded(true);
        }
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey]);

  /** 溜めた生産を state に反映し、ショップ表示用スナップショットも更新する (500ms ごと)。 */
  const flushPending = useCallback(() => {
    const p = pendingRef.current;
    if (p.coins === 0 && p.earned === 0 && p.playSeconds === 0) return;
    pendingRef.current = { coins: 0, earned: 0, earnedRun: 0, playSeconds: 0, bestPerSecond: 0 };
    setState((s) => ({
      ...s,
      coins: s.coins + p.coins,
      totalEarned: s.totalEarned + p.earned,
      totalEarnedRun: s.totalEarnedRun + p.earnedRun,
      playSeconds: s.playSeconds + p.playSeconds,
      bestPerSecond: Math.max(s.bestPerSecond, p.bestPerSecond),
    }));
    const cur = stateRef.current;
    setShopSnap({ coins: cur.coins + p.coins, totalEarned: cur.totalEarned + p.earned });
  }, []);

  /** サーバーへ進捗を送る。30秒スロットル (PUT の制限 10回/分に余裕を持たせる)。
   * force のとき (離脱時・リセット時) はスロットルを無視し、デバウンス中の保存も即送る。
   * 未ログイン時・マウント時の読み込みが済んでいない間は送らない。 */
  const pushClickerProgress = useCallback(
    (snap: Save, force = false) => {
      // 持ち主が現在のセッションと一致するときだけ送る (切替直後の
      // クリーンアップ保存が新アカウントへ旧 state を送るのを防ぐ)。
      if (!sessionKey || sessionKey === "guest" || loadedForRef.current !== sessionKey || sessionKeyRef.current !== sessionKey || !serverSyncedRef.current) return;
      const nowMs = Date.now();
      if (!force && nowMs - lastServerSaveRef.current < CLICKER_SERVER_SAVE_MS) return;
      lastServerSaveRef.current = nowMs;
      saveProgress("clicker", { ...snap, v: SAVE_VERSION, lastSeen: nowMs });
      if (force) flushPendingSaves();
    },
    [sessionKey],
  );

  /** 未反映の生産も含めて今すぐ保存する (離脱時用)。 */
  const saveNow = useCallback(
    (forceServer = false) => {
      // 読み込んだ持ち主と現在のセッションが違う間は保存しない。
      if (!loadedForRef.current || loadedForRef.current !== sessionKeyRef.current) return;
      const s = stateRef.current;
      const p = pendingRef.current;
      const snap: Save = {
        ...s,
        coins: s.coins + p.coins,
        totalEarned: s.totalEarned + p.earned,
        totalEarnedRun: s.totalEarnedRun + p.earnedRun,
        playSeconds: s.playSeconds + p.playSeconds,
        bestPerSecond: Math.max(s.bestPerSecond, p.bestPerSecond),
      };
      saveClickerSave(snap);
      try {
        window.localStorage.setItem(SAVE_OWNER_KEY, loadedForRef.current);
      } catch {
        /* 保存できなくても遊べる */
      }
      // 勝負中なら賭け金・クリック数を一緒に保存する (#20)。
      persistWager(loadedForRef.current, wagerRef.current);
      pushClickerProgress(snap, forceServer);
    },
    [pushClickerProgress],
  );

  // セーブ (操作のたびに書き込むと重いので 1 秒間隔 + 離脱時)。
  // ローカルは 1 秒ごと、サーバーは 30 秒スロットル付き。離脱時は強制的にサーバーへも送る。
  useEffect(() => {
    if (!loaded) return;
    const t = setInterval(() => saveNow(), 1000);
    const onHide = () => saveNow(true);
    window.addEventListener("beforeunload", onHide);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      clearInterval(t);
      window.removeEventListener("beforeunload", onHide);
      document.removeEventListener("visibilitychange", onHide);
      saveNow(true);
    };
  }, [loaded, saveNow]);

  // 累計コインの定期同期 (P2-7): 普段のプレイでも全体ランキングに反映
  // されるよう、60 秒ごと＋タブを隠すときに 1 回送る。
  // updateScoreRecord は記録が伸びたときだけ POST するため、60 秒間隔なら
  // /api/games/results のレート制限 (30 回/分) を超えることはない。
  useEffect(() => {
    if (!loaded) return;
    const syncClickerTotal = () => {
      const s = stateRef.current;
      updateScoreRecord("clicker:total", s.totalEarned + pendingRef.current.earned, { tier: s.tier ?? 0 });
    };
    const t = setInterval(syncClickerTotal, 60_000);
    const onHide = () => {
      if (document.hidden) syncClickerTotal();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [loaded]);

  /**
   * 2026-12-18 日次 #15: タブ非表示 (集中スロットリング) やスリープで
   * 生産ループが止まっていた時間を、オフライン収入と同じ上限で補填する。
   * 閉じた場合だけ得になる状態をなくす。補填は基礎生産レートのみ
   * (フィーバー等の倍率は離席中は効かない)。
   */
  const compensateAway = useCallback((awaySec: number, periodEndMs: number) => {
    if (awaySec <= 2) return;
    const m = multsRef.current;
    const rate = computePerSecond(stateRef.current, m.prodMult, null);
    if (rate <= 0) return;
    const capped = Math.min(awaySec, m.offlineCapHours * 3600);
    const gained = rate * capped;
    const pd = pendingRef.current;
    pd.coins += gained;
    pd.earned += gained;
    pd.earnedRun += gained;
    awayCompensatedUntilRef.current = Math.max(awayCompensatedUntilRef.current, periodEndMs);
    if (awaySec > 60) {
      setToast({
        id: Date.now(),
        text: `🌙 おかえり！ 離れていた間の生産 +${formatNumber(gained)} コイン（${Math.floor(capped / 60)}分ぶん）`,
      });
    }
  }, []);

  // タブ復帰時: 生産ループが止まっていた分だけ補填する (ループが回って
  // いた分は二重に数えないよう、最後のティックからの空白だけを見る)。
  useEffect(() => {
    if (!loaded) return;
    const onVisible = () => {
      if (document.hidden) return;
      const nowMs = Date.now();
      const gapSec = (nowMs - lastTickWallRef.current) / 1000;
      // 直後の通常ティックが 1 秒ぶん生産するため、その分を差し引く。
      if (gapSec > 2) compensateAway(gapSec - 1, nowMs);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [loaded, compensateAway]);

  // 生産ループ (100ms): 生産・コンボ減衰・金のボーナスの出現/消滅
  useEffect(() => {
    if (!loaded) return;
    let last = performance.now();
    lastTickWallRef.current = Date.now();
    const t = setInterval(() => {
      const nowMs = Date.now();
      setNow(nowMs);
      const perf = performance.now();
      const rawDt = (perf - last) / 1000;
      const dt = Math.min(1, rawDt);
      last = perf;
      // 大きな dt (スリープ復帰・非表示スロットリング) はオフライン上限で
      // 補填する (#15)。visibilitychange 側で補填済みの分は除く。
      if (rawDt > 2) {
        const uncompensatedSec =
          (nowMs - Math.max(nowMs - rawDt * 1000, awayCompensatedUntilRef.current)) / 1000;
        compensateAway(uncompensatedSec - dt, nowMs);
      }
      lastTickWallRef.current = nowMs;
      // コンボは切れてもいきなり 0 にならず、毎秒 30 ずつゆっくり減る (猶予が残る)。
      if (comboRef.current > 0 && nowMs - lastClickRef.current > COMBO_WINDOW_MS) {
        comboRef.current = Math.max(0, comboRef.current - COMBO_DECAY_PER_SEC * dt);
        if (comboRef.current <= 0) comboTierHitRef.current = 0;
        setCombo(Math.floor(comboRef.current));
      }
      const g = goldenRef.current;
      if (!g && nowMs >= nextGoldenAtRef.current) {
        const ownedTotal = GENERATORS.reduce((a, gen) => a + (stateRef.current.gens[gen.id] ?? 0), 0);
        const roll = Math.random();
        // 出現の間隔は 45〜120 秒 (v6 で短くした)。種類は 9 種。
        const type: GoldenType =
          ownedTotal === 0
            ? roll < 0.35
              ? "lucky"
              : roll < 0.6
                ? "frenzy"
                : roll < 0.75
                  ? "jackpot"
                  : roll < 0.9
                    ? "megaLucky"
                    : "luckyCoin"
            : roll < 0.25
              ? "lucky"
              : roll < 0.42
                ? "frenzy"
                : roll < 0.56
                  ? "clickStorm"
                  : roll < 0.7
                    ? "buildingFrenzy"
                    : roll < 0.76
                      ? "jackpot"
                      : roll < 0.84
                        ? "goldRush"
                        : roll < 0.9
                          ? "megaLucky"
                          : roll < 0.96
                            ? "comboBoost"
                            : "luckyCoin";
        const visibleMs = type === "luckyCoin" ? LUCKY_COIN_VISIBLE_MS : GOLDEN_VISIBLE_MS;
        const ng = { id: ++popId.current, x: 8 + Math.random() * 68, y: 10 + Math.random() * 55, expiresAt: nowMs + visibleMs, spawnedAt: nowMs, type };
        goldenRef.current = ng;
        setGolden(ng);
      } else if (g && nowMs > g.expiresAt) {
        goldenRef.current = null;
        setGolden(null);
        nextGoldenAtRef.current = nowMs + ((GOLDEN_SPAWN_MIN_S + Math.random() * (GOLDEN_SPAWN_MAX_S - GOLDEN_SPAWN_MIN_S)) * 1000) / Math.max(0.5, multsRef.current.goldenRate);
      }
      // 勝負の時間切れ (クリック数で結果が決まる)。
      const w = wagerRef.current;
      if (w && nowMs >= w.endsAt) resolveWager();
      // 生産は ref に溜め、500ms ごとにまとめて state へ反映する (10Hz の再描画を 2Hz に)。
      const rate = computePerSecond(stateRef.current, multsRef.current.prodMult, buildingFrenzyRef.current && buildingFrenzyRef.current.until > nowMs ? buildingFrenzyRef.current.genId : null);
      const effRate = rate * (frenzyUntilRef.current > nowMs ? FRENZY_MULT : 1) * (goldRushUntilRef.current > nowMs ? GOLD_RUSH_MULT : 1) * (boostRef.current && boostRef.current.until > nowMs ? boostRef.current.mult : 1);
      const gain = effRate * dt;
      const pd = pendingRef.current;
      pd.coins += gain;
      pd.earned += gain;
      pd.earnedRun += gain;
      pd.playSeconds += dt;
      if (effRate > pd.bestPerSecond) pd.bestPerSecond = effRate;
      tickCountRef.current += 1;
      if (tickCountRef.current % 5 === 0) flushPending();
    }, TICK_MS);
    return () => clearInterval(t);
  }, [loaded, flushPending, compensateAway]);

  // マイルストーンの自動達成 (累計獲得が目標を超えたら即座に付与)
  useEffect(() => {
    if (!loaded) return;
    const reached = MILESTONES.filter((m) => state.totalEarned >= m.target && !state.milestones.includes(m.id));
    if (reached.length === 0) return;
    setState((s) => {
      const fresh = reached.filter((m) => !s.milestones.includes(m.id));
      if (fresh.length === 0) return s;
      return { ...s, milestones: [...s.milestones, ...fresh.map((m) => m.id)] };
    });
    const last = reached[reached.length - 1];
    setToast({ id: Date.now(), text: `🎉 目標達成「${last.title}」: ${last.desc}` });
    if (soundRef.current) playChime("milestone", effectsRef.current === "calm");
    updateScoreRecord("clicker:total", state.totalEarned, { tier: state.tier ?? 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.totalEarned, loaded]);

  // 挑戦の自動達成 (達成時は静かな金色トーストだけ・紙吹雪は出さない)
  const awardChallenges = useCallback((fresh: Challenge[]) => {
    if (fresh.length === 0) return;
    setState((s) => {
      const add = fresh.filter((c) => !s.challenges.includes(c.id));
      if (add.length === 0) return s;
      return { ...s, challenges: [...s.challenges, ...add.map((c) => c.id)] };
    });
    const last = fresh[fresh.length - 1];
    setToast({ id: Date.now(), text: `🏅 挑戦達成「${last.title}」: ${last.desc}` });
  }, []);

  useEffect(() => {
    if (!loaded) return;
    const s = stateRef.current;
    const clicksPerMinute = clickTimesRef.current.filter((t) => Date.now() - t <= 60_000).length;
    const ownedTotal = GENERATORS.reduce((a, g) => a + (s.gens[g.id] ?? 0), 0);
    const levels = GENERATORS.map((g) => s.genLevels[g.id] ?? 0);
    const maxGenLevel = Math.max(0, ...levels);
    const ownedLevels = GENERATORS.filter((g) => (s.gens[g.id] ?? 0) > 0).map((g) => s.genLevels[g.id] ?? 0);
    const allGenLevel = ownedLevels.length > 0 ? Math.min(...ownedLevels) : 0;
    // はじめの4施設の最低レベル (未所持は 0)。c_allLv10 用。所持施設全体で見ると
    // 新しい施設を買うたびに 0 に戻り、全40施設だと総費用が 4e49 コインで事実上
    // クリア不可能になるため、固定の4施設で判定する (2026-11-27)。
    const allEarlyGenLevel = Math.min(...GENERATORS.filter((g) => g.category === "early").map((g) => s.genLevels[g.id] ?? 0));
    const fresh = CHALLENGES.filter((c) => {
      if (s.challenges.includes(c.id)) return false;
      switch (c.kind) {
        case "clicksInMinute":
          return clicksPerMinute >= c.target;
        case "totalClicks":
          return s.totalClicks >= c.target;
        case "gens":
          return ownedTotal >= c.target;
        case "golden":
          return s.goldenClicked >= c.target;
        case "combo":
          return s.bestCombo >= c.target;
        case "prestiges":
          return s.prestiges >= c.target;
        case "perSecond":
          return s.bestPerSecond >= c.target;
        case "clickPower":
          return s.bestClickPower >= c.target;
        case "totalEarned":
          return s.totalEarned >= c.target;
        case "maxGenLevel":
          return maxGenLevel >= c.target;
        case "allGenLevel":
          return allGenLevel >= c.target;
        case "allGenLevelEarly":
          return allEarlyGenLevel >= c.target;
        default:
          return false;
      }
    });
    awardChallenges(fresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.totalClicks, state.totalEarned, state.goldenClicked, state.bestCombo, state.prestiges, state.bestPerSecond, state.bestClickPower, state.gens, state.genLevels, loaded]);

  // トーストの自動消去
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  // 「おかえり」表示の自動消去 (閉じるボタンでも消せる)
  useEffect(() => {
    if (!welcomeBack) return;
    const t = setTimeout(() => setWelcomeBack(null), 20000);
    return () => clearTimeout(t);
  }, [welcomeBack]);

  // 転生・覚醒の演出オーバーレイの自動消去 (+ 紙吹雪)。短く気持ちよく (1.5 秒)。
  useEffect(() => {
    if (!celebrate) return;
    spawnConfetti();
    const t = setTimeout(() => setCelebrate(null), 1500);
    return () => clearTimeout(t);
  }, [celebrate, spawnConfetti]);

  // 毎秒生産・クリック威力が上がったら数字をポップさせる (演出のみ)
  useEffect(() => {
    if (effPerSecond > prevPerSecRef.current + 0.0001) setPerSecBumpKey(Date.now());
    prevPerSecRef.current = effPerSecond;
  }, [effPerSecond]);
  useEffect(() => {
    if (clickPower > prevClickPowRef.current + 0.0001) setClickPowBumpKey(Date.now());
    prevClickPowRef.current = clickPower;
  }, [clickPower]);

  // ref の同期 (ループ側から読むため)
  useEffect(() => {
    clickStormUntilRef.current = clickStormUntil;
  }, [clickStormUntil]);
  useEffect(() => {
    buildingFrenzyRef.current = buildingFrenzy;
  }, [buildingFrenzy]);
  useEffect(() => {
    comboBoostUntilRef.current = comboBoostUntil;
  }, [comboBoostUntil]);
  useEffect(() => {
    soundRef.current = soundOn;
  }, [soundOn]);

  const click = useCallback(
    (e: React.MouseEvent<HTMLButtonElement> | React.PointerEvent<HTMLButtonElement>) => {
      // 右クリックなど左ボタン以外は無視 (pointerdown は右ボタンでも発火するため)
      if (e.button !== 0) return;
      const nowMs = Date.now();
      setPressCount((n) => n + 1);
      // コンボブースト中は猶予 2 倍・上限 2 倍。
      const boostActive = nowMs < comboBoostUntilRef.current;
      const winMs = boostActive ? COMBO_WINDOW_MS * COMBO_BOOST_WINDOW_MULT : COMBO_WINDOW_MS;
      const newCombo = nowMs - lastClickRef.current <= winMs ? comboRef.current + 1 : 1;
      lastClickRef.current = nowMs;
      comboRef.current = newCombo;
      setCombo(newCombo);
      if (newCombo === 1) {
        comboTierHitRef.current = 0;
        // 裏技 C2 用：連鎖が切れたらゾロ目ボーナスの出し済みをリセットする。
        repeatingComboAwardedRef.current = false;
      }
      clickTimesRef.current = [...clickTimesRef.current.filter((t) => nowMs - t <= 60_000), nowMs];
      // 勝負中はクリックがゲージになる (行動で結果が決まる)。
      if (wagerRef.current) {
        const w = wagerRef.current;
        wagerRef.current = { ...w, clicks: w.clicks + 1 };
        setWager(wagerRef.current);
      }
      const effCap = boostActive ? mults.comboCap * 2 : mults.comboCap;
      const surge = newCombo >= 300 ? COMBO_SURGE_300 : newCombo >= 100 ? COMBO_SURGE_100 : 1;
      const comboMultNow = (1 + Math.min(newCombo, effCap) * COMBO_PER_CLICK) * surge;
      const stormMult = nowMs < clickStormUntilRef.current ? CLICK_STORM_MULT : 1;
      const isCrit = Math.random() < multsRef.current.critChance;
      let power = (baseClickPower + perSecondRef.current * multsRef.current.clickSyncRate) * comboMultNow * stormMult;
      if (isCrit) {
        power *= multsRef.current.critMult;
        // クリティカル時の金色フラッシュリング (控えめモードでは出さない)
        if (effectsRef.current !== "calm") {
          const flashId = Date.now();
          setCritFlash(flashId);
          setTimeout(() => setCritFlash((f) => (f === flashId ? null : f)), 500);
        }
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const id = ++popId.current;
      // +N は毎回同じ位置（コイン上部の中央）から出す。クリック位置で出すと
      // 数字の出る場所が毎回変わって見づらいため。横ブレも決定的な小さい値に。
      setPops((p) => [
        ...p.slice(-12),
        { id, x: rect.width / 2, y: rect.height * 0.2, dx: ((id % 3) - 1) * 12, text: isCrit ? `+${formatNumber(power)} クリティカル！` : `+${formatNumber(power)}`, crit: isCrit },
      ]);
      setTimeout(() => setPops((p) => p.filter((x) => x.id !== id)), 700);
      // コンボ段階ボーナス: 50/100/200/300/500 に到達したら即コイン + 通知。
      let tierBonus = 0;
      let tierLabel = "";
      for (const t of COMBO_TIERS) {
        if (newCombo >= t.at && comboTierHitRef.current < t.at) {
          tierBonus = power * t.bonus;
          tierLabel = t.label;
          comboTierHitRef.current = t.at;
        }
      }
      // 裏技 C1/C2 (Team C)：777回目のクリック／コンボ111。報酬は小さめ・回数制限付き。
      // 総クリック数は ref で同期的に数える（連打でレンダーが追いつかない間も正確に）。
      totalClicksRef.current += 1;
      const newTotalClicks = totalClicksRef.current;
      let secretBonus = 0;
      let secretToast = "";
      if (checkLuckySeven(newTotalClicks)) {
        const reward = luckySevenReward(perSecondRef.current, stateRef.current.coins);
        markLuckySevenClaimed();
        secretBonus += reward;
        secretToast = `🎰 ラッキーセブン！ +${formatNumber(reward)} コイン！`;
      }
      if (checkRepeatingCombo(newCombo) && !repeatingComboAwardedRef.current) {
        repeatingComboAwardedRef.current = true;
        const bonus = repeatingComboBonus(power);
        secretBonus += bonus;
        secretToast = secretToast
          ? `${secretToast} 🌀 ゾロ目コンボ！ +${formatNumber(bonus)} コイン！`
          : `🌀 ゾロ目コンボ！ +${formatNumber(bonus)} コイン！`;
      }
      if (tierLabel) {
        setToast({ id: Date.now(), text: `🔥 ${tierLabel} ボーナス +${formatNumber(tierBonus)} コイン！` });
        if (soundRef.current) playChime("milestone", effectsRef.current === "calm");
      }
      if (secretToast) {
        setToast({ id: Date.now(), text: secretToast });
        if (soundRef.current) playChime("milestone", effectsRef.current === "calm");
      }
      if (soundRef.current) {
        playClickSound(newCombo, effectsRef.current === "calm");
        if (isCrit) playChime("crit", effectsRef.current === "calm");
      }
      setState((s) => ({
        ...s,
        coins: s.coins + power + tierBonus + secretBonus,
        totalClicks: s.totalClicks + 1,
        totalEarned: s.totalEarned + power + tierBonus + secretBonus,
        totalEarnedRun: s.totalEarnedRun + power + tierBonus + secretBonus,
        bestCombo: Math.max(s.bestCombo, newCombo),
        bestClickPower: Math.max(s.bestClickPower, power),
        crits: s.crits + (isCrit ? 1 : 0),
      }));
      // 1分間の連打チャレンジはクリック時に即判定する
      const perMinute = clickTimesRef.current.length;
      const fresh = CHALLENGES.filter(
        (c) => c.kind === "clicksInMinute" && !stateRef.current.challenges.includes(c.id) && perMinute >= c.target,
      );
      awardChallenges(fresh);
    },
    [baseClickPower, mults.comboCap, awardChallenges],
  );

  const clickGolden = () => {
    const g = goldenRef.current;
    if (!g) return;
    goldenRef.current = null;
    setGolden(null);
    // 金の連鎖: 25% で次の金のボーナスが 10〜20 秒後に来る (報酬 1.5 倍)。
    const chained = chainRef.current;
    chainRef.current = false;
    if (Math.random() < GOLDEN_CHAIN_CHANCE) {
      chainRef.current = true;
      nextGoldenAtRef.current = Date.now() + (10 + Math.random() * 10) * 1000;
    } else {
      nextGoldenAtRef.current = Date.now() + ((GOLDEN_SPAWN_MIN_S + Math.random() * (GOLDEN_SPAWN_MAX_S - GOLDEN_SPAWN_MIN_S)) * 1000) / Math.max(0.5, multsRef.current.goldenRate);
    }
    const chainMult = chained ? GOLDEN_CHAIN_MULT : 1;
    const chainLabel = chained ? "⛓️ 連鎖×1.5！ " : "";
    // スキル型ゴールデン: 光るリング (1秒周期) が一番強い瞬間に押すと報酬アップ。外しても通常報酬。
    const phase = ((Date.now() - g.spawnedAt) % GOLDEN_TIMING_CYCLE_MS) / GOLDEN_TIMING_CYCLE_MS;
    const timingMult = phase < GOLDEN_TIMING_PERFECT ? 3 : phase < GOLDEN_TIMING_GOOD ? 2 : 1;
    const durMult = timingMult === 3 ? 1.5 : timingMult === 2 ? 1.25 : 1;
    const timingLabel = timingMult === 3 ? "🎯 ジャスト！" : timingMult === 2 ? "👍 グッド！" : "";
    if (g.type === "lucky") {
      // ラッキー: 15 分ぶんの生産か所持金の 5% の小さい方 (最低 +50。2026-11-27: 15% → 5%)
      const reward = Math.max(50, Math.min(perSecond * 900, stateRef.current.coins * 0.05)) * timingMult * chainMult;
      setState((s) => ({ ...s, coins: s.coins + reward, totalEarned: s.totalEarned + reward, totalEarnedRun: s.totalEarnedRun + reward, goldenClicked: s.goldenClicked + 1, perfectGoldens: s.perfectGoldens + (timingMult === 3 ? 1 : 0) }));
      setToast({ id: Date.now(), text: `${timingLabel}${chainLabel}🌟 ラッキー！ +${formatNumber(reward)} コイン${timingMult > 1 ? ` (×${timingMult})` : ""}` });
      if (soundRef.current) playChime("golden", effectsRef.current === "calm");
    } else if (g.type === "frenzy") {
      // フィーバー: 30 秒間 生産 x3 (タイミングが良いと持続時間が伸びる)
      const secs = Math.round(FRENZY_SECONDS * durMult * chainMult);
      frenzyUntilRef.current = Date.now() + secs * 1000;
      setFrenzyUntil(frenzyUntilRef.current);
      setState((s) => ({ ...s, goldenClicked: s.goldenClicked + 1, frenzies: s.frenzies + 1, perfectGoldens: s.perfectGoldens + (timingMult === 3 ? 1 : 0) }));
      setToast({ id: Date.now(), text: `${timingLabel}${chainLabel}🔥 フィーバー！ ${secs}秒間 生産 x${FRENZY_MULT}` });
      if (soundRef.current) playChime("golden", effectsRef.current === "calm");
    } else if (g.type === "clickStorm") {
      // クリックスストーム: 15 秒間 クリック威力 x5 (タイミングが良いと持続時間が伸びる)
      const secs = Math.round(CLICK_STORM_SECONDS * durMult * chainMult);
      clickStormUntilRef.current = Date.now() + secs * 1000;
      setClickStormUntil(clickStormUntilRef.current);
      setState((s) => ({ ...s, goldenClicked: s.goldenClicked + 1, clickStorms: s.clickStorms + 1, perfectGoldens: s.perfectGoldens + (timingMult === 3 ? 1 : 0) }));
      setToast({ id: Date.now(), text: `${timingLabel}${chainLabel}⚡ クリックスストーム！ ${secs}秒間 クリック威力 x${CLICK_STORM_MULT}` });
      if (soundRef.current) playChime("golden", effectsRef.current === "calm");
    } else if (g.type === "jackpot") {
      // ジャックポット: 3 時間ぶんの生産か所持金の 8% の小さい方 (最低 +200。2026-11-27: 25% → 8%)
      const reward = Math.max(200, Math.min(perSecond * 60 * JACKPOT_MINUTES, stateRef.current.coins * 0.08)) * timingMult * chainMult;
      setState((s) => ({ ...s, coins: s.coins + reward, totalEarned: s.totalEarned + reward, totalEarnedRun: s.totalEarnedRun + reward, goldenClicked: s.goldenClicked + 1, jackpots: s.jackpots + 1, perfectGoldens: s.perfectGoldens + (timingMult === 3 ? 1 : 0) }));
      setToast({ id: Date.now(), text: `${timingLabel}${chainLabel}🎰 ジャックポット！ +${formatNumber(reward)} コイン${timingMult > 1 ? ` (×${timingMult})` : ""}` });
      if (soundRef.current) playChime("golden", effectsRef.current === "calm");
    } else if (g.type === "goldRush") {
      // ゴールドラッシュ: 60 秒間 生産 x3 (タイミングが良いと持続時間が伸びる)
      const secs = Math.round(GOLD_RUSH_SECONDS * durMult * chainMult);
      goldRushUntilRef.current = Date.now() + secs * 1000;
      setGoldRushUntil(goldRushUntilRef.current);
      setState((s) => ({ ...s, goldenClicked: s.goldenClicked + 1, goldRushes: s.goldRushes + 1, perfectGoldens: s.perfectGoldens + (timingMult === 3 ? 1 : 0) }));
      setToast({ id: Date.now(), text: `${timingLabel}${chainLabel}💰 ゴールドラッシュ！ ${secs}秒間 生産 x${GOLD_RUSH_MULT}` });
      if (soundRef.current) playChime("golden", effectsRef.current === "calm");
    } else if (g.type === "luckyCoin") {
      // ラッキーコイン: 30 分ぶんの生産か所持金の 3% の小さい方 (最低 +100。2026-11-27: 10% → 3%)
      const reward = Math.max(100, Math.min(perSecond * 1800, stateRef.current.coins * 0.03)) * timingMult * chainMult;
      setState((s) => ({ ...s, coins: s.coins + reward, totalEarned: s.totalEarned + reward, totalEarnedRun: s.totalEarnedRun + reward, goldenClicked: s.goldenClicked + 1, luckyCoins: s.luckyCoins + 1, perfectGoldens: s.perfectGoldens + (timingMult === 3 ? 1 : 0) }));
      setToast({ id: Date.now(), text: `${timingLabel}${chainLabel}🪙 ラッキーコイン！ +${formatNumber(reward)} コイン${timingMult > 1 ? ` (×${timingMult})` : ""}` });
      if (soundRef.current) playChime("golden", effectsRef.current === "calm");
    } else if (g.type === "megaLucky") {
      // メガラッキー: 10 分ぶんの生産か所持金の 10% の小さい方 (最低 +1,000。2026-11-27: 50% → 10%)
      const reward = Math.max(1_000, Math.min(perSecond * 60 * MEGA_LUCKY_MINUTES, stateRef.current.coins * 0.10)) * timingMult * chainMult;
      setState((s) => ({ ...s, coins: s.coins + reward, totalEarned: s.totalEarned + reward, totalEarnedRun: s.totalEarnedRun + reward, goldenClicked: s.goldenClicked + 1, megaLuckies: s.megaLuckies + 1, perfectGoldens: s.perfectGoldens + (timingMult === 3 ? 1 : 0) }));
      setToast({ id: Date.now(), text: `${timingLabel}${chainLabel}💎 メガラッキー！ +${formatNumber(reward)} コイン${timingMult > 1 ? ` (×${timingMult})` : ""}` });
      if (soundRef.current) playChime("golden", effectsRef.current === "calm");
    } else if (g.type === "comboBoost") {
      // コンボブースト: 30 秒間 コンボの猶予 2 倍・コンボ上限 2 倍 (タイミングが良いと持続時間が伸びる)
      const secs = Math.round(COMBO_BOOST_SECONDS * durMult * chainMult);
      comboBoostUntilRef.current = Date.now() + secs * 1000;
      setComboBoostUntil(comboBoostUntilRef.current);
      setState((s) => ({ ...s, goldenClicked: s.goldenClicked + 1, comboBoosts: s.comboBoosts + 1, perfectGoldens: s.perfectGoldens + (timingMult === 3 ? 1 : 0) }));
      setToast({ id: Date.now(), text: `${timingLabel}${chainLabel}🌀 コンボブースト！ ${secs}秒間 コンボの猶予・上限 2 倍` });
      if (soundRef.current) playChime("golden", effectsRef.current === "calm");
    } else {
      // 施設フィーバー: ランダムな所持施設 1 種が 30 秒間 生産 x10 (タイミングが良いと持続時間が伸びる)
      const owned = GENERATORS.filter((gen) => (stateRef.current.gens[gen.id] ?? 0) > 0);
      const target = owned.length > 0 ? owned[Math.floor(Math.random() * owned.length)] : null;
      if (!target) return;
      const secs = Math.round(BUILDING_FRENZY_SECONDS * durMult * chainMult);
      const bf = { genId: target.id, until: Date.now() + secs * 1000 };
      buildingFrenzyRef.current = bf;
      setBuildingFrenzy(bf);
      setState((s) => ({ ...s, goldenClicked: s.goldenClicked + 1, buildingFrenzies: s.buildingFrenzies + 1, perfectGoldens: s.perfectGoldens + (timingMult === 3 ? 1 : 0) }));
      setToast({ id: Date.now(), text: `${timingLabel}${chainLabel}🏭 ${target.name}フィーバー！ ${secs}秒間 生産 x${BUILDING_FRENZY_MULT}` });
      if (soundRef.current) playChime("golden", effectsRef.current === "calm");
    }
  };

  /** 勝負を始める (賭け金は所持金の一部。失敗しても生産は止まらない)。 */
  const startWager = () => {
    if (wagerRef.current) return;
    const coins = stateRef.current.coins;
    const bet = Math.floor(coins * wagerRate);
    if (bet < 10) return;
    const w = { bet, endsAt: Date.now() + WAGER_SECONDS * 1000, clicks: 0, rate: wagerRate };
    wagerRef.current = w;
    setWager(w);
    // 勝負中に閉じても賭け金が消えないよう即保存する (#20)。
    // 所持金からの引き落としも定期保存を待たずに保存する。
    persistWager(loadedForRef.current, w);
    setState((s) => ({ ...s, coins: s.coins - bet }));
    // 引き落とし後の所持金をその場で保存する (定期保存前に閉じると
    // 賭け金未払いのまま勝負だけ再開できてしまうため)。
    saveClickerSave({ ...stateRef.current, coins: stateRef.current.coins - bet });
    setToast({ id: Date.now(), text: `🎲 勝負スタート！ ${formatNumber(bet)} コインを賭けたよ。60秒間たくさんクリックしてね（60回で大成功！）` });
  };

  /** 勝負の結果を確定する (クリック数で決まる。運だけではない)。 */
  const resolveWager = useCallback(() => {
    const w = wagerRef.current;
    if (!w) return;
    wagerRef.current = null;
    setWager(null);
    persistWager(loadedForRef.current, null);
    const clicks = w.clicks;
    let ret = 0;
    let label = "";
    if (clicks >= WAGER_CLICKS_BIG) {
      ret = Math.floor(w.bet * WAGER_BIG_RETURN);
      applyBoost(WAGER_BIG_BOOST, WAGER_BOOST_SECONDS, "勝負ボーナス");
      label = `🎉 勝負大成功！ ${clicks}回クリック！ +${formatNumber(ret)} コイン＆60秒間 生産×${WAGER_BIG_BOOST}`;
    } else if (clicks >= WAGER_CLICKS_WIN) {
      ret = Math.floor(w.bet * WAGER_WIN_RETURN);
      applyBoost(WAGER_WIN_BOOST, WAGER_BOOST_SECONDS, "勝負ボーナス");
      label = `🎉 勝負成功！ ${clicks}回クリック！ +${formatNumber(ret)} コイン＆60秒間 生産×${WAGER_WIN_BOOST}`;
    } else if (clicks >= WAGER_CLICKS_SMALL) {
      ret = w.bet;
      label = `🙂 勝負小成功（${clicks}回）。賭け金 ${formatNumber(w.bet)} コインが戻ってきたよ`;
    } else {
      label = `💦 勝負失敗…（${clicks}回）。賭け金 ${formatNumber(w.bet)} コインは没収。生産は止まらないから大丈夫！`;
    }
    // 2026-12-18 日次 #8: 累計獲得には利益分だけ加算する (払い戻し全額を
    // 加算すると賭け金の往復でマイルストーン・転生条件を水増しできる)。
    const profit = Math.max(0, ret - w.bet);
    setState((s) => ({
      ...s,
      coins: s.coins + ret,
      totalEarned: s.totalEarned + profit,
      totalEarnedRun: s.totalEarnedRun + profit,
      wagersPlayed: s.wagersPlayed + 1,
      wagersWon: s.wagersWon + (clicks >= WAGER_CLICKS_WIN ? 1 : 0),
    }));
    setToast({ id: Date.now(), text: label });
  }, [applyBoost]);

  const buyGen = useCallback((g: Generator, amount: 1 | 10 | 100) => {
    // 日替わりセール対象は半額 (行の表示と同じ割引)。
    const discount = dailyDealDiscount(g.id, new Date());
    setState((s) => {
      const owned = s.gens[g.id] ?? 0;
      const n = amount === 100 ? maxAffordable(g.baseCost, g.growth, owned, s.coins / discount) : amount;
      const c = cost(g.baseCost, g.growth, owned, n) * discount;
      if (n <= 0 || c > s.coins) return s;
      return { ...s, coins: s.coins - c, gens: { ...s.gens, [g.id]: owned + n } };
    });
    setFlashGen(g.id);
    setTimeout(() => setFlashGen((f) => (f === g.id ? null : f)), 600);
  }, []);

  /** 施設レベルアップ (ティア制で上限なし。10Lv ごとにティアが上がり、1Lv あたりのボーナスも増える)。 */
  const buyGenLevel = useCallback((g: Generator) => {
    setState((s) => {
      const lv = s.genLevels[g.id] ?? 0;
      const c = genLevelCost(g, lv);
      if (c > s.coins) return s;
      return { ...s, coins: s.coins - c, genLevels: { ...s.genLevels, [g.id]: lv + 1 } };
    });
    setFlashGen(g.id);
    setTimeout(() => setFlashGen((f) => (f === g.id ? null : f)), 600);
  }, []);

  const buyClickUp = useCallback((u: (typeof CLICK_UPGRADES)[number]) => {
    setState((s) => {
      const owned = s.clickUps[u.id] ?? 0;
      const c = u.baseCost * Math.pow(u.growth, owned);
      if (c > s.coins) return s;
      return { ...s, coins: s.coins - c, clickUps: { ...s.clickUps, [u.id]: owned + 1 } };
    });
  }, []);

  const buyGenUp = useCallback((id: string, c: number) => {
    setState((s) => {
      if ((s.genUps[id] ?? 0) > 0 || c > s.coins) return s;
      return { ...s, coins: s.coins - c, genUps: { ...s.genUps, [id]: 1 } };
    });
  }, []);

  const buySynergyUp = useCallback((u: SynergyUpgrade) => {
    setState((s) => {
      if ((s.synergyUps[u.id] ?? 0) > 0 || u.cost > s.coins) return s;
      if ((s.gens[u.sourceGenId] ?? 0) < u.minOwned) return s;
      return { ...s, coins: s.coins - u.cost, synergyUps: { ...s.synergyUps, [u.id]: 1 } };
    });
  }, []);

  const buyGlobalUp = useCallback((u: GlobalUpgrade) => {
    setState((s) => {
      if ((s.globalUps[u.id] ?? 0) > 0 || u.cost > s.coins) return s;
      if (u.requires && !(s.globalUps[u.requires] ?? 0)) return s;
      return { ...s, coins: s.coins - u.cost, globalUps: { ...s.globalUps, [u.id]: 1 } };
    });
  }, []);

  const buyShop = useCallback((item: PrestigeShopItem) => {
    setState((s) => {
      const lv = s.prestigeShop[item.id] ?? 0;
      if (lv >= item.maxLevel) return s;
      const c = prestigeShopCost(item, lv);
      if (s.prestigePoints < c) return s;
      return { ...s, prestigePoints: s.prestigePoints - c, prestigeShop: { ...s.prestigeShop, [item.id]: lv + 1 } };
    });
  }, []);

  const buyAscensionShop = useCallback((item: AscensionShopItem) => {
    setState((s) => {
      const lv = s.ascensionShop[item.id] ?? 0;
      if (lv >= item.maxLevel) return s;
      const c = ascensionShopCost(item, lv);
      if (s.ascensionPoints < c) return s;
      return { ...s, ascensionPoints: s.ascensionPoints - c, ascensionShop: { ...s.ascensionShop, [item.id]: lv + 1 } };
    });
  }, []);

  /** 研究を買う (永続・転生/覚醒でも消えない)。 */
  const buyResearch = useCallback((item: ResearchItem) => {
    setState((s) => {
      if (s.research[item.id]) return s;
      if (item.requires && !s.research[item.requires]) return s;
      if (s.totalEarned < item.unlockAt) return s;
      if (item.unlockPrestiges != null && s.prestiges < item.unlockPrestiges) return s;
      if (item.unlockAscensions != null && s.ascensions < item.unlockAscensions) return s;
      if (item.cost > s.coins) return s;
      return { ...s, coins: s.coins - item.cost, research: { ...s.research, [item.id]: 1 } };
    });
  }, []);

  /** 庭園: 空いている区画に種を植える (コインを払う)。 */
  const plantSeed = useCallback((seed: GardenSeed) => {
    setState((s) => {
      if (s.coins < seed.cost) return s;
      if (s.totalEarned < seed.unlockAt) return s;
      const idx = s.gardenPlots.findIndex((p) => p === null);
      if (idx < 0) return s;
      const plots = [...s.gardenPlots];
      plots[idx] = { seed: seed.id, plantedAt: Date.now() };
      return { ...s, coins: s.coins - seed.cost, gardenPlots: plots };
    });
  }, []);

  /** 庭園: 育った作物を収穫する。 */
  const harvestPlot = useCallback((idx: number) => {
    const plot = stateRef.current.gardenPlots[idx];
    if (!plot) return;
    const seed = GARDEN_SEEDS.find((x) => x.id === plot.seed);
    if (!seed) return;
    if (Date.now() - plot.plantedAt < seed.growMs) return;
    if (seed.effect === "golden") {
      // 次の金のボーナスをすぐに出現させる (出ている最中なら次の枠で)。
      nextGoldenAtRef.current = Date.now();
    }
    setState((s) => {
      const cur = s.gardenPlots[idx];
      if (!cur || cur.seed !== seed.id) return s;
      const plots = [...s.gardenPlots];
      plots[idx] = null;
      if (seed.effect === "coins") {
        const reward = perSecondRef.current * 60 * seed.value;
        return { ...s, gardenPlots: plots, coins: s.coins + reward, totalEarned: s.totalEarned + reward, totalEarnedRun: s.totalEarnedRun + reward };
      }
      if (seed.effect === "prod") {
        return { ...s, gardenPlots: plots, gardenProdBonus: Math.min(GARDEN_PROD_CAP, s.gardenProdBonus + seed.value) };
      }
      if (seed.effect === "prestige") {
        return { ...s, gardenPlots: plots, prestigePoints: s.prestigePoints + seed.value };
      }
      return { ...s, gardenPlots: plots };
    });
    const toastText =
      seed.effect === "coins"
        ? `🌱 ${seed.name}を収穫！ ${seed.value}分ぶんの生産を獲得`
        : seed.effect === "golden"
          ? `🌱 ${seed.name}を収穫！ すぐに金のボーナスが出現するよ`
          : seed.effect === "prod"
            ? `🌱 ${seed.name}を収穫！ 全生産が永続 +${Math.round(seed.value * 100)}% (今 +${Math.round(Math.min(GARDEN_PROD_CAP, stateRef.current.gardenProdBonus + seed.value) * 100)}%)`
            : `🌱 ${seed.name}を収穫！ 転生ポイント +${seed.value}`;
    setToast({ id: Date.now(), text: toastText });
  }, []);

  /** クエスト: 条件を満たしたクエストの報酬を受け取る (順番通り)。 */
  const claimQuest = useCallback((q: Quest) => {
    const s = stateRef.current;
    if (s.quests.includes(q.id)) return;
    const idx = QUESTS.findIndex((x) => x.id === q.id);
    if (idx > 0 && !s.quests.includes(QUESTS[idx - 1].id)) return;
    if (questProgress(q, s) < q.target) return;
    setState((prev) => {
      if (prev.quests.includes(q.id)) return prev;
      const quests = [...prev.quests, q.id];
      if (q.reward.kind === "coins") {
        return { ...prev, quests, coins: prev.coins + q.reward.value, totalEarned: prev.totalEarned + q.reward.value, totalEarnedRun: prev.totalEarnedRun + q.reward.value };
      }
      return { ...prev, quests, prestigePoints: prev.prestigePoints + q.reward.value };
    });
    setToast({
      id: Date.now(),
      text: `🎯 クエスト達成「${q.title}」: ${q.reward.kind === "coins" ? `+${formatNumber(q.reward.value)} コイン` : `転生ポイント +${q.reward.value}`}`,
    });
  }, []);

  /** 買える施設をまとめて買う (安い施設から順に最大数ずつ)。 */
  const buyAllAffordable = useCallback(() => {
    let bought = false;
    setState((s) => {
      let coins = s.coins;
      const gens = { ...s.gens };
      const today = new Date();
      for (const g of GENERATORS) {
        const owned = gens[g.id] ?? 0;
        if (s.totalEarned < g.unlockAt && owned === 0) continue;
        const discount = dailyDealDiscount(g.id, today);
        const n = maxAffordable(g.baseCost, g.growth, owned, coins / discount);
        if (n <= 0) continue;
        const c = cost(g.baseCost, g.growth, owned, n) * discount;
        if (c > coins) continue;
        coins -= c;
        gens[g.id] = owned + n;
        bought = true;
      }
      if (coins === s.coins) return s;
      return { ...s, coins, gens };
    });
    if (bought) setToast({ id: Date.now(), text: "🛒 買える施設をまとめて買ったよ" });
  }, []);

  const gain = effectivePrestigeGain(state.totalEarnedRun, state.prestiges);
  const aGain = ascensionGain(state.totalEarnedRun);
  const canAscend = state.prestiges >= ASCENSION_MIN_PRESTIGES && aGain > 0;
  /** 全コンプリートの進み具合 (超越の解放判定用)。 */
  const completion = clickerCompletion(state);
  const canTranscendNow = canTranscend(state, state.tier);
  /** 次の世界へ進むための総合進捗 (7分野の平均)。プレイ画面でも常に見せる。 */
  const completionPct = completion.categories.length
    ? completion.categories.reduce((sum, c) => sum + Math.min(1, Math.max(0, c.progress)), 0) / completion.categories.length
    : 0;

  const doPrestige = () => {
    if (gain <= 0) return;
    if (
      !window.confirm(
        `転生しますか？\n【失うもの】コイン・施設・施設レベル・クリック強化・施設専用強化・相乗強化・庭園の作物\n【残るもの】超越ティア・全体強化・研究・転生ショップ・転生ポイント・型・称号・目標・挑戦・クエスト・庭園の永続ボーナス・総クリック・累計獲得・コインスキン・デイリー連続\n代わりに転生ポイント +${gain} を獲得し、転生ボーナス（生産・クリック +${prestigeBonusPercent(state.prestiges + 1)}%）が永続します。転生直後は3分間 生産×2 の再出発ブースト付き。`,
      )
    )
      return;
    const startCoins = 10_000 * (state.prestigeShop["p_start"] ?? 0) + 100_000 * (state.prestigeShop["p_start2"] ?? 0);
    setCombo(0);
    comboRef.current = 0;
    comboTierHitRef.current = 0;
    frenzyUntilRef.current = 0;
    setFrenzyUntil(0);
    goldRushUntilRef.current = 0;
    setGoldRushUntil(0);
    clickStormUntilRef.current = 0;
    setClickStormUntil(0);
    buildingFrenzyRef.current = null;
    setBuildingFrenzy(null);
    // 勝負・ブーストもリセット (賭け金はコインと一緒に消える)。
    wagerRef.current = null;
    setWager(null);
    persistWager(loadedForRef.current, null);
    boostRef.current = null;
    setBoost(null);
    // 転生後のセーブをその場で作り、state・ローカル・サーバーへ即反映する。
    // (doTranscend と同じく、1 秒間隔の定期保存だけだと転生直後にタブを閉じたときに
    // サーバーへ tier 付きセーブが届かず、別端末で tier 0 に上書きされて消える。)
    const base = stateRef.current;
    const prestiged: Save = {
      ...emptySave(),
      coins: startCoins,
      totalClicks: base.totalClicks,
      totalEarned: base.totalEarned,
      totalEarnedRun: 0,
      tier: base.tier,
      tierReachedAt: base.tierReachedAt,
      prestiges: base.prestiges + 1,
      prestigePoints: base.prestigePoints + gain,
      prestigeShop: base.prestigeShop,
      milestones: base.milestones,
      challenges: base.challenges,
      quests: base.quests,
      gardenProdBonus: base.gardenProdBonus,
      jackpots: base.jackpots,
      goldRushes: base.goldRushes,
      luckyCoins: base.luckyCoins,
      perfectGoldens: base.perfectGoldens,
      megaLuckies: base.megaLuckies,
      comboBoosts: base.comboBoosts,
      wagersPlayed: base.wagersPlayed,
      wagersWon: base.wagersWon,
      style: pendingStyle ?? base.style,
      ascensions: base.ascensions,
      ascensionPoints: base.ascensionPoints,
      ascensionShop: base.ascensionShop,
      globalUps: base.globalUps,
      research: base.research,
      coinSkin: base.coinSkin,
      lastDaily: base.lastDaily,
      dailyStreak: base.dailyStreak,
      goldenClicked: base.goldenClicked,
      frenzies: base.frenzies,
      clickStorms: base.clickStorms,
      buildingFrenzies: base.buildingFrenzies,
      crits: base.crits,
      bestCombo: base.bestCombo,
      bestPerSecond: base.bestPerSecond,
      bestClickPower: base.bestClickPower,
      playSeconds: base.playSeconds,
      lastSeen: Date.now(),
    };
    setState(prestiged);
    saveClickerSave(prestiged);
    // reset() / doTranscend と同じくサーバーへ即送信する (30 秒スロットルを無視)。
    pushClickerProgress(prestiged, true);
    setPendingStyle(null);
    applyBoost(REBIRTH_BOOST_MULT, PRESTIGE_BOOST_SECONDS, "再出発ブースト");
    setShopSnap({ coins: startCoins, totalEarned: state.totalEarned });
    updateScoreRecord("clicker:total", state.totalEarned, { tier: prestiged.tier ?? state.tier ?? 0 });
    // 控えめモードでは演出オーバーレイを出さず、トーストだけにする。
    if (effectsRef.current !== "calm") setCelebrate({ kind: "prestige", text: "転生！", sub: `転生ポイント +${gain} ・ 3分間 生産×2` });
    if (soundRef.current) playChime("prestige", effectsRef.current === "calm");
    setToast({ id: Date.now(), text: `🔄 転生完了！ 転生ポイント +${gain}` });
  };

  const doAscension = () => {
    if (!canAscend) return;
    if (
      !window.confirm(
        `覚醒しますか？\n【失うもの】コイン・施設・施設レベル・クリック強化・施設専用強化・相乗強化・転生回数・転生ポイント・庭園の作物\n【残るもの】超越ティア・全体強化・研究・転生ショップ・覚醒ショップ・覚醒ポイント・型・称号・目標・挑戦・クエスト・庭園の永続ボーナス・総クリック・累計獲得・コインスキン・デイリー連続\n代わりに覚醒ポイント +${aGain} を獲得し、覚醒ボーナス（生産・クリック +${(state.ascensions + 1) * 100}%）が永続します。覚醒直後は5分間 生産×2 の再出発ブースト付き。`,
      )
    )
      return;
    const startCoins = 1_000_000 * (state.ascensionShop["a_start"] ?? 0) + 10_000_000 * (state.ascensionShop["a_start2"] ?? 0);
    setCombo(0);
    comboRef.current = 0;
    comboTierHitRef.current = 0;
    frenzyUntilRef.current = 0;
    setFrenzyUntil(0);
    goldRushUntilRef.current = 0;
    setGoldRushUntil(0);
    clickStormUntilRef.current = 0;
    setClickStormUntil(0);
    buildingFrenzyRef.current = null;
    setBuildingFrenzy(null);
    // 勝負・ブーストもリセット (賭け金はコインと一緒に消える)。
    wagerRef.current = null;
    setWager(null);
    persistWager(loadedForRef.current, null);
    boostRef.current = null;
    setBoost(null);
    // 覚醒後のセーブをその場で作り、state・ローカル・サーバーへ即反映する。
    // (doTranscend と同じく、1 秒間隔の定期保存だけだと覚醒直後にタブを閉じたときに
    // サーバーへ tier 付きセーブが届かず、別端末で tier 0 に上書きされて消える。)
    const base = stateRef.current;
    const ascended: Save = {
      ...emptySave(),
      coins: startCoins,
      totalClicks: base.totalClicks,
      totalEarned: base.totalEarned,
      totalEarnedRun: 0,
      tier: base.tier,
      tierReachedAt: base.tierReachedAt,
      prestiges: 0,
      prestigePoints: 0,
      prestigeShop: base.prestigeShop,
      milestones: base.milestones,
      challenges: base.challenges,
      quests: base.quests,
      gardenProdBonus: base.gardenProdBonus,
      jackpots: base.jackpots,
      goldRushes: base.goldRushes,
      luckyCoins: base.luckyCoins,
      perfectGoldens: base.perfectGoldens,
      megaLuckies: base.megaLuckies,
      comboBoosts: base.comboBoosts,
      wagersPlayed: base.wagersPlayed,
      wagersWon: base.wagersWon,
      style: base.style,
      ascensions: base.ascensions + 1,
      ascensionPoints: base.ascensionPoints + aGain,
      ascensionShop: base.ascensionShop,
      globalUps: base.globalUps,
      research: base.research,
      coinSkin: base.coinSkin,
      lastDaily: base.lastDaily,
      dailyStreak: base.dailyStreak,
      goldenClicked: base.goldenClicked,
      frenzies: base.frenzies,
      clickStorms: base.clickStorms,
      buildingFrenzies: base.buildingFrenzies,
      crits: base.crits,
      bestCombo: base.bestCombo,
      bestPerSecond: base.bestPerSecond,
      bestClickPower: base.bestClickPower,
      playSeconds: base.playSeconds,
      lastSeen: Date.now(),
    };
    setState(ascended);
    saveClickerSave(ascended);
    // reset() / doTranscend と同じくサーバーへ即送信する (30 秒スロットルを無視)。
    pushClickerProgress(ascended, true);
    applyBoost(REBIRTH_BOOST_MULT, ASCENSION_BOOST_SECONDS, "再出発ブースト");
    setShopSnap({ coins: startCoins, totalEarned: state.totalEarned });
    updateScoreRecord("clicker:total", state.totalEarned, { tier: ascended.tier ?? state.tier ?? 0 });
    // 控えめモードでは演出オーバーレイを出さず、トーストだけにする。
    if (effectsRef.current !== "calm") setCelebrate({ kind: "ascension", text: "覚醒！", sub: `覚醒ポイント +${aGain} ・ 5分間 生産×2` });
    if (soundRef.current) playChime("prestige", effectsRef.current === "calm");
    setToast({ id: Date.now(), text: `✨ 覚醒完了！ 覚醒ポイント +${aGain}` });
  };

  /** 超越 (次のレベルへ): 7 分野の全コンプリートが条件。転生・覚醒より大きなリセットで、
   * 新しい世界ではクリックと全生産が永続で 2 倍になる。 */
  const doTranscend = () => {
    if (!canTranscendNow) return;
    const nextTier = state.tier + 1;
    if (
      !window.confirm(
        `次のレベル「${tierName(nextTier)}」へ進みますか？\n【失うもの】コイン・施設・施設レベル・クリック強化・施設専用強化・相乗強化・全体強化・研究・転生ショップ・覚醒ショップ・転生/覚醒回数とポイント・クエスト・庭園（永続ボーナス含む）・総クリック・最高記録\n【残るもの】累計獲得・目標・挑戦・コインスキン・型・デイリー連続\n代わりにクリックと全生産が永続で ×${tierMult(nextTier)} になります（今 ×${tierMult(state.tier)}）。新しい世界の目標・挑戦・ショップ・研究・クエスト・コレクションをまた最初から進めるよ。`,
      )
    )
      return;
    setCombo(0);
    comboRef.current = 0;
    comboTierHitRef.current = 0;
    frenzyUntilRef.current = 0;
    setFrenzyUntil(0);
    goldRushUntilRef.current = 0;
    setGoldRushUntil(0);
    clickStormUntilRef.current = 0;
    setClickStormUntil(0);
    buildingFrenzyRef.current = null;
    setBuildingFrenzy(null);
    wagerRef.current = null;
    setWager(null);
    persistWager(loadedForRef.current, null);
    boostRef.current = null;
    setBoost(null);
    // 超越したセーブをその場で作り、state・ローカル・サーバーへ即反映する。
    // (以前は 1 秒間隔の定期保存に依存しており、超越直後にタブを閉じると
    // サーバーへ tier が届かず、別端末で tier 0 に上書きされて消えていた。)
    const base = stateRef.current;
    const transcended: Save = {
      ...emptySave(),
      totalEarned: base.totalEarned,
      tier: base.tier + 1,
      // このティアに到達した時刻。競合解決で「ティアが大きい方を残す」判断に使う。
      tierReachedAt: Date.now(),
      milestones: base.milestones,
      challenges: base.challenges,
      coinSkin: base.coinSkin,
      style: base.style,
      lastDaily: base.lastDaily,
      dailyStreak: base.dailyStreak,
      playSeconds: base.playSeconds,
      lastSeen: Date.now(),
    };
    // 超越前のセーブを 1 世代だけ別キーに残す (ティア消失時の復旧手段)。
    saveTranscendBackup(base);
    setState(transcended);
    saveClickerSave(transcended);
    // reset() と同じくサーバーへ即送信する (30 秒スロットルを無視)。
    pushClickerProgress(transcended, true);
    applyBoost(REBIRTH_BOOST_MULT, 300, "再出発ブースト");
    setShopSnap({ coins: 0, totalEarned: state.totalEarned });
    updateScoreRecord("clicker:total", state.totalEarned, { tier: transcended.tier });
    // 控えめモードでは演出オーバーレイを出さず、トーストだけにする。
    if (effectsRef.current !== "calm")
      setCelebrate({ kind: "transcend", text: "次のレベルへ！", sub: `${tierName(nextTier)} ・ クリックと全生産 ×${tierMult(nextTier)}` });
    if (soundRef.current) playChime("prestige", effectsRef.current === "calm");
    setToast({ id: Date.now(), text: `🌌 ${tierName(nextTier)}へ！ クリックと全生産 ×${tierMult(nextTier)}` });
  };

  const claimDaily = () => {
    if (!dailyAvailable) return;
    const today = new Date().toDateString();
    const yesterday = new Date(Date.now() - 86_400_000).toDateString();
    const newStreak = state.lastDaily === yesterday ? state.dailyStreak + 1 : 1;
    const reward = dailyReward(perSecond, newStreak);
    setState((s) => ({
      ...s,
      coins: s.coins + reward.coins,
      totalEarned: s.totalEarned + reward.coins,
      totalEarnedRun: s.totalEarnedRun + reward.coins,
      prestigePoints: s.prestigePoints + reward.prestigeBonus,
      lastDaily: today,
      dailyStreak: newStreak,
    }));
    setDailyAvailable(false);
    setToast({
      id: Date.now(),
      text: `🎁 デイリーボーナス！ +${formatNumber(reward.coins)} コイン${reward.prestigeBonus > 0 ? " + 転生ポイント 1" : ""}（${newStreak}日連続）`,
    });
  };

  const reset = () => {
    if (!window.confirm("この端末のクリッカーの進行状況をすべて消します。戦績・実績の累計も消えます。よろしいですか？")) return;
    const fresh = emptySave();
    setState(fresh);
    setShopSnap({ coins: 0, totalEarned: 0 });
    saveClickerSave(fresh);
    // リセットした空セーブをサーバーへも送る (送らないと別端末で古い進捗が復活する)。
    pushClickerProgress(fresh, true);
    // 戦績・実績の累計 (clicker:total / clicker_1k / clicker_1m) も消す。
    resetClickerRecord();
    setDailyAvailable(true);
    setCombo(0);
    comboRef.current = 0;
    comboTierHitRef.current = 0;
    frenzyUntilRef.current = 0;
    setFrenzyUntil(0);
    goldRushUntilRef.current = 0;
    setGoldRushUntil(0);
    clickStormUntilRef.current = 0;
    setClickStormUntil(0);
    buildingFrenzyRef.current = null;
    setBuildingFrenzy(null);
    wagerRef.current = null;
    setWager(null);
    persistWager(loadedForRef.current, null);
    boostRef.current = null;
    setBoost(null);
    // 金のボーナス・未反映の生産・連鎖・クリック履歴も消す。
    // 残っているとリセット直後に金のボタンが残ったり、最大 500ms ぶんの
    // 未反映生産が新しいセーブに混ざったりする。
    goldenRef.current = null;
    setGolden(null);
    nextGoldenAtRef.current = Date.now() + (60 + Math.random() * 60) * 1000;
    pendingRef.current = { coins: 0, earned: 0, earnedRun: 0, playSeconds: 0, bestPerSecond: 0 };
    chainRef.current = false;
    clickTimesRef.current = [];
    setWelcomeBack(null);
  };

  const ownedTotal = GENERATORS.reduce((a, g) => a + (state.gens[g.id] ?? 0), 0);
  const achievedCount = state.milestones.length;
  const challengeCount = state.challenges.length;
  const goals = useMemo(() => nextGoals(state), [state]);
  /** 施設の最高レベルと、所持している全施設の最低レベル (称号・スキン・挑戦の判定用) */
  const maxGenLevel = useMemo(() => Math.max(0, ...GENERATORS.map((g) => state.genLevels[g.id] ?? 0)), [state.genLevels]);
  const allGenLevel = useMemo(() => {
    const owned = GENERATORS.filter((g) => (state.gens[g.id] ?? 0) > 0);
    return owned.length > 0 ? Math.min(...owned.map((g) => state.genLevels[g.id] ?? 0)) : 0;
  }, [state.gens, state.genLevels]);
  /** はじめの4施設の最低レベル (未所持は 0。c_allLv10 の進み具合表示用) */
  const allEarlyGenLevel = useMemo(
    () => Math.min(...GENERATORS.filter((g) => g.category === "early").map((g) => state.genLevels[g.id] ?? 0)),
    [state.genLevels],
  );
  /** 1分間のクリック数 (挑戦タブの進み具合用。描画ごとに 1 回だけ計算する) */
  const clicksPerMinute = clickTimesRef.current.filter((t) => Date.now() - t <= 60_000).length;
  /** 研究の取得数 */
  const researchCount = useMemo(() => RESEARCH.filter((r) => state.research[r.id]).length, [state.research]);
  /** 今のクエスト (順番に1つずつ) とその進み具合 */
  const currentQuest = QUESTS.find((q) => !state.quests.includes(q.id)) ?? null;
  const currentQuestProgress = currentQuest ? questProgress(currentQuest, state) : 0;
  /** 次のマイルストーン (累計獲得が目標を超えたら自動で付与される) とその進み具合 */
  const nextMilestone = MILESTONES.find((m) => !state.milestones.includes(m.id)) ?? null;
  const nextMilestoneProgress = nextMilestone ? Math.min(1, state.totalEarned / nextMilestone.target) : 1;
  /** 施設ごとの毎秒生産とシェア (記録タブの内訳用) */
  const productionBreakdown = useMemo(() => {
    const rows = GENERATORS.map((g) => {
      const owned = state.gens[g.id] ?? 0;
      if (owned <= 0) return null;
      let r = owned * g.rate * genMult(g.id, state);
      if (buildingFrenzyActive && buildingFrenzy?.genId === g.id) r *= BUILDING_FRENZY_MULT;
      return { gen: g, owned, rate: r * mults.prodMult };
    }).filter((x): x is { gen: Generator; owned: number; rate: number } => x !== null);
    rows.sort((a, b) => b.rate - a.rate);
    return rows;
  }, [state, mults.prodMult, buildingFrenzyActive, buildingFrenzy]);
  /** 本日の日替わりセール (日付から決まる・半額 3 施設) */
  const deals = useMemo(() => dailyDeals(new Date()), []);
  const dealMap = useMemo(() => new Map(deals.map((d) => [d.genId, d.discount])), [deals]);
  /** 施設ごとの毎秒生産 (分類の合計表示用) */
  const prodByGen = useMemo(() => new Map(productionBreakdown.map((r) => [r.gen.id, r.rate])), [productionBreakdown]);
  /** 施設一覧の絞り込み・並び替え */
  const visibleGens = useMemo(() => {
    const list = GENERATORS.filter((g) => {
      const owned = state.gens[g.id] ?? 0;
      const locked = shopSnap.totalEarned < g.unlockAt && owned === 0;
      if (locked) return genFilter === "all";
      if (genFilter === "affordable") {
        const discount = dealMap.get(g.id) ?? 1;
        return cost(g.baseCost, g.growth, owned, 1) * discount <= shopSnap.coins;
      }
      return true;
    });
    if (genSort === "cheap") {
      return [...list].sort((a, b) => {
        const da = dealMap.get(a.id) ?? 1;
        const db = dealMap.get(b.id) ?? 1;
        return cost(a.baseCost, a.growth, state.gens[a.id] ?? 0, 1) * da - cost(b.baseCost, b.growth, state.gens[b.id] ?? 0, 1) * db;
      });
    }
    if (genSort === "efficiency") {
      // 1秒あたりの生産 1 に対する次の 1 個の値段が安い順 (コスパ順)
      const effKey = (g: Generator) => {
        const perUnit = g.rate * genMult(g.id, state) * mults.prodMult;
        const discount = dealMap.get(g.id) ?? 1;
        const c = cost(g.baseCost, g.growth, state.gens[g.id] ?? 0, 1) * discount;
        return perUnit > 0 ? c / perUnit : Infinity;
      };
      return [...list].sort((a, b) => effKey(a) - effKey(b));
    }
    return list;
  }, [genFilter, genSort, shopSnap, state, mults.prodMult, dealMap]);
  /** 強化タブの表示: 関係あるもの (持っている施設の強化 + 購入済み) だけ出す */
  const visibleGenUps = FACILITY_UPGRADES.filter((u) => (state.genUps[u.id] ?? 0) > 0 || (state.gens[u.genId] ?? 0) > 0 || showAllGenUps);
  const visibleSynergyUps = SYNERGY_UPGRADES.filter((u) => (state.synergyUps[u.id] ?? 0) > 0 || (state.gens[u.sourceGenId] ?? 0) > 0 || showAllSynergyUps);
  /** 施設一覧の分類グループ (おすすめ順のときだけ分類表示。効率順・安い順は全体の並びを優先して平らに表示) */
  const genGroups = useMemo(() => {
    if (genSort !== "default") return null;
    return GEN_CATEGORIES.map((c) => ({ ...c, gens: visibleGens.filter((g) => g.category === c.id) })).filter(
      (c) => c.gens.length > 0,
    );
  }, [visibleGens, genSort]);
  /** 施設 1 行ぶんの表示 (未解放は鍵付きの行)。分類表示と平らな表示で共用する。 */
  const renderGenRow = (g: Generator) => {
    const owned = state.gens[g.id] ?? 0;
    const locked = shopSnap.totalEarned < g.unlockAt && owned === 0;
    if (locked) {
      return (
        <div key={g.id} className="game-chip rounded-2xl p-3 opacity-50 text-xs text-white/60">
          🔒 {g.name}（累計 {formatNumber(g.unlockAt)} コインで解放）
        </div>
      );
    }
    return (
      <FacilityRow
        key={g.id}
        g={g}
        owned={owned}
        shopSnap={shopSnap}
        buyAmount={buyAmount}
        genUps={state.genUps}
        synergyUps={state.synergyUps}
        gens={state.gens}
        genLevels={state.genLevels}
        prodMult={mults.prodMult}
        effPerSecond={effPerSecond}
        discount={dealMap.get(g.id) ?? 1}
        buildingFrenzyGenId={buildingFrenzyActive ? buildingFrenzy!.genId : null}
        flash={flashGen === g.id}
        onBuy={buyGen}
        onLevelUp={buyGenLevel}
      />
    );
  };
  const buildingFrenzyGen = buildingFrenzyActive ? GENERATORS.find((g) => g.id === buildingFrenzy!.genId) : undefined;
  /** 今のコインスキン (見つからなければ金のコイン) と今の称号 */
  const skin: CoinSkin = COIN_SKINS.find((s) => s.id === state.coinSkin) ?? COIN_SKINS[2];
  const title = currentTitle(state.totalEarned, state.prestiges, state.ascensions, maxGenLevel);

  if (!loaded) {
    return <div className="py-16 text-center text-sm text-white/60 animate-pulse">読み込み中…</div>;
  }

  return (
    <div ref={rootRef} className={`space-y-3 select-none ${isFullscreen ? "h-full overflow-y-auto overscroll-contain bg-slate-950 p-4" : ""}`}>
      {/* フルスクリーン中の着信・DM・通知バナー用ホスト（通常時は描画しない） */}
      <TopBannerCenter placement="fullscreen" />
      {/* 2026-11-24 calls-persist A: フルスクリーン中の通話ミニバー（ボイス／DM通話の操作用。通話中のみ描画） */}
      <FullscreenCallBar />
      {/* ヘッダー: 演出トグル + 全画面ボタン */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-black text-white inline-flex items-center gap-1.5">🪙 クリッカー</span>
        <span className="flex items-center gap-1.5">
          <span className="text-[11px] text-white/70">演出</span>
          <span className="flex rounded-full bg-white/10 p-0.5 text-[11px] font-bold">
            <button
              type="button"
              onClick={() => setEffectsMode("full")}
              className={effects === "full" ? "bg-white text-slate-900 rounded-full px-2 py-0.5" : "text-white/70 px-2 py-0.5"}
            >
              しっかり
            </button>
            <button
              type="button"
              onClick={() => setEffectsMode("calm")}
              className={effects === "calm" ? "bg-white text-slate-900 rounded-full px-2 py-0.5" : "text-white/70 px-2 py-0.5"}
            >
              控えめ
            </button>
          </span>
          {isFullscreen && <span className="text-[11px] text-white/70">Escキーで終了</span>}
          <button
            type="button"
            onClick={() => setSoundMode(!soundOn)}
            aria-label={soundOn ? "効果音をオフにする" : "効果音をオンにする"}
            title={soundOn ? "効果音オン (クリックでオフ)" : "効果音オフ (クリックでオン)"}
            className="rounded-full bg-white/10 px-2 py-1 text-[11px] font-bold text-white/80 hover:bg-white/20"
          >
            {soundOn ? "🔊 音あり" : "🔇 音なし"}
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? "全画面を終了する" : "全画面にする"}
            title={isFullscreen ? "全画面を終了 (Esc)" : "全画面にする"}
            className="rounded-full bg-white/10 p-1.5 text-white/80 hover:bg-white/20"
          >
            {isFullscreen ? <Minimize size={15} /> : <Maximize size={15} />}
          </button>
        </span>
      </div>
      {/* Team C（ランキング工夫）：自分の全体順位＋ティア。順位が無い（未プレイ・圏外）ときは何も出さない。 */}
      <MyClickerRank totalEarned={state.totalEarned} worldTier={state.tier ?? 0} />
      {/* デイリーボーナス — 高さを予約してコインの位置を固定する (受け取り済みの表示も同じ高さ) */}
      <div className="flex min-h-[88px] flex-col justify-center">
        {dailyAvailable ? (
          <div className="game-chip rounded-2xl p-3 flex items-center gap-3 game-pop">
            <Gift size={18} className="text-amber-300 shrink-0" />
            <div className="text-xs min-w-0 flex-1">
              <div className="font-bold text-white">🎁 デイリーボーナス（{state.dailyStreak > 0 ? `連続 ${state.dailyStreak} 日` : "初回"}）</div>
              <div className="text-white/70">
                1時間ぶんの生産 +{formatNumber(Math.max(perSecond * 3600, DAILY_BASE_MIN))} コイン以上がもらえるよ
                {state.dailyStreak + 1 >= 7 && (state.dailyStreak + 1) % 7 === 0 ? " ・ 7日連続で転生ポイント +1！" : ""}
              </div>
            </div>
            <button type="button" onClick={claimDaily} className="game-btn-primary rounded-full px-4 py-1.5 text-xs font-black shrink-0 press-scale">
              受け取る
            </button>
          </div>
        ) : (
          state.dailyStreak > 0 && (
            <div className="rounded-2xl p-3 bg-white/5 border border-white/10 flex items-center gap-3">
              <Gift size={18} className="text-white/40 shrink-0" />
              <div className="text-xs min-w-0 flex-1">
                <div className="font-bold text-white/80">デイリーボーナス受け取り済み（連続 {state.dailyStreak} 日）</div>
                <div className="text-white/50">明日また来てね</div>
              </div>
            </div>
          )
        )}
      </div>

      {/* トーストは画面上部の固定表示 (出たり消えたりしても下のコインが動かない) */}
      {toast && (
        <div
          key={toast.id}
          className="fixed left-0 right-0 top-4 z-50 mx-auto w-[min(92vw,480px)] rounded-2xl p-3 text-sm font-black text-amber-100 border border-amber-300/60 bg-gradient-to-r from-amber-500/30 via-yellow-500/25 to-amber-500/30 shadow-[0_0_25px_rgba(251,191,36,0.35)]"
          style={{ animation: "toastPop 0.35s ease-out" }}
        >
          {toast.text}
        </div>
      )}

      {/* 金のボーナス出現中バナー (見逃さないように) — 高さを予約しておき、出たり消えたりしても下のコインが上下に動かないようにする */}
      <div className="min-h-[38px]">
        {golden && (
          <div className="rounded-2xl px-3 py-2.5 bg-gradient-to-r from-amber-500/30 via-yellow-400/30 to-amber-500/30 border border-amber-300/60 text-xs font-black text-amber-100 flex items-center justify-center gap-2">
            ✨ {GOLDEN_META[golden.type].label}が出現中！タップしてゲット！ 残り {Math.ceil((golden.expiresAt - now) / 1000)} 秒（光る瞬間は2〜3倍！）
          </div>
        )}
      </div>

      {/* フィーバー状態バナー — 同じく高さを予約してコインの位置を固定する */}
      <div className="min-h-[38px]">
        {(frenzyActive || goldRushActive || clickStormActive || buildingFrenzyActive || boostActive) && (
          <div
            className={`rounded-2xl px-3 py-2.5 text-xs font-black text-white flex items-center justify-center gap-2 border ${
              frenzyActive
                ? "bg-gradient-to-r from-red-500/40 via-orange-500/40 to-rose-500/40 border-orange-300/60"
                : goldRushActive
                  ? "bg-gradient-to-r from-amber-500/40 via-yellow-500/40 to-orange-500/40 border-amber-300/60"
                  : clickStormActive
                    ? "bg-gradient-to-r from-cyan-500/40 via-sky-500/40 to-blue-500/40 border-sky-300/60"
                    : buildingFrenzyActive
                      ? "bg-gradient-to-r from-violet-500/40 via-purple-500/40 to-fuchsia-500/40 border-purple-300/60"
                      : "bg-gradient-to-r from-emerald-500/40 via-teal-500/40 to-sky-500/40 border-emerald-300/60"
            }`}
          >
            {frenzyActive
              ? `🔥 フィーバー中！ 生産 x${FRENZY_MULT} 残り ${Math.ceil((frenzyUntil - now) / 1000)} 秒`
              : goldRushActive
                ? `💰 ゴールドラッシュ中！ 生産 x${GOLD_RUSH_MULT} 残り ${Math.ceil((goldRushUntil - now) / 1000)} 秒`
                : clickStormActive
                  ? `⚡ クリックスストーム中！ クリック x${CLICK_STORM_MULT} 残り ${Math.ceil((clickStormUntil - now) / 1000)} 秒`
                  : buildingFrenzyActive
                    ? `🏭 ${buildingFrenzyGen?.name ?? ""}フィーバー中！ 生産 x${BUILDING_FRENZY_MULT} 残り ${Math.ceil((buildingFrenzy!.until - now) / 1000)} 秒`
                    : `🚀 ${boost!.label}中！ 生産 x${boost!.mult} 残り ${Math.ceil((boost!.until - now) / 1000)} 秒`}
          </div>
        )}
      </div>

      {/* 左: コインと数字 / 右: ショップ (クッキークリッカー風 2 カラム) */}
      <div className="grid gap-3 lg:gap-4 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] items-start">
        <div className="space-y-3 lg:sticky lg:top-3">
      {/* おかえり表示 (復帰直後に一度だけ。閉じるか20秒で消える) */}
      {welcomeBack && (
        <div className="rounded-2xl px-3 py-2.5 bg-gradient-to-r from-sky-500/25 via-indigo-500/25 to-sky-500/25 border border-sky-300/50 text-xs text-sky-100 leading-relaxed">
          <div className="flex items-start justify-between gap-2">
            <span className="font-black">🌙 おかえりなさい！</span>
            <button type="button" onClick={() => setWelcomeBack(null)} className="text-white/60 hover:text-white shrink-0" aria-label="閉じる">
              ✕
            </button>
          </div>
          <div className="mt-1">
            留守のあいだに +{formatNumber(welcomeBack.gained)} コイン（{welcomeBack.minutes}分ぶん）が貯まってたよ。
            {welcomeBack.boosted && <span className="font-bold text-amber-200"> 4時間以上ぶりの復帰で、5分間 生産×1.5 のおかえりブースト付き！</span>}
          </div>
        </div>
      )}

      {/* スコア */}
      <div className="game-chip rounded-3xl p-4 text-center space-y-2">
        <div className="text-[11px] uppercase tracking-widest text-white/70">今の所持金</div>
        <div className="text-4xl xl:text-5xl font-black tabular-nums text-amber-300 flex items-center justify-center gap-2">
          <Coins size={26} className="text-amber-300" />
          {formatNumber(state.coins)}
        </div>
        <div className="grid grid-cols-2 gap-2 pt-1">
          <div className="rounded-2xl bg-white/5 px-2 py-2.5">
            <div className="text-[10px] text-white/70">1クリックで稼げる</div>
            <div key={clickPowBumpKey} className="text-lg font-black text-white tabular-nums" style={{ animation: clickPowBumpKey ? "numBump 0.45s ease-out" : undefined }}>+{formatNumber(clickPower)}</div>
          </div>
          <div className="rounded-2xl bg-white/5 px-2 py-2.5">
            <div className="text-[10px] text-white/70">毎秒 自動で稼げる</div>
            <div key={perSecBumpKey} className="text-lg font-black text-white tabular-nums" style={{ animation: perSecBumpKey ? "numBump 0.45s ease-out" : undefined }}>+{formatNumber(effPerSecond)}</div>
          </div>
        </div>
        <div className="rounded-2xl bg-white/5 px-2.5 py-2 text-left">
          <div className="flex items-center justify-between gap-2 text-[11px] text-cyan-200/90 tabular-nums">
            <span>🌌 {tierName(state.tier)}{state.tier > 0 && <span> ・ ×{tierMult(state.tier)}</span>}</span>
            <button
              type="button"
              onClick={() => setTab("prestige")}
              className={`rounded-full px-2 py-0.5 font-black ${canTranscendNow ? "bg-violet-500/40 text-white hover:bg-violet-500/60" : "bg-white/10 text-white/75 hover:bg-white/20"}`}
            >
              {state.tier >= TRANSCEND_MAX_TIER ? "最終世界" : canTranscendNow ? `${tierName(state.tier + 1)}へ進める！` : `次の世界まで ${Math.round(completionPct * 100)}%`}
            </button>
          </div>
          {state.tier < TRANSCEND_MAX_TIER && (
            <div className="mt-1 h-1.5 rounded-full bg-white/10 overflow-hidden" aria-hidden>
              <div
                className="h-full rounded-full bg-gradient-to-r from-indigo-400 via-violet-400 to-fuchsia-400 transition-all"
                style={{ width: `${Math.max(3, Math.min(100, completionPct * 100))}%` }}
              />
            </div>
          )}
        </div>
        {/* 転生・覚醒ボーナス行 — 高さを予約してコインの位置を固定する (フィーバー表示は上のバナーに集約) */}
        <div className="min-h-[16px] text-xs text-white/60 tabular-nums">
          {(state.prestiges > 0 || state.ascensions > 0 || mults.clickSyncRate > 0) && (
            <>
              {state.prestiges > 0 && <span className="text-violet-300">転生ボーナス +{prestigeBonusPercent(state.prestiges)}%</span>}
              {state.ascensions > 0 && <span className="text-amber-300"> ・ 覚醒ボーナス +{state.ascensions * 100}%</span>}
              {mults.clickSyncRate > 0 && <span className="text-cyan-300"> ・ 生産連動 +{formatNumber(perSecond * mults.clickSyncRate)}</span>}
            </>
          )}
        </div>
      </div>

      {/* コンボメーター + 次の目標 (いつも次がある・見える化) */}
      <div className="game-chip rounded-3xl p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-black text-orange-300 tabular-nums">
            {combo > 0 ? `🔥 ${combo} コンボ ×${comboMult.toFixed(2)}` : "コンボなし — 連打で威力アップ！"}
          </span>
          <span className="text-[11px] text-white/70 tabular-nums">
            {nextComboTier ? `次は ${nextComboTier.at} でボーナス！` : "コンボMAX！"}
            {comboBoostActive && " 🌀 ブースト中"}
          </span>
        </div>
        <div className="h-2.5 rounded-full bg-white/10 overflow-hidden">
          <div className="h-full rounded-full bg-gradient-to-r from-amber-400 via-orange-500 to-red-500 transition-all duration-150" style={{ width: `${combo > 0 ? comboTierProgress * 100 : 0}%` }} />
        </div>
        {nextMilestone && (
          <div>
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-white/80">🎯 次の目標「{nextMilestone.title}」({nextMilestone.desc})</span>
              <span className="text-white/70 tabular-nums">{formatNumber(state.totalEarned)} / {formatNumber(nextMilestone.target)}</span>
            </div>
            <div className="mt-1 h-2 rounded-full bg-white/10 overflow-hidden">
              <div className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-cyan-400" style={{ width: `${nextMilestoneProgress * 100}%` }} />
            </div>
          </div>
        )}
        {currentQuest && (
          <div>
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-white/80">📜 クエスト「{currentQuest.title}」</span>
              <span className="text-white/70 tabular-nums">{formatNumber(Math.min(currentQuestProgress, currentQuest.target))} / {formatNumber(currentQuest.target)}</span>
            </div>
            <div className="mt-1 h-2 rounded-full bg-white/10 overflow-hidden">
              <div className="h-full rounded-full bg-gradient-to-r from-violet-400 to-fuchsia-400" style={{ width: `${Math.min(1, currentQuestProgress / currentQuest.target) * 100}%` }} />
            </div>
          </div>
        )}
      </div>

      {/* クリック対象 + 金のボーナス */}
      <div className="relative flex justify-center py-1">
        <button
          type="button"
          onPointerDown={click}
          onKeyDown={(e) => {
            // キーボード操作 (Enter / Space) でもクリックできるようにする。連打防止の repeat は無視。
            if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
              e.preventDefault();
              const rect = e.currentTarget.getBoundingClientRect();
              click({ clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, currentTarget: e.currentTarget, button: 0 } as React.MouseEvent<HTMLButtonElement>);
            }
          }}
          onDoubleClick={(e) => e.preventDefault()}
          aria-label="コインをクリックして稼ぐ"
          style={{ WebkitTapHighlightColor: "transparent" }}
          className={`relative w-52 h-52 sm:w-60 sm:h-60 xl:w-72 xl:h-72 rounded-full press-scale select-none touch-none ${
            combo >= 100 ? "shadow-[0_0_45px_rgba(255,140,0,0.65)]" : combo >= 30 ? "shadow-[0_0_28px_rgba(255,120,0,0.4)]" : "shadow-[0_10px_30px_rgba(0,0,0,0.45)]"
          }`}
        >
          {/* 押し込みでつぶれて跳ね返るコイン (pressCount を key にして毎回アニメーションを再発火) */}
          <span key={pressCount} className="absolute inset-0 flex items-center justify-center" style={{ animation: "coinSquash 0.22s ease-out" }}>
            <span className={`absolute inset-0 rounded-full bg-gradient-to-br ${skin.gradient}`} aria-hidden />
            <span className={`absolute inset-[10px] rounded-full border-4 ${skin.ring}`} aria-hidden />
            <span className={`absolute inset-[22px] rounded-full border-2 border-dashed ${skin.ringDashed}`} aria-hidden />
            <span className="relative z-10 flex flex-col items-center gap-0.5">
              <span className="text-5xl xl:text-6xl leading-none" aria-hidden>
                {skin.emoji}
              </span>
              <span className={`text-xl xl:text-2xl font-black ${skin.text}`}>クリック！</span>
              <span className={`text-[11px] font-bold tabular-nums ${skin.subText}`}>1回で +{formatNumber(clickPower)}</span>
              {comboTier && <span className={`text-xs font-black ${skin.text}`}>{comboTier}</span>}
            </span>
          </span>
          {/* コンボの熱さリング (上限までの進み具合) */}
          {combo > 0 && (
            <svg className="absolute -inset-2 z-10 pointer-events-none" viewBox="0 0 100 100" aria-hidden>
              <circle cx="50" cy="50" r="48" fill="none" stroke="rgba(255,255,255,0.15)" strokeWidth="3" />
              <circle
                cx="50"
                cy="50"
                r="48"
                fill="none"
                stroke={combo >= 100 ? "#fbbf24" : "#fb923c"}
                strokeWidth="3"
                strokeLinecap="round"
                strokeDasharray="301.6"
                strokeDashoffset={301.6 * (1 - Math.min(combo, effComboCap) / effComboCap)}
                style={{ transform: "rotate(-90deg)", transformOrigin: "50% 50%", transition: "stroke-dashoffset 0.12s linear" }}
              />
            </svg>
          )}
          {/* クリティカル時の金色フラッシュリング (コイン周りの小さな表示・控えめモードでは出さない) */}
          {critFlash !== null && effects === "full" && (
            <span key={critFlash} className="absolute -inset-2 z-10 rounded-full pointer-events-none" style={{ boxShadow: "0 0 40px rgba(251,191,36,0.9)", animation: "critEdge 0.5s ease-out forwards" }} aria-hidden />
          )}
          {pops.map((p) => (
            <span
              key={p.id}
              className={`absolute z-20 pointer-events-none font-black ${p.crit ? "text-xl bg-gradient-to-r from-yellow-100 via-amber-300 to-orange-400 bg-clip-text text-transparent" : "text-base text-white"}`}
              style={
                {
                  left: p.x,
                  top: p.y,
                  "--dx": `${p.dx}px`,
                  animation: p.crit && effects === "full" ? "clickerFloatCrit 0.8s ease-out forwards" : "clickerFloat 0.7s ease-out forwards",
                  textShadow: p.crit ? undefined : "0 1px 6px rgba(0,0,0,0.6)",
                  filter: p.crit ? "drop-shadow(0 2px 4px rgba(0,0,0,0.5))" : undefined,
                } as React.CSSProperties
              }
            >
              {p.text}
            </span>
          ))}
        </button>
        {golden && (
          <button
            type="button"
            onClick={clickGolden}
            className={`absolute z-20 flex flex-col items-center justify-center w-16 h-16 rounded-full text-white shadow-lg animate-bounce ${GOLDEN_META[golden.type].chip}`}
            style={{ left: `${golden.x}%`, top: `${golden.y}%`, transform: "translate(-50%,-50%)" }}
            aria-label={GOLDEN_META[golden.type].label}
          >
            {/* タイミングの光リング (1秒周期・光が一番強い瞬間がジャスト) */}
            <span className="absolute inset-0 rounded-full bg-amber-300/60 animate-ping" aria-hidden />
            <span className="text-2xl leading-none relative z-10">{GOLDEN_META[golden.type].icon}</span>
            <span className="text-[9px] font-black leading-tight relative z-10">{GOLDEN_META[golden.type].label}</span>
            {/* 残り時間リング */}
            <svg className="absolute inset-0 w-full h-full" viewBox="0 0 64 64" aria-hidden>
              <circle cx="32" cy="32" r="29" fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="3" />
              <circle
                cx="32"
                cy="32"
                r="29"
                fill="none"
                stroke="#fef3c7"
                strokeWidth="3"
                strokeLinecap="round"
                strokeDasharray="182.2"
                strokeDashoffset={182.2 * (1 - Math.max(0, golden.expiresAt - now) / (golden.type === "luckyCoin" ? LUCKY_COIN_VISIBLE_MS : GOLDEN_VISIBLE_MS))}
                style={{ transform: "rotate(-90deg)", transformOrigin: "50% 50%" }}
              />
            </svg>
            <span className="absolute -top-1 -left-1 text-xs" style={{ animation: "sparkleTwinkle 0.9s ease-in-out infinite" }} aria-hidden>
              ✨
            </span>
            <span className="absolute top-1 -right-2 text-[10px]" style={{ animation: "sparkleTwinkle 0.9s ease-in-out 0.3s infinite" }} aria-hidden>
              ✨
            </span>
            <span className="absolute -bottom-1 right-2 text-xs" style={{ animation: "sparkleTwinkle 0.9s ease-in-out 0.6s infinite" }} aria-hidden>
              ✨
            </span>
          </button>
        )}
      </div>

      {/* 今の称号 (コインの下に小さく表示・一覧は記録タブ) */}
      <div className="flex justify-center">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 border border-white/15 px-3 py-1 text-xs font-bold text-amber-200">
          🏅 称号：{title.name}
        </span>
      </div>
      <style jsx>{`
        @keyframes clickerFloat {
          from { opacity: 1; transform: translate(calc(-50% + var(--dx, 0px)), -50%) scale(1); }
          to { opacity: 0; transform: translate(calc(-50% + var(--dx, 0px)), -170%) scale(1.05); }
        }
        @keyframes clickerFloatCrit {
          0% { opacity: 1; transform: translate(calc(-50% + var(--dx, 0px)), -50%) scale(1); }
          40% { opacity: 1; transform: translate(calc(-50% + var(--dx, 0px)), -120%) scale(1.25); }
          100% { opacity: 0; transform: translate(calc(-50% + var(--dx, 0px)), -220%) scale(1.35); }
        }
        @keyframes coinSquash {
          0% { transform: scale(1, 1); }
          35% { transform: scale(0.9, 0.86); }
          70% { transform: scale(1.06, 1.05); }
          100% { transform: scale(1, 1); }
        }
        @keyframes numBump {
          0% { transform: scale(1); }
          40% { transform: scale(1.28); color: #fcd34d; }
          100% { transform: scale(1); }
        }
        @keyframes buyPop {
          0% { transform: scale(1); }
          45% { transform: scale(1.45); }
          100% { transform: scale(1); }
        }
        @keyframes toastPop {
          0% { opacity: 0; transform: scale(0.85) translateY(6px); }
          60% { opacity: 1; transform: scale(1.04) translateY(0); }
          100% { opacity: 1; transform: scale(1) translateY(0); }
        }
        @keyframes confettiFall {
          0% { opacity: 1; transform: translateY(-4vh) rotate(0deg); }
          100% { opacity: 0.9; transform: translateY(105vh) rotate(720deg); }
        }
        @keyframes sparkleTwinkle {
          0%, 100% { opacity: 0.25; transform: scale(0.7); }
          50% { opacity: 1; transform: scale(1.25); }
        }
        @keyframes critEdge {
          0% { opacity: 1; }
          100% { opacity: 0; }
        }
        @keyframes celebratePop {
          0% { opacity: 0; transform: scale(0.5); }
          25% { opacity: 1; transform: scale(1.1); }
          70% { opacity: 1; transform: scale(1); }
          100% { opacity: 0; transform: scale(1.05); }
        }
      `}</style>

      {/* コンボ */}
      <div className="game-chip rounded-2xl px-3 py-2">
        <div className="flex items-center justify-between text-xs">
          <span className="inline-flex items-center gap-1 font-bold text-white/90">
            <Flame size={14} className={combo > 0 ? "text-orange-400" : "text-white/40"} />
            コンボ{" "}
            <span key={combo} className="inline-block tabular-nums" style={{ animation: combo > 0 ? "buyPop 0.25s ease-out" : undefined }}>
              {combo > 0 ? `x${combo}` : "―"}
            </span>
            {comboTier && <span className="text-amber-300">{comboTier}</span>}
          </span>
          <span className="text-white/60 tabular-nums">
            {combo > 0 ? `クリック威力 x${comboMult.toFixed(2)}` : `連打で威力アップ (上限 x${(1 + mults.comboCap * COMBO_PER_CLICK).toFixed(1)})`}
          </span>
        </div>
        <div className="mt-1.5 h-1.5 rounded-full bg-white/10 overflow-hidden">
          <div
            className={`h-full rounded-full transition-[width] duration-100 ${
              combo >= 100
                ? "bg-gradient-to-r from-red-400 via-orange-400 to-amber-300 shadow-[0_0_12px_rgba(251,146,60,0.8)]"
                : combo >= 30
                  ? "bg-gradient-to-r from-orange-500 to-amber-300 shadow-[0_0_8px_rgba(251,146,60,0.6)]"
                  : "bg-gradient-to-r from-orange-400 to-amber-300"
            }`}
            style={{ width: `${Math.round(comboLeft * 100)}%` }}
          />
        </div>
      </div>

      {/* これまでの記録 */}
      <div className="grid grid-cols-3 gap-2 text-center">
        {[
          { label: "総クリック数", value: formatNumber(state.totalClicks) },
          { label: "今までの合計", value: formatNumber(state.totalEarned) },
          { label: "施設の数", value: formatNumber(ownedTotal) },
        ].map((s) => (
          <div key={s.label} className="game-chip rounded-xl py-2">
            <div className="text-[10px] text-white/70">{s.label}</div>
            <div className="text-sm font-bold tabular-nums text-white">{s.value}</div>
          </div>
        ))}
      </div>

      {/* 次の目標 (最大 3 つ・タップで該当タブに移動) */}
      {goals.length > 0 && (
        <div className="rounded-2xl px-3 py-2.5 bg-amber-400/10 border border-amber-400/25 space-y-2">
          {goals.map((g) => (
            <button key={g.label} type="button" onClick={() => setTab(g.tab)} className="block w-full text-left">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-bold text-amber-200 truncate">🎯 次の目標：{g.label}</span>
                <span className="text-white/60 tabular-nums shrink-0">あと {formatNumber(g.remaining)}</span>
              </div>
              <div className="mt-1.5 h-1.5 rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-amber-400 to-orange-400"
                  style={{ width: `${Math.round(Math.max(0, Math.min(1, 1 - g.remaining / g.total)) * 100)}%` }}
                />
              </div>
            </button>
          ))}
        </div>
      )}

      {/* 勝負 (リスクとリターン：行動で結果が決まる。賭け金は所持金の最大10%まで) */}
      <div className="game-chip rounded-2xl px-3 py-2.5 space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-black text-white/90">🎲 勝負チャレンジ</span>
          {state.wagersPlayed > 0 && (
            <span className="text-white/60 tabular-nums">
              戦績 {state.wagersWon}勝 / {state.wagersPlayed}戦
            </span>
          )}
        </div>
        {wager ? (
          <>
            <div className="text-xs text-white/70">
              あと <span className="font-black text-amber-300 tabular-nums">{Math.ceil((wager.endsAt - now) / 1000)}秒</span> ・
              クリック <span className="font-black text-amber-300 tabular-nums">{wager.clicks}回</span>
              <span className="text-white/50">（15回で元金・30回で成功・60回で大成功）</span>
            </div>
            <div className="h-2 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-rose-400 to-amber-300"
                style={{ width: `${Math.min(100, (wager.clicks / WAGER_CLICKS_BIG) * 100)}%` }}
              />
            </div>
            <div className="text-[11px] text-white/50 leading-relaxed">
              コインをクリックしてゲージをためよう！大成功で賭け金×1.5＋60秒間 生産×1.5、成功で×1.2＋生産×1.2、15回で元金が戻るよ。
            </div>
          </>
        ) : (
          <>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs text-white/60">賭け金</span>
              {([0.01, 0.05, WAGER_MAX_RATE] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setWagerRate(r)}
                  className={`px-3 py-1 rounded-full text-xs font-bold ${wagerRate === r ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}
                >
                  {Math.round(r * 100)}%（{formatNumber(Math.floor(state.coins * r))}）
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={state.coins < 1000}
              onClick={startWager}
              className={`w-full rounded-2xl py-2 font-black text-sm ${
                state.coins >= 1000 ? "game-btn-primary press-scale active:scale-[0.99]" : "bg-white/10 text-white/40 cursor-not-allowed"
              }`}
            >
              {state.coins >= 1000 ? `🎲 勝負する（${formatNumber(Math.floor(state.coins * wagerRate))} コイン）` : "勝負するにはコインが1,000必要"}
            </button>
            <div className="text-[11px] text-white/50 leading-relaxed">
              60秒間クリックして結果を決めるよ。失敗しても賭け金だけの損失で、生産は止まらないから安心してね。
            </div>
          </>
        )}
      </div>

        </div>
        {/* 右カラム: ショップ */}
        <div className="space-y-3 min-w-0">
      {/* タブ */}
      <div className="flex gap-1.5 overflow-x-auto overscroll-x-contain pb-0.5">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-bold ${
              tab === t.id ? "bg-white text-slate-900" : "bg-white/10 text-white/80"
            }`}
          >
            {t.icon}
            {t.label}
            {t.id === "milestone" && <span className="tabular-nums opacity-70">{achievedCount}/{MILESTONES.length}</span>}
            {t.id === "challenge" && <span className="tabular-nums opacity-70">{challengeCount}/{CHALLENGES.length}</span>}
            {t.id === "prestige" && state.prestigePoints > 0 && <span className="tabular-nums opacity-70">{state.prestigePoints}pt</span>}
            {t.id === "research" && <span className="tabular-nums opacity-70">{researchCount}/{RESEARCH.length}</span>}
          </button>
        ))}
      </div>

      {tab === "play" && (
        <>
          <p className="text-xs text-white/60 leading-relaxed">
            施設を買うと、クリックしなくても毎秒コインが増えるよ。買える施設は明るく表示されるよ。
          </p>
          {deals.length > 0 && (
            <p className="text-xs text-amber-200/90 leading-relaxed">
              🛒 本日のセール：{deals.map((d) => GENERATORS.find((g) => g.id === d.genId)?.name).filter(Boolean).join("・")} が半額！
            </p>
          )}
          {/* 一括購入 */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-xs text-white/60">まとめて買う数</span>
            {([1, 10, 100] as const).map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => changeBuyAmount(n)}
                className={`px-3 py-1 rounded-full text-xs font-bold ${buyAmount === n ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}
              >
                {n === 100 ? "最大" : `×${n}`}
              </button>
            ))}
            <button
              type="button"
              onClick={buyAllAffordable}
              className="ml-auto px-3 py-1 rounded-full text-xs font-black bg-amber-400 text-amber-950"
            >
              🛒 買える施設を全部買う
            </button>
          </div>
          {/* 絞り込み・並び替え */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-xs text-white/60">表示</span>
            <button
              type="button"
              onClick={() => setGenFilter("all")}
              className={`px-3 py-1 rounded-full text-xs font-bold ${genFilter === "all" ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}
            >
              全部
            </button>
            <button
              type="button"
              onClick={() => setGenFilter("affordable")}
              className={`px-3 py-1 rounded-full text-xs font-bold ${genFilter === "affordable" ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}
            >
              買えるものだけ
            </button>
            <span className="text-xs text-white/60 ml-1">並び替え</span>
            {(
              [
                ["default", "おすすめ順"],
                ["efficiency", "効率順"],
                ["cheap", "安い順"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setGenSort(id)}
                className={`px-3 py-1 rounded-full text-xs font-bold ${genSort === id ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* クリック強化は「強化」タブへ移動（施設の邪魔にならないように） */}
          <button
            type="button"
            onClick={() => setTab("upgrade")}
            className="text-xs text-amber-200/90 underline underline-offset-2 text-left"
          >
            👆 クリック強化（今のクリック威力：{formatNumber(clickPower)} / 回）は「強化」タブへ
          </button>

          {/* 施設 (分類ごとに折りたたみ。持っている・解放済みの分類は開いたまま) */}
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
              <TrendingUp size={15} /> 施設（買うと毎秒自動で稼げる）
            </h3>
            {genGroups
              ? genGroups.map((cat) => {
                  const ownedCount = cat.gens.reduce((n, g) => n + (state.gens[g.id] ?? 0), 0);
                  const catRate = cat.gens.reduce((n, g) => n + (prodByGen.get(g.id) ?? 0), 0);
                  const hasActivity = cat.gens.some(
                    (g) => (state.gens[g.id] ?? 0) > 0 || shopSnap.totalEarned >= g.unlockAt,
                  );
                  const isOpen = openGenCats[cat.id] ?? hasActivity;
                  return (
                    <div key={cat.id} className="rounded-2xl bg-white/5 overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setOpenGenCats((prev) => ({ ...prev, [cat.id]: !isOpen }))}
                        className="w-full flex items-center gap-2 px-3 py-2 text-left text-xs font-bold text-white/90"
                      >
                        {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        <span>{cat.name}</span>
                        <span className="text-white/50 font-normal">{cat.desc}</span>
                        <span className="ml-auto text-white/70 tabular-nums whitespace-nowrap">
                          {ownedCount > 0 ? `${formatNumber(ownedCount)}個` : "未所持"}
                          {catRate > 0 ? `・${formatNumber(catRate)}/秒` : ""}
                        </span>
                      </button>
                      {isOpen && <div className="space-y-2 px-2 pb-2">{cat.gens.map((g) => renderGenRow(g))}</div>}
                    </div>
                  );
                })
              : visibleGens.map((g) => renderGenRow(g))}
            {visibleGens.length === 0 && (
              <div className="text-xs text-white/60">今買える施設はないよ。コインをクリックして貯めよう！</div>
            )}
          </div>
        </>
      )}

      {tab === "upgrade" && (
        <>
          {/* クリック強化（1回のクリックを強くする） */}
          <div className="space-y-2 rounded-2xl border-2 border-amber-300/70 bg-amber-400/10 p-3">
            <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
              <MousePointerClick size={15} /> クリック強化（1回のクリックを強くする）
            </h3>
            <p className="text-xs text-white/70">
              今のクリック威力：{formatNumber(clickPower)} / 回。クリックするたびにこの分だけコインが増えるよ。
            </p>
            {CLICK_UPGRADES.map((u) => (
              <ClickUpgradeRow key={u.id} u={u} owned={state.clickUps[u.id] ?? 0} shopCoins={shopSnap.coins} onBuy={buyClickUp} />
            ))}
          </div>

          {/* 施設専用強化 */}
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
              <Wrench size={15} /> 施設強化（その施設の生産量が 2 倍）
            </h3>
            <p className="text-xs text-white/70">持っている施設を2倍強くするよ。施設を10個・30個持つと買えるようになるよ。</p>
            {visibleGenUps.map((u) => (
              <GenUpRow
                key={u.id}
                u={u}
                owned={(state.genUps[u.id] ?? 0) > 0}
                genOwned={state.gens[u.genId] ?? 0}
                shopCoins={shopSnap.coins}
                onBuy={buyGenUp}
              />
            ))}
            {FACILITY_UPGRADES.length > visibleGenUps.length && (
              <button
                type="button"
                onClick={() => setShowAllGenUps((v) => !v)}
                className="w-full text-center text-xs text-white/60 underline py-1"
              >
                {showAllGenUps ? "関係ない強化を隠す" : `まだ持っていない施設の強化 ${FACILITY_UPGRADES.length - visibleGenUps.length}件を表示`}
              </button>
            )}
          </div>

          {/* 相乗強化 */}
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
              <Sparkles size={15} /> 相乗強化（ある施設の数が別の施設を強くする）
            </h3>
            <p className="text-xs text-white/70">ある施設の数が増えると、別の施設が強くなるよ。関係する施設を持っているときだけ表示されるよ。</p>
            {visibleSynergyUps.map((u) => (
              <SynergyUpRow
                key={u.id}
                u={u}
                owned={(state.synergyUps[u.id] ?? 0) > 0}
                sourceOwned={state.gens[u.sourceGenId] ?? 0}
                shopCoins={shopSnap.coins}
                onBuy={buySynergyUp}
              />
            ))}
            {SYNERGY_UPGRADES.length > visibleSynergyUps.length && (
              <button
                type="button"
                onClick={() => setShowAllSynergyUps((v) => !v)}
                className="w-full text-center text-xs text-white/60 underline py-1"
              >
                {showAllSynergyUps ? "関係ない強化を隠す" : `まだ持っていない施設の強化 ${SYNERGY_UPGRADES.length - visibleSynergyUps.length}件を表示`}
              </button>
            )}
          </div>

          {/* 全体強化 */}
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
              <Star size={15} /> 全体強化（永続・1 回買い切り）
            </h3>
            <p className="text-xs text-white/70">クリックや生産など、ゲーム全体をずっと強くするよ。1回買うとずっとのこるよ。</p>
            {GLOBAL_UPGRADES.map((u) => {
              const owned = (state.globalUps[u.id] ?? 0) > 0;
              const prereq = u.requires ? GLOBAL_UPGRADES.find((x) => x.id === u.requires) : undefined;
              const prereqOk = !prereq || (state.globalUps[prereq.id] ?? 0) > 0;
              return (
                <GlobalUpRow
                  key={u.id}
                  u={u}
                  owned={owned}
                  prereqOk={prereqOk}
                  prereqName={prereq?.name}
                  shopCoins={shopSnap.coins}
                  onBuy={buyGlobalUp}
                />
              );
            })}
          </div>
        </>
      )}

      {tab === "research" && (
        <>
          <p className="text-xs text-white/60 leading-relaxed">
            研究はコインで買う永続強化。転生・覚醒をしても消えないよ。系統ごとに前の研究が前提になるよ。
          </p>
          {RESEARCH_GROUPS.map((group) => (
            <div key={group.id} className="space-y-2">
              <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
                <FlaskConical size={15} /> {group.name}
              </h3>
              <p className="text-xs text-white/70">{group.desc}</p>
              {RESEARCH.filter((r) => r.group === group.id).map((item) => (
                <ResearchRow
                  key={item.id}
                  item={item}
                  owned={(state.research[item.id] ?? 0) > 0}
                  research={state.research}
                  shopCoins={shopSnap.coins}
                  totalEarned={shopSnap.totalEarned}
                  prestiges={state.prestiges}
                  ascensions={state.ascensions}
                  onBuy={buyResearch}
                />
              ))}
            </div>
          ))}
        </>
      )}

      {tab === "garden" && (
        <div className="space-y-2">
          <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
            <Sprout size={15} /> 庭園（種を植えて育てる）
          </h3>
          <p className="text-xs text-white/70">
            種を植えると時間で育つよ。収穫するとごほうびがもらえる。育っている作物は転生・覚醒でリセットされるけど、力の種の永続ボーナスは残るよ。
          </p>
          <p className="text-xs text-white/70">
            空きの区画：{state.gardenPlots.filter((p) => p === null).length} / {GARDEN_PLOTS}　・　力の種の永続ボーナス：+{Math.round(state.gardenProdBonus * 100)}%（最大 +50%）
          </p>
          {/* 区画 */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {state.gardenPlots.map((plot, i) => {
              const seed = plot ? GARDEN_SEEDS.find((x) => x.id === plot.seed) : null;
              const grown = plot && seed ? now - plot.plantedAt >= seed.growMs : false;
              const frac = plot && seed ? Math.min(1, (now - plot.plantedAt) / seed.growMs) : 0;
              return (
                <div key={i} className="rounded-2xl bg-white/5 border border-white/10 p-3 text-center">
                  {plot && seed ? (
                    <>
                      <span className="text-2xl leading-none" aria-hidden>
                        {seed.icon}
                      </span>
                      <span className="block text-xs font-black text-white mt-1">{seed.name}</span>
                      {grown ? (
                        <button
                          type="button"
                          onClick={() => harvestPlot(i)}
                          className="mt-2 w-full rounded-xl bg-amber-400/90 px-2 py-1.5 text-xs font-black text-amber-950 hover:bg-amber-300"
                        >
                          🌾 収穫する
                        </button>
                      ) : (
                        <>
                          <div className="mt-2 h-2 rounded-full bg-white/10 overflow-hidden">
                            <div className="h-full bg-emerald-400" style={{ width: `${Math.round(frac * 100)}%` }} />
                          </div>
                          <span className="block text-[11px] text-white/70 mt-1 tabular-nums">
                            あと {formatDuration(Math.max(0, (seed.growMs - (now - plot.plantedAt)) / 1000))}
                          </span>
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      <span className="text-2xl leading-none opacity-40" aria-hidden>
                        🟫
                      </span>
                      <span className="block text-xs font-bold text-white/50 mt-1">空きの区画</span>
                      <span className="block text-[11px] text-white/40">下の種から植えられるよ</span>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          {/* 種のショップ */}
          <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5 pt-1">
            <Gift size={15} /> 種を買って植える
          </h3>
          {GARDEN_SEEDS.map((seed) => {
            const locked = shopSnap.totalEarned < seed.unlockAt;
            const emptyPlots = state.gardenPlots.filter((p) => p === null).length;
            const disabled = locked || emptyPlots === 0 || shopSnap.coins < seed.cost;
            return (
              <div key={seed.id} className="flex items-center gap-2 rounded-2xl bg-white/5 border border-white/10 px-3 py-2">
                <span className="text-2xl leading-none" aria-hidden>
                  {seed.icon}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-black text-white">{seed.name}</div>
                  <div className="text-[11px] text-white/70">
                    {seed.desc}（育つまで {formatDuration(seed.growMs / 1000)}）
                  </div>
                </div>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => plantSeed(seed)}
                  className="shrink-0 rounded-xl bg-emerald-400/90 px-3 py-1.5 text-xs font-black text-emerald-950 disabled:opacity-40 hover:bg-emerald-300"
                >
                  {locked ? `累計 ${formatNumber(seed.unlockAt)} で解放` : `植える ${formatNumber(seed.cost)}`}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {tab === "prestige" && (
        <>
          <p className="text-xs text-white/60 leading-relaxed">
            転生は、稼ぎが遅くなってきたときにやる「やり直し」。コインや施設はリセットされるけど、ずっと残るボーナスがもらえて、次はもっと速く稼げるようになるよ。
          </p>
          <div className="game-chip rounded-3xl p-4 space-y-2 text-center">
            <div className="text-[11px] uppercase tracking-widest text-white/70">転生</div>
            <div className="text-2xl font-black text-violet-300 flex items-center justify-center gap-2">
              <Crown size={22} /> {state.prestiges} 回転生済み
            </div>
            <div className="text-xs text-white/70">
              転生ポイント <span className="font-black text-amber-300 tabular-nums">{formatNumber(state.prestigePoints)} pt</span>
              {state.prestiges > 0 && <span> ・ 永続ボーナス 生産・クリック +{prestigeBonusPercent(state.prestiges)}%</span>}
            </div>
            <div className="text-xs text-white/60">
              今回の転生での累計獲得 {formatNumber(state.totalEarnedRun)} / {formatNumber(prestigeMinTotalForCount(state.prestiges))} コイン
            </div>
            <div className="h-2 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-violet-400 to-fuchsia-400"
                style={{ width: `${Math.min(100, (state.totalEarnedRun / prestigeMinTotalForCount(state.prestiges)) * 100)}%` }}
              />
            </div>
            <button
              type="button"
              disabled={gain <= 0}
              onClick={doPrestige}
              className={`w-full rounded-2xl py-3 font-black text-sm ${
                gain > 0 ? "game-btn-primary press-scale active:scale-[0.99]" : "bg-white/10 text-white/40 cursor-not-allowed"
              }`}
            >
              {gain > 0 ? `🔄 転生する（+${gain} pt）` : `転生するにはあと ${formatNumber(prestigeMinTotalForCount(state.prestiges) - state.totalEarnedRun)} コイン`}
            </button>
            <p className="text-[11px] text-white/45 leading-relaxed">
              転生するとコイン・施設・強化・庭園の作物がリセットされます。代わりに転生ポイントを獲得し、転生するたびに生産とクリックに永続ボーナスがつきます（1〜5回目は +20%/回、6〜15回目は +10%/回、16回目以降は +5%/回）。転生に必要なコインも回数を重ねるほど増えます。全体強化・研究・総クリック・累計獲得・目標・挑戦・ショップ・クエスト・庭園の永続ボーナスは引き継がれます。転生直後は3分間 生産×2 の「再出発ブースト」がつくよ。
            </p>
          </div>

          {/* プレイスタイル (型) — 転生時にのみ切り替え可 */}
          <div className="game-chip rounded-3xl p-4 space-y-2">
            <div className="text-[11px] uppercase tracking-widest text-white/70">型（プレイスタイル）</div>
            <div className="text-xs text-white/70">
              今の型：<span className="font-black text-amber-300">{CLICKER_STYLES[state.style].name}</span>
              {pendingStyle && pendingStyle !== state.style && (
                <span> → 次の転生から「{CLICKER_STYLES[pendingStyle].name}」に切り替わる</span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(Object.keys(CLICKER_STYLES) as ClickerStyle[]).map((key) => {
                const st = CLICKER_STYLES[key];
                const selected = (pendingStyle ?? state.style) === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPendingStyle(key)}
                    className={`rounded-2xl border px-2 py-2 text-left ${
                      selected ? "border-amber-300 bg-amber-400/15 ring-1 ring-amber-300" : "border-white/15 bg-white/5"
                    }`}
                  >
                    <div className="text-xs font-black text-white">{st.name}</div>
                    <div className="text-[11px] text-white/60 leading-snug">{st.desc}</div>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-white/45 leading-relaxed">
              型は転生するときだけ変えられるよ。得意な稼ぎ方を伸ばす代わりに、苦手な稼ぎ方は少し弱くなるよ。
            </p>
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
              <Gift size={15} /> 転生ショップ（永続ボーナス）
            </h3>
            {PRESTIGE_SHOP.map((item) => {
              const lv = state.prestigeShop[item.id] ?? 0;
              const maxed = lv >= item.maxLevel;
              const c = prestigeShopCost(item, lv);
              return (
                <ShopItemRow
                  key={item.id}
                  item={item}
                  lv={lv}
                  cost={c}
                  maxed={maxed}
                  canBuy={!maxed && state.prestigePoints >= c}
                  accent="violet"
                  onBuy={buyShop}
                />
              );
            })}
          </div>

          {/* 覚醒 */}
          <p className="text-xs text-white/60 leading-relaxed">
            覚醒は転生のさらに上。転生を5回して、今回の転生でたくさん稼いだらできるよ。
          </p>
          <div className="game-chip rounded-3xl p-4 space-y-2 text-center border-amber-400/30">
            <div className="text-[11px] uppercase tracking-widest text-white/70">覚醒（転生のさらに上）</div>
            <div className="text-2xl font-black text-amber-300 flex items-center justify-center gap-2">
              <Sparkles size={22} /> {state.ascensions} 回覚醒済み
            </div>
            <div className="text-xs text-white/70">
              覚醒ポイント <span className="font-black text-amber-300 tabular-nums">{formatNumber(state.ascensionPoints)} pt</span>
              {state.ascensions > 0 && <span> ・ 永続ボーナス 生産・クリック +{state.ascensions * 100}%</span>}
            </div>
            <div className="text-xs text-white/60 space-y-0.5">
              <div>
                転生回数 {state.prestiges} / {ASCENSION_MIN_PRESTIGES} 回
                {state.prestiges < ASCENSION_MIN_PRESTIGES && <span>（あと {ASCENSION_MIN_PRESTIGES - state.prestiges} 回）</span>}
              </div>
              <div>
                今回の転生での累計獲得 {formatNumber(state.totalEarnedRun)} / {formatNumber(ASCENSION_MIN_TOTAL)} コイン
              </div>
            </div>
            <div className="h-2 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-amber-300 to-yellow-500"
                style={{ width: `${Math.min(100, (state.totalEarnedRun / ASCENSION_MIN_TOTAL) * 100)}%` }}
              />
            </div>
            <button
              type="button"
              disabled={!canAscend}
              onClick={doAscension}
              className={`w-full rounded-2xl py-3 font-black text-sm ${
                canAscend ? "game-btn-primary press-scale active:scale-[0.99]" : "bg-white/10 text-white/40 cursor-not-allowed"
              }`}
            >
              {canAscend
                ? `✨ 覚醒する（+${aGain} pt）`
                : state.prestiges < ASCENSION_MIN_PRESTIGES
                  ? `覚醒するには転生をあと ${ASCENSION_MIN_PRESTIGES - state.prestiges} 回`
                  : `覚醒するにはあと ${formatNumber(ASCENSION_MIN_TOTAL - state.totalEarnedRun)} コイン`}
            </button>
            <p className="text-[11px] text-white/45 leading-relaxed">
              覚醒するとコイン・施設・強化・転生回数・転生ポイント・庭園の作物がリセットされます。代わりに覚醒ポイントを獲得し、覚醒するたびに生産とクリックが永続で +100% されます。全体強化・研究・総クリック・累計獲得・目標・挑戦・転生ショップ・覚醒ショップ・クエスト・庭園の永続ボーナスは引き継がれます。覚醒直後は5分間 生産×2 の「再出発ブースト」がつくよ。
            </p>
          </div>

          <div className="space-y-2">
            <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
              <Sparkles size={15} /> 覚醒ショップ（永続ボーナス）
            </h3>
            {ASCENSION_SHOP.map((item) => {
              const lv = state.ascensionShop[item.id] ?? 0;
              const maxed = lv >= item.maxLevel;
              const c = ascensionShopCost(item, lv);
              return (
                <ShopItemRow
                  key={item.id}
                  item={item}
                  lv={lv}
                  cost={c}
                  maxed={maxed}
                  canBuy={!maxed && state.ascensionPoints >= c}
                  accent="amber"
                  onBuy={buyAscensionShop}
                />
              );
            })}
          </div>

          {/* 次のレベル (超越) — 全コンプリートの先にあるゴール */}
          <p className="text-xs text-white/60 leading-relaxed">
            すべてを進めきったら、ここがゴール。次のレベル（新しい世界）へ進めるよ。
          </p>
          <div className="game-chip rounded-3xl p-4 space-y-2 text-center border-cyan-400/30">
            <div className="text-[11px] uppercase tracking-widest text-white/70">次のレベル（超越）</div>
            <div className="text-2xl font-black text-cyan-300 flex items-center justify-center gap-2">
              <span aria-hidden>🌌</span> {tierName(state.tier)}
            </div>
            <div className="text-xs text-white/70">
              今のティアボーナス：クリック・全生産 ×{tierMult(state.tier)}
              {state.tier < TRANSCEND_MAX_TIER && <span>（次は ×{tierMult(state.tier + 1)}）</span>}
            </div>
            <div className="text-left space-y-1.5 pt-1">
              {completion.categories.map((c) => (
                <div key={c.id} className="flex items-center gap-2 text-xs">
                  <span className="w-5 text-center shrink-0" aria-hidden>
                    {c.done ? "✅" : "⬜"}
                  </span>
                  <span className="flex-1 text-white/85">{c.label}</span>
                  <span className="tabular-nums text-white/60 shrink-0">{c.detail}</span>
                  <span className="w-14 h-1.5 rounded-full bg-white/10 overflow-hidden shrink-0">
                    <span className="block h-full bg-cyan-400" style={{ width: `${Math.round(c.progress * 100)}%` }} />
                  </span>
                </div>
              ))}
            </div>
            <button
              type="button"
              disabled={!canTranscendNow}
              onClick={doTranscend}
              className={`w-full rounded-2xl py-3 font-black text-sm ${
                canTranscendNow ? "game-btn-primary press-scale active:scale-[0.99]" : "bg-white/10 text-white/40 cursor-not-allowed"
              }`}
            >
              {canTranscendNow
                ? `🌌 ${tierName(state.tier + 1)}へ進む`
                : state.tier >= TRANSCEND_MAX_TIER
                  ? "これ以上先のレベルはないよ"
                  : `全コンプリートであと ${completion.categories.filter((c) => !c.done).length} 分野`}
            </button>
            <p className="text-[11px] text-white/45 leading-relaxed">
              超越するとコイン・施設・強化・研究・ショップ・クエスト・庭園・転生/覚醒がリセットされます。累計獲得・目標・挑戦・コインスキン・型・デイリー連続は引き継がれます。新しい世界ではクリックと全生産が永続で 2 倍になります。
            </p>
          </div>
        </>
      )}

      {tab === "milestone" && (
        <div className="space-y-2">
          {/* クエスト (v6・順番に1つずつ進む。報酬はボタンで受け取る。転生・覚醒でも引き継がれる) */}
          <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
            <Target size={15} /> クエスト（{state.quests.length} / {QUESTS.length} 達成）
          </h3>
          <p className="text-xs text-white/70">順番に1つずつ進むよ。条件を満たしたら「受け取る」を押してね。報酬のコイン・転生ポイントはすぐもらえるよ。</p>
          {currentQuest ? (
            <div className="rounded-2xl bg-white/5 border border-amber-300/30 px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="text-2xl leading-none" aria-hidden>
                  {currentQuest.icon}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-black text-white">{currentQuest.title}</div>
                  <div className="text-[11px] text-white/70">{currentQuest.desc}</div>
                </div>
                <button
                  type="button"
                  disabled={currentQuestProgress < currentQuest.target}
                  onClick={() => claimQuest(currentQuest)}
                  className="shrink-0 rounded-xl bg-amber-400/90 px-3 py-1.5 text-xs font-black text-amber-950 disabled:opacity-40 hover:bg-amber-300"
                >
                  {currentQuest.reward.kind === "coins"
                    ? `受け取る +${formatNumber(currentQuest.reward.value)}`
                    : `受け取る 転生 +${currentQuest.reward.value}`}
                </button>
              </div>
              <div className="mt-2 h-2 rounded-full bg-white/10 overflow-hidden">
                <div className="h-full bg-amber-400" style={{ width: `${Math.min(100, (currentQuestProgress / currentQuest.target) * 100)}%` }} />
              </div>
              <div className="mt-1 text-[11px] text-white/70 tabular-nums">
                {formatNumber(Math.min(currentQuestProgress, currentQuest.target))} / {formatNumber(currentQuest.target)}
              </div>
            </div>
          ) : (
            <p className="text-xs font-bold text-amber-300">🎉 クエスト全達成！ おつかれさま！</p>
          )}
          {state.quests.length > 0 && (
            <p className="text-[11px] text-white/50">
              達成済み：{QUESTS.filter((q) => state.quests.includes(q.id)).map((q) => q.title).join("・")}
            </p>
          )}
          <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
            <Trophy size={15} /> 目標（累計獲得で自動達成・永続ボーナス）
          </h3>
          <p className="text-xs text-white/70">コインを貯めると自動でもらえるごほうび。達成するとずっと残るボーナスがつくよ。</p>
          <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5 pt-1">
            <Sparkles size={15} /> コレクション（施設図鑑）
          </h3>
          <p className="text-xs text-white/70">施設を指定数そろえると自動で永続ボーナスがつくよ。弱い施設も終盤で買う意味があるよ。</p>
          {COLLECTION_SETS.map((set) => (
            <CollectionSetRow key={set.id} set={set} gens={state.gens} />
          ))}
          {MILESTONES.map((m) => (
            <MilestoneRow key={m.id} m={m} achieved={state.milestones.includes(m.id)} totalEarned={shopSnap.totalEarned} />
          ))}
        </div>
      )}

      {tab === "challenge" && (
        <div className="space-y-2">
          <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
            <Target size={15} /> 挑戦（条件達成で永続ボーナス）
          </h3>
          <p className="text-xs text-white/70">条件をクリアするとずっと残るボーナスがもらえるよ。進み具合はここで見られるよ。</p>
          {CHALLENGES.map((c) => {
            const achieved = state.challenges.includes(c.id);
            const current =
              c.kind === "clicksInMinute"
                ? clicksPerMinute
                : c.kind === "totalClicks"
                  ? state.totalClicks
                  : c.kind === "gens"
                    ? ownedTotal
                    : c.kind === "golden"
                      ? state.goldenClicked
                      : c.kind === "combo"
                        ? state.bestCombo
                        : c.kind === "prestiges"
                          ? state.prestiges
                          : c.kind === "perSecond"
                            ? state.bestPerSecond
                            : c.kind === "clickPower"
                              ? state.bestClickPower
                              : c.kind === "maxGenLevel"
                                ? maxGenLevel
                                : c.kind === "allGenLevel"
                                  ? allGenLevel
                                  : c.kind === "allGenLevelEarly"
                                    ? allEarlyGenLevel
                                    : state.totalEarned;
            return <ChallengeRow key={c.id} c={c} achieved={achieved} current={current} />;
          })}
        </div>
      )}

      {tab === "stats" && (
        <div className="space-y-2">
          <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
            <BarChart3 size={15} /> 記録（これまでの成績）
          </h3>

          {/* コインスキン (見た目だけの着せ替え・稼いだ累計で解放) */}
          <div className="rounded-2xl bg-white/5 border border-white/10 p-3">
            <p className="text-sm font-black text-white inline-flex items-center gap-1.5">
              <Sparkles size={15} /> コインスキン
            </p>
            <p className="text-xs text-white/70 mt-0.5">コインの見た目だけが変わります。生産量には影響しません。</p>
            <div className="grid grid-cols-3 gap-2 mt-2">
              {COIN_SKINS.map((s) => {
                // 今使っているスキンは、解放条件を満たしていなくても選んだまま使える
                const unlocked =
                  (s.unlockAt != null && state.totalEarned >= s.unlockAt) ||
                  (s.unlockLevel != null && maxGenLevel >= s.unlockLevel) ||
                  state.coinSkin === s.id;
                const selected = state.coinSkin === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    disabled={!unlocked}
                    onClick={() => setState((prev) => ({ ...prev, coinSkin: s.id }))}
                    className={`rounded-xl border p-2 text-center transition-colors ${
                      selected
                        ? "border-amber-300 bg-amber-400/20"
                        : unlocked
                          ? "border-white/15 bg-white/5 hover:border-white/40"
                          : "border-white/10 bg-white/5 opacity-60"
                    }`}
                  >
                    <span className="text-2xl leading-none" aria-hidden>
                      {s.emoji}
                    </span>
                    <span className="block text-xs font-black text-white mt-1">{s.name}</span>
                    <span className="block text-[11px] text-white/70 tabular-nums">
                      {unlocked
                        ? selected
                          ? "使用中"
                          : "使える"
                        : s.unlockLevel != null
                          ? `施設Lv.${s.unlockLevel}で解放`
                          : `累計 ${formatNumber(s.unlockAt ?? 0)} で解放`}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 称号 (実績から自動で決まる・一覧) */}
          <div className="rounded-2xl bg-white/5 border border-white/10 p-3">
            <p className="text-sm font-black text-white inline-flex items-center gap-1.5">
              <Trophy size={15} /> 称号
            </p>
            <p className="text-xs text-white/70 mt-0.5">稼いだコインや転生・覚醒の回数で決まります。今の称号：{title.name}</p>
            <div className="mt-2 space-y-1">
              {TITLES.map((t) => {
                const got = titleUnlocked(t, state.totalEarned, state.prestiges, state.ascensions, maxGenLevel);
                const current = title.id === t.id;
                return (
                  <div
                    key={t.id}
                    className={`flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-xs ${
                      current ? "bg-amber-400/20 border border-amber-300/50" : got ? "bg-white/5" : "opacity-60"
                    }`}
                  >
                    <span className={`font-black ${got ? "text-white" : "text-white/70"}`}>
                      {got ? "🏅" : "🔒"} {t.name}
                      {current && <span className="ml-1 text-amber-300">（今の称号）</span>}
                    </span>
                    <span className="text-white/70 text-right">{t.desc}</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 生産の内訳 (v6・どの施設がどれだけ稼いでいるか) */}
          {productionBreakdown.length > 0 && (
            <div className="rounded-2xl bg-white/5 border border-white/10 p-3">
              <p className="text-sm font-black text-white inline-flex items-center gap-1.5">
                <TrendingUp size={15} /> 生産の内訳（毎秒）
              </p>
              <p className="text-xs text-white/70 mt-0.5">合計 {formatNumber(perSecond)} / 秒のうち、どの施設がどれだけ稼いでいるか。</p>
              <div className="mt-2 space-y-1.5">
                {productionBreakdown.slice(0, 8).map((row) => {
                  const share = perSecond > 0 ? (row.rate / perSecond) * 100 : 0;
                  return (
                    <div key={row.gen.id} className="flex items-center gap-2 text-xs">
                      <span className="w-6 text-center" aria-hidden>
                        {row.gen.icon}
                      </span>
                      <span className="w-28 truncate font-bold text-white">{row.gen.name}</span>
                      <span className="text-white/60 tabular-nums">x{row.owned}</span>
                      <div className="flex-1 h-2 rounded-full bg-white/10 overflow-hidden">
                        <div className="h-full bg-amber-400" style={{ width: `${Math.min(100, share)}%` }} />
                      </div>
                      <span className="w-20 text-right tabular-nums text-white">{formatNumber(row.rate)}/秒</span>
                      <span className="w-12 text-right tabular-nums text-white/60">{share.toFixed(1)}%</span>
                    </div>
                  );
                })}
                {productionBreakdown.length > 8 && (
                  <div className="flex items-center gap-2 text-xs text-white/60">
                    <span className="w-6 text-center" aria-hidden>
                      …
                    </span>
                    <span className="flex-1">その他 {productionBreakdown.length - 8} 施設で {formatNumber(productionBreakdown.slice(8).reduce((a, r) => a + r.rate, 0))}/秒</span>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 xl:grid-cols-3 gap-2">
            {[
              { label: "総クリック数", value: formatNumber(state.totalClicks) },
              { label: "累計獲得", value: `${formatNumber(state.totalEarned)} コイン` },
              { label: "今回の転生での獲得", value: `${formatNumber(state.totalEarnedRun)} コイン` },
              { label: "プレイ時間", value: formatDuration(state.playSeconds) },
              { label: "最高毎秒生産", value: `${formatNumber(state.bestPerSecond)} / 秒` },
              { label: "最高クリック威力", value: `+${formatNumber(state.bestClickPower)}` },
              { label: "最高コンボ", value: `x${state.bestCombo}` },
              { label: "今の毎秒生産", value: `${formatNumber(effPerSecond)} / 秒` },
              { label: "今のクリック威力", value: `+${formatNumber(clickPower)}` },
              { label: "クリティカル率", value: `${Math.round(mults.critChance * 100)}%（${mults.critMult}倍）` },
              { label: "研究", value: `${researchCount} / ${RESEARCH.length}` },
              { label: "オフライン収入上限", value: `${mults.offlineCapHours} 時間` },
              { label: "転生回数", value: `${state.prestiges} 回` },
              { label: "転生ポイント", value: `${formatNumber(state.prestigePoints)} pt` },
              { label: "覚醒回数", value: `${state.ascensions} 回` },
              { label: "覚醒ポイント", value: `${formatNumber(state.ascensionPoints)} pt` },
              { label: "デイリー連続", value: `${state.dailyStreak} 日` },
              { label: "クリティカル回数", value: `${state.crits} 回` },
              { label: "金のボーナス獲得", value: `${state.goldenClicked} 回` },
              { label: "フィーバー回数", value: `${state.frenzies} 回` },
              { label: "ジャックポット回数", value: `${state.jackpots} 回` },
              { label: "ゴールドラッシュ回数", value: `${state.goldRushes} 回` },
              { label: "ラッキーコイン回数", value: `${state.luckyCoins} 回` },
              { label: "庭園の永続ボーナス", value: `+${Math.round(state.gardenProdBonus * 100)}%` },
              { label: "クエスト達成", value: `${state.quests.length} / ${QUESTS.length}` },
              { label: "クリックスストーム回数", value: `${state.clickStorms} 回` },
              { label: "施設フィーバー回数", value: `${state.buildingFrenzies} 回` },
              { label: "施設総数", value: `${formatNumber(ownedTotal)} 個` },
              { label: "目標達成", value: `${achievedCount} / ${MILESTONES.length}` },
              { label: "挑戦達成", value: `${challengeCount} / ${CHALLENGES.length}` },
              { label: "クリックの倍率", value: `x${mults.clickMult.toFixed(2)}` },
              { label: "生産の倍率", value: `x${mults.prodMult.toFixed(2)}` },
              { label: "金のボーナスの出やすさ", value: `x${mults.goldenRate.toFixed(2)}` },
              { label: "コンボの上限", value: `x${mults.comboCap}` },
            ].map((s) => (
              <div key={s.label} className="game-chip rounded-xl p-3">
                <div className="text-[10px] text-white/70">{s.label}</div>
                <div className="text-sm font-bold tabular-nums text-white mt-0.5">{s.value}</div>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-white/40 pt-1">
            <Timer size={12} />
            <span>オフライン収入は最大 {mults.offlineCapHours} 時間ぶんまで貯まります（強化・転生・覚醒・目標で上限アップ）</span>
          </div>
        </div>
      )}

        </div>
      </div>

      <div className="flex items-center justify-between text-[11px] text-white/40 pt-1">
        <span className="inline-flex items-center gap-1">
          <Lock size={11} />
          セーブはこの端末のブラウザに保存されます（v{SAVE_VERSION}）
        </span>
        <button type="button" onClick={reset} className="underline hover:text-red-300">
          リセット
        </button>
      </div>

      {/* 達成・転生時の紙吹雪 */}
      {confetti.length > 0 && (
        <div className="pointer-events-none fixed inset-0 z-[60] overflow-hidden" aria-hidden>
          {confetti.map((c) => (
            <span
              key={c.id}
              className="absolute block rounded-[2px]"
              style={{ left: `${c.left}%`, top: -16, width: c.size, height: c.size * 0.6, backgroundColor: c.color, animation: `confettiFall ${c.dur}s ${c.delay}s linear forwards` }}
            />
          ))}
        </div>
      )}

      {/* 転生・覚醒の演出オーバーレイ */}
      {celebrate && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center pointer-events-none">
          <div
            className={`text-5xl font-black ${celebrate.kind === "prestige" ? "text-violet-300" : "text-amber-300"}`}
            style={{ animation: "celebratePop 1.5s ease-out forwards", textShadow: "0 0 30px rgba(255,255,255,0.5)" }}
          >
            {celebrate.text}
          </div>
          <div className="mt-2 text-lg font-bold text-white" style={{ animation: "celebratePop 1.5s ease-out forwards" }}>
            {celebrate.sub}
          </div>
        </div>
      )}
    </div>
  );
}
