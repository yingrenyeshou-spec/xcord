"use client";
// フォートナイトのスキンの姿を表示する共有コンポーネント（2026-11-25 2302 #7）。
// 本家はショップもバトルパスもスキンの姿で表示するが、xcord は色の帯だけ
// だったため、ロビーのプレビューと同じ「色付き div で組んだ簡易キャラ」
// を小さいサイズでも使える形にした。3Dレンダーや公式アートは存在しない
// ため、姿はロビーと同じ箱キャラ表現（シャツ・ズボン・肌・アクセントの
// 4色）で描く。でっち上げのアートは使わない。
// ロビー（FortniteLobby.tsx）の CssSkinPreview と同じ形で、scale で
// 大きさを変えられる。ロビーのフォールバック表示もこれを使う。
import type { FortniteSkin } from "@/lib/fortniteCosmetics";

/**
 * スキンの簡易キャラ（色付き div）。
 * scale=1 でロビーと同じ 280×340。ショップ・バトルパスのカードでは
 * scale 0.4〜0.5 程度で使う。
 */
export default function FortniteSkinFigure({
  skin,
  scale = 1,
}: {
  skin: FortniteSkin;
  scale?: number;
}): React.JSX.Element {
  const s = (v: number) => Math.max(1, Math.round(v * scale));
  return (
    <div
      aria-label={`${skin.name}のプレビュー`}
      style={{
        width: s(280),
        height: s(340),
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "flex-end",
        paddingBottom: s(28),
        gap: 0,
        flexShrink: 0,
      }}
    >
      {/* 頭＋アクセントのバンド */}
      <div
        style={{
          width: s(84),
          height: s(14),
          background: skin.accentColor,
          borderRadius: `${s(7)}px ${s(7)}px 0 0`,
        }}
      />
      <div
        style={{
          width: s(84),
          height: s(70),
          background: skin.skinColor,
          borderRadius: s(6),
        }}
      />
      {/* 胴体＋アクセントのライン */}
      <div
        style={{
          width: s(124),
          height: s(110),
          background: skin.shirtColor,
          borderRadius: s(8),
          marginTop: s(6),
          position: "relative",
        }}
      >
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: s(18),
            height: s(12),
            background: skin.accentColor,
            opacity: 0.85,
          }}
        />
      </div>
      {/* 脚 */}
      <div style={{ display: "flex", gap: s(10), marginTop: s(6) }}>
        <div
          style={{
            width: s(48),
            height: s(96),
            background: skin.pantsColor,
            borderRadius: `0 0 ${s(6)}px ${s(6)}px`,
          }}
        />
        <div
          style={{
            width: s(48),
            height: s(96),
            background: skin.pantsColor,
            borderRadius: `0 0 ${s(6)}px ${s(6)}px`,
          }}
        />
      </div>
    </div>
  );
}
