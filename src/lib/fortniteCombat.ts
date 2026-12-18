// フォートナイト（3Dバトルロイヤル）の戦闘ロジック：武器・ダメージ・回復。
// three には依存しない純粋ロジックのみ。型とシグネチャは fortniteTypes.ts の契約通り。
// 武器の数値は本家（チャプター1頃のアサルトライフル／ポンプショットガン／
// タクティカルSMG／ボルトアクションスナイパー／ピストル）に近いもの。
// damage はショットガンでは「1ペレットあたり」の値（契約の注記通り）。
// 例：ポンプ（コモン）は合計 90 = 11.25 × 8ペレット。
// spread（散らばり）は全武器とも設計値（本家Wikiに数値なし。2026-12-18確認）。
// 反動も設計値で、エンジン側 RECOIL_KICK_BY_KIND に記録済み。
// 2026-12-18 武器スペック是正（Fortnite Wiki裏取り）：
// スカー=AR上位レア（35/36・リロード2.38/2.25）、ポンプHS倍率2.0、
// タクティカルSG 連射1.5・装弾8・フルオート、ボルトSR連射0.75、
// セミオートSR 101/100/105・連射1.2・HS2.5（v33.00表。エピック100<レア101は
// 低/高ティア別系統のため表通り）、ヘビーAR装弾25。

import type {
  AmmoType,
  FighterState,
  HealDef,
  HealKind,
  SoundName,
  WeaponDef,
  WeaponInst,
} from "./fortniteTypes";

export const WEAPONS: WeaponDef[] = [
  // ---- アサルトライフル（medium弾） ----
  {
    id: "ar-common",
    name: "アサルトライフル",
    kind: "ar",
    rarity: "common",
    damage: 30,
    headshotMult: 1.5,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.75,
    range: 50,
    spread: 0.02,
    falloff: { points: [[50, 1], [75, 0.8], [95, 0.66]] },
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 900,
  },
  {
    id: "ar-uncommon",
    name: "アサルトライフル",
    kind: "ar",
    rarity: "uncommon",
    damage: 31,
    headshotMult: 1.5,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.63,
    range: 50,
    spread: 0.019,
    falloff: { points: [[50, 1], [75, 0.8], [95, 0.66]] },
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 920,
  },
  {
    id: "ar-rare",
    name: "アサルトライフル",
    kind: "ar",
    rarity: "rare",
    damage: 33,
    headshotMult: 1.5,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.5,
    range: 50,
    spread: 0.018,
    falloff: { points: [[50, 1], [75, 0.8], [95, 0.66]] },
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 950,
  },
  {
    id: "ar-epic",
    name: "アサルトライフル",
    kind: "ar",
    rarity: "epic",
    damage: 35,
    headshotMult: 1.5,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.38,
    range: 50,
    spread: 0.016,
    falloff: { points: [[50, 1], [75, 0.8], [95, 0.66]] },
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 980,
  },
  {
    id: "ar-legendary",
    name: "アサルトライフル",
    kind: "ar",
    rarity: "legendary",
    damage: 36,
    headshotMult: 1.5,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.25,
    range: 50,
    spread: 0.015,
    falloff: { points: [[50, 1], [75, 0.8], [95, 0.66]] },
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 1000,
  },
  // ---- ショットガン（shells弾。damage は1ペレットあたり） ----
  {
    id: "shotgun-common",
    name: "ポンプショットガン",
    kind: "shotgun",
    rarity: "common",
    damage: 9, // 合計 90（9 × 10ペレット）。最低3ペレット分（27）はエンジン側で保証
    headshotMult: 2.0,
    fireRate: 0.7,
    magSize: 5,
    reloadTime: 5.08, // 全弾リロード時の合計（表示用）。実際は1発ずつ reloadPerShell
    reloadPerShell: 1.016, // 1発あたり約1.016秒 ×5発 = 約5.08秒（本家コモン）
    range: 7,
    spread: 0.09,
    falloff: { points: [[7, 1], [10, 0.78], [15, 0.49], [31, 0]] },
    structureDamage: 4.3, // 対建築 43（4.3 × 10ペレット）
    auto: false,
    ammoType: "shells",
    pellets: 10,
    bulletSpeed: 500,
  },
  {
    id: "shotgun-uncommon",
    name: "ポンプショットガン",
    kind: "shotgun",
    rarity: "uncommon",
    damage: 9.5, // 合計 95（9.5 × 10ペレット）
    headshotMult: 2.0,
    fireRate: 0.7,
    magSize: 5,
    reloadTime: 4.84, // 全弾リロード時の合計（表示用）。実際は1発ずつ reloadPerShell
    reloadPerShell: 0.968, // 1発あたり0.968秒 ×5発 = 4.84秒（本家アンコモン）
    range: 7,
    spread: 0.088,
    falloff: { points: [[7, 1], [10, 0.78], [15, 0.49], [31, 0]] },
    structureDamage: 4.5, // 対建築 45（4.5 × 10ペレット。1102 #2：本家OG アンコモン45）
    auto: false,
    ammoType: "shells",
    pellets: 10,
    bulletSpeed: 510,
  },
  {
    id: "shotgun-rare",
    name: "ポンプショットガン",
    kind: "shotgun",
    rarity: "rare",
    damage: 10, // 合計 100（10 × 10ペレット）
    headshotMult: 2.0,
    fireRate: 0.7,
    magSize: 5,
    reloadTime: 4.62, // 全弾リロード時の合計（表示用）。実際は1発ずつ reloadPerShell
    reloadPerShell: 0.924, // 1発あたり0.924秒 ×5発 = 4.62秒（本家レア）
    range: 7,
    spread: 0.085,
    falloff: { points: [[7, 1], [10, 0.78], [15, 0.49], [31, 0]] },
    structureDamage: 4.8, // 対建築 48（4.8 × 10ペレット。1102 #2：本家OG レア48）
    auto: false,
    ammoType: "shells",
    pellets: 10,
    bulletSpeed: 520,
  },
  {
    id: "shotgun-epic",
    name: "ポンプショットガン",
    kind: "shotgun",
    rarity: "epic",
    damage: 10.5, // 合計 105（10.5 × 10ペレット）
    headshotMult: 2.0,
    fireRate: 0.7,
    magSize: 5,
    reloadTime: 4.4, // 全弾リロード時の合計（表示用）。実際は1発ずつ reloadPerShell
    reloadPerShell: 0.88, // 1発あたり0.88秒 ×5発 = 4.4秒（本家エピック）
    range: 7,
    spread: 0.082,
    falloff: { points: [[7, 1], [10, 0.78], [15, 0.49], [31, 0]] },
    structureDamage: 5.0, // 対建築 50（5.0 × 10ペレット。1102 #2：本家OG エピック50）
    auto: false,
    ammoType: "shells",
    pellets: 10,
    bulletSpeed: 540,
  },
  {
    id: "shotgun-legendary",
    name: "ポンプショットガン",
    kind: "shotgun",
    rarity: "legendary",
    damage: 11, // 合計 110（11 × 10ペレット）
    headshotMult: 2.0,
    fireRate: 0.7,
    magSize: 5,
    reloadTime: 4.18, // 全弾リロード時の合計（表示用）。実際は1発ずつ reloadPerShell
    reloadPerShell: 0.836, // 1発あたり0.836秒 ×5発 = 4.18秒（本家レジェンド）
    range: 7,
    spread: 0.08,
    falloff: { points: [[7, 1], [10, 0.78], [15, 0.49], [31, 0]] },
    structureDamage: 5.3, // 対建築 53（5.3 × 10ペレット。1102 #2：本家OG レジェンド53）
    auto: false,
    ammoType: "shells",
    pellets: 10,
    bulletSpeed: 550,
  },
  // ---- SMG（light弾。1102 #1：本家は Light Bullets。
  // 数値は Chapter 1 タクティカルSMG（Fortnite Wiki「Tactical Submachine Gun」）：
  // ダメージ18/19/20/21・装弾数25・連射9.0・リロード2.21/2.1/2.0/1.89。
  // 旧値は通常SMG寄り（19/20/21/22・30/32・10/10.5）だったため全て修正。
  // headshotMult は据え置き（2.0）：Wiki Ch1表は1.75x、OG現行表は2xで
  // 時代により異なり、調査ファイルの付記も言及していないため別途判断とする。 ----
  {
    id: "smg-uncommon",
    name: "タクティカルSMG",
    kind: "smg",
    rarity: "uncommon",
    damage: 18,
    headshotMult: 2.0,
    fireRate: 9,
    magSize: 25,
    reloadTime: 2.21,
    range: 35,
    spread: 0.035,
    falloff: { points: [[24, 1], [35, 0.8], [50, 0.65]] }, // 1102 #2：v3.4（24m開始・35mで80%・50mで65%下限）
    auto: true,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 800,
  },
  {
    id: "smg-rare",
    name: "タクティカルSMG",
    kind: "smg",
    rarity: "rare",
    damage: 19,
    headshotMult: 2.0,
    fireRate: 9,
    magSize: 25,
    reloadTime: 2.1,
    range: 35,
    spread: 0.032,
    falloff: { points: [[24, 1], [35, 0.8], [50, 0.65]] }, // 1102 #2：v3.4（24m開始・35mで80%・50mで65%下限）
    auto: true,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 825,
  },
  {
    id: "smg-epic",
    name: "タクティカルSMG",
    kind: "smg",
    rarity: "epic",
    damage: 20,
    headshotMult: 2.0,
    fireRate: 9,
    magSize: 25,
    reloadTime: 2.0,
    range: 40,
    spread: 0.03,
    falloff: { points: [[24, 1], [35, 0.8], [50, 0.65]] }, // 1102 #2：v3.4（24m開始・35mで80%・50mで65%下限）
    auto: true,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 850,
  },
  {
    id: "smg-legendary",
    name: "タクティカルSMG",
    kind: "smg",
    rarity: "legendary",
    damage: 21,
    headshotMult: 2.0,
    fireRate: 9,
    magSize: 25,
    reloadTime: 1.89,
    range: 40,
    spread: 0.028,
    falloff: { points: [[24, 1], [35, 0.8], [50, 0.65]] }, // 1102 #2：v3.4（24m開始・35mで80%・50mで65%下限）
    auto: true,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 875,
  },
  // ---- スナイパー（heavy弾。距離減衰なし） ----
  {
    id: "sniper-rare",
    name: "ボルトアクションスナイパー",
    kind: "sniper",
    rarity: "rare",
    damage: 105,
    headshotMult: 2.5,
    fireRate: 0.75,
    magSize: 1,
    reloadTime: 3.0,
    range: 200,
    spread: 0.06, // 設計値：腰だめでは極めて不正確（本家仕様）。ADS中はエンジン側で拡散0にする
    auto: false,
    ammoType: "heavy",
    pellets: 1,
    bulletSpeed: 450, // プロジェクタイル化：弾速450m/s（Fortnite Wiki「Bolt-Action Sniper Rifle」）
    scoped: true, // 0702 #5/#6：スコープ付き（ADS でスコープズーム＋スコープ感度）
    gravityScale: 0.12, // 重力スケール0.12（同出典）。遠距離では弾が落ちる
  },
  {
    id: "sniper-epic",
    name: "ボルトアクションスナイパー",
    kind: "sniper",
    rarity: "epic",
    damage: 110,
    headshotMult: 2.5,
    fireRate: 0.75,
    magSize: 1,
    reloadTime: 2.85,
    range: 220,
    spread: 0.06, // 設計値：腰だめでは極めて不正確（本家仕様）。ADS中はエンジン側で拡散0にする
    auto: false,
    ammoType: "heavy",
    pellets: 1,
    bulletSpeed: 450,
    scoped: true, // 0702 #5/#6：スコープ付き（ADS でスコープズーム＋スコープ感度）
    gravityScale: 0.12,
  },
  {
    id: "sniper-legendary",
    name: "ボルトアクションスナイパー",
    kind: "sniper",
    rarity: "legendary",
    damage: 116,
    headshotMult: 2.5,
    fireRate: 0.75,
    magSize: 1,
    reloadTime: 2.7,
    range: 250,
    spread: 0.06, // 設計値：腰だめでは極めて不正確（本家仕様）。ADS中はエンジン側で拡散0にする
    auto: false,
    ammoType: "heavy",
    pellets: 1,
    bulletSpeed: 450,
    scoped: true, // 0702 #5/#6：スコープ付き（ADS でスコープズーム＋スコープ感度）
    gravityScale: 0.12,
  },
  // ---- ピストル（light弾） ----
  {
    id: "pistol-common",
    name: "ピストル",
    kind: "pistol",
    rarity: "common",
    damage: 24,
    headshotMult: 2.0,
    fireRate: 6.75,
    magSize: 16,
    reloadTime: 1.54,
    range: 40,
    spread: 0.015,
    falloff: { points: [[28, 1], [47.5, 0.85], [70, 0.75], [250, 0.65]] }, // 1102 #3：v3.4（28m開始・47.5mで85%・70mで75%・250mで65%下限）
    auto: false,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 700,
  },
  {
    id: "pistol-uncommon",
    name: "ピストル",
    kind: "pistol",
    rarity: "uncommon",
    damage: 25,
    headshotMult: 2.0,
    fireRate: 6.75,
    magSize: 16,
    reloadTime: 1.47,
    range: 40,
    spread: 0.014,
    falloff: { points: [[28, 1], [47.5, 0.85], [70, 0.75], [250, 0.65]] }, // 1102 #3：v3.4（28m開始・47.5mで85%・70mで75%・250mで65%下限）
    auto: false,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 720,
  },
  {
    id: "pistol-rare",
    name: "ピストル",
    kind: "pistol",
    rarity: "rare",
    damage: 26,
    headshotMult: 2.0,
    fireRate: 6.75,
    magSize: 16,
    reloadTime: 1.4,
    range: 40,
    spread: 0.013,
    falloff: { points: [[28, 1], [47.5, 0.85], [70, 0.75], [250, 0.65]] }, // 1102 #3：v3.4（28m開始・47.5mで85%・70mで75%・250mで65%下限）
    auto: false,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 740,
  },
  {
    id: "pistol-epic",
    name: "ピストル",
    kind: "pistol",
    rarity: "epic",
    damage: 28,
    headshotMult: 2.0,
    fireRate: 6.75,
    magSize: 16,
    reloadTime: 1.33,
    range: 40,
    spread: 0.012,
    falloff: { points: [[28, 1], [47.5, 0.85], [70, 0.75], [250, 0.65]] }, // 1102 #3：v3.4（28m開始・47.5mで85%・70mで75%・250mで65%下限）
    auto: false,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 760,
  },
  {
    id: "pistol-legendary",
    name: "ピストル",
    kind: "pistol",
    rarity: "legendary",
    damage: 29,
    headshotMult: 2.0,
    fireRate: 6.75,
    magSize: 16,
    reloadTime: 1.26,
    range: 40,
    spread: 0.011,
    falloff: { points: [[28, 1], [47.5, 0.85], [70, 0.75], [250, 0.65]] }, // 1102 #3：v3.4（28m開始・47.5mで85%・70mで75%・250mで65%下限）
    auto: false,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 780,
  },
  // ---- 追加武器（既存の武器種 kind を使うため描画・ボット・ルートはそのまま動く）。
  // id は「<武器種>-<名前>-<レア度>」。先頭が武器種（fortniteBots.weaponKindOf が前提）。 ----
  {
    id: "ar-heavy-rare",
    name: "ヘビーアサルトライフル",
    kind: "ar",
    rarity: "rare",
    damage: 39,
    headshotMult: 1.5,
    fireRate: 4,
    magSize: 25,
    reloadTime: 2.9,
    range: 55,
    spread: 0.019,
    falloff: { points: [[55, 1], [80, 0.8], [100, 0.66]] },
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 900,
  },
  {
    id: "ar-heavy-epic",
    name: "ヘビーアサルトライフル",
    kind: "ar",
    rarity: "epic",
    damage: 41,
    headshotMult: 1.5,
    fireRate: 4,
    magSize: 25,
    reloadTime: 2.75,
    range: 55,
    spread: 0.017,
    falloff: { points: [[55, 1], [80, 0.8], [100, 0.66]] },
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 900,
  },
  {
    id: "ar-heavy-legendary",
    name: "ヘビーアサルトライフル",
    kind: "ar",
    rarity: "legendary",
    damage: 42,
    headshotMult: 1.5,
    fireRate: 4,
    magSize: 25,
    reloadTime: 2.6,
    range: 55,
    spread: 0.016,
    falloff: { points: [[55, 1], [80, 0.8], [100, 0.66]] },
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 900,
  },
  {
    id: "ar-scar-epic",
    name: "スカーライフル",
    kind: "ar",
    rarity: "epic",
    damage: 35,
    headshotMult: 1.5,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.38,
    range: 60,
    spread: 0.014,
    falloff: { points: [[60, 1], [85, 0.8], [105, 0.66]] },
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 1000,
  },
  {
    id: "ar-scar-legendary",
    name: "スカーライフル",
    kind: "ar",
    rarity: "legendary",
    damage: 36,
    headshotMult: 1.5,
    fireRate: 5.5,
    magSize: 30,
    reloadTime: 2.25,
    range: 60,
    spread: 0.013,
    falloff: { points: [[60, 1], [85, 0.8], [105, 0.66]] },
    auto: true,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 1000,
  },
  {
    id: "smg-compact-common",
    name: "コンパクトSMG",
    kind: "smg",
    rarity: "common",
    damage: 16,
    headshotMult: 2.0,
    fireRate: 11,
    magSize: 32,
    reloadTime: 2.3,
    range: 30,
    spread: 0.04,
    falloff: { points: [[20, 1], [32, 0.8], [45, 0.62]] },
    auto: true,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 780,
  },
  {
    id: "smg-compact-uncommon",
    name: "コンパクトSMG",
    kind: "smg",
    rarity: "uncommon",
    damage: 17,
    headshotMult: 2.0,
    fireRate: 11,
    magSize: 32,
    reloadTime: 2.2,
    range: 30,
    spread: 0.04,
    falloff: { points: [[20, 1], [32, 0.8], [45, 0.62]] },
    auto: true,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 780,
  },
  {
    id: "smg-compact-rare",
    name: "コンパクトSMG",
    kind: "smg",
    rarity: "rare",
    damage: 18,
    headshotMult: 2.0,
    fireRate: 11,
    magSize: 32,
    reloadTime: 2.1,
    range: 30,
    spread: 0.04,
    falloff: { points: [[20, 1], [32, 0.8], [45, 0.62]] },
    auto: true,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 780,
  },
  {
    id: "shotgun-tactical-uncommon",
    name: "タクティカルショットガン",
    kind: "shotgun",
    rarity: "uncommon",
    damage: 7,
    headshotMult: 1.5,
    fireRate: 1.5,
    magSize: 8,
    reloadTime: 4.1,
    range: 18,
    spread: 0.06,
    reloadPerShell: 0.6,
    falloff: { points: [[6, 1], [10, 0.75], [16, 0.4], [28, 0]] },
    structureDamage: 3.5,
    auto: true,
    ammoType: "shells",
    pellets: 10,
    bulletSpeed: 500,
  },
  {
    id: "shotgun-tactical-rare",
    name: "タクティカルショットガン",
    kind: "shotgun",
    rarity: "rare",
    damage: 7.5,
    headshotMult: 1.5,
    fireRate: 1.5,
    magSize: 8,
    reloadTime: 3.9,
    range: 18,
    spread: 0.06,
    reloadPerShell: 0.6,
    falloff: { points: [[6, 1], [10, 0.75], [16, 0.4], [28, 0]] },
    structureDamage: 3.5,
    auto: true,
    ammoType: "shells",
    pellets: 10,
    bulletSpeed: 500,
  },
  {
    id: "shotgun-tactical-epic",
    name: "タクティカルショットガン",
    kind: "shotgun",
    rarity: "epic",
    damage: 8,
    headshotMult: 1.5,
    fireRate: 1.5,
    magSize: 8,
    reloadTime: 3.7,
    range: 18,
    spread: 0.06,
    reloadPerShell: 0.6,
    falloff: { points: [[6, 1], [10, 0.75], [16, 0.4], [28, 0]] },
    structureDamage: 3.5,
    auto: true,
    ammoType: "shells",
    pellets: 10,
    bulletSpeed: 500,
  },
  {
    id: "sniper-semi-rare",
    name: "セミオートスナイパー",
    kind: "sniper",
    rarity: "rare",
    damage: 101,
    headshotMult: 2.5,
    fireRate: 1.2,
    magSize: 10,
    reloadTime: 2.34,
    range: 120,
    spread: 0.004,
    scoped: true,
    gravityScale: 0.2,
    auto: false,
    ammoType: "heavy",
    pellets: 1,
    bulletSpeed: 650,
  },
  {
    id: "sniper-semi-epic",
    name: "セミオートスナイパー",
    kind: "sniper",
    rarity: "epic",
    damage: 100,
    headshotMult: 2.5,
    fireRate: 1.2,
    magSize: 10,
    reloadTime: 2.47,
    range: 120,
    spread: 0.004,
    scoped: true,
    gravityScale: 0.2,
    auto: false,
    ammoType: "heavy",
    pellets: 1,
    bulletSpeed: 650,
  },
  {
    id: "sniper-semi-legendary",
    name: "セミオートスナイパー",
    kind: "sniper",
    rarity: "legendary",
    damage: 105,
    headshotMult: 2.5,
    fireRate: 1.2,
    magSize: 10,
    reloadTime: 2.34,
    range: 120,
    spread: 0.004,
    scoped: true,
    gravityScale: 0.2,
    auto: false,
    ammoType: "heavy",
    pellets: 1,
    bulletSpeed: 650,
  },
  {
    id: "pistol-revolver-rare",
    name: "リボルバー",
    kind: "pistol",
    rarity: "rare",
    damage: 56,
    headshotMult: 2.0,
    fireRate: 2,
    magSize: 6,
    reloadTime: 2.5,
    range: 45,
    spread: 0.008,
    falloff: { points: [[30, 1], [50, 0.85], [80, 0.7]] },
    auto: false,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 750,
  },
  {
    id: "pistol-revolver-epic",
    name: "リボルバー",
    kind: "pistol",
    rarity: "epic",
    damage: 59,
    headshotMult: 2.0,
    fireRate: 2,
    magSize: 6,
    reloadTime: 2.4,
    range: 45,
    spread: 0.008,
    falloff: { points: [[30, 1], [50, 0.85], [80, 0.7]] },
    auto: false,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 750,
  },
  {
    id: "pistol-revolver-legendary",
    name: "リボルバー",
    kind: "pistol",
    rarity: "legendary",
    damage: 62,
    headshotMult: 2.0,
    fireRate: 2,
    magSize: 6,
    reloadTime: 2.3,
    range: 45,
    spread: 0.008,
    falloff: { points: [[30, 1], [50, 0.85], [80, 0.7]] },
    auto: false,
    ammoType: "light",
    pellets: 1,
    bulletSpeed: 750,
  },
  {
    id: "pistol-cannon-epic",
    name: "ハンドキャノン",
    kind: "pistol",
    rarity: "epic",
    damage: 75,
    headshotMult: 2.0,
    fireRate: 1.6,
    magSize: 7,
    reloadTime: 2.4,
    range: 50,
    spread: 0.01,
    falloff: { points: [[30, 1], [50, 0.85], [80, 0.7]] },
    auto: false,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 800,
  },
  {
    id: "pistol-cannon-legendary",
    name: "ハンドキャノン",
    kind: "pistol",
    rarity: "legendary",
    damage: 78,
    headshotMult: 2.0,
    fireRate: 1.6,
    magSize: 7,
    reloadTime: 2.3,
    range: 50,
    spread: 0.01,
    falloff: { points: [[30, 1], [50, 0.85], [80, 0.7]] },
    auto: false,
    ammoType: "medium",
    pellets: 1,
    bulletSpeed: 800,
  },
];

export function getWeapon(id: string): WeaponDef {
  const def = WEAPONS.find((w) => w.id === id);
  if (!def) throw new Error(`Unknown weapon: ${id}`);
  return def;
}

/**
 * カメラ FOV（0702 #5。FortniteGame.tsx の BASE_FOV・ADS_FOV と同じ値。
 * ここに集約し、スコープ武器の判定とセットで使う）。
 *
 * F-1・20巡：本家の基本 FOV 80 は水平画角に傾く（fovcalculatorpro・
 * UE の慣習。垂直と書く pcgamingtools は少数説。軸は未確定のため
 * 「水平 80 に寄せる体感合わせ」とする）。Three.js の PerspectiveCamera
 * の fov は垂直画角のため、水平 80°を基準にアスペクト比から垂直 FOV
 * を計算する。16:9 では水平 80 ≒ 垂直 50.5°。
 * - BASE_HORIZONTAL_FOV 80：本家の基本 FOV（水平）。
 * - BASE_FOV：水平 80 を 16:9 で垂直に換算した値（≒50.5）。旧 70 は
 *   垂直 70 をそのまま置いたもので、水平換算すると約 95° になっており
 *   本家より広すぎた。
 * - ADS_FOV 39.7：非スコープ武器の ADS。旧 55 を BASE_FOV と同じ比率
 *   （50.5/70）で縮小したもので、新たな出典はない（比率維持の体感合わせ）。
 * - SCOPE_FOV 12.6：スコープ付き武器の ADS。旧 17.5 を同じ比率で縮小。
 *   Hunter・Reaper の 4x からの推定（腰だめ比 4倍）は維持。
 *   腰だめ比 4倍・ADS 比 約3.14倍の関係は変わらない。
 * ダッシュ・スライドの FOV ボーナス（FortniteGame.tsx:5422-5423 の
 * +6／+4）は Game 側の値で、同じ比率に直すと +4.3／+2.9 が目安。
 * カメラ生成（FortniteGame.tsx:2218 の new THREE.PerspectiveCamera(70, ...)）
 * は 3人目への申し送り：verticalFovFromHorizontal(80, aspect) 経由にすること。
 */
export const BASE_HORIZONTAL_FOV = 80;
/** 水平画角（度）→ 垂直画角（度）。アスペクト比 aspect = width / height。 */
export function verticalFovFromHorizontal(horizontalFovDeg: number, aspect: number): number {
  const halfH = (horizontalFovDeg / 2) * (Math.PI / 180);
  return 2 * Math.atan(Math.tan(halfH) / aspect) * (180 / Math.PI);
}
/** 16:9 の画面での垂直 FOV（＝BASE_HORIZONTAL_FOV を 16:9 で換算）。 */
export const BASE_FOV = verticalFovFromHorizontal(BASE_HORIZONTAL_FOV, 16 / 9);
export const ADS_FOV = (55 * BASE_FOV) / 70;
export const SCOPE_FOV = (17.5 * BASE_FOV) / 70;

/** スコープ付き武器か（0702 #5/#6）。`scoped` フラグが主で、kind sniper が予備判定。 */
export function isScopedWeapon(def: WeaponDef | null | undefined): boolean {
  if (def == null) return false;
  return def.scoped === true || def.kind === "sniper";
}

/** 照準中の目標 FOV。スコープ武器の ADS だけ SCOPE_FOV、それ以外は従来通り。 */
export function fovForWeapon(def: WeaponDef | null | undefined, aiming: boolean): number {
  if (!aiming) return BASE_FOV;
  return isScopedWeapon(def) ? SCOPE_FOV : ADS_FOV;
}

export function createWeaponInstance(defId: string): WeaponInst {
  const def = getWeapon(defId);
  return {
    defId: def.id,
    ammoInMag: def.magSize,
    // 初弾がすぐ撃てるよう、十分に過去の時刻にしておく。
    lastShotAt: -1e9,
    reloadingUntil: 0,
  };
}

/** 減衰が 50% まで落ちる距離 = range の何倍か。 */
export const DAMAGE_FALLOFF_END_MULT = 2;
/** 減衰の下限（最大で 50% まで落ちる）。 */
export const DAMAGE_FALLOFF_MIN = 0.5;

/** ブルーム：移動中の拡散倍率（本家「移動すると拡散が広がる」。設計値）。 */
export const BLOOM_MOVE_MULT = 1.35;
/** ブルーム：空中（ジャンプ・落下中）の拡散倍率（設計値）。 */
export const BLOOM_AIR_MULT = 1.5;
/** ブルーム：連射による拡散の最大増加分（bloom 1.0 で ×(1+1.5)=×2.5）。 */
export const BLOOM_MAX_EXTRA = 1.5;
/** ブルーム：1発ごとの蓄積（約7発で最大）。 */
export const BLOOM_PER_SHOT = 0.15;
/** ブルーム：撃たないときの減衰（/秒。約1.25秒で全快）。 */
export const BLOOM_DECAY_PER_SEC = 0.8;
/** ファーストショット精度：AR・ピストルは最終発射からこの秒数経過後の初弾が拡散ゼロ。 */
export const FIRST_SHOT_ACCURACY_DELAY = 0.8;

/**
 * 姿勢・移動・連射による実効拡散（ラジアン）。
 * 照準中 ×0.6、しゃがみ中 ×0.85。スライド中はしゃがみボーナスなし
 * （×1.0。スライド中の正しい倍率は未公表のためペナルティ値は発明しない。
 * 15巡 A-1：呼出側は crouching: f.crouching のみ渡す）。
 * 移動中 ×1.35、空中 ×1.5、連射ブルーム ×(1 + bloom×1.5)。
 * AR・ピストルのファーストショット精度：最終発射から0.8秒以上経過後の初弾は拡散ゼロ。
 * エンジンの発射経路（tryFire → firePellet）が使う。
 */
export function effectiveSpread(
  def: WeaponDef,
  opts: {
    aiming?: boolean;
    crouching?: boolean;
    moving?: boolean;
    airborne?: boolean;
    /** 連射ブルーム 0..1（エンジンが発射ごとに蓄積・非発射時に減衰）。 */
    bloom?: number;
    /** ファーストショット精度の対象弾か（AR・ピストルのみ有効）。 */
    firstShotAccurate?: boolean;
  },
): number {
  if (opts.firstShotAccurate && (def.kind === "ar" || def.kind === "pistol")) return 0;
  let s = def.spread;
  if (opts.aiming) s *= 0.6;
  if (opts.crouching) s *= 0.85;
  if (opts.moving) s *= BLOOM_MOVE_MULT;
  if (opts.airborne) s *= BLOOM_AIR_MULT;
  const bloom = Math.max(0, Math.min(1, opts.bloom ?? 0));
  s *= 1 + bloom * BLOOM_MAX_EXTRA;
  return s;
}

/**
 * 実効拡散（ラジアン）→ クロスヘアの線の間隔（px。2026-11-26 Team C #6）。
 * gap = clamp(3 + spread * 600, 3, 48)。線の長さは 6px 固定（UI 側）。
 * 例：AR 静止 0.02 → 15px、しゃがみ 0.017 → 13.2px、移動 0.027 → 19.2px、
 * 連射ブルーム最大 0.05 → 33px、ポンプ 0.09 → 48px（上限）。
 */
export function crosshairGapPx(spread: number): number {
  const s = Number.isFinite(spread) ? Math.max(0, spread) : 0;
  return Math.max(3, Math.min(48, 3 + s * 600));
}

/**
 * yaw → コンパスの方角（度。2026-11-26 Team C #7）。
 * 北（-Z）が 0°、東（+X）が 90°、南（+Z）が 180°、西（-X）が 270°。
 * エンジンと同じ定義（forward = (-sin yaw, -cos yaw)）。
 */
export function compassHeadingDeg(yaw: number): number {
  const deg = (-yaw * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

/** 方角度 → 8方位ラベル（N / NE / E / SE / S / SW / W / NW）。 */
export function compassLabel(headingDeg: number): string {
  const labels = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const idx =
    Math.round((((headingDeg % 360) + 360) % 360) / 45) % 8;
  return labels[idx];
}

/**
 * 銃声ブリップの大きさ（px。2026-11-26 Team C #7）。
 * 10m で 12px、100m で 4px、その間は線形、範囲外はクランプ。
 */
export function shotBlipSizePx(dist: number): number {
  const d = Number.isFinite(dist) ? Math.max(0, dist) : 0;
  if (d <= 10) return 12;
  if (d >= 100) return 4;
  return 12 - ((d - 10) * 8) / 90;
}

export function damageAtDistance(def: WeaponDef, dist: number): number {
  const d = Math.max(0, dist);
  // スナイパーは減衰なし。
  if (def.kind === "sniper") return def.damage;
  // 減衰テーブル指定の武器（AR・ポンプ）は折れ線で補間する。
  // 最終点を超えたら最終倍率で固定（ポンプは31mで0）。
  if (def.falloff) {
    const pts = def.falloff.points;
    if (d <= pts[0][0]) return def.damage;
    for (let i = 1; i < pts.length; i++) {
      if (d <= pts[i][0]) {
        const [d0, m0] = pts[i - 1];
        const [d1, m1] = pts[i];
        const t = (d - d0) / (d1 - d0);
        return def.damage * (m0 + (m1 - m0) * t);
      }
    }
    return def.damage * pts[pts.length - 1][1];
  }
  if (d <= def.range) return def.damage;
  const falloffEnd = def.range * DAMAGE_FALLOFF_END_MULT;
  if (d >= falloffEnd) return def.damage * DAMAGE_FALLOFF_MIN;
  const t = (d - def.range) / (falloffEnd - def.range); // 0..1
  const mult = 1 - (1 - DAMAGE_FALLOFF_MIN) * t; // 1 → 0.5 へ線形減衰
  return def.damage * mult;
}

export const MAX_HP = 100;
export const MAX_SHIELD = 100;

export function applyHit(
  target: FighterState,
  rawDamage: number,
  isHeadshot: boolean,
  headshotMult: number,
): number {
  if (!target.alive || rawDamage <= 0) return 0;
  const dmg = rawDamage * (isHeadshot ? headshotMult : 1);
  const shieldTaken = Math.min(target.shield, dmg);
  target.shield -= shieldTaken;
  const hpDamage = dmg - shieldTaken;
  const hpTaken = Math.min(target.hp, hpDamage);
  target.hp -= hpTaken;
  if (target.hp <= 0) {
    target.hp = 0;
    target.alive = false;
  }
  return shieldTaken + hpTaken;
}

export const HEALS: HealDef[] = [
  {
    id: "bandage",
    name: "包帯",
    amount: 15,
    useTime: 3.5, // 1102項目6：4→3.5秒（出典により3.5秒／4秒が混在するが親指示で3.5秒に）
    target: "hp",
    maxStack: 15,
  },
  {
    id: "medkit",
    name: "メディキット",
    amount: 100, // 体力全快（上限 100 でクランプされる）
    useTime: 10, // 1102項目6の訂正（2026-11-27 Team C・C-1）：Wiki「Med Kit」の
    // Time of Use は「1秒遅延＋9秒（回復）」＝合計10秒。旧コメントの
    // 「10→9秒」は「1秒遅延＋9秒」を9秒と読んだ誤り。合計10秒に戻す。
    target: "hp",
    maxStack: 3,
  },
  {
    id: "shield",
    name: "シールドポーション",
    amount: 50,
    useTime: 5,
    target: "shield",
    maxStack: 3,
  },
  {
    id: "minis",
    name: "ミニシールド",
    amount: 25,
    useTime: 2,
    target: "shield",
    maxStack: 6,
  },
  // ---- D-9（2026-11-28 27巡）：チャグジャグ＋スラープジュース ----
  // 出典：Fortnite Wiki「Chug Jug」「Slurp Juice」。
  // チャグジャグ：レジェンド、使用15秒、体力100＋シールド100を全快、
  // スタック1。target "both" は両方に全量入る。
  // D-63（2026-12-08 A班・Infinite S1）：チャグジャグは Infinite S1 の
  // ローンチ時ルートプールに無いため、抽選リストからは外す。定義自体は
  // 残す（シーズン中のアンボルトに備える。抽選に戻すだけで復帰できる）。
  // スラープジュースは復帰組のため残す。
  // スラープジュース：エピック、使用2秒、20秒かけて効果HP 80回復
  // （0.5秒ごとに2効果HP×40ティック。現行 v37.00〜版。旧版の
  // 75HP・37.5秒ではない）。移動しながら使える（canUseWhileMoving）。
  // target "effective" は体力→シールドの順に合計80を配る。
  {
    id: "chugjug",
    name: "チャグジャグ",
    amount: 100,
    useTime: 15,
    target: "both",
    maxStack: 1,
  },
  {
    id: "slurp",
    name: "スラープジュース",
    amount: 80,
    useTime: 2,
    target: "effective",
    maxStack: 3,
    canUseWhileMoving: true,
  },
  // ---- D-11（2026-11-28 27巡）：野菜ボックスの野菜・果物 ----
  // 出典：Fortnite Wiki「Produce Box」（野菜・果物2種×各2個）・
  // 「Foraged Items」。全て即時・少量回復（使用1秒・設計値）。
  // 効果量は各アイテムの Wiki 記載値：リンゴ・バナナは 5HP、
  // キャベツ・トウモロコシは 10HP、キノコは 5シールド、
  // スラープキノコは 10効果HP（体力→シールド順）。
  // ペッパーは 5HP＋速度ブースト（+40%・20秒、設計値）。
  // ココナッツは Wiki の Produce Box ルート表で ✖ のため除外。
  // クロムベリーは v20.00 で Vault、Ch7 での復活未確認のため除外。
  // ゴールデンアップルは Produce Box ルート表に無いため除外。
  // キャベツ・トウモロコシ・スラープキノコの本家は「時間をかけて回復」
  // だが、xcord では使用完了時の一括回復に簡略化する（設計値）。
  { id: "apple", name: "リンゴ", amount: 5, useTime: 1, target: "hp", maxStack: 15 },
  { id: "banana", name: "バナナ", amount: 5, useTime: 1, target: "hp", maxStack: 15 },
  { id: "cabbage", name: "キャベツ", amount: 10, useTime: 1, target: "hp", maxStack: 15 },
  { id: "corn", name: "トウモロコシ", amount: 10, useTime: 1, target: "hp", maxStack: 15 },
  { id: "pepper", name: "ペッパー", amount: 5, useTime: 1, target: "hp", maxStack: 15 },
  { id: "mushroom", name: "キノコ", amount: 5, useTime: 1, target: "shield", maxStack: 15 },
  { id: "slurpmushroom", name: "スラープキノコ", amount: 10, useTime: 1, target: "effective", maxStack: 15 },
  // ---- D-34／D-64／D-65（2026-12-08 A班）：投擲式スプラッシュ系 ----
  // Infinite S1 v44.00 の復帰組。出典：Epic v44.00 ノートの復帰リスト
  // ＋ Fortnite Wiki「Chug Splash」「Chili Chug Splash」「Shield Keg」。
  // いずれも投擲式：Hキーでチャンネル（投げの構え・1秒の設計値）を
  // 始め、チャンネル中に投げると投擲物になり、着弾で効果が出る。
  // チャンネルを投げずに終えた場合は自分の足元で効果が出る
  // （pendingSplashKind 経由でエンジンが適用する）。
  // チャグスプラッシュ：レア、20効果HP（体力→シールド順）、最大スタック 6。
  // チリチャグスプラッシュ：エキゾチック、20効果HP＋60秒の速度ブースト、
  // 最大スタック 6（Wiki「Chili Chug Splash」Stats 表）。
  // シールドケグ：レア、樽を設置して 30秒間 4シールド／秒（合計 120）、
  // 最大スタック 2（Wiki「Shield Keg」）。
  // amount はシールドケグだけ合計値（120）。チャグ系は着弾時の即時 20。
  { id: "chugsplash", name: "チャグスプラッシュ", amount: 20, useTime: 1, target: "effective", maxStack: 6, delivery: "splash" },
  { id: "chilichugsplash", name: "チリチャグスプラッシュ", amount: 20, useTime: 1, target: "effective", maxStack: 6, delivery: "splash" },
  { id: "shieldkeg", name: "シールドケグ", amount: 120, useTime: 1, target: "shield", maxStack: 2, delivery: "keg" },
  // D-67（v44.10・Winterfest 2026）：投げられる Holiday Present。
  // 中身・出現率は未確認。着弾時に通常ルート抽選を 3 点出す設計値
  // （エンジンの applySplashHeal が処理。THROWABLE_PRESENT.lootCount）。
  { id: "present", name: "プレゼント", amount: 0, useTime: 1, target: "effective", maxStack: 1, delivery: "splash" },
];

// ---- D-9：スラープジュースの持続回復（2026-11-28 27巡） ----
// 飲み終わった後、20秒かけて 0.5秒ごとに 2効果HP。合計 80効果HP。
// 出典：Fortnite Wiki「Slurp Juice」（現行 v37.00〜版）。
export const SLURP_DURATION_SECONDS = 20;
export const SLURP_TICK_SECONDS = 0.5;
export const SLURP_TICK_AMOUNT = 2;
// ---- D-11：ペッパーの速度ブースト（2026-11-28 27巡） ----
// 出典：Fortnite Wiki「Pepper」— Speed Boost 付与（倍率・秒数は
// Wiki に明文がなく設計値：+40%・20秒）。
export const PEPPER_SPEED_MULT = 1.4;
export const PEPPER_BOOST_SECONDS = 20;

// ---- D-34／D-64／D-65：投擲スプラッシュ系の効果値（2026-12-08 A班） ----
// 出典：Fortnite Wiki「Chug Splash」（1タイル幅のスプラッシュ・
// 20 Effective Health）・「Chili Chug Splash」（20 Effective Health・
// Speed Boost 60s）・「Shield Keg」（2シールド／ティック・4シールド／秒・
// 30秒・合計 120シールド・樽の体力 100）。
// スプラッシュ半径は xcord の1タイル＝CELL_SIZE 4m（fortniteBuild.ts）。
export const SPLASH_RADIUS_METERS = 4;
// チリの速度ブースト倍率は未確認・暫定：ペッパーの前例 PEPPER_SPEED_MULT
// （1.4）と同じ値を暫定で使う。倍率が判明したらここだけ直すこと。
export const CHILI_SPEED_MULT = 1.4;
export const CHILI_BOOST_SECONDS = 60;
export const SHIELD_KEG_DURATION_SECONDS = 30;
export const SHIELD_KEG_TICK_SECONDS = 0.5;
export const SHIELD_KEG_TICK_AMOUNT = 2;
export const SHIELD_KEG_HP = 100;

/** 投擲式スプラッシュ系（delivery "splash"／"keg"）の回復種別か。 */
export function isThrownHealKind(kind: HealKind): boolean {
  const delivery = getHealDef(kind).delivery;
  return delivery === "splash" || delivery === "keg";
}

/**
 * 効果HP（体力→シールドの順に合計量を配る）を適用する（D-34／D-65）。
 * updateHeal の "effective" 分岐と同じ配分。スプラッシュの範囲回復
 * （エンジン側）から使う。
 */
export function applyEffectiveHeal(f: FighterState, amount: number): void {
  const hpHeal = Math.min(amount, MAX_HP - f.hp);
  f.hp = Math.min(MAX_HP, f.hp + hpHeal);
  f.shield = Math.min(MAX_SHIELD, f.shield + Math.max(0, amount - hpHeal));
}

export function getHealDef(kind: HealKind): HealDef {
  const def = HEALS.find((h) => h.id === kind);
  if (!def) throw new Error(`Unknown heal: ${kind}`);
  return def;
}

/**
 * 回復アイテムの使用音（1502 #6・本家 V.1.10「New sounds for Medkit,
 * Shield Potion, and Slurp Juice consumables」）。
 * 包帯・メドキットは巻く音、シールドポーション・ミニシールドは飲む音。
 * 純粋関数（stepHeal の開始音・繰り返し音の両方で使う）。
 */
export function healUseSoundForKind(kind: HealKind): SoundName {
  switch (kind) {
    case "bandage":
    case "medkit":
      return "heal-bandage";
    case "shield":
    case "minis":
    // D-9/D-11（2026-11-28 27巡）：チャグジャグ・スラープジュース・
    // 野菜・果物は飲む音／食べる音。食べる音が xcord に無いため
    // 飲む音で代用する。
    case "chugjug":
    case "slurp":
    case "apple":
    case "banana":
    case "cabbage":
    case "corn":
    case "pepper":
    case "mushroom":
    case "slurpmushroom":
    // D-34／D-64／D-65（2026-12-08 A班）：投擲系の使用音も飲む音で代用する
    // （投擲専用の音が xcord に無いため。着弾時の範囲回復はエンジン側で
    // "heal" を鳴らす）。
    case "chugsplash":
    case "chilichugsplash":
    case "shieldkeg":
    case "present":
      return "heal-drink";
  }
}

export function startHeal(f: FighterState, kind: HealKind): boolean {
  if (!f.alive) return false;
  // ダウン中は回復できない（DBNO・2026-11-26 A班。蘇生される側）。
  if (f.downed) return false;
  // 回復は接地必須（1102 #4・本家仕様：ジャンプ中・落下中・
  // グライダー降下中は開始不可。grounded=false がその全てを表す）。
  if (!f.grounded) return false;
  // スライド中は回復できない（0702 #2・本家仕様：Fortnite Wiki「Movement」
  // Sliding 節。タイマーは即中断される。Rift-To-Go は xcord に無いため例外なし）。
  if (f.sliding) return false;
  // D-16（2026-11-28 27巡）：運転中は回復できない（本家仕様：運転者は
  // アイテム使用不可、助手席のみ可。xcord に助手席の概念は無いため
  // 乗車中は一律に開始不可。乗車中の継続中断は stepHeal 側）。
  if (f.vehicleId != null) return false;
  // 使用中は別の回復を始められない。
  if (f.healingLeft > 0 || f.healingKind !== null) return false;
  const def = getHealDef(kind);
  const count = f.heals[kind] ?? 0;
  if (count <= 0) return false;
  // D-34／D-64／D-65（2026-12-08 A班）：投擲系は味方のために投げる物で、
  // 自分が満タンでも開始できる（満タン判定を素通りする）。効果は着弾時
  // （投げた場合）またはチャンネル完了時（自分の足元）に範囲で出る。
  if (def.delivery !== "splash" && def.delivery !== "keg") {
    // 体力／シールドの上限チェック。
    if (def.target === "hp" && f.hp >= MAX_HP) return false;
    if (def.target === "shield" && f.shield >= MAX_SHIELD) return false;
    // D-9：両方・効果HP系は両方が満タンのときだけ使えない。
    if (
      (def.target === "both" || def.target === "effective") &&
      f.hp >= MAX_HP &&
      f.shield >= MAX_SHIELD
    )
      return false;
  }
  // C-55（2026-12-06・v44.00 Infinite S1）：ミニシールドの上限 50 は撤廃。
  // 本家 v44.00 パッチノート「Small Shield Potions are no longer capped
  // at 50 Shield」。シールド 100 まで使える。満タン時は上の MAX_SHIELD
  // チェックが弾く。
  // C-55（2026-12-06・v44.00 Infinite S1）：包帯の上限 75 は撤廃。
  // 本家 v44.00 パッチノート「Bandages no longer stop at 75 Health」。
  // 体力 100 まで使える。満タン時は上の MAX_HP チェックが弾く。
  f.heals[kind] = count - 1;
  f.healingKind = kind;
  f.healingLeft = def.useTime;
  // D-6：メドキットの段階回復の累計をリセットする。
  f.healApplied = 0;
  return true;
}

// ---- メドキットの段階回復（D-6・2026-11-28 22巡） ----
// 本家の現行版メドキットは「1秒遅延＋9秒のティック回復」：
// 2HP×2ティック、4HP×5ティック、6HP×6ティック、8HP×5ティック、
// 各ティック0.5秒。合計 4+20+36+40 = 100HP、合計10秒。
// 出典：Fortnite Wiki「Med Kit」— Use: 1 second delay, then heals
// 2 HP every 0.5s (x2), 4 HP (x5), 6 HP (x6), 8 HP (x5)。
// 1102 #6 の「10秒」は Legacy 版（1秒遅延＋9秒の一括回復）の読みで、
// 現行版はこの段階回復である（調査 1102 の訂正）。
// 中断時は回復済み分を保持する（healApplied に累計しておく）。
// 包帯・シールド・ミニは終了時一括のまま対象外。
const MEDKIT_TICK_SECONDS = 0.5;
const MEDKIT_TICK_AMOUNTS: number[] = [
  2, 2, // 1.0〜2.0秒：2HP×2
  4, 4, 4, 4, 4, // 2.0〜4.5秒：4HP×5
  6, 6, 6, 6, 6, 6, // 4.5〜7.5秒：6HP×6
  8, 8, 8, 8, 8, // 7.5〜10.0秒：8HP×5
];
/** 経過秒からメドキットの回復済み合計 HP を求める（遅延1秒を含む）。 */
function medkitHealedByElapsed(elapsed: number): number {
  if (elapsed <= 1) return 0;
  // 1ティック目は遅延1秒＋0.5秒後（経過1.5秒）に来る。以後0.5秒ごと。
  // 浮動小数点の蓄積誤差（1/60 ずつの減算）で境界を逃さないよう 1e-9 の
  // 余裕を入れる（1ティック 0.5秒に対し無視できる大きさ）。
  const ticks = Math.min(
    MEDKIT_TICK_AMOUNTS.length,
    Math.floor((elapsed - 1) / MEDKIT_TICK_SECONDS + 1e-9),
  );
  let total = 0;
  for (let i = 0; i < ticks; i++) total += MEDKIT_TICK_AMOUNTS[i];
  return total;
}

export function updateHeal(f: FighterState, dt: number): void {
  // D-9（2026-11-28 27巡）：スラープジュースの持続回復は回復チャンネル
  // とは別枠で進む。飲み終わった後 20秒間、0.5秒ごとに 2効果HP。
  // チャンネル中・移動中・戦闘中も継続する。死んだら止める。
  if ((f.slurpLeft ?? 0) > 0) {
    if (!f.alive) {
      f.slurpLeft = 0;
      f.slurpTicked = 0;
    } else {
      f.slurpLeft = Math.max(0, (f.slurpLeft ?? 0) - dt);
      const elapsed = SLURP_DURATION_SECONDS - (f.slurpLeft ?? 0);
      const due = Math.min(
        SLURP_DURATION_SECONDS / SLURP_TICK_SECONDS,
        Math.floor(elapsed / SLURP_TICK_SECONDS + 1e-9),
      );
      const ticked = f.slurpTicked ?? 0;
      if (due > ticked) {
        const amount = SLURP_TICK_AMOUNT * (due - ticked);
        const hpHeal = Math.min(amount, MAX_HP - f.hp);
        f.hp = Math.min(MAX_HP, f.hp + hpHeal);
        f.shield = Math.min(MAX_SHIELD, f.shield + Math.max(0, amount - hpHeal));
        f.slurpTicked = due;
      }
      if ((f.slurpLeft ?? 0) <= 0) f.slurpTicked = 0;
    }
  }
  // D-11（2026-11-28 27巡）：ペッパーの速度ブーストの残り時間を減らす。
  if ((f.pepperBoostLeft ?? 0) > 0) {
    f.pepperBoostLeft = Math.max(0, (f.pepperBoostLeft ?? 0) - dt);
  }
  // D-65（2026-12-08 A班）：チリチャグスプラッシュの速度ブースト（60秒）
  // の残り時間を減らす。ペッパーとは別枠で持ち、倍率は大きい方だけを使う
  // （stepMovement 側で max を取るため二重掛けしない）。
  if ((f.chiliBoostLeft ?? 0) > 0) {
    f.chiliBoostLeft = Math.max(0, (f.chiliBoostLeft ?? 0) - dt);
  }
  if (f.healingLeft <= 0 || f.healingKind === null) return;
  const kind = f.healingKind;
  const def = getHealDef(kind);
  // 途中で倒れたら回復はキャンセル（消費した分は戻さない）。
  // D-6：メドキットは回復済み分（healApplied）が残るため、ここで
  // 止めても既に適用済みの HP はそのまま残る。
  if (!f.alive) {
    f.healingLeft = 0;
    f.healingKind = null;
    f.healApplied = 0;
    return;
  }
  // スライドが始まったら回復は中断する（0702 #2・本家仕様：同上。
  // ロール着地でもスライドが立つため、updateHeal 側でも毎ティック見る。
  // 消費した分は戻さない）。
  if (f.sliding) {
    f.healingLeft = 0;
    f.healingKind = null;
    f.healApplied = 0;
    return;
  }
  // エモートが始まったら回復は中断する（1102 #5・本家仕様：行動が
  // エモートを止めるのと対称に、エモート開始も回復を止める。消費した
  // 分は戻さない。プレイヤーのエモートはコンポーネント側のため、ここで
  // 止まるのはボットのチャンネルだけ）。
  if (f.emote) {
    f.healingLeft = 0;
    f.healingKind = null;
    f.healApplied = 0;
    return;
  }
  // C-5・2026-11-28 22巡：ジャンプしたら回復は中断する。
  // 根拠：Fortnite Wiki「Movement」表 — Use Consumable は Jumping /
  // Falling 中は ✖（開始時の接地必須と同じ仕様。空中で回復が続くのは
  // 本家と違う）。確度：中（Wiki の Movement 表が根拠。実機の挙動は
  // 未確認のため、確度が上がれば見直す）。
  // 歩いて崖から落ちた場合は grounded=false になるが input.jump が
  // 立たないため、この分岐では中断しない（対象外として残す）。
  if (!f.grounded && f.input.jump) {
    f.healingLeft = 0;
    f.healingKind = null;
    f.healApplied = 0;
    return;
  }
  f.healingLeft -= dt;
  // D-6：メドキットはティックごとに回復を適用する（中断時に回復済み分
  // を保持するため）。経過秒 = useTime - healingLeft。
  if (kind === "medkit") {
    const elapsed = def.useTime - f.healingLeft;
    const due = medkitHealedByElapsed(elapsed);
    const applied = f.healApplied ?? 0;
    if (due > applied) {
      f.hp = Math.min(MAX_HP, f.hp + (due - applied));
      f.healApplied = due;
    }
    // 終了判定：healingLeft の微小な残り（1/60 減算の蓄積誤差）でも
    // 終了扱いにする。経過が useTime に達していれば全ティック適用済み。
    const done = f.healingLeft <= 1e-9 || elapsed >= def.useTime - 1e-9;
    if (!done) return;
    f.healingLeft = 0;
    f.healingKind = null;
    f.healApplied = 0;
    return;
  }
  if (f.healingLeft > 0) return;
  if (kind === "slurp") {
    // D-9：スラープジュースは飲み終わってから持続回復が始まる。
    f.slurpLeft = SLURP_DURATION_SECONDS;
    f.slurpTicked = 0;
  } else if (def.delivery === "splash" || def.delivery === "keg") {
    // D-34／D-64／D-65（2026-12-08 A班）：投擲系はチャンネル完了時に
    // 自分の足元で効果を出す。updateHeal は味方一覧を持たないため、
    // ここでは pendingSplashKind を立てるだけにし、エンジンの stepHeal
    // が範囲回復（splash）／樽設置（keg）を適用して消す。投げた場合は
    // throwHeal 経由で着弾時に同じ効果が出るため、ここには来ない。
    f.pendingSplashKind = kind;
  } else if (kind === "pepper") {
    // D-11：ペッパーは 5HP 回復に加え、速度ブースト +40%・20秒（設計値）。
    f.hp = Math.min(MAX_HP, f.hp + def.amount);
    f.pepperBoostLeft = PEPPER_BOOST_SECONDS;
  } else if (def.target === "hp") {
    // C-55（2026-12-06・v44.00）：包帯の上限 75 は撤廃され体力 100 まで
    // 回復する。包帯も含め全ての hp 系は MAX_HP でクランプする。
    f.hp = Math.min(MAX_HP, f.hp + def.amount);
  } else if (def.target === "shield") {
    f.shield = Math.min(MAX_SHIELD, f.shield + def.amount);
  } else if (def.target === "both") {
    // D-9：チャグジャグは体力100＋シールド100を両方全快。
    f.hp = Math.min(MAX_HP, f.hp + def.amount);
    f.shield = Math.min(MAX_SHIELD, f.shield + def.amount);
  } else {
    // D-9/D-11：効果HP系（スラープキノコ）は体力→シールドの順に配る。
    const hpHeal = Math.min(def.amount, MAX_HP - f.hp);
    f.hp = Math.min(MAX_HP, f.hp + hpHeal);
    f.shield = Math.min(MAX_SHIELD, f.shield + (def.amount - hpHeal));
  }
  f.healingLeft = 0;
  f.healingKind = null;
  f.healApplied = 0;
}
