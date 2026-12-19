"use client";
// フォートナイト風ロビー画面（A班）。
// 本家フォートナイトのロビーを模した画面：装備スキンのキャラプレビュー、
// モード選択（ソロのみ）、画質選択、通算戦績、Vコイン残高、
// プレイ／ロッカー／ショップ／バトルパス／クエストのタブ。
// 試合エンジンより軽くする：Three.js はキャラ1体＋地面だけ、影なし・
// pixelRatio 1、ロビー表示中のみ動作し、アンマウント時に破棄する。
// three は動的 import（await import("three")）のみで読む。
// 試合開始そのものは親（FortniteGame.tsx 側）が行うため、このファイルは
// onPlay コールバックを呼ぶだけ。FortniteGame.tsx への統合は親が行う。
import { useEffect, useRef, useState } from "react";
import {
  EMOTICONS,
  TOYS,
  getEquippedSkin,
  isOnePieceSaleActive,
  type ContrailDef,
  type FortniteSkin,
  type GliderDef,
  type PickaxeDef,
  type SidekickDef,
  type SprayDef,
} from "@/lib/fortniteCosmetics";
// L-35 サイドキック（Team B）：ロビーでプレイヤーの横に相棒を描く。
import {
  buildSidekickGroup,
  loadEquippedSidekickDef,
  sidekickDefToSkin,
} from "@/lib/fortniteSidekick";
import {
  emotePose,
  getEmoteById,
  getEmoteWheel,
  getEquippedEmote,
  getFavoriteWheel,
  getWheelCosmetics,
  setRecentEmoteId,
  unlockEmote,
  type EmoteDef,
  type EmoteMotion,
} from "@/lib/fortniteEmotes";
/** 裏技 F1/F2（Team C）：ロビーのタイトル隠しコマンド／隠し宝箱のヒント。 */
import {
  FORTNITE_SECRET_EMOTE_ID,
  FORTNITE_SECRET_EMOTE_MSG,
  checkTitleClicks,
} from "@/lib/fortniteSecrets";
import { getVCoinBalance } from "@/lib/fortniteCurrency";
import {
  claimDoomDropLogin,
  isDoomsdayAvailable,
  isDoubleXpActive,
  loadDoomsdayFaction,
  saveDoomsdayFaction,
  winterfestPhase,
  type DoomsdayFaction,
} from "@/lib/fortniteWinterfest";
// シーズン表示（1902 #1）：ロビー上部にシーズン名・テーマ＋終了日を出す。
import { getSeasonDisplay, type FortniteSeasonDisplay } from "@/lib/fortniteSeason";
import { useFullscreen } from "@/lib/useFullscreen";
import { useFortniteMenuNav } from "./useFortniteMenuNav";
import FullscreenButton from "@/components/FullscreenButton";
import {
  LOBBY_BGM_TRACKS,
  emoteMusicFor,
  getLobbyBgmEnabled,
  getLobbyBgmTrackId,
  isLobbyBgmTrackOwned,
  playEmoteMusicPhrase,
  setLobbyBgmEnabled,
  setLobbyBgmTrackId,
  startEmoteMusicForEmote,
  startLobbyBgm,
  stopEmoteMusic,
  stopLobbyBgm,
} from "@/lib/fortniteAudio";
import { RARITY_COLORS, RARITY_LABELS, type DuelBotLevel, type DuelFirstTo, type DuelOptions, type FortniteOnlineSession, type GameMode, type TeamSize } from "@/lib/fortniteTypes";
// フォートナイト Plan B：オンライン 1v1 の部屋作成／参加（2026-11-25・C班）。
// 部屋コードは 6文字。作った／入ったセッションは onPlay の第4引数で
// FortniteGame.tsx へ渡す（ゲーム開始時に sendOnlineReady する）。
import {
  createOnlineRoom,
  joinOnlineRoom,
  leaveOnlineRoom,
  offOnlineError,
  offOnlinePeerJoined,
  onOnlineError,
  onOnlinePeerJoined,
} from "@/lib/fortniteOnlineNet";
import dynamic from "next/dynamic";
// ロビーの初回表示を軽くする：ショップ／ロッカー／バトルパス／クエスト／
// Compete／Winterfest はタブを開いたときだけ読む（静的 import だと
// ロビーを開く前に全画面ぶんの JS を読み切るまで待たされる）。
const FortniteLocker = dynamic(() => import("./FortniteLocker"), { ssr: false });
const FortniteShop = dynamic(() => import("./FortniteShop"), { ssr: false });
const FortniteBattlePass = dynamic(() => import("./FortniteBattlePass"), { ssr: false });
const FortniteQuests = dynamic(() => import("./FortniteQuests"), { ssr: false });
const FortniteCompete = dynamic(() => import("./FortniteCompete"), { ssr: false });
const FortniteWinterfest = dynamic(() => import("./FortniteWinterfest"), { ssr: false });
import FortniteSkinFigure from "./FortniteSkinFigure";
// ロビーの 3D プレビューに顔を付ける（B-A1）。頭メッシュ生成直後に流用する。
import { buildFortniteFace, buildStrawHat, faceParamsForSkin, isStrawHatEnabled, setStrawHatEnabled } from "@/lib/fortniteFace";

export interface FortniteLobbyProps {
  /** プレイするモード（ゼロビルド班で "solo" からモード文字列に拡張）。
   * 1v1 のときは第2引数にデュエルの設定（先取・ライバルLv・サイフォン）を渡す。
   * br / zeroBuild のときは第3引数にチーム人数（1=ソロ／2=デュオ／4=スクワッド）
   * を渡す。デュオ／スクワッドの味方はボット（Plan A）。省略時はソロ。
   * 第4引数 onlineSession：オンライン 1v1 の部屋（ロビーで作成／参加済み）。
   * 渡されたらサーバー権威のオンライン対戦、無ければボット戦。 */
  onPlay: (mode: GameMode, duelOpts?: DuelOptions, teamSize?: TeamSize, onlineSession?: FortniteOnlineSession | null) => void;
  quality: "low" | "medium" | "high";
  onQualityChange: (q: "low" | "medium" | "high") => void;
  savedStats: { wins: number; matches: number; kills: number; bestPlacement: number };
  /** 設定画面を開く（E-02：ヘッダー内に組み込むため追加。未指定なら設定ボタンは出さない）。 */
  onOpenSettings?: () => void;
}

type LobbyTab = "play" | "locker" | "shop" | "battlepass" | "quests" | "compete" | "career" | "winterfest";

/** 最後に選んだモードの保存先（2302 #10：本家は直前のモードを表示する）。 */
export const LAST_MODE_KEY = "xcord:fortnite:lastMode";

/** 保存された最後のモード（無効な値・未保存なら "br"）。 */
export function loadLastMode(): GameMode {
  try {
    if (typeof localStorage === "undefined") return "br";
    const raw = localStorage.getItem(LAST_MODE_KEY);
    if (
      raw === "br" ||
      raw === "zeroBuild" ||
      raw === "creative" ||
      raw === "duel" ||
      raw === "reload"
    ) {
      return raw;
    }
    return "br";
  } catch {
    return "br";
  }
}

/** 最後に選んだモードを保存する（失敗しても遊べる）。 */
export function saveLastMode(mode: GameMode): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(LAST_MODE_KEY, mode);
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

/** モードグリッド（ゼロビルド班・2026-11-25。クリエ班でクリエを、1v1班で1v1を有効化）。 */
const MODE_CARDS: {
  id: GameMode;
  label: string;
  sub: string;
  color: string;
  testId: string;
}[] = [
  { id: "br", label: "バトルロイヤル", sub: "80人", color: "#1565c0", testId: "fortnite-mode-br" },
  { id: "zeroBuild", label: "ゼロビルド", sub: "80人", color: "#00838f", testId: "fortnite-mode-zerobuild" },
  { id: "reload", label: "リロード", sub: "ドゥームズデイ・アイランド", color: "#4a148c", testId: "fortnite-mode-reload" },
  { id: "creative", label: "クリエ", sub: "自分の島", color: "#2e7d32", testId: "fortnite-mode-creative" },
  { id: "duel", label: "1v1", sub: "デュエル", color: "#c62828", testId: "fortnite-mode-duel" },
];

const MODE_PLAY_LABELS: Record<GameMode, string> = {
  br: "バトルロイヤルでプレイ",
  zeroBuild: "ゼロビルドでプレイ",
  creative: "クリエでプレイ",
  duel: "1v1でプレイ",
  reload: "リロードでプレイ",
};

/**
 * マッチメイキング表示から自動で試合を開始するまでの時間（ms。19巡 L-3）。
 * 対戦相手がボットで即開始できるため、待機時間は演出だけの短いものにする。
 */
export const QUEUE_AUTO_START_MS = 800;

const TABS: { id: LobbyTab; label: string }[] = [
  { id: "play", label: "プレイ" },
  { id: "locker", label: "ロッカー" },
  { id: "shop", label: "ショップ" },
  { id: "battlepass", label: "バトルパス" },
  { id: "quests", label: "クエスト" },
  { id: "compete", label: "Compete" },
  { id: "career", label: "Career" },
  { id: "winterfest", label: "🎁 Winterfest" },
];

const QUALITY_LABELS: Record<FortniteLobbyProps["quality"], string> = {
  low: "低",
  medium: "中",
  high: "高",
};

/** エモートのモーション → 表示アイコン（ロッカー・ショップと同じ対応）。 */
const EMOTE_ICONS: Record<string, string> = {
  wave: "👋",
  dance: "💃",
  cheer: "🎉",
  taunt: "😤",
  floss: "🕺",
  robot: "🤖",
  bow: "🙇",
  laugh: "😂",
  spin: "🌀",
};

/** 装備スキンの読み込みに失敗したときのフォールバック色。 */
const FALLBACK_SKIN: FortniteSkin = {
  id: "default",
  name: "ブルー・ルーキー",
  rarity: "common",
  shirtColor: "#2f6fd0",
  pantsColor: "#1e3a5f",
  skinColor: "#f2c89b",
  accentColor: "#7fb3ff",
  price: 0,
};

function loadEquippedSkin(): FortniteSkin {
  try {
    return getEquippedSkin();
  } catch {
    return FALLBACK_SKIN;
  }
}

function loadVCoinBalance(): number {
  try {
    return getVCoinBalance();
  } catch {
    return 0;
  }
}

/** 色付き div で組んだ簡易キャラ（three 読み込み失敗時のフォールバック）。
 * 共有コンポーネント FortniteSkinFigure と同じ形（scale=1）。 */
function CssSkinPreview({ skin }: { skin: FortniteSkin }): React.JSX.Element {
  return <FortniteSkinFigure skin={skin} scale={1} />;
}

/**
 * 装備スキンの Three.js プレビュー。箱で組んだキャラ1体＋地面のみ。
 * three はここで動的 import し、読み込み・WebGL 初期化に失敗したら
 * CSS プレビューへフォールバックする。アンマウント時は RAF 停止・
 * ジオメトリ／マテリアル破棄・renderer 破棄・canvas 除去を行う。
 * playingEmote が渡されるとそのモーションをループ再生する
 * （腕は肩を支点にしたグループで回し、体も跳ねる）。
 * キャンセル（playingEmote が null になる）まで踊り続ける。
 */
/**
 * スキンの3Dプレビュー（ロビー・ロッカー共用）。three を動的 import する。
 * 19巡 L-4：グライダー／ツルハシ／コントレイル／スプレーも同じシーンに
 * 描けるよう、任意の装備品を渡せる（渡したものだけ描く）。
 */
export function SkinPreview3D({
  skin,
  playingEmote,
  playKey,
  strawHat,
  glider,
  pickaxe,
  contrail,
  spray,
  sidekick,
}: {
  skin: FortniteSkin;
  playingEmote: EmoteDef | null;
  playKey: number;
  /** 麦わら帽子（ワンピースコラボ・チケット2）を頭に付けるか。 */
  strawHat: boolean;
  /** グライダー（渡すと頭上にキャノピーを描く。19巡 L-4）。 */
  glider?: GliderDef | null;
  /** ツルハシ（渡すと右手に持たせる。19巡 L-4）。 */
  pickaxe?: PickaxeDef | null;
  /** コントレイル（渡すと背後に軌跡を描く。19巡 L-4）。 */
  contrail?: ContrailDef | null;
  /** スプレー（渡すと背後の壁に描く。19巡 L-4）。 */
  spray?: SprayDef | null;
  /** L-35 サイドキック（渡すとプレイヤーの横に小さめの相棒を描く。null＝なし）。 */
  sidekick?: SidekickDef | null;
}): React.JSX.Element {
  const mountRef = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  // 再生中のエモート（モーション＋開始時刻）。シーンを作り直さずに読む。
  const emoteRef = useRef<{ motion: EmoteMotion; startedAt: number } | null>(null);

  useEffect(() => {
    emoteRef.current = playingEmote
      ? { motion: playingEmote.motion, startedAt: performance.now() }
      : null;
  }, [playingEmote, playKey]);

  useEffect(() => {
    let cancelled = false;
    let rafId = 0;
    let cleanup: (() => void) | undefined;

    (async () => {
      try {
        const THREE = await import("three");
        if (cancelled) return;
        const mount = mountRef.current;
        if (!mount) return;

        const renderer = new THREE.WebGLRenderer({
          antialias: true,
          alpha: true,
          powerPreference: "low-power",
        });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.15;
        renderer.setSize(280, 340);
        renderer.domElement.style.display = "block";
        mount.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(42, 280 / 340, 0.1, 100);
        camera.position.set(0, 1.5, 4.6);
        camera.lookAt(0, 1.0, 0);

        scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x5d8a44, 1.0));
        const dir = new THREE.DirectionalLight(0xfff1d6, 2.0);
        dir.position.set(3, 5, 4);
        scene.add(dir);
        // 逆側からの弱いフィルライト（影側が真っ黒にならないように）。
        const fill = new THREE.DirectionalLight(0xbfe0ff, 0.55);
        fill.position.set(-4, 2, -3);
        scene.add(fill);

        const shirt = new THREE.Color(skin.shirtColor);
        const pants = new THREE.Color(skin.pantsColor);
        const skinC = new THREE.Color(skin.skinColor);
        const accent = new THREE.Color(skin.accentColor);

        const character = new THREE.Group();
        const shirtMat = new THREE.MeshLambertMaterial({ color: shirt });
        const pantsMat = new THREE.MeshLambertMaterial({ color: pants });
        const skinMat = new THREE.MeshLambertMaterial({ color: skinC });
        const accentMat = new THREE.MeshLambertMaterial({ color: accent });
        type LobbyMaterial = typeof shirtMat;
        const box = (
          w: number,
          h: number,
          d: number,
          material: LobbyMaterial,
          x: number,
          y: number,
          z = 0,
        ) => {
          const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
          mesh.position.set(x, y, z);
          return mesh;
        };
        // 脚・靴
        character.add(box(0.24, 0.62, 0.24, pantsMat, -0.14, 0.31));
        character.add(box(0.24, 0.62, 0.24, pantsMat, 0.14, 0.31));
        character.add(box(0.26, 0.12, 0.34, accentMat, -0.14, 0.06, 0.04));
        character.add(box(0.26, 0.12, 0.34, accentMat, 0.14, 0.06, 0.04));
        // 胴体・アクセントライン
        character.add(box(0.62, 0.66, 0.34, shirtMat, 0, 0.95));
        character.add(box(0.64, 0.1, 0.36, accentMat, 0, 1.1));
        // 腕・手（肩を支点にしたグループ。エモートで回すためメッシュを
        // 肩から -0.29 / 手を -0.62 にずらして入れる）
        const makeArm = (side: -1 | 1) => {
          const arm = new THREE.Group();
          arm.position.set(0.4 * side, 1.28, 0);
          const armMesh = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.58, 0.16), shirtMat);
          armMesh.position.y = -0.29;
          arm.add(armMesh);
          const hand = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.12, 0.16), skinMat);
          hand.position.y = -0.62;
          arm.add(hand);
          character.add(arm);
          return arm;
        };
        const leftArm = makeArm(-1);
        const rightArm = makeArm(1);
        // 頭・アクセントのバンド
        // 顔（B-A1）：頭メッシュ生成直後に buildFortniteFace を流用する。
        // headSize 0.42（ロビーの頭）で、顔はスキンごとのパラメータ。
        const headMesh = box(0.42, 0.42, 0.42, skinMat, 0, 1.52);
        headMesh.add(
          buildFortniteFace(THREE, {
            skinColor: skin.skinColor,
            headSize: 0.42,
            params: faceParamsForSkin(skin.id),
          }),
        );
        // 麦わら帽子（ワンピースコラボ・チケット2）：オンのときだけ頭に付ける。
        if (strawHat) {
          headMesh.add(buildStrawHat(THREE, { headSize: 0.42 }));
        }
        character.add(headMesh);
        character.add(box(0.44, 0.1, 0.44, accentMat, 0, 1.74));
        // グライダー（19巡 L-4）：頭上にキャノピーを広げる（展開時の見た目）。
        if (glider) {
          const canopyMat = new THREE.MeshLambertMaterial({
            color: new THREE.Color(glider.colors.canopy),
          });
          const frameMat = new THREE.MeshLambertMaterial({
            color: new THREE.Color(glider.colors.frame),
          });
          const canopy = new THREE.Group();
          canopy.position.set(0, 2.25, 0);
          const wingL = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.06, 0.55), canopyMat);
          wingL.position.set(-0.45, 0.08, 0);
          wingL.rotation.z = 0.18;
          canopy.add(wingL);
          const wingR = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.06, 0.55), canopyMat);
          wingR.position.set(0.45, 0.08, 0);
          wingR.rotation.z = -0.18;
          canopy.add(wingR);
          const strut = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.5, 0.06), frameMat);
          strut.position.set(0, -0.18, 0);
          canopy.add(strut);
          character.add(canopy);
        }
        // ツルハシ（19巡 L-4）：右手に持たせる（右腕のグループに入れてポーズに追従）。
        if (pickaxe) {
          const handleMat = new THREE.MeshLambertMaterial({
            color: new THREE.Color(pickaxe.colors.handle),
          });
          const headMat = new THREE.MeshLambertMaterial({
            color: new THREE.Color(pickaxe.colors.head),
          });
          const tool = new THREE.Group();
          tool.position.set(0, -0.62, 0.06);
          const handle = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.7, 0.06), handleMat);
          tool.add(handle);
          const head = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.1, 0.1), headMat);
          head.position.set(0, 0.32, 0);
          tool.add(head);
          rightArm.add(tool);
        }
        // コントレイル（19巡 L-4）：背後に primary→secondary の軌跡を描く。
        if (contrail) {
          const primary = new THREE.Color(contrail.colors.primary);
          const secondary = new THREE.Color(contrail.colors.secondary);
          for (let i = 0; i < 5; i++) {
            const mat = new THREE.MeshLambertMaterial({
              color: i % 2 === 0 ? primary : secondary,
              transparent: true,
              opacity: 0.9 - i * 0.14,
            });
            const dot = new THREE.Mesh(
              new THREE.BoxGeometry(0.16 - i * 0.02, 0.16 - i * 0.02, 0.16 - i * 0.02),
              mat,
            );
            dot.position.set(0, 1.1 - i * 0.22, -0.35 - i * 0.22);
            character.add(dot);
          }
        }
        // スプレー（19巡 L-4）：背後の壁に文字を描く（Canvas テクスチャ）。
        if (spray) {
          const canvas = document.createElement("canvas");
          canvas.width = 128;
          canvas.height = 128;
          const ctx2d = canvas.getContext("2d");
          if (ctx2d) {
            ctx2d.clearRect(0, 0, 128, 128);
            ctx2d.font = "900 64px sans-serif";
            ctx2d.textAlign = "center";
            ctx2d.textBaseline = "middle";
            ctx2d.lineWidth = 8;
            ctx2d.strokeStyle = spray.colors.secondary;
            ctx2d.strokeText(spray.text, 64, 64);
            ctx2d.fillStyle = spray.colors.primary;
            ctx2d.fillText(spray.text, 64, 64);
            const texture = new THREE.CanvasTexture(canvas);
            const wall = new THREE.Mesh(
              new THREE.PlaneGeometry(1.0, 1.0),
              new THREE.MeshBasicMaterial({ map: texture, transparent: true }),
            );
            wall.position.set(0, 1.1, -1.15);
            scene.add(wall);
          }
        }
        scene.add(character);

        // L-35 サイドキック：装備中はプレイヤーの横に小さめの相棒を置く。
        // ロビーのキャラ（高さ約1.79）は試合中のキャラ（約2.42）より小さい
        // ため、サイドキック（約1.35m）も 0.75倍にして並べる。
        let sidekickFigure: ReturnType<typeof buildSidekickGroup> | null = null;
        if (sidekick) {
          sidekickFigure = buildSidekickGroup(THREE, sidekick);
          sidekickFigure.group.scale.setScalar(0.75);
          sidekickFigure.group.position.set(0.85, 0, 0.12);
          scene.add(sidekickFigure.group);
        }
        // 地面（円盤＋アクセントのリング）
        const ground = new THREE.Mesh(
          new THREE.CircleGeometry(1.15, 32),
          new THREE.MeshLambertMaterial({ color: 0x4da33c }),
        );
        ground.rotation.x = -Math.PI / 2;
        scene.add(ground);
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(1.15, 1.3, 32),
          new THREE.MeshBasicMaterial({ color: accent }),
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.01;
        scene.add(ring);

        // チケット2：開いた瞬間に顔が見えるよう、全回転ではなく正面を向いた
        // まま左右にゆっくり揺れる（±20°）だけにする。スピンエモート中だけ
        // 別途回転を足す（蓄積はエモート終了でリセットする）。旧実装は
        // 0.008rad/frame の全回転で、開いて約3秒で顔が横を向いていた。
        let spinAccum = 0;
        let frameCount = 0;
        const tick = () => {
          if (cancelled) return;
          // 弱いPC対策：タブ非表示中は描画しない。エモート再生中でなければ
          // ゆっくり揺れるだけなので 30fps で十分（描画回数を半分にする）。
          frameCount += 1;
          if (document.hidden || (!emoteRef.current && frameCount % 2 === 1)) {
            rafId = requestAnimationFrame(tick);
            return;
          }
          const em0 = emoteRef.current;
          if (em0 && em0.motion === "spin") spinAccum += 0.05;
          else if (!em0) spinAccum = 0;
          character.rotation.y = Math.sin(performance.now() * 0.0011) * 0.35 + spinAccum;
          // エモート再生中は emotePose() の腕・体のポーズを付ける。
          // ループする（2026-11-25 音班 #5：3.1秒の強制停止をやめた）。
          // キャンセル（もう一度ボタンを押す）まで踊り続ける。
          // spin の回転は上の spinAccum で足している（ここでは足さない）。
          const em = emoteRef.current;
          const t = em ? (performance.now() - em.startedAt) / 1000 : 0;
          if (em) {
            const pose = emotePose(em.motion, t);
            leftArm.rotation.x = pose.armLx;
            leftArm.rotation.z = pose.armLz;
            rightArm.rotation.x = pose.armRx;
            rightArm.rotation.z = pose.armRz;
            character.position.y = pose.bodyY;
            character.rotation.z = pose.bodyRotZ;
          } else {
            // 通常ポーズに戻す
            leftArm.rotation.set(0, 0, 0);
            rightArm.rotation.set(0, 0, 0);
            character.position.y = 0;
            character.rotation.z = 0;
          }
          // L-35 サイドキック：プレイヤーと同じ向きで、少しだけ跳ねながら並ぶ。
          if (sidekickFigure) {
            sidekickFigure.group.rotation.y = character.rotation.y;
            const skT = performance.now() * 0.004;
            sidekickFigure.group.position.y = Math.abs(Math.sin(skT)) * 0.04;
            const skSwing = Math.sin(skT) * 0.35;
            sidekickFigure.armL.rotation.x = skSwing;
            sidekickFigure.armR.rotation.x = -skSwing;
            sidekickFigure.legL.rotation.x = -skSwing;
            sidekickFigure.legR.rotation.x = skSwing;
          }
          renderer.render(scene, camera);
          rafId = requestAnimationFrame(tick);
        };
        tick();

        cleanup = () => {
          cancelAnimationFrame(rafId);
          scene.traverse((obj) => {
            const mesh = obj as {
              geometry?: { dispose: () => void };
              material?: { dispose: () => void } | { dispose: () => void }[];
            };
            mesh.geometry?.dispose();
            if (Array.isArray(mesh.material)) {
              mesh.material.forEach((m) => m.dispose());
            } else {
              mesh.material?.dispose();
            }
          });
          renderer.dispose();
          renderer.domElement.remove();
        };
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      cleanup?.();
    };
  }, [skin, strawHat, glider, pickaxe, contrail, spray, sidekick]);

  // L-35 サイドキック：three が使えないときの CSS フォールバックでも、
  // 装備中はプレイヤーの横に小さめの相棒（色付き div）を並べる。
  if (failed) {
    return (
      <div style={{ display: "flex", alignItems: "flex-end", gap: 4 }}>
        <CssSkinPreview skin={skin} />
        {sidekick ? (
          <FortniteSkinFigure skin={sidekickDefToSkin(sidekick)} scale={0.45} />
        ) : null}
      </div>
    );
  }
  const previewLabel = [
    `${skin.name}のプレビュー`,
    glider ? `グライダー「${glider.name}」` : null,
    pickaxe ? `ツルハシ「${pickaxe.name}」` : null,
    contrail ? `コントレイル「${contrail.name}」` : null,
    spray ? `スプレー「${spray.name}」` : null,
  ]
    .filter((part): part is string => part !== null)
    .join("・");
  return (
    <div
      ref={mountRef}
      aria-label={previewLabel}
      style={{ width: 280, height: 340 }}
    />
  );
}

function loadEquippedEmote(): EmoteDef | null {
  try {
    return getEquippedEmote();
  } catch {
    return null;
  }
}

/** ロビー背景（2026-12-19 見た目作り直し）。
 * 旧実装は紫青グラデーション1枚で AI 感の塊だった。本家のロビーは
 * 島の景色の中にキャラが立つ画面なので、空・太陽・雲・遠くの山・
 * 草原を重ねた景色を CSS の多層背景で描く（画像アセットなし・軽い）。
 * シーズンごとに空と草原の色だけを変える。 */
interface LobbyScenePalette {
  skyTop: string;
  skyHorizon: string;
  hill: string;
  ground: string;
  groundDark: string;
  sun: string;
}

const LOBBY_SCENE_DEFAULT: LobbyScenePalette = {
  skyTop: "#1f6fd0",
  skyHorizon: "#bfe6f7",
  hill: "#5d9e6e",
  ground: "#4da33c",
  groundDark: "#2f7023",
  sun: "#fff3c4",
};

const LOBBY_SCENE_BY_SEASON: Record<string, LobbyScenePalette> = {
  ファーストドロップ: LOBBY_SCENE_DEFAULT,
  ストームチェイサー: {
    skyTop: "#2c4a72",
    skyHorizon: "#9fc3d9",
    hill: "#4d7a68",
    ground: "#3f8a3a",
    groundDark: "#265c22",
    sun: "#e8f2f8",
  },
  トレジャーハンター: {
    skyTop: "#2a7fc4",
    skyHorizon: "#ffe3ae",
    hill: "#7a9e57",
    ground: "#58a83e",
    groundDark: "#356e26",
    sun: "#fff0b0",
  },
  ネオンライダー: {
    skyTop: "#274b8f",
    skyHorizon: "#f7c8d8",
    hill: "#4d7a72",
    ground: "#3f9440",
    groundDark: "#27612a",
    sun: "#ffd9e8",
  },
  フロストフォート: {
    skyTop: "#3a86c8",
    skyHorizon: "#e6f4fc",
    hill: "#a8c8dc",
    ground: "#eef6fb",
    groundDark: "#bcd6e8",
    sun: "#ffffff",
  },
  スカイパイレーツ: {
    skyTop: "#1f7fc0",
    skyHorizon: "#ffd9a8",
    hill: "#5d9e7a",
    ground: "#4da33c",
    groundDark: "#2f7023",
    sun: "#ffe9b0",
  },
};

const LOBBY_SCENE_ONEPIECE: LobbyScenePalette = {
  skyTop: "#1a7fc4",
  skyHorizon: "#ffe0b0",
  hill: "#5d9e6e",
  ground: "#4da33c",
  groundDark: "#2f7023",
  sun: "#fff0b0",
};

/** 景色パレットから多層背景（空・太陽・雲・山・草原）を組み立てる。 */
function lobbySceneBackground(p: LobbyScenePalette): string {
  return [
    // 太陽とにじみ
    `radial-gradient(circle at 82% 16%, ${p.sun} 0 34px, rgba(255,244,200,0.55) 60px, rgba(255,244,200,0) 150px)`,
    // 雲（白い楕円をぼかして重ねる）
    "radial-gradient(ellipse 180px 34px at 18% 18%, rgba(255,255,255,0.9) 55%, rgba(255,255,255,0) 72%)",
    "radial-gradient(ellipse 240px 40px at 58% 10%, rgba(255,255,255,0.75) 55%, rgba(255,255,255,0) 72%)",
    "radial-gradient(ellipse 140px 28px at 88% 34%, rgba(255,255,255,0.7) 55%, rgba(255,255,255,0) 72%)",
    "radial-gradient(ellipse 200px 32px at 34% 32%, rgba(255,255,255,0.55) 55%, rgba(255,255,255,0) 72%)",
    // 遠くの山並み（水平線のシルエット）
    `radial-gradient(ellipse 55% 26% at 8% 72%, ${p.hill} 62%, rgba(0,0,0,0) 63%)`,
    `radial-gradient(ellipse 48% 22% at 92% 74%, ${p.hill} 62%, rgba(0,0,0,0) 63%)`,
    `radial-gradient(ellipse 40% 18% at 52% 76%, ${p.hill} 60%, rgba(0,0,0,0) 61%)`,
    // 草原（手前ほど濃く）
    `linear-gradient(180deg, rgba(0,0,0,0) 68%, ${p.ground} 78%, ${p.groundDark} 100%)`,
    // 空
    `linear-gradient(180deg, ${p.skyTop} 0%, ${p.skyHorizon} 62%, ${p.skyHorizon} 100%)`,
  ].join(", ");
}

/** ワンピースコラボが開催中か（L-46・2026-12-08 D班：ハードコード true を廃止。
 * ショップ側と同じ isOnePieceSaleActive()（fortniteCosmetics.ts。
 * 販売終了 2026-12-05 23:59 UTC）で判定するため、終了時刻の二重管理にならない。
 * 2026-12-08 時点では販売終了済みのため false。 */
export const FORTNITE_ONEPIECE_COLLAB_ACTIVE = isOnePieceSaleActive();

/** シーズン名・コラボ開催状況からロビー背景（島の景色）を決める。 */
export function getLobbyBackgroundGradient(seasonName: string, collabActive = isOnePieceSaleActive()): string {
  if (collabActive) return lobbySceneBackground(LOBBY_SCENE_ONEPIECE);
  return lobbySceneBackground(LOBBY_SCENE_BY_SEASON[seasonName] ?? LOBBY_SCENE_DEFAULT);
}

export default function FortniteLobby({
  onPlay,
  quality,
  onQualityChange,
  savedStats,
  onOpenSettings,
}: FortniteLobbyProps): React.JSX.Element {
  const [tab, setTab] = useState<LobbyTab>("play");
  /** L-47：Equip A Sprite で開くスプライト選択画面の開閉。スプライト系統自体が
   * xcord にまだ無いため、一覧は空（所有スプライト 0件の表示のみ）。本格実装は別ラウンド。 */
  const [spritePanelOpen, setSpritePanelOpen] = useState(false);
  const [skin, setSkin] = useState<FortniteSkin>(() => loadEquippedSkin());
  /** L-35 サイドキック：装備中の相棒（Team A の getEquippedSidekick を読む。未装備＝null）。 */
  const [sidekick, setSidekick] = useState<SidekickDef | null>(null);
  /** 麦わら帽子（ワンピースコラボ・チケット2）：プレビューと試合中の頭に付く。 */
  const [strawHat, setStrawHat] = useState<boolean>(() => {
    try {
      return isStrawHatEnabled();
    } catch {
      return false;
    }
  });
  const handleToggleStrawHat = () => {
    const next = !strawHat;
    setStrawHat(next);
    try {
      setStrawHatEnabled(next);
    } catch {
      // 保存できなくても表示だけ切り替える
    }
  };
  const [vcoins, setVcoins] = useState<number>(() => loadVCoinBalance());
  const [equippedEmote, setEquippedEmote] = useState<EmoteDef | null>(() => loadEquippedEmote());
  const [playingEmote, setPlayingEmote] = useState<EmoteDef | null>(null);
  /** エモートホイール（0902 #1。Bキーで開く。8枠＋お気に入り＋エモーティコン）。 */
  const [wheelOpen, setWheelOpen] = useState(false);
  const [wheelPage, setWheelPage] = useState<0 | 1>(0);
  /** ロビーで使ったエモーティコンの吹き出し表示（2.5秒で消える）。 */
  const [lobbyEmoticon, setLobbyEmoticon] = useState<{ icon: string; name: string; key: number } | null>(null);
  const emoticonTimerRef = useRef<number | null>(null);
  /** 裏技 F1 用：タイトルクリックで隠しエモートを解放したときのメッセージ。 */
  const [secretMsg, setSecretMsg] = useState<string | null>(null);
  /** 裏技 F1 用：ロビーのタイトルのクリック回数。 */
  const titleClicksRef = useRef(0);
  const [playKey, setPlayKey] = useState(0);
  /** フルスクリーン（ロビーにゲームキーは無いので Fキー切替も有効）。 */
  const lobbyRef = useRef<HTMLDivElement | null>(null);
  const { isFullscreen, isSupported, toggle } = useFullscreen(lobbyRef);
  const [bgmOn, setBgmOn] = useState<boolean>(() => {
    try {
      return getLobbyBgmEnabled();
    } catch {
      return false;
    }
  });
  /** 装備中のロビーBGMトラック（#16：ロビーで曲を選べる）。 */
  const [bgmTrackId, setBgmTrackId] = useState<string>(() => {
    try {
      return getLobbyBgmTrackId();
    } catch {
      return "default";
    }
  });
  /** 選択中のモード（既定は前回選んだモード。未保存ならバトルロイヤル。2302 #10）。 */
  const [selectedMode, setSelectedMode] = useState<GameMode>(() => loadLastMode());
  /** チーム人数（Plan A・味方ボット。1=ソロ／2=デュオ／3=トリオ／4=スクワッド。既定はソロ）。 */
  const [teamSize, setTeamSize] = useState<TeamSize>(1);
  /** Doomsday Island の陣営（L-49。アベンジャーズ／ドゥーム）。 */
  const [faction, setFaction] = useState<DoomsdayFaction>(() => loadDoomsdayFaction());
  const doomsdayAvailable = isDoomsdayAvailable();
  const winterfestVisible = winterfestPhase() !== "ended";
  const doubleXpActive = isDoubleXpActive();
  // L-55：ロビー／ロッカー／ショップ／バトルパス等のパッド操作。
  // 左スティック／D-padでフォーカス移動、A決定、B戻る（パネルを閉じる／
  // プレイタブへ戻る）、LB/RBでタブ切替。パッド未接続なら無影響。
  const cycleLobbyTab = (step: 1 | -1) => {
    const visible = TABS.filter((t) => t.id !== "winterfest" || winterfestVisible);
    const idx = visible.findIndex((t) => t.id === tab);
    const next = visible[(idx + step + visible.length) % visible.length];
    if (next) setTab(next.id);
  };
  useFortniteMenuNav(lobbyRef, {
    onTabPrev: () => cycleLobbyTab(-1),
    onTabNext: () => cycleLobbyTab(1),
    onBack: () => {
      if (wheelOpen) setWheelOpen(false);
      else if (spritePanelOpen) setSpritePanelOpen(false);
      else if (tab !== "play") setTab("play");
    },
  });
  // L-53：Doom Drop のログイン配布（12/17〜19）はロビーを開いた時点で受け取る。
  useEffect(() => {
    claimDoomDropLogin();
  }, []);
  /** 1v1 の設定（先取・ライバルのレベル・サイフォン。既定は先取5・Lv7・オン）。 */
  const [duelFirstTo, setDuelFirstTo] = useState<DuelFirstTo>(5);
  const [duelBotLevel, setDuelBotLevel] = useState<DuelBotLevel>(7);
  const [duelSiphon, setDuelSiphon] = useState(true);
  // ---- フォートナイト Plan B：オンライン 1v1 の部屋（2026-11-25・C班） ----
  // onlineSession があれば「フレンドとの対戦」モード。部屋コードは 6文字。
  // 作成＝ホスト（スロット0）、参加＝ゲスト（スロット1）。
  const [onlineSession, setOnlineSession] = useState<FortniteOnlineSession | null>(null);
  /** シーズン表示（1902 #1）：名前・テーマ＋終了日＋残り日数。 */
  const [season, setSeason] = useState<FortniteSeasonDisplay>(() =>
    getSeasonDisplay(),
  );
  const [onlineCodeInput, setOnlineCodeInput] = useState("");
  const [onlineBusy, setOnlineBusy] = useState(false);
  const [onlineError, setOnlineError] = useState<string | null>(null);

  // 相手の参加・通信エラーをロビーに反映する（購読は fortniteOnlineNet
  // のモジュール共有。アンマウント時に外す。試合開始でロビーが消えても
  // 部屋は残すこと。ここで leaveOnlineRoom は呼ばない）。
  useEffect(() => {
    const onPeerJoined = (info: { name?: string }) => {
      const name = typeof info.name === "string" && info.name ? info.name : null;
      if (!name) return;
      setOnlineSession((prev) => (prev ? { ...prev, peerName: name } : prev));
    };
    const onError = (message: string) => {
      setOnlineError(message);
      setOnlineBusy(false);
    };
    onOnlinePeerJoined(onPeerJoined);
    onOnlineError(onError);
    return () => {
      offOnlinePeerJoined(onPeerJoined);
      offOnlineError(onError);
    };
  }, []);

  /** オンライン部屋を作る（ホスト）。先取は 1v1 の設定を使う。 */
  const handleCreateOnlineRoom = async () => {
    if (onlineBusy || onlineSession) return;
    setOnlineBusy(true);
    setOnlineError(null);
    try {
      const created = await createOnlineRoom(duelFirstTo);
      if (created) {
        setOnlineSession({ roomId: created.roomId, code: created.code, slot: 0, peerName: null, firstTo: duelFirstTo });
      }
    } finally {
      setOnlineBusy(false);
    }
  };

  /** コードでオンライン部屋に入る（ゲスト）。 */
  const handleJoinOnlineRoom = async () => {
    if (onlineBusy || onlineSession) return;
    const code = onlineCodeInput.trim().toUpperCase();
    if (!code) {
      setOnlineError("部屋コードを入力してください。");
      return;
    }
    setOnlineBusy(true);
    setOnlineError(null);
    try {
      const session = await joinOnlineRoom(code);
      if (session) setOnlineSession(session);
      // 失敗時は fortniteOnlineNet の onOnlineError が文言を入れる。
    } finally {
      setOnlineBusy(false);
    }
  };

  /** オンライン部屋から出る（試合前のみ。試合中の退出はゲーム画面で行う）。 */
  const handleLeaveOnlineRoom = () => {
    try {
      leaveOnlineRoom();
    } catch {
      // 退出の失敗はロビー表示を妨げない
    }
    setOnlineSession(null);
    setOnlineCodeInput("");
    setOnlineError(null);
  };
  // ロビー表示中のみ BGM を再生する。ロビーを離れる（試合開始・画面離脱＝
  // アンマウント）ときに停止する。BGM がオフのまま戻ってきた場合
  // （勝利画面の BGM が残っている）はここで止める。
  // エモート音楽もロビーを離れるときに止める。
  useEffect(() => {
    if (bgmOn) startLobbyBgm();
    else stopLobbyBgm();
    return () => {
      stopLobbyBgm();
      stopEmoteMusic();
      if (emoticonTimerRef.current !== null) window.clearTimeout(emoticonTimerRef.current);
    };
    // 初回マウント時のみ（トグル操作は handleBgmToggle が行う）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // タブを切り替えたら装備スキンと Vコイン残高を読み直す
  // （ロッカー／ショップでの変更をロビーに反映するため）。
  useEffect(() => {
    setSkin(loadEquippedSkin());
    setVcoins(loadVCoinBalance());
    setEquippedEmote(loadEquippedEmote());
    // L-35 サイドキック：ロッカーでの装備変更もここで読み直す。
    setSidekick(loadEquippedSidekickDef());
    // シーズン表示（1902 #1）も読み直す（日をまたいだ再訪で残り日数が変わるため）。
    setSeason(getSeasonDisplay());
  }, [tab]);

  /** 裏技 F1 (Team C)：ロビーのタイトルを7回クリックすると隠しエモートを解放する。 */
  const handleTitleClick = () => {
    titleClicksRef.current += 1;
    if (!checkTitleClicks(titleClicksRef.current)) return;
    titleClicksRef.current = 0;
    if (unlockEmote(FORTNITE_SECRET_EMOTE_ID)) {
      setSecretMsg(FORTNITE_SECRET_EMOTE_MSG);
    } else {
      setSecretMsg("🕺 隠しエモート「ひみつのダンス」はもう解放ずみだよ。ロッカーで装備できるよ");
    }
  };

  /** エモートの再生を止める（音楽も止める）。 */
  const stopEmote = () => {
    try {
      stopEmoteMusic();
    } catch {
      // 音班の実装待ちでも続行
    }
    setPlayingEmote(null);
  };

  /** 指定したエモートを再生する（ホイール選択・装備中の再生ボタン共通）。
   * 再生中のものがあれば止めてから切り替える。最近使ったエモートの記録も
   * 更新する（ホイール8枠はミミック枠で、最近使った欄は廃止済み）。 */
  const playEmoteById = (id: string) => {
    const def = getEmoteById(id);
    if (!def) return;
    try {
      stopEmoteMusic();
    } catch {
      // 音班の実装待ちでも続行
    }
    setPlayingEmote(def);
    setPlayKey((k) => k + 1);
    // エモートの音・音楽（#4・2330 #22）：EMOTE_MUSIC 表で決める。
    // ダンス系は音楽ループ、それ以外は1フレーズだけ鳴らす。
    // spin・secret-dance・bow・laugh も専用ループ／専用音になる
    // （旧実装は dance の流用・無音だった）。
    try {
      const musicKey = emoteMusicFor(def.id) ?? def.music;
      if (musicKey) {
        if (def.loop) startEmoteMusicForEmote(def.id);
        else playEmoteMusicPhrase(musicKey);
      }
    } catch {
      // 音班の実装待ちでも続行
    }
    try {
      setRecentEmoteId(id);
    } catch {
      // 保存失敗時は無視（ゲームは続行できる）
    }
  };

  const handlePlayEmote = () => {
    if (!equippedEmote) return;
    // 再生中にもう一度押すと停止する（キャンセル。#5 のループ化と対になる）。
    if (playingEmote) {
      stopEmote();
      return;
    }
    playEmoteById(equippedEmote.id);
  };

  /** ロビーでエモーティコンを使う（0902 #1。本家はロビーのPlayタブで
   * エモーティコンも使える）。装備中のエモーティコンをプレビューの上に
   * 吹き出しで2.5秒出す。トイは試合でのみ使えるためロビーでは出さない。 */
  const handleUseLobbyEmoticon = () => {
    const cosmetics = getWheelCosmetics();
    const def = EMOTICONS.find((e) => e.id === cosmetics.emoticonId);
    if (!def) return;
    if (emoticonTimerRef.current !== null) window.clearTimeout(emoticonTimerRef.current);
    setLobbyEmoticon({ icon: def.icon, name: def.name, key: Date.now() });
    emoticonTimerRef.current = window.setTimeout(() => setLobbyEmoticon(null), 2500);
    setWheelOpen(false);
  };

  // エモートホイール（0902 #1。本家はロビーのPlayタブでBキーで開く）。
  // Bキーで開閉（再生中はキャンセルが先。試合中と同じ流儀）、
  // 開いている間は1〜8キーで選択・Esc／Bで閉じる。入力欄では無効。
  // タブを離れたら閉じる。
  useEffect(() => {
    setWheelOpen(false);
  }, [tab]);

  useEffect(() => {
    if (tab !== "play") return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA")
      ) {
        return;
      }
      if (e.code === "KeyB" && !e.repeat) {
        e.preventDefault();
        if (playingEmote) {
          stopEmote();
          return;
        }
        setWheelOpen((o) => !o);
        return;
      }
      if (!wheelOpen) return;
      if (e.code === "Escape") {
        setWheelOpen(false);
        return;
      }
      if (e.code.startsWith("Digit") && !e.repeat) {
        const n = Number(e.code.slice(5));
        if (n >= 1 && n <= 8) {
          const list = wheelPage === 0 ? getEmoteWheel() : getFavoriteWheel();
          const id = list[n - 1];
          if (id) {
            playEmoteById(id);
            setWheelOpen(false);
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // playEmoteById / stopEmote はモジュール関数＋setStateだけで組まれて
    // いるため、ここでは state の依存だけを書く。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, wheelOpen, wheelPage, playingEmote]);

  const handleBgmToggle = () => {
    const next = !bgmOn;
    setBgmOn(next);
    setLobbyBgmEnabled(next);
    if (next) {
      startLobbyBgm();
    } else {
      stopLobbyBgm();
    }
  };

  /** ロビーBGMの曲を変える（#16）。再生中なら次の小節から新しい曲になる
   * （scheduleBgmBar が小節ごとにトラックを読み直すため）。 */
  const handleBgmTrackChange = (id: string) => {
    if (!setLobbyBgmTrackId(id)) return;
    setBgmTrackId(id);
  };

  /**
   * マッチメイキングの待機（19巡 L-3）。本家はプレイ押下後にキューに入り、
   * ロビーに経過タイマーが出て、ロビーに戻ってキャンセルできる。
   * xcord は対戦相手がボットで即開始できるため、待機時間は演出だけ：
   * キュー表示を出して3秒後に自動で開始する（「今すぐ開始」でも開始、
   * 「キャンセル」でロビーに戻る。BGMは開始まで止めない）。
   */
  const [queue, setQueue] = useState<{ startedAt: number } | null>(null);
  const [queueElapsed, setQueueElapsed] = useState(0);
  const queueTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queueTickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const queueStartedAtRef = useRef(0);
  const clearQueueTimers = () => {
    if (queueTimerRef.current !== null) {
      clearTimeout(queueTimerRef.current);
      queueTimerRef.current = null;
    }
    if (queueTickRef.current !== null) {
      clearInterval(queueTickRef.current);
      queueTickRef.current = null;
    }
  };
  // アンマウント時にタイマーを止める（開始済み・キャンセル済みのときは既に止まっている）。
  useEffect(() => () => clearQueueTimers(), []);

  const startMatch = () => {
    clearQueueTimers();
    setQueue(null);
    // 試合開始時にロビー BGM・プレビュー中のエモート音楽を止める
    // （アンマウント時にも止まる）。
    stopLobbyBgm();
    stopEmoteMusic();
    // 選んだモードを保存する（次回ロビーで同じモードを表示する。2302 #10）。
    saveLastMode(selectedMode);
    onPlay(
      selectedMode,
      selectedMode === "duel"
        ? { firstTo: duelFirstTo, botLevel: duelBotLevel, siphon: duelSiphon }
        : undefined,
      // チーム人数は br / zeroBuild のときだけ渡す（duel / creative は渡さない）。
      selectedMode === "br" || selectedMode === "zeroBuild" || selectedMode === "reload" ? teamSize : undefined,
      // オンライン 1v1 の部屋（1v1 で部屋があるときだけ。無ければボット戦）。
      selectedMode === "duel" ? onlineSession : undefined,
    );
  };
  // 自動開始のタイマーが常に最新の startMatch を呼ぶための参照。
  const startMatchRef = useRef(startMatch);
  startMatchRef.current = startMatch;

  /** プレイ押下：キューに入る（19巡 L-3）。3秒後に自動で開始する。 */
  const handlePlay = () => {
    if (queue) return;
    const startedAt = Date.now();
    queueStartedAtRef.current = startedAt;
    setQueueElapsed(0);
    setQueue({ startedAt });
    queueTickRef.current = setInterval(() => {
      setQueueElapsed(
        Math.floor((Date.now() - queueStartedAtRef.current) / 1000),
      );
    }, 500);
    queueTimerRef.current = setTimeout(() => {
      startMatchRef.current();
    }, QUEUE_AUTO_START_MS);
  };

  /** キューをキャンセルしてロビーに戻る（19巡 L-3）。BGMは止めていないため再開不要。 */
  const cancelQueue = () => {
    clearQueueTimers();
    setQueue(null);
    setQueueElapsed(0);
  };

  /** ホイールの表示内容（描画時に毎回読み直す。ロッカーでの変更を反映するため）。 */
  const wheelList = wheelPage === 0 ? getEmoteWheel() : getFavoriteWheel();
  const wheelCosmetics = getWheelCosmetics();
  const wheelEmoticon = EMOTICONS.find((e) => e.id === wheelCosmetics.emoticonId) ?? null;
  const wheelToy = TOYS.find((t) => t.id === wheelCosmetics.toyId) ?? null;

  return (
    <div
      ref={lobbyRef}
      data-testid="fortnite-lobby"
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        minHeight: 420,
        background: getLobbyBackgroundGradient(season.name),
        borderRadius: 12,
        overflow: "hidden",
        color: "#fff",
        textShadow: "0 1px 3px rgba(0,25,50,0.55)",
        userSelect: "none",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {/* L-55：パッド操作のハイライト（フォーカス追従）。 */}
      <style>{`[data-fortnite-menu-nav] :focus-visible { outline: 3px solid #ffd54f !important; outline-offset: 2px; }`}</style>
      {/* ===== ヘッダー：タイトル＋Vコイン残高 ===== */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          padding: "14px 18px 0",
          flexWrap: "wrap",
        }}
      >
        {/* 入口の見た目だけ: 大きな斜体タイトル (他ゲームの入口と共通の言語)。
            クリック回数の裏技 (handleTitleClick) はそのまま。 */}
        <div
          onClick={handleTitleClick}
          title="？"
          className="-skew-x-3 transition hover:brightness-110 active:scale-[0.98]"
          style={{ fontSize: "clamp(30px, 5vw, 44px)", fontWeight: 900, fontStyle: "italic", letterSpacing: 1, lineHeight: 1, textShadow: "0 4px 0 rgba(0,0,0,0.45)", cursor: "pointer", userSelect: "none" }}
        >
          FORTNITE <span style={{ color: "#ffd54f" }}>in xcord</span>
        </div>
        {secretMsg && (
          <div style={{ width: "100%", fontSize: 13, fontWeight: 800, color: "#ffd54f" }}>{secretMsg}</div>
        )}
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            data-testid="fortnite-lobby-bgm-toggle"
            onClick={handleBgmToggle}
            aria-pressed={bgmOn}
            title="ロビーBGMのオン／オフ（ミュート時は無音になります）"
            style={{
              fontSize: 14,
              fontWeight: 700,
              background: bgmOn ? "rgba(255,213,79,0.25)" : "rgba(255,255,255,0.12)",
              border: bgmOn ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
              borderRadius: 999,
              padding: "6px 14px",
              color: "#fff",
              cursor: "pointer",
            }}
          >
            ♪ BGM：{bgmOn ? "オン" : "オフ"}
          </button>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 14, fontWeight: 700 }}>
            曲（全{LOBBY_BGM_TRACKS.length}曲）：
            <select
              data-testid="fortnite-lobby-bgm-track"
              value={bgmTrackId}
              onChange={(e) => handleBgmTrackChange(e.target.value)}
              title="ロビーBGMの曲（ロッカーでも選べます。勝利時のセレブレーション音楽とバス降下のイントロ音楽＝Momentsにも使われます）"
              style={{
                fontSize: 14,
                fontWeight: 700,
                background: "rgba(10,30,55,0.45)",
                border: "1px solid rgba(255,255,255,0.4)",
                borderRadius: 999,
                padding: "6px 10px",
                color: "#fff",
                cursor: "pointer",
              }}
            >
              {LOBBY_BGM_TRACKS.map((t) => (
                <option
                  key={t.id}
                  value={t.id}
                  disabled={!isLobbyBgmTrackOwned(t.id)}
                  style={{ color: "#000" }}
                >
                  {isLobbyBgmTrackOwned(t.id) ? t.name : `${t.name}（未入手）`}
                </option>
              ))}
            </select>
          </label>
          <div
            data-testid="fortnite-vcoins-balance"
            style={{
              fontSize: 15,
              fontWeight: 800,
              background: "rgba(10,30,55,0.45)",
              borderRadius: 999,
              padding: "6px 14px",
            }}
          >
            <span style={{ color: "#7ee2ff" }}>V</span>コイン： {vcoins.toLocaleString("ja-JP")}
          </div>
          <FullscreenButton isFullscreen={isFullscreen} isSupported={isSupported} onToggle={toggle} />
          {/* 設定ボタン（E-02：従来は FortniteGame 側で絶対配置されヘッダーと
              重なっていたため、ヘッダーの右端クラスタに組み込んだ）。 */}
          {onOpenSettings ? (
            <button
              type="button"
              data-testid="fortnite-lobby-settings"
              onClick={onOpenSettings}
              title="設定（感度・キー変更）"
              style={{
                fontSize: 14,
                fontWeight: 700,
                background: "rgba(10,30,55,0.45)",
                border: "1px solid rgba(255,255,255,0.4)",
                borderRadius: 999,
                padding: "6px 14px",
                color: "#fff",
                cursor: "pointer",
              }}
            >
              設定
            </button>
          ) : null}
        </div>
      </div>

      {/* ===== シーズン表示（1902 #1）：シーズン名・テーマ＋終了日＋残り日数。
          クエスト画面・バトルパス画面と同一の getSeasonDisplay を使う。 ===== */}
      <div
        data-testid="fortnite-lobby-season"
        style={{
          display: "flex",
          alignItems: "center",
          alignSelf: "flex-start",
          gap: 8,
          margin: "12px 18px 0",
          padding: "6px 14px",
          borderRadius: 999,
          background: "rgba(0,0,0,0.28)",
          fontSize: 13,
          flexWrap: "wrap",
        }}
      >
        <span style={{ fontWeight: 800 }}>
          シーズン{season.seasonIndex}「{season.name}」
        </span>
        <span style={{ opacity: 0.75 }}>— {season.theme}</span>
        <span style={{ color: "#ffd54f", fontWeight: 700 }}>
          シーズン終了：{season.endLabel}まであと{season.daysLeft}日
        </span>
      </div>

      {/* ===== Double XP Day（BP-53。12/19 23:00〜12/20 23:00 JST） ===== */}
      {doubleXpActive && (
      <div
        data-testid="fortnite-lobby-double-xp"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          margin: "10px 18px 0",
          padding: "10px 14px",
          borderRadius: 12,
          background: "rgba(255,213,79,0.22)",
          border: "1px solid rgba(255,213,79,0.7)",
          fontSize: 14,
          fontWeight: 800,
          flexWrap: "wrap",
        }}
      >
        <span>Double XP 開催中</span>
        <span style={{ fontWeight: 600 }}>試合XP2倍・12月20日23:00まで</span>
      </div>
      )}

      {/* ===== ワンピースコラボ（チケット2）：本家 Treasure Hunters
          （2026-11-01〜）ではゴーイングメリー号がバトルバスになる。 ===== */}
      {isOnePieceSaleActive() && (
      <div
        data-testid="fortnite-lobby-onepiece"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          margin: "10px 18px 0",
          padding: "10px 14px",
          borderRadius: 12,
          background: "linear-gradient(90deg, rgba(211,47,47,0.35), rgba(255,213,79,0.25))",
          border: "1px solid rgba(255,213,79,0.6)",
          fontSize: 14,
          fontWeight: 800,
          flexWrap: "wrap",
        }}
      >
        <span>ワンピースコラボ開催中！</span>
        <span style={{ fontWeight: 600 }}>
          バトルバスはゴーイングメリー号に！ルフィたちのスキンはショップをチェック
        </span>
      </div>
      )}

      {/* ===== タブ ===== */}
      <div style={{ display: "flex", gap: 6, padding: "12px 18px 0", flexWrap: "wrap" }}>
        {TABS.filter((t) => t.id !== "winterfest" || winterfestVisible).map((t) => (
          <button
            key={t.id}
            data-testid={`fortnite-lobby-tab-${t.id}`}
            onClick={() => setTab(t.id)}
            aria-selected={tab === t.id}
            className="transition hover:brightness-125 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-amber-300/60 active:scale-[0.97]"
            style={{
              minHeight: 44,
              padding: "10px 22px",
              borderRadius: 6,
              transform: "skewX(-8deg)",
              border: "none",
              background: tab === t.id ? "#ffd54f" : "rgba(10,30,55,0.55)",
              color: tab === t.id ? "#1a1a1a" : "#fff",
              fontSize: 15,
              fontWeight: 900,
              fontStyle: "italic",
              letterSpacing: 0.5,
              cursor: "pointer",
              boxShadow: tab === t.id ? "0 4px 0 rgba(0,0,0,0.35)" : "none",
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ===== タブ内容（E-01・E-07：背の低い画面で切れないようスクロール可能に。
          ヘッダー＋タブは固定で、ここだけスクロールする。minHeight: 0 がないと
          flex 子が内容高で膨らみスクロールが発生しないため必須）。 ===== */}
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", overscrollBehavior: "contain", touchAction: "pan-y", padding: 18 }}>
        {tab === "play" && (
          <div
            style={{
              display: "flex",
              gap: 24,
              alignItems: "flex-start",
              justifyContent: "center",
              flexWrap: "wrap",
            }}
          >
            {/* 左〜中央：装備スキンのプレビュー */}
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8, position: "relative" }}>
              {/* ロビーで使ったエモーティコンの吹き出し（0902 #1。2.5秒で消える）。 */}
              {lobbyEmoticon ? (
                <div
                  data-testid="fortnite-lobby-emoticon-bubble"
                  style={{
                    position: "absolute",
                    top: -6,
                    left: "50%",
                    transform: "translateX(-50%)",
                    zIndex: 2,
                    background: "#fff",
                    color: "#222",
                    borderRadius: 999,
                    padding: "6px 14px",
                    fontSize: 20,
                    fontWeight: 800,
                    boxShadow: "0 4px 12px rgba(0,0,0,0.4)",
                    whiteSpace: "nowrap",
                  }}
                >
                  {lobbyEmoticon.icon} {lobbyEmoticon.name}
                </div>
              ) : null}
              <SkinPreview3D skin={skin} playingEmote={playingEmote} playKey={playKey} strawHat={strawHat} sidekick={sidekick} />
              <div style={{ fontSize: 16, fontWeight: 800 }}>
                <span style={{ color: RARITY_COLORS[skin.rarity] }}>{skin.name}</span>
                <span style={{ opacity: 0.75, fontWeight: 400, marginLeft: 8 }}>
                  {RARITY_LABELS[skin.rarity]}
                </span>
              </div>
              {/* 麦わら帽子トグル（ワンピースコラボ・チケット2） */}
              <button
                type="button"
                data-testid="fortnite-lobby-straw-hat-toggle"
                onClick={handleToggleStrawHat}
                aria-pressed={strawHat}
                title="ルフィの麦わら帽子をプレビューと試合中のキャラクターに付ける"
                style={{
                  padding: "6px 16px",
                  borderRadius: 999,
                  border: strawHat ? "2px solid #f2d06b" : "1px solid rgba(255,255,255,0.5)",
                  background: strawHat ? "rgba(242,208,107,0.3)" : "transparent",
                  color: "#fff",
                  fontSize: 14,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                {strawHat ? "麦わら帽子：オン" : "麦わら帽子：オフ"}
              </button>
              {equippedEmote ? (
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14 }}>
                  <span style={{ opacity: 0.8 }}>エモート：{equippedEmote.name}</span>
                  <button
                    type="button"
                    data-testid="fortnite-lobby-emote-play"
                    onClick={handlePlayEmote}
                    style={{
                      padding: "6px 16px",
                      borderRadius: 999,
                      border: "1px solid rgba(255,255,255,0.5)",
                      background: playingEmote !== null ? "rgba(255,255,255,0.15)" : "rgba(255,213,79,0.25)",
                      color: "#fff",
                      fontSize: 14,
                      fontWeight: 700,
                      cursor: "pointer",
                    }}
                  >
                    {playingEmote !== null ? "停止する" : "エモートを再生"}
                  </button>
                  {/* エモートホイール（0902 #1。Bキーでも開く）。 */}
                  <button
                    type="button"
                    data-testid="fortnite-lobby-emote-wheel-open"
                    onClick={() => setWheelOpen(true)}
                    title="Bキーでエモートホイールを開く（ホイールの8枠・お気に入りから選べる）"
                    style={{
                      padding: "6px 16px",
                      borderRadius: 999,
                      border: "1px solid rgba(255,255,255,0.5)",
                      background: "rgba(10,30,55,0.45)",
                      color: "#fff",
                      fontSize: 14,
                      fontWeight: 700,
                      cursor: "pointer",
                    }}
                  >
                    ホイールを開く (B)
                  </button>
                </div>
              ) : null}
            </div>

            {/* 右側：モード選択・プレイ・画質・戦績 */}
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 14,
                minWidth: 260,
                maxWidth: 340,
                flex: 1,
              }}
            >
              <div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  {MODE_CARDS.map((m) => {
                    const selected = selectedMode === m.id;
                    const locked = m.id === "reload" && !doomsdayAvailable;
                    return (
                      <button
                        key={m.id}
                        data-testid={m.testId}
                        disabled={locked}
                        title={locked ? "12月17日開始" : undefined}
                        aria-pressed={selected}
                        className="transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-amber-300/70 active:scale-[0.98]"
                        onClick={() => {
                          setSelectedMode(m.id);
                          saveLastMode(m.id);
                        }}
                        style={{
                          padding: "14px 12px",
                          borderRadius: 12,
                          border: selected ? "3px solid #ffd54f" : "3px solid transparent",
                          background: `linear-gradient(135deg, ${m.color} 0%, rgba(0,0,0,0.45) 130%)`,
                          color: "#fff",
                          fontSize: 17,
                          fontWeight: 900,
                          fontStyle: "italic",
                          cursor: locked ? "not-allowed" : "pointer",
                          textAlign: "left",
                          opacity: locked ? 0.45 : 1,
                          transform: selected ? "translateY(-2px)" : undefined,
                          boxShadow: selected ? "0 10px 24px rgba(0,0,0,0.45)" : "0 4px 12px rgba(0,0,0,0.3)",
                          transition: "transform 120ms ease, box-shadow 120ms ease, filter 120ms ease",
                          textShadow: "0 2px 4px rgba(0,0,0,0.5)",
                        }}
                      >
                        {m.label}
                        <span style={{ display: "block", fontSize: 11, fontWeight: 700, fontStyle: "normal", marginTop: 3, opacity: 0.85 }}>
                          {locked ? "12月17日開始" : m.sub}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {/* L-47：Equip A Sprite（モード選択の下。本家はスプライト装備の入口）。
                    スプライト系統自体が xcord に無いため、開くのは所有スプライト一覧
                    （現状は空）の最小限の画面。本格実装は別ラウンド。 */}
                <button
                  type="button"
                  data-testid="fortnite-equip-sprite"
                  onClick={() => setSpritePanelOpen(true)}
                  style={{
                    marginTop: 8,
                    padding: "10px 16px",
                    borderRadius: 10,
                    border: "1px solid rgba(255,255,255,0.4)",
                    background: "rgba(10,30,55,0.45)",
                    color: "#fff",
                    fontSize: 15,
                    fontWeight: 700,
                    cursor: "pointer",
                    textAlign: "left",
                    width: "100%",
                  }}
                >
                  🧚 Equip A Sprite
                </button>
                {spritePanelOpen && (
                  <div
                    data-testid="fortnite-sprite-panel"
                    style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 8, background: "rgba(255,255,255,0.08)", borderRadius: 10, padding: "12px" }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ fontSize: 14, fontWeight: 700 }}>スプライト</span>
                      <button
                        type="button"
                        data-testid="fortnite-sprite-panel-close"
                        onClick={() => setSpritePanelOpen(false)}
                        style={{ padding: "4px 12px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.4)", background: "transparent", color: "#fff", cursor: "pointer", fontSize: 13 }}
                      >
                        閉じる
                      </button>
                    </div>
                    <div style={{ fontSize: 13, opacity: 0.8 }}>スプライトはまだありません</div>
                  </div>
                )}
                {/* Doomsday Island の陣営選択（L-49）。 */}
                {selectedMode === "reload" && (
                  <div data-testid="fortnite-doomsday-faction" style={{ marginTop: 8, display: "flex", gap: 8 }}>
                    {([
                      { id: "avengers" as DoomsdayFaction, label: "アベンジャーズ", color: "#1565c0" },
                      { id: "doom" as DoomsdayFaction, label: "ドクター・ドゥーム", color: "#2e7d32" },
                    ]).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        data-testid={`fortnite-faction-${f.id}`}
                        aria-pressed={faction === f.id}
                        onClick={() => {
                          setFaction(f.id);
                          saveDoomsdayFaction(f.id);
                        }}
                        style={{
                          flex: 1,
                          padding: "12px 8px",
                          borderRadius: 12,
                          border: faction === f.id ? "3px solid #ffd54f" : "3px solid transparent",
                          background: `linear-gradient(135deg, ${f.color} 0%, rgba(0,0,0,0.5) 130%)`,
                          color: "#fff",
                          fontSize: 15,
                          fontWeight: 900,
                          fontStyle: "italic",
                          cursor: "pointer",
                          textShadow: "0 2px 4px rgba(0,0,0,0.5)",
                        }}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                )}
                {/* チーム人数（Plan A・味方ボット。br / zeroBuild 選択時のみ表示）。 */}
                {(selectedMode === "br" || selectedMode === "zeroBuild" || selectedMode === "reload") && (
                  <div data-testid="fortnite-team-size" style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 8, background: "rgba(255,255,255,0.08)", borderRadius: 10, padding: "10px 12px" }}>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>チーム人数</div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                      {([
                        { size: 1 as TeamSize, label: "ソロ" },
                        { size: 2 as TeamSize, label: "デュオ" },
                        { size: 3 as TeamSize, label: "トリオ" },
                        { size: 4 as TeamSize, label: "スクワッド" },
                      ]).map((t) => (
                        <button
                          key={t.size}
                          data-testid={`fortnite-team-size-${t.size}`}
                          aria-pressed={teamSize === t.size}
                          onClick={() => setTeamSize(t.size)}
                          style={{ padding: "4px 14px", borderRadius: 999, border: teamSize === t.size ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)", background: teamSize === t.size ? "rgba(255,213,79,0.25)" : "transparent", color: "#fff", cursor: "pointer", fontSize: 13 }}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {/* 1v1 の設定（1v1選択時のみ表示。先取・ライバルLv・サイフォン）。 */}
                {selectedMode === "duel" && (
                  <div data-testid="fortnite-duel-options" style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 8, background: "rgba(255,255,255,0.08)", borderRadius: 10, padding: "10px 12px" }}>
                    <div style={{ fontSize: 13, fontWeight: 700 }}>1v1の設定</div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                      先取：
                      {([5, 7, 10] as DuelFirstTo[]).map((n) => (
                        <button
                          key={n}
                          data-testid={`fortnite-duel-firstto-${n}`}
                          aria-pressed={duelFirstTo === n}
                          onClick={() => setDuelFirstTo(n)}
                          style={{ padding: "4px 12px", borderRadius: 999, border: duelFirstTo === n ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)", background: duelFirstTo === n ? "rgba(255,213,79,0.25)" : "transparent", color: "#fff", cursor: "pointer", fontSize: 13 }}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                      ライバル：
                      {([5, 7, 9] as DuelBotLevel[]).map((lv) => (
                        <button
                          key={lv}
                          data-testid={`fortnite-duel-botlevel-${lv}`}
                          aria-pressed={duelBotLevel === lv}
                          onClick={() => setDuelBotLevel(lv)}
                          style={{ padding: "4px 12px", borderRadius: 999, border: duelBotLevel === lv ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)", background: duelBotLevel === lv ? "rgba(255,213,79,0.25)" : "transparent", color: "#fff", cursor: "pointer", fontSize: 13 }}
                        >
                          Lv{lv}
                        </button>
                      ))}
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                      サイフォン（撃破で体力＋50・シールド＋50）：
                      <button
                        data-testid="fortnite-duel-siphon"
                        aria-pressed={duelSiphon}
                        onClick={() => setDuelSiphon(!duelSiphon)}
                        style={{ padding: "4px 12px", borderRadius: 999, border: duelSiphon ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)", background: duelSiphon ? "rgba(255,213,79,0.25)" : "transparent", color: "#fff", cursor: "pointer", fontSize: 13 }}
                      >
                        {duelSiphon ? "オン" : "オフ"}
                      </button>
                    </div>
                    {/* オンライン 1v1（Plan B・2026-11-25・C班）：フレンドとの対戦。
                        部屋を作る（ホスト）かコードで入る（ゲスト）。部屋があれば
                        プレイ開始でオンライン対戦、無ければ従来どおりボット戦。 */}
                    <div data-testid="fortnite-online-duel" style={{ display: "flex", flexDirection: "column", gap: 8, background: "rgba(255,213,79,0.12)", borderRadius: 10, padding: "10px 12px" }}>
                      <div style={{ fontSize: 13, fontWeight: 700 }}>フレンドとの対戦（オンライン）</div>
                      {onlineSession ? (
                        <>
                          <div style={{ fontSize: 13 }}>
                            部屋コード：<span style={{ fontWeight: 800, letterSpacing: 2, color: "#ffd54f" }}>{onlineSession.code}</span>
                            <span style={{ opacity: 0.75 }}>（相手にこのコードを教えてね）</span>
                          </div>
                          <div style={{ fontSize: 12, opacity: 0.85 }}>
                            {onlineSession.peerName
                              ? `${onlineSession.peerName}さんが参加しました。プレイ開始で対戦が始まります。`
                              : "相手を待っています… 相手がコードで入ったらプレイ開始で対戦が始まります。"}
                          </div>
                          <div style={{ fontSize: 12, opacity: 0.85 }}>先取 {onlineSession.firstTo} ／ あなたは{onlineSession.slot === 0 ? "ホスト" : "ゲスト"}</div>
                          <button
                            type="button"
                            data-testid="fortnite-online-leave"
                            onClick={handleLeaveOnlineRoom}
                            style={{ alignSelf: "flex-start", padding: "4px 14px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.4)", background: "transparent", color: "#fff", cursor: "pointer", fontSize: 13 }}
                          >
                            部屋を出る
                          </button>
                        </>
                      ) : (
                        <>
                          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                            <button
                              type="button"
                              data-testid="fortnite-online-create"
                              disabled={onlineBusy}
                              onClick={handleCreateOnlineRoom}
                              style={{ padding: "6px 14px", borderRadius: 999, border: "2px solid #ffd54f", background: "rgba(255,213,79,0.25)", color: "#fff", cursor: onlineBusy ? "wait" : "pointer", fontSize: 13, fontWeight: 700 }}
                            >
                              {onlineBusy ? "作成中…" : "部屋を作る"}
                            </button>
                            <input
                              data-testid="fortnite-online-code-input"
                              value={onlineCodeInput}
                              disabled={onlineBusy}
                              onChange={(e) => setOnlineCodeInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
                              placeholder="コード（6文字）"
                              maxLength={6}
                              aria-label="部屋コード"
                              style={{ width: 120, padding: "6px 10px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.4)", background: "rgba(10,30,55,0.45)", color: "#fff", fontSize: 13, letterSpacing: 2 }}
                            />
                            <button
                              type="button"
                              data-testid="fortnite-online-join"
                              disabled={onlineBusy || onlineCodeInput.trim().length === 0}
                              onClick={handleJoinOnlineRoom}
                              style={{ padding: "6px 14px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.4)", background: "rgba(10,30,55,0.45)", color: "#fff", cursor: onlineBusy || onlineCodeInput.trim().length === 0 ? "not-allowed" : "pointer", fontSize: 13, fontWeight: 700 }}
                            >
                              {onlineBusy ? "参加中…" : "コードで参加"}
                            </button>
                          </div>
                          <div style={{ fontSize: 11, opacity: 0.7 }}>部屋を作ったらコードを相手に教えてね。先取は上の設定を使います。作らない・入らない場合はボットとの1v1になります。</div>
                        </>
                      )}
                      {onlineError && (
                        <div data-testid="fortnite-online-error" style={{ fontSize: 12, fontWeight: 700, color: "#ff9a9a" }}>{onlineError}</div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* マッチメイキングの待機表示（19巡 L-3）。キュー中はプレイ
                  ボタンの代わりに経過タイマー＋今すぐ開始＋キャンセルを出す。 */}
              {queue ? (
                <div
                  data-testid="fortnite-matchmaking-queue"
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    alignItems: "center",
                    background: "rgba(255,255,255,0.08)",
                    borderRadius: 10,
                    padding: "14px 20px",
                  }}
                >
                  <div style={{ fontSize: 16, fontWeight: 800 }}>
                    マッチメイキング中…{" "}
                    <span data-testid="fortnite-queue-timer">
                      {Math.floor(queueElapsed / 60)}:
                      {String(queueElapsed % 60).padStart(2, "0")}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      type="button"
                      data-testid="fortnite-queue-start-now"
                      onClick={startMatch}
                      style={{
                        fontSize: 15,
                        fontWeight: 800,
                        padding: "8px 24px",
                        borderRadius: 999,
                        border: "none",
                        background: "#ffd54f",
                        color: "#222",
                        cursor: "pointer",
                      }}
                    >
                      今すぐ開始
                    </button>
                    <button
                      type="button"
                      data-testid="fortnite-queue-cancel"
                      onClick={cancelQueue}
                      style={{
                        fontSize: 15,
                        fontWeight: 700,
                        padding: "8px 24px",
                        borderRadius: 999,
                        border: "1px solid rgba(255,255,255,0.4)",
                        background: "transparent",
                        color: "#fff",
                        cursor: "pointer",
                      }}
                    >
                      キャンセル
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  data-testid="fortnite-play-button"
                  onClick={handlePlay}
                  className="-skew-x-6 transition hover:brightness-105 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-amber-200/80 active:scale-[0.98] motion-safe:hover:-translate-y-0.5"
                  style={{
                    width: "100%",
                    minHeight: 64,
                    fontSize: 26,
                    fontWeight: 900,
                    fontStyle: "italic",
                    letterSpacing: 1,
                    padding: "16px 32px",
                    borderRadius: 8,
                    border: "none",
                    background: "linear-gradient(180deg,#ffe082 0%,#ffd54f 55%,#ffb300 100%)",
                    color: "#222",
                    cursor: "pointer",
                    boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
                  }}
                >
                  {MODE_PLAY_LABELS[selectedMode]}
                </button>
              )}

              <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
                画質：
                {(["low", "medium", "high"] as const).map((q) => (
                  <button
                    key={q}
                    data-testid={`fortnite-quality-${q}`}
                    onClick={() => onQualityChange(q)}
                    style={{
                      padding: "6px 14px",
                      borderRadius: 999,
                      border: quality === q ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
                      background: quality === q ? "rgba(255,213,79,0.25)" : "transparent",
                      color: "#fff",
                      cursor: "pointer",
                    }}
                  >
                    {QUALITY_LABELS[q]}
                  </button>
                ))}
              </div>

              <div
                data-testid="fortnite-saved-stats"
                style={{
                  fontSize: 14,
                  background: "rgba(10,30,55,0.45)",
                  borderRadius: 10,
                  padding: "10px 18px",
                  lineHeight: 1.8,
                }}
              >
                通算戦績： {savedStats.matches}戦 {savedStats.wins}勝 ・ キル {savedStats.kills} ・ 最高順位{" "}
                {savedStats.bestPlacement > 0 ? `#${savedStats.bestPlacement}` : "—"}
              </div>
            </div>
          </div>
        )}
        {tab === "locker" && <FortniteLocker />}
        {tab === "shop" && <FortniteShop />}
        {tab === "battlepass" && <FortniteBattlePass />}
        {tab === "quests" && <FortniteQuests />}
        {tab === "compete" && <FortniteCompete />}
        {tab === "winterfest" && winterfestVisible && <FortniteWinterfest />}
        {tab === "career" && (
          <div data-testid="fortnite-career" style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 560 }}>
            <div style={{ fontSize: 20, fontWeight: 800 }}>Career</div>
            {savedStats.matches === 0 ? (
              <div style={{ fontSize: 14, background: "rgba(10,30,55,0.45)", borderRadius: 10, padding: "12px 18px" }}>
                まだ戦績がありません
              </div>
            ) : (
              <div
                data-testid="fortnite-career-stats"
                style={{ fontSize: 14, background: "rgba(10,30,55,0.45)", borderRadius: 10, padding: "12px 18px", lineHeight: 1.8 }}
              >
                <div>試合数： {savedStats.matches}</div>
                <div>勝利数： {savedStats.wins}</div>
                <div>勝率： {savedStats.matches > 0 ? `${((savedStats.wins / savedStats.matches) * 100).toFixed(1)}%` : "—"}</div>
                <div>キル： {savedStats.kills}</div>
                <div>1試合あたりのキル： {savedStats.matches > 0 ? (savedStats.kills / savedStats.matches).toFixed(2) : "—"}</div>
                <div>最高順位： {savedStats.bestPlacement > 0 ? `#${savedStats.bestPlacement}` : "—"}</div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* エモートホイール（0902 #1）。Bキーで開く。8枠＋お気に入り＋エモーティコン。
          試合中のホイールと同じ流儀（Bで開閉・1〜8キーで選択・Escで閉じる）。 */}
      {wheelOpen && tab === "play" ? (
        <div
          data-testid="fortnite-lobby-emote-wheel"
          role="dialog"
          aria-label="エモートホイール"
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 10,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(0,0,0,0.6)",
          }}
          onClick={() => setWheelOpen(false)}
        >
          <div
            style={{
              width: "min(560px, 92%)",
              maxHeight: "86%",
              overflowY: "auto",
              overscrollBehavior: "contain",
              touchAction: "pan-y",
              background: "#1b2436",
              border: "2px solid #ffd54f",
              borderRadius: 16,
              padding: 16,
              color: "#fff",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
              <div style={{ fontSize: 17, fontWeight: 800, flex: 1 }}>エモートホイール</div>
              <button
                type="button"
                aria-label="ホイールを閉じる"
                onClick={() => setWheelOpen(false)}
                style={{
                  padding: "4px 12px",
                  borderRadius: 999,
                  border: "1px solid rgba(255,255,255,0.4)",
                  background: "transparent",
                  color: "#fff",
                  fontSize: 14,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                ✕ 閉じる
              </button>
            </div>
            <div style={{ fontSize: 12, color: "#9fb0c3", marginBottom: 12, lineHeight: 1.6 }}>
              1〜8キーまたはクリックで選ぶと踊ります。B／Escで閉じます。ロッカーでホイールの1〜6枠・お気に入りを変えられます。
            </div>
            <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
              <button
                type="button"
                data-testid="fortnite-lobby-emote-wheel-page-main"
                onClick={() => setWheelPage(0)}
                aria-pressed={wheelPage === 0}
                style={{
                  padding: "6px 14px",
                  borderRadius: 999,
                  border: wheelPage === 0 ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
                  background: wheelPage === 0 ? "rgba(255,213,79,0.25)" : "transparent",
                  color: "#fff",
                  fontSize: 13,
                  fontWeight: wheelPage === 0 ? 800 : 400,
                  cursor: "pointer",
                }}
              >
                ホイール（8枠）
              </button>
              <button
                type="button"
                data-testid="fortnite-lobby-emote-wheel-page-fav"
                onClick={() => setWheelPage(1)}
                aria-pressed={wheelPage === 1}
                style={{
                  padding: "6px 14px",
                  borderRadius: 999,
                  border: wheelPage === 1 ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
                  background: wheelPage === 1 ? "rgba(255,213,79,0.25)" : "transparent",
                  color: "#fff",
                  fontSize: 13,
                  fontWeight: wheelPage === 1 ? 800 : 400,
                  cursor: "pointer",
                }}
              >
                お気に入り
              </button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8 }}>
              {wheelList.map((id, i) => {
                const def = id ? getEmoteById(id) : null;
                const sub =
                  wheelPage === 0 && i === 6
                    ? "ビルトイン"
                    : wheelPage === 0 && i === 7
                      ? "ミミック"
                      : `${i + 1}キー`;
                return (
                  <button
                    key={i}
                    type="button"
                    data-testid={`fortnite-lobby-emote-wheel-slot-${i + 1}`}
                    disabled={!def}
                    onClick={() => {
                      if (!def) return;
                      playEmoteById(def.id);
                      setWheelOpen(false);
                    }}
                    title={
                      def
                        ? `${def.name}を踊る（${i + 1}キー）`
                        : wheelPage === 0 && i === 6
                          ? "ビルトイン枠（装備中のスキンのビルトインエモート）"
                          : wheelPage === 0 && i === 7
                            ? "ミミック枠（近くで踊る人のエモートを真似る枠）"
                            : "空き枠（ロッカーのお気に入りで登録）"
                    }
                    style={{
                      padding: "10px 4px",
                      borderRadius: 10,
                      border: "1px solid rgba(255,255,255,0.35)",
                      background: "#0d1420",
                      color: "#fff",
                      cursor: def ? "pointer" : "default",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 4,
                      opacity: def ? 1 : 0.6,
                    }}
                  >
                    <span style={{ fontSize: 26 }} aria-hidden>
                      {def ? EMOTE_ICONS[def.motion] ?? "😤" : "—"}
                    </span>
                    <span style={{ fontSize: 12, fontWeight: 700, textAlign: "center", lineHeight: 1.3 }}>
                      {def?.name ?? "空き"}
                    </span>
                    <span style={{ fontSize: 10, color: "#9fb0c3" }}>{sub}</span>
                  </button>
                );
              })}
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
              <button
                type="button"
                data-testid="fortnite-lobby-emote-wheel-emoticon"
                onClick={handleUseLobbyEmoticon}
                disabled={!wheelEmoticon}
                title={wheelEmoticon ? "ロビーでエモーティコンを使う" : "エモーティコンがありません"}
                style={{
                  padding: "8px 14px",
                  borderRadius: 999,
                  border: "1px solid rgba(255,255,255,0.4)",
                  background: "rgba(10,30,55,0.45)",
                  color: "#fff",
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: wheelEmoticon ? "pointer" : "default",
                  opacity: wheelEmoticon ? 1 : 0.6,
                }}
              >
                {wheelEmoticon ? `${wheelEmoticon.icon} ${wheelEmoticon.name}（エモーティコン）` : "エモーティコンなし"}
              </button>
              <button
                type="button"
                data-testid="fortnite-lobby-emote-wheel-toy"
                disabled
                title="トイは試合中で使えます"
                style={{
                  padding: "8px 14px",
                  borderRadius: 999,
                  border: "1px solid rgba(255,255,255,0.25)",
                  background: "transparent",
                  color: "rgba(255,255,255,0.6)",
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: "default",
                }}
              >
                {wheelToy ? `${wheelToy.icon} ${wheelToy.name}（トイ・試合でのみ使えます）` : "トイなし"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
