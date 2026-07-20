import type { CSSProperties } from "react";

type RoleVisual = {
  color?: string | null;
  secondaryColor?: string | null;
  gradientEnabled?: boolean | null;
};

export function isGradientRole(role?: RoleVisual | null) {
  return !!(role?.color && role?.secondaryColor && role?.gradientEnabled);
}

export function getRoleTextStyle(role?: RoleVisual | null): CSSProperties | undefined {
  if (!role?.color) return undefined;
  if (isGradientRole(role)) {
    return {
      ['--role-color-a' as any]: role.color,
      ['--role-color-b' as any]: role.secondaryColor,
    } as CSSProperties;
  }
  return { color: role.color };
}

export function getRoleSwatchStyle(role?: RoleVisual | null): CSSProperties | undefined {
  if (!role?.color) return undefined;
  if (isGradientRole(role)) {
    return {
      ['--role-color-a' as any]: role.color,
      ['--role-color-b' as any]: role.secondaryColor,
    } as CSSProperties;
  }
  return { background: role.color };
}

export function getRoleBadgeStyle(role?: RoleVisual | null): CSSProperties | undefined {
  if (!role?.color) return undefined;
  if (isGradientRole(role)) {
    return {
      ['--role-color-a' as any]: role.color,
      ['--role-color-b' as any]: role.secondaryColor,
      color: role.color,
      borderColor: 'transparent',
    } as CSSProperties;
  }
  return { color: role.color, borderColor: role.color, background: 'rgba(255,255,255,.02)' };
}
