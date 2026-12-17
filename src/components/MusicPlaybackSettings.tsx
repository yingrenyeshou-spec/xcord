"use client";
// ミュージック再生設定 (クロスフェード / 音質 / イコライザー / 音量均一化)。
// 自己完結コンポーネント: 設定の読み書きは musicPlaybackSettings.ts 経由で、
// props は不要。/music の設定欄など好きな場所に置ける。
// DESIGN.md 準拠: グラデーション・emoji アイコン・説明文なし、lucide のみ、
// 区切りは余白と 1px 罫線。
import { useEffect, useState } from "react";
import { AudioLines, Blend, Gauge, SlidersHorizontal } from "lucide-react";
import {
  getMusicPlaybackSettings,
  musicQualityModeLabel,
  setMusicEqBand,
  setMusicEqPreset,
  setMusicPlaybackSettings,
  subscribeMusicPlaybackSettings,
  MUSIC_CROSSFADE_MAX_SEC,
  MUSIC_EQ_BAND_LABELS,
  MUSIC_EQ_BAND_MAX_DB,
  MUSIC_EQ_BAND_MIN_DB,
  type MusicEqPreset,
  type MusicPlaybackSettings as Settings,
  type MusicQualityMode,
} from "@/lib/musicPlaybackSettings";

const QUALITY_MODES: MusicQualityMode[] = ["lossless", "auto", "data-saver"];
const EQ_PRESETS: { id: Exclude<MusicEqPreset, "custom">; label: string }[] = [
  { id: "flat", label: "フラット" },
  { id: "bass", label: "低音" },
  { id: "vocal", label: "ボーカル" },
  { id: "treble", label: "高音" },
];

function SectionTitle({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <h3 className="flex items-center gap-1.5 text-sm font-bold text-[var(--text-primary)]">
      {icon}
      {children}
    </h3>
  );
}

export default function MusicPlaybackSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);

  useEffect(() => {
    setSettings(getMusicPlaybackSettings());
    return subscribeMusicPlaybackSettings(setSettings);
  }, []);

  if (!settings) return null;

  return (
    <div className="divide-y divide-[var(--panel-border)]">
      {/* クロスフェード */}
      <section className="py-3 first:pt-0">
        <div className="flex items-center justify-between gap-3">
          <SectionTitle icon={<Blend size={16} />}>クロスフェード</SectionTitle>
          <span className="text-sm tabular-nums text-[var(--text-secondary)]">
            {settings.crossfadeSec === 0 ? "オフ" : `${settings.crossfadeSec}秒`}
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={MUSIC_CROSSFADE_MAX_SEC}
          step={1}
          value={settings.crossfadeSec}
          onChange={(e) =>
            setMusicPlaybackSettings({ crossfadeSec: Number(e.target.value) })
          }
          aria-label="クロスフェード秒数"
          className="mt-2 w-full accent-[var(--accent)]"
        />
      </section>

      {/* 音質 */}
      <section className="py-3">
        <SectionTitle icon={<Gauge size={16} />}>音質</SectionTitle>
        <div
          className="mt-2 grid grid-cols-3 overflow-hidden rounded-[var(--radius-md)] border border-[var(--panel-border)]"
          role="radiogroup"
          aria-label="音質"
        >
          {QUALITY_MODES.map((mode) => {
            const active = settings.quality === mode;
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setMusicPlaybackSettings({ quality: mode })}
                className={`h-10 px-2 text-sm transition-colors ${
                  active
                    ? "bg-[var(--accent-btn)] font-bold text-white"
                    : "bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]"
                }`}
              >
                {musicQualityModeLabel(mode)}
              </button>
            );
          })}
        </div>
      </section>

      {/* イコライザー */}
      <section className="py-3">
        <SectionTitle icon={<SlidersHorizontal size={16} />}>イコライザー</SectionTitle>
        <div className="mt-2 flex flex-wrap gap-1.5" role="radiogroup" aria-label="イコライザー">
          {EQ_PRESETS.map((preset) => {
            const active = settings.eqPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setMusicEqPreset(preset.id)}
                className={`h-9 rounded-[var(--radius-md)] px-3 text-sm transition-colors ${
                  active
                    ? "bg-[var(--accent-btn)] font-bold text-white"
                    : "border border-[var(--panel-border)] text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
          {settings.eqPreset === "custom" && (
            <span className="flex h-9 items-center rounded-[var(--radius-md)] bg-[var(--accent-btn)] px-3 text-sm font-bold text-white">
              カスタム
            </span>
          )}
        </div>
        <div className="mt-3 space-y-1.5">
          {MUSIC_EQ_BAND_LABELS.map((label, i) => (
            <div key={label} className="flex items-center gap-3">
              <span className="w-9 shrink-0 text-right text-xs tabular-nums text-[var(--text-secondary)]">
                {label}
              </span>
              <input
                type="range"
                min={MUSIC_EQ_BAND_MIN_DB}
                max={MUSIC_EQ_BAND_MAX_DB}
                step={1}
                value={settings.eqBands[i] ?? 0}
                onChange={(e) => setMusicEqBand(i, Number(e.target.value))}
                aria-label={`${label}Hz`}
                className="min-w-0 flex-1 accent-[var(--accent)]"
              />
              <span className="w-12 shrink-0 text-xs tabular-nums text-[var(--text-secondary)]">
                {(settings.eqBands[i] ?? 0) > 0 ? "+" : ""}
                {settings.eqBands[i] ?? 0} dB
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* 音量均一化 */}
      <section className="flex items-center justify-between gap-3 py-3 last:pb-0">
        <SectionTitle icon={<AudioLines size={16} />}>音量均一化</SectionTitle>
        <button
          type="button"
          role="switch"
          aria-checked={settings.normalize}
          aria-label="音量均一化"
          onClick={() => setMusicPlaybackSettings({ normalize: !settings.normalize })}
          className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
            settings.normalize ? "bg-[var(--accent-btn)]" : "bg-[var(--bg-tertiary)]"
          }`}
        >
          <span
            className={`absolute top-0.5 h-6 w-6 rounded-full bg-white transition-all ${
              settings.normalize ? "left-[22px]" : "left-0.5"
            }`}
          />
        </button>
      </section>
    </div>
  );
}
