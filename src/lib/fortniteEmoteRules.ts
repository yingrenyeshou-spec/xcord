/**
 * エモート開始・継続・移動速度の判定ルール（2026-11-26 1502 A班 #1/#2）。
 * FortniteGame.tsx から使う純粋関数だけを集めたもの。ブラウザ不要で
 * node から単体テストできる（プローブ参照）。
 *
 * 出典：
 * - #1 Fortnite Wiki「Movement」状態表。しゃがみ（Crouching）・スライド中の
 *   Emote 欄は ✖。エモートできるのは立ち・ゆっくり歩き・飛行のみ。
 * - #2 thegamer「The Best Traversal Emotes In Fortnite」—「Traversal emotes …
 *   do not increase movement speed」。Wiki「Movement」表でも Sprinting 状態の
 *   Emote 欄は ✖。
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
 */
export function canStartEmote(
  p: { alive: boolean; gliding: boolean } & EmotePosture,
): boolean {
  if (!p.alive || p.gliding) return false;
  return !isEmoteBlockedPosture(p);
}

/** 毎フレームのエモート継続判定への入力。 */
export interface EmoteCancelInput extends EmotePosture {
  alive: boolean;
  gliding: boolean;
  /** ジャンプ・発射など、即キャンセルのアクション入力があるか。 */
  wantsCancelAction: boolean;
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
 */
export function shouldCancelEmote(i: EmoteCancelInput): boolean {
  if (!i.alive || i.gliding || i.wantsCancelAction) return true;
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
