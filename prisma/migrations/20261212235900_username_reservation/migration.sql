-- 2026-12-12 連続スイープ 2341 #23: 改名で手放した旧 username を
-- 30日間予約する UsernameReservation テーブルを追加する。
-- コード側 (src/lib/usernameReservation.ts) は生 SQL + ベスト
-- エフォートのため、このマイグレーション未適用でも登録・改名は
-- 止まらない (予約が効かないだけ)。
-- 適用方法: `npx prisma migrate deploy` (Render のデプロイ時)。

-- CreateTable
CREATE TABLE "UsernameReservation" (
    "username" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UsernameReservation_pkey" PRIMARY KEY ("username")
);

-- CreateIndex
CREATE INDEX "UsernameReservation_userId_idx" ON "UsernameReservation"("userId");

-- CreateIndex
CREATE INDEX "UsernameReservation_expiresAt_idx" ON "UsernameReservation"("expiresAt");
