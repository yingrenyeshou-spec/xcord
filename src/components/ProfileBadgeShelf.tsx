"use client";
import { computeUserBadgeIds, BADGE_META } from "@/lib/badges";
import { BADGE_ICONS } from "./badgeIcons";

// Discordのプロフィールバッジ演出をイメージした、ホバーで名前が出るバッジの並び。
// スタッフ/アーリーサポーターは自動判定、それ以外は設定画面で装備したものが表示される。
export default function ProfileBadgeShelf({
  user,
  size = 22,
  className = "",
}: {
  user: { isAdmin?: boolean | null; createdAt?: string | Date | null; badges?: string[] | null } | null | undefined;
  size?: number;
  className?: string;
}) {
  if (!user) return null;
  const ids = computeUserBadgeIds(user);
  if (ids.length === 0) return null;

  return (
    <div className={`flex items-center gap-1.5 flex-wrap ${className}`}>
      {ids.map((id, i) => {
        const meta = BADGE_META[id];
        const Icon = BADGE_ICONS[id];
        if (!meta || !Icon) return null;
        return (
          <span
            key={`${id}-${i}`}
            tabIndex={0}
            className="badge-chip"
            style={{ width: size, height: size, background: meta.bg, color: meta.fg }}
          >
            <Icon size={Math.max(10, Math.round(size * 0.58))} strokeWidth={2.3} />
            <span className="badge-tooltip">{meta.label}</span>
          </span>
        );
      })}
    </div>
  );
}
