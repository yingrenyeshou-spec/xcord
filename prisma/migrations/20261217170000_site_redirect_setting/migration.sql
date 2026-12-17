-- サイト移転案内設定 (2026-12-17): 管理画面からリンク表示／リダイレクトを設定する。
CREATE TABLE IF NOT EXISTS "SiteRedirectSetting" (
    "id" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'off',
    "targetUrl" TEXT NOT NULL DEFAULT '',
    "message" TEXT NOT NULL DEFAULT '',
    "delaySeconds" INTEGER NOT NULL DEFAULT 3,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SiteRedirectSetting_pkey" PRIMARY KEY ("id")
);
