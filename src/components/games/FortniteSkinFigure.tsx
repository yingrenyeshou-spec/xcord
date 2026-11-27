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
// スキンごとの顔（B-A2。3D 側 fortniteFace.ts の対応表と共通）。
import { faceParamsForSkin } from "@/lib/fortniteFace";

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
  // スキンごとの顔パラメータ（B-A2）。数値色は #rrggbb に直す。
  const face = faceParamsForSkin(skin.id);
  const cssColor = (c: number | string | undefined, fallback: string): string =>
    typeof c === "number" ? `#${c.toString(16).padStart(6, "0")}` : (c ?? fallback);
  const hairCss = cssColor(face.hairColor, "#2b2118");
  const browCss = cssColor(face.browColor, "#3a2a1a");
  const pupilCss = cssColor(face.eyeColor, "#1a1a1a");
  const mouthCss = cssColor(face.mouthColor, "#7a2e2e");
  const eyeW = face.eyeShape === "dot" ? 9 : 15;
  const eyeH = face.eyeShape === "dot" ? 11 : face.eyeShape === "sharp" ? 13 : 19;
  const browRotate = face.browStyle === "angled" ? 18 : face.browStyle === "arched" ? -8 : 0;
  const browH = face.browStyle === "thick" ? 6 : face.browStyle === "arched" ? 3 : 4;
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
          3D 側の顔ビルダー（@/lib/fortniteFace）と色の方針を揃えている。
          顔の個性は fortniteFace.ts の SKIN_FACE_PARAMS（スキンID→顔）を
          3D・CSS 両方で読む（B-A2）。 */}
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
            height: s(browH),
            background: browCss,
            borderRadius: s(2),
            transform: `rotate(${browRotate}deg)`,
          }}
        />
        <div
          style={{
            position: "absolute",
            top: s(13),
            right: s(14),
            width: s(17),
            height: s(browH),
            background: browCss,
            borderRadius: s(2),
            transform: `rotate(${-browRotate}deg)`,
          }}
        />
        {/* 目：白目＋真っ黒な瞳 */}
        <div
          style={{
            position: "absolute",
            top: s(22),
            left: s(15),
            width: s(eyeW),
            height: s(eyeH),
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
              background: pupilCss,
              borderRadius: "50%",
            }}
          />
        </div>
        <div
          style={{
            position: "absolute",
            top: s(22),
            right: s(15),
            width: s(eyeW),
            height: s(eyeH),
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
              background: pupilCss,
              borderRadius: "50%",
            }}
          />
        </div>
        {/* ほっぺ（blush が false のスキンでは出さない） */}
        {face.blush !== false && (
          <>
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
          </>
        )}
        {/* 口：mouthStyle で分岐（B-A2。smile＝笑い口／flat＝真一文字／
            open＝開いた口／grin＝広い笑い口）。 */}
        {face.mouthStyle === "open" ? (
          <div
            style={{
              position: "absolute",
              bottom: s(8),
              left: "50%",
              transform: "translateX(-50%)",
              width: s(16),
              height: s(14),
              background: mouthCss,
              borderRadius: "50%",
            }}
          />
        ) : face.mouthStyle === "flat" ? (
          <div
            style={{
              position: "absolute",
              bottom: s(12),
              left: "50%",
              transform: "translateX(-50%)",
              width: s(24),
              height: s(4),
              background: mouthCss,
              borderRadius: s(2),
            }}
          />
        ) : (
          <div
            style={{
              position: "absolute",
              bottom: s(10),
              left: "50%",
              transform: "translateX(-50%)",
              width: s(face.mouthStyle === "grin" ? 36 : 28),
              height: s(12),
              borderBottom: `${s(4)}px solid ${mouthCss}`,
              borderRadius: "0 0 50% 50% / 0 0 100% 100%",
            }}
          />
        )}
        {/* 髪：頭頂のキャップ（hairStyle none のスキンでは出さない。
            long は左右の後ろ髪も付ける）。 */}
        {face.hairStyle !== "none" && (
          <>
            <div
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                height: s(face.hairStyle === "spiky" ? 16 : 12),
                background: hairCss,
                borderRadius: `${s(6)}px ${s(6)}px 0 0`,
              }}
            />
            {face.hairStyle === "long" && (
              <>
                <div style={{ position: "absolute", top: s(10), left: 0, width: s(10), height: s(34), background: hairCss }} />
                <div style={{ position: "absolute", top: s(10), right: 0, width: s(10), height: s(34), background: hairCss }} />
              </>
            )}
          </>
        )}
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
