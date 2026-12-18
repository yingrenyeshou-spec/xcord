"use client";
// フォートナイトの Compete（競技）タブ（2026-11-25 2302 #9）。
// 0902 #11：参加登録・スコア集計・リーダーボード・開始通知を追加。
// 大会はローカル開催（この端末だけで行う模擬大会）で、本物のサーバー大会では
// ない。スコアは大会期間中にプレイした試合の結果（キル・順位・生存）から算出し、
// リーダーボードのボット参加者は決定的な疑似スコア（実データではない）。
// 賞品は Vコインのみ。開始通知はサイトを開いている間にだけ出る。
import { useCallback, useEffect, useState } from "react";
import {
  COMPETE_COUNTED_MATCHES,
  COMPETE_STATUS_LABELS,
  calcCompeteTotalScore,
  claimCompeteRewards,
  getCompeteBookmarks,
  getCompeteEvents,
  getCompeteLeaderboard,
  getCompeteRegistration,
  getCompeteRewardStates,
  getCompeteStartNotifications,
  isCompeteBookmarked,
  isCompeteRegistered,
  registerForCompeteEvent,
  unregisterFromCompeteEvent,
  toggleCompeteBookmark,
  type CompeteEventDef,
  type CompeteEventStatus,
  type CompeteLeaderboardRow,
  type CompeteStartNotification,
} from "@/lib/fortniteCompete";

const MODE_LABELS: Record<CompeteEventDef["mode"], string> = {
  br: "バトルロイヤル",
  zeroBuild: "ゼロビルド",
  creative: "クリエ",
  duel: "1v1",
  reload: "リロード",
};

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function Leaderboard({ rows }: { rows: CompeteLeaderboardRow[] }): React.JSX.Element {
  return (
    <div data-testid="fortnite-compete-leaderboard" style={{ marginTop: 8 }}>
      <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 4 }}>順位表</div>
      {rows.map((row) => (
        <div
          key={`${row.rank}-${row.name}`}
          data-testid={`fortnite-compete-rank-${row.rank}`}
          style={{
            display: "flex",
            justifyContent: "space-between",
            gap: 8,
            fontSize: 13,
            padding: "4px 8px",
            borderRadius: 6,
            background: row.isPlayer ? "rgba(255,213,79,0.2)" : "transparent",
            fontWeight: row.isPlayer ? 700 : 400,
          }}
        >
          <span>
            {row.rank}位 {row.name}
            {row.isPlayer ? "（あなた）" : ""}
          </span>
          <span>
            {row.totalScore}点（{row.matches}試合）
          </span>
        </div>
      ))}
    </div>
  );
}

export default function FortniteCompete(): React.JSX.Element {
  const [events, setEvents] = useState<
    { event: CompeteEventDef; status: CompeteEventStatus }[]
  >([]);
  const [bookmarks, setBookmarks] = useState<string[]>([]);
  const [registered, setRegistered] = useState<string[]>([]);
  const [notifications, setNotifications] = useState<CompeteStartNotification[]>([]);
  const [message, setMessage] = useState("");

  const refresh = useCallback(() => {
    setEvents(getCompeteEvents());
    setBookmarks(getCompeteBookmarks());
    setRegistered(
      getCompeteEvents()
        .map(({ event }) => event.id)
        .filter((id) => isCompeteRegistered(id)),
    );
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // 開始通知：30秒ごとに確認し、ブックマークした大会の開始15分前〜開始直後を
  // お知らせに出す（サイトを開いている間にだけ届く。ローカル開催のため）。
  useEffect(() => {
    const check = () => {
      const found = getCompeteStartNotifications();
      if (found.length > 0) setNotifications((prev) => [...prev, ...found]);
    };
    check();
    const id = setInterval(check, 30000);
    return () => clearInterval(id);
  }, []);

  const handleBookmark = (id: string) => {
    toggleCompeteBookmark(id);
    setBookmarks(getCompeteBookmarks());
  };

  const handleRegister = (id: string) => {
    if (registerForCompeteEvent(id)) {
      setMessage("大会に参加登録しました！期間中に試合をプレイするとスコアが記録されます。");
    } else {
      setMessage("参加登録できませんでした（終了した大会です）。");
    }
    refresh();
  };

  const handleClaimRewards = (id: string) => {
    const granted = claimCompeteRewards(id);
    setMessage(
      granted.length > 0
        ? `報酬を受け取りました：${granted.join("／")}（ロッカーで装備できます）`
        : "受け取れる報酬はまだありません。",
    );
    refresh();
  };

  const handleUnregister = (id: string) => {
    unregisterFromCompeteEvent(id);
    setMessage("参加登録を取り消しました（試合記録も消えました）。");
    refresh();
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
      <p style={{ margin: "0 0 4px", color: "#b9c0d0", fontSize: 13 }}>
        大会に参加してスコアを競おう。参加登録してから大会期間中に対象モードの
        試合をプレイすると、キル・順位・生存からスコアが記録され、順位表に反映
        される（上位{COMPETE_COUNTED_MATCHES}試合の合計）。
        スコア：1位100点／2〜5位70点／6〜10位50点／11〜25位25点／26位以下10点
        ＋キル1つ10点＋生存60秒ごとに5点。
      </p>
      <p style={{ margin: "0 0 12px", color: "#ffd54f", fontSize: 13 }}>
        ※ ローカル開催の模擬大会です。本物のサーバー大会ではありません。
        順位表のボット参加者は決定的な疑似スコアで、実際の対戦相手ではありません。
        クリエ建築コンテストは審査制のためスコア集計はありません。
        開始通知はサイトを開いている間にだけ届きます。
      </p>

      {notifications.length > 0 && (
        <div
          data-testid="fortnite-compete-notifications"
          role="status"
          style={{
            marginBottom: 12,
            padding: "8px 12px",
            background: "rgba(255,213,79,0.2)",
            border: "1px solid #ffd54f",
            borderRadius: 8,
            fontSize: 14,
          }}
        >
          {notifications.map((n) => (
            <div key={n.eventId}>
              {n.kind === "starting-soon"
                ? `まもなく「${n.name}」が始まります（${formatDateTime(n.startsAt)}〜）！`
                : `「${n.name}」が始まりました！参加登録済みなら期間中の試合がスコアになります。`}
            </div>
          ))}
        </div>
      )}

      {message ? (
        <p
          role="status"
          style={{
            margin: "0 0 12px",
            padding: "8px 12px",
            background: "#2a3040",
            borderRadius: 8,
            fontSize: 14,
          }}
        >
          {message}
        </p>
      ) : null}

      {events.length === 0 ? (
        <p style={{ color: "#b9c0d0" }}>開催予定の大会はありません。</p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {events.map(({ event, status }) => {
            const bookmarked = bookmarks.includes(event.id) || isCompeteBookmarked(event.id);
            const isRegistered = registered.includes(event.id);
            const reg = isRegistered ? getCompeteRegistration(event.id) : null;
            const myScore = reg ? calcCompeteTotalScore(reg) : 0;
            const board = getCompeteLeaderboard(event.id);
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
                  {isRegistered && (
                    <span
                      data-testid={`fortnite-compete-registered-${event.id}`}
                      style={{
                        fontSize: 12,
                        fontWeight: 700,
                        padding: "2px 10px",
                        borderRadius: 999,
                        background: "#4caf50",
                        color: "#fff",
                      }}
                    >
                      参加中
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 13, color: "#b9c0d0", margin: "6px 0" }}>
                  {MODE_LABELS[event.mode]}・{event.format}／
                  {formatDateTime(event.startsAt)}〜{formatDateTime(event.endsAt)}
                </div>
                <div style={{ fontSize: 14, marginBottom: 6 }}>{event.desc}</div>
                <div style={{ fontSize: 14, color: "#ffd54f", marginBottom: 8 }}>
                  賞品：{event.prize}
                </div>
                {event.rewards && event.rewards.length > 0 ? (
                  <div
                    data-testid={`fortnite-compete-rewards-${event.id}`}
                    style={{ fontSize: 13, marginBottom: 8, color: "#b9c0d0" }}
                  >
                    {getCompeteRewardStates(event.id).map((state) => (
                      <div key={state.reward.id}>
                        {state.claimed ? "✅" : state.eligible ? "🎁" : "・"}{" "}
                        {state.reward.label}：
                        {state.reward.grants.map((g) => g.label).join("＋")}
                        {state.claimed
                          ? "（受け取り済み）"
                          : state.reward.kind === "points"
                            ? `（現在 ${state.totalScore}点）`
                            : state.rank !== null
                              ? `（現在 ${state.rank}位・終了後に確定）`
                              : "（終了後に確定）"}
                      </div>
                    ))}
                    {isRegistered &&
                    getCompeteRewardStates(event.id).some((st) => st.eligible) ? (
                      <button
                        type="button"
                        data-testid={`fortnite-compete-claim-${event.id}`}
                        onClick={() => handleClaimRewards(event.id)}
                        style={{
                          marginTop: 6,
                          padding: "6px 16px",
                          borderRadius: 999,
                          border: "none",
                          background: "#ffd54f",
                          color: "#222",
                          fontSize: 13,
                          fontWeight: 700,
                          cursor: "pointer",
                        }}
                      >
                        報酬を受け取る
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {isRegistered && reg ? (
                  <div
                    data-testid={`fortnite-compete-myscore-${event.id}`}
                    style={{ fontSize: 14, marginBottom: 8 }}
                  >
                    あなたのスコア：{myScore}点（{reg.matches.length}試合・
                    上位{COMPETE_COUNTED_MATCHES}試合の合計）
                    {status === "live" ? " — 開催中です。試合をプレイすると記録されます。" : ""}
                  </div>
                ) : null}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
                  {isRegistered ? (
                    <button
                      type="button"
                      data-testid={`fortnite-compete-unregister-${event.id}`}
                      onClick={() => handleUnregister(event.id)}
                      style={{
                        padding: "6px 16px",
                        borderRadius: 999,
                        border: "1px solid rgba(255,255,255,0.4)",
                        background: "transparent",
                        color: "#fff",
                        fontSize: 13,
                        fontWeight: 700,
                        cursor: "pointer",
                      }}
                    >
                      参加を取り消す
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid={`fortnite-compete-register-${event.id}`}
                      onClick={() => handleRegister(event.id)}
                      disabled={status === "ended"}
                      style={{
                        padding: "6px 16px",
                        borderRadius: 999,
                        border: "none",
                        background: status === "ended" ? "#555" : "#ffd54f",
                        color: "#222",
                        fontSize: 13,
                        fontWeight: 700,
                        cursor: status === "ended" ? "not-allowed" : "pointer",
                      }}
                    >
                      大会に参加する
                    </button>
                  )}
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
                {board.scored ? (
                  <Leaderboard rows={board.rows} />
                ) : (
                  <div style={{ fontSize: 13, color: "#b9c0d0", marginTop: 8 }}>
                    建築コンテストは審査制のため順位表はありません。
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
