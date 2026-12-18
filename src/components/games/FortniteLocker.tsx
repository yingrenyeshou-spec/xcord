"use client";
// フォートナイトのロッカー画面（B班：スキン／ロッカー＋2026-11-25 コスメ班）。
// 自己完結：props 不要。スキン・サイドキック・グライダー・ツルハシ・
// コントレイル・スプレー・エモート・ロビー音楽・ギズモの 11タブで装備切替と、
// 未所持品の Vコイン購入ができる。ギズモは所持の表示だけ（BP-50）。
// 購入は Vコイン（ゲーム内通貨）のみ。課金はなし。
import { useState } from "react";
import {
  BACK_BLINGS,
  CONTRAILS,
  DEFAULT_CONTRAIL_ID,
  DEFAULT_EMOTICON_ID,
  DEFAULT_GLIDER_ID,
  DEFAULT_PICKAXE_ID,
  DEFAULT_SKIN_ID,
  DEFAULT_SPRAY_ID,
  DEFAULT_TOY_ID,
  EMOTICONS,
  GADGETS,
  GLIDERS,
  PICKAXES,
  SIDEKICKS,
  SKINS,
  SPRAYS,
  TOYS,
  WINTERFEST_COSMETIC_IDS,
  getBackBlingById,
  getContrailById,
  getEmoticonById,
  getEquippedBackBlingId,
  getEquippedContrailId,
  getEquippedEmoticonId,
  getEquippedGliderId,
  getEquippedPickaxeId,
  getEquippedSidekickId,
  getEquippedSkinId,
  getEquippedSprayId,
  getEquippedToyId,
  getOwnedBackBlingIds,
  getOwnedContrailIds,
  getOwnedEmoticonIds,
  getOwnedGadgetIds,
  getOwnedGliderIds,
  getOwnedPickaxeIds,
  getOwnedSidekickIds,
  getOwnedSkinIds,
  getOwnedSprayIds,
  getOwnedToyIds,
  getPickaxeById,
  getSprayById,
  isArchived,
  isBackBlingPurchasable,
  isSidekickPurchasable,
  isSkinPurchasable,
  setArchived,
  setArchivedFlag,
  setEquippedBackBlingId,
  setEquippedContrail,
  setEquippedEmoticon,
  setEquippedGlider,
  setEquippedPickaxe,
  setEquippedSidekickId,
  setEquippedSkin,
  setEquippedSpray,
  setEquippedToy,
  unlockBackBling,
  unlockContrail,
  unlockEmoticon,
  unlockGlider,
  unlockPickaxe,
  unlockSidekick,
  unlockSkin,
  unlockSpray,
  unlockToy,
  type ArchivableKind,
  type BackBlingDef,
  type ContrailDef,
  type CosmeticsArchivableKind,
  type EmoticonDef,
  type GadgetDef,
  type FortniteSkin,
  type GliderDef,
  type PickaxeDef,
  type SidekickDef,
  type SprayDef,
  type ToyDef,
} from "@/lib/fortniteCosmetics";
import {
  DEFAULT_EMOTE_ID,
  EMOTE_FAVORITE_MAX,
  EMOTE_WHEEL_SORT_OPTIONS,
  EMOTE_WHEEL_CUSTOM_COUNT,
  EMOTES,
  getBuiltInEmoteIdForSkin,
  getEmoteById,
  getEmoteWheelSlots,
  getEquippedBuiltInEmoteId,
  getEmoteWheelSort,
  getEquippedEmoteId,
  getFavoriteEmoteIds,
  getOwnedEmoteIds,
  getWheelCosmetics,
  isEmoteFavorite,
  setEmoteArchived,
  setEmoteWheelSlot,
  setEmoteWheelSort,
  sortEmoteIds,
  setEquippedEmote,
  toggleFavoriteEmote,
  unlockEmote,
  type EmoteDef,
  type EmoteWheelSort,
} from "@/lib/fortniteEmotes";
import {
  LOBBY_BGM_TRACKS,
  getLobbyBgmTrackId,
  getLobbyBgmUnlockLabel,
  getMomentsCelebrationTrackId,
  getMomentsIntroTrackId,
  getOwnedLobbyBgmTrackIds,
  isLobbyBgmTrackOwned,
  setLobbyBgmTrackId,
  setMomentsTrackId,
  type MomentsSlot,
} from "@/lib/fortniteAudio";
import { addVCoins, getVCoinBalance, spendVCoins } from "@/lib/fortniteCurrency";
import { RARITY_COLORS, RARITY_LABELS } from "@/lib/fortniteTypes";
/** ロビーの3Dプレビューを流用（1902 A-2：エモートプレビュー用）。
 * FortniteLobby がこのファイルを import しているため循環 import になるが、
 * どちらも関数宣言のみで、使うのは描画時だけのため問題ない。 */
import { SkinPreview3D } from "./FortniteLobby";

type LockerTab = "skin" | "sidekick" | "backBling" | "glider" | "pickaxe" | "contrail" | "spray" | "emoticon" | "toy" | "gadget" | "emote" | "music";

const TABS: { id: LockerTab; label: string }[] = [
  { id: "skin", label: "スキン" },
  { id: "sidekick", label: "サイドキック" },
  { id: "backBling", label: "バックブリング" },
  { id: "glider", label: "グライダー" },
  { id: "pickaxe", label: "ツルハシ" },
  { id: "contrail", label: "コントレイル" },
  { id: "spray", label: "スプレー" },
  { id: "emoticon", label: "エモーティコン" },
  { id: "toy", label: "トイ" },
  { id: "gadget", label: "ギズモ" },
  { id: "emote", label: "エモート" },
  { id: "music", label: "ロビー音楽" },
];

/** エモートのモーション → 表示アイコン。 */
const EMOTE_ICONS: Record<string, string> = {
  wave: "👋",
  dance: "💃",
  cheer: "🎉",
  taunt: "😤",
  floss: "🕺",
  robot: "🤖",
  bow: "🙇",
  laugh: "😂",
  spin: "🌀",
};

/** 色付きの簡易キャラ表示（頭・胴・脚の div）。 */
function SkinPreview({ skin, size = 72 }: { skin: FortniteSkin; size?: number }) {
  const s = size / 72;
  return (
    <div
      aria-hidden
      style={{
        width: size,
        height: size,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: 1,
      }}
    >
      <div
        style={{
          width: 26 * s,
          height: 22 * s,
          background: skin.skinColor,
          borderRadius: "20% 20% 4px 4px",
        }}
      />
      <div
        style={{
          width: 44 * s,
          height: 34 * s,
          background: skin.shirtColor,
          borderRadius: 4,
          border: `2px solid ${skin.accentColor}`,
        }}
      />
      <div style={{ display: "flex", gap: 3 * s }}>
        <div style={{ width: 15 * s, height: 30 * s, background: skin.pantsColor, borderRadius: 2 }} />
        <div style={{ width: 15 * s, height: 30 * s, background: skin.pantsColor, borderRadius: 2 }} />
      </div>
    </div>
  );
}

/** グライダーの色見本（キャノピー＋フレーム）。 */
function GliderPreview({ glider }: { glider: GliderDef }) {
  return (
    <div aria-hidden style={{ width: 96, height: 56, position: "relative" }}>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          height: 36,
          background: glider.colors.canopy,
          borderRadius: "48px 48px 6px 6px",
          border: `2px solid ${glider.colors.frame}`,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: "50%",
          top: 36,
          width: 6,
          height: 20,
          marginLeft: -3,
          background: glider.colors.frame,
          borderRadius: 3,
        }}
      />
    </div>
  );
}

/** ツルハシの色見本（ヘッド＋ハンドル）。 */
function PickaxePreview({ pickaxe }: { pickaxe: PickaxeDef }) {
  return (
    <div aria-hidden style={{ width: 72, height: 72, position: "relative" }}>
      <div
        style={{
          position: "absolute",
          left: "50%",
          top: 8,
          width: 8,
          height: 56,
          marginLeft: -4,
          background: pickaxe.colors.handle,
          borderRadius: 4,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: 6,
          right: 6,
          top: 4,
          height: 16,
          background: pickaxe.colors.head,
          borderRadius: 8,
          border: `2px solid ${pickaxe.colors.handle}`,
        }}
      />
    </div>
  );
}

/** コントレイルの色見本（0502 #2。primary→secondary のグラデーションの軌跡）。 */
function ContrailPreview({ contrail }: { contrail: ContrailDef }) {
  return (
    <div aria-hidden style={{ width: 96, height: 56, position: "relative" }}>
      <div
        style={{
          position: "absolute",
          left: 4,
          right: 4,
          top: 22,
          height: 12,
          borderRadius: 6,
          background: `linear-gradient(90deg, ${contrail.colors.secondary}, ${contrail.colors.primary})`,
          opacity: 0.9,
        }}
      />
      {contrail.style === "dots" ? (
        <>
          <div style={{ position: "absolute", left: 12, top: 18, width: 10, height: 10, borderRadius: "50%", background: contrail.colors.secondary }} />
          <div style={{ position: "absolute", left: 40, top: 14, width: 12, height: 12, borderRadius: "50%", background: contrail.colors.primary }} />
          <div style={{ position: "absolute", left: 70, top: 18, width: 10, height: 10, borderRadius: "50%", background: contrail.colors.primary }} />
        </>
      ) : contrail.style === "sparkle" ? (
        <>
          <span style={{ position: "absolute", left: 18, top: 6, fontSize: 14, color: contrail.colors.primary }}>✦</span>
          <span style={{ position: "absolute", left: 66, top: 8, fontSize: 12, color: contrail.colors.secondary }}>✦</span>
        </>
      ) : null}
      <div style={{ position: "absolute", left: 0, top: 40, fontSize: 11, color: "#9fb0c3", width: "100%", textAlign: "center" }}>
        {contrail.style === "line" ? "ライン" : contrail.style === "dots" ? "ドット" : "スパークル"}
      </div>
    </div>
  );
}

/** スプレーの見本（0502 #3。図形・文字ベース。試合中は同じ図形を Canvas で描く）。 */
function SprayPreview({ spray }: { spray: SprayDef }) {
  return (
    <div
      aria-hidden
      style={{
        width: 72,
        height: 72,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: 40,
        fontWeight: 900,
        color: spray.colors.primary,
        textShadow: `0 0 0 ${spray.colors.secondary}, 2px 2px 0 ${spray.colors.secondary}`,
      }}
    >
      {spray.text}
    </div>
  );
}

/** エモーティコンの見本（2330 #5。絵文字・短い文字。次ラウンドで頭上に表示する）。 */
function EmoticonPreview({ emoticon }: { emoticon: EmoticonDef }) {
  return (
    <div
      aria-hidden
      style={{
        width: 72,
        height: 72,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: emoticon.icon.length <= 2 ? 36 : 28,
        fontWeight: 900,
        color: "#fff",
      }}
    >
      {emoticon.icon}
    </div>
  );
}

/** ギズモの見本（BP-50。絵文字）。 */
function GadgetPreview({ gadget }: { gadget: GadgetDef }) {
  return (
    <div
      aria-hidden
      style={{
        width: 72,
        height: 72,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: 40,
      }}
    >
      {gadget.icon}
    </div>
  );
}

/** トイの見本（2330 #6。絵文字。次ラウンドで投げる物の見た目に使う）。 */
function ToyPreview({ toy }: { toy: ToyDef }) {
  return (
    <div
      aria-hidden
      style={{
        width: 72,
        height: 72,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: 40,
      }}
    >
      {toy.icon}
    </div>
  );
}

/**
 * サイドキックの簡易表示（2026-12-04 L-35。SkinPreview の流儀）。
 * チョッパーの色を使った小さい人型：角（ツノ）＋ピンクの帽子（accent）＋
 * 頭（skinColor）＋胴（shirtColor）＋脚（pantsColor）。本物の3Dモデル
 * ではなく色ブロックの簡易表示のため、見た目の再現度には限界がある。
 * 試合中の横を歩く挙動は Team B（ロビー／マッチ）の範囲。
 */
function SidekickPreview({ sidekick, size = 72 }: { sidekick: SidekickDef; size?: number }) {
  const s = size / 72;
  return (
    <div
      aria-hidden
      style={{
        width: size,
        height: size,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "flex-end",
        gap: 1,
      }}
    >
      {/* ツノ */}
      <div style={{ display: "flex", gap: 14 * s }}>
        <div style={{ width: 4 * s, height: 12 * s, background: sidekick.skinColor, borderRadius: 2, transform: "rotate(-20deg)" }} />
        <div style={{ width: 4 * s, height: 12 * s, background: sidekick.skinColor, borderRadius: 2, transform: "rotate(20deg)" }} />
      </div>
      {/* 帽子（ピンク） */}
      <div
        style={{
          width: 30 * s,
          height: 9 * s,
          background: sidekick.accentColor,
          borderRadius: "10px 10px 2px 2px",
        }}
      />
      {/* 頭 */}
      <div
        style={{
          width: 26 * s,
          height: 20 * s,
          background: sidekick.skinColor,
          borderRadius: "20% 20% 4px 4px",
        }}
      />
      {/* 胴 */}
      <div
        style={{
          width: 34 * s,
          height: 26 * s,
          background: sidekick.shirtColor,
          borderRadius: 4,
          border: `2px solid ${sidekick.accentColor}`,
        }}
      />
      {/* 脚 */}
      <div style={{ display: "flex", gap: 3 * s }}>
        <div style={{ width: 12 * s, height: 22 * s, background: sidekick.pantsColor, borderRadius: 2 }} />
        <div style={{ width: 12 * s, height: 22 * s, background: sidekick.pantsColor, borderRadius: 2 }} />
      </div>
    </div>
  );
}

export default function FortniteLocker() {
  const [tab, setTab] = useState<LockerTab>("skin");
  const [equippedSkinId, setEquippedSkinId] = useState<string>(() => getEquippedSkinId());
  const [ownedSkinIds, setOwnedSkinIds] = useState<string[]>(() => getOwnedSkinIds());
  /** 装備中のサイドキック（2026-12-04 L-35。null＝相棒なし）。 */
  const [equippedSidekickId, setEquippedSidekickIdState] = useState<string | null>(() => getEquippedSidekickId());
  const [ownedSidekickIds, setOwnedSidekickIds] = useState<string[]>(() => getOwnedSidekickIds());
  /** 装備中のバックブリング（2026-12-17 L-51。null＝なし）。 */
  const [equippedBackBlingId, setEquippedBackBlingIdState] = useState<string | null>(() => getEquippedBackBlingId());
  const [ownedBackBlingIds, setOwnedBackBlingIds] = useState<string[]>(() => getOwnedBackBlingIds());
  const [equippedGliderId, setEquippedGliderId] = useState<string>(() => getEquippedGliderId());
  const [ownedGliderIds, setOwnedGliderIds] = useState<string[]>(() => getOwnedGliderIds());
  const [equippedPickaxeId, setEquippedPickaxeId] = useState<string>(() => getEquippedPickaxeId());
  const [ownedPickaxeIds, setOwnedPickaxeIds] = useState<string[]>(() => getOwnedPickaxeIds());
  const [equippedContrailId, setEquippedContrailId] = useState<string>(() => getEquippedContrailId());
  const [ownedContrailIds, setOwnedContrailIds] = useState<string[]>(() => getOwnedContrailIds());
  const [equippedSprayId, setEquippedSprayId] = useState<string>(() => getEquippedSprayId());
  const [ownedSprayIds, setOwnedSprayIds] = useState<string[]>(() => getOwnedSprayIds());
  const [equippedEmoticonId, setEquippedEmoticonId] = useState<string>(() => getEquippedEmoticonId());
  const [ownedEmoticonIds, setOwnedEmoticonIds] = useState<string[]>(() => getOwnedEmoticonIds());
  const [equippedToyId, setEquippedToyId] = useState<string>(() => getEquippedToyId());
  const [ownedToyIds, setOwnedToyIds] = useState<string[]>(() => getOwnedToyIds());
  /** 所持中のギズモ（BP-50。装備の概念はなく所持だけ）。 */
  const [ownedGadgetIds, setOwnedGadgetIds] = useState<string[]>(() => getOwnedGadgetIds());
  const [equippedEmoteId, setEquippedEmoteId] = useState<string>(() => getEquippedEmoteId());
  const [ownedEmoteIds, setOwnedEmoteIds] = useState<string[]>(() => getOwnedEmoteIds());
  /** ホイールのカスタマイズ枠（6枠）の内容。 */
  const [wheelSlots, setWheelSlots] = useState<string[]>(() => getEmoteWheelSlots());
  /** 枠に入れる先として選んでいるホイール枠（null = 未選択）。 */
  const [selectedWheelSlot, setSelectedWheelSlot] = useState<number | null>(null);
  /** お気に入りエモート（1902 #3。第2ホイールの中身）。 */
  const [favoriteEmoteIds, setFavoriteEmoteIds] = useState<string[]>(() => getFavoriteEmoteIds());
  /** ホイール並び替え（E-44。第2ホイールとこの一覧に適用、試合中も同じ順序）。 */
  const [emoteWheelSort, setEmoteWheelSortState] = useState<EmoteWheelSort>(() => getEmoteWheelSort());
  /** 装備中のロビーBGMトラック。 */
  const [bgmTrackId, setBgmTrackId] = useState<string>(() => getLobbyBgmTrackId());
  /** 所持中のロビーBGMトラック（1902 #2：Default だけ初期解放）。 */
  const [bgmOwnedIds, setBgmOwnedIds] = useState<string[]>(() => getOwnedLobbyBgmTrackIds());
  /** Moments のイントロ音楽（17巡 N-4。null＝ロビーBGM追従）。 */
  const [momentsIntroId, setMomentsIntroId] = useState<string | null>(() => getMomentsIntroTrackId());
  /** Moments のセレブレーション音楽（17巡 N-4。null＝ロビーBGM追従）。 */
  const [momentsCelebrationId, setMomentsCelebrationId] = useState<string | null>(() => getMomentsCelebrationTrackId());
  const [balance, setBalance] = useState<number>(() => getVCoinBalance());
  const [message, setMessage] = useState<string>("");
  /** アーカイブ表示（0902 #3）：通常＝アーカイブ済みを隠す／アーカイブ済み＝それだけ出す。 */
  const [archiveView, setArchiveView] = useState<"normal" | "archived" | "winterfest">("normal");
  /** エモートプレビュー（1902 A-2）：試しに踊らせているエモート（null = 未選択）。 */
  const [previewEmote, setPreviewEmote] = useState<EmoteDef | null>(null);
  /** エモートプレビューの再生回数（同じエモートをもう一度押したときの再再生用）。 */
  const [previewPlayKey, setPreviewPlayKey] = useState(0);
  /**
   * グライダー／ツルハシ／コントレイル／スプレーの3Dプレビュー（19巡 L-4）。
   * エモートと同じ流儀：選んだものを装備中のスキンで3D表示する。
   * null = 装備中のものを表示。未所持のものも試せる。
   */
  const [previewGlider, setPreviewGlider] = useState<GliderDef | null>(null);
  const [previewPickaxe, setPreviewPickaxe] = useState<PickaxeDef | null>(null);
  const [previewContrail, setPreviewContrail] = useState<ContrailDef | null>(null);
  const [previewSpray, setPreviewSpray] = useState<SprayDef | null>(null);
  /** アーカイブ操作後の再描画トリガー（isArchived は localStorage を毎回読むため）。 */
  const [, setArchiveVersion] = useState(0);

  const equippedSkin = SKINS.find((s) => s.id === equippedSkinId) ?? SKINS[0];
  /** 装備中のサイドキック（null＝相棒なし。スキン表示と混同しないよう別変数）。 */
  const equippedSidekick = equippedSidekickId === null ? null : (SIDEKICKS.find((s) => s.id === equippedSidekickId) ?? null);
  const equippedBackBling = equippedBackBlingId === null ? null : (BACK_BLINGS.find((b) => b.id === equippedBackBlingId) ?? null);
  const equippedGlider = GLIDERS.find((g) => g.id === equippedGliderId) ?? GLIDERS[0];
  const equippedPickaxe = PICKAXES.find((p) => p.id === equippedPickaxeId) ?? PICKAXES[0];
  const equippedContrail = CONTRAILS.find((c) => c.id === equippedContrailId) ?? CONTRAILS[0];
  const equippedSpray = SPRAYS.find((s) => s.id === equippedSprayId) ?? SPRAYS[0];
  const equippedEmoticon = EMOTICONS.find((e) => e.id === equippedEmoticonId) ?? EMOTICONS[0];
  const equippedToy = TOYS.find((t) => t.id === equippedToyId) ?? TOYS[0];
  const equippedEmote = EMOTES.find((e) => e.id === equippedEmoteId) ?? EMOTES[0];
  /** 装備中のスキンのビルトインエモート（2330 #4。ホイール7枠の中身）。
   * A-4：ビルトインが無いスキンでは null（既定エモートへの暗黙フォールバックは廃止）。 */
  const equippedBuiltInEmoteId = getEquippedBuiltInEmoteId();
  const equippedBuiltInEmote = EMOTES.find((e) => e.id === equippedBuiltInEmoteId) ?? null;
  /** ホイールに登録されているエモーティコン／トイ（2330 #5/#6）。 */
  const wheelCosmetics = getWheelCosmetics();

  /** ホイール8枠の表示用（1〜6枠＝カスタマイズ可、7枠＝装備中スキンのビルトイン、8枠＝ミミック）。
   * A-3：8枠はミミック枠（近くで踊る人のエモートを真似る枠。固定のエモートは入らないため id は null）。 */
  const wheelDisplay: { id: string | null; label: string; custom: boolean; slotIndex: number | null }[] = [
    ...wheelSlots.map((id, i) => ({ id, label: `${i + 1}枠`, custom: true, slotIndex: i as number | null })),
    { id: equippedBuiltInEmoteId, label: `7枠・ビルトイン（${equippedSkin.name}）`, custom: false, slotIndex: null },
    { id: null, label: "8枠・ミミック", custom: false, slotIndex: null },
  ];

  const refreshOwned = () => {
    setEquippedSkinId(getEquippedSkinId());
    setEquippedSidekickIdState(getEquippedSidekickId());
    setEquippedBackBlingIdState(getEquippedBackBlingId());
    setEquippedGliderId(getEquippedGliderId());
    setEquippedPickaxeId(getEquippedPickaxeId());
    setEquippedContrailId(getEquippedContrailId());
    setEquippedSprayId(getEquippedSprayId());
    setEquippedEmoticonId(getEquippedEmoticonId());
    setEquippedToyId(getEquippedToyId());
    setEquippedEmoteId(getEquippedEmoteId());
    setBgmTrackId(getLobbyBgmTrackId());
    setOwnedSkinIds(getOwnedSkinIds());
    setOwnedSidekickIds(getOwnedSidekickIds());
    setOwnedBackBlingIds(getOwnedBackBlingIds());
    setOwnedGliderIds(getOwnedGliderIds());
    setOwnedPickaxeIds(getOwnedPickaxeIds());
    setOwnedContrailIds(getOwnedContrailIds());
    setOwnedSprayIds(getOwnedSprayIds());
    setOwnedEmoticonIds(getOwnedEmoticonIds());
    setOwnedToyIds(getOwnedToyIds());
    setOwnedGadgetIds(getOwnedGadgetIds());
    setOwnedEmoteIds(getOwnedEmoteIds());
    setBgmOwnedIds(getOwnedLobbyBgmTrackIds());
    setWheelSlots(getEmoteWheelSlots());
    setFavoriteEmoteIds(getFavoriteEmoteIds());
    setBalance(getVCoinBalance());
  };

  /** アーカイブ表示の絞り込み（通常＝アーカイブ済みを隠す／アーカイブ済み＝それだけ出す）。 */
  const filterArchived = (kind: ArchivableKind, id: string): boolean =>
    archiveView === "archived"
      ? isArchived(kind, id)
      : archiveView === "winterfest"
        ? WINTERFEST_COSMETIC_IDS.has(id) && !isArchived(kind, id)
        : !isArchived(kind, id);

  /** アーカイブ済みだったら装備と同時に解除する（0902 #3）。
   * 本家で装備時に解除されるかは未確認のため、この挙動は判断事項として
   * 報告書に残す。装備したものが通常の一覧から隠れたままになるのを防ぐ。 */
  const unarchiveIfNeeded = (kind: ArchivableKind, id: string) => {
    if (!isArchived(kind, id)) return;
    if (kind === "emote") setEmoteArchived(id, false);
    else if (kind === "music") setArchivedFlag("music", id, false);
    else setArchived(kind as CosmeticsArchivableKind, id, false);
    setArchiveVersion((v) => v + 1);
  };

  /** アーカイブ／解除する（0902 #3）。装備中のアーカイブは装備がデフォルトに
   * 戻る（lib 側）。エモートはお気に入り解除・ホイール枠の差し替えも lib 側。
   * ロビー音楽は fortniteAudio.ts がこのラウンドの対象外のため、フラグは
   * コスメ側のアーカイブ保存に置き、装備の戻しだけここで行う。 */
  const handleArchive = (kind: ArchivableKind, id: string, archived: boolean, name: string) => {
    let ok = false;
    if (kind === "emote") {
      ok = setEmoteArchived(id, archived);
      if (ok) {
        setEquippedEmoteId(getEquippedEmoteId());
        setFavoriteEmoteIds(getFavoriteEmoteIds());
        setWheelSlots(getEmoteWheelSlots());
      }
    } else if (kind === "music") {
      if (id === "default" || !isLobbyBgmTrackOwned(id)) return;
      ok = setArchivedFlag("music", id, archived);
      if (ok && archived && getLobbyBgmTrackId() === id) setLobbyBgmTrackId("default");
      if (ok) setBgmTrackId(getLobbyBgmTrackId());
    } else {
      ok = setArchived(kind as CosmeticsArchivableKind, id, archived);
      if (ok) {
        setEquippedSkinId(getEquippedSkinId());
        setEquippedSidekickIdState(getEquippedSidekickId());
        setEquippedBackBlingIdState(getEquippedBackBlingId());
        setEquippedGliderId(getEquippedGliderId());
        setEquippedPickaxeId(getEquippedPickaxeId());
        setEquippedContrailId(getEquippedContrailId());
        setEquippedSprayId(getEquippedSprayId());
        setEquippedEmoticonId(getEquippedEmoticonId());
        setEquippedToyId(getEquippedToyId());
      }
    }
    if (ok) {
      setMessage(
        archived ? `「${name}」をアーカイブしました` : `「${name}」のアーカイブを解除しました`,
      );
      refreshOwned();
      setArchiveVersion((v) => v + 1);
    }
  };

  /** アーカイブ／解除ボタン（所持・デフォルト以外のみ。未所持・デフォルトは出さない）。 */
  const archiveButton = (kind: ArchivableKind, id: string, name: string, isDefault: boolean) => {
    if (isDefault) return null;
    const archived = isArchived(kind, id);
    return (
      <button
        type="button"
        data-testid={`fortnite-archive-${kind}-${id}`}
        onClick={() => handleArchive(kind, id, !archived, name)}
        title={archived ? "アーカイブを解除して通常の一覧に戻す" : "アーカイブして通常の一覧から隠す"}
        style={{
          padding: "6px 12px",
          fontSize: 13,
          fontWeight: 700,
          borderRadius: 6,
          border: "1px solid rgba(255,255,255,0.4)",
          cursor: "pointer",
          background: archived ? "rgba(255,213,79,0.25)" : "transparent",
          color: "#fff",
        }}
      >
        {archived ? "アーカイブ解除" : "アーカイブ"}
      </button>
    );
  };

  const handleEquipSkin = (id: string) => {
    unarchiveIfNeeded("skin", id);
    if (setEquippedSkin(id)) {
      setEquippedSkinId(id);
      refreshOwned();
    }
  };

  /** サイドキックを装備する（2026-12-04 L-35。スキンの見た目は変わらない）。 */
  const handleEquipSidekick = (id: string) => {
    unarchiveIfNeeded("sidekick", id);
    if (setEquippedSidekickId(id)) {
      setEquippedSidekickIdState(id);
      setMessage(`サイドキック「${SIDEKICKS.find((s) => s.id === id)?.name ?? id}」を連れていきます`);
      refreshOwned();
    }
  };

  /** サイドキックを外す（相棒なしにする）。 */
  const handleUnequipSidekick = () => {
    if (setEquippedSidekickId(null)) {
      setEquippedSidekickIdState(null);
      setMessage("サイドキックを外しました");
      refreshOwned();
    }
  };

  /** バックブリングを装備する（2026-12-17 L-51）。 */
  const handleEquipBackBling = (id: string) => {
    unarchiveIfNeeded("backBling", id);
    if (setEquippedBackBlingId(id)) {
      setEquippedBackBlingIdState(id);
      setMessage(`バックブリング「${BACK_BLINGS.find((b) => b.id === id)?.name ?? id}」を装備しました`);
      refreshOwned();
    }
  };

  /** バックブリングを外す。 */
  const handleUnequipBackBling = () => {
    if (setEquippedBackBlingId(null)) {
      setEquippedBackBlingIdState(null);
      setMessage("バックブリングを外しました");
      refreshOwned();
    }
  };

  const handleEquipGlider = (id: string) => {
    unarchiveIfNeeded("glider", id);
    if (setEquippedGlider(id)) {
      setEquippedGliderId(id);
      refreshOwned();
    }
  };

  const handleEquipPickaxe = (id: string) => {
    unarchiveIfNeeded("pickaxe", id);
    if (setEquippedPickaxe(id)) {
      setEquippedPickaxeId(id);
      refreshOwned();
    }
  };

  const handleEquipContrail = (id: string) => {
    unarchiveIfNeeded("contrail", id);
    if (setEquippedContrail(id)) {
      setEquippedContrailId(id);
      refreshOwned();
    }
  };

  const handleEquipSpray = (id: string) => {
    unarchiveIfNeeded("spray", id);
    if (setEquippedSpray(id)) {
      setEquippedSprayId(id);
      refreshOwned();
    }
  };

  const handleEquipEmoticon = (id: string) => {
    unarchiveIfNeeded("emoticon", id);
    if (setEquippedEmoticon(id)) {
      setEquippedEmoticonId(id);
      refreshOwned();
    }
  };

  const handleEquipToy = (id: string) => {
    unarchiveIfNeeded("toy", id);
    if (setEquippedToy(id)) {
      setEquippedToyId(id);
      refreshOwned();
    }
  };

  const handleEquipEmote = (id: string) => {
    unarchiveIfNeeded("emote", id);
    if (setEquippedEmote(id)) {
      setEquippedEmoteId(id);
      refreshOwned();
    }
  };

  /** お気に入りの登録／解除を切り替える（1902 #3。所持エモートのみ。上限8件）。 */
  const handleToggleFavorite = (id: string) => {
    if (favoriteEmoteIds.includes(id)) {
      toggleFavoriteEmote(id);
      setFavoriteEmoteIds(getFavoriteEmoteIds());
      return;
    }
    if (favoriteEmoteIds.length >= EMOTE_FAVORITE_MAX) {
      setMessage("お気に入りは8件までです。先に1件解除してください。");
      return;
    }
    toggleFavoriteEmote(id);
    setFavoriteEmoteIds(getFavoriteEmoteIds());
  };

  /** エモートをプレビューで踊らせる（1902 A-2：未所持でも試せる。買う前の確認用）。
   * 再生中のエモートをもう一度押すと最初から踊り直す。 */
  const handlePreviewEmote = (emote: EmoteDef) => {
    setPreviewEmote(emote);
    setPreviewPlayKey((k) => k + 1);
  };

  /** エモートプレビューを止める。 */
  const handleStopPreviewEmote = () => {
    setPreviewEmote(null);
  };

  /** ホイール枠にエモートを入れる（枠を選んでから所持エモートで呼ぶ）。 */
  const handleWheelSlotAssign = (id: string) => {
    if (selectedWheelSlot === null) return;
    if (setEmoteWheelSlot(selectedWheelSlot, id)) {
      setWheelSlots(getEmoteWheelSlots());
      setMessage(`ホイールの${selectedWheelSlot + 1}枠に「${EMOTES.find((e) => e.id === id)?.name ?? id}」を入れました`);
      setSelectedWheelSlot(null);
    }
  };

  /** ロビーBGMトラックを装備する（所持している曲だけ。1902 #2）。
   * 未所持の曲は入手経路（バトルパス／ショップ／クエスト）を伝える。 */
  const handleEquipBgmTrack = (id: string) => {
    const track = LOBBY_BGM_TRACKS.find((t) => t.id === id);
    if (!track) return;
    if (!isLobbyBgmTrackOwned(id)) {
      setMessage(`「${track.name}」はまだ持っていません。${getLobbyBgmUnlockLabel(track)}`);
      return;
    }
    unarchiveIfNeeded("music", id);
    if (setLobbyBgmTrackId(id)) {
      setBgmTrackId(id);
      setMessage(`ロビー音楽を「${track.name}」にしました`);
    }
  };

  /** Moments の曲を選ぶ（17巡 N-4）。id が null のときはロビーBGM追従に戻す。
   * 選べるのは所持中の曲だけ。 */
  const handleSetMomentsTrack = (slot: MomentsSlot, id: string | null) => {
    if (id !== null) unarchiveIfNeeded("music", id);
    if (!setMomentsTrackId(slot, id)) return;
    if (slot === "intro") {
      setMomentsIntroId(getMomentsIntroTrackId());
      setMessage(
        id === null
          ? "イントロ音楽をロビーBGMと同じにしました"
          : `イントロ音楽を「${LOBBY_BGM_TRACKS.find((t) => t.id === id)?.name ?? id}」にしました`,
      );
    } else {
      setMomentsCelebrationId(getMomentsCelebrationTrackId());
      setMessage(
        id === null
          ? "セレブレーション音楽をロビーBGMと同じにしました"
          : `セレブレーション音楽を「${LOBBY_BGM_TRACKS.find((t) => t.id === id)?.name ?? id}」にしました`,
      );
    }
  };

  /** 未所持品を Vコインで買う。残高不足・二重購入は拒否する。 */
  const handleBuy = (kind: "skin" | "sidekick" | "backBling" | "glider" | "pickaxe" | "emote" | "contrail" | "spray" | "emoticon" | "toy", id: string, price: number, name: string) => {
    // 期間限定スキン／サイドキックの販売終了チェック（19巡 新-1。Vコインを引く前に弾く）。
    if (kind === "skin" && !isSkinPurchasable(id)) {
      setMessage("販売が終了しています");
      return;
    }
    if (kind === "sidekick" && !isSidekickPurchasable(id)) {
      setMessage("販売が終了しています");
      return;
    }
    // L-51/E-43：パス・イベント専用報酬（passOnly / eventOnly）は
    // ロッカーで買えない（価格0の無料購入を防ぐ）。
    const passOnlyDef =
      kind === "backBling"
        ? getBackBlingById(id)
        : kind === "glider"
          ? GLIDERS.find((g) => g.id === id)
          : kind === "pickaxe"
            ? getPickaxeById(id)
            : kind === "contrail"
              ? getContrailById(id)
              : kind === "spray"
                ? getSprayById(id)
                : kind === "emoticon"
                  ? getEmoticonById(id)
                  : undefined;
    if (passOnlyDef?.passOnly || (kind === "emote" && getEmoteById(id)?.eventOnly)) {
      setMessage("イベント・パス報酬のため購入できません");
      return;
    }
    if (kind === "backBling" && !isBackBlingPurchasable(id)) {
      setMessage("販売が終了しています");
      return;
    }
    // L-54：期間限定ツルハシ／エモートの販売終了チェック。
    const limitedUntil =
      kind === "pickaxe"
        ? getPickaxeById(id)?.limitedUntil
        : kind === "emote"
          ? getEmoteById(id)?.limitedUntil
          : undefined;
    if (typeof limitedUntil === "number" && Date.now() > limitedUntil) {
      setMessage("販売が終了しています");
      return;
    }
    if (getVCoinBalance() < price) {
      setMessage("Vコインが足りません");
      return;
    }
    if (!spendVCoins(price)) {
      setMessage("Vコインが足りません");
      return;
    }
    // スキンだけ unlockSkin が成否を返さないため、ここで所持済みを弾いてから
    // 解放する（1902 A-4：他カテゴリと同じ購入ボタンをスキンタブにも付けた）。
    if (kind === "skin") {
      if (getOwnedSkinIds().includes(id)) {
        addVCoins(price);
        setMessage("購入できませんでした（すでに持っています）");
        refreshOwned();
        return;
      }
      unlockSkin(id);
      setMessage(`${name}を購入しました！`);
      refreshOwned();
      return;
    }
    // サイドキックだけ unlockSidekick が成否を返すため、他カテゴリと同じ
    // 流儀（下の ok 分岐）で扱う。
    if (kind === "sidekick") {
      if (!unlockSidekick(id)) {
        addVCoins(price);
        setMessage("購入できませんでした（すでに持っています）");
        refreshOwned();
        return;
      }
      setMessage(`${name}を購入しました！`);
      refreshOwned();
      return;
    }
    const ok =
      kind === "backBling"
        ? unlockBackBling(id)
        : kind === "glider"
        ? unlockGlider(id)
        : kind === "pickaxe"
          ? unlockPickaxe(id)
          : kind === "contrail"
            ? unlockContrail(id)
            : kind === "spray"
              ? unlockSpray(id)
              : kind === "emoticon"
                ? unlockEmoticon(id)
                : kind === "toy"
                  ? unlockToy(id)
                  : unlockEmote(id);
    if (!ok) {
      // 二重購入などで解放できなかった場合は返金する。
      addVCoins(price);
      setMessage("購入できませんでした（すでに持っています）");
      refreshOwned();
      return;
    }
    setMessage(`${name}を購入しました！`);
    refreshOwned();
  };

  const cardStyle = (isEquipped: boolean, rarity: string, owned: boolean): React.CSSProperties => ({
    padding: 10,
    background: "#1a2436",
    borderRadius: 10,
    border: isEquipped
      ? `2px solid ${RARITY_COLORS[rarity as keyof typeof RARITY_COLORS]}`
      : `2px solid ${RARITY_COLORS[rarity as keyof typeof RARITY_COLORS]}55`,
    opacity: owned ? 1 : 0.65,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 6,
  });

  const buyButtonStyle = (disabled: boolean): React.CSSProperties => ({
    padding: "6px 12px",
    fontSize: 13,
    fontWeight: 700,
    borderRadius: 6,
    border: "none",
    cursor: disabled ? "not-allowed" : "pointer",
    background: disabled ? "#555" : "#1976d2",
    color: "#fff",
  });

  return (
    <div
      data-testid="fortnite-locker"
      style={{
        width: "100%",
        maxWidth: 720,
        margin: "0 auto",
        padding: 16,
        color: "#fff",
        background: "#101826",
        borderRadius: 12,
      }}
    >
      <h2 style={{ margin: "0 0 4px", fontSize: 20 }}>ロッカー</h2>
      <p style={{ margin: "0 0 12px", fontSize: 13, color: "#9fb0c3" }}>
        スキン・サイドキック・グライダー・ツルハシ・コントレイル・スプレー・エモーティコン・トイ・エモートを選んで装備できます。未所持のものは
        Vコインで買えます（課金はありません）。サイドキックはプレイヤーの横を歩く相棒で、スキンの見た目は変わりません。スキンによっては固有のビルトインエモートがあり、ある場合は装備中のスキンのものがエモートホイールの7枠に出ます。ビルトインが無いスキンでは7枠は空欄（「なし」）です。
      </p>
      <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 12 }}>
        Vコイン残高：{balance.toLocaleString("ja-JP")} Vコイン
      </div>

      {/* タブ */}
      <div style={{ display: "flex", gap: 6, marginBottom: 16, flexWrap: "wrap" }}>
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            data-testid={`fortnite-locker-tab-${t.id}`}
            onClick={() => setTab(t.id)}
            aria-selected={tab === t.id}
            style={{
              padding: "8px 16px",
              borderRadius: 999,
              border: tab === t.id ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
              background: tab === t.id ? "rgba(255,213,79,0.25)" : "transparent",
              color: "#fff",
              fontSize: 14,
              fontWeight: tab === t.id ? 800 : 400,
              cursor: "pointer",
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {message ? (
        <p role="status" style={{ margin: "0 0 12px", padding: "8px 12px", background: "#2a3040", borderRadius: 8, fontSize: 14 }}>
          {message}
        </p>
      ) : null}

      {/* アーカイブフィルター（0902 #3。本家 v21.30 の ARCHIVED フィルター）。
          通常＝アーカイブ済みを隠す／アーカイブ済み＝それだけ出す。 */}
      <div style={{ display: "flex", gap: 6, marginBottom: 16, flexWrap: "wrap", alignItems: "center" }}>
        <span style={{ fontSize: 13, fontWeight: 700, color: "#9fb0c3" }}>表示：</span>
        <button
          type="button"
          data-testid="fortnite-locker-archive-filter-all"
          onClick={() => setArchiveView("normal")}
          aria-pressed={archiveView === "normal"}
          style={{
            padding: "6px 14px",
            borderRadius: 999,
            border: archiveView === "normal" ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
            background: archiveView === "normal" ? "rgba(255,213,79,0.25)" : "transparent",
            color: "#fff",
            fontSize: 13,
            fontWeight: archiveView === "normal" ? 800 : 400,
            cursor: "pointer",
          }}
        >
          すべて
        </button>
        <button
          type="button"
          data-testid="fortnite-locker-archive-filter-archived"
          onClick={() => setArchiveView("archived")}
          aria-pressed={archiveView === "archived"}
          style={{
            padding: "6px 14px",
            borderRadius: 999,
            border: archiveView === "archived" ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
            background: archiveView === "archived" ? "rgba(255,213,79,0.25)" : "transparent",
            color: "#fff",
            fontSize: 13,
            fontWeight: archiveView === "archived" ? 800 : 400,
            cursor: "pointer",
          }}
        >
          アーカイブ済み
        </button>
        {/* L-51（2026-12-17）：本家の Winterfest ロッカーフィルター。 */}
        <button
          type="button"
          data-testid="fortnite-locker-filter-winterfest"
          onClick={() => setArchiveView("winterfest")}
          aria-pressed={archiveView === "winterfest"}
          style={{
            padding: "6px 14px",
            borderRadius: 999,
            border: archiveView === "winterfest" ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
            background: archiveView === "winterfest" ? "rgba(255,213,79,0.25)" : "transparent",
            color: "#fff",
            fontSize: 13,
            fontWeight: archiveView === "winterfest" ? 800 : 400,
            cursor: "pointer",
          }}
        >
          Winterfest
        </button>
        {archiveView === "archived" && (
          <span style={{ fontSize: 12, color: "#9fb0c3" }}>
            アーカイブ済みだけを表示しています。ここから装備し直す・解除できます。
          </span>
        )}
      </div>

      {/* ===== スキン ===== */}
      {tab === "skin" && (
        <>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 16,
              padding: 12,
              marginBottom: 16,
              background: "#1a2436",
              borderRadius: 10,
              border: `2px solid ${RARITY_COLORS[equippedSkin.rarity]}`,
            }}
          >
            <SkinPreview skin={equippedSkin} size={96} />
            <div>
              <div style={{ fontSize: 12, color: "#9fb0c3" }}>装備中</div>
              <div style={{ fontSize: 18, fontWeight: 700 }}>{equippedSkin.name}</div>
              <div style={{ fontSize: 13, color: RARITY_COLORS[equippedSkin.rarity] }}>
                {RARITY_LABELS[equippedSkin.rarity]}
              </div>
              <div style={{ fontSize: 13, color: "#9fb0c3", marginTop: 4 }}>
                ビルトインエモート：{equippedBuiltInEmote?.name ?? "なし"}（ホイールの7枠に出ます）
              </div>
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {SKINS.filter((skin) => filterArchived("skin", skin.id)).map((skin) => {
              const owned = ownedSkinIds.includes(skin.id);
              const isEquipped = skin.id === equippedSkinId;
              const builtIn = EMOTES.find((e) => e.id === getBuiltInEmoteIdForSkin(skin.id));
              const canAfford = balance >= skin.price;
              return (
                <div key={skin.id} data-testid={`fortnite-skin-${skin.id}`} style={cardStyle(isEquipped, skin.rarity, owned)}>
                  <SkinPreview skin={skin} />
                  <div style={{ fontSize: 14, fontWeight: 700, textAlign: "center" }}>{skin.name}</div>
                  <div style={{ fontSize: 12, color: RARITY_COLORS[skin.rarity] }}>
                    {RARITY_LABELS[skin.rarity]}
                  </div>
                  <div style={{ fontSize: 12, color: "#9fb0c3", textAlign: "center" }}>
                    ビルトイン：{builtIn?.name ?? "なし"}
                  </div>
                  {owned ? (
                    <button
                      type="button"
                      data-testid={`fortnite-equip-${skin.id}`}
                      onClick={() => handleEquipSkin(skin.id)}
                      disabled={isEquipped}
                      style={{
                        padding: "6px 12px",
                        fontSize: 13,
                        fontWeight: 700,
                        borderRadius: 6,
                        border: "none",
                        cursor: isEquipped ? "default" : "pointer",
                        background: isEquipped ? RARITY_COLORS[skin.rarity] : "#2f6fd0",
                        color: "#fff",
                      }}
                    >
                      {isEquipped ? "装備中" : "装備する"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid={`fortnite-buy-skin-${skin.id}`}
                      onClick={() => handleBuy("skin", skin.id, skin.price, skin.name)}
                      disabled={!canAfford || !isSkinPurchasable(skin.id)}
                      style={buyButtonStyle(!canAfford || !isSkinPurchasable(skin.id))}
                    >
                      {!isSkinPurchasable(skin.id)
                        ? "販売終了"
                        : canAfford
                          ? `${skin.price} Vコインで購入`
                          : "Vコインが足りません"}
                    </button>
                  )}
                  {owned && archiveButton("skin", skin.id, skin.name, skin.id === DEFAULT_SKIN_ID)}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ===== サイドキック（2026-12-04 L-35） ===== */}
      {tab === "sidekick" && (
        <>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 16,
              padding: 12,
              marginBottom: 16,
              background: "#1a2436",
              borderRadius: 10,
              border: equippedSidekick
                ? `2px solid ${RARITY_COLORS[equippedSidekick.rarity]}`
                : "2px solid #ffd54f55",
            }}
          >
            {equippedSidekick ? (
              <>
                <SidekickPreview sidekick={equippedSidekick} size={96} />
                <div>
                  <div style={{ fontSize: 12, color: "#9fb0c3" }}>連れているサイドキック（試合中、プレイヤーの横を歩きます）</div>
                  <div style={{ fontSize: 18, fontWeight: 700 }}>{equippedSidekick.name}</div>
                  <div style={{ fontSize: 13, color: RARITY_COLORS[equippedSidekick.rarity] }}>
                    {RARITY_LABELS[equippedSidekick.rarity]}
                  </div>
                  <div style={{ fontSize: 12, color: "#9fb0c3", marginTop: 4 }}>
                    {equippedSidekick.description}
                  </div>
                  <button
                    type="button"
                    data-testid="fortnite-unequip-sidekick"
                    onClick={handleUnequipSidekick}
                    style={{
                      marginTop: 8,
                      padding: "6px 12px",
                      fontSize: 13,
                      fontWeight: 700,
                      borderRadius: 6,
                      border: "1px solid rgba(255,255,255,0.4)",
                      background: "transparent",
                      color: "#fff",
                      cursor: "pointer",
                    }}
                  >
                    外す（相棒なしにする）
                  </button>
                </div>
              </>
            ) : (
              <div>
                <div style={{ fontSize: 12, color: "#9fb0c3" }}>連れているサイドキック</div>
                <div style={{ fontSize: 18, fontWeight: 700 }}>なし</div>
                <div style={{ fontSize: 12, color: "#9fb0c3", marginTop: 4 }}>
                  サイドキックはプレイヤーの横を歩く相棒です。スキンの見た目は変わりません。下の一覧から所持しているサイドキックを選んで連れていけます。
                </div>
              </div>
            )}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {SIDEKICKS.filter((sidekick) => filterArchived("sidekick", sidekick.id)).map((sidekick) => {
              const owned = ownedSidekickIds.includes(sidekick.id);
              const isEquipped = sidekick.id === equippedSidekickId;
              const canAfford = balance >= sidekick.price;
              return (
                <div key={sidekick.id} data-testid={`fortnite-sidekick-${sidekick.id}`} style={cardStyle(isEquipped, sidekick.rarity, owned)}>
                  <SidekickPreview sidekick={sidekick} />
                  <div style={{ fontSize: 14, fontWeight: 700, textAlign: "center" }}>{sidekick.name}</div>
                  <div style={{ fontSize: 12, color: RARITY_COLORS[sidekick.rarity] }}>
                    {RARITY_LABELS[sidekick.rarity]}
                  </div>
                  <div style={{ fontSize: 12, color: "#9fb0c3", textAlign: "center" }}>{sidekick.description}</div>
                  {sidekick.set ? (
                    <div style={{ fontSize: 12, color: "#9fb0c3", textAlign: "center" }}>{sidekick.set} セット</div>
                  ) : null}
                  {owned ? (
                    <button
                      type="button"
                      data-testid={`fortnite-equip-sidekick-${sidekick.id}`}
                      onClick={() => handleEquipSidekick(sidekick.id)}
                      disabled={isEquipped}
                      style={{
                        padding: "6px 12px",
                        fontSize: 13,
                        fontWeight: 700,
                        borderRadius: 6,
                        border: "none",
                        cursor: isEquipped ? "default" : "pointer",
                        background: isEquipped ? RARITY_COLORS[sidekick.rarity] : "#2f6fd0",
                        color: "#fff",
                      }}
                    >
                      {isEquipped ? "連れている" : "連れていく"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid={`fortnite-buy-sidekick-${sidekick.id}`}
                      onClick={() => handleBuy("sidekick", sidekick.id, sidekick.price, sidekick.name)}
                      disabled={!canAfford || !isSidekickPurchasable(sidekick.id)}
                      style={buyButtonStyle(!canAfford || !isSidekickPurchasable(sidekick.id))}
                    >
                      {!isSidekickPurchasable(sidekick.id)
                        ? "販売終了"
                        : canAfford
                          ? `${sidekick.price} Vコインで購入`
                          : "Vコインが足りません"}
                    </button>
                  )}
                  {owned && archiveButton("sidekick", sidekick.id, sidekick.name, false)}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ===== バックブリング（2026-12-17 L-51） ===== */}
      {tab === "backBling" && (
        <>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 16,
              padding: 12,
              marginBottom: 16,
              background: "#1a2436",
              borderRadius: 10,
              border: equippedBackBling
                ? `2px solid ${RARITY_COLORS[equippedBackBling.rarity]}`
                : "2px solid #ffd54f55",
            }}
          >
            {equippedBackBling ? (
              <div>
                <div style={{ fontSize: 12, color: "#9fb0c3" }}>装備中のバックブリング</div>
                <div style={{ fontSize: 18, fontWeight: 700 }}>
                  {equippedBackBling.icon} {equippedBackBling.name}
                </div>
                <div style={{ fontSize: 13, color: RARITY_COLORS[equippedBackBling.rarity] }}>
                  {RARITY_LABELS[equippedBackBling.rarity]}
                </div>
                <button
                  type="button"
                  data-testid="fortnite-unequip-backbling"
                  onClick={handleUnequipBackBling}
                  style={{
                    marginTop: 8,
                    padding: "6px 12px",
                    fontSize: 13,
                    fontWeight: 700,
                    borderRadius: 6,
                    border: "1px solid rgba(255,255,255,0.4)",
                    background: "transparent",
                    color: "#fff",
                    cursor: "pointer",
                  }}
                >
                  外す
                </button>
              </div>
            ) : (
              <div>
                <div style={{ fontSize: 12, color: "#9fb0c3" }}>装備中のバックブリング</div>
                <div style={{ fontSize: 18, fontWeight: 700 }}>なし</div>
              </div>
            )}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {BACK_BLINGS.filter((b) => filterArchived("backBling", b.id)).map((b: BackBlingDef) => {
              const owned = ownedBackBlingIds.includes(b.id);
              const isEquipped = b.id === equippedBackBlingId;
              return (
                <div key={b.id} data-testid={`fortnite-backbling-${b.id}`} style={cardStyle(isEquipped, b.rarity, owned)}>
                  <div aria-hidden style={{ fontSize: 40, textAlign: "center" }}>{b.icon}</div>
                  <div style={{ fontSize: 14, fontWeight: 700, textAlign: "center" }}>{b.name}</div>
                  <div style={{ fontSize: 12, color: RARITY_COLORS[b.rarity] }}>
                    {RARITY_LABELS[b.rarity]}
                  </div>
                  <div style={{ fontSize: 12, color: "#9fb0c3", textAlign: "center" }}>{b.description}</div>
                  {b.set ? (
                    <div style={{ fontSize: 12, color: "#9fb0c3", textAlign: "center" }}>{b.set} セット</div>
                  ) : null}
                  {owned ? (
                    <button
                      type="button"
                      data-testid={`fortnite-equip-backbling-${b.id}`}
                      onClick={() => handleEquipBackBling(b.id)}
                      disabled={isEquipped}
                      style={{
                        padding: "6px 12px",
                        fontSize: 13,
                        fontWeight: 700,
                        borderRadius: 6,
                        border: "none",
                        cursor: isEquipped ? "default" : "pointer",
                        background: isEquipped ? RARITY_COLORS[b.rarity] : "#2f6fd0",
                        color: "#fff",
                      }}
                    >
                      {isEquipped ? "装備中" : "装備する"}
                    </button>
                  ) : (
                    <div style={{ fontSize: 12, color: "#9fb0c3", textAlign: "center" }}>
                      {b.passOnly ? "イベント・パス報酬" : `${b.price} Vコイン`}
                    </div>
                  )}
                  {owned && archiveButton("backBling", b.id, b.name, false)}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ===== グライダー ===== */}
      {tab === "glider" && (
        <>
          {/* グライダープレビュー（19巡 L-4）：装備中のスキンにグライダーを付けて3D表示。 */}
          <div
            data-testid="fortnite-glider-preview"
            style={{
              padding: 12,
              marginBottom: 16,
              background: "#1a2436",
              borderRadius: 10,
              border: `2px solid ${RARITY_COLORS[(previewGlider ?? equippedGlider).rarity]}`,
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 4 }}>グライダープレビュー</div>
            <div style={{ fontSize: 12, color: "#9fb0c3", marginBottom: 10, lineHeight: 1.6 }}>
              {previewGlider
                ? `「${previewGlider.name}」を装備中のスキン「${equippedSkin.name}」で試しています。`
                : `装備中の「${equippedGlider.name}」を表示しています。下のグライダーの「▶ プレビュー」を押すと、ここで3Dで見られます。未所持のものも試せます。`}
            </div>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
              <SkinPreview3D skin={equippedSkin} playingEmote={null} playKey={0} strawHat={false} glider={previewGlider ?? equippedGlider} />
              {previewGlider && (
                <button
                  type="button"
                  data-testid="fortnite-preview-glider-stop"
                  onClick={() => setPreviewGlider(null)}
                  style={{
                    padding: "6px 16px",
                    fontSize: 13,
                    fontWeight: 700,
                    borderRadius: 999,
                    border: "1px solid rgba(255,255,255,0.4)",
                    background: "transparent",
                    color: "#fff",
                    cursor: "pointer",
                  }}
                >
                  ■ 停止
                </button>
              )}
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {GLIDERS.filter((glider) => filterArchived("glider", glider.id)).map((glider) => {
              const owned = ownedGliderIds.includes(glider.id);
              const isEquipped = glider.id === equippedGliderId;
              const canAfford = balance >= glider.price;
              return (
                <div key={glider.id} data-testid={`fortnite-glider-${glider.id}`} style={cardStyle(isEquipped, glider.rarity, owned)}>
                  <GliderPreview glider={glider} />
                  <div style={{ fontSize: 14, fontWeight: 700, textAlign: "center" }}>{glider.name}</div>
                  <div style={{ fontSize: 12, color: RARITY_COLORS[glider.rarity] }}>
                    {RARITY_LABELS[glider.rarity]}
                  </div>
                  <button
                    type="button"
                    data-testid={`fortnite-preview-glider-${glider.id}`}
                    onClick={() => setPreviewGlider(glider)}
                    style={{
                      padding: "6px 12px",
                      fontSize: 13,
                      fontWeight: 700,
                      borderRadius: 6,
                      border: "1px solid rgba(255,255,255,0.4)",
                      background: "transparent",
                      color: "#fff",
                      cursor: "pointer",
                    }}
                  >
                    ▶ プレビュー
                  </button>
                  {owned ? (
                    <button
                      type="button"
                      data-testid={`fortnite-equip-glider-${glider.id}`}
                      onClick={() => handleEquipGlider(glider.id)}
                      disabled={isEquipped}
                      style={{
                        padding: "6px 12px",
                        fontSize: 13,
                        fontWeight: 700,
                        borderRadius: 6,
                        border: "none",
                        cursor: isEquipped ? "default" : "pointer",
                        background: isEquipped ? RARITY_COLORS[glider.rarity] : "#2f6fd0",
                        color: "#fff",
                      }}
                    >
                      {isEquipped ? "装備中" : "装備する"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid={`fortnite-buy-glider-${glider.id}`}
                      onClick={() => handleBuy("glider", glider.id, glider.price, glider.name)}
                      disabled={!canAfford}
                      style={buyButtonStyle(!canAfford)}
                    >
                      {canAfford ? `${glider.price} Vコインで購入` : "Vコインが足りません"}
                    </button>
                  )}
                  {owned && archiveButton("glider", glider.id, glider.name, glider.id === DEFAULT_GLIDER_ID)}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ===== ツルハシ ===== */}
      {tab === "pickaxe" && (
        <>
          {/* ツルハシプレビュー（19巡 L-4）：装備中のスキンにツルハシを持たせて3D表示。 */}
          <div
            data-testid="fortnite-pickaxe-preview"
            style={{
              padding: 12,
              marginBottom: 16,
              background: "#1a2436",
              borderRadius: 10,
              border: `2px solid ${RARITY_COLORS[(previewPickaxe ?? equippedPickaxe).rarity]}`,
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 4 }}>ツルハシプレビュー</div>
            <div style={{ fontSize: 12, color: "#9fb0c3", marginBottom: 10, lineHeight: 1.6 }}>
              {previewPickaxe
                ? `「${previewPickaxe.name}」を装備中のスキン「${equippedSkin.name}」で試しています。`
                : `装備中の「${equippedPickaxe.name}」を表示しています。下のツルハシの「▶ プレビュー」を押すと、ここで3Dで見られます。未所持のものも試せます。`}
            </div>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
              <SkinPreview3D skin={equippedSkin} playingEmote={null} playKey={0} strawHat={false} pickaxe={previewPickaxe ?? equippedPickaxe} />
              {previewPickaxe && (
                <button
                  type="button"
                  data-testid="fortnite-preview-pickaxe-stop"
                  onClick={() => setPreviewPickaxe(null)}
                  style={{
                    padding: "6px 16px",
                    fontSize: 13,
                    fontWeight: 700,
                    borderRadius: 999,
                    border: "1px solid rgba(255,255,255,0.4)",
                    background: "transparent",
                    color: "#fff",
                    cursor: "pointer",
                  }}
                >
                  ■ 停止
                </button>
              )}
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {PICKAXES.filter((pickaxe) => filterArchived("pickaxe", pickaxe.id)).map((pickaxe) => {
              const owned = ownedPickaxeIds.includes(pickaxe.id);
              const isEquipped = pickaxe.id === equippedPickaxeId;
              const canAfford = balance >= pickaxe.price;
              return (
                <div key={pickaxe.id} data-testid={`fortnite-pickaxe-${pickaxe.id}`} style={cardStyle(isEquipped, pickaxe.rarity, owned)}>
                  <PickaxePreview pickaxe={pickaxe} />
                  <div style={{ fontSize: 14, fontWeight: 700, textAlign: "center" }}>{pickaxe.name}</div>
                  <div style={{ fontSize: 12, color: RARITY_COLORS[pickaxe.rarity] }}>
                    {RARITY_LABELS[pickaxe.rarity]}
                  </div>
                  <button
                    type="button"
                    data-testid={`fortnite-preview-pickaxe-${pickaxe.id}`}
                    onClick={() => setPreviewPickaxe(pickaxe)}
                    style={{
                      padding: "6px 12px",
                      fontSize: 13,
                      fontWeight: 700,
                      borderRadius: 6,
                      border: "1px solid rgba(255,255,255,0.4)",
                      background: "transparent",
                      color: "#fff",
                      cursor: "pointer",
                    }}
                  >
                    ▶ プレビュー
                  </button>
                  {owned ? (
                    <button
                      type="button"
                      data-testid={`fortnite-equip-pickaxe-${pickaxe.id}`}
                      onClick={() => handleEquipPickaxe(pickaxe.id)}
                      disabled={isEquipped}
                      style={{
                        padding: "6px 12px",
                        fontSize: 13,
                        fontWeight: 700,
                        borderRadius: 6,
                        border: "none",
                        cursor: isEquipped ? "default" : "pointer",
                        background: isEquipped ? RARITY_COLORS[pickaxe.rarity] : "#2f6fd0",
                        color: "#fff",
                      }}
                    >
                      {isEquipped ? "装備中" : "装備する"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid={`fortnite-buy-pickaxe-${pickaxe.id}`}
                      onClick={() => handleBuy("pickaxe", pickaxe.id, pickaxe.price, pickaxe.name)}
                      disabled={!canAfford}
                      style={buyButtonStyle(!canAfford)}
                    >
                      {canAfford ? `${pickaxe.price} Vコインで購入` : "Vコインが足りません"}
                    </button>
                  )}
                  {owned && archiveButton("pickaxe", pickaxe.id, pickaxe.name, pickaxe.id === DEFAULT_PICKAXE_ID)}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ===== コントレイル（0502 #2） ===== */}
      {tab === "contrail" && (
        <>
          {/* コントレイルプレビュー（19巡 L-4）：装備中のスキンの背後に軌跡を描いて3D表示。 */}
          <div
            data-testid="fortnite-contrail-preview"
            style={{
              padding: 12,
              marginBottom: 16,
              background: "#1a2436",
              borderRadius: 10,
              border: `2px solid ${RARITY_COLORS[(previewContrail ?? equippedContrail).rarity]}`,
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 4 }}>コントレイルプレビュー</div>
            <div style={{ fontSize: 12, color: "#9fb0c3", marginBottom: 10, lineHeight: 1.6 }}>
              {previewContrail
                ? `「${previewContrail.name}」を装備中のスキン「${equippedSkin.name}」で試しています。`
                : `装備中の「${equippedContrail.name}」を表示しています。下のコントレイルの「▶ プレビュー」を押すと、ここで3Dで見られます。未所持のものも試せます。`}
              <br />
              バスから降りてスカイダイビング中・グライダー中に、グライダーの後ろに軌跡を引きます。
            </div>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
              <SkinPreview3D skin={equippedSkin} playingEmote={null} playKey={0} strawHat={false} contrail={previewContrail ?? equippedContrail} />
              {previewContrail && (
                <button
                  type="button"
                  data-testid="fortnite-preview-contrail-stop"
                  onClick={() => setPreviewContrail(null)}
                  style={{
                    padding: "6px 16px",
                    fontSize: 13,
                    fontWeight: 700,
                    borderRadius: 999,
                    border: "1px solid rgba(255,255,255,0.4)",
                    background: "transparent",
                    color: "#fff",
                    cursor: "pointer",
                  }}
                >
                  ■ 停止
                </button>
              )}
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {CONTRAILS.filter((contrail) => filterArchived("contrail", contrail.id)).map((contrail) => {
              const owned = ownedContrailIds.includes(contrail.id);
              const isEquipped = contrail.id === equippedContrailId;
              const canAfford = balance >= contrail.price;
              return (
                <div key={contrail.id} data-testid={`fortnite-contrail-${contrail.id}`} style={cardStyle(isEquipped, contrail.rarity, owned)}>
                  <ContrailPreview contrail={contrail} />
                  <div style={{ fontSize: 14, fontWeight: 700, textAlign: "center" }}>{contrail.name}</div>
                  <div style={{ fontSize: 12, color: RARITY_COLORS[contrail.rarity] }}>
                    {RARITY_LABELS[contrail.rarity]}
                  </div>
                  <button
                    type="button"
                    data-testid={`fortnite-preview-contrail-${contrail.id}`}
                    onClick={() => setPreviewContrail(contrail)}
                    style={{
                      padding: "6px 12px",
                      fontSize: 13,
                      fontWeight: 700,
                      borderRadius: 6,
                      border: "1px solid rgba(255,255,255,0.4)",
                      background: "transparent",
                      color: "#fff",
                      cursor: "pointer",
                    }}
                  >
                    ▶ プレビュー
                  </button>
                  {owned ? (
                    <button
                      type="button"
                      data-testid={`fortnite-equip-contrail-${contrail.id}`}
                      onClick={() => handleEquipContrail(contrail.id)}
                      disabled={isEquipped}
                      style={{
                        padding: "6px 12px",
                        fontSize: 13,
                        fontWeight: 700,
                        borderRadius: 6,
                        border: "none",
                        cursor: isEquipped ? "default" : "pointer",
                        background: isEquipped ? RARITY_COLORS[contrail.rarity] : "#2f6fd0",
                        color: "#fff",
                      }}
                    >
                      {isEquipped ? "装備中" : "装備する"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid={`fortnite-buy-contrail-${contrail.id}`}
                      onClick={() => handleBuy("contrail", contrail.id, contrail.price, contrail.name)}
                      disabled={!canAfford}
                      style={buyButtonStyle(!canAfford)}
                    >
                      {canAfford ? `${contrail.price} Vコインで購入` : "Vコインが足りません"}
                    </button>
                  )}
                  {owned && archiveButton("contrail", contrail.id, contrail.name, contrail.id === DEFAULT_CONTRAIL_ID)}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ===== スプレー（0502 #3） ===== */}
      {tab === "spray" && (
        <>
          {/* スプレープレビュー（19巡 L-4）：装備中のスキンの背後の壁にスプレーを描いて3D表示。 */}
          <div
            data-testid="fortnite-spray-preview"
            style={{
              padding: 12,
              marginBottom: 16,
              background: "#1a2436",
              borderRadius: 10,
              border: `2px solid ${RARITY_COLORS[(previewSpray ?? equippedSpray).rarity]}`,
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 4 }}>スプレープレビュー</div>
            <div style={{ fontSize: 12, color: "#9fb0c3", marginBottom: 10, lineHeight: 1.6 }}>
              {previewSpray
                ? `「${previewSpray.name}」を装備中のスキン「${equippedSkin.name}」で試しています。`
                : `装備中の「${equippedSpray.name}」を表示しています。下のスプレーの「▶ プレビュー」を押すと、ここで3Dで見られます。未所持のものも試せます。`}
              <br />
              試合中にYキーで地面に貼れます（3秒クールダウン・60秒で消えます）。
            </div>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
              <SkinPreview3D skin={equippedSkin} playingEmote={null} playKey={0} strawHat={false} spray={previewSpray ?? equippedSpray} />
              {previewSpray && (
                <button
                  type="button"
                  data-testid="fortnite-preview-spray-stop"
                  onClick={() => setPreviewSpray(null)}
                  style={{
                    padding: "6px 16px",
                    fontSize: 13,
                    fontWeight: 700,
                    borderRadius: 999,
                    border: "1px solid rgba(255,255,255,0.4)",
                    background: "transparent",
                    color: "#fff",
                    cursor: "pointer",
                  }}
                >
                  ■ 停止
                </button>
              )}
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {SPRAYS.filter((spray) => filterArchived("spray", spray.id)).map((spray) => {
              const owned = ownedSprayIds.includes(spray.id);
              const isEquipped = spray.id === equippedSprayId;
              const canAfford = balance >= spray.price;
              return (
                <div key={spray.id} data-testid={`fortnite-spray-${spray.id}`} style={cardStyle(isEquipped, spray.rarity, owned)}>
                  <SprayPreview spray={spray} />
                  <div style={{ fontSize: 14, fontWeight: 700, textAlign: "center" }}>{spray.name}</div>
                  <div style={{ fontSize: 12, color: RARITY_COLORS[spray.rarity] }}>
                    {RARITY_LABELS[spray.rarity]}
                  </div>
                  <button
                    type="button"
                    data-testid={`fortnite-preview-spray-${spray.id}`}
                    onClick={() => setPreviewSpray(spray)}
                    style={{
                      padding: "6px 12px",
                      fontSize: 13,
                      fontWeight: 700,
                      borderRadius: 6,
                      border: "1px solid rgba(255,255,255,0.4)",
                      background: "transparent",
                      color: "#fff",
                      cursor: "pointer",
                    }}
                  >
                    ▶ プレビュー
                  </button>
                  {owned ? (
                    <button
                      type="button"
                      data-testid={`fortnite-equip-spray-${spray.id}`}
                      onClick={() => handleEquipSpray(spray.id)}
                      disabled={isEquipped}
                      style={{
                        padding: "6px 12px",
                        fontSize: 13,
                        fontWeight: 700,
                        borderRadius: 6,
                        border: "none",
                        cursor: isEquipped ? "default" : "pointer",
                        background: isEquipped ? RARITY_COLORS[spray.rarity] : "#2f6fd0",
                        color: "#fff",
                      }}
                    >
                      {isEquipped ? "装備中" : "装備する"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid={`fortnite-buy-spray-${spray.id}`}
                      onClick={() => handleBuy("spray", spray.id, spray.price, spray.name)}
                      disabled={!canAfford}
                      style={buyButtonStyle(!canAfford)}
                    >
                      {canAfford ? `${spray.price} Vコインで購入` : "Vコインが足りません"}
                    </button>
                  )}
                  {owned && archiveButton("spray", spray.id, spray.name, spray.id === DEFAULT_SPRAY_ID)}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ===== エモーティコン（2330 #5） ===== */}
      {tab === "emoticon" && (
        <>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 16,
              padding: 12,
              marginBottom: 16,
              background: "#1a2436",
              borderRadius: 10,
              border: `2px solid ${RARITY_COLORS[equippedEmoticon.rarity]}`,
            }}
          >
            <EmoticonPreview emoticon={equippedEmoticon} />
            <div>
              <div style={{ fontSize: 12, color: "#9fb0c3" }}>装備中（ホイールに登録済み）</div>
              <div style={{ fontSize: 18, fontWeight: 700 }}>{equippedEmoticon.name}</div>
              <div style={{ fontSize: 13, color: RARITY_COLORS[equippedEmoticon.rarity] }}>
                {RARITY_LABELS[equippedEmoticon.rarity]}
              </div>
              <div style={{ fontSize: 12, color: "#9fb0c3", marginTop: 4 }}>
                {equippedEmoticon.description}
                試合中の頭上表示は次回対応のため、まだ頭には出ません。
              </div>
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {EMOTICONS.filter((emoticon) => filterArchived("emoticon", emoticon.id)).map((emoticon) => {
              const owned = ownedEmoticonIds.includes(emoticon.id);
              const isEquipped = emoticon.id === equippedEmoticonId;
              const canAfford = balance >= emoticon.price;
              return (
                <div key={emoticon.id} data-testid={`fortnite-emoticon-${emoticon.id}`} style={cardStyle(isEquipped, emoticon.rarity, owned)}>
                  <EmoticonPreview emoticon={emoticon} />
                  <div style={{ fontSize: 14, fontWeight: 700, textAlign: "center" }}>{emoticon.name}</div>
                  <div style={{ fontSize: 12, color: RARITY_COLORS[emoticon.rarity] }}>
                    {RARITY_LABELS[emoticon.rarity]}
                  </div>
                  <div style={{ fontSize: 12, color: "#9fb0c3", textAlign: "center" }}>{emoticon.description}</div>
                  {owned ? (
                    <button
                      type="button"
                      data-testid={`fortnite-equip-emoticon-${emoticon.id}`}
                      onClick={() => handleEquipEmoticon(emoticon.id)}
                      disabled={isEquipped}
                      style={{
                        padding: "6px 12px",
                        fontSize: 13,
                        fontWeight: 700,
                        borderRadius: 6,
                        border: "none",
                        cursor: isEquipped ? "default" : "pointer",
                        background: isEquipped ? RARITY_COLORS[emoticon.rarity] : "#2f6fd0",
                        color: "#fff",
                      }}
                    >
                      {isEquipped ? "装備中" : "装備する"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid={`fortnite-buy-emoticon-${emoticon.id}`}
                      onClick={() => handleBuy("emoticon", emoticon.id, emoticon.price, emoticon.name)}
                      disabled={!canAfford}
                      style={buyButtonStyle(!canAfford)}
                    >
                      {canAfford ? `${emoticon.price} Vコインで購入` : "Vコインが足りません"}
                    </button>
                  )}
                  {owned && archiveButton("emoticon", emoticon.id, emoticon.name, emoticon.id === DEFAULT_EMOTICON_ID)}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ===== トイ（2330 #6） ===== */}
      {tab === "toy" && (
        <>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 16,
              padding: 12,
              marginBottom: 16,
              background: "#1a2436",
              borderRadius: 10,
              border: `2px solid ${RARITY_COLORS[equippedToy.rarity]}`,
            }}
          >
            <ToyPreview toy={equippedToy} />
            <div>
              <div style={{ fontSize: 12, color: "#9fb0c3" }}>装備中（ホイールに登録済み）</div>
              <div style={{ fontSize: 18, fontWeight: 700 }}>{equippedToy.name}</div>
              <div style={{ fontSize: 13, color: RARITY_COLORS[equippedToy.rarity] }}>
                {RARITY_LABELS[equippedToy.rarity]}
              </div>
              <div style={{ fontSize: 12, color: "#9fb0c3", marginTop: 4 }}>
                {equippedToy.description}
                投げて遊ぶ挙動はエンジンの対応が必要なため次回対応です。
              </div>
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {TOYS.filter((toy) => filterArchived("toy", toy.id)).map((toy) => {
              const owned = ownedToyIds.includes(toy.id);
              const isEquipped = toy.id === equippedToyId;
              const canAfford = balance >= toy.price;
              return (
                <div key={toy.id} data-testid={`fortnite-toy-${toy.id}`} style={cardStyle(isEquipped, toy.rarity, owned)}>
                  <ToyPreview toy={toy} />
                  <div style={{ fontSize: 14, fontWeight: 700, textAlign: "center" }}>{toy.name}</div>
                  <div style={{ fontSize: 12, color: RARITY_COLORS[toy.rarity] }}>
                    {RARITY_LABELS[toy.rarity]}
                  </div>
                  <div style={{ fontSize: 12, color: "#9fb0c3", textAlign: "center" }}>{toy.description}</div>
                  {owned ? (
                    <button
                      type="button"
                      data-testid={`fortnite-equip-toy-${toy.id}`}
                      onClick={() => handleEquipToy(toy.id)}
                      disabled={isEquipped}
                      style={{
                        padding: "6px 12px",
                        fontSize: 13,
                        fontWeight: 700,
                        borderRadius: 6,
                        border: "none",
                        cursor: isEquipped ? "default" : "pointer",
                        background: isEquipped ? RARITY_COLORS[toy.rarity] : "#2f6fd0",
                        color: "#fff",
                      }}
                    >
                      {isEquipped ? "装備中" : "装備する"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid={`fortnite-buy-toy-${toy.id}`}
                      onClick={() => handleBuy("toy", toy.id, toy.price, toy.name)}
                      disabled={!canAfford}
                      style={buyButtonStyle(!canAfford)}
                    >
                      {canAfford ? `${toy.price} Vコインで購入` : "Vコインが足りません"}
                    </button>
                  )}
                  {owned && archiveButton("toy", toy.id, toy.name, toy.id === DEFAULT_TOY_ID)}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ===== ギズモ（BP-50） ===== */}
      {tab === "gadget" && (
        <>
          <div
            style={{
              padding: 12,
              marginBottom: 16,
              background: "#1a2436",
              borderRadius: 10,
              fontSize: 13,
              color: "#9fb0c3",
              lineHeight: 1.6,
            }}
          >
            ギズモは使い切りのアイテムです。使う挙動（スプライトの抽出）はスプライト系統（D-58）の対応待ちのため、ここでは所持の表示だけです。
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {GADGETS.map((gadget) => {
              const owned = ownedGadgetIds.includes(gadget.id);
              return (
                <div key={gadget.id} data-testid={`fortnite-gadget-${gadget.id}`} style={cardStyle(false, gadget.rarity, owned)}>
                  <GadgetPreview gadget={gadget} />
                  <div style={{ fontSize: 14, fontWeight: 700, textAlign: "center" }}>{gadget.name}</div>
                  <div style={{ fontSize: 12, color: RARITY_COLORS[gadget.rarity] }}>
                    {RARITY_LABELS[gadget.rarity]}
                  </div>
                  <div style={{ fontSize: 12, color: "#9fb0c3", textAlign: "center" }}>{gadget.description}</div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: owned ? "#7ee2a8" : "#9fb0c3" }}>
                    {owned ? "所持中" : "未所持"}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ===== エモート ===== */}
      {tab === "emote" && (
        <>
          {/* エモートホイール（8枠・#2）。Bキーで開くホイールの中身。1〜6枠は
              ここで選んで下の所持エモートを入れる。7枠は装備中のスキンの
              ビルトインエモート（2330 #4。スキンを変えると中身も変わる。
              ビルトインが無いスキンでは空欄）、8枠はミミック（近くで踊る人の
              エモートを真似る枠。所持しているエモートだけ真似できる）。 */}
          <div
            data-testid="fortnite-emote-wheel-slots"
            style={{
              padding: 12,
              marginBottom: 16,
              background: "#1a2436",
              borderRadius: 10,
              border: "2px solid #ffd54f55",
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 4 }}>エモートホイール（Bキー・8枠）</div>
            <div style={{ fontSize: 12, color: "#9fb0c3", marginBottom: 10, lineHeight: 1.6 }}>
              {selectedWheelSlot === null
                ? "1〜6枠のどれかを押してから、下の所持エモートを押すとその枠に入ります。試合中はBキーでホイールを開き、1〜8キーまたはクリックで使えます。お気に入り（★）は第2ホイールから使えます。7枠は装備中のスキン（「" + equippedSkin.name + "」）のビルトイン「" + (equippedBuiltInEmote?.name ?? "なし") + "」です。8枠はミミック（近くで踊る人のエモートを真似る枠。8キーで使えます）です。"
                : `${selectedWheelSlot + 1}枠に入れるエモートを下から選んでください。`}
            </div>
            {/* ホイールに登録されているエモーティコン／トイ（2330 #5/#6）。
                エモート8枠とは別枠としてホイールに登録済み。頭上表示・投げる
                挙動は次回対応のため、ここでは登録内容の表示だけ。 */}
            <div style={{ fontSize: 12, color: "#9fb0c3", marginBottom: 10, lineHeight: 1.6 }}>
              ホイール登録：エモーティコン「{EMOTICONS.find((e) => e.id === wheelCosmetics.emoticonId)?.name ?? "—"}」
              ・トイ「{TOYS.find((t) => t.id === wheelCosmetics.toyId)?.name ?? "—"}」
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(8, 1fr)", gap: 8 }}>
              {wheelDisplay.map((slot) => {
                const def = EMOTES.find((e) => e.id === slot.id);
                const selected = slot.slotIndex !== null && selectedWheelSlot === slot.slotIndex;
                return (
                  <button
                    key={slot.label}
                    type="button"
                    data-testid={`fortnite-emote-wheel-slot-${slot.label.startsWith("7") ? 7 : slot.label.startsWith("8") ? 8 : (slot.slotIndex ?? 0) + 1}`}
                    disabled={!slot.custom}
                    onClick={() => slot.slotIndex !== null && setSelectedWheelSlot(slot.slotIndex)}
                    title={slot.custom ? `${slot.label}に入れるエモートを選ぶ` : `${slot.label}（変更できません）`}
                    style={{
                      padding: "8px 4px",
                      borderRadius: 10,
                      border: selected ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.35)",
                      background: selected ? "rgba(255,213,79,0.25)" : "#0d1420",
                      color: "#fff",
                      cursor: slot.custom ? "pointer" : "default",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 4,
                    }}
                  >
                    <span style={{ fontSize: 24 }} aria-hidden>{def ? EMOTE_ICONS[def.motion] ?? "😤" : "?"}</span>
                    <span style={{ fontSize: 11, fontWeight: 700, textAlign: "center", lineHeight: 1.3 }}>{def?.name ?? "—"}</span>
                    <span style={{ fontSize: 10, color: "#9fb0c3" }}>{slot.label}</span>
                  </button>
                );
              })}
            </div>
            {selectedWheelSlot !== null && (
              <button
                type="button"
                onClick={() => setSelectedWheelSlot(null)}
                style={{ marginTop: 10, padding: "6px 14px", fontSize: 13, borderRadius: 999, border: "1px solid rgba(255,255,255,0.4)", background: "transparent", color: "#fff", cursor: "pointer" }}
              >
                枠の選択をやめる
              </button>
            )}
          </div>
          {/* エモートプレビュー（1902 A-2）：選んだエモートを装備中のスキンで踊らせる。
              ロビーの SkinPreview3D を流用。未所持のエモートも試せる（買う前の確認用）。
              麦わら帽子はロッカーにトグルがないため付けない。 */}
          <div
            data-testid="fortnite-emote-preview"
            style={{
              padding: 12,
              marginBottom: 16,
              background: "#1a2436",
              borderRadius: 10,
              border: "2px solid #ffd54f55",
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 4 }}>エモートプレビュー</div>
            <div style={{ fontSize: 12, color: "#9fb0c3", marginBottom: 10, lineHeight: 1.6 }}>
              {previewEmote
                ? `「${previewEmote.name}」を装備中のスキン「${equippedSkin.name}」で踊っています。`
                : "下のエモートの「▶ プレビュー」を押すと、ここで装備中のスキンが踊ります。未所持のエモートも試せます。"}
            </div>
            {previewEmote && (
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
                <SkinPreview3D skin={equippedSkin} playingEmote={previewEmote} playKey={previewPlayKey} strawHat={false} />
                <button
                  type="button"
                  data-testid="fortnite-preview-stop"
                  onClick={handleStopPreviewEmote}
                  style={{
                    padding: "6px 16px",
                    fontSize: 13,
                    fontWeight: 700,
                    borderRadius: 999,
                    border: "1px solid rgba(255,255,255,0.4)",
                    background: "transparent",
                    color: "#fff",
                    cursor: "pointer",
                  }}
                >
                  ■ 停止
                </button>
              </div>
            )}
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 16,
              padding: 12,
              marginBottom: 16,
              background: "#1a2436",
              borderRadius: 10,
              border: `2px solid ${RARITY_COLORS[equippedEmote.rarity]}`,
            }}
          >
            <div style={{ fontSize: 40 }} aria-hidden>
              {EMOTE_ICONS[equippedEmote.motion] ?? "😤"}
            </div>
            <div>
              <div style={{ fontSize: 12, color: "#9fb0c3" }}>装備中</div>
              <div style={{ fontSize: 18, fontWeight: 700 }}>{equippedEmote.name}</div>
              <div style={{ fontSize: 13, color: RARITY_COLORS[equippedEmote.rarity] }}>
                {RARITY_LABELS[equippedEmote.rarity]}
              </div>
              <div style={{ fontSize: 13, color: "#9fb0c3" }}>{equippedEmote.description}</div>
            </div>
          </div>
          {/* ホイール並び替え（E-44）：お気に入り第2ホイールとこの一覧の順序。
              試合中のホイールにも同じ並びが適用される。 */}
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13, color: "#9fb0c3" }}>並び替え</span>
            {EMOTE_WHEEL_SORT_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                data-testid={`fortnite-emote-sort-${opt.id}`}
                onClick={() => setEmoteWheelSortState(setEmoteWheelSort(opt.id))}
                style={{
                  padding: "6px 12px",
                  fontSize: 13,
                  fontWeight: 700,
                  borderRadius: 999,
                  border: "1px solid rgba(255,255,255,0.4)",
                  cursor: "pointer",
                  background: emoteWheelSort === opt.id ? "rgba(255,213,79,0.25)" : "transparent",
                  color: emoteWheelSort === opt.id ? "#ffd54f" : "#fff",
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {/* 裏技 F1：隠しエモートは未所持なら一覧に出さない（ショップにも出ない）。 */}
            {sortEmoteIds(
              EMOTES.filter((emote: EmoteDef) => !emote.secret || ownedEmoteIds.includes(emote.id))
                .filter((emote: EmoteDef) => filterArchived("emote", emote.id))
                .map((emote: EmoteDef) => emote.id),
              emoteWheelSort,
              ownedEmoteIds,
            )
              .map((id: string) => EMOTES.find((emote: EmoteDef) => emote.id === id))
              .filter((emote: EmoteDef | undefined): emote is EmoteDef => emote !== undefined)
              .map((emote: EmoteDef) => {
              const owned = ownedEmoteIds.includes(emote.id);
              const isEquipped = emote.id === equippedEmoteId;
              const canAfford = balance >= emote.price;
              const icon = EMOTE_ICONS[emote.motion] ?? "😤";
              return (
                <div key={emote.id} data-testid={`fortnite-emote-${emote.id}`} style={cardStyle(isEquipped, emote.rarity, owned)}>
                  <div style={{ fontSize: 40 }} aria-hidden>{icon}</div>
                  <div style={{ fontSize: 14, fontWeight: 700, textAlign: "center" }}>{emote.name}</div>
                  <div style={{ fontSize: 12, color: RARITY_COLORS[emote.rarity] }}>
                    {RARITY_LABELS[emote.rarity]}
                  </div>
                  <div style={{ fontSize: 12, color: "#9fb0c3", textAlign: "center" }}>{emote.description}</div>
                  <button
                    type="button"
                    data-testid={`fortnite-preview-emote-${emote.id}`}
                    onClick={() => handlePreviewEmote(emote)}
                    title="装備中のスキンでこのエモートを踊らせて試す（未所持でも試せます）"
                    style={{
                      padding: "6px 12px",
                      fontSize: 13,
                      fontWeight: 700,
                      borderRadius: 6,
                      border: "1px solid rgba(255,255,255,0.4)",
                      cursor: "pointer",
                      background: previewEmote?.id === emote.id ? "rgba(255,213,79,0.25)" : "transparent",
                      color: "#ffd54f",
                    }}
                  >
                    ▶ プレビュー
                  </button>
                  {selectedWheelSlot !== null && owned && (
                    <button
                      type="button"
                      data-testid={`fortnite-wheel-assign-${emote.id}`}
                      onClick={() => handleWheelSlotAssign(emote.id)}
                      style={{
                        padding: "6px 12px",
                        fontSize: 13,
                        fontWeight: 700,
                        borderRadius: 6,
                        border: "none",
                        cursor: "pointer",
                        background: "#ffd54f",
                        color: "#222",
                      }}
                    >
                      {selectedWheelSlot + 1}枠に入れる
                    </button>
                  )}
                  {owned && (
                    <button
                      type="button"
                      data-testid={`fortnite-favorite-emote-${emote.id}`}
                      onClick={() => handleToggleFavorite(emote.id)}
                      title={isEmoteFavorite(emote.id) ? "お気に入りから外す" : "お気に入りに追加（第2ホイール）"}
                      style={{
                        padding: "6px 12px",
                        fontSize: 13,
                        fontWeight: 700,
                        borderRadius: 6,
                        border: "1px solid rgba(255,255,255,0.4)",
                        cursor: "pointer",
                        background: isEmoteFavorite(emote.id) ? "rgba(255,213,79,0.25)" : "transparent",
                        color: "#ffd54f",
                      }}
                    >
                      {isEmoteFavorite(emote.id) ? "★ お気に入り解除" : "☆ お気に入りに追加"}
                    </button>
                  )}
                  {owned ? (
                    <button
                      type="button"
                      data-testid={`fortnite-equip-emote-${emote.id}`}
                      onClick={() => handleEquipEmote(emote.id)}
                      disabled={isEquipped}
                      style={{
                        padding: "6px 12px",
                        fontSize: 13,
                        fontWeight: 700,
                        borderRadius: 6,
                        border: "none",
                        cursor: isEquipped ? "default" : "pointer",
                        background: isEquipped ? RARITY_COLORS[emote.rarity] : "#2f6fd0",
                        color: "#fff",
                      }}
                    >
                      {isEquipped ? "装備中" : "装備する"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid={`fortnite-buy-emote-${emote.id}`}
                      onClick={() => handleBuy("emote", emote.id, emote.price, emote.name)}
                      disabled={!canAfford}
                      style={buyButtonStyle(!canAfford)}
                    >
                      {canAfford ? `${emote.price} Vコインで購入` : "Vコインが足りません"}
                    </button>
                  )}
                  {owned && archiveButton("emote", emote.id, emote.name, emote.id === DEFAULT_EMOTE_ID)}
                </div>
              );
            })}
          </div>
        </>
      )}
      {/* ===== ロビー音楽 ===== */}
      {tab === "music" && (
        <>
          <div
            style={{
              padding: 12,
              marginBottom: 16,
              background: "#1a2436",
              borderRadius: 10,
              border: `2px solid #ffd54f55`,
            }}
          >
            <div style={{ fontSize: 12, color: "#9fb0c3" }}>装備中</div>
            <div style={{ fontSize: 18, fontWeight: 700 }}>
              ♪ {LOBBY_BGM_TRACKS.find((t) => t.id === bgmTrackId)?.name ?? "デフォルト"}
            </div>
            <div style={{ fontSize: 13, color: "#9fb0c3", marginTop: 4, lineHeight: 1.6 }}>
              ロビーで流れる曲です。「デフォルト」だけが最初から使えます。他の曲はバトルパス・
              ショップ・クエストで手に入ります（各曲の入手方法は下に表示）。ロビーBGMは既定でオンです
              （ロビー右上の「♪ BGM」ボタンでオン／オフできます）。バス降下時・ビクトリーロイヤル時の
              曲は下の「モーメンツ」で別に選べます（選ばないときはこの曲が使われます）。
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 12 }}>
            {LOBBY_BGM_TRACKS.filter((track) => filterArchived("music", track.id)).map((track) => {
              const isEquipped = track.id === bgmTrackId;
              const owned = bgmOwnedIds.includes(track.id);
              return (
                <div
                  key={track.id}
                  data-testid={`fortnite-bgm-track-${track.id}`}
                  style={{
                    padding: 12,
                    background: "#1a2436",
                    borderRadius: 10,
                    border: isEquipped ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.25)",
                    opacity: owned ? 1 : 0.75,
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "flex-start",
                    gap: 6,
                  }}
                >
                  <div style={{ fontSize: 24 }} aria-hidden>♪</div>
                  <div style={{ fontSize: 15, fontWeight: 700 }}>{track.name}</div>
                  <div style={{ fontSize: 12, color: "#9fb0c3", lineHeight: 1.6 }}>{track.description}</div>
                  <div style={{ fontSize: 12, color: owned ? "#4caf50" : "#ffb74d", fontWeight: 700 }}>
                    {owned ? "所持済み" : `🔒 ${getLobbyBgmUnlockLabel(track)}`}
                  </div>
                  <button
                    type="button"
                    data-testid={`fortnite-equip-bgm-${track.id}`}
                    onClick={() => handleEquipBgmTrack(track.id)}
                    disabled={isEquipped || !owned}
                    title={owned ? "この曲を装備する" : getLobbyBgmUnlockLabel(track)}
                    style={{
                      padding: "6px 12px",
                      fontSize: 13,
                      fontWeight: 700,
                      borderRadius: 6,
                      border: "none",
                      cursor: isEquipped || !owned ? "default" : "pointer",
                      background: isEquipped ? "#ffd54f" : owned ? "#2f6fd0" : "#555",
                      color: isEquipped ? "#222" : "#fff",
                    }}
                  >
                    {isEquipped ? "装備中" : owned ? "装備する" : "未所持"}
                  </button>
                  {owned && archiveButton("music", track.id, track.name, track.id === "default")}
                </div>
              );
            })}
          </div>
          {/* ---- モーメンツ（17巡 N-4。本家 v34.00 の Game Moments） ---- */}
          <div
            style={{
              marginTop: 16,
              padding: 12,
              background: "#1a2436",
              borderRadius: 10,
              border: "1px solid rgba(255,255,255,0.25)",
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 700 }}>モーメンツ（Moments）</div>
            <div style={{ fontSize: 13, color: "#9fb0c3", marginTop: 4, lineHeight: 1.6 }}>
              バスから降りるときの曲（イントロ）と、ビクトリーロイヤルのときの曲（セレブレーション）を別々に選べます。選ばないときは上のロビーBGMが使われます。所持している曲だけ選べます。
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 10 }}>
              <label style={{ display: "block", fontSize: 13, fontWeight: 700 }}>
                イントロ音楽（バス降下時）
                <select
                  data-testid="fortnite-moments-intro"
                  value={momentsIntroId ?? ""}
                  onChange={(e) => handleSetMomentsTrack("intro", e.target.value === "" ? null : e.target.value)}
                  style={{
                    display: "block",
                    width: "100%",
                    marginTop: 6,
                    padding: "8px 10px",
                    fontSize: 14,
                    borderRadius: 6,
                    border: "1px solid rgba(255,255,255,0.4)",
                    background: "#0f1722",
                    color: "#fff",
                  }}
                >
                  <option value="">ロビーBGMと同じ</option>
                  {LOBBY_BGM_TRACKS.filter(
                    (track) => bgmOwnedIds.includes(track.id) && filterArchived("music", track.id),
                  ).map((track) => (
                    <option key={track.id} value={track.id}>
                      {track.name}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: "block", fontSize: 13, fontWeight: 700 }}>
                セレブレーション音楽（ビクトリーロイヤル時）
                <select
                  data-testid="fortnite-moments-celebration"
                  value={momentsCelebrationId ?? ""}
                  onChange={(e) => handleSetMomentsTrack("celebration", e.target.value === "" ? null : e.target.value)}
                  style={{
                    display: "block",
                    width: "100%",
                    marginTop: 6,
                    padding: "8px 10px",
                    fontSize: 14,
                    borderRadius: 6,
                    border: "1px solid rgba(255,255,255,0.4)",
                    background: "#0f1722",
                    color: "#fff",
                  }}
                >
                  <option value="">ロビーBGMと同じ</option>
                  {LOBBY_BGM_TRACKS.filter(
                    (track) => bgmOwnedIds.includes(track.id) && filterArchived("music", track.id),
                  ).map((track) => (
                    <option key={track.id} value={track.id}>
                      {track.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
