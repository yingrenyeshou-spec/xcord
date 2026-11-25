"use client";
// フォートナイトの Compete（競技）タブ（2026-11-25 2302 #9）。
// 本家の Compete タブは大会・イベントの一覧・詳細・スコア方式・賞品・
// リーダーボードを持つ。xcord には大会の実データ・スコア集計・
// リーダーボードが無いため、この画面は「開催予定の表示＋ブックマーク」
// まで。実データが無い部分は画面に明記する。賞品は Vコインのみ。
import { useCallback, useEffect, useState } from "react";
import {
  COMPETE_STATUS_LABELS,
  getCompeteBookmarks,
  getCompeteEvents,
  isCompeteBookmarked,
  toggleCompeteBookmark,
  type CompeteEventDef,
  type CompeteEventStatus,
} from "@/lib/fortniteCompete";

const MODE_LABELS: Record<CompeteEventDef["mode"], string> = {
  br: "バトルロイヤル",
  zeroBuild: "ゼロビルド",
  creative: "クリエ",
  duel: "1v1",
};

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export default function FortniteCompete(): React.JSX.Element {
  const [events, setEvents] = useState<
    { event: CompeteEventDef; status: CompeteEventStatus }[]
  >([]);
  const [bookmarks, setBookmarks] = useState<string[]>([]);

  const refresh = useCallback(() => {
    setEvents(getCompeteEvents());
    setBookmarks(getCompeteBookmarks());
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const handleBookmark = (id: string) => {
    toggleCompeteBookmark(id);
    setBookmarks(getCompeteBookmarks());
  };

  return (
    <div
      data-testid="fortnite-compete"
      style={{
        padding: 16,
        maxWidth: 720,
        margin: "0 auto",
        color: "#fff",
        background: "#1b1f2a",
        borderRadius: 12,
      }}
    >
      <h2 style={{ margin: "0 0 4px", fontSize: 22 }}>Compete（競技）</h2>
      <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
        大会・イベントの開催予定です。大会の実データ・スコア集計・
        リーダーボードはまだありません。ブックマークしたイベントは
        ここに保存されます（開始時の通知は今後の対応です）。
      </p>

      {events.length === 0 ? (
        <p style={{ color: "#b9c0d0" }}>開催予定の大会はありません。</p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {events.map(({ event, status }) => {
            const bookmarked = bookmarks.includes(event.id) || isCompeteBookmarked(event.id);
            return (
              <div
                key={event.id}
                data-testid={`fortnite-compete-event-${event.id}`}
                style={{
                  border: `2px solid ${status === "live" ? "#ffd54f" : "#3a4152"}`,
                  borderRadius: 10,
                  padding: 12,
                  background: "#232839",
                  opacity: status === "ended" ? 0.6 : 1,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontWeight: "bold", fontSize: 16 }}>{event.name}</span>
                  <span
                    data-testid={`fortnite-compete-status-${event.id}`}
                    style={{
                      fontSize: 12,
                      fontWeight: 700,
                      padding: "2px 10px",
                      borderRadius: 999,
                      background: status === "live" ? "#ffd54f" : status === "upcoming" ? "#2a3040" : "#555",
                      color: status === "live" ? "#222" : "#fff",
                    }}
                  >
                    {COMPETE_STATUS_LABELS[status]}
                  </span>
                </div>
                <div style={{ fontSize: 13, color: "#b9c0d0", margin: "6px 0" }}>
                  {MODE_LABELS[event.mode]}・{event.format}／
                  {formatDateTime(event.startsAt)}〜{formatDateTime(event.endsAt)}
                </div>
                <div style={{ fontSize: 14, marginBottom: 6 }}>{event.desc}</div>
                <div style={{ fontSize: 14, color: "#ffd54f", marginBottom: 8 }}>
                  賞品：{event.prize}
                </div>
                <button
                  type="button"
                  data-testid={`fortnite-compete-bookmark-${event.id}`}
                  aria-pressed={bookmarked}
                  onClick={() => handleBookmark(event.id)}
                  disabled={status === "ended"}
                  style={{
                    padding: "6px 16px",
                    borderRadius: 999,
                    border: bookmarked ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
                    background: bookmarked ? "rgba(255,213,79,0.25)" : "transparent",
                    color: "#fff",
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: status === "ended" ? "not-allowed" : "pointer",
                  }}
                >
                  {bookmarked ? "★ ブックマーク済み" : "☆ ブックマークする"}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
