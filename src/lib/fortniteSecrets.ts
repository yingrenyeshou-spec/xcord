// フォートナイトの裏技・隠し要素 (Team C・2026-11-25)。
// 対戦バランスを壊さない小さなものだけ：
//   F1「ひみつのダンス」: ロビーのタイトルを7回クリックすると隠しエモートを解放。
//      エモート本体の定義は fortniteEmotes.ts の EMOTES（secret: true 付き）に置く。
//      ショップには出さず、ロッカーにも未所持なら表示しない。見た目だけの報酬。
//   F2「隠し宝箱」: マップ北西の端（POI の配置範囲 ±700 の外側）に金の宝箱が1個だけ。
//      中身はレジェンド武器確定＋素材60＋回復（レア宝箱でも出る範囲の報酬）。
//      プレイヤーが開けると結果画面で Vコイン+100（1試合1回・その宝箱は1個だけ）。
//      座標・報酬額・宝箱の仕組みはここに集約し、エンジン側は最小限の分岐だけにする。

/** F1 の隠しエモートの id（fortniteEmotes.ts の EMOTES と一致させること）。 */
export const FORTNITE_SECRET_EMOTE_ID = "secret-dance";
/** F1 が発動するタイトルクリック回数。 */
export const FORTNITE_SECRET_TITLE_CLICKS = 7;

/**
 * F2 の隠し宝箱の位置。マップは 2000x2000（中心 0,0、半辺 1000）。
 * POI は ±700 の範囲にしか置かれないため、北西の端 (-880, -880) は
 * どの POI からも 250m 以上離れた「誰も行かない場所」になる。
 * y はエンジン側で world.heightAt(x, z) + 0.5 を入れる。
 */
export const SECRET_CHEST_X = -880;
export const SECRET_CHEST_Z = -880;
/** F2 の結果画面ボーナス（Vコイン。1試合1回）。 */
export const SECRET_CHEST_VCOINS = 100;
/** F2 の宝箱の中身：素材の量（通常の宝箱の2倍）。 */
export const SECRET_CHEST_MATERIAL_AMOUNT = 60;
/** F2 の宝箱のメッシュ色（金でも青でもない、特別なピンク）。 */
export const SECRET_CHEST_COLOR = 0xff6ec7;

/** F1 のタイトルクリック回数が発動条件に達したか。 */
export function checkTitleClicks(clickCount: number): boolean {
  return clickCount >= FORTNITE_SECRET_TITLE_CLICKS;
}

/** F1 解禁時のロビーメッセージ。 */
export const FORTNITE_SECRET_EMOTE_MSG =
  "🕺 隠しエモート「ひみつのダンス」を解放した！ ロッカーで装備できるよ";

/** ゲーム内に残すヒント（答えの回数・正確な場所は書かない）。 */
export const FORTNITE_SECRET_HINT =
  "💡 ロビーのタイトルを何度も押すと、なにかが起こるかも…？ マップの北西の端には、誰も知らない宝箱があるらしい…";
