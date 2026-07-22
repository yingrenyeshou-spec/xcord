"use client";
import { Sparkles, Gem, Bug, Code2, PartyPopper, ShieldCheck, Star, type LucideIcon } from "lucide-react";

// lib/badges.ts のバッジIDとアイコンの対応(クライアント専用)
export const BADGE_ICONS: Record<string, LucideIcon> = {
  staff: ShieldCheck,
  nitro: Sparkles,
  booster: Gem,
  bug_hunter: Bug,
  active_dev: Code2,
  hypesquad: PartyPopper,
  og: Star,
};
