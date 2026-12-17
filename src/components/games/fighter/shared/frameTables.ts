// 1F フレーム絵の対応表 (2026-12-17 共通化 第1段階)。
// FighterGame.tsx / FighterOnline.tsx にバイト同一で存在した表をそのまま移した。

// 攻撃 kind → フレームフォルダ名 (サンプル: jab / fair / dashAttack)。
// フォルダがない kind (air / special / カズヤのコマンド技等) は絵なし扱い。
export const FRAME_MOVE_NAME: Partial<Record<string, string>> = {
  jab: "jab", dash: "dashAttack", fair: "fair", nair: "nair", bair: "bair", uair: "uair", dair: "dair",
  ftilt: "ftilt", utilt: "utilt", dtilt: "dtilt",
  fsmash: "fsmash", usmash: "usmash", dsmash: "dsmash",
  neutralB: "neutralB", sideB: "sideB", upB: "upB", downB: "downB",
  // K-R2: カズヤのコマンド技・斜め強・しゃがみジャブ (2026-11-24)。
  uftilt: "uftilt",
  dftilt: "dftilt",
  // V-2911-NEW255: カズヤ斜め強4技 + crouchSpinKick (NEW49残差)。
  btilt: "btilt", dbtilt: "dbtilt", ubtilt: "ubtilt",
  crouchDftilt: "crouchDftilt", crouchSpinKick: "crouchSpinKick",
  crouchJab: "crouchJab",
  wgf: "wgf",
  ewgf: "ewgf",
  demonGodFist: "demonGodFist",
  dragonUppercut: "dragonUppercut",
  gatesOfHell: "gatesOfHell",
  rageDrive: "rageDrive",
  spinningDemon: "spinningDemon",
  doubleDashAttack: "doubleDashAttack",
  // V-FR5: つかみ・投げ・つかみ攻撃 (178d)。f.grabbing / f.throwAnim から選ぶ。
  grab: "grab", fthrow: "fthrow", bthrow: "bthrow", uthrow: "uthrow", dthrow: "dthrow", pummel: "pummel",
};

// V-2911-NEW254/NEW250: 不良素材の一時除外リスト (2026-12-14 代表コマ目視)。
// 別キャラ混入・名札/文字オーバーレイ・首なし/逆さま等のコマを含む
// キャラ×フォルダは、素材が差し替えられるまでフレーム絵を使わず
// ベクター構え (ため) / しゃがみ絵 (しゃがみ歩き) に落とす。
// 差し替えが済んだら該当行を消すだけで有効化できる。
export const FRAME_MATERIAL_EXCLUDED = new Set<string>([
  // fsmash_charge: link=Young Link混入、littlemac=逆さま、rob=横倒し別色、
  // sephiroth=名札オーバーレイ、steve=首なし、yoshi=横倒し
  "link/fsmash_charge", "littlemac/fsmash_charge", "rob/fsmash_charge",
  "sephiroth/fsmash_charge", "steve/fsmash_charge", "yoshi/fsmash_charge",
  // usmash_charge: chrom=横突き、fox=横倒し、ganondorf=マントのみ、
  // link=エフェクト崩れ/首なし、marth=ロゴ重なり、rob=牛+マリオ混入、
  // samus=別キャラ、pikachu=引き伸ばし、kirby=切断、donkeyKong=胴体切れ
  "chrom/usmash_charge", "fox/usmash_charge", "ganondorf/usmash_charge",
  "link/usmash_charge", "marth/usmash_charge", "rob/usmash_charge",
  "samus/usmash_charge", "pikachu/usmash_charge", "kirby/usmash_charge",
  "donkeyKong/usmash_charge",
  // dsmash_charge: donkeyKong=文字オーバーレイ、fox=塊、joker=黒赤の塊、
  // link=Young Link混入、marth=別人、pikachu=文字/接写、samus=潰れ、
  // yoshi=バラバラ
  "donkeyKong/dsmash_charge", "fox/dsmash_charge", "joker/dsmash_charge",
  "link/dsmash_charge", "marth/dsmash_charge", "pikachu/dsmash_charge",
  "samus/dsmash_charge", "yoshi/dsmash_charge",
  // crouchwalk: bowser=甲羅のみ、yoshi=台座込み
  "bowser/crouchwalk", "yoshi/crouchwalk",
  // NEW264-A/263 (2026-12-14 目視QC): parry はカービィ以外 HUD断片・半透明崩れ。
  // sleep は背景泡・切断・シルエット化が強いキャラを除外しベクター+Zzz に落とす。
  "bowser/parry", "chrom/parry", "kazuya/parry",
  "chrom/sleep", "donkeyKong/sleep", "falcon/sleep", "ganondorf/sleep",
  "joker/sleep", "krool/sleep", "marth/sleep", "rob/sleep",
  "sephiroth/sleep", "steve/sleep", "yoshi/sleep",
]);

// 基本状態 → フレームフォルダ名 (V-FR1)。攻撃 kind とは別扱い。
// V-FR2: 移動ダッシュは "dash" (mario/dash は移動ダッシュの絵)、
// ダッシュアタックは "dashAttack" (フォルダ未作成のため絵なし扱い)。
// フォルダがない状態は絵なし扱い (manifest 404 → 1枚レンダーにフォールバック)。
export const FRAME_STATE_NAME: Partial<Record<string, string>> = {
  idle: "idle", walk: "walk", dash: "dash", run: "run",
  crouch: "crouch", shield: "shield", jumpsquat: "jumpsquat",
  ledge: "ledge", platdrop: "platdrop",
  shorthop: "shorthop", fullhop: "fullhop", doublejump: "doublejump",
  airdrift: "airdrift", fastfall: "fastfall", airdodge: "airdodge",
  helpless: "helpless", wallcling: "wallcling", walljump: "walljump",
  footstool: "footstool", landlag: "landlag", turnaround: "turnaround",
  // 2026-12-14 体感改善: 未参照素材の配線 (NEW258〜260・entrance・shieldBreak・ledgeJump)。
  rollForward: "rollForward", rollBack: "rollBack", spotdodge: "spotdodge",
  tauntUp: "tauntUp", tauntSide: "tauntSide", tauntDown: "tauntDown",
  ledgeAttack: "ledgeAttack", ledgeRoll: "ledgeRoll", ledgeJump: "ledgeJump",
  shieldBreak: "shieldBreak", entrance: "entrance",
  // NEW264-A/263: 状態/KO系素材の配線 (buried/parry/sleep)。
  buried: "buried", parry: "parry", sleep: "sleep",
};
