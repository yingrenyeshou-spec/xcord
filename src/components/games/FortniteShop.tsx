"use client";
// フォートナイトのアイテムショップ画面（C班）。
// Vコイン残高の表示と、今日の日替わり 6点＋コスメ枠の購入ができる。
// 課金はなし。Vコインは試合・クエスト・バトルパスで稼ぐゲーム内通貨のみ。
// 購入は長押し確定（0902 #5）。購入履歴・取り消し・返品チケット（0902 #4）、
// 購入直後の装備ボタン（0902 #10）、全種別のウィッシュリスト（0902 #3）。
import { useCallback, useEffect, useRef, useState } from "react";
import { RARITY_COLORS, RARITY_LABELS } from "@/lib/fortniteTypes";
import {
  getContrailById,
  getGliderById,
  getPickaxeById,
  getSkinById,
  getSprayById,
  isContrailOwned,
  isGliderOwned,
  isPickaxeOwned,
  isSkinOwned,
  isSprayOwned,
} from "@/lib/fortniteCosmetics";
import { getEmoteById, isEmoteOwned } from "@/lib/fortniteEmotes";
import { getVCoinBalance } from "@/lib/fortniteCurrency";
import {
  HOLD_TO_BUY_MS,
  SHOP_KIND_LABELS,
  buyCosmeticShopItem,
  buyShopItem,
  cancelPurchase,
  equipShopItem,
  getCosmeticDef,
  getDailyCosmeticShop,
  getDailyShop,
  getPurchaseHistory,
  getReturnTickets,
  getShopResetLabel,
  getWishlistEntries,
  getWishlistEntriesInShop,
  isShopItemUsed,
  isWishlisted,
  returnPurchaseWithTicket,
  toggleWishlist,
  type CosmeticShopItem,
  type ShopItem,
  type ShopPurchaseKind,
  type ShopPurchaseRecord,
  type WishlistEntry,
} from "@/lib/fortniteShop";
import FortniteSkinFigure from "./FortniteSkinFigure";

// 0902 #5：本家と同じく購入ボタンは長押し確定。HOLD_TO_BUY_MS だけ
// 押し続けると円（進捗バー）が溜まって購入が実行される。途中で離すと
// キャンセルされ、Vコインは引かれない。キーボードは Enter/Space 長押し。
function HoldToBuyButton({
  testId,
  disabled,
  label,
  onConfirm,
}: {
  testId: string;
  disabled: boolean;
  label: string;
  onConfirm: () => void;
}): React.JSX.Element {
  const [progress, setProgress] = useState(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const doneRef = useRef(false);

  const stop = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setProgress(0);
    doneRef.current = false;
  }, []);

  const start = useCallback(() => {
    if (disabled || timerRef.current !== null) return;
    doneRef.current = false;
    const startedAt = Date.now();
    timerRef.current = setInterval(() => {
      const p = Math.min(1, (Date.now() - startedAt) / HOLD_TO_BUY_MS);
      setProgress(p);
      if (p >= 1 && !doneRef.current) {
        doneRef.current = true;
        if (timerRef.current !== null) {
          clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setProgress(0);
        onConfirm();
      }
    }, 50);
  }, [disabled, onConfirm]);

  useEffect(() => stop, [stop]);

  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      onPointerDown={start}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && !e.repeat) start();
      }}
      onKeyUp={(e) => {
        if (e.key === "Enter" || e.key === " ") stop();
      }}
      onClick={(e) => e.preventDefault()}
      title={`長押し（約${HOLD_TO_BUY_MS / 1000}秒）で購入を確定します`}
      style={{
        position: "relative",
        overflow: "hidden",
        width: "100%",
        padding: "8px 0",
        borderRadius: 8,
        border: "none",
        background: disabled ? "#555" : "#1976d2",
        color: "#fff",
        fontWeight: "bold",
        cursor: disabled ? "not-allowed" : "pointer",
      }}
    >
      <span
        aria-hidden
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          width: `${Math.round(progress * 100)}%`,
          background: "rgba(255,255,255,0.35)",
        }}
      />
      <span style={{ position: "relative" }}>
        {disabled
          ? label
          : progress > 0
            ? `長押し中… ${Math.round(progress * 100)}%`
            : `長押しで購入：${label}`}
      </span>
    </button>
  );
}

// ロッカーと同じ絵文字（FortniteLocker.tsx の EMOTE_ICONS と同じ対応）。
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

// getReturnTickets の初期表示用（refresh で上書きされる）。
const RETURN_TICKET_INITIAL_FALLBACK = 3;

export default function FortniteShop(): React.JSX.Element {
  const [balance, setBalance] = useState(0);
  const [shop, setShop] = useState<ShopItem[]>([]);
  const [owned, setOwned] = useState<Record<string, boolean>>({});
  const [cosmeticShop, setCosmeticShop] = useState<CosmeticShopItem[]>([]);
  const [cosmeticOwned, setCosmeticOwned] = useState<Record<string, boolean>>({});
  const [wishlist, setWishlist] = useState<WishlistEntry[]>([]);
  const [wishlistInShop, setWishlistInShop] = useState<WishlistEntry[]>([]);
  const [history, setHistory] = useState<ShopPurchaseRecord[]>([]);
  const [returnTickets, setReturnTickets] = useState(RETURN_TICKET_INITIAL_FALLBACK);
  const [message, setMessage] = useState<string>("");
  // 直前に買ったアイテム（0902 #10：その場で装備するボタン用）。
  const [lastPurchase, setLastPurchase] = useState<{
    kind: ShopPurchaseKind;
    id: string;
    name: string;
  } | null>(null);

  const refresh = useCallback(() => {
    const items = getDailyShop();
    setShop(items);
    setBalance(getVCoinBalance());
    const nextOwned: Record<string, boolean> = {};
    for (const item of items) nextOwned[item.skinId] = isSkinOwned(item.skinId);
    setOwned(nextOwned);
    const cosmetics = getDailyCosmeticShop();
    setCosmeticShop(cosmetics);
    const nextCosmeticOwned: Record<string, boolean> = {};
    for (const item of cosmetics) {
      const key = `${item.kind}:${item.id}`;
      nextCosmeticOwned[key] =
        item.kind === "contrail"
          ? isContrailOwned(item.id)
          : item.kind === "spray"
            ? isSprayOwned(item.id)
            : item.kind === "glider"
              ? isGliderOwned(item.id)
              : item.kind === "pickaxe"
                ? isPickaxeOwned(item.id)
                : isEmoteOwned(item.id);
    }
    setCosmeticOwned(nextCosmeticOwned);
    setWishlist(getWishlistEntries());
    setWishlistInShop(getWishlistEntriesInShop());
    setHistory(getPurchaseHistory());
    setReturnTickets(getReturnTickets());
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const handleBuy = (skinId: string) => {
    const result = buyShopItem(skinId);
    if (result.ok) {
      const skin = getSkinById(skinId);
      setLastPurchase({
        kind: "skin",
        id: skinId,
        name: skin?.name ?? skinId,
      });
      setMessage("購入しました！");
    } else {
      setMessage(result.reason ?? "購入できませんでした");
    }
    refresh();
  };

  const handleBuyCosmetic = (kind: CosmeticShopItem["kind"], id: string) => {
    const result = buyCosmeticShopItem(kind, id);
    if (result.ok) {
      const def = getCosmeticDef(kind, id);
      setLastPurchase({ kind, id, name: def?.name ?? id });
      setMessage("購入しました！");
    } else {
      setMessage(result.reason ?? "購入できませんでした");
    }
    refresh();
  };

  const handleEquipLastPurchase = () => {
    if (!lastPurchase) return;
    const ok = equipShopItem(lastPurchase.kind, lastPurchase.id);
    setMessage(
      ok
        ? `${lastPurchase.name}を装備しました！`
        : "装備できませんでした",
    );
    if (ok) setLastPurchase(null);
    refresh();
  };

  const handleWishlist = (id: string, kind: ShopPurchaseKind = "skin") => {
    const added = toggleWishlist(id, kind);
    setMessage(
      added
        ? "ほしいものリストに追加しました。今日のショップに並んだらここで分かります。"
        : "ほしいものリストから外しました。",
    );
    refresh();
  };

  const handleCancel = (record: ShopPurchaseRecord) => {
    const result = cancelPurchase(record.id);
    setMessage(
      result.ok
        ? "購入を取り消しました。Vコインを返金しました。"
        : (result.reason ?? "取り消しできませんでした"),
    );
    refresh();
  };

  const handleReturn = (record: ShopPurchaseRecord) => {
    const result = returnPurchaseWithTicket(record.id);
    setMessage(
      result.ok
        ? "返品チケットで返品しました。Vコインを返金しました。"
        : (result.reason ?? "返品できませんでした"),
    );
    refresh();
  };

  return (
    <div
      data-testid="fortnite-shop"
      style={{
        padding: 16,
        maxWidth: 720,
        margin: "0 auto",
        color: "#fff",
        background: "#1b1f2a",
        borderRadius: 12,
      }}
    >
      <h2 style={{ margin: "0 0 4px", fontSize: 22 }}>アイテムショップ</h2>
      <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
        {getShopResetLabel()}
      </p>

      <div
        data-testid="fortnite-vcoins-balance"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          marginBottom: 12,
          padding: "8px 12px",
          background: "#2a3040",
          borderRadius: 8,
          fontSize: 16,
          fontWeight: "bold",
        }}
      >
        <span aria-hidden="true">🪙</span>
        <span>Vコイン残高：{balance.toLocaleString()} Vコイン</span>
      </div>

      <p style={{ margin: "0 0 12px", color: "#ffd54f", fontSize: 13 }}>
        課金はありません。Vコインは試合・クエスト・バトルパスで稼げます。
      </p>

      {message ? (
        <p
          role="status"
          style={{
            margin: "0 0 12px",
            padding: "8px 12px",
            background: "#2a3040",
            borderRadius: 8,
            fontSize: 14,
          }}
        >
          {message}
        </p>
      ) : null}

      {/* 購入直後の装備ボタン（0902 #10）。 */}
      {lastPurchase ? (
        <div
          data-testid="fortnite-shop-equip-after-buy"
          style={{
            margin: "0 0 12px",
            padding: "8px 12px",
            background: "rgba(76,175,80,0.15)",
            border: "1px solid #4caf50",
            borderRadius: 8,
            fontSize: 14,
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
          }}
        >
          <span style={{ flex: 1 }}>
            {lastPurchase.name}を購入しました。その場で装備しますか？
          </span>
          <button
            type="button"
            data-testid="fortnite-shop-equip-now"
            onClick={handleEquipLastPurchase}
            style={{
              padding: "6px 16px",
              borderRadius: 8,
              border: "none",
              background: "#4caf50",
              color: "#fff",
              fontWeight: "bold",
              cursor: "pointer",
            }}
          >
            装備する
          </button>
        </div>
      ) : null}

      {/* ほしいものリストの再登場お知らせ（2302 #6、0902 #3 で全種別に拡張）。 */}
      {wishlistInShop.length > 0 ? (
        <p
          data-testid="fortnite-wishlist-notice"
          style={{
            margin: "0 0 12px",
            padding: "8px 12px",
            background: "rgba(255,213,79,0.15)",
            border: "1px solid #ffd54f",
            borderRadius: 8,
            fontSize: 14,
          }}
        >
          ♥ ほしいものリストの
          {wishlistInShop
            .map((e) => getCosmeticDef(e.kind, e.id)?.name ?? e.id)
            .join("、")}
          が今日のショップに並んでいます！
        </p>
      ) : null}

      {/* ほしいものリスト一覧（2302 #6、0902 #3 で全種別に拡張）。 */}
      {wishlist.length > 0 ? (
        <div style={{ marginBottom: 16 }}>
          <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>♥ ほしいものリスト</h3>
          <div
            data-testid="fortnite-wishlist"
            style={{ display: "flex", gap: 8, flexWrap: "wrap" }}
          >
            {wishlist.map((entry) => {
              const def = getCosmeticDef(entry.kind, entry.id);
              if (!def) return null;
              const inShop = wishlistInShop.some(
                (e) => e.kind === entry.kind && e.id === entry.id,
              );
              const wished = isWishlisted(entry.id, entry.kind);
              const testId =
                entry.kind === "skin"
                  ? `fortnite-wishlist-item-${entry.id}`
                  : `fortnite-wishlist-item-${entry.kind}-${entry.id}`;
              return (
                <div
                  key={`${entry.kind}:${entry.id}`}
                  data-testid={testId}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "6px 10px",
                    borderRadius: 999,
                    border: `1px solid ${RARITY_COLORS[def.rarity as keyof typeof RARITY_COLORS]}`,
                    background: "#232839",
                    fontSize: 13,
                  }}
                >
                  <span style={{ fontWeight: 700 }}>
                    {SHOP_KIND_LABELS[entry.kind]}・{def.name}
                  </span>
                  <span style={{ color: "#b9c0d0" }}>
                    {inShop ? "今日のショップにあり" : "今日のショップになし"}
                  </span>
                  <button
                    type="button"
                    data-testid={
                      entry.kind === "skin"
                        ? `fortnite-wishlist-remove-${entry.id}`
                        : `fortnite-wishlist-remove-${entry.kind}-${entry.id}`
                    }
                    aria-pressed={wished}
                    onClick={() => handleWishlist(entry.id, entry.kind)}
                    style={{
                      padding: "2px 10px",
                      borderRadius: 999,
                      border: "1px solid rgba(255,255,255,0.4)",
                      background: "transparent",
                      color: "#fff",
                      fontSize: 12,
                      cursor: "pointer",
                    }}
                  >
                    外す
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {shop.length === 0 ? (
        <p style={{ color: "#b9c0d0" }}>
          今日のショップは準備中です。スキンカタログがまだありません。
        </p>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
            gap: 12,
          }}
        >
          {shop.map((item) => {
            const skin = getSkinById(item.skinId);
            if (!skin) return null;
            const isOwned = !!owned[item.skinId];
            const canAfford = balance >= item.price;
            const disabled = isOwned || !canAfford;
            const rarityColor = RARITY_COLORS[skin.rarity];
            const wished = isWishlisted(item.skinId, "skin");
            return (
              <div
                key={item.skinId}
                data-testid={`fortnite-shop-item-${item.skinId}`}
                style={{
                  border: `2px solid ${rarityColor}`,
                  borderRadius: 10,
                  padding: 12,
                  background: "#232839",
                }}
              >
                {/* スキンの姿（2302 #7：色の帯ではなく簡易キャラで表示する）。
                    ロビーのプレビューと同じ箱キャラ表現。 */}
                <div style={{ display: "flex", justifyContent: "center" }}>
                  <FortniteSkinFigure skin={skin} scale={0.45} />
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <div style={{ fontWeight: "bold", fontSize: 15, flex: 1 }}>
                    {skin.name}
                  </div>
                  <button
                    type="button"
                    data-testid={`fortnite-shop-wishlist-${item.skinId}`}
                    aria-pressed={wished}
                    aria-label={`${skin.name}をほしいものリストに${wished ? "入れています" : "入れる"}`}
                    title="ほしいものリストに入れる（ショップに再登場したらここで分かります）"
                    onClick={() => handleWishlist(item.skinId, "skin")}
                    style={{
                      padding: "4px 10px",
                      borderRadius: 999,
                      border: wished ? "2px solid #ff8a80" : "1px solid rgba(255,255,255,0.4)",
                      background: wished ? "rgba(255,138,128,0.25)" : "transparent",
                      color: wished ? "#ff8a80" : "#fff",
                      fontSize: 14,
                      fontWeight: 700,
                      cursor: "pointer",
                    }}
                  >
                    {wished ? "♥" : "♡"}
                  </button>
                </div>
                <div
                  style={{
                    color: rarityColor,
                    fontSize: 13,
                    margin: "2px 0 6px",
                  }}
                >
                  {RARITY_LABELS[skin.rarity]}
                </div>
                <div style={{ fontSize: 14, marginBottom: 8 }}>
                  🪙 {item.price.toLocaleString()} Vコイン
                </div>
                {isOwned ? (
                  <div style={{ color: "#4caf50", fontWeight: "bold" }}>
                    所持済み
                  </div>
                ) : (
                  <HoldToBuyButton
                    testId={`fortnite-shop-buy-${item.skinId}`}
                    disabled={disabled}
                    label={canAfford ? "購入する" : "Vコインが足りません"}
                    onConfirm={() => handleBuy(item.skinId)}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 今日のコスメ（0502 #2/#3、0902 #2 でグライダー・ツルハシ・エモートを追加）。 */}
      {cosmeticShop.length > 0 ? (
        <div style={{ marginTop: 20 }}>
          <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>今日のコスメ</h3>
          <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
            コントレイルは降下中の軌跡、スプレーは試合中に地面に貼るグラフィティ、グライダー・ツルハシ・エモートも日替わりで並びます。ロッカーで装備できます。
          </p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
              gap: 12,
            }}
          >
            {cosmeticShop.map((item) => {
              const def =
                item.kind === "contrail"
                  ? getContrailById(item.id)
                  : item.kind === "spray"
                    ? getSprayById(item.id)
                    : item.kind === "glider"
                      ? getGliderById(item.id)
                      : item.kind === "pickaxe"
                        ? getPickaxeById(item.id)
                        : getEmoteById(item.id);
              if (!def) return null;
              // 種別ごとの定義（プレビュー表示用。union 型では colors が
              // 取れないため種別ごとに取り直す）。
              const contrailDef =
                item.kind === "contrail" ? getContrailById(item.id) : null;
              const sprayDef =
                item.kind === "spray" ? getSprayById(item.id) : null;
              const gliderDef =
                item.kind === "glider" ? getGliderById(item.id) : null;
              const pickaxeDef =
                item.kind === "pickaxe" ? getPickaxeById(item.id) : null;
              const isOwned = !!cosmeticOwned[`${item.kind}:${item.id}`];
              const canAfford = balance >= item.price;
              const disabled = isOwned || !canAfford;
              const rarityColor = RARITY_COLORS[def.rarity];
              const wished = isWishlisted(item.id, item.kind);
              const kindLabel =
                item.kind === "contrail"
                  ? "コントレイル"
                  : item.kind === "spray"
                    ? "スプレー"
                    : item.kind === "glider"
                      ? "グライダー"
                      : item.kind === "pickaxe"
                        ? "ツルハシ"
                        : "エモート";
              return (
                <div
                  key={`${item.kind}-${item.id}`}
                  data-testid={`fortnite-shop-cosmetic-${item.kind}-${item.id}`}
                  style={{
                    border: `2px solid ${rarityColor}`,
                    borderRadius: 10,
                    padding: 12,
                    background: "#232839",
                  }}
                >
                  {/* ロッカーの表示を流用（0902 #2）。 */}
                  <div style={{ display: "flex", justifyContent: "center", marginBottom: 6 }}>
                    {contrailDef ? (
                      <div
                        aria-hidden
                        style={{
                          width: 96,
                          height: 14,
                          borderRadius: 7,
                          background: `linear-gradient(90deg, ${contrailDef.colors.secondary}, ${contrailDef.colors.primary})`,
                        }}
                      />
                    ) : sprayDef ? (
                      <div
                        aria-hidden
                        style={{ fontSize: 36, fontWeight: 900, color: sprayDef.colors.primary }}
                      >
                        {sprayDef.text}
                      </div>
                    ) : gliderDef ? (
                      <div
                        aria-hidden
                        style={{
                          width: 96,
                          height: 36,
                          borderRadius: "48px 48px 6px 6px",
                          background: gliderDef.colors.canopy,
                          border: `2px solid ${gliderDef.colors.frame}`,
                        }}
                      />
                    ) : pickaxeDef ? (
                      <div
                        aria-hidden
                        style={{
                          width: 72,
                          height: 16,
                          borderRadius: 8,
                          background: pickaxeDef.colors.head,
                          border: `2px solid ${pickaxeDef.colors.handle}`,
                        }}
                      />
                    ) : (
                      <div aria-hidden style={{ fontSize: 36 }}>
                        {EMOTE_ICONS[item.id] ?? "🎭"}
                      </div>
                    )}
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <div style={{ fontWeight: "bold", fontSize: 15, flex: 1 }}>
                      {def.name}
                    </div>
                    <button
                      type="button"
                      data-testid={`fortnite-shop-wishlist-cosmetic-${item.kind}-${item.id}`}
                      aria-pressed={wished}
                      aria-label={`${def.name}をほしいものリストに${wished ? "入れています" : "入れる"}`}
                      title="ほしいものリストに入れる（ショップに再登場したらここで分かります）"
                      onClick={() => handleWishlist(item.id, item.kind)}
                      style={{
                        padding: "4px 10px",
                        borderRadius: 999,
                        border: wished ? "2px solid #ff8a80" : "1px solid rgba(255,255,255,0.4)",
                        background: wished ? "rgba(255,138,128,0.25)" : "transparent",
                        color: wished ? "#ff8a80" : "#fff",
                        fontSize: 14,
                        fontWeight: 700,
                        cursor: "pointer",
                      }}
                    >
                      {wished ? "♥" : "♡"}
                    </button>
                  </div>
                  <div style={{ color: rarityColor, fontSize: 13, margin: "2px 0 6px" }}>
                    {kindLabel}・{RARITY_LABELS[def.rarity]}
                  </div>
                  <div style={{ fontSize: 14, marginBottom: 8 }}>
                    🪙 {item.price.toLocaleString()} Vコイン
                  </div>
                  {isOwned ? (
                    <div style={{ color: "#4caf50", fontWeight: "bold" }}>所持済み</div>
                  ) : (
                    <HoldToBuyButton
                      testId={`fortnite-shop-buy-cosmetic-${item.kind}-${item.id}`}
                      disabled={disabled}
                      label={canAfford ? "購入する" : "Vコインが足りません"}
                      onConfirm={() => handleBuyCosmetic(item.kind, item.id)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* 購入履歴・取り消し・返品（0902 #4）。 */}
      <div style={{ marginTop: 20 }}>
        <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>購入履歴</h3>
        <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
          返品チケット：{returnTickets}枚（最初3枚・365日に1枚補充・上限3枚）。
          購入から24時間以内・未使用なら取り消し、30日以内なら返品チケットで返品できます。返金はVコインです。
        </p>
        {history.length === 0 ? (
          <p style={{ color: "#b9c0d0", fontSize: 13 }}>
            まだ購入履歴がありません。
          </p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {history.map((record) => {
              const def = getCosmeticDef(record.kind, record.itemId);
              const name = def?.name ?? record.itemId;
              const ageMs = Date.now() - record.purchasedAt;
              const canCancel =
                record.status === "active" &&
                ageMs <= 24 * 60 * 60 * 1000 &&
                !isShopItemUsed(record.kind, record.itemId);
              const canReturn =
                record.status === "active" &&
                ageMs <= 30 * 24 * 60 * 60 * 1000 &&
                returnTickets > 0;
              const statusLabel =
                record.status === "cancelled"
                  ? "取り消し済み"
                  : record.status === "returned"
                    ? "返品済み"
                    : "購入済み";
              return (
                <div
                  key={record.id}
                  data-testid={`fortnite-shop-history-${record.id}`}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    flexWrap: "wrap",
                    padding: "8px 12px",
                    borderRadius: 8,
                    background: "#232839",
                    fontSize: 13,
                  }}
                >
                  <span style={{ flex: 1, minWidth: 160 }}>
                    {SHOP_KIND_LABELS[record.kind]}・{name} — 🪙{" "}
                    {record.price.toLocaleString()} Vコイン
                    <br />
                    <span style={{ color: "#b9c0d0" }}>
                      {new Date(record.purchasedAt).toLocaleString("ja-JP")}・
                      {statusLabel}
                    </span>
                  </span>
                  {record.status === "active" ? (
                    <>
                      <button
                        type="button"
                        data-testid={`fortnite-shop-cancel-${record.id}`}
                        disabled={!canCancel}
                        onClick={() => handleCancel(record)}
                        title={
                          canCancel
                            ? "購入から24時間以内・未使用のため取り消せます"
                            : isShopItemUsed(record.kind, record.itemId)
                              ? "装備中のため取り消しできません"
                              : "購入から24時間を超えたため取り消しできません"
                        }
                        style={{
                          padding: "6px 12px",
                          borderRadius: 8,
                          border: "1px solid rgba(255,255,255,0.4)",
                          background: canCancel ? "#b71c1c" : "#555",
                          color: "#fff",
                          fontWeight: "bold",
                          cursor: canCancel ? "pointer" : "not-allowed",
                        }}
                      >
                        取り消す
                      </button>
                      <button
                        type="button"
                        data-testid={`fortnite-shop-return-${record.id}`}
                        disabled={!canReturn}
                        onClick={() => handleReturn(record)}
                        title={
                          canReturn
                            ? "返品チケットを1枚使って返品します"
                            : returnTickets <= 0
                              ? "返品チケットがありません"
                              : "購入から30日を超えたため返品できません"
                        }
                        style={{
                          padding: "6px 12px",
                          borderRadius: 8,
                          border: "1px solid rgba(255,255,255,0.4)",
                          background: canReturn ? "#6a1b9a" : "#555",
                          color: "#fff",
                          fontWeight: "bold",
                          cursor: canReturn ? "pointer" : "not-allowed",
                        }}
                      >
                        返品チケットを使う
                      </button>
                    </>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
