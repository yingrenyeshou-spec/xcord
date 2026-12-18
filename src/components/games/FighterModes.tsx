"use client";
// 大型モード (S-2911-NEW289/299/300/293/292) の純ロジックと設定パネル。
// エンジン (fighterEngine.ts) は変更しない。試合の生成・進行は
// FighterGame.tsx 側が通常の createMatch / stepMatch で行い、ここは
// 「次の試合は誰と誰か」「勝ったらどう進むか」だけを決める。
// - NEW289 Stage Morph: 2ステージを時間で入れ替える (判定は FighterGame の
//   ループが fightTime で行い、stageId/platforms を差し替える)。
// - NEW299 Squad Strike (団体戦): 3v3/5v5 勝ち抜き。1人1ストック、
//   勝者はダメージを引き継いで残る。
// - NEW300 Tourney: 4人/8人シングルエリミネーション。CPU同士は自動判定。
// - NEW293 勝ち上がり乱闘 (Classic): 6戦、CPUレベルが上がっていく。
//   組み手 (Mob Smash): 1ストックの相手を何人倒せるか。ダメージ引継ぎ。
// - NEW292 FP: 育つCPU。localStorage に保存し、対戦/味方で参加する。
import type { ReactNode } from "react";
import { CHARACTER_LIST, getCharacter, type CharacterId } from "@/lib/fighterCharacters";
import { getStage } from "@/lib/fighterEngine";

/** V-2911-NEW335/336/337: ポートレート描画は FighterGame の既存 PortraitCanvas を借りる (新規画像・プリロード拡大なし)。 */
export type ModePortrait = (charId: CharacterId, size: number) => ReactNode;

export type BigMode = "off" | "squad" | "tourney" | "classic" | "mob" | "fp";

export const BIG_MODE_LABELS: { id: BigMode; label: string }[] = [
  { id: "off", label: "なし" },
  { id: "squad", label: "団体戦" },
  { id: "tourney", label: "トーナメント" },
  { id: "classic", label: "勝ち上がり乱闘" },
  { id: "mob", label: "組み手" },
  { id: "fp", label: "FP" },
];

/** CHARACTER_LIST 順で次のキャラ (団体戦/FPのキャラ切替ボタン用)。 */
export function nextCharId(cur: CharacterId): CharacterId {
  const i = CHARACTER_LIST.findIndex((c) => c.id === cur);
  return CHARACTER_LIST[(i + 1) % CHARACTER_LIST.length].id;
}

/** 先頭キャラから始めて重ならない列を作る (団体戦の初期チーム)。 */
export function defaultTeam(first: CharacterId, size: number, avoid: CharacterId[] = []): CharacterId[] {
  const out: CharacterId[] = [first];
  const start = CHARACTER_LIST.findIndex((c) => c.id === first);
  for (let k = 1; out.length < size && k <= CHARACTER_LIST.length; k++) {
    const c = CHARACTER_LIST[(start + k) % CHARACTER_LIST.length].id;
    if (!out.includes(c) && !avoid.includes(c)) out.push(c);
  }
  while (out.length < size) out.push(first);
  return out;
}

// ---- 団体戦 (Squad Strike) ----
/** S-2911-NEW302: 本家の3形式。tag=1試合連続で倒れたら次が即登場 /
 *  elimination=勝ち抜き (回復量設定可) / bestof=勝敗数 (全戦消化して勝ち数判定)。 */
export type SquadFormat = "tag" | "elimination" | "bestof";
export const SQUAD_FORMAT_LABELS: { id: SquadFormat; label: string }[] = [
  { id: "tag", label: "タッグ" },
  { id: "elimination", label: "勝ち抜き" },
  { id: "bestof", label: "勝敗数" },
];
export type SquadState = {
  a: CharacterId[]; b: CharacterId[];
  ai: number; bi: number; // 現在出ている選手の番号
  aDmg: number; bDmg: number; // 引継ぎダメージ%
  format: SquadFormat; heal: number; // 勝ち抜きの回復量 0-100 (10刻み)
  aWins: number; bWins: number; // 勝敗数形式の勝ち数
  done: boolean; champion: "a" | "b" | null;
};
export function newSquad(a: CharacterId[], b: CharacterId[], format: SquadFormat = "elimination", heal = 0): SquadState {
  return {
    a: [...a], b: [...b], ai: 0, bi: 0, aDmg: 0, bDmg: 0,
    format, heal: Math.max(0, Math.min(100, Math.round(heal / 10) * 10)),
    aWins: 0, bWins: 0, done: false, champion: null,
  };
}
/** チーム内重複を解消する (S-2911-NEW302: 本家は同一チーム内重複不可)。
 *  重複した枠は未使用キャラへ順送りする。 */
export function dedupeTeam(team: CharacterId[]): CharacterId[] {
  const used = new Set<CharacterId>();
  return team.map((c) => {
    let cur = c;
    while (used.has(cur)) cur = nextCharId(cur);
    used.add(cur);
    return cur;
  });
}
/** winner: 1=A側 / 2=B側 / null=引き分け (両者退場)。winnerDmg は勝者の残り%。
 *  tag は試合内で交代が済んでいるため、ここでは最終結果だけ記録する。 */
export function advanceSquad(s: SquadState, winner: 1 | 2 | null, winnerDmg: number): SquadState {
  const n = { ...s };
  if (s.format === "tag") {
    n.done = true;
    n.champion = winner === 1 ? "a" : winner === 2 ? "b" : null;
    n.ai = winner === 2 ? n.a.length : n.ai;
    n.bi = winner === 1 ? n.b.length : n.bi;
    return n;
  }
  if (s.format === "bestof") {
    if (winner === 1) n.aWins += 1;
    else if (winner === 2) n.bWins += 1;
    n.ai += 1; n.bi += 1; n.aDmg = 0; n.bDmg = 0;
    n.done = n.ai >= n.a.length || n.bi >= n.b.length;
    n.champion = n.done ? (n.aWins === n.bWins ? null : n.aWins > n.bWins ? "a" : "b") : null;
    return n;
  }
  const carry = Math.max(0, Math.min(300, Math.round(winnerDmg) - s.heal));
  if (winner === 1) { n.bi += 1; n.aDmg = carry; n.bDmg = 0; }
  else if (winner === 2) { n.ai += 1; n.bDmg = carry; n.aDmg = 0; }
  else { n.ai += 1; n.bi += 1; n.aDmg = 0; n.bDmg = 0; }
  const aOut = n.ai >= n.a.length;
  const bOut = n.bi >= n.b.length;
  n.done = aOut || bOut;
  n.champion = n.done ? (aOut && bOut ? null : aOut ? "b" : "a") : null;
  return n;
}

// ---- トーナメント (Tourney) ----
export type TourneyEntrant = { charId: CharacterId; name: string; isPlayer: boolean; level: number };
export type TourneyMatch = { a: number | null; b: number | null; winner: number | null };
export type TourneyState = { entrants: TourneyEntrant[]; matches: TourneyMatch[]; champion: number | null };
/** S-2911-NEW303: 4/8/16/32人 (本家最大32人)。シード順は標準の
 *  再帰配置 (1v32,16v17,…)。 */
export function tourneySeeds(n: number): number[] {
  let seeds = [0, 1];
  while (seeds.length < n) {
    const m = seeds.length * 2;
    seeds = seeds.flatMap((x) => [x, m - 1 - x]);
  }
  return seeds.slice(0, n);
}
export function newTourney(entrants: TourneyEntrant[]): TourneyState {
  const n = entrants.length;
  const seeds = tourneySeeds(n);
  const matches: TourneyMatch[] = [];
  for (let i = 0; i < n / 2; i++) matches.push({ a: seeds[i * 2], b: seeds[i * 2 + 1], winner: null });
  while (matches.length < n - 1) matches.push({ a: null, b: null, winner: null });
  return { entrants, matches, champion: null };
}
export function recordTourneyWinner(s: TourneyState, matchIdx: number, winnerEntrant: number): TourneyState {
  const matches = s.matches.map((m) => ({ ...m }));
  matches[matchIdx].winner = winnerEntrant;
  const n = s.entrants.length;
  const firstRound = n / 2;
  if (matchIdx === matches.length - 1) return { ...s, matches, champion: winnerEntrant };
  // 次ラウンドの試合番号: ラウンド内の位置を半分にして積む。
  let roundStart = 0;
  let roundSize = firstRound;
  while (matchIdx >= roundStart + roundSize) { roundStart += roundSize; roundSize = Math.max(1, roundSize / 2); }
  const posInRound = matchIdx - roundStart;
  const nextIdx = roundStart + roundSize + Math.floor(posInRound / 2);
  if (posInRound % 2 === 0) matches[nextIdx].a = winnerEntrant;
  else matches[nextIdx].b = winnerEntrant;
  return { ...s, matches, champion: null };
}
/** 次に戦う試合 (両者確定・未決着の先頭)。無ければ null。 */
export function nextTourneyMatch(s: TourneyState): number | null {
  const i = s.matches.findIndex((m) => m.a != null && m.b != null && m.winner == null);
  return i < 0 ? null : i;
}
/** CPU同士の自動判定。レベル差を勝率に寄せる。rng は 0..1。 */
export function simTourneyWinner(a: TourneyEntrant, b: TourneyEntrant, rng: number): number {
  const p = 0.5 + (a.level - b.level) * 0.09;
  return rng < Math.max(0.08, Math.min(0.92, p)) ? 0 : 1; // 0=a / 1=b
}
export function tourneyRoundLabel(s: TourneyState, matchIdx: number): string {
  // ラウンド内の試合数から名前を決める (32人でも正しく出る)。
  let start = 0;
  let size = s.entrants.length / 2;
  while (matchIdx >= start + size && size > 1) { start += size; size = Math.max(1, size / 2); }
  if (size === 1) return "決勝";
  if (size === 2) return "準決勝";
  if (size === 4) return "準々決勝";
  return `${size * 2}人戦`;
}

// ---- 勝ち上がり乱闘 (Classic) / 組み手 (Mob Smash) ----
export type ClassicRoundKind = "normal" | "team" | "giant" | "multi" | "metal" | "bonus" | "boss";
export type ClassicRound = { charId: CharacterId; level: number; stageId: string; boss?: boolean; bonus?: boolean; kind?: ClassicRoundKind };
/** S-2911-NEW315: 特殊戦の表示名。 */
export const CLASSIC_KIND_LABELS: Record<ClassicRoundKind, string> = {
  normal: "通常戦", team: "チーム戦", giant: "巨大戦", multi: "大乱闘", metal: "メタル戦", bonus: "ボーナス", boss: "ボス",
};
/** S-2911-NEW304: キャラ固定・ホンキ度 (開始0.0-5.0、最大9.9)・
 *  コンティニューでホンキ度-0.7 (本家ゴールド相当。チケットは未実装)。 */
export type ClassicState = {
  route: ClassicRound[]; idx: number; cleared: boolean; failed: boolean;
  charId: CharacterId; intensity: number; continues: number;
};
export const CLASSIC_LEVELS = [2, 3, 4, 5, 6, 8];
/** ホンキ度→CPUレベル (0.0でLv1、9.9でLv9 の線形近似。本家の正確な
 *  対応表は未確認のため近似と明記する)。 */
export function classicCpuLevel(intensity: number, roundIdx: number): number {
  return Math.max(1, Math.min(9, 1 + Math.round(intensity * 0.8) + Math.floor(roundIdx / 3)));
}
/** キャラごとに固定のルート (同じキャラなら毎回同じ相手・ステージ)。
 *  6戦＋ボーナス＋ボス。S-2911-NEW315: 6戦の中に特殊戦 (チーム戦・
 *  巨大戦・大乱闘・メタル戦) を固定配置する (本家のキャラ別ルート構成は
 *  未確認のため、種類と順序は近似)。ボーナスゲーム本体とボス
 *  (マスターハンド) は未実装のため代用のまま (暫定・保留)。 */
export function classicRoute(charId: CharacterId, stageOrder: string[]): ClassicRound[] {
  const ids = CHARACTER_LIST.map((c) => c.id).filter((id) => id !== charId);
  const seed = CHARACTER_LIST.findIndex((c) => c.id === charId);
  const kinds: ClassicRoundKind[] = ["normal", "team", "giant", "multi", "metal", "normal"];
  const route: ClassicRound[] = [];
  for (let i = 0; i < 6; i++) {
    route.push({
      charId: ids[(seed * 3 + i * 3) % ids.length],
      level: CLASSIC_LEVELS[i],
      stageId: stageOrder[(seed + i) % stageOrder.length],
      kind: kinds[i],
    });
  }
  route.push({ charId: ids[(seed * 3 + 1) % ids.length], level: 1, stageId: stageOrder[(seed + 6) % stageOrder.length], bonus: true, kind: "bonus" });
  route.push({ charId: charId === "ganondorf" ? "bowser" : "ganondorf", level: 9, stageId: "final", boss: true, kind: "boss" });
  return route;
}
export function newClassic(route: ClassicRound[], charId: CharacterId = "mario", intensity = 1.0): ClassicState {
  return {
    route, idx: 0, cleared: false, failed: false, charId,
    intensity: Math.max(0, Math.min(5, Math.round(intensity * 10) / 10)), continues: 0,
  };
}
/** wonDamage は勝った時の自分の% (ホンキ度上昇量の目安。本家の正確な
 *  上昇式は未確認のため、無傷に近いほど大きく上がる近似)。 */
export function advanceClassic(s: ClassicState, won: boolean, wonDamage = 100): ClassicState {
  // S-2911-NEW322: ボーナス戦は本編と別枠。敗北しても失敗・コンティニュー
  // (ホンキ度-0.7) にはせず、そのまま次の戦へ進む (ホンキ度も変えない)。
  if (!won && s.route[s.idx]?.bonus) {
    const idx = s.idx + 1;
    return { ...s, idx, failed: false, cleared: idx >= s.route.length };
  }
  if (!won) return { ...s, failed: true };
  const idx = s.idx + 1;
  const gain = s.route[s.idx]?.bonus ? 0.1 : wonDamage <= 0 ? 0.5 : wonDamage < 50 ? 0.4 : 0.3;
  return {
    ...s, idx, failed: false, cleared: idx >= s.route.length,
    intensity: Math.min(9.9, Math.round((s.intensity + gain) * 10) / 10),
  };
}
/** コンティニュー (本家ゴールド): ホンキ度-0.7 で同じ戦から再開。 */
export function continueClassic(s: ClassicState): ClassicState {
  return {
    ...s, failed: false, continues: s.continues + 1,
    intensity: Math.max(0, Math.round((s.intensity - 0.7) * 10) / 10),
  };
}
/** S-2911-NEW305: 本家の3種。century=100人 (タイム記録) /
 *  allstar=全ファイター順・ループ / cruel=高AI・高火力。戦場固定。 */
export type MobType = "century" | "allstar" | "cruel";
export const MOB_TYPE_LABELS: { id: MobType; label: string }[] = [
  { id: "century", label: "100人組み手" },
  { id: "allstar", label: "オールスター組み手" },
  { id: "cruel", label: "クルエル組み手" },
];
export type MobState = { type: MobType; kos: number; dmg: number; done: boolean; best: number; timeSec: number; bestTimeSec: number };
export function mobLevel(kos: number, type: MobType = "century"): number {
  if (type === "cruel") return 9;
  if (type === "allstar") return Math.min(6, 3 + Math.floor(kos / 10));
  return Math.min(9, 2 + Math.floor(kos / 12));
}
/** 次に出る敵キャラ。allstar はロースター順にループ、他は順送り。 */
export function mobEnemyChar(kos: number, offset: number): CharacterId {
  return CHARACTER_LIST[(kos + offset) % CHARACTER_LIST.length].id;
}
const MOB_BEST_KEY = "xcord-fighter-mob-best";
export function loadMobBest(type: MobType = "century"): number {
  try { return Math.max(0, Math.floor(Number(localStorage.getItem(`${MOB_BEST_KEY}-${type}`)) || 0)); } catch { return 0; }
}
export function saveMobBest(v: number, type: MobType = "century"): void {
  try { localStorage.setItem(`${MOB_BEST_KEY}-${type}`, String(v)); } catch { /* ignore */ }
}
export function loadMobBestTime(): number {
  try { return Math.max(0, Number(localStorage.getItem(`${MOB_BEST_KEY}-century-time`)) || 0); } catch { return 0; }
}
export function saveMobBestTime(v: number): void {
  try { localStorage.setItem(`${MOB_BEST_KEY}-century-time`, String(Math.round(v * 10) / 10)); } catch { /* ignore */ }
}

// ---- FP (amiibo 相当) ----
/** S-2911-NEW306: FPはキャラごとに紐づく (本家amiibo相当)。キャラを
 *  変えるとそのキャラのFPに切り替わり、レベルは移行しない。
 *  learn は相手の戦い方の記録 (与/被ダメージ比から性格を推定する最小版。
 *  本家の行動模倣そのものは未実装)。 */
export type FpProfile = {
  name: string; charId: CharacterId; level: number; exp: number; wins: number; losses: number;
  learnOn: boolean; learnDealt: number; learnTaken: number;
};
const FP_KEY = "xcord-fighter-fp";
const FP_MAP_KEY = "xcord-fighter-fp-map";
export const FP_MAX_LEVEL = 50;
function normalizeFp(p: Partial<FpProfile>, charId: CharacterId): FpProfile {
  return {
    name: typeof p.name === "string" && p.name.trim() ? p.name.slice(0, 12) : "FP",
    charId,
    level: Math.max(1, Math.min(FP_MAX_LEVEL, Math.floor(p.level ?? 1))),
    exp: Math.max(0, Math.floor(p.exp ?? 0)),
    wins: Math.max(0, Math.floor(p.wins ?? 0)),
    losses: Math.max(0, Math.floor(p.losses ?? 0)),
    learnOn: p.learnOn !== false,
    learnDealt: Math.max(0, Math.floor(p.learnDealt ?? 0)),
    learnTaken: Math.max(0, Math.floor(p.learnTaken ?? 0)),
  };
}
function loadFpMap(): Partial<Record<CharacterId, FpProfile>> {
  try {
    const raw = localStorage.getItem(FP_MAP_KEY);
    if (raw) return JSON.parse(raw) as Partial<Record<CharacterId, FpProfile>>;
    // 旧形式 (1体のみ) から移行する。
    const old = localStorage.getItem(FP_KEY);
    if (old) {
      const p = JSON.parse(old) as Partial<FpProfile>;
      const charId = CHARACTER_LIST.some((c) => c.id === p.charId) ? (p.charId as CharacterId) : "mario";
      return { [charId]: normalizeFp(p, charId) };
    }
  } catch { /* ignore */ }
  return {};
}
export function loadFp(charId: CharacterId = "mario"): FpProfile {
  const map = loadFpMap();
  const found = map[charId];
  return found ? normalizeFp(found, charId) : normalizeFp({}, charId);
}
export function saveFp(p: FpProfile): void {
  try {
    const map = loadFpMap();
    map[p.charId] = p;
    localStorage.setItem(FP_MAP_KEY, JSON.stringify(map));
  } catch { /* ignore */ }
}
/** 与ダメージ倍率 (Lv1 0.9倍→Lv50 1.3倍、線形。本家 R-NEW1515)。 */
export function fpAtkMult(level: number): number {
  return 0.9 + (Math.max(1, Math.min(FP_MAX_LEVEL, level)) - 1) / (FP_MAX_LEVEL - 1) * 0.4;
}
/** 被ダメージ倍率 (Lv1 1.11倍→Lv50 0.77倍、線形)。 */
export function fpDefMult(level: number): number {
  return 1.11 - (Math.max(1, Math.min(FP_MAX_LEVEL, level)) - 1) / (FP_MAX_LEVEL - 1) * 0.34;
}
/** 学習記録から性格表示 (最小版)。 */
export function fpStyleLabel(p: FpProfile): string {
  if (!p.learnOn) return "学習オフ";
  const total = p.learnDealt + p.learnTaken;
  if (total < 100) return "学習中";
  const ratio = p.learnDealt / total;
  return ratio > 0.6 ? "攻撃的" : ratio < 0.4 ? "守備的" : "バランス型";
}
export function fpExpToNext(level: number): number { return level * 10; }
export function fpCpuLevel(level: number): number {
  return Math.max(1, Math.min(9, 1 + Math.floor((level - 1) / 6)));
}
/** 経験値を加算してレベルアップを反映した新しいプロフィールを返す。
 *  dealt/taken は学習記録 (学習オンのときだけ積む)。 */
export function gainFpExp(p: FpProfile, gain: number, won: boolean, dealt = 0, taken = 0): FpProfile {
  let { level, exp } = p;
  exp += gain;
  while (level < FP_MAX_LEVEL && exp >= fpExpToNext(level)) { exp -= fpExpToNext(level); level += 1; }
  if (level >= FP_MAX_LEVEL) exp = 0;
  return {
    ...p, level, exp, wins: p.wins + (won ? 1 : 0), losses: p.losses + (won ? 0 : 1),
    learnDealt: p.learnDealt + (p.learnOn ? Math.max(0, Math.round(dealt)) : 0),
    learnTaken: p.learnTaken + (p.learnOn ? Math.max(0, Math.round(taken)) : 0),
  };
}

// ---- Stage Morph ----
export type MorphState = { a: string; b: string; interval: number; nextAt: number; current: string };
export function morphDue(m: MorphState, fightTime: number): boolean {
  return fightTime >= m.nextAt;
}
export function advanceMorph(m: MorphState, fightTime: number): MorphState {
  return { ...m, current: m.current === m.a ? m.b : m.a, nextAt: fightTime + m.interval };
}

// ---- 設定パネル (ルールステップ内) ----
const btn = (on: boolean) =>
  `px-2.5 py-1 rounded-full font-bold transition active:scale-95 ${on ? "bg-white text-slate-900 ring-2 ring-amber-300" : "bg-white/10 text-white hover:bg-white/20"}`;
const chip = "rounded-full bg-white/10 px-2.5 py-1 text-sm font-bold text-white hover:bg-white/20 active:scale-95";

export function BigModePanel(props: {
  bigMode: BigMode;
  onBigMode: (m: BigMode) => void;
  squadSize: number; onSquadSize: (n: number) => void;
  squadFormat: SquadFormat; onSquadFormat: (f: SquadFormat) => void;
  squadHeal: number; onSquadHeal: (n: number) => void;
  squadA: CharacterId[]; squadB: CharacterId[];
  onSquadChar: (side: "a" | "b", idx: number) => void;
  tourneySize: number; onTourneySize: (n: number) => void;
  tourneyStocks: number; onTourneyStocks: (n: number) => void;
  /** S-2911-NEW325: CPUレベル。0=おまかせ (3〜6循環)、1〜9=全CPU固定。 */
  tourneyCpuLevel: number; onTourneyCpuLevel: (n: number) => void;
  classicIntensity: number; onClassicIntensity: (n: number) => void;
  mobType: MobType; onMobType: (t: MobType) => void;
  mobBest: number; mobBestTime: number;
  fp: FpProfile; fpRole: "opponent" | "ally";
  onFpRole: (r: "opponent" | "ally") => void;
  onFpChar: () => void;
  onFpName: (name: string) => void;
  onFpLearn: (on: boolean) => void;
  renderPortrait?: ModePortrait;
}) {
  const { bigMode } = props;
  return (
    <div className="space-y-2 rounded-2xl bg-white/5 p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-bold text-white">スペシャル／1人用</span>
        {BIG_MODE_LABELS.map((m) => (
          <button key={m.id} type="button" aria-pressed={bigMode === m.id} onClick={() => props.onBigMode(m.id)} className={btn(bigMode === m.id)}>
            {m.label}
          </button>
        ))}
      </div>
      {bigMode === "squad" && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {[3, 5].map((n) => (
              <button key={n} type="button" aria-pressed={props.squadSize === n} onClick={() => props.onSquadSize(n)} className={btn(props.squadSize === n)}>
                {n} vs {n}
              </button>
            ))}
            {SQUAD_FORMAT_LABELS.map((f) => (
              <button key={f.id} type="button" aria-pressed={props.squadFormat === f.id} onClick={() => props.onSquadFormat(f.id)} className={btn(props.squadFormat === f.id)}>
                {f.label}
              </button>
            ))}
            {props.squadFormat === "elimination" && (
              <>
                <span className="text-sm font-bold text-white">回復量</span>
                {[0, 30, 50, 100].map((n) => (
                  <button key={n} type="button" aria-pressed={props.squadHeal === n} onClick={() => props.onSquadHeal(n)} className={btn(props.squadHeal === n)}>
                    {n}%
                  </button>
                ))}
              </>
            )}
          </div>
          {(["a", "b"] as const).map((side) => (
            <div key={side} className="flex flex-wrap items-center gap-1.5">
              <span className={`text-sm font-black ${side === "a" ? "text-red-300" : "text-sky-300"}`}>{side === "a" ? "赤チーム" : "青チーム"}</span>
              {(side === "a" ? props.squadA : props.squadB).slice(0, props.squadSize).map((c, i) => (
                <button key={i} type="button" onClick={() => props.onSquadChar(side, i)} className={`${chip} inline-flex items-center gap-1.5 ${i === 0 ? "ring-2 ring-amber-300" : ""}`} aria-label={`${side === "a" ? "赤" : "青"}チーム${i + 1}人目を変更`}>
                  {props.renderPortrait?.(c, 28)}
                  <span>{i + 1}. {getCharacter(c).name}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      {bigMode === "tourney" && (
        <div className="flex flex-wrap items-center gap-1.5">
          {[4, 8, 16, 32].map((n) => (
            <button key={n} type="button" aria-pressed={props.tourneySize === n} onClick={() => props.onTourneySize(n)} className={btn(props.tourneySize === n)}>
              {n}人
            </button>
          ))}
          <span className="text-sm font-bold text-white">ストック</span>
          {[1, 2, 3].map((n) => (
            <button key={n} type="button" aria-pressed={props.tourneyStocks === n} onClick={() => props.onTourneyStocks(n)} className={btn(props.tourneyStocks === n)}>
              {n}
            </button>
          ))}
          <span className="text-sm font-bold text-white">CPUレベル</span>
          <button type="button" aria-pressed={props.tourneyCpuLevel === 0} onClick={() => props.onTourneyCpuLevel(0)} className={btn(props.tourneyCpuLevel === 0)}>
            おまかせ
          </button>
          {[1, 3, 5, 7, 9].map((n) => (
            <button key={n} type="button" aria-pressed={props.tourneyCpuLevel === n} onClick={() => props.onTourneyCpuLevel(n)} className={btn(props.tourneyCpuLevel === n)}>
              Lv.{n}
            </button>
          ))}
          <button type="button" aria-label="CPUレベルを下げる" disabled={props.tourneyCpuLevel <= 1} onClick={() => props.onTourneyCpuLevel(Math.max(1, props.tourneyCpuLevel - 1))} className={`${btn(false)} disabled:opacity-40`}>－</button>
          <span className="text-sm font-black text-white">{props.tourneyCpuLevel === 0 ? "Lv.3〜6" : `Lv.${props.tourneyCpuLevel}`}</span>
          <button type="button" aria-label="CPUレベルを上げる" disabled={props.tourneyCpuLevel >= 9} onClick={() => props.onTourneyCpuLevel(props.tourneyCpuLevel === 0 ? 1 : Math.min(9, props.tourneyCpuLevel + 1))} className={`${btn(false)} disabled:opacity-40`}>＋</button>
        </div>
      )}
      {bigMode === "classic" && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm font-bold text-white">ホンキ度</span>
          {/* S-2911-NEW324: 開始値は 0.0〜5.0 を 0.1 刻みで設定できる。 */}
          <button type="button" aria-label="ホンキ度を0.1下げる" disabled={props.classicIntensity <= 0} onClick={() => props.onClassicIntensity(Math.max(0, Math.round((props.classicIntensity - 0.1) * 10) / 10))} className={`${btn(false)} disabled:opacity-40`}>－</button>
          <span className="min-w-10 text-center text-base font-black text-amber-300">{props.classicIntensity.toFixed(1)}</span>
          <button type="button" aria-label="ホンキ度を0.1上げる" disabled={props.classicIntensity >= 5} onClick={() => props.onClassicIntensity(Math.min(5, Math.round((props.classicIntensity + 0.1) * 10) / 10))} className={`${btn(false)} disabled:opacity-40`}>＋</button>
          <input
            type="range" min={0} max={5} step={0.1} value={props.classicIntensity}
            aria-label="ホンキ度開始値"
            onChange={(e) => props.onClassicIntensity(Math.round(Number(e.target.value) * 10) / 10)}
            className="w-36 accent-amber-400"
          />
          {[0, 1, 2, 3, 4, 5].map((n) => (
            <button key={n} type="button" aria-pressed={props.classicIntensity === n} onClick={() => props.onClassicIntensity(n)} className={btn(props.classicIntensity === n)}>
              {n.toFixed(1)}
            </button>
          ))}
        </div>
      )}
      {bigMode === "mob" && (
        <div className="flex flex-wrap items-center gap-1.5">
          {MOB_TYPE_LABELS.map((t) => (
            <button key={t.id} type="button" aria-pressed={props.mobType === t.id} onClick={() => props.onMobType(t.id)} className={btn(props.mobType === t.id)}>
              {t.label}
            </button>
          ))}
          {props.mobBest > 0 && <span className="text-sm font-bold text-white">最高 {props.mobBest}人</span>}
          {props.mobType === "century" && props.mobBestTime > 0 && (
            <span className="text-sm font-bold text-white">最速 {Math.floor(props.mobBestTime / 60)}:{String(Math.floor(props.mobBestTime % 60)).padStart(2, "0")}</span>
          )}
        </div>
      )}
      {bigMode === "fp" && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" onClick={props.onFpChar} className={`${chip} inline-flex items-center gap-1.5`} aria-label="FPのファイターを変更">
              {props.renderPortrait?.(props.fp.charId, 28)}
              <span>{getCharacter(props.fp.charId).name}</span>
            </button>
            <input
              value={props.fp.name}
              maxLength={12}
              onChange={(e) => props.onFpName(e.target.value)}
              aria-label="FPの名前"
              className="w-28 rounded-full bg-white/10 px-3 py-1 text-sm font-bold text-white outline-none ring-1 ring-white/20 focus:ring-amber-300"
            />
            <span className="text-sm font-black text-amber-300">Lv.{props.fp.level}</span>
            <span className="text-sm font-bold text-white/85">
              {props.fp.level >= FP_MAX_LEVEL ? "MAX" : `あと${fpExpToNext(props.fp.level) - props.fp.exp}`}
            </span>
            <span className="text-sm font-bold text-white/85">{props.fp.wins}勝 {props.fp.losses}敗</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" aria-pressed={props.fpRole === "opponent"} onClick={() => props.onFpRole("opponent")} className={btn(props.fpRole === "opponent")}>FPと対戦</button>
            <button type="button" aria-pressed={props.fpRole === "ally"} onClick={() => props.onFpRole("ally")} className={btn(props.fpRole === "ally")}>FPとチーム</button>
            <button type="button" aria-pressed={props.fp.learnOn} onClick={() => props.onFpLearn(!props.fp.learnOn)} className={btn(props.fp.learnOn)}>学習{props.fp.learnOn ? "オン" : "オフ"}</button>
            <span className="text-sm font-bold text-white/85">{fpStyleLabel(props.fp)}</span>
          </div>
        </div>
      )}
    </div>
  );
}

/** 進行状況の1行表示 (セレクト画面・結果画面共通)。 */
export function bigModeStatusText(args: {
  bigMode: BigMode;
  squad: SquadState | null;
  tourney: TourneyState | null;
  classic: ClassicState | null;
  mob: MobState | null;
  fp: FpProfile;
}): string | null {
  const { bigMode } = args;
  if (bigMode === "squad" && args.squad) {
    const s = args.squad;
    if (s.done) return s.champion ? `団体戦：${s.champion === "a" ? "赤チーム" : "青チーム"}の勝ち！` : "団体戦：引き分け";
    if (s.format === "bestof") return `団体戦（勝敗数）赤 ${s.aWins}勝 ／ 青 ${s.bWins}勝　${s.ai + 1}/${s.a.length}戦目`;
    return `団体戦 ${s.a.length}vs${s.b.length}　赤 残り${s.a.length - s.ai}人 ／ 青 残り${s.b.length - s.bi}人`;
  }
  if (bigMode === "tourney" && args.tourney) {
    const t = args.tourney;
    if (t.champion != null) return `トーナメント優勝：${t.entrants[t.champion].name}（${getCharacter(t.entrants[t.champion].charId).name}）`;
    const idx = nextTourneyMatch(t);
    if (idx == null) return "トーナメント";
    const m = t.matches[idx];
    const ea = t.entrants[m.a as number];
    const eb = t.entrants[m.b as number];
    return `トーナメント ${tourneyRoundLabel(t, idx)}：${ea.name} vs ${eb.name}`;
  }
  if (bigMode === "classic" && args.classic) {
    const c = args.classic;
    if (c.cleared) return "勝ち上がり乱闘 クリア！"; // V-2911-NEW337: DESIGN.md 準拠で絵文字を除去
    const r = c.route[Math.min(c.idx, c.route.length - 1)];
    const kind = r.boss ? "ボス戦" : r.bonus ? "ボーナス" : `${c.idx + 1}/${c.route.length}戦目${r.kind && r.kind !== "normal" ? `・${CLASSIC_KIND_LABELS[r.kind]}` : ""}`;
    return `勝ち上がり乱闘 ${kind}：vs ${getCharacter(r.charId).name}　ホンキ度 ${c.intensity.toFixed(1)}${c.failed ? "（コンティニューでホンキ度-0.7）" : ""}`;
  }
  if (bigMode === "mob" && args.mob) {
    const m = args.mob;
    const label = MOB_TYPE_LABELS.find((t) => t.id === m.type)?.label ?? "組み手";
    if (m.done && m.type === "century" && m.kos >= 100) return `${label}：クリア ${Math.floor(m.timeSec / 60)}:${String(Math.floor(m.timeSec % 60)).padStart(2, "0")}`;
    return m.done ? `${label}：${m.kos}人（最高${m.best}人）` : `${label}：${m.kos}人撃破中`;
  }
  if (bigMode === "fp") {
    return `FP ${args.fp.name}（${getCharacter(args.fp.charId).name}）Lv.${args.fp.level}`;
  }
  return null;
}

/** V-2911-NEW337: 試合中HUD用の短い進行表示。 */
export function bigModeHudText(args: {
  bigMode: BigMode;
  squad: SquadState | null;
  tourney: TourneyState | null;
  classic: ClassicState | null;
  mob: MobState | null;
  fp: FpProfile;
}): string | null {
  const { bigMode } = args;
  if (bigMode === "tourney" && args.tourney) {
    const t = args.tourney;
    if (t.champion != null) return `優勝 ${t.entrants[t.champion].name}`;
    const idx = nextTourneyMatch(t);
    return idx == null ? "トーナメント" : tourneyRoundLabel(t, idx);
  }
  if (bigMode === "classic" && args.classic) {
    const c = args.classic;
    return c.cleared ? "クリア" : `${Math.min(c.idx + 1, c.route.length)}/${c.route.length}戦目 ホンキ度${c.intensity.toFixed(1)}`;
  }
  if (bigMode === "mob" && args.mob) return `${args.mob.kos}人撃破`;
  if (bigMode === "fp") return `FP ${args.fp.name} Lv.${args.fp.level}`;
  return null; // 団体戦はポートレート列 (SquadHud) で示す
}

/** V-2911-NEW335: 団体戦の残りメンバー列。現在=金リング、次=白リング＋「次」、引き継ぎ%付き。 */
export function SquadHud({ squad, renderPortrait }: { squad: SquadState; renderPortrait?: ModePortrait }) {
  const side = (team: CharacterId[], cur: number, dmg: number, label: string, color: string) => (
    <div className="flex items-center gap-1.5" aria-label={`${label} 残り${Math.max(0, team.length - cur)}人`}>
      <span className={`text-xs font-black ${color}`}>{label}</span>
      {team.slice(cur).map((c, k) => (
        <span key={`${cur + k}-${c}`} className="relative inline-flex" title={getCharacter(c).name}>
          <span className={`inline-flex rounded-full ${k === 0 ? "ring-2 ring-amber-300" : k === 1 ? "ring-2 ring-white/80" : "opacity-75"}`}>
            {renderPortrait?.(c, k === 0 ? 36 : 28)}
          </span>
          {k === 1 && <span className="absolute -bottom-1 -right-1 rounded-full bg-white px-1 text-[9px] font-black leading-tight text-slate-900">次</span>}
          {k === 0 && dmg > 0 && <span className="absolute -bottom-1 -right-2 rounded-full bg-red-600 px-1 text-[9px] font-black leading-tight text-white">{dmg}%</span>}
        </span>
      ))}
      {cur >= team.length && <span className="text-xs font-bold text-white/60">全滅</span>}
    </div>
  );
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 rounded-2xl bg-slate-900/80 px-3 py-1.5 ring-1 ring-white/15">
      {side(squad.a, squad.ai, squad.aDmg, "赤", "text-red-300")}
      <span className="text-xs font-black text-white/60">vs</span>
      {side(squad.b, squad.bi, squad.bDmg, "青", "text-sky-300")}
    </div>
  );
}

/** V-2911-NEW337: 勝ち上がり乱闘のルート全体 (済み/現在/残り)。セレクト・結果用。 */
export function ClassicRoute({ classic, renderPortrait }: { classic: ClassicState; renderPortrait?: ModePortrait }) {
  return (
    <div className="flex flex-wrap items-stretch justify-center gap-1.5" aria-label="勝ち上がり乱闘ルート">
      {classic.route.map((r, i) => {
        const done = classic.cleared || i < classic.idx;
        const cur = !classic.cleared && i === classic.idx;
        return (
          <div key={i} className="flex items-center gap-1.5">
            {i > 0 && <span aria-hidden className="h-px w-3 bg-white/30" />}
            <div className={`flex flex-col items-center gap-0.5 rounded-xl px-2 py-1.5 ${cur ? "bg-white/10 ring-2 ring-amber-300" : "bg-white/5"} ${done ? "opacity-40" : ""}`}>
              {renderPortrait?.(r.charId, 36)}
              <span className="text-xs font-black text-white">{getCharacter(r.charId).name} Lv.{r.level}</span>
              <span className="text-[11px] font-bold text-white/70">{getStage(r.stageId).name}</span>
              <span className={`text-[10px] font-black ${cur ? "text-amber-300" : "text-white/60"}`}>{done ? "済み" : r.boss ? "ボス" : r.bonus ? "ボーナス" : r.kind && r.kind !== "normal" ? CLASSIC_KIND_LABELS[r.kind] : `${i + 1}戦目`}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** V-2911-NEW335/337: 試合中HUDの進行表示 (団体戦はポートレート列、他は短いチップ)。 */
export function BigModeHud(props: {
  bigMode: BigMode;
  squad: SquadState | null;
  tourney: TourneyState | null;
  classic: ClassicState | null;
  mob: MobState | null;
  fp: FpProfile;
  renderPortrait?: ModePortrait;
}) {
  if (props.bigMode === "squad" && props.squad) {
    return <SquadHud squad={props.squad} renderPortrait={props.renderPortrait} />;
  }
  const text = bigModeHudText(props);
  if (!text) return null;
  return (
    <div className="flex justify-center">
      <span className="rounded-full bg-slate-900/80 px-3 py-1 text-sm font-black text-amber-300 ring-1 ring-white/15">{text}</span>
    </div>
  );
}

/** V-2911-NEW336: トーナメント表 (ラウンド列＋接続線＋ポートレート＋優勝者)。敗者は薄く、自動判定の勝者にも「勝」表示。 */
export function TourneyBracket({ tourney, renderPortrait }: { tourney: TourneyState; renderPortrait?: ModePortrait }) {
  const t = tourney;
  const rounds: { label: string; start: number; size: number }[] = [];
  {
    let start = 0;
    let size = t.entrants.length / 2;
    while (size >= 1) {
      rounds.push({ label: size === 1 ? "決勝" : size === 2 ? "準決勝" : size === 4 ? "準々決勝" : `${size * 2}人戦`, start, size });
      start += size;
      size = Math.floor(size / 2);
    }
  }
  const entrantRow = (idx: number | null, winner: number | null) => {
    const e = idx != null ? t.entrants[idx] : null;
    const won = winner != null && idx === winner;
    const lost = winner != null && idx != null && idx !== winner;
    return (
      <div className={`flex items-center gap-1.5 rounded-lg px-1.5 py-1 ${won ? "bg-amber-400/20" : ""} ${lost ? "opacity-40" : ""}`}>
        {e ? renderPortrait?.(e.charId, 28) : <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-white/10 text-xs font-black text-white/60">？</span>}
        <span className="min-w-0 flex-1 text-left">
          <span className={`block truncate text-xs font-black ${won ? "text-amber-300" : "text-white"}`}>{e ? e.name : "未定"}</span>
          <span className="block truncate text-[11px] font-bold text-white/70">{e ? getCharacter(e.charId).name : ""}</span>
        </span>
        {won && <span className="rounded-full bg-amber-400 px-1.5 text-[10px] font-black leading-tight text-slate-900">勝</span>}
      </div>
    );
  };
  const champ = t.champion != null ? t.entrants[t.champion] : null;
  return (
    <div className="space-y-2">
      {champ && (
        <div className="flex items-center justify-center gap-2">
          {renderPortrait?.(champ.charId, 44)}
          <span className="text-base font-black text-amber-300">優勝 {champ.name}（{getCharacter(champ.charId).name}）</span>
        </div>
      )}
      <div className="flex items-stretch justify-center gap-4 overflow-x-auto pb-1">
        {rounds.map((round, ri) => (
          <div key={round.label} className="flex shrink-0 flex-col justify-around gap-2">
            <div className="text-center text-xs font-black text-white/70">{round.label}</div>
            {Array.from({ length: round.size }, (_, k) => {
              const i = round.start + k;
              const m = t.matches[i];
              return (
                <div key={i} className="relative w-36 rounded-xl bg-white/5 p-1 ring-1 ring-white/10">
                  {entrantRow(m.a, m.winner)}
                  <div className="mx-1 border-t border-white/10" />
                  {entrantRow(m.b, m.winner)}
                  {ri < rounds.length - 1 && <span aria-hidden className="absolute -right-4 top-1/2 h-px w-4 bg-white/30" />}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
