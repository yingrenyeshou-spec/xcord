"use client";
// フォートナイトのアイテムショップ画面（C班）。
// Vコイン残高の表示と、5セクション（注目・デイリーコスメ・期間限定バンドル・
// 長期滞在・スペシャルオファー無料）の購入・受け取りができる（1902 #4/#5）。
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
import { EMOTE_ONE_SHOT_SECONDS, getEmoteById, isEmoteOwned } from "@/lib/fortniteEmotes";
import {
  LOBBY_BGM_TRACKS,
  MOMENT_INTRO_SECONDS,
  emoteMusicFor,
  getLobbyBgmTrackId,
  isLobbyBgmPlaying,
  isLobbyBgmTrackOwned,
  playEmoteMusicPhrase,
  setLobbyBgmTrackId,
  startEmoteMusicForEmote,
  startLobbyBgm,
  stopEmoteMusic,
  stopLobbyBgm,
} from "@/lib/fortniteAudio";
import { getVCoinBalance, spendVCoins } from "@/lib/fortniteCurrency";
import {
  DOOMSDAY_BUNDLE,
  DOOMSDAY_SHOP_KIND_LABELS,
  DUNE_WAVE2_KIND_LABELS,
  HOLD_TO_BUY_MS,
  SHOP_KIND_FILTERS,
  SHOP_KIND_LABELS,
  buyCosmeticShopItem,
  buyDoomsdayBundle,
  buyDoomsdayShopItem,
  buyWinterfest2026ShopItem,
  buyLongStayShopItem,
  buyShopBundle,
  buyShopItem,
  cancelPurchase,
  claimFreeShopItem,
  equipShopItem,
  getCosmeticDef,
  getDailyBundles,
  getDailyCosmeticShop,
  getDailyShop,
  getDoomsdayShop,
  getVehicleShop,
  getDuneWave2Shop,
  getWinterfestShop,
  getWinterfest2026Shop,
  WINTERFEST_SHOP_KIND_LABELS,
  WINTERFEST_2026_SHOP_KIND_LABELS,
  getFreeShopItems,
  getLongStayShop,
  getPurchaseHistory,
  getReturnTickets,
  getShopResetLabel,
  getShopSections,
  shopKindMatchesFilter,
  getShopTotalOffers,
  getWishlistEntries,
  getWishlistEntriesInShop,
  isDoomsdayBundleOwned,
  isDoomsdayShopPurchasable,
  isFreeShopItemClaimed,
  isShopItemOwned,
  isVehicleShopPurchasable,
  isWinterfest2026ShopPurchasable,
  isShopItemUsed,
  isWishlisted,
  returnPurchaseWithTicket,
  toggleWishlist,
  type CosmeticShopItem,
  type DoomsdayShopItem,
  type DuneWave2ShopItem,
  type VehicleShopItem,
  type WinterfestShopItem,
  type Winterfest2026ShopItem,
  type FreeShopItem,
  type ShopKindFilter,
  type ShopBundle,
  type ShopItem,
  type ShopPurchaseKind,
  type ShopPurchaseRecord,
  type WishlistEntry,
} from "@/lib/fortniteShop";
import {
  getJamTrackShopItems,
  isJamTrackOwned,
  isJamTrackPurchasable,
  unlockJamTrack,
  type JamTrackDef,
} from "@/lib/fortniteJamTracks";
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
      data-hold-to-buy="true"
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

/** ループエモートのプレビュー再生時間（ms。単発は EMOTE_ONE_SHOT_SECONDS＝約2秒）。 */
const EMOTE_LOOP_PREVIEW_MS = 4000;
/** ジャムトラック未所有時の試聴時間（ms。所有済みは全曲＝1ループ16秒）。 */
const MUSIC_PREVIEW_MS = 8000;

// getReturnTickets の初期表示用（refresh で上書きされる）。
const RETURN_TICKET_INITIAL_FALLBACK = 3;

export default function FortniteShop(): React.JSX.Element {
  const [balance, setBalance] = useState(0);
  const [shop, setShop] = useState<ShopItem[]>([]);
  const [duneItems, setDuneItems] = useState<DuneWave2ShopItem[]>([]);
  const [winterfestItems, setWinterfestItems] = useState<WinterfestShopItem[]>([]);
  const [winterfest2026Items, setWinterfest2026Items] = useState<Winterfest2026ShopItem[]>([]);
  const [doomsdayItems, setDoomsdayItems] = useState<DoomsdayShopItem[]>([]);
  const [vehicleItems, setVehicleItems] = useState<VehicleShopItem[]>([]);
  const [owned, setOwned] = useState<Record<string, boolean>>({});
  const [cosmeticShop, setCosmeticShop] = useState<CosmeticShopItem[]>([]);
  const [cosmeticOwned, setCosmeticOwned] = useState<Record<string, boolean>>({});
  // 期間限定バンドル・長期滞在枠・無料枠（1902 #4/#5）。
  const [bundles, setBundles] = useState<ShopBundle[]>([]);
  const [longStay, setLongStay] = useState<
    { kind: ShopPurchaseKind; id: string; price: number }[]
  >([]);
  const [freeItems, setFreeItems] = useState<FreeShopItem[]>([]);
  const [freeClaimed, setFreeClaimed] = useState<Record<string, boolean>>({});
  const [sections, setSections] = useState<
    { id: string; label: string; description: string; count: number }[]
  >([]);
  const [totalOffers, setTotalOffers] = useState(0);
  const [wishlist, setWishlist] = useState<WishlistEntry[]>([]);
  const [wishlistInShop, setWishlistInShop] = useState<WishlistEntry[]>([]);
  const [history, setHistory] = useState<ShopPurchaseRecord[]>([]);
  const [returnTickets, setReturnTickets] = useState(RETURN_TICKET_INITIAL_FALLBACK);
  const [message, setMessage] = useState<string>("");
  // ジャムトラック（音源は /music から取得。2026-12-18）。
  const [jamOwned, setJamOwned] = useState<Record<string, boolean>>({});
  const [jamAudioUrls, setJamAudioUrls] = useState<Record<string, string>>({});
  const [jamBusyId, setJamBusyId] = useState<string | null>(null);
  const [jamPlayingId, setJamPlayingId] = useState<string | null>(null);
  const jamAudioRef = useRef<HTMLAudioElement | null>(null);
  /** 種類フィルター（0902 #2）。セクション分けとは別軸の絞り込み。 */
  const [kindFilter, setKindFilter] = useState<ShopKindFilter>("all");
  // 直前に買ったアイテム（0902 #10：その場で装備するボタン用）。
  const [lastPurchase, setLastPurchase] = useState<{
    kind: ShopPurchaseKind;
    id: string;
    name: string;
  } | null>(null);

  // ---- 1902 B-5：購入前プレビュー ----
  // エモート：ロビーと同じ再生方法（emoteMusicFor ?? def.music。ループは
  // startEmoteMusicForEmote、単発は playEmoteMusicPhrase）。箱キャラの
  // 静止画しかないため、踊る様子は絵文字のアニメーション＋音楽で代用する。
  // ジャムトラック：試聴は装備中のロビーBGMを一時的に切り替えて流す
  // （BGMスケジューラは小節ごとにトラックを読み直すため、切り替えがその
  // まま反映される）。止めるとき・時間切れで装備を元に戻し、試聴前に
  // 流れていた BGM は再開する。所有済みなら全曲（1ループ16秒）、
  // 未所有なら 8秒の試聴（本家と同じ扱い）。
  const [previewEmoteId, setPreviewEmoteId] = useState<string | null>(null);
  const [previewMusicId, setPreviewMusicId] = useState<string | null>(null);
  const previewEmoteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewMusicTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewMusicRestoreRef = useRef<{
    trackId: string;
    wasPlaying: boolean;
  } | null>(null);

  const stopEmotePreview = useCallback(() => {
    if (previewEmoteTimerRef.current !== null) {
      clearTimeout(previewEmoteTimerRef.current);
      previewEmoteTimerRef.current = null;
    }
    try {
      stopEmoteMusic();
    } catch {
      // 音班の実装待ちでも続行
    }
    setPreviewEmoteId(null);
  }, []);

  const handlePreviewEmote = useCallback(
    (emoteId: string) => {
      if (previewEmoteId === emoteId) {
        stopEmotePreview();
        return;
      }
      stopEmotePreview();
      const def = getEmoteById(emoteId);
      if (!def) return;
      setPreviewEmoteId(emoteId);
      try {
        const musicKey = emoteMusicFor(emoteId) ?? def.music;
        if (musicKey) {
          if (def.loop) startEmoteMusicForEmote(emoteId);
          else playEmoteMusicPhrase(musicKey);
        }
      } catch {
        // 音班の実装待ちでも続行
      }
      const ms = def.loop ? EMOTE_LOOP_PREVIEW_MS : EMOTE_ONE_SHOT_SECONDS * 1000;
      previewEmoteTimerRef.current = setTimeout(() => {
        try {
          stopEmoteMusic();
        } catch {
          // 音班の実装待ちでも続行
        }
        setPreviewEmoteId(null);
        previewEmoteTimerRef.current = null;
      }, ms);
    },
    [previewEmoteId, stopEmotePreview],
  );

  const stopMusicPreview = useCallback(() => {
    if (previewMusicTimerRef.current !== null) {
      clearTimeout(previewMusicTimerRef.current);
      previewMusicTimerRef.current = null;
    }
    try {
      stopLobbyBgm();
    } catch {
      // 音班の実装待ちでも続行
    }
    const restore = previewMusicRestoreRef.current;
    previewMusicRestoreRef.current = null;
    if (restore) {
      try {
        setLobbyBgmTrackId(restore.trackId);
        if (restore.wasPlaying) startLobbyBgm();
      } catch {
        // 音班の実装待ちでも続行
      }
    }
    setPreviewMusicId(null);
  }, []);

  const handlePreviewMusic = useCallback(
    (trackId: string, owned: boolean) => {
      if (previewMusicId === trackId) {
        stopMusicPreview();
        return;
      }
      stopMusicPreview();
      const prevTrackId = getLobbyBgmTrackId();
      const wasPlaying = isLobbyBgmPlaying();
      previewMusicRestoreRef.current = { trackId: prevTrackId, wasPlaying };
      try {
        stopLobbyBgm();
        setLobbyBgmTrackId(trackId);
        startLobbyBgm();
      } catch {
        // 音班の実装待ちでも続行
      }
      setPreviewMusicId(trackId);
      const ms = owned ? MOMENT_INTRO_SECONDS * 1000 : MUSIC_PREVIEW_MS;
      previewMusicTimerRef.current = setTimeout(() => {
        stopMusicPreview();
      }, ms);
    },
    [previewMusicId, stopMusicPreview],
  );

  // ショップを離れるときはプレビューを止め、試聴前の BGM 装備に戻す。
  useEffect(() => {
    return () => {
      if (previewEmoteTimerRef.current !== null) {
        clearTimeout(previewEmoteTimerRef.current);
      }
      if (previewMusicTimerRef.current !== null) {
        clearTimeout(previewMusicTimerRef.current);
      }
      try {
        stopEmoteMusic();
      } catch {
        // 音班の実装待ちでも続行
      }
      try {
        stopLobbyBgm();
      } catch {
        // 音班の実装待ちでも続行
      }
      const restore = previewMusicRestoreRef.current;
      if (restore) {
        try {
          setLobbyBgmTrackId(restore.trackId);
          if (restore.wasPlaying) startLobbyBgm();
        } catch {
          // 音班の実装待ちでも続行
        }
      }
    };
  }, []);

  const refresh = useCallback(() => {
    const items = getDailyShop();
    setShop(items);
    setDuneItems(getDuneWave2Shop());
    setWinterfestItems(getWinterfestShop());
    setWinterfest2026Items(getWinterfest2026Shop());
    setDoomsdayItems(getDoomsdayShop());
    setVehicleItems(getVehicleShop());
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
                : item.kind === "music"
                  ? isLobbyBgmTrackOwned(item.id)
                  : isEmoteOwned(item.id);
    }
    setCosmeticOwned(nextCosmeticOwned);
    setBundles(getDailyBundles());
    setLongStay(getLongStayShop());
    const free = getFreeShopItems();
    setFreeItems(free);
    const nextFreeClaimed: Record<string, boolean> = {};
    for (const item of free) {
      nextFreeClaimed[`${item.kind}:${item.id}`] = isFreeShopItemClaimed(
        item.kind,
        item.id,
      );
    }
    setFreeClaimed(nextFreeClaimed);
    setSections(getShopSections());
    setTotalOffers(getShopTotalOffers());
    setWishlist(getWishlistEntries());
    setWishlistInShop(getWishlistEntriesInShop());
    setHistory(getPurchaseHistory());
    setReturnTickets(getReturnTickets());
    const nextJamOwned: Record<string, boolean> = {};
    for (const t of getJamTrackShopItems()) nextJamOwned[t.id] = isJamTrackOwned(t.id);
    setJamOwned(nextJamOwned);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // ジャムトラックの音源が /music に取得済みか確認する（取得はしない）。
  useEffect(() => {
    let cancelled = false;
    for (const t of getJamTrackShopItems()) {
      if (!t.musicAsin && !t.audioUrl) continue;
      fetch(`/api/games/fortnite-jamtrack?id=${encodeURIComponent(t.id)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { available?: boolean; audioUrl?: string | null } | null) => {
          if (cancelled || !data?.available || !data.audioUrl) return;
          const url = data.audioUrl;
          setJamAudioUrls((prev) => (prev[t.id] === url ? prev : { ...prev, [t.id]: url }));
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
      if (jamAudioRef.current) {
        jamAudioRef.current.pause();
        jamAudioRef.current = null;
      }
    };
  }, []);

  // 音源を /music から取得して URL を返す。失敗したら null（Vコインは引かない）。
  const ensureJamAudio = useCallback(
    async (track: JamTrackDef): Promise<string | null> => {
      if (track.audioUrl) return track.audioUrl;
      const known = jamAudioUrls[track.id];
      if (known) return known;
      try {
        const res = await fetch("/api/games/fortnite-jamtrack", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: track.id }),
        });
        const data = (await res.json().catch(() => null)) as {
          audioUrl?: string | null;
          error?: string;
        } | null;
        if (!res.ok || !data?.audioUrl) {
          setMessage(
            res.status === 401
              ? "音源の取得にはログインが必要です"
              : (data?.error ?? "音源をミュージックから取得できませんでした"),
          );
          return null;
        }
        const url = data.audioUrl;
        setJamAudioUrls((prev) => ({ ...prev, [track.id]: url }));
        return url;
      } catch {
        setMessage("音源をミュージックから取得できませんでした");
        return null;
      }
    },
    [jamAudioUrls],
  );

  const stopJamPlayback = useCallback(() => {
    if (jamAudioRef.current) {
      jamAudioRef.current.pause();
      jamAudioRef.current = null;
    }
    setJamPlayingId(null);
  }, []);

  // 試聴（未所有）／再生（所有済み）。音源が無ければ /music から取得する。
  const handlePlayJamTrack = useCallback(
    async (track: JamTrackDef) => {
      if (jamPlayingId === track.id) {
        stopJamPlayback();
        return;
      }
      stopJamPlayback();
      setJamBusyId(track.id);
      try {
        const url = await ensureJamAudio(track);
        if (!url) return;
        const audio = new Audio(url);
        audio.addEventListener("ended", () => setJamPlayingId(null));
        jamAudioRef.current = audio;
        await audio.play();
        setJamPlayingId(track.id);
      } catch {
        setMessage("再生できませんでした");
      } finally {
        setJamBusyId(null);
      }
    },
    [ensureJamAudio, jamPlayingId, stopJamPlayback],
  );

  // 購入：先に音源を /music から確保し、成功してから Vコインを引く。
  const handleBuyJamTrack = useCallback(
    async (track: JamTrackDef) => {
      if (track.price === null || isJamTrackOwned(track.id)) return;
      if (getVCoinBalance() < track.price) {
        setMessage("Vコインが足りません");
        return;
      }
      setJamBusyId(track.id);
      try {
        const url = await ensureJamAudio(track);
        if (!url) return;
        if (!spendVCoins(track.price)) {
          setMessage("Vコインが足りません");
          return;
        }
        unlockJamTrack(track.id);
        setMessage(`「${track.name}」を購入しました！`);
        refresh();
      } finally {
        setJamBusyId(null);
      }
    },
    [ensureJamAudio, refresh],
  );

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

  /** バンドルを買う（1902 #4）。構成品のうち未所持のものが解放される。 */
  const handleBuyBundle = (bundle: ShopBundle) => {
    const result = buyShopBundle(bundle.id);
    if (result.ok) {
      setMessage(`${bundle.name}を購入しました！`);
    } else {
      setMessage(result.reason ?? "購入できませんでした");
    }
    refresh();
  };

  /** Doomsday 欄で買う（L-54。アウトフィットはバックブリング付属）。 */
  const handleBuyDoomsday = (item: DoomsdayShopItem) => {
    const result = buyDoomsdayShopItem(item.slotId);
    if (result.ok) {
      setLastPurchase({ kind: item.kind, id: item.catalogId, name: item.name });
      setMessage("購入しました！");
    } else {
      setMessage(result.reason ?? "購入できませんでした");
    }
    refresh();
  };

  /** Avengers: Doomsday Bundle を買う（L-54。7点セット2,400）。 */
  const handleBuyDoomsdayBundle = () => {
    const result = buyDoomsdayBundle();
    setMessage(
      result.ok
        ? `${DOOMSDAY_BUNDLE.name}を購入しました！`
        : (result.reason ?? "購入できませんでした"),
    );
    refresh();
  };

  /** Winterfest 2026 新規枠で買う（L-58）。 */
  const handleBuyWinterfest2026 = (item: Winterfest2026ShopItem) => {
    const result = buyWinterfest2026ShopItem(item.slotId);
    if (result.ok && item.catalogId && item.kind !== "wrap" && item.kind !== "bundle") {
      setLastPurchase({ kind: item.kind, id: item.catalogId, name: item.name });
      setMessage("購入しました！");
    } else {
      setMessage(result.reason ?? "購入できませんでした");
    }
    refresh();
  };

  /** 長期滞在枠で買う（1902 #4）。 */
  const handleBuyLongStay = (kind: ShopPurchaseKind, id: string) => {
    const result = buyLongStayShopItem(kind, id);
    if (result.ok) {
      const def = getCosmeticDef(kind, id);
      setLastPurchase({ kind, id, name: def?.name ?? id });
      setMessage("購入しました！");
    } else {
      setMessage(result.reason ?? "購入できませんでした");
    }
    refresh();
  };

  /** 無料アイテムを受け取る（1902 #5。0 Vコイン）。 */
  const handleClaimFree = (item: FreeShopItem) => {
    const result = claimFreeShopItem(item.kind, item.id);
    if (result.ok) {
      const def = getCosmeticDef(item.kind, item.id);
      setMessage(`${def?.name ?? item.id}を無料で受け取りました！`);
    } else {
      setMessage(result.reason ?? "受け取れませんでした");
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

  // フィルターで表示する offer だけに絞る（0902 #2）。
  const visibleSkins = shopKindMatchesFilter("skin", kindFilter) ? shop : [];
  const visibleCosmetics = cosmeticShop.filter((item) =>
    shopKindMatchesFilter(item.kind, kindFilter),
  );
  const visibleLongStay = longStay.filter((item) =>
    shopKindMatchesFilter(item.kind, kindFilter),
  );
  const showBundles = kindFilter === "all" || kindFilter === "bundle";
  // Dune Wave 2 欄（L-50）：種類フィルターでは対応種別（スキン／ツルハシ／
  // エモート）の枠だけ残す。バックブリング／ラップは「すべて」のときのみ。
  const visibleDuneItems = duneItems.filter(
    (item) =>
      kindFilter === "all" ||
      ((item.kind === "skin" || item.kind === "pickaxe" || item.kind === "emote") &&
        shopKindMatchesFilter(item.kind, kindFilter)),
  );
  const visibleWinterfestItems = winterfestItems.filter(
    (item) => kindFilter === "all" || shopKindMatchesFilter(item.kind, kindFilter),
  );
  const visibleWinterfest2026Items = winterfest2026Items.filter(
    (item) =>
      kindFilter === "all" ||
      ((item.kind === "skin" ||
        item.kind === "backBling" ||
        item.kind === "pickaxe" ||
        item.kind === "sidekick") &&
        shopKindMatchesFilter(item.kind, kindFilter)),
  );
  const visibleDoomsdayItems = doomsdayItems.filter(
    (item) => kindFilter === "all" || shopKindMatchesFilter(item.kind, kindFilter),
  );
  const showFree = kindFilter === "all" || kindFilter === "free";
  // ジャムトラック欄（N-44）：掲載期間内の曲だけ。音源は /music から
  // 取得する（取得経路が無い曲は isJamTrackPurchasable が購入不可にする）。
  const jamTrackItems = kindFilter === "all" ? getJamTrackShopItems() : [];
  // 車コスメ欄（L-56）：種類フィルターでは「すべて」のときだけ出す。
  const visibleVehicleItems = kindFilter === "all" ? vehicleItems : [];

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
      <style>{`@keyframes fortnite-shop-emote-preview { 0% { transform: translateY(0) rotate(-8deg) scale(1); } 25% { transform: translateY(-10px) rotate(8deg) scale(1.15); } 50% { transform: translateY(0) rotate(-8deg) scale(1); } 75% { transform: translateY(-10px) rotate(8deg) scale(1.15); } 100% { transform: translateY(0) rotate(-8deg) scale(1); } }`}</style>
      <h2 style={{ margin: "0 0 4px", fontSize: 22 }}>アイテムショップ</h2>
      <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
        {getShopResetLabel()}
        {totalOffers > 0 ? `・今日は全${sections.length}セクション・${totalOffers} offers` : ""}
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

      {/* 種類フィルター（0902 #2。本家のショップのフィルター。セクション分けとは別軸）。 */}
      <div
        data-testid="fortnite-shop-kind-filter"
        style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}
      >
        <span style={{ fontSize: 13, fontWeight: 700, color: "#b9c0d0", alignSelf: "center" }}>種類：</span>
        {SHOP_KIND_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            data-testid={`fortnite-shop-filter-${f.id}`}
            onClick={() => setKindFilter(f.id)}
            aria-pressed={kindFilter === f.id}
            style={{
              padding: "6px 14px",
              borderRadius: 999,
              border: kindFilter === f.id ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
              background: kindFilter === f.id ? "rgba(255,213,79,0.25)" : "transparent",
              color: "#fff",
              fontSize: 13,
              fontWeight: kindFilter === f.id ? 800 : 400,
              cursor: "pointer",
            }}
          >
            {f.label}
          </button>
        ))}
      </div>
      {kindFilter !== "all" ? (
        <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
          「{SHOP_KIND_FILTERS.find((f) => f.id === kindFilter)?.label ?? kindFilter}」だけを表示しています。
        </p>
      ) : null}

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

      {/* Avengers: Doomsday（2026-12-18 L-54、価格確定で販売中）。
          スキン各1,500（バックブリング付属）・単品・バンドル2,400。
          1月2日9:00まで。購入は長押し確定。 */}
      {visibleDoomsdayItems.length > 0 ? (
        <div style={{ marginBottom: 20 }}>
          <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>Avengers: Doomsday</h3>
          <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
            12月18日投入・1月2日9:00まで。アウトフィットはバックブリング付き。
          </p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
              gap: 12,
            }}
          >
            <div
              data-testid="fortnite-shop-doomsday-bundle"
              style={{
                border: "2px solid #ffd54f",
                borderRadius: 10,
                padding: 12,
                background: "#2a2419",
              }}
            >
              <div style={{ fontWeight: "bold", fontSize: 15 }}>{DOOMSDAY_BUNDLE.name}</div>
              <div style={{ color: "#ffd54f", fontSize: 13, margin: "2px 0 6px" }}>
                バンドル・全7点
              </div>
              <div style={{ fontSize: 14, marginBottom: 8 }}>
                🪙 {DOOMSDAY_BUNDLE.price.toLocaleString()} Vコイン
                <span style={{ color: "#b9c0d0", textDecoration: "line-through", marginLeft: 6 }}>
                  {DOOMSDAY_BUNDLE.originalPrice.toLocaleString()}
                </span>
              </div>
              <HoldToBuyButton
                testId="fortnite-shop-doomsday-buy-bundle"
                disabled={isDoomsdayBundleOwned()}
                label={isDoomsdayBundleOwned() ? "所持済み" : "長押しで購入"}
                onConfirm={handleBuyDoomsdayBundle}
              />
            </div>
            {visibleDoomsdayItems.map((item) => {
              const owned = isShopItemOwned(item.kind, item.catalogId);
              const purchasable = isDoomsdayShopPurchasable(item) && !owned;
              return (
                <div
                  key={item.slotId}
                  data-testid={`fortnite-shop-doomsday-${item.slotId}`}
                  style={{
                    border: "2px solid #8ce88c",
                    borderRadius: 10,
                    padding: 12,
                    background: "#1d2a1d",
                  }}
                >
                  <div style={{ fontWeight: "bold", fontSize: 15 }}>{item.name}</div>
                  <div style={{ color: "#8ce88c", fontSize: 13, margin: "2px 0 6px" }}>
                    {DOOMSDAY_SHOP_KIND_LABELS[item.kind]}
                    {item.includedBackBlingId ? "・バックブリング付き" : ""}
                  </div>
                  <div style={{ fontSize: 14, marginBottom: 8 }}>
                    🪙 {item.price.toLocaleString()} Vコイン
                  </div>
                  <HoldToBuyButton
                    testId={`fortnite-shop-doomsday-buy-${item.slotId}`}
                    disabled={!purchasable}
                    label={owned ? "所持済み" : purchasable ? "長押しで購入" : "販売終了"}
                    onConfirm={() => handleBuyDoomsday(item)}
                  />
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* 車コスメ（2026-12-18 L-56）。価格・期間は確定済みだが、
          xcord に車コスメ種別が無いため枠だけ出して購入はできない。 */}
      {visibleVehicleItems.length > 0 ? (
        <div style={{ marginBottom: 20 }}>
          <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>車コスメ</h3>
          <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
            Lightning McQueen／Ford Focus RS + hololive。車コスメ対応後に買えるようになります。
          </p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
              gap: 12,
            }}
          >
            {visibleVehicleItems.map((item) => (
              <div
                key={item.slotId}
                data-testid={`fortnite-shop-vehicle-${item.slotId}`}
                style={{
                  border: "2px solid #e88c8c",
                  borderRadius: 10,
                  padding: 12,
                  background: "#2a1d1d",
                }}
              >
                <div style={{ fontWeight: "bold", fontSize: 15 }}>{item.name}</div>
                <div style={{ color: "#e88c8c", fontSize: 13, margin: "2px 0 6px" }}>
                  車バンドル・{item.saleEndLabel}
                </div>
                <div style={{ color: "#b9c0d0", fontSize: 12, marginBottom: 6 }}>{item.note}</div>
                <div style={{ fontSize: 14, marginBottom: 8 }}>
                  🪙 {item.price.toLocaleString()} Vコイン
                </div>
                <button
                  type="button"
                  data-testid={`fortnite-shop-vehicle-buy-${item.slotId}`}
                  disabled={!isVehicleShopPurchasable(item)}
                  style={{
                    width: "100%",
                    padding: "8px 0",
                    borderRadius: 8,
                    border: "none",
                    background: "#555",
                    color: "#fff",
                    fontWeight: "bold",
                    cursor: "not-allowed",
                  }}
                >
                  近日登場
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : null}

{/* Family Guy／Winterfest（2026-12-17 L-52）。公式確定は名前と
          12月20日投入（Family Guy）だけ。価格は未発表のため
          「価格未発表／近日登場」で出し、購入はできない。 */}
      {visibleWinterfestItems.length > 0 ? (
        <div style={{ marginBottom: 20 }}>
          <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>Family Guy／Winterfest</h3>
          <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
            Family Guy は12月20日投入予定。価格が発表された品から買えるようになります。
          </p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
              gap: 12,
            }}
          >
            {visibleWinterfestItems.map((item) => (
              <div
                key={item.slotId}
                data-testid={`fortnite-shop-winterfest-${item.slotId}`}
                style={{
                  border: "2px solid #7fc8e8",
                  borderRadius: 10,
                  padding: 12,
                  background: "#1d2a38",
                }}
              >
                <div style={{ fontWeight: "bold", fontSize: 15 }}>{item.name}</div>
                <div style={{ color: "#7fc8e8", fontSize: 13, margin: "2px 0 6px" }}>
                  {WINTERFEST_SHOP_KIND_LABELS[item.kind]}
                  {item.note ? `・${item.note}` : ""}
                  {item.releaseDate ? "・12月20日投入" : "・投入日未発表"}
                </div>
                <div style={{ fontSize: 14, marginBottom: 8 }}>
                  {item.price !== null
                    ? `🪙 ${item.price.toLocaleString()} Vコイン`
                    : "価格未発表"}
                </div>
                <button
                  type="button"
                  data-testid={`fortnite-shop-winterfest-buy-${item.slotId}`}
                  disabled
                  style={{
                    width: "100%",
                    padding: "8px 0",
                    borderRadius: 8,
                    border: "none",
                    background: "#555",
                    color: "#fff",
                    fontWeight: "bold",
                    cursor: "not-allowed",
                  }}
                >
                  近日登場
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Winterfest 2026 新規枠（2026-12-18 L-58）。Tuff／Rudy・
          Flakey・Guffmas Tree・Winterfest Bushranger・Elf on the
          Shelf 等。ラップとラップ入りバンドルは種別未対応のため
          枠だけ表示で購入不可。購入は長押し確定。 */}
      {visibleWinterfest2026Items.length > 0 ? (
        <div style={{ marginBottom: 20 }}>
          <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>Winterfest 2026 新規枠</h3>
          <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
            12月18日投入。アウトフィットはバックブリング付き。ラップとバンドルはラップ対応後に買えるようになります。
          </p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
              gap: 12,
            }}
          >
            {visibleWinterfest2026Items.map((item) => {
              const owned =
                item.catalogId !== null &&
                item.kind !== "wrap" &&
                item.kind !== "bundle" &&
                isShopItemOwned(item.kind, item.catalogId);
              const purchasable = isWinterfest2026ShopPurchasable(item) && !owned;
              return (
                <div
                  key={item.slotId}
                  data-testid={`fortnite-shop-winterfest2026-${item.slotId}`}
                  style={{
                    border: "2px solid #7fc8e8",
                    borderRadius: 10,
                    padding: 12,
                    background: "#1d2a38",
                  }}
                >
                  <div style={{ fontWeight: "bold", fontSize: 15 }}>{item.name}</div>
                  <div style={{ color: "#7fc8e8", fontSize: 13, margin: "2px 0 6px" }}>
                    {WINTERFEST_2026_SHOP_KIND_LABELS[item.kind]}
                    {item.note ? `・${item.note}` : ""}
                    {`・${item.saleEndLabel}`}
                  </div>
                  <div style={{ fontSize: 14, marginBottom: 8 }}>
                    🪙 {item.price.toLocaleString()} Vコイン
                    {item.originalPrice !== null ? (
                      <span style={{ color: "#b9c0d0", textDecoration: "line-through", marginLeft: 6 }}>
                        {item.originalPrice.toLocaleString()}
                      </span>
                    ) : null}
                  </div>
                  <HoldToBuyButton
                    testId={`fortnite-shop-winterfest2026-buy-${item.slotId}`}
                    disabled={!purchasable}
                    label={
                      owned
                        ? "所持済み"
                        : purchasable
                          ? "長押しで購入"
                          : item.kind === "wrap" || item.kind === "bundle"
                            ? "ラップ対応後に販売"
                            : "販売終了"
                    }
                    onConfirm={() => handleBuyWinterfest2026(item)}
                  />
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* ジャムトラック（2026-12-18 N-44／N-45）。
          音源は /music から取得する。購入・試聴時にサーバーが取得し、
          取得できてから Vコインを引く（失敗時は引かない）。 */}
      {jamTrackItems.length > 0 ? (
        <div style={{ marginBottom: 20 }}>
          <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>ジャムトラック</h3>
          <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
            期間限定。音源はミュージックから取得します（取得した曲はミュージックにも並びます）。
          </p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
              gap: 12,
            }}
          >
            {jamTrackItems.map((track) => {
              const ownedJam = !!jamOwned[track.id];
              const purchasable = isJamTrackPurchasable(track);
              const busy = jamBusyId === track.id;
              const canAfford = track.price !== null && balance >= track.price;
              return (
              <div
                key={track.id}
                data-testid={`fortnite-shop-jamtrack-${track.id}`}
                style={{
                  border: "2px solid #b48ce8",
                  borderRadius: 10,
                  padding: 12,
                  background: "#241d38",
                }}
              >
                <div style={{ fontWeight: "bold", fontSize: 15 }}>{track.name}</div>
                <div style={{ color: "#b48ce8", fontSize: 13, margin: "2px 0 6px" }}>
                  ジャムトラック{track.artist ? `・${track.artist}` : ""}
                </div>
                <div style={{ fontSize: 14, marginBottom: 8 }}>
                  {track.price !== null
                    ? `${track.price.toLocaleString()} Vコイン`
                    : "価格未発表"}
                  {track.shopUntil
                    ? `・${track.shopUntil.slice(5).replace("-", "/")}まで`
                    : ""}
                </div>
                <button
                  type="button"
                  data-testid={`fortnite-shop-jamtrack-play-${track.id}`}
                  disabled={!purchasable || busy}
                  onClick={() => void handlePlayJamTrack(track)}
                  style={{
                    width: "100%",
                    padding: "8px 0",
                    marginBottom: 6,
                    borderRadius: 8,
                    border: "1px solid #b48ce8",
                    background: "transparent",
                    color: "#e6dcff",
                    fontWeight: "bold",
                    cursor: purchasable && !busy ? "pointer" : "not-allowed",
                    opacity: purchasable ? 1 : 0.5,
                  }}
                >
                  {busy
                    ? "音源を取得中…"
                    : jamPlayingId === track.id
                      ? "■ 停止"
                      : ownedJam
                        ? "▶ 再生"
                        : "▶ 試聴"}
                </button>
                {ownedJam ? (
                  <button
                    type="button"
                    data-testid={`fortnite-shop-jamtrack-buy-${track.id}`}
                    disabled
                    style={{
                      width: "100%",
                      padding: "8px 0",
                      borderRadius: 8,
                      border: "none",
                      background: "#555",
                      color: "#fff",
                      fontWeight: "bold",
                      cursor: "not-allowed",
                    }}
                  >
                    所持済み
                  </button>
                ) : (
                  <HoldToBuyButton
                    testId={`fortnite-shop-jamtrack-buy-${track.id}`}
                    disabled={!purchasable || busy || !canAfford}
                    label={
                      !purchasable
                        ? "近日登場"
                        : busy
                          ? "音源を取得中…"
                          : canAfford
                            ? "長押しで購入"
                            : "Vコイン不足"
                    }
                    onConfirm={() => void handleBuyJamTrack(track)}
                  />
                )}
              </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Dune: Part Three コラボ Wave 2（2026-12-17 L-50）。
          公式確定はエンペラー・アトレイデスの名前だけ。価格・他7点の
          名前は未発表のため「未発表／近日登場」で出し、購入はできない。
          公式確定後は fortniteShop.ts の表を差し替えるだけで販売になる。 */}
      {visibleDuneItems.length > 0 ? (
        <div style={{ marginBottom: 20 }}>
          <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>Dune: Part Three</h3>
          <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
            コラボ Wave 2。価格が発表された品から買えるようになります。
          </p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
              gap: 12,
            }}
          >
            {visibleDuneItems.map((item) => (
              <div
                key={item.slotId}
                data-testid={`fortnite-shop-dune-${item.slotId}`}
                style={{
                  border: "2px solid #c8a165",
                  borderRadius: 10,
                  padding: 12,
                  background: "#2a2419",
                }}
              >
                <div style={{ fontWeight: "bold", fontSize: 15 }}>
                  {item.name ?? "未発表"}
                </div>
                <div style={{ color: "#c8a165", fontSize: 13, margin: "2px 0 6px" }}>
                  {DUNE_WAVE2_KIND_LABELS[item.kind]}
                </div>
                <div style={{ fontSize: 14, marginBottom: 8 }}>
                  {item.price !== null
                    ? `🪙 ${item.price.toLocaleString()} Vコイン`
                    : "価格未発表"}
                </div>
                <button
                  type="button"
                  data-testid={`fortnite-shop-dune-buy-${item.slotId}`}
                  disabled
                  style={{
                    width: "100%",
                    padding: "8px 0",
                    borderRadius: 8,
                    border: "none",
                    background: "#555",
                    color: "#fff",
                    fontWeight: "bold",
                    cursor: "not-allowed",
                  }}
                >
                  近日登場
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {shop.length === 0 ? (
        <p style={{ color: "#b9c0d0" }}>
          今日のショップは準備中です。スキンカタログがまだありません。
        </p>
      ) : visibleSkins.length > 0 ? (
        <>
          <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>注目アイテム</h3>
          <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
            48時間滞在の目玉スキン（2日ごとに入れ替わり）。他のセクションは下に続きます。
          </p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
              gap: 12,
            }}
          >
          {visibleSkins.map((item) => {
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
        </>
      ) : null}

      {/* デイリーコスメ（0502 #2/#3、0902 #2 でグライダー・ツルハシ・エモートを追加、1902 #2 でロビー音楽を追加）。 */}
      {visibleCosmetics.length > 0 ? (
        <div style={{ marginTop: 20 }}>
          <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>デイリーコスメ</h3>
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
            {visibleCosmetics.map((item) => {
              // ロビー音楽（1902 #2）：他のコスメと定義の形が違うため専用カードで表示する。
              if (item.kind === "music") {
                const track = LOBBY_BGM_TRACKS.find((t) => t.id === item.id);
                if (!track) return null;
                const musicOwned = !!cosmeticOwned[`music:${item.id}`];
                const musicCanAfford = balance >= item.price;
                const musicDisabled = musicOwned || !musicCanAfford;
                const musicRarity = item.price >= 800 ? "epic" : "rare";
                const musicRarityColor = RARITY_COLORS[musicRarity];
                const musicWished = isWishlisted(item.id, "music");
                return (
                  <div
                    key={`music-${item.id}`}
                    data-testid={`fortnite-shop-cosmetic-music-${item.id}`}
                    style={{
                      border: `2px solid ${musicRarityColor}`,
                      borderRadius: 10,
                      padding: 12,
                      background: "#232839",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "center", marginBottom: 6 }}>
                      <div aria-hidden style={{ fontSize: 36 }}>♪</div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <div style={{ fontWeight: "bold", fontSize: 15, flex: 1 }}>
                        ♪ {track.name}
                      </div>
                      <button
                        type="button"
                        data-testid={`fortnite-shop-wishlist-cosmetic-music-${item.id}`}
                        aria-pressed={musicWished}
                        aria-label={`${track.name}をほしいものリストに${musicWished ? "入れています" : "入れる"}`}
                        title="ほしいものリストに入れる（ショップに再登場したらここで分かります）"
                        onClick={() => handleWishlist(item.id, "music")}
                        style={{
                          padding: "4px 10px",
                          borderRadius: 999,
                          border: musicWished ? "2px solid #ff8a80" : "1px solid rgba(255,255,255,0.4)",
                          background: musicWished ? "rgba(255,138,128,0.25)" : "transparent",
                          color: musicWished ? "#ff8a80" : "#fff",
                          fontSize: 14,
                          fontWeight: 700,
                          cursor: "pointer",
                        }}
                      >
                        {musicWished ? "♥" : "♡"}
                      </button>
                    </div>
                    <div style={{ color: musicRarityColor, fontSize: 13, margin: "2px 0 6px" }}>
                      ロビー音楽・{RARITY_LABELS[musicRarity]}
                    </div>
                    <div style={{ fontSize: 12, color: "#b9c0d0", marginBottom: 8 }}>
                      {track.description}
                    </div>
                    <div style={{ fontSize: 14, marginBottom: 8 }}>
                      🪙 {item.price.toLocaleString()} Vコイン
                    </div>
                    {/* 1902 B-5：ジャムトラックの試聴（所有済みなら全曲、未所有なら8秒）。 */}
                    <button
                      type="button"
                      data-testid={`fortnite-shop-listen-music-${item.id}`}
                      onClick={() => handlePreviewMusic(item.id, musicOwned)}
                      style={{
                        width: "100%",
                        padding: "8px 0",
                        borderRadius: 8,
                        border: "1px solid rgba(255,255,255,0.4)",
                        background: previewMusicId === item.id ? "#6a1b9a" : "transparent",
                        color: "#fff",
                        fontWeight: "bold",
                        cursor: "pointer",
                        marginBottom: 8,
                      }}
                    >
                      {previewMusicId === item.id
                        ? "■ 試聴を止める"
                        : `♪ 試聴する${musicOwned ? "（全曲）" : ""}`}
                    </button>
                    {musicOwned ? (
                      <div style={{ color: "#4caf50", fontWeight: "bold" }}>所持済み</div>
                    ) : (
                      <HoldToBuyButton
                        testId={`fortnite-shop-buy-cosmetic-music-${item.id}`}
                        disabled={musicDisabled}
                        label={musicCanAfford ? "購入する" : "Vコインが足りません"}
                        onConfirm={() => handleBuyCosmetic(item.kind, item.id)}
                      />
                    )}
                  </div>
                );
              }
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
                      <div
                        aria-hidden
                        style={{
                          fontSize: 36,
                          animation:
                            previewEmoteId === item.id
                              ? "fortnite-shop-emote-preview 0.6s ease-in-out infinite"
                              : undefined,
                        }}
                      >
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
                  {/* 1902 B-5：エモートのプレビュー（音楽＋絵文字アニメーション）。 */}
                  {item.kind === "emote" ? (
                    <button
                      type="button"
                      data-testid={`fortnite-shop-preview-emote-${item.id}`}
                      onClick={() => handlePreviewEmote(item.id)}
                      style={{
                        width: "100%",
                        padding: "8px 0",
                        borderRadius: 8,
                        border: "1px solid rgba(255,255,255,0.4)",
                        background: previewEmoteId === item.id ? "#6a1b9a" : "transparent",
                        color: "#fff",
                        fontWeight: "bold",
                        cursor: "pointer",
                        marginBottom: 8,
                      }}
                    >
                      {previewEmoteId === item.id ? "■ 停止" : "▶ プレビュー"}
                    </button>
                  ) : null}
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

      {/* 期間限定バンドル（1902 #4：セットで2割引。日替わり3セット）。 */}
      {showBundles && bundles.length > 0 ? (
        <div style={{ marginTop: 20 }}>
          <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>期間限定バンドル</h3>
          <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
            セットで買うと単品合計より2割引。明日には別のセットに入れ替わります。
          </p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
              gap: 12,
            }}
          >
            {bundles.map((bundle) => {
              const ownedAll = bundle.items.every((i) => {
                if (i.kind === "skin") return isSkinOwned(i.id);
                if (i.kind === "music") return isLobbyBgmTrackOwned(i.id);
                return !!cosmeticOwned[`${i.kind}:${i.id}`];
              });
              const canAfford = balance >= bundle.price;
              return (
                <div
                  key={bundle.id}
                  data-testid={`fortnite-shop-bundle-${bundle.id}`}
                  style={{
                    border: "2px solid #ffd54f",
                    borderRadius: 10,
                    padding: 12,
                    background: "#232839",
                  }}
                >
                  <div style={{ fontWeight: "bold", fontSize: 15 }}>{bundle.name}</div>
                  <div style={{ fontSize: 13, color: "#b9c0d0", margin: "4px 0 8px" }}>
                    {bundle.description}
                  </div>
                  <div style={{ fontSize: 13, marginBottom: 8 }}>
                    {bundle.items
                      .map(
                        (i) =>
                          `${SHOP_KIND_LABELS[i.kind]}・${getCosmeticDef(i.kind, i.id)?.name ?? i.id}`,
                      )
                      .join(" ＋ ")}
                  </div>
                  <div style={{ fontSize: 14, marginBottom: 8 }}>
                    🪙 {bundle.price.toLocaleString()} Vコイン{" "}
                    <span style={{ color: "#b9c0d0", textDecoration: "line-through" }}>
                      {bundle.originalPrice.toLocaleString()} Vコイン
                    </span>
                  </div>
                  {ownedAll ? (
                    <div style={{ color: "#4caf50", fontWeight: "bold" }}>所持済み</div>
                  ) : (
                    <HoldToBuyButton
                      testId={`fortnite-shop-buy-bundle-${bundle.id}`}
                      disabled={!canAfford}
                      label={canAfford ? "購入する" : "Vコインが足りません"}
                      onConfirm={() => handleBuyBundle(bundle)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* 長期滞在枠（1902 #4：毎日入れ替わらない定番商品）。 */}
      {visibleLongStay.length > 0 ? (
        <div style={{ marginTop: 20 }}>
          <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>長期滞在</h3>
          <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
            毎日入れ替わらない定番商品。いつ来ても同じものが並んでいます。
          </p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
              gap: 12,
            }}
          >
            {visibleLongStay.map((item) => {
              const def = getCosmeticDef(item.kind, item.id);
              if (!def) return null;
              const owned =
                item.kind === "skin"
                  ? isSkinOwned(item.id)
                  : item.kind === "music"
                    ? isLobbyBgmTrackOwned(item.id)
                    : !!cosmeticOwned[`${item.kind}:${item.id}`];
              const canAfford = balance >= item.price;
              return (
                <div
                  key={`${item.kind}-${item.id}`}
                  data-testid={`fortnite-shop-longstay-${item.kind}-${item.id}`}
                  style={{
                    border: `2px solid ${RARITY_COLORS[def.rarity as keyof typeof RARITY_COLORS]}`,
                    borderRadius: 10,
                    padding: 12,
                    background: "#232839",
                  }}
                >
                  <div style={{ fontWeight: "bold", fontSize: 15 }}>{def.name}</div>
                  <div style={{ color: RARITY_COLORS[def.rarity as keyof typeof RARITY_COLORS], fontSize: 13, margin: "2px 0 6px" }}>
                    {SHOP_KIND_LABELS[item.kind]}・{RARITY_LABELS[def.rarity as keyof typeof RARITY_LABELS]}
                  </div>
                  <div style={{ fontSize: 14, marginBottom: 8 }}>
                    🪙 {item.price.toLocaleString()} Vコイン
                  </div>
                  {owned ? (
                    <div style={{ color: "#4caf50", fontWeight: "bold" }}>所持済み</div>
                  ) : (
                    <HoldToBuyButton
                      testId={`fortnite-shop-buy-longstay-${item.kind}-${item.id}`}
                      disabled={!canAfford}
                      label={canAfford ? "購入する" : "Vコインが足りません"}
                      onConfirm={() => handleBuyLongStay(item.kind, item.id)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* スペシャルオファー・無料枠（1902 #5：デイリー無料1点＋週替わり無料1点。0 Vコイン）。 */}
      {showFree && freeItems.length > 0 ? (
        <div style={{ marginTop: 20 }}>
          <h3 style={{ margin: "0 0 8px", fontSize: 16 }}>スペシャルオファー・無料</h3>
          <p style={{ margin: "0 0 12px", color: "#b9c0d0", fontSize: 13 }}>
            Vコイン不要で受け取れます。デイリー無料は毎日、週替わり無料は毎週入れ替わります。
          </p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
              gap: 12,
            }}
          >
            {freeItems.map((item) => {
              const def = getCosmeticDef(item.kind, item.id);
              if (!def) return null;
              const claimed = !!freeClaimed[`${item.kind}:${item.id}`];
              const owned =
                item.kind === "skin"
                  ? isSkinOwned(item.id)
                  : item.kind === "music"
                    ? isLobbyBgmTrackOwned(item.id)
                    : !!cosmeticOwned[`${item.kind}:${item.id}`];
              return (
                <div
                  key={`${item.kind}-${item.id}`}
                  data-testid={`fortnite-shop-free-${item.kind}-${item.id}`}
                  style={{
                    border: "2px solid #4caf50",
                    borderRadius: 10,
                    padding: 12,
                    background: "#232839",
                  }}
                >
                  <div style={{ fontWeight: "bold", fontSize: 15 }}>{def.name}</div>
                  <div style={{ color: RARITY_COLORS[def.rarity as keyof typeof RARITY_COLORS], fontSize: 13, margin: "2px 0 6px" }}>
                    {SHOP_KIND_LABELS[item.kind]}・{RARITY_LABELS[def.rarity as keyof typeof RARITY_LABELS]}
                  </div>
                  <div style={{ fontSize: 13, color: "#b9c0d0", marginBottom: 8 }}>
                    {item.period === "daily" ? "デイリー無料（今日だけ）" : "週替わり無料（今週だけ）"}
                  </div>
                  <div style={{ fontSize: 14, fontWeight: "bold", color: "#4caf50", marginBottom: 8 }}>
                    無料（0 Vコイン）
                  </div>
                  {/* 1902 B-5：無料枠のジャムトラックも試聴できる。 */}
                  {item.kind === "music" ? (
                    <button
                      type="button"
                      data-testid={`fortnite-shop-listen-music-${item.id}`}
                      onClick={() => handlePreviewMusic(item.id, owned)}
                      style={{
                        width: "100%",
                        padding: "8px 0",
                        borderRadius: 8,
                        border: "1px solid rgba(255,255,255,0.4)",
                        background: previewMusicId === item.id ? "#6a1b9a" : "transparent",
                        color: "#fff",
                        fontWeight: "bold",
                        cursor: "pointer",
                        marginBottom: 8,
                      }}
                    >
                      {previewMusicId === item.id
                        ? "■ 試聴を止める"
                        : `♪ 試聴する${owned ? "（全曲）" : ""}`}
                    </button>
                  ) : null}
                  {claimed || owned ? (
                    <div style={{ color: "#4caf50", fontWeight: "bold" }}>
                      {claimed ? "受け取り済み" : "所持済み"}
                    </div>
                  ) : (
                    <button
                      type="button"
                      data-testid={`fortnite-shop-claim-free-${item.kind}-${item.id}`}
                      onClick={() => handleClaimFree(item)}
                      style={{
                        width: "100%",
                        padding: "8px 0",
                        borderRadius: 8,
                        border: "none",
                        background: "#4caf50",
                        color: "#fff",
                        fontWeight: "bold",
                        cursor: "pointer",
                      }}
                    >
                      無料で受け取る
                    </button>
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
