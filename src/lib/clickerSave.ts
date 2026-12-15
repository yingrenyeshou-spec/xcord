// クリッカーのセーブデータ (型・検証・読み書き・サーバー同期の競合解決)。
// ClickerGame.tsx から切り出した純粋ロジック (React に依存しない)。
// サーバー同期の契約:
//   - 保存先は GameProgress (game="clicker") の data (JSON)。新規カラム不要。
//   - 競合ルールは lastSeen (最終保存時刻) の比較: サーバー側が新しければ採用、
//     同値・古い・不正な場合はローカル維持 (同値はローカル勝ち)。
//   - v6 でないセーブは読まない (リニューアル前の記録は破棄する既存の挙動)。
import { resetClickerRecord } from "@/lib/gameStats";
import {
  ASCENSION_SHOP,
  CHALLENGES,
  CLICK_UPGRADES,
  COIN_SKINS,
  FACILITY_UPGRADES,
  GARDEN_PLOTS,
  GARDEN_PROD_CAP,
  GARDEN_SEEDS,
  GENERATORS,
  GEN_LEVEL_MAX,
  GLOBAL_UPGRADES,
  MILESTONES,
  PRESTIGE_SHOP,
  QUESTS,
  RESEARCH,
  SYNERGY_UPGRADES,
  TRANSCEND_MAX_TIER,
} from "@/lib/clickerContent";

export const SAVE_KEY = "xcord.clicker.save";
export const SAVE_VERSION = 6;
/** サーバーへの保存間隔 (30秒)。/api/account/progress の制限は 10回/分。 */
export const CLICKER_SERVER_SAVE_MS = 30_000;

/** プレイスタイル (型)。長所を伸ばし、短所も伸ばす。転生時のみ切り替え可。 */
export type ClickerStyle = "click" | "idle" | "event" | "balanced";

export type Save = {
  v: number;
  coins: number;
  totalClicks: number;
  /** 累計獲得 (転生しても残る) */
  totalEarned: number;
  /** 今回の転生での累計獲得 (転生・覚醒ポイント計算用・転生でリセット) */
  totalEarnedRun: number;
  gens: Record<string, number>;
  /** 施設レベル (v4): 施設ごとの Lv. (0〜10)。転生・覚醒でリセットされる。 */
  genLevels: Record<string, number>;
  /** 選んでいるコインスキンの id (v4)。見た目のみ。 */
  coinSkin: string;
  /** プレイスタイル (v5 追加・転生時のみ変更可)。 */
  style: ClickerStyle;
  /** 研究ツリーの取得状況 (v5・1 = 取得済み)。永続で、転生・覚醒でも消えない。 */
  research: Record<string, number>;
  clickUps: Record<string, number>;
  /** 施設専用強化 (0/1) */
  genUps: Record<string, number>;
  /** 相乗強化 (0/1) */
  synergyUps: Record<string, number>;
  /** 全体強化 (0/1) */
  globalUps: Record<string, number>;
  /** 転生ショップのレベル */
  prestigeShop: Record<string, number>;
  /** 達成済みマイルストーン id */
  milestones: string[];
  /** 達成済み挑戦 id */
  challenges: string[];
  prestiges: number;
  prestigePoints: number;
  ascensions: number;
  ascensionPoints: number;
  /** 超越ティア (0 = 第一の世界。次のレベルへ進むと +1)。 */
  tier: number;
  /** このティアに到達した時刻 (epoch ms)。競合解決で使う。
   * 旧セーブ (本項目なし) は 0 = 不明として読む。 */
  tierReachedAt: number;
  /** 覚醒ショップのレベル */
  ascensionShop: Record<string, number>;
  /** デイリーボーナス: 最後に受け取った日 (toDateString) */
  lastDaily: string;
  dailyStreak: number;
  goldenClicked: number;
  frenzies: number;
  clickStorms: number;
  buildingFrenzies: number;
  crits: number;
  bestCombo: number;
  bestPerSecond: number;
  bestClickPower: number;
  /** 達成済みクエスト id (v6・順番に1つずつ進む。転生・覚醒でも引き継がれる) */
  quests: string[];
  /** 庭園の区画 (v6・null = 空き。転生・覚醒でリセットされる) */
  gardenPlots: ({ seed: string; plantedAt: number } | null)[];
  /** 力の種の永続生産ボーナス (v6・最大 +50%。転生・覚醒でも引き継がれる) */
  gardenProdBonus: number;
  /** 新しい金のボーナスの獲得回数 (v6) */
  jackpots: number;
  goldRushes: number;
  luckyCoins: number;
  /** メガラッキー・コンボブーストの獲得回数 (v6) */
  megaLuckies: number;
  comboBoosts: number;
  /** スキル型ゴールデンのジャスト回数 (v5 追加)。 */
  perfectGoldens: number;
  /** 勝負の戦績 (v5 追加・転生・覚醒でも引き継がれる)。 */
  wagersPlayed: number;
  wagersWon: number;
  playSeconds: number;
  lastSeen: number;
};

export function emptySave(): Save {
  return {
    v: SAVE_VERSION,
    coins: 0,
    totalClicks: 0,
    totalEarned: 0,
    totalEarnedRun: 0,
    gens: {},
    genLevels: {},
    coinSkin: "gold",
    style: "balanced",
    research: {},
    clickUps: {},
    genUps: {},
    synergyUps: {},
    globalUps: {},
    prestigeShop: {},
    milestones: [],
    challenges: [],
    prestiges: 0,
    prestigePoints: 0,
    ascensions: 0,
    ascensionPoints: 0,
    tier: 0,
    tierReachedAt: Date.now(),
    ascensionShop: {},
    lastDaily: "",
    dailyStreak: 0,
    goldenClicked: 0,
    frenzies: 0,
    clickStorms: 0,
    buildingFrenzies: 0,
    crits: 0,
    bestCombo: 0,
    bestPerSecond: 0,
    bestClickPower: 0,
    quests: [],
    gardenPlots: Array(GARDEN_PLOTS).fill(null),
    gardenProdBonus: 0,
    jackpots: 0,
    goldRushes: 0,
    luckyCoins: 0,
    megaLuckies: 0,
    comboBoosts: 0,
    perfectGoldens: 0,
    wagersPlayed: 0,
    wagersWon: 0,
    playSeconds: 0,
    lastSeen: Date.now(),
  };
}

function num(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback;
}

/** 破損・改ざんされたセーブでも落ちないよう 1 項目ずつ検証して復元する。
 * v6 でないセーブ (v5 以前) は読まない。無効な場合は null を返す
 * (副作用なし。旧バージョンの破棄に伴う gameStats の消去は loadClickerSave 側で行う)。 */
export function parseClickerSave(data: unknown): Save | null {
  if (!data || typeof data !== "object") return null;
  const p = data as Partial<Save>;
  if (p.v !== SAVE_VERSION) return null;
  const base = emptySave();
  if (p.genLevels && typeof p.genLevels === "object") {
    for (const g of GENERATORS) {
      const n = (p.genLevels as Record<string, unknown>)[g.id];
      if (typeof n === "number" && Number.isFinite(n) && n > 0) base.genLevels[g.id] = Math.min(GEN_LEVEL_MAX, Math.floor(n));
    }
  }
  base.coinSkin =
    typeof p.coinSkin === "string" && COIN_SKINS.some((s) => s.id === p.coinSkin) ? p.coinSkin : "gold";
  base.style =
    p.style === "click" || p.style === "idle" || p.style === "event" || p.style === "balanced" ? p.style : "balanced";
  if (p.research && typeof p.research === "object") {
    for (const r of RESEARCH) {
      if ((p.research as Record<string, unknown>)[r.id] === 1) base.research[r.id] = 1;
    }
  }
  // v7 以降の終盤施設・マイルストーン (最大 1e60) をリロード後も購入できるよう、
  // 表示単位の上限とは独立した十分大きな安全上限を使う。
  base.coins = Math.min(num(p.coins), 1e100);
  base.totalClicks = Math.floor(num(p.totalClicks));
  base.totalEarned = num(p.totalEarned);
  // v1 セーブには無い項目: 今までの累計獲得をそのまま引き継ぎ、
  // 長く遊んでいた人でもすぐ転生できるようにする。
  base.totalEarnedRun = num(p.totalEarnedRun, base.totalEarned);
  base.prestiges = Math.floor(num(p.prestiges));
  // 旧デフォルト「連打型」は選んだものではない（型は転生時にしか選べない）ため、
  // 転生したことがないセーブの「連打型」は初期値としてバランス型へ移行する。
  if (base.style === "click" && base.prestiges === 0) base.style = "balanced";
  base.prestigePoints = Math.floor(num(p.prestigePoints));
  base.ascensions = Math.floor(num(p.ascensions));
  base.ascensionPoints = Math.floor(num(p.ascensionPoints));
  // 旧セーブ (ティアなし) は 0 = 第一の世界として読む。SAVE_VERSION は上げない。
  base.tier = Math.min(TRANSCEND_MAX_TIER, Math.floor(num(p.tier)));
  // 旧セーブ (到達時刻なし) は 0 = 不明として読む。競合解決では 0 同士の場合
  // ティアが大きい方を採用する (下記 pickClickerSave)。
  base.tierReachedAt = num(p.tierReachedAt);
  base.goldenClicked = Math.floor(num(p.goldenClicked));
  base.frenzies = Math.floor(num(p.frenzies));
  base.clickStorms = Math.floor(num(p.clickStorms));
  base.buildingFrenzies = Math.floor(num(p.buildingFrenzies));
  base.crits = Math.floor(num(p.crits));
  base.bestCombo = Math.floor(num(p.bestCombo));
  base.bestPerSecond = num(p.bestPerSecond);
  base.bestClickPower = num(p.bestClickPower);
  base.playSeconds = Math.min(num(p.playSeconds), 1e9);
  base.lastSeen = num(p.lastSeen, Date.now());
  base.lastDaily = typeof p.lastDaily === "string" ? p.lastDaily : "";
  base.dailyStreak = Math.floor(num(p.dailyStreak));
  if (p.gens && typeof p.gens === "object") {
    for (const g of GENERATORS) {
      const n = (p.gens as Record<string, unknown>)[g.id];
      if (typeof n === "number" && Number.isFinite(n) && n > 0) base.gens[g.id] = Math.min(1_000_000, Math.floor(n));
    }
  }
  if (p.clickUps && typeof p.clickUps === "object") {
    for (const u of CLICK_UPGRADES) {
      const n = (p.clickUps as Record<string, unknown>)[u.id];
      if (typeof n === "number" && Number.isFinite(n) && n > 0) base.clickUps[u.id] = Math.min(1_000, Math.floor(n));
    }
  }
  if (p.genUps && typeof p.genUps === "object") {
    for (const u of FACILITY_UPGRADES) {
      if ((p.genUps as Record<string, unknown>)[u.id] === 1) base.genUps[u.id] = 1;
    }
  }
  if (p.synergyUps && typeof p.synergyUps === "object") {
    for (const u of SYNERGY_UPGRADES) {
      if ((p.synergyUps as Record<string, unknown>)[u.id] === 1) base.synergyUps[u.id] = 1;
    }
  }
  if (p.globalUps && typeof p.globalUps === "object") {
    for (const u of GLOBAL_UPGRADES) {
      if ((p.globalUps as Record<string, unknown>)[u.id] === 1) base.globalUps[u.id] = 1;
    }
  }
  if (p.prestigeShop && typeof p.prestigeShop === "object") {
    for (const item of PRESTIGE_SHOP) {
      const n = (p.prestigeShop as Record<string, unknown>)[item.id];
      if (typeof n === "number" && Number.isFinite(n) && n > 0) {
        base.prestigeShop[item.id] = Math.min(item.maxLevel, Math.floor(n));
      }
    }
  }
  if (p.ascensionShop && typeof p.ascensionShop === "object") {
    for (const item of ASCENSION_SHOP) {
      const n = (p.ascensionShop as Record<string, unknown>)[item.id];
      if (typeof n === "number" && Number.isFinite(n) && n > 0) {
        base.ascensionShop[item.id] = Math.min(item.maxLevel, Math.floor(n));
      }
    }
  }
  if (Array.isArray(p.milestones)) {
    const valid = new Set(MILESTONES.map((m) => m.id));
    base.milestones = p.milestones.filter((id): id is string => typeof id === "string" && valid.has(id));
  }
  if (Array.isArray(p.challenges)) {
    const valid = new Set(CHALLENGES.map((c) => c.id));
    base.challenges = p.challenges.filter((id): id is string => typeof id === "string" && valid.has(id));
  }
  if (Array.isArray(p.quests)) {
    const valid = new Set(QUESTS.map((q) => q.id));
    base.quests = p.quests.filter((id): id is string => typeof id === "string" && valid.has(id));
  }
  if (Array.isArray(p.gardenPlots)) {
    const validSeeds = new Set(GARDEN_SEEDS.map((s) => s.id));
    base.gardenPlots = Array.from({ length: GARDEN_PLOTS }, (_, i) => {
      const pl = p.gardenPlots![i];
      if (!pl || typeof pl !== "object") return null;
      const seed = (pl as { seed?: unknown }).seed;
      const plantedAt = (pl as { plantedAt?: unknown }).plantedAt;
      if (typeof seed !== "string" || !validSeeds.has(seed)) return null;
      if (typeof plantedAt !== "number" || !Number.isFinite(plantedAt) || plantedAt < 0) return null;
      return { seed, plantedAt };
    });
  }
  base.gardenProdBonus = Math.min(num(p.gardenProdBonus), GARDEN_PROD_CAP);
  base.jackpots = Math.floor(num(p.jackpots));
  base.goldRushes = Math.floor(num(p.goldRushes));
  base.luckyCoins = Math.floor(num(p.luckyCoins));
  base.megaLuckies = Math.floor(num(p.megaLuckies));
  base.comboBoosts = Math.floor(num(p.comboBoosts));
  base.perfectGoldens = Math.floor(num(p.perfectGoldens));
  base.wagersPlayed = Math.floor(num(p.wagersPlayed));
  base.wagersWon = Math.floor(num(p.wagersWon));
  return base;
}

/** ローカルのセーブを読む。v6 リニューアル: バージョンが v6 でないセーブ (v5 以前) は
 * 破棄して最初から始める。旧記録はローカルの gameStats のクリッカー累計も一緒に消す
 * (サーバー DB は触らない)。 */
export function loadClickerSave(): Save {
  const base = emptySave();
  if (typeof window === "undefined") return base;
  try {
    const raw = window.localStorage.getItem(SAVE_KEY);
    if (!raw) return base;
    const p = JSON.parse(raw) as Partial<Save>;
    if (!p || typeof p !== "object") return base;
    if (p.v !== SAVE_VERSION) {
      resetClickerRecord();
      return base;
    }
    return parseClickerSave(p) ?? base;
  } catch {
    return base;
  }
}

export function saveClickerSave(s: Save): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SAVE_KEY, JSON.stringify({ ...s, v: SAVE_VERSION, lastSeen: Date.now() }));
  } catch {
    /* 保存できなくても遊べる */
  }
}

/** 超越直前のセーブを 1 世代だけ別キーに残す (ティア消失時の復旧手段)。
 * 超越するたびに上書きされる。復旧は手動 (親が localStorage から読むか、
 * 将来の復旧 UI で使う)。 */
export const PRE_TRANSCEND_KEY = `${SAVE_KEY}.pre-transcend`;

export function saveTranscendBackup(s: Save): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PRE_TRANSCEND_KEY, JSON.stringify({ ...s, v: SAVE_VERSION, lastSeen: Date.now() }));
  } catch {
    /* 保存できなくても超越自体は止めない */
  }
}

/** 超越直前のバックアップを読む。無ければ null。 */
export function loadTranscendBackup(): Save | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PRE_TRANSCEND_KEY);
    if (!raw) return null;
    return parseClickerSave(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** 有効な v6 のローカルセーブが存在するかどうか。
 * キーが無い・破損・v6 でない場合は false (サーバー側があればそちらを採用してよい)。 */
export function hasValidClickerSave(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.localStorage.getItem(SAVE_KEY);
    if (!raw) return false;
    return parseClickerSave(JSON.parse(raw)) !== null;
  } catch {
    return false;
  }
}

/** サーバー側の進捗とローカルの競合解決。
 * サーバー側が有効な v6 セーブで、lastSeen がローカルより新しい場合のみ
 * サーバーのセーブを返す (採用する)。それ以外は null (ローカル維持)。
 * 同値の場合はローカル勝ち (同じ端末で保存した直後の読み直しで上書きしないため)。
 * 有効なローカルセーブが無い場合 (localValid=false: 初回・別端末・v6 でない旧セーブ) は
 * サーバー側が有効なら無条件で採用する (空セーブの lastSeen=現在時刻が
 * サーバーより新しく見えて復元を妨げないようにするため)。
 * ただしティアが違う場合は lastSeen だけでは決めない。ティアは単調に増える値
 * (リセットを除く) なのに、lastSeen だけだと超越後に別端末でティア 0 のまま
 * 遊んだセーブの方が新しく見えて、ティア 1 を上書きで消してしまう。
 * ティアが違う場合は「そのティアに到達した時刻 (tierReachedAt)」が新しい方を
 * 採用する。リセットはティア 0 への到達時刻を現在時刻にするため、古い
 * ティア 1 より新しくなり、リセットが勝つ (古い進捗の復活を防ぐ)。
 * 到達時刻が同じ場合 (旧セーブで両方 0 など) はティアが大きい方を採用する。
 * 2台の端末の時計が大きくずれていると新しい方が負ける場合がある (既知の制限)。 */
export function pickClickerSave(local: Save, serverData: unknown, localValid = true): Save | null {
  const server = parseClickerSave(serverData);
  if (!server) return null;
  if (!localValid) return server;
  if (server.tier !== local.tier) {
    if (server.tierReachedAt !== local.tierReachedAt) {
      return server.tierReachedAt > local.tierReachedAt ? server : null;
    }
    return server.tier > local.tier ? server : null;
  }
  if (server.lastSeen > local.lastSeen) return server;
  return null;
}
