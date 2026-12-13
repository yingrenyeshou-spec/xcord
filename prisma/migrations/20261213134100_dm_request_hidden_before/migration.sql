-- 2026-12-13 1341 #3: DM申請の取り消し (cancelled) を却下と分け、
-- 取消・却下時点より前に送られたメッセージが再申請・承認後に
-- 受信者へ復活しないよう境界時刻を記録する。
-- DMRequest.hiddenBeforeAt: この時刻以前に fromUser が送った分は
-- toUser へ出さない (送信者本人は閲覧可)。status は String のため
-- "cancelled" の追加に列変更は不要。
-- 適用方法: `npx prisma migrate deploy` (Render のデプロイ時)。
-- コード側は同バッチで一緒に送ること (列が無いと DMRequest を読む
-- 経路が失敗する)。
ALTER TABLE "DMRequest" ADD COLUMN "hiddenBeforeAt" TIMESTAMP(3);
