-- テトリス・ゲスト戦闘力の引き継ぎ (claim) 済み時刻 (2026-12-18)。
-- ログイン後にゲストの戦績をアカウントへ1回だけ移せるようにする。
-- guestClaimedAt が立っているアカウントは二度と claim できない。
-- 既存行は未 claim 扱い (NULL) のまま。

ALTER TABLE "TetrisRating" ADD COLUMN "guestClaimedAt" TIMESTAMP(3);

-- テトリス・ゲスト戦闘力の救済申請 (2026-12-18)。
-- 旧 guestId を失った人が旧ゲスト名を申告して統合を申請する。
-- guestId の生値は保存せず sha256 ハッシュだけを保存する。

CREATE TABLE "TetrisGuestRecoveryRequest" (
    "id" TEXT NOT NULL,
    "oldGuestKeyHash" TEXT NOT NULL,
    "newGuestKeyHash" TEXT NOT NULL,
    "oldDisplayName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "autoApproved" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,

    CONSTRAINT "TetrisGuestRecoveryRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "TetrisGuestRecoveryRequest_status_createdAt_idx" ON "TetrisGuestRecoveryRequest"("status", "createdAt");
CREATE INDEX "TetrisGuestRecoveryRequest_newGuestKeyHash_status_idx" ON "TetrisGuestRecoveryRequest"("newGuestKeyHash", "status");
CREATE INDEX "TetrisGuestRecoveryRequest_oldGuestKeyHash_idx" ON "TetrisGuestRecoveryRequest"("oldGuestKeyHash");
