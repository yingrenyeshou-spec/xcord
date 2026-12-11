"use client";
// フォートナイトのクエスト画面（D班）。
// デイリー 3件・ウィークリー 週ごと（Week 1＝8件・Week 2＝5件）の一覧と進捗を表示し、
// 達成済み・未受取の報酬を受け取れる。課金はなし。
import { useCallback, useEffect, useState } from "react";
import {
  claimQuestReward,
  formatResetCountdown,
  getActiveQuests,
  getAllWeeklyQuests,
  getDailyFirstBonus,
  getPartyAssistQuestId,
  getQuestResetInfo,
  getWeeklyBonusGoals,
  setPartyAssistQuestId,
  type QuestDef,
  type WeeklyBonusGoalState,
} from "@/lib/fortniteQuests";
// シーズン表示（1902 #1）：クエスト画面のシーズン文にも名前・テーマを付ける。
import { getSeasonDisplay, type FortniteSeasonDisplay } from "@/lib/fortniteSeason";

interface QuestRow {
  def: QuestDef;
  progress: number;
  done: boolean;
  claimed: boolean;
}

function QuestCard({
  q,
  onClaim,
  isAssist,
  onSetAssist,
  onClearAssist,
}: {
  q: QuestRow;
  onClaim: (id: string) => void;
  /** パーティアシストに指定中かどうか（1902 #3）。 */
  isAssist: boolean;
  /** このクエストをパーティアシストに指定する。 */
  onSetAssist: (id: string) => void;
  /** パーティアシストの指定を解除する。 */
  onClearAssist: () => void;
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
      {/* パーティアシスト（1902 #3）：1件だけ指定でき、指定したクエストは
          デュオ／スクワッドの味方ボットのキル・ダメージも進捗に数える。
          達成済み・受取済みのクエストはもう進まないため指定できない。 */}
      {isAssist ? (
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ color: "#7ee2ff", fontWeight: "bold", fontSize: 13 }}>
            🤝 パーティアシスト中
          </span>
          <button
            type="button"
            data-testid={`fortnite-quest-assist-clear-${q.def.id}`}
            onClick={onClearAssist}
            style={{
              padding: "4px 12px",
              borderRadius: 999,
              border: "1px solid rgba(255,255,255,0.4)",
              background: "transparent",
              color: "#fff",
              fontSize: 12,
              cursor: "pointer",
            }}
          >
            解除する
          </button>
        </div>
      ) : !q.done && !q.claimed ? (
        <button
          type="button"
          data-testid={`fortnite-quest-assist-${q.def.id}`}
          onClick={() => onSetAssist(q.def.id)}
          style={{
            padding: "6px 0",
            width: "100%",
            borderRadius: 8,
            border: "1px solid #7ee2ff",
            background: "transparent",
            color: "#7ee2ff",
            fontSize: 13,
            fontWeight: "bold",
            cursor: "pointer",
          }}
        >
          🤝 パーティアシストに指定
        </button>
      ) : null}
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
  const [season, setSeason] = useState<FortniteSeasonDisplay>(() =>
    getSeasonDisplay(),
  );
  /** パーティアシストに指定中のクエスト id（1902 #3）。未指定は null。 */
  const [assistId, setAssistId] = useState<string | null>(() =>
    getPartyAssistQuestId(),
  );
  /** BP-43：その日の初回デイリー完了ボーナスの状態。 */
  const [dailyBonus, setDailyBonus] = useState(() => getDailyFirstBonus());
  /** BP-49：週ごとのウィークリー・ボーナスゴールの状態（週キー → 状態）。 */
  const [weeklyBonus, setWeeklyBonus] = useState<
    Record<number, { completedCount: number; goals: WeeklyBonusGoalState[] }>
  >({});

  const refresh = useCallback(() => {
    setQuests(getActiveQuests());
    setResetInfo(getQuestResetInfo());
    const weeks = getAllWeeklyQuests();
    setWeeklyWeeks(weeks);
    setSeason(getSeasonDisplay());
    setAssistId(getPartyAssistQuestId());
    setDailyBonus(getDailyFirstBonus());
    const bonus: Record<
      number,
      { completedCount: number; goals: WeeklyBonusGoalState[] }
    > = {};
    for (const w of weeks) bonus[w.weekKey] = getWeeklyBonusGoals(w.weekKey);
    setWeeklyBonus(bonus);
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

  /** パーティアシストの指定（1902 #3）。1件だけ指定できる。 */
  const handleSetAssist = (id: string) => {
    if (setPartyAssistQuestId(id)) {
      setMessage("パーティアシストに指定しました。味方ボットのキル・ダメージもこのクエストの進捗に数えます。");
    } else {
      setMessage("パーティアシストに指定できませんでした");
    }
    refresh();
  };

  /** パーティアシストの解除（1902 #3）。 */
  const handleClearAssist = () => {
    setPartyAssistQuestId(null);
    setMessage("パーティアシストを解除しました。");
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
        （シーズン{season.seasonIndex}「{season.name}」・{season.theme}・
        {season.endLabel}まで、あと{season.weeksLeft}週・あと{season.daysLeft}日）
        まで残り、あとからでも達成できる。
        達成した報酬はその場で自動で付与される（受け取り忘れで消えない）。
      </p>
      <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
        🤝 パーティアシスト：クエストを1件だけ指定でき、指定したクエストは
        デュオ／スクワッドの味方ボットのキル・ダメージも進捗に数える。
        指定は保存され、次に開いたときも残る。本家はフィル（マッチメイキングで
        補充された味方）を対象外としているが、xcord の味方は全員ボットの
        ため簡易版として数える。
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
      {/* BP-43（Infinite S1）：その日の初回デイリー完了で ＋20,000 XP。 */}
      <p
        data-testid="fortnite-daily-bonus"
        style={{ margin: "0 0 8px", color: "#ffd54f", fontSize: 13 }}
      >
        初回完了ボーナス：その日最初のデイリー完了で＋
        {dailyBonus.xp.toLocaleString()} XP
        {dailyBonus.grantedToday ? "（本日受取済み）" : "（本日まだ未受取）"}
      </p>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
          gap: 12,
          marginBottom: 16,
        }}
      >
        {daily.map((q) => (
          <QuestCard
            key={q.def.id}
            q={q}
            onClaim={handleClaim}
            isAssist={assistId === q.def.id}
            onSetAssist={handleSetAssist}
            onClearAssist={handleClearAssist}
          />
        ))}
      </div>

      <h3 style={{ margin: "0 0 8px", fontSize: 17 }}>ウィークリークエスト</h3>
      {weeklyWeeks.map((week) => (
        <div key={week.weekKey} style={{ marginBottom: 12 }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: "#ffd54f", marginBottom: 6 }}>
            {week.isCurrentWeek ? `今週（${week.weekLabel}）` : `過去の週（${week.weekLabel}）`}
          </div>
          {/* BP-49（Infinite S1）：ウィークリー・ボーナスゴール。
              1件目・3件目完了で各＋20,000 XP、5件目完了でアイテム。
              BP-51：Week 2 は 1・2件目で XP、3件目でアイテム。 */}
          {weeklyBonus[week.weekKey] ? (
            <div
              data-testid={`fortnite-weekly-bonus-${week.weekKey}`}
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 8,
                marginBottom: 8,
                fontSize: 13,
              }}
            >
              <span style={{ color: "#b9c0d0" }}>
                ボーナスゴール（{weeklyBonus[week.weekKey].completedCount}/
                {week.quests.length}件完了）：
              </span>
              {weeklyBonus[week.weekKey].goals.map((g) => (
                <span
                  key={g.milestone}
                  style={{
                    color: g.reached ? "#4caf50" : "#b9c0d0",
                    fontWeight: g.reached ? 700 : 400,
                  }}
                >
                  {g.reached ? "✓ " : "○ "}
                  {g.label}
                </span>
              ))}
            </div>
          ) : null}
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
              return (
                <QuestCard
                  key={def.id}
                  q={q}
                  onClaim={handleClaim}
                  isAssist={assistId === def.id}
                  onSetAssist={handleSetAssist}
                  onClearAssist={handleClearAssist}
                />
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
