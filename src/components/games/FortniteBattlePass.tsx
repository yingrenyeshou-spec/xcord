"use client";
// フォートナイトのバトルパス画面（D班）。
// 現在のティア・XPバー・20ティアの報酬一覧を表示し、
// 到達済み・未受取の報酬を受け取れる。課金はなし。
import { useCallback, useEffect, useState } from "react";
import { RARITY_COLORS } from "@/lib/fortniteTypes";
import { getSkinById } from "@/lib/fortniteCosmetics";
import { getVCoinBalance } from "@/lib/fortniteCurrency";
// シーズン表示（1902 #1）：バトルパス画面にもシーズン終了日を出す。
import { getSeasonDisplay, type FortniteSeasonDisplay } from "@/lib/fortniteSeason";
import {
  BP_SEASON_NAME,
  BP_TIERS,
  MAIN_REWARD_STAR_COST,
  XP_PER_TIER,
  claimBonusReward,
  claimTierReward,
  equipBattlePassReward,
  getAutoClaim,
  getBattlePassPages,
  getBattlePassProgress,
  getBattlePassRewards,
  getBonusClaimBlockReason,
  getBonusRewards,
  getPageUnlockLabel,
  getTierClaimBlockReason,
  isBonusPageUnlocked,
  isBonusRewardClaimable,
  isTierClaimable,
  setAutoClaim,
  type BattlePassBonusReward,
  type BattlePassPageStatus,
  type BattlePassReward,
} from "@/lib/fortniteBattlePass";
import FortniteSkinFigure from "./FortniteSkinFigure";
import {
  INFINITE_TRACK_REWARDS,
  loadInfiniteStreak,
} from "@/lib/fortniteInfiniteTrack";

/** 受け取り直後の報酬（「装備する」ボタン用）。 */
type LastClaimed =
  | { kind: "tier"; reward: BattlePassReward }
  | { kind: "bonus"; reward: BattlePassBonusReward };

export default function FortniteBattlePass(): React.JSX.Element {
  const [xp, setXp] = useState(0);
  const [tier, setTier] = useState(1);
  const [level, setLevel] = useState(1);
  const [battleStars, setBattleStars] = useState(0);
  const [claimedTiers, setClaimedTiers] = useState<number[]>([]);
  const [claimedBonus, setClaimedBonus] = useState<string[]>([]);
  const [rewards, setRewards] = useState<BattlePassReward[]>([]);
  const [bonusRewards, setBonusRewards] = useState<BattlePassBonusReward[]>([]);
  const [bonusUnlocked, setBonusUnlocked] = useState(false);
  const [pages, setPages] = useState<BattlePassPageStatus[]>([]);
  const [balance, setBalance] = useState(0);
  const [message, setMessage] = useState("");
  const [lastClaimed, setLastClaimed] = useState<LastClaimed | null>(null);
  /** パス報酬の自動受け取り（19巡 新-2。オンだと解放された報酬を自動で受け取る）。 */
  const [autoClaim, setAutoClaimState] = useState(false);
  /** シーズン表示（1902 #1）：名前・テーマ＋終了日＋残り日数。 */
  const [season, setSeason] = useState<FortniteSeasonDisplay>(() =>
    getSeasonDisplay(),
  );

  const refresh = useCallback(() => {
    const p = getBattlePassProgress();
    setXp(p.xp);
    setTier(p.tier);
    setLevel(p.level);
    setBattleStars(p.battleStars);
    setClaimedTiers(p.claimedTiers);
    setClaimedBonus(p.claimedBonus);
    setRewards(getBattlePassRewards());
    setBonusRewards(getBonusRewards());
    setBonusUnlocked(isBonusPageUnlocked(p));
    setPages(getBattlePassPages());
    setBalance(getVCoinBalance());
    setSeason(getSeasonDisplay());
    setAutoClaimState(getAutoClaim());
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const handleClaim = (t: number) => {
    if (claimTierReward(t)) {
      const reward = getBattlePassRewards().find((r) => r.tier === t);
      setMessage(`ティア ${t} の報酬を受け取りました！`);
      setLastClaimed(reward ? { kind: "tier", reward } : null);
    } else {
      setMessage(getTierClaimBlockReason(t) ?? "受け取れませんでした");
      setLastClaimed(null);
    }
    refresh();
  };

  const handleBonusClaim = (id: string) => {
    if (claimBonusReward(id)) {
      const reward = getBonusRewards().find((r) => r.id === id);
      setMessage(`ボーナス報酬「${reward?.label ?? id}」を受け取りました！`);
      setLastClaimed(reward ? { kind: "bonus", reward } : null);
    } else {
      setMessage(getBonusClaimBlockReason(id) ?? "受け取れませんでした");
      setLastClaimed(null);
    }
    refresh();
  };

  /** パス報酬の自動受け取りのオン／オフ（19巡 新-2）。 */
  const handleAutoClaimToggle = () => {
    const next = !autoClaim;
    setAutoClaim(next);
    setAutoClaimState(next);
    setMessage(
      next
        ? "自動受け取りをオンにしました。次の報酬が解放されたら自動で受け取ります。"
        : "自動受け取りをオフにしました。",
    );
  };

  // 0902 #10（バトルパス側）：受け取り直後にその場で装備する。
  const handleEquip = () => {
    if (!lastClaimed) return;
    if (equipBattlePassReward(lastClaimed.reward)) {
      setMessage(`「${lastClaimed.reward.label}」を装備しました！`);
    } else {
      setMessage("装備できませんでした（Vコインなど装備対象のない報酬です）");
    }
    setLastClaimed(null);
  };

  const xpInLevel = xp - (level - 1) * XP_PER_TIER;
  // E-08：次のティアまでの「残りXP」。従来は xpInLevel（今のティアで稼いだXP）
  // を「次のティアまで」と表示しており、バー（進捗）と文字が矛盾していた。
  const xpToNextTier = XP_PER_TIER - xpInLevel;
  const xpPct = Math.min(100, Math.max(0, (xpInLevel / XP_PER_TIER) * 100));
  const progressArg = { tier, claimedTiers, battleStars };
  const bonusProgressArg = { claimedTiers, claimedBonus, battleStars };
  const mainClaimedCount = claimedTiers.length;

  return (
    <div
      data-testid="fortnite-battlepass"
      style={{
        padding: 16,
        maxWidth: 720,
        margin: "0 auto",
        color: "#fff",
        background: "#1b1f2a",
        borderRadius: 12,
      }}
    >
      <h2 style={{ margin: "0 0 4px", fontSize: 22 }}>
        バトルパス（{BP_SEASON_NAME}）
      </h2>
      <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
        試合・クエストで XP を稼いでレベルを上げ、バトルスターを集めて
        報酬を受け取ろう。1レベル＝1スター、メイン報酬1個＝1スター。
        報酬はページごとに並ぶ。次のページは報酬を受け取るかティアを
        上げると解放される。解放済みページ内の報酬は好きな順番で受け取れる。
        メイン報酬をすべて受け取るとボーナス報酬ページが開く
        （ボーナス報酬1個＝2スター）。ティア20到達後もレベルは上がり
        続け、スターを稼いでボーナス報酬を受け取れる。
      </p>

      {/* シーズン表示（1902 #1）：シーズン名・テーマ＋終了日＋残り日数。
          クエスト画面の表示（シーズン番号・終了日・残り週数）と同一の
          getSeasonDisplay を使うため矛盾しない。 */}
      <div
        data-testid="fortnite-bp-season"
        style={{
          marginBottom: 12,
          padding: "8px 12px",
          background: "#2a3040",
          borderRadius: 8,
          fontSize: 14,
          lineHeight: 1.6,
        }}
      >
        <div style={{ fontWeight: 800 }}>
          シーズン{season.seasonIndex}「{season.name}」
          <span style={{ fontWeight: 400, color: "#b9c0d0" }}>
            {" "}— {season.theme}
          </span>
        </div>
        <div style={{ color: "#ffd54f" }}>
          シーズン終了：{season.endLabel}まであと{season.daysLeft}日
          （あと{season.weeksLeft}週）
        </div>
      </div>

      {/* パス報酬の自動受け取り（19巡 新-2）。オンだと次の報酬が解放されたら自動で受け取る。 */}
      <div
        data-testid="fortnite-bp-auto-claim"
        style={{
          marginBottom: 12,
          padding: "8px 12px",
          background: "#2a3040",
          borderRadius: 8,
          fontSize: 14,
          display: "flex",
          alignItems: "center",
          gap: 10,
        }}
      >
        <button
          type="button"
          data-testid="fortnite-bp-auto-claim-toggle"
          aria-pressed={autoClaim}
          onClick={handleAutoClaimToggle}
          style={{
            padding: "6px 14px",
            borderRadius: 999,
            border: autoClaim ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
            background: autoClaim ? "rgba(255,213,79,0.25)" : "transparent",
            color: "#fff",
            cursor: "pointer",
            fontSize: 13,
            fontWeight: 700,
            flexShrink: 0,
          }}
        >
          {autoClaim ? "自動受け取り：オン" : "自動受け取り：オフ"}
        </button>
        <span style={{ color: "#b9c0d0", fontSize: 13, lineHeight: 1.5 }}>
          オンにすると、次の報酬が解放されたら自動で受け取ります。
        </span>
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          marginBottom: 12,
          padding: "8px 12px",
          background: "#2a3040",
          borderRadius: 8,
        }}
      >
        <span style={{ fontSize: 18, fontWeight: "bold" }}>
          ティア {tier}
          <span style={{ color: "#b9c0d0", fontSize: 13 }}>
            {" "}
            / {BP_TIERS}
          </span>
          {level > BP_TIERS ? (
            <span style={{ color: "#b9c0d0", fontSize: 13 }}>
              {" "}
              （レベル {level}）
            </span>
          ) : null}
        </span>
        <span style={{ fontSize: 14, color: "#ffd54f" }}>
          ⭐ {battleStars.toLocaleString()} バトルスター
        </span>
        <span style={{ fontSize: 14, color: "#ffd54f" }}>
          🪙 {balance.toLocaleString()} Vコイン
        </span>
      </div>

      <div
        style={{
          height: 14,
          borderRadius: 999,
          background: "#2a3040",
          overflow: "hidden",
          marginBottom: 4,
        }}
      >
        <div
          style={{
            height: "100%",
            width: `${xpPct}%`,
            background: "#ffd54f",
            borderRadius: 999,
          }}
        />
      </div>
      <div style={{ fontSize: 13, color: "#b9c0d0", marginBottom: 12 }}>
        {tier >= BP_TIERS
          ? `XP ${xp.toLocaleString()}（全ティア到達・レベル ${level}・次のレベルまであと ${xpToNextTier.toLocaleString()} XP（進捗 ${xpInLevel.toLocaleString()} / ${XP_PER_TIER.toLocaleString()} XP））`
          : `次のティアまであと ${xpToNextTier.toLocaleString()} XP（進捗 ${xpInLevel.toLocaleString()} / ${XP_PER_TIER.toLocaleString()} XP）`}
      </div>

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
          {lastClaimed && lastClaimed.reward.type !== "vcoins" ? (
            <button
              type="button"
              data-testid="fortnite-bp-equip"
              onClick={handleEquip}
              style={{
                marginLeft: 12,
                padding: "6px 14px",
                borderRadius: 8,
                border: "none",
                background: "#4caf50",
                color: "#fff",
                fontWeight: "bold",
                cursor: "pointer",
              }}
            >
              装備する
            </button>
          ) : null}
        </p>
      ) : null}

      {/* ページごとに報酬を並べる（2302 #1）。 */}
      {pages.map((pageStatus) => {
        const pageRewards = rewards.filter((r) => r.page === pageStatus.def.page);
        const unlockLabel = getPageUnlockLabel(pageStatus.def);
        return (
          <div key={pageStatus.def.page} style={{ marginBottom: 20 }}>
            <div
              data-testid={`fortnite-bp-page-${pageStatus.def.page}`}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                marginBottom: 8,
                flexWrap: "wrap",
              }}
            >
              <span style={{ fontSize: 17, fontWeight: 800 }}>
                ページ {pageStatus.def.page}
              </span>
              <span style={{ fontSize: 13, color: "#b9c0d0" }}>
                受取済み {pageStatus.claimedCount} / {pageStatus.totalCount}
              </span>
              {pageStatus.unlocked ? (
                <span style={{ fontSize: 13, color: "#4caf50", fontWeight: 700 }}>
                  解放済み
                </span>
              ) : (
                <span style={{ fontSize: 13, color: "#ffb74d" }}>
                  🔒 {unlockLabel}
                </span>
              )}
            </div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
                gap: 12,
              }}
            >
              {pageRewards.map((r) => {
                const reached = tier >= r.tier;
                const claimed = claimedTiers.includes(r.tier);
                const claimable = isTierClaimable(r.tier, progressArg);
                const blockReason = claimed
                  ? null
                  : getTierClaimBlockReason(r.tier, progressArg);
                const skin = r.type === "skin" && r.skinId ? getSkinById(r.skinId) : undefined;
                const rarityColor = skin ? RARITY_COLORS[skin.rarity] : "#ffd54f";
                return (
                  <div
                    key={r.tier}
                    data-testid={`fortnite-bp-tier-${r.tier}`}
                    style={{
                      border: `2px solid ${claimed ? "#4caf50" : reached ? rarityColor : "#3a4152"}`,
                      borderRadius: 10,
                      padding: 12,
                      background: reached ? "#232839" : "#1e2230",
                      opacity: pageStatus.unlocked && reached ? 1 : 0.6,
                    }}
                  >
                    <div style={{ fontSize: 13, color: "#b9c0d0" }}>
                      ティア {r.tier}
                      {r.isSpecial ? (
                        <span style={{ color: "#ffd54f", fontWeight: 700 }}> ★特別報酬</span>
                      ) : null}
                    </div>
                    {skin ? (
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "center",
                          margin: "8px 0",
                        }}
                      >
                        <FortniteSkinFigure skin={skin} scale={0.45} />
                      </div>
                    ) : null}
                    <div style={{ fontWeight: "bold", fontSize: 15 }}>{r.label}</div>
                    <div style={{ color: rarityColor, fontSize: 13, margin: "2px 0 8px" }}>
                      {r.type === "skin"
                        ? "スキン"
                        : r.type === "vcoins"
                          ? "Vコイン"
                          : r.type === "emote"
                            ? "エモート"
                            : r.type === "glider"
                              ? "グライダー"
                              : "ツルハシ"}
                      {" "}⭐{MAIN_REWARD_STAR_COST}
                    </div>
                    {claimed ? (
                      <div style={{ color: "#4caf50", fontWeight: "bold" }}>受取済み</div>
                    ) : claimable ? (
                      <button
                        type="button"
                        data-testid={`fortnite-bp-claim-${r.tier}`}
                        onClick={() => handleClaim(r.tier)}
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
                        ⭐{MAIN_REWARD_STAR_COST}で受け取る
                      </button>
                    ) : (
                      <div style={{ color: "#b9c0d0", fontSize: 13 }}>
                        {blockReason ?? "未到達"}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
      {/* ボーナス報酬ページ（0902 #7：メイン20個をすべて受け取ると開く）。 */}
      <div style={{ marginBottom: 20 }}>
        <div
          data-testid="fortnite-bp-bonus-page"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            marginBottom: 8,
            flexWrap: "wrap",
          }}
        >
          <span style={{ fontSize: 17, fontWeight: 800 }}>
            ボーナス報酬
          </span>
          <span style={{ fontSize: 13, color: "#b9c0d0" }}>
            受取済み {claimedBonus.length} / {bonusRewards.length}
          </span>
          {bonusUnlocked ? (
            <span style={{ fontSize: 13, color: "#4caf50", fontWeight: 700 }}>
              解放済み
            </span>
          ) : (
            <span style={{ fontSize: 13, color: "#ffb74d" }}>
              🔒 メイン報酬をすべて受け取ると解放（あと {BP_TIERS - mainClaimedCount} 個）
            </span>
          )}
        </div>
        {bonusUnlocked ? (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
              gap: 12,
            }}
          >
            {bonusRewards.map((r) => {
              const claimed = claimedBonus.includes(r.id);
              const claimable = isBonusRewardClaimable(r.id, bonusProgressArg);
              const blockReason = claimed
                ? null
                : getBonusClaimBlockReason(r.id, bonusProgressArg);
              const skin = r.type === "skin" && r.skinId ? getSkinById(r.skinId) : undefined;
              const rarityColor = skin ? RARITY_COLORS[skin.rarity] : "#ffd54f";
              return (
                <div
                  key={r.id}
                  data-testid={`fortnite-bp-bonus-${r.id}`}
                  style={{
                    border: `2px solid ${claimed ? "#4caf50" : rarityColor}`,
                    borderRadius: 10,
                    padding: 12,
                    background: "#232839",
                  }}
                >
                  <div style={{ fontSize: 13, color: "#b9c0d0" }}>
                    ボーナス報酬
                  </div>
                  {skin ? (
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "center",
                        margin: "8px 0",
                      }}
                    >
                      <FortniteSkinFigure skin={skin} scale={0.45} />
                    </div>
                  ) : null}
                  <div style={{ fontWeight: "bold", fontSize: 15 }}>{r.label}</div>
                  <div style={{ color: rarityColor, fontSize: 13, margin: "2px 0 8px" }}>
                    {r.type === "skin"
                      ? "スキン"
                      : r.type === "emote"
                        ? "エモート"
                        : r.type === "glider"
                          ? "グライダー"
                          : r.type === "pickaxe"
                            ? "ツルハシ"
                            : r.type === "contrail"
                              ? "コントレイル"
                              : r.type === "music"
                                ? "ロビー音楽"
                                : "スプレー"}
                    {" "}⭐{r.starCost}
                  </div>
                  {claimed ? (
                    <div style={{ color: "#4caf50", fontWeight: "bold" }}>受取済み</div>
                  ) : claimable ? (
                    <button
                      type="button"
                      data-testid={`fortnite-bp-bonus-claim-${r.id}`}
                      onClick={() => handleBonusClaim(r.id)}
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
                      ⭐{r.starCost}で受け取る
                    </button>
                  ) : (
                    <div style={{ color: "#b9c0d0", fontSize: 13 }}>
                      {blockReason ?? "受け取れません"}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

      {/* E-43（2026-12-17）：Infinite Progression Track。本家は
          Season > Infinite Royale。連勝で進む報酬トラックで、報酬は
          Infinite Starbloom 一式と Infinite Glitter エモート。
          解放に必要な連勝数は公式未確認のため、条件表示は出さない。 */}
      <div
        data-testid="fortnite-infinite-track"
        style={{
          marginTop: 20,
          padding: "12px 14px",
          background: "#2a3040",
          borderRadius: 8,
        }}
      >
        <div style={{ fontSize: 16, fontWeight: 800 }}>
          Infinite Progression Track
        </div>
        <div style={{ fontSize: 13, color: "#ffd54f", marginTop: 4 }}>
          現在 {loadInfiniteStreak().current} 連勝 ／ 自己ベスト{" "}
          {loadInfiniteStreak().best} 連勝
        </div>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))",
            gap: 10,
            marginTop: 10,
          }}
        >
          {INFINITE_TRACK_REWARDS.map((r) => (
            <div
              key={r.id}
              data-testid={`fortnite-infinite-track-${r.id}`}
              style={{
                padding: "10px 12px",
                background: "#1b1f2a",
                borderRadius: 8,
                fontSize: 13,
              }}
            >
              <div style={{ fontWeight: 700 }}>{r.label}</div>
              <div style={{ color: "#b9c0d0", marginTop: 2 }}>
                {r.kind === "skin"
                  ? "アウトフィット"
                  : r.kind === "pickaxe"
                    ? "ツルハシ"
                    : r.kind === "backBling"
                      ? "バックブリング"
                      : "エモート"}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
