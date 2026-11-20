// リズムゲームの黄色いキーポイントノーツ (各曲の決め手の瞬間)。
// 通常ノーツと別色 (黄色/金色) で描き、叩いたときにより強くシャンと鳴る。
// データは曲ごとの譜面時刻 (ms、generateChart と同じ時刻基準:
// audio.currentTime*1000 - offsetMs) のリスト。時刻は音声から実測し、
// 16 分グリッドに合わせた値 (歌詞のタイミングとオンセット強度で照合済み)。
// rhythmCharts.ts / rhythmOnsets.ts には触らず、ここだけを見る。
// 譜面への適用は applyKeyPoints (RhythmGame.tsx の charts メモで呼ぶ)。
// キーポイントは各曲の象徴的なフレーズだけに絞る (指には限界があるため、
// 譜面全体を難しくしない)。
import type { RhythmChart, RhythmNote, RhythmSong } from "./rhythmCharts";

export interface RhythmKeyPoint {
  /** 譜面時刻 (ms)。 */
  timeMs: number;
  /** なんの音か (デバッグ・レポート用)。 */
  label: string;
}

export const RHYTHM_KEY_POINTS: Record<string, RhythmKeyPoint[]> = {
  // ILLIT「Magnetic」(131 BPM): 各サビの頭の「You, you, you, you」
  // (4分音符×4)。音声のフラックス実測で 4 拍の強いピークが
  // ステップ 290/294/298/302 (ch1)、802/806/810/814 (ch2)、
  // 1090/1094/1098/1102 (ch3) にあることを確認済み。
  // (LRC の行頭 36.94/95.36/128.32s とも一致。)
  magnetic: [
    { timeMs: 36870, label: "ch1 You 1" },
    { timeMs: 37328, label: "ch1 You 2" },
    { timeMs: 37786, label: "ch1 You 3" },
    { timeMs: 38244, label: "ch1 You 4" },
    { timeMs: 95496, label: "ch2 You 1" },
    { timeMs: 95954, label: "ch2 You 2" },
    { timeMs: 96412, label: "ch2 You 3" },
    { timeMs: 96870, label: "ch2 You 4" },
    { timeMs: 128473, label: "ch3 You 1" },
    { timeMs: 128931, label: "ch3 You 2" },
    { timeMs: 129389, label: "ch3 You 3" },
    { timeMs: 129847, label: "ch3 You 4" },
  ],
  // ILLIT「It's Me」(147 BPM): サビの「It's me」×5 (2サビ分) + アウトロ1。
  // 「てんてん ててて」の点々と刻むボーカル。音声のフラックス実測 +
  // LRC (45.19/48.40/51.73/54.86/58.26、103.90/107.27/110.78/113.61/
  // 117.07、126.75s) で照合済み。
  "its-me": [
    { timeMs: 45102, label: "ch1 It's me 1" },
    { timeMs: 48367, label: "ch1 It's me 2" },
    { timeMs: 51633, label: "ch1 It's me 3" },
    { timeMs: 54694, label: "ch1 Me, me" },
    { timeMs: 57959, label: "ch1 It's me 4" },
    { timeMs: 103878, label: "ch2 It's me 1" },
    { timeMs: 107143, label: "ch2 It's me 2" },
    { timeMs: 110612, label: "ch2 It's me 3" },
    { timeMs: 113469, label: "ch2 Me, me" },
    { timeMs: 116939, label: "ch2 It's me 4" },
    { timeMs: 126531, label: "outro It's me" },
  ],
  // aespa「Whiplash」(126 BPM): サビの「Whip-whiplash」フレーズの頭。
  // 各フレーズの最初の "Whip" (LRC 54.68/58.50/62.24/65.91、167.08/170.81/
  // 174.64/178.42s とフラックス実測で照合。ステップ 422/454/486/516、
  // 1366/1396/1430/1462)。
  "aespa-whiplash": [
    { timeMs: 54048, label: "ch1 Whip 1" },
    { timeMs: 57857, label: "ch1 Whip 2" },
    { timeMs: 61667, label: "ch1 Whip 3" },
    { timeMs: 65238, label: "ch1 Whip 4" },
    { timeMs: 166429, label: "ch2 Whip 1" },
    { timeMs: 170000, label: "ch2 Whip 2" },
    { timeMs: 174048, label: "ch2 Whip 3" },
    { timeMs: 177857, label: "ch2 Whip 4" },
  ],
  // aespa「Supernova」(120 BPM): 「su-su-su-supernova」の 4 拍。
  // "su"×3 (8分刻み) + 着地の "supernova"。ch1 のオンセットレベル
  // (5/3/6/4) とフラックス実測で 4 拍を確認。ch2/ch3 は同じフレーズ。
  // ステップ 260/262/264/266、642/644/646/648、930/932/934/936。
  "aespa-supernova": [
    { timeMs: 36500, label: "ch1 su 1" },
    { timeMs: 36750, label: "ch1 su 2" },
    { timeMs: 37000, label: "ch1 su 3" },
    { timeMs: 37250, label: "ch1 supernova" },
    { timeMs: 84250, label: "ch2 su 1" },
    { timeMs: 84500, label: "ch2 su 2" },
    { timeMs: 84750, label: "ch2 su 3" },
    { timeMs: 85000, label: "ch2 supernova" },
    { timeMs: 120250, label: "ch3 su 1" },
    { timeMs: 120500, label: "ch3 su 2" },
    { timeMs: 120750, label: "ch3 su 3" },
    { timeMs: 121000, label: "ch3 supernova" },
  ],
  // Looks Can Kill (130 BPM): 看板フレーズ「Looks can kill」と特徴的な「da-da」チャントの頭。2つが対になって繰り返される曲の核。
  // ステップ 365, 382, 426, 442, 884, 901, 954, 972, 1352, 1404, 1414。
  "ive-looks-can-kill": [
    { timeMs: 45808, label: "Looks can kill 1" },
    { timeMs: 47769, label: "da-da chant 1" },
    { timeMs: 52846, label: "Looks can kill 2" },
    { timeMs: 54692, label: "da-da chant 2" },
    { timeMs: 105692, label: "Looks can kill 3" },
    { timeMs: 107654, label: "da-da chant 3" },
    { timeMs: 113769, label: "Looks can kill 4" },
    { timeMs: 115846, label: "da-da chant 4" },
    { timeMs: 159692, label: "da-da chant 5" },
    { timeMs: 165692, label: "Looks can kill 5" },
    { timeMs: 166846, label: "da-da chant 6" },
  ],
  // ICONIC HEART (150 BPM): サビの「ICONIC HEART」シャウトと、プレコーラスの「come as you are」。
  // 韓国語版の LRC は 2026-11-20 ~19:02 JST に正しい韓国語版 (68行) に差し替え済み。
  // 全9点の時刻は新 LRC の行時刻と 0.08s 以内で一致することを確認済み。
  // ステップ 456, 552, 576, 968, 1064, 1088, 1448, 1544, 1568。
  "h2h-iconic-heart": [
    { timeMs: 48800, label: "come as you are 1" },
    { timeMs: 58400, label: "ICONIC HEART (サビ) 1" },
    { timeMs: 60800, label: "ICONIC HEART (シャウト) 1" },
    { timeMs: 100000, label: "come as you are 2" },
    { timeMs: 109600, label: "ICONIC HEART (サビ) 2" },
    { timeMs: 112000, label: "ICONIC HEART (シャウト) 2" },
    { timeMs: 148000, label: "come as you are 3" },
    { timeMs: 157600, label: "ICONIC HEART (サビ) 3" },
    { timeMs: 160000, label: "ICONIC HEART (シャウト) 3" },
  ],
  // ICONIC HEART (Japanese Ver.) (150 BPM): サビの「感じる ICONIC HEART」→「ICONIC HEART」と、最後のウィンク音 (特別ノーツ、譜面時刻 185262)。韓国語版にウィンク音はない。
  // ステップ 612, 636, 1124, 1148, 1604, 1628。
  "h2h-iconic-heart-jp": [
    { timeMs: 64400, label: "feel ICONIC HEART 1" },
    { timeMs: 66800, label: "ICONIC HEART 1" },
    { timeMs: 115600, label: "feel ICONIC HEART 2" },
    { timeMs: 118000, label: "ICONIC HEART 2" },
    { timeMs: 163600, label: "feel ICONIC HEART 3" },
    { timeMs: 166000, label: "ICONIC HEART 3" },
    { timeMs: 185262, label: "wink (最後のウィンク音)" },
  ],
  // Cherish (My Love) (143 BPM): 「ch-ch-ch-ch-cherish my love」のスタッターが曲の象徴。3サビ×2回。
  // ステップ 372, 474, 886, 988, 1265, 1368。
  "cherish": [
    { timeMs: 42378, label: "ch-cherish 1" },
    { timeMs: 53077, label: "ch-cherish 2" },
    { timeMs: 96294, label: "ch-cherish 3" },
    { timeMs: 106993, label: "ch-cherish 4" },
    { timeMs: 136049, label: "ch-cherish 5" },
    { timeMs: 146853, label: "ch-cherish 6" },
  ],
  // Tick-Tack (130 BPM): 「tick-tack」チャントは27回繰り返されるため、各セクションの頭だけ (イントロ・2番・最終)。
  // ステップ 24, 405, 789。
  "tick-tack": [
    { timeMs: 6462, label: "tick-tack intro" },
    { timeMs: 50423, label: "tick-tack ch2" },
    { timeMs: 94731, label: "tick-tack final" },
  ],
  // Lucky Girl Syndrome (121 BPM): 「lucky girl syndrome」は行末の決め手 (行全体の最強フラックスピークで特定) と「yeah, luck」「oh, my girl」。
  // ステップ 226, 613, 874, 77, 464, 940, 924。
  "lucky-girl-syndrome": [
    { timeMs: 31983, label: "yeah luck 1" },
    { timeMs: 79959, label: "yeah luck 2" },
    { timeMs: 112314, label: "oh my girl 1" },
    { timeMs: 13512, label: "lucky girl syndrome 1" },
    { timeMs: 61488, label: "lucky girl syndrome 2" },
    { timeMs: 120496, label: "oh my girl 2" },
    { timeMs: 118512, label: "lucky girl syndrome 3" },
  ],
  // Next Level (109 BPM): 「I'm on the next level」→「Next level」のシャウトと「ooh-wee-ooh」の掛け声。曲の看板フレーズ。
  // ステップ 160, 282, 320, 356, 384, 1155, 1277, 1405, 1507。
  "aespa-next-level": [
    { timeMs: 26422, label: "ooh-wee-ooh 1" },
    { timeMs: 43211, label: "I'm on the next level 1" },
    { timeMs: 48440, label: "Next level 1" },
    { timeMs: 53394, label: "Next level 2" },
    { timeMs: 57248, label: "Next level 3" },
    { timeMs: 163349, label: "ooh-wee-ooh 2" },
    { timeMs: 180138, label: "I'm on the next level 2" },
    { timeMs: 197752, label: "I'm on the next level 3" },
    { timeMs: 211789, label: "Next level final" },
  ],
  // Armageddon (92 BPM): アウトロの「Armageddon」シャウトと「bang chitty bang」「aw wayo wayo」の掛け声。冒頭の Armageddon (2.48s) は譜面開始前 (startMs 5217ms) のため除外。最後の Armageddon (192717ms) はオンセット譜面の終端 (191739ms) を少し過ぎるが音声内 (194s) のため注入で置く。
  // ステップ 160, 232, 546, 618, 968, 1090, 1118, 1150。
  "aespa-armageddon": [
    { timeMs: 31304, label: "bang chitty bang 1" },
    { timeMs: 43043, label: "aw wayo wayo 1" },
    { timeMs: 94239, label: "bang chitty bang 2" },
    { timeMs: 105978, label: "aw wayo wayo 2" },
    { timeMs: 163043, label: "aw wayo wayo 3" },
    { timeMs: 182935, label: "Armageddon 1" },
    { timeMs: 187500, label: "Armageddon 2" },
    { timeMs: 192717, label: "Armageddon 3" },
  ],
  // How Sweet (120 BPM): 「how sweet it tastes」のフレーズ (行末の決め手、行全体の最強フラックスピークで特定)。サビ1とサビ3から各3回。
  // ステップ 333, 364, 394, 1316, 1339, 1373。
  "newjeans-how-sweet": [
    { timeMs: 45625, label: "how sweet it tastes 1" },
    { timeMs: 49500, label: "how sweet it tastes 2" },
    { timeMs: 53250, label: "how sweet it tastes 3" },
    { timeMs: 168500, label: "how sweet it tastes 4" },
    { timeMs: 171375, label: "how sweet it tastes 5" },
    { timeMs: 175625, label: "how sweet it tastes 6" },
  ],
  // Super Shy (150 BPM): 「I'm super shy, super shy」と「but wait a minute while i make you mine」。
  // ステップ 91, 113, 219, 604, 625, 731, 987, 1115。
  "newjeans-super-shy": [
    { timeMs: 12300, label: "I'm super shy 1" },
    { timeMs: 14500, label: "but wait a minute 1" },
    { timeMs: 25100, label: "I'm super shy 2" },
    { timeMs: 63600, label: "I'm super shy 3" },
    { timeMs: 65700, label: "but wait a minute 2" },
    { timeMs: 76300, label: "I'm super shy 4" },
    { timeMs: 101900, label: "I'm super shy 5" },
    { timeMs: 114700, label: "I'm super shy 6" },
  ],
  // Ditto (134 BPM): 「oh/so say it ditto」と「ra ta ta ta」チャント、サビ頭「stay in the middle」。
  // ステップ 143, 177, 525, 785, 815, 1165, 1231, 1295, 1327。
  "newjeans-ditto": [
    { timeMs: 19590, label: "oh say it ditto 1" },
    { timeMs: 23396, label: "so say it ditto 1" },
    { timeMs: 62351, label: "ra ta ta ta 1" },
    { timeMs: 91455, label: "oh say it ditto 2" },
    { timeMs: 94813, label: "so say it ditto 2" },
    { timeMs: 133993, label: "ra ta ta ta 2" },
    { timeMs: 141381, label: "stay in the middle" },
    { timeMs: 148545, label: "oh say it ditto 3" },
    { timeMs: 152127, label: "so say it ditto 3" },
  ],
  // After LIKE (125 BPM): 「What's after like?」と「you-ooh and i-i, it's more than like」。
  // ステップ 264, 370, 498, 776, 882, 1138, 1266。
  "ive-after-like": [
    { timeMs: 35520, label: "you-ooh and i-i 1" },
    { timeMs: 48240, label: "What's after like? 1" },
    { timeMs: 63600, label: "What's after like? 2" },
    { timeMs: 96960, label: "you-ooh and i-i 2" },
    { timeMs: 109680, label: "What's after like? 3" },
    { timeMs: 140400, label: "What's after like? 4" },
    { timeMs: 155760, label: "What's after like? 5" },
  ],
  // LOVE DIVE (118 BPM): 「oh, perfect sacrifice」と「love dive」。最終サビの「숨 참고 love dive」の頭と締めも。
  // ステップ 452, 484, 978, 1012, 1086, 1183, 1234, 1266。
  "ive-love-dive": [
    { timeMs: 61525, label: "love dive 1" },
    { timeMs: 65593, label: "oh, perfect sacrifice 1" },
    { timeMs: 128390, label: "love dive 2" },
    { timeMs: 132712, label: "oh, perfect sacrifice 2" },
    { timeMs: 142119, label: "love dive 3" },
    { timeMs: 154449, label: "love dive 4" },
    { timeMs: 160932, label: "love dive 5" },
    { timeMs: 165000, label: "oh, perfect sacrifice 3" },
  ],
  // CHEER UP (115 BPM): 「Cheer up, baby」と「And then baby, cheer up」、「Just get it together」。
  // ステップ 403, 925, 1060, 1071, 1241, 1248, 1365, 1507。
  "twice-cheer-up": [
    { timeMs: 56739, label: "Cheer up, baby 1" },
    { timeMs: 124826, label: "Cheer up, baby 2" },
    { timeMs: 142435, label: "Just get it together 1" },
    { timeMs: 143870, label: "And then baby, cheer up 1" },
    { timeMs: 166043, label: "Just get it together 2" },
    { timeMs: 166957, label: "And then baby, cheer up 2" },
    { timeMs: 182217, label: "Cheer up, baby 3" },
    { timeMs: 200739, label: "And then baby, cheer up 3" },
  ],
  // TT (123 BPM): 「I'm like TT / Just like TT」。曲の看板フレーズ。音源は分割ファイル (.part1/.part2) を連結して実測。
  // ステップ 584, 599, 641, 1190, 1205, 1250, 1568, 1584, 1628。
  "twice-tt": [
    { timeMs: 75122, label: "I'm like TT 1" },
    { timeMs: 76951, label: "Just like TT 1" },
    { timeMs: 82073, label: "I'm like TT 2" },
    { timeMs: 149024, label: "I'm like TT 3" },
    { timeMs: 150854, label: "Just like TT 2" },
    { timeMs: 156341, label: "I'm like TT 4" },
    { timeMs: 195122, label: "I'm like TT 5" },
    { timeMs: 197073, label: "Just like TT 3" },
    { timeMs: 202439, label: "I'm like TT 6" },
  ],
  // FANCY (100 BPM): 「I fancy you」とサビの「Fancy you」。「geogi neo i fancy you」の行は LRC が1秒単位で粗く、行も5秒と長いため「fancy」の音節を特定できず除外。
  // ステップ 116, 436, 923, 1223。
  "twice-fancy": [
    { timeMs: 22200, label: "I fancy you" },
    { timeMs: 70200, label: "Fancy you 1" },
    { timeMs: 143250, label: "Fancy you 2" },
    { timeMs: 188250, label: "Fancy you 3" },
  ],
  // LIKEY (132 BPM): 「Me likey likey likey」と「ドキドキドキ」。イージーでは8箇所すべて注入 (譜面に元々ないため)。
  // ステップ 114, 130, 178, 754, 770, 818, 1666, 1730。
  "twice-likey": [
    { timeMs: 16591, label: "Me likey 1" },
    { timeMs: 18409, label: "Doki doki 1" },
    { timeMs: 23864, label: "Me likey 2" },
    { timeMs: 89318, label: "Me likey 3" },
    { timeMs: 91136, label: "Doki doki 2" },
    { timeMs: 96591, label: "Me likey 4" },
    { timeMs: 192955, label: "Me likey 5" },
    { timeMs: 200227, label: "Me likey 6" },
  ],
  // FEARLESS (104 BPM): 「What you lookin' at?」の3連チャントと「I'm fearless」。
  // ステップ 288, 304, 320, 336, 992, 1008, 1024, 1040。
  "lessera-fearless": [
    { timeMs: 46154, label: "What you lookin' at? 1" },
    { timeMs: 48462, label: "What you lookin' at? 2" },
    { timeMs: 50769, label: "What you lookin' at? 3" },
    { timeMs: 53077, label: "I'm fearless 1" },
    { timeMs: 147692, label: "What you lookin' at? 4" },
    { timeMs: 150000, label: "What you lookin' at? 5" },
    { timeMs: 152308, label: "What you lookin' at? 6" },
    { timeMs: 154615, label: "I'm fearless 2" },
  ],
  // ANTIFRAGILE (105 BPM): 「anti-ti-ti-ti-fragile」のスタッターと「I'm anti(fragile)」。冒頭の 0.39s は譜面開始前 (startMs 4571ms) のため除外。
  // ステップ 2, 400, 418, 451, 867, 898, 1168, 1187, 1219。
  "lessera-antifragile": [
    { timeMs: 4857, label: "Anti-ti-ti-ti 1" },
    { timeMs: 61714, label: "I'm anti(fragile) 1" },
    { timeMs: 64286, label: "Anti-ti-ti-ti 2" },
    { timeMs: 69000, label: "Anti-ti-ti-ti 3" },
    { timeMs: 128429, label: "Anti-ti-ti-ti 4" },
    { timeMs: 132857, label: "Anti-ti-ti-ti 5" },
    { timeMs: 171429, label: "I'm anti(fragile) 2" },
    { timeMs: 174143, label: "Anti-ti-ti-ti 6" },
    { timeMs: 178714, label: "Anti-ti-ti-ti 7" },
  ],
  // BOUNCY (K-HOT CHILLI PEPPERS) (100 BPM): 「Slow it down, make it bouncy」と「지금부터 fly」、「FIX ON!」のシャウト。
  // ステップ 294, 307, 394, 470, 486, 757, 1000, 1013。
  "ateez-bouncy": [
    { timeMs: 48900, label: "Slow it down 1" },
    { timeMs: 50850, label: "Fly 1" },
    { timeMs: 63900, label: "Fly 2" },
    { timeMs: 75300, label: "Slow it down 2" },
    { timeMs: 77700, label: "FIX ON!" },
    { timeMs: 118350, label: "Fly 3" },
    { timeMs: 154800, label: "Slow it down 3" },
    { timeMs: 156750, label: "Fly 4" },
  ],
  // アイドル (166 BPM): 「まさに最強で無敵のアイドル」と「天才的なアイドル様」「一番星」「完全なアイ」「愛してる」(終盤の感情の頂点)。
  // ステップ 92, 604, 668, 800, 1112, 1308, 1557, 2098。
  "yoasobi-idol": [
    { timeMs: 11205, label: "天才的なアイドル様" },
    { timeMs: 57470, label: "完璧で究極のアイドル" },
    { timeMs: 63253, label: "一番星の生まれ変わり" },
    { timeMs: 75181, label: "完全なアイ" },
    { timeMs: 103373, label: "最強で無敵のアイドル 1" },
    { timeMs: 121084, label: "本物のアイ" },
    { timeMs: 143584, label: "最強で無敵のアイドル 2" },
    { timeMs: 192470, label: "愛してる" },
  ],
  // Love 119 (99 BPM): タイトル「one-one-nine」(119番) と「save my life」「emergency love」。
  // ステップ 140, 432, 448, 753, 767, 783, 1025。
  "riize-love-119": [
    { timeMs: 26061, label: "emergency love 1" },
    { timeMs: 70303, label: "one-one-nine 1" },
    { timeMs: 72727, label: "save my life 1" },
    { timeMs: 118939, label: "one-one-nine 2" },
    { timeMs: 121061, label: "save my life 2" },
    { timeMs: 123485, label: "emergency love 2" },
    { timeMs: 160152, label: "save my life 3" },
  ],
  // BOSS (110 BPM): 「you better tell 'em who's the boss」と「i'm a boss」のスタッター。
  // ステップ 228, 258, 644, 675, 896, 912, 964, 1168。
  "a2o-boss": [
    { timeMs: 35455, label: "who's the boss 1" },
    { timeMs: 39545, label: "show 'em who's the boss 1" },
    { timeMs: 92182, label: "who's the boss 2" },
    { timeMs: 96409, label: "show 'em who's the boss 2" },
    { timeMs: 126545, label: "i'm a boss 1" },
    { timeMs: 128727, label: "i'm a boss 2" },
    { timeMs: 135818, label: "who's the boss 3" },
    { timeMs: 163636, label: "i'm a boss 3" },
  ],
  // チャンカパーナ (130 BPM): 「baby チャンチャンチャンカパーナ」のチャント。曲の看板。
  // ステップ 421, 548, 1045, 1175, 1685, 1813。
  "news-chankapana": [
    { timeMs: 52269, label: "チャンカパーナ 1" },
    { timeMs: 66923, label: "チャンカパーナ 2" },
    { timeMs: 124269, label: "チャンカパーナ 3" },
    { timeMs: 139269, label: "チャンカパーナ 4" },
    { timeMs: 198115, label: "チャンカパーナ 5" },
    { timeMs: 212885, label: "チャンカパーナ 6" },
  ],
  // WanteD! WanteD! (160 BPM): 「wow, wanted! wanted!」。4サビ×2回。
  // ステップ 160, 222, 800, 860, 1590, 1652, 1976, 2036。
  "mrs-green-apple-wanted-wanted": [
    { timeMs: 18000, label: "wow, wanted! wanted! 1" },
    { timeMs: 23812, label: "wow, wanted! wanted! 2" },
    { timeMs: 78000, label: "wow, wanted! wanted! 3" },
    { timeMs: 83625, label: "wow, wanted! wanted! 4" },
    { timeMs: 152062, label: "wow, wanted! wanted! 5" },
    { timeMs: 157875, label: "wow, wanted! wanted! 6" },
    { timeMs: 188250, label: "wow, wanted! wanted! 7" },
    { timeMs: 193875, label: "wow, wanted! wanted! 8" },
  ],
  // 怪獣の花唄 (150 BPM): 「騒げ怪獣の歌」と「歌う怪獣の歌」。タイトルフレーズ。
  // ステップ 357, 485, 869, 996, 1381, 1510。
  "vaundy-kaiju-no-hanauta": [
    { timeMs: 38900, label: "騒げ怪獣の歌 1" },
    { timeMs: 51700, label: "歌う怪獣の歌 1" },
    { timeMs: 90100, label: "騒げ怪獣の歌 2" },
    { timeMs: 102800, label: "歌う怪獣の歌 2" },
    { timeMs: 141300, label: "騒げ怪獣の歌 3" },
    { timeMs: 154200, label: "歌う怪獣の歌 3" },
  ],
  // SHOOTING STAR (163 BPM): 「all these shooting stars」「make a wish」「i'm lookin' so lavish」。
  // ステップ 408, 437, 667, 1176, 1208, 1433。
  "xg-shooting-star": [
    { timeMs: 40491, label: "shooting stars 1" },
    { timeMs: 43160, label: "make a wish 1" },
    { timeMs: 64325, label: "lavish 1" },
    { timeMs: 111166, label: "shooting stars 2" },
    { timeMs: 114110, label: "make a wish 2" },
    { timeMs: 134816, label: "lavish 2" },
  ],
  // ELEVEN (120 BPM): 「one, two, three, four, five, six, seven」のカウントと「you make me feel like 11」。曲の看板。
  // ステップ 376, 398, 795, 817, 1183, 1207。
  "ive-eleven": [
    { timeMs: 51000, label: "one, two, three... seven 1" },
    { timeMs: 53750, label: "you make me feel like 11 (1)" },
    { timeMs: 103375, label: "one, two, three... seven 2" },
    { timeMs: 106125, label: "you make me feel like 11 (2)" },
    { timeMs: 151875, label: "one, two, three... seven 3" },
    { timeMs: 154875, label: "you make me feel like 11 (3)" },
  ],
  // I AM (120 BPM): 「so that is who i am」と「life is 아름다운 갤럭시」。
  // ステップ 373, 468, 879, 972, 1270, 1365。
  "ive-i-am": [
    { timeMs: 50625, label: "life is galaxy 1" },
    { timeMs: 62500, label: "so that is who i am 1" },
    { timeMs: 113875, label: "life is galaxy 2" },
    { timeMs: 125500, label: "so that is who i am 2" },
    { timeMs: 162750, label: "life is galaxy 3" },
    { timeMs: 174625, label: "so that is who i am 3" },
  ],
  // Baddie (132 BPM): 「Imma baddie baddie baddie」と「baddie baddie baddie」、「na-na-na」のチャント。冒頭の 1.63s は譜面開始前 (startMs 3636ms) のため除外。
  // ステップ 397, 453, 516, 773, 823, 879, 1189, 1245。
  "ive-baddie": [
    { timeMs: 48750, label: "Imma baddie 1" },
    { timeMs: 55114, label: "Baddie baddie baddie 1" },
    { timeMs: 62273, label: "na-na-na 1" },
    { timeMs: 91477, label: "Imma baddie 2" },
    { timeMs: 97159, label: "Baddie baddie baddie 2" },
    { timeMs: 103523, label: "Imma baddie 3" },
    { timeMs: 138750, label: "Imma baddie 4" },
    { timeMs: 145114, label: "Baddie baddie baddie 3" },
  ],
  // The Chase (120 BPM): 「I love the way you love the chase」と「sparkle, sparkle」。
  // ステップ 236, 368, 726, 852, 1331。
  "h2h-the-chase": [
    { timeMs: 33500, label: "I love the way you love the chase 1" },
    { timeMs: 50000, label: "Sparkle, sparkle 1" },
    { timeMs: 94750, label: "I love the way you love the chase 2" },
    { timeMs: 110500, label: "Sparkle, sparkle 2" },
    { timeMs: 170375, label: "I love the way you love the chase 3" },
  ],
  // FOCUS (130 BPM): 「I cannot focus」と「I cannot focus on anything but you」。オフセット未設定 (0) だが実測でグリッドに一致することを確認。キーポイントは静かな箇所が多く、イージー・ノーマルでは7箇所すべて注入。
  // ステップ 46, 433, 943, 1201, 1265, 1340, 1407。
  "h2h-focus": [
    { timeMs: 9000, label: "I cannot focus on anything but you 1" },
    { timeMs: 53654, label: "I cannot focus on anything but you 2" },
    { timeMs: 112500, label: "I cannot focus on anything but you 3" },
    { timeMs: 142269, label: "I cannot focus (outro) 1" },
    { timeMs: 149654, label: "I cannot focus (outro) 2" },
    { timeMs: 158308, label: "I cannot focus (outro) 3" },
    { timeMs: 166038, label: "I cannot focus (outro) 4" },
  ],
  // STYLE (122 BPM): 「'cause you're just my type and I like your style」と「du-du-du」のチャント。
  // ステップ 485, 518, 1100, 1132, 1484, 1607。
  "h2h-style": [
    { timeMs: 63566, label: "I like your style 1" },
    { timeMs: 67623, label: "du-du-du 1" },
    { timeMs: 139180, label: "I like your style 2" },
    { timeMs: 143115, label: "du-du-du 2" },
    { timeMs: 186393, label: "I like your style 3" },
    { timeMs: 201516, label: "I like your style 4" },
  ],
  // Drama (131 BPM): 「I'm the drama」と「I bring (all the) drama-ma-ma-ma」。
  // ステップ 11, 422, 441, 1073, 1097, 1492, 1516。
  "aespa-drama": [
    { timeMs: 4924, label: "I'm the drama" },
    { timeMs: 51985, label: "I bring all the drama 1" },
    { timeMs: 54160, label: "I bring drama 1" },
    { timeMs: 126527, label: "I bring all the drama 2" },
    { timeMs: 129275, label: "I bring drama 2" },
    { timeMs: 174504, label: "I bring all the drama 3" },
    { timeMs: 177252, label: "I bring drama 3" },
  ],
  // Boom Boom Back (100 BPM): 「Ba-boom, boom, back」と「We never go back」。オフセット未設定 (0) だが実測でグリッドに一致。
  // ステップ 284, 396, 668, 780, 924, 1038。
  "befirst-boom-boom-back": [
    { timeMs: 47400, label: "Ba-boom, boom, back 1" },
    { timeMs: 64200, label: "We never go back 1" },
    { timeMs: 105000, label: "Ba-boom, boom, back 2" },
    { timeMs: 121800, label: "We never go back 2" },
    { timeMs: 143400, label: "Ba-boom, boom, back 3" },
    { timeMs: 160500, label: "We never go back 3" },
  ],
  // Slidin (150 BPM): 「Slidin', 行こ outside, baby」と「捕まえてみて stars ain't waiting」。オフセット未設定 (0) だが実測でグリッドに一致。
  // ステップ 606, 644, 1118, 1152, 1372, 1412。
  "hana-slidin": [
    { timeMs: 63800, label: "Slidin' 1" },
    { timeMs: 67600, label: "stars ain't waiting 1" },
    { timeMs: 115000, label: "Slidin' 2" },
    { timeMs: 118400, label: "stars ain't waiting 2" },
    { timeMs: 140400, label: "Slidin' 3" },
    { timeMs: 144400, label: "stars ain't waiting 3" },
  ],
  // OVERDRIVE (104 BPM): 「OVER OVER OVERDRIVE」と心臓の「쿵쿵 쿵」(you're makin' my heart)。
  // ステップ 112, 240, 326, 561, 644, 884。
  "tws-overdrive": [
    { timeMs: 20769, label: "OVER OVER OVERDRIVE 1" },
    { timeMs: 39231, label: "OVER OVER OVERDRIVE 2" },
    { timeMs: 51635, label: "my heart 쿵쿵 쿵 1" },
    { timeMs: 85529, label: "OVER OVER OVERDRIVE 3" },
    { timeMs: 97500, label: "my heart 쿵쿵 쿵 2" },
    { timeMs: 132115, label: "my heart 쿵쿵 쿵 3" },
  ],
  // Under My Skin (A2O) (100 BPM): 「I've got you under my skin」と「you know you've got it」。
  // ステップ 196, 255, 580, 636, 1156, 1215。
  "a2o-under-my-skin": [
    { timeMs: 34200, label: "you know you've got it 1" },
    { timeMs: 43050, label: "I've got you under my skin 1" },
    { timeMs: 91800, label: "you know you've got it 2" },
    { timeMs: 100200, label: "I've got you under my skin 2" },
    { timeMs: 178200, label: "you know you've got it 3" },
    { timeMs: 187050, label: "I've got you under my skin 3" },
  ],
  // 結び (106 BPM): 「ああ 僕らが創る世界」と「君と紡ぐ赤い糸」(タイトル「結び」のモチーフ)。
  // ステップ 272, 336, 688, 1040, 1104。
  "ayumu-imazu-musubi": [
    { timeMs: 43019, label: "僕らが創る世界 1" },
    { timeMs: 52075, label: "君と紡ぐ赤い糸 1" },
    { timeMs: 101887, label: "僕らが創る世界 2" },
    { timeMs: 151698, label: "僕らが創る世界 3" },
    { timeMs: 160755, label: "君と紡ぐ赤い糸 2" },
  ],
  // New Look (130 BPM): 「no one can copy, I show you how we start」と「pose pose pose pose」。
  // ステップ 368, 432, 494, 1007, 1264, 1390。
  "issue-new-look": [
    { timeMs: 46154, label: "no one can copy 1" },
    { timeMs: 53538, label: "no one can copy 2" },
    { timeMs: 60692, label: "pose pose pose pose 1" },
    { timeMs: 119885, label: "no one can copy 3" },
    { timeMs: 149538, label: "no one can copy 4" },
    { timeMs: 164077, label: "pose pose pose pose 2" },
  ],
};

/** キーポイントの時刻リスト (譜面時刻 ms、昇順)。無い曲は空配列。 */
export function keyPointTimes(songId: string): number[] {
  const pts = RHYTHM_KEY_POINTS[songId];
  if (!pts) return [];
  return pts.map((p) => p.timeMs);
}

/**
 * 譜面時刻にノーツがあるか調べる。キーポイント時刻は 16 分グリッド上の時刻
 * (startMs + step×16分、generateChart と同じ計算) なので、完全一致で探す。
 * 同時刻のノーツ (コード) が複数あれば、その時刻のノーツ番号をすべて返す。
 */
function keyNoteIndicesAt(notes: RhythmNote[], timeMs: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < notes.length; i++) {
    if (notes[i].time === timeMs) out.push(i);
  }
  return out;
}

/**
 * キーポイント時刻にタップノーツを追加できる空きレーンを探す。
 * 中央寄り (2,1,3,0,4) を優先する。条件: その時刻の前後 0.5 拍に
 * 同レーンのノーツが無く、ホールドにも掛かっていないこと。
 * (生成譜面はホールド終了から 0.5 拍は同レーンに置かない、と同じ基準。)
 */
function freeLaneFor(notes: RhythmNote[], timeMs: number, halfBeatMs: number): number {
  const order = [2, 1, 3, 0, 4];
  for (const lane of order) {
    let ok = true;
    for (const n of notes) {
      if (n.lane !== lane) continue;
      if (Math.abs(n.time - timeMs) <= halfBeatMs) {
        ok = false;
        break;
      }
      if (n.type === "hold" && n.time <= timeMs && timeMs <= (n.endTime ?? n.time)) {
        ok = false;
        break;
      }
    }
    if (ok) return lane;
  }
  return -1;
}

/**
 * 譜面にキーポイントを適用する。キーポイント時刻にノーツがあればそれを
 * 黄色ノーツにし、無ければタップノーツを追加する (totalJudgments も増やす)。
 * 追加したノーツも含め、黄色ノーツの番号を返す。
 * 追加が 0 件なら入力の譜面オブジェクトをそのまま返す (冪等)。
 */
export function applyKeyPoints(
  chart: RhythmChart,
  song: RhythmSong,
): { chart: RhythmChart; keyIndices: Set<number> } {
  const points = RHYTHM_KEY_POINTS[song.id];
  if (!points || points.length === 0) return { chart, keyIndices: new Set() };
  const beatMs = 60000 / song.bpm;
  const notes: RhythmNote[] = [...chart.notes];
  const keyIndices = new Set<number>();
  let injected = 0;
  for (const p of points) {
    const at = keyNoteIndicesAt(notes, p.timeMs);
    if (at.length > 0) {
      for (const i of at) keyIndices.add(i);
      continue;
    }
    // ノーツが無いのでタップを追加する。置けるレーンが無ければ諦める。
    const lane = freeLaneFor(notes, p.timeMs, beatMs * 0.5);
    if (lane < 0) continue;
    const note: RhythmNote = { time: p.timeMs, lane, type: "tap" };
    let pos = notes.findIndex((n) => n.time > p.timeMs);
    if (pos < 0) pos = notes.length;
    notes.splice(pos, 0, note);
    // 挿入位置より後の番号が 1 つずれるので補正する。
    const shifted = new Set<number>();
    for (const i of keyIndices) shifted.add(i >= pos ? i + 1 : i);
    shifted.add(pos);
    keyIndices.clear();
    for (const i of shifted) keyIndices.add(i);
    injected++;
  }
  if (injected === 0) return { chart, keyIndices };
  return {
    chart: { ...chart, notes, totalJudgments: chart.totalJudgments + injected },
    keyIndices,
  };
}

/**
 * 適用済み譜面から黄色ノーツの番号を調べる (startGame 用。注入はしない)。
 * applyKeyPoints と同じ照合ルールなので、同じ譜面なら同じ結果になる。
 */
export function findKeyNoteIndices(chart: RhythmChart, song: RhythmSong): Set<number> {
  const points = RHYTHM_KEY_POINTS[song.id];
  if (!points || points.length === 0) return new Set();
  const out = new Set<number>();
  for (const p of points) {
    for (const i of keyNoteIndicesAt(chart.notes, p.timeMs)) out.add(i);
  }
  return out;
}
