-- 2026-12-15 日次スイープ #1: 非公開チャンネルの閲覧許可を canView 列に分離する。
-- 従来は ChannelRoleAccess / ChannelMemberAccess の「行の存在」自体が閲覧許可
-- だったため、SEND_MESSAGES 拒否などの権限上書きだけを付けたロール／メンバー
-- にも閲覧権が付いてしまった。今後は上書きだけの行を canView=false で作る。
-- 既存行は DEFAULT true で従来どおり閲覧許可として扱う（意味を壊さない。
-- 既存の「上書きだけの行」は閲覧許可＋上書きの行と判別できないため、
-- 管理者が権限モーダルで外すまで閲覧許可のまま残る）。
ALTER TABLE "ChannelRoleAccess" ADD COLUMN IF NOT EXISTS "canView" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "ChannelMemberAccess" ADD COLUMN IF NOT EXISTS "canView" BOOLEAN NOT NULL DEFAULT true;
