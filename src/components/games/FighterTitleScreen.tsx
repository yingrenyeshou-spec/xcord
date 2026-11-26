// ファイターのタイトル画面 (モード選択)。
// GamesHub から開かれ、ローカル / オンライン / トレーニングを選ぶ。
// 見た目は globals.css の .game-shell + .game-btn-primary + .game-chip と
// Tailwind だけで組む (.fg-font 等は FighterGame / FighterOnline 内の
// <style> にしかないため使わない)。
import { ArrowLeft, Gamepad2, Swords, Wifi, Dumbbell, Users } from "lucide-react";
// D-07 (2026-11-26 UI監査): キービジュアルは ./FighterKeyVisual (既存の公式レンダー6キャラを遅延読み込み)。
import { FighterKeyVisualStrip, FIGHTER_TITLE_KEY_CHARS } from "./FighterKeyVisual";

export type FighterTitleMode = "local" | "online" | "training";

type FighterTitleScreenProps = {
  onSelect: (mode: FighterTitleMode) => void;
  onBack: () => void;
};

const MODES: {
  mode: FighterTitleMode;
  title: string;
  desc: string;
  // モードごとの色分け (大乱闘=赤系、オンライン=青系、トレーニング=緑/黄系)
  ring: string;
  iconWrap: string;
  button: string;
}[] = [
  {
    mode: "local",
    title: "大乱闘",
    desc: "CPU・2人対戦・3〜4人乱闘。ルールを決めてたたかおう",
    ring: "hover:border-red-400/70 hover:shadow-[0_0_24px_rgba(239,68,68,0.25)]",
    iconWrap: "bg-red-500/20 text-red-400",
    button: "bg-red-500 hover:bg-red-400",
  },
  {
    mode: "online",
    title: "オンライン対戦",
    desc: "コード対戦・クイックプレイ・専用部屋（バトルアリーナ）",
    ring: "hover:border-sky-400/70 hover:shadow-[0_0_24px_rgba(56,189,248,0.25)]",
    iconWrap: "bg-sky-500/20 text-sky-400",
    button: "bg-sky-500 hover:bg-sky-400",
  },
  {
    mode: "training",
    title: "トレーニング",
    desc: "動かないダミー相手に練習。ダメージ固定・速度変更つき",
    ring: "hover:border-emerald-400/70 hover:shadow-[0_0_24px_rgba(52,211,153,0.25)]",
    iconWrap: "bg-emerald-500/20 text-emerald-400",
    button: "bg-emerald-500 hover:bg-emerald-400",
  },
];

const MODE_ICON: Record<FighterTitleMode, typeof Swords> = {
  local: Swords,
  online: Wifi,
  training: Dumbbell,
};

export default function FighterTitleScreen({ onSelect, onBack }: FighterTitleScreenProps) {
  return (
    <div className="game-shell rounded-3xl ring-1 ring-white/15 p-4 sm:p-6 game-pop">
      <div className="text-center space-y-2 pt-2 pb-5">
        <div className="flex items-center justify-center gap-2 text-red-400">
          <Swords size={28} className="craft-float-soft" />
        </div>
        {/* D-07 (2026-11-26 UI監査): キービジュアル。旧: 文字＋単色カードのみでキャラ絵が一切なかった。
            既存の公式レンダー (public/fighter-renders/) を6キャラだけ遅延読み込みする。 */}
        <FighterKeyVisualStrip chars={FIGHTER_TITLE_KEY_CHARS} size={64} />
        {/* B班: タイトル文字が1文字ずつ弾んで現れる + きらめくグラデーション */}
        <h2 className="craft-title-shimmer font-black tracking-wide text-3xl sm:text-4xl" aria-label="スマッシュ対戦">
          {"スマッシュ対戦".split("").map((ch, i) => (
            <span key={i} className="craft-title-letter" style={{ animationDelay: `${i * 60}ms` }} aria-hidden="true">
              {ch}
            </span>
          ))}
        </h2>
        <p className="text-sm text-white/70">20人のファイターが大乱闘！ まずはモードを選ぼう</p>
        <p className="text-xs text-white/50 inline-flex items-center gap-1">
          <Users size={12} /> 20キャラ・9ステージ
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {MODES.map((m) => {
          const Icon = MODE_ICON[m.mode];
          return (
            <button
              key={m.mode}
              type="button"
              onClick={() => onSelect(m.mode)}
              className={`game-chip group rounded-2xl p-4 text-left space-y-3 transition-all duration-200 hover:-translate-y-0.5 active:scale-[0.98] ${m.ring}`}
            >
              <span className={`craft-tile-icon w-12 h-12 rounded-2xl ${m.iconWrap} flex items-center justify-center`}>
                <Icon size={26} />
              </span>
              <span className="block">
                <span className="block font-black tracking-wide text-white text-lg">{m.title}</span>
                <span className="block text-sm text-white/70 mt-1 leading-relaxed">{m.desc}</span>
              </span>
              <span className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-bold text-white ${m.button} transition-colors`}>
                <Gamepad2 size={15} /> あそぶ
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex justify-center pt-5">
        <button
          type="button"
          onClick={onBack}
          className="rounded-full border border-app bg-white/5 px-4 py-2 text-sm font-bold inline-flex items-center gap-1.5 hover:border-accent hover:bg-accent/10 hover:-translate-x-0.5 active:scale-[0.97] transition-all shadow-sm text-white"
        >
          <ArrowLeft size={16} /> 一覧に戻る
        </button>
      </div>
    </div>
  );
}
