"use client";
// FighterGame.tsx から切り出し (G-01 2026-12-15): キャラ別HUD小部品
// (スティーブ素材/セフィロス片翼/R.O.B./リトル・マック/ジョーカー)。
// データ抽出は純関数、表示は小コンポーネント。挙動・見た目は切り出し前と同一。
import type { MatchState } from "@/lib/fighterEngine";

// ---- スティーブの HUD (素材数 + ツール段階。両ファイルで同一) ----
export type SteveHud = {
  mats: { dirt: number; wood: number; stone: number; iron: number; gold: number; diamond: number; redstone: number };
  tier: string;
  durability: number | null;
};

export function steveHudData(f: MatchState["fighters"][number]): SteveHud | null {
  const anyF = f as unknown as {
    steveMats?: Partial<SteveHud["mats"]> | null;
    steveTool?: { tier?: string; durability?: number } | null;
  };
  if (f.charId !== "steve" && !anyF.steveMats) return null;
  const m = anyF.steveMats;
  // エンジン未実装時は本家の開始時所持を表示 (土 36・木 18・鉄 3・レッドストーン 2。仕様書 §0)。
  const mats: SteveHud["mats"] = m
    ? { dirt: m.dirt ?? 0, wood: m.wood ?? 0, stone: m.stone ?? 0, iron: m.iron ?? 0, gold: m.gold ?? 0, diamond: m.diamond ?? 0, redstone: m.redstone ?? 0 }
    : { dirt: 36, wood: 18, stone: 0, iron: 3, gold: 0, diamond: 0, redstone: 2 };
  const tool = anyF.steveTool;
  return { mats, tier: tool?.tier ?? "wood", durability: tool?.durability ?? null };
}

// スティーブの素材アイコン (マイクラ風の絵。SVG で描く。drawSteveMatIcon と同じ見た目)。
function SteveMatIcon({ mat, size = 12 }: { mat: string; size?: number }) {
  const s = size;
  if (mat === "iron" || mat === "gold") {
    const c = mat === "iron" ? "#c8ccd0" : "#ffd60a";
    const o = mat === "iron" ? "#6b7178" : "#b8860b";
    return (
      <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
        <polygon points="4.5,2 11.5,2 14,14 2,14" fill={c} stroke={o} strokeWidth="1.5" />
        <rect x="5" y="4" width="6" height="2.5" fill="#ffffff" opacity="0.45" />
      </svg>
    );
  }
  if (mat === "diamond") {
    return (
      <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
        <polygon points="8,1 15,8 8,15 1,8" fill="#5deee6" stroke="#2aa7a0" strokeWidth="1.5" />
        <polygon points="8,1 12,8 8,8" fill="#ffffff" opacity="0.7" />
      </svg>
    );
  }
  const base = mat === "dirt" ? "#8a5f3c" : mat === "wood" ? "#c9a86f" : mat === "stone" ? "#9a9a9a" : "#a02020";
  const dark = mat === "dirt" ? "#6b4a2a" : mat === "wood" ? "#8b5a2b" : mat === "stone" ? "#6b6b6b" : "#ff2222";
  const light = mat === "dirt" ? "#a07840" : mat === "wood" ? "#e8d5a8" : mat === "stone" ? "#c8c8c8" : "#ff6a5e";
  return (
    <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
      <rect x="1" y="1" width="14" height="14" fill={base} stroke={dark} strokeWidth="1.5" />
      {mat === "wood" ? (
        <>
          <line x1="1" y1="5.5" x2="15" y2="5.5" stroke={dark} strokeWidth="1.5" />
          <line x1="1" y1="10.5" x2="15" y2="10.5" stroke={dark} strokeWidth="1.5" />
        </>
      ) : (
        <>
          <rect x="3" y="3.5" width="3.5" height="3.5" fill={dark} />
          <rect x="10" y="9" width="3.5" height="3.5" fill={dark} />
          <rect x="10.5" y="3" width="3" height="3" fill={light} />
          <rect x="3.5" y="10" width="3" height="3" fill={light} />
        </>
      )}
    </svg>
  );
}

// スティーブのツール (剣) アイコン。tier の色で描く。
function SteveToolIcon({ tier, size = 12 }: { tier: string; size?: number }) {
  const head = tier === "wood" ? "#c98f4e" : tier === "stone" ? "#9a9a9a" : tier === "iron" ? "#e8e8e8" : tier === "gold" ? "#ffd60a" : tier === "diamond" ? "#5deee6" : "#d8b58a";
  const handle = tier === "wood" ? "#8b5a2b" : tier === "stone" ? "#6b4a2a" : tier === "iron" ? "#7a6a55" : tier === "gold" ? "#8b5a2b" : tier === "diamond" ? "#7a5a3a" : "#8b5a2b";
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <rect x="7" y="1" width="2.5" height="8" fill={head} />
      <rect x="4" y="9" width="8" height="2" fill={handle} />
      <rect x="7" y="11" width="2.5" height="4" fill={handle} />
    </svg>
  );
}

export function SteveHudRow({ data, align }: { data: SteveHud; align?: "left" | "right" }) {
  const mats: { key: keyof SteveHud["mats"]; label: string }[] = [
    { key: "dirt", label: "土" },
    { key: "wood", label: "木" },
    { key: "stone", label: "石" },
    { key: "iron", label: "鉄" },
    { key: "gold", label: "金" },
    { key: "diamond", label: "ダ" },
    { key: "redstone", label: "赤" },
  ];
  const tierLabel: Record<string, string> = { wood: "木", stone: "石", iron: "鉄", gold: "金", diamond: "ダ", fist: "素手" };
  const dur = data.durability == null ? null : Math.max(0, Math.round(data.durability));
  return (
    <div className={`mt-1 flex flex-wrap items-center gap-1 ${align === "right" ? "justify-end" : ""}`}>
      {mats.map((mm) => (
        <span key={mm.key} className="inline-flex items-center gap-0.5 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none text-white/90">
          <SteveMatIcon mat={mm.key} size={12} />
          {mm.label}{data.mats[mm.key]}
        </span>
      ))}
      <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
        <SteveToolIcon tier={data.tier} size={12} />
        {tierLabel[data.tier] ?? "木"}
        {dur == null ? "・—" : (
          <>
            <span className="inline-block h-1.5 w-8 overflow-hidden rounded bg-white/20">
              <span className="block h-full rounded" style={{ width: `${dur}%`, background: dur > 50 ? "#4ade80" : dur > 25 ? "#facc15" : "#ef4444" }} />
            </span>
            {dur}
          </>
        )}
      </span>
    </div>
  );
}


// ---- セフィロスの片翼の天使 HUD (本家): 発動中は残りポイント、
// 未発動は発動%までの進み具合を表示する (Steve HUD と同型)。
export type WingHud = {
  winged: boolean;
  activationPct: number;
  points: number;
  damage: number;
};

export function wingHudData(f: MatchState["fighters"][number]): WingHud | null {
  if (f.charId !== "sephiroth") return null;
  return {
    winged: f.winged,
    activationPct: f.wingedActivationPct,
    points: f.wingPoints,
    damage: f.damage,
  };
}

export function WingHudRow({ data, align }: { data: WingHud; align?: "left" | "right" }) {
  const pct = data.winged
    ? Math.max(0, Math.min(100, (data.points / 110) * 100))
    : data.activationPct > 0
      ? Math.max(0, Math.min(100, (data.damage / data.activationPct) * 100))
      : 0;
  return (
    <div className={`mt-1 flex items-center gap-1 ${align === "right" ? "justify-end" : ""}`}>
      <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
        <span className={data.winged ? "text-violet-300" : "text-white/70"}>✦</span>
        {data.winged ? `片翼 ${Math.round(data.points)}` : `片翼 ${Math.round(data.activationPct)}%`}
      </span>
      <span className="h-2 w-16 overflow-hidden rounded-full bg-black/30">
        <span className="block h-full rounded-full bg-violet-400 transition-all" style={{ width: `${pct}%` }} />
      </span>
    </div>
  );
}
// ---- R.O.B. の燃料・ビーム・ジャイロ HUD (本家): ロボバーナーの燃料ゲージ、
// ロボビームの強化段階 (未チャージ / ロボビーム / スーパー)、ジャイロのため量と
// 所持を表示する (Wing HUD と同型)。
export type RobHud = {
  fuel: number;
  beamStage: 0 | 1 | 2;
  gyroCharge: number;
  heldGyro: boolean;
};

export function robHudData(f: MatchState["fighters"][number]): RobHud | null {
  if (f.charId !== "rob") return null;
  const beamF = f.robBeamT * 60;
  return {
    fuel: f.robFuel,
    beamStage: beamF >= 860 ? 2 : beamF >= 160 ? 1 : 0,
    gyroCharge: Math.min(1, Math.max(0, f.gyroChargeF / 92)),
    heldGyro: f.heldGyroOf != null,
  };
}

export function RobHudRow({ data, align }: { data: RobHud; align?: "left" | "right" }) {
  return (
    <div className={`mt-1 flex flex-col gap-1 ${align === "right" ? "items-end" : "items-start"}`}>
      <div className="flex items-center gap-1">
        <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
          <span className="text-sky-300">燃</span>
          燃料 {Math.round(data.fuel * 100)}%
        </span>
        <span className="h-2 w-16 overflow-hidden rounded-full bg-black/30">
          <span className="block h-full rounded-full bg-sky-400 transition-all" style={{ width: `${Math.round(data.fuel * 100)}%` }} />
        </span>
      </div>
      <div className="flex items-center gap-1">
        <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
          <span className={data.beamStage === 2 ? "text-yellow-300" : data.beamStage === 1 ? "text-cyan-300" : "text-white/70"}>●</span>
          {data.beamStage === 2 ? "スーパービーム" : data.beamStage === 1 ? "ロボビーム" : "ビーム未チャージ"}
        </span>
        {data.gyroCharge > 0 ? (
          <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
            ジャイロ {Math.round(data.gyroCharge * 100)}%
          </span>
        ) : data.heldGyro ? (
          <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
            ジャイロ所持
          </span>
        ) : null}
      </div>
    </div>
  );
}

// ---- リトル・マックの KOゲージ HUD (本家 Power Meter): ゲージ 0-100 と
// MAX 状態、ストレートラッシュのため量を表示する (Wing HUD と同型)。
export type MacHud = {
  gauge: number;
  max: boolean;
  charging: boolean;
  chargeFrac: number;
};

export function macHudData(f: MatchState["fighters"][number]): MacHud | null {
  if (f.charId !== "littlemac") return null;
  return {
    gauge: f.koGauge,
    max: f.koGauge >= 100,
    charging: f.macLungeCharging,
    chargeFrac: Math.min(1, Math.max(0, f.macLungeChargeF / 119)),
  };
}

export function MacHudRow({ data, align }: { data: MacHud; align?: "left" | "right" }) {
  return (
    <div className={`mt-1 flex flex-col gap-1 ${align === "right" ? "items-end" : "items-start"}`}>
      <div className="flex items-center gap-1">
        <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
          <span className={data.max ? "text-red-400" : "text-green-300"}>KO</span>
          {data.max ? "MAX" : `KO ${Math.round(data.gauge)}%`}
        </span>
        <span className="h-2 w-16 overflow-hidden rounded-full bg-black/30">
          <span className={`block h-full rounded-full transition-all ${data.max ? "bg-red-500" : "bg-green-400"}`} style={{ width: `${Math.round(data.gauge)}%` }} />
        </span>
      </div>
      {data.charging ? (
        <div className="flex items-center gap-1">
          <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
            ため {Math.round(data.chargeFrac * 100)}%
          </span>
          <span className="h-2 w-16 overflow-hidden rounded-full bg-black/30">
            <span className="block h-full rounded-full bg-yellow-400 transition-all" style={{ width: `${Math.round(data.chargeFrac * 100)}%` }} />
          </span>
        </div>
      ) : null}
    </div>
  );
}

// ---- ジョーカーの反逆ゲージ HUD (本家): ゲージ 0-100 とアルセーヌ召喚中・
// 残り時間を表示する (Mac HUD と同型)。
export type JokerHud = {
  gauge: number;
  arsene: boolean;
  arseneT: number; // 残りフレーム
};

export function jokerHudData(f: MatchState["fighters"][number]): JokerHud | null {
  if (f.charId !== "joker") return null;
  return {
    gauge: f.rebelGauge,
    arsene: f.arsene,
    arseneT: f.arseneT,
  };
}

export function JokerHudRow({ data, align }: { data: JokerHud; align?: "left" | "right" }) {
  return (
    <div className={`mt-1 flex flex-col gap-1 ${align === "right" ? "items-end" : "items-start"}`}>
      <div className="flex items-center gap-1">
        <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
          <span className={data.arsene ? "text-purple-300" : "text-red-300"}>反逆</span>
          {data.arsene ? "アルセーヌ" : `反逆 ${Math.round(data.gauge)}%`}
        </span>
        <span className="h-2 w-16 overflow-hidden rounded-full bg-black/30">
          <span className={`block h-full rounded-full transition-all ${data.arsene ? "bg-purple-500" : "bg-red-400"}`} style={{ width: `${Math.round(data.gauge)}%` }} />
        </span>
      </div>
      {data.arsene ? (
        <div className="flex items-center gap-1">
          <span className="inline-flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 text-[10px] leading-none font-bold text-white">
            残り {Math.ceil(data.arseneT / 60)}秒
          </span>
        </div>
      ) : null}
    </div>
  );
}
