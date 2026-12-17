"use client";
// FighterGame.tsx / FighterOnline.tsx 共通 UI 部品 (2026-12-17 共通化 第1段階)。
// 両ファイルにバイト同一 (MoveList は注記文字サイズのみ prop 化) で存在した
// ものをそのまま移した。見た目・挙動は従来通り。
import { useCallback, useEffect, useState } from "react";
import { Maximize, Minimize } from "lucide-react";
import { getMoveDef, type AttackKind } from "@/lib/fighterEngine";
import { getCharacter, type CharacterId } from "@/lib/fighterCharacters";
import { PAD_ACTIONS, PAD_BUTTON_NAMES, type PadAction, type PadMapping } from "@/lib/gamepad";
import { toggleFullscreenFrom } from "@/lib/useFullscreen";

// ---- フルスクリーン (両ファイルで同一) ----
// 対象は GamesHub の外枠 (data-xcord-fullscreen-host)。タイトル・キャラ
// セレクト・試合・オンラインを行き来しても全画面が解除されない。
// キーは F (試合中の割り当てと衝突する場合は無効) と Alt+Enter。
export function useFullscreen(wrapRef: { current: HTMLDivElement | null }): { isFullscreen: boolean; toggleFullscreen: () => void } {
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement != null);
    onChange();
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = useCallback(() => toggleFullscreenFrom(wrapRef.current), [wrapRef]);
  return { isFullscreen, toggleFullscreen };
}

export function FullscreenButton({ isFullscreen, onToggle, className }: { isFullscreen: boolean; onToggle: () => void; className?: string }) {
  // 全画面API非対応 (iPhone Safari 等) では押しても何も起きないため出さない。
  const [supported, setSupported] = useState(true);
  useEffect(() => {
    setSupported(typeof document !== "undefined" && typeof document.documentElement.requestFullscreen === "function");
  }, []);
  if (!supported) return null;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={isFullscreen ? "全画面を終了" : "全画面表示"}
      aria-pressed={isFullscreen}
      title={isFullscreen ? "全画面を終了 (F / Alt+Enter)" : "全画面 (F / Alt+Enter)"}
      className={className ?? "inline-flex shrink-0 items-center gap-1 rounded-full bg-white/10 px-3 py-1.5 text-sm font-bold text-white hover:bg-white/20 active:scale-95"}
    >
      {isFullscreen ? <Minimize size={14} /> : <Maximize size={14} />}
      {isFullscreen ? "全画面終了" : "全画面"}
    </button>
  );
}

// ---- コントローラー設定 UI (両ファイルで同一) ----
export function PadConfigSection({ padName, mapping, rebindAction, onRebind, onReset }: {
  padName: string | null;
  mapping: PadMapping;
  rebindAction: PadAction | null;
  onRebind: (a: PadAction | null) => void;
  onReset: () => void;
}) {
  return (
    <div className="mt-3 space-y-2 rounded-2xl border border-white/20 bg-white/5 p-4">
      <div className="text-base font-black text-white">コントローラー</div>
      <p className="text-sm leading-relaxed text-white/85">
        {padName ? `接続中：${padName}` : "コントローラーは未接続です。つなぐとここに名前が出ます。"}
      </p>
      <div className="space-y-1">
        {PAD_ACTIONS.map((a) => {
          const isMove = a.id === "move";
          const btns = isMove
            ? (a.fixed ?? "")
            : mapping[a.id as PadAction].map((i) => PAD_BUTTON_NAMES[i] ?? `${i}番`).join(" / ");
          const listening = !isMove && rebindAction === a.id;
          return (
            <div key={a.id} className="flex items-center gap-2 text-sm">
              <span className="w-16 shrink-0 font-bold text-white">{a.label}</span>
              <span className="min-w-0 flex-1 truncate text-white/85">{listening ? "ボタンを押してください…" : btns}</span>
              {isMove ? (
                <span className="text-sm font-bold text-white/85">固定</span>
              ) : listening ? (
                <button type="button" onClick={() => onRebind(null)} className="shrink-0 rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20">キャンセル</button>
              ) : (
                <button type="button" onClick={() => onRebind(a.id as PadAction)} className="shrink-0 rounded-full bg-white/10 px-2.5 py-1.5 text-sm font-bold text-white hover:bg-white/20">変更</button>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onReset} className="rounded-full bg-white/10 px-3 py-1.5 text-sm font-bold text-white hover:bg-white/20">デフォルトに戻す</button>
        <span className="text-sm text-white/85">割り当てはこの端末に保存されます。移動は左スティック / 十字キー固定です。</span>
      </div>
    </div>
  );
}

/** V-1706-NEW10: ダメージメーターの小数点 (本家 Damage meter: 一度でもダメージを
    受けると小数点セパレータが上にずれたままになる。ストックを失っても 0% に
    回復しても戻らない)。被弾済み (everDamaged) なら "." だけ上にずらして描く。 */
export function DamageDigits({ value, everDamaged }: { value: number; everDamaged: boolean }) {
  return (<>{value.toFixed(1).split("").map((ch, di) => (
    <span key={di} className={ch === "." && everDamaged ? "fg-decimal-up" : undefined}>{ch}</span>
  ))}</>);
}

// ---- わざリスト (エンジンのフレームデータを 60fps 換算で表示) ----

const toFrames = (sec: number) => Math.max(1, Math.round(sec * 60));

const NORMAL_MOVES: { label: string; kind: AttackKind }[] = [
  { label: "弱攻撃", kind: "jab" },
  { label: "ダッシュ攻撃", kind: "dash" },
  { label: "横強攻撃", kind: "ftilt" },
  { label: "上強攻撃", kind: "utilt" },
  { label: "下強攻撃", kind: "dtilt" },
  { label: "空中N", kind: "nair" },
  { label: "前空中", kind: "fair" },
  { label: "後空中", kind: "bair" },
  { label: "上空中", kind: "uair" },
  { label: "下空中", kind: "dair" },
];

const SMASH_MOVES: { label: string; kind: AttackKind }[] = [
  { label: "横スマッシュ", kind: "fsmash" },
  { label: "上スマッシュ", kind: "usmash" },
  { label: "下スマッシュ", kind: "dsmash" },
];

const SPECIAL_KEYS = ["neutral", "side", "up", "down"] as const;

const SPECIAL_LABELS: Record<(typeof SPECIAL_KEYS)[number], string> = {
  neutral: "通常必殺",
  side: "横必殺",
  up: "上必殺",
  down: "下必殺",
};

export function MoveList({ charId, noteClassName = "mt-1 text-sm leading-relaxed text-white/90" }: { charId: CharacterId; noteClassName?: string }) {
  const ch = getCharacter(charId);
  const row = (label: string, def: { startup: number; active: number; recovery: number; damage: number }) => (
    <tr key={label} className="border-t border-white/10">
      <td className="py-1 pr-2 font-bold text-white/90">{label}</td>
      <td className="py-1 text-center tabular-nums">{Math.round(def.damage)}%</td>
      <td className="py-1 text-center tabular-nums">{toFrames(def.startup)}F</td>
    </tr>
  );
  return (
    <div className="text-sm text-white/90">
      <table className="w-full border-collapse">
        <thead>
          <tr className="text-white/80">
            <th className="py-1 pr-2 text-left">わざ</th>
            <th className="py-1 text-center">威力</th>
            <th className="py-1 text-center">発生</th>
          </tr>
        </thead>
        <tbody>
          {NORMAL_MOVES.map((m) => row(m.label, getMoveDef(charId, m.kind)))}
          {SMASH_MOVES.map((m) => row(`${m.label}（ため可）`, getMoveDef(charId, m.kind)))}
          {SPECIAL_KEYS.map((k) => {
            const s = ch.specials[k];
            return row(`${SPECIAL_LABELS[k]}「${s.name}」`, s);
          })}
        </tbody>
      </table>
      <p className={noteClassName}>発生は60fps換算。投げ：つかみ中に方向＋J／パンメル：J。受け身：倒れた瞬間に方向キー／起き上がり攻撃：倒れた状態でJ。がけ受け身：壁・天井に当たる直前にL。</p>
      {charId === "donkeyKong" && (
        <p className={noteClassName}>DK：K長押しでためパンチ（最大28%）。横Bで埋め、つかみ中は運べる。</p>
      )}
      {charId === "krool" && (
        <p className={noteClassName}>クルール：空後・空下はメテオ。上Bは相手を運んで上昇。</p>
      )}
      {charId === "kazuya" && (
        <p className={noteClassName}>カズヤ：コマンド入力で強化版。100%+でダメージ1.1倍、下Bがレイジドライブ。</p>
      )}
    </div>
  );
}

// ---- 操作ガイド (キーボードの配置をはっきり示す) ----

function KeyCap({ label }: { label: string }) {
  return (
    <span className="inline-block min-w-[22px] rounded-md border border-white/25 bg-white/15 px-1.5 py-1 text-center font-black text-white">
      {label}
    </span>
  );
}

export function ControlsLegend({ twoPlayer }: { twoPlayer?: boolean }) {
  const rows: { action: string; keys: string[] }[] = [
    { action: "移動", keys: ["A", "D"] },
    { action: "ジャンプ", keys: ["Space"] },
    { action: "上", keys: ["W"] },
    { action: "下", keys: ["S"] },
    { action: "攻撃", keys: ["J"] },
    { action: "強攻撃", keys: ["方向", "J"] },
    { action: "スマッシュ", keys: ["方向×2", "J"] },
    { action: "必殺", keys: ["K"] },
    { action: "シールド", keys: ["L"] },
    { action: "つかみ", keys: ["U"] },
    { action: "回避（方向→L）", keys: ["L"] },
    { action: "アピール", keys: ["I"] },
  ];
  return (
    <div className="space-y-1">
      {rows.map((r) => (
        <div key={r.action} className="flex items-center gap-2 text-sm">
          <span className="w-32 shrink-0 font-bold text-white/90">{r.action}</span>
          <span className="flex items-center gap-1">
            {r.keys.map((k) => <KeyCap key={k} label={k} />)}
          </span>
        </div>
      ))}
      <p className="text-xs leading-relaxed text-white/75 pt-1">強攻撃：方向＋J（同時押し）。スマッシュ：方向をはじいてから方向＋Jでため、離して発動。空中攻撃：空中で方向＋J（無方向＝空N）。W＋J/Kで上強・上必殺。走行中のはじき＋Jはダッシュ攻撃。</p>
      {twoPlayer && (
        <p className="text-xs leading-relaxed text-white/75">2人対戦：1Pは A/D/W/E/S/F/G/R/T（シールドは左Shift）、2Pは矢印キー（シールドはEnter）。</p>
      )}
    </div>
  );
}
