// 伝言ゲームのパネル。本家 Gartic Phone 風のワクワクする見た目。
// 遊び自体は Socket.IO の game:* イベントが主経路で、REST (/api/games) は
// 作成と状態取得を担う。課題 (game:step-assigned) は自分宛てだけに届く。
// クライアントの残り時間表示は stepEndsAt からの計算で、fetch 時の
// Date ヘッダーから測ったサーバー時刻との差で補正する。締め切りはサーバーが行う。
// ロジックはそのままに、見た目だけを全面リニューアルしている。
"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { optimizedImageUrl, isAllowedGameDrawingUrl } from "@/lib/imagekitUrl";
import { useSession } from "next-auth/react";
import {
  X, Crown, Gamepad2, LogOut, Play, Eye, UserX,
  Brush, PenLine, HelpCircle, Users, Timer, Sparkles, Check, Minus, Plus, Dices,
} from "lucide-react";
import { getSocket } from "@/lib/socket";
import { useFullscreen } from "@/lib/useFullscreen";
import FullscreenButton from "@/components/FullscreenButton";
import { stopGameWaitIf } from "@/lib/gameWait";
import { setActivitySource } from "@/lib/activity";
import { uploadDrawingPng } from "@/lib/upload";
import { randomGarticPrompt } from "@/lib/garticPrompts";
/** 裏技 G1（Team C）：お題の隠しワード。スコア・進行には触らない。 */
import {
  GARTIC_GOLDEN_TOAST,
  GARTIC_SECRET_HINT,
  isGoldenPrompt,
} from "@/lib/garticSecrets";
import Avatar from "@/components/Avatar";
import DrawingCanvas from "@/components/DrawingCanvas";
import GameRevealModal, { type RevealChain, type RevealScore, parseAnimationFrames, isEmptyRevealChain } from "@/components/GameRevealModal";

const ROUND_LENGTHS = [30, 60, 90];
const GAME_TEXT_MAX = 140;

// G-01 (2026-11-24 B班 + 2026-11-25 B班): 9モード全てが遊べる。
// サーバー班が mode / customPrompts / drawSeconds / guessSeconds に
// 未対応の間も、サーバーは未知フィールドを無視するため UI は壊れない
// (フォールバックは normal・固定お題・roundLength=描画時間)。
export type GarticMode = "normal" | "secret" | "knockoff" | "score" | "sandwich" | "animation" | "speedrun" | "crowd" | "solo";
export const GARTIC_MODES: { value: GarticMode; label: string; desc: string }[] = [
  { value: "normal", label: "NORMAL", desc: "いつもの伝言ゲーム。お題→絵→推測をぐるっと一周" },
  { value: "secret", label: "SECRET", desc: "誰の絵・回答か分からないまま進む。作者名は伏せられます" },
  { value: "knockoff", label: "KNOCK-OFF", desc: "他の人の絵を見本に、そっくり描く模写モード" },
  { value: "score", label: "SCORE", desc: "伝わった度合いで得点！順位を競うモード" },
  { value: "sandwich", label: "SANDWICH", desc: "絵と回答を何層も重ねる。全2Nステップの長い伝言" },
  { value: "animation", label: "ANIMATION", desc: "3コマ描いてコマ撮りアニメに！推測も発表も動いて見える" },
  { value: "speedrun", label: "SPEEDRUN", desc: "描く15秒／推測15秒で駆け抜ける。短時間決戦" },
  { value: "crowd", label: "CROWD", desc: "9人以上・最大30人の大人数でわいわい" },
  { value: "solo", label: "SOLO", desc: "ひとりで伝言。全6ステップをひとりでつなぐ" },
];
// 2026-11-25: 残り5本 (Sandwich / Animation / Speedrun / Crowd / Solo) が
// すべて本実装になったため、近日公開のモードは現在ありません。空のまま残す
// (夜間班のプローブが定数名を参照するため、削除ではなく空配列にする)。
export const GARTIC_COMING_SOON_MODES: { label: string; desc: string }[] = [];
export function garticModeLabel(mode: string | null | undefined): string {
  return GARTIC_MODES.find((m) => m.value === mode)?.label ?? "NORMAL";
}

/** モード別の開始に必要な最少人数。solo → 1人、crowd → 9人、それ以外 → 2人。
 * REST の開始ルート (src/app/api/games/[id]/start/route.ts) と同じ規則。 */
export function garticMinPlayers(mode: GarticMode | string | null | undefined): number {
  if (mode === "solo") return 1;
  if (mode === "crowd") return 9;
  return 2;
}

/** 作成フォームの状態から game:create の payload を作る (プローブ用に export)。
 * customPrompts は空行を除き最大 50 件まで。空なら送らない (固定リストを使う)。
 * モード別の上書き (2026-11-25):
 * - speedrun: zod が roundLength に 30/60/90 しか許可しないため roundLength=60
 *   にし、描画・推測とも 15 秒固定 (drawSeconds=15・guessSeconds=15)。
 * - crowd: maxPlayers は 30 を送る (開始に 9 人以上が必要な大人数モード)。
 * - solo: スキーマの下限が 2 のため maxPlayers=2 を送る (実質1人で遊ぶ)。 */
export function buildGameCreatePayload(opts: {
  channelId: string;
  mode: GarticMode;
  customPromptsText: string;
  drawSeconds: number;
  guessSeconds: number;
  maxPlayers: number;
}): Record<string, unknown> {
  const customPrompts = opts.customPromptsText
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 50)
    .join("\n");
  let drawSeconds = opts.drawSeconds;
  let guessSeconds = opts.guessSeconds;
  // 旧サーバーは roundLength を全ステップに使うため、描画時間を入れて
  // 従来と同じ挙動を保つ (drawSeconds 未対応時のフォールバック)。
  let roundLength = opts.drawSeconds;
  let maxPlayers = opts.maxPlayers;
  if (opts.mode === "speedrun") {
    drawSeconds = 15;
    guessSeconds = 15;
    roundLength = 60;
  }
  if (opts.mode === "crowd") maxPlayers = 30;
  if (opts.mode === "solo") maxPlayers = 2;
  const payload: Record<string, unknown> = {
    channelId: opts.channelId,
    roundLength,
    maxPlayers,
    mode: opts.mode,
    drawSeconds,
    guessSeconds,
  };
  if (customPrompts) payload.customPrompts = customPrompts;
  return payload;
}
// 無料プランの寝起きなどでサーバー応答が遅いとき、画面を固まらせないための
// タイムアウト付き fetch。失敗時は例外を投げる (呼び出し側で握りつぶす)。
async function fetchWithTimeout(url: string, options: RequestInit = {}, ms = 15000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// G-05 Animation: 推測ステップの元ネタをアニメーション再生で見せる。
// フレームは assignment.frames (REST 経由の課題にだけ付く) があればそれを
// 使い、なければ REST でゲームを取得して myAssignment.frames、無ければ
// 元ネタの描画ステップの text (フレーム JSON) から読む。どれも取れなければ
// sourceImageUrl (1フレーム目) を静止画で出すフォールバック。
function AnimationPlayer({
  frames: propFrames,
  sourceImageUrl,
  gameId,
  assignment,
}: {
  frames?: string[] | null;
  sourceImageUrl: string | null;
  gameId: string;
  assignment: any;
}) {
  const [frames, setFrames] = useState<string[] | null>(propFrames && propFrames.length > 0 ? propFrames : null);
  const [frameIdx, setFrameIdx] = useState(0);
  const [playing, setPlaying] = useState(true);
  const assignmentKey = assignment ? `${assignment.stepIndex}:${assignment.kind}:${assignment.chainId ?? ""}` : "";
  useEffect(() => {
    setFrames(propFrames && propFrames.length > 0 ? propFrames : null);
    setFrameIdx(0);
  }, [propFrames, assignmentKey]);
  // ソケット経由の課題には frames が付かないため、無いときだけ REST で取り直す。
  useEffect(() => {
    if ((propFrames && propFrames.length > 0) || !gameId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetchWithTimeout(`/api/games/${gameId}`, {}, 15000);
        const data = await res.json().catch(() => ({}));
        const g = data.game;
        if (!g || cancelled) return;
        const restFrames = g?.myAssignment?.frames;
        if (Array.isArray(restFrames) && restFrames.length > 0) { setFrames(restFrames); return; }
        // 元ネタの描画ステップ (同じチェーンの 1 つ前のステップ) の text から読む。
        const chains = Array.isArray(g?.chains) ? g.chains : [];
        const chain = assignment?.chainId
          ? chains.find((c: any) => c.chainId === assignment.chainId)
          : null;
        const prevStep = chain?.steps?.find((s: any) => s.stepIndex === (assignment?.stepIndex ?? 1) - 1);
        const parsed = parseAnimationFrames(prevStep?.text ?? null);
        if (parsed && parsed.length > 0) { setFrames(parsed); return; }
        // 念のため全チェーンから描画ステップのフレーム JSON を探す。
        for (const c of chains) {
          for (const s of c.steps ?? []) {
            if (s.kind !== "drawing") continue;
            const p = parseAnimationFrames(s.text ?? null);
            if (p && p.length > 0) { setFrames(p); return; }
          }
        }
      } catch {
        // 取れなければ静止画フォールバック (下の描画で sourceImageUrl を出す)。
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId, propFrames, assignmentKey]);
  useEffect(() => {
    if (!frames || frames.length < 2 || !playing) return;
    const t = setInterval(() => setFrameIdx((i) => (i + 1) % frames.length), 500);
    return () => clearInterval(t);
  }, [frames, playing]);
  // 2026-12-15 連続スイープ 0941 B班 新規#2: 保存済みフレームも描画前に
  // games/ 配下 PNG か検証する (提出検証強化前に保存された dm/・他
  // アカウント・外部 URL を全プレイヤーに読み込ませない)。
  const safeFrames = (frames ?? []).filter((f) => typeof f === "string" && isAllowedGameDrawingUrl(f));
  if (safeFrames.length === 0) {
    if (!sourceImageUrl) {
      return (
        <div className="rounded-2xl bg-gray-100 p-4 mb-4 text-sm text-muted text-center">
          前の人の絵がありませんでした。何が描かれていたと思うか、自由に書いてください。
        </div>
      );
    }
    return <SafeGameImage src={sourceImageUrl} alt="前の人が描いた絵" className="w-full rounded-2xl border-4 border-white shadow-lg bg-white mb-4" />;
  }
  return (
    <div className="mb-4">
      <img
        src={optimizedImageUrl(safeFrames[frameIdx % safeFrames.length], 1200)}
        alt={`前の人が描いたアニメーション ${(frameIdx % safeFrames.length) + 1}/${safeFrames.length}コマ目`}
        className="w-full rounded-2xl border-4 border-white shadow-lg bg-white"
      />
      <div className="flex items-center justify-center gap-2 mt-2">
        <button
          type="button"
          onClick={() => setPlaying((v) => !v)}
          className="px-3 py-1.5 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-black"
          aria-pressed={playing}
        >
          {playing ? "⏸ 停止" : "▶ 再生"}
        </button>
        <span className="text-xs font-bold text-muted tabular-nums">コマ {(frameIdx % safeFrames.length) + 1} / {safeFrames.length}</span>
      </div>
    </div>
  );
}

// #31 (2026-11-27 日次スイープ): 推測/元絵の画像が壊れた URL だと
// 壊れた画像アイコンだけになり、再読み込み手段もない。onError で
// エラー表示＋再読み込みボタン (img の key を変えて読み直す) を出す。
// src が変わったら失敗状態をリセットする (別ステップの絵に進んだとき用)。
function SafeGameImage({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => { setFailed(false); }, [src]);
  // 新規#2: games/ 配下 PNG 以外 (dm/・他アカウント・外部) は読み込まない。
  if (failed || !isAllowedGameDrawingUrl(src)) {
    return (
      <div className="rounded-2xl border-4 border-white shadow-lg bg-white p-6 mb-4 text-center">
        <div className="text-sm font-bold text-muted">絵を読み込めませんでした</div>
        <button
          type="button"
          onClick={() => { setFailed(false); setReloadKey((k) => k + 1); }}
          className="mt-2 px-3 py-1.5 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-black"
        >
          もう一度読み込む
        </button>
      </div>
    );
  }
  return <img key={reloadKey} src={optimizedImageUrl(src, 1200)} alt={alt} className={className} onError={() => setFailed(true)} />;
}

function statusLabel(status: string): string {
  switch (status) {
    case "lobby": return "ロビー";
    case "prompt": return "お題を書いています";
    case "drawing": return "絵を描いています";
    case "guessing": return "絵を言葉にしています";
    case "reveal": return "発表中";
    case "finished": return "終了";
    case "cancelled": return "中止";
    default: return status;
  }
}

function kindLabel(kind: string): string {
  if (kind === "prompt") return "お題";
  if (kind === "drawing") return "絵";
  return "推測";
}

export default function GamePanel({
  channelId,
  gameId: initialGameId,
  onClose,
  onMinimize,
}: {
  channelId: string;
  /** null なら新規作成フォームから始める。 */
  gameId: string | null;
  onClose: () => void;
  /** ロビー待機 (最小化)。パネルを閉じて投稿を見に行く。ゲームからは
      抜けない (game:leave を送らない)。親が待機登録して閉じる。 */
  onMinimize?: (gameId: string) => void;
}) {
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id as string | undefined;
  // フルスクリーン (B班 2026-11-26): モーダル全体を対象にする。
  // Fキーは付けない (お題・推測のテキスト入力があるためボタンだけ)。
  const panelRef = useRef<HTMLDivElement | null>(null);
  const { isFullscreen, isSupported, toggle: toggleFullscreen } = useFullscreen(panelRef, { enableFKey: false });
  const [gameId, setGameId] = useState<string | null>(initialGameId);
  const [game, setGame] = useState<any | null>(null);
  const [assignment, setAssignment] = useState<any | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // #29 (2026-11-27 日次スイープ): ゲーム読み込みの失敗フラグ。立つと
  // スピナーではなくエラー＋「もう一度読み込む」ボタンを出す。
  const [loadFailed, setLoadFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [maxPlayers, setMaxPlayers] = useState(10);
  // G-01/G-02/G-09: モード・カスタムお題・フェーズ別タイマー。
  const [mode, setMode] = useState<GarticMode>("normal");
  const [customPrompts, setCustomPrompts] = useState("");
  const [drawSeconds, setDrawSeconds] = useState(60);
  const [guessSeconds, setGuessSeconds] = useState(60);
  // サーバーが mode を返すまでのフォールバック: 作成時に選んだモードを覚える。
  const [createdMode, setCreatedMode] = useState<GarticMode | null>(null);
  const [text, setText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [uploadingDrawing, setUploadingDrawing] = useState(false);
  // 作成しようとしたら既に進行中のゲームがあった場合 (409)、そのゲームの ID。
  const [existingGameId, setExistingGameId] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [starting, setStarting] = useState(false);
  // 他のメンバーが開始ボタンを押したときの「開始中…」表示用。
  // game:starting を受け取ったら立ち、game:state / 終了か 35 秒で消える。
  const [remoteStarting, setRemoteStarting] = useState(false);
  // ソケットの接続状態 (切れている間は参加・提出の応答も遅くなるため表示する)。
  const [connected, setConnected] = useState(() => {
    try { return getSocket().connected; } catch { return false; }
  });
  const [now, setNow] = useState(() => Date.now());
  const [reveal, setReveal] = useState<{ index: number; total: number; chain: RevealChain | null; chains: RevealChain[]; scores?: RevealScore[] | null } | null>(null);
  const [revealOpen, setRevealOpen] = useState(false);
  const [localReveal, setLocalReveal] = useState(false);
  // P2-7: 観戦中かどうか。観戦者は公開 state と発表だけを受け取り、課題は届かず提出もできない。
  const [spectating, setSpectating] = useState(false);
  // 2026-11-20 日次スイープ #7: キックされたかどうか。キック後は
  // 「参加する」ボタンを出さない (サーバー側でも REST join が 403 で
  // 弾く。ソケット側 game:join の対応は server.js 側の残課題)。
  const [kicked, setKicked] = useState(false);
  // 2026-11-20 日次スイープ #11: サーバー時刻との差 (端末時計のズレ補正)。
  // fetchState の Date ヘッダーから測る。残り時間表示とクライアント側の
  // 時間切れ判定に使う。締め切り自体はサーバーが握っている。
  const serverClockOffsetRef = useRef(0);
  // 観戦中かどうかの最新値。再接続ハンドラ (購読 effect のクロージャ) から
  // 読むため ref で持つ。state だけだと effect の依存配列に入っていないため
  // 再接続時に古い false を見て game:watch を再送し損ねる。
  const spectatingRef = useRef(false);
  useEffect(() => { spectatingRef.current = spectating; }, [spectating]);
  const gameRef = useRef<any | null>(null);
  // #6 (2026-12-11 日次スイープ): fetchState の順序ガード用シーケンス。
  const fetchStateSeqRef = useRef(0);
  gameRef.current = game;
  // G-01 (2026-11-25): REST で取得したゲームの mode。server.js の game:state は
  // 新モードを "normal" に寄せてしまうことがあるため、ソケットの state で
  // 上書きせず REST の値を優先する (ロビーのモード表示用)。
  const restModeRef = useRef<string | null>(null);
  // meId の最新値 (ソケット購読 effect のクロージャから読むため ref で持つ)。
  const meIdRef = useRef<string | undefined>(meId);
  useEffect(() => { meIdRef.current = meId; }, [meId]);
  // G-08: 発表の空チェーン自動スキップの状態。busy = 自動送付中 (手動の
  // 「次へ」と競合しないためのフラグ)、count = 連続自動スキップ回数 (最大30)。
  const autoSkipRef = useRef({ busy: false, count: 0 });

  // 親から渡される gameId が変わったら（開いている最中に別の招待カードを
  // 開いた等）、そのゲームに切り替える。パネル内で作成したゲームの ID は
  // prop ではないため、lastPropGameIdRef で prop の変化だけを拾う。
  const lastPropGameIdRef = useRef<string | null>(initialGameId);
  useEffect(() => {
    if (initialGameId === lastPropGameIdRef.current) return;
    lastPropGameIdRef.current = initialGameId;
    setGameId(initialGameId);
    setGame(null);
    setAssignment(null);
    setReveal(null);
    setRevealOpen(false);
    setLocalReveal(false);
    setSpectating(false);
    setKicked(false);
    setCreatedMode(null);
    setExistingGameId(null);
    setError(null);
    setNotice(null);
    setRemoteStarting(false);
    restModeRef.current = null;
    autoSkipRef.current = { busy: false, count: 0 };
  }, [initialGameId]);

  // ロビー待機 (最小化) からの復帰: パネルが開いたら、そのゲームの待機を
  // 止める (フローティング表示を消す)。別ゲームの待機は残す。
  useEffect(() => {
    if (gameId) stopGameWaitIf(gameId);
  }, [gameId]);

  // #29: 別のゲームを開いたら読み込み失敗表示をリセットする。
  useEffect(() => { setLoadFailed(false); }, [gameId]);

  // Discord風アクティビティ表示: 伝言ゲームに参加中は
  // 「🎮 ガーティックフォンで遊び中」を公開する。最小化中 (待機) も参加中のため
  // 出し続け、パネルを閉じる (アンマウント)・抜けると消す。
  useEffect(() => {
    setActivitySource(
      "game",
      gameId ? { type: "playing", label: "ガーティックフォン", detail: "伝言ゲームで遊び中" } : null
    );
    return () => setActivitySource("game", null);
  }, [gameId]);

  const fetchState = useCallback(async (id: string, quiet = false) => {
    // #6 (2026-12-11 日次スイープ): 単調増加のリクエスト ID で順序ガード。
    // 古い応答が後から届いて新しい状態を上書きしないようにする。
    const seq = (fetchStateSeqRef.current += 1);
    try {
      const res = await fetch(`/api/games/${id}`);
      // 2026-11-20 日次スイープ #11: レスポンスの Date ヘッダーから
      // サーバー時刻との差を測り、端末時計のズレを補正する。
      const dateHeader = res.headers.get("date");
      if (dateHeader) {
        const serverMs = Date.parse(dateHeader);
        if (!Number.isNaN(serverMs)) serverClockOffsetRef.current = serverMs - Date.now();
      }
      const data = await res.json().catch(() => ({}));
      // 新しいリクエストが出ている場合、この応答は陳腐化しているので捨てる。
      if (seq !== fetchStateSeqRef.current) return null;
      if (!res.ok) throw new Error(data.error || "ゲームの取得に失敗しました");
      setLoadFailed(false);
      setGame(data.game);
      // G-01: REST の mode を覚えておく (ソケットの game:state より優先する)。
      if (typeof data.game?.mode === "string") restModeRef.current = data.game.mode;
      setAssignment(data.game?.myAssignment ?? null);
      if (data.game?.status === "finished" && data.game?.chains) {
        setReveal({ index: 0, total: data.game.chains.length, chain: data.game.chains[0] ?? null, chains: data.game.chains, scores: data.game?.scores ?? null });
      }
      return data.game;
    } catch (e) {
      if (seq !== fetchStateSeqRef.current) return null;
      // quiet でも「まだゲームを一度も読み込めていない」初回失敗は
      // 無限スピナーにせずリトライ表示にする。再接続時の quiet 再取得
      // (既に game がある) の失敗は表示中のゲームを壊さないため黙る。
      if (!quiet || !gameRef.current) {
        setError(e instanceof Error ? e.message : "ゲームの取得に失敗しました");
        setLoadFailed(true);
      }
      return null;
    }
  }, []);

  // #29: 読み込み失敗時の「もう一度読み込む」。fetchState を再実行し、
  // 成功すれば loadFailed が下りてゲームが表示される。
  const retryLoad = useCallback(() => {
    if (!gameId) return;
    setLoadFailed(false);
    setError(null);
    void fetchState(gameId);
  }, [gameId, fetchState]);

  // 残り時間の表示用 (締め切り自体はサーバー)。
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // 接続状態の表示用。切断→再接続したら参加ルームへ入り直す。
  useEffect(() => {
    const socket = getSocket();
    const update = () => setConnected(socket.connected);
    update();
    socket.on("connect", update);
    socket.on("disconnect", update);
    return () => {
      socket.off("connect", update);
      socket.off("disconnect", update);
    };
  }, []);

  // ソケットが切れている間は REST で 5 秒おきに取り直す。切断中は
  // game:state が届かずロビーが古いままになる (参加者が増えても見えない)
  // ため。復帰したら止める。失敗時は静かに無視する。
  useEffect(() => {
    if (!gameId || connected) return;
    const t = setInterval(() => { void fetchState(gameId, true); }, 5000);
    void fetchState(gameId, true);
    return () => clearInterval(t);
  }, [gameId, connected, fetchState]);

  // ソケット購読: state / 課題 / 発表 / 終了。
  useEffect(() => {
    if (!gameId) return;
    const socket = getSocket();
    const onState = (state: any) => {
      if (!state || state.id !== gameId) return;
      setRemoteStarting(false);
      const prev = gameRef.current;
      // G-01: mode は REST の値を優先する (ソケットの game:state が新モードを
      // "normal" に寄せてしまうため。REST の値が未取得の間だけソケットの値を使う)。
      setGame((cur: any) => (cur ? { ...cur, ...state, mode: restModeRef.current ?? state.mode ?? cur.mode, chains: cur.chains, myAssignment: cur.myAssignment } : state));
      if (!prev || prev.status !== state.status || prev.currentStep !== state.currentStep) {
        // #7: バックグラウンド更新は quiet (失敗時のエラー表示は初回読込/retryLoad だけ)。
        fetchState(gameId, true);
      }
    };
    // ホストが開始ボタンを押した合図。自分以外のメンバーにも「開始中…」を見せる。
    const onStarting = (payload: any) => {
      if (payload?.gameId === gameId) setRemoteStarting(true);
    };
    const onAssigned = (payload: any) => {
      if (payload?.gameId === gameId && payload?.assignment) setAssignment(payload.assignment);
    };
    const onReveal = (payload: any) => {
      if (payload?.gameId !== gameId) return;
      // G-04: game:reveal には Score モードの scores・mode も入る (サーバー班実装済み)。
      setReveal({ index: payload.index ?? 0, total: payload.total ?? 0, chain: payload.chain ?? null, chains: payload.chains ?? [], scores: payload.scores ?? null });
      setLocalReveal(false);
      setRevealOpen(true);
      // G-08: sandwich/solo で現在のチェーンが空チェーン (全ステップ missing)
      // だった場合、ホストのクライアントだけが game:next を1回自動で送る。
      // 受信時 (このハンドラ) にだけ発火し、クリック時には発火しない。
      // server.js の advanceGameReveal はホスト限定・reveal 中限定で、
      // next >= total なら finishGame するため、空チェーンの連続も最後は終了する。
      const revealMode = typeof payload.mode === "string" ? payload.mode : null;
      if ((revealMode === "sandwich" || revealMode === "solo") && payload.chain && isEmptyRevealChain(payload.chain)) {
        const st = autoSkipRef.current;
        const amHost = !!meIdRef.current && gameRef.current?.hostId === meIdRef.current;
        if (amHost && !st.busy && st.count < 30) {
          st.busy = true;
          st.count += 1;
          const done = () => { st.busy = false; };
          // ack が返らないときの安全弁 (10 秒で送付中フラグを戻す)。
          setTimeout(done, 10000);
          const socket = getSocket();
          if (socket.connected) {
            socket.emit("game:next", { gameId }, (res: any) => {
              done();
              if (res?.finished) fetchState(gameId, true).catch(() => {});
            });
          } else {
            fetchWithTimeout(`/api/games/${gameId}/next`, { method: "POST" }, 30000)
              .then(async (r) => {
                const d = await r.json().catch(() => ({}));
                if (d.finished) fetchState(gameId, true).catch(() => {});
              })
              .catch(() => {})
              .finally(done);
          }
        }
      } else {
        // 空でないチェーンが来たら連続カウントをリセットする。
        autoSkipRef.current.count = 0;
      }
    };
    const onEnded = (payload: any) => {
      if (payload?.gameId !== gameId) return;
      setRemoteStarting(false);
      setRevealOpen(false);
      fetchState(gameId, true);
    };
    const onKicked = (payload: any) => {
      if (payload?.gameId === gameId) {
        setNotice("ホストにキックされました");
        setKicked(true);
        fetchState(gameId, true);
      }
    };
    // 再接続したらルームへ入り直して最新状態を取り直す (切断中は
    // game:state が届かないため、復帰後に一覧が古いままになるのを防ぐ)。
    // 観戦中なら game:watch も再送する。サーバーは切断時に観戦登録を消す
    // ため、game:sync だけでは観戦者はルームに入れず画面が凍る (P1-1)。
    // 196V の effect 再実行 (依存配列の connected) と二重になるが、watch の
    // 再送はサーバー側で冪等なため害はない。
    const onReconnect = () => {
      socket.emit("game:sync", { gameId });
      if (spectatingRef.current) socket.emit("game:watch", { gameId });
      fetchState(gameId, true);
    };
    socket.on("game:state", onState);
    socket.on("game:starting", onStarting);
    socket.on("game:step-assigned", onAssigned);
    socket.on("game:reveal", onReveal);
    socket.on("game:ended", onEnded);
    socket.on("game:kicked", onKicked);
    socket.on("connect", onReconnect);
    socket.emit("game:sync", { gameId });
    fetchState(gameId, true);
    return () => {
      socket.off("game:state", onState);
      socket.off("game:starting", onStarting);
      socket.off("game:step-assigned", onAssigned);
      socket.off("game:reveal", onReveal);
      socket.off("game:ended", onEnded);
      socket.off("game:kicked", onKicked);
      socket.off("connect", onReconnect);
    };
  }, [gameId, fetchState]);

  // 「開始中…」が残り続けないよう、35 秒で自動的に消す (state が届けば
  // それより先に消える)。開始が 30 秒でタイムアウトする設計に合わせる。
  useEffect(() => {
    if (!remoteStarting) return;
    const t = setTimeout(() => setRemoteStarting(false), 35000);
    return () => clearTimeout(t);
  }, [remoteStarting]);

  // 2026-11-20 日次スイープ #10: 課題が切り替わったら入力欄を空にする。
  // 前のステップの書きかけが次のステップ (お題→推測など) の入力欄に残り、
  // 誤提出の原因になっていた。stepIndex/kind だけを見るため、同じ
  // ステップ内の再取得では入力中の文字は消えない。
  const assignmentStepKey = assignment ? `${assignment.stepIndex}:${assignment.kind}` : "";
  useEffect(() => { setText(""); }, [assignmentStepKey]);

  const emitWithAck = (event: string, payload: any, timeoutMs = 8000): Promise<any> =>
    new Promise((resolve) => {
      const socket = getSocket();
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        resolve({ ok: false, error: "timeout" });
      }, timeoutMs);
      socket.emit(event, payload, (res: any) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(res ?? { ok: false, error: "no-ack" });
      });
    });

  // モード選択。モード別に作成フォームの既定値を合わせる (speedrun は 15 秒固定、
  // crowd は最大 30 人、solo は定員 2)。payload 側 (buildGameCreatePayload)
  // でも強制するため、フォームの表示と実際の送信がずれても開始条件は保たれる。
  const selectMode = (m: GarticMode) => {
    setMode(m);
    if (m === "speedrun") { setDrawSeconds(15); setGuessSeconds(15); }
    if (m === "crowd") setMaxPlayers(30);
    if (m === "solo") setMaxPlayers(2);
  };

  const createGame = async () => {
    setError(null);
    setExistingGameId(null);
    setLoading(true);
    try {
      const res = await fetch("/api/games", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // G-01/G-02/G-09: mode・customPrompts・drawSeconds・guessSeconds を送る。
        // サーバー未対応でも未知フィールドは無視されるため壊れない。
        body: JSON.stringify(buildGameCreatePayload({
          channelId,
          mode,
          customPromptsText: customPrompts,
          drawSeconds,
          guessSeconds,
          maxPlayers,
        })),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // 進行中のゲームがある (409): エラーで終わらせず、そのゲームを開けるようにする。
        if (res.status === 409 && typeof data.gameId === "string") setExistingGameId(data.gameId);
        throw new Error(data.error || "ゲームの作成に失敗しました");
      }
      setGameId(data.game.id);
      // G-01: サーバーが mode を返すまでのフォールバック用に覚える。
      setCreatedMode(mode);
      getSocket().emit("game:sync", { gameId: data.game.id });
    } catch (e) {
      setError(e instanceof Error ? e.message : "ゲームの作成に失敗しました");
    } finally {
      setLoading(false);
    }
  };

  const joinGame = async () => {
    if (!gameId || joining || kicked) return;
    // #1 (2026-11-27 日次スイープ): ここにあったソロの参加拒否は削除した。
    // サーバー側 (REST/socket の join) にソロ制限はなく、ソロは 1 人で
    // 開始できるのが正しい。クライアントだけで止めると、旧ルール
    // (開始に 2 人必要) と合わせて人数が 2 人に絶対ならなかった。
    // 参加可否はサーバーの定員 (maxPlayers) と開始状態が握る。
    setError(null);
    setJoining(true);
    try {
      // REST 参加とソケット参加を並行して送る (順番に待つと寝起きサーバーで
      // 2 倍遅くなる)。どちらも upsert 化してあるので冪等で、どちらか一方が
      // 通れば参加は成立する。両方ダメなときだけエラーにする。
      const [rest, sock] = await Promise.allSettled([
        fetchWithTimeout(`/api/games/${gameId}/join`, { method: "POST" }),
        emitWithAck("game:join", { gameId }),
      ]);
      const restOk = rest.status === "fulfilled" && rest.value.ok;
      const sockOk = sock.status === "fulfilled" && (sock.value as any)?.ok;
      if (!restOk && !sockOk) {
        const sockErr = sock.status === "fulfilled" ? (sock.value as any)?.error : null;
        setError(
          sockErr === "already-started" ? "ゲームは既に始まっています。次回から参加できます"
          : sockErr === "full" ? "定員に達しています"
          : sockErr === "kicked" ? "ホストにキックされたため、このゲームには参加できません"
          : "参加に失敗しました。通信が不安定なときはもう一度お試しください"
        );
        return;
      }
      // 状態の再取得は裏で (ソケット参加が通っていれば game:state 配信で
      // 一覧は即更新される)。ボタンはここで解放する。
      fetchState(gameId, true).catch(() => {});
    } catch {
      setError("参加に失敗しました。もう一度お試しください");
    } finally {
      setJoining(false);
    }
  };

  const leaveGame = () => {
    if (!gameId) return;
    // 2026-11-20 日次スイープ #8: 進行中・発表中の離脱は確認する。
    // 開始後の再参加は 409 で拒否されるため、誤タップで自分の番・
    // チェーンごと永久に失う。ロビー (いつでも再参加できる) では確認しない。
    const status = gameRef.current?.status;
    if (["prompt", "drawing", "guessing", "reveal"].includes(status)) {
      if (!window.confirm("ゲームの途中です。抜けるとこのゲームには戻れません。抜けますか？")) return;
    }
    // すぐ閉じる。離脱の連絡は裏で送る (サーバーが寝ていても、ソケットの
    // 送信は再接続時に届くし、REST はタイムアウト付き。離脱は冪等で、
    // 全員抜けならサーバー側で cancelled になる)。応答を待ってから閉じる
    // 作りだと、寝起きのサーバーでボタンが死んだように見えていた。
    const id = gameId;
    onClose();
    getSocket().emit("game:leave", { gameId: id });
    // REST 離脱が失敗したら一度だけ再試行する (サーバーの寝起き等で
    // 1 回目がタイムアウトしても、2 回目で届くことが多い)。失敗しても
    // 黙っておく (離脱の通知は出さない)。
    const leaveOnce = () => fetchWithTimeout(`/api/games/${id}/leave`, { method: "POST" }, 10000);
    leaveOnce().catch(() => {
      setTimeout(() => { leaveOnce().catch(() => {}); }, 2000);
    });
  };

  // ヘッダーの ✕: 最小化 (待機登録＋開始時の自動復帰) はロビーのときだけ。
  // 進行中に待機登録すると gameWait が「始まった」とみなして sync 応答で
  // 即座に自動復帰し、✕ で閉じられなくなっていた。進行中・参加していない・
  // 終了/中止済みは素の onClose (ゲームからは抜けない。離脱は leaveGame)。
  const handleClose = () => {
    if (gameId && amActivePlayer && game && game.status === "lobby" && onMinimize) {
      onMinimize(gameId);
      return;
    }
    onClose();
  };

  const startGame = async () => {
    if (!gameId || starting) return;
    setError(null);
    setStarting(true);
    // 開始はソケット (game:start) を先に試す。無料プランの寝起きでは
    // サーバー応答が遅いため 30 秒まで待つ。ただしソケットが切れて
    // いる場合は待っても届かないので、REST へ直行する（切断中の開始が
    // 30 秒も待たされて「遅い」と感じる原因だった）。
    // ソケットがダメなら REST (POST /api/games/[id]/start) で開始する。
    // 参加と同じ二重化で、ソケットが死んでいても開始できるようにする。
    // 裏で始まっている場合は already-started が返るので成功扱いにする。
    // 失敗時はエラーコードを画面に出す（原因の切り分け用）。
    const showKnownError = (code: string | undefined): boolean => {
      if (code === "need-players") {
        setError(gameMode === "solo" ? "開始するには 1 人以上が必要です" : gameMode === "crowd" ? "開始するには 9 人以上が必要です" : "開始するには 2 人以上が必要です");
        return true;
      }
      if (code === "not-host") { setError("ホストだけが開始できます"); return true; }
      if (code === "already-started") { setError(null); fetchState(gameId, true).catch(() => {}); return true; }
      return false;
    };
    // REST 開始 (POST /api/games/[id]/start)。done=true は開始できた
    // (または既に開始済みで showKnownError が処理した) ことを表す。
    const startViaRest = async (): Promise<{ done: boolean; code?: string }> => {
      try {
        const restRes = await fetchWithTimeout(`/api/games/${gameId}/start`, { method: "POST" }, 30000);
        const restData = await restRes.json().catch(() => ({}));
        if (restRes.ok) { setError(null); fetchState(gameId, true).catch(() => {}); return { done: true }; }
        if (showKnownError(restData.error)) return { done: true };
        return { done: false, code: restData.error || "failed" };
      } catch {
        return { done: false, code: "timeout" };
      }
    };
    try {
      // G-08: sandwich/solo は REST 開始を直接呼ぶ (ソケット開始は使わない。
      // server.js の game:start は参加者 N 人分のチェーンしか作らないため、
      // sandwich の 2N 本・solo の 6 本にならない。さらにソケット開始は
      // 2 人未満を need-players で弾くため、1 人の solo も始められない)。
      if (gameMode === "sandwich" || gameMode === "solo") {
        const rest = await startViaRest();
        if (rest.done) return;
        // REST も届かない: 裏で始まっていないか最終確認する。
        const fresh = await fetchState(gameId, true);
        if (fresh && fresh.status !== "lobby") { setError(null); return; }
        setError(`開始できませんでした（${rest.code || "timeout"}）`);
        return;
      }
      let sockCode: string | undefined;
      const socket = getSocket();
      if (socket.connected) {
        const res = await emitWithAck("game:start", { gameId }, 30000);
        if (res?.ok) { fetchState(gameId, true).catch(() => {}); return; }
        if (showKnownError(res?.error)) return;
        sockCode = res?.error as string | undefined;
      }
      const rest = await startViaRest();
      if (rest.done) return;
      // REST も届かない: 裏で始まっていないか最終確認する。
      const fresh = await fetchState(gameId, true);
      if (fresh && fresh.status !== "lobby") { setError(null); return; }
      setError(`開始できませんでした（${rest.code || sockCode || "timeout"}）`);
      return;
    } finally {
      setStarting(false);
    }
  };

  const kickPlayer = async (userId: string) => {
    if (!gameId) return;
    const target = activePlayers.find((p: any) => p.userId === userId);
    if (!window.confirm(`${target?.displayName ?? "このプレイヤー"}をキックしますか？`)) return;
    // ソケットが生きていればソケットでキックし、ダメなら REST へ。
    // 切断中はソケットを待たず REST へ直行する。検証エラーは
    // REST でも同じ結果なので、そこで止める。
    const socket = getSocket();
    if (socket.connected) {
      const res = await emitWithAck("game:kick", { gameId, userId });
      if (res?.ok) { await fetchState(gameId, true); return; }
      if (res?.error && res.error !== "timeout" && res.error !== "failed" && res.error !== "no-ack") {
        setError("キックできませんでした");
        return;
      }
    }
    try {
      const restRes = await fetchWithTimeout(`/api/games/${gameId}/kick`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId }) }, 30000);
      if (restRes.ok) { await fetchState(gameId, true); return; }
      setError("キックできませんでした");
    } catch {
      setError("キックできませんでした");
    }
  };

  const submitText = async (event: "game:submit-prompt" | "game:submit-guess") => {
    if (!gameId) return;
    // #12 (2026-12-11 日次スイープ): テキスト提出にも描画と同じ締切チェックを付ける
    // (サーバー時計補正付き。締切を過ぎた提出はサーバーが拒否するだけだった)。
    const g = gameRef.current;
    if (g?.stepEndsAt && new Date(g.stepEndsAt).getTime() <= Date.now() + serverClockOffsetRef.current) {
      setError("時間切れです");
      return;
    }
    const value = text.trim();
    if (!value || value.length > GAME_TEXT_MAX) return;
    setSubmitting(true);
    setError(null);
    // ソケットが生きていればソケットで提出し、ダメなら REST へ。
    // 切断中はソケットを待たず REST へ直行する。検証エラー
    // (wrong-step 等) は REST でも同じ結果なので、そこで止める。
    const endpoint = event === "game:submit-prompt" ? "submit-prompt" : "submit-guess";
    const showSubmitError = (code: string | undefined) => {
      setError(code === "wrong-step" ? "今はその提出はできません" : code === "rate-limited" ? "提出が多すぎます。少し待ってください" : code === "already-submitted" ? "すでに提出ずみです" : "提出に失敗しました");
    };
    const markSubmitted = async () => {
      setText("");
      setAssignment((a: any) => (a ? { ...a, submitted: true } : a));
      // 裏技 G1 (Team C)：お題にキラキラした言葉が入っていれば、ローカルでだけ祝う
      // （表示だけ。スコア・お題の扱い・他のプレイヤーには何も変わらない）。
      if (event === "game:submit-prompt" && isGoldenPrompt(value)) {
        setNotice(GARTIC_GOLDEN_TOAST);
      }
      // #7: 提出後の再取得は裏で (失敗しても提出自体は済んでいる)。
      await fetchState(gameId, true);
    };
    try {
      const socket = getSocket();
      if (socket.connected) {
        const res = await emitWithAck(event, { gameId, text: value });
        if (res?.ok) { await markSubmitted(); return; }
        // 196V (P2-16): 二重送信でサーバーが already-submitted を返した場合は
        // 提出自体は済んでいるので成功扱いにする (エラー表示にしない)。
        if (res?.error === "already-submitted") { await markSubmitted(); return; }
        if (res?.error && res.error !== "timeout" && res.error !== "failed" && res.error !== "no-ack") { showSubmitError(res.error); return; }
      }
      try {
        const restRes = await fetchWithTimeout(`/api/games/${gameId}/${endpoint}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: value }) }, 30000);
        const restData = await restRes.json().catch(() => ({}));
        if (restRes.ok) { await markSubmitted(); return; }
        if (restData.error === "already-submitted") { await markSubmitted(); return; }
        showSubmitError(restData.error);
      } catch {
        showSubmitError(undefined);
      }
    } finally {
      setSubmitting(false);
    }
  };

  // 描画提出の共通ガード (単発・Animation 共通)。提出できない理由の文言を返す。
  // 196V (P2-16): PNG をアップロードする前にステップの妥当性を確認する。
  // 締め切り後や提出済みの提出では、アップロードだけが残って孤児ファイルに
  // なっていた (サーバーは提出を拒否するがアップロードは取り消せないため)。
  const drawingSubmitBlockedReason = (): string | null => {
    const g = gameRef.current;
    const a = assignment;
    // 2026-11-20 日次スイープ #11: 端末時計のズレを補正した時刻で判定する
    // (補正なしだと時計のずれた端末で「時間切れです」と誤って弾かれる)。
    const stepOver = !!(g?.stepEndsAt && new Date(g.stepEndsAt).getTime() <= Date.now() + serverClockOffsetRef.current);
    if (!g || g.status !== "drawing" || !a || a.kind !== "drawing" || a.submitted || stepOver || (meId && submittedIds.includes(meId))) {
      return stepOver ? "時間切れです" : a?.submitted ? "すでに提出ずみです" : "今は絵の提出はできません";
    }
    return null;
  };
  const showDrawingSubmitError = (code: string | undefined) => {
    setError(code === "invalid-image" ? "絵のアップロードURLが不正です" : code === "wrong-step" ? "今は絵の提出はできません" : code === "already-submitted" ? "すでに提出ずみです" : "提出に失敗しました");
  };
  const markDrawingSubmitted = async () => {
    setAssignment((a: any) => (a ? { ...a, submitted: true } : a));
    if (gameId) await fetchState(gameId, true);
  };

  const submitDrawing = async (blob: Blob) => {
    if (!gameId) return;
    const blocked = drawingSubmitBlockedReason();
    if (blocked) { setError(blocked); return; }
    setUploadingDrawing(true);
    setError(null);
    try {
      const url = await uploadDrawingPng(blob);
      // ソケットが生きていればソケットで提出し、ダメなら REST へ。
      // 切断中はソケットを待たず REST へ直行する。
      const socket = getSocket();
      if (socket.connected) {
        const res = await emitWithAck("game:submit-drawing", { gameId, imageUrl: url });
        if (res?.ok) { await markDrawingSubmitted(); return; }
        // 196V (P2-16): 二重送信で already-submitted が返った場合は提出済み
        // として成功扱いにする。
        if (res?.error === "already-submitted") { await markDrawingSubmitted(); return; }
        if (res?.error && res.error !== "timeout" && res.error !== "failed" && res.error !== "no-ack") { showDrawingSubmitError(res.error); return; }
      }
      try {
        const restRes = await fetchWithTimeout(`/api/games/${gameId}/submit-drawing`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ imageUrl: url }) }, 30000);
        const restData = await restRes.json().catch(() => ({}));
        if (restRes.ok) { await markDrawingSubmitted(); return; }
        if (restData.error === "already-submitted") { await markDrawingSubmitted(); return; }
        showDrawingSubmitError(restData.error);
      } catch {
        showDrawingSubmitError(undefined);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "絵のアップロードに失敗しました。もう一度お試しください");
    } finally {
      setUploadingDrawing(false);
    }
  };

  // G-05 Animation: 3フレームの描画提出。3件の PNG をアップロードし、
  // REST (POST /api/games/[id]/submit-drawing、body {imageUrl: frames[0], frames})
  // を直接呼ぶ。ソケット提出は使わない (ソケットは frames を保存しないため)。
  const submitDrawingFrames = async (blobs: Blob[]) => {
    if (!gameId) return;
    const blocked = drawingSubmitBlockedReason();
    if (blocked) { setError(blocked); return; }
    if (!blobs || blobs.length === 0) { setError("提出に失敗しました"); return; }
    setUploadingDrawing(true);
    setError(null);
    try {
      const urls: string[] = [];
      for (const blob of blobs) urls.push(await uploadDrawingPng(blob));
      const restRes = await fetchWithTimeout(`/api/games/${gameId}/submit-drawing`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ imageUrl: urls[0], frames: urls }) }, 30000);
      const restData = await restRes.json().catch(() => ({}));
      if (restRes.ok) { await markDrawingSubmitted(); return; }
      if (restData.error === "already-submitted") { await markDrawingSubmitted(); return; }
      showDrawingSubmitError(restData.error);
    } catch (e) {
      setError(e instanceof Error ? e.message : "絵のアップロードに失敗しました。もう一度お試しください");
    } finally {
      setUploadingDrawing(false);
    }
  };

  const nextPendingRef = useRef(false);
  const nextReveal = async () => {
    // 連打でチェーンが飛ばないよう送信中は再入を止める。
    if (nextPendingRef.current) return;
    nextPendingRef.current = true;
    try {
      await nextRevealInner();
    } finally {
      nextPendingRef.current = false;
    }
  };

  const nextRevealInner = async () => {
    if (!gameId) return;
    // G-08: 空チェーンの自動スキップ送付中は、手動の「次へ」と競合して
    // 2つ進んでしまうため送らない (自動送付の ack か 10 秒の安全弁で戻る)。
    if (autoSkipRef.current.busy) return;
    // ソケットが生きていればソケットで進め、ダメなら REST へ。
    // 切断中はソケットを待たず REST へ直行する。検証エラー
    // (not-host / not-reveal) は REST でも同じ結果なので、そこで止める。
    const socket = getSocket();
    if (socket.connected) {
      const res = await emitWithAck("game:next", { gameId });
      if (res?.ok) {
        if (res.finished) await fetchState(gameId, true);
        return;
      }
      if (res?.error && res.error !== "timeout" && res.error !== "failed" && res.error !== "no-ack") {
        setError("発表を進められませんでした");
        return;
      }
    }
    try {
      const restRes = await fetchWithTimeout(`/api/games/${gameId}/next`, { method: "POST" }, 30000);
      const restData = await restRes.json().catch(() => ({}));
      if (restRes.ok) {
        if (restData.finished) { await fetchState(gameId, true); return; }
        // REST では game:reveal が自分のソケットには届かないため、
        // 手元の chains から進んだ発表を自分で表示する。
        if (typeof restData.index === "number" && reveal?.chains?.length) {
          const chains = reveal.chains;
          if (chains[restData.index]) {
            setReveal({ index: restData.index, total: chains.length, chain: chains[restData.index], chains, scores: reveal?.scores ?? null });
          }
        }
        return;
      }
      setError("発表を進められませんでした");
    } catch {
      setError("発表を進められませんでした");
    }
  };

  const openReveal = async () => {
    setLocalReveal(false);
    // ソケットが生きていれば game:reveal で reveal が届いているので
    // そのまま開く。切れていると reveal が null のままボタンが死ぬため、
    // 最新状態を REST で取り直し、chains があればローカルで開く。
    if (reveal?.chains?.length) { setRevealOpen(true); return; }
    const fresh = gameId ? await fetchState(gameId, true) : null;
    const chains = fresh?.chains ?? gameRef.current?.chains;
    if (chains?.length) {
      setReveal({ index: 0, total: chains.length, chain: chains[0] ?? null, chains, scores: (fresh as any)?.scores ?? (gameRef.current as any)?.scores ?? null });
      setRevealOpen(true);
    } else {
      setError("発表を読み込めませんでした。もう一度お試しください");
    }
  };

  const openResults = async () => {
    // #10 (2026-12-11 日次スイープ): 終了済みゲームの結果は REST の chains から
    // ローカルでめくる。openReveal と同じく、まず最新状態を取り直す
    // (ソケット切断中に終わったゲームでは手元の chains が空のままのため)。
    // 失敗時はエラー表示を出し、ボタンから再試行できる。
    if (!game?.chains?.length) {
      const fresh = gameId ? await fetchState(gameId, true) : null;
      const chains = (fresh as any)?.chains ?? gameRef.current?.chains;
      if (chains?.length) {
        setReveal({ index: 0, total: chains.length, chain: chains[0], chains, scores: (fresh as any)?.scores ?? (gameRef.current as any)?.scores ?? null });
        setLocalReveal(true);
        setRevealOpen(true);
      } else {
        setError("結果を読み込めませんでした。もう一度お試しください");
      }
      return;
    }
    setReveal({ index: 0, total: game.chains.length, chain: game.chains[0], chains: game.chains, scores: (game as any)?.scores ?? null });
    setLocalReveal(true);
    setRevealOpen(true);
  };

  // 196V: 終了画面から作成フォームへ戻る (人数・秒数の設定はそのまま)。
  const playAgain = () => {
    setGameId(null);
    setGame(null);
    setAssignment(null);
    setReveal(null);
    setRevealOpen(false);
    setLocalReveal(false);
    setSpectating(false);
    setKicked(false);
    setCreatedMode(null);
    setExistingGameId(null);
    setError(null);
    setNotice(null);
    setRemoteStarting(false);
    autoSkipRef.current = { busy: false, count: 0 };
  };

  // 2026-11-20 日次スイープ #11: サーバー時刻との差で補正した残り時間。
  const remainingSec = game?.stepEndsAt ? Math.max(0, Math.floor((new Date(game.stepEndsAt).getTime() - (now + serverClockOffsetRef.current)) / 1000)) : null;
  const isHost = game?.hostId === meId;
  const mePlayer = game?.players?.find((p: any) => p.userId === meId);
  const amActivePlayer = !!mePlayer && !mePlayer.leftAt;
  const activePlayers = (game?.players ?? []).filter((p: any) => !p.leftAt);
  const emptySeats = game ? Math.max(0, game.maxPlayers - activePlayers.length) : 0;
  const submittedIds: string[] = game?.submittedUserIds ?? [];
  const isPlaying = game && ["prompt", "drawing", "guessing"].includes(game.status);
  // G-01: サーバーが返す mode が正。未対応の間は作成時に選んだモードで代用。
  const gameMode: GarticMode = (game?.mode as GarticMode | undefined) ?? createdMode ?? "normal";
  const isSecretMode = gameMode === "secret";
  // G-01 (2026-11-25): モード別の開始に必要な最少人数。solo → 1人、crowd → 9人。
  const minPlayersToStart = garticMinPlayers(gameMode);
  // G-09: フェーズ別の制限時間 (サーバー未対応時は roundLength)。
  const stepSeconds = assignment?.kind === "drawing"
    ? (game?.drawSeconds ?? game?.roundLength)
    : assignment?.kind === "guessing"
      ? (game?.guessSeconds ?? game?.roundLength)
      : game?.roundLength;
  const timerPct = isPlaying && remainingSec !== null && stepSeconds
    ? Math.max(0, Math.min(100, (remainingSec / stepSeconds) * 100))
    : 100;
  const timerLow = remainingSec !== null && remainingSec <= 10;

  // P2-7: 観戦の登録・解除。進行中・発表中のゲームで、参加していないチャンネル
  // メンバーがこのパネルを開いたら自動で観戦に入る (game:watch)。
  // 観戦中は game:state / game:reveal が届き、進行が見られる。
  // 参加者になった場合 (ロビーで参加) やパネルを閉じた場合は解除する。
  // 196V (P1-1): 依存配列に connected を入れ、ソケット切断→再接続でも
  // effect が再実行されて game:watch を再送する (再接続で観戦登録を復旧)。
  // クリーンアップの unwatch は接続中だけ送る。切断時に送ってもサーバー側が
  // 切断検知で観戦登録を消すため不要で、切断中の emit は再接続時にまとめて
  // 届いて再送した watch を打ち消す恐れがあるため。
  useEffect(() => {
    if (!gameId || !game) return;
    const watchable = ["prompt", "drawing", "guessing", "reveal"].includes(game.status);
    if (!watchable || amActivePlayer) return;
    const socket = getSocket();
    let stopped = false;
    socket.emit("game:watch", { gameId }, (res: any) => {
      if (!stopped && res?.ok) setSpectating(true);
    });
    return () => {
      stopped = true;
      if (socket.connected) socket.emit("game:unwatch", { gameId });
      setSpectating(false);
    };
  }, [gameId, game?.status, amActivePlayer, connected]);

  return (
    <div ref={panelRef} className="fixed inset-0 z-50 game-shell overflow-y-auto" role="dialog" aria-label="伝言ゲーム">
      <div className="min-h-full flex flex-col items-center px-3 py-4 sm:py-6">
        <div className="w-full max-w-3xl">
          {/* ヘッダー */}
          <div className="flex items-center gap-3 mb-4 game-pop">
            <span className="w-11 h-11 rounded-2xl flex items-center justify-center text-white shadow-lg game-float shrink-0" style={{ background: "linear-gradient(135deg,#7c5cff,#ff5c8a)" }}>
              <Gamepad2 size={24} />
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-white font-black text-xl leading-tight tracking-tight">伝言ゲーム</div>
              <div className="text-white/60 text-xs">
                {game ? statusLabel(game.status) : "お題 → 絵 → 推測、ぐるっと伝言"}
              </div>
            </div>
            {isPlaying && remainingSec !== null && (
              <span className={`px-3 py-1.5 rounded-full font-black text-sm tabular-nums ${timerLow ? "bg-red-500 text-white game-wiggle" : "bg-white/15 text-white"}`}>
                <Timer size={14} className="inline -mt-0.5 mr-1" />
                {remainingSec}秒
              </span>
            )}
            {game && !connected && (
              <>
                <span className="px-3 py-1.5 rounded-full font-black text-xs bg-amber-400 text-amber-900 shrink-0">
                  再接続中…
                </span>
                <button
                  onClick={() => { const s = getSocket(); try { s.disconnect(); } catch { /* 再接続の邪魔をしない */ } s.connect(); }}
                  className="px-3 py-1.5 rounded-full font-black text-xs bg-white text-gray-800 hover:bg-gray-100 shrink-0"
                  title="ソケットを切断して繋ぎ直す"
                >
                  再接続する
                </button>
              </>
            )}
            {/* フルスクリーン (B班 2026-11-26): ヘッダー右端、閉じるボタンの隣。描画キャンバスと被らない。 */}
            <FullscreenButton isFullscreen={isFullscreen} isSupported={isSupported} onToggle={toggleFullscreen} />
            <button onClick={handleClose} className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors" title="閉じる" aria-label="閉じる">
              <X size={20} />
            </button>
          </div>

          {/* タイマーバー */}
          {isPlaying && (
            <div className="game-timer-track h-2.5 rounded-full overflow-hidden mb-4">
              <div className={`game-timer-fill h-full rounded-full ${timerLow ? "low" : ""}`} style={{ width: `${timerPct}%` }} />
            </div>
          )}

          {/* ステップドット */}
          {isPlaying && game.totalSteps > 0 && (
            <div className="flex items-center justify-center gap-1.5 mb-4">
              {Array.from({ length: game.totalSteps }).map((_, i) => (
                <span
                  key={i}
                  className={`h-2 rounded-full transition-all ${i < game.currentStep ? "w-2 bg-white/40" : i === game.currentStep ? "w-6 bg-[#ffd60a]" : "w-2 bg-white/20"}`}
                />
              ))}
              <span className="text-white/70 text-xs ml-2">
                ステップ {game.currentStep + 1} / {game.totalSteps} · {kindLabel(assignment?.kind ?? game.status)}の番
              </span>
            </div>
          )}

          {error && <div className="mb-3 text-sm text-white bg-red-500/80 rounded-2xl px-4 py-3 font-bold game-pop">{error}</div>}
          {notice && <div className="mb-3 text-sm text-amber-900 bg-amber-300/90 rounded-2xl px-4 py-3 font-bold game-pop">{notice}</div>}

          {/* ============ 作成 (ヒーロー) ============ */}
          {!gameId && (
            <div className="game-card p-5 sm:p-7 space-y-6 game-pop">
              <div className="text-center">
                <div className="text-4xl mb-2" aria-hidden>🎨</div>
                <h2 className="text-2xl sm:text-3xl font-black tracking-tight">みんなで伝言ゲーム！</h2>
                <p className="text-muted text-sm mt-2">
                  お題を書いて、絵を描いて、絵を言葉にする。ぐるっと一周したら発表タイム。
                  どんどんヘンな伝言になっていくのが楽しいよ。
                </p>
              </div>

              {/* あそびかた */}
              <div className="grid grid-cols-3 gap-2 sm:gap-3">
                {[
                  { icon: <PenLine size={22} />, title: "お題を書く", desc: "ヘンなお題ほど盛り上がる" },
                  { icon: <Brush size={22} />, title: "絵を描く", desc: "上手じゃなくてOK！" },
                  { icon: <HelpCircle size={22} />, title: "当ててみる", desc: "この絵、なんだと思う？" },
                ].map((s, i) => (
                  <div key={s.title} className="rounded-2xl bg-[#f4f2ff] p-3 text-center">
                    <div className="w-10 h-10 mx-auto rounded-full flex items-center justify-center text-white mb-1.5" style={{ background: "linear-gradient(135deg,#7c5cff,#ff5c8a)" }}>
                      {s.icon}
                    </div>
                    <div className="font-black text-sm">{i + 1}. {s.title}</div>
                    <div className="text-[11px] text-muted mt-0.5 leading-tight">{s.desc}</div>
                  </div>
                ))}
              </div>

              {/* モード (G-01: 4モードが遊べる。残りは近日公開) */}
              <div>
                <div className="font-black text-sm mb-2">モード</div>
                <div className="grid grid-cols-2 gap-2">
                  {GARTIC_MODES.map((m) => (
                    <button
                      key={m.value}
                      type="button"
                      onClick={() => selectMode(m.value)}
                      aria-pressed={mode === m.value}
                      className={`rounded-2xl p-3 text-left transition-all ${mode === m.value ? "ring-2 ring-emerald-500 bg-emerald-50" : "bg-gray-100 hover:bg-gray-200"}`}
                    >
                      <div className="font-black text-sm">{m.label}{mode === m.value ? " ✓" : ""}</div>
                      <div className="text-[11px] text-muted mt-0.5 leading-snug">{m.desc}</div>
                    </button>
                  ))}
                  {GARTIC_COMING_SOON_MODES.map((m) => (
                    <div key={m.label} className="rounded-2xl p-3 bg-gray-100 opacity-60">
                      <div className="font-black text-sm">{m.label}</div>
                      <div className="text-[11px] text-muted mt-0.5 leading-snug">{m.desc} · 近日公開</div>
                    </div>
                  ))}
                </div>
              </div>

              {/* カスタムお題 (G-02: ホストがお題を決められる。1行1お題) */}
              <div>
                <div className="font-black text-sm mb-2 flex items-center gap-1.5"><PenLine size={15} /> カスタムお題 <span className="text-xs font-bold text-muted">(任意)</span></div>
                <textarea
                  value={customPrompts}
                  onChange={(e) => setCustomPrompts(e.target.value)}
                  rows={3}
                  className="w-full rounded-2xl border-2 border-gray-200 focus:border-[#7c5cff] focus:outline-none p-3 text-sm font-bold"
                  placeholder={"例:\n宇宙でラーメンを食べる猫\n先生のヒミツの趣味"}
                />
                <div className="text-[11px] text-muted mt-1">
                  1行に1つずつ書いてください (最大50件)。空のままなら約150件の固定お題リストから出題します。
                </div>
              </div>

              {/* 設定 */}
              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <div className="font-black text-sm mb-2 flex items-center gap-1.5"><Users size={15} /> 人数</div>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => setMaxPlayers((v) => Math.max(2, v - 1))} disabled={maxPlayers <= 2} className="w-10 h-10 rounded-full bg-gray-100 hover:bg-gray-200 disabled:opacity-40 flex items-center justify-center font-black" aria-label="人数を減らす">
                      <Minus size={16} />
                    </button>
                    <span className="flex-1 text-center font-black text-xl tabular-nums">{maxPlayers} <span className="text-sm text-muted font-bold">人まで</span></span>
                    <button type="button" onClick={() => setMaxPlayers((v) => Math.min(30, v + 1))} disabled={maxPlayers >= 30} className="w-10 h-10 rounded-full bg-gray-100 hover:bg-gray-200 disabled:opacity-40 flex items-center justify-center font-black" aria-label="人数を増やす">
                      <Plus size={16} />
                    </button>
                  </div>
                  <div className="text-[11px] text-muted mt-1">2〜30人。開始するには {garticMinPlayers(mode)} 人以上が必要です。</div>
                </div>
                {/* G-09: フェーズ別タイマー (描画・推測を別々に。既定は従来通り 60 秒) */}
                <div>
                  <div className="font-black text-sm mb-2 flex items-center gap-1.5"><Timer size={15} /> 時間設定</div>
                  <div className="space-y-2">
                    {([
                      { label: "描く時間", value: drawSeconds, set: setDrawSeconds },
                      { label: "推測する時間", value: guessSeconds, set: setGuessSeconds },
                    ] as const).map((row) => (
                      <div key={row.label} className="flex items-center gap-2">
                        <span className="text-xs font-bold text-muted w-24 shrink-0">{row.label}</span>
                        <div className="flex gap-2 flex-1">
                          {ROUND_LENGTHS.map((s) => (
                            <button key={s} type="button" onClick={() => row.set(s)} className={`flex-1 py-2 rounded-2xl text-sm font-black transition-all ${row.value === s ? "text-white shadow" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`} style={row.value === s ? { background: "linear-gradient(135deg,#7c5cff,#ff5c8a)" } : undefined}>
                              {s} 秒
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="text-[11px] text-muted mt-1">時間切れで次のステップへ進みます。お題を書く時間は描く時間と同じです。</div>
                </div>
              </div>

              <button onClick={createGame} disabled={loading} className="game-btn-primary w-full py-4 rounded-2xl font-black text-lg disabled:opacity-50">
                {loading ? "作っているよ…" : "ゲームを作る 🎮"}
              </button>
              {existingGameId && (
                <button
                  onClick={() => { setExistingGameId(null); setError(null); setGameId(existingGameId); }}
                  className="w-full py-3.5 rounded-2xl font-black bg-gray-100 hover:bg-gray-200 text-gray-700"
                >
                  進行中のゲームを開く →
                </button>
              )}
              <p className="text-center text-xs text-muted">参加できるのはこのサーバーのメンバーだけ。作った人がホストになります。</p>
            </div>
          )}

          {gameId && !game && (
            <div className="game-card p-10 text-center game-pop">
              {loadFailed ? (
                <>
                  <div className="text-3xl mb-3">😢</div>
                  <div className="font-black text-lg">ゲームを読み込めませんでした</div>
                  <p className="text-sm text-muted mt-1">{error ?? "通信に失敗しました。もう一度お試しください。"}</p>
                  <button onClick={retryLoad} className="game-btn-primary px-6 py-3 rounded-2xl font-black mt-4">
                    もう一度読み込む
                  </button>
                </>
              ) : (
                <>
                  <div className="text-3xl mb-3 animate-bounce">🎲</div>
                  <div className="font-black text-lg">ゲームを読み込んでいます…</div>
                </>
              )}
            </div>
          )}

          {/* ============ ロビー ============ */}
          {game && game.status === "lobby" && (
            <div className="game-card p-5 sm:p-7 space-y-5 game-pop">
              <div className="text-center">
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#fff3c4] text-amber-700 text-xs font-black">
                  <Sparkles size={13} /> ロビー · {garticModeLabel(gameMode)} · 描く {game.drawSeconds ?? game.roundLength} 秒 / 推測 {game.guessSeconds ?? game.roundLength} 秒 · 最大 {game.maxPlayers} 人
                </div>
                <h2 className="text-2xl font-black mt-3">みんな集まったらスタート！</h2>
                <p className="text-muted text-sm mt-1">開始後は途中参加できません。開始するには {minPlayersToStart} 人以上必要です。</p>
              </div>

              <div>
                <div className="font-black text-sm mb-2 text-center text-muted">
                  参加者 {activePlayers.length} / {game.maxPlayers}人
                </div>
                <div className="flex flex-wrap justify-center gap-3">
                  {activePlayers.map((p: any) => (
                    <div key={p.userId} className="flex flex-col items-center w-[72px]">
                      <div className="relative">
                        <Avatar src={p.avatarUrl} name={p.displayName} size={56} />
                        {p.isHost && (
                          <span className="absolute -top-2 -right-2 w-6 h-6 rounded-full bg-amber-400 text-white flex items-center justify-center shadow" title="ホスト">
                            <Crown size={13} />
                          </span>
                        )}
                      </div>
                      <span className="text-xs font-bold mt-1.5 max-w-full truncate">{p.displayName}</span>
                      {p.isHost && <span className="text-[10px] font-black text-amber-500">ホスト</span>}
                      {isHost && p.userId !== meId && (
                        <button onClick={() => kickPlayer(p.userId)} className="text-[10px] text-red-400 hover:underline inline-flex items-center gap-0.5 mt-0.5" title="キック">
                          <UserX size={11} /> キック
                        </button>
                      )}
                    </div>
                  ))}
                  {activePlayers.length === 0 && (
                    <div className="text-sm text-muted">まだ誰もいません。</div>
                  )}
                  {/* 空き席 (本家のロビーと同じく EMPTY 行で見せる。多いと
                      開始ボタンが下へ押し出されるため、表示は 8 個までに
                      して残りは文言で出す) */}
                  {Array.from({ length: Math.min(8, emptySeats) }).map((_, i) => (
                    <div key={`empty-${i}`} className="flex flex-col items-center w-[72px] opacity-50">
                      <div className="w-14 h-14 rounded-full border-2 border-dashed border-gray-300 bg-gray-50 flex items-center justify-center text-gray-300 font-black text-[10px]">
                        EMPTY
                      </div>
                      <span className="text-[10px] font-bold mt-1.5 text-muted">空き</span>
                    </div>
                  ))}
                  {emptySeats > 8 && (
                    <div className="w-full text-center text-xs font-bold text-muted">他 {emptySeats - 8} 席空き</div>
                  )}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                {!amActivePlayer && !kicked && (
                  <button onClick={joinGame} disabled={joining || activePlayers.length >= game.maxPlayers} className="game-btn-primary flex-1 py-3.5 rounded-2xl font-black text-lg disabled:opacity-60">
                    {joining ? "参加中…" : activePlayers.length >= game.maxPlayers ? "満員です" : "参加する"}
                  </button>
                )}
                {!amActivePlayer && kicked && (
                  <p className="flex-1 py-3.5 text-center text-sm font-bold text-red-500">ホストにキックされたため、このゲームには参加できません。</p>
                )}
                {amActivePlayer && (
                  <button onClick={isHost ? startGame : undefined} disabled={!isHost || activePlayers.length < minPlayersToStart || starting || remoteStarting} className={`flex-1 py-3.5 rounded-2xl font-black text-lg inline-flex items-center justify-center gap-2 game-btn-primary disabled:opacity-60 ${isHost && activePlayers.length >= minPlayersToStart && !starting && !remoteStarting ? "game-glow" : ""}`}>
                    <Play size={20} /> {starting || remoteStarting ? "開始中…" : "ゲームスタート"}
                  </button>
                )}
                {amActivePlayer && (
                  <button onClick={leaveGame} className="py-3.5 px-5 rounded-2xl font-bold bg-gray-100 hover:bg-gray-200 text-gray-700 inline-flex items-center justify-center gap-1.5">
                    <LogOut size={17} /> 抜ける
                  </button>
                )}
                {/* ロビー待機 (最小化)。「抜ける」とは別物: パネルを閉じて
                    投稿を見に行くだけで、ゲームからは抜けない。始まったら
                    自動でゲームに戻る。見た目も枠付きの白ボタンで分ける。 */}
                {amActivePlayer && onMinimize && gameId && (
                  <button onClick={() => onMinimize(gameId)} className="py-3.5 px-5 rounded-2xl font-bold bg-white hover:bg-gray-50 text-gray-700 border-2 border-gray-200 inline-flex items-center justify-center gap-1.5" title="パネルを閉じて投稿を見に行く。ゲームからは抜けません。始まったら自動で戻ります。">
                    <Eye size={17} /> 投稿を見る
                  </button>
                )}
              </div>
              {amActivePlayer && activePlayers.length < minPlayersToStart && (
                <p className="text-center text-xs text-muted">あと {minPlayersToStart - activePlayers.length} 人集まるとスタートできます。</p>
              )}
              {amActivePlayer && onMinimize && (
                <p className="text-center text-xs text-muted">「投稿を見る」は待機します（ゲームからは抜けません）。始まったら自動でゲームに戻ります。</p>
              )}
              {/* 2026-11-20 日次スイープ #14: ホスト以外は開始ボタンが
                  無効な理由が分からなかったため、文言で示す。 */}
              {amActivePlayer && !isHost && activePlayers.length >= minPlayersToStart && (
                <p className="text-center text-xs text-muted">ホストが開始します。開始されるのを待っています。</p>
              )}
            </div>
          )}

          {/* ============ プレイ中 ============ */}
          {isPlaying && (
            <div className="space-y-4 game-pop">
              {!amActivePlayer && (
                <div className="game-card p-5">
                  {spectating ? (
                    <>
                      <div className="font-black inline-flex items-center gap-1.5"><Eye size={16} /> 観戦中</div>
                      <p className="text-sm text-muted mt-1">
                        提出はできません。お題・絵の内容は発表まで見られません。
                      </p>
                      <p className="text-sm text-muted mt-1">
                        このステップの残り時間: 約 {remainingSec ?? "?"} 秒 · 提出済み {submittedIds.length}/{activePlayers.length}人
                      </p>
                    </>
                  ) : (
                    <p className="text-sm text-muted">あなたはこのゲームに参加していません。開始後の途中参加はできません。</p>
                  )}
                </div>
              )}

              {amActivePlayer && assignment && !assignment.submitted && (
                <>
                  {assignment.kind === "prompt" && assignment.stepIndex === 0 && (
                    <div className="game-card p-5 sm:p-6">
                      <div className="text-center mb-4">
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#f4f2ff] text-[#7c5cff] text-xs font-black">
                          <PenLine size={13} /> ステップ 1 · お題を書こう
                        </span>
                        <h3 className="text-xl font-black mt-2">ヘンなお題ほど盛り上がる！</h3>
                      </div>
                      <textarea
                        value={text}
                        onChange={(e) => setText(e.target.value.slice(0, GAME_TEXT_MAX))}
                        rows={3}
                        className="w-full rounded-2xl border-2 border-gray-200 focus:border-[#7c5cff] focus:outline-none p-4 text-lg font-bold"
                        placeholder="例: 宇宙でラーメンを食べる猫"
                        autoFocus
                      />
                      <div className="flex items-center justify-between mt-1">
                        <button
                          type="button"
                          onClick={() => {
                            // #30: 入力済みのお題を誤タップで消さないよう、上書き前に確認する。
                            // 空欄のときはそのまま入れる。
                            if (text.trim() && !window.confirm("書いたお題をランダムなお題で上書きしますか？")) return;
                            setText(randomGarticPrompt(text.trim() || undefined));
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#f4f2ff] hover:bg-[#e9e4ff] text-[#7c5cff] text-xs font-black transition-colors"
                          title="お題が思いつかないときにランダムで入れる"
                        >
                          <Dices size={14} /> ランダムなお題
                        </button>
                        <div className="text-xs text-muted">{text.length}/{GAME_TEXT_MAX}</div>
                      </div>
                      <div className="mt-1 text-xs text-muted">{GARTIC_SECRET_HINT}</div>
                      <button onClick={() => submitText("game:submit-prompt")} disabled={!text.trim() || submitting || remainingSec === 0} className="game-btn-primary w-full py-3.5 rounded-2xl font-black text-lg mt-2">
                        {submitting ? "送信中…" : "お題を提出する"}
                      </button>
                    </div>
                  )}

                  {assignment.kind === "drawing" && (
                    <div>
                      {/* G-07 Knock-Off: 参照元の絵があれば「見本」として表示する。
                          無ければ通常の描画画面 (お題文 or 自由に描く)。 */}
                      {gameMode === "knockoff" && (assignment.referenceImageUrl || assignment.sourceImageUrl) ? (
                        <div className="game-card p-4 mb-3 text-center">
                          <div className="text-[11px] font-black tracking-widest text-[#7c5cff]">見本 · この絵をそっくり描こう</div>
                          <SafeGameImage src={assignment.referenceImageUrl || assignment.sourceImageUrl} alt="模写する見本の絵" className="w-full rounded-2xl border-4 border-white shadow-lg bg-white mt-2" />
                        </div>
                      ) : assignment.sourceText ? (
                        <div className="game-card p-4 mb-3 text-center">
                          <div className="text-[11px] font-black tracking-widest text-[#7c5cff]">描くお題</div>
                          <div className="font-black text-xl break-words mt-0.5">「{assignment.sourceText}」</div>
                        </div>
                      ) : (
                        <div className="game-card p-4 mb-3 text-sm text-muted text-center">
                          前の人の提出がありませんでした。自由に描いてください。
                        </div>
                      )}
                      <DrawingCanvas onSubmit={submitDrawing} onSubmitFrames={submitDrawingFrames} animationMode={gameMode === "animation"} submitting={uploadingDrawing} onError={setError} />
                    </div>
                  )}

                  {assignment.kind === "guessing" && (
                    <div className="game-card p-5 sm:p-6">
                      <div className="text-center mb-3">
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#fff3c4] text-amber-700 text-xs font-black">
                          <HelpCircle size={13} /> この絵、なんだと思う？
                        </span>
                      </div>
                      {gameMode === "animation" ? (
                        <AnimationPlayer frames={assignment.frames ?? null} sourceImageUrl={assignment.sourceImageUrl ?? null} gameId={gameId ?? ""} assignment={assignment} />
                      ) : assignment.sourceImageUrl ? (
                        <SafeGameImage src={assignment.sourceImageUrl} alt="前の人が描いた絵" className="w-full rounded-2xl border-4 border-white shadow-lg bg-white mb-4" />
                      ) : (
                        <div className="rounded-2xl bg-gray-100 p-4 mb-4 text-sm text-muted text-center">
                          前の人の絵がありませんでした。何が描かれていたと思うか、自由に書いてください。
                        </div>
                      )}
                      <textarea
                        value={text}
                        onChange={(e) => setText(e.target.value.slice(0, GAME_TEXT_MAX))}
                        rows={3}
                        className="w-full rounded-2xl border-2 border-gray-200 focus:border-[#7c5cff] focus:outline-none p-4 text-lg font-bold"
                        placeholder="例: 宇宙でラーメンを食べる猫"
                        autoFocus
                      />
                      <div className="text-xs text-muted text-right mt-1">{text.length}/{GAME_TEXT_MAX}</div>
                      <button onClick={() => submitText("game:submit-guess")} disabled={!text.trim() || submitting || remainingSec === 0} className="game-btn-primary w-full py-3.5 rounded-2xl font-black text-lg mt-2">
                        {submitting ? "送信中…" : "推測を提出する"}
                      </button>
                    </div>
                  )}
                </>
              )}

              {amActivePlayer && assignment?.submitted && (
                <div className="game-card p-6 text-center">
                  <div className="text-3xl mb-2">✅</div>
                  <div className="font-black text-lg">提出ずみ！</div>
                  <p className="text-sm text-muted mt-1">
                    他のプレイヤーを待っています… ({submittedIds.length}/{activePlayers.length}人)
                  </p>
                  {/* 196V: あと1人だけになると、その人の名前を出して待つ楽しみにする。
                      G-06 Secret モードでは作者名を出さない (名前を伏せる)。 */}
                  {(() => {
                    const waiting = activePlayers.filter((p: any) => !submittedIds.includes(p.userId));
                    return waiting.length === 1 ? (
                      <p className="text-sm font-black text-[#7c5cff] mt-2">{isSecretMode ? "あと1人だけ！" : `あと ${waiting[0].displayName} さんだけ！`}</p>
                    ) : null;
                  })()}
                  <WaitingDots />
                </div>
              )}

              {amActivePlayer && !assignment && (
                <div className="game-card p-5 text-sm text-muted text-center">
                  このステップの課題がありません (離脱したためスキップされました)。
                </div>
              )}

              {/* 参加者チップ */}
              <div className="rounded-2xl bg-white/10 backdrop-blur p-3">
                <div className="text-white/80 text-xs font-black mb-2 px-1">参加者 · 提出 {submittedIds.length}/{activePlayers.length}人</div>
                <div className="flex flex-wrap gap-2">
                  {activePlayers.map((p: any) => {
                    const done = submittedIds.includes(p.userId);
                    // G-06 Secret モード: 進行中の参加者チップでは名前・アバターを伏せる。
                    return (
                      <span key={p.userId} className={`inline-flex items-center gap-1.5 pl-1 pr-2.5 py-1 rounded-full text-xs font-bold ${done ? "bg-emerald-400/90 text-white" : "bg-white/15 text-white"}`}>
                        {isSecretMode ? (
                          <span className="w-5 h-5 rounded-full bg-white/30 text-white flex items-center justify-center text-[11px] font-black">？</span>
                        ) : (
                          <Avatar src={p.avatarUrl} name={p.displayName} size={20} />
                        )}
                        {isSecretMode ? "？？？" : p.displayName}
                        {done && <Check size={12} />}
                      </span>
                    );
                  })}
                  {(game.players ?? []).filter((p: any) => p.leftAt).map((p: any) => (
                    <span key={p.userId} className="inline-flex items-center gap-1.5 pl-1 pr-2.5 py-1 rounded-full text-xs font-bold bg-white/5 text-white/50">
                      {isSecretMode ? (
                        <span className="w-5 h-5 rounded-full bg-white/20 text-white/70 flex items-center justify-center text-[11px] font-black">？</span>
                      ) : (
                        <Avatar src={p.avatarUrl} name={p.displayName} size={20} />
                      )}
                      {isSecretMode ? "？？？ (離脱)" : `${p.displayName} (離脱)`}
                    </span>
                  ))}
                </div>
              </div>

              <button onClick={leaveGame} className="game-btn-ghost w-full py-3 rounded-2xl font-bold inline-flex items-center justify-center gap-1.5">
                <LogOut size={16} /> ゲームから抜ける
              </button>
            </div>
          )}

          {/* ============ 発表 / 終了 ============ */}
          {game && game.status === "reveal" && (
            <div className="game-card p-6 sm:p-8 text-center space-y-4 game-pop">
              <div className="text-4xl">🎉</div>
              <h2 className="text-2xl font-black">一周おつかれさま！</h2>
              <p className="text-muted text-sm">全員の一周が終わりました。どんな伝言になったか、発表を見ましょう。</p>
              {amActivePlayer || game.wasPlayer || spectating || game.isSpectator ? (
                <button
                  onClick={openReveal}
                  className="game-btn-primary w-full py-4 rounded-2xl font-black text-lg inline-flex items-center justify-center gap-2"
                >
                  <Eye size={20} /> 発表を見る
                </button>
              ) : (
                <p className="text-sm text-muted">発表は参加者と観戦者だけが見られます。</p>
              )}
            </div>
          )}

          {game && game.status === "finished" && (
            <div className="game-card p-6 sm:p-8 text-center space-y-4 game-pop">
              <div className="text-4xl">📖</div>
              <h2 className="text-2xl font-black">ゲーム終了！</h2>
              <p className="text-muted text-sm">伝言アルバムができました。もう一度ゆっくり見返せます。</p>
              <button onClick={openResults} className="game-btn-primary w-full py-4 rounded-2xl font-black text-lg inline-flex items-center justify-center gap-2">
                <Eye size={20} /> アルバムを見る
              </button>
              {!game.chains?.length && <p className="text-sm text-muted">結果がまだ読み込めていません。上のボタンで読み込み直せます。</p>}
              <button onClick={playAgain} className="w-full py-3.5 rounded-2xl font-black bg-gray-100 hover:bg-gray-200 text-gray-700 inline-flex items-center justify-center gap-2">
                <Play size={18} /> もう一度遊ぶ
              </button>
            </div>
          )}

          {game && game.status === "cancelled" && (
            <div className="game-card p-6 sm:p-8 text-center space-y-4 game-pop">
              <div className="text-sm text-muted">
                このゲームは中止されました (全員が離脱したか、サーバーが再起動されました)。
              </div>
              {/* 196V (P2-18): 中止されても途中までのチェーンが残っていれば
                  アルバムとして見られる (サーバー側で cancelled の chains を返す)。 */}
              {game.chains?.length ? (
                <>
                  <p className="text-sm text-muted">途中までの伝言アルバムが残っています。</p>
                  <button onClick={openResults} className="game-btn-primary w-full py-4 rounded-2xl font-black text-lg inline-flex items-center justify-center gap-2">
                    <Eye size={20} /> アルバムを見る
                  </button>
                </>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {revealOpen && reveal && reveal.chains.length > 0 && (
        <GameRevealModal
          chains={reveal.chains}
          startIndex={localReveal ? 0 : reveal.index}
          isHost={isHost}
          isLocal={localReveal}
          // G-03/G-04: Score モードのスコア (サーバーが reveal ペイロードに
          // 入れる前提。無ければ表示しない)。G-06: Secret では名前を伏せる。
          mode={gameMode}
          scores={(reveal as any)?.scores ?? (game as any)?.scores ?? undefined}
          isSecret={isSecretMode}
          onNext={nextReveal}
          onFinish={nextReveal}
          onClose={() => setRevealOpen(false)}
        />
      )}
    </div>
  );
}

function WaitingDots() {
  return (
    <div className="flex items-center justify-center gap-1.5 mt-3" aria-hidden>
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="w-2.5 h-2.5 rounded-full bg-[#7c5cff] animate-bounce"
          style={{ animationDelay: `${i * 150}ms` }}
        />
      ))}
    </div>
  );
}
