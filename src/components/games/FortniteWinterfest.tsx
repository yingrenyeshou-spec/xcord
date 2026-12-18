"use client";
// Winterfest 2026 のプレゼント画面（L-48）。本家の小屋のプレゼント置き場の
// 形：説明文は置かず、箱そのものを押して開ける。解禁は1日1個（JST）、
// 判定・報酬付与は fortniteWinterfest.ts が持つ。
import { useEffect, useState } from "react";
import {
  WINTERFEST_PRESENTS,
  canOpenPresent,
  claimDoomDropLogin,
  claimDoomDropWeekly,
  isDoubleXpActive,
  isInfiniteHoursActive,
  loadDoomDropState,
  daysUntilWinterfest,
  loadOpenedPresents,
  openPresent,
  syncWinterfestRewards,
  winterfestPhase,
  winterfestUnlockedCount,
  type WinterfestPresent,
} from "@/lib/fortniteWinterfest";
import {
  getCurrentWeekCompletedCount,
  getCurrentWeekKey,
} from "@/lib/fortniteQuests";

const BOX_COLORS = ["#c62828", "#1565c0", "#2e7d32", "#6a1b9a", "#ef6c00", "#00838f", "#ad1457"];

export default function FortniteWinterfest() {
  const [opened, setOpened] = useState<number[]>(() => loadOpenedPresents());
  const [justOpened, setJustOpened] = useState<WinterfestPresent | null>(null);
  const [doomDropCount, setDoomDropCount] = useState<number>(() => loadDoomDropState().count);
  // L-51 遡及：旧仮内訳で開封済みの分にも新内訳のコスメを付与する。
  useEffect(() => {
    syncWinterfestRewards();
    // L-53：Doom Drop のログイン配布（12/17〜19）とウィークリー配布
    // （その週のウィークリークエスト3件完了）を開いた時点で受け取る。
    claimDoomDropLogin();
    claimDoomDropWeekly(getCurrentWeekKey(), getCurrentWeekCompletedCount());
    setDoomDropCount(loadDoomDropState().count);
  }, []);
  const now = new Date();
  const phase = winterfestPhase(now);
  const unlocked = winterfestUnlockedCount(now);

  const handleOpen = (index: number) => {
    const reward = openPresent(index);
    if (!reward) return;
    setOpened(loadOpenedPresents());
    setJustOpened(reward);
  };

  return (
    <div
      data-testid="fortnite-winterfest"
      style={{
        position: "relative",
        borderRadius: 18,
        overflow: "hidden",
        background:
          "linear-gradient(180deg,#0d2b52 0%,#123a6b 45%,#e8f4ff 45.2%,#ffffff 100%)",
        padding: "22px 22px 26px",
        color: "#fff",
      }}
    >
      {/* 雪 */}
      <div aria-hidden style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
        {Array.from({ length: 40 }, (_, i) => (
          <span
            key={i}
            style={{
              position: "absolute",
              left: `${(i * 37) % 100}%`,
              top: `${(i * 53) % 42}%`,
              width: 3 + (i % 3),
              height: 3 + (i % 3),
              borderRadius: 999,
              background: "rgba(255,255,255,0.85)",
            }}
          />
        ))}
      </div>

      <div style={{ position: "relative", display: "flex", alignItems: "baseline", gap: 14, flexWrap: "wrap" }}>
        <div
          style={{
            fontSize: 34,
            fontWeight: 900,
            fontStyle: "italic",
            letterSpacing: 0.5,
            textShadow: "0 3px 0 rgba(0,0,0,0.35)",
          }}
        >
          WINTERFEST
        </div>
        <div style={{ fontSize: 15, fontWeight: 800, color: "#bfe3ff" }}>
          {phase === "before"
            ? `12月17日まであと${daysUntilWinterfest(now)}日`
            : phase === "active"
              ? `${opened.length} / 14`
              : "1月8日で終了"}
        </div>
      </div>

      {justOpened ? (
        <div
          data-testid="fortnite-winterfest-reward"
          style={{
            position: "relative",
            marginTop: 14,
            display: "inline-block",
            background: "#ffd54f",
            color: "#222",
            fontWeight: 900,
            fontSize: 18,
            padding: "8px 22px",
            transform: "skewX(-8deg)",
            boxShadow: "0 6px 18px rgba(0,0,0,0.35)",
          }}
        >
          {justOpened.label}
        </div>
      ) : null}

      <div
        data-testid="fortnite-winterfest-events"
        style={{
          position: "relative",
          marginTop: 14,
          display: "flex",
          gap: 8,
          flexWrap: "wrap",
          fontSize: 13,
          fontWeight: 800,
        }}
      >
        <span
          data-testid="fortnite-doom-drop-count"
          style={{ background: "rgba(13,43,82,0.55)", borderRadius: 999, padding: "6px 14px" }}
        >
          Doom Drop ×{doomDropCount}
        </span>
        <span style={{ background: "rgba(13,43,82,0.55)", borderRadius: 999, padding: "6px 14px" }}>
          {isDoubleXpActive(now)
            ? "Double XP 開催中（12月20日23:00まで）"
            : "Double XP 12月19日23:00〜12月20日23:00"}
        </span>
        <span style={{ background: "rgba(13,43,82,0.55)", borderRadius: 999, padding: "6px 14px" }}>
          {isInfiniteHoursActive(now)
            ? "Infinite Hours 開催中"
            : "Infinite Hours 12月20日04:00〜06:00／11:00〜13:00"}
        </span>
      </div>

      <div
        style={{
          position: "relative",
          marginTop: 20,
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill,minmax(86px,1fr))",
          gap: 12,
        }}
      >
        {WINTERFEST_PRESENTS.map((p) => {
          const isOpened = opened.includes(p.index);
          const canOpen = canOpenPresent(p.index, opened, now);
          const locked = p.index > unlocked || !!p.held;
          const color = BOX_COLORS[(p.index - 1) % BOX_COLORS.length];
          return (
            <button
              key={p.index}
              type="button"
              data-testid={`fortnite-winterfest-present-${p.index}`}
              disabled={!canOpen}
              onClick={() => handleOpen(p.index)}
              aria-label={
                isOpened ? `${p.label}（開封済み）` : locked ? "まだ開けられないプレゼント" : "プレゼントを開ける"
              }
              style={{
                position: "relative",
                height: 92,
                border: "none",
                borderRadius: 10,
                cursor: canOpen ? "pointer" : "default",
                background: isOpened
                  ? "rgba(13,43,82,0.18)"
                  : `linear-gradient(180deg,${color} 0%,${color} 26%,rgba(0,0,0,0.22) 26.5%,${color} 30%,${color} 100%)`,
                boxShadow: canOpen
                  ? "0 0 0 3px #ffd54f, 0 10px 22px rgba(13,43,82,0.45)"
                  : "0 6px 14px rgba(13,43,82,0.25)",
                opacity: locked ? 0.45 : 1,
                transform: canOpen ? "translateY(-3px)" : undefined,
                transition: "transform 120ms ease, box-shadow 120ms ease",
                color: "#fff",
                overflow: "hidden",
              }}
            >
              {/* リボン */}
              {!isOpened ? (
                <span
                  aria-hidden
                  style={{
                    position: "absolute",
                    left: "50%",
                    top: 0,
                    bottom: 0,
                    width: 14,
                    transform: "translateX(-50%)",
                    background: "rgba(255,213,79,0.9)",
                  }}
                />
              ) : null}
              <span
                style={{
                  position: "relative",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  height: "100%",
                  gap: 2,
                  fontWeight: 900,
                  textShadow: isOpened ? "none" : "0 2px 4px rgba(0,0,0,0.5)",
                  color: isOpened ? "#0d2b52" : "#fff",
                }}
              >
                <span style={{ fontSize: 26 }}>{isOpened ? "✓" : locked ? "🔒" : "🎁"}</span>
                <span style={{ fontSize: 12 }}>{isOpened ? p.label : p.index}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
