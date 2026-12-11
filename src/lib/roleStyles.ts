import type { CSSProperties } from "react";

type RoleVisual = {
  color?: string | null;
  secondaryColor?: string | null;
  gradientEnabled?: boolean | null;
};

export function isGradientRole(role?: RoleVisual | null) {
  return !!(role?.color && role?.secondaryColor && role?.gradientEnabled);
}

// 2026-12-11 使いやすさ第1波 V-4: ロール色は管理者が自由に選べるため、白・黄色系は
// ライトテーマで、黒・紺系はダークテーマで名前が背景に溶けて読めなくなる。
// ロール色の指定そのものは変えず、表示時の色だけを調整する: 背景に対する
// コントラスト比が 4.5 未満の色は、現在のテーマに応じて読める側へ寄せる
// (ライトテーマなら黒へ、ダークテーマなら白へ)。4.5 以上の色はそのまま返す。

function parseHexColor(color: string): [number, number, number] | null {
  const m = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(color.trim());
  if (!m) return null;
  const hex = m[1];
  if (hex.length === 3) {
    return [
      parseInt(hex[0] + hex[0], 16),
      parseInt(hex[1] + hex[1], 16),
      parseInt(hex[2] + hex[2], 16),
    ];
  }
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(fg: [number, number, number], bg: [number, number, number]): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function toHex([r, g, b]: [number, number, number]): string {
  const h = (c: number) =>
    Math.round(Math.max(0, Math.min(255, c)))
      .toString(16)
      .padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

// 現在のテーマがライトかどうか。SSR 時や初回レンダーで未確定のときは null を返し、
// その場合は色を変えずに返す (誤った側へ寄せないため)。
// documentElement のテーマクラスを第一に、まだ適用されていない初回レンダーでは
// UiModeApplier が保存する localStorage の theme を見る。
function isLightTheme(): boolean | null {
  if (typeof document === "undefined") return null;
  const cls = document.documentElement.className || "";
  if (/(^|\s)light(\s|$)/.test(cls)) return true;
  if (/(^|\s)(dark|midnight|ocean|forest|rose)(\s|$)/.test(cls)) return false;
  try {
    const stored = localStorage.getItem("theme");
    if (stored) return stored === "light";
  } catch {
    // localStorage が使えない環境では未確定のままにする
  }
  return null;
}

// 名前が載る面の代表色。ライト時はサイドバー #f2f3f5、ダーク時は会話面 #313338。
// どちらも各テーマでコントラストが一番厳しくなる側の面に合わせてある。
const LIGHT_BG: [number, number, number] = [0xf2, 0xf3, 0xf5];
const DARK_BG: [number, number, number] = [0x31, 0x33, 0x38];

export function adjustRoleColorForContrast(color: string): string {
  const rgb = parseHexColor(color);
  if (!rgb) return color;
  const light = isLightTheme();
  if (light === null) return color;
  const bg = light ? LIGHT_BG : DARK_BG;
  if (contrastRatio(rgb, bg) >= 4.5) return color;
  const target: [number, number, number] = light ? [0, 0, 0] : [255, 255, 255];
  const mixed = (t: number): [number, number, number] => [
    rgb[0] + (target[0] - rgb[0]) * t,
    rgb[1] + (target[1] - rgb[1]) * t,
    rgb[2] + (target[2] - rgb[2]) * t,
  ];
  // 黒/白へ寄せる割合を二分探索し、コントラスト 4.5 を満たす最小の寄せ幅にする。
  // 判定は hex 化 (丸め) 後の色で行うため、返る色は必ず 4.5 以上になる。
  // 寄せ幅 1 (純黒/純白) は両背景で必ず 4.5 を満たすため、解は必ず存在する。
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    const rounded = parseHexColor(toHex(mixed(mid)));
    if (rounded && contrastRatio(rounded, bg) >= 4.5) hi = mid;
    else lo = mid;
  }
  return toHex(mixed(hi));
}

export function getRoleTextStyle(role?: RoleVisual | null): CSSProperties | undefined {
  if (!role?.color) return undefined;
  if (isGradientRole(role)) {
    return {
      ['--role-color-a' as any]: adjustRoleColorForContrast(role.color),
      ['--role-color-b' as any]: adjustRoleColorForContrast(role.secondaryColor ?? role.color),
    } as CSSProperties;
  }
  return { color: adjustRoleColorForContrast(role.color) };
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
      ['--role-color-a' as any]: adjustRoleColorForContrast(role.color),
      ['--role-color-b' as any]: adjustRoleColorForContrast(role.secondaryColor ?? role.color),
      color: adjustRoleColorForContrast(role.color),
      borderColor: 'transparent',
    } as CSSProperties;
  }
  return { color: adjustRoleColorForContrast(role.color), borderColor: role.color, background: 'rgba(255,255,255,.02)' };
}
