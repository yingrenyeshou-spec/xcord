"use client";
// フォートナイトのアイテムショップ画面（C班）。
// Vコイン残高の表示と、今日の日替わり 6点の購入ができる。
// 課金はなし。Vコインは試合・クエスト・バトルパスで稼ぐゲーム内通貨のみ。
import { useCallback, useEffect, useState } from "react";
import { RARITY_COLORS, RARITY_LABELS } from "@/lib/fortniteTypes";
import { getSkinById, isSkinOwned } from "@/lib/fortniteCosmetics";
import { getVCoinBalance } from "@/lib/fortniteCurrency";
import {
  buyShopItem,
  getDailyShop,
  getShopResetLabel,
  getWishlist,
  getWishlistInShop,
  isWishlisted,
  toggleWishlist,
  type ShopItem,
} from "@/lib/fortniteShop";
import FortniteSkinFigure from "./FortniteSkinFigure";

export default function FortniteShop(): React.JSX.Element {
  const [balance, setBalance] = useState(0);
  const [shop, setShop] = useState<ShopItem[]>([]);
  const [owned, setOwned] = useState<Record<string, boolean>>({});
  const [wishlist, setWishlist] = useState<string[]>([]);
  const [wishlistInShop, setWishlistInShop] = useState<string[]>([]);
  const [message, setMessage] = useState<string>("");

  const refresh = useCallback(() => {
    const items = getDailyShop();
    setShop(items);
    setBalance(getVCoinBalance());
    const nextOwned: Record<string, boolean> = {};
    for (const item of items) nextOwned[item.skinId] = isSkinOwned(item.skinId);
    setOwned(nextOwned);
    setWishlist(getWishlist());
    setWishlistInShop(getWishlistInShop());
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const handleBuy = (skinId: string) => {
    const result = buyShopItem(skinId);
    if (result.ok) {
      setMessage("購入しました！");
    } else {
      setMessage(result.reason ?? "購入できませんでした");
    }
    refresh();
  };

  const handleWishlist = (skinId: string) => {
    const added = toggleWishlist(skinId);
    setMessage(
      added
        ? "ほしいものリストに追加しました。今日のショップに並んだらここで分かります。"
        : "ほしいものリストから外しました。",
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

      {/* ほしいものリストの再登場お知らせ（2302 #6）。 */}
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
            .map((id) => getSkinById(id)?.name ?? id)
            .join("、")}
          が今日のショップに並んでいます！
        </p>
      ) : null}

      {/* ほしいものリスト一覧（2302 #6）。 */}
      {wishlist.length > 0 ? (
        <div style={{ marginBottom: 16 }}>
          <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>♥ ほしいものリスト</h3>
          <div
            data-testid="fortnite-wishlist"
            style={{ display: "flex", gap: 8, flexWrap: "wrap" }}
          >
            {wishlist.map((skinId) => {
              const skin = getSkinById(skinId);
              if (!skin) return null;
              const inShop = wishlistInShop.includes(skinId);
              const wishlisted = isWishlisted(skinId);
              return (
                <div
                  key={skinId}
                  data-testid={`fortnite-wishlist-item-${skinId}`}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "6px 10px",
                    borderRadius: 999,
                    border: `1px solid ${RARITY_COLORS[skin.rarity]}`,
                    background: "#232839",
                    fontSize: 13,
                  }}
                >
                  <span style={{ fontWeight: 700 }}>{skin.name}</span>
                  <span style={{ color: "#b9c0d0" }}>
                    {inShop ? "今日のショップにあり" : "今日のショップになし"}
                  </span>
                  <button
                    type="button"
                    data-testid={`fortnite-wishlist-remove-${skinId}`}
                    aria-pressed={wishlisted}
                    onClick={() => handleWishlist(skinId)}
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
            const wished = isWishlisted(item.skinId);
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
                    onClick={() => handleWishlist(item.skinId)}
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
                  <button
                    type="button"
                    data-testid={`fortnite-shop-buy-${item.skinId}`}
                    disabled={disabled}
                    onClick={() => handleBuy(item.skinId)}
                    style={{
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
                    {canAfford ? "購入する" : "Vコインが足りません"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
