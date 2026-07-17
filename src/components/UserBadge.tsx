"use client";
import { BadgeCheck, Check, Lock } from "lucide-react";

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
          className="relative inline-flex items-center justify-center rounded-full shrink-0"
          style={{ width: size, height: size, color: badgeColor || undefined }}
        >
          {/* バッジの塗り形状(同色で縁取りも塗りつぶすので中のチェックは見えなくてよい) */}
          <BadgeCheck size={size} fill="currentColor" stroke="currentColor" strokeWidth={1.8} className="absolute inset-0" />
          {/* 白いチェックマークを上に重ねて視認できるようにする */}
          <Check size={Math.max(8, Math.round(size * 0.56))} strokeWidth={3} className="relative text-white" />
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
