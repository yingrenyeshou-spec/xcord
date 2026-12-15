"use client";
import { useState, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import { SmilePlus, Clock, Search, X } from "lucide-react";
import useSWR from "swr";
import { recordEmojiUse } from "@/lib/recentEmojis";
import { useRecentEmojis } from "@/hooks/useRecentEmojis";
import { isAllowedPostImageUrl, optimizedImageUrl } from "@/lib/imagekitUrl";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// Discord風にカテゴリ分けした絵文字セット。
// keyword はローマ字/日本語検索の両方に引っかかるよう、簡単なタグを持たせている。
type EmojiEntry = { char: string; keywords: string[] };
type Category = { id: string; label: string; icon: string; emojis: EmojiEntry[] };

// B-55: 肌の色（スキントーン）。手・腕などに Fitzpatrick 修飾子を付ける。
export const SKIN_TONES = [
  { id: "", label: "デフォルト", sample: "👋" },
  { id: "🏻", label: "明るい", sample: "👋🏻" },
  { id: "🏼", label: "やや明るい", sample: "👋🏼" },
  { id: "🏽", label: "中間", sample: "👋🏽" },
  { id: "🏾", label: "やや濃い", sample: "👋🏾" },
  { id: "🏿", label: "濃い", sample: "👋🏿" },
] as const;

const TONEABLE = new Set([
  "👍", "👎", "👌", "✌", "🤞", "🤝", "🙏", "👏", "🙌", "💪", "🫶",
  "👋", "🤚", "🖐", "✋", "🖖", "🤏", "🫰", "🤟", "🤘", "👊", "✊",
  "🤛", "🤜", "👐", "🤲", "🫳", "🫴", "🤙", "👇", "☝", "👆", "👉", "👈",
]);

export function stripSkinTone(char: string) {
  return char.replace(/[\u{1F3FB}-\u{1F3FF}]/gu, "");
}

export function applySkinTone(char: string, tone: string) {
  if (!tone) return char;
  const base = stripSkinTone(char);
  const vs = base.endsWith("\uFE0F") ? "\uFE0F" : "";
  const core = vs ? base.slice(0, -1) : base;
  if (!TONEABLE.has(core)) return char;
  return core + tone + vs;
}

const CATEGORIES: Category[] = [
  {
    id: "smileys",
    label: "スマイル & 感情",
    icon: "😀",
    emojis: [
      { char: "😀", keywords: ["smile", "笑顔", "grin"] },
      { char: "😃", keywords: ["smile", "笑"] },
      { char: "😄", keywords: ["smile", "笑"] },
      { char: "😁", keywords: ["grin", "にこ"] },
      { char: "😆", keywords: ["laugh", "爆笑"] },
      { char: "😅", keywords: ["sweat", "汗"] },
      { char: "🤣", keywords: ["rofl", "爆笑"] },
      { char: "😂", keywords: ["joy", "涙"] },
      { char: "🙂", keywords: ["smile"] },
      { char: "😉", keywords: ["wink", "ウィンク"] },
      { char: "😊", keywords: ["blush", "照れ"] },
      { char: "😍", keywords: ["heart eyes", "好き"] },
      { char: "🥰", keywords: ["love", "愛"] },
      { char: "😘", keywords: ["kiss", "キス"] },
      { char: "🤔", keywords: ["thinking", "考え"] },
      { char: "🤨", keywords: ["raised brow"] },
      { char: "😐", keywords: ["neutral"] },
      { char: "🙄", keywords: ["eye roll"] },
      { char: "😏", keywords: ["smirk", "ニヤリ"] },
      { char: "😮", keywords: ["surprise", "驚き"] },
      { char: "😯", keywords: ["hushed"] },
      { char: "😲", keywords: ["astonished"] },
      { char: "🥺", keywords: ["pleading", "うるうる"] },
      { char: "😢", keywords: ["cry", "涙"] },
      { char: "😭", keywords: ["cry", "号泣"] },
      { char: "😤", keywords: ["huff", "ふん"] },
      { char: "😠", keywords: ["angry", "怒り"] },
      { char: "😡", keywords: ["angry", "激怒"] },
      { char: "🤬", keywords: ["cursing"] },
      { char: "😱", keywords: ["scream", "叫び"] },
      { char: "🥵", keywords: ["hot", "暑い"] },
      { char: "🥶", keywords: ["cold", "寒い"] },
      { char: "😎", keywords: ["cool", "サングラス"] },
      { char: "🤩", keywords: ["star struck", "キラキラ"] },
      { char: "🥳", keywords: ["party", "パーティ"] },
      { char: "😴", keywords: ["sleep", "寝る"] },
      { char: "🤯", keywords: ["mind blown", "衝撃"] },
      { char: "😜", keywords: ["wink tongue", "ベロ"] },
      { char: "🤪", keywords: ["zany", "変顔"] },
      { char: "😝", keywords: ["squint tongue"] },
      { char: "😛", keywords: ["tongue"] },
      { char: "🤑", keywords: ["money", "金"] },
      { char: "🤗", keywords: ["hug", "ハグ"] },
      { char: "🤭", keywords: ["giggle", "クスッ"] },
      { char: "🤫", keywords: ["shush", "シーッ"] },
      { char: "🤓", keywords: ["nerd", "メガネ"] },
      { char: "🧐", keywords: ["monocle"] },
      { char: "😵‍💫", keywords: ["dizzy", "めまい"] },
      { char: "🥹", keywords: ["teary", "涙目"] },
      { char: "😮‍💨", keywords: ["sigh", "ため息"] },
      { char: "😬", keywords: ["grimace"] },
      { char: "🤠", keywords: ["cowboy"] },
    ],
  },
  {
    id: "gestures",
    label: "ハンドサイン",
    icon: "👍",
    emojis: [
      { char: "👍", keywords: ["thumbs up", "いいね"] },
      { char: "👎", keywords: ["thumbs down"] },
      { char: "👌", keywords: ["ok"] },
      { char: "✌️", keywords: ["peace", "ピース"] },
      { char: "🤞", keywords: ["fingers crossed"] },
      { char: "🤝", keywords: ["handshake", "握手"] },
      { char: "🙏", keywords: ["pray", "祈り"] },
      { char: "👏", keywords: ["clap", "拍手"] },
      { char: "🙌", keywords: ["raise", "万歳"] },
      { char: "💪", keywords: ["muscle", "筋肉"] },
      { char: "🫡", keywords: ["salute", "敬礼"] },
      { char: "🫶", keywords: ["heart hands"] },
      { char: "👋", keywords: ["wave", "手"] },
      { char: "🤟", keywords: ["love you"] },
      { char: "🤙", keywords: ["call me"] },
      { char: "🖖", keywords: ["vulcan"] },
      { char: "🤏", keywords: ["pinch"] },
      { char: "🫰", keywords: ["fingers crossed"] },
      { char: "👊", keywords: ["punch"] },
      { char: "✊", keywords: ["fist"] },
      { char: "✋", keywords: ["hand", "手のひら"] },
      { char: "🖐️", keywords: ["raised hand"] },
      { char: "🤚", keywords: ["raised back of hand"] },
    ],
  },
  {
    id: "hearts",
    label: "ハート & シンボル",
    icon: "❤️",
    emojis: [
      { char: "❤️", keywords: ["heart", "赤ハート"] },
      { char: "🧡", keywords: ["heart"] },
      { char: "💛", keywords: ["heart"] },
      { char: "💚", keywords: ["heart"] },
      { char: "💙", keywords: ["heart"] },
      { char: "💜", keywords: ["heart"] },
      { char: "🤍", keywords: ["heart"] },
      { char: "🖤", keywords: ["heart"] },
      { char: "💖", keywords: ["sparkle heart"] },
      { char: "💯", keywords: ["100", "百点"] },
      { char: "✨", keywords: ["sparkle", "キラキラ"] },
      { char: "⭐", keywords: ["star", "星"] },
      { char: "🌟", keywords: ["glowing star"] },
      { char: "🔥", keywords: ["fire", "炎"] },
      { char: "⚡", keywords: ["bolt", "雷"] },
      { char: "💥", keywords: ["boom", "爆発"] },
      { char: "✅", keywords: ["check", "OK"] },
      { char: "❌", keywords: ["cross", "NG"] },
      { char: "❓", keywords: ["question", "はてな"] },
      { char: "❗", keywords: ["excl"] },
      { char: "💔", keywords: ["broken heart", "失恋"] },
      { char: "💕", keywords: ["two hearts"] },
      { char: "💗", keywords: ["growing heart"] },
      { char: "💓", keywords: ["beating heart"] },
      { char: "💞", keywords: ["revolving hearts"] },
      { char: "💘", keywords: ["heart arrow"] },
      { char: "💝", keywords: ["heart ribbon"] },
      { char: "💟", keywords: ["heart decoration"] },
      { char: "☮️", keywords: ["peace", "平和"] },
      { char: "💢", keywords: ["anger", "怒りマーク"] },
      { char: "💤", keywords: ["sleep", "zzz"] },
      { char: "💫", keywords: ["dizzy star"] },
      { char: "💦", keywords: ["sweat drops", "汗"] },
      { char: "❣️", keywords: ["heart exclamation"] },
      { char: "⭕", keywords: ["circle", "マル"] },
      { char: "🛑", keywords: ["stop"] },
      { char: "⛔", keywords: ["no entry", "禁止"] },
      { char: "🚫", keywords: ["prohibited"] },
      { char: "💸", keywords: ["money wings"] },
    ],
  },
  {
    id: "animals",
    label: "動物 & 自然",
    icon: "🐱",
    emojis: [
      { char: "🐶", keywords: ["dog", "犬"] },
      { char: "🐱", keywords: ["cat", "猫"] },
      { char: "🦊", keywords: ["fox"] },
      { char: "🐻", keywords: ["bear", "熊"] },
      { char: "🐼", keywords: ["panda", "パンダ"] },
      { char: "🐨", keywords: ["koala"] },
      { char: "🐯", keywords: ["tiger"] },
      { char: "🦁", keywords: ["lion"] },
      { char: "🐮", keywords: ["cow"] },
      { char: "🐷", keywords: ["pig"] },
      { char: "🐸", keywords: ["frog"] },
      { char: "🐵", keywords: ["monkey"] },
      { char: "🐧", keywords: ["penguin"] },
      { char: "🐦", keywords: ["bird"] },
      { char: "🦄", keywords: ["unicorn"] },
      { char: "🌸", keywords: ["blossom", "桜"] },
      { char: "🌈", keywords: ["rainbow", "虹"] },
      { char: "☀️", keywords: ["sun", "太陽"] },
      { char: "🌙", keywords: ["moon", "月"] },
      { char: "🌊", keywords: ["wave", "波"] },
      { char: "🐕", keywords: ["dog", "犬"] },
      { char: "🐈", keywords: ["cat", "猫"] },
      { char: "🐰", keywords: ["rabbit", "うさぎ"] },
      { char: "🐢", keywords: ["turtle", "カメ"] },
      { char: "🐍", keywords: ["snake", "ヘビ"] },
      { char: "🐝", keywords: ["bee", "ハチ"] },
      { char: "🦋", keywords: ["butterfly", "チョウ"] },
      { char: "🐳", keywords: ["whale", "クジラ"] },
      { char: "🦖", keywords: ["dinosaur", "恐竜"] },
      { char: "🦕", keywords: ["sauropod"] },
      { char: "🌷", keywords: ["tulip", "チューリップ"] },
      { char: "🌻", keywords: ["sunflower", "ひまわり"] },
      { char: "🍀", keywords: ["clover", "四つ葉"] },
      { char: "🌵", keywords: ["cactus", "サボテン"] },
      { char: "🌋", keywords: ["volcano", "火山"] },
      { char: "🌠", keywords: ["shooting star", "流れ星"] },
      { char: "🌌", keywords: ["milky way", "天の川"] },
      { char: "🌍", keywords: ["earth", "地球"] },
      { char: "❄️", keywords: ["snow", "雪"] },
      { char: "💧", keywords: ["water", "水"] },
    ],
  },
  {
    id: "food",
    label: "食べ物 & 飲み物",
    icon: "🍕",
    emojis: [
      { char: "🍕", keywords: ["pizza"] },
      { char: "🍔", keywords: ["burger", "ハンバーガー"] },
      { char: "🍟", keywords: ["fries"] },
      { char: "🍜", keywords: ["ramen", "ラーメン"] },
      { char: "🍣", keywords: ["sushi", "寿司"] },
      { char: "🍱", keywords: ["bento", "弁当"] },
      { char: "🍙", keywords: ["onigiri", "おにぎり"] },
      { char: "🍩", keywords: ["donut"] },
      { char: "🍰", keywords: ["cake"] },
      { char: "🎂", keywords: ["birthday cake", "誕生日"] },
      { char: "🍫", keywords: ["chocolate"] },
      { char: "🍺", keywords: ["beer", "ビール"] },
      { char: "🍷", keywords: ["wine"] },
      { char: "🍹", keywords: ["cocktail"] },
      { char: "☕", keywords: ["coffee", "コーヒー"] },
      { char: "🍵", keywords: ["tea", "お茶"] },
      { char: "🍎", keywords: ["apple", "りんご"] },
      { char: "🍓", keywords: ["strawberry", "いちご"] },
      { char: "🍇", keywords: ["grapes", "ぶどう"] },
      { char: "🍉", keywords: ["watermelon", "スイカ"] },
      { char: "🍦", keywords: ["ice cream", "アイス"] },
      { char: "🍿", keywords: ["popcorn", "ポップコーン"] },
      { char: "🍪", keywords: ["cookie", "クッキー"] },
      { char: "🍮", keywords: ["pudding", "プリン"] },
      { char: "🥤", keywords: ["cup straw", "ジュース"] },
      { char: "🧋", keywords: ["bubble tea", "タピオカ"] },
      { char: "🥐", keywords: ["croissant"] },
      { char: "🥞", keywords: ["pancakes"] },
      { char: "🍳", keywords: ["fried egg", "目玉焼き"] },
      { char: "🥟", keywords: ["dumpling", "餃子"] },
      { char: "🍛", keywords: ["curry", "カレー"] },
      { char: "🍲", keywords: ["hot pot", "鍋"] },
      { char: "🍯", keywords: ["honey", "はちみつ"] },
      { char: "🥜", keywords: ["peanuts"] },
      { char: "🍆", keywords: ["eggplant", "ナス"] },
      { char: "🥑", keywords: ["avocado"] },
      { char: "🌶️", keywords: ["pepper", "唐辛子"] },
      { char: "🧂", keywords: ["salt", "塩"] },
      { char: "🍽️", keywords: ["plate", "皿"] },
      { char: "🥢", keywords: ["chopsticks", "箸"] },
      { char: "🍴", keywords: ["fork knife"] },
      { char: "🥄", keywords: ["spoon", "スプーン"] },
      { char: "🍾", keywords: ["champagne"] },
      { char: "🥂", keywords: ["cheers", "乾杯"] },
      { char: "🥃", keywords: ["whiskey"] },
      { char: "🍼", keywords: ["baby bottle"] },
      { char: "🧃", keywords: ["juice box"] },
      { char: "🥛", keywords: ["milk", "牛乳"] },
    ],
  },
  {
    id: "objects",
    label: "アクティビティ & 物",
    icon: "🎮",
    emojis: [
      { char: "🎮", keywords: ["game", "ゲーム"] },
      { char: "🎯", keywords: ["dart"] },
      { char: "🎲", keywords: ["dice"] },
      { char: "🎧", keywords: ["headphones"] },
      { char: "🎵", keywords: ["music"] },
      { char: "🎶", keywords: ["notes"] },
      { char: "🎤", keywords: ["mic"] },
      { char: "📱", keywords: ["phone"] },
      { char: "💻", keywords: ["laptop", "PC"] },
      { char: "⌚", keywords: ["watch"] },
      { char: "🚀", keywords: ["rocket", "ロケット"] },
      { char: "✈️", keywords: ["airplane"] },
      { char: "🏆", keywords: ["trophy", "優勝"] },
      { char: "🎁", keywords: ["gift"] },
      { char: "🎉", keywords: ["party popper"] },
      { char: "💡", keywords: ["idea"] },
      { char: "💰", keywords: ["money"] },
      { char: "📚", keywords: ["books"] },
      { char: "⚽", keywords: ["soccer", "サッカー"] },
      { char: "🏀", keywords: ["basketball"] },
      { char: "🎸", keywords: ["guitar", "ギター"] },
      { char: "🎊", keywords: ["confetti"] },
      { char: "🎄", keywords: ["christmas tree", "ツリー"] },
      { char: "🎃", keywords: ["pumpkin", "ハロウィン"] },
      { char: "🎆", keywords: ["fireworks", "花火"] },
      { char: "🎇", keywords: ["sparkler", "線香花火"] },
      { char: "🎈", keywords: ["balloon", "風船"] },
      { char: "🎀", keywords: ["ribbon", "リボン"] },
      { char: "🎟️", keywords: ["ticket", "チケット"] },
      { char: "🥇", keywords: ["gold medal"] },
      { char: "🥈", keywords: ["silver medal"] },
      { char: "🥉", keywords: ["bronze medal"] },
      { char: "⚾", keywords: ["baseball"] },
      { char: "🏈", keywords: ["football"] },
      { char: "🎾", keywords: ["tennis"] },
      { char: "🏓", keywords: ["ping pong", "卓球"] },
      { char: "🏸", keywords: ["badminton"] },
      { char: "⛷️", keywords: ["ski"] },
      { char: "🏄", keywords: ["surf"] },
      { char: "🚴", keywords: ["cycling"] },
      { char: "🧘", keywords: ["yoga", "ヨガ"] },
      { char: "🛒", keywords: ["cart", "買い物"] },
      { char: "💎", keywords: ["gem", "宝石"] },
      { char: "🔮", keywords: ["crystal ball"] },
      { char: "🎩", keywords: ["top hat"] },
      { char: "👑", keywords: ["crown", "王冠"] },
      { char: "💍", keywords: ["ring", "指輪"] },
      { char: "👜", keywords: ["handbag"] },
      { char: "👓", keywords: ["glasses", "メガネ"] },
      { char: "🕶️", keywords: ["sunglasses", "サングラス"] },
      { char: "📷", keywords: ["camera", "カメラ"] },
      { char: "🎥", keywords: ["video camera"] },
      { char: "🖨️", keywords: ["printer"] },
      { char: "⌨️", keywords: ["keyboard"] },
      { char: "🖱️", keywords: ["mouse"] },
      { char: "📺", keywords: ["tv"] },
      { char: "📻", keywords: ["radio"] },
      { char: "⏰", keywords: ["alarm", "目覚まし"] },
      { char: "🕰️", keywords: ["clock"] },
      { char: "🔑", keywords: ["key", "鍵"] },
      { char: "🔒", keywords: ["lock"] },
      { char: "🔓", keywords: ["unlock"] },
      { char: "✂️", keywords: ["scissors", "はさみ"] },
      { char: "📌", keywords: ["pin", "ピン"] },
      { char: "📎", keywords: ["paperclip"] },
      { char: "✏️", keywords: ["pencil", "鉛筆"] },
      { char: "🖊️", keywords: ["pen", "ペン"] },
      { char: "📝", keywords: ["memo", "メモ"] },
      { char: "📖", keywords: ["book", "本"] },
      { char: "📰", keywords: ["news", "新聞"] },
      { char: "🧸", keywords: ["teddy", "クマ"] },
      { char: "🪀", keywords: ["yo-yo"] },
      { char: "🧩", keywords: ["puzzle", "パズル"] },
      { char: "♟️", keywords: ["chess"] },
      { char: "🎰", keywords: ["slot machine"] },
      { char: "🎳", keywords: ["bowling"] },
      { char: "🎱", keywords: ["billiards"] },
      { char: "🃏", keywords: ["joker"] },
      { char: "🀄", keywords: ["mahjong"] },
      { char: "🎴", keywords: ["flower cards"] },
      { char: "🚲", keywords: ["bicycle", "自転車"] },
      { char: "🏍️", keywords: ["motorbike"] },
      { char: "🚗", keywords: ["car", "車"] },
      { char: "🚢", keywords: ["ship", "船"] },
      { char: "🛸", keywords: ["ufo"] },
      { char: "🗽", keywords: ["statue of liberty"] },
      { char: "🗼", keywords: ["tokyo tower"] },
      { char: "🏰", keywords: ["castle", "城"] },
      { char: "⛩️", keywords: ["shrine", "神社"] },
      { char: "🎡", keywords: ["ferris wheel", "観覧車"] },
      { char: "🎢", keywords: ["roller coaster"] },
      { char: "🎠", keywords: ["carousel"] },
      { char: "🧲", keywords: ["magnet", "磁石"] },
      { char: "⚗️", keywords: ["alembic"] },
      { char: "🔬", keywords: ["microscope", "顕微鏡"] },
      { char: "🔭", keywords: ["telescope", "望遠鏡"] },
      { char: "📡", keywords: ["satellite"] },
    ],
  },
];

export type { EmojiEntry };

export const ALL_EMOJIS: EmojiEntry[] = CATEGORIES.flatMap((c) => c.emojis);

export default function EmojiPicker({
  onSelect,
  align = "left",
  open: controlledOpen,
  onClose,
}: {
  onSelect: (emoji: string) => void;
  align?: "left" | "right";
  /** 渡すと制御モード：内部の SmilePlus ボタンは出さず、パネルのみ描画する。
   *  コンポーザーは自分の 😀 ボタンで開閉する（D1: 二重ボタンの統合）。 */
  open?: boolean;
  onClose?: () => void;
}) {
  const isControlled = controlledOpen !== undefined;
  const [internalOpen, setInternalOpen] = useState(false);
  const open = isControlled ? !!controlledOpen : internalOpen;
  const close = () => {
    if (isControlled) onClose?.();
    else setInternalOpen(false);
  };
  const [tab, setTab] = useState<string>("recent");
  const [query, setQuery] = useState("");
  // B-55: 肌の色の選択（localStorage に保存。手・腕の絵文字に適用）。
  const [tone, setTone] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    return localStorage.getItem("xcord.emojiTone") || "";
  });
  const changeTone = (next: string) => {
    setTone(next);
    try { localStorage.setItem("xcord.emojiTone", next); } catch {}
  };
  const ref = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // GifPicker と同じ手法：アンカー（このラッパー）の rect を測って、パネルが
  // ビューポートからはみ出さない位置を決める。left-0 固定だとボタンが右寄りの
  // ときに右端をはみ出すし、bottom 固定だと画面上部では上端が切れるため、
  // 横はクランプ、縦は下に反転＋maxHeight を余白に合わせる。
  const [pos, setPos] = useState<{ left: number; width: number; maxHeight: number; below: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const anchor = panelRef.current?.parentElement;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(360, Math.floor(vw * 0.92));
      // 既定の横位置：align=right なら右端合わせ、それ以外は左端合わせ。
      // そこから左右 8px のマージンを残してクランプする。
      const naturalLeft = align === "right" ? rect.width - width : 0;
      const minLeft = 8 - rect.left;
      const maxLeft = vw - 8 - width - rect.left;
      const left = Math.max(minLeft, Math.min(naturalLeft, maxLeft));
      const above = rect.top - 16;
      const below = vh - rect.bottom - 16;
      const openBelow = below > above;
      const space = openBelow ? below : above;
      setPos({ left, width, maxHeight: Math.min(420, Math.max(96, space)), below: openBelow });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open, align]);

  const { data: serverEmojis } = useSWR("/api/emojis", fetcher);
  const recents = useRecentEmojis(40);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [isControlled, onClose]);

  // 開いた瞬間、最近使ったものが無ければ最初のカテゴリを既定タブにする
  useEffect(() => {
    if (open) {
      setTab(recents.length > 0 ? "recent" : CATEGORIES[0].id);
      setQuery("");
      setTimeout(() => searchRef.current?.focus(), 30);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (emoji: string) => {
    const toned = applySkinTone(emoji, tone);
    onSelect(toned);
    recordEmojiUse(toned);
    // D1: 選んだら即閉じる。フォーカス復帰は呼び出し側（insertAtCursor）が行う。
    close();
  };

  // 矢印キー操作：検索欄で ↓ を押すと最初の絵文字へ、絵文字上では
  // グリッド内を矢印で移動する（列数はグリッドの実スタイルから読む）。
  // Enter / Space はフォーカス中のボタンがネイティブで発火する。
  const handlePanelKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
    const panel = panelRef.current;
    if (!panel) return;
    const buttons = Array.from(panel.querySelectorAll<HTMLButtonElement>(".emoji-pick-btn"));
    if (buttons.length === 0) return;
    const active = document.activeElement as HTMLElement | null;
    const activeIndex = active ? buttons.indexOf(active as HTMLButtonElement) : -1;
    if (activeIndex < 0) {
      // 検索欄など絵文字ボタン以外にフォーカスがあるときは ↓ だけ受け付ける。
      if (e.key === "ArrowDown") {
        e.preventDefault();
        buttons[0].focus();
      }
      return;
    }
    const grid = buttons[activeIndex].closest("div");
    const cols = grid
      ? getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length || 1
      : 1;
    let next = activeIndex;
    if (e.key === "ArrowRight") next = Math.min(buttons.length - 1, activeIndex + 1);
    else if (e.key === "ArrowLeft") next = Math.max(0, activeIndex - 1);
    else if (e.key === "ArrowDown") next = Math.min(buttons.length - 1, activeIndex + cols);
    else if (e.key === "ArrowUp") next = Math.max(0, activeIndex - cols);
    if (next !== activeIndex) {
      e.preventDefault();
      buttons[next].focus();
    }
  };

  // 検索結果(絵文字 + サーバー絵文字を横断)
  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const uni = ALL_EMOJIS.filter(
      (e) =>
        e.char.includes(q) ||
        e.keywords.some((k) => k.toLowerCase().includes(q))
    );
    const custom = (serverEmojis || []).filter((e: any) =>
      e.name.toLowerCase().includes(q)
    );
    return { uni, custom };
  }, [query, serverEmojis]);

  const currentCategory = CATEGORIES.find((c) => c.id === tab);

  return (
    <div className="relative inline-flex" ref={ref}>
      {/* 制御モードでは呼び出し側のボタンだけを使う（二重ボタン解消）。
          非制御モード（リアクション等）は従来通り内蔵ボタンで開く。 */}
      {!isControlled && (
        <button
          type="button"
          onClick={() => setInternalOpen(!open)}
          className="text-muted hover:text-yellow-400 transition-colors press-scale"
          title="リアクションを追加"
          aria-label="絵文字を追加"
        >
          <SmilePlus size={18} />
        </button>
      )}

      {open && (
        <div
          ref={panelRef}
          onKeyDown={handlePanelKeyDown}
          className={`modal-panel absolute ${pos?.below ? "top-[calc(100%+8px)]" : "bottom-[calc(100%+8px)]"} bg-secondary border border-app rounded-xl shadow-2xl z-[80] w-[360px] max-w-[min(92vw,360px)] flex flex-col overflow-hidden`}
          style={pos ? { left: pos.left, width: pos.width, maxHeight: pos.maxHeight } : { maxHeight: 420 }}
        >
          {/* 検索バー */}
          <div className="p-2 border-b border-app flex items-center gap-2">
            <Search size={14} className="text-muted shrink-0" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="絵文字を検索"
              className="flex-1 bg-transparent outline-none text-sm text-primary placeholder:text-muted"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="text-muted hover:text-primary"
                aria-label="検索をクリア"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {/* カテゴリタブ(検索中は隠す) */}
          {!query && (
            <div className="flex items-center gap-0.5 px-2 py-1 border-b border-app overflow-x-auto no-scrollbar">
              <TabButton
                active={tab === "recent"}
                onClick={() => setTab("recent")}
                title="最近使用"
              >
                <Clock size={16} />
              </TabButton>
              {CATEGORIES.map((c) => (
                <TabButton
                  key={c.id}
                  active={tab === c.id}
                  onClick={() => setTab(c.id)}
                  title={c.label}
                >
                  <span className="text-base leading-none">{c.icon}</span>
                </TabButton>
              ))}
              {serverEmojis && serverEmojis.length > 0 && (
                <TabButton
                  active={tab === "server"}
                  onClick={() => setTab("server")}
                  title="サーバー絵文字"
                >
                  <span className="text-base leading-none">🏷️</span>
                </TabButton>
              )}
            </div>
          )}

          {/* 肌の色（スキントーン） */}
          <div className="flex items-center gap-1 px-2 py-1.5 border-b border-app overflow-x-auto no-scrollbar">
            <span className="text-[11px] text-muted shrink-0 mr-1">肌の色</span>
            {SKIN_TONES.map((t) => (
              <button
                key={t.id || "default"}
                type="button"
                onClick={() => changeTone(t.id)}
                title={t.label}
                aria-label={`肌の色：${t.label}`}
                aria-pressed={tone === t.id}
                className={`min-w-[28px] h-7 px-1 rounded-md flex items-center justify-center text-base leading-none transition-colors ${tone === t.id ? "accent-bg" : "hover:bg-tertiary"}`}
              >
                {t.sample}
              </button>
            ))}
          </div>

          {/* 本体 */}
          <div className="overflow-y-auto overscroll-contain p-2 flex-1 min-h-0">
            {searchResults ? (
              <>
                <SectionLabel>絵文字</SectionLabel>
                {searchResults.uni.length === 0 ? (
                  <div className="text-xs text-muted px-1 py-2">
                    「{query}」に一致する絵文字はありません
                  </div>
                ) : (
                  <EmojiGrid emojis={searchResults.uni.map((e) => applySkinTone(e.char, tone))} onPick={pick} />
                )}
                {searchResults.custom.length > 0 && (
                  <>
                    <SectionLabel>サーバー絵文字</SectionLabel>
                    <CustomEmojiGrid
                      list={searchResults.custom}
                      onPick={(name) => pick(`:${name}:`)}
                    />
                  </>
                )}
              </>
            ) : tab === "recent" ? (
              recents.length > 0 ? (
                <>
                  <SectionLabel>
                    <Clock size={11} className="inline mr-1 -mt-0.5" />
                    最近使用
                  </SectionLabel>
                  <EmojiGrid
                    emojis={recents.map((r) => r.emoji)}
                    onPick={pick}
                    renderCustom={(token) => {
                      // ":name:" 形式ならサーバー絵文字。imageUrl を引く。
                      if (!token.startsWith(":") || !token.endsWith(":")) return null;
                      const name = token.slice(1, -1);
                      const found = (serverEmojis || []).find((e: any) => e.name === name);
                      if (!found) return null;
                      // B1以前の任意ホスト絵文字は描画しない。
                      if (!isAllowedPostImageUrl(found.imageUrl)) return null;
                      return <img loading="lazy" src={optimizedImageUrl(found.imageUrl, 64)} className="w-7 h-7 object-contain" alt={name} />;
                    }}
                  />
                </>
              ) : (
                <div className="text-xs text-muted px-1 py-6 text-center">
                  絵文字を使うと、ここに履歴が表示されます
                </div>
              )
            ) : tab === "server" ? (
              <>
                <SectionLabel>サーバー絵文字</SectionLabel>
                {serverEmojis && serverEmojis.length > 0 ? (
                  <CustomEmojiGrid list={serverEmojis} onPick={(name) => pick(`:${name}:`)} />
                ) : (
                  <div className="text-xs text-muted px-1 py-2">
                    このサーバーにカスタム絵文字はありません
                  </div>
                )}
              </>
            ) : currentCategory ? (
              <>
                <SectionLabel>{currentCategory.label}</SectionLabel>
                <EmojiGrid
                  emojis={currentCategory.emojis.map((e) => applySkinTone(e.char, tone))}
                  onPick={pick}
                />
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

function TabButton({
  children,
  active,
  onClick,
  title,
}: {
  children: React.ReactNode;
  active: boolean;
  onClick: () => void;
  title: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      className={`min-w-[32px] h-8 px-2 rounded-md flex items-center justify-center transition-colors ${
        active ? "accent-bg text-white" : "text-muted hover:bg-tertiary hover:text-primary"
      }`}
    >
      {children}
    </button>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[10px] text-muted px-1 mb-1 mt-1 uppercase font-bold tracking-wider">
      {children}
    </div>
  );
}

function EmojiGrid({
  emojis,
  onPick,
  renderCustom,
}: {
  emojis: string[];
  onPick: (e: string) => void;
  renderCustom?: (token: string) => React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-8 gap-0.5">
      {emojis.map((e, i) => {
        const custom = renderCustom?.(e);
        return (
          <button
            key={`${e}-${i}`}
            type="button"
            onClick={() => onPick(e)}
            className="emoji-btn emoji-pick-btn text-2xl hover:bg-tertiary rounded p-1 transition-colors press-scale flex items-center justify-center aspect-square"
            title={e}
          >
            {custom || e}
          </button>
        );
      })}
    </div>
  );
}

function CustomEmojiGrid({
  list,
  onPick,
}: {
  list: any[];
  onPick: (name: string) => void;
}) {
  return (
    <div className="grid grid-cols-6 gap-1.5">
      {/* B1以前の任意ホスト絵文字は描画しない (API側でも落とすが二重に防ぐ)。 */}
      {list.filter((e: any) => isAllowedPostImageUrl(e.imageUrl)).map((e: any) => (
        <button
          key={e.id}
          type="button"
          onClick={() => onPick(e.name)}
          className="emoji-pick-btn hover:bg-tertiary rounded p-1 transition-colors press-scale"
          title={`${e.name} (${e.server?.name || "不明なサーバー"})`}
        >
          <span className="relative inline-block">
            <img loading="lazy" src={optimizedImageUrl(e.imageUrl, 96)} className="w-9 h-9 object-contain" alt={e.name} />
            {e.animated && (
              <span className="absolute -top-1 -right-1 text-[8px] font-bold bg-black/60 text-white rounded px-0.5">GIF</span>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}
