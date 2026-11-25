"use client";
// フォートナイトのバトルパス画面（D班）。
// 現在のティア・XPバー・20ティアの報酬一覧を表示し、
// 到達済み・未受取の報酬を受け取れる。課金はなし。
import { useCallback, useEffect, useState } from "react";
import { RARITY_COLORS } from "@/lib/fortniteTypes";
import { getSkinById } from "@/lib/fortniteCosmetics";
import { getVCoinBalance } from "@/lib/fortniteCurrency";
import {
  BP_PAGES,
  BP_SEASON_NAME,
  BP_TIERS,
  XP_PER_TIER,
  claimTierReward,
  getBattlePassPages,
  getBattlePassProgress,
  getBattlePassRewards,
  getPageUnlockLabel,
  getTierClaimBlockReason,
  isTierClaimable,
  type BattlePassPageStatus,
  type BattlePassReward,
} from "@/lib/fortniteBattlePass";
import FortniteSkinFigure from "./FortniteSkinFigure";

export default function FortniteBattlePass(): React.JSX.Element {
  const [xp, setXp] = useState(0);
  const [tier, setTier] = useState(1);
  const [claimedTiers, setClaimedTiers] = useState<number[]>([]);
  const [rewards, setRewards] = useState<BattlePassReward[]>([]);
  const [pages, setPages] = useState<BattlePassPageStatus[]>([]);
  const [balance, setBalance] = useState(0);
  const [message, setMessage] = useState("");

  const refresh = useCallback(() => {
    const p = getBattlePassProgress();
    setXp(p.xp);
    setTier(p.tier);
    setClaimedTiers(p.claimedTiers);
    setRewards(getBattlePassRewards());
    setPages(getBattlePassPages());
    setBalance(getVCoinBalance());
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const handleClaim = (t: number) => {
    if (claimTierReward(t)) {
      setMessage(`ティア ${t} の報酬を受け取りました！`);
    } else {
      setMessage(getTierClaimBlockReason(t) ?? "受け取れませんでした");
    }
    refresh();
  };

  const xpInTier = tier >= BP_TIERS ? XP_PER_TIER : xp - (tier - 1) * XP_PER_TIER;
  const xpPct = Math.min(100, Math.max(0, (xpInTier / XP_PER_TIER) * 100));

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
        試合・クエストで XP を稼いでティアを上げ、報酬を受け取ろう。
        報酬はページごとに並ぶ。次のページは報酬を受け取るかティアを
        上げると解放される。各ページのスキンは特別報酬で、そのページの
        他の報酬をすべて受け取ると解放される。
      </p>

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
          ? `XP ${xp.toLocaleString()}（全ティア到達）`
          : `次のティアまで ${xpInTier} / ${XP_PER_TIER} XP`}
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
                const claimable = isTierClaimable(r.tier, { tier, claimedTiers });
                const blockReason = claimed
                  ? null
                  : getTierClaimBlockReason(r.tier, { tier, claimedTiers });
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
                        受け取る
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
    </div>
  );
}
