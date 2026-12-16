// リアルタイム字幕の整形（純関数）。ブラウザ音声認識（ja-JP）の生テキストを
// ゲーム実況でも読みやすく、誤認識が目立たない字幕に整える。
// 2026-12-16 字幕品質強化：候補選択・辞書・句読点・分割・重複抑制を
// すべてここに寄せ、プローブで検証できる形にした。

export type CaptionAlternative = { transcript: string; confidence?: number };


/* ---------- 専門語彙・文脈ヒント (スマブラ実況を重点強化) ---------- */

// スマブラSPのファイター名。公式ファイター一覧・攻略Wikiを参照して表記を統一。
// ダッシュファイター、ポケモントレーナーのポケモン、Steve/Alex、ホムラ/ヒカリも個別登録。
export const SMASH_FIGHTERS = [
  "マリオ", "ドンキーコング", "リンク", "サムス", "ダークサムス", "ヨッシー",
  "カービィ", "フォックス", "ピカチュウ", "ルイージ", "ネス", "キャプテン・ファルコン",
  "プリン", "ピーチ", "デイジー", "クッパ", "アイスクライマー", "シーク", "ゼルダ",
  "ドクターマリオ", "ピチュー", "ファルコ", "マルス", "ルキナ", "こどもリンク",
  "ガノンドロフ", "ミュウツー", "ロイ", "クロム", "Mr.ゲーム&ウォッチ", "メタナイト",
  "ピット", "ブラックピット", "ゼロスーツサムス", "ワリオ", "スネーク", "アイク",
  "ポケモントレーナー", "ゼニガメ", "フシギソウ", "リザードン", "ディディーコング",
  "リュカ", "ソニック", "デデデ", "ピクミン&オリマー", "ピクミン&アルフ", "ルカリオ",
  "ロボット", "トゥーンリンク", "ウルフ", "むらびと", "ロックマン", "Wii Fitトレーナー",
  "ロゼッタ&チコ", "リトル・マック", "ゲッコウガ", "Miiファイター", "Mii格闘タイプ",
  "Mii剣術タイプ", "Mii射撃タイプ", "パルテナ", "パックマン", "ルフレ", "シュルク",
  "クッパJr.", "ダックハント", "リュウ", "ケン", "クラウド", "カムイ", "ベヨネッタ",
  "インクリング", "リドリー", "シモン", "リヒター", "キングクルール", "しずえ",
  "ガオガエン", "パックンフラワー", "ジョーカー", "勇者", "バンジョー&カズーイ",
  "テリー", "ベレト", "ベレス", "ミェンミェン", "スティーブ", "アレックス",
  "ゾンビ", "エンダーマン", "セフィロス", "ホムラ", "ヒカリ", "カズヤ", "ソラ",
] as const;

// 実況で使う基本操作・対戦用語・大会用語。
export const SMASH_TECH_TERMS = [
  "スマブラ", "スマブラSP", "大乱闘スマッシュブラザーズ", "ファイター", "キャラ相性",
  "キャラランク", "ティア表", "メインキャラ", "サブキャラ", "持ちキャラ",
  "弱攻撃", "弱", "弱連", "ダッシュ攻撃", "DA", "横強", "上強", "下強",
  "横スマッシュ", "横スマ", "上スマッシュ", "上スマ", "下スマッシュ", "下スマ",
  "スマッシュ攻撃", "スマッシュホールド", "通常空中攻撃", "空N", "空中ニュートラル",
  "前空中攻撃", "空前", "後空中攻撃", "空後", "上空中攻撃", "空上", "下空中攻撃", "空下",
  "つかみ", "掴み", "つかみ攻撃", "前投げ", "後投げ", "上投げ", "下投げ",
  "通常必殺ワザ", "NB", "横必殺ワザ", "横B", "上必殺ワザ", "上B",
  "下必殺ワザ", "下B", "最後の切りふだ", "切りふだ", "必殺ワザ",
  "小ジャンプ", "大ジャンプ", "二段ジャンプ", "空中ジャンプ", "急降下",
  "最速空中攻撃", "反転空後", "引き小ジャンプ", "振り向きつかみ", "ダッシュガード",
  "ガードキャンセル", "ガーキャン", "シールドキャンセル", "ジャストシールド",
  "ジャスガ", "パリィ", "シールド", "シールド耐久値", "シールドブレイク",
  "ガード漏れ", "ガード解除", "回避", "その場回避", "前回避", "後ろ回避", "空中回避",
  "崖つかまり", "崖上がり", "その場上がり", "回避上がり", "攻撃上がり", "ジャンプ上がり",
  "崖離し", "崖奪い", "崖狩り", "崖展開", "復帰", "復帰阻止", "復帰ルート",
  "着地", "着地狩り", "着地隙", "受け身", "受け身展開", "ダウン連",
  "コンボ", "コンボ始動", "コンボ火力", "確定コンボ", "即死コンボ", "連係",
  "確定反撃", "反確", "暴れ", "差し返し", "差し込み", "置き技", "牽制",
  "読み合い", "ジャンプ読み", "回避読み", "暴れ潰し", "ライン", "ライン有利",
  "ライン回復", "ニュートラル", "差し合い", "立ち回り", "間合い管理",
  "撃墜", "バースト", "早期撃墜", "撃墜択", "撃墜拒否", "復帰距離",
  "メテオ", "メテオスマッシュ", "ふっとび", "ふっとび率", "ベクトル", "ベク変",
  "ベクトル変更", "DI", "SDI", "ヒットストップ", "ヒットストップずらし", "ずらし",
  "ヒット確認", "ヒットボックス", "当たり判定", "喰らい判定", "攻撃判定",
  "無敵", "無敵時間", "スーパーアーマー", "アーマー", "発生フレーム",
  "全体フレーム", "持続フレーム", "後隙", "着地隙", "有利フレーム", "不利フレーム",
  "確定数", "ワンパターン相殺", "OP相殺", "OP", "OP補正", "ほかほか補正",
  "蓄積ダメージ", "ダメージレース", "撃墜演出", "ストック", "残りストック",
  "タイムアップ", "サドンデス", "自滅", "事故", "復帰ミス", "受け身ミス",
  "オフ大会", "オンライン大会", "トーナメント", "BO3", "BO5", "1on1", "タイマン",
  "フレンド戦", "専用部屋", "VIP", "世界戦闘力", "戦闘力", "レート", "マッチング",
  "メタゲーム", "カウンターピック", "ステージピック", "ステージ拒否", "ポケット",
  "相性表", "五分", "有利カード", "不利カード", "ダイヤグラム",
] as const;

// キャラクター固有の必殺ワザ・代表的な技名。
export const SMASH_SPECIAL_MOVES = [
  "ファイアボール", "スーパージャンプパンチ", "スーパーマント", "ポンプ",
  "ジャイアントパンチ", "ドンキーヘッドバット", "スピニングコング", "ハンドスラップ",
  "勇者の弓", "ブーメラン", "回転斬り", "リモコンバクダン", "チャージショット",
  "ミサイル", "スクリューアタック", "ボム", "たまご産み", "ごろごろたまご",
  "たまご投げ", "ヒップドロップ", "すいこみ", "ファイナルカッター", "ストーン",
  "ハンマー", "ブラスター", "フォックスイリュージョン", "ファイアフォックス",
  "リフレクター", "でんげき", "ロケットずつき", "でんこうせっか", "かみなり",
  "ルイージロケット", "ルイージサイクロン", "オバキューム", "PKフラッシュ",
  "PKファイヤー", "PKサンダー", "サイマグネット", "ファルコンパンチ",
  "ファルコンナックル", "ファルコンダイブ", "ブルーファルコン", "ころがる",
  "はたく", "うたう", "ねむる", "キノピオガード", "ピーチボンバー",
  "ピーチパラソル", "野菜引っこ抜き", "クッパブレス", "ダイビングプレス",
  "スピニングシェル", "クッパドロップ", "アイスショット", "トルネードハンマー",
  "仕込針", "跳魚", "浮身", "炸裂丸", "ネールの愛", "ディンの炎", "フロルの風",
  "ファントムアタック", "カプセル", "スーパーシーツ", "ドクタートルネード",
  "ファルコビジョン", "ファイアバード", "シールドブレイカー",
  "マーベラスコンビネーション", "ドルフィンスラッシュ", "カウンター",
  "炎の弓矢", "爆弾", "魔人拳", "炎獄握", "雷神掌", "シャドーボール",
  "ねんりき", "テレポート", "かなしばり", "エクスプロージョン", "ブレイザー",
  "ジャッジ", "マッハトルネイド", "ドリルラッシュ", "シャトルループ",
  "ディメンションマント", "パルテナの神弓", "豪腕ダッシュアッパー",
  "飛翔の奇跡", "衛星ガーディアンズ", "パラライザー", "プラズマウィップ",
  "ブーストキック", "フリップジャンプ", "ワリオかみつき", "ワリオバイク",
  "コークスクリュー", "ワリオっぺ", "手榴弾", "リモコンミサイル",
  "サイファー", "C4爆弾", "迫撃砲", "噴火", "居合斬り", "天空",
  "ピーナッツ・ポップガン", "モンキーフリップ", "バレルジェット", "バナナのかわ",
  "PKフリーズ", "スピンチャージ", "スピンダッシュ", "クイックステップ",
  "ホーミングアタック", "ジェットハンマー", "ゴルドー投げ", "スーパーデデデジャンプ",
  "ピクミン投げ", "ピクミン整列", "はどうだん", "はっけい", "しんそく",
  "かげぶんしん", "ロボビーム", "アームスピン", "ロケット", "ジャイロ",
  "クローブラスター", "ウルフフラッシュ", "ウルフシュート", "ハニワくんロケット",
  "ボーリングのたま", "タネ植え", "メタルブレード", "クラッシュボム", "ラッシュコイル",
  "太陽礼拝", "ヘディング", "燃焼フープダンス", "腹式呼吸", "チコシュート",
  "気合ストレート", "ジョルトブロー", "ライジングアッパーカット", "KOアッパーカット",
  "みずしゅりけん", "かげうち", "みずばしら", "ハイドロポンプ", "フルーツターゲット",
  "パックンジャンプ", "消火栓", "サンダー", "エルサンダー", "ギガファイア",
  "トロン", "エルウインド", "リザイア", "モナドアーツ", "バックスラッシュ",
  "クラウンキャノン", "カートダッシュ", "メカクッパ", "トリックショット",
  "クレー射撃", "波動拳", "昇竜拳", "竜巻旋風脚", "セービングアタック",
  "鎖骨割り", "稲妻かかと割り", "破晄撃", "凶斬り", "クライムハザード",
  "リミットチャージ", "画竜点睛", "超究武神覇斬", "竜穿射", "跳槍突",
  "翔竜翼", "反竜化", "バレットクライマックス", "ヒールスライド",
  "アフターバーナーキック", "ウィッチタイム", "スプラシューター",
  "スプラローラー", "スプラッシュボム", "スーパージャンプ", "リドリーブレス",
  "グラビングスクラッチ", "斧", "クロス", "聖水", "アルカードシールド",
  "パイレーツキャノン", "王冠投げ", "ボディカウンター", "ダッシュワープ",
  "釣り竿", "バルーントリップ", "クラッカー", "DDラリアット", "ロープスイング",
  "クロスチョップ", "リベンジ", "シューリンガン", "ポイズンブレス",
  "ロングレンジパックン", "ガン", "エイハ", "ワイヤーアクション", "反逆ガード",
  "アルセーヌ", "メラ", "ギラ", "イオ", "デイン", "ザラキ", "マダンテ",
  "ルーラ", "パルプンテ", "ワンダーウィング", "タマゴミサイル", "ショックジャンプ",
  "パワーウェイブ", "バーンナックル", "クラックシュート", "ライジングタックル",
  "パワーゲイザー", "バスターウルフ", "魔槍アラドヴァル", "天帝の剣", "破裂の槍",
  "アイムール", "アームチェンジ", "ドラゴン", "メガボルト", "ホットリング",
  "ブロック生成", "トロッコ", "エリトラ", "金床", "TNT", "採掘",
  "閃光", "シャドウフレア", "一閃", "獄門", "スーパーノヴァ",
  "フレイムノヴァ", "ブレイズエンド", "プロミネンスリボルト",
  "ライトニングバスター", "フォトンエッジ", "パニッシュメントレイ",
  "デビルブラスター", "デビルフィスト", "デビルウィング", "最速風神拳",
  "風神ステップ", "ファイガ", "ブリザガ", "サンダガ", "エアスライド",
] as const;

export const SMASH_STAGES_AND_ITEMS = [
  "終点", "戦場", "小戦場", "ポケモンスタジアム2", "ポケスタ2", "村と街",
  "すま村", "カロスポケモンリーグ", "ホロウバスティオン", "北の大空洞",
  "ヨースター島", "ピーチ城", "ドルピックタウン", "いにしえっぽい王国",
  "ルイージマンション", "オルディン大橋", "コーネリア", "惑星ゼーベス",
  "グリーンヒルゾーン", "攻城戦", "天空界", "マリオギャラクシー",
  "すれちがい伝説", "エレクトロプランクトン", "ウーフーアイランド",
  "アイテムなし", "終点化", "戦場化", "ステージギミックなし", "チャージ切りふだなし",
  "ストック制", "タイム制", "体力制", "二人乱闘", "チーム乱闘", "団体戦",
  "モンスターボール", "マスターボール", "スマッシュボール", "アシストフィギュア",
  "ドラグーン", "ジェネシス", "ホームランバット", "ハンマー", "ゴールデンハンマー",
  "スーパースター", "緑ブロック", "ボムへい", "スマートボム", "サッカーボール",
  "バナナのかわ", "ボムチュウ", "キラー", "スーパースコープ", "ビームソード",
  "レイガン", "リップステッキ", "激辛カレーライス", "サンダー", "ワープスター",
] as const;

export const STREAMING_CAPTION_TERMS = [
  "OBS", "OBS Studio", "Xcord", "YouTube", "YouTube Studio", "LiveKit",
  "ライブ配信", "ゲーム実況", "生配信", "アーカイブ", "切り抜き", "同時視聴",
  "配信画面", "配信タイトル", "配信タグ", "配信者", "視聴者", "リスナー",
  "コメント欄", "チャット欄", "スパチャ", "スーパーチャット", "登録者数",
  "チャンネル登録", "高評価", "サムネイル", "オーバーレイ", "シーン切り替え",
  "ソース", "キャプチャーボード", "キャプボ", "Mirabox", "HSV321",
  "Nintendo Switch", "Switch", "スイッチ", "ゲーム音", "マイク音", "ミキサー",
  "音声ミキサー", "音声入力", "音声出力", "モニタリング", "遅延", "音ズレ",
  "ノイズ抑制", "コンプレッサー", "リミッター", "イコライザー", "ゲイン",
  "指向性", "単一指向性", "サンプルレート", "ビットレート", "フレームレート",
  "1080p", "60fps", "720p", "CQP", "QuickSync", "H.264", "NVENC",
  "Seiren V2 X", "Razer Seiren", "マイクアーム", "ヘッドセット", "イヤホン",
  "イヤモニ", "Wi-Fi", "LAN", "アップロード", "ダウンロード", "OBSプレビュー",
  "縦型配信", "ショート配信", "画面共有", "字幕", "リアルタイム字幕",
  "音声認識", "認識候補", "辞書登録", "ユーザー名", "表示名", "フォロワー",
] as const;

function captionToHiragana(value: string): string {
  return value.replace(/[\u30a1-\u30f6]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0x60),
  );
}
function escapeCaptionRegExp(value: string): string {
  let escaped = "";
  for (const character of value) {
    if ("\\^$.*+?()[]{}|".includes(character)) escaped += "\\";
    escaped += character;
  }
  return escaped;
}

const AUTO_FIGHTER_REPLACEMENTS: Array<[RegExp, string]> = SMASH_FIGHTERS
  .filter((name) => /[\u30a1-\u30f6]/.test(name))
  .map((name): [RegExp, string] => [new RegExp(escapeCaptionRegExp(captionToHiragana(name)), "gi"), name]);

const SMASH_PRONUNCIATION_REPLACEMENTS: Array<[RegExp, string]> = [
  [/だーくサムス|だーくさむす/gi, "ダークサムス"],
  [/どんきーこんぐ|ドンキーコング/gi, "ドンキーコング"],
  [/きゃぷてんふぁるこん|キャプテンファルコン/gi, "キャプテン・ファルコン"],
  [/でぃーでぃーこんぐ|でぃでぃこんぐ|ディーディーコング/gi, "ディディーコング"],
  [/みすたーげーむあんどうぉっち|ミスターゲームアンドウォッチ|ゲームアンドウォッチ/gi, "Mr.ゲーム&ウォッチ"],
  [/ぴくみんあんどおりまー|ぴくみんおりまー/gi, "ピクミン&オリマー"],
  [/ろぜったあんどちこ|ろぜったとちこ/gi, "ロゼッタ&チコ"],
  [/ぜろすーつさむす/gi, "ゼロスーツサムス"],
  [/みーふぁいたー|えむあいあいふぁいたー/gi, "Miiファイター"],
  [/わいふぃっととれーなー/gi, "Wii Fitトレーナー"],
  [/ばんじょーあんどかずーい|ばんじょーかずーい/gi, "バンジョー&カズーイ"],
  [/すまっしゅぶらざーず|だいらんとうすまっしゅぶらざーず/gi, "スマッシュブラザーズ"],
  [/すまぶらすぺしゃる|すまぶらえすぴー/gi, "スマブラSP"],
  [/じゃすとがーど|じゃすとしーるど/gi, "ジャストシールド"],
  [/じゃすが/gi, "ジャスガ"],
  [/がーきゃん/gi, "ガーキャン"],
  [/ふっきそし/gi, "復帰阻止"],
  [/がけがり/gi, "崖狩り"],
  [/べくへん|べくとるへんこう/gi, "ベク変"],
  [/ひっとすとっぷずらし/gi, "ヒットストップずらし"],
  [/くうえぬ/gi, "空N"],
  [/くうぜん/gi, "空前"],
  [/くうこう/gi, "空後"],
  [/くうじょう/gi, "空上"],
  [/くうか/gi, "空下"],
  [/よこすま/gi, "横スマ"],
  [/うえすま|じょうすま/gi, "上スマ"],
  [/したすま/gi, "下スマ"],
  [/よこびー/gi, "横B"],
  [/うえびー/gi, "上B"],
  [/したびー/gi, "下B"],
  [/えぬびー/gi, "NB"],
  [/ふぁるこんぱんち/gi, "ファルコンパンチ"],
  [/はどうけん/gi, "波動拳"],
  [/しょうりゅうけん/gi, "昇竜拳"],
  [/たつまきせんぷうきゃく/gi, "竜巻旋風脚"],
  [/きょうぎり/gi, "凶斬り"],
  [/くらいむはざーど/gi, "クライムハザード"],
  [/がりゅうてんせい/gi, "画竜点睛"],
  [/ちょうきゅうぶしんはざん/gi, "超究武神覇斬"],
  [/さいそくふうじんけん/gi, "最速風神拳"],
  [/ぱわーげいざー/gi, "パワーゲイザー"],
  [/ばすたーうるふ/gi, "バスターウルフ"],
  [/わんだーうぃんぐ/gi, "ワンダーウィング"],
  [/しゃどうふれあ/gi, "シャドウフレア"],
  [/ふぉとんえっじ/gi, "フォトンエッジ"],
  [/でびるぶらすたー/gi, "デビルブラスター"],
];

const SPECIAL_TERM_REPLACEMENTS: Array<[RegExp, string]> = [
  [/すまっしゅぼーる/gi, "スマッシュボール"],
  [/ぽけもんとれーなー/gi, "ポケモントレーナー"],
  [/ひのゆみや/gi, "炎の弓矢"],
  [/かいてんぎり/gi, "回転斬り"],
  [/りもこんばくだん/gi, "リモコンバクダン"],
  [/ちゃーじしょっと/gi, "チャージショット"],
  [/すくりゅーあたっく/gi, "スクリューアタック"],
  [/たまごなげ/gi, "たまご投げ"],
  [/ふぁいなるかったー/gi, "ファイナルカッター"],
  [/どるふぃんすらっしゅ/gi, "ドルフィンスラッシュ"],
  [/まーべらすこんびねーしょん/gi, "マーベラスコンビネーション"],
  [/でぃめんしょんまんと/gi, "ディメンションマント"],
  [/ぱららいざー/gi, "パラライザー"],
  [/ぷらずまうぃっぷ/gi, "プラズマウィップ"],
  [/ぶーすときっく/gi, "ブーストキック"],
  [/わりおっぺ/gi, "ワリオっぺ"],
  [/ぴーなっつぽっぷがん/gi, "ピーナッツ・ポップガン"],
  [/ばななのかわ/gi, "バナナのかわ"],
  [/もなどあーつ/gi, "モナドアーツ"],
  [/たいようれいはい/gi, "太陽礼拝"],
  [/すぷらろーらー/gi, "スプラローラー"],
  [/はいどろぽんぷ/gi, "ハイドロポンプ"],
  [/ふるーつたーげっと/gi, "フルーツターゲット"],
  [/しょうかせん/gi, "消火栓"],
  [/あるせーぬ/gi, "アルセーヌ"],
  [/ぱるぷぷる/gi, "パルプンテ"],
  [/くらっくしゅーと/gi, "クラックシュート"],
  [/らいじんぐたっくる/gi, "ライジングタックル"],
  [/あいむーる/gi, "アイムール"],
  [/ほっとりんぐ/gi, "ホットリング"],
  [/ふれいむのば/gi, "フレイムノヴァ"],
  [/ぷろみねんすりぼると/gi, "プロミネンスリボルト"],
  [/ふうじんすてっぷ/gi, "風神ステップ"],
  [/えありすらいど/gi, "エアスライド"],
];

const CAPTION_CANONICAL_TERMS = [...new Set<string>([
  ...SMASH_FIGHTERS,
  ...SMASH_TECH_TERMS,
  ...SMASH_SPECIAL_MOVES,
  ...SMASH_STAGES_AND_ITEMS,
  ...STREAMING_CAPTION_TERMS,
])];

export type CaptionRecognitionHint = { phrase: string; boost: number };

// 配信者名・参加者名を最優先し、次にゲーム用語・技名・ファイター名を渡す。
// 数千語を一括送信しないように上限を設ける。かな読みも一部追加する。
export function normalizeCaptionNameHints(values: unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const name = normalizeCaptionRaw(value).replace(/[\x00-\x1f\x7f]/g, "").slice(0, 48);
    if (name.length < 2 || /^(https?:|www\.)/i.test(name)) continue;
    const key = name.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= 24) break;
  }
  return out;
}

function sampleCaptionTerms<T>(terms: readonly T[], max: number): T[] {
  if (terms.length <= max) return [...terms];
  if (max <= 1) return terms.length ? [terms[0]] : [];
  const sampled: T[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < max; i++) {
    const index = Math.round((i * (terms.length - 1)) / (max - 1));
    if (!seen.has(index)) { seen.add(index); sampled.push(terms[index]); }
  }
  return sampled;
}

// 配信者名・参加者名を最優先し、全ファイター名と幅広い技・対戦・配信用語を渡す。
// 固有名詞辞書自体は全件を候補選択にも利用し、ブラウザヒントは偏りすぎない量に調整。
export function buildCaptionRecognitionHints(
  dynamicTerms: string[] = [],
  limit = 260,
): CaptionRecognitionHint[] {
  const cap = Math.max(1, Math.min(360, Math.floor(limit) || 260));
  const out: CaptionRecognitionHint[] = [];
  const seen = new Set<string>();
  const add = (raw: string, boost: number, addReading = false) => {
    const phrase = normalizeCaptionRaw(raw).slice(0, 48);
    if (phrase.length < 2 || seen.has(phrase.toLocaleLowerCase())) return;
    if (/^[\s\p{P}\p{S}]+$/u.test(phrase)) return;
    seen.add(phrase.toLocaleLowerCase());
    out.push({ phrase, boost });
    if (addReading) {
      const reading = captionToHiragana(phrase);
      if (reading !== phrase && reading.length >= 2 && !seen.has(reading.toLocaleLowerCase())) {
        seen.add(reading.toLocaleLowerCase());
        out.push({ phrase: reading, boost: Math.max(1.5, boost - 0.5) });
      }
    }
  };

  for (const term of normalizeCaptionNameHints(dynamicTerms)) add(term, 7.0, true);
  for (const term of SMASH_FIGHTERS) add(term, 5.2, true);
  for (const term of sampleCaptionTerms(SMASH_TECH_TERMS, 35)) add(term, 4.8);
  for (const term of sampleCaptionTerms(SMASH_SPECIAL_MOVES, 45)) add(term, 4.4);
  for (const term of sampleCaptionTerms(SMASH_STAGES_AND_ITEMS, 14)) add(term, 3.4);
  for (const term of sampleCaptionTerms(STREAMING_CAPTION_TERMS, 14)) add(term, 2.8);

  return out.slice(0, cap);
}

export function getCaptionVocabularyStats() {
  return {
    fighters: SMASH_FIGHTERS.length,
    techTerms: SMASH_TECH_TERMS.length,
    specialMoves: SMASH_SPECIAL_MOVES.length,
    stagesAndItems: SMASH_STAGES_AND_ITEMS.length,
    streamingTerms: STREAMING_CAPTION_TERMS.length,
    canonicalTerms: CAPTION_CANONICAL_TERMS.length,
  };
}


// ゲーム用語・固有名詞の誤認識辞書。認識結果はひらがな/カタカナ混じりで
// 返ることが多いので、代表的な崩れ方を正しい表記へ寄せる。
// 普通の文を壊さないよう、短い断片だけの置換は文脈付きに限定する。
const DICTIONARY: Array<[RegExp, string]> = [
  [/えっくすこーど|エックスコード|xcord/gi, "xcord"],
  [/おーびーえす|OBS配信/g, "OBS配信"],
  [/らいぶきっと/g, "LiveKit"],
  [/てとりす|テトリス99|てと99/g, "テトリス"],
  [/すまぶら|スマッシュブラザーズ|大乱闘スマッシュ/g, "スマブラ"],
  [/ふぉーとないと|ふぉとな|フォトナ/g, "フォートナイト"],
  [/まいんくらふと|まいくら/g, "マイクラ"],
  [/えーぺっくす|えぺ(?![っ])/g, "エーペックス"],
  [/ばろらんと/g, "VALORANT"],
  [/すぷらとぅーん|すぷら(?![っ])/g, "スプラトゥーン"],
  [/ぽけもん/g, "ポケモン"],
  [/あつもり|どうぶつの森/g, "あつ森"],
  [/りずむげーむ|音ゲー/g, "リズムゲーム"],
  [/せんとうりょく/g, "戦闘力"],
  [/おじゃまらいん|お邪魔ライン/g, "おじゃまライン"],
  [/てぃーすぴん|Tスピン/g, "Tスピン"],
  [/てぃーえすでぃー/g, "TSD"],
  [/れんさ|REN/g, "連鎖"],
  [/ぜんけし|パーフェクトクリア/g, "全消し"],
  [/ほーるど/g, "ホールド"],
  [/ねくすと/g, "NEXT"],
  [/ぴんぐ/g, "ping"],
  [/らぐ(?![ら])/g, "ラグ"],
  [/えふぴーえす/g, "FPS"],
  [/はいしん/g, "配信"],
  [/じまく/g, "字幕"],
  [/こめんと/g, "コメント"],
  [/ふぉろー/g, "フォロー"],
  [/ありがと(?![う])/g, "ありがとう"],
  [/おはよ(?![う])/g, "おはよう"],
  [/こんばんわ/g, "こんばんは"],
  [/こんにちわ/g, "こんにちは"],
  [/すごい(?=[。！？!?\s]|$)/g, "すごい"],
];

const KNOWN_TERMS = [...new Set([
  ...CAPTION_CANONICAL_TERMS,
  "xcord", "OBS", "LiveKit", "テトリス", "フォートナイト", "マイクラ",
  "エーペックス", "VALORANT", "スプラトゥーン", "ポケモン", "あつ森",
  "リズムゲーム", "戦闘力", "おじゃまライン", "Tスピン", "連鎖", "全消し",
  "配信", "字幕", "コメント", "フォロー",
])];

export function applyCaptionDictionary(text: string): string {
  let out = text;
  for (const [pattern, replacement] of DICTIONARY) out = out.replace(pattern, replacement);
  // 複合語・固有技の読みを、短いファイター名の部分一致より先に確定させる。
  for (const [pattern, replacement] of SMASH_PRONUNCIATION_REPLACEMENTS) out = out.replace(pattern, replacement);
  for (const [pattern, replacement] of SPECIAL_TERM_REPLACEMENTS) out = out.replace(pattern, replacement);
  for (const [pattern, replacement] of AUTO_FIGHTER_REPLACEMENTS) out = out.replace(pattern, replacement);
  return out;
}

export function normalizeCaptionRaw(raw: string): string {
  return (raw || "")
    .normalize("NFKC")
    .replace(/[ \t\r\n]+/g, " ")
    .replace(/([、。！？!?])\1+/g, "$1")
    .replace(/\s+([、。！？!?])/g, "$1")
    .replace(/([、。])\s+/g, "$1")
    .trim();
}

// ノイズで拾った短い断片かどうか。確定結果でもこれらは出さない。
export function isNoiseFragment(text: string, confidence?: number): boolean {
  const t = normalizeCaptionRaw(text);
  if (!t) return true;
  if (/^[、。！？!?・…ー〜\s]+$/.test(t)) return true;
  if (t.length === 1 && /[あいうえおっ]/.test(t)) return true;
  if (/^(.)\1{2,}$/.test(t)) return true;
  if (/^(えー+|あのー+|うーん|んー+)$/.test(t)) return true;
  if (typeof confidence === "number" && confidence > 0 && confidence < 0.35 && t.length <= 3) return true;
  if (typeof confidence === "number" && confidence > 0 && confidence < 0.18 && t.length <= 6) return true;
  return false;
}

function knownTermScore(text: string): number {
  // ひらがなに崩れた固有名詞も、辞書補正後の表記で照合する。
  const cleaned = applyCaptionDictionary(normalizeCaptionRaw(text));
  let score = 0;
  for (const term of KNOWN_TERMS) if (cleaned.includes(term)) score += 0.035;
  return Math.min(score, 0.42);
}

function contextScore(text: string, context: string): number {
  if (!context) return 0;
  const cleaned = applyCaptionDictionary(normalizeCaptionRaw(text));
  let score = 0;
  for (const term of KNOWN_TERMS) {
    if (context.includes(term) && cleaned.includes(term)) score += 0.06;
  }
  // 直前と同じ文を繰り返す候補は、再開時の重複として下げる。
  const compact = (s: string) => s.replace(/[、。！？!?\s]/g, "");
  if (compact(cleaned).length >= 4 && compact(context).endsWith(compact(cleaned))) score -= 0.25;
  return score;
}

// 音声認識の候補から最良を選ぶ。信頼度だけでなく、既知用語・文脈・
// ノイズらしさ・長さの妥当性で採点する。Chromeはconfidenceが0の
// こともあるため、その場合は用語と長さで判断する。
export function chooseBestCaptionAlternative(
  alternatives: CaptionAlternative[],
  context = "",
  preferredTerms: string[] = [],
): CaptionAlternative {
  const list = alternatives.filter((a) => normalizeCaptionRaw(a.transcript));
  if (list.length === 0) return { transcript: "", confidence: 0 };
  let best = list[0];
  let bestScore = -Infinity;
  list.forEach((alt, index) => {
    const text = normalizeCaptionRaw(alt.transcript);
    const confidence = typeof alt.confidence === "number" && alt.confidence > 0 ? alt.confidence : 0.45;
    let score = confidence;
    score += knownTermScore(text);
    const normalizedCandidate = applyCaptionDictionary(text);
    // 正規表記と同点になった誤認識かな候補は、最初から正しい候補より少し下げる。
    // 後段のcleanCaptionTextで補正はできるが、候補段階では「最初から正しい表記」を優先する。
    if (normalizedCandidate !== text) score -= 0.08;
    score += contextScore(text, context);
    // 現在の配信者名・参加者名・チャット名が候補に含まれる場合は優先する。
    for (const name of preferredTerms) {
      const key = normalizeCaptionRaw(name);
      if (key.length >= 2 && (normalizedCandidate.includes(key) || text.includes(captionToHiragana(key)))) {
        score += 0.18;
      }
    }
    if (isNoiseFragment(text, alt.confidence)) score -= 0.6;
    if (text.length >= 4 && text.length <= 80) score += 0.04;
    if (text.length > 120) score -= 0.08;
    // 同点なら認識エンジンの第一候補を優先する。
    score -= index * 0.01;
    if (score > bestScore) { bestScore = score; best = alt; }
  });
  return best;
}

// 確定文に句読点を補う。途中結果には付けない（ちらつくため）。
export function punctuateFinal(text: string): string {
  let t = normalizeCaptionRaw(text);
  if (!t) return t;
  // 読点は接続の語の「後ろ」に打つ（以前は前に打っていて「どこ、から」
  // 「なん、でも」のように語の途中が割れた）。語中で誤爆しやすい
  // 「から」「でも」「たら」「なら」は文末形に続く場合だけ対象にし、
  // 後ろに3文字以上続くときだけ打つ（「けどね」などの文末助詞は割らない）。
  t = t.replace(
    /(ですけど|ますけど|ですけれど|ますけれど|ですが|ますが|だけど|だけれど|けれど|けど|ですから|ますから|だから|なので|なのに|ので|のに)(?=[^\s、。！？]{3,})/g,
    "$1、",
  );
  // 文頭の接続詞の前に句点を打つのは、直前が文末形のときだけ。
  // 「あと」「まず」は「あとで」「まずは」の一部になるため対象外。
  t = t.replace(
    /(です|ます|ました|でした|ません|でしょう|だよ|だね|よ|ね)(そして|それから|それで|次に)(?=[^\s、。！？])/g,
    "$1。$2",
  );
  if (/[。！？!?]$/.test(t)) return t;
  if (/(か|かな|だろうか|ですか|ますか|ないの|なの|なんで|どうして|どこ|いつ|だれ|誰)$/.test(t) && t.length >= 3) return `${t}？`;
  if (/(すごい|やばい|きた|勝った|負けた|できた|終わった|ありがとう|おはよう|こんばんは|こんにちは)$/.test(t) && t.length <= 24) return `${t}！`;
  if (/(です|ます|だよ|だね|だな|かも|する|した|しよう|たい|ない|ある|いる|おう|ええ|うん|はい)$/.test(t)) return `${t}。`;
  if (t.length >= 8) return `${t}。`;
  return t;
}

export function cleanCaptionText(raw: string, opts: { final: boolean; confidence?: number }): string {
  let t = normalizeCaptionRaw(raw);
  if (!t) return "";
  t = applyCaptionDictionary(t);
  // 同じ短い語の連続重複だけ落とす（「はいはい」は残す）。
  t = t.replace(/(.{4,}?)\1+/g, "$1");
  if (opts.final) {
    if (isNoiseFragment(t, opts.confidence)) return "";
    t = punctuateFinal(t);
  } else if (isNoiseFragment(t)) {
    return "";
  }
  return t.slice(0, 200);
}

const compactCaption = (s: string) => normalizeCaptionRaw(s).replace(/[、。！？!?\s]/g, "");

// 認識再開時に前回の末尾をもう一度拾う重複を落とす。
// previousの末尾とnextの先頭が重なっていれば、重なり分を削る。
export function dedupeCaptionOverlap(previous: string, next: string): string {
  const prev = compactCaption(previous);
  const nxt = normalizeCaptionRaw(next);
  const compactNext = compactCaption(nxt);
  if (!prev || !compactNext) return nxt;
  if (prev.endsWith(compactNext)) return "";
  const maxOverlap = Math.min(prev.length, compactNext.length, 40);
  for (let len = maxOverlap; len >= 4; len--) {
    if (prev.endsWith(compactNext.slice(0, len))) {
      // 元テキスト側で同じ文字数だけ削る（句読点差は許容）。
      let removed = 0;
      let i = 0;
      while (i < nxt.length && removed < len) {
        if (!/[、。！？!?\s]/.test(nxt[i])) removed++;
        i++;
      }
      return normalizeCaptionRaw(nxt.slice(i).replace(/^[、。！？!?\s]+/, ""));
    }
  }
  return nxt;
}

// interimが急に短くなってチラつく場合は、直前の表示を保つ。
export function stabilizeInterim(previous: string, next: string): string {
  const prev = normalizeCaptionRaw(previous);
  const nxt = normalizeCaptionRaw(next);
  if (!nxt) return prev;
  if (!prev) return nxt;
  if (nxt.length < prev.length * 0.45 && prev.startsWith(nxt.slice(0, Math.min(4, nxt.length)))) return prev;
  return nxt;
}

function latestReadableSegment(text: string, maxTotal: number): string {
  const t = normalizeCaptionRaw(text);
  if (t.length <= maxTotal) return t;
  const tail = t.slice(t.length - maxTotal);
  // 文・節の切れ目から始める。語の途中から始まる字幕を避ける。
  const boundary = Math.max(
    tail.lastIndexOf("。"), tail.lastIndexOf("！"), tail.lastIndexOf("？"),
    tail.lastIndexOf("、"),
  );
  if (boundary >= 0 && boundary < tail.length - 4) return tail.slice(boundary + 1).trim();
  return tail.trim();
}

// 字幕を最大2行に割る。句読点・助詞の後ろを優先して切り、
// 長すぎる文は最新の読み切れる部分だけを見せる。
export function splitCaptionLines(text: string, maxCharsPerLine = 20): string[] {
  const t = normalizeCaptionRaw(text);
  if (!t) return [];
  if (t.length <= maxCharsPerLine) return [t];
  const body = latestReadableSegment(t, maxCharsPerLine * 2);
  if (body.length <= maxCharsPerLine) return [body];
  const mid = Math.ceil(body.length / 2);
  let cut = -1;
  let bestDistance = Infinity;
  for (let i = 4; i < body.length - 2; i++) {
    if (!/[、。！？はがをにへとでも]/.test(body[i - 1])) continue;
    const distance = Math.abs(i - mid);
    if (distance < bestDistance) { bestDistance = distance; cut = i; }
  }
  if (cut <= 0) cut = mid;
  return [body.slice(0, cut).trim(), body.slice(cut).trim()].filter(Boolean);
}

// 確定字幕の表示時間。短い相づちは短く、長い文は読み切れる長さ。
export function captionDisplayMs(text: string): number {
  const len = normalizeCaptionRaw(text).length;
  if (len <= 4) return 2600;
  return Math.min(9000, Math.max(3600, 2400 + len * 150));
}

export const CAPTION_SIZES = [
  { id: "s", label: "小", className: "text-base sm:text-lg", maxChars: 26 },
  { id: "m", label: "中", className: "text-xl sm:text-2xl lg:text-[28px]", maxChars: 20 },
  { id: "l", label: "大", className: "text-2xl sm:text-3xl lg:text-4xl", maxChars: 16 },
  { id: "xl", label: "特大", className: "text-3xl sm:text-4xl lg:text-5xl", maxChars: 12 },
] as const;
export type CaptionSizeId = (typeof CAPTION_SIZES)[number]["id"];
