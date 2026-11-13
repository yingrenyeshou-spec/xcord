"use client";
// クリッカーゲーム (作り込み版)。
// - 手動クリック / 施設による自動生産 (アイドル収入)
// - コストの指数的スケーリング・一括購入 (×1 / ×10 / 最大)
// - 実時間ベースのオフライン収入 (タブを閉じていた時間ぶんを上限つきで回収)
// - バージョン付きセーブ (v1) + 破損データからの安全な復元
// サーバー通信は一切なし。localStorage のみ。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Coins, Sparkles, TrendingUp, Zap } from "lucide-react";

const SAVE_KEY = "xcord.clicker.save";
const SAVE_VERSION = 1;
/** オフライン収入の上限 (時間) */
const OFFLINE_CAP_HOURS = 8;
const TICK_MS = 100;

type Generator = {
  id: string;
  name: string;
  desc: string;
  baseCost: number;
  /** 1 個あたりの毎秒生産 */
  rate: number;
  /** コスト倍率 */
  growth: number;
  icon: string;
  unlockAt: number;
};

const GENERATORS: Generator[] = [
  { id: "cursor", name: "クリックアシスト", desc: "自動で連打してくれる指", baseCost: 15, rate: 0.1, growth: 1.15, icon: "👆", unlockAt: 0 },
  { id: "bot", name: "作業ロボ", desc: "休まずクリックする小型ロボ", baseCost: 100, rate: 1, growth: 1.15, icon: "🤖", unlockAt: 50 },
  { id: "factory", name: "生産ライン", desc: "クリックを量産する工場", baseCost: 1_100, rate: 8, growth: 1.14, icon: "🏭", unlockAt: 500 },
  { id: "lab", name: "研究所", desc: "効率を最適化する頭脳集団", baseCost: 12_000, rate: 47, growth: 1.13, icon: "🔬", unlockAt: 6000 },
  { id: "reactor", name: "動力炉", desc: "桁違いのエネルギー", baseCost: 130_000, rate: 260, growth: 1.12, icon: "⚛️", unlockAt: 70_000 },
  { id: "satellite", name: "軌道衛星", desc: "宇宙からクリックを降らせる", baseCost: 1_400_000, rate: 1_400, growth: 1.11, icon: "🛰️", unlockAt: 800_000 },
];

/** クリック 1 回あたりの強化 */
const CLICK_UPGRADES = [
  { id: "glove", name: "強化グローブ", desc: "クリックの威力 +1", baseCost: 50, growth: 1.6, effect: 1 },
  { id: "mouse", name: "高精度マウス", desc: "クリックの威力 +5", baseCost: 2_500, growth: 1.7, effect: 5 },
  { id: "ai", name: "予測アシスト", desc: "クリックの威力 +25", baseCost: 80_000, growth: 1.8, effect: 25 },
];

type Save = {
  v: number;
  coins: number;
  totalClicks: number;
  totalEarned: number;
  gens: Record<string, number>;
  clickUps: Record<string, number>;
  lastSeen: number;
  prestiges: number;
};

function emptySave(): Save {
  return { v: SAVE_VERSION, coins: 0, totalClicks: 0, totalEarned: 0, gens: {}, clickUps: {}, lastSeen: Date.now(), prestiges: 0 };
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
    base.coins = num(p.coins);
    base.totalClicks = Math.floor(num(p.totalClicks));
    base.totalEarned = num(p.totalEarned);
    base.prestiges = Math.floor(num(p.prestiges));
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
    // 極端な値の持ち込みを防ぐ
    base.coins = Math.min(base.coins, 1e15);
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

export default function ClickerGame() {
  const [state, setState] = useState<Save>(emptySave);
  const [loaded, setLoaded] = useState(false);
  const [buyAmount, setBuyAmount] = useState<1 | 10 | 100>(1);
  const [offline, setOffline] = useState<{ seconds: number; coins: number } | null>(null);
  const [pops, setPops] = useState<{ id: number; x: number; y: number; text: string }[]>([]);
  const popId = useRef(0);
  const stateRef = useRef<Save>(state);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const clickPower = useMemo(() => {
    let power = 1;
    for (const u of CLICK_UPGRADES) power += (state.clickUps[u.id] ?? 0) * u.effect;
    return power * (1 + state.prestiges * 0.25);
  }, [state.clickUps, state.prestiges]);

  const perSecond = useMemo(() => {
    let rate = 0;
    for (const g of GENERATORS) rate += (state.gens[g.id] ?? 0) * g.rate;
    return rate * (1 + state.prestiges * 0.25);
  }, [state.gens, state.prestiges]);

  // 読み込み + オフライン収入
  useEffect(() => {
    const s = load();
    const elapsed = Math.max(0, (Date.now() - s.lastSeen) / 1000);
    let rate = 0;
    for (const g of GENERATORS) rate += (s.gens[g.id] ?? 0) * g.rate;
    rate *= 1 + s.prestiges * 0.25;
    if (elapsed > 60 && rate > 0) {
      const capped = Math.min(elapsed, OFFLINE_CAP_HOURS * 3600);
      const gained = rate * capped;
      s.coins += gained;
      s.totalEarned += gained;
      setOffline({ seconds: Math.floor(capped), coins: gained });
    }
    setState(s);
    setLoaded(true);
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

  // 生産ループ
  useEffect(() => {
    if (!loaded) return;
    let last = performance.now();
    const t = setInterval(() => {
      const now = performance.now();
      const dt = Math.min(1, (now - last) / 1000);
      last = now;
      setState((s) => {
        let rate = 0;
        for (const g of GENERATORS) rate += (s.gens[g.id] ?? 0) * g.rate;
        rate *= 1 + s.prestiges * 0.25;
        if (rate <= 0) return s;
        const gain = rate * dt;
        return { ...s, coins: s.coins + gain, totalEarned: s.totalEarned + gain };
      });
    }, TICK_MS);
    return () => clearInterval(t);
  }, [loaded]);

  const click = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const id = ++popId.current;
      setPops((p) => [...p.slice(-6), { id, x: e.clientX - rect.left, y: e.clientY - rect.top, text: `+${formatNumber(clickPower)}` }]);
      setTimeout(() => setPops((p) => p.filter((x) => x.id !== id)), 700);
      setState((s) => ({ ...s, coins: s.coins + clickPower, totalClicks: s.totalClicks + 1, totalEarned: s.totalEarned + clickPower }));
    },
    [clickPower],
  );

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

  const reset = () => {
    if (!window.confirm("この端末のクリッカーの進行状況をすべて消します。よろしいですか？")) return;
    const fresh = emptySave();
    setState(fresh);
    save(fresh);
    setOffline(null);
  };

  const ownedTotal = GENERATORS.reduce((a, g) => a + (state.gens[g.id] ?? 0), 0);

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

      {/* スコア */}
      <div className="game-chip rounded-3xl p-4 text-center space-y-1">
        <div className="text-[11px] uppercase tracking-widest text-white/50">コイン</div>
        <div className="text-4xl font-black tabular-nums text-amber-300 flex items-center justify-center gap-2">
          <Coins size={26} className="text-amber-300" />
          {formatNumber(state.coins)}
        </div>
        <div className="text-xs text-white/60 tabular-nums">
          毎秒 {formatNumber(perSecond)} ・ クリック +{formatNumber(clickPower)}
        </div>
      </div>

      {/* クリック対象 */}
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
      <style jsx>{`
        @keyframes clickerFloat {
          from { opacity: 1; transform: translate(-50%, -50%) scale(1); }
          to { opacity: 0; transform: translate(-50%, -160%) scale(1.35); }
        }
      `}</style>

      {/* 統計 */}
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
                  毎秒 +{formatNumber(g.rate * (1 + state.prestiges * 0.25))} / 個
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

      <div className="flex items-center justify-between text-[11px] text-white/40 pt-1">
        <span>セーブはこの端末のブラウザに保存されます（v{SAVE_VERSION}）</span>
        <button type="button" onClick={reset} className="underline hover:text-red-300">
          リセット
        </button>
      </div>
    </div>
  );
}
