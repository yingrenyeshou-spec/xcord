// スマブラ風 対戦アクションのゲームエンジン。
// 描画から独立した純粋なロジック (固定タイムステップ 120Hz) なので、
// - ローカル対戦 (2P / CPU)
// - オンライン対戦 (同じ stepMatch() をサーバー / クライアントで回す)
// のどちらでもそのまま使える。DOM / Canvas に一切依存しない。
//
// キャラクターは任天堂キャラクター (ユーザー承認済み 2026-11-13)。
// 描画アートはすべてオリジナルの Canvas ベクターアートで、公式素材は使わない。
// キャラクターデータは src/lib/fighterCharacters.ts。
//
// 設計方針:
// - 物理は 120Hz 固定ステップ。実時間は stepMatch() が吸収する。
// - 攻撃は「発生 (startup) → 判定 (active) → 硬直 (recovery)」の 3 段。
// - ダメージ % が高いほど吹っ飛びが大きくなる (本家と同じ考え方)。
// - ストック制。場外に出たら 1 ストック失って復帰する。
// - スマッシュ攻撃はため可能 (押し続けるとため、離すと発射。短く押すと弱攻撃)。
// - シールド・回避 (横回避/その場回避/空中回避)・つかみ・投げ・がけつかまり・
//   ヒットラグ・ベクトル変更 (DI)・飛び道具・反射など、本家の細部を再現する。
//
// スケール (本家準拠の比率で設計):
// - ワールド 1280x720。メイン足場の上面 y=560 が全ステージ共通の基準。
// - ファイターの高さはマリオ 78px 基準 (カービィ 56 〜 DK 96)。メイン足場は
//   約 11 マリオ身長分 (本家の終点は約 16 身長だが、撃墜が起きやすいよう少し狭め)。
// - 横の足場はメインから 130px 上 (フルジャンプ約 195px で届く)、上の足場は
//   250px 上 (二段ジャンプ/上必殺ワザ圏内)。
// - ブラストゾーンはメイン足場の端から横 340px、上 600px、下 560px。
//   旧版は横 210〜230px・下 340px と近すぎて、崖外に出た瞬間に即死していた
//   (落下速度 1250px/s に対し下まで 0.27 秒しかなく、横へ戻る暇がない)。
//   横 300px・下 520px なら 100% 前後でも二段ジャンプ+上必殺ワザで戻れた。
//   本家は台地幅の 3 倍のブラスト幅 (戦場: 台地 160 に対し左右 ±240、
//   上 192、下 -140) だが、固定カメラの 1280px ワールドでは本家通りの
//   3 倍 (左右 ±1400px) にすると撃墜が起きなくなるため、旧値より少し広い
//   中間値 (340/320/560) に留めていた。2026-11-13 の見直しで上だけ 600px に
//   引き上げた (旧 320px ではカービィが地上から 3 回跳ぶだけで死に、
//   上スマッシュも判定が届く前に天井に当たる感覚だったため)。
//   上方向の撃墜力は角度 (angleDeg) で表現する (F9 で vyMult を撤廃。
//   vyMult は旧バルーン時代の二重ブーストの残骸で、本家にない倍率だった)。
//   吹っ飛び速度も本家並みに補正したため (横 0.62→0.9・縦 0.4→0.6)、
//   中央からのスマッシュでも撃墜するようになった。
// - フレームデータはすべて 60fps 換算 (1f = 2 ティック)。発生/判定/硬直の
//   秒数はフレーム数から導く。後隙は recovery に含め、別途の cooldown は
//   再攻撃の誤爆防止 (0.03秒) のみにした。
import {
  CHARACTERS, getCharacter, STEVE_TOOL_DAMAGE, STEVE_TOOL_DAMAGE_LATE, STEVE_GOLD_FRAMES,
  type CharacterId, type CharacterDef, type ProjectileKind, type SpecialBehavior, type HitEffect,
  type SpecialDef,
} from "./fighterCharacters";

export type { CharacterId };

export type Vec2 = { x: number; y: number };

export type StagePlatform = {
  /** 左上の座標とサイズ */ x: number; y: number; w: number; h: number;
  /** true = 上から乗れる足場 (すり抜け)。false = 壁としても機能する */ oneWay: boolean;
  /** 足場の種別 (S-0306-NEW7 / 本家 SmashWiki「Platform」: 4種)。
      hard = 全方向すり抜け不可 (主足場)。semisoft = 下からすり抜けて上がれるが
      上からは降りられない (下入力で降りられない)。soft = 上下ともすり抜け可で
      下入力で降りられる (すり抜け足場)。supersoft = soft と同じ＋メテオの
      ふっとばしで下へすり抜ける (本家は天空界のみ)。未指定時は oneWay から
      決まる (oneWay=true → "soft"、false → "hard")。xcord の現行 9 ステージは
      主足場が全て hard・浮き足場が全て soft のため、明示指定は今のところ不要 */
  kind?: "hard" | "semisoft" | "soft" | "supersoft";
  /** 動く足場 (x/y は振動の中心)。fightTime の純粋関数で動くため決定的。
      描画側は state.platforms (ライブ位置) を読むこと。
      pattern "fountain" は夢の泉の左右足場 (G-STAGE-NEW1: 滞留＋ランダム移動。
      amp = 目標範囲の半分、period = 1区間の秒数)。 */
  move?: { axis: "x" | "y"; amp: number; period: number; phase?: number; pattern?: "fountain" };
};

/** ステージ変形の1フォーム (ポケモンスタジアム2・タウンアンドシティ)。
    基本形は stage.platforms。フォーム切替は fightTime の純粋関数 (決定的)
    のため、オンライン (server.js 移植) でも同じ挙動になる。 */
export type StageTransformForm = {
  /** フォームID (UI表示用。null = 基本形) */
  id: string;
  /** 持続 (秒) */
  dur: number;
  /** このフォームの足場 (主足場を含む全足場。主足場は基本形と同一にすること) */
  platforms: StagePlatform[];
  /** コンベア (PS2 Electric): 主足場の両端を外向きに流す。edge = 両端からの幅 (px)、
      speed = 目標速度 (px/s)。歩行 (410px/s) で逆らえる速度にすること */
  conveyor?: { edge: number; speed: number };
  /** 氷 (PS2 Ice): 地上トラクション倍率 (1 = 通常。氷は 0.3 で滑る) */
  frictionMult?: number;
};

/** ステージ変形 (ポケモンスタジアム2・タウンアンドシティ)。
    基本形 baseDur 秒の後、forms を繰り返し、各サイクルの最後に基本形に戻る
    (1サイクル = forms + 基本形。T&C は Town 30 → 移動 10 → City 30 →
    移動 10 → Town 30 …、PS2 は基本形 60 → 4フォーム各 30 → 基本形 60 …)。 */
export type StageTransform = {
  /** 基本形の持続 (秒) */
  baseDur: number;
  /** 基本形の後に繰り返すフォーム列 */
  forms: StageTransformForm[];
};

export type StageDef = {
  id: string;
  name: string;
  /** ワールド座標の広さ (カメラの基準) */
  width: number;
  height: number;
  platforms: StagePlatform[];
  spawns: [Vec2, Vec2];
  blast: { left: number; right: number; top: number; bottom: number };
  /** 背景の雰囲気 (描画側で使う) */
  theme: "dusk" | "sky" | "ember";
  /** 変形 (PS2・T&C)。なし = 変形しない */
  transform?: StageTransform;
  /** 風 (ドリーランド): period = 周期 (秒)、blowDur = 吹く時間 (秒)。
      向きはサイクルごとに左右交互 (本家はランダム。決定的な交互で近似) */
  wind?: { period: number; blowDur: number };
};

// ステージ寸法ポリシー (2026-11-18 本家照合・改訂。2026-11-22 reach-size-stage で書き直し):
// 本家 (SmashWiki / LVD 13.0.1 / Ruben 集計) の単位 u を xcord へ換算する。
// 幾何 (主足場幅・足場の高さと幅・中心位置) とブラストは全軸均一 5.375 px/u
// (戦場の下足場 24.119u → 130px・上足場 47.189u → 254px が現行値と一致する
// 既存の較正。全 9 ステージで 5.371〜5.379 px/u、丸め ±1px 以内)。
// 換算式: 半幅 = 5.375 × 本家半幅u、上端 = 560 - 5.375 × 本家上端u、
// 下端 = 560 + 5.375 × 本家下端u、主足場幅 = 5.375 × 本家主足場幅u。
// ジャンプ高さだけ 5.83 px/u のため、ジャンプを物差しにすると全ステージ
// 一律 -7.8% の系統差がある (既知の系統差として記録し、即修正しない)。
// 旧記述の軸別アンカー (横 3.375 / 上 5.778 / 下 4.0 px/u、半幅 810px・
// 上端 -480・下端 1120) は改訂前の旧較正で、現行値と一致しないため削除。
// ブラスト全幅は主足場幅の 1.67〜2.07 倍 (全 9 ステージ)。
// 上ブラスト越えの KO は吹っ飛び中のみ (判定は blast 参照箇所)。復帰中の
// クルールが到達点 -477 まで上がっても即死しないため、「全ステージ -480 以下」
// の旧ルールは現行の本家準拠値 (-408〜-488) と両立せず廃止する。
// 変形 (PS2・T&C) と風 (ドリーランド) は fightTime の純粋関数で決定的。
// 酸 (ブリンスタ) は updateAcid で実装済み (地震→上昇→滞留→下降。tickOnce から呼ぶ)。
// ヨッシーストーリーは傾斜主足場＋ランドル雲が 1 軸 sine の move 機構で
// 表現できないため採用せず、夢の泉を harbor に当てた。
export const STAGES: StageDef[] = [
  {
    id: "harbor",
    name: "夢の泉",
    // 本家 Fountain of Dreams: 主足場 154u → 828px。3足場は戦場と同じ配置で、
    // 中央は静止、左右はゆっくり独立にランダムに上下する (G-STAGE-NEW1:
    // 滞留 5秒→3秒で次の高さへ移動。目標は 310/400/470/540/610 で、610 は
    // 主足場上面 560 より下 = 沈み切って立てなくなる。決定的な乱数は matchSeed
    // 由来)。ブラストは本家 192/140/±240u。
    width: 1280,
    height: 720,
    platforms: [
      { x: 226, y: 560, w: 828, h: 160, oneWay: false },
      { x: 321, y: 430, w: 186, h: 18, oneWay: true, move: { axis: "y", amp: 150, period: 8, phase: 0, pattern: "fountain" } },
      { x: 773, y: 430, w: 186, h: 18, oneWay: true, move: { axis: "y", amp: 150, period: 8, phase: -1, pattern: "fountain" } },
      { x: 547, y: 306, w: 186, h: 18, oneWay: true },
      // 夢の泉の柱 (2026-11-22 reach-size-stage P1-9。本家 SmashWiki「Fountain of Dreams」:
      // 主足場の下に固体柱があり壁ジャンプ可・ステージ下の回り込み不可)。主足場
      // (y 560-720) の中央下に続け、y 720-1200 を塞ぐ。幅 200px・中央 x 640 は暫定
      // (LVD 要確認)。oneWay: false のため横から当たれば壁になり、壁ジャンプも可。
      // 描画は drawStage の汎用足場描画で自動 (harbor の固体色)。
      { x: 540, y: 720, w: 200, h: 480, oneWay: false },
    ],
    spawns: [
      { x: 380, y: 480 },
      { x: 900, y: 480 },
    ],
    blast: { left: -650, right: 1930, top: -472, bottom: 1312 },
    theme: "sky",
  },
  {
    id: "skyline",
    name: "タウンアンドシティ",
    // 本家 Town and City: 主足場 165u → 887px。変形ステージ。
    // Town 形 (30秒): 左右の足場は高く (y=306。二段ジャンプが必要な本家通り)、
    // 中央の足場が上下する (10秒周期)。→ 移動 10秒 (主足場のみ。乗っていた
    // ファイターは落下する。本家は乗り手を画面外へ運んで撃墜するが、今回は簡略化)
    // → City 形 (30秒): 2つの足場が横に往復し、中央で出会う (10秒周期・逆位相)。
    // ブラストは本家 195/118/±230u (天井が最も高い)。
    width: 1280,
    height: 720,
    platforms: [
      { x: 197, y: 560, w: 887, h: 160, oneWay: false },
      { x: 321, y: 306, w: 186, h: 18, oneWay: true },
      { x: 773, y: 306, w: 186, h: 18, oneWay: true },
      { x: 547, y: 390, w: 186, h: 18, oneWay: true, move: { axis: "y", amp: 60, period: 10, phase: 0 } },
    ],
    spawns: [
      { x: 430, y: 490 },
      { x: 850, y: 490 },
    ],
    blast: { left: -596, right: 1876, top: -488, bottom: 1194 },
    theme: "sky",
    transform: {
      baseDur: 30,
      forms: [
        {
          id: "transit",
          dur: 10,
          platforms: [
            { x: 197, y: 560, w: 887, h: 160, oneWay: false },
          ],
        },
        {
          id: "city",
          dur: 30,
          platforms: [
            { x: 197, y: 560, w: 887, h: 160, oneWay: false },
            { x: 332, y: 410, w: 186, h: 18, oneWay: true, move: { axis: "x", amp: 120, period: 10, phase: 0 } },
            { x: 762, y: 410, w: 186, h: 18, oneWay: true, move: { axis: "x", amp: 120, period: 10, phase: 5 } },
          ],
        },
        {
          id: "transit",
          dur: 10,
          platforms: [
            { x: 197, y: 560, w: 887, h: 160, oneWay: false },
          ],
        },
      ],
    },
  },
  {
    id: "forge",
    name: "ブリンスタ",
    // 本家 Brinstar: 主足場 116u → 624px (全ステージで最狭)。3足場は戦場と同じ
    // 三角配置。ブラストは本家 185/±190u (全幅が最も狭い。早い撃墜のステージ)。
    // 下端は本家データなし (酸が覆うため到達しにくい。Ruben 表は Depth「-」) ので
    // -140u 相当の 1312 を仮置き (2026-11-22 P2-4: LVD 原典での確認は未了)。
    // 酸は updateAcid で実装済み (G-STAGE 訂正: 旧コメントの「未実装」は陳腐化。
    // 地震 2秒→上昇 4秒→滞留 3秒→下降 4秒→休止のフェーズマシン。tickOnce から呼ぶ)。
    width: 1280,
    height: 720,
    platforms: [
      { x: 328, y: 560, w: 624, h: 160, oneWay: false },
      { x: 321, y: 430, w: 186, h: 18, oneWay: true },
      { x: 773, y: 430, w: 186, h: 18, oneWay: true },
      { x: 547, y: 306, w: 186, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 360, y: 470 },
      { x: 920, y: 470 },
    ],
    blast: { left: -381, right: 1661, top: -434, bottom: 1312 },
    theme: "ember",
  },
  {
    id: "battlefield",
    name: "戦場",
    // 本家 Battlefield: 主足場 160u → 860px。下足場 y=430 (24.119u)、
    // 上足場 y=306 (47.189u)、幅 186px (34.633u)、中心 ±226px (42.106u)。
    // ブラストは本家 192/140/±240u。
    width: 1280,
    height: 720,
    platforms: [
      { x: 210, y: 560, w: 860, h: 160, oneWay: false },
      { x: 321, y: 430, w: 186, h: 18, oneWay: true },
      { x: 773, y: 430, w: 186, h: 18, oneWay: true },
      { x: 547, y: 306, w: 186, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 380, y: 480 },
      { x: 900, y: 480 },
    ],
    blast: { left: -650, right: 1930, top: -472, bottom: 1312 },
    theme: "sky",
  },
  {
    id: "final",
    name: "終点",
    // 本家 Final Destination: 主足場 160u → 860px (戦場と同じ長さ)。
    // 860 化は §12/§13/§21 の KO 境界を再測定する (本ラウンドで実施)。
    // 上ブラスト -408 は本家 180u × 5.375 (足場上 968px) そのもの (2026-11-22 P2-2:
    // 旧コメントの「-480」は 192u 相当で終点の値として誤り)。-270 は本家の値ではなく、
    // §6 のフル復帰 (クルール到達点 minFeet -477) を破壊するため採用しない。
    // ブラストは本家 180/140/±240u。
    width: 1280,
    height: 720,
    platforms: [
      { x: 210, y: 560, w: 860, h: 160, oneWay: false },
    ],
    spawns: [
      { x: 380, y: 480 },
      { x: 900, y: 480 },
    ],
    blast: { left: -650, right: 1930, top: -408, bottom: 1312 },
    theme: "dusk",
  },
  {
    id: "smallbattle",
    name: "小さな戦場",
    // 本家 Small Battlefield: 主足場 160u → 860px (終点と同じ)。
    // 2足場は戦場より内寄せ (中心 ±216px)。ブラストは本家通り終点と同じ
    // 180/140/±240u。
    width: 1280,
    height: 720,
    platforms: [
      { x: 210, y: 560, w: 860, h: 160, oneWay: false },
      { x: 331, y: 430, w: 186, h: 18, oneWay: true },
      { x: 763, y: 430, w: 186, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 440, y: 480 },
      { x: 840, y: 480 },
    ],
    blast: { left: -650, right: 1930, top: -408, bottom: 1312 },
    theme: "sky",
  },
  {
    id: "village",
    name: "すま村",
    // 本家 Smashville: 主足場 139.3u → 749px。動く足場は 1つ (幅 47.676u → 256px、
    // 高さ 28.798u → y=405)、20秒周期で横切る (Smashboards「Stage Stats and Specs」
    // の正弦波・1199F 周期と一致)。本家の振幅 ±628px はコード内コメントの申告値で
    // LVD 原典での独立検証は未了 (2026-11-22 reach-size-stage P1-4)。
    // 振幅 ±450px は意図的な圧縮: 1280 固定視野では ±628px にすると足場が大半
    // 画面外に消えるため。±628px への復元はカメラの横追従 (または視野の拡大) と
    // セットで行うこと (残課題)。ブラストは本家 190/115/±229.5u。
    width: 1280,
    height: 720,
    platforms: [
      { x: 266, y: 560, w: 749, h: 160, oneWay: false },
      { x: 512, y: 405, w: 256, h: 18, oneWay: true, move: { axis: "x", amp: 450, period: 20, phase: 0 } },
    ],
    spawns: [
      { x: 380, y: 480 },
      { x: 900, y: 480 },
    ],
    blast: { left: -594, right: 1874, top: -461, bottom: 1178 },
    theme: "dusk",
  },
  {
    id: "stadium",
    name: "ポケモンスタジアム2",
    // 本家 Pokémon Stadium 2: 主足場 187.55u → 1008px (全ステージで最広)。
    // 基本形 60秒 → 4フォーム各 30秒 → 基本形 60秒 … の変形ステージ。
    // フォームの順番は本家ではサイクルごとにランダムだが、決定的にするため
    // Ground → Ice → Electric → Flying の固定順 (近似)。
    // 基本形の 2足場は y=414 (27.075u)、幅 166px (30.97u)、中心 ±218px (40.65u)。
    // ブラストは本家 180/125/±250u。
    width: 1280,
    height: 720,
    platforms: [
      { x: 136, y: 560, w: 1008, h: 160, oneWay: false },
      { x: 339, y: 414, w: 166, h: 18, oneWay: true },
      { x: 775, y: 414, w: 166, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 400, y: 480 },
      { x: 880, y: 480 },
    ],
    blast: { left: -704, right: 1984, top: -408, bottom: 1232 },
    theme: "ember",
    transform: {
      baseDur: 60,
      forms: [
        {
          id: "ground",
          dur: 30,
          // Ground 形: 右側の土管 (下の長い足場 + 上の短い足場)。
          // 位置・サイズは近似値 (未確認)。左の土の山は描画のみ (192 の領域)。
          platforms: [
            { x: 136, y: 560, w: 1008, h: 160, oneWay: false },
            { x: 642, y: 479, w: 296, h: 18, oneWay: true },
            { x: 723, y: 372, w: 134, h: 18, oneWay: true },
          ],
        },
        {
          id: "ice",
          dur: 30,
          // Ice 形: 足場は基本形と同じ (傾斜は近似で平ら)。地面が滑る
          // (トラクション ×0.3)。本家は「滑りやすく、スキッドが伸びる」。
          platforms: [
            { x: 136, y: 560, w: 1008, h: 160, oneWay: false },
            { x: 339, y: 414, w: 166, h: 18, oneWay: true },
            { x: 775, y: 414, w: 166, h: 18, oneWay: true },
          ],
          frictionMult: 0.3,
        },
        {
          id: "electric",
          dur: 30,
          // Electric 形: 下 1つ (y=447) + 上 1つ (y=327) の積み重ね +
          // 3つ目 (y=414)。本家は 3つ目が左右どちらかのコンベア上か
          // 中央のはるか上に現れる (ランダム。G-STAGE-NEW9)。S-NEW29:
          // 入るたびにシード付きハッシュで決める (updateStageTransform)。
          // 定義値は左 (x=339)。はるか上は x=557・y=210 (暫定値。出典に数値なし)。
          // コンベアは主足場の両端 260px を外向きに 300px/s で流す
          // (歩行 410px/s で逆らえる本家通り)。
          platforms: [
            { x: 136, y: 560, w: 1008, h: 160, oneWay: false },
            { x: 542, y: 447, w: 204, h: 18, oneWay: true },
            { x: 585, y: 327, w: 128, h: 18, oneWay: true },
            { x: 339, y: 414, w: 166, h: 18, oneWay: true },
          ],
          conveyor: { edge: 260, speed: 300 },
        },
        {
          id: "flying",
          dur: 30,
          // Flying 形: 足場なし (終点レイアウト)。上昇気流 (ジャンプが高く・
          // 落下が遅くなる) は本家通りだが、重力まわりの改修が必要なため
          // 今回は未実装 (残課題)。足場なしだけでも distinct。
          platforms: [
            { x: 136, y: 560, w: 1008, h: 160, oneWay: false },
          ],
        },
      ],
    },
  },
  {
    id: "steps",
    name: "ドリーランド",
    // 本家 Dream Land (64): 主足場 154u → 828px。3足場は戦場と同じ三角配置で
    // 静止 (本家は戦場の原型)。ウィスピーウッズの風が 24秒周期で 5秒だけ吹く
    // (向きは人数の多い側へ。同数ならランダム。G-STAGE-NEW2。本家 Tips 通り)。
    // 風は空中 180px/s・
    // 地上 40px/s へ寄せる。最上段の足場にいるファイターは風を受けない
    // (本家 SSB4 仕様)。ブラストは本家 192/140/±250u (横が最も広い)。
    width: 1280,
    height: 720,
    platforms: [
      { x: 226, y: 560, w: 828, h: 160, oneWay: false },
      { x: 321, y: 430, w: 186, h: 18, oneWay: true },
      { x: 773, y: 430, w: 186, h: 18, oneWay: true },
      { x: 547, y: 306, w: 186, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 400, y: 480 },
      { x: 880, y: 480 },
    ],
    blast: { left: -704, right: 1984, top: -472, bottom: 1312 },
    theme: "sky",
    wind: { period: 24, blowDur: 5 },
  },
];

export function getStage(id: string): StageDef {
  return STAGES.find((s) => s.id === id) ?? STAGES[0];
}

export type FighterInput = {
  left: boolean;
  right: boolean;
  /** 押した瞬間だけ true (押しっぱなしは不可)。jumpBuffered で数フレーム保持する。 */
  jump: boolean;
  /** 押した瞬間だけ true */
  attack: boolean;
  /** 押している間 true (下入力 = 踏みつけ / 急降下・しゃがみ)。旧コメントの
      「押した瞬間だけ」は誤りで、送信側は held レベル (FighterGame.tsx:8821)。
      エンジン側のしゃがみ蓄積 (:7492)・はじき判定 (:7317) も held 前提 */
  down: boolean;
  /** 押している間シールド */
  shield: boolean;
  /** 上方向 (上スマッシュ・上必殺・上投げ用)。省略可 */
  up?: boolean;
  /** 必殺ワザ (Bボタン)。省略可 */
  special?: boolean;
  /** つかみ (Zボタン)。省略可 */
  grab?: boolean;
  /** アピール (アピールボタン)。省略可 */
  taunt?: boolean;
  /** アピールの方向 (S-2106-18)。up = 上アピール、side = 横アピール、down = 下アピール。
      未指定 (ネット経由のリモート入力など) は side 扱い (従来通り)。ネット送信には
      含めない (fighterNet.ts のビットパックは 10bit のまま)。ローカル完結。 */
  tauntDir?: "up" | "side" | "down";
  /** ゲームパッド左スティックの上下傾き (-1 = 上いっぱい、+1 = 下いっぱい)。
      ファルコンパンチ空中版の縦ブースト量 (0.25〜0.65) に使う。未指定
      (キーボード) はフル傾き 1.0 として扱う。オンラインはビットパックで
      落ちるためリモート側はフル傾きになる (既知の制限) */
  stickY?: number;
};

export const EMPTY_INPUT: FighterInput = {
  left: false, right: false, jump: false, attack: false, down: false, shield: false,
  up: false, special: false, grab: false, taunt: false,
};

export type AttackKind =
  | "jab" | "dash" | "air" | "special"
  | "fsmash" | "usmash" | "dsmash" | "ftilt" | "utilt" | "dtilt"
  | "nair" | "fair" | "bair" | "uair" | "dair"
  | "neutralB" | "sideB" | "upB" | "downB"
  // カズヤの斜め上強・しゃがみ攻撃 (本家 §14-9 / UFD)。
  // uftilt = 斜め上強 (4 段)、crouchJab = しゃがみジャブ、
  // crouchSpinKick = しゃがみスピンキック (しゃがみ下後ろ)、
  // crouchDftilt = トゥームストーンクラッシャー (しゃがみ下前)、
  // dftilt = ツナミキック (斜め下強。C-NEW-23。再押しで 2 段目)。
  | "uftilt" | "crouchJab" | "crouchSpinKick" | "crouchDftilt" | "dftilt"
  // カズヤのコマンド入力ワザ (本家 §14-9)。ATTACKS に定義を持ち、攻撃開始時に
  // 入力履歴 (cmdHistory) から検出して出す。ボタン版の通常ワザも残る (二段構え)。
  | "wgf" | "ewgf" | "dragonUppercut" | "demonGodFist" | "gatesOfHell" | "rageDrive"
  // K-NEW-2 スピニングデーモン→レフトフック (623B。しゃがみダッシュ中 B)。
  // K-NEW-3 ダブルダッシュアタック (66A。ダッシュ入力から 2 回目のダッシュ攻撃)。
  | "spinningDemon" | "doubleDashAttack";

/** 多段ヒットの 1 段 (本家 §14-2)。startupF / activeF は攻撃開始からの絶対フレーム。
    baseKb / growthKb / lift / spike / electric / carry は未指定なら技の既定値を使う。 */
export type MultiHit = {
  damage: number; startupF: number; activeF: number;
  baseKb?: number; growthKb?: number; lift?: number;
  spike?: boolean; electric?: boolean; carry?: boolean;
  /** 固定ふっとび (S-RF1。本家 KB 単位。レイジ・陳腐化・しゃがみ軽減・蓄積%は
      乗らず、体重係数だけが掛かる。未指定時は通常ふっとび計算) */
  fixedKb?: number;
  /** 間接・非飛び道具 (S-PR2): パリィ時は防御側 +2F (直接は +11F)。
      スティーブ上スマ全段とマルス上スマの地上すくい 3% のみ true。 */
  indirect?: boolean;
  /** チップ判定 (NEW_CHARS N1): この段の先端ダメージ。未指定なら技の既定値 */
  tip?: number;
  /** セミスパイク (NEW_CHARS N1): 15° の低い角度で飛ぶ。未指定なら技の既定値 */
  semiSpike?: boolean;
  /** この段の判定方向 (138): "back" なら後方に出す (スティーブ下スマの後ろ多段用)。
      "aim" はエイム方向 (上Bのダッシュ方向。フォックス・セフィロス・スティーブ)、
      "center" は体中心 (フォックスため中の火の玉)。未指定時は技の hitDir (既定は前方)。 */
  hitDir?: "front" | "back" | "aim" | "center";
  /** 技別ヒットストゥン補正 (S-HM1。本家 Hitstun 表の値。フレーム単位。
      未指定時は 0。段ごとに指定でき、技の hitstunMod より優先する) */
  hitstunMod?: number;
  /** 段別シールドストゥン倍率 (196Z3 5-2。本家: 技種でシールドストゥンが違う。
      未指定時は技定義の shieldstunMult) */
  shieldstunMult?: number;
  /** 段別シールド削りボーナス (S-SH6 / 本家 Shield damage 表。未指定時は
      技定義の shieldBonus。カズヤ斜め上強 4段目 +2・風神ステップ派生 +2/+4 など) */
  shieldBonus?: number;
  /** 段別吹っ飛び角度 (度。未指定時は技定義の angleDeg。クッパ上スマ〆 55°・
      リンク前スマ 2段目 48°・リンク空下後半 60°・リンク空中回転斬り最終 361°など) */
  angleDeg?: number;
  /** メテオの地上被害者角度 (C-NEW-2): この段がメテオ (spike) で、被害者が
      地上にいるときだけメテオにせずこの角度で吹っ飛ばす (リンク空下クリーン 60°)。
      空中の被害者は従来通りメテオ。未指定時は従来通り (地上もメテオのバウンド) */
  spikeGroundAngleDeg?: number;
  /** Set Weight (NEW17): true の段は体重係数を無視してふっとぶ (本家:
      クロム空N 1段目。体重によらず同じふっとび)。未指定時は従来通り体重係数を掛ける */
  setWeight?: boolean;
  /** 段別ヒットラグ倍率 (未指定時は技定義の hitlagMult)。リンク空中回転斬り
      最終段 2.0 倍 (C-L5) など */
  hitlagMult?: number;
  /** 再押し条件 (C-L9): true の段は、攻撃中に攻撃ボタンを再押ししたときだけ
      出る (リンク前スマ 2段目)。再押しがなければ窓に入った時点で飛ばす */
  requiresPress?: boolean;
  /** 再押し段数 (カズヤ斜め上強・上強 2段目): この段を出すのに必要な再押し回数。
      未指定時は 1 (1 回の再押しで出る)。multiPress (ActiveAttack) と比較する */
  pressStage?: number;
  /** 落下中持続 (K-13。本家 Final Cutter 下降後半): true の段は、窓を過ぎても攻撃者が空中で落下し続けている間は判定が残り、再ヒット間隔ごとに再発火する。ファイナルカッター下降後半 (F50-52) 専用。未指定時は従来通り1回限り。 */
  repeatWhileFalling?: boolean;
  /** 同一ヒット ID (C-NEW-15): 同じ group 名の段は、同じ相手には 2 回当たらない
      (本家: ファイナルカッター上昇 1・2 段目は同一ヒット ID のクリーン/後半バリアントで
      5% のみ。1 段目が当たった相手には 2 段目は当たらない)。未指定時は従来通り各段が当たる。 */
  group?: string;
  /** 先端角度 (C-NEW-20): tip (先端ダメージ) が当たったときだけこの角度で吹っ飛ばす
      (リンク前スマ 1段目 先端 361°。未指定時は技定義の angleDeg)。 */
  angleTip?: number;
  /** 固定ふっとびの後半値 (C-NEW-15 訂正): この段の後半フレーム (fixedKbLateF 以降) では
      fixedKb の代わりにこの値を使う (ファイナルカッター上昇: 前半 FKV 117 → 後半 60)。
      未指定時は段全体で fixedKb。 */
  fixedKbLate?: number;
  /** fixedKbLate が有効になる表示フレーム (C-NEW-15 訂正。F25 以降なら 25)。
      内部比較は mhFrame >= fixedKbLateF - 1 (SYS-1 規約)。 */
  fixedKbLateF?: number;
};

/** 着地ヒット (本家 §14-2): マリオ空下・フォックス空前の着地時に周囲へ与えるダメージ。 */
export type LandingHit = {
  damage: number; baseKb?: number; growthKb?: number; lift?: number; radius?: number;
  angleDeg?: number;
  /** 固定ふっとび (マリオ空下・カービィ空下の着地 2%。本家 FKB 60/40) */
  fixedKb?: number;
  /** 2 段目の着地ヒット (C-2106-NEW14: セフィロス空下の剣 7% F1。
      衝撃波 (damage) と同じティック・同じ相手に当たる)。 */
  second?: { damage: number; baseKb?: number; growthKb?: number; angleDeg?: number };
};

export type AttackDef = {
  kind: AttackKind;
  /** 発生・判定・硬直 (秒)。60fps換算のフレーム数と対応する (秒 = フレーム / 60) */
  startup: number; active: number; recovery: number;
  /** 60fps換算のフレーム数。UI が読むための正規のフレームデータ */
  startupF: number; activeF: number; recoveryF: number;
  /** 着地隙 (フレーム)。空中攻撃のみ */
  landingLagF: number;
  /** オートキャンセル窓 [開始F, 終了F] (本家と同じ)。このフレームで着地すると
      着地隙が通常着地 (4F) になる。終了F は Infinity 可 (例: [39, Infinity]) */
  autocancel?: [number, number][];
  /** 電気属性 (ピカチュウの空中攻撃・でんきショック・かみなり)。ヒットラグ 1.5 倍 */
  electric?: boolean;
  /** ヒット火花の属性 (V-SP1)。未指定時は electric なら "electric"、それ以外は無属性 (白) */
  effect?: HitEffect;
  /** ヒットラグ倍率 h (本家 §1: 技ごとの倍率。既定 1.0。カズヤは 0.2〜0.6 倍)。
      未指定の場合はキャラ既定 (CharacterDef.hitlagMult) を使う */
  hitlagMult?: number;
  /** つまずき率 (0..1。本家: 下強などの T% (trip chance)。地上の相手に
      当たると確率で転倒する。マルス下強 35%・サムス下強 40% (本家 Hitbox 表)。
      垂直角度 (70〜110°) の技は本家でも転倒しないため applyHit で角度で弾く。C-N6) */
  tripChance?: number;
  /** 攻撃側だけヒットラグを受けない (カズヤ デビルフィスト。本家 §14-9:
      カズヤはこの技でヒットラグを受けない。シールドラグは受けるため、
      シールド時の攻撃側ヒットラグは通常通り。被弾側のヒットラグも通常通り) */
  noAttackerHitlag?: boolean;
  /** ガード不能 (K-NEW-6。本家: カズヤ弱10段目はシールド不能。シールド中でも
      通り、パリィもできない。AttackDef から attackDefOf でここに写す) */
  unblockable?: boolean;
  /** 技別ヒットストゥン補正 (S-HM1。本家 Hitstun 表の値。フレーム単位。
      未指定時は 0。多段ヒットの段別 hitstunMod があればそちらが優先する。
      弱の連段は JabStageDef.hitstunMod を attackDefOf でここに写す) */
  hitstunMod?: number;
  damage: number; baseKb: number; growthKb: number; lift: number;
  /** 判定の広さ (攻撃者の中心からの前方オフセット, 半径) */
  reach: number; radius: number;
  /** 縦リーチ (足元からの最遠到達 px。上スマ等で指定すると判定が縦長カプセルに
      なる。未指定時は従来の円判定。マルス上スマ 163px (28.0u)。2026-11-22 P0-6。 */
  upReach?: number;
  /** 判定の方向。未指定 = front (前方)。back = 後方、up = 上方、down = 下方、center = 全方位、rise = 上昇スピン (体中心の真上・前方オフセットなし)、aim = エイム方向 (f.aimDirX/Y。セフィロス・フォックス・スティーブの上B)、propeller = 頭上のプロペラ (クルール上B) */
  hitDir?: "front" | "back" | "up" | "down" | "center" | "rise" | "aim" | "propeller";
  /** true = メテオ (相手を真下へ吹っ飛ばす。下空中攻撃など) */
  spike?: boolean;
  /** メテオの吹っ飛び角度 (度。未指定時は従来の 0.25/0.9 比 = 実効約 285.5°)。
      P10 2026-11-24: カズヤ下スマ 277° 用。angleDeg とは別枠にするのは、
      spike 技の angleDeg は非メテオ窓・酸っぱい判定の角度 (56°/80°/361°等)
      を表すものが多く、そのまま使うと上向き・水平に飛んで壊れるため。
      地上の相手へのバウンド (上へ跳ね返る) は従来通りで変わらない。 */
  meteorAngleDeg?: number;
  /** チップ判定 (NEW_CHARS N1、マルスの剣先・ファルコンのニーなど):
      先端ヒット時のダメージ (根元は damage)。距離は攻撃者の中心から
      相手の中心までを判定方向に測る (上・下は垂直、それ以外は水平)。 */
  tip?: number;
  /** 先端とみなす距離範囲 (px)。未指定時は reach + radius*0.5 から無限遠 */
  tipFrom?: number;
  tipTo?: number;
  /** ゾーン距離 (tip/root 判定) の測定軸。未指定時は hitDir に従う (上・下は
      垂直、それ以外は水平)。ヨッシー下強のみ "x": hitDir "down" は判定円の
      配置 (前方・足元) のためだが、尻尾の近/中/遠の分割は水平方向のため。
      未指定のままでは zoneDist が垂直距離になり、同じ高さの相手は常に
      根元 5% になって中間 4.5%/先端 4% が到達不能だった (0506 NEW14 修正)。 */
  zoneAxis?: "x" | "y";
  /** 先端判定が有効なフレーム区間 [開始F, 終了F]。未指定時は発生全体 */
  tipFrames?: [number, number];
  /** 先端ヒットの KB (未指定時は技全体の baseKb/growthKb を使う。マルスの
      チップ倍率 (tipperKbMult) よりこちらが優先される。本家は先端と根元で
      BKB/KBG が違う技がある (マリオ下強: 先端 268/2.12・根元 259/2.72)) */
  tipBaseKb?: number;
  tipGrowthKb?: number;
  /** 根元ダメージ (NEW18 3ゾーン): tip があり rootDamage もある技は、
      先端 (tipFrom〜)・中間 (rootFrom〜tipFrom)・根元 (〜rootFrom) の
      3ゾーンに分かれる。rootFrom 未指定時は tipFrom と同じ (非先端は全て根元)。
      根元の KB 未指定時は技全体の baseKb/growthKb を使う。R.O.B. 横強・前スマ用 */
  rootDamage?: number;
  rootBaseKb?: number;
  rootGrowthKb?: number;
  rootFrom?: number;
  /** 角度付き横強 (P-1。本家: 横強は斜め入力で角度が付き、ダメージ・KB が変わる)。
      未指定の角度は技全体の damage/baseKb/growthKb を使う。先端は angleTip
      (未指定時は tip)。ピカチュウ: 上 10%・下 8%。ファルコン: 角度付き 9%・先端 10% */
  angleUpDamage?: number;
  angleDownDamage?: number;
  angleUpBaseKb?: number;
  angleUpGrowthKb?: number;
  angleDownBaseKb?: number;
  angleDownGrowthKb?: number;
  angleTip?: number;
  angleTipBaseKb?: number;
  angleTipGrowthKb?: number;
  /** 技の持続中にダメージが段階的に減る (本家: ファルコンキック・サムス空N 等)。
      最後に当てはまる段を採用する */ 
  damageFalloff?: { damage: number; fromF: number }[];
  /** 先端 (tip) の時間減衰 (C-2106-NEW10: セフィロス空前の後半の先端 8%。
      damageFalloff と同じく最後に当てはまる段を採用する。KB も変えられる)。 */
  tipFalloff?: { damage: number; fromF: number; baseKb?: number; growthKb?: number }[];
  /** 遅れ KB (0506 NEW10: サムス空後。非先端ヒットの後半だけ KB が弱い。
      最後に当てはまる段を採用する。damageFalloff と同じ規則) */
  kbFalloff?: { baseKb: number; growthKb: number; fromF: number }[];
  /** 後ろ判定の遅れ KB (0506 NEW10: サムス空Nの後ろ遅れ。後ろ判定のとき
      だけ、指定フレーム以降はこちらの KB を使う。最後に当てはまる段を採用) */
  backKbFalloff?: { baseKb: number; growthKb: number; fromF: number }[];
  /** 吹っ飛び角度の時間減衰 (0506 NEW12: ヨッシー横強 クリーン 88°・遅れ 85°。
      最後に当てはまる段を採用する。damageFalloff と同じ規則) */
  angleFalloff?: { angleDeg: number; fromF: number }[];
  /** メテオが何フレーム目だけ出るか [開始F, 終了F]。範囲外は通常判定
      (本家: マルス空下 F11 のみ・ヨッシー空前 F16–17 など) */
  meteorFrames?: [number, number];
  /** そのフレーム区間のダメージ (未指定時は tip ?? damage) */
  meteorDamage?: number;
  /** メテオ区間の KB (未指定時は baseKb/growthKb を使う)。本家はメテオと
      通常で BKB/KBG が違う技がある (DK 空前: メテオ 170/6.42・通常 102/5.78) */
  meteorBaseKb?: number;
  meteorGrowthKb?: number;
  /** セミスパイク (本家: ファルコンのニー・下強。15° の低い角度で飛ぶ) */
  semiSpike?: boolean;
  /** Set Weight (NEW17): true の技は体重係数を無視してふっとぶ (本家:
      クロム空N 1段目)。未指定時は従来通り体重係数を掛ける */
  setWeight?: boolean;
  /** シールド削りボーナス (NEW_CHARS N9。シールド値への加算分。
      シールドブレイカー 25+25×charge / スーパーミサイル 15 (近似値（未確認）)) */
  shieldBonus?: number;
  /** 攻撃終了直後の再攻撃までの猶予 (秒)。本家の後隙は recovery に含めるため
      ここは再攻撃の誤爆防止 (0.03秒) のみ */
  /** 吹っ飛び角度の上書き (度。0 = 水平、90 = 真上。361 = 桜井角度。
      attackDefOf で技ごとに設定する。未指定時は角度なしの既定 33.7° + lift) */
  angleDeg?: number;
  /** 根元の吹っ飛び角度 (度。ドルフィンスラッシュ C-M10・196Z3 §51。
      先端は angleDeg (361°)、根元はこの角度 (76°)。未指定時は先端と同じ) */
  rootAngleDeg?: number;
  /** シールドストゥン倍率 (196Z3 5-2。本家: 技のシールドストゥンは
      floor(0.8×d×t×m×p+2)。m は技別倍率 (マリオ DA 1.875 等)。
      t (技種)・p (飛び道具) はエンジン側で決める。未指定時は 1.0) */
  shieldstunMult?: number;
  /** 間接・非飛び道具のヒット (S-PR2b): パリィ時は防御側 +2F (直接は +11F)。
      SpecialDef / MoveDef から伝播させる */
  indirect?: boolean;
  /** 直接飛び道具としての近接ヒット (C-F1・S-DP1): フォックスイリュージョンの
      残像 (反射不能の飛び道具)。SpecialDef から伝播させる。汎用ヒット経路で
      applyHit の fromProjectile / directProjectile へ渡す */
  directProjectile?: boolean;
  /** 固定ふっとび (S-RF1。本家 KB 単位。レイジ・陳腐化・しゃがみ軽減・蓄積%は
      乗らず、体重係数だけが掛かる。未指定時は通常ふっとび計算) */
  fixedKb?: number;
  /** 運び (S-1124-NEW1: 単発 367° 段のオートリンク運び。リトル・マック空N)。
      true なら単発 (zone) 経路で applyHit に carry を渡し、相手を攻撃者に
      吸着させて運ぶ。未指定時は運ばない (他技の挙動は変わらない) */
  carry?: boolean;
  /** 反射判定の窓 [開始秒, 終了秒] (C-MA3)。未指定時は技の判定窓
      (startup〜startup+active)。ケープ F9-20 など */
  reflectWindow?: [number, number];
  /** 反射倍率 (C-MA4。SmashWiki「Reflection」)。未指定時は汎用
      (ダメージ 1.5・速度 横 1.3/縦 0.5・寿命 min 2.5 秒) */
  reflectDmgMult?: number;
  reflectSpeedMult?: number;
  reflectLifeMult?: number;
  /** 反射可能な上限ダメージ % (C-MA4)。未指定時は上限なし */
  reflectMaxDmg?: number;
  /** カウンターの反撃倍率 (本家: クルール ガットチェック 1.5倍・マルス カウンター
      1.2倍。SpecialDef から伝播。未指定時は 1.2) */
  counterMult?: number;
  /** 下スマッシュの後ろ判定 (C-MA9): 後ろのダメージ・発生フレーム・角度。
      未指定時は前と同じ (後ろ判定は active 窓内のみ)。
      backFrame/backFrames の値は zoneFrame [実F-1, 実F-1] (bf = floor((atk.t+1e-9)*60)
      と比較する。実F [Fa,Fb] → [Fa-1,Fb-1]。2026-11-19 backFrames 修正) */
  backDamage?: number;
  backFrame?: number;
  backAngleDeg?: number;
  /** 下スマッシュの後ろ判定の KB (未指定時は前と同じ baseKb/growthKb/fixedKb)。
      前と後ろで BKB/KBG が違う技がある (ガノン下スマ: 前 固定 90/95・後ろ 345/5.20、
      ヨッシー下スマ: 前 12%・後ろ 10% で KB が違う) */
  backBaseKb?: number;
  backGrowthKb?: number;
  backFixedKb?: number;
  /** 下スマッシュの後ろ判定の窓 [開始, 終了] (138。MOVE_ASSIGN P0-10)。
      値は zoneFrame (実F [Fa,Fb] → [Fa-1,Fb-1])。backFrame は単発 1F しか表せず、
      ファルコン後ろ F29-30・マルス後ろ F21-23・サムス後ろ F17-18・リンク後ろ
      F24-25・ガノン後ろ F35-38 を表せないため追加。指定時は backFrame より
      こちらが優先される。単発 backFrame (実F F) は [F-1,F-1] に変換すること。 */
  backFrames?: [number, number];
  /** 下スマッシュの後ろ判定のチップ (先端) ダメージ (138。マルス後ろは近接 12% /
      先端 17%)。未指定時は後ろも技の tip (前方チップ) を使う。 */
  backTip?: number;
  cooldown: number;
  /** 溜め中の移動速度の倍率 */
  moveScale: number;
  /** 多段ヒット (本家 §14-2): 1 段ごとに決まったフレームでダメージを刻む。
      hits がある技は単発判定を使わず、この配列でヒット検出する。 */
  hits?: MultiHit[];
  /** 着地ヒット (本家 §14-2): 攻撃中に着地したときに周囲へ与えるダメージ。 */
  landingHit?: LandingHit;
  /** 飛び道具の種類 (NEW_CHARS: ホーミングミサイル / ボム / タマゴ投げ など)。
      必殺ワザの SpecialDef から伝播させる。 */
  projectile?: ProjectileKind;
};

/** フレーム数 (60fps) から攻撃定義を作る。1f = 2 ティック (120Hz)。 */
function mkDef(
  kind: AttackKind,
  startupF: number, activeF: number, recoveryF: number,
  o: {
    damage: number; baseKb: number; growthKb: number; lift: number;
    reach: number; radius: number; moveScale: number; landingLagF?: number; cooldown?: number;
    hitDir?: "front" | "back" | "up" | "down" | "center"; spike?: boolean;
    autocancel?: [number, number][]; electric?: boolean;
    hitlagMult?: number; hitstunMod?: number; angleDeg?: number;
    hits?: MultiHit[]; reflectWindow?: [number, number];
    shieldBonus?: number;
  },
): AttackDef {
  return {
    kind,
    startup: startupF / 60, active: activeF / 60, recovery: recoveryF / 60,
    startupF, activeF, recoveryF,
    landingLagF: o.landingLagF ?? 0,
    autocancel: o.autocancel, electric: o.electric,
    hitlagMult: o.hitlagMult, hitstunMod: o.hitstunMod, angleDeg: o.angleDeg,
    hits: o.hits, reflectWindow: o.reflectWindow,
    shieldBonus: o.shieldBonus,
    damage: o.damage, baseKb: o.baseKb, growthKb: o.growthKb, lift: o.lift,
    reach: o.reach, radius: o.radius,
    hitDir: o.hitDir, spike: o.spike,
    cooldown: o.cooldown ?? 0.03,
    moveScale: o.moveScale,
  };
}

export const ATTACKS: Record<AttackKind, AttackDef> = {
  // 弱攻撃: 発生 3f。ジャブは連打できる軽いワザ
  jab: mkDef("jab", 3, 3, 9, { damage: 7, baseKb: 190, growthKb: 2.4, lift: 130, reach: 34, radius: 30, moveScale: 0 }),
  // ダッシュ攻撃: 発生 7f、後隙 18f
  dash: mkDef("dash", 7, 5, 18, { damage: 11, baseKb: 260, growthKb: 3.1, lift: 160, reach: 46, radius: 34, moveScale: 0.55 }),
  // 空中弱攻撃 (汎用): 発生 5f、着地隙 8f
  air: mkDef("air", 5, 6, 10, { damage: 9, baseKb: 210, growthKb: 2.8, lift: 90, reach: 26, radius: 36, landingLagF: 8, moveScale: 0.9 }),
  // 汎用スマッシュ (旧 special 種別。実質未使用だが念のため本家並みの後隙を付ける)
  special: mkDef("special", 16, 4, 30, { damage: 17, baseKb: 350, growthKb: 3.8, lift: 210, reach: 52, radius: 52, moveScale: 0.35 }),
  // スマッシュ攻撃: 発生 14/11/9f、後隙 30/28/26f。空振りは確実に反撃される
  fsmash: mkDef("fsmash", 14, 4, 30, { damage: 15, baseKb: 350, growthKb: 4.3, lift: 200, reach: 48, radius: 36, moveScale: 0 }),
  // 上スマッシュは縦吹っ飛び 2.5 倍 (上ブラストを引き上げても中央から 150〜170% で撃墜するため)。
  // 判定半径 46 は頭上中心のワイドな当たり判定で、背の低い相手 (カービィ) にも隣接で当たる。
  usmash: mkDef("usmash", 11, 5, 28, { damage: 14, baseKb: 340, growthKb: 4.3, lift: 280, reach: 30, radius: 46, moveScale: 0 }), // F9: vyMult 撤廃 (角度で表現する)。各キャラの上スマ撃墜%は要プローブ検証
  dsmash: mkDef("dsmash", 9, 4, 26, { damage: 13, baseKb: 330, growthKb: 4.2, lift: 180, reach: 44, radius: 38, moveScale: 0 }),
  // 強攻撃 (チルト): 発生 5-6f、後隙 12-13f。上強は上方向、下強は下方向の判定。
  ftilt: mkDef("ftilt", 6, 3, 13, { damage: 8, baseKb: 220, growthKb: 2.6, lift: 120, reach: 42, radius: 32, moveScale: 0.2 }),
  utilt: mkDef("utilt", 6, 4, 13, { damage: 8, baseKb: 220, growthKb: 2.6, lift: 200, reach: 30, radius: 38, moveScale: 0.2, hitDir: "up" }),
  dtilt: mkDef("dtilt", 5, 3, 12, { damage: 7, baseKb: 200, growthKb: 2.4, lift: 100, reach: 40, radius: 30, moveScale: 0.2, hitDir: "down" }),
  // カズヤの斜め上強・しゃがみ攻撃 (本家 §14-9 / UFD)。基本定義 (カズヤの
  // moves で上書きする)。uftilt の総Fは 4段目まで出したときの 100F。
  // 1段目のみ 42F、2段目 64F、3段目 81F は totalOverride で切り替える。
  uftilt: mkDef("uftilt", 14, 57, 30, { damage: 10.5, baseKb: 526, growthKb: 4.06, lift: 120, reach: 46, radius: 34, moveScale: 0.2 }),
  // しゃがみジャブ: 5%、発生 7F、総 26F。しゃがみ 6F 以上が条件 (進行側)。
  crouchJab: mkDef("crouchJab", 7, 3, 16, { damage: 5, baseKb: 225, growthKb: 0.32, lift: 100, reach: 40, radius: 30, moveScale: 0 }),
  // しゃがみスピンキック: 11%、発生 11F、総 35F。しゃがみ下後ろ + A。
  crouchSpinKick: mkDef("crouchSpinKick", 11, 6, 18, { damage: 11, baseKb: 427, growthKb: 0.49, lift: 100, reach: 44, radius: 32, moveScale: 0 }),
  // トゥームストーンクラッシャー: 16.5%、発生 14F、総 50F。しゃがみ下前 + A。
  // 前進する (moveScale 0.2 は横強と同じ値で置く。推測)。
  crouchDftilt: mkDef("crouchDftilt", 14, 3, 33, { damage: 16.5, baseKb: 436, growthKb: 4.48, lift: 140, reach: 48, radius: 34, moveScale: 0.2 }),
  // ツナミキック (C-NEW-23): カズヤ斜め下強。1段目 7.0% F10-11・総 36F、再押しで
  // 2段目 10.5% F39-41・総 54F (UFD・Dragdown)。1段目 fixedKb 61・90°、2段目
  // BKB 78/KBG 67・50° → 比率法 480/3.0。脚無敵 F8-11/F26-28 は部分無敵のため
  // エンジンでは再現しない (本家通り、脚だけの無敵は表現できない)。総Fは 2段目ありの
  // 54F (1段目のみは totalOverride で 36F に切る)。2段目の F39-41 は UFD の
  // 「2段目開始から 13-15F」を絶対フレームに直したもの (開始 F26 + 13 = F39)。
  dftilt: mkDef("dftilt", 10, 32, 12, { damage: 10.5, baseKb: 480, growthKb: 3.0, angleDeg: 50, lift: 120, reach: 46, radius: 34, moveScale: 0.2, hits: [{ damage: 7.0, startupF: 10, activeF: 2, fixedKb: 61, angleDeg: 90 }, { damage: 10.5, startupF: 39, activeF: 3, baseKb: 480, growthKb: 3.0, angleDeg: 50, requiresPress: true, pressStage: 1 }] }),
  // 空中攻撃: 発生 6-12f + 着地隙 (本家と同じく空中攻撃は着地で隙をさらす)。
  // それぞれ判定の方向が違う: 空中ニュートラルは全方位 (セックスキックで判定が長く残る)、
  // 前空中は前方、後ろ空中は後方、上空中は上方、下空中は下方。
  nair: mkDef("nair", 6, 10, 10, { damage: 9, baseKb: 210, growthKb: 2.8, lift: 90, reach: 0, radius: 40, landingLagF: 8, moveScale: 0.9, hitDir: "center" }),
  fair: mkDef("fair", 9, 4, 14, { damage: 11, baseKb: 250, growthKb: 3.0, lift: 120, reach: 40, radius: 34, landingLagF: 11, moveScale: 0.9, hitDir: "front" }),
  bair: mkDef("bair", 9, 4, 14, { damage: 11, baseKb: 260, growthKb: 3.0, lift: 110, reach: 40, radius: 34, landingLagF: 11, moveScale: 0.9, hitDir: "back" }),
  uair: mkDef("uair", 7, 5, 12, { damage: 10, baseKb: 230, growthKb: 2.8, lift: 200, reach: 28, radius: 38, landingLagF: 9, moveScale: 0.9, hitDir: "up" }),
  dair: mkDef("dair", 12, 5, 16, { damage: 11, baseKb: 240, growthKb: 3.0, lift: 60, reach: 28, radius: 38, landingLagF: 14, moveScale: 0.9, hitDir: "down" }),
  // 必殺ワザの既定値 (実際はキャラの SpecialDef から組み立てる)
  neutralB: mkDef("neutralB", 12, 5, 22, { damage: 8, baseKb: 220, growthKb: 2.4, lift: 100, reach: 36, radius: 36, moveScale: 0.35 }),
  sideB: mkDef("sideB", 10, 6, 24, { damage: 9, baseKb: 240, growthKb: 2.6, lift: 120, reach: 40, radius: 38, moveScale: 0.35 }),
  upB: mkDef("upB", 6, 18, 24, { damage: 12, baseKb: 300, growthKb: 3.4, lift: 300, reach: 30, radius: 44, landingLagF: 15, moveScale: 0.2 }),
  downB: mkDef("downB", 10, 7, 24, { damage: 10, baseKb: 260, growthKb: 2.8, lift: 140, reach: 34, radius: 44, moveScale: 0.3 }),
  // カズヤのコマンド入力ワザ (本家 §14-9)。ボタン版の通常ワザも残る (二段構え)。
  // 風神拳: 13.5%、発生 8F、総 35F。クロウチダッシュから A タップ。地上 BKB 102/KBG 88/角度 88°→比率法 629/5.15 (Dragdown 2026-11-18。196Z3 追加1。旧 320/3.6 @80° は 0% で 89% 弱かった)。
  // S-SH6: 風神拳のシールド削りは +4 (本家 Shield damage 表)。
  wgf: mkDef("wgf", 8, 4, 23, { damage: 13.5, baseKb: 629, growthKb: 5.15, lift: 240, reach: 40, radius: 38, moveScale: 0.3, angleDeg: 88, shieldBonus: 4, hitstunMod: 15 }), // P6 2026-11-24: ヒットストゥン +15 (本家 SmashWiki「Hitstun」表: 地上 +15/空中 +13。単一値のため地上の +15 を採用)
  // 電光風神拳: 14.5%、発生 8F、総 35F、電気属性。↘ と A の同時押し (3F 窓)。
  // ヒットストゥン補正 +19 (P7 2026-11-24。本家 SmashWiki「Hitstun」表:
  // 地上 +19/空中 +14。旧 +16 のコメントは UFD にヒットストゥン表はなく誤り。
  // 本家は 0% で最風→最風が繋がる。ヒットラグ ~9F を含むため +10 では足りず +19)。
  // 196C。地上 BKB 102/KBG 5/角度 88°→比率法 550/0.31 (Dragdown 2026-11-18。196Z3 追加1。旧 340/3.8 @80° は 0% で 89% 弱かった)。
  // S-SH6: 最風のシールド削りは +5 (本家 Shield damage 表)。
  ewgf: mkDef("ewgf", 8, 4, 23, { damage: 14.5, baseKb: 550, growthKb: 0.31, lift: 260, reach: 40, radius: 38, moveScale: 0.3, electric: true, hitstunMod: 19, angleDeg: 88, shieldBonus: 5 }),
  // スピニングデーモン→レフトフック (K-NEW-2。UFD: 623B。1段目 7.0% F10-11・
  // 2段目 (レフトフック) 14.5% F34-35・総 66F。F4-9 無敵)。BKB/KBG は UFD に
  // 記載なしのため比率法で推定（未確認）。1段目は相手を留めるため小ふっとび
  // (baseKb 120。2段目の F34 に届くよう多段ヒットの持ちと同じ値)。
  spinningDemon: mkDef("spinningDemon", 10, 26, 30, {
    damage: 14.5, baseKb: 432, growthKb: 4.87, lift: 200, reach: 44, radius: 40,
    moveScale: 0.3, angleDeg: 45,
    // S-SH6: スピニングデーモン→レフトフックのシールド削りは 1 段目 +2・
    // 2 段目 +4 (本家 Shield damage 表)。
    hits: [
      { damage: 7, startupF: 10, activeF: 3, baseKb: 120, growthKb: 1.2, angleDeg: 80, shieldBonus: 2 },
      { damage: 14.5, startupF: 34, activeF: 3, baseKb: 432, growthKb: 4.87, angleDeg: 45, shieldBonus: 4 },
    ],
  }),
  // ダブルダッシュアタック (K-NEW-3。UFD: 66A・18.0%・発生 13F・総 40F・
  // F7-17 で飛び道具を反射。ダッシュ入力の 2 回目から出るダッシュ攻撃の上位版)。
  // BKB/KBG は UFD に記載なしのため比率法で推定（未確認）。
  // S-SH6: ダブルダッシュアタック (レフトスプリッツキック) のシールド削りは
  // +3 (本家 Shield damage 表の「Left Splits Kick」)。
  doubleDashAttack: mkDef("doubleDashAttack", 13, 3, 24, { damage: 18, baseKb: 432, growthKb: 5.67, lift: 140, reach: 48, radius: 34, moveScale: 0.55, angleDeg: 45, reflectWindow: [7 / 60, 17 / 60], shieldBonus: 3 }),
  // 龍の昇り蹴り (雷神拳): 22/18/16/14% (判定のタイミングで変わる)、発生 5F+15F、総 47F。
  // クロウチダッシュから A 長押し。ダメージは進行側でフレームから決める (def は早い段の 22%)。
  // 最速段 BKB 80/KBG 65/角度 60°→比率法 490/5.89 (Dragdown 2026-11-18。196Z3 追加1。旧 380/4.0 は 0% で 79% 弱かった)。
  // S-SH6: 雷神拳 (ドラゴンアッパーカット) のシールド削りは +5 (本家 Shield damage 表)。
  dragonUppercut: mkDef("dragonUppercut", 20, 5, 22, { damage: 22, baseKb: 490, growthKb: 5.89, lift: 320, reach: 40, radius: 40, moveScale: 0.3, angleDeg: 60, shieldBonus: 5 }),
  // 魔神拳: 12%、発生 13F、総 40F、電気属性。しゃがみからの起き上がり攻撃。地上 BKB 60/KBG 50/角度 361°→比率法 369/2.64 (Dragdown 2026-11-18。196Z3 追加1。旧 280/3.2 は 0% で 76% 弱かった)。
  // S-SH6: 魔神拳のシールド削りは +5 (本家 Shield damage 表)。
  demonGodFist: mkDef("demonGodFist", 13, 2, 25, { damage: 12, baseKb: 369, growthKb: 2.64, lift: 200, reach: 40, radius: 38, moveScale: 0.3, electric: true, angleDeg: 361, shieldBonus: 5 }),
  // 地獄門: 10% + 13% + 1% = 24%、発生 7F、総 36F。↘↓↘ + つかみのコマンドつかみ。
  // ダメージは進行側で段階的に与える (def は合計の 24%)。
  // def の KB は〆の 1% 投げの値: BKB 65/KBG 150/角度 165°→比率法 491/1.70 (Dragdown 2026-11-18。196Z3 追加1。旧 320/3.6 は 0% で 65% 弱かった。投げの速度は throwHit が def の KB から計算する。kbDamage は投げ時点の蓄積% + 1 を使うため、24% 分の蓄積は被害者の damage に既に入っている)。
  gatesOfHell: mkDef("gatesOfHell", 7, 10, 19, { damage: 24, baseKb: 491, growthKb: 1.70, lift: 200, reach: 44, radius: 40, moveScale: 0.3, angleDeg: 165 }),
  // レイジドライブ: 通常版 投げ 13% / 周囲 11.5%、発生 14F、総 57F。
  // コマンド入力版 (→↓↘ + A) は投げ 16% / 周囲 13%、発生 10F / 総 54F
  // (attackDefOf で切り替える。K-RD-NEW-1: 旧 14.3/12.6% は UFD の外れ値)。
  // 通常投げ 13% BKB 67/KBG 95/角度 60°→比率法 449/5.38 (Dragdown 2026-11-18。196Z3 追加1。旧 360/4.0 は 0% で 80% 弱かった。コマンド投げ 16% は BKB 55/KBG 95→385/6.46)。
  rageDrive: mkDef("rageDrive", 14, 4, 39, { damage: 13, baseKb: 449, growthKb: 5.38, lift: 260, reach: 44, radius: 42, moveScale: 0.3, angleDeg: 60 }),
};

/** 進行中の攻撃 (1 フレーム単位で進む)。 */
export type ActiveAttack = {
  kind: AttackKind;
  t: number;
  hits: boolean;
  /** 命中率の数え済み (tempo P0-3)。多段チック・ダークダイブ等の
      ヒットを attacksHit に 1 技 1 回だけ数えるためのフラグ。
      hits は〆の発火判定に使うため別フラグで管理する。 */
  hitCounted?: boolean;
  /** 飛び道具・衝撃波などを既に出したか */
  spawned?: boolean;
  /** 陳腐化を記録したフレーム (同じ tick 内の複数ヒットでは 1 回だけ記録) */
  stalePushFrame?: number;
  /** この攻撃使用の陳腐化倍率 (同じ tick 内の複数ヒットで共有) */
  staleMult?: number;
  /** この攻撃使用の陳腐化 KB 倍率 */
  staleKb?: number;
  /** staleMult/staleKb を計算したフレーム (state.frame)。tick が変われば再計算する */
  staleFrame?: number;
  /** 多段ヒットの最終ヒット時刻 */
  lastHitAt?: number;
  /** スマッシュ / ためパンチのチャージ量 (0..1) */
  charge?: number;
  /** ショートホップ空中攻撃のダメージ倍率 (本家と同じく 0.85) */
  dmgScale?: number;
  /** 必殺ワザの振る舞い */
  behavior?: SpecialBehavior;
  /** 攻撃開始時に地上にいたか (上Bの地上版/空中版の区別に使う) */
  grounded?: boolean;
  /** S-NEW17: ランキャンセルのチルトは走りの勢いを保つ。攻撃開始時の
      vx=0 (10667) をスキップする (減衰はトラクション任せ)。ダッシュ攻撃は
      10667 の対象外のため不要。(S-1106-NEW14: ピボットは本家 Ultimate では
      削除されたため、ランキャンセルのみが keepMomentum を使う。) */
  keepMomentum?: boolean;
  /** 角度付き横強 (P-1。本家: 斜め上/斜め下+攻撃は横強になり、上下の角度が付く)。攻撃開始時の上下入力。1 = 上、-1 = 下、0 = 無角度。ftilt 以外では使わない */
  tiltAngle?: -1 | 0 | 1;
  /** ジョルトブローの遅延フレーム (NEW6): B を押し続けた分だけパンチが遅れる (最大 17F) */
  joltDelayF?: number;
  /** スマッシュの角度 (NEW4): 解放時の上下入力。1 = 上、-1 = 下、0 = 正面。リトル・マック横スマの下角度用 */
  smashAngle?: -1 | 0 | 1;
  /** R.O.B. 空後の前方推進を出したか (NEW20。実F19 に 1 回だけ加速する) */
  bairBoostDone?: boolean;
  /** 段移行したティックのヒット抑止 (NEW3。弱の連段で段が進んだティックは、
      判定側の def が遷移前の段のままのため旧段が再発火するのを防ぐ。
      進行ブロック冒頭で毎ティック消す) */
  skipHitThisTick?: boolean;
  /** そらをとぶ: 済ませたジップの回数 */
  zips?: number;
  /** そらをとぶ: 2 回目のジップの時刻 */
  zipAt?: number;
  /** 旋回要塞: B 連打でためた追加上昇 (秒) */
  boost?: number;
  /** ダークダイブ: 運んでいる相手の id (非推奨。commandGrab に移行した) */
  diveVictim?: number;
  /** 多段ヒット (本家 §14-2): 次に出す段の添字。未指定 = 0。 */
  hitIdx?: number;
  /** リンク前スマ 2段目 (C-L9): 再押しで 2段目へ移行したか */
  stage2Pressed?: boolean;
  /** 多段チルトの再押し回数 (カズヤ斜め上強・上強 2段目・リンク前スマ 2段目):
      攻撃中に攻撃ボタンを再押しした回数。multiHits の pressStage と比較する */
  multiPress?: number;
  /** ソードビーム (C-L6): 前スマ 1段目でビームを出したか */
  beamSpawned?: boolean;
  /** F.L.U.D.D. の水流の次押し出しまでの残り (秒。0.12 秒ごとに押し直す。C-MA1) */
  fluddPushT?: number;
  /** 風圧を 1 回出したか (C-KR1a 王冠の手の風圧・K-NEW-5 遅延〆の風圧。窓内で 1 回だけ発火) */
  windboxFired?: boolean;
  /** ボルケーノキック吸引 (G-2): 最後に吸引したフレーム。6F ごとに再吸引する */
  vacuumLastF?: number;
  /** すいこみの吸引 (K-27): 最後に吸引したフレーム。10F ごとに再吸引する */
  inhalePullLastF?: number;
  /** 落下持続ヒットの次回発火フレーム (K-13)。repeatWhileFalling の再ヒット間隔管理用。 */
  hitRearmAt?: number;
  /** 同一ヒット ID (C-NEW-15): group 名 → 当たった相手の id。同じ group の
      後続段はこの相手に当たらない (多段ヒット分岐で判定対象から外す)。 */
  hitGroups?: Record<string, number>;
  /** ファルコンキックの壁跳ね返り済み (C-NEW-22): 跳ね返り後は vy=500 の
      下降リセットをしない (重力で上昇→落下する)。1 回のキックで 1 回だけ。 */
  kickBounced?: boolean;
  /** コマンドつかみ (本家 §14-4): つかんだときの掴んだ側の y / 運んだ最高位置。
      フライングスラムのダメージは落下距離で決まる (18.0〜23.4%)。 */
  cgStartY?: number;
  cgPeakY?: number;
  /** コマンドつかみ (本家 §14-4): 空中でつかんだか (フレイムチョークの空中版は
      もがき可能・投げ 15%、地上版はもがき不可・投げ 12%)。 */
  cgAir?: boolean;
  /** レイジドライブ (本家 §14-9): コマンド入力版 (→↓↘ + A) か。true だと
      発生 10F / 総 54F の入力版のフレームデータを使う (通常版は 14F / 57F)。 */
  command?: boolean;
  /** ファイアフォックス: 発射時に固定した方向 */
  dirX?: number;
  dirY?: number;
  /** ファイアフォックス (F-NEW-8): ため開始時の横速度 ×0.8 を保持する
      (ため中はこの速度で滑り続ける。本家: ため開始時の横速度倍率 0.8)。 */
  chargeStartVx?: number;
  /** 失敗モーション (スティーブのトロッコ・TNT・金床。素材不足で何も出ない。内部用) */
  fail?: boolean;
  /** マルス: ダンシングブレイドの空中滞空がこの攻撃で有効か (C-A2) */
  danceStall?: boolean;
  /** ピカチュウ: そらをとぶ 1 段目のジップ方向 (px 移動ベクトル。C-A5) */
  zipDir?: { x: number; y: number };
  /** ピカチュウ: そらをとぶのジップ移動 (高速移動。瞬間移動だと経路上の
      相手に当たらないため、判定窓 (5F) かけて目的地へ移動させる) */
  zipFrom?: { x: number; y: number };
  zipTo?: { x: number; y: number };
  zipMoveStart?: number;
  zipMoveEnd?: number;
  /** 攻撃の総フレームの上書き (秒。未指定なら技データの startup+active+recovery)。
      ラプターブーストのヒット時短縮・タマゴ産みの成功/空振りで使う (NEW_CHARS) */
  /** ブランダーバスの吸引中か (196Z3 2-1。B 保持で砲弾の代わりに吸引する) */
  vacuum?: boolean;
  /** 真空が砲弾タップで始まったか (K5)。タップ始動の真空は B を離しても
      吸い込み完了まで続く (B 離しで即終了するとタップが無意味になる)。
      保持始動の真空は B 離しで終わる (本家通り)。吸収後に false へ戻す。 */
  vacuumFromBall?: boolean;
  /** 吸引の経過時間 (秒。最大 120F で終了) */
  vacuumT?: number;
  /** 吸引で飲み込んだ時刻 (秒。吐き出しは飲み込み +21F) */
  vacuumSwallowT?: number;
  totalOverride?: number;
  /** フレアブレードの自傷を済ませたか (フルチャージ時のみ、離して 10F 目に 1 回)。 */
  flareRecoilDone?: boolean;
  // かみなりの自己ヒット済み (P-12)。F34 衝撃波・無敵の予約フラグ。
  thunderSelfHit?: boolean;
  // かみなりの F34 衝撃波を発火済み (P-12)。1 回限り。
  thunderShockFired?: boolean;
  /** サムスのミサイル: スマッシュ入力で出したスーパーミサイル (NEW_CHARS N8) */
  superMissile?: boolean;
  /** リンクのブーメラン: スマッシュ入力で出したスマッシュ投げ (C-L1。本家: 1.2倍・射程延長) */
  smashThrow?: boolean;
  /** リンクの回転斬り (地上): ため量 (0..1) とためを終えたか (C-L4。本家: 最大 60F・
      最大 1.6倍で 22.4%。B を押し続けると F3 で止まってためる) */
  spinCharge?: number;
  spinReleased?: boolean;
  /** クッパボム: 地上版の上昇を済ませたか / 上昇ヒット・落下ヒットを出したか
      (C-B3/C-B4。本家: 上昇 4% F11 → 落下 20% F37〜 → 着地 11% 衝撃波) */
  stoneRisen?: boolean;
  stoneRiseHit?: boolean;
  stoneFallHit?: boolean;
  /** DK ハンドスラップ (196M): 最後に発火したヒット窓の添字 (地上版 F12-13/
      F23-24、空中版 F19-21/F28-30)。窓ごとに 1 回だけ発火する。 */
  handSlapWin?: number;
  /** クルール下スマの衝撃波 (KR-3): 本体 F22-24 のあと F25-26 に地面を
      伝う衝撃波が出る。1 回だけ発火する。 */
  kroolShockFired?: boolean;
  /** リンクのリモートボム: もう一度下Bで手動起爆する攻撃か (C-L2。本家: 爆発 F12-13。
      爆弾がある間は新しい爆弾は出さない) */
  bombDetonate?: boolean;
  /** ダークダイブ: 掴み成立フレーム (〆は掴み+17F・終了は掴み+40F。UFD) */
  ddGrabFrame?: number;
  /** ダークダイブ: 〆 (explodeDarkDive) を出したか (二重発火防止) */
  ddFinisherDone?: boolean;
  /** ヘブンズドア (K-NEW-8): 空振り時の頂点アッパーを出したか (二重発火防止) */
  apexHit?: boolean;
  /** フォックスのブラスター: 1 回の攻撃で撃った発数 (C-F6。10F に 1 発、3 発まで) */
  blasterShots?: number;
  /** ジョーカーのガン: 1 回の攻撃で撃った発数 (素 1 発・アルセーヌ 3 発) */
  gunShots?: number;
  /** リフレクター: B を判定窓に入ってから保持したか (C-F13)。タップ
      (始動中に離す) では false のままで、判定窓をフルに使う (ガットチェックの
      火の玉反射のため)。保持してから離すと true になり、離した時点で終了する。 */
  reflectorHeld?: boolean;
  /** ファルコンのラプターブースト: 接触でヒットを予約したか */
  raptorHit?: boolean;
  /** ファルコンのラプターブースト: ヒットを出す時刻 (秒) */
  raptorHitAt?: number;
  /** ファルコンのラプターブースト: 接触時に掴んだ相手の id。6F 後のヒットは
      この相手に出す (突進で通り過ぎた後でも当たる — 本家は接触で確定する) */
  raptorVictim?: number;
  /** ヨッシーのタマゴ産み: 飲み込み (タマゴ化) に成功したか。成功時は総 62F */
  eggHit?: boolean;
  /** ファルコンパンチ: 空中での上下ブーストを済ませたか */
  punchBoosted?: boolean;
  /** ファルコンパンチ: 空中版の開始時 +0.2 上昇を済ませたか (C-NEW-4) */
  punchRiseApplied?: boolean;
  /** 汎用 B リバース済みか (196N: 発動後 4F 以内の反対方向はじきで向き・運動量反転) */
  breversed?: boolean;
  /** スティーブの通常必殺のモード (mine = 採掘 / craft = クラフト / block = ブロック設置。内部用) */
  steveMode?: "mine" | "craft" | "block";
  /** 採掘・クラフト・ブロック設置の所要時間 (秒。内部用。未指定なら技データの総F) */
  mineDur?: number;
  /** 採掘の総時間 (秒。内部用。素材取得は mineDur、残りは掘り終わり後の硬直。
      本家 UFD: 45F、ダイヤ 56F。mineDur より短くはならない) */
  mineTotal?: number;
  /** 採掘で使う道具の種類 (内部用。UI が描き分ける。地形で決まる) */
  mineTool?: "shovel" | "axe" | "pickaxe";
  /** 採掘で得る素材 (内部用) */
  mineMat?: string;
  /** スティーブのツール耐久の消費を済ませたか (内部用) */
  toolSpent?: boolean;
};

/** 方向別空中回避の方向。無方向は null (FighterState.airDodgeDir)。 */
export type AirDodgeDir = "down" | "diagDown" | "side" | "diagUp" | "up";

export type FighterState = {
  id: number;
  name: string;
  charId: CharacterId;
  x: number; y: number;
  vx: number; vy: number;
  w: number; h: number;
  facing: 1 | -1;
  damage: number;
  /** 体力制 (O-HP) の残り HP。% 制 (staminaHp = 0) では使わない (0 のまま)。
      体力制では staminaHp - damage と同期する (tickOnce 末尾で更新)。
      UI はこの値を読んで HP を表示する。 */
  hp: number;
  stocks: number;
  grounded: boolean;
  jumpsLeft: number;
  /** 攻撃の経過時間 (null = 攻撃していない) */
  attack: ActiveAttack | null;
  attackCooldown: number;
  hitstun: number;
  /** 運び中の重力相殺タイマー (秒。U-P1-12)。運びヒットを受けている間、
      重力を相殺して運び速度を保つ。段間が長い上昇多段 (クロム F10→F39) で
      被害者が置いていかれないようにする。0 = 無効。 */
  carryFloatT: number;
  /** 運び中の攻撃者 (U-P1-12)。運びヒットを当てた攻撃者の id と技種。
      攻撃者が同じ技を出している間、毎ティック速度を同期する (上昇→落下の
      切り替わりにも追従)。攻撃が終わる・非運びヒット・着地で解除。 */
  carryById: number | null;
  carryByKind: string | null;
  /** ヒットラグ (両者とも一瞬止まる) */
  hitlag: number;
  /** ヒットストップ中の揺れの大きさ (UI が描画に使う。0 = 揺れない)。
      本家 B-2: 受ける側を大きく (~1.0・ダメージで増減)、与える側を小さく (~0.35)。
      ヒットラグが明けたら 0 に戻る。 */
  hitShake: number;
  invuln: number;
  shield: number;
  /** シールドブレイク中の気絶タイマー */
  shieldBreak: number;
  /** このフレームでシールドを張っているか (入力から決まる) */
  shielding: boolean;
  /** シールドの中心オフセット (px。S-2106-12 シールドアングリング)。
      保持中のスティック方向へシールドをずらす (最大で現バブル半径の 0.35 倍)。
      シールドストゥン中は凍結 (更新しない)。シールド中でなければ 0。
      B4 が描画のオフセットに使う。 */
  shieldTiltX: number;
  shieldTiltY: number;
  /** 回避中 (横回避 / その場回避 / 空中回避)。dur = 総時間 (秒)。
      mvx/mvy = 空中回避の移動方向の速度。back = 後ろロール。
      inv = 陳腐化後の無敵窓 (フレーム)。未指定時はキャラ基礎値 (崖上がりロールなど)。
      startY = 方向空中回避の開始時の高さ (S-C3b: 着地隙を落下距離で決める)。
      slingT = スリングショットの残り (秒。S-AD3: 開始 3F は逆向きに小さく動く)
      attackCancelT = その場回避の攻撃用FAF (秒。S-SP1: 攻撃だけこの時刻から出せる。
      未指定時は dur と同じ = 全行動が dur まで出せない)。 */
  dodge: { kind: "spot" | "roll" | "air"; dir: 1 | -1; t: number; dur: number; mvx?: number; mvy?: number; back?: boolean; inv?: [number, number]; startY?: number; slingT?: number; attackCancelT?: number } | null;
  /** 空中回避は空中で 1 回まで */
  airDodgeUsed: boolean;
  /** 空中回避の開始時刻 (fightTime。T-3 / 本家: 回避開始から 15F 以内の着地は
      自動で受け身になる。着地で 0 に戻す必要はない — 開始からの経過で判定する) */
  airDodgeStartT: number;
  /** 空中回避の方向 (UI が読む。null = 無方向・回避中でない)。
      方向別総Fはキャラデータ airDodgeDirTotals を参照する (本家 UFD)。 */
  airDodgeDir: AirDodgeDir | null;
  /** 回避の陳腐化 (本家 §5 / SmashWiki「Spot dodge」「Roll」「Air dodge」)。
    S-1106-NEW16: 約1秒以内に回避を繰り返すと陳腐化する (旧 2秒)。
    S-2511-NEW11: 陳腐化の度合い (n = dodgeStreak-1、上限 5) で総Fが伸びる。
    その場回避: 攻撃用総F = floor(D×(1+P))+1、全行動用総F = round(D_full×(1+P))
    (P = 0.06n、上限 0.3。ルカリオ表で 6/6 一致)。
    前ロール: 総F = floor(D×(1+P))+1 (P = 0.06n)。後ろロール: 総F = ceil(D×(1+P))
    (P = 0.1n、上限 0.5。Wolf 後ろロール段別 5/5、wiki ロール表の最大値と一致)。
    無敵開始の遅れはその場 floor(3n/5)、ロール floor(4n/5) (ルカリオ表・Wolf 表で一致。
    旧式 round(0.06n×10) は n=1 から +1F 入り、後ろロールの最大も +3F だった)。
    無敵終了は陳腐化時 -1F (ルカリオ表 n=1〜4 と一致。n=5 は 1F 短い残差)。
    空中回避は総F・窓とも従来通り (1906 NEW9: 総Fは新鮮時と同じ base[0])。
    dodgeStale (キャラ別固定値) は旧式のため不使用。fighterCharacters.ts には残す。 */
  dodgeStreak: number;
  dodgeLastT: number;
  /** 受け身 (本家 §5): 11F 以内にシールドを押したときに残る予約 (秒)。
      40F のロックアウト中は受け身できない。techFlash は UI の受け身演出用 */
  techBuffer: number;
  techLockout: number;
  techFlash: number;
  /** その場受け身後の行動ロック (仕様編 S-A3: 本家は 27F から行動可。秒)。
      前転・後転受け身は dodge の dur (40F) でロックされるため、こちらは
      その場受け身用。0 の間だけ行動できる (canActBase に含める)。 */
  techLockT: number;
  /** 受け身の種類。UI は "rollFwd" / "rollBack" を読んで前転・後転を描き分ける
      (旧 "roll" は前後を区別しなかった)。 */
  techKind: "inplace" | "rollFwd" | "rollBack" | "wall" | "ceiling" | null;
  /** メテオで地面に叩きつけられた (この着地は受け身できない) */
  meteorSlam: boolean;
  /** 地上でメテオを受けた (本家: 地上に立っている相手へのメテオは受け身不可。
      SmashWiki「Meteor Smash」。バウンド後の着地も受け身できない) */
  groundMeteor: boolean;
  /** ダウン中 (受け身失敗後の寝た状態。残り秒数。0 = ダウンしていない)。
      起き上がり攻撃・起き上がりロール・起き上がりを選べる (本家 §5 / R2 動画学習)。
      2 秒で自動起き上がり。UI は getupAttackT を読んで起き上がり攻撃を描く。 */
  downed: number;
  /** ダウン開始からの起き上がり選択ロックの残り (秒。S-DW1: 本家は着地後 25F は
      オプションを選べない。ルカリオ値)。0 の間だけ起き上がりオプションを選べる */
  downedLockT: number;
  /** 崖上がり (通常) の行動ロック (S-M3。本家: 上がりモーション 32F 間は行動不能)。 */
  ledgeClimbLockT: number;
  /** ダウン中の伏せ向き (C-MA15)。back = 仰向け、front = うつ伏せ。
      起き上がり攻撃のキャラ別データの選択に使う */
  downedFace: "back" | "front";
  /** 起き上がり攻撃の残り秒数 (0 = 出していない)。全体 45F (発生 ~16F・判定 ~9F・
      後隙 ~20F)。外すと隙が大きい限定オプション (R2)。UI はこのフィールドを読む。 */
  getupAttackT: number;
  /** 起き上がり攻撃の判定をすでに出したか (1 回だけ当たる) */
  getupAttackHit: boolean;
  /** 起き上がり攻撃のキャラ別データ (C-MA15)。未指定時は汎用 6%・総 45F・
      F16-25・無敵 25F。getupAttackT の開始時に CharacterDef から読んで入れる */
  getupAttackDmg: number;
  getupAttackStartF: number;
  getupAttackEndF: number;
  getupAttackTotalF: number;
  /** 起き上がり攻撃の判定窓 (D-1 / 本家 §5): 前後 2 段の [開始F, 終了F]。
      床は [startF, startF+1] + [endF-1, endF]、崖は無敵の最後 3F の 1 窓。
      getupAttackHitMask のビットが立った窓はもう当たらない */
  getupAttackWins: [number, number][];
  /** 起き上がり攻撃の当たった窓のビットマスク (D-1)。ビット i = 窓 i が当たった */
  getupAttackHitMask: number;
  /** 起き上がり攻撃のふっとび (D-2 / 本家 §5): 床は従来値 712/1.08 (BKB80・KBG48
      換算)、崖はキャラ別ダメージから比率法で求めた値 (9% → 521/0.83、10% → 519/0.91)。
      角度は 45° (崖攻撃の applyHit 側で 45° に固定する) */
  getupAttackBaseKb: number;
  getupAttackGrowthKb: number;
  /** 起き上がり攻撃のシールド削りボーナス (S-SH6 / 本家: 床 +8、崖 +1) */
  getupAttackShieldBonus: number;
  /** 起き上がり攻撃のふっとび角度 (度。D-2 / 本家: 崖は 45°。床は従来通り
      null = エンジン既定)。null のときは applyHit の既定角度になる */
  getupAttackAngleDeg: number | null;
  /** ジャブ・ロックの回数 (本家 §5 / T-7: ダウン中に弱いヒットでロックされた回数。3 回で次は浮く) */
  jabLocks: number;
  /** DI の予約 (本家 §9): タンブルする吹っ飛ばしのヒットストップ最終フレームで
      applyDi を読む。ヒットラグ明け・着地・投げで消える */
  diPending: boolean;
  /** SDI の状態 (本家 §9): このヒットストップで経過したティック数、
      最後に登録した SDI 方向 (8 方向コード。-1 = なし)、
      次の SDI が許される fightTime (4F 間隔) */
  sdiTick: number;
  sdiDir: number;
  sdiReadyAt: number;
  /** ASDI の予約 (S-ASDI / 本家 §9): 直近の被弾が電気・麻痺・クランプル・
      オートシフト効果の技で、ヒットラグ明けに自動シフトが待っているか。
      ヒットラグ明けに消費する (適用されなくても消える)。 */
  asdiPending: boolean;
  /** シールド SDI (S-SH4 / 本家 §9): シールドのヒットラグ中に立て、横方向のみ・
      通常 SDI の 2/3 の距離 (8px) でずれる。4F 間隔の制限は受けない。
      シールド ASDI はヒットラグ明けのシールド反動初Fに半分の距離 (4px) で自動シフトする */
  shieldSdi: boolean;
  shieldAsdi: boolean;
  /** SDI 逓増 (S-SDI2 / 本家 §9): 連続で受けたヒット数。5 ヒットごとに
      次の 5 ヒットの SDI 移動距離が 1.15 倍になる。sdiFreeT で途切れを判定。 */
  sdiHitCount: number;
  /** SDI 逓増の途切れタイマー (S-SDI2): ヒットストゥン・ヒットラグ・
      タンブル・DI 予約が全て無い状態が続いた時間 (秒)。0.25 秒を超えたら
      連続ヒット数をリセットする。 */
  sdiFreeT: number;
  /** 天井 SDI (S-SDI3 / 本家 §9): 今回の被弾で天井 SDI を使ったか。
      1 回の衝突につき 1 回のみ。次の被弾でリセットされる。 */
  ceilingSdiUsed: boolean;
  /** バルーンふっとばし中 (本家 §9): ヒットストゥン 32F 超のふっとばしで
      初速が上がった後の急減速の残り時間 (秒) と初速倍率。
      減速は boost² 倍にして、飛ぶ距離はほぼ同じ・時間だけ短くする
      (本家: 速く飛んで急に止まる。距離が伸びすぎて撃墜%が変わらないようにする) */
  balloonT: number;
  balloonBoost: number;
  /** フットストゥール (本家 §8): 跳ね返りの残り時間 (秒。UI が読む。0 = なし)、
      連続で踏んだ回数 (最大 6 回。着地・被弾でリセット)、
      攻撃直後の踏みつけ禁止時間 (16F)。UI は footstoolT を読む */
  footstoolT: number;
  footstools: number;
  footstoolLockout: number;
  /** ファイナルカッターの衝撃波待ち (本家 §13): 上Bで上昇した後、着地時に
      前方へ衝撃波を出す。技が終わってから着地した場合も出す (高い位置から
      使うと技終了までに着地しないため)。波を出したら false に戻す */
  cutterPending?: boolean;
  /** ソアリングスラッシュの着地ヒット待ち (U-P1-12): 上Bの着地ヒット 6% は
      技が 54F で終わるが着地はそれより後のため、技終了後の着地でも出す。
      カッターの cutterPending と同じ仕組み。着地ヒットを出したら false に戻す */
  soaringLandPending?: boolean;
  /** タンブル (本家 §1): 発射速度が 380px/s を超えると入る。空中回避は
      タンブル開始 40F 後から、空中攻撃は 45F 後からヒットストゥン中でも出せる
      (ヒットストゥンキャンセル。本家 SmashWiki「Meteor Smash」)。
      旧 13F/25F は本家より早すぎたため 40F/45F に修正 (2026-11-18)。 */
  tumble: boolean;
  /** S-NEW18: のけぞり (本家 Reeling)。100% 以上でタンブルするふっとばしを
      受けると 30% で発生する (後ろからのふっとびは 0%)。演出 (回転しながら
      吹っ飛ぶ) が主で、地上での受け身は通常通り可能。着地・受け身・被弾で解除。 */
  reeling: boolean;
  tumbleT: number;
  /** タンブル開始時のふっとばし速度 (px/s。S-D1b・T-1)。毎フレーム 0.051 単位
      ずつ減衰する (SmashWiki「Hitstun」)。現在値は launchSpeedNow(f) で読む。
      単位換算は KB チェーンからの近似 (1 単位 ≒ 322.5px/s)。着地で 0 に戻す */
  launchSpeed: number;
  /** タンブル開始時のふっとばし角度 (度。0〜360。0 = 前方・90 = 真上・270 = 真下)。
      S-0306-NEW11: 70〜110°のふっとばしではヒットストゥン中の落下速度を 1.8 に
      均一化する。固定ふっとびの技はこの値を立てない (均一化の対象外。本家通り)。
      タンブルしないヒット・地上滑走では 0 のまま */
  launchAngleDeg: number;
  /** 受け身不能 (S-NEW31): ふっとばし速度が TECH_SPEED_LIMIT (1935px/s) 以上の
      速度で発射されたときに立つ描画用フラグ。B4 がピンクエフェクトを描く。
      発射時に立ち、着地・受け身成功時に消える。 */
  untechable: boolean;
  /** 技の陳腐化 (本家 §8): 直近 9 回のヒットしたワザの種類 (先頭が最新)。
      投げ・パンメルも対象 (S-D9b) のため、AttackKind 以外の文字列
      ("fthrow" / "bthrow" / "uthrow" / "dthrow" / "pummel") も入る。
      S-1106-NEW13: shield=true のエントリはシールドに当てた記録で、その位置の
      減少率は 0.85倍に軽減される (本家 SmashWiki「Stale-move negation」)。
      シールドヒット以外は shield=false */
  staleQueue: { kind: string; shield: boolean }[];
  /** がけつかまり中 */
  ledge: { side: 1 | -1; t: number } | null;
  /** がけつかまりの再取得クールダウン */
  ledgeCooldown: number;
  /** 着地・被弾せずに崖をつかんだ回数 (本家と同じく最大 6 回。7 回目はすり抜ける) */
  ledgeGrabs: number;
  /** テザーで崖をつかんだ回数 (L-4 / 本家: テザーは最大 3 回。着地で 0 に戻す) */
  tetherGrabs: number;
  /** 崖つかみ直後の無敵遅延 (L-1 / 本家: つかんでから 2F だけ無敵が遅れて付く)。
      遅延の残り秒数と、遅延明けに付ける無敵の量 (秒) */
  ledgeInvulnDelayT: number;
  ledgeInvulnAmt: number;
  /** サムス: グラップルビームのテザー (C-A3)。空中つかみで崖へ伸びる (UI が描く) */
  tether: { t: number; tx: number; ty: number } | null;
  /** サムス: この空中でのテザー (Zエア) の使用回数 (本家: 地面に触れずに 3 回まで) */
  tetherUsed: number;
  /** ジャンプスクワット中 (3F)。0 になると実際に跳ぶ */
  jumpSquat: number;
  /** ジャンプ初速ブーストの残り時間 (秒)。最初の 4F で 0.55×ジャンプ高度まで
      一気に上昇する (本家 jump_initial_y。S-M2)。0 のとき無効 */
  jumpBoostT: number;
  /** ブースト中の上昇速度 (px/s)。ブースト中はこの速度で一定に上昇する */
  jumpBoostVy: number;
  /** ブースト終了時に設定する上昇速度 (px/s)。残り 0.45×高度を弾道で登る速度 */
  jumpBoostEndVy: number;
  /** ジャンプスクワット中に攻撃を押したときの空中攻撃 (ショートホップ空中攻撃用) */
  pendingAerial: AttackKind | null;
  /** シールド解除の硬直 (本家と同じく 11F)。ジャンプ・つかみ・回避では無視できる */
  shieldDrop: number;
  /** パリィの受付窓 (シールドを離してから 5F)。この間に攻撃を受けるとパリィ成立 */
  parryWindow: number;
  /** パリィ成立後の演出タイマー (0.4 秒。白い衝撃波リングを UI が描く) */
  parryFlash: number;
  /** シールドを連続で張っていた時間 (秒)。本家: 最低 3F 張らないと離してもパリィにならない */
  shieldHeld: number;
  /** 通常シールドで受けた後にパリィを禁止する残り時間 (秒)。シールドストゥン + 3F */
  parryLockout: number;
  /** シールドストゥンの残り時間 (秒。S-SH1)。シールド分岐で hitstun と同じ値を
      入れる。0 より大きい間はシールドを張ったままにし (解除はストゥン明けに
      持ち越し)、シールド回復を止める。hitstun と並行して減らす */
  shieldStunT: number;
  /** 前のフレームでシールドを張っていたか (解除のエッジ検出用) */
  prevShielding: boolean;
  /** つかまれている (相手の id) */
  grabbedBy: number | null;
  grabTimer: number;
  /** つかまれてからの経過時間 (秒)。もがきの最低 19F の判定に使う */
  grabElapsed: number;
  /** つかんでいる (相手の id) */
  grabbing: number | null;
  /** カズヤのバッファ投げ (K-RAGE-1b。本家 §14-9): つかみ成立時に方向入力を保持していたら true。レイジ中の投げ入力時に true なら通常投げになり、レイジドライブに変換しない。投げ開始時に消費する。 */
  grabBufferedThrow: boolean;
  grabCooldown: number;
  /** シールドつかみの発生待ち (本家: +4F)。0 より大きい間は行動できない */
  grabStartup: number;
  /** つかみ判定のアクティブ窓の残り (秒。本家: 判定が 2-15F 出続ける) */
  grabActive: number;
  /** つかみ空振りの演出タイマー (0.5 秒 = 後隙 30F。UI が空振りポーズと風切りを描く) */
  grabWhiff: number;
  /** つかみの種類 (C-A4: 立ち / ダッシュ / 振り向き)。射程と発生を決める */
  grabKind: "stand" | "dash" | "pivot" | null;
  /** つかみ発生中の前進の残り (px。tempo P1-7)。立ちつかみ開始時に 12 を
      入れ、発生中に 1 ティック 1px ずつ前に出る。ダッシュ／振り向きは
      既に移動しているため立ちのみ。 */
  grabStepLeft: number;
  pummelCd: number;
  /** つかみ無敵 (GAME_FEEL §3): つかみから抜けた後のつかみ専用無敵 (60F = 1.0 秒)。
      ヒットには無敵にならない。UI は 0 より大きい間黄色く点滅させる */
  grabImmune: number;
  /** 空中滞在時間 (秒。GAME_FEEL §4: 崖無敵式の a)。着地で 0 に戻す */
  airT: number;
  /** 着地・被弾なしの崖再つかみ回数 (GAME_FEEL §4)。着地・被弾・撃墜で 0 に戻す */
  ledgeRegrabs: number;
  /** 着地・被弾してから崖をつかんだことがあるか (再つかみ判定用) */
  ledgeGrabbed: boolean;
  /** 崖つかみアニメの残り (秒)。19F 基準で、再つかみでは遅くなる (GAME_FEEL §4) */
  ledgeAnimT: number;
  /** DI 適用後のふっとばし角度 (数学座標 rad)。UI の青インジケータ用 */
  diAngle: number;
  /** DI インジケータの表示残り (秒)。0.3 秒で消える */
  diFlashT: number;
  /** ホールドバッファ (GAME_FEEL §2): 押しっぱなしの攻撃・シールド・つかみ・必殺が
      すでに 1 回発火したか。発火済みはボタンを離すまで立て直さない */
  holdUsedAttack: boolean;
  holdUsedShield: boolean;
  holdUsedGrab: boolean;
  holdUsedSpecial: boolean;
  /** 上必殺ワザを使い果たしたか (着地で回復) */
  upBUsed: boolean;
  /** 壁ジャンプを使い果たしたか (着地・がけつかまりで回復) */
  wallJumpUsed: boolean;
  /** この空中での壁ジャンプの回数 (初速は 0.96 倍ずつ減衰する。本家 §3) */
  wallJumps: number;
  /** 壁受け身ジャンプの受付残り時間 (秒。T-2 / 本家: 壁受け身後 5F 以内に
      ジャンプ入力で壁受け身ジャンプになる) と、壁から離れる向き */
  wallTechJumpT: number;
  wallTechAway: number;
  /** DK: ジャイアントパンチのチャージ量 (0..1) */
  punchCharge: number;
  punchCharging: boolean;
  /** カービィ: ハンマーフリップのため量 (0..1。フルチャージ 135F。K-33) */
  hammerCharge: number;
  /** カービィ: ハンマーフリップのため中 (K-33) */
  hammerCharging: boolean;
  /** カービィ: フルチャージ到達からの経過ティック (C-0506-NEW2。26F = 52ティック
      ごとに 1.2% の反動ダメージ。ため解除・被弾・KO で 0 に戻る) */
  hammerRecoilT: number;
  skullCharge: number; // ロケットずつきのため量 0-1 (P-13)
  skullCharging: boolean; // ロケットずつきのため中 (P-13)
  /** DK: ジャイアントパンチのため前ラグの残り (秒。本家: ため開始まで 7F。P1) */
  punchPreChargeT: number;
  /** DK: ジャイアントパンチのキャンセル後隙の残り (秒。本家: シールド・つかみ・
      地上ジャンプで 4F、空中ジャンプで 5F)。この間は行動できない。 */
  punchCancelT: number;
  /** サムス: チャージショットのチャージ量 (0..1)。被弾・撃墜で全損 (NEW_CHARS N10) */
  samusCharge: number;
  /** サムス: チャージショットをためているか (B 長押し) */
  samusCharging: boolean;
  /** サムス: チャージショットのため前ラグの残り (秒。本家: ため状態に入るまで 13F。C-SA8) */
  samusPreChargeT: number;
  /** マリオ: F.L.U.D.D. のチャージ量 (0..1) とためているか (C-MA1)。
      サムスのチャージショットと同型 (ため前ラグ 19F・フルチャージ 100F)。
      被弾・撃墜で全損する */
  fluddCharge: number;
  fluddCharging: boolean;
  /** マリオ: F.L.U.D.D. のため前ラグの残り (秒。本家: ため状態に入るまで 19F) */
  fluddPreChargeT: number;
  /** リンク: 弓矢のチャージ量 (0..1) とためているか (C-L3。本家: ため前ラグ 15F・
      フルチャージ 36F。サムスのチャージショットと同型だが、キャンセルでため量は消える) */
  linkBowCharge: number;
  linkBowCharging: boolean;
  /** リンク: 弓矢のため前ラグの残り (秒。本家: ため状態に入るまで 15F) */
  linkBowPreChargeT: number;
  /** クッパ: ファイアブレスの劣化度 (0..1。C-B15。本家: 300F 吐き続けると劣化し、
      700F 吐かなければ回復する。ダメージが最大で半分になる) */
  breathHeat: number;
  /** サムス: ボムのモーフボール状態の残り時間 (秒。UI が描画に使う) */
  samusBallT: number;
  /** ファルコン: ファルコンパンチの反転版 (入力と逆向きに出す。発生 62F / 28%) */
  punchReversed?: boolean;
  /** ガノンドロフ: ワーロックパンチの反転版 (196N。発生 80F / 総 127F / 地上 37% / 空中 40%) */
  warlockReversed?: boolean;
  /** カズヤ: 魔人拳の反転版 (196N。発生中に逆方向を弾くと向きを変える) */
  dgfReversed?: boolean;
  /** マルス: ダンシングブレイドの段 (1〜4) と分岐 */
  danceStage: number;
  danceBranch: "neutral" | "up" | "down" | null;
  /** マルス: ダンシングブレイドの空中滞空をこの空中で使い果たしたか (C-A2: 1 回だけ) */
  danceStallUsed: boolean;
  /** マリオ: ケープの空中ストールをこの空中で使い果たしたか (C-MA6: 空中初回のみ)。
      着地でリセットされる */
  capeStallUsed: boolean;
  /** マリオ: ケープの空中ストールの残り (秒。落下停止 + 前進。C-MA6) */
  capeStallT: number;
  /** フォックス: リフレクターの空中ストールをこの空中で使い果たしたか
      (本家: 空中で 1 回だけ落下が止まる。着地でリセットされる。196M) */
  reflectorStallUsed: boolean;
  /** フォックス: リフレクターの空中ストールの残り (秒。落下停止。196M) */
  reflectorStallT: number;
  /** カズヤ: デビルブラスターの空中ホバーをこの空中で使い果たしたか
      (本家: 空中で 1 回だけ落下が止まる。着地でリセットされる。C-NBSTALL) */
  devilBlasterStallUsed: boolean;
  /** カズヤ: デビルブラスターの空中ホバーの残り (秒。落下停止。C-NBSTALL) */
  devilBlasterStallT: number;
  /** フォックス: リフレクターの反射後延長 (秒。C-N1。本家: 反射すると
      技が 20F 延長され、その間だけジャンプキャンセル可) */
  reflectExtendT: number;
  /** 転倒 (C-N6。本家: つまずきで倒れる。180F で自動起き上がり。
      転倒攻撃・転倒ロール・立ち上がりが選べる) */
  tripT: number;
  /** 転倒のロック (秒。開始から 25F はオプションを選べない。本家と同じ) */
  tripLockT: number;
  /** S-NEW19: 汎用スリップの再転倒防止 (秒)。汎用転倒の後 60F は再転倒しない
      (本家 slip_damage_disable_frame = 60F)。技固有の転倒率には適用されない。 */
  tripDisableT: number;
  /** 投げの猶予 (秒。つかみ中に無方向攻撃を押した後 2F の間、方向入力が
      来れば投げになる。攻撃先行の入力ミス救済) */
  throwGraceT: number;
  /** 投げの猶予切れでパンメルを予約したか (猶予切れの次のティックに出す) */
  gracePummel: boolean;
  /** 投げの方向バッファ (C-THROW-1): 攻撃を押した瞬間の方向 (上下・左右)。
      攻撃バッファはヒットラグ中も残るが、方向は残らず、消費される頃には
      方向が離されていると投げにならなかった (パンメル後の投げ入力が
      ヒットラグで遅れる)。押下時の方向で投げる。 */
  throwInputBuffer: { down: boolean; up: boolean; dir: number } | null;
  /** 弱の連段 (C-MA11): 現在のジャブの段 (1〜3)。0 = 連段中でない。
      崖上がり攻撃のジャブ流用は 0 のまま (汎用の弱定義を使う) */
  jabStage: number;
  /** 復活台 (S-RP2。本家): 台の上での待機の残り (秒。最大 5 秒。0 = 台にいない) と
      待機した合計時間 (秒。降りた後の無敵 = 2.0 − 待機×0.2、最小 1.0 秒) */
  platformT: number;
  platformWaited: number;
  /** マルス: シールドブレイカーのチャージ量 (0..1) とためているか (NEW_CHARS N9) */
  shieldBreakerCharge: number;
  shieldBreakerCharging: boolean;
  /** マルス: シールドブレイカーのため中の角度 (C-M11。本家: 上/下に角度変更可)。
      0 = 正面、1 = 上、-1 = 下。ため開始で 0 に戻る */
  shieldBreakerAngle: number;
  /** マルス: カウンター成功時の遅延反撃 (C-M12。本家: 両者 21F フリーズし、
      反撃ダメージはフリーズ明けに入る)。null = 保留中の反撃なし */
  counterPending: { victimId: number; damage: number; baseKb: number; growthKb: number; lift: number; dir: 1 | -1; x: number; y: number; fixedKb?: number; angleDeg?: number; rebelsGuard?: boolean; scintillaFinal?: { damage: number; baseKb: number; growthKb: number } } | null;
  /** カウンター遅延反撃までの残り (秒)。21F = 0.35 秒。タイマー欄で減り、
      ヒットストップ中も進む (フリーズと同時に切れる) */
  counterPendingT: number;
  /** ジョーカー 反逆の守り (C-1306-NEW4。本家): 構えで攻撃を吸収した最後の
      時刻 (state.frame・ティック単位)。-1 = 吸収なし。反撃はこの時刻から
      33F (66ティック) 以内に B を離したときだけ出る。離さなければ構えが続く。 */
  rebelsGuardHitAt: number;
  /** ヨッシー: 二段ジャンプアーマーの残りプール (エンジン KB 単位。初期 648 = 120 Smash KB)
      と有効残り時間 (秒。1–44F が有効) (NEW_CHARS N4) */
  djArmor: number;
  djArmorT: number;
  /** ヨッシー: タマゴ転がし中 (NEW_CHARS N5)。t = 経過秒、speed = 速度 (単位/F)、
      jumps = 残りジャンプ回数 (1)、hitAt = 被害者ごとの次ヒット可能時刻 */
  eggRoll: { t: number; speed: number; jumps: number; hitAt: Record<number, number> } | null;
  /** ヨッシー: タマゴ投げの空中ホップ回数 (NEW_CHARS N6。着地でリセット、最大 3 回) */
  eggHops: number;
  /** ファルコン: 空中ラプターブーストの空振りで行動不能 (NEW_CHARS)。
      着地・がけつかまり・撃墜で回復する (本家と同じ) */
  helpless: boolean;
  /** カービィに吸い込まれている */
  swallowed: { by: number; t: number; egg?: boolean; eggT?: number } | null;
  /** カービィが吸い込んでいる (相手の id) */
  swallowing: number | null;
  /** 埋まっている (DK ヘッドバット) */
  buried: number;
  /** クランプルしている (カズヤ魔神拳の Fist-Down 効果。61F 崩れ落ち、終了後は受け身ミス状態になる) */
  crumple: number;
  /** 埋まり中に受けたヒットの蓄積 KB (本家: KB 90 未満のヒットは KB が蓄積され、
      抜けた瞬間に適用される)。null = 蓄積なし */
  storedKb: { vx: number; vy: number; hitstun: number; tumble: boolean; launchVy: number } | null;
  /** DK カーゴキャリー中 (つかみ中に動いている間だけ true。UI はこの間、相手を背中に描く) */
  cargoCarry: boolean;
  /** DK が相手を担いでいる (本家: 担ぎ移行が完了した状態)。担ぎ中は歩行 1.1 倍・
      ジャンプ 1 回のみ・担ぎ投げが出る。cargoCarry はこの状態で動いている間の UI 用フラグ */
  cargo: boolean;
  /** DK の投げモーション (本家: 投げはリリース F・総 F・行動不能時間を持つ)。
      null = モーション中でない。transition = 担ぎ移行 (前投げは存在しない) */
  throwAnim: { dir: ThrowDir; cargo: boolean; transition: boolean; t: number; releaseF: number; actF: number; totalF: number; released: boolean; hitIdx?: number; collateralDone?: boolean; /** リリースした相手の id (K-5 デビルブラスターの狙い用) */ victimId?: number; /** カズヤ上投げのデビルブラスターを発射済みか (K-5) */ devilBlasterFired?: boolean } | null;
  /** クルールのベリーアーマー HP (KR-1。本家 Belly Super Armor: 18.01HP。
      腹へのヒットはダメージを 50/50 で分割し、実質 36.02HP 分で割れる。
      0.08HP/16F で再生。0 になるとアーマーなし (割れた状態) */
  bellyHp: number;
  /** 埋めからの抜けラグ (秒。本家: 抜けると 12F 動けず、地上なら少し飛び出す) */
  buryEscapeT: number;
  /** もがきの入力クールダウン残り (秒。S-2106-11。本家: 同ボタン 1F・異ボタン 2F。
      S-2203 (Mash 記事): 異なるアクションへの切り替えは 3F。DrakRoar 側に
      3F 対応パラメータはなく、根拠は Mash 記事の記述のみ (留保)) */
  mashCdT: number;
  /** もがきで最後に登録した入力の ID (S-2106-11)。次の入力が同じなら 1F・
      異なれば 2F のクールダウン。mashInputId の優先順で決まる。 */
  mashLastInput?: string;
  /** もがきで最後に登録した入力のアクション種別 (S-2203)。stick (方向キー) /
      attack / jump / special / shield。種別が変わる切り替えは 3F の
      クールダウンになる (本家 SmashWiki「Mash」)。 */
  mashLastAction?: "stick" | "attack" | "jump" | "special" | "shield";
  /** 壁・天井バウンド (本家 §1 / P1): スプラット (壁に張り付く) の残り (秒)。
      0 = スプラット中でない。スプラット中は壁に張り付いて静止する */
  wallSplatT: number;
  /** スプラット終了時に適用する反射速度 (px/s)。壁・天井は ×0.95 で反射済み */
  bounceVx: number;
  bounceVy: number;
  /** バウンド後の空中回避ロックアウトの残り (秒。本家: 18F。受け身は可) */
  bounceLockT: number;
  /** 床バウンド判定用の打ち出し速度 (px/s): タンブル開始時 (被弾時) の vy。
      本家の床バウンドは下方向の「初速」(打ち出し速度) で決まるため、落下速度
      (重力で加速する) ではなくこの値をしきい値に使う。タンブルでなければ 0。
      着地 (バウンドを含む) でクリアされる */
  launchVy: number;
  /** キングクルールの王冠 (本家 Crownerang): "head" = 頭にある、"away" = 投げた・
      落ちている・誰かが持っている、"gone" = 崖外に落ちて消滅し、復活待ち。
      王冠がない間は横必殺 (クラウナーラン) は出せない。UI はこれを読んで頭の
      王冠の有無を描き分ける。クルール以外は常に "head" (未使用)。 */
  crown: "head" | "away" | "gone";
  /** 王冠が "gone" のとき、頭に戻るまでの残り時間 (秒)。本家は 12 秒。 */
  crownRespawnT: number;
  /** 拾った王冠を持っている (誰の王冠か = 元のクルールの fighter id。null = 持っていない)。
      持っている間は地上で攻撃を押すと王冠を投げる (本家: 投げアイテム 10.3%)。
      被弾・撃墜で落とす。クルール自身は自分の王冠をアイテムとして持てない
      (触れたら即頭に戻るため、この値は立たない)。 */
  heldCrownOf: number | null;
  /** スーパーアーマー (本家 §14-3): 現在の攻撃のアーマー窓。窓の間だけ設定し、
      窓を過ぎたら null に戻す (UI は f.armor の有無で白い輪郭を描く)。
      damageThreshold がある場合はそのダメージ以下の攻撃にだけ有効 (無指定 = 全攻撃に有効)。 */
  armor: { damageThreshold?: number; activeF: number; endF: number } | null;
  /** コマンドつかみ (本家 §14-4): 掴んでいる相手の fighter id (target)、
      運びの残り時間 (carryT, 秒)、投げの残り時間 (throwT, 秒)。
      UI は other.commandGrab.target === f.id で投げ手を判定する。 */
  commandGrab: { target: number; carryT: number; throwT: number } | null;
  /** コマンド入力の履歴 (カズヤ用。本家 §14-9): 方向の変化をテンキー式コード
      (向き基準: 6=前、2=下、3=斜め下前、1=斜め下後、4=後、8=上、9=斜め上前、
      7=斜め上後、5=無方向) で記録する。古いものは 0.5 秒で捨てる。 */
  cmdHistory: { code: number; t: number }[];
  /** クロウチダッシュ中 (風神ステップ。本家 §14-9): 残り時間 (秒)。0 = なし。
      623 (→↓↘) で発動、総 19F。攻撃で風神拳・EWGF・龍の昇り蹴りへキャンセル可。 */
  crouchDashT: number;
  /** コマンド入力の保留 (龍の昇り蹴りのタメ判定用): クロウチダッシュ中に A を
      押した時刻 (fightTime)。-1 = 保留なし。A を離したら風神拳、5F 持ち続けたら
      龍の昇り蹴り (龍の昇り蹴りは「A を長押し」するコマンド)。 */
  cmdHoldAt: number;
  /** コマンド入力の保留 (レイジドライブのB長押し判定用。K-RAGE-2): クロウチダッシュ中に B を押した時刻 (fightTime)。-1 = 保留なし。怒り中のみ使う。5F 未満で離したらスピニングデーモン、5F 持ち続けたらレイジドライブ (コマンド入力版)。 */
  cmdSpecialHoldAt: number;
  /** しゃがみ継続時間 (秒): 地上で下を押し続けている時間。
      しゃがみ解除の時刻は uncrouchAt に残す (魔神拳は本家式の起き上がり攻撃)。 */
  crouchT: number;
  /** 着地隙中のしゃがみ時間 (秒。K-CD1): 着地してから着地隙が明けるまでに下を押していた時間。着地時に 0 にリセットし、下を離しても 0 にリセットする。3F 以上あれば、しゃがみ攻撃の 6F ゲートの代わりに使える。 */
  landCrouchT: number;
  /** しゃがみを離した時刻 (fightTime。魔神拳用。本家 §14-9: 解除から 19F 以内に
      ニュートラル A で起き上がり攻撃)。-1 = しゃがみ解除なし。 */
  uncrouchAt: number;
  /** カズヤの怒り (本家 §14-9): 100% 以上で発動、全ダメージ ×1.1、下Bがレイジドライブに。
      rageUsed はこのストックで既に使い切った (1 ストックに 1 回)。
      rageTaken は怒り中に受けたダメージ、rageMissed は外したレイジドライブの回数。
      終了条件は本家式: (rageMissed×110) + (rageTaken×17.6) ≥ 650。 */
  rage: boolean;
  rageUsed: boolean;
  rageTaken: number;
  rageMissed: number;
  /** 片翼の天使 (本家): セフィロス専用。発動中は true。 */
  winged: boolean;
  /** 片翼の天使の発動% (ストック差の帯から抽選。0 = 未抽選)。 */
  wingedActivationPct: number;
  /** 片翼の天使の残りポイント (与ダメージで減る。0 で終了)。 */
  wingPoints: number;
  /** 与ダメージの計測起点 (ポイント減算は差分だけ行う)。 */
  wingDealtAt: number;
  /** 発動時に付与されたポイント (KO 時の再計算用。C-2106-NEW1)。 */
  wingGrantedPts: number;
  /** 今のストックで片翼を使ったか (KO 時に true。復活で解除)。 */
  wingedUsedThisStock: boolean;
  /** 短ジャンプで離陸したか (C-2106-NEW13: 短ジャンプ空中攻撃は 0.85 倍)。
      離陸時に決まり、着地・二段ジャンプ・壁ジャンプ・被弾で消える。 */
  shortHopAir: boolean;
  /** セフィロス空前の壁張り付きの経過時間 (秒。null = 張り付き中でない。
      C-2106-NEW8)。総 17F で行動可、120F で自動解除。 */
  wallClingT: number | null;
  /** 壁張り付きで壁から離れる方向 (1 | -1。壁ジャンプの向き)。 */
  wallClingAway: 1 | -1;
  /** 今の空中滞在で壁に張り付いた回数 (最大 3 回。着地でリセット)。 */
  wallClings: number;
  /** フレアのため中 (本家: B 長押しでためる)。 */
  flareCharging: boolean;
  /** フレアのためフレーム (0.5F/tick で加算。103F でフル)。 */
  flareChargeF: number;
  /** シャドウフレアのため中。 */
  shadowFlareCharging: boolean;
  /** シャドウフレアのためフレーム (34F でフル)。 */
  shadowFlareChargeF: number;
  /** オクタスラッシュ中 (ブレードダッシュ 18F ホールドで移行)。 */
  octaslash: boolean;
  /** ブレードダッシュのエイム (正規化済み)。 */
  bladeDashAimX: number;
  bladeDashAimY: number;
  /** 上Bの汎用エイム方向 (正規化済み。hitDir "aim" 用。未設定時は前方)。
      ブレードダッシュは bladeDashAimX/Y を、ファイアフォックスはダッシュ方向
      (atk.dirX/dirY) を、エリトラは steveElytraDir を映す。 */
  aimDirX?: number;
  aimDirY?: number;
  /** シャドウフレアのスフィア (自分に付いているもの)。 */
  shadowFlareSpheres: { ownerId: number; attachedAt: number; explodeAt: number; nextOrbitAt: number; hitsLeft: number }[];
  /** シャドウフレアのサージ出現予定時刻 (未使用。-1 = なし)。 */
  shadowFlareSurgeAt: number;
  /** R.O.B. ロボビームの自動チャージ (秒。未使用で放置すると 160F でロボビーム、
      860F でスーパーロボビームに強化。発射でリセット)。 */
  robBeamT: number;
  /** R.O.B. ジャイロのため中。 */
  gyroCharging: boolean;
  /** R.O.B. ジャイロのためフレーム (92F でフル)。 */
  gyroChargeF: number;
  /** R.O.B. ジャイロのため前ラグ (秒。6F でチャージ状態へ)。 */
  gyroPreChargeT: number;
  /** R.O.B. 拾ったジャイロの持ち主 id (null = 持っていない)。 */
  heldGyroOf: number | null;
  /** R.O.B. 拾ったジャイロのため量 0..1。 */
  heldGyroCharge: number;
  /** リンクのリモートボムを持っている (誰の爆弾か = 元のリンクの fighter id。
      null = 持っていない)。持っている間は攻撃を押すと投げ、空中でつかみを
      押すと Z ドロップで落とす (L-NEW-2。本家と同じ)。被弾・撃墜で落とす。 */
  heldBombOf: number | null;
  /** 持っている爆弾の信管の残り時間 (秒。0 で持っている場所で爆発する)。 */
  heldBombFuseT: number;
  /** R.O.B. ロボバーナーの燃料 0..1 (最大 143F。地上で 90F で全回復)。 */
  robFuel: number;
  /** R.O.B. アームローターの連打回数 (0..5。最大で総 107F)。 */
  armRotorMash: number;
  /** クロム フレアブレードのためフレーム (0..240。240F でフルチャージ・自動発射)。 */
  chromFlareChargeF: number;
  /** クロム フレアブレードのため中。 */
  chromFlareCharging: boolean;
  /** クロム フレアブレードのため前ラグ (秒。11F でチャージ状態へ)。 */
  chromFlarePreChargeT: number;
  /** クロム フレアブレードのため中の向き変更: 残りターン時間 (フレーム)。 */
  chromFlareTurnT: number;
  /** クロム フレアブレードのため中の向き変更: 次のターンまでの待機 (フレーム)。 */
  chromFlareTurnCd: number;
  /** ジョーカー 反逆ゲージ (本家): 0..100。被ダメージで溜まる (1% = 1.3、
      ストック差でビハインド時は 1.625/1.95 倍)。100 でアルセーヌ召喚。
      アルセーヌ中は溜まらない (addRebelGauge)。 */
  rebelGauge: number;
  /** ジョーカー アルセーヌ召喚中。 */
  arsene: boolean;
  /** ジョーカー アルセーヌの残り時間 (フレーム。最大 1800 = 30 秒)。
      毎フレーム 1 ずつ減り、被弾 1% につき人数別のフレーム数だけ減る
      (1v1 は 16F)。0 になると解除され、ゲージも 0 に戻る。 */
  arseneT: number;
  /** ジョーカー エイハ/エイガオンの呪い: 残り時間 (秒。tickOnce の STEP で減る)。 */
  eihaT: number;
  /** ジョーカー エイハ/エイガオンの呪い: 次の削りまでの残り時間 (秒)。 */
  eihaTickT: number;
  /** ジョーカー エイハ/エイガオンの呪い: 1 回の削りダメージ (%)。 */
  eihaDmgPerTick: number;
  /** ジョーカー エイハ/エイガオンの呪い: 削りの間隔 (フレーム)。 */
  eihaIntervalF: number;
  /** ジョーカー エイハ/エイガオンの呪い: 呪いを付けたジョーカーの fighter id。 */
  eihaOwnerId: number;
  /** リトル・マック KOゲージ (本家 Power Meter): 0..100。100 で MAX。
      受けるダメージ 1% = +1、与えるダメージ 1% = +0.3 (addKoGauge)。
      MAX から 240F の猶予があり、猶予後にタンブル (KB 80 超) させられると消失。
      KOアッパーカット使用時・撃墜時・NB 押下時にも消失。 */
  koGauge: number;
  /** KOゲージが MAX になってからの経過フレーム (猶予 240F の計測用)。 */
  koGaugeMaxT: number;
  /** ストレートラッシュのため中。 */
  macLungeCharging: boolean;
  /** ストレートラッシュのためフレーム (0..119。119F でフルチャージ・自動発射)。 */
  macLungeChargeF: number;
  /** ストレートラッシュの早期離し (32F 未満で B を離した): 32F までため続けてから発射する。 */
  macLungeFireAtMin: boolean;
  /** ジョルトブローを空中で使用済み (着地・崖つかみまで再使用不可)。 */
  macJoltAirUsed: boolean;
  /** SDI 禁止 (EWGF 用。本家 §14-9): このヒットストップでは SDI できない。 */
  sdiBlocked: boolean;
  /** アピール中のタイマー */
  tauntT: number;
  /** アピール開始からの経過ティック数 (V-2417-NEW3: 本家は 50F = 100 ティックで
      キャンセル可。tauntT は演出・カズヤのデモンズラース判定用に最後まで残す)。 */
  tauntTicks: number;
  /** 今出しているアピールの方向 (S-2106-18)。未指定は side 扱い。 */
  tauntDir?: "up" | "side" | "down";
  /** アピール攻撃 (カズヤ デモンズラース K-NEW-4): 次に発火するヒット段の添字 */
  tauntHitIdx?: number;
  /** デビルウィングス後に横Bが使えない (K-NEW-7。本家: 着地まで横B不可。着地・
      崖つかみ・つかみ・復帰時に解除) */
  sideBLocked?: boolean;
  /** 急降下中 (下入力で発動。着地・ジャンプ・必殺ワザ・被弾で解除) */
  fastFall: boolean;
  /** 最大落下速度で落下し続けている時間 (秒。196Z3 5-1 P1: 空振り着地の
      軽/重判定用。landing_heavy_frame = 4F 以上で重着地)。 */
  fallFastT: number;
  /** ブリンスタの酸の被弾後無敵 (秒。196Z3 6-10 P2。酸に触れた直後の
      1 秒は再被弾しない)。 */
  acidHitT: number;
  /** このフレームで下を押したか (急降下・足場すり抜けのエッジ検出用) */
  prevDown: boolean;
  /** 方向キーの前フレーム (強攻撃の即発動・初速ダッシュの検出用) */
  prevLeft: boolean;
  prevRight: boolean;
  prevUp: boolean;
  /** 地上で方向を押し続けている時間 (秒)。ダッシュ攻撃の判定に使う */
  runT: number;
  /** はじき入力 (スマッシュ入力。本家のはじき: 方向を素早く押して離し、
      その直後に攻撃する。SMASH_ALL part-rules §2.1-2.2)。押下中の方向と
      押下開始時刻、はじき成立時の方向・スマッシュ受付期限 (fightTime)、
      はじき開始時に走行中だったか。方向＋攻撃の同時押しは、押下エッジが
      窓以内ならスマッシュになる (tempo P1-5。旧はチルトだった)。 */
  flickPressAt: number;
  flickPressDir: "side" | "up" | "down" | null;
  flickDir: "side" | "up" | "down" | null;
  flickReadyUntil: number;
  flickWasRunning: boolean;
  /** 必殺ワザの方向ラッチ (tempo P1-6)。方向を離してから 10F (167ms) 以内
      なら、直前のはじき方向を必殺ワザの方向として使う。スマッシュの
      はじき窓 (横 6F・縦 4F) とは別枠で、flickReadyUntil は変えない。
      キーボードの離散入力 (上を離してから B) の救済。 */
  specialFlickDir: "side" | "up" | "down" | null;
  specialFlickUntil: number;
  /** S-NEW17: 走行記憶がフルラン (初速ダッシュ終了後の走り) だったか。
      ランキャンセル (フルランからの地上技) の判定用。 */
  runMemoryFull: boolean;
  /** S-1106-NEW14: ピボット窓の終了時刻 (fightTime)。本家 Ultimate では
      ピボット攻撃が削除されたため、エンジンはもう記録しない (常に -1)。
      フィールドは FighterState の形状互換 (リプレイ・オンライン) のため残す。
      ピボットつかみは別メカニクスで、この値は使わない。-1 は無効。 */
  pivotUntil: number;
  /** S-1106-NEW14: ピボット窓中の走行速度。ピボット攻撃の削除に伴い未使用
      (常に 0)。フィールドは形状互換のため残す。 */
  pivotMomentum: number;
  /** S-NEW24: 3〜4人乱闘でストックを使い切って脱落した (シミュレーション・
      描画・カメラから除外する)。2人対戦では使わない (決着で試合が終わるため)。 */
  eliminated: boolean;
  /** S-NEW24-B: 脱落したティック (state.frame)。同ティック全員喪失時の
      サドンデス参加判定に使う。-1 = 脱落していない。 */
  eliminatedFrame: number;
  /** S-NEW20: しゃがみ歩き中 (下＋左右で低速移動している)。描画はしゃがみ姿勢のまま。 */
  crawling: boolean;
  /** S-NEW22: 初速ダッシュ中の振り向き (ターンアラウンド) の経過時間 (秒)。
      -1 = 非振り向き中。0〜6F の窓の間は前への勢い (vx) を保ったまま滑り、
      窓中にジャンプすると RAR になる。窓が切れると反対方向へダッシュし始める。 */
  turnaroundT: number;
  /** S-NEW22: ターンアラウンド中の振り向き先の方向 (1 | -1)。0 = なし。 */
  turnaroundDir: number;
  /** S-NEW25: 練習モードのダミー (CPU)。ダメージ固定・無限ストックの対象。 */
  dummy: boolean;
  /** S-0306-NEW16: CPU かどうか (createMatch の players[].isCpu から入る。
      p1/p2 指定の 2 人対戦では false)。ピティ切りふだは CPU には付与しない
      (本家: CPU には発生しない) ための判定に使う。 */
  isCpu: boolean;
  /** 走行記憶: 走行中 (runT > 0.05 かつ歩行速度以上) だった最後の時刻 + 0.15 秒。
      走行中のはじき＋攻撃はダッシュ攻撃になる (本家通り) ため、方向を
      離すと runT/dashing が即リセットされても、走行中だったことを
      少しの間だけ覚えておく (§35)。 */
  runMemoryUntil: number;
  /** 初速ダッシュに入っている。キャラ別 dashFrames を過ぎると走行へ移行し
      解除される。ダッシュ攻撃の判定には使わない (runT・速度で判定する) */
  dashing: boolean;
  /** ダッシュ開始からの経過時間 (秒)。キャラ別ダッシュF (CharacterDef.dashFrames)
      を過ぎると走行へ移行し dashing が解除される (§5)。停止・空中で 0 に戻る */
  dashT: number;
  /** 入力バッファ (秒): 攻撃・シールド・つかみ・必殺のエッジを約 6F (0.1s) 覚え、
      硬直・着地隙明けに実行する (本家と同じ入力バッファ) */
  attackBuffer: number;
  shieldBuffer: number;
  grabBuffer: number;
  specialBuffer: number;
  /** S-0306-NEW10: A+B スマッシュの予約。abSmash ON のときに A+B 同時押し
      (どちらかが押されている間のもう一方の押下) で立つ。攻撃ブロックで消費し、
      方向 (abSmashDir) のスマッシュために入る。バッファ切れ・空中攻撃で消える */
  abSmashQueued: boolean;
  /** S-0306-NEW10: A+B スマッシュの方向 (押下時の入力方向。無方向は "neutral" で
      前スマッシュになる) */
  abSmashDir: "side" | "up" | "down" | "neutral";
  /** 最後に攻撃ボタンを押した時刻 (fightTime。EWGF のジャストフレーム判定用。
      本家: ↘の1F前・同時・1F後の3F窓)。-1 = 未入力。 */
  attackEdgeAt: number;
  /** 着地隙 (秒)。着地時に攻撃中だった場合に設定され、行動を封じる */
  landingLag: number;
  /** すり抜け足場を降りる猶予 (秒)。この間はすり抜け足場に乗らない */
  dropThrough: number;
  /** すり抜け降りの下入力バッファ残り (秒。S-2106-24。本家 pass_flick_y = 6F。
      下入力の立ち上がりから 6F の間、すり抜け足場に着地すれば降りられる) */
  downBuffer: number;
  /** すり抜け降りのしゃがみ 1F が進行中 (S-2106-24。本家 squat_pass_frame = 1F。
      true の間は行動不能で、次ティックに実際に降りる) */
  passDropPending: boolean;
  /** すり抜け降り後の行動ロック残り (秒。S-2106-24。本家
      pass_to_ground_attack_frame = 2F。降りた後 2F は攻撃できない) */
  passLagT: number;
  /** 立っている足場の state.platforms での添字 (-1 = なし) */
  groundPlatform: number;
  respawn: number;
  /** KO の種類 (CAMERA §33): 上ブラスト越えは Star / Screen をランダムで、横・下はブラスト KO。
      UI が復活までの演出を分ける。復活完了時に null に戻す。 */
  koKind: "star" | "screen" | "blast" | null;
  /** KO された位置 (ワールド座標)。UI が Star KO の星を描くために読む。 */
  koX: number;
  koY: number;
  flashing: number;
  /** 直近の被弾が電撃属性だったか (EWGF・龍の昇り蹴り・魔神拳)。UI が青い稲妻を出すために読む。スナップショットにも流れる。 */
  lastHitElectric: boolean;
  /** 直近の被弾のヒット火花の属性 (V-SP1)。flame/darkness/slash/magic/electric、無属性は null。UI が火花の色・形を分けるために読む。 */
  lastHitEffect: HitEffect | null;
  /** 直近のヒットが致命 (KO が決まる威力) だったか (N-0906-A)。 */
  lastHitDeadly: boolean;
  /** 直近のヒットの吹っ飛び方向 (画面座標のラジアン。飛んでいないときは null) (N-0906-B)。 */
  lastHitAngleRad: number | null;
  /** 直近のヒットの試合時刻 (オンラインで直近ヒットかどうかを判定するため。N-0906-A/B)。 */
  lastHitAt: number;
  lastHitBy: number | null;
  /** 直近の入力ジャンプ保持 */
  jumpBuffer: number;
  /** 直近の jumpBuffer がタップジャンプ (上はじき) 由来か。ジャンプスクワット中の
      上攻撃キャンセル (JC) はタップジャンプ由来のジャンプだけに適用する
      (ジャンプボタン由来は意図したジャンプのため、攻撃は従来通り空中攻撃の
      予約になる。スマッシュ入力のキャンセルは由来を問わない)。 */
  jumpFromTap: boolean;
  /** このフレームで押されたか (入力のエッジ検出用) */
  prevAttack: boolean;
  prevJump: boolean;
  prevShield: boolean;
  prevSpecial: boolean;
  prevGrab: boolean;
  prevTaunt: boolean;
  /** スマッシュのため中 */
  smashCharge: { kind: AttackKind; t: number } | null;
  koCount: number;
  /** 撃墜した回数 (KO 数。結果画面用。P1)。koCount は落とされた回数 (落下数) */
  kos: number;
  dealt: number;
  /** 素ダメージの累計 (C-2106-NEW1: 片翼ポイントの減算基準。1v1 の 1.2 倍・
      翼の 1.3 倍・ステイル等を含まない。dealt と同じ箇所で加算する)。 */
  dealtRaw: number;
  taken: number;
  /** S-0306-NEW19: コンボカウンタ (本家トレーニングモードのコンボ数・与ダメージ表示
      のエンジン側)。現在のコンボのヒット数・合計ダメージ・相手 id・最後のヒット時刻。
      applyHit で連鎖 (相手がヒットストゥン中のまま同じ相手に当てた場合) し、
      tickOnce で相手が行動可能になって着地したら 0 に戻す。投げ・パンメル・
      シールドヒットは数えない (直接攻撃のヒットのみ)。UI は training 時に読む */
  comboHits: number;
  comboDamage: number;
  comboVictimId: number;
  comboLastHitT: number;
  /** N-QP-FSITEM: FSメーターの蓄積量 (0..100。100 = 満タン・待機状態。
      本家 SmashWiki「Final Smash Meter」: 2000pt で満タン、与えた 1% = 3pt、
      受けた 1% = 9pt、自然回復 1pt/15F。必殺技自体は未実装のため満タンでも
      発動しない (土台のみ)。 */
  fsMeter: number;
  /** N-FS-DRAIN: 満タン (100) になってからの経過時間 (秒)。20 秒で枯渇する
      (本家 SmashWiki「Final Smash Meter」v4.0.0〜)。 */
  fsFullT: number;
  /** N-FS-TRIGGER: FSメーター満タンで待機中 (切りふだを使える状態)。
      切りふだ技そのものは未実装のため、FS-NEW2 暫定として待機中の必殺は
      通常の必殺に通し、メーターは消費しない (枠組みは待機管理のみ)。 */
  fsStandby: boolean;
  /** N-FS-TRIGGER: 切りふだの発動回数 (枠組みのみの集計。技は未実装のため
      結果画面には「（発動は未実装）」付きで表示する。FS-NEW10)。 */
  fsUsed: number;
  /** N-FS-TRIGGER: 発動直後のウィンドウ (秒。>0 の間は発動中として
      オンラインのポーズ制御が参照する)。正式な切りふだ実装時に発動処理が
      立てる。現状は設定元がないため常に 0 (FS-NEW2 暫定)。 */
  fsTriggerT: number;
  /** N-QP-TEAM: 所属チーム (-1 = チームなし、0 = 赤チーム、1 = 青チーム)。
      チーム戦の味方/敵の区別・チーム勝敗の土台。 */
  team: number;
  /** 攻撃を出した回数 (結果画面の命中率用。tickOnce で攻撃オブジェクトの
      新規生成を数える。投げ・パンメルは含まない)。 */
  attacksThrown: number;
  /** ヒットした攻撃の回数 (同上。atk.hits が初めて true になった回数。
      飛び道具のヒットは含まない — 攻撃オブジェクトと紐付けできないため)。 */
  attacksHit: number;
  /** 1 発の最大与ダメージ (結果画面用。dealt を加算する全 6 箇所で更新)。 */
  maxHitDealt: number;
  /** 地上にいた合計時間 (秒。結果画面の地上/空中時間用)。 */
  groundTime: number;
  /** 空中にいた合計時間 (秒。同上)。 */
  airTime: number;
  /** N-RESULT-MISSING: 回復量 (結果画面の「回復量」用。毎ティックのダメージ減少分を
      集計する (V-2209-NEW6)。現状は回復手段がエンジンに存在しないため常に 0)。 */
  totalHeal: number;
  /** V-1706-NEW10: 一度でもダメージを受けたか (ダメージメーターの小数点シフト用。
      本家 Damage meter: 一度でもダメージを受けると小数点セパレータが上にずれた
      ままになる。ストックを失っても 0% に回復しても戻らない)。 */
  everDamaged: boolean;
  /** V-2209-NEW6: 回復量の集計用の前ティックのダメージ (内部用)。 */
  prevDamage: number;
  /** N-RESULT-MISSING: 最高蓄積% (結果画面の「最高蓄積」用)。 */
  peakDamage: number;
  /** N-RESULT-MISSING: 最長ふっとばし距離 (m。結果画面の「ふっとばし距離」用)。
      換算は LAUNCH_PX_PER_METER (マリオ身長 78px ≒ 1.55m から 1m ≒ 50px)。
      本家は m 表示だが換算値は SmashWiki にないため xcord の近似値 (#28-9)。 */
  maxLaunchDist: number;
  /** N-RESULT-MISSING: ふっとばし計測中か (内部用)。 */
  launching: boolean;
  /** N-RESULT-MISSING: ふっとばし開始位置 (内部用。null = 計測中でない)。 */
  launchStartX: number | null;
  launchStartY: number | null;
  /** N-RESULT-MISSING: 最後に攻撃を出した試合時刻 (秒。最長無攻撃時間用)。 */
  lastAttackAt: number;
  /** N-RESULT-MISSING: 最長無攻撃時間 (秒。結果画面用)。 */
  longestNoAttack: number;
  /** スティーブの素材 (本家 §4。開始時: 土 36・木 18・鉄 3・レッドストーン 2/3)。 */
  steveMats: SteveMats;
  /** スティーブのツール (本家 §4)。tier "fist" = 耐久切れで素手。durability 0..100。 */
  steveTool: SteveTool;
  /** エリトラ滑空の残り時間 (秒。0 = 滑空中でない。本家 §2)。 */
  steveElytraT: number;
  /** エリトラ滑空の固定方向 (始動時に決める。null = 滑空中でない。内部用)。 */
  steveElytraDir: { x: number; y: number } | null;
  /** トロッコに乗っているか (本家 §1)。 */
  steveRiding: boolean;
  /** エリトラ滑空が終わった後の自由落下 (本家 §2。着地・がけつかまりで解除。内部用)。 */
  steveFreefall: boolean;
  /** 採掘の進行位置 (本家 §4: 中断しても素材列の位置は保持、KO でリセット。内部用)。 */
  steveMineIdx: number;
  /** トロッコに捕まっている (捕まえたトロッコの id。null = 自由。内部用)。 */
  cartCaptive: number | null;
  /** 崖から手を離した後、着地するまでブロックを置けない残り時間 (秒。本家 §4。内部用)。 */
  steveBlockLock: number;
};

export type HitEvent = {
  attacker: number;
  victim: number;
  damage: number;
  x: number;
  y: number;
  kb: number;
  heavy: boolean;
  /** 吹っ飛び方向 (画面座標のラジアン。N-0906-B)。実際に飛んでいるときだけ付く。 */
  angleRad?: number;
  /** 致命エフェクト (N-0906-A): KO が決まる威力の攻撃。 */
  deadly?: boolean;
  /** パリィしたヒット。 */
  parry?: boolean;
  /** 電気属性のヒット (EWGF 等。UI が青い稲妻を描く用) */
  electric?: boolean;
  /** ヒット火花の属性 (V-SP1)。UI が火花の色・形を分ける用。無属性は未指定 */
  effect?: HitEffect;
};

export type KoEvent = { fighter: number; by: number | null; x: number; y: number; kind: "star" | "screen" | "blast" };

/** 観客の反応 (R-1706-NEW2。本家 SmashWiki「Crowd」)。drainEvents が試合の
    節目で出す。UI が音を鳴らす用。
    cheer = 歓声 (GO!直後・高ダメージ・大きく遅れている時)、gasp = どよめき
    (吹っ飛ばされて崖際へ生還)、big = 大歓声 (1撃で複数人に大ダメージ・
    複数人同時KO)。名前チャントの音声はキャラごとの素材が必要なため現状は
    なく、チャントが起きる場面では cheer で代用する (要音声素材・未対応)。 */
export type CrowdEventKind = "cheer" | "gasp" | "big";
export type CrowdEvent = {
  kind: CrowdEventKind;
  reason: "go" | "ledge" | "multi" | "high-damage" | "behind";
};

/** 観客の反応の帳簿 (drainEvents 内で使う。UI からは読まない)。
    配列はファイターの添字で引く。lastCrowdAt は fightTime。 */
type CrowdBookkeeping = {
  /** GO! 直後の歓声を出したか */
  goCheered: boolean;
  /** 最後に観客の反応 (cheer/gasp/big) を出した fightTime */
  lastCrowdAt: number;
  /** 前ステップの崖つかみ状態 (添字ごと) */
  ledgePrev: boolean[];
  /** 吹っ飛ばされて場外に出たままか (添字ごと。着地・復活・崖つかみで消える) */
  launched: boolean[];
  /** 前ステップの蓄積% (添字ごと。高ダメージ到達の立ち上がり検出用) */
  prevDamage: number[];
  /** 最後に高ダメージ歓声を出した fightTime (添字ごと) */
  highDmgAt: number[];
  /** 現在「大きく遅れている」か (添字ごと) */
  behind: boolean[];
  /** 最後に遅れ歓声を出した fightTime (添字ごと) */
  behindAt: number[];
};

export type ShieldBreakEvent = { fighter: number; x: number; y: number };

/** 受け身の発生 (種類と位置)。UI が受け身の演出 (フラッシュ等) を描く用 */
export type TechEvent = { fighter: number; kind: "inplace" | "roll" | "rollFwd" | "rollBack" | "wall" | "ceiling"; x: number; y: number };

/** 地面に落ちている王冠 (本家 Crownerang の落とし物)。x/y は中心座標。
    life = 頭に戻るまでの残り時間 (本家は地面で 12 秒)。grounded = 地面に着いた。
    armT = 拾えるようになるまでの猶予 (秒)。被弾で落とした本人がその場で
    拾い直すのを防ぐ (落とした王冠は少し弾き飛ばされてから拾える)。 */
export type CrownItem = {
  x: number; y: number;
  vx: number; vy: number;
  ownerId: number;
  life: number;
  grounded: boolean;
  armT: number;
};

/** R.O.B. のジャイロの落とし物 (王冠の CrownItem と同型)。
    発射したジャイロが消えたときにでき、拾って投げることができる (本家と同じ)。
    静止中は触れると 5%。 */
export type GyroItem = {
  x: number; y: number;
  vx: number; vy: number;
  ownerId: number;
  /** ため量 0..1 (発射時のチャージ。投げダメージに使う)。 */
  charge: number;
  life: number;
  grounded: boolean;
  armT: number;
  /** 接触ダメージの再ヒット猶予 (ファイター id → 最後に当てた fightTime)。 */
  hitAt: Record<number, number>;
};

/** リンクのリモートボムの落とし物 (L-NEW-2。王冠の CrownItem と同型)。
    発射した爆弾が壁に当たったときにでき、拾って投げることができる (本家と同じ)。
    fuseT = 信管の残り時間 (秒。0 でその場で爆発する)。 */
export type BombItem = {
  x: number; y: number;
  vx: number; vy: number;
  ownerId: number;
  fuseT: number;
  grounded: boolean;
  armT: number;
};

/** スティーブの素材 (本家 STEVE_SPEC §4)。redstone は 1/3 単位で数える
    (本家でレッドストーンは 3 分の 1 ずつ消費される。開始時は「2/3」= 2 単位)。
    上限: 土・木・石・鉄は各 100、金 12、ダイヤ 5、レッドストーン 15。 */
export type SteveMats = { dirt: number; wood: number; stone: number; iron: number; gold: number; diamond: number; redstone: number };

/** スティーブのツール (本家 §4)。tier "fist" = 耐久切れで素手。durability 0..100。 */
export type SteveToolTier = "wood" | "stone" | "iron" | "gold" | "diamond" | "fist";
export type SteveTool = { tier: SteveToolTier; durability: number };

/** スティーブのブロック (本家 §4)。座標は左上＋w/h (UI との約束)。
    hp = 耐久 (土 8・木 12・石 16・鉄 20)。material = 素材名。
    owner / seq は内部用 (上限 8 個のとき古いものから消す)。 */
export type SteveBlock = { x: number; y: number; w: number; h: number; hp: number; material: string; owner?: number; seq?: number; hitCd?: number };

/** スティーブの TNT (本家 §3)。座標は中心 (UI との約束)。fuseT = 爆発までの残り時間 (秒)。
    owner = 置いたスティーブの state.fighters での添字 (0/1)。
    vy / grounded / plate / armed / dmgTaken / byPlate / stepper / hitCd は内部用。 */
export type SteveTnt = { x: number; y: number; fuseT: number; owner: number; vy?: number; grounded?: boolean; plate?: boolean; armed?: boolean; dmgTaken?: number; byPlate?: boolean; stepper?: number | null; hitCd?: number };

/** スティーブのトロッコ (本家 §1)。座標は中心 (UI との約束)。vx = 横速度、hp = 耐久 8.4。
    rider = 乗っているファイターの state.fighters での添字 (null = 空)。
    owner / id / mounts / hitCd / captive / captiveT / poweredT / railAcc / railLeft /
    grounded / dir / capCount / vy は内部用。 */
export type SteveCart = { x: number; y: number; vx: number; hp: number; rider: number | null; owner?: number; id?: number; mounts?: number; hitCd?: number; captive?: number | null; captiveT?: number; poweredT?: number; railAcc?: number; railLeft?: number; grounded?: boolean; dir?: 1 | -1; capCount?: number; vy?: number; stopT?: number; ageT?: number };

/** スティーブの作業台 (本家 §4)。座標は中心 (UI との約束)。hp = 耐久 30。
    owner / vy / hitCd は内部用。 */
export type SteveBench = { x: number; y: number; hp: number; owner?: number; vy?: number; hitCd?: number };

export type Projectile = {
  id: number;
  owner: number;
  kind: ProjectileKind;
  x: number; y: number;
  vx: number; vy: number;
  damage: number; baseKb: number; growthKb: number; lift: number;
  radius: number;
  life: number;
  gravity: number;
  /** ブーメランが戻り中 */
  returning?: boolean;
  /** ブーメラン: スマッシュ投げか (C-L1。本家: 1.2倍・射程延長。総飛行 165F) */
  smashThrow?: boolean;
  /** 王冠 (crown) の持ち主クルールの fighter id。誰が投げたか (owner) とは別に、
      崖外に落ちた・拾われた王冠が誰の頭に戻るかを決める。 */
  crownOwner?: number;
  /** 王冠が既に当てた相手の id 一覧 (本家: 王冠は飛びながら複数回当たるため、
      同じ相手には 1 投げにつき 1 回だけ当たる)。 */
  hitIds?: number[];
  /** 命中率の数え済み (tempo P0-3)。1 発につき attacksHit を 1 回だけ数える */
  hitCounted?: boolean;
  /** 反射された弾 (tempo P0-3)。反射後のヒットは反射した側の命中率にしない */
  reflected?: boolean;
  /** 爆弾の信管 (秒) */
  fuse?: number;
  /** 爆風の半径 (px。C-L2: リンクのリモートボムは本家約 82px。未指定 = 110) */
  blastRadius?: number;
  /** 自分にも当たる (ピカチュウのかみなり) */
  hitsOwner?: boolean;
  /** 電気属性 (ヒットラグ 1.5 倍) */
  electric?: boolean;
  /** ヒット火花の属性 (V-SP1)。飛び道具の発生時に spec から写す */
  effect?: HitEffect;
  /** 陳腐化の対象ワザ (必殺ワザの飛び道具など)。未指定なら陳腐化しない */
  staleKind?: AttackKind;
  /** シールド削りボーナス (NEW_CHARS N9。シールド値への加算分) */
  shieldBonus?: number;
  /** ホーミングの残り時間 (秒。サムスのホーミングミサイル用。NEW_CHARS N8)。
      0 になるまで最も近い相手へ弱く操舵する */
  homeT?: number;
  /** ヨッシーのタマゴのバウンド回数 (NEW_CHARS N6。2 回まで) */
  bounces?: number;
  /** デビルブラスター (カズヤ NB・上投げ。kind は描画のため "blaster" のまま
      だが、UI はこのフラグで太い多層ビームを描き分ける。反射されても残る
      (反射は owner だけを書き換えるため)。フォックスのブラスターは未設定) */
  devil?: boolean;
  /** 飛び道具の発生位置 x (C-MA2: ファイアボールの距離減衰。発生位置からの距離で
      ダメージが変わる。未指定時は現在位置 = 減衰なし) */
  spawnX?: number;
  /** かみなりの雲の y 座標 (ピカチュウ §4: 雲の判定がメテオ。雲の近くで
      当たった相手はメテオになる。未指定 = 雲なし) */
  cloudY?: number;
  sliding?: boolean; // でんきショックの地上滑走中 (P-9)。true の間は重力 0・vy 0 で足場上面を走る。
  airFired?: boolean; // 空中で発射した飛び道具か (P-18)。でんきショックの空中 4.8% 判定に使う。
  /** ヒットラグ倍率 h (C-MA2: ファイアボールは 0.6 倍。未指定 = 1.0) */
  hitlagMult?: number;
  /** 吹っ飛び角度 (度。砲弾 60° など。未指定時は既定 33.7° + lift) */
  angleDeg?: number;
  /** シールドストゥン倍率 m (196Z3 5-2。未指定時は 1.0) */
  shieldstunMult?: number;
  /** 砲弾が落下モードか (196Z3 2-3。壁・相手ヒット後に落下し、判定を維持する) */
  falling?: boolean;
  /** 砲弾が床に着いて静止したか (196Z3 2-3。着いて約 30F 後に消える) */
  landed?: boolean;
  /** 吸引で撃ち返した砲弾か (196Z3 2-1。撃ち返した直後は吸引で再吸収
      されないよう、吸引ループがこの弾を飛ばす。遠くまで逃げたら外れる) */
  reshoot?: boolean;
  reflectable: boolean;
  /** 直接飛び道具 (S-DP1): 本家で直接扱いの弾 (カービィのファイナルカッターの波)。
      パリィ時は防御側 +8F (間接は -1F)。未指定 = 間接。 */
  direct?: boolean;
  /** 貫通 (K-NEW-10。デビルブラスター。本家: 複数の相手を貫通する。
      通過するたびにダメージが減衰する。hitIds で同じ相手への再ヒットを防ぐ) */
  pierce?: boolean;
  /** 貫通の減衰表 (K-NEW-10b。デビルブラスターのみ: [0.75, 0.5] =
      2人目 0.75倍・3人目 0.5倍。未指定 = 従来の 0.8 倍/回)。 */
  pierceDecay?: number[];
  /** リンクのリモートボムの持ち主 (L-NEW-2。投げた人とは別。誰が投げても
      Link の爆弾のままで、Link だけが起爆でき、壁に当たってもアイテムになる。
      サムスのボムには付かない)。 */
  bombOwnerId?: number;
  /** ブーメラン: 回避曲がりの残り時間 (秒。L-NEW-3)。 */
  dodgeCurveT?: number;
  /** ブーメラン: 回避曲がりの方向 (L-NEW-3。1 = 右、-1 = 左)。 */
  dodgeDir?: number;
  /** フレアの爆発段 (本家)。火の玉の接触後に段階的に爆発する。 */
  explodeStages?: { delayF: number; damage: number; baseKb?: number; growthKb?: number; fixedKb?: number; angleDeg?: number; carry?: boolean }[];
  /** フレアの爆発の接触時刻 (fightTime。段の遅延はここからの相対)。 */
  explodeT0?: number;
  /** フレアの爆発の次に発火する段の時刻 (fightTime)。 */
  explodeAt?: number;
  /** フレアの爆発の次に発火する段の番号 (0 から)。 */
  explodeIdx?: number;
  /** フレアの爆発の中心 x (接触時の火の玉の位置)。 */
  explodeX?: number;
  /** フレアの爆発の中心 y。 */
  explodeY?: number;
  /** シャドウフレア: サージのヒット時に付けるスフィアの数 (ためで 0/2/3)。 */
  sphereCount?: number;
  /** ジャイロ: 発射時のため量 0..1 (消えたときにできるアイテムの charge)。 */
  gyroCharge?: number;
  /** ジャイロ: 拾って投げたもの (消えたときにアイテムにならない。本家: 投げた
      ジャイロはほぼ即座に消滅する)。 */
  gyroThrown?: boolean;
  /** ジョーカー ガン: 中距離ダメージ (近距離は damage、遠距離は dmgFar)。 */
  dmgMid?: number;
  /** ジョーカー ガン: 遠距離ダメージ。 */
  dmgFar?: number;
  /** ひるみなし (C-F5 ブラスター。本家: ダメージだけ入り、ふっとび・
      ヒットストゥン・ヒットラグなし) */
  flinchless?: boolean;
};

/** ステージの風船 (G-STAGE-NEW11。すま村・タウンアンドシティ)。見た目のみ。
    x/y は中心座標。t は出現からの経過 (秒)。アイテムは付けない
    (アイテム自体が未実装のため)。 */
export type StageBalloon = { x: number; y: number; vx: number; t: number; id: number };

export type MatchState = {
  stageId: string;
  /** ライブの足場一覧 (動く足場の現在位置を含む)。描画側は getStage() の
      静的な足場ではなくこちらを読むこと (動く足場の見た目と判定が一致する) */
  platforms: StagePlatform[];
  /** 変形の基準足場 (動く足場の位置計算用。変形で差し替える。UI の Ω/戦場化が
      入った場合は transformDisabled を立てて差し替えない) */
  basePlatforms: StagePlatform[];
  /** 現在の変形フォームID (null = 基本形)。UI表示用 */
  transformForm: string | null;
  /** 変形が無効化されたか (Ω/戦場化フォームが適用された場合。初回ティックで検出) */
  transformDisabled: boolean;
  /** 変形の初回検出が済んだか (内部用) */
  transformInitDone: boolean;
  /** 現在のフォームの地上トラクション倍率 (PS2 Ice は 0.3)。1 = 通常 */
  stageFrictionMult: number;
  /** 風の向き (ドリーランド。UI表示用): -1 = 左向き、0 = 無風、+1 = 右向き */
  windDir: number;
  /** 試合シード (S-NEW28/29。決定論的)。ドリーランドの風向き・PS2 電気形態の
      足場の左右をサイクルごとに決める。createMatch で opts.matchSeed か
      deriveMatchSeed (設定から導出) で決まる。オンライン両端で同じ値。 */
  matchSeed: number;
  /** PS2 電気形態に入った回数 (S-NEW29)。入るたびに 3 つ目足場の左右を
      matchHashBit(matchSeed, count) で決める。 */
  transformElectricCount: number;
  /** ドリーランドの風向きのラッチ (G-STAGE-NEW2)。サイクル開始時に左右の
      ファイター数を数えて決め、サイクル中は不変。windCycle = ラッチ済みの
      サイクル番号 (-1 = 未ラッチ)、windDirLatched = その向き。 */
  windCycle: number;
  windDirLatched: number;
  /** 風船 (G-STAGE-NEW11。すま村・タウンアンドシティ)。見た目のみ。
      balloonCycle = 出現抽選済みの 20 秒区間の番号 (-1 = 未抽選)。 */
  balloons: StageBalloon[];
  balloonCycle: number;
  /** ブリンスタの酸 (196Z3 6-10 P2。本家: 地震→酸が上昇・滞留・下降を繰り返す。
      触れると 14%・上へのふっとび。サイクルは決定論的 (オンライン同期のため
      Math.random 不使用)。UI は acidY / acidPhase を読んで描く。 */
  acidPhase: "idle" | "quake" | "rise" | "hold" | "fall";
  /** 現在フェーズの経過 (秒) */
  acidT: number;
  /** 酸の水面 y (px。平常 668 = 描画の溶岩プールと同じ高さ) */
  acidY: number;
  /** 今回の上昇目標 y (px。600 / 500 / 340 のローテーション) */
  acidPeakY: number;
  /** サイクル回数 (ピーク/休止のローテーション用) */
  acidCycle: number;
  /** 次の地震までの残り (秒。idle フェーズで使う) */
  acidNextRise: number;
  fighters: FighterState[];
  time: number;
  frame: number;
  over: boolean;
  winner: number | null;
  /** 時間切れで勝敗が決まった (仕様編 §2: 同点のみサドンデス。UI は「時間切れ」と表示する) */
  timeoutWin: boolean;
  hitEvents: HitEvent[];
  koEvents: KoEvent[];
  /** 観客の反応の帳簿 (R-1706-NEW2。drainEvents が使う。なければ遅延初期化する)。
      試合の進行には影響しない (観測のみ)。 */
  crowd?: CrowdBookkeeping;
  /** 自滅数 (スロット別。結果画面の SDs 表示用。138)。
      lastHitBy が自分 or null の KO で加算する。3〜4人乱闘では人数分。 */
  sds: number[];
  /** 最終撃墜時の被害者の蓄積% (結果画面用。KO 確定時に更新)。 */
  lastKoDamage: number;
  /** 最終撃墜されたスロット (0/1。-1 = まだ撃墜なし)。 */
  lastKoSlot: number;
  /** リプレイ記録中か (138)。UI が試合開始時に true にし、終了時に読む。
      既定 false。記録は入力ペア＋ティック数のみ (CPU の Math.random は対象外)。 */
  recording: boolean;
  /** リプレイ記録 (138): stepMatch 1 回の呼び出し分の (入力ペア＋進んだティック数)。
      a/b は FighterInput のコピー (UI 側の InputState と同じ形)。
      N-REPLAY-ONL2-2: 3人以上は {inputs} の形も取る (2人対戦の {a, b} は後方互換)。 */
  replayFrames: Array<{ a: FighterInput; b: FighterInput; n: number } | { inputs: FighterInput[]; n: number }>;
  /** 採掘で素材を得た瞬間のポップ (138): UI が読んでスティーブの頭上に
      素材アイコンを流すエフェクトを描く。at は state.frame。古いものは 100 件で切る。 */
  steveMinePops: Array<{ mat: string; at: number }>;
  shieldBreaks: ShieldBreakEvent[];
  /** 受け身の発生履歴 (UI が受け身演出を描く用)。drainEvents で消費する */
  techEvents: TechEvent[];
  projectiles: Projectile[];
  /** 地面に落ちている王冠 (本家 Crownerang の落とし物)。誰でも拾って投げられる。
      ownerId = 元のクルールの fighter id (崖外・12 秒経過でその頭に戻る)。
      UI はこれを読んで落ちている王冠を描く。 */
  crownItems: CrownItem[];
  /** R.O.B. のジャイロの落とし物一覧 (王冠と同型)。 */
  gyroItems: GyroItem[];
  /** リンクのリモートボムの落とし物一覧 (L-NEW-2。王冠・ジャイロと同型)。
      UI はこれを読んで落ちている爆弾を描く。 */
  bombItems: BombItem[];
  /** スティーブの設置物 (本家 STEVE_SPEC §1-§4。UI が読む)。
      ブロックは左上＋w/h、トロッコ・TNT・作業台は中心座標。
      steveCarts[].rider は乗っているファイターの state.fighters での添字 (null = 空)。
      steveTnts[].owner は置いたスティーブの state.fighters での添字。 */
  steveBlocks: SteveBlock[];
  steveTnts: SteveTnt[];
  steveCarts: SteveCart[];
  steveBench: SteveBench | null;
  /** 作業台が壊れた後の再出現待ち (内部用。owner = 持ち主のスティーブの添字、t = 残り秒)。 */
  steveBenchRespawn: { owner: number; t: number } | null;
  /** トロッコの採番用 (内部用)。 */
  steveCartId: number;
  /** ブロックの採番用 (内部用)。 */
  steveBlockSeq: number;
  /** 画面の揺れ (0..1)。描画側が減衰させる */
  shake: number;
  /** 「3, 2, 1, GO!」のカウントダウン (秒)。0 になると試合開始 */
  countdown: number;
  /** "GO!" 表示の残り時間 */
  goTimer: number;
  /** 試合開始からの経過時間 (サドンデス判定用) */
  fightTime: number;
  /** 制限時間 (秒)。0 = なし */
  timeLimit: number;
  /** 体力制 (O-HP) の 1 ストックあたりの HP。0 = 通常の % 制。
      本家のクイックプレイ優先ルールは 100/150/200/250/300。 */
  staminaHp: number;
  /** N-QP-FSITEM: FSメーターの ON/OFF (本家: ルールのトグル)。 */
  fsMeterOn: boolean;
  /** N-QP-FSITEM: アイテムの ON/OFF (本家: ルールのトグル)。アイテム本体は
      未実装のため、ON でもアイテムは出ない (土台のみ)。 */
  itemsOn: boolean;
  /** N-QP-TEAM: チーム戦 (2v2) かどうか。ON のとき各ファイターの team で
      味方/敵を区別する。 */
  teamMode: boolean;
  /** S-2211-02: ふっとび率 (本家 Launch rate。既定 1.0。0.5〜2.0。
      全ふっとびに掛ける。固定ふっとび (set KB) には掛けない)。 */
  launchRate: number;
  /** S-2211-03: ステージハザード ON/OFF (既定 ON。OFF なら PS2 の変形と
      ドリーランドの風と移動足場 (S-0306-NEW15) を止める。T&C は本家通り
      変形だけ続く (G-STAGE-NEW6)。ブリンスタの酸は対象外)。 */
  hazardsOn: boolean;
  /** N-TEAM-ATK: 味方攻撃 (フレンドリーファイア) の ON/OFF。本家
      SmashWiki「Team Battle」: 既定はオフ。オンラインのチーム戦は常にオフ
      (クイックプレイはオフ固定。コード対戦は作成者が選べる)。 */
  teamAttack: boolean;
  /** 1v1 ダメージ倍率 (false = 無効。テスト用。既定 true) */
  v1Mult: boolean;
  /** タップジャンプ (S-CTL1 / 本家: 上入力でジャンプする。既定 true)。
      false のときは上入力は方向だけになり、ジャンプはジャンプボタン専用 */
  tapJump: boolean;
  /** スティック感度 (S-CTL1 / 本家: はじき判定の窓を変える。低 0.5・中 1・高 1.5。
      中は横 6F・縦 4F。低は 3F/2F、高は 9F/6F。既定 1) */
  stickSensitivity: number;
  /** S-0306-NEW10: A+B スマッシュ (本家 SmashWiki「Controls」: 「Other Settings」
      で A+B 同時押しによるスマッシュ攻撃を ON/OFF できる。既定は OFF)。
      ON のとき A+B 同時押しで方向のスマッシュために入る。UI の設定画面から
      切り替える (エンジン側は判定のみ)。 */
  abSmash: boolean;
  /** S-0306-NEW19: 練習モードで判定 (ヒットボックス) 表示をするか。エンジン側は
      getActiveHitboxes() で判定円を返す。描画は UI 側 (UIフォローアップ待ち)。 */
  trainingShowHitbox?: boolean;
  /** S-NEW25: 練習モード (時間無制限・ダミー CPU・無限ストック)。 */
  training?: boolean;
  /** S-NEW25: 練習モードでダミーのダメージを固定するか。 */
  trainingFixedDamage?: boolean;
  /** S-NEW25: 練習モードでダミーに設定するダメージ (0〜999)。 */
  trainingDamage?: number;
  /** S-NEW24: 3〜4人乱闘用のスポーン全員分 (P1/P2 は stage.spawns と同じ、
      P3/P4 は主足場の中央 ±90)。復活時もここから取る。 */
  matchSpawns?: Vec2[];
  suddenDeath: boolean;
  /** ブラストゾーンの縮小率 (サドンデスで 0.72。サドンデス中は 1.0 から徐々に縮む) */
  blastScale: number;
  /** ブラストライン (KO 判定) の縮小率 (C-NEW-8): blastScale と同じ 1.0 → 0.72 だが
      縮小開始が 75F 遅い (カメラのズームは blastScale で 660F 完了、ブラストは 735F 完了)。
      KO 判定・レーダー・ルーペはこちらを使う。カメラ・ヴィネットは blastScale のまま */
  blastLineScale: number;
  /** サドンデス開始からの経過時間 (スクリーンシュリンク・ボブ-omb用) */
  suddenDeathT: number;
  /** スーパーサドンデス (S-2106-15。本家: 特殊乱闘の独立モード)。
      R-1906-NEW11: 開始時は通常の試合 (0%) で、全員 1 ストック到達で
      縮小が始まる (superSuddenActive)。createMatch の superSudden で指定する。 */
  superSudden: boolean;
  /** スーパーサドンデスで画面縮小するか (既定 true)。UI のトグルで変える。 */
  superSuddenShrink: boolean;
  /** スーパーサドンデスでボブ-omb を落とすか (既定 true)。UI のトグルで変える。 */
  superSuddenBobombs: boolean;
  /** R-1906-NEW1: サドンデス開始時の参加者 (fighter id 一覧。null = 未開始)。
      S-SD4 の勝者選出はこの参加者に限定する (サドンデス前に脱落した者は
      勝者にならない。サーバー側が読む suddenDeathParticipants と同型)。 */
  suddenDeathParticipants: number[] | null;
  /** R-1906-NEW11: スーパーサドンデスが本格化したか (全員 1 ストック到達で
      true。開始時は false で通常の試合として始まる)。 */
  superSuddenActive: boolean;
  /** R-1906-NEW4: アンダードッグブーストの ON/OFF (本家 Rules「Underdog Boost」)。
      ブースト量は出典に数値なし・暫定値 (与ダメージ x1.10・ふっとび x1.05)。 */
  underdogBoost: boolean;
  /** R-1906-NEW3: ダメージハンデ (スロット順の開始時ダメージ 0〜300%。
      空 = 全員 0%。Auto は未実装のため残課題)。 */
  handicaps: number[];
  /** ボブ-omb (サドンデス 14 秒後に落下。null = なし。UI が描画する) */
  bobOmb: { x: number; y: number; vy: number } | null;
  /** ボブ-omb を既に落としたか (1 試合に 1 回だけ) */
  bobOmbSpawned: boolean;
  /** スローモーションの残り時間 (決着 KO 時) */
  slowmoT: number;
  /** stepMatch の端数時間アキュムレータ (秒。tempo P0-1)。STEP 未満の端数
      を次呼び出しへ持ち越し、スロー中 (0.35倍) のフリーズを防ぐ。 */
  stepRemainder: number;
  /** KO ズームの中心と残り時間 (t0 = 開始時の残り時間。UI の立ち上がり用) */
  koZoom: { x: number; y: number; t: number; t0?: number } | null;
  /** スペシャルズーム (NEW_CHARS N11): ファルコンパンチのヒット時のみ。
      UI は t > 0 の間、x, y を中心にズームして描く (描画実装は別バッチ) */
  specialZoom?: { x: number; y: number; t: number } | null;
  /** フィニッシュズーム (CAMERA §33): 勝利確定 KO が予測されたヒットの瞬間に立つ。
      UI が読んで赤フラッシュ + ズームイン + (ローカルのみ) スローを出す。
      スローはエンジンでは立てない (決着 KO 時の slowmoT=1.0 は撃墜確定後のみ)。 */
  finishZoom?: { x: number; y: number; t: number } | null;
  /** フィニッシュズームの被害者のファイター id (UI が赤い煙・軌跡を染めるために使う。
      finishZoom と同時に立ち、消えるときに null に戻す) */
  finishZoomVictimId?: number | null;
  /** 腹ブレイク演出 (KR-1 破砕): 割れた瞬間の腹の位置と残り時間 (t0 = 開始時の残り
      時間。UI が破片・フラッシュ・リングを描く。tickOnce で減衰)。 */
  bellyBreak?: { x: number; y: number; t: number; t0?: number } | null;
  /** 下ブラスト KO シネマティック (DOWN-KO-CINE): 下へ落下して撃墜された瞬間の
      位置・被害者・残り時間 (t0 = 開始時の残り時間。約 1.0 秒)。UI がズームイン +
      スロー + 落下残像で CG 風の演出を出す。横・上ブラストでは立たない。 */
  downKoCine?: { x: number; y: number; t: number; t0?: number; victimId: number } | null;
  /** ヒットズーム (CAMERA §33): 重い一撃の瞬間の短い小ズーム (×1.05・0.15 秒)。
      UI が koZoom とは別に合成する。 */
  hitZoom?: { t: number } | null;
  /** 画面シェイクのパターン (CAMERA §33 / 桜井式: 大・中・小・継続でパターン自体が違う)。
      shake (0..1) は振幅。UI が shakeKind で描き分ける。未設定時は中扱い。 */
  shakeKind?: "large" | "medium" | "small" | "quake" | null;
  /** ボブ-omb の次の落下時刻 (サドンデス経過秒)。初回はシュリンク完了 (6 秒) +14 秒 = 20 秒、以後 5 秒ごと (本家は繰り返し落下)。 */
  bobOmbNextT: number;
  /** 決着 KO から "GAME!" までの遅延 (秒) */
  finishing: number;
  /** 決着 (finishing) が付いたティックの state.frame (§42 GAME SET ガード:
      同じティックの同時 KO かどうかの判定に使う) */
  finishingFrame: number;
  projId: number;
};

const STEP = 1 / 120;

/** N-RESULT-MISSING: ふっとばし距離の px→m 換算 (1m ≒ 50px)。マリオの身長
    78px と本家の身長 1.55m からの近似値。SmashWiki に換算値の記載はないため
    xcord の暫定値 (#28-9)。 */
const LAUNCH_PX_PER_METER = 50;
// ロケットずつきのフルためまでの F 数 (P-13。SmashWiki「Pikachu (SSBU)/Side special」
// Parameters 表: Total charge time 80 frames。ダメージ式 6.2 + 15.2 * (charge/80))。
const SKULL_CHARGE_FRAMES = 80;
/** 重力 px/s²。マリオの本家重力 0.087 u/F² = 1826 px/s² (S-M1)。
    旧値 2600 は本家の +42% で、滞空時間が約15%短かった。キャラ別は
    char.gravity (本家/0.087) を掛ける。ジャンプ速度は新重力に合わせて
    ×0.8381 に再調整済み (高さは変わらない)。 */
const GRAVITY = 1826;
/** 最大落下速度 (px/s)。マリオの本家落下速度 1.5 単位/F = 525px/s を基準にし、
    キャラ別 fallSpeed を掛ける (本家 §7 と同じ比率)。旧値 1250 は本家の 2.4 倍で、
    落下・急降下が石のように速かった。 */
const MAX_FALL = 525;
/** S-0306-NEW11: 70〜110°のふっとばしでヒットストゥン中に均一化される落下速度
    (本家 SmashWiki「Knockback」: 1.8)。1 単位 ≒ 322.5px/s (launchSpeedNow
    参照) のため 1.8 単位 = 580.5px/s。キャラの落下速度によらずこの値に固定し、
    重力による追加ふっとび速度はかからない。固定ふっとびの技は対象外
    (本家通り。固定ふっとびは launchAngleDeg を立てないため均一化されない)。 */
const LAUNCH_FALL_SPEED = 580.5;
/** 急降下の速度 = 通常の最大落下速度の倍率 (本家と同じく 1.6 倍。カービィは 1.968 倍)。
    キャラごとの値は char.fastFallMult で持つ (既定 1.6)。 */
const FAST_FALL_MULT = 1.6;
const WALK_SPEED = 410;
const RUN_ACCEL = 2600;
const AIR_ACCEL = 1500;
const GROUND_FRICTION = 3000;
const AIR_FRICTION = 380;
// ふっとび初速の本家換算 (F9): 初速 = KB × 0.03 u/F = KB実 × 9.675 px/s
// (5.375 px/u)。旧式は KB実 × 5.841 px/s (0.60 倍) だったため、
// LAUNCH_SPEED_SCALE = 9.675/5.841 = 1.656 倍に上げる。角度はそのまま
// (vx0/vy0 の比 0.9:0.6 = 既定 33.7° を維持)。vyMult は撤廃
// (上スマ等の縦倍率は角度で表現する。旧バルーン時代の二重ブーストの残骸)。
const LAUNCH_SPEED_SCALE = 9.675 / 5.841;
// エンジン KB から初速への換算 (px/s)。KB実 = エンジン KB / 5.4 のため
// 9.675/5.4 = 1.7917。角度指定の技 (セミスパイク等) で使う。
const KB_TO_SPEED = 9.675 / 5.4;
// タンブル中の水平減衰 (本家: 発射速度は 0.051 u/F ずつ減衰)。
// 0.051×60×60×5.375 = 987 px/s²。通常の空中摩擦 (380) とは別で、
// タンブル中のみ適用する (通常の空中移動・復帰は 380 のまま)。
const LAUNCH_DECAY = 987;
/** 方向空中回避の移動フェーズ (F)。本家 (SmashWiki「Air dodge」): 方向回避は勢いを
    受けてすぐ落下し始める。移動は最初の 24F だけで、その後は重力がかかる
    (崖つかみが 24F から可能になるのと同じ境界)。無方向回避は運動量を保つ。 */
const AIR_DODGE_MOVE_F = 24;
/** 方向空中回避の移動速度 (px/s)。本家 (SmashWiki「Air dodge」): 横回避の移動は
    約 114px (20u)。720 だとプローブ実測 94px だったため、線形に 873 へ上げる
    (720 × 114/94 = 873。移動は mvx に線形のため、移動距離も同じ比率で伸びる)。
    移動フェーズは AIR_DODGE_MOVE_F (24F) のみで、その後は重力がかかる。 */
const AIR_DODGE_SPEED = 873;
/** C-1306-NEW5: アルセーヌ召喚中のロール距離倍率 (暫定値)。
    本家 (SmashWiki「Arsene」): 「Joker also has longer rolls when he is summoned.」
    伸びの倍率・px 数の記載が UFD / Kurogane Hammer / SmashWiki のいずれにもないため、
    控えめな 1.20 を暫定値とする (前転 約152px → 約182px、後転 約179px → 約214px)。
    総F・無敵Fは変えない (初速だけを変え、距離が同じ比率で伸びる)。
    対象は地上の前転・後転のみ。その場回避・崖上がりロール・起き上がりロール・
    受け身ロールは対象外。 */
/** S-1906-NEW1: ファントム・フットスツールの跳ね返り倍率 (暫定値)。
    本家 (SmashWiki「Footstool jump」): 技を出している最中の相手を踏んでも
    ふみつけは効かず、踏んだ側は小ジャンプのみになる。跳ね返りの大きさに
    数値の記載がないため、通常の初回跳ね返り (0.85) より明らかに小さい
    0.30 を暫定値とする。 */
const PHANTOM_FOOTSTOOL_BOUNCE = 0.3;
/** S-1906-NEW2: 崖つかまり中の相手を踏んだときの跳ね返り倍率 (暫定値)。
    本家 (SmashWiki「Footstool jump」): 崖つかまり中の相手を踏んだときの
    上昇量は少ない。軽減率に数値の記載がないため、控えめな 0.5 を暫定値とする。 */
const LEDGE_FOOTSTOOL_BOUNCE_MULT = 0.5;
const ARSENE_ROLL_MULT = 1.2;
// 横速度の上限。1000 では投げの vx が 50% でもう飽和し (後ろ投げは全%で
// vx -997 に張り付き、vy だけ伸びて角度が 19°→33° に立ち上がる「あがり」
// の原因)、高%スマッシュも頭打ちになっていた。本家はふっとび速度が%と共に
// 伸び続けるため 1400 に上げる。後ろ投げは 300% で vx -1836→-1400 となり
// 角度の立ち上がりが抑えられ、中央撃墜が 130〜150% になる。
// (2026-11-19 F8: バルーンが正しい 6 倍になったため、ブーストされた横速度は
// 4000-5000 に達する。1400 のままではクランプで潰れ、強スマッシュが 200% でも
// 撃墜しなくなっていた (速度 4785→1400 に切り捨てられ、boost² 減速で 217px しか
// 飛ばず台上に着地)。本家通り速度が伸び続けるよう 6000 に上げる。)
// (2026-11-19 F9: 初速を本家換算 ×1.656 にしたため、ブーストされた横速度は
// 最大 ~14500 (KB 250・boost 6) に達する。6000 のままでは高%スマッシュが
// クランプで潰れるため 15000 に上げる。)
const MAX_HORIZONTAL = 15000;
// 復活無敵は 120F (本家: 足場を降りてから 120F。FEEL_COMPLAINTS §3)。
const RESPAWN_INVULN = 2.0;
/** サドンデスのボブ-omb初落下 (S-SD1): 本家 Ultimate はズーム完了 (660F = 11 秒)
    + 14 秒で初落下。xcord のシュリンクは 6 秒に短縮した仮置きのため、初落下の
    絶対時刻は本家通り 11 + 14 = 25 秒にする (旧 20 秒は Melee〜スマブラ4式)。 */
const SUDDEN_DEATH_BOBOMB_FIRST_S = 25;
/** シールドへのダメージ倍率 (本家: シールド体力 50 に対し被ダメージ ×1.19。
    こちらは体力 100 なので ×1.19 × 2 = 2.38)。シールドで受けた攻撃は % ダメージを受けない */
const SHIELD_DAMAGE_SCALE = 2.38;
/** 極速ふっとびの Star / Screen KO 例外の閾値 (仕様編 S-A4: SmashWiki「Star KO」)。
    ブラスト通過時の速度がこれを超えると常にブラスト KO。測定値 (2026-11-15):
    マリオ上スマッシュ中央撃墜の通過速度は 250% で 1273px/s、300% で 2492px/s。
    閾値はその間の 2000px/s (本家の公開値はないため実測の近似値)。 */
const FAST_KO_SPEED = 2000;
/** シールドの減少速度。式は `X * 60 * STEP` / ティック = X*60 / 秒。
    本家は 0.15/F (9/秒・体力 50) = 18/秒 (体力 100) なので X = 0.3 */
const SHIELD_DRAIN = 0.3;
/** シールドの回復速度。本家は 0.08/F (4.8/秒・体力 50) = 9.6/秒 (体力 100) */
const SHIELD_REGEN = 0.16;

export const FIGHTER_W = 54;
export const FIGHTER_H = 78;

export function createFighter(id: number, name: string, spawn: Vec2, facing: 1 | -1, stocks = 3, charId: CharacterId = "mario", staminaHp = 0, team = -1): FighterState {
  const char = getCharacter(charId);
  return {
    id, name,
    charId: char.id,
    x: spawn.x, y: spawn.y - char.h,
    vx: 0, vy: 0,
    w: char.w, h: char.h,
    facing,
    damage: 0,
    // O-HP: 体力制では満タン HP で開始する (% 制では 0 のまま)。
    hp: staminaHp > 0 ? staminaHp : 0,
    stocks,
    grounded: false,
    jumpsLeft: char.jumps,
    attack: null,
    attackCooldown: 0,
    hitstun: 0,
    carryFloatT: 0,
    carryById: null,
    carryByKind: null,
    hitlag: 0,
    hitShake: 0,
    invuln: 0,
    shield: 100,
    shieldBreak: 0,
    shielding: false,
    shieldTiltX: 0,
    shieldTiltY: 0,
    dodge: null,
    airDodgeUsed: false,
    airDodgeStartT: -999,
    airDodgeDir: null,
    dodgeStreak: 0,
    dodgeLastT: -999,
    techBuffer: 0,
    techLockout: 0,
    techFlash: 0,
    techLockT: 0,
    techKind: null,
    meteorSlam: false,
    groundMeteor: false,
    downed: 0,
    downedLockT: 0,
    ledgeClimbLockT: 0,
    downedFace: "back",
    getupAttackT: 0,
    getupAttackHit: false,
    getupAttackDmg: 6,
    getupAttackStartF: 16,
    getupAttackEndF: 25,
    getupAttackTotalF: 45,
    getupAttackWins: [],
    getupAttackHitMask: 0,
    getupAttackBaseKb: 712,
    getupAttackGrowthKb: 1.08,
    getupAttackShieldBonus: 8,
    getupAttackAngleDeg: null,
    jabLocks: 0,
    diPending: false,
    sdiTick: 0,
    sdiDir: -1,
    sdiReadyAt: 0,
    asdiPending: false,
    shieldSdi: false,
    shieldAsdi: false,
    sdiHitCount: 0,
    sdiFreeT: 0,
    ceilingSdiUsed: false,
    balloonT: 0,
    balloonBoost: 1,
    footstoolT: 0,
    footstools: 0,
    footstoolLockout: 0,
    tumble: false,
    reeling: false,
    tumbleT: 0,
    launchSpeed: 0,
    launchAngleDeg: 0,
    untechable: false,
    staleQueue: [],
    ledge: null,
    ledgeCooldown: 0,
    ledgeGrabs: 0,
    tetherGrabs: 0,
    ledgeInvulnDelayT: 0,
    ledgeInvulnAmt: 0,
    tether: null,
    tetherUsed: 0,
    jumpSquat: 0,
    jumpBoostT: 0,
    jumpBoostVy: 0,
    jumpBoostEndVy: 0,
    pendingAerial: null,
    shieldDrop: 0,
    parryWindow: 0,
    parryFlash: 0,
    shieldHeld: 0,
    parryLockout: 0,
    shieldStunT: 0,
    prevShielding: false,
    grabbedBy: null,
    grabTimer: 0,
    grabElapsed: 0,
    grabbing: null,
    grabBufferedThrow: false,
    grabCooldown: 0,
    grabStartup: 0,
    grabActive: 0,
    grabWhiff: 0,
    grabKind: null,
    grabStepLeft: 0,
    pummelCd: 0,
    grabImmune: 0,
    airT: 0,
    ledgeRegrabs: 0,
    ledgeGrabbed: false,
    ledgeAnimT: 0,
    diAngle: 0,
    diFlashT: 0,
    holdUsedAttack: false,
    holdUsedShield: false,
    holdUsedGrab: false,
    holdUsedSpecial: false,
    upBUsed: false,
    wallJumpUsed: false,
    wallJumps: 0,
    wallTechJumpT: 0,
    wallTechAway: 0,
    punchCharge: 0,
    punchCharging: false,
    hammerCharge: 0,
    hammerCharging: false,
    hammerRecoilT: 0,
    skullCharge: 0,
    skullCharging: false,
    punchPreChargeT: 0,
    punchCancelT: 0,
    samusCharge: 0,
    samusCharging: false,
    samusPreChargeT: 0,
    fluddCharge: 0,
    fluddCharging: false,
    fluddPreChargeT: 0,
    linkBowCharge: 0,
    linkBowCharging: false,
    linkBowPreChargeT: 0,
    breathHeat: 0,
    samusBallT: 0,
    danceStage: 1,
    danceBranch: null,
    danceStallUsed: false,
    capeStallUsed: false,
    capeStallT: 0,
    reflectorStallUsed: false,
    reflectorStallT: 0,
    devilBlasterStallUsed: false,
    devilBlasterStallT: 0,
    reflectExtendT: 0,
    tripT: 0,
    tripLockT: 0,
    tripDisableT: 0,
    throwGraceT: 0,
    gracePummel: false,
    throwInputBuffer: null,
    jabStage: 0,
    platformT: 0,
    platformWaited: 0,
    shieldBreakerCharge: 0,
    shieldBreakerCharging: false,
    shieldBreakerAngle: 0,
    counterPending: null,
    counterPendingT: 0,
    rebelsGuardHitAt: -1,
    djArmor: 0,
    djArmorT: 0,
    eggRoll: null,
    eggHops: 0,
    helpless: false,
    swallowed: null,
    swallowing: null,
    buried: 0,
    crumple: 0,
    storedKb: null,
    cargoCarry: false,
    cargo: false,
    throwAnim: null,
    bellyHp: 18.01,
    buryEscapeT: 0,
    mashCdT: 0,
    wallSplatT: 0,
    bounceVx: 0,
    bounceVy: 0,
    bounceLockT: 0,
    launchVy: 0,
    crown: "head",
    crownRespawnT: 0,
    heldCrownOf: null,
    armor: null,
    commandGrab: null,
    cmdHistory: [],
    crouchDashT: 0,
    cmdHoldAt: -1,
    cmdSpecialHoldAt: -1,
    crouchT: 0,
    landCrouchT: 0,
    uncrouchAt: -1,
    rage: false,
    rageUsed: false,
    rageTaken: 0,
    rageMissed: 0,
    winged: false,
    wingedActivationPct: 0,
    wingPoints: 0,
    wingDealtAt: 0,
    wingGrantedPts: 0,
    wingedUsedThisStock: false,
    shortHopAir: false,
    wallClingT: null,
    wallClingAway: 1,
    wallClings: 0,
    flareCharging: false,
    flareChargeF: 0,
    shadowFlareCharging: false,
    shadowFlareChargeF: 0,
    octaslash: false,
    bladeDashAimX: 1,
    bladeDashAimY: 0,
    aimDirX: 1,
    aimDirY: 0,
    shadowFlareSpheres: [],
    shadowFlareSurgeAt: -1,
    robBeamT: 0,
    gyroCharging: false,
    gyroChargeF: 0,
    gyroPreChargeT: 0,
    heldGyroOf: null,
    heldGyroCharge: 0,
    heldBombOf: null,
    heldBombFuseT: 0,
    robFuel: 1,
    armRotorMash: 0,
    chromFlareChargeF: 0,
    chromFlareCharging: false,
    chromFlarePreChargeT: 0,
    chromFlareTurnT: 0,
    chromFlareTurnCd: 0,
    rebelGauge: 0,
    arsene: false,
    arseneT: 0,
    eihaT: 0,
    eihaTickT: 0,
    eihaDmgPerTick: 0,
    eihaIntervalF: 45,
    eihaOwnerId: -1,
    koGauge: 0,
    koGaugeMaxT: 0,
    macLungeCharging: false,
    macLungeChargeF: 0,
    macLungeFireAtMin: false,
    macJoltAirUsed: false,
    sdiBlocked: false,
    tauntT: 0,
    tauntTicks: 0,
    fastFall: false,
    fallFastT: 0,
    acidHitT: 0,
    prevDown: false,
    prevLeft: false,
    prevRight: false,
    prevUp: false,
    runT: 0,
    flickPressAt: -1,
    flickPressDir: null,
    flickDir: null,
    flickReadyUntil: -1,
    specialFlickDir: null,
    specialFlickUntil: -1,
    flickWasRunning: false,
    runMemoryFull: false,
    pivotUntil: -1,
    pivotMomentum: 0,
    eliminated: false,
    eliminatedFrame: -1,
    crawling: false,
    turnaroundT: -1,
    turnaroundDir: 0,
    dummy: false,
    isCpu: false,
    runMemoryUntil: -1,
    dashing: false,
    dashT: 0,
    attackBuffer: 0,
    shieldBuffer: 0,
    grabBuffer: 0,
    specialBuffer: 0,
    abSmashQueued: false,
    abSmashDir: "neutral",
    attackEdgeAt: -1,
    landingLag: 0,
    dropThrough: 0,
    downBuffer: 0,
    passDropPending: false,
    passLagT: 0,
    groundPlatform: -1,
    respawn: 0,
    koKind: null,
    koX: 0,
    koY: 0,
    flashing: 0,
    lastHitElectric: false,
    lastHitEffect: null,
    lastHitDeadly: false,
    lastHitAngleRad: null,
    lastHitAt: -99,
    lastHitBy: null,
    jumpBuffer: 0,
    jumpFromTap: false,
    prevAttack: false,
    prevJump: false,
    prevShield: false,
    prevSpecial: false,
    prevGrab: false,
    prevTaunt: false,
    smashCharge: null,
    koCount: 0,
    kos: 0,
    dealt: 0,
    dealtRaw: 0,
    taken: 0,
    comboHits: 0,
    comboDamage: 0,
    comboVictimId: -1,
    comboLastHitT: -999,
    // N-QP-FSITEM / N-QP-TEAM: FSメーター 0 から開始。チームは引数で指定
    // (-1 = チームなし。チーム戦では createMatch の players[].team から入る)。
    fsMeter: 0,
    fsFullT: 0,
    fsStandby: false,
    fsUsed: 0,
    fsTriggerT: 0,
    team,
    attacksThrown: 0,
    attacksHit: 0,
    maxHitDealt: 0,
    groundTime: 0,
    airTime: 0,
    totalHeal: 0,
    everDamaged: false,
    prevDamage: 0,
    peakDamage: 0,
    maxLaunchDist: 0,
    launching: false,
    launchStartX: null,
    launchStartY: null,
    lastAttackAt: 0,
    longestNoAttack: 0,
    // スティーブ (本家 STEVE_SPEC §0/§4): 開始時の素材は土 36・木 18・鉄 3・
    // レッドストーン 2/3 (レッドストーンは 1/3 単位で数える)。ツールは木・耐久 100。
    steveMats: { dirt: 36, wood: 18, stone: 0, iron: 3, gold: 0, diamond: 0, redstone: 2 },
    steveTool: { tier: "wood", durability: 100 },
    steveElytraT: 0,
    steveElytraDir: null,
    steveRiding: false,
    steveFreefall: false,
    steveMineIdx: 0,
    cartCaptive: null,
    steveBlockLock: 0,
  };
}

export function createMatch(opts: {
  stageId: string;
  p1Name?: string;
  p2Name?: string;
  stocks?: number;
  p1Char?: CharacterId;
  p2Char?: CharacterId;
  timeLimit?: number;
  /** 試合シード (S-NEW28/29。決定論的)。指定時はその値を使い、未指定時は
      設定 (stageId・キャラ・プレイヤー名・ストック・制限時間・体力) から導出する。
      オンライン両端で同じ値になる。リプレイの決定性を保つ。 */
  matchSeed?: number;
  /** スーパーサドンデス (S-2106-15。本家: 特殊乱闘の独立モード)。
      R-1906-NEW11: 開始時は通常の試合 (0%) で、全員 1 ストック到達で縮小開始。
      画面縮小・ボム兵あり。UI のモード選択で指定する。 */
  superSudden?: boolean;
  /** R-1906-NEW3: ダメージハンデ (スロット順の開始時ダメージ 0〜300%。
      本家 Rules「Damage Handicap」。Auto は別途のため今回は対象外)。 */
  handicaps?: number[];
  /** R-1906-NEW4: アンダードッグブースト (本家 Rules「Underdog Boost」)。
      負けているプレイヤーに与ダメージ・ふっとびの小さなブーストを与える。
      ブースト量は出典に数値なし・暫定値。既定 false。 */
  underdogBoost?: boolean;
  /** スーパーサドンデスで画面縮小するか (既定 true)。UI のトグル。 */
  superSuddenShrink?: boolean;
  /** スーパーサドンデスでボブ-omb を落とすか (既定 true)。UI のトグル。 */
  superSuddenBobombs?: boolean;
  /** 体力制 (O-HP) の 1 ストックあたりの HP。0 = 通常の % 制。
      本家の選択肢は 10〜999 (S-NEW15)。10/50/100/150/200/250/300/500/999 を受け付ける。 */
  staminaHp?: number;
  /** S-NEW24 / N-FFA-58-S3: 3〜8人乱闘の参加者 (name/charId/isCpu/cpuLevel)。指定時は
      p1/p2 系の指定より優先する。2人以下なら従来通り。
      N-QP-TEAM: team (-1 = チームなし、0 = 赤、1 = 青) も指定できる。 */
  players?: { name: string; charId: CharacterId; isCpu?: boolean; cpuLevel?: number; team?: number }[];
  /** N-QP-FSITEM: FSメーターの ON/OFF (既定 false。本家: ルールのトグル)。 */
  fsMeterOn?: boolean;
  /** N-QP-FSITEM: アイテムの ON/OFF (既定 false。本家: ルールのトグル。
      アイテム本体は未実装のため ON でも出ない)。 */
  itemsOn?: boolean;
  /** N-QP-TEAM: チーム戦 (2v2) かどうか (既定 false)。 */
  teamMode?: boolean;
  /** S-2211-02: ふっとび率 (本家 Launch rate。既定 1.0。0.5〜2.0。
      全ふっとびに掛ける。ダメージは変わらない。固定ふっとび (set KB) には掛けない)。 */
  launchRate?: number;
  /** S-2211-03: ステージハザード ON/OFF (本家: Ultimate で ON/OFF できる。
      既定 ON。OFF なら PS2 の変形とドリーランドの風を止める。T&C は本家通り
      変形だけ続く (G-STAGE-NEW6))。 */
  hazardsOn?: boolean;
  /** N-TEAM-ATK: 味方攻撃の ON/OFF (既定 false = 本家の既定オフ)。
      クイックプレイではサーバーが常にオフに寄せる。 */
  teamAttack?: boolean;
  /** S-NEW25: 練習モード (ダミー CPU・無限ストック・時間無制限)。 */
  training?: boolean;
  /** S-NEW25: 練習モードでダミーのダメージを固定するか。 */
  trainingFixedDamage?: boolean;
  /** S-NEW25: 練習モードでダミーに設定するダメージ (0〜999)。 */
  trainingDamage?: number;
  /** 1v1 ダメージ倍率 (false = 無効。テスト用。既定 true) */
  v1Mult?: boolean;
  /** タップジャンプ (S-CTL1 / 本家: 上入力でジャンプする。既定 true) */
  tapJump?: boolean;
  /** スティック感度 (S-CTL1 / 本家: 低 0.5・中 1・高 1.5。既定 1) */
  stickSensitivity?: number;
  /** A+B スマッシュ (S-0306-NEW10 / 本家: 既定 OFF) */
  abSmash?: boolean;
  /** 練習モードの判定表示フラグ (S-0306-NEW19。描画は UI 側) */
  trainingShowHitbox?: boolean;
}): MatchState {
  const stage = getStage(opts.stageId);
  const stocks = Math.max(1, Math.min(99, opts.stocks ?? 3)); // P1-10: ストック 1〜99 (R-1906-NEW9。本家 1〜99)
  const staminaHp = [10, 50, 100, 150, 200, 250, 300, 500, 999].includes(opts.staminaHp ?? 0) ? (opts.staminaHp ?? 0) : 0;
  const training = opts.training ?? false;
  // S-NEW24 / N-FFA-58-S3: 3〜8人乱闘のスポーン (P3/P4 は主足場の中央 ±90、
  // P5/P6 は ±180、P7/P8 は ±270。P1/P2 は従来通り。±180/±270 は暫定値
  // (本家の 8人乱闘はステージ中央付近に並ぶ。正確な座標は未確認))。
  const mainPlat0 = stage.platforms.find((p) => !p.oneWay);
  const mainCx = mainPlat0 ? mainPlat0.x + mainPlat0.w / 2 : stage.width / 2;
  const mainTopY = mainPlat0 ? mainPlat0.y : 560;
  const matchSpawns: Vec2[] = [
    stage.spawns[0],
    stage.spawns[1],
    { x: mainCx - 90, y: mainTopY },
    { x: mainCx + 90, y: mainTopY },
    { x: mainCx - 180, y: mainTopY },
    { x: mainCx + 180, y: mainTopY },
    { x: mainCx - 270, y: mainTopY },
    { x: mainCx + 270, y: mainTopY },
  ];
  // S-NEW24 / N-FFA-58-S3: players 指定時は 3〜8 人で作る (向きはステージ中央向き)。
  // 2 人以下・未指定時は従来の p1/p2 指定で作る (後方互換)。
  const mkSpawn = (id: number) => matchSpawns[id - 1] ?? stage.spawns[0];
  const mkFacing = (id: number): 1 | -1 => (mkSpawn(id).x < mainCx ? 1 : -1) as 1 | -1;
  const fighters: FighterState[] = (opts.players && opts.players.length >= 3)
    ? opts.players.slice(0, 8).map((pl, i) => {
        const f = createFighter(i + 1, pl.name, mkSpawn(i + 1), mkFacing(i + 1), training ? 99 : stocks, pl.charId, staminaHp, pl.team ?? -1);
        // S-0306-NEW16: ピティ切りふだの CPU 除外用に isCpu を入れる。
        f.isCpu = pl.isCpu ?? false;
        return f;
      })
    : [
        createFighter(1, opts.p1Name ?? "プレイヤー1", stage.spawns[0], 1, training ? 99 : stocks, opts.p1Char ?? "mario", staminaHp),
        createFighter(2, opts.p2Name ?? "プレイヤー2", stage.spawns[1], -1, training ? 99 : stocks, opts.p2Char ?? "link", staminaHp),
      ];
  // S-NEW25: 練習モードは P2 がダミー (ダメージ固定・無限ストックの対象)。
  // 開始時のダメージも設定値にしておく (固定でなくてもその値から始める)。
  if (training && fighters[1]) {
    fighters[1].dummy = true;
    fighters[1].damage = Math.max(0, Math.min(999, opts.trainingDamage ?? 0));
  }
  // R-1906-NEW3: ダメージハンデ (スロット順の開始時ダメージ 0〜300%)。
  // R-1906-NEW11: スーパーサドンデスは開始時 0% で通常の試合から始まる
  // (旧は開始時全員 300%。本家 Rules「Super Sudden Death」: 縮小は全員
  // 1 ストック到達で始まる。開始時ダメージが 0% かどうかの直接出典は未確認)。
  // ハンデは練習モードのダミー設定より先に適用する (ダミーは trainingDamage が勝つ)。
  if (opts.handicaps) {
    fighters.forEach((f, i) => {
      const h = opts.handicaps?.[i];
      if (typeof h === "number") f.damage = Math.max(0, Math.min(300, Math.floor(h)));
    });
  }
  // カウントダウン中の空中待機 (本家: 3・2・1 の間、ファイターは地上に立つ。
  // 旧はスポーンが主足場より ~80px 上にあり grounded=false のため、3.2 秒間
  // 空中に浮いたまま air-drift の姿勢で固まっていた)。主足場の上に置く。
  // スポーン x が主足場の範囲外のステージでは空中のままにする。
  {
    const mainPlat = stage.platforms.find((p) => !p.oneWay);
    if (mainPlat) {
      for (const f of fighters) {
        const cx = f.x + f.w / 2;
        if (cx >= mainPlat.x && cx <= mainPlat.x + mainPlat.w) {
          f.y = mainPlat.y - f.h;
          f.grounded = true;
          f.groundPlatform = stage.platforms.indexOf(mainPlat);
        }
      }
    }
  }
  // スティーブの作業台 (本家 §4): 試合開始時、スティーブの隣に出現する。
  // 両方スティーブの場合は P1 の隣だけ (steveBench は 1 個)。主足場の上に置く。
  const steveIdx = fighters.findIndex((f) => f.charId === "steve");
  const mainY = stage.platforms.find((p) => !p.oneWay)?.y ?? 560;
  const steveBench: SteveBench | null = steveIdx >= 0 ? {
    x: fighters[steveIdx].x + fighters[steveIdx].w / 2 + fighters[steveIdx].facing * 70,
    y: mainY - STEVE_BENCH_H / 2,
    hp: 30, owner: steveIdx, vy: 0,
  } : null;
  // S-NEW28/29: 試合シード。明示指定があればそれを使い、なければ設定から導出する
  // (stageId・キャラ・プレイヤー名・ストック・制限時間・体力)。オンライン両端で同じ値。
  const matchSeed = opts.matchSeed ?? deriveMatchSeed([
    opts.stageId,
    ...fighters.map((f) => f.charId),
    ...fighters.map((f) => f.name),
    String(stocks),
    String(opts.timeLimit ?? 0),
    String(staminaHp),
  ]);
  return {
    stageId: stage.id,
    platforms: stage.platforms.map((p) => ({ ...p })),
    basePlatforms: stage.platforms.map((p) => ({ ...p })),
    transformForm: null,
    transformDisabled: false,
    transformInitDone: false,
    stageFrictionMult: 1,
    windDir: 0,
    matchSeed,
    transformElectricCount: 0,
    windCycle: -1,
    windDirLatched: 0,
    balloons: [],
    balloonCycle: -1,
    acidPhase: "idle",
    acidT: 0,
    acidY: 668,
    acidPeakY: 600,
    acidCycle: 0,
    acidNextRise: 25,
    fighters,
    time: 0,
    frame: 0,
    over: false,
    winner: null,
    timeoutWin: false,
    hitEvents: [],
    koEvents: [],
    sds: fighters.map(() => 0),
    lastKoDamage: 0,
    lastKoSlot: -1,
    recording: false,
    replayFrames: [],
    steveMinePops: [],
    shieldBreaks: [],
    techEvents: [],
    projectiles: [],
    crownItems: [],
    gyroItems: [],
    bombItems: [],
    steveBlocks: [],
    steveTnts: [],
    steveCarts: [],
    steveBench,
    steveBenchRespawn: null,
    steveCartId: 0,
    steveBlockSeq: 0,
    shake: 0,
    countdown: 3.2,
    goTimer: 0,
    // R-1706-NEW2: 観客の反応の帳簿 (drainEvents が使う)。
    crowd: { goCheered: false, lastCrowdAt: -1e9, ledgePrev: [], launched: [], prevDamage: [], highDmgAt: [], behind: [], behindAt: [] },
    fightTime: 0,
    timeLimit: Math.max(0, Math.min(5940, opts.timeLimit ?? 0)), // P1-10: 0〜5940秒 (99分。R-1906-NEW9。本家 1:00〜99:00)
    staminaHp,
    // N-QP-FSITEM / N-QP-TEAM: FSメーター・アイテム・チーム戦のルール。
    fsMeterOn: opts.fsMeterOn ?? false,
    itemsOn: opts.itemsOn ?? false,
    teamMode: opts.teamMode ?? false,
    // S-2211-02: ふっとび率 (0.5〜2.0 にクランプ。既定 1.0)。
    launchRate: Math.max(0.5, Math.min(2.0, opts.launchRate ?? 1)),
    // S-2211-03: ステージハザード (既定 ON)。
    hazardsOn: opts.hazardsOn ?? true,
    teamAttack: opts.teamAttack ?? false,
    v1Mult: opts.v1Mult ?? true,
    tapJump: opts.tapJump ?? true,
    stickSensitivity: opts.stickSensitivity ?? 1,
    // S-0306-NEW10: A+B スマッシュ (既定 OFF。本家「Other Settings」の既定と同じ)。
    abSmash: opts.abSmash ?? false,
    // S-0306-NEW19: 練習モードの判定表示フラグ (描画は UI 側。UIフォローアップ待ち)。
    trainingShowHitbox: opts.trainingShowHitbox ?? false,
    training,
    trainingFixedDamage: opts.trainingFixedDamage ?? false,
    trainingDamage: Math.max(0, Math.min(999, opts.trainingDamage ?? 0)),
    matchSpawns,
    suddenDeath: false,
    blastScale: 1,
    blastLineScale: 1,
    suddenDeathT: 0,
    superSudden: opts.superSudden ?? false,
    superSuddenShrink: opts.superSuddenShrink ?? true,
    superSuddenBobombs: opts.superSuddenBobombs ?? true,
    suddenDeathParticipants: null,
    superSuddenActive: false,
    underdogBoost: opts.underdogBoost ?? false,
    handicaps: (opts.handicaps ?? []).map((h) => Math.max(0, Math.min(300, Math.floor(h || 0)))),
    bobOmb: null,
    bobOmbSpawned: false,
    bobOmbNextT: SUDDEN_DEATH_BOBOMB_FIRST_S, // サドンデス開始から 25 秒 (ズーム完了 11 秒 + 14 秒) で初落下、以後 5 秒ごと。
    slowmoT: 0,
    stepRemainder: 0,
    koZoom: null,
    /** スペシャルズーム (NEW_CHARS N11): ファルコンパンチのヒット時のみ出る
        決めポーズ演出。UI は t > 0 の間、x, y を中心にズームして描く */
    specialZoom: null,
    finishZoom: null,
    finishZoomVictimId: null,
    bellyBreak: null,
    downKoCine: null,
    hitZoom: null,
    shakeKind: null,
    finishing: 0,
    finishingFrame: 0,
    projId: 1,
  };
}

// ================================================================
// スティーブ (本家 STEVE_SPEC §0-§8。出典: UFD / Dragdown / SmashWiki)
// 設置物は MatchState.steveBlocks / steveTnts / steveCarts / steveBench。
// 「未確認」とある項目は近似値（未確認）と明記して合理的な値を選ぶ。
// ================================================================
/** スティーブの設置物のサイズ (px)。ブロック 54x54、トロッコ 64x40、TNT 40x40、作業台 54x40。
    ブロックの大きさ・トロッコの大きさは仕様書に数値がないため、スティーブの体幅 (54px) に合わせた。近似値（未確認）。 */
const STEVE_BLOCK_W = 54;
const STEVE_BLOCK_H = 54;
const STEVE_CART_W = 64;
const STEVE_CART_H = 40;
const STEVE_CART_HP = 8.4; // 本家 8.4% のダメージで壊れる (旧 7 は誤り。MOVE_ASSIGN P1・SmashWiki)。
const STEVE_CART_CAP = 1; // スティーブ1人あたり同時1台 (STEVE_HUD A-1: 「いっぱいある」を直す)。
const STEVE_CART_STOP_DESPAWN = 3; // 空のトロッコが完全停止してから消えるまでの秒数 (本家の lifetime 示唆に沿う暫定値。正確な秒数は未確認)。
const STEVE_CART_MAX_AGE = 30; // 空のトロッコの最長寿命 (秒)。止まらない場合の安全弁。
const STEVE_BENCH_MINE_DMG = 10; // 採掘1回で作業台に与えるダメージ (STEVE_HUD A-3)。
const STEVE_BENCH_MINE_REACH = 90; // 採掘が作業台に届く前方距離 (px)。
const STEVE_TNT_SIZE = 40;
const STEVE_BENCH_W = 54;
const STEVE_BENCH_H = 40;
/** ブロックの耐久 (本家 §4: 土 8・木 12・石 16・鉄 20)。 */
const STEVE_BLOCK_HP: Record<string, number> = { dirt: 8, wood: 12, stone: 16, iron: 20 };
/** TNT の素材ポイント (本家 §3: 土 2・木 5・石 5・鉄 10。50 ポイント分で 1 個)。 */
const STEVE_TNT_POINTS: Record<string, number> = { dirt: 2, wood: 5, stone: 5, iron: 10 };
/** ステージごとの地形 (本家 §4: 採掘で出る素材列が変わる)。
    SmashWiki「Mine / Craft / Create Block」のステージ対応表 (主足場の地形):
    Brinstar 主足場=鉄、Fountain of Dreams 主足場=土、Town and City=木、
    Dream Land 主足場=土、Smashville=木、PS2 基本形=石。終点・戦場・
    小戦場は無属性 (Battlefield/Ω 形は地形によらず中立列)。 */
const STEVE_TERRAIN: Record<string, "dirt" | "wood" | "stone" | "iron" | "neutral"> = {
  harbor: "iron", skyline: "dirt", forge: "wood",
  battlefield: "neutral", final: "neutral", smallbattle: "neutral",
  village: "wood", stadium: "stone", steps: "dirt",
};
/** 地形ごとの採掘の素材列 (本家 §4 / SmashWiki「Mine / Craft / Create Block」)。
    各地形に決まった 100 個の列があり、掘り進むと列に沿って素材が出る。
    使い切ると最初から繰り返す。組成は出現率 % と一致する
    (土 61/22/6/3/8、木 56/24/7/3/10、石 50/28/8/4/10、鉄 66/12/6/16、
    中立 21/17/17/26/7/3/9)。旧 STEVE_MINE_RATES (重み付き乱数) は本家と
    順番が違ったため置き換えた。 */
const STEVE_MINE_COLUMNS: Record<string, string[]> = {
  dirt: [
    "dirt", "dirt", "iron", "dirt", "iron", "dirt", "dirt", "redstone", "dirt", "dirt", "iron", "dirt", "iron", "dirt", "iron", "dirt", "dirt", "redstone", "dirt", "gold", "dirt", "dirt", "iron", "dirt", "dirt",
    "iron", "dirt", "dirt", "iron", "dirt", "iron", "dirt", "diamond", "dirt", "dirt", "redstone", "dirt", "dirt", "gold", "dirt", "dirt", "iron", "dirt", "dirt", "iron", "dirt", "dirt", "gold", "dirt", "redstone",
    "dirt", "dirt", "iron", "dirt", "iron", "dirt", "dirt", "redstone", "dirt", "iron", "dirt", "iron", "dirt", "iron", "dirt", "diamond", "dirt", "redstone", "dirt", "iron", "dirt", "dirt", "iron", "dirt", "dirt",
    "gold", "dirt", "dirt", "iron", "dirt", "iron", "dirt", "dirt", "redstone", "dirt", "dirt", "gold", "dirt", "dirt", "iron", "dirt", "dirt", "iron", "dirt", "dirt", "gold", "dirt", "redstone", "dirt", "diamond",
  ],
  wood: [
    "wood", "wood", "iron", "wood", "iron", "wood", "redstone", "wood", "iron", "wood", "iron", "wood", "redstone", "wood", "wood", "iron", "wood", "gold", "wood", "iron", "wood", "redstone", "wood", "wood", "iron",
    "wood", "wood", "diamond", "wood", "iron", "wood", "gold", "wood", "redstone", "wood", "iron", "wood", "wood", "gold", "wood", "redstone", "wood", "iron", "wood", "gold", "wood", "iron", "wood", "wood", "diamond",
    "wood", "wood", "iron", "wood", "iron", "wood", "redstone", "wood", "iron", "wood", "iron", "wood", "redstone", "wood", "wood", "iron", "wood", "redstone", "wood", "iron", "wood", "gold", "wood", "wood", "iron",
    "wood", "wood", "diamond", "wood", "iron", "wood", "gold", "wood", "redstone", "wood", "iron", "wood", "wood", "gold", "wood", "redstone", "wood", "iron", "wood", "iron", "wood", "iron", "wood", "wood", "iron",
  ],
  stone: [
    "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "gold", "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "diamond", "stone", "iron", "stone",
    "iron", "stone", "redstone", "stone", "gold", "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "diamond", "stone", "iron", "stone", "gold", "stone", "iron", "stone", "gold", "stone", "iron", "stone", "iron",
    "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "gold", "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "diamond", "stone", "iron", "stone",
    "iron", "stone", "redstone", "stone", "gold", "stone", "iron", "stone", "redstone", "stone", "iron", "stone", "diamond", "stone", "iron", "stone", "gold", "stone", "iron", "stone", "gold", "stone", "iron", "stone", "iron",
  ],
  iron: [
    "iron", "iron", "redstone", "iron", "iron", "iron", "redstone", "iron", "iron", "iron", "gold", "iron", "iron", "iron", "diamond", "iron", "iron", "iron", "redstone", "iron", "iron", "gold", "iron", "iron", "redstone",
    "iron", "iron", "redstone", "iron", "iron", "gold", "iron", "diamond", "iron", "iron", "gold", "iron", "redstone", "iron", "iron", "redstone", "iron", "gold", "iron", "iron", "redstone", "iron", "gold", "iron", "diamond",
    "iron", "iron", "redstone", "iron", "iron", "iron", "redstone", "iron", "iron", "iron", "gold", "iron", "iron", "iron", "diamond", "iron", "iron", "iron", "redstone", "iron", "iron", "gold", "iron", "iron", "redstone",
    "iron", "iron", "redstone", "iron", "iron", "gold", "iron", "diamond", "iron", "iron", "gold", "iron", "redstone", "iron", "iron", "redstone", "iron", "gold", "iron", "iron", "redstone", "iron", "gold", "iron", "diamond",
  ],
  neutral: [
    "dirt", "wood", "stone", "iron", "redstone", "wood", "iron", "dirt", "stone", "iron", "wood", "stone", "redstone", "wood", "stone", "iron", "dirt", "gold", "dirt", "redstone", "wood", "iron", "dirt", "iron", "dirt",
    "iron", "wood", "stone", "dirt", "diamond", "wood", "iron", "dirt", "iron", "stone", "redstone", "dirt", "iron", "stone", "gold", "wood", "iron", "dirt", "iron", "stone", "iron", "dirt", "redstone", "stone", "wood",
    "dirt", "iron", "wood", "redstone", "stone", "gold", "wood", "iron", "stone", "diamond", "stone", "redstone", "wood", "dirt", "stone", "iron", "wood", "iron", "dirt", "redstone", "wood", "iron", "dirt", "gold", "wood",
    "iron", "dirt", "redstone", "dirt", "iron", "wood", "iron", "dirt", "iron", "stone", "gold", "dirt", "iron", "stone", "diamond", "wood", "iron", "dirt", "iron", "stone", "gold", "dirt", "iron", "stone", "gold",
  ],
};

/** 地形ごとの採掘の所要時間 (本家 §4、フレーム。木ツール基準)。
    UFD の総 45F と Dragdown の 29/15/15/14/12/13F は食い違っており未解決のため、
    こちらは地形別の所要時間 (土 12F・木 14F・石 18F・鉄 24F・中立 14F) を使う。 */
const STEVE_MINE_TIME: Record<string, number> = { dirt: 12, wood: 14, stone: 18, iron: 24, neutral: 14 };
/** ツール tier ごとの採掘速度倍率 (本家 §4: 木 1.0・石 0.95・鉄 0.9・金 0.75・ダイヤ 0.85。素手 2.0)。 */
const STEVE_TOOL_MINE_MULT = [1.0, 0.95, 0.9, 0.75, 0.85];
/** ツール tier の列番号 (STEVE_TOOL_DAMAGE の [木, 石, 鉄, ダイヤ, 素手, 金] に対応)。 */
function steveTierIdx(tier: SteveToolTier): number {
  return tier === "wood" ? 0 : tier === "stone" ? 1 : tier === "iron" ? 2 : tier === "diamond" ? 3 : tier === "fist" ? 4 : 5;
}
/** ツール tier の耐久コスト列 ([木, 石, 鉄, ダイヤ, 金]。素手はコストなし)。 */
function steveCostIdx(tier: SteveToolTier): number {
  return tier === "wood" ? 0 : tier === "stone" ? 1 : tier === "iron" ? 2 : tier === "diamond" ? 3 : 4;
}
/** ワザごとのツール耐久コスト (本家 §4、耐久バー 0-100 に対する %)。
    [木, 石, 鉄, ダイヤ, 金]。鉄・ダイヤは同じ列。下強・上スマ・下スマは耐久を使わない。 */
const STEVE_TOOL_COST_PCT: Record<string, [number, number, number, number, number]> = {
  jab: [8, 5, 2.5, 2.5, 8],
  ftilt: [8, 5, 2.5, 2.5, 8],
  nair: [8, 5, 2.5, 2.5, 8],
  utilt: [7.88, 6.47, 5.79, 5.79, 7.88],
  uair: [7.88, 6.47, 5.79, 5.79, 7.88],
  dash: [6.43, 5.29, 4.74, 4.74, 6.43],
  fair: [9.29, 7.65, 6.84, 6.84, 9.29],
  bair: [9.29, 7.65, 6.84, 6.84, 9.29],
  fsmash: [36, 35, 28, 28, 72],
};
/** 採掘 1 回あたりのツール耐久コスト (本家 §4: 木 3.57%・石 2.94%・鉄/ダイヤ 2.63%・金 3.57%)。 */
const STEVE_MINE_COST_PCT = [3.57, 2.94, 2.63, 2.63, 3.57];
/** レール 1 本 (60px) あたりの素材の持ち (本家 §1: 良い素材ほど 1 単位あたりの本数が多い。
    具体数は未確認。土 1 本・木 2 本・石 3 本・鉄 4 本とする。近似値（未確認）)。 */
const STEVE_RAIL_DENSITY: Record<string, number> = { dirt: 1, wood: 2, stone: 3, iron: 4 };
/** トロッコの最大速度 (px/s)。ファン計測で約 12 ブロック/秒 (本家 §1)。
    1 ブロック ≒ 54px とすると約 650px/s。700px/s とする。近似値（未確認）。 */
const STEVE_CART_MAX_SPEED = 700;
/** 動力レールの最大速度 (px/s)。具体数は未確認。近似値（未確認）。 */
const STEVE_CART_POWERED_SPEED = 950;
/** エリトラ滑空の持続時間 (秒)。本家 §2 は「数秒」とのみあり、正確な秒数は未確認。3.0 秒とする。近似値（未確認）。 */
const STEVE_ELYTRA_DURATION = 3.0;
/** エリトラのロケット加速の時間 (秒)。本家 §2 は「ロケットの残り F35-36」とのみあり、
    ロケットの総時間は未確認。21F (0.35 秒) とする。近似値（未確認）。 */
const STEVE_ELYTRA_ROCKET_T = 21 / 60;
/** TNT の信管の自然爆発までの時間 (秒)。本家 §8 の未確認事項。10 秒とする。近似値（未確認）。 */
const STEVE_TNT_FUSE = 10;
/** TNT の爆発範囲 (px)。本家 §8 の未確認事項。ボブ-omb 並みの 110px とする。近似値（未確認）。 */
const STEVE_TNT_RADIUS = 110;
/** ブロックの上限 (スティーブあたり)。本家 §4 は「上限があり、ステージ依存」とのみあり、
    具体数は未確認。8 個とする。近似値（未確認）。 */
const STEVE_BLOCK_CAP = 8;

function steveCartRect(c: SteveCart): { x: number; y: number; w: number; h: number } {
  return { x: c.x - STEVE_CART_W / 2, y: c.y - STEVE_CART_H / 2, w: STEVE_CART_W, h: STEVE_CART_H };
}
function steveTntRect(t: SteveTnt): { x: number; y: number; w: number; h: number } {
  return { x: t.x - STEVE_TNT_SIZE / 2, y: t.y - STEVE_TNT_SIZE / 2, w: STEVE_TNT_SIZE, h: STEVE_TNT_SIZE };
}
function steveBenchRect(b: SteveBench): { x: number; y: number; w: number; h: number } {
  return { x: b.x - STEVE_BENCH_W / 2, y: b.y - STEVE_BENCH_H / 2, w: STEVE_BENCH_W, h: STEVE_BENCH_H };
}
function steveMineTerrain(stageId: string): "dirt" | "wood" | "stone" | "iron" | "neutral" {
  return STEVE_TERRAIN[stageId] ?? "neutral";
}
/** 採掘で使う道具の種類 (本家 §4 / SmashWiki: 土＝シャベル・木＝斧・石／鉄＝
    ツルハシ。無属性はステージで決まり、終点はシャベル、戦場／小戦場は
    ツルハシ。UI が atk.mineTool を読む。 */
function steveMineTool(terrain: "dirt" | "wood" | "stone" | "iron" | "neutral", stageId?: string): "shovel" | "axe" | "pickaxe" {
  if (terrain === "dirt") return "shovel";
  if (terrain === "wood") return "axe";
  if (terrain === "neutral" && stageId === "final") return "shovel";
  return "pickaxe";
}
/** 素材ポップを 1 件追加する (138。100 件で古いものから切る)。 */
function pushSteveMinePop(state: MatchState, mat: string): void {
  state.steveMinePops.push({ mat, at: state.frame });
  if (state.steveMinePops.length > 100) state.steveMinePops.splice(0, state.steveMinePops.length - 100);
}
/** 採掘で次に得る素材 (本家 §4: 素材列の進行位置は steveMineIdx で保持する。
    列の steveMineIdx 番目を返し、100 個を使い切ると最初から繰り返す。
    進行位置は掘るのをやめても保持され、KO でリセットする (本家通り)。 */
function steveMineNext(f: FighterState, stageId: string): string {
  const col = STEVE_MINE_COLUMNS[steveMineTerrain(stageId)] ?? STEVE_MINE_COLUMNS.neutral;
  return col[f.steveMineIdx % col.length];
}
/** ツールの耐久を減らす。0 になったら素手になる (本家 §4)。 */
function steveSpendToolDurability(f: FighterState, pct: number): void {
  if (!f.steveTool || f.steveTool.tier === "fist") return;
  f.steveTool.durability = Math.max(0, f.steveTool.durability - pct);
  if (f.steveTool.durability <= 0) {
    f.steveTool.tier = "fist";
    f.steveTool.durability = 0;
  }
}
/** 通常攻撃の開始時のツール耐久消費 (本家 §4)。金床 (空下) は鉄 1 を消費する。 */
function steveSpendToolOnAttack(f: FighterState, kind: AttackKind): void {
  if (f.charId !== "steve" || !f.steveTool) return;
  if (kind === "dair") {
    // 金床: 鉄 1 を消費する (本家 §5)。鉄がない場合は失敗モーション (attack.fail)。
    if (f.steveMats.iron >= 1) {
      f.steveMats.iron -= 1;
    } else if (f.attack) {
      f.attack.fail = true;
    }
    return;
  }
  const cost = STEVE_TOOL_COST_PCT[kind];
  if (!cost || f.steveTool.tier === "fist") return;
  steveSpendToolDurability(f, cost[steveCostIdx(f.steveTool.tier)]);
}
/** 採掘の完了: 素材を得て、ツールの耐久を消費する (本家 §4)。
    金は 4 個、レッドストーンは 3 個 (1/3 単位)、他は 1 個。 */
function steveGrantMine(state: MatchState, f: FighterState, mat?: string): void {
  const m = (mat ?? steveMineNext(f, state.stageId)) as keyof SteveMats;
  const qty = m === "gold" ? 4 : m === "redstone" ? 3 : 1;
  const cap = m === "gold" ? 12 : m === "diamond" ? 5 : m === "redstone" ? 15 : 100;
  f.steveMats[m] = Math.min(cap, f.steveMats[m] + qty);
  f.steveMineIdx += 1;
  // 素材ポップ (138): UI が読んでスティーブの頭上にアイコンを流す。
  pushSteveMinePop(state, m);
  if (f.steveTool && f.steveTool.tier !== "fist") {
    steveSpendToolDurability(f, STEVE_MINE_COST_PCT[steveCostIdx(f.steveTool.tier)]);
  }
}
/** クラフトの素材コスト (本家 §4): 新規作成は木 2・石 1・鉄 4・金 4・ダイヤ 1、
    修理は木 1・石 1・鉄 2・金 4・ダイヤ 1。 */
const STEVE_TIERS: SteveToolTier[] = ["wood", "stone", "iron", "gold", "diamond"];
const STEVE_CRAFT_CREATE: Record<string, number> = { wood: 2, stone: 1, iron: 4, gold: 4, diamond: 1 };
const STEVE_CRAFT_REPAIR: Record<string, number> = { wood: 1, stone: 1, iron: 2, gold: 4, diamond: 1 };
/** クラフト (本家 §4): 最上位の素材から試し、作れる最高 tier を作る。同じ tier なら修理する。 */
function steveCraft(state: MatchState, f: FighterState): void {
  const mats = f.steveMats;
  const cur = f.steveTool.tier === "fist" ? -1 : STEVE_TIERS.indexOf(f.steveTool.tier);
  for (let t = 4; t >= 0; t--) {
    const tier = STEVE_TIERS[t];
    if (t > cur) {
      const cost = STEVE_CRAFT_CREATE[tier];
      if (mats[tier as keyof SteveMats] >= cost) {
        mats[tier as keyof SteveMats] -= cost;
        f.steveTool.tier = tier;
        f.steveTool.durability = 100;
        return;
      }
    } else if (t === cur && f.steveTool.durability < 100) {
      const cost = STEVE_CRAFT_REPAIR[tier];
      if (mats[tier as keyof SteveMats] >= cost) {
        mats[tier as keyof SteveMats] -= cost;
        f.steveTool.durability = 100;
        return;
      }
    }
  }
}
/** 作業台の召喚・再出現のコスト (本家 §4: 木 2・石 4・鉄 1 のいずれか、優先度順)。
    戻り値がなければ素材不足で召喚できない。 */
function steveBenchCost(f: FighterState): "wood" | "stone" | "iron" | null {
  const m = f.steveMats;
  if (m.wood >= 2) return "wood";
  if (m.stone >= 4) return "stone";
  if (m.iron >= 1) return "iron";
  return null;
}
/** 作業台の近くにいるか (本家 §4: 作業台の近くで通常必殺を押すとクラフトになる)。
    作業台の矩形から 40px 以内。 */
function steveNearBench(state: MatchState, f: FighterState): boolean {
  const b = state.steveBench;
  if (!b) return false;
  const r = steveBenchRect(b);
  const gapX = Math.max(r.x - (f.x + f.w), f.x - (r.x + r.w), 0);
  const gapY = Math.max(r.y - (f.y + f.h), f.y - (r.y + r.h), 0);
  return gapX <= 40 && gapY <= 40;
}

/** TNT の素材ポイント合計 (本家 §3: 土 2・木 5・石 5・鉄 10)。 */
function steveTntPoints(f: FighterState): number {
  const m = f.steveMats;
  return m.dirt * 2 + m.wood * 5 + m.stone * 5 + m.iron * 10;
}
/** TNT の素材 50 ポイント分を安い素材から消費する (本家 §3)。足りなければ false。 */
function steveSpendTnt(f: FighterState): boolean {
  if (steveTntPoints(f) < 50) return false;
  let need = 50;
  const m = f.steveMats;
  for (const k of ["dirt", "wood", "stone", "iron"] as const) {
    const pts = STEVE_TNT_POINTS[k];
    while (need > 0 && m[k] > 0) { m[k] -= 1; need -= pts; }
    if (need <= 0) break;
  }
  return true;
}
/** TNT を設置する (本家 §3)。地上は前方に感圧板付き、空中は真下に落下させる。 */
function placeSteveTnt(state: MatchState, f: FighterState): void {
  if (!steveSpendTnt(f)) return;
  const cx = f.x + f.w / 2;
  if (f.grounded) {
    state.steveTnts.push({
      x: cx + f.facing * 55, y: f.y + f.h - STEVE_TNT_SIZE / 2,
      fuseT: STEVE_TNT_FUSE, owner: state.fighters.indexOf(f),
      vy: 0, grounded: true, plate: true, armed: false, dmgTaken: 0, byPlate: false, stepper: null,
    });
  } else {
    state.steveTnts.push({
      x: cx, y: f.y + f.h + STEVE_TNT_SIZE / 2,
      fuseT: STEVE_TNT_FUSE, owner: state.fighters.indexOf(f),
      vy: 0, grounded: false, plate: false, armed: false, dmgTaken: 0, byPlate: false, stepper: null,
    });
  }
}
/** TNT の爆発 (本家 §3)。感圧板での起爆は近距離 28%・遠距離 14%、
    時間経過・攻撃での起爆は近距離 20%・遠距離 10% (後者は出典がファンWikiのみのため未確認)。
    自分にもダメージが入る (本家では TNT は自分にも当たる)。
    感圧板を踏んだ相手はふっとびが軽減される (軽減率は未確認。×0.5 とする。近似値（未確認）)。 */
function explodeSteveTnt(state: MatchState, tnt: SteveTnt): void {
  state.steveTnts = state.steveTnts.filter((t) => t !== tnt);
  const byPlate = !!tnt.byPlate;
  const nearDmg = byPlate ? 28 : 20;
  const farDmg = byPlate ? 14 : 10;
  const attacker = state.fighters[tnt.owner] ?? state.fighters[0];
  for (const f of state.fighters) {
    if (f.stocks <= 0 || f.respawn > 0 || f.invuln > 0) continue;
    const dx = f.x + f.w / 2 - tnt.x;
    const dy = f.y + f.h / 2 - tnt.y;
    const dist = Math.hypot(dx, dy);
    if (dist > STEVE_TNT_RADIUS + 40) continue;
    const dmg = dist < STEVE_TNT_RADIUS / 2 ? nearDmg : farDmg;
    const kbScale = tnt.stepper === state.fighters.indexOf(f) ? 0.5 : 1;
    applyHit(state, attacker, f, {
      damage: dmg, baseKb: 300 * kbScale, growthKb: 3.4 * kbScale, lift: 200,
      dir: dx >= 0 ? 1 : -1, x: tnt.x, y: tnt.y, heavy: true,
    });
  }
  // 設置物も爆発で壊れる (ブロック・トロッコ・作業台)。
  damageSteveEntity(state, attacker, tnt.x, tnt.y, STEVE_TNT_RADIUS, 30);
  // 連鎖: 近くの TNT も誘爆する (本家 §3)。
  for (const other of [...state.steveTnts]) {
    if (Math.abs(other.x - tnt.x) < STEVE_TNT_RADIUS && Math.abs(other.y - tnt.y) < STEVE_TNT_RADIUS) {
      other.fuseT = Math.min(other.fuseT, 0.25);
    }
  }
  state.shake = 1;
  state.shakeKind = "large"; // TNT の大爆発
}
/** ブロックを置く (本家 §4)。空中で通常必殺を押すと真下に置く。
    素材は最も弱いものから消費する (土 2・木 2・石 1・鉄 1)。
    画面端の近く・崖から手を離した直後は置けない。既存のブロックは置き換える。 */
function placeSteveBlock(state: MatchState, f: FighterState): void {
  const mats = f.steveMats;
  const order: ["dirt" | "wood" | "stone" | "iron", number][] = [["dirt", 2], ["wood", 2], ["stone", 1], ["iron", 1]];
  let mat: "dirt" | "wood" | "stone" | "iron" | null = null;
  let cost = 0;
  for (const [k, c] of order) { if (mats[k] >= c) { mat = k; cost = c; break; } }
  if (!mat) return;
  // 画面端の近くには置けない (本家 §4。端から 80px とする。近似値（未確認）)。
  const stage = getStage(state.stageId);
  const cx = f.x + f.w / 2;
  if (cx < 80 || cx > stage.width - 80) return;
  // 崖から手を離した後、着地するまでは置けない (本家 §4)。
  if (f.steveBlockLock > 0 && !f.grounded) return;
  mats[mat] -= cost;
  const bx = cx - STEVE_BLOCK_W / 2;
  const by = f.y + f.h;
  const existing = state.steveBlocks.find((b) => Math.abs(b.x - bx) < STEVE_BLOCK_W / 2 && Math.abs(b.y - by) < STEVE_BLOCK_H / 2);
  if (existing) {
    existing.hp = STEVE_BLOCK_HP[mat];
    existing.material = mat;
    return;
  }
  const mine = state.steveBlocks.filter((b) => b.owner === state.fighters.indexOf(f));
  if (mine.length >= STEVE_BLOCK_CAP) {
    const oldest = mine.reduce((a, b) => (a.seq ?? 0) < (b.seq ?? 0) ? a : b);
    state.steveBlocks = state.steveBlocks.filter((b) => b !== oldest);
  }
  state.steveBlockSeq += 1;
  state.steveBlocks.push({ x: bx, y: by, w: STEVE_BLOCK_W, h: STEVE_BLOCK_H, hp: STEVE_BLOCK_HP[mat], material: mat, owner: state.fighters.indexOf(f), seq: state.steveBlockSeq });
}
/** 作業台を召喚する (本家 §4: シールド＋必殺。古い作業台は消え、新しいものが出る)。 */
function summonSteveBench(state: MatchState, f: FighterState): void {
  const cost = steveBenchCost(f);
  if (!cost) return;
  f.steveMats[cost] -= cost === "wood" ? 2 : cost === "stone" ? 4 : 1;
  state.steveBench = {
    x: f.x + f.w / 2 + f.facing * 70,
    y: f.y + f.h - STEVE_BENCH_H / 2,
    hp: 30, owner: state.fighters.indexOf(f), vy: 0,
  };
}
/** 固体 (足場・ブロック) の上面を探す。x..x+w の下にある最も高い上面を返す。
    bottom (対象の下端) から 12px 以内にある上面だけを拾う。
    作業台は本家通り背景物なので含めない (STEVE_HUD A-3)。 */
function steveSurfaceBelow(state: MatchState, x: number, w: number, bottom: number): number | null {
  let best: number | null = null;
  const consider = (top: number, px: number, pw: number) => {
    if (x + w > px && x < px + pw && bottom >= top && bottom <= top + 12) {
      if (best == null || top < best) best = top;
    }
  };
  for (const p of state.platforms) consider(p.y, p.x, p.w);
  for (const b of state.steveBlocks) consider(b.y, b.x, b.w);
  return best;
}
/** 天井に当たったか (エリトラの自由落下用。本家 §2)。頭が固体の内側に入ったら当たったとみなす。 */
function steveHitsCeiling(f: FighterState, state: MatchState): boolean {
  if (f.vy >= 0) return false;
  for (const p of state.platforms) {
    if (p.oneWay) continue;
    if (f.x + f.w > p.x && f.x < p.x + p.w && f.y >= p.y && f.y <= p.y + p.h) return true;
  }
  for (const b of state.steveBlocks) {
    if (f.x + f.w > b.x && f.x < b.x + b.w && f.y >= b.y && f.y <= b.y + b.h) return true;
  }
  // 作業台は背景物なので天井にならない (STEVE_HUD A-3)。
  return false;
}

/** トロッコを出す (本家 §1)。鉄 1 を消費する。金＋レッドストーンがあれば動力レールで出す。
    上限: スティーブ1人あたり同時1台 (STEVE_HUD A-1)。新しいトロッコを出すと
    古いものは消える (鉄は返さない)。 */
function spawnSteveCart(state: MatchState, f: FighterState): void {
  f.steveMats.iron = Math.max(0, f.steveMats.iron - 1);
  const powered = f.steveMats.gold >= 1 && f.steveMats.redstone >= 1;
  if (powered) { f.steveMats.gold -= 1; f.steveMats.redstone -= 1; }
  state.steveCartId += 1;
  const idx = state.fighters.indexOf(f);
  for (const old of [...state.steveCarts]) {
    if (old.owner !== idx) continue;
    // 古いトロッコを消す。捕まっている相手は解放する (本家 §1 の解放と同じ)。
    // 乗っているのが出す本人なら速度キックはなし (直後に新しいトロッコに乗る)。
    if (old.rider != null && old.rider !== idx) {
      const r = state.fighters[old.rider];
      if (r) { r.steveRiding = false; r.vx = (old.dir ?? 1) * 200; r.vy = -200; }
    }
    if (old.captive != null) {
      const v = state.fighters[old.captive];
      if (v) { v.cartCaptive = null; v.vx = (old.dir ?? 1) * 400; v.vy = -300; v.hitstun = 0.3; }
    }
    state.steveCarts = state.steveCarts.filter((c) => c !== old);
  }
  f.steveRiding = false;
  state.steveCarts.push({
    x: f.x + f.w / 2, y: f.y + f.h - STEVE_CART_H / 2,
    vx: f.facing * 560, hp: STEVE_CART_HP, rider: idx,
    owner: idx, id: state.steveCartId, mounts: 0, hitCd: 0, captive: null, captiveT: 0,
    poweredT: powered ? 2 : 0, railAcc: 0, railLeft: 0, grounded: true, dir: f.facing, capCount: 0, vy: 0,
    stopT: 0, ageT: 0,
  });
  f.steveRiding = true;
  f.cartCaptive = null;
}
/** トロッコから降りる (本家 §1)。jumpOff = ジャンプで降りる (5F の降車モーション)。 */
function steveDismount(state: MatchState, f: FighterState, jumpOff: boolean): void {
  const idx = state.fighters.indexOf(f);
  const cart = state.steveCarts.find((c) => c.rider === idx);
  if (cart) cart.rider = null;
  f.steveRiding = false;
  if (jumpOff) {
    const char = getCharacter(f.charId);
    f.vy = char.jumpVel * 0.9;
    f.grounded = false;
    f.groundPlatform = -1;
    f.landingLag = Math.max(f.landingLag, 5 / 60);
  }
}
/** トロッコを壊す (本家 §1)。乗っているスティーブ・捕まっている相手を解放する。
    スティーブ自身が壊した場合は鉄を回収できる。 */
function destroySteveCart(state: MatchState, cart: SteveCart, bySteve: FighterState | null): void {
  state.steveCarts = state.steveCarts.filter((c) => c !== cart);
  if (cart.rider != null) {
    const r = state.fighters[cart.rider];
    if (r) { r.steveRiding = false; r.vx = (cart.dir ?? 1) * 200; r.vy = -200; }
  }
  if (cart.captive != null) {
    const v = state.fighters[cart.captive];
    if (v) { v.cartCaptive = null; v.vx = (cart.dir ?? 1) * 400; v.vy = -300; v.hitstun = 0.3; }
  }
  if (bySteve && bySteve.charId === "steve" && cart.owner === state.fighters.indexOf(bySteve)) {
    bySteve.steveMats.iron = Math.min(100, bySteve.steveMats.iron + 1);
  }
}
/** レール 1 本 (60px) の素材を消費する (本家 §1)。良い素材ほど長持ちする。素材がなければ false。 */
function steveSpendRail(f: FighterState): boolean {
  const m = f.steveMats;
  for (const k of ["dirt", "wood", "stone", "iron"] as const) {
    if (m[k] > 0) {
      m[k] = Math.max(0, m[k] - 1 / STEVE_RAIL_DENSITY[k]);
      return true;
    }
  }
  return false;
}
/** 攻撃がスティーブの設置物 (ブロック・TNT・トロッコ・作業台) に当たったときの処理。
    設置物には 0.3 秒のヒット間隔を設ける (1 振りで 1 回だけ当たる)。
    戻り値: 何かに当たったか。 */
function damageSteveEntity(state: MatchState, attacker: FighterState, cx: number, cy: number, radius: number, dmg: number): boolean {
  let hit = false;
  const circleRect = (r: { x: number; y: number; w: number; h: number }): boolean => {
    const nx = Math.max(r.x, Math.min(cx, r.x + r.w));
    const ny = Math.max(r.y, Math.min(cy, r.y + r.h));
    const dx = cx - nx;
    const dy = cy - ny;
    return dx * dx + dy * dy <= radius * radius;
  };
  for (const b of [...state.steveBlocks]) {
    if ((b.hitCd ?? 0) > 0) continue;
    if (circleRect(b)) {
      b.hp -= dmg;
      b.hitCd = 0.3;
      if (b.hp <= 0) state.steveBlocks = state.steveBlocks.filter((x) => x !== b);
      hit = true;
    }
  }
  for (const t of [...state.steveTnts]) {
    if ((t.hitCd ?? 0) > 0) continue;
    if (circleRect(steveTntRect(t))) {
      // 攻撃すると少し弾き飛ばされ、起爆タイマーが短くなる。20% を超えると爆発する (本家 §3)。
      t.dmgTaken = (t.dmgTaken ?? 0) + dmg;
      t.fuseT = Math.min(t.fuseT, 0.5);
      t.hitCd = 0.3;
      t.x += cx >= t.x ? 12 : -12;
      if ((t.dmgTaken ?? 0) >= 20) explodeSteveTnt(state, t);
      hit = true;
    }
  }
  for (const c of [...state.steveCarts]) {
    if ((c.hitCd ?? 0) > 0) continue;
    if (circleRect(steveCartRect(c))) {
      c.hp -= dmg;
      c.hitCd = 0.3;
      if (c.hp <= 0) destroySteveCart(state, c, attacker);
      hit = true;
    }
  }
  const bench = state.steveBench;
  if (bench && (bench.hitCd ?? 0) <= 0 && circleRect(steveBenchRect(bench))) {
    bench.hp -= dmg;
    bench.hitCd = 0.3;
    // 作業台への攻撃はヒットストップが半分になる (本家 §4)。
    attacker.hitlag = Math.max(attacker.hitlag, hitlagSeconds(dmg, false, false, 1, false, state.fighters.length) * 0.5);
    if (bench.hp <= 0) {
      state.steveBench = null;
      state.steveBenchRespawn = { owner: bench.owner ?? 0, t: 4 };
    }
    hit = true;
  }
  return hit;
}
/** スティーブの設置物の毎ティック更新 (本家 §1-§4)。tickOnce の末尾から呼ぶ。 */
function updateSteveEntities(state: MatchState, inputs: FighterInput[]): void {
  const stage = getStage(state.stageId);
  const b = stage.blast;
  // ---- トロッコ ----
  for (const cart of [...state.steveCarts]) {
    const rider = cart.rider != null ? state.fighters[cart.rider] : null;
    // 乗っているスティーブがふっとばされた・復活した・つかまれたら降ろす (本家 §1)。
    if (rider && (rider.hitstun > 0 || rider.stocks <= 0 || rider.respawn > 0 || rider.ledge || rider.grabbedBy != null)) {
      cart.rider = null;
      rider.steveRiding = false;
    }
    cart.hitCd = Math.max(0, (cart.hitCd ?? 0) - STEP);
    cart.poweredT = Math.max(0, (cart.poweredT ?? 0) - STEP);
    // 縦: 足場・ブロック・作業台の上に乗る。乗れなければ落下する (本家 §1: 崖から落ちる)。
    const surf = steveSurfaceBelow(state, cart.x - STEVE_CART_W / 2, STEVE_CART_W, cart.y + STEVE_CART_H / 2 + 6);
    if (surf != null && cart.y + STEVE_CART_H / 2 >= surf - 2) {
      cart.y = surf - STEVE_CART_H / 2;
      cart.vy = 0;
      cart.grounded = true;
    } else {
      cart.grounded = false;
      cart.vy = (cart.vy ?? 0) + GRAVITY * STEP;
      cart.y += (cart.vy ?? 0) * STEP;
    }
    // 横: 操縦 (乗車中)・惰性 (空のトロッコ)。
    if (rider && cart.rider != null) {
      const inp = inputs[cart.rider] ?? EMPTY_INPUT;
      const dir = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
      const maxSpd = (cart.poweredT ?? 0) > 0 ? STEVE_CART_POWERED_SPEED : STEVE_CART_MAX_SPEED;
      if (cart.grounded) {
        if (dir !== 0) {
          if (Math.sign(cart.vx) === dir || Math.abs(cart.vx) < 5) {
            cart.dir = dir as 1 | -1;
            cart.vx = approach(cart.vx, dir * maxSpd, 1200 * STEP);
          } else {
            // 反対方向へ行くにはまず完全停止する必要がある (本家 §1)。
            cart.vx = approach(cart.vx, 0, 600 * STEP);
          }
        } else {
          // 操作しなくてもトロッコは転がり続ける (本家 §1)。方向を押したときだけ
          // 加速・減速する (反対方向へは一度止まる必要がある)。摩擦はほぼなし。
          cart.vx = approach(cart.vx, 0, 30 * STEP);
        }
        // レール: 60px ごとに素材を消費する。素材が尽きるとレールが敷けず、止まる (本家 §1)。
        const spd = Math.abs(cart.vx);
        if (spd > 10 && (cart.poweredT ?? 0) <= 0) {
          cart.railAcc = (cart.railAcc ?? 0) + spd * STEP;
          if ((cart.railAcc ?? 0) >= 60) {
            cart.railAcc = 0;
            if (!steveSpendRail(rider)) cart.vx = approach(cart.vx, 0, 600 * STEP);
          }
        }
      } else {
        cart.vx = approach(cart.vx, 0, AIR_FRICTION * STEP);
      }
    } else if (cart.grounded) {
      cart.vx = approach(cart.vx, 0, 400 * STEP);
    } else {
      cart.vx = approach(cart.vx, 0, AIR_FRICTION * STEP);
    }
    cart.x += cart.vx * STEP;
    // 壁に当たると反対方向へ跳ね返る (本家 §1)。
    // 作業台は壁にならない (低い机のためトロッコは通り抜ける。近似)。
    {
      const rect = steveCartRect(cart);
      const solids: { x: number; y: number; w: number; h: number }[] = [];
      for (const p of state.platforms) if (!p.oneWay) solids.push(p);
      for (const bl of state.steveBlocks) solids.push(bl);
      for (const s of solids) {
        if (rect.x + rect.w > s.x && rect.x < s.x + s.w && rect.y + rect.h > s.y + 8 && rect.y < s.y + s.h) {
          if (rect.x + rect.w / 2 < s.x + s.w / 2) cart.x = s.x - STEVE_CART_W / 2;
          else cart.x = s.x + s.w + STEVE_CART_W / 2;
          cart.vx = -cart.vx;
          cart.dir = cart.vx >= 0 ? 1 : -1;
          break;
        }
      }
    }
    // 崖外で消える。
    if (cart.x < b.left - 100 || cart.x > b.right + 100 || cart.y > b.bottom + 100 || cart.y < b.top - 100) {
      if (cart.rider != null) { const r = state.fighters[cart.rider]; if (r) r.steveRiding = false; }
      if (cart.captive != null) { const v = state.fighters[cart.captive]; if (v) v.cartCaptive = null; }
      state.steveCarts = state.steveCarts.filter((c) => c !== cart);
      continue;
    }
    // 寿命 (STEVE_HUD A-1: 「ずっと存在する」を直す)。
    // 空のトロッコは、完全停止してから 3 秒で消える。乗っている・捕まえている間は消えない。
    // 空のまま 30 秒経っても消える (止まらない場合の安全弁)。
    if (cart.rider == null) {
      cart.ageT = (cart.ageT ?? 0) + STEP;
      if (cart.captive == null) {
        if (cart.grounded && Math.abs(cart.vx) < 5) cart.stopT = (cart.stopT ?? 0) + STEP;
        else cart.stopT = 0;
        if ((cart.stopT ?? 0) >= STEVE_CART_STOP_DESPAWN || (cart.ageT ?? 0) >= STEVE_CART_MAX_AGE) {
          destroySteveCart(state, cart, null);
          continue;
        }
      }
    } else {
      cart.stopT = 0;
      cart.ageT = 0;
    }
    // 捕まっている相手のタイマー (本家 §1: 60F + 蓄積% × 0.7F − 2F/回。最短 50F)。
    if (cart.captive != null) {
      cart.captiveT = (cart.captiveT ?? 0) - STEP;
      if ((cart.captiveT ?? 0) <= 0) {
        const v = state.fighters[cart.captive];
        cart.captive = null;
        if (v) {
          v.cartCaptive = null;
          v.vx = (cart.dir ?? 1) * 400;
          v.vy = -300;
          v.hitstun = 0.3;
          v.grounded = false;
        }
      }
    }
    // 再搭乗 (本家 §1): 降りた後、同じトロッコに最大 2 回まで再搭乗できる。
    if (cart.rider == null && cart.captive == null) {
      const owner = state.fighters[cart.owner ?? 0];
      if (owner && owner.charId === "steve" && owner.stocks > 0 && owner.respawn <= 0 && owner.hitstun <= 0 && !owner.ledge && (cart.mounts ?? 0) < 2
        && owner.x + owner.w > cart.x - STEVE_CART_W / 2 && owner.x < cart.x + STEVE_CART_W / 2
        && owner.y + owner.h > cart.y - STEVE_CART_H / 2 && owner.y < cart.y + STEVE_CART_H / 2) {
        cart.rider = cart.owner ?? 0;
        cart.mounts = (cart.mounts ?? 0) + 1;
        owner.steveRiding = true;
      }
    }
    // 空のトロッコ: 地上の相手を捕まえ、空中の相手をふっとばす (本家 §1)。
    if (cart.rider == null && cart.captive == null && (cart.hitCd ?? 0) <= 0) {
      for (let i = 0; i < state.fighters.length; i++) {
        const f = state.fighters[i];
        if (f.stocks <= 0 || f.respawn > 0 || f.invuln > 0 || f.ledge) continue;
        const overlap = f.x + f.w > cart.x - STEVE_CART_W / 2 && f.x < cart.x + STEVE_CART_W / 2
          && f.y + f.h > cart.y - STEVE_CART_H / 2 && f.y < cart.y + STEVE_CART_H / 2;
        if (!overlap) continue;
        if (f.grounded) {
          const frames = Math.max(50, 60 + f.damage * 0.7 - 2 * (cart.capCount ?? 0));
          cart.captive = i;
          cart.captiveT = frames / 60;
          cart.capCount = (cart.capCount ?? 0) + 1;
          f.cartCaptive = cart.id ?? 0;
          break;
        } else {
          const owner = state.fighters[cart.owner ?? 0] ?? f;
          applyHit(state, owner, f, {
            damage: 7, baseKb: 260, growthKb: 3.0, lift: 120,
            dir: cart.dir ?? 1, x: cart.x, y: cart.y, heavy: false,
          });
          cart.hitCd = 0.4;
          break;
        }
      }
    }
    // 乗車中のトロッコのヒット (本家 §1: 速度依存ダメージ。遅いほど 7.5%、速いほど 15.6%、動力レールは 19%)。
    if (cart.rider != null && rider && (cart.hitCd ?? 0) <= 0) {
      for (let i = 0; i < state.fighters.length; i++) {
        if (i === cart.rider) continue;
        const f = state.fighters[i];
        if (f.stocks <= 0 || f.respawn > 0 || f.invuln > 0 || f.ledge) continue;
        if (f.x + f.w > cart.x - STEVE_CART_W / 2 && f.x < cart.x + STEVE_CART_W / 2
          && f.y + f.h > cart.y - STEVE_CART_H / 2 && f.y < cart.y + STEVE_CART_H / 2) {
          const spd = Math.abs(cart.vx);
          const dmg = (cart.poweredT ?? 0) > 0 ? 19 : 7.5 + Math.min(1, spd / STEVE_CART_MAX_SPEED) * 8.1;
          applyHit(state, rider, f, {
            damage: dmg, baseKb: 260, growthKb: 3.0, lift: 120,
            dir: cart.dir ?? 1, x: cart.x, y: cart.y, heavy: dmg >= 12,
          });
          cart.hitCd = 0.4;
          break;
        }
      }
    }
    // ケープ / リフレクターで跳ね返す (本家 §1: 空のトロッコも飛び道具として反射可能。
    // 速度を保ったまま方向反転し、スティーブは操作を継続できる)。
    for (let i = 0; i < state.fighters.length; i++) {
      const f = state.fighters[i];
      if (i === cart.rider || f.respawn > 0 || !f.attack) continue;
      const beh = f.attack.behavior;
      // ダブルダッシュアタック (K-NEW-3): F7-17 で飛び道具を反射する (def の reflectWindow)。
      // アームローター (R.O.B. 横B): F13-35 (連打で F13-60) で飛び道具を反射する (def の reflectWindow)。
      // テトラカーン (ジョーカー アルセーヌ版下B): マカラカーンとして飛び道具を
      // 反射する (def の reflectWindow F1-29・倍率 1.6/1.9)。
      if (beh !== "cape" && beh !== "reflector" && beh !== "armRotor" && beh !== "tetrakarn" && f.attack.kind !== "doubleDashAttack") continue;
      const def = attackDefOf(f, f.attack.kind);
      // 反射窓 (C-MA3): ケープは反射 F9-20・接触 F12-14 で窓が違う。
      // reflectWindow があればそちらを使い、なければ技の判定窓。
      const rw = def.reflectWindow;
      const inReflect = rw ? (f.attack.t >= rw[0] && f.attack.t <= rw[1]) : (f.attack.t >= def.startup && f.attack.t <= def.startup + def.active);
      if (!inReflect) continue;
      const cx = f.x + f.w / 2;
      const cy = f.y + f.h * 0.42;
      const dx = cart.x - cx;
      const dy = cart.y - cy;
      if (beh === "cape" && Math.sign(dx) !== f.facing) continue;
      if (dx * dx + dy * dy < 90 * 90) {
        cart.vx = -cart.vx;
        cart.dir = cart.vx >= 0 ? 1 : -1;
        if (cart.rider == null) cart.owner = i;
        break;
      }
    }
    // ライダーはトロッコの上に固定される (本家 §1)。
    if (cart.rider != null && rider) {
      rider.x = cart.x - rider.w / 2;
      rider.y = cart.y - STEVE_CART_H / 2 - rider.h;
      rider.vx = cart.vx;
      rider.vy = 0;
      rider.grounded = cart.grounded ?? false;
      rider.groundPlatform = -1;
    }
  }
  // ---- TNT ----
  for (const tnt of [...state.steveTnts]) {
    // 感圧板: 設置から 0.5 秒後に作動する (本家 §3。正確な時間は未確認。近似値（未確認）)。
    if (tnt.plate && !tnt.armed && tnt.fuseT <= STEVE_TNT_FUSE - 0.5) tnt.armed = true;
    // 落下 (空中設置)。足場・ブロック・作業台に着地する。
    if (!tnt.grounded) {
      tnt.vy = (tnt.vy ?? 0) + GRAVITY * STEP;
      tnt.y += (tnt.vy ?? 0) * STEP;
      const rect = steveTntRect(tnt);
      const surf = steveSurfaceBelow(state, rect.x, rect.w, rect.y + rect.h + 6);
      if (surf != null && rect.y + rect.h >= surf - 2) {
        tnt.y = surf - STEVE_TNT_SIZE / 2;
        tnt.vy = 0;
        tnt.grounded = true;
      }
    }
    // 感圧板: 誰かが踏むと起爆する (本家 §3)。トロッコが踏んでも起爆する。
    if (tnt.plate && tnt.armed && tnt.grounded) {
      let stepper: number | null = null;
      for (let i = 0; i < state.fighters.length; i++) {
        const f = state.fighters[i];
        if (f.stocks <= 0 || f.respawn > 0) continue;
        if (Math.abs(f.x + f.w / 2 - tnt.x) < 40 && Math.abs(f.y + f.h - (tnt.y + STEVE_TNT_SIZE / 2)) < 24) { stepper = i; break; }
      }
      if (stepper == null) {
        for (const c of state.steveCarts) {
          if (Math.abs(c.x - tnt.x) < 50 && Math.abs(c.y + STEVE_CART_H / 2 - (tnt.y + STEVE_TNT_SIZE / 2)) < 24) { stepper = -1; break; }
        }
      }
      if (stepper != null) {
        // 感圧板を押してから F13-15 に爆発判定が出る (本家 §3)。
        tnt.fuseT = Math.min(tnt.fuseT, 14 / 60);
        tnt.armed = false;
        tnt.byPlate = true;
        tnt.stepper = stepper >= 0 ? stepper : null;
      }
    }
    tnt.fuseT -= STEP;
    if (tnt.fuseT <= 0) explodeSteveTnt(state, tnt);
  }
  // ---- ブロック ----
  for (const b of [...state.steveBlocks]) {
    b.hitCd = Math.max(0, (b.hitCd ?? 0) - STEP);
    // 耐久の自然減少 (本家 §4: 0.02 HP/F。誰かが上に立っている・設置境界にあると ×8)。
    const stoodOn = state.fighters.some((f) => f.grounded && Math.abs(f.y + f.h - b.y) < 3 && f.x + f.w > b.x && f.x < b.x + b.w);
    b.hp -= stoodOn ? 0.08 : 0.01;
    // スティーブから横 150 単位 (約 875px)・縦 100 単位 (約 583px) 以上離れると
    // 耐久が即 3 になる (本家 §4)。
    const owner = state.fighters[b.owner ?? 0];
    if (owner && (Math.abs(owner.x + owner.w / 2 - (b.x + b.w / 2)) > 875 || Math.abs(owner.y + owner.h / 2 - (b.y + b.h / 2)) > 583)) {
      b.hp = Math.min(b.hp, 3);
    }
    if (b.hp <= 0) state.steveBlocks = state.steveBlocks.filter((x) => x !== b);
  }
  // ---- 作業台 ----
  for (const t of [...state.steveTnts]) t.hitCd = Math.max(0, (t.hitCd ?? 0) - STEP);
  const bench = state.steveBench;
  if (bench) {
    bench.hitCd = Math.max(0, (bench.hitCd ?? 0) - STEP);
    // 落下 (召喚直後に足場がなければ落ちる)。下に固体がなければ崖外で消え、再出現する (本家 §4)。
    bench.vy = (bench.vy ?? 0) + GRAVITY * STEP;
    bench.y += (bench.vy ?? 0) * STEP;
    const rect = steveBenchRect(bench);
    const surf = steveSurfaceBelow(state, rect.x, rect.w, rect.y + rect.h + 6);
    if (surf != null && rect.y + rect.h >= surf - 2) {
      bench.y = surf - STEVE_BENCH_H / 2;
      bench.vy = 0;
    }
    if (bench.y > b.bottom + 100 || bench.x < b.left - 100 || bench.x > b.right + 100) {
      state.steveBench = null;
      state.steveBenchRespawn = { owner: bench.owner ?? 0, t: 4 };
    }
  }
  // 作業台の再出現 (本家 §4 / STEVE_BENCH (b)-3: 壊されてから 4 秒後にスティーブの
  // 真上に自動で再出現するが、素材を消費する。木 2・石 4・鉄 1 の優先順。足りな
  // ければ素材が揃うまで待つ (タイマーは 0 のまま毎ティック再確認する))。
  if (!state.steveBench && state.steveBenchRespawn) {
    const rs = state.steveBenchRespawn;
    rs.t -= STEP;
    if (rs.t <= 0) {
      const owner = state.fighters[rs.owner];
      if (owner && owner.stocks > 0) {
        const cost = steveBenchCost(owner);
        if (cost != null) {
          owner.steveMats[cost] -= cost === "wood" ? 2 : cost === "stone" ? 4 : 1;
          state.steveBench = { x: owner.x + owner.w / 2, y: owner.y - 60, hp: 30, owner: rs.owner, vy: 0 };
          state.steveBenchRespawn = null;
        }
        // 素材不足のときは steveBenchRespawn を残し、次ティックも再確認する。
      } else {
        state.steveBenchRespawn = null;
      }
    }
  }
}

function approach(value: number, target: number, delta: number): number {
  if (value < target) return Math.min(target, value + delta);
  if (value > target) return Math.max(target, value - delta);
  return target;
}

/** 矩形の重なり判定 (中心座標) */
/** 状態別の実効身長係数 (196Z3 1-1。本家: しゃがみ・ガード・ダウン・埋まりで
    ハートボックスの高さが変わる。旧仕様は全状態で立ちサイズ固定だったため、
    ダウン中のマリオ (描画 35px) に判定上端 78px の箱が付いていた)。
    しゃがみはキャラ別 (0.6〜0.78。未指定は 0.6 = 描画と統一。2026-11-22 P1-5)。
    攻撃中・ダッシュ中も姿勢で低くなる (P1-6: ダッシュ攻撃 0.75・下強 0.7・
    下スマ 0.8・ダッシュ 0.95。クルールのダッシュは 0.65 = P1-7)。
    タンブル中は回転後の AABB に近似 (0.75)。 */
function stateHeightFactor(f: FighterState): number {
  if (f.downed > 0) return 0.3;
  if (f.buried > 0) return 0.3;
  // タンブル中は回転体のため高さはほぼ全身 (1.0)。0.75 倍にすると
  // スクリューアタック等の多段ヒットでタンブル突入後の段が外れる (§28)。
  if (f.tumble) return 1;
  // 攻撃中の姿勢 (P1-6: 描画 POSE_HEIGHT_FACTOR と統一)。
  if (f.attack) {
    const k = f.attack.kind;
    if (k === "dash") return 0.75;
    if (k === "dtilt") return 0.7;
    if (k === "dsmash") return 0.8;
    // セフィロス上強の上半身無敵 F13-15 (C-2106-NEW12。本家: 頭・胸・腕が
    // 無敵)。部位無敵の仕組みがないため、下半身だけが当たる高さ (0.45) で
    // 近似する。zoneFrame 12-14 = 実F13-15 (クリーン窓)。
    if (k === "utilt" && f.charId === "sephiroth") {
      const zf = Math.floor((f.attack.t + 1e-9) * 60);
      if (zf >= 12 && zf <= 14) return 0.45;
    }
  }
  // ダッシュ中の姿勢 (P1-6: 0.95。クルールは四つん這いのため P1-7 で 0.65)。
  if (f.dashing) {
    const c = CHARACTERS[f.charId];
    return c?.dashHeightFactor ?? 0.95;
  }
  if (f.shielding) return 0.88;
  // しゃがみ (P1-5: キャラ別。未指定は 0.6 = 描画 POSE_HEIGHT_FACTOR と統一)。
  if (f.crouchT > 0) {
    const c = CHARACTERS[f.charId];
    return c?.crouchHeightFactor ?? 0.6;
  }
  return 1;
}

/** 実効ハートボックス (足元アンカー。ダウン・しゃがみ等は上端が下がる)。
    タンブル中は回転するため中心アンカーにする。 */
function hurtboxRect(f: FighterState): { left: number; right: number; top: number; bottom: number } {
  const effH = f.h * stateHeightFactor(f);
  // 埋まりは頭・上半身が地上に出るため上端アンカー (足元アンカーだと頭が判定外になり
  // ジャブが当たらなくなる)。ダウン中は体が地面に横たわるため足元アンカー。
  // タンブル中は回転後 AABB に近似して中心アンカー。
  let top: number, bottom: number;
  if (f.tumble) {
    top = f.y + f.h / 2 - effH / 2;
    bottom = f.y + f.h / 2 + effH / 2;
  } else if (f.buried > 0) {
    top = f.y;
    bottom = f.y + effH;
  } else {
    top = f.y + f.h - effH;
    bottom = f.y + f.h;
  }
  return { left: f.x, right: f.x + f.w, top, bottom };
}

function circleHitsBox(cx: number, cy: number, r: number, f: FighterState): boolean {
  const box = hurtboxRect(f);
  const nx = Math.max(box.left, Math.min(cx, box.right));
  const ny = Math.max(box.top, Math.min(cy, box.bottom));
  const dx = cx - nx;
  const dy = cy - ny;
  return dx * dx + dy * dy <= r * r;
}

/** 縦長カプセル判定 (upReach 用)。カプセル = 中央の矩形 + 両端の半円。
    矩形部分は区間の重なり、両端は既存の円判定で調べる。 */
function verticalCapsuleHitsBox(cx: number, yTop: number, yBottom: number, r: number, f: FighterState): boolean {
  const box = hurtboxRect(f);
  if (box.right >= cx - r && box.left <= cx + r && box.bottom >= yTop && box.top <= yBottom) return true;
  return circleHitsBox(cx, yTop, r, f) || circleHitsBox(cx, yBottom, r, f);
}

/** 攻撃の判定が被害者に当たるか。upReach 指定時は縦長カプセル、それ以外は従来の円。
    upReach は足元からの最遠到達点 (マルス上スマ 163px = 28.0u)。カプセルの
    線分上端は半径分だけ下 (線分上端 + radius = upReach)。下端は足元付近。 */
function attackHitboxHits(f: FighterState, def: AttackDef, victim: FighterState): boolean {
  if (def.upReach != null) {
    const c = hitboxCenter(f, def);
    return verticalCapsuleHitsBox(c.x, f.y + f.h - def.upReach + def.radius, f.y + f.h - 6, def.radius, victim);
  }
  const c = hitboxCenter(f, def);
  return circleHitsBox(c.x, c.y, def.radius, victim);
}

/** 攻撃の判定位置。hitDir があればそれを優先する (後ろ空中は後方、空中ニュートラルは
    全方位 = 中心、上空中は頭上、下空中は足元)。未指定のワザは従来通りワザ種別で決める。 */
export function hitboxCenter(f: FighterState, def: AttackDef): Vec2 {
  const dir = def.hitDir;
  if (def.kind === "usmash" || def.kind === "utilt") {
    // 地上上ワザ: 頭上中心だけだと、背の高い攻撃側の頭部より背の低い相手の頭が
    // 下にあり、横に隣接しても円が届かなかった (ドンキー utilt vs カービィ等)。
    // 前方の弧も覆うよう少し前に、短い相手にも当たるよう少し低めに置く。
    return { x: f.x + f.w / 2 + f.facing * def.reach * 0.1, y: f.y + f.h * 0.3 };
  }
  if (dir === "up" || def.kind === "uair") {
    // 頭上中心。y - 6 だと頭の真上だけで、背の低い相手 (カービィ) に隣接しても
    // 当たらなかったため、頭部〜上半身を覆う位置にした。
    return { x: f.x + f.w / 2, y: f.y + f.h * 0.15 };
  }
  if (dir === "back") {
    // 後方判定 (138): 下ワザ系は足元・それ以外は上半身の高さで後ろに出す。
    // dsmash の後ろ多段 (スティーブ下スマ後ろ) がこの分岐を使うため、
    // 下ワザ分岐より先に判定する (従来は dsmash が先に前方を返していた)。
    const low = def.kind === "dsmash" || def.kind === "dtilt" || def.kind === "dair";
    return { x: f.x + f.w / 2 - f.facing * def.reach, y: low ? f.y + f.h - 6 : f.y + f.h * 0.42 };
  }
  if (dir === "down" || def.kind === "dsmash" || def.kind === "dtilt" || def.kind === "dair") {
    // 前方・足元。下強攻撃や下スマッシュは前方にも届く (旧仕様は体の真下だけで届かなかった)。
    return { x: f.x + f.w / 2 + f.facing * def.reach, y: f.y + f.h - 6 };
  }
  if (dir === "center") {
    return { x: f.x + f.w / 2, y: f.y + f.h * 0.5 };
  }
  if (dir === "rise") {
    // 上昇系スピン (スクリューアタック): 判定は体中心の真上・前方オフセットなし。
    // 本家は回転しながら上昇し、真上の相手を吸い込む。汎用の前方オフセット
    // (facing×reach) を使うと、真上の相手への距離に横ズレが加わって判定が
    // 際どくなり、幅変更 (サムス 56→67、196Z3 項目12) だけで吸い込みが外れて
    // 多段が 12 段→6 段に崩れる (§28 回帰)。y は汎用と同じ h*0.42。
    return { x: f.x + f.w / 2, y: f.y + f.h * 0.42 };
  }
  if (dir === "aim") {
    // エイム方向 (U-P0-3/U-P0-6/P1-10): 判定円をエイム方向 (f.aimDirX/Y) へ
    // reach だけ出す。未設定時は前方 (facing, 0)。セフィロス・ブレードダッシュ、
    // フォックス・ファイアフォックス (ダッシュ段)、スティーブ・エリトラ用。
    const ax = f.aimDirX ?? f.facing;
    const ay = f.aimDirY ?? 0;
    return { x: f.x + f.w / 2 + ax * def.reach, y: f.y + f.h * 0.42 + ay * def.reach };
  }
  if (dir === "propeller") {
    // クルールのプロペラパック (U-P0-1): 判定は頭上のプロペラのみ (本家)。
    // 胸＋前方ではないため、地上の隣接相手には当たらない。y は頭上 20px。
    return { x: f.x + f.w / 2, y: f.y - 20 };
  }
  return { x: f.x + f.w / 2 + f.facing * def.reach, y: f.y + f.h * 0.42 };
}

/** キャラのワザ上書きを反映した攻撃定義。
    上書きで秒数が変わった場合はフレーム数も秒数から再計算する。 */
export function getMoveDef(charId: CharacterId, kind: AttackKind): AttackDef {
  const base = ATTACKS[kind];
  const over = CHARACTERS[charId]?.moves?.[kind];
  // 技ごとのヒットラグ倍率 h が未指定の場合、キャラ既定 (カズヤ 0.4 倍など) を使う。
  // 上書きがないキャラは base をそのまま返す (hitlagMult は未指定 = 1.0)。
  const charH = CHARACTERS[charId]?.hitlagMult;
  if (!over && charH == null) return base;
  const merged: AttackDef = { ...base, ...over };
  if (merged.hitlagMult == null) merged.hitlagMult = charH ?? 1;
  if (over) {
    if (over.startup != null && over.startupF == null) merged.startupF = Math.round(over.startup * 60);
    if (over.active != null && over.activeF == null) merged.activeF = Math.round(over.active * 60);
    if (over.recovery != null && over.recoveryF == null) merged.recoveryF = Math.round(over.recovery * 60);
  }
  return merged;
}

function specialDefOf(f: FighterState, kind: "neutralB" | "sideB" | "upB" | "downB") {
  // リトル・マック KOゲージMAX時 (本家): NB が KOアッパーカットに置き換わる。
  // ため中のストレートラッシュ中に MAX になっても、その回の発射は通常のラッシュのまま
  // (macLungeCharging 中は置き換えない)。攻撃中の置き換えもしない (f.attack が
  // ある間は攻撃開始時の behavior を維持する。attackDefOf 側で atk.behavior を見る)。
  if (f.charId === "littlemac" && kind === "neutralB" && f.koGauge >= 100 && !f.attack && !f.macLungeCharging) return KO_UPPERCUT_SPEC;
  // ジョーカー アルセーヌ (本家): 召喚中は 4 必殺技がすべて置き換わる。
  // 攻撃中の置き換えはしない (f.attack がある間は攻撃開始時の behavior を維持)。
  // 技の途中でアルセーヌが解除されると、次に attackDefOf を呼んだときの def が
  // 素の技に戻る (攻撃中の behavior は維持されるため、発射物の種類が途中で
  // 変わることはない。ガン/エイハの発数は攻撃開始時に決まる)。既知の端。
  if (f.charId === "joker" && f.arsene && !f.attack) {
    return kind === "neutralB" ? JOKER_GUN_ARSENE_SPEC : kind === "sideB" ? JOKER_EIGAON_SPEC : kind === "upB" ? JOKER_WINGS_SPEC : JOKER_TETRAKARN_SPEC;
  }
  const s = getCharacter(f.charId).specials;
  return kind === "neutralB" ? s.neutral : kind === "sideB" ? s.side : kind === "upB" ? s.up : s.down;
}

function behaviorOf(f: FighterState, kind: AttackKind): SpecialBehavior | null {
  if (kind === "neutralB" || kind === "sideB" || kind === "upB" || kind === "downB") {
    // 攻撃中は攻撃開始時の behavior を維持する (attackDefOf・攻撃ループと同型)。
    // specialDefOf は f.attack がある間はアルセーヌ/KO 置き換えをしないため、
    // 素の behaviorOf ではテトラカーン構え中に誤って "rebelsGuard" を返していた
    // (C-1306-NEW4 フォローアップ: S5b テトラカーン回帰の原因。構えの最中は
    // 素の反逆の守り spec が返り、clankEligibleAttack が構えを相殺対象外と
    // 誤認してカウンターが発動しなくなっていた)。
    // 影響は実質ジョーカーのアルセーヌ版必殺技とリトル・マックの KO
    // アッパーカットのみ (他のキャラ・技は spec の置き換えがないため従来と同じ値)。
    if (f.attack && f.attack.kind === kind && f.attack.behavior != null) {
      return f.attack.behavior;
    }
    return specialDefOf(f, kind).behavior;
  }
  return null;
}

/** チップ判定の距離 (NEW_CHARS N1): 攻撃者の中心から相手の中心までの距離が
    先端範囲 [tipFrom, tipTo] に入っているか。判定方向で測る
    (上・下は垂直距離、それ以外は水平距離)。 */
/** ゾーン判定の距離 (中心間。判定方向で測る。上・下は垂直距離、それ以外は水平距離)。
    isTipDistance と 3ゾーンの根元判定 (NEW18) で共有する。 */
function zoneDist(f: FighterState, victim: FighterState, d: AttackDef): number {
  const dir = d.hitDir;
  const cx = f.x + f.w / 2;
  const cy = f.y + f.h / 2;
  const vcx = victim.x + victim.w / 2;
  const vcy = victim.y + victim.h / 2;
  // 0506 NEW14: zoneAxis が指定されていればそれを優先 (ヨッシー下強は "x")。
  if (d.zoneAxis === "x") return Math.abs(vcx - cx);
  if (d.zoneAxis === "y") return Math.abs(vcy - cy);
  return dir === "up" || dir === "down" ? Math.abs(vcy - cy) : Math.abs(vcx - cx);
}
function isTipDistance(f: FighterState, victim: FighterState, d: AttackDef): boolean {
  if (d.tip == null) return false;
  const dist = zoneDist(f, victim, d);
  const tipFrom = d.tipFrom ?? d.reach + d.radius * 0.5;
  const tipTo = d.tipTo ?? Infinity;
  return dist >= tipFrom && dist <= tipTo;
}

/** マルスのチップ (剣先) の吹っ飛び倍率 (C-M1。本家 Dragdown の BKB/KBG 比)。
    先端はダメージだけでなく BKB/KBG も高い。比が未確認の技は横強の比を
    近似値として使う (チップが根元より強い方向は本家と同じ)。 */
// マルスのチップ (剣先) の吹っ飛び倍率 (C-M1。本家 Kurogane Hammer の BKB/KBG 比)。
// 先端はダメージだけでなく BKB/KBG も高い。比は技ごとに違うため、
// 未確認の技に横強の比を流用してはいけない (旧フォールバックは全技に
// {1.83, 1.21} を掛けており、上スマ先端 (本家 ×0.89) などが大幅に強すぎた)。
const TIPPER_KB: Record<string, { base: number; growth: number }> = {
  ftilt: { base: 55 / 30, growth: 85 / 70 },
  fsmash: { base: 80 / 48, growth: 80 / 75 },
  dash: { base: 95 / 35, growth: 55 / 60 },
  neutralB: { base: 60 / 30, growth: 100 / 90 },
  dance4neutral: { base: 85 / 74, growth: 125 / 103 },
  dtilt: { base: 50 / 40, growth: 1 },
  usmash: { base: 40 / 45, growth: 95 / 90 },
  bair: { base: 1, growth: 94 / 85 },
  uair: { base: 1, growth: 84 / 80 },
  dair: { base: 20 / 30, growth: 80 / 70 },
};
/** チップ時の baseKb/growthKb 倍率。チップのない技・マルス以外は null。 */
function tipperKbMult(f: FighterState, kind: AttackKind): { base: number; growth: number } | null {
  if (f.charId !== "marth") return null;
  if (kind === "sideB") {
    // ダンシングブレイド 4 段目 (中立) のみチップ倍率がある (C-M1)。
    if (f.danceStage === 4 && (f.danceBranch === "neutral" || f.danceBranch == null)) return TIPPER_KB.dance4neutral;
    return null;
  }
  // 比が未確認の技は倍率なし (null) を返す。横強の比の流用は誤りのため廃止。
  // (弱1/弱2・空N・下スマ前後・空前は段別・前後で比が違うため、単一の比では
  // 表現できない。現状は倍率なしとし、段別チップ絶対値への移行は別途行う)。
  return TIPPER_KB[kind] ?? null;
}

/** 部位別ダメージの解決 (NEW_CHARS N1)。d の tip / tipFrames / damageFalloff /
    meteorFrames を見て、そのヒットの実ダメージ・メテオ・電気・セミスパイクを返す。
    先端がある技は、先端に当たったときだけチップダメージ・メテオ・電気・
    セミスパイクが付く (マルス空下・ヨッシー空前・ファルコンのニー)。
    根元は通常判定になる。 */
function resolveZoneHit(
  f: FighterState,
  victim: FighterState,
  d: AttackDef,
  dmg: number,
  frame: number,
  scale?: number,
): { damage: number; spike: boolean; electric: boolean; effect?: HitEffect; semiSpike: boolean; shieldBonus: number; baseKb?: number; growthKb?: number; angleDeg?: number } {
  // S-SM1: tip・メテオ・時間減衰のダメージも、渡された dmg と同じ倍率
  // (ため・肘・dmgScale) を受ける。旧式は def の素の値をそのまま返し、
  // ため倍率が tip ヒット (マリオ横スマ甘 17.8% 等) で全く効かなかった。
  // scale は呼出側が dmg / baseDmg で渡す。未指定時は dmg / d.damage から推定する。
  // (ftilt 角度別分岐は設計上倍率なしのため対象外。マルス上B分岐は dmg をそのまま返す)。
  const dmgMult = scale ?? (d.damage > 0 ? dmg / d.damage : 1);
  let damage = dmg;
  // 時間減衰 (ファルコンキック・サムス空N・ヨッシー空N など): 最後に当てはまる段を採用する (倍率も掛ける)。
  if (d.damageFalloff) {
    for (const fall of d.damageFalloff) {
      if (frame >= fall.fromF) damage = fall.damage * dmgMult;
    }
  }
  // 遅れ KB (0506 NEW10: サムス空後。非先端ヒットの後半だけ KB が弱い)。
  // 先端分岐は tipBaseKb/tipGrowthKb が優先されるため、ここは非先端の戻り値で使う。
  let kbFallBaseKb: number | undefined;
  let kbFallGrowthKb: number | undefined;
  if (d.kbFalloff) {
    for (const fall of d.kbFalloff) {
      if (frame >= fall.fromF) { kbFallBaseKb = fall.baseKb; kbFallGrowthKb = fall.growthKb; }
    }
  }
  // 吹っ飛び角度の既定: 技定義の angleDeg (フォックス空中イリュージョン 60° など)。
  // シールドブレイカーの角度変更 (C-M11): 上は急角度、下は浅い角度 (近似値)。
  let angleDeg: number | undefined = d.angleDeg;
  if (f.charId === "marth" && d.kind === "neutralB" && f.shieldBreakerAngle !== 0) {
    angleDeg = f.shieldBreakerAngle === 1 ? 60 : 15;
  }
  // ドルフィンスラッシュ (C-M10): 先端は桜井角度 (361°・地上の相手は水平)、
  // 根本は 74° で上へ。後半 (実F7〜・zoneFrame 6〜) は BKB20/KBG90 で吹っ飛びが弱い (前半 70/74)。
  // 先端・根元の境界は def の tipFrom (196Z3 §51)。旧 50px は押し出し後の
  // 最小隣接距離 (マルス 54 + リンク 61 の半幅和 57.5px) を下回り、根元が
  // 到達不能だった (先端・根元とも 43.6°)。tipFrom 68px なら隣接は根元、
  // 剣先 (78.5px) は先端になる。角度も def 参照 (先端 angleDeg・根元 rootAngleDeg)。
  if (f.charId === "marth" && d.kind === "upB") {
    const dist = Math.abs((victim.x + victim.w / 2) - (f.x + f.w / 2));
    const late = frame >= 6; // zoneFrame 6 = 実F7の第1サブ (7%のみの初F)。実F6は 11% が優先のため半Fこぼれは許容 (fromF と同じ規則)。
    const tipFrom = d.tipFrom ?? 50;
    return {
      damage,
      spike: false, electric: false, effect: d.effect, semiSpike: false, shieldBonus: d.shieldBonus ?? 0,
      baseKb: late ? d.baseKb * (20 / 70) : d.baseKb,
      growthKb: late ? d.growthKb * (90 / 74) : d.growthKb,
      angleDeg: dist >= tipFrom ? (d.angleDeg ?? 361) : (d.rootAngleDeg ?? 74),
    };
  }
  // 角度付き横強 (P-1。本家: 横強は斜め入力で角度が付き、ダメージ・KB が変わる。
  // ピカチュウ: 上 10% / 正面 9% / 下 8%。ファルコン: 角度付き 9%・先端 10%。
  // tiltAngle は攻撃開始時に記録する (ActiveAttack.tiltAngle)。ftilt 以外では読まない。
  // 角度別 KB が未指定の技は技全体の baseKb/growthKb を使う。先端は angleTip (未指定時は tip)。
  // ftilt には charge/elbow/shorthop のダメージ倍率は掛からないため、def の角度別
  // ダメージをそのまま使う (dmg 引数は使わない)。
  if (d.kind === "ftilt") {
    const ta = f.attack?.tiltAngle ?? 0;
    if (ta !== 0) {
      const angDmg = ta === 1 ? d.angleUpDamage : d.angleDownDamage;
      if (angDmg != null) {
        const tip = isTipDistance(f, victim, d);
        const angBase = ta === 1 ? d.angleUpBaseKb : d.angleDownBaseKb;
        const angGrowth = ta === 1 ? d.angleUpGrowthKb : d.angleDownGrowthKb;
        return {
          damage: tip ? (d.angleTip ?? d.tip ?? angDmg) : angDmg,
          spike: false, electric: !!d.electric,
          effect: d.effect ?? (d.electric ? "electric" : undefined),
          semiSpike: !!d.semiSpike, shieldBonus: d.shieldBonus ?? 0,
          baseKb: tip ? (d.angleTipBaseKb ?? angBase) : angBase,
          growthKb: tip ? (d.angleTipGrowthKb ?? angGrowth) : angGrowth,
          angleDeg,
        };
      }
    }
  }
  // 角度の時間減衰 (0506 NEW12: ヨッシー横強 クリーン 88°・遅れ 85°)。
  // 最後に当てはまる段を採用する (damageFalloff と同じ規則)。角度付き横強の
  // 早期リターン・マルス上Bの早期リターンの後に置く (そちらは影響を受けない)。
  if (d.angleFalloff) {
    for (const fall of d.angleFalloff) {
      if (frame >= fall.fromF) angleDeg = fall.angleDeg;
    }
  }
  // メテオ窓 (マルス空下 F11 のみ・ヨッシー空前 F16–17 など): 窓の外は通常判定。
  const inMeteor = !d.meteorFrames || (frame >= d.meteorFrames[0] && frame <= d.meteorFrames[1]);
  const inTipFrames = !d.tipFrames || (frame >= d.tipFrames[0] && frame <= d.tipFrames[1]);
  if (d.tip != null) {
    if (inTipFrames && isTipDistance(f, victim, d)) {
      // チップ (C-M1): ダメージだけでなく baseKb/growthKb も上がる。
      const mult = tipperKbMult(f, d.kind);
      // 先端の時間減衰 (C-2106-NEW10: セフィロス空前の後半の先端 8%。
      // damageFalloff と同じく最後に当てはまる段を採用する)。
      let tipDmg = d.tip;
      let tipBaseKb = d.tipBaseKb;
      let tipGrowthKb = d.tipGrowthKb;
      if (d.tipFalloff) {
        for (const fall of d.tipFalloff) {
          if (frame >= fall.fromF) {
            tipDmg = fall.damage;
            if (fall.baseKb != null) tipBaseKb = fall.baseKb;
            if (fall.growthKb != null) tipGrowthKb = fall.growthKb;
          }
        }
      }
      return {
        damage: tipDmg * dmgMult,
        spike: (d.spike ?? false) && inMeteor,
        electric: !!d.electric,
        effect: d.effect ?? (d.electric ? "electric" : undefined),
        semiSpike: !!d.semiSpike,
        shieldBonus: d.shieldBonus ?? 0,
        baseKb: tipBaseKb ?? (mult ? d.baseKb * mult.base : undefined),
        growthKb: tipGrowthKb ?? (mult ? d.growthKb * mult.growth : undefined),
        angleDeg,
      };
    }
    // 3ゾーンの根元 (NEW18): 先端でなく rootDamage があり、距離が rootFrom
    // 未満なら根元ダメージ・KB。R.O.B. 横強・前スマ用 + セフィロス 5 技 (C-2106-NEW11)。
    if (d.rootDamage != null) {
      const dist = zoneDist(f, victim, d);
      const rootFrom = d.rootFrom ?? (d.tipFrom ?? d.reach + d.radius * 0.5);
      if (dist < rootFrom) {
        return {
          damage: d.rootDamage * dmgMult,
          spike: false, electric: false, effect: d.effect, semiSpike: false, shieldBonus: d.shieldBonus ?? 0,
          baseKb: d.rootBaseKb, growthKb: d.rootGrowthKb,
          angleDeg: d.rootAngleDeg ?? angleDeg,
        };
      }
    }
    // 根元の角度 (C-NEW-41): rootAngleDeg がある技は、非先端ヒットをその角度で
    // 打ち出す (クルール空後の酸っぱい 45°。先端は上の tip 分岐で 270° メテオ)。
    return { damage, spike: false, electric: false, effect: d.effect, semiSpike: false, shieldBonus: d.shieldBonus ?? 0, baseKb: kbFallBaseKb, growthKb: kbFallGrowthKb, angleDeg: d.rootAngleDeg ?? angleDeg };
  }
  const isMeteorHit = (d.spike ?? false) && inMeteor;
  return {
    damage: (isMeteorHit && d.meteorDamage != null) ? d.meteorDamage * dmgMult : damage,
    spike: isMeteorHit,
    electric: !!d.electric,
    effect: d.effect ?? (d.electric ? "electric" : undefined),
    semiSpike: !!d.semiSpike,
    shieldBonus: d.shieldBonus ?? 0,
    // メテオ区間の KB (未指定時は技全体の baseKb/growthKb)。
    // 遅れ KB はメテオでない非先端ヒットに適用する (0506 NEW10)。
    baseKb: isMeteorHit ? d.meteorBaseKb : kbFallBaseKb,
    growthKb: isMeteorHit ? d.meteorGrowthKb : kbFallGrowthKb,
    angleDeg,
  };
}

/** ダンシングブレイドの現在の段の移行受付窓 [開始F, 終了F] (NEW_CHARS N3)。
    4 段目は移行なしのため null。 */
function danceChainWindow(f: FighterState): [number, number] | null {
  const spec = getCharacter(f.charId).specials.side;
  if (spec.behavior !== "dancingBlade") return null;
  if (f.danceStage === 1) return spec.chainWindow ?? null;
  const stage = spec.danceStages?.[f.danceStage - 2];
  return stage?.chainWindow ?? null;
}

/** ファイターの攻撃定義 (必殺ワザはキャラの SpecialDef から組み立てる)。 */
// ---- セフィロス: オクタスラッシュの多段ヒット (本家)。
// 多段 2.3%×7 (F36/38/40/42/44/46/48、FKB 90/KBG 60、60°) +
// 〆 7% F50 (361°・BKB 68/KBG 104 → 464/3.54)。初段 F36 は 361°。
const SEPHIROTH_OCTASLASH_HITS: MultiHit[] = [
  // U-P0-3: 多段 7 発をオートリンク (367°) 運びにする。60° 打ち上げだと
  // 段ごとに被害者が右上へ逃げ、5 段目で判定円から外れて合計 12.3% 止まりに
  // なる。本家は多段が相手を連れて進む。ダメージ 2.3% は本家通り。
  // 〆 (7%・361°) は打ち上げのまま。
  { damage: 2.3, startupF: 36, activeF: 1, fixedKb: 90, carry: true, angleDeg: 367 },
  { damage: 2.3, startupF: 38, activeF: 1, fixedKb: 90, carry: true, angleDeg: 367 },
  { damage: 2.3, startupF: 40, activeF: 1, fixedKb: 90, carry: true, angleDeg: 367 },
  { damage: 2.3, startupF: 42, activeF: 1, fixedKb: 90, carry: true, angleDeg: 367 },
  { damage: 2.3, startupF: 44, activeF: 1, fixedKb: 90, carry: true, angleDeg: 367 },
  { damage: 2.3, startupF: 46, activeF: 1, fixedKb: 90, carry: true, angleDeg: 367 },
  { damage: 2.3, startupF: 48, activeF: 1, fixedKb: 90, carry: true, angleDeg: 367 },
  { damage: 7, startupF: 50, activeF: 1, baseKb: 464, growthKb: 3.54, angleDeg: 361 },
];

// ---- セフィロス: フレアの爆発段 (本家)。火の玉の接触から delayF 後に爆発する。
// [0] フレア: 爆発 10.5% (62°・BKB 77/KBG 64 → 473/3.02)。
// [1] メガフレア: 3 段 (3.7% F10-12・3.7% F13-18・〆 9% F19-20)。
// [2] ギガフレア: 3 段 (3.7% F7-8・3.7% F9-24・〆 11% F25-26)。
// ギガフレアの段別 3 値 (3.7/2.7/2.0% 等) は距離別の減衰とみられるため、
// 最も強い値だけを使う (距離減衰は未実装)。
const FLARE_EXPLOSION_STAGES: { delayF: number; damage: number; baseKb?: number; growthKb?: number; fixedKb?: number; angleDeg?: number }[][] = [
  [{ delayF: 3, damage: 10.5, baseKb: 473, growthKb: 3.02, angleDeg: 62 }],
  [
    { delayF: 10, damage: 3.7, fixedKb: 50, angleDeg: 361 },
    { delayF: 13, damage: 3.7, fixedKb: 60, angleDeg: 361 },
    { delayF: 19, damage: 9, baseKb: 541, growthKb: 3.99, angleDeg: 58 },
  ],
  [
    { delayF: 7, damage: 3.7, fixedKb: 50, angleDeg: 115 },
    { delayF: 9, damage: 3.7, fixedKb: 75, angleDeg: 361 },
    { delayF: 25, damage: 11, baseKb: 672, growthKb: 5.65, angleDeg: 54 },
  ],
];

// ---- リトル・マック: KOアッパーカット (本家。KOゲージMAX時のみ NB が置き換わる)。
// 地上版: 35%・80°・BKB 25/KBG 100 → 比率法 -271/13.98。判定 F9-11・総 77F。
// スーパーアーマー F8-9。ガード不能 (ウィッチタイム以外では防げない)。
// 最軽量キャラを約 10%〜、最重量を約 40%〜で撃墜 (検証 E3)。
// 空中版: 13%・BKB 50/KBG 95 → 306/5.38・総 76F。ガード可能・カウンター可能。
const KO_UPPERCUT_SPEC: SpecialDef = {
  name: "KOアッパーカット", desc: "KOゲージMAX時の必殺アッパー。ガード不能の一撃",
  behavior: "koUppercut", damage: 35, baseKb: -271, growthKb: 13.98, angleDeg: 80, lift: 200,
  startup: 9 / 60, active: 3 / 60, recovery: 65 / 60, reach: 40, radius: 52, unblockable: true,
};

/** ジョーカー ガンスペシャル (アルセーヌ版 NB。本家): 1 回の射撃で 3 発。
    地上 F12/18/24・総 41F。1 発目 近/中/遠 6.0/3.0/1.0% (BKB 60/KBG 50)、
    2・3 発目 2.0/1.5/1.0% (BKB 0/KBG 0)。弾速・距離帯は素のガンと共通 (未確認)。 */
const JOKER_GUN_ARSENE_SPEC: SpecialDef = {
  name: "ガンスペシャル", desc: "1 回の射撃で 3 発撃つ",
  behavior: "gun", damage: 6.0, baseKb: 369, growthKb: 1.51, angleDeg: 361, lift: 40,
  startup: 12 / 60, active: 13 / 60, recovery: 16 / 60, reach: 34, radius: 22, indirect: true,
};
/** ジョーカー エイガオン (アルセーヌ版横B。本家): 発生 16F・総 57F。
    飛び道具 1.0% (90°・BKB 35/KBG 20) F16-32、爆発は F1/6/11/16 に
    多段 0.5%×3 + 〆 2.5%。呪い: 40F 間隔で 1.5% ずつ、321F 持続、合計 17%。
    シールドでは爆発しない。エイハより速く・遠く・範囲が広い。 */
const JOKER_EIGAON_SPEC: SpecialDef = {
  name: "エイガオン", desc: "速く遠い呪いの弾。多段爆発と強い呪い",
  behavior: "eiha", damage: 1.0, baseKb: 206, growthKb: 0.23, angleDeg: 90, lift: 60,
  startup: 16 / 60, active: 17 / 60, recovery: 24 / 60, reach: 34, radius: 26, projectile: "eiha",
};
/** ジョーカー 反逆の翼 (アルセーヌ版上B。本家): 攻撃判定なし。地上 無敵 1-25F、
    空中 無敵 3-25F。上昇距離が大きい。
    検証 E7: 「総 30F」は誤読で、30 は着地隙の値。UFD は総Fを「**」と記載
    しており総Fは未確認。ここでは上昇・無敵窓 F1-25 の後に短い後隙を置いた
    推定値 (総 35F) を使い、着地隙 30F だけを確定値として載せる (TODO)。 */
const JOKER_WINGS_SPEC: SpecialDef = {
  name: "反逆の翼", desc: "無敵で大きく上昇する。攻撃判定なし",
  behavior: "grapplingHook", damage: 0, baseKb: 0, growthKb: 0, lift: 0,
  startup: 1 / 60, active: 25 / 60, recovery: 9 / 60, landingLagF: 30, reach: 30, radius: 44,
};
/** ジョーカー テトラカーン / マカラカーン (アルセーヌ版下B。本家): 構え F4-31・
    全体無敵 F3-4・総 57F。近接攻撃にはテトラカーン (反撃)、飛び道具には
    マカラカーン (反射) が自動で出る。
    テトラカーン: 反撃 F5-7・総 38F・無敵 1-8F・361°・BKB 80/KBG 51 → 477/2.70。
    反撃ダメージ = min(50, max(12, 被弾ダメージ×1.6))。
    マカラカーン: 反射 F1-29・腕 intangible 1-29F・反射倍率 1.6 倍 (ダメージ) /
    1.9 倍 (速度)。 */
const JOKER_TETRAKARN_SPEC: SpecialDef = {
  name: "テトラカーン / マカラカーン", desc: "近接はカウンター、飛び道具は反射",
  behavior: "tetrakarn", damage: 12, baseKb: 477, growthKb: 2.70, angleDeg: 361, lift: 180,
  startup: 4 / 60, active: 28 / 60, recovery: 25 / 60, reach: 40, radius: 48,
  counterMult: 1.6, reflectDmgMult: 1.6, reflectSpeedMult: 1.9,
  reflectWindow: [1 / 60, 29 / 60],
};

export function attackDefOf(f: FighterState, kind: AttackKind): AttackDef {
  if (kind === "neutralB" || kind === "sideB" || kind === "upB" || kind === "downB") {
    let spec = specialDefOf(f, kind);
    // KOアッパーカット発動中は攻撃開始時の behavior で KO 仕様を使う
    // (specialDefOf は攻撃中の置き換えをしないため)。
    if (kind === "neutralB" && f.attack?.behavior === "koUppercut") spec = KO_UPPERCUT_SPEC;
    // ジョーカー アルセーヌ (本家): 攻撃中の behavior がアルセーヌ版のもの
    // (テトラカーン) か、アルセーヌ召喚中に開始した必殺技 (ガン/エイハ/
    // 反逆の翼) は、攻撃開始時の Arsene spec を使う。
    // (specialDefOf は攻撃中の置き換えをしないため。KOアッパーカットと同型)。
    // 技の途中でアルセーヌが解除されると def が素の技に戻る (既知の端。
    // 解除は tickOnce で行われるため、被弾と同じティックのカウンター・反射
    // 判定ではまだアルセーヌ扱いになる)。
    if (f.charId === "joker" && f.attack?.behavior === "tetrakarn") spec = JOKER_TETRAKARN_SPEC;
    else if (f.charId === "joker" && f.arsene && f.attack?.behavior === "gun" && kind === "neutralB") spec = JOKER_GUN_ARSENE_SPEC;
    else if (f.charId === "joker" && f.arsene && f.attack?.behavior === "eiha" && kind === "sideB") spec = JOKER_EIGAON_SPEC;
    else if (f.charId === "joker" && f.arsene && f.attack?.behavior === "grapplingHook" && kind === "upB") spec = JOKER_WINGS_SPEC;
    // マルス ダンシングブレイド (NEW_CHARS N3): 段・分岐ごとの技データを使う。
    // danceStage 1 = 基本定義 (spec 本体)。2 段目以降は danceStages[段-2] の
    // neutral/up/down を次段の定義として使う (下段がない 2 段目は下入力で neutral)。
    if (spec.behavior === "dancingBlade" && f.danceStage > 1 && spec.danceStages) {
      const stage = spec.danceStages[f.danceStage - 2];
      const branch =
        f.danceBranch === "up" ? stage?.up :
        f.danceBranch === "down" ? (stage?.down ?? stage?.neutral) : stage?.neutral;
      if (branch) spec = branch;
    }
    const d: AttackDef = {
      kind, startup: spec.startup, active: spec.active, recovery: spec.recovery,
      startupF: Math.round(spec.startup * 60),
      activeF: Math.round(spec.active * 60),
      recoveryF: Math.round(spec.recovery * 60),
      landingLagF: spec.landingLagF ?? 0,
      damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
      reach: spec.reach, radius: spec.radius, hitDir: spec.hitDir, cooldown: 0.03,
      // 上必殺ワザ中は横への操縦を残す (復帰でステージへ戻れるように)。他は 0.3。
      moveScale: kind === "upB" ? 0.6 : 0.3,
      // 技ごとのヒットラグ倍率 h。必殺ワザはキャラ既定を使う (カズヤ 0.4 倍など)。
      hitlagMult: getCharacter(f.charId).hitlagMult ?? 1,
      // 多段ヒット (本家 §14-2): DK 上B など。UI は hits の長さで多段を判定する。
      hits: spec.hits,
      // 必殺ワザのメテオ / 電気属性も SpecialDef から伝播させる。
      // (以前はここで落としていたため DK ハンドスラップのメテオや
      //  ピカチュウ ボルテッカーの電気属性がゲーム内で発火しなかった。)
      spike: spec.spike ?? false,
      electric: spec.electric ?? false,
      // ヒット火花の属性 (V-SP1) も SpecialDef から伝播させる。未指定時は
      // electric なら "electric" (ピカチュウ ボルテッカー等)。
      effect: spec.effect ?? (spec.electric ? "electric" : undefined),
      // 着地ヒット (NEW_CHARS: ファルコンキック 9% / ヨッシーボム 4%)。
      landingHit: spec.landingHit,
      // 飛び道具の種類 (NEW_CHARS: ホーミングミサイル / ボム / タマゴ投げ)。
      // 伝播させないとデータチェック (attackDefOf) で読めない。
      projectile: spec.projectile,
      // 部位別ダメージ (NEW_CHARS N1): チップ・減衰・メテオ窓・セミスパイク・
      // シールド削りも SpecialDef から伝播させる。
      tip: spec.tip, tipFrom: spec.tipFrom, tipTo: spec.tipTo, tipFrames: spec.tipFrames, tipBaseKb: spec.tipBaseKb, tipGrowthKb: spec.tipGrowthKb,
      damageFalloff: spec.damageFalloff,
      meteorFrames: spec.meteorFrames, meteorDamage: spec.meteorDamage,
      // 攻撃側だけヒットラグを受けない (カズヤ デビルフィスト。S-M10)。
      noAttackerHitlag: spec.noAttackerHitlag ?? false,
      semiSpike: spec.semiSpike, shieldBonus: spec.shieldBonus,
      // シールドストゥン倍率 m (196Z3 5-2)。SpecialDef から伝播させる。
      shieldstunMult: spec.shieldstunMult,
      // 間接・固定ふっとび・反射窓・反射倍率 (S-PR2b / S-RF1 / C-MA3 / C-MA4 / C-MA5)。
      // SpecialDef から伝播させる (以前は落としていたためケープの固定ふっとびや
      // 反射窓がゲーム内で発火しなかった)。
      indirect: spec.indirect, directProjectile: spec.directProjectile, fixedKb: spec.fixedKb, angleDeg: spec.angleDeg,
      // 根元の吹っ飛び角度 (196Z3 §51。ドルフィンスラッシュ)。SpecialDef から伝播させる。
      rootAngleDeg: spec.rootAngleDeg,
      reflectWindow: spec.reflectWindow,
      reflectDmgMult: spec.reflectDmgMult, reflectSpeedMult: spec.reflectSpeedMult,
      reflectLifeMult: spec.reflectLifeMult, reflectMaxDmg: spec.reflectMaxDmg,
      // カウンターの反撃倍率 (クルール ガットチェック 1.5倍・マルス 1.2倍)。
      counterMult: spec.counterMult,
      // ガード不能 (リトル・マック KOアッパーカット地上版。SpecialDef から伝播)。
      unblockable: spec.unblockable,
    };
    if (spec.behavior === "chargePunch") {
      // ジャイアントパンチ (UFD): フルチャージは地上 28% / 空中 25%。
      // 無ためは地上 10% / 空中 6%。半チャージは地上 19% / 空中 15.5%。
      // DK-NEW-7: 空中は 6+19c (旧 10+15c は「無ため 10% は共通」の誤認)。
      const c = f.attack?.charge ?? 0;
      const punchAir = !(f.attack?.grounded ?? f.grounded);
      d.damage = punchAir ? 6 + 19 * c : 10 + 18 * c;
      // 発生・総Fはため量で変わる (UFD): 無ためは発生 26F / 総 62F
      // (7F のため前ラグ込み)。フルチャージは発生 19F / 総 47F。
      if (c < 1) {
        d.startup = 26 / 60; d.startupF = 26;
        d.recovery = 31 / 60; d.recoveryF = 31;
      }
      // 吹っ飛びもため量で変わる (本家: 無ため BKB45/KBG70、フル BKB35/KBG73。
      // SSB4→SSBU 変更表)。旧: ため量に関わらず固定 420/4.4 で、無ためが
      // フル並みに吹っ飛んでいた。比率法 (2点較正) で換算:
      // growthKb = 7.555×(0.1+d/20)×KBG/100、baseKb = 5.65×(18×KBG/100+BKB)
      // −1.05×d×growthKb。定数は DK横強・フォックス横強・DKダッシュ攻撃など
      // 8技の実績値から逆算 (傾き係数 7.555 は 8技すべてで一致、換算 5.65 は
      // 平均で ±3% 以内)。地上フル: 29/8.27、無ため: 292/3.17。
      // DK-NEW-7: 空中は BKB/KBG も分離する (地上 bkb=45-10c・kbg=70+3c、
      // 空中 bkb=60-20c・kbg=65+7c。無ため空中 393/1.96、フル空中 106/7.34)。
      // 旧「空中はダメージだけが 10+15c で BKB/KBG は同じ」は誤り。
      // 1.05 は新鮮な初撃の陳腐化ダメージ倍率 (kbDamage は与ダメ込みのため)。
      // ヒット適用部の kbScale (1+0.3c) はジャイアントパンチには掛けない
      // (chargeScale と同じく二重計算になるため。2026-11-18 DK NB ラウンド)。
      const bkb = punchAir ? 60 - 20 * c : 45 - 10 * c;
      const kbg = punchAir ? 65 + 7 * c : 70 + 3 * c;
      d.growthKb = 7.555 * (0.1 + d.damage / 20) * (kbg / 100);
      d.baseKb = 5.65 * (18 * (kbg / 100) + bkb) - 1.05 * d.damage * d.growthKb;
    }
    if (spec.behavior === "dashHit" && f.charId === "pikachu") {
      // ロケットずつき (P-13。UFD): ため量でダメージ・発生が変わる。
      // タップ 10%・発生 18F / フルため 21.4%・発生 10F (解除時)。BKB 40/KBG 78 はため量によらず一定。
      const c = f.attack?.charge ?? 0;
      d.damage = 10 + 11.4 * c;
      if (c > 0) { d.startup = 10 / 60; d.startupF = 10; }
      d.growthKb = 7.555 * (0.1 + d.damage / 20) * (78 / 100);
      d.baseKb = 5.65 * (18 * (78 / 100) + 40) - 1.05 * d.damage * d.growthKb;
    }
    // ---- 2026-11-15 新キャラ (NEW_CHARS_2026-11-15.md) ----
    const air = !(f.attack?.grounded ?? f.grounded);
    if (spec.behavior === "chargeShot") {
      // チャージショット (N10): ため量で発生・総F・ダメージが線形に変わる。
      // フルチャージは発生 16F / 総 60F、無ためは発生 3F / 総 44F (MOVE_ASSIGN P0-8。UFD)。
      if ((f.samusCharge ?? 0) >= 1) {
        d.startup = 16 / 60; d.startupF = 16;
        d.active = 1 / 60; d.activeF = 1;
        // C-N4: 空中フルチャージは総 46F (本家: 空中 46F・地上 61F。
        // SmashWiki Samus/Neutral special + UFD。xcord は両方 60F)。
        // 地上は UFD 総 60F (発生 16 + 判定 1 + 後隙 43)。空中は後隙 29F。
        d.recovery = (air ? 29 : 43) / 60; d.recoveryF = air ? 29 : 43;
      } else {
        d.startup = 3 / 60; d.startupF = 3;
        d.active = 1 / 60; d.activeF = 1;
        d.recovery = 40 / 60; d.recoveryF = 40;
      }
    }
    if (spec.behavior === "flare") {
      // フレア (本家): ため段階で発生・総Fが変わる。
      // 段階 0 (タップ〜30F): 発生 41F・総 65F。段階 1 (31F〜): 発生 52F・総 73F。
      // 段階 2 (フル 〜103F): 発生 130F・総 181F。
      const stage = Math.round(f.attack?.charge ?? 0);
      if (stage >= 2) {
        d.startup = 130 / 60; d.startupF = 130;
        d.active = 1 / 60; d.activeF = 1;
        d.recovery = 50 / 60; d.recoveryF = 50;
      } else if (stage === 1) {
        d.startup = 52 / 60; d.startupF = 52;
        d.active = 1 / 60; d.activeF = 1;
        d.recovery = 20 / 60; d.recoveryF = 20;
      } else {
        d.startup = 41 / 60; d.startupF = 41;
        d.active = 1 / 60; d.activeF = 1;
        d.recovery = 23 / 60; d.recoveryF = 23;
      }
    }
    if (spec.behavior === "shadowFlare") {
      // シャドウフレア (本家): ためで発生・総Fが変わる。無ため 発生 16F・総 38F、
      // フルため 発生 42F・総 64F (26F ためで上限。後隙 20F は共通)。
      const cF = f.attack?.charge ?? 0;
      const c = Math.min(26, cF);
      d.startup = (16 + c) / 60; d.startupF = 16 + c;
      d.active = 2 / 60; d.activeF = 2;
      d.recovery = 20 / 60; d.recoveryF = 20;
    }
    if (spec.behavior === "bladeDash" && f.octaslash) {
      // オクタスラッシュ (18F 以上ホールド。本家): 発生 36F・総 104F・着地隙 56F。
      // 多段 2.3%×7 (F36/38/40/42/44/46/48) + 〆 7% F50。着地ヒット 2.3% F1。
      d.startup = 36 / 60; d.startupF = 36;
      d.active = 15 / 60; d.activeF = 15;
      d.recovery = 53 / 60; d.recoveryF = 53;
      d.landingLagF = 56;
      d.hits = SEPHIROTH_OCTASLASH_HITS;
      d.damage = 2.3;
      d.landingHit = { damage: 2.3, fixedKb: 90, growthKb: 60, angleDeg: 60 };
    }
    if (spec.behavior === "armRotor") {
      // アームローター (本家): 連打で多段が増え、〆と総Fが延びる。
      // 最小: 多段 F13/18/23/28/33 + 〆 F44、総 85F、反射 F13-35。
      // 最大 (5 連打): 多段 F13/18/23/28/33/38/43/48/53/58 + 〆 F66、総 107F、反射 F13-60 (UFD)。
      // 総Fの延長はティック側で totalOverride を立てる (ここは hits と反射窓だけ)。
      const m = Math.min(5, f.armRotorMash ?? 0);
      if (m > 0) {
        const hits: MultiHit[] = [];
        for (let k = 0; k < 5 + m; k++) {
          // S-1124-NEW3: 連打拡張の 367° 段にも carry: true（基本定義と同じ）。
          hits.push({ damage: 1.5, startupF: 13 + 5 * k, activeF: 1, fixedKb: 40, carry: true, angleDeg: 367 });
        }
        const finF = m === 5 ? 66 : 44 + 5 * m;
        hits.push({ damage: 3, startupF: finF, activeF: 1, baseKb: 416, growthKb: 3.97, angleDeg: 45 });
        d.hits = hits;
        d.reflectWindow = [13 / 60, Math.min(60, 35 + 5 * m) / 60];
      }
    }
    if (spec.behavior === "gyro" && f.attack?.fail) {
      // ジャイロ 2 個目の失敗モーション (本家): 総 60F、判定なし。
      // KH の FAF 61 を総Fと誤読していた (検証班 2026-11-21 指摘)。総F = FAF - 1。
      d.startup = 1 / 60; d.startupF = 1;
      d.active = 0; d.activeF = 0;
      d.recovery = 59 / 60; d.recoveryF = 59;
    }
    if (spec.behavior === "blaster") {
      // C-N3: フォックス ブラスター空中版 (本家 UFD: 地上 発生 11F・総 36F、
      // 空中 発生 9F・総 34F。SmashWiki は空中 割り込み可 35F (= UFD 総 +1)。
      // 判定 22F・後隙 3F は共通)。発生は spawn 側で d.startupF を使う。
      if (air) {
        d.startup = 9 / 60; d.startupF = 9;
        d.recovery = 3 / 60; d.recoveryF = 3;
      }
    }
    if (spec.behavior === "grapplingHook" && !f.arsene) {
      // グラップリングフック (本家): 空中版は総 44F (地上 59F)。
      // 地上版は spec 通り (発生 20 + 判定 7 + 後隙 32 = 59F)。
      // アルセーヌ版 (反逆の翼) は別 spec のためここでは触らない。
      if (air) {
        d.startup = 20 / 60; d.startupF = 20;
        d.active = 7 / 60; d.activeF = 7;
        d.recovery = 17 / 60; d.recoveryF = 17; // 総 44F (検証 E8)。
      }
    }
    if (spec.behavior === "arrow") {
      // 弓矢 (C-L3。本家): ため量で発生・総Fが変わる。無ため発生 16F / 総 44F、
      // フルため発生 52F / 総 80F (後隙 25F は共通)。ダメージ 4〜12%・速度は
      // 発生時に attack.charge から決める (報告書の「4 + 8×(ためF/60)」は
      // 端点 (フル 12%) と合わないため、ため量/36F で換算する)。
      const c = f.attack?.charge ?? 0;
      d.startup = (16 + 36 * c) / 60; d.startupF = Math.round(16 + 36 * c);
      d.recovery = 25 / 60; d.recoveryF = 25; // 総 44〜80F
    }
    if (spec.behavior === "bomb" && f.charId === "link" && f.attack?.bombDetonate) {
      // リモートボムの手動起爆 (C-L2。本家 UFD: 爆発 F12-13・総 39F・
      // 割り込み可 F40)。旧「アニメーション 60F」は行動可能フレームとは別物で、
      // 総 60F は 21F 長すぎた (2026-11-18 調査)。
      d.startup = 12 / 60; d.startupF = 12;
      d.active = 1 / 60; d.activeF = 1;
      d.recovery = 26 / 60; d.recoveryF = 26; // 総 39F
    }
    if (spec.behavior === "shieldBreaker") {
      // シールドブレイカー (N9): ため量でダメージ・チップ・シールド削りが上がる。
      // フルチャージは 22% / 先端 24% / 削り 50。未ためは 8% / 先端 9% / 削り 25。
      const c = f.shieldBreakerCharge ?? 0;
      if (c >= 1) {
        d.damage = 22; d.tip = 24;
      } else {
        d.damage = 8 * (1 + 1.2 * c);
        d.tip = 9 * (1 + 1.2 * c);
      }
      d.shieldBonus = 25 + 25 * c;
    }
    if (spec.behavior === "flareBlade") {
      // フレアブレード (本家 SmashWiki「Chrom (SSBU)/Neutral special」):
      // ため 240F (8 ハーフ秒) でフルチャージ。ダメージ = 8 + ためF/6
      // (フル直前 47.83%)。フルチャージは先端 50%・根元 36%・361°に置き換え
      // (根元は BKB 50/KBG 70 → 335/10.05。tip 機構で分離。NEW14)。KB は比率法
      // (ワーロックパンチと同式: growthKb = 7.555×(0.1+d/20)×(KBG/100)、
      // baseKb = 5.4×(BKB+0.18×KBG)/1.0102)。未ためは BKB 40/KBG 110・49°、
      // baseKb 320 固定。フルは持続 F10-14 (未ためは F10-13)。
      // シールド削りは SmashWiki の SD 値に準拠 (未ため 0・フル 50)。
      // フルは (50+50)×2.38 = 238 で全シールドを即破壊する。
      // ため量は発射時に atk.charge にスナップショットされる (ティック側)。
      const cF = Math.min(240, f.attack?.charge ?? f.chromFlareChargeF ?? 0);
      if (cF >= 240) {
        // フルチャージは先端 50% / 根元 36% (NEW14。tipFrom は既定 reach+radius/2 = 69px。境界は未確認のため要プローブ較正)。
        d.damage = 36;
        d.tip = 50;
        d.tipBaseKb = 347; d.tipGrowthKb = 16.31;
        d.baseKb = 335; d.growthKb = 10.05; d.angleDeg = 361;
        d.shieldBonus = 50;
        d.active = 5 / 60; d.activeF = 5; // フルは F10-14。
      } else {
        const dmg = 8 + cF / 6;
        d.damage = dmg;
        d.baseKb = 320;
        d.growthKb = 7.555 * (0.1 + dmg / 20) * 1.1; // BKB 40/KBG 110 → 比率法。
        d.angleDeg = 49;
        d.shieldBonus = 0;
      }
    }
    if (spec.behavior === "straightLunge") {
      // ストレートラッシュ (本家): ため量でダメージ・発生・総Fが変わる。
      // ためは発射時に atk.charge (0..1) にスナップショットされる。charge の写像は
      // ティック側: 32F で 0、119F で 1 (最小ため 32F が 12% の起点)。
      // 部分ため: ダメージ 12→28.6% に線形で伸びる (UFD。線形は UNVERIFIED)。
      // 無ため地上: 初段 F36-37・12% / 中段 F38-41・10% / 後段 F42-49・8%、総 77F。
      // フルチャージ地上: 発射 F4 + 判定 20F・30%・総 232F (F123-142 相当)。
      // 空中版: 無ため 10%/8%・総 84F、フル 20%・総 232F。
      const c = Math.min(1, f.attack?.charge ?? 0);
      const airL = !(f.attack?.grounded ?? f.grounded);
      if (c >= 1) {
        d.damage = airL ? 20 : 30;
        d.baseKb = airL ? 72 : 68; d.growthKb = airL ? 7.89 : 9.31; d.angleDeg = 361;
        d.startup = 4 / 60; d.startupF = 4;
        d.active = (airL ? 11 : 20) / 60; d.activeF = airL ? 11 : 20;
        d.recovery = (232 - 4 - (airL ? 11 : 20)) / 60; d.recoveryF = 232 - 4 - (airL ? 11 : 20);
        d.hits = [{ damage: d.damage, startupF: 4, activeF: d.activeF, baseKb: d.baseKb, growthKb: d.growthKb, angleDeg: 361 }];
      } else if (airL) {
        const dmg = 10 + 10 * c;
        d.damage = dmg;
        d.startup = 36 / 60; d.startupF = 36;
        d.active = 7 / 60; d.activeF = 7; // F36-42
        d.recovery = 41 / 60; d.recoveryF = 41; // 総 84F
        d.hits = [
          { damage: dmg, startupF: 36, activeF: 4, baseKb: 185, growthKb: 3.63, angleDeg: 35 },
          { damage: dmg - 2, startupF: 40, activeF: 3, baseKb: 185, growthKb: 3.63, angleDeg: 35 },
        ];
      } else {
        const dmg = 12 + 16.6 * c;
        d.damage = dmg;
        d.hits = [
          { damage: dmg, startupF: 36, activeF: 2, baseKb: 305, growthKb: 3.44, angleDeg: 35 },
          { damage: dmg - 2, startupF: 38, activeF: 4, baseKb: 318, growthKb: 2.95, angleDeg: 35 },
          { damage: dmg - 4, startupF: 42, activeF: 8, baseKb: 328, growthKb: 2.46, angleDeg: 35 },
        ];
      }
    }
    if (spec.behavior === "joltHaymaker") {
      // ジョルトブロー (NEW6): B を押し続けるとパンチが遅れる (最大 +17F)。
      // 最速 F8-14・総 60F (地上) / 53F (空中)、最遅 F25-31・総 77F / 70F。
      const delay = Math.min(17, Math.max(0, Math.round(f.attack?.joltDelayF ?? 0)));
      const airJ = !(f.attack?.grounded ?? f.grounded);
      const su = 8 + delay;
      d.startup = su / 60; d.startupF = su;
      d.active = 7 / 60; d.activeF = 7;
      const rec = airJ ? 38 : 45;
      d.recovery = rec / 60; d.recoveryF = rec;
    }
    if (spec.behavior === "koUppercut") {
      // KOアッパーカット (本家): 地上版はガード不能・スーパーアーマー F8-9 (armorFor)。
      // 空中版はガード可能で弱い (13%)。地上 35%・総 77F、空中 13%・総 76F。
      const airK = !(f.attack?.grounded ?? f.grounded);
      if (airK) {
        d.damage = 13; d.baseKb = 306; d.growthKb = 5.38;
        d.recovery = 64 / 60; d.recoveryF = 64; // 総 76F (9+3+64)
        d.unblockable = false;
      }
    }
    if (spec.behavior === "risingUppercut") {
      // ライジングアッパーカット (本家。NEW8): 多段は地上・空中とも
      // F6/10/14/18 (UFD。KH の「地上版 1F 遅い」は不採用)。
      // 地上: 多段 F6-21・最終段 F27 (基本定義の値)。
      // 空中: 多段 F6-21・最終段 F26。総Fは両方 57F。
      const airU = !(f.attack?.grounded ?? f.grounded);
      if (airU) {
        d.active = 24 / 60; d.activeF = 24; d.recovery = 30 / 60; d.recoveryF = 30;
        d.hits = [
          { damage: 3, startupF: 3, activeF: 1, fixedKb: 155, angleDeg: 103 },
          { damage: 1, startupF: 6, activeF: 1, baseKb: 276, growthKb: 0.57, angleDeg: 367 },
          { damage: 1, startupF: 10, activeF: 1, baseKb: 276, growthKb: 0.57, angleDeg: 367 },
          { damage: 1, startupF: 14, activeF: 1, baseKb: 276, growthKb: 0.57, angleDeg: 367 },
          { damage: 1, startupF: 18, activeF: 1, baseKb: 276, growthKb: 0.57, angleDeg: 367 },
          { damage: 3, startupF: 26, activeF: 1, baseKb: 436, growthKb: 3.59, angleDeg: 80 },
        ];
      }
    }
    if (spec.behavior === "soaringSlash") {
      // ソアリングスラッシュ (本家): 上昇中はほぼ横移動なし。
      d.moveScale = 0;
    }
    if (spec.behavior === "falconPunch") {
      // ファルコンパンチ (本家): 反転版は発生 62F / 総 117F / 地上 28% / 空中 25%。
      // 通常版は発生 53F / 総 103F / 地上 25% / 空中 22%。
      if (f.punchReversed) {
        d.startup = 62 / 60; d.startupF = 62;
        d.active = 5 / 60; d.activeF = 5;
        d.recovery = 50 / 60; d.recoveryF = 50;
        d.damage = air ? 25 : 28;
        // 反転版は KB も強い (UFD: BKB 17→25、KBG 22→25)。比率で換算する。
        d.baseKb = d.baseKb * 25 / 17;
        d.growthKb = d.growthKb * 25 / 22;
      } else {
        d.startup = 53 / 60; d.startupF = 53;
        d.active = 5 / 60; d.activeF = 5;
        d.recovery = 45 / 60; d.recoveryF = 45;
        d.damage = air ? 22 : 25;
      }
    }
    if (spec.behavior === "hammer" && f.charId === "ganondorf" && kind === "neutralB") {
      // ワーロックパンチ (196N。UFD): 地上通常 30% / 発生 70F / 総 117F、反転 37% / 発生 80F / 総 127F。
      // 空中は通常 38% / 反転 40% (地上より強い)。反転の鎧は F21-75 (armorFor で切り替わる)。
      // KB は版ごとに BKB/KBG が違う (KH-Ult。C班): 地上通常 BKB 120/KBG 42 → 561/5.08、
      // 反転地上 BKB 30/KBG 100、空中 BKB 30/KBG 100、空中反転 BKB 40/KBG 100。
      // 比率法で直接計算する (DK ジャイアントパンチと同じ式)。反転・空中版は高ダメージ+
      // KBG 100 のため baseKb が負になるが、kbDamage >= d の範囲では kb は正になる
      // (反転地上 37%: -301 + 37×14.73 = 244)。旧の BKB 15/KBG 26 基準のスケールは
      // 誤りだった (地上通常の KB が本家の約 1/40 になっていた) ため置き換える。
      const rev = !!f.warlockReversed;
      d.startup = (rev ? 80 : 70) / 60; d.startupF = rev ? 80 : 70;
      d.active = 4 / 60; d.activeF = 4;
      d.recovery = 43 / 60; d.recoveryF = 43;
      d.damage = air ? (rev ? 40 : 38) : (rev ? 37 : 30);
      const bkb = air ? (rev ? 40 : 30) : (rev ? 30 : 120);
      const kbg = air ? 100 : (rev ? 100 : 42);
      d.angleDeg = air ? 30 : (rev ? 361 : 50);
      d.growthKb = 7.555 * (0.1 + d.damage / 20) * (kbg / 100);
      d.baseKb = 5.65 * (18 * (kbg / 100) + bkb) - 1.05 * d.damage * d.growthKb;
    }
    if (spec.behavior === "falconKick") {
      // ファルコンキック (本家): 地上版は発生 13F / 判定 21F / 総 68F、
      // 空中版は発生 14F / 判定 14F / 総 56F。ダメージ減衰も段違い。
      if (air) {
        d.startup = 14 / 60; d.startupF = 14;
        d.active = 14 / 60; d.activeF = 14;
        d.recovery = 28 / 60; d.recoveryF = 28;
        d.damageFalloff = [{ damage: 12, fromF: 18 }, { damage: 9, fromF: 24 }];
      }
    }
    if (spec.behavior === "spinAttack" && air) {
      // リンク回転斬り空中版 (S-M9。UFD): 初段 4.0% F8-9 / 多段 2.0% F12-13・
      // 16-17・19-20・22-23・26-27・31-32・38-39 / 最終 4.0% F47-49。着地隙 30F。
      // 総 91F (C-L5。UFD アニメーション長。本家 79F は誤り)。地上版は単発 14% (減衰あり)。
      // 前後ヒット分離 (C-L5): 後ヒット 2.0% は後方 (hitDir "back") で F12・19・26・38 の
      // 1F 後ろ (F13・20・27・39) に出す。多段ヒット経路は 1 段ずつ順に処理するため、
      // 同じ F の前後 2 段は前段が外すと後段の窓が過ぎて出ない。そのため後段を 1F ずらす。
      // 多段は isRise の既定で運ぶ (carry。オートリンク 367° 相当)。最終段は桜井角度・
      // ヒットラグ 2.0 倍。各段の角度は本家値 (C-NEW-5: 前 367°/367°/83°/69°・
      // 後 145°/145°/150°/160°)。S-2203 のゲートにより具体角度 (83°/69°/145°/150°/
      // 160°/361°) は carry を上書きして吹っ飛びに反映される。367° の段だけ carry
      // (オートリンク相当) のまま。角度なしの段 (F12・19・26・38) も carry する。
      // 前 F12・19・26・38 の段は本家に前ヒットがない近似のため角度なし。
      d.startup = 8 / 60; d.startupF = 8;
      d.active = 42 / 60; d.activeF = 42;
      d.recovery = 41 / 60; d.recoveryF = 41; // 総 91F
      d.damage = 4.0;
      d.hits = [{ damage: 4.0, startupF: 8, activeF: 2, angleDeg: 367 }, { damage: 2.0, startupF: 12, activeF: 2 }, { damage: 2.0, startupF: 13, activeF: 2, hitDir: "back", angleDeg: 145 }, { damage: 2.0, startupF: 16, activeF: 2, angleDeg: 367 }, { damage: 2.0, startupF: 19, activeF: 2 }, { damage: 2.0, startupF: 20, activeF: 2, hitDir: "back", angleDeg: 145 }, { damage: 2.0, startupF: 22, activeF: 2, angleDeg: 83 }, { damage: 2.0, startupF: 26, activeF: 2 }, { damage: 2.0, startupF: 27, activeF: 2, hitDir: "back", angleDeg: 150 }, { damage: 2.0, startupF: 31, activeF: 2, angleDeg: 69 }, { damage: 2.0, startupF: 38, activeF: 2 }, { damage: 2.0, startupF: 39, activeF: 2, hitDir: "back", angleDeg: 160 }, { damage: 4.0, startupF: 47, activeF: 3, angleDeg: 361, hitlagMult: 2.0 }];
    }
    if (spec.behavior === "spinningKong" && f.charId === "donkeyKong" && air) {
      // DK スピニングコング空中版 (S-M9。UFD): 初段 5.0% F4-6 / 多段 1.0% F10-12・
      // 13-14・15-17・18-19・20-21・22-24・25-26・27-29・30-31・32-33・34-36・
      // 37-38 / 最終 2.0% F39-43。着地隙 38F。総 70F (SmashWiki。旧 84F は
      // FightCore のスマブラ4時代の値。DK-NEW-11)。
      d.startup = 4 / 60; d.startupF = 4;
      d.active = 40 / 60; d.activeF = 40;
      d.recovery = 26 / 60; d.recoveryF = 26; // 総 70F
      d.damage = 5.0;
      // DK-NEW-9: 空中版の各段に KB・角度を設定する (旧は全段 def 既定 300/3.4・361°)。
      // 初段 5%・85°・BKB50/KBG10 → 291/0.26 / 回転 1%・367°・BKB55/KBG20 → 331/0.45 /
      // 最終段 2%・361°・BKB72/KBG80 → 484/1.81 (いずれも比率法)。
      d.hits = [{ damage: 5.0, startupF: 4, activeF: 3, baseKb: 291, growthKb: 0.26, angleDeg: 85 }, { damage: 1.0, startupF: 10, activeF: 3, baseKb: 331, growthKb: 0.45, angleDeg: 367 }, { damage: 1.0, startupF: 13, activeF: 2, baseKb: 331, growthKb: 0.45, angleDeg: 367 }, { damage: 1.0, startupF: 15, activeF: 3, baseKb: 331, growthKb: 0.45, angleDeg: 367 }, { damage: 1.0, startupF: 18, activeF: 2, baseKb: 331, growthKb: 0.45, angleDeg: 367 }, { damage: 1.0, startupF: 20, activeF: 2, baseKb: 331, growthKb: 0.45, angleDeg: 367 }, { damage: 1.0, startupF: 22, activeF: 3, baseKb: 331, growthKb: 0.45, angleDeg: 367 }, { damage: 1.0, startupF: 25, activeF: 2, baseKb: 331, growthKb: 0.45, angleDeg: 367 }, { damage: 1.0, startupF: 27, activeF: 3, baseKb: 331, growthKb: 0.45, angleDeg: 367 }, { damage: 1.0, startupF: 30, activeF: 2, baseKb: 331, growthKb: 0.45, angleDeg: 367 }, { damage: 1.0, startupF: 32, activeF: 2, baseKb: 331, growthKb: 0.45, angleDeg: 367 }, { damage: 1.0, startupF: 34, activeF: 3, baseKb: 331, growthKb: 0.45, angleDeg: 367 }, { damage: 1.0, startupF: 37, activeF: 2, baseKb: 331, growthKb: 0.45, angleDeg: 367 }, { damage: 2.0, startupF: 39, activeF: 5, baseKb: 484, growthKb: 1.81, angleDeg: 361 }];
    }
    if (spec.behavior === "fortress" && air) {
      // クッパ ワーリングフォートレス空中版 (S-M9。UFD §7b): 最初 7.0% F6-7 /
      // 多段 1.0%×10 (F8-11・12-15・16-19・20-23・24-27・28-31・32-35・36-39・
      // 40-43・44-47) / 最終 2.0% F48-51。着地隙 36F。総フレームは UFD に無し
      // (地上版 81F を維持)。active は 22F のまま (上昇を active 窓に連動させる
      // ため。hits[] は active の縛りを受けず recovery 中も出る)。
      d.damage = 7.0;
      d.landingLagF = 36;
      d.hits = [{ damage: 7.0, startupF: 6, activeF: 2 }, { damage: 1.0, startupF: 8, activeF: 4 }, { damage: 1.0, startupF: 12, activeF: 4 }, { damage: 1.0, startupF: 16, activeF: 4 }, { damage: 1.0, startupF: 20, activeF: 4 }, { damage: 1.0, startupF: 24, activeF: 4 }, { damage: 1.0, startupF: 28, activeF: 4 }, { damage: 1.0, startupF: 32, activeF: 4 }, { damage: 1.0, startupF: 36, activeF: 4 }, { damage: 1.0, startupF: 40, activeF: 4 }, { damage: 1.0, startupF: 44, activeF: 4 }, { damage: 2.0, startupF: 48, activeF: 4 }];
    }
    if (spec.behavior === "stone" && f.charId === "ganondorf" && air) {
      // ガノン ウィザードフット空中版 (S-M9。UFD §7c): 早いヒット 15.0% F16-18
      // (メテオ) / 遅いヒット 14.0% F19-29。総 57F・着地隙 44F。着地衝撃波 8%
      // (def の shockwave。F2-3 のタイミングは未再現で着地時に即発火)。
      d.startup = 16 / 60; d.startupF = 16;
      d.active = 14 / 60; d.activeF = 14;
      d.recovery = 27 / 60; d.recoveryF = 27; // 総 57F
      d.landingLagF = 44;
      d.damage = 15.0;
      d.hits = [{ damage: 15.0, startupF: 16, activeF: 3, baseKb: 283, growthKb: 6.42 }, { damage: 14.0, startupF: 19, activeF: 11, baseKb: 295, growthKb: 6.04, angleDeg: 80 }]; // 早 15% (BKB 50/KBG 100 → 283/6.42・メテオ) / 遅 14% (BKB 50/KBG 100 → 295/6.04・80°)。旧は両方とも地上 16% の KB (359/4.42) を流用していた (G-9c)
    }
    if (spec.behavior === "stone" && f.charId === "bowser" && air) {
      // クッパボム空中版 (C-B4。本家 UFD): 落下 20% F31〜 (メテオ)、総 55F・
      // 着地隙 55F。旧は landingLagF が上書きされず地上版の 29F が使われていた
      // (2026-11-18 調査)。
      d.startup = 31 / 60; d.startupF = 31;
      d.active = 24 / 60; d.activeF = 24;
      d.recovery = 0; d.recoveryF = 0; // 総 55F
      d.landingLagF = 55;
      d.damage = 20.0;
    }
    if (spec.behavior === "stone" && f.charId === "kirby" && air) {
      // カービィ ストーン空中版 (UFD。196M): 落下ヒット 18% F29-47。変身は
      // F19 からアーマー (armorFor / armorAt で分離済み)。地上版は発生 11F・
      // 衝撃波 14% のため、空中版の判定窓だけ F29-47 へ移す。総 60F は維持
      // (29+19+12)。着地隙 31F (解除) は def のまま。落下ヒット自体は
      // 進行側 (frame >= 29) で既に F29 から出ていた。
      d.startup = 29 / 60; d.startupF = 29;
      d.active = 19 / 60; d.activeF = 19; // F29-47
      d.recovery = 12 / 60; d.recoveryF = 12; // 総 60F
      d.damage = 18; // 落下ヒット (def と同じ値だが明示する)
    }
    if (spec.behavior === "dashHit" && f.charId === "pikachu" && air) {
      // ピカチュウ スカルバッシュ空中版 (S-M9。UFD §7f): 総 74F (地上版 96F)。
      // 発生 18F・判定 F18-52 は地上版と同じ。recovery だけ 43F→21F。
      d.recovery = 21 / 60; d.recoveryF = 21; // 総 74F
    }
    if (spec.behavior === "teleport" && f.charId === "pikachu" && air) {
      // ピカチュウ そらをとぶ空中版 (P-6。UFD): 総 66F (地上版 52F)。
      // 発生 15F・判定 F15-35 は地上版と同じ。recovery だけ 16F→30F。
      d.recovery = 30 / 60; d.recoveryF = 30; // 総 66F
    }
    if (spec.behavior === "homingMissile" && !f.attack?.superMissile && air) {
      // サムス ホーミングミサイル空中版 (S-M9。UFD §7g): 総 59F (地上版 54F)。
      // 発生 18F は同じ。recovery だけ 35F→40F。
      d.recovery = 40 / 60; d.recoveryF = 40; // 総 59F
    }
    if (spec.behavior === "homingMissile" && f.attack?.superMissile) {
      // サムス スーパーミサイル (UFD §7g): 着地隙 30F。旧は landingLagF 未指定で
      // 0.07 秒 (~4F) にフォールバックしていた (2026-11-18 調査)。
      // ホーミングミサイルは UFD に着地隙の記載なし ("--") のため現状維持。
      d.landingLagF = 30;
    }
    if (spec.behavior === "elytra" && !air) {
      // スティーブ エリトラ地上版 (S-M9。UFD §7d): 発生 28F・判定 F28-37 / F38-44。
      // 空中版は発生 23F・判定 F23-32 / F33-39 (def の値)。総フレーム・ダメージは
      // UFD に無しのため、active 17F・recovery 26F・ダメージ 5.0%/3.0% は空中版と同じ。
      d.startup = 28 / 60; d.startupF = 28;
      d.active = 17 / 60; d.activeF = 17;
      d.recovery = 26 / 60; d.recoveryF = 26; // 総 71F (近似。UFD に総フレーム無し)
      d.hits = [{ damage: 5.0, startupF: 28, activeF: 10 }, { damage: 3.0, startupF: 38, activeF: 7 }];
    }
    if (spec.behavior === "devilBlaster" && air) {
      // デビルブラスター空中版 (UFD。196N): 総 67F (地上版 82F)。発生 27F は共通。
      // ダメージは空中 10% (地上 11%)。弾のダメージは発射側 (devilBlaster 分岐) で
      // atk.grounded から決める。ここでは def の表示用ダメージも 10% にする。
      d.recovery = 37 / 60; d.recoveryF = 37; // 総 67F (27+3+37)
      d.damage = 10;
    }
    if (spec.behavior === "devilFist" && air) {
      // デビルフィスト空中版 (S-M10。本家): 総 68F (地上版 66F)。発生 16F・
      // 判定 F16 (11%) / F17-22 (6%) は地上版と同じ。recovery だけ 43F→45F。
      d.recovery = 45 / 60; d.recoveryF = 45; // 総 68F
    }
    if (spec.behavior === "heavensDoor" && air) {
      // カズヤ ヘヴンズドア空中版 (UFD。196M): 総 59F (地上版 49F)。
      // 発生 14F・判定 F14-23 (上昇つかみ) は共通。後隙だけ 25F→35F。
      // 空中版はレイジドライブにならない (開始側で地上限定にする)。
      d.recovery = 35 / 60; d.recoveryF = 35; // 総 59F
    }
    if (spec.behavior === "flameChoke" && air) {
      // ガノン フレイムチョーク空中版 (UFD §7): 着地隙 29F (特殊落下ありなら 20F。
      // エンジンは特殊落下を区別しないため 29F を採用)。旧は landingLagF 未指定で
      // 0.07 秒 (~4F) にフォールバックしていた (2026-11-18 調査)。
      d.landingLagF = 29;
    }
    if (spec.behavior === "raptorBoost") {
      // ラプターブースト (本家): 地上版は発生 10F / 判定 16F / 総 71F、
      // 空中版は発生 19F / 判定 16F / 総 44F・着地隙 22F。
      if (air) {
        d.startup = 19 / 60; d.startupF = 19;
        d.recovery = 9 / 60; d.recoveryF = 9;
        // B4 (2026-11-18 調査): 空中版の着地隙 22F。旧は landingLagF 未指定で
        // 0.07 秒 (~4F) にフォールバックしていた。
        d.landingLagF = 22;
      }
    }
    if (spec.behavior === "handSlap" && air) {
      // DK ハンドスラップ空中版 (UFD。196M): 初段 5% F19-21 / 2段目 6%
      // F28-30 (メテオ)。総 49F・着地隙 10F。旧は発生 12F の単発 5.5% で、
      // 初段が 7F 早く、2段目のメテオ窓もなかった (2026-11-18 調査)。
      // 2段構造は進行側の窓表 (handSlapWin) で出す。ここでは枠だけ整える。
      d.startup = 19 / 60; d.startupF = 19;
      d.active = 12 / 60; d.activeF = 12; // F19-30
      d.recovery = 18 / 60; d.recoveryF = 18; // 総 49F
      d.landingLagF = 10;
      d.damage = 5; // 初段のダメージ (2段目は進行側で 6%)
    }
    if (spec.behavior === "hammer" && f.charId === "kirby" && air) {
      // カービィ ハンマー空中版 (K-1。UFD・Kurogane Hammer): 無ため 16.0%・50°・BKB 60/KBG 78
      // → 比率法 329/5.30。H1 F28-29・H2 F42-43・総 71F (UFD)。SmashWiki技術ページの
      // F26-27/40-41 は 2F 早いため不採用 (K-HAM-NEW-1)。中断可は出典間で 70-72F と
      // 1F ずつずれ、数え方の違いの可能性が高いため総 71F を採用。
      // 地上版は 19% (最大 35%)、空中版は 16% (最大 28%)。
      d.damage = 16;
      d.baseKb = 329; d.growthKb = 5.30; d.angleDeg = 50;
      d.startup = 28 / 60; d.startupF = 28;
      d.active = 16 / 60; d.activeF = 16; // F28-43
      d.recovery = 27 / 60; d.recoveryF = 27; // 総 71F
      d.hits = [
        { damage: 16, startupF: 28, activeF: 2, baseKb: 329, growthKb: 5.30, angleDeg: 50 },
        { damage: 16, startupF: 42, activeF: 2, baseKb: 329, growthKb: 5.30, angleDeg: 50 },
      ];
    }
    if (spec.behavior === "hammer" && f.charId === "kirby") {
      // ハンマーフリップ (K-33。UFD): ため量でダメージが変わる。地上 19→35%・
      // 空中 16→28%。フルチャージは 135F。発生・総Fはため量で変わらない
      // (xcord は 26F/70F のまま。UFD の 11F/54F はため状態からの値で、
      // xcord の 26F はため入り 15F を含むため一致)。ため量は attack.charge に
      // 入る (attackDefOf は f.attack が null の fix-check 呼び出しでも
      // 未ため 19%/16% を返す)。ヒット適用部の chargeScale とは二重計算に
      // なるため、下の chargeOf・chargeScale からハンマーを外してある。
      const c = f.attack?.charge ?? 0;
      const hammerAir = !(f.attack?.grounded ?? f.grounded);
      const hammerDmg = hammerAir ? 16 + 12 * c : 19 + 16 * c;
      d.damage = hammerDmg;
      if (d.hits) d.hits = d.hits.map((h) => ({ ...h, damage: hammerDmg }));
    }
    if (spec.behavior === "screwAttack") {
      // スクリューアタック (本家): 地上版は発生 4F / 判定 23F / 総 40F、
      // 空中版は発生 5F / 判定 24F / 総 49F / 12×1%。無敵は進行側で付ける。
      if (air) {
        d.startup = 5 / 60; d.startupF = 5;
        d.active = 24 / 60; d.activeF = 24;
        d.recovery = 20 / 60; d.recoveryF = 20;
        // 空中版は上昇スピン: 判定を体中心の真上に (hitDir "rise")。汎用の前方
        // オフセット (reach 34) だと真上の相手への距離が横ズレ分だけ伸び、
        // サムス幅 56→67 (196Z3 項目12) で 2 段目が 43.1px→44.4px と半径 44px を
        // 超えて外れ、ヒットストップ＋運びが付かず多段が 6 段で途切れる (§28 回帰)。
        // 地上版は従来通り前方オフセットのまま (前方の相手をすくうため)。
        d.hitDir = "rise";
        // 空中版の多段: 12×1% (F5, 7, 9, …, 27)。発生フレームは近似値（未確認）。
        // 固定ふっとび (S-RF1。Dragdown): 初段 F5-10 は 115、多段 F11-26 は 70、
        // 〆 F27-28 は通常ふっとび。
        d.hits = Array.from({ length: 12 }, (_, i) => {
          const sf = 5 + i * 2;
          const fixedKb = sf <= 9 ? 115 : sf <= 25 ? 70 : undefined;
          // 〆 (F27-28) は 70° (C-SA13。UFD。旧は角度未設定で実効約 40-45°)。
          return { damage: 1, startupF: sf, activeF: 2, ...(fixedKb != null ? { fixedKb } : {}), ...(sf === 27 ? { angleDeg: 70, baseKb: 524, growthKb: 2.72 } : {}) };
        });
      } else {
        // 地上版の多段 (MOVE_ASSIGN P0-9。本家 UFD): 初段 3.0% (F4-6)＋多段
        // 1.0% (F7-11 / F12-14 / F15-24)＋〆 2.0% (F25-26)。総 40F は def のまま。
        // データ側 (SpecialDef.hits) に窓表がある場合はそちらを優先する
        // (fixedKb 付きの本家窓表。S-RF1)。なければエンジンの窓表を使う。
        if (!d.hits) {
          d.hits = [
            { damage: 3.0, startupF: 4, activeF: 3 },
            { damage: 1.0, startupF: 7, activeF: 5 },
            { damage: 1.0, startupF: 12, activeF: 3 },
            { damage: 1.0, startupF: 15, activeF: 10 },
            { damage: 2.0, startupF: 25, activeF: 2 },
          ];
        }
      }
    }
    if (spec.behavior === "fludd") {
      // F.L.U.D.D. (C-MA1。本家): 発射は発生 2F、総 48F (未ため) / 67F (フルチャージ)。
      // ため量は attack.charge (発射時に確定) で読む。後隙は 20F 固定。
      const c = f.attack?.charge ?? f.fluddCharge ?? 0;
      const totalF = Math.round(48 + 19 * c);
      d.startup = 2 / 60; d.startupF = 2;
      d.recovery = 20 / 60; d.recoveryF = 20;
      d.active = (totalF - 22) / 60; d.activeF = totalF - 22;
    }
    if (spec.behavior === "dashHit" && f.charId === "fox") {
      // フォックスイリュージョン (C-F3): 空中版は 5%・角度 60°・BK15/KS148・
      // 総 72F (地上版は 8%・85°・BK35/KS110・総 55F)。地上・空中で定義を分ける。
      if (air) {
        d.damage = 5;
        d.baseKb = 215; // F-NEW-4: 本家 BK15 → 比率法 215 (旧 111 は地上 35 からの比で換算した誤り)
        d.growthKb = 3.91; // F-NEW-4: 本家 KS148 → 比率法 3.91 (旧 3.77)
        d.angleDeg = 60;
        d.startup = 25 / 60; d.startupF = 25;
        d.active = 5 / 60; d.activeF = 5;
        d.recovery = 42 / 60; d.recoveryF = 42; // 総 72F
      }
    }
    if (spec.behavior === "homingMissile" && f.attack?.superMissile) {
      // スーパーミサイル (C-SA9): 発生 21F・総 57F 地上 / 59F 空中
      // (ホーミングは発生 18F・総 54F)。
      d.startup = 21 / 60; d.startupF = 21;
      d.active = 1 / 60; d.activeF = 1;
      d.recovery = (air ? 37 : 35) / 60; d.recoveryF = air ? 37 : 35;
    }
    if (spec.behavior === "samusBomb") {
      // ボム (本家): 地上総 47F / 空中総 48F。
      if (air) {
        d.recovery = 36 / 60; d.recoveryF = 36;
      }
    }
    if (spec.behavior === "thunder" && air) {
      // ピカチュウ かみなり空中版 (UFD。196M): 総 74F (地上版 86F)。
      // 発生 13F・雷の発生位置は共通。後隙だけ 52F→40F。
      d.recovery = 40 / 60; d.recoveryF = 40; // 総 74F
    }
    if (spec.behavior === "dancingBlade") {
      // ダンシングブレイド (本家 / C-A2): 空中 1 段目は発生 9F / 判定 3F / 総 29F
      // (地上版は発生 9F / 判定 3F / 総 39F。2 段目以降は stage 定義のまま)。
      if (air && f.danceStage === 1) {
        d.recovery = 17 / 60; d.recoveryF = 17;
      }
    }
    return d;
  }
  if (kind === "rageDrive") {
    // レイジドライブ (本家 §14-9): コマンド入力版 (→↓↘ + A) は発生 10F / 総 54F。
    // K-RD-NEW-1: 通常版 投げ 13% (BKB 67/KBG 95→449/5.38)、入力版 投げ 16%
    // (BKB 55/KBG 95→385/6.46)。周囲ダメージ (着地衝撃波) は投げ側で分ける。
    const d = getMoveDef(f.charId, kind);
    if (f.attack?.command) {
      d.startup = 10 / 60; d.startupF = 10;
      d.active = 4 / 60; d.activeF = 4;
      d.recovery = 40 / 60; d.recoveryF = 40;
      d.damage = 16;
      d.baseKb = 385;
      d.growthKb = 6.46;
    }
    return d;
  }
  const d = { ...getMoveDef(f.charId, kind) };
  // リトル・マック横スマの下角度 (NEW4): 下入力で 24%・BKB 65/KBG 21 → 337/2.06・361°。
  // 上・正面は 20% のまま。シールド破壊ボーナスは数値未確認のため未実装。
  if (f.charId === "littlemac" && kind === "fsmash" && f.attack?.smashAngle === -1) {
    d.damage = 24; d.baseKb = 337; d.growthKb = 2.06; d.angleDeg = 361;
  }
  // 0506 NEW11: サムス横スマの角度別ダメージ (本家: 上向き 13/15%・下向き 11/13.5%・同 KB)。
  // 正面は 12/14% のまま。angleUpDamage/angleDownDamage は ftilt 専用のため使わない。
  if (f.charId === "samus" && kind === "fsmash" && f.attack?.smashAngle === 1) {
    d.damage = 13; d.tip = 15;
  } else if (f.charId === "samus" && kind === "fsmash" && f.attack?.smashAngle === -1) {
    d.damage = 11; d.tip = 13.5;
  }
  // 弱の連段 (C-MA11。本家: マリオは 3 連ジャブ)。jabStage が立っている間は
  // その段の定義を使う。段 0 (崖上がり攻撃など) は汎用の弱定義のまま。
  if (kind === "jab") {
    const stages = getCharacter(f.charId).jabChain?.stages;
    const st = stages?.[(f.jabStage ?? 0) - 1];
    if (st) {
      d.damage = st.damage;
      d.startup = st.startupF / 60; d.startupF = st.startupF;
      d.active = st.activeF / 60; d.activeF = st.activeF;
      d.recovery = st.recoveryF / 60; d.recoveryF = st.recoveryF;
      // 段別ふっとび (S-HM1相当: マリオは本家換算 1段 204/0.31・2段 204/0.28・
      // 3段 598/1.20。未指定の段は弱定義の baseKb/growthKb のまま)。
      if (st.baseKb != null) d.baseKb = st.baseKb;
      if (st.growthKb != null) d.growthKb = st.growthKb;
      // 段別吹っ飛び角度 (C-L15: リンク弱3段目 30°。未指定の段は技定義のまま)。
      if (st.angleDeg != null) d.angleDeg = st.angleDeg;
      // 段別ヒットストゥン補正 (S-HM1: サムス弱1 +4F・ファルコン弱2 +3F・
      // クルール弱1-2 +4F など。未指定の段は弱定義の hitstunMod のまま)。
      if (st.hitstunMod != null) d.hitstunMod = st.hitstunMod;
      // 段別ガード不能 (K-NEW-6: カズヤ弱10段目。未指定の段はガード可のまま)。
      if (st.unblockable != null) d.unblockable = st.unblockable;
      // 連段の各段は単発ヒット。元の弱定義に hits[] があるキャラ (DK・クルールは
      // 旧「全段を1技の多段ヒットで表現」の名残) はここで消さないと二重ヒットになる。
      d.hits = undefined;
      // マルスのチップ (S-M8): 段ごとにチップダメージが違う (1段 5.0% / 2段 6.0%)。
      if (st.tip != null) d.tip = st.tip;
    }
  }
  // ジョーカー アルセーヌ (本家): 召喚中は通常・空中技にアルセーヌの追加判定が
  // 同時ヒットする。本来は別判定だが、エンジンには同時ヒットの枠がないため、
  // 技のダメージ・KB を強化する近似で再現する (投げ・パンメル・起き上がり・
  // 崖攻撃は強化されない)。getMoveDef は共有参照を返すため、hits は
  // コピーしてから書き換える (コピーしないと他キャラ・他試合に漏れる)。
  if (f.charId === "joker" && f.arsene) {
    if (kind === "jab") {
      // 段別 (弱連段で d が段定義に置き換わった後なので、段ごとに追加する)。
      const st = f.jabStage ?? 0;
      if (st === 1) { d.damage += 0.7; d.baseKb = 205; d.growthKb = 0.31; }
      else if (st === 2) { d.damage += 0.7; d.baseKb = 163; d.growthKb = 0.40; }
      else if (st === 3) { d.damage += 3.1; d.baseKb = 477; d.growthKb = 2.60; }
    } else if (kind === "ftilt") {
      // 2段目: 判定 F13-19 に延長・+5.0% (合計 10.0%)・BKB 60/KBG 106 → 423/2.80・角度 35°・
      // シールドストゥン倍率 2。1段目は変わらない。
      d.hits = d.hits.map((h) => ({ ...h }));
      d.hits[1].activeF = 7;
      d.hits[1].damage += 5.0; // C-NEW-42: 2段目 5.0% → 10.0% (1段目 3.0% は変わらない)。
      d.hits[1].baseKb = 423; d.hits[1].growthKb = 2.80; d.hits[1].angleDeg = 35;
      d.baseKb = 423; d.growthKb = 2.80; d.angleDeg = 35;
      d.shieldstunMult = 2;
    } else if (kind === "utilt") {
      // 多段 +0.7 (287/0.20/367°)・〆 +2.9 (440/4.01/90°、合計 3.9%)。
      d.hits = d.hits.map((h) => ({ ...h }));
      d.hits[1].damage += 0.7; d.hits[1].baseKb = 287; d.hits[1].growthKb = 0.20; d.hits[1].angleDeg = 367;
      d.hits[2].damage += 2.9; d.hits[2].baseKb = 440; d.hits[2].growthKb = 4.01; d.hits[2].angleDeg = 90;
    } else if (kind === "dtilt") {
      // 全窓 +7.0 (466/3.23/82°、合計 13.0%)・シールドストゥン倍率 1.5。
      // BKB は 75 → 55 に下がるが、比率法では baseKb が 464 → 466 と
      // ほぼ変わらないため、KB の変化は成長率 2.00 → 3.23 で表す。
      d.hits = d.hits.map((h) => ({ ...h }));
      for (const h of d.hits) { h.damage += 7.0; h.baseKb = 466; h.growthKb = 3.23; h.angleDeg = 82; }
      d.damage += 7.0; d.baseKb = 466; d.growthKb = 3.23; d.angleDeg = 82;
      d.shieldstunMult = 1.5;
    } else if (kind === "dash") {
      // 2段目 +6.0 (533/2.48/361°、合計 12.0%)・シールドストゥン倍率 1.1。
      d.hits = d.hits.map((h) => ({ ...h }));
      d.hits[1].damage += 6.0; d.hits[1].baseKb = 533; d.hits[1].growthKb = 2.48; d.hits[1].angleDeg = 361;
      d.baseKb = 533; d.growthKb = 2.48;
      d.shieldstunMult = 1.1;
    } else if (kind === "fsmash") {
      // +8.0 (413/5.71/361°、合計 22.0%)・判定 F16-19 に延長・
      // シールドストゥン倍率 0.90625。
      d.damage += 8.0; d.baseKb = 413; d.growthKb = 5.71; d.angleDeg = 361;
      d.active = 4 / 60; d.activeF = 4;
      d.shieldstunMult = 0.90625;
    } else if (kind === "usmash") {
      // +5.0 (490/4.79/83°、合計 17.0%)。腕 intangible F12-17＋6% ダメージ制
      // アーマー F7-11 はエンジンに部位 intangible の表現がないため未実装 (TODO)。
      // 旧コメントの「右腕無敵 F10-14」は誤り (本家は無敵ではなく intangible で、
      // フレームも違う。UFD)。
      d.damage += 5.0; d.baseKb = 490; d.growthKb = 4.79; d.angleDeg = 83;
    } else if (kind === "dsmash") {
      // 前 +6.0 (387/4.78/38°、合計 18.0%)・後ろ +6.0 (366/4.78/30°、合計 18.0%)。
      // 後ろのシールドストゥン倍率 0.9425 は後ろ専用フィールドがないため未実装 (TODO)。
      d.damage += 6.0; d.baseKb = 387; d.growthKb = 4.78; d.angleDeg = 38;
      if (d.backDamage != null) {
        d.backDamage += 6.0;
        d.backBaseKb = 366; d.backGrowthKb = 4.78; d.backAngleDeg = 30;
      }
    } else if (kind === "nair") {
      // 本家は背後の別判定のみ追加だが、エンジンに背後判定の枠がないため
      // 技全体を強化する近似 (正面も強くなる点は本家と違う。TODO)。
      // +4.0 (401/3.15/46°、合計 11.0%)。
      d.damage += 4.0; d.baseKb = 401; d.growthKb = 3.15; d.angleDeg = 46;
    } else if (kind === "fair") {
      // 2段目 +8.0 (404/3.70/34°、合計 13.0%)。
      d.hits = d.hits.map((h) => ({ ...h }));
      d.hits[1].damage += 8.0; d.hits[1].baseKb = 404; d.hits[1].growthKb = 3.70; d.hits[1].angleDeg = 34;
      d.baseKb = 404; d.growthKb = 3.70; d.angleDeg = 34;
    } else if (kind === "bair") {
      // +7.0 (420/3.88/35°、合計 16.0%)。
      d.damage += 7.0; d.baseKb = 420; d.growthKb = 3.88; d.angleDeg = 35;
    } else if (kind === "uair") {
      // 検証 E6: 多段への追加 (uairMulti) は出典なしのため削除。〆だけ強化する。
      // 〆 +7.0 (389/4.29/80°、合計 10.0%)。多段は素のまま。
      d.hits = d.hits.map((h) => ({ ...h }));
      d.hits[1].damage += 7.0; d.hits[1].baseKb = 389; d.hits[1].growthKb = 4.29; d.hits[1].angleDeg = 80;
    } else if (kind === "dair") {
      // 早 F13-14 (8%・310/3.78・38°) / 遅 F15-16 メテオ (8.0%・279/3.63・270°)。
      // 素の空下にはメテオがないが、アルセーヌ版は遅い窓だけメテオになる。
      d.hits = [
        { damage: 8, startupF: 13, activeF: 2, baseKb: 310, growthKb: 3.78, angleDeg: 38 },
        { damage: 8, startupF: 15, activeF: 2, baseKb: 279, growthKb: 3.63, angleDeg: 270, spike: true },
      ];
      d.damage = 8;
    }
  }
  // サムスの Zエア (C-SA1): 2.5% (F8–15) + 4.0% (F16–19)、総 59F、着地隙 8F。
  // 空中つかみで出す汎用 "air" 攻撃をサムス専用の Zエア定義で上書きする。
  // (hits があるため hasMelee は false になり、多段ヒット経路で 2 段が出る)。
  if (f.charId === "samus" && kind === "air") {
    d.damage = 2.5;
    d.startup = 8 / 60; d.startupF = 8;
    d.active = 12 / 60; d.activeF = 12;
    d.recovery = 39 / 60; d.recoveryF = 39;
    d.landingLagF = 8;
    d.reach = 70; // グラップルビームの長いリーチ (近似値)
    d.radius = 22;
    d.hits = [{ damage: 2.5, startupF: 8, activeF: 8 }, { damage: 4.0, startupF: 16, activeF: 4 }];
  }
  // クルール下強は地上 8% + 埋め / 空中 13% で埋めなし (本家: 地上版は埋める)。
  // 地上かどうかは attack.grounded (未指定なら現在の grounded) で判定する。
  // (注: 必殺ワザ用の if ブロックの中に書くと通常技の dtilt では実行されないため、ここに置く)。
  if (f.charId === "krool" && kind === "dtilt") {
    const grounded = f.attack?.grounded ?? f.grounded;
    if (grounded) d.damage = 8;
  }
  // サムス上強の空中版 (S-2。Dragdown): 12%・361°・BKB 40/KBG 100 →
  // 261/5.29。地上版は 13%・270° メテオ (spike) のため、空中では
  // メテオを外し角度を 361° にする。
  if (f.charId === "samus" && kind === "utilt" && !(f.attack?.grounded ?? f.grounded)) {
    d.damage = 12;
    d.baseKb = 261;
    d.growthKb = 5.29;
    d.angleDeg = 361;
    d.spike = false;
  }
  // カズヤ下スマの空中版 (K-4。Dragdown): 地上 BKB 100/KBG 10 に対し
  // 空中は BKB 20/KBG 80。空中 17% → 184/5.74、13% → 132/4.53。
  // P3 2026-11-24: 旧 92 は比率法の半分 (184 が比率法の値)。
  // 地上版は def の 544/0.72 (17%)。空中では KB を弱め、F19 を 13% にする。
  if (f.charId === "kazuya" && kind === "dsmash" && !(f.attack?.grounded ?? f.grounded)) {
    d.baseKb = 184;
    d.growthKb = 5.74;
    d.damageFalloff = [{ damage: 13, fromF: 18 }]; // zoneFrame 18 = 実F19 (遅 13% の初F)。
  }
  // スティーブの素材別ダメージ・金ツールのフレーム (本家 STEVE_SPEC §5)。
  // steveTool がないファイター (フレームデータ表示・fix-check の defXX) は
  // 既定の代表値のまま (既存の §18 チェックを壊さない)。
  if (f.charId === "steve" && f.steveTool) {
    const broken = f.steveTool.tier === "fist" || f.steveTool.durability <= 0;
    const tier = broken ? "fist" : f.steveTool.tier;
    const table = STEVE_TOOL_DAMAGE[kind];
    if (table) d.damage = table[steveTierIdx(tier)];
    // ジャブのヒットストゥン補正 (S-HM1・SmashWiki Hitstun 表: 素材ごとに
    // -10/-7/-5/-3。木 -10 / 石 -7 / 鉄 -5 / 金 -3。ダイヤは最強のため金と同じ -3、
    // 素手は表の -10* (no weapon) に従い -10。弱の全段に適用)。
    // 注: Hitstun 表の原文は "-10* (no weapon) -7/-5* (Stone/Gold) -5/-3* (other)" と
    // 曖昧だが、S-HM1 調査 (2026-11-17) の「木 -10 / 石 -7 / 鉄 -5 / 金 -3」を採用。
    if (kind === "jab") {
      const mod: Record<SteveToolTier, number> = { wood: -10, stone: -7, iron: -5, gold: -3, diamond: -3, fist: -10 };
      d.hitstunMod = mod[tier];
    }
    // ダッシュ攻撃の後半ヒット (S-M7): hits[] の 1 段目は前半、2 段目は後半の
    // 素材別ダメージに置き換える (木の代表値のままだと素材が変わっても後半が 8.4% 固定になる)。
    // d は attackDefOf 内のコピーなので hits を新配列で置き換えても元の def は汚染しない。
    if (table && d.hits && d.hits.length >= 2) {
      const lateTable = STEVE_TOOL_DAMAGE_LATE[kind];
      if (lateTable) {
        const ti = steveTierIdx(tier);
        d.hits = d.hits.map((h, i) => ({ ...h, damage: i === 0 ? table[ti] : lateTable[ti] }));
      }
    }
    if (tier === "gold") {
      const gf = STEVE_GOLD_FRAMES[kind];
      if (gf) {
        d.startupF = gf.startupF;
        d.startup = gf.startupF / 60;
        d.recoveryF = Math.max(1, gf.totalF - gf.startupF - d.activeF);
        d.recovery = d.recoveryF / 60;
      }
    }
  }
  return d;
}

/** UI 用のフレームデータ (60fps換算)。キャラ上書き・必殺ワザ込みの確定値。 */
export function getMoveFrameData(charId: CharacterId, kind: AttackKind): {
  kind: AttackKind; startupF: number; activeF: number; recoveryF: number; landingLagF: number;
  totalF: number; damage: number; baseKb: number; growthKb: number;
  autocancel?: [number, number][];
} {
  // attackDefOf は FighterState を取るが、フレームデータの計算に必要なのは
  // charId と (ためパンチの) charge だけなので最小限のオブジェクトで十分。
  const d = attackDefOf({ charId, attack: null } as FighterState, kind);
  return {
    kind,
    startupF: d.startupF, activeF: d.activeF, recoveryF: d.recoveryF,
    landingLagF: d.landingLagF,
    totalF: d.startupF + d.activeF + d.recoveryF,
    damage: d.damage, baseKb: d.baseKb, growthKb: d.growthKb,
    autocancel: d.autocancel,
  };
}

/** ヒットラグ (本家式: ⌊⌊(d×0.65＋6)⌋ × e × s⌋ フレーム)。
    d = 技のダメージ、e = 電気属性 1.5 倍、s = シールド時 0.67 倍。
    攻撃側と被弾側で同じフレーム数だけ凍結する。
    パリィの追加ヒットラグ (攻撃側 +14F / 防御側 +11F) は applyHit の
    パリィ分岐で加算する (FEEL_COMPLAINTS §3)。旧「パリィ時 0.3 倍」は
    方向が逆だったため廃止。 */
/** ヒットストップの人数倍率表 (S-NEW30。本家: 2P=1、3P=0.925、4P=0.862、5P=0.8116、
    6P=0.77464、7P=0.752464、8P=0.75。添字は人数。1v1 では 1.0)。 */
const HITLAG_PLAYERS_MULT = [1, 1, 1, 0.925, 0.862, 0.8116, 0.77464, 0.752464, 0.75];
/** ヒットラグ (本家式: ⌊⌊⌊(d×0.65+6)×h×e×s⌋×p⌋×c⌋、上限 30F)。
    h = 技ごとの倍率 (既定 1.0。カズヤは 0.2〜0.6 倍)、e = 電気 1.5 倍、
    s = シールド 0.67 倍、p = 人数倍率 (S-NEW30: 2P=1、3P=0.925、4P=0.862、
    5P=0.8116、6P=0.77464、7P=0.752464、8P=0.75)、
    c = しゃがみキャンセル 0.67 倍 (本家では両者にかかる)。
    旧仕様は上限 0.35 秒 (21F) で h・c がなく、強いワザのヒットストップが短かった。
    実装上の注意: 本家の内側の floor は (d×0.65+6)×h×e×s 全体にかかるが、
    旧エンジン (基本部分を先に floor) との互換性を保つため基本部分だけ先に floor する。
    差は最大 1F。シールド時は h<1 を無視する (0 のままなら 0)。0 ダメージは 0F。
    カービィのストーンの ×1.2 (上限後・最大 36F) は applyHit 側で掛ける。
    players は試合の人数 (呼出側で state.fighters.length を渡す)。既定 2 (1v1)。 */
function hitlagSeconds(damage: number, electric: boolean, onShield: boolean, h = 1, crouch = false, players = 2): number {
  if (damage <= 0) return 0;
  if (onShield && h > 0 && h < 1) h = 1;
  const base = Math.floor(damage * 0.65 + 6);
  let frames = Math.floor(base * h * (electric ? 1.5 : 1) * (onShield ? 0.67 : 1));
  // S-NEW30: 人数倍率 p を掛けて再度 floor する (本家式 ⌊⌊(d×0.65+6)×h×e×s⌋×p⌋)。
  frames = Math.floor(frames * (HITLAG_PLAYERS_MULT[Math.max(2, Math.min(8, Math.floor(players)))] ?? 1));
  // F11: ヒットラグ上限 30F はしゃがみ軽減の前に適用する。本家はしゃがみ時の
  // 最大が floor(30x0.67) = 20F。旧コードは軽減後に 30F で頭打ちしていた。
  frames = Math.min(30, frames);
  if (crouch) frames = Math.floor(frames * 0.67);
  return frames / 60;
}

/** ヒットストゥン (本家式: 0.4 × KB − 1 フレーム。ひるみだけ最低 4F)。
    こちらの KB は本家の約 5.4 倍のスケール (px 換算) なので割って換算する。
    バルーンふっとび (GAME_FEEL §2): 32F 超は 32 + 0.1455×(KB−82.5) で
    頭打ち (200KB で上限 49.1F。145KB なら 41F)。32F 以下は線形式のまま。
    S-HS1: 200KB 超は (KB−200)×0.25 で再伸長する (本家 Hitstun 記事:
    FAF80 の頭打ちの先は (KB−200)×0.25。250KB なら 61.6F、300KB なら 74.1F)。
    F6: 90F の上限は撤廃 (本家にヒットストゥンの上限はない。バルーン式の頭打ち・
    再伸長が実質の上限になる)。 */
function hitstunSeconds(kb: number, fixed = false): number {
  const kbReal = kb / 5.4;
  let frames = 0.4 * kbReal - 1;
  // F5: 固定ふっとびはバルーン圧縮なしで 0.4xKB-1 のまま (本家 Knockback 記事:
  // Moves with set knockback retain traditional knockback physics)。
  // マリオ上B多段 180 -> 71.8F (本家 71F)、サムス上B初段 200 -> 79F (本家 79F)。
  if (!fixed && frames > 32) {
    frames = kbReal > 200
      ? 32 + 0.1455 * (200 - 82.5) + (kbReal - 200) * 0.25
      : 32 + 0.1455 * (kbReal - 82.5);
  }
  return Math.max(4 / 60, frames / 60);
}

/** 方向影響 DI (本家 §9)。ヒットストップの最終フレームのスティックで
    ふっとばし角度を最大 9.74° (0.17 rad) 回す。スティックがふっとばし方向と
    垂直のときに最大、平行のときは無効。ふっとばし角度が水平・垂直から 17° 以内の
    ときは効果が減る。タンブルしない弱いふっとばしには DI が効かない
    (diPending が立っているタンブル吹っ飛ばしにのみ適用する)。
    LSI (ふっとばし速度影響): 同じ最終フレームのスティック上下で速度を変える。
    上 = 最大 ×1.095、下 = 最大 ×0.92。ふっとばし角度が 65〜115° / 245〜295° の
    範囲では LSI は無効。角度は数学座標 (0°=右、90°=上) で計算する。 */
function applyDi(f: FighterState, input: FighterInput): void {
  const speed = Math.hypot(f.vx, f.vy);
  if (speed <= 0) return;
  const sx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  const sy = (input.up ? 1 : 0) - (input.down ? 1 : 0);
  if (sx === 0 && sy === 0) return;
  // ふっとばし角度 (数学座標: 画面の vy は下が正なので符号を反転する)。
  const launchAngle = Math.atan2(-f.vy, f.vx);
  const deg = ((launchAngle * 180) / Math.PI + 360) % 360;
  // LSI: 上 ×1.095 / 下 ×0.92。上下方向のふっとばし (65-115° / 245-295°) では無効。
  const lsiDisabled = (deg >= 65 && deg <= 115) || (deg >= 245 && deg <= 295);
  let scale = 1;
  if (!lsiDisabled) {
    if (sy > 0) scale = 1.095;
    else if (sy < 0) scale = 0.92;
  }
  // DI: スティックのふっとばし方向に対する垂直成分で角度を回す。
  // 外積 (L×S) が正 = スティックがふっとばし方向から反時計回り = 角度を増やす向き。
  const lx = Math.cos(launchAngle);
  const ly = Math.sin(launchAngle);
  const perp = lx * sy - ly * sx;
  const nearestCardinal = Math.min(
    Math.abs(deg), Math.abs(deg - 90), Math.abs(deg - 180), Math.abs(deg - 270), Math.abs(deg - 360),
  );
  const cardinalFalloff = Math.min(1, nearestCardinal / 17);
  const rot = 0.17 * Math.max(-1, Math.min(1, perp)) * cardinalFalloff;
  const newAngle = launchAngle + rot;
  const newSpeed = speed * scale;
  f.vx = Math.cos(newAngle) * newSpeed;
  f.vy = -Math.sin(newAngle) * newSpeed;
  if (Math.abs(rot) > 0.001) {
    // DI インジケータ (GAME_FEEL §4): DI が効いた瞬間だけ、最終ふっとばし角度に
    // 沿って青い光の筋を描く (UI が diAngle / diFlashT を読む)。
    f.diAngle = newAngle;
    f.diFlashT = 0.3;
  }
}

/** SDI 逓増の倍率 (S-SDI2 / 本家 §9): 連続して 5 ヒット受けるごとに、
    次の 5 ヒットの SDI 移動距離が 1.15 倍になる。1–5 ヒット目は 1.0 倍、
    6–10 ヒット目は 1.15 倍、11–15 ヒット目は 1.15² 倍…。 */
function sdiMagMult(f: FighterState): number {
  const tier = Math.max(0, Math.floor((f.sdiHitCount - 1) / 5));
  return Math.pow(1.15, tier);
}

/** ASDI (自動ずらし / S-ASDI・本家 §9)。ヒットラグ明けに、電気・麻痺・
    クランプル・オートシフト効果の技にのみ適用され、保持しているスティック
    方向へ自動でずれる。ふっとばし角度が垂直 (70°〜110°未満) の技には
    適用されない。移動量は SDI の約 2/3 (1.33 ユニット ≒ 8px) で、
    対象の技では 2 回分適用される (計 ≒ 16px)。SDI 逓増の倍率も掛かる。
    SDI 禁止 (EWGF) の技には適用されない。DI 適用前に呼ぶこと
    (ふっとばし角度を DI 適用前の速度から読むため)。 */
function applyAsdi(f: FighterState, input: FighterInput): void {
  if (f.sdiBlocked) return;
  const sx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  const sy = (input.up ? 1 : 0) - (input.down ? 1 : 0);
  if (sx === 0 && sy === 0) return;
  // 垂直角度の除外: ふっとばし角度 70°〜110°未満は ASDI なし。
  const deg = ((Math.atan2(-f.vy, f.vx) * 180) / Math.PI + 360) % 360;
  if (deg >= 70 && deg < 110) return;
  // 8 方向に量子化し、SDI と同じく 1 回の移動量を上限とする。
  const mag = 8 * sdiMagMult(f);
  let dx = sx * mag;
  let dy = -sy * mag;
  if (f.grounded && dy < 0) dy = 0;
  const len = Math.hypot(dx, dy);
  if (len > mag) { dx = (dx / len) * mag; dy = (dy / len) * mag; }
  // 2 回分適用 (本家: 電気等の技は ASDI が 2 回分)。
  f.x += dx * 2;
  f.y += dy * 2;
}

/** スマッシュ方向影響 SDI (本家 §9)。ヒットストップの 2F 目以降、新しい
    スティック方向が入るたびに 2 ユニット (約 12px) ずれる。入力間隔は 4F。
    地上にいる相手は上方向へは動けない。8 方向に量子化し、直前の方向と
    違う方向のときだけ有効 (四半円回しで連続入力できる)。
    シールド SDI (S-SH4 / 本家 §9): shieldSdi が立っている間は横方向のみ・
    2/3 の距離 (8px) で、4F 間隔の制限を受けない (新しい方向の規則だけ残る)。 */
function applySdi(f: FighterState, input: FighterInput, state: MatchState): void {
  if (f.sdiTick < 2) return;
  const shield = f.shieldSdi;
  const sx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  const sy = shield ? 0 : (input.up ? 1 : 0) - (input.down ? 1 : 0);
  if (sx === 0 && sy === 0) return;
  // 8 方向コード (0=右、1=右上、2=上、3=左上、4=左、5=左下、6=下、7=右下)。
  const dir = ((Math.round(Math.atan2(sy, sx) / (Math.PI / 4)) % 8) + 8) % 8;
  if (dir === f.sdiDir) return;
  if (!shield && state.fightTime < f.sdiReadyAt) return;
  f.sdiDir = dir;
  if (!shield) f.sdiReadyAt = state.fightTime + 4 / 60;
  // S-SDI2: 連続 5 ヒットごとに 1.15 倍逓増する。
  const mag = (shield ? 8 : 12) * sdiMagMult(f);
  let dx = sx * mag;
  let dy = -sy * mag;
  if (f.grounded && dy < 0) dy = 0;
  const len = Math.hypot(dx, dy);
  if (len > mag) { dx = (dx / len) * mag; dy = (dy / len) * mag; }
  f.x += dx;
  f.y += dy;
}

/** 技の陳腐化 (本家 §8 / S-D9)。直近 9 回のヒットしたワザをキューに入れ、
    同じワザの繰り返しでダメージとノックバックを下げる。SmashWiki
    「Stale-move negation」の位置別減衰: キューの先頭 (直近) から
    0.09, 0.08545, 0.07635, 0.0679, 0.05945, 0.05035, 0.04255, 0.03345,
    0.025。同じワザが複数回ある場合はその位置の減衰を合計する。
    ダメージ倍率 = 1 − (合計減衰)。全 9 回同じワザなら 1 − 0.5305 = 0.4695 倍。
    キューに無いワザは新鮮で 1.05 倍 (Ultimate にも存在する。旧コメントの
    「1.05 倍はスマブラ for の仕様で Ultimate には無い」は誤り)。
    KB には陳腐化・新鮮さの 30% しか乗らない (SmashWiki「Knockback」)。
    完全陳腐化でも KB は約 0.84 倍、新鮮でも 1.015 倍。 */
const STALE_QUEUE_MAX = 9;
const STALE_REDUCTORS = [0.09, 0.08545, 0.07635, 0.0679, 0.05945, 0.05035, 0.04255, 0.03345, 0.025];
function staleDamageMult(f: FighterState, kind: string): number {
  let reduction = 0;
  let found = false;
  for (let i = 0; i < f.staleQueue.length; i++) {
    if (f.staleQueue[i].kind === kind) {
      // S-1106-NEW13: シールドに当てた記録は、その位置の減少率が 0.85倍に
      // 軽減される (本家 SmashWiki「Stale-move negation」: シールドヒットは
      // 通常ヒットより 15% だけ陳腐化が軽い)。KB 倍率はこの値から派生するため
      // 同じく軽減される。
      reduction += (STALE_REDUCTORS[i] ?? 0) * (f.staleQueue[i].shield ? 0.85 : 1);
      found = true;
    }
  }
  if (!found) return 1.05;
  return 1 - reduction;
}
function staleKbMult(f: FighterState, kind: string): number {
  return 0.7 + 0.3 * staleDamageMult(f, kind);
}
function pushStale(f: FighterState, kind: string, shield = false) {
  f.staleQueue.unshift({ kind, shield });
  if (f.staleQueue.length > STALE_QUEUE_MAX) f.staleQueue.length = STALE_QUEUE_MAX;
}
// 陳腐化の記録は同じ tick 内では 1 回だけ (本家: 1 回の使用で
// 陳腐化スロットは 1 つ。直撃 + 衝撃波など複数ヒットでも 1 回)。
// tick が変われば段ごとに記録する (弱 3 連のように段が進むごとに
// 陳腐化するのが本家通り)。applyHit の各経路はこの関数を通す。
// 攻撃インスタンスが不明な飛び道具などは従来通り毎回記録する。
// 注: インスタンス単位 (1 回の使用で 1 回) にすると、スクリューアタック等
// の多段ヒットの後段の KB が下がらず被害者が逃げて段数が減るため、
// フレーム単位の従来通りとする。ヨッシーボムの落下ヒットはホップと
// 同じ downB のため 1 段分だけ stale になる (合計 17.85%。本家の 19.95%
// には届かないが、ホップが当たるようになったことで旧 15.75% から改善)。
function pushStaleOnce(f: FighterState, kind: string, frame: number, shield = false) {
  const atk = f.attack;
  if (atk && atk.kind === kind) {
    if (atk.stalePushFrame === frame) return;
    atk.stalePushFrame = frame;
  }
  pushStale(f, kind, shield);
}

/** ふっとばし速度の現在値 (S-D1b・T-1 / 本家 §9)。launchSpeed は被弾時の
    発射速度 (px/s)。SmashWiki「Hitstun」: 速度は 0.03×KB から毎フレーム
    0.051 単位ずつ減衰する。F9 で初速を本家換算 (KB実 × 9.675 px/s) に
    したため、1 単位 = 9.675/0.03 = 322.5px/s、0.051 単位/F = 987px/s²
    (LAUNCH_DECAY)。換算は近似のため、しきい値も近似値として扱う。 */
function launchSpeedNow(f: FighterState): number {
  return Math.max(0, (f.launchSpeed ?? 0) - LAUNCH_DECAY * f.tumbleT);
}
/** 受け身不能しきい値 (T-1 / 本家 §5): ふっとばし速度 6 単位以上で受け身不可。
    6 単位 (= 200 KB 単位) × 9.675px/s = 1935px/s (DrakRoar invalid_passive_speed=6。
    旧コメントの「6 × 0.03 u/F × 60 × 5.375」は算術が誤り (58px/s になる)。
    F9: 旧 1168 は旧速度換算 194.7px/s/単位の値)。面に当たる瞬間の速度に
    床 0.9 倍・壁/天井 0.95 倍を掛けてから比較する (DrakRoar パラメータ表)。 */
const TECH_SPEED_LIMIT = 1935;
// ファルコンダイブの掴み→爆発投げまでの固定時間 (F)。本家は掴んだら上昇を
// 継続し、固定時間で空中爆発投げ (F-NEW-1)。投げ解放 F17 (C班: SW-Ult
// Captain Falcon (SSBU)/Up special。アニメーション長 71、割り込み可 F40)。
const FALCON_DIVE_CARRY_F = 17;

/** その場回避の全行動用FAF (フレーム。S-SP1。本家 UFD「攻撃FAF / 標準FAF」。
    攻撃用FAF はキャラデータ dodges.spot[0]、全行動用はちょうど +5F (全15キャラで確認済み:
    マリオ 20/25、リンク 21/26、ピカチュウ 19/24、カービィ 21/26、DK 21/26、
    フォックス 18/23、クルール 23/28、スティーブ 20/25、カズヤ 20/25、クッパ 23/28、
    ガノン 23/28、ファルコン 21/26、サムス 21/26、ヨッシー 21/26、マルス 20/25)。
    fighterCharacters.ts には触れないためエンジン側の表にする。 */
const SPOT_DODGE_FULL_FAF: Record<CharacterId, number> = {
  mario: 25, link: 26, pikachu: 24, kirby: 26, donkeyKong: 26, fox: 23, krool: 28,
  steve: 25, kazuya: 25, bowser: 28, ganondorf: 28, falcon: 26, samus: 26, yoshi: 26, marth: 25,
  sephiroth: 25, // その場回避総 20F + 5 (UFD)。
  rob: 25, // その場回避総 20F + 5 (UFD)。
  chrom: 25, // その場回避総 20F + 5 (UFD)。
  littlemac: 28, // その場回避総 23F + 5 (UFD)。
  joker: 25, // その場回避総 20F + 5 (UFD)。
};

/** 方向指定空中回避の無敵窓 [開始F, 終了F] (S-AD4。本家 UFD。全方向共通)。
    開始Fは無方向空中回避の開始Fと同じ、終了Fは開始+18 (3-21 / 2-19 / 4-22 の3種のみ)。
    マリオ 3-21、リンク 3-21、ピカチュウ 2-19、カービィ 3-21、DK 4-22、フォックス 2-19、
    クルール 4-22、スティーブ 3-21、カズヤ 3-21、クッパ 4-22、ガノン 4-22、
    ファルコン 3-21、サムス 3-21、ヨッシー 3-21、マルス 3-21。
    fighterCharacters.ts には触れないためエンジン側の表にする。 */
const AIR_DODGE_DIR_INTANGIBLE: Record<CharacterId, [number, number]> = {
  mario: [3, 21], link: [3, 21], pikachu: [2, 19], kirby: [3, 21], donkeyKong: [4, 22], fox: [2, 19], krool: [4, 22],
  steve: [3, 21], kazuya: [3, 21], bowser: [4, 22], ganondorf: [4, 22], falcon: [3, 21], samus: [3, 21], yoshi: [3, 21], marth: [3, 21],
  sephiroth: [3, 21], // 無方向の無敵開始 3F と同じ開始、終了 = 開始 + 18 (S-AD4)。
  rob: [3, 21], // 無方向の無敵開始 3F と同じ開始、終了 = 開始 + 18 (S-AD4)。
  chrom: [3, 21], // 無方向の無敵開始 3F と同じ開始、終了 = 開始 + 18 (S-AD4)。
  littlemac: [2, 20], // 無方向の無敵開始 2F と同じ開始、終了 = 開始 + 18 (S-AD4)。
  joker: [3, 21], // 方向指定空中回避 無敵 F3-21 (UFD)。
};

/** 回避の陳腐化 (本家 §5 / SmashWiki「Spot dodge」「Air dodge」)。
    S-1106-NEW16: 約1秒以内に回避を繰り返すと陳腐化する (旧 2秒)。
    S-2511-NEW11: 陳腐化レベル n = min(5, dodgeStreak-1)。総Fは式で伸びる:
    その場回避 total = floor(D×(100+6n)/100)+1、fullTotal = round(D_full×(100+6n)/100)
    (D_full = SPOT_DODGE_FULL_FAF)。前ロール floor+1 (P=0.06n)。後ろロールは FAF 基準の
    ceil (S-2606-NEW1: total = ceil((D+1)×(100+10n)/100)-1。DrakRoar のマリオ例 FAF 35→53)。
    無敵開始はその場 floor(3n/5)・ロール floor(4n/5) 遅れ。無敵終了はその場・前ロール -1F、
    後ろロールは DrakRoar 式の補間 (開始とフレーム数を別々に補間。マリオ 16→14 で全 n≥1 一定)。
    dodgeStale (キャラ別固定値) は旧式のため不使用。空中回避はさらに移動距離が
    33% 減る (stale)。呼び出し時に連打回数を更新する。
    1906 NEW9: 空中回避の陳腐化では総Fは増えない (本家 SmashWiki「Air dodge」:
    終了ラグは陳腐化で増えない)。その場回避・ロールは総F増加のまま。
    S-SP1: その場回避は total = 攻撃用FAF、fullTotal = 全行動用FAF を返す。
    S-AD4: 方向指定空中回避の無敵窓はキャラ別 (AIR_DODGE_DIR_INTANGIBLE)。 */
  function dodgeFramesFor(f: FighterState, state: MatchState, kind: "spot" | "roll" | "air", back: boolean, airDir?: AirDodgeDir | null): { total: number; fullTotal: number; invStart: number; invEnd: number; stale: boolean } {
    const char = getCharacter(f.charId);
    // 方向別空中回避 (本家 §14-8: UFD): 方向によって総Fが大きく違う (マリオ: 下 71F /
    // 上 116F、無方向 52F)。無敵窓は方向別がキャラ別で、無方向とは別
    // (FEEL_COMPLAINTS §3。旧コードは無方向の窓を流用し 8F 長かった)。
    const airDirTotal = kind === "air" && airDir != null ? char.airDodgeDirTotals?.[airDir] : undefined;
    const base = kind === "spot" ? char.dodges.spot : kind === "roll" ? (back ? char.dodges.rollBack : char.dodges.rollFwd) : airDirTotal != null ? [airDirTotal, char.dodges.air[1], char.dodges.air[2]] as [number, number, number] : char.dodges.air;
    // S-AD4: 方向指定空中回避の無敵窓はキャラ別 (全方向共通)。無方向はキャラ基礎値。
    const dirInv = kind === "air" && airDir != null ? (AIR_DODGE_DIR_INTANGIBLE[f.charId] ?? [3, 21] as [number, number]) : null;
    const invStartBase = dirInv ? dirInv[0] : base[1];
    const invEndBase = dirInv ? dirInv[1] : base[2];
    // S-SP1: その場回避の全行動用FAF (新鮮時)。陳腐化時は式で伸ばす (下記)。
    const spotFull = kind === "spot" ? (SPOT_DODGE_FULL_FAF[f.charId] ?? base[0] + 5) : base[0];
    const stale = f.dodgeStreak > 0 && state.fightTime - f.dodgeLastT < 1;
    f.dodgeLastT = state.fightTime;
    if (stale) {
      f.dodgeStreak += 1;
      // S-2511-NEW11: 陳腐化レベル n (1〜5)。整数演算 (100+6n)/100・(100+10n)/100
      // で float 誤差を回避 (商は整数から 0.01 以上離れているため floor/ceil/round は安全)。
      const n = Math.min(5, f.dodgeStreak - 1);
      if (kind === "air") {
        // 1906 NEW9: 空中回避は陳腐化でも総Fは新鮮時と同じ (base[0])。無敵窓は従来通り。
        const staleP = Math.min(0.3, 0.06 * n);
        const invDelayF = Math.round(staleP * 10);
        return { total: base[0], fullTotal: base[0], invStart: invStartBase + invDelayF, invEnd: invEndBase + invDelayF, stale: true };
      }
      if (kind === "spot") {
        const total = Math.floor((base[0] * (100 + 6 * n)) / 100) + 1;
        const fullTotal = Math.round((spotFull * (100 + 6 * n)) / 100);
        const invDelayF = Math.floor((3 * n) / 5);
        return { total, fullTotal, invStart: invStartBase + invDelayF, invEnd: invEndBase - 1, stale: true };
      }
      // ロール (back=true が後ろロール)。前ロールは floor+1、後ろロールは FAF 基準の ceil (S-2606-NEW1)。
      const rollP = back ? 10 * n : 6 * n;
      const total = back
        ? Math.ceil(((base[0] + 1) * (100 + rollP)) / 100) - 1
        : Math.floor((base[0] * (100 + rollP)) / 100) + 1;
      const invDelayF = Math.floor((4 * n) / 5);
      if (back) {
        // S-2606-NEW1: 後ろロールの無敵終了は DrakRoar 式で補間する。式は開始Fと無敵フレーム数を
        // 別々に補間する（終了Fを直接補間するのではない）。開始: freshStart + floor(4n/5)
        // （陳腐化時の開始は +4F）。フレーム数: fresh F 枚から stale F 枚へ floor で補間。
        // stale F 枚 = ceil(F/2)（SmashWiki「Roll」表の全9群で一致: マリオ 12→6、
        // フォックス 11→6、サムス 16→8、クッパ 13→7、ベヨネッタ 10→5）。
        // 終了 = 開始 + フレーム数 - 1。マリオ: 16/14/14/14/14/14（DrakRoar 例と完全一致。
        // 調査ファイルの「floor(16-2n/5)」は終了Fへの誤適用で、表と式は食い違わない）。
        // 一律 -2 ではない: フォックス／リトル・マックは終了 13（-1）、サムスは 18/17/17/16/16。
        const freshFrames = invEndBase - invStartBase + 1;
        const staleFrames = Math.ceil(freshFrames / 2);
        const invFrames = Math.floor((freshFrames * 5 + (staleFrames - freshFrames) * n) / 5);
        return { total, fullTotal: total, invStart: invStartBase + invDelayF, invEnd: invStartBase + invDelayF + invFrames - 1, stale: true };
      }
      return { total, fullTotal: total, invStart: invStartBase + invDelayF, invEnd: invEndBase - 1, stale: true };
    }
    f.dodgeStreak = 1;
    return { total: base[0], fullTotal: spotFull, invStart: invStartBase, invEnd: invEndBase, stale: false };
  }

/** つかみ保持時間 (GAME_FEEL §3: 本家式 90 + 1.7p F。p = 被害者の蓄積%。
    0% → 90F (1.5 秒)、100% → 260F (4.33 秒)。%が上がるほど長くなる。
    旧式 (1.4 − 0.006×dmg 秒) は本家と逆向きだったため廃止。
    SMASH_SPEC §5 の「%が上がるほど短くなる」は誤り。 */
function grabHoldTime(victimDamage: number): number {
  return (90 + 1.7 * victimDamage) / 60;
}

/** 崖無敵 (GAME_FEEL §4: 本家式 (60×(a/300)) + (44−(p/120×44)) + 19F。
    a = 空中滞在 F (最大 300)、p = 蓄積% (最大 120)。最小 23F・最大 123F。 */
function ledgeInvulnSeconds(airT: number, damage: number): number {
  const a = Math.min(300, airT * 60);
  const p = Math.min(120, damage);
  // L-1906-NEW4: 最小 23F (本家 SmashWiki「Edge」: minimum 23 frames)。
  // 最悪条件 (120%・滞空 0) では式だけだと 19F になるため下限で守る。最大 123F は変わらない。
  const frames = Math.max(23, (60 * (a / 300)) + (44 - (p / 120) * 44) + 19);
  return frames / 60;
}

/** つかみ判定 (地上の相手にキャラ別射程以内)。成功時はつかみ状態にする。
    射程は CharacterDef.grabReach の立ち値 (CHAR_SIZES_GRABS §3-3 の最遠端を
    マリオ 112px = 12.0u 基準で換算)。走行中 (f.dashing) はダッシュ値を
    使う。振り向きつかみはピボット値 (C-A4: grabKind で判別)。本家は判定先端が
    相手のハートボックスに触れれば成立するため、中心間射程に相手の体半径
    (victim.w / 2) を足す (196Z3 1-1。マリオ同士で実効 139px、本家 135px
    に対し +3%。旧中心間のみは本家より厳しい側の近似だった)。既存の §5
    回帰テスト (105px 届く／120px 届かない) は中心間 112px を固定しており、
    この変更で 120px が届くようになるため期待値の更新が必要 (別ラウンド)。 */
function tryGrabConnect(f: FighterState, state: MatchState): boolean {
  const victim = state.fighters.find(
    // S-LG1: 崖ぶら下がりの相手もつかめる (本家 SmashWiki「Grab」。崖つかみ直後の
    // 無敵中は invuln チェックで弾かれる)。
    // N-TEAM-ATK: 味方攻撃オフのチーム戦では味方をつかめない (本家: 味方攻撃オフ
    // のとき味方への攻撃は当たらない。つかみも攻撃のため対象外)。
    (o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && o.grabImmune <= 0 && o.grabbedBy == null && o.swallowed == null && (o.grounded || o.ledge) && o.downed <= 0 && o.buried <= 0 && o.crumple <= 0 && !(state.teamMode && !state.teamAttack && f.team >= 0 && o.team === f.team),
  );
  if (!victim) return false;
  // つかみが繋がったら壁張り付きは消える (C-2106-NEW8)。
  f.wallClingT = null;
  const dx = victim.x + victim.w / 2 - (f.x + f.w / 2);
  const inFront = Math.sign(dx) === f.facing || Math.abs(dx) < 40;
  // スティーブの釣り竿つかみ (CHAR_SIZES_GRABS §3-3): テザーつかみで射程が
  // 長い。最遠端 31.9u → 298px (grabReach.stand)。ダッシュ／ピボットは
  // 近接枠 12.6u → 118px。
  // サムスのグラップルビーム (NEW_CHARS): テザーつかみで全キャラ最長の射程。
  // grabReach 373px は SSB4 ランキング 40.0u からの暫定値 (推測。Ultimate 実測なし)。
  // 旧ハードコード 220px は短すぎたため grabReach に移行 (2026-11-18 調査)。
  const gr = getCharacter(f.charId).grabReach;
  const gkind = f.grabKind ?? (f.dashing ? "dash" : "stand");
  const range = gr != null ? (gkind === "pivot" ? gr.pivot : gkind === "dash" ? gr.dash : gr.stand) : 112;
  // 相手の体半径を足す (196Z3 1-1。本家は判定先端が相手のハートボックスに
  // 触れれば成立する)。dy は実効ハートボックス (しゃがみ・ダウン等) で見る。
  const effH = victim.h * stateHeightFactor(victim);
  const victimTop = victim.y + victim.h - effH;
  const dyEff = victimTop - f.y;
  // S-LG1: ぶら下がり相手の頭は崖際・つかみ手の足元付近にあるため、垂直判定は
  // 頭とつかみ手の足元 (f.y + f.h) の距離で見る (通常の dyEff では届かない)。
  const dyOk = victim.ledge
    ? Math.abs(victimTop - (f.y + f.h)) < 60
    : Math.abs(dyEff) < 60;
  if (Math.abs(dx) < range + victim.w / 2 && dyOk && inFront) {
    f.grabbing = victim.id;
    victim.grabbedBy = f.id;
    // S-DJ1: つかまれることで二段ジャンプが回復する (本家 SmashWiki「double jump」)。
    victim.jumpsLeft = maxAirJumps(victim);
    victim.grabTimer = grabHoldTime(victim.damage);
    victim.grabElapsed = 0;
    victim.attack = null;
    victim.smashCharge = null;
    victim.grabStartup = 0;
    victim.tumble = false;
    victim.tumbleT = 0;
    victim.vx = 0;
    victim.vy = 0;
    // ヨッシーの二段ジャンプアーマーは攻撃 (つかみも含む) を出すと消える (NEW_CHARS N4)。
    f.djArmorT = 0;
    return true;
  }
  return false;
}

/** スーパーアーマー (本家 §14-3)。技ごとにアーマー窓 (攻撃開始からのフレーム) と
    ダメージ閾値 (指定があればそのダメージ以下の攻撃にだけ有効) を持つ。
    damageThreshold が無い場合は全攻撃に有効 (フル SA)。
    def は攻撃のフレームデータ (クッパのタフガイは技の判定窓を使うため)。
    grounded は攻撃開始時の地上/空中 (DK ジャイアントパンチで窓が変わる)。
    フレイムチョークはつかみ成功時 (commandGrab が立っているとき) のみ SA。 */
type ArmorSpec = { damageThreshold?: number; activeF: number; endF: number; windows?: [number, number][] };
function armorFor(f: FighterState, kind: AttackKind, def: AttackDef, grounded: boolean): ArmorSpec | null {
  const c = f.charId;
  if (c === "donkeyKong") {
    // ジャイアントパンチの SA はフルチャージ時のみ (本家: フルチャージの
    // 地上 F9–20 / 空中 F15–20。無ためは SA なし。旧: ため量に関わらず出ていた)。
    if (kind === "neutralB" && (f.attack?.charge ?? 0) >= 1) return grounded ? { activeF: 9, endF: 20 } : { activeF: 15, endF: 20 };
    if (kind === "sideB") return { activeF: 5, endF: 14 };
    if (kind === "upB") return { activeF: 5, endF: 17 };
  }
  if (c === "kirby") {
    // ストーン (SSBU: 25% ダメージアーマー。変身中は 25% 超の一撃で割れ、
    // 割りの一撃はダメージ半分・ノックバックフル。FEEL_COMPLAINTS §3)。
    // K-20/K-21/K-22: 地上・空中とも閾値 25%。地上 F11-28・空中 F19-46
    // (2.0.0 で空中の F19 以降もダメージ式アーマーに変更。F19-28 の破壊不可 SA は廃止)。
    if (kind === "downB") return grounded ? { damageThreshold: 25, activeF: 11, endF: 29 } : { damageThreshold: 25, activeF: 19, endF: 47 };
    // ハンマー (K-8/C-NEW-14): 本家はフルチャージ時のみ SA F11-17・無敵 F2-10。
    // ためは実装済み (hammerCharge 135F で 0→1。攻撃開始時に charge として渡す)。
    // endF は排他規約のため F11-17 は { activeF: 11, endF: 18 }。
    // (旧コメントの { activeF: 11, endF: 17 } は排他規約と合わず F11-16 になるため誤り)。
    if (kind === "sideB" && (f.attack?.charge ?? 0) >= 1) return { activeF: 11, endF: 18 };
  }
  if (c === "sephiroth" && f.winged) {
    // 片翼の天使のスマッシュアーマー (本家): 発動中のセフィロスの
    // スマッシュは、発生直前に 20% までのダメージを無効化する。
    // 窓は発生直前の 14F (前スマ F10-23・上スマ F14-22・下スマ F10-20)。
    if (kind === "fsmash") return { damageThreshold: 20, activeF: 10, endF: 24 };
    if (kind === "usmash") return { damageThreshold: 20, activeF: 14, endF: 23 };
    if (kind === "dsmash") return { damageThreshold: 20, activeF: 10, endF: 21 };
  }
  if (c === "bowser") {
    // タフガイ (技中ダメージ基準アーマー。C-B2。本家 UFD: 発生前の窓)。
    // 横強 4% F7-9 / 上強 4% F8-10 / 下強 4% F7-9 / 横スマ 10% F17-19 /
    // 上スマ 8% F11-13 + 第2窓 F28-31 / 下スマ 8% F5-11。
    if (kind === "ftilt") return { damageThreshold: 4, activeF: 7, endF: 10 };
    if (kind === "utilt") return { damageThreshold: 4, activeF: 8, endF: 11 };
    if (kind === "dtilt") return { damageThreshold: 4, activeF: 7, endF: 10 };
    if (kind === "fsmash") return { damageThreshold: 10, activeF: 17, endF: 20 };
    if (kind === "usmash") return { damageThreshold: 8, activeF: 11, endF: 14, windows: [[11, 14], [28, 32]] };
    if (kind === "dsmash") return { damageThreshold: 8, activeF: 5, endF: 12 };
  }
  if (c === "ganondorf") {
    // ワーロックパンチ (UFD): 地上通常は鎧 F11-67、反転版は F21-75。空中は鎧なし (196N)。
    if (kind === "neutralB") return grounded ? (f.warlockReversed ? { activeF: 21, endF: 75 } : { activeF: 11, endF: 67 }) : null;
    if (kind === "sideB") return f.commandGrab && grounded ? { activeF: 17, endF: 40 } : null; // 地上版のみ鎧 F17-40。空中版のガノンに鎧はない (本家 SmashWiki)。G-2026-11-19: 旧は空中でも鎧を返していた。
  }
  if (c === "chrom") {
    // ソアリングスラッシュ (UFD): スーパーアーマー F10-30。
    if (kind === "upB") return { activeF: 10, endF: 31 };
  }
  if (c === "littlemac") {
    // 地上スマッシュのスーパーアーマー (本家 UFD): 横スマ F8-15 / 上スマ F8-13 /
    // 下スマ F7-10 および F15-17 (複数窓)。
    if (kind === "fsmash") return { activeF: 8, endF: 16 };
    if (kind === "usmash") return { activeF: 8, endF: 14 };
    if (kind === "dsmash") return { activeF: 7, endF: 11, windows: [[7, 11], [15, 18]] };
    // KOアッパーカット地上版: スーパーアーマー F8-9 (空中版にはない。攻撃開始時の
    // grounded で分ける)。
    if (kind === "neutralB" && f.attack?.behavior === "koUppercut" && (f.attack?.grounded ?? f.grounded)) return { activeF: 8, endF: 10 };
    // ストレートラッシュのため中のダメージ制アーマーは f.attack がないため
    // armorAt の対象外。applyHit 側で別途判定する (macLungeChargeArmor 参照)。
  }
  if (c === "krool") {
    // ベリーアーマー: フル SA。クラウナーランは 12% 閾値。
    if (kind === "ftilt") return { activeF: 5, endF: 11 };
    if (kind === "dash") return { activeF: 7, endF: 28 };
    if (kind === "usmash") return { activeF: 6, endF: 19 };
    if (kind === "dsmash") return { activeF: 8, endF: 21 };
    if (kind === "nair") return { activeF: 6, endF: 30 };
    if (kind === "uair") return { activeF: 6, endF: 20 }; // SmashWiki 6-20 (旧 7-20 は 1F 遅れ)
    if (kind === "dair") return { activeF: 14, endF: 25 };
    if (kind === "sideB") return { damageThreshold: 12, activeF: 6, endF: 63 };
  }
  if (c === "kazuya") {
    if (kind === "fsmash") return { damageThreshold: 10, activeF: 7, endF: 24 };
    if (kind === "usmash") return { damageThreshold: 6, activeF: 7, endF: 11 };
    if (kind === "dsmash") return { damageThreshold: 6, activeF: 7, endF: 15 };
    if (kind === "downB") return { damageThreshold: 10, activeF: 5, endF: 13 };
    // レイジドライブ (UFD): 通常版は SA F5-13、コマンド入力版は SA F4-10。
    if (kind === "rageDrive") return f.attack?.command ? { activeF: 4, endF: 10 } : { activeF: 5, endF: 13 };
  }
  if (c === "falcon") {
    // ラプターブースト (本家: 10% 以下の攻撃に耐えるアーマー。開始 10F・終了 14F。
    // 窓のフレームは仕様書にないため近似値（未確認）)。
    if (kind === "sideB") return { damageThreshold: 10, activeF: 10, endF: 14 };
  }
  return null;
}

/** 現在の攻撃フレームでアーマーが有効か。f.armor にも同じ値が入る (UI 用)。 */
function armorAt(f: FighterState, frame: number): ArmorSpec | null {
  if (!f.attack) return null;
  // K-21: 空中 F19-28 の破壊不可 SA は廃止 (2.0.0 でダメージ式アーマーに変更)。
  // 以後は armorFor のしきい値 25%・F19-46 がそのまま適用される。
  const def = attackDefOf(f, f.attack.kind);
  const spec = armorFor(f, f.attack.kind, def, f.attack.grounded ?? f.grounded);
  if (!spec) return null;
  // 複数窓 (C-B2: クッパ上スマの第2窓) がある技は、どれかの窓に入っていれば有効。
  // SYS-1: armorAt の frame も連続値で、>= A は実F A+1 で初めて真になる。
  // 窓 [a, b) は実フレーム [a, b-1] の意図なので両端を 1F 早める。
  if (spec.windows) return spec.windows.some(([a, b]) => frame >= a - 1 && frame < b - 1) ? spec : null;
  return frame >= spec.activeF - 1 && frame < spec.endF - 1 ? spec : null;
}

/** クルールのベリーアーマー (KR-1。本家 Belly Super Armor)。
    腹に 18.01HP あり、腹へのヒットはダメージを 50/50 で分割する (腹 HP と
    蓄積% に半分ずつ)。実質 36.02HP 分の腹ヒットで割れる。0.08HP/16F で再生
    (0.0025HP/tick)。割れると Special Zoom + シールドブレイク級の硬直
    (triggerShieldBreak と同じ硬直式、ただし吹き上がりはしない)。
    腹へのヒットは胴体中央帯 (身長の 30-80%) かつ前方 (向いている側) のみ。
    後方・頭・脚へのヒットは腹アーマーを素通りする。腹ヒットは攻撃者に最低
    16F のヒットラグを与える。ヒビは 11.5 / 6.1HP (UI が bellyHp から描く)。
    ヒットを吸収したら true (ダメージは半分だけ入る)、腹ヒットでない・HP 0
    なら false (通常ヒット経路へ)。dmg は陳腐化・レイジ・v1 倍率適用後の値。 */
function applyBellyArmor(state: MatchState, attacker: FighterState, victim: FighterState, o: HitOpts, dmg: number): boolean {
  // KR-1b: ダメージ 0 の押し出し (FLUDD・風圧) はアーマーの対象外 (本家:
  // アーマーはダメージのある攻撃だけを防ぐ。風圧は腹アーマーで吸収されず、
  // 腹への 0% ヒットも腹 HP を減らさない)。押し出しは通常ヒット経路へ。
  if (dmg <= 0) return false;
  const cx = victim.x + victim.w / 2;
  const bellyHit = o.y >= victim.y + victim.h * 0.3 && o.y <= victim.y + victim.h * 0.8 &&
    (o.x - cx) * victim.facing >= 0;
  if (!bellyHit) return false;
  if (victim.bellyHp <= 0) return false;
  if (o.staleKind) pushStaleOnce(attacker, o.staleKind, state.frame);
  const half = dmg / 2;
  victim.bellyHp = Math.max(0, victim.bellyHp - half);
  victim.damage = Math.min(999, victim.damage + half);
  attacker.dealt += half;
  attacker.dealtRaw += o.damage / 2;
  addKoGauge(attacker, victim, half, false);
  addRebelGauge(attacker, victim, half, false, state.fighters.length);
  attacker.maxHitDealt = Math.max(attacker.maxHitDealt, half);
  victim.taken += half;
  if (victim.charId === "kazuya" && victim.rage) victim.rageTaken += half;
  victim.flashing = Math.max(victim.flashing, 0.1);
  // 腹ヒットは攻撃者に最低 16F のヒットラグ (本家)。
  attacker.hitlag = Math.max(attacker.hitlag, 16 / 60);
  state.hitEvents.push({
    attacker: attacker.id, victim: victim.id, damage: Math.round(half), x: o.x, y: o.y, kb: 0, heavy: false,
  effect: o.effect,
  });
  // 腹が割れた: Special Zoom + シールドブレイク (本家 SmashWiki「Belly Super Armor」:
  // カメラが Special Zoom し、その場で空中に吹き上がってシールドブレイクと
  // 同じふらふら状態になる。空中で割れた場合はゆっくり降下しながら無敵。
  // triggerShieldBreak が硬直・吹き上がり (vy -1156)・無敵・breaks イベント
  // (UI の音・演出用)・シェイクをまとめて行う。specialZoom と bellyBreak
  // (破片・フラッシュ演出用) はここで立てる)。
  if (victim.bellyHp <= 0) {
    triggerShieldBreak(state, victim);
    state.specialZoom = { x: cx, y: victim.y + victim.h / 2, t: 0.35 };
    state.bellyBreak = { x: cx, y: victim.y + victim.h / 2, t: 0.6, t0: 0.6 };
  }
  return true;
}

/** カービィのスター吐き出しのダメージ (K-3。SmashWiki「Inhale」体重別表)。
    体重帯ごとのスターのダメージ (10-21%)。帯の隙間 (69-74 等) は次の帯を
    適用する。weight は getCharacter(charId).weight の本家体重。 */
function kirbyStarDamage(victim: FighterState): number {
  const w = getCharacter(victim.charId).weight;
  if (w <= 68) return 10;
  if (w <= 81) return 12;
  if (w <= 87) return 13;
  if (w <= 94) return 14;
  if (w <= 100) return 15;
  if (w <= 107) return 16;
  if (w <= 113) return 17;
  if (w <= 118) return 18;
  if (w <= 133) return 20;
  return 21;
}

/** カービィのスター吐き出しの KB (K-32。SmashWiki「Inhale」: 角度 45°・BKB 70・KBG 78。
    ダメージは体重依存 10-21% のため、KB もダメージごとに比率法で計算する。
    飛び道具の KB 較正は未検証のため、数値は要検証扱い。 */
function kirbyStarKb(damage: number): { baseKb: number; growthKb: number } {
  const growthKb = 7.555 * (0.1 + damage / 20) * 0.78;
  const baseKb = 5.65 * (18 * 0.78 + 70) - 1.05 * damage * growthKb;
  return { baseKb: Math.round(baseKb), growthKb: Math.round(growthKb * 100) / 100 };
}

/** 上Bの上昇速度 (px/s)。P1 個別化: 上昇系の上Bは全員 −800px/s で持続だけが
    違っていたが、本家は技ごとに初速・持続が違う。BOUNCE_FTILT_SHIELD §4
    (本家の上昇量は公表なし) のため、現状の実測値を維持しつつ、疑いのある
    ものだけ調整する。DK (−550)・クルール (−430) は 2026-11-15 の実測調整済み
    の値を維持する。ファルコンダイブは現状 27.4u と低すぎる疑いがあるため、
    同じコマンドつかみ上Bのダークダイブ並み (~50u) へ上げる (実測で調整)。
    上昇速度は 1 箇所に集約し、汎用上昇・ドルフィン・ファルコンダイブの
    各サイトから呼ぶ。 */
function upBRiseSpeed(f: FighterState, beh: string): number {
  if (beh === "spinningKong") return f.charId === "donkeyKong" ? -550 : -430;
  // ファルコンダイブ: コマンドつかみ上B (ダークダイブと同じ枠)。
  // S-M1 (2026-11-17・manifest 136): 重力 2600→1826 で慣性上昇が増えたため
  // -1030→-885 に下げ、総上昇を旧値 (~298px) に戻す。
  if (beh === "falconDive") return -830;
  // ダークダイブ: 汎用 -800 だと重力訂正で総上昇が ~347px になり旧値 (~297px)
  // を超える。S-M1 (2026-11-17・manifest 136) で -720 に下げて旧値に戻す。
  if (beh === "darkDive") return -720;
  // ロボバーナー (R.O.B. 上B。本家): 燃料でゆっくり上昇する。
  // 上昇速度は未確認のため -500px/s を仮置き (TODO)。
  if (beh === "roboBurner") return -500;
  // ソアリングスラッシュ (クロム上B。本家: ブレイザーより高く上がる)。
  // 上昇速度は未確認のため -500px/s を仮置き (TODO)。F10-53 の 44F で約 367px 上昇。
  if (beh === "soaringSlash") return -500;
  // 反逆の翼 (ジョーカー アルセーヌ版上B。本家: 上昇距離が大きい)。
  // 上昇速度は未確認のため -1100px/s を仮置き (TODO)。F1-25 の 25F で約 458px 上昇。
  // 素のグラップリングフックは上昇しない (テザー復帰のため、ここでは返さない)。
  if (beh === "grapplingHook" && f.charId === "joker" && f.arsene) return -1100;
  // ライジングアッパーカット (リトル・マック上B。本家): 地上版はそこそこ上昇するが
  // 空中版は上昇量が非常に小さい (復帰の弱さの主因)。上昇量の数値なしのため
  // 地上 -800 / 空中 -250 を仮置き (TODO)。
  if (beh === "risingUppercut") return (f.attack?.grounded ?? f.grounded) ? -800 : -250;
  // ドルフィンスラッシュ (マルス上B。本家: 上昇量 約250-300px)。汎用 -800 だと
  // 上昇 7F で ~93px しか上がらないため -2200 にする (7F × 2200/60 ≈ 257px)。
  // 上昇後の 8F ホバー (vy=0) はそのまま。
  if (beh === "dolphinSlash") return -2200;
  // スクリューアタック (C-SA11。本家: 地上発は勢いよく上昇し、空中発は
  // 上昇が遅い)。地上 -800 / 空中 -600 (空中版の上昇量は未確認のため近似値)。
  // 攻撃開始時の grounded で判定する (上昇中に着地しても空中版のまま)。
  if (beh === "screwAttack") return (f.attack?.grounded ?? f.grounded) ? -800 : -600;
  return -800;
}

/** コマンドつかみの解放 (投げ・外れ・被弾・撃墜時): 掴まれた相手の grabbedBy を消し、
    掴んだ側の commandGrab を消す。 */
function releaseCommandGrab(state: MatchState, grabber: FighterState) {
  const cg = grabber.commandGrab;
  if (!cg) return;
  const victim = state.fighters.find((o) => o.id === cg.target);
  if (victim && victim.grabbedBy === grabber.id) victim.grabbedBy = null;
  grabber.commandGrab = null;
}

/** コマンド投げの吹っ飛び速度を KB 式から計算する (applyHit と同じ式。196Z3 追加1)。
    本家は投げも KB 式で吹っ飛ぶため、固定速度だと高%で弱すぎる (ヘヴンズドアは
    100% で実質 38% 弱かった)。angleDeg 361° は投げでは常に空中扱い (38°) とする
    (投げは相手を浮かせてから打ち出すため)。kbDamage は加算後の蓄積%。
    戻り値は体重・レイジ込みの最終速度のため、throwHit には skipKbMult=true で渡す。 */
function kbThrowVelocity(
  baseKb: number, growthKb: number, angleDeg: number, kbDamage: number,
  victim: FighterState, attacker: FighterState, dir: 1 | -1,
  lift = 0,
  // S-2211-02: ふっとび率 (本家 Launch rate。既定 1.0。コマンド投げの
  // ふっとびにも掛ける。固定ふっとびの経路はないため無条件)。
  launchRate = 1,
): { vx: number; vy: number } {
  const char = getCharacter(victim.charId);
  const weightScale = Math.sqrt(100 / Math.max(50, char.weight));
  const rage = 1 + Math.min(0.1, Math.max(0, (attacker.damage - 35) / 115) * 0.1);
  const kb = (baseKb + kbDamage * growthKb) * weightScale * rage * launchRate;
  let ang = angleDeg;
  if (ang === 361) ang = 38; // 投げは常に空中扱い
  if (ang === 0 && kb / 5.4 >= 120) ang = 32;
  const rad = (ang * Math.PI) / 180;
  // F9: 初速を本家換算 (LAUNCH_SPEED_SCALE) に。vyMult は撤廃 (角度で表現する)。
  const vx0 = kb * 0.9 * LAUNCH_SPEED_SCALE;
  const vy0 = Math.max(100, kb * 0.6 * LAUNCH_SPEED_SCALE);
  const speed = Math.hypot(vx0, vy0);
  return { vx: dir * speed * Math.cos(rad), vy: -speed * Math.sin(rad) - lift * 0.5 * LAUNCH_SPEED_SCALE };
}

/** コマンドつかみの投げを実行する (本家 §14-4)。技ごとに投げのダメージ・吹っ飛びが
    決まっている。投げた後は commandGrab を解放する。 */
function executeCommandGrabThrow(state: MatchState, f: FighterState): void {
  const cg = f.commandGrab;
  if (!cg) return;
  const victim = state.fighters.find((o) => o.id === cg.target);
  if (!victim || victim.stocks <= 0 || victim.respawn > 0) { releaseCommandGrab(state, f); return; }
  const atk = f.attack;
  const beh = atk?.behavior ?? (atk ? behaviorOf(f, atk.kind) : null);
  const kind = atk?.kind;
  const cx = f.x + f.w / 2;
  const cy = f.y + f.h / 2;
  // 怒り (本家 §14-9): カズヤの怒り中は投げのダメージも ×1.1。
  // 片翼の天使 (本家): 発動中のセフィロスの投げも ×1.3 (指令投げも含む)。
  const rageMult = (f.charId === "kazuya" && f.rage ? 1.1 : 1) * (f.winged ? 1.3 : 1);
  // S-NEW12: スタミナ制ではコマンド投げの KB 入力%も 20% として扱う (本家 Stamina)。
  const throwKd = (dmg: number) => (state.staminaHp > 0 ? 20 : victim.damage + dmg * rageMult);
  const throwHit = (dmg: number, vx: number, vy: number, stun: number, meteorSlam = false, effect?: HitEffect, skipKbMult = false) => {
    const total = dmg * rageMult * v1DamageMult(state);
    victim.damage = Math.min(999, victim.damage + total);
    f.dealt += total;
    f.dealtRaw += dmg;
    f.maxHitDealt = Math.max(f.maxHitDealt, total);
    victim.taken += total;
    // N-FS-ROUTES: コマンド投げのダメージも FSメーターに溜まる (releaseThrow と同型)。
    addFsMeterGain(state, f, victim, total);
    if (victim.charId === "kazuya" && victim.rage) victim.rageTaken += total;
    // コマンド投げのふっとびにもレイジと体重係数を掛ける (S-RG3 / S-TH1)。
    // skipKbMult: 速度が既に KB 式 (体重・レイジ込み) の場合は二重に掛けない (196Z3 追加1)。
    const tm = skipKbMult ? 1 : throwKbMult(f, victim);
    victim.vx = vx * tm;
    victim.vy = vy * tm;
    victim.grounded = false;
    victim.groundPlatform = -1;
    victim.hitstun = stun;
    victim.tumble = true;
    victim.tumbleT = 0;
    victim.meteorSlam = meteorSlam;
    victim.lastHitBy = f.id;
    victim.flashing = 0.1;
    victim.diPending = false;
    victim.lastHitDeadly = predictKoBeforeAct(state, victim);
    const throwSpd = Math.hypot(victim.vx, victim.vy);
    victim.lastHitAngleRad = throwSpd > 1 ? Math.atan2(victim.vy, victim.vx) : null;
    victim.lastHitAt = state.time;
    state.hitEvents.push({
      attacker: f.id, victim: victim.id, damage: Math.round(total), x: cx, y: cy,
      kb: Math.round(Math.hypot(vx, vy)), heavy: true, effect,
      deadly: victim.lastHitDeadly,
      angleRad: victim.lastHitAngleRad ?? undefined,
    });
  };
  // S-SH6: 巻き込みヒットのシールド削り (本家 Shield damage 表: ヘヴンズドアと
  // レイジドライブの巻き込みは +1。フライングスラムの巻き込みは表に値なしのため +0)。
  const bystanderHit = (dmg: number, shieldBonus = 0) => {
    for (const o of state.fighters) {
      if (o === f || o === victim || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0) continue;
      const ocx = o.x + o.w / 2;
      const ocy = o.y + o.h / 2;
      if (Math.hypot(ocx - cx, ocy - cy) < 90) {
        applyHit(state, f, o, {
          damage: dmg * rageMult, baseKb: 300, growthKb: 3.4, lift: 200,
          dir: ocx >= cx ? 1 : -1, x: cx, y: cy, heavy: true,
          staleKind: atk?.kind, shieldBonus,
        });
      }
    }
  };
  if (beh === "flyingSlam") {
    // フライングスラム: 落下距離で 18.0〜23.4% (本家 §14-4)。
    // 落下距離は頂点 (cgPeakY) から投げ時点の y (着地時は地面) まで。
    // 以前は掴み位置 (cgStartY) を使っていたため、掴んだ高さで
    // ダメージが変わらなかった。
    const fall = Math.max(0, f.y - (atk?.cgPeakY ?? f.y));
    const dmg = 18 + 5.4 * Math.min(1, fall / 600);
    throwHit(dmg, f.facing * 500, -620, 0.7);
    // スラム後の後隙 40F (C-B5。本家)。着地投げなら着地隙として、空中投げ
    // (フォールバック) なら攻撃硬直として付ける。足場への着地でキャンセル
    // できる本家仕様は未実装。
    if (f.grounded) f.landingLag = Math.max(f.landingLag, 40 / 60);
    f.attackCooldown = Math.max(f.attackCooldown, 40 / 60);
    // 巻き込みダメージ (C-B5。本家: 叩きつけは周囲にもダメージがある。
    // 値は報告書に無いため 10% で近似。ヘヴンズドアと同じ)。
    bystanderHit(10);
  } else if (beh === "flameChoke") {
    if (atk?.cgAir) {
      // 空中版: 15%、下へ叩きつける (受け身不可のメテオ叩きつけ)。
      // 投げの KB は本家値 (15%・BKB 40/KBG 82 → 比率法 226/5.27、角度 290°)。
      // 固定速度 (200, 700) は被害者%で伸びず、50% で 29% 不足していた (G-9)。
      // lift は 0 (投げに上向き成分は不要。def の lift 240 は使わない)。
      const airKd = throwKd(15);
      const airV = kbThrowVelocity(226, 5.27, 290, airKd, victim, f, f.facing, 0, state.launchRate);
      throwHit(15, airV.vx, airV.vy, 0.7, true, undefined, true);
    } else {
      // 地上版: 12%、地面に叩きつける (受け身可能。タンブル着地で受け身が取れる)。
      // 本家は coded な KB・角度を適用せず、固定の下向き速度 3.2 u/F (= 1032px/s) +
      // ヒットストゥン 16F で落とす (SmashWiki「Ganondorf (SSBU)/Side special」)。
      // 旧固定速度 (250, 500) は本家の半分の速さ、ヒットストゥン 0.6秒 (36F) は
      // 本家の 2 倍以上だった (G-9)。kbThrowVelocity 化はしない (361°→38° の
      // 打ち上げになり、叩きつけ技の機能が変わるため。代替案 A を参照)。
      throwHit(12, f.facing * 250, 1032, 16 / 60);
    }
  } else if (beh === "heavensDoor") {
    // ヘヴンズドア: 投げ 17% + 周囲 10%。投げの速度は def の KB から計算する
    // (196Z3 追加1。固定速度 (480, -680) は被害者%で伸びず、100% で実質 38% 弱かった)。
    const def = kind ? attackDefOf(f, kind) : null;
    const kd = throwKd(17);
    const v = def ? kbThrowVelocity(def.baseKb, def.growthKb, def.angleDeg ?? 361, kd, victim, f, f.facing, def.lift, state.launchRate) : { vx: f.facing * 480, vy: -680 };
    throwHit(17, v.vx, v.vy, 0.75, false, undefined, true);
    bystanderHit(10, 1);
  } else if (beh === "falconDive") {
    // ファルコンダイブ (NEW_CHARS): 掴みヒット 5% + 爆発投げ 13%。
    // 投げの KB は本家値 (13%・BKB 85/KBG 62 → 比率法 495/3.51、角度は
    // 現行 (300,-750) と同じ 68°)。旧固定速度 (300,-750) は被害者%で
    // 伸びず、100% で実質 38% 弱かった。投げたあとは上Bが回復する (本家と同じ)。
    const fdKd = throwKd(13);
    const fdV = kbThrowVelocity(495, 3.51, 68, fdKd, victim, f, f.facing, 0, state.launchRate);
    throwHit(13, fdV.vx, fdV.vy, 0.7, false, undefined, true);
    // F-NEW-1: 爆発の上向き反動 (本家: 投げ後に上に跳ねる。値は近似)。
    if (!f.grounded) f.vy = -450;
    f.upBUsed = false;
    f.sideBLocked = false;
  } else if (beh === "grapplingHook") {
    // ジョーカー グラップリングフック (本家): 地上投げ 11% (78°・BKB 75/KBG 40
    // → 439/1.97)。投げの速度は KB 式で計算する (固定速度だと高%で弱すぎる)。
    // 2106 決着 (S-2511-NEW6): 地上投げの技全体の総Fは UFD 59F・KH FAF 60
    // で、xcord の def 総 59F (発生 20 + 判定 7 + 後隙 32) と一致するため
    // 総Fの変更は不要。KH の FAF 29 は投げ部分 (サブアクション) の FAF。
    // 旧コメントの「UFD 23 vs KH 29」は誤りで、「UFD 23」は空中グラップリング
    // アタック行の後隙 (総 28F − 発生 5F = 23) との混同。投げ成功時も技全体は
    // 59F のまま (totalOverride は切らない)。なお KH の FAF 29 が投げ開始から
    // の相対値かは KH 原文での再確認が未了 (2106 レポート留保)。
    const ghKd = throwKd(11);
    const ghV = kbThrowVelocity(439, 1.97, 78, ghKd, victim, f, f.facing, 0, state.launchRate);
    throwHit(11, ghV.vx, ghV.vy, 0.7, false, undefined, true);
  } else if (kind === "rageDrive") {
    // レイジドライブ: 通常版 投げ 13% + 周囲 11.5% / 入力版 投げ 16% + 周囲 13%
    // (K-RD-NEW-1。本家の落下 15%/18% は xcord の投げモデル (throwHit +
    // bystanderHit の2系統) に対応するヒットが無く、どこに含めるか未確認)。
    // 当てたら怒りは終わる。叩きつけは赤いバースト (effect "rage"。本家は赤い衝撃エフェクト)。
    // 投げの速度は def の KB から計算する (196Z3 追加1。固定速度 (520, -700) は被害者%で伸びなかった)。
    const def = attackDefOf(f, kind);
    const throwDmg = def.damage;
    const bystanderDmg = f.attack?.command ? 13 : 11.5;
    const kd = throwKd(throwDmg);
    const v = kbThrowVelocity(def.baseKb, def.growthKb, def.angleDeg ?? 60, kd, victim, f, f.facing, def.lift, state.launchRate);
    throwHit(throwDmg, v.vx, v.vy, 0.75, false, "rage", true);
    bystanderHit(bystanderDmg, 1);
    // スペシャルズーム (K-NEW-16。本家 Special Zoom 対象)。ファイナル
    // カウントダウン中 (残り 5 秒) は無効 (近接ヒット側の noZoom と同じ)。
    if (!(state.timeLimit > 0 && state.timeLimit - state.fightTime < 5)) {
      state.specialZoom = { x: victim.x + victim.w / 2, y: victim.y + victim.h / 2, t: 0.35 };
    }
    f.rage = false;
    f.rageUsed = true;
    f.rageTaken = 0;
    f.rageMissed = 0;
  } else if (kind === "gatesOfHell") {
    // 地獄門: 〆の 1% + 後ろへ大きく吹っ飛ばす (深いセミスパイク)。
    // 投げの速度は def の KB (〆の 1% 投げの値) から計算する (196Z3 追加1)。
    // 角度 165° 自体が後ろ向きのため dir は f.facing のまま (cos165° < 0 で後ろへ飛ぶ)。
    // kbDamage は投げ時点の蓄積% + 1 (10% + 13% は被害者の damage に既に入っている)。
    const def = attackDefOf(f, kind);
    const kd = throwKd(1);
    const v = kbThrowVelocity(def.baseKb, def.growthKb, def.angleDeg ?? 165, kd, victim, f, f.facing, def.lift, state.launchRate);
    throwHit(1, v.vx, v.vy, 0.7, false, undefined, true);
  }
  releaseCommandGrab(state, f);
}

/** 暴れ入力の ID (S-2106-11)。新規に押された入力の ID を優先順
    [left, right, up, down, attack, jump, special, shield] で返す。
    なければ null。埋まりは shield を含まない (includeShield=false)。
    つかみ抜け・埋まりのもがきで共通に使う (同一入力 1F・異なる入力 2F の
    クールダウン判定用)。 */
function mashInputId(input: FighterInput, f: FighterState, includeShield = true): string | null {
  if (input.left && !f.prevLeft) return "left";
  if (input.right && !f.prevRight) return "right";
  if (input.up && !f.prevUp) return "up";
  if (input.down && !f.prevDown) return "down";
  if (input.attack && !f.prevAttack) return "attack";
  if (input.jump && !f.prevJump) return "jump";
  if (input.special && !f.prevSpecial) return "special";
  if (includeShield && input.shield && !f.prevShield) return "shield";
  return null;
}

/** 暴れ入力のアクション種別 (S-2203。本家 SmashWiki「Mash」)。
    同じアクション内の別入力 (スティックの左⇄右、ジャンプの X⇄Y) は 2F、
    異なるアクションへの切り替え (攻撃→ジャンプ等) は 3F のクールダウン。
    留保: DrakRoar 側に 3F 対応パラメータはなく、根拠は Mash 記事の記述のみ。 */
function mashActionOf(mashId: string): "stick" | "attack" | "jump" | "special" | "shield" {
  if (mashId === "left" || mashId === "right" || mashId === "up" || mashId === "down") return "stick";
  if (mashId === "attack") return "attack";
  if (mashId === "jump") return "jump";
  if (mashId === "special") return "special";
  return "shield";
}

/** コマンドつかみの接続 (本家 §14-4): 前方の相手を掴み、commandGrab を立てる。
    掴まれた相手は grabbedBy 経路で運ばれる (位置はそちらで決める)。
    grabTimer: もがきで抜けられるまでの時間 (秒)。999 = もがき不可。
    空中フレイムチョークだけ 0.8 秒 (もがき可能)。 */
function tryCommandGrabConnect(f: FighterState, state: MatchState, range: number, carryT: number, grabTimer = 999): FighterState | null {
  const victim = state.fighters.find(
    // S-LG1: 崖ぶら下がりの相手もコマンドつかみの対象にする (本家 SmashWiki「Grab」。
    // 高さは circleHitsBox の円判定が自然に扱う。無敵中は invuln チェックで弾かれる)。
    // N-TEAM-ATK: 味方攻撃オフのチーム戦では味方をコマンドつかみできない (tryGrabConnect と同型)。
    (o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && o.grabImmune <= 0 && o.grabbedBy == null && o.swallowed == null && o.buried <= 0 && o.crumple <= 0 && !(state.teamMode && !state.teamAttack && f.team >= 0 && o.team === f.team),
  );
  if (!victim) return null;
  const def = f.attack ? attackDefOf(f, f.attack.kind) : getMoveDef(f.charId, "sideB");
  const center = hitboxCenter(f, def);
  if (!circleHitsBox(center.x, center.y, range, victim)) return null;
  victim.grabbedBy = f.id;
  // S-DJ1: つかまれることで二段ジャンプが回復する (本家 SmashWiki「double jump」)。
  victim.jumpsLeft = maxAirJumps(victim);
  victim.grabTimer = grabTimer;
  victim.grabElapsed = 0;
  victim.attack = null;
  victim.smashCharge = null;
  victim.grabStartup = 0;
  victim.tumble = false;
  victim.tumbleT = 0;
  victim.vx = 0;
  victim.vy = 0;
  f.commandGrab = { target: victim.id, carryT, throwT: 0 };
  return victim;
}

/** 方向入力をテンキー式コードに変換する (向き基準。6=前、2=下、3=斜め下前、
    1=斜め下後、4=後、8=上、9=斜め上前、7=斜め上後、5=無方向)。 */
function dirCodeOf(input: FighterInput, facing: 1 | -1): number {
  const sx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  const sy = (input.up ? 1 : 0) - (input.down ? 1 : 0);
  const fx = sx * facing; // 1 = 前、-1 = 後、0 = 無方向
  if (fx === 0 && sy === 0) return 5;
  if (fx === 1 && sy === 0) return 6;
  if (fx === -1 && sy === 0) return 4;
  if (fx === 0 && sy === 1) return 8;
  if (fx === 0 && sy === -1) return 2;
  if (fx === 1 && sy === 1) return 9;
  if (fx === 1 && sy === -1) return 3;
  if (fx === -1 && sy === 1) return 7;
  return 1;
}

/** コマンド入力の履歴照合 (カズヤ用。本家 §14-9): 直近の方向履歴 (無方向を除く)
    の末尾が pattern と一致し、最後の入力が window 秒以内なら true。
    各段の間隔は 0.25 秒以内。 */
function matchCmdPattern(f: FighterState, pattern: number[], window: number, now: number): boolean {
  const codes = f.cmdHistory.filter((h) => h.code !== 5).map((h) => h.code);
  const times = f.cmdHistory.filter((h) => h.code !== 5).map((h) => h.t);
  if (codes.length < pattern.length) return false;
  const tail = codes.slice(-pattern.length);
  for (let i = 0; i < pattern.length; i++) {
    if (tail[i] !== pattern[i]) return false;
  }
  const tailTimes = times.slice(-pattern.length);
  if (now - tailTimes[tailTimes.length - 1] > window) return false;
  for (let i = 1; i < tailTimes.length; i++) {
    if (tailTimes[i] - tailTimes[i - 1] > 0.25) return false;
  }
  return true;
}

/** コマンド入力の履歴照合 (総時間窓つき。カズヤの風神ステップ用。本家 §14-9):
    直近の方向履歴 (無方向を除く) の末尾が pattern と一致し、最初の入力から
    最後の入力までが totalWindow 秒以内なら true。キーボードでは →↓↘ の
    ↓を素通りして →↘ (D → D+S) になるため [6, 3] も受け付ける。
    本家は最初の → 入力から 12F 以内のモーション (SmashWiki「Wind God Fist」)。
    厳密な末尾一致のため余分な入力があると出ない (部分列照合の matchCmdSubsequence を使うこと)。 */
function matchCmdPatternTotal(f: FighterState, pattern: number[], totalWindow: number, now: number): boolean {
  const hist = f.cmdHistory.filter((h) => h.code !== 5);
  if (hist.length < pattern.length) return false;
  const tail = hist.slice(-pattern.length);
  for (let i = 0; i < pattern.length; i++) {
    if (tail[i].code !== pattern[i]) return false;
  }
  return now - tail[0].t <= totalWindow;
}

/** コマンド入力の部分列照合 (カズヤの風神ステップ用。本家 §14-9 / Dragdown。196Z3 追加2):
    直近の方向履歴 (無方向を除く) が ↘ (3) で終わり、そこから totalWindow 秒以内に
    前方スタート (6=→) または斜めスタート (3=↘→2=↓→3=↘) の部分列があれば true。
    本家は途中の余分な入力を許す (6236・63236・全回転でも出る。Dragdown)。
    厳密な末尾一致 (matchCmdPatternTotal) ではキーボードの余分な入力や
    ↓の素通りで出なかったため、部分列で判定する。ただし [3,3] の連打は
    2 (↓) がないため出ない (斜めスタートは [3,2,3] の形が必要)。
    持ちっぱなしの → (12F より前に押した →) は窓外のため出ない。
    (本家でも走行中→↓↘+A はコマンドにならない。新たに → をはじく必要がある。) */
function matchCmdSubsequence(f: FighterState, totalWindow: number, now: number): boolean {
  const hist = f.cmdHistory.filter((h) => h.code !== 5);
  if (hist.length < 2) return false;
  const tail = hist[hist.length - 1];
  if (tail.code !== 3) return false; // 最後は ↘
  if (now - tail.t > totalWindow) return false;
  // (a) 前方スタート: tail より前に 6 (→) があり、6 から tail までが窓以内。
  //     途中の余分な入力は許す (6236・63236・全回転でも出る。本家)。
  for (let i = hist.length - 2; i >= 0; i--) {
    if (tail.t - hist[i].t > totalWindow) break;
    if (hist[i].code === 6) return true;
  }
  // (b) 斜めスタート: tail より前に 3 (↘) があり、その 3 と tail の間に 2 (↓) がある。
  //     [3,2,3] (本家)。3,3 の連打は 2 がないため出ない。
  let seen2 = false;
  for (let i = hist.length - 2; i >= 0; i--) {
    if (tail.t - hist[i].t > totalWindow) break;
    if (hist[i].code === 2) seen2 = true;
    if (hist[i].code === 3 && seen2) return true;
  }
  return false;
}

/** 地上受け身 (本家 §5)。11F 以内にシールドを押していた & 40F ロックアウト中でない
    & 空中回避着地でない & 吹っ飛ばされている、の全てを満たすときのみ成立。方向を押していれば前転・後転受け身、それ以外はその場受け身。
    §4: メテオの叩きつけ (meteorSlam) と地上メテオ (groundMeteor) は受け身不可
    (SmashWiki「Meteor Smash」: Ultimate では地上の相手へのメテオは受け身不可。
    旧 P1 コメント「受け身が取れる」はスマブラ4の仕様で誤りのため修正)。 */
function tryGroundTech(f: FighterState, state: MatchState, input: FighterInput): boolean {
  // T-3: 空中回避→着地の自動受け身 (本家 §5: 回避開始から 15F 以内の着地は
  // 自動で受け身になる)。回避自体が入力のため、シールドの再押し (techBuffer)
  // は不要。15F を過ぎた空中回避着地は従来通り受け身不可 (着地隙になる)。
  const airDodgeAutoTech = f.dodge != null && f.dodge.kind === "air" &&
    state.fightTime - (f.airDodgeStartT ?? -999) <= 15 / 60;
  // S-NEW11: プレス時に付けたロックアウト中でも、そのプレス自体の受け身
  // (techBuffer が生きている間) は成立させる。ロックアウトは次のプレス・
  // 次の受け身を防ぐためのもので、このプレスの受け身を潰してはいけない。
  if (f.techLockout > 0 && f.techBuffer <= 0) return false;
  if (!airDodgeAutoTech && (f.techBuffer <= 0 || (f.dodge != null && f.dodge.kind === "air"))) return false;
  if (f.meteorSlam || f.groundMeteor) return false;
  if (!(f.hitstun > 0 || f.tumble)) return false;
  // T-1: ふっとばし速度 6 単位 (=1935px/s) 以上の状態で面に当たると受け身不可
  // (本家 §5)。床に当たる瞬間の速度に 0.9 倍を掛けてから比較する。
  // 換算は KB チェーンからの近似 (launchSpeedNow 参照)。
  if (launchSpeedNow(f) * 0.9 >= TECH_SPEED_LIMIT) return false;
  const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  f.techBuffer = 0;
  // 受け身でシールド入力を消費する (壁・天井受け身と同じ理由。受け身直後に
  // ジャンプしながらシールドを押しっぱなしにしていると、空中で意図しない
  // 空中回避が出てしまう)。バッファも 0 にする。
  f.shieldBuffer = 0;
  f.holdUsedShield = true;
  f.techLockout = 40 / 60;
  f.techFlash = 0.4;
  f.hitstun = 0;
  f.tumble = false;
  f.reeling = false;
  f.tumbleT = 0;
  f.untechable = false;
  f.meteorSlam = false;
  f.attack = null;
  f.dodge = null;
  if (dir !== 0) {
    const back = dir !== f.facing;
    // 前転・後転受け身の専用窓: F1 から 21F の無敵 (本家: その場受け身と同じく
    // 1F 目から無敵。FEEL_COMPLAINTS §3)。ロール回避窓の流用 (F4/F5 開始) をやめる。
    // 全体は本家の受け身ロール 40F (仕様編 S-A3: ロール回避の総F ~30F ではない。
    // dodge の dur が busy (行動ロック) とロール移動の両方を 40F にする)。
    // dodgeFramesFor は回避の陳腐化の記録のためだけに呼ぶ (戻り値は使わない)。
    dodgeFramesFor(f, state, "roll", back);
    f.dodge = { kind: "roll", dir: dir > 0 ? 1 : -1, t: 0, dur: 40 / 60, back, inv: [1, 21] };
    f.vx = dir * 640;
    // 前転・後転は 3 択の読み合い (R2): 向いている方向へ転がれば前転、逆なら後転。
    // UI は techKind "rollFwd" / "rollBack" を読んで描き分ける。
    f.techKind = back ? "rollBack" : "rollFwd";
  } else {
    f.invuln = Math.max(f.invuln, 0.35);
    // T-4: その場受け身は横ふっとび速度を ×0.1 にする (本家 passive_ground_damage_speed_mul)。
    // 完全停止 (旧 f.vx = 0) だと滑らずその場にピタリと止まり、テクチェイスの
    // 間合いが本家とずれる。0.1 倍だけ残す (滑って崖外へ落ちない程度の小ささ)。
    f.vx *= 0.1;
    // その場受け身の行動ロック (仕様編 S-A3: 本家は無敵 1-20F・27F から行動可・
    // 全体 36F。旧コードは無敵だけ付けて直後から行動できてしまった)。
    f.techLockT = 27 / 60;
    f.techKind = "inplace";
  }
  state.techEvents.push({ fighter: f.id, kind: f.techKind, x: f.x + f.w / 2, y: f.y + f.h });
  return true;
}

/** オートキャンセル判定: 技の経過フレームが AC 窓の中なら true。 */
function isAutocancel(def: AttackDef, frame: number): boolean {
  if (!def.autocancel) return false;
  return def.autocancel.some(([a, b]) => frame >= a && frame <= b);
}

/** 入力の方向から空中攻撃の種類を決める (本家と同じ)。
    下 = 空下、上 = 空上、進行方向と逆 = 空後、進行方向 = 空前、無方向 = 空N。 */
function aerialKindFromInput(f: FighterState, input: FighterInput): AttackKind {
  if (input.down) return "dair";
  if (input.up) return "uair";
  if (input.left || input.right) {
    return (input.left && f.facing === 1) || (input.right && f.facing === -1) ? "bair" : "fair";
  }
  return "nair";
}

function triggerShieldBreak(state: MatchState, victim: FighterState) {
  victim.shield = 0;
  // シールドブレイクの硬直は 400 - 蓄積% F (本家 furafura_frame。
  // 0% で 400F = 6.67 秒、100% で 300F、150% で 250F。下限 90F)。
  victim.shieldBreak = Math.max(90, 400 - victim.damage) / 60;
  victim.attack = null;
  victim.smashCharge = null;
  victim.punchCharging = false;
  victim.hammerCharging = false;
  victim.hammerCharge = 0;
  victim.hammerRecoilT = 0;
  // シールドブレイクでためが消える (本家: 被弾でためは完全消失)。
  victim.punchCharge = 0;
  victim.skullCharging = false;
  victim.skullCharge = 0;
  // ブレイクで吹っ飛ぶ (本家: ふらふらで大きく浮き上がる。最大 44.1u = 1156px/s)。
  victim.vx = 0;
  victim.vy = -1156;
  // S-NEW14: シールドジャンプ中は無敵 (本家)。跳ね上がって元の高さに戻るまでの
  // 時間 (2×1156 / 重力) だけ付与する。
  // 1906 NEW7: 残り 5 秒ルール (本家 SmashWiki「Shield jump」トリビア:
  // "If a shield is broken in the last 5 seconds of a match, the intangibility
  // is not given")。残り 5 秒以下で割れた場合は無敵を付与しない。制限時間なし
  // (timeLimit 0) のときは常時付与する。立ち上がり時の 31F 無敵は
  // シールドジャンプの無敵とは別のため、このルールの対象か出典で確認できず
  // 変更しない (未確認として残す)。
  if (!(state.timeLimit > 0 && state.timeLimit - state.fightTime <= 5)) {
    victim.invuln = Math.max(victim.invuln, (2 * 1156) / (GRAVITY * getCharacter(victim.charId).gravity));
  }
  victim.grounded = false;
  victim.groundPlatform = -1;
  state.shieldBreaks.push({ fighter: victim.id, x: victim.x + victim.w / 2, y: victim.y });
  state.shake = Math.min(1, state.shake + 0.5);
  state.shakeKind = "medium"; // シールドブレイク
}

type HitOpts = {
  damage: number; baseKb: number; growthKb: number; lift: number;
  dir: 1 | -1; x: number; y: number; heavy: boolean;
  /** ヒットラグ倍率 h (技ごと。既定 1.0。カズヤ 0.4 倍など) */
  hitlagMult?: number;
  /** つまずき率 (0..1。C-N6。地上の相手に当たると確率で転倒する) */
  tripChance?: number;
  /** 攻撃側だけヒットラグを受けない (デビルフィスト)。被弾側・シールド時は通常通り */
  noAttackerHitlag?: boolean;
  /** アイテム由来のダメージ (片翼の天使 x1.3 を乗せない。真のアイテムは王冠のみ)。 */
  isItem?: boolean;
  /** ガード不能 (K-NEW-6。本家: カズヤ弱10段目はシールド不能。シールド中でも通り、パリィもできない) */
  unblockable?: boolean;
  /** しゃがみキャンセル (地上で下を押しながら被弾。ヒットラグ 0.67 倍)。
      エンジンにしゃがみ状態はないため、地上 + 下入力をしゃがみとみなす */
  crouch?: boolean;
  /** 地面に埋める (DK ヘッドバット) */
  bury?: boolean;
  /** 多段ヒット: 相手の攻撃を中断しない */
  noInterrupt?: boolean;
  /** メテオ: 相手を真下へ吹っ飛ばす (下空中攻撃など) */
  spike?: boolean;
  /** 電気属性 (ヒットラグ 1.5 倍) */
  electric?: boolean;
  /** ヒット火花の属性 (V-SP1)。未指定時は無属性 (白い火花) */
  effect?: HitEffect;
  /** 運び (上必殺ワザの多段ヒット): 相手を固定ふっとびで上に運ぶ (本家 B-1)。
      蓄積%によらずほぼ同じ上昇で、攻撃者にくっついて上がる。 */
  carry?: boolean;
  /** 技の陳腐化の対象ワザ (指定するとダメージ・KB が陳腐化倍率で下がり、
      キューに記録される)。投げ・パンメル・多段の小ダメージは指定しない */
  staleKind?: AttackKind;
  /** シールドを弾き出す (EWGF 用。本家 §14-9): シールド中の相手をシールドから
      出して当てる (シールド判定を素通りし、シールド状態を解除する)。 */
  forceShield?: boolean;
  /** SDI 禁止 (EWGF 用。本家 §14-9): このヒットストップでは SDI できない。 */
  noSdi?: boolean;
  /** セミスパイク (NEW_CHARS N1): 15° の低い角度で飛ぶ */
  semiSpike?: boolean;
  /** Set Weight (NEW17): true なら体重係数を無視してふっとぶ (クロム空N 1段目) */
  setWeight?: boolean;
  /** シールド削りボーナス (NEW_CHARS N9。シールド値への加算分) */
  shieldBonus?: number;
  /** 着地ヒット (S-SH7 / 本家: 着地ヒットは空中技のシールドストゥン倍率 0.33 の
      対象外で t=1.0。true のときシールド分岐で tCoef を 1.0 に固定する) */
  landingHit?: boolean;
  /** 飛び道具からのヒット (マルスのカウンターは飛び道具には反応しない。NEW_CHARS N2) */
  fromProjectile?: boolean;
  /** 直接飛び道具からのヒット (S-DP1): パリィ時は防御側 +8F (間接は -1F)。
      カービィのファイナルカッターの波のみ直接。他はすべて間接。 */
  directProjectile?: boolean;
  /** 間接・非飛び道具のヒット (S-PR2): パリィ時は防御側 +2F (直接は +11F)。
      対象はスティーブ上スマ全段とマルス上スマの地上すくい 3% のみ。
      クルール／ガノンの衝撃波は直接のため対象外。 */
  indirect?: boolean;
  /** 固定ふっとび (S-RF1。本家 KB 単位。×5.4 でエンジン換算。レイジ・陳腐化・
      しゃがみ軽減・蓄積%は乗らず、体重係数だけが掛かる。未指定時は通常ふっとび計算) */
  fixedKb?: number;
  /** 技別ヒットストゥン補正 (S-HM1。本家 Hitstun 表の値。フレーム単位。
      未指定時は 0。applyHit で hitstunSeconds(kb) に加算し、[4F, 90F] に
      クランプする。負の補正 (サムス上空中の連携段 −102F) は連携を成立させる) */
  hitstunMod?: number;
  /** シールドストゥン倍率 m (196Z3 5-2。本家: floor(0.8×d×t×m×p+2) の m。
      未指定時は 1.0) */
  shieldstunMult?: number;
  /** このヒット自体がカウンターの反撃 (カウンターの連鎖を防ぐ。NEW_CHARS N2) */
  noCounter?: boolean;
  /** 吹っ飛び角度の上書き (度。0 = 水平、90 = 真上。361 = 桜井角度:
      地上の相手は水平、空中の相手は 35°。C-M10 ドルフィンスラッシュ先端など) */
  angleDeg?: number;
  /** メテオの吹っ飛び角度 (度。AttackDef.meteorAngleDeg をそのまま渡す。
      未指定時は従来の 0.25/0.9 比)。P10 2026-11-24。 */
  meteorAngleDeg?: number;
  /** ひるみなし (C-F5 ブラスター。本家: ダメージだけ入り、ふっとび・
      ヒットストゥン・ヒットラグ・シールドストゥンなし) */
  flinchless?: boolean;
  /** アーマーを無視する (C-M12 カウンターの反撃。本家: ヨッシーの
      二段ジャンプアーマー以外の大半のアーマーを無視する) */
  ignoreArmor?: boolean;
  /** 攻撃判定円の半径 (S-2106-12。シールドポーク判定用)。単発は技の radius、
      多段は技の radius、飛び道具は弾の radius、着地ヒットは landingHit.radius。
      未指定時はポーク判定をせず従来通りガードする。 */
  radius?: number;
  /** バブル越しのパリィ専用ヒット (S-2106-20(a))。true のとき攻撃円は
      ハートボックスに届いておらず、フルシールドバブルにだけ触れている。
      パリィしなければ無効 (ダメージ・埋め・クランプルは発生しない)。 */
  bubbleOnly?: boolean;
};

/** ダメージ・吹っ飛び・ヒットラグ・シールド判定をまとめて適用する。 */
/** 1v1 ダメージ倍率 (本家 §1-1): 2 人対戦では与ダメージ ×1.2 (アイテムなしのため常時)。
    ノックバックは倍率適用前のダメージで計算するため、KB を求める側は
    倍率を掛ける前の値 (加算前の蓄積% + 素の dmg) を使うこと。 */
/** 片翼の天使の移動系ステータス (本家。セフィロスが翼を出したときだけ倍率が掛かる)。
    歩行 1.15 / ダッシュ 1.2 / 走行 1.25 / 滑り 1.3 / 空中速度 1.2 /
    空中加速度 1.10625 / 重力 1.03 / 落下速度 1.05。
    体重・ジャンプ力・シールド半径は変わらない。 */
function wingedChar(f: FighterState): CharacterDef {
  const c = getCharacter(f.charId);
  if (f.charId !== "sephiroth" || !f.winged) return c;
  return {
    ...c,
    walkSpeed: c.walkSpeed * 1.15,
    dashSpeed: c.dashSpeed * 1.2,
    runSpeed: c.runSpeed * 1.25,
    traction: c.traction * 1.3,
    airSpeed: c.airSpeed * 1.2,
    airAccel: c.airAccel * 1.10625,
    gravity: c.gravity * 1.03,
    fallSpeed: c.fallSpeed * 1.05,
  };
}

/** 空中ジャンプの最大数 (本家。片翼の天使の発動中はセフィロスの空中ジャンプが +1)。 */
function maxAirJumps(f: FighterState): number {
  return getCharacter(f.charId).jumps + (f.charId === "sephiroth" && f.winged ? 1 : 0);
}

function v1DamageMult(state: MatchState): number {
  if (state.v1Mult === false) return 1;
  return state.fighters.length === 2 ? 1.2 : 1;
}

/** リトル・マック KOゲージ (本家 Power Meter): 100ユニットで MAX。
    受けるダメージ 1% = +1、与えるダメージ 1% = +0.3 (dmg は 1v1 倍率込みの
    実ダメージ。エンジンの dealt/taken と同じ単位)。シールドへの攻撃・無敵中の
    攻撃/被弾でも溜まる (applyHit のシールド経路・通常経路の両方から呼ぶ)。
    投げアイテムのダメージは溜まらない (isItem で除外)。ゲージが MAX になった
    瞬間に koGaugeMaxT = 0 (猶予 240F の起点)。ため中のストレートラッシュ中に
    MAX になっても、その回の発射は通常のラッシュのまま (specialDefOf の置き換えは
    macLungeCharging 中はしない)。 */
function addKoGauge(attacker: FighterState, victim: FighterState, dmg: number, isItem: boolean): void {
  if (isItem) return;
  if (attacker.charId === "littlemac" && attacker.koGauge < 100) {
    attacker.koGauge = Math.min(100, attacker.koGauge + dmg * 0.3);
    if (attacker.koGauge >= 100) attacker.koGaugeMaxT = 0;
  }
  if (victim.charId === "littlemac" && victim.koGauge < 100) {
    victim.koGauge = Math.min(100, victim.koGauge + dmg);
    if (victim.koGauge >= 100) victim.koGaugeMaxT = 0;
  }
}

// ジョーカー 反逆ゲージ (本家): 被ダメージで溜まる。素のときだけ溜まり、
// アルセーヌ中は溜まらず、被弾で残り時間が減る。100 でアルセーヌ召喚
// (最大 1800F = 30 秒)。召喚・解除時に 3F 無敵。
// dmg は陳腐化・1v1 倍率込みの実ダメージ (addKoGauge と同じ規約)。
// guard: 反逆の守りでの被弾 (ゲージ += 素ダメージ × 6.7368 × 1.3 × 0.4)。
// realDamage: false のときは残り時間の減少だけしない (シールド受け。% は増えない)。
// シールド受けでもゲージは溜まる (KOゲージと同じ規約。反逆ゲージのシールド受けは
// 本家未確認のため、KOゲージの挙動に合わせた。TODO: 本家確認)。
function addRebelGauge(attacker: FighterState, victim: FighterState, dmg: number, isItem: boolean, playerCount: number, guard = false, realDamage = true): void {
  if (isItem) return;
  if (victim.charId !== "joker") return;
  // アルセーヌ中の被弾: ゲージは溜まらず、残り時間が減るだけ。
  if (victim.arsene) {
    if (realDamage) {
      const lossPerDmg = playerCount <= 3 ? 16 : playerCount === 4 ? 10.2 : playerCount === 5 ? 8.6 : playerCount === 6 ? 7.8 : playerCount === 7 ? 7 : 6.3;
      victim.arseneT = Math.max(0, victim.arseneT - dmg * lossPerDmg);
    }
    return;
  }
  if (victim.rebelGauge >= 100) return;
  // ストック差: ビハインド (victim のストックが少ない) ほど溜まりやすい。
  const behind = attacker.stocks - victim.stocks;
  const perDmg = behind <= 0 ? 1.3 : behind === 1 ? 1.625 : 1.95;
  // 反逆の守り: 6.7368 × 1.3 × 0.4 (28.6% で満タン。ストック差倍率は
  // 未確認のため掛けない)。
  const gain = guard ? dmg * 6.7368 * 1.3 * 0.4 : dmg * perDmg;
  victim.rebelGauge = Math.min(100, victim.rebelGauge + gain);
  if (victim.rebelGauge >= 100) {
    victim.arsene = true;
    victim.arseneT = 1800;
    // TODO(検証 E10): 召喚時の無敵 3F は出典なしの推定値。
    victim.invuln = Math.max(victim.invuln, 3 / 60);
  }
}

/** シールドバブル (S-2106-12)。シールドの中心と半径を返す。
    レンダラー (FighterGame.tsx) と同じ式: 中心は体中心＋チルト、
    半径は (shieldR ?? w*0.96) × (0.15 + 0.85 × shield/100)。
    shield は残りシールド体力 (0〜100)。ヨッシーの卵はレンダラーでは
    楕円だが、ポーク判定は円で近似する。
    0506 NEW7: ヨッシーの卵シールドは本家通り縮まない (残量が減っても
    半径は最大のまま。暗くなるだけ＝描画側で実装済み)・チルトしない。 */
function shieldBubble(f: FighterState): { x: number; y: number; r: number } {
  const char = CHARACTERS[f.charId];
  const maxR = char?.shieldR ?? f.w * 0.96;
  if (f.charId === "yoshi") {
    return { x: f.x + f.w / 2, y: f.y + f.h / 2, r: maxR };
  }
  const r = maxR * (0.15 + 0.85 * (f.shield / 100));
  return { x: f.x + f.w / 2 + (f.shieldTiltX ?? 0), y: f.y + f.h / 2 + (f.shieldTiltY ?? 0), r };
}
/** シールドポーク判定 (S-2106-12。本家: シールドが小さいと、出た部位に
    当たった攻撃はガードをすり抜ける)。攻撃円 (中心 o.x/o.y、半径 o.radius)
    がシールドバブルに重ならなければポーク (true = ガードを素通りして通常ヒット)。
    radius 未指定時はポーク判定をせず false (従来通りガード)。
    0506 NEW7: ヨッシーの卵シールドは本家通りシールド突きに完全免疫。 */
function isShieldPoke(victim: FighterState, o: { x: number; y: number; radius?: number }): boolean {
  if (victim.charId === "yoshi") return false;
  if (o.radius == null) return false;
  const b = shieldBubble(victim);
  const dist = Math.hypot(o.x - b.x, o.y - b.y);
  return dist > b.r + o.radius;
}

/** フルシールドバブル (S-2106-20(a)。本家 SmashWiki「Perfect shield」:
    パリィ半径はフルシールド固定)。中心は shieldBubble と同じ (体中心＋チルト)、
    半径はシールド残量を無視した最大値 (shieldR ?? w*0.96)。 */
function fullShieldBubble(f: FighterState): { x: number; y: number; r: number } {
  const b = shieldBubble(f);
  const char = CHARACTERS[f.charId];
  return { x: b.x, y: b.y, r: char?.shieldR ?? f.w * 0.96 };
}

/** パリィ窓中の相手へのバブル越しヒット (S-2106-20(a)。検出側)。
    攻撃円がフルシールドバブルに重なれば、ハートボックスに届かなくても
    ヒットとして検出する (パリィ用)。パリィ窓外では false (通常ヒットは
    ハートボックス重なりだけが対象のまま)。 */
function parryBubbleHit(victim: FighterState, x: number, y: number, r: number): boolean {
  if (victim.parryWindow <= 0) return false;
  const b = fullShieldBubble(victim);
  return Math.hypot(x - b.x, y - b.y) <= b.r + r;
}

// KO 予測 (N-0906-A): この攻撃で被害者がヒットストゥン終了前にブラストへ
// 到達するかを物理シミュレーションで判定する。ズーム用ブロック (applyHit 内)
// と同型のシミュレーション (キャラ別重力・落下上限・空気摩擦 380/タンブル中
// 987・バルーン減速・足場への着地) で、撃墜確度ゲートも同じ
// (ブラスト到達がヒットストゥン終了前 + 0.1 秒)。壁・天井・DI は考慮しない
// ため、本家同様に発動しても KO が確定するわけではない。ズームの発動条件
// (決着済み・サドンデス・残り 5 秒の除外) はズーム専用のため、致命の判定には
// 含めない (サドンデス中のヒットも致命になりうる)。
function predictKoBeforeAct(state: MatchState, victim: FighterState): boolean {
  const st = getStage(state.stageId);
  const bs = state.blastLineScale;
  const bcx = st.width / 2, bcy = st.height / 2;
  const bl = bcx + (st.blast.left - bcx) * bs;
  const br = bcx + (st.blast.right - bcx) * bs;
  const bt = bcy + (st.blast.top - bcy) * bs;
  const bb = bcy + (st.blast.bottom - bcy) * bs;
  const vchar = wingedChar(victim);
  const grav = GRAVITY * vchar.gravity;
  const maxFall = MAX_FALL * vchar.fallSpeed;
  let px = victim.x + victim.w / 2, py = victim.y + victim.h / 2;
  let pvx = victim.vx, pvy = victim.vy;
  let bt2 = victim.balloonT;
  const boost = victim.balloonBoost;
  const hh = victim.h / 2;
  const plats = state.platforms;
  let crossed = false;
  let crossTicks = 0;
  for (let i = 0; i < 180; i++) {
    if (victim.hitstun > 0 && victim.tumble) pvy = pvy + grav * STEP;
    else pvy = Math.min(maxFall, pvy + grav * STEP);
    pvx = approach(pvx, 0, (victim.tumble ? LAUNCH_DECAY : AIR_FRICTION) * STEP);
    if (bt2 > 0) {
      const ex = boost * boost - 1;
      pvx = approach(pvx, 0, LAUNCH_DECAY * ex * STEP);
      if (pvy < 0) pvy = approach(pvy, 0, grav * ex * STEP);
      bt2 -= STEP;
    }
    const prevFeet = py + hh;
    px += pvx * STEP; py += pvy * STEP;
    if (pvy > 0) {
      let landed = false;
      for (const pl of plats) {
        if (prevFeet <= pl.y + 1 && py + hh >= pl.y && px >= pl.x && px <= pl.x + pl.w) { landed = true; break; }
      }
      if (landed) break;
    }
    if (px < bl || px > br || py > bb || py < bt) { crossed = true; crossTicks = i + 1; break; }
  }
  return crossed && crossTicks * STEP <= victim.hitstun + 0.1;
}

/** N-FS-ROUTES: FSメーターの蓄積 (本家 SmashWiki「Final Smash Meter」:
    与えた 1% = 3pt、受けた 1% = 9pt。xcord は 100 満タンで与えた 0.15・
    受けた 0.45。人数倍率は 2P 1倍・3P 0.94倍・4P 0.9倍・5P 0.8倍・6P 0.74倍・7P 0.66倍・8P 0.6倍)。直接攻撃
    (applyHit)・投げ (releaseThrow)・コマンド投げ・パンメル・投げ多段の
    全経路で呼ぶ。飛び道具は applyHit 経由のため既に溜まる。
    反動ダメージ (isItem) は呼び出し側で弾くこと。 */
function addFsMeterGain(state: MatchState, attacker: FighterState, victim: FighterState, dealtDmg: number): void {
  if (!state.fsMeterOn || dealtDmg <= 0) return;
  const fsRate = state.fighters.length <= 2 ? 1 : state.fighters.length === 3 ? 0.94 : state.fighters.length === 4 ? 0.9 : state.fighters.length === 5 ? 0.8 : state.fighters.length === 6 ? 0.74 : state.fighters.length === 7 ? 0.66 : 0.6;
  attacker.fsMeter = Math.min(100, (attacker.fsMeter ?? 0) + dealtDmg * 0.15 * fsRate);
  victim.fsMeter = Math.min(100, (victim.fsMeter ?? 0) + dealtDmg * 0.45 * fsRate);
}

/** N-TEAM-SHARE: シェアストック (本家 SmashWiki「Team Battle」)。
    チームストック戦で最終ストックを失った味方が、ストック 2 以上の味方から
    1 つ借りて復活する。借り手はスポーンに戻り、復活待ち 1.0 秒で復帰する
    (通常のブラスト KO 復活と同じ)。決着済み・決着中の試合では借りられない。
    サーバー側は fighter:share-stock から呼ぶこと (報告のパッチ案参照)。
    返すのは成功したかどうか。 */
export function shareStock(state: MatchState, borrowerId: number): boolean {
  if (!state.teamMode || state.over || state.finishing > 0) return false;
  const borrower = state.fighters.find((f) => f.id === borrowerId);
  if (!borrower || borrower.stocks > 0 || !borrower.eliminated) return false;
  const donors = state.fighters.filter((f) => f.id !== borrowerId && f.team === borrower.team && f.team >= 0 && f.stocks >= 2 && !f.eliminated);
  if (donors.length === 0) return false;
  donors.sort((a, b) => b.stocks - a.stocks);
  const donor = donors[0];
  donor.stocks -= 1;
  borrower.stocks = 1;
  borrower.eliminated = false;
  borrower.eliminatedFrame = -1;
  const stage = getStage(state.stageId);
  const spawn = state.matchSpawns?.[borrower.id - 1] ?? stage.spawns[borrower.id - 1];
  borrower.x = spawn.x;
  borrower.y = spawn.y - borrower.h;
  borrower.vx = 0;
  borrower.vy = 0;
  borrower.damage = 0;
  borrower.hitstun = 0;
  borrower.tumble = false;
  borrower.attack = null;
  borrower.smashCharge = null;
  borrower.dodge = null;
  borrower.helpless = false;
  borrower.ledge = null;
  borrower.respawn = 1.0;
  borrower.grounded = false;
  borrower.groundPlatform = -1;
  borrower.launching = false;
  borrower.launchStartX = null;
  borrower.launchStartY = null;
  return true;
}

/** N-TEAM-ATK: チーム割り振りのランダム化 (本家 SmashWiki「Team Battle」:
    オンラインのチーム戦は 4 人をランダムに赤・青へ分ける)。4 人のとき
    [0, 0, 1, 1] をシャッフルして返す。4 人以外は全員 -1 (チームなし)。
    seed を渡すと決定的なシャッフルになる (サーバーは matchSeed を渡すこと)。
    渡さなければ Math.random を使う。 */
export function assignTeamsRandom(count: number, seed?: number): number[] {
  if (count !== 4) return Array.from({ length: count }, () => -1);
  const teams = [0, 0, 1, 1];
  let s = (seed ?? Math.floor(Math.random() * 0x7fffffff)) >>> 0;
  const rnd = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 0x100000000; };
  for (let i = teams.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [teams[i], teams[j]] = [teams[j], teams[i]];
  }
  return teams;
}

// カウンター反撃の硬直・無敵 (NEW10): キャラ別定義から読む (本家)。
// クロム: 反撃総 40F・無敵 F1-5 / リトル・マック: 反撃総 49F (UFD)・無敵 F1-18
// (KH は総 50F・無敵 1-20F と記載=食い違い。UFD を採用)。
// マルス・クルールは従来の共通値 40F・9F、テトラカーンは 38F・8F のまま。
const COUNTER_RETALIATION_F: Partial<Record<CharacterId, { totalF: number; invulnF: number }>> = {
  chrom: { totalF: 40, invulnF: 5 },
  littlemac: { totalF: 49, invulnF: 18 },
};
// シンティラのカウンター発動 (C-2106-NEW6。本家 UFD: カウンターは体ではなく
// 壁に当たったときに発動する)。体へのヒット (applyHit 内) と壁へのヒット
// (攻撃ループ内) の両方から呼ぶ。発動したら true を返し、呼出側は攻撃を
// 消費する (体へのヒットは return で、壁へのヒットは atk.hits = true で)。
// 障壁破壊 (25% 超) のときは false を返す (攻撃は消費されない)。
// 1 回の使用で 1 回だけ発動する (counterPending があれば再発動しない)。
function triggerScintillaCounter(state: MatchState, victim: FighterState, attacker: FighterState, damage: number): boolean {
  if (victim.charId !== "sephiroth" || victim.attack?.behavior !== "scintilla" ||
      victim.attack == null || victim.attack.t * 60 < 7 || victim.attack.t * 60 > 27 ||
      victim.counterPending != null) return false;
  const dirToAttacker = attacker.x + attacker.w / 2 >= victim.x + victim.w / 2 ? 1 : -1;
  victim.facing = dirToAttacker;
  if (damage > 25) {
    // 障壁破壊 (本家): カウンター不発。セフィロスは 10F のけぞる。
    victim.attack = null;
    victim.attackCooldown = 40 / 60;
    victim.hitstun = 10 / 60;
    victim.vx = -dirToAttacker * 300;
    victim.facing = dirToAttacker;
    return false;
  }
  const ratio = Math.min(1, damage / 18);
  const multiDmg = 2 + 2 * ratio; // 2-4%
  const finalDmg = 6.5 + 11.5 * ratio; // 6.5-18%
  const finalBaseKb = 495 + 29 * ratio;
  const finalGrowthKb = 2.25 + 4.02 * ratio;
  // 両者 21F 凍結 (本家)。セフィロスは反撃中 F1-11 無敵。
  victim.hitlag = 21 / 60;
  attacker.hitlag = 21 / 60;
  victim.invuln = 11 / 60;
  victim.attackCooldown = 40 / 60;
  victim.counterPending = {
    victimId: attacker.id, damage: multiDmg, baseKb: 0, growthKb: 0, lift: 120,
    dir: dirToAttacker, x: victim.x + victim.w / 2, y: victim.y + victim.h * 0.5,
    fixedKb: 60, angleDeg: 361,
    scintillaFinal: { damage: finalDmg, baseKb: finalBaseKb, growthKb: finalGrowthKb },
  };
  victim.counterPendingT = (21 + 7) / 60;
  return true;
}

// セフィロス空前の壁張り付きの壁検出 (C-2106-NEW8)。空前の判定円が固い足場
// (oneWay=false) の側面に触れ、ファイターの体が足場に重なっていなければ
// 張り付く。壁から離れる方向 (away) を返す。触れていなければ null。
// (判定円の中心が足場の横 (外側) にあり、縦方向が足場の範囲内で、判定円が
// 壁の面に届くこと。主足場は高さ 160px の矩形のため、壁の面は十分に高い)。
function findFairWallCling(f: FighterState, d: AttackDef, center: { x: number; y: number }, state: MatchState): { away: 1 | -1 } | null {
  const fcx = f.x + f.w / 2;
  for (const p of state.platforms) {
    if (p.oneWay) continue;
    // 判定円の中心が足場の横 (外側) にあり、縦方向が足場の範囲内。
    const leftOf = center.x < p.x;
    const rightOf = center.x > p.x + p.w;
    if (!leftOf && !rightOf) continue;
    if (center.y < p.y || center.y > p.y + p.h) continue;
    // 判定円が壁の面 (x = p.x または x = p.x + p.w) に届くこと。
    const wallX = leftOf ? p.x : p.x + p.w;
    if (Math.abs(center.x - wallX) >= d.radius) continue;
    // ファイターの体が足場に重なっていないこと (重なっていたら壁ではなく
    // 足場の中にいるため、張り付かない)。
    if (f.x + f.w > p.x && f.x < p.x + p.w && f.y + f.h > p.y && f.y < p.y + p.h) continue;
    // 壁から離れる方向: 足場の中心より左にいれば左 (-1)、右にいれば右 (1)。
    const pcx = p.x + p.w / 2;
    return { away: (fcx < pcx ? -1 : 1) as 1 | -1 };
  }
  return null;
}

function applyHit(state: MatchState, attacker: FighterState, victim: FighterState, o: HitOpts) {
  // N-TEAM-ATK: 味方攻撃オフ (既定) のチーム戦では、味方への攻撃は当たらない
  // (本家 SmashWiki「Team Battle」: 既定は味方攻撃オフ)。攻撃が味方をすり抜ける
  // ため、ダメージ・ヒットラグ・カウンター・王冠落とし等も一切起きない。
  // 自分自身へのヒット (サンダー自己ヒット等) とチームなし (-1)・ボブ-omb
  // (id 0 の仮ファイター) は対象外。投げ・つかみ側は releaseThrow・
  // tryGrabConnect に同じ判定がある。
  if (state.teamMode && !state.teamAttack && attacker.id !== victim.id && attacker.team >= 0 && attacker.team === victim.team) return;
  // S-0306-NEW19: コンボ連鎖の判定用に、被弾前のヒットストゥンを覚える。
  // ヒットストゥン中のまま同じ相手に当てればコンボ継続、そうでなければ新規コンボ。
  const victimHitstunBefore = victim.hitstun;
  // S-NEW16: 崖ぶら下がり中の被弾 (本家 SmashWiki「Edge」)。崖無敵 (63〜123F) が
  // 切れた後は崖にぶら下がっていても攻撃が当たる。無敵中は上の invuln チェックで
  // 弾かれるため、無敵切れ後のみ当たる。つかみ直後の 2F (無敵遅れ) も当たる
  // (2 フレーム狩り)。被弾時は下のふっとび処理で崖から落とす。
  if (victim.respawn > 0 || victim.invuln > 0 || victim.stocks <= 0) return;
  // 被弾で短ジャンプの印と壁張り付きは消える (C-2106-NEW13 / NEW8)。
  victim.shortHopAir = false;
  victim.wallClingT = null;
  // S-NEW18: 新しいヒットで前回ののけぞりは終わる (下のふっとび処理で再抽選する)。
  victim.reeling = false;
  // 王冠を持っているときに被弾したら確率で落とす (S-ITEM-NEW1。本家
  // SmashWiki「Item」Item drop chance: Brawl 以降は base damage / 70。
  // ダメージは切り上げ。5% の技なら約 7%、50% の技でも約 71%。
  // スマッシュボールだけ別式だが xcord にスマッシュボールはないため不要。
  // 撃墜時の落下 (:18625 付近) は確率なしのまま (撃墜で持ち物は失うため))。
  // 王冠・ジャイロ・爆弾はそれぞれ独立に抽選する。
  const itemDropChance = Math.ceil(o.damage) / 70;
  if (victim.heldCrownOf != null && Math.random() < itemDropChance) dropHeldCrown(state, victim);
  if (victim.heldGyroOf != null && Math.random() < itemDropChance) dropHeldGyro(state, victim);
  if (victim.heldBombOf != null && Math.random() < itemDropChance) dropHeldBomb(state, victim);
  // カービィ被弾時の飲み込み解除 (K-31。本家「Inhale」: 被弾で飲み込みが解け、
  // 相手は Grab release by knockback の Break 5.0% を受ける)。
  if (victim.charId === "kirby" && victim.swallowing != null && o.damage > 0) {
    const swallowed = state.fighters.find((o2) => o2.id === victim.swallowing);
    victim.swallowing = null;
    if (swallowed && swallowed.swallowed != null) {
      swallowed.swallowed = null;
      swallowed.damage = Math.min(999, swallowed.damage + 5 * v1DamageMult(state));
      swallowed.taken += 5 * v1DamageMult(state);
      // もがき解放と同型の放出 (fighterEngine.ts:7728-7735)。
      swallowed.vx = victim.facing * 300;
      swallowed.vy = -240;
      swallowed.hitstun = 0.3;
      swallowed.flashing = 0.1;
      swallowed.lastHitBy = attacker.id;
    }
  }
  // マルスのカウンター / クルールのガットチェック / ジョーカーのテトラカーン
  // (NEW_CHARS N2・MOVE_ASSIGN P1-2):
  // 下Bの構え中に近接攻撃を受けたら、構えを消費して反撃する。飛び道具には反応しない
  // (本家と同じ。テトラカーンの飛び道具側はマカラカーンの反射経路で処理する)。
  // カウンターの反撃自体 (noCounter) やつかみ・コマンドつかみは
  // applyHit を通らないため、ここでは対象外。スーパーアーマーより先に判定する。
  // 構え窓・反撃ダメージ・倍率・KB は技定義から (マルス F6-27・1.2倍・最小 8%、
  // クルール F5-28・1.5倍・最小 12%、テトラカーン F4-31・1.6倍・最小 12%。
  // 最大 50% は共通)。
  if (!o.noCounter && !o.fromProjectile && victim.attack) {
    const vBeh = victim.attack.behavior ?? behaviorOf(victim, victim.attack.kind);
    const vFrame = (victim.attack.t + 1e-9) * 60;
    const vDef = (vBeh === "counter" || vBeh === "tetrakarn") ? attackDefOf(victim, victim.attack.kind) : null;
    const winStart = vDef?.startupF ?? 6;
    const winEnd = vDef ? vDef.startupF + vDef.activeF - 1 : 27;
    if ((vBeh === "counter" || vBeh === "tetrakarn") && vDef && vFrame >= winStart && vFrame <= winEnd) {
      // カウンター (C-M12。本家): 構え中 F5-6 は無敵 (マルス)。成立すると両者 21F
      // フリーズし、反撃ダメージはフリーズ明けに入る。ダメージは相手の技の
      // 倍率で最小は技ダメージ・最大 50%。反撃はアーマーを無視する (ヨッシーの
      // 二段ジャンプアーマー以外)。
      const counterDmg = Math.min(50, Math.max(vDef.damage, o.damage * (vDef.counterMult ?? 1.2)));
      const atkCx = attacker.x + attacker.w / 2;
      const vicCx = victim.x + victim.w / 2;
      const dirToAttacker = (atkCx >= vicCx ? 1 : -1) as 1 | -1;
      victim.attack = null;
      // テトラカーン反撃後の硬直は 38F・無敵 1-8F (本家)。その他はキャラ別
      // (NEW10: COUNTER_RETALIATION_F。マルス・クルールは従来の 40F・9F)。
      const cr = COUNTER_RETALIATION_F[victim.charId];
      victim.attackCooldown = vBeh === "tetrakarn" ? 38 / 60 : (cr?.totalF ?? 40) / 60;
      victim.invuln = vBeh === "tetrakarn" ? 8 / 60 : (cr?.invulnF ?? 9) / 60;
      victim.facing = dirToAttacker;
      // 両者 21F フリーズ (ヒットラグ)。反撃の KB は技定義 (マルス・クルール共に
      // baseKb 380 / growthKb 4.0)。反撃自体はカウンターされない。
      victim.hitlag = Math.max(victim.hitlag, 21 / 60);
      attacker.hitlag = Math.max(attacker.hitlag, 21 / 60);
      // 空中カウンターは別値 (NEW23): クロムは空中 BKB 45/KBG 95 (地上 45/100)。
      // 代表ダメージ 8% での比率法: 地上 337/3.78 → 空中 321/3.59。
      const counterAir = !victim.grounded && victim.charId === "chrom";
      victim.counterPending = {
        victimId: attacker.id, damage: counterDmg, baseKb: counterAir ? 321 : vDef.baseKb, growthKb: counterAir ? 3.59 : vDef.growthKb, lift: 180,
        dir: dirToAttacker, x: victim.x + victim.w / 2, y: victim.y + victim.h * 0.5,
      };
      victim.counterPendingT = 21 / 60;
      return;
    }
  }
  // ---- ジョーカー 反逆の守り (本家): 構え中 (F3-52、保持で最大 60F) に攻撃を
  // 受けると、ダメージ ×0.4、ふっとびなし、反逆ゲージが大きく溜まり、反撃
  // (2.4%・固定KB 82・50°) が出る。近接・飛び道具の両方に反応する
  // (カウンターとは別経路。テトラカーンの反射とも別)。
  // stale/rage/v1 はこの位置ではまだ計算されていないため、ここで計算する。
  if (victim.attack && !o.noCounter) {
    const gBeh = victim.attack.behavior ?? behaviorOf(victim, victim.attack.kind);
    const gFrame = (victim.attack.t + 1e-9) * 60;
    if (gBeh === "rebelsGuard" && gFrame >= 3 && gFrame <= 60) {
      const gStaleMult = o.staleKind ? staleDamageMult(attacker, o.staleKind) : 1;
      const gStaleKb = o.staleKind ? staleKbMult(attacker, o.staleKind) : 1;
      const gRageMult = (attacker.charId === "kazuya" && attacker.rage ? 1.1 : 1) * (attacker.winged && !o.isItem ? 1.3 : 1);
      const gV1Mult = v1DamageMult(state);
      if (o.staleKind) pushStaleOnce(attacker, o.staleKind, state.frame);
      const gRawDmg = o.damage * gStaleMult * gRageMult;
      const gDmg = gRawDmg * gV1Mult * 0.4;
      const gDamageBefore = victim.damage;
      victim.damage = Math.min(999, gDamageBefore + gDmg);
      attacker.dealt += gDmg;
      attacker.dealtRaw += o.damage * 0.4;
      attacker.maxHitDealt = Math.max(attacker.maxHitDealt, gDmg);
      victim.taken += gDmg;
      if (victim.charId === "kazuya" && victim.rage) victim.rageTaken += gDmg;
      addKoGauge(attacker, victim, gDmg, !!o.isItem);
      // ゲージは素ダメージ (×0.4 前) を基準に 6.7368 倍で溜まる。
      addRebelGauge(attacker, victim, o.damage * gStaleMult * gRageMult * gV1Mult, !!o.isItem, state.fighters.length, true);
      // ヒットストゥン ×1.1 (KB は主経路と同じ式で計算する。ふっとびはしない)。
      const gChar = wingedChar(victim);
      const gWeightScale = Math.sqrt(100 / Math.max(50, gChar.weight));
      const gRage = 1 + Math.min(0.1, Math.max(0, (attacker.damage - 35) / 115) * 0.1);
      const gKbDamage = state.staminaHp > 0 ? 20 : Math.min(999, gDamageBefore + gRawDmg);
      let gKb = ((o.baseKb ?? 0) + gKbDamage * (o.growthKb ?? 0) * gStaleKb) * gWeightScale * gRage * (o.crouch ? 0.85 : 1);
      if (o.fixedKb != null) gKb = o.fixedKb * 5.4 * gWeightScale;
      // S-2211-02: ふっとび率。反逆の守りはふっとばないがヒットストゥンは
      // KB から決まるため、主経路と同じく固定ふっとび以外に掛ける。
      if (o.fixedKb == null) gKb *= state.launchRate;
      if (gKb > 0) victim.hitstun = Math.max(victim.hitstun, hitstunSeconds(gKb) * 1.1);
      // ヒットラグ ×1.5 (被害者側だけ。攻撃側は通常)。
      const gHitlag = hitlagSeconds(gRawDmg, !!o.electric, false, o.hitlagMult ?? 1, !!o.crouch, state.fighters.length);
      victim.hitlag = Math.max(victim.hitlag, gHitlag * 1.5);
      attacker.hitlag = Math.max(attacker.hitlag, o.noAttackerHitlag ? 0 : gHitlag);
      // 反撃は既存の counterPending 経路で出す (2.4%・固定KB 82・50°・lift 100)。
      const gDir = (attacker.x + attacker.w / 2) >= (victim.x + victim.w / 2) ? 1 : -1;
      // C-1306-NEW4 (本家 SmashWiki「Rebel's Guard」): 被弾しても構えは
      // 終わらない (鎧は延長され、1回の構えで複数ヒットを吸収できる)。
      // 構えを継続させるため victim.attack は null にしない。反撃は
      // 被弾から 33F 以内の B 離しでのみ出る (消費側で判定するため、ここでは
      // 被弾時刻を記録し、counterPending に反逆の守りの印を付ける)。
      // attackCooldown 30/60・無敵 14/60・両者 21F フリーズは従来通り。
      victim.attackCooldown = 30 / 60;
      victim.invuln = Math.max(victim.invuln, 14 / 60);
      victim.facing = gDir as 1 | -1;
      victim.hitlag = Math.max(victim.hitlag, 21 / 60);
      attacker.hitlag = Math.max(attacker.hitlag, 21 / 60);
      victim.rebelsGuardHitAt = state.frame;
      victim.counterPending = {
        victimId: attacker.id, damage: 2.4, baseKb: 535, growthKb: 1.66, lift: 100,
        dir: gDir, x: victim.x + victim.w / 2, y: victim.y + victim.h * 0.5,
        fixedKb: 82, angleDeg: 50, rebelsGuard: true,
      };
      victim.counterPendingT = 21 / 60;
      state.hitEvents.push({
        attacker: attacker.id, victim: victim.id, damage: Math.round(gDmg), x: o.x, y: o.y,
        kb: 0, heavy: false, electric: !!o.electric, effect: o.effect,
      });
      return;
    }
  }
  // ---- シンツィラ (本家): セフィロスの下Bカウンター。判定 F7-27。
  // 飛び道具には反応しない。受けた攻撃のダメージで反撃が強くなる
  // (多段 2-4% + 〆 6.5-18%)。25% 超の攻撃を受けると障壁が壊れる。
  // 体へのヒットはここで、壁へのヒットは攻撃ループ内の壁チェックで発動する
  // (C-2106-NEW6。本家 UFD: カウンターは壁に当たったときに発動する)。
  if (!o.fromProjectile && triggerScintillaCounter(state, victim, attacker, o.damage)) return;
  // 直近の被弾が電撃属性かどうかを覚える (UI の青い稲妻用。パリィはここで
  // return する前に flashing を立てないため、稲妻は出ない)。
  victim.lastHitElectric = !!o.electric;
  // 直近の被弾のヒット火花の属性 (V-SP1)。UI が火花の色・形を分けるために読む。
  victim.lastHitEffect = o.effect ?? null;
  victim.lastHitDeadly = false;
  victim.lastHitAngleRad = null;
  victim.lastHitAt = state.time;
  // カズヤの怒り (本家 §14-9): 怒り中のカズヤの攻撃は全ダメージ ×1.1。
  // 片翼の天使 (本家): 発動中のセフィロスの攻撃は全ダメージ ×1.3
  // (アイテム由来のダメージには乗らない。o.isItem で除外)。
  const rageMult = (attacker.charId === "kazuya" && attacker.rage ? 1.1 : 1) * (attacker.winged && !o.isItem ? 1.3 : 1);
  // 技の陳腐化 (本家 §8) の倍率。ヒット直前のキューで計算する (下の main path と
  // アーマー吸収の両方で使う。キューへの記録は各経路で行う)。
  // ダメージ倍率 (staleMult) と KB 倍率 (staleKb) は別 (S-D9: KB は 30% だけ)。
  // 同じ攻撃使用の同じ tick 内の複数ヒット (直撃 + 衝撃波など) はその tick の
  // 倍率を共有する (本家: 1 回の使用で陳腐化スロットは 1 つ。後続ヒットが自分で
  // 陳腐化して弱くなることはない)。tick が変われば再計算する (弱 3 連の
  // ように段が進むごとに陳腐化するのが本家通り)。
  let staleMult = o.staleKind ? staleDamageMult(attacker, o.staleKind) : 1;
  let staleKb = o.staleKind ? staleKbMult(attacker, o.staleKind) : 1;
  const atk0 = attacker.attack;
  if (o.staleKind && atk0 && atk0.kind === o.staleKind) {
    if (atk0.staleMult != null && atk0.staleFrame === state.frame) {
      staleMult = atk0.staleMult;
      staleKb = atk0.staleKb ?? staleKb;
    } else {
      atk0.staleMult = staleMult;
      atk0.staleKb = staleKb;
      atk0.staleFrame = state.frame;
    }
  }
  // 1v1 ダメージ倍率 (本家 §1-1): 表示%・dealt/taken だけ ×1.2。
  // KB 入力は倍率なし (下の damageBefore + 素の dmg を使う)。
  const v1Mult = v1DamageMult(state);
  // ひるみなし (C-F5 ブラスター。本家: ダメージだけ入り、ふっとび・
  // ヒットストゥン・ヒットラグなし。シールドに当たっても削るだけで
  // シールドストゥンなし)。アーマー/シールド判定の前に処理する
  // (ブラスターはカウンター対象外の飛び道具のため、カウンター判定の後でもよい)。
  if (o.flinchless) {
    if (o.staleKind) pushStaleOnce(attacker, o.staleKind, state.frame);
    const dmg = o.damage * staleMult * rageMult * v1Mult;
    // S-2106-12: シールドポーク。攻撃円がシールドバブルに重ならなければ
    // ガードを素通りして通常ヒット (ダメージ) になる。radius 未指定時は従来通り。
    if (victim.shielding && victim.shield > 0 && !isShieldPoke(victim, o)) {
      victim.shield = Math.max(0, victim.shield - (o.damage + (o.shieldBonus ?? 0)) * SHIELD_DAMAGE_SCALE);
      if (victim.shield <= 0) triggerShieldBreak(state, victim);
    } else {
      victim.damage = Math.min(999, victim.damage + dmg);
      attacker.dealt += dmg;
      attacker.dealtRaw += o.damage;
      attacker.maxHitDealt = Math.max(attacker.maxHitDealt, dmg);
      victim.taken += dmg;
      if (victim.charId === "kazuya" && victim.rage) victim.rageTaken += dmg;
      addKoGauge(attacker, victim, dmg, !!o.isItem);
      addRebelGauge(attacker, victim, dmg, !!o.isItem, state.fighters.length);
      // N-FS-ROUTES: ひるみなし (ブラスター等) のダメージも FSメーターに溜まる
      // (本家: 与えた・受けたダメージ全般)。この分岐は早期 return のため、主経路の
      // addFsMeterGain (6888 付近) には届かない。
      if (!o.isItem) addFsMeterGain(state, attacker, victim, dmg);
    }
    victim.flashing = 0.08;
    state.hitEvents.push({
      attacker: attacker.id, victim: victim.id, damage: Math.round(dmg), x: o.x, y: o.y,
      kb: 0, heavy: false, electric: !!o.electric,
    effect: o.effect,
    });
    return;
  }
  // EWGF (本家 §14-9): シールド中の相手をシールドから弾き出す。ダメージは与えず
  // (本家: ガードされると相手はシールドから弾き出され、ダメージなしで大きく
  // 押し出される)、11F はシールドを張り直せない。従来はシールドを解除してから
  // そのまま HP ダメージを与えていた (本家と違う) ため、ここで return する。
  if (o.forceShield && victim.shielding) {
    victim.shielding = false;
    victim.shieldDrop = 11 / 60;
    victim.vx = o.dir * 520;
    victim.vy = 0;
    victim.hitstun = Math.max(victim.hitstun, 15 / 60);
    victim.flashing = 0.08;
    attacker.hitlag = Math.max(attacker.hitlag, hitlagSeconds(o.damage, !!o.electric, true, o.hitlagMult ?? 1, !!o.crouch, state.fighters.length));
    attacker.hitShake = Math.max(attacker.hitShake, 0.35);
    state.hitEvents.push({
      attacker: attacker.id, victim: victim.id, damage: 0, x: o.x, y: o.y, kb: 0, heavy: false,
      electric: !!o.electric,
    effect: o.effect,
    });
    return;
  }
  // リトル・マック ストレートラッシュのため中のダメージ制アーマー (本家):
  // ため F1〜、8% (無ため) → 14% (フルチャージ) までの攻撃に耐える。ため量は
  // macLungeChargeF/119 で線形に伸びる。ため中は f.attack がないため armorAt の
  // 対象外で、ここで別途判定する。閾値以下の一撃はダメージだけ受け、吹っ飛び・
  // ヒットストゥン・ヒットラグなし。KOゲージも溜まる (ダメージは入るため)。
  if (victim.charId === "littlemac" && victim.macLungeCharging && !o.ignoreArmor) {
    const chargeFrac = Math.min(1, (victim.macLungeChargeF ?? 0) / 119);
    const threshold = 8 + 6 * chargeFrac;
    if (o.damage <= threshold) {
      if (o.staleKind) pushStaleOnce(attacker, o.staleKind, state.frame);
      const dmg = o.damage * staleMult * rageMult * v1Mult;
      victim.damage = Math.min(999, victim.damage + dmg);
      attacker.dealt += dmg;
      attacker.dealtRaw += o.damage;
      attacker.maxHitDealt = Math.max(attacker.maxHitDealt, dmg);
      victim.taken += dmg;
      addKoGauge(attacker, victim, dmg, !!o.isItem);
      addRebelGauge(attacker, victim, dmg, !!o.isItem, state.fighters.length);
      state.hitEvents.push({
        attacker: attacker.id, victim: victim.id, damage: Math.round(dmg), x: o.x, y: o.y, kb: 0, heavy: false,
        effect: o.effect,
      });
      return;
    }
    // 閾値を超えた一撃は通常ヒット経路へ (ためは失われる。下の被弾時リセットで処理)。
  }
  // スーパーアーマー (本家 §14-3): アーマー窓の間はダメージだけ受け、吹っ飛び・
  // ヒットストゥン・ヒットラグは発生しない (攻撃は中断されない)。閾値つきアーマーは
  // そのダメージ以下の攻撃にだけ有効。アーマーで受けても陳腐化キューは回る。
  // カウンターの反撃 (ignoreArmor) はアーマーを無視する (C-M12。ヨッシーの
  // 二段ジャンプアーマーだけは後の DJ アーマー判定で別途処理される)。
  if (victim.attack && !o.ignoreArmor) {
    const spec = armorAt(victim, (victim.attack.t + 1e-9) * 60);
    if (spec && (spec.damageThreshold == null || o.damage <= spec.damageThreshold)) {
      // KR-1: クルールのベリーアーマー (閾値なしの 7 技) は HP 制。腹へのヒット
      // のみ吸収し、腹ヒットでない・HP 0 の場合はアーマー自体が発動せず、
      // 汎用吸収にも行かず通常ヒット経路に進む。
      if (victim.charId === "krool" && spec.damageThreshold == null) {
        const dmg = o.damage * staleMult * rageMult * v1Mult;
        if (applyBellyArmor(state, attacker, victim, o, dmg)) return;
      } else {
        if (o.staleKind) pushStaleOnce(attacker, o.staleKind, state.frame);
        const dmg = o.damage * staleMult * rageMult * v1Mult;
        victim.damage = Math.min(999, victim.damage + dmg);
        attacker.dealt += dmg;
        attacker.dealtRaw += o.damage;
        attacker.maxHitDealt = Math.max(attacker.maxHitDealt, dmg);
        victim.taken += dmg;
        if (victim.charId === "kazuya" && victim.rage) victim.rageTaken += dmg;
        addKoGauge(attacker, victim, dmg, !!o.isItem);
        addRebelGauge(attacker, victim, dmg, !!o.isItem, state.fighters.length);
        state.hitEvents.push({
          attacker: attacker.id, victim: victim.id, damage: Math.round(dmg), x: o.x, y: o.y, kb: 0, heavy: false,
        effect: o.effect,
        });
        return;
      }
    }
    // カービィ・ストーン (SSBU): 25% 超の一撃はアーマーを割り、ダメージ半分・
    // ノックバックフルで吹っ飛ぶ (SmashWiki「Stone」)。この後の通常ヒット経路で
    // 半分のダメージが適用される (ノックバックは o.damage ではなく KB から
    // 計算されるためフルで残る)。
    if (spec && spec.damageThreshold != null && victim.charId === "kirby" && victim.attack.kind === "downB") {
      o.damage = o.damage * 0.5;
    }
  }
  // KR-1: クルール横アピール 9-20F のベリーアーマー (本家)。挑発は攻撃では
  // ないため armorAt の対象外で、ここで別途判定する。エンジンに挑発の方向
  // 区別がないため全挑発で判定する近似 (tauntT はクルールで 1.1 秒)。
  if (victim.charId === "krool" && !o.ignoreArmor && victim.tauntT > 0) {
    const tauntFrame = Math.floor((1.1 - victim.tauntT) * 60);
    if (tauntFrame >= 9 && tauntFrame < 20) {
      const dmg = o.damage * staleMult * rageMult * v1Mult;
      if (applyBellyArmor(state, attacker, victim, o, dmg)) return;
    }
  }
  // スティーブのトロッコ乗車中 (本家 §1): 60 のふっとびアーマー。60% 以下の攻撃は
  // ダメージだけ受け、吹っ飛び・ヒットストゥン・ヒットラグは発生しない。
  // (アーマーの HP 制の部分「最初の 17F は 0 にならない」はエンジンでは再現しない。
  // 60 の閾値で統一する。近似値（未確認）。)
  if (victim.steveRiding && o.damage <= 60) {
    if (o.staleKind) pushStaleOnce(attacker, o.staleKind, state.frame);
    const dmg = o.damage * staleMult * rageMult * v1Mult;
    victim.damage = Math.min(999, victim.damage + dmg);
    attacker.dealt += dmg;
    attacker.dealtRaw += o.damage;
    attacker.maxHitDealt = Math.max(attacker.maxHitDealt, dmg);
    victim.taken += dmg;
    if (victim.charId === "kazuya" && victim.rage) victim.rageTaken += dmg;
    addKoGauge(attacker, victim, dmg, !!o.isItem);
    addRebelGauge(attacker, victim, dmg, !!o.isItem, state.fighters.length);
    victim.flashing = 0.1;
    state.hitEvents.push({
      attacker: attacker.id, victim: victim.id, damage: Math.round(dmg), x: o.x, y: o.y, kb: 0, heavy: false,
    effect: o.effect,
    });
    return;
  }
  // S-2106-12: シールドポーク。攻撃円がシールドバブルに重ならなければ
  // ガードを素通りして通常ヒットになる。radius 未指定時は従来通りガード。
  const victimShielding = victim.shielding && victim.shield > 0 && !o.unblockable && !isShieldPoke(victim, o);
  if (victimShielding) {
    // シールドで受けた攻撃は % ダメージを受けない (本家と同じ)。
    // シールド体力の減りは (被ダメージ + シールド削りボーナス) × 1.19
    // (SmashWiki「Shield damage」。こちらは体力 100 換算のため ×2.38)。
    // 旧式はボーナスに倍率を掛けていなかった (仕様編 S-A7)。
    // ボーナスはダメージと同じ単位 (マルスのシールドブレイカー: 未ため 25・フル 50。
    // SmashWiki「Shield damage」の Ultimate 表)。
    // S-SH3: シールドで受けた攻撃も陳腐化キューに入る (本家: Ultimate では
    // シールドヒットも陳腐化する)。d は陳腐化後のダメージで、シールド削り
    // ボーナスだけは陳腐化で減らない (SmashWiki「Shield damage」)。
    // S-1106-NEW13: シールドヒットとして記録し、減少率を 0.85倍に軽減する。
    if (o.staleKind) pushStaleOnce(attacker, o.staleKind, state.frame, true);
    const d = o.damage * staleMult;
    victim.shield = Math.max(0, victim.shield - (d + (o.shieldBonus ?? 0)) * SHIELD_DAMAGE_SCALE);
    // KOゲージ (本家 Power Meter): シールドへの攻撃でも溜まる。d は陳腐化後の技ダメージ。
    addKoGauge(attacker, victim, d, !!o.isItem);
    addRebelGauge(attacker, victim, d, !!o.isItem, state.fighters.length, false, false);
    // シールドストゥン (196Z3 5-2。本家式: ⌊0.8 × d × t × m × p ＋ 2⌋F、上限 60F)。
    // t = 技種係数 (スマッシュ 0.725 / 空中 0.33 / その他 1.0)。飛び道具は t=1.0。
    // m = 技別倍率 (HitOpts.shieldstunMult。マリオ DA 1.875 等)。
    // p = 飛び道具は 0.29 (S-SH2 / 本家)。t または m が 1 以外なら p は不適用。
    // 旧 floor(0.8d+2) 固定は空前 13F (本家 5F)・DA −6F の誤りだった。
    let tCoef = 1.0;
    if (!o.fromProjectile) {
      const atkKind = attacker.attack?.kind;
      if (atkKind === "fsmash" || atkKind === "usmash" || atkKind === "dsmash") tCoef = 0.725;
      else if (atkKind === "nair" || atkKind === "fair" || atkKind === "bair" || atkKind === "uair" || atkKind === "dair") tCoef = 0.33;
    }
    // S-SH7: 着地ヒットは空中技の t=0.33 の対象外で t=1.0 (本家)。
    if (o.landingHit) tCoef = 1.0;
    const mCoef = o.shieldstunMult ?? 1;
    const pCoef = (o.indirect || o.fromProjectile) && tCoef === 1 && mCoef === 1 ? 0.29 : 1;
    victim.hitstun = Math.min(60, Math.floor(0.8 * d * tCoef * mCoef * pCoef + 2)) / 60;
    // S-SH1: シールドストゥン中もシールドを張ったままにする (本家: ストゥン中は
    // シールドを解除・傾け・落とすことはできない)。shieldStunT を hitstun と
    // 並行して減らし、shielding の判定で使う。多段技の 2 段目以降もシールドで受ける。
    victim.shieldStunT = victim.hitstun;
    // S-SH5: シールド押し出し (本家式: (シールドストゥン + 1) × 0.09 × shield、
    // 上限 1.3 単位/F)。shield は残りシールドの割合。1 単位 ≒ 540px/s (エンジンの
    // ステージ幅に合わせた換算。スマッシュ級で約 700px/s)。弱い技ほど押し出しが小さい。
    const shieldStunF = victim.hitstun * 60;
    const pushUnits = Math.min(1.3, (shieldStunF + 1) * 0.09 * (victim.shield / 100));
    victim.vx = o.dir * pushUnits * 540;
    victim.vy = 0;
    // 攻撃側にも小さい押し出し (本家: 防御側より小さい。正確な式は Shield ページの
    // 表が空欄のため未確認 — 防御側の 25% を暫定値とする。飛び道具は攻撃側に押し出しなし)。
    if (!o.fromProjectile) attacker.vx = -o.dir * pushUnits * 540 * 0.25;
    // S-SH4: シールド SDI / シールド ASDI の予約 (本家 §9)。シールドのヒットラグ
    // 中に横へずれる (シールド SDI)・ヒットラグ明けに半分の距離で自動シフトする
    // (シールド ASDI)。DI は立てない (シールド押し出しの角度を変えてはいけない)。
    victim.shieldSdi = true;
    victim.shieldAsdi = true;
    victim.sdiTick = 0;
    victim.sdiDir = -1;
    victim.sdiReadyAt = 0;
    victim.sdiBlocked = !!o.noSdi;
    victim.sdiHitCount++;
    // 通常シールドで受けた後はシールドストゥン終了 +3F までパリィ禁止
    // (本家: 多段技の各段パリィ防止。パリィはシールドストゥン終了 3F 後から再開)。
    victim.parryLockout = Math.max(victim.parryLockout, victim.hitstun + 3 / 60);
    victim.fastFall = false;
    victim.flashing = 0.08;
    // 攻撃側にもヒットラグ (シールドに当てた感触。シールド時 0.67 倍)。
    // ただし飛び道具は攻撃側にヒットラグを与えない (本家 Dragdown: "If the attack was a projectile, the user takes no hitstop")。
    if (!o.fromProjectile) attacker.hitlag = Math.max(attacker.hitlag, hitlagSeconds(d, !!o.electric, true, o.hitlagMult ?? 1, !!o.crouch, state.fighters.length));
    // 防御側にもヒットラグ (196Z3 5-1。本家: シールドで受けた側も止まる。
    // 弱 4F・横強 6F・空N 7F・空前 10F・ファイアボール 6F。攻撃側と同じ値。
    // 飛び道具でも防御側は止まる (攻撃側だけヒットラグなし)。
    victim.hitlag = Math.max(victim.hitlag, hitlagSeconds(d, !!o.electric, true, o.hitlagMult ?? 1, !!o.crouch, state.fighters.length));
    // デビルフィストのシールドヒット時後隙 (K-NEW-11。本家: シールドに当てると
    // 後隙 38-45F (密着ほど短い)。通常の後隙 23F より長いため totalOverride で
    // 総Fを伸ばす。距離は中心間 px、60px 以下で 38F、200px 以上で 45F)。
    if (attacker.charId === "kazuya" && attacker.attack?.kind === "sideB") {
      const df = attackDefOf(attacker, "sideB");
      const dist = Math.abs(victim.x + victim.w / 2 - (attacker.x + attacker.w / 2));
      const endlagF = 38 + Math.min(7, Math.max(0, (dist - 60) / 20));
      attacker.attack.totalOverride = (df.startupF + df.activeF + endlagF) / 60;
    }
    // シールドに当てた側も小さく揺れる (本家 B-2 の非対称性)。
    attacker.hitShake = Math.max(attacker.hitShake, 0.35);
    state.hitEvents.push({
      attacker: attacker.id, victim: victim.id, damage: 0, x: o.x, y: o.y, kb: 0, heavy: false,
      electric: !!o.electric,
    effect: o.effect,
    });
    if (victim.shield <= 0) triggerShieldBreak(state, victim);
    return;
  }
  // S-2106-20(a): パリィはフルシールド半径で判定する (本家: パリィ半径はフルシールド固定)。
  // 攻撃円がフルバブルに重ならなければパリィにならない (シールドが小さい状態での
  // ポーク攻撃がパリィになる場合を除く)。radius 未指定時は従来通り (判定不能のため許可)。
  if (victim.parryWindow > 0 && !o.unblockable && (o.radius == null || parryBubbleHit(victim, o.x, o.y, o.radius))) {
    // パリィ成立 (本家: SmashWiki「Perfect shield」): シールドダメージ・押し出しなし、
    // シールド解除の 11F も無くなるため即反撃できる。直接・非飛び道具は攻撃側 +14F・
    // 防御側 +11F、間接・非飛び道具は攻撃側 +14F・防御側 +2F の追加ヒットラグ (S-PR2)。
    // 旧「攻撃側 0.3 倍」は方向が逆だったため廃止 (FEEL_COMPLAINTS §3)。
    // 飛び道具は攻撃側は変化なし。防御側は間接 -1F、直接 +8F (S-DP1: direct フラグで区別)。
    // 飛び道具のパリィは攻撃側にヒットラグを与えない (本家: 飛び道具の使用者は hitstop を受けない)。
    // 防御側には 3F の行動可能無敵 (Dragdown: 3 frames of actionable intangibility)。
    const d = o.damage;
    const parryBase = hitlagSeconds(d, !!o.electric, false, o.hitlagMult ?? 1, !!o.crouch, state.fighters.length);
    if (o.fromProjectile) {
      victim.hitlag = Math.max(victim.hitlag, o.directProjectile ? parryBase + 8 / 60 : Math.max(0, parryBase - 1 / 60));
    } else if (o.indirect) {
      attacker.hitlag = Math.max(attacker.hitlag, parryBase + 14 / 60);
      victim.hitlag = Math.max(victim.hitlag, parryBase + 2 / 60);
    } else {
      attacker.hitlag = Math.max(attacker.hitlag, parryBase + 14 / 60);
      victim.hitlag = Math.max(victim.hitlag, parryBase + 11 / 60);
    }
    attacker.hitShake = Math.max(attacker.hitShake, 0.35);
    // 3F の行動可能無敵はヒットラグ終了後に残るよう、防御側のヒットラグ分を加算する
    // (旧 3F はヒットラグ中に消費され、行動可能時には切れていた)。
    victim.invuln = Math.max(victim.invuln, victim.hitlag + 3 / 60);
    victim.shieldDrop = 0;
    victim.parryWindow = 0;
    victim.parryFlash = 0.4; // パリィ演出 (白い衝撃波リング。UI が読む)
    state.hitEvents.push({
      attacker: attacker.id, victim: victim.id, damage: 0, x: o.x, y: o.y, kb: 0, heavy: false, parry: true,
    });
    return;
  }
  // バブル越しのパリィ専用ヒット (S-2106-20(a)): ハートボックスに届かずフルシールド
  // バブルにだけ触れた攻撃は、パリィしなければ無効 (ガード不能技などでパリィ分岐を
  // 素通りした場合もダメージ・埋め・クランプルは発生しない)。
  if (o.bubbleOnly) return;
  // ダウン中の相手は埋められない (本家。例外はスネーク下投げのみで xcord にはいない)。
  // 転倒中の相手は埋め可だが、エンジンに転倒とダウンの区別がないためダウン一律不可とする。
  if (o.bury && victim.grounded && victim.downed <= 0) {
    // クルールの下強は既に埋まった相手にダメージを与えられない (本家)。
    if (victim.buried > 0 && attacker.charId === "krool" && attacker.attack?.kind === "dtilt") return;
    // 埋めヒットも通常ヒットと同じく陳腐化・怒りが掛かる (S-D9 修正。
    // 旧: 素のダメージのままで初回 1.05 倍もキュー記録もなかった)。
    if (o.staleKind) pushStaleOnce(attacker, o.staleKind, state.frame);
    const buryDmg = o.damage * staleMult * rageMult * v1Mult;
    const damageBefore = victim.damage;
    victim.damage = Math.min(999, damageBefore + buryDmg);
    attacker.dealt += buryDmg;
    attacker.dealtRaw += o.damage;
    addKoGauge(attacker, victim, buryDmg, !!o.isItem);
  addRebelGauge(attacker, victim, buryDmg, !!o.isItem, state.fighters.length);
    attacker.maxHitDealt = Math.max(attacker.maxHitDealt, buryDmg);
    victim.taken += buryDmg;
    if (victim.charId === "kazuya" && victim.rage) victim.rageTaken += buryDmg;
    // 埋まり時間は本家式 55+1.5k+0.5p F (k = スマッシュのノックバック、p = 蓄積%)。
    // k は体重 100 固定で計算する (本家)。エンジンの kb は本家 KB × 5.4 で統一
    // されているため、エンジン kb / 5.4 が本家 KB (旧 /11.7 は他箇所と不一致で
    // k が 2.17 倍過小だった)。体重係数は掛けない。
    // KB 入力は倍率なしの加算後% (1v1 倍率: 埋め時間の KB 部分は素のダメージで計算)。
    const engKb = o.baseKb + (damageBefore + o.damage) * o.growthKb;
    const smashKb = engKb / 5.4;
    // ストック差による補正 (本家: 被害者 -1 ストック +8F、-2 以下 +12F、
    // +1 ストック -18F、+2 以上 -22F)。同ストックなら 0。
    const stockDiff = victim.stocks - attacker.stocks;
    const stockAdjF = stockDiff <= -2 ? 12 : stockDiff === -1 ? 8 : stockDiff === 1 ? -18 : stockDiff >= 2 ? -22 : 0;
    victim.buried = Math.max(1 / 60, (55 + 1.5 * smashKb + 0.5 * victim.damage + stockAdjF) / 60);
    victim.vx = 0;
    victim.vy = 0;
    victim.hitstun = 0.15;
    victim.flashing = 0.1;
    victim.smashCharge = null;
    victim.punchCharging = false;
    victim.hammerCharging = false;
    victim.hammerCharge = 0;
    victim.hammerRecoilT = 0;
    // 埋められてもためは消える (本家: 被弾でためは完全消失)。
    victim.punchCharge = 0;
    victim.skullCharging = false;
    victim.skullCharge = 0;
    state.hitEvents.push({
      attacker: attacker.id, victim: victim.id, damage: Math.round(buryDmg), x: o.x, y: o.y, kb: 0, heavy: true,
    effect: o.effect,
    });
    return;
  }
  // 魔神拳のクランプル (本家 §14-9 / Fist-Down 効果 (2)): 魔神拳が当たると
  // 相手は電気に包まれて 61F 崩れ落ちる (SmashWiki Talk:Crumple: 61F クランプル
  // アニメーション、FAF 92)。ヒットラグは攻撃側・被弾側とも 30F (本家)。
  // 既にクランプル中の相手に当たると、クランプルが解けて通常攻撃として
  // 完全水平 (0°) に吹っ飛ばす (Fist-Down 記事)。埋めと同じ早期リターン経路。
  // 空中の相手もクランプルする (本家: 空中では麻痺して落下する)。
  if (o.staleKind === "demonGodFist" && victim.downed <= 0 && victim.buried <= 0) {
    if (victim.crumple <= 0) {
      if (o.staleKind) pushStaleOnce(attacker, o.staleKind, state.frame);
      const crumpleDmg = o.damage * staleMult * rageMult * v1Mult;
      victim.damage = Math.min(999, victim.damage + crumpleDmg);
      attacker.dealt += crumpleDmg;
      attacker.dealtRaw += o.damage;
      addKoGauge(attacker, victim, crumpleDmg, !!o.isItem);
      addRebelGauge(attacker, victim, crumpleDmg, !!o.isItem, state.fighters.length);
      victim.taken += crumpleDmg;
      if (victim.charId === "kazuya" && victim.rage) victim.rageTaken += crumpleDmg;
      // クランプル 61F (本家)。ヒットストップ中はタイマーを減らさないため
      // 実質 30F ヒットラグ + 61F クランプル = FAF 92 (本家通り)。
      victim.crumple = 61 / 60;
      victim.vx = 0;
      victim.vy = 0;
      victim.hitstun = 0;
      victim.flashing = 0.1;
      victim.smashCharge = null;
      victim.punchCharging = false;
      victim.hammerCharging = false;
      victim.hammerCharge = 0;
      victim.hammerRecoilT = 0;
      victim.punchCharge = 0;
      victim.skullCharging = false;
      victim.skullCharge = 0;
      // 魔神拳のヒットラグ 30F (本家: 攻撃側・被弾側とも 30F)。
      victim.hitlag = Math.max(victim.hitlag, 30 / 60);
      attacker.hitlag = Math.max(attacker.hitlag, 30 / 60);
      state.hitEvents.push({
        attacker: attacker.id, victim: victim.id, damage: Math.round(crumpleDmg), x: o.x, y: o.y,
        kb: 0, heavy: true, electric: true, effect: "electric",
      });
      return;
    }
    // 既にクランプル中: クランプルを解除し、通常攻撃として水平に吹っ飛ばす。
    // (このまま通常経路へ落ちる。ヒットラグは電気の通常値 ~19F。)
    victim.crumple = 0;
    o.angleDeg = 0;
  }
  const char = wingedChar(victim);
  const weightScale = Math.sqrt(100 / Math.max(50, char.weight));
  // 技の陳腐化 (本家 §8): 同じワザの繰り返しでダメージ・KB が下がる。
  // キューはヒット直前の状態で計算し、このヒットを記録する (staleMult は上で計算済み)。
  if (o.staleKind) pushStaleOnce(attacker, o.staleKind, state.frame);
  // 埋まっている相手へのダメージ倍率は本家にない (旧 1.2 倍は出典なしのため削除。
  // SmashWiki の Buried ページに該当の記述なし。埋まり中の KB は蓄積される)。
  // タマゴ化された相手 (NEW_CHARS N7): タマゴ内の被ダメージは 0.66 倍。
  const eggMult = victim.swallowed?.egg ? 0.66 : 1;
  // R-1906-NEW4: アンダードッグブースト (本家 Rules「Underdog Boost」)。
  // 負けているプレイヤー (ストックで首位に及ばない者。ストック同数なら
  // 蓄積%が多い者) の与ダメージ・ふっとびに小さなブーストを与える。
  // 本家のブースト量は公開されていないため、控えめな暫定値 (与ダメージ
  // x1.10・ふっとび x1.05) を使う。出典に数値なし・暫定値。
  // 自分へのヒット (サンダー自己ヒット等) は対象外。投げ・パンメルは
  // この経路を通らないため対象外。
  let underdogKbMult = 1;
  let underdogDmgMult = 1;
  if (state.underdogBoost && attacker.id !== victim.id) {
    const alive = state.fighters.filter((o2) => o2.stocks > 0);
    if (alive.length > 1) {
      const topStocks = Math.max(...alive.map((o2) => o2.stocks));
      const leaders = alive.filter((o2) => o2.stocks === topStocks);
      const minLeaderDmg = Math.min(...leaders.map((o2) => o2.damage));
      const isBehind = attacker.stocks < topStocks || (attacker.stocks === topStocks && attacker.damage > minLeaderDmg);
      if (isBehind) { underdogDmgMult = 1.1; underdogKbMult = 1.05; }
    }
  }
  const dmg = o.damage * staleMult * rageMult * eggMult * underdogDmgMult;
  // 1v1 ダメージ倍率 (本家 §1-1): 表示%・dealt/taken は ×1.2、KB 入力は倍率なし。
  // KB は「加算前の蓄積% + 素の dmg」で計算する (本家: 倍率適用前のダメージで
  // 計算するため撃墜%は変わらない。多段技の最終段だけ実質早く撃墜する)。
  const dealtDmg = dmg * v1Mult;
  const damageBefore = victim.damage;
  victim.damage = Math.min(999, damageBefore + dealtDmg);
  attacker.dealt += dealtDmg;
  attacker.dealtRaw += o.damage;
  victim.taken += dealtDmg;
  // S-0306-NEW19: コンボカウンタ (トレーニングモードのコンボ数・与ダメージ表示)。
  // 被弾前にヒットストゥン中で、同じ相手への連打なら継続。そうでなければ新規コンボ。
  // 自分へのヒット (サンダー自己ヒット等) は数えない。シールドヒット・投げ・
  // パンメルはこの経路を通らないため数えない (UI のコンボ表示は直接攻撃のみ)。
  if (attacker.id !== victim.id) {
    if (attacker.comboVictimId === victim.id && victimHitstunBefore > 0) {
      attacker.comboHits += 1;
      attacker.comboDamage += dealtDmg;
    } else {
      attacker.comboHits = 1;
      attacker.comboDamage = dealtDmg;
      attacker.comboVictimId = victim.id;
    }
    attacker.comboLastHitT = state.fightTime;
  }
  addKoGauge(attacker, victim, dealtDmg, !!o.isItem);
  addRebelGauge(attacker, victim, dealtDmg, !!o.isItem, state.fighters.length);
  // N-FS-ROUTES: FSメーターの蓄積は addFsMeterGain に集約 (投げ・パンメル・
  // コマンド投げ・投げ多段も同じ関数で溜める。飛び道具は applyHit 経由のため
  // ここで溜まる)。反動ダメージ (isItem) は溜まらない。
  if (!o.isItem) addFsMeterGain(state, attacker, victim, dealtDmg);
  // カズヤの怒り (本家 §14-9): 怒り中に受けたダメージは怒りの終了条件に加算する。
  if (victim.charId === "kazuya" && victim.rage) victim.rageTaken += dealtDmg;
  // サムスのチャージショット (NEW_CHARS N10): チャージ中に被弾すると
  // 溜めたチャージはすべて失われる。ためていない保持中のチャージは残る
  // (仕様書 §2.1)。マルスのシールドブレイカーはためが止まるだけで量は残る。
  if (victim.samusCharging) {
    victim.samusCharging = false;
    victim.samusCharge = 0;
  }
  // リンクの弓矢のため (C-L3): 被弾でため量が消える (サムスのチャージショットと同型)。
  if (victim.linkBowCharging) {
    victim.linkBowCharging = false;
    victim.linkBowCharge = 0;
  }
  // マリオの F.L.U.D.D. (C-MA1): ため中に被弾すると溜めたチャージはすべて失われる
  // (サムスのチャージショットと同型)。
  if (victim.fluddCharging) {
    victim.fluddCharging = false;
    victim.fluddCharge = 0;
  }
  if (victim.shieldBreakerCharging) victim.shieldBreakerCharging = false;
  // クロムのフレアブレード: ため中に被弾するとためは失われる (本家。ためは蓄積しない)。
  if (victim.chromFlareCharging) { victim.chromFlareCharging = false; victim.chromFlareChargeF = 0; victim.chromFlarePreChargeT = 0; victim.chromFlareTurnT = 0; victim.chromFlareTurnCd = 0; }
  // リトル・マックのストレートラッシュ: ため中に被弾するとためは失われる (クロムと同型)。
  if (victim.macLungeCharging) { victim.macLungeCharging = false; victim.macLungeChargeF = 0; victim.macLungeFireAtMin = false; }
  if (victim.skullCharging) { victim.skullCharging = false; victim.skullCharge = 0; }
  // 怒り (本家と同じ): 蓄積 35% から発生し、150% で最大 1.1 倍 (1 + (p-35)/115×0.1)。
  // ノックバックにのみ乗算。S-RG1: 旧式は 50% 開始だった (誤り)。
  const rage = 1 + Math.min(0.1, Math.max(0, (attacker.damage - 35) / 115) * 0.1);
  // しゃがみキャンセル (S-CC1): しゃがみ中に被弾するとふっとび 0.85 倍 (本家と同じ)。
  // ヒットラグ 0.67 倍は hitlagSeconds の crouch 引数で既に処理されている。
  // KB 入力は倍率なしの加算後% (1v1 倍率: 撃墜%は変わらない)。
  // S-NEW12: スタミナ制 (体力制) ではヒット後%を 20% として扱う (本家 Stamina)。
  const kbDamage = state.staminaHp > 0 ? 20 : Math.min(999, damageBefore + dmg);
  // KB には陳腐化の 30% しか乗らない (S-D9)。ダメージ倍率 (staleMult) ではなく
  // KB 倍率 (staleKb = 0.7 + 0.3×s) を使う。新鮮な初撃は KB 1.015 倍。
  // F3 修正 (本家: 陳腐化は KB 式の d 項 = (p/10 + p・d/20) 項のみに掛かる。
  // baseKb 項は BKB/KBG 由来で陳腐化の影響を受けない。従来は KB 全体に
  // staleKb を掛けており、フル陳腐化のマリオ横強 @100% で本家 107.5 に対し
  // 94.5 まで落ちていた。修正後は (361 + 107x2.38x0.816) = 568.8 -> KB 105.3)。
  // Set Weight (NEW17): 体重係数を無視する (クロム空N 1段目)。固定ふっとびも同じ。
  const ws = o.setWeight ? 1 : weightScale;
  let kb = (o.baseKb + kbDamage * o.growthKb * staleKb) * ws * rage * (o.crouch ? 0.85 : 1);
  // 固定ふっとび (S-RF1。本家: レイジ・陳腐化・しゃがみ軽減・蓄積%は乗らない。
  // 体重係数だけが掛かる。Dragdown の値は本家 KB 単位のため ×5.4 でエンジン換算)。
  if (o.fixedKb != null) {
    kb = o.fixedKb * 5.4 * ws;
  }
  // S-2211-02: ふっとび率 (本家 Launch rate)。全ふっとびに掛ける。
  // 固定ふっとび (set KB) には掛けない (Ultimate。本家: Smash 4 までは掛かった)。
  // ここで掛けるとヒットストゥン・タンブル判定・タフガイ閾値も同じ KB で決まる。
  if (o.fixedKb == null) kb *= state.launchRate;
  // R-1906-NEW4: アンダードッグブーストのふっとび分 (固定ふっとびには掛けない)。
  if (o.fixedKb == null) kb *= underdogKbMult;
  // ダメージだけ受け、ふっとび・ヒットストゥン・タンブルなし (N4/N7)。
  // ヒットラグとヒットイベントだけ出す。
  const absorbHit = () => {
    const hitlag = hitlagSeconds(dmg, !!o.electric, false, o.hitlagMult ?? 1, !!o.crouch, state.fighters.length);
    victim.hitlag = Math.max(victim.hitlag, hitlag);
    // デビルフィスト (S-M10): 攻撃側だけヒットラグを受けない。
    attacker.hitlag = Math.max(attacker.hitlag, o.noAttackerHitlag ? 0 : hitlag);
    if (hitlag > 0) {
      victim.hitShake = Math.max(victim.hitShake, Math.min(1.5, 0.75 + dmg * 0.02));
      attacker.hitShake = Math.max(attacker.hitShake, 0.35);
    }
    state.hitEvents.push({
      attacker: attacker.id, victim: victim.id, damage: Math.round(dealtDmg), x: o.x, y: o.y,
      kb: 0, heavy: o.heavy, electric: !!o.electric,
    effect: o.effect,
    });
  };
  // タマゴ化された相手 (NEW_CHARS N7): ふっとび・ヒットストゥン・タンブルなし。
  // 被弾でタマゴの残り時間が (dmg×2)/60 秒短くなる。
  if (victim.swallowed?.egg) {
    if (victim.swallowed.eggT != null) {
      victim.swallowed.eggT = Math.max(0, victim.swallowed.eggT - (dealtDmg * 2) / 60);
    }
    absorbHit();
    return;
  }
  // ヨッシーの二段ジャンプアーマー (NEW_CHARS N4): 減算式プール 120 Smash KB
  // (= 648 engine KB)。被弾ごとに kb を引く。残り 0 以下なら全くひるまない。
  // 枠を超えた分だけふっとぶ (ただし最低 60 Smash KB ≒ 324 engine KB)。
  // 仕様書には「最低 60F のヒットスタン」とも書かれており食い違うため、
  // ここでは「最低 60KB 相当のふっとび」を採用した。近似値（未確認）。
  if (victim.djArmorT > 0 && victim.djArmor > 0) {
    victim.djArmor -= kb;
    if (victim.djArmor >= 0) {
      absorbHit();
      return;
    }
    kb = Math.max(-victim.djArmor, 324);
    victim.djArmor = 0;
    victim.djArmorT = 0;
  }
  // クッパのタフガイ・パッシブ (C-B1。本家: 常時発動のノックバック基準アーマー
  // 19KB。19KB 以下のふっとびではひるまない。技中のダメージ基準アーマーとは
  // 別物で、技中は二重になる (技中アーマーの判定は上で済んでいる)。
  // つかみは applyHit を通らないため防げない。しゃがみ中は kb に 0.85倍が
  // 既に掛かっているため実質の閾値が上がる (本家通り)。19×5.4≒103 engine KB)。
  // ダメージは上ですでに入っているため、ここではヒットイベントだけ出して返す。
  if (victim.charId === "bowser" && kb <= 19 * 5.4) {
    state.hitEvents.push({
      attacker: attacker.id, victim: victim.id, damage: Math.round(dealtDmg), x: o.x, y: o.y,
      kb: 0, heavy: false, electric: !!o.electric,
    effect: o.effect,
    });
    return;
  }
  // カズヤのタフボディ (K-NEW-1。本家: 常時発動のノックバック基準アーマー
  // 14KB。14KB 以下のふっとびではひるまない。クッパのタフガイと同じ仕組みで、
  // 閾値だけ 19→14。投げは applyHit を通らないため防げない。しゃがみ中は kb に
  // 0.85倍が既に掛かっているため実質の閾値が上がる (本家通り)。14×5.4≒76 engine KB)。
  // ダメージは上ですでに入っているため、ここではヒットイベントだけ出して返す。
  if (victim.charId === "kazuya" && kb <= 14 * 5.4) {
    state.hitEvents.push({
      attacker: attacker.id, victim: victim.id, damage: Math.round(dealtDmg), x: o.x, y: o.y,
      kb: 0, heavy: false, electric: !!o.electric,
    effect: o.effect,
    });
    return;
  }
  // DK 担ぎアーマー (DK-C1。本家: 担ぎ中は 1-15F 無敵の後、80KB までの KB
  // アーマー。投げ中はアーマーなし。タフガイと同じポスト KB 判定で、ダメージは
  // 入ったまま吹っ飛び・ヒットストゥン・ヒットラグだけ防ぐ。投げモーション中
  // (throwAnim) は除外する。担ぎ移行中は cargo が false のため対象外)。
  // DK-NEW-13: 担ぎ投げ中 (非移行の cargo throwAnim) は 16 単位までの KB
  // アーマー (本家: 担ぎ投げ開始時の 16 単位アーマー。同じ判定式を流用)。
  const dkCargoThrowArmor = victim.charId === "donkeyKong" && !!victim.throwAnim && victim.throwAnim.cargo && !victim.throwAnim.transition && kb <= 16 * 5.4;
  if ((victim.charId === "donkeyKong" && victim.cargo && !victim.throwAnim && kb <= 80 * 5.4) || dkCargoThrowArmor) {
    state.hitEvents.push({
      attacker: attacker.id, victim: victim.id, damage: Math.round(dealtDmg), x: o.x, y: o.y,
      kb: 0, heavy: false, electric: !!o.electric,
    effect: o.effect,
    });
    return;
  }
  // 水平ふっとびの記録 (196Y。下の地上滑走判定で使う。桜井角度 361° は低 KB で
  // 0° に解決されるため、ここで解決後の角度を見る)。既定は false (メテオ・
  // 既定ふっとび・セミスパイクは浮かせる従来通り)。
  let flatGroundLaunch = false;
  if (o.spike) {
    if (victim.grounded) {
      // メテオの地上バウンド (本家 §2): 地上の相手は真下へは吹っ飛ばず、
      // その場で上へ跳ね返る。メテオ叩きつけにはならない。
      // §4: 地上に立っている相手へのメテオは受け身不可 (SmashWiki)。
      // バウンド後の着地も受け身できないよう groundMeteor を立てる。
      victim.vx = o.dir * kb * 0.15 * LAUNCH_SPEED_SCALE;
      victim.vy = -Math.max(199, kb * 0.45 * LAUNCH_SPEED_SCALE);
      victim.meteorSlam = false;
      victim.groundMeteor = true;
    } else {
      // メテオ: 横への吹っ飛びは小さく、真下へ強く叩き落とす (本家の下空中攻撃と同じ)。
      // 地面への叩きつけは受け身できない (本家 §5)。
      if (o.meteorAngleDeg != null) {
        // P10: 角度指定のあるメテオ (カズヤ下スマ 277°) は指定角度で飛ばす。
        // 速度の大きさは既定式と同じ (hypot) にして KB 式への影響をなくす。
        const mRad = (o.meteorAngleDeg * Math.PI) / 180;
        const mSpeed = Math.hypot(kb * 0.25 * LAUNCH_SPEED_SCALE, Math.max(630, kb * 0.9 * LAUNCH_SPEED_SCALE));
        victim.vx = o.dir * mSpeed * Math.cos(mRad);
        victim.vy = Math.max(0, -mSpeed * Math.sin(mRad));
      } else {
        victim.vx = o.dir * kb * 0.25 * LAUNCH_SPEED_SCALE;
        victim.vy = Math.max(630, kb * 0.9 * LAUNCH_SPEED_SCALE);
      }
      victim.meteorSlam = true;
      victim.groundMeteor = false;
    }
  } else {
    // 吹っ飛び速度は本家換算 (F9): 初速 = KB × 0.03 u/F = KB実 × 9.675 px/s。
    // 横 0.9・縦 0.6 の比は既定 33.7° を保ち、LAUNCH_SPEED_SCALE (1.656) で
    // 本家速度に上げる。旧式は 0.60 倍だったため、中央横スマが 200% でも
    // 撃墜しない等の不具合があった。vyMult は撤廃 (上方向の撃墜力は角度
    // (angleDeg) で表現する。旧バルーン時代の二重ブーストの残骸)。
    // DI はここでは掛けない (本家 §9: ヒットストップの最終フレームのスティックで
    // 決まるため、ヒットラグ明けに applyDi で回す)。旧仕様の即時 DI
    // (diX×150 / 上+120 / 下-80) は削除した。メテオ (spike) は別経路のため影響なし。
    if (o.angleDeg != null) {
      // 吹っ飛び角度の上書き (C-M10/C-M11)。361° は桜井角度 (本家 SmashWiki):
      // 地上の相手は KB<60 → 0°、60-88 → 0°→38° へ線形 (38×(KB-60)/28)、
      // KB≧88 → 38°。空中の相手は 38°。旧は地上常に 0°・空中常に 35° で、
      // KB 依存のランプがなかったため、横強が 0° のまま滑走して撃墜が遅れた
      // (マリオ横強の中央撃墜 ~240% の主因。摩擦は本家にもあるため触らない)。
      // kbReal はエンジン KB を本家 KB に戻した値 (÷5.4)。
      let ang = o.angleDeg;
      if (ang === 361) {
        const kbReal = kb / 5.4;
        if (victim.grounded) {
          ang = kbReal < 60 ? 0 : kbReal >= 88 ? 38 : (38 * (kbReal - 60)) / 28;
        } else {
          ang = 38;
        }
      }
      // 角度 0° の技は KB≧120 で 32° になる (本家 桜井角度の規則)。
      if (ang === 0 && kb / 5.4 >= 120) ang = 32;
      // 水平ふっとびの記録 (196Y。下の地上滑走判定で使う)。
      flatGroundLaunch = ang === 0;
      const rad = (ang * Math.PI) / 180;
      const vx0 = kb * 0.9 * LAUNCH_SPEED_SCALE;
      const vy0 = Math.max(100, kb * 0.6 * LAUNCH_SPEED_SCALE);
      const speed = Math.hypot(vx0, vy0);
      victim.vx = o.dir * speed * Math.cos(rad);
      victim.vy = -speed * Math.sin(rad) - o.lift * 0.5 * LAUNCH_SPEED_SCALE;
    } else if (o.semiSpike) {
      // セミスパイク (NEW_CHARS N1): 15° の低い角度で飛ぶ。初速は本家通り
      // KB×0.03 u/F (KB_TO_SPEED×kb)。旧式は vx=0.9・vy=0.24 (速さ 0.93×kb)
      // で、実速の 0.86 倍しかなかった。lift は 0.25 倍 (弱め)。
      const speed = kb * KB_TO_SPEED;
      victim.vx = o.dir * speed * Math.cos((15 * Math.PI) / 180);
      victim.vy = -Math.max(50, speed * Math.sin((15 * Math.PI) / 180)) - o.lift * 0.25 * LAUNCH_SPEED_SCALE;
    } else {
      // 角度指定なし (既定の斜め打ち上げ 33.7°。lift は 0.5 倍)。
      victim.vx = o.dir * kb * 0.9 * LAUNCH_SPEED_SCALE;
      victim.vy = -Math.max(100, kb * 0.6 * LAUNCH_SPEED_SCALE) - o.lift * 0.5 * LAUNCH_SPEED_SCALE;
    }
  }
  if (!o.spike) { victim.meteorSlam = false; victim.groundMeteor = false; }
  // C-NEW-5: angleDeg が設定されている段は carry の上書きをせず、角度を反映させる。
  // ただし 366°/367° (オートリンク) は carry そのものが本家の挙動のため、carry を維持する
  // (U-P0 クロム: 多段 366° の carry が外れていたため運びが途切れていた)。
  // (エンジン内コメント「オートリンク 367° 相当」通り。フォックス空前の H1-H4・
  // リンク回転斬りの 367° 段は運びのまま)。具体的な角度 (83°/69°/145°/361° 等) の
  // 段だけ carry を外し、上の角度分岐で計算した速度を残す。
  if (o.carry && (o.angleDeg == null || o.angleDeg === 366 || o.angleDeg === 367)) {
    // 運び (本家 B-1: マリオのスーパージャンプパンチ)。多段ヒットの小ダメージは
    // ふっとびを完全固定にし、相手の蓄積%によらず同じように上に運ぶ。
    // 弱い%依存だけ残す (高%ほどほんの少しだけ速く上がる) が、相手が攻撃者より
    // 速く上がることはない (0.95〜1.00 倍) ため判定からすっぽ抜けない。
    // 横は攻撃者の中心へ吸着させ、縦は攻撃者の上昇速度に合わせる。
    const pct = 0.95 + Math.min(0.05, victim.damage * 0.00025);
    const acx = attacker.x + attacker.w / 2;
    const vcx = victim.x + victim.w / 2;
    // U-P1-8 (DK 地上スピン): 攻撃者が前進する多段 (DK 380px/s) では、中心への
    // 吸着バネ (±140) だけでは被害者が置いていかれ〆に届かない。攻撃者の横速度
    // も載せて一緒に運ぶ (静止した攻撃者では vx=0 のため従来通り)。合計は ±600 で
    // 抑える (高速ダッシュ技での暴走防止)。
    victim.vx = Math.max(-600, Math.min(600, attacker.vx + Math.max(-140, Math.min(140, (acx - vcx) * 4))));
    victim.vy = attacker.vy * pct;
    // U-P1-12 (クロム上昇多段): 運び浮遊タイマーを 0.6 秒に更新する。段間で
    // 重力が運び速度を殺さないよう、物理側でこの間だけ重力を相殺する。
    // 最長の段間 (クロム F10→F39 = 29F = 0.48s) を上回る 36F 分。
    victim.carryFloatT = 0.6;
    // U-P1-12: 運びの速度同期元を記録する。物理側で毎ティック攻撃者の速度に
    // 合わせる (上昇→落下の切り替わりにも追従)。攻撃者の技が変わる・終わる・
    // 非運びヒット・着地で解除される。
    victim.carryById = attacker.id;
    victim.carryByKind = attacker.attack ? attacker.attack.kind : null;
  } else {
    // 運びでないヒット (打ち上げ・メテオ等) は運び浮遊を解除する。
    victim.carryFloatT = 0;
    victim.carryById = null;
    victim.carryByKind = null;
  }
  // C-N6: 被弾前の接地を覚える。後で :5633 が grounded=false にし、:5566 が
  // tumble=true にするため、転倒判定で被弾後の grounded/tumble を使うと死ぬ。
  const wasGroundedForTrip = victim.grounded;
  // タンブル (本家 §1): KB > 80 でタンブル。DrakRoar パラメータ:
  // damage_level3 = 最小ヒットストゥン 32F = KB 80。従来の launchSpeed > 380
  // (速度 380px/s) は KB ~65 (横・斜め) / ~38-54 (上技) でもタンブルさせ、
  // 本家ではタンブルしない弱い横強・上強で誤タンブルしていた (F1)。
  // 速度は KB から vx=0.9xKB・vy=0.6xKB で作られるため、速度閾値は角度で
  // ばらつく。KB 自体で判定するのが本家通り。UI のタンブル描画は速度判定の
  // まま (UI ファイルは本ラウンドの対象外のため、表示のみの差異として残す)。
  // 床バウンド判定用に、タンブル開始時の vy (下方向の打ち出し速度) を記録する。
  const launchSpeed = Math.hypot(victim.vx, victim.vy);
  // S-D1b・T-1: タンブル開始時のふっとばし速度を記録する。ヒットストゥン
  // キャンセルと受け身不能の判定は、この速度が減衰した現在値 (launchSpeedNow) で行う。
  // S-0306-NEW11: タンブル開始時のふっとばし角度を記録する (0〜360°。90 = 真上)。
  // 70〜110°のふっとばしではヒットストゥン中の落下速度が 1.8 に均一化される
  // (launchAngleDeg。物理側で読む)。固定ふっとびの技はこの分岐に入らないため
  // 角度は立たず、均一化の対象外になる (本家通り)。
  if (o.carry) { victim.tumble = false; victim.tumbleT = 0; victim.launchVy = 0; victim.launchSpeed = 0; victim.launchAngleDeg = 0; victim.untechable = false; }
  else if (kb / 5.4 > 80) {
    victim.tumble = true; victim.tumbleT = 0; victim.launchVy = victim.vy; victim.launchSpeed = launchSpeed; victim.untechable = launchSpeed >= TECH_SPEED_LIMIT;
    const launchAngle = Math.atan2(-victim.vy, victim.vx) * 180 / Math.PI;
    victim.launchAngleDeg = ((launchAngle % 360) + 360) % 360;
  }
  else { victim.tumble = false; victim.tumbleT = 0; victim.launchVy = 0; victim.launchSpeed = 0; victim.launchAngleDeg = 0; victim.untechable = false; }
  // リトル・マック KOゲージ (本家): MAX から 240F の猶予を過ぎてからタンブル
  // (KB 80 超) させられるとゲージ消失。猶予中 (koGaugeMaxT < 240) は残る。
  // フットスツールは tumble が立たないため対象外 (本家と同じ)。
  if (victim.tumble && victim.charId === "littlemac" && victim.koGauge >= 100 && victim.koGaugeMaxT >= 240) {
    victim.koGauge = 0; victim.koGaugeMaxT = 0;
  }
  // 埋めからの吹っ飛び出し (本家): KB 90 以上のヒットで埋めが解けてそのまま
  // 吹っ飛ぶ。KB 90 未満のヒットは KB が蓄積され (storedKb)、抜けた瞬間に
  // 適用される。蓄積は最後のヒットで上書きされる。発射はせず埋まったまま。
  if (victim.buried > 0) {
    const kbReal = kb / 5.4;
    if (kbReal >= 90) {
      victim.buried = 0;
      victim.storedKb = null;
    } else {
      victim.storedKb = {
        vx: victim.vx, vy: victim.vy,
        hitstun: Math.max(4 / 60, hitstunSeconds(kb, o.fixedKb != null) + (o.hitstunMod ?? 0) / 60),
        tumble: victim.tumble, launchVy: victim.launchVy,
      };
      victim.vx = 0;
      victim.vy = 0;
      victim.tumble = false;
      victim.tumbleT = 0;
      victim.launchVy = 0;
    }
  }
  // ジャブ・ロック (本家 §5 / T-7。SmashWiki「Lock」/
  // User:DrakRoar「SSB4 and SSBU parameters」): ダウン中の相手に、ふっとばしが
  // 弱く水平に近い (35° 以内) ヒットが当たると、その場でロックされ寝たままに
  // なる (吹っ飛ばされず、ダウン解除しない)。ロックの持続は弱ロック 12F
  // (KB 7〜15 未満) / 標準ロック 38F (KB 15 以上)。KB 7 未満はロックせず
  // 普通に立ち上がる (通常ヒット扱い)。2 回ロックされると次は浮く
  // (Ultimate のロック上限は 2 回。旧 3 回は誤り)。運びヒットはロックしない。
  // KB は本家単位 (エンジン kb ÷ 5.4) で判定する。角度はワザの角度で判定する
  // (エンジンの既定ふっとばしは弧を付けるため vy に -60 の床があり、速度
  // ベクトルでは弱いヒットほど角度が急に見えるため)。
  const wasDowned = victim.downed > 0;
  const kbReal = kb / 5.4;
  let lockAngleDeg: number;
  if (o.angleDeg != null) lockAngleDeg = o.angleDeg === 361 ? (victim.grounded ? 0 : 35) : o.angleDeg;
  else if (o.semiSpike) lockAngleDeg = 15;
  else if (o.spike) lockAngleDeg = 270;
  else lockAngleDeg = 0;
  const lockFlat = lockAngleDeg <= 35 || lockAngleDeg >= 325 || (lockAngleDeg >= 145 && lockAngleDeg <= 215);
  const jabLock = wasDowned && !victim.tumble && !o.carry && lockFlat && kbReal >= 7 && (victim.jabLocks ?? 0) < 2;
  if (jabLock) {
    victim.jabLocks = (victim.jabLocks ?? 0) + 1;
    // ジャブ・ロックでダウンをリセットする。時間はキャラ別 (S-DW1)。
    victim.downed = (getCharacter(victim.charId).downTimeF ?? 220) / 60;
    // ロック中は起き上がりオプションを選べない (弱 12F / 標準 38F)。
    victim.downedLockT = (kbReal >= 15 ? 38 : 12) / 60;
    victim.vx = 0;
    victim.vy = 0;
    victim.grounded = true;
    victim.groundPlatform = -1;
  } else if (victim.grounded && flatGroundLaunch && !victim.tumble && !wasDowned) {
    // 水平ふっとびの地上滑走 (本家。196Y): 桜井角度 361° (低 KB で 0°) や
    // 0° の技が地上の相手に当たっても、相手は浮かずにその場で滑る (本家では
    // 地上ヒットストゥンのまま滑走する)。旧は被弾で無条件に grounded=false に
    // し、約 8F 空中に浮いて空気抵抗 (380) で滑ったため、弱1・弱2 で ~38px も
    // 滑り弱3 が届かなかった。地上摩擦 (2400) なら ~11px/段で弱3 が繋がる。
    // vy の lift 由来の小さな上向き成分は消す (地上滑走のため)。
    // タンブルする強さ (KB > 80) や 38° へのランプ時はここに来ない。
    // ダウン中の相手は対象外 (ジャブ・ロックの上限 2 回を超えた 3 回目は
    // 打ち上げが正しい。滑走が発火するとダウン解除だけで浮かず §46I が壊れる)。
    victim.vy = 0;
    victim.downed = 0;
    victim.jabLocks = 0;
    victim.crumple = 0;
  } else {
    victim.grounded = false;
    victim.groundPlatform = -1;
    // 吹っ飛ばされたらダウン・起き上がり攻撃は解除される。
    victim.downed = 0;
    victim.jabLocks = 0;
    // クランプルも解除される (本家: クランプル中の相手への通常ヒットは吹っ飛ばす)。
    victim.crumple = 0;
  }
  victim.getupAttackT = 0;
  victim.fastFall = false;
  // ヒットストゥン (本家式: 0.4 × KB − 1F)。被弾で崖つかみ回数もリセット (本家と同じ)。
  // ジャブ・ロック中はヒットストゥンを付けない (寝たまま起き上がりを選べる)。
  // 技別補正 (S-HM1): hitstunMod (フレーム) を加算し、[4F, 90F] にクランプする。
  // 埋まったまま (KB 蓄積) の場合はヒットストゥンなし (抜けた瞬間に蓄積 KB と共に適用)。
  // KB 90 以上で埋めが解けた場合は buried が 0 になっているため通常通り。
  victim.hitstun = victim.buried > 0 ? 0 : jabLock ? 0 : Math.max(4 / 60, hitstunSeconds(kb, o.fixedKb != null) + (o.hitstunMod ?? 0) / 60);
  victim.ledgeGrabs = 0;
  victim.ledgeRegrabs = 0;
  victim.ledgeGrabbed = false;
  // S-NEW16: 崖ぶら下がり中の被弾で崖から落とす。ここに来るのは無敵チェックを
  // 通ったヒットのみ (無敵中は入口で弾かれる)。アーマーで吸収されたヒットや
  // のけぞり無しの弱いヒット (flinchless) はここまで来ないため崖に残る。
  // 崖つかみ不可 30F は下の L-2 で付く (既存)。
  if (victim.ledge) {
    victim.ledge = null;
    victim.ledgeInvulnDelayT = 0;
    victim.ledgeInvulnAmt = 0;
    victim.ledgeAnimT = 0;
  }
  // 被弾後の崖つかみ不可 (仕様編 S-B1: SmashWiki「Edge」。被弾すると 55F の間、
  // 崖をつかめない。崖上がり等の 0.6 秒より長いため Math.max で上書きする)。
  victim.ledgeCooldown = Math.max(victim.ledgeCooldown, 30 / 60); // L-2: 被弾後の崖つかみ不可は 30F (本家 damage_cliff_no_catch_frame。旧 55F はスマブラ4の値)
  victim.pendingAerial = null;
  victim.jumpSquat = 0;
  victim.grabStartup = 0;
  if (!o.noInterrupt) {
    victim.attack = null;
    // 被弾で上B後の行動不能も解除される (本家と同じ。ヒットストゥン後は
    // 行動できるが、上Bは消費済みのまま)。
    victim.helpless = false;
    victim.smashCharge = null;
    victim.punchCharging = false;
    victim.hammerCharging = false;
    victim.hammerCharge = 0;
    victim.hammerRecoilT = 0;
    // ためパンチのためは被弾で完全消失 (本家。旧: ため量が残り再開できた)。
    victim.punchCharge = 0;
    // コマンドつかみ (本家 §14-4): 掴み手が吹っ飛ばされたら相手を解放する。
    if (victim.commandGrab) releaseCommandGrab(state, victim);
    // 通常つかみ・担ぎ (本家 §14-4 / P1): 担ぎ手 (DK) が吹っ飛ばされたら
    // 相手を落とす。grabbing を消すと次ティックのつかまれブロックが
    // grabbedBy を消して解放する (その場に残る)。cargo /
    // throwAnim も消す (投げモーション中の被弾は投げを中断する)。
    // 担ぎ中の KB アーマー (80KB まで) で吸収されたヒットはここに来ない (DK-C1)。
    // 本家「Grab release」: 掴み手がふっとびに入ると掴まれている相手は追加で 4% 受ける (DK-C2)。
    if (victim.grabbing != null) {
      const held = state.fighters.find((o) => o.id === victim.grabbing);
      if (held) {
        const relDmg = 4 * v1DamageMult(state);
        held.damage = Math.min(999, held.damage + relDmg);
        held.taken += relDmg;
      }
      victim.grabbing = null;
      victim.cargo = false;
      victim.throwAnim = null;
    }
  }
  // S-DJ1: 被弾で二段ジャンプは回復しない (本家 SmashWiki「double jump」)。
  // 旧 victim.jumpsLeft = max(…, 1) は誤りのため削除。二段ジャンプの回復は
  // 着地・崖つかみ・つかまれること・リスポーンのみ。
  // S-AD1: 被弾で空中回避が回復する (本家 SmashWiki「Air dodge」:
  // 着地・被弾・崖つかみのいずれかで回復)。
  victim.airDodgeUsed = false;
  // 上Bの被弾回復 (本家 SmashWiki「Up special」: 上B使用後 (特殊落下) に
  // 攻撃を受けると上Bがまた出せる。S-AD1 (空中回避の被弾回復) と同じ系統。
  // 二段ジャンプは被弾で回復しない (S-DJ1) ため、ここでは上Bだけ回復する。
  // upBUsed は空中で上Bを使ったときだけ立つため、地上での被弾では無害。
  victim.upBUsed = false;
  // C-N6: つまずき (本家 Tripping): 地上の相手に転倒率のある技が当たり、
  // ふっとばしがタンブルにならず、角度が垂直 (70〜110°) でなければ確率で転倒する。
  // 転倒するとふっとびは消え、相手はその場に倒れる (180F で自動起き上がり)。
  // サムス下強 (75°・40%) は角度のため本家でも転倒しない。マルス下強 (30°・35%) は
  // 斜面でのみ転倒する (本家 trivia) が、エンジンに斜面がないため地上で転倒させる。
  // C-N6 / S-NEW19: 転倒 (本家 Tripping)。
  // 技固有の転倒率がある技はその確率で転倒する。固有率がない技でも、KB 55 以上の
  // 攻撃が地上の相手に当たり、ふっとばしがタンブルにならず、相手を地面から
  // 浮かせなければ 2〜12% (平均 7%、一様分布) で転倒する (データマイン
  // slip_damage_reaction 55 / slip_damage_rate_min 2% / slip_damage_rate_max 12%)。
  // 汎用転倒の後 60F は再転倒しない (slip_damage_disable_frame 60F。
  // 技固有の転倒率には適用されない)。転倒するとふっとびは消え、相手はその場に
  // 倒れる (180F で自動起き上がり)。サムス下強 (75°・40%) は角度のため本家でも
  // 転倒しない。マルス下強 (30°・35%) は斜面でのみ転倒する (本家 trivia) が、
  // エンジンに斜面がないため地上で転倒させる。
  if (wasGroundedForTrip && victim.downed <= 0 && (victim.tripT ?? 0) <= 0 && victim.buryEscapeT <= 0 && (victim.tripDisableT ?? 0) <= 0) {
    const ang = o.angleDeg ?? 361;
    const effAng = ang === 361 ? 0 : ang;
    if (effAng < 70 || effAng > 110) {
      // 汎用転倒は「相手を地面から浮かせない」ことが条件 (本家)。ふっとばしの
      // 縦成分が上向き (vy < 0) なら浮くため対象外。技固有の転倒率はこの条件を
      // 受けない (従来通り。マルス下強 30° などは角度で転倒する)。
      const shallowSlip = effAng <= 38 || effAng >= 322 || (effAng >= 142 && effAng <= 218);
      const genericRate = (o.tripChance ?? 0) > 0 ? 0 : (!victim.tumble && kb / 5.4 >= 55 && shallowSlip ? 0.02 + Math.random() * 0.10 : 0);
      const rate = (o.tripChance ?? 0) > 0 ? (o.tripChance ?? 0) : genericRate;
      if (rate > 0 && Math.random() < rate) {
        victim.vx = 0; victim.vy = 0; victim.hitstun = 0; victim.tumble = false; victim.tumbleT = 0;
        victim.attack = null;
        // 転倒は地上の状態: :5633 で切られた grounded を戻す (ジャブ・ロックと同じ慣習)。
        victim.grounded = true;
        victim.groundPlatform = -1;
        victim.tripT = 180 / 60;
        victim.tripLockT = 25 / 60;
        // 汎用転倒のときだけ再転倒防止を付ける (本家: 技固有の転倒率には適用されない)。
        if ((o.tripChance ?? 0) <= 0) victim.tripDisableT = 60 / 60;
      }
    }
  }
  // S-NEW18: のけぞり (本家 Reeling / データマイン fly_roll_*)。
  // ふっとび後の%が 100% 以上で、タンブルするふっとばしを受けると 30% で発生。
  // 後ろからのふっとびでは発生しない (back_damage_fly_roll_rate 0%)。
  // 演出 (回転しながら吹っ飛ぶ) が主で、地上での受け身は通常通り可能。
  // 転倒した場合はタンブルが消えているため発生しない。% 制のみ (スタミナ制に
  // % の概念はないため対象外)。後ろ判定は攻撃方向 (o.dir) と被害者の向きで見る。
  const fromBehind = o.dir === victim.facing;
  victim.reeling = state.staminaHp <= 0 && victim.damage >= 100 && victim.tumble && !fromBehind && Math.random() < 0.30;
  victim.lastHitBy = attacker.id;
  victim.flashing = 0.1;
  // ヒットラグ (本家式)。攻撃側と被弾側で同じフレーム数だけ凍結する。
  // 電気属性は 1.5 倍 (hitlagSeconds 内で計算済み。本家 B-2)。
  // カービィのストーンは上限の後に ×1.2 (最大 36F。本家 §1)。
  let hitlag = hitlagSeconds(dmg, !!o.electric, false, o.hitlagMult ?? 1, !!o.crouch, state.fighters.length);
  if (o.staleKind === "downB" && attacker.charId === "kirby") hitlag = Math.min(36 / 60, hitlag * 1.2);
  victim.hitlag = Math.max(victim.hitlag, hitlag);
  // デビルフィスト (S-M10): 攻撃側だけヒットラグを受けない (被弾側は通常通り)。
  attacker.hitlag = Math.max(attacker.hitlag, o.noAttackerHitlag ? 0 : hitlag);
  // DI / SDI の予約 (本家 §9): タンブルする吹っ飛ばしのみ、ヒットストップの
  // 最終フレームで DI を読む。運び・弱いふっとばし・ヒットラグ 0 の技には効かない。
  victim.diPending = victim.tumble && hitlag > 0;
  victim.sdiTick = 0;
  victim.sdiDir = -1;
  victim.sdiReadyAt = 0;
  // EWGF (本家 §14-9): このヒットストップでは SDI できない。
  victim.sdiBlocked = !!o.noSdi;
  // ASDI の予約 (S-ASDI): 電気属性の技 (effect が electric の場合も含む) で
  // ヒットラグがあるとき、ヒットラグ明けに自動シフトが待つ。麻痺・クランプル・
  // オートシフト効果のフラグは xcord には無いため、現状は電気のみが対象。
  // EWGF は電気だが sdiBlocked (noSdi) なので applyAsdi 側で弾かれる。
  victim.asdiPending = hitlag > 0 && (!!o.electric || o.effect === "electric");
  // SDI 逓増 (S-SDI2): ヒットラグのある被弾で連続ヒット数を 1 増やす。
  if (hitlag > 0) victim.sdiHitCount++;
  // 天井 SDI (S-SDI3): 新しい被弾で 1 回分を回復する (1 回の衝突につき 1 回)。
  victim.ceilingSdiUsed = false;
  // バルーンふっとばし (本家 §9): ヒットストゥン 30F 以上のふっとばしは初速が上がり、
  // ヒットストゥンに比例した時間だけ急減速する (速く飛んで急に止まる)。
  // F8 修正: 速度倍率は DrakRoar パラメータの実式 boost = 1 + 5*(hitstunF-30)/50
  // (hitstunF は圧縮後の実ヒットストゥン F 数、最小 1、最大 6 =
  // damage_fly_speed_up_max_mag)。32F で 1.2 倍、40F で 2 倍、60F で 4 倍、
  // 80F で上限 6 倍。従来の 1 + min(0.6, (rawFrames-32)x0.01) (上限 1.6 倍) は
  // 本家 6 倍に遠く及ばず、撃墜までの時間が長すぎた。運びには適用しない。
  // 固定ふっとびにはバルーンは掛からない (本家: set KB は従来の物理のまま)。
  // 減速は physics 側で boost² 倍にするため、飛ぶ距離はほぼ同じで撃墜%が変わらない。
  // S-2203: 発動ゲートは hsF >= 30 (本家 damage_fly_speed_up_reaction_frame_min = 30)。
  // 旧 rawFrames > 32 ではヒットストゥン 31F の 1.1 倍・32F の 1.2 倍が拾えて
  // いなかった (30F は式上 1.0 倍で実害なし)。hsF は圧縮後の実ヒットストゥンで、
  // 32F 以下では rawFrames (0.4×kb/5.4−1) と一致するため hsF >= 30 は
  // rawFrames >= 30 と等価。
  const hsF = hitstunSeconds(kb) * 60;
  if (!o.carry && o.fixedKb == null && hsF >= 30) {
    const boost = Math.min(6, 1 + 5 * (hsF - 30) / 50);
    victim.vx *= boost;
    victim.vy *= boost;
    // 減速期間はブーストされた速度が boost² 減速で 0 になるまでの時間。
    // (旧式 (rawFrames/60)*0.5 は短すぎ、減速が終わる前にバルーンが切れて
    // 余った速度で飛距離が ~60% 伸び、撃墜%が大幅に下がっていた。F8 修正。
    // 初速 boost 倍・減速 boost² 倍で、距離は (boost*v)^2/(2*boost²*a) =
    // v²/2a と不変になるのは、減速が速度 0 まで続く場合のみ。)
    // 横はタンブル中の減速 LAUNCH_DECAY (987)、縦 (上昇) は重力で減速するため、長い方を取る。
    const tX = Math.abs(victim.vx) / (LAUNCH_DECAY * boost * boost);
    const tY = victim.vy < 0 ? Math.abs(victim.vy) / (GRAVITY * char.gravity * boost * boost) : 0;
    victim.balloonT = Math.max(tX, tY);
    victim.balloonBoost = boost;
  } else {
    victim.balloonT = 0;
    victim.balloonBoost = 1;
  }
  // --- カメラ本家化 (CAMERA §33 / C5・C9・C11・C12、§37 で予測を物理化) ---
  // 撃墜予測: DI を考慮せず (本家の Finish Zoom と同じ)、ふっとびの初速と角度だけで
  // ブラスト到達を予測する。旧仕様は「重力のみ・空気摩擦なし・床なし」の保守的予測で、
  // 0% の横スマッシュでも 1.5 秒以内にブラスト到達と出て KO ズームが誤発火し、
  // 助かるヒットでもカメラがブラストへ寄って戻る「行って戻る」が起きていた。
  // 新仕様は実際の物理を再現する (空気摩擦 380/タンブル中 987・バルーン減速・
  // 重力・落下上限・足場への着地でふっとび終了)。弱いヒットは届かず、強いヒットだけが届く。
  // さらに撃墜確度ゲート: ブラスト到達がヒットストゥン終了前 (被害者が行動不能の間)
  // か、復帰手段がもう無い場合のみズームを立てる。助かるヒットではズームを出さない。
  // (撃墜そのものが起きた場合は KO 時に別途 koZoom が立つため、演出は残る)。
  // 除外: 決着済み・サドンデス中 (全員 1 ストックのため毎回「勝利確定」になってしまう)・
  // タイム制の残り 5 秒 (本家: ファイナルカウントダウン中は Special/Finish Zoom 無効)。
  if (!state.over && state.finishing <= 0 && !state.suddenDeath && victim.stocks > 0
      && !(state.timeLimit > 0 && state.timeLimit - state.fightTime < 5)) {
    const st = getStage(state.stageId);
    const bs = state.blastLineScale;
    const bcx = st.width / 2, bcy = st.height / 2;
    const bl = bcx + (st.blast.left - bcx) * bs;
    const br = bcx + (st.blast.right - bcx) * bs;
    const bt = bcy + (st.blast.top - bcy) * bs;
    const bb = bcy + (st.blast.bottom - bcy) * bs;
    const vchar = char;
    const grav = GRAVITY * vchar.gravity;
    const maxFall = MAX_FALL * vchar.fallSpeed;
    let px = victim.x + victim.w / 2, py = victim.y + victim.h / 2;
    let pvx = victim.vx, pvy = victim.vy;
    let bt2 = victim.balloonT;
    const boost = victim.balloonBoost;
    const hh = victim.h / 2;
    const plats = state.platforms;
    let crossed = false;
    let crossTicks = 0;
    for (let i = 0; i < 180; i++) {
      // 重力 (落下上限付き。物理側と同じ式)。
      // ヒットストゥン中 (DamageFly) は吹っ飛び速度を落下上限で頭打ちにしない
      // (物理側と同じ。メテオの高速落下を正しく予測するため)。
      if (victim.hitstun > 0 && victim.tumble) pvy = pvy + grav * STEP;
      else pvy = Math.min(maxFall, pvy + grav * STEP);
      // 空気抵抗 (横。操作不能時でも毎ティックかかる。物理側と同じ。
      // タンブル中は LAUNCH_DECAY、それ以外は 380)。
      pvx = approach(pvx, 0, (victim.tumble ? LAUNCH_DECAY : AIR_FRICTION) * STEP);
      // バルーン減速 (本家 §9: 急減速の間は減速を boost² 倍。物理側と同じ)。
      if (bt2 > 0) {
        const ex = boost * boost - 1;
        pvx = approach(pvx, 0, LAUNCH_DECAY * ex * STEP);
        if (pvy < 0) pvy = approach(pvy, 0, grav * ex * STEP);
        bt2 -= STEP;
      }
      const prevFeet = py + hh;
      px += pvx * STEP; py += pvy * STEP;
      // 着地: 落下中に足場の上面を横切れば着地 (ふっとびは終わり・撃墜ではない)。
      // 床がないと落下し続けて下ブラスト到達と誤判定してしまう。
      if (pvy > 0) {
        let landed = false;
        for (const pl of plats) {
          if (prevFeet <= pl.y + 1 && py + hh >= pl.y && px >= pl.x && px <= pl.x + pl.w) { landed = true; break; }
        }
        if (landed) break;
      }
      if (px < bl || px > br || py > bb || py < bt) { crossed = true; crossTicks = i + 1; break; }
    }
    if (crossed) {
      // 撃墜確度ゲート: ブラスト到達がヒットストゥン終了前 (0.1 秒の猶予付き) の
      // 場合のみズームを立てる。ヒットストゥン中は被害者は行動不能のため、到達前に
      // 動けない = 撃墜確定とみなせる。到達がヒットストゥン後なら、DI・ジャンプ・
      // 上Bで助かる可能性があるためズームを出さない。
      // 実測 (2026-11-15 プローブ): 150% 横スマッシュは到達 0.73 秒・ヒットストゥン 0.80 秒で
      // 通る。0%・50%・95% 横スマッシュは物理予測で到達せず、100% は到達 1.24 秒で
      // ヒットストゥン 0.71 秒を超えるため通らない (助かる可能性が高い)。
      const crossTime = crossTicks * STEP;
      // 「復帰手段なし」による別条件は設けない (S-DJ1: 被弾でジャンプは回復しないため、
      // ヒット直後に復帰手段ゼロは起きうる。ズームの判定はヒットストゥンのゲートの
      // まま保守的に行い、復帰手段ゼロでのズーム追加は別途検討)。
      if (crossTime <= victim.hitstun + 0.1) {
        // 中心は「予測される撃墜点と今の位置の中間」(画面内に収まりやすい。C5)。
        const cxp = (victim.x + victim.w / 2 + px) / 2;
        const cyp = (victim.y + victim.h / 2 + py) / 2;
        // V-1706-8: 残り 5 秒ではフィニッシュズーム無効 (本家: Ultimate では最終
        // 5 秒でフィニッシュズームが無効になる。Star / Screen KO の無効化と同じ条件)。
        if (victim.stocks === 1 && !(state.timeLimit > 0 && state.timeLimit - state.fightTime < 5)) {
          // 勝利確定 KO: フィニッシュズーム (赤)。スローは UI 側 (slowmoRef) で出す
          // (エンジンの slowmoT は決着 KO 時のみ。ヒット時に立てると fix-check の
          // ヒットラグ計測が凍結する)。koZoom との多重掛けを防ぐため koZoom は消す。
          state.finishZoom = { x: cxp, y: cyp, t: 0.5 };
          state.finishZoomVictimId = victim.id;
          state.koZoom = null;
        } else if (!state.koZoom) {
          // 早期 KO ズーム: 撃墜確定「後」ではなく当たった瞬間から寄せる (C5)。
          // t0 を持たせて UI が立ち上がりをイージングできるようにする。
          state.koZoom = { x: cxp, y: cyp, t: 1.2, t0: 1.2 };
          state.finishZoomVictimId = null;
        }
      }
    }
  }
  // ヒットズーム (C11): 重い一撃の瞬間の小ズーム (UI が ×1.05・0.15 秒で合成)。
  if (o.heavy || kb > 500) state.hitZoom = { t: 0.15 };
  // シェイクのパターン (C12): ノックバック量で大・中・小を決める (桜井式)。
  state.shakeKind = kb > 700 ? "large" : kb > 400 ? "medium" : "small";
  // 被弾でフットストゥールの連続回数をリセット (踏む側が殴られたら連鎖は切れる)。
  victim.footstools = 0;
  // ヒットストップの揺れ (本家 B-2): 受ける側を大きく・与える側を小さく。
  // 受ける側はダメージで揺れが大きくなる (~1.0 前後)、与える側は ~0.35。
  if (hitlag > 0) {
    victim.hitShake = Math.max(victim.hitShake, Math.min(1.5, 0.75 + dmg * 0.02));
    attacker.hitShake = Math.max(attacker.hitShake, 0.35);
  }
  // N-0906-A: 致命エフェクト判定 (本家 SmashWiki「Knockback」Deadly Blow:
  // KO が決まる威力の攻撃が当たった瞬間に赤と黒の稲妻が出る。撃墜予測は
  // ズーム用ブロックと同型の物理シミュレーションで、ヒットストゥン終了前に
  // ブラストへ到達すれば致命とする。壁・天井・DI は考慮しないため、本家
  // 同様に発動しても KO が確定するわけではない)。
  const deadly = predictKoBeforeAct(state, victim);
  // N-0906-B: アングルインジケーター用の吹っ飛び方向 (画面座標のラジアン。
  // 実際に飛んでいるときだけ付ける。ジャブ・ロックや転倒で飛ばないヒットは
  // 角度なし)。
  const launchSpd = Math.hypot(victim.vx, victim.vy);
  const angleRad = launchSpd > 1 ? Math.atan2(victim.vy, victim.vx) : undefined;
  victim.lastHitDeadly = deadly;
  victim.lastHitAngleRad = angleRad ?? null;
  state.hitEvents.push({
    attacker: attacker.id, victim: victim.id, damage: Math.round(dealtDmg), x: o.x, y: o.y,
    kb: Math.round(kb), heavy: o.heavy,
    electric: !!o.electric,
  effect: o.effect,
    deadly,
    angleRad,
  });
  state.shake = Math.min(1, state.shake + Math.min(0.9, kb / 700));
}

/** 飛び道具の数制限 (本家 §7)。マリオのファイアボールは画面に最大 2 つまで。
    他の飛び道具は本家に数の指定がないため制限しない。 */
const PROJECTILE_CAPS: Partial<Record<ProjectileKind, number>> = { fireball: 2, boomerang: 1, cannonball: 1 };
function spawnProjectile(
  state: MatchState,
  owner: FighterState,
  kind: ProjectileKind,
  spec: { damage: number; baseKb: number; growthKb: number; lift: number; vx: number; vy?: number; radius: number; life?: number; gravity?: number; fuse?: number; blastRadius?: number; smashThrow?: boolean; hitsOwner?: boolean; electric?: boolean; effect?: HitEffect; staleKind?: AttackKind; crownOwner?: number; shieldBonus?: number; homeT?: number; direct?: boolean; flinchless?: boolean; hitlagMult?: number; angleDeg?: number; shieldstunMult?: number; reshoot?: boolean; pierce?: boolean; pierceDecay?: number[]; bombOwnerId?: number; airFired?: boolean; reflectable?: boolean; devil?: boolean; explodeStages?: { delayF: number; damage: number; baseKb?: number; growthKb?: number; fixedKb?: number; angleDeg?: number; carry?: boolean }[]; sphereCount?: number; gyroCharge?: number; gyroThrown?: boolean; dmgMid?: number; dmgFar?: number },
) {
  const cap = PROJECTILE_CAPS[kind];
  if (cap != null) {
    const n = state.projectiles.filter((p) => p.owner === owner.id && p.kind === kind).length;
    if (n >= cap) return;
  }
  const cx = owner.x + owner.w / 2;
  const cy = owner.y + owner.h * 0.42;
  state.projectiles.push({
    id: state.projId++, owner: owner.id, kind,
    x: cx, y: cy, vx: spec.vx, vy: spec.vy ?? 0,
    damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
    radius: spec.radius, life: spec.life ?? 2.2, gravity: spec.gravity ?? 0,
    fuse: spec.fuse, blastRadius: spec.blastRadius, smashThrow: spec.smashThrow, hitsOwner: spec.hitsOwner, electric: spec.electric ?? false, effect: spec.effect, reflectable: spec.reflectable ?? true,
    devil: spec.devil,
    direct: spec.direct,
    flinchless: spec.flinchless,
    crownOwner: spec.crownOwner,
    staleKind: spec.staleKind,
    shieldBonus: spec.shieldBonus,
    homeT: spec.homeT,
    // ファイアボールの距離減衰用に発生位置を記録する (C-MA2)。
    spawnX: cx,
    hitlagMult: spec.hitlagMult,
    angleDeg: spec.angleDeg,
    airFired: spec.airFired,
    shieldstunMult: spec.shieldstunMult,
    reshoot: spec.reshoot,
    pierce: spec.pierce,
    pierceDecay: spec.pierceDecay,
    bombOwnerId: spec.bombOwnerId,
    explodeStages: spec.explodeStages,
    sphereCount: spec.sphereCount,
    gyroCharge: spec.gyroCharge,
    gyroThrown: spec.gyroThrown,
    dmgMid: spec.dmgMid,
    dmgFar: spec.dmgFar,
  });
}

function explodeBomb(state: MatchState, p: Projectile) {
  const owner = state.fighters.find((o) => o.id === p.owner);
  if (!owner) return;
  // 爆風半径 (C-L2: リンクのリモートボムは本家約 82px。未指定 = 110)。
  const blastR = p.blastRadius ?? 110;
  for (const f of state.fighters) {
    // リモートボムは持ち主にも当たる (C-L2。本家: 自爆復帰可)。サムスのボムは
    // hitsOwner が無いため従来通り持ち主を避ける。
    if ((!p.hitsOwner && f.id === p.owner) || f.respawn > 0 || f.invuln > 0 || f.stocks <= 0) continue;
    const dx = f.x + f.w / 2 - p.x;
    // 爆風の判定は円 vs 判定ボックス。中心間距離だと爆風半径 110px に体の半幅が
    // 届かず、届くはずの端が当たらなかった。
    if (circleHitsBox(p.x, p.y, blastR, f)) {
      applyHit(state, owner, f, {
        damage: p.damage, baseKb: p.baseKb, growthKb: p.growthKb, lift: p.lift,
        dir: dx >= 0 ? 1 : -1, x: p.x, y: p.y, heavy: true, staleKind: p.staleKind,
        fromProjectile: true, effect: p.effect,
        // 0506 NEW15: サムスボムの爆発は 60°。リンクのリモートボムは
        // angleDeg 未指定のため従来通り (undefined は既定角度)。
        angleDeg: p.angleDeg,
      });
      // tempo P0-3: ボムの爆風ヒットも命中率に数える (1 発につき 1 回まで。自分へのヒットは数えない)。
      if (!p.hitCounted && !p.reflected && f.id !== p.owner) { p.hitCounted = true; owner.attacksHit += 1; }
    }
  }
  // サムスのボムジャンプ (NEW_CHARS N12): ボムが爆発したとき、爆風から
  // 約 140px 以内にいるサムスは上に弾かれて (vy -520) 復帰に使える。
  // 上昇量は仕様書に数値がないため近似値（未確認）。
  if (owner.charId === "samus") {
    const odx = owner.x + owner.w / 2 - p.x;
    const ody = owner.y + owner.h / 2 - p.y;
    if (Math.hypot(odx, ody) < 140) {
      owner.vy = -520;
      owner.grounded = false;
      owner.groundPlatform = -1;
    }
  }
  state.shake = Math.min(1, state.shake + 0.4);
  state.shakeKind = "medium"; // ボムの爆発
}

/** リモートボムの爆発を座標指定で起こす (L-NEW-2。地面アイテム・持たれている
    爆弾の信管切れ用)。飛び道具でない爆弾の爆発に使う。爆発 7%・爆風半径 82px・
    持ち主にも当たる (下Bの爆弾と同値)。 */
function explodeBombAt(state: MatchState, ownerId: number, x: number, y: number): void {
  explodeBomb(state, {
    id: -1, owner: ownerId, kind: "bomb", x, y, vx: 0, vy: 0,
    damage: 7, baseKb: 300, growthKb: 3.2, lift: 200,
    radius: 30, life: 0, gravity: 0, reflectable: true,
    blastRadius: 82, hitsOwner: true, staleKind: "downB",
  });
}

/** ヨッシーのタマゴの爆発 (NEW_CHARS N6): 半径 40 の爆風 (6%)。持ち主には当たらない。
    寿命切れ・固い足場への接触で爆発する。相手への直接の接触は updateProjectiles の
    汎用ヒットで処理する (同じ 6% が当たるため二重にはしない)。 */
function explodeEgg(state: MatchState, p: Projectile) {
  const owner = state.fighters.find((o) => o.id === p.owner);
  if (!owner) return;
  for (const f of state.fighters) {
    if (f.id === p.owner || f.respawn > 0 || f.invuln > 0 || f.stocks <= 0) continue;
    if (circleHitsBox(p.x, p.y, 40, f)) {
      const dx = f.x + f.w / 2 - p.x;
      applyHit(state, owner, f, {
        damage: p.damage, baseKb: p.baseKb, growthKb: p.growthKb, lift: p.lift,
        dir: dx >= 0 ? 1 : -1, x: p.x, y: p.y, heavy: false, fromProjectile: true,
        staleKind: p.staleKind, effect: p.effect,
      });
      // tempo P0-3: タマゴの爆発ヒットも命中率に数える (1 発につき 1 回まで)。
      if (!p.hitCounted) { p.hitCounted = true; owner.attacksHit += 1; }
    }
  }
}

/** ボブ-omb の爆発 (サドンデス)。通常のヒットパイプライン (applyHit) で
    半径内の両ファイターに大ダメージ・大ノックバックを与える。攻撃者は
    中立 (id 0) のため KO の功績は誰にも付かない。 */
const bobOmbAttacker = { id: 0, damage: 0, dealt: 0, hitlag: 0 } as FighterState;
function explodeBobOmb(state: MatchState, b: { x: number; y: number }) {
  for (const f of state.fighters) {
    if (f.respawn > 0 || f.invuln > 0 || f.stocks <= 0) continue;
    const dx = f.x + f.w / 2 - b.x;
    const dy = f.y + f.h / 2 - b.y;
    if (Math.abs(dx) < 220 && Math.abs(dy) < 180) {
      applyHit(state, bobOmbAttacker, f, {
        damage: 25, baseKb: 520, growthKb: 4.0, lift: 320,
        dir: dx >= 0 ? 1 : -1, x: b.x, y: b.y, heavy: true,
      });
    }
  }
  state.shake = 1;
  state.shakeKind = "large"; // ボブ-omb の大爆発
}

/** ストーン着地の衝撃波 (クッパボム 11% / ウィザードフット 8%。本家通り。
    カービィのストーンには衝撃波がないため SpecialDef.shockwave のない技は
    何もしない)。着地した瞬間に近くの相手へダメージ。攻撃処理側のチェックと
    着地処理側の両方から呼ぶ (着地ティックは攻撃が消えるため、片方だけでは
    発火しない)。 */
function fireStoneShockwave(state: MatchState, f: FighterState, def: AttackDef, kind: AttackKind) {
  // 着地衝撃波があるのはクッパボム 11%・ウィザードフット 8%・カービィのストーン 14%。
  // カービィのストーンは地上版も F11 で衝撃波が出る (UFD。2026-11-18 本家再現で修正)。
  // SpecialDef.shockwave がない技はここで何もしない。
  const spec = (kind === "neutralB" || kind === "sideB" || kind === "upB" || kind === "downB")
    ? specialDefOf(f, kind)
    : null;
  const shockDmg = spec?.shockwave;
  if (shockDmg == null) return;
  for (const o of state.fighters) {
    if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0) continue;
    const dx = o.x + o.w / 2 - (f.x + f.w / 2);
    if (Math.abs(dx) < 130 && Math.abs(o.y - f.y) < 80) {
      applyHit(state, f, o, {
        damage: shockDmg,
        baseKb: spec?.shockwaveBaseKb ?? def.baseKb,
        growthKb: spec?.shockwaveGrowthKb ?? def.growthKb,
        lift: def.lift,
        dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: true,
        // 衝撃波の角度は技定義から (カービィのストーンは angleDeg 0 = セミスパイク。
        // クッパは angleDeg 未指定のため従来通り。ガノンは shockwaveAngleDeg 80°)。
        angleDeg: spec?.shockwaveAngleDeg ?? def.angleDeg,
        staleKind: kind,
      });
    }
  }
  state.shake = Math.min(1, state.shake + 0.4);
  state.shakeKind = "medium"; // タマゴの爆発
}

/** ダークダイブの〆 (ガノンドロフ)。運んだ相手だけに 9.0% の〆を出す。
    攻撃処理側の終了チェックと着地処理側の両方から呼ぶ (着地ティックは攻撃が
    消えるため、片方だけでは発火しない)。
    C-G14: 周囲 52px への 7.0% 爆発は本家にないため削除。7% は空振りアッパー
    (Uppercut 7.0%・角度 70°・F34-36) の値で、爆発として二重カウントされていた。
    空振りアッパー自体は G-1 (攻撃処理側の darkDive 分岐) で実装済み。
    (旧コメントの「未実装」は誤り。2026-11-19 調査で実装を確認。G-2026-11-19。)
    運んだ相手の合計 16.6% (多段 1.9%×4 + 〆 9.0%) は変わらない。 */
function explodeDarkDive(state: MatchState, f: FighterState): void {
  const d = attackDefOf(f, "upB");
  const cx = f.x + f.w / 2;
  const cy = f.y + f.h / 2;
  const carriedId = f.commandGrab?.target ?? null;
  for (const o of state.fighters) {
    if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0) continue;
    // 運んだ相手だけが〆を受ける (掴んだままなので距離に関わらず当たる)。
    if (o.id !== carriedId) continue;
    const ocx = o.x + o.w / 2;
    const ocy = o.y + o.h / 2;
    applyHit(state, f, o, {
      // 〆は 9.0% (UFD)。Dragdown は 8.0% とする (未解決のため 9.0% を使う)。
      // 多段 1.9% ×4 と合わせると合計 16.6%。
      damage: 9, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
      dir: ocx >= cx ? 1 : -1, x: cx, y: cy, heavy: true,
      // 〆は桜井角度 361° の爆発投げ (本家 KH: 361°・BKB 50/KBG 108)。
      // 旧 80° は真上に近すぎて終点中央 38/39% で撃墜していた (本家は中央 ~130% /
      // 崖際 ~89%。SmashWiki)。G-2026-11-19: 361° に修正し KO% をプローブで再検証。
      angleDeg: 361,
      staleKind: "upB",
    });
  }
  // 運んでいた相手を解放する (掴み手の commandGrab を消す)。
  if (f.commandGrab) releaseCommandGrab(state, f);
  // 掴み成功後は上Bを即再使用可 (本家と同じ。ファルコンダイブと同じ処理)。
  // 旧: upBUsed が立ったままで、掴み成功後も上Bが出せなかった。G-2026-11-19。
  f.upBUsed = false;
  state.shake = Math.min(1, state.shake + 0.4);
  state.shakeKind = "medium"; // ダークダイブの爆発
}

/** 王冠が頭に戻るまでの時間 (本家 Crownerang: 地面で 12 秒、崖外に落ちても 12 秒)。 */
const CROWN_RESPAWN_TIME = 12;
/** 拾った王冠を投げたときのダメージ (本家 UFD: 投げアイテム 10.3%)。 */
const CROWN_THROW_DAMAGE = 10.3;

/** Smash の 1 単位あたりの px (マリオ 112px = 12.0u 基準。:5672 の換算と同じ)。 */
const PX_PER_SMASH_UNIT = 112 / 12;

/** S-ITEM-NEW3: 投げダメージの本家式 (SmashWiki「Item throw」Item throw damage)。
    Melee 以降: d - 0.4 + speed × 係数。speed は投げ速度 (単位/フレーム)。
    キャラ生成アイテムの速度係数 (Ultimate): クラウナラング 1.5、ジャイロ 1.18、
    リモートボム 0。 */
function itemThrowDamage(baseDmg: number, speedPxPerSec: number, coeff: number): number {
  const speedUnitsPerFrame = speedPxPerSec / 60 / PX_PER_SMASH_UNIT;
  return baseDmg - 0.4 + speedUnitsPerFrame * coeff;
}

/** S-ITEM-NEW2: 持ちアイテム投げの方向・強さ (SmashWiki「Item throw」)。
    方向入力で前・後・上・下に投げ分け、はじき入力ならスマッシュ投げ、
    ダッシュ中・走行中ならダッシュ投げ。速度倍率は出典に数値なし・暫定値
    (スマッシュ投げ 1.5 倍・ダッシュ投げ 1.25 倍)。 */
type ItemThrowVector = { vx: number; vy: number; speed: number; smash: boolean };
function itemThrowVector(f: FighterState, input: FighterInput, fightTime: number, baseVx: number, baseVy: number): ItemThrowVector {
  // はじき入力 (flickDir は前ティックまでに立っている。投げブロックは
  // はじき処理より前で走るため、ここでは残っている flick を読む)。
  const smash = fightTime <= f.flickReadyUntil && f.flickDir != null;
  // ダッシュ投げ: 初速ダッシュ中か走行中。
  const dash = f.dashing || f.runT > 0.1;
  const mult = (smash ? 1.5 : 1) * (dash ? 1.25 : 1);
  const back = (input.left && f.facing === 1) || (input.right && f.facing === -1);
  let vx: number;
  let vy: number;
  if (input.up) {
    vx = f.facing * baseVx * 0.3 * mult;
    vy = -baseVx * mult;
  } else if (input.down) {
    vx = f.facing * baseVx * 0.3 * mult;
    vy = baseVx * 0.6 * mult;
  } else if (back) {
    vx = -f.facing * baseVx * mult;
    vy = baseVy * mult;
  } else {
    vx = f.facing * baseVx * mult;
    vy = baseVy * mult;
  }
  return { vx, vy, speed: Math.hypot(vx, vy), smash };
}

/** 王冠を落とし物として置く (投げた王冠が寿命・着地・被弾で落ちたとき)。
    armT は拾えるようになるまでの猶予 (秒)。被弾で落とした場合は落とした本人が
    その場で拾い直さないよう 0.6 秒つける。 */
function spawnCrownItem(state: MatchState, ownerId: number, x: number, y: number, vx: number, vy: number, armT = 0): void {
  state.crownItems.push({ x, y, vx, vy, ownerId, life: CROWN_RESPAWN_TIME, grounded: false, armT });
  const owner = state.fighters.find((f) => f.id === ownerId);
  if (owner && owner.charId === "krool") owner.crown = "away";
}

/** 持っていた王冠を落とす (被弾・撃墜時)。少し弾き飛ばし、0.6 秒は拾えない。 */
function dropHeldCrown(state: MatchState, f: FighterState): void {
  if (f.heldCrownOf == null) return;
  spawnCrownItem(state, f.heldCrownOf, f.x + f.w / 2, f.y, f.facing * 200, -380, 0.6);
  f.heldCrownOf = null;
}

/** 拾った王冠を投げる (本家: 投げアイテム。投げた王冠はブーメランとして
    飛ぶが、戻るのは元のクルールに投げたときだけ。他人が投げた王冠は普通の
    アイテムとしてまっすぐ飛び、落ちる)。ダメージは S-ITEM-NEW3 の本家式
    (10.3 - 0.4 + 速度 × 1.5)。方向・強さは itemThrowVector で決める。 */
function throwHeldCrown(state: MatchState, f: FighterState, tv?: ItemThrowVector): void {
  if (f.heldCrownOf == null) return;
  const ownerId = f.heldCrownOf;
  f.heldCrownOf = null;
  const v = tv ?? { vx: f.facing * 660, vy: 0, speed: 660, smash: false };
  spawnProjectile(state, f, "crown", {
    damage: itemThrowDamage(CROWN_THROW_DAMAGE, v.speed, 1.5), baseKb: 250, growthKb: 2.8, lift: 110,
    vx: v.vx, vy: v.vy, radius: 30, life: 2.2, gravity: 0,
    crownOwner: ownerId, staleKind: "sideB", smashThrow: v.smash,
    // 王冠は直接飛び道具 (C-KR1c。本家: Direct。パリィ時は防御側 +8F)。
    direct: true,
  });
  const owner = state.fighters.find((o) => o.id === ownerId);
  if (owner && owner.charId === "krool") owner.crown = "away";
}

/** S-ITEM-NEW7: 拾い窓 (SmashWiki「Item」)。空中回避・ダッシュ攻撃・空中攻撃の
    出始め 5F、チルトの出始め 2F、空中つかみボタン押下中は、近くの落とし物を
    拾える窓が開く。xcord は「触れたら自動で拾う」が土台のため、窓の間は
    拾い範囲を広げる形で追加する (ボタン必須化への切り替えは既存挙動を壊す
    ため今回はやらない。残課題として SUMMARY.md に記録)。 */
function itemPickupWindowActive(f: FighterState): boolean {
  // 空中回避の出始め 5F。
  if (f.dodge != null && f.dodge.kind === "air" && f.dodge.t < 5 / 60) return true;
  if (f.attack != null) {
    const t = f.attack.t;
    // ダッシュ攻撃の出始め 5F。
    if (f.attack.kind === "dash" && t < 5 / 60) return true;
    // 空中攻撃の出始め 5F (サムスの Zエア kind "air" を含む)。
    if (!f.grounded && (f.attack.kind === "nair" || f.attack.kind === "fair" || f.attack.kind === "bair" || f.attack.kind === "uair" || f.attack.kind === "dair" || f.attack.kind === "air") && t < 5 / 60) return true;
    // チルトの出始め 2F。
    if ((f.attack.kind === "ftilt" || f.attack.kind === "utilt" || f.attack.kind === "dtilt") && t < 2 / 60) return true;
  }
  // 空中つかみボタン押下中。
  if (!f.grounded && f.grabBuffer > 0) return true;
  return false;
}

/** S-ITEM-NEW7: 拾い判定の半幅。窓が開いている間は広げる
    (拡大値は出典に数値なし・暫定値: 46×56 → 68×78)。 */
function itemPickupBox(f: FighterState): { rx: number; ry: number } {
  return itemPickupWindowActive(f) ? { rx: 68, ry: 78 } : { rx: 46, ry: 56 };
}

/** S-ITEM-NEW7: 拾ったときのつかみ入力の消費。空中でつかみを押して
    アイテムを拾った (空中キャッチ) 場合、残った grabBuffer (0.15 秒残る)
    が翌ティックの Z ドロップ (S-ITEM-NEW2) で拾ったばかりのアイテムを
    落としてしまうため、拾い成功時にその場で消費する。本家: 空中キャッチ
    したアイテムは手元に残り、落とすにはもう一度つかみを押す。 */
function consumeGrabPickup(f: FighterState): void {
  if (f.grabBuffer > 0) {
    f.grabBuffer = 0;
    f.holdUsedGrab = true;
  }
}

/** 王冠の落とし物を進める (毎ティック): 落下・着地・12 秒で頭に戻る・
    崖外で消滅して 12 秒後に頭に戻る・拾う。 */
function updateCrownItems(state: MatchState): void {
  const stage = getStage(state.stageId);
  const b = stage.blast;
  // 崖外に落ちて消えた王冠の復活タイマー (本家は 12 秒で頭に戻る)。
  for (const f of state.fighters) {
    if (f.charId !== "krool" || f.crown !== "gone") continue;
    f.crownRespawnT -= STEP;
    if (f.crownRespawnT <= 0) {
      f.crown = "head";
      f.crownRespawnT = 0;
    }
  }
  for (const item of state.crownItems) {
    item.life -= STEP;
    if (item.armT > 0) item.armT -= STEP;
    if (!item.grounded) {
      item.vy = Math.min(item.vy + GRAVITY * STEP, 1400);
      item.x += item.vx * STEP;
      item.y += item.vy * STEP;
      // 足場に着地する (すり抜け足場にも乗る)。着地したら止まる。
      for (const pl of state.platforms) {
        if (item.vy < 0) break;
        if (item.x > pl.x && item.x < pl.x + pl.w && item.y >= pl.y - 4 && item.y <= pl.y + pl.h + 8) {
          item.y = pl.y;
          item.vy = 0;
          item.vx = 0;
          item.grounded = true;
          break;
        }
      }
    }
    // 崖外に落ちた: 消えて、持ち主の頭に 12 秒で戻る (本家と同じ)。
    if (item.x < b.left - 40 || item.x > b.right + 40 || item.y > b.bottom + 40 || item.y + 8 < b.top - 40) {
      item.life = 0;
      const owner = state.fighters.find((f) => f.id === item.ownerId);
      if (owner && owner.charId === "krool" && owner.crown !== "head") {
        owner.crown = "gone";
        owner.crownRespawnT = CROWN_RESPAWN_TIME;
      }
      continue;
    }
    // 12 秒たった: 持ち主の頭に戻る (本家と同じ)。
    if (item.life <= 0) {
      const owner = state.fighters.find((f) => f.id === item.ownerId);
      if (owner && owner.charId === "krool") owner.crown = "head";
      continue;
    }
    // 拾う。拾い猶予 (armT) が残っている間は拾えない (被弾で落とした本人が
    // その場で拾い直すのを防ぐ)。クルール本人が触れたら即頭に戻る (本家:
    // 自分の王冠はアイテムとして持てない)。他のファイター (別クルールの王冠を
    // 持つクルール含む) は拾って持つ。
    if (item.armT > 0) continue;
    for (const f of state.fighters) {
      if (f.respawn > 0 || f.stocks <= 0 || f.ledge) continue;
      const cx = f.x + f.w / 2;
      const cy = f.y + f.h / 2;
      const pb = itemPickupBox(f);
      if (Math.abs(item.x - cx) < pb.rx && Math.abs(item.y - cy) < pb.ry) {
        if (f.charId === "krool" && f.id === item.ownerId) {
          f.crown = "head";
        } else if (f.heldCrownOf == null) {
          f.heldCrownOf = item.ownerId;
        } else {
          continue;
        }
        // 王冠の拾いラグ (C-KR1b。本家: アイテムとして拾うと 28F の硬直。
        // 攻撃中でなければ 28F の硬直を付ける (攻撃中はそのまま拾う))。
        if (!f.attack) f.attackCooldown = Math.max(f.attackCooldown, 28 / 60);
        consumeGrabPickup(f);
        item.life = 0;
        break;
      }
    }
  }
  state.crownItems = state.crownItems.filter((it) => it.life > 0);
}

/** R.O.B. のジャイロが既に出ているか (拾える状態・飛んでいる・持っている)。
    下Bの 2 個目チェック用。 */
function robGyroActive(state: MatchState, f: FighterState): boolean {
  if (f.heldGyroOf === f.id) return true;
  if (state.gyroItems.some((it) => it.ownerId === f.id)) return true;
  return state.projectiles.some((p) => p.kind === "gyro" && p.owner === f.id);
}

/** ジャイロの落とし物を出す (発射したジャイロが消えたとき・持っていたのを落としたとき)。 */
function spawnGyroItem(state: MatchState, ownerId: number, x: number, y: number, vx: number, vy: number, charge: number, armT = 0): void {
  state.gyroItems.push({ x, y, vx, vy, ownerId, charge, life: 12, grounded: false, armT, hitAt: {} });
}

/** 持っていたジャイロを落とす (被弾・撃墜時)。少し弾き飛ばし、0.6 秒は拾えない。 */
function dropHeldGyro(state: MatchState, f: FighterState): void {
  if (f.heldGyroOf == null) return;
  spawnGyroItem(state, f.heldGyroOf, f.x + f.w / 2, f.y, f.facing * 200, -380, f.heldGyroCharge, 0.6);
  f.heldGyroOf = null;
  f.heldGyroCharge = 0;
}

/** 拾ったジャイロを投げる (本家: 投げアイテム。投げたジャイロはほぼ即座に消滅する)。
    ダメージは S-ITEM-NEW3 の本家式 ((7.4 + 3.3 × チャージ) - 0.4 + 速度 × 1.18)。
    方向・強さは itemThrowVector で決める。 */
function throwHeldGyro(state: MatchState, f: FighterState, tv?: ItemThrowVector): void {
  if (f.heldGyroOf == null) return;
  const c = f.heldGyroCharge;
  f.heldGyroOf = null;
  f.heldGyroCharge = 0;
  const v = tv ?? { vx: f.facing * 900, vy: -100, speed: Math.hypot(900, 100), smash: false };
  spawnProjectile(state, f, "gyro", {
    damage: itemThrowDamage(7.4 + 3.3 * c, v.speed, 1.18), baseKb: 38 + 9 * c, growthKb: 0.11 + 0.08 * c, lift: 120,
    vx: v.vx, vy: v.vy, radius: 22, life: 0.6, gravity: 300,
    angleDeg: 361, staleKind: "downB", gyroThrown: true, gyroCharge: c, smashThrow: v.smash,
  });
}

/** ジャイロの落とし物を進める (毎ティック): 落下・着地・12 秒で消滅・
    崖外で消滅・拾う・静止中の接触 5%。王冠の updateCrownItems と同型。
    地上での寿命 12 秒は王冠と同じ近似値 (未確認)。 */
function updateGyroItems(state: MatchState): void {
  const stage = getStage(state.stageId);
  const b = stage.blast;
  for (const item of state.gyroItems) {
    item.life -= STEP;
    if (item.armT > 0) item.armT -= STEP;
    if (!item.grounded) {
      item.vy = Math.min(item.vy + GRAVITY * STEP, 1400);
      item.x += item.vx * STEP;
      item.y += item.vy * STEP;
      // 足場に着地する (すり抜け足場にも乗る)。着地したら止まる。
      for (const pl of state.platforms) {
        if (item.vy < 0) break;
        if (item.x > pl.x && item.x < pl.x + pl.w && item.y >= pl.y - 4 && item.y <= pl.y + pl.h + 8) {
          item.y = pl.y;
          item.vy = 0;
          item.vx = 0;
          item.grounded = true;
          break;
        }
      }
    }
    // 崖外に落ちた: 消える (本家: 崖外のジャイロは戻らない)。
    if (item.x < b.left - 40 || item.x > b.right + 40 || item.y > b.bottom + 40 || item.y + 8 < b.top - 40) {
      item.life = 0;
      continue;
    }
    // 12 秒たった: 消える。
    if (item.life <= 0) continue;
    // 拾う。拾い猶予 (armT) が残っている間は拾えない (被弾で落とした本人が
    // その場で拾い直すのを防ぐ)。誰でも拾える (本家と同じ)。
    // 自分のジャイロを拾った場合も持つだけ (本家のドック戻し・再チャージは未実装)。
    if (item.armT > 0) continue;
    for (const f of state.fighters) {
      if (f.respawn > 0 || f.stocks <= 0 || f.ledge) continue;
      const cx = f.x + f.w / 2;
      const cy = f.y + f.h / 2;
      const pb = itemPickupBox(f);
      if (Math.abs(item.x - cx) < pb.rx && Math.abs(item.y - cy) < pb.ry) {
        if (f.heldGyroOf == null) {
          f.heldGyroOf = item.ownerId;
          f.heldGyroCharge = item.charge;
        } else {
          continue;
        }
        // ジャイロの拾いラグ (王冠と同型: 攻撃中でなければ 28F の硬直)。
        if (!f.attack) f.attackCooldown = Math.max(f.attackCooldown, 28 / 60);
        consumeGrabPickup(f);
        item.life = 0;
        break;
      }
    }
    if (item.life <= 0) continue;
    // 静止中のジャイロに触れると 5% (本家)。持ち主には当たらない。
    // 接触ふっとび (baseKb 150 / growthKb 2) は未確認の仮置き。
    if (item.grounded) {
      for (const f of state.fighters) {
        if (f.id === item.ownerId || f.respawn > 0 || f.stocks <= 0 || f.invuln > 0) continue;
        const cx = f.x + f.w / 2;
        const cy = f.y + f.h / 2;
        if (Math.abs(item.x - cx) < 40 && Math.abs(item.y - cy) < 50) {
          const last = item.hitAt[f.id] ?? -1;
          if (state.fightTime - last < 0.5) continue;
          item.hitAt[f.id] = state.fightTime;
          const owner = state.fighters.find((o) => o.id === item.ownerId) ?? f;
          applyHit(state, owner, f, {
            damage: 5, baseKb: 150, growthKb: 2, lift: 60,
            dir: (cx >= item.x ? 1 : -1) as 1 | -1, x: item.x, y: item.y, heavy: false, angleDeg: 361,
          });
        }
      }
    }
  }
  state.gyroItems = state.gyroItems.filter((it) => it.life > 0);
}

/** リモートボムを落とし物として置く (L-NEW-2。本家: 投げた爆弾は地面に落ちて
    誰でも拾える投げアイテムになる)。fuseT は信管の残り時間 (秒)。 */
function spawnBombItem(state: MatchState, ownerId: number, x: number, y: number, vx: number, vy: number, fuseT: number, armT = 0): void {
  state.bombItems.push({ x, y, vx, vy, ownerId, fuseT, grounded: false, armT });
}

/** 持っていた爆弾を落とす (被弾・撃墜時)。少し弾き飛ばし、0.6 秒は拾えない。 */
function dropHeldBomb(state: MatchState, f: FighterState): void {
  if (f.heldBombOf == null) return;
  const fuseT = f.heldBombFuseT;
  spawnBombItem(state, f.heldBombOf, f.x + f.w / 2, f.y, f.facing * 200, -380, fuseT, 0.6);
  f.heldBombOf = null;
  f.heldBombFuseT = 0;
}

/** 拾った爆弾を投げる (L-NEW-2。本家: 投げアイテム。投げた爆弾は投げヒット 1%
    で跳ね返る飛び道具になる。信管の残りを引き継ぐ)。方向・強さは
    itemThrowVector で決める (S-ITEM-NEW2)。
    S-ITEM-NEW3 の見直し: リモートボムの速度係数は 0 (投げ当てはほぼダメージ
    なしで爆発が本体)。投げ当ての接触ヒットは別途 1% (:8971 付近の C-L2 分岐。
    本家式なら 1 - 0.4 + 速度 × 0 = 0.6% で、既存の本家値 1% とほぼ同じため
    据え置き)。ここの damage: 7 は投げダメージではなく爆発ダメージ
    (explodeBomb が p.damage を爆風ダメージに使う) のため変えない。 */
function throwHeldBomb(state: MatchState, f: FighterState, tv?: ItemThrowVector): void {
  if (f.heldBombOf == null) return;
  const fuseT = f.heldBombFuseT;
  const ownerId = f.heldBombOf; // 元の Link (投げた人とは別。起爆権・壁判定はこの Link)。
  f.heldBombOf = null;
  f.heldBombFuseT = 0;
  const v = tv ?? { vx: f.facing * 420, vy: -260, speed: Math.hypot(420, 260), smash: false };
  spawnProjectile(state, f, "bomb", {
    damage: 7, baseKb: 300, growthKb: 3.2, lift: 200,
    vx: v.vx, vy: v.vy, radius: 30,
    life: Math.max(fuseT, 0.5), gravity: 900, fuse: fuseT,
    blastRadius: 82, hitsOwner: true, staleKind: "downB",
    bombOwnerId: ownerId, smashThrow: v.smash,
  });
}

/** リモートボムの落とし物を進める (毎ティック。L-NEW-2): 落下・着地・信管切れで爆発・
    崖外で消滅・拾う。ジャイロの updateGyroItems と同型。 */
function updateBombItems(state: MatchState): void {
  const stage = getStage(state.stageId);
  const b = stage.blast;
  // 持たれている爆弾の信管を進める (本家: 持たれていても 30 秒で爆発する)。
  for (const f of state.fighters) {
    if (f.heldBombOf == null) continue;
    f.heldBombFuseT -= STEP;
    if (f.heldBombFuseT <= 0) {
      const ownerId = f.heldBombOf;
      f.heldBombOf = null;
      f.heldBombFuseT = 0;
      explodeBombAt(state, ownerId, f.x + f.w / 2, f.y + f.h / 2);
    }
  }
  for (const item of state.bombItems) {
    item.fuseT -= STEP;
    if (item.armT > 0) item.armT -= STEP;
    if (!item.grounded) {
      item.vy = Math.min(item.vy + GRAVITY * STEP, 1400);
      item.x += item.vx * STEP;
      item.y += item.vy * STEP;
      // 足場に着地する (すり抜け足場にも乗る)。着地したら止まる。
      for (const pl of state.platforms) {
        if (item.vy < 0) break;
        if (item.x > pl.x && item.x < pl.x + pl.w && item.y >= pl.y - 4 && item.y <= pl.y + pl.h + 8) {
          item.y = pl.y;
          item.vy = 0;
          item.vx = 0;
          item.grounded = true;
          break;
        }
      }
    }
    // 信管切れ: その場で爆発する (本家: 30 秒で自動爆発)。
    if (item.fuseT <= 0) {
      explodeBombAt(state, item.ownerId, item.x, item.y);
      item.fuseT = -1;
      continue;
    }
    // 崖外に落ちた: 消える (本家: 崖外の爆弾は戻らない)。
    if (item.x < b.left - 40 || item.x > b.right + 40 || item.y > b.bottom + 40 || item.y + 8 < b.top - 40) {
      item.fuseT = -1;
      continue;
    }
    // 拾う。拾い猶予 (armT) が残っている間は拾えない。誰でも拾える (本家と同じ)。
    if (item.armT > 0) continue;
    for (const f of state.fighters) {
      if (f.respawn > 0 || f.stocks <= 0 || f.ledge) continue;
      const cx = f.x + f.w / 2;
      const cy = f.y + f.h / 2;
      const pb = itemPickupBox(f);
      if (Math.abs(item.x - cx) < pb.rx && Math.abs(item.y - cy) < pb.ry) {
        if (f.heldBombOf == null) {
          f.heldBombOf = item.ownerId;
          f.heldBombFuseT = item.fuseT;
        } else {
          continue;
        }
        // 爆弾の拾いラグ (王冠・ジャイロと同型: 攻撃中でなければ 28F の硬直)。
        if (!f.attack) f.attackCooldown = Math.max(f.attackCooldown, 28 / 60);
        consumeGrabPickup(f);
        item.fuseT = -1;
        break;
      }
    }
  }
  state.bombItems = state.bombItems.filter((it) => it.fuseT > 0);
}

/** ブーメランの段 (C-L1。本家: クリーン F27-36 / 後半 F37-71 (スマッシュ投げは
    F37-86) / 戻り F72-151 (スマッシュ投げは F87-192)。弾は攻撃 F27 に出るため、
    弾の年齢で判定する。総飛行はチルト 124F・スマッシュ 165F)。 */
function boomerangPhase(p: Projectile): number {
  const totalF = p.smashThrow ? 165 : 124;
  const ageF = (totalF / 60 - p.life) * 60;
  if (ageF < 10) return 0;
  if (ageF < (p.smashThrow ? 60 : 45)) return 1;
  return 2;
}
/** ブーメランの段別ダメージ (C-L1。本家: クリーン 8% (スマッシュ投げ 9.6%)・
    後半 6% (7.2%)・戻り 3.0%)。 */
function boomerangDamage(p: Projectile): number {
  const phase = boomerangPhase(p);
  if (phase === 0) return p.damage;
  if (phase === 1) return p.damage * 0.75;
  return 3;
}

function updateProjectiles(state: MatchState) {
  const stage = getStage(state.stageId);
  const b = stage.blast;
  for (const p of state.projectiles) {
    p.life -= STEP;
    // フレアの爆発 (本家): 火の玉の接触後に段階的に爆発する。
    // 爆発中は弾が止まり (vx/vy 0・判定半径 0・反射不可)、段が進むごとに爆風を出す。
    // 爆発は直接の applyHit のため反射・吸収をすり抜ける (ギガフレアも同様)。
    // (爆発の陳腐化は火の玉のヒットで既に記録済みのため、爆発自体は staleKind なし。)
    if (p.explodeStages && p.explodeIdx != null && p.explodeAt != null && p.explodeT0 != null) {
      if (state.fightTime >= p.explodeAt) {
        const stage = p.explodeStages[p.explodeIdx];
        const owner = state.fighters.find((o) => o.id === p.owner);
        const blastR = p.blastRadius ?? 90;
        const ex = p.explodeX ?? p.x;
        const ey = p.explodeY ?? p.y;
        if (owner && stage) {
          for (const o of state.fighters) {
            if (o.id === p.owner || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0) continue;
            const dx = o.x + o.w / 2 - ex;
            if (circleHitsBox(ex, ey, blastR, o)) {
              applyHit(state, owner, o, {
                damage: stage.damage, baseKb: stage.baseKb ?? 0, growthKb: stage.growthKb ?? 0,
                fixedKb: stage.fixedKb, lift: 120, dir: dx >= 0 ? 1 : -1,
                x: ex, y: ey, heavy: stage.damage >= 9, fromProjectile: true,
                angleDeg: stage.angleDeg ?? 361, effect: "magic",
                carry: stage.carry,
              });
              // tempo P0-3: フレアの爆発段ヒットも命中率に数える (接触ヒットと合わせて 1 発 1 回まで)。
              if (!p.hitCounted && !p.reflected) { p.hitCounted = true; owner.attacksHit += 1; }
            }
          }
        }
        p.explodeIdx += 1;
        if (p.explodeIdx >= p.explodeStages.length) {
          p.life = 0;
        } else {
          p.explodeAt = p.explodeT0 + (p.explodeStages[p.explodeIdx].delayF / 60);
        }
      }
      // 爆発が終わるまで弾を残す (寿命を 0.5 秒以上に保つ)。
      if (p.explodeIdx < p.explodeStages.length) {
        p.vx = 0; p.vy = 0; p.radius = 0; p.reflectable = false;
        p.life = Math.max(p.life, 0.5);
      }
      continue;
    }
    // ファイナルカッターの着地波 (K-14。本家: 序盤 5% F1-2・70° → クリーン 6% F3-19・桜井角度)。
    // 年齢は boomerangPhase と同型 (life 1.4秒 = 84F。ageF = (1.4 - p.life) * 60)。
    // リンクのソードビームも kind "wave" を流用しているため (fighterEngine.ts:9841)、
    // カービィの上B波だけを対象にする (owner がカービィ かつ staleKind が "upB")。
    if (p.kind === "wave" && p.staleKind === "upB") {
      const waveOwner = state.fighters.find((o) => o.id === p.owner);
      if (waveOwner && waveOwner.charId === "kirby") {
        const ageF = (1.4 - p.life) * 60;
        if (ageF >= 2 && p.damage === 5) {
          p.damage = 6; p.baseKb = 364; p.growthKb = 0.91; p.angleDeg = 361;
        }
      }
    }
    if (p.fuse != null) p.fuse -= STEP;
    // 王冠の寿命が尽きた (受け取れなかった): 地面に落ちて拾えるアイテムになる
    // (本家と同じ)。受け取りはこの後の steering で life=0 になるが、その王冠は
    // 同ティック末に消えるため、ここでは寿命切れだけを扱ってよい。
    if (p.kind === "crown" && p.life <= 0) {
      spawnCrownItem(state, p.crownOwner ?? p.owner, p.x, p.y, 0, 0);
      continue;
    }
    // 王冠は持ち主のクルールに投げられたときだけブーメランとして戻る (本家と同じ)。
    // 他人が投げた王冠は普通のアイテムとしてまっすぐ飛ぶ。
    const crownReturns = p.kind === "crown" && p.owner === (p.crownOwner ?? p.owner);
    // ブーメランの戻り (C-L1。本家: 戻りは攻撃 F72 (スマッシュ投げは F87) から。
    // 弾の年齢で判定する。チルト: 総飛行 124F・戻り開始は寿命 79/60 以下。
    // スマッシュ投げ: 総飛行 165F・戻り開始は寿命 105/60 以下)。
    const boomReturnLife = p.kind === "boomerang" ? (p.smashThrow ? 105 / 60 : 79 / 60) : 1.6;
    if ((p.kind === "boomerang" || crownReturns) && !p.returning && p.life < boomReturnLife) {
      p.returning = true;
      // 王冠は復路のダメージが 7% (本家 UFD)。
      if (p.kind === "crown") p.damage = 7;
      // ブーメランの戻りは判定半径が小さい (本家: 戻り 3.6単位 ≈ 21px)。
      if (p.kind === "boomerang") p.radius = 21;
    }
    // ブーメランの回避曲がり (L-NEW-3。本家: 戻ってくるブーメランを回避すると、
    // 回避した方向へ曲がり続ける)。戻り中に持ち主が回避を始めたら、その方向へ
    // 0.8 秒だけ曲がる (持ち主の先 360px を目標にする)。曲がり中はキャッチしない。
    // 検出は回避開始から 4 ティック以内・持ち主から 360px 以内 (近似値（未確認）)。
    if (p.kind === "boomerang" && p.returning) {
      const owner = state.fighters.find((f) => f.id === p.owner);
      if (owner && owner.dodge && owner.dodge.t < 4 * STEP) {
        const od = Math.hypot(owner.x + owner.w / 2 - p.x, owner.y + owner.h / 2 - p.y);
        if (od < 360) {
          p.dodgeCurveT = 0.8;
          p.dodgeDir = owner.dodge.dir;
        }
      }
      if ((p.dodgeCurveT ?? 0) > 0) p.dodgeCurveT = (p.dodgeCurveT ?? 0) - STEP;
    }
    if ((p.kind === "boomerang" || crownReturns) && p.returning) {
      const owner = state.fighters.find((f) => f.id === p.owner);
      if (owner) {
        // 曲がり中は持ち主の先 (回避方向へ 360px) を目標にする。
        const curveT = p.kind === "boomerang" ? (p.dodgeCurveT ?? 0) : 0;
        const tx = owner.x + owner.w / 2 + (curveT > 0 ? (p.dodgeDir ?? 1) * 360 : 0);
        const dx = tx - p.x;
        const dy = owner.y + owner.h / 2 - p.y;
        const d = Math.hypot(dx, dy) || 1;
        p.vx = (dx / d) * 640;
        p.vy = (dy / d) * 640;
        const od = Math.hypot(owner.x + owner.w / 2 - p.x, owner.y + owner.h / 2 - p.y);
        if (od < 44 && curveT <= 0) {
          // 王冠を受け取った: 持ち主の頭に戻る (本家と同じ)。
          if (p.kind === "crown" && owner.charId === "krool") owner.crown = "head";
          // 王冠のキャッチ (C-KR1b。本家: 戻った王冠を受け取ると 18F の硬直。
          // 攻撃中でなければ 18F の硬直を付ける (攻撃中はそのまま消える))。
          if (p.kind === "crown" && owner.charId === "krool" && !owner.attack) owner.attackCooldown = Math.max(owner.attackCooldown, 18 / 60);
          // ブーメランのキャッチ (C-L1。本家: 戻ると 9F のキャッチアニメ)。
          // 攻撃中でなければ 9F の硬直を付ける (攻撃中はそのまま消える)。
          if (p.kind === "boomerang" && !owner.attack) owner.attackCooldown = Math.max(owner.attackCooldown, 9 / 60);
          p.life = 0;
        }
      }
    }
    // 砲弾の飛行中は水平飛行＋減速 (196Z3 2-2。本家: 重力 0・徐々に減速。
    // 700px/s で 2 秒に約 650px。0.9925/tick ≒ 0.985/F。落下モードでは減速しない)。
    if (p.kind === "cannonball" && !p.falling) p.vx *= 0.9925;
    p.vy += p.gravity * STEP;
    const prevY = p.y;
    p.x += p.vx * STEP;
    p.y += p.vy * STEP;
    // ホーミングミサイル (NEW_CHARS N8): 有効時間中、最も近い相手へ弱く操舵する。
    // 操舵は 1.5 rad/s まで (弱い追尾。近似値（未確認）)。
    if (p.kind === "homingMissile" && (p.homeT ?? 0) > 0) {
      p.homeT = (p.homeT ?? 0) - STEP;
      let best: FighterState | null = null;
      let bestD = Infinity;
      for (const o of state.fighters) {
        if (o.id === p.owner || o.respawn > 0 || o.stocks <= 0) continue;
        const dd = Math.hypot(o.x + o.w / 2 - p.x, o.y + o.h / 2 - p.y);
        if (dd < bestD) { bestD = dd; best = o; }
      }
      if (best) {
        const speed = Math.hypot(p.vx, p.vy) || 520;
        const curA = Math.atan2(p.vy, p.vx);
        const wantA = Math.atan2(best.y + best.h / 2 - p.y, best.x + best.w / 2 - p.x);
        let diff = wantA - curA;
        while (diff > Math.PI) diff -= 2 * Math.PI;
        while (diff < -Math.PI) diff += 2 * Math.PI;
        const maxTurn = 1.5 * STEP;
        const turn = Math.max(-maxTurn, Math.min(maxTurn, diff));
        const na = curA + turn;
        p.vx = Math.cos(na) * speed;
        p.vy = Math.sin(na) * speed;
      }
    }
    // ヨッシーのタマゴのバウンド (NEW_CHARS N6): 落下中に足場の上面を
    // 横切ったら跳ねる (vy ×−0.8、最大 2 回、|vy| ≤ 560 のときだけ)。
    if (p.kind === "egg" && p.vy > 0 && (p.bounces ?? 0) < 2 && Math.abs(p.vy) <= 560) {
      for (const pl of state.platforms) {
        if (p.x > pl.x && p.x < pl.x + pl.w && prevY <= pl.y && p.y >= pl.y) {
          p.y = pl.y;
          p.vy = -p.vy * 0.8;
          p.bounces = (p.bounces ?? 0) + 1;
          break;
        }
      }
    }
    // マリオのファイアボールのバウンド (C-MA2。本家): 地面で跳ね、数回跳ねて消える。
    // タマゴの処理の流用 (vy ×−0.8、最大 3 回)。本家の正確な回数は出典がないため 3 回とする。
    if (p.kind === "fireball" && p.vy > 0 && (p.bounces ?? 0) < 3 && Math.abs(p.vy) <= 560) {
      for (const pl of state.platforms) {
        if (p.x > pl.x && p.x < pl.x + pl.w && prevY <= pl.y && p.y >= pl.y) {
          p.y = pl.y;
          p.vy = -p.vy * 0.8;
          p.bounces = (p.bounces ?? 0) + 1;
          break;
        }
      }
    }
    // でんきショックの地上滑走 (P-9。本家: 地面を走る電気の玉。UFD F19-118)。
    // ファイアボールの上面横切り判定を流用し、上面に到達した瞬間に滑走へ移行する。
    // 滑走中は y = 足場上面に固定・vy = 0・重力 0。壁判定は p.y > pl.y (厳密) のため
    // y == pl.y では消えない。端を外れたら重力 500 に復帰して落下する。
    // oneWay 足場も対象 (ファイアボールと同条件。壁判定は oneWay を飛ばすが、
    // バウンド/滑走の上面判定は oneWay を含む全足場を走査する)。
    if (p.kind === "thunderJolt" && p.vy > 0 && !p.sliding) {
      for (const pl of state.platforms) {
        if (p.x > pl.x && p.x < pl.x + pl.w && prevY <= pl.y && p.y >= pl.y) {
          p.y = pl.y;
          p.vy = 0;
          p.gravity = 0;
          p.sliding = true;
          break;
        }
      }
    } else if (p.kind === "thunderJolt" && p.sliding) {
      // 滑走中: 足場の上にいるか確認。外れたら重力復帰 (落下し、再び上面に触れれば再滑走する)。
      let onPlatform = false;
      for (const pl of state.platforms) {
        if (p.x > pl.x && p.x < pl.x + pl.w && Math.abs(p.y - pl.y) < 1) { onPlatform = true; break; }
      }
      if (!onPlatform) { p.gravity = 500; p.sliding = false; }
    }
    // 砲弾の着地 (196Z3 2-3。本家: 床に着くと約 30F 後に消える)。
    // 落下モードで足場の上面に着いたら静止し、寿命を 0.5 秒に詰める。
    if (p.kind === "cannonball" && p.falling && !p.landed && p.vy >= 0) {
      for (const pl of state.platforms) {
        if (pl.oneWay) continue;
        if (p.x > pl.x && p.x < pl.x + pl.w && prevY <= pl.y && p.y >= pl.y) {
          p.y = pl.y;
          p.vx = 0;
          p.vy = 0;
          p.landed = true;
          p.life = Math.min(p.life, 0.5);
          break;
        }
      }
    }
    if (p.kind === "bomb" && p.fuse != null && p.fuse <= 0) {
      explodeBomb(state, p);
      p.life = 0;
      continue;
    }
    // ヨッシーのタマゴは寿命切れで爆発する (NEW_CHARS N6)。
    if (p.kind === "egg" && p.life <= 0) {
      explodeEgg(state, p);
      continue;
    }
    // フレアの火の玉が寿命切れ (最大射程) でも爆発する (本家: 射程の果てで爆発)。
    if ((p.kind === "flare" || p.kind === "megaflare" || p.kind === "gigaflare") && p.explodeStages && p.explodeIdx == null && p.life <= 0) {
      p.explodeIdx = 0;
      p.explodeT0 = state.fightTime;
      p.explodeAt = state.fightTime + (p.explodeStages[0].delayF / 60);
      p.explodeX = p.x; p.explodeY = p.y;
      p.vx = 0; p.vy = 0; p.radius = 0; p.reflectable = false;
      p.life = 0.5;
    }
    if (p.life <= 0) continue;
    // ケープ / リフレクターで跳ね返す
    for (const f of state.fighters) {
      if (f.id === p.owner || f.respawn > 0 || !f.attack || !p.reflectable) continue;
      const beh = f.attack.behavior;
      // ダブルダッシュアタック (K-NEW-3): F7-17 で飛び道具を反射する (def の reflectWindow)。
      // アームローター (R.O.B. 横B): F13-35 (連打で F13-60) で飛び道具を反射する (def の reflectWindow)。
      // テトラカーン (ジョーカー アルセーヌ版下B): マカラカーンとして飛び道具を
      // 反射する (def の reflectWindow F1-29・倍率 1.6/1.9)。
      if (beh !== "cape" && beh !== "reflector" && beh !== "armRotor" && beh !== "tetrakarn" && f.attack.kind !== "doubleDashAttack") continue;
      const def = attackDefOf(f, f.attack.kind);
      // 反射窓 (C-MA3): ケープは反射 F9-20・接触 F12-14 で窓が違う。
      // reflectWindow があればそちらを使い、なければ技の判定窓。
      const rw = def.reflectWindow;
      const inReflect = rw ? (f.attack.t >= rw[0] && f.attack.t <= rw[1]) : (f.attack.t >= def.startup && f.attack.t <= def.startup + def.active);
      if (!inReflect) continue;
      const cx = f.x + f.w / 2;
      const cy = f.y + f.h * 0.42;
      const dx = p.x - cx;
      const dy = p.y - cy;
      // マリオのケープは前方のみ (本家と同じ)。フォックスのリフレクターは全方位。
      if (beh === "cape" && Math.sign(dx) !== f.facing) continue;
      if (dx * dx + dy * dy < 90 * 90) {
        // 反射倍率 (C-MA4): 技別に持つ。ケープはダメージ 1.5・速度 1.0・寿命 0.75・
        // 上限 50%。未指定時は汎用 (ダメージ 1.5・横 1.3/縦 0.5・寿命 min 2.5 秒)。
        // 上限を超える弾は反射できない。
        if (def.reflectMaxDmg != null && p.damage > def.reflectMaxDmg) continue;
        p.owner = f.id;
        // tempo P0-3: 反射された弾は、反射後のヒットを反射した側の命中率に数えない。
        p.reflected = true;
        // C-N1: フォックスのリフレクターは反射すると技が 20F 延長される
        // (本家 SmashWiki Fox/Down special)。延長中だけジャンプキャンセル可。
        if (beh === "reflector" && f.charId === "fox") f.reflectExtendT = 20 / 60;
        if (def.reflectSpeedMult != null) {
          p.vx = -p.vx * def.reflectSpeedMult;
          p.vy = -p.vy * def.reflectSpeedMult;
        } else {
          p.vx = -p.vx * 1.3;
          if (Math.abs(p.vx) < 200) p.vx = (p.x >= cx ? 1 : -1) * 400;
          p.vy = -p.vy * 0.5;
        }
        p.damage *= def.reflectDmgMult ?? 1.5;
        p.life = def.reflectLifeMult != null ? p.life * def.reflectLifeMult : Math.min(p.life, 2.5);
        p.returning = false;
      }
    }
    // ファイターに当たる
    for (const f of state.fighters) {
      if (f.id === p.owner && !p.hitsOwner) continue;
      if (f.respawn > 0 || f.invuln > 0 || f.stocks <= 0) continue;
      // ハイリアの盾 (C-L13。本家): リンクが立ち・歩き・しゃがみ中に正面から
      // 飛んでくる飛び道具を盾で防ぐ (ダメージなし)。攻撃中・ダッシュ中・
      // シールド中・ヒットストゥン中は防がない。自分の飛び道具は防がない。
      // 盾の胴体ゾーン (上下 20px を除く) に当たった弾だけ防ぐ。
      // ボムの接触分岐より前に置く (ボムも盾で防げる。本家通り)。
      if (f.charId === "link" && f.id !== p.owner && !f.attack && f.grounded && !f.dashing && f.hitstun <= 0 && !f.shielding && p.kind !== "bullet") {
        const cx = f.x + f.w / 2;
        if (Math.sign(p.x - cx) === f.facing && f.y + 20 <= p.y && p.y <= f.y + f.h - 20 && circleHitsBox(p.x, p.y, p.radius, f)) {
          p.life = 0;
          break;
        }
      }
      if (p.kind === "bomb") {
        // 爆弾は接触したときにだけ爆発する。以前は距離チェックなしで即 explodeBomb
        // していたため、リンクの下Bもクルールの砲弾も投げた瞬間にその場で爆発していた。
        // リンクのリモートボム (C-L2。本家): 接触では爆発せず、投げヒット 1% で
        // 跳ね返る。持ち主への接触ヒットはない (爆発だけが持ち主に当たる)。
        // サムスのボムは従来通り接触で爆発する。
        if (circleHitsBox(p.x, p.y, p.radius, f)) {
          const ownerF = state.fighters.find((o) => o.id === p.owner);
          if (ownerF?.charId === "link" && f.id !== p.owner) {
            p.hitIds = p.hitIds ?? [];
            if (!p.hitIds.includes(f.id)) {
              p.hitIds.push(f.id);
              // 投げヒット 1.0%・ヒットラグ 0.6倍。BKB 10 / KBG 100 を
              // 換算 (ftilt 換算式: baseKb 224 / growthKb 0.75)。
              applyHit(state, ownerF, f, {
                damage: 1, baseKb: 224, growthKb: 0.75, lift: 60,
                dir: p.vx >= 0 ? 1 : -1, x: p.x, y: p.y, heavy: false,
                hitlagMult: 0.6, angleDeg: 361, staleKind: p.staleKind,
                fromProjectile: true,
              });
              // tempo P0-3: リンクのリモートボムの投げヒット (1%) も命中率に数える (1 発につき 1 回まで)。
              if (!p.hitCounted && !p.reflected) { p.hitCounted = true; ownerF.attacksHit += 1; }
            }
            // 跳ね返る (速度を反転・減衰させ、上へ少し弾く)。
            p.vx = -p.vx * 0.5;
            p.vy = -Math.abs(p.vy) * 0.5 - 120;
            continue;
          }
          if (f.id === p.owner) continue;
          // 0506 NEW15: サムスボムの接触 4% (361°・BKB 22/KBG 45 → 166/1.02)。
          // 本家は接触の 1F 後に爆発するため、同ティックの 4%+5% は 1F 近似。
          // 信管切れの爆発 (接触なし) には接触 4% は付かない。
          if (ownerF?.charId === "samus") {
            const cdx = f.x + f.w / 2 - p.x;
            applyHit(state, ownerF, f, {
              damage: 4, baseKb: 166, growthKb: 1.02, lift: 60,
              dir: cdx >= 0 ? 1 : -1, x: p.x, y: p.y, heavy: false,
              angleDeg: 361, staleKind: "downB", fromProjectile: true,
            });
          }
          explodeBomb(state, p);
          p.life = 0;
          break;
        }
        continue;
      }
      // 飛び道具の判定は円 vs 判定ボックス。中心間距離だと横方向に 12px ほど
      // 早く当たる (体の半幅 27px の代わりに身長の半分 39px を使っていた)。
      // S-2106-20(a): パリィ窓中はフルシールドバブル越しのヒットも検出する
      // (弾がバブルに触れればパリィになる)。
      if (circleHitsBox(p.x, p.y, p.radius, f) || parryBubbleHit(f, p.x, p.y, p.radius)) {
        // 王冠は飛びながら当たる (本家: 飛び道具ではなくヒットボックスを出す実体)。
        // 同じ相手には 1 投げにつき 1 回だけ当て、飛び続ける。
        if (p.kind === "crown") {
          p.hitIds = p.hitIds ?? [];
          if (p.hitIds.includes(f.id)) continue;
          p.hitIds.push(f.id);
        }
        // 砲弾は同じ相手に 1 回だけ当たる (落下モードで同じ相手に複数回当たらないよう)。
        if (p.kind === "cannonball") {
          p.hitIds = p.hitIds ?? [];
          if (p.hitIds.includes(f.id)) continue;
          p.hitIds.push(f.id);
        }
        // ブーメラン (C-L1。本家): 往路・復路で別々に当たる。命中しても消えない。
        // 段 (クリーン/後半/戻り) ごとにダメージが違い、同じ相手には各段 1 回だけ当たる。
        if (p.kind === "boomerang") {
          const phase = boomerangPhase(p);
          p.hitIds = p.hitIds ?? [];
          const key = f.id * 4 + phase;
          if (p.hitIds.includes(key)) continue;
          p.hitIds.push(key);
        }
        // 貫通 (K-NEW-10。デビルブラスター。本家: 複数の相手を貫通する。
        // 同じ相手には 1 発につき 1 回だけ当たる)。
        if (p.pierce) {
          p.hitIds = p.hitIds ?? [];
          if (p.hitIds.includes(f.id)) continue;
          p.hitIds.push(f.id);
        }
        const owner = state.fighters.find((o) => o.id === p.owner) ?? f;
        // ファイアボールの距離減衰 (C-MA2。本家: 近 5% / 遠 4%。発生位置から
        // 250px 以上で 0.8 倍。反射後も比率は同じ。しきい値は近似値（未確認）)。
        // フォックスのブラスターの距離減衰 (MOVE_ASSIGN P1-19 / F-NEW-2。本家:
        // クリーン 3.0% (0〜40px) / 中間 2.0% (40〜330px) / 後半 1.4% (330px〜)。
        // 旧は 300px 以上で 1.4% の単一しきい値で、中間の 2.0% ゾーンがなかった)。
        // カズヤのデビルブラスター (同じ blaster 弾・11%) には減衰しない。
        // ブーメランは段別ダメージ (C-L1)。
        // でんきショックの二段階減衰 (P-18。本家 SmashWiki: 6% (最初)・5% (中間)・4% (後半)、空中発射は 4.8%)。
        // しきい値 275/550px (C-0506-NEW3。UFD の窓 F19-52/53-85/86-114 から換算:
        // 発生 F19 から 33F/66F 後、弾速 500px/s で 275/550px。旧 250/500px は
        // 3F/6F 早かった。旧コメントの「500px は暫定・要実測」はこの換算で更新する。)
        const joltDist = Math.abs(p.x - (p.spawnX ?? p.x));
        const joltDmg = p.airFired === true ? p.damage * 0.8 : p.damage * (joltDist < 275 ? 1 : joltDist < 550 ? 5 / 6 : 4 / 6);
        const foxBlasterDist = Math.abs(p.x - (p.spawnX ?? p.x));
        const foxBlasterDmg = foxBlasterDist < 40 ? p.damage : foxBlasterDist < 330 ? 2.0 : 1.4;
        // ジョーカー ガンの距離減衰 (本家: 近/中/遠でダメージが変わる)。
        // しきい値 200/500px は未確認の仮置き (TODO)。
        const bulletDist = Math.abs(p.x - (p.spawnX ?? p.x));
        const bulletDmg = p.kind === "bullet" ? (bulletDist < 200 ? p.damage : bulletDist < 500 ? (p.dmgMid ?? p.damage) : (p.dmgFar ?? p.damage)) : p.damage;
        // シャドウフレアのサージ 2 段ダメージ (C-2106-NEW17): 発生位置から
        // 150px 以内は近 (damage)、それ以上は遠 (dmgFar)。150px は仮置き。
        const flareDist = Math.abs(p.x - (p.spawnX ?? p.x));
        const shadowFlareDmg = p.kind === "shadowFlare" ? (flareDist < 150 ? p.damage : (p.dmgFar ?? p.damage)) : p.damage;
        const fbDmg = p.kind === "fireball" ? p.damage * (Math.abs(p.x - (p.spawnX ?? p.x)) >= 250 ? 0.8 : 1) : p.kind === "thunderJolt" ? joltDmg : p.kind === "blaster" && owner.charId === "fox" ? foxBlasterDmg : p.kind === "boomerang" ? boomerangDamage(p) : p.kind === "bullet" ? bulletDmg : p.kind === "shadowFlare" ? shadowFlareDmg : p.damage; // P-5: サンダージョルト遠 4.8% (6% x 0.8)。距離しきい値は 275/550px (C-0506-NEW3)。ファイアボールの 250px とは別値。
        // C-NEW-11: かみなりの自己ヒットは本家 0% (ダメージなし)。applyHit を呼ばず、
        // 総F短縮 (86F→74F) と F34 衝撃波・無敵の予約だけ行い、弾は当たったものとして消す。
        // 自己ヒット込みの総F (本家) のため、空中版 (既に総 74F) でも無条件設定で無害。
        if (p.kind === "thunderBolt" && f.id === p.owner) {
          if (owner.attack?.kind === "downB") {
            owner.attack.thunderSelfHit = true;
            owner.attack.totalOverride = 74 / 60;
          }
          p.life = 0;
          break;
        }
        // 雲の近く (±75px) で当たったらメテオになる (本家。UFD: メテオは F13-15。雷の速度 25px/F × 3F = 75px。C-NEW-36。旧 ±120px は約 4.8F 分で広すぎた)。自己ヒットは上で処理済み。
        const boltMeteor = p.kind === "thunderBolt" && p.cloudY != null && Math.abs((f.y + f.h / 2) - p.cloudY) < 75;
        applyHit(state, owner, f, {
          damage: boltMeteor ? 6 : fbDmg, baseKb: p.baseKb, growthKb: p.growthKb, lift: p.lift,
          dir: p.vx >= 0 ? 1 : -1, x: p.x, y: p.y, heavy: fbDmg >= 12, electric: !!p.electric,
          effect: p.effect,
          // 吹っ飛び角度 (砲弾 60° など。未指定時は既定 33.7° + lift)。
          angleDeg: p.angleDeg,
          // シールドストゥン倍率 m (196Z3 5-2)。
          shieldstunMult: p.shieldstunMult,
          // ファイアボールのヒットラグ倍率 0.6 (C-MA2)。
          hitlagMult: p.hitlagMult,
          // かみなりの自己ヒット (F13-15 / F21-23) はメテオ 270° (本家 UFD §14-5)。
          // エンジンの雷は 1 本の弾しかないため、自己ヒット全体をメテオにする。
          // §4: 雲の判定もメテオ (本家)。相手が雲 (cloudY) の近く (±75px。
          // UFD: メテオは F13-15。雷の速度 25px/F × 3F。C-NEW-36) で当たったらメテオになる。
          spike: boltMeteor,
          fixedKb: boltMeteor ? 125 : undefined,
          staleKind: p.staleKind,
          // 飛び道具からのヒット (マルスのカウンターは飛び道具には反応しない。N2)。
          // シールド削りボーナス (スーパーミサイル 15。N9)。
          fromProjectile: true,
          // 直接飛び道具 (S-DP1): カービィのファイナルカッターの波とクルールの王冠が true (C-KR1c)。
          directProjectile: p.direct,
          // ジョーカー ガンの弾は間接攻撃 (本家: Indirect)。パリィ時は防御側 -1F。
          indirect: p.kind === "bullet",
          // アイテム由来のダメージ (王冠のみ。片翼の天使 x1.3 を乗せない)。
          isItem: p.kind === "crown",
          shieldBonus: p.shieldBonus,
          // ひるみなし (C-F5 ブラスター)。かみなりの自己ヒットは C-NEW-11 で
          // applyHit を呼ばない (0%) ため、ここには自己ヒットの分岐はない。
          flinchless: !!p.flinchless,
          // S-2106-12: シールドポーク判定用の判定円半径 (弾の radius)。
          radius: p.radius,
          // S-2106-20(a): バブル越しのパリィ専用ヒット。
          bubbleOnly: !circleHitsBox(p.x, p.y, p.radius, f),
        });
        // tempo P0-3: 飛び道具のヒットを命中率に数える (1 発につき 1 回まで)。
        // 反射された弾・自分へのヒットは数えない (投げた本人の attacksThrown と対応させるため)。
        if (!p.hitCounted && !p.reflected && f.id !== p.owner) { p.hitCounted = true; owner.attacksHit += 1; }
        // (C-NEW-11: かみなりの自己ヒットは上の早期チェックで処理済みのため、ここに P-12 ブロックはない。)
        // フレア (本家): 火の玉が当たったら、その場で爆発段を開始する (接触 3F 後から)。
        if ((p.kind === "flare" || p.kind === "megaflare" || p.kind === "gigaflare") && p.explodeStages && p.explodeIdx == null) {
          p.explodeIdx = 0;
          p.explodeT0 = state.fightTime;
          p.explodeAt = state.fightTime + (p.explodeStages[0].delayF / 60);
          p.explodeX = p.x; p.explodeY = p.y;
          p.vx = 0; p.vy = 0; p.radius = 0; p.reflectable = false;
          p.life = Math.max(p.life, 0.5);
        }
        // エイハ/エイガオン (本家): 弾が当たったら、その場で爆発段を開始する。
        // シールドで受けたときは爆発しない (呪いも付かない)。パリィ時は
        // 適用外 (未実装。TODO)。
        if (p.kind === "eiha" && p.explodeStages && p.explodeIdx == null && !(f.shielding && f.shield > 0)) {
          p.explodeIdx = 0;
          p.explodeT0 = state.fightTime;
          p.explodeAt = state.fightTime + (p.explodeStages[0].delayF / 60);
          p.explodeX = p.x; p.explodeY = p.y;
          p.vx = 0; p.vy = 0; p.radius = 0; p.reflectable = false;
          p.life = Math.max(p.life, 0.5);
          // 呪いを付ける。合計は接触 1% + 爆発 2% (エイガオンは 1+4%) + 呪いで
          // エイハ 11% (1%×8 回・45F 間隔・360F) / エイガオン 17% (1.5%×8 回・
          // 40F 間隔・321F)。エイガオンは多段 (4 段) のため explodeStages の段数で判別する。
          const arseneCurse = p.explodeStages.length > 1;
          f.eihaT = arseneCurse ? 321 / 60 : 360 / 60;
          f.eihaTickT = (arseneCurse ? 40 : 45) / 60;
          f.eihaDmgPerTick = arseneCurse ? 1.5 : 1.0;
          f.eihaIntervalF = arseneCurse ? 40 : 45;
          f.eihaOwnerId = p.owner;
        }
        // シャドウフレア (本家): サージのヒット時にスフィアを付ける (相手 1 人につき最大 5 個)。
        if (p.kind === "shadowFlare" && (p.sphereCount ?? 0) > 0) {
          const cur = f.shadowFlareSpheres.length;
          const add = Math.min(p.sphereCount ?? 0, 5 - cur);
          for (let i = 0; i < add; i++) {
            f.shadowFlareSpheres.push({
              ownerId: p.owner, attachedAt: state.fightTime,
              explodeAt: state.fightTime + 4, nextOrbitAt: state.fightTime + 2, hitsLeft: 2,
            });
          }
          p.sphereCount = 0; // この弾のスフィアは使い切った (2 人目には付かない)
        }
        // 貫通の減衰。pierceDecay がある弾 (デビルブラスター) は本家の
        // 通過回数別の倍率を使う (K-NEW-10b。SmashWiki「Kazuya (SSBU)」:
        // 2人目 0.75倍・3人目 0.5倍。3人目で止まる)。それ以外 (ガン・
        // ロボビーム) は従来通り 0.8 倍/回で減衰させる (未確認の近似)。
        // ガンの距離帯ダメージも同じ割合で減衰させる。
        if (p.pierce) {
          if (p.pierceDecay) {
            const mults = p.pierceDecay;
            const n = p.hitIds?.length ?? 1; // 今当たった相手を含む貫通数
            const idx = Math.min(n - 1, mults.length - 1);
            // damage は今当たった相手への値。基準値 (= 現在値 / 前回までの倍率)
            // から次の倍率で置き換える (反射で変わった基準値にも追従する)。
            const prevMult = n >= 2 ? mults[Math.min(n - 2, mults.length - 1)] : 1;
            const base = p.damage / prevMult;
            p.damage = base * mults[idx];
            if (p.dmgMid != null) p.dmgMid = (p.dmgMid / prevMult) * mults[idx];
            if (p.dmgFar != null) p.dmgFar = (p.dmgFar / prevMult) * mults[idx];
            // 3人目で止まる (本家: 2人を貫通して 3人目で止まる)。倍率表の長さ + 1 人が上限。
            if (n >= mults.length + 1) { p.life = 0; break; }
          } else {
            p.damage *= 0.8; if (p.dmgMid != null) p.dmgMid *= 0.8; if (p.dmgFar != null) p.dmgFar *= 0.8;
          }
        }
        if (p.kind === "cannonball") {
          // 砲弾は相手に当たっても消えず、落下モードへ (196Z3 2-3。本家:
          // 当たると落ちる。判定を維持し、落下ヒット 9% で跳ね返る)。
          if (!p.falling) {
            p.falling = true;
            p.vx *= 0.5;
            p.vy = 0;
            p.gravity = 700;
            p.damage = 9;
            p.baseKb = 227;
            p.growthKb = 2.91;
            p.angleDeg = 60;
            p.life = Math.max(p.life, 0.8);
          }
          break;
        }
        if (p.kind !== "crown" && p.kind !== "boomerang" && !p.pierce && p.explodeIdx == null) {
          p.life = 0;
          break;
        }
      }
    }
    if (p.life <= 0) continue;
    // スティーブの設置物に当たる (本家: ブロック・TNT・トロッコ・作業台は飛び道具で壊せる)。
    if (p.kind !== "thunderBolt") {
      const owner = state.fighters.find((o) => o.id === p.owner);
      if (owner && damageSteveEntity(state, owner, p.x, p.y, p.radius, p.damage)) {
        if (p.kind === "bomb") explodeBomb(state, p);
        else if (p.kind !== "crown") p.life = 0;
      }
    }
    if (p.life <= 0) continue;
    // 壁に当たる (サンダーボルトはすり抜ける)
    if (p.kind !== "thunderBolt") {
      for (const pl of state.platforms) {
        if (pl.oneWay) continue;
        if (p.x > pl.x && p.x < pl.x + pl.w && p.y > pl.y && p.y < pl.y + pl.h) {
          if (p.kind === "bomb") {
            // L-NEW-2: リンクのリモートボムは壁に当たっても爆発しない (本家:
            // 爆発するのは 30秒・火・手動起爆のみ)。壁に当たったら拾える
            // アイテムになる (本家: 投げた爆弾は地面に落ちて誰でも拾える)。
            // bombOwnerId が付いている爆弾 = リンクのリモートボム (誰が投げても
            // Link の爆弾のまま)。サムスのボムには付かないため従来通り爆発する。
            if (p.bombOwnerId != null) {
              spawnBombItem(state, p.bombOwnerId, p.x, Math.max(p.y, pl.y - 4), 0, 0, p.fuse ?? 30);
            } else {
              explodeBomb(state, p);
            }
          }
          // 王冠が固い足場に当たった: 落ちて拾えるアイテムになる (本家と同じ)。
          else if (p.kind === "crown") spawnCrownItem(state, p.crownOwner ?? p.owner, p.x, Math.max(p.y, pl.y - 4), 0, 0);
          // ヨッシーのタマゴは固い足場に当たると爆発する (NEW_CHARS N6)。
          else if (p.kind === "egg") explodeEgg(state, p);
          // 砲弾は壁・足場に当たると落下モードへ (196Z3 2-3。本家: 当たると落ちる)。
          // 足場の上に押し上げ、横速度を落として落下させる (着地で静止する)。
          else if (p.kind === "cannonball" && !p.falling) {
            p.falling = true;
            p.y = pl.y;
            p.vx *= 0.3;
            p.vy = 0;
            p.gravity = 700;
            p.damage = 9;
            p.baseKb = 227;
            p.growthKb = 2.91;
            p.angleDeg = 60;
            p.life = Math.max(p.life, 0.8);
            break;
          }
          p.life = 0;
          break;
        }
      }
    }
    if (p.life <= 0) continue;
    // 王冠が崖外に落ちた: 消えて、持ち主の頭に 12 秒で戻る (本家と同じ)。
    if (p.x < b.left - 100 || p.x > b.right + 100 || p.y < b.top - 100 || p.y > b.bottom + 100) {
      if (p.kind === "crown") {
        const owner = state.fighters.find((f) => f.id === (p.crownOwner ?? p.owner));
        if (owner && owner.charId === "krool" && owner.crown !== "head") {
          owner.crown = "gone";
          owner.crownRespawnT = CROWN_RESPAWN_TIME;
        }
      }
      p.life = 0;
    }
  }
  // ジャイロが消えた (相手に当たった・壁に当たった・寿命切れ): 拾えるアイテムになる
  // (本家と同じ)。投げたジャイロ (gyroThrown) と崖外で消えたものはならない。
  for (const p of state.projectiles) {
    if (p.kind !== "gyro" || p.gyroThrown || p.life > 0) continue;
    if (p.x < b.left - 100 || p.x > b.right + 100 || p.y < b.top - 100 || p.y > b.bottom + 100) continue;
    spawnGyroItem(state, p.owner, p.x, p.y, p.vx * 0.3, 0, p.gyroCharge ?? 0);
  }
  state.projectiles = state.projectiles.filter((p) => p.life > 0);
}

function mainPlatform(state: MatchState): StagePlatform {
  let best = state.platforms[0];
  for (const p of state.platforms) {
    if (!p.oneWay && p.w > best.w) best = p;
  }
  return best;
}

/** 動く足場の現在位置を計算する (fightTime の純粋関数なので決定的)。 */
function platformPosAt(base: StagePlatform, t: number): { x: number; y: number } {
  if (!base.move) return { x: base.x, y: base.y };
  const phase = ((t + (base.move.phase ?? 0)) / base.move.period) * Math.PI * 2;
  const off = Math.sin(phase) * base.move.amp;
  return base.move.axis === "x" ? { x: base.x + off, y: base.y } : { x: base.x, y: base.y + off };
}

/** 動く足場を進め、乗っているファイターを一緒に運ぶ。
    描画側は state.platforms を読むため、見た目と判定は一致する。
    基準は state.basePlatforms (変形で差し替わる) を使う。静的な
    getStage().platforms は変形後に古くなるため使わない。 */
function updateMovingPlatforms(state: MatchState) {
  const base = state.basePlatforms;
  // G-STAGE-NEW1: 夢の泉の左右足場の高さ (本家 SmashWiki「Fountain of Dreams」:
  // ゆっくり独立にランダムに上下し、主足場の下まで沈んで立てなくなることもある)。
  // 8 秒区切り: 5 秒滞留→3 秒で次の高さへ滑らかに移動。目標高さは
  // 310/400/470/540/610 (610 は主足場上面 560 より下 = 沈み切って使えない)。
  // 目標は matchSeed 由来の決定的なハッシュで決める (オンライン同期のため
  // Math.random 不使用)。区間 0 の目標は開始高さ (左 430・右 417。本家通り)。
  const fountainY = (idx: number, t: number): number => {
    const seg = Math.floor(t / 8);
    const target = (s: number): number => {
      if (s <= 0) return base[idx].y + (idx === 2 ? -13 : 0);
      const v = matchHashBit(state.matchSeed, s * 6 + idx * 3)
        + matchHashBit(state.matchSeed, s * 6 + idx * 3 + 1) * 2
        + matchHashBit(state.matchSeed, s * 6 + idx * 3 + 2) * 4;
      return [310, 400, 470, 540, 610][v % 5];
    };
    const y0 = target(seg);
    const inSeg = t - seg * 8;
    if (inSeg < 5) return y0;
    const u = (inSeg - 5) / 3;
    const s = u * u * (3 - 2 * u);
    return y0 + (target(seg + 1) - y0) * s;
  };
  for (let i = 0; i < state.platforms.length; i++) {
    const p = state.platforms[i];
    if (!p.move) continue;
    // S-0306-NEW15: ハザード OFF では移動足場は動かない (本家 Smashboards
    // 「Stage Hazards OFF Guide」: すま村の足場はハザード OFF で静止する)。
    // 停止位置は足場の基準位置 (振動の中心。すま村は中央) とする。停止位置が
    // 中央か初期位置かは出典で未確認のため、中心=基準位置を採用する。
    // ただしすま村は開始時のスライドだけ例外 (G-STAGE-NEW8)。
    let pos: { x: number; y: number };
    if (state.hazardsOn) {
      pos = base[i].move?.pattern === "fountain"
        ? { x: base[i].x, y: fountainY(i, state.fightTime) }
        : platformPosAt(base[i], state.fightTime);
    } else if (state.stageId === "village" && state.fightTime < 3) {
      // G-STAGE-NEW8: すま村ハザード OFF の開始時スライド (本家 SmashWiki
      // 「Smashville」Hazards Off: 動く足場は試合開始時に右から中央へ移動して
      // 止まる)。見た目のみ。停止位置は中央 (現状の基準位置と一致)。開始位置の
      // 正確な座標は出典にないため +300px を暫定値とする。
      const u = Math.min(1, state.fightTime / 3);
      const ease = 1 - Math.pow(1 - u, 3);
      pos = { x: base[i].x + 300 * (1 - ease), y: base[i].y };
    } else {
      pos = { x: base[i].x, y: base[i].y };
    }
    const dx = pos.x - p.x;
    const dy = pos.y - p.y;
    if (dx === 0 && dy === 0) continue;
    p.x = pos.x;
    p.y = pos.y;
    for (const f of state.fighters) {
      if (f.grounded && f.groundPlatform === i) {
        f.x += dx;
        f.y += dy;
      }
    }
    // G-STAGE-NEW1: 沈み切った足場 (上面が主足場上面より下) に乗っていた
    // ファイターは主足場へ移す。沈んだ足場に残すと主足場の固体に埋まり、
    // 壁押し出しで横へ弾かれてしまうため。主足場の上面は mainPlatform().y。
    if (state.stageId === "harbor" && p.y > mainPlatform(state).y) {
      const main = mainPlatform(state);
      const mainIdx = state.platforms.indexOf(main);
      for (const f of state.fighters) {
        if (f.grounded && f.groundPlatform === i) {
          f.y = main.y - f.h;
          f.vy = 0;
          f.groundPlatform = mainIdx;
        }
      }
    }
  }
}

/** 足場一覧が一致するか (UI の Ω/戦場化フォーム検出用)。長さ・位置・サイズ・
    すり抜け・move の有無を全て比べる。主足場だけでは T&C の戦場化フォーム
    (基本形と同じ [主+3足場]・主足場同一) を見分けられないため。 */
function samePlatforms(a: StagePlatform[], b: StagePlatform[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x.x !== y.x || x.y !== y.y || x.w !== y.w || x.h !== y.h || x.oneWay !== y.oneWay) return false;
    // S-0306-NEW7: 足場の種別も比べる (kind が違うフォームは別物として扱う)。
    if ((x.kind ?? (x.oneWay ? "soft" : "hard")) !== (y.kind ?? (y.oneWay ? "soft" : "hard"))) return false;
    if (!!x.move !== !!y.move) return false;
  }
  return true;
}

/** 時刻 t (秒) における変形フォーム。null = 基本形。
    サイクルは「forms + 基本形」で繰り返す (T&C は Town → 移動 → City → 移動 →
    Town …、PS2 は基本形 60秒 → 4フォーム → 基本形 60秒 …)。 */
function transformFormAt(tr: StageTransform, t: number): StageTransformForm | null {
  if (t < tr.baseDur) return null;
  let cycleDur = tr.baseDur;
  for (const f of tr.forms) cycleDur += f.dur;
  let rem = (t - tr.baseDur) % cycleDur;
  for (const f of tr.forms) {
    if (rem < f.dur) return f;
    rem -= f.dur;
  }
  return null;
}

/** 風の向き (ドリーランド)。-1 = 左向き、0 = 無風、+1 = 右向き。
    G-STAGE-NEW2 (本家 SmashWiki「List of tips (SSBU)/Stages」: 人数の多い側へ
    吹く。同数ならランダム)。サイクル開始時に左右のファイター数を数えて決め、
    サイクル中はラッチする (途中で人数が変わっても向きは変わらない)。
    同数時は matchSeed 由来の決定的なハッシュ (オンライン同期のため)。 */
/** 試合シードの導出 (S-NEW28/29。決定論的)。stageId・キャラ・プレイヤー名・
    ストック・制限時間・体力を FNV-1a ハッシュして 32bit 整数にする。
    オンライン両端で同じ値になる (同じ試合設定なら同じシード)。将来サーバーが
    明示シードを渡せばそちらを使う (createMatch の matchSeed)。 */
function deriveMatchSeed(parts: string[]): number {
  let h = 0x811c9dc5;
  const s = parts.join("|");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
/** シード付きハッシュビット (S-NEW28/29)。seed と番号から 0/1 を決定的に返す。
    風向き・電気形態の足場の左右に使う。 */
function matchHashBit(seed: number, n: number): number {
  let h = seed ^ Math.imul(n + 1, 0x9e3779b1);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return (h >>> 31) & 1;
}

function windAt(state: MatchState): number {
  const stage = getStage(state.stageId);
  const w = stage.wind;
  if (!w) return 0;
  const t = state.fightTime;
  const cyc = Math.floor(t / w.period);
  const ph = t - cyc * w.period;
  if (ph >= w.blowDur) return 0;
  if (state.windCycle !== cyc) {
    state.windCycle = cyc;
    // ステージ中央 (主足場の中心 640) で左右に分ける。復活中・脱落中は数えない。
    let left = 0;
    let right = 0;
    for (const f of state.fighters) {
      if (f.stocks <= 0 || f.respawn > 0) continue;
      if (f.x + f.w / 2 < 640) left++;
      else right++;
    }
    // 人数の多い側へ吹く (左が多ければ左向き -1)。
    state.windDirLatched = left > right ? -1 : right > left ? 1 : (matchHashBit(state.matchSeed, cyc) === 0 ? -1 : 1);
  }
  return state.windDirLatched;
}

/** ステージ変形を進める (tickOnce の先頭で updateMovingPlatforms の前に呼ぶ)。
    初回ティックで UI の Ω/戦場化フォーム適用を検出し (state.platforms が
    basePlatforms と違えば変形を無効化する)、フォーム境界で足場を差し替える。
    すり抜け足場に乗っていたファイターは一旦浮かせて落とし直す (主足場の
    ファイターはそのまま。足場が同じ位置に残る場合は次ティックで即着地する)。
    fightTime の純粋関数なので決定的。 */
function updateStageTransform(state: MatchState) {
  const stage = getStage(state.stageId);
  const tr = stage.transform;
  if (!tr) return;
  // S-2211-03 / G-STAGE-NEW6: ステージハザード OFF の扱いはステージで違う (本家)。
  // PS2 は変形しない (SmashWiki「Pokémon Stadium 2」Hazards Off: 基本形のまま)。
  // T&C は変形が続く (Smashboards「Stage Changes When Hazard Toggle is On」:
  // 街と町の間の移動は続き、足場の常時運動だけ止まる)。足場の move 停止は
  // updateMovingPlatforms 側で既に行っている。
  if (!state.hazardsOn && state.stageId !== "skyline") return;
  if (state.transformDisabled) return;
  if (!state.transformInitDone) {
    state.transformInitDone = true;
    if (!samePlatforms(state.platforms, state.basePlatforms)) {
      state.transformDisabled = true;
      return;
    }
  }
  const form = transformFormAt(tr, state.fightTime);
  const formId = form ? form.id : null;
  state.stageFrictionMult = form?.frictionMult ?? 1;
  if (formId === state.transformForm) return;
  // S-NEW29 / G-STAGE-NEW9: PS2 電気形態の 3 つ目足場は、入るたびに
  // 「左コンベア上・右コンベア上・中央のはるか上」のいずれかに現れる
  // (本家 SmashWiki「Pokémon Stadium 2」。本家はランダム)。シード付きハッシュで
  // 決定的に決める。はるか上は x=557・y=210 (暫定値。出典に数値なし)。
  // 右コンベア上は左 (x=339, y=414) を右 (x=775) へ移す (主足場中心 640 に対して
  // 対称。ice 形態の両側と同じ値)。入場時のみ決め、滞在中は不変。
  // 変形サイクル自体は決定的 (transformFormAt は fightTime の純粋関数)。
  let plats = form ? form.platforms : stage.platforms;
  if (formId === "electric") {
    const high = matchHashBit(state.matchSeed, state.transformElectricCount * 2) === 1;
    const right = matchHashBit(state.matchSeed, state.transformElectricCount * 2 + 1) === 1;
    state.transformElectricCount += 1;
    if (high) {
      plats = plats.map((p) => (p.x === 339 && p.y === 414 ? { ...p, x: 557, y: 210 } : p));
    } else if (right) {
      plats = plats.map((p) => (p.x === 339 && p.y === 414 ? { ...p, x: 775 } : p));
    }
  }
  state.platforms = plats.map((p) => ({ ...p }));
  state.basePlatforms = plats.map((p) => ({ ...p }));
  const mainIdx = state.platforms.indexOf(mainPlatform(state));
  for (const f of state.fighters) {
    if (f.grounded && f.groundPlatform !== mainIdx) {
      f.grounded = false;
      f.groundPlatform = -1;
    }
  }
  state.transformForm = formId;
}

/** ステージの環境効果 (風・コンベア) を適用する (tickOnce の末尾で呼ぶ)。
    床が運ぶものは位置を直接ずらす (速度で寄せると地上トラクション
    (2400) に負けて流れないため)。空中の風だけは速度で寄せる。
    風 (ドリーランド): 地上は 40px/s でゆっくり流される (5秒で 200px)。
    風はがけで止まる (場外は無風・がけつかまり中も無風)。地上は主足場の
    端で止まり、がけから押し落とされない (下段すり抜け足場からは落とされる)。
    空中は ±180px/s へ 700px/s² で寄せる (空中摩擦 380 より強い)。
    最上段の足場にいるファイターは風を受けない (本家 SSB4 仕様)。
    コンベア (PS2 Electric): 主足場の両端ゾーンにいる地上のファイターを
    外向き 300px/s で運ぶ (歩行 410px/s で逆らえる)。 */
// ブリンスタの酸の平常水面 (描画の溶岩プールと同じ y)。
const ACID_SURFACE_Y = 668;
// 酸の上昇ピーク (px) のローテーション: low 600 (主足場の下・穴落ち/復帰のみ)
// → mid 500 (主足場を覆う) → high 340 (横足場の上・最上段 306 の下)
// → mid 500。本家: めったに最高まで上がらない (SmashWiki「Brinstar」)。
const ACID_PEAKS = [600, 500, 340, 500];
// 各ピーク後の休止 (秒)。本家: 上昇→しばらく滞留→下降→しばらく休止。
const ACID_IDLES = [20, 16, 24, 18];
const ACID_FIRST_RISE = 25; // 初回上昇までの時間 (秒)
const ACID_DAMAGE = 14; // 酸のダメージ % (本家は 14% 前後・未確定のため近似値)

/** ブリンスタの酸 (196Z3 6-10 P2。本家: 地震の後に酸が上昇・滞留・下降を
    繰り返す。触れると 14%・上へのふっとび (本家は「中〜大の上ふっとび」)。
    上昇中は下ブラストへの落下を酸が受け止める (本家通り: 落ちてきた相手は
    酸に触れて上に打ち上げられる)。ハザード OFF では酸は上昇せず idle のまま (S-2211-03-A:
    hazardsOn ゲート。1906)。
    サイクルは決定論的 (オンライン同期のため Math.random 不使用)。
    フェーズ: idle (休止) → quake (地震 2 秒・画面振動) → rise (上昇 4 秒)
    → hold (滞留 3 秒) → fall (下降 4 秒) → idle。 */
function updateAcid(state: MatchState): void {
  if (state.stageId !== "forge") return;
  // S-2211-03-A: ハザード OFF では酸を止める (本家: ハザード OFF でブリンスタの
  // 酸は出ない)。進行中の酸も水面まで下げて止め、ヒット判定も行わない。
  if (!state.hazardsOn) {
    state.acidPhase = "idle";
    state.acidT = 0;
    state.acidY = ACID_SURFACE_Y;
    return;
  }
  for (const f of state.fighters) {
    if (f.acidHitT > 0) f.acidHitT -= STEP;
  }
  switch (state.acidPhase) {
    case "idle": {
      state.acidNextRise -= STEP;
      if (state.acidNextRise <= 0) {
        state.acidPhase = "quake";
        state.acidT = 0;
        state.acidPeakY = ACID_PEAKS[state.acidCycle % ACID_PEAKS.length];
        state.shake = 1;
        state.shakeKind = "quake";
      }
      break;
    }
    case "quake": {
      state.acidT += STEP;
      state.shake = 1;
      state.shakeKind = "quake";
      if (state.acidT >= 2) { state.acidPhase = "rise"; state.acidT = 0; }
      break;
    }
    case "rise": {
      state.acidT += STEP;
      const p = Math.min(1, state.acidT / 4);
      state.acidY = ACID_SURFACE_Y + (state.acidPeakY - ACID_SURFACE_Y) * p;
      if (state.acidT >= 4) { state.acidPhase = "hold"; state.acidT = 0; }
      break;
    }
    case "hold": {
      state.acidT += STEP;
      if (state.acidT >= 3) { state.acidPhase = "fall"; state.acidT = 0; }
      break;
    }
    case "fall": {
      state.acidT += STEP;
      const p = Math.min(1, state.acidT / 4);
      state.acidY = state.acidPeakY + (ACID_SURFACE_Y - state.acidPeakY) * p;
      if (state.acidT >= 4) {
        state.acidPhase = "idle";
        state.acidT = 0;
        state.acidY = ACID_SURFACE_Y;
        state.acidCycle += 1;
        state.acidNextRise = ACID_IDLES[state.acidCycle % ACID_IDLES.length];
      }
      break;
    }
  }
  // 酸のヒット (上昇・滞留・下降中に水面へ触れたファイター)。
  // 判定は足 (f.y + f.h) が水面より下にあること。酸は水面から下へ広がる。
  if (state.acidPhase !== "idle" && state.acidPhase !== "quake" && state.acidY < ACID_SURFACE_Y) {
    for (const f of state.fighters) {
      if (f.stocks <= 0 || f.respawn > 0 || f.acidHitT > 0) continue;
      if (f.y + f.h > state.acidY) {
        f.acidHitT = 1;
        f.damage = Math.min(999, f.damage + ACID_DAMAGE);
        // 上へのふっとび (% が上がるほど強く。近似値)。
        f.vy = -(700 + f.damage * 6.5);
        f.vx = 0;
        f.grounded = false;
        f.hitstun = Math.max(f.hitstun, 0.35);
        f.flashing = Math.max(f.flashing, 0.15);
        f.tumble = false;
      }
    }
  }
}

function applyStageEffects(state: MatchState) {
  const stage = getStage(state.stageId);
  // S-2211-03: ステージハザード OFF なら風もコンベアも止める (変形フォームを
  // 読まないことでコンベアも無効化する)。本家でもステージによって OFF の
  // 効き方が違うため、xcord の対象は変形と風の 2 箇所のみ。
  const wind = state.hazardsOn ? windAt(state) : 0;
  state.windDir = wind;
  // G-STAGE-NEW11: 風船 (本家 SmashWiki「Smashville」「Town and City」:
  // 小さな赤い風船がときどき漂い、1 回の攻撃で割れる)。見た目のみ。
  // アイテム・食べ物は付けない (アイテム自体が未実装のため)。
  // ハザード OFF では出ない (本家 Hazards Off: 風船は出ず)。
  // 出現は 20 秒ごとの決定的な抽選 (matchSeed 由来。オンライン同期のため)。
  if (!state.balloons) state.balloons = [];
  if (state.balloonCycle == null) state.balloonCycle = -1;
  if (state.hazardsOn && (state.stageId === "village" || state.stageId === "skyline")) {
    const bCycle = Math.floor(state.fightTime / 20);
    if (bCycle !== state.balloonCycle) {
      state.balloonCycle = bCycle;
      if (state.balloons.length === 0) {
        const v3 = matchHashBit(state.matchSeed, bCycle * 3)
          + matchHashBit(state.matchSeed, bCycle * 3 + 1) * 2
          + matchHashBit(state.matchSeed, bCycle * 3 + 2) * 4;
        state.balloons.push({
          x: 300 + v3 * 70,
          y: 230 + (v3 % 3) * 35,
          vx: matchHashBit(state.matchSeed, bCycle * 3 + 3) === 0 ? -22 : 22,
          t: 0,
          id: bCycle,
        });
      }
    }
    for (const b of state.balloons) {
      b.t += STEP;
      b.x += b.vx * STEP;
      b.y += Math.sin(b.t * 1.5) * 6 * STEP;
    }
    state.balloons = state.balloons.filter((b) => b.t < 14 && b.x > -60 && b.x < 1340);
    // 攻撃の判定円に触れたら割れる (1 回の攻撃で割れる。本家通り)。
    if (state.balloons.length > 0) {
      const boxes = getActiveHitboxes(state);
      if (boxes.length > 0) {
        state.balloons = state.balloons.filter((b) => {
          for (const hb of boxes) {
            const dx = b.x - hb.x;
            const dy = b.y - hb.y;
            if (dx * dx + dy * dy < (hb.radius + 24) * (hb.radius + 24)) return false;
          }
          return true;
        });
      }
    }
  }
  const tr = stage.transform;
  const form = tr && state.hazardsOn ? transformFormAt(tr, state.fightTime) : null;
  if (wind === 0 && !form?.conveyor) return;
  let topPlatIdx = -1;
  let topY = Infinity;
  for (let i = 0; i < state.platforms.length; i++) {
    const p = state.platforms[i];
    if (p.oneWay && p.y < topY) {
      topY = p.y;
      topPlatIdx = i;
    }
  }
  const main = mainPlatform(state);
  const mainIdx = state.platforms.indexOf(main);
  for (const f of state.fighters) {
    if (f.stocks <= 0 || f.respawn > 0) continue;
    if (wind !== 0 && !(f.grounded && f.groundPlatform === topPlatIdx) && !f.ledge) {
      // 本家 Whispy Woods: 風はがけで止まる。場外のファイター (中心 x が
      // 主足場の左右端の外) には掛からない。地上のファイターは主足場の端で
      // 止まり、がけから押し落とされない (下段すり抜け足場からは落とされる)。
      const cx = f.x + f.w / 2;
      if (cx >= main.x && cx <= main.x + main.w) {
        if (f.grounded) {
          f.x += wind * 40 * STEP;
          if (f.groundPlatform === mainIdx) {
            f.x = Math.max(main.x, Math.min(main.x + main.w - f.w, f.x));
          }
        } else {
          f.vx = approach(f.vx, wind * 180, 700 * STEP);
        }
      }
    }
    const cv = form?.conveyor;
    if (cv && f.grounded && f.groundPlatform === mainIdx) {
      const cx = f.x + f.w / 2;
      if (cx < main.x + cv.edge) {
        f.x -= cv.speed * STEP;
      } else if (cx > main.x + main.w - cv.edge) {
        f.x += cv.speed * STEP;
      }
    }
  }
}

/** がけからステージ上へ上がる (無敵付き)。invulnMult は崖上がり技の無敵倍率
    (GAME_FEEL §4: 再つかみ 1 回目 ×0.8、2 回目 ×0.5、3 回目以降 0)。 */
function climbFromLedge(f: FighterState, state: MatchState, invulnMult = 1, regrabCooldownF = 44) {
  const main = mainPlatform(state);
  const side = f.ledge?.side ?? 1;
  const inward = side === -1 ? 1 : -1;
  const edgeX = side === -1 ? main.x : main.x + main.w;
  f.x = edgeX + inward * 12 - f.w / 2;
  f.y = main.y - f.h;
  f.grounded = true;
  f.groundPlatform = state.platforms.indexOf(main);
  f.ledge = null;
  // L-1906-NEW1: 再つかみ不可はオプション総F＋44F (本家 DK Frame Data 表)。
  // 開始時に総F＋44F をセットするため、オプション終了時点で残り 44F になる。
  // 離し・崖奪いされ側は 44F のまま (各分岐で直接 44/60 をセット)。
  f.ledgeCooldown = regrabCooldownF / 60;
  f.ledgeGrabs = 0;
  // 崖上がりの無敵は崖つかみ無敵を「置き換える」(本家と同じ)。旧 Math.max は
  // 残存無敵を持ったまま地上に出るバグだった (FEEL_COMPLAINTS §3)。
  f.invuln = 0.4 * invulnMult;
  f.vx = 0;
  f.vy = 0;
  // スティーブ: 崖上がりで地上に戻ったので、ブロック設置の禁止を解除する (本家 §4)。
  f.steveBlockLock = 0;
  f.jumpsLeft = maxAirJumps(f);
  f.upBUsed = false;
  f.sideBLocked = false;
  f.wallJumpUsed = false;
  f.wallJumps = 0;
  f.airDodgeUsed = false;
  f.capeStallUsed = false;
  f.reflectorStallUsed = false;
  f.devilBlasterStallUsed = false;
  f.airDodgeDir = null;
  f.downed = 0;
  f.getupAttackT = 0;
  f.tripT = 0;
  f.tripLockT = 0;
  f.throwGraceT = 0;
  f.gracePummel = false;
  f.throwInputBuffer = null;
  f.tumble = false;
  f.tumbleT = 0;
  f.grabStartup = 0;
}

/** ジャンプ初速ブーストを開始する (S-M2。本家 jump_initial_y)。
    最初の 4F でこのジャンプの高度の 0.55 倍まで一気に上昇し、残り 0.45 倍を
    弾道で登る。vy は実際に使うジャンプ速度 (小ジャンプなら短縮後) を渡す。
    高さ H = vy²/(2g) はブーストの有無にかかわらず変わらない。 */
function startJumpBoost(f: FighterState, char: CharacterDef, vy: number) {
  const g = GRAVITY * char.gravity;
  const h = (vy * vy) / (2 * g);
  f.jumpBoostT = 4 / 60;
  f.jumpBoostVy = (0.55 * h) / (4 / 60);
  f.jumpBoostEndVy = Math.sqrt(2 * g * 0.45 * h);
}

/** 崖上がりのキャラ別データ (UFD stats「Ledge Stats」表。2026-11-18 調査)。
    通常上がり: 無敵F / 総F。ロール上がり: 無敵F (総 45F は全キャラ共通)。
    ジャンプ上がり: 無敵F / 行動可能F。崖攻撃: 無敵F (総 55F。マルスだけ 56F。C-N7)。
    崖攻撃の判定窓は無敵の最後 3F (UFD 注記: "All Ledge Attacks hit on the
    last three frames of intangibility")。 */
const LEDGE_DATA: Record<CharacterId, { normalInvuln: number; normalTotal: number; rollInvuln: number; jumpInvuln: number; jumpActionF: number; attackInvuln: number; attackTotalF?: number }> = {
  mario:      { normalInvuln: 33, normalTotal: 34, rollInvuln: 25, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 26 },
  link:       { normalInvuln: 33, normalTotal: 34, rollInvuln: 26, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 22 },
  pikachu:    { normalInvuln: 31, normalTotal: 32, rollInvuln: 24, jumpInvuln: 11, jumpActionF: 13, attackInvuln: 25 },
  kirby:      { normalInvuln: 32, normalTotal: 33, rollInvuln: 22, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 22 },
  donkeyKong: { normalInvuln: 33, normalTotal: 34, rollInvuln: 28, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 25 },
  fox:        { normalInvuln: 33, normalTotal: 34, rollInvuln: 25, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 21 },
  krool:      { normalInvuln: 33, normalTotal: 34, rollInvuln: 26, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 26 },
  steve:      { normalInvuln: 33, normalTotal: 34, rollInvuln: 30, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 26 },
  kazuya:     { normalInvuln: 33, normalTotal: 34, rollInvuln: 30, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 26 },
  bowser:     { normalInvuln: 33, normalTotal: 34, rollInvuln: 24, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 24 },
  ganondorf:  { normalInvuln: 32, normalTotal: 33, rollInvuln: 24, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 26 },
  samus:      { normalInvuln: 31, normalTotal: 32, rollInvuln: 22, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 27 },
  falcon:     { normalInvuln: 33, normalTotal: 34, rollInvuln: 23, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 24 },
  yoshi:      { normalInvuln: 32, normalTotal: 33, rollInvuln: 22, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 22 },
  marth:      { normalInvuln: 33, normalTotal: 34, rollInvuln: 27, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 25, attackTotalF: 56 },
  sephiroth:  { normalInvuln: 33, normalTotal: 34, rollInvuln: 27, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 26 }, // 崖攻撃 9%・F24-26・総 55F・無敵 F1-26 (DrakRoar 崖上がり表・Dragdown 一致)。通常 1-33/34・ロール 1-27・ジャンプ 1-12/14 も DrakRoar 表通り (既定値と同値)。
  rob:        { normalInvuln: 33, normalTotal: 34, rollInvuln: 27, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 22 }, // 崖攻撃 9%・F20-22・総 55F・無敵 F1-22 (DrakRoar 崖上がり表)。通常 1-33/34・ロール 1-27・ジャンプ 1-12/14 も同表通り (既定値と同値)。旧 attackInvuln 26 は既定値の誤り。
  chrom:      { normalInvuln: 33, normalTotal: 34, rollInvuln: 27, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 25 }, // 崖攻撃 10%・F23-25・総 55F・無敵 F1-25 (Dragdown。Dragdown の Total 56 は FAF 56 = 総 55。DrakRoar 表にクロム行なしのため通常・ロール・ジャンプは既定値のまま (未確認。ロイの同表値は 33/34・27・12/14 と一致するがクロム固有の出典ではない)。
  littlemac:  { normalInvuln: 33, normalTotal: 34, rollInvuln: 25, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 25 }, // 崖攻撃 9%・F23-25・総 55F・無敵 F1-25 (DrakRoar 崖上がり表・SmashWiki Interruptible 56 = FAF)。通常 1-33/34・ジャンプ 1-12/14 も同表通り。ロール無敵は既定値 27 ではなく 25 (DrakRoar 表)。
  joker:  { normalInvuln: 33, normalTotal: 34, rollInvuln: 24, jumpInvuln: 12, jumpActionF: 14, attackInvuln: 26 }, // 崖攻撃 9%・F24-26・総 55F・無敵 F1-26 (DrakRoar 崖上がり表・Dragdown 一致。旧コメントの UFD「無敵 F1-25」は誤り。Dragdown の Total 56 は FAF 56 = 総 55)。通常 1-33/34・ジャンプ 1-12/14 も同表通り。ロール無敵は既定値 27 ではなく 24 (DrakRoar 表)。
};

/** 崖上がり攻撃のキャラ別ダメージ・ふっとび (D-2 / 本家: 全キャラ共通で 45°・
    BKB90・KBG20、ダメージはキャラ別 9〜10%。KB は比率法で換算:
    9% → baseKb 521・growthKb 0.83、10% → 519/0.91)。 */
const LEDGE_ATTACK_DMG: Record<CharacterId, { damage: number; baseKb: number; growthKb: number }> = {
  mario: { damage: 9, baseKb: 521, growthKb: 0.83 },
  donkeyKong: { damage: 10, baseKb: 519, growthKb: 0.91 },
  link: { damage: 9, baseKb: 521, growthKb: 0.83 },
  samus: { damage: 9, baseKb: 521, growthKb: 0.83 },
  fox: { damage: 9, baseKb: 521, growthKb: 0.83 },
  pikachu: { damage: 9, baseKb: 521, growthKb: 0.83 },
  falcon: { damage: 10, baseKb: 519, growthKb: 0.91 },
  bowser: { damage: 10, baseKb: 519, growthKb: 0.91 },
  ganondorf: { damage: 10, baseKb: 519, growthKb: 0.91 },
  krool: { damage: 10, baseKb: 519, growthKb: 0.91 },
  kazuya: { damage: 10, baseKb: 519, growthKb: 0.91 },
  steve: { damage: 9, baseKb: 521, growthKb: 0.83 },
  marth: { damage: 9, baseKb: 521, growthKb: 0.83 },
  yoshi: { damage: 9, baseKb: 521, growthKb: 0.83 },
  kirby: { damage: 9, baseKb: 521, growthKb: 0.83 },
  sephiroth: { damage: 9, baseKb: 521, growthKb: 0.83 }, // 崖攻撃 9%・45°・BKB 90/KBG 20 (DrakRoar 崖上がり表・Dragdown 一致)。旧 baseKb 500 は比率法 (9% → 521) と合わず修正。
  rob: { damage: 9, baseKb: 521, growthKb: 0.83 }, // 崖攻撃 9%・45°・BKB 90/KBG 20 (DrakRoar 崖上がり表で確認)。
  chrom: { damage: 10, baseKb: 519, growthKb: 0.91 }, // 崖攻撃 10%・45°・BKB 90/KBG 20 (Dragdown)。
  littlemac: { damage: 9, baseKb: 521, growthKb: 0.83 }, // 崖攻撃 9%・90°・BKB 90/KBG 20 (SmashWiki)。
  joker: { damage: 9, baseKb: 521, growthKb: 0.83 }, // 崖攻撃 9%・45°・BKB 90/KBG 20 (UFD。KB は同値のリトル・マック流用)。
};

/** つかみ発生 (キャラ別フレーム。本家 §14-1: UFD)。立ちつかみはこのフレーム数だけ
    遅れて判定する。クッパ・ガノンは CHAR_SIZES_GRABS §3-1 で発生 8F (8-10F)
    が確認されたため追加 (2026-11-15)。 */
const GRAB_STARTUP_F: Partial<Record<CharacterId, number>> = {
  mario: 6, link: 6, pikachu: 7, kirby: 6, donkeyKong: 8, fox: 6,
  krool: 8, steve: 13, kazuya: 7, bowser: 8, ganondorf: 8,
  // NEW_CHARS (2026-11-15): ファルコン 6F / マルス 6F / ヨッシー 14F (舌) /
  // サムス 15F (グラップルビーム。全キャラ最遅級)。
  falcon: 6, marth: 6, yoshi: 14, samus: 15,
  sephiroth: 7, // 立ち F7-8・総 36F (UFD)。
  rob: 6, // 立ち F6-7・総 37F (UFD)。
  chrom: 7, // 立ち F7-8・総 36F (UFD)。
  littlemac: 9, // 立ち F9-10・総 38F (UFD)。
  joker: 6, // 立ち F6-7・総 34F (UFD。検証 E2)。
};

/** つかみ空振り硬直 (C-L11。本家 UFD。フレーム単位。未指定キャラは 30F)。
    リンク: 立ち 34F / ダッシュ 42F / ピボット 37F (UFD の総フレーム相当)。 */
// つかみ空振り硬直 (C-L11。本家 UFD。フレーム単位。値はアクティブ窓の「後」の硬直。
// 総F (FAF) = 発生F + アクティブF + この値、になるよう設定する。旧: リンクのみ
// FAF そのもの (34/42/37) が入っており、発生Fと二重計上で 5-9F 長かった。
// 他キャラは既定 30F で、テザー組 (スティーブ・サムス) は本家より 12-20F 短かった。
// (2026-11-18 調査: UFD の総F - 発生F - アクティブF。調査表の値は総F - 発生F
// なので、ここではアクティブF (GRAB_ACTIVE_F) を引いた値を入れている)。
const GRAB_WHIFF_F: Partial<Record<CharacterId, { stand: number; dash: number; pivot: number }>> = {
  mario: { stand: 26, dash: 31, pivot: 24 }, // M-3: 本家総F 34/42/36 (旧 35/43/37)。
  link: { stand: 26, dash: 31, pivot: 25 }, // C-NEW-7: 本家総F 34/42/37 (発生 6/9/10 + アクティブ 2 + この値)。旧 27/32/26 は 1F 長かった。
  pikachu: { stand: 27, dash: 31, pivot: 25 },
  kirby: { stand: 26, dash: 30, pivot: 24 },
  donkeyKong: { stand: 27, dash: 32, pivot: 26 },
  fox: { stand: 28, dash: 32, pivot: 26 },
  krool: { stand: 30, dash: 35, pivot: 29 },
  steve: { stand: 28, dash: 31, pivot: 27 },
  kazuya: { stand: 30, dash: 32, pivot: 31 },
  bowser: { stand: 29, dash: 34, pivot: 28 },
  ganondorf: { stand: 27, dash: 32, pivot: 26 },
  falcon: { stand: 27, dash: 32, pivot: 26 },
  samus: { stand: 36, dash: 42, pivot: 36 },
  marth: { stand: 26, dash: 31, pivot: 25 },
  yoshi: { stand: 26, dash: 32, pivot: 26 },
  sephiroth: { stand: 27, dash: 32, pivot: 26 }, // 本家総F 36/44/39 - 発生 - アクティブ 2F。
  rob: { stand: 29, dash: 34, pivot: 28 }, // 本家総F 37/45/40 - 発生 6/9/10 - アクティブ 2F (UFD)。
  chrom: { stand: 27, dash: 32, pivot: 26 }, // 本家総F 36/44/39 - 発生 7/10/11 - アクティブ 2F (UFD)。
  littlemac: { stand: 27, dash: 31, pivot: 25 }, // 本家総F 38/46/41 - 発生 9/13/14 - アクティブ 2F (UFD。NEW22: 旧 39/47/42 は KH FAF 由来の誤値)。
  joker: { stand: 26, dash: 32, pivot: 26 }, // 本家総F 34/42/37 - 発生 6/8/9 - アクティブ 2F (UFD。検証 E2)。
};

// つかみ判定のアクティブ窓 (フレーム。本家 UFD の判定持続)。
// 2F: マリオ・リンク・ピカチュウ・カービィ・フォックス・カズヤ・ファルコン・マルス。
// 3F: DK・クルール・クッパ・ガノン。8F: ヨッシー・サムス。15F: スティーブ。
const GRAB_ACTIVE_F: Partial<Record<CharacterId, number>> = {
  mario: 2, link: 2, pikachu: 2, kirby: 2, fox: 2, kazuya: 2, falcon: 2, marth: 2,
  donkeyKong: 3, krool: 3, bowser: 3, ganondorf: 3,
  yoshi: 8, samus: 8, steve: 15,
  sephiroth: 2, // 立ち F7-8・ダッシュ F10-11・ピボット F11-12 (UFD)。
  rob: 2, // 立ち F6-7・ダッシュ F9-10・ピボット F10-11 (UFD)。
  chrom: 2, // 立ち F7-8・ダッシュ F10-11・ピボット F11-12 (UFD)。
  littlemac: 2, // 立ち F9-10・ダッシュ F13-14・ピボット F14-15 (UFD)。
  joker: 2, // 立ち F6-7・ダッシュ F8-9・ピボット F9-10 (UFD)。
};

// ダッシュ/ピボットつかみの発生加算 (フレーム。本家 UFD)。
// 既定はダッシュ +3F / ピボット +4F。ピカチュウ・フォックスは +4/+5、
// カズヤ・サムス・ヨッシーは +2/+3 (2026-11-18 調査)。
const GRAB_EXTRA_F: Partial<Record<CharacterId, { dash: number; pivot: number }>> = {
  pikachu: { dash: 4, pivot: 5 },
  fox: { dash: 4, pivot: 5 },
  kazuya: { dash: 2, pivot: 3 },
  samus: { dash: 2, pivot: 3 },
  yoshi: { dash: 2, pivot: 3 },
  littlemac: { dash: 4, pivot: 5 }, // NEW22: ダッシュ発生 12F → 13F・ピボット 13F → 14F (UFD)。
  joker: { dash: 2, pivot: 3 }, // C-1306-NEW2: ダッシュ発生 9F → 8F・ピボット 10F → 9F (UFD)。
};

/** パンメルの間隔 (フレーム。本家 §7 / UFD「Pummel」の Total Frames 相当)。
    旧 0.3 秒 (18F) 固定は誤り。カズヤ 33F は全キャラ最遅 (パンメル 3.4% と
    引き換え)。未指定は 19F (マリオ準拠)。 */
const PUMMEL_INTERVAL_F: Partial<Record<CharacterId, number>> = {
  mario: 19, link: 19, pikachu: 16, kirby: 15, donkeyKong: 21, fox: 15,
  krool: 21, steve: 20, kazuya: 33, bowser: 22, ganondorf: 21,
  samus: 19, falcon: 19, yoshi: 19, marth: 19, rob: 18, chrom: 19, littlemac: 15, joker: 19, // R.O.B. パンメル総 18F (UFD)。クロム パンメル総 19F (UFD)。リトル・マック パンメル総 15F (UFD)。ジョーカー パンメル総 19F (UFD)。リンク 18→19・クッパ 21→22 (SmashWiki「Pummel」Ultimate 欄。2026-11-25 1106 NEW4)。
};

/** 後ろ投げの吹っ飛び倍率 (キャラ別。本家 A-4: マリオの後ろ投げは撃墜技。
    他キャラは既定 1.0 で従来の固定吹っ飛びのまま)。 */
/** 投げのキャラ別データ (本家 §7: UFD の投げ表)。未指定のキャラ・方向は
    既定値 (前/後 9%、上/下 8%、パンメル 1.3%)。vx/vy は投げの初速 (px/s)。
    後ろ投げ・上投げは蓄積%で伸びる (後ろ投げ k = kbMult × (1 + %×0.003)、
    上投げ k = kbMult × (1 + %×0.0035))。クルール後ろ投げは終点の崖際で
    約 100% 撃墜、上投げは約 160% 撃墜 (2026-11-14 撃墜修正で再測定)。
    カズヤ後ろ投げは撃墜投げ (14%)、スティーブ下投げは
    アンビル 15%。下投げの埋め (クルール) はエンジンに仕組みがないため通常の下投げ。
    パンメルもキャラ別 (カズヤ 3.4% は全キャラ最強)。 */
export type ThrowDir = "f" | "b" | "u" | "d";
export type ThrowDef = { damage: number; vx: number; vy: number; stun: number;
  /** 本家 KB (F2/M-1): BKB・KBG・角度が揃うと投げのふっとびを本家 KB 式で
      計算する。角度は投げ方向からの角度 (前・上・下は前方基準、後ろは後方基準)。
      361 は桜井角度 (DK 下投げ: KB から 0°→38° を計算)。未指定時は従来の
      手調整 vx/vy・kbMult/kbRate 経路 (後方互換)。 */
  bkb?: number; kbg?: number; angleDeg?: number;
  /** KB 式に使うリリース単体のダメージ (多段投げで ThrowDef.damage が合計値の
      ときに指定。未指定時は damage)。カズヤ後ろ投げは 0%、フォックス後ろ/上投げは
      2%、ファルコン前/後/上投げは 4/4/5%。 */
  kbDamage?: number;
  kbMult?: number; /** 投げの蓄積%あたりの伸び率 (KBG 相当。未指定時は後ろ投げ 0.003・上投げ 0.0035)。本家は投げごとに KBG が大きく違う (カズヤ後ろ投げ 340・リンク上投げ 230 など) ため、極端な投げはここで傾きを調整する。kbMult が 0% 時の初速、kbRate が伸びを決める */ kbRate?: number; /** 埋め投げ (クルール下投げ 6%)。打ち上げずに埋める */ bury?: boolean; /** 技中の多段ヒット (C-B17・C-L12): 投げ前に与えるダメージ。frame = 投げ開始からのフレーム。release (投げダメージ) は ThrowDef.damage と releaseF で別に扱う */ hits?: { frame: number; damage: number; /** スティーブ下投げの金床ヒット: 鉄が無いと発火せず、発火時に鉄を 1 消費する */ needsIron?: boolean }[]; /** 投げ中の周囲への巻き込み (C-K4): カービィ上投げは F45-53 に周囲へ 7.0%。frame = 投げ開始からのフレーム (1 回だけ発火)。radius = カービィ中心からの半径 (px)。KB は未確認のため巻き込み既定値 (300/3.4) */ collateral?: { frame: number; damage: number; radius: number } };
const THROW_DEFS: Partial<Record<CharacterId, Partial<Record<ThrowDir, ThrowDef>>>> = {
  mario: {
    // 投げ全方向 (本家 UFD: 前 8.0%・45° / 後 11.0%・45° / 上 7.0%・90° /
    // 下 5.0%・68°)。旧: 後ろ投げしか定義がなく前・上・下は既定値 (9%/8%/8%)。
    // 角度は速度の大きさを維持して再計算 (前 765・後 728・下 700px/s)。
    // 後ろ投げ kbMult 1.14 は旧 21° での調整値 — 45° 化後の撃墜%は要再測定。
    f: { damage: 8, vx: 541, vy: -541, stun: 0.55, bkb: 60, kbg: 65, angleDeg: 45 },
    // 後ろ投げ: 角度 45° 化で撃墜%が 86% まで早まったため kbMult 1.14→0.97
    // に下げて中央 ~160% に再調整 (実測)。本家: 中央 160% / 崖際 120%〜。
    // kbMult 1.08 は koEvents 判別の再実測に基づく (しきい値速度 ~1159 px/s。
    // 旧プローブの 159% は下ブラスト落下死の誤数で、真の境界は 214% だった)。
    // 後ろ投げ: kbRate 0.0074 (KBG 66 相当。既定 0.003 は伸びが浅すぎ、
    // 実KB は 0%→200% で 2.48 倍になるが既定では 1.6 倍しかない)。
    // kbMult 0.77 は無入力境界 ~127% を維持するための調整 (0% 初速
    // 560px/s)。復帰あり境界は ~254%→~200% 方向へ (manifest 170 実測)。
    // 振り回し中の巻き込み 8.0% (C-2106-NEW11。本家 UFD: 50°・BKB 100・
    // KBG 70・13-39F)。窓 13-39F はカービィ上投げの前例 (窓 F45-53 を
    // frame 45 の単発で近似) に倣い、窓開始 F13 の単発で近似。半径 70 は
    // 巻き込み既定値 (未確認)。KB・角度は collateral の既定値 (300/3.4・
    // 361°) で近似 (本家の 50°・BKB 100/KBG 70 は collateral 型に角度・
    // KB の欄がなく表現できないため注記)。
    b: { damage: 11, vx: 515, vy: -515, stun: 0.55, kbMult: 0.77, kbRate: 0.0074, bkb: 70, kbg: 66, angleDeg: 45, collateral: { frame: 13, damage: 8.0, radius: 70 } },
    u: { damage: 7, vx: 80, vy: -820, stun: 0.6, bkb: 70, kbg: 72, angleDeg: 90 },
    d: { damage: 5, vx: 100, vy: -534, stun: 0.65, bkb: 40, kbg: 90, angleDeg: 68 }, // M-1: 本家 KB 式に切替 (0% で ~344px/s・68°)。旧 543px/s は実KB ~93 相当の較正値だったが、本家値は下投げ→上強→空上が繋がる (梯子はプローブで確認)。
  },
  krool: {
    // 前投げ 52° (345, -441) = 560px/s。196H: 本家 KB 74.6 (0% 時・Kurogane
    // Hammer BKB 60 / KBG 55) からの換算値は 436px/s (268, -344) だが、
    // そのままでは滞空 ~23F で被害者が DA 判定前に着地し (タンブル着地で
    // ヒットストゥン消去・ダウン)、0% のコンボ自体が壊れる。600px/s では
    // 0% は繋がるが 30%・DI でも繋がりすぎ、436px/s では 0% が壊れるため、
    // 両者の中間 560px/s に較正。エンジンの重力 (1826) に対し 436px/s
    // では滞空が足りないため、196A のマリオ下投げ (実測 543px/s を採用)
    // と同じくコンボ成立を優先する。旧 (471, -603) 772.9px/s (実効 KB
    // 132.3・ヒットストゥン 38.7F) よりは弱く、ヒットストゥン ~34F
    // (本家 28.8F に近づく)。
    // kbRate 0.006 (KBG 55 相当。マリオ後ろ投げ KBG 66→0.0074 からの比例)
    // で%伸びを付け、~20% で前投げ→DA が切れる (SmashWiki)。
    // F24-26 の 7.0% 判定は巻き込みか前段ヒットか不明のため未追加 (要確認)。
    f: { damage: 10, vx: 345, vy: -441, stun: 0.55, kbRate: 0.006, bkb: 60, kbg: 55, angleDeg: 52 },
    // 後ろ投げ 35° (596, -418)。本家は崖際 124% 撃墜 (SmashWiki)。
    // kbRate 0.0014 は崖際 ~124% に合わせた値 (koEvents 判別の実測:
    // しきい値速度 ~800 px/s)。ただし実KB の伸び (KBG 56 相当 0.0073)
    // より緩やか — エンジンの崖際→ブラスト距離 (490px) が本家より短く、
    // 実KB の傾きでは 0% でも崖際撃墜してしまう。0% の打ち上げ強さ
    // (691 px/s) を優先し、傾きを犠牲にした (中央撃墜は >320% になる)。
    b: { damage: 11, vx: 596, vy: -418, stun: 0.55, kbMult: 0.94, kbRate: 0.0014, bkb: 70, kbg: 56, angleDeg: 35 },
    // 上投げ 16%。kbRate 0.0019 (初速 1500 が既に高いため、既定 0.0035 より
    // 緩やかにして中央 ~160% に調整。実測)。
    u: { damage: 16, vx: 80, vy: -1500, stun: 0.6, kbMult: 1.0, kbRate: 0.0019, bkb: 85, kbg: 44, angleDeg: 90 },
    // 下投げは埋め (本家 5%。旧 6% は誤り。埋めは releaseThrow の bury 側で処理)。
    d: { damage: 5, vx: 0, vy: 0, stun: 0.5, bury: true, bkb: 30, kbg: 90, angleDeg: 48 },
  },
  kazuya: {
    // 前投げ: 本家は 5.0% (F11-12) + 5.0% (F39) + 投げ 2.0% (F42) = 12.0%。
    // 旧は F11 で 12% 全額 (解放Fも 11)。角度 40° (586, -492)。
    f: { damage: 2, vx: 586, vy: -492, stun: 0.55, hits: [{ frame: 11, damage: 5.0 }, { frame: 39, damage: 5.0 }], bkb: 70, kbg: 125, angleDeg: 40 },
    // 後ろ投げ 58°。本家は中央 ~180% 撃墜 (旧コメントの「~120%」は誤り)。
    // P9 2026-11-24: kbDamage を投げ本体 0% にし、14% は F46 の hits 段で与える
    // (本家: 投げは F47 で 14% 1段。解放Fは 46 のまま 1F 早い・N2)。旧 (bkb 80/
    // kbg 66/kbDamage 14) は 0% の強さが本家の約 2.4 倍で中央 127% 撃墜だった。
    // 投げ行 (BKB 34/KBG 340) なら中央 ~200%・端 ~24% (プローブ確認)。
    b: { damage: 0, vx: 386, vy: -617, stun: 0.55, hits: [{ frame: 46, damage: 14 }], bkb: 34, kbg: 340, angleDeg: 58, kbDamage: 0 },
    // 上投げ 76° (199, -799)。本家は投げ 2.0% (F14) + ブラスター 10.0% (F40) =
    // 12.0%。F40 の弾はリリース後のため hits では再現できないが、デビルブラスター
    // として実装済み (devilBlasterFired)。P8 2026-11-24: 投げ本体 2% (F14) +
    // レーザー 10% (F40) = 12%。旧は投げ本体 12% + レーザー 10% = 22% の二重計上。
    u: { damage: 2, vx: 199, vy: -799, stun: 0.6, bkb: 65, kbg: 45, angleDeg: 76, kbDamage: 2 },
    // 下投げ: 本家は 7.0% (F34) + 投げ 1.0% (F35) = 8.0%・72°。
    // 旧は F34 で 8% 一括・90°。弱へのつなぎのため速さ 350 は維持。
    d: { damage: 1, vx: 108, vy: -333, stun: 0.6, hits: [{ frame: 34, damage: 7.0 }], bkb: 53, kbg: 100, angleDeg: 72 },
  },
  steve: {
    // 前投げ: 本家は 3.0% (F13-14) + 投げ 6.0% (F14) = 9.0%・25°。
    f: { damage: 6, vx: 693, vy: -323, stun: 0.55, hits: [{ frame: 13, damage: 3.0 }], bkb: 78, kbg: 59, angleDeg: 25 },
    // 後ろ投げ 55° (418, -596)。
    b: { damage: 10, vx: 418, vy: -596, stun: 0.55, bkb: 70, kbg: 66, angleDeg: 55 },
    // 上投げ: 本家は 3.0% (F18-19) + 投げ 8.0% (F19) = 11.0%。
    u: { damage: 8, vx: 80, vy: -820, stun: 0.6, hits: [{ frame: 18, damage: 3.0 }], bkb: 70, kbg: 83, angleDeg: 90 },
    // 下投げ: 本家は金床 7.0% (F15-22) + 投げ 8.0% (F20) = 15.0%・58°。
    // 金床なしは投げ 8.0% のみ。金床ヒットは needsIron (鉄がないと発火せず、
    // 発火時に鉄を 1 消費する。リリース側の鉄消費は廃止)。
    d: { damage: 8, vx: 371, vy: -594, stun: 0.65, hits: [{ frame: 15, damage: 7.0, needsIron: true }], bkb: 50, kbg: 74, angleDeg: 58 },
  },
  // §14-6: 全キャラ分の投げデータ (UFD の投げ表)。vx/vy は既存キャラと同じ型。
  link: {
    // 前投げ: 本家は 3.0% (F12) + 2.5% (リリース F13) = 5.5% (C-L12)。角度 33°。
    f: { damage: 2.5, vx: 642, vy: -417, stun: 0.55, hits: [{ frame: 12, damage: 3.0 }], bkb: 75, kbg: 85, angleDeg: 33 },
    // 後ろ投げ: 本家は 3.0% (F12) + 2.5% (リリース F14) = 5.5% (C-L12)。角度 130°。
    b: { damage: 2.5, vx: 468, vy: -558, stun: 0.55, hits: [{ frame: 12, damage: 3.0 }], bkb: 67, kbg: 110, angleDeg: 130 },
    // 上投げ: 本家は 5.0% (F26) + 2.0% (リリース F28) = 7.0% (C-L12)。角度 90°。
    // kbRate 0.0053 (KBG 230 相当。既定 0.0035 では 385% まで撃墜しなかった)
    // で中央 ~256% に調整 (dump 参考値のため要確認)。
    u: { damage: 2.0, vx: 80, vy: -820, stun: 0.6, hits: [{ frame: 26, damage: 5.0 }], kbRate: 0.0053, bkb: 24, kbg: 230, angleDeg: 90 },
    // 下投げ: 本家は 3.0% (F22) + 3.0% (リリース F24) = 6.0% (C-L12)。角度 83°。
    // リンクの下投げは投げ手のラグが 25F と長いため硬直 0.7s (S-TH3。0.65s では上空中が 1T 遅れた)。
    d: { damage: 3.0, vx: 85, vy: -695, stun: 0.7, hits: [{ frame: 22, damage: 3.0 }], bkb: 60, kbg: 125, angleDeg: 83 },
  },
  pikachu: {
    // 前投げ: 本家は 2.0%×4 (F11-26) + 投げ 2.0% (F30) = 10.0%・45°。
    // 4 段の間隔は資料にないため 4F 間隔 (F11/15/19/23) で置く (推測)。
    f: { damage: 2, vx: 541, vy: -541, stun: 0.55, hits: [{ frame: 11, damage: 2.0 }, { frame: 15, damage: 2.0 }, { frame: 19, damage: 2.0 }, { frame: 23, damage: 2.0 }], bkb: 55, kbg: 110, angleDeg: 45 },
    // 後ろ投げ 135° (515, -515)。
    b: { damage: 9, vx: 515, vy: -515, stun: 0.55, bkb: 85, kbg: 50, angleDeg: 135 },
    // 上投げ: 本家は 3.0% (F14) + 投げ 5.0% (F16) = 8.0%。最強の撃墜投げ
    // (本家 ~160%)。kbRate 0.0086 (KBG 129 相当の急な伸び。既定 0.0035
    // では >320% まで撃墜しなかった) で中央 ~160% に調整 (実測)。
    u: { damage: 5, vx: 80, vy: -820, stun: 0.6, hits: [{ frame: 14, damage: 3.0 }], kbRate: 0.0086, bkb: 48, kbg: 129, angleDeg: 90 },
    // 下投げ 83° (85, -695)。
    d: { damage: 5, vx: 85, vy: -695, stun: 0.65, bkb: 60, kbg: 100, angleDeg: 83 },
  },
  kirby: {
    // 前投げ: 本家は投げ 5.0% のみ (F45)・75° (C-0506-NEW6。
    // SmashWiki「Kirby (SSBU)/Forward throw」技術ページ: Throw 5.0% のみで
    // 投げ前の追加ヒットはない。旧の「2.0% + 投げ 5.0% = 7.0%」は誤りのため
    // 2.0% 段を削除)。解放 F45、行動可能 F59。
    f: { damage: 5, vx: 198, vy: -739, stun: 0.55, bkb: 40, kbg: 125, angleDeg: 75 },
    // 後ろ投げ 130° (468, -558)。
    b: { damage: 8, vx: 468, vy: -558, stun: 0.55, bkb: 30, kbg: 120, angleDeg: 130 },
    // 上投げ 78° (171, -806)。周囲への 7.0% (F45-53) は collateral で実装
    // (196W・C-K4。UFD: 投げ中にカービィの周囲にいる相手へ 7.0%。1v1 では
    // 影響なし)。半径 70px は推測 (UFD は「near Kirby」のみで数値なし)。
    u: { damage: 10, vx: 171, vy: -806, stun: 0.6, collateral: { frame: 45, damage: 7.0, radius: 70 }, bkb: 75, kbg: 74, angleDeg: 78 },
    // 下投げ: 本家は多段 1.0%×9 (F9-10/13-14/17-18/21-22/25-26/29-30/
    // 33-34/37-38/41-42) + 1.0% (F56-57) + 投げ 2.0% (F58) = 合計 12.0%
    // (SmashWiki・UFD。196W・C-K3。旧は多段 0.4%×9 を F47-55 に固めて
    // 合計約 6.6% だった)。解放 F58・行動可能 F88 は本家通り。
    // カービィの下投げは投げ手のラグが 30F と最長のため硬直 0.75s (S-TH3)。
    d: { damage: 2, vx: 318, vy: -624, stun: 0.75, hits: [{ frame: 9, damage: 1.0 }, { frame: 13, damage: 1.0 }, { frame: 17, damage: 1.0 }, { frame: 21, damage: 1.0 }, { frame: 25, damage: 1.0 }, { frame: 29, damage: 1.0 }, { frame: 33, damage: 1.0 }, { frame: 37, damage: 1.0 }, { frame: 41, damage: 1.0 }, { frame: 56, damage: 1.0 }], bkb: 60, kbg: 180, angleDeg: 63 },
  },
  donkeyKong: {
    // 前投げは存在しない (前+攻撃 = 担ぎ移行 15F)。この f エントリは throwDefOf の
    // フォールバック用で、通常投げでは使わない。値は担ぎ前投げと同じ。
    f: { damage: 12, vx: 382, vy: -663, stun: 0.55 },
    // 後ろ投げは 40° (本家 BKB60/KBG65)。横成分 680 を保ち、縦に -570 を足す。
    b: { damage: 11, vx: 680, vy: -570, stun: 0.55, bkb: 60, kbg: 65, angleDeg: 40 },
    // 上投げは 90° (本家 BKB70/KBG50)。
    u: { damage: 9, vx: 0, vy: -820, stun: 0.6, bkb: 70, kbg: 50, angleDeg: 90 },
    // 下投げは桜井角度 (本家 BKB60/KBG50)。速度・角度は投げ進行側で % から計算する。
    // 0% の代表値: 速度 380・角度 10° → (374, -66)。
    d: { damage: 7, vx: 374, vy: -66, stun: 0.5, bkb: 60, kbg: 50, angleDeg: 361 },
  },
  fox: {
    // 前投げ: 本家は 4.0% (F10) + 投げ 3.0% (F11) = 7.0%・40°。
    f: { damage: 3, vx: 586, vy: -492, stun: 0.55, hits: [{ frame: 10, damage: 4.0 }], bkb: 35, kbg: 130, angleDeg: 40 },
    // 後ろ投げ 56° (407, -604)。本家は投げ 2.0% (F10) + ブラスター 2.0%×3
    // (F16/19/22) = 8.0% だが、F16 以後の弾はリリース後のため hits では
    // 再現できない (未対応)。合計 8% は維持し、タイミングだけ旧通り F10 一括。
    b: { damage: 8, vx: 407, vy: -604, stun: 0.55, bkb: 80, kbg: 85, angleDeg: 56, kbDamage: 2 },
    // フォックスの上投げは投げ手のラグが 43F と長いため硬直 0.9s (S-TH3)。
    // 本家の上投げ→上空中がつながるための硬直 (KB 由来のヒットストゥン相当)。
    // 本家は投げ 2.0% (F7) + ブラスター 2.0%×3 (F18/21/24) = 8.0% だが、
    // 後ろ投げと同じくリリース後の弾は未対応。合計 8% を F7 一括で維持。
    // kbRate 0.0041 (KBG 110 相当。既定 0.0035 では 344% まで撃墜しなかった)
    // で中央 ~294% に調整 (SmashWiki。実測)。
    u: { damage: 8, vx: 80, vy: -880, stun: 0.95, kbRate: 0.0041, bkb: 75, kbg: 110, angleDeg: 90, kbDamage: 2 }, // S-TH3: 0% で上空中が届くよう打ち上げを強化 (旧 -820 では被害者が着地してしまう。15% の -857 でつながるため -880 に)
    // 下投げ: 本家はブラスター 2.0%×3 (F26/29/32) + 投げ 1.0% (F34) = 7.0%・60°。
    // 旧は 3.0% 単発で合計が誤っていた。
    d: { damage: 1, vx: 350, vy: -606, stun: 0.65, hits: [{ frame: 26, damage: 2.0 }, { frame: 29, damage: 2.0 }, { frame: 32, damage: 2.0 }], bkb: 85, kbg: 100, angleDeg: 60 },
  },
  bowser: {
    // 前投げ: 本家は 12.0%・45° (C-B17)。(541, -541) は 45°・速さ 765px/s。
    f: { damage: 12, vx: 541, vy: -541, stun: 0.55, bkb: 60, kbg: 66, angleDeg: 45 },
    // 後ろ投げ: 本家は 12.0%・45° (C-B17)。(515, -515) は 45°・速さ 728px/s。
    b: { damage: 12, vx: 515, vy: -515, stun: 0.55, bkb: 60, kbg: 66, angleDeg: 45 },
    // 上投げ: 本家は 0.5%×7 (F21-48) + 2.0% (F49-51) + 4.0% (F57-58) +
    // 投げ 2.0% (リリース F57) = 11.5% (C-B17)。0.5% 段は F21 から 4F 間隔。
    // 角度 82° (115, -816)。
    u: { damage: 2.0, vx: 115, vy: -816, stun: 0.6, hits: [{ frame: 21, damage: 0.5 }, { frame: 25, damage: 0.5 }, { frame: 29, damage: 0.5 }, { frame: 33, damage: 0.5 }, { frame: 37, damage: 0.5 }, { frame: 41, damage: 0.5 }, { frame: 45, damage: 0.5 }, { frame: 49, damage: 2.0 }, { frame: 57, damage: 4.0 }], bkb: 25, kbg: 180, angleDeg: 82 },
    // 下投げ: 本家は 10.0% (F35-45) + 投げ 4.0% (リリース F37) = 14.0%・50°
    // (C-B17・C-B18)。(450, -536) は 50°・速さ 700px/s。横速度は下投げリリース側で出す。
    d: { damage: 4.0, vx: 450, vy: -536, stun: 0.65, hits: [{ frame: 35, damage: 10.0 }], bkb: 90, kbg: 80, angleDeg: 50 },
  },
  ganondorf: {
    // 前投げ: 本家は 5.0% (F11-12) + 投げ 8.0% (F13) = 13.0%・43°。
    f: { damage: 8, vx: 559, vy: -522, stun: 0.55, hits: [{ frame: 11, damage: 5.0 }], bkb: 68, kbg: 70, angleDeg: 43 },
    // 後ろ投げ: 本家は 5.0% (F12-13) + 投げ 5.0% (F14) = 10.0%・43°。
    b: { damage: 5, vx: 532, vy: -496, stun: 0.55, hits: [{ frame: 12, damage: 5.0 }], bkb: 30, kbg: 130, angleDeg: 43 },
    // 上投げ: 本家は 10.0% (F11-12) + 投げ 3.0% (F13) = 13.0%。
    u: { damage: 3, vx: 80, vy: -820, stun: 0.6, hits: [{ frame: 11, damage: 10.0 }], bkb: 70, kbg: 105, angleDeg: 90 },
    // 下投げ 65° (296, -634)。
    d: { damage: 7, vx: 296, vy: -634, stun: 0.65, bkb: 70, kbg: 50, angleDeg: 65 },
  },
  // NEW_CHARS (2026-11-15。UFD の投げ表。vx/vy/stun は既存キャラの既定値)。
  samus: {
    // 前投げ 42° (568, -512)。
    f: { damage: 10, vx: 568, vy: -512, stun: 0.55, bkb: 60, kbg: 55, angleDeg: 42 },
    // 後ろ投げ 40° (558, -468)。
    b: { damage: 10, vx: 558, vy: -468, stun: 0.55, bkb: 60, kbg: 55, angleDeg: 40 },
    // 上投げ: 本家は 5.0% (F15) + 投げ 7.0% (F16) = 12.0%。
    u: { damage: 7, vx: 80, vy: -820, stun: 0.6, hits: [{ frame: 15, damage: 5.0 }], bkb: 80, kbg: 80, angleDeg: 90 },
    // 下投げ 74° (193, -673)。
    d: { damage: 8, vx: 193, vy: -673, stun: 0.65, bkb: 60, kbg: 75, angleDeg: 74 },
  },
  falcon: {
    // 前投げ 45° (541, -541)。F-NEW-2: 本家は 3.5% (F11) + 4.0% (F13) = 7.5%。
    f: { damage: 4.0, vx: 541, vy: -541, stun: 0.55, bkb: 55, kbg: 120, angleDeg: 45, kbDamage: 4.0, hits: [{ frame: 11, damage: 3.5 }] },
    // 後ろ投げ 135° (515, -515)。F-NEW-2: 本家は 3.5% (F12) + 4.0% (F13) = 7.5%。
    b: { damage: 4.0, vx: 515, vy: -515, stun: 0.55, bkb: 60, kbg: 130, angleDeg: 135, kbDamage: 4.0, hits: [{ frame: 12, damage: 3.5 }] },
    // 上投げ 84° (86, -819)。F-NEW-2: 本家は 4.0% (F12) + 5.0% (F14) = 9.0%。
    u: { damage: 5.0, vx: 86, vy: -819, stun: 0.6, bkb: 68, kbg: 100, angleDeg: 84, kbDamage: 5.0, hits: [{ frame: 12, damage: 4.0 }] },
    // 下投げ 68° (262, -649)。F-NEW-2: 本家は 6.0% (F21) 単発。
    d: { damage: 6, vx: 262, vy: -649, stun: 0.65, bkb: 65, kbg: 70, angleDeg: 68 },
  },
  marth: {
    // 前投げ 50° (492, -586)。
    f: { damage: 4, vx: 492, vy: -586, stun: 0.55, bkb: 100, kbg: 50, angleDeg: 50 },
    // 後ろ投げ 140° (558, -468)。
    b: { damage: 4, vx: 558, vy: -468, stun: 0.55, bkb: 80, kbg: 60, angleDeg: 140 },
    // 上投げ 93° (-43, -823)。投げ手のラグが 32F のため硬直 0.75s (S-TH3)。
    u: { damage: 5, vx: -43, vy: -823, stun: 0.75, bkb: 70, kbg: 102, angleDeg: 93 },
    // 下投げ 100° (-122, -689)。
    d: { damage: 4, vx: -122, vy: -689, stun: 0.65, bkb: 95, kbg: 57, angleDeg: 100 },
  },
  yoshi: {
    // 前投げ 45° (541, -541)。
    f: { damage: 9, vx: 541, vy: -541, stun: 0.55, bkb: 55, kbg: 66, angleDeg: 45 },
    // 後ろ投げ 45° (515, -515)。
    b: { damage: 9, vx: 515, vy: -515, stun: 0.55, bkb: 55, kbg: 66, angleDeg: 45 },
    u: { damage: 5, vx: 80, vy: -820, stun: 0.6, bkb: 65, kbg: 90, angleDeg: 90 },
    // 下投げ 80° (122, -689)。
    d: { damage: 4, vx: 122, vy: -689, stun: 0.65, bkb: 100, kbg: 25, angleDeg: 80 },
  },
  sephiroth: {
    // 前投げ: 本家は 3.0% (F14) + 投げ 3.0% (F15) = 6.0%・28°。
    f: { damage: 3, vx: 703, vy: -374, stun: 0.55, hits: [{ frame: 14, damage: 3.0 }], bkb: 70, kbg: 68, angleDeg: 28 },
    // 後ろ投げ: 本家は 3.0% (F18) + 投げ 3.5% (F19) = 6.5%・58°。
    b: { damage: 3.5, vx: 404, vy: -647, stun: 0.55, hits: [{ frame: 18, damage: 3.0 }], bkb: 60, kbg: 105, angleDeg: 58 },
    // 上投げ: 本家は 4.0% (F13) + 投げ 3.0% (F14) = 7.0%・98°。
    // 周囲にも 4.0% の判定あり (カービィ式。半径 70 は未確認)。
    u: { damage: 3, vx: 80, vy: -860, stun: 0.6, hits: [{ frame: 13, damage: 4.0 }], collateral: { frame: 14, damage: 4, radius: 70 }, bkb: 70, kbg: 110, angleDeg: 98 },
    // 下投げ: 本家は投げのみ 4.0% (F40)・56°。UFD「40 (throw only)」・
    // SmashWiki「Down throw 4%」・同 Down throw ページ (Hitbox 行なし) の
    // 3 出典が一致。C-2106-NEW4 の「F30 ヒット 4.0%・合計 8.0%」は誤検出
    // (旧コメントの 8.0% 説も誤りのため訂正)。hits は付けない。
    d: { damage: 4, vx: 525, vy: -778, stun: 0.6, bkb: 80, kbg: 94, angleDeg: 56 },
  },
  rob: {
    // 前投げ 8%・45°・BKB 60/KBG 65 (本家 §7)。解放 F11・総 23F (UFD)。
    f: { damage: 8, vx: 566, vy: -566, stun: 0.55, bkb: 60, kbg: 65, angleDeg: 45 },
    // 後ろ投げ 10%・45°・BKB 60/KBG 65。解放 F12・総 26F (UFD)。
    b: { damage: 10, vx: 566, vy: -566, stun: 0.55, bkb: 60, kbg: 65, angleDeg: 45 },
    // 上投げ 12%・80°・BKB 60/KBG 70。解放 F58・総 81F (UFD。KH の 59F は 1F 差)。
    u: { damage: 12, vx: 139, vy: -788, stun: 0.6, bkb: 60, kbg: 70, angleDeg: 80 },
    // 下投げ 5%・埋め。解放 F50・総 75F (UFD)。埋め時間 30F + 0.4×投げ前% (本家)。
    d: { damage: 5, vx: 0, vy: 0, stun: 0.65, bury: true, bkb: 60, kbg: 65, angleDeg: 45 },
  },
  chrom: {
    // 前投げ 5%・45°・BKB 70/KBG 45 (本家 §7)。解放 F15・総 32F。無敵 F1-15。
    f: { damage: 5, vx: 542, vy: -542, stun: 0.55, bkb: 70, kbg: 45, angleDeg: 45 },
    // 後ろ投げ 5%・117° (絶対角度)・BKB 70/KBG 45。解放 F8・総 45F。無敵 F1-8。
    b: { damage: 5, vx: -348, vy: -683, stun: 0.55, bkb: 70, kbg: 45, angleDeg: 117 },
    // 上投げ 6%・97°・BKB 60/KBG 100。解放 F13・総 45F。無敵 F1-13。唯一の撃墜投げ (中央 ~185%〜)。
    u: { damage: 6, vx: -96, vy: -782, stun: 0.75, bkb: 60, kbg: 100, angleDeg: 97 },
    // 下投げ 5%・80°・BKB 65/KBG 90。解放 F16・総 42F。無敵 F1-16。唯一のコンボ投げ。
    d: { damage: 5, vx: 140, vy: -795, stun: 0.65, bkb: 65, kbg: 90, angleDeg: 80 },
  },
  littlemac: {
    // 前投げ 8% (ヒット 4% F15 + 投げ 4%)・45°・BKB 45/KBG 105。解放 F17・総 45F (KH FAF)。
    f: { damage: 4, vx: 478, vy: -478, stun: 0.55, hits: [{ frame: 15, damage: 4 }], bkb: 45, kbg: 105, angleDeg: 45 },
    // 後ろ投げ 9% (ヒット 4% F17 + 投げ 5%)・45°・BKB 42/KBG 130。解放 F19・総 48F。マリオを崖際 140% で撃墜。
    b: { damage: 5, vx: -510, vy: -510, stun: 0.55, hits: [{ frame: 17, damage: 4 }], bkb: 42, kbg: 130, angleDeg: 45 },
    // 上投げ 7% (ヒット 4% F10 + 投げ 3%)・85°・BKB 70/KBG 105。解放 F12・総 41F。
    u: { damage: 3, vx: 79, vy: -902, stun: 0.6, hits: [{ frame: 10, damage: 4 }], bkb: 70, kbg: 105, angleDeg: 85 },
    // 下投げ 7% (ヒット 4% F14 + 投げ 3%)・87°・BKB 50/KBG 88。解放 F16・総 45F。低%で下投げ→弱・ジョルトブロー・上Bへつながる。
    d: { damage: 3, vx: 35, vy: -674, stun: 0.65, hits: [{ frame: 14, damage: 4 }], bkb: 50, kbg: 88, angleDeg: 87 },
  },
  joker: {
    // 前 8%・45°・BKB 65/KBG 65 / 後 10%・131°・BKB 70/KBG 66 /
    // 上 7%・90°・BKB 70/KBG 72 / 下 7%・79°・BKB 55/KBG 95 (UFD)。
    // vx/vy は throwKbVelocity (state 版) で計算 (被害者マリオ・体重 98)。
    f: { damage: 8, vx: 550, vy: -550, stun: 0.55, bkb: 65, kbg: 65, angleDeg: 45 },
    b: { damage: 10, vx: -555, vy: -639, stun: 0.55, bkb: 70, kbg: 66, angleDeg: 131 },
    u: { damage: 7, vx: 80, vy: -834, stun: 0.6, bkb: 70, kbg: 72, angleDeg: 90 },
    d: { damage: 7, vx: 141, vy: -725, stun: 0.65, bkb: 55, kbg: 95, angleDeg: 79 },
  },
};
const PUMMEL_DMG: Partial<Record<CharacterId, number>> = {
  krool: 1.6, kazuya: 3.4, steve: 1.5,
  // §14-6: ピカチュウ 1.0% / カービィ 1.0% / DK 1.6% / フォックス 1.0% /
  // クッパ 1.6% / ガノン 1.6% (UFD)。リンク・マリオは未指定 = 既定 1.3%。
  pikachu: 1.0, kirby: 1.0, donkeyKong: 1.6, fox: 1.0, bowser: 1.6, ganondorf: 1.6,
  chrom: 1.3, // クロム パンメル 1.3% (UFD。既定値と同じだが明示する)。
  littlemac: 1.0, // リトル・マック パンメル 1.0% (UFD)。
  joker: 1.5, // ジョーカー パンメル 1.5% (UFD)。
};
/** DK の担ぎ投げ (本家 §14-6: 担ぎ前 12% / 担ぎ後 13% / 担ぎ上 12% / 担ぎ下 11%)。
    cargoCarry が立っている (運びながら投げる) ときだけこちらを使う。 */
const CARGO_THROW_DEFS: Partial<Record<CharacterId, Partial<Record<ThrowDir, ThrowDef>>>> = {
  donkeyKong: {
    // 担ぎ投げの角度は本家通り (前 60° / 後 72° / 上 92° / 下 46°)。
    // 速度は通常投げと別 (本家は投げごとに BKB/KBG が違う)。上 92° は真上から
    // 2° 後ろへ傾く (vx -29)。下 46° は速度 700・セミスパイク気味の斜め下。
    f: { damage: 12, vx: 382, vy: -663, stun: 0.55, bkb: 90, kbg: 46, angleDeg: 60 },
    b: { damage: 13, vx: 225, vy: -693, stun: 0.55, bkb: 85, kbg: 52, angleDeg: 72 },
    u: { damage: 12, vx: -29, vy: -823, stun: 0.6, bkb: 65, kbg: 53, angleDeg: 92 },
    d: { damage: 11, vx: 486, vy: -503, stun: 0.5, bkb: 70, kbg: 45, angleDeg: 46 },
  },
};
/** 全キャラの投げフレーム (S-M4。UFD の投げ表)。
    releaseF = 投げ成立フレーム (UFD の Hitbox Active の最終値。スティーブは
    「投げ成立」の値)。actF = 行動可能フレーム = UFD Total Frames + 1。
    DK の既存値で検証済み (通常 b: 39→40、u: 43→44、d: 54→55、担ぎ f: 45→46)。
    マリオ前投げは UFD 27 → actF 28 で、SmashWiki の Interruptible 28 と一致する
    (旧「FAF 37」は誤り。SmashWiki の Animation length 42 とも別物)。
    totalF は描画用の総フレーム。UFD に投げのアニメーション長はないため actF と
    同値にしておく (throwAnim.totalF は現在どこからも読まれない)。 */
const THROW_FRAMES: Partial<Record<CharacterId, Partial<Record<ThrowDir, { releaseF: number; actF: number; totalF: number }>>>> = {
  mario: { f: { releaseF: 13, actF: 28, totalF: 28 }, b: { releaseF: 44, actF: 60, totalF: 60 }, u: { releaseF: 18, actF: 40, totalF: 40 }, d: { releaseF: 18, actF: 40, totalF: 40 } },
  link: { f: { releaseF: 13, actF: 38, totalF: 38 }, b: { releaseF: 14, actF: 39, totalF: 39 }, u: { releaseF: 28, actF: 50, totalF: 50 }, d: { releaseF: 24, actF: 49, totalF: 49 } },
  pikachu: { f: { releaseF: 30, actF: 44, totalF: 44 }, b: { releaseF: 26, actF: 50, totalF: 50 }, u: { releaseF: 16, actF: 36, totalF: 36 }, d: { releaseF: 29, actF: 52, totalF: 52 } }, // 下投げ解放F 21→29 (C-2606-NEW1。UFD 下投げ Hitbox Active 29・総 51・5.0%。旧 21 は DrakRoar 投げ表のスマブラ4値 (21*—44。Ultimate は FAF 52) の流用で陳腐化。21F は第1ヒット (置く叩きつけ) で Ultimate では 0%・発生同Fで消滅 (SmashWiki「Pikachu (SSBU)」)。ふっとばしは 29F のため releaseF=29。actF/totalF 52 は変更なし (UFD 総 51 の FAF 規約))
  kirby: { f: { releaseF: 45, actF: 59, totalF: 59 }, b: { releaseF: 41, actF: 50, totalF: 50 }, u: { releaseF: 51, actF: 87, totalF: 87 }, d: { releaseF: 58, actF: 88, totalF: 88 } }, // 上投げ解放F 58→51 (スクリプト＋DrakRoar。UFD 58 と食い違うため要確認)
  fox: { f: { releaseF: 11, actF: 34, totalF: 34 }, b: { releaseF: 10, actF: 50, totalF: 50 }, u: { releaseF: 7, actF: 50, totalF: 50 }, d: { releaseF: 34, actF: 55, totalF: 55 } },
  krool: { f: { releaseF: 28, actF: 40, totalF: 40 }, b: { releaseF: 32, actF: 63, totalF: 63 }, u: { releaseF: 67, actF: 104, totalF: 104 }, d: { releaseF: 40, actF: 74, totalF: 74 } },
  steve: { f: { releaseF: 14, actF: 50, totalF: 50 }, b: { releaseF: 24, actF: 35, totalF: 35 }, u: { releaseF: 19, actF: 48, totalF: 48 }, d: { releaseF: 20, actF: 30, totalF: 30 } },
  kazuya: { f: { releaseF: 42, actF: 76, totalF: 76 }, b: { releaseF: 46, actF: 84, totalF: 84 }, u: { releaseF: 14, actF: 76, totalF: 76 }, d: { releaseF: 34, actF: 55, totalF: 55 } }, // 前投げ解放F 11→42 (5%+5%+投げ2%)。上投げ actF 66→76 (DrakRoar FAF 76・スクリプト 75。UFD 総F 65 と食い違うため要確認)
  bowser: { f: { releaseF: 36, actF: 59, totalF: 59 }, b: { releaseF: 19, actF: 39, totalF: 39 }, u: { releaseF: 57, actF: 75, totalF: 75 }, d: { releaseF: 37, actF: 85, totalF: 85 } },
  ganondorf: { f: { releaseF: 13, actF: 40, totalF: 40 }, b: { releaseF: 14, actF: 50, totalF: 50 }, u: { releaseF: 13, actF: 44, totalF: 44 }, d: { releaseF: 23, actF: 40, totalF: 40 } },
  samus: { f: { releaseF: 16, actF: 42, totalF: 42 }, b: { releaseF: 12, actF: 50, totalF: 50 }, u: { releaseF: 16, actF: 42, totalF: 42 }, d: { releaseF: 21, actF: 38, totalF: 38 } },
  falcon: { f: { releaseF: 13, actF: 33, totalF: 33 }, b: { releaseF: 13, actF: 46, totalF: 46 }, u: { releaseF: 14, actF: 38, totalF: 38 }, d: { releaseF: 21, actF: 40, totalF: 40 } },
  yoshi: { f: { releaseF: 15, actF: 40, totalF: 40 }, b: { releaseF: 20, actF: 44, totalF: 44 }, u: { releaseF: 13, actF: 44, totalF: 44 }, d: { releaseF: 25, actF: 43, totalF: 43 } }, // 下投げ解放F 18→25・actF/totalF 44→43 (UFD Yoshi Down Throw 25/43。2026-11-25 0506 NEW5)
  marth: { f: { releaseF: 15, actF: 32, totalF: 32 }, b: { releaseF: 16, actF: 45, totalF: 45 }, u: { releaseF: 13, actF: 45, totalF: 45 }, d: { releaseF: 16, actF: 43, totalF: 43 } }, // 解放F 前 18→15・後 19→16・下 20→16 (スクリプト＋DrakRoar。UFD と食い違うため要確認)。行動可能F 前 35→32・下 47→43 (DrakRoar FAF 32/43。UFD 総F 前 34・下 46 と食い違う)
  sephiroth: { f: { releaseF: 15, actF: 34, totalF: 34 }, b: { releaseF: 19, actF: 31, totalF: 31 }, u: { releaseF: 14, actF: 32, totalF: 32 }, d: { releaseF: 40, actF: 47, totalF: 47 } }, // 解放F 前 F15・後 F19・上 F14・下 F40 (UFD)。総F 前 34・後 31・上 32・下 47 (UFD)。
  rob: { f: { releaseF: 11, actF: 24, totalF: 24 }, b: { releaseF: 12, actF: 27, totalF: 27 }, u: { releaseF: 58, actF: 82, totalF: 82 }, d: { releaseF: 50, actF: 76, totalF: 76 } }, // 解放F 前 F11・後 F12・上 F58・下 F50。actF = UFD 総F + 1 (前 23・後 26・上 81・下 75)。
  chrom: { f: { releaseF: 15, actF: 32, totalF: 32 }, b: { releaseF: 8, actF: 45, totalF: 45 }, u: { releaseF: 13, actF: 45, totalF: 45 }, d: { releaseF: 16, actF: 42, totalF: 42 } }, // 解放F 前 F15・後 F8・上 F13・下 F16 (UFD)。actF = UFD 総F + 1 (前 31・後 44・上 44・下 41)。ドラフトの「UFDと一致」は FAF との 1F 差 (値は FAF)。
  littlemac: { f: { releaseF: 17, actF: 45, totalF: 45 }, b: { releaseF: 19, actF: 48, totalF: 48 }, u: { releaseF: 12, actF: 41, totalF: 41 }, d: { releaseF: 16, actF: 45, totalF: 45 } }, // 解放F 前 F17・後 F19・上 F12・下 F16。actF = KH FAF (前 45・後 48・上 41・下 45)。旧は FAF+1 で 1F 長かった (NEW2)。
  joker: { f: { releaseF: 9, actF: 30, totalF: 30 }, b: { releaseF: 14, actF: 40, totalF: 40 }, u: { releaseF: 16, actF: 38, totalF: 38 }, d: { releaseF: 23, actF: 41, totalF: 41 } }, // 解放F 前 F9・後 F14・上 F16・下 F23。actF = totalF (検証 E3)。
};
/** DK の通常投げのフレーム (UFD の投げ表: リリース F / 行動可能 F / 総 F)。
    行動可能 F = 投げ終わりに動けるまでの時間。releaseF で相手を放し、actF まで
    投げ手は動けない (本家通り。旧仕様は即リリースで 2F で動けた)。 */
const DK_THROW_FRAMES: Record<ThrowDir, { releaseF: number; actF: number; totalF: number }> = {
  b: { releaseF: 15, actF: 39, totalF: 65 },
  u: { releaseF: 14, actF: 43, totalF: 59 },
  d: { releaseF: 19, actF: 54, totalF: 64 },
  // 前投げは存在しない (前+攻撃 = 担ぎ移行)。未使用のフォールバック。
  f: { releaseF: 15, actF: 40, totalF: 65 },
};
/** DK の担ぎ投げのフレーム (UFD の投げ表)。担ぎ投げは投げモーション中に KB アーマー。 */
const CARGO_THROW_FRAMES: Record<ThrowDir, { releaseF: number; actF: number; totalF: number }> = {
  f: { releaseF: 15, actF: 45, totalF: 64 },
  b: { releaseF: 16, actF: 42, totalF: 59 },
  u: { releaseF: 15, actF: 29, totalF: 49 },
  d: { releaseF: 17, actF: 44, totalF: 59 },
};

/** 投げ定義を返す。未指定は既定値 (前/後 9%、上/下 8%、硬直 0.5〜0.6 秒)。 */
function throwDefOf(charId: CharacterId, dir: ThrowDir, cargo = false): ThrowDef {
  if (cargo) {
    const c = CARGO_THROW_DEFS[charId]?.[dir];
    if (c) return c;
  }
  const t = THROW_DEFS[charId]?.[dir];
  if (t) return t;
  if (dir === "f") return { damage: 9, vx: 720, vy: -260, stun: 0.55 };
  if (dir === "b") return { damage: 9, vx: 680, vy: -260, stun: 0.55 };
  if (dir === "u") return { damage: 8, vx: 80, vy: -820, stun: 0.6 };
  // 下投げ既定 (S-TH3): 打ち上げ vy -350 では被害者が 11F で着地し、投げ手が
  // 行動可能になる 22F 後には地上で硬直中の被害者に上空中が届かない (上空中の
  // 判定は攻撃側の頭部付近のため)。本家では下投げの被害者は追撃時も空中にいる
  // ため、vy -700 (滞空 ~46F)・stun 0.6s (36F) にする。マリオがこの既定を使う。
  return { damage: 8, vx: 0, vy: -700, stun: 0.65 };
}

/** 投げのふっとび倍率 (S-RG3 / S-TH1。本家: 投げのふっとびにもレイジと体重係数が
    掛かる。レイジは攻撃者の蓄積% (35% 開始・最大 1.1 倍)、体重係数は被害者の体重
    (sqrt(100/weight))。applyHit の式と同じ。1v1 ダメージ倍率はふっとびには掛けない) */
function throwKbMult(grabber: FighterState, victim: FighterState): number {
  const rage = 1 + Math.min(0.1, Math.max(0, (grabber.damage - 35) / 115) * 0.1);
  const w = getCharacter(victim.charId)?.weight ?? 100;
  return rage * Math.sqrt(100 / Math.max(50, w));
}

/** 投げの本家 KB 速度 (F2/M-1): ThrowDef に bkb/kbg/angleDeg が揃うと、
    本家 KB 式 KB = ((p/10 + p*d/20) * 200/(w+100) * 1.4 + 18) * KBG/100 + BKB
    (p = 投げ後%、d = 投げダメージ、w = 被害者体重) で速度を計算する。
    陳腐化は F3 と同じく成長項のみ (base + growth * staleKb)、レイジは全体。
    速度 = KB * 9.675 px/s (F9: 0.03u/F × 60 × 5.375px/u。旧 5.841 は
    旧速度換算 3.245px/u の値で本家の 0.60 倍だった)。後ろ投げは角度を後方基準から
    絶対角度に変換する (45° 以下は後方基準、135° 等は絶対角度とみなす)。
    361 は桜井角度 (DK 下投げ)。戻り値 null = 従来経路を使うこと。 */
function throwKbVelocity(state: MatchState, grabber: FighterState, victim: FighterState, t: ThrowDef, dir: ThrowDir, staleKind?: string): { vx: number; vy: number; kb: number } | null {
  if (t.bkb == null || t.kbg == null || t.angleDeg == null) return null;
  const staleMult = staleKind ? staleDamageMult(grabber, staleKind) : 1;
  const staleKb = staleKind ? staleKbMult(grabber, staleKind) : 1;
  const total = t.damage * staleMult * (grabber.charId === "kazuya" && grabber.rage ? 1.1 : 1) * (grabber.winged ? 1.3 : 1) * v1DamageMult(state);
  // S-NEW12: スタミナ制では投げ後%も 20% として扱う (本家 Stamina)。
  const p = state.staminaHp > 0 ? 20 : victim.damage + total;
  const d = t.kbDamage ?? t.damage;
  const w = getCharacter(victim.charId)?.weight ?? 100;
  const base = 18 * (t.kbg / 100) + t.bkb;
  const growth = (p / 10 + (p * d) / 20) * (200 / (w + 100)) * 1.4 * (t.kbg / 100);
  const rage = 1 + Math.min(0.1, Math.max(0, (grabber.damage - 35) / 115) * 0.1);
  // S-2211-02: ふっとび率 (本家 Launch rate)。投げのふっとびにも掛ける。
  // 投げに固定ふっとびはないため無条件に掛ける。角度 (桜井角度) の解決は
  // 倍率後の KB で行う (角度は実際のふっとびから決まる)。
  const kb = (base + growth * staleKb) * rage * state.launchRate;
  let angDeg = t.angleDeg;
  if (angDeg === 361) {
    // 桜井角度 (本家 Sakurai angle。地上: KB<60 で 0°、60–88 で 1–38°、KB≥88 で 38°)
    angDeg = kb < 60 ? 0 : kb >= 88 ? 38 : (kb - 60) * 38 / 28;
  } else if (dir === "b" && angDeg <= 90) {
    // 後ろ投げは角度が後方基準で書かれることがある (マリオ後ろ投げ 45° = 絶対 135°)。
    // 90° 以下は後方基準、90° 超は絶対角度 (ピカチュウ後ろ投げ 135° = 絶対 135°) とみなす。
    angDeg = 180 - angDeg;
  }
  const ang = (angDeg * Math.PI) / 180;
  const speed = kb * 9.675;
  return { vx: speed * Math.cos(ang) * grabber.facing, vy: -speed * Math.sin(ang), kb };
}

// 埋めからの抜け (本家): 蓄積 KB があればその KB で吹っ飛ぶ。なければ 12F ラグ +
// 自動ジャンプ (抜けジャンプはキャラの通常ジャンプ速度とする。推測)。
function buryEscape(f: FighterState) {
  f.buryEscapeT = 12 / 60;
  if (f.storedKb) {
    const s = f.storedKb;
    f.storedKb = null;
    f.vx = s.vx;
    f.vy = s.vy;
    f.hitstun = s.hitstun;
    f.tumble = s.tumble;
    f.tumbleT = 0;
    f.launchVy = s.launchVy;
    f.grounded = false;
    f.groundPlatform = -1;
  } else if (f.grounded) {
    const c = getCharacter(f.charId);
    f.vy = c.jumpVel ?? -300;
    f.grounded = false;
    f.groundPlatform = -1;
  }
}

function releaseThrow(state: MatchState, grabber: FighterState, victim: FighterState, vx: number, vy: number, dmg: number, stun: number, vInput?: FighterInput, bury = false, staleKind?: string, kb?: number) {
  victim.grabbedBy = null;
  grabber.grabbing = null;
  grabber.grabCooldown = 0.3;
  // S-D9b: 投げも陳腐化対象 (本家: 投げ・パンメルも陳腐化する)。ダメージに
  // staleMult、ふっとび速度に staleKbMult を掛け、キューに記録する。
  // 方向別の投げは別ワザとして扱う (fthrow / bthrow / uthrow / dthrow)。
  const throwStaleMult = staleKind ? staleDamageMult(grabber, staleKind) : 1;
  const throwStaleKb = staleKind ? staleKbMult(grabber, staleKind) : 1;
  if (staleKind) pushStaleOnce(grabber, staleKind, state.frame);
  // KB 経路 (F2/M-1): throwKbVelocity が陳腐化を成長項に適用済みのため、
  // ここでは速度に staleKb を掛けない。従来経路のみ掛ける。
  // S-2211-02: ふっとび率。従来経路の投げ速度もふっとびなので掛ける
  // (KB 経路は throwKbVelocity 内で既に掛かっているため二重に掛けない)。
  if (kb == null) { vx *= throwStaleKb * state.launchRate; vy *= throwStaleKb * state.launchRate; }
  // カズヤの怒り (本家 §14-9): 怒り中は投げのダメージも ×1.1。
  // 1v1 ダメージ倍率 (本家 §1-1): 投げのダメージも ×1.2。投げの吹っ飛びは
  // 呼び出し側が投げ前の蓄積%から計算済みのため、撃墜%は変わらない。
  const total = dmg * throwStaleMult * (grabber.charId === "kazuya" && grabber.rage ? 1.1 : 1) * (grabber.winged ? 1.3 : 1) * v1DamageMult(state);
  const damageBeforeThrow = victim.damage;
  victim.damage = Math.min(999, victim.damage + total);
  grabber.dealt += total;
  grabber.dealtRaw += dmg;
  addKoGauge(grabber, victim, total, false);
  addRebelGauge(grabber, victim, total, false, state.fighters.length);
  victim.taken += total;
  // N-FS-ROUTES: 投げのダメージも FSメーターに溜まる (本家: 与えた・受けた
  // ダメージ全般)。applyHit を通らないためここで直接溜める。
  addFsMeterGain(state, grabber, victim, total);
  if (victim.charId === "kazuya" && victim.rage) victim.rageTaken += total;
  if (bury) {
    // 埋め投げ (クルール下投げ 5% / R.O.B. 下投げ 5%): 投げ前の%で埋める (本家)。
    // クルール (60+0.75p)/60 秒、R.O.B. (30+0.4p)/60 秒。
    // 打ち上げない。相手は掴んだ側の足元に立ったまま埋まる (本家と同じ)。
    // (旧: 投げ後の%を使っており約 5.4F 過大評価だった)。
    victim.buried = grabber.charId === "rob"
      ? (30 + 0.4 * damageBeforeThrow) / 60
      : (60 + 0.75 * damageBeforeThrow) / 60;
    victim.vx = 0;
    victim.vy = 0;
    victim.grounded = true;
    victim.hitstun = stun;
    victim.lastHitBy = grabber.id;
    victim.lastHitDeadly = false;
    victim.lastHitAngleRad = null;
    victim.lastHitAt = state.time;
    victim.flashing = 0.1;
    victim.diPending = false;
    return;
  }
  victim.vx = vx;
  victim.vy = vy;
  victim.grounded = false;
  // 投げのヒットストゥンは本家と同じくふっとび (KB) に比例する (本家式 0.4×KB、
  // バルーン頭打ち + S-HS1 再伸長つき)。旧: 固定 stun (後ろ投げ 0.55s = 33F) のため
  // 高%でも 33F で行動可能になり、復帰 (操舵+ジャンプ+上B) で助かりすぎた。
  // マリオ後ろ投げの復帰あり境界が ~333% (本家 ~200%) だった主因。
  // 速度→KB の換算は applyHit の逆算 (速度 = KB×1.0817)。stun は最低値として残す
  // (弱い投げの既定ヒットストゥンを下回らない)。埋め投げは上の早期 return で別扱い。
  victim.hitstun = Math.max(stun, hitstunSeconds(Math.hypot(vx, vy) / 1.0817));
  victim.lastHitBy = grabber.id;
  victim.lastHitDeadly = predictKoBeforeAct(state, victim);
  const throwSpd = Math.hypot(victim.vx, victim.vy);
  victim.lastHitAngleRad = throwSpd > 1 ? Math.atan2(victim.vy, victim.vx) : null;
  victim.lastHitAt = state.time;
  victim.flashing = 0.1;
  // 投げの DI (GAME_FEEL §3/§4): タンブルする投げのみ DI が効く。投げはヒットラグが
  // 無いため、投げの瞬間のスティックで角度・速度を変える (applyDi と同じ計算。
  // LSI も含む)。タンブルしない弱い投げは DI 不可。
  // F2: KB 経路では本家通り KB > 80 でタンブル (速度 380px/s は KB ~65 相当で
  // 0% の弱い投げまでタンブルさせていた)。従来経路は速度判定のまま。
  if (kb != null ? kb > 80 : Math.hypot(vx, vy) > 380) {
    victim.tumble = true;
    victim.tumbleT = 0;
    if (vInput) applyDi(victim, vInput);
  }
  // 投げはヒットラグがないため DI の最終フレームは来ない。古い予約を消す。
  victim.diPending = false;
}

function syncEdges(f: FighterState, input: FighterInput) {
  f.prevAttack = !!input.attack;
  f.prevJump = !!input.jump;
  f.prevShield = !!input.shield;
  f.prevSpecial = !!input.special;
  f.prevGrab = !!input.grab;
  f.prevTaunt = !!input.taunt;
  f.prevDown = !!input.down;
  f.prevLeft = !!input.left;
  f.prevRight = !!input.right;
  f.prevUp = !!input.up;
}

/** 受け身が成立するまでの時間 (秒)。ファイターが 11F 以内に地面・壁・天井に
    当たる場合、その時間を返す。当たらない場合は Infinity。
    シールドを押したとき、受け身が成立しそうなら空中回避より受け身を優先する
    (本家と同じく、着地直前のシールドは受け身になる。空中回避のヒットストゥン
    キャンセルが 13F から出せるため、優先順位を付けないとタンブル中の受け身が
    ほぼ不可能になってしまう)。 */
function timeToSurface(f: FighterState, state: MatchState): number {
  let best = Infinity;
  const g = GRAVITY * wingedChar(f).gravity;
  for (const p of state.platforms) {
    // 一方通行の足場は上から乗る (着地・受け身の対象) が、壁・天井は素通りする。
    // 旧仕様は oneWay を丸ごと無視したため、足場へ落ちる直前のシールドが
    // 受け身にならず空中回避 (ヒットストゥンキャンセル) になって場外へ飛んだ
    // (ボウザー L4)。地面の計算だけ oneWay にも適用する。
    const overlapX = f.x + f.w > p.x && f.x < p.x + p.w;
    const overlapY = f.y + f.h > p.y && f.y < p.y + p.h;
    if (overlapX && overlapY) return 0; // すでに壁・天井に接している
    // 地面 (上から乗る): 横が重なっていて、下へ向かっている (上昇中は戻ってくる時間も含む)
    if (overlapX && f.y + f.h <= p.y) {
      const dist = p.y - (f.y + f.h);
      const disc = f.vy * f.vy + 2 * g * dist;
      const t = (-f.vy + Math.sqrt(Math.max(0, disc))) / g;
      if (t >= 0) best = Math.min(best, t);
    }
    if (p.oneWay) continue; // 壁・天井は一方通行を素通りする
    // 壁 (横から当たる): 縦が重なっていて、壁へ向かっている
    if (overlapY) {
      if (f.vx > 0 && f.x + f.w <= p.x) {
        const t = (p.x - (f.x + f.w)) / f.vx;
        if (t >= 0) best = Math.min(best, t);
      } else if (f.vx < 0 && f.x >= p.x + p.w) {
        const t = ((p.x + p.w) - f.x) / -f.vx;
        if (t >= 0) best = Math.min(best, t);
      }
    }
    // 天井 (下から当たる): 横が重なっていて、上へ向かっている。
    // 重力で止まる前に届かない場合は当たらない。
    if (overlapX && f.y >= p.y + p.h && f.vy < 0) {
      const dist = f.y - (p.y + p.h);
      const rise = (f.vy * f.vy) / (2 * g);
      if (dist <= rise) {
        const t = (-f.vy - Math.sqrt(Math.max(0, f.vy * f.vy - 2 * g * dist))) / g;
        if (t >= 0) best = Math.min(best, t);
      }
    }
  }
  return best;
}

//** 壁に接しているか。戻り値は壁ジャンプで押し出す方向 (壁が右側なら -1、左側なら +1)。
//    本家の壁ジャンプと同じく、壁に張り付いた状態でジャンプすると壁から離れる方向へ跳ぶ。 */
/** 壁ジャンプの初速倍率 (S-2203-01。本家 SmashWiki「Wall jump」の高さ (u) から換算)。
    高さは初速の 2 乗に比例するため、倍率 = √(本家高さ比 / 現行の高さ比)。
    本家高さ (マリオ比): ファルコン 38.5/29.263 = 1.316、リトル・マック 36.26/29.263 = 1.239、
    ピカチュウ 34.29/29.263 = 1.172、マリオ 1.00、サムス 28.35/29.263 = 0.969、
    ジョーカー 27.363/29.263 = 0.935、フォックス 22.05/29.263 = 0.754。
    現行の高さ比 (jumpVel²/gravity から算出): ファルコン 1.028、マック 1.036、
    ピカチュウ 0.977、サムス 1.019、ジョーカー 0.906、フォックス 0.964。
    横速度 420 は本家側の値が未確認のため対象外 (全キャラ共通のまま)。 */
const wallJumpVelMult: Record<string, number> = {
  falcon: 1.1313, littlemac: 1.0934, pikachu: 1.0951, mario: 1.0,
  samus: 0.9753, joker: 1.0161, fox: 0.8843,
};

function wallSide(f: FighterState, state: MatchState): -1 | 0 | 1 {
  if (f.grounded) return 0;
  for (const p of state.platforms) {
    if (p.oneWay) continue;
    const overlapY = f.y + f.h > p.y + 4 && f.y < p.y + p.h - 4;
    if (!overlapY) continue;
    // ファイターの右側が壁に接している → 左へ跳ぶ
    if (f.x + f.w >= p.x - 2 && f.x + f.w <= p.x + 10) return -1;
    // ファイターの左側が壁に接している → 右へ跳ぶ
    if (f.x <= p.x + p.w + 2 && f.x >= p.x + p.w - 10) return 1;
  }
  return 0;
}

/**
 * 同時 KO のサドンデス移行 (§42 GAME SET ガード)。
 * 決着が付いたのと同じティックで勝者側もストック 0 になった場合、本家通り
 * サドンデスへ移行する。最初の KO を取り消し (ストック・KO 数・KO イベントを
 * 戻す)、両者をスポーンに戻して 300% にする (時間切れの同点時と同じ初期化)。
 */
function startSuddenDeathFromSimultaneousKO(state: MatchState, second: FighterState): void {
  // S-NEW24: 最初に KO された人 (ストック 0・脱落していない人) を取り消す。
  // 2人対戦では従来通り「second でない方」になる。
  const loser = state.fighters.find((g) => g.id !== second.id && g.stocks === 0 && !g.eliminated)
    ?? state.fighters.find((g) => g.id !== second.id);
  if (!loser) return;
  // S-NEW24-B: 同ティックで最終ストックを失って脱落した者もサドンデスに
  // 参加させる (本家 SmashWiki「Sudden Death」: 3人以上では同点1位の全員が
  // 参加する。同ティック全員喪失なら全員が同点1位のため全員参加)。
  // 処理順の都合で先に eliminated になった者をここで復帰させる。脱落が
  // 別ティックの者は対象外 (早期脱落者は参加しない)。
  const sameTickEliminated = state.fighters.filter((g) => g.eliminated && (g.eliminatedFrame ?? -1) === state.frame);
  const reviveIds = new Set<number>();
  const reviveList: FighterState[] = [];
  for (const o of [loser, ...sameTickEliminated]) {
    // 二重復帰 (fallback の loser が同ティック脱落者と重なる場合) と、
    // KO されていない者 (stocks > 0) の誤復帰を防ぐ。
    if (o.stocks > 0 || reviveIds.has(o.id)) continue;
    reviveIds.add(o.id);
    reviveList.push(o);
  }
  // 最初の KO を取り消す (復帰対象の全員分)。
  for (const o of reviveList) {
    o.stocks += 1;
    o.koCount = Math.max(0, o.koCount - 1);
    // 脱落していた者は脱落を解く (下のスポーン初期化ループに含まれる)。
    o.eliminated = false;
    o.eliminatedFrame = -1;
    // 撃墜数も戻す (P1)。最初の KO で加算された killer の kos を 1 戻す。
    if (o.lastHitBy != null && o.lastHitBy !== o.id) {
      const killer = state.fighters.find((k) => k.id === o.lastHitBy);
      if (killer) killer.kos = Math.max(0, killer.kos - 1);
    } else {
      // 自滅数も戻す (138)。最初の KO が自滅だった場合、sds を 1 戻す。
      const li = state.fighters.indexOf(o);
      state.sds[li] = Math.max(0, state.sds[li] - 1);
    }
    for (let i = state.koEvents.length - 1; i >= 0; i--) {
      if (state.koEvents[i].fighter === o.id) { state.koEvents.splice(i, 1); break; }
    }
  }
  state.winner = null;
  state.finishing = 0;
  state.finishingFrame = 0;
  state.slowmoT = 0;
  state.timeoutWin = false;
  // サドンデス開始 (時間切れの同点時と同じ)。
  state.suddenDeath = true;
  // R-1906-NEW1: サドンデス参加者を記録する (脱落していない者。
  // 同ティック脱落者は上で復帰済みのため含まれる。サーバー側の記録と同型)。
  state.suddenDeathParticipants = state.fighters.filter((f) => !f.eliminated).map((f) => f.id);
  state.suddenDeathT = 0;
  state.blastScale = 1;
  state.blastLineScale = 1;
  state.bobOmbNextT = SUDDEN_DEATH_BOBOMB_FIRST_S;
  state.shake = 1;
  state.shakeKind = "large";
  // 両者をスポーンに戻す (両方ブラスト外にいるため)。復活リセットと同じ要領で
  // 状態を整え、サドンデス開始の 300% にする。
  // S-0306-NEW17: 体力制では 300% ではなく HP 1 (damage = staminaHp - 1)。
  const stage = getStage(state.stageId);
  for (const f of state.fighters) {
    // S-NEW24: 脱落者はサドンデスに参加しない (スポーンに戻さない)。
    if (f.eliminated) continue;
    const spawn = state.matchSpawns?.[f.id - 1] ?? stage.spawns[f.id - 1];
    f.x = spawn.x;
    f.y = spawn.y - f.h;
    f.vx = 0;
    f.vy = 0;
    f.damage = state.staminaHp > 0 ? state.staminaHp - 1 : 300;
    f.hitstun = 0;
    f.flashing = 0;
    f.attack = null;
    f.smashCharge = null;
    f.dodge = null;
    f.punchCharging = false;
    f.hammerCharging = false;
    f.hammerCharge = 0;
    f.hammerRecoilT = 0;
    f.punchCharge = 0;
    f.helpless = false;
    f.ledge = null;
    f.ledgeGrabs = 0;
    f.ledgeRegrabs = 0;
    f.ledgeGrabbed = false;
    f.reflectExtendT = 0;
    f.tripT = 0;
    f.tripLockT = 0;
    f.throwGraceT = 0;
    f.gracePummel = false;
    f.throwInputBuffer = null;
    f.respawn = 0;
    // N-RESULT-MISSING: サドンデス開始でふっとばし計測をリセットする。
    f.launching = false;
    f.launchStartX = null;
    f.launchStartY = null;
    f.invuln = RESPAWN_INVULN;
    f.grounded = false;
    f.groundPlatform = -1;
    f.fastFall = false;
    f.landingLag = 0;
    f.meteorSlam = false;
    f.tumble = false;
    f.tumbleT = 0;
    f.grabbedBy = null;
    f.grabbing = null;
    if (f.commandGrab) releaseCommandGrab(state, f);
  }
}

/** 1 フレームぶん進める。外部からは stepMatch() を推奨。 */

/** S-CLANK: 相殺の対象になる攻撃か (地上の単発近接攻撃のみ。v1)。
    多段・飛び道具・つかみ系・上昇系の多段チックは対象外 (次回以降)。
    除外条件は hasMelee (tickOnce 内) と同じ。 */
function clankEligibleAttack(f: FighterState, atk: NonNullable<FighterState["attack"]>): boolean {
  if (!(atk.grounded ?? f.grounded) || !f.grounded) return false;
  const d = attackDefOf(f, atk.kind);
  if (d.hits != null) return false;
  const beh = behaviorOf(f, atk.kind);
  const spec = (atk.kind === "neutralB" || atk.kind === "sideB" || atk.kind === "upB" || atk.kind === "downB") ? specialDefOf(f, atk.kind) : null;
  if (spec?.projectile || beh === "thunder") return false;
  // C-1306-NEW4: 反逆の守りは判定のない構え (hasMelee でも除外済み)。
  // 除外しないと近接攻撃がここで相殺して吸収経路 (applyHit の反逆の守り
  // 分岐) に届かず、構えが何も吸収できない。
  // C-1306-NEW4 フォローアップ: テトラカーンもカウンター構えのため相殺の
  // 対象外 ("counter" と同じ扱い)。本家ではテトラカーンは近接攻撃に
  // カウンターで反撃するのが正しい挙動で、相殺で不発になる旧挙動の方が誤り。
  // (behaviorOf の修正だけでは足りない: 構えの behavior が正しく
  // "tetrakarn" を返すようになっても、構え自体が相殺対象になるため
  // ここでの除外が必要。)
  if (beh === "inhale" || beh === "handSlap" || beh === "stone" || beh === "elytra" || beh === "darkDive" || beh === "flyingSlam" || beh === "flameChoke" || beh === "heavensDoor" || beh === "falconDive" || beh === "counter" || beh === "raptorBoost" || beh === "eggLay" || beh === "eggRoll" || beh === "yoshiBomb" || beh === "minecart" || beh === "mine" || beh === "tnt" || beh === "summonBench" || beh === "fludd" || beh === "rebelsGuard" || beh === "tetrakarn") return false;
  if (atk.kind === "dragonUppercut" || atk.kind === "gatesOfHell" || atk.kind === "rageDrive") return false;
  const isRise = beh === "spinRise" || beh === "punchRise" || beh === "spinningKong" || beh === "finalCutter" || beh === "spinAttack" || beh === "fortress" || beh === "devilWings" || beh === "screwAttack" || beh === "risingUppercut"; // darkDive は上の除外で既に false
  if (isRise || beh === "tornado") return false;
  return true;
}

/** S-CLANK: 地上攻撃同士の相殺 (本家 SmashWiki「Priority」)。
    両者の判定円が重なれば相殺。ダメージ差 9% 以内なら両者リバウンド、
    超えれば弱い方だけリバウンドし、強い方の技は継続する。相殺したフレームは
    どちらも相手の技に当たらない (呼出側は hit を立てないこと)。
    相殺した場合は true を返す。 */
function resolveClank(f: FighterState, d: AttackDef, center: Vec2, victim: FighterState, players = 2): boolean {
  const vAtk = victim.attack;
  const fAtk = f.attack;
  if (!vAtk || !fAtk) return false;
  if (!f.grounded || !victim.grounded) return false;
  if (!clankEligibleAttack(victim, vAtk)) return false;
  const d2 = attackDefOf(victim, vAtk.kind);
  // 相手の技がアクティブ窓内か (float 誤差は +1e-9 で吸収。inActive と同じ慣習)。
  if (!(vAtk.t + 1e-9 >= d2.startup && vAtk.t <= d2.startup + d2.active + 1e-9)) return false;
  const center2 = hitboxCenter(victim, d2);
  const dx = center.x - center2.x;
  const dy = center.y - center2.y;
  const rr = d.radius + d2.radius;
  if (dx * dx + dy * dy > rr * rr) return false;
  // ダメージ比較 (ため・dmgScale 適用後、1v1 倍率適用前。S-SM1: ためは 1.4 倍)。
  // チャージ系 (ジャイアントパンチ等) はダメージに織り込み済みのため掛けない。
  // フレアブレードは charge がフレーム数 (0..240) のため、ため倍率の対象外
  // (NEW14 付随の既存バグ修正: 旧は 1+0.4×240 = 97 倍で 999% になっていた)。
  const chargeOf = (beh: SpecialBehavior | null, atk: { charge?: number }, charId: CharacterId): number =>
    (beh === "chargePunch" || beh === "flareBlade" || (beh === "dashHit" && charId === "pikachu") || (beh === "hammer" && charId === "kirby")) ? 1 : 1 + 0.4 * (atk.charge ?? 0);
  const dmgA = d.damage * chargeOf(behaviorOf(f, fAtk.kind), fAtk, f.charId) * (fAtk.dmgScale ?? 1);
  const dmgV = d2.damage * chargeOf(behaviorOf(victim, vAtk.kind), vAtk, victim.charId) * (vAtk.dmgScale ?? 1);
  const strongDmg = Math.max(dmgA, dmgV);
  const bothRebound = Math.abs(dmgA - dmgV) <= 9;
  // リバウンド長 R = floor((d+4)x15/8)、最大 58F (本家「Priority」)。
  const reboundF = Math.min(58, Math.floor((strongDmg + 4) * 15 / 8));
  // まず強い方の技のヒットストップ分だけフリーズする。
  const strongDef = dmgA >= dmgV ? d : d2;
  const hitstop = hitlagSeconds(strongDmg, !!strongDef.electric, false, strongDef.hitlagMult ?? 1, false, players);
  const rebounders: FighterState[] = bothRebound ? [f, victim] : dmgA < dmgV ? [f] : [victim];
  for (const r of rebounders) {
    const other = r === f ? victim : f;
    r.attack = null;
    r.smashCharge = null;
    r.hitstun = Math.max(r.hitstun, reboundF / 60);
    r.hitlag = Math.max(r.hitlag, hitstop);
    // リバウンドで後方へ押し出される (本家: リバウンドアニメーションで後退する。
    // 強い方の技が継続するため、押し出しがないと次ティックにそのまま当たってしまう)。
    const away = (r.x + r.w / 2 >= other.x + other.w / 2 ? 1 : -1) as 1 | -1;
    r.vx = away * 240;
    r.tumble = false;
    r.fastFall = false;
  }
  return true;
}

// ---- 片翼の天使の発動% (1106 NEW5。SmashWiki「Winged Form」の表)。
// stockDiff = セフィロスのストック − リーダーのストック (−2..+2)。
// pctDiff = セフィロス% − 相手% (正 = セフィロスが高い)。
// 印刷式のうち 3 行 (−2 の 70–80% 帯・−1 の 80–90% 帯・0 の 90–100% 帯) は
// 境界で不整合のため、端点間線形補間で再現する。例表 (L90-98) の固定点
// (相手 0% で +2 → 103.34%、相手 150% で −2 → 41.54%、相手 50% で −1 →
// 51.54%、相手 100% で +1 → 97.5%、相手 200% で 0 → 91.67%) と一致する。
function wingActivationPct(stockDiff: number, pctDiff: number): number {
  switch (stockDiff) {
    case -2:
      if (pctDiff > -70) return 30;
      if (pctDiff >= -120) return 45 - 0.3 * (120 + pctDiff);
      if (pctDiff > -320) return 60;
      if (pctDiff >= -370) return 70 + (-320 - pctDiff) * 0.2;
      return 80;
    case -1:
      if (pctDiff > 40) return 40;
      if (pctDiff >= -10) return 55 - 0.3 * (10 + pctDiff);
      if (pctDiff > -210) return 70;
      if (pctDiff >= -310) return 80 + (-210 - pctDiff) * 0.1;
      return 90;
    case 0:
      if (pctDiff > -100) return 80;
      if (pctDiff >= -150) return 90 - 0.2 * (100 + pctDiff);
      return 100;
    case 1:
      if (pctDiff > 10) return 85;
      if (pctDiff >= -40) return 95 + 0.2 * (10 - pctDiff);
      return 105;
    default: // +2
      if (pctDiff > 120) return 90;
      if (pctDiff >= 70) return 100 + 0.2 * (120 - pctDiff);
      return 110;
  }
}
// ---- 片翼の天使の発動ポイント (本家。ストック差で決まる。0 で終了)。
const WING_POINTS_BY_STOCK_DIFF = [110, 100, 90, 65, 50];

function tickOnce(state: MatchState, inputs: FighterInput[]) {
  const stage = getStage(state.stageId);
  state.frame += 1;
  state.time += STEP;
  // 変形を進める (フォーム境界で足場を差し替える。カウントダウン中は
  // fightTime が止まるため変化しない)。動く足場の前に呼ぶこと。
  updateStageTransform(state);
  // ブリンスタの酸を進める (196Z3 6-10 P2。変形の直後に呼ぶ)。
  updateAcid(state);
  // 動く足場を進める (カウントダウン中は fightTime が止まるため静止)
  updateMovingPlatforms(state);
  if (state.koZoom) {
    state.koZoom.t -= STEP;
    if (state.koZoom.t <= 0) state.koZoom = null;
  }
  // 腹ブレイク演出 (KR-1 破砕)・下ブラスト KO シネマティック (DOWN-KO-CINE) の減衰。
  if (state.bellyBreak) {
    state.bellyBreak.t -= STEP;
    if (state.bellyBreak.t <= 0) state.bellyBreak = null;
  }
  if (state.downKoCine) {
    state.downKoCine.t -= STEP;
    if (state.downKoCine.t <= 0) state.downKoCine = null;
  }
  // スペシャルズーム (NEW_CHARS N11): ファルコンパンチのヒット時の演出タイマー。
  if (state.specialZoom) {
    state.specialZoom.t -= STEP;
    if (state.specialZoom.t <= 0) state.specialZoom = null;
  }
  // フィニッシュズーム・ヒットズーム (CAMERA §33)。
  if (state.finishZoom) {
    state.finishZoom.t -= STEP;
    if (state.finishZoom.t <= 0) { state.finishZoom = null; state.finishZoomVictimId = null; }
  }
  if (state.hitZoom) {
    state.hitZoom.t -= STEP;
    if (state.hitZoom.t <= 0) state.hitZoom = null;
  }
  // シェイクの減衰 (CAMERA §33 / C1): エンジンで減衰させる (4.8/秒。旧 UI 減衰 0.08/フレームと同じ速度)。
  // オンラインはサーバ (server.js の移植エンジン) が同じ tickOnce を回すため、
  // サーバ側の shake もここで減衰する (C1 の根本修正。UI 側の減衰は二重になるため廃止)。
  state.shake = Math.max(0, state.shake - STEP * 4.8);
  if (state.finishing > 0) {
    state.finishing -= STEP;
    if (state.finishing <= 0) {
      state.over = true;
      state.finishing = 0;
    }
  }
  // カウントダウン中はファイターを動かさない
  if (state.countdown > 0) {
    state.countdown = Math.max(0, state.countdown - STEP);
    if (state.countdown === 0) state.goTimer = 0.8;
    return;
  }
  if (state.goTimer > 0) state.goTimer = Math.max(0, state.goTimer - STEP);
  state.fightTime += STEP;
  // N-QP-FSITEM: FSメーターの自然回復 (本家: 1pt/15F = 4pt/秒 = 0.2%/秒。
  // 試合開始 1 秒間は溜まらない。人数倍率は applyHit と同じ)。
  if (state.fsMeterOn && state.fightTime > 1) {
    const fsRate = state.fighters.length <= 2 ? 1 : state.fighters.length === 3 ? 0.94 : state.fighters.length === 4 ? 0.9 : state.fighters.length === 5 ? 0.8 : state.fighters.length === 6 ? 0.74 : state.fighters.length === 7 ? 0.66 : 0.6;
    const fsGain = 0.2 * STEP * fsRate;
    for (const f of state.fighters) {
      if (!f.eliminated && (f.fsMeter ?? 0) < 100) f.fsMeter = Math.min(100, (f.fsMeter ?? 0) + fsGain);
    }
  }
  // N-FS-DRAIN / N-FS-TRIGGER: 満タン後の枯渇と待機管理 (本家 SmashWiki
  // 「Final Smash Meter」: v4.0.0 以降、満タンになると 20 秒で完全に枯渇し、
  // 切りふだ待機を失う)。満タンの間は fsFullT を進め、20 秒でメーターを 0 に
  // 戻す。満タンでない間は待機を解く。スピリットバトル・スマッシュボール／
  // ビクトリー由来の切りふだには本家は適用されないが、xcord にはその区別が
  // ないため全満タンに適用する。
  if (state.fsMeterOn) {
    for (const f of state.fighters) {
      if (f.eliminated) continue;
      if ((f.fsMeter ?? 0) >= 100) {
        f.fsStandby = true;
        f.fsFullT = (f.fsFullT ?? 0) + STEP;
        if (f.fsFullT >= 20) {
          f.fsMeter = 0;
          f.fsFullT = 0;
          f.fsStandby = false;
        }
      } else {
        f.fsFullT = 0;
        f.fsStandby = false;
      }
    }
  }

  for (const f of state.fighters) {
    // S-NEW24: 脱落したファイターはシミュレーションしない (3〜4人乱闘)。
    if (f.eliminated) continue;
    // S-NEW20: しゃがみ歩きフラグは毎ティック初期化 (移動ブロックで立てる)。
    f.crawling = false;
    // N-RESULT-MISSING: 最高蓄積 (結果画面用)。ダメージが変わる経路は多いため、
    // 毎ティックの最大値を取る (1 ティックの粒度で十分)。
    f.peakDamage = Math.max(f.peakDamage ?? 0, f.damage);
    // V-1706-NEW10: 初被弾フラグ (本家 Damage meter: 一度でもダメージを受けると
    // 小数点セパレータが上にずれたままになる。ストックを失っても 0% に回復しても戻らない)。
    if (f.damage > 0) f.everDamaged = true;
    // V-2209-NEW6: 回復量の集計。ダメージが減った分を回復として数える。
    // 復活中 (respawn > 0) の 0 リセットと練習モードのダミー設定は回復ではないため除外。
    // 現状は回復手段がエンジンに存在しないため常に 0 のまま。
    const prevDmg = f.prevDamage ?? f.damage;
    if (f.damage < prevDmg && f.respawn <= 0 && !state.training) f.totalHeal = (f.totalHeal ?? 0) + (prevDmg - f.damage);
    f.prevDamage = f.damage;
    // N-RESULT-MISSING: ふっとばし距離の計測。空中でヒットストゥン・タンブル
    // している間を「吹っ飛び中」とし、開始位置からの移動距離を追う。着地・
    // 行動可能・撃墜で確定する (撃墜時は KO 処理側で確定する)。単位は m。
    const launchedNow = !f.grounded && (f.hitstun > 0 || f.tumble);
    if (launchedNow && !f.launching) {
      f.launching = true;
      f.launchStartX = f.x + f.w / 2;
      f.launchStartY = f.y + f.h / 2;
    } else if (!launchedNow && f.launching) {
      const ldx = (f.x + f.w / 2) - (f.launchStartX ?? f.x + f.w / 2);
      const ldy = (f.y + f.h / 2) - (f.launchStartY ?? f.y + f.h / 2);
      f.maxLaunchDist = Math.max(f.maxLaunchDist ?? 0, Math.hypot(ldx, ldy) / LAUNCH_PX_PER_METER);
      f.launching = false;
      f.launchStartX = null;
      f.launchStartY = null;
    }
    // S-NEW22: 空中・ヒットストップ中はターンアラウンドをやめる。
    if (!f.grounded || f.hitstun > 0) { f.turnaroundT = -1; f.turnaroundDir = 0; }
    const input = inputs[f.id - 1] ?? EMPTY_INPUT;
    // ONL-NEW-8: 攻撃を出した回数 (結果画面の命中率用)。このティックの開始時に
    // 攻撃オブジェクトが無かったのに終了時に有れば、新規の攻撃開始として数える
    // (参照比較のため、同じ攻撃が続くティックでは数えない)。
    const atkBefore = f.attack;
    // 片翼の天使: 発動中は移動系ステータスに倍率が掛かる (wingedChar)。
    const char = wingedChar(f);
    f.attackCooldown = Math.max(0, f.attackCooldown - STEP);
    // N-FS-TRIGGER: 発動後の再発動ロックを減らす。
    f.fsTriggerT = Math.max(0, (f.fsTriggerT ?? 0) - STEP);
    // やられポーズの保持 (本家 B-2 の 6 つ目): ヒットストップ中は
    // ヒットストゥンを減らさない (止まっている間は姿勢が変わらない)。
    if (f.hitlag <= 0) f.hitstun = Math.max(0, f.hitstun - STEP);
    // パリィ禁止タイマーもシールドストゥンと並行して減らす (本家: ストゥン終了 +3F まで禁止)。
    if (f.hitlag <= 0) f.parryLockout = Math.max(0, f.parryLockout - STEP);
    // SDI 逓増の途切れ (S-SDI2): ヒットストゥン・ヒットラグ・タンブル・DI 予約が
    // 全て無い状態が 0.25 秒続いたら、連続ヒット数をリセットする (コンボ終了)。
    // ラピッドジャブのヒット間の短い隙 (数F) ではリセットされない。
    if (f.sdiHitCount > 0 && f.hitstun <= 0 && f.hitlag <= 0 && !f.tumble && !f.diPending) {
      f.sdiFreeT += STEP;
      if (f.sdiFreeT > 0.25) { f.sdiHitCount = 0; f.sdiFreeT = 0; }
    } else {
      f.sdiFreeT = 0;
    }
    f.invuln = Math.max(0, f.invuln - STEP);
    // シールドストゥン (S-SH1): hitstun と並行して減らす。0 になればシールド解除可。
    if (f.shieldStunT > 0) f.shieldStunT = Math.max(0, f.shieldStunT - STEP);
    // 崖つかみ無敵の遅延 (L-1): 2F 経ったら無敵を付ける。崖を離れていたら付けない。
    if (f.ledgeInvulnDelayT > 0) {
      f.ledgeInvulnDelayT = Math.max(0, f.ledgeInvulnDelayT - STEP);
      if (f.ledgeInvulnDelayT <= 0) {
        if (f.ledge && f.ledgeInvulnAmt > 0) f.invuln = Math.max(f.invuln, f.ledgeInvulnAmt);
        f.ledgeInvulnAmt = 0;
      }
    }
    // 壁受け身ジャンプの受付窓 (T-2): 5F で切れる。
    if (f.wallTechJumpT > 0) f.wallTechJumpT = Math.max(0, f.wallTechJumpT - STEP);
    // 被弾フラッシュもヒットストップ中は減らさない (同上)。
    if (f.hitlag <= 0) f.flashing = Math.max(0, f.flashing - STEP);
    f.parryFlash = Math.max(0, f.parryFlash - STEP);
    f.grabImmune = Math.max(0, f.grabImmune - STEP);
    f.diFlashT = Math.max(0, f.diFlashT - STEP);
    f.ledgeAnimT = Math.max(0, f.ledgeAnimT - STEP);
    // 空中滞在時間 (GAME_FEEL §4: 崖無敵式の a)。着地で 0 に戻し、崖の再つかみ回数もリセットする。
    if (f.grounded) { f.airT = 0; f.ledgeRegrabs = 0; f.ledgeGrabbed = false; f.tetherGrabs = 0; f.launchSpeed = 0; f.launchAngleDeg = 0; f.untechable = false; f.groundTime += STEP; f.macJoltAirUsed = false; }
    else { f.airT += STEP; f.airTime += STEP; }
    f.jumpBuffer = Math.max(0, f.jumpBuffer - STEP);
    // S-2106-24: すり抜け降りの 6F フリック窓 (本家 pass_flick_y = 6F)。
    // 下入力の立ち上がりから 6F の間、すり抜け足場に着地すれば降りられる。
    // 強い下入力 (stickY 0.6875 以上・キーボードは常に強い) でのみバッファが立つ。
    // 減らしてから立てる (立てたティックは 6F 丸ごと残る)。降り後 2F の硬直
    // (passLagT) もここで減らす。
    f.downBuffer = Math.max(0, f.downBuffer - STEP);
    if (input.down && !f.prevDown && (input.stickY == null || input.stickY >= 0.6875)) f.downBuffer = 6 / 60;
    f.passLagT = Math.max(0, f.passLagT - STEP);
    f.grabCooldown = Math.max(0, f.grabCooldown - STEP);
    f.grabWhiff = Math.max(0, f.grabWhiff - STEP);
    f.pummelCd = Math.max(0, f.pummelCd - STEP);
    f.ledgeCooldown = Math.max(0, f.ledgeCooldown - STEP);
    f.shieldDrop = Math.max(0, f.shieldDrop - STEP);
    f.parryWindow = Math.max(0, f.parryWindow - STEP);
    const sbWas = f.shieldBreak;
    f.shieldBreak = Math.max(0, f.shieldBreak - STEP);
    // シールドブレイク中のマッシュ (本家: 1 入力で -3F。ふらふらから早く復帰)。
    if (f.shieldBreak > 0) {
      const mashSb = (input.attack && !f.prevAttack) || (input.jump && !f.prevJump) || (input.special && !f.prevSpecial) || (input.shield && !f.prevShield) ||
        (input.left && !f.prevLeft) || (input.right && !f.prevRight) || (input.up && !f.prevUp) || (input.down && !f.prevDown);
      if (mashSb) f.shieldBreak = Math.max(0, f.shieldBreak - 3 / 60);
    }
    // ブレイク終了でシールドは 75% まで回復 (本家 shield_reset = 37.5/50)。
    // S-NEW14: 立ち上がりに 31F の無敵を付与する (本家 furafura_stand_whole_hit_xlu_frame)。
    if (sbWas > 0 && f.shieldBreak <= 0) { f.shield = Math.max(f.shield, 75); f.invuln = Math.max(f.invuln, 31 / 60); }
    const buriedWas = f.buried;
    f.buried = Math.max(0, f.buried - STEP);
    // 埋め時間の自然終了 (本家: 抜けると 12F 動けず、地上なら少し飛び出す)。
    // もがきで 0 になった場合は埋まりブロック側で同じ処理をする。
    // 蓄積 KB があれば抜けた瞬間に適用される。
    if (buriedWas > 0 && f.buried <= 0) buryEscape(f);
    const crumpleWas = f.crumple;
    // クランプルはヒットストップ中は減らさない (本家: 30F ヒットラグ + 61F
    // クランプル = FAF 92)。ヒットストゥンと同じゲート (hitlag <= 0)。
    if (f.hitlag <= 0) f.crumple = Math.max(0, f.crumple - STEP);
    // クランプル終了 (本家: 終了後は受け身ミス状態。地上ならダウン、空中ならそのまま行動可)。
    if (crumpleWas > 0 && f.crumple <= 0 && f.grounded) {
      f.downed = (getCharacter(f.charId).downTimeF ?? 220) / 60;
    }
    // KR-1: ベリーアーマー HP の再生 (本家: 0.08HP/16F = 0.0025HP/tick)。
    f.bellyHp = Math.min(18.01, f.bellyHp + 0.0025);
    f.buryEscapeT = Math.max(0, f.buryEscapeT - STEP);
    f.footstoolT = Math.max(0, f.footstoolT - STEP);
    f.footstoolLockout = Math.max(0, f.footstoolLockout - STEP);
    f.balloonT = Math.max(0, f.balloonT - STEP);
    f.tauntT = Math.max(0, f.tauntT - STEP);
    // V-2417-NEW3: アピール経過ティック (50F キャンセルの判定用。tauntT の
    // 浮動小数点残差に依存しないよう整数で数える)。
    if (f.tauntT > 0) f.tauntTicks = (f.tauntTicks ?? 0) + 1;
    else f.tauntTicks = 0;
    // カズヤのデモンズラース (K-NEW-4・C-NEW-17。UFD: 横挑発の攻撃判定。
    // F18 6%・F31 3%・F47 3%・F62 6%・総 89F。UFD の first/multi/final
    // (6.0/3.0/6.0) は 4 タイミングに束ねる: first=F18 6%、multi=F31・F47 3%、
    // final=F62 6%。判定は前方 50px・半径 42 の円で近似。被弾中は発火しない)。
    // tauntFrame は表示フレーム (1-based)。旧式は 0-based のまま実Fの数字と
    // 比較していたため全段が 1F 遅れていた (SYS-1 同型)。C-NEW-17 で +1 して直す。
    // S-2106-18: デモンズラースのヒットは横挑発だけ。tauntDir 未指定は side 扱い。
    if (f.charId === "kazuya" && f.tauntT > 0 && f.hitstun <= 0 && (f.tauntDir ?? "side") === "side") {
      const tauntFrame = Math.floor((89 / 60 - f.tauntT) * 60) + 1;
      const tauntHits = [18, 31, 47, 62];
      const tauntDmg = [6, 3, 3, 6];
      const tidx = f.tauntHitIdx ?? 0;
      if (tidx < tauntHits.length && tauntFrame >= tauntHits[tidx]) {
        f.tauntHitIdx = tidx + 1;
        const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0);
        if (victim) {
          const cx = f.x + f.w / 2 + f.facing * 50;
          const cy = f.y + f.h * 0.5;
          if (circleHitsBox(cx, cy, 42, victim)) {
            const vInput = inputs[victim.id - 1] ?? EMPTY_INPUT;
            applyHit(state, f, victim, {
              damage: tauntDmg[tidx], baseKb: 260, growthKb: 2.8, lift: 120,
              dir: f.facing, x: cx, y: cy, heavy: tidx === 3,
              crouch: victim.grounded && !!vInput.down,
              angleDeg: 361,
            });
          }
        }
      }
    }
    f.landingLag = Math.max(0, f.landingLag - STEP);
    f.dropThrough = Math.max(0, f.dropThrough - STEP);
    // §38 T-1: ヒットストップ中は受け身バッファが減らない (本家: ヒットストップ中
    // に押した受け身は、ヒットストップが明けてからの 11F の窓として残る)。
    if (f.hitlag <= 0) f.techBuffer = Math.max(0, f.techBuffer - STEP);
    f.techLockout = Math.max(0, f.techLockout - STEP);
    f.tripDisableT = Math.max(0, (f.tripDisableT ?? 0) - STEP);
    f.techFlash = Math.max(0, f.techFlash - STEP);
    f.techLockT = Math.max(0, f.techLockT - STEP);
    f.ledgeClimbLockT = Math.max(0, f.ledgeClimbLockT - STEP);
    f.attackBuffer = Math.max(0, f.attackBuffer - STEP);
    // S-0306-NEW10: 攻撃バッファが切れたら A+B スマッシュの予約も消える。
    if (f.attackBuffer <= 0) f.abSmashQueued = false;
    f.shieldBuffer = Math.max(0, f.shieldBuffer - STEP);
    f.grabBuffer = Math.max(0, f.grabBuffer - STEP);
    f.specialBuffer = Math.max(0, f.specialBuffer - STEP);
    // 壁スプラット (本家 §1 / P1): スプラットが終わったら反射速度で跳ね返る。
    // 残りヒットストゥンは ×0.8 (地上メテオには適用されないが、壁・天井は対象)。
    // バウンド後 18F は空中回避不可 (受け身は可)。
    if (f.wallSplatT > 0) {
      f.wallSplatT = Math.max(0, f.wallSplatT - STEP);
      if (f.wallSplatT <= 0) {
        f.vx = f.bounceVx;
        f.vy = f.bounceVy;
        f.bounceVx = 0;
        f.bounceVy = 0;
        f.hitstun *= 0.8;
        f.bounceLockT = 18 / 60;
      }
    }
    f.bounceLockT = Math.max(0, f.bounceLockT - STEP);
    // ヨッシーの二段ジャンプアーマーの有効時間 (NEW_CHARS N4)と
    // サムスのボムのモーフボール状態 (NEW_CHARS N12) を減らす。
    f.djArmorT = Math.max(0, f.djArmorT - STEP);
    f.samusBallT = Math.max(0, f.samusBallT - STEP);
    // サムスのチャージショットのため前ラグ (C-SA8: ため状態に入るまで 13F)。
    f.samusPreChargeT = Math.max(0, f.samusPreChargeT - STEP);
    // DK ジャイアントパンチのキャンセル後隙 (シールド 4F / 空中ジャンプ 5F)。
    f.punchCancelT = Math.max(0, f.punchCancelT - STEP);
    // リンクの弓矢のため前ラグ (C-L3: ため状態に入るまで 15F)。
    f.linkBowPreChargeT = Math.max(0, f.linkBowPreChargeT - STEP);
    // ファイアブレスの劣化回復 (C-B15。本家: 700F 吐かなければ回復)。
    // 吐いている間は減らない (吐いている間は攻撃処理側で熱をためる)。
    if (f.breathHeat > 0 && !(f.attack?.behavior === "tornado" && f.charId === "bowser")) {
      f.breathHeat = Math.max(0, f.breathHeat - STEP / (700 / 60));
    }
    // マリオの F.L.U.D.D. のため前ラグ (C-MA1: ため状態に入るまで 19F)。
    f.fluddPreChargeT = Math.max(0, f.fluddPreChargeT - STEP);
    // マルスのカウンター遅延反撃 (C-M12): 21F フリーズと同時に減り、
    // 0 になったら反撃ダメージを入れる。タイマー欄はヒットストップ中も
    // 進むため、フリーズ明けちょうどにダメージが入る。
    // C-1306-NEW4: ただし反逆の守りはタイマーで発動しない (本家
    // SmashWiki「Rebel's Guard」: 反撃は被弾から 33F 以内に B を離した
    // ときだけ出る)。タイマー欄はヒットストップ中も進むため、ヒット
    // ストップ中の離しもここで検出できる (prevSpecial は前ティックの
    // B 状態。syncEdges はこの後に走るため、まだ前ティックの値)。
    // 33F = 66ティック (STEP = 1/120 秒)。離さなければ T は減らさず
    // 待ち続け、窓を過ぎたら反撃なしで破棄する。
    if (f.counterPending && f.counterPendingT > 0) {
      if (f.counterPending.rebelsGuard) {
        const elapsedTicks = state.frame - (f.rebelsGuardHitAt ?? state.frame);
        if (f.prevSpecial && !input.special && elapsedTicks <= 66) {
          // B を離した → 反撃を即発動する (下の共通発動経路へ)。
          f.counterPendingT = 0;
        } else if (elapsedTicks > 66) {
          // 33F を過ぎた → 反撃なしで破棄する。
          f.counterPending = null;
          f.counterPendingT = 0;
        }
        // 離していなければ T は減らさない (構えが続く間、離しを待つ)。
      } else {
        f.counterPendingT = Math.max(0, f.counterPendingT - STEP);
      }
      if (f.counterPending && f.counterPendingT <= 0) {
        const cp = f.counterPending;
        f.counterPending = null;
        const victim = state.fighters.find((o) => o.id === cp.victimId);
        if (victim && victim.stocks > 0 && victim.respawn <= 0) {
          if (cp.scintillaFinal) {
            // シンツィラ (本家): まず多段ヒット (2-4%)。セフィロスは
            // ヒットラグを受けない (noAttackerHitlag)。15F 後に〆を打つ。
            applyHit(state, f, victim, {
              damage: cp.damage, baseKb: 0, growthKb: 0, lift: cp.lift,
              dir: cp.dir, x: cp.x, y: cp.y, heavy: false, noCounter: true,
              staleKind: "downB", ignoreArmor: true, fixedKb: cp.fixedKb,
              angleDeg: cp.angleDeg ?? 361, noAttackerHitlag: true,
            });
            f.counterPending = {
              victimId: cp.victimId, damage: cp.scintillaFinal.damage,
              baseKb: cp.scintillaFinal.baseKb, growthKb: cp.scintillaFinal.growthKb,
              lift: cp.lift, dir: cp.dir, x: cp.x, y: cp.y, angleDeg: 361,
            };
            f.counterPendingT = 15 / 60; // F22 - F7
          } else {
            applyHit(state, f, victim, {
              damage: cp.damage, baseKb: cp.baseKb, growthKb: cp.growthKb, lift: cp.lift,
              dir: cp.dir, x: cp.x, y: cp.y, heavy: true, noCounter: true, staleKind: "downB",
              ignoreArmor: true,
              // ジョーカー 反逆の守りの反撃は固定ふっとび (82・50°)。applyHit 側で
              // fixedKb != null / angleDeg ?? 361 のガードがあるため、未指定の
              // カウンター (テトラカーン等) には影響しない。
              fixedKb: cp.fixedKb, angleDeg: cp.angleDeg,
            });
          }
        }
      }
    }
    // シャドウフレアのスフィア (本家): 周回ヒット (7%・約 2 秒ごと・最大 2 回) と
    // 爆発 (6.5%・付着から 4 秒後。再ヒットで最大 7.5 秒まで延長)。
    // 周回間隔 2.0 秒は「約 2 周回」の近似 (ドラフトに秒数はない)。
    if (f.stocks > 0 && f.respawn <= 0 && f.shadowFlareSpheres.length > 0) {
      const owner = state.fighters.find((o) => o.id === f.shadowFlareSpheres[0].ownerId);
      if (!owner || owner.stocks <= 0 || owner.respawn > 0) {
        f.shadowFlareSpheres = [];
      } else {
        f.shadowFlareSpheres = f.shadowFlareSpheres.filter((sp) => {
          if (state.fightTime >= sp.explodeAt) {
            // 爆発: 6.5%・53°・BKB 50/KBG 75 → 339/2.41。
            applyHit(state, owner, f, {
              damage: 6.5, baseKb: 339, growthKb: 2.41, lift: 120,
              dir: (f.x + f.w / 2) >= (owner.x + owner.w / 2) ? 1 : -1,
              x: f.x + f.w / 2, y: f.y + f.h * 0.5, heavy: false,
              angleDeg: 53, effect: "darkness", fromProjectile: true, noCounter: true,
            });
            return false;
          }
          if (sp.hitsLeft > 0 && state.fightTime >= sp.nextOrbitAt) {
            // 周回ヒット: 7%・50°・BKB 65/KBG 75 → 420/2.55。
            applyHit(state, owner, f, {
              damage: 7, baseKb: 420, growthKb: 2.55, lift: 120,
              dir: (f.x + f.w / 2) >= (owner.x + owner.w / 2) ? 1 : -1,
              x: f.x + f.w / 2, y: f.y + f.h * 0.5, heavy: false,
              angleDeg: 50, effect: "darkness", fromProjectile: true, noCounter: true,
            });
            sp.hitsLeft -= 1;
            sp.nextOrbitAt = state.fightTime + 2;
            // 再ヒットで爆発を延長 (最大で付着から 7.5 秒まで)。
            sp.explodeAt = Math.min(sp.attachedAt + 7.5, state.fightTime + 4);
          }
          return true;
        });
      }
    }
    // ジョーカー エイハ/エイガオンの呪い (本家): 間隔ごとに 1% (エイガオンは 1.5%)
    // ずつ削る。ひるみ・ふっとびなし (flinchless)。呪いの削りでも反逆ゲージが
    // 溜まる (addRebelGauge は flinchless 経路で呼ばれる)。
    if (f.stocks > 0 && f.respawn <= 0 && f.eihaT > 0) {
      f.eihaTickT -= STEP;
      if (f.eihaTickT <= 0) {
        f.eihaTickT += f.eihaIntervalF / 60;
        const curseOwner = state.fighters.find((o) => o.id === f.eihaOwnerId);
        if (curseOwner && curseOwner.stocks > 0 && curseOwner.respawn <= 0) {
          applyHit(state, curseOwner, f, {
            damage: f.eihaDmgPerTick, baseKb: 0, growthKb: 0, lift: 0,
            dir: 1, x: f.x + f.w / 2, y: f.y + f.h * 0.5, heavy: false,
            flinchless: true, fromProjectile: true, noCounter: true,
            effect: "darkness",
          });
        }
      }
      f.eihaT = Math.max(0, f.eihaT - STEP);
      if (f.eihaT <= 0) { f.eihaTickT = 0; f.eihaDmgPerTick = 0; f.eihaOwnerId = -1; }
    }
    // ジョーカー 反逆ゲージの受動上昇 (本家): 0.00925/F (3 分で満タン)。
    // 復活台の上では溜まらない (platformT > 0)。アルセーヌ中は溜まらず、
    // 残り時間が毎フレーム 1 ずつ減る (最大 1800F)。0 になると解除され、
    // ゲージも 0 に戻る。召喚・解除時に 3F 無敵 (TODO・検証 E10: 3F は推定値)。
    // tickOnce は 120Hz (STEP=1/120、1F = 2ティック) で回るため、1F あたりの
    // 量は 1ティックあたり半分にする (2026-11-21 プローブで 2 倍速を検出)。
    if (f.charId === "joker" && f.stocks > 0 && f.respawn <= 0) {
      if (f.arsene) {
        f.arseneT -= 0.5;
        if (f.arseneT <= 0) {
          f.arsene = false;
          f.arseneT = 0;
          f.rebelGauge = 0;
          f.invuln = Math.max(f.invuln, 3 / 60);
        }
      } else if (f.platformT <= 0 && f.rebelGauge < 100) {
        f.rebelGauge = Math.min(100, f.rebelGauge + 0.00925 / 2);
        if (f.rebelGauge >= 100) {
          f.arsene = true;
          f.arseneT = 1800;
          f.invuln = Math.max(f.invuln, 3 / 60);
        }
      }
    }
    // ---- 入力バッファ (本家は 9F = 0.15s。GAME_FEEL §2): 攻撃・シールド・つかみのエッジを覚える。
    // 硬直・ヒットラグ・着地隙の最中に押された入力も、明けた瞬間に実行される。
    // ホールドバッファ: 押しっぱなしの入力も 9F 窓で発火する。押している間は
    // 「まだ発火していない」限りバッファを立て直す。発火した入力 (holdUsed*) は
    // ボタンを離すまで立て直さない (本家と同じく 1 回だけ。連打・連続回避にならない)。
    if (input.attack && !f.prevAttack) {
      f.attackBuffer = 0.15; f.attackEdgeAt = state.fightTime; f.holdUsedAttack = false;
      // S-0306-NEW10: A+B スマッシュの検出 (1)。B を押したまま A を押したとき
      // (同ティックの同時押しを含む) はスマッシュ攻撃を予約する。方向は押下時の
      // 入力方向。abSmash OFF (既定。 本家も既定 OFF) のときは従来通り A だけの攻撃。
      if (state.abSmash && input.special) {
        f.abSmashQueued = true;
        f.abSmashDir = input.up ? "up" : input.down ? "down" : input.left || input.right ? "side" : "neutral";
      }
    }
    else if (input.attack && !f.holdUsedAttack) f.attackBuffer = 0.15;
    // 投げの方向バッファ (C-THROW-1): 攻撃を押した瞬間の方向を覚える。
    // バッファが立つ条件 (新規押下・ホールド再発火) と同じ条件で記録する。
    // つかみ中でないときは不要だが、記録だけしておいて消費時に捨てる。
    if (input.attack && f.grabbing != null && (!f.prevAttack || !f.holdUsedAttack)) {
      f.throwInputBuffer = { down: !!input.down, up: !!input.up, dir: (input.right ? 1 : 0) - (input.left ? 1 : 0) };
    }
    if (input.shield && !f.prevShield) { f.shieldBuffer = 0.15; f.holdUsedShield = false; }
    else if (input.shield && !f.holdUsedShield) f.shieldBuffer = 0.15;
    if (input.grab && !f.prevGrab) { f.grabBuffer = 0.15; f.holdUsedGrab = false; }
    else if (input.grab && !f.holdUsedGrab) f.grabBuffer = 0.15;
    // 必殺技の入力バッファ (P1): 攻撃・シールド・つかみと同じ 9F + ホールドバッファ。
    if (input.special && !f.prevSpecial) {
      f.specialBuffer = 0.15; f.holdUsedSpecial = false;
      // S-0306-NEW10: A+B スマッシュの検出 (2)。A を押したまま (攻撃バッファが
      // 生きている間) B を押したときも予約する。A だけの攻撃が既に出ていた場合は
      // 攻撃ブロックで attackBuffer が消費済みのため、ここには来ない。
      if (state.abSmash && input.attack && f.attackBuffer > 0) {
        f.abSmashQueued = true;
        f.abSmashDir = input.up ? "up" : input.down ? "down" : input.left || input.right ? "side" : "neutral";
      }
    }
    else if (input.special && !f.holdUsedSpecial) f.specialBuffer = 0.15;
    if (f.tumble) f.tumbleT += STEP;
    // スーパーアーマー (本家 §14-3) の backstop: 攻撃していない間は f.armor を消す。
    // 攻撃中は進行側で毎ティック窓を計算して立てる。
    if (!f.attack) f.armor = null;
    // カズヤのコマンド入力 (本家 §14-9): 方向の変化をテンキー式コードで履歴に残す。
    // 623 (→↓↘) が揃ったらクロウチダッシュ (風神ステップ) を発動する。
    if (f.charId === "kazuya" && f.respawn <= 0 && f.stocks > 0) {
      const code = dirCodeOf(input, f.facing);
      const last = f.cmdHistory[f.cmdHistory.length - 1];
      if (!last || last.code !== code) {
        f.cmdHistory.push({ code, t: state.fightTime });
        if (f.cmdHistory.length > 16) f.cmdHistory.shift();
        // 623 が揃った: 地上で行動できる状態ならクロウチダッシュ (総 19F)。
        // 本家は最初の → 入力から 12F 以内のモーション。部分列照合のため
        // 623・63・323・6236・63236・全回転でも出る (本家。196Z3 追加2)。
        // キーボードでは ↓ を素通りして →↘ (D → D+S) になるため [6, 3] も
        // 部分列に含まれる。持ちっぱなしの → (12F より前) は窓外で出ない。
        if (code === 3 && f.grounded && !f.attack && !f.dodge && f.hitstun <= 0 && f.landingLag <= 0 && f.jumpSquat <= 0 && f.crouchDashT <= 0 &&
          matchCmdSubsequence(f, 12 / 60, state.fightTime)) {
          f.crouchDashT = 19 / 60;
          // カズヤのオートターン (K-AT1): クロウチダッシュの開始 1F 目に相手の方向を向く。
          if (f.charId === "kazuya") {
            const foe = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0);
            if (foe) {
              const dx = (foe.x + foe.w / 2) - (f.x + f.w / 2);
              if (dx !== 0) f.facing = (dx > 0 ? 1 : -1) as 1 | -1;
            }
          }
        }
      }
      // 0.5 秒より古い履歴は捨てる。
      while (f.cmdHistory.length > 0 && state.fightTime - f.cmdHistory[0].t > 0.5) f.cmdHistory.shift();
      // 怒り (本家 §14-9): 100% 以上で発動 (1 ストックに 1 回)。全ダメージ ×1.1。
      if (!f.rage && !f.rageUsed && f.damage >= 100) {
        f.rage = true;
        f.rageTaken = 0;
        f.rageMissed = 0;
      }
      // 怒りの終了 (本家式): (外したレイジドライブ数×110) + (怒り中の被ダメージ×17.6) ≥ 650。
      // 17.6 は 1v1 の値 (旧 11.22 はダブルス用で誤り)。0 回外しなら 36.93% の被ダメージで終わる。
      if (f.rage && (f.rageMissed * 110) + (f.rageTaken * 17.6) >= 650) {
        f.rage = false;
        f.rageUsed = true;
        f.rageTaken = 0;
        f.rageMissed = 0;
      }
    }
    // ---- 片翼の天使 (本家): セフィロス専用の変身。
    // 発動%はストック差と相手との%差から決まる式 (1106 NEW5。SmashWiki
    // 「Winged Form」)。%差から決まるため決定的でオンライン同期も保たれる
    // (Math.random 不使用。旧フレーム番号からの帯内抽選は廃止)。
    if (f.charId === "sephiroth" && f.respawn <= 0 && f.stocks > 0) {
      const others = state.fighters.filter((o) => o.id !== f.id && o.stocks > 0);
      const leaderStocks = others.length > 0 ? Math.max(...others.map((o) => o.stocks)) : 0;
      const diff = Math.max(-2, Math.min(2, f.stocks - leaderStocks));
      const pts = WING_POINTS_BY_STOCK_DIFF[diff + 2];
      // C-2106-NEW1: 一度翼を失ったストックでは再発動しない (本家 SmashWiki
      // 「Winged Form」: "Once Sephiroth loses his Winged Form, he cannot
      // regain it back until he gets KO'd")。発動判定全体を wingedUsedThisStock
      // で縛る (旧は再抽選だけが縛られ、発動%が 0 に戻ると次ティックで即再発動した)。
      if (!f.winged && !f.wingedUsedThisStock) {
        // 発動%は毎ティック現在値から再計算する (本家は被弾前の%差で決まるため、
        // その近似。1v1 の表をそのまま使う。多人数戦ではリーダーを相手にする)。
        const leader = others.find((o) => o.stocks === leaderStocks) ?? others[0];
        const pctDiff = leader ? f.damage - leader.damage : 0;
        f.wingedActivationPct = wingActivationPct(diff, pctDiff);
        let activate = false;
        if (state.training && others.length > 0) {
          // 練習モード: 相手のダメージが 65% 以上で発動 (帯は 65-90%)。
          activate = others[0].damage >= 65;
        } else if (state.staminaHp > 0) {
          // 体力制: 自分の残り体力が 35% 以下で発動。
          activate = (f.hp / state.staminaHp) * 100 <= 35;
        } else {
          activate = f.damage >= f.wingedActivationPct;
        }
        if (activate) {
          f.winged = true;
          f.wingPoints = state.training ? 110 : pts;
          f.wingGrantedPts = state.training ? 110 : pts;
          f.wingDealtAt = f.dealtRaw;
          f.wingedUsedThisStock = true;
        }
      } else if (f.winged) {
        // 発動中: 与ダメージでポイントが減る (1v1 は 1% あたり 0.3pt、
        // 3 人以上は 0.15pt)。素ダメージ (dealtRaw) の差分だけ引く (本家は
        // 素ダメージ基準。旧 f.dealt は 1v1 の 1.2 倍・翼の 1.3 倍を含み、
        // 20-50% 早く減っていた。C-2106-NEW1)。
        const rate = state.fighters.length >= 3 ? 0.15 : 0.3;
        const dealtDelta = f.dealtRaw - f.wingDealtAt;
        if (dealtDelta > 0) {
          f.wingPoints -= dealtDelta * rate;
          f.wingDealtAt = f.dealtRaw;
        }
        if (f.wingPoints <= 0) {
          // ポイント切れで翼を失う。再発動は撃墜されるまで不可
          // (wingedUsedThisStock はこのストックで true のまま)。
          f.winged = false;
          f.wingPoints = 0;
        }
      }
    }
    // セフィロス空前の壁張り付き (C-2106-NEW8。本家 UFD: 空前が壁に当たると
    // 張り付く。張り付き総 17F・F18 から行動可・F120 で自動解除・着地まで最大 3 回)。
    // 張り付き中は速度を 0 にして壁に固定する (重力は下の物理セクションで止める)。
    // 17F 未満は硬直 (入力を捨てる)。F18 からはジャンプで壁ジャンプ、それ以外
    // の入力で離脱する。ジャンプは壁ジャンプ (二段ジャンプを消費しない)。
    if (f.wallClingT != null) {
      f.vx = 0; f.vy = 0;
      f.wallClingT += STEP;
      if (f.wallClingT >= 120 / 60) {
        // F120 で自動解除 (落下アニメ 19F は近似のため即行動可)。
        f.wallClingT = null;
      } else if (f.wallClingT >= 17 / 60) {
        // F18 から行動可: ジャンプ入力で壁ジャンプ、それ以外の入力で離脱。
        // 生入力も見る (このブロックはジャンプ処理より先に走るため、jumpBuffer
        // だけだと通常ジャンプ (二段ジャンプ) に吸われて壁ジャンプが出ない)。
        // prevJump を立てて、後続のジャンプ処理が jumpBuffer を再設定して
        // 二段ジャンプを出さないようにする。
        if (f.jumpBuffer > 0 || input.jump) {
          f.jumpBuffer = 0;
          f.prevJump = true;
          f.jumpFromTap = false;
          f.fastFall = false;
          f.vy = char.jumpVel * 0.95 * (wallJumpVelMult[f.charId] ?? 1);
          f.vx = f.wallClingAway * 420;
          f.facing = f.wallClingAway;
          f.wallJumps += 1;
          f.wallJumpUsed = true;
          // 壁ジャンプで短ジャンプの印は消える (C-2106-NEW13)。
          f.shortHopAir = false;
          f.wallClingT = null;
        } else if (input.left || input.right || input.up || input.down || input.attack || input.special || input.shield) {
          f.wallClingT = null;
        }
      } else {
        // 17F 未満は硬直: 攻撃・必殺・ジャンプのバッファを捨てる。
        f.attackBuffer = 0; f.specialBuffer = 0; f.jumpBuffer = 0;
      }
    }
    // しゃがみ継続時間 (196Z3): 地上で下を押し続けている間だけ増える。
    // 旧仕様はカズヤ専用ブロックの内側にあり、カズヤ以外は下入力 30F 保持
    // しても crouchT が 0 のままだった (しゃがみ判定・しゃがみキャンセル・
    // 状態別ハートボックスが全キャラで死んでいた)。全キャラで数える。
    // しゃがみを離した時刻も覚える (魔神拳用。本家 §14-9: 解除から 19F 以内に
    // ニュートラル A で起き上がり攻撃。しゃがみ中の A ではない)。
    // uncrouchAt はカズヤしか読まないため、他キャラで立っても無害。
    if (f.grounded && input.down) {
      f.crouchT += STEP;
      // 着地隙中のしゃがみ (K-CD1): 着地隙のあいだに下を押していた時間を数える。
      if (f.landingLag > 0) f.landCrouchT += STEP;
    } else {
      if (f.grounded && f.crouchT > 0) f.uncrouchAt = state.fightTime;
      f.crouchT = 0;
      // 下を離したら着地隙中のしゃがみもリセットする (現在のしゃがみと連続している場合だけ特例を使う)。
      f.landCrouchT = 0;
    }
    if (f.grounded) { f.tumble = false; f.tumbleT = 0; f.techBuffer = 0; f.diPending = false; f.reeling = false; f.shortHopAir = false; f.wallClings = 0; f.wallClingT = null; }

    if (f.stocks <= 0) continue;

    if (f.respawn > 0) {
      f.respawn = Math.max(0, f.respawn - STEP);
      if (f.respawn === 0) {
        f.koKind = null; // 復活完了 (KO 種別をクリア)
        // 片翼の天使: 復活したら再発動の禁止を解除する (発動%は次のティックで再抽選)。
        if (f.charId === "sephiroth") f.wingedUsedThisStock = false;
        // ジョーカー 反逆ゲージ (本家): 復活時に +20。ストック差でビハインド時は
        // 2 差 +25 / 3 差以上 +30 (最大の相手ストック − 自分のストックで判定)。
        if (f.charId === "joker" && !f.arsene && f.rebelGauge < 100) {
          const maxOppStocks = Math.max(...state.fighters.filter((o) => o.id !== f.id).map((o) => o.stocks));
          const behind = maxOppStocks - f.stocks;
          f.rebelGauge = Math.min(100, f.rebelGauge + (behind >= 3 ? 30 : behind === 2 ? 25 : 20));
        }
        // 復活台 (S-RP2。本家): 復活したら台の上で最大 5 秒待機できる。
        // 復活無敵はフル 2.0 秒で付く (§32/§49B)。台の上では待機時間に
        // 応じて短縮される値 (S-RP3: 最初の 120F は減衰なし、以後 0.5 倍で
        // 減り最小 1.0 秒) を invuln に持ち、降りた後の無敵になる。
        // 台ブロックが次ティックから動く。
        f.platformT = 5.0;
        f.platformWaited = 0;
        f.invuln = Math.max(f.invuln, RESPAWN_INVULN);
      }
      syncEdges(f, input);
      continue;
    }
    // ---- 復活台 (S-RP2。本家): KO 後、台の上で最大 5 秒待機できる。
    // 台の上では無敵。方向・ジャンプ・攻撃・必殺・シールド・つかみで降りる。
    // 降りた後の無敵は待機時間で短縮されるが、最初の 120F (2 秒) は減衰しない
    // (S-RP3 / 本家: 120F − max(0, 待機F − 120F) × 0.5、最小 60F)。
    // 5 秒放置で自動的に降りる (無敵 1.0 秒)。台の描画は V-RP1 (UI 側)。
    if (f.platformT > 0) {
      f.platformT = Math.max(0, f.platformT - STEP);
      f.platformWaited += STEP;
      // 台の上では無敵。invuln には「今降りた場合の残り無敵」を直接入れる。
      // 台ブロックは continue で通常の減衰を飛ばすため、max() だと 2.0 のまま
      // 減らない。降りる瞬間も同じ値。
      f.invuln = Math.max(1.0, RESPAWN_INVULN - Math.max(0, f.platformWaited * 60 - 120) * 0.5 / 60);
      f.vx = 0;
      f.vy = 0;
      const drop =
        input.left || input.right || input.up || input.down ||
        (input.jump && !f.prevJump) || (input.attack && !f.prevAttack) ||
        (input.special && !f.prevSpecial) || (input.shield && !f.prevShield) ||
        (input.grab && !f.prevGrab);
      if (drop || f.platformT <= 0) {
        f.platformT = 0;
        f.invuln = Math.max(f.invuln, Math.max(1.0, RESPAWN_INVULN - Math.max(0, f.platformWaited * 60 - 120) * 0.5 / 60));
      }
      syncEdges(f, input);
      continue;
    }
    if (f.hitlag > 0) {
      f.hitlag = Math.max(0, f.hitlag - STEP);
      // SDI (本家 §9): ヒットストップの 2F 目以降、新しいスティック方向でずらす。
      // EWGF (本家 §14-9) は SDI 禁止 (sdiBlocked が立っている間は SDI できない)。
      if ((f.diPending || f.shieldSdi) && !f.sdiBlocked) {
        f.sdiTick++;
        applySdi(f, input, state);
      }
      // ヒットストップが明けたら揺れも止める。明ける瞬間が DI の最終フレーム
      // (本家 §9): そのティックのスティックでふっとばし角度・速度を変える。
      if (f.hitlag <= 0) {
        f.hitShake = 0;
        // ASDI (S-ASDI): 電気等の技なら、DI 適用前に保持方向へ自動シフトする。
        // ふっとばし角度を DI 適用前の速度から読むため、applyDi より先に呼ぶ。
        // sdiBlocked を false にする前 (EWGF は ASDI も禁止のため) に判定する。
        if (f.asdiPending) {
          applyAsdi(f, input);
          f.asdiPending = false;
        }
        // シールド ASDI (S-SH4 / 本家 §9): ヒットラグ明けのシールド反動初Fに、
        // 保持している横方向へシールド SDI の半分の距離 (4px) だけ自動シフトする。
        // シールド SDI のフラグもここで消す (シールド中は DI を適用しないため
        // diPending は立てない — ふっとばし角度を変えてはいけない)。
        if (f.shieldAsdi) {
          const sdir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
          if (sdir !== 0) f.x += sdir * 4 * sdiMagMult(f);
          f.shieldAsdi = false;
        }
        f.shieldSdi = false;
        f.sdiBlocked = false;
        if (f.diPending) {
          applyDi(f, input);
          f.diPending = false;
        }
      }
      // §38 T-1: ヒットストップ中に押したシールドは受け身の予約になる (本家:
      // Ultimate はヒットストップ中の受け身入力をバッファする)。syncEdges が
      // エッジを消費する前に予約する。ヒットストップ中はバッファが減らない
      // (タイマー減衰を hitlag 中は止めてある) ため、11F の窓が残る。
      if (input.shield && !f.prevShield && !f.grounded && (f.hitstun > 0 || f.tumble) && f.techLockout <= 0) {
        f.techBuffer = 11 / 60;
        // S-NEW11: シールドを押した時点で 40F の受け身ロックアウトを開始する
        // (本家: 成功・失敗を問わず押下から 40F は受け身不可)。
        f.techLockout = 40 / 60;
      }
      syncEdges(f, input);
      continue;
    }

    // ---- つかまれている ----
    if (f.grabbedBy != null) {
      const grabber = state.fighters.find((o) => o.id === f.grabbedBy);
      // コマンドつかみ (本家 §14-4) は grabbing ではなく commandGrab で保持する。
      const cg = grabber?.commandGrab?.target === f.id ? grabber.commandGrab : null;
      if (!grabber || (grabber.grabbing !== f.id && !cg)) {
        f.grabbedBy = null;
      } else {
        // 投げモーション中はもがきで抜けられない (本家: 投げが始まったら確定。
        // 担ぎ移行 (transition) は投げではないのでもがき可)。
        const inThrow = !!grabber.throwAnim && !grabber.throwAnim.transition;
        if (!inThrow) {
          f.grabTimer -= STEP;
          f.grabElapsed += STEP;
          // もがき (GAME_FEEL §3: 本家式。スティック方向入力 −8F、ボタン入力 −14.4F。
          // 切り捨て。最低 19F (つかみ開始から 19F 経つまでは抜けられない。
          // タイマーの下限で止めるのではなく経過時間で判定する。
          // 下限クランプだと連打のたびにタイマーが 19F に戻って永久に抜けなくなる)。
          // コマンドつかみは基本もがき不可 (grabTimer 999) だが、空中フレイムチョークだけ
          // 0.8 秒でもがきで抜けられる (本家 §14-4)。
          // S-2106-11: 暴れのクールダウン (本家: 同一入力 1F・異なる入力 2F)。
          // S-2203: 異なるアクションへの切り替えは 3F (本家 SmashWiki「Mash」)。
          // 旧はクールダウンなしで、同じボタンの連打が毎ティック減らしていた。
          f.mashCdT = Math.max(0, f.mashCdT - STEP);
          if (!cg || f.grabTimer < 900) {
            const mashId = mashInputId(input, f, true);
            // 1e-9: 浮動小数点の残差 (2F は 3.47e-18 残る) で 1 ティック延びるのを防ぐ (jumpSquat と同型)。
            // S-2203 修正 (2026-11-22): 直前入力の記録は登録時のみでなく毎ティック更新する。
            // 登録時のみだと交互連打の周期 (2 tick) と同一入力 1F (2 tick) が共鳴し、
            // 常に同一入力扱いになって毎回 1F になってしまう (埋まり 2.85 秒→1.78 秒)。
            if (mashId != null) {
              const mashAct = mashActionOf(mashId);
              if (f.mashCdT <= 1e-9) {
                const isStick = mashId === "left" || mashId === "right" || mashId === "up" || mashId === "down";
                f.grabTimer -= isStick ? 8 / 60 : 14.4 / 60;
                f.mashCdT = (f.mashLastInput === mashId ? 1 : (f.mashLastAction != null && f.mashLastAction !== mashAct ? 3 : 2)) / 60;
              }
              f.mashLastInput = mashId;
              f.mashLastAction = mashAct;
            }
          }
        }
        // コマンドつかみで上に運ぶ技 (フライングスラム / ダークダイブ / ヘヴンズドア /
        // レイジドライブ) は相手を掴んだ側の上に重ねる (ダークダイブの既存の配置と同じ)。
        // それ以外 (フレイムチョーク / 地獄門 / 通常つかみ) は正面に抱える。
        const cgBeh = cg && grabber.attack ? (grabber.attack.behavior ?? behaviorOf(grabber, grabber.attack.kind)) : null;
        const cgAbove = !!cg && (cgBeh === "flyingSlam" || cgBeh === "darkDive" || cgBeh === "heavensDoor" || grabber.attack?.kind === "rageDrive");
        if (cgAbove) {
          // 196Z3 1-1 P1: 描画 (drawCommandGrabVictim) と同じ位置にする。
          // 本家では掴まれた側は投げ手の頭上に持ち上げられる。旧: 投げ手と
          // 重なる位置 (grabber.y - 6) で、描画より ~21px 低かった。
          f.x = grabber.x + grabber.w / 2 - f.w / 2;
          f.y = grabber.y - f.h * 0.35;
        } else {
          f.x = grabber.x + grabber.w / 2 + grabber.facing * 34 - f.w / 2;
          // カーゴキャリー中は相手を背中に乗せる (本家と同じ)。それ以外は正面に抱える。
          if (grabber.cargoCarry) {
            // 196Z3 1-1 P1: 描画 (drawCargoVictim) と同じ位置にする。
            // 本家では掴まれた側は DK の肩に横たわる。旧: DK の後ろに立ち、
            // 足を揃える位置で、描画より ~60px ずれていた。
            f.x = grabber.x + grabber.w / 2 - f.w / 2;
            // 背中に乗せた相手は掴んだ側と同じ向きを向く (本家: カーゴで運ばれる
            // 相手は DK と同じ方向を向く)。向きが逆だと、壁受け身後の崖つかみで
            // 後ろ向きの 0.6倍範囲しか使えず、崖に届かない。
            f.facing = grabber.facing;
          }
          // つかまれた相手の足を掴んだ側の足に合わせる (同じ地面に立たせる)。
          // 以前は grabber.y + 4 だったため、背の高い相手ほど足場に深く食い込み、
          // 投げ解放時の横からの押し出しでステージ端までテレポートしていた。
          // カーゴ中は除く (196Z3 1-1 P1: 肩に横たわる描画位置に合わせる)。
          f.y = grabber.cargoCarry ? grabber.y + grabber.h * 0.15 : grabber.y + grabber.h - f.h;
        }
        f.vx = 0;
        f.vy = 0;
        if (!inThrow && f.grabTimer <= 0 && f.grabElapsed >= 19 / 60) {
          f.grabbedBy = null;
          grabber.grabbing = null;
          if (grabber.commandGrab?.target === f.id) grabber.commandGrab = null;
          // もがき抜けにダメージはない (本家「Grab release」: 抜け出し自体は無傷。
          // 3% は掴み手がふっとびに入ったときの解放ダメージで、applyHit 側で付ける。
          // 旧: 投げモーション中 3%・担ぎ中 4% を付けていたが誤りのため廃止)。
          grabber.cargo = false;
          grabber.throwAnim = null;
          // 担ぎ中に空中で抜けられた場合、二段ジャンプが使えるようになる
          // (担ぎジャンプは二段ジャンプを消費しない。本家と同じ)。
          if (grabber.charId === "donkeyKong" && !grabber.grounded) {
            grabber.jumpsLeft = Math.max(grabber.jumpsLeft, 1);
          }
          // グラブリリース (本家「Grab release」: 地上・空中とも両者 29F の硬直。
          // 旧: 被害者だけヒットストゥン 15F・掴み手は即行動可で、掴み手が有利すぎた)。
          // 地上リリースは後ろへ滑る (vy 0)、空中リリースは後ろへ弧を描く。
          f.vx = -grabber.facing * 260;
          f.vy = grabber.grounded ? 0 : -160;
          f.hitstun = 0;
          f.techLockT = Math.max(f.techLockT, 29 / 60);
          grabber.techLockT = Math.max(grabber.techLockT, 29 / 60);
          // 解放後のつかみ無敵 (GAME_FEEL §3: 本家は 60F)。ヒットには無敵にならない
          // (旧 0.3 秒の invuln は廃止。本家は抜けた直後から殴れる)。
          f.grabImmune = 1.0;
        }
        syncEdges(f, input);
        continue;
      }
    }

    // ---- スティーブのトロッコに捕まっている (本家 §1) ----
    if (f.cartCaptive != null) {
      const cart = state.steveCarts.find((c) => c.id === f.cartCaptive);
      if (!cart || cart.captive !== state.fighters.indexOf(f)) {
        f.cartCaptive = null;
      } else {
        // トロッコの中で運ばれる。入力 (連打) で脱出が早まる (本家 §1)。
        f.x = cart.x - f.w / 2;
        f.y = cart.y - STEVE_CART_H / 2 - f.h + 10;
        f.vx = 0;
        f.vy = 0;
        const mash = (input.attack && !f.prevAttack) || (input.jump && !f.prevJump) || (input.special && !f.prevSpecial) || (input.shield && !f.prevShield);
        if (mash) cart.captiveT = Math.max(0, (cart.captiveT ?? 0) - 0.12);
      }
      syncEdges(f, input);
      continue;
    }

    // ---- カービィに吸い込まれている ----
    if (f.swallowed != null) {
      const sw = f.swallowed;
      const kirby = state.fighters.find((o) => o.id === sw.by);
      if (!kirby || kirby.swallowing !== f.id) {
        f.swallowed = null;
      } else if (sw.egg) {
        // ヨッシーのタマゴ化 (NEW_CHARS N7): タマゴはヨッシーにくっつかず、その場で
        // 落下して主足場で止まる。タイマー (100+%×1.8F) が 0 で放出される。
        sw.eggT = (sw.eggT ?? 0) - STEP;
        // 連打で抜ける (方向キー -7/60 秒、ボタン -12.6/60 秒)。
        const mashDir = (input.left && !f.prevLeft) || (input.right && !f.prevRight) || (input.up && !f.prevUp) || (input.down && !f.prevDown);
        const mashBtn = (input.attack && !f.prevAttack) || (input.jump && !f.prevJump) || (input.special && !f.prevSpecial) || (input.shield && !f.prevShield);
        if (mashDir) sw.eggT = Math.max(0, sw.eggT - 7 / 60);
        if (mashBtn) sw.eggT = Math.max(0, sw.eggT - 12.6 / 60);
        // タマゴの落下と主足場での着地。
        f.vy = Math.min(MAX_FALL, f.vy + GRAVITY * STEP);
        f.y += f.vy * STEP;
        const main = mainPlatform(state);
        if (f.y + f.h >= main.y && f.x + f.w > main.x && f.x < main.x + main.w && f.vy >= 0) {
          f.y = main.y - f.h;
          f.vy = 0;
          f.grounded = true;
          f.groundPlatform = -1;
        } else {
          f.grounded = false;
        }
        f.vx = 0;
        if ((sw.eggT ?? 0) <= 0) {
          f.swallowed = null;
          kirby.swallowing = null;
          f.vy = -875;
          f.grounded = false;
          f.groundPlatform = -1;
          f.invuln = 7 / 60;
        }
        syncEdges(f, input);
        continue;
      } else {
        sw.t -= STEP;
        // K-2: 連打で抜ける (本家: 地上 スティック 12F・ボタン 21.6F、
        // カービィ空中時は スティック 16F・ボタン 28.8F。最低 14F まで)。
        const mashDirK = (input.left && !f.prevLeft) || (input.right && !f.prevRight) || (input.up && !f.prevUp) || (input.down && !f.prevDown);
        const mashBtnK = (input.attack && !f.prevAttack) || (input.jump && !f.prevJump) || (input.special && !f.prevSpecial) || (input.shield && !f.prevShield);
        const airMash = kirby && !kirby.grounded;
        if (mashDirK) sw.t = Math.max(14 / 60, sw.t - (airMash ? 16 : 12) / 60);
        if (mashBtnK) sw.t = Math.max(14 / 60, sw.t - (airMash ? 28.8 : 21.6) / 60);
        f.x = kirby.x + kirby.w / 2 - f.w / 2;
        f.y = kirby.y + kirby.h * 0.2 - f.h / 2;
        f.vx = 0;
        f.vy = 0;
        if (sw.t <= 0) {
          f.swallowed = null;
          kirby.swallowing = null;
          f.vx = kirby.facing * 300;
          f.vy = -240;
          f.hitstun = 0.3;
        }
        syncEdges(f, input);
        continue;
      }
    }

    // ---- 埋まっている (連打で抜ける) ----
    if (f.buried > 0) {
      // もがき (本家): スティック入力 8F・ボタン入力 14.4F (基本 8F × 1.8 倍率)。
      // special ボタンも対象。S-2106-11: クールダウンを同一入力 1F・異なる入力 2F に
      // 区別する (本家)。S-2203: 異なるアクションへの切り替えは 3F
      // (本家 SmashWiki「Mash」)。旧は一律 1F。shield は埋まりのもがき対象外 (従来通り)。
      // 旧: 全入力一律 10.8F・special 対象外・クールダウンなし。
      f.mashCdT = Math.max(0, f.mashCdT - STEP);
      const mashId = mashInputId(input, f, false);
      // 1e-9: 浮動小数点の残差 (2F は 3.47e-18 残る) で 1 ティック延びるのを防ぐ (jumpSquat と同型)。
      // S-2203 修正 (2026-11-22): 直前入力の記録は登録時のみでなく毎ティック更新する。
      // 登録時のみだと交互連打の周期 (2 tick) と同一入力 1F (2 tick) が共鳴し、
      // 常に同一入力扱いになって毎回 1F になってしまう (埋まり 2.85 秒→1.78 秒)。
      if (mashId != null) {
        const mashAct = mashActionOf(mashId);
        if (f.mashCdT <= 1e-9) {
          const isStick = mashId === "left" || mashId === "right" || mashId === "up" || mashId === "down";
          f.buried = Math.max(0, f.buried - (isStick ? 8 / 60 : 14.4 / 60));
          f.mashCdT = (f.mashLastInput === mashId ? 1 : (f.mashLastAction != null && f.mashLastAction !== mashAct ? 3 : 2)) / 60;
        }
        f.mashLastInput = mashId;
        f.mashLastAction = mashAct;
      }
      // もがきで埋まりが解けたら 12F の抜けラグ + 地上なら少し飛び出す (本家)。
      // タイマーで自然に解けた場合はタイマー減衰側で同じ処理をする。
      // 蓄積 KB があれば抜けた瞬間に適用される。
      if (f.buried <= 0) buryEscape(f);
      f.vx = 0;
      syncEdges(f, input);
      continue;
    }

    // ---- クランプルしている (魔神拳の Fist-Down 効果。61F 崩れ落ち、動けない) ----
    // 本家: クランプル中は移動も行動もできない。ヒットストップ中はヒットストップ側の
    // continue が先に働くため、ここに来るのはヒットストップ明け。物理 (重力・位置)
    // は埋まりブロックより前で既に進んでいるため、空中の相手は落下しながら
    // クランプルする (本家: 空中では麻痺して落下する)。
    if (f.crumple > 0) {
      f.vx = 0;
      syncEdges(f, input);
      continue;
    }

    const wasGrounded = f.grounded;

    // 受け身の入力バッファ (本家 §5): 空中で吹っ飛ばされている間にシールドを
    // 押すと、着地・壁・天井に当たる 11F 前までの受け身が予約される。
    // §38 T-2 長押し受け身: シールドを押しっぱなしでも受け身が出る (本家は
    // シールドを長く押したまま着地しても受け身になる)。フレッシュなエッジは不要。
    if (!f.grounded && (f.hitstun > 0 || f.tumble) && input.shield && f.techLockout <= 0) {
      f.techBuffer = 11 / 60;
      // S-NEW11: シールドを押した時点で 40F の受け身ロックアウトを開始する
      // (本家: 成功・失敗を問わず押下から 40F は受け身不可)。
      f.techLockout = 40 / 60;
    }

    // ---- がけつかまり ----
    if (f.ledge) {
      f.ledge.t += STEP;
      const inward = f.ledge.side === -1 ? 1 : -1;
      // 崖つかみアニメ (19F) の間は崖アクションが出せない (GAME_FEEL §4)。
      const animLocked = f.ledgeAnimT > 0;
      // L-1906-NEW2: 崖つかみアニメ中 (19F) の攻撃・シールド・ジャンプ入力を
      // バッファする (本家: つかんだ瞬間に入力しておくとアニメ終了時にその
      // オプションが出る)。9F バッファ (0.15 秒) はアニメ中に切れてしまうため、
      // アニメが残っている間はバッファをアニメ残り時間まで延長して保持する。
      // つかんだティックに押された入力も、バッファが立った状態で崖をつかむ
      // ため同様に延長される。ジャンプは崖ブロックでは jumpBuffer が立たない
      // (ジャンプ処理は後段で continue される) ため、ここで生エッジから直接
      // バッファを立てる。通常上がり・離しはバッファできない (本家通り) ため対象外。
      if (animLocked) {
        if (f.attackBuffer > 0 || (input.attack && !f.prevAttack)) f.attackBuffer = f.ledgeAnimT + STEP;
        if (f.shieldBuffer > 0 || (input.shield && !f.prevShield)) f.shieldBuffer = f.ledgeAnimT + STEP;
        if (f.jumpBuffer > 0 || (input.jump && !f.prevJump)) f.jumpBuffer = f.ledgeAnimT + STEP;
      }
      const wantJump = !animLocked && (f.jumpBuffer > 0 || (input.jump && !f.prevJump));
      const wantAttack = !animLocked && (f.attackBuffer > 0 || (input.attack && !f.prevAttack));
      const towardStage = !animLocked && ((inward === 1 && input.right) || (inward === -1 && input.left));
      const wantRoll = !animLocked && (f.shieldBuffer > 0 || (input.shield && !f.prevShield));
      // 崖離し (GAME_FEEL §4: 下・崖と逆方向で崖を離れる。タンブルにならず即行動可)。
      const wantDrop = !animLocked && (input.down || (inward === 1 && input.left) || (inward === -1 && input.right));
      // 崖上がり技の無敵倍率 (GAME_FEEL §4: 再つかみ 1 回目 ×0.8、2 回目 ×0.5、3 回目以降 0)。
      const ledgeActMult = f.ledgeRegrabs === 0 ? 1 : f.ledgeRegrabs === 1 ? 0.8 : f.ledgeRegrabs === 2 ? 0.5 : 0;
      if (wantJump) {
        const ld = LEDGE_DATA[f.charId] ?? LEDGE_DATA.mario;
        f.ledge = null;
        // L-1906-NEW1: ジャンプ上がり後の再つかみ不可は行動可能F＋44F
        // (本家 DK 表: 14+44=58F)。開始時にセットするため終了時点で残り 44F。
        f.ledgeCooldown = (ld.jumpActionF + 44) / 60;
        f.jumpBuffer = 0; // L-1906-NEW2: 発火したバッファを消費する。
        // §1: ジャンプ上がりはキャラ別ジャンプ初速 (マリオ -874 など。旧 -780 は
        // 全キャラ固定で弱すぎた)。無敵はキャラ別 (12F、ピカチュウ 11F)。
        // 行動可能まで 14F (ピカチュウ 13F) のロックを入れる (本家)。
        f.vy = char.jumpVel;
        f.vx = inward * 200;
        // 崖ジャンプの無敵も置き換え (FEEL_COMPLAINTS §3)。
        f.invuln = (ld.jumpInvuln / 60) * ledgeActMult;
        f.ledgeClimbLockT = ld.jumpActionF / 60;
        f.jumpsLeft = maxAirJumps(f);
        // スティーブ: 崖から手を離した後、着地するまではブロックを置けない (本家 §4)。
        if (f.charId === "steve") f.steveBlockLock = 0.6;
      } else if (wantAttack) {
        const ldAtk = LEDGE_DATA[f.charId] ?? LEDGE_DATA.mario;
        // L-1906-NEW1: 崖上がり攻撃後の再つかみ不可は総F＋44F (本家 DK 表: 55+44=99F)。
        climbFromLedge(f, state, ledgeActMult, (ldAtk.attackTotalF ?? 55) + 44);
        f.attackBuffer = 0; // L-1906-NEW2: 発火したバッファを消費する。
        // 崖上がり攻撃 (S-M3・§1。本家: 総 55F)。判定窓は無敵の最後 3F
        // (UFD 注記)。床起き上がり攻撃のデータ流用をやめ、キャラ別に設定する
        // (例: マリオ F24-26、リンク F20-22、サムス F25-27)。
        // 100% 以上で遅くなる仕様は Smash 4 で廃止され、Ultimate は全%共通
        // (SmashWiki「Edge attack」) のため slow 分岐を削除。
        const ld = LEDGE_DATA[f.charId] ?? LEDGE_DATA.mario;
        // D-2: 崖上がり攻撃のダメージ・ふっとびはキャラ別 (本家: 45°・BKB90・KBG20、
        // ダメージ 9〜10%。LEDGE_ATTACK_DMG 表)。床起き上がり攻撃の値の仮置きをやめる。
        const la = LEDGE_ATTACK_DMG[f.charId] ?? { damage: 9, baseKb: 521, growthKb: 0.83 };
        f.getupAttackT = (ld.attackTotalF ?? 55) / 60;
        f.getupAttackDmg = la.damage;
        f.getupAttackStartF = ld.attackInvuln - 2;
        f.getupAttackEndF = ld.attackInvuln;
        f.getupAttackTotalF = ld.attackTotalF ?? 55;
        f.getupAttackHit = false;
        // D-1: 崖上がり攻撃は無敵の最後 3F の 1 窓 (本家: 判定窓は無敵の最後 3F)。
        f.getupAttackWins = [[ld.attackInvuln - 2, ld.attackInvuln]];
        f.getupAttackHitMask = 0;
        f.getupAttackBaseKb = la.baseKb;
        f.getupAttackGrowthKb = la.growthKb;
        f.getupAttackAngleDeg = 45;
        // S-SH6: 崖上がり攻撃のシールド削りは +1 (本家 Shield damage 表)。
        f.getupAttackShieldBonus = 1;
        // 崖攻撃の無敵はキャラ別 (21〜27F) に置き換える。
        f.invuln = (ld.attackInvuln / 60) * ledgeActMult;
      } else if (wantRoll) {
        // L-1906-NEW1: ロール上がり後の再つかみ不可は総F＋44F (本家 DK 表: 45+44=89F)。
        climbFromLedge(f, state, ledgeActMult, 45 + 44);
        f.shieldBuffer = 0; // L-1906-NEW2: 発火したバッファを消費する。
        // 崖ロール (S-M3・§1。本家: 総 45F)。地上ロールと同じ距離を転がるよう
        // 初速を 640 × 地上ロールF / 45 にする (距離 = 初速 × 総F / 2)。
        const rollF = char.dodges.rollFwd[0];
        const vx0 = (640 * rollF) / 45;
        f.dodge = { kind: "roll", dir: inward, t: 0, dur: 45 / 60, back: inward !== f.facing, mvx: vx0 };
        // 崖ロールの無敵も置き換え (FEEL_COMPLAINTS §3)。§1: 無敵はキャラ別
        // (22〜30F。旧 0.3s = 18F は本家より 4〜12F 短かった)。
        const ld = LEDGE_DATA[f.charId] ?? LEDGE_DATA.mario;
        f.invuln = (ld.rollInvuln / 60) * ledgeActMult;
        f.vx = inward * vx0;
      } else if (wantDrop) {
        f.ledge = null;
        f.ledgeCooldown = 44 / 60; // L-2: 崖離し後の再つかみ不可は 44F (本家 cliff_no_catch_frame)
        f.vy = 0;
        f.vx = 0;
        f.grounded = false;
        // 崖を離した瞬間に崖無敵は即終了 (本家と同じ。FEEL_COMPLAINTS §3)。
        f.invuln = 0;
        // スティーブ: 崖から手を離した後、着地するまではブロックを置けない (本家 §4)。
        if (f.charId === "steve") f.steveBlockLock = 0.6;
      } else if (towardStage) {
        const ld = LEDGE_DATA[f.charId] ?? LEDGE_DATA.mario;
        // L-1906-NEW1: 通常上がり後の再つかみ不可は総F＋44F (本家 DK 表: 34+44=78F)。
        climbFromLedge(f, state, ledgeActMult, ld.normalTotal + 44);
        // 通常上がり (S-M3・§1。本家: 総F・無敵はキャラ別。マリオ 34F/33F、
        // サムス・ピカチュウ 32F/31F、ヨッシー・カービィ・ガノン 33F/32F。
        // 旧 32F/24F は本家より総 2F・無敵 7〜9F 短かった)。
        f.ledgeClimbLockT = ld.normalTotal / 60;
        f.invuln = (ld.normalInvuln / 60) * ledgeActMult;
      } else if (f.ledge.t > 6.5) {
        // 自動落下 (§1。本家 SmashWiki「Edge」: 100% 未満のぶら下がりは 6.5 秒。
        // 100% 以上の欄は出典の表が空欄のため % によらず 6.5 秒とする (未確認)。
        // 旧 6.0 秒は本家より 0.5 秒 = 30F 短かった)。
        const dropSide = f.ledge.side;
        f.ledge = null;
        f.ledgeCooldown = 44 / 60; // L-2: 崖離し後の再つかみ不可は 44F (本家 cliff_no_catch_frame)
        f.grounded = false;
        // 自動落下も崖離しと同じく無敵を消す (FEEL_COMPLAINTS §3)。
        f.invuln = 0;
        f.tumble = true;
        f.tumbleT = 0;
        f.vy = 0;
        f.vx = dropSide === -1 ? -60 : 60;
        // スティーブ: 崖から手を離した後、着地するまではブロックを置けない (本家 §4)。
        if (f.charId === "steve") f.steveBlockLock = 0.6;
      }
      syncEdges(f, input);
      continue;
    }

    const dizzy = f.shieldBreak > 0;
    const grabbing = f.grabbing != null;
    // DK カーゴキャリー: 担ぎ中に行動できる (歩行・ジャンプ)。攻撃・シールド・回避は出せない。
    // (旧: 通常つかみでも歩けた。 本家は担ぎ移行してからでないと歩けない)。
    // V-2417-NEW3: アピールは 50F (100 ティック) 経過でキャンセル可能 (本家
    // SmashWiki「Taunt」)。tauntT は演出・カズヤのデモンズラース判定用に最後まで
    // 残し、行動可否だけ経過ティックで判定する。
    const tauntFree = f.tauntT <= 0 || (f.tauntTicks ?? 0) >= 100;
    const cargoAct = f.charId === "donkeyKong" && f.grabbing != null && f.cargo && f.hitstun <= 0 && !dizzy && tauntFree && f.landingLag <= 0 && f.grabStartup <= 0;
    // DK カーゴキャリー: 担ぎ中の UI 用フラグ (UI はこの間、相手を背中に描く)。
    f.cargoCarry = f.charId === "donkeyKong" && f.cargo;
    // canActBase: シールド解除の硬直を除いた行動可否。ジャンプ・つかみ・回避は
    // シールド解除中でも出せる (本家と同じ)。
    // ---- 投げモーション進行 (S-M4。本家: 投げはリリース F・総 F・行動不能時間を持つ) ----
    // リリース F で相手を放し、行動可能 F まで投げ手は動けない (canActBase の !throwAnim)。
    // releaseThrow で grabbing が消えた後も、行動可能 F まで進行する。
    // DK の担ぎ移行は 15F で担ぎ状態に入る。リリース前に相手が抜けたらモーション中断。
    // 非 DK も同じモーション制 (従来の即時リリースは廃止)。ふっとび計算は方向別の
    // 従来式をそのままリリース時に行う (被害者の蓄積%はつかみ中に変わらないため同じ値)。
    if (f.throwAnim) {
      const ta = f.throwAnim;
      // S-D9b: 方向別の投げは別ワザとして陳腐化する (fthrow / bthrow / uthrow / dthrow)。
      const throwKind = ta.dir === "f" ? "fthrow" : ta.dir === "b" ? "bthrow" : ta.dir === "u" ? "uthrow" : "dthrow";
      if (!ta.released) {
        const victim = state.fighters.find((o) => o.id === f.grabbing);
        if (!victim || victim.grabbedBy !== f.id) {
          // 相手がもがきで抜けた (リリース前に投げモーションが中断)。モーションを消す。
          // 担ぎも消す (担ぎ中の投げモーションなら相手がいなくなったため)。
          f.throwAnim = null;
          f.cargo = false;
        } else {
          // 投げモーション中の無敵: 通常投げ・担ぎ移行は 1〜releaseF。
          // DK-C1: 担ぎ投げ中はアーマーなし (本家)。担ぎ投げは無敵もなし。
          if (!ta.cargo || ta.transition) f.invuln = Math.max(f.invuln, STEP * 2);
          ta.t += STEP;
          // +1e-9: ta.t の累積誤差で frame が整数を下回るフレームがあるため
          // (F12/13/14/15・F43〜。多段 F12・解放 F13/14/15・actF 76/84 等が 1 ティック遅れていた)。
          const frame = (ta.t + 1e-9) * 60;
          // 技中の多段ヒット (C-B17・C-L12): リリース前に各段のダメージを与える。
          // 掴み中の相手なのでパンメルと同じ直接ダメージ方式 (applyHit は使わない。
          // applyHit はヒットストゥン・速度・タンブルを立てて掴み状態を壊すため)。
          // カズヤの怒り ×1.1・1v1 ×1.2 は投げダメージと同じ式 (releaseThrow 側)。
          const tHits = throwDefOf(f.charId, ta.dir, ta.cargo).hits;
          if (tHits && !ta.transition) {
            let hi = ta.hitIdx ?? 0;
            while (hi < tHits.length && frame >= tHits[hi].frame) {
              // 金床ヒット (needsIron): 鉄がないと発火せず、発火時に鉄を 1 消費する
              // (スティーブ下投げ。鉄がない場合は金床なし = 投げ 8.0% のみ)。
              if (tHits[hi].needsIron) {
                if (f.charId === "steve" && f.steveMats.iron >= 1) f.steveMats.iron -= 1;
                else { hi += 1; continue; }
              }
              // F-NEW-2: 多段ヒットも投げ本体と同じ陳腐化を受ける (本家: 投げ全体が1ワザ)。
              // 旧は新鮮さ倍率なしで、前投げが 7.7% (3.5 + 4.0×1.05) になっていた。
              // 本家は 7.875% (7.5×1.05)。releaseThrow と同じ throwKind で計算する
              // (キューへの push は解放時なので、ここでは解放前と同じ値になる)。
              const tDmg = tHits[hi].damage * staleDamageMult(f, throwKind) * (f.charId === "kazuya" && f.rage ? 1.1 : 1) * (f.winged ? 1.3 : 1) * v1DamageMult(state);
              victim.damage = Math.min(999, victim.damage + tDmg);
              f.dealt += tDmg;
              f.dealtRaw += tHits[hi].damage;
              victim.taken += tDmg;
              // N-FS-ROUTES: 投げの多段ヒットのダメージも FSメーターに溜まる。
              addFsMeterGain(state, f, victim, tDmg);
              if (victim.charId === "kazuya" && victim.rage) victim.rageTaken += tDmg;
              victim.hitlag = Math.max(victim.hitlag, 0.05);
              f.hitlag = Math.max(f.hitlag, 0.03);
              victim.hitShake = Math.max(victim.hitShake, 0.8);
              f.hitShake = Math.max(f.hitShake, 0.35);
              state.hitEvents.push({
                attacker: f.id, victim: victim.id, damage: 1,
                x: victim.x + victim.w / 2, y: victim.y, kb: 0, heavy: false,
              });
              hi += 1;
            }
            ta.hitIdx = hi;
          }
          // 投げ中の周囲への巻き込み (C-K4・196W): カービィ上投げは F45-53 に
          // 周囲へ 7.0%。掴んだ相手 (grabbing) は対象外。クッパのフライング
          // スラム巻き込み (B-F3) と同型だが、こちらは投げ進行中の 1 回発火。
          // 窓 F45-53 は単発で近似 (再ヒット構造なし)。KB・半径は未確認のため
          // 巻き込み既定値 (300/3.4・半径は def 指定)。
          const tColl = throwDefOf(f.charId, ta.dir, ta.cargo).collateral;
          if (tColl && !ta.transition && !ta.collateralDone && frame >= tColl.frame) {
            ta.collateralDone = true;
            const ccx = f.x + f.w / 2;
            const ccy = f.y + f.h / 2;
            for (const o of state.fighters) {
              if (o === f || o.id === f.grabbing || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0) continue;
              const ocx = o.x + o.w / 2;
              const ocy = o.y + o.h / 2;
              if (Math.hypot(ocx - ccx, ocy - ccy) < tColl.radius) {
                // C-2106-NEW11: 巻き込みも投げ本体と同じ陳腐化を受ける (F-NEW-2
                // と同じ原則。本家: 投げ全体が1ワザ)。applyHit に staleKind を
                // 渡すと解放前にキューへ push され、解放時の投げ本体の倍率が
                // 0.91 倍に下がってしまうため、ここでは倍率だけ掛けて渡す
                // (多段ヒット tHits と同じ方式。キューへの push は解放時)。
                // 新鮮な投げなら 8.0×1.05 = 8.4%。旧は倍率なしで 8.0% 固定
                // だった (カービィ上投げの巻き込み 7.0% も同じく 7.35% になる)。
                applyHit(state, f, o, {
                  damage: tColl.damage * staleDamageMult(f, throwKind), baseKb: 300, growthKb: 3.4, lift: 200,
                  dir: ocx >= ccx ? 1 : -1, x: ccx, y: ccy, heavy: true,
                });
              }
            }
          }
          if (frame >= ta.releaseF) {
            ta.released = true;
            ta.victimId = victim.id;
            // S-NEW12: スタミナ制では従来式の投げ速度の%入力も 20% として扱う (本家 Stamina)。
            const throwPct = state.staminaHp > 0 ? 20 : victim.damage;
            if (ta.transition) {
              // 担ぎ移行完了: 相手を背中に乗せる。ダメージ 0。
              f.cargo = true;
              // DK-C1: 担ぎ中 1-15F は無敵 (本家)。その後は 80KB までの
              // KB アーマー (下のポスト KB 判定)。
              f.invuln = Math.max(f.invuln, 15 / 60);
              const p = victim.damage;
              const gF = victim.grabElapsed * 60;
              // 担ぎ持続 = 通常つかみ ×11/6 から、つかみ開始からの経過を引く
              // (0% で 165F)。下限はもがきの最低 19F。
              victim.grabTimer = Math.max(19 / 60, ((90 + 1.7 * p) * 11 / 6 - gF) / 60);
            } else if (f.charId === "donkeyKong") {
              // DK の投げ (F2/M-1: BKB/KBG/角度が揃うと本家 KB 式、未指定時は
              // 従来式: 桜井角度の下投げ、方向別レート)。
              const t = throwDefOf(f.charId, ta.dir, ta.cargo);
              const kbv = throwKbVelocity(state, f, victim, t, ta.dir, throwKind);
              if (kbv) {
                releaseThrow(state, f, victim, kbv.vx, kbv.vy, t.damage, t.stun, inputs[victim.id - 1] ?? EMPTY_INPUT, t.bury, throwKind, kbv.kb);
              } else {
                const rate = t.kbRate ?? (ta.dir === "b" ? 0.003 : 0.0035);
                // 投げのふっとびにレイジと体重係数を掛ける (S-RG3 / S-TH1)。
                const k = (t.kbMult ?? 1) * (1 + throwPct * rate) * throwKbMult(f, victim);
                let vx: number; let vy: number;
                if (ta.dir === "d" && !ta.cargo) {
                  // 桜井角度 (本家 Sakurai angle。地上: KB<60 で 0°、60–88 で
                  // 1–38°、KB≥88 で 38°。空中は 38°)。エンジンでは蓄積%で
                  // 10°→38° にランプする近似 (0% は 10° でわずかに浮く)。
                  const angDeg = 10 + Math.min(28, throwPct * 0.28);
                  const ang = (angDeg * Math.PI) / 180;
                  const speed = 380 * k;
                  vx = f.facing * speed * Math.cos(ang);
                  vy = -speed * Math.sin(ang);
                } else if (ta.dir === "b") {
                  vx = -f.facing * t.vx * k; vy = t.vy * k;
                } else if (ta.dir === "u") {
                  vx = f.facing * t.vx * k; vy = t.vy * k;
                } else {
                  vx = f.facing * t.vx * k; vy = t.vy * k;
                }
                releaseThrow(state, f, victim, vx, vy, t.damage, t.stun, inputs[victim.id - 1] ?? EMPTY_INPUT, t.bury, throwKind);
              }
              if (ta.cargo && ta.dir === "d") {
                // 担ぎ下投げの上ブースト (本家: F17 で横慣性が止まり上へ 1.5 の
                // ブースト。1.5u/F = 525px/s と解釈)。
                f.vx = 0; f.vy = -525;
              }
            } else {
              // 非 DK の投げ (S-M4)。下投げの金床・埋め、上投げ 0.0035・後ろ投げ 0.003・
              // 前投げは kbRate 指定時のみ%伸び (未指定時は従来通り固定倍率)、
              // という従来の即時リリース式をそのまま使う。
              const t = throwDefOf(f.charId, ta.dir, false);
              const vInput = inputs[victim.id - 1] ?? EMPTY_INPUT;
              // F2/M-1: BKB/KBG/角度が揃うと本家 KB 式で投げる (全方向共通)。
              const kbv = throwKbVelocity(state, f, victim, t, ta.dir, throwKind);
              if (kbv) {
                releaseThrow(state, f, victim, kbv.vx, kbv.vy, t.damage, t.stun, vInput, t.bury, throwKind, kbv.kb);
              } else if (ta.dir === "d") {
                // 下投げのダメージは throwDefOf の damage (スティーブ下投げは
                // 金床ヒットが F15 で鉄を消費済みのため、ここでの鉄消費はない)。
                const dmg = t.damage;
                // 下投げの横速度 (C-B18): クッパ下投げは 50° (vx 450) で斜めに
                // 飛ばす。他キャラの下投げは vx 0 のまま (DK は別経路)。
                releaseThrow(state, f, victim, f.facing * t.vx * throwKbMult(f, victim), t.vy * throwKbMult(f, victim), dmg, t.stun, vInput, t.bury, throwKind);
              } else if (ta.dir === "u") {
                const k = (t.kbMult ?? 1) * (1 + throwPct * (t.kbRate ?? 0.0035)) * throwKbMult(f, victim);
                releaseThrow(state, f, victim, f.facing * t.vx * k, t.vy * k, t.damage, t.stun, vInput, false, throwKind);
              } else if (ta.dir === "f") {
                // 196H: kbRate 指定時は%伸びを付ける (クルール前投げ KBG 55 相当
                // 0.006)。未指定時は従来通り固定倍率のみ (kbRate ?? 0) のため
                // 他キャラの前投げは挙動不変。
                const k = (1 + throwPct * (t.kbRate ?? 0)) * throwKbMult(f, victim);
                releaseThrow(state, f, victim, f.facing * t.vx * k, t.vy * k, t.damage, t.stun, vInput, false, throwKind);
              } else {
                const k = (t.kbMult ?? 1) * (1 + throwPct * (t.kbRate ?? 0.003)) * throwKbMult(f, victim);
                releaseThrow(state, f, victim, -f.facing * t.vx * k, t.vy * k, t.damage, t.stun, vInput, false, throwKind);
              }
            }
          }
          if (frame >= ta.actF) {
            // 行動可能フレーム: モーション終了。投げた場合は grabbing は
            // 既に null (releaseThrow が消す)。担ぎ移行は cargo が立っている。
            f.throwAnim = null;
          }
        }
      } else {
        // リリース後: 行動可能 F まで進行する (無敵・アーマーはリリースで終わる)。
        ta.t += STEP;
        // カズヤ上投げのデビルブラスター (K-5。本家): リリース F14 のあと F40-48 に
        // 上へ弾を撃ち、投げた相手を追撃する。10%・55°・BKB 85/KBG 62 → 比率法
        // 514/2.81、シールド +5、ヒットラグ ×0.25。投げた相手の現在位置を狙う。
        if (f.charId === "kazuya" && ta.dir === "u" && !ta.devilBlasterFired && (ta.t + 1e-9) * 60 >= 40) {
          ta.devilBlasterFired = true;
          const v = ta.victimId != null ? state.fighters.find((o) => o.id === ta.victimId) : undefined;
          const sx = f.x + f.w / 2, sy = f.y + f.h * 0.3;
          const tx = v ? v.x + v.w / 2 : sx, ty = v ? v.y + v.h / 2 : sy - 200;
          const dx = tx - sx, dy = ty - sy;
          const len = Math.max(1, Math.hypot(dx, dy));
          const spd = 1000;
          // K-5 の弾も NB と同じデビルブラスター描画 (devil フラグで描き分ける。
          // kind は描画のため "blaster" のまま。fix-check §65 が kind を見る)。
          spawnProjectile(state, f, "blaster", {
            damage: 10, baseKb: 514, growthKb: 2.81, lift: 200, devil: true,
            vx: (dx / len) * spd, vy: (dy / len) * spd,
            radius: 24, life: 1.0, gravity: 0,
            angleDeg: 55, shieldBonus: 5, hitlagMult: 0.25, effect: "electric",
          });
        }
        if ((ta.t + 1e-9) * 60 >= ta.actF) f.throwAnim = null;
      }
    }
    let canActBase = f.hitstun <= 0 && !dizzy && tauntFree && !grabbing && !f.punchCharging && !f.skullCharging && f.punchCancelT <= 0 && !f.samusCharging && !f.fluddCharging && !f.linkBowCharging && !f.shieldBreakerCharging && !f.flareCharging && !f.shadowFlareCharging && !f.gyroCharging && !f.chromFlareCharging && !f.macLungeCharging && !f.helpless && f.landingLag <= 0 && f.jumpSquat <= 0 && f.grabStartup <= 0 && f.grabWhiff <= 0 && f.downed <= 0 && f.tripT <= 0 && f.crumple <= 0 && f.getupAttackT <= 0 && f.crouchDashT <= 0 && !f.steveFreefall && f.techLockT <= 0 && !f.throwAnim && f.buryEscapeT <= 0 && f.ledgeClimbLockT <= 0 && !f.passDropPending && f.passLagT <= 1e-9;
    let canAct = canActBase && f.shieldDrop <= 0;
    const attacking = !!f.attack;
    const def = f.attack ? attackDefOf(f, f.attack.kind) : null;
    // U-P0 E2: 上Bの溜め・発生中は移動ロック (本家: 発生中は歩けない。ピカチュウは
    // 発生 14F で約 96px、フォックスはため 43F で約 44px、セフィロスは発生 25F で
    // 約 164px 歩けていた)。上昇中は moveScale (upB 0.6) で操縦を残す (復帰のため)。
    // 専用の drift ブロック (デビルウィングス・ブレードダッシュ・エリトラ・
    // ファイアフォックス) は攻撃ブロックで vx/vy を直接設定するため、このロックの
    // 影響を受けない (移動ブロックは攻撃ブロックより先に走る)。
    const upBStartupLock = def != null && f.attack != null && f.attack.kind === "upB" && f.attack.t < def.startup;
    const moveScale = f.punchCharging || f.skullCharging || f.samusCharging || f.fluddCharging || f.linkBowCharging || f.shieldBreakerCharging || f.flareCharging || f.shadowFlareCharging || f.gyroCharging || f.chromFlareCharging || f.macLungeCharging || f.smashCharge || upBStartupLock ? 0 : def && f.attack ? def.moveScale : 1;

    // ---- 回避 (シールドを押した瞬間の入力で決まる) ----
    // フレームデータはキャラ別 (本家準拠)。無敵は開始数F後から付くため、
    // 進行中に窓の間だけ invuln を更新する。方向空中回避は入力方向へ勢いがつく。
    // タンブル中の空中回避 (本家 §1): タンブル開始 40F 後から、ヒットストゥン中でも
    // 空中回避が出せる (ヒットストゥンキャンセル)。出したら硬直とタンブルが消える。
    // 旧 13F は本家より早すぎたため 40F に修正 (2026-11-18)。
    // ただし 11F 以内に地面・壁・天井に当たる場合は受け身が優先される
    // (このティックに押されたシールドで受け身の予約が入っているため)。
    // S-D1b: ヒットストゥンキャンセルにふっとび速度条件を追加 (本家 §9)。
    // 空中回避は 40F 以降かつ現在のふっとばし速度が 2.5 単位 (≒806px/s) 未満の
    // ときのみ可。速度は launchSpeedNow (減衰モデル) で読む。換算は近似。
    const tumbleDodgeCancel = f.tumble && f.tumbleT >= 40 / 60 && !f.grounded && !f.airDodgeUsed && timeToSurface(f, state) > 11 / 60 && launchSpeedNow(f) < 806;
    // 回避は (a) シールドの立ち上がり (バッファ付き) + そのときの方向、
    // (b) シールドを押している間に方向キーを新たに押したとき、のどちらでも出る
    // (本家と同じ。従来は (a) の順番しか受け付けなかった)。
    const dirEdge = (input.left && !f.prevLeft) || (input.right && !f.prevRight) || (input.down && !f.prevDown);
    const shieldHeldDodge = input.shield && f.prevShield && dirEdge;
    if ((canActBase || tumbleDodgeCancel) && (f.shieldBuffer > 0 || shieldHeldDodge) && !attacking && !f.smashCharge && !f.dodge) {
      f.shieldBuffer = 0;
      f.holdUsedShield = true;
      const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      if (f.grounded) {
        if (dir !== 0) {
          const back = dir !== f.facing;
          const fr = dodgeFramesFor(f, state, "roll", back);
          // C-1306-NEW5: アルセーヌ召喚中はロールが長くなる (本家 SmashWiki「Arsene」)。
          // 倍率は出典に数値がないため暫定 1.20 (ARSENE_ROLL_MULT)。総F・無敵Fは不変。
          // mvx に初速を入れると進行側 (f.vx = dir * mvx * (1 - t/dur)) が
          // そのまま距離に反映される。崖ロール・起き上がりロール・受け身ロールは
          // ここを通らないため対象外。
          const rollV0 = 640 * (f.charId === "joker" && f.arsene ? ARSENE_ROLL_MULT : 1);
          f.dodge = { kind: "roll", dir: dir > 0 ? 1 : -1, t: 0, dur: fr.total / 60, back, inv: [fr.invStart, fr.invEnd], mvx: rollV0 };
          f.vx = dir * rollV0;
        } else if (input.down) {
          const fr = dodgeFramesFor(f, state, "spot", false);
          // S-SP1: その場回避は全行動用FAF (fullTotal) まで続き、攻撃だけ攻撃用FAF
          // (total) から出せる。dur には全行動用FAF を入れる。
          f.dodge = { kind: "spot", dir: f.facing, t: 0, dur: fr.fullTotal / 60, inv: [fr.invStart, fr.invEnd], attackCancelT: fr.total / 60 };
        }
      } else if (!f.airDodgeUsed && f.bounceLockT <= 0) {
        // バウンド後 18F は空中回避不可 (本家 §1 / P1。受け身は可)。
        // 地上回避 (ロール・その場) にはロックアウトはない。
        const dirX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        const dirY = (input.down ? 1 : 0) - (input.up ? 1 : 0);
        const len = Math.hypot(dirX, dirY) || 1;
        // 方向別空中回避の方向を決める (本家 §14-8)。UI は airDodgeDir を読む。
        const airDir: AirDodgeDir | null =
          dirY < 0 ? (dirX !== 0 ? "diagUp" : "up") :
          dirY > 0 ? (dirX !== 0 ? "diagDown" : "down") :
          dirX !== 0 ? "side" : null;
        const fr = dodgeFramesFor(f, state, "air", false, airDir);
        f.airDodgeDir = airDir;
        // 古い回避 (stale) は移動距離 -33% (本家 §5)。無方向回避は mvx/mvy が 0 のため影響なし。
        // 方向回避のみ移動速度を 0.67 倍する (複合しない・固定 0.67 倍の近似)。
        const dodgeSpeed = AIR_DODGE_SPEED * (fr.stale ? 0.67 : 1);
        f.dodge = {
          kind: "air", dir: dirX !== 0 ? (dirX > 0 ? 1 : -1) : f.facing, t: 0, dur: fr.total / 60,
          mvx: (dirX / len) * dodgeSpeed, mvy: (dirY / len) * dodgeSpeed, inv: [fr.invStart, fr.invEnd],
          // S-C3b: 着地隙を落下距離で決めるため開始時の高さを記録する。
          startY: f.y,
          // S-AD3: スリングショット (本家)。開始 3F は逆向きに小さく動く。
          slingT: 3 / 60,
        };
        f.airDodgeUsed = true;
        // T-3: 回避開始時刻を記録する。開始から 15F 以内の着地は自動受け身になる。
        f.airDodgeStartT = state.fightTime;
        f.fastFall = false;
        // ヨッシーの二段ジャンプアーマーは空中回避を出すと消える (NEW_CHARS N4)。
        f.djArmorT = 0;
      }
      if (f.tumble && f.dodge) {
        f.hitstun = 0;
        f.tumble = false;
        f.tumbleT = 0;
      }
    }
    const busy = !!f.dodge || f.steveRiding;
    // S-SP1: 攻撃用の busy。 その場回避中は攻撃だけ攻撃用FAF (attackCancelT) から
    // 出せる (通常攻撃・必殺ワザ・王冠投げの開始判定で使う)。他行動は busy のまま
    // 全行動用FAF (dur) まで出せない。ロール・空中回避には攻撃キャンセルはない。
    const busyAttack = busy && !(f.dodge != null && f.dodge.kind === "spot" && f.dodge.t >= (f.dodge.attackCancelT ?? Number.POSITIVE_INFINITY));

    // ---- ダウン中 (受け身失敗後の寝た状態。本家 §5 / R2 動画学習) ----
    // 起き上がり攻撃 (攻撃)・起き上がりロール (方向を押す)・起き上がり (シールド or 上)。
    // どれも選ばなければ 3.67 秒 (220F) で自動起き上がり (小さな隙あり)。
    if (f.downed > 0) {
      // シールドブレイクからのダウン: ブレイク時間いっぱい寝たままにする
      // (downed は shieldBreak と一緒に減るため、ブレイク終了と同時に
      // 起き上がりに入る)。ブレイク中は起き上がり攻撃・ロール・立ち上がりを
      // 選べない (ふらふらはダウンから抜けられない。本家通り)。
      if (f.shieldBreak > 0) f.downed = Math.max(f.downed, f.shieldBreak);
      f.downed -= STEP;
      // ダウン開始から 25F は起き上がりオプションを選べない (S-DW1。本家:
      // 最小ダウン時間 25F。SmashWiki User:DrakRoar パラメータ表)。
      // ロック中は downed だけが減る。
      f.downedLockT = Math.max(0, (f.downedLockT ?? 0) - STEP);
      if (f.downed <= 0) {
        f.downed = 0;
        f.jabLocks = 0;
        // 起き上がり (本家: 全キャラ共通で全体 29F・無敵 1-22F。
        // SmashWiki User:DrakRoar/Getup_option_data。旧 9F・無敵 0F は
        // 本家より弱すぎた)。
        f.landingLag = Math.max(f.landingLag, 29 / 60);
        f.invuln = Math.max(f.invuln, 22 / 60);
      } else if (f.shieldBreak > 0) {
        // ブレイク中は起き上がりを選べない (何もしない。downed が減るのを待つ)。
      } else if (f.downedLockT > 0) {
        // 25F ロック中は起き上がりを選べない (何もしない。downed が減るのを待つ)。
      } else if (f.attackBuffer > 0) {
        // 起き上がり攻撃: 反撃できるが隙も大きい限定オプション。
        // キャラ別データ (C-MA15)。未指定は汎用 7%・総 45F・F16-25・無敵 25F
        // (本家: 床起き上がり攻撃は全キャラ 7%・総 45F。キャプテン・
        // ファルコンの仰向けのみ 6%。SmashWiki User:DrakRoar/Getup_option_data)。
        const gu = getCharacter(f.charId).getupAttack?.[f.downedFace] ?? { damage: 7, startF: 16, endF: 25, totalF: 45 };
        f.attackBuffer = 0;
        f.holdUsedAttack = true;
        f.downed = 0;
        f.jabLocks = 0;
        f.getupAttackT = gu.totalF / 60;
        f.getupAttackDmg = gu.damage;
        f.getupAttackStartF = gu.startF;
        f.getupAttackEndF = gu.endF;
        f.getupAttackTotalF = gu.totalF;
        f.getupAttackHit = false;
        // D-1: 起き上がり攻撃は前後 2 段 (本家: 仰向け [startF, startF+1] +
        // [endF-1, endF]。マリオ仰向け 19-20F+24-25F、うつ伏せ 16-17F+21-22F)。
        f.getupAttackWins = [[gu.startF, gu.startF + 1], [gu.endF - 1, gu.endF]];
        f.getupAttackHitMask = 0;
        // D-2: 床起き上がり攻撃のふっとびはキャラ別 (F-NEW-9 / DK-NEW-12)。
        // getupAttackKb (BKB80/KBG48 → 489/1.63・48°) があれば使い、無ければ
        // 従来値 712/1.08・角度 null (エンジン既定)。
        const gakb = getCharacter(f.charId).getupAttackKb;
        f.getupAttackBaseKb = gakb?.baseKb ?? 712;
        f.getupAttackGrowthKb = gakb?.growthKb ?? 1.08;
        f.getupAttackAngleDeg = gakb?.angleDeg ?? null;
        // S-SH6: 床起き上がり攻撃のシールド削りは +8 (本家 Shield damage 表)。
        f.getupAttackShieldBonus = 8;
        // 起き上がり攻撃の無敵は判定終了まで (Dragdown Mario: 仰向け 1-25F・うつ伏せ 1-22F)。
        f.invuln = Math.max(f.invuln, gu.endF / 60);
      } else if (input.left || input.right) {
        // 起き上がりロール (本家: 全体 35F・無敵は 1F 開始、終了はキャラ別・
        // 向き別。SmashWiki User:DrakRoar/Getup_option_data)。
        // 回避ロールのフレーム (dodgeFramesFor) は流用しない — 起き上がり
        // ロールは回避の陳腐化を受けないため。全体も回避ロール (29F/34F)
        // ではなく本家の 35F にする。
        const dir = input.right ? 1 : -1;
        const back = dir !== f.facing;
        const gri = getCharacter(f.charId).getupRollIntang?.[f.downedFace] ?? { fwd: 22, back: 22 };
        const rollInvEnd = back ? gri.back : gri.fwd;
        f.dodge = { kind: "roll", dir: dir > 0 ? 1 : -1, t: 0, dur: 35 / 60, back, inv: [1, rollInvEnd] };
        f.vx = dir * 640;
        f.downed = 0;
        f.jabLocks = 0;
      } else if (f.shieldBuffer > 0 || (input.up && !f.prevUp)) {
        // 起き上がり (立ち上がり): 全体 29F・無敵 1-22F (本家。FEEL_COMPLAINTS §3)。
        f.shieldBuffer = 0;
        f.holdUsedShield = true;
        f.downed = 0;
        f.jabLocks = 0;
        f.landingLag = Math.max(f.landingLag, 29 / 60);
        f.invuln = Math.max(f.invuln, 22 / 60);
      }
    }
    // ---- 起き上がり攻撃の進行 (キャラ別データ。C-MA15: マリオ仰向け 7% F19-25・
    // うつ伏せ 7% F16-22・総 45F。未指定は汎用 7%・総 45F・F16-25) ----
    if (f.getupAttackT > 0) {
      f.getupAttackT -= STEP;
      const elapsedF = (f.getupAttackTotalF / 60 - f.getupAttackT) * 60;
      // D-1: 起き上がり攻撃は前後 2 段 (本家: 各側 2F ずつの判定窓)。窓ごとに
      // 1 回だけ当たる (getupAttackHitMask)。getupAttackHit は UI 用に残す。
      // ふっとび方向は相手のいる側 (前後のどちらにいても当たる)。ふっとび・
      // 角度・シールド削りは開始時に設定した値を使う (D-2・S-SH6)。
      const wins = (f.getupAttackWins && f.getupAttackWins.length > 0)
        ? f.getupAttackWins
        : [[f.getupAttackStartF, f.getupAttackEndF]];
      for (let wi = 0; wi < wins.length; wi++) {
        if (((f.getupAttackHitMask ?? 0) & (1 << wi)) !== 0) continue;
        const [ws, we] = wins[wi];
        if (elapsedF < ws || elapsedF > we) continue;
        f.getupAttackHitMask = (f.getupAttackHitMask ?? 0) | (1 << wi);
        f.getupAttackHit = true;
        for (const o of state.fighters) {
          if (o === f || o.respawn > 0 || o.stocks <= 0 || o.invuln > 0) continue;
          const dx = o.x + o.w / 2 - (f.x + f.w / 2);
          const dy = o.y - f.y;
          if (Math.abs(dx) < 110 && Math.abs(dy) < 70) {
            applyHit(state, f, o, {
              damage: f.getupAttackDmg, baseKb: f.getupAttackBaseKb ?? 712, growthKb: f.getupAttackGrowthKb ?? 1.08, lift: 100,
              angleDeg: f.getupAttackAngleDeg ?? undefined,
              dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: false,
              shieldBonus: f.getupAttackShieldBonus ?? 8,
            });
          }
        }
      }
      if (f.getupAttackT <= 0) f.getupAttackT = 0;
    }

    // ---- 転倒 (C-N6。本家: つまずきで倒れる。転倒攻撃・転倒ロール・立ち上がり) ----
    // 転倒攻撃は床起き上がり攻撃と同じ仕組み (getupAttackT) を使うが、
    // データは転倒攻撃 (tripAttack) で、無敵は開始〜判定終了まで。
    if (f.tripT > 0) {
      f.tripT -= STEP;
      f.tripLockT = Math.max(0, (f.tripLockT ?? 0) - STEP);
      if (f.tripT <= 0) {
        f.tripT = 0;
        // 自動起き上がり (本家: 転倒は 180F で自動的に起き上がる)。
        f.landingLag = Math.max(f.landingLag, 29 / 60);
        f.invuln = Math.max(f.invuln, 22 / 60);
      } else if (f.tripLockT > 0) {
        // 25F ロック中はオプションを選べない。
      } else if (f.attackBuffer > 0) {
        // 転倒攻撃 (本家: 全キャラ 5%・BKB60/KBG50 → 383/1.32・361°。
        // 判定窓・総Fはキャラ別: フォックス F19–26・総 49F、マルス F20–30・
        // 総 50F、サムス F19–36・総 49F。無敵は 1–7F)。
        const ta = getCharacter(f.charId).tripAttack ?? { damage: 5, startF: 19, endF: 26, totalF: 49 };
        f.attackBuffer = 0;
        f.holdUsedAttack = true;
        f.tripT = 0;
        f.getupAttackT = ta.totalF / 60;
        f.getupAttackDmg = ta.damage;
        f.getupAttackStartF = ta.startF;
        f.getupAttackEndF = ta.endF;
        f.getupAttackTotalF = ta.totalF;
        f.getupAttackHit = false;
        f.getupAttackWins = [[ta.startF, ta.endF]];
        f.getupAttackHitMask = 0;
        f.getupAttackBaseKb = 383;
        f.getupAttackGrowthKb = 1.32;
        f.getupAttackAngleDeg = 361;
        f.getupAttackShieldBonus = 8;
        f.invuln = Math.max(f.invuln, 7 / 60);
      } else if (input.left || input.right) {
        // 転倒ロール (本家: 床起き上がりロールと同じ 35F・無敵 1–22F)。
        const dir = input.right ? 1 : -1;
        const back = dir !== f.facing;
        f.dodge = { kind: "roll", dir: dir > 0 ? 1 : -1, t: 0, dur: 35 / 60, back, inv: [1, 22] };
        f.vx = dir * 640;
        f.tripT = 0;
      } else if (f.shieldBuffer > 0 || (input.up && !f.prevUp)) {
        // 立ち上がり (本家: 床起き上がりと同じ 29F・無敵 1–22F)。
        f.shieldBuffer = 0;
        f.holdUsedShield = true;
        f.tripT = 0;
        f.landingLag = Math.max(f.landingLag, 29 / 60);
        f.invuln = Math.max(f.invuln, 22 / 60);
      }
    }

    // ---- シールド ----
    // シールド中は体力が減る (約 5.56 秒で空になる)。使っていない間は回復する。
    // 解除硬直中 (shieldDrop) はシールドが下りているので減らない。
    // S-SH1: シールドストゥン中もシールドを張ったままにし、体力も減り続ける。
    // ストゥン中は回復しない (多段技の各段でシールドが回復するバグの修正)。
    const inShieldStun = f.shieldStunT > 0;
    if ((canActBase || inShieldStun) && !busy && (inShieldStun || input.shield) && f.shield > 0 && f.grounded && !attacking && !f.smashCharge && f.shieldDrop <= 0 && !f.dashing) {
      f.shield = Math.max(0, f.shield - SHIELD_DRAIN * 60 * STEP);
      // シールド中の滑りもキャラ別トラクション (本家と同じくリンクは滑りやすい)。
      // PS2 Ice 形では stageFrictionMult (0.3) で滑る。シールド押し出しの初速も
      // このトラクションで減衰する (本家と同じ)。
      // G-STAGE-NEW10: 主足場の両端は氷でない (本家 Smashboards「Pokemon Stadium 2:
      // Stage Research」)。端ゾーン (両端 120px。出典に数値なし・暫定値) では
      // 摩擦倍率を 1 に戻す。
      const iceEdgeMainS = mainPlatform(state);
      const iceEdgeCxS = f.x + f.w / 2;
      const iceEdgeS = state.transformForm === "ice" && f.grounded
        && f.groundPlatform === state.platforms.indexOf(iceEdgeMainS)
        && (iceEdgeCxS < iceEdgeMainS.x + 120 || iceEdgeCxS > iceEdgeMainS.x + iceEdgeMainS.w - 120);
      f.vx = approach(f.vx, 0, (char.traction ?? 2400) * (iceEdgeS ? 1 : state.stageFrictionMult) * STEP);
    } else if (f.shieldBreak <= 0 && f.shieldStunT <= 0) {
      // シールドブレイク中は回復しない (本家: ふらふら中は shield が 0 のまま。
      // 終了時に 75% まで戻る。タイマー減衰側で処理)。
      f.shield = Math.min(100, f.shield + SHIELD_REGEN * 60 * STEP);
    }
    // シールド解除中 (11F) はシールドを張り直せない (本家: 解除硬直中はガードを張れない。
    // ジャンプ・つかみ・回避のみ shieldDrop を無視できる)。
    // S-SH1: シールドストゥン中は入力に関わらず shielding を維持する (本家:
    // ストゥン中はシールドを解除できない。解除はストゥン明けのフレームに持ち越す)。
    // S-SH8: 初速ダッシュ中はシールドを張れない (本家: 走行からは出せるが
    // 初速ダッシュからは出せない)。走行中 (dashing が切れた後) は出せる。
    const shielding = (canActBase || inShieldStun) && !busy && (inShieldStun || input.shield) && f.shield > 0 && f.grounded && !attacking && !f.smashCharge && f.shieldDrop <= 0 && !f.dashing;
    // シールドを「自分で離した」瞬間にパリィ受付 (5F) とシールド解除硬直 (11F) が始まる。
    // 被弾やブレイクでシールドが外れた場合は付かない (input.shield が押されたままのため)。
    // 本家: シールドは最低 3F 張らないと離してもパリィにならない (最速で張ってから 4F 目)。
    // 通常シールドで受けた後はシールドストゥン終了 +3F までパリィ禁止 (多段技の各段パリィ防止)。
    if (f.prevShielding && !shielding && !input.shield) {
      f.shieldDrop = 11 / 60;
      // 3F ちょうどの保持で浮動小数点誤差 (6tick の加算で 0.049999… になる) が出るため 1e-6 の余裕を見る。
      if (f.shieldHeld >= 3 / 60 - 1e-6 && f.parryLockout <= 0) f.parryWindow = 5 / 60;
    }
    // シールドを張っている間だけ保持時間を数える (離したら 0 に戻る)。
    f.shieldHeld = shielding ? f.shieldHeld + STEP : 0;
    f.prevShielding = shielding;
    f.shielding = shielding;
    // S-2106-12: シールドアングリング (本家: スティックを軽く傾けてシールドをずらす)。
    // 保持中のスティック方向からチルトを設定する (最大で現バブル半径の 0.35 倍。
    // 近似値)。シールドストゥン中はチルトを凍結する (更新しない)。シールド中で
    // なければ 0 に戻す。デジタル入力のため、シールド中の方向キー新規押しは
    // ロール/その場回避になる (本家のアナログ軽傾けに相当する入力がない)。
    // チルトは実質シールド開始時に保持していた方向で決まる。アナログ対応は将来課題。
    // 0506 NEW7: ヨッシーの卵シールドは本家通り角度を変えられない (シールドずらし不可)。
    if (shielding && f.shieldStunT <= 0 && f.charId !== "yoshi") {
      const maxTilt = shieldBubble(f).r * 0.35;
      const tx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      const ty = (input.down ? 1 : 0) - (input.up ? 1 : 0);
      f.shieldTiltX = tx * maxTilt;
      f.shieldTiltY = ty * maxTilt;
    } else if (!shielding || f.charId === "yoshi") {
      f.shieldTiltX = 0;
      f.shieldTiltY = 0;
    }
    if (shielding && f.shield <= 0 && f.shieldBreak <= 0) triggerShieldBreak(state, f);

    // ---- 回避の進行 ----
    // 回避は無敵が切れた後に後隙がある (本家と同じ)。総フレーム・無敵窓はキャラ別。
    // 方向空中回避は移動フェーズ (最初の 24F) だけ勢いで進み、その後は落下する
    // (本家: 勢いを受けてすぐ落下し始める)。無方向回避は運動量を保つ。
    if (f.dodge) {
      const d = f.dodge;
      d.t += STEP;
      const dur = d.dur;
      // 無敵窓は dodge.inv (陳腐化後の値)。未指定の場合はキャラ基礎値 (崖上がりロールなど)。
      const dd = d.kind === "roll" ? (d.back ? char.dodges.rollBack : char.dodges.rollFwd) : d.kind === "spot" ? char.dodges.spot : char.dodges.air;
      const inv = d.inv ?? [dd[1], dd[2]];
      if (d.kind === "roll") {
        // 崖ロールは mvx (初速 = 640 × 地上ロールF / 45) で距離を保つ (S-M3)。
        f.vx = d.dir * (d.mvx ?? 640) * Math.max(0, 1 - d.t / dur);
      } else if (d.kind === "spot") {
        f.vx = approach(f.vx, 0, GROUND_FRICTION * STEP);
      } else {
        // 方向空中回避の移動フェーズ (最初の 24F): 勢いは 24F で 0 まで減衰する
        // (本家: 方向回避の移動距離は約 20 単位。旧コードは全期間 720px/s を維持し
        // 約 790px も飛んだ)。移動フェーズ終了後・無方向は vx を触らない
        // (空気抵抗は移動セクションでかかり、無方向は運動量を保つ)。
        const directional = (d.mvx ?? 0) !== 0 || (d.mvy ?? 0) !== 0;
        // スリングショット (S-AD3。本家): 開始 3F は逆向きに小さく動く
        // (約 25% の速度。正確な速度・フレーム数は出典がないため近似)。
        if ((d.slingT ?? 0) > 0) {
          d.slingT = Math.max(0, (d.slingT ?? 0) - STEP);
          f.vx = -(d.mvx ?? 0) * 0.25;
        } else if (directional && d.t * 60 < AIR_DODGE_MOVE_F) {
          const moveK = Math.max(0, 1 - (d.t * 60) / AIR_DODGE_MOVE_F);
          f.vx = (d.mvx ?? 0) * moveK;
        }
      }
      // 無敵窓の両端に epsilon (下限は t 側、上限はしきい値側。inActive と同じ型)。
      if ((d.t + 1e-9) * 60 >= inv[0] && d.t * 60 <= inv[1] + 1e-9) f.invuln = Math.max(f.invuln, STEP * 2);
      if (d.t >= dur) {
        // 空中回避が終わったら方向も消す (UI は airDodgeDir を読む)。
        if (d.kind === "air") f.airDodgeDir = null;
        f.dodge = null;
      }
    }

    // ---- つかみ中 (パンメル / 投げ) ----
    if (grabbing) {
      // 投げ手の無敵 (本家: 投げ開始〜相手を放すまで。FEEL_COMPLAINTS §3)。
      // xcord は投げモーションが無く解放が即時のため、つかみ保持中は毎ティック
      // 無敵を立て、投げが終わるまで保護する。パンメル中も無敵になる点は本家より強い近似。
      // DK は投げモーション制のため、無敵は投げモーション中のみ (進行側で立てる)。
      if (f.charId !== "donkeyKong") f.invuln = Math.max(f.invuln, STEP * 2);
      const victim = state.fighters.find((o) => o.id === f.grabbing);
      if (!victim || victim.grabbedBy !== f.id) {
        f.grabbing = null;
        f.grabBufferedThrow = false;
        // 担ぎ・投げモーション中に相手がいなくなったらモーションも消す。
        // ただし投げモーションのリリース後ラグ中 (released=true) は消さない
        // (S-TH2): releaseThrow で grabbing が消えた直後の同じティックに
        // この分岐が走る。grabbing は進行前にキャプチャしたローカル変数の
        // ため分岐に入り、actF までの行動不能が消えて投げ手がリリース直後
        // から動けてしまう (投げ→追撃の猶予が actF−releaseF だけ水増し)。
        // 進行側 (throwAnim) が actF で消すのでここでは残す。
        if (!f.throwAnim || !f.throwAnim.released) f.throwAnim = null;
        if (f.charId === "donkeyKong") f.cargo = false;
      } else if (f.attackBuffer > 0) {
        f.attackBuffer = 0;
        f.holdUsedAttack = true;
        // 投げの方向は押下時のバッファを優先する (C-THROW-1)。バッファは
        // ヒットラグ中も残るが、消費される頃には方向が離されていることがある。
        // 現在押している方向があればそちらを優先する。
        const bufDir = f.throwInputBuffer;
        f.throwInputBuffer = null;
        const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0) || (bufDir?.dir ?? 0);
        const useDown = input.down || (bufDir?.down ?? false);
        const useUp = input.up || (bufDir?.up ?? false);
        // DK の投げはモーション制 (本家: リリース F・総 F・行動不能時間を持つ)。
        // 前+攻撃 (担ぎ中でない) は担ぎ移行 15F (投げではない)。担ぎ中の無方向
        // 攻撃は担ぎ前投げ (パンメルは出ない)。リリースは進行側 (throwAnim) で行う。
        // 方向なしの通常つかみ (DK) は下のパンメルへ落ちる。モーション中は
        // attackBuffer を捨てる (次の投げはモーションが終わるまで出ない)。
        if (f.charId === "donkeyKong" && !f.throwAnim && (useDown || useUp || dir !== 0 || f.cargo)) {
          const fr = f.cargo ? CARGO_THROW_FRAMES : DK_THROW_FRAMES;
          let taDir: ThrowDir;
          let transition = false;
          if (useDown) taDir = "d";
          else if (useUp) taDir = "u";
          else if (dir !== 0 && dir === f.facing && !f.cargo) { taDir = "f"; transition = true; }
          else if (dir !== 0) taDir = dir === f.facing ? "f" : "b";
          else taDir = "f"; // 担ぎ中の無方向攻撃 = 担ぎ前投げ
          const frames = transition ? { releaseF: 15, actF: 15, totalF: 15 } : fr[taDir];
          f.throwAnim = { dir: taDir, cargo: f.cargo, transition, t: 0, releaseF: frames.releaseF, actF: frames.actF, totalF: frames.totalF, released: false };
          // モーション開始の瞬間から無敵 (通常投げ・担ぎ移行)。
          // DK-C1: 担ぎ投げ中はアーマーなし (本家)。担ぎ投げは無敵もなし。
          if (!f.cargo || transition) f.invuln = Math.max(f.invuln, STEP * 2);
        } else if (f.charId === "donkeyKong") {
          // DK で上の投げモーションに入らなかった場合: モーション中 (入力を捨てる)
          // または方向なしの通常つかみ (パンメル)。担ぎ中の無方向攻撃は
          // 上の分岐で担ぎ前投げになるため、ここに来るのは通常つかみのみ。
          if (f.throwAnim) { /* モーション中は入力を捨てる (既に消費済み) */ }
          else if (f.pummelCd <= 0) {
            f.pummelCd = (PUMMEL_INTERVAL_F[f.charId] ?? 19) / 60;
            // S-D9b: パンメルも陳腐化対象 (本家: パンメルも陳腐化する)。
            const pummelDmg = (PUMMEL_DMG[f.charId] ?? 1.3) * staleDamageMult(f, "pummel") * (f.winged ? 1.3 : 1) * v1DamageMult(state);
            pushStaleOnce(f, "pummel", state.frame);
            victim.damage = Math.min(999, victim.damage + pummelDmg);
            f.dealt += pummelDmg;
            f.dealtRaw += PUMMEL_DMG[f.charId] ?? 1.3;
            addKoGauge(f, victim, pummelDmg, false);
            addRebelGauge(f, victim, pummelDmg, false, state.fighters.length);
            victim.taken += pummelDmg;
            // N-FS-ROUTES: パンメルのダメージも FSメーターに溜まる。
            addFsMeterGain(state, f, victim, pummelDmg);
            if (victim.charId === "kazuya" && victim.rage) victim.rageTaken += pummelDmg;
            victim.hitlag = Math.max(victim.hitlag, 0.05);
            f.hitlag = Math.max(f.hitlag, 0.03);
            victim.hitShake = Math.max(victim.hitShake, 0.8);
            f.hitShake = Math.max(f.hitShake, 0.35);
            state.hitEvents.push({
              attacker: f.id, victim: victim.id, damage: 1,
              x: victim.x + victim.w / 2, y: victim.y, kb: 0, heavy: false,
            });
          }
        } else if (!f.throwAnim && (useDown || useUp || dir !== 0)) {
          // 非 DK の投げもモーション制 (S-M4)。THROW_FRAMES のリリース F・行動可能 F
          // を使い、リリースは進行側 (throwAnim) で行う。ふっとび計算は従来式のまま。
          const taDir: ThrowDir = useDown ? "d" : useUp ? "u" : dir === f.facing ? "f" : "b";
          // カズヤの怒り (K-RAGE-1a。本家 §14-9): レイジ中の通常つかみからの投げは
          // レイジドライブになる (投げの方向に関わらず)。投げモーションに入る前に
          // 変換するため、投げの多段ヒット (前投げ 5%+5%・下投げ 7%) は出ない。
          // バッファ例外 (K-RAGE-1b): つかみ成立時に方向を保持していた場合は
          // 通常投げになる (grabBufferedThrow)。
          if (f.charId === "kazuya" && f.rage && !f.grabBufferedThrow && victim) {
            f.grabBufferedThrow = false;
            f.grabbing = null;
            victim.grabTimer = 999;
            victim.grabElapsed = 0;
            f.commandGrab = { target: victim.id, carryT: 10, throwT: 0 };
            f.attack = { kind: "rageDrive", t: 0, hits: false, grounded: true };
          } else {
            f.grabBufferedThrow = false;
            const frames = THROW_FRAMES[f.charId]?.[taDir] ?? { releaseF: 13, actF: 28, totalF: 28 };
            f.throwAnim = { dir: taDir, cargo: false, transition: false, t: 0, releaseF: frames.releaseF, actF: frames.actF, totalF: frames.totalF, released: false };
            // モーション開始の瞬間から無敵 (本家: 投げは 1〜releaseF が無敵)。
            f.invuln = Math.max(f.invuln, STEP * 2);
          }
        } else if (f.throwAnim) {
          // 投げモーション中は入力を捨てる (既に消費済み)。
        } else if ((f.gracePummel || f.throwGraceT > 0) && f.pummelCd <= 0) {
          // 猶予切れの予約 (gracePummel) または猶予中の再攻撃 = パンメル。
          // 攻撃先行で方向が遅れた場合は猶予ブロックで投げになるため、ここに
          // 来るのはパンメル連打の意思か猶予切れのみ。
          f.throwGraceT = 0;
          f.gracePummel = false;
          f.pummelCd = (PUMMEL_INTERVAL_F[f.charId] ?? 19) / 60;
          // パンメルはキャラ別 (本家 §7: マリオ 1.3%、クルール 1.6%、
          // スティーブ 1.5%、カズヤ 3.4% で全キャラ最強、ピカチュウ・カービィ・
          // フォックス 1.0%、DK・クッパ・ガノン 1.6%)。未指定は 1.3%。
          // カズヤの怒り (本家 §14-9): 怒り中はパンメルも ×1.1。
          // S-D9b: パンメルも陳腐化対象 (本家: パンメルも陳腐化する)。
          const pummelDmg = (PUMMEL_DMG[f.charId] ?? 1.3) * staleDamageMult(f, "pummel") * (f.charId === "kazuya" && f.rage ? 1.1 : 1) * (f.winged ? 1.3 : 1) * v1DamageMult(state);
          pushStaleOnce(f, "pummel", state.frame);
          victim.damage = Math.min(999, victim.damage + pummelDmg);
          f.dealt += pummelDmg;
          f.dealtRaw += PUMMEL_DMG[f.charId] ?? 1.3;
          addKoGauge(f, victim, pummelDmg, false);
          addRebelGauge(f, victim, pummelDmg, false, state.fighters.length);
          victim.taken += pummelDmg;
          // N-FS-ROUTES: パンメルのダメージも FSメーターに溜まる。
          addFsMeterGain(state, f, victim, pummelDmg);
          if (victim.charId === "kazuya" && victim.rage) victim.rageTaken += pummelDmg;
          victim.hitlag = Math.max(victim.hitlag, 0.05);
          f.hitlag = Math.max(f.hitlag, 0.03);
          // パンメルも小さなヒットストップ + 非対称の揺れ。
          victim.hitShake = Math.max(victim.hitShake, 0.8);
          f.hitShake = Math.max(f.hitShake, 0.35);
          state.hitEvents.push({
            attacker: f.id, victim: victim.id, damage: 1,
            x: victim.x + victim.w / 2, y: victim.y, kb: 0, heavy: false,
          });
        } else if (f.throwGraceT <= 0 && !f.gracePummel) {
          // 初回の無方向攻撃は投げの猶予 (2F) を開始し、パンメルは遅らせる。
          // 攻撃先行で方向が 1 ティック遅れた場合の救済 (C-THROW-1)。
          // 2F にする理由: パンメルは押下後 5 ティック以内に出る必要があり
          // (fix-check のパンメルテスト)、6F だとパンメルが遅れすぎて失敗する。
          // 攻撃先行は通常 1 ティック (0.5F) の遅れのため 2F で十分。
          f.throwGraceT = 2 / 60;
        } else {
          // 猶予切れの予約 (gracePummel) でパンメルがクールダウン中: 予約を捨てる。
          f.gracePummel = false;
        }
      }
    }

    // 投げの猶予の進行 (つかみブロックの直後。同じティックの input が使える)。
    // 無方向攻撃の後 2F の間、方向入力が来れば投げになる。切れればパンメルを予約する。
    if (f.grabbing != null && f.throwGraceT > 0 && !f.throwAnim) {
      const victim = state.fighters.find((o) => o.id === f.grabbing);
      if (!victim || victim.grabbedBy !== f.id) {
        f.throwGraceT = 0;
        f.gracePummel = false;
      } else {
        f.throwGraceT = Math.max(0, f.throwGraceT - STEP);
        const gDir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        if ((input.down || input.up || gDir !== 0) && f.charId !== "donkeyKong") {
          const taDir: ThrowDir = input.down ? "d" : input.up ? "u" : gDir === f.facing ? "f" : "b";
          const frames = THROW_FRAMES[f.charId]?.[taDir] ?? { releaseF: 13, actF: 28, totalF: 28 };
          f.throwAnim = { dir: taDir, cargo: false, transition: false, t: 0, releaseF: frames.releaseF, actF: frames.actF, totalF: frames.totalF, released: false };
          f.invuln = Math.max(f.invuln, STEP * 2);
          f.throwGraceT = 0;
        } else if (f.throwGraceT <= 0) {
          f.gracePummel = true;
          f.attackBuffer = 0.15;
          f.throwGraceT = 0;
        }
      }
    }

    // ---- 吸い込み中 (吐く / 飲み込む) ----
    // カービィの吸い込み専用。ヨッシーのタマゴ産みも f.swallowing を使うが、
    // タマゴは吸い込みではないためこのブロックは発火させない (弱で吐き出し+
    // スター、必殺で飲み込みが誤発してタマゴが消えていた)。
    if (f.swallowing != null && f.charId === "kirby") {
      const victim = state.fighters.find((o) => o.id === f.swallowing);
      if (!victim || victim.swallowed == null) {
        f.swallowing = null;
      } else if (f.attackBuffer > 0) {
        f.attackBuffer = 0;
        f.holdUsedAttack = true;
        victim.swallowed = null;
        f.swallowing = null;
        victim.vx = f.facing * 760;
        victim.vy = -320;
        victim.grounded = false;
        victim.damage = Math.min(999, victim.damage + 6 * v1DamageMult(state));
        f.dealt += 6 * v1DamageMult(state);
        f.dealtRaw += 6;
        victim.taken += 6 * v1DamageMult(state);
        victim.hitstun = 0.7;
        victim.lastHitBy = f.id;
        victim.flashing = 0.1;
        // K-3: スターのダメージは体重依存 (SmashWiki「Inhale」体重別表。
        // 10-21%。旧は 8% 固定)。持続は最大 60F (本家 25-60F。旧 72F)。
        // K-32: スターの KB はダメージ依存 (BKB 70・KBG 78 → 比率法で計算)。
        // 角度 45° (本家)。KB 数値は飛び道具較正が未検証のため要検証扱い。
        const starDmg = kirbyStarDamage(victim);
        const starKb = kirbyStarKb(starDmg);
        spawnProjectile(state, f, "star", {
          damage: starDmg, baseKb: starKb.baseKb, growthKb: starKb.growthKb, lift: 120,
          angleDeg: 45,
          vx: f.facing * 700, radius: 26, life: 1.0, gravity: 0,
        });
      } else if (f.specialBuffer > 0) {
        // 必殺で飲み込む (必殺バッファ P1 で拾う)。
        f.specialBuffer = 0;
        f.holdUsedSpecial = true;
        victim.swallowed = null;
        f.swallowing = null;
        // K-4: 飲み込み 10% (本家。旧 8%)。吐き出し時のふっとびなし
        // (vy=-620・vx=120 を除去。被害者はその場に残る)。
        victim.damage = Math.min(999, victim.damage + 10 * v1DamageMult(state));
        f.dealt += 10 * v1DamageMult(state);
        f.dealtRaw += 10;
        victim.taken += 10 * v1DamageMult(state);
        // N-FS-ROUTES: 飲み込み吐き出しのダメージも FSメーターに溜まる。
        addFsMeterGain(state, f, victim, 10 * v1DamageMult(state));
        victim.vx = 0;
        victim.vy = 0;
        victim.grounded = false;
        victim.hitstun = 0.5;
        victim.lastHitBy = f.id;
      }
    }

    // ---- 移動 ----
    // 地上: 歩行 → 走行 (本家と同じ)。方向を押した瞬間は初速ダッシュで
    // バーストし、押し続けると走行速度まで加速する。離すとキャラ別トラクションで止まる。
    // 旧仕様は歩行速度までしか出ず、走行・ダッシュが存在しなかった。
    // PS2 Ice 形では stageFrictionMult (0.3) でトラクションが下がる (滑る)。
    // G-STAGE-NEW10: 主足場の両端は氷でない (端ゾーン 120px。出典に数値なし・
    // 暫定値)。端では摩擦倍率を 1 に戻す (上のシールド側と同じ判定)。
    const iceEdgeMain = mainPlatform(state);
    const iceEdgeCx = f.x + f.w / 2;
    const iceEdge = state.transformForm === "ice" && f.grounded
      && f.groundPlatform === state.platforms.indexOf(iceEdgeMain)
      && (iceEdgeCx < iceEdgeMain.x + 120 || iceEdgeCx > iceEdgeMain.x + iceEdgeMain.w - 120);
    const traction = (char.traction ?? 2400) * (iceEdge ? 1 : state.stageFrictionMult);
    if (canAct && !busy && !shielding) {
      const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      if (dir !== 0 && moveScale > 0) {
        if (f.grounded) {
          // しゃがみ中は移動できない (仕様編 S-A2: SmashWiki「Crouch」。下を押しながら
          // 左右を押しても歩行・走行しない。はいはいはキャラ別対応のため今回は未実装)。
          // 攻撃中は moveScale が 0 でこのブロックに入らないため、下強・下スマッシュと競合しない。
          // カズヤのクロウチダッシュはこの後の crouchDashT ブロックで速度を上書きするため影響なし。
          if (input.down) {
            // S-NEW20: しゃがみ歩き (SmashWiki「Crawl」)。しゃがみ歩きできる
            // キャラ (クッパ・ピカチュウ・ヨッシー・スティーブ) は、下＋左右で
            // 低い姿勢のまま低速移動できる。前進 0.7／後退 0.5 (スティーブは
            // 両方向 0.3)。向きは変わらない (下の共通処理が input.down 時は
            // 向きを変えないため)。しゃがみ中なので当たり判定は低いまま
            // (stateHeightFactor が crouchT > 0 で 0.7)。攻撃はしゃがみから
            // そのまま出せる (本家: Ultimate では制限なし)。
            const crawlFwd = char.crawlFwd;
            const crawlBwd = char.crawlBwd;
            if (crawlFwd != null && crawlBwd != null && dir !== 0) {
              const forward = dir === f.facing;
              const spd = WALK_SPEED * (forward ? crawlFwd : crawlBwd) * moveScale;
              f.vx = approach(f.vx, dir * spd, RUN_ACCEL * STEP);
              f.crawling = true;
            } else {
              f.vx = approach(f.vx, 0, traction * STEP);
              f.crawling = false;
            }
            f.runT = 0;
            f.dashing = false;
            f.dashT = 0;
          } else if (f.charId === "kirby" && f.swallowing != null) {
            // 飲み込み中はゆっくり歩くだけ (K-30。本家)。走行・ダッシュなし。
            const walkSpd = WALK_SPEED * char.walkSpeed * moveScale;
            f.vx = approach(f.vx, dir * walkSpd, RUN_ACCEL * STEP);
            f.runT = 0;
            f.dashing = false;
            f.dashT = 0;
          } else {
            const walkSpd = WALK_SPEED * char.walkSpeed * moveScale;
            const runSpd = WALK_SPEED * (char.runSpeed ?? 1.5) * moveScale;
            const dashSpd = WALK_SPEED * (char.dashSpeed ?? 1.65) * moveScale;
            const dirHeld = (dir > 0 && f.prevRight) || (dir < 0 && f.prevLeft);
            const reversing = Math.sign(f.vx) !== 0 && Math.sign(f.vx) !== dir;
            if (f.turnaroundT >= 0) {
              // S-NEW22: 初速ダッシュ中の振り向き (ターンアラウンド) の継続。
              // 向きは反転済みで、前への勢い (vx) を保ったまま滑る。窓 (6F)
              // の間にジャンプすれば RAR (後ろ向きのまま前進して空中攻撃が出る)。
              if (dir !== f.turnaroundDir) {
                // 逆に戻した・方向が変わった場合は振り向きをやめる。
                f.turnaroundT = -1;
                f.turnaroundDir = 0;
              } else {
                f.turnaroundT += STEP;
                if (f.turnaroundT >= 6 / 60) {
                  // 窓終了: 反対方向へダッシュし始める (ダッシュダンスの折り返し)。
                  f.vx = f.turnaroundDir * dashSpd;
                  f.dashing = true;
                  f.dashT = 0;
                  f.turnaroundT = -1;
                  f.turnaroundDir = 0;
                }
              }
            } else if (f.dashing && !dirHeld && reversing) {
              // S-NEW22: 初速ダッシュ中の振り向きはターンアラウンドに入る。
              // 向きだけ反転し (下の共通処理で反転する)、前への勢い (vx) は
              // 保つ。6F の窓の間にジャンプすれば RAR。窓が切れると反対方向へ
              // ダッシュし始める (上の継続ブロック)。ダッシュダンスは 6F 遅れて
              // 折り返す (本家も振り向きアニメがあるため)。
              f.turnaroundT = 0;
              f.turnaroundDir = dir;
            } else if (!dirHeld && Math.abs(f.vx) < walkSpd) {
              // 初速ダッシュ: 静止状態からの押し始めはダッシュ速度まで一気に加速
              f.vx = dir * dashSpd;
              f.dashing = true;
              f.dashT = 0;
            } else if (!dirHeld && reversing) {
              // §5: 方向転換バースト (「後ろに下がるときにダッシュが歩きになる」の修正)。
              // 逆方向を押した瞬間は初速ダッシュと同じバーストを出す。旧は 5200/s² の
              // 緩い切り返しで約 14F 歩行速度帯に留まっていた。本家はダッシュ振り向き窓
              // があるが、エンジンにはその状態がないためバーストで近似する。
              // S-1106-NEW14: ピボット攻撃は本家 Ultimate では削除されたため、
              // フルランからの折り返しでピボット窓 (pivotUntil/pivotMomentum)
              // を記録しない (旧 S-NEW17 の記録はここで削除)。ピボットつかみは
              // 別メカニクスとして残っており、つかみ側の判定 (grabKind "pivot")
              // は pivotUntil を使わないため影響はない。pivotUntil/pivotMomentum
              // のフィールド自体は FighterState の形状互換のため残す。
              f.vx = dir * dashSpd;
              f.dashing = true;
              f.dashT = 0;
            } else if (reversing) {
              // 方向転換は速めに切り返す
              f.vx = approach(f.vx, dir * runSpd, 5200 * STEP);
            } else {
              f.vx = approach(f.vx, dir * runSpd, RUN_ACCEL * STEP);
            }
            f.runT += STEP;
            // 地上での移動を 0.1 秒続ければ走行状態 (ダッシュ攻撃が出る)。
            // 着地・攻撃後など、初速ダッシュを経ずに走り出したときの復帰用。
            // dashT === 0 のときだけ新規ダッシュとして開始する (持続切れ後の再発火を防ぐ)。
            if (f.runT > 0.1 && !f.dashing && f.dashT === 0) { f.dashing = true; }
            // §5: ダッシュ持続 (キャラ別 dashFrames)。過ぎると走行へ移行し
            // dashing が解除される。ダッシュ攻撃は初速ダッシュ／走行のどちらでも
            // 出る (判定は runT > 0.05 かつ歩行速度以上)。
            if (f.dashing) {
              f.dashT += STEP;
              if (f.dashT >= (char.dashFrames ?? 10) / 60) f.dashing = false;
            }
            // 走行記憶: 走行中のはじき＋攻撃はダッシュ攻撃 (本家通り)。方向を
            // 離すと runT/dashing は即リセットされるため、走行中だったことを
            // 0.15 秒だけ覚えておく (§35)。条件はダッシュ攻撃と同じ
            // (runT > 0.05 かつ歩行速度以上)。旧条件 (dashing && runT > 0.35)
            // は dashFrames 導入後に両立不能となり、走行記憶が一切立たなくなった。
            if (f.runT > 0.05 && Math.abs(f.vx) > WALK_SPEED * char.walkSpeed) {
              f.runMemoryUntil = state.fightTime + 0.15;
              // S-NEW17: 走行記憶にフルランかどうかも残す (初期ダッシュとフルランの
              // 区別用。ランキャンセルとはじきスマッシュの判定で使う)。
              f.runMemoryFull = !f.dashing && f.dashT > 0;
            }
          }
        } else {
          // 空中移動速度はキャラ別 (本家と同じく地上より遅いキャラが多い)。
          // §5: 空中加速もキャラ別 (UFD stats 最大値。旧は全キャラ一律 1500)。
          const spd = WALK_SPEED * char.airSpeed * moveScale;
          f.vx = approach(f.vx, dir * spd, (char.airAccel ?? AIR_ACCEL) * STEP);
          f.runT = 0;
          f.dashing = false;
          f.dashT = 0;
        }
        // 向きは地上でしか変わらない (本家と同じ)。空中で方向キーを押しても
        // 向きはジャンプしたときのままなので、後ろ+攻撃で空後が出る。
        // しゃがみ中は向きも変わらない (仕様編 S-A2)。
        if (!attacking && f.grounded && !input.down) f.facing = dir > 0 ? 1 : -1;
      } else if (f.grounded) {
        // S-NEW22: ターンアラウンド中に方向を離したら振り向きをやめる。
        f.turnaroundT = -1;
        f.turnaroundDir = 0;
        f.vx = approach(f.vx, 0, traction * STEP);
        f.runT = 0;
        f.dashing = false;
        f.dashT = 0;
      } else {
        // タンブル中は発射速度の減衰 (LAUNCH_DECAY 987)、それ以外は通常の空中摩擦 380。
        f.vx = approach(f.vx, 0, (f.tumble ? LAUNCH_DECAY : AIR_FRICTION) * STEP);
      }
    } else if (f.grounded && !busy && !cargoAct) {
      f.vx = approach(f.vx, 0, traction * STEP);
      f.runT = 0;
      f.dashing = false;
      f.dashT = 0;
    } else if (!f.grounded && !cargoAct) {
      // 空中では操作不能時 (ヒットストップ中など) でも空気抵抗で吹っ飛び速度は減衰する。
      // 旧仕様ではヒットストップ中に vx が一定のまま飛び続け、ブラストゾーンへ直行して即死していた。
      // タンブル中は発射速度の減衰 (LAUNCH_DECAY 987)、それ以外は通常の空中摩擦 380。
      // F9: 無力 (上B後の自由落下) 中も本家通り空中ドリフトできる。canAct=false で
      // 移動ブロックが走らないため、ここでドリフトを適用する。旧は LAUNCH_DECAY だけが
      // かかり vx が 0 になって真下に落ち、足場の角 (x=1069) に引っかかって復帰不能に
      // なった (§57 マリオ。F9 の減速 987 が露見させた)。ドリフト中は減速をかけない。
      const dirH = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      if (f.helpless && dirH !== 0) {
        const spdH = WALK_SPEED * char.airSpeed * moveScale;
        f.vx = approach(f.vx, dirH * spdH, (char.airAccel ?? AIR_ACCEL) * STEP);
      } else {
        f.vx = approach(f.vx, 0, (f.tumble ? LAUNCH_DECAY : AIR_FRICTION) * STEP);
      }
      f.runT = 0;
      f.dashing = false;
      f.dashT = 0;
    }

    // ---- DK カーゴキャリー (本家 §5): ドンキーは担ぎ中に歩いて運べる。
    // 歩行のみ (走行なし) で速度は歩行の 1.1 倍 (旧 0.55 倍は逆で、本家より遅すぎた)。
    // 空中でも少し操縦できる。攻撃・シールド・回避は出せない (投げ・パンメルは使える)。
    // 投げモーション中は歩けない (本家: 投げ中は移動できない)。摩擦で止まる。
    if (cargoAct && !busy && f.jumpSquat <= 0) {
      if (f.throwAnim) {
        if (f.grounded) f.vx = approach(f.vx, 0, traction * STEP);
        else f.vx = approach(f.vx, 0, AIR_FRICTION * STEP);
      } else {
        const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        if (dir !== 0) {
          if (f.grounded) {
            const spd = WALK_SPEED * char.walkSpeed * 1.1;
            f.vx = approach(f.vx, dir * spd, RUN_ACCEL * STEP);
            f.facing = dir > 0 ? 1 : -1;
          } else {
            const spd = WALK_SPEED * char.airSpeed * 0.7;
            f.vx = approach(f.vx, dir * spd, (char.airAccel ?? AIR_ACCEL) * STEP);
          }
        } else if (f.grounded) {
          f.vx = approach(f.vx, 0, traction * STEP);
        } else {
          f.vx = approach(f.vx, 0, AIR_FRICTION * STEP);
        }
      }
    }

    // ---- クロウチダッシュ (風神ステップ。本家 §14-9): 623 で発動する 19F のダッシュ。
    // 前方へダッシュ速度で進む。完全無敵は 2–4F (上半身無敵 1–12F は部分無敵のため
    // エンジンでは再現しない)。攻撃で風神拳・EWGF・龍の昇り蹴りへキャンセルできる。
    if (f.crouchDashT > 0) {
      f.crouchDashT = Math.max(0, f.crouchDashT - STEP);
      f.vx = f.facing * WALK_SPEED * (char.dashSpeed ?? 1.65);
      const cdElapsed = (19 / 60 - f.crouchDashT) * 60;
      // cdElapsed は 0 ベース (表示 F = cdElapsed + 1)。完全無敵 F2–4 は cdElapsed 1–3。
      if (cdElapsed >= 1 && cdElapsed < 4) f.invuln = Math.max(f.invuln, 0.05);
    }

    // ---- ジャンプ (ジャンプスクワット: 本家と同じ 3F。カズヤだけ 7F) ----
    // ジャンプを押すとスクワットに入り、その後跳ぶ。スクワット終了時に
    // ジャンプをまだ押していればフルホップ、離していればショートホップ
    // (初速はフルホップの約 0.69 倍)。ジャンプ+攻撃の同時押しは
    // ショートホップ空中攻撃 (ダメージ 0.85 倍)。
    if (input.jump && !f.prevJump) { f.jumpBuffer = 0.15; f.jumpFromTap = false; }
    // 押しっぱなしのジャンプも、行動不能中 (回避・トロッコ) はバッファを維持する
    // (本家: ジャンプを押し続けると行動可能になった瞬間に跳ぶ。エッジだけだと
    // 回避中に押したジャンプが回避終了までに 0.15 秒で切れて跳べない)。
    else if (input.jump && busy) { f.jumpBuffer = 0.15; f.jumpFromTap = false; }
    // S-CTL1: タップジャンプ (本家: 上はじきでジャンプ。既定 ON)。
    // 発火は下のはじき検出ブロック (dirRelease) で行う。押下エッジで即発火
    // すると、上を保持しての上強がジャンプに吸われて空上になる (fix-check
    // §5/§35)。はじき=素早い押下→離脱なので、保持はチルト入力として扱う
    // (本家もスティックをゆっくり倒すとチルトになりジャンプしない)。
    // 攻撃・必殺を押している離脱は上強・上必殺を優先してジャンプにしない
    // (W+J = 上強のキーボード操作を壊さないため)。CPU は input.jump を
    // 直接立てるため影響なし。
    // スティーブのトロッコ (本家 §1): ジャンプで降りる (5F の降車モーション)。
    if (f.steveRiding && f.jumpBuffer > 0) {
      f.jumpBuffer = 0;
      f.jumpFromTap = false;
      steveDismount(state, f, true);
    }
    // 攻撃中のジャンプは出ない (本家と同じ。地上・空中の攻撃中にジャンプを押しても
    // 空中へは出ない。§53)。例外: フォックスのリフレクターは本家でジャンプ
    // キャンセル可 (C-F13)。クルールのガットチェックは同じ reflector 挙動だが
    // 本家でジャンプキャンセル不可のため、フォックスのみ対象。
    // C-N1: 反射後 20F の延長期間だけジャンプキャンセル可 (本家: 反射すると
    // 技が 20F 延長され、その間はロール・回避・ジャンプでキャンセル可。
    // 延長外は跳べない。旧は無条件で跳べた)。
    const reflectorJumpCancel = attacking && f.charId === "fox" && f.attack.kind === "downB" && behaviorOf(f, f.attack.kind) === "reflector" && f.reflectExtendT > 0;
    // ジャンプスクワット中の上攻撃キャンセル (本家: JC 上スマ・JC 上強)。
    // 上方向の攻撃は地上のチルト/スマッシュになる (はじき窓内ならスマッシュ、
    // 窓外ならチルト — 判定は後続の通常の攻撃開始ブロックに任せる)。
    // スマッシュ入力 (上はじき完了・上はじき保持中) はジャンプの由来を問わず
    // キャンセルする (本家の JC 上スマはジャンプボタンからでも出る)。
    // 保持だけの上攻撃 (チルト入力) はタップジャンプ由来のジャンプだけ
    // キャンセルする (ジャンプボタン由来は意図したジャンプのため、攻撃は
    // 従来通り空中攻撃の予約 = ショートホップ空上になる)。
    const jumpCancelUpAttack = f.attackBuffer > 0 &&
      (f.flickDir === "up" ||
        (f.flickPressDir === "up" && state.fightTime - f.flickPressAt <= (4 * (state.stickSensitivity ?? 1)) / 60) ||
        (input.up && f.jumpFromTap));
    // tempo P1-6: タップジャンプ由来のジャンプは必殺技でキャンセルする
    // (地上のみ)。上はじき→B の離散入力でジャンプ＋空中必殺技になる
    // 二重失敗を防ぐ。specialBuffer は残し、後続の必殺開始ブロックが
    // 同ティックに必殺技を出す。空中では upBUsed 時に必殺技が出ない
    // 場合があるためキャンセルしない。
    const jumpCancelUpSpecial = f.grounded && f.jumpFromTap && f.specialBuffer > 0;
    let jumpCancelled = false;
    if (f.jumpSquat > 0) {
      f.jumpSquat -= STEP;
      if ((jumpCancelUpAttack || jumpCancelUpSpecial) && !f.pendingAerial) {
        // ジャンプをやめ、地上攻撃へ。attackBuffer は消費せず、後続の
        // 攻撃開始ブロックが同ティックにチルト/スマッシュ/DA を出す。
        // 必殺技の場合も同じ (specialBuffer は残し、後続の必殺開始ブロックが
        // 同ティックに必殺技を出す。tempo P1-6)。
        // canAct は jumpSquat>0 で false になっていたため、他の条件が
        // 揃っていれば復帰させる (被弾中などは復帰しない。7846 行の式から
        // jumpSquat の項だけを除いた再評価)。
        f.jumpSquat = 0;
        f.jumpBuffer = 0;
        f.jumpFromTap = false;
        f.pendingAerial = null;
        jumpCancelled = true;
        if (f.hitstun <= 0 && !dizzy && tauntFree && !grabbing && !f.punchCharging && !f.skullCharging && f.punchCancelT <= 0 && !f.samusCharging && !f.fluddCharging && !f.linkBowCharging && !f.shieldBreakerCharging && !f.flareCharging && !f.shadowFlareCharging && !f.gyroCharging && !f.chromFlareCharging && !f.macLungeCharging && !f.helpless && f.landingLag <= 0 && f.grabStartup <= 0 && f.grabWhiff <= 0 && f.downed <= 0 && f.tripT <= 0 && f.crumple <= 0 && f.getupAttackT <= 0 && f.crouchDashT <= 0 && !f.steveFreefall && f.techLockT <= 0 && !f.throwAnim && f.buryEscapeT <= 0 && f.ledgeClimbLockT <= 0 && !f.passDropPending && f.passLagT <= 1e-9) {
          canActBase = true;
          canAct = f.shieldDrop <= 0;
        }
      } else if (f.attackBuffer > 0 && !f.pendingAerial) {
        // スクワット中の攻撃は「空中攻撃を出す」という予約だけする。
        // 種類は離陸時の入力で決め直す (Space→W→J でも空上が出る)。
        f.pendingAerial = aerialKindFromInput(f, input);
        f.attackBuffer = 0;
        f.holdUsedAttack = true;
      }
      // 浮動小数点の誤差で 0.05 - 6/120 がごくわずかに正に残り、スクワットが
      // 1 ティック延びていた (3F → 実質 3.5F)。微小な残りは 0 とみなす。
      // 発動時に jumpSquat を 0 に戻さないと、翌ティックにもう一度発動して
      // ジャンプ初速が上書きされてしまう (フルホップが小ジャンプ化する)。
      if (!jumpCancelled && f.jumpSquat <= 1e-9) {
        f.jumpSquat = 0;
        f.jumpFromTap = false;
        // K-30: 飲み込み中は小ジャンプのみ (本家)。ボタン離しに関わらず短い方にする。
    const short = !input.jump || (f.charId === "kirby" && f.swallowing != null);
        // 短ジャンプの速度倍率はキャラ別 (本家 FULL/SHORT 高さ比。
        // DK 0.713 / Krool 0.640 / Steve 0.779 / Kazuya 0.816 / Yoshi 0.632、
        // それ以外 0.69。JUMP_HEIGHTS 2026-11-15 §2)。
        f.vy = char.jumpVel * (short ? (char.shortJumpMult ?? 0.69) : 1);
        // 短ジャンプで離陸したことを覚える (C-2106-NEW13: 短ジャンプ空中攻撃は 0.85 倍)。
        f.shortHopAir = short;
        // ジャンプ初速ブースト (S-M2): 最初の 4F で 0.55×高度まで一気に上昇する。
        // 小ジャンプも短縮後の高度でブーストする (本家の jump_initial_y は
        // フル・小どちらにもかかる)。
        startJumpBoost(f, char, f.vy);
        f.grounded = false;
        f.groundPlatform = -1;
        // 担ぎ中のジャンプは 1 回のみ (本家: 担ぎジャンプは二段ジャンプを
        // 消費しないが、担いでいる間は二段ジャンプが出せない)。
        f.jumpsLeft = f.cargo ? 0 : maxAirJumps(f);
        f.jumpBuffer = 0;
        f.fastFall = false;
        if (f.pendingAerial) {
          // 離陸時の入力で種類を決め直す (押した瞬間の方向ではない)。
          // 短ジャンプで離陸したときだけ 0.85 倍 (C-2106-NEW13。旧はフルホップでも 0.85 倍だった)。
          f.attack = { kind: aerialKindFromInput(f, input), t: 0, hits: false, dmgScale: short ? 0.85 : 1 };
          f.pendingAerial = null;
        }
      }
    }
    // T-2: 壁受け身ジャンプ (本家: 壁受け身後 5F 以内にジャンプ入力で壁から
    // 離れる方向へ跳ぶ。二段ジャンプを消費しない。全キャラ可 — 通常の壁ジャンプ
    // (canWallJump 限定) とは別物)。壁受け身の 6F 行動ロックを無視して出る
    // (ジャンプ自体が行動のため、ロックを消す)。
    if (f.wallTechJumpT > 0 && !f.grounded && f.jumpBuffer > 0 && !busy) {
      f.vy = char.jumpVel * 0.95;
      f.vx = f.wallTechAway * 420;
      f.facing = f.wallTechAway > 0 ? 1 : -1;
      f.wallTechJumpT = 0;
      // 壁受け身ジャンプで短ジャンプの印は消える (C-2106-NEW13)。
      f.shortHopAir = false;
      f.jumpBuffer = 0;
      f.jumpFromTap = false;
      f.fastFall = false;
      f.techLockT = 0;
    } else if ((canActBase || cargoAct) && !busy && f.jumpBuffer > 0 && f.wallClingT == null && !jumpCancelUpSpecial && (!attacking || reflectorJumpCancel)) {
      if (reflectorJumpCancel) f.attack = null; // リフレクターを解いてから跳ぶ
      if (f.grounded) {
        if (jumpCancelUpAttack) {
          // ジャンプ開始ティックに上攻撃が押された場合もジャンプキャンセル
          // (上記参照)。ジャンプを出さず、attackBuffer を残して後続の
          // 攻撃開始ブロックに地上攻撃を出させる。jumpBuffer も消す
          // (残すと次ティックにスマッシュため中に跳んでしまう)。
          f.jumpBuffer = 0;
          f.jumpFromTap = false;
        } else {
          f.jumpSquat = (char.jumpSquatF ?? 3) / 60;
          f.jumpBuffer = 0;
          if (f.attackBuffer > 0) {
            f.pendingAerial = aerialKindFromInput(f, input);
            f.attackBuffer = 0;
            f.holdUsedAttack = true;
          }
        }
      } else {
        // 壁ジャンプ: 壁に張り付いた状態でジャンプすると壁から離れる方向へ跳ぶ
        // (二段ジャンプを消費しない)。本家で壁ジャンプできるのは xcord ロースターでは
        // この 7 キャラ (マリオ・ピカチュウ・フォックス・ジョーカー・ファルコン・
        // サムス・リトル・マック)。
        const wdir = wallSide(f, state);
        if (wdir !== 0 && char.canWallJump) {
          // 壁ジャンプの減衰 (本家 §3): 空中での連続壁ジャンプは初速が 0.96 倍ずつ減衰する。
          // 1 回の制限は設けない (本家も壁ジャンプ自体は繰り返せる)。壁から離れるため
          // 連続するには壁へ戻る必要があり、減衰と合わせて無限滞空にはならない。
          // S-2203-01: 高さはキャラ別 (本家 SmashWiki「Wall jump」)。旧は jumpVel
          // 一律式で 7 キャラが 171〜196px の狭い範囲に収まり、本家最下位の
          // フォックスが xcord では下から 2 番目になるなど順位も入れ替わっていた。
          // wallJumpVelMult でマリオ比の高さに合わせる (倍率は √比)。
          const decay = Math.pow(0.96, f.wallJumps);
          f.vy = char.jumpVel * 0.95 * decay * (wallJumpVelMult[f.charId] ?? 1);
          f.vx = wdir * 420 * decay;
          f.facing = wdir > 0 ? 1 : -1;
          f.wallJumps += 1;
          f.wallJumpUsed = true;
          f.jumpBuffer = 0;
          f.jumpFromTap = false;
          f.fastFall = false;
        } else if (f.jumpsLeft > 0 && !(f.charId === "kirby" && f.swallowing != null)) {
          // カービィの空中ジャンプは回を追うごとに低くなる (本家と同じ)
          const idx = char.jumps - f.jumpsLeft;
          const vel = char.doubleJumpVels
            ? char.doubleJumpVels[Math.min(idx, char.doubleJumpVels.length - 1)]
            : char.doubleJumpVel;
          f.vy = vel;
          // 二段ジャンプにも初速ブースト (S-M2)。
          startJumpBoost(f, char, vel);
          f.jumpsLeft -= 1;
          // 二段ジャンプで短ジャンプの印は消える (C-2106-NEW13)。
          f.shortHopAir = false;
          f.jumpBuffer = 0;
          f.jumpFromTap = false;
          f.flashing = 0.12;
          f.fastFall = false;
          // ヨッシーの二段ジャンプアーマー (NEW_CHARS N4): 開始時にプール 120
          // (engine KB 単位で 648) を設定。有効は 1–44F。攻撃や空中回避で消える。
          if (f.charId === "yoshi") {
            f.djArmor = 648;
            f.djArmorT = 44 / 60;
          }
        }
      }
    }
    // ジャンプスクワットが始まったこのティックは canAct を更新する。
    // canAct はティック冒頭で計算済みのため、そのままだとスクワット開始と
    // 同じティックに攻撃・必殺ワザ・アピールなどが誤って出てしまう。
    if (f.jumpSquat > 0) {
      canActBase = false;
      canAct = false;
    }
    // ---- 急降下 (ファストフォール) ----
    // 空中で落下中に下を押した瞬間、落下速度を即座に 1.6 倍にする (本家と同じ)。
    // 押しっぱなしでは発動しない (頂点より前から下を押していても落ちない)。
    // タンブル中は早落としできない (本家 SmashWiki「Fast-falling」。S-FF1:
    // 旧はヒットストゥン明けのタンブル継続中に早落としが出ていた)。
    if (canAct && !busy && !f.grounded && !f.tumble && input.down && !f.prevDown && f.vy >= 0 && !f.fastFall) {
      f.fastFall = true;
      const ffVy = MAX_FALL * char.fallSpeed * (char.fastFallMult ?? FAST_FALL_MULT);
      f.vy = Math.max(f.vy, ffVy);
    }
    // ---- すり抜け足場から降りる ----
    // 地上で下を押した瞬間、乗っているすり抜け足場をすり抜けて降りる (本家と同じ)。
    // シールド+下はその場回避なので、回避中は発動しない。
    // S-2106-24: (a) 感度はすり抜け降り専用 0.6875 (本家 pass_stick_y = -0.6875)。
    // ゲームパッドの汎用デッドゾーン 0.4 は変えず、input.stickY (未指定=
    // キーボードはフル傾き) で判定する。(b) 6F のフリック窓 (downBuffer):
    // 着地直前に下を押しても、接地から 6F 以内なら発動する。フリック (押して離す)
    // でも発動する (強さはバッファ設定時に判定済みで、発動時はバッファの有無だけを見る)。(c) しゃがみ 1F
    // (passDropPending: 次ティックに降りる)＋降り後 2F の硬直 (passLagT)。
    // (強さの判定は downBuffer の設定時に済ませているため、ここではバッファの有無だけを見る。)
    // すり抜け降りは着地隙 (landingLag) 中でも出る。降りは着地そのものを回避する
    // 行動で、着地隙は着地した結果の硬直のため、降りの妨げにならない (本家
    // pass_flick_y の 6F 窓をフルに活かす。着地隙で塞ぐと実効窓が ~3F になる)。
    // ただしヒットストゥン・攻撃中・回避中など他のロックは canAct と同じく塞ぐ。
    const canDrop = canAct || (f.landingLag > 0 && f.hitstun <= 0 && !f.attack && !f.dodge && tauntFree && !f.helpless && f.downed <= 0 && f.crumple <= 0);
    if (f.passDropPending && f.hitstun <= 0) {
      // しゃがみ 1F が明けたら実際に降りる。被弾していたらキャンセルする。
      f.passDropPending = false;
      if (f.grounded && f.groundPlatform >= 0) {
        const gp = state.platforms[f.groundPlatform];
        if (gp && gp.oneWay) {
          f.grounded = false;
          f.groundPlatform = -1;
          f.dropThrough = 0.25;
          f.y += 4;
          f.vy = Math.max(f.vy, 60);
          f.passLagT = 2 / 60;
        }
      }
    } else if (canDrop && !busy && f.grounded && f.downBuffer > 1e-9 && f.groundPlatform >= 0) {
      const gp = state.platforms[f.groundPlatform];
      // S-0306-NEW7: semisoft の足場は下入力で降りられない (上からはすり抜けて
      // 上がれるが、降りることはできない。本家 SmashWiki「Platform」)。
      // 空中攻撃中もすり抜け降りできない (本家: 空中攻撃中は soft 足場を
      // すり抜けられない)。supersoft は soft と同じく降りられる。
      const gpKind = gp ? (gp.kind ?? (gp.oneWay ? "soft" : "hard")) : "hard";
      if (gp && gp.oneWay && gpKind !== "semisoft" && !f.attack) {
        // しゃがみ 1F に入る (このティックはまだ降りない)。canAct は
        // passDropPending で塞がれているため、しゃがみ中に行動は出ない。
        f.passDropPending = true;
        f.downBuffer = 0;
      }
    }

    // ---- アピール ----
    if (canAct && !busy && input.taunt && !f.prevTaunt && f.grounded && !attacking) {
      // S-2106-18: カズヤのデモンズラースは横挑発だけ (本家 SmashWiki「Kazuya (SSBU)」。
      // UFD: 総 89F・6/3/3/6%・F18/31/47/62)。上・下挑発はただのアピール (1.1 秒)。
      // tauntDir は入力側 (FighterGame.tsx / FighterOnline.tsx) が方向キーから決める。
      // 未指定 (ネット経由など) は side 扱い (従来通り)。
      const tauntDir = input.tauntDir ?? "side";
      f.tauntDir = tauntDir;
      f.tauntT = f.charId === "kazuya" && tauntDir === "side" ? 89 / 60 : 1.1;
      f.tauntTicks = 0;
      f.tauntHitIdx = 0;
    }

    // ---- DK ためパンチのチャージ (本家: B1回で自動ため開始、B再押しで発射。
    // リリースでは発射しない。フルチャージは 110F。サムスの chargeShot と同じ形)。
    // ため開始には 7F のため前ラグがある (本家: ため前 7F。P1)。
    // キャンセル (本家): シールド・つかみ・ジャンプでキャンセル可 (ため量は保持)。
    // シールド・つかみ・地上ジャンプは 4F、空中ジャンプは 5F の後隙
    // (UFD「4 to cancel with shield」、SmashWiki「空中ジャンプで 5F」)。
    // 後隙中は行動できない (punchCancelT)。ジャンプ・つかみはバッファ
    // (jumpBuffer/grabBuffer 0.15秒) が後隙明けに拾う。横スティックは
    // ロールになる (本家通り。下だけ押してもキャンセルにならない)。
    if (f.punchCharging) {
      // S-CTL1: タップジャンプ OFF のとき、上入力だけではジャンプキャンセルしない。
      const jumpEdge = (input.jump && !f.prevJump) || (state.tapJump !== false && input.up && !f.prevUp);
      const shieldEdge = (input.shield && !f.prevShield) || (input.grab && !f.prevGrab);
      const dirEdge = (input.left && !f.prevLeft) || (input.right && !f.prevRight);
      const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      if (jumpEdge) {
        // ジャンプキャンセル: 地上 4F / 空中 5F の後隙。ジャンプはバッファで後隙明けに出る。
        f.punchCharging = false;
        f.punchPreChargeT = 0;
        f.punchCancelT = (f.grounded ? 4 : 5) / 60;
        f.jumpBuffer = 0.15; f.jumpFromTap = false;
      } else if (shieldEdge && dirEdge && dir !== 0 && f.grounded) {
        // シールド+方向 = ロールキャンセル (本家)。ため量は保持。
        f.punchCharging = false;
        f.punchPreChargeT = 0;
        f.holdUsedShield = true;
        const back = dir !== f.facing;
        const fr = dodgeFramesFor(f, state, "roll", back);
        f.dodge = { kind: "roll", dir: dir > 0 ? 1 : -1, t: 0, dur: fr.total / 60, back, inv: [fr.invStart, fr.invEnd] };
        f.vx = dir * 640;
      } else if (shieldEdge && f.grounded) {
        // シールド・つかみキャンセル: 4F の後隙。シールドは押しっぱなしなら
        // 後隙明けに張られ、つかみは grabBuffer が後隙明けに拾う。
        f.punchCharging = false;
        f.punchPreChargeT = 0;
        f.punchCancelT = 4 / 60;
      } else if (dirEdge && dir !== 0 && f.grounded) {
        // 横スティックだけ = ロールキャンセル (本家)。ため量は保持。
        f.punchCharging = false;
        f.punchPreChargeT = 0;
        const back = dir !== f.facing;
        const fr = dodgeFramesFor(f, state, "roll", back);
        f.dodge = { kind: "roll", dir: dir > 0 ? 1 : -1, t: 0, dur: fr.total / 60, back, inv: [fr.invStart, fr.invEnd] };
        f.vx = dir * 640;
      } else if (f.specialBuffer > 0) {
        // B 再押しで発射 (ため量はそのまま)。リリースでは発射しない。
        // 必殺バッファ (P1) で拾うため、硬直明けの再押しも発射できる。
        f.specialBuffer = 0;
        f.holdUsedSpecial = true;
        f.punchCharging = false;
        f.punchPreChargeT = 0;
        f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "chargePunch", charge: f.punchCharge, grounded: f.grounded };
        f.punchCharge = 0;
      } else if (f.punchPreChargeT > 0) {
        // ため前ラグ (7F) の間はため量が増えない。
        f.punchPreChargeT = Math.max(0, f.punchPreChargeT - STEP);
      } else {
        f.punchCharge = Math.min(1, f.punchCharge + STEP / (110 / 60));
        // 浮動小数点の累積誤差で 1.0 ちょうどにならない (220 tick 後に 0.9999999999999958) と
        // armorFor / attackDefOf の `>= 1` が永遠に真にならないので、誤差範囲で 1 に丸める。
        if (f.punchCharge > 1 - 1e-9) f.punchCharge = 1;
      }
    }

    // ---- カービィのハンマーフリップのため (K-33。本家: B 長押しでため、離すと振る。
    // フルチャージ 135F (UFD「Reaches full charge on frame 135」)。ため中は移動・
    // ジャンプ可 (本家。DK のためパンチと違い canActBase・moveScale を止めない)。
    // ため量は保持できない (離すと発射)。フルチャージでハンマーが発火し、振りは
    // 上向きになる。反動ダメージは C-0506-NEW2 で実装 (フルチャージ保持で 26F
    // ごとに 1.2% 自傷)。無敵 F2-10・SA F11-17 は実装済み。)
    if (f.charId === "kirby" && f.hammerCharging) {
      if (f.attack != null || f.shielding || f.dodge != null || f.grabStartup > 0) {
        // 他の行動が始まったらためを解く (ため量は消える)。
        f.hammerCharging = false;
        f.hammerCharge = 0;
        f.hammerRecoilT = 0;
      } else if (!input.special) {
        // 離すと発射する。ため量を charge として攻撃に渡す (attackDefOf で解決)。
        f.hammerCharging = false;
        f.attack = { kind: "sideB", t: 0, hits: false, behavior: "hammer", charge: f.hammerCharge, grounded: f.grounded };
        f.hammerCharge = 0;
        f.hammerRecoilT = 0;
        f.fastFall = false;
      } else {
        f.hammerCharge = Math.min(1, f.hammerCharge + STEP / (135 / 60));
        // 浮動小数点の累積誤差で 1.0 ちょうどにならないと `>= 1` が永遠に
        // 真にならないので、誤差範囲で 1 に丸める (DK のためパンチと同じ)。
        if (f.hammerCharge > 1 - 1e-9) f.hammerCharge = 1;
        // フルチャージ保持中の反動ダメージ (C-0506-NEW2。本家: フルチャージ
        // 到達後に保持し続けると 26F ごとに 1.2% の自傷。100% まで。100% 以上
        // では受けない。ふっとび・ヒットストゥンはない。フレアブレードの自傷
        // と同型でダメージだけ加算する)。
        if (f.hammerCharge >= 1) {
          f.hammerRecoilT += 1;
          if (f.hammerRecoilT >= 52) { // 26F = 52ティック (STEP = 1/120)
            f.hammerRecoilT = 0;
            if (f.damage < 100) f.damage = Math.min(999, f.damage + 1.2);
          }
        } else {
          f.hammerRecoilT = 0;
        }
      }
    }

    // ---- ピカチュウのロケットずつきのため (P-13) ----
    // 本家: B 長押しでため (最大 80F。SmashWiki「Pikachu (SSBU)/Side special」)、離すと突進する。
    // ため中は移動不可 (canActBase / moveScale で制御)。シールド・つかみ・ジャンプ・
    // 方向転換ではためをキャンセルし、ためは消失する (リンク弓型。サムスの保持型ではない。要確認)。
    // ため前ラグなし (出典なしのため 0F。UFD でため前ラグが確認されれば DK 型の preChargeT を追加)。
    if (f.charId === "pikachu" && f.skullCharging) {
      const dirChanged = (input.left && !f.prevLeft) || (input.right && !f.prevRight) || (input.up && !f.prevUp) || (input.down && !f.prevDown);
      f.skullCharge = Math.min(1, f.skullCharge + STEP / (SKULL_CHARGE_FRAMES / 60));
      if (!input.special) {
        // 離すと発射する。ため量を charge として攻撃に渡す (attackDefOf で解決)。
        f.skullCharging = false;
        f.attack = { kind: "sideB", t: 0, hits: false, behavior: "dashHit", charge: f.skullCharge, grounded: f.grounded };
        f.skullCharge = 0;
        f.fastFall = false;
      } else if (input.shield || input.grab || input.jump || dirChanged) {
        // キャンセル (リンク弓のためブロック :8996-9010 の条件と同一とする。
        // 方向転換の検出方法は同ブロックの実装に合わせること)。ためは消失する。
        f.skullCharging = false;
        f.skullCharge = 0;
      }
    }

    // ---- サムスのチャージショットのため (NEW_CHARS N10) ----
    // B 長押しでため続け、離すと発射する。シールド・つかみ・ジャンプ・方向の
    // 入力でキャンセルでき、ため量は保持される。再度 B で途中から再開できる。
    // フルチャージは 125F (約 2.08 秒)。ため中は移動できない。
    // ため状態に入るまで 13F の前ラグがある (C-SA8。本家: 13F かかる)。
    if (f.charId === "samus" && f.samusCharging) {
      const cancel =
        (input.shield && !f.prevShield) || (input.grab && !f.prevGrab) || (input.jump && !f.prevJump) ||
        (input.left && !f.prevLeft) || (input.right && !f.prevRight) ||
        (input.up && !f.prevUp) || (input.down && !f.prevDown);
      if (cancel) {
        f.samusCharging = false;
        f.samusPreChargeT = 0;
      } else if (input.special) {
        // ため前ラグ中はため量が増えない (DK のためパンチと同型)。
        if (f.samusPreChargeT <= 0) {
          f.samusCharge = Math.min(1, f.samusCharge + STEP / (125 / 60));
        }
      } else {
        f.samusCharging = false;
        f.samusPreChargeT = 0;
        f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "chargeShot", grounded: f.grounded };
      }
    }

    // ---- リンクの弓矢のため (C-L3。本家: F15-16 からため開始、フルチャージ 36F。
    // B 長押しでため続け、離すと発射する。サムスのチャージショットと同型だが、
    // キャンセル (シールド・つかみ・ジャンプ・方向) でため量は消える (本家通り)。
    // ため中は移動できない。ため量は attack.charge に渡す (発生・総F・ダメージ・速度)。
    if (f.charId === "link" && f.linkBowCharging) {
      const cancel =
        (input.shield && !f.prevShield) || (input.grab && !f.prevGrab) || (input.jump && !f.prevJump) ||
        (input.left && !f.prevLeft) || (input.right && !f.prevRight) ||
        (input.up && !f.prevUp) || (input.down && !f.prevDown);
      if (cancel) {
        f.linkBowCharging = false;
        f.linkBowPreChargeT = 0;
        f.linkBowCharge = 0;
      } else if (input.special) {
        // ため前ラグ中はため量が増えない (サムスのチャージショットと同型)。
        if (f.linkBowPreChargeT <= 0) {
          f.linkBowCharge = Math.min(1, f.linkBowCharge + STEP / (36 / 60));
          if (f.linkBowCharge > 1 - 1e-9) f.linkBowCharge = 1;
        }
      } else {
        f.linkBowCharging = false;
        f.linkBowPreChargeT = 0;
        f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "arrow", charge: f.linkBowCharge, grounded: f.grounded };
        f.linkBowCharge = 0;
      }
    }

    // ---- マリオの F.L.U.D.D. のため (C-MA1) ----
    // B 長押しでため続け、離すと発射する。キャンセルでため量は保持される。
    // フルチャージは 100F。ため中は移動できない (サムスのチャージショットと同型)。
    if (f.charId === "mario" && f.fluddCharging) {
      const cancel =
        (input.shield && !f.prevShield) || (input.grab && !f.prevGrab) || (input.jump && !f.prevJump) ||
        (input.left && !f.prevLeft) || (input.right && !f.prevRight) ||
        (input.up && !f.prevUp) || (input.down && !f.prevDown);
      if (cancel) {
        f.fluddCharging = false;
        f.fluddPreChargeT = 0;
      } else if (input.special) {
        // ため前ラグ中はため量が増えない (サムスのチャージショットと同型)。
        // 前ラグの減算はタイマー欄 (上の f.fluddPreChargeT) で行う。
        if (f.fluddPreChargeT <= 0) {
          f.fluddCharge = Math.min(1, f.fluddCharge + STEP / (100 / 60));
        }
      } else {
        f.fluddCharging = false;
        f.fluddPreChargeT = 0;
        f.attack = { kind: "downB", t: 0, hits: false, behavior: "fludd", grounded: f.grounded, charge: f.fluddCharge };
        f.fluddCharge = 0;
      }
    }

    // ---- マルスのシールドブレイカーのため (NEW_CHARS N9) ----
    // B 長押しでため続け、離すと発射する。キャンセルでため量は保持される。
    // フルチャージは 60F。ため中は移動できない。
    // 角度変更 (C-M11): 上/下入力はためキャンセルではなく角度変更になる
    // (本家: 上/下に角度変更可)。空中でためると空中運動量を失い、
    // リリース時に前方へ運動量が付く (未ため 0.5・フル 2.0 単位/F)。
    if (f.charId === "marth" && f.shieldBreakerCharging) {
      const cancel =
        (input.shield && !f.prevShield) || (input.grab && !f.prevGrab) || (input.jump && !f.prevJump) ||
        (input.left && !f.prevLeft) || (input.right && !f.prevRight);
      // 上/下は角度変更 (ためは続く)。上 = 1、下 = -1。
      if (input.up && !f.prevUp) f.shieldBreakerAngle = 1;
      if (input.down && !f.prevDown) f.shieldBreakerAngle = -1;
      // 空中ためは運動量を失う (本家と同じ)。
      if (!f.grounded) f.vx = approach(f.vx, 0, 1500 * STEP);
      if (cancel) {
        f.shieldBreakerCharging = false;
      } else if (input.special) {
        f.shieldBreakerCharge = Math.min(1, f.shieldBreakerCharge + STEP / (60 / 60));
        // 浮動小数点の累積誤差で 1.0 ちょうどにならない (120 tick 後に
        // 0.9999999999999989) と `>= 1` が永遠に真にならないので、誤差範囲で
        // 1 に丸める (DK のためパンチと同じ 1 行スナップ。P1)。
        if (f.shieldBreakerCharge > 1 - 1e-9) f.shieldBreakerCharge = 1;
      } else {
        f.shieldBreakerCharging = false;
        // 空中リリースは前方へ運動量が付く (本家: 未ため 0.5・フル 2.0 単位/F
        // ≒ 175〜700px/s)。地上リリースは運動量なし。
        if (!f.grounded) f.vx = f.facing * (175 + 525 * f.shieldBreakerCharge);
        f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "shieldBreaker", grounded: f.grounded };
      }
    }

    // ---- セフィロスのフレアのため (本家): B 長押しでため続け、離すと発射する。
    // ためは蓄積しない (キャンセル・発射で 0 に戻る)。フルチャージは約 103F。
    // ため F20 以降でジャンプ/シールド/つかみによるキャンセル可。
    // キャンセル時はジャンプ・シールドの入力バッファ (0.15 秒) が生きるため、
    // 翌ティックにジャンプ・シールド (地上 + 方向なら回避) が出る。
    if (f.charId === "sephiroth" && f.flareCharging) {
      const cancel =
        (f.flareChargeF >= 20) && ((input.shield && !f.prevShield) || (input.grab && !f.prevGrab) || (input.jump && !f.prevJump));
      if (cancel) {
        f.flareCharging = false;
        f.flareChargeF = 0;
      } else if (input.special) {
        f.flareChargeF = Math.min(103, f.flareChargeF + STEP * 60);
      } else {
        f.flareCharging = false;
        const stage = f.flareChargeF >= 103 ? 2 : f.flareChargeF >= 31 ? 1 : 0;
        f.flareChargeF = 0;
        f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "flare", grounded: f.grounded, charge: stage };
      }
    }

    // ---- セフィロスのシャドウフレアのため (本家): B 長押しでため続け、離すと発射する。
    // ためは蓄積しない。フルチャージは約 34F。キャンセルはフレアと同型。
    if (f.charId === "sephiroth" && f.shadowFlareCharging) {
      const cancel =
        (input.shield && !f.prevShield) || (input.grab && !f.prevGrab) || (input.jump && !f.prevJump);
      if (cancel) {
        f.shadowFlareCharging = false;
        f.shadowFlareChargeF = 0;
      } else if (input.special) {
        f.shadowFlareChargeF = Math.min(34, f.shadowFlareChargeF + STEP * 60);
      } else {
        f.shadowFlareCharging = false;
        const cF = f.shadowFlareChargeF;
        f.shadowFlareChargeF = 0;
        f.attack = { kind: "sideB", t: 0, hits: false, behavior: "shadowFlare", grounded: f.grounded, charge: cF };
      }
    }

    // ---- R.O.B. のジャイロのため (本家): 下Bでチャージ開始 (6Fでチャージ状態へ)。
    // もう一度下Bか攻撃ボタンで発射。シールド・つかみ・ジャンプ・方向で中断して温存。
    // フルチャージ (92F) で自動キャンセル (ため量は保持)。
    if (f.charId === "rob" && f.gyroCharging) {
      const cancel =
        (input.shield && !f.prevShield) || (input.grab && !f.prevGrab) || (input.jump && !f.prevJump) ||
        (input.left && !f.prevLeft) || (input.right && !f.prevRight) ||
        (input.up && !f.prevUp) || (input.down && !f.prevDown);
      const firePress = (input.special && !f.prevSpecial) || (input.attack && !f.prevAttack);
      if (cancel) {
        f.gyroCharging = false;
        f.gyroPreChargeT = 0;
      } else if (firePress) {
        f.gyroCharging = false;
        f.gyroPreChargeT = 0;
        const c = Math.min(1, f.gyroChargeF / 92);
        f.gyroChargeF = 0;
        f.attack = { kind: "downB", t: 0, hits: false, behavior: "gyro", grounded: f.grounded, charge: c };
      } else if (f.gyroPreChargeT > 0) {
        f.gyroPreChargeT = Math.max(0, f.gyroPreChargeT - STEP);
      } else if (input.special) {
        f.gyroChargeF = Math.min(92, f.gyroChargeF + STEP * 60);
        if (f.gyroChargeF >= 92) {
          f.gyroCharging = false;
          f.gyroPreChargeT = 0;
        }
      }
    }

    // ---- リトル・マック KOゲージ (本家 Power Meter): NB で B を押した瞬間に空になる。
    // ヒットストゥン中など行動不能時に B を連打しても減る。行動可能なときは
    // 開始分岐側で KOアッパーカット発動と同時に空にするため、ここでは行動不能時のみ処理する。
    // (行動可能時にここで空にすると specialDefOf の置き換えが消えて通常ラッシュになるため、
    //  開始分岐が走る条件 — attack なし・ヒットストゥンなし等 — では処理しない。)
    if (f.charId === "littlemac" && f.koGauge >= 100 && input.special && !f.prevSpecial &&
        !input.up && !input.down && !input.left && !input.right &&
        !f.attack && (f.hitstun > 0 || f.tumble || f.downed > 0 || f.crumple > 0 || f.grabbedBy != null)) {
      f.koGauge = 0;
      f.koGaugeMaxT = 0;
    }

    // ---- クロムのフレアブレードのため (本家 SmashWiki「Chrom (SSBU)/Neutral special」):
    // B 長押しでため続け、離すと発射する。ためはキャンセル不可
    // (SmashWiki「Charge」表: Shield-cancellable? No)。11F の前ラグの後に
    // チャージが始まり、240F でフルチャージ・自動発射。ため中は向きを変えられる
    // (19F かけて振り向き、連続ターンは 5F 間隔)。ため量は発射で 0 に戻る
    // (シールドブレイカーと違い蓄積しない)。
    if (f.charId === "chrom" && f.chromFlareCharging) {
      if (f.chromFlarePreChargeT > 0) {
        f.chromFlarePreChargeT = Math.max(0, f.chromFlarePreChargeT - STEP);
      } else if (input.special) {
        f.chromFlareChargeF = Math.min(240, f.chromFlareChargeF + STEP * 60);
        // ため中の向き変更 (本家): 逆方向を押し続けると 19F かけて振り向く。
        // 振り向き中もチャージは続く。次の振り向きまで 5F の間隔が必要。
        if (f.chromFlareTurnT > 0) {
          f.chromFlareTurnT -= STEP * 60;
          if (f.chromFlareTurnT <= 0) {
            f.chromFlareTurnT = 0;
            f.facing = (f.facing * -1) as 1 | -1;
            f.chromFlareTurnCd = 5;
          }
        } else if (f.chromFlareTurnCd > 0) {
          f.chromFlareTurnCd -= STEP * 60;
        } else if ((input.left && f.facing === 1) || (input.right && f.facing === -1)) {
          f.chromFlareTurnT = 19;
        }
        if (f.chromFlareChargeF >= 240) {
          // フルチャージで自動発射 (本家: Automatically activates at full charge)。
          f.chromFlareCharging = false;
          f.chromFlarePreChargeT = 0;
          f.chromFlareTurnT = 0;
          f.chromFlareTurnCd = 0;
          f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "flareBlade", grounded: f.grounded, charge: 240 };
          f.chromFlareChargeF = 0;
        }
      } else {
        // B を離したら発射する (ため量をスナップショットして 0 に戻す)。
        f.chromFlareCharging = false;
        f.chromFlarePreChargeT = 0;
        f.chromFlareTurnT = 0;
        f.chromFlareTurnCd = 0;
        const cF = f.chromFlareChargeF;
        f.chromFlareChargeF = 0;
        f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "flareBlade", grounded: f.grounded, charge: cF };
      }
    }

    // ---- リトル・マックのストレートラッシュのため (本家):
    // B 長押しでため続け、離すと発射する。ためは保持不可 (毎回 0 から)。
    // 最小ため 32F (32F 未満で離すと、32F までため続けてから発射する)。
    // 119F でフルチャージ・自動発射 (発射 F4 を含め F123)。ため中は向きを変えられる
    // (反転は即時。19F かけて振り向く本家とは近似が違うため TODO)。
    // シールドでためをキャンセルできる (本家)。
    if (f.charId === "littlemac" && f.macLungeCharging) {
      if (input.shield) {
        // シールドキャンセル (本家): ためを失って行動可能に戻る。
        f.macLungeCharging = false;
        f.macLungeChargeF = 0;
        f.macLungeFireAtMin = false;
      } else if (f.macLungeFireAtMin) {
        // 早期離し: 32F までため続けてから発射する (最小ため 32F)。
        f.macLungeChargeF = Math.min(119, f.macLungeChargeF + STEP * 60);
        if (f.macLungeChargeF >= 32) {
          f.macLungeCharging = false;
          f.macLungeChargeF = 0;
          f.macLungeFireAtMin = false;
          f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "straightLunge", grounded: f.grounded, charge: 0 };
          f.fastFall = false;
        }
      } else if (input.special) {
        f.macLungeChargeF = Math.min(119, f.macLungeChargeF + STEP * 60);
        // ため中の向き変更 (本家: 反転可)。即時反転で近似する (TODO: 本家は 19F かけて振り向く)。
        if ((input.left && f.facing === 1) || (input.right && f.facing === -1)) {
          f.facing = (f.facing * -1) as 1 | -1;
        }
        if (f.macLungeChargeF >= 119) {
          // フルチャージで自動発射 (本家: F123 で自動発動)。
          f.macLungeCharging = false;
          f.macLungeChargeF = 0;
          f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "straightLunge", grounded: f.grounded, charge: 1 };
          f.fastFall = false;
        }
      } else {
        // B を離したら発射する (ため量をスナップショットして 0 に戻す)。
        // 32F 未満の離しは最小ためまで待つ (macLungeFireAtMin)。
        if (f.macLungeChargeF < 32) {
          f.macLungeFireAtMin = true;
        } else {
          const c = Math.min(1, (f.macLungeChargeF - 32) / 87);
          f.macLungeCharging = false;
          f.macLungeChargeF = 0;
          f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "straightLunge", grounded: f.grounded, charge: c };
          f.fastFall = false;
        }
      }
    }

    // ---- R.O.B. のロボビーム自動チャージ (本家): 未使用で放置すると 160F で
    // ロボビーム、860F でスーパーロボビームに強化。発射でリセット。
    if (f.charId === "rob" && f.stocks > 0 && f.respawn <= 0) {
      f.robBeamT = Math.min(900 / 60, f.robBeamT + STEP);
    }
    // ---- R.O.B. のロボバーナー燃料の地上回復 (本家): 地上で約 90F (1.5秒) で全回復。
    if (f.charId === "rob" && f.grounded && f.respawn <= 0) {
      f.robFuel = Math.min(1, f.robFuel + STEP / 1.5);
    }
    // ---- リトル・マック KOゲージの猶予タイマー (本家): MAX から 240F を数える。
    // 240F を過ぎてからタンブルさせられるとゲージ消失 (applyHit 側で判定)。
    if (f.charId === "littlemac" && f.koGauge >= 100) {
      f.koGaugeMaxT += STEP * 60;
    }

    // ---- スマッシュのため ----
    if (f.smashCharge) {
      const sc = f.smashCharge;
      sc.t += STEP;
      f.vx = approach(f.vx, 0, GROUND_FRICTION * STEP);
      const released = !input.attack;
      const cancel = input.shield && !f.prevShield;
      if (cancel) {
        f.smashCharge = null;
      } else if (released) {
        // 離したらため量に応じたスマッシュ (ため量 0 でもスマッシュ。本家の通り)。
        // 旧「0.12 秒未満はチルト」は廃止 (FEEL_COMPLAINTS §4)。
        // スマッシュの角度 (NEW4): 解放時の上下入力を記録する (リトル・マック横スマの下角度用)。
        f.attack = { kind: sc.kind, t: 0, hits: false, charge: Math.min(1, sc.t), smashAngle: input.up ? 1 : input.down ? -1 : 0 };
        f.smashCharge = null;
      } else if (sc.t >= 3.0) {
        // S-SM2: フルチャージ後はさらに 120F (2 秒) 保持でき、合計 180F (3 秒) で
        // 自動発動する (本家 SmashWiki「Smash attack」: 60F ため + 2 秒保持。
        // 威力は 60F 以降上がらない。180F 経過後の自動発動は SmashWiki に明記がないが、
        // 保持上限がある以上その後の挙動は自動発動が標準 (無限保持・キャンセルの根拠なし))。
        f.attack = { kind: sc.kind, t: 0, hits: false, charge: 1, smashAngle: input.up ? 1 : input.down ? -1 : 0 };
        f.smashCharge = null;
      }
    }

    // ---- 持ちアイテムの落とし (S-ITEM-NEW2。本家 SmashWiki「Item throw」:
    // つかみボタンだけ押すと持っているアイテムを落とす。空中は Z ドロップ、
    // 地上もドロップ。後隙なし。つかみは出ない。王冠・ジャイロ・爆弾の 3 系統。
    // 旧: 爆弾の空中 Z ドロップだけが後段にあったため、ここに 3 系統統一で移した)。
    if ((f.heldCrownOf != null || f.heldGyroOf != null || f.heldBombOf != null) &&
      (f.grabBuffer > 0 || (f.attackBuffer > 0 && f.shielding)) &&
      !attacking && !f.dodge && f.hitstun <= 0 && !f.smashCharge) {
      f.grabBuffer = 0;
      f.attackBuffer = 0;
      f.holdUsedGrab = true;
      if (f.heldCrownOf != null) dropHeldCrown(state, f);
      else if (f.heldGyroOf != null) dropHeldGyro(state, f);
      else dropHeldBomb(state, f);
    }

    // ---- つかみ開始 (つかみボタン or シールド中に攻撃) ----
    // シールドつかみは 10F (本家: シールド解除 4F + 発生 6F。C-M14)。10F 後に判定し、相手が離れていれば空振りになる。
    const grabEdge = f.grabBuffer > 0 || (f.attackBuffer > 0 && f.shielding);
    // 地獄門はしゃがみダッシュ中でも出せる (196Z3 追加2)。323 の入力自体が
    // 風神ステップ (crouchDashT) を出すため、canActBase (crouchDashT <= 0 を含む)
    // だけだと 323+つかみが常に弾かれる。しゃがみダッシュ中は hitstun だけ別に確認する
    // (風神ステップは行動可能な状態からのみ出るため、他の canActBase 条件は満たされている)。
    const canActGates = canActBase || (f.crouchDashT > 0 && f.hitstun <= 0);
    // 地獄門 (本家 §14-9): ↘↓↘ + つかみでコマンドつかみが出る (通常つかみより優先)。
    // ボタン版の横必殺 (sideB) も同じワザ (二段構え)。
    if (f.charId === "kazuya" && canActGates && !busy && grabEdge && f.grounded && !attacking && !f.smashCharge && f.grabCooldown <= 0 && f.grabStartup <= 0 &&
      matchCmdPattern(f, [3, 2, 3], 0.25, state.fightTime)) {
      f.grabBuffer = 0;
      f.attackBuffer = 0;
      f.holdUsedGrab = true;
      f.holdUsedAttack = true;
      // 風神ステップをキャンセルして地獄門に入る。
      f.crouchDashT = 0;
      f.attack = { kind: "gatesOfHell", t: 0, hits: false, grounded: f.grounded };
    } else if (canActBase && !busy && grabEdge && f.grounded && !attacking && !f.smashCharge && f.grabCooldown <= 0 && f.grabStartup <= 0) {
      f.grabBuffer = 0;
      f.attackBuffer = 0;
      f.holdUsedGrab = true;
      f.holdUsedAttack = true;
      if (f.shielding) {
        // シールドつかみ (S-M10。本家: シールド解除 4F + つかみ発生)。
        // 発生はキャラ別 (GRAB_STARTUP_F)。マリオ 6+4=10F・サムス 15+4=19F・
        // ヨッシー 14+4=18F・スティーブ 13+4=17F。旧 10F 固定は誤り。
        f.grabStartup = ((GRAB_STARTUP_F[f.charId] ?? 6) + 4) / 60;
        f.grabKind = "stand";
        // tempo P1-7: つかみ発生中の前進 (立ちつかみ。発生中に計 12px 前へ)。
        f.grabStepLeft = 12;
      } else {
        // 立ちつかみはキャラ別発生 (本家 §14-1)。発生中は行動できない。
        // 発生が明けたら下の発生待ちブロックが tryGrabConnect を呼ぶ。
        // ダッシュつかみ・振り向きつかみ (本家 §14-1 / C-A4): 走行中は発生 +3F、
        // 振り向き (走行中に逆を向いてつかむ) は +4F。マルスは立ち 6F /
        // ダッシュ 9F / 振り向き 10F (UFD)。向きの反転はそのティックの
        // 入力反転でも拾う (向きが先に反転している場合があるため)。
        const runDir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        const wasRunning = f.dashing || state.fightTime <= f.runMemoryUntil;
        const pivoting = runDir !== 0 && wasRunning &&
          (runDir !== f.facing || (runDir === -1 && f.prevRight) || (runDir === 1 && f.prevLeft));
        const dashGrab = !pivoting && f.dashing;
        f.grabKind = pivoting ? "pivot" : dashGrab ? "dash" : "stand";
        if (f.grabKind === "pivot" && f.turnaroundT >= 0) {
          // S-NEW22: ターンアラウンド中のピボットつかみは、従来の方向転換
          // バーストと同じ後方への突進 (vx 反転) を得る。ターンアラウンドは
          // RAR 用に前への勢いを保つが、つかみは後方へ突進するのが本家通り
          // (C-A4)。窓中にジャンプした場合は RAR になり、ここには来ない。
          f.vx = f.facing * WALK_SPEED * (char.dashSpeed ?? 1.65);
          f.turnaroundT = -1;
          f.turnaroundDir = 0;
        }
        const ex = GRAB_EXTRA_F[f.charId];
        const extraF = f.grabKind === "pivot" ? (ex?.pivot ?? 4) : f.grabKind === "dash" ? (ex?.dash ?? 3) : 0;
        const startupF = (GRAB_STARTUP_F[f.charId] ?? 0) + extraF;
        if (startupF > 0) {
          f.grabStartup = startupF / 60;
          // tempo P1-7: つかみ発生中の前進 (立ちつかみのみ。ダッシュ/振り向きは
          // 既に移動している)。発生中に計 12px 前へ出る。
          if (f.grabKind === "stand") f.grabStepLeft = 12;
        } else if (!tryGrabConnect(f, state)) {
          // 発生 0 のキャラ (GRAB_STARTUP_F 未登録の新キャラのみ) は即判定。
          // つかみ空振りは後隙 (C-L11。リンク 34/42/37F・他は 30F)。
          const whiffF = GRAB_WHIFF_F[f.charId]?.[f.grabKind] ?? 30;
          f.grabCooldown = whiffF / 60;
          f.grabWhiff = whiffF / 60;
          // カズヤの怒り (本家 §14-9): つかみを外すと怒りの終了条件に加算する。
          if (f.charId === "kazuya" && f.rage) f.rageMissed += 1;
        }
      }
    }
    // サムスの空中つかみ (Zエア・テザー) (本家 §4 / C-A3): 空中でつかみを押すと
    // グラップルビームを出す。向いている側の崖に届けばテザーでつかまる。
    // 地面に触れずに 3 回まで (着地でリセット)。崖つかみ回数 (6 回制限) に加算。
    // 硬直 30F は grabStartup でロックし、外したら発生待ちが空振りにする。
    // Zエア (C-SA1。本家): 空中つかみは攻撃でもある (2.5% + 4.0%、総 59F)。
    // テザーと同時に Zエア攻撃 (kind "air") を出す。
    if (f.charId === "samus" && canActBase && !busy && grabEdge && !f.grounded && !attacking && !f.smashCharge && f.grabCooldown <= 0 && f.grabStartup <= 0 && !f.tether && f.tetherUsed < 3) {
      f.grabBuffer = 0;
      f.attackBuffer = 0;
      f.holdUsedGrab = true;
      f.holdUsedAttack = true;
      f.tetherUsed += 1;
      const main = mainPlatform(state);
      const edgeX = f.facing === -1 ? main.x : main.x + main.w;
      f.tether = { t: 0, tx: edgeX, ty: main.y };
      f.grabStartup = 30 / 60;
      // Zエア攻撃 (attackDefOf でサムス専用の Zエア定義に上書きされる)。
      // S-FF1: 空中攻撃のため早落としを解除する。
      f.fastFall = false;
      f.attack = { kind: "air", t: 0, hits: false, grounded: false };
    }
    // シールドつかみの発生待ち (判定は tryGrabConnect で行う)
    if (f.grabStartup > 0) {
      // tempo P1-7: 発生中の前進。1ティック 1px、計 12px まで。
      // 地上にいるときだけ (崖際で前に出て落ちないよう、空中では踏み込まない)。
      if (f.grounded && f.grabKind === "stand" && (f.grabStepLeft ?? 0) > 0) {
        const mv = Math.min(1, f.grabStepLeft ?? 0);
        f.x += f.facing * mv;
        f.grabStepLeft = (f.grabStepLeft ?? 0) - mv;
      }
      f.grabStartup -= STEP;
      if (f.grabStartup <= 0) {
        f.grabStartup = 0;
        if (f.tether) {
          // サムスのテザー (C-A3): 空中つかみは崖へのテザーで、相手は掴まない。
          // つかみ判定のアクティブ窓はなく、硬直 30F が明けたらそのまま空振り後隙。
          const whiffF = GRAB_WHIFF_F[f.charId]?.[f.grabKind] ?? 30;
          f.grabCooldown = whiffF / 60;
          f.grabWhiff = whiffF / 60;
        } else {
          // 発生が明けたらアクティブ窓を開始 (本家: 判定が 2-15F 出続ける)。
          // 初回の判定は下のアクティブ窓ブロックが同ティックで行う。
          f.grabActive = (GRAB_ACTIVE_F[f.charId] ?? 2) / 60;
        }
      }
    }
    // つかみ判定のアクティブ窓 (本家: 発生Fから持続終了Fまで毎ティック判定)。
    // 窓の間に掴めればつかみ成立。窓が切れたら空振り後隙 (GRAB_WHIFF_F)。
    if (f.grabActive > 0) {
      f.grabActive -= STEP;
      // サムスのテザー (C-A3): 空中つかみは崖へのテザーで、相手は掴まない。
      const grabbed = f.grounded && tryGrabConnect(f, state);
      if (grabbed) {
        f.grabActive = 0;
        // カズヤのバッファ投げ (K-RAGE-1b。本家 §14-9): つかみ成立時に方向入力を
        // 保持していたら、通常投げをバッファしたものとして記録する。レイジ中の
        // 投げ入力時にこのフラグが立っていれば通常投げになる。
        if (f.charId === "kazuya") f.grabBufferedThrow = !!(input.left || input.right || input.up || input.down);
      } else if (f.grabActive <= 0) {
        // つかみ空振りは後隙 (C-L11。GRAB_WHIFF_F は FAF - 発生F)。
        const whiffF = GRAB_WHIFF_F[f.charId]?.[f.grabKind] ?? 30;
        f.grabCooldown = whiffF / 60;
        f.grabWhiff = whiffF / 60;
        // カズヤの怒り (本家 §14-9): つかみを外すと怒りの終了条件に加算する。
        if (f.charId === "kazuya" && f.rage) f.rageMissed += 1;
      }
    }

    // ---- カズヤのコマンド入力ワザ (本家 §14-9) ----
    // クロウチダッシュ中の攻撃で風神拳・EWGF・龍の昇り蹴り・レイジドライブへキャンセルする。
    if (f.charId === "kazuya" && f.crouchDashT > 0 && !attacking && !f.smashCharge && !shielding) {
      // カズヤのオートターン (K-AT1): クロウチダッシュ攻撃の開始 1F 目に相手の方向を向く。
      // クロウチダッシュの 19F のあいだに相手が背後に回り込んだ場合もここで向き直す。
      {
        const foe = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0);
        if (foe) {
          const dx = (foe.x + foe.w / 2) - (f.x + f.w / 2);
          if (dx !== 0) f.facing = (dx > 0 ? 1 : -1) as 1 | -1;
        }
      }
      // スピニングデーモン→レフトフック (K-NEW-2。UFD: 623B。しゃがみダッシュ中に
      // B を押すと出る。1段目 7.0% F10-11・2段目 14.5% F34-35・総 66F)。
      // スピニングデーモン→レフトフック (K-NEW-2。UFD: 623B。しゃがみダッシュ中に
      // B を押すと出る。1段目 7.0% F10-11・2段目 14.5% F34-35・総 66F)。
      // 怒り中は B の長押し判定のため即発火せず、押下時刻を記録して下の
      // 解決ブロックに任せる (K-RAGE-2。本家: 5F 未満のタップはスピニングデーモン、
      // 5F 以上の長押しはレイジドライブ)。非怒り中は従来通り即発火する。
      if (f.specialBuffer > 0) {
        f.specialBuffer = 0;
        f.holdUsedSpecial = true;
        if (f.rage) {
          f.cmdSpecialHoldAt = state.fightTime;
        } else {
          f.attack = { kind: "spinningDemon", t: 0, hits: false, grounded: f.grounded };
          f.crouchDashT = 0;
          f.cmdHoldAt = -1;
        }
      } else if (f.attackBuffer > 0 && f.cmdHoldAt < 0) {
        // C-KAZ6: 怒り中でも A のタップは風神拳／最風のまま (本家 SmashWiki Crouch
        // Dash: "If Rage is active, then holding the button allows Kazuya to use
        // his Rage Drive")。旧は怒り中に A を押すと即レイジドライブになり、
        // 100% 以上では最風・風神拳が一切出せなかった (コマンドが使えない原因)。
        // A を押した: EWGF かどうかを判定する。本家は ↘ の 2F 前・同時・2F 後の
        // 5F 窓 (Dragdown「2F 以内」。SmashWiki は 3F 窓と書くが Dragdown の
        // 「2F 以内」を採用。キーボードでは ±1F = 3F 窓は厳しすぎた。196Z3 追加2)。
        // 攻撃ボタンを押した時刻と ↘ の入力時刻の差で判定する。
        f.attackBuffer = 0;
        f.holdUsedAttack = true;
        const three = f.cmdHistory.filter((h) => h.code !== 5).slice(-1)[0];
        const justFrame = three && three.code === 3 && f.attackEdgeAt >= 0 && Math.abs(f.attackEdgeAt - three.t) <= 2 / 60 + 1e-9;
        if (justFrame) {
          f.attack = { kind: "ewgf", t: 0, hits: false, grounded: f.grounded };
          f.crouchDashT = 0;
        } else {
          // タメ判定を開始する (A を離したら風神拳、5F 持ち続けたら龍の昇り蹴り)。
          f.cmdHoldAt = state.fightTime;
        }
      }
    }
    // タメ判定の解決: A を離したら風神拳、6F 持ち続けたら龍の昇り蹴り
    // (怒り中はレイジドライブ)。クロウチダッシュが終わる前に決まらなければ、
    // その時点の A の状態で決める。ホールド判定は本家 6F (DrakRoar hold_frame)。
    // 旧 5F はタップのつもりが龍の昇り蹴り／レイジドライブになりやすかった。
    if (f.charId === "kazuya" && f.cmdHoldAt >= 0 && !attacking) {
      if (!input.attack) {
        f.attack = { kind: "wgf", t: 0, hits: false, grounded: f.grounded };
        f.crouchDashT = 0;
        f.cmdHoldAt = -1;
      } else if (state.fightTime - f.cmdHoldAt >= 6 / 60 || f.crouchDashT <= 0) {
        // C-KAZ6: 怒り中のホールドはレイジドライブ (本家)。非怒りは龍の昇り蹴り。
        f.attack = { kind: f.rage ? "rageDrive" : "dragonUppercut", t: 0, hits: false, command: f.rage ? true : undefined, grounded: f.grounded };
        f.crouchDashT = 0;
        f.cmdHoldAt = -1;
      }
    }
    // B長押し判定の解決 (K-RAGE-2。本家 §14-9 / UFD): 怒り中にクロウチダッシュから
    // B を 6F 未満で離したらスピニングデーモン、6F 持ち続けたらレイジドライブ
    // (コマンド入力版。発生 10F / 総 54F)。クロウチダッシュが終わる前に決まらなければ
    // 経過時間で決める (6F 以上ならレイジドライブ、未満ならスピニングデーモン)。
    // ヒットストゥン中は解決せず、ホールドを破棄する (A のタメ判定と違い、被弾中の
    // 誤発火を防ぐためのガード)。
    if (f.charId === "kazuya" && f.cmdSpecialHoldAt >= 0 && !attacking) {
      if (f.hitstun > 0) {
        f.cmdSpecialHoldAt = -1;
      } else if (!input.special) {
        f.attack = { kind: "spinningDemon", t: 0, hits: false, grounded: f.grounded };
        f.crouchDashT = 0;
        f.cmdSpecialHoldAt = -1;
      } else if (state.fightTime - f.cmdSpecialHoldAt >= 6 / 60) {
        f.attack = { kind: "rageDrive", t: 0, hits: false, command: true, grounded: f.grounded };
        f.crouchDashT = 0;
        f.cmdSpecialHoldAt = -1;
      } else if (f.crouchDashT <= 0) {
        f.attack = { kind: "spinningDemon", t: 0, hits: false, grounded: f.grounded };
        f.cmdSpecialHoldAt = -1;
      }
    }

    // ---- 拾った王冠を投げる (S-ITEM-NEW2/NEW4。本家: 投げアイテム。攻撃を
    // 押すと投げる。地上でも空中でも投げられる。方向入力で前・後・上・下に
    // 投げ分け、はじき入力はスマッシュ投げ (強さアップ+フラッシュ)、
    // ダッシュ中はダッシュ投げ) ----
    // S-SP1: 投げアイテムも攻撃のため、その場回避の攻撃用FAFから出せる。
    if (f.heldCrownOf != null && canAct && !busyAttack && f.attackBuffer > 0 && !attacking && !shielding && !f.smashCharge) {
      f.attackBuffer = 0;
      f.holdUsedAttack = true;
      const tvCrown = itemThrowVector(f, input, state.fightTime, 660, 0);
      if (tvCrown.smash) { f.flashing = Math.max(f.flashing, 0.15); f.flickDir = null; f.flickReadyUntil = -1; }
      throwHeldCrown(state, f, tvCrown);
    }

    // ---- 拾ったジャイロを投げる (S-ITEM-NEW2。本家: 投げアイテム。攻撃を押すと
    // 投げる。地上でも空中でも投げられる。方向・スマッシュ・ダッシュ投げは王冠と同型) ----
    if (f.heldGyroOf != null && canAct && !busyAttack && f.attackBuffer > 0 && !attacking && !shielding && !f.smashCharge) {
      f.attackBuffer = 0;
      f.holdUsedAttack = true;
      const tvGyro = itemThrowVector(f, input, state.fightTime, 900, -100);
      if (tvGyro.smash) { f.flashing = Math.max(f.flashing, 0.15); f.flickDir = null; f.flickReadyUntil = -1; }
      throwHeldGyro(state, f, tvGyro);
    }

    // ---- 拾った爆弾を投げる (S-ITEM-NEW2 / L-NEW-2。本家: 投げアイテム。攻撃を
    // 押すと投げる。地上でも空中でも投げられる。方向・スマッシュ・ダッシュ投げは王冠と同型) ----
    if (f.heldBombOf != null && canAct && !busyAttack && f.attackBuffer > 0 && !attacking && !shielding && !f.smashCharge) {
      f.attackBuffer = 0;
      f.holdUsedAttack = true;
      const tvBomb = itemThrowVector(f, input, state.fightTime, 420, -260);
      if (tvBomb.smash) { f.flashing = Math.max(f.flashing, 0.15); f.flickDir = null; f.flickReadyUntil = -1; }
      throwHeldBomb(state, f, tvBomb);
    }

    // ---- 通常攻撃の開始 ----
    // タンブル中の空中攻撃 (本家 §1): タンブル開始 45F 後から、ヒットストゥン中でも
    // 空中攻撃が出せる (ヒットストゥンキャンセル)。出したら硬直とタンブルが消える。
    // 旧 25F は本家より早すぎたため 45F に修正 (2026-11-18)。
    // S-D1b: 空中攻撃キャンセルも速度条件あり (本家 §9)。45F 以降かつ現在の
    // ふっとばし速度が 2 単位 (≒645px/s) 未満のときのみ可。換算は近似。
    const tumbleAerialCancel = f.tumble && f.tumbleT >= 45 / 60 && !f.grounded && launchSpeedNow(f) < 645;
    // ---- はじき入力 (スマッシュ入力。本家: 方向をはじく＋攻撃) ----
    // 方向キーを押してから離すまでの時間が窓以内 (横 6F・縦 4F、感度「中」。
    // SMASH_ALL part-rules §2.1-2.2) なら、その直後の攻撃はスマッシュために
    // 入る。窓を超えた遅いはじきはチルトになる。方向を押したまま (離さずに)
    // 攻撃しても、押下エッジから窓以内ならスマッシュになる (196Z3 7-1。
    // 旧「方向＋攻撃の同時押しは常にチルト」は本家と逆だったため廃止)。
    // キーボードはスティックの倒し込み速度を測れないため、押下→離脱の時間を
    // 「はじき」とみなす。
    // 期限切れのはじきはここで消す (攻撃側で期限を見れば十分だが、状態の
    // 残りカスを残さない)。
    if (f.flickDir !== null && state.fightTime > f.flickReadyUntil) {
      f.flickDir = null;
      f.flickReadyUntil = -1;
    }
    // tempo P1-6: 必殺ワザの方向ラッチも期限切れで消す (上と同じ)。
    if (f.specialFlickDir !== null && state.fightTime > f.specialFlickUntil) {
      f.specialFlickDir = null;
      f.specialFlickUntil = -1;
    }
    {
      // S-CTL1: スティック感度 (低 0.5 / 中 1 / 高 1.5)。本家 (SmashWiki
      // 「Control stick」) は感度による加算: 横スマ 5/6/7F、上・下スマ 3/4/5F、
      // はじき横必殺 7/8/9F。旧式の倍率 (低 3F/高 9F) は本家と違うため加算式にする。
      // C-CTL-NEW1: (sens - 1) * 2 の加算で低 -1F / 中 ±0 / 高 +1F。
      const sens = state.stickSensitivity ?? 1;
      const FLICK_WINDOW_SIDE = (6 + (sens - 1) * 2) / 60; // 低 5F・中 6F・高 7F
      const FLICK_WINDOW_VERT = (4 + (sens - 1) * 2) / 60; // 低 3F・中 4F・高 5F
      const SPECIAL_FLICK_WINDOW = (8 + (sens - 1) * 2) / 60; // 低 7F・中 8F・高 9F
      const flickDirNow = input.down ? "down" : input.up ? "up" : input.left || input.right ? "side" : null;
      const dirEdge = (input.right && !f.prevRight) || (input.left && !f.prevLeft) || (input.up && !f.prevUp) || (input.down && !f.prevDown);
      const dirRelease = (!input.right && f.prevRight) || (!input.left && f.prevLeft) || (!input.up && f.prevUp) || (!input.down && f.prevDown);
      // S-NEW17: 離脱を押下より先に処理する。押下 (新方向) が flickPressAt を
      // 上書きしてから離脱 (旧方向) を判定すると、折り返し (右離し+左押し同時)
      // で旧方向の押下時刻が新しい時刻にすり替わり、窓判定が誤って通って
      // 偽のフリックが立ち、ピボット分岐を hasFlickSmash が塞いでいた。
      // 注意: flickWasRunning は押下時に走行記憶で決める (離脱時に OR しない)。
      // 立ちはじき (§35) は押下が静止からのためスマッシュが正しく、保持中に
      // ダッシュが始まっても離脱時の走行で上書きしてはならない。本当の
      // ダッシュ中のはじき (走行中の再押し) は押下時の走行記憶で true になる。
      if (dirRelease && f.flickPressDir !== null) {
        const window = f.flickPressDir === "side" ? FLICK_WINDOW_SIDE : FLICK_WINDOW_VERT;
        if (state.fightTime - f.flickPressAt <= window) {
          f.flickDir = f.flickPressDir;
          f.flickReadyUntil = state.fightTime + window;
          // tempo P1-6: 必殺ワザ用の方向ラッチも立てる (C-CTL-NEW1: 本家は
          // 感度で 7/8/9F。旧 10F 固定は本家より 1F 長い。スマッシュ窓とは別枠)。
          f.specialFlickDir = f.flickPressDir;
          f.specialFlickUntil = state.fightTime + SPECIAL_FLICK_WINDOW;
          // S-CTL1: タップジャンプは上はじきの完了で発動する (上記参照)。
          // 攻撃・必殺を押している離脱は上強・上必殺を優先してジャンプにしない。
          if (f.flickPressDir === "up" && state.tapJump !== false && !input.attack && !input.special) { f.jumpBuffer = 0.15; f.jumpFromTap = true; }
        }
        f.flickPressAt = -1;
        f.flickPressDir = null;
      }
      if (dirEdge && flickDirNow !== null) {
        // 押下開始: 走行中だったかを記憶する (走行記憶は 0.15 秒)。
        f.flickPressAt = state.fightTime;
        f.flickPressDir = flickDirNow;
        f.flickWasRunning = state.fightTime <= f.runMemoryUntil;
      }
    }
    // S-SP1: その場回避の攻撃用FAF からは攻撃が出せる (busyAttack)。
    if ((canAct || tumbleAerialCancel) && !busyAttack && f.attackBuffer > 0 && f.attackCooldown <= 0 && !attacking && !shielding && !f.smashCharge && !(f.charId === "kirby" && f.swallowing != null)) {
      f.attackBuffer = 0;
      f.holdUsedAttack = true;
      // ダブルダッシュアタック (K-NEW-3。UFD: 66A。直近の方向履歴が 66
      // (2 回の前入力) ならカズヤはダッシュ攻撃の代わりに 66A を出す。
      // 通常の 1 回の前入力からのダッシュ攻撃はそのまま)。
      const doubleDash = f.charId === "kazuya" && matchCmdPattern(f, [6, 6], 20 / 60, state.fightTime);
      // S-NEW17: フルラン判定 (本家 Dash-canceling「In Ultimate」節)。
      // フルラン = 初速ダッシュ (dashing) を終えた走り状態。dashT > 0 は初速ダッシュを
      // 経たことの証拠 (着地直後の走り出しで dashT = 0 のまま runT だけが伸びる窓を除外)。
      // 方向を離した直後 (0.15 秒以内) は走行記憶で判定する。
      // はじき (スマッシュ入力) が残っている場合はスマッシュ分岐に譲る。
      // (S-1106-NEW14: ピボット窓は削除。本家 Ultimate ではピボット攻撃がない。)
      const liveFullRun = !f.dashing && f.runT > 0.05 && f.dashT > 0;
      const memoryFullRun = state.fightTime <= f.runMemoryUntil && (f.runMemoryFull ?? false);
      const inFullRun = liveFullRun || memoryFullRun;
      const hasFlickSmash = state.fightTime <= f.flickReadyUntil && f.flickDir !== null;
      if (!f.grounded) {
        // S-FF1: 空中攻撃で早落としが解除され、落下速度は通常の最大に戻る
        // (本家 SmashWiki「Fast-falling」。速度の頭打ちは同ティックの物理側で行う)。
        f.fastFall = false;
        // S-0306-NEW10: A+B スマッシュは地上専用。空中で A+B を押した場合は
        // 予約を捨て、通常の空中攻撃にする。
        f.abSmashQueued = false;
        // 短ジャンプ空中攻撃は 0.85 倍 (C-2106-NEW13。遅押しの空中攻撃にも適用)。
        f.attack = { kind: aerialKindFromInput(f, input), t: 0, hits: false, dmgScale: f.shortHopAir ? 0.85 : 1 };
        if (tumbleAerialCancel) {
          f.hitstun = 0;
          f.tumble = false;
          f.tumbleT = 0;
        }
      } else if (f.abSmashQueued) {
        // S-0306-NEW10: A+B スマッシュ (本家 SmashWiki「Controls」: A+B 同時押しで
        // スマッシュ攻撃)。方向入力で向きを決め、無方向は前スマッシュ。
        // 必殺バッファもここで消費する (B だけの必殺が後から出ないようにする)。
        // フルランからの A+B はランキャンセル・スマッシュと同じく走行速度のまま
        // ために入る (ため中の vx はためブロックで摩擦減衰する)。
        f.attackBuffer = 0;
        f.holdUsedAttack = true;
        f.specialBuffer = 0;
        f.holdUsedSpecial = true;
        f.abSmashQueued = false;
        const abDir = f.abSmashDir ?? "neutral";
        f.smashCharge = {
          kind: abDir === "up" ? "usmash" : abDir === "down" ? "dsmash" : "fsmash",
          t: 0,
        };
      } else if (
        // カズヤのコマンド入力 (本家 §14-9 / 196Z3 追加2): クロウチダッシュの
        // モーション (→↓↘・↘↓↘・63・63236 等の部分列、12F 窓) が履歴にあり、
        // クロウチダッシュ中でない (既に終わった/出なかった) 場合に A を押すと、
        // 新たにクロウチダッシュを出してコマンド技へ繋げる。クロウチダッシュ中の
        // A は上の専用ブロックで処理済みのため、ここは crouchDashT <= 0 の場合のみ。
        // 通常技 (横強・下強・DA・スマッシュ) よりコマンド技を優先する。
        // ↘ と A の同時押し (±2F) は EWGF、それ以外はタメ判定 (離したら風神拳、
        // 6F 持ち続けたら龍の昇り蹴り／怒り中はレイジドライブ) へ。
        f.charId === "kazuya" && f.crouchDashT <= 0 && f.cmdHoldAt < 0 &&
        matchCmdSubsequence(f, 12 / 60, state.fightTime)
      ) {
        {
          // C-KAZ6: フォールバックでも怒り中の即レイジドライブをやめる (上と同じ)。
          // タップは最風／風神拳、6F ホールドはレイジドライブ (下のタメ解決で判定)。
          const three = f.cmdHistory.filter((h) => h.code !== 5).slice(-1)[0];
          const justFrame = three && three.code === 3 && f.attackEdgeAt >= 0 && Math.abs(f.attackEdgeAt - three.t) <= 2 / 60 + 1e-9;
          if (justFrame) {
            f.attack = { kind: "ewgf", t: 0, hits: false, grounded: f.grounded };
          } else {
            // タメ判定を開始する (A を離したら風神拳、6F 持ち続けたら龍の昇り蹴り／怒り中はレイジドライブ)。
            // クロウチダッシュを新たに出し、次ティック以降のタメ解決ブロックに任せる。
            f.crouchDashT = 19 / 60;
            // カズヤのオートターン (K-AT1): クロウチダッシュの開始 1F 目に相手の方向を向く。
            if (f.charId === "kazuya") {
              const foe = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0);
              if (foe) {
                const dx = (foe.x + foe.w / 2) - (f.x + f.w / 2);
                if (dx !== 0) f.facing = (dx > 0 ? 1 : -1) as 1 | -1;
              }
            }
            f.cmdHoldAt = state.fightTime;
          }
        }
      } else if (
        // 魔神拳 (本家 §14-9): しゃがみを離してから 19F 以内にニュートラル A で
        // 出る起き上がり攻撃 (UFD)。しゃがみ中の A ではない (従来の条件は誤り)。
        f.charId === "kazuya" && !input.down && !input.left && !input.right && f.uncrouchAt >= 0 && state.fightTime - f.uncrouchAt <= 19 / 60
      ) {
        f.attack = { kind: "demonGodFist", t: 0, hits: false };
        f.dgfReversed = false;
        f.uncrouchAt = -1;
      } else if (
        // 方向保持中のスマッシュ (196Z3 7-1。本家: はじき＋攻撃)。
        // 方向を押したまま (離さずに) 攻撃しても、押下エッジから窓以内
        // (横 6F・縦 4F) ならスマッシュになる。旧仕様は「方向保持＋攻撃＝
        // 常にチルト」に決め打ちし、スマッシュは tap-tap (離してから攻撃)
        // のみだったため、本家式のはじき＋攻撃が 21/21 失敗していた。
        // 押下と同ティックの同時押し (方向＋攻撃) もスマッシュにする (tempo P1-5)。
        // コメント (はじき入力の説明) の「押下エッジから窓以内ならスマッシュ」通り、
        // fightTime - flickPressAt = 0 も窓内とする。旧は > 0 で除外し、
        // 同時押しがチルトになっていた。
        // 初速ダッシュ中のはじきはダッシュ攻撃になる (本家通り。フルランからの
        // はじきはランキャンセルでスマッシュになる。S-NEW17)。DA 分岐より前に
        // 置く (DA 分岐は走行中の方向保持を横取りするため)。
        f.flickPressAt >= 0 && f.flickPressDir !== null &&
        state.fightTime >= f.flickPressAt &&
        // S-CTL1: 方向保持スマッシュの窓もスティック感度で加算する
        // (低 5F/3F・中 6F/4F・高 7F/5F)。離してから攻撃する側の窓と同じ値。
        state.fightTime - f.flickPressAt <= (f.flickPressDir === "side" ? (6 + ((state.stickSensitivity ?? 1) - 1) * 2) / 60 : (4 + ((state.stickSensitivity ?? 1) - 1) * 2) / 60) &&
        ((f.flickPressDir === "side" && (input.left || input.right)) ||
          (f.flickPressDir === "up" && input.up) ||
          (f.flickPressDir === "down" && input.down))
      ) {
        if (f.flickWasRunning && !inFullRun) {
          f.attack = { kind: doubleDash ? "doubleDashAttack" : "dash", t: 0, hits: false };
          f.vx = f.facing * Math.max(420, Math.abs(f.vx));
        } else {
          f.smashCharge = {
            kind: f.flickPressDir === "side" ? "fsmash" : f.flickPressDir === "up" ? "usmash" : "dsmash",
            t: 0,
          };
          // S-NEW17: フルランからのスマッシュは走行速度のままために入る (ため中の vx は
          // ためブロックで摩擦減衰する)。初速ダッシュ中のはじきはダッシュ攻撃。
          // (S-1106-NEW14: ピボット窓中のスマッシュの勢い保持は削除。本家 Ultimate
          // ではピボット自体がない。)
        }
        f.flickPressAt = -1;
        f.flickPressDir = null;
        f.flickDir = null;
        f.flickReadyUntil = -1;
      } else if (inFullRun && !hasFlickSmash) {
        // S-NEW17: ランキャンセル (本家 Dash-canceling「In Ultimate」節)。
        // フルランからはほぼ全ての地上技にキャンセルできる。方向で技を決める:
        // 前 = ダッシュ攻撃、上 = 上強、下 = 下強、無方向 = ダッシュ攻撃。
        // 後ろ方向は折り返し直後のピボット分岐で処理する (ピボットキャンセル)。
        // 初期ダッシュからはチルトにキャンセルできないため、ここはフルランのみ
        // (初期ダッシュは下の分岐でダッシュ攻撃になる)。
        // 勢いは保つ (本家: ランキャンセルは走りの勢いを保つ。横強の慣性除去は
        // 立ち状態からの横強用で、ここでは適用しない)。
        const runVx = f.vx;
        if (input.up) {
          f.attack = { kind: "utilt", t: 0, hits: false, keepMomentum: true };
          f.vx = runVx;
        } else if (input.down) {
          f.attack = { kind: "dtilt", t: 0, hits: false, keepMomentum: true };
          f.vx = runVx;
        } else {
          // 前・無方向 = ダッシュ攻撃 (本家通り)。
          f.attack = { kind: doubleDash ? "doubleDashAttack" : "dash", t: 0, hits: false };
          f.vx = f.facing * Math.max(420, Math.abs(f.vx));
        }
      } else if (
        f.runT > 0.05 &&
        ((input.left && f.prevLeft) || (input.right && f.prevRight))
      ) {
        // ダッシュ攻撃: 初速ダッシュ中に方向を押したまま攻撃 (本家と同じ)。
        // フルランからの攻撃は上のランキャンセル分岐で処理する (S-NEW17)。
        // 走り出し直後 5F 以内はダッシュ攻撃に
        // ならず横強になる (FEEL_COMPLAINTS §4)。方向を前から押している
        // ことが条件。旧条件 (dashing && runT > 0.35) は dashFrames 導入後に
        // 両立不能となり、ダッシュ攻撃が一切出なくなったため修正 (§5)。
        // 速度項 (|vx| > 歩行速度) は 2026-11-18 に除去: 地上攻撃直後は
        // その攻撃の moveScale で vx が低く抑えられ (マリオ横強 moveScale 0.2
        // → vx 123 < 閾値 410)、連続攻撃でダッシュ攻撃が横強に吸われた。
        // runT は攻撃中も数え続けるため、runT + 方向保持 2ティックのみで
        // 十分に走行を判定できる。
        f.attack = { kind: doubleDash ? "doubleDashAttack" : "dash", t: 0, hits: false };
        f.vx = f.facing * Math.max(420, Math.abs(f.vx));
      } else if (state.fightTime <= f.flickReadyUntil && f.flickDir !== null) {
        // スマッシュ: はじき＋攻撃でために入る (本家通り)。
        // 離すとため量に応じたスマッシュが出る (ため量 0 でもスマッシュ)。
        // 初速ダッシュ中のはじきはダッシュ攻撃になる (本家通り。フルランからの
        // はじきはランキャンセルでスマッシュになる。S-NEW17。走行中に方向を
        // 離しても runT/dashing は即リセットされるため、走行記憶で判定する)。
        if (f.flickWasRunning && !inFullRun) {
          f.attack = { kind: doubleDash ? "doubleDashAttack" : "dash", t: 0, hits: false };
          f.vx = f.facing * Math.max(420, Math.abs(f.vx));
        } else {
          f.smashCharge = {
            kind: f.flickDir === "side" ? "fsmash" : f.flickDir === "up" ? "usmash" : "dsmash",
            t: 0,
          };
        }
        f.flickDir = null;
        f.flickReadyUntil = -1;
      } else if (f.runT > 0.05) {
        // S-NEW17: 初期ダッシュ中の攻撃 (上・下・無方向。左右保持の場合は上の
        // 分岐で既にダッシュ攻撃になっている)。本家では初期ダッシュからはチルトに
        // キャンセルできないため、方向を問わずダッシュ攻撃になる。フルランの
        // 場合は上のランキャンセル分岐で処理済み。走り出し直後 (runT <= 0.05、
        // 約 3F) は下のチルト分岐に落ちる (従来通り)。
        f.attack = { kind: doubleDash ? "doubleDashAttack" : "dash", t: 0, hits: false };
        f.vx = f.facing * Math.max(420, Math.abs(f.vx));
      } else {
        const dir = input.down ? "down" : input.up ? "up" : input.left || input.right ? "side" : "neutral";
        if (dir === "neutral") {
          // 弱の連段 (C-MA11): 地上の弱は 1 段目から始める。
          f.attack = { kind: "jab", t: 0, hits: false };
          f.jabStage = 1;
        } else {
          // カズヤの斜めチルト・しゃがみ攻撃 (本家 §14-9 / UFD・Dragdown)。
          // しゃがみ攻撃は 6F 以上しゃがんでから。着地隙のあいだに 3F しゃがめば
          // 出せる (K-CD1。Dragdown の 3F 特例。UFD には記載なし)。
          // 下前=トゥームストーン、下後ろ=スピンキック、下のみ=ジャブ。
          // 上前=斜め上強 (4 段)。下前 (立ち) =ツナミキック (C-NEW-23)。
          // 斜め下後ろ・斜め上後ろ・後ろ強は KB 未入手のため未実装で、現行の基本チルトに
          // フォールバックする (下+後ろ→下強、後ろ→横強、上+後ろ→上強)。
          let kKind: AttackKind | null = null;
          if (f.charId === "kazuya") {
            const fwd = (input.right && f.facing === 1) || (input.left && f.facing === -1);
            const back = (input.left && f.facing === 1) || (input.right && f.facing === -1);
            if (input.down && (f.crouchT >= 6 / 60 || f.landCrouchT >= 3 / 60)) {
              if (fwd) kKind = "crouchDftilt";
              else if (back) kKind = "crouchSpinKick";
              else kKind = "crouchJab";
            } else if (input.up && fwd) {
              kKind = "uftilt";
            } else if (input.down && fwd) {
              // C-NEW-23: ツナミキック (斜め下強)。立ち状態の下+前+攻撃。
              kKind = "dftilt";
            }
          }
          // 強攻撃: ここに来るのは、はじき窓を過ぎた方向保持＋攻撃の場合のみ
          // (同時押しは上のスマッシュ分岐で処理済み。tempo P1-5)。
          // 旧「離すのが速ければチルト」は普通のタップ (0.12 秒超) でスマッシュに
          // 化ける罠だったため廃止。方向を前から押していてもチルトになる。
          // 角度付き横強 (P-1。本家: 斜め上/斜め下+攻撃は横強 (角度付き) になる。
          // デジタル入力のため上下+左右の同時押し = 斜めとみなす。カズヤの斜め上強
          // (uftilt) は上の kKind 分岐が優先されるため影響なし。input.down は型コメント
          // では「押した瞬間だけ」だが送信側は held (FighterGame.tsx:8821) のため
          // 下斜めも成立する。はじき (スマッシュ) 分岐はこの前にあり、ここはチルト経路のみ。
          const tiltAngle: -1 | 0 | 1 = (input.up && (input.left || input.right)) ? 1 : (input.down && (input.left || input.right)) ? -1 : 0;
          f.attack = { kind: kKind ?? (dir === "side" || tiltAngle !== 0 ? "ftilt" : dir === "up" ? "utilt" : "dtilt"), t: 0, hits: false, tiltAngle };
          // 横強のダッシュ慣性除去 (P1): 走りながらの横強はダッシュ初速
          // (~655px/s) が乗って実効リーチ 168px (本家並みの 101px の 1.66 倍)
          // になっていた。発動時に慣性を切る (判定数値は触らない)。
          if (f.attack.kind === "ftilt") f.vx = 0;
          // クロム横強の前方移動 (NEW16): 発動時にわずかに前に出る (本家)。
          // 距離は未確認のため 12px で近似 (つかみ時の踏み込みと同量)。
          if (f.attack.kind === "ftilt" && f.charId === "chrom") f.x += f.facing * 12;
        }
      }
    }

    // ---- スティーブの作業台召喚 (本家 §4): シールド＋必殺で新しい作業台を召喚する。
    // 発生 7F、シールドドロップを無視する。コストは木 2・石 4・鉄 1 のいずれか。
    // 必殺バッファ (P1) で拾う。
    if (f.charId === "steve" && input.shield && f.specialBuffer > 0 && canActBase && !busy && !attacking && !f.smashCharge && steveBenchCost(f) != null) {
      f.specialBuffer = 0;
      f.holdUsedSpecial = true;
      f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "summonBench", grounded: f.grounded };
      f.fastFall = false;
    }

    // ---- 必殺ワザの開始 (必殺バッファ P1: 攻撃・シールド・つかみと同じ 9F) ----
    // S-SP1: 必殺ワザも攻撃のため、その場回避の攻撃用FAFから出せる (SMASH_SPEC §5)。
    // N-FS-TRIGGER (FS-NEW2 暫定): 切りふだ技そのものは全20キャラ分未実装のため、
    // 待機中の必殺は発動せず通常の必殺に通す (旧: ここでメーターだけ消費し、通常の
    // 必殺も出なかった)。将来の正式な切りふだ実装時に、待機中 (f.fsStandby) ＋必殺
    // バッファの分岐をここに復活させ、各キャラの切りふだ開始へつなげること。
    if (canAct && !busyAttack && f.specialBuffer > 0 && !attacking && !shielding && !f.smashCharge && !(f.charId === "kirby" && f.swallowing != null)) {
      if (!(f.upBUsed && !f.grounded)) {
        // バッファを消費する (発火した入力はボタンを離すまで立て直さない)。
        f.specialBuffer = 0;
        f.holdUsedSpecial = true;
        // 方向は現在の入力で決める。ただし入力がない場合、直前のはじき
        // (flick) が残っていればその方向を使う (C-SA9: はじき+必殺で
        // スーパーミサイル。はじきは方向を離した後に必殺を押すため、
        // 現在の入力だけでは横必殺にならない)。はじきを使ったら消費する。
        // tempo P1-6: 必殺ワザの方向は、現在の入力 → はじき (スマッシュ窓内) →
        // 必殺技ラッチ (10F) の順で決める。ラッチを使ったら消費する。
        const liveFlick = state.fightTime <= f.flickReadyUntil && f.flickDir !== null ? f.flickDir : null;
        const flickDir = liveFlick ?? (state.fightTime <= f.specialFlickUntil && f.specialFlickDir !== null ? f.specialFlickDir : null);
        const dir = input.down ? "down" : input.up ? "up" : input.left || input.right ? "side" : flickDir ?? "neutral";
        if (flickDir !== null && dir === flickDir) {
          f.flickDir = null;
          f.flickReadyUntil = -1;
          f.specialFlickDir = null;
          f.specialFlickUntil = -1;
        }
        const kind: AttackKind = dir === "neutral" ? "neutralB" : dir === "side" ? "sideB" : dir === "up" ? "upB" : "downB";
        const spec = specialDefOf(f, kind);
        // カズヤの横必殺はデビルフィスト (S-M10。本家)。地獄門は横Bではなく
        // コマンドつかみ (↘↓↘ + つかみ) のため、ここでは差し替えない。
        if (f.charId === "kazuya" && kind === "downB" && f.rage && f.grounded) {
          // 怒り中の地上版下Bはレイジドライブになる (本家 §14-9)。
          // 空中版はレイジドライブにならない (SmashWiki「Using Heaven's Door
          // in the air however won't turn it into a Rage Drive」。196M)。
          f.attack = { kind: "rageDrive", t: 0, hits: false, grounded: f.grounded };
          f.fastFall = false;
        } else if (spec.behavior === "chargePunch") {
          if (f.punchCharge >= 1) {
            f.attack = { kind, t: 0, hits: false, behavior: "chargePunch", charge: 1, grounded: f.grounded };
            f.punchCharge = 0;
            f.fastFall = false;
          } else {
            f.punchCharging = true;
            // ため前ラグ 7F (本家。P1)。ラグ中はため量が増えない。
            f.punchPreChargeT = 7 / 60;
          }
        } else if (spec.behavior === "dashHit" && f.charId === "pikachu" && kind === "sideB") {
          // ロケットずつき (P-13。本家: B 長押しでため、離すと突進)。
          f.skullCharging = true;
        } else if (spec.behavior === "chargeShot") {
          // チャージショット (NEW_CHARS N10): フルチャージ時は即発射する。
          // ためが足りなければため状態に入る (離すと発射)。
          // ため状態に入るまで 13F の前ラグがある (C-SA8)。
          if (f.samusCharge >= 1) {
            f.attack = { kind, t: 0, hits: false, behavior: "chargeShot", grounded: f.grounded };
            f.fastFall = false;
          } else {
            f.samusCharging = true;
            f.samusPreChargeT = 13 / 60;
          }
        } else if (spec.behavior === "arrow") {
          // 弓矢 (C-L3。本家: ためてから発射。フルチャージ時は即発射)。
          // ためが足りなければため状態に入る (離すと発射。ため前ラグ 15F)。
          if (f.linkBowCharge >= 1) {
            f.attack = { kind, t: 0, hits: false, behavior: "arrow", charge: 1, grounded: f.grounded };
            f.linkBowCharge = 0;
            f.fastFall = false;
          } else {
            f.linkBowCharging = true;
            f.linkBowPreChargeT = 15 / 60;
          }
        } else if (spec.behavior === "shieldBreaker") {
          // シールドブレイカー (NEW_CHARS N9): フルチャージ時は即発射する。
          // ためが足りなければため状態に入る (離すと発射)。ため開始で角度を
          // 正面に戻す (C-M11)。
          if (f.shieldBreakerCharge >= 1) {
            f.attack = { kind, t: 0, hits: false, behavior: "shieldBreaker", grounded: f.grounded };
            f.fastFall = false;
          } else {
            f.shieldBreakerCharging = true;
            f.shieldBreakerAngle = 0;
          }
        } else if (spec.behavior === "flareBlade") {
          // フレアブレード (本家): B 長押しでため、離すと発射。ためは蓄積しない
          // (毎回 0 から)。11F の前ラグの後にチャージが始まる (ティック側)。
          f.chromFlareCharging = true;
          f.chromFlareChargeF = 0;
          f.chromFlarePreChargeT = 11 / 60;
          f.chromFlareTurnT = 0;
          f.chromFlareTurnCd = 0;
        } else if (spec.behavior === "koUppercut") {
          // KOアッパーカット (本家): ゲージMAX時に NB を押すと即発動する。
          // Bボタンを押した時点でゲージは空になる (Power Meter)。
          f.koGauge = 0;
          f.koGaugeMaxT = 0;
          f.attack = { kind, t: 0, hits: false, behavior: "koUppercut", grounded: f.grounded };
          f.fastFall = false;
        } else if (spec.behavior === "straightLunge") {
          // ストレートラッシュ (本家): B 長押しでため、離すと発射。ためは保持不可
          // (毎回 0 から)。ゲージMAX中にため始めても、その回の発射は通常のラッシュ
          // のまま (specialDefOf は macLungeCharging 中は置き換えない)。
          f.macLungeCharging = true;
          f.macLungeChargeF = 0;
          f.macLungeFireAtMin = false;
        } else if (spec.behavior === "fludd") {
          // F.L.U.D.D. (C-MA1): フルチャージ時は即発射する。ためが足りなければ
          // ため状態に入る (離すと発射)。ため状態に入るまで 19F の前ラグがある。
          if (f.fluddCharge >= 1) {
            f.attack = { kind, t: 0, hits: false, behavior: "fludd", charge: 1, grounded: f.grounded };
            f.fluddCharge = 0;
            f.fastFall = false;
          } else {
            f.fluddCharging = true;
            f.fluddPreChargeT = 19 / 60;
          }
        } else if (spec.behavior === "flare") {
          // フレア (本家): 溜め式 3 段階。溜めは蓄積しない (離すと最初から)。
          f.flareCharging = true;
          f.flareChargeF = 0;
        } else if (spec.behavior === "shadowFlare") {
          // シャドウフレア (本家): 溜め式。離してからサージが出現する。
          f.shadowFlareCharging = true;
          f.shadowFlareChargeF = 0;
        } else if (spec.behavior === "gyro") {
          // ジャイロ (本家): ため量が残っていれば発射。なければチャージ開始。
          // 既にジャイロが出ている (拾える状態・飛んでいる・持っている) 場合は
          // 失敗モーション (総 60F。KH FAF 61)。
          if (f.gyroChargeF > 0) {
            const c = Math.min(1, f.gyroChargeF / 92);
            f.gyroChargeF = 0;
            f.attack = { kind, t: 0, hits: false, behavior: "gyro", grounded: f.grounded, charge: c };
            f.fastFall = false;
          } else if (robGyroActive(state, f)) {
            f.attack = { kind, t: 0, hits: false, behavior: "gyro", grounded: f.grounded, fail: true };
            f.fastFall = false;
          } else {
            f.gyroCharging = true;
            f.gyroPreChargeT = 6 / 60;
          }
        } else if (spec.behavior === "hammer" && f.charId === "kirby") {
          // ハンマーフリップ (K-33。本家: 横Bでために入る。離すと振る。ため量は
          // 保持できないため、再押しで即発射する分岐は要らない)。ため中の再押し
          // (バッファ経由) ではため量をリセットしない。
          if (!f.hammerCharging) {
            f.hammerCharging = true;
            f.hammerCharge = 0;
            f.hammerRecoilT = 0;
          }
        } else if (kind === "sideB" && f.charId === "krool" && f.crown !== "head") {
          // 王冠がない間はクラウナーランは出せない (本家と同じ)。入力は無視する。
        } else if (kind === "sideB" && f.charId === "steve" && f.steveMats.iron < 1) {
          // トロッコ: 鉄がないと出せない (本家 §1)。15F の失敗モーション。
          f.attack = { kind, t: 0, hits: false, behavior: "minecart", grounded: f.grounded, fail: true };
          f.fastFall = false;
        } else if (kind === "downB" && f.charId === "steve" && steveTntPoints(f) < 50) {
          // TNT: 素材 50 ポイント分がないと出せない (本家 §3)。15F の失敗モーション。
          f.attack = { kind, t: 0, hits: false, behavior: "tnt", grounded: f.grounded, fail: true };
          f.fastFall = false;
        } else if (spec.behavior === "joltHaymaker") {
          // ジョルトブロー (本家): 空中では 1 回のみ (着地・崖つかみまで再使用不可)。
          if (!f.grounded && f.macJoltAirUsed) {
            // 入力は無視する (何もしない)。
          } else {
            if (!f.grounded) f.macJoltAirUsed = true;
            f.attack = { kind, t: 0, hits: false, behavior: "joltHaymaker", grounded: f.grounded };
            f.fastFall = false;
            // Bリバース (本家: 横Bは反転可)。入力と逆を向いていたら反転する。
            if ((input.left && f.facing === 1) || (input.right && f.facing === -1)) {
              f.facing = (f.facing * -1) as 1 | -1;
            }
          }
        } else if (kind === "sideB" && f.sideBLocked) {
          // デビルウィングス後は着地まで横B不可 (K-NEW-7。本家)。入力は無視する。
        } else {
          f.attack = { kind, t: 0, hits: false, behavior: spec.behavior, grounded: f.grounded };
          f.fastFall = false;
          // U-P1-12: ソアリングスラッシュの着地ヒット待ちを立てる。技は 54F で
          // 終わるが着地はそれより後のため、着地時に技がなくても着地ヒット 6% を
          // 出す (カッターの cutterPending と同じ仕組み)。
          if (spec.behavior === "soaringSlash") f.soaringLandPending = true;
          // ブレードダッシュ (本家): エイム (全方向。方向転換は F19 まで)。
          // 開始時は入力方向、無入力は前。18F ホールドでオクタスラッシュへ。
          if (spec.behavior === "bladeDash") {
            f.octaslash = false;
            const ax = (input.right ? 1 : 0) - (input.left ? 1 : 0);
            const ay = (input.down ? 1 : 0) - (input.up ? 1 : 0);
            if (ax !== 0 || ay !== 0) {
              const len = Math.hypot(ax, ay) || 1;
              f.bladeDashAimX = ax / len; f.bladeDashAimY = ay / len;
            } else {
              f.bladeDashAimX = f.facing; f.bladeDashAimY = 0;
            }
            // U-P0-3: 汎用エイム (hitDir "aim") にも映す。
            f.aimDirX = f.bladeDashAimX; f.aimDirY = f.bladeDashAimY;
          }
          // 反転フラグを初期化する (196N: 前回の反転が残らないように)。
          if (spec.behavior === "falconPunch") f.punchReversed = false;
          if (spec.behavior === "hammer" && f.charId === "ganondorf" && kind === "neutralB") f.warlockReversed = false;
          // DK ヘッドバット (D1): 発生 20F のあいだダッシュの惰性で相手を
          // 素通りしないよう、開始時に横速度を止める (本家は突進するが、
          // エンジンのダッシュ速度では 20F で 240px 進み素通りしてしまう)。
          // 判定 (reach 48 + radius 40 = 88px) が届く範囲では当たる。
          if (kind === "sideB" && spec.behavior === "headbutt") {
            f.vx = 0;
          }
          // ケープの空中ストール (C-MA6): 空中で初めて使うと落下が止まり前に進む。
          if (kind === "sideB" && spec.behavior === "cape" && !f.grounded && !f.capeStallUsed) {
            f.capeStallUsed = true;
            f.capeStallT = 12 / 60;
          }
          // リフレクターの空中ストール (196M。本家: 空中で 1 回だけ落下が止まる。
          // ケープのストール (C-MA6) と同型。持続 12F は近似値（未確認）)。
          if (kind === "downB" && spec.behavior === "reflector" && !f.grounded && !f.reflectorStallUsed) {
            f.reflectorStallUsed = true;
            f.reflectorStallT = 12 / 60;
          }
          // デビルブラスターの空中ホバー (C-NBSTALL。SmashWiki カズヤ: "In the air,
          // it causes Kazuya to hover briefly")。空中で初めて使うと発射 (F27) まで
          // 落下が止まる。ケープ／リフレクターのストールと同型。持続 27F は第一近似
          // (定量値の公表なし)。サムスのチャージには本家でストールはないため、
          // サムス側の減速は入れない (誤実装を撤回)。
          if (kind === "neutralB" && spec.behavior === "devilBlaster" && !f.grounded && !f.devilBlasterStallUsed) {
            f.devilBlasterStallUsed = true;
            f.devilBlasterStallT = 27 / 60;
          }
          // ガットチェックの空中モメンタム停止 (196M。SmashWiki: "jumping with it
          // halts all aerial momentum")。開始時に横・縦の速度を止める (一度だけ)。
          if (kind === "downB" && spec.behavior === "counter" && f.charId === "krool" && !f.grounded) {
            f.vx = 0;
            f.vy = 0;
          }
          // タマゴ投げ (NEW_CHARS N6): 空中で何度でも使える (本家: 使用後に
          // ヘルプレスにならない)。上Bとして消費しない。
          // ロボバーナーは使用後に無力化にならない (本家: 空中攻撃・空中回避・
          // 残燃料での再使用が可能)。upBUsed を立てない。
          if (kind === "upB" && spec.behavior !== "eggThrow" && spec.behavior !== "roboBurner") f.upBUsed = true;
          // デビルウィングス後は着地まで横B不可 (K-NEW-7。本家)。着地・崖つかみ・
          // つかみ・復帰時に解除する (upBUsed を消す場所と同じ)。
          if (kind === "upB" && spec.behavior === "devilWings") f.sideBLocked = true;
          // マルス ダンシングブレイド (NEW_CHARS N3): 段を 1 段目にリセットする。
          if (spec.behavior === "dancingBlade") {
            f.danceStage = 1;
            f.danceBranch = null;
          }
          // サムスのミサイル (NEW_CHARS N8): はじき (スマッシュ入力) なら
          // スーパーミサイル (直線・12%)、それ以外はホーミングミサイル (8%)。
          // 方向＋必殺の同時押しはホーミング (本家と同じ。C-SA9)。
          if (f.charId === "samus" && kind === "sideB") {
            f.attack.superMissile = flickDir === "side";
          }
          // ブーメラン (C-L1。本家): はじき (スマッシュ入力) ならスマッシュ投げ (1.2倍・射程延長)。
          if (f.charId === "link" && kind === "sideB") {
            f.attack.smashThrow = flickDir === "side";
          }
          // リモートボム (C-L2。本家): 生きている爆弾があれば、もう一度下Bで手動起爆する
          // (新しい爆弾は出さない)。爆弾がなければ通常通り出す。
          // L-NEW-2: 地面の爆弾アイテム・持たれている爆弾も「爆弾あり」として扱う
          // (本家は 1 個制限)。持たれている間は起爆できないため、起爆フラグは
          // 飛び道具・地面アイテムのときだけ実行時に有効になる。
          if (kind === "downB" && f.charId === "link") {
            const liveBomb = state.projectiles.find((p) => p.kind === "bomb" && p.bombOwnerId === f.id && p.life > 0);
            const groundBomb = state.bombItems.some((it) => it.ownerId === f.id);
            const heldBomb = state.fighters.some((o) => o.heldBombOf === f.id);
            if (liveBomb || groundBomb || heldBomb) f.attack.bombDetonate = true;
          }
          // ヨッシーのタマゴ投げ (NEW_CHARS N6): 空中で使うとホップで上昇する
          // (1 回の空中滞在で最大 3 回。上昇量は式 1.5×0.8^hops + 0.8×yU、上限 1.5 単位/F)。
          // 4 回目以降はホップしない (本家と同じ)。使用後にヘルプレスにならない。
          // P1: 旧値は 2.5/上限 2.6 で 1 段目の上昇が 26.8u あり大きすぎた。
          // 本家は小さなホップ + 滞空なので、1 段目の上昇を約 10u にする。
          // S-M1 (2026-11-17・manifest 136): 基数 1.5→1.25 (重力訂正で弾道上昇が
          // 増えたため。1 段目の上昇は旧値 ~55px を維持)。
          // S-M1 (2026-11-17・manifest 136): 重力 2600→1826 でホップの弾道上昇が
          // 増えたため、基数 1.5→1.25 に下げ 1 段目の上昇を旧値 (~55px) に戻す。
          if (f.charId === "yoshi" && kind === "upB" && !f.grounded && f.eggHops < 3) {
            const yU = -f.vy / 350;
            const rise = Math.min(1.25, 1.25 * Math.pow(0.8, f.eggHops) + 0.8 * yU);
            f.vy = -rise * 350;
            f.eggHops += 1;
          }
        }
      }
    }

    // 地上攻撃の開始時に初速ダッシュのバースト速度を消す (ケープ至近距離ミス)。
    // 移動ブロックは攻撃開始より先に走るため、方向＋攻撃の同時押し (横必殺・
    // はじき＋攻撃) で初速ダッシュ (~655px/s) が発火し、トラクションがかかっても
    // 発生までの 12F で ~100px 滑って判定円が至近距離の相手を通り過ぎる
    // (ケープは相手の中心が 75px 以上離れないと当たらなかった。横スマッシュも同じ)。
    // 横強は P1 で同じ対応済み (発動時に vx=0)。ダッシュ攻撃は除外
    // (発動時に自前で vx を決める)。走り込みの慣性も切る (本家: 地上攻撃は
    // ダッシュの慣性を引き継がない。ダッシュ攻撃だけが慣性を使う)。
    // 突進系の必殺 (イリュージョン・ラプターブースト等) は進行側で絶対値の
    // vx を上書きするため、このゼロ化の影響を受けない。ダンシングブレイドも
    // 除外する (本家で前進する突進ワザで、ダッシュ慣性で前進する設計のため。
    // ゼロ化すると段 1 の判定が届かなくなる。§28)。
    if (f.attack && f.grounded && f.attack.t === 0 && f.attack.kind !== "dash" &&
        behaviorOf(f, f.attack.kind) !== "dancingBlade") {
      // S-NEW17: ランキャンセルのチルトは勢いを保つ (keepMomentum)。
      // vx だけ残し、dashing/runT はリセットする (走りは終わり、滑りは
      // トラクションで減衰する)。通常の地上攻撃は従来通りその場で止まる。
      if (!f.attack.keepMomentum) f.vx = 0;
      f.dashing = false;
      f.runT = 0;
    }

    // ---- 攻撃の進行 ----
    if (f.attack) {
      const atk = f.attack;
      const d = attackDefOf(f, atk.kind);
      const beh = atk.behavior ?? behaviorOf(f, atk.kind);
      const spec =
        atk.kind === "neutralB" || atk.kind === "sideB" || atk.kind === "upB" || atk.kind === "downB"
          ? specialDefOf(f, atk.kind)
          : null;
      atk.t += STEP;
      // 段移行ヒット抑止 (NEW3): 前ティックの連段遷移で立てたフラグを消す。
      // 遷移ティックの判定は下の canChain / 自動〆で改めて立てる。
      atk.skipHitThisTick = false;
      // リンク回転斬り (地上) のため (C-L4。本家: F3-4 からため可、最大 60F。
      // B を押し続けると F3 で止まってため続け、離すと回転する。ため量で
      // ダメージ 1〜1.6 倍 (最大 14×1.6 = 22.4%)。空中版はためなし)。
      // SYS-1: リンク回転斬りのためは本家 F3 から。atk.t >= 3/60 は実F F4 で初めて
      // 真になるため >= 2/60 にする。ため中の停止位置も F3 (t=2/60) に合わせる。
      if (beh === "spinAttack" && atk.grounded && !atk.spinReleased && atk.t >= 2 / 60) {
        if (input.special && (atk.spinCharge ?? 0) < 1) {
          atk.spinCharge = Math.min(1, (atk.spinCharge ?? 0) + STEP / (60 / 60));
          if ((atk.spinCharge ?? 0) > 1 - 1e-9) atk.spinCharge = 1;
          atk.t = 2 / 60;
        } else {
          atk.spinReleased = true;
          atk.dmgScale = 1 + 0.6 * (atk.spinCharge ?? 0);
        }
      }
      // ファイアブレス (C-B15。本家): B を押し続ける限り吐き続ける。
      // アクティブ窓の終わり (F46) で B を押していれば、窓の始め (F23) へ
      // 戻してループする。離すと残り 31F の後隙に入る。
      if (beh === "tornado" && f.charId === "bowser" && atk.t >= d.startup + d.active - 1 / 60 && input.special) {
        atk.t = d.startup;
        atk.lastHitAt = atk.t;
      }
      // ファイアブレスの劣化 (C-B15。本家: 300F 吐き続けると劣化)。
      // 吐いている間 (アクティブ窓) だけ熱がたまる。回復は毎 tick 欄で行う。
      if (beh === "tornado" && f.charId === "bowser" && atk.t >= d.startup - 1 / 60 && atk.t < d.startup + d.active - 1 / 60) {
        f.breathHeat = Math.min(1, (f.breathHeat ?? 0) + STEP / (300 / 60));
      }
      // すいこみの B 保持ループ (K-29。本家: B を押し続けている間ループ F11-44 が続き、
      // 離すと後隙 19F で FAF 64。ファイアブレス (C-B15) と同型)。
      if (beh === "inhale" && atk.t >= d.startup + d.active - 1 / 60 && input.special) {
        atk.t = d.startup;
      }
      // +1e-9 は atk.t += STEP の累積浮動小数点誤差を吸収し、発生Fの第2サブティックで
      // inActive が偽になるのを防ぐ (zoneFrame と同じ理由。1e-9秒は半サブティックの 1/400万)。
      // SYS-1: inActive は実フレームで [startupF, startupF+activeF-1]。
      // frame = (atk.t+1e-9)*60 は連続値で、>= A は実F A+1 で初めて真になるため
      // 両端を 1F (1/60 秒) 早める。総フレーム数 (active の長さ) は変わらない。
      // 終端は < (狭義)。旧式 atk.t <= X + 1e-9 は atk.t が X にちょうど一致する
      // ティック (k/120 の格子) を含むため、意図した終端の次の表示Fの第1サブティック
      // まで真になり判定が 1F 延びる (C-NEW-18 プローブで DK 空前が実F24 に 13%
      // で当たるのを確認。2026-11-21)。frame <= B にはこの漏れはない
      // (frame は境界で B+6e-8 となり <= B は偽になる) ため直接の frame 比較は触らない。
      const inActive = atk.t + 1e-9 >= d.startup - 1 / 60 && atk.t + 1e-9 < d.startup + d.active - 1 / 60;
      // スティーブのツール耐久 (本家 §4): 攻撃を出したときに消費する。金床は鉄 1。
      if (f.charId === "steve" && !atk.toolSpent) {
        atk.toolSpent = true;
        steveSpendToolOnAttack(f, atk.kind);
      }
      const isRise = beh === "spinRise" || beh === "punchRise" || beh === "spinningKong" || beh === "finalCutter" || beh === "spinAttack" || beh === "fortress" || beh === "devilWings" || beh === "darkDive" || beh === "screwAttack" || beh === "roboBurner" || beh === "risingUppercut";
      // 多段ヒット (本家 §14-2) の技は構造化された hits で判定するため、汎用の
      // 上昇系・トルネードの多段チックと単発判定から外す。
      const multiHits = d.hits;
      // ダークダイブは多段ヒットではなく頂点の爆発でダメージを取るため isMulti から外す。
      // ロボバーナーも本家 0% (攻撃判定なし) のため外す (U-P0-4)。
      const isMulti = ((isRise && beh !== "darkDive" && beh !== "roboBurner") || beh === "tornado") && !multiHits;
      const isProjectileOnly = !!spec?.projectile || beh === "thunder";
      // エリトラ・ロボバーナーは攻撃判定なし、ダークダイブは頂点の爆発のみ (近接ヒットなし)。
      // コマンドつかみ (フライングスラム・フレイムチョーク・ヘヴンズドア・
      // 地獄門・レイジドライブ・ファルコンダイブ) はつかみで判定するため近接ヒットなし。
      // 龍の昇り蹴りは判定のタイミングでダメージが変わるため専用の判定を使う。
      // マルスのカウンター (構えのみ)・タマゴ産み (つかみ判定)・タマゴ転がし・
      // ヨッシーボム (専用の跳び・落下ヒット)・ラプターブースト (接触後 6F 遅れの
      // ヒット) も汎用の近接ヒットは使わない (NEW_CHARS)。
      const hasMelee = !isMulti && !multiHits && beh !== "inhale" && beh !== "handSlap" && beh !== "stone" && beh !== "elytra" && beh !== "roboBurner" && beh !== "darkDive" && beh !== "flyingSlam" && beh !== "flameChoke" && beh !== "heavensDoor" && beh !== "falconDive" && beh !== "counter" && beh !== "raptorBoost" && beh !== "eggLay" && beh !== "eggRoll" && beh !== "yoshiBomb" && beh !== "minecart" && beh !== "mine" && beh !== "tnt" && beh !== "summonBench" && beh !== "fludd" && beh !== "gun" && beh !== "grapplingHook" && beh !== "rebelsGuard" && beh !== "tetrakarn" && !isProjectileOnly && atk.kind !== "dragonUppercut" && atk.kind !== "gatesOfHell" && atk.kind !== "rageDrive";
      // スーパーアーマー (本家 §14-3): 窓の間だけ f.armor を立て、窓を過ぎたら null に
      // 戻す (UI は f.armor の有無で白い輪郭を描く)。攻撃が終わったら上の backstop で消える。
      f.armor = armorAt(f, (atk.t + 1e-9) * 60);
      // コマンドつかみ (本家 §14-4): 運びの残り時間を減らす。
      if (f.commandGrab) f.commandGrab.carryT -= STEP;
      // カズヤのコマンド入力ワザの無敵 (本家 §14-9): 部分無敵 (上半身・腕) は
      // エンジンに部分無敵がないため、該当フレームを全無敵で近似する。
      const frame = (atk.t + 1e-9) * 60;
      if (atk.kind === "wgf" && frame >= 0 && frame < 7) f.invuln = Math.max(f.invuln, 0.05);
      if (atk.kind === "ewgf" && frame >= 0 && frame < 8) f.invuln = Math.max(f.invuln, 0.05);
      // スピニングデーモン (K-NEW-2。UFD: 無敵 F4-9)。レフトフックまで含む。
      if (atk.kind === "spinningDemon" && frame >= 3 && frame < 9) f.invuln = Math.max(f.invuln, 0.05);
      // トゥームストーンクラッシャー (K-NEW-9。UFD: 全身無敵 F5-14)。
      if (atk.kind === "crouchDftilt" && f.charId === "kazuya" && frame >= 4 && frame < 14) f.invuln = Math.max(f.invuln, 0.05);
      // カズヤ下強 (K-NEW-9。UFD: 全身無敵 F13-15)。
      if (atk.kind === "dtilt" && f.charId === "kazuya" && frame >= 12 && frame < 15) f.invuln = Math.max(f.invuln, 0.05);
      // 龍の昇り蹴り: 監査は 1–5F と 12–19F。SmashWiki は上半身 2–17F・全身 7–14F
      // とする (要再確認)。ここでは監査の窓を使う。
      if (atk.kind === "dragonUppercut" && ((frame >= 0 && frame < 5) || (frame >= 11 && frame < 19))) f.invuln = Math.max(f.invuln, 0.05);
      if (atk.kind === "demonGodFist" && ((frame >= 1 && frame < 6) || (frame >= 12 && frame < 14))) f.invuln = Math.max(f.invuln, 0.05);
      // レイジドライブ (UFD): 通常版は無敵 F1-4、コマンド入力版は無敵 F1-3。
      if (atk.kind === "rageDrive" && (atk.command ? (frame >= 0 && frame < 3) : (frame >= 0 && frame < 4))) f.invuln = Math.max(f.invuln, 0.05);
      // デビルフィスト (S-M10。本家 §14-9): 無敵 F6-9。
      if (beh === "devilFist" && frame >= 5 && frame < 9) f.invuln = Math.max(f.invuln, 0.05);
      // カウンター構えの無敵 (MOVE_ASSIGN P1-2・UFD): マルス F5-6、クルール F4-15。
      // 無敵中は被弾自体が通らないため、カウンターは無敵明けから発動する (本家と同じ)。
      // 0.05 固定だと短い窓 (マルス 2F) が 3F 伸びてしまうため、窓の残り時間ちょうどを入れる。
      if (beh === "counter" && f.charId === "marth" && frame >= 4 && frame < 6) f.invuln = Math.max(f.invuln, (6 - frame) / 60);
      if (beh === "counter" && f.charId === "krool" && frame >= 3 && frame < 15) f.invuln = Math.max(f.invuln, (15 - frame) / 60);
      if (beh === "counter" && f.charId === "chrom" && frame >= 6 && frame < 9) f.invuln = Math.max(f.invuln, (9 - frame) / 60); // クロム構え無敵 F7-9 (UFD。マルス F5-6 とは別)。
      if (beh === "counter" && f.charId === "littlemac" && frame >= 3 && frame < 5) f.invuln = Math.max(f.invuln, (5 - frame) / 60); // スリッピングカウンター構え無敵 F4-5 (UFD。マルス F5-6・クロム F7-9 とは別)。
      // テトラカーン構えの全体無敵 F3-4 (本家)。反逆の守りには構え無敵はない
      // (反撃だけが無敵)。反射窓 F1-29 は reflectWindow で処理する。
      if (beh === "tetrakarn" && frame >= 2 && frame < 4) f.invuln = Math.max(f.invuln, (4 - frame) / 60);
      // 反逆の翼 (ジョーカー アルセーヌ版上B。C-1306-NEW1。本家 UFD・KH):
      // 地上 無敵 F1-25、空中 無敵 F3-25。上昇自体は下の grapplingHook 欄
      // (F1-25 に vy=-1100)。地上/空中は技開始時の atk.grounded で決める
      // (上昇中に離陸しても地上版のまま)。窓の残り時間ちょうどを入れる
      // (0.05 固定だと F26-28 まで伸びてしまうため)。
      if (beh === "grapplingHook" && f.arsene) {
        const inv = (atk.grounded ?? f.grounded) ? [1, 25] : [3, 25];
        if (frame >= inv[0] - 1 && frame < inv[1]) f.invuln = Math.max(f.invuln, (inv[1] - frame) / 60);
      }
      // ジョルトヘイーメイカー (UFD): F1-3 全身無敵＋脚 intangible F4-17。
      // F1-3 は実装済み (下の invuln)。脚 intangible F4-17 はエンジンに
      // 脚だけの intangible の表現がないため未実装 (TODO)。全身無敵 F4-17 に
      // するのは誤りのため付けない。旧コメントの「脚無敵 F4-17」は誤り
      // (本家は無敵ではなく intangible)。
      if (beh === "joltHaymaker" && frame >= 0 && frame < 3) f.invuln = Math.max(f.invuln, (3 - frame) / 60);
      // フォックスのリフレクター (MOVE_ASSIGN P1-19・UFD): 無敵 F2-3 (発生 4F の前)。
      // カウンターと同じく短い窓のため、窓の残り時間ちょうどを入れる。
      if (beh === "reflector" && f.charId === "fox" && frame >= 1 && frame < 3) f.invuln = Math.max(f.invuln, (3 - frame) / 60);
      // C-NEW-14: カービィ ハンマーのフルチャージ無敵 F2-10 (本家。UFD と Dragdown で一致)。
      // SA F11-17 は armorFor 側。frame は SYS-1 規約で、実F [2,10] は code [1,10)。
      // 残り時間はマルスカウンター式 (10-frame)/60。ガノンの魔王拳 (同じ behavior) には付かない。
      if (beh === "hammer" && f.charId === "kirby" && (atk.charge ?? 0) >= 1 && frame >= 1 && frame < 10) f.invuln = Math.max(f.invuln, (10 - frame) / 60);
      // ジャイアントパンチ (無ため): 本家は腕 intangible F4–20 (部位 intangible)。
      // xcord は胴体ひとつの判定しかないため、全身無敵にすると体への攻撃まで
      // 通らなくなり、無ためパンチがジャブで中断されなくなる (誤り)。部位 intangible は
      // 再現できないため、ここでは無敵を付けない (体は攻撃可能 = 本家と同じ)。
      // 旧コメントの「腕だけが無敵 F4–20」は誤り (本家は無敵ではなく intangible。UFD)。
      // フルチャージは SA F9–20 (armorFor) で受ける。

      // ---- 2026-11-15 新キャラの必殺ワザ (NEW_CHARS_2026-11-15.md) ----
      // 攻撃を出すとヨッシーの二段ジャンプアーマーは消える (本家 §4.5)。
      if (atk.t <= STEP + 1e-9) f.djArmorT = 0;
      // マルス ダンシングブレイド (N3): 移行受付窓中に必殺ボタンを押すと次の段へ。
      // 段が進むと atk.t を 0 に戻し、新しい段の発生から数え直す。
      // 分岐は入力方向で決める (上 / 下 / 無方向 = 中立)。2 段目に下段はなく、
      // 下入力時は中立段になる (attackDefOf でフォールバックする)。
      if (beh === "dancingBlade" && f.danceStage < 4 && f.specialBuffer > 0) {
        const cw = danceChainWindow(f);
        if (cw && frame >= cw[0] - 1 && frame <= cw[1]) {
          // 必殺バッファ (P1) で拾う。窓が開く前に押した入力も、窓が開けば進む。
          // 進むときだけバッファを消費する (窓外の入力は次の段では使わない)。
          f.specialBuffer = 0;
          f.holdUsedSpecial = true;
          f.danceStage += 1;
          f.danceBranch = input.up ? "up" : input.down ? "down" : "neutral";
          // F9: 段移行時の前進ランジ (本家は各段で前に踏み込む)。F9 の本家換算
          // 初速で被害者が各段 vx~300 で前に流れるため、ランジ無しだと段が進む
          // ほど間合いが開き (3段目後で ~119px)、4段目のリーチ (90px) に届かない。
          // 地上のみ各段 +40px 前進し、4段目のループ段 (carry) が届くようにする。
          if (atk.grounded) f.x += f.facing * 40;
          atk.t = 0;
          atk.hits = false;
          atk.hitIdx = 0;
          atk.spawned = false;
        }
      }
      // ダンシングブレイドの空中滞空 (本家 / C-A2): 空中 1 段目は 1 回だけ
      // 落下が止まる (エアストール)。同じ空中で 2 回目は止まらない。
      if (beh === "dancingBlade" && f.danceStage === 1 && !atk.grounded) {
        if (atk.t <= STEP + 1e-9 && !f.danceStallUsed) {
          f.danceStallUsed = true;
          atk.danceStall = true;
        }
        if (atk.danceStall) f.vy = 0;
      }
      // 弱の連段 (C-MA11。本家: マリオは 3 連ジャブ)。移行受付窓中に攻撃ボタンを
      // 押すと次の段へ。段が進むと atk.t を 0 に戻し、新しい段の発生から数え直す。
      // ダンシングブレイドと同型 (必殺バッファの代わりに攻撃バッファを使う)。
      // 押しっぱなし (holdUsedAttack) では進まない (もう一度押す必要がある)。
      if (atk.kind === "jab") {
        const jabStages = getCharacter(f.charId).jabChain?.stages;
        const cur = jabStages?.[f.jabStage - 1];
        // loop 段 (ピカチュウの単発ループ型ジャブ): 最終段でも自分自身へ繋がる。
        // カズヤ 10段目は 10連の〆で終端 (11段目の遅延〆へは 2段目からのみ分岐)。
        const canChain = !!jabStages && f.jabStage >= 1 && (f.jabStage < jabStages.length || cur?.loop === true) && !(f.charId === "kazuya" && f.jabStage === 10);
        if (canChain && f.attackBuffer > 0) {
          const fromF = cur.chainFromF ?? 5;
          const totalF = cur.startupF + cur.activeF + cur.recoveryF;
          if (frame >= fromF - 1 && frame <= totalF) {
            f.attackBuffer = 0;
            f.holdUsedAttack = true;
            // 段移行したティックは旧段の判定が再発火しないよう抑止する (NEW3)。
            atk.skipHitThisTick = true;
            // カズヤの遅延フラッシュパンチコンボ (K-NEW-5。本家: A,A,遅らせ,A。
            // 弱2段目の F9 の A 押しは通常の 3段目へ、F10 以降の押しは 11段目
            // (遅延〆 9.0%・総 36F) へ分岐する)。
            if (f.charId === "kazuya" && f.jabStage === 2 && frame >= 9) f.jabStage = 11;
            else if (!cur.loop) f.jabStage += 1;
            // F9: 弱の連段移行時に前に踏み込む (本家は各段で前に出る)。F9 の本家換算
            // 初速で被害者が各段で前に滑るため、踏み込み無しだと 3 段目が届かない
            // (マリオ弱: 被害者が 58px 滑り、3 段目が約 7px 届かない)。地上のみ各段 +25px。
            // ループ段 (ピカチュウ単発ループ) は踏み込まない。
            // F9注: 弱の attack には grounded が無い (undefined) ため f.grounded で判定する。
            if (f.grounded && !cur.loop) f.x += f.facing * 25;
            atk.t = 0;
            atk.hits = false;
            atk.hitIdx = 0;
            atk.spawned = false;
            atk.windboxFired = false;
          }
        }
      }
      // 百裂の自動〆 (NEW3): ループ段は総Fを過ぎたら自動で次段 (〆) へ進む。
      // 連打中は上の canChain が atk.t を 0 に戻すためループが続き、離すと
      // バッファ切れでここが発火して〆が出る。
      // frame はティック開始時の値のため、上の canChain が atk.t を 0 に
      // 戻した直後の同ティックでは古い frame (段3の F4 等) が残り、
      // ループ段に入った瞬間に〆へ二重に進んでしまう (旧バグ: 同ティックで
      // 旧段の判定が再発火して幻の +3.74% が入り、hits=true のまま〆が空振り)。
      // ここでは現在の atk.t から frame を再計算する。
      if (atk.kind === "jab") {
        const jabStages2 = getCharacter(f.charId).jabChain?.stages;
        const cur2 = jabStages2?.[f.jabStage - 1];
        if (cur2?.loop === true && f.jabStage < (jabStages2?.length ?? 0)) {
          const totalF2 = cur2.startupF + cur2.activeF + cur2.recoveryF;
          const frameNow = (atk.t + 1e-9) * 60;
          if (frameNow >= totalF2) {
            f.jabStage += 1;
            atk.t = 0;
            atk.hits = false;
            // 段移行したティックは旧段の判定が再発火しないよう抑止する (NEW3)。
            atk.skipHitThisTick = true;
            atk.hitIdx = 0;
            atk.spawned = false;
            atk.windboxFired = false;
          }
        }
      }
      // リンク前スマ 2段目 (C-L9): 1段目のみなら総 50F、F22-31 の再押しで
      // 2段目 (F32-33) が出る。総 82F = 最速 F22 + 2段目総 60F (C-NEW-1。
      // 旧 60F は 2段目単体の総Fを全体に誤用)。再押しは攻撃バッファで検出
      // (押しっぱなしは holdUsedAttack で弾く。ダンシングブレイドと同型)。
      if (atk.kind === "fsmash" && f.charId === "link") {
        if (atk.totalOverride == null) atk.totalOverride = 50 / 60;
        if (!atk.stage2Pressed && f.attackBuffer > 0 && frame >= 21 && frame < 31) {
          atk.stage2Pressed = true;
          atk.multiPress = 1;
          atk.totalOverride = 82 / 60;
          f.attackBuffer = 0;
          f.holdUsedAttack = true;
        }
        // ソードビーム (C-L6): 0% 時のみ、F17 に発射。ダメージはためで
        // 5〜13% (5 + 8×ため)、寿命 32〜40F、初速 2.4〜3.4 単位/F (換算
        // 960〜1360px/s)、角度 45°・BKB 45・KBG 15 (換算 255/0.40)。
        // UI に wave の描画しかないため kind "wave" を流用する。
        if (!atk.beamSpawned && frame >= 16 && f.damage === 0) {
          atk.beamSpawned = true;
          const c = atk.charge ?? 0;
          spawnProjectile(state, f, "wave", {
            damage: 5 + 8 * c, baseKb: 255, growthKb: 0.4,
            lift: 150, vx: f.facing * (960 + 400 * c), vy: 0, gravity: 0,
            radius: 12 + 4 * c, life: (32 + 8 * c) / 60, staleKind: "fsmash",
          });
        }
      }
      // カズヤ斜め上強 (UFD): 4 回押し。1 段目のみ総 42F。F16-29 の再押しで
      // 2 段目 (F30) が出て総 64F、F31-48 の再押しで 3 段目 (F49) が出て総 81F、
      // F50-66 の再押しで 4 段目 (F67) が出て総 100F。再押し窓は各段の判定が
      // 終わってから次段の発生まで (推測。UFD に窓の記載なし)。196C: 旧 F50/F68/101F。
      // 再押しは攻撃バッファで検出 (押しっぱなしは holdUsedAttack で弾く。
      // リンク前スマと同型)。
      if (atk.kind === "uftilt" && f.charId === "kazuya") {
        if (atk.totalOverride == null) atk.totalOverride = 42 / 60;
        const mp = atk.multiPress ?? 0;
        if (mp === 0 && f.attackBuffer > 0 && frame >= 15 && frame < 29) {
          atk.multiPress = 1; atk.totalOverride = 64 / 60;
          f.attackBuffer = 0; f.holdUsedAttack = true;
        } else if (mp === 1 && f.attackBuffer > 0 && frame >= 30 && frame < 48) {
          atk.multiPress = 2; atk.totalOverride = 81 / 60;
          f.attackBuffer = 0; f.holdUsedAttack = true;
        } else if (mp === 2 && f.attackBuffer > 0 && frame >= 49 && frame < 66) {
          atk.multiPress = 3; atk.totalOverride = 100 / 60;
          f.attackBuffer = 0; f.holdUsedAttack = true;
        }
      }
      // カズヤ斜め下強・ツナミキック (C-NEW-23。UFD・Dragdown): 1 段目のみ総 36F。
      // F12-26 の再押しで 2 段目 (F39-41) が出て総 54F。2 段目の発生 26F は
      // 2 段目アニメ開始からの値で、1 段目開始からは F26+13=F39 (Dragdown の
      // 判定 13-15F を絶対フレームに直したもの)。再押し窓は 1 段目判定終了
      // (F11) から 2 段目発生 (F26) までを表示Fで F12-26 とする (推測。UFD に
      // 窓の記載なし。リンク前スマ・斜め上強と同型のバッファ検出)。
      if (atk.kind === "dftilt" && f.charId === "kazuya") {
        if (atk.totalOverride == null) atk.totalOverride = 36 / 60;
        if ((atk.multiPress ?? 0) === 0 && f.attackBuffer > 0 && frame >= 11 && frame < 26) {
          atk.multiPress = 1; atk.totalOverride = 54 / 60;
          f.attackBuffer = 0; f.holdUsedAttack = true;
        }
      }
      // カズヤ上強 2 段目 (UFD): 1 段目のみ総 29F。F10-13 の再押しで 2 段目
      // (F14-16) が出て総 52F。2 段目の KB は未入手のため 1 段目のレガシー値
      // (240/2.8) を流用する (推測ではないが本家値ではない。注記)。
      if (atk.kind === "utilt" && f.charId === "kazuya") {
        if (atk.totalOverride == null) atk.totalOverride = 29 / 60;
        if ((atk.multiPress ?? 0) === 0 && f.attackBuffer > 0 && frame >= 9 && frame < 13) {
          atk.multiPress = 1; atk.totalOverride = 52 / 60;
          f.attackBuffer = 0; f.holdUsedAttack = true;
        }
      }
      // ファルコンパンチ: 発生 F1–11 の間に逆方向を弾くと B リバース。
      // 反転版は発生 62F / 総 117F (attackDefOf で切り替わる)。
      if (beh === "falconPunch" && !f.punchReversed && frame <= 11 &&
        ((input.left && !f.prevLeft && f.facing === 1) || (input.right && !f.prevRight && f.facing === -1))) {
        f.punchReversed = true;
        f.facing = (f.facing * -1) as 1 | -1;
      }
      // ワーロックパンチ: 発生 F1–11 の間に逆方向を弾くと反転 (ファルコンパンチと同じ枠。
      // UFD: 反転版は発生 80F / 総 127F / 地上 37% / 空中 40%。attackDefOf で切り替わる)。
      if (beh === "hammer" && f.charId === "ganondorf" && atk.kind === "neutralB" && !f.warlockReversed && frame <= 11 &&
        ((input.left && !f.prevLeft && f.facing === 1) || (input.right && !f.prevRight && f.facing === -1))) {
        f.warlockReversed = true;
        f.facing = (f.facing * -1) as 1 | -1;
      }
      // カズヤ魔人拳: 発生中 (F13 まで) に逆方向を弾くと反転する (本家: しゃがみ解除攻撃の
      // ターンアラウンド。ダメージ・KB は変わらない)。窓は発生全長 (F1–12)。
      if (atk.kind === "demonGodFist" && !f.dgfReversed && frame < 12 &&
        ((input.left && !f.prevLeft && f.facing === 1) || (input.right && !f.prevRight && f.facing === -1))) {
        f.dgfReversed = true;
        f.facing = (f.facing * -1) as 1 | -1;
      }
      // 汎用 B リバース (本家 Ultimate: 必殺ワザ発動後 4F 以内に反対方向を弾くと
      // 向きが反転し、横の運動量も反転する。SmashWiki「B-reverse」)。
      // 対象外: ファルコンパンチ / ワーロックパンチ (専用の反転枠を持つ)、
      // F.L.U.D.D. (本家で B リバース不可)。
      if (!atk.breversed && frame <= 4 &&
        (atk.kind === "neutralB" || atk.kind === "sideB" || atk.kind === "upB" || atk.kind === "downB") &&
        beh !== "falconPunch" && !(beh === "hammer" && f.charId === "ganondorf") && beh !== "fludd" &&
        ((input.left && !f.prevLeft && f.facing === 1) || (input.right && !f.prevRight && f.facing === -1))) {
        atk.breversed = true;
        f.facing = (f.facing * -1) as 1 | -1;
        f.vx = -f.vx;
      }
      // ファルコンパンチ: 空中版は開始時に上方への固定の少量の慣性 0.2 が常時付く
      // (SmashWiki「Neutral special」Timing。C-NEW-4)。1単位/F ≒ 333px/s
      // (プロジェクト内の未検証の換算。リンク回転斬り 2.4単位/F ⇔ -800px/s から推定)
      // のため 0.2 ≒ 67px/s。開始時の 1 回だけ適用する。
      if (beh === "falconPunch" && !atk.grounded && !atk.punchRiseApplied) {
        atk.punchRiseApplied = true;
        f.vy -= 67;
      }
      // ファルコンパンチ: 空中版の縦ブーストは F51 (通常版) / F60 (反転版) で
      // 一度だけ判定する (SmashWiki 同ページ。C-NEW-4)。量はスティック傾きで
      // 0.25〜0.65 単位/F (傾き 0→1)。同じ換算で 83〜217px/s。旧は入力があれば
      // いつでも固定 ±200px/s だった。傾きは input.stickY (ゲームパッド)、
      // 未指定 (キーボード) はフル傾き 1.0 として扱う。オンラインはビットパックで
      // stickY が落ちるためリモート側はフル傾きになる (既知の制限)。
      if (beh === "falconPunch" && !atk.grounded && !atk.punchBoosted) {
        const boostFrame = f.punchReversed ? 60 : 51;
        if (frame >= boostFrame - 1 && frame < boostFrame && (input.up || input.down)) {
          atk.punchBoosted = true;
          const tilt = Math.min(1, Math.max(0, Math.abs(input.stickY ?? 1)));
          const mag = (0.25 + 0.4 * tilt) * 333;
          f.vy += input.up ? -mag : mag;
        }
      }
      // スクリューアタック / ドルフィンスラッシュの無敵 (本家: スクリューは
      // 地上 3–6F / 空中 3–4F、ドルフィンは地上 4–5F / 空中 1–5F)。
      if (beh === "screwAttack") {
        const inv = atk.grounded ? [3, 6] : [3, 4];
        if (frame >= inv[0] - 1 && frame <= inv[1]) f.invuln = Math.max(f.invuln, STEP * 2);
      }
      if (beh === "dolphinSlash") {
        const inv = atk.grounded ? [4, 5] : [1, 5];
        if (frame >= inv[0] - 1 && frame <= inv[1]) f.invuln = Math.max(f.invuln, STEP * 2);
      }
      // F.L.U.D.D. の水流 (C-MA1。本家): 判定中、正面の相手を水で押し出す。
      // ダメージ 0・固定ふっとび 70・角度 0°。0.12 秒ごとに押し直す。
      // 射程は 120 + 260×ため (近似値（未確認）)。縦方向は重ならない相手には当たらない。
      // 水流は風のような押し出しのためカウンターは発動しない (noCounter)。
      if (beh === "fludd" && inActive) {
        atk.fluddPushT = (atk.fluddPushT ?? 0) - STEP;
        if ((atk.fluddPushT ?? 0) <= 0) {
          atk.fluddPushT = 0.12;
          const c = atk.charge ?? 0;
          const range = 120 + 260 * c;
          const mCx = f.x + f.w / 2;
          for (const o of state.fighters) {
            if (o === f || o.respawn > 0 || o.stocks <= 0 || o.invuln > 0) continue;
            const oCx = o.x + o.w / 2;
            const ahead = (oCx - mCx) * f.facing;
            if (ahead <= 0 || ahead > range) continue;
            if (o.y + o.h < f.y || o.y > f.y + f.h) continue;
            applyHit(state, f, o, {
              damage: 0, baseKb: 0, growthKb: 0, lift: 0,
              dir: f.facing, x: oCx, y: o.y + o.h / 2, heavy: false,
              // 水平に押す (角度 0°。F9: vyMult 0 の代わりに angleDeg 0 で水平を保つ)。
              // タンブルしにくくする (本家: 70 FKB はタンブルしない)。
              angleDeg: 0, fixedKb: d.fixedKb ?? 70, noCounter: true,
            });
          }
        }
      }
      // 風圧 (C-KR1a / K-NEW-5。本家: クルール王冠投げの手の風圧 F18-23・
      // 0%・FKV 30、カズヤ遅延〆の風圧 F2-6。FLUDD と同じ押し出しパターン。
      // 窓内で 1 回だけ発火する。射程は手の届く 90px で近似)。
      // 風圧の固定KBは技別 (NEW5/NEW6): マックDA F1-4 は 20、ジョルト F7-17 は 23。
      const windKb = (f.charId === "littlemac" && atk.kind === "dash") ? 20
        : (f.charId === "littlemac" && beh === "joltHaymaker") ? 23 : 30;
      const windbox = (f.charId === "krool" && atk.kind === "sideB" && frame >= 17 && frame < 23) ||
        (f.charId === "kazuya" && atk.kind === "jab" && f.jabStage === 11 && frame >= 1 && frame < 6) ||
        (f.charId === "littlemac" && atk.kind === "dash" && frame >= 0 && frame < 4) ||
        (f.charId === "littlemac" && beh === "joltHaymaker" && frame >= 6 && frame < 17);
      if (windbox && !atk.windboxFired) {
        atk.windboxFired = true;
        const wCx = f.x + f.w / 2;
        for (const o of state.fighters) {
          if (o === f || o.respawn > 0 || o.stocks <= 0 || o.invuln > 0) continue;
          const oCx = o.x + o.w / 2;
          const ahead = (oCx - wCx) * f.facing;
          if (ahead <= 0 || ahead > 90) continue;
          if (o.y + o.h < f.y || o.y > f.y + f.h) continue;
          applyHit(state, f, o, {
            damage: 0, baseKb: 0, growthKb: 0, lift: 0,
            dir: f.facing, x: oCx, y: o.y + o.h / 2, heavy: false,
            // 風圧は水平に押す (F9: 旧 angleDeg 361 + vyMult 0 を angleDeg 0 に。
            // 361° は空中で 38° になり上へ打ち上がるため、水平維持には 0° が要る)。
            angleDeg: 0, fixedKb: windKb, noCounter: true,
          });
        }
      }
      // ボルケーノキック吸引 (G-2。本家: ガノン上強は F6-52 に風圧があり、
      // 近くの相手を脚へ吸い込む。無ダメージで 6F ごとに再ヒットする。
      // 風圧のためヒットストゥン・ヒットラグは与えず、速度だけ引き寄せる。
      // 吸引範囲・引き寄せ速度は近似値（未確認）。脚の位置はガノンの頭上。)
      if (f.charId === "ganondorf" && atk.kind === "utilt" && frame >= 5 && frame <= 52) {
        const lastF = atk.vacuumLastF ?? -99;
        if (Math.floor(frame) - lastF >= 6) {
          atk.vacuumLastF = Math.floor(frame);
          const legX = f.x + f.w / 2;
          // G-2026-11-19: 吸引先は判定位置 (上強の判定中心 y = top + h*0.3) に
          // 合わせる。旧は頭上 30px (f.y - 30) で、被害者が判定より上へ吸われ
          // 過ぎて上強が隣接する地上の相手に空振りしていた (プローブ確認)。
          const legY = f.y + f.h * 0.3;
          for (const o of state.fighters) {
            if (o === f || o.respawn > 0 || o.stocks <= 0 || o.invuln > 0 || o.ledge) continue;
            if (o.hitstun > 0 || o.tumble) continue;
            const oCx = o.x + o.w / 2;
            const oCy = o.y + o.h / 2;
            const dx = legX - oCx;
            const dy = legY - oCy;
            const dist = Math.hypot(dx, dy);
            if (dist > 170 || dist < 1) continue;
            // 脚へ引き寄せる (350px/s)。地上の相手は横に滑り、空中の相手は
            // 上にも引かれる。風圧のため速度を直接脚方向へ向ける (6F ごとに
            // 再設定し、間は重力・空気摩擦が働く)。
            const pull = 350;
            o.vx = (dx / dist) * pull;
            o.vy = (dy / dist) * pull;
          }
        }
      }
      // ドルフィンスラッシュ: 判定中は上昇する (本家と同じく復帰ワザ)。
      // 上昇速度はワザ別 (P1: upBRiseSpeed)。
      if (beh === "dolphinSlash" && inActive) {
        f.vy = upBRiseSpeed(f, beh);
        // 角度変更 (C-M10。本家: 上昇方向を左右に角度変更できる)。
        // 方向入力で上昇が少し傾く (近似値)。
        const drift = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        if (drift !== 0) f.vx = drift * 200;
      }
      // ドルフィンスラッシュ: 判定後はしばらく滞空してから落下する
      // (C-M10。本家: 上昇後にしばらく滞空してから落下する)。
      // 判定終了後の 8F は滞空 (vy=0)。地上では滞空しない。
      if (beh === "dolphinSlash" && !inActive && frame > 11 && frame <= 20 && !f.grounded) f.vy = 0;
      // ソアリングスラッシュ (クロム上B。本家): F10-53 は上昇する (上昇速度は
      // upBRiseSpeed。-500px/s は仮置き)。F54 から下降し、下降ヒットが出る。
      // 上昇中はほぼ横移動なし (attackDefOf で moveScale 0)。
      if (beh === "soaringSlash" && frame >= 9 && frame < 53) {
        f.vy = upBRiseSpeed(f, beh);
      }
      // フレアブレードの自傷 (本家): フルチャージ時のみ、離して 10F 目に 10% の
      // 自傷ダメージ (ふっとび・ヒットストゥンはない)。1 回だけ。
      if (beh === "flareBlade" && (atk.charge ?? 0) >= 240 && frame >= 9 && !atk.flareRecoilDone) {
        atk.flareRecoilDone = true;
        f.damage += 10;
      }
      // ブレードダッシュ (本家): 方向転換は F19 まで。判定中 (F25-28) から
      // エイム方向へ突進する。地上版は端で止まる。空中版は下を押すと台をすり抜ける。
      // 18F ホールドでオクタスラッシュへ (多段 F36-50 もエイム方向へ進む)。
      // 突進速度は未確認のためラプターブーストと同値 (地上 850 / 空中 700) で近似。
      if (beh === "bladeDash") {
        // ブレードダッシュのエイムは F19 まで、オクトスラッシュは F31 まで
        // (C-2106-NEW9。本家: オクトスラッシュは F31 までエイムできる。
        // frame < N は実F F1-(N-1) まで真になるため、ブレードダッシュは < 19、
        // オクトスラッシュは < 31)。
        const aimEnd = f.octaslash ? 31 : 19;
        if (frame < aimEnd) {
          const ax = (input.right ? 1 : 0) - (input.left ? 1 : 0);
          const ay = (input.down ? 1 : 0) - (input.up ? 1 : 0);
          if (ax !== 0 || ay !== 0) {
            const len = Math.hypot(ax, ay) || 1;
            f.bladeDashAimX = ax / len; f.bladeDashAimY = ay / len;
            // U-P0-3: 汎用エイム (hitDir "aim") にも映す。
            f.aimDirX = f.bladeDashAimX; f.aimDirY = f.bladeDashAimY;
          }
        }
        if (!f.octaslash && frame >= 17 && input.special) f.octaslash = true;
        const dashing = f.octaslash ? (frame >= 24 && frame <= 50) : (frame >= 24 && frame <= 56);
        if (dashing) {
          const spd = atk.grounded ? 850 : 700;
          f.vx = f.bladeDashAimX * spd;
          f.vy = f.bladeDashAimY * spd;
          if ((atk.grounded ?? f.grounded) && f.grounded) {
            const main = mainPlatform(state);
            const cx = f.x + f.w / 2;
            if ((f.bladeDashAimX < -0.1 && cx <= main.x + f.w / 2) || (f.bladeDashAimX > 0.1 && cx >= main.x + main.w - f.w / 2)) {
              f.vx = 0;
            }
          }
          if (!f.grounded && f.bladeDashAimY > 0.5) f.dropThrough = Math.max(f.dropThrough, 0.3);
        }
      }
      // ロボバーナー (本家): 燃料がある間だけ上昇する。B を離すか燃料が切れると終了し、
      // 無力化にならない (空中攻撃・空中回避・再使用が可能)。地上発動時は F2-4 無敵・
      // F1-24 つかみ無効。上昇速度 -500px/s は未確認の仮置き (TODO)。
      if (beh === "roboBurner") {
        if (inActive) {
          // P1: 燃料は本家 143F (2.38 秒)。旧は 60F (1.0 秒) で切れていた。
          // robFuel は秒単位 (1.0 = 60F 分) のため、1 ティックあたり
          // STEP * (60/143) だけ減らす (286 ティック = 143F で枯渇)。
          f.robFuel = Math.max(0, f.robFuel - STEP * (60 / 143));
          if (f.robFuel <= 0) {
            f.attack = null;
          } else if (frame > 10 && !input.special) {
            // B を離したらバーナーを止める (本家: ボタンで制御)。
            f.attack = null;
          }
          // 地上発動時の無敵・つかみ無効 (UFD: 地上 F2-4 無敵・F1-24 つかみ無効)。
          if (atk.grounded) {
            if (frame >= 1 && frame <= 4) f.invuln = Math.max(f.invuln, 0.05);
            if (frame >= 0 && frame <= 24) f.grabImmune = Math.max(f.grabImmune, 0.05);
          }
        }
      }
      // ジョーカー 反逆の守り (本家): B を押し続けると最大 60F まで構えが延びる。
      // 最小使用は総 52F。構えが延びると totalOverride で技全体が延びる。
      if (beh === "rebelsGuard" && input.special && frame >= 2 && frame < 59) {
        atk.totalOverride = (frame + 33) / 60;
      }
      // アームローター (本家): 連打で多段が増える (最大 5 連打・総 107F)。
      // B の再押しごとに 1 段追加し、〆と総Fを 5F ずつ延ばす。
      // hits と反射窓は attackDefOf が armRotorMash から組み立てる。
      if (beh === "armRotor" && input.special && !f.prevSpecial && frame >= 12 && frame <= 37) {
        const m = Math.min(5, (f.armRotorMash ?? 0) + 1);
        f.armRotorMash = m;
        atk.totalOverride = (m === 5 ? 107 : 85 + 5 * m) / 60;
      }
      // ジョーカー グラップリングフック (本家):
      // 地上版はコマンドつかみ式の投げ (11%・78°)。投げは
      // executeCommandGrabThrow で行う。2106 決着 (S-2511-NEW6): 地上投げの
      // 技全体の総Fは UFD 59F・KH FAF 60 で、xcord の def 総 59F と一致する
      // ため総Fの変更は不要。KH の FAF 29 は投げ部分 (サブアクション) の
      // FAF。旧コメントの「UFD 23 は後隙」は誤りで、23 は空中グラップリング
      // アタック行の後隙 (総 28F − 発生 5F) との混同。投げはキャリー 5F 後に
      // 実行される。投げ成功時も技全体は 59F のまま。
      if (beh === "grapplingHook" && !f.arsene && (atk.grounded ?? f.grounded) && inActive && !f.commandGrab && !atk.hits) {
        const gv = tryCommandGrabConnect(f, state, d.radius, 5 / 60);
        if (gv) {
          // 掴みヒット自体にダメージはない (投げで 11%)。applyHit は通さない。
          // 投げ後に inActive の残りで再掴みしないよう hits を立てる
          // (tryCommandGrabConnect はヒットストゥンを見ないため。2026-11-21
          // プローブで 2 回投げ (22%) を検出)。
          atk.hits = true;
        }
      }
      if (beh === "grapplingHook" && !f.arsene && (atk.grounded ?? f.grounded) && f.commandGrab && f.commandGrab.carryT <= 0) {
        executeCommandGrabThrow(state, f);
      }
      // 空中版: つかめず攻撃 5% F20-23 + F12 からテザーで崖につかまる。
      if (beh === "grapplingHook" && !f.arsene && !(atk.grounded ?? f.grounded) && inActive && !atk.hits && frame >= 19 && frame < 23) {
        const hookVictim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && o.grabbedBy == null && o.swallowed == null);
        if (hookVictim) {
          const hookCx = f.x + f.w / 2;
          const hookCy = f.y + f.h * 0.5;
          if (circleHitsBox(hookCx, hookCy, d.radius, hookVictim)) {
            // tempo P0-3: 空中版の 5% ヒットも命中率に数える。
            if (!atk.hits) f.attacksHit += 1;
            atk.hits = true;
            applyHit(state, f, hookVictim, {
              damage: 5, baseKb: 460, growthKb: 1.48, lift: 120,
              dir: f.facing, x: hookCx, y: hookCy, heavy: false,
              angleDeg: 55, staleKind: "upB",
            });
          }
        }
      }
      if (beh === "grapplingHook" && !f.arsene && !(atk.grounded ?? f.grounded) && frame >= 11 && !f.tether) {
        // テザー (本家): F12 から崖につかまる。サムスのテザーと同じ到達範囲
        // (横 220px・縦 160px。ジョーカーの到達範囲は未確認のためサムス流用。TODO)。
        const main = mainPlatform(state);
        if (main) {
          const edgeX = f.x + f.w / 2 < main.x + main.w / 2 ? main.x : main.x + main.w;
          const edgeY = main.y;
          const dx = Math.abs((f.x + f.w / 2) - edgeX);
          const dy = Math.abs((f.y + f.h * 0.5) - edgeY);
          if (dx <= 220 && dy <= 160) {
            f.tether = { t: 0, tx: edgeX, ty: edgeY };
          }
        }
      }
      // アルセーヌ版 反逆の翼 (本家): 攻撃判定なし。F1-25 に上昇する。
      // 無敵は上の invuln 欄 (F1-25 地上 / F3-25 空中) で付ける。
      if (beh === "grapplingHook" && f.arsene && frame >= 0 && frame < 25) {
        f.vy = upBRiseSpeed(f, beh);
      }
      // ファルコンダイブ (コマンドつかみ): 判定中は上昇しながら前方の相手を掴む。
      // 掴みヒットは 5%。投げ 13% は executeCommandGrabThrow で行う。
      if (beh === "falconDive" && inActive && !f.commandGrab) {
        f.vy = upBRiseSpeed(f, beh);
        const v = tryCommandGrabConnect(f, state, d.radius, FALCON_DIVE_CARRY_F / 60);
        if (v) {
          applyHit(state, f, v, {
            damage: 5, baseKb: 0, growthKb: 0, lift: 0,
            dir: f.facing, x: f.x + f.w / 2, y: f.y + f.h * 0.5,
            heavy: false, noInterrupt: true, staleKind: "upB",
          });
        }
      }
      if (beh === "falconDive" && f.commandGrab) {
        // F-NEW-1: 掴んだら上昇を継続し、固定時間で空中爆発投げ。
        // 地面まで運ばない (旧: 判定窓を過ぎると vy=600 で落下し着地で投げ)。
        f.vy = upBRiseSpeed(f, beh);
        if (f.commandGrab.carryT <= 0) {
          executeCommandGrabThrow(state, f);
        }
      }
      // デビルフィストの自動突進 (K-DF1。本家: 前方へ突進してパンチする。
      // 空中版もわずかに前進する)。発生中 (F1-15) に前方へ進み、判定開始
      // (F16) と同時に地上では止まる (UFD「Hitting a shield stops him」)。
      // 速度は出典に数値がないため、ラプターブーストと同値 (地上 850 /
      // 空中 700px/s) で近似する。要プローブ検証 (下記)。
      if (beh === "devilFist" && atk.t < d.startup) {
        f.vx = f.facing * (atk.grounded ? 850 : 700);
      } else if (beh === "devilFist" && atk.grounded && atk.t >= d.startup && atk.t < d.startup + STEP) {
        f.vx = 0;
      }
      // ラプターブースト: 判定中は前方へ突進する。触れた相手には 6F 後に
      // ヒットが出る (本家と同じ)。地上版は上に跳ね上げ、空中版はメテオ。
      if (beh === "raptorBoost" && inActive && !atk.raptorHit && !atk.hits) {
        f.vx = f.facing * (atk.grounded ? 850 : 700);
        if (!atk.grounded) f.vy = 400;
        const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0);
        if (victim) {
          const center = hitboxCenter(f, d);
          if (circleHitsBox(center.x, center.y, d.radius, victim)) {
            atk.raptorHit = true;
            atk.raptorHitAt = atk.t + 6 / 60;
            atk.raptorVictim = victim.id;
          }
        }
      }
      if (beh === "raptorBoost" && atk.raptorHit && atk.t >= (atk.raptorHitAt ?? 0)) {
        atk.raptorHit = false;
        if (!atk.hits) f.attacksHit += 1;
        atk.hits = true;
        // ヒット時後隙 (C-NEW-3): 空中版はヒット確定時刻 (raptorHitAt) ＋39F
        // (UFD「39 endlag on hit」。割り込み可 45 − ヒット F6 ＝ 39。遅い到達でも
        // ヒット時刻基準で 39F の後隙があるため、技開始からの固定 44F は誤り)。
        // 地上版は本家も固定総 27F (Dragdown。UFD 数えで 28F) のため 28F のまま。
        // 総Fの上書きは attackDefOf の代わりに totalOverride で行う。
        atk.totalOverride = atk.grounded ? 28 / 60 : ((atk.raptorHitAt ?? atk.t) + 39 / 60);
        // 接触時に掴んだ相手に出す (距離の再判定はしない。突進で通り過ぎた
        // 後でも当たる — 本家は接触でヒットが確定する)。
        const victim = state.fighters.find((o) => o.id === atk.raptorVictim && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0);
        if (victim) {
          const center = hitboxCenter(f, d);
          const vInput = inputs[victim.id - 1] ?? EMPTY_INPUT;
          applyHit(state, f, victim, {
            damage: d.damage, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
            dir: f.facing, x: center.x, y: center.y, heavy: true,
            crouch: victim.grounded && !!vInput.down,
            hitlagMult: d.hitlagMult ?? 1,
            // 地上版は桜井角度 361° (FightCore 確認。F9: 旧 vyMult 2.0 の代わり。
            // 低 KB は 0° で滑走し、高 KB は 38° で打ち上がる)。空中版はメテオ。
            angleDeg: atk.grounded ? 361 : undefined,
            spike: !atk.grounded,
            effect: d.effect ?? (d.electric ? "electric" : undefined),
            // ラプターブースト (地上) のヒットストゥン補正 +3F (S-HM1。本家 Hitstun 表)。
            // 空中版 (メテオ) には補正なし。
            hitstunMod: atk.grounded ? 3 : undefined,
            staleKind: "sideB",
          });
        }
      }
      // ファルコンキック: 地上版は前方へ、空中版は斜め下へ突進する。
      if (beh === "falconKick" && inActive) {
        f.vx = f.facing * (atk.grounded ? 780 : 600);
        if (!atk.grounded) {
          // C-NEW-22: 空中版の壁跳ね返り (本家 SmashWiki「Falcon Kick」: 壁に当たると
          // 跳ね返って上昇する。終了硬直も大きい)。次の位置で固体足場の側面に食い込む
          // なら反転する。上面に立っている場合 (f.y + f.h <= p.y + 8) は対象外
          // (下の壁衝突処理と同じ閾値)。跳ね返り後は vy=500 の下降リセットをせず
          // 重力任せにする (kickBounced)。上昇量 -600 は出典なしの近似
          // (SmashWiki は「上昇する」とのみ。ジャンプ初速の約 7 割)。
          if (!atk.kickBounced) {
            const nextX = f.x + f.vx * STEP;
            for (const p of state.platforms) {
              if (p.oneWay) continue;
              if (!(f.y + f.h > p.y + 8 && f.y < p.y + p.h)) continue;
              const hitWall = (f.facing > 0 && f.x + f.w <= p.x && nextX + f.w > p.x)
                || (f.facing < 0 && f.x >= p.x + p.w && nextX < p.x + p.w);
              if (!hitWall) continue;
              f.facing = f.facing > 0 ? -1 : 1;
              f.vx = f.facing * 600;
              f.vy = -600;
              atk.kickBounced = true;
              break;
            }
          }
          if (!atk.kickBounced) f.vy = 500;
        }
      }
      // ヨッシーボム: F7 で小さく跳び、跳びのヒット (4%) を出す。地上版のみ。
      // 空中版は跳ばない (本家 UFD: 空中版のダメージは落下 12% / 星 4% のみで
      // 上昇ヒットはない)。落下中は急降下気味に落ち、地上版 F27 / 空中版 F19
      // から落下ヒットが出る。
      if (beh === "yoshiBomb" && atk.grounded && frame >= 6 && frame < 8 && !atk.spawned) {
        atk.spawned = true;
        // 跳び (約56px)。本家 UFD の総 77F と着地隙 39F から逆算すると、
        // 地上版は F38 ごろに着地する (F38 + 着地隙 39F = F77)。-434 だと
        // 頂点 F22.5・着地 F38 になり、F27 には落下中 (vy>0) で落下ヒットが出る。
        // 旧 jumpVel*1.18 (約289px・頂点 F42) は大きすぎ落下ヒットが F27 に
        // 出ず F69 まで遅れ、空中版は 0 ダメージだった (196M 診断)。-240 は
        // 逆に小さすぎ (約17px・着地 F24) で F27 より前に着地してしまった。
        f.vy = -434;
        f.grounded = false;
        f.groundPlatform = -1;
        for (const o of state.fighters) {
          if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0) continue;
          const dx = o.x + o.w / 2 - (f.x + f.w / 2);
          // ホップヒットの判定は円 vs ハートボックス (196Z3 §28)。
          // 旧「中心間 48px」は隣接する中心間 53px (ヨッシー w52 + マリオ w54
          // の半幅和) より短く、幾何学的に絶対に当たらなかった (§46D と同根)。
          // 相手の体の端 (中心から 26px) まで届くよう円 vs 箱にする。
          if (circleHitsBox(f.x + f.w / 2, f.y + f.h * 0.5, 48, o)) {
            applyHit(state, f, o, {
              damage: 4, baseKb: 200, growthKb: 2.0, lift: 60,
              // ホップは真上にポップアップさせる (196Z3 §28)。横に飛ばすと
              // 落下ヒット (半径 48px) の圏外に逃げ、15% が当たらなくなる。
              // 本家もホップはセットアップで、落下ヒットが本命。
              angleDeg: 90,
              dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y + f.h * 0.5,
              heavy: false, staleKind: "downB",
            });
          }
        }
      }
      // S-2106-23(d): ヨッシーボム落下中はすり抜け足場をすり抜ける (本家 SmashWiki「Platform」)。
      // 落下中は毎ティック dropThrough を立てる (着地判定で足場を無視する)。
      if (beh === "yoshiBomb" && !f.grounded && f.vy > 0) { f.fastFall = true; f.dropThrough = Math.max(f.dropThrough, 0.25); }
      if (beh === "yoshiBomb" && !atk.hits && frame >= (atk.grounded ? 26 : 18) && !f.grounded && f.vy > 0) {
        const center = { x: f.x + f.w / 2, y: f.y + f.h };
        const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0);
        if (victim && circleHitsBox(center.x, center.y, d.radius, victim)) {
          if (!atk.hits) f.attacksHit += 1;
          atk.hits = true;
          // S-SH6: ヒップドロップ (下降ヒット) のシールド削りは +10
          // (本家 Shield damage 表。着地爆発は別経路で +0 のまま)。
          applyHit(state, f, victim, {
            damage: atk.grounded ? 15 : 12, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
            dir: f.facing, x: center.x, y: center.y, heavy: true, staleKind: "downB", shieldBonus: 10,
          });
        }
      }
      // タマゴ産み (NEW_CHARS N7): 接続窓 19–22F に前方の相手を飲み込む。
      // 成功するとタマゴ化し、総 62F。空振りは総 41F。
      if (beh === "eggLay" && inActive && !atk.eggHit && !f.swallowing) {
        const victim = state.fighters.find(
          (o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge && o.grabbedBy == null && o.swallowed == null && o.buried <= 0,
        );
        if (victim) {
          const dx = victim.x + victim.w / 2 - (f.x + f.w / 2);
          const dy = victim.y - f.y;
          if (Math.abs(dx) < 70 && Math.abs(dy) < 60 && Math.sign(dx) === f.facing) {
            // 飲み込みダメージ 7% (本家と同じ)。タマゴ化タイマーは
            // 100+%×1.8F (被害者の蓄積%は 7% を加えた後の値)。
            victim.damage = Math.min(999, victim.damage + 7 * v1DamageMult(state));
            f.dealt += 7 * v1DamageMult(state);
            f.dealtRaw += 7;
            victim.taken += 7 * v1DamageMult(state);
            state.hitEvents.push({
              attacker: f.id, victim: victim.id, damage: 7, x: victim.x + victim.w / 2, y: victim.y, kb: 0, heavy: false,
            });
            victim.swallowed = { by: f.id, t: 1.6, egg: true, eggT: (100 + victim.damage * 1.8) / 60 };
            f.swallowing = victim.id;
            victim.attack = null;
            victim.smashCharge = null;
            atk.eggHit = true;
            atk.totalOverride = 62 / 60;
          }
        }
      }
      if (beh === "eggLay" && !atk.eggHit && frame > 22 && atk.totalOverride == null) {
        atk.totalOverride = 41 / 60;
      }
      // 0506 NEW6: タマゴ産み成功後のヨッシー無敵は本家「Egg-lay throw:
      // Intangibility 7–29F」(SmashWiki「Yoshi (SSBU)/Neutral special」)。
      // 投げ開始＝つかみ成立 (技F19–22) なので技F26–51 に相当。旧 invuln=0.5秒
      // の一律無敵は削除し、この窓だけ毎ティック付与する (wgf 等と同じ流儀)。
      // 写像は ±3F の不確かさあり (つかみ成立Fにより 26–48 / 29–51 のどちらか)。
      if (beh === "eggLay" && atk.eggHit && frame >= 26 && frame <= 51) {
        f.invuln = Math.max(f.invuln, 0.05);
      }
      // タマゴ転がし (NEW_CHARS N5): 転がりながら加速する (0.9 → 4.0 単位/F)。
      // 崖際では止まる (崖へ向かって操舵すれば落ちる)。ジャンプは 1 回まで。
      if (beh === "eggRoll") {
        if (!f.eggRoll) f.eggRoll = { t: 0, speed: 0.9, jumps: 1, hitAt: {} };
        const er = f.eggRoll;
        er.t += STEP;
        // 0506 NEW13: +0.025/ティック (120Hz) = +0.05/F。定義コメントの
        // +0.05/F と一致するため値は変えない (ティック単位とフレーム単位の混同に注意)。
        er.speed = Math.min(4.0, er.speed + 0.025);
        const sdir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        if (sdir !== 0 && sdir !== f.facing) f.facing = sdir as 1 | -1;
        const main = mainPlatform(state);
        const atEdge = f.grounded && ((f.facing === 1 && f.x + f.w >= main.x + main.w - 4) || (f.facing === -1 && f.x <= main.x + 4));
        if (atEdge && sdir !== f.facing) {
          f.vx = 0;
        } else {
          f.vx = f.facing * er.speed * 350;
        }
        if (er.jumps > 0 && input.jump && !f.prevJump) {
          er.jumps -= 1;
          f.vy = char.jumpVel * 0.7;
          f.grounded = false;
          f.groundPlatform = -1;
        }
        // 接触ダメージ 10+速度 (0.3 秒に 1 回まで)。当たると速度が 1 下がる (最低 0.9)。
        for (const o of state.fighters) {
          if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0) continue;
          if (state.fightTime < (er.hitAt[o.id] ?? 0)) continue;
          const odx = o.x + o.w / 2 - (f.x + f.w / 2);
          const ody = o.y + o.h / 2 - (f.y + f.h / 2);
          if (Math.abs(odx) < 60 && Math.abs(ody) < 80) {
            const rollDmg = Math.round(10 + er.speed);
            er.hitAt[o.id] = state.fightTime + 0.3;
            er.speed = Math.max(0.9, er.speed - 1);
            applyHit(state, f, o, {
              damage: rollDmg, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
              dir: f.facing, x: f.x + f.w / 2, y: f.y + f.h * 0.5,
              heavy: false, staleKind: "sideB",
            });
          }
        }
        // 必殺ボタン再押し・シールドで転がりをやめる (本家と同じ)。
        // 必殺バッファ (P1) で拾う (少し早い再押しも 10F を過ぎれば止まる)。
        const eggRollSpecialCancel = f.specialBuffer > 0 && frame > 10;
        if (eggRollSpecialCancel || (input.shield && !f.prevShield)) {
          if (eggRollSpecialCancel) { f.specialBuffer = 0; f.holdUsedSpecial = true; }
          f.eggRoll = null;
          f.attack = null;
        }
      }

      // 上昇系: 判定中は上昇し続ける。復帰を成立させるため上昇速度を上げる
      // (旧 -640 だと上昇量が ~190px しかなく、下ブラストゾーンまで届かなかった)。
      // ただし地上版スピン (リンク回転斬り・クッパ旋回要塞・DKスピニングコング) は
      // その場で回転し、上昇しない。クルールのプロペラパックは地上でも上昇する (本家と同じ)。
      const rising =
        isRise && inActive &&
        !((beh === "spinAttack" || beh === "fortress") && atk.grounded) &&
        !(beh === "spinningKong" && f.charId === "donkeyKong" && atk.grounded);
      // 上昇速度はワザ別: DK のスピニングコングは判定窓が 59F と長く、汎用の
      // -800 だとフル復帰 (ジャンプ + 2段ジャンプ + 上B) で上ブラストを越えて
      // しまう。-550 に抑えると深い位置からの復帰は維持しつつ
      // 上ブラストを越えない (判定中の上昇 + 終了後の慣性上昇を合わせても
      // 上ブラストに届かない)。クルールのプロペラパックは -430 (2026-11-15
      // 不満4点ラウンドで実測調整: -600 だと 2段ジャンプ併用で上ブラストを
      // 越えて自滅する。-430 (総上昇 643px) だとフル復帰は全 9 ステージ生存
      // (戦場の最高足元 -431・余裕 49px)、2段ジャンプ併用の運搬で 0%・150% の
      // 被害者とも上ブラストで死に、クルールは生存。地上のみの運搬は 150% でも
      // 足元 -386 まで (死なない) が、上昇量をさらに上げると復帰の自滅と両立
      // しないため -430 が上限 (-450 だと復帰余裕は 15px しかなく、上昇中に
      // 上Bを出すと自滅しかねない)。判定は足元ベース (f.y + f.h < blast.top)。
      // 運搬で被害者をさらに高く上げるには吸引の位置制御の変更が必要 (別途)。
      // 上昇速度はワザ別 (P1: upBRiseSpeed に集約。DK −550・クルール −430 は
      // 上記の実測調整値、その他は −800)。
      const riseSpeed = upBRiseSpeed(f, beh);
      if (rising) f.vy = riseSpeed;
      // U-P0-1 (P1-2): クルールのプロペラパックは発生中 (F1-10) に重力で約 15px
      // 落下する (本家は発生中も上昇慣性を保つ)。発生中だけ重力を打ち消し、
      // 入力時の運動量 (ジャンプの上昇・落下速度) をそのまま保つ。
      // (ファイアフォックスのため中と同じく、物理ブロックの重力加算を差し引く)。
      if (beh === "spinningKong" && f.charId === "krool" && atk.t < d.startup) {
        f.vy -= GRAVITY * char.gravity * STEP;
      }
      // C-KAZ3: デビルウィングは本家では上昇中に左右へ動ける (SmashWiki: "he can
      // move left or right while flying")。上昇中のみ水平入力で空中速度まで寄せる。
      if (beh === "devilWings" && rising) {
        const dirH = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        const spdH = WALK_SPEED * char.airSpeed;
        f.vx = approach(f.vx, dirH * spdH, (char.airAccel ?? AIR_ACCEL) * STEP);
      }
      // ---- キャラ別上Bの違い (本家準拠) ----
      // マリオのスーパージャンプパンチ: 発生 3〜6F は無敵 (本家と同じ)。
      // 終端は < (狭義)。atk.t <= 6/60 は atk.t が 6/60 にちょうど一致するティック
      // (表示F7 第1サブ) を含み無敵が 1F 延びる (inActive と同型の漏れ)。
      if (beh === "punchRise" && f.charId === "mario" && atk.t >= 2 / 60 && atk.t < 6 / 60) {
        f.invuln = Math.max(f.invuln, 0.05);
      }
      // マリオの上スマッシュ: 頭部無敵 9-12F (C-MA13。本家)。
      // エンジンに部位無敵がないため、全身無敵で近似する (SJP の無敵と同じ扱い)。
      // 終端は < (狭義)。atk.t <= 12/60 は表示F13 第1サブを含む (punchRise と同型)。
      if (atk.kind === "usmash" && f.charId === "mario" && atk.t >= 8 / 60 && atk.t < 12 / 60) {
        f.invuln = Math.max(f.invuln, 0.05);
      }
      // カービィのファイナルカッター: 技中は着地時の衝撃波を待つ。
      // 技が終わってから着地した場合も波を出すため、フラグは着地まで残す。
      if (beh === "finalCutter") f.cutterPending = true;
      // リンクの回転斬り (地上): その場で回転 (上昇しない)。
      if (beh === "spinAttack" && atk.grounded && inActive) {
        f.vx = approach(f.vx, 0, 3000 * STEP);
      }
      // DKのスピニングコング (地上): 前進しながら回転。空中: 左右に操縦できる。
      if (beh === "spinningKong" && f.charId === "donkeyKong" && inActive) {
        const sdir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        if (atk.grounded) {
          f.vx = approach(f.vx, (sdir !== 0 ? sdir : f.facing) * 380, 3000 * STEP);
        } else if (sdir !== 0) {
          f.vx = approach(f.vx, sdir * 520, 2600 * STEP);
        }
      }
      // スティーブのエリトラ (本家 §2): 始動時に方向を固定し、ロケットで加速して滑空する。
      // 方向は押している方向そのもの (上＋前なら斜め上前。上のみなら真上、前のみなら
      // 真横、無入力なら向いている方向)。向き (facing) ではなく入力で決まる。
      // 滑空は攻撃が終わった後も続く (下の「エリトラ滑空の継続」で処理する)。
      if (beh === "elytra" && !atk.spawned) {
        atk.spawned = true;
        const dxIn = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        const dyIn = (input.down ? 1 : 0) - (input.up ? 1 : 0);
        // 上のみ・下のみのときは真上・真下 (向きは混ぜない)。無入力のときだけ
        // 向いている方向へ。斜め入力は正規化する。
        let rawDx = dxIn;
        let rawDy = dyIn;
        if (rawDx === 0 && rawDy === 0) { rawDx = f.facing; rawDy = 0; }
        const len = Math.hypot(rawDx, rawDy) || 1;
        f.steveElytraDir = { x: rawDx / len, y: rawDy / len };
        // U-P0-6/P1-10: 汎用エイム (hitDir "aim") にも映す。
        f.aimDirX = f.steveElytraDir.x; f.aimDirY = f.steveElytraDir.y;
        f.steveElytraT = STEVE_ELYTRA_DURATION;
        f.steveFreefall = false;
      }
      if (beh === "elytra") {
        f.steveElytraT = Math.max(0, f.steveElytraT - STEP);
        const dir = f.steveElytraDir ?? { x: f.facing, y: 0 };
        if (atk.t < STEVE_ELYTRA_ROCKET_T) {
          // ロケット加速 (最初の 21F)。本家は花火ロケットで任意の方向へ加速する。
          // P1-10: ロケット中はエイムを更新可能にする。上+B の入力ではスティックが
          // 上を向いているため、発動ティックだけでは真横・真下を狙えない。ロケット
          // 中に方向を押し直せば横・下へ飛べる。無入力なら発動時の方向を維持する。
          // 判定窓 (F23-) はロケット終了後のため、エイム更新は判定に影響しない。
          const rdxIn = (input.right ? 1 : 0) - (input.left ? 1 : 0);
          const rdyIn = (input.down ? 1 : 0) - (input.up ? 1 : 0);
          let rdir = dir;
          if (rdxIn !== 0 || rdyIn !== 0) {
            const rlen = Math.hypot(rdxIn, rdyIn) || 1;
            f.steveElytraDir = { x: rdxIn / rlen, y: rdyIn / rlen };
            f.aimDirX = f.steveElytraDir.x; f.aimDirY = f.steveElytraDir.y;
            rdir = f.steveElytraDir;
          }
          f.vx = rdir.x * 900;
          f.vy = rdir.y * 900;
        } else {
          // 滑空: 発射方向に進み、左右の操舵で曲がれる (本家 §2)。
          // 前滑空は速く (760)、上・斜め上は少し遅い (520)。
          const glideSpd = dir.y === 0 ? 760 : 520;
          const steerX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
          const targetVx = steerX !== 0 ? steerX * glideSpd : dir.x * glideSpd;
          f.vx = approach(f.vx, targetVx, 2600 * STEP);
          if (dir.y < 0) {
            // 上滑空: 徐々に失速して落下に転じる (近似値（未確認）)。
            const elapsed = STEVE_ELYTRA_DURATION - f.steveElytraT;
            f.vy = Math.min(300, -520 + 420 * elapsed);
          } else if (dir.y > 0) {
            // 下滑空: 斜め下へ急降下する。
            f.vy = 560;
          } else {
            // 前滑空: 横へ進みながらゆっくり沈む。上入力で少し上がり、下入力で沈む (本家 §2)。
            f.vy = 40 + (input.up ? -160 : input.down ? 200 : 0);
          }
        }
        // 固体に当たると自由落下 (本家 §2)。時間切れでも外れて自由落下する。
        if (wallSide(f, state) !== 0 || steveHitsCeiling(f, state)) {
          f.steveElytraT = 0;
          f.steveElytraDir = null;
          f.steveFreefall = true;
        } else if (f.steveElytraT <= 0) {
          f.steveElytraDir = null;
          f.steveFreefall = true;
        }
      }
      // クッパの旋回要塞 (地上): その場で回転しつつ前後に移動できる。
      if (beh === "fortress" && atk.grounded && inActive) {
        const sdir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        if (sdir !== 0) f.vx = approach(f.vx, sdir * 300, 2600 * STEP);
      }
      // クッパの旋回要塞 (空中): B 連打でさらに上昇 (本家の B 連打と同じ)。
      // 必殺バッファ (P1) で拾う (1 回の連打 = 1 回のブースト)。
      if (beh === "fortress" && !atk.grounded && inActive && f.specialBuffer > 0) {
        f.specialBuffer = 0;
        f.holdUsedSpecial = true;
        atk.boost = Math.min(0.36, (atk.boost ?? 0) + 0.12);
      }
      if (beh === "fortress" && !atk.grounded && (atk.boost ?? 0) > 0 && atk.t >= d.startup + d.active - 1 / 60) {
        f.vy = -800;
        atk.boost = (atk.boost ?? 0) - STEP;
      }
      // ガノンドロフのダークダイブ (本家 §14-4・MOVE_ASSIGN P1-17): つかみ窓 F14–28 で
      // 近くの相手を掴んで運び、掴み+17F で〆 (9.0%)、掴み+40F で終了 (UFD)。
      // 合計は多段 1.9%×4 + 〆 9.0% = 16.6%。つかみは commandGrab で管理し、
      // 運びの配置は grabbedBy 経路 (上に重ねる) で行う。
      // 〆の 9.0% は UFD の値。Dragdown は 8.0% とする (未解決のため 9.0% を使う)。
      // 本家に「掴み接続時の 7%」は存在しない (7% は外したときのアッパーのみ)。
      // 旧: 掴み時に 7% を与えていた (誤り) + ループ 5 回 (本家は 4 回) で合計 26.2% になっていた。
      if (beh === "darkDive" && inActive) {
        const ddFrame = (atk.t + 1e-9) * 60;
        if (!f.commandGrab && ddFrame >= 14 && ddFrame < 28) {
          const grabbed = tryCommandGrabConnect(f, state, 72, 10);
          if (grabbed) {
            // 掴み成立フレームを記録し、〆 (掴み+17F) と終了 (掴み+40F) を決める。
            atk.ddGrabFrame = ddFrame;
            atk.totalOverride = (ddFrame + 40) / 60;
          }
        }
        // 〆 (掴み+17F): 頂点ではなく掴みから 17F 後に爆発させる (本家 UFD)。
        if (f.commandGrab && atk.ddGrabFrame != null && !atk.ddFinisherDone && ddFrame - atk.ddGrabFrame >= 17) {
          atk.ddFinisherDone = true;
          explodeDarkDive(state, f);
        }
        const victim = f.commandGrab ? state.fighters.find((o) => o.id === f.commandGrab!.target) : undefined;
        if (victim && victim.stocks > 0 && victim.respawn <= 0) {
          // 多段ヒット: 上昇中に 4F ごとに 1.9% (最大 4 回。本家 1.9%×4)。
          // 運んでいる相手にだけ当たる。KB は比率法 (BKB 50／KBG 100 → 363／1.47)。
          const hits = atk.hitIdx ?? 0;
          if (hits < 4 && atk.t - (atk.lastHitAt ?? -1) >= 4 / 60) {
            atk.lastHitAt = atk.t;
            atk.hitIdx = hits + 1;
            applyHit(state, f, victim, {
              damage: 1.9, baseKb: 363, growthKb: 1.47, lift: 60,
              dir: f.facing, x: f.x + f.w / 2, y: f.y, heavy: false, noInterrupt: true,
              effect: d.effect ?? (d.electric ? "electric" : undefined),
            });
            // tempo P0-3: ダークダイブの多段チックも命中率に数える (1 技につき 1 回)。
            if (!atk.hitCounted) { atk.hitCounted = true; f.attacksHit += 1; }
            // 掴まれた相手のヒットラグは消す。掴まれた側は grabbedBy 経路で
            // 運び配置されるが、ヒットラグ中は相手の tick が止まって配置が
            // 走らず、運びが遅れて見えるため。攻撃側 (ガノン) のヒットラグは残す。
            victim.hitlag = 0;
          }
        }
        // 外したときの 7% アッパー (F34–36): 掴めなかった場合だけ出る。
        // 掴み成功後に〆で commandGrab が解放されても出ないよう、
        // ddGrabFrame が立っている (掴みが成立した) 場合は出さない。
        if (!f.commandGrab && atk.ddGrabFrame == null && !atk.hits && ddFrame >= 34 && ddFrame < 37) { // G-1: 窓 F34-36 (旧 F34-35)。
          const other = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0);
          if (other) {
            const center = hitboxCenter(f, d);
            if (circleHitsBox(center.x, center.y, d.radius, other)) {
              if (!atk.hits) f.attacksHit += 1;
              atk.hits = true;
              applyHit(state, f, other, {
                damage: 7, baseKb: 464, growthKb: 3.06, lift: 200, // G-1: 比率法 464/3.06 (旧 260/2.8)。
                dir: f.facing, x: center.x, y: center.y, heavy: false,
                // 空振りアッパーは角度 70° (F9: 旧 vyMult 2.0 の代わりに角度で表現する)。
                angleDeg: 70,
                staleKind: atk.kind,
              });
            }
          }
        }
      }
      // ファイアフォックス: ため中は静止、発射後は狙った方向へ。
      // F-NEW-8 (本家): ため開始時の横速度を 0.8 倍で保持し、ため開始から
      // 12F は重力なし、その後はため中重力 0.015 (本体重力 0.23 の約 1/15)
      // でごく緩やかに落下する。旧はため中 vx=0・vy=0 の完全静止だった。
      // 注意: 物理ブロックは攻撃進行の後で毎ティック全重力を加算するため、
      // ここでは物理加算を打ち消す分を差し引いておく (F12 未満は vy=0 維持、
      // F12 以降は (0.015/0.23) 倍の重力だけ加速する)。
      if (beh === "firefox" && atk.t < d.startup) {
        if (atk.chargeStartVx == null) atk.chargeStartVx = f.vx * 0.8;
        f.vx = atk.chargeStartVx;
        const gFull = GRAVITY * char.gravity;
        if (atk.t * 60 < 12) {
          f.vy = -gFull * STEP;
        } else {
          f.vy += (gFull * (0.015 / 0.23) - gFull) * STEP;
        }
      }
      if (beh === "firefox" && inActive) {
        if (atk.dirX == null) {
          let dirX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
          let dirY = input.down ? 1 : input.up ? -1 : 0;
          if (dirX === 0 && dirY === 0) dirY = -1;
          const len = Math.hypot(dirX, dirY) || 1;
          atk.dirX = dirX / len;
          atk.dirY = dirY / len;
          // U-P0-6: 汎用エイム (hitDir "aim"。ダッシュ段用) にも映す。
          f.aimDirX = atk.dirX; f.aimDirY = atk.dirY;
        }
        // S-2106-23(d): ファイアフォックス発射中 (下向き) はすり抜け足場を
        // すり抜ける (本家 SmashWiki「Platform」。フォックスの上Bのみ対象)。
        if ((atk.dirY ?? 0) > 0) f.dropThrough = Math.max(f.dropThrough, 0.25);
        // ファイアフォックス (C-F9。本家): 減速しながら飛ぶ。初速 1330px/s、
        // 6F 後から 0.9^F で減速し、30F でダッシュ終了 (総移動 ~355px)。
        // 従来の 950px/s 一定 × 44F は画面外まで飛んで撃墜していた。
        // 30F 以降は速度を付けず、重力で落下する (本家と同じ)。
        const dashFrame = frame - 43;
        if (dashFrame < 30) {
          const speed = dashFrame < 6 ? 1330 : 1330 * Math.pow(0.9, dashFrame - 6);
          f.vx = (atk.dirX ?? 0) * speed;
          f.vy = (atk.dirY ?? 0) * speed;
        }
      }
      // ストーン: 急降下する (無敵はない。本家通り)。
      // カービィはアーマー (armorFor: 25% ダメージアーマー)、ガノン空中版と
      // クッパボムには無敵なし。旧「判定中ずっと全身無敵」はカテゴリ誤り
      // (FEEL_COMPLAINTS §3)。
      // クッパボム地上版は上昇中 (F11-36) は急降下しない (C-B3)。F37 から
      // 落下ヒットと共に急降下する (専用分岐で実装)。
      if (beh === "stone" && inActive && !(f.charId === "bowser" && (atk.grounded ?? f.grounded) && frame < 36)) {
        f.vy = Math.min(1500, f.vy + GRAVITY * 2 * STEP);
      }
      // ウィザードフット空中版の体当たり (本家 §14-5: 空中版の早いヒット F16-18 が
      // メテオ 290°。Web 調査レポート §6 の「メテオではない」は誤りで、監査で訂正済み)。
      // カービィのストーン・クッパボムの落下体当たりはメテオではないためガノン限定。
      // 着地の衝撃波 (fireStoneShockwave) とは別で、空中で当たったときだけ発火する。
      // メテオは F16–18 のみ (本家 UFD。旧: 判定窓全体 F16–40 がメテオで 8 倍長かった)。
      // F19 以降は通常の吹っ飛び (メテオではない)。stone は汎用ヒット (hasMelee) から
      // 外れているため、分岐自体を窓で止めると F19 以降のヒットが消えてしまう。
      // そのため分岐は窓全体で動かし、spike だけ窓で切り替える。
      if (beh === "stone" && f.charId === "ganondorf" && inActive && !f.grounded && !atk.hits) {
        const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0);
        if (victim) {
          const center = hitboxCenter(f, d);
          if (circleHitsBox(center.x, center.y, d.radius, victim)) {
            if (!atk.hits) f.attacksHit += 1;
            atk.hits = true;
            // 空中ウィザードフット (S-M9/§7c): 早いヒット F16-18 は 15%・メテオ、
            // 遅いヒット F19-29 は 14%・通常吹っ飛び。d.hits があればその窓の
            // ダメージを使う (無ければ def の damage)。
            const hitEntry = d.hits?.find((h) => frame >= h.startupF - 1 && frame < h.startupF + h.activeF - 1);
            applyHit(state, f, victim, {
              damage: hitEntry ? hitEntry.damage : d.damage,
              baseKb: hitEntry?.baseKb ?? d.baseKb, growthKb: hitEntry?.growthKb ?? d.growthKb, lift: d.lift,
              dir: f.facing, x: center.x, y: center.y, heavy: true, spike: frame >= 15 && frame < 18,
              // 遅いヒットの角度 80° (本家)。早いヒットは spike (真下メテオ) のため
              // angleDeg は渡さない (def の angleDeg は未指定のため、?? d.angleDeg は
              // 付けない。付けると早いヒットが 45° を拾う恐れがある)。
              angleDeg: hitEntry?.angleDeg,
              staleKind: atk.kind,
            });
          }
        }
      }
      // (空中版の分岐はそのまま。編集 5 で KB・角度を分離する)
      // ウィザードフット地上版の体当たり (G-9b。本家: 地上版は 14% (膝) / 16% (足)・
      // 角度 45°・BKB 65/KBG 65 の体当たりで、衝撃波は無い。旧は体当たりが無く、
      // 地上で即衝撃波 (8%) を出すだけだった)。空間分離のため tip 機構で
      // ゾーンを分ける (マリオ下強と同じ構造。tipFrom 60 は膝サークル到達 32px +
      // 平均半幅 28px)。判定は def の active 窓 (F16-39) で 1 回だけ (atk.hits)。
      if (beh === "stone" && f.charId === "ganondorf" && inActive && f.grounded && !atk.hits) {
        const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0);
        if (victim) {
          const center = hitboxCenter(f, d);
          if (circleHitsBox(center.x, center.y, d.radius, victim)) {
            if (!atk.hits) f.attacksHit += 1;
            atk.hits = true;
            const tip = isTipDistance(f, victim, d);
            applyHit(state, f, victim, {
              damage: tip ? (d.tip ?? d.damage) : d.damage,
              baseKb: tip ? (d.tipBaseKb ?? d.baseKb) : d.baseKb,
              growthKb: tip ? (d.tipGrowthKb ?? d.growthKb) : d.growthKb,
              lift: d.lift, angleDeg: 45,
              dir: f.facing, x: center.x, y: center.y, heavy: true,
              staleKind: atk.kind,
            });
          }
        }
      }
      // クッパボム (C-B3/C-B4。本家): 地上版は上昇 4% F11 (固定KB 60・真上 90°・
      // ヒットストゥン補正 +8F。C-B19) → 落下 20% F37〜 (メテオ) → 着地 11% 衝撃波。
      // 空中版は落下 20% F31〜 (メテオ)。上昇は約 68px (vy -500。フルジャンプの約 1/3)。
      // 着地時の衝撃波は着地処理側 (ストーン着地) で発火する。
      // メテオは本家 290°だが、エンジンのメテオは真下のため spike: true で近似する。
      if (beh === "stone" && f.charId === "bowser") {
        if (atk.grounded) {
          // 地上版: F11 に上昇開始。
          if (frame >= 10 && !atk.stoneRisen) {
            atk.stoneRisen = true;
            f.vy = -500;
            f.grounded = false;
            f.groundPlatform = -1;
          }
          // 上昇ヒット 4% F11-12 (固定KB 60・真上 90°・ヒットストゥン補正 +8F)。
          if (frame >= 10 && frame < 12 && !atk.stoneRiseHit) {
            const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0);
            if (victim) {
              const center = hitboxCenter(f, d);
              if (circleHitsBox(center.x, center.y, d.radius, victim)) {
                atk.stoneRiseHit = true;
                applyHit(state, f, victim, {
                  damage: 4, fixedKb: 60, baseKb: d.baseKb, growthKb: d.growthKb, lift: 0,
                  dir: f.facing, x: center.x, y: center.y, heavy: false,
                  angleDeg: 90, hitstunMod: 8, staleKind: atk.kind,
                }); // F9: lift 200 だと F9 の本家換算 (1.656倍) で被害者が vy -746 まで上がり、着地衝撃波が届かない。lift 0 で vy -580 (クッパの上昇 -500 に近い) にし、衝撃波が当たるようにする。
              }
            }
          }
          // 落下ヒット 20% F37〜 (メテオ)。落下中は急降下加速する。
          if (frame >= 36 && !f.grounded) {
            f.vy = Math.min(1500, f.vy + GRAVITY * 2 * STEP);
            if (!atk.stoneFallHit) {
              const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0);
              if (victim) {
                const center = hitboxCenter(f, d);
                if (circleHitsBox(center.x, center.y, d.radius, victim)) {
                  atk.stoneFallHit = true;
                  applyHit(state, f, victim, {
                    damage: 20, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
                    dir: f.facing, x: center.x, y: center.y, heavy: true, spike: true,
                    staleKind: atk.kind,
                  });
                }
              }
            }
          }
        } else if (frame >= 30 && !f.grounded && !atk.stoneFallHit) {
          // 空中版: 落下ヒット 20% F31〜 (メテオ)。
          const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0);
          if (victim) {
            const center = hitboxCenter(f, d);
            if (circleHitsBox(center.x, center.y, d.radius, victim)) {
              atk.stoneFallHit = true;
              applyHit(state, f, victim, {
                damage: 20, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
                dir: f.facing, x: center.x, y: center.y, heavy: true, spike: true,
                staleKind: atk.kind,
              });
            }
          }
        }
      }
      // カービィのストーン (MOVE_ASSIGN P1-18・UFD): 空中版の落下ヒット 18%
      // (BKB 69・KBG 76・角度 70°、F29-46)。落下中に 1 回だけ当たる (stoneFallHit)。
      // KB は比率法で換算した直値 (baseKb 359 / growthKb 5.75。K-26。旧 442 は未較正)。
      // 地上版は着地時の衝撃波 14% (fireStoneShockwave) のみで、落下ヒットはない。
      // C-NEW-16: カービィ ストーン落下ヒットは UFD F29-47。進行側 frame >= 29 は
      // 実F F30 で初めて真になるため >= 28 にする。終端も UFD 通り F47 まで
      // (frame <= 47。frame は (atk.t+1e-9)*60 のため境界ティックで B+6e-8 となり
      // <= B は表示FBまでで止まる。旧 <= 46 は F46 までで UFD より 1F 短かった)。
      // def の activeF 19 (F29-47) とも一致する。
      if (beh === "stone" && f.charId === "kirby" && frame >= 28 && frame <= 47 && !f.grounded && !atk.stoneFallHit) {
        const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0);
        if (victim) {
          const center = hitboxCenter(f, d);
          if (circleHitsBox(center.x, center.y, d.radius, victim)) {
            atk.stoneFallHit = true;
            applyHit(state, f, victim, {
              damage: 18, baseKb: 359, growthKb: 5.75, lift: d.lift,
              dir: f.facing, x: center.x, y: center.y, heavy: true,
              angleDeg: 70, staleKind: atk.kind,
            });
          }
        }
      }
      // ストーンの B キャンセル (K-24。本家: 空中で必殺ボタンを再入力すると解除できる。
      // 最短 18F。スティーブ採掘の B キャンセルと同型)。
      if (beh === "stone" && f.charId === "kirby" && !f.grounded && frame >= 17 && f.specialBuffer > 0) {
        f.specialBuffer = 0;
        f.holdUsedSpecial = true;
        f.attack = null;
        f.attackCooldown = 0.03;
      }
      // DK ハンドスラップ (UFD。196M): 地上版は F12-13 / F23-24 の 2 窓
      // (各 14%。衝撃波は地上の相手にのみ当たる)。空中版は F19-21 の 5% +
      // F28-30 の 6% メテオ (2 段目だけメテオ)。窓ごとに 1 回だけ発火する
      // (handSlapWin)。旧は発生 F12 の単発 (地上 14% / 空中 5.5% 平均) で、
      // 地上版の F23-24 窓と空中版の 2 段構造・メテオがなかった。
      if (beh === "handSlap") {
        const isAirHs = !(atk.grounded ?? f.grounded);
        const hsWins = isAirHs
          ? [{ damage: 5, fromF: 19, toF: 21, spike: false }, { damage: 6, fromF: 28, toF: 30, spike: true }]
          : [{ damage: 14, fromF: 12, toF: 13, spike: false }, { damage: 14, fromF: 23, toF: 24, spike: false }];
        const hsIdx = hsWins.findIndex((w) => frame >= w.fromF - 1 && frame <= w.toF);
        if (hsIdx >= 0 && (atk.handSlapWin ?? -1) < hsIdx) {
          atk.handSlapWin = hsIdx;
          const win = hsWins[hsIdx];
          for (const o of state.fighters) {
            if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0) continue;
            // 地上版の衝撃波は地上の相手にのみ当たる (本家)。空中版は誰にでも当たる。
            if (!isAirHs && !o.grounded) continue;
            const dx = o.x + o.w / 2 - (f.x + f.w / 2);
            // 空中版の縦判定は窓ごとに非対称 (196Y)。本家の判定は手 (handr/handl)
            // に付いた半径 7u/8u (約 41/46px) の球で、手は振りの最中に頭〜胸の高さを
            // 通る。旧の一律 |dy|<90 (DK の頭頂基準) では、1段目で真上に打ち上げられた
            // 相手に 2段目が届かなかった (F19→F28 で DK が ~70px 落下し、相手は
            // 上へ逃げて dy ≈ -140 になる)。1段目: dy ∈ [-120, +90]、2段目:
            // dy ∈ [-160, +60]。地上版は従来通り |dy|<90 のまま。
            // F9: 初段の打ち上げ初速が本家換算 (1.656倍) になり、F19→F28 で相手は
            // さらに ~38px 上へ逃げて dy ≈ -178 になるため、2段目窓を [-200, +60] に広げる。
            const dy = o.y - f.y;
            const dyOk = isAirHs
              ? (hsIdx === 0 ? dy >= -120 && dy < 90 : dy >= -200 && dy < 60) // F9: 2段目窓 -160 → -200 (初段の打ち上げが速くなったため)
              : Math.abs(dy) < 90;
            if (Math.abs(dx) < 150 && dyOk) {
              // DK-NEW-10: 地上版は baseKb 484・growthKb 1.81・角度 78° (本家
              // BKB85/KBG30 → 比率法。旧は char 定義 260/2.8・361°)。
              // 空中版 1 段目は fixedKb 36・角度 90° (本家 FKB36)。空中版 2 段目は
              // 現状の 260/2.8 のまま (ほぼ本家通り)。
              // 注意: d.baseKb (char 定義) 自体は地上・空中で共有のため変えず、
              // この窓処理の中で地上/空中・段ごとに分岐させる。
              applyHit(state, f, o, {
                damage: win.damage, baseKb: isAirHs ? d.baseKb : 484, growthKb: isAirHs ? d.growthKb : 1.81, lift: d.lift,
                dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: false,
                fixedKb: isAirHs && hsIdx === 0 ? 36 : undefined,
                // 空中版 1段目は本家通り真上 (90°・SmashWiki)。旧は角度未指定で
                // 斜め前方へ打ち上げ、相手が前に流れて 2段目に届きにくかった。
                // 90° なら相手は DK の真上に留まり、落下中の相手には 2段目が繋がる。
                // 地上版は 78° (char 定義に angleDeg があればそちらを優先)。
                angleDeg: isAirHs ? (hsIdx === 0 ? 90 : undefined) : (d.angleDeg ?? 78),
                // D3: DK ハンドスラップのメテオは空中版の 2 段目だけ。
                // 地上版は通常判定、空中版だけメテオにする。
                spike: isAirHs && win.spike,
                electric: !!d.electric,
                // DK ハンドスラップ (地上版) は間接・非飛び道具 (S-PR2b)。
                // 空中版は対象外のため地上のときだけ付ける。
                indirect: isAirHs ? undefined : true,
                staleKind: atk.kind,
              });
            }
          }
        }
      }
      // クルール下スマの衝撃波 (KR-3。本家): 本体 F22-24 のあと、F25-26 に
      // 地面を伝う衝撃波が出る。4%・85°・BKB 80/KBG 30 → 比率法 480/0.68。
      // 地上の相手にのみ当たる (本家)。1 回だけ発火する (kroolShockFired)。
      if (f.charId === "krool" && atk.kind === "dsmash" && !atk.kroolShockFired && frame >= 24 && frame <= 26) {
        atk.kroolShockFired = true;
        for (const o of state.fighters) {
          if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0) continue;
          if (!o.grounded) continue;
          const dx = o.x + o.w / 2 - (f.x + f.w / 2);
          const dy = o.y - f.y;
          if (Math.abs(dx) < 150 && Math.abs(dy) < 90) {
            applyHit(state, f, o, {
              damage: 4, baseKb: 480, growthKb: 0.68, lift: d.lift,
              dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: false,
              angleDeg: 85, indirect: true, staleKind: atk.kind,
            });
          }
        }
      }
      // 突進系: 判定中は前方へ
      // フォックスイリュージョン (C-F2/C-F4。本家): 移動は F21 から始まり、
      // 判定は F25–29。突進速度 1220px/s で総移動 ~496px (終点の半分)。
      // 地上は始動中 (F21 未満) 静止する (走行の慣性を切る。本家と同じ)。
      // 空中は突進中の落下を緩和する (本家は空中でもほぼ水平に突進する)。
      // [S-M9 撤回 2026-11-17] DATA §7e の「F1 から突進」は誤読のため未実施。
      // 496px は突進 (F21-29・183px) + 滑り (~313px) の合計で、F0-24 の
      // 突進だけの距離ではない。F1 からの等速突進では総移動 (C-F2・~496px)
      // と当たるタイミング (C-F3・200px 先の相手に F25-29 で当たる) を
      // 両立できない (770px/s だと C-F2 は通るが C-F3 で通り過ぎて外れる)。
      // 正しい移動プロファイルには UFD に無いフレーム毎の移動データが必要。
      if (beh === "dashHit" && f.charId === "fox") {
        if (atk.grounded && frame < 20) f.vx = 0;
        // F-NEW-13: 空中で開始した瞬間に縦の勢いを止める (本家: Halts vertical
        // momentum on startup)。「開始時に止める」は1回きりのリセットで、
        // ため中ずっと vy=0 に維持するのではない。維持すると相手だけが落下
        // して判定が届かなくなる (fix-check §51 C-F3 が dmg=0 で失敗)。
        // 最初の1Fだけ vy=0 にし、以後は通常の重力で落下する。
        // SYS-1: frame < 1 は「最初の 1Fだけ」の意図で、連続値では実F F1 の間だけ
        // 真になるため既に正しい。frame < 0 にすると決して真にならないので変えない。
        if (!atk.grounded && frame < 1) f.vy = 0;
        if (frame >= 20 && frame < 29) {
          // F-NEW-13: 空中では前入力で飛距離が伸び、後ろ入力で縮む (本家)。
          // 伸縮率は出典に数値がないため ±10% で近似。地上版は従来通り 1220。
          let dashSpeed = 1220;
          if (!atk.grounded) {
            const fwd = (input.right ? 1 : 0) - (input.left ? 1 : 0);
            if (fwd === f.facing) dashSpeed = 1220 * 1.1;
            else if (fwd === -f.facing) dashSpeed = 1220 * 0.9;
          }
          f.vx = f.facing * dashSpeed;
          if (!atk.grounded) f.vy = Math.min(f.vy, 300);
        }
      } else if (beh === "dashHit" && inActive) {
        f.vx = f.facing * (f.charId === "pikachu" ? 880 : 780);
      } else if (beh === "joltHaymaker" && frame >= 0 && frame < 31) {
        // ジョルトブロー (本家): 突進パンチ。F1-31 の間前方へ突進する。
        // 速度の数値なし (「fair distance」) のためラプターブースト相当の 780px/s を仮置き (TODO)。
        // 空中版は移動距離が半分 (NEW6: 速度も半分の 390px/s で近似。数値未確認)。
        f.vx = f.facing * ((atk.grounded ?? f.grounded) ? 780 : 390);
      }
      // ジョルトブローの最遅パンチ (NEW6): B を押し続けると F8 からパンチが
      // 遅れる (最大 +17F)。atk.t を止めて遅延をため、離すと進行する。
      if (beh === "joltHaymaker" && input.special && frame >= 7 && frame < 24 && (atk.joltDelayF ?? 0) < 17) {
        atk.joltDelayF = (atk.joltDelayF ?? 0) + 0.5;
        atk.t -= STEP;
      }
      // ストレートラッシュ発射中の前進 (NEW7): 発射窓中はため量に応じて前進する。
      // 移動距離の本家数値は未確認のため較正値: 地上 300+500×charge px/s、空中は半分。
      // フルチャージ地上は 20F で約 267px、無ため地上は 14F で約 70px。
      if (beh === "straightLunge" && inActive) {
        const lc = Math.min(1, f.attack?.charge ?? 0);
        const lSpd = (atk.grounded ?? f.grounded) ? 300 + 500 * lc : 150 + 250 * lc;
        f.vx = f.facing * lSpd;
      }
      // R.O.B. 空後の前方推進 (NEW20): 実F19 に 1 回だけ前方へ加速する
      // (1.5u/F → 525px/s・上 0.5u/F → 175px/s。換算は較正値)。
      // 手動の横移動ロック F1-23 は未実装 (別途の仕組みが必要なため TODO)。
      if (f.charId === "rob" && atk.kind === "bair" && !atk.bairBoostDone && frame >= 18) {
        atk.bairBoostDone = true;
        f.vx = f.facing * 525;
        f.vy = -175;
      }
      // リフレクター (C-F13。本家): B を押し続ける限り継続し、離すと
      // 終了する。保持中は判定窓 (F3–28) をループして反射し続ける。
      // 離したときは判定窓の末尾へ進み、後隙 (8F) だけ残して終わる。
      // ただしタップ (始動中に離す) は判定窓をフルに使う (ガットチェックの
      // 火の玉反射のため)。離しキャンセルは、B を判定窓に入ってから
      // 保持した後 (reflectorHeld) に離した場合だけ有効。
      if (beh === "reflector") {
        const activeEnd = d.startup + d.active;
        if (input.special && atk.t >= d.startup - 1 / 60 && atk.t < activeEnd - 1 / 60) {
          atk.reflectorHeld = true;
        }
        // C-N1: 反射後 20F の延長期間中は技が終わらない (判定窓へループ)。
        // 延長は reflectExtendT (反射時に 20F セット)。延長が切れたら通常通り。
        if (f.reflectExtendT > 0) {
          if (atk.t >= activeEnd - 1 / 60) atk.t = d.startup;
        } else if (input.special && atk.t >= activeEnd - 1 / 60) {
          atk.t = d.startup;
        } else if (!input.special && atk.reflectorHeld && atk.t >= d.startup - 1 / 60 && atk.t < activeEnd - 1 / 60) {
          atk.t = activeEnd;
        }
      }
      // ---- コマンドつかみ (本家 §14-4) ----
      // クッパのフライングスラム: 判定中は前方へ突進し、触れた相手を掴んで運ぶ。
      // 運び (0.35 秒) で上昇し、運びが終わると急降下して着地で投げる。
      // 投げのダメージは落下距離で 18.0〜23.4%。もがき不可。
      if (beh === "flyingSlam" && inActive && !f.commandGrab) {
        f.vx = f.facing * 700;
        const v = tryCommandGrabConnect(f, state, d.radius, 0.35);
        if (v) {
          atk.cgStartY = f.y;
          atk.cgPeakY = f.y;
          // つかみ成功後に 23F 無敵 (C-B5。本家)。
          f.invuln = Math.max(f.invuln, 23 / 60);
        }
      }
      if (beh === "flyingSlam" && f.commandGrab) {
        if (f.commandGrab.carryT > 0) {
          // 運び: 上昇しながら最高位置を記録する。
          f.vy = -750;
          atk.cgPeakY = Math.min(atk.cgPeakY ?? f.y, f.y);
          // 方向制御 (C-B5。本家: %が低い方が強く制御できる。クッパの%が低ければ
          // クッパの入力で、相手の%が低ければ相手の入力で横へ運ぶ。制御の強さは
          // %差で変わる。速度・強さの式は報告書に無いため近似)。
          const victim = state.fighters.find((o) => o.id === f.commandGrab?.target);
          if (victim) {
            const diff = victim.damage - f.damage;
            const controller = diff >= 0 ? f : victim;
            const cInput = inputs[controller.id - 1] ?? EMPTY_INPUT;
            const steer = (cInput.right ? 1 : 0) - (cInput.left ? 1 : 0);
            const strength = Math.min(1, 0.2 + Math.abs(diff) / 100);
            f.vx = approach(f.vx, steer * 300 * strength, 3000 * STEP);
          }
        } else {
          // 運びが終わったら急降下する。着地で投げる (justLanded で実行)。
          // 横へ流れると足場を外れて落下するため、急降下中は横速度を止める。
          f.vy = 525;
          f.vx = 0;
        }
      }
      // ガノンドロフのフレイムチョーク: 判定中は前方へ突進し、触れた相手を掴む。
      // 地上版はもがき不可・投げ 12% (受け身可)、空中版はもがき可・投げ 15% (受け身不可)。
      if (beh === "flameChoke" && inActive && !f.commandGrab) {
        f.vx = f.facing * 780;
        const air = !f.grounded;
        const v = tryCommandGrabConnect(f, state, d.radius, air ? 0.5 : 0.3, air ? 0.8 : 999);
        if (v) {
          atk.cgAir = air;
          if (!air) f.vx = f.facing * 120;
        }
      }
      if (beh === "flameChoke" && f.commandGrab) {
        if (atk.cgAir) {
          // 空中版: 相手を下へ引きずりながら落下する。もがきで抜けられる。
          f.vy = Math.max(f.vy, 500);
          f.vx = f.facing * 120;
        } else {
          // 地上版: その場で相手を地面に叩きつける。
          f.vx = 0;
        }
        if (f.commandGrab.carryT <= 0) {
          executeCommandGrabThrow(state, f);
        }
      }
      // カズヤのヘヴンズドア (本家 §14-4): 判定中は上昇しながら前方の相手を掴む。
      // 判定後は急降下し、着地で投げる (投げ 17% + 周囲 10%)。もがき不可。
      if (beh === "heavensDoor" && inActive && !f.commandGrab) {
        f.vy = -750;
        tryCommandGrabConnect(f, state, d.radius, 10);
      }
      // ヘヴンズドアの空振り時・頂点アッパー (K-NEW-8b。本家: 掴めなかった場合、
      // 頂点 (F24、判定 F14-23 の直後) でアッパーを出す。SmashWiki「Kazuya (SSBU)」
      // 技表: 10% (leap apex hand)・8% (leap apex arm) の 2区域。手＝内側の円、
      // 腕＝外側の環。区域の境界 (半径の半分) は出典にないため暫定値。ふっとび・
      // 角度 80° は従来のガノン類推値のまま（未確認）。発生 F は出典にないため F24 のまま)。
      if (beh === "heavensDoor" && !f.commandGrab && !atk.apexHit && (atk.t + 1e-9) * 60 >= 24) {
        atk.apexHit = true;
        const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0);
        if (victim) {
          const center = hitboxCenter(f, d);
          if (circleHitsBox(center.x, center.y, d.radius, victim)) {
            const vcx = victim.x + victim.w / 2;
            const vcy = victim.y + victim.h / 2;
            const dist = Math.hypot(vcx - center.x, vcy - center.y);
            const handHit = dist <= d.radius * 0.5;
            const vInput = inputs[victim.id - 1] ?? EMPTY_INPUT;
            applyHit(state, f, victim, {
              damage: handHit ? 10 : 8, baseKb: 300, growthKb: 3.4, lift: 200,
              dir: f.facing, x: center.x, y: center.y, heavy: false,
              crouch: victim.grounded && !!vInput.down,
              angleDeg: 80,
            });
          }
        }
      }
      if (beh === "heavensDoor" && f.commandGrab) {
        f.vy = inActive ? -750 : 600;
      }
      // カズヤのレイジドライブ (本家 §14-9): 判定中は上昇しながら前方の相手を掴む。
      // 判定後は急降下し、着地で投げる (投げ 13%/16% + 周囲 11.5%/13%)。当てたら怒りは終わる。
      if (atk.kind === "rageDrive" && inActive && !f.commandGrab) {
        f.vy = -750;
        tryCommandGrabConnect(f, state, d.radius, 10);
      }
      if (atk.kind === "rageDrive" && f.commandGrab) {
        f.vy = inActive ? -750 : 600;
      }
      // カズヤの地獄門 (本家 §14-9): つかみ→膝蹴り 10%→蹴り飛ばし 13%→投げ 1%。
      // つかみは判定中 (F7–17) に行い、運びはその場 (正面) で行う。
      if (atk.kind === "gatesOfHell" && inActive && !f.commandGrab) {
        f.vx = f.facing * 120;
        tryCommandGrabConnect(f, state, d.radius, 0.3);
      }
      if (atk.kind === "gatesOfHell" && f.commandGrab) {
        const gFrame = (atk.t + 1e-9) * 60;
        const victim = state.fighters.find((o) => o.id === f.commandGrab!.target);
        const rageMultG = f.rage ? 1.1 : 1;
        if (victim && victim.stocks > 0 && victim.respawn <= 0) {
          const stage1 = atk.hitIdx ?? 0;
          if (stage1 === 0 && gFrame >= 15) {
            atk.hitIdx = 1;
            const dmg = 10 * rageMultG * v1DamageMult(state);
            victim.damage = Math.min(999, victim.damage + dmg);
            f.dealt += dmg;
            f.dealtRaw += 10;
            victim.taken += dmg;
            state.hitEvents.push({ attacker: f.id, victim: victim.id, damage: Math.round(dmg), x: f.x + f.w / 2, y: f.y, kb: 0, heavy: false });
          } else if (stage1 === 1 && gFrame >= 25) {
            atk.hitIdx = 2;
            const dmg = 13 * rageMultG * v1DamageMult(state);
            victim.damage = Math.min(999, victim.damage + dmg);
            f.dealt += dmg;
            f.dealtRaw += 13;
            victim.taken += dmg;
            state.hitEvents.push({ attacker: f.id, victim: victim.id, damage: Math.round(dmg), x: f.x + f.w / 2, y: f.y, kb: 0, heavy: false });
          }
        }
        if (gFrame >= 35) {
          executeCommandGrabThrow(state, f);
        }
      }
      // 龍の昇り蹴り (本家 §14-9): 判定のタイミングでダメージが変わる
      // (20–21F: 22%、22–23F: 18%、24F: 16%、25F: 14%)。1 回だけ当たる。
      if (atk.kind === "dragonUppercut" && !atk.hits && inActive) {
        const duFrame = Math.floor((atk.t + 1e-9) * 60);
        const duDmg = duFrame <= 21 ? 22 : duFrame <= 23 ? 18 : duFrame === 24 ? 16 : 14;
        const center = hitboxCenter(f, d);
        const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0);
        if (victim && circleHitsBox(center.x, center.y, d.radius, victim)) {
          if (!atk.hits) f.attacksHit += 1;
          atk.hits = true;
          const vInput = inputs[victim.id - 1] ?? EMPTY_INPUT;
          applyHit(state, f, victim, {
            damage: duDmg, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
            dir: f.facing, x: center.x, y: center.y, heavy: true,
            crouch: victim.grounded && !!vInput.down,
            hitlagMult: d.hitlagMult ?? 1,
            // 龍の昇り蹴りは本家で電気属性 (UFD「electrified jumping uppercut」)。
            electric: true,
            staleKind: atk.kind,
          });
        }
      }
      // そらをとぶ: 2 回のジップ (本家と同じく 2 回。1 回目は発生時、
      // 2 回目は 14F 後にその時のスティック方向へ)。従来は 1 回だけだった。
      // ジップは判定窓 (5F) かけて目的地へ高速移動させる (本家は瞬間移動だが、
      // 瞬間移動だと多段ハンドラの現在位置円では経路上の相手に当たらないため。
      // 高速移動なら円が経路をなぞり、途中の相手にも当たる)。
      if (beh === "teleport" && atk.t >= d.startup - 1 / 60) {
        const zips = atk.zips ?? 0;
        const doZip = zips === 0 || (zips === 1 && atk.zipAt != null && atk.t >= atk.zipAt);
        if (doZip) {
          const dirX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
          const dirY = input.down ? 1 : input.up ? -1 : 0;
          // 真上ジップ (P1): 上だけを押したときは真上に飛ぶ (旧: 向きに
          // フォールバックして斜め上になっていた)。下だけも真下。
          // 無方向のときだけ向き＋上 (斜め上) にフォールバックする。
          // 真上ジップ (P-14・本家): 入力なしなら真上。左右入力がなく縦だけの
          // ときは真上/真下 (P1 のまま)。向きへのフォールバックはしない。
          const dx = dirX !== 0 ? dirX : 0;
          const dy = dirY !== 0 ? dirY : -1;
          // C-A5: 2 段目のジップは 1 段目と 35° 以上方向が違わないと出ない (本家。P-QA-NEW-2。
          // SmashWiki技術ページ「Minimum angle difference for second dash: 35°」)。
          // 同じ方向への 2 段ジップは出ない (cos 35° = 0.819 より角度が小さいと不発)。
          let blocked = false;
          if (zips === 0) {
            atk.spawned = true; atk.zips = 1; atk.zipAt = atk.t + 14 / 60;
            atk.zipDir = { x: dx * 230, y: dy * 150 };
          } else {
            atk.zips = 2;
            const zd = atk.zipDir;
            const dot = zd ? (dx * 230 * zd.x + dy * 150 * zd.y) / (Math.hypot(dx * 230, dy * 150) * Math.hypot(zd.x, zd.y)) : 0;
            // 2 段目は方向入力がなければ出ない (P-14・本家)。30° ルールだけでは
          // 無入力のフォールバック方向 (真上) が 1 段目と 30° 以上違う場合にすり抜けるため。
          const noDir = dirX === 0 && dirY === 0;
          blocked = dot > Math.cos((35 * Math.PI) / 180) || noDir;
          }
          if (!blocked) {
            // 目的地へ 5F (判定窓) かけて高速移動する。
            let tx = Math.max(-100, Math.min(stage.width + 100 - f.w, f.x + dx * 230));
            let ty = f.y + dy * 150;
            // 下向きジップの着地点が固体足場の上面より下にめり込む場合は、
            // 足場の上に着地させる (めり込んだままにすると横方向の押し出しで
            // ステージ端へテレポートしてしまう)。
            if (dy > 0) {
              for (const p of state.platforms) {
                if (p.oneWay) continue;
                if (ty + f.h > p.y && f.y + f.h <= p.y + 2 && tx + f.w > p.x && tx < p.x + p.w) {
                  ty = p.y - f.h;
                  break;
                }
              }
            }
            atk.zipFrom = { x: f.x, y: f.y };
            atk.zipTo = { x: tx, y: ty };
            atk.zipMoveStart = atk.t;
            atk.zipMoveEnd = atk.t + 5 / 60;
            f.vx = 0;
            f.vy = 0;
          }
        }
        // ジップ移動の進行 (判定窓のあいだ目的地へ線形に移動)。
        if (atk.zipTo && atk.zipFrom && atk.zipMoveStart != null && atk.zipMoveEnd != null) {
          const p = Math.min(1, (atk.t - atk.zipMoveStart) / (atk.zipMoveEnd - atk.zipMoveStart));
          f.x = atk.zipFrom.x + (atk.zipTo.x - atk.zipFrom.x) * p;
          f.y = atk.zipFrom.y + (atk.zipTo.y - atk.zipFrom.y) * p;
          if (p >= 1) { atk.zipFrom = undefined; atk.zipTo = undefined; atk.zipMoveStart = undefined; atk.zipMoveEnd = undefined; }
        }
        // 1段目ジップ後、2段目が出るまでホバーする (落下しない)。本家では
        // 2段目の入力窓のあいだピカチュウは滞空する。落下すると着地で技が
        // 終わり、2段目が出る前に終わってしまう (ヒットラグで遅れるため)。
        if (atk.zips === 1 && atk.zipAt != null && atk.t < atk.zipAt && !atk.zipTo) {
          f.vy = 0;
        }
      }
      // 飛び道具・かみなり・ハンドスラップの発生
      if (!atk.spawned && atk.t >= d.startup - 1 / 60 && spec) {
        // ブランダーバスの吸引 (196Z3 2-1。本家: B 押し続けで吸引。
        // F25 (発生) で B を押していれば発射せず吸引に入る。離していれば
        // 下の汎用経路で砲弾を発射する。吸引は最大 120F (totalOverride)。
        // K5: 砲弾が生きている間の B は吸引 (本家: 構え F1–25 で砲弾の有無で
        // 撃つか吸うかが決まる。旧は B 保持のみで決め、タップだと砲弾が残って
        // いるのに空撃ち (発射はキャップで弾かれ何も起きない) になっていた)。
        const liveOwnCannonball = state.projectiles.some((p) => p.kind === "cannonball" && p.owner === f.id && p.life > 0);
        if (spec.behavior === "cannonball" && f.charId === "krool" && !atk.vacuum && (input.special || liveOwnCannonball)) {
          atk.spawned = true;
          atk.vacuum = true;
          atk.vacuumT = 0;
          // K5: 砲弾タップで始まった真空は、B を離しても吸い込み完了まで続く。
          atk.vacuumFromBall = liveOwnCannonball && !input.special;
          atk.totalOverride = atk.t + 120 / 60;
        } else if (spec.behavior === "thunder") {
          atk.spawned = true;
          state.projectiles.push({
            id: state.projId++, owner: f.id, kind: "thunderBolt",
            x: f.x + f.w / 2, y: f.y - 430, vx: 0, vy: 1500,
            damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift, angleDeg: spec.angleDeg,
            radius: 40, life: 1.2, gravity: 0, hitsOwner: true, electric: true, reflectable: true, // S-RF2: 本家は反射可能 (SmashWiki「Reflection」)。
            // S-SH6: サンダーの落雷のシールド削りは +1 (本家 Shield damage 表)。
            // 放電 (相手に当たった後の雷) の +2 は別経路のため未配線 (要調査)。
            staleKind: "downB", shieldBonus: 1, cloudY: f.y - 430, // §4: 雲の位置を記録 (雲の判定はメテオ)。
          });
        } else if (spec.behavior === "devilBlaster") {
          // デビルブラスター (本家・196Y): 単発。地上 11% / 空中 10% (UFD)。
          // 発生 F27 (上の atk.t >= d.startup ゲートで決まる)。フォックスの
          // ブラスター (10F に 1 発・3 連・ひるみ無し) とは別物で、こちらは
          // ふっとび・ヒットストゥンありの通常の飛び道具 (flinchless を付けない)。
          // 弾の kind は描画のため "blaster" のまま (UI は devil フラグで
          // 太い多層ビームを描き分ける。fix-check §65 が kind を見る)。
          atk.spawned = true;
          // デビルブラスターの狙い (K-NEW-10。UFD: 上狙い 12/11%・中 11/10%・
          // 下狙い 10/9%。上は vy −400、下は vy +400 で斜めに飛ぶ)。
          // 貫通 (K-NEW-10b。本家: 2 人目 0.75倍・3人目 0.5倍で、3人目で止まる
          // (SmashWiki「Kazuya (SSBU)」)。減衰表は pierceDecay で渡す)。
          // devil フラグで UI が描き分ける (反射されてもフラグは残る)。
          const aimUp = !!input.up;
          const aimDown = !!input.down && !aimUp;
          const blasterGrounded = atk.grounded ?? f.grounded;
          spawnProjectile(state, f, "blaster", {
            damage: aimUp ? (blasterGrounded ? 12 : 11) : aimDown ? (blasterGrounded ? 10 : 9) : (blasterGrounded ? 11 : 10),
            baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
            vx: f.facing * (spec.projSpeed ?? 1100), vy: aimUp ? -400 : aimDown ? 400 : 0,
            radius: spec.radius,
            // S-SH6: デビルブラスターのシールド削りは +5 (本家 Shield damage 表)。
            life: 2.5, gravity: 0, staleKind: "neutralB", pierce: true, pierceDecay: [0.75, 0.5], shieldBonus: 5, devil: true,
            angleDeg: spec.angleDeg, // 60° (本家)。無指定だと既定 ~34° になってしまう。
          });
        } else if (spec.behavior === "blaster") {
          // ブラスター (C-F5/C-F6。本家): 10F に 1 発、1 回の攻撃で 3 発まで。
          // ひるみ・ふっとびなし (flinchless)。3 発撃ったら spawned にする。
          // C-N3: 発生は def の startupF (地上 11F・空中 9F) から決める。
          const shotFrame = (d.startupF ?? 11) + 10 * (atk.blasterShots ?? 0);
          if (frame >= shotFrame - 1 && (atk.blasterShots ?? 0) < 3) {
            atk.blasterShots = (atk.blasterShots ?? 0) + 1;
            spawnProjectile(state, f, "blaster", {
              damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
              vx: f.facing * (spec.projSpeed ?? 1150), radius: spec.radius,
              // S-SH6: ブラスターのシールド削りは -4 (0306 レポートの値。Shield
              // damage 表の直接確認は Wolf の -4 のみのため、要再確認)。
              // F-NEW-1: 寿命は本家 22F (= 22/60 秒。旧 2.5 秒は 6 倍以上長かった)。
              life: 22 / 60, gravity: 0, flinchless: true, staleKind: "neutralB", shieldBonus: -4,
            });
            if ((atk.blasterShots ?? 0) >= 3) atk.spawned = true;
          }
        } else if (spec.behavior === "gun") {
          // ジョーカー ガン (本家): 素は 1 発 (F12)、アルセーヌは 3 発
          // (F12/18/24)。弾は貫通・間接・反射不可。ダメージは距離で減衰する
          // (素 5/3/1%、アルセーヌ 1 発目 6/3/1%・2・3 発目 2/1.5/1%)。
          // 弾速 1150px/s・距離帯 200/500px は未確認の仮置き (TODO)。
          // ダッシュ/ジャンプ/スピン/下向きの派生は未実装 (TODO)。
          const gunShots = f.arsene ? 3 : 1;
          const gunShotFrame = (d.startupF ?? 12) + 6 * (atk.gunShots ?? 0);
          if (frame >= gunShotFrame - 1 && (atk.gunShots ?? 0) < gunShots) {
            const shotIdx = atk.gunShots ?? 0;
            atk.gunShots = shotIdx + 1;
            const isArseneShot1 = f.arsene && shotIdx === 0;
            spawnProjectile(state, f, "bullet", {
              damage: isArseneShot1 ? 6 : f.arsene ? 2 : 5,
              baseKb: isArseneShot1 ? 369 : f.arsene ? 0 : 99,
              growthKb: isArseneShot1 ? 1.51 : f.arsene ? 0 : 1.98,
              lift: spec.lift,
              vx: f.facing * 1150, radius: spec.radius,
              life: 1.0, gravity: 0, staleKind: "neutralB",
              reflectable: false, pierce: true,
              dmgMid: isArseneShot1 ? 3 : f.arsene ? 1.5 : 3,
              dmgFar: 1,
              angleDeg: spec.angleDeg,
            });
            if ((atk.gunShots ?? 0) >= gunShots) atk.spawned = true;
          }
        } else if (spec.projectile) {
          if (spec.behavior === "bomb" && f.charId === "link" && atk.bombDetonate) {
            // リモートボムの手動起爆 (C-L2。本家: もう一度下Bで起爆。爆発 F12-13)。
            // 爆弾がある間は新しい爆弾は出さない (1個制限)。
            if (!atk.spawned && frame >= 11) {
              atk.spawned = true;
              // L-NEW-2: 持たれている爆弾は起爆できない (本家)。飛び道具の爆弾か
              // 地面の爆弾アイテムを起爆する。リンクが行動不能中は下B自体が出ない
              // (canAct が helpless を含む) ため、ここでは持たれ判定だけでよい。
              const heldBomb = state.fighters.some((o) => o.heldBombOf === f.id);
              if (!heldBomb) {
                const liveBomb = state.projectiles.find((p) => p.kind === "bomb" && p.bombOwnerId === f.id && p.life > 0);
                if (liveBomb) {
                  explodeBomb(state, liveBomb);
                  liveBomb.life = 0;
                } else {
                  const itemIdx = state.bombItems.findIndex((it) => it.ownerId === f.id);
                  if (itemIdx >= 0) {
                    const item = state.bombItems[itemIdx];
                    state.bombItems.splice(itemIdx, 1);
                    explodeBombAt(state, f.id, item.x, item.y);
                  }
                }
              }
            }
          } else if (spec.behavior === "arrow") {
            // 弓矢 (C-L3。本家): ため量でダメージ 4〜12%・速度 950〜3500px/s。
            // 矢の寿命 46F・判定半径 8px (def)・ヒットラグ 0.8倍。
            atk.spawned = true;
            const c = atk.charge ?? 0;
            spawnProjectile(state, f, "arrow", {
              damage: Math.floor(4 + 8 * c), baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
              vx: f.facing * (950 + 2550 * c), radius: spec.radius, life: 46 / 60, gravity: spec.projGravity ?? 60,
              staleKind: "neutralB", hitlagMult: 0.8,
            });
          } else if (spec.behavior === "eiha") {
            // ジョーカー エイハ/エイガオン (本家): 呪いの弾。接触 1.0% の後、
            // 1F 後に爆発 (エイハ 2.0%・エイガオンは多段 0.5%×3 + 〆 2.5%)。
            // 爆発・呪いの付与は接触時のトリガー (updateProjectiles) が行う。
            // 弾速 600px/s・寿命 2.5 秒は未確認の仮置き (TODO)。
            atk.spawned = true;
            const arseneEiha = f.arsene;
            spawnProjectile(state, f, "eiha", {
              damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
              vx: f.facing * 600, radius: spec.radius,
              life: 2.5, gravity: 0, staleKind: "sideB",
              effect: "darkness",
              angleDeg: spec.angleDeg,
              blastRadius: arseneEiha ? 110 : 90,
              explodeStages: arseneEiha ? [
                { delayF: 1, damage: 0.5, baseKb: 123, growthKb: 0.94, angleDeg: 367, carry: true },
                { delayF: 6, damage: 0.5, baseKb: 123, growthKb: 0.94, angleDeg: 367, carry: true },
                { delayF: 11, damage: 0.5, baseKb: 123, growthKb: 0.94, angleDeg: 367, carry: true },
                { delayF: 16, damage: 2.5, baseKb: 662, growthKb: 1.79, angleDeg: 73 },
              ] : [
                { delayF: 1, damage: 2.0, baseKb: 309, growthKb: 3.17, angleDeg: 75 },
              ],
            });
          } else {
          atk.spawned = true;
          if (spec.behavior === "flare") {
            // フレア (本家): ため段階で弾の種類・ダメージ・爆発が変わる。
            // 段階 0: 火の玉 3% + 爆発 10.5% (接触 3F 後)。段階 1: 火の玉 3.5% + 3 段爆発。
            // 段階 2: 火の玉 6% + 3 段爆発 (反射・吸収もすり抜ける)。
            // 弾速 600px/s はドラフトの仮置き (未確認)。
            // 段階 1/2 の火の玉ふっとびはドラフトに値がないため段階 0 と同値で近似。
            // 射程順序 (SmashWiki「Flare / Megaflare / Gigaflare」): フレアが最長で
            // 終点の約 2/3、メガフレアはその半分弱、ギガフレアは近接範囲のみ。
            // 射程は寿命で付ける (C-2106-NEW15): 真の射程 (フレア約 575px・
            // メガ約 290px・ギガ約 90px) ÷ 弾速 600px/s → 寿命 0.96s / 0.48s /
            // 0.15s。旧 2.5/2.0/1.5s は射程 1500/1200/900px で 2.6-10 倍長かった。
            const stage = Math.round(atk.charge ?? 0);
            const kind = stage >= 2 ? "gigaflare" : stage === 1 ? "megaflare" : "flare";
            const fbDmg = stage >= 2 ? 6 : stage === 1 ? 3.5 : 3;
            spawnProjectile(state, f, kind, {
              damage: fbDmg, baseKb: 308, growthKb: 0.28, lift: 60,
              vx: f.facing * (spec.projSpeed ?? 600), radius: stage >= 2 ? 30 : 22,
              life: stage >= 2 ? 0.15 : stage === 1 ? 0.48 : 0.96, gravity: 0, staleKind: "neutralB",
              angleDeg: 82, hitlagMult: 0.5, effect: "magic",
              explodeStages: FLARE_EXPLOSION_STAGES[stage] ?? FLARE_EXPLOSION_STAGES[0],
              blastRadius: 90,
            });
          } else if (spec.behavior === "shadowFlare") {
            // シャドウフレア (本家): サージ (闇の波) を出す。サージは 2 段ダメージ
            // (C-2106-NEW17。UFD: 近 2.1% / 遠 1.6% (無ため)・近 5% / 遠 4.5%
            // (フル)。近 = 発生位置から 150px 以内、遠 = それ以上。150px は仮置き)。
            // スフィアはサージのヒット時に付く (17F〜 で 2 個、26F〜 で 3 個)。
            // サージの射程 (溜め段階別) は未確認のため弾速 600・寿命 2.5 秒で近似。
            const cF = atk.charge ?? 0;
            const surgeNear = 2.1 + 2.9 * Math.min(1, cF / 34);
            const surgeFar = 1.6 + 2.9 * Math.min(1, cF / 34);
            const spheres = cF >= 26 ? 3 : cF >= 17 ? 2 : 0;
            spawnProjectile(state, f, "shadowFlare", {
              damage: surgeNear, dmgFar: surgeFar, baseKb: 82, growthKb: 0.41, lift: 60,
              vx: f.facing * (spec.projSpeed ?? 600), radius: 24,
              life: 2.5, gravity: 0, staleKind: "sideB",
              angleDeg: 361, effect: "darkness",
              sphereCount: spheres,
            });
          } else if (spec.behavior === "gyro") {
            // ジャイロ (本家): ため量でダメージ・ふっとびが変わる。
            // 無ため 7.4% / フル 10.7%。KB は UFD の BKB 5–8 / KBG 2–4 から換算。
            // 発射速度 700px/s・重力 300 は未確認の仮置き (TODO)。
            // 失敗モーション (atk.fail) のときは発射しない。
            if (!atk.fail) {
              const c = Math.min(1, Math.max(0, atk.charge ?? 0));
              spawnProjectile(state, f, "gyro", {
                damage: 7.4 + 3.3 * c, baseKb: 38 + 9 * c, growthKb: 0.11 + 0.08 * c, lift: 120,
                vx: f.facing * 700, radius: spec.radius, life: 2.0, gravity: 300,
                angleDeg: 361, staleKind: "downB", gyroCharge: c,
              });
            }
          } else if (spec.behavior === "roboBeam") {
            // ロボビーム (本家): 時間経過の自動チャージで弾が変わる。
            // 未チャージは近接のみ。160F〜 ロボビーム 4.5% (判定 F25-43)、860F〜
            // スーパーロボビーム 15% (判定 F25-66)。ビームは貫通する。
            // 弾速 800px/s は未確認の仮置き (TODO)。寿命は UFD の判定窓から。
            // リコシェ (壁・床で跳ね返る) はエンジンに壁反射の仕組みがなく未実装 (TODO)。
            const beamF = f.robBeamT * 60;
            const stage = beamF >= 860 ? 2 : beamF >= 160 ? 1 : 0;
            f.robBeamT = 0;
            if (stage === 1) {
              spawnProjectile(state, f, "roboBeam", {
                damage: 4.5, baseKb: 413, growthKb: 0.98, lift: 60,
                vx: f.facing * 800, radius: 16, life: 18 / 60, gravity: 0,
                angleDeg: 60, staleKind: "neutralB", pierce: true, effect: "electric",
              });
            } else if (stage === 2) {
              spawnProjectile(state, f, "roboBeam", {
                damage: 15, baseKb: 309, growthKb: 2.76, lift: 60,
                vx: f.facing * 800, radius: 24, life: 41 / 60, gravity: 0,
                angleDeg: 45, staleKind: "neutralB", pierce: true, effect: "electric",
              });
            }
          } else if (spec.behavior === "chargeShot") {
            // チャージショット (NEW_CHARS N10): ため量でダメージ・速度・
            // 大きさ・ふっとびが線形に変わる (5%→28%、700→1000px/s)。
            // ダメージ・ふっとびは SmashWiki 技術ページ式と一致 (5→28%・BKB 14→46・
            // KBG 42→50 → 比率法で 116/1.11→144/5.67。2026-11-25 0506 NEW15 で検証)。
            // 弾速 700→1000px/s・半径 16→30px は近似値（未確認。半径の px/u 換算は未確立）。
            const c = f.samusCharge;
            spawnProjectile(state, f, "chargeShot", {
              damage: 5 + 23 * c, baseKb: 116 + 28 * c, growthKb: 1.11 + 4.56 * c, lift: 120,
              vx: f.facing * (700 + 300 * c), radius: 16 + 14 * c,
              // S-SH6: チャージショットのシールド削りはため量で変わる (本家 Shield
              // damage 表: 未ため -2.5、フルため -7)。
              // C-N5: 弾の寿命は本家 60F (1.0 秒)。旧 2.5 秒 (150F) は 2.5 倍。
              // シールド削りは線形 -2.5 - 4.5×c (本家 Shield damage 表)。
              life: 1.0, gravity: 0, staleKind: "neutralB", shieldBonus: -2.5 - 4.5 * c,
            });
            f.samusCharge = 0;
            f.samusCharging = false;
          } else if (spec.behavior === "homingMissile" && atk.superMissile) {
            // スーパーミサイル (NEW_CHARS N8): 直線で速い (900px/s)。12%、
            // シールド削り 5 (SmashWiki「Shield damage」の Ultimate 表: Missile (Super) 5。
            // 旧 15 は近似値（未確認）だった)。弾寿命 87F (UFD「弾はF87まで持続」。
            // 発生起点が技開始か弾生成かは未確認のため、弾生成から 87F として実装)。
            spawnProjectile(state, f, "superMissile", {
              damage: 12, baseKb: 305, growthKb: 3.44, lift: 120,
              vx: f.facing * 900, radius: 18, life: 87 / 60, gravity: 0,
              shieldBonus: 5, staleKind: "sideB",
            });
          } else if (spec.behavior === "homingMissile") {
            // ホーミングミサイル (NEW_CHARS N8): 8%、速度 520、85F まで操舵する。
            // シールド削り 1 (SmashWiki「Shield damage」の Ultimate 表: Missile (homing) 1)。
            // 弾寿命 118F (UFD「弾はF118まで持続」。判定窓 F18–137 ≒ 119F と整合)。
            spawnProjectile(state, f, "homingMissile", {
              damage: 8, baseKb: 164, growthKb: 0.94, lift: 120,
              vx: f.facing * 520, radius: 14, life: 118 / 60, gravity: 0,
              homeT: 85 / 60, shieldBonus: 1, staleKind: "sideB",
            });
          } else if (spec.behavior === "samusBomb") {
            // ボム (NEW_CHARS N12): 83F で自動爆発。爆発 5%・60°・BKB 40/KBG 30
            // → 比率法 252/0.79 (0506 NEW15)。接触 4% は下の接触分岐で別判定。
            // モーフボール状態 (47F) は UI が描画に使う。
            spawnProjectile(state, f, "bomb", {
              damage: 5, baseKb: 252, growthKb: 0.79, lift: 120,
              vx: 0, vy: 0, radius: 18, life: 2.0, gravity: 900,
              // S-SH6: ボムのシールド削りは +6 (本家 Shield damage 表)。
              fuse: 83 / 60, staleKind: "downB", shieldBonus: 6, angleDeg: 60,
            });
            f.samusBallT = 47 / 60;
          } else if (spec.behavior === "eggThrow") {
            // タマゴ投げ (NEW_CHARS N6): 角度は上 90° / 下 18° / それ以外 58°。
            // 速度 700px/s、重力 900、寿命 46F は近似値（未確認）。
            const angle = input.up ? 90 : input.down ? 18 : 58;
            const rad = (angle * Math.PI) / 180;
            spawnProjectile(state, f, "egg", {
              damage: 6, baseKb: 260, growthKb: 2.8, lift: 160,
              vx: f.facing * Math.cos(rad) * 700,
              vy: -Math.sin(rad) * 700,
              // S-SH6: タマゴ投げのシールド削りは -3 (本家 Shield damage 表)。
              radius: 22, life: 46 / 60, gravity: 900, staleKind: "upB", shieldBonus: -3,
            });
          } else {
            spawnProjectile(state, f, spec.projectile, {
              // ブーメラン (C-L1。本家): スマッシュ投げは 1.2倍 (8%→9.6%)。
              damage: spec.projectile === "boomerang" && atk.smashThrow ? spec.damage * 1.2 : spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
              vx: f.facing * (spec.projSpeed ?? 500),
              // ブーメラン (C-L1。本家): 上/下入力で角度を変える (±240px/s)。
              vy: spec.projectile === "bomb" ? -260 : spec.projectile === "boomerang" ? (input.up ? -240 : input.down ? 240 : 0) : 0,
              radius: spec.radius,
              // ファイアボールの寿命は 71F (C-MA2。本家: 技開始から 88F、発生 F17 から約 71F 後)。
              // でんきショックの寿命は 95F (C-0506-NEW3。本家 UFD の判定窓は F86-114 まで。
              // 発生 F19 + 95F で約 F114 まで。旧 100F は約 F119 までで 5F 長かった)。
              // ブーメラン (C-L1。本家): 総飛行はチルト 124F・スマッシュ投げ 165F
              // (発生 F27 から戻り終了 F151/F192 まで)。
              // リモートボム (C-L2。本家): 30秒残る。
              life: spec.projectile === "fireball" ? 71 / 60 : spec.projectile === "thunderJolt" ? 95 / 60 : spec.projectile === "boomerang" ? (atk.smashThrow ? 165 / 60 : 124 / 60) : spec.projectile === "crown" ? 2.2 : spec.projectile === "bomb" ? 30 : spec.projectile === "cannonball" ? 2.0 : 2.5,
              gravity: spec.projGravity ?? 0,
              // リモートボム (C-L2。本家): 自動爆発は 30秒後。爆風半径 約82px。
              // 持ち主にも当たる (hitsOwner)。
              fuse: spec.projectile === "bomb" ? 30 : undefined,
              blastRadius: spec.projectile === "bomb" ? 82 : undefined,
              smashThrow: spec.projectile === "boomerang" ? !!atk.smashThrow : undefined,
              hitsOwner: spec.projectile === "bomb" ? true : undefined,
              electric: spec.projectile === "thunderJolt",
              // ヒット火花の属性 (V-SP1): ファイアボールは炎、でんきショックは電気。
              effect: spec.effect ?? (spec.electric || spec.projectile === "thunderJolt" ? "electric" : undefined),
              crownOwner: spec.projectile === "crown" ? f.id : undefined,
              // リンクのリモートボムの持ち主 (L-NEW-2。サムスのボムは別スポーンのため付かない)。
              bombOwnerId: spec.projectile === "bomb" ? f.id : undefined,
              // 王冠は直接飛び道具 (C-KR1c。本家: Direct。パリィ時は防御側 +8F)。
              direct: spec.projectile === "crown" ? true : undefined,
              staleKind: atk.kind,
              // ファイアボールのヒットラグ倍率 0.6 (C-MA2。Dragdown)。
              hitlagMult: spec.behavior === "fireball" ? 0.6 : undefined,
              // 吹っ飛び角度・シールドストゥン倍率 (196Z3 5-2・2-2。砲弾 60° など)。
              angleDeg: spec.angleDeg,
              shieldstunMult: spec.shieldstunMult,
              // S-SH6: 技別シールド削り (SpecialDef.shieldBonus。ファイアボール -2.5、
              // ブーメラン -4、王冠投げ -4.5、サンダージョルト -2.5 などはキャラ定義側)。
              shieldBonus: spec.shieldBonus,
              airFired: !(atk.grounded ?? f.grounded),
            });
            // 王冠を投げた: 頭からなくなる (本家と同じ)。戻ってくる・拾う・
            // 12 秒で頭に戻るのは王冠ロジック (updateProjectiles / updateCrownItems) が扱う。
            if (spec.projectile === "crown" && f.charId === "krool") f.crown = "away";
          }
          }
          // ハンドスラップは窓別ヒットのため専用ブロック (上の stone 付近) で扱う。
          // ここ (単発の spawned チェーン) からは外した (196M。二重発火防止)。
        }
      }
      // かみなりの衝撃波・無敵 (P-12。本家: 自己ヒット時に F34-36 に 15% の衝撃波、
      // F34-43 に全身無敵。自己ヒット検出は飛び道具ヒット処理側で予約する)。
      if (spec?.behavior === "thunder" && atk.thunderSelfHit === true && atk.thunderShockFired !== true && atk.t >= 33 / 60) {
        atk.thunderShockFired = true;
        fireStoneShockwave(state, f, d, "downB");
        // 無敵 10F (F34-43)。invuln は秒単位。
        f.invuln = Math.max(f.invuln, 10 / 60);
      }
      // ブランダーバスの吸引 (F30-50 の B 入力。196Z3 2-1)。
      // 砲弾を発射した後、F30-50 に B を押すと吸引に入る (発射した砲弾を
      // 吸い戻して撃ち返す・相手を吸い込む)。B を押していなければ入らない。
      if (beh === "cannonball" && f.charId === "krool" && atk.spawned && !atk.vacuum && frame >= 29 && frame <= 50 && input.special) {
        atk.vacuum = true;
        atk.vacuumT = 0;
        atk.totalOverride = atk.t + 120 / 60;
      }
      // ブランダーバスの吸引の進行 (196Z3 2-1。本家: B 押し続けで吸引。
      // 風で相手・飛び道具を引き寄せ、掴み箱で飲み込み、3 方向に吐き出す。
      // カービィ inhale の基盤 (swallowed / swallowing) を流用する)。
      if (beh === "cannonball" && f.charId === "krool" && atk.vacuum) {
        atk.vacuumT = (atk.vacuumT ?? 0) + STEP;
        // C-2106-NEW1: 真空の吸い込みは開始から 7F 後 (UFD「Blunderbuss, Vacuum」
        // 発生 7F・SmashWiki「6 frames, making it Frame 31」。開始 F25 → 吸い込み F31)。
        // 開始直後の 6F は風箱・飲み込み箱・弾の吸引を働かせない。
        // 比較は真空フレーム数 (bf と同じ +1e-9 慣習): vacuumT の 1/120 加算の
        // 累積誤差で 7/60 との直接比較が 1 サブティック遅れるため (14 回加算で
        // 0.11666666666666665 < 7/60 になる)。floor 形なら真空 7F 目で開く。
        const vacuumSucking = Math.floor(((atk.vacuumT ?? 0) + 1e-9) * 60) >= 7;
        // 銃口: 体中心から前方 60px・高さ 42% (砲弾の発生位置と同じ高さ)。
        const muzzle = { x: f.x + f.w / 2 + f.facing * 60, y: f.y + f.h * 0.42 };
        // 風箱: 前方約 200px・上下 80px の相手を銃口へ引き寄せる (~150px/s)。
        // 位置の引き寄せはステージの風と同じ方法 (x へ直接加算)。
        // C-2106-NEW1: 吸い込み開始前 (vacuumSucking が false) は風箱・飲み込み箱は働かない。
        if (vacuumSucking) for (const o of state.fighters) {
          if (o === f || o.respawn > 0 || o.stocks <= 0 || o.invuln > 0 || o.ledge || o.grabbedBy != null || o.buried > 0 || o.crumple > 0) continue;
          const relX = (o.x + o.w / 2) - muzzle.x;
          const relY = (o.y + o.h / 2) - muzzle.y;
          if (Math.abs(relX) < 200 && Math.abs(relY) < 80 && (Math.sign(relX) === f.facing || Math.abs(relX) < 40)) {
            o.x -= Math.sign(relX) * 150 * STEP;
            // 掴み箱: 銃口の近く (|relX|<50・|relY|<60) で飲み込む (1 人まで)。
            if (Math.abs(relX) < 50 && Math.abs(relY) < 60 && o.swallowed == null && f.swallowing == null) {
              o.swallowed = { by: f.id, t: 1.6 };
              f.swallowing = o.id;
              atk.vacuumSwallowT = 0;
            }
          }
        }
        // 飛び道具の吸引: 自分の砲弾は引き戻して 17% で撃ち返し、敵の弾は吸収して消す。
        // C-2106-NEW1: 吸い込み開始前は弾の吸引も働かない。
        let absorbedOwnCannonball = false;
        if (vacuumSucking) for (const p of state.projectiles) {
          if (p.life <= 0) continue;
          const relX = p.x - muzzle.x;
          const relY = p.y - muzzle.y;
          // 遠くまで逃げた撃ち返し弾は再吸収可にする (reshoot を外す)。
          if (Math.abs(relX) > 250 && p.reshoot) p.reshoot = false;
          // 撃ち返したばかりの砲弾は吸わない (再吸収ループ防止)。
          if (p.reshoot) continue;
          if (Math.abs(relX) < 200 && Math.abs(relY) < 80 && (Math.sign(relX) === f.facing || Math.abs(relX) < 40)) {
            if (p.kind === "cannonball" && p.owner === f.id) {
              // 自分の砲弾は引き戻す。速度を銃口向きに上書きする (700px/s の
              // 飛翔を 300px/s の引き寄せでは逆転できないため)。
              p.vx = -f.facing * 500;
              p.vy = 0;
              p.gravity = 0;
              if (Math.abs(relX) < 30 && Math.abs(relY) < 30) {
                p.life = 0;
                absorbedOwnCannonball = true;
              }
            } else {
              // 敵の飛び道具は銃口へ引き寄せ、届いたら消す。
              p.x -= Math.sign(relX) * 300 * STEP;
              p.y -= Math.sign(relY) * 300 * STEP;
              if (Math.abs(muzzle.x - p.x) < 30 && Math.abs(muzzle.y - p.y) < 30) p.life = 0;
            }
          }
        }
        // 吸収した自分の砲弾は 17% で撃ち返す (C-2106-NEW3。KH: 17%・60°・
        // BKB55/KBG87 → 比率法 289/6.21、反射不可。UFD「Second Shot」
        // 18.0/17.0 (Person/Cannonball) の Cannonball 列も 17.0。
        // 旧 18%・65°・BKB60/KBG90 → 302/6.80 は Person 列 (18%) を
        // 砲弾の値と取り違えたもの。吐き出しの相手への 12% は別途正しい)。
        // 死んだ砲弾は配列から抜いてから撃つ (spawnProjectile のキャップは
        // life を見ないため、同ティックに撃つと 1 発制限に引っかかる)。
        if (absorbedOwnCannonball) {
          // K5: 吸い込み完了。ここからは B 離しで真空が終わる (通常動作へ戻る)。
          atk.vacuumFromBall = false;
          state.projectiles = state.projectiles.filter((p) => p.life > 0 || p.kind !== "cannonball" || p.owner !== f.id);
          spawnProjectile(state, f, "cannonball", {
            damage: 17, baseKb: 289, growthKb: 6.21, lift: 120,
            vx: f.facing * 700, radius: 26, life: 2.0, gravity: 0,
            angleDeg: 60, staleKind: "neutralB", reshoot: true, reflectable: false,
          });
        }
        // 飲み込み後の吐き出し: 飲んでから 21F で入力方向に吐き出す (12%)。
        // 前: 42° BKB75/KBG69 → 467/3.65、上: 89° BKB90/KBG38 → 517/2.01、
        // 後ろ: 42° BKB75/KBG48 → 447/2.54 (比率法換算)。
        if (f.swallowing != null && atk.vacuumSwallowT != null) {
          atk.vacuumSwallowT += STEP;
          if (atk.vacuumSwallowT >= 21 / 60) {
            const v = state.fighters.find((o) => o.id === f.swallowing);
            if (v && v.swallowed != null) {
              const hDir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
              const isBack = hDir === -f.facing;
              const isUp = input.up;
              const spitAngle = isUp ? 89 : 42;
              const spitBase = isUp ? 517 : isBack ? 447 : 467;
              const spitGrowth = isUp ? 2.01 : isBack ? 2.54 : 3.65;
              const spitDir = (isBack ? -f.facing : f.facing) as 1 | -1;
              v.swallowed = null;
              f.swallowing = null;
              atk.vacuumSwallowT = undefined;
              applyHit(state, f, v, {
                damage: 12, baseKb: spitBase, growthKb: spitGrowth, lift: 0,
                dir: spitDir, x: muzzle.x, y: muzzle.y, heavy: false,
                staleKind: "neutralB", angleDeg: spitAngle,
              });
              // 吐き出したら吸引も攻撃も終わる。
              atk.vacuum = false;
              atk.totalOverride = atk.t;
            } else {
              f.swallowing = null;
              atk.vacuumSwallowT = undefined;
            }
          }
        }
        // 終了条件: B を離したか、最大 120F。飲み込み中は吐き出しまで続ける
        // (最大で飲んでから 21F 延びる)。時間切れで飲み込み中の相手がいたら
        // 吐き出さずに放す (ダメージなし・上に軽く弾く)。
        const hasSwallowed = f.swallowing != null && atk.vacuumSwallowT != null;
        // K5: タップ始動の真空は B 離しで終わらない (吸い込み完了か 120F で終わる)。
        const released = !input.special && !atk.vacuumFromBall && !hasSwallowed;
        if (released || ((atk.vacuumT ?? 0) >= 120 / 60 && !hasSwallowed)) {
          if (f.swallowing != null) {
            const v = state.fighters.find((o) => o.id === f.swallowing);
            if (v) {
              v.swallowed = null;
              v.vx = f.facing * 300;
              v.vy = -240;
              v.hitstun = 0.3;
            }
            f.swallowing = null;
            atk.vacuumSwallowT = undefined;
          }
          atk.vacuum = false;
          atk.totalOverride = atk.t;
        }
      }
      // ---- スティーブの必殺ワザ (本家 §1-§4) ----
      // トロッコ (横必殺): 発生が明けたらトロッコを出して乗る (本家 §1)。
      if (beh === "minecart" && !atk.spawned && !atk.fail && atk.t >= d.startup - 1 / 60) {
        atk.spawned = true;
        spawnSteveCart(state, f);
      }
      // TNT の空中ストール (196M。SmashWiki: "using TNT while airborne will stall
      // Steve in the air momentarily")。設置 (F18) まで落下を止める。
      if (beh === "tnt" && !atk.grounded && !atk.fail && frame < d.startupF - 1) {
        f.vy = 0;
      }
      // TNT (下必殺): 発生が明けたら設置する (本家 §3)。
      if (beh === "tnt" && !atk.spawned && !atk.fail && atk.t >= d.startup - 1 / 60) {
        atk.spawned = true;
        placeSteveTnt(state, f);
      }
      // 作業台召喚 (シールド＋必殺): 発生 7F で新しい作業台を出す (本家 §4)。
      if (beh === "summonBench" && !atk.spawned && atk.t >= d.startup - 1 / 60) {
        atk.spawned = true;
        summonSteveBench(state, f);
      }
      // 通常必殺 (採掘・クラフト・ブロック): モードを決める (本家 §4)。
      // 空中 = ブロック、作業台の近く = クラフト、それ以外 = 採掘。
      if (beh === "mine" && atk.steveMode == null) {
        if (!f.grounded) {
          atk.steveMode = "block";
          atk.mineDur = 15 / 60;
        } else if (steveNearBench(state, f)) {
          atk.steveMode = "craft";
          atk.mineDur = 45 / 60;
        } else {
          atk.steveMode = "mine";
          const terrain = steveMineTerrain(state.stageId);
          const baseF = STEVE_MINE_TIME[terrain];
          const mult = f.steveTool.tier === "fist" ? 2.0 : STEVE_TOOL_MINE_MULT[steveTierIdx(f.steveTool.tier)];
          atk.mineDur = (baseF * mult) / 60;
          atk.mineMat = steveMineNext(f, state.stageId);
          atk.mineTool = steveMineTool(terrain, state.stageId);
          // 掘り終わり後の硬直 (138 / STEVE_BENCH (b)-11): 素材取得は mineDur
          // だが総時間は本家 UFD 通り 45F (ダイヤ 56F)。素手×鉄 (48F) のように
          // mineDur の方が長い場合は mineDur が総時間になる。
          atk.mineTotal = Math.max((atk.mineMat === "diamond" ? 56 : 45) / 60, atk.mineDur);
        }
      }
      if (beh === "mine" && atk.steveMode === "mine") {
        // 採掘中はジャンプでだけ中断できる (本家 §4: 歩きながら掘り続け、ジャンプ
        // だけがキャンセル)。移動入力では中断しない (neutralB の moveScale 0.35
        // で歩きながら掘る。STEVE_BENCH (b)-5)。
        if (input.jump && !f.prevJump) {
          f.attack = null;
          f.attackCooldown = 0.03;
        } else if (!atk.spawned && (atk.t + 1e-9) >= (atk.mineDur ?? 0)) {
          atk.spawned = true;
          // 採掘の完了: 前に作業台があれば、ツルハシで掘って壊す (STEVE_HUD A-3)。
          // 作業台に 10 ダメージ。壊れたら木 1 を返す (マイクラでは掘ると回収できる)。
          // 作業台が前にない場合は自分のブロックか地形から素材を得る。
          let minedBench = false;
          const bench = state.steveBench;
          if (bench) {
            const r = steveBenchRect(bench);
            const zx0 = f.facing > 0 ? f.x + f.w : f.x - STEVE_BENCH_MINE_REACH;
            const zx1 = f.facing > 0 ? f.x + f.w + STEVE_BENCH_MINE_REACH : f.x;
            if (r.x + r.w > zx0 && r.x < zx1 && r.y + r.h > f.y - 10 && r.y < f.y + f.h + 10) {
              minedBench = true;
              bench.hp -= STEVE_BENCH_MINE_DMG;
              bench.hitCd = 0.3;
              if (bench.hp <= 0) {
                state.steveBench = null;
                state.steveBenchRespawn = { owner: bench.owner ?? 0, t: 4 };
                f.steveMats.wood = Math.min(100, f.steveMats.wood + 1);
                pushSteveMinePop(state, "wood");
              }
            }
          }
          if (!minedBench) {
            // 自分のブロックの上で掘るとブロックが壊れて素材は得られない
            // (本家 §4 / STEVE_BENCH (b)-10)。
            const ownBlock = state.steveBlocks.find((b) => f.grounded && Math.abs(f.y + f.h - b.y) < 3 && f.x + f.w > b.x && f.x < b.x + b.w);
            if (ownBlock) {
              ownBlock.hp = 0;
            } else {
              steveGrantMine(state, f, atk.mineMat);
            }
          }
          // NB 長押しで掘り続ける (138 / STEVE_BENCH (d)): B を押したままなら
          // 間を置かずに次の採掘を開始する (次の素材・所要時間を決め直す)。
          // 離していたらこのまま mineTotal (45F) まで硬直して技が終わる。
          // 空中に落ちていたらループしない (空中で掘り続けるのを防ぐ)。
          if (input.special && f.grounded) {
            atk.t = 0;
            atk.spawned = false;
            const terrain = steveMineTerrain(state.stageId);
            const baseF = STEVE_MINE_TIME[terrain];
            const mult = f.steveTool.tier === "fist" ? 2.0 : STEVE_TOOL_MINE_MULT[steveTierIdx(f.steveTool.tier)];
            atk.mineDur = (baseF * mult) / 60;
            atk.mineMat = steveMineNext(f, state.stageId);
            atk.mineTool = steveMineTool(terrain, state.stageId);
            atk.mineTotal = Math.max((atk.mineMat === "diamond" ? 56 : 45) / 60, atk.mineDur);
          }
        }
      }
      if (beh === "mine" && atk.steveMode === "craft") {
        // クラフト中はジャンプ・シールド・回避・攻撃でキャンセルできる (本家 §4)。
        // キャンセルしても素材は失われない。
        // 注意: 開始した必殺ボタン自身のエッジではキャンセルしない (開始と同ティックで
        // 消えてしまうため)。6F 以降の必殺ボタンでキャンセルできる。
        // 必殺バッファ (P1) で拾う。
        const mineSpecialCancel = f.specialBuffer > 0 && atk.t >= 5 / 60;
        if ((input.jump && !f.prevJump) || (input.shield && !f.prevShield) || (input.attack && !f.prevAttack) || mineSpecialCancel) {
          if (mineSpecialCancel) { f.specialBuffer = 0; f.holdUsedSpecial = true; }
          f.attack = null;
          f.attackCooldown = 0.03;
        } else if (!atk.spawned && (atk.t + 1e-9) >= (atk.mineDur ?? 0)) {
          atk.spawned = true;
          steveCraft(state, f);
        }
      }
      if (beh === "mine" && atk.steveMode === "block") {
        // ブロック設置: 発生 4F で真下に置く (本家 §4)。
        if (!atk.spawned && atk.t >= 3 / 60) {
          atk.spawned = true;
          placeSteveBlock(state, f);
        }
      }
      // 金床 (空下): 最速で F25 から金床を飛び降りられる (本家 §5)。
      if (f.charId === "steve" && atk.kind === "dair" && !atk.fail && atk.t >= 24 / 60 && input.jump && !f.prevJump) {
        f.attack = null;
        f.jumpBuffer = 0.15; f.jumpFromTap = false;
        f.attackCooldown = 0.03;
      }
      // すいこみ: 前方の相手を吸い込む
      if (beh === "inhale" && inActive && f.swallowing == null) {
        const victim = state.fighters.find(
          (o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge && o.grabbedBy == null && o.swallowed == null && o.buried <= 0,
        );
        if (victim) {
          const dx = victim.x + victim.w / 2 - (f.x + f.w / 2);
          const dy = victim.y - f.y;
          if (Math.abs(dx) < 90 && Math.abs(dy) < 60 && Math.sign(dx) === f.facing) {
            // K-2: 吸い込み持続は本家 %-依存 (SmashWiki「Inhale」:
            // 180 + 1.1t - k [F]、t = 吸われた側の%、k = カービィの%。
            // 最大 290F、最低 14F。旧は固定 96F (1.6s))。
            victim.swallowed = { by: f.id, t: Math.max(14, Math.min(290, 180 + 1.1 * victim.damage - f.damage)) / 60 };
            f.swallowing = victim.id;
            // K-28: 吸い込み成功で使い切った空中ジャンプを全回復 (本家。SmashWiki「Final Cutter」)。
            f.jumpsLeft = maxAirJumps(f);
            victim.attack = null;
            victim.smashCharge = null;
          }
        }
        // K-5: 飛び道具の吸い込み (本家: インヘイルは飛び道具も吸える。吸った弾は
        // 消えるだけで、コピー能力は付かない。能力はファイター吸い込み時のみ)。
        // 判定はファイターと同じ箱 (中心間 |dx|<90・|dy|<60・前方)。ブランダーバス
        // (11144-11181) と同じく p.life = 0 で消し、updateProjectiles 末尾 (:6299)
        // で配列から除去される。吸い込みは継続する (f.swallowing は立てないため、
        // 1 回の吸い込みで複数弾を吸える)。演出・効果音は追加しない (既存の吸い込み
        // 接続にも専用演出はない)。引き寄せ演出は別途 (ブランダーバスのような
        // 300px/s の引き寄せは本項目では行わず、箱に入った瞬間に消す)。
        for (const p of state.projectiles) {
          if (p.owner === f.id || p.kind === "crown" || p.life <= 0) continue;
          const dx = p.x - (f.x + f.w / 2);
          const dy = p.y - (f.y + f.h / 2);
          if (Math.abs(dx) < 90 && Math.abs(dy) < 60 && Math.sign(dx) === f.facing) {
            p.life = 0;
          }
        }
      }
      // すいこみの吸引ウィンドボックス (K-27。本家: ループ F11-44 の間、相手を口元へ引き寄せる。
      // Windbox 0%・160°・BKB 30/25・KBG 100・再ヒット間隔 10F。
      // ボルケーノキック吸引 (G-2) と同型の速度引き寄せ。範囲・速度は近似値（未確認）。
      // 吸引は inActive (F10-44) の間だけ行い、K-29 の B 保持ループ中も続く。
      if (beh === "inhale" && inActive && f.swallowing == null) {
        const lastF = atk.inhalePullLastF ?? -99;
        if (Math.floor(frame) - lastF >= 10) {
          atk.inhalePullLastF = Math.floor(frame);
          const mouthX = f.x + f.w / 2 + f.facing * 20;
          const mouthY = f.y + f.h * 0.3;
          for (const o of state.fighters) {
            if (o === f || o.respawn > 0 || o.stocks <= 0 || o.invuln > 0 || o.ledge) continue;
            if (o.hitstun > 0 || o.tumble) continue;
            if (o.swallowed != null || o.grabbedBy != null) continue;
            const oCx = o.x + o.w / 2;
            const oCy = o.y + o.h / 2;
            const dx = mouthX - oCx;
            const dy = mouthY - oCy;
            const dist = Math.hypot(dx, dy);
            if (dist > 170 || dist < 1) continue;
            const pull = 350;
            o.vx = (dx / dist) * pull;
            o.vy = (dy / dist) * pull;
          }
        }
      }
      // ストーン着地: 衝撃波 (地上で使った場合)。クッパボム地上版は着地時に
      // 衝撃波 (C-B3。本家)。F0 での即発火は誤りだったため、クッパはここで
      // 発火しない (上昇・落下を経て着地したときに発火する)。
      // カービィの地上版ストーンは着地ヒット F11 (UFD) のため、F11 未満では発火しない。
      // 空中版は着地した時点で F11 を過ぎているため影響なし。
      // ガノンの地上版ウィザードフットに衝撃波は無い (本家。衝撃波は空中版の着地時のみ)。
      // 地上版は上の体当たり分岐 (G-9b 編集 2) で 14%/16% を出すため、ここでは発火しない。
      if (beh === "stone" && f.grounded && !atk.spawned && f.charId !== "bowser" && f.charId !== "ganondorf" && (f.charId !== "kirby" || (atk.t + 1e-9) * 60 >= 11)) {
        atk.spawned = true;
        fireStoneShockwave(state, f, d, atk.kind);
      }
      // 多段ヒット (上昇系・トルネード): 0.09 秒ごとに小ダメージ
      // ファイアブレス (C-B15。本家): 炎は 7F ごとに 1.8%。旧 0.09秒 (5.4F)・
      // 3% は本家の約半分の間隔で 2倍近いダメージだった。劣化で最大半分になる。
      if (isMulti && inActive) {
        const last = atk.lastHitAt ?? -1;
        const tickInterval = beh === "tornado" && f.charId === "bowser" ? 7 / 60 : 0.09;
        if (atk.t - last >= tickInterval) {
          const center = hitboxCenter(f, d);
          // ファイアブレスの角度 (本家 §14-10: 上 50° / 下 40°)。スティック上下で
          // 炎の向きとふっとばし角度が変わる。トルネード以外の多段ヒットには影響しない。
          const tiltUp = beh === "tornado" && input.up;
          const tiltDown = beh === "tornado" && input.down;
          const hx = tiltUp ? center.x + f.facing * d.reach * 0.36 : tiltDown ? center.x + f.facing * d.reach * 0.42 : center.x;
          const hy = tiltUp ? center.y - d.reach * 0.77 : tiltDown ? center.y + d.reach * 0.64 : center.y;
          // S-2106-20(a): パリィ窓中はフルシールドバブル越しのヒットも検出する (上の find の parryBubbleHit)。
          // N-FFA-HIT: 判定に当たる相手を全員から探す (旧: 先頭の1人だけを判定し、
          // その人が範囲外だと他の相手にも当たらなかった。3〜4人乱闘で技が空振りする)。
          const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && (circleHitsBox(hx, hy, d.radius, o) || parryBubbleHit(o, hx, hy, d.radius)));
          if (victim) {
            atk.lastHitAt = atk.t;
            applyHit(state, f, victim, {
              // 天上天下 (カズヤ) の多段は 5% ずつ (本家と同じく他の上Bより重い)。
              // ファイアブレス (C-B15。本家): 7F ごとに 1.8%。劣化 (breathHeat) で
              // 最大半分になる (劣化後のダメージは報告書に無いため 0.5倍で近似)。
              damage: beh === "devilWings" ? 5 : beh === "tornado" && f.charId === "bowser" ? 1.8 * (1 - 0.5 * (f.breathHeat ?? 0)) : 3, baseKb: 120, growthKb: 1.2,
              lift: tiltUp ? 140 : tiltDown ? 0 : 60,
              dir: f.facing, x: hx, y: hy, heavy: false, noInterrupt: true,
              // F9: 傾きは angleDeg で表現する (上 50° / 下 40°。本家 §14-10)。
              // 既定は角度なし (33.7°)。旧 vyMult 1.8/0.5 は撤廃。
              angleDeg: tiltUp ? 50 : tiltDown ? 40 : undefined,
              shieldstunMult: d.shieldstunMult,
              // S-SH6: 技別シールド削り (多段チックも技全体の値。カズヤの
              // 天上天下・スピニングデーモンなど)。
              shieldBonus: d.shieldBonus ?? 0,
              // 上昇系の多段ヒットは相手を運ぶ (本家 B-1)。トルネード等は従来通り。
              // 地上版スピンはその場で回転するため運ばない。
              carry: rising,
              // S-2106-20(a): バブル越しのパリィ専用ヒット。
              bubbleOnly: !circleHitsBox(hx, hy, d.radius, victim),
              // クッパのファイアブレスは本家では間接飛び道具 (S-RF3)。
              // 飛び道具化は未実施のため、最低限パリィ (-1F) とカウンター不発を
              // 本家通りにする。反射・吸収は飛び道具実体がないため未対応 (残課題)。
              fromProjectile: beh === "tornado" && f.charId === "bowser",
            });
            // tempo P0-3: 多段チックのヒットも命中率に数える (1 技につき 1 回)。
            // atk.hits は〆の発火判定に使うため、数え済みは別フラグで管理する。
            if (!atk.hitCounted) { atk.hitCounted = true; f.attacksHit += 1; }
          }
        }
      }
      // 多段ヒットの〆 (判定終了時に本ダメージ)。ファイアブレスには〆の一撃が
      // ない (C-B15。本家: 炎はチックだけで終わる)。
      if (isMulti && !atk.hits && atk.t >= d.startup + d.active - 1 / 60 && atk.t < d.startup + d.active + 0.12 - 1 / 60 && !(beh === "tornado" && f.charId === "bowser")) {
        const center = hitboxCenter(f, d);
        // ファイアブレスの角度 (〆の一撃にも同じ傾きを適用する)。
        const tiltUp = beh === "tornado" && input.up;
        const tiltDown = beh === "tornado" && input.down;
        const hx = tiltUp ? center.x + f.facing * d.reach * 0.36 : tiltDown ? center.x + f.facing * d.reach * 0.42 : center.x;
        const hy = tiltUp ? center.y - d.reach * 0.77 : tiltDown ? center.y + d.reach * 0.64 : center.y;
        // S-2106-20(a): パリィ窓中はフルシールドバブル越しのヒットも検出する (上の find の parryBubbleHit)。
        // N-FFA-HIT: 判定に当たる相手を全員から探す (サイト1と同じ理由)。
        const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && (circleHitsBox(hx, hy, d.radius, o) || parryBubbleHit(o, hx, hy, d.radius)));
        if (victim) {
          if (!atk.hits) f.attacksHit += 1;
          atk.hits = true;
          const vInput = inputs[victim.id - 1] ?? EMPTY_INPUT;
          // デビルウィングスのフィニッシャー減衰 (K-NEW-13。本家: 〆のダメージは
          // 発火フレームで変わる。F30-31 18%・F32-33 16%・F34 13%・F35-36 10%・
          // F37 7%。フレームの区切りは UFD の窓表からの近似。F30 は発生 12F +
          // 判定 18F の直後)。
          // SYS-1: finFrame は floor((atk.t+1e-9)*60) = 実フレーム - 1。
          // コメントの F30-31/32-33/34/35-36/37 に合わせ、しきい値を 1F 早める。
          const finFrame = Math.floor((atk.t + 1e-9) * 60);
          const finDmg = beh === "devilWings" ? (finFrame <= 30 ? 18 : finFrame <= 32 ? 16 : finFrame === 33 ? 13 : finFrame <= 35 ? 10 : 7) : d.damage;
          applyHit(state, f, victim, {
            damage: finDmg, baseKb: d.baseKb, growthKb: d.growthKb,
            lift: tiltUp ? 140 : tiltDown ? 0 : d.lift,
            dir: f.facing, x: hx, y: hy, heavy: true,
            crouch: victim.grounded && !!vInput.down,
            hitlagMult: d.hitlagMult ?? 1,
            // F9: 傾きは angleDeg で表現する (上 50° / 下 40°)。既定は技定義の角度。
            angleDeg: tiltUp ? 50 : tiltDown ? 40 : d.angleDeg,
            staleKind: atk.kind,
            shieldstunMult: d.shieldstunMult,
            // クッパのファイアブレスは本家では間接飛び道具 (S-RF3。〆の一撃も同じ)。
            fromProjectile: beh === "tornado" && f.charId === "bowser",
            // S-2106-20(a): バブル越しのパリィ専用ヒット。
            bubbleOnly: !circleHitsBox(hx, hy, d.radius, victim),
          });
        }
      }
      // 多段ヒット (本家 §14-2): 技ごとに決まったフレームで小ダメージを刻む。
      // 各段は自分の窓 [startupF, startupF+activeF) の中で一度だけ当たる。
      // 最終段以外は noInterrupt (相手の攻撃を中断せず、判定に留める)。
      // 運び系 (上昇系) の小ダメージは相手を運ぶ (carry)。陳腐化は最終段だけ。
      if (multiHits && !atk.hits && !atk.skipHitThisTick) {
        const mhFrame = (atk.t + 1e-9) * 60; // +1e-9: atk.t の float 誤差で境界 tick が半フレーム遅れるのを防ぐ (28×(1/120)×60=13.999...→14。inActive/zoneFrame と同じ慣習。2026-11-19)
        let idx = atk.hitIdx ?? 0;
        if (idx < multiHits.length) {
          let h = multiHits[idx];
          const hSustain = !!h.repeatWhileFalling && !f.grounded && f.vy > 0;
          // 再押し条件 (C-L9): 再押しがなければ、窓に入った時点でその段を飛ばす
          // (リンク前スマ 2段目)。multiPress は攻撃進行側で立てる (再押し回数)。
          // pressStage 未指定 = 1 回の再押しで出る。
          // SYS-1: mhFrame も連続値で、>= startupF は実F startupF+1 で初めて真に
          // なる。段の窓 [startupF, startupF+activeF) の意図に合わせ、下限と
          // 終了判定を 1F 早める (hitRearmAt は mhFrame 単位の内部タイマーのため不変)。
          if (h.requiresPress && (atk.multiPress ?? 0) < (h.pressStage ?? 1) && mhFrame >= h.startupF - 1) {
            atk.hitIdx = idx + 1;
          } else if (!hSustain && mhFrame >= h.startupF + h.activeF - 1) {
            atk.hitIdx = idx + 1;
          } else if (mhFrame >= h.startupF - 1 && (atk.hitRearmAt ?? 0) <= mhFrame) {
            // 段ごとの判定方向 (138): h.hitDir があればそれを優先する (スティーブ
            // 下スマの後ろ多段)。未指定時は技の hitDir。
            let segDir = h.hitDir ?? d.hitDir;
            let center = hitboxCenter(f, segDir != null ? { ...d, hitDir: segDir } : d);
            // C-NEW-15: 同一ヒット ID (group) の段は、同じ相手には 2 回当たらない
            // (本家: ファイナルカッター上昇 1・2 段目は同一ヒット ID)。group に当たった
            // 相手はこの段の判定対象から外す。窓が過ぎれば次段へ進む。別の相手には当たる。
            let victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !(h.group != null && atk.hitGroups?.[h.group] === o.id) && (attackHitboxHits(f, segDir != null ? { ...d, hitDir: segDir } : d, o) || parryBubbleHit(o, center.x, center.y, d.radius)));
            // C-NEW-38: 同窓ペア段 (ピカチュウ・カービィ下スマの回転多段)。前段が
            // 外したとき、同じ窓・逆方向の次段も同じティックで試す。逐次ループの
            // ままでは前段が窓いっぱいまで残り、後ろ段の窓が同時に終わって当たら
            // ない。既存データに同窓・逆方向の隣接段はないため既存技の挙動は不変。
            // 後ろ段が当たれば両段を消費する (前段の窓は同じため、前段は終了)。
            if (!victim) {
              const h2 = multiHits[idx + 1];
              if (h2 != null && h2.startupF === h.startupF && h2.activeF === h.activeF && (h2.hitDir ?? d.hitDir) !== segDir) {
                const segDir2 = h2.hitDir ?? d.hitDir;
                const center2 = hitboxCenter(f, segDir2 != null ? { ...d, hitDir: segDir2 } : d);
                const victim2 = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !(h2.group != null && atk.hitGroups?.[h2.group] === o.id) && (attackHitboxHits(f, segDir2 != null ? { ...d, hitDir: segDir2 } : d, o) || parryBubbleHit(o, center2.x, center2.y, d.radius)));
                if (victim2) { h = h2; idx = idx + 1; segDir = segDir2; center = center2; victim = victim2; }
              }
            }
            // S-2106-20(a): パリィ窓中はフルシールドバブル越しのヒットも検出する。
            if (victim) {
              const last = idx === multiHits.length - 1;
              const vInput = inputs[victim.id - 1] ?? EMPTY_INPUT;
              // 部位別ダメージ (NEW_CHARS N1): 多段の各段もチップ・セミスパイクを
              // 解決する (マルス上スマ 2 段目のチップ 17%・空N 2 段目のチップ 9.5%)。
              // U-P0-5: 段別 tip (リンク地上回転斬りの先端 11.2/9.6/7.2/5.6%) は
              // 技全体の tip ではなく段の tip で判定する。isTipDistance は d.tip が
              // null だと常に false のため、段の tip を差し替えた def のコピーを渡す。
              const mhIsTip = h.tip != null && isTipDistance(f, victim, { ...d, tip: h.tip });
              // ため倍率 (C-L16。本家: ためスマッシュはダメージ 1.4 倍。ジャイアント
              // パンチはダメージに織り込み済みのため掛けない。通常経路と同じ式)。
              // 地上回転斬りのためは spinCharge→dmgScale 経路のため atk.charge は
              // 立たず、二重計算にならない。
              const mhChargeScale = (beh === "chargePunch" || beh === "flareBlade" || (beh === "dashHit" && f.charId === "pikachu")) ? 1 : 1 + 0.4 * (atk.charge ?? 0);
              const mhTip = mhIsTip ? h.tip * mhChargeScale * (atk.dmgScale ?? 1) : h.damage * mhChargeScale * (atk.dmgScale ?? 1);
              // チップ (C-M1): 多段のチップ段も baseKb/growthKb が上がる。
              const mhMult = mhIsTip ? tipperKbMult(f, atk.kind) : null;
              // F-NEW-11: フォックス空前の H2-H4 (idx 1-3) はキャラデータに
              // fixedKb・angleDeg がないため、エンジン側フォールバックで
              // fixedKb 50・角度 367° (オートリンク) を適用する。キャラデータ側に
              // 段別値があればそちらを優先する (下の ?? で担保)。
              const foxFairMid = f.charId === "fox" && atk.kind === "fair" && idx >= 1 && idx <= 3;
              // メテオの地上被害者分岐 (C-NEW-2): spikeGroundAngleDeg を持つ段
              // (リンク空下クリーン) は、被害者が地上にいるときだけメテオにせず
              // 指定角度 (60°) で吹っ飛ばす。空中被害者は従来通りメテオ。
              const segSpike = h.spike ?? d.spike;
              const segGroundAng = h.spikeGroundAngleDeg;
              const spikeNow = segSpike && !(victim.grounded && segGroundAng != null);
              applyHit(state, f, victim, {
                damage: mhTip,
                baseKb: mhMult ? (h.baseKb ?? d.baseKb) * mhMult.base : (h.baseKb ?? d.baseKb),
                growthKb: mhMult ? (h.growthKb ?? d.growthKb) * mhMult.growth : (h.growthKb ?? d.growthKb),
                lift: h.lift ?? d.lift,
                dir: (segDir === "back" ? -f.facing : f.facing) as 1 | -1,
                x: center.x, y: center.y, heavy: last,
                // S-2106-12: シールドポーク判定用の判定円半径 (技の radius)。
                radius: d.radius,
                // S-2106-20(a): バブル越しのパリィ専用ヒット。
                bubbleOnly: !attackHitboxHits(f, segDir != null ? { ...d, hitDir: segDir } : d, victim),
                crouch: victim.grounded && !!vInput.down,
                // 段別ヒットラグ (C-L5: リンク空中回転斬り最終段 2.0 倍)。
                hitlagMult: h.hitlagMult ?? d.hitlagMult ?? 1,
                noAttackerHitlag: d.noAttackerHitlag ?? false,
                spike: spikeNow,
                // メテオ角度 (P10: カズヤ下スマ 277°。未指定時は従来比)。
                meteorAngleDeg: d.meteorAngleDeg,
                // 段別吹っ飛び角度 (C-L9/C-L10/C-B16: リンク前スマ 2段目 48°・
                // 空下後半 60°・クッパ要塞〆 55°・空中回転斬り最終 361°)。
                // F-NEW-11: フォックス空前 H2-H4 は 367° (オートリンク)。
                // C-NEW-20: 先端角度 angleTip (リンク前スマ 1段目 先端 361°) は
                // tip 判定のときだけ優先する。
                angleDeg: (mhIsTip && h.angleTip != null) ? h.angleTip : (!spikeNow && segGroundAng != null ? segGroundAng : (h.angleDeg ?? (foxFairMid ? 367 : d.angleDeg))),
                electric: h.electric ?? d.electric,
                effect: d.effect ?? (d.electric ? "electric" : undefined),
                semiSpike: h.semiSpike ?? d.semiSpike,
                setWeight: h.setWeight ?? d.setWeight,
                noInterrupt: !last,
                // F-NEW-11: carry (オートリンク運び) をフォックス空前にも拡張する。
                // 上昇系以外では isRise が false のため、fox fair の H1-H4 (非最終段)
                // はここで carry を付ける。最終段 H5 は通常ふっとびのまま。
                carry: h.carry ?? ((isRise || (f.charId === "fox" && atk.kind === "fair")) && !last),
                staleKind: last ? atk.kind : undefined,
                // 間接・非飛び道具 (S-PR2): スティーブ上スマ全段・マルス上スマすくいのみ。
                indirect: h.indirect,
                // 固定ふっとび (S-RF1): マリオ SJP 初段・多段、サムス・スクリューアタック各段。
                // F-NEW-11: フォックス空前 H2-H4 は fixedKb 50。
                // C-NEW-15 訂正: fixedKbLateF 以降は後半値 fixedKbLate を使う
                // (ファイナルカッター上昇: 前半 FKV 117 → 後半 60。SYS-1 規約で mhFrame >= F-1)。
                fixedKb: (h.fixedKbLate != null && h.fixedKbLateF != null && mhFrame >= h.fixedKbLateF - 1) ? h.fixedKbLate : (h.fixedKb ?? (foxFairMid ? 50 : undefined)),
                // 技別ヒットストゥン補正 (S-HM1): 段別があれば段別、なければ技全体の値。
                hitstunMod: h.hitstunMod ?? d.hitstunMod,
                // シールドストゥン倍率 m (196Z3 5-2): 段別があれば段別、なければ技全体の値。
                shieldstunMult: h.shieldstunMult ?? d.shieldstunMult,
                // S-SH6: 技別シールド削り (段別があれば段別、なければ技全体の値。
                // カズヤの下段突き 2 段目 +13、スピニングデーモン→レフトフック
                // 1 段目 +2・2 段目 +4 など)。
                shieldBonus: h.shieldBonus ?? d.shieldBonus ?? 0,
              });
              // C-NEW-15: この段が group を持つ場合、当たった相手を記録する。
              // 同じ group の後続段はこの相手に当たらない (上の find で除外)。
              if (h.group != null) { (atk.hitGroups ??= {})[h.group] = victim.id; }
              if (hSustain) { atk.hitRearmAt = mhFrame + 10; } else { atk.hitIdx = idx + 1; if (last) { if (!atk.hits) f.attacksHit += 1; atk.hits = true; } }
            }
          }
        }
      }
      // 通常の近接ヒット判定
      // 下スマッシュ・セフィロス上スマの後ろ判定は専用のフレーム (backFrame /
      // backFrames) でのみ当たる (C-MA9・C-2106-NEW5)。
      // 前判定は active 窓内のみ。backFrame/backFrames が未指定のキャラは従来通り (active 窓内)。
      // backFrames は zoneFrame [実F-1, 実F-1] (実F [Fa,Fb] → [Fa-1,Fb-1])、単発 backFrame は
      // [F-1,F-1] に変換済みの値と比較する (138。2026-11-19 backFrames 修正)。
      // bf の +1e-9 は atk.t の float 誤差対策 (inActive/zoneFrame/mhFrame と同じ慣習)。
      const bf = Math.floor((atk.t + 1e-9) * 60);
      // 後ろ判定 (C-MA9 下スマ + C-2106-NEW5 セフィロス上スマ + 0506 NEW10 サムス空N):
      // backFrames / backFrame を持つ技は、指定フレームで後方にも判定が出る。
      const backHitF = (d.kind === "dsmash" || d.kind === "usmash" || d.kind === "nair") && (d.backFrames != null
        ? (bf >= d.backFrames[0] && bf <= d.backFrames[1])
        : (d.backFrame != null && bf === d.backFrame));
      if (hasMelee && !atk.hits && !atk.skipHitThisTick && (inActive || backHitF)) {
        const center = hitboxCenter(f, d);
        // N-FFA-HIT: 判定に当たる相手を全員から探す (旧: 先頭の1人だけを判定し、
        // その人が範囲外だと他の相手にも当たらなかった。3〜4人乱闘で技が空振りする)。
        // 前・後ろ・肘の順に探す (従来の優先順と同じ)。
        const frontVictim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && (attackHitboxHits(f, d, o) || parryBubbleHit(o, center.x, center.y, d.radius)));
        // S-CLANK: 相殺チェック (本家 SmashWiki「Priority」)。両者の判定円が重なれば
        // 相殺し、このティックのヒットは発生しない (強い方の技は継続する)。
        const clanked = inActive && !!frontVictim
          ? resolveClank(f, d, center, frontVictim, state.fighters.length)
          : false;
        // 下スマッシュは本家と同じく後方にも判定がある (前方円だけだと後ろの相手に空振りする)。
        let hitCenter = center;
        let hitBack = false;
        // S-2106-20(a): パリィ窓中はフルシールドバブル越しのヒットも検出する
        // (ハートボックスに届かなくてもパリィになる)。bubbleOnly は applyHit 側で
        // パリィしなければ無効化するための目印。
        let victim = frontVictim ?? null;
        let hit = !clanked && inActive && !!frontVictim;
        if (!clanked && !hit && backHitF) {
          // 上スマ・空Nの後ろ円は前判定の鏡像 (体中心線で反転)。下スマは従来通り足元レベルの円。
          const back = (d.kind === "usmash" || d.kind === "nair") ? { x: 2 * (f.x + f.w / 2) - center.x, y: center.y } : { x: f.x + f.w / 2 - f.facing * d.reach, y: f.y + f.h - 6 };
          const backVictim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && (circleHitsBox(back.x, back.y, d.radius, o) || parryBubbleHit(o, back.x, back.y, d.radius)));
          if (backVictim) { hit = true; hitBack = true; hitCenter = back; victim = backVictim; }
        }
        // ジャイアントパンチの肘判定 (本家: フルチャージは拳 28% / 肘 18% (地上)、
        // 拳 25% / 肘 15% (空中) の 2 種。P1)。拳の円に当たらなくても、腕 (肘)
        // の円に当たれば肘のダメージでヒットする。両方重なる場合は拳が優先する。
        // 肘の円は体中心から後方へ reach の 55% の位置、半径 30 (196Z3 §46D)。
        // 旧「拳の円の中心から後方 55%」は体中心から前方 23.4px にしかならず、
        // 196K の押し出しで体中心から 32px 以上離れた地上の被害者に幾何学的に
        // 届かなかった (肘は体中心から後方 6.6px まで)。体中心の後方に置くことで
        // 体中心から後方 58.6px まで届く。
        let hitElbow = false;
        if (!clanked && !hit && beh === "chargePunch") {
          const elbow = { x: (f.x + f.w / 2) - f.facing * d.reach * 0.55, y: center.y };
          const elbowVictim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && (circleHitsBox(elbow.x, elbow.y, 30, o) || parryBubbleHit(o, elbow.x, elbow.y, 30)));
          if (elbowVictim) { hit = true; hitElbow = true; hitCenter = elbow; victim = elbowVictim; }
        }
        if (hit && victim) {
          // スマッシュのためは 1.4 倍までダメージが上がる (本家 SmashWiki「Smash attack」。S-SM1: 旧 1.5 倍は誤り)。
          // ジャイアントパンチは attackDefOf ですでにチャージ量がダメージに
          // 織り込まれている (地上 10 + 18c / 空中 10 + 15c) ため、ここでは掛けない (二重計算になる)。
          // 肘は拳の 18/28 (地上)・15/25 (空中) 倍のダメージ (本家の比率。
          // 無ための肘は 6.4% / 6.0% 相当。ふっとびは拳と同じ近似)。
          const elbowScale = hitElbow ? ((atk.grounded ?? f.grounded) ? 18 / 28 : 15 / 25) : 1;
          const chargeScale = (beh === "chargePunch" || beh === "flareBlade" || (beh === "dashHit" && f.charId === "pikachu") || (beh === "hammer" && f.charId === "kirby")) ? 1 : 1 + 0.4 * (atk.charge ?? 0);
          // ショートホップ空中攻撃はダメージ 0.85 倍 (本家と同じ)
          // 下スマッシュの後ろ判定は専用ダメージ (C-MA9: マリオは後ろ 12%)。
          const baseDmg = hitBack ? (d.backDamage ?? d.damage) : d.damage;
          let dmg = baseDmg * chargeScale * elbowScale * (atk.dmgScale ?? 1);
          // 風神拳・電光風神拳の空中版は −0.5% (K-NEW-12。UFD: 地上 13.5/14.5%・
          // 空中 13.0/14.0%)。地上版はそのまま。なお本エンジンでは両技とも地上の
          // クロウチダッシュからのみ始動するため、空中版は現状到達しない (将来の
          // 空中始動に備えた配線)。
          if ((atk.kind === "wgf" || atk.kind === "ewgf") && !(atk.grounded ?? f.grounded)) dmg -= 0.5;
          // kbScale: ためによるふっとび増加はダメージ増 (chargeScale) が KB 式の
          // kbDamage 経由で生むため、baseKb へ別途倍率は掛けない (S-SM1。本家
          // SmashWiki「Smash attack」は「ダメージ 1.4 倍に伴うふっとび増加」と
          // 記すのみで、baseKb への独立倍率の根拠はない。旧 1.3 倍は二重掛け)。
          // ジャイアントパンチは attackDefOf ですでにため量が baseKb/growthKb に
          // 織り込まれているため、ここでは掛けない (二重計算になる。2026-11-18
          // DK NB ラウンド: 旧はフルで 0% の KB が本家の 1.19 倍になっていた)。
          const kbScale = 1;
          const vInput = inputs[victim.id - 1] ?? EMPTY_INPUT;
          const isCape = beh === "cape";
          // 後ろ空中は後方へ吹っ飛ばす (前方向に吹っ飛ばす旧仕様は誤り)。
          // 後方ヒット (下スマッシュの後ろ側・後ろ空中) は外側へ吹っ飛ばす。
          const hitDirSign = (d.hitDir === "back" || hitBack ? -f.facing : f.facing) as 1 | -1;
          // 部位別ダメージ (NEW_CHARS N1): 剣先・ニーのスイートスポット・時間減衰・
          // メテオ窓・シールド削りを解決する。フレームは攻撃開始からの 60fps
          // 換算で、多段ヒットの mhFrame と同じ +1 なしの数え方 (atk.t×60)。
          // (旧: +1 付きで、ニーの F14 のスイートスポットが当たる最初の
          //  tick で 15 になって窓を外していた。)
          // 1Fずれ修正 (2026-11-19): meteorFrames/tipFrames/damageFalloff.fromF
          // はすべて zoneFrame (0-based) で書く。実F [Fa,Fb] → zoneFrame
          // [Fa-1,Fb-1]、実F Fc から減衰 → fromF Fc-1。
          // +1e-9 は atk.t += STEP の累積浮動小数点誤差 (28回加算で
          // 13.999…→floor 13 になる) を吸収し、境界の第2サブティックで
          // zoneFrame が 1 ずれるのを防ぐ (1e-9秒は半サブティックの 1/400万)。
          const zoneFrame = Math.floor((atk.t + 1e-9) * 60);
          // 後ろ判定のチップ (138): マルス下スマ後ろは先端 17%。backTip があれば
          // 後ろ判定のときだけ tip を置き換えた def で解決する。
          const zoneDef = hitBack && d.backTip != null ? { ...d, tip: d.backTip } : d;
          const zone = resolveZoneHit(f, victim, zoneDef, dmg, zoneFrame, baseDmg > 0 ? dmg / baseDmg : 1);
          // セフィロス下スマの地面爆発 (a) (C-2106-NEW7。本家 UFD: 地上版は剣に
          // 加え地面に爆発 (甘い 16.5% / 酸っぱい 13.5%・シールド +15/+10・63°)。
          // 剣が当たった相手が爆発円内 (かつ地上) なら、爆発の値で上書きする。
          // 爆発円: 中心 = 体中心 + 前方 reach・足元、半径 50 (較正値)。甘いは内円 30。
          if (f.charId === "sephiroth" && atk.kind === "dsmash" && f.grounded && victim.grounded) {
            const boom = { x: f.x + f.w / 2 + f.facing * d.reach, y: f.y + f.h };
            // 爆発円 (半径 50) に被害者のハートボックスが重なれば爆発が当たる。
            // 甘い (半径 30 の内円) に重なれば 16.5%、そうでなければ 13.5%。
            // (中心距離ではなくハートボックス重なりで見る。立ち状態の被害者の
            // 中心は足元から 40px 上のため、中心距離では甘い判定に届かない)。
            if (circleHitsBox(boom.x, boom.y, 50, victim)) {
              const sweet = circleHitsBox(boom.x, boom.y, 30, victim);
              const boomScale = chargeScale * (atk.dmgScale ?? 1);
              zone.damage = (sweet ? 16.5 : 13.5) * boomScale;
              zone.baseKb = 520;
              zone.growthKb = sweet ? 4.75 : 3.98;
              zone.angleDeg = 63;
              zone.shieldBonus = sweet ? 15 : 10;
            }
          }
          // 0506 NEW10: サムス空Nの後ろ遅れ KB (実F16〜・zoneFrame 15〜:
          // 8%・BKB 10/KBG 98 → 125/3.70)。後ろ判定のときだけ適用する。
          let backFallBaseKb: number | undefined;
          let backFallGrowthKb: number | undefined;
          if (hitBack && d.backKbFalloff) {
            for (const fall of d.backKbFalloff) {
              if (zoneFrame >= fall.fromF) { backFallBaseKb = fall.baseKb; backFallGrowthKb = fall.growthKb; }
            }
          }
          applyHit(state, f, victim, {
            damage: zone.damage, baseKb: (hitBack ? (backFallBaseKb ?? d.backBaseKb ?? zone.baseKb ?? d.baseKb) : (zone.baseKb ?? d.baseKb)) * kbScale, growthKb: hitBack ? (backFallGrowthKb ?? d.backGrowthKb ?? zone.growthKb ?? d.growthKb) : (zone.growthKb ?? d.growthKb), lift: d.lift,
            dir: hitDirSign, x: hitCenter.x, y: hitCenter.y,
            // S-2106-12: シールドポーク判定用の判定円半径。肘判定は半径 30 の円。
            radius: hitElbow ? 30 : d.radius,
            // S-2106-20(a): バブル越しのパリィ専用ヒット (ハートボックスに届いていない場合)。
            // 後ろ判定は hitCenter が後ろ円のため後ろ円で見る (前方のカプセル/円で
            // 見ると後ろの被害者は常に bubbleOnly になり下スマ後ろが 0 ダメージに
            // なる。2026-11-22 P0-6 修正時の回帰を復旧)。肘判定は半径 30 の円。
            bubbleOnly: hitElbow ? !circleHitsBox(hitCenter.x, hitCenter.y, 30, victim) : hitBack ? !circleHitsBox(hitCenter.x, hitCenter.y, d.radius, victim) : !attackHitboxHits(f, d, victim),
            heavy: d.baseKb * kbScale > 420 || atk.kind === "special",
            crouch: victim.grounded && !!vInput.down,
            hitlagMult: d.hitlagMult ?? 1,
            // デビルフィスト (S-M10): 攻撃側だけヒットラグを受けない。
            noAttackerHitlag: d.noAttackerHitlag ?? false,
            // ガード不能 (K-NEW-6: カズヤ弱10段目。attackDefOf から写した値)。
            unblockable: d.unblockable ?? false,
            // クルール下強 (地上) は埋め (本家。ヘッドバットと同じ埋め経路)。
            bury: beh === "headbutt" || (f.charId === "krool" && atk.kind === "dtilt" && (atk.grounded ?? f.grounded)),
            spike: zone.spike,
            setWeight: d.setWeight,
            electric: zone.electric,
            effect: zone.effect,
            semiSpike: zone.semiSpike,
            shieldBonus: zone.shieldBonus,
            // EWGF (本家 §14-9): シールド中の相手を弾き出し (ダメージなし)、
            // このヒットストップでは SDI できない。従来は HitOpts に定義だけ
            // あって誰も渡していなかった (デッドコード) ため、ここで配線する。
            forceShield: atk.kind === "ewgf",
            noSdi: atk.kind === "ewgf",
            // 下スマッシュの後ろ判定は専用角度 (C-MA9: マリオは後ろ 30°)。
            angleDeg: hitBack ? (d.backAngleDeg ?? zone.angleDeg) : zone.angleDeg,
            // 間接・非飛び道具 (S-PR2b): スティーブ空下など。
            indirect: d.indirect,
            // 直接飛び道具としての近接ヒット (C-F1・S-DP1): フォックスイリュージョン
            // の残像。パリィ時は攻撃側変化なし／防御側 +8F (applyHit の飛び道具分岐)。
            // カウンターも飛び道具には反応しない (本家通り)。
            fromProjectile: d.directProjectile ?? false,
            directProjectile: d.directProjectile,
            // 固定ふっとび (S-RF1): ケープ攻撃 80 など。下スマ後ろは backFixedKb
            // (未指定時は固定ふっとびなし。前の fixedKb を後ろに流用しない)。
            fixedKb: hitBack ? d.backFixedKb : d.fixedKb,
            // 運び (S-1124-NEW1: 単発 367° 段のオートリンク運び。リトル・マック空N)。
            // 未指定の技は undefined のまま渡すため挙動は変わらない。
            carry: d.carry,
            // 技別ヒットストゥン補正 (S-HM1)。
            hitstunMod: d.hitstunMod,
            // メテオ角度 (P10: カズヤ下スマ 277°。未指定時は従来比)。
            meteorAngleDeg: d.meteorAngleDeg,
            // つまずき率 (C-N6)。マルス下強 35%・サムス下強 40% (本家 Hitbox 表)。
            tripChance: d.tripChance,
            // シールドストゥン倍率 m (196Z3 5-2)。
            shieldstunMult: d.shieldstunMult,
            staleKind: atk.kind,
          });
          // シールドブレイカーの頭部 1.15 倍 (C-M11。本家: 頭部に当たると
          // ダメージのみ 1.15 倍。吹っ飛び・シールド削りは増えない)。
          // 吹っ飛び・シールド削りを変えないため、applyHit の後でダメージだけ加算する。
          // カービィは免疫 (本家と同じ)。
          if (f.charId === "marth" && beh === "shieldBreaker" && victim.charId !== "kirby" &&
              hitCenter.y < victim.y + victim.h * 0.3) {
            const extra = zone.damage * 0.15 * v1DamageMult(state);
            victim.damage = Math.min(999, victim.damage + extra);
            f.dealt += extra;
            f.dealtRaw += zone.damage * 0.15;
            victim.taken += extra;
          }
          // クルール下強の衝撃波 (本家: 地面を叩いて衝撃波が走る。斜めに当たった
          // 相手の周り 150px 以内の地上の相手に 7%)。エンジンに地を這う波の
          // 仕組みはないため、直接ヒット時に周囲へ一度だけ radial で近似する。
          if (f.charId === "krool" && atk.kind === "dtilt" && (atk.grounded ?? f.grounded) && !atk.spawned) {
            atk.spawned = true;
            for (const o of state.fighters) {
              if (o === f || o === victim || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || !o.grounded) continue;
              const dx = o.x + o.w / 2 - (victim.x + victim.w / 2);
              if (Math.abs(dx) < 150 && Math.abs(o.y - victim.y) < 90) {
                applyHit(state, f, o, {
                  damage: 7, baseKb: 200, growthKb: 2.0, lift: 80,
                  dir: dx >= 0 ? 1 : -1, x: victim.x + victim.w / 2, y: victim.y, heavy: false,
                  staleKind: atk.kind,
                });
              }
            }
          }
          // スペシャルズーム (NEW_CHARS N11 / CAMERA §33): 「遅くて当てにくい強技」のヒット時に出る。
          // ニーのヒットでは出ない (本家と同じ)。UI が読んで青フラッシュ + 火花 + ズーム + スローを出す。
          // 除外: タイム制の残り 5 秒 (本家: ファイナルカウントダウン中は Special/Finish Zoom 無効)。
          // スローはファルコンパンチだけエンジンで立て、魔王拳・ジャイアントパンチは UI 側 (slowmoRef) で出す。
          // (エンジンの slowmoT は fix-check のヒットラグ計測 — 魔王拳 46〜54 tick — を凍結させるため)。
          const noZoom = state.timeLimit > 0 && state.timeLimit - state.fightTime < 5;
          if (!noZoom && beh === "falconPunch") {
            state.specialZoom = { x: victim.x + victim.w / 2, y: victim.y + victim.h / 2, t: 0.35 };
            state.slowmoT = Math.max(state.slowmoT, 0.35);
          } else if (!noZoom && beh === "hammer" && f.charId === "ganondorf") {
            // 魔王拳 (ワーロックパンチ)。
            state.specialZoom = { x: victim.x + victim.w / 2, y: victim.y + victim.h / 2, t: 0.35 };
          } else if (!noZoom && beh === "hammer" && f.charId === "kirby" && (atk.charge ?? 0) >= 0.99) {
            // フルチャージのハンマーフリップ (C-0506-NEW1。本家 Special Zoom 対象。
            // SmashWiki「Special Zoom」: Kirby | Hammer Flip | Fully charged)。
            // 無ため・途中ためでは出ない。旧コメントの「カービィのハンマーでは出ない
            // (本家通り)」は誤りのため訂正する。
            state.specialZoom = { x: victim.x + victim.w / 2, y: victim.y + victim.h / 2, t: 0.35 };
          } else if (!noZoom && beh === "chargePunch" && (atk.charge ?? 0) >= 0.99) {
            // フルチャージのジャイアントパンチ (本家 Special Zoom 対象)。
            state.specialZoom = { x: victim.x + victim.w / 2, y: victim.y + victim.h / 2, t: 0.35 };
          } else if (!noZoom && f.charId === "kazuya" && atk.kind === "fsmash" && isTipDistance(f, victim, zoneDef)) {
            // カズヤ横スマの甘い部分 (K-NEW-16。本家 Special Zoom 対象。遠距離 26%)。
            state.specialZoom = { x: victim.x + victim.w / 2, y: victim.y + victim.h / 2, t: 0.35 };
          }
          if (isCape) victim.facing = (f.facing * -1) as 1 | -1;
          // C-NEW-13: ロケットずつき (ピカチュウ横B) はヒット時に後隙 21F。
          // ヒットした実フレーム + 21F で行動可能になる (本家 SmashWiki「ヒット時 総 45F」は
          // 遅いヒット F24+21 と読めば整合)。シールドヒットも含む (hit が真なら適用)。
          // 空振り・相殺では totalOverride を立てない。
          if (beh === "dashHit" && f.charId === "pikachu" && atk.totalOverride == null) {
            atk.totalOverride = atk.t + 21 / 60;
          }
          if (!atk.hits) f.attacksHit += 1;
          atk.hits = true;
        } else {
          // スティーブの設置物に当たる (本家: ブロック・TNT・トロッコ・作業台は攻撃で壊せる)。
          // 設置物には 0.3 秒のヒット間隔があるため、1 振りで 1 回だけ当たる。
          const chargeScale = (beh === "chargePunch" || beh === "flareBlade" || (beh === "dashHit" && f.charId === "pikachu") || (beh === "hammer" && f.charId === "kirby")) ? 1 : 1 + 0.4 * (atk.charge ?? 0);
          damageSteveEntity(state, f, hitCenter.x, hitCenter.y, d.radius, d.damage * chargeScale * (atk.dmgScale ?? 1));
        }
        // セフィロス下スマの地面爆発 (b) (C-2106-NEW7): 剣が誰にも当たらなくても、
        // 爆発円内に地上の相手がいれば爆発だけ当てる (1 振りで 1 回)。
        if (!hit && !clanked && inActive && f.charId === "sephiroth" && atk.kind === "dsmash" && f.grounded) {
          const boom = { x: f.x + f.w / 2 + f.facing * d.reach, y: f.y + f.h };
          let boomHit = false;
          for (const o of state.fighters) {
            if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || !o.grounded) continue;
            if (!circleHitsBox(boom.x, boom.y, 50, o)) continue;
            const sweet = circleHitsBox(boom.x, boom.y, 30, o);
            const vInput = inputs[o.id - 1] ?? EMPTY_INPUT;
            applyHit(state, f, o, {
              damage: (sweet ? 16.5 : 13.5) * (1 + 0.4 * (atk.charge ?? 0)) * (atk.dmgScale ?? 1),
              baseKb: 520, growthKb: sweet ? 4.75 : 3.98, lift: d.lift,
              dir: f.facing, x: boom.x, y: boom.y, heavy: false,
              crouch: o.grounded && !!vInput.down,
              angleDeg: 63, shieldBonus: sweet ? 15 : 10, staleKind: atk.kind,
            });
            boomHit = true;
          }
          if (boomHit) {
            if (!atk.hits) f.attacksHit += 1;
            atk.hits = true;
          }
        }
        // シンティラの壁前方インターセプト (C-2106-NEW6。本家 UFD: カウンターは
        // 体ではなく壁に当たったときに発動する)。近接攻撃が体に当たらず、判定円が
        // 壁の円に重なればカウンターが発動し、攻撃は消費される (多段技の 2 段目
        // 以降・飛び道具の壁ヒットは未対応)。
        if (!hit && !clanked && inActive && !d.directProjectile) {
          const wallDmg = d.damage * (1 + 0.4 * (atk.charge ?? 0)) * (atk.dmgScale ?? 1);
          for (const o of state.fighters) {
            if (o === f || o.respawn > 0 || o.stocks <= 0 || o.charId !== "sephiroth" ||
                o.attack?.behavior !== "scintilla" || o.attack == null) continue;
            // 壁の円: セフィロスの中心 + 前方 (体半幅 + 40px)、縦は体中央、半径 48
            // (def の reach 40 / radius 48。較正値)。
            const wall = { x: o.x + o.w / 2 + o.facing * (o.w / 2 + 40), y: o.y + o.h / 2 };
            const wdx = center.x - wall.x;
            const wdy = center.y - wall.y;
            if (wdx * wdx + wdy * wdy >= (48 + d.radius) * (48 + d.radius)) continue;
            if (triggerScintillaCounter(state, o, f, wallDmg)) {
              if (!atk.hits) f.attacksHit += 1;
              atk.hits = true;
              break;
            }
          }
        }
        // セフィロス空前の壁張り付き (C-2106-NEW8): 空前の判定円が壁に触れたら
        // 張り付く (張り付き総 17F・F18 から行動可・F120 で自動解除・着地まで最大 3 回)。
        // 窓は bf 11-17 (実F12-18。F12 は発生前で inActive が偽のため、
        // 実効は F13-18 の持続窓)。
        if (!hit && !clanked && inActive && f.charId === "sephiroth" && atk.kind === "fair" &&
            !f.grounded && f.wallClings < 3 && (f.wallClingT == null || f.wallClingT <= 0) &&
            bf >= 11 && bf < 18) {
          const cling = findFairWallCling(f, d, center, state);
          if (cling != null) {
            f.wallClingT = 0;
            f.wallClingAway = cling.away;
            f.wallClings += 1;
            f.vx = 0; f.vy = 0;
            f.attack = null;
          }
        }
      }
      // セフィロス下強の前方スライド (C-2106-NEW16。本家: 前方へ滑りながら斬る。
      // 発生中 (実F9-22) に前方 300px/s で滑る。速度は較正値。被弾判定の低下は
      // stateHeightFactor 0.7 で既に対応済み)。
      if (f.charId === "sephiroth" && atk.kind === "dtilt" && f.grounded) {
        const slideFrame = atk.t * 60;
        if (slideFrame >= 8 && slideFrame < 22) {
          f.vx = f.facing * 300;
        }
      }
      // コマンドつかみ (本家 §14-4): 運んで着地で投げるワザ (フライングスラム・
      // ヘヴンズドア・レイジドライブ・空中フレイムチョーク) は、空中で技時間が
      // 来ても着地まで攻撃を終わらせない。着地 (justLanded) で投げる。
      // 3 秒経っても着地しなければフォールバックで投げる (場外対策)。
      // ファルコンダイブは F-NEW-1 で carryT の時間切れで空中投げするため、
      // ここから外す (着地待ちをしない)。
      const cgBehEnd = f.attack ? (f.attack.behavior ?? behaviorOf(f, f.attack.kind)) : null;
      const deferCgEnd = !!f.commandGrab && !!f.attack && !f.grounded && f.attack.t < 3.0 &&
        (cgBehEnd === "flyingSlam" || cgBehEnd === "heavensDoor" || f.attack.kind === "rageDrive" || (cgBehEnd === "flameChoke" && f.attack.cgAir));
      // 採掘・クラフト・ブロックの所要時間は技データではなく atk.mineDur /
      // atk.mineTotal で決まる (本家 §4)。採掘は素材取得が mineDur、総時間が
      // mineTotal (45F・ダイヤ 56F)。クラフト 45F・ブロック 15F は mineDur のまま。
      // 失敗モーション (スティーブのトロッコ・TNT・金床) は 15F (金床は 19F) で終わる。
      // 技の総フレームの上書き (NEW_CHARS): ラプターブーストのヒット時短縮・
      // タマゴ産みの成功 (62F) / 空振り (41F) は totalOverride で決まる。
      const atkTotal = atk.totalOverride != null ? atk.totalOverride : atk.mineTotal != null ? atk.mineTotal : atk.mineDur != null ? atk.mineDur : d.startup + d.active + d.recovery;
      const failEnd = !!atk.fail && atk.t >= (atk.kind === "dair" ? 19 / 60 : 15 / 60);
      // ファイナルカッター (K-16。本家: 下降斬りは着地しない限り終わらないため、
      // 空中では総Fを過ぎても技を終わらせない。着地処理側で技が消えて波が出る。
      // K-13 の落下中持続もこの延期が前提)。
      const deferFinalCutter = f.attack != null && f.attack.behavior === "finalCutter" && !f.grounded;
      // ソアリングスラッシュ (本家): 下降ヒット F54-63 が出るまで空中では
      // 技を終わらせない (総 54F で切ると下降ヒットが出ない)。F64 で終了し、
      // 空中なら行動不能になる (上Bの既定)。着地時は着地処理側で技が消える。
      const deferSoaringSlash = f.attack != null && f.attack.behavior === "soaringSlash" && !f.grounded && f.attack.t < 64 / 60;
      // +1e-9 は atk.t += STEP の累積浮動小数点誤差を吸収する (inActive・
      // zoneFrame と同じ慣習。108 ティック後の t が 54/60 を 8e-16 下回り
      // 総 54F の技が 54.5F になるのを防ぐ。C-NEW-23 プローブで確認)。
      if (f.attack && (f.attack.t + 1e-9 >= atkTotal || failEnd) && !deferCgEnd && !deferFinalCutter && !deferSoaringSlash) {
        const wasFinalCutter = f.attack.behavior === "finalCutter";
        // ダークダイブは技終了時 (頂点) で爆発して運んだ相手を吹っ飛ばす (本家と同じ)。
        // 〆済み (掴み+17F で発火) なら二重発火しない。
        if (f.attack.behavior === "darkDive" && !f.attack.ddFinisherDone) explodeDarkDive(state, f);
        // コマンドつかみ (本家 §14-4): 技終了時にまだ運んでいる相手がいたら投げる
        // (着地で投げられなかった場合のフォールバック)。フライングスラム・
        // ヘヴンズドア・レイジドライブ・フレイムチョークが対象。
        const hadCg = !!f.commandGrab;
        if (f.commandGrab) {
          const cgBeh = f.attack.behavior ?? behaviorOf(f, f.attack.kind);
          if (cgBeh === "flyingSlam" || cgBeh === "heavensDoor" || cgBeh === "falconDive" || cgBeh === "flameChoke" || cgBeh === "grapplingHook" || f.attack.kind === "rageDrive") {
            executeCommandGrabThrow(state, f);
          } else {
            releaseCommandGrab(state, f);
          }
        }
        // レイジドライブ (本家 §14-9): 外した (掴めなかった) 場合は怒りの終了条件に
        // 加算する (本家式: (外した回数×110) + (受けたダメージ×17.6) ≥ 650 で怒り終了)。
        if (f.attack.kind === "rageDrive" && f.charId === "kazuya" && f.rage && !hadCg) {
          f.rageMissed += 1;
        }
        // ラプターブーストの空振り (NEW_CHARS): 空中版で誰にも当たらなかったら
        // 行動不能になる (本家と同じ)。地上版・ヒット時は行動不能にならない。
        if (f.attack.behavior === "raptorBoost" && !f.attack.grounded && !f.attack.hits) {
          f.helpless = true;
        }
        // リンク空中回転斬り (C-L5(e)): 上Bを使い切ったら行動不能になる
        // (本家と同じ。ヒットしても外しても。地上版はならない)。
        if (f.attack.behavior === "spinAttack" && f.charId === "link" && !f.attack.grounded) {
          f.helpless = true;
        }
        // 上Bは空中で終わると行動不能になる (本家と同じ。着地・崖つかみで回復)。
        // ヨッシーのタマゴ投げは使用後に行動不能にならない (upBUsed も消費しない)。
        // スティーブのエリトラは滑空終了時に自由落下 (steveFreefall) になるため、
        // ここでは設定しない。地上で始めて空中で終わった上Bも対象 (現在地で判定)。
        if (f.attack.kind === "upB" && !f.grounded) {
          const upBeh = f.attack.behavior ?? behaviorOf(f, f.attack.kind);
          // デビルウィングスは使用後に行動不能にならない (K-NEW-7。本家)。
          // ダークダイブは掴み成功時は行動不能にならない (本家: 掴むと上B即再使用可。
          // 空振り時は従来通り行動不能)。G-2026-11-19。
          // グラップリングフックは使用後に行動不能にならない (本家)。
          if (upBeh !== "eggThrow" && upBeh !== "elytra" && upBeh !== "devilWings" && upBeh !== "grapplingHook" && !(upBeh === "darkDive" && f.attack.ddGrabFrame != null)) {
            f.helpless = true;
          }
        }
        // タマゴ転がし (NEW_CHARS N5): 攻撃が終わったら転がり状態も解除する。
        if (f.attack.behavior === "eggRoll") f.eggRoll = null;
        // マルス・クロムの空後 (C-M15。本家: 使用後に振り向く)。
        if ((f.charId === "marth" || f.charId === "chrom") && f.attack.kind === "bair") f.facing = (f.facing * -1) as 1 | -1;
        // 弱の連段をリセットする (C-MA11)。次の弱は 1 段目から。
        f.jabStage = 0;
        // 反転フラグをクリアする (196N: 次の使用に残らないように。開始時にも初期化する)。
        f.punchReversed = false;
        f.warlockReversed = false;
        f.dgfReversed = false;
        f.attack = null;
        // カズヤのオートターン (K-AT1。本家 §14-9 / Dragdown): 技の終了時に
        // バッファされた技 (攻撃・必殺のいずれか) があれば、1F で相手の方向を向く。
        // 次のティックの攻撃開始ブロック (バッファ消費) より先に実行されるため、
        // バッファされた技は相手の方向を向いて出る。バッファがなければ振り向かない。
        if (f.charId === "kazuya" && (f.attackBuffer > 0 || f.specialBuffer > 0)) {
          const foe = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0);
          if (foe) {
            const dx = (foe.x + foe.w / 2) - (f.x + f.w / 2);
            if (dx !== 0) f.facing = (dx > 0 ? 1 : -1) as 1 | -1;
          }
        }
        f.armor = null;
        // 攻撃直後は 16F フットストゥールできない (本家 §8)。
        f.footstoolLockout = 16 / 60;
        f.attackCooldown = d.cooldown;
        if (wasFinalCutter && f.grounded) {
          f.cutterPending = false;
          spawnProjectile(state, f, "wave", {
            // K-14: 着地波の序盤フェーズ 5.0%・70°・BKB 85/KBG 95 → 比率法 564/2.51。
            // 発生 2F 後に updateProjectiles でクリーンフェーズ (6%・桜井角度・364/0.91) へ切り替える。
            damage: 5, baseKb: 564, growthKb: 2.51, lift: 80,
            angleDeg: 70,
            vx: f.facing * 420, radius: 26, life: 1.4, gravity: 0,
            staleKind: "upB",
            // S-DP1: ファイナルカッターの波は本家では直接飛び道具 (パリィ時 +8F)。
            direct: true,
          });
        }
      }
    }

    // ---- スティーブのエリトラ滑空の継続 (本家 §2) ----
    // 攻撃が終わった後も滑空は続く。シールド・必殺でキャンセルして自由落下する。
    // 攻撃・回避・つかみを出すとエリトラが外れて落下する (横移動は維持できる)。
    // 崖つかまりは可能 (がけ判定は物理の後で行う)。
    if (f.charId === "steve" && f.steveElytraT > 0 && !f.attack && !f.grounded && !f.ledge && f.hitstun <= 0) {
      f.steveElytraT = Math.max(0, f.steveElytraT - STEP);
      const dir = f.steveElytraDir ?? { x: f.facing, y: 0 };
      // 滑空: 攻撃中の滑空と同じ (発射方向に進み、左右の操舵で曲がれる)。
      const glideSpd = dir.y === 0 ? 760 : 520;
      const steerX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      const targetVx = steerX !== 0 ? steerX * glideSpd : dir.x * glideSpd;
      f.vx = approach(f.vx, targetVx, 2600 * STEP);
      if (dir.y < 0) {
        const elapsed = STEVE_ELYTRA_DURATION - f.steveElytraT;
        f.vy = Math.min(300, -520 + 420 * elapsed);
      } else if (dir.y > 0) {
        f.vy = 560;
      } else {
        f.vy = 40 + (input.up ? -160 : input.down ? 200 : 0);
      }
      if (wallSide(f, state) !== 0 || steveHitsCeiling(f, state)) {
        f.steveElytraT = 0;
        f.steveElytraDir = null;
        f.steveFreefall = true;
      } else if ((input.shield && !f.prevShield) || f.specialBuffer > 0) {
        // 必殺バッファ (P1) で拾う (必殺で滑空をやめる)。
        if (f.specialBuffer > 0) { f.specialBuffer = 0; f.holdUsedSpecial = true; }
        f.steveElytraT = 0;
        f.steveElytraDir = null;
        f.steveFreefall = true;
      } else if ((input.attack && !f.prevAttack) || (input.grab && !f.prevGrab)) {
        f.steveElytraT = 0;
        f.steveElytraDir = null;
        f.steveFreefall = true;
      } else if (f.steveElytraT <= 0) {
        f.steveElytraDir = null;
        f.steveFreefall = true;
      }
    }

    // ---- 物理 ----
    // 落下速度・急降下の上限はキャラ別 (本家と同じ)。方向空中回避は移動フェーズ
    // (最初の 24F) だけ勢いで進み、その後は重力がかかる (本家: 勢いを受けてすぐ
    // 落下し始める)。無方向回避は運動量を保ち、重力がそのままかかる。
    const airDodgeNow = f.dodge && f.dodge.kind === "air" ? f.dodge : null;
    const airDodgeDir = airDodgeNow != null && ((airDodgeNow.mvx ?? 0) !== 0 || (airDodgeNow.mvy ?? 0) !== 0);
    const airDodgeMove = airDodgeDir && airDodgeNow != null && airDodgeNow.t * 60 < AIR_DODGE_MOVE_F;
    // セフィロス空前の壁張り付き (C-2106-NEW8): 張り付き中は重力をかけず、
    // 速度を 0 にして壁に固定する (張り付き処理は上の wing ブロック直後)。
    const wallClinging = f.wallClingT != null;
    if (wallClinging) {
      f.vx = 0; f.vy = 0;
    } else if (airDodgeMove && airDodgeNow) {
      const moveK = Math.max(0, 1 - (airDodgeNow.t * 60) / AIR_DODGE_MOVE_F);
      // スリングショット (S-AD3。本家): 開始 3F は逆向きに小さく動く。
      if ((airDodgeNow.slingT ?? 0) > 0) {
        f.vy = -(airDodgeNow.mvy ?? 0) * 0.25;
      } else {
        f.vy = (airDodgeNow.mvy ?? 0) * moveK;
      }
    } else {
      const maxFall = MAX_FALL * char.fallSpeed;
      const ffVy = maxFall * (char.fastFallMult ?? FAST_FALL_MULT);
      // U-P1-12: 運び中の重力相殺。運びヒットで運ばれている間 (carryFloatT > 0)、
      // ここで重力分を引いておき、下の各分岐が重力を足し直すことで相殺する
      // (ネット 0。ファイアフォックスため・クルール上B発生の重力キャンセルと同じ手口)。
      // これがないと段間の重力で被害者の上昇が殺され、段間が長い上昇多段
      // (クロム F10→F39) で被害者が置いていかれる。着地したら解除する。
      if (f.grounded) f.carryFloatT = 0;
      if (f.carryFloatT > 0) {
        f.vy -= GRAVITY * char.gravity * STEP;
        f.carryFloatT -= STEP;
      }
      if (f.jumpBoostT > 0 && !f.grounded && f.hitstun <= 0 && !f.ledge && !f.tumble &&
        !(f.attack && f.attack.kind.endsWith("B")) && !f.helpless &&
        !(f.charId === "kazuya" && f.attack)) {
        // ジャンプ初速ブースト中 (S-M2): 一定速度で上昇し、重力はかけない。
        // 必殺ワザ (B系) が始まったらブーストは終わり (上Bの上昇に譲る)。
        // 空中攻撃中は上昇が続く (本家と同じ)。ただしカズヤだけは例外で、
        // 空攻撃が二段ジャンプの上昇をほぼ全てキャンセルする (SmashWiki カズヤ
        // Attributes: "his aerials cancel almost all the momentum of his otherwise
        // high double jump"。DrakRoar attack_air_jump_aerial_y = 20)。
        f.vy = -f.jumpBoostVy;
        f.jumpBoostT -= STEP;
        if (f.jumpBoostT <= 0) {
          f.jumpBoostT = 0;
          f.vy = -f.jumpBoostEndVy;
        }
      } else if (f.jumpBoostT > 0) {
        // ブースト中断 (着地・被弾・崖つかみ・必殺ワザ)。このティックは通常の重力をかける。
        f.jumpBoostT = 0;
        // カズヤの空攻撃による二段ジャンプ上昇キャンセル: ブーストを切るだけだと
        // vy が -jumpBoostVy のまま残り、逆に上昇が増えてしまう。上昇の勢いを
        // ほぼ全て消すため vy = 0 にする (SmashWiki「cancel almost all the momentum」)。
        if (f.charId === "kazuya" && f.attack && !f.attack.kind.endsWith("B") &&
          !f.grounded && f.hitstun <= 0 && !f.ledge && !f.tumble && !f.helpless) {
          f.vy = 0;
        }
        if (f.hitstun > 0 && f.tumble) {
          // ヒットストゥン中の落下速度に上限 (CPU 復帰死の修正): 重力で無制限に
          // 加速すると、上に吹っ飛ばされたファイターが頂点から 2800px/s まで落ち、
          // ヒットストゥンが終わる前にブラストへ直行する。打ち出し速度 (launchVy)
          // か通常の最大落下速度の大きい方で頭打ちにする。メテオは launchVy
          // (下向きの打ち出し速度) が上限になるため、バウンド (launchVy>=800 で
          // 判定) は保たれる。上昇中 (vy<0) は上限に触れない。
          // S-0306-NEW11: 70〜110°のふっとびではヒットストゥン中の落下速度が
          // 1.8 (LAUNCH_FALL_SPEED) に均一化される (本家 SmashWiki「Knockback」)。
          // 落下中 (vy >= 0) は重力をかけず 1.8 に固定し、重力による追加ふっとび
          // 速度は付かない。上昇中は従来通り重力をかける。
          if (f.launchAngleDeg >= 70 && f.launchAngleDeg <= 110 && f.vy >= 0) f.vy = LAUNCH_FALL_SPEED;
          else f.vy = Math.min(Math.max(maxFall, f.launchVy), f.vy + GRAVITY * char.gravity * STEP);
        } else {
          f.vy = Math.min(f.fastFall ? ffVy : maxFall, f.vy + GRAVITY * char.gravity * STEP);
          if (f.charId === "samus" && f.samusBallT > 0) f.vy = Math.min(f.vy, 280);
        }
      } else if (f.hitstun > 0 && f.tumble) {
        // ヒットストゥン中 (DamageFly): 吹っ飛び速度は落下上限で頭打ちにしない。
        // 本家は打ち出し速度をそのまま保つ (重力はかかる)。これがないとメテオの
        // 高速落下が MAX_FALL (525) で潰れて床バウンドが一切起きない。
        // ヒットストゥンが終われば (DamageFall) 通常の落下上限に戻る。
        // ただし無制限に加速はさせない (上のブースト中断側と同じ上限):
        // 上に吹っ飛ばされた場合は launchVy が負のため maxFall が上限になり、
        // 頂点からの落下は通常の落下速度に収まる。メテオ (launchVy>=800) は
        // launchVy が上限のためバウンド判定は保たれる。
        // S-0306-NEW11: 70〜110°のふっとびではヒットストゥン中の落下速度が
        // 1.8 (LAUNCH_FALL_SPEED) に均一化される (本家 SmashWiki「Knockback」)。
        // 落下中 (vy >= 0) は重力をかけず 1.8 に固定する。上昇中は従来通り。
        if (f.launchAngleDeg >= 70 && f.launchAngleDeg <= 110 && f.vy >= 0) f.vy = LAUNCH_FALL_SPEED;
        else f.vy = Math.min(Math.max(maxFall, f.launchVy), f.vy + GRAVITY * char.gravity * STEP);
      } else {
        // ストーン急降下中 (K-25): 攻撃進行側で GRAVITY*2*STEP の加速が付いているが、
        // ここの maxFall クランプで潰れていた。ストーンの落下中は上限を 1500px/s
        // (攻撃進行側のキャップと同一) に緩める。窓は落下ヒットと同じ F29-47。
        const stonePlunge = f.attack != null && behaviorOf(f, f.attack.kind) === "stone" &&
          f.charId === "kirby" && !f.grounded &&
          // +1e-9: F48 は下回りのため、無しだと窓が F48 第2サブまで 1 ティック残る。
          (f.attack.t + 1e-9) * 60 >= 29 && (f.attack.t + 1e-9) * 60 < 48;
        const fallCap = stonePlunge ? 1500 : maxFall;
        f.vy = Math.min(f.fastFall ? ffVy : fallCap, f.vy + GRAVITY * char.gravity * STEP);
        // サムスのボム (C-SA12。本家: 空中ボムでモーフボール化し落下が遅くなる)。
        // モーフボール中 (samusBallT > 0) は落下速度を 280px/s に抑える (近似値)。
        if (f.charId === "samus" && f.samusBallT > 0) f.vy = Math.min(f.vy, 280);
      }
    }
    // U-P1-12: 運びの速度同期。運びヒットで運ばれている被害者は、攻撃者が
    // 同じ技を出している間、毎ティック攻撃者の速度に合わせる (重力で減速せず、
    // 上昇→落下の切り替わりにも追従する)。攻撃が終わる・技が変わる・着地で解除。
    // 地上の被害者は運びの対象外 (地上多段は段ごとの速度設定で足りる)。
    // 速度は完全一致 (pct 1.0) にする。0.95 倍だと長い運び (クロムの上昇＋落下
    // 約 2 秒) で 5% の遅れが 150px 以上に積もり、着地ヒットに届かなくなる。
    // 技が終わった後の無力落下中 (cb.attack == null) も同期を続ける。技の
    // ActiveAttack は 54F で終わるが、落下〜着地まで被害者はクロムと一緒に
    // 落ちる必要がある。攻撃者が着地する・別技を出す・被害者が着地したら解除。
    if (f.carryById != null && f.carryByKind != null) {
      const cb = state.fighters.find((o) => o.id === f.carryById);
      if (cb && !cb.grounded && !f.grounded && (!cb.attack || cb.attack.kind === f.carryByKind)) {
        f.vy = cb.vy;
        const acx = cb.x + cb.w / 2, vcx = f.x + f.w / 2;
        f.vx = Math.max(-600, Math.min(600, cb.vx + Math.max(-140, Math.min(140, (acx - vcx) * 4))));
      } else {
        f.carryById = null; f.carryByKind = null;
      }
    }
    f.vx = Math.max(-MAX_HORIZONTAL, Math.min(MAX_HORIZONTAL, f.vx));
    // ケープの空中ストール (C-MA6。本家): 空中初回使用時、落下が短時間止まり
    // 少し前に進む (12F・前進 150px/s。持続時間は出典がないため近似)。
    if (f.capeStallT > 0 && !f.grounded) {
      f.capeStallT = Math.max(0, f.capeStallT - STEP);
      f.vy = 0;
      f.vx = f.facing * 150;
    }
    // リフレクターの空中ストール (196M。本家: 空中で 1 回だけ落下が止まる。
    // ケープと同型だが前進はしない。持続 12F は近似値（未確認）)。
    if (f.reflectorStallT > 0 && !f.grounded) {
      f.reflectorStallT = Math.max(0, f.reflectorStallT - STEP);
      f.vy = 0;
    }
    // デビルブラスターの空中ホバー (C-NBSTALL)。発射まで落下が止まる。
    if (f.devilBlasterStallT > 0 && !f.grounded) {
      f.devilBlasterStallT = Math.max(0, f.devilBlasterStallT - STEP);
      f.vy = 0;
    }
    // C-N1: 反射後延長タイマーの減衰 (地上・空中とも)。
    if (f.reflectExtendT > 0) f.reflectExtendT = Math.max(0, f.reflectExtendT - STEP);
    // バルーンふっとばし (本家 §9): 急減速の間は減速を boost² 倍にする。
    // 初速が boost 倍・減速が boost² 倍のため、飛ぶ距離はほぼ同じで時間だけ短い
    // (速く飛んで急に止まる)。横はタンブル中の減速 (LAUNCH_DECAY)、上昇は重力に上乗せする。
    // 通常の減速・重力も毎ティックかかるため、ここでは差分だけ足す。
    if (!f.grounded && f.balloonT > 0) {
      const extra = f.balloonBoost * f.balloonBoost - 1;
      f.vx = approach(f.vx, 0, LAUNCH_DECAY * extra * STEP);
      if (f.vy < 0) f.vy = approach(f.vy, 0, GRAVITY * char.gravity * extra * STEP);
    }
    // 壁スプラット中 (本家 §1 / P1): 壁・天井に張り付いて静止する。
    // 重力・空中回避・バルーンの速度もここで消し、位置を動かさない。
    if (f.wallSplatT > 0) {
      f.vx = 0;
      f.vy = 0;
    }
    const prevBottom = f.y + f.h;
    f.x += f.vx * STEP;
    f.y += f.vy * STEP;
    // T-5: ロールは崖端で止まる (本家: 崖端に向かって転がると崖端で止まる)。
    // ロール中 (受け身・起き上がり・回避・崖ロール) に地上の足場の端へ達したら
    // x を端で止め、vx を 0 にする (崖外へ落ちない)。ロール進行側が毎ティック
    // vx を入れ直すため、端では毎ティックこのクランプが効いて止まったままになる。
    if (f.dodge && f.dodge.kind === "roll" && f.grounded && f.groundPlatform >= 0) {
      const gp = state.platforms[f.groundPlatform];
      if (gp) {
        const minX = gp.x;
        const maxX = gp.x + gp.w - f.w;
        if (f.x < minX) { f.x = minX; f.vx = 0; }
        else if (f.x > maxX) { f.x = maxX; f.vx = 0; }
      }
    }

    // ---- フットストゥール (本家 §8): 空中で相手の頭上に着地すると、相手に
    // ダメージなしで踏みつけ、ジャンプのような跳ね返りを得る。相手は地上なら
    // その場で少し硬直し、空中なら下へ押し出される。がけつかまり中の相手も
    // 踏める (落とさない)。攻撃直後 16F は踏めず、連続 6 回まで。
    // 足が頭の面を上から横切ったティックだけ成立する (横から当たっただけでは不可)。
    // 横窓は足 (攻撃者の幅の 0.5倍) と頭 (被害者の幅の 0.5倍) の重なり
    // = (f.w + victim.w) / 4。旧 0.8*(w1+w2)/2 はマリオ同士で 43px あり、
    // 足が頭の横に完全に外れていても踏めてしまった (本家は「真上」からでないと踏めない)。
    if (!f.grounded && f.vy > 0 && !f.attack && f.hitstun <= 0 && f.footstoolLockout <= 0 && f.footstools < 6 && !f.ledge && f.respawn <= 0) {
      // S-0306-NEW14: フレンドリーファイア OFF のチーム戦では味方を踏めない
      // (本家 SmashWiki「Footstool Jump」。つかみ・applyHit と同じチーム除外)。
      const victim = state.fighters.find((o) => o !== f && o.stocks > 0 && o.respawn <= 0 && o.invuln <= 0 && o.grabbedBy == null && o.swallowed == null && !(state.teamMode && !state.teamAttack && f.team >= 0 && o.team === f.team));
      if (victim) {
        const headY = victim.y;
        const cx = f.x + f.w / 2;
        const vcx = victim.x + victim.w / 2;
        if (prevBottom <= headY + 4 && f.y + f.h >= headY - 2 && Math.abs(cx - vcx) < (f.w + victim.w) / 4) {
          f.footstools += 1;
          f.footstoolT = 0.3;
          if (victim.attack) {
            // S-1906-NEW1: ファントム・フットスツール (本家 SmashWiki「Footstool jump」)。
            // 技を出している最中の相手にはふみつけが効かない (技は続行される)。
            // 踏んだ側は小ジャンプのみで、被害者に硬直・押し出しは入らない。
            // 被害者の連続踏み回数もリセットしない (踏まれた扱いにならないため)。
            f.vy = char.jumpVel * PHANTOM_FOOTSTOOL_BOUNCE;
          } else {
            // 跳ね返りは回数を重ねるほど小さくなる (本家: 毎回 ~半分の高さ)。
            // S-1906-NEW2: 崖つかまり中の相手を踏んだときは上昇量が小さい
            // (本家 SmashWiki「Footstool jump」:「上昇量も少ない」)。
            f.vy = char.jumpVel * Math.max(0.15, 0.85 * Math.pow(0.5, f.footstools - 1)) * (victim.ledge ? LEDGE_FOOTSTOOL_BOUNCE_MULT : 1);
            if (victim.ledge) {
              // がけつかまり中の相手は落とさない (本家と同じ)。
            } else if (victim.grounded) {
              victim.hitstun = Math.max(victim.hitstun, 0.25);
              victim.vx = 0;
            } else {
              victim.vy = Math.max(victim.vy, 320);
              victim.hitstun = Math.max(victim.hitstun, 0.3);
              victim.grounded = false;
            }
            victim.footstools = 0;
            victim.flashing = Math.max(victim.flashing, 0.08);
          }
        }
      }
    }

    // 着地直前の下方向速度 (床バウンド判定用。足場の衝突で vy が 0 にされる前に取る)。
    const landVy = f.vy;
    // 空振り着地の軽/重判定用 (196Z3 5-1 P1。本家: 最大落下速度 (or 急降下速度)
    // で landing_heavy_frame (4F) 以上落下し続けていたら重着地。landVy と
    // 同じく足場の衝突で vy が 0 にされる前に取る)。
    if (f.vy >= MAX_FALL * wingedChar(f).fallSpeed * 0.98) f.fallFastT += STEP;
    else f.fallFastT = 0;
    // 壁 (oneWay=false の足場は横からも当たる)
    for (let pi = 0; pi < state.platforms.length; pi++) {
      const p = state.platforms[pi];
      if (p.oneWay) continue;
      const overlapX = f.x + f.w > p.x && f.x < p.x + p.w;
      const overlapY = f.y + f.h > p.y && f.y < p.y + p.h;
      if (!overlapY) continue;
      // スプラット中は壁・天井に張り付いたまま (押し出し・着地をしない)。
      if (f.wallSplatT > 0) continue;
      // 上から乗る
      if (f.vy >= 0 && prevBottom <= p.y + 6 && overlapX) {
        f.y = p.y - f.h;
        f.vy = 0;
        f.grounded = true;
        f.groundPlatform = pi;
        f.jumpsLeft = maxAirJumps(f);
        f.upBUsed = false;
        f.sideBLocked = false;
        f.wallJumpUsed = false;
        f.wallJumps = 0;
        f.airDodgeUsed = false;
        f.capeStallUsed = false;
        f.reflectorStallUsed = false;
        f.devilBlasterStallUsed = false;
        continue;
      }
      if (!overlapX) continue;
      // 上面から数 px しか食い込んでいない場合は横からの押し出しをしない
      // (つかみ解放直後など、上面に立っているものとして扱う。押し出すと
      // ステージ端までテレポートして投げの速度が消えてしまう)。
      if (f.y + f.h <= p.y + 8) continue;
      // 壁・天井受け身 (本家 §5 / SmashWiki「Tech」): 吹っ飛ばされている間に壁・
      // 天井に当たる 11F 前にシールドを押していたら受け身が成立。受け身後は 40F
      // ロックアウト。壁・天井受け身はヒットストゥン中のみ成立する (地上受け身は
      // タンブルだけでも可だが、壁はヒットストゥンが切れたら受け身不可。本家通り)。
      // ジャンプを押していれば壁受け身ジャンプ (壁ジャンプと同じ速度で壁から離れる)。
      // 上向きに当たった場合は天井受け身 (下へ跳ね返る)。
      // 接触面の判定: 最も食い込みが小さい面が当たった面 (下の壁バウンドと同じ判定)。
      const penL = f.x + f.w - p.x;
      const penR = p.x + p.w - f.x;
      const penT = f.y + f.h - p.y;
      const penB = p.y + p.h - f.y;
      const minPen = Math.min(penL, penR, penT, penB);
      const hitCeiling = minPen === penB && f.vy < 0;
      // T-1: ふっとばし速度 6 単位 (=1935px/s) 以上の状態で面に当たると受け身不可
      // (本家 §5)。壁・天井に当たる瞬間の速度に 0.95 倍を掛けてから比較する。
      // 換算は KB チェーンからの近似 (launchSpeedNow 参照)。
      // S-NEW11: techBuffer が生きている間は、そのプレス自体の受け身として
      // ロックアウト中でも成立させる (地上受け身 tryGroundTech と同じ扱い。
      // バッファはロックアウト中にプレスできないため、生きているバッファは
      // 必ずロックアウト開始前のプレスのもの)。
      if (f.hitstun > 0 && f.techBuffer > 0 && launchSpeedNow(f) * 0.95 < TECH_SPEED_LIMIT) {
        const away = f.x + f.w / 2 < p.x + p.w / 2 ? -1 : 1;
        f.techBuffer = 0;
        // 受け身でシールド入力を消費する (本家: 受け身のためのシールド押しは
        // 回避にはならない)。消費しないと、シールドを押しっぱなしにしていると
        // 受け身の行動ロック明けに意図しない空中回避が出てしまう (shieldBuffer
        // が長押しで更新されるため)。DK カーゴ崖受け身後の復帰を妨げていた。
        // バッファも 0 にする (残っているとロック明けまでに減りきらない)。
        f.shieldBuffer = 0;
        f.holdUsedShield = true;
        f.techLockout = 40 / 60;
        f.techFlash = 0.4;
        f.hitstun = 0;
        f.tumble = false;
        f.reeling = false;
        f.tumbleT = 0;
        f.untechable = false;
        // 接触面の判定は受け身条件の直前で済ませてある (hitCeiling)。
        // 上昇中でも横から当たれば壁受け身 (本家: 壁と天井は当たった面で区別する)。
        // 旧 vy<0 だけの判定は、斜め上に壁へ当たった場合 (DK カーゴ前投げなど)
        // を天井と誤認し、下向きに跳ね返して崖へ届かなくしていた。
        if (hitCeiling) {
          // 天井受け身: 無敵 1-17F (SmashWiki User:DrakRoar/Getup_option_data
          // のルカリオ準拠値。壁 1-20F・天井 1-17F)。
          f.invuln = Math.max(f.invuln, 17 / 60);
          f.vy = 180;
          f.vx = away * 200;
          f.techKind = "ceiling";
          // S-D5: 壁・天井受け身の行動ロックは 6F (本家: 壁受け身はすぐ行動可。
          // 旧 27F は地上受け身の流用で長すぎた)。
          f.techLockT = 6 / 60;
        } else if (input.jump || input.up) {
          // 壁受け身ジャンプ: 無敵 0F (本家: Ultimate では誰も i フレームなし。
          // FEEL_COMPLAINTS §3。旧 21F は与えすぎ)。ジャンプ自体が行動のため
          // 行動ロックは付けない (T-3)。本家はジャンプボタン (押しっぱなし可)
          // か上を押していれば壁ジャンプする (SmashWiki「Tech」)。
          f.vy = char.jumpVel * 0.95;
          f.vx = away * 420;
          f.facing = away > 0 ? 1 : -1;
          f.techKind = "wall";
        } else {
          // 壁受け身: 無敵 1-20F (SmashWiki User:DrakRoar/Getup_option_data
          // のルカリオ準拠値)。
          f.invuln = Math.max(f.invuln, 20 / 60);
          f.vy = -260;
          f.vx = away * 300;
          f.techKind = "wall";
          // S-D5: 行動ロック 6F (本家: 壁受け身はすぐ行動可。旧 27F は
          // 地上受け身の流用で長すぎた)。
          f.techLockT = 6 / 60;
          // T-2: 壁受け身ジャンプの 5F 後入力ウィンドウ (本家 passive_wall_stop_frame)。
          // 受け身後 5F 以内にジャンプを押すと壁受け身ジャンプになる (ジャンプ側で処理)。
          f.wallTechJumpT = 5 / 60;
          f.wallTechAway = away;
        }
        state.techEvents.push({ fighter: f.id, kind: f.techKind, x: f.x + f.w / 2, y: f.y + f.h / 2 });
      }
      // 壁・天井バウンド (本家 §1 / P1): 受け身が入らなかった吹っ飛ばし中の
      // 壁・天井接触は、スプラット (ヒットストゥン×0.15F、2〜20F) の後に
      // 速度 ×0.95 で反射する。残りヒットストゥンは ×0.8 (スプラット終了時)。
      // バウンド後 18F は空中回避不可 (受け身は可)。受け身が成立した場合は
      // 上の受け身ブロックで運動量が吸収され、ここには来ない。
      if ((f.hitstun > 0 || f.tumble) && f.wallSplatT <= 0) {
        const hitstunF = f.hitstun * 60;
        const splatF = Math.max(2, Math.min(20, hitstunF * 0.15));
        // 接触面の判定: 最も食い込みが小さい面が当たった面。
        const penL = f.x + f.w - p.x;
        const penR = p.x + p.w - f.x;
        const penT = f.y + f.h - p.y;
        const penB = p.y + p.h - f.y;
        const minPen = Math.min(penL, penR, penT, penB);
        f.wallSplatT = splatF / 60;
        if (minPen === penB && f.vy < 0) {
          // 天井 (下から当たった): 下向きに反射。
          f.bounceVx = f.vx * 0.95;
          f.bounceVy = -f.vy * 0.95;
          // 天井 SDI (S-SDI3 / 本家 §9): 天井にぶつかる瞬間に左右を保持して
          // いると 3 ユニット (SDI 2 ユニット ≒ 12px より少し多い ≒ 18px)
          // ずれる。1 回の衝突につき 1 回のみ (ceilingSdiUsed で管理)。
          // 受け身が成立した場合は上の受け身ブロックで吸収されここには来ない
          // ため、受け身成功時は天井 SDI なし。受け身コードには触らない。
          if (!f.ceilingSdiUsed) {
            const sdir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
            if (sdir !== 0) {
              f.x += sdir * 18;
              f.ceilingSdiUsed = true;
            }
          }
        } else {
          // 壁: 横向きに反射 (天井以外は壁として扱う)。
          f.bounceVx = -f.vx * 0.95;
          f.bounceVy = f.vy * 0.95;
        }
        // スプラット中は押し出しをしない (張り付いたままにする)。
        continue;
      }
      // 横から入った場合は押し出す
      if (f.x + f.w / 2 < p.x + p.w / 2) {
        f.x = p.x - f.w;
        if (f.vx > 0) f.vx = 0;
      } else {
        f.x = p.x + p.w;
        if (f.vx < 0) f.vx = 0;
      }
    }

    // すり抜け足場 (下からは通れる。降りる猶予中は乗らない)
    if (f.vy >= 0 && f.dropThrough <= 0) {
      for (let pi = 0; pi < state.platforms.length; pi++) {
        const p = state.platforms[pi];
        if (!p.oneWay) continue;
        // S-0306-NEW7: supersoft の足場はメテオのふっとばしで下へすり抜ける
        // (本家 SmashWiki「Platform」: 天空界のみの性質。メテオ = meteorSlam /
        // groundMeteor が立っている下向きのふっとばし)。メテオ以外は soft と
        // 同じく上に乗る。semisoft もここでは soft と同じく上に乗る。
        const pKind = p.kind ?? (p.oneWay ? "soft" : "hard");
        if (pKind === "supersoft" && (f.meteorSlam || f.groundMeteor)) continue;
        const overlapX = f.x + f.w > p.x + 4 && f.x < p.x + p.w - 4;
        if (!overlapX) continue;
        if (prevBottom <= p.y + 2 && f.y + f.h >= p.y) {
          f.y = p.y - f.h;
          f.vy = 0;
          f.grounded = true;
          f.groundPlatform = pi;
          f.jumpsLeft = maxAirJumps(f);
          f.upBUsed = false;
          f.sideBLocked = false;
          f.wallJumpUsed = false;
          f.wallJumps = 0;
          f.airDodgeUsed = false;
          f.capeStallUsed = false;
          f.reflectorStallUsed = false;
          f.devilBlasterStallUsed = false;
        }
      }
    }
    // スティーブのブロック (本家 §4: 足場になる。崖つかまり判定はない)。
    // ブロックは左上＋w/h。groundPlatform = -2 はブロックの上。
    // 作業台は本家通り背景物で、横からも上からも当たり判定はない (STEVE_HUD A-3)。
    {
      const solids: { x: number; y: number; w: number; h: number; block?: SteveBlock }[] = [];
      for (const b of state.steveBlocks) solids.push({ x: b.x, y: b.y, w: b.w, h: b.h, block: b });
      for (const s of solids) {
        // 着地は「前ティックの足元が上面より上 かつ 今ティックの足元が上面に到達」
        // の両方を満たすときだけ (すり抜け足場と同じ条件)。f.y + f.h >= s.y がないと、
        // はるか上空 (vy=0 のエリトラ滑空など) にいるだけで上面へテレポートして
        // 着地してしまう (本家: ブロックの上に乗るのは落下してきたときだけ)。
        if (!f.grounded && f.vy >= 0 && prevBottom <= s.y + 6 && f.y + f.h >= s.y && f.x + f.w > s.x && f.x < s.x + s.w) {
          f.y = s.y - f.h;
          f.vy = 0;
          f.grounded = true;
          f.groundPlatform = -2;
          f.jumpsLeft = maxAirJumps(f);
          f.upBUsed = false;
          f.sideBLocked = false;
          f.wallJumpUsed = false;
          f.wallJumps = 0;
          f.airDodgeUsed = false;
          f.capeStallUsed = false;
          f.reflectorStallUsed = false;
          f.devilBlasterStallUsed = false;
          continue;
        }
        if (f.y + f.h > s.y && f.y < s.y + s.h && f.x + f.w > s.x && f.x < s.x + s.w) {
          // 下からジャンプでブロックを壊す (本家 §4)。
          if (f.vy < 0 && f.y > s.y && s.block) {
            s.block.hp -= 20;
            if (s.block.hp <= 0) state.steveBlocks = state.steveBlocks.filter((b) => b !== s.block);
            f.vy = 0;
            f.y = s.y + s.h;
            continue;
          }
          if (f.x + f.w / 2 < s.x + s.w / 2) {
            f.x = s.x - f.w;
            if (f.vx > 0) f.vx = 0;
          } else {
            f.x = s.x + s.w;
            if (f.vx < 0) f.vx = 0;
          }
        }
      }
    }
    if (f.grounded) {
      const onBlock = state.steveBlocks.some(
        (b) => f.x + f.w > b.x + 2 && f.x < b.x + b.w - 2 && Math.abs(f.y + f.h - b.y) < 3,
      );
      const supported = state.platforms.some(
        (p) => f.x + f.w > p.x + 2 && f.x < p.x + p.w - 2 && Math.abs(f.y + f.h - p.y) < 3,
      ) || onBlock;
      if (!supported) {
        f.grounded = false;
        f.groundPlatform = -1;
      }
    }
    // L-5: 地面を離れた直後の 9F 崖つかみ不可は削除。DrakRoar パラメータ表に
    // 該当するロックアウトはなく (崖離し 44F・被弾 30F のみ)、本家では歩いて
    // 崖外へ出て即戻って崖をつかむ動きが可能。旧コメントの「本家と同じルール」は誤り。
    const justLanded = !wasGrounded && f.grounded;
    // ---- 着地 ----
    if (justLanded) {
      f.fastFall = false;
      // 着地隙中のしゃがみ時間 (K-CD1): 着地でリセットする。
      f.landCrouchT = 0;
      // 地面バウンド (本家 §1 / P1): 受け身が成立すればバウンドしない。
      // タンブル中に下方向の打ち出し速度 (launchVy) が 800px/s 以上で地面に
      // 当たると、床 ×0.9、地上メテオ ×0.8 で跳ね返る。BOUNCE_FTILT_SHIELD の
      // 「最小下方向初速 0.8」は吹っ飛びの初速 (下方向の打ち出し速度) であって
      // 落下速度ではない。落下速度で判定すると重力で加速した上向き・横向きの
      // 吹っ飛びまで跳ね返ってダウンしなくなるため、被弾時に記録した launchVy
      // (打ち出し時の vy) をしきい値に使う。跳ね返りの速度は着地時の実速度
      // (landVy) を ×0.9 / ×0.8 する。
      // D-3: タンブル中の下方向ふっとばし速度 0.8 以上で床に当たると跳ね返る
      // (本家 damage_fly_reflect_d_speed = 0.8)。ヒットストゥン終了後の
      // タンブル中も跳ね返る (旧「ヒットストゥン中のみ」は近似だった)。
      // launchVy は打ち出し時の vy で、バウンドで 0 になるため 1 回限り。
      // 800px/s というしきい値が本家の 0.8 に相当するかは単位換算が未確定のため
      // 既存の 800 を維持する (未確認)。
      const teched = tryGroundTech(f, state, input);
      let bounced = false;
      if (!teched && f.tumble && f.launchVy >= 800) {
        f.vy = -landVy * (f.meteorSlam ? 0.8 : 0.9);
        f.grounded = false;
        f.groundPlatform = -1;
        // 地上メテオ以外は残りヒットストゥン ×0.8 (本家。地上メテオには適用されない)。
        if (!f.meteorSlam) f.hitstun *= 0.8;
        f.bounceLockT = 18 / 60;
        f.meteorSlam = false;
        // バウンドで打ち出し速度は消化される (2 回目の着地は落下扱いで跳ね返らない)。
        f.launchVy = 0;
        bounced = true;
      }
      if (bounced) {
        // バウンド: 着地扱いにしない (ジャンプ・上Bは回復しない、着地隙なし、
        // ダウンにもならない)。tumble / hitstun はそのまま残し、次ティックから再び落下する。
      } else {
      // ヨッシーのタマゴ投げのホップ回数は着地でリセット (NEW_CHARS N6)。
      f.eggHops = 0;
      // 地上メテオの受け身不可フラグは着地で解除 (次の着地には影響しない)。
      f.groundMeteor = false;
      // サムスのテザー回数・マルスの滞空は着地でリセット (C-A2 / C-A3)。
      f.tetherUsed = 0;
      f.tether = null;
      f.danceStallUsed = false;
      // ファルコンの行動不能 (空中ラプターブーストの空振り) は着地で回復。
      f.helpless = false;
      // ヨッシーの二段ジャンプアーマーは着地で消える (NEW_CHARS N4)。
      f.djArmorT = 0;
      // スティーブのエリトラ滑空・自由落下は着地で解除される (本家 §2)。
      f.steveElytraT = 0;
      f.steveElytraDir = null;
      f.steveFreefall = false;
      // 崖から手を離した後のブロック設置の禁止も着地で解除される (本家 §4)。
      f.steveBlockLock = 0;
      // 着地・被弾せずに崖をつかんだ回数をリセット (本家と同じ)
      f.ledgeGrabs = 0;
      // 着地でフットストゥールの連続回数をリセット (本家と同じ)。
      f.footstools = 0;
      // 受け身 (本家 §5): 予約が成立すれば着地隙なしで受け身を取る。
      // タンブル着地 (受け身失敗) は通常より長い着地隙 (8F)。
      // (teched はバウンド判定のためブロック冒頭で計算済み)
      if (!teched && f.tumble) {
        // S-NEW11: 受け身失敗で着地した (ダウン化・着地隙に入る) 場合も
        // 40F の受け身ロックアウトを設定する (本家: 押下から 40F は受け身不可)。
        f.techLockout = 40 / 60;
        if (f.meteorSlam) {
          // メテオ叩きつけで受け身を取らなかった場合 (P1 で受け身可能になった):
          // 8F の着地隙 (ダウンにはならない)。強いメテオは上のバウンド判定で跳ね返る。
          f.landingLag = Math.max(f.landingLag, 8 / 60);
        } else {
          // 受け身失敗でダウン (本家 §5 / R2): その場で寝たままになり、起き上がり攻撃・
          // 起き上がりロール・起き上がり (立ち上がり) を選べる。自動起き上がりまでの
          // 時間は全キャラ共通 220F = 3.67 秒 (S-DW1。SmashWiki User:DrakRoar
          // パラメータ表の down_frame。キャラ別ではなく全キャラ共通のため既定を
          // 120F から 220F に訂正。downTimeF は個別上書き用の構造として残す)。
          // 着地後 25F は起き上がりオプションを選べない (S-DW1。本家の最小
          // ダウン時間 25F)。
          // 伏せ向きの近似 (C-MA15。未確認): 攻撃者が正面にいれば仰向け、後ろなら
          // うつ伏せ。本家は吹っ飛ばされた方向で決まるが、xcord は向きの記録が
          // ないため攻撃者の位置で近似する。
          const downChar = getCharacter(f.charId);
          f.downed = (downChar.downTimeF ?? 220) / 60;
          f.downedLockT = 25 / 60;
          const downAtk = f.lastHitBy != null ? state.fighters.find((o) => o.id === f.lastHitBy) : null;
          f.downedFace = downAtk && Math.sign(downAtk.x + downAtk.w / 2 - (f.x + f.w / 2)) !== f.facing ? "front" : "back";
          f.hitstun = 0;
        }
      }
      // F10 (本家 §5 / Dragdown「System Mechanics/Hitting the Opponent」):
      // 非タンブル着地でヒットストゥンが残っている場合、着地アニメは
      // max(残りヒットストゥン + 1F, 硬着地 4F + 1F)。タンブル着地は上の分岐で
      // ダウン / 8F 扱いのため対象外。受け身済み (teched)・バウンド済みも対象外
      // (バウンドは else 分岐に入らない)。後続の着地隙代入はすべて Math.max
      // (空中回避:12319・攻撃:12339・空振り:12413) のため、ここで先に
      // max を取っても後から上書きされない。
      if (!teched && !f.tumble && f.hitstun > 0) {
        // S-NEW11: ヒットストゥン着地 (受け身失敗) でも 40F のロックアウトを設定する。
        f.techLockout = 40 / 60;
        f.landingLag = Math.max(f.landingLag, f.hitstun + 1 / 60, ((getCharacter(f.charId).heavyLandingF ?? 4) + 1) / 60);
      }
      // シールドブレイクで吹っ飛んで着地したら、ブレイク時間いっぱいダウンする
      // (本家: ブレイク → 吹っ飛び → 着地でダウンし、ふらふらが終わるまで寝たまま)。
      if (f.shieldBreak > 0) f.downed = Math.max(f.downed, f.shieldBreak);
      f.tumble = false;
      f.tumbleT = 0;
      f.launchVy = 0;
      f.meteorSlam = false;
      if (!teched && f.dodge && f.dodge.kind === "air") {
        // 空中回避中に着地すると着地隙 (本家と同じ)。方向回避は落下距離で 11〜19F
        // (S-C3b。SmashWiki「Air dodge」: 落ちた距離が長いほど隙が小さい)。
        // 開始時の高さ (startY) からの落下距離を 0〜420px で 19F→11F に線形補間。
        // 距離→F の対応表は出典がないため近似 (両端は本家通り)。無方向は 10F 固定。
        const directional = (f.dodge.mvx ?? 0) !== 0 || (f.dodge.mvy ?? 0) !== 0;
        const fallen = f.y - (f.dodge.startY ?? f.y);
        const dirLagF = Math.round(19 - 8 * Math.min(1, Math.max(0, fallen) / 420));
        f.dodge = null;
        f.airDodgeDir = null;
        f.landingLag = Math.max(f.landingLag, (directional ? dirLagF : 10) / 60);
      }
      // 突進系 (C-F3 フォックスイリュージョン。本家): 空中で出して着地しても
      // 技は続く (地上を滑走する)。着地でキャンセルされない (着地隙もない)。
      // 突進系 (C-F3 フォックスイリュージョン + リトル・マック ジョルトブロー。本家):
      // 空中で出して着地しても技は続く (地上を滑走する)。着地でキャンセルされない
      // (着地隙もない。ジョルトブローは残り総F分のラグが技の継続で表現される)。
      const isDashHit = f.attack ? (behaviorOf(f, f.attack.kind) === "dashHit" || behaviorOf(f, f.attack.kind) === "joltHaymaker") : false;
      if (!teched && f.attack && !isDashHit) {
        // 空中攻撃は着地隙、上必殺ワザは 15f、地上ワザは小さな隙。
        // オートキャンセル窓で着地すると通常着地 (4F) になる (本家と同じ)。
        // 着地隙の間は移動も含めて行動できない (本家と同じ)。
        const wasUpB = f.attack.kind === "upB";
        const isAerial =
          f.attack.kind === "nair" || f.attack.kind === "fair" || f.attack.kind === "bair" ||
          f.attack.kind === "uair" || f.attack.kind === "dair";
        const def = attackDefOf(f, f.attack.kind);
        // 着地フレームは Math.round(+1e-9)。floor+1 は第2サブを常に F+1 と読むため
        // AC 窓が半フレームずれる。+1e-9 だけでは終端の AC が消え、始端の早い AC は直らない。
        // round は両サブを実フレーム F と読む。内側の +1e-9 は第1サブ (t*60=F-0.5 ちょうど) での
        // float 誤差による下への丸まり (F7 第1サブが 6 と読まれ AC になる) を防ぐ。
        const frame = Math.round(f.attack.t * 60 + 1e-9);
        // 上必殺ワザの着地隙は技ごとに決まっている (本家 §14-4: ダークダイブ 30F、
        // デビルウィングス 24F)。未指定の上Bだけ従来の 15F (0.25 秒)。
        // 下Bなどの必殺ワザ (S-M9/S-M10): 着地隙が def に指定されていればそれを使う
        // (ファルコンキック 35F・クッパボム 29F・ウィザードフット空中 44F・
        // ヨッシーボム 39F)。未指定の必殺ワザは従来の 0.07 秒。
        const specialLag = !wasUpB && !isAerial && def.landingLagF > 0 ? def.landingLagF / 60 : 0.07;
        const lag = wasUpB ? (def.landingLagF > 0 ? def.landingLagF / 60 : 0.25) : isAerial ? (isAutocancel(def, frame) ? (getCharacter(f.charId).heavyLandingF ?? 4) / 60 : def.landingLagF / 60) : specialLag;
        f.landingLag = Math.max(f.landingLag, lag);
        // ストーン着地: 衝撃波。空中から着地したティックはこの直後に攻撃が消えるため、
        // 攻撃処理側の grounded チェックでは発火しない。着地処理で確実に発火させる
        // (カービィのストーン / クッパボム / ウィザードフットの空中着地が 0 ダメージだったバグ)。
        if (behaviorOf(f, f.attack.kind) === "stone" && !f.attack.spawned) {
          f.attack.spawned = true;
          fireStoneShockwave(state, f, def, f.attack.kind);
        }
        // ファイナルカッター: 着地時に前方へ衝撃波を出す (本家と同じ)。
        // 従来は技が自然終了するまで地上にいなければ波が出ず、空中で使うと
        // ほぼ発火しなかった。
        if (behaviorOf(f, f.attack.kind) === "finalCutter" && !f.attack.spawned) {
          f.attack.spawned = true;
          f.cutterPending = false;
          spawnProjectile(state, f, "wave", {
            // K-14: 着地波の序盤フェーズ 5.0%・70°・BKB 85/KBG 95 → 比率法 564/2.51。
            // 発生 2F 後に updateProjectiles でクリーンフェーズ (6%・桜井角度・364/0.91) へ切り替える。
            damage: 5, baseKb: 564, growthKb: 2.51, lift: 80,
            angleDeg: 70,
            vx: f.facing * 420, radius: 26, life: 1.4, gravity: 0,
            staleKind: "upB",
            // S-DP1: ファイナルカッターの波は本家では直接飛び道具 (パリィ時 +8F)。
            direct: true,
          });
        }
        // ダークダイブ: 着地時も頂点と同じ爆発 (本家と同じ)。
        // 〆済み (掴み+17F で発火) なら二重発火しない。
        if (behaviorOf(f, f.attack.kind) === "darkDive" && !f.attack.ddFinisherDone) explodeDarkDive(state, f);
        // コマンドつかみ (本家 §14-4): 運んで着地したら投げる (フライングスラム・
        // ヘヴンズドア・レイジドライブ・空中フレイムチョーク・ファルコンダイブ)。
        if (f.commandGrab) {
          const cgBeh = behaviorOf(f, f.attack.kind);
          const cgKind = f.attack.kind;
          if (cgBeh === "flyingSlam" || cgBeh === "heavensDoor" || cgBeh === "falconDive" || cgKind === "rageDrive" || (cgBeh === "flameChoke" && f.attack.cgAir)) {
            executeCommandGrabThrow(state, f);
          }
        }
        // 着地ヒット (本家 §14-2): マリオ空下・フォックス空前の着地時に周囲へダメージ。
        // 金床の失敗モーション (C-A6: 鉄なし) は金床が出ていないため着地ヒットも出ない。
        if (def.landingHit && !f.attack.fail) {
          for (const o of state.fighters) {
            if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0) continue;
            const dx = o.x + o.w / 2 - (f.x + f.w / 2);
            if (Math.abs(dx) < (def.landingHit.radius ?? 60) && Math.abs(o.y - f.y) < 80) {
              // S-SH7: 着地ヒットは地上技として扱い、空中技のシールドストゥン倍率
              // 0.33 は掛けない (landingHit: true)。
              applyHit(state, f, o, {
                damage: def.landingHit.damage, baseKb: def.landingHit.baseKb ?? def.baseKb, growthKb: def.landingHit.growthKb ?? def.growthKb, lift: def.landingHit.lift ?? def.lift,
                fixedKb: def.landingHit.fixedKb,
                // F-NEW-11: フォックス空前の着地ヒットは 60° (本家)。landingHit・
                // def の両方に angleDeg がない場合だけ 60° を適用する (他キャラ不変)。
                angleDeg: def.landingHit.angleDeg ?? def.angleDeg ?? (def.kind === "fair" && f.charId === "fox" ? 60 : undefined),
                dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: false, staleKind: f.attack.kind, landingHit: true,
                // S-2106-12: シールドポーク判定用の判定円半径 (着地ヒットの半径)。
                radius: def.landingHit.radius ?? 60,
              });
              // 2 段目の着地ヒット (C-2106-NEW14: セフィロス空下の剣 7% F1。
              // 衝撃波と同じティック・同じ相手に当たる)。
              if (def.landingHit.second) {
                applyHit(state, f, o, {
                  damage: def.landingHit.second.damage, baseKb: def.landingHit.second.baseKb ?? def.baseKb, growthKb: def.landingHit.second.growthKb ?? def.growthKb, lift: def.landingHit.lift ?? def.lift,
                  angleDeg: def.landingHit.second.angleDeg ?? def.landingHit.angleDeg ?? def.angleDeg,
                  dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: false, staleKind: f.attack.kind, landingHit: true,
                  radius: def.landingHit.radius ?? 60,
                });
              }
            }
          }
        }
        // マルス・クロムの空後 (C-M15): 着地でキャンセルされても振り向く。
        if ((f.charId === "marth" || f.charId === "chrom") && f.attack.kind === "bair") f.facing = (f.facing * -1) as 1 | -1;
        // U-P1-12: 技継続中の着地で着地ヒットが出た場合、技終了後の着地ヒット待ちは不要。
        f.soaringLandPending = false;
        f.attack = null;
        // 着地で攻撃が消えた場合も 16F フットストゥールできない (本家 §8)。
        f.footstoolLockout = 16 / 60;
        f.attackCooldown = Math.max(f.attackCooldown, 0.03);
      } else if (!teched) {
        // ファイナルカッター: 技が終わった後の着地でも衝撃波を出す。
        // 高い位置から使うと技終了までに着地しないため、フラグが残っている。
        if (f.cutterPending) {
          f.cutterPending = false;
          // U-P1-11: 着地ヒット 5% (本家)。技が 58F で終わるが空中滞在は約 101F
          // のため、着地時に f.attack は既になく上の着地ヒット分岐が通らない。
          // ここ (技終了後の着地) でも upB 定義の landingHit を適用する。
          const upDef = attackDefOf(f, "upB");
          if (upDef.landingHit) {
            for (const o of state.fighters) {
              if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0) continue;
              const dx = o.x + o.w / 2 - (f.x + f.w / 2);
              if (Math.abs(dx) < (upDef.landingHit.radius ?? 60) && Math.abs(o.y - f.y) < 80) {
                applyHit(state, f, o, {
                  damage: upDef.landingHit.damage, baseKb: upDef.landingHit.baseKb ?? upDef.baseKb, growthKb: upDef.landingHit.growthKb ?? upDef.growthKb, lift: upDef.landingHit.lift ?? upDef.lift,
                  fixedKb: upDef.landingHit.fixedKb,
                  angleDeg: upDef.landingHit.angleDeg ?? upDef.angleDeg ?? 60,
                  dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: false, staleKind: "upB", landingHit: true,
                  radius: upDef.landingHit.radius ?? 60,
                });
                // 2 段目の着地ヒット (C-2106-NEW14: セフィロス空下の剣 7% F1)。
                if (upDef.landingHit.second) {
                  applyHit(state, f, o, {
                    damage: upDef.landingHit.second.damage, baseKb: upDef.landingHit.second.baseKb ?? upDef.baseKb, growthKb: upDef.landingHit.second.growthKb ?? upDef.growthKb, lift: upDef.landingHit.lift ?? upDef.lift,
                    angleDeg: upDef.landingHit.second.angleDeg ?? upDef.landingHit.angleDeg ?? upDef.angleDeg,
                    dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: false, staleKind: "upB", landingHit: true,
                    radius: upDef.landingHit.radius ?? 60,
                  });
                }
              }
            }
          }
          spawnProjectile(state, f, "wave", {
            // K-14: 着地波の序盤フェーズ 5.0%・70°・BKB 85/KBG 95 → 比率法 564/2.51。
            // 発生 2F 後に updateProjectiles でクリーンフェーズ (6%・桜井角度・364/0.91) へ切り替える。
            damage: 5, baseKb: 564, growthKb: 2.51, lift: 80,
            angleDeg: 70,
            vx: f.facing * 420, radius: 26, life: 1.4, gravity: 0,
            staleKind: "upB",
            // S-DP1: ファイナルカッターの波は本家では直接飛び道具 (パリィ時 +8F)。
            direct: true,
          });
        }
        // U-P1-12: ソアリングスラッシュの着地ヒット 6% (本家)。技が 54F で終わるが
        // 着地はそれより後のため、着地時に f.attack は既になく上の着地ヒット分岐が
        // 通らない。ここ (技終了後の着地) でも upB 定義の landingHit を適用する。
        if (f.soaringLandPending) {
          f.soaringLandPending = false;
          const upDef = attackDefOf(f, "upB");
          if (upDef.landingHit) {
            for (const o of state.fighters) {
              if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0) continue;
              const dx = o.x + o.w / 2 - (f.x + f.w / 2);
              if (Math.abs(dx) < (upDef.landingHit.radius ?? 60) && Math.abs(o.y - f.y) < 80) {
                applyHit(state, f, o, {
                  damage: upDef.landingHit.damage, baseKb: upDef.landingHit.baseKb ?? upDef.baseKb, growthKb: upDef.landingHit.growthKb ?? upDef.growthKb, lift: upDef.landingHit.lift ?? upDef.lift,
                  fixedKb: upDef.landingHit.fixedKb,
                  angleDeg: upDef.landingHit.angleDeg ?? upDef.angleDeg ?? 60,
                  dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: false, staleKind: "upB", landingHit: true,
                  radius: upDef.landingHit.radius ?? 60,
                });
              }
            }
          }
        }
        // 空振り着地の軽/重 (196Z3 5-1 P1。本家: 軽着地 2F (landing_frame_light
        // 1 + 1)、重着地は landing_frame + 1 (既定 4F)。重 = 最大落下速度で
        // 4F 以上落下 (fallFastT)。オートキャンセル着地も重着地 (SmashWiki「Lag」)。
        // 旧: 一律 4F (軽着地が 2F 重かった)。
        const heavyLand = f.fallFastT >= 4 / 60;
        const landLagF = heavyLand ? (getCharacter(f.charId).heavyLandingF ?? 4) : 2;
        f.landingLag = Math.max(f.landingLag, landLagF / 60);
      }
      } // else (バウンドしなかった場合の着地処理) の終わり
    }

    // ---- がけつかまり判定 ----
    // がけのマグネット範囲は本家並みに広く取る (旧: 横 42px・縦 -14〜+80px では
    // 落下速度 1250px/s だと 0.08 秒で通り過ぎてしまい、つかめず即死していた)。
    // タマゴ転がし中はがけをつかめない (NEW_CHARS N5)。
    // 下入力中は崖を自動でつかまない (仕様編 S-B2: SmashWiki「Edge」。
    // 崖離し (f.ledge がある側の wantDrop) とは別経路のため競合しない)。
    // サムスのテザー (C-A3): グラップルビームが伸びている間はテザー射程 220px・
    // 下方 160px まで崖をつかめる (通常は 70px / 110px)。向いている側の崖だけ
    // (グラップルは前方向に伸びる)。着地・被弾・タンブルで消え、0.5 秒で切れる。
    if (f.tether) {
      f.tether.t += STEP;
      if (f.grounded || f.hitstun > 0 || f.tumble || f.tether.t >= 0.5) f.tether = null;
    }
    // 空中回避中の崖つかみ (S-AD2 / 本家: SmashWiki「Air dodge」)。
    // 方向回避は 25F から、無方向は回避が終わるまで (終われば f.dodge は null になる)。
    const airDodge = f.dodge && f.dodge.kind === "air" ? f.dodge : null;
    const dodgeBlocksLedge = !!airDodge &&
      (((airDodge.mvx ?? 0) === 0 && (airDodge.mvy ?? 0) === 0) || airDodge.t < 25 / 60);
    // 必殺ワザ中の崖つかみ制限 (C-M10 / C-F14。本家: ドルフィンスラッシュは
    // 前 F8 / 後ろ F41 から、フォックスイリュージョンは F25 から崖をつかめる)。
    // それより前は崖をつかめない (すり抜ける)。前向き = 崖のある側を向いている。
    const specialBlocksLedge = (() => {
      // リトル・マック ストレートラッシュのため中は崖をつかめない (本家: 技終了まで崖つかみ不可)。
      if (f.charId === "littlemac" && f.macLungeCharging) return true;
      if (!f.attack) return false;
      const atk = f.attack;
      if (atk.kind === "upB" && f.charId === "marth") {
        const main = mainPlatform(state);
        const cx = f.x + f.w / 2;
        const side = (cx - main.x) <= ((main.x + main.w) - cx) ? -1 : 1;
        const front = f.facing === side;
        // SYS-1: 崖つかみ不可は「F8/F41 からつかめる」の意図。atk.t < 8/60 は実F F8
        // まで真になるため、不可の窓は実F F1-7/F1-40 に合わせ < 7/60・< 40/60 にする。
        return front ? atk.t < 7 / 60 : atk.t < 40 / 60;
      }
      if (atk.kind === "upB" && f.charId === "link") {
        // リンク回転斬り (C-L5(d)。本家 UFD): 向いている側の崖は F15 まで /
        // 逆側の崖は F34 までつかめない。マルスと同じ向き判定。
        const main = mainPlatform(state);
        const cx = f.x + f.w / 2;
        const side = (cx - main.x) <= ((main.x + main.w) - cx) ? -1 : 1;
        const front = f.facing === side;
        return front ? atk.t < 14 / 60 : atk.t < 33 / 60;
      }
      if (atk.kind === "upB" && f.charId === "kirby") {
        // ファイナルカッター (K-15。本家: 前方からのみ F33 以降に崖つかみ可、後方からは不可。
        // 3.0.0 で F36 → F33 に緩和)。向き判定はマルス・リンクと同型。
        const main = mainPlatform(state);
        const cx = f.x + f.w / 2;
        const side = (cx - main.x) <= ((main.x + main.w) - cx) ? -1 : 1;
        const front = f.facing === side;
        return atk.t < 32 / 60 || !front;
      }
      if (atk.kind === "upB" && f.charId === "chrom") {
        // ソアリングスラッシュ (本家 SmashWiki Up special Timing):
        // 前方の崖は F51 からつかめる。後方の崖は技中つかめない。
        // 前方/後方は崖つかみ判定と同じ定義 (近い方の崖に対し向いているか)。
        // 注意: 同関数のリンク/カービィ式の front 計算 (向いている側 = ステージ
        // 中央から見た側) は足場の外側では意味が反転するため、ここでは使わない。
        const main = mainPlatform(state);
        const cx = f.x + f.w / 2;
        const dLeft = Math.abs(cx - main.x);
        const dRight = Math.abs(cx - (main.x + main.w));
        const front = dRight <= dLeft ? f.facing === -1 : f.facing === 1;
        return atk.t < 50 / 60 || !front;
      }
      if (atk.kind === "sideB" && f.charId === "fox") {
        return atk.t < 24 / 60;
      }
      if (atk.kind === "neutralB" && f.charId === "littlemac") {
        // ストレートラッシュ発射後も崖つかみ不可 (技終了まで。本家)。
        return true;
      }
      if (atk.kind === "upB" && f.charId === "donkeyKong" && !(atk.grounded ?? f.grounded)) {
        // DK スピニングコング空中版 (DK-NEW-15。本家: F14 から両側の崖を
        // つかめる。それより前はすり抜ける)。地上版は制限しない。
        return atk.t < 13 / 60;
      }
      if (atk.kind === "upB" && f.charId === "sephiroth") {
        // ブレードダッシュは崖つかみ可。オクタスラッシュは攻撃終了まで不可 (本家)。
        return !!f.octaslash;
      }
      return false;
    })();
    if (!f.grounded && !f.ledge && f.ledgeCooldown <= 0 && f.respawn <= 0 && f.hitstun <= 0 && f.crumple <= 0 && !f.eggRoll && !input.down && !dodgeBlocksLedge && !specialBlocksLedge) {
      const main = mainPlatform(state);
      const cx = f.x + f.w / 2;
      const topY = main.y;
      const tethered = !!f.tether;
      // 崖スナップ範囲 (本家: ECB 基準)。前向きの横 = 半幅 + 約 1.5u (30px)。
      // 下方は頭頂が崖より 56px (約 2.8u) まで。旧 70/110 は体の端が 43px・
      // 頭頂が 110px (足が 2.3 体分下) 離れていても吸い付き、瞬間移動に見えた。
      const frontReachX = tethered ? 220 : f.w / 2 + 30;
      const reachX = frontReachX;
      const reachY = tethered ? 160 : 56;
      if (f.y > topY - 24 && f.y < topY + reachY) {
        const dLeft = Math.abs(cx - main.x);
        const dRight = Math.abs(cx - (main.x + main.w));
        // 崖つかみは最大 6 回まで (本家と同じ)。7 回目はすり抜ける。
        // 後ろ向きの崖は前向きの 0.6倍の範囲 (本家 SmashWiki「Edge」)。
        // 左端の崖は右向き (facing 1) が前向き、右端の崖は左向き (-1) が前向き。
        const reachLeft = tethered ? reachX : (f.facing === 1 ? frontReachX : frontReachX * 0.6);
        const reachRight = tethered ? reachX : (f.facing === -1 ? frontReachX : frontReachX * 0.6);
        const near = tethered
          ? (f.facing === -1 ? dLeft < reachX : dRight < reachX)
          : (dLeft < reachLeft || dRight < reachRight);
        // L-4: テザーの崖つかみ上限は 3 回 (本家 air_lasso_catch_num)。通常は 6 回。
        // L-1906-NEW3: テザーも 6 回制限に加算される (本家 SmashWiki「Tether recovery」)。
        // テザー可否にも ledgeGrabs < 6 を条件に入れる。
        if (near && (tethered ? (f.tetherGrabs < 3 && f.ledgeGrabs < 6) : f.ledgeGrabs < 6)) {
          const side = tethered ? f.facing : (dLeft <= dRight ? -1 : 1);
          // 崖トランプ: 相手が崖をつかんでいたら無敵なしで落とす (本家と同じ)
          const holder = state.fighters.find((o) => o !== f && o.ledge && o.ledge.side === side);
          if (holder) {
            holder.ledge = null;
            holder.invuln = 0;
            holder.vx = side === -1 ? -160 : 160;
            holder.vy = 0;
            holder.grounded = false;
            holder.ledgeCooldown = 44 / 60; // L-2: 崖離し後の再つかみ不可は 44F
            // L-3: 崖奪いされた側は 28F 操作不能 (本家 cliff_robbed_no_control_frame)。
            // techLockT は canActBase に含まれるため、28F の間は行動できない。
            holder.techLockT = Math.max(holder.techLockT, 28 / 60);
          }
          const edgeX = side === -1 ? main.x : main.x + main.w;
          f.x = edgeX - f.w / 2;
          f.y = topY - 2;
          // S-2203: つかみ直前の vy を覚える (下で 0 にするため。2F 例外の判定用)。
          const grabVy = f.vy;
          f.vx = 0;
          f.vy = 0;
          f.grounded = false;
          f.groundPlatform = -1;
          f.fastFall = false;
          f.ledge = { side: side as 1 | -1, t: 0 };
          // L-1906-NEW3: テザーつかみ時にも ledgeGrabs を加算する (6 回制限に数える)。
          if (tethered) { f.tetherGrabs += 1; f.ledgeGrabs += 1; }
          else f.ledgeGrabs += 1;
          // 崖無敵 (GAME_FEEL §4): 初回は本家式、着地・被弾なしの再つかみは無敵なし。
          // 崖上がり技の無敵倍率・つかみアニメの遅延も再つかみ回数で決まる。
          const regrab = f.ledgeGrabbed;
          f.ledgeRegrabs = regrab ? f.ledgeRegrabs + 1 : 0;
          f.ledgeGrabbed = true;
          // L-1: 崖つかみ直後は 2F だけ無敵が遅れて付く (2 フレームパニッシュ。
          // 本家 cliff_catch_move_frame = 2F)。L-4: テザーの再つかみも無敵あり。
          // S-2203 (S-2106-21(b)): 2F の隙がない例外が 2 系統 (本家 SmashWiki「Edge」)。
          // (1) 崖を越えてから降りながらつかむ場合 (下降中 vy>0)・上Bを使わずジャンプ
          // だけでつかむ場合、(2) 崖の上方から開始するテレポート復帰 (ピカチュウの
          // 電光石火等)。テザーつかみは例外の対象外 (従来通り 2F)。
          // grabVy はつかみ直前の vy (上で読んだもの)。teleport 判定は「上方から
          // 開始」を位置では区別できないため、上Bの種別 (teleport) で代用する
          // (近似。実機での切り分けは残課題)。
          if (!regrab || tethered) {
            const teleportUpB = f.upBUsed && behaviorOf(f, "upB") === "teleport";
            const noDelay = !tethered && (grabVy > 0 || !f.upBUsed || teleportUpB);
            f.ledgeInvulnDelayT = noDelay ? 0 : 2 / 60;
            f.ledgeInvulnAmt = ledgeInvulnSeconds(f.airT, f.damage);
            // S-2203 修正 (2026-11-22): 遅れ 0 の例外では付与ブロック (delayT > 0 の
            // 減衰) が走らず無敵が付かないため、ここで即付与する。
            if (noDelay) { f.invuln = Math.max(f.invuln, f.ledgeInvulnAmt); f.ledgeInvulnAmt = 0; }
          }
          // 崖つかみアニメの速度 (本家 SmashWiki「Edge」表: 1・2 回目は 1倍速、
          // 3 回目 0.9375倍、4 回目 0.875倍、5 回目 0.8125倍、6 回目 0.75倍)。
          // 旧式は 2 回目から遅くしていた (1 回分のずれ)。
          const animSpeed = 1 - 0.0625 * Math.max(0, Math.min(4, f.ledgeRegrabs - 1));
          f.ledgeAnimT = (19 / 60) / animSpeed;
          f.jumpsLeft = maxAirJumps(f);
          // S-AD1: 崖つかみで空中回避が回復する (本家 SmashWiki「Air dodge」)。
          f.airDodgeUsed = false;
          f.upBUsed = false;
          f.sideBLocked = false;
          f.macJoltAirUsed = false;
          f.wallJumpUsed = false;
          f.wallJumps = 0;
          // 崖つかまりでテザー回数・滞空も回復する (C-A2 / C-A3: ジャンプと同様)。
          f.tetherUsed = 0;
          f.danceStallUsed = false;
          f.tumble = false;
          f.tumbleT = 0;
          f.grabStartup = 0;
          f.tether = null;
          f.attack = null;
          f.smashCharge = null;
          // スティーブのエリトラ滑空・自由落下は崖つかまりで解除される (本家 §2)。
          // 崖つかまり中はブロックを置けない (着地するまで)。
          f.steveElytraT = 0;
          f.steveElytraDir = null;
          f.steveFreefall = false;
          // 上B後の行動不能も崖つかまりで解除される (本家と同じ。崖上がり後に
          // 通常通り動ける。旧: 解除されず、崖上がり後も動けないままだった)。
          f.helpless = false;
          f.steveBlockLock = 0.6;
          f.punchCharging = false;
          f.hammerCharging = false;
          f.hammerCharge = 0;
          f.hammerRecoilT = 0;
          f.jumpSquat = 0;
          f.pendingAerial = null;
        }
      }
    }

    // ---- 場外 (KO) ----
    const b = stage.blast;
    const bs = state.blastLineScale;
    const bcx = stage.width / 2;
    const bcy = stage.height / 2;
    const bl = bcx + (b.left - bcx) * bs;
    const br = bcx + (b.right - bcx) * bs;
    const bt = bcy + (b.top - bcy) * bs;
    const bb = bcy + (b.bottom - bcy) * bs;
    // §42 GAME SET ガード: 決着 (finishing 1 秒) 中は場外 KO を無効にする。
    // 決着が付いた勝者がブラスト外に飛んでいてもストックは減らない
    // (本家: GAME SET で画面が止まればその後の場外は無効)。
    // 同じティックの同時 KO だけは本家通りサドンデスへ移行する。
    if (state.finishing > 0 && state.finishingFrame === state.frame && f.stocks <= 1 && !state.over
      && (f.x + f.w < bl || f.x > br || f.y > bb || f.y + f.h < bt)) {
      if (state.suddenDeath) {
        // サドンデス中の同時 KO (S-SD4): 本家は与ダメージ最多のプレイヤーが勝つ
        // (SmashWiki「Sudden Death」+ 日本語版 SmashWiki。MarioWiki の
        // 「KO数→与ダメージ→ランダム」説は採用しない。2026-11-21 15:06 スイープ決着)。
        // サドンデスは再発火しない (旧コードは startSuddenDeathFromSimultaneousKO を
        // 呼んでサドンデスに戻していた)。finishing / finishingFrame / slowmoT は
        // このティックの KO 処理で既にセット済み (同じ値) のため、勝者だけ上書きする。
        // 与ダメージが同点のときだけ従来の frame ハッシュで決める (決定論的)。
        // R-1906-NEW1: 勝者選出はサドンデス参加者に限定する (サドンデス前に
        // 脱落した者は勝者にならない。記録がない旧スナップショットでは従来通り全員対象)。
        const sdPool = (state.suddenDeathParticipants ?? []).length > 0
          ? state.fighters.filter((o) => (state.suddenDeathParticipants ?? []).includes(o.id))
          : state.fighters;
        const topDealt = Math.max(...sdPool.map((o) => o.dealt));
        const tied = sdPool.filter((o) => o.dealt === topDealt);
        const winner = tied[(state.frame * 2654435761 >>> 0) % tied.length];
        state.winner = winner.id;
      } else {
        startSuddenDeathFromSimultaneousKO(state, f);
      }
    }
    // 上ブラストは本家通り、ふっとばし中のキャラだけが撃墜される (SmashWiki
    // 「Blast line」: 復帰中のキャラは上ブラストを越えても死なない。旧仕様は
    // 状態を問わず撃墜していたため、復帰中の上Bが天井に当たって死ぬアーティ
    // ファクトがあった (F9 前の §21 上スマ「復帰あり」境界 76% はその産物)。
    // 横・下ブラストは状態を問わず撃墜 (本家と同じ)。
    const launchedUp = f.tumble || f.hitstun > 0;
    if (!state.over && state.finishing <= 0 && (f.x + f.w < bl || f.x > br || f.y > bb || (f.y + f.h < bt && launchedUp))) {
      f.stocks = Math.max(0, f.stocks - 1);
      f.koCount += 1;
      // ONL-NEW-8: 最終撃墜時の被害者の蓄積% (結果画面用。撃墜が決まる
      // たびに上書きし、試合終了時の値が最終撃墜のものになる)。
      state.lastKoDamage = f.damage;
      state.lastKoSlot = state.fighters.indexOf(f);
      // 撃墜数 (KO 数。結果画面用。P1): 最後に当てた相手に 1 加算する。
      // 自滅 (lastHitBy が自分 or null) は誰にも加算しない。
      if (f.lastHitBy != null && f.lastHitBy !== f.id) {
        const killer = state.fighters.find((o) => o.id === f.lastHitBy);
        if (killer) {
          killer.kos += 1;
          // 片翼の天使 (本家 SmashWiki「Winged Form」): 翼つきセフィロスが
          // 撃墜するとポイントが 50 減り、ストック差の帯で付与量が変わる
          // (C-2106-NEW1。例: 90pt で 1 本リード → 40pt → 帯 65pt で 15pt)。
          // 練習モードでは発動ポイントが固定 (110) のため対象外。
          if (killer.charId === "sephiroth" && killer.winged && !state.training) {
            const leaderAfter = Math.max(0, ...state.fighters.filter((o) => o.id !== killer.id && o.stocks > 0).map((o) => o.stocks));
            const newDiff = Math.max(-2, Math.min(2, killer.stocks - leaderAfter));
            const newGrant = WING_POINTS_BY_STOCK_DIFF[newDiff + 2];
            killer.wingPoints = Math.max(0, killer.wingPoints - 50 - (killer.wingGrantedPts - newGrant));
            killer.wingGrantedPts = newGrant;
          }
        }
      } else {
        // 自滅数 (SD 数。結果画面の SDs 表示用。138): 自滅は自分のスロットに加算する。
        state.sds[state.fighters.indexOf(f)] += 1;
      }
      // コマンドつかみ (本家 §14-4): 撃墜された掴み手は相手を解放する。
      if (f.commandGrab) releaseCommandGrab(state, f);
      // KO の種類 (CAMERA §33 / C10): 上ブラスト越えは Star / Screen をランダムで
      // (本家はほぼランダム。frame ハッシュで決める)、横・下はブラスト KO。
      // サドンデス中・残り 5 秒は Star / Screen KO なし (本家 §1.6)。
      // 極速ふっとびの例外 (仕様編 S-A4: SmashWiki「Star KO」): ブラスト通過時の
      // 速度が FAST_KO_SPEED を超えると Star / Screen にはならず常にブラスト KO。
      const crossedTop = f.y + f.h < bt;
      const noStarScreen = state.suddenDeath || (state.timeLimit > 0 && state.timeLimit - state.fightTime < 5);
      const tooFast = Math.hypot(f.vx, f.vy) > FAST_KO_SPEED;
      const koKind: "star" | "screen" | "blast" = crossedTop && !noStarScreen && !tooFast
        ? ((state.frame * 2654435761) >>> 0) % 2 === 0 ? "star" : "screen"
        : "blast";
      f.koKind = koKind;
      f.koX = f.x + f.w / 2;
      f.koY = f.y + f.h / 2;
      // N-RESULT-MISSING: 撃墜でふっとばしが終わる。撃墜位置で距離を確定する
      // (この後のスポーンへのテレポートより前でないと距離が壊れる)。
      if (f.launching) {
        const kodx = f.koX - (f.launchStartX ?? f.koX);
        const kody = f.koY - (f.launchStartY ?? f.koY);
        f.maxLaunchDist = Math.max(f.maxLaunchDist ?? 0, Math.hypot(kodx, kody) / LAUNCH_PX_PER_METER);
        f.launching = false;
        f.launchStartX = null;
        f.launchStartY = null;
      }
      state.koEvents.push({ fighter: f.id, by: f.lastHitBy, x: f.x, y: f.y, kind: koKind });
      // N-FS-LOSE90: 撃墜時のメーター減少 (本家 SmashWiki「Final Smash Meter」:
      // 待機中 (満タン) に撃墜されると約60%まで減る。負けているときは90%まで)。
      // 「負けている」の定義は出典に記述がないため、KO 直後のストック数で判定する
      // (自分のストックが他の誰かより少ない = 負け。同点は負けではない)。
      if (state.fsMeterOn && (f.fsMeter ?? 0) >= 100) {
        const losing = state.fighters.some((o) => o.id !== f.id && o.stocks > f.stocks);
        f.fsMeter = losing ? 90 : 60;
        f.fsStandby = false;
        f.fsFullT = 0;
      }
      // S-0306-NEW16: ピティ切りふだ (本家 SmashWiki「Final Smash」:
      // タイム戦で首位から 5 ポイント遅れたプレイヤーが撃墜されると、復活時に
      // FSメーター満タン (待機状態) になる)。2人対戦・CPU・自滅では発生しない。
      // ポイント = KO数 − 自滅数。復活しない撃墜 (ストック 0) には付与しない。
      // 救済 (負け時 90%) のブロックの後に置く (満タン付与が 90/60 に潰されない
      // ようにする)。復活処理でメーターはリセットされないため、ここで 100 に
      // すれば復活後に待機状態になる (fsStandby は次ティックの待機管理で立つ)。
      if (state.fsMeterOn && state.timeLimit > 0 && state.fighters.length >= 3 &&
        f.stocks > 0 && !f.isCpu && f.lastHitBy != null && f.lastHitBy !== f.id) {
        const points = (g: FighterState) => g.kos - (state.sds[state.fighters.indexOf(g)] ?? 0);
        const leaderPts = Math.max(...state.fighters.map(points));
        if (leaderPts - points(f) >= 5) f.fsMeter = 100;
      }
      // 片翼の天使 (本家 SmashWiki「Winged Form」): 撃墜されると翼を失い、
      // ポイントは全て消える ("Getting KO'd removes ALL points alongside
      // the form"。C-2106-NEW1。旧 -50 は誤り)。
      // (次のストックで再抽選。撃墜されたストックでは再発動しない。)
      if (f.charId === "sephiroth") {
        f.winged = false;
        f.wingPoints = 0;
        f.wingedUsedThisStock = true;
        f.wingedActivationPct = 0;
      }
      state.shake = 1;
      state.shakeKind = "large";
      const koT = f.stocks === 0 ? 1.0 : 0.6;
      state.koZoom = { x: f.x + f.w / 2, y: f.y + f.h / 2, t: koT, t0: koT };
      // 下ブラスト KO シネマティック (DOWN-KO-CINE): 下へ落下しての撃墜だけ
      // 立てる (横・上ブラストでは立たない)。t = 1.0 秒。UI がズームイン +
      // スロー + 落下残像で CG 風の演出を出す。決着 KO でも立つ (finishing の
      // slowmoT=1.0 とは別に、演出用の位置・被害者を残す)。f はまだ撃墜位置に
      // いる (スポーンへのテレポートはこの後)。下ブラストの判定は上の KO 条件
      // (f.y > bb) と同じ式。
      if (f.y > bb) {
        state.downKoCine = { x: f.x + f.w / 2, y: f.y + f.h / 2, t: 1.0, t0: 1.0, victimId: f.id };
      }
      if (f.stocks <= 0 && !state.training) {
        f.respawn = 0;
        // S-NEW24: 3〜4人乱闘では脱落しても試合は続く。残り 1 人になった
        // ときだけ決着する。脱落者は eliminated にしてシミュレーション・
        // 描画・カメラから外す (2人対戦では従来通り即決着)。
        const alive = state.fighters.filter((o) => o.stocks > 0);
        // N-TEAM-END: チーム戦では「残り1人」ではなく「残り1チーム」で決着する
        // (本家 SmashWiki「Stock」: チームが全ストックを失った時点でそのチームの
        // 負け・相手チームの勝ち。Share Stock がある間は復活できるため、ここで
        // 見るのは「生きているチームが1つだけ」であること。味方が生きていれば
        // 脱落者は eliminated になり、Share Stock で復活できる)。
        const aliveTeams = new Set(alive.filter((o) => o.team >= 0).map((o) => o.team));
        const teamFinished = state.teamMode && aliveTeams.size <= 1;
        if (state.fighters.length > 2 && alive.length > 1 && !teamFinished) {
          f.eliminated = true;
          // S-NEW24-B: 脱落したティックを覚える。同ティックで全員が最終ストックを
          // 失った場合のサドンデス参加判定 (startSuddenDeathFromSimultaneousKO) で使う。
          f.eliminatedFrame = state.frame;
        } else if (state.finishing <= 0 && !state.over) {
          state.finishing = 1.0;
          state.finishingFrame = state.frame;
          state.slowmoT = 1.0;
          // N-TEAM-END: チーム戦の勝者は生き残ったチームの先頭のファイター
          // (fighterAfterFighterGone の離脱時決着と同じ決め方)。チームなし
          // (FFA) は従来通り残り1人。両チーム同時全滅は上の同時KOガードが
          // 先にサドンデスへ回すため、ここには来ない想定 (来た場合は従来の
          // フォールバックと同じ)。
          state.winner = state.teamMode && alive.length > 0 ? alive[0].id : alive.length === 1 ? alive[0].id : (f.id === 1 ? 2 : 1);
        }
      } else {
        // S-NEW25: 練習モードは無限ストック (撃墜されても 99 に戻して復活する)。
        if (state.training) f.stocks = 99;
        const spawn = state.matchSpawns?.[f.id - 1] ?? stage.spawns[f.id - 1];
        f.x = spawn.x;
        f.y = spawn.y - f.h;
        f.vx = 0;
        f.vy = 0;
        // R-1906-NEW11: スーパーサドンデスの復活時ダメージ。縮小開始前
        // (通常相) は 0%、縮小開始後はサドンデスと同じ 300% (体力制は HP 1)。
        f.damage = state.superSuddenActive ? (state.staminaHp > 0 ? state.staminaHp - 1 : 300) : 0;
        // 復活までの時間 (CAMERA §33 / C10): Star KO は約 2 秒 (最長)、Screen KO はそれより速く、
        // ブラスト KO は 1.0 秒 (従来通り)。本家: Screen KO は Star KO より速い。
        f.respawn = koKind === "star" ? 2.0 : koKind === "screen" ? 1.2 : 1.0;
        // 復活無敵はここではセットしない (S-C4 修正): 復活待ちの間に減り続けると
        // Star KO では復活時点で 0F になる。復活完了時 (下の respawn 処理) でセットする。
        f.grounded = false;
        f.groundPlatform = -1;
        f.fastFall = false;
        f.landingLag = 0;
        f.dropThrough = 0;
        f.jumpsLeft = maxAirJumps(f);
        f.upBUsed = false;
        f.sideBLocked = false;
        // セフィロス: ため・スフィア・オクタスラッシュの状態をリセットする。
        f.flareCharging = false; f.flareChargeF = 0;
        f.shadowFlareCharging = false; f.shadowFlareChargeF = 0;
        f.octaslash = false;
        f.shadowFlareSpheres = [];
        f.shadowFlareSurgeAt = -1;
        // R.O.B.: ビームため・ジャイロ・燃料・アームローターの状態をリセットする。
        f.robBeamT = 0;
        f.gyroCharging = false; f.gyroChargeF = 0; f.gyroPreChargeT = 0;
        f.heldGyroOf = null; f.heldGyroCharge = 0;
        f.robFuel = 1;
        f.armRotorMash = 0;
        // クロム: フレアブレードのため・向き変更の状態をリセットする。
        f.chromFlareChargeF = 0;
        f.chromFlareCharging = false; f.chromFlarePreChargeT = 0;
        f.chromFlareTurnT = 0; f.chromFlareTurnCd = 0;
        // リトル・マック: KOゲージ・ストレートラッシュのため・ジョルト使用回数をリセットする。
        f.koGauge = 0; f.koGaugeMaxT = 0;
        // ジョーカー: KO でアルセーヌ・反逆ゲージ・呪いをリセットする (本家)。
        f.rebelGauge = 0; f.arsene = false; f.arseneT = 0;
        f.eihaT = 0; f.eihaTickT = 0; f.eihaDmgPerTick = 0; f.eihaOwnerId = -1;
        f.macLungeCharging = false; f.macLungeChargeF = 0; f.macLungeFireAtMin = false;
        f.macJoltAirUsed = false;
        f.wallJumpUsed = false;
        f.wallJumps = 0;
        f.airDodgeUsed = false;
        f.capeStallUsed = false;
        f.reflectorStallUsed = false;
        f.devilBlasterStallUsed = false;
        f.hitstun = 0;
        f.crumple = 0;
        f.attack = null;
        f.smashCharge = null;
        f.punchCharging = false;
        f.hammerCharging = false;
        f.hammerCharge = 0;
        f.hammerRecoilT = 0;
        f.punchCharge = 0;
        f.skullCharging = false;
        f.skullCharge = 0;
        // チャージのリセット (NEW_CHARS N10/N9): サムスのチャージショットと
        // マルスのシールドブレイカーのためは撃墜 (リスポーン) で失われる。
        f.samusCharging = false;
        f.samusCharge = 0;
        f.samusBallT = 0;
        // マリオの F.L.U.D.D. のためも撃墜で失われる (C-MA1)。復活台もリセットする。
        f.fluddCharging = false;
        f.fluddCharge = 0;
        f.platformT = 0;
        f.platformWaited = 0;
        f.shieldBreakerCharging = false;
        f.shieldBreakerCharge = 0;
        f.djArmor = 0;
        f.djArmorT = 0;
        f.eggRoll = null;
        f.eggHops = 0;
        f.helpless = false;
        f.ledge = null;
        f.ledgeGrabs = 0;
        f.ledgeRegrabs = 0;
        f.ledgeGrabbed = false;
        f.grabImmune = 0;
        f.diFlashT = 0;
        f.jumpSquat = 0;
        f.pendingAerial = null;
        f.dodge = null;
        f.staleQueue = [];
        f.techBuffer = 0;
        f.techLockout = 0;
        f.techFlash = 0;
        f.techLockT = 0;
        f.techKind = null;
        // C-A2/C-A3/C-A4/T-7: テザー・滞空・つかみ種別・ジャブ・ロック回数をリセット。
        f.tether = null;
        f.tetherUsed = 0;
        f.danceStallUsed = false;
        f.grabKind = null;
        f.jabLocks = 0;
        f.meteorSlam = false;
        f.diPending = false;
        f.sdiTick = 0;
        f.sdiDir = -1;
        f.sdiReadyAt = 0;
        f.sdiBlocked = false;
        f.asdiPending = false;
        f.sdiHitCount = 0;
        f.sdiFreeT = 0;
        f.ceilingSdiUsed = false;
        f.armor = null;
        f.commandGrab = null;
        f.cmdHistory = [];
        f.crouchDashT = 0;
        f.cmdHoldAt = -1;
        f.grabBufferedThrow = false;
        f.cmdSpecialHoldAt = -1;
        f.crouchT = 0;
        f.landCrouchT = 0;
        // 怒り (本家 §14-9): 1 ストックに 1 回。新しいストックでは使い切りも解除する。
        f.rage = false;
        f.rageUsed = false;
        f.rageTaken = 0;
        f.rageMissed = 0;
        // スティーブ (本家 §4 / STEVE_BENCH (b)-4): KO されても素材は保持する。
        // 鉄だけ 3 未満なら 3 に補充する。ツールは木に戻り、採掘の進行位置は
        // リセットされる (本家通り)。トロッコ・エリトラ・捕獲も解除する。
        f.steveMats.iron = Math.max(f.steveMats.iron, 3);
        f.steveTool = { tier: "wood", durability: 100 };
        f.steveElytraT = 0;
        f.steveElytraDir = null;
        f.steveRiding = false;
        f.steveFreefall = false;
        f.steveMineIdx = 0;
        f.cartCaptive = null;
        f.steveBlockLock = 0;
        for (const c of state.steveCarts) {
          if (c.rider === state.fighters.indexOf(f)) c.rider = null;
          if (c.captive === state.fighters.indexOf(f)) c.captive = null;
        }
        f.balloonT = 0;
        f.balloonBoost = 1;
        f.footstoolT = 0;
        f.footstools = 0;
        f.footstoolLockout = 0;
        f.tumble = false;
        f.tumbleT = 0;
        f.dodgeStreak = 0;
        f.dodgeLastT = -999;
        f.grabStartup = 0;
        f.grabbedBy = null;
        f.grabbing = null;
        f.swallowed = null;
        f.swallowing = null;
        f.lastHitBy = null;
        for (const o of state.fighters) {
          if (o.grabbing === f.id) o.grabbing = null;
          if (o.swallowing === f.id) o.swallowing = null;
          if (o.commandGrab?.target === f.id) o.commandGrab = null;
        }
        // 王冠を持って撃墜されたら落とす (復活地点に落ちる。簡略化)。
        if (f.heldCrownOf != null) dropHeldCrown(state, f);
        if (f.heldGyroOf != null) dropHeldGyro(state, f);
        if (f.heldBombOf != null) dropHeldBomb(state, f);
        // クルールの新しいストックでは王冠は頭に戻る。場にあった自分の王冠
        // (飛び道具・落とし物・他人の手持ち) は消える。
        if (f.charId === "krool") {
          f.crown = "head";
          f.crownRespawnT = 0;
          state.projectiles = state.projectiles.filter((p) => !(p.kind === "crown" && (p.crownOwner ?? p.owner) === f.id));
          state.crownItems = state.crownItems.filter((it) => it.ownerId !== f.id);
          for (const o of state.fighters) if (o.heldCrownOf === f.id) o.heldCrownOf = null;
          // R.O.B.: 撃墜されたファイターのジャイロも消す (王冠と同型。復活時は
          // 新しいジャイロをため直す。本家は残るが、1 個制限の詰まりを避けるため)。
          state.gyroItems = state.gyroItems.filter((it) => it.ownerId !== f.id);
          for (const o of state.fighters) if (o.heldGyroOf === f.id) { o.heldGyroOf = null; o.heldGyroCharge = 0; }
        }
      }
    }

    syncEdges(f, input);
    // ONL-NEW-8: 攻撃を出した回数の確定 (上の atkBefore との参照比較)。
    if (f.attack && f.attack !== atkBefore) {
      f.attacksThrown += 1;
      // N-RESULT-MISSING: 最長無攻撃時間。前回の攻撃開始からの間隔を記録する
      // (投げ・パンメルは attacksThrown に含まないため、ここでも数えない)。
      const noAtkGap = state.fightTime - (f.lastAttackAt ?? 0);
      if (noAtkGap > (f.longestNoAttack ?? 0)) f.longestNoAttack = noAtkGap;
      f.lastAttackAt = state.fightTime;
    }
  }

  // 体の押し出し (本家: 地上で体が重なると横に押し合う。196K バグ2)。
  // 従来はファイター同士の体の当たり判定がなく、歩いてすり抜けて同じ位置に
  // 立てたため、マルスとファルコンが一体化して見えた。地上で両者とも生きて
  // いて、つかみ・運び・崖・ダウン・埋まり中でない場合だけ、重なりを半分ずつ
  // 横に解消する。空中では押し出さない (コンボを壊さない。本家も空中の
  // 押し出しは地上ほど強くない)。S-NEW24: 3〜4人乱闘では全ペアで判定する
  // (2人なら従来通り 1 ペア)。
  {
    for (let pi = 0; pi < state.fighters.length; pi++) for (let pj = pi + 1; pj < state.fighters.length; pj++) {
    const pa = state.fighters[pi], pb = state.fighters[pj];
    if (pa && pb) {
      const solid = (f: FighterState) =>
        f.stocks > 0 && f.respawn <= 0 && f.grounded && !f.ledge &&
        f.grabbedBy == null && f.swallowed == null && f.grabbing == null &&
        f.throwAnim == null && !f.cargo && f.commandGrab?.target == null &&
        f.downed <= 0 && f.buried <= 0 && f.crumple <= 0;
      if (solid(pa) && solid(pb)) {
        const ox = Math.min(pa.x + pa.w, pb.x + pb.w) - Math.max(pa.x, pb.x);
        const oy = Math.min(pa.y + pa.h, pb.y + pb.h) - Math.max(pa.y, pb.y);
        if (ox > 0 && oy > 0) {
          const push = ox / 2;
          const aLeft = pa.x + pa.w / 2 < pb.x + pb.w / 2;
          if (aLeft) { pa.x -= push; pb.x += push; } else { pa.x += push; pb.x -= push; }
        }
      }
    }
    }
  }

  updateProjectiles(state);
  // 王冠の落とし物 (本家 Crownerang): 落下・着地・拾う・12 秒で頭に戻る・崖外で消滅。
  updateCrownItems(state);
  updateGyroItems(state);
  updateBombItems(state);
  // スティーブの設置物 (本家 §1-§4): トロッコ・TNT・ブロック・作業台の更新。
  updateSteveEntities(state, inputs);

  // 虫眼鏡ダメージ (CAMERA §33 / C3): 画面外 (カメラ境界の外) にいる間ダメージを受ける。
  // N-0906-F2: 本家 Magnifying-Glass Damage は 1%/秒で、1v1 のときだけ 1.2%/tick。
  // tick の長さは記事だけでは決め手がないため、現行の STEP 換算 (1.2%/秒・1.0%/秒) を維持する。
  // カメラ式は UI と同じ (2人の中点・距離ズーム・クランプ)。150% で止まる (本家)。
  // 復活中・ストック 0・決着後・カウントダウン中は対象外。
  if (!state.over && state.finishing <= 0 && state.countdown <= 0) {
    // S-NEW24: 3〜4人乱闘では生きている全員の重心と最大ペア距離で見る
    // (脱落者は除外)。2人なら従来通り 2 人の中点・距離と一致する。
    const live = state.fighters.filter((o) => o.stocks > 0 && !o.eliminated);
    const lmx = live.reduce((s, o) => s + o.x + o.w / 2, 0) / Math.max(1, live.length);
    const lmy = live.reduce((s, o) => s + o.y + o.h / 2, 0) / Math.max(1, live.length);
    let ldist = 0;
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++)
      ldist = Math.max(ldist, Math.hypot(live[i].x - live[j].x, (live[i].y - live[j].y) * 0.7));
    const lscale = Math.min(1.45, Math.max(0.95, 1.38 - ldist * 0.0004));
    const lcamX = Math.min(960, Math.max(320, lmx));
    const lcamY = Math.min(460, Math.max(280, lmy));
    const halfW = 640 / lscale, halfH = 360 / lscale;
    // N-0906-F2: 1v1 は 1.2%/秒、3〜4人乱闘は 1.0%/秒 (本家 Magnifying-Glass Damage)。
    const loupeRate = state.fighters.length === 2 ? 1.2 : 1.0;
    for (const f of state.fighters) {
      if (f.stocks <= 0 || f.respawn > 0 || f.damage >= 150) continue;
      const ccx = f.x + f.w / 2, ccy = f.y + f.h / 2;
      const off = ccx < lcamX - halfW || ccx > lcamX + halfW || ccy < lcamY - halfH || ccy > lcamY + halfH;
      if (off) {
        // tempo P1-4: 虫眼鏡ダメージを与／被ダメに帰属させる (最後に当てた人へ)。
        // 150% の上限で削られた分は加算しない (実際の蓄積増分だけを数える)。
        const before = f.damage;
        f.damage = Math.min(150, f.damage + loupeRate * STEP);
        const applied = f.damage - before;
        if (applied > 0) {
          f.taken += applied;
          const hitter = f.lastHitBy != null && f.lastHitBy !== f.id
            ? state.fighters.find((o) => o.id === f.lastHitBy)
            : null;
          if (hitter) hitter.dealt += applied;
          if (hitter) hitter.dealtRaw += applied;
        }
      }
    }
  }

  // ---- サドンデス (制限時間切れ) ----
  // 時間切れの勝敗判定 (S-1106-NEW15。本家 SmashWiki「Timeout」: ストックが多い方が
  // 勝ち。ストックが同じなら蓄積%が少ない方が勝ち。%まで同じときだけサドンデス。
  // 旧 S-SD6 の「ストック数のみで決まり、ダメージ差は大会の慣例」という理解は
  // 誤りだったため、%判定を追加する。fix-check の S-SD6 期待値 (同ストックは
  // ダメージ差があってもサドンデス) は旧理解のもので、#28候補として記録する)。
  // 勝者が決まれば決着 KO と同じ 1 秒の間 (finishing + slowmo) を置いて "GAME!" になる。
  // timeoutWin は UI の「時間切れ」表示用。
  // S-2106-15: スーパーサドンデス中は時間切れでサドンデスへ移行しない (試合を続ける。
  // 勝敗は通常のストック切れで決まる)。
  if (!state.over && state.finishing <= 0 && state.timeLimit > 0 && !state.suddenDeath && !state.superSudden && state.fightTime >= state.timeLimit) {
    // S-NEW24: 3〜4人乱闘でも同じ (最多ストックが 1 人だけならその人の勝ち。
    // 並んだら%で決め、%まで並んだらサドンデス。本家は同点 1 位の人だけが
    // サドンデスに参加するが、xcord では残り全員が参加する (既知の差異。
    // S-NEW24 残課題))。
    // N-TEAM-END: チーム戦ではチームのストック合計で決める (本家 SmashWiki
    // 「Stock」: 制限時間付きは残りストック最多のチームの勝ち。同点なら合計
    // ダメージの少ないチームの勝ち。勝者は最多チームの中で最多ストックのメンバー
    // (同点なら%の少ない方))。
    let leader: FighterState | null = null;
    if (state.teamMode) {
      const teamTotals = new Map<number, number>();
      const teamDamage = new Map<number, number>();
      for (const o of state.fighters) {
        if (o.team < 0) continue;
        teamTotals.set(o.team, (teamTotals.get(o.team) ?? 0) + o.stocks);
        teamDamage.set(o.team, (teamDamage.get(o.team) ?? 0) + o.damage);
      }
      if (teamTotals.size > 0) {
        const maxTotal = Math.max(...teamTotals.values());
        const topTeams = [...teamTotals.entries()].filter(([, t]) => t === maxTotal).map(([team]) => team);
        // S-1106-NEW15: ストック合計が並んだチームは合計ダメージの少ない方が勝ち。
        // 合計ダメージまで同じならサドンデス (leader = null のまま)。
        let winTeam: number | null = null;
        if (topTeams.length === 1) winTeam = topTeams[0];
        else {
          const minDmg = Math.min(...topTeams.map((t) => teamDamage.get(t) ?? 0));
          const dmgWinners = topTeams.filter((t) => (teamDamage.get(t) ?? 0) === minDmg);
          if (dmgWinners.length === 1) winTeam = dmgWinners[0];
        }
        if (winTeam != null) {
          const members = state.fighters.filter((o) => o.team === winTeam);
          if (members.length > 0) leader = members.reduce((best, o) => (o.stocks > best.stocks || (o.stocks === best.stocks && o.damage < best.damage) ? o : best), members[0]);
        }
      }
    } else {
      const maxStocks = Math.max(...state.fighters.map((o) => o.stocks));
      const leaders = state.fighters.filter((o) => o.stocks === maxStocks);
      if (leaders.length === 1) leader = leaders[0];
      else {
        // S-1106-NEW15: ストック同数なら蓄積%の少ない方が勝ち (本家 SmashWiki
        // 「Timeout」)。%まで同じときだけサドンデス (leader = null のまま)。
        const minDmg = Math.min(...leaders.map((o) => o.damage));
        const dmgWinners = leaders.filter((o) => o.damage === minDmg);
        leader = dmgWinners.length === 1 ? dmgWinners[0] : null;
      }
    }
    if (leader) {
      state.winner = leader.id;
      state.timeoutWin = true;
      state.finishing = 1.0;
      state.finishingFrame = state.frame;
      state.slowmoT = 1.0;
    } else {
      state.suddenDeath = true;
      // R-1906-NEW1: サドンデス参加者を記録する (ストックが残っている者)。
      state.suddenDeathParticipants = state.fighters.filter((f) => f.stocks > 0).map((f) => f.id);
      state.suddenDeathT = 0;
      // ブラストゾーンはここから徐々に縮む (下のスクリーンシュリンクで 1.0 → 0.72)。
      // ブラストラインは 75F 遅れて縮み始める (C-NEW-8)。
      state.blastScale = 1;
      state.blastLineScale = 1;
      state.bobOmbNextT = SUDDEN_DEATH_BOBOMB_FIRST_S;
      // S-SD5: サドンデスでは全員が 1 ストック・300% になる (本家: 1 ストック勝負。
      // 先に当てた方が勝ち)。ストックを 1 にしないと、サドンデス中の撃墜で復活して
      // 試合が続いてしまう。
      // S-0306-NEW17: 体力制 (スタミナ) では 300% ではなく全員 HP 1 (damage =
      // staminaHp - 1) でサドンデスに入る (本家 SmashWiki「Sudden Death」)。
      // サドンデス中の体力制 KO も有効 (下の体力制ブロックの suddenDeath 除外を外す)。
      for (const f of state.fighters) {
        if (f.stocks > 0) { f.damage = state.staminaHp > 0 ? state.staminaHp - 1 : 300; f.stocks = 1; }
      }
      state.shake = 1;
      state.shakeKind = "large";
    }
  }
  // R-1906-NEW11: スーパーサドンデスの本格化 (本家 Rules「Super Sudden Death」)。
  // 開始時は通常の試合として始まり、生き残り全員のストックが 1 になった
  // ときに縮小が始まる (全員 300%・1 ストックにし、縮小タイマーを開始)。
  // 開始時ダメージが 0% かどうかの直接出典は未確認。
  if (state.superSudden && !state.superSuddenActive && !state.over && state.finishing <= 0 && state.countdown <= 0) {
    const alive = state.fighters.filter((f) => !f.eliminated && f.stocks > 0);
    if (alive.length > 0 && alive.every((f) => f.stocks === 1)) {
      state.superSuddenActive = true;
      state.suddenDeathT = 0;
      state.blastScale = 1;
      state.blastLineScale = 1;
      state.bobOmbNextT = SUDDEN_DEATH_BOBOMB_FIRST_S;
      for (const f of alive) {
        f.damage = state.staminaHp > 0 ? state.staminaHp - 1 : 300;
        f.stocks = 1;
      }
      state.shake = 1;
      state.shakeKind = "large";
    }
  }
  // サドンデスの進行: スクリーンシュリンク + ボブ-omb (本家 §3 / CAMERA §33)。
  // S-2106-15: スーパーサドンデスでも同じ進行を走らせる (R-1906-NEW11:
  // 縮小開始後から。開始時は通常の試合のため走らせない)。
  // 縮小・ボム兵はスーパーサドンデスのときだけトグルで止められる。
  if ((state.suddenDeath || state.superSuddenActive) && !state.over && state.finishing <= 0) {
    state.suddenDeathT += STEP;
    // スクリーンシュリンク (CAMERA §33 / C17 / S-NEW27): 本家は 660F (11 秒)
    // でズーム完了 (SmashWiki「Squid Sisters」: カメラのズームは 660F、
    // ブラストラインは 75F 遅れて縮む。サドンデスも同じ値を使う)。
    // 旧は xcord のステージ幅に合わせて 6 秒に短縮していたが、ボブ-omb の
    // 初回 25 秒 (= 11 + 14) とも整合するため 11 秒にする。
    // ブラストラインは 75F (1.25 秒) 遅れて縮み始める (C-NEW-8)。735F で 0.72 に到達。
    // カメラ側も blastScale に連動してズームインする (UI の Screen Shrink)。
    if (!state.superSuddenActive || state.superSuddenShrink) {
      state.blastScale = Math.max(0.72, 1 - 0.28 * Math.min(1, state.suddenDeathT / 11));
      state.blastLineScale = Math.max(0.72, 1 - 0.28 * Math.min(1, Math.max(0, state.suddenDeathT - 75 / 60) / 11));
    }
    // ボブ-omb: 本家 Ultimate はズーム完了 (660F = 11 秒) + 14 秒後 (開始 25 秒) に初落下し、以後 5 秒ごと (本家は繰り返し落下)。
    if ((!state.superSuddenActive || state.superSuddenBobombs) && state.suddenDeathT >= state.bobOmbNextT) {
      state.bobOmbNextT += 5;
      state.bobOmbSpawned = true;
      if (!state.bobOmb) {
        const main = mainPlatform(state);
        const bx = main.x + 80 + ((state.frame * 7919) % Math.max(1, main.w - 160));
        state.bobOmb = { x: bx, y: -60, vy: 0 };
      }
    }
    if (state.bobOmb) {
      const b = state.bobOmb;
      b.vy += GRAVITY * STEP;
      b.y += b.vy * STEP;
      const main = mainPlatform(state);
      if (b.y >= main.y && b.x >= main.x && b.x <= main.x + main.w) {
        explodeBobOmb(state, b);
        state.bobOmb = null;
      } else if (b.y > 1200) {
        // ステージを外れて落下した (爆発しない)
        state.bobOmb = null;
      }
    }
  }

  // ステージの環境効果 (風・コンベア)。カウントダウン中はここまで来ない
  // (上の early return) ため、カウントダウン中にファイターは流されない。
  applyStageEffects(state);

  state.hitEvents.length = Math.min(state.hitEvents.length, 12);

  // S-0306-NEW19: コンボカウンタのリセット。相手が行動可能になって着地したら
  // (ヒットストゥン 0・タンブルなし・地上)、または復活・脱落したらコンボ終了。
  // ふっとばし中 (タンブル中・空中) はコンボが続いているものとして維持する。
  for (const f of state.fighters) {
    if (f.comboHits <= 0) continue;
    const v = state.fighters.find((o) => o.id === f.comboVictimId);
    if (!v || v.eliminated || v.respawn > 0 || (v.hitstun <= 0 && !v.tumble && v.grounded)) {
      f.comboHits = 0;
      f.comboDamage = 0;
    }
  }

  // ---- 体力制 (O-HP) ----
  // HP を damage と同期し (復活時の damage=0 リセットも含む)、HP が 0 に
  // なったら撃墜する。場外 KO ブロック (仕様ラウンドの範囲) は直接触らない
  // ため、ブラスト左端の外へ送って既存の場外 KO 経路で撃墜させる
  // (次のティックの場外 KO ブロックで stocks-1・復活まで処理される)。
  // 同時 KO の場合 (このティックに決着が付いた) は本家 §42 通りサドンデスへ。
  // S-0306-NEW17: サドンデス中も体力制 KO をする (本家: 体力制サドンデスは
  // 全員 HP 1 で、先に当てた方が勝ち)。サドンデス開始時に damage を
  // staminaHp - 1 にするため、HP 1 の状態から 1 ヒットで HP 0 になり撃墜される。
  if (state.staminaHp > 0 && !state.over) {
    const st = getStage(state.stageId);
    const bs = state.blastLineScale;
    const bcx = st.width / 2;
    const bl = bcx + (st.blast.left - bcx) * bs;
    for (const f of state.fighters) {
      f.hp = Math.max(0, state.staminaHp - f.damage);
      if (f.hp > 0 || f.stocks <= 0 || f.respawn > 0) continue;
      if (state.finishing > 0) {
        // このティックに決着が付いた同時 KO ならサドンデスへ (本家 §42)。
        // それ以外 (決着後 1 秒の finishing 中) は % 制と同じく場外 KO 無効。
        if (state.finishingFrame === state.frame && f.stocks <= 1) {
          startSuddenDeathFromSimultaneousKO(state, f);
        }
        continue;
      }
      f.x = bl - f.w - 1;
      f.vx = -1000;
      f.vy = 0;
    }
  }

  // S-NEW25: 練習モードのダメージ固定 (Fixed Damage)。ダミーの蓄積%を
  // 設定値に戻す (被弾・復活時のリセットもここで吸収する)。
  if (state.training && state.trainingFixedDamage) {
    for (const f of state.fighters) {
      if (f.dummy) f.damage = state.trainingDamage ?? 0;
    }
  }
}

/**
 * 実時間を固定ステップに分割して進める。
 * @param dtMs 前フレームからの経過ミリ秒 (タブ復帰時などの巨大な値は丸める)
 * @returns 実行したステップ数
 */
export function stepMatch(state: MatchState, dtMs: number, inputs: FighterInput[], maxSteps = 6): number {
  if (state.over) return 0;
  if (state.slowmoT > 0) state.slowmoT = Math.max(0, state.slowmoT - dtMs / 1000);
  const scale = state.slowmoT > 0 ? 0.35 : 1;
  // tempo P0-2: dt クランプを 120ms → 250ms に緩める。可変 cap だけでは
  // 2FPS 時の決着が 5.00 秒止まりになる (1 呼び出し 500ms のうち 120ms しか
  // 進まないため)。250ms でも 1 呼び出しの進行は cap 24 ティック (200ms) で
  // 頭打ちされ、余りは stepRemainder に残って後で追いつくため、タブ復帰時の
  // 暴走にはならない。60FPS・10FPS ではクランプに届かないため変化なし。
  const clamped = (Math.max(0, Math.min(250, dtMs)) / 1000) * scale;
  // tempo P0-1/P0-2: 端数時間のアキュムレータ＋可変 maxSteps。
  // 旧: remaining は局所変数で、STEP 未満の端数は毎呼び出し切り捨てられていた。
  // スロー中 (0.35倍) は 60FPS の 1 フレームが 5.83ms < STEP 8.33ms のため
  // 0 ティック進まず、KO ごとに約 1.35 秒の完全静止になっていた。
  // 端数を state.stepRemainder に持ち越し、maxSteps は dt に応じて
  // 6〜24 まで可変にする (低 FPS 時の 0.1 倍速を緩和。上限 24 は
  // タブ復帰時の暴走防止)。
  const cap = Math.min(24, Math.max(maxSteps, Math.ceil(clamped / STEP)));
  let remaining = (state.stepRemainder ?? 0) + clamped;
  let steps = 0;
  while (remaining >= STEP && steps < cap) {
    tickOnce(state, inputs);
    remaining -= STEP;
    steps += 1;
    if (state.over) break;
  }
  state.stepRemainder = remaining;
  // リプレイ記録 (138): 入力ペア＋進んだティック数を append する。
  // 0 ティック進まなかった呼び出しは再現に寄与しないため記録しない。
  // 入力はコピーする (呼び出し側が同じオブジェクトを使い回すため)。
  // N-REPLAY-ONL2-2: リプレイ記録は 2〜8 人対戦 (練習モードは記録しない。
  // 2人対戦は入力ペア {a, b} の形 (後方互換)、3人以上は {inputs} の形)。
  if (state.recording && steps > 0) {
    if (inputs.length === 2) {
      state.replayFrames.push({ a: { ...inputs[0] }, b: { ...inputs[1] }, n: steps });
    } else if (inputs.length >= 3) {
      state.replayFrames.push({ inputs: inputs.map((inp) => ({ ...inp })), n: steps });
    }
  }
  return steps;
}

/** 描画側でイベントを消費する (多重表示を防ぐ)。受け身 (techs) もここで返す。
    UI は ev.techs を読んで受け身の演出 (フラッシュ等) を描く。f.techFlash /
    f.techKind でも同じ情報が読める。 */
export function drainEvents(state: MatchState): { hits: HitEvent[]; kos: KoEvent[]; breaks: ShieldBreakEvent[]; techs: TechEvent[]; crowd: CrowdEvent[] } {
  const hits = state.hitEvents.slice();
  const kos = state.koEvents.slice();
  const breaks = state.shieldBreaks.slice();
  const techs = state.techEvents.slice();
  state.hitEvents.length = 0;
  state.koEvents.length = 0;
  state.shieldBreaks.length = 0;
  state.techEvents.length = 0;
  // ---- R-1706-NEW2: 観客の反応 (本家 SmashWiki「Crowd」) ----
  // サドンデス中は観客は無音 (V-0906-NEW2)。試合中 (カウントダウン終了後・
  // 決着前) かつサドンデス中でないときにだけ出す。KO 時の歓声は UI 側の
  // 既存処理のまま (ここでは出さない)。反応同士は全体で 6 秒のクールダウン
  // (本家は節目にだけ反応する。連発しない)。
  const crowd: CrowdEvent[] = [];
  if (!state.crowd) {
    state.crowd = { goCheered: false, lastCrowdAt: -1e9, ledgePrev: [], launched: [], prevDamage: [], highDmgAt: [], behind: [], behindAt: [] };
  }
  const cb = state.crowd;
  const t = state.fightTime;
  const live = !state.over && state.countdown <= 0 && !state.suddenDeath;
  const crowdCdOk = (): boolean => t - cb.lastCrowdAt >= 6;
  // GO! 直後の歓声 (試合開始時。サドンデス再開には goTimer が立たないため出ない)。
  if (live && !cb.goCheered && state.goTimer > 0) {
    cb.goCheered = true;
    crowd.push({ kind: "cheer", reason: "go" });
    cb.lastCrowdAt = t;
  }
  // 崖際への生還のどよめき: 吹っ飛ばされて場外に出た後、崖をつかんだ瞬間。
  // 場外フラグは「メイン足場の横端より外 or 足場より下にいて、ふっとび中
  // (launchSpeed > 0 or ヒットストゥン中)」のときに立てる。着地・復活・
  // 崖つかみで消える。歩いて崖から出ただけでは立たない。
  const plats = state.platforms;
  const main = plats != null && plats.length > 0 ? mainPlatform(state) : null;
  for (let i = 0; i < state.fighters.length; i++) {
    const f = state.fighters[i];
    if (main != null) {
      const cx = f.x + f.w / 2;
      const offstage = cx < main.x - 10 || cx > main.x + main.w + 10 || f.y > main.y + 120;
      if (!f.grounded && offstage && (f.launchSpeed > 0 || f.hitstun > 0)) cb.launched[i] = true;
      if (f.grounded || f.respawn > 0) cb.launched[i] = false;
    }
    const ledgeNow = f.ledge != null;
    if (ledgeNow && !cb.ledgePrev[i]) {
      if (cb.launched[i] === true && !f.isCpu && live && crowdCdOk()) {
        crowd.push({ kind: "gasp", reason: "ledge" });
        cb.lastCrowdAt = t;
      }
      cb.launched[i] = false;
    }
    cb.ledgePrev[i] = ledgeNow;
    // 高ダメージ到達の立ち上がり検出用 (毎ステップ更新)。
    const prevDmg = cb.prevDamage[i] ?? 0;
    if (live && !f.isCpu && f.stocks > 0 && f.respawn <= 0 && prevDmg < 100 && f.damage >= 100 && t - (cb.highDmgAt[i] ?? -1e9) >= 20 && crowdCdOk()) {
      crowd.push({ kind: "cheer", reason: "high-damage" });
      cb.lastCrowdAt = t;
      cb.highDmgAt[i] = t;
    }
    cb.prevDamage[i] = f.damage;
  }
  // 複数人への強力な攻撃の大歓声: 1ステップ内で同じ攻撃者が2人以上に当てた
  // (合計 15% 以上)、または同じ攻撃者が同時に2人以上をKOした (KOはヒットと
  // 別ステップで起きることもあるため kos だけでも判定する)。
  if (live) {
    let big = false;
    const multi: { attacker: number; victims: number[]; dmg: number }[] = [];
    for (const h of hits) {
      // 自分へのヒット (自傷) は複数人への攻撃ではないため除外する。
      if (h.damage <= 0 || h.attacker === h.victim) continue;
      let g: { attacker: number; victims: number[]; dmg: number } | undefined;
      for (const m of multi) if (m.attacker === h.attacker) { g = m; break; }
      if (!g) { g = { attacker: h.attacker, victims: [], dmg: 0 }; multi.push(g); }
      if (g.victims.indexOf(h.victim) === -1) g.victims.push(h.victim);
      g.dmg += h.damage;
    }
    const koByAttacker: number[] = [];
    // 自滅 (by が自分) は他者を倒した KO ではないため数えない。
    for (const k of kos) if (k.by != null && k.by !== k.fighter) koByAttacker[k.by] = (koByAttacker[k.by] ?? 0) + 1;
    for (const g of multi) {
      const attacker = state.fighters[g.attacker - 1];
      if (!attacker || attacker.isCpu) continue;
      if ((g.victims.length >= 2 && g.dmg >= 15) || (koByAttacker[g.attacker] ?? 0) >= 2) { big = true; break; }
    }
    if (!big) {
      for (let atk = 1; atk < koByAttacker.length; atk++) {
        if ((koByAttacker[atk] ?? 0) < 2) continue;
        const attacker = state.fighters[atk - 1];
        if (!attacker || attacker.isCpu) continue;
        big = true;
        break;
      }
    }
    if (big && crowdCdOk()) {
      crowd.push({ kind: "big", reason: "multi" });
      cb.lastCrowdAt = t;
    }
  }
  // 大きく遅れている時の歓声: 人間プレイヤーが首位よりストック2以上、
  // またはKO数3以上遅れた瞬間。1人あたり 30 秒のクールダウン。
  if (live) {
    let maxStocks = 0;
    let maxKos = 0;
    for (const f of state.fighters) {
      if (f.stocks <= 0) continue;
      if (f.stocks > maxStocks) maxStocks = f.stocks;
      if (f.kos > maxKos) maxKos = f.kos;
    }
    for (let i = 0; i < state.fighters.length; i++) {
      const f = state.fighters[i];
      const isBehind = f.stocks > 0 && (maxStocks - f.stocks >= 2 || maxKos - f.kos >= 3);
      if (isBehind && !cb.behind[i] && !f.isCpu && t - (cb.behindAt[i] ?? -1e9) >= 30 && crowdCdOk()) {
        crowd.push({ kind: "cheer", reason: "behind" });
        cb.lastCrowdAt = t;
        cb.behindAt[i] = t;
      }
      cb.behind[i] = isBehind;
    }
  }
  return { hits, kos, breaks, techs, crowd };
}

// ---- CPU ----
// 難易度で反応速度と攻撃頻度を変える。1-9 の数値レベルにも対応。
export type CpuLevel = "easy" | "normal" | "hard";

const CPU_PROFILE: Record<CpuLevel, { react: number; aggro: number; jumpChance: number; shieldChance: number }> = {
  easy: { react: 0.28, aggro: 0.35, jumpChance: 0.2, shieldChance: 0.05 },
  normal: { react: 0.16, aggro: 0.6, jumpChance: 0.4, shieldChance: 0.18 },
  hard: { react: 0.08, aggro: 0.85, jumpChance: 0.6, shieldChance: 0.35 },
};

type CpuProfile = {
  react: number; aggro: number; jumpChance: number; shieldChance: number;
  dodgeChance: number; specialChance: number;
};

/** CPU の思考モード。人間らしく「攻める／待つ／下がる／守る」を切り替える。 */
type CpuMode = "approach" | "wait" | "retreat" | "defend" | "attack" | "recover" | "edgeguardAir";
type CpuBrain = {
  mode: CpuMode;
  modeUntil: number;
  /** 最後に選んだ行動とその連続回数 (同じ行動の連打を防ぐ) */
  lastAction: "attack" | "special" | "grab" | "none";
  sameStreak: number;
  /** シールドを保持する期限 (反応ゲートが閉じても離さない) */
  shieldUntil: number;
  /** 様子見中の前後ステップ方向 */
  shuffleDir: 1 | -1;
  /** 守りモードで後ろロールするかどうか (モード突入時に決める) */
  defendRoll: boolean;
  /** 守りモードでその場回避 (スポット回避) を使うか (CPU-3。モード突入時に決める) */
  defendSpot: boolean;
  /** 守りモードで意図的な空中回避を使うか (CPU-2。モード突入時に決める) */
  defendAirDodge: boolean;
  /** パリィの試み (CPU-4): 相手の攻撃ごとに 1 回だけ決める。 */
  parryAttempt: boolean;
  /** パリィの判定をした相手の攻撃 (オブジェクト同一性で攻撃ごとを区別)。 */
  parryFor: ActiveAttack | null;
  /** エッジガード中 (CPU-5): 相手が場外で復帰中のとき崖際で攻撃に出る。 */
  edgeguard: boolean;
  /** 崖外エッジガード中 (S-2106-13): 崖外へ出て空中攻撃で迎撃する。 */
  edgeguardAir: boolean;
  /** つかみを開始した時刻 (CPU-9)。投げの判断に使う。 */
  grabAt: number;
  /** つかみ中の投げの方向 (CPU-9)。決めたら保持する。 */
  grabThrowDir: "f" | "b" | "u" | "d" | null;
  /** つかみ中のパンメル回数 (CPU-9)。 */
  grabPummels: number;
  /** しゃがみを続ける期限 (CPU-10)。様子見中にたまにしゃがむ。 */
  crouchUntil: number;
  /** 最後に攻撃ボタンを押した時刻 (攻めっぱなし防止) */
  lastAttackAt: number;
  /** モード突入時のミス判定 (§37): モードを決めるときに 1 回だけ決め、そのモード中は
      同じ向きを保つ。ティック単位で判定すると向きが 1 tick だけ反転して振り向き
      モーション (0.13 秒の潰れ) が頻発する。低レベルほどミスが多い (Lv1 約 24% → Lv9 約 2%)。 */
  modeKey: CpuMode | null;
  modeMistake: boolean;
  /** 新しい脅威への反応遅延 (§37): 相手の攻撃開始を検知した瞬間に設定され、その間は
      モード切替と守り割り込みだけ遅らせる。サイン波ゲートの置き換え。旧仕様の
      noise = sin(t*3.1 + id*1.7) は周期約 2.03 秒の決定論的な波で、Lv5 では約 27% の
      時間 EMPTY_INPUT を返して棒立ちになっていた。新仕様は「凍らない」: 反応が
      遅れるのはモード切替と守り割り込みだけで、現在の行動は続ける。 */
  decisionDelayUntil: number;
  /** 前ティックに相手の攻撃があったか (攻撃開始エッジの検出用)。 */
  prevFoeAttack: boolean;
  /** 崖の択 (§37): 崖つかまり中に決めて保持する。決めた択を出すまで保持し、出すと消す。 */
  ledgeChoice: "climb" | "attack" | "roll" | "jump" | null;
  /** 崖の択を出す時刻 (それまでは様子見で何もしない)。 */
  ledgeActAt: number;
  /** スマッシュ入力シーケンス (§37): step 0=方向を 1 tick 押す、1=離す 1 tick、
      2=攻撃を出す。はじき＋攻撃の 3 tick の列で、CPU がスマッシュを撃てるようにする。 */
  smashSeq: { dir: "side" | "up" | "down"; step: 0 | 1 | 2 } | null;
  /** 受け身の択 (CPU-13): 受け身の窓で決めて保持する。-1=左転がり、0=その場、1=右転がり、null=未決定。 */
  techDir: -1 | 0 | 1 | null;
  /** 横B・下Bの再使用を許す時刻 (196Z3。無茶な連発を防ぐクールダウン) */
  specialCooldownUntil?: number;
  /** B リバースの実行時刻 (S-2106-14)。空中必殺ワザの発動後に反対方向を出す。 */
  breverseAt?: number;
  /** つかみ・埋まりのもがき (S-2203-02): 最後に暴れ入力を出した時刻 (fightTime)。
      -10 = 未実施。レベルに応じた間隔 (Lv3: 13F、Lv9: 3F) で次の入力を出す。 */
  mashAt: number;
  /** つかみ・埋まりのもがき (S-2203-02): 次に出す暴れ入力の循環添字。 */
  mashIdx: number;
  /** RAR シーケンス (S-2106-14): step 0=反対方向 1 tick、1=ジャンプ＋前進方向。 */
  rarSeq: { step: 0 | 1 } | null;
  /** RAR をこのモードで試したか (S-2106-14)。モードが変わるとリセット。 */
  rarTried: boolean;
};

/** 試合ごとの CPU の思考状態。MatchState をキーにするので試合が終われば破棄される。 */
const cpuBrains = new WeakMap<MatchState, Map<number, CpuBrain>>();
function getCpuBrain(state: MatchState, self: FighterState): CpuBrain {
  let per = cpuBrains.get(state);
  if (!per) { per = new Map(); cpuBrains.set(state, per); }
  let b = per.get(self.id);
  if (!b) {
    b = { mode: "wait", modeUntil: 0, lastAction: "none", sameStreak: 0, shieldUntil: 0, shuffleDir: 1, defendRoll: false, defendSpot: false, defendAirDodge: false, parryAttempt: false, parryFor: null, edgeguard: false, edgeguardAir: false, grabAt: -10, grabThrowDir: null, grabPummels: 0, crouchUntil: 0, lastAttackAt: -10, modeKey: null, modeMistake: false, decisionDelayUntil: 0, prevFoeAttack: false, ledgeChoice: null, ledgeActAt: 0, smashSeq: null, techDir: null, specialCooldownUntil: 0, breverseAt: undefined, rarSeq: null, rarTried: false, mashAt: -10, mashIdx: 0 };
    per.set(self.id, b);
  }
  return b;
}

/** 復帰の着地予測 (§37): 現在の速度 (ドリフトなし) で主足場の高さまで落ちたときの
    x と、そこまでの時間 (秒) を返す。すでに足場より下にいる場合は landed=false と
    して返す (落下だけでは着地できない)。CPU の復帰判断で使う。 */
function predictLanding(state: MatchState, self: FighterState): { x: number; t: number; landed: boolean } {
  const stage = getStage(state.stageId);
  const plat = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
  const ch = getCharacter(self.charId);
  const grav = GRAVITY * ch.gravity;
  const maxFall = MAX_FALL * ch.fallSpeed;
  let vy = self.vy, y = self.y + self.h, x = self.x + self.w / 2;
  let t = 0;
  // すでに足場より下: 落下では戻れない (ジャンプ・上Bが要る)。
  if (y > plat.y) return { x, t: 0, landed: false };
  while (t < 3 && y < plat.y) {
    vy = Math.min(maxFall, vy + grav * STEP);
    y += vy * STEP;
    x += self.vx * STEP;
    t += STEP;
  }
  return { x, t, landed: y >= plat.y };
}

function cpuInputWithProfile(state: MatchState, self: FighterState, p: CpuProfile, t: number, levelNum = 5): FighterInput {
  const foe = state.fighters.find((f) => f.id !== self.id);
  if (!foe || state.over) return EMPTY_INPUT;
  const brain = getCpuBrain(state, self);
  // k = 0 (Lv1) → 1 (Lv9)。判断の速さ・ミスの多さ・守りのうまさをここから決める。
  const k = (levelNum - 1) / 8;
  const pace = 1.35 - 0.6 * k; // モード持続時間の倍率 (低レベルほど長くボーッとする)
  const stage = getStage(state.stageId);
  const cx = self.x + self.w / 2;
  const dx = foe.x + foe.w / 2 - cx;
  const dy = foe.y - self.y;
  const dist = Math.abs(dx);
  const dir = dx > 0 ? 1 : -1;
  const centerX = stage.width / 2;
  const away = Math.abs(cx - centerX) > 520;
  const input: FighterInput = { ...EMPTY_INPUT };

  // ---- つかみ・埋まりのもがき (S-2203-02。本家 SmashWiki「Mash」) ----
  // Lv1-2 の CPU は暴れない。Lv3 は 12〜13F 間隔、Lv9 は 2〜3F 間隔で暴れ入力を
  // 出す。間隔はレベルで線形補間する (Lv3: 13F → Lv9: 3F)。入力は
  // attack→jump→special→left→right を循環させ、毎回新しい入力のエッジに
  // なるようにする (同じ入力を持ち続けると mashInputId が拾わない)。
  // エンジンの暴れクールダウン (同一 1F・同アクション 2F・異アクション 3F) と
  // 整合するよう間隔は 3F 以上にする。つかまれている間は他の思考をしない。
  // Lv1-2 は暴れない: 通常 AI に落とさず空入力で返す (通常 AI の出力が暴れ入力として
  // 流し込まれ、Lv1-2 が実質もがいてしまうのを防ぐ)。
  if ((self.grabbedBy != null || self.buried > 0) && levelNum < 3) return input;
  if ((self.grabbedBy != null || self.buried > 0) && levelNum >= 3) {
    const intervalF = Math.max(2, Math.round(12.5 - (levelNum - 3) * 10 / 6));
    if (t - brain.mashAt >= intervalF / 60) {
      const cycle = ["attack", "jump", "special", "left", "right"] as const;
      const key = cycle[brain.mashIdx % cycle.length];
      input[key] = true;
      brain.mashIdx += 1;
      brain.mashAt = t;
    }
    return input;
  }

  // ---- 復帰は最優先・反応ゲートを通さない (場外でボーッとして死なないように) ----
  // 到達計算 (§37): 旧仕様は「場外にいれば毎ティック jump」を出し続けて二段ジャンプを
  // 即連打消費し、逆に真上に高く吹っ飛ぶと条件を満たさず y>432 になるまで何もしなかった。
  // 新仕様は着地予測で「ドリフトだけで届くか」「跳ぶ必要があるか」を見て、必要なとき
  // だけジャンプ・上Bを使う。
  const platMain = stage.platforms.find((p) => !p.oneWay) ?? stage.platforms[0];
  // 崖つかまり中は復帰しない (崖にいるファイターは足が足場より下にあるため、
  // predictLanding が landed=false を返して willMiss になり、誤って復帰分岐が
  // 発火して崖分岐に届かなくなる。崖つかまりは安全なため復帰の対象外)。
  // ---- ヒットストゥンキャンセルの空中回避 (本家 §1): 吹っ飛びで横ブラストへ
  // 向かっているとき、無方向の空中回避でヒットストゥンを解除し、横の勢いを殺す。
  // 旧仕様の受け身分岐は 260px 以内ならシールドを押し、方向付きの空中回避に
  // なって場外へ 1000px も飛んで自滅した (ヨッシー L1)。ニュートラル回避は
  // その場で止まるため、ステージを飛び越えない。解除後は復帰分岐がジャンプ・
  // 上Bで戻る。受け身の直前 (11F以内) には押さない (受け身が優先される)。
  if (!self.grounded && !self.ledge && self.tumble && self.hitstun > 0 && self.tumbleT >= 40 / 60 && !self.airDodgeUsed) { // 40F: 本家ヒットストゥンキャンセル (旧 13F は早すぎた)
    const tts = timeToSurface(self, state);
    // ブラストまでの時間 (直線近似。バルーンで減速するため実際はもう少し長い)。
    const blastX = self.vx > 0 ? stage.blast.right : stage.blast.left;
    const distToBlast = self.vx > 0 ? blastX - cx : cx - blastX;
    const timeToBlast = Math.abs(self.vx) > 0 ? distToBlast / Math.abs(self.vx) : Infinity;
    // 横に速く飛んでいて、ヒットストゥンが終わる前にブラストへ届く場合だけ回避する。
    if (Math.abs(self.vx) > 300 && timeToBlast < self.hitstun && tts > 11 / 60) {
      input.shield = true; // 無方向 = ニュートラル空中回避 (勢いを殺すだけ)
      brain.techDir = null;
      brain.smashSeq = null;
      // このティックは方向を付けない (復帰分岐のドリフト方向が付くと方向回避に
      // なって 1000px も飛ぶ)。ニュートラル回避だけを出して即返す。
      return input;
    }
  }
  // ---- 受け身 (本家 §5 / T-4): タンブル中に地面・壁が近ければシールドを押す ----
  // 長押し受け身 (T-2) があるため、シールドを押したままにすると着地で受け身が取れる。
  // ヒットストップ中に押した分は T-1 の予約になる。復帰分岐より前に置く
  // (壁受け身で跳ね返ってから復帰するため)。シールドだけを足し、ジャンプ・上Bの
  // 判断は復帰分岐が続けて行う (早期 return にも載る)。
  if (!self.grounded && !self.ledge && (self.tumble || self.hitstun > 0)) {
    // 受け身は衝突の直前 (11F以内) にだけシールドを押す。早すぎるとシールドが
    // 空中回避 (ヒットストゥンキャンセル) になって場外へ飛んで死ぬ: ヨッシーの
    // 空中回避は横 107F・落下せず 1000px も進むため、ステージを飛び越えて
    // 自滅する (2026-11-17 の CPU 復帰プローブで確認)。timeToSurface は主足場の
    // 地面・壁・天井までの時間で、エンジンが空中回避の判定に使うのと同じ関数・
    // 同じ 11F 境界のため、ここで押せば回避にならず受け身の予約になる。
    const tts = timeToSurface(self, state);
    const nearSurface = tts <= 11 / 60;
    // timeToSurface は一方通行の足場の着地も見るため、別途の nearOneWay は不要
    // (旧仕様の 60px マージンはエンジンの受け身判定と一致せず、足場の手前で
    // シールドを押して方向付き空中回避になる原因だった)。
    if (nearSurface) {
      input.shield = true;
      // CPU-13 受け身の択: 相手から離れる方向へ転がる (その場受け身は減らす)。
      // レベル依存の確率で転がりを選ぶ (Lv1 約 40% → Lv9 約 90%)。決めた択は
      // 受け身が取れるまで保持する (毎ティック振り直さない)。方向は関数の最後で
      // 改めて載せる (モードの移動入力で上書きされないように)。スマッシュの入力列は
      // 受け身を優先して消す (吹っ飛び中にスマッシュは出ない)。
      // ただし表面まで 5F より遠いときは転がらない (その場受け身): 11F 以内の
      // 判定でも、漂って足場を外すとシールドが空中回避になり、転がり方向が
      // 付いて方向回避で場外へ飛ぶ (ボウザー L4)。5F 以内なら確実に着地する。
      if (brain.techDir == null) {
        const rollP = tts <= 5 / 60 ? 0.4 + 0.5 * k : 0;
        if (Math.random() < rollP) {
          // 70% は相手から離れる方向、30% はランダム。
          brain.techDir = Math.random() < 0.7 ? (dir > 0 ? -1 : 1) : (Math.random() < 0.5 ? -1 : 1);
        } else {
          brain.techDir = 0;
        }
      }
      brain.smashSeq = null;
    } else {
      brain.techDir = null;
    }
  } else {
    brain.techDir = null;
  }
  // CPU-11 SDI (本家 §9): ヒットストップ中はステージの方向へ SDI を保持する
  // (生存 SDI)。旧仕様は 8 方向を 4F ごとに回す「四半円回し」だったが、円を
  // 描くため正味の移動がほぼ 0 になり、生存に寄与しなかった。方向を保持し続けると
  // 1 ヒットストップで最大 12px ずれる (本家と同じ)。横はステージ中央へ、
  // 縦は足場より下で落下中なら上へ (下ブラストから逃げる)。上に吹っ飛ばされた
  // ときは縦 SDI を入れない (上ブラストへ近づくため)。
  // 受け身のシールドは上の tech 分岐で既にセット済みのため残す。
  if (self.hitlag > 0 && self.diPending && !self.sdiBlocked) {
    const towardCenter = cx < platMain.x + platMain.w / 2;
    const belowTop = self.y + self.h > platMain.y;
    input.left = !towardCenter;
    input.right = towardCenter;
    input.up = belowTop && self.vy > 0;
    input.down = false;
    return input;
  }
  if (!self.grounded && !self.ledge) {
    const land = predictLanding(state, self);
    const edgeDist = cx < platMain.x ? platMain.x - cx : cx > platMain.x + platMain.w ? cx - (platMain.x + platMain.w) : 0;
    // ドリフトで届く横速度の上限 (横入力を押し続けたときの最大横速度)。
    const maxAirX = WALK_SPEED * getCharacter(self.charId).airSpeed;
    // 落下で着地できるか (予測着地が足場の上か)。届かない場合は復帰が必要。
    const willMiss = !land.landed || land.x < platMain.x - 20 || land.x > platMain.x + platMain.w + 20;
    const mustRecover = away || willMiss || (self.y > stage.height * 0.6 && self.jumpsLeft === 0);
    // S-2106-13: 崖外エッジガード中は、ジャンプ・上Bが残っていて低すぎなければ
    // 復帰分岐に乗っ取られない (エッジガードを続ける)。低すぎる・資源切れなら復帰する。
    const edgeguardAirSafe = brain.mode === "edgeguardAir" && brain.edgeguardAir && self.jumpsLeft > 0 && !self.upBUsed && self.y + self.h < platMain.y + 350;
    if (mustRecover && !edgeguardAirSafe) {
      brain.mode = "recover";
      // CPU-6 崖狙い復帰: 足場より下にいるときは最寄りの崖へ (崖つかみ)。
      // 上にいるときは中央へ (足場の上に着地)。旧仕様は常に中央へ向かうため、
      // 崖の下から真横に進んで崖つかみ判定を逃していた。
      const belowTop = self.y + self.h > platMain.y;
      let toward: 1 | -1;
      if (belowTop) {
        const dLeft = Math.abs(cx - platMain.x);
        const dRight = Math.abs(cx - (platMain.x + platMain.w));
        const edgeX = dLeft <= dRight ? platMain.x : platMain.x + platMain.w;
        toward = edgeX > cx ? 1 : -1;
      } else {
        toward = cx < platMain.x + platMain.w / 2 ? 1 : -1;
      }
      // 足場の真下にいるときは上Bを出さない (足場の裏にぶつかる)。まず最寄りの
      // 崖へドリフトしてから上Bを出す。
      const underPlatform = cx > platMain.x && cx < platMain.x + platMain.w && self.y + self.h > platMain.y;
      // CPU-7 頂点上B: 上Bは頂点付近か落下中で出す。上昇中 (vy <= -100) に出すと
      // 上Bの上昇速度が打ち上げ速度より遅く高さを失う。ただしブラスト間際で
      // 待てないときは即出す (足がブラスト底から 150px 以内で、上昇も遅いときだけ。
      // ジャンプ直後の高速上昇中は待つ — 上Bで上昇を潰すと届かなくなる)。
      const tooLow = self.y + self.h > stage.blast.bottom - 150 && self.vy > -200;
      const upBReady = self.vy > -100 || tooLow;
      // CPU-8 壁ジャンプ: 壁に張り付いていて壁ジャンプ可のキャラなら、ジャンプを
      // 押すと壁ジャンプが出る (二段ジャンプを消費しない)。上Bより先に使う。
      const charDef = getCharacter(self.charId);
      const touchingWall = (() => {
        if (self.grounded || !charDef.canWallJump) return false;
        for (const p of stage.platforms) {
          if (p.oneWay) continue;
          const overlapY = self.y + self.h > p.y + 4 && self.y < p.y + p.h - 4;
          if (!overlapY) continue;
          if (self.x + self.w >= p.x - 2 && self.x + self.w <= p.x + 10) return true;
          if (self.x <= p.x + p.w + 2 && self.x >= p.x + p.w - 10) return true;
        }
        return false;
      })();
      // CPU-8 テザー (サムス): 崖の射程 (横 220px・下 160px) に入っていて崖の
      // 方向を向いていれば、つかみを押してテザーで崖をつかむ。上Bより優先する。
      const tetherRange = self.charId === "samus" && !self.tether && self.tetherUsed < 3 &&
        self.y > platMain.y - 24 && self.y < platMain.y + 160 &&
        ((self.facing === -1 && Math.abs(cx - platMain.x) < 200) ||
         (self.facing === 1 && Math.abs(cx - (platMain.x + platMain.w)) < 200));
      // ドリフトだけで届く見込みがある (着地予測までの時間×最大横速度で届く) なら
      // ジャンプせず、足場のほうへ横入力だけ続ける (二段ジャンプを温存する)。
      const driftEnough = land.landed && edgeDist <= Math.max(0, maxAirX * land.t) * 0.9;
      // ヒットストゥン中はジャンプ・上B・つかみのエッジ入力が効かず、押しても
      // バッファ (0.15 秒) が切れてヒットストゥン終了後に跳べなくなる (L4 の死因)。
      // ヒットストゥン中はドリフトだけし、エッジ入力は終了後に限定する。
      if (self.hitstun > 0) {
        input.left = toward < 0; input.right = toward > 0;
      } else if (tetherRange) {
        input.grab = true;
        input.left = toward < 0; input.right = toward > 0;
      } else if (touchingWall && upBReady && self.jumpsLeft <= 0) {
        // 壁ジャンプは二段ジャンプが残っていないときの無料の上昇 (上Bの温存)。
        // 壁から離れる方向へ跳ぶため、その後は toward へドリフトして崖をつかむ。
        input.jump = true;
        input.left = toward < 0; input.right = toward > 0;
      } else if (driftEnough) {
        input.left = toward < 0; input.right = toward > 0;
      } else if (self.jumpsLeft > 0 && self.vy > -100 && !self.attack) {
        // 頂点付近か落下中で、ドリフトだけでは届かない: ジャンプを 1 回だけ使う。
        // 上昇中 (vy <= -100) は頂点まで待ってから跳ぶ (無駄跳びをしない)。
        // 攻撃中は Jump を出さない — 攻撃中に押した Jump はバッファ (0.15 秒) が
        // 技の終わる前に切れ、押しっぱなしでは再発火しないため復帰不能になる
        // (S-2106-13 プローブで 8-10/10 自滅。2026-11-21)。攻撃が終わった
        // 最初のティックで新規押しになるため、そこで jumpBuffer が立って跳べる。
        input.jump = true;
        input.left = toward < 0; input.right = toward > 0;
      } else if (self.jumpsLeft > 0) {
        // 上昇中: 横入力で寄せながら頂点を待つ。
        input.left = toward < 0; input.right = toward > 0;
      } else if (!underPlatform && self.jumpsLeft <= 0 && edgeDist > 100 && belowTop && levelNum >= 6 && (self.charId === "fox" || self.charId === "falcon" || self.charId === "ganondorf") && t >= (brain.specialCooldownUntil ?? 0)) {
        // 横Bで横の間合いを詰める (196Z3 項目14)。フォックス・ファルコン・
        // ガノンの横Bは横復帰。ジャンプを使い切って崖まで横に遠いときに使う。
        // C-CPU-NEW4: 横B復帰は Lv6 以上のみ (本家: 低レベルは上Bだけの単純な復帰)。
        // 横Bで崖へ寄せ、届いたら上Bで上がる。クールダウンで連発を防ぐ。
        input.special = true;
        input.left = toward < 0; input.right = toward > 0;
        brain.specialCooldownUntil = t + 1.5;
      } else if (self.charId === "yoshi" && levelNum >= 6 && belowTop && self.jumpsLeft <= 0 && self.vy > 0 && t >= (brain.specialCooldownUntil ?? 0)) {
        // 下Bで上に跳ぶ (196Z3 項目14)。ヨッシーボムは F7 で小さく跳ぶ (-434)。
        // C-CPU-NEW4: 下B復帰は Lv6 以上のみ (本家: 低レベルは上Bだけの単純な復帰)。
        // 崖の下で落ちているときに下Bで高さを稼ぐ。クールダウンで連発を防ぐ。
        input.special = true; input.down = true;
        brain.specialCooldownUntil = t + 1.5;
      } else if (!underPlatform && upBReady) {
        input.special = true; input.up = true;
        input.left = toward < 0; input.right = toward > 0;
      } else {
        // 足場の真下で上Bが出せない、または上昇中で上Bを待つ: 崖へドリフトする。
        input.left = toward < 0; input.right = toward > 0;
      }
      return input;
    }
  }
  if (brain.mode === "recover" && self.grounded) {
    brain.mode = "wait";
    brain.modeUntil = t + 0.4 * pace;
  }

  // ---- スマッシュ入力シーケンス (§37): はじき＋攻撃の 3 tick の列を出す。----
  // 旧仕様は CPU が方向を押し続けるだけで、はじき入力を作る経路がなくスマッシュが
  // 撃てなかった (ダッシュ攻撃も同様)。シーケンス中は他の判断を通さない。
  // 崖をつかんだらシーケンスを消す (崖上でスマッシュは出ない)。
  if (self.ledge) brain.smashSeq = null;
  if (brain.smashSeq) {
    const sq = brain.smashSeq;
    if (sq.step === 0) {
      // 方向を 1 tick 押す (はじきの押下エッジ)。
      if (sq.dir === "side") { input.left = dir < 0; input.right = dir > 0; }
      else if (sq.dir === "up") input.up = true;
      else input.down = true;
      sq.step = 1;
    } else if (sq.step === 1) {
      // 離す 1 tick (はじきの離脱エッジ。ここで flickDir が立つ)。何も押さない。
      sq.step = 2;
    } else {
      // はじき直後に攻撃 (無方向ではじきの対象方向のスマッシュが出る。
      // カズヤの下スマッシュは魔神拳になるため方向付きで出す)。
      input.attack = true;
      if (self.charId === "kazuya" && sq.dir === "down") input.down = true;
      brain.smashSeq = null;
      brain.lastAttackAt = t;
    }
    return input;
  }

  // S-2106-14: RAR シーケンス (リバースエアリアルラッシュ。本家: 高レベル CPU が使う)。
  // step 0: 反対方向を 1 tick (ターンアラウンド開始)。step 1: ジャンプ＋前進方向。
  // その後の空中攻撃は attack モードが自然に出す (空前/空後)。
  if (brain.rarSeq) {
    const rs = brain.rarSeq;
    if (rs.step === 0) {
      input.left = dir > 0;
      input.right = dir < 0;
      rs.step = 1;
    } else {
      input.jump = true;
      input.left = dir < 0;
      input.right = dir > 0;
      brain.rarSeq = null;
    }
    return input;
  }

  // ---- 崖分岐 (§37): 崖つかまり中の入力はレベルで択を使い分ける。----
  // 旧仕様は cpuInputWithProfile に ledge 分岐がなく、崖つかまり中の CPU は通常モードの
  // 副作用 (待機モードのランダムな前後ステップで崖から落ちる等) でしか動かなかった。
  // 崖ジャンプはここでしか出ない。
  if (self.ledge) {
    // 19F の崖つかみアニメ中は入力できない (engine がロックする)。
    if (self.ledgeAnimT > 0) return input;
    if (!brain.ledgeChoice) {
      // 択を決める。高レベルほど崖ジャンプ・崖ロールを使い、低レベルは崖上がりが多い。
      const r = Math.random();
      const jumpP = 0.05 + 0.2 * k;
      const rollP = 0.05 + 0.15 * k;
      const attackP = 0.2 - 0.05 * k;
      // 択の区間は合計 1.00 に正規化する (§38: 旧式は climb 0.45 + attack + roll + jump
      // = 1.10 で jump の実効確率が 15% だった。climb は残りで決める。
      // Lv9: climb 0.40 / attack 0.15 / roll 0.20 / jump 0.25)。
      const climbP = 1 - jumpP - rollP - attackP;
      brain.ledgeChoice = r < climbP ? "climb" : r < climbP + attackP ? "attack" : r < climbP + attackP + rollP ? "roll" : r < climbP + attackP + rollP + jumpP ? "jump" : "climb";
      // レベルで待つ時間を変える (低レベルほど様子見が長い)。自動崖落ち (6.5 秒 / 100% 以上で 5 秒)
      // より前に動く。
      brain.ledgeActAt = t + (0.5 - 0.35 * k) * (0.5 + Math.random());
    }
    if (t < brain.ledgeActAt) return input; // 様子見 (何もしない)
    const choice = brain.ledgeChoice;
    brain.ledgeChoice = null;
    // 崖上がりは内側方向、崖ロールはシールド、崖攻撃は攻撃、崖ジャンプはジャンプ。
    const inward = self.ledge.side === -1 ? 1 : -1;
    if (choice === "climb") {
      input.left = inward < 0; input.right = inward > 0;
    } else if (choice === "attack") {
      input.attack = true;
    } else if (choice === "roll") {
      input.shield = true;
    } else {
      input.jump = true;
    }
    return input;
  }
  brain.ledgeChoice = null; // 崖を離れたら択を消す

  // ---- 反応遅延: 新しい脅威にはレベル依存で遅れて反応する (§37) ----
  // 旧仕様は sin 波 (noise = sin(t*3.1 + id*1.7)) で周期約 2.03 秒の決定論的な波を
  // 作り、Lv5 では約 27% の時間 EMPTY_INPUT を返して棒立ちになっていた。
  // 新仕様は「相手の攻撃開始」を検知した瞬間に反応遅延を設定し、その間は
  // モード切替と守り割り込みだけ遅らせる。現在の行動は続けるため「凍らない」。
  // 反応遅延はレベル依存 (Lv1 約 0.26s = 16F、Lv5 約 0.14s = 8F、Lv9 約 1/60s = 1F)。
  // C-CPU-NEW2: 本家の Lv9 は 1F 反応。旧式 (0.26 - 0.18*k) では Lv9 でも
  // 約 5F あった。Lv1 は従来通り遅いまま (16F) にし、Lv9 だけ 1F 相当に近づける。
  // 完璧なフレーム反応はしない (Lv9 でも 1F の遅延は残る)。
  const reactDelay = 0.26 - 0.243 * k;
  const foeAttacking = !!foe.attack;
  if (foeAttacking && !brain.prevFoeAttack && dist < 300) {
    brain.decisionDelayUntil = Math.max(brain.decisionDelayUntil, t + reactDelay);
  }
  brain.prevFoeAttack = foeAttacking;

  // ---- つかみ中 (CPU-9): 投げの判断。旧仕様はつかみ中の分岐がなく、CPU は
  // 相手をつかんだままパンメルを繰り返すかランダムな攻撃を出し、相手が
  // マッシュで抜けるまで投げなかった。ここで投げの方向を決めて投げる。
  // 低% は下投げ (コンボ始動)、高% は最寄りの崖へ (撃墜)、相手が上にいれば
  // 上投げ (対空)。投げる前に低% なら 1 回だけパンメルする。DK は前投げが
  // 担ぎ移行になるため、撃墜は後ろ投げにする。
  if (self.grabbing) {
    // 投げモーション中は入力を待つ (モーションが終わるまで投げは出ない)。
    if (self.throwAnim) return input;
    const victim = state.fighters.find((o) => o.id === self.grabbing);
    if (victim && victim.grabbedBy === self.id) {
      if (brain.grabAt < 0 || brain.grabThrowDir == null) {
        brain.grabAt = t;
        brain.grabPummels = 0;
        // 撃墜% なら最寄りの崖へ、相手が上にいれば上投げ、それ以外は下投げ。
        const vdx = victim.x + victim.w / 2 - cx;
        const vdy = victim.y - self.y;
        if (victim.damage >= 90) {
          const edgeDir = cx < platMain.x + platMain.w / 2 ? -1 : 1; // 最寄りの崖の方向
          const fwd = edgeDir === self.facing ? "f" : "b";
          brain.grabThrowDir = self.charId === "donkeyKong" && fwd === "f" ? "b" : fwd;
        } else if (vdy < -60) {
          brain.grabThrowDir = "u";
        } else {
          brain.grabThrowDir = "d";
        }
      }
      const held = t - brain.grabAt;
      const throwDir = brain.grabThrowDir;
      // 低% でまだパンメルしていなければ、0.15 秒後に 1 回だけパンメルする。
      if (victim.damage < 50 && brain.grabPummels < 1 && held > 0.15) {
        brain.grabPummels += 1;
        input.attack = true; // 無方向の攻撃 = パンメル
        return input;
      }
      // 0.3 秒経ったら投げる (相手のマッシュ抜けより前に)。
      if (held > 0.3 && throwDir) {
        input.attack = true;
        if (throwDir === "u") input.up = true;
        else if (throwDir === "d") input.down = true;
        else if (throwDir === "f") { input.left = self.facing < 0; input.right = self.facing > 0; }
        else { input.left = self.facing > 0; input.right = self.facing < 0; }
        brain.grabAt = -10;
        brain.grabThrowDir = null;
        brain.lastAttackAt = t;
        return input;
      }
      // 投げるまでの間は相手を保持する (何もしない)。
      return input;
    }
    brain.grabAt = -10;
    brain.grabThrowDir = null;
  } else {
    brain.grabAt = -10;
    brain.grabThrowDir = null;
  }

  // ---- 守りの割り込み: 相手の攻撃に反応してシールド／ロール／ジャンプで逃げる ----
  // 反応遅延中 (新しい脅威に反応する前) は割り込まない。
  if (
    brain.mode !== "defend" && brain.mode !== "recover" && brain.mode !== "edgeguardAir" &&
    self.hitstun <= 0 && !self.attack &&
    foe.attack && foe.attack.t > reactDelay && dist < 170 &&
    t >= brain.decisionDelayUntil &&
    Math.random() < 0.02 + p.shieldChance * 0.45
  ) {
    brain.mode = "defend";
    brain.modeUntil = t + (0.25 + Math.random() * 0.35) * pace;
    // CPU-3 スポット回避: 地上で相手の攻撃に反応したとき、ロールではなく
    // その場回避を選ぶことがある (Lv1 約 10% → Lv9 約 30%)。スポット回避を
    // 選んだらロールはしない。
    brain.defendSpot = self.grounded && Math.random() < 0.1 + 0.2 * k;
    brain.defendRoll = !brain.defendSpot && Math.random() < 0.2 + p.dodgeChance;
    // CPU-2 意図的な空中回避: 空中で相手の攻撃に反応したとき、足場の上にいて
    // 着地できる場合だけ、ステージ中央への空中回避を選ぶ (場外では使わない。
    // 場外で回避すると自滅するため、復帰分岐に任せる)。
    brain.defendAirDodge = !self.grounded && !self.airDodgeUsed &&
      self.y + self.h <= platMain.y + 10 &&
      cx > platMain.x - 200 && cx < platMain.x + platMain.w + 200 &&
      Math.random() < 0.05 + 0.25 * k;
    brain.shieldUntil = brain.modeUntil;
  }

  // ---- モード決定 (期限切れのときだけ。決めたらその間はその行動を続ける) ----
  // 反応遅延中は切替だけ遅らせる (現在のモードを続ける。凍らない)。
  if (t >= brain.modeUntil && t < brain.decisionDelayUntil) {
    brain.modeUntil = brain.decisionDelayUntil;
  }
  // S-2106-13: 崖外エッジガード中はモード決定で上書きしない (エッジガードを続ける)。
  // 終了は edgeguardAir ケース・復帰分岐のガードで決まる。
  if (t >= brain.modeUntil && brain.mode !== "edgeguardAir") {
    const r = Math.random();
    const chanceDist = foe.downed > 0 ? 320 : 260;
    // CPU-5 エッジガード: 相手が場外で復帰中なら、崖際で待つだけでなく攻撃に出る。
    // CPU が地上にいて、相手が崖の近く (200px 以内) で足場より下にいれば、
    // レベル依存の確率で崖際へ行って攻撃する (下強・下スマッシュで崖下を叩く)。
    const foeOffstage = !foe.grounded && !foe.ledge &&
      (foe.x + foe.w < platMain.x || foe.x > platMain.x + platMain.w || foe.y + foe.h > platMain.y);
    const foeNearEdge = foeOffstage &&
      Math.min(Math.abs(foe.x + foe.w / 2 - platMain.x), Math.abs(foe.x + foe.w / 2 - (platMain.x + platMain.w))) < 200 &&
      foe.y + foe.h > platMain.y - 100;
    if (!foeNearEdge) brain.edgeguard = false;
    if (foeNearEdge && self.grounded && Math.random() < 0.15 + 0.35 * k) {
      brain.mode = "attack";
      brain.modeUntil = t + 0.4 * pace;
      brain.edgeguard = true;
    } else if (foeNearEdge && self.grounded && k >= 0.5 && self.jumpsLeft > 0 && !self.upBUsed && foe.y + foe.h < platMain.y + 100 && Math.random() < 0.08 + 0.2 * k) {
      // S-2106-13: 崖外エッジガード (本家: CPU は崖外へ出て空中攻撃で迎撃する)。
      // 地上迎撃が外れたときだけ。Lv5 以上。崖外へ出て相手を叩く (1.2 秒)。
      // 相手が深い (足場より 100px 以上下) ときは出ない — 空前 59F の落下
      // (~500px) では回復不能になるため。深い相手は地上迎撃に任せる。
      // (プローブで 9/10 自滅したため追加。2026-11-21)。
      brain.mode = "edgeguardAir";
      brain.modeUntil = t + 1.2;
      brain.edgeguardAir = true;
    } else if (foeNearEdge && !self.grounded && levelNum >= 7 && self.y + self.h < foe.y && self.y + self.h < platMain.y + 200 && Math.abs(dx) < 200 && self.jumpsLeft > 0 && !self.upBUsed && Math.random() < 0.3 + 0.3 * k) {
      // C-CPU-NEW1: 空中からのふみつけ狙い (本家: 高レベル CPU は相手の真上から踏みにいく)。
      // 既に空中にいて相手が下にいるとき、エッジガードに出て真上を取る。
      // Lv7 以上のみ。深すぎる (足場より 200px 以上下) ときは出ない。
      // 位置が良いときは積極的に出る (Lv7 約 53%・Lv9 60%。復帰資源があり
      // 浅いため、失敗しても復帰分岐が拾う)。
      brain.mode = "edgeguardAir";
      brain.modeUntil = t + 1.2;
      brain.edgeguardAir = true;
    } else if ((foe.hitstun > 0.12 || foe.downed > 0) && dist < chanceDist) {
      // 相手がのけぞっている・ダウンしている = チャンス。間合いを詰める
      // (T-4: ダウン中の相手は hitstun が 0 のため従来は見逃していた)。
      // ダウン中は追い続けるため、通常より遠く (320px) からでも近づく。
      brain.mode = "approach";
      brain.modeUntil = t + 0.5 * pace;
    } else if (t - brain.lastAttackAt < 0.5 * pace) {
      // 攻撃直後: 間を置く (攻めっぱなしにしない)
      brain.mode = r < 0.55 ? "retreat" : "wait";
      brain.modeUntil = t + (0.3 + Math.random() * 0.5) * pace;
      brain.shuffleDir = r < 0.5 ? 1 : -1;
    } else if (dist > 220) {
      brain.mode = r < 0.8 ? "approach" : "wait";
      brain.modeUntil = t + (0.4 + Math.random() * 0.6) * pace;
      brain.shuffleDir = r < 0.5 ? 1 : -1;
    } else if (dist > 110) {
      brain.mode = r < 0.55 ? "approach" : "wait";
      brain.modeUntil = t + (0.3 + Math.random() * 0.5) * pace;
      brain.shuffleDir = r < 0.5 ? 1 : -1;
    } else {
      // 攻撃間合い: 下がる／待つ／攻める。攻める確率は aggro で変わる
      // (Lv1 約 26% → Lv5 約 38% → Lv9 約 50%。残りは待つか下がる)
      // たまに予測シールド (相手が目の前にいるときにシールドを構える。人間もやる)。
      if (Math.random() < 0.12) {
        brain.mode = "defend";
        brain.modeUntil = t + (0.25 + Math.random() * 0.3) * pace;
        brain.defendRoll = false;
        brain.defendSpot = false;
        brain.defendAirDodge = false;
        brain.shieldUntil = brain.modeUntil;
      } else {
        const attackP = 0.2 + 0.55 * p.aggro;
        if (r < 0.3) {
          brain.mode = "retreat";
          brain.modeUntil = t + (0.25 + Math.random() * 0.4) * pace;
        } else if (r < 0.3 + (1 - attackP) * 0.7) {
          brain.mode = "wait";
          brain.modeUntil = t + (0.3 + Math.random() * 0.5) * pace;
          brain.shuffleDir = r < 0.5 ? 1 : -1;
        } else {
          brain.mode = "attack";
          brain.modeUntil = t + 0.2;
        }
      }
    }
  }

  // ---- モード別の行動 ----
  // ミスはモード突入時に 1 回だけ決める (§37)。ティック単位で判定すると向きが
  // 1 tick だけ反転して振り向きモーション (0.13 秒の潰れ) が頻発する。モード中は
  // 同じ向きを保つ。低レベルほどミスが多い (Lv1 約 24% → Lv9 約 2%)。
  if (brain.modeKey !== brain.mode) {
    brain.modeKey = brain.mode;
    brain.modeMistake = Math.random() < 0.24 * (1 - k) + 0.02;
    // S-2106-14: モードが変わったら RAR の試行フラグをリセットする。
    brain.rarTried = false;
    // CPU-10 しゃがみ: 様子見モードに入ったとき、25% の確率で 0.3〜0.7 秒しゃがむ
    // (高い攻撃をかわす・しゃがみキャンセルでふっとびを軽減する)。
    if (brain.mode === "wait") {
      brain.crouchUntil = Math.random() < 0.25 ? t + 0.3 + Math.random() * 0.4 : 0;
    } else {
      brain.crouchUntil = 0;
    }
  }
  const mistake = brain.modeMistake;
  switch (brain.mode) {
    case "approach": {
      const d = mistake ? -dir : dir;
      if (dist > 90) {
        input.left = d < 0;
        input.right = d > 0;
      } else {
        brain.mode = "attack";
        brain.modeUntil = t + 0.2;
      }
      if (dy < -70 && self.grounded && Math.random() < p.jumpChance * 0.02) input.jump = true;
      if (!self.grounded && self.vy > 200 && self.jumpsLeft > 0 && dist > 90 && Math.random() < 0.03) input.jump = true;
      // 横Bで間合いを詰める (196Z3 項目14)。地上・中距離でたまに横Bを使う。
      // 方向は接近方向と同じ (相手向き)。クールダウンで連発を防ぐ。
      if (self.grounded && dist >= 120 && dist <= 200 && t >= (brain.specialCooldownUntil ?? 0) && Math.random() < 0.02 + 0.03 * k) {
        input.special = true;
        input.left = d < 0;
        input.right = d > 0;
        brain.specialCooldownUntil = t + 1.5 + Math.random() * 1.5;
      }
      // 下Bで近距離を崩す (196Z3 項目14・残り)。地上・近〜中距離でたまに下Bを使う。
      // 下入力が横入力より優先されるため left/right が立っていても下Bになる。
      // 横Bより低確率・長クールダウンで連発を防ぐ (横Bと同じクールダウンを共有)。
      if (self.grounded && dist >= 60 && dist <= 140 && t >= (brain.specialCooldownUntil ?? 0) && Math.random() < 0.004 + 0.008 * k) {
        input.special = true;
        input.down = true;
        brain.specialCooldownUntil = t + 2 + Math.random() * 2;
      }
      break;
    }
    case "wait": {
      // その場で待つ／ゆっくり前後する。攻撃はしない (様子見)。
      // CPU-10 しゃがみ: しゃがみ時間中は下を押し続ける (動かない)。
      if (self.grounded && t < brain.crouchUntil) {
        input.down = true;
        break;
      }
      if (Math.random() < 0.3) {
        input.left = brain.shuffleDir < 0;
        input.right = brain.shuffleDir > 0;
      }
      // 遠距離ではたまに飛び道具。横Bも使う (196Z3 項目14)。横Bは相手の方向へ。
      // クールダウンで連発を防ぐ。
      if (dist > 150 && dist < 420 && Math.random() < p.specialChance * 0.01) {
        input.special = true;
        if (t >= (brain.specialCooldownUntil ?? 0) && Math.random() < 0.2 + 0.3 * k) {
          input.left = dir < 0;
          input.right = dir > 0;
          brain.specialCooldownUntil = t + 1.5 + Math.random() * 1.5;
        }
      }
      break;
    }
    case "retreat": {
      input.left = dir > 0;
      input.right = dir < 0;
      break;
    }
    case "defend": {
      if (self.grounded) {
        // CPU-4 パリィ: 相手の攻撃が判定中で近ければ、攻撃ごとに 1 回だけ
        // パリィを試みる (シールドを離す)。成功すれば 5F のパリィ窓が開く。
        // 失敗すればシールドを離した隙に被弾する (人間と同じリスク)。
        // 反応遅延のため、速い攻撃には間に合わず遅い攻撃にだけ成功しやすい。
        if (foe.attack) {
          if (brain.parryFor !== foe.attack) {
            brain.parryFor = foe.attack;
            // C-CPU-NEW2: パリィ試行率を引き上げる (Lv9 18% → 35%)。
            // 本家の Lv9 はジャストシールドが過剰なほど出るが、練習にならなくなるため
            // 35% で止める (50% 以上にはしない)。
            brain.parryAttempt = Math.random() < 0.03 + 0.32 * k;
          }
          if (brain.parryAttempt) {
            const def = attackDefOf(foe, foe.attack.kind);
            // +1e-9: foe.attack.t の累積誤差で atkF が整数を下回るフレームではパリィ試行が 1 ティック遅れる。
            const atkF = (foe.attack.t + 1e-9) * 60;
            if (atkF >= def.startupF && atkF < def.startupF + def.activeF && dist < 140) {
              // シールドを離してパリィを狙う (このティックはシールドを張らない)。
              input.shield = false;
              brain.shieldUntil = 0;
              brain.parryAttempt = false;
              break;
            }
          }
        }
        input.shield = true;
        brain.shieldUntil = Math.max(brain.shieldUntil, t + 0.1);
        if (brain.defendSpot) {
          // CPU-3 スポット回避: シールド + 下 (無方向) でその場回避。
          input.down = true;
        } else if (brain.defendRoll) {
          input.left = dir > 0;
          input.right = dir < 0;
        }
      } else if (brain.defendAirDodge && !self.airDodgeUsed) {
        // CPU-2 意図的な空中回避: ステージ中央へ方向回避する (足場の上に着地する)。
        input.shield = true;
        input.left = cx > platMain.x + platMain.w / 2;
        input.right = cx < platMain.x + platMain.w / 2;
        brain.defendAirDodge = false;
      } else if (self.jumpsLeft > 0 && Math.random() < 0.3) {
        input.jump = true;
        input.left = dir > 0;
        input.right = dir < 0;
      }
      break;
    }
    case "attack": {
      // S-2106-14: RAR (リバースエアリアルラッシュ。本家: 高レベル CPU が使う)。
      // 地上でダッシュ中に相手が近ければ、モードごとに 1 回だけ抽選して RAR
      // シーケンスを組む。抽選に通ればこのティックは攻撃せずシーケンスへ。
      if (self.grounded && self.dashing && dist <= 150 && !brain.rarTried && k >= 0.5) {
        brain.rarTried = true;
        if (Math.random() < 0.15 + 0.3 * k) {
          brain.rarSeq = { step: 0 };
          break;
        }
      }
      if (dist > 150) {
        // 離されすぎたら攻撃せず詰め直す
        brain.mode = "approach";
        brain.modeUntil = t + 0.3 * pace;
        break;
      }
      // CPU-5 エッジガード: 相手が崖の下で復帰中なら、下強・下スマッシュで崖下を叩く。
      // 下スマッシュは高% のときだけ (はじき＋攻撃のシーケンスで出す)。
      if (brain.edgeguard && dy > 30) {
        if (foe.damage >= 80 && Math.random() < 0.1 + 0.3 * k) {
          brain.smashSeq = { dir: "down", step: 0 };
          brain.modeUntil = t + 0.1;
        } else {
          input.attack = true;
          input.down = true; // 下強
          brain.lastAttackAt = t;
          brain.mode = Math.random() < 0.5 ? "retreat" : "wait";
          brain.modeUntil = t + (0.35 + Math.random() * 0.55) * pace;
          brain.shuffleDir = Math.random() < 0.5 ? 1 : -1;
        }
        brain.edgeguard = false;
        break;
      }
      if (self.attackCooldown > 0 || self.hitstun > 0 || self.attack) break;
      // ダッシュ攻撃 (§37): 走行中 (runT > 0.05) は方向を押したまま攻撃を出すと
      // ダッシュ攻撃が出る。旧仕様は CPU が攻撃ボタンを押すときに方向を 30% の確率でしか
      // 添えず、走行中でもダッシュ攻撃にならなかった。速度項 (|vx| > 歩行速度) は
      // 2026-11-18 に除去: 地上攻撃直後は moveScale で vx が低く抑えられ、
      // 連続攻撃でダッシュ攻撃が横強に吸われるため (プレイヤー側と同じ理由)。
      if (self.runT > 0.05 && dist <= 150) {
        input.attack = true;
        input.left = dir < 0;
        input.right = dir > 0;
        brain.lastAttackAt = t;
        brain.mode = Math.random() < 0.5 ? "retreat" : "wait";
        brain.modeUntil = t + (0.35 + Math.random() * 0.55) * pace;
        brain.shuffleDir = Math.random() < 0.5 ? 1 : -1;
        break;
      }
      // スマッシュ (§37): 相手が高%・近距離のとき、はじき＋攻撃の入力シーケンスを組む。
      // レベルが高いほどスマッシュを使う (Lv1 約 5% → Lv9 約 30%)。相手が上にいれば
      // 上スマッシュ、たまに下スマッシュ、それ以外は横スマッシュ (相手の方向)。
      if (foe.damage >= 50 && dist < 120 && Math.random() < 0.05 + 0.25 * k) {
        const sdir = dy < -80 ? "up" : (Math.random() < 0.15 ? "down" : "side");
        brain.smashSeq = { dir: sdir, step: 0 };
        // シーケンスの 3 tick の間はモードを切り替えない。
        brain.modeUntil = t + 0.1;
        break;
      }
      // 1 回だけ攻撃して、すぐ様子見／下がりへ。同じ行動の連打をしない。
      const r = Math.random();
      let action: "attack" | "special" | "grab";
      if (dist < 60 && r < 0.12 + 0.1 * k) action = "grab";
      else if (dist >= 40 && r < 0.5) action = "special";
      else action = "attack";
      if (action === brain.lastAction) brain.sameStreak++;
      else { brain.lastAction = action; brain.sameStreak = 1; }
      if (brain.sameStreak >= 3) {
        brain.mode = "wait";
        brain.modeUntil = t + 0.5 * pace;
        brain.lastAction = "none";
        brain.sameStreak = 0;
        break;
      }
      if (action === "grab") input.grab = true;
      else if (action === "special") {
        input.special = true;
        // 横B・下Bの選択 (196Z3 項目14。本家: CPU も横B・下Bを使う。
        // 旧仕様は NB (無方向) と上B (dy<-60) しか出さず、Lv9・15,000 サンプルで
        // 横B・下Bが 0 回だった。状況で使い分け、クールダウンで連発を防ぐ)。
        // 横B: 同じ高さ・中距離で間合いを詰める。下B: 近距離・地上で下B。
        if (t >= (brain.specialCooldownUntil ?? 0)) {
          if (dist >= 60 && dist <= 150 && Math.abs(dy) < 60 && Math.random() < 0.25 + 0.35 * k) {
            input.left = dir < 0;
            input.right = dir > 0;
            brain.specialCooldownUntil = t + 1.5 + Math.random() * 1.5;
          } else if (self.grounded && dist < 90 && Math.abs(dy) < 50 && Math.random() < 0.15 + 0.25 * k) {
            input.down = true;
            brain.specialCooldownUntil = t + 1.5 + Math.random() * 1.5;
          } else if (dy < -60) {
            input.up = true;
          }
        } else if (dy < -60) {
          input.up = true;
        }
      } else {
        input.attack = true;
        if (Math.random() < 0.3) {
          input.left = dir < 0;
          input.right = dir > 0;
        }
      }
      brain.lastAttackAt = t;
      // T-4: 相手がまだダウンしているなら追い続ける (ジャブ・ロックで固める)。
      // そうでなければ様子見／下がりへ。
      if (foe.downed > 0) {
        brain.mode = "approach";
        brain.modeUntil = t + 0.35 * pace;
      } else {
        brain.mode = Math.random() < 0.5 ? "retreat" : "wait";
        brain.modeUntil = t + (0.35 + Math.random() * 0.55) * pace;
      }
      brain.shuffleDir = Math.random() < 0.5 ? 1 : -1;
      break;
    }
    case "edgeguardAir": {
      // S-2106-13: 崖外エッジガード。相手へドリフトし、近づいたら空中攻撃で叩く。
      // 終了条件: 相手にヒットした・相手がステージ/崖に戻った・自機が低すぎる・
      // ジャンプ/上Bを使い切った → edgeguardAir をクリアして "recover" へ。
      const foeBack = foe.grounded || foe.ledge;
      const tooLow = self.y + self.h >= platMain.y + 350;
      const noResource = self.jumpsLeft <= 0 && self.upBUsed;
      const foeHit = foe.hitstun > 0 && !foe.grounded && !foe.ledge;
      if (foeBack || tooLow || noResource || foeHit) {
        brain.edgeguardAir = false;
        brain.mode = "recover";
        brain.modeUntil = t + 0.4 * pace;
        break;
      }
      // 攻撃前の早期離脱: まだ攻撃しておらず深さ 200px を超えたら、攻撃せずに
      // 復帰する (攻撃の落下分を考えると 200px 以降は攻撃しても戻れない)。
      const depth = self.y + self.h - platMain.y;
      if (!self.attack && depth >= 200) {
        brain.edgeguardAir = false;
        brain.mode = "recover";
        brain.modeUntil = t + 0.4 * pace;
        break;
      }
      if (self.grounded) {
        // まだ崖外へ出ていない: 相手方向へ走って崖外へ出る。
        input.left = dir < 0;
        input.right = dir > 0;
      } else {
        // 空中: 相手へドリフトする。近づいたら攻撃する。
        // 空Nで叩く (無方向+攻撃)。空前 59F は落下 ~500px で崖外では自滅する
        // ため使わない。空N (45F・落下 ~390px) でも深いと戻れないため、
        // 深さ 50px より浅いときだけ攻撃する (プローブで 9/10 自滅したため)。
        input.left = dir < 0;
        input.right = dir > 0;
        // C-CPU-NEW1: 高レベル CPU のふみつけ狙い (本家: Lv7-9 は空中で相手の
        // 真上に回り込んでファントム・フットスツールすることが多い)。
        // 相手が自分の下にいて落下中・横ズレが小さければ、攻撃せずに真上へ
        // 寄せて落下する (攻撃直後 16F は踏めないため攻撃しない)。踏む判定自体は
        // エンジン側の既存のふみつけ着地判定に任せる (ここでは触らない)。
        // 低レベル (Lv1-6) は狙わない。
        if (levelNum >= 7 && foe.y > self.y && self.vy > -50 && Math.abs(cx - (foe.x + foe.w / 2)) < 150 && depth < 200) {
          const foeCx = foe.x + foe.w / 2;
          if (cx < foeCx - 20) { input.left = false; input.right = true; }
          else if (cx > foeCx + 20) { input.left = true; input.right = false; }
          else { input.left = false; input.right = false; }
          break;
        }
        if (dist < 70 && depth < 50 && self.attackCooldown <= 0 && !self.attack && self.hitstun <= 0) {
          input.left = false;
          input.right = false;
          input.attack = true;
          brain.lastAttackAt = t;
        }
      }
      break;
    }
    case "recover":
      break;
  }
  // CPU-13 受け身の択: 決めた方向をモードの移動入力より優先する。
  // (tech 分岐で決めただけでは、後のモード分岐が左右入力を上書きして
  // その場受け身のはずが転がりになったり、転がりがその場になったりする。
  // 0 のときは方向を消してその場受け身にする。)
  // ヒットストップ中は上の SDI 分岐が先に return するため、ここには来ない
  // (SDI 方向が優先され、受け身の方向は次のティックで改めて載る)。
  if (brain.techDir != null) {
    input.left = brain.techDir < 0;
    input.right = brain.techDir > 0;
  }
  // CPU-12 崖端停止 (小): 場外の相手を追うとき、崖の外へ歩き出さない。
  // 復帰・崖分岐はこの関数より前の return で処理済みのため、ここに来るのは地上の
  // モード行動のみ。初速ダッシュ (静止からの一気加速) も見込み、停止位置の
  // 見込みが崖を超えるときに入力を切る。相手がステージ上にいる場合は通常通り
  // (崖際の攻防を妨げない)。S-2106-13: 崖外エッジガード中は除外する (崖外へ出る)。
  if (brain.mode !== "edgeguardAir" && self.grounded && self.groundPlatform === stage.platforms.indexOf(platMain)) {
    const foeOffstage = foe.x + foe.w < platMain.x || foe.x > platMain.x + platMain.w;
    if (foeOffstage) {
      const ch = getCharacter(self.charId);
      const traction = ch.traction ?? 2400;
      const dashSpd = WALK_SPEED * (ch.dashSpeed ?? 1.65);
      if (input.right) {
        const v = Math.max(self.vx, dashSpd);
        if (self.x + self.w + (v * v) / (2 * traction) > platMain.x + platMain.w - 12) input.right = false;
      }
      if (input.left) {
        const v = Math.max(-self.vx, dashSpd);
        if (self.x - (v * v) / (2 * traction) < platMain.x + 12) input.left = false;
      }
    }
  }
  // V-2417-NEW4: CPU はアピールしない (本家 SmashWiki「Taunt」。amiibo を除く
  // Ultimate の CPU はアピールしない)。旧: Lv7 以上・相手 130% 超で確率アピール。
  // S-2106-14: B リバース (本家: 高レベル CPU が空中必殺ワザで向きを変える)。
  // 計画: 空中で無方向の必殺ワザ (ニュートラル B) を出すとき、相手と逆を
  // 向いていれば 1 tick 後に反対方向を出す。横 B は入力方向で向きが変わるため
  // 対象外。上 B は復帰の安全のため対象外。Lv4 以上。
  if (input.special && !self.grounded && !input.left && !input.right && !input.up && !input.down && self.facing !== dir && k >= 0.375 && Math.random() < 0.15 + 0.35 * k) {
    brain.breverseAt = t + STEP;
  }
  // 実行: B リバースのタイミング (必殺ワザ発動後 4F 以内) で反対方向を 1 tick 出す。
  // 発動しなければ 0.15 秒で失効させる。
  if (brain.breverseAt != null) {
    if (t >= brain.breverseAt + 0.15) {
      brain.breverseAt = undefined;
    } else if (t >= brain.breverseAt && self.attack) {
      const atkAge = (self.attack.t + 1e-9) * 60;
      if (atkAge <= 4) {
        input.left = dir < 0;
        input.right = dir > 0;
      }
      brain.breverseAt = undefined;
    }
  }
  return input;
}

export function cpuInput(state: MatchState, self: FighterState, level: CpuLevel, t: number): FighterInput {
  const base = CPU_PROFILE[level];
  const levelNum = level === "easy" ? 1 : level === "hard" ? 9 : 5;
  return cpuInputWithProfile(
    state, self,
    { ...base, dodgeChance: 0.08, specialChance: 0.1 },
    t, levelNum,
  );
}

/** CPU レベル 1-9 (1 = よわい、5 = ふつう、9 = 最強)。 */
export function cpuInputByLevel(state: MatchState, self: FighterState, level: number, t: number): FighterInput {
  const lv = Math.max(1, Math.min(9, Math.round(level)));
  const k = (lv - 1) / 8;
  const p: CpuProfile = {
    // S-2106-NEW1: react 下限を 0.05秒 (3F) → 0.02秒 (約1.2F) に引き下げ。
    // 本家 Lv9 は実質 1F で防御行動を取る (SmashWiki「CPU」)。完全な 1F
    // (0.0167秒) にすると体感難易度が跳ね上がるため、1.2F に留めて
    // バランスを取る。react が純粋な反応遅延かは未確認のため留保する。
    react: 0.3 + (0.02 - 0.3) * k,
    aggro: 0.3 + (0.95 - 0.3) * k,
    jumpChance: 0.15 + (0.7 - 0.15) * k,
    shieldChance: 0.05 + (0.45 - 0.05) * k,
    dodgeChance: 0.02 + (0.28 - 0.02) * k,
    specialChance: 0.05 + (0.45 - 0.05) * k,
  };
  return cpuInputWithProfile(state, self, p, t, lv);
}

/** S-NEW25: 練習モードのダミー CPU 入力 (本家 Training Mode の CPU 行動設定)。
    Stand / Walk / Jump / Evade / Attack / Shield (Human は UI 側で 2P 扱いに
    するためここにはない)。CPU の思考 (cpuInputByLevel) は使わず、決まった行動だけ返す。
    S-0306-NEW19: Shield (シールドを張り続ける) を追加。本家トレーニングモードの
    CPU 行動「シールド」に対応し、シールド削り・シールドストゥンの練習ができる。
    evade は離れて近づかれたらシールドするが、常時シールドではない。 */
export type TrainingCpuBehavior = "stand" | "walk" | "jump" | "evade" | "attack" | "shield";
export function trainingCpuInput(state: MatchState, self: FighterState, behavior: TrainingCpuBehavior, t: number, level = 5): FighterInput {
  // C-CPU-NEW3: 練習モードの「こうげき」CPU のレベル (1〜9。既定 5 = 従来通り)。
  // 本家トレーニングモードは CPU レベル 1〜9 を選べる (旧仕様は Lv5 固定)。
  if (behavior === "attack") return cpuInputByLevel(state, self, level, t);
  const foe = state.fighters.find((o) => o !== self && o.stocks > 0 && !o.eliminated && o.respawn <= 0);
  const input: FighterInput = { ...EMPTY_INPUT };
  if (!foe) return input;
  const dx = (foe.x + foe.w / 2) - (self.x + self.w / 2);
  const toward = dx >= 0 ? 1 : -1;
  if (behavior === "shield") {
    // S-0306-NEW19: シールドを張り続ける (本家トレーニングモードの CPU「シールド」)。
    // 移動しない・攻撃しない。シールドブレイクしたら自然に復帰し、また張り直す
    // (shieldBreak 中はシールド入力が効かないため、入力し続けても問題ない)。
    input.shield = true;
  } else if (behavior === "walk") {
    // 歩いて相手に近づく (走らない・攻撃しない)。端まで行ったら折り返す。
    if (toward > 0) input.right = true; else input.left = true;
  } else if (behavior === "jump") {
    // その場で 1 秒おきにジャンプする (地上にいるときだけ)。
    if (self.grounded && Math.floor(t) % 2 === 0) input.jump = true;
  } else if (behavior === "evade") {
    // 相手から離れて、近づかれたらシールドする。
    if (toward > 0) input.left = true; else input.right = true;
    if (Math.abs(dx) < 120) input.shield = true;
  }
  // stand は無入力のまま。
  return input;
}

/** S-0306-NEW19: トレーニングモードのセーブステート (本家 Training Mode の
    セーブステート/ロードのエンジン側)。ファイター全員・試合時間・フレーム・
    飛び道具を深く複写して返す。足場位置は fightTime の純粋関数のため含めない。
    UI はこのスナップショットを保持し、ボタンで applyTrainingSnapshot() を呼ぶ。
    UIフォローアップ待ち (UI 側のボタン・表示は未実装)。 */
export type TrainingSnapshot = {
  fightTime: number;
  frame: number;
  fighters: FighterState[];
  projectiles: unknown[];
};
export function createTrainingSnapshot(state: MatchState): TrainingSnapshot {
  return {
    fightTime: state.fightTime,
    frame: state.frame,
    fighters: JSON.parse(JSON.stringify(state.fighters)) as FighterState[],
    projectiles: JSON.parse(JSON.stringify(state.projectiles)) as unknown[],
  };
}
export function applyTrainingSnapshot(state: MatchState, snap: TrainingSnapshot): void {
  state.fightTime = snap.fightTime;
  state.frame = snap.frame;
  state.fighters = JSON.parse(JSON.stringify(snap.fighters)) as FighterState[];
  state.projectiles = JSON.parse(JSON.stringify(snap.projectiles)) as never[];
  // 復元後の不整合を防ぐ: 復元時点より後のヒット・撃墜イベントは捨てる。
  state.hitEvents = [];
  state.koEvents = [];
}

/** S-0306-NEW19: トレーニングモードの判定表示 (本家 Training Mode の
    ヒットボックス表示のエンジン側)。現在アクティブな攻撃判定の円と、各ファイターの
    ハートボックスを返す。UI は trainingShowHitbox ON のときに描く
    (UIフォローアップ待ち)。攻撃中でない・発生前・後隙のファイターは含まない。
    多段技は現在アクティブな段だけを返す。飛び道具の判定は含まない (今後の課題)。 */
export type ActiveHitbox = {
  fighterId: number;
  kind: AttackKind;
  /** 判定円の中心と半径 (ワールド座標・px) */
  x: number; y: number; radius: number;
  /** ハートボックス (ワールド座標・px) */
  hurt: { left: number; right: number; top: number; bottom: number };
};
export function getActiveHitboxes(state: MatchState): ActiveHitbox[] {
  const out: ActiveHitbox[] = [];
  for (const f of state.fighters) {
    if (f.eliminated || f.respawn > 0 || !f.attack) continue;
    const def = attackDefOf(f, f.attack.kind);
    const frame = (f.attack.t + 1e-9) * 60;
    let active = false;
    if (def.hits != null) {
      for (const h of def.hits) {
        if (h.startupF <= frame && frame < h.startupF + h.activeF) { active = true; break; }
      }
    } else if (def.startupF <= frame && frame < def.startupF + def.activeF) {
      active = true;
    }
    if (!active) continue;
    const c = hitboxCenter(f, def);
    out.push({ fighterId: f.id, kind: f.attack.kind, x: c.x, y: c.y, radius: def.radius, hurt: hurtboxRect(f) });
  }
  return out;
}

/** 表示用: ダメージ % に応じた色 (本家と同じく連続グラデーション)。
    白 (低%) → 黄 → 赤 → 暗い赤 (約 300% で最も暗くなる)。 */
export function damageColor(damage: number): string {
  const stops: [number, number, number, number][] = [
    [0, 255, 255, 255],   // 白
    [80, 255, 215, 0],    // 黄
    [150, 255, 68, 68],   // 赤
    [300, 110, 10, 30],   // 暗い赤 (マローン)
  ];
  const d = Math.max(0, damage);
  for (let i = 0; i < stops.length - 1; i++) {
    const [p0, r0, g0, b0] = stops[i];
    const [p1, r1, g1, b1] = stops[i + 1];
    if (d <= p1) {
      const k = (d - p0) / (p1 - p0);
      const r = Math.round(r0 + (r1 - r0) * k);
      const g = Math.round(g0 + (g1 - g0) * k);
      const b = Math.round(b0 + (b1 - b0) * k);
      return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
    }
  }
  const [, r, g, b] = stops[stops.length - 1];
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
}
