/**
 * エモート開始・継続・移動速度の判定ルール（2026-11-26 1502 A班 #1/#2、
 * 2026-11-27 1502 Team A A-1/A-2/A-7/A-11）。
 * FortniteGame.tsx から使う純粋関数だけを集めたもの。ブラウザ不要で
 * node から単体テストできる（プローブ参照）。
 *
 * 出典：
 * - #1 Fortnite Wiki「Movement」状態表。しゃがみ（Crouching）・スライド中の
 *   Emote 欄は ✖。エモートできるのは立ち・ゆっくり歩き・飛行のみ。
 * - #2 thegamer「The Best Traversal Emotes In Fortnite」—「Traversal emotes …
 *   do not increase movement speed」。Wiki「Movement」表でも Sprinting 状態の
 *   Emote 欄は ✖。
 * - A-1（2026-11-27 1502）：Wiki「Movement」状態表で Jumping / Falling 行の
 *   Emote 欄は ✖。落下中は開始不可・落下した瞬間にキャンセル。
 * - A-2（2026-11-27 1502）：Wiki「Movement」—「Vehicles are counted as the
 *   player being still, even when moving. … Players cannot emote or
 *   interact」。運転中はエモート不可。
 * - A-7（2026-11-27 1502）：Season 8 公式パッチノート「Weapon auto-reloading
 *   no longer cancels emotes」— 自動リロードだけが対象外で、手動リロードは
 *   エモートをキャンセルするのが前提の記述。
 * - A-11（2026-11-27 1502）：バス搭乗中にエモートボタンでバスドライバーに
 *   感謝できる（クエスト文「Press the emote button during your ride on the
 *   Battle Bus」）。
 * - E-10（2026-11-29 29巡）：Wiki「Movement」状態表で Flying 行の Emote 欄は
 *   ✓。クリエの飛行中はエモート可。A-1 の落下ガードとは別（飛行は
 *   grounded=false だが落下ではないため、flying フラグで例外にする）。
 *   配線は FortniteGame.tsx 側：canStartEmote / shouldCancelEmote に
 *   `flying: isFlying(state.player)` を渡すこと。
 */

import { EMOTE_ONE_SHOT_SECONDS } from "./fortniteEmotes";

/** しゃがみ／スライドの姿勢だけを抜いたもの（FighterState の部分型）。 */
export interface EmotePosture {
  crouching?: boolean;
  sliding?: boolean;
}

/** しゃがみ中・スライド中はエモート不可（本家 Movement 表）。 */
export function isEmoteBlockedPosture(p: EmotePosture): boolean {
  return p.crouching === true || p.sliding === true;
}

/**
 * エモート開始可否。死亡・グライダー中・しゃがみ中・スライド中は不可。
 * 従来のガード（!alive || gliding）に姿勢ガードを足したもの。
 * A-1：落下中（grounded === false）は不可。A-2：運転中（vehicleId 設定時）は
 * 不可。grounded / vehicleId が未指定（旧呼び出し）のときは従来通り許可する
 * （FighterState をそのまま渡す呼び出し元では両方とも入っている）。
 * E-10：クリエの飛行中（flying === true）は grounded === false でも開始可。
 * flying 未指定のときは従来通り落下ガードが働く（呼び出し元の未配線でも
 * 挙動は変わらない）。
 */
export function canStartEmote(
  p: {
    alive: boolean;
    gliding: boolean;
    /** 地面に接しているか（false = ジャンプ中・落下中）。未指定なら見ない。 */
    grounded?: boolean;
    /** 運転中の乗り物の id（fortniteTypes.ts の FighterState.vehicleId）。未指定なら見ない。 */
    vehicleId?: number | null;
    /** クリエの飛行中か（E-10。fortniteEngine.ts の isFlying(f) で取る）。未指定なら落下扱い。 */
    flying?: boolean;
  } & EmotePosture,
): boolean {
  if (!p.alive || p.gliding) return false;
  if (p.grounded === false && p.flying !== true) return false;
  if (p.vehicleId != null) return false;
  return !isEmoteBlockedPosture(p);
}

/** 毎フレームのエモート継続判定への入力。 */
export interface EmoteCancelInput extends EmotePosture {
  alive: boolean;
  gliding: boolean;
  /** 地面に接しているか（false = ジャンプ中・落下中。A-1）。未指定なら見ない。 */
  grounded?: boolean;
  /** 運転中の乗り物の id（A-2）。未指定なら見ない。 */
  vehicleId?: number | null;
  /** クリエの飛行中か（E-10。true なら落下ガードの対象外）。未指定なら落下扱い。 */
  flying?: boolean;
  /** ジャンプ・発射など、即キャンセルのアクション入力があるか。 */
  wantsCancelAction: boolean;
  /** 建築の入力があるか（1102 #5。建築もエモートを中断する）。 */
  wantsBuild?: boolean;
  /** 回復の入力があるか（1102 #5。回復もエモートを中断する）。 */
  wantsHeal?: boolean;
  /**
   * 手動リロードの入力があるか（A-7。Rキー・パッド・タッチのリロードパルス）。
   * 任意引数で既定 false（既存の呼び出し元を壊さない）。自動リロードは
   * エンジン内部で始まるためこのパルスには現れず、キャンセルされない
   * （Season 8「Weapon auto-reloading no longer cancels emotes」通り）。
   */
  wantsReload?: boolean;
  /** トラバーサルエモートか（移動キーではキャンセルされない）。 */
  isTraversal: boolean;
  /** 移動キーが押されているか。 */
  wantsMove: boolean;
  /** ループしない1回きりのエモートか。 */
  isOneShot: boolean;
  /** エモート開始からの経過秒。 */
  emoteElapsedSec: number;
}

/**
 * 毎フレームのエモート継続可否。true = 今すぐキャンセルする。
 * 従来の条件（死亡・グライダー・キャンセルアクション・非トラバーサルの移動・
 * 1回きりエモートの時間切れ）に、しゃがみ開始・スライド開始を追加したもの。
 * しゃがみ・スライドはトラバーサル中でもキャンセルする（本家 Movement 表）。
 * 1102 #5：建築・回復の入力でもキャンセルする（本家仕様：行動がエモートを止める）。
 * A-1：落下した瞬間にキャンセルする。A-2：運転席に着いたらキャンセルする。
 * A-7：手動リロードでもキャンセルする（自動リロードは対象外）。
 * E-10：クリエの飛行中（flying === true）は落下ガードの対象外（踊り続ける）。
 */
export function shouldCancelEmote(i: EmoteCancelInput): boolean {
  if (!i.alive || i.gliding || i.wantsCancelAction) return true;
  if (i.grounded === false && i.flying !== true) return true;
  if (i.vehicleId != null) return true;
  if (i.wantsBuild === true || i.wantsHeal === true) return true;
  if (i.wantsReload === true) return true;
  if (isEmoteBlockedPosture(i)) return true;
  if (!i.isTraversal && i.wantsMove) return true;
  if (i.isOneShot && i.emoteElapsedSec > EMOTE_ONE_SHOT_SECONDS) return true;
  return false;
}

/**
 * トラバーサルエモート中のダッシュ解決。トラバーサル中は sprint 入力を
 * 無効化し、速度を歩行以下に固定する（#2）。それ以外は resolveSprintInput
 * の結果をそのまま通す（0702 の常時ダッシュ／ダッシュトグル設定はここでは
 * 変えない。トラバーサル中でない限り従来通り）。
 */
export function resolveEmoteSprint(
  isTraversalEmoting: boolean,
  sprint: boolean,
): boolean {
  return isTraversalEmoting ? false : sprint;
}

/**
 * バス搭乗中に Bキーで「バスドライバーに感謝」できるか（A-11・2026-11-27 1502）。
 * 本家ではバス搭乗中にエモートボタンを押すとドライバーへの感謝になる
 * （クエスト文「Press the emote button during your ride on the Battle Bus」）。
 * バス画面（Screen "bus"）のときだけ true。playing / victory / lobby 等では false。
 * 配線は FortniteGame.tsx の Bキーハンドラ（playing / victory のみ許可している
 * 箇所）が行う：screen === "bus" のときホイールを開かず、このヘルパーが true
 * のときに感謝表示（トースト等）を出す。感謝の回数・クエスト進捗の記録は
 * 配線側の仕事のため、ここでは判定だけを置く。
 */
export function canThankBusDriver(screen: string): boolean {
  return screen === "bus";
}
