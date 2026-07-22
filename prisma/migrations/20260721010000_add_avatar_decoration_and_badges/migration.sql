-- Nitro風のアバターデコレーション(アバター周りのリング演出)と、装備制のプロフィールバッジを追加
ALTER TABLE "User" ADD COLUMN "avatarDecoration" TEXT;
ALTER TABLE "User" ADD COLUMN "badges" TEXT[] NOT NULL DEFAULT '{}';
