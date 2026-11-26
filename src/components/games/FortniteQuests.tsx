"use client";
// フォートナイトのクエスト画面（D班）。
// デイリー 3件・ウィークリー 3件の一覧と進捗を表示し、
// 達成済み・未受取の報酬を受け取れる。課金はなし。
import { useCallback, useEffect, useState } from "react";
import {
  claimQuestReward,
  formatResetCountdown,
  getActiveQuests,
  getAllWeeklyQuests,
  getQuestResetInfo,
  getSeasonInfo,
  type QuestDef,
} from "@/lib/fortniteQuests";

interface QuestRow {
  def: QuestDef;
  progress: number;
  done: boolean;
  claimed: boolean;
}

function QuestCard({
  q,
  onClaim,
}: {
  q: QuestRow;
  onClaim: (id: string) => void;
}): React.JSX.Element {
  const pct = Math.min(100, Math.max(0, (q.progress / q.def.target) * 100));
  return (
    <div
      data-testid={`fortnite-quest-${q.def.id}`}
      style={{
        border: `2px solid ${q.claimed ? "#4caf50" : q.done ? "#ffd54f" : "#3a4152"}`,
        borderRadius: 10,
        padding: 12,
        background: "#232839",
      }}
    >
      {q.def.chainId ? (
        <div style={{ fontSize: 12, color: "#ffd54f", fontWeight: 700, marginBottom: 2 }}>
          {q.def.chainTitle}・ステージ {q.def.stageIndex}/{q.def.stageTotal}
        </div>
      ) : null}
      <div style={{ fontWeight: "bold", fontSize: 15 }}>{q.def.label}</div>
      <div style={{ fontSize: 13, color: "#b9c0d0", margin: "2px 0 8px" }}>
        報酬：{q.def.xp} XP ＋ {q.def.vcoins} Vコイン
      </div>
      <div
        style={{
          height: 10,
          borderRadius: 999,
          background: "#2a3040",
          overflow: "hidden",
          marginBottom: 4,
        }}
      >
        <div
          style={{
            height: "100%",
            width: `${pct}%`,
            background: q.done ? "#4caf50" : "#ffd54f",
            borderRadius: 999,
          }}
        />
      </div>
      <div style={{ fontSize: 13, color: "#b9c0d0", marginBottom: 8 }}>
        {q.progress} / {q.def.target}
      </div>
      {q.claimed ? (
        <div style={{ color: "#4caf50", fontWeight: "bold" }}>受取済み</div>
      ) : q.done ? (
        <button
          type="button"
          data-testid={`fortnite-quest-claim-${q.def.id}`}
          onClick={() => onClaim(q.def.id)}
          style={{
            width: "100%",
            padding: "8px 0",
            borderRadius: 8,
            border: "none",
            background: "#ffd54f",
            color: "#222",
            fontWeight: "bold",
            cursor: "pointer",
          }}
        >
          報酬を受け取る
        </button>
      ) : (
        <div style={{ color: "#b9c0d0", fontSize: 13 }}>進行中</div>
      )}
    </div>
  );
}

export default function FortniteQuests(): React.JSX.Element {
  const [quests, setQuests] = useState<QuestRow[]>([]);
  const [message, setMessage] = useState("");
  const [resetInfo, setResetInfo] = useState(() => getQuestResetInfo());
  const [weeklyWeeks, setWeeklyWeeks] = useState<
    { weekKey: number; weekLabel: string; isCurrentWeek: boolean; quests: QuestDef[] }[]
  >([]);
  const [season, setSeason] = useState(() => getSeasonInfo());

  const refresh = useCallback(() => {
    setQuests(getActiveQuests());
    setResetInfo(getQuestResetInfo());
    setWeeklyWeeks(getAllWeeklyQuests());
    setSeason(getSeasonInfo());
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // リセットまでの残り時間は30秒ごとに更新する（2302 #5）。
  useEffect(() => {
    const id = setInterval(() => setResetInfo(getQuestResetInfo()), 30000);
    return () => clearInterval(id);
  }, []);

  const handleClaim = (id: string) => {
    if (claimQuestReward(id)) {
      setMessage("クエスト報酬を受け取りました！");
    } else {
      setMessage("受け取れませんでした");
    }
    refresh();
  };

  const daily = quests.filter((q) => q.def.period === "daily");
  // 週ごとのウィークリー表示用：getActiveQuests の進捗を id で引く。
  const weeklyById = new Map(quests.map((q) => [q.def.id, q]));

  return (
    <div
      data-testid="fortnite-quests"
      style={{
        padding: 16,
        maxWidth: 720,
        margin: "0 auto",
        color: "#fff",
        background: "#1b1f2a",
        borderRadius: 12,
      }}
    >
      <h2 style={{ margin: "0 0 4px", fontSize: 22 }}>クエスト</h2>
      <p style={{ margin: "0 0 4px", color: "#b9c0d0", fontSize: 13 }}>
        試合で進捗がたまる。デイリーは毎日、ウィークリーは毎週月曜に新しい
        クエストが追加される。過去の週のウィークリークエストはシーズン終了
        （シーズン{season.seasonIndex}・
        {season.seasonEnd.getMonth() + 1}月{season.seasonEnd.getDate()}日まで、
        あと{season.weeksLeft}週）まで残り、あとからでも達成できる。
        達成した報酬はその場で自動で付与される（受け取り忘れで消えない）。
      </p>
      <p
        data-testid="fortnite-quest-reset"
        style={{ margin: "0 0 12px", color: "#ffd54f", fontSize: 13 }}
      >
        デイリー更新まで{formatResetCountdown(resetInfo.dailyMsLeft)}／
        ウィークリー追加まで{formatResetCountdown(resetInfo.weeklyMsLeft)}
      </p>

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

      <h3 style={{ margin: "0 0 8px", fontSize: 17 }}>デイリークエスト</h3>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
          gap: 12,
          marginBottom: 16,
        }}
      >
        {daily.map((q) => (
          <QuestCard key={q.def.id} q={q} onClaim={handleClaim} />
        ))}
      </div>

      <h3 style={{ margin: "0 0 8px", fontSize: 17 }}>ウィークリークエスト</h3>
      {weeklyWeeks.map((week) => (
        <div key={week.weekKey} style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: "#ffd54f", marginBottom: 6 }}>
            {week.isCurrentWeek ? `今週（${week.weekLabel}）` : `過去の週（${week.weekLabel}）`}
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
              gap: 12,
            }}
          >
            {week.quests.map((def) => {
              const q = weeklyById.get(def.id) ?? {
                def,
                progress: 0,
                done: false,
                claimed: false,
              };
              return <QuestCard key={def.id} q={q} onClaim={handleClaim} />;
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
