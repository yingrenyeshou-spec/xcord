// リズムゲームの黄色いキーポイントノーツ (各曲の決め手の瞬間)。
// 通常ノーツと別色 (黄色/金色) で描き、叩いたときにより強くシャンと鳴る。
// データは曲ごとの譜面時刻 (ms、generateChart と同じ時刻基準:
// audio.currentTime*1000 - offsetMs) のリスト。時刻は音声から実測し、
// 16 分グリッドに合わせた値 (歌詞のタイミングとオンセット強度で照合済み)。
// rhythmCharts.ts / rhythmOnsets.ts には触らず、ここだけを見る。
// 譜面への適用は applyKeyPoints (RhythmGame.tsx の charts メモで呼ぶ)。
// キーポイントは各曲の象徴的なフレーズだけに絞る (指には限界があるため、
// 譜面全体を難しくしない)。
import type { RhythmChart, RhythmDifficulty, RhythmNote, RhythmSong } from "./rhythmCharts";
import { difficultyShiftMs, parityShiftMs, sectionShiftMs } from "./rhythmCharts";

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
  // Kitsch (130 BPM): 「19's kitsch」連呼＋「Kitsch, kitsch, kitsch」の決めゼリフ。
  // ステップ 338, 478, 579, 828, 969, 1481, 1561。
  "ive-kitsch": [
    { timeMs: 42692, label: "19's kitsch 1" },
    { timeMs: 58846, label: "19's kitsch 2" },
    { timeMs: 70500, label: "Kitsch kitsch kitsch 1" },
    { timeMs: 99231, label: "19's kitsch 3" },
    { timeMs: 115500, label: "19's kitsch 4" },
    { timeMs: 174577, label: "19's kitsch 5" },
    { timeMs: 183808, label: "Kitsch kitsch kitsch 2" },
  ],
  // HEYA (128 BPM): 「해야」連呼＋「뜨겁게 떠오르는 해야」＋「bite」。
  // ステップ 424, 471, 516, 532, 552, 1047, 1067, 1486。
  "ive-heya": [
    { timeMs: 53438, label: "haeya x3 1" },
    { timeMs: 58945, label: "haeya x3 2" },
    { timeMs: 64219, label: "haeya x3 3" },
    { timeMs: 66094, label: "ttoegge tteooreuneun haeya" },
    { timeMs: 68438, label: "bite 1" },
    { timeMs: 126445, label: "haeya x3 4" },
    { timeMs: 128789, label: "ttoegge tteooreuneun haeya 2" },
    { timeMs: 177891, label: "bite 2" },
  ],
  // Either Way (96 BPM): 「Either way, I'm good」＋「ooh-ooh-ooh-ooh-ooh」。
  // ステップ 211, 236, 309, 511, 631, 910。
  "ive-either-way": [
    { timeMs: 37969, label: "Either way I'm good 1" },
    { timeMs: 41875, label: "ooh-ooh-ooh 1" },
    { timeMs: 53281, label: "Either way I'm good 2" },
    { timeMs: 84844, label: "Either way you're good 1" },
    { timeMs: 103594, label: "ooh-ooh-ooh either way" },
    { timeMs: 147188, label: "Either way we're good" },
  ],
  // Accendio (126 BPM): 「watch me, don't touch me」＋呪文「accendio」。
  // ステップ 374, 411, 513, 964, 1003, 1105, 1348, 1449。
  "ive-accendio": [
    { timeMs: 48333, label: "watch me don't touch me 1" },
    { timeMs: 52738, label: "jumun accendio 1" },
    { timeMs: 64881, label: "sonkkeuteuro accendio 1" },
    { timeMs: 118571, label: "watch me don't touch me 2" },
    { timeMs: 123214, label: "jumun accendio 2" },
    { timeMs: 135357, label: "sonkkeuteuro accendio 2" },
    { timeMs: 164286, label: "jumun accendio 3" },
    { timeMs: 176310, label: "sonkkeuteuro accendio 3" },
  ],
  // REBEL HEART (132 BPM): 「we are rebels in our hearts」。
  // ステップ 395, 436, 459, 890, 932, 956, 1451, 1493。
  "ive-rebel-heart": [
    { timeMs: 48523, label: "we are rebels 1" },
    { timeMs: 53182, label: "we are rebels 2" },
    { timeMs: 55795, label: "we are rebels kkeokkiji anha" },
    { timeMs: 104773, label: "we are rebels 3" },
    { timeMs: 109545, label: "we are rebels 4" },
    { timeMs: 112273, label: "we are rebels kkeokkiji anha 2" },
    { timeMs: 168523, label: "we are rebels 5" },
    { timeMs: 173295, label: "we are rebels 6" },
  ],
  // TKO (105 BPM): 「I'ma TKO」＋「let them know, TKO」。
  // ステップ 199, 295, 385, 615, 711, 801, 1057, 1143。
  "ive-tko": [
    { timeMs: 33000, label: "I'ma TKO 1" },
    { timeMs: 46714, label: "let them know TKO 1" },
    { timeMs: 59571, label: "let them know TKO la-la 1" },
    { timeMs: 92429, label: "I'ma TKO 2" },
    { timeMs: 106143, label: "let them know TKO 2" },
    { timeMs: 119000, label: "let them know TKO la-la 2" },
    { timeMs: 155571, label: "perfect TKO" },
    { timeMs: 167857, label: "let them know TKO 3" },
  ],
  // XOXZ (98 BPM): 「give me the X, give me the O, give me the L-O-V-E」＋「x-o-x-z」。
  // ステップ 194, 210, 304, 512, 528, 624, 770, 784。
  "ive-xoxz": [
    { timeMs: 34592, label: "give me the X O L-O-V-E 1" },
    { timeMs: 37041, label: "i want it all x-o-x-z 1" },
    { timeMs: 51429, label: "hey x-o-x-z 1" },
    { timeMs: 83265, label: "give me the X O L-O-V-E 2" },
    { timeMs: 85714, label: "i want it all x-o-x-z 2" },
    { timeMs: 100408, label: "hey x-o-x-z 2" },
    { timeMs: 122755, label: "give me the X O L-O-V-E 3" },
    { timeMs: 124898, label: "i want it all x-o-x-z 3" },
  ],
  // Butterflies (88 BPM): サビの「마주친 그 순간」「꿈에 닿을 너와 나」。
  // ステップ 209, 305, 328, 529, 625, 650, 785, 891。
  "h2h-butterflies": [
    { timeMs: 41080, label: "natseon jangmyeon 1" },
    { timeMs: 57443, label: "majuchin geu sungan 1" },
    { timeMs: 61364, label: "kkume daeul neowa na 1" },
    { timeMs: 95625, label: "natseon jangmyeon 2" },
    { timeMs: 111989, label: "majuchin geu sungan 2" },
    { timeMs: 116250, label: "kkume daeul neowa na 2" },
    { timeMs: 139261, label: "natseon jangmyeon 3" },
    { timeMs: 157330, label: "deullyeowa" },
  ],
  // RUDE! (128 BPM): 「RUDE!」＋「you can't make me act right」。
  // ステップ 480, 524, 542, 588, 862, 924, 1374, 1438。
  "h2h-rude": [
    { timeMs: 60000, label: "RUDE! 1" },
    { timeMs: 65156, label: "you can't make me act right 1" },
    { timeMs: 67266, label: "RUDE! 2" },
    { timeMs: 72656, label: "you can't make me act right 2" },
    { timeMs: 104766, label: "RUDE! 3" },
    { timeMs: 112031, label: "you can't make me act right 3" },
    { timeMs: 164766, label: "RUDE! 4" },
    { timeMs: 172266, label: "you can't make me act right 4" },
  ],
  // Lemon Tang (125 BPM): 「lemon ta-ta-tang」＋「lemon, lemon, lemon sour」＋「my lemon tang」。
  // ステップ 305, 376, 422, 689, 759, 808, 1025, 1096。
  "h2h-lemon-tang": [
    { timeMs: 40440, label: "lemon ta-ta-tang 1" },
    { timeMs: 48960, label: "lemon lemon lemon sour 1" },
    { timeMs: 54480, label: "my lemon tang 1" },
    { timeMs: 86520, label: "lemon ta-ta-tang 2" },
    { timeMs: 94920, label: "lemon lemon lemon sour 2" },
    { timeMs: 100800, label: "my lemon tang 2" },
    { timeMs: 126840, label: "lemon ta-ta-tang 3" },
    { timeMs: 135360, label: "lemon lemon lemon sour 3" },
  ],
  // Moonride (129 BPM): 「backseat」連呼。
  // ステップ 412, 458, 492, 924, 972, 1002, 1324, 1372。
  "h2h-moonride": [
    { timeMs: 51628, label: "backseat 1" },
    { timeMs: 56977, label: "backseat we on dnd 1" },
    { timeMs: 60930, label: "backseat car car" },
    { timeMs: 111163, label: "backseat 2" },
    { timeMs: 116744, label: "backseat we on dnd 2" },
    { timeMs: 120233, label: "backseat car car 2" },
    { timeMs: 157674, label: "backseat 3" },
    { timeMs: 163256, label: "backseat we on dnd 3" },
  ],
  // Flutter (120 BPM): 「make my heart flutter」＋「go flutter」。
  // ステップ 270, 305, 481, 838, 870, 1043, 1371, 1392。
  "h2h-flutter": [
    { timeMs: 37750, label: "make my heart flutter 1" },
    { timeMs: 42125, label: "go flutter 1" },
    { timeMs: 64125, label: "make my heart flutter 2" },
    { timeMs: 108750, label: "make my heart flutter 3" },
    { timeMs: 112750, label: "go flutter 2" },
    { timeMs: 134375, label: "make my heart flutter 4" },
    { timeMs: 175375, label: "make my heart flutter 5" },
    { timeMs: 178000, label: "feels so good" },
  ],
  // Blue Moon (95 BPM): 「in the blue moon」＋「우리만의 blue moon」。
  // ステップ 192, 213, 344, 534, 664, 792, 918, 1049。
  "h2h-blue-moon": [
    { timeMs: 35368, label: "tonight tonight tonight 1" },
    { timeMs: 38684, label: "in the blue moon 1" },
    { timeMs: 59368, label: "urimanui blue moon 1" },
    { timeMs: 89368, label: "in the blue moon 2" },
    { timeMs: 109895, label: "urimanui blue moon 2" },
    { timeMs: 130105, label: "in the blue moon 3" },
    { timeMs: 150000, label: "urimanui blue moon 3" },
    { timeMs: 170684, label: "blue moon final" },
  ],
  // Little Monster (128 BPM): 「we're creating a monster」＋「let's eat all the monsters」＋「i don't wanna know」。
  // ステップ 148, 214, 384, 662, 676, 704, 768, 916, 983。
  "little-monster": [
    { timeMs: 21094, label: "creating a monster 1" },
    { timeMs: 28828, label: "let's eat all the monsters 1" },
    { timeMs: 48750, label: "hanibe da meogeo 1" },
    { timeMs: 81328, label: "i don't wanna know 1" },
    { timeMs: 82969, label: "i don't wanna know 2" },
    { timeMs: 86250, label: "i don't wanna know 3" },
    { timeMs: 93750, label: "hanibe da meogeo 2" },
    { timeMs: 111094, label: "creating a monster 2" },
    { timeMs: 118945, label: "let's eat all the monsters 2" },
  ],
  // Attention (105 BPM): 「you got me looking for attention」＋アウトロの「a-t-t-e-n-t-i-on」スペル。
  // ステップ 100, 404, 788, 950, 1056, 1088, 1118, 1152。
  "newjeans-attention": [
    { timeMs: 18857, label: "looking for attention 1" },
    { timeMs: 62286, label: "looking for attention 2" },
    { timeMs: 117143, label: "looking for attention 3" },
    { timeMs: 140286, label: "looking for attention 4" },
    { timeMs: 155429, label: "a-t-t-e-n-t-i-on 1" },
    { timeMs: 160000, label: "a-t-t-e-n-t-i-on 2" },
    { timeMs: 164286, label: "a-t-t-e-n-t-i-on 3" },
    { timeMs: 169143, label: "a-t-t-e-n-t-i-on 4" },
  ],
  // OMG (127 BPM): 「oh my, oh my god!」。
  // ステップ 340, 404, 853, 876, 914, 1364, 1388, 1428。
  "newjeans-omg": [
    { timeMs: 43937, label: "oh my oh my god 1" },
    { timeMs: 51496, label: "oh my oh my god 2" },
    { timeMs: 104528, label: "oh my oh my god 3" },
    { timeMs: 107244, label: "i was really hoping 2" },
    { timeMs: 111732, label: "oh my oh my god 4" },
    { timeMs: 164882, label: "oh my oh my god 5" },
    { timeMs: 167717, label: "i was really hoping 3" },
    { timeMs: 172441, label: "oh my oh my god 6" },
  ],
  // ETA (130 BPM): 「what's your eta?」。
  // ステップ 424, 484, 519, 549, 580, 1015, 1042, 1073。
  "newjeans-eta": [
    { timeMs: 52615, label: "baby say the words" },
    { timeMs: 59538, label: "we can go whenever" },
    { timeMs: 63577, label: "what's your eta 1" },
    { timeMs: 67038, label: "what's your eta 2" },
    { timeMs: 70615, label: "what's your eta 3" },
    { timeMs: 120808, label: "what's your eta 4" },
    { timeMs: 123923, label: "what's your eta 5" },
    { timeMs: 127500, label: "what's your eta 6" },
  ],
  // Hype Boy (100 BPM): 「you're my chemical hype boy」＋「i hype you, boy」。
  // ステップ 350, 418, 494, 555, 862, 930, 1004, 1068。
  "newjeans-hype-boy": [
    { timeMs: 57300, label: "chemical hype boy 1" },
    { timeMs: 67500, label: "hype boy neoman wonhae 1" },
    { timeMs: 78900, label: "i hype you boy 1" },
    { timeMs: 88050, label: "i hype you boy 2" },
    { timeMs: 134100, label: "chemical hype boy 2" },
    { timeMs: 144300, label: "hype boy neoman wonhae 2" },
    { timeMs: 155400, label: "i hype you boy 3" },
    { timeMs: 165000, label: "i hype you boy 4" },
  ],
  // Cool With You (100 BPM): 「cool with you」連呼。
  // ステップ 252, 344, 414, 537, 627, 698, 728, 798。
  "newjeans-cool-with-you": [
    { timeMs: 42600, label: "you may be on my mind 1" },
    { timeMs: 56400, label: "cool with you 1" },
    { timeMs: 66900, label: "cool with you 2" },
    { timeMs: 85350, label: "you may be on my mind 2" },
    { timeMs: 98850, label: "cool with you 3" },
    { timeMs: 109500, label: "cool with you 4" },
    { timeMs: 114000, label: "cool with you 5" },
    { timeMs: 124500, label: "cool with you 6" },
  ],
  // Bubble Gum (105 BPM): 「sweet like bubble gum」＋「bubble, bubble, bubble gum」。
  // ステップ 399, 544, 609, 636, 918, 1230, 1296。
  "newjeans-bubble-gum": [
    { timeMs: 61571, label: "sweet like bubble gum 1" },
    { timeMs: 82286, label: "favorite flavor bubble gum" },
    { timeMs: 91571, label: "bubble x6" },
    { timeMs: 95429, label: "bubble bubble bubble gum" },
    { timeMs: 135714, label: "sweet like bubble gum 2" },
    { timeMs: 180286, label: "oh my baby sweet like bubble gum 1" },
    { timeMs: 189714, label: "oh my baby sweet like bubble gum 2" },
  ],
  // Supernatural (109 BPM): 「it's supernatural」＋「golden moon, diamond stars」。
  // ステップ 380, 416, 541, 800, 962, 1024, 1246。
  "newjeans-supernatural": [
    { timeMs: 56697, label: "i gotta see the meaning" },
    { timeMs: 61651, label: "i don't know what we've done 1" },
    { timeMs: 78853, label: "golden moon diamond stars 1" },
    { timeMs: 114495, label: "i don't know what we've done 2" },
    { timeMs: 136789, label: "it's supernatural 1" },
    { timeMs: 145321, label: "it's supernatural 2" },
    { timeMs: 175872, label: "golden moon diamond stars 2" },
  ],
  // GODS (146 BPM): 「once you play god」＋「go-go-go-gods」。
  // ステップ 344, 538, 856, 1048, 1401, 1530, 1720, 1848。
  "newjeans-gods": [
    { timeMs: 38630, label: "once you play god 1" },
    { timeMs: 58562, label: "go-go-go-gods 1" },
    { timeMs: 91233, label: "once you play god 2" },
    { timeMs: 110959, label: "go-go-go-gods 2" },
    { timeMs: 147226, label: "once you play god 3" },
    { timeMs: 160479, label: "once you play god 4" },
    { timeMs: 180000, label: "go-go-go-gods 3" },
    { timeMs: 193151, label: "go-go-go-gods 4" },
  ],
  // Spicy (115 BPM): 「I'm too spicy」連呼。
  // ステップ 342, 406, 460, 854, 916, 1174, 1228, 1318。
  "aespa-spicy": [
    { timeMs: 48783, label: "i'm too spicy 1" },
    { timeMs: 57130, label: "i'm too spicy 2" },
    { timeMs: 64174, label: "i'm too spicy 3" },
    { timeMs: 115565, label: "i'm too spicy 4" },
    { timeMs: 123652, label: "i'm too spicy 5" },
    { timeMs: 157304, label: "i'm too spicy 6" },
    { timeMs: 164348, label: "i'm too spicy 7" },
    { timeMs: 176087, label: "i'm too spicy 8" },
  ],
  // Black Mamba (90 BPM): 「ma-ma-ma-mamba」＋「hey, ma-mamba」。
  // ステップ 235, 269, 350, 356, 587, 622, 702, 859。
  "aespa-black-mamba": [
    { timeMs: 44500, label: "ma-ma-ma-mamba 1" },
    { timeMs: 50167, label: "ma-ma-ma-mamba 2" },
    { timeMs: 63667, label: "hey ma-mamba 1" },
    { timeMs: 64667, label: "i hate ma-ma-ma-mamba" },
    { timeMs: 103167, label: "ma-ma-ma-mamba 3" },
    { timeMs: 109000, label: "ma-ma-ma-mamba 4" },
    { timeMs: 122333, label: "hey ma-mamba 2" },
    { timeMs: 148500, label: "ma-ma-ma-mamba 5" },
  ],
  // Savage (147 BPM): 「get me, get me now」＋「I'm a savage」＋「gimme, gimme now」。
  // ステップ 526, 554, 612, 648, 1320, 1348, 1414, 1441, 1990, 2020, 2088, 2117。
  "aespa-savage": [
    { timeMs: 56939, label: "get me get me now 1" },
    { timeMs: 59796, label: "jigeum nareul jaba savage 1" },
    { timeMs: 65714, label: "ijen naega neoreul jaba savage 1" },
    { timeMs: 69388, label: "gimme gimme now 1" },
    { timeMs: 137959, label: "get me get me now 2" },
    { timeMs: 140816, label: "jigeum nareul jaba savage 2" },
    { timeMs: 147551, label: "ijen naega neoreul jaba savage 2" },
    { timeMs: 150306, label: "gimme gimme now 2" },
    { timeMs: 206327, label: "get me get me now 3" },
    { timeMs: 209388, label: "jigeum nareul jaba savage 3" },
    { timeMs: 216327, label: "ijen naega neoreul jaba savage 3" },
    { timeMs: 219286, label: "gimme gimme now 3" },
  ],
  // Girls (140 BPM): 「we them girls」＋「따라와 (bow down)」。
  // ステップ 492, 594, 675, 1166, 1274, 1919, 2032, 2107。
  "aespa-girls": [
    { timeMs: 56143, label: "ttarawa bow down 1" },
    { timeMs: 67071, label: "we them girls 1" },
    { timeMs: 75750, label: "we them girls x3 1" },
    { timeMs: 128357, label: "ttarawa bow down 2" },
    { timeMs: 139929, label: "we them girls 2" },
    { timeMs: 209036, label: "ttarawa bow down 3" },
    { timeMs: 221143, label: "we them girls 3" },
    { timeMs: 229179, label: "we them girls x3 2" },
  ],
  // Illusion (102 BPM): 「follow me, come and get illusion」＋「will o' the wisp」。
  // ステップ 261, 331, 404, 694, 766, 842, 1129, 1237。
  "aespa-illusion": [
    { timeMs: 43088, label: "follow me illusion 1" },
    { timeMs: 53382, label: "follow me illusion 2" },
    { timeMs: 64118, label: "will o' the wisp 1" },
    { timeMs: 106765, label: "follow me illusion 3" },
    { timeMs: 117353, label: "follow me illusion 4" },
    { timeMs: 128529, label: "will o' the wisp 2" },
    { timeMs: 170735, label: "follow me illusion 5" },
    { timeMs: 186618, label: "will o' the wisp 3" },
  ],
  // What is Love? (105 BPM): 「what is love?」＋「i wanna know, know, know, know」。
  // ステップ 330, 395, 409, 724, 788, 1123, 1186, 1199, 1358。
  "twice-what-is-love": [
    { timeMs: 51714, label: "what is love 1" },
    { timeMs: 61000, label: "i wanna know x4 1" },
    { timeMs: 63000, label: "what is love 2" },
    { timeMs: 108000, label: "what is love 3" },
    { timeMs: 117143, label: "i wanna know x4 2" },
    { timeMs: 165000, label: "what is love 4" },
    { timeMs: 174000, label: "i wanna know x4 3" },
    { timeMs: 175857, label: "what is love 5" },
    { timeMs: 198571, label: "what is love final" },
  ],
  // Feel Special (110 BPM): 「you make me feel special」＋「again, i feel special」。
  // ステップ 301, 408, 503, 764, 874, 969, 1111, 1215。
  "twice-feel-special": [
    { timeMs: 45409, label: "you make me feel special 1" },
    { timeMs: 60000, label: "again i feel special 1" },
    { timeMs: 72955, label: "i feel loved i feel so special 1" },
    { timeMs: 108545, label: "you make me feel special 2" },
    { timeMs: 123545, label: "again i feel special 2" },
    { timeMs: 136500, label: "i feel loved i feel so special 2" },
    { timeMs: 155864, label: "you make me feel special 3" },
    { timeMs: 170045, label: "again i feel special 3" },
  ],
  // I CAN'T STOP ME (118 BPM): 「i can't stop me」＋「우후후 우후후 후후」。
  // ステップ 345, 446, 471, 849, 954, 1255, 1453, 1478。
  "twice-i-cant-stop-me": [
    { timeMs: 47924, label: "i can't stop me 1" },
    { timeMs: 60763, label: "i can't stop me 2" },
    { timeMs: 63941, label: "uhuhu uhuhu huhu 1" },
    { timeMs: 111992, label: "i can't stop me 3" },
    { timeMs: 125339, label: "i can't stop me 4" },
    { timeMs: 163602, label: "i can't stop me 5" },
    { timeMs: 188771, label: "i can't stop me 6" },
    { timeMs: 191949, label: "uhuhu uhuhu huhu 2" },
  ],
  // YES or YES (110 BPM): 「yes or yes?」。
  // ステップ 105, 160, 514, 563, 694, 1046, 1100, 1369。
  "twice-yes-or-yes": [
    { timeMs: 18682, label: "yes or yes 1" },
    { timeMs: 26182, label: "hanaman seontaekhae yes or yes 1" },
    { timeMs: 74455, label: "yes or yes 2" },
    { timeMs: 81136, label: "hanaman seontaekhae yes or yes 2" },
    { timeMs: 99000, label: "yes or yes 3" },
    { timeMs: 147000, label: "yes or yes 4" },
    { timeMs: 154364, label: "hanaman seontaekhae yes or yes 3" },
    { timeMs: 191045, label: "yes or yes final" },
  ],
  // The Feels (120 BPM): 「i got all the feels for sure」。
  // ステップ 456, 576, 595, 906, 1024, 1040, 1424, 1440。
  "twice-the-feels": [
    { timeMs: 61000, label: "i got the feels for you 1" },
    { timeMs: 76000, label: "i got all the feels for sure 1" },
    { timeMs: 78375, label: "i got all the feels for ya 1" },
    { timeMs: 117250, label: "i got the feels for you 2" },
    { timeMs: 132000, label: "i got all the feels for sure 2" },
    { timeMs: 134000, label: "i got all the feels for ya 2" },
    { timeMs: 182000, label: "i got all the feels for sure 3" },
    { timeMs: 184000, label: "i got all the feels for ya 3" },
  ],
  // Strategy (feat. Megan Thee Stallion) (110 BPM): 「my strategy, strategy will get ya」。
  // ステップ 337, 401, 435, 785, 849, 880, 977, 1027。
  "twice-strategy": [
    { timeMs: 50318, label: "my strategy 1" },
    { timeMs: 59045, label: "my strategy 2" },
    { timeMs: 63682, label: "hey boy i'ma get ya 1" },
    { timeMs: 111409, label: "my strategy 3" },
    { timeMs: 120136, label: "my strategy 4" },
    { timeMs: 124364, label: "my strategy 5" },
    { timeMs: 137591, label: "my strategy 6" },
    { timeMs: 144409, label: "hey boy i'ma get ya 2" },
  ],
  // Perfect Night (136 BPM): 「i got all i need」＋「tonight, i don't care」。
  // ステップ 287, 347, 412, 736, 796, 859, 1119, 1247。
  "lessera-perfect-night": [
    { timeMs: 35184, label: "i got all i need 1" },
    { timeMs: 41801, label: "perfect energy 1" },
    { timeMs: 48971, label: "tonight i don't care 1" },
    { timeMs: 84706, label: "i got all i need 2" },
    { timeMs: 91324, label: "perfect energy 2" },
    { timeMs: 98272, label: "tonight i don't care 2" },
    { timeMs: 126949, label: "i got all i need 3" },
    { timeMs: 141066, label: "tonight i don't care 3" },
  ],
  // EASY (165 BPM): 「make it look easy」3連。
  // ステップ 111, 207, 268, 751, 843, 907, 1391, 1553。
  "lessera-easy": [
    { timeMs: 13000, label: "swipji anheum easy 1" },
    { timeMs: 21727, label: "damn i really make it look easy 1" },
    { timeMs: 27273, label: "yuh know that i make it look easy 1" },
    { timeMs: 71182, label: "swipji anheum easy 2" },
    { timeMs: 79545, label: "damn i really make it look easy 2" },
    { timeMs: 85364, label: "yuh know that i make it look easy 2" },
    { timeMs: 129364, label: "swipji anheum easy 3" },
    { timeMs: 144091, label: "yuh know that i make it look easy 3" },
  ],
  // CRAZY (130 BPM): 「crazy, crazy, crazy, crazy」＋「act like an angel and dress like crazy」。
  // ステップ 141, 478, 495, 510, 1054, 1072, 1086, 1100。
  "lessera-crazy": [
    { timeMs: 19962, label: "act like an angel crazy 1" },
    { timeMs: 58846, label: "crazy x4 1" },
    { timeMs: 60808, label: "crazy x4 2" },
    { timeMs: 62538, label: "crazy x4 3" },
    { timeMs: 125308, label: "crazy x4 4" },
    { timeMs: 127385, label: "crazy x4 5" },
    { timeMs: 129000, label: "crazy x4 6" },
    { timeMs: 130615, label: "act like an angel crazy 2" },
  ],
  // HOT (128 BPM): 「i'm burning hot」。
  // ステップ 226, 278, 470, 500, 740, 790, 982, 1014。
  "lessera-hot": [
    { timeMs: 30234, label: "bulge muldeun engine 1" },
    { timeMs: 36328, label: "i'm burning hot 1" },
    { timeMs: 58828, label: "salge hae nal hot 1" },
    { timeMs: 62344, label: "i'm burning hot 2" },
    { timeMs: 90469, label: "bulge muldeun engine 2" },
    { timeMs: 96328, label: "i'm burning hot 3" },
    { timeMs: 118828, label: "salge hae nal hot 2" },
    { timeMs: 122578, label: "i'm burning hot 4" },
  ],
  // IYKYK (If You Know You Know) (126 BPM): 「this feels like i-y-k-y-k」＋「if you know, you know」。
  // ステップ 334, 463, 519, 530, 582, 844, 967, 1023, 1036。
  "iykyk": [
    { timeMs: 43571, label: "this feels like sunshine 1" },
    { timeMs: 58929, label: "this feels like i-y-k-y-k 1" },
    { timeMs: 65595, label: "if you know you know 1" },
    { timeMs: 66905, label: "i-y-k-y-k x3 1" },
    { timeMs: 73095, label: "if you know you know 2" },
    { timeMs: 104286, label: "this feels like sunshine 2" },
    { timeMs: 118929, label: "this feels like i-y-k-y-k 2" },
    { timeMs: 125595, label: "if you know you know 3" },
    { timeMs: 127143, label: "i-y-k-y-k x3 2" },
  ],
  // Almond Chocolate (109 BPM): 「君はまるで almond chocolate」。
  // ステップ 327, 359, 391, 855, 887, 919, 1126, 1157。
  "almond-chocolate": [
    { timeMs: 49404, label: "kimi wa marude almond chocolate 1" },
    { timeMs: 53807, label: "amai sotogawa nigai uchigawa 1" },
    { timeMs: 58211, label: "kajou na sesshu de sudeni chuudoku 1" },
    { timeMs: 122064, label: "kimi wa marude almond chocolate 2" },
    { timeMs: 126468, label: "amai sotogawa nigai uchigawa 2" },
    { timeMs: 130872, label: "kajou na sesshu de sudeni chuudoku 2" },
    { timeMs: 159358, label: "kimi wa marude almond chocolate 3" },
    { timeMs: 163624, label: "amai sotogawa nigai uchigawa 3" },
  ],
  // Midnight Fiction (130 BPM): 「midnight fiction」＋「like a fantasy」。
  // ステップ 272, 334, 348, 780, 846, 862, 1166, 1232。
  "midnight-fiction": [
    { timeMs: 35077, label: "midnight fiction 1" },
    { timeMs: 42231, label: "midnight fiction 2" },
    { timeMs: 43846, label: "like a fantasy 1" },
    { timeMs: 93692, label: "midnight fiction 3" },
    { timeMs: 101308, label: "midnight fiction 4" },
    { timeMs: 103154, label: "like a fantasy 2" },
    { timeMs: 138231, label: "midnight fiction 5" },
    { timeMs: 145846, label: "midnight fiction 6" },
  ],
  // BAD (124 BPM): 「She's so bad」の連呼 (サビの看板フレーズ)。
  // ステップ 282, 314, 683, 712。
  "ateez-bad": [
    { timeMs: 37984, label: "She's so bad, bad, bad, bad, 1" },
    { timeMs: 41855, label: "She's so bad (Chk-chk-chk-ch 1" },
    { timeMs: 86492, label: "She's so bad, bad, bad, bad, 2" },
    { timeMs: 90000, label: "She's so bad (Chk-chk-chk-ch 2" },
  ],
  // Lemon Drop (104 BPM): 「Lemon Drop, Lemon Drop, closer」と「너만 보여 여기에」。タイトルフレーズ。
  // ステップ 56, 482, 546, 634, 930, 992, 1080, 1146。
  "ateez-lemon-drop": [
    { timeMs: 12692, label: "너만 보여 여기에 1" },
    { timeMs: 74135, label: "Lemon Drop, Lemon Drop, clos 1" },
    { timeMs: 83365, label: "Lemon Drop, Lemon Drop, clos 2" },
    { timeMs: 96058, label: "너만 보여 여기에 2" },
    { timeMs: 138750, label: "Lemon Drop, Lemon Drop, clos 3" },
    { timeMs: 147692, label: "Lemon Drop, Lemon Drop, clos 4" },
    { timeMs: 160385, label: "너만 보여 여기에 3" },
    { timeMs: 169904, label: "너만 보여 여기에 4" },
  ],
  // シンデレラ (135 BPM): 「いいの いいの」と「ねぇ そうだよね？」。サビの繰り返しフレーズ。
  // ステップ 438, 570, 698, 1078, 1338, 1920。
  "mrs-green-apple-cinderella": [
    { timeMs: 52222, label: "ねぇ そうだよね？ 1" },
    { timeMs: 66889, label: "いいの いいの 1" },
    { timeMs: 81111, label: "いいの いいの 2" },
    { timeMs: 123333, label: "ねぇ そうだよね？ 2" },
    { timeMs: 152222, label: "いいの いいの 3" },
    { timeMs: 216889, label: "いいの いいの 4" },
  ],
  // ダンスホール (110 BPM): 「この世界はダンスホール」と「いつだって大丈夫」。タイトル＋サビの決め手。冒頭2点は譜面開始前のため除外。
  // ステップ 418, 431, 847, 1104, 1119。
  "mrs-green-apple-dance-hall": [
    { timeMs: 61364, label: "いつだって大丈夫 2" },
    { timeMs: 63136, label: "この世界はダンスホール 2" },
    { timeMs: 119864, label: "この世界はダンスホール 3" },
    { timeMs: 154909, label: "いつだって大丈夫 3" },
    { timeMs: 156955, label: "この世界はダンスホール 4" },
  ],
  // ROSE (83 BPM): 「Saita hana」と「Dorodarake demo」。サビの繰り返しフレーズ。
  // ステップ 222, 233, 477, 488, 647, 658, 734, 745。
  "hana-rose": [
    { timeMs: 45904, label: "Saita hana 1" },
    { timeMs: 47892, label: "Dorodarake demo 1" },
    { timeMs: 91988, label: "Saita hana 2" },
    { timeMs: 93976, label: "Dorodarake demo 2" },
    { timeMs: 122711, label: "Saita hana 3" },
    { timeMs: 124699, label: "Dorodarake demo 3" },
    { timeMs: 138434, label: "Saita hana 4" },
    { timeMs: 140422, label: "Dorodarake demo 4" },
  ],
  // DEPENDS (111 BPM): タイトルをスペルする「D-E-P-E-N-D-S」と「I might call you might call my ex」「Oh damn I got you in distress」。
  // ステップ 272, 288, 302, 656, 670, 686, 1057, 1070。
  "xg-depends": [
    { timeMs: 41081, label: "D-E-P-E-N-D-S 1" },
    { timeMs: 43243, label: "I might call you might call my ex 1" },
    { timeMs: 45135, label: "Oh damn I got you in distress 1" },
    { timeMs: 92973, label: "D-E-P-E-N-D-S 2" },
    { timeMs: 94865, label: "I might call you might call my ex 2" },
    { timeMs: 97027, label: "Oh damn I got you in distress 2" },
    { timeMs: 147162, label: "D-E-P-E-N-D-S 3" },
    { timeMs: 148919, label: "I might call you might call my ex 3" },
  ],
  // weeeek (109.975 BPM): 曜日チャント「明日っからまた日 月 火…」と「夢の日々を 大事にいきましょう」。曲の看板。
  // ステップ 26, 65, 93, 475, 511, 541, 959, 1279。
  "news-weeeek": [
    { timeMs: 7911, label: "明日っからまた日 月 火 ほら水 木回って金 土 日曜 1" },
    { timeMs: 13230, label: "夢の日々を 大事にいきましょう もういっちょ! 1" },
    { timeMs: 17049, label: "明日っからまた日 月 火 ほら水 木回って金 土 日曜 2" },
    { timeMs: 69152, label: "明日っからまた日 月 火 ほら水 木回って金 土 日曜 3" },
    { timeMs: 74062, label: "夢の日々を 大事にいきましょう もういっちょ! 2" },
    { timeMs: 78154, label: "明日っからまた日 月 火 ほら水 木回って金 土 日曜 4" },
    { timeMs: 135167, label: "夢の日々を 大事にいきましょう もういっちょ! 3" },
    { timeMs: 178813, label: "夢の日々を 大事にいきましょう もういっちょ! 4" },
  ],
  // INMU KING (133 BPM): 「田所浩二！」と「お前やりますねスギ」。曲の決め手のミームフレーズ。
  // ステップ 102, 474, 492, 1000, 1020, 1656, 1676, 1931。
  "inmu-king": [
    { timeMs: 15113, label: "田所浩二！田所浩二！ 1" },
    { timeMs: 57068, label: "お前やりますねスギ 1" },
    { timeMs: 59098, label: "田所浩二！田所浩二！ 2" },
    { timeMs: 116391, label: "お前やりますねスギ 2" },
    { timeMs: 118647, label: "田所浩二！田所浩二！ 3" },
    { timeMs: 190376, label: "お前やりますねスギ 3" },
    { timeMs: 192632, label: "田所浩二！田所浩二！ 4" },
    { timeMs: 221391, label: "お前やりますねスギ 4" },
  ],
  // しわあわせ (80 BPM): サビの「変わらない」「変われないよ 僕ら」。
  // ステップ 221, 236, 607, 623, 871, 887。
  "vaundy-shiawase": [
    { timeMs: 47438, label: "変わらない 1" },
    { timeMs: 50250, label: "変われないよ 僕ら 1" },
    { timeMs: 119812, label: "変わらない 2" },
    { timeMs: 122812, label: "変われないよ 僕ら 2" },
    { timeMs: 169312, label: "変わらない 3" },
    { timeMs: 172312, label: "変われないよ 僕ら 3" },
  ],
  // 踊り子 (157 BPM): 象徴的な「とぅるるる」スキャットと「止まりどっかで またやり直せたら」。
  // ステップ 416, 604, 1181, 1372, 1727, 2172。
  "vaundy-odori-ko": [
    { timeMs: 42803, label: "止まりどっかで またやり直せたら 1" },
    { timeMs: 60764, label: "とぅるるる とぅるるる とぅるる 1" },
    { timeMs: 115892, label: "止まりどっかで またやり直せたら 2" },
    { timeMs: 134140, label: "とぅるるる とぅるるる とぅるる 2" },
    { timeMs: 168057, label: "止まりどっかで またやり直せたら 3" },
    { timeMs: 210573, label: "とぅるるる とぅるるる とぅるる 3" },
  ],
  // 不可幸力 (94 BPM): 「Welcome to the dirty night」と「みんな心の中までイカレちまっている」。サビの連呼。
  // ステップ 306, 316, 578, 588, 1072, 1084。
  "vaundy-fukakouryoku": [
    { timeMs: 53936, label: "Welcome to the dirty night 1" },
    { timeMs: 55532, label: "みんな心の中までイカレちまっている 1" },
    { timeMs: 97340, label: "Welcome to the dirty night 2" },
    { timeMs: 98936, label: "みんな心の中までイカレちまっている 2" },
    { timeMs: 176170, label: "Welcome to the dirty night 3" },
    { timeMs: 178085, label: "みんな心の中までイカレちまっている 3" },
  ],
  // napori (130 BPM): タイトル「Napori ずっといたいよ」と「絡めあっていく」。
  // ステップ 413, 523, 921, 1033, 1320, 1433, 1561。
  "vaundy-napori": [
    { timeMs: 51346, label: "Napori ずっといたいよ 1" },
    { timeMs: 64038, label: "絡めあっていく 1" },
    { timeMs: 109962, label: "Napori ずっといたいよ 2" },
    { timeMs: 122885, label: "絡めあっていく 2" },
    { timeMs: 156000, label: "Napori ずっといたいよ 3" },
    { timeMs: 169038, label: "絡めあっていく 3" },
    { timeMs: 183808, label: "絡めあっていく 4" },
  ],
  // 花占い (135 BPM): 「僕達の千年の恋は」「僕達は千年後もまだ」。サビの決め手。
  // ステップ 628, 692, 1202, 1268, 1524, 1588。
  "vaundy-hanauranai": [
    { timeMs: 73333, label: "僕達の千年の恋は 1" },
    { timeMs: 80444, label: "僕達は千年後もまだ 1" },
    { timeMs: 137111, label: "僕達の千年の恋は 2" },
    { timeMs: 144444, label: "僕達は千年後もまだ 2" },
    { timeMs: 172889, label: "僕達の千年の恋は 3" },
    { timeMs: 180000, label: "僕達は千年後もまだ 3" },
  ],
  // 東京フラッシュ (110.3 BPM): タイトル「東京フラッシュ」と「何処へ行こう 何処へ行こうかわらないよ」。
  // ステップ 427, 470, 541, 1017, 1069, 1141, 1400, 1546。
  "vaundy-tokyo-flash": [
    { timeMs: 62421, label: "東京フラッシュ君の目が覚めたら 1" },
    { timeMs: 68268, label: "何処へ行こう 何処へ行こうかわらないよ 1" },
    { timeMs: 77924, label: "何処へ行こう 何処へ行こうかわらないよ 2" },
    { timeMs: 142656, label: "東京フラッシュ君の目が覚めたら 2" },
    { timeMs: 149728, label: "何処へ行こう 何処へ行こうかわらないよ 3" },
    { timeMs: 159519, label: "何処へ行こう 何処へ行こうかわらないよ 4" },
    { timeMs: 194742, label: "東京フラッシュ君の目が覚めたら 3" },
    { timeMs: 214597, label: "東京フラッシュ君の目が覚めたら 4" },
  ],
  // タイムパラドックス (82 BPM): 繰り返し行「きっと笑ってくれるから」「これは いつか…」＋サビ頭「いつも笑ってるんだよ」。
  // ステップ 327, 349, 583, 605, 869。
  "vaundy-time-paradox": [
    { timeMs: 65671, label: "きっと笑ってくれるから 1" },
    { timeMs: 69695, label: "これは いつか この先出会うあなたの 1" },
    { timeMs: 112500, label: "きっと笑ってくれるから 2" },
    { timeMs: 116524, label: "これは いつか この先出会うあなたの 2" },
    { timeMs: 164817, label: "いつも笑ってるんだよ (サビ頭)" },
  ],
  // そんなbitterな話 (178 BPM): 「消えることも 見えることも」と「忘れることもできぬように」。サビの決め手。
  // ステップ 757, 820, 1012, 1076, 1909, 2676, 2740。
  "vaundy-sonna-bitter-na-hanashi": [
    { timeMs: 66489, label: "消えることも 見えることも 1" },
    { timeMs: 71798, label: "忘れることもできぬように 1" },
    { timeMs: 87978, label: "消えることも 見えることも 2" },
    { timeMs: 93371, label: "忘れることもできぬように 2" },
    { timeMs: 163567, label: "消えることも 見えることも 3" },
    { timeMs: 228202, label: "消えることも 見えることも 4" },
    { timeMs: 233596, label: "忘れることもできぬように 3" },
  ],
  // 恋風邪にのせて (118 BPM): 「くだらない愛で 僕たちはいつも笑っている」「思い出す日々が 僕たちを悲しませるの」。
  // ステップ 313, 376, 953, 1020, 1480, 1546。
  "vaundy-koikaze-ni-nosete": [
    { timeMs: 43856, label: "くだらない愛で 僕たちはいつも笑っている 1" },
    { timeMs: 51864, label: "思い出す日々が 僕たちを悲しませるの 1" },
    { timeMs: 125212, label: "くだらない愛で 僕たちはいつも笑っている 2" },
    { timeMs: 133729, label: "思い出す日々が 僕たちを悲しませるの 2" },
    { timeMs: 192203, label: "くだらない愛で 僕たちはいつも笑っている 3" },
    { timeMs: 200593, label: "思い出す日々が 僕たちを悲しませるの 3" },
  ],
  // CHAINSAW BLOOD (147 BPM): タイトルシャウト「CHAINSAW BLOOD」と「血がたぎってもう煮立ってもう」。
  // ステップ 352, 368, 484, 498, 1118, 1136, 1254, 1264。
  "vaundy-chainsaw-blood": [
    { timeMs: 39184, label: "CHAINSAW BLOOD 1" },
    { timeMs: 40816, label: "血がたぎってもう煮立ってもう 1" },
    { timeMs: 52653, label: "CHAINSAW BLOOD 2" },
    { timeMs: 54082, label: "血がたぎってもう煮立ってもう 2" },
    { timeMs: 117347, label: "CHAINSAW BLOOD 3" },
    { timeMs: 119184, label: "血がたぎってもう煮立ってもう 3" },
    { timeMs: 131224, label: "CHAINSAW BLOOD 4" },
    { timeMs: 132245, label: "血がたぎってもう煮立ってもう 4" },
  ],
  // 泣き地蔵 (120 BPM): 「何回目の最後の警告？」と「じゃあここらで」。サビの掛け合い。
  // ステップ 288, 302, 624, 638, 962, 974。
  "vaundy-nakijizo": [
    { timeMs: 40000, label: "何回目の最後の警告？ 1" },
    { timeMs: 41750, label: "じゃあここらで 1" },
    { timeMs: 82000, label: "何回目の最後の警告？ 2" },
    { timeMs: 83750, label: "じゃあここらで 2" },
    { timeMs: 124250, label: "何回目の最後の警告？ 3" },
    { timeMs: 125750, label: "じゃあここらで 3" },
  ],
  // B.B.B (Bigger Badder Better) (feat. A2O LTG) (108 BPM): 「I'm cooler than you」と「Than the cool kids, than the cool kids」。タイトル B.B.B の決め手。
  // ステップ 17, 364, 428, 468, 530, 594, 874, 936。
  "a2o-bbb": [
    { timeMs: 6806, label: "I'm cooler than you 1" },
    { timeMs: 55000, label: "Than the cool kids, than the 1" },
    { timeMs: 63889, label: "Than the cool kids, than the 2" },
    { timeMs: 69444, label: "I'm cooler than you 2" },
    { timeMs: 78056, label: "I'm cooler than you 3" },
    { timeMs: 86944, label: "I'm cooler than you 4" },
    { timeMs: 125833, label: "Than the cool kids, than the 3" },
    { timeMs: 134444, label: "Than the cool kids, than the 4" },
  ],
  // Love Got Me Ooh (196 BPM): タイトル「Your love got me ooh」と「And I li-li-li-like that」。
  // ステップ 468, 492, 684, 1108, 1128, 1324, 1760。
  "a2o-love-got-me-ooh": [
    { timeMs: 38265, label: "Your love got me ooh (Woo) 1" },
    { timeMs: 40102, label: "And I li-li-li-like that (Li 1" },
    { timeMs: 54796, label: "And I li-li-li-like that (Li 2" },
    { timeMs: 87245, label: "Your love got me ooh (Woo) 2" },
    { timeMs: 88776, label: "And I li-li-li-like that (Li 3" },
    { timeMs: 103776, label: "And I li-li-li-like that (Li 4" },
    { timeMs: 137143, label: "Your love got me ooh (Woo) 3" },
  ],
  // BAD HABITS TONITE (118 BPM): タイトル「Bad habits tonite」の連呼と「Ruo chengfa shi ai」。
  // ステップ 300, 320, 365, 428, 500, 732, 1148。
  "a2o-bad-habits-tonite": [
    { timeMs: 42203, label: "Bad habits tonite 1" },
    { timeMs: 44746, label: "Ruo chengfa shi ai 1" },
    { timeMs: 50466, label: "Bad habits tonite 2" },
    { timeMs: 58475, label: "Bad habits tonite 3" },
    { timeMs: 67627, label: "Bad habits tonite 4" },
    { timeMs: 97119, label: "Ruo chengfa shi ai 2" },
    { timeMs: 150000, label: "Ruo chengfa shi ai 3" },
  ],
  // Dancing in the Dark (63.5 BPM): タイトル「We're dancing, dancing in the dark」。サビの繰り返し。
  // ステップ 206, 214, 528, 534, 593, 606。
  "a2o-dancing-in-the-dark": [
    { timeMs: 56220, label: "We're dancing, dancing in th 1" },
    { timeMs: 58110, label: "We're dancing, dancing in th 1" },
    { timeMs: 132283, label: "We're dancing, dancing in th 2" },
    { timeMs: 133701, label: "We're dancing, dancing in th 2" },
    { timeMs: 147638, label: "We're dancing, dancing in th 3" },
    { timeMs: 150709, label: "We're dancing, dancing in th 3" },
  ],
  // PAPARAZZI ARRIVE (76 BPM): タイトル「I'm not gonna run, paparazzi, arrive」とチャント「hey, yeah, yeah, yeah」。
  // ステップ 113, 208, 304, 400, 418, 705。
  "a2o-paparazzi-arrive": [
    { timeMs: 28618, label: "I'm not gonna run, paparazzi 1" },
    { timeMs: 47368, label: "I'm not gonna run, paparazzi 2" },
    { timeMs: 66316, label: "I'm not gonna run, paparazzi 3" },
    { timeMs: 85263, label: "I'm not gonna run, paparazzi 4" },
    { timeMs: 88816, label: "hey, yeah, yeah, yeah 1" },
    { timeMs: 145461, label: "hey, yeah, yeah, yeah 2" },
  ],
  // I Follow (129.5 BPM): 「Where you go I follow」と「I'll follow」。タイトルフレーズ。
  // ステップ 455, 557, 569, 1016, 1117, 1229, 1295。
  "a2o-i-follow": [
    { timeMs: 56409, label: "Where you go I follow 1" },
    { timeMs: 68224, label: "I'll follow 1" },
    { timeMs: 69614, label: "Where you go I follow 2" },
    { timeMs: 121390, label: "Where you go I follow 3" },
    { timeMs: 133089, label: "I'll follow 2" },
    { timeMs: 146062, label: "I'll follow 3" },
    { timeMs: 153707, label: "Where you go I follow 4" },
  ],
  // Rain On My Parade (135 BPM): 「Let the rain fall down and water me」と「Go ahead and hail on my parade」。タイトルフレーズ。
  // ステップ 620, 680, 1324, 1385, 1900, 1961。
  "a2o-rain-on-my-parade": [
    { timeMs: 72444, label: "Let the rain fall down and w 1" },
    { timeMs: 79111, label: "Go ahead and hail on my para 1" },
    { timeMs: 150667, label: "Let the rain fall down and w 2" },
    { timeMs: 157444, label: "Go ahead and hail on my para 2" },
    { timeMs: 214667, label: "Let the rain fall down and w 3" },
    { timeMs: 221444, label: "Go ahead and hail on my para 3" },
  ],
  // Pretender (92 BPM): サビの「グッバイ」と「君の運命のヒトは僕じゃない」。曲の看板フレーズ。
  // ステップ 534, 542, 664, 1114, 1367, 1374。
  "higedan-pretender": [
    { timeMs: 92283, label: "グッバイ 1" },
    { timeMs: 93587, label: "君の運命のヒトは僕じゃない 1" },
    { timeMs: 113478, label: "グッバイ 2" },
    { timeMs: 186848, label: "グッバイ 3" },
    { timeMs: 228098, label: "グッバイ 4" },
    { timeMs: 229239, label: "君の運命のヒトは僕じゃない 2" },
  ],
  // Subtitle (130 BPM): サビの「愛してるよりも愛が届くまで」「もう少しだけ待ってて」＋サビ頭。
  // ステップ 816, 871, 2199, 2252, 2336。
  "higedan-subtitle": [
    { timeMs: 97846, label: "愛してるよりも愛が届くまで 1" },
    { timeMs: 104192, label: "もう少しだけ待ってて 1" },
    { timeMs: 257423, label: "愛してるよりも愛が届くまで 2" },
    { timeMs: 263538, label: "もう少しだけ待ってて 2" },
    { timeMs: 273231, label: "言葉など何も欲しくないほど (サビ頭)" },
  ],
  // I LOVE... (129 BPM): 「イレギュラー」と「I LOVE その続きを贈らせて」＋サビ頭。
  // ステップ 650, 830, 1604, 1910, 2090。
  "higedan-i-love": [
    { timeMs: 79302, label: "イレギュラー 1" },
    { timeMs: 100233, label: "I LOVE その続きを贈らせて 1" },
    { timeMs: 190233, label: "喜びも 悲しみも 句読点の無い思いも (サビ頭)" },
    { timeMs: 225814, label: "イレギュラー 2" },
    { timeMs: 246744, label: "I LOVE その続きを贈らせて 2" },
  ],
  // 115万キロのフィルム (97 BPM): 「ほら、ここで君が笑うシーンが見どころなんだからさ」「写真にも映せやしない…」＋サビ頭。
  // ステップ 427, 491, 1299, 1489, 1549。
  "higedan-115man-kiro-no-film": [
    { timeMs: 70979, label: "ほら、ここで君が笑うシーンが見どころなんだからさ Ah 1" },
    { timeMs: 80876, label: "写真にも映せやしないとても些細なその仕草に 1" },
    { timeMs: 205825, label: "クランクアップがいつなのか僕らには決められない (サビ頭)" },
    { timeMs: 235206, label: "ほら、ここで君が笑うシーンが見どころなんだからさ Ah 2" },
    { timeMs: 244485, label: "写真にも映せやしないとても些細なその仕草に 2" },
  ],
  // ミックスナッツ (150 BPM): 「隠し事だらけ 継ぎ接ぎだらけの home, you know?」と「仮初めまみれの日常だけど」。
  // ステップ 534, 733, 1620, 1819。
  "higedan-mixed-nuts": [
    { timeMs: 56600, label: "隠し事だらけ 継ぎ接ぎだらけの home, you kn 1" },
    { timeMs: 76500, label: "仮初めまみれの日常だけど 1" },
    { timeMs: 165200, label: "隠し事だらけ 継ぎ接ぎだらけの home, you kn 2" },
    { timeMs: 185100, label: "仮初めまみれの日常だけど 2" },
  ],
  // 宿命 (109.3 BPM): サビの「奇跡じゃなくていい 美しくなくていい」「生きがいってやつが光輝くから」。offset 0 だが実測でグリッドに一致。
  // ステップ 398, 420, 1550, 1590。
  "higedan-shukumei": [
    { timeMs: 59012, label: "奇跡じゃなくていい 美しくなくていい 1" },
    { timeMs: 62031, label: "生きがいってやつが光輝くから 1" },
    { timeMs: 217109, label: "奇跡じゃなくていい 美しくなくていい 2" },
    { timeMs: 222598, label: "生きがいってやつが光輝くから 2" },
  ],
  // Cry Baby (100 BPM): 「何度も 青アザだらけで涙を」「流して 流して」＋サビ頭。
  // ステップ 292, 328, 1104, 1138, 1232。
  "higedan-cry-baby": [
    { timeMs: 48600, label: "何度も 青アザだらけで涙を 1" },
    { timeMs: 54000, label: "流して 流して 1" },
    { timeMs: 170400, label: "何度も 青アザだらけで涙を 2" },
    { timeMs: 175500, label: "流して 流して 2" },
    { timeMs: 189600, label: "なぜだろう 喜びよりも心地よい 痛み (サビ頭)" },
  ],
  // イエスタデイ (130 BPM): 「世界が後ろから指さしても」＋サビ頭「不器用ながら繋いだ この手はもう」。
  // ステップ 1176, 1974, 2359。
  "higedan-yesterday": [
    { timeMs: 139385, label: "世界が後ろから指さしても 1" },
    { timeMs: 231462, label: "世界が後ろから指さしても 2" },
    { timeMs: 275885, label: "不器用ながら繋いだ この手はもう (サビ頭)" },
  ],
  // ノーダウト (150 BPM): 「Let me show 神様も」「ハマるほどの大嘘を oh」。サビの決め手。
  // ステップ 404, 430, 1041, 1068, 1551, 1581。
  "higedan-no-doubt": [
    { timeMs: 43600, label: "Let me show 神様も 1" },
    { timeMs: 46200, label: "ハマるほどの大嘘を oh 1" },
    { timeMs: 107300, label: "Let me show 神様も 2" },
    { timeMs: 110000, label: "ハマるほどの大嘘を oh 2" },
    { timeMs: 158300, label: "Let me show 神様も 3" },
    { timeMs: 161300, label: "ハマるほどの大嘘を oh 3" },
  ],
  // TATTOO (97 BPM): 「多分世界が次のフェーズへ行こうと…」「なんてさ 本気で…TATTOO」＋サビ頭。
  // ステップ 502, 632, 1446, 1540, 1572。
  "higedan-tattoo": [
    { timeMs: 82577, label: "多分世界が次のフェーズへ行こうと見つけてみせるよ 1" },
    { timeMs: 102680, label: "なんてさ 本気で思っちゃう心の恥ずかしさが僕らだけにある 1" },
    { timeMs: 228557, label: "多分世界が次のフェーズへ行こうと見つけてみせるよ 2" },
    { timeMs: 243093, label: "きっとありふれてないくらいが大切なんじゃない？ (サビ頭)" },
    { timeMs: 248041, label: "なんてさ 本気で思っちゃう心の恥ずかしさが僕らだけにある 2" },
  ],
  // Laughter (120 BPM): 「翼は動きますか？本当に飛べますか？」「YesもNoも言わずに…」＋サビ頭。
  // ステップ 695, 744, 2081, 2387, 2441。
  "higedan-laughter": [
    { timeMs: 90875, label: "翼は動きますか？本当に飛べますか？ 1" },
    { timeMs: 97000, label: "YesもNoも言わずに真っ直ぐに空を見てた 1" },
    { timeMs: 264125, label: "海鳴りよりも強く 稲妻よりも速く 羽ばたいて前途を目指し (サビ頭)" },
    { timeMs: 302375, label: "翼は動きますか？本当に飛べますか？ 2" },
    { timeMs: 309125, label: "YesもNoも言わずに真っ直ぐに空を見てた 2" },
  ],
  // Universe (93 BPM): 「嬉しい悲しいどっち？」「正しい間違いどっち？」。サビの問いかけ。
  // ステップ 216, 233, 730, 744。
  "higedan-universe": [
    { timeMs: 40000, label: "嬉しい悲しいどっち？ 1" },
    { timeMs: 42742, label: "正しい間違いどっち？ 1" },
    { timeMs: 122903, label: "嬉しい悲しいどっち？ 2" },
    { timeMs: 125161, label: "正しい間違いどっち？ 2" },
  ],
  // HELLO (127 BPM): タイトル「Hello!」と「Hello 360度 僕らを包むこの世のBeautiful」＋サビ頭。
  // ステップ 31, 560, 1320, 1776, 2032。
  "higedan-hello": [
    { timeMs: 7441, label: "Hello! 1" },
    { timeMs: 69921, label: "Hello 360度 僕らを包むこの世のBeautifu 1" },
    { timeMs: 159685, label: "揶揄されたとしても (サビ頭)" },
    { timeMs: 213543, label: "Hello 360度 僕らを包むこの世のBeautifu 2" },
    { timeMs: 243780, label: "Hello! 2" },
  ],
  // SOULSOUP (144 BPM): 「震える指 汗ばむ襟…」「流し込む度 増してく渇き…」＋サビ頭。
  // ステップ 1008, 1132, 1900, 2093, 2220。
  "higedan-soul-soup": [
    { timeMs: 108333, label: "震える指 汗ばむ襟 痛みと疲れと失敗を 1" },
    { timeMs: 121250, label: "流し込む度 増してく渇き 泡立つ不気味な祝杯を 1" },
    { timeMs: 201250, label: "ご馳走様と共に僕は もう一度宿したいんだ (サビ頭)" },
    { timeMs: 221354, label: "震える指 汗ばむ襟 痛みと疲れと失敗を 2" },
    { timeMs: 234583, label: "流し込む度 増してく渇き 泡立つ不気味な祝杯を 2" },
  ],
  // Anarchy (134 BPM): 「どうかしてる どうかしてる」と「浮き足立った心が煙を上げる」。
  // ステップ 544, 568, 1712, 1736。
  "higedan-anarchy": [
    { timeMs: 64478, label: "どうかしてる どうかしてる 1" },
    { timeMs: 67164, label: "浮き足立った心が煙を上げる 1" },
    { timeMs: 195224, label: "どうかしてる どうかしてる 2" },
    { timeMs: 197910, label: "浮き足立った心が煙を上げる 2" },
  ],
  // SMILEY (feat. BIBI) (104 BPM): 「Just smile away, just smile away」と「안녕이라 말할래 with my smiley face」。アウトロの3点目はオンセット範囲外＋ピークが窓端のため除外し6点。
  // ステップ 268, 353, 374, 672, 756, 776。
  "yena-smiley": [
    { timeMs: 43269, label: "Just smile away, just smile  1" },
    { timeMs: 55529, label: "Just smile away, just smile  2" },
    { timeMs: 58558, label: "안녕이라 말할래 with my smiley face 1" },
    { timeMs: 101538, label: "Just smile away, just smile  3" },
    { timeMs: 113654, label: "Just smile away, just smile  4" },
    { timeMs: 116538, label: "안녕이라 말할래 with my smiley face 2" },
  ],
  // SMARTPHONE (88 BPM): 「Push! Swipe! 아무렇게」と「여기, 여기 붙어라, smartphone」。タイトルフレーズ。
  // ステップ 192, 239, 302, 544, 590, 656, 864。
  "yena-smartphone": [
    { timeMs: 38182, label: "Push! Swipe! 아무렇게 1" },
    { timeMs: 46193, label: "여기, 여기 붙어라, smartphone 1" },
    { timeMs: 56932, label: "여기, 여기 붙어라, smartphone 2" },
    { timeMs: 98182, label: "Push! Swipe! 아무렇게 2" },
    { timeMs: 106023, label: "여기, 여기 붙어라, smartphone 3" },
    { timeMs: 117273, label: "여기, 여기 붙어라, smartphone 4" },
    { timeMs: 152727, label: "Push! Swipe! 아무렇게 3" },
  ],
  // Hate Rodrigo (feat. YUQI) (113.3 BPM): 「Hate you, call 9-1-1」と「I'm not jealousy, Rodrigo」。タイトルフレーズ。
  // ステップ 356, 426, 793, 855, 1050, 1111, 1197。
  "yena-hate-rodrigo": [
    { timeMs: 51368, label: "Hate you, call 9-1-1 1" },
    { timeMs: 60635, label: "I'm not jealousy, Rodrigo 1" },
    { timeMs: 109223, label: "Hate you, call 9-1-1 2" },
    { timeMs: 117432, label: "I'm not jealousy, Rodrigo 2" },
    { timeMs: 143248, label: "Hate you, call 9-1-1 3" },
    { timeMs: 151324, label: "I'm not jealousy, Rodrigo 3" },
    { timeMs: 162710, label: "I'm not jealousy, Rodrigo 4" },
  ],
  // NEMONEMO (138 BPM): タイトル「네모네모 네모네모 sign」と「삐뚤빼뚤해 like」。冒頭1点は譜面開始前のため除外。
  // ステップ 23, 469, 498, 944, 970, 1328, 1354。
  "yena-nemonemo": [
    { timeMs: 5978, label: "삐뚤빼뚤해 like 1" },
    { timeMs: 54457, label: "삐뚤빼뚤해 like 2" },
    { timeMs: 57609, label: "네모네모 네모네모 sign 2" },
    { timeMs: 106087, label: "삐뚤빼뚤해 like 3" },
    { timeMs: 108913, label: "네모네모 네모네모 sign 3" },
    { timeMs: 147826, label: "삐뚤빼뚤해 like 4" },
    { timeMs: 150652, label: "네모네모 네모네모 sign 4" },
  ],
  // Love War (feat. BE'O) (150 BPM): 「Oh, my lover, it's a love war, it's so over」と「I'm so over, yeah, so over」。タイトルフレーズ。
  // ステップ 660, 733, 757, 829, 1621, 1693, 1717, 1789。
  "yena-love-war": [
    { timeMs: 69200, label: "Oh, my lover, it's a love wa 1" },
    { timeMs: 76500, label: "I'm so over, yeah, so over 1" },
    { timeMs: 78900, label: "Oh, my lover, it's a love wa 2" },
    { timeMs: 86100, label: "I'm so over, yeah, so over 2" },
    { timeMs: 165300, label: "Oh, my lover, it's a love wa 3" },
    { timeMs: 172500, label: "I'm so over, yeah, so over 3" },
    { timeMs: 174900, label: "Oh, my lover, it's a love wa 4" },
    { timeMs: 182100, label: "I'm so over, yeah, so over 4" },
  ],
  // Good Morning (182 BPM): 「(Sun's up) sun's up, what's up?」と「Baby, what a good morning」。冒頭1点は譜面開始前のため除外。
  // ステップ 428, 622, 656, 1100, 1294, 1328, 2000。
  "yena-good-morning": [
    { timeMs: 37912, label: "(Sun's up) sun's up (what's  1" },
    { timeMs: 53901, label: "(Sun's up) sun's up (what's  2" },
    { timeMs: 56703, label: "Baby, what a good morning 2" },
    { timeMs: 93297, label: "(Sun's up) sun's up (what's  3" },
    { timeMs: 109286, label: "(Sun's up) sun's up (what's  4" },
    { timeMs: 112088, label: "Baby, what a good morning 3" },
    { timeMs: 167473, label: "Baby, what a good morning 4" },
  ],
  // DNA (175 BPM): タイトル「It's DNA」と「この声に潜む DNA」。
  // ステップ 2, 85, 638, 858, 1406, 1622, 1806, 2026。
  "yena-dna": [
    { timeMs: 2914, label: "この声に潜む DNA 1" },
    { timeMs: 10029, label: "It's DNA 1" },
    { timeMs: 57429, label: "この声に潜む DNA 2" },
    { timeMs: 76286, label: "It's DNA 2" },
    { timeMs: 123257, label: "この声に潜む DNA 3" },
    { timeMs: 141771, label: "It's DNA 3" },
    { timeMs: 157543, label: "この声に潜む DNA 4" },
    { timeMs: 176400, label: "It's DNA 4" },
  ],
  // Catch Catch (138 BPM): タイトル「Catch, catch」とスキャット「Da, da-ra-da-da」。曲の看板。
  // ステップ 40, 542, 552, 1118, 1127, 1454, 1463。
  "yena-catch-catch": [
    { timeMs: 7826, label: "Da, da-ra-da-da 1" },
    { timeMs: 62391, label: "Catch, catch 1" },
    { timeMs: 63478, label: "Da, da-ra-da-da 2" },
    { timeMs: 125000, label: "Catch, catch 2" },
    { timeMs: 125978, label: "Da, da-ra-da-da 3" },
    { timeMs: 161522, label: "Catch, catch 3" },
    { timeMs: 162500, label: "Da, da-ra-da-da 4" },
  ],
  // Chessboard (82 BPM): 最終サビ (chorus@222.5s) のクライマックス「繰り返しも迷いも後悔も旅立ちも全て」「美しい緑色」×2。LRCに繰り返し行がないためサビ頭＋繰り返しフレーズで特定。
  // ステップ 1206, 1256, 1384。
  "higedan-chessboard": [
    { timeMs: 226463, label: "繰り返しも迷いも後悔も旅立ちも全て (サビ頭)" },
    { timeMs: 235610, label: "美しい緑色 こちらには見えているよ" },
    { timeMs: 259024, label: "美しい緑色 役に立たない思い出も" },
  ],
};

/** キーポイントの時刻リスト (譜面時刻 ms、昇順)。無い曲は空配列。 */
export function keyPointTimes(song: RhythmSong, difficulty?: RhythmDifficulty): number[] {
  const pts = RHYTHM_KEY_POINTS[song.id];
  if (!pts) return [];
  // 区間オフセット / パリティシフトがある曲は、譜面上のキーポイント時刻は
  // シフト後 (パリティはキーポイント時刻の属する16分ステップで決まる)。
  // 難易度を指定すれば難易度別オフセットも加える (譜面のノーツ時刻と一致
  // させるため)。省略時は従来通り (区間 + パリティのみ)。
  return pts.map((p) => p.timeMs + sectionShiftMs(song, p.timeMs) + parityShiftMs(song, p.timeMs) +
    (difficulty === undefined ? 0 : difficultyShiftMs(song, difficulty)));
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
    // 区間オフセット / パリティシフト / 難易度別オフセットがある曲は、対象
    // ノーツが p.timeMs + シフトの位置にある (難易度は譜面のものを使う)。
    const shiftedTimeMs = p.timeMs + sectionShiftMs(song, p.timeMs) + parityShiftMs(song, p.timeMs) +
      difficultyShiftMs(song, chart.difficulty);
    const at = keyNoteIndicesAt(notes, shiftedTimeMs);
    if (at.length > 0) {
      for (const i of at) keyIndices.add(i);
      continue;
    }
    // ノーツが無いのでタップを追加する。置けるレーンが無ければ諦める。
    const lane = freeLaneFor(notes, shiftedTimeMs, beatMs * 0.5);
    if (lane < 0) continue;
    const note: RhythmNote = { time: shiftedTimeMs, lane, type: "tap" };
    let pos = notes.findIndex((n) => n.time > shiftedTimeMs);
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
    const shiftedTimeMs = p.timeMs + sectionShiftMs(song, p.timeMs) + parityShiftMs(song, p.timeMs) +
      difficultyShiftMs(song, chart.difficulty);
    for (const i of keyNoteIndicesAt(chart.notes, shiftedTimeMs)) out.add(i);
  }
  return out;
}
