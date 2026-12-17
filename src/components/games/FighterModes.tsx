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
export type SquadState = {
  a: CharacterId[]; b: CharacterId[];
  ai: number; bi: number; // 現在出ている選手の番号
  aDmg: number; bDmg: number; // 引継ぎダメージ%
  done: boolean; champion: "a" | "b" | null;
};
export function newSquad(a: CharacterId[], b: CharacterId[]): SquadState {
  return { a: [...a], b: [...b], ai: 0, bi: 0, aDmg: 0, bDmg: 0, done: false, champion: null };
}
/** winner: 1=A側 / 2=B側 / null=引き分け (両者退場)。winnerDmg は勝者の残り%。 */
export function advanceSquad(s: SquadState, winner: 1 | 2 | null, winnerDmg: number): SquadState {
  const n = { ...s };
  if (winner === 1) { n.bi += 1; n.aDmg = Math.max(0, Math.min(300, Math.round(winnerDmg))); n.bDmg = 0; }
  else if (winner === 2) { n.ai += 1; n.bDmg = Math.max(0, Math.min(300, Math.round(winnerDmg))); n.aDmg = 0; }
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
/** 4人/8人。シード順は 1v8,4v5,2v7,3v6 (8人) / 1v4,2v3 (4人)。 */
export function newTourney(entrants: TourneyEntrant[]): TourneyState {
  const n = entrants.length;
  const seeds = n === 8 ? [0, 7, 3, 4, 1, 6, 2, 5] : [0, 3, 1, 2];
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
  const remain = s.matches.length - matchIdx;
  if (remain === 1) return "決勝";
  if (remain <= 3) return "準決勝";
  return "1回戦";
}

// ---- 勝ち上がり乱闘 (Classic) / 組み手 (Mob Smash) ----
export type ClassicRound = { charId: CharacterId; level: number; stageId: string };
export type ClassicState = { route: ClassicRound[]; idx: number; cleared: boolean; failed: boolean };
export const CLASSIC_LEVELS = [2, 3, 4, 5, 6, 8];
export function newClassic(route: ClassicRound[]): ClassicState {
  return { route, idx: 0, cleared: false, failed: false };
}
export function advanceClassic(s: ClassicState, won: boolean): ClassicState {
  if (!won) return { ...s, failed: true };
  const idx = s.idx + 1;
  return { ...s, idx, failed: false, cleared: idx >= s.route.length };
}
export type MobState = { kos: number; dmg: number; done: boolean; best: number };
export function mobLevel(kos: number): number {
  return Math.min(9, 2 + Math.floor(kos / 5));
}
const MOB_BEST_KEY = "xcord-fighter-mob-best";
export function loadMobBest(): number {
  try { return Math.max(0, Math.floor(Number(localStorage.getItem(MOB_BEST_KEY)) || 0)); } catch { return 0; }
}
export function saveMobBest(v: number): void {
  try { localStorage.setItem(MOB_BEST_KEY, String(v)); } catch { /* ignore */ }
}

// ---- FP (amiibo 相当) ----
export type FpProfile = { name: string; charId: CharacterId; level: number; exp: number; wins: number; losses: number };
const FP_KEY = "xcord-fighter-fp";
export const FP_MAX_LEVEL = 50;
export function loadFp(): FpProfile {
  const def: FpProfile = { name: "FP", charId: "mario", level: 1, exp: 0, wins: 0, losses: 0 };
  try {
    const raw = localStorage.getItem(FP_KEY);
    if (!raw) return def;
    const p = JSON.parse(raw) as Partial<FpProfile>;
    const charId = CHARACTER_LIST.some((c) => c.id === p.charId) ? (p.charId as CharacterId) : def.charId;
    return {
      name: typeof p.name === "string" && p.name.trim() ? p.name.slice(0, 12) : def.name,
      charId,
      level: Math.max(1, Math.min(FP_MAX_LEVEL, Math.floor(p.level ?? 1))),
      exp: Math.max(0, Math.floor(p.exp ?? 0)),
      wins: Math.max(0, Math.floor(p.wins ?? 0)),
      losses: Math.max(0, Math.floor(p.losses ?? 0)),
    };
  } catch { return def; }
}
export function saveFp(p: FpProfile): void {
  try { localStorage.setItem(FP_KEY, JSON.stringify(p)); } catch { /* ignore */ }
}
export function fpExpToNext(level: number): number { return level * 10; }
export function fpCpuLevel(level: number): number {
  return Math.max(1, Math.min(9, 1 + Math.floor((level - 1) / 6)));
}
/** 経験値を加算してレベルアップを反映した新しいプロフィールを返す。 */
export function gainFpExp(p: FpProfile, gain: number, won: boolean): FpProfile {
  let { level, exp } = p;
  exp += gain;
  while (level < FP_MAX_LEVEL && exp >= fpExpToNext(level)) { exp -= fpExpToNext(level); level += 1; }
  if (level >= FP_MAX_LEVEL) exp = 0;
  return { ...p, level, exp, wins: p.wins + (won ? 1 : 0), losses: p.losses + (won ? 0 : 1) };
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
  squadA: CharacterId[]; squadB: CharacterId[];
  onSquadChar: (side: "a" | "b", idx: number) => void;
  tourneySize: number; onTourneySize: (n: number) => void;
  mobBest: number;
  fp: FpProfile; fpRole: "opponent" | "ally";
  onFpRole: (r: "opponent" | "ally") => void;
  onFpChar: () => void;
  onFpName: (name: string) => void;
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
          {[4, 8].map((n) => (
            <button key={n} type="button" aria-pressed={props.tourneySize === n} onClick={() => props.onTourneySize(n)} className={btn(props.tourneySize === n)}>
              {n}人
            </button>
          ))}
        </div>
      )}
      {bigMode === "mob" && props.mobBest > 0 && (
        <div className="text-sm font-bold text-white">最高 {props.mobBest}人</div>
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
    return `勝ち上がり乱闘 ${c.idx + 1}/${c.route.length}戦目：vs ${getCharacter(r.charId).name} Lv.${r.level}${c.failed ? "（もう一度）" : ""}`;
  }
  if (bigMode === "mob" && args.mob) {
    const m = args.mob;
    return m.done ? `組み手：${m.kos}人（最高${m.best}人）` : `組み手：${m.kos}人撃破中`;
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
    return c.cleared ? "クリア" : `${Math.min(c.idx + 1, c.route.length)}/${c.route.length}戦目`;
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
              <span className={`text-[10px] font-black ${cur ? "text-amber-300" : "text-white/60"}`}>{done ? "済み" : cur ? `${i + 1}戦目` : `${i + 1}戦目`}</span>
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
      rounds.push({ label: size === 1 ? "決勝" : size === 2 ? "準決勝" : "1回戦", start, size });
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
