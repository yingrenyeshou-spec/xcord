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
      {/* 頭：肌色の箱に顔（目・眉・口・ほっぺ）を付ける。Team B 2026-11-26。
          顔なしだとカオナシに見えるため、白目＋真っ黒な瞳・眉・笑い口を追加。
          3D 側の顔ビルダー（@/lib/fortniteFace）と色の方針を揃えている
          （瞳 #1a1a1a、眉 #3a2a1a、口 #7a2e2e、ほっぺ #f2a0a0）。 */}
      <div
        style={{
          width: s(84),
          height: s(70),
          background: skin.skinColor,
          borderRadius: s(6),
          position: "relative",
        }}
      >
        {/* 眉 */}
        <div
          style={{
            position: "absolute",
            top: s(13),
            left: s(14),
            width: s(17),
            height: s(4),
            background: "#3a2a1a",
            borderRadius: s(2),
          }}
        />
        <div
          style={{
            position: "absolute",
            top: s(13),
            right: s(14),
            width: s(17),
            height: s(4),
            background: "#3a2a1a",
            borderRadius: s(2),
          }}
        />
        {/* 目：白目＋真っ黒な瞳 */}
        <div
          style={{
            position: "absolute",
            top: s(22),
            left: s(15),
            width: s(15),
            height: s(19),
            background: "#ffffff",
            borderRadius: "50%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div
            style={{
              width: s(7),
              height: s(9),
              background: "#1a1a1a",
              borderRadius: "50%",
            }}
          />
        </div>
        <div
          style={{
            position: "absolute",
            top: s(22),
            right: s(15),
            width: s(15),
            height: s(19),
            background: "#ffffff",
            borderRadius: "50%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div
            style={{
              width: s(7),
              height: s(9),
              background: "#1a1a1a",
              borderRadius: "50%",
            }}
          />
        </div>
        {/* ほっぺ */}
        <div
          style={{
            position: "absolute",
            top: s(42),
            left: s(7),
            width: s(11),
            height: s(8),
            background: "#f2a0a0",
            borderRadius: "50%",
            opacity: 0.8,
          }}
        />
        <div
          style={{
            position: "absolute",
            top: s(42),
            right: s(7),
            width: s(11),
            height: s(8),
            background: "#f2a0a0",
            borderRadius: "50%",
            opacity: 0.8,
          }}
        />
        {/* 口：笑い口（下辺だけの弧） */}
        <div
          style={{
            position: "absolute",
            bottom: s(10),
            left: "50%",
            transform: "translateX(-50%)",
            width: s(28),
            height: s(12),
            borderBottom: `${s(4)}px solid #7a2e2e`,
            borderRadius: "0 0 50% 50% / 0 0 100% 100%",
          }}
        />
      </div>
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
