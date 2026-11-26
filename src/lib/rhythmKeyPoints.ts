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
  // 群青 (135 BPM): サビ「感じたままに描く/進む/全てを賭けて描く」各4個。
  // ステップ 320, 374, 444, 496, 888, 948, 1010, 1068, 1616, 1676, 1736, 1792。
  "yoasobi-gunjou": [
    { timeMs: 39111, label: "感じたままに描く" },
    { timeMs: 45111, label: "眠い空気纏う朝に" },
    { timeMs: 52889, label: "好きなものを好きだと言う" },
    { timeMs: 58667, label: "本当の自分" },
    { timeMs: 102222, label: "感じたままに進む" },
    { timeMs: 108889, label: "重いまぶた擦る夜に" },
    { timeMs: 115778, label: "好きなことを続けること" },
    { timeMs: 122222, label: "何枚でも ほら何枚でも" },
    { timeMs: 183111, label: "全てを賭けて描く" },
    { timeMs: 189778, label: "朝も夜も走り続け" },
    { timeMs: 196444, label: "好きなものと向き合うこと" },
    { timeMs: 202667, label: "もう今はあの日の透明な僕じゃない" },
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
  // 夜に駆ける (130 BPM): サビ「騒がしい日々に笑えない君に」ほか各4個。ch2の201231はlv3（サビ2前半は静かなため）。
  // ステップ 612, 660, 736, 788, 1600, 1712, 1764, 1804, 1822, 1880, 1940, 2040。
  "yoasobi-yoru-ni-kakeru": [
    { timeMs: 74308, label: "騒がしい日々に笑えない君に" },
    { timeMs: 79846, label: "明けない夜に落ちてゆく前に" },
    { timeMs: 88615, label: "忘れてしまいたくて閉じ込めた日々も" },
    { timeMs: 94615, label: "怖くないよいつか日が昇るまで" },
    { timeMs: 188308, label: "騒がしい日々に笑えなくなっていた" },
    { timeMs: 201231, label: "明けない夜に零れた涙も" },
    { timeMs: 207231, label: "変わらない日々に泣いていた僕を" },
    { timeMs: 211846, label: "君は優しく終わりへと誘う" },
    { timeMs: 213923, label: "沈むように溶けてゆくように" },
    { timeMs: 220615, label: "忘れてしまいたくて閉じ込めた日々に" },
    { timeMs: 227538, label: "涼しい風が空を泳ぐように今" },
    { timeMs: 239077, label: "二人いま 夜に駆け出していく" },
  ],
  // 勇者 (208 BPM): サビ「同じ途を選んだ」ほか各4個。LRC行頭とオンセット強度で照合。
  // ステップ 764, 814, 876, 1000, 2104, 2164, 2212, 2292, 2364, 2409, 2452, 2499。
  "yoasobi-yuusha": [
    { timeMs: 57404, label: "同じ途を選んだ" },
    { timeMs: 61010, label: "いつの間にかどうして" },
    { timeMs: 65481, label: "頬を伝う涙の理由をもっと" },
    { timeMs: 74423, label: "きっと見つけられる" },
    { timeMs: 154038, label: "知りたいんだ" },
    { timeMs: 158365, label: "優しく微笑みかける" },
    { timeMs: 161827, label: "君がいるから" },
    { timeMs: 167596, label: "間奏の決め手" },
    { timeMs: 172788, label: "新たな旅の始まりは" },
    { timeMs: 176034, label: "君が守り抜いたこの地に" },
    { timeMs: 179135, label: "芽吹いた命と共に" },
    { timeMs: 182524, label: "芽吹いた命と共に 2" },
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
  // Talk Saxy (89 BPM): サビ「Ra-pa-pa-pa, talk saxy」ほか各4個。LRC行頭とオンセット強度で照合。BPMは89で確定（Wikipedia・TuneBat・推定器89.1）。
  // ステップ 278, 298, 320, 342, 656, 682, 714, 736, 938, 970, 992, 1012。
  "riize-talk-saxy": [
    { timeMs: 52247, label: "Ra-pa-pa-pa, talk saxy 1" },
    { timeMs: 55618, label: "Ra-pa-pa-pa, talk saxy 2" },
    { timeMs: 59326, label: "talk saxy 3" },
    { timeMs: 63034, label: "talk saxy 4" },
    { timeMs: 115955, label: "Ra-pa-pa-pa, talk saxy 5" },
    { timeMs: 120337, label: "talk saxy 6" },
    { timeMs: 125730, label: "talk saxy 7" },
    { timeMs: 129438, label: "Get it straight to the point" },
    { timeMs: 163483, label: "talk saxy 8" },
    { timeMs: 168876, label: "talk saxy 9" },
    { timeMs: 172584, label: "talk saxy 10" },
    { timeMs: 175955, label: "Get it straight to the point 2" },
  ],
  // Insomnia (144 BPM): サビ「I stay up all night」ほか各4個。LRC行頭とオンセット強度で照合。BPMは144で確定（推定器143.9・グリッド集中度1.515x）。音源はMusicCoreライブ映像のため歓声が入る。
  // ステップ 256, 308, 340, 372, 660, 712, 756, 786, 1420, 1464, 1497, 1532。
  "riize-insomnia": [
    { timeMs: 30000, label: "Bulpyeonhae nae chimdaega" },
    { timeMs: 35417, label: "Jeo munteume wae bichi" },
    { timeMs: 38750, label: "Wish I could leave it alone" },
    { timeMs: 42083, label: "I'm addicted to you" },
    { timeMs: 72083, label: "I stay up all night 1" },
    { timeMs: 77500, label: "Stay up all night 1" },
    { timeMs: 82083, label: "I stay up all night 2" },
    { timeMs: 85208, label: "Till I see the sun" },
    { timeMs: 151250, label: "Till I see the morning 2" },
    { timeMs: 155833, label: "Stay up all night 2" },
    { timeMs: 159271, label: "Stay up all night 3" },
    { timeMs: 162917, label: "I stay up all night 3" },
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
  // 恋を知らない君へ (128 BPM): 歌詞ファイルなしのため密度でサビ推定（30s/70s/210s）。
  // ステップ 208, 238, 293, 352, 591, 637, 762, 836, 1748, 1844, 1953, 1979。
  "news-koi-wo-shiranai-kimi-e": [
    { timeMs: 28125, label: "chA 恋を知らない君へ 1" },
    { timeMs: 31641, label: "chA 恋を知らない君へ 2" },
    { timeMs: 38086, label: "chA 恋を知らない君へ 3" },
    { timeMs: 45000, label: "chA 恋を知らない君へ 4" },
    { timeMs: 73008, label: "chB 恋を知らない君へ 1" },
    { timeMs: 78398, label: "chB 恋を知らない君へ 2" },
    { timeMs: 93047, label: "chB 恋を知らない君へ 3" },
    { timeMs: 101719, label: "chB 恋を知らない君へ 4" },
    { timeMs: 208594, label: "chC 恋を知らない君へ 1" },
    { timeMs: 219844, label: "chC 恋を知らない君へ 2" },
    { timeMs: 232617, label: "chC 恋を知らない君へ 3" },
    { timeMs: 235664, label: "chC 恋を知らない君へ 4" },
  ],
  // EMMA (131 BPM): 歌詞ファイルなしのため密度でサビ推定（50s/120s/180s）。
  // ステップ 432, 464, 508, 552, 1014, 1060, 1120, 1168, 1508, 1580, 1616, 1648。
  "news-emma": [
    { timeMs: 53130, label: "chA EMMA 1" },
    { timeMs: 56794, label: "chA EMMA 2" },
    { timeMs: 61832, label: "chA EMMA 3" },
    { timeMs: 66870, label: "chA EMMA 4" },
    { timeMs: 119771, label: "chB EMMA 1" },
    { timeMs: 125038, label: "chB EMMA 2" },
    { timeMs: 131908, label: "chB EMMA 3" },
    { timeMs: 137405, label: "chB EMMA 4" },
    { timeMs: 176336, label: "chC EMMA 1" },
    { timeMs: 184580, label: "chC EMMA 2" },
    { timeMs: 188702, label: "chC EMMA 3" },
    { timeMs: 192366, label: "chC EMMA 4" },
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
  // 青と夏 (185 BPM, offset 2411ms): 各サビのフレーズ頭の強いアクセント (レベル7)。
  // サビ1 (LRC 45.23s〜): 「傷つき疲れる」「次の恋の行方はどこだ」「映画じゃない」。
  // サビ2 (122.84s〜)、サビ3 (190.59s〜)。ステップ 564, 604, 652, 696 / 1556, 1600, 1696, 1716 / 2452, 2460, 2676, 2700。
  "mrs-green-apple-ao-to-natsu": [
    { timeMs: 48324, label: "ch1 傷つき疲れる 1" },
    { timeMs: 51568, label: "ch1 次の恋の行方はどこだ 2" },
    { timeMs: 55459, label: "ch1 映画じゃない 3" },
    { timeMs: 59027, label: "ch1 映画じゃない 4" },
    { timeMs: 128757, label: "ch2 もう待ち疲れた 1" },
    { timeMs: 132324, label: "ch2 本気になればなるほど辛い 2" },
    { timeMs: 140108, label: "ch2 平和じゃない 私の恋だ 3" },
    { timeMs: 141730, label: "ch2 平和じゃない 私の恋だ 4" },
    { timeMs: 201405, label: "ch3 映画じゃない 愛しい日々だ 1" },
    { timeMs: 202054, label: "ch3 映画じゃない 愛しい日々だ 2" },
    { timeMs: 219568, label: "ch3 まだまだ終われないこの夏は 3" },
    { timeMs: 221514, label: "ch3 映画じゃない 君らの番だ 4" },
  ],
  // インフェルノ (185 BPM, offset 413ms): 各サビのフレーズ頭の強いアクセント (レベル6-7)。
  // サビ1 (LRC 55.05s〜): 「永遠は無いんだと」「輝けばいつかは光も絶える」「命の火が消えるその日まで」。
  // サビ2 (122.35s〜)、サビ3 (174.08s〜)。ステップ 700, 760, 816, 824 / 1472, 1592, 1600, 1656 / 2240, 2256, 2280, 2284。
  // BPM は 92 (半分テンポの推定ミス) から 185 に修正済み (BEMANIWiki 等で確認)。
  "mrs-green-apple-inferno": [
    { timeMs: 59351, label: "ch1 それもまたイイねと笑ってみる 1" },
    { timeMs: 64216, label: "ch1 輝けばいつかは光も絶える 2" },
    { timeMs: 68757, label: "ch1 命の火が消えるその日まで 3" },
    { timeMs: 69405, label: "ch1 命の火が消えるその日まで 4" },
    { timeMs: 121946, label: "ch2 永遠は無いんだと 1" },
    { timeMs: 131676, label: "ch2 風船もいつかは萎むか割れる 2" },
    { timeMs: 132324, label: "ch2 風船もいつかは萎むか割れる 3" },
    { timeMs: 136865, label: "ch2 命の泉を護り続けて 4" },
    { timeMs: 184216, label: "ch3 命の火が消えるその日まで 1" },
    { timeMs: 185514, label: "ch3 命の火が消えるその日まで 2" },
    { timeMs: 187459, label: "ch3 命の火が消えるその日まで 3" },
    { timeMs: 187784, label: "ch3 命の火が消えるその日まで 4" },
  ],
  // ライラック (150 BPM, offset 330ms): 各サビ区間の強いアクセント (レベル5-7)。
  // 同期歌詞が無いためサビ位置はオンセット密度＋楽曲構成から推定 (55-85s / 130-160s / 200-230s)。
  // ステップ 560, 596, 688, 772 / 1356, 1376, 1516, 1568 / 2184, 2208, 2224, 2256。
  "mrs-green-apple-lilac": [
    { timeMs: 59200, label: "chA ライラック 1" },
    { timeMs: 62800, label: "chA ライラック 2" },
    { timeMs: 72000, label: "chA ライラック 3" },
    { timeMs: 80400, label: "chA ライラック 4" },
    { timeMs: 138800, label: "chB ライラック 1" },
    { timeMs: 140800, label: "chB ライラック 2" },
    { timeMs: 154800, label: "chB ライラック 3" },
    { timeMs: 160000, label: "chB ライラック 4" },
    { timeMs: 221600, label: "chC ライラック 1" },
    { timeMs: 224000, label: "chC ライラック 2" },
    { timeMs: 225600, label: "chC ライラック 3" },
    { timeMs: 228800, label: "chC ライラック 4" },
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
  // WOKE UP (147 BPM): 歌詞ファイルなしのため密度でサビ推定（30s/55s/135s）。BPMは147で確定（Rekordbox 147・低域キック自己相関ピーク0.43s・102msグリッド。EasySongの73は半テンポ読み）。
  // ステップ 197, 255, 307, 339, 467, 499, 551, 583, 1236, 1272, 1308, 1364。
  "xg-woke-up": [
    { timeMs: 23367, label: "chA WOKE UP 1" },
    { timeMs: 29286, label: "chA WOKE UP 2" },
    { timeMs: 34592, label: "chA WOKE UP 3" },
    { timeMs: 37857, label: "chA WOKE UP 4" },
    { timeMs: 50918, label: "chB WOKE UP 1" },
    { timeMs: 54184, label: "chB WOKE UP 2" },
    { timeMs: 59490, label: "chB WOKE UP 3" },
    { timeMs: 62755, label: "chB WOKE UP 4" },
    { timeMs: 129388, label: "chC WOKE UP 1" },
    { timeMs: 133061, label: "chC WOKE UP 2" },
    { timeMs: 136735, label: "chC WOKE UP 3" },
    { timeMs: 142449, label: "chC WOKE UP 4" },
  ],
  // LEFT RIGHT (100 BPM): サビ「Left right get it on the floor」「Want your body swervin'」ほか各4個。LRC行頭とオンセット強度で照合。BPMは100で確定（キック自己相関ピーク0.604s・推定器99.9。150は三連符ハットの影響による誤判定のため訂正）。
  // ステップ 103, 128, 175, 196, 303, 328, 348, 380, 1080, 1114, 1160, 1181。
  "xg-left-right": [
    { timeMs: 20250, label: "Left right get it on the floor" },
    { timeMs: 24000, label: "Left right get in my zone ha" },
    { timeMs: 31050, label: "Want no drama queen" },
    { timeMs: 34200, label: "Left right everywhere we go" },
    { timeMs: 50250, label: "Want your body swervin' left right left right" },
    { timeMs: 54000, label: "I want your body movin' left right left right" },
    { timeMs: 57000, label: "Beating up and down spinnin' round and round" },
    { timeMs: 61800, label: "Burning on the ground" },
    { timeMs: 166800, label: "Want your body swervin' left right left right 2" },
    { timeMs: 171900, label: "You keep me up my heart is" },
    { timeMs: 178800, label: "Burning on the ground 2" },
    { timeMs: 181950, label: "Can't nobody stop it that's right that's right" },
  ],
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
  // Mainstream (100 BPM): 歌詞ファイルなしのため密度でサビ推定（80s/130s/170s）。
  // ステップ 500, 540, 566, 592, 835, 864, 896, 922, 1100, 1120, 1184, 1222。
  "befirst-mainstream": [
    { timeMs: 79800, label: "chA Mainstream 1" },
    { timeMs: 85800, label: "chA Mainstream 2" },
    { timeMs: 89700, label: "chA Mainstream 3" },
    { timeMs: 93600, label: "chA Mainstream 4" },
    { timeMs: 130050, label: "chB Mainstream 1" },
    { timeMs: 134400, label: "chB Mainstream 2" },
    { timeMs: 139200, label: "chB Mainstream 3" },
    { timeMs: 143100, label: "chB Mainstream 4" },
    { timeMs: 169800, label: "chC Mainstream 1" },
    { timeMs: 172800, label: "chC Mainstream 2" },
    { timeMs: 182400, label: "chC Mainstream 3" },
    { timeMs: 188100, label: "chC Mainstream 4" },
  ],
  // Smile Again (108 BPM): 歌詞ファイルなしのため密度でサビ推定（55s/125s/165s）。
  // ステップ 352, 380, 416, 480, 848, 876, 912, 968, 1168, 1196, 1232, 1260。
  "befirst-smile-again": [
    { timeMs: 53333, label: "chA Smile Again 1" },
    { timeMs: 57222, label: "chA Smile Again 2" },
    { timeMs: 62222, label: "chA Smile Again 3" },
    { timeMs: 71111, label: "chA Smile Again 4" },
    { timeMs: 122222, label: "chB Smile Again 1" },
    { timeMs: 126111, label: "chB Smile Again 2" },
    { timeMs: 131111, label: "chB Smile Again 3" },
    { timeMs: 138889, label: "chB Smile Again 4" },
    { timeMs: 166667, label: "chC Smile Again 1" },
    { timeMs: 170556, label: "chC Smile Again 2" },
    { timeMs: 175556, label: "chC Smile Again 3" },
    { timeMs: 179444, label: "chC Smile Again 4" },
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
  // はじめまして (113 BPM): 歌詞ファイルなしのため密度でサビ推定（70s/110s/140s）。BPMは113で確定（推定器113.0・キック自己相関ピーク0.534s）。
  // ステップ 487, 519, 542, 575, 791, 836, 864, 904, 1020, 1082, 1128, 1152。
  "tws-hajimemashite": [
    { timeMs: 68894, label: "chA はじめまして 1" },
    { timeMs: 73142, label: "chA はじめまして 2" },
    { timeMs: 76195, label: "chA はじめまして 3" },
    { timeMs: 80575, label: "chA はじめまして 4" },
    { timeMs: 109248, label: "chB はじめまして 1" },
    { timeMs: 115221, label: "chB はじめまして 2" },
    { timeMs: 118938, label: "chB はじめまして 3" },
    { timeMs: 124248, label: "chB はじめまして 4" },
    { timeMs: 139646, label: "chC はじめまして 1" },
    { timeMs: 147876, label: "chC はじめまして 2" },
    { timeMs: 153982, label: "chC はじめまして 3" },
    { timeMs: 157168, label: "chC はじめまして 4" },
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
  // Crazy Form (79 BPM): 歌詞ファイルなしのため密度でサビ推定（25s/65s/125s）。BPMは79で確定（キック自己相関ピーク0.766s・推定器79.4）。
  // ステップ 77, 116, 137, 165, 286, 311, 338, 371, 626, 646, 666, 683。
  "ateez-crazy-form": [
    { timeMs: 20696, label: "chA Crazy Form 1" },
    { timeMs: 28101, label: "chA Crazy Form 2" },
    { timeMs: 32089, label: "chA Crazy Form 3" },
    { timeMs: 37405, label: "chA Crazy Form 4" },
    { timeMs: 60380, label: "chB Crazy Form 1" },
    { timeMs: 65127, label: "chB Crazy Form 2" },
    { timeMs: 70253, label: "chB Crazy Form 3" },
    { timeMs: 76519, label: "chB Crazy Form 4" },
    { timeMs: 124937, label: "chC Crazy Form 1" },
    { timeMs: 128734, label: "chC Crazy Form 2" },
    { timeMs: 132532, label: "chC Crazy Form 3" },
    { timeMs: 135759, label: "chC Crazy Form 4" },
  ],
  // WORK (100 BPM): 歌詞ファイルなしのため密度でサビ推定（52s/80s/110s）。BPMは100で確定（キック自己相関ピーク0.604s・DJアプリ100・Shazam 100。200は8分ハット/ベースの影響による誤判定のため訂正）。音源はMusicCoreライブ映像のため歓声が入る。
  // ステップ 306, 328, 348, 392, 472, 492, 578, 600, 706, 728, 748, 780。
  "ateez-work": [
    { timeMs: 50700, label: "chA WORK 1" },
    { timeMs: 54000, label: "chA WORK 2" },
    { timeMs: 57000, label: "chA WORK 3" },
    { timeMs: 63600, label: "chA WORK 4" },
    { timeMs: 75600, label: "chB WORK 1" },
    { timeMs: 78600, label: "chB WORK 2" },
    { timeMs: 91500, label: "chB WORK 3" },
    { timeMs: 94800, label: "chB WORK 4" },
    { timeMs: 110700, label: "chC WORK 1" },
    { timeMs: 114000, label: "chC WORK 2" },
    { timeMs: 117000, label: "chC WORK 3" },
    { timeMs: 121800, label: "chC WORK 4" },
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
  // Blue Jeans (74 BPM): サビ「Blue jeans, furui suniikaa」ほか各4個。LRC行頭とオンセット強度で照合。BPMは74で確定（推定器73.5・キック自己相関ピーク0.813s。148は拍のピークなし）。offsetは100ms（グリッド走査は無信号1.032xのためfirstBeatを採用）。
  // ステップ 226, 248, 280, 296, 495, 522, 543, 560, 765, 788, 808, 831。
  "hana-blue-jeans": [
    { timeMs: 52297, label: "Blue jeans, furui suniikaa 1" },
    { timeMs: 56757, label: "Shin ya ichiji, blue jeans 1" },
    { timeMs: 63243, label: "Kirei hina hitoda, blue jeans 1" },
    { timeMs: 66486, label: "Kirei hina hitoda, blue jeans 2" },
    { timeMs: 106824, label: "Blue jeans, furui suniikaa 2" },
    { timeMs: 112297, label: "Odoru kimi, blue jeans 1" },
    { timeMs: 116554, label: "Odoru kimi, blue jeans 2" },
    { timeMs: 120000, label: "Tsugi itsu aeru? Blue jeans 1" },
    { timeMs: 161554, label: "Kirei hina hitoda, blue jeans 3" },
    { timeMs: 166216, label: "Odoru kimi, blue jeans 3" },
    { timeMs: 170270, label: "Odoru kimi, blue jeans 4" },
    { timeMs: 174932, label: "Tsugi itsu aeru? Blue jeans 2" },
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
  // MELODY (128 BPM): LRCなし。サビ頭 (chorus@211.0s) の4拍を実測で特定。
  // ステップ 1766, 1768, 1773, 1777。
  "a2o-melody": [
    { timeMs: 210703, label: "chorus head 1" },
    { timeMs: 210938, label: "chorus head 2" },
    { timeMs: 211523, label: "chorus head 3" },
    { timeMs: 211992, label: "chorus head 4" },
  ],
  // Moonlight Shadow (96 BPM): 「Oh, I lost in moonlight 」(繰り返しx3)＋「Neomu geuriwo geuttaeui 」(繰り返しx3) [粗いLRC]
  // ステップ 308, 790, 1078。
  "a2o-moonlight-shadow": [
    { timeMs: 53125, label: "Oh, I lost in moonlight shad 1" },
    { timeMs: 128438, label: "Neomu geuriwo geuttaeui neo 2" },
    { timeMs: 173438, label: "Oh, I lost in moonlight shad 3" },
  ],
  // NEON (130 BPM): 「Neon and beyond that's w」(繰り返しx4)＋「Flashing neon yeah」(繰り返しx4) [粗いLRC]
  // ステップ 1130, 1588, 1652。
  "a2o-neon": [
    { timeMs: 134077, label: "Neon and beyond that's what  4" },
    { timeMs: 186923, label: "Flashing neon yeah 3" },
    { timeMs: 194308, label: "Flashing neon yeah 4" },
  ],
  // SUPERSTAR (110 BPM): 「Hey hey hey hey hey hey」(繰り返しx6)＋「Listen to your heart」(繰り返しx6) [粗いLRC]
  // ステップ 564, 1140, 1412, 1470, 1604。
  "a2o-superstar": [
    { timeMs: 81273, label: "Listen to your heart 1" },
    { timeMs: 159818, label: "Listen to your heart 3" },
    { timeMs: 196909, label: "Hey hey hey hey hey hey 3" },
    { timeMs: 204818, label: "Hey hey hey hey hey hey 4" },
    { timeMs: 223091, label: "Listen to your heart 4" },
  ],
  // Very First Love (117 BPM): 「You are my very first lo」(繰り返しx9)＋「Yeah, you are my very fi」(繰り返しx4) [粗いLRC]
  // ステップ 78, 396, 713, 812, 1128, 1356。
  "a2o-very-first-love": [
    { timeMs: 14103, label: "You are my very first love 1" },
    { timeMs: 54872, label: "Yeah, you are my very first  1" },
    { timeMs: 95513, label: "You are my very first love 3" },
    { timeMs: 108205, label: "You are my very first love 4" },
    { timeMs: 148718, label: "Yeah, you are my very first  2" },
    { timeMs: 177949, label: "You are my very first love 6" },
  ],
  // While We're Young (113 BPM): 「So while we’re young hag」(繰り返しx3)＋「Seonggonggwa silpae modu」(繰り返しx3) [粗いLRC]
  // ステップ 420, 924, 1276, 1308。
  "a2o-while-were-young": [
    { timeMs: 60000, label: "Seonggonggwa silpae modu uri 1" },
    { timeMs: 126903, label: "Seonggonggwa silpae modu uri 2" },
    { timeMs: 173628, label: "So while we’re young hago si 3" },
    { timeMs: 177876, label: "Seonggonggwa silpae modu uri 3" },
  ],
  // 《A》BEGINNING (125 BPM): 「(Wow oh oh...)」(繰り返しx5)＋「Z to da A」(繰り返しx3)
  // ステップ 114, 178, 384, 690, 899, 1714, 1780。
  "ae-group-beginning": [
    { timeMs: 17520, label: "(Wow oh oh...) 1" },
    { timeMs: 25200, label: "(Wow oh oh...) 2" },
    { timeMs: 49920, label: "Z to da A 2" },
    { timeMs: 86640, label: "(Wow oh oh...) 3" },
    { timeMs: 111720, label: "Z to da A 3" },
    { timeMs: 209520, label: "(Wow oh oh...) 4" },
    { timeMs: 217440, label: "(Wow oh oh...) 5" },
  ],
  // Emotion (190 BPM): LRCなし。サビ頭 (chorus@158.5s) の4拍を実測で特定。
  // ステップ 1962, 1966, 1970, 1972。
  "ae-group-emotion": [
    { timeMs: 157421, label: "chorus head 1" },
    { timeMs: 157737, label: "chorus head 2" },
    { timeMs: 158053, label: "chorus head 3" },
    { timeMs: 158211, label: "chorus head 4" },
  ],
  // Better Things (104 BPM): 「Better things to do with」(繰り返しx10)＋「Got better things to do 」(繰り返しx8)
  // ステップ 346, 406, 765, 824, 1028, 1084。
  "aespa-better-things": [
    { timeMs: 54519, label: "Better things to do with my  1" },
    { timeMs: 63173, label: "Better things to do with my  2" },
    { timeMs: 114952, label: "Got better things to do with 3" },
    { timeMs: 123462, label: "Got better things to do with 4" },
    { timeMs: 152885, label: "Better things to do with my  3" },
    { timeMs: 160962, label: "Better things to do with my  4" },
  ],
  // Dirty Work (124 BPM): 「Real bad business, that’」(繰り返しx9)＋「Drop it low」(繰り返しx4)
  // ステップ 227, 632, 936, 1017, 1107, 1201, 1381。
  "aespa-dirty-work": [
    { timeMs: 31331, label: "Real bad business, that’s Di 1" },
    { timeMs: 80323, label: "Real bad business, that’s Di 3" },
    { timeMs: 117097, label: "Drop it low 1" },
    { timeMs: 126895, label: "Drop it low 2" },
    { timeMs: 137782, label: "Real bad business, that’s Di 4" },
    { timeMs: 149153, label: "Real bad business, that’s Di 5" },
    { timeMs: 170927, label: "Real bad business, that’s Di 6" },
  ],
  // Drift (200 BPM): 「Let's go」(繰り返しx17)＋「Drift」(繰り返しx12)
  // ステップ 628, 752, 1395, 1520, 1858, 2110, 2238。
  "aespa-drift": [
    { timeMs: 49500, label: "Let's go 2" },
    { timeMs: 58800, label: "Drift 1" },
    { timeMs: 107025, label: "Let's go 3" },
    { timeMs: 116400, label: "Drift 2" },
    { timeMs: 141750, label: "Let's go 4" },
    { timeMs: 160650, label: "Let's go 5" },
    { timeMs: 170250, label: "Drift 3" },
  ],
  // Hold On Tight (100 BPM): 「Baby, you and me are a t」(繰り返しx4)＋「Bodies running on a drea」(繰り返しx3)
  // ステップ 229, 251, 562, 586, 668, 692。
  "aespa-hold-on-tight": [
    { timeMs: 39150, label: "Baby, you and me are a twist 2" },
    { timeMs: 42450, label: "Bodies running on a dream, u 1" },
    { timeMs: 89100, label: "Baby, you and me are a twist 3" },
    { timeMs: 92700, label: "Bodies running on a dream, u 2" },
    { timeMs: 105000, label: "Baby, you and me are a twist 4" },
    { timeMs: 108600, label: "Bodies running on a dream, u 3" },
  ],
  // Hot Mess (128 BPM): 「I'm a hot mess, hot mess」(繰り返しx6)＋「I am the one (Hot), I am」(繰り返しx3)
  // ステップ 373, 426, 480, 936, 1267, 1322, 1375, 1426。
  "aespa-hot-mess": [
    { timeMs: 47461, label: "I'm a hot mess, hot mess 1" },
    { timeMs: 53672, label: "I'm a hot mess, hot mess 2" },
    { timeMs: 60000, label: "I am the one (Hot), I am the 1" },
    { timeMs: 113438, label: "I'm a hot mess, hot mess 3" },
    { timeMs: 152227, label: "I'm a hot mess, hot mess 4" },
    { timeMs: 158672, label: "I'm a hot mess, hot mess 5" },
    { timeMs: 164883, label: "I am the one (Hot), I am the 2" },
    { timeMs: 170859, label: "I am the one (Hot), I am the 3" },
  ],
  // LEMONADE (128 BPM): 「I'll make it lemonade」(繰り返しx14)＋「No way, no way」(繰り返しx6)
  // ステップ 76, 540, 604, 876, 1006, 1327, 1405, 1516。
  "aespa-lemonade": [
    { timeMs: 12656, label: "I'll make it lemonade 1" },
    { timeMs: 67031, label: "I'll make it lemonade 2" },
    { timeMs: 74531, label: "I'll make it lemonade 3" },
    { timeMs: 106406, label: "I'll make it lemonade 4" },
    { timeMs: 121641, label: "I'll make it lemonade 5" },
    { timeMs: 159258, label: "I'll make it lemonade 6" },
    { timeMs: 168398, label: "No way, no way 1" },
    { timeMs: 181406, label: "I'll make it lemonade 7" },
  ],
  // Rich Man (122 BPM): 「I am a rich man」(繰り返しx15)＋「I am a rich man (I'ma ca」(繰り返しx14)
  // ステップ 36, 177, 426, 532, 975, 1064, 1296, 1399。
  "aespa-rich-man": [
    { timeMs: 8361, label: "I am a rich man (I'ma carry  1" },
    { timeMs: 25697, label: "I am a rich man 1" },
    { timeMs: 56311, label: "I am a rich man 2" },
    { timeMs: 69344, label: "I am a rich man 3" },
    { timeMs: 123811, label: "I am a rich man (I'ma carry  2" },
    { timeMs: 134754, label: "I am a rich man 4" },
    { timeMs: 163279, label: "I am a rich man 5" },
    { timeMs: 175943, label: "I am a rich man 6" },
  ],
  // All for You (116 BPM): LRCなし。サビ頭 (chorus@131.5s) の4拍を実測で特定。
  // ステップ 984, 986, 991, 995。
  "all-for-you": [
    { timeMs: 131379, label: "chorus head 1" },
    { timeMs: 131638, label: "chorus head 2" },
    { timeMs: 132284, label: "chorus head 3" },
    { timeMs: 132802, label: "chorus head 4" },
  ],
  // Drip (158 BPM): 「They drown in the Drip」(繰り返しx10)＋「Stars in my whip hae jje」(繰り返しx5) [粗いLRC]
  // ステップ 621, 1155, 1271。
  "ateez-drip": [
    { timeMs: 61994, label: "They drown in the Drip 2" },
    { timeMs: 112690, label: "They drown in the Drip 3" },
    { timeMs: 123703, label: "They drown in the Drip 4" },
  ],
  // Baby It's Both (Tick-Tack English Ver.) (130 BPM): 「Tick-tack, ti-tack, tick」(繰り返しx22)＋「Tell me that you need me」(繰り返しx3)
  // ステップ 5, 251, 314, 846, 908, 955, 1518, 1581。
  "baby-its-both": [
    { timeMs: 4269, label: "Tell me that you need me, ne 1" },
    { timeMs: 32654, label: "Tick-tack, ti-tack, tick-tac 1" },
    { timeMs: 39923, label: "Tick-tack, ti-tack, tick-tac 2" },
    { timeMs: 101308, label: "Tick-tack, ti-tack, tick-tac 3" },
    { timeMs: 108462, label: "Tick-tack, ti-tack, tick-tac 4" },
    { timeMs: 113885, label: "Tick-tack, ti-tack, tick-tac 5" },
    { timeMs: 178846, label: "Tick-tack, ti-tack, tick-tac 6" },
    { timeMs: 186115, label: "Tick-tack, ti-tack, tick-tac 7" },
  ],
  // Bamsopoong (밤소풍) (176 BPM): 「우리만의 night, night, night」(繰り返しx2)＋「별빛들이 fall, fall, fall, f」(繰り返しx2)
  // ステップ 380, 412, 1020, 1052。
  "bamsopoong": [
    { timeMs: 35114, label: "우리만의 night, night, night pic 1" },
    { timeMs: 37841, label: "별빛들이 fall, fall, fall, falli 1" },
    { timeMs: 89659, label: "우리만의 night, night, night pic 2" },
    { timeMs: 92386, label: "별빛들이 fall, fall, fall, falli 2" },
  ],
  // NOW U KNOW (100 BPM): LRCなし。サビ頭 (chorus@98.5s) の4拍を実測で特定。
  // ステップ 624, 628, 631, 635。
  "befirst-now-u-know": [
    { timeMs: 98400, label: "chorus head 1" },
    { timeMs: 99000, label: "chorus head 2" },
    { timeMs: 99450, label: "chorus head 3" },
    { timeMs: 100050, label: "chorus head 4" },
  ],
  // Bubee (126 BPM): 「My bubee, bubee, bubee l」(繰り返しx6)＋「Bae, bae, bae, bae-bae-b」(繰り返しx4)
  // ステップ 446, 520, 934, 1010, 1278, 1396。
  "bubee": [
    { timeMs: 56905, label: "My bubee, bubee, bubee love 1" },
    { timeMs: 65714, label: "My bubee, bubee, bubee love 2" },
    { timeMs: 115000, label: "My bubee, bubee, bubee love 3" },
    { timeMs: 124048, label: "My bubee, bubee, bubee love 4" },
    { timeMs: 155952, label: "My bubee, bubee, bubee love 5" },
    { timeMs: 170000, label: "Bae, bae, bae, bae-bae-bae,  3" },
  ],
  // Do the Dance (빌려온 고양이) (130 BPM): 「Do-do-do, do-do-do the d」(繰り返しx4)＋「Da-da-da, da-da-da-dance」(繰り返しx4)
  // ステップ 590, 606, 656, 670, 1228, 1242, 1301, 1310。
  "do-the-dance": [
    { timeMs: 71769, label: "Do-do-do, do-do-do the da-da 1" },
    { timeMs: 73615, label: "Da-da-da, da-da-da-dance 1" },
    { timeMs: 79385, label: "Do-do-do, do-do-do the da-da 2" },
    { timeMs: 81000, label: "Da-da-da, da-da-da-dance 2" },
    { timeMs: 145385, label: "Do-do-do, do-do-do the da-da 3" },
    { timeMs: 147000, label: "Da-da-da, da-da-da-dance 3" },
    { timeMs: 153808, label: "Do-do-do, do-do-do the da-da 4" },
    { timeMs: 154846, label: "Da-da-da, da-da-da-dance 4" },
  ],
  // ラブリーズン (83 BPM): LRCなし。サビ頭 (chorus@52.5s) の4拍を実測で特定。
  // ステップ 255, 259, 263, 267。
  "genin-lovelyson": [
    { timeMs: 51867, label: "chorus head 1" },
    { timeMs: 52590, label: "chorus head 2" },
    { timeMs: 53313, label: "chorus head 3" },
    { timeMs: 54036, label: "chorus head 4" },
  ],
  // GRWM (Get Ready With Me) (162 BPM): 「Whatchu say? Whatchu say」(繰り返しx11)＋「Whatchu say? Whatchu say」(繰り返しx5)
  // ステップ 212, 274, 573, 761, 1094, 1282, 1344, 1715。
  "grwm": [
    { timeMs: 22593, label: "Whatchu say? Whatchu say? Wh 1" },
    { timeMs: 28333, label: "Whatchu say? Whatchu say? Wh 2" },
    { timeMs: 56019, label: "Whatchu say? Whatchu say? Wh 3" },
    { timeMs: 73426, label: "Whatchu say? Whatchu say? Wh 4" },
    { timeMs: 104259, label: "Whatchu say? Whatchu say? Wh 5" },
    { timeMs: 121667, label: "Whatchu say? Whatchu say? Wh 6" },
    { timeMs: 127407, label: "Whatchu say? Whatchu say? 1" },
    { timeMs: 161759, label: "Whatchu say? Whatchu say? 2" },
  ],
  // Apple Pie (110 BPM): 「오랜 내 비밀을 가진 건 오직 너뿐이야」(繰り返しx5)＋「작은 소란과 apple pie (hey)」(繰り返しx5)
  // ステップ 96, 446, 574, 866, 894, 1120, 1248, 1278。
  "h2h-apple-pie": [
    { timeMs: 17455, label: "오랜 내 비밀을 가진 건 오직 너뿐이야 1" },
    { timeMs: 65182, label: "작은 소란과 apple pie (hey) 1" },
    { timeMs: 82636, label: "작은 소란과 apple pie (hey) 2" },
    { timeMs: 122455, label: "오랜 내 비밀을 가진 건 오직 너뿐이야 2" },
    { timeMs: 126273, label: "작은 소란과 apple pie (hey) 3" },
    { timeMs: 157091, label: "오랜 내 비밀을 가진 건 오직 너뿐이야 3" },
    { timeMs: 174545, label: "오랜 내 비밀을 가진 건 오직 너뿐이야 4" },
    { timeMs: 178636, label: "작은 소란과 apple pie (hey) 4" },
  ],
  // Baby Steps (142 BPM): 「처음투성이야 매일이」(繰り返しx3)＋「어제보다 투명해진 이 두근거림」(繰り返しx3)
  // ステップ 350, 378, 814, 840, 1236, 1264。
  "h2h-baby-steps": [
    { timeMs: 40352, label: "처음투성이야 매일이 1" },
    { timeMs: 43310, label: "어제보다 투명해진 이 두근거림 1" },
    { timeMs: 89366, label: "처음투성이야 매일이 2" },
    { timeMs: 92113, label: "어제보다 투명해진 이 두근거림 2" },
    { timeMs: 133944, label: "처음투성이야 매일이 3" },
    { timeMs: 136901, label: "어제보다 투명해진 이 두근거림 3" },
  ],
  // Candy Box Lover (128 BPM): 「Pop pop poppin' poppin' 」(繰り返しx4)＋「I'm your candy box lover」(繰り返しx3) [粗いLRC]
  // ステップ 406, 540, 918, 1324, 1348。
  "h2h-candy-box-lover": [
    { timeMs: 51328, label: "I'm your candy box lover, ba 1" },
    { timeMs: 67031, label: "Pop pop poppin' poppin' popp 1" },
    { timeMs: 111328, label: "I'm your candy box lover, ba 2" },
    { timeMs: 158906, label: "Pop pop poppin' poppin' popp 3" },
    { timeMs: 161719, label: "Pop pop poppin' poppin' popp 4" },
  ],
  // Lemon Tang (Japanese Ver.) (125 BPM): 「But like 混ぜてみて (can't de」(繰り返しx4)＋「無敵 summer heart」(繰り返しx4)
  // ステップ 344, 366, 726, 750, 1062, 1086, 1190, 1214。
  "h2h-lemon-tang-jp": [
    { timeMs: 45120, label: "But like 混ぜてみて (can't deny u 1" },
    { timeMs: 47760, label: "無敵 summer heart 1" },
    { timeMs: 90960, label: "But like 混ぜてみて (can't deny u 2" },
    { timeMs: 93840, label: "無敵 summer heart 2" },
    { timeMs: 131280, label: "But like 混ぜてみて (can't deny u 3" },
    { timeMs: 134160, label: "無敵 summer heart 3" },
    { timeMs: 146640, label: "But like 混ぜてみて (can't deny u 4" },
    { timeMs: 149520, label: "無敵 summer heart 4" },
  ],
  // Next Chapter (133 BPM): 「Here and now」(繰り返しx6)＋「Take my hand」(繰り返しx6)
  // ステップ 500, 561, 576, 1024, 1073, 1327, 1344, 1411。
  "h2h-next-chapter": [
    { timeMs: 60000, label: "Here and now 1" },
    { timeMs: 66880, label: "Here and now 2" },
    { timeMs: 68571, label: "Take my hand 1" },
    { timeMs: 119098, label: "Take my hand 2" },
    { timeMs: 124624, label: "Here and now 3" },
    { timeMs: 153271, label: "Here and now 4" },
    { timeMs: 155188, label: "Take my hand 3" },
    { timeMs: 162744, label: "Take my hand 4" },
  ],
  // Pretty Please (204 BPM): LRCなし。サビ頭 (chorus@167.0s) の4拍を実測で特定。
  // ステップ 2232, 2236, 2240, 2245。
  "h2h-pretty-please": [
    { timeMs: 166471, label: "chorus head 1" },
    { timeMs: 166765, label: "chorus head 2" },
    { timeMs: 167059, label: "chorus head 3" },
    { timeMs: 167426, label: "chorus head 4" },
  ],
  // RUDE! (Japanese Ver.) (128 BPM): 「RUDE!」(繰り返しx6)＋「You can’t make me act ri」(繰り返しx6)
  // ステップ 480, 540, 584, 903, 924, 1364, 1418, 1479。
  "h2h-rude-jp": [
    { timeMs: 60000, label: "RUDE! 1" },
    { timeMs: 67031, label: "RUDE! 2" },
    { timeMs: 72188, label: "You can’t make me act right 1" },
    { timeMs: 109570, label: "You can’t make me act right 2" },
    { timeMs: 112031, label: "RUDE! 3" },
    { timeMs: 163594, label: "RUDE! 4" },
    { timeMs: 169922, label: "You can’t make me act right 3" },
    { timeMs: 177070, label: "You can’t make me act right 4" },
  ],
  // I Got Your Back (118 BPM): 「I, I, I got your back」(繰り返しx9)＋「いつだって side by side, side」(繰り返しx2)
  // ステップ 24, 44, 269, 462, 503, 796, 1012, 1034。
  "i-got-your-back": [
    { timeMs: 7119, label: "I, I, I got your back 1" },
    { timeMs: 9661, label: "I, I, I got your back 2" },
    { timeMs: 38263, label: "いつだって side by side, side by  1" },
    { timeMs: 62797, label: "I, I, I got your back 3" },
    { timeMs: 68008, label: "I, I, I got your back 4" },
    { timeMs: 105254, label: "いつだって side by side, side by  2" },
    { timeMs: 132712, label: "I, I, I got your back 5" },
    { timeMs: 135508, label: "I, I, I got your back 6" },
  ],
  // 多摩川で、恋…したい♡ (122 BPM): LRCなし。サビ頭 (chorus@174.0s) の4拍を実測で特定。
  // ステップ 1380, 1384, 1388, 1392。
  "ichijo-yuu-tamagawa": [
    { timeMs: 173607, label: "chorus head 1" },
    { timeMs: 174098, label: "chorus head 2" },
    { timeMs: 174590, label: "chorus head 3" },
    { timeMs: 175082, label: "chorus head 4" },
  ],
  // Iconic by Mistake (128 BPM): LRCなし。サビ頭 (chorus@90.0s) の4拍を実測で特定。
  // ステップ 733, 739, 743, 746。
  "iconic-by-mistake": [
    { timeMs: 89648, label: "chorus head 1" },
    { timeMs: 90352, label: "chorus head 2" },
    { timeMs: 90820, label: "chorus head 3" },
    { timeMs: 91172, label: "chorus head 4" },
  ],
  // ICONIC BY MISTAKE (Clean Edit) (150 BPM): 「I-I-I-I-I-I-I am iconic 」(繰り返しx7)＋「Hatin' me is like all yo」(繰り返しx4)
  // ステップ 25, 125, 435, 853, 951, 1433, 1531。
  "iconic-by-mistake-clean-edit": [
    { timeMs: 5700, label: "Hatin' me is like all you do 1" },
    { timeMs: 15700, label: "I-I-I-I-I-I-I am iconic by m 1" },
    { timeMs: 46700, label: "Hatin' me is like all you do 2" },
    { timeMs: 88500, label: "Hatin' me is like all you do 3" },
    { timeMs: 98300, label: "I-I-I-I-I-I-I am iconic by m 3" },
    { timeMs: 146500, label: "Hatin' me is like all you do 4" },
    { timeMs: 156300, label: "I-I-I-I-I-I-I am iconic by m 4" },
  ],
  // I'll Like You (120 BPM): 「I'll like you」(繰り返しx18)＋「I'll like you I'll like 」(繰り返しx3)
  // ステップ 257, 305, 616, 672, 704, 807, 879, 933。
  "ill-like-you": [
    { timeMs: 36125, label: "I'll like you 1" },
    { timeMs: 42125, label: "I'll like you 2" },
    { timeMs: 81000, label: "I'll like you 3" },
    { timeMs: 88000, label: "I'll like you 4" },
    { timeMs: 92000, label: "I'll like you 5" },
    { timeMs: 104875, label: "I'll like you I'll like you 1" },
    { timeMs: 113875, label: "I'll like you 6" },
    { timeMs: 120625, label: "I'll like you 7" },
  ],
  // It's Me (SpedUp) (184 BPM): LRCなし。サビ頭 (chorus@54.8s) の4拍を実測で特定。
  // ステップ 637, 641, 645, 649。
  "its-me-sped-up": [
    { timeMs: 54538, label: "chorus head 1" },
    { timeMs: 54864, label: "chorus head 2" },
    { timeMs: 55190, label: "chorus head 3" },
    { timeMs: 55516, label: "chorus head 4" },
  ],
  // ATTITUDE (118 BPM): 「Da-da, da-ra, da, da-da-」(繰り返しx6)＋「I'm that, I'm that girl,」(繰り返しx3)
  // ステップ 305, 429, 461, 847, 1005, 1037, 1069, 1217。
  "ive-attitude": [
    { timeMs: 42839, label: "I'm that, I'm that girl, I'm 1" },
    { timeMs: 58602, label: "Da-da, da-ra, da, da-da-ra,  1" },
    { timeMs: 62669, label: "Da-da, da-ra, da, da-da-ra,  2" },
    { timeMs: 111737, label: "I'm that, I'm that girl, I'm 2" },
    { timeMs: 131822, label: "Da-da, da-ra, da, da-da-ra,  3" },
    { timeMs: 135890, label: "Da-da, da-ra, da, da-da-ra,  4" },
    { timeMs: 139958, label: "Da-da, da-ra, da, da-da-ra,  5" },
    { timeMs: 158771, label: "I'm that, I'm that girl, I'm 3" },
  ],
  // BANG BANG (152 BPM): 「Bang, bang」(繰り返しx9)＋「I be going out with a ba」(繰り返しx5)
  // ステップ 399, 544, 608, 1038, 1104, 1216, 1280, 1694。
  "ive-bang-bang": [
    { timeMs: 42533, label: "I be going out with a bang 1" },
    { timeMs: 56842, label: "Bang, bang 1" },
    { timeMs: 63158, label: "Bang, bang 2" },
    { timeMs: 105592, label: "I be going out with a bang 2" },
    { timeMs: 112105, label: "I be going out with a bang 3" },
    { timeMs: 123158, label: "Bang, bang 3" },
    { timeMs: 129474, label: "Bang, bang 4" },
    { timeMs: 170329, label: "Bang, bang 5" },
  ],
  // BLACKHOLE (126 BPM): 「La, la, la-la, love flam」(繰り返しx4)＋「Oh, oh」(繰り返しx4)
  // ステップ 415, 476, 964, 1028, 1294, 1356, 1428, 1492。
  "ive-blackhole": [
    { timeMs: 53214, label: "La, la, la-la, love flame, w 1" },
    { timeMs: 60476, label: "La, la, la-la, love flame, w 2" },
    { timeMs: 118571, label: "Oh, oh 1" },
    { timeMs: 126190, label: "Oh, oh 2" },
    { timeMs: 157857, label: "La, la, la-la, love flame, w 3" },
    { timeMs: 165238, label: "La, la, la-la, love flame, w 4" },
    { timeMs: 173810, label: "Oh, oh 3" },
    { timeMs: 181429, label: "Oh, oh 4" },
  ],
  // CRUMBS (130 BPM): 「Taste the music on your 」(繰り返しx8)＋「Girl, eat the beat, don'」(繰り返しx7)
  // ステップ 60, 126, 444, 508, 956, 1020, 1340, 1404。
  "ive-crumbs": [
    { timeMs: 10615, label: "Taste the music on your tong 1" },
    { timeMs: 18231, label: "Taste the music on your tong 2" },
    { timeMs: 54923, label: "Taste the music on your tong 3" },
    { timeMs: 62308, label: "Taste the music on your tong 4" },
    { timeMs: 114000, label: "Taste the music on your tong 5" },
    { timeMs: 121385, label: "Taste the music on your tong 6" },
    { timeMs: 158308, label: "Taste the music on your tong 7" },
    { timeMs: 165692, label: "Taste the music on your tong 8" },
  ],
  // Fireworks (132 BPM): 「Forever and ever and eve」(繰り返しx5)＋「Fireworks ohhh」(繰り返しx3)
  // ステップ 399, 456, 527, 911, 968, 1039, 1356, 1416。
  "ive-fireworks": [
    { timeMs: 48977, label: "Forever and ever and ever 1" },
    { timeMs: 55455, label: "Fireworks ohhh 1" },
    { timeMs: 63523, label: "Forever and ever and ever 2" },
    { timeMs: 107159, label: "Forever and ever and ever 3" },
    { timeMs: 113636, label: "Fireworks ohhh 2" },
    { timeMs: 121705, label: "Forever and ever and ever 4" },
    { timeMs: 157727, label: "Forever and ever and ever 5" },
    { timeMs: 164545, label: "Fireworks ohhh 3" },
  ],
  // Girls Girls Girls (100 BPM): 「Girls, girls girls girls」(繰り返しx4)＋「We only want dance on th」(繰り返しx3) [粗いLRC]
  // ステップ 178, 337, 500, 657。
  "ive-girls-girls-girls": [
    { timeMs: 31500, label: "We only want dance on the be 1" },
    { timeMs: 55350, label: "Girls, girls girls girls 1" },
    { timeMs: 79800, label: "We only want dance on the be 2" },
    { timeMs: 103350, label: "Girls, girls girls girls 2" },
  ],
  // Glow Motion (140 BPM): 「My heart like ocean」(繰り返しx8)＋「We can go slow motion (S」(繰り返しx4) [粗いLRC]
  // ステップ 422, 998, 1380, 1446, 1510。
  "ive-glow-motion": [
    { timeMs: 48643, label: "My heart like ocean 2" },
    { timeMs: 110357, label: "My heart like ocean 4" },
    { timeMs: 151286, label: "My heart like ocean 6" },
    { timeMs: 158357, label: "My heart like ocean 7" },
    { timeMs: 165214, label: "My heart like ocean 8" },
  ],
  // Mirror Mirror (97 BPM): 「(Ooh)」(繰り返しx10)＋「Oh I know I know I know」(繰り返しx10) [粗いLRC]
  // ステップ 342, 633, 996, 1028, 1080。
  "ive-mirror-mirror": [
    { timeMs: 57835, label: "Oh I know I know I know 1" },
    { timeMs: 102835, label: "Oh I know I know I know 2" },
    { timeMs: 158969, label: "(Ooh) 3" },
    { timeMs: 163918, label: "(Ooh) 4" },
    { timeMs: 171959, label: "Oh I know I know I know 4" },
  ],
  // SNAKESKIN (160 BPM): 「Take it off like a snake」(繰り返しx6)＋「I know I can, I can, eh,」(繰り返しx4) [粗いLRC]
  // ステップ 672, 1448, 1686, 1804, 1992。
  "ive-snakeskin": [
    { timeMs: 66000, label: "Take it off like a snakeskin 2" },
    { timeMs: 138750, label: "Take it off like a snakeskin 3" },
    { timeMs: 161062, label: "I know I can, I can, eh, eh, 3" },
    { timeMs: 172125, label: "Take it off like a snakeskin 4" },
    { timeMs: 189750, label: "Take it off like a snakeskin 5" },
  ],
  // Jellyous (162 BPM): 「Hey, hey, hey, boy, you 」(繰り返しx5)＋「너로 가득 찬 맘 super jellyous」(繰り返しx4)
  // ステップ 36, 129, 419, 547, 1056, 1184, 1278, 1664。
  "jellyous": [
    { timeMs: 6296, label: "Hey, hey, hey, boy, you make 1" },
    { timeMs: 14907, label: "너로 가득 찬 맘 super jellyous 1" },
    { timeMs: 41759, label: "Hey, hey, hey, boy, you make 2" },
    { timeMs: 53611, label: "Hey, hey, hey, boy, you make 3" },
    { timeMs: 100741, label: "Hey, hey, hey, boy, you make 4" },
    { timeMs: 112593, label: "Hey, hey, hey, boy, you make 5" },
    { timeMs: 121296, label: "너로 가득 찬 맘 super jellyous 2" },
    { timeMs: 157037, label: "너로 가득 찬 맘 super jellyous 3" },
  ],
  // jellyous (Spedup) (208 BPM): LRCなし。サビ頭 (chorus@31.8s) の4拍を実測で特定。
  // ステップ 406, 410, 414, 418。
  "jellyous-sped-up": [
    { timeMs: 31587, label: "chorus head 1" },
    { timeMs: 31875, label: "chorus head 2" },
    { timeMs: 32163, label: "chorus head 3" },
    { timeMs: 32452, label: "chorus head 4" },
  ],
  // カメレオン (80 BPM): 「君の正体は 迷宮入りの 難解なミステリー」(繰り返しx2)＋「心変わり色変わり」(繰り返しx2)
  // ステップ 32, 852, 896。
  "kingnu-chameleon": [
    { timeMs: 12000, label: "心変わり色変わり 1" },
    { timeMs: 165750, label: "君の正体は 迷宮入りの 難解なミステリー 2" },
    { timeMs: 174000, label: "心変わり色変わり 2" },
  ],
  // どろん (120 BPM): 「いつだって期限付きなんだ」(繰り返しx3)＋「何処までも蚊帳の外なんだ」(繰り返しx3)
  // ステップ 353, 370, 1001。
  "kingnu-doron": [
    { timeMs: 48125, label: "いつだって期限付きなんだ 2" },
    { timeMs: 50250, label: "何処までも蚊帳の外なんだ 2" },
    { timeMs: 129125, label: "いつだって期限付きなんだ 3" },
  ],
  // 白日 (94 BPM): 「真っ新に生まれ変わって」(繰り返しx3)＋「人生一から始めようが」(繰り返しx3)
  // ステップ 391, 405, 875, 889, 1442, 1454。
  "kingnu-hakujitsu": [
    { timeMs: 67500, label: "真っ新に生まれ変わって 1" },
    { timeMs: 69734, label: "人生一から始めようが 1" },
    { timeMs: 144734, label: "真っ新に生まれ変わって 2" },
    { timeMs: 146968, label: "人生一から始めようが 2" },
    { timeMs: 235213, label: "真っ新に生まれ変わって 3" },
    { timeMs: 237128, label: "人生一から始めようが 3" },
  ],
  // 飛行艇 (80 BPM): 「命揺らせ 命揺らせ」(繰り返しx11)＋「大空を飛び回って」(繰り返しx4)
  // ステップ 263, 327, 663, 917, 1039, 1102, 1245。
  "kingnu-hikoutei": [
    { timeMs: 55312, label: "大空を飛び回って 1" },
    { timeMs: 67312, label: "大空を飛び回って 2" },
    { timeMs: 130312, label: "命揺らせ 命揺らせ 1" },
    { timeMs: 177938, label: "命揺らせ 命揺らせ 3" },
    { timeMs: 200812, label: "大空を飛び回って 3" },
    { timeMs: 212625, label: "大空を飛び回って 4" },
    { timeMs: 239438, label: "命揺らせ 命揺らせ 4" },
  ],
  // 一途 (160 BPM): 「その後はもう 何も要らないよ」(繰り返しx3)＋「最期にもう一度 強く抱きしめて」(繰り返しx2)
  // ステップ 223, 256, 1663, 1696, 1822。
  "kingnu-ichizu": [
    { timeMs: 23906, label: "最期にもう一度 強く抱きしめて 1" },
    { timeMs: 27000, label: "その後はもう 何も要らないよ 1" },
    { timeMs: 158906, label: "最期にもう一度 強く抱きしめて 2" },
    { timeMs: 162000, label: "その後はもう 何も要らないよ 2" },
    { timeMs: 173812, label: "その後はもう 何も要らないよ 3" },
  ],
  // 傘 (105 BPM): 「さよなら ハイになったふりしたって」(繰り返しx4)＋「心模様は 土砂降りだよ」(繰り返しx4)
  // ステップ 34, 52, 434, 452, 834, 853, 1152, 1172。
  "kingnu-kasa": [
    { timeMs: 9429, label: "さよなら ハイになったふりしたって 1" },
    { timeMs: 12000, label: "心模様は 土砂降りだよ 1" },
    { timeMs: 66571, label: "さよなら ハイになったふりしたって 2" },
    { timeMs: 69143, label: "心模様は 土砂降りだよ 2" },
    { timeMs: 123714, label: "さよなら ハイになったふりしたって 3" },
    { timeMs: 126429, label: "心模様は 土砂降りだよ 3" },
    { timeMs: 169143, label: "さよなら ハイになったふりしたって 4" },
    { timeMs: 172000, label: "心模様は 土砂降りだよ 4" },
  ],
  // Prayer X (174 BPM): 「一体全体」(繰り返しx4)＋「何を信じればいい?」(繰り返しx4)
  // ステップ 211, 253, 919, 951, 1624, 1654, 1879, 1911。
  "kingnu-prayer-x": [
    { timeMs: 20948, label: "一体全体 1" },
    { timeMs: 24569, label: "何を信じればいい? 1" },
    { timeMs: 81983, label: "一体全体 2" },
    { timeMs: 84741, label: "何を信じればいい? 2" },
    { timeMs: 142759, label: "一体全体 3" },
    { timeMs: 145345, label: "何を信じればいい? 3" },
    { timeMs: 164741, label: "一体全体 4" },
    { timeMs: 167500, label: "何を信じればいい? 4" },
  ],
  // 逆夢 (89 BPM): 「あなたが望むなら」(繰り返しx4)＋「この胸を射通して」(繰り返しx3)
  // ステップ 552, 934, 952, 1456, 1474。
  "kingnu-sakayume": [
    { timeMs: 98427, label: "あなたが望むなら 2" },
    { timeMs: 162809, label: "あなたが望むなら 3" },
    { timeMs: 165843, label: "この胸を射通して 2" },
    { timeMs: 250787, label: "あなたが望むなら 4" },
    { timeMs: 253820, label: "この胸を射通して 3" },
  ],
  // SPECIALZ (117 BPM): 「You are my special」(繰り返しx10)＋「We are special」(繰り返しx5)
  // ステップ 94, 481, 626, 1328, 1585, 1632, 1698。
  "kingnu-specialz": [
    { timeMs: 16154, label: "You are my special 2" },
    { timeMs: 65769, label: "You are my special 3" },
    { timeMs: 84359, label: "We are special 1" },
    { timeMs: 174359, label: "You are my special 4" },
    { timeMs: 207308, label: "You are my special 5" },
    { timeMs: 213333, label: "We are special 2" },
    { timeMs: 221795, label: "We are special 3" },
  ],
  // Teenager Forever (115 BPM): 「T-t-t-t-teenager forever」(繰り返しx12)＋「そんなのわかってるんだ」(繰り返しx3)
  // ステップ 0, 126, 192, 554, 614, 1034, 1094。
  "kingnu-teenager-forever": [
    { timeMs: 4174, label: "そんなのわかってるんだ 1" },
    { timeMs: 20609, label: "T-t-t-t-teenager forever 1" },
    { timeMs: 29217, label: "T-t-t-t-teenager forever 2" },
    { timeMs: 76435, label: "T-t-t-t-teenager forever 3" },
    { timeMs: 84261, label: "T-t-t-t-teenager forever 4" },
    { timeMs: 139043, label: "T-t-t-t-teenager forever 5" },
    { timeMs: 146870, label: "T-t-t-t-teenager forever 6" },
  ],
  // 1-800-hot-n-fun (119 BPM): 「I like to kiss everybody」(繰り返しx6)＋「Where the heck is Saki?」(繰り返しx6)
  // ステップ 116, 228, 244, 580, 676, 1011, 1028, 1140。
  "lessera-1-800-hot-n-fun": [
    { timeMs: 18655, label: "I like to kiss everybody 1" },
    { timeMs: 32773, label: "I like to kiss everybody 2" },
    { timeMs: 34790, label: "Where the heck is Saki? 1" },
    { timeMs: 77143, label: "Where the heck is Saki? 2" },
    { timeMs: 89244, label: "I like to kiss everybody 3" },
    { timeMs: 131471, label: "I like to kiss everybody 4" },
    { timeMs: 133613, label: "Where the heck is Saki? 3" },
    { timeMs: 147731, label: "Where the heck is Saki? 4" },
  ],
  // Ash (112 BPM): 「Like oh, oh, oh」(繰り返しx5)＋「아플수록, alive, 재 속에서 새롭게 태」(繰り返しx3)
  // ステップ 380, 410, 828, 856, 956, 1244, 1272, 1372。
  "lessera-ash": [
    { timeMs: 55179, label: "Like oh, oh, oh 1" },
    { timeMs: 59196, label: "아플수록, alive, 재 속에서 새롭게 태어나 1" },
    { timeMs: 115179, label: "Like oh, oh, oh 2" },
    { timeMs: 118929, label: "아플수록, alive, 재 속에서 새롭게 태어나 2" },
    { timeMs: 132321, label: "Like oh, oh, oh 3" },
    { timeMs: 170893, label: "Like oh, oh, oh 4" },
    { timeMs: 174643, label: "아플수록, alive, 재 속에서 새롭게 태어나 3" },
    { timeMs: 188036, label: "Like oh, oh, oh 5" },
  ],
  // Blue Flame (112 BPM): 「Will-o'-the-wisp, babe」(繰り返しx12)＋「Oh, baby, it's blue flam」(繰り返しx6)
  // ステップ 423, 456, 520, 954, 1016, 1317, 1383, 1414。
  "lessera-blue-flame": [
    { timeMs: 60937, label: "Will-o'-the-wisp, babe 1" },
    { timeMs: 65357, label: "Will-o'-the-wisp, babe 2" },
    { timeMs: 73929, label: "Will-o'-the-wisp, babe 3" },
    { timeMs: 132054, label: "Oh, baby, it's blue flame 1" },
    { timeMs: 140357, label: "Oh, baby, it's blue flame 2" },
    { timeMs: 180670, label: "Will-o'-the-wisp, babe 4" },
    { timeMs: 189509, label: "Will-o'-the-wisp, babe 5" },
    { timeMs: 193661, label: "Will-o'-the-wisp, babe 6" },
  ],
  // BOOMPALA (106 BPM): 「Boompala boompala boompa」(繰り返しx21)＋「On my chest on my heart 」(繰り返しx4)
  // ステップ 301, 381, 495, 749, 816, 989, 1053。
  "lessera-boompala": [
    { timeMs: 47123, label: "Boompala boompala boompala y 2" },
    { timeMs: 58443, label: "Boompala boompala boompala y 3" },
    { timeMs: 74575, label: "On my chest on my heart I'm  1" },
    { timeMs: 110519, label: "Boompala boompala boompala y 4" },
    { timeMs: 120000, label: "On my chest on my heart I'm  2" },
    { timeMs: 144481, label: "Boompala boompala boompala y 5" },
    { timeMs: 153538, label: "Boompala boompala boompala y 6" },
  ],
  // CELEBRATION (150 BPM): 「Turn up to cele-, turn u」(繰り返しx5)＋「Time to cele-, time to c」(繰り返しx5)
  // ステップ 144, 209, 882, 912, 1267, 1296。
  "lessera-celebration": [
    { timeMs: 17600, label: "Turn up to cele-, turn up to 2" },
    { timeMs: 24100, label: "Time to cele-, time to celeb 1" },
    { timeMs: 91400, label: "Turn up to cele-, turn up to 3" },
    { timeMs: 94400, label: "Time to cele-, time to celeb 2" },
    { timeMs: 129900, label: "Time to cele-, time to celeb 3" },
    { timeMs: 132800, label: "Time to cele-, time to celeb 4" },
  ],
  // Come Over (104 BPM): 「So, come over, come over」(繰り返しx6)＋「Come over, come over and」(繰り返しx5)
  // ステップ 231, 254, 530, 552, 595, 700, 743, 766。
  "lessera-come-over": [
    { timeMs: 37933, label: "So, come over, come over, co 1" },
    { timeMs: 41250, label: "Come over, come over and dan 1" },
    { timeMs: 81058, label: "So, come over, come over, co 2" },
    { timeMs: 84231, label: "Come over, come over and dan 2" },
    { timeMs: 90433, label: "Come over, come over and dan 3" },
    { timeMs: 105577, label: "So, come over, come over, co 3" },
    { timeMs: 111779, label: "So, come over, come over, co 4" },
    { timeMs: 115096, label: "Come over, come over and dan 4" },
  ],
  // DIFFERENT (111 BPM): 「I go bad but I'm good en」(繰り返しx2)＋「ありのままで listen」(繰り返しx2)
  // ステップ 216, 316, 669, 763。
  "lessera-different": [
    { timeMs: 33514, label: "I go bad but I'm good enough 1" },
    { timeMs: 47027, label: "ありのままで listen 1" },
    { timeMs: 94730, label: "I go bad but I'm good enough 2" },
    { timeMs: 107432, label: "ありのままで listen 2" },
  ],
  // Eve, Psyche & The Bluebeard's wife (143 BPM): 「Boom, boom, boom, 내 심장이 」(繰り返しx6)＋「I'm a mess, mess, mess, 」(繰り返しx4)
  // ステップ 20, 48, 470, 659, 688, 1046, 1446, 1508。
  "lessera-eve-psyche": [
    { timeMs: 5455, label: "I'm a mess, mess, mess, mess 1" },
    { timeMs: 8392, label: "I'm a mess, mess, mess, mess 2" },
    { timeMs: 52657, label: "Boom, boom, boom, 내 심장이 뛰네 1" },
    { timeMs: 72483, label: "I'm a mess, mess, mess, mess 3" },
    { timeMs: 75524, label: "I'm a mess, mess, mess, mess 4" },
    { timeMs: 113077, label: "Boom, boom, boom, 내 심장이 뛰네 2" },
    { timeMs: 155035, label: "Boom, boom, boom, 내 심장이 뛰네 3" },
    { timeMs: 161538, label: "Boom, boom, boom, 내 심장이 뛰네 4" },
  ],
  // Good Parts (when the quality is bad but I am) (151 BPM): 「Oh, ooh-ooh (good, good)」(繰り返しx9)＋「화려했던 기대와는 달리 왠지」(繰り返しx4)
  // ステップ 42, 471, 489, 569, 1180, 1288, 1350, 1447。
  "lessera-good-parts": [
    { timeMs: 7351, label: "화려했던 기대와는 달리 왠지 1" },
    { timeMs: 49967, label: "Oh, ooh-ooh (good, good) 1" },
    { timeMs: 51755, label: "Oh, ooh-ooh (good, good) 2" },
    { timeMs: 59702, label: "Oh, ooh-ooh (good, good) 3" },
    { timeMs: 120397, label: "화려했던 기대와는 달리 왠지 2" },
    { timeMs: 131126, label: "Oh, ooh-ooh (good, good) 4" },
    { timeMs: 137285, label: "Oh, ooh-ooh (good, good) 5" },
    { timeMs: 146921, label: "Oh, ooh-ooh (good, good) 6" },
  ],
  // ICONIC BY MISTAKE (150 BPM): 「I-I-I-I-I-I-I am iconic 」(繰り返しx7)＋「Hatin' me is like all yo」(繰り返しx4)
  // ステップ 28, 128, 544, 856, 957, 1436, 1536。
  "lessera-iconic-by-mistake": [
    { timeMs: 6000, label: "Hatin' me is like all you do 1" },
    { timeMs: 16000, label: "I-I-I-I-I-I-I am iconic by m 1" },
    { timeMs: 57600, label: "I-I-I-I-I-I-I am iconic by m 2" },
    { timeMs: 88800, label: "Hatin' me is like all you do 3" },
    { timeMs: 98900, label: "I-I-I-I-I-I-I am iconic by m 3" },
    { timeMs: 146800, label: "Hatin' me is like all you do 4" },
    { timeMs: 156800, label: "I-I-I-I-I-I-I am iconic by m 4" },
  ],
  // Impurities (90 BPM): 「Impurities, show you my 」(繰り返しx8)＋「떨어진 한 방울 drip」(繰り返しx4)
  // ステップ 37, 149, 372, 485, 708, 821, 983, 1093。
  "lessera-impurities": [
    { timeMs: 11500, label: "떨어진 한 방울 drip 1" },
    { timeMs: 30167, label: "Impurities, show you my impu 1" },
    { timeMs: 67333, label: "떨어진 한 방울 drip 2" },
    { timeMs: 86167, label: "Impurities, show you my impu 2" },
    { timeMs: 123333, label: "떨어진 한 방울 drip 3" },
    { timeMs: 142167, label: "Impurities, show you my impu 3" },
    { timeMs: 169167, label: "떨어진 한 방울 drip 4" },
    { timeMs: 187500, label: "Impurities, show you my impu 4" },
  ],
  // Made My Night (124 BPM): 「No, you and I can't deny」(繰り返しx3)＋「We're forever now, you j」(繰り返しx3)
  // ステップ 304, 322, 688, 706, 814, 832。
  "lessera-made-my-night": [
    { timeMs: 40645, label: "No, you and I can't deny it 1" },
    { timeMs: 42823, label: "We're forever now, you just  1" },
    { timeMs: 87097, label: "No, you and I can't deny it 2" },
    { timeMs: 89274, label: "We're forever now, you just  2" },
    { timeMs: 102339, label: "No, you and I can't deny it 3" },
    { timeMs: 104516, label: "We're forever now, you just  3" },
  ],
  // Smart (120 BPM): 「Wanna be a winner」(繰り返しx8)＋「Smarter baby, smarter」(繰り返しx4)
  // ステップ 45, 113, 451, 521, 859, 927, 1135, 1199。
  "lessera-smart": [
    { timeMs: 9625, label: "Smarter baby, smarter 1" },
    { timeMs: 18125, label: "Wanna be a winner 1" },
    { timeMs: 60375, label: "Smarter baby, smarter 2" },
    { timeMs: 69125, label: "Wanna be a winner 2" },
    { timeMs: 111375, label: "Smarter baby, smarter 3" },
    { timeMs: 119875, label: "Wanna be a winner 3" },
    { timeMs: 145875, label: "Smarter baby, smarter 4" },
    { timeMs: 153875, label: "Wanna be a winner 4" },
  ],
  // Sour Grapes (140 BPM): 「(Sour) Nunmul nage sikeu」(繰り返しx3)＋「(Sour) Geureon ge manyak」(繰り返しx3)
  // ステップ 606, 638, 1246, 1276, 1630, 1662。
  "lessera-sour-grapes": [
    { timeMs: 68357, label: "(Sour) Nunmul nage sikeumhan 1" },
    { timeMs: 71786, label: "(Sour) Geureon ge manyak sar 1" },
    { timeMs: 136929, label: "(Sour) Nunmul nage sikeumhan 2" },
    { timeMs: 140143, label: "(Sour) Geureon ge manyak sar 2" },
    { timeMs: 178071, label: "(Sour) Nunmul nage sikeumhan 3" },
    { timeMs: 181500, label: "(Sour) Geureon ge manyak sar 3" },
  ],
  // SPAGHETTI (feat. j-hope of BTS) (111.5 BPM): 「그냥 포기해 어차피, eat it up, e」(繰り返しx4)＋「Eat it up, eat it, eat i」(繰り返しx4)
  // ステップ 292, 356, 384, 996, 1058, 1088, 1120, 1152。
  "lessera-spaghetti": [
    { timeMs: 43587, label: "그냥 포기해 어차피, eat it up, eat i 1" },
    { timeMs: 52197, label: "그냥 포기해 어차피, eat it up, eat i 2" },
    { timeMs: 55964, label: "Eat it up, eat it, eat it (w 1" },
    { timeMs: 138296, label: "그냥 포기해 어차피, eat it up, eat i 3" },
    { timeMs: 146637, label: "그냥 포기해 어차피, eat it up, eat i 4" },
    { timeMs: 150673, label: "Eat it up, eat it, eat it (w 2" },
    { timeMs: 154978, label: "Eat it up, eat it, eat it (w 3" },
    { timeMs: 159283, label: "Eat it up, eat it, eat it (w 4" },
  ],
  // UNFORGIVEN (feat. Nile Rodgers) (130 BPM): 「Unforgiven, I'm a villai」(繰り返しx8)＋「Unforgiven, 난 그 길을 걸어」(繰り返しx5)
  // ステップ 22, 424, 1184, 1204, 1244。
  "lessera-unforgiven": [
    { timeMs: 6231, label: "Unforgiven, I'm a villain, I 2" },
    { timeMs: 52615, label: "Unforgiven, I'm a villain, I 4" },
    { timeMs: 140308, label: "Unforgiven, I'm a villain, I 5" },
    { timeMs: 142615, label: "Unforgiven, 난 그 길을 걸어 2" },
    { timeMs: 147231, label: "Unforgiven, 난 그 길을 걸어 3" },
  ],
  // Love, Older You (128 BPM): 「어두운 긴 밤 혼자인 방 안 웅크려 잠들던」(繰り返しx2)＋「너의 머리맡 젖은 베개 위 놓아두는 lett」(繰り返しx2)
  // ステップ 218, 282, 635, 699。
  "love-older-you": [
    { timeMs: 29297, label: "어두운 긴 밤 혼자인 방 안 웅크려 잠들던 1" },
    { timeMs: 36797, label: "너의 머리맡 젖은 베개 위 놓아두는 letter 1" },
    { timeMs: 78164, label: "어두운 긴 밤 혼자인 방 안 웅크려 잠들던 2" },
    { timeMs: 85664, label: "너의 머리맡 젖은 베개 위 놓아두는 letter 2" },
  ],
  // Mamihlapinatapai (123 BPM): 「Uh, don't want it」(繰り返しx8)＋「(I don't care)」(繰り返しx7)
  // ステップ 352, 418, 739, 801, 1123, 1187, 1249, 1315。
  "mamihlapinatapai": [
    { timeMs: 46829, label: "Uh, don't want it 1" },
    { timeMs: 54878, label: "Uh, don't want it 2" },
    { timeMs: 94024, label: "Uh, don't want it 3" },
    { timeMs: 101585, label: "Uh, don't want it 4" },
    { timeMs: 140854, label: "(I don't care) 1" },
    { timeMs: 148659, label: "(I don't care) 2" },
    { timeMs: 156220, label: "(I don't care) 3" },
    { timeMs: 164268, label: "(I don't care) 4" },
  ],
  // イイじゃん (135 BPM): LRCなし。サビ頭 (chorus@120.5s) の4拍を実測で特定。
  // ステップ 1046, 1048, 1052, 1056。
  "milk-iijan": [
    { timeMs: 119778, label: "chorus head 1" },
    { timeMs: 120000, label: "chorus head 2" },
    { timeMs: 120444, label: "chorus head 3" },
    { timeMs: 120889, label: "chorus head 4" },
  ],
  // ザッツ!超常 (152 BPM): LRCなし。サビ頭 (chorus@167.0s) の4拍を実測で特定。
  // ステップ 1646, 1648, 1652, 1658。
  "milk-zattsu-choujou": [
    { timeMs: 165592, label: "chorus head 1" },
    { timeMs: 165789, label: "chorus head 2" },
    { timeMs: 166184, label: "chorus head 3" },
    { timeMs: 166776, label: "chorus head 4" },
  ],
  // More (139 BPM): 「More More More More」(繰り返しx13)＋「Hwana hwana hwana hwana」(繰り返しx8) [粗いLRC]
  // ステップ 282, 471, 552, 870, 1315, 1396。
  "more": [
    { timeMs: 33885, label: "More More More More 1" },
    { timeMs: 54281, label: "More More More More 2" },
    { timeMs: 63022, label: "Hwana hwana hwana hwana 1" },
    { timeMs: 97338, label: "Hwana hwana hwana hwana 2" },
    { timeMs: 145360, label: "Hwana hwana hwana hwana 4" },
    { timeMs: 154101, label: "More More More More 4" },
  ],
  // My World (128 BPM): 「This is my world」(繰り返しx7)＋「This is my world, ah」(繰り返しx6)
  // ステップ 271, 313, 536, 614, 690, 729, 802。
  "my-world": [
    { timeMs: 35508, label: "This is my world, ah 1" },
    { timeMs: 40430, label: "This is my world 2" },
    { timeMs: 66562, label: "This is my world 3" },
    { timeMs: 75703, label: "This is my world 4" },
    { timeMs: 84609, label: "This is my world 5" },
    { timeMs: 89180, label: "This is my world, ah 2" },
    { timeMs: 97734, label: "This is my world, ah 3" },
  ],
  // ASAP (130 BPM): 「(Tick-tock, tick-tock, t」(繰り返しx17)＋「Hurry up, don't say, "Ma」(繰り返しx4)
  // ステップ 129, 338, 468, 578, 628, 674, 996, 1060。
  "newjeans-asap": [
    { timeMs: 18577, label: "Hurry up, don't say, \"Maybe\" 1" },
    { timeMs: 42692, label: "(Tick-tock, tick-tock, tick- 1" },
    { timeMs: 57692, label: "Hurry up, don't say, \"Maybe\" 2" },
    { timeMs: 70385, label: "(Tick-tock, tick-tock, tick- 2" },
    { timeMs: 76154, label: "(Tick-tock, tick-tock, tick- 3" },
    { timeMs: 81462, label: "(Tick-tock, tick-tock, tick- 4" },
    { timeMs: 118615, label: "(Tick-tock, tick-tock, tick- 5" },
    { timeMs: 126000, label: "(Tick-tock, tick-tock, tick- 6" },
  ],
  // Cookie (157 BPM): 「음료는 없어 목말라도」(繰り返しx6)＋「내가 만든 cookie」(繰り返しx5)
  // ステップ 83, 210, 632, 724, 1272, 1656, 2130。
  "newjeans-cookie": [
    { timeMs: 10987, label: "내가 만든 cookie 1" },
    { timeMs: 23121, label: "내가 만든 cookie 2" },
    { timeMs: 63439, label: "음료는 없어 목말라도 1" },
    { timeMs: 72229, label: "내가 만든 cookie 3" },
    { timeMs: 124586, label: "음료는 없어 목말라도 2" },
    { timeMs: 161274, label: "음료는 없어 목말라도 3" },
    { timeMs: 206561, label: "내가 만든 cookie 4" },
  ],
  // Get Up (85 BPM): 「I don't wanna fight your」(繰り返しx2)＋「Meet me back in five if 」(繰り返しx2)
  // ステップ 71, 94。
  "newjeans-get-up": [
    { timeMs: 18176, label: "I don't wanna fight your sha 2" },
    { timeMs: 22235, label: "Meet me back in five if I ma 2" },
  ],
  // Hurt (180 BPM): 「I'm not gonna be the one」(繰り返しx4)＋「Hurt, nah-nah」(繰り返しx3)
  // ステップ 640, 679, 704, 1516, 1860, 1985。
  "newjeans-hurt": [
    { timeMs: 56000, label: "I'm not gonna be the one to  1" },
    { timeMs: 59250, label: "Hurt, nah-nah 2" },
    { timeMs: 61333, label: "I'm not gonna be the one to  2" },
    { timeMs: 129000, label: "Hurt, nah-nah 3" },
    { timeMs: 157667, label: "I'm not gonna be the one to  3" },
    { timeMs: 168083, label: "I'm not gonna be the one to  4" },
  ],
  // Right Now (172 BPM): 「Right now, right now, ba」(繰り返しx6)＋「In no mood to find anoth」(繰り返しx3)
  // ステップ 96, 188, 320, 608, 956, 1244, 1598。
  "newjeans-right-now": [
    { timeMs: 11163, label: "In no mood to find another 1" },
    { timeMs: 19186, label: "Right now, right now, baby,  1" },
    { timeMs: 30698, label: "Right now, right now, baby,  2" },
    { timeMs: 55814, label: "In no mood to find another 2" },
    { timeMs: 86163, label: "Right now, right now, baby,  3" },
    { timeMs: 111279, label: "In no mood to find another 3" },
    { timeMs: 142151, label: "Right now, right now, baby,  5" },
  ],
  // Zero (172 BPM): 「See you looking, catch i」(繰り返しx8)＋「코카콜라 맛있다, 코카콜라 맛있다」(繰り返しx4)
  // ステップ 671, 703, 798, 1378, 1468。
  "newjeans-zero": [
    { timeMs: 61308, label: "See you looking, catch it, h 1" },
    { timeMs: 64099, label: "코카콜라 맛있다, 코카콜라 맛있다 2" },
    { timeMs: 72384, label: "See you looking, catch it, h 2" },
    { timeMs: 122965, label: "코카콜라 맛있다, 코카콜라 맛있다 3" },
    { timeMs: 130814, label: "See you looking, catch it, h 3" },
  ],
  // Not Cute Anymore (99 BPM): 「I'm not cute anymore (uh」(繰り返しx4)＋「♫」(繰り返しx2)
  // ステップ 202, 236, 538, 574, 692。
  "not-cute-anymore": [
    { timeMs: 35455, label: "I'm not cute anymore (uh-uh) 1" },
    { timeMs: 40606, label: "I'm not cute anymore (uh-uh) 2" },
    { timeMs: 86364, label: "I'm not cute anymore (uh-uh) 3" },
    { timeMs: 91818, label: "I'm not cute anymore (uh-uh) 4" },
    { timeMs: 109697, label: "♫ 2" },
  ],
  // NOT CUTE ANYMORE (Holiday Party ver.) (126 BPM): 「I'm not cute anymore」(繰り返しx6)＋「(More, more) I'm not cut」(繰り返しx4)
  // ステップ 220, 494, 716, 896, 992, 1098, 1130。
  "not-cute-anymore-holiday-party-ver": [
    { timeMs: 30000, label: "I'm not cute anymore 2" },
    { timeMs: 62619, label: "(More, more) I'm not cute an 1" },
    { timeMs: 89048, label: "I'm not cute anymore 3" },
    { timeMs: 110476, label: "(More, more) I'm not cute an 2" },
    { timeMs: 121905, label: "(More, more) I'm not cute an 3" },
    { timeMs: 134524, label: "I'm not cute anymore 4" },
    { timeMs: 138333, label: "I'm not cute anymore 5" },
  ],
  // Not Me (160 BPM): 「That's not my, not my, n」(繰り返しx14)＋「That's not my, not my, n」(繰り返しx2)
  // ステップ 30, 702, 767, 1340, 1404, 1468, 1534。
  "not-me": [
    { timeMs: 5812, label: "That's not my, not my, not m 1" },
    { timeMs: 68812, label: "That's not my, not my, not m 2" },
    { timeMs: 74906, label: "That's not my, not my, not m 3" },
    { timeMs: 128625, label: "That's not my, not my, not m 4" },
    { timeMs: 134625, label: "That's not my, not my, not m 5" },
    { timeMs: 140625, label: "That's not my, not my, not m 6" },
    { timeMs: 146812, label: "That's not my, not my, not m 7" },
  ],
  // Oops! (120 BPM): 「We got that oops」(繰り返しx8)＋「Come on come out we got 」(繰り返しx6)
  // ステップ 249, 646, 711, 763, 922, 1029, 1094。
  "oops": [
    { timeMs: 35125, label: "Come on come out we got that 1" },
    { timeMs: 84750, label: "Come on come out we got that 3" },
    { timeMs: 92875, label: "Come on come out we got that 4" },
    { timeMs: 99375, label: "We got that oops 1" },
    { timeMs: 119250, label: "We got that oops 2" },
    { timeMs: 132625, label: "We got that oops 3" },
    { timeMs: 140750, label: "We got that oops 4" },
  ],
  // Paw, Paw! (143 BPM): 「Tastes like jelly 너의 코, 」(繰り返しx13)＋「Tastes like jelly 너의 발, 」(繰り返しx7)
  // ステップ 99, 592, 723, 1099, 1198, 1326。
  "paw-paw": [
    { timeMs: 13741, label: "Tastes like jelly 너의 코, ever 2" },
    { timeMs: 65455, label: "Tastes like jelly 너의 발, 내 이마 2" },
    { timeMs: 79196, label: "Tastes like jelly 너의 발, 내 이마 3" },
    { timeMs: 118636, label: "Tastes like jelly 너의 코, ever 3" },
    { timeMs: 129021, label: "Tastes like jelly 너의 발, 내 이마 4" },
    { timeMs: 142448, label: "Tastes like jelly 너의 발, 내 이마 5" },
  ],
  // Pimple (105 BPM): 「조그만 pimple, yeah, 어느 날 갑」(繰り返しx2)＋「돋아난 pimple, yeah, 따가워, i」(繰り返しx2)
  // ステップ 990, 1022。
  "pimple": [
    { timeMs: 146000, label: "조그만 pimple, yeah, 어느 날 갑자기 2" },
    { timeMs: 150571, label: "돋아난 pimple, yeah, 따가워, it's  2" },
  ],
  // Pop (127 BPM): 「Pop, pop」(繰り返しx4)＋「You make it "ooh", you m」(繰り返しx2)
  // ステップ 22, 51, 82, 352, 867。
  "pop": [
    { timeMs: 6378, label: "Pop, pop 2" },
    { timeMs: 9803, label: "Pop, pop 3" },
    { timeMs: 13465, label: "Pop, pop 4" },
    { timeMs: 45354, label: "You make it \"ooh\", you make  1" },
    { timeMs: 106181, label: "You make it \"ooh\", you make  2" },
  ],
  // Secret Quest (秘密찾기) (132 BPM): 「그 누구도 아닌 너만이 열 수 있어」(繰り返しx3)＋「알 수 없다 해도, 지쳐 쓰러져도」(繰り返しx2)
  // ステップ 719, 1167, 1523, 1601。
  "secret-quest": [
    { timeMs: 85341, label: "그 누구도 아닌 너만이 열 수 있어 1" },
    { timeMs: 136250, label: "그 누구도 아닌 너만이 열 수 있어 2" },
    { timeMs: 176705, label: "그 누구도 아닌 너만이 열 수 있어 3" },
    { timeMs: 185568, label: "알 수 없다 해도, 지쳐 쓰러져도 2" },
  ],
  // See U Tonight (feat. YUNAH & MINJU) (120 BPM): 「I'll put your number in 」(繰り返しx4)＋「Then you might be in luc」(繰り返しx4)
  // ステップ 89, 170, 455, 533, 759, 840, 878, 962。
  "see-u-tonight": [
    { timeMs: 15125, label: "I'll put your number in my p 1" },
    { timeMs: 25250, label: "Then you might be in luck, b 1" },
    { timeMs: 60875, label: "I'll put your number in my p 2" },
    { timeMs: 70625, label: "Then you might be in luck, b 2" },
    { timeMs: 98875, label: "I'll put your number in my p 3" },
    { timeMs: 109000, label: "Then you might be in luck, b 3" },
    { timeMs: 113750, label: "I'll put your number in my p 4" },
    { timeMs: 124250, label: "Then you might be in luck, b 4" },
  ],
  // Sunday Morning (157 BPM): 「Sunday morning, kimi no 」(繰り返しx2)＋「Kanashimi mo (kanashimi 」(繰り返しx2)
  // ステップ 428。
  "sunday-morning": [
    { timeMs: 43949, label: "Kanashimi mo (kanashimi mo)  1" },
  ],
  // Super in Love (120 BPM): 「Naman super in love」(繰り返しx5)＋「I don't wanna know right」(繰り返しx4) [粗いLRC]
  // ステップ 235, 448, 575, 1218, 1337。
  "super-in-love": [
    { timeMs: 33375, label: "I don't wanna know right now 2" },
    { timeMs: 60000, label: "Naman super in love 1" },
    { timeMs: 75875, label: "Naman super in love 2" },
    { timeMs: 156250, label: "Naman super in love 4" },
    { timeMs: 171125, label: "Naman super in love 5" },
  ],
  // Swingin' Magic (124 BPM): 「Swingin' magic (ah, ah, 」(繰り返しx6)＋「Swingin' magic」(繰り返しx6)
  // ステップ 298, 426, 504, 901, 1134, 1218, 1379。
  "swingin-magic": [
    { timeMs: 39919, label: "Swingin' magic (ah, ah, ah) 1" },
    { timeMs: 55403, label: "Swingin' magic 1" },
    { timeMs: 64839, label: "Swingin' magic 2" },
    { timeMs: 112863, label: "Swingin' magic 3" },
    { timeMs: 141048, label: "Swingin' magic (ah, ah, ah) 3" },
    { timeMs: 151210, label: "Swingin' magic 4" },
    { timeMs: 170685, label: "Swingin' magic 5" },
  ],
  // The Look In Your Eyes (112 BPM): LRCなし。サビ頭 (chorus@186.0s) の4拍を実測で特定。
  // ステップ 1354, 1357, 1361, 1365。
  "the-look-in-your-eyes": [
    { timeMs: 185625, label: "chorus head 1" },
    { timeMs: 186027, label: "chorus head 2" },
    { timeMs: 186562, label: "chorus head 3" },
    { timeMs: 187098, label: "chorus head 4" },
  ],
  // Toki Yo Tomare (時よ止まれ) (120 BPM): 「Muteki no kawaisa, atten」(繰り返しx3)＋「Fushigi na mahou de, Hen」(繰り返しx3)
  // ステップ 354, 380, 802, 828, 1184, 1214。
  "toki-yo-tomare": [
    { timeMs: 48250, label: "Muteki no kawaisa, attention 1" },
    { timeMs: 51500, label: "Fushigi na mahou de, Henshin 1" },
    { timeMs: 104250, label: "Muteki no kawaisa, attention 2" },
    { timeMs: 107500, label: "Fushigi na mahou de, Henshin 2" },
    { timeMs: 152000, label: "Muteki no kawaisa, attention 3" },
    { timeMs: 155750, label: "Fushigi na mahou de, Henshin 3" },
  ],
  // Topping (119 BPM): 「Top, top, topping my fee」(繰り返しx9)＋「We can go out anywhere」(繰り返しx3)
  // ステップ 300, 313, 620, 664, 732, 906, 1001。
  "topping": [
    { timeMs: 41849, label: "Top, top, topping my feeling 1" },
    { timeMs: 43487, label: "Top, top, topping my feeling 2" },
    { timeMs: 82185, label: "We can go out anywhere 2" },
    { timeMs: 87731, label: "Top, top, topping my feeling 3" },
    { timeMs: 96303, label: "Top, top, topping my feeling 4" },
    { timeMs: 118235, label: "Top, top, topping my feeling 5" },
    { timeMs: 130210, label: "Top, top, topping my feeling 6" },
  ],
  // Alcohol-Free (97 BPM): 「I'm drunk in you (I'm dr」(繰り返しx4)＋「나는 alcohol-free 근데 취해 (취」(繰り返しx3)
  // ステップ 277, 477, 508, 789, 1046, 1245, 1277。
  "twice-alcohol-free": [
    { timeMs: 47784, label: "나는 alcohol-free 근데 취해 (취해, 취 1" },
    { timeMs: 78711, label: "I'm drunk in you (I'm drunk  1" },
    { timeMs: 83505, label: "I'm drunk in you (I'm drunk  2" },
    { timeMs: 126959, label: "나는 alcohol-free 근데 취해 (취해, 취 2" },
    { timeMs: 166701, label: "나는 alcohol-free 근데 취해 (취해, 취 3" },
    { timeMs: 197474, label: "I'm drunk in you (I'm drunk  3" },
    { timeMs: 202423, label: "I'm drunk in you (I'm drunk  4" },
  ],
  // BDZ (138 BPM): 「(Let's go, Let's go)」(繰り返しx6)＋「Like a bulldozer, Like t」(繰り返しx4)
  // ステップ 111, 155, 540, 664, 1019, 1068, 1419, 1467。
  "twice-bdz": [
    { timeMs: 15543, label: "Like a bulldozer, Like tank, 1" },
    { timeMs: 20326, label: "(Let's go, Let's go) 1" },
    { timeMs: 62174, label: "(Let's go, Let's go) 2" },
    { timeMs: 75652, label: "(Let's go, Let's go) 3" },
    { timeMs: 114239, label: "Like a bulldozer, Like tank, 2" },
    { timeMs: 119565, label: "(Let's go, Let's go) 4" },
    { timeMs: 157717, label: "Like a bulldozer, Like tank, 3" },
    { timeMs: 162935, label: "(Let's go, Let's go) 5" },
  ],
  // CRY FOR ME (145 BPM): 「I want you to cry, cry f」(繰り返しx4)＋「Make your rain fall, cry」(繰り返しx3)
  // ステップ 484, 548, 1156, 1222, 1668, 1736。
  "twice-cry-for-me": [
    { timeMs: 53379, label: "I want you to cry, cry for m 1" },
    { timeMs: 60000, label: "Make your rain fall, cry for 1" },
    { timeMs: 122897, label: "I want you to cry, cry for m 2" },
    { timeMs: 129724, label: "Make your rain fall, cry for 2" },
    { timeMs: 175862, label: "I want you to cry, cry for m 4" },
    { timeMs: 182897, label: "Make your rain fall, cry for 3" },
  ],
  // Dance The Night Away (120 BPM): 「Let's dance the night aw」(繰り返しx10)＋「Yeah, one, two, three, l」(繰り返しx3)
  // ステップ 476, 539, 997, 1186, 1259, 1390。
  "twice-dance-the-night-away": [
    { timeMs: 63500, label: "Yeah, one, two, three, let's 1" },
    { timeMs: 71375, label: "Let's dance the night away 2" },
    { timeMs: 128625, label: "Let's dance the night away 4" },
    { timeMs: 152250, label: "Yeah, one, two, three, let's 2" },
    { timeMs: 161375, label: "Let's dance the night away 5" },
    { timeMs: 177750, label: "Let's dance the night away 6" },
  ],
  // Heart Shaker (164 BPM): 「You're my heart shaker, 」(繰り返しx6)＋「Yeah Yeah Yeah Yeah」(繰り返しx5)
  // ステップ 42, 298, 548, 862, 1106, 1654, 1686。
  "twice-heart-shaker": [
    { timeMs: 6768, label: "Yeah Yeah Yeah Yeah 2" },
    { timeMs: 30183, label: "Yeah Yeah Yeah Yeah 3" },
    { timeMs: 53049, label: "You're my heart shaker, shak 1" },
    { timeMs: 81768, label: "Yeah Yeah Yeah Yeah 4" },
    { timeMs: 104085, label: "You're my heart shaker, shak 2" },
    { timeMs: 154207, label: "You're my heart shaker, shak 3" },
    { timeMs: 157134, label: "You're my heart shaker, shak 4" },
  ],
  // KNOCK KNOCK (130 BPM): 「Knock on my door」(繰り返しx17)＋「KNOCK, KNOCK, KNOCK, KNO」(繰り返しx8)
  // ステップ 116, 140, 268, 586, 828, 1114, 1604。
  "twice-knock-knock": [
    { timeMs: 17077, label: "KNOCK, KNOCK, KNOCK, KNOCK 1" },
    { timeMs: 19846, label: "Knock on my door 1" },
    { timeMs: 34615, label: "Knock on my door 2" },
    { timeMs: 71308, label: "Knock on my door 3" },
    { timeMs: 99231, label: "Knock on my door 4" },
    { timeMs: 132231, label: "Knock on my door 5" },
    { timeMs: 188769, label: "KNOCK, KNOCK, KNOCK, KNOCK 2" },
  ],
  // Like OOH-AHH (94.7 BPM): 「OOH AHH하게」(繰り返しx7)＋「날 Ooh Ahh Ooh Ahh」(繰り返しx6)
  // ステップ 328, 414, 472, 910, 1177, 1203。
  "twice-like-ooh-ahh": [
    { timeMs: 57022, label: "날 Ooh Ahh Ooh Ahh 1" },
    { timeMs: 70644, label: "날 Ooh Ahh Ooh Ahh 2" },
    { timeMs: 79831, label: "OOH AHH하게 1" },
    { timeMs: 149208, label: "OOH AHH하게 3" },
    { timeMs: 191499, label: "OOH AHH하게 4" },
    { timeMs: 195618, label: "날 Ooh Ahh Ooh Ahh 3" },
  ],
  // MOONLIGHT SUNRISE (100 BPM): 「Moonlight sunrise」(繰り返しx13)＋「I guarantee I got ya」(繰り返しx5)
  // ステップ 374, 444, 810, 880, 1040。
  "twice-moonlight-sunrise": [
    { timeMs: 60900, label: "Moonlight sunrise 1" },
    { timeMs: 71400, label: "I guarantee I got ya 2" },
    { timeMs: 126300, label: "Moonlight sunrise 2" },
    { timeMs: 136800, label: "I guarantee I got ya 3" },
    { timeMs: 160800, label: "Moonlight sunrise 3" },
  ],
  // More & More (107 BPM): 「그러니 한 번 더」(繰り返しx4)＋「멈추지를 못해 (more and more)」(繰り返しx3)
  // ステップ 376, 408, 474, 888, 922, 986, 1272。
  "twice-more-and-more": [
    { timeMs: 57196, label: "멈추지를 못해 (more and more) 1" },
    { timeMs: 61682, label: "그러니 한 번 더 1" },
    { timeMs: 70935, label: "그러니 한 번 더 2" },
    { timeMs: 128972, label: "멈추지를 못해 (more and more) 2" },
    { timeMs: 133738, label: "그러니 한 번 더 3" },
    { timeMs: 142710, label: "그러니 한 번 더 4" },
    { timeMs: 182804, label: "멈추지를 못해 (more and more) 3" },
  ],
  // One More Time (130 BPM): 「One more time (ギミギミ) one」(繰り返しx4)＋「Gimme gimme more 君のそばにいる」(繰り返しx2)
  // ステップ 316, 780, 1050, 1084, 1340。
  "twice-one-more-time": [
    { timeMs: 40154, label: "One more time (ギミギミ) one mor 1" },
    { timeMs: 93692, label: "One more time (ギミギミ) one mor 2" },
    { timeMs: 124846, label: "Gimme gimme more 君のそばにいるよ 2" },
    { timeMs: 128769, label: "One more time (ギミギミ) one mor 3" },
    { timeMs: 158308, label: "One more time (ギミギミ) one mor 4" },
  ],
  // ONE SPARK (104 BPM): 「Cuz my heart is burning 」(繰り返しx4)＋「So good that it's hurtin」(繰り返しx3)
  // ステップ 301, 339, 742, 1020, 1057, 1178。
  "twice-one-spark": [
    { timeMs: 48029, label: "Cuz my heart is burning burn 1" },
    { timeMs: 53510, label: "So good that it's hurting hu 1" },
    { timeMs: 111635, label: "So good that it's hurting hu 2" },
    { timeMs: 151731, label: "Cuz my heart is burning burn 3" },
    { timeMs: 157067, label: "So good that it's hurting hu 3" },
    { timeMs: 174519, label: "Cuz my heart is burning burn 4" },
  ],
  // SCIENTIST (113 BPM): 「Love ain't a science, do」(繰り返しx3)＋「머리 싸매고 고민할수록 minus」(繰り返しx3)
  // ステップ 258, 284, 642, 668, 1156, 1184。
  "twice-scientist": [
    { timeMs: 38496, label: "Love ain't a science, don't  1" },
    { timeMs: 41947, label: "머리 싸매고 고민할수록 minus 1" },
    { timeMs: 89469, label: "Love ain't a science, don't  2" },
    { timeMs: 92920, label: "머리 싸매고 고민할수록 minus 2" },
    { timeMs: 157699, label: "Love ain't a science, don't  3" },
    { timeMs: 161416, label: "머리 싸매고 고민할수록 minus 3" },
  ],
  // SET ME FREE (132 BPM): 「내 모든 걸 걸어, risk it all, 」(繰り返しx3)＋「Gonna set me, set me, se」(繰り返しx3)
  // ステップ 348, 384, 870, 912, 1475, 1511。
  "twice-set-me-free": [
    { timeMs: 43182, label: "내 모든 걸 걸어, risk it all, 이 사랑 1" },
    { timeMs: 47273, label: "Gonna set me, set me, set me 1" },
    { timeMs: 102500, label: "내 모든 걸 걸어, risk it all, 이 사랑 2" },
    { timeMs: 107273, label: "Gonna set me, set me, set me 2" },
    { timeMs: 171250, label: "내 모든 걸 걸어, risk it all, 이 사랑 3" },
    { timeMs: 175341, label: "Gonna set me, set me, set me 3" },
  ],
  // SIGNAL (104 BPM): 「Sign을 보내, signal 보내」(繰り返しx9)＋「찌릿 찌릿 찌릿 찌릿」(繰り返しx6)
  // ステップ 31, 64, 206, 560, 654, 1008, 1136, 1294。
  "twice-signal": [
    { timeMs: 9087, label: "Sign을 보내, signal 보내 1" },
    { timeMs: 13846, label: "Sign을 보내, signal 보내 2" },
    { timeMs: 34327, label: "Sign을 보내, signal 보내 3" },
    { timeMs: 85385, label: "찌릿 찌릿 찌릿 찌릿 1" },
    { timeMs: 98942, label: "Sign을 보내, signal 보내 4" },
    { timeMs: 150000, label: "찌릿 찌릿 찌릿 찌릿 2" },
    { timeMs: 168462, label: "찌릿 찌릿 찌릿 찌릿 3" },
    { timeMs: 191250, label: "Sign을 보내, signal 보내 5" },
  ],
  // TAKEDOWN (140 BPM): 「I'ma gear up and take yo」(繰り返しx3)＋「Whoa-oh, da-da-da, down 」(繰り返しx3)
  // ステップ 416, 440, 500, 880, 904, 1444。
  "twice-takedown": [
    { timeMs: 48000, label: "I'ma gear up and take you do 1" },
    { timeMs: 50571, label: "Whoa-oh, da-da-da, down (it' 1" },
    { timeMs: 57000, label: "Whoa-oh, da-da-da, down (it' 2" },
    { timeMs: 97714, label: "I'ma gear up and take you do 2" },
    { timeMs: 100286, label: "Whoa-oh, da-da-da, down (it' 3" },
    { timeMs: 158143, label: "I'ma gear up and take you do 3" },
  ],
  // Talk that Talk (200 BPM): 「Tell me what you want, t」(繰り返しx4)＋「시작해볼까 right now」(繰り返しx2)
  // ステップ 667, 697, 1304, 1341, 1798, 2008。
  "twice-talk-that-talk": [
    { timeMs: 52425, label: "시작해볼까 right now 1" },
    { timeMs: 54675, label: "Tell me what you want, tell  1" },
    { timeMs: 100200, label: "시작해볼까 right now 2" },
    { timeMs: 102975, label: "Tell me what you want, tell  2" },
    { timeMs: 137250, label: "Tell me what you want, tell  3" },
    { timeMs: 153000, label: "Tell me what you want, tell  4" },
  ],
  // THIS IS FOR (224 BPM): 「If you've been done wron」(繰り返しx2)＋「(Beep, beep, beep) I'm o」(繰り返しx2)
  // ステップ 49, 345, 614, 1017。
  "twice-this-is-for": [
    { timeMs: 5424, label: "If you've been done wrong, t 1" },
    { timeMs: 25246, label: "(Beep, beep, beep) I'm outsi 1" },
    { timeMs: 43259, label: "If you've been done wrong, t 2" },
    { timeMs: 70246, label: "(Beep, beep, beep) I'm outsi 2" },
  ],
  // Call My Name (166 BPM): 「Geugeomyeon dwae i’m div」(繰り返しx3)＋「Just for you」(繰り返しx3) [粗いLRC]
  // ステップ 588, 618, 1228, 1258, 1644。
  "tws-call-my-name": [
    { timeMs: 56024, label: "Geugeomyeon dwae i’m diving  1" },
    { timeMs: 58735, label: "Just for you 1" },
    { timeMs: 113855, label: "Geugeomyeon dwae i’m diving  2" },
    { timeMs: 116566, label: "Just for you 2" },
    { timeMs: 151446, label: "Just for you 3" },
  ],
  // You're Under Arrest (체포하겠어) (146 BPM): 「Saekki songarak geon yak」(繰り返しx4)＋「Jwotjana crime signs」(繰り返しx4) [粗いLRC]
  // ステップ 84, 136, 504, 552, 1144, 1400。
  "youre-under-arrest": [
    { timeMs: 11918, label: "Saekki songarak geon yaksoge 1" },
    { timeMs: 17260, label: "Jwotjana crime signs 1" },
    { timeMs: 55068, label: "Saekki songarak geon yaksoge 2" },
    { timeMs: 60000, label: "Jwotjana crime signs 2" },
    { timeMs: 120822, label: "Jwotjana crime signs 3" },
    { timeMs: 147123, label: "Jwotjana crime signs 4" },
  ],
  // You're Under Arrest (Alarm Remix) (146 BPM): LRCなし。サビ頭 (chorus@6.0s) の4拍を実測で特定。
  // ステップ 26, 30, 33, 36。
  "youre-under-arrest-alarm-remix": [
    { timeMs: 5959, label: "chorus head 1" },
    { timeMs: 6370, label: "chorus head 2" },
    { timeMs: 6678, label: "chorus head 3" },
    { timeMs: 6986, label: "chorus head 4" },
  ],
  // You're Under Arrest (Alarm Remix English ver.) (146 BPM): LRCなし。サビ頭 (chorus@6.0s) の4拍を実測で特定。
  // ステップ 26, 30, 33, 37。
  "youre-under-arrest-alarm-remix-english-ver": [
    { timeMs: 5959, label: "chorus head 1" },
    { timeMs: 6370, label: "chorus head 2" },
    { timeMs: 6678, label: "chorus head 3" },
    { timeMs: 7089, label: "chorus head 4" },
  ],
  // You're Under Arrest (Alarm Remix Japanese ver.) (146 BPM): LRCなし。サビ頭 (chorus@6.2s) の4拍を実測で特定。
  // ステップ 32, 36, 39。
  "youre-under-arrest-alarm-remix-japanese-ver": [
    { timeMs: 6575, label: "chorus head 2" },
    { timeMs: 6986, label: "chorus head 3" },
    { timeMs: 7295, label: "chorus head 4" },
  ],
  // All for You (Inst.) (105 BPM): LRCなし。サビ頭 (chorus@131.2s) の4拍を実測で特定。
  // ステップ 886, 890, 894, 898。
  "all-for-you-inst": [
    { timeMs: 131143, label: "chorus head 1" },
    { timeMs: 131714, label: "chorus head 2" },
    { timeMs: 132286, label: "chorus head 3" },
    { timeMs: 132857, label: "chorus head 4" },
  ],
  // Almond Chocolate (Korean ver.) (109 BPM): 「넌 꼭 그것 같아 almond chocola」(繰り返しx2)＋「달콤 쌉싸름한 빠져버린 그 맛」(繰り返しx2)
  // ステップ 341, 373, 901。
  "almond-chocolate-korean-ver": [
    { timeMs: 51330, label: "넌 꼭 그것 같아 almond chocolate 1" },
    { timeMs: 55734, label: "달콤 쌉싸름한 빠져버린 그 맛 1" },
    { timeMs: 128394, label: "달콤 쌉싸름한 빠져버린 그 맛 2" },
  ],
  // Bubee (Korean ver.) (181 BPM): 「My Bobby Bobby Bobby lov」(繰り返しx6)＋「Ba ba ba ba ba ba ba ba 」(繰り返しx4)
  // ステップ 24, 28, 656, 764, 1358, 1468, 1852, 1992。
  "bubee-korean-ver": [
    { timeMs: 4641, label: "Ba ba ba ba ba ba ba ba ba 1" },
    { timeMs: 4972, label: "Ba ba ba ba ba ba ba ba ba 2" },
    { timeMs: 57017, label: "My Bobby Bobby Bobby love 1" },
    { timeMs: 65967, label: "My Bobby Bobby Bobby love 2" },
    { timeMs: 115193, label: "My Bobby Bobby Bobby love 3" },
    { timeMs: 124309, label: "My Bobby Bobby Bobby love 4" },
    { timeMs: 156133, label: "My Bobby Bobby Bobby love 5" },
    { timeMs: 167735, label: "Ba ba ba ba ba ba ba ba ba 3" },
  ],
  // Bubee (TV size) (181 BPM): LRCなし。サビ頭 (chorus@54.5s) の4拍を実測で特定。
  // ステップ 620, 622, 626, 630。
  "bubee-tv-size": [
    { timeMs: 54033, label: "chorus head 1" },
    { timeMs: 54199, label: "chorus head 2" },
    { timeMs: 54530, label: "chorus head 3" },
    { timeMs: 54862, label: "chorus head 4" },
  ],
  // Cherish (My Love) (Deep Dive Remix) (152 BPM): 「Boy, I ch-ch-ch-ch-cheri」(繰り返しx3)＋「Ch-ch-ch-ch-cherish my l」(繰り返しx3)
  // ステップ 282, 322, 792, 832, 1046, 1090。
  "cherish-deep-dive-remix": [
    { timeMs: 30987, label: "Boy, I ch-ch-ch-ch-cherish m 1" },
    { timeMs: 34934, label: "Ch-ch-ch-ch-cherish my love 1" },
    { timeMs: 81316, label: "Boy, I ch-ch-ch-ch-cherish m 2" },
    { timeMs: 85263, label: "Ch-ch-ch-ch-cherish my love 2" },
    { timeMs: 106382, label: "Boy, I ch-ch-ch-ch-cherish m 3" },
    { timeMs: 110724, label: "Ch-ch-ch-ch-cherish my love 3" },
  ],
  // Cherish (My Love) (Fever Remix) (153 BPM): LRCなし。サビ頭 (chorus@135.2s) の4拍を実測で特定。
  // ステップ 1341, 1344, 1347, 1353。
  "cherish-fever-remix": [
    { timeMs: 134608, label: "chorus head 1" },
    { timeMs: 134902, label: "chorus head 2" },
    { timeMs: 135196, label: "chorus head 3" },
    { timeMs: 135784, label: "chorus head 4" },
  ],
  // Cherish (My Love) (Inst.) (143 BPM): LRCなし。サビ頭 (chorus@105.2s) の4拍を実測で特定。
  // ステップ 960, 964, 966, 972。
  "cherish-inst": [
    { timeMs: 104056, label: "chorus head 1" },
    { timeMs: 104476, label: "chorus head 2" },
    { timeMs: 104685, label: "chorus head 3" },
    { timeMs: 105315, label: "chorus head 4" },
  ],
  // Cherish (My Love) (Moonlight Remix) (135 BPM): 「Boy—, boy—, cherish my l」(繰り返しx3)＋「Boy—, boy—, boy-boy-boy,」(繰り返しx3)
  // ステップ 607, 639, 1374, 1407, 1501, 1531。
  "cherish-moonlight-remix": [
    { timeMs: 71000, label: "Boy—, boy—, cherish my lo—,  1" },
    { timeMs: 74556, label: "Boy—, boy—, boy-boy-boy, che 1" },
    { timeMs: 156222, label: "Boy—, boy—, cherish my lo—,  2" },
    { timeMs: 159889, label: "Boy—, boy—, boy-boy-boy, che 2" },
    { timeMs: 170333, label: "Boy—, boy—, cherish my lo—,  3" },
    { timeMs: 173667, label: "Boy—, boy—, boy-boy-boy, che 3" },
  ],
  // Cherish (My Love) (Slowed + Reverb) (114 BPM): 「Boy, I ch-ch-ch-ch-cheri」(繰り返しx3)＋「Ch-ch-ch-ch-cherish my l」(繰り返しx3)
  // ステップ 341, 382, 851, 892, 1232, 1273。
  "cherish-slowed-reverb": [
    { timeMs: 49079, label: "Boy, I ch-ch-ch-ch-cherish m 1" },
    { timeMs: 54474, label: "Ch-ch-ch-ch-cherish my love 1" },
    { timeMs: 116184, label: "Boy, I ch-ch-ch-ch-cherish m 2" },
    { timeMs: 121579, label: "Ch-ch-ch-ch-cherish my love 2" },
    { timeMs: 166316, label: "Boy, I ch-ch-ch-ch-cherish m 3" },
    { timeMs: 171711, label: "Ch-ch-ch-ch-cherish my love 3" },
  ],
  // Cherish (My Love) (Sped Up) (185.89 BPM): 「Boy, I ch-ch-ch-ch-cheri」(繰り返しx3)＋「Ch-ch-ch-ch-cherish my l」(繰り返しx3)
  // ステップ 342, 384, 852, 892, 1238, 1280。
  "cherish-sped-up": [
    { timeMs: 30179, label: "Boy, I ch-ch-ch-ch-cherish m 1" },
    { timeMs: 33568, label: "Ch-ch-ch-ch-cherish my love 1" },
    { timeMs: 71333, label: "Boy, I ch-ch-ch-ch-cherish m 2" },
    { timeMs: 74560, label: "Ch-ch-ch-ch-cherish my love 2" },
    { timeMs: 102480, label: "Boy, I ch-ch-ch-ch-cherish m 3" },
    { timeMs: 105869, label: "Ch-ch-ch-ch-cherish my love 3" },
  ],
  // Do the Dance (Breakbot & Irfane Remix) (130 BPM): 「So curious, so fabulous」(繰り返しx7)＋「Ride」(繰り返しx5)
  // ステップ 62, 226, 320, 448, 896, 968, 996, 1156。
  "do-the-dance-breakbot-irfane-remix": [
    { timeMs: 10846, label: "So curious, so fabulous 1" },
    { timeMs: 29769, label: "Ride 1" },
    { timeMs: 40615, label: "So curious, so fabulous 2" },
    { timeMs: 55385, label: "So curious, so fabulous 3" },
    { timeMs: 107077, label: "Ride 2" },
    { timeMs: 115385, label: "Ride 3" },
    { timeMs: 118615, label: "So curious, so fabulous 4" },
    { timeMs: 137077, label: "So curious, so fabulous 5" },
  ],
  // Do the Dance (Fig Tape Remix) (64 BPM): LRCなし。サビ頭 (chorus@104.5s) の4拍を実測で特定。
  // ステップ 413, 417, 421, 425。
  "do-the-dance-fig-tape-remix": [
    { timeMs: 104297, label: "chorus head 1" },
    { timeMs: 105234, label: "chorus head 2" },
    { timeMs: 106172, label: "chorus head 3" },
    { timeMs: 107109, label: "chorus head 4" },
  ],
  // Do the Dance (Inst.) (130 BPM): LRCなし。サビ頭 (chorus@90.5s) の4拍を実測で特定。
  // ステップ 713, 718, 722, 726。
  "do-the-dance-inst": [
    { timeMs: 85962, label: "chorus head 1" },
    { timeMs: 86538, label: "chorus head 2" },
    { timeMs: 87000, label: "chorus head 3" },
    { timeMs: 87462, label: "chorus head 4" },
  ],
  // Do the Dance (Japanese ver.) (130 BPM): 「Do-do-do, do-do-do the d」(繰り返しx4)＋「Da-da-da, da-da-da-dance」(繰り返しx4)
  // ステップ 581, 597, 645, 661, 1221, 1237, 1285, 1301。
  "do-the-dance-japanese-ver": [
    { timeMs: 70731, label: "Do-do-do, do-do-do the da-da 1" },
    { timeMs: 72577, label: "Da-da-da, da-da-da-dance 1" },
    { timeMs: 78115, label: "Do-do-do, do-do-do the da-da 2" },
    { timeMs: 79962, label: "Da-da-da, da-da-da-dance 2" },
    { timeMs: 144577, label: "Do-do-do, do-do-do the da-da 3" },
    { timeMs: 146423, label: "Da-da-da, da-da-da-dance 3" },
    { timeMs: 151962, label: "Do-do-do, do-do-do the da-da 4" },
    { timeMs: 153808, label: "Da-da-da, da-da-da-dance 4" },
  ],
  // Do the Dance (Slowed + Reverb) (104 BPM): 「Do-do-do, do-do-do the d」(繰り返しx4)＋「Da-da-da, da-da-da-dance」(繰り返しx4)
  // ステップ 588, 602, 652, 668, 1228, 1244, 1292, 1308。
  "do-the-dance-slowed-reverb": [
    { timeMs: 89423, label: "Do-do-do, do-do-do the da-da 1" },
    { timeMs: 91442, label: "Da-da-da, da-da-da-dance 1" },
    { timeMs: 98654, label: "Do-do-do, do-do-do the da-da 2" },
    { timeMs: 100962, label: "Da-da-da, da-da-da-dance 2" },
    { timeMs: 181731, label: "Do-do-do, do-do-do the da-da 3" },
    { timeMs: 184038, label: "Da-da-da, da-da-da-dance 3" },
    { timeMs: 190962, label: "Do-do-do, do-do-do the da-da 4" },
    { timeMs: 193269, label: "Da-da-da, da-da-da-dance 4" },
  ],
  // Do the Dance (Snail's House Remix) (133 BPM): 「Do do do do do do the da」(繰り返しx6)＋「Da da da da da da da dan」(繰り返しx6)
  // ステップ 484, 548, 564, 1140, 1192, 1512。
  "do-the-dance-snails-house-remix": [
    { timeMs: 58195, label: "Do do do do do do the da da 1" },
    { timeMs: 65414, label: "Do do do do do do the da da 2" },
    { timeMs: 67218, label: "Da da da da da da da dance 1" },
    { timeMs: 132180, label: "Da da da da da da da dance 2" },
    { timeMs: 138045, label: "Do do do do do do the da da 3" },
    { timeMs: 174135, label: "Do do do do do do the da da 4" },
  ],
  // Do the Dance (Sunlight Remix) (130 BPM): LRCなし。サビ頭 (chorus@74.2s) の4拍を実測で特定。
  // ステップ 610, 612, 618, 622。
  "do-the-dance-sunlight-remix": [
    { timeMs: 74077, label: "chorus head 1" },
    { timeMs: 74308, label: "chorus head 2" },
    { timeMs: 75000, label: "chorus head 3" },
    { timeMs: 75462, label: "chorus head 4" },
  ],
  // I Got Your Back (Korean ver.) (172 BPM): 「I, I, I got your back」(繰り返しx9)＋「いつだって side by side, side」(繰り返しx2)
  // ステップ 50, 82, 408, 688, 748, 1176, 1490, 1522。
  "i-got-your-back-korean-ver": [
    { timeMs: 7151, label: "I, I, I got your back 1" },
    { timeMs: 9942, label: "I, I, I got your back 2" },
    { timeMs: 38372, label: "いつだって side by side, side by  1" },
    { timeMs: 62791, label: "I, I, I got your back 3" },
    { timeMs: 68023, label: "I, I, I got your back 4" },
    { timeMs: 105349, label: "いつだって side by side, side by  2" },
    { timeMs: 132733, label: "I, I, I got your back 5" },
    { timeMs: 135523, label: "I, I, I got your back 6" },
  ],
  // ICONIC BY MISTAKE (Inst.) (150 BPM): LRCなし。サビ頭 (chorus@87.2s) の4拍を実測で特定。
  // ステップ 837, 845。
  "iconic-by-mistake-inst": [
    { timeMs: 86900, label: "chorus head 1" },
    { timeMs: 87700, label: "chorus head 3" },
  ],
  // jellyous (feat. Sophie Powers) (162 BPM): 「너로 가득 찬 맘 super jellyous」(繰り返しx4)＋「Hey, hey, hey, boy, you 」(繰り返しx3)
  // ステップ 129, 547, 640, 768, 1060, 1188, 1280。
  "jellyous-feat-sophie-powers": [
    { timeMs: 14907, label: "너로 가득 찬 맘 super jellyous 1" },
    { timeMs: 53611, label: "Hey, hey, hey, boy, you make 1" },
    { timeMs: 62222, label: "너로 가득 찬 맘 super jellyous 2" },
    { timeMs: 74074, label: "너로 가득 찬 맘 super jellyous 3" },
    { timeMs: 101111, label: "Hey, hey, hey, boy, you make 2" },
    { timeMs: 112963, label: "Hey, hey, hey, boy, you make 3" },
    { timeMs: 121481, label: "너로 가득 찬 맘 super jellyous 4" },
  ],
  // Lucky Girl Syndrome (Sped Up) (160 BPM): 「Yeah, luck, yeah, I'm a 」(繰り返しx2)＋「Yeah, you're a lucky gir」(繰り返しx2)
  // ステップ 252, 276, 636, 660。
  "lucky-girl-syndrome-sped-up": [
    { timeMs: 26625, label: "Yeah, luck, yeah, I'm a luck 1" },
    { timeMs: 28875, label: "Yeah, you're a lucky girl, y 1" },
    { timeMs: 62625, label: "Yeah, luck, yeah, I'm a luck 2" },
    { timeMs: 64875, label: "Yeah, you're a lucky girl, y 2" },
  ],
  // Magnetic (City Night Remix) (121 BPM): 「You, you, you, you, you,」(繰り返しx6)＋「You, you, you, you, like」(繰り返しx5)
  // ステップ 287, 320, 384, 802, 862, 896, 1152, 1182。
  "magnetic-city-night-remix": [
    { timeMs: 39545, label: "You, you, you, you, like it' 1" },
    { timeMs: 43636, label: "You, you, you, you, you, you 1" },
    { timeMs: 51570, label: "You, you, you, you, you, you 2" },
    { timeMs: 103388, label: "You, you, you, you, like it' 2" },
    { timeMs: 110826, label: "You, you, you, you, like it' 3" },
    { timeMs: 115041, label: "You, you, you, you, you, you 3" },
    { timeMs: 146777, label: "You, you, you, you, like it' 4" },
    { timeMs: 150496, label: "You, you, you, you, you, you 4" },
  ],
  // Magnetic (R&B Remix) (121 BPM): 「You, you, you, you, like」(繰り返しx6)＋「You, you, you, you, you,」(繰り返しx6)
  // ステップ 290, 354, 384, 830, 866, 1072, 1102, 1168。
  "magnetic-rb-remix": [
    { timeMs: 39917, label: "You, you, you, you, like it' 1" },
    { timeMs: 47851, label: "You, you, you, you, like it' 2" },
    { timeMs: 51570, label: "You, you, you, you, you, you 1" },
    { timeMs: 106860, label: "You, you, you, you, you, you 2" },
    { timeMs: 111322, label: "You, you, you, you, like it' 3" },
    { timeMs: 136860, label: "You, you, you, you, like it' 4" },
    { timeMs: 140579, label: "You, you, you, you, you, you 3" },
    { timeMs: 148760, label: "You, you, you, you, you, you 4" },
  ],
  // Magnetic (Sped Up) (168 BPM): 「You, you, you, you, like」(繰り返しx6)＋「You, you, you, you, you,」(繰り返しx6)
  // ステップ 285, 342, 377, 822, 852, 1075, 1103, 1168。
  "magnetic-sped-up": [
    { timeMs: 28304, label: "You, you, you, you, like it' 1" },
    { timeMs: 33393, label: "You, you, you, you, like it' 2" },
    { timeMs: 36518, label: "You, you, you, you, you, you 1" },
    { timeMs: 76250, label: "You, you, you, you, you, you 2" },
    { timeMs: 78929, label: "You, you, you, you, like it' 3" },
    { timeMs: 98839, label: "You, you, you, you, like it' 4" },
    { timeMs: 101339, label: "You, you, you, you, you, you 3" },
    { timeMs: 107143, label: "You, you, you, you, you, you 4" },
  ],
  // Magnetic (Starlight Remix) (131 BPM): 「You, you, you, you, like」(繰り返しx6)＋「You, you, you, you, you,」(繰り返しx6)
  // ステップ 352, 414, 444, 892, 928, 1152, 1184, 1246。
  "magnetic-starlight-remix": [
    { timeMs: 43969, label: "You, you, you, you, like it' 1" },
    { timeMs: 51069, label: "You, you, you, you, like it' 2" },
    { timeMs: 54504, label: "You, you, you, you, you, you 1" },
    { timeMs: 105802, label: "You, you, you, you, you, you 2" },
    { timeMs: 109924, label: "You, you, you, you, like it' 3" },
    { timeMs: 135573, label: "You, you, you, you, like it' 4" },
    { timeMs: 139237, label: "You, you, you, you, you, you 3" },
    { timeMs: 146336, label: "You, you, you, you, you, you 4" },
  ],
  // Midnight Fiction (Sped Up) (167 BPM): 「Like a fantasy (fantasy)」(繰り返しx6)＋「Ah-ah-ah-ah, ah-ah-ah」(繰り返しx5)
  // ステップ 348, 380, 444, 864, 928, 956, 1276, 1340。
  "midnight-fiction-sped-up": [
    { timeMs: 34132, label: "Ah-ah-ah-ah, ah-ah-ah 1" },
    { timeMs: 37006, label: "Like a fantasy (fantasy) 1" },
    { timeMs: 42754, label: "Like a fantasy (fantasy) 2" },
    { timeMs: 80479, label: "Ah-ah-ah-ah, ah-ah-ah 2" },
    { timeMs: 86228, label: "Ah-ah-ah-ah, ah-ah-ah 3" },
    { timeMs: 88743, label: "Like a fantasy (fantasy) 3" },
    { timeMs: 117485, label: "Like a fantasy (fantasy) 4" },
    { timeMs: 123234, label: "Like a fantasy (fantasy) 5" },
  ],
  // My World (Sped Up) (144 BPM): 「This is my world (ah-ah)」(繰り返しx6)＋「This is my world, 조금 이상하」(繰り返しx2)
  // ステップ 194, 226, 292, 548, 580, 611, 676。
  "my-world-sped-up": [
    { timeMs: 23542, label: "This is my world, 조금 이상하니? 1" },
    { timeMs: 26875, label: "This is my world (ah-ah) 1" },
    { timeMs: 33750, label: "This is my world (ah-ah) 2" },
    { timeMs: 60417, label: "This is my world (ah-ah) 4" },
    { timeMs: 63750, label: "This is my world, 조금 이상하니? 2" },
    { timeMs: 66979, label: "This is my world (ah-ah) 5" },
    { timeMs: 73750, label: "This is my world (ah-ah) 6" },
  ],
  // NOT CUTE ANYMORE (Holiday Night Sped Up ver.) (144 BPM): 「I got Suede on my vinyl,」(繰り返しx2)＋「I'm not cute anymore (uh」(繰り返しx2)
  // ステップ 160, 208, 544, 592。
  "not-cute-anymore-holiday-night-sped-up-ver": [
    { timeMs: 20000, label: "I got Suede on my vinyl, 나의  1" },
    { timeMs: 25000, label: "I'm not cute anymore (uh-uh) 1" },
    { timeMs: 60000, label: "I got Suede on my vinyl, 나의  2" },
    { timeMs: 65000, label: "I'm not cute anymore (uh-uh) 2" },
  ],
  // NOT CUTE ANYMORE (Holiday Night ver.) (96 BPM): 「I got Suede on my vinyl,」(繰り返しx2)＋「I'm not cute anymore (uh」(繰り返しx2)
  // ステップ 158, 208, 544, 592。
  "not-cute-anymore-holiday-night-ver": [
    { timeMs: 29688, label: "I got Suede on my vinyl, 나의  1" },
    { timeMs: 37500, label: "I'm not cute anymore (uh-uh) 1" },
    { timeMs: 90000, label: "I got Suede on my vinyl, 나의  2" },
    { timeMs: 97500, label: "I'm not cute anymore (uh-uh) 2" },
  ],
  // NOT CUTE ANYMORE (Holiday Party Sped Up ver.) (164 BPM): 「I'm not cute anymore」(繰り返しx3)＋「'Cause I'm not cute anym」(繰り返しx3)
  // ステップ 16, 48, 240, 398, 736, 896。
  "not-cute-anymore-holiday-party-sped-up-ver": [
    { timeMs: 4390, label: "I'm not cute anymore 1" },
    { timeMs: 7317, label: "'Cause I'm not cute anymore 1" },
    { timeMs: 24878, label: "I'm not cute anymore 2" },
    { timeMs: 39329, label: "'Cause I'm not cute anymore 2" },
    { timeMs: 70244, label: "I'm not cute anymore 3" },
    { timeMs: 84878, label: "'Cause I'm not cute anymore 3" },
  ],
  // NOT CUTE ANYMORE (Inst.) (99 BPM): LRCなし。サビ頭 (chorus@38.0s) の4拍を実測で特定。
  // ステップ 222, 226, 230。
  "not-cute-anymore-inst": [
    { timeMs: 38485, label: "chorus head 2" },
    { timeMs: 39091, label: "chorus head 3" },
    { timeMs: 39697, label: "chorus head 4" },
  ],
  // NOT CUTE ANYMORE (Sped Up ver.) (128 BPM): 「I got Suede on my vinyl,」(繰り返しx2)＋「I'm not cute anymore (uh」(繰り返しx2)
  // ステップ 160, 208, 496, 544。
  "not-cute-anymore-sped-up-ver": [
    { timeMs: 22500, label: "I got Suede on my vinyl, 나의  1" },
    { timeMs: 28125, label: "I'm not cute anymore (uh-uh) 1" },
    { timeMs: 61875, label: "I got Suede on my vinyl, 나의  2" },
    { timeMs: 67500, label: "I'm not cute anymore (uh-uh) 2" },
  ],
  // NOT CUTE ANYMORE (Meme ver.) (158.4 BPM): メイン区間 (7.7-17.7s) の強いキック12発 (2拍ごと)。
  // LRCなしのため歌詞ラベルではなく構造ラベル。低域フラックス実測で 12 発のキックが
  // audio 8.754/9.520/10.263/11.029/11.773/12.539/13.305/14.048/14.814/15.581/16.324/17.090s
  // にあることを確認し、158.4 BPM グリッドの step 48/56/64/72/80/88/96/104/112/120/128/136
  // (chart 時刻) に合わせた。全ステップのオンセットレベル 4-7 で全難易度にノーツあり。
  "not-cute-anymore-meme-ver": [
    { timeMs: 7576, label: "main kick 1" },
    { timeMs: 8333, label: "main kick 2" },
    { timeMs: 9091, label: "main kick 3" },
    { timeMs: 9848, label: "main kick 4" },
    { timeMs: 10606, label: "main kick 5" },
    { timeMs: 11364, label: "main kick 6" },
    { timeMs: 12121, label: "main kick 7" },
    { timeMs: 12879, label: "main kick 8" },
    { timeMs: 13636, label: "main kick 9" },
    { timeMs: 14394, label: "main kick 10" },
    { timeMs: 15152, label: "main kick 11" },
    { timeMs: 15909, label: "main kick 12" },
  ],
  // Secret Quest (Inst.) (142 BPM): LRCなし。サビ頭 (chorus@105.5s) の4拍を実測で特定。
  // ステップ 948, 950, 954, 958。
  "secret-quest-inst": [
    { timeMs: 103521, label: "chorus head 1" },
    { timeMs: 103732, label: "chorus head 2" },
    { timeMs: 104155, label: "chorus head 3" },
    { timeMs: 104577, label: "chorus head 4" },
  ],
  // Swingin' Magic (Korean ver.) (125 BPM): 「Swingin' magic (ah, ah, 」(繰り返しx6)＋「Swingin' magic」(繰り返しx6)
  // ステップ 301, 428, 508, 821, 908, 1143, 1228, 1388。
  "swingin-magic-korean-ver": [
    { timeMs: 39960, label: "Swingin' magic (ah, ah, ah) 1" },
    { timeMs: 55200, label: "Swingin' magic 1" },
    { timeMs: 64800, label: "Swingin' magic 2" },
    { timeMs: 102360, label: "Swingin' magic (ah, ah, ah) 2" },
    { timeMs: 112800, label: "Swingin' magic 3" },
    { timeMs: 141000, label: "Swingin' magic (ah, ah, ah) 3" },
    { timeMs: 151200, label: "Swingin' magic 4" },
    { timeMs: 170400, label: "Swingin' magic 5" },
  ],
  // You're Under Arrest (Club Remix) (140 BPM): 「Chepohagesseo crime sign」(繰り返しx7)＋「Chepohagesseo」(繰り返しx6)
  // ステップ 352, 416, 448, 1056, 1120, 1840, 1872, 2079。
  "youre-under-arrest-club-remix": [
    { timeMs: 41143, label: "Chepohagesseo 1" },
    { timeMs: 48000, label: "Chepohagesseo 2" },
    { timeMs: 51429, label: "Chepohagesseo crime signs 1" },
    { timeMs: 116571, label: "Chepohagesseo crime signs 2" },
    { timeMs: 123429, label: "Chepohagesseo crime signs 3" },
    { timeMs: 200571, label: "Chepohagesseo crime signs 4" },
    { timeMs: 204000, label: "Chepohagesseo 3" },
    { timeMs: 226179, label: "Chepohagesseo crime signs 5" },
  ],
  // You're Under Arrest (Hyper Remix) (156 BPM): 「Saekki songarak geon yak」(繰り返しx4)＋「Jwotjana crime signs」(繰り返しx4)
  // ステップ 159, 204, 704, 746, 1279, 1322, 1536, 1580。
  "youre-under-arrest-hyper-remix": [
    { timeMs: 18365, label: "Saekki songarak geon yaksoge 1" },
    { timeMs: 22692, label: "Jwotjana crime signs 1" },
    { timeMs: 70769, label: "Saekki songarak geon yaksoge 2" },
    { timeMs: 74808, label: "Jwotjana crime signs 2" },
    { timeMs: 126058, label: "Saekki songarak geon yaksoge 3" },
    { timeMs: 130192, label: "Jwotjana crime signs 3" },
    { timeMs: 150769, label: "Saekki songarak geon yaksoge 4" },
    { timeMs: 155000, label: "Jwotjana crime signs 4" },
  ],
  // You're Under Arrest (Kids Remix) (133 BPM): 「Chepohagesseo」(繰り返しx6)＋「Chepohagesseo crime sign」(繰り返しx6)
  // ステップ 177, 239, 271, 591, 623, 1073, 1103, 1167。
  "youre-under-arrest-kids-remix": [
    { timeMs: 23571, label: "Chepohagesseo 1" },
    { timeMs: 30564, label: "Chepohagesseo 2" },
    { timeMs: 34173, label: "Chepohagesseo crime signs 1" },
    { timeMs: 70263, label: "Chepohagesseo crime signs 2" },
    { timeMs: 73872, label: "Chepohagesseo 3" },
    { timeMs: 124624, label: "Chepohagesseo 4" },
    { timeMs: 128008, label: "Chepohagesseo crime signs 3" },
    { timeMs: 135226, label: "Chepohagesseo crime signs 4" },
  ],
  // You're Under Arrest (Slowed + Reverb) (112 BPM): 「Saekki songarak geon yak」(繰り返しx4)＋「Jwotjana crime signs」(繰り返しx4)
  // ステップ 95, 140, 512, 556, 1104, 1148, 1359, 1404。
  "youre-under-arrest-slowed-reverb": [
    { timeMs: 17009, label: "Saekki songarak geon yaksoge 1" },
    { timeMs: 23036, label: "Jwotjana crime signs 1" },
    { timeMs: 72857, label: "Saekki songarak geon yaksoge 2" },
    { timeMs: 78750, label: "Jwotjana crime signs 2" },
    { timeMs: 152143, label: "Saekki songarak geon yaksoge 3" },
    { timeMs: 158036, label: "Jwotjana crime signs 3" },
    { timeMs: 186295, label: "Saekki songarak geon yaksoge 4" },
    { timeMs: 192321, label: "Jwotjana crime signs 4" },
  ],
  // You're Under Arrest (Sped Up) (190 BPM): 「Saekki songarak geon yak」(繰り返しx4)＋「Jwotjana crime signs」(繰り返しx4)
  // ステップ 96, 140, 512, 556, 1105, 1148, 1360, 1404。
  "youre-under-arrest-sped-up": [
    { timeMs: 10105, label: "Saekki songarak geon yaksoge 1" },
    { timeMs: 13579, label: "Jwotjana crime signs 1" },
    { timeMs: 42947, label: "Saekki songarak geon yaksoge 2" },
    { timeMs: 46421, label: "Jwotjana crime signs 2" },
    { timeMs: 89763, label: "Saekki songarak geon yaksoge 3" },
    { timeMs: 93158, label: "Jwotjana crime signs 3" },
    { timeMs: 109895, label: "Saekki songarak geon yaksoge 4" },
    { timeMs: 113368, label: "Jwotjana crime signs 4" },
  ],
  // You're Under Arrest (Whistle Remix) (138 BPM): 「Crime signs」(繰り返しx8)＋「Don't say a-no-ther word」(繰り返しx4)
  // ステップ 621, 777, 793, 857, 1102。
  "youre-under-arrest-whistle-remix": [
    { timeMs: 70978, label: "Crime signs 3" },
    { timeMs: 87935, label: "Don't say a-no-ther word 1" },
    { timeMs: 89674, label: "Don't say a-no-ther word 2" },
    { timeMs: 96630, label: "Don't say a-no-ther word 3" },
    { timeMs: 123261, label: "Crime signs 4" },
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
