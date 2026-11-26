"use client";
// フォートナイトのロッカー画面（B班：スキン／ロッカー＋2026-11-25 コスメ班）。
// 自己完結：props 不要。スキン・グライダー・ツルハシ・コントレイル・スプレー・
// エモート・ロビー音楽の 7タブで装備切替と、未所持品の Vコイン購入ができる。
// 購入は Vコイン（ゲーム内通貨）のみ。課金はなし。
import { useState } from "react";
import {
  CONTRAILS,
  GLIDERS,
  PICKAXES,
  SKINS,
  SPRAYS,
  getEquippedContrailId,
  getEquippedGliderId,
  getEquippedPickaxeId,
  getEquippedSkinId,
  getEquippedSprayId,
  getOwnedContrailIds,
  getOwnedGliderIds,
  getOwnedPickaxeIds,
  getOwnedSkinIds,
  getOwnedSprayIds,
  setEquippedContrail,
  setEquippedGlider,
  setEquippedPickaxe,
  setEquippedSkin,
  setEquippedSpray,
  unlockContrail,
  unlockGlider,
  unlockPickaxe,
  unlockSpray,
  type ContrailDef,
  type FortniteSkin,
  type GliderDef,
  type PickaxeDef,
  type SprayDef,
} from "@/lib/fortniteCosmetics";
import {
  EMOTE_FAVORITE_MAX,
  EMOTE_WHEEL_BUILTIN_ID,
  EMOTE_WHEEL_CUSTOM_COUNT,
  EMOTES,
  getEmoteWheelSlots,
  getEquippedEmoteId,
  getFavoriteEmoteIds,
  getOwnedEmoteIds,
  getRecentEmoteId,
  isEmoteFavorite,
  setEmoteWheelSlot,
  setEquippedEmote,
  toggleFavoriteEmote,
  unlockEmote,
  type EmoteDef,
} from "@/lib/fortniteEmotes";
import {
  LOBBY_BGM_TRACKS,
  getLobbyBgmTrackId,
  getLobbyBgmUnlockLabel,
  getOwnedLobbyBgmTrackIds,
  isLobbyBgmTrackOwned,
  setLobbyBgmTrackId,
} from "@/lib/fortniteAudio";
import { addVCoins, getVCoinBalance, spendVCoins } from "@/lib/fortniteCurrency";
import { RARITY_COLORS, RARITY_LABELS } from "@/lib/fortniteTypes";

type LockerTab = "skin" | "glider" | "pickaxe" | "contrail" | "spray" | "emote" | "music";

const TABS: { id: LockerTab; label: string }[] = [
  { id: "skin", label: "スキン" },
  { id: "glider", label: "グライダー" },
  { id: "pickaxe", label: "ツルハシ" },
  { id: "contrail", label: "コントレイル" },
  { id: "spray", label: "スプレー" },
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

export default function FortniteLocker() {
  const [tab, setTab] = useState<LockerTab>("skin");
  const [equippedSkinId, setEquippedSkinId] = useState<string>(() => getEquippedSkinId());
  const [ownedSkinIds, setOwnedSkinIds] = useState<string[]>(() => getOwnedSkinIds());
  const [equippedGliderId, setEquippedGliderId] = useState<string>(() => getEquippedGliderId());
  const [ownedGliderIds, setOwnedGliderIds] = useState<string[]>(() => getOwnedGliderIds());
  const [equippedPickaxeId, setEquippedPickaxeId] = useState<string>(() => getEquippedPickaxeId());
  const [ownedPickaxeIds, setOwnedPickaxeIds] = useState<string[]>(() => getOwnedPickaxeIds());
  const [equippedContrailId, setEquippedContrailId] = useState<string>(() => getEquippedContrailId());
  const [ownedContrailIds, setOwnedContrailIds] = useState<string[]>(() => getOwnedContrailIds());
  const [equippedSprayId, setEquippedSprayId] = useState<string>(() => getEquippedSprayId());
  const [ownedSprayIds, setOwnedSprayIds] = useState<string[]>(() => getOwnedSprayIds());
  const [equippedEmoteId, setEquippedEmoteId] = useState<string>(() => getEquippedEmoteId());
  const [ownedEmoteIds, setOwnedEmoteIds] = useState<string[]>(() => getOwnedEmoteIds());
  /** ホイールのカスタマイズ枠（6枠）の内容。 */
  const [wheelSlots, setWheelSlots] = useState<string[]>(() => getEmoteWheelSlots());
  /** 枠に入れる先として選んでいるホイール枠（null = 未選択）。 */
  const [selectedWheelSlot, setSelectedWheelSlot] = useState<number | null>(null);
  /** ホイール予約枠8：さいきん使ったエモート。 */
  const [recentEmoteId, setRecentEmoteId] = useState<string>(() => getRecentEmoteId());
  /** お気に入りエモート（1902 #3。第2ホイールの中身）。 */
  const [favoriteEmoteIds, setFavoriteEmoteIds] = useState<string[]>(() => getFavoriteEmoteIds());
  /** 装備中のロビーBGMトラック。 */
  const [bgmTrackId, setBgmTrackId] = useState<string>(() => getLobbyBgmTrackId());
  /** 所持中のロビーBGMトラック（1902 #2：Default だけ初期解放）。 */
  const [bgmOwnedIds, setBgmOwnedIds] = useState<string[]>(() => getOwnedLobbyBgmTrackIds());
  const [balance, setBalance] = useState<number>(() => getVCoinBalance());
  const [message, setMessage] = useState<string>("");

  const equippedSkin = SKINS.find((s) => s.id === equippedSkinId) ?? SKINS[0];
  const equippedGlider = GLIDERS.find((g) => g.id === equippedGliderId) ?? GLIDERS[0];
  const equippedPickaxe = PICKAXES.find((p) => p.id === equippedPickaxeId) ?? PICKAXES[0];
  const equippedContrail = CONTRAILS.find((c) => c.id === equippedContrailId) ?? CONTRAILS[0];
  const equippedSpray = SPRAYS.find((s) => s.id === equippedSprayId) ?? SPRAYS[0];
  const equippedEmote = EMOTES.find((e) => e.id === equippedEmoteId) ?? EMOTES[0];

  /** ホイール8枠の表示用（1〜6枠＝カスタマイズ可、7枠＝ビルトイン固定、8枠＝さいきん使ったもの）。 */
  const wheelDisplay: { id: string; label: string; custom: boolean; slotIndex: number | null }[] = [
    ...wheelSlots.map((id, i) => ({ id, label: `${i + 1}枠`, custom: true, slotIndex: i as number | null })),
    { id: EMOTE_WHEEL_BUILTIN_ID, label: "7枠・ビルトイン", custom: false, slotIndex: null },
    { id: recentEmoteId, label: "8枠・さいきん", custom: false, slotIndex: null },
  ];

  const refreshOwned = () => {
    setOwnedSkinIds(getOwnedSkinIds());
    setOwnedGliderIds(getOwnedGliderIds());
    setOwnedPickaxeIds(getOwnedPickaxeIds());
    setOwnedContrailIds(getOwnedContrailIds());
    setOwnedSprayIds(getOwnedSprayIds());
    setOwnedEmoteIds(getOwnedEmoteIds());
    setBgmOwnedIds(getOwnedLobbyBgmTrackIds());
    setWheelSlots(getEmoteWheelSlots());
    setRecentEmoteId(getRecentEmoteId());
    setBalance(getVCoinBalance());
  };

  const handleEquipSkin = (id: string) => {
    if (setEquippedSkin(id)) {
      setEquippedSkinId(id);
      refreshOwned();
    }
  };

  const handleEquipGlider = (id: string) => {
    if (setEquippedGlider(id)) {
      setEquippedGliderId(id);
      refreshOwned();
    }
  };

  const handleEquipPickaxe = (id: string) => {
    if (setEquippedPickaxe(id)) {
      setEquippedPickaxeId(id);
      refreshOwned();
    }
  };

  const handleEquipContrail = (id: string) => {
    if (setEquippedContrail(id)) {
      setEquippedContrailId(id);
      refreshOwned();
    }
  };

  const handleEquipSpray = (id: string) => {
    if (setEquippedSpray(id)) {
      setEquippedSprayId(id);
      refreshOwned();
    }
  };

  const handleEquipEmote = (id: string) => {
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
    if (setLobbyBgmTrackId(id)) {
      setBgmTrackId(id);
      setMessage(`ロビー音楽を「${track.name}」にしました`);
    }
  };

  /** 未所持品を Vコインで買う。残高不足・二重購入は拒否する。 */
  const handleBuy = (kind: "glider" | "pickaxe" | "emote" | "contrail" | "spray", id: string, price: number, name: string) => {
    if (getVCoinBalance() < price) {
      setMessage("Vコインが足りません");
      return;
    }
    if (!spendVCoins(price)) {
      setMessage("Vコインが足りません");
      return;
    }
    const ok =
      kind === "glider"
        ? unlockGlider(id)
        : kind === "pickaxe"
          ? unlockPickaxe(id)
          : kind === "contrail"
            ? unlockContrail(id)
            : kind === "spray"
              ? unlockSpray(id)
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
        スキン・グライダー・ツルハシ・コントレイル・スプレー・エモートを選んで装備できます。未所持のものは
        Vコインで買えます（課金はありません）。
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
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {SKINS.map((skin) => {
              const owned = ownedSkinIds.includes(skin.id);
              const isEquipped = skin.id === equippedSkinId;
              return (
                <div key={skin.id} data-testid={`fortnite-skin-${skin.id}`} style={cardStyle(isEquipped, skin.rarity, owned)}>
                  <SkinPreview skin={skin} />
                  <div style={{ fontSize: 14, fontWeight: 700, textAlign: "center" }}>{skin.name}</div>
                  <div style={{ fontSize: 12, color: RARITY_COLORS[skin.rarity] }}>
                    {RARITY_LABELS[skin.rarity]}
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
                    <div style={{ padding: "6px 12px", fontSize: 13, borderRadius: 6, background: "#0d1420", color: "#9fb0c3" }}>
                      未所持（{skin.price} Vコイン）
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ===== グライダー ===== */}
      {tab === "glider" && (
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
              border: `2px solid ${RARITY_COLORS[equippedGlider.rarity]}`,
            }}
          >
            <GliderPreview glider={equippedGlider} />
            <div>
              <div style={{ fontSize: 12, color: "#9fb0c3" }}>装備中</div>
              <div style={{ fontSize: 18, fontWeight: 700 }}>{equippedGlider.name}</div>
              <div style={{ fontSize: 13, color: RARITY_COLORS[equippedGlider.rarity] }}>
                {RARITY_LABELS[equippedGlider.rarity]}
              </div>
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {GLIDERS.map((glider) => {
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
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ===== ツルハシ ===== */}
      {tab === "pickaxe" && (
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
              border: `2px solid ${RARITY_COLORS[equippedPickaxe.rarity]}`,
            }}
          >
            <PickaxePreview pickaxe={equippedPickaxe} />
            <div>
              <div style={{ fontSize: 12, color: "#9fb0c3" }}>装備中</div>
              <div style={{ fontSize: 18, fontWeight: 700 }}>{equippedPickaxe.name}</div>
              <div style={{ fontSize: 13, color: RARITY_COLORS[equippedPickaxe.rarity] }}>
                {RARITY_LABELS[equippedPickaxe.rarity]}
              </div>
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {PICKAXES.map((pickaxe) => {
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
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ===== コントレイル（0502 #2） ===== */}
      {tab === "contrail" && (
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
              border: `2px solid ${RARITY_COLORS[equippedContrail.rarity]}`,
            }}
          >
            <ContrailPreview contrail={equippedContrail} />
            <div>
              <div style={{ fontSize: 12, color: "#9fb0c3" }}>装備中</div>
              <div style={{ fontSize: 18, fontWeight: 700 }}>{equippedContrail.name}</div>
              <div style={{ fontSize: 13, color: RARITY_COLORS[equippedContrail.rarity] }}>
                {RARITY_LABELS[equippedContrail.rarity]}
              </div>
              <div style={{ fontSize: 12, color: "#9fb0c3", marginTop: 4 }}>
                バスから降りてスカイダイビング中・グライダー中に、グライダーの後ろに軌跡を引きます。
              </div>
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {CONTRAILS.map((contrail) => {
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
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* ===== スプレー（0502 #3） ===== */}
      {tab === "spray" && (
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
              border: `2px solid ${RARITY_COLORS[equippedSpray.rarity]}`,
            }}
          >
            <SprayPreview spray={equippedSpray} />
            <div>
              <div style={{ fontSize: 12, color: "#9fb0c3" }}>装備中</div>
              <div style={{ fontSize: 18, fontWeight: 700 }}>{equippedSpray.name}</div>
              <div style={{ fontSize: 13, color: RARITY_COLORS[equippedSpray.rarity] }}>
                {RARITY_LABELS[equippedSpray.rarity]}
              </div>
              <div style={{ fontSize: 12, color: "#9fb0c3", marginTop: 4 }}>
                試合中にYキーで地面に貼れます（3秒クールダウン・60秒で消えます）。
              </div>
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {SPRAYS.map((spray) => {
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
              ここで選んで下の所持エモートを入れる。7枠はビルトイン「手を振る」
              固定、8枠はさいきん使ったエモート（自動で入る）。 */}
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
                ? "1〜6枠のどれかを押してから、下の所持エモートを押すとその枠に入ります。試合中はBキーでホイールを開き、1〜8キーまたはクリックで使えます。お気に入り（★）は第2ホイールから使えます。"
                : `${selectedWheelSlot + 1}枠に入れるエモートを下から選んでください。`}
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
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 12 }}>
            {/* 裏技 F1：隠しエモートは未所持なら一覧に出さない（ショップにも出ない）。 */}
            {EMOTES.filter((emote: EmoteDef) => !emote.secret || ownedEmoteIds.includes(emote.id)).map((emote: EmoteDef) => {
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
              ロビーで流れる曲と、ビクトリーロイヤルのときの曲です。「デフォルト」だけが最初から
              使えます。他の曲はバトルパス・ショップ・クエストで手に入ります（各曲の入手方法は下に表示）。
              ロビーBGMは既定でオンです（ロビー右上の「♪ BGM」ボタンでオン／オフできます）。
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 12 }}>
            {LOBBY_BGM_TRACKS.map((track) => {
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
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
