"use client";
import { BadgeCheck, Lock } from "lucide-react";

export default function UserBadge({
  isPrivate,
  isVerified,
  isAdmin,
  size = 14,
  className = "",
}: {
  isPrivate?: boolean | null;
  isVerified?: boolean | null;
  isAdmin?: boolean | null;
  size?: number;
  className?: string;
}) {
  const badgeColor = isAdmin ? "#f5c542" : isVerified ? "#1d9bf0" : null;

  return (
    <span className={`inline-flex items-center gap-1 align-middle ${className}`}>
      {(isVerified || isAdmin) && (
        <span
          title={isAdmin ? "管理アカウント" : "認証済みアカウント"}
          className="inline-flex items-center justify-center rounded-full"
          style={{ color: badgeColor || undefined }}
        >
          <BadgeCheck size={size} fill="currentColor" strokeWidth={1.8} />
        </span>
      )}
      {isPrivate && (
        <span title="鍵アカウント" className="inline-flex items-center justify-center text-muted">
          <Lock size={Math.max(12, size - 1)} strokeWidth={2} />
        </span>
      )}
    </span>
  );
}
