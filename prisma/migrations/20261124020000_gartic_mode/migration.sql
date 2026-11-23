-- 2026-11-24 伝言ゲームのモード (G-01/G-02/G-04/G-06/G-07/G-09)。
-- Game に mode・customPrompts・drawSeconds・guessSeconds を追加する。
-- 既存行は mode="normal"・customPrompts=""・秒数 null (= roundLength を使う) になり、
-- 従来の Normal モードの動作は変わらない。
ALTER TABLE "Game" ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'normal';
ALTER TABLE "Game" ADD COLUMN "customPrompts" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Game" ADD COLUMN "drawSeconds" INTEGER;
ALTER TABLE "Game" ADD COLUMN "guessSeconds" INTEGER;
