-- 2026-11-20 日次スイープ Gartic クライアント #7/#9
-- #7: キックされたプレイヤーの再参加拒否用フラグ (GamePlayer.kickedAt)
-- #9: ゲーム開催通知 (game_hosted) の ON/OFF 設定 (User.notifyGameHosted)
ALTER TABLE "GamePlayer" ADD COLUMN "kickedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "notifyGameHosted" BOOLEAN NOT NULL DEFAULT true;
