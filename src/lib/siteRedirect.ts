// サイト移転案内（管理画面で設定）の共通ロジック。
// 2つのURLを行き来する運用のため、管理者が「リンク表示」または
// 「リダイレクト」を設定できる。両サイトが同じDBを共有しても、
// 移動先ホストと現在のホストが同じ場合は何も出さない（往復ループ防止）。
export type SiteRedirectMode = "off" | "link" | "redirect";

export interface SiteRedirectSetting {
  mode: SiteRedirectMode;
  targetUrl: string;
  message: string;
  delaySeconds: number;
  updatedAt: string | null;
}

export const SITE_REDIRECT_DEFAULT: SiteRedirectSetting = {
  mode: "off",
  targetUrl: "",
  message: "",
  delaySeconds: 3,
  updatedAt: null,
};

export function validateSiteRedirectInput(input: {
  mode?: unknown;
  targetUrl?: unknown;
  message?: unknown;
  delaySeconds?: unknown;
}): { ok: true; value: Omit<SiteRedirectSetting, "updatedAt"> } | { ok: false; error: string } {
  const mode = input.mode;
  if (mode !== "off" && mode !== "link" && mode !== "redirect") {
    return { ok: false, error: "モードが不正です" };
  }
  const message = String(input.message ?? "").trim().slice(0, 200);
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(message)) {
    return { ok: false, error: "表示文に制御文字は使用できません" };
  }
  const delayRaw = Number(input.delaySeconds ?? 3);
  if (!Number.isFinite(delayRaw)) return { ok: false, error: "秒数が不正です" };
  const delaySeconds = Math.min(30, Math.max(0, Math.round(delayRaw)));

  const targetUrl = String(input.targetUrl ?? "").trim().slice(0, 2048);
  if (mode === "off") {
    // オフのときはURL未入力でも保存できる（下書き保持のため入力があれば検証だけする）
    if (targetUrl) {
      const checked = checkHttpsUrl(targetUrl);
      if (!checked.ok) return { ok: false, error: (checked as { error: string }).error };
      return { ok: true, value: { mode, targetUrl: (checked as { url: string }).url, message, delaySeconds } };
    }
    return { ok: true, value: { mode, targetUrl: "", message, delaySeconds } };
  }
  if (!targetUrl) return { ok: false, error: "移動先URLを入力してください" };
  const checked = checkHttpsUrl(targetUrl);
  if (!checked.ok) return { ok: false, error: (checked as { error: string }).error };
  return { ok: true, value: { mode, targetUrl: (checked as { url: string }).url, message, delaySeconds } };
}

function checkHttpsUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "移動先URLが不正です" };
  }
  if (url.protocol !== "https:") return { ok: false, error: "移動先URLはhttpsのみ許可されています" };
  if (!url.hostname || url.username || url.password) {
    return { ok: false, error: "移動先URLが不正です" };
  }
  return { ok: true, url: url.toString() };
}

// バナー／リダイレクトを出してよいか。
// - オフ、URL不正: 出さない
// - /admin 配下: 出さない（管理者が設定を直せなくなる事故防止）
// - 移動先ホスト == 現在のホスト: 出さない（共有DBでの往復ループ防止）
export function shouldShowSiteRedirect(
  setting: Pick<SiteRedirectSetting, "mode" | "targetUrl">,
  currentHost: string,
  pathname: string
): boolean {
  if (setting.mode !== "link" && setting.mode !== "redirect") return false;
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return false;
  let target: URL;
  try {
    target = new URL(setting.targetUrl);
  } catch {
    return false;
  }
  if (target.protocol !== "https:") return false;
  const host = currentHost.split(":")[0].toLowerCase();
  if (target.hostname.toLowerCase() === host) return false;
  return true;
}
