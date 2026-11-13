"use client";
// クリッカーゲーム (作り込み版 v2)。
// - 手動クリック / 施設による自動生産 (アイドル収入)
// - コンボ (連打で威力アップ) / 金のボーナス (ランダム出現・フィーバー x7)
// - 転生 (プレステージ): 進行をリセットして転生ポイント + 永続ボーナスを獲得
// - 転生ショップ / 施設専用強化 / 全体強化 / マイルストーン / 統計
// - コストの指数的スケーリング・一括購入 (×1 / ×10 / 最大)
// - 実時間ベースのオフライン収入 (タブを閉じていた時間ぶんを上限つきで回収)
// - バージョン付きセーブ (v2) + 破損データからの安全な復元 (v1 からの移行あり)
// サーバー通信は一切なし。localStorage のみ。
// 累計獲得は gameStats の updateScoreRecord("clicker:total") にも同期し、
// 既存の実績「小金持ち」「成金」を解除できるようにしている。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { updateScoreRecord } from "@/lib/gameStats";
import {
  CLICK_UPGRADES,
  FACILITY_UPGRADES,
  GENERATORS,
  GLOBAL_UPGRADES,
  MILESTONES,
  PRESTIGE_MIN_TOTAL,
  PRESTIGE_SHOP,
  prestigeGain,
  prestigeShopCost,
  type Generator,
  type GlobalUpgrade,
  type PrestigeShopItem,
} from "@/lib/clickerContent";
import { BarChart3, Coins, Crown, Flame, Gift, Lock, RotateCcw, Sparkles, Star, Timer, TrendingUp, Trophy, Wrench, Zap } from "lucide-react";

const SAVE_KEY = "xcord.clicker.save";
const SAVE_VERSION = 2;
const TICK_MS = 100;
/** コンボが続く猶予 (この間隔以内にクリックするとコンボ継続) */
const COMBO_WINDOW_MS = 1500;
/** コンボ 1 あたりの威力加算 */
const COMBO_PER_CLICK = 0.02;
/** コンボ上限の初期値 */
const COMBO_BASE_CAP = 100;
/** 転生 1 回あたりの永続ボーナス */
const PRESTIGE_BONUS_PER_COUNT = 0.25;
/** オフライン収入の上限の初期値 (時間) */
const OFFLINE_BASE_HOURS = 8;
/** 金のボーナスの表示時間 */
const GOLDEN_VISIBLE_MS = 13_000;
/** フィーバーの持続時間 (秒) と生産倍率 */
const FRENZY_SECONDS = 30;
const FRENZY_MULT = 7;

type Save = {
  v: number;
  coins: number;
  totalClicks: number;
  /** 累計獲得 (転生しても残る) */
  totalEarned: number;
  /** 今回の転生での累計獲得 (転生ポイント計算用・転生でリセット) */
  totalEarnedRun: number;
  gens: Record<string, number>;
  clickUps: Record<string, number>;
  /** 施設専用強化 (0/1) */
  genUps: Record<string, number>;
  /** 全体強化 (0/1) */
  globalUps: Record<string, number>;
  /** 転生ショップのレベル */
  prestigeShop: Record<string, number>;
  /** 達成済みマイルストーン id */
  milestones: string[];
  prestiges: number;
  prestigePoints: number;
  goldenClicked: number;
  frenzies: number;
  bestCombo: number;
  bestPerSecond: number;
  bestClickPower: number;
  playSeconds: number;
  lastSeen: number;
};

function emptySave(): Save {
  return {
    v: SAVE_VERSION,
    coins: 0,
    totalClicks: 0,
    totalEarned: 0,
    totalEarnedRun: 0,
    gens: {},
    clickUps: {},
    genUps: {},
    globalUps: {},
    prestigeShop: {},
    milestones: [],
    prestiges: 0,
    prestigePoints: 0,
    goldenClicked: 0,
    frenzies: 0,
    bestCombo: 0,
    bestPerSecond: 0,
    bestClickPower: 0,
    playSeconds: 0,
    lastSeen: Date.now(),
  };
}

function num(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback;
}

/** 破損・改ざんされたセーブでも落ちないよう 1 項目ずつ検証して復元する。 */
function load(): Save {
  const base = emptySave();
  if (typeof window === "undefined") return base;
  try {
    const raw = window.localStorage.getItem(SAVE_KEY);
    if (!raw) return base;
    const p = JSON.parse(raw) as Partial<Save>;
    if (!p || typeof p !== "object") return base;
    base.coins = Math.min(num(p.coins), 1e15);
    base.totalClicks = Math.floor(num(p.totalClicks));
    base.totalEarned = num(p.totalEarned);
    // v1 セーブには無い項目: 今までの累計獲得をそのまま引き継ぎ、
    // 長く遊んでいた人でもすぐ転生できるようにする。
    base.totalEarnedRun = num(p.totalEarnedRun, base.totalEarned);
    base.prestiges = Math.floor(num(p.prestiges));
    base.prestigePoints = Math.floor(num(p.prestigePoints));
    base.goldenClicked = Math.floor(num(p.goldenClicked));
    base.frenzies = Math.floor(num(p.frenzies));
    base.bestCombo = Math.floor(num(p.bestCombo));
    base.bestPerSecond = num(p.bestPerSecond);
    base.bestClickPower = num(p.bestClickPower);
    base.playSeconds = Math.min(num(p.playSeconds), 1e9);
    base.lastSeen = num(p.lastSeen, Date.now());
    if (p.gens && typeof p.gens === "object") {
      for (const g of GENERATORS) {
        const n = (p.gens as Record<string, unknown>)[g.id];
        if (typeof n === "number" && Number.isFinite(n) && n > 0) base.gens[g.id] = Math.min(1_000_000, Math.floor(n));
      }
    }
    if (p.clickUps && typeof p.clickUps === "object") {
      for (const u of CLICK_UPGRADES) {
        const n = (p.clickUps as Record<string, unknown>)[u.id];
        if (typeof n === "number" && Number.isFinite(n) && n > 0) base.clickUps[u.id] = Math.min(1_000, Math.floor(n));
      }
    }
    if (p.genUps && typeof p.genUps === "object") {
      for (const u of FACILITY_UPGRADES) {
        if ((p.genUps as Record<string, unknown>)[u.id] === 1) base.genUps[u.id] = 1;
      }
    }
    if (p.globalUps && typeof p.globalUps === "object") {
      for (const u of GLOBAL_UPGRADES) {
        if ((p.globalUps as Record<string, unknown>)[u.id] === 1) base.globalUps[u.id] = 1;
      }
    }
    if (p.prestigeShop && typeof p.prestigeShop === "object") {
      for (const item of PRESTIGE_SHOP) {
        const n = (p.prestigeShop as Record<string, unknown>)[item.id];
        if (typeof n === "number" && Number.isFinite(n) && n > 0) {
          base.prestigeShop[item.id] = Math.min(item.maxLevel, Math.floor(n));
        }
      }
    }
    if (Array.isArray(p.milestones)) {
      const valid = new Set(MILESTONES.map((m) => m.id));
      base.milestones = p.milestones.filter((id): id is string => typeof id === "string" && valid.has(id));
    }
    return base;
  } catch {
    return base;
  }
}

function save(s: Save) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SAVE_KEY, JSON.stringify({ ...s, v: SAVE_VERSION, lastSeen: Date.now() }));
  } catch {
    /* 保存できなくても遊べる */
  }
}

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
  if (n < 1000) return n < 10 ? n.toFixed(n % 1 === 0 ? 0 : 1) : Math.floor(n).toString();
  const units = ["", "K", "M", "B", "T", "Qa", "Qi"];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i += 1;
  }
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

type Mults = {
  clickMult: number;
  prodMult: number;
  goldenRate: number;
  comboCap: number;
  offlineCapHours: number;
};

/** 転生・マイルストーン・ショップ・全体強化から倍率をまとめて計算する。 */
function computeMults(s: Pick<Save, "prestiges" | "milestones" | "prestigeShop" | "globalUps">): Mults {
  let mClick = 1;
  let mProd = 1;
  let mGolden = 1;
  let mCombo = 1;
  let mOffline = 0;
  for (const id of s.milestones) {
    const m = MILESTONES.find((x) => x.id === id);
    if (!m) continue;
    if (m.reward.kind === "click") mClick *= m.reward.value;
    else if (m.reward.kind === "prod") mProd *= m.reward.value;
    else if (m.reward.kind === "golden") mGolden *= m.reward.value;
    else if (m.reward.kind === "combo") mCombo *= m.reward.value;
    else if (m.reward.kind === "offline") mOffline += m.reward.value;
  }
  const shop = (id: string) => s.prestigeShop[id] ?? 0;
  const prestigeMult = 1 + s.prestiges * PRESTIGE_BONUS_PER_COUNT;
  const clickMult =
    prestigeMult *
    mClick *
    (1 + (PRESTIGE_SHOP.find((x) => x.id === "p_click")?.valuePerLevel ?? 0.5) * shop("p_click")) *
    (s.globalUps["g_click2"] ? 2 : 1) *
    (s.globalUps["g_click5"] ? 5 : 1);
  const prodMult =
    prestigeMult *
    mProd *
    (1 + (PRESTIGE_SHOP.find((x) => x.id === "p_prod")?.valuePerLevel ?? 0.5) * shop("p_prod")) *
    (s.globalUps["g_prod2"] ? 2 : 1) *
    (s.globalUps["g_prod2b"] ? 2 : 1);
  const goldenRate =
    mGolden *
    (1 + (PRESTIGE_SHOP.find((x) => x.id === "p_golden")?.valuePerLevel ?? 0.25) * shop("p_golden")) *
    (s.globalUps["g_luck"] ? 2 : 1);
  const comboCap =
    Math.floor(COMBO_BASE_CAP * mCombo * (1 + (PRESTIGE_SHOP.find((x) => x.id === "p_combo")?.valuePerLevel ?? 0.5) * shop("p_combo"))) +
    (s.globalUps["g_combo"] ? 100 : 0);
  const offlineCapHours =
    OFFLINE_BASE_HOURS +
    mOffline +
    (PRESTIGE_SHOP.find((x) => x.id === "p_offline")?.valuePerLevel ?? 4) * shop("p_offline") +
    (s.globalUps["g_off12"] ? 4 : 0) +
    (s.globalUps["g_off24"] ? 4 : 0);
  return { clickMult, prodMult, goldenRate, comboCap, offlineCapHours };
}

function genMult(genId: string, genUps: Record<string, number>): number {
  let m = 1;
  for (const u of FACILITY_UPGRADES) {
    if (u.genId === genId && (genUps[u.id] ?? 0) > 0) m *= u.mult;
  }
  return m;
}

type Tab = "play" | "upgrade" | "prestige" | "milestone" | "stats";

const TABS: { id: Tab; label: string; icon: React.ReactNode }[] = [
  { id: "play", label: "施設", icon: <TrendingUp size={13} /> },
  { id: "upgrade", label: "強化", icon: <Wrench size={13} /> },
  { id: "prestige", label: "転生", icon: <RotateCcw size={13} /> },
  { id: "milestone", label: "目標", icon: <Trophy size={13} /> },
  { id: "stats", label: "統計", icon: <BarChart3 size={13} /> },
];

export default function ClickerGame() {
  const [state, setState] = useState<Save>(emptySave);
  const [loaded, setLoaded] = useState(false);
  const [buyAmount, setBuyAmount] = useState<1 | 10 | 100>(1);
  const [tab, setTab] = useState<Tab>("play");
  const [offline, setOffline] = useState<{ seconds: number; coins: number } | null>(null);
  const [pops, setPops] = useState<{ id: number; x: number; y: number; text: string }[]>([]);
  const [combo, setCombo] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [frenzyUntil, setFrenzyUntil] = useState(0);
  const [golden, setGolden] = useState<{ id: number; x: number; y: number; expiresAt: number } | null>(null);
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const popId = useRef(0);
  const stateRef = useRef<Save>(state);
  const comboRef = useRef(0);
  const lastClickRef = useRef(0);
  const frenzyUntilRef = useRef(0);
  const goldenRef = useRef<{ id: number; x: number; y: number; expiresAt: number } | null>(null);
  const nextGoldenAtRef = useRef(0);
  const multsRef = useRef<Mults>(computeMults(emptySave()));

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const mults = useMemo(() => computeMults(state), [state]);

  useEffect(() => {
    multsRef.current = mults;
  }, [mults]);

  const baseClickPower = useMemo(() => {
    let power = 1;
    for (const u of CLICK_UPGRADES) power += (state.clickUps[u.id] ?? 0) * u.effect;
    return power * mults.clickMult;
  }, [state.clickUps, mults.clickMult]);

  const clickPower = baseClickPower * (1 + Math.min(combo, mults.comboCap) * COMBO_PER_CLICK);

  const perSecond = useMemo(() => {
    let rate = 0;
    for (const g of GENERATORS) rate += (state.gens[g.id] ?? 0) * g.rate * genMult(g.id, state.genUps);
    return rate * mults.prodMult;
  }, [state.gens, state.genUps, mults.prodMult]);

  const frenzyActive = now < frenzyUntil;
  const effPerSecond = frenzyActive ? perSecond * FRENZY_MULT : perSecond;
  const comboLeft = combo > 0 ? Math.max(0, (COMBO_WINDOW_MS - (now - lastClickRef.current)) / COMBO_WINDOW_MS) : 0;

  // 読み込み + オフライン収入
  useEffect(() => {
    const s = load();
    const m = computeMults(s);
    let rate = 0;
    for (const g of GENERATORS) rate += (s.gens[g.id] ?? 0) * g.rate * genMult(g.id, s.genUps);
    rate *= m.prodMult;
    const elapsed = Math.max(0, (Date.now() - s.lastSeen) / 1000);
    if (elapsed > 60 && rate > 0) {
      const capped = Math.min(elapsed, m.offlineCapHours * 3600);
      const gained = rate * capped;
      s.coins += gained;
      s.totalEarned += gained;
      s.totalEarnedRun += gained;
      setOffline({ seconds: Math.floor(capped), coins: gained });
    }
    setState(s);
    setLoaded(true);
    nextGoldenAtRef.current = Date.now() + (60 + Math.random() * 60) * 1000;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // セーブ (操作のたびに書き込むと重いので 1 秒間隔 + 離脱時)
  useEffect(() => {
    if (!loaded) return;
    const t = setInterval(() => save(stateRef.current), 1000);
    const onHide = () => save(stateRef.current);
    window.addEventListener("beforeunload", onHide);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      clearInterval(t);
      window.removeEventListener("beforeunload", onHide);
      document.removeEventListener("visibilitychange", onHide);
      save(stateRef.current);
    };
  }, [loaded]);

  // 生産ループ (100ms): 生産・コンボ減衰・金のボーナスの出現/消滅
  useEffect(() => {
    if (!loaded) return;
    let last = performance.now();
    const t = setInterval(() => {
      const nowMs = Date.now();
      setNow(nowMs);
      const perf = performance.now();
      const dt = Math.min(1, (perf - last) / 1000);
      last = perf;
      if (comboRef.current > 0 && nowMs - lastClickRef.current > COMBO_WINDOW_MS) {
        comboRef.current = 0;
        setCombo(0);
      }
      const g = goldenRef.current;
      if (!g && nowMs >= nextGoldenAtRef.current) {
        const ng = { id: ++popId.current, x: 8 + Math.random() * 68, y: 10 + Math.random() * 55, expiresAt: nowMs + GOLDEN_VISIBLE_MS };
        goldenRef.current = ng;
        setGolden(ng);
      } else if (g && nowMs > g.expiresAt) {
        goldenRef.current = null;
        setGolden(null);
        nextGoldenAtRef.current = nowMs + ((60 + Math.random() * 120) * 1000) / Math.max(0.5, multsRef.current.goldenRate);
      }
      setState((s) => {
        let rate = 0;
        for (const gen of GENERATORS) rate += (s.gens[gen.id] ?? 0) * gen.rate * genMult(gen.id, s.genUps);
        rate *= multsRef.current.prodMult;
        if (frenzyUntilRef.current > nowMs) rate *= FRENZY_MULT;
        const gain = rate * dt;
        return {
          ...s,
          coins: s.coins + gain,
          totalEarned: s.totalEarned + gain,
          totalEarnedRun: s.totalEarnedRun + gain,
          playSeconds: s.playSeconds + dt,
          bestPerSecond: Math.max(s.bestPerSecond, rate),
        };
      });
    }, TICK_MS);
    return () => clearInterval(t);
  }, [loaded]);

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
    updateScoreRecord("clicker:total", state.totalEarned);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.totalEarned, loaded]);

  // トーストの自動消去
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  const click = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      const nowMs = Date.now();
      const newCombo = nowMs - lastClickRef.current <= COMBO_WINDOW_MS ? comboRef.current + 1 : 1;
      lastClickRef.current = nowMs;
      comboRef.current = newCombo;
      setCombo(newCombo);
      const power = baseClickPower * (1 + Math.min(newCombo, mults.comboCap) * COMBO_PER_CLICK);
      const rect = e.currentTarget.getBoundingClientRect();
      const id = ++popId.current;
      setPops((p) => [...p.slice(-6), { id, x: e.clientX - rect.left, y: e.clientY - rect.top, text: `+${formatNumber(power)}` }]);
      setTimeout(() => setPops((p) => p.filter((x) => x.id !== id)), 700);
      setState((s) => ({
        ...s,
        coins: s.coins + power,
        totalClicks: s.totalClicks + 1,
        totalEarned: s.totalEarned + power,
        totalEarnedRun: s.totalEarnedRun + power,
        bestCombo: Math.max(s.bestCombo, newCombo),
        bestClickPower: Math.max(s.bestClickPower, power),
      }));
    },
    [baseClickPower, mults.comboCap],
  );

  const clickGolden = () => {
    const g = goldenRef.current;
    if (!g) return;
    goldenRef.current = null;
    setGolden(null);
    nextGoldenAtRef.current = Date.now() + ((60 + Math.random() * 120) * 1000) / Math.max(0.5, multsRef.current.goldenRate);
    if (Math.random() < 0.5) {
      // ラッキー: 15 分ぶんの生産か所持金の 15% の小さい方 (最低 +100)
      const reward = Math.max(100, Math.min(perSecond * 900, stateRef.current.coins * 0.15));
      setState((s) => ({ ...s, coins: s.coins + reward, totalEarned: s.totalEarned + reward, totalEarnedRun: s.totalEarnedRun + reward, goldenClicked: s.goldenClicked + 1 }));
      setToast({ id: Date.now(), text: `🌟 金のボーナス！ +${formatNumber(reward)} コイン` });
    } else {
      // フィーバー: 30 秒間 生産 x7
      frenzyUntilRef.current = Date.now() + FRENZY_SECONDS * 1000;
      setFrenzyUntil(frenzyUntilRef.current);
      setState((s) => ({ ...s, goldenClicked: s.goldenClicked + 1, frenzies: s.frenzies + 1 }));
      setToast({ id: Date.now(), text: `🔥 フィーバー！ ${FRENZY_SECONDS}秒間 生産 x${FRENZY_MULT}` });
    }
  };

  const buyGen = (g: Generator, amount: 1 | 10 | 100) => {
    setState((s) => {
      const owned = s.gens[g.id] ?? 0;
      const n = amount === 100 ? maxAffordable(g.baseCost, g.growth, owned, s.coins) : amount;
      const c = cost(g.baseCost, g.growth, owned, n);
      if (n <= 0 || c > s.coins) return s;
      return { ...s, coins: s.coins - c, gens: { ...s.gens, [g.id]: owned + n } };
    });
  };

  const buyClickUp = (u: (typeof CLICK_UPGRADES)[number]) => {
    setState((s) => {
      const owned = s.clickUps[u.id] ?? 0;
      const c = u.baseCost * Math.pow(u.growth, owned);
      if (c > s.coins) return s;
      return { ...s, coins: s.coins - c, clickUps: { ...s.clickUps, [u.id]: owned + 1 } };
    });
  };

  const buyGenUp = (id: string, c: number) => {
    setState((s) => {
      if ((s.genUps[id] ?? 0) > 0 || c > s.coins) return s;
      return { ...s, coins: s.coins - c, genUps: { ...s.genUps, [id]: 1 } };
    });
  };

  const buyGlobalUp = (u: GlobalUpgrade) => {
    setState((s) => {
      if ((s.globalUps[u.id] ?? 0) > 0 || u.cost > s.coins) return s;
      if (u.requires && !(s.globalUps[u.requires] ?? 0)) return s;
      return { ...s, coins: s.coins - u.cost, globalUps: { ...s.globalUps, [u.id]: 1 } };
    });
  };

  const buyShop = (item: PrestigeShopItem) => {
    setState((s) => {
      const lv = s.prestigeShop[item.id] ?? 0;
      if (lv >= item.maxLevel) return s;
      const c = prestigeShopCost(item, lv);
      if (s.prestigePoints < c) return s;
      return { ...s, prestigePoints: s.prestigePoints - c, prestigeShop: { ...s.prestigeShop, [item.id]: lv + 1 } };
    });
  };

  const gain = prestigeGain(state.totalEarnedRun);

  const doPrestige = () => {
    if (gain <= 0) return;
    if (
      !window.confirm(
        `転生しますか？\nコイン・施設・強化がリセットされます。\n代わりに転生ポイント +${gain} を獲得し、転生ボーナス（生産・クリック +${(state.prestiges + 1) * 25}%）が永続します。\n（総クリック・累計獲得・目標・ショップは引き継がれます）`,
      )
    )
      return;
    const startCoins = 10_000 * (state.prestigeShop["p_start"] ?? 0);
    setCombo(0);
    comboRef.current = 0;
    frenzyUntilRef.current = 0;
    setFrenzyUntil(0);
    setState((s) => {
      const fresh = emptySave();
      return {
        ...fresh,
        coins: startCoins,
        totalClicks: s.totalClicks,
        totalEarned: s.totalEarned,
        totalEarnedRun: 0,
        prestiges: s.prestiges + 1,
        prestigePoints: s.prestigePoints + gain,
        prestigeShop: s.prestigeShop,
        milestones: s.milestones,
        goldenClicked: s.goldenClicked,
        frenzies: s.frenzies,
        bestCombo: s.bestCombo,
        bestPerSecond: s.bestPerSecond,
        bestClickPower: s.bestClickPower,
        playSeconds: s.playSeconds,
        lastSeen: Date.now(),
      };
    });
    updateScoreRecord("clicker:total", state.totalEarned);
    setToast({ id: Date.now(), text: `🔄 転生完了！ 転生ポイント +${gain}` });
  };

  const reset = () => {
    if (!window.confirm("この端末のクリッカーの進行状況をすべて消します。よろしいですか？")) return;
    const fresh = emptySave();
    setState(fresh);
    save(fresh);
    setOffline(null);
    setCombo(0);
    comboRef.current = 0;
  };

  const ownedTotal = GENERATORS.reduce((a, g) => a + (state.gens[g.id] ?? 0), 0);
  const achievedCount = state.milestones.length;

  if (!loaded) {
    return <div className="py-16 text-center text-sm text-white/60 animate-pulse">読み込み中…</div>;
  }

  return (
    <div className="space-y-3">
      {offline && offline.coins > 0 && (
        <div className="game-chip rounded-2xl p-3 flex items-center gap-3 game-pop">
          <Sparkles size={18} className="text-amber-300 shrink-0" />
          <div className="text-xs min-w-0 flex-1">
            <div className="font-bold text-white">オフライン収入</div>
            <div className="text-white/70">
              {Math.floor(offline.seconds / 3600) > 0 ? `${Math.floor(offline.seconds / 3600)}時間` : ""}
              {Math.floor((offline.seconds % 3600) / 60)}分ぶん +{formatNumber(offline.coins)} コイン
            </div>
          </div>
          <button type="button" onClick={() => setOffline(null)} className="text-white/60 text-xs shrink-0">
            閉じる
          </button>
        </div>
      )}

      {toast && (
        <div className="game-chip rounded-2xl p-3 text-xs font-bold text-amber-200 game-pop">{toast.text}</div>
      )}

      {/* スコア */}
      <div className="game-chip rounded-3xl p-4 text-center space-y-1">
        <div className="text-[11px] uppercase tracking-widest text-white/50">コイン</div>
        <div className="text-4xl font-black tabular-nums text-amber-300 flex items-center justify-center gap-2">
          <Coins size={26} className="text-amber-300" />
          {formatNumber(state.coins)}
        </div>
        <div className="text-xs text-white/60 tabular-nums">
          毎秒 {formatNumber(effPerSecond)} ・ クリック +{formatNumber(clickPower)}
          {state.prestiges > 0 && <span className="text-violet-300"> ・ 転生ボーナス +{state.prestiges * 25}%</span>}
        </div>
        {frenzyActive && (
          <div className="text-xs font-black text-orange-300 animate-pulse">
            🔥 フィーバー中！ 生産 x{FRENZY_MULT} 残り {Math.ceil((frenzyUntil - now) / 1000)} 秒
          </div>
        )}
      </div>

      {/* クリック対象 + 金のボーナス */}
      <div className="relative">
        <button
          type="button"
          onClick={click}
          className="relative w-full h-44 sm:h-52 rounded-3xl overflow-hidden game-btn-primary font-black text-lg press-scale active:scale-[0.99]"
        >
          <span className="relative z-10 flex flex-col items-center gap-1">
            <Zap size={34} />
            クリック！
          </span>
          <span className="absolute inset-0 opacity-25" style={{ background: "radial-gradient(circle at 50% 120%, #fff, transparent 60%)" }} />
          {pops.map((p) => (
            <span
              key={p.id}
              className="absolute text-white font-black text-lg pointer-events-none"
              style={{ left: p.x, top: p.y, transform: "translate(-50%,-50%)", animation: "clickerFloat 0.7s ease-out forwards" }}
            >
              {p.text}
            </span>
          ))}
        </button>
        {golden && (
          <button
            type="button"
            onClick={clickGolden}
            className="absolute z-20 flex flex-col items-center justify-center w-16 h-16 rounded-full bg-gradient-to-br from-yellow-200 via-amber-400 to-orange-500 text-white shadow-lg shadow-amber-500/50 animate-bounce"
            style={{ left: `${golden.x}%`, top: `${golden.y}%`, transform: "translate(-50%,-50%)" }}
            aria-label="金のボーナス"
          >
            <span className="text-2xl leading-none">🌟</span>
            <span className="text-[9px] font-black leading-tight">金のボーナス</span>
          </button>
        )}
      </div>
      <style jsx>{`
        @keyframes clickerFloat {
          from { opacity: 1; transform: translate(-50%, -50%) scale(1); }
          to { opacity: 0; transform: translate(-50%, -160%) scale(1.35); }
        }
      `}</style>

      {/* コンボ */}
      <div className="game-chip rounded-2xl px-3 py-2">
        <div className="flex items-center justify-between text-xs">
          <span className="inline-flex items-center gap-1 font-bold text-white/90">
            <Flame size={14} className={combo > 0 ? "text-orange-400" : "text-white/40"} />
            コンボ {combo > 0 ? `x${combo}` : "―"}
          </span>
          <span className="text-white/60 tabular-nums">
            {combo > 0 ? `クリック威力 x${(1 + Math.min(combo, mults.comboCap) * COMBO_PER_CLICK).toFixed(2)}` : `連打で威力アップ (上限 x${(1 + mults.comboCap * COMBO_PER_CLICK).toFixed(1)})`}
          </span>
        </div>
        <div className="mt-1.5 h-1.5 rounded-full bg-white/10 overflow-hidden">
          <div
            className="h-full rounded-full bg-gradient-to-r from-orange-400 to-amber-300 transition-[width] duration-100"
            style={{ width: `${Math.round(comboLeft * 100)}%` }}
          />
        </div>
      </div>

      {/* 統計クイック */}
      <div className="grid grid-cols-3 gap-2 text-center">
        {[
          { label: "総クリック", value: formatNumber(state.totalClicks) },
          { label: "総獲得", value: formatNumber(state.totalEarned) },
          { label: "施設", value: formatNumber(ownedTotal) },
        ].map((s) => (
          <div key={s.label} className="game-chip rounded-xl py-2">
            <div className="text-[10px] text-white/50">{s.label}</div>
            <div className="text-sm font-bold tabular-nums text-white">{s.value}</div>
          </div>
        ))}
      </div>

      {/* タブ */}
      <div className="flex gap-1.5 overflow-x-auto pb-0.5">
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
            {t.id === "prestige" && state.prestigePoints > 0 && <span className="tabular-nums opacity-70">{state.prestigePoints}pt</span>}
          </button>
        ))}
      </div>

      {tab === "play" && (
        <>
          {/* 一括購入 */}
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-white/60">購入数</span>
            {([1, 10, 100] as const).map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setBuyAmount(n)}
                className={`px-3 py-1 rounded-full text-xs font-bold ${buyAmount === n ? "bg-white text-slate-900" : "bg-white/10 text-white/80"}`}
              >
                {n === 100 ? "最大" : `×${n}`}
              </button>
            ))}
          </div>

          {/* 施設 */}
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
              <TrendingUp size={15} /> 施設（自動生産）
            </h3>
            {GENERATORS.map((g) => {
              const owned = state.gens[g.id] ?? 0;
              const n = buyAmount === 100 ? maxAffordable(g.baseCost, g.growth, owned, state.coins) : buyAmount;
              const c = cost(g.baseCost, g.growth, owned, n);
              const canBuy = n > 0 && c <= state.coins;
              const locked = state.totalEarned < g.unlockAt && owned === 0;
              if (locked) {
                return (
                  <div key={g.id} className="game-chip rounded-2xl p-3 opacity-50 text-xs text-white/60">
                    🔒 {g.name}（累計 {formatNumber(g.unlockAt)} コインで解放）
                  </div>
                );
              }
              return (
                <button
                  key={g.id}
                  type="button"
                  disabled={!canBuy}
                  onClick={() => buyGen(g, buyAmount)}
                  className={`w-full text-left rounded-2xl p-3 flex items-center gap-3 border transition-colors ${
                    canBuy ? "game-chip hover:border-white/50" : "bg-white/5 border-white/10 opacity-60"
                  }`}
                >
                  <span className="text-2xl w-9 text-center shrink-0" aria-hidden>
                    {g.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold text-white truncate">
                      {g.name} <span className="text-white/50 font-normal tabular-nums">×{owned}</span>
                    </span>
                    <span className="block text-[11px] text-white/55 truncate">{g.desc}</span>
                    <span className="block text-[11px] text-white/70 tabular-nums mt-0.5">
                      毎秒 +{formatNumber(g.rate * genMult(g.id, state.genUps) * mults.prodMult)} / 個
                    </span>
                  </span>
                  <span className="text-right shrink-0">
                    <span className={`block text-sm font-black tabular-nums ${canBuy ? "text-amber-300" : "text-white/40"}`}>
                      {n > 0 ? formatNumber(c) : "―"}
                    </span>
                    <span className="block text-[10px] text-white/45">{buyAmount === 100 ? `×${n}` : `×${buyAmount}`}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* クリック強化 */}
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-white/90">クリック強化</h3>
            {CLICK_UPGRADES.map((u) => {
              const owned = state.clickUps[u.id] ?? 0;
              const c = u.baseCost * Math.pow(u.growth, owned);
              const canBuy = c <= state.coins;
              return (
                <button
                  key={u.id}
                  type="button"
                  disabled={!canBuy}
                  onClick={() => buyClickUp(u)}
                  className={`w-full text-left rounded-2xl p-3 flex items-center gap-3 border transition-colors ${
                    canBuy ? "game-chip hover:border-white/50" : "bg-white/5 border-white/10 opacity-60"
                  }`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold text-white truncate">
                      {u.name} <span className="text-white/50 font-normal tabular-nums">Lv.{owned}</span>
                    </span>
                    <span className="block text-[11px] text-white/55">{u.desc}</span>
                  </span>
                  <span className={`text-sm font-black tabular-nums shrink-0 ${canBuy ? "text-amber-300" : "text-white/40"}`}>
                    {formatNumber(c)}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}

      {tab === "upgrade" && (
        <>
          {/* 施設専用強化 */}
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
              <Wrench size={15} /> 施設強化（その施設の生産量が 2 倍）
            </h3>
            {FACILITY_UPGRADES.filter((u) => (state.gens[u.genId] ?? 0) > 0 || state.totalEarned >= (GENERATORS.find((g) => g.id === u.genId)?.unlockAt ?? 0)).map(
              (u) => {
                const owned = (state.genUps[u.id] ?? 0) > 0;
                const genOwned = state.gens[u.genId] ?? 0;
                const canAfford = u.cost <= state.coins;
                const unlocked = genOwned >= u.minOwned;
                const gen = GENERATORS.find((g) => g.id === u.genId);
                return (
                  <button
                    key={u.id}
                    type="button"
                    disabled={owned || !unlocked || !canAfford}
                    onClick={() => buyGenUp(u.id, u.cost)}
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
                      <span className="block text-[11px] text-white/55">
                        {owned ? u.desc : unlocked ? u.desc : `🔒 ${gen?.name ?? ""}を ${u.minOwned} 個所持で解放（現在 ${genOwned} 個）`}
                      </span>
                    </span>
                    <span className={`text-sm font-black tabular-nums shrink-0 ${!owned && unlocked && canAfford ? "text-amber-300" : "text-white/40"}`}>
                      {owned ? "―" : formatNumber(u.cost)}
                    </span>
                  </button>
                );
              },
            )}
          </div>

          {/* 全体強化 */}
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
              <Star size={15} /> 全体強化（永続・1 回買い切り）
            </h3>
            {GLOBAL_UPGRADES.map((u) => {
              const owned = (state.globalUps[u.id] ?? 0) > 0;
              const prereq = u.requires ? GLOBAL_UPGRADES.find((x) => x.id === u.requires) : undefined;
              const prereqOk = !prereq || (state.globalUps[prereq.id] ?? 0) > 0;
              const canAfford = u.cost <= state.coins;
              return (
                <button
                  key={u.id}
                  type="button"
                  disabled={owned || !prereqOk || !canAfford}
                  onClick={() => buyGlobalUp(u)}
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
                    <span className="block text-[11px] text-white/55">
                      {owned ? u.desc : !prereqOk ? `🔒 「${prereq?.name ?? ""}」の購入が必要です` : u.desc}
                    </span>
                  </span>
                  <span className={`text-sm font-black tabular-nums shrink-0 ${!owned && prereqOk && canAfford ? "text-amber-300" : "text-white/40"}`}>
                    {owned ? "―" : formatNumber(u.cost)}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}

      {tab === "prestige" && (
        <>
          <div className="game-chip rounded-3xl p-4 space-y-2 text-center">
            <div className="text-[11px] uppercase tracking-widest text-white/50">転生</div>
            <div className="text-2xl font-black text-violet-300 flex items-center justify-center gap-2">
              <Crown size={22} /> {state.prestiges} 回転生済み
            </div>
            <div className="text-xs text-white/70">
              転生ポイント <span className="font-black text-amber-300 tabular-nums">{formatNumber(state.prestigePoints)} pt</span>
              {state.prestiges > 0 && <span> ・ 永続ボーナス 生産・クリック +{state.prestiges * 25}%</span>}
            </div>
            <div className="text-xs text-white/60">
              今回の転生での累計獲得 {formatNumber(state.totalEarnedRun)} / {formatNumber(PRESTIGE_MIN_TOTAL)} コイン
            </div>
            <div className="h-2 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-violet-400 to-fuchsia-400"
                style={{ width: `${Math.min(100, (state.totalEarnedRun / PRESTIGE_MIN_TOTAL) * 100)}%` }}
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
              {gain > 0 ? `🔄 転生する（+${gain} pt）` : `転生するにはあと ${formatNumber(PRESTIGE_MIN_TOTAL - state.totalEarnedRun)} コイン`}
            </button>
            <p className="text-[11px] text-white/45 leading-relaxed">
              転生するとコイン・施設・強化がリセットされます。代わりに転生ポイントを獲得し、転生するたびに生産とクリックが永続で +25% されます。総クリック・累計獲得・目標・ショップは引き継がれます。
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
              const canBuy = !maxed && state.prestigePoints >= c;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={!canBuy}
                  onClick={() => buyShop(item)}
                  className={`w-full text-left rounded-2xl p-3 flex items-center gap-3 border transition-colors ${
                    canBuy ? "game-chip hover:border-white/50" : "bg-white/5 border-white/10 opacity-60"
                  }`}
                >
                  <span className="text-2xl w-9 text-center shrink-0" aria-hidden>
                    {item.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-bold text-white truncate">
                      {item.name} <span className="text-white/50 font-normal tabular-nums">Lv.{lv}/{item.maxLevel}</span>
                    </span>
                    <span className="block text-[11px] text-white/55">{item.desc}</span>
                  </span>
                  <span className={`text-sm font-black tabular-nums shrink-0 ${canBuy ? "text-violet-300" : "text-white/40"}`}>
                    {maxed ? "MAX" : `${formatNumber(c)} pt`}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}

      {tab === "milestone" && (
        <div className="space-y-2">
          <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
            <Trophy size={15} /> 目標（累計獲得で自動達成・永続ボーナス）
          </h3>
          {MILESTONES.map((m) => {
            const achieved = state.milestones.includes(m.id);
            const progress = Math.min(1, state.totalEarned / m.target);
            return (
              <div
                key={m.id}
                className={`rounded-2xl p-3 border ${
                  achieved ? "bg-emerald-500/10 border-emerald-400/30" : "bg-white/5 border-white/10"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-white truncate">
                    {achieved ? "🏆 " : "🎯 "}
                    {m.title}
                  </span>
                  <span className={`text-xs font-bold shrink-0 ${achieved ? "text-emerald-300" : "text-white/50"}`}>
                    {achieved ? "達成済み ✓" : `あと ${formatNumber(m.target - state.totalEarned)}`}
                  </span>
                </div>
                <div className="text-[11px] text-white/55 mt-0.5">{m.desc}</div>
                <div className="mt-1.5 h-1.5 rounded-full bg-white/10 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${achieved ? "bg-emerald-400" : "bg-gradient-to-r from-amber-400 to-orange-400"}`}
                    style={{ width: `${Math.round(progress * 100)}%` }}
                  />
                </div>
                <div className="text-[10px] text-white/40 tabular-nums mt-1">
                  累計 {formatNumber(m.target)} コイン
                </div>
              </div>
            );
          })}
        </div>
      )}

      {tab === "stats" && (
        <div className="space-y-2">
          <h3 className="text-sm font-bold text-white/90 inline-flex items-center gap-1.5">
            <BarChart3 size={15} /> 統計
          </h3>
          <div className="grid grid-cols-2 gap-2">
            {[
              { label: "総クリック数", value: formatNumber(state.totalClicks) },
              { label: "累計獲得", value: `${formatNumber(state.totalEarned)} コイン` },
              { label: "今回の転生での獲得", value: `${formatNumber(state.totalEarnedRun)} コイン` },
              { label: "プレイ時間", value: formatDuration(state.playSeconds) },
              { label: "最高毎秒生産", value: `${formatNumber(state.bestPerSecond)} / 秒` },
              { label: "最高クリック威力", value: `+${formatNumber(state.bestClickPower)}` },
              { label: "最高コンボ", value: `x${state.bestCombo}` },
              { label: "現在の毎秒生産", value: `${formatNumber(effPerSecond)} / 秒` },
              { label: "現在のクリック威力", value: `+${formatNumber(clickPower)}` },
              { label: "オフライン収入上限", value: `${mults.offlineCapHours} 時間` },
              { label: "転生回数", value: `${state.prestiges} 回` },
              { label: "転生ポイント", value: `${formatNumber(state.prestigePoints)} pt` },
              { label: "金のボーナス獲得", value: `${state.goldenClicked} 回` },
              { label: "フィーバー回数", value: `${state.frenzies} 回` },
              { label: "施設総数", value: `${formatNumber(ownedTotal)} 個` },
              { label: "目標達成", value: `${achievedCount} / ${MILESTONES.length}` },
            ].map((s) => (
              <div key={s.label} className="game-chip rounded-xl p-3">
                <div className="text-[10px] text-white/50">{s.label}</div>
                <div className="text-sm font-bold tabular-nums text-white mt-0.5">{s.value}</div>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-white/40 pt-1">
            <Timer size={12} />
            <span>オフライン収入は最大 {mults.offlineCapHours} 時間ぶんまで貯まります（強化・転生・目標で上限アップ）</span>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between text-[11px] text-white/40 pt-1">
        <span className="inline-flex items-center gap-1">
          <Lock size={11} />
          セーブはこの端末のブラウザに保存されます（v{SAVE_VERSION}）
        </span>
        <button type="button" onClick={reset} className="underline hover:text-red-300">
          リセット
        </button>
      </div>
    </div>
  );
}
