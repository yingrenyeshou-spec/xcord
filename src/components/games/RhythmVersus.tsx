// リズムゲーム対戦 (versus)。
// 流れ: ロビー (部屋作成 / コード参加) → 合意 (曲を出し合う +
// 難易度を合わせる) → 準備完了 → 同時スタート (3秒カウント) →
// プレイ (自分の盤面 + 相手の小さい盤面 + 妨害) → 結果 (両者の比較)。
//
// 設計の要点 (ユーザーの要望 2026-11-20 17:58):
// - 相手の盤面は小さく表示し、MISS 数・精度・コンボで「どれだけ
//   ミスったか」がわかるようにする。相手のノーツは時刻だけで描く
//   (譜面は両クライアントが同じものを持つため、進行だけ送ればよい)。
// - 自分の側は遅延ほぼ 0: 判定・描画はローカルだけで回し、進行の
//   送信は約 200ms 間隔の fire-and-forget。ネットワークを待たない。
// - 相手の盤面の更新はベストエフォート: 遅れても推定で進め続け、
//   2 秒以上届かなければ「遅れているかも」と表示するだけ。
// - 曲はお互いが出し合う: それぞれ 1 曲提案し、両者が OK した曲が決定。
// - 難易度はお互いの合意: 両者が同じ難易度を選んだら決定。
// - 妨害モード: コンボが 10 の倍数を超えるたびに 1 回、相手の盤面を
//   すこし妨害できる (ノーツ速度 1.3 倍・3 秒 + ゆれ 2 秒)。
//   サーバー側でも同じ条件で検証するため、ごまかしは効かない。
//   チャージはサーバーの ack が返ってから消費し、却下時は返る。
// - 途中で相手が抜けたら没収 (残った側が最後まで遊ぶと勝ち)。
//   勝敗はサーバーが決め、同点は引き分け ("draw")。
"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Music, Play, RotateCcw, Swords, Users, Zap } from "lucide-react";
import RhythmGame from "./RhythmGame";
import { RhythmOpponentBoard } from "./RhythmOpponentBoard";
import {
  RHYTHM_DIFFICULTIES,
  RHYTHM_GROUPS,
  rhythmSongById,
  rhythmSongsByGroup,
  type RhythmDifficulty,
  type RhythmGroup,
  type RhythmSong,
} from "@/lib/rhythmCharts";
import {
  RHYTHM_VERSUS_SABOTAGE_COOLDOWN_MS,
  RHYTHM_VERSUS_SABOTAGE_MS,
  RHYTHM_VERSUS_SABOTAGE_SHAKE_MS,
  RHYTHM_VERSUS_SABOTAGE_SPEED,
  agreeSong,
  createRoom,
  getRoomId,
  joinRoom,
  leaveRoom,
  offBegin,
  offDifficultyDecided,
  offDifficultyPicked,
  offError,
  offOpponentFinished,
  offOpponentProgress,
  offPeerJoined,
  offPeerLeft,
  offRematch,
  offRematchWanted,
  offSabotaged,
  offSongDecided,
  offSongProposed,
  onBegin,
  onDifficultyDecided,
  onDifficultyPicked,
  onError,
  onOpponentFinished,
  onOpponentProgress,
  onPeerJoined,
  onPeerLeft,
  onRematch,
  onRematchWanted,
  onSabotaged,
  onSongDecided,
  onSongProposed,
  pickDifficulty,
  proposeSong,
  sendFinish,
  sendProgress,
  sendReady,
  sendRematch,
  sendSabotage,
  type RhythmVersusProgress,
  type RhythmVersusResult,
  type RhythmVersusSabotage,
} from "@/lib/rhythmVersusNet";
import { getSocket } from "@/lib/socket";
import { reportGameResult } from "@/lib/gameStats";

type VPhase = "lobby" | "agree" | "playing" | "result";

/** 相手の進行 (受信時刻付き。遅れ表示に使う)。 */
type OppProgress = RhythmVersusProgress & { receivedAt: number };

function formatAccuracy(a: number): string {
  return `${(a * 100).toFixed(2)}%`;
}

/** #49: サーバー時計との差 (ms。serverNow - clientNow。正ならサーバー時計が進んでいる)。
 * 合意フェーズ中に rhythm:ping を 3 回送って測り、中央値を保持する。
 * begin の startAt はサーバー時刻のため、この差を引いて自端末の時刻に
 * 直してから RhythmGame へ渡す (時計のずれがそのまま開始ずれになるのを防ぐ)。 */
let serverClockOffsetMs: number | null = null;
export function getServerClockOffsetMs(): number | null {
  return serverClockOffsetMs;
}
/** ping 往復のサンプルから時計の差の中央値を取る (NTP 式。t1 は ack 受信時刻)。 */
export function medianClockOffsetMs(samples: { t0: number; t1: number; serverNow: number }[]): number | null {
  if (!samples.length) return null;
  const offsets = samples.map((s) => s.serverNow - (s.t0 + s.t1) / 2).sort((a, b) => a - b);
  return offsets[Math.floor(offsets.length / 2)];
}
/** サーバー時計との差を測る (3 サンプル・中央値。失敗時は前回の値を残す)。 */
export function measureServerClockOffset(): void {
  const socket = getSocket();
  if (!socket.connected) return;
  const samples: { t0: number; t1: number; serverNow: number }[] = [];
  let finished = 0;
  for (let i = 0; i < 3; i++) {
    window.setTimeout(() => {
      const t0 = Date.now();
      let settled = false;
      const settle = (serverNow?: number) => {
        if (settled) return;
        settled = true;
        if (typeof serverNow === "number") samples.push({ t0, t1: Date.now(), serverNow });
        finished++;
        if (finished >= 3) {
          const med = medianClockOffsetMs(samples);
          if (med !== null) serverClockOffsetMs = med;
        }
      };
      socket.emit("rhythm:ping", { t0 }, (res: { ok?: boolean; serverNow?: number } | null) => {
        settle(res && res.ok ? res.serverNow : undefined);
      });
      window.setTimeout(() => settle(), 3000);
    }, i * 300);
  }
}

export default function RhythmVersus() {
  const [vphase, setVphase] = useState<VPhase>("lobby");
  const [code, setCode] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mySlot, setMySlot] = useState<1 | 2 | null>(null);
  const [peerName, setPeerName] = useState<string | null>(null);
  const [peerLeft, setPeerLeft] = useState(false);

  // ---- 合意フェーズ ----
  const [group, setGroup] = useState<RhythmGroup>("illit");
  const [query, setQuery] = useState("");
  const [myProposal, setMyProposal] = useState<string | null>(null);
  const [oppProposal, setOppProposal] = useState<string | null>(null);
  const [mySongOk, setMySongOk] = useState<string | null>(null);
  const [oppSongOk, setOppSongOk] = useState<string | null>(null);
  const [decidedSong, setDecidedSong] = useState<string | null>(null);
  const [myDiff, setMyDiff] = useState<RhythmDifficulty | null>(null);
  const [oppDiff, setOppDiff] = useState<RhythmDifficulty | null>(null);
  const [decidedDiff, setDecidedDiff] = useState<RhythmDifficulty | null>(null);
  const [iAmReady, setIAmReady] = useState(false);
  const [oppReady, setOppReady] = useState(false);

  // ---- プレイフェーズ ----
  const [begin, setBegin] = useState<{ songId: string; difficulty: RhythmDifficulty; startAt: number } | null>(null);
  const [oppProgress, setOppProgress] = useState<OppProgress | null>(null);
  const [oppRunning, setOppRunning] = useState(true);
  const [sabotage, setSabotage] = useState<RhythmVersusSabotage | null>(null);
  const [sabotageToast, setSabotageToast] = useState<string | null>(null);
  const [myCombo, setMyCombo] = useState(0);
  const [sabotageReady, setSabotageReady] = useState(false);
  const [sabotageNextAt, setSabotageNextAt] = useState(10);
  const [myResult, setMyResult] = useState<RhythmVersusResult | null>(null);
  const [oppResult, setOppResult] = useState<RhythmVersusResult | null>(null);
  const [nowTick, setNowTick] = useState(Date.now());

  // ---- 結果フェーズ ----
  // サーバーが勝者を決める (同点は "draw")。没収の場合は forfeit が付く。
  const [finalResult, setFinalResult] = useState<{
    host: RhythmVersusResult | null;
    guest: RhythmVersusResult | null;
    winner?: "host" | "guest" | "draw" | null;
    forfeit?: { slot: number; reason: string } | null;
  } | null>(null);
  const [iWantRematch, setIWantRematch] = useState(false);
  const [oppWantRematch, setOppWantRematch] = useState(false);
  // 没収が先に届き、自分の finish を待っている間だけ true。
  const [forfeitPending, setForfeitPending] = useState(false);

  /** 妨害の権利 (サーバー側の検証とちょうど同じ条件)。
   * mark = 最後に妨害を使ったときのコンボの 10 の倍数。
   * 現在のコンボの 10 の倍数が mark を超えたら 1 回使える。 */
  const sabotageMarkRef = useRef(0);
  const lastSabotageSentAtRef = useRef(0);
  // 妨害の送信待ち (ack が返るまでチャージは消費しない。却下・無応答なら返す)。
  const pendingSabotageRef = useRef<{ mark: number; sentAt: number; timer: number } | null>(null);
  const [sabotagePending, setSabotagePending] = useState(false);
  // 自分の結果 (onRes のクロージャから読む用)。
  const myResultRef = useRef<RhythmVersusResult | null>(null);
  // #14 (2026-12-11 日次スイープ): 試合単位の報告ガード。onRes はソケットの
  // 再送・遅延で複数回届くことがあり、handleMyFinish (没収時) とも重なる。
  const reportedRef = useRef(false);
  // 没収が先に届いたときの待ち (自分の finish で勝ちが決まる)。
  const pendingForfeitRef = useRef<{ winner: 1 | 2 | 0 | null; slot: number; reason: string } | null>(null);
  const vphaseRef = useRef<VPhase>("lobby");
  vphaseRef.current = vphase;
  const mySlotRef = useRef<1 | 2 | null>(null);
  mySlotRef.current = mySlot;

  const resetAgree = useCallback(() => {
    setMyProposal(null);
    setOppProposal(null);
    setMySongOk(null);
    setOppSongOk(null);
    setDecidedSong(null);
    setMyDiff(null);
    setOppDiff(null);
    setDecidedDiff(null);
    setIAmReady(false);
    setOppReady(false);
    setBegin(null);
    setOppProgress(null);
    setOppRunning(true);
    setSabotage(null);
    setSabotageToast(null);
    setMyCombo(0);
    setSabotageReady(false);
    setSabotageNextAt(10);
    setMyResult(null);
    setOppResult(null);
    setFinalResult(null);
    // #14: 再戦・ロビー戻りで報告フラグをリセットする (新しい試合単位)。
    reportedRef.current = false;
    setIWantRematch(false);
    setOppWantRematch(false);
    setPeerLeft(false);
    setForfeitPending(false);
    pendingForfeitRef.current = null;
    myResultRef.current = null;
    if (pendingSabotageRef.current) {
      window.clearTimeout(pendingSabotageRef.current.timer);
      pendingSabotageRef.current = null;
    }
    setSabotagePending(false);
    sabotageMarkRef.current = 0;
    lastSabotageSentAtRef.current = 0;
  }, []);

  const resetToLobby = useCallback(() => {
    leaveRoom();
    setCode("");
    setMySlot(null);
    setPeerName(null);
    resetAgree();
    setVphase("lobby");
  }, [resetAgree]);

  // ---- ソケットの購読 ----
  useEffect(() => {
    const onJoined = (info: { roomId: string; slot: number; name: string }) => {
      if (info.slot === mySlotRef.current) return;
      setPeerName(info.name);
      setPeerLeft(false);
      if (vphaseRef.current === "lobby") setVphase("agree");
    };
    const onLeft = (info: { roomId: string; slot: number }) => {
      if (info.slot === mySlotRef.current) return;
      setPeerName(null);
      setPeerLeft(true);
      setOppRunning(false);
    };
    const onSongProp = (info: { slot: number; songId: string }) => {
      if (info.slot === mySlotRef.current) return;
      setOppProposal(info.songId);
    };
    const onSongDec = (info: { songId: string }) => {
      setDecidedSong(info.songId);
    };
    const onDiffPick = (info: { slot: number; difficulty: RhythmDifficulty }) => {
      if (info.slot === mySlotRef.current) return;
      setOppDiff(info.difficulty);
    };
    const onDiffDec = (info: { difficulty: RhythmDifficulty }) => {
      setDecidedDiff(info.difficulty);
    };
    const onBeginEv = (info: { songId: string; difficulty: RhythmDifficulty; startAt: number }) => {
      // #49: startAt はサーバー時刻。測った時計の差を引いて自端末の時刻に
      // 直す (未計測なら 0 = 従来通り)。
      const offset = getServerClockOffsetMs() ?? 0;
      setBegin({ songId: info.songId, difficulty: info.difficulty, startAt: info.startAt - offset });
      setVphase("playing");
    };
    const onOppProg = (p: RhythmVersusProgress & { slot: number }) => {
      if (p.slot === mySlotRef.current) return;
      setOppProgress({ ...p, receivedAt: Date.now() });
    };
    const onSab = () => {
      const now = performance.now();
      setSabotage({
        speedMult: RHYTHM_VERSUS_SABOTAGE_SPEED,
        untilMs: now + RHYTHM_VERSUS_SABOTAGE_MS,
        shakeUntilMs: now + RHYTHM_VERSUS_SABOTAGE_SHAKE_MS,
      });
      setSabotageToast("相手の妨害！ノーツが少し速くなるよ（3秒）");
      window.setTimeout(() => setSabotageToast(null), 3500);
    };
    const onOppFin = (r: RhythmVersusResult & { slot: number }) => {
      if (r.slot === mySlotRef.current) return;
      setOppResult({ score: r.score, maxCombo: r.maxCombo, misses: r.misses, accuracy: r.accuracy, rank: r.rank });
      setOppRunning(false);
    };
    const onRes = (r: {
      roomId: string;
      host: RhythmVersusResult | null;
      guest: RhythmVersusResult | null;
      winner?: "host" | "guest" | "draw" | null;
      forfeit?: { slot: number; reason: string } | null;
    }) => {
      if (!r || r.roomId !== getRoomId()) return;
      // #14 (2026-12-11 日次スイープ): 報告は 1 試合 1 回だけ。遅れて届いた古い結果
      // (再送) が再戦を途中で終わらせないよう、報告済みなら何もしない。
      if (reportedRef.current) return;
      const slot = mySlotRef.current;
      const myLocal = myResultRef.current;
      const mine = slot === 1 ? (r.host ?? myLocal) : (r.guest ?? myLocal);
      const opp = slot === 1 ? r.guest : r.host;
      const winnerSlot =
        r.winner === "host" ? 1 : r.winner === "guest" ? 2 : r.winner === "draw" ? 0 : null;
      // 没収で自分の結果がまだ無い (プレイ中) なら、自分の finish を待つ。
      // その間はソロで最後まで遊べる (finish 時に勝ちが決まる)。
      if (r.forfeit && !mine) {
        pendingForfeitRef.current = {
          winner: winnerSlot,
          slot: r.forfeit.slot,
          reason: r.forfeit.reason,
        };
        setForfeitPending(true);
        setPeerLeft(true);
        return;
      }
      // #14: 没収以外は両者揃ってから送られる (server.js rhythmVersusEmitResult)。
      // 自分の結果がまだ無い時点の非没収結果は前試合の古いものとして無視する
      // (再戦中に結果画面へ飛ばされないように。setFinalResult より前に弾く)。
      if (!r.forfeit && !myLocal) return;
      setFinalResult({
        host: slot === 1 ? mine : r.host,
        guest: slot === 2 ? mine : r.guest,
        winner: r.winner ?? null,
        forfeit: r.forfeit ?? null,
      });
      setVphase("result");
      setForfeitPending(false);
      pendingForfeitRef.current = null;
      if (!mine) return;
      // #14: この試合の報告はここで 1 回だけ。
      reportedRef.current = true;
      // 勝敗はサーバーの winner を使う (同点は "draw")。winner が無い
      // 古い結果だけフォールバックでスコア比較する (同点は draw)。
      if (winnerSlot === 0) {
        reportGameResult("rhythm-versus", "draw");
      } else if (winnerSlot === slot) {
        reportGameResult("rhythm-versus", "win");
      } else if (winnerSlot !== null) {
        reportGameResult("rhythm-versus", "lose");
      } else if (opp) {
        reportGameResult(
          "rhythm-versus",
          mine.score === opp.score ? "draw" : mine.score > opp.score ? "win" : "lose",
        );
      } else if (r.forfeit) {
        reportGameResult("rhythm-versus", "win");
      }
    };
    // 妨害の ack / reject。チャージは ack 時にだけ消費し、却下時は返す。
    const onSabotageAck = (info: { roomId: string; mark?: number }) => {
      if (!info || info.roomId !== getRoomId()) return;
      const p = pendingSabotageRef.current;
      if (!p) return;
      window.clearTimeout(p.timer);
      pendingSabotageRef.current = null;
      setSabotagePending(false);
      lastSabotageSentAtRef.current = p.sentAt;
      const mark = typeof info.mark === "number" ? info.mark : p.mark;
      sabotageMarkRef.current = mark;
      setSabotageReady(false);
      setSabotageNextAt((mark + 1) * 10);
    };
    const onSabotageRejected = (info: { roomId: string; reason?: string }) => {
      if (!info || info.roomId !== getRoomId()) return;
      const p = pendingSabotageRef.current;
      if (!p) return;
      window.clearTimeout(p.timer);
      pendingSabotageRef.current = null;
      setSabotagePending(false);
      // チャージを返す: mark・送信時刻は触らない (次の progress で ready が再計算される)。
      const msg =
        info.reason === "combo"
          ? "コンボが足りなかったよ。妨害は使われてないよ"
          : info.reason === "cooldown"
            ? "まだクールダウン中だよ。妨害は使われてないよ"
            : info.reason === "no-progress"
              ? "まだ始まったばかりだよ。もう一度ためしてみてね"
              : "妨害できなかったよ。妨害は使われてないよ";
      setSabotageToast(msg);
      window.setTimeout(() => setSabotageToast(null), 3500);
    };
    // rhythm:result は net 層の転送が winner / forfeit を落とすため、
    // ここではソケットから直接購読する (onResult は使わない)。
    const socket = getSocket();
    socket.on("rhythm:result", onRes);
    socket.on("rhythm:sabotage-ack", onSabotageAck);
    socket.on("rhythm:sabotage-rejected", onSabotageRejected);
    const onRem = () => {
      resetAgree();
      setVphase("agree");
      // #49: 再戦の合意フェーズでも時計の差を測り直す。
      measureServerClockOffset();
    };
    const onRemWanted = () => {
      setOppWantRematch(true);
    };
    const onErr = (msg: string) => setError(msg);
    onPeerJoined(onJoined);
    onPeerLeft(onLeft);
    onSongProposed(onSongProp);
    onSongDecided(onSongDec);
    onDifficultyPicked(onDiffPick);
    onDifficultyDecided(onDiffDec);
    onBegin(onBeginEv);
    onOpponentProgress(onOppProg);
    onSabotaged(onSab);
    onOpponentFinished(onOppFin);
    onRematch(onRem);
    onRematchWanted(onRemWanted);
    onError(onErr);
    return () => {
      socket.off("rhythm:result", onRes);
      socket.off("rhythm:sabotage-ack", onSabotageAck);
      socket.off("rhythm:sabotage-rejected", onSabotageRejected);
      offPeerJoined(onJoined);
      offPeerLeft(onLeft);
      offSongProposed(onSongProp);
      offSongDecided(onSongDec);
      offDifficultyPicked(onDiffPick);
      offDifficultyDecided(onDiffDec);
      offBegin(onBeginEv);
      offOpponentProgress(onOppProg);
      offSabotaged(onSab);
      offOpponentFinished(onOppFin);
      offRematch(onRem);
      offRematchWanted(onRemWanted);
      offError(onErr);
    };
  }, [resetAgree]);

  // 画面を離れるときは部屋から抜ける。
  useEffect(() => {
    return () => {
      leaveRoom();
    };
  }, []);

  // 相手の遅れ表示用の時計 (プレイ中だけ 1 秒ごとに進める)。
  useEffect(() => {
    if (vphase !== "playing") return;
    const t = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [vphase]);

  // ---- ロビー ----
  const handleCreate = async () => {
    setBusy(true);
    setError(null);
    const res = await createRoom();
    setBusy(false);
    if (!res) return;
    setCode(res.code);
    setMySlot(1);
    setPeerName(null);
    // #49: 合意フェーズの間にサーバー時計との差を測る。
    measureServerClockOffset();
  };
  const handleJoin = async () => {
    if (!joinCode.trim()) return;
    setBusy(true);
    setError(null);
    const res = await joinRoom(joinCode);
    setBusy(false);
    if (!res) return;
    setMySlot(2);
    setPeerName(res.hostName);
    setVphase("agree");
    // #49: 合意フェーズの間にサーバー時計との差を測る。
    measureServerClockOffset();
  };

  // ---- 合意 ----
  const songs = rhythmSongsByGroup(group);
  const visibleSongs = (() => {
    const q = query.trim().toLowerCase();
    if (!q) return songs;
    return songs.filter((s) => s.title.toLowerCase().includes(q));
  })();

  const handlePropose = (s: RhythmSong) => {
    if (decidedSong) return;
    setMyProposal(s.id);
    setMySongOk(s.id);
    proposeSong(s.id);
  };
  const handleAgreeSong = (songId: string) => {
    if (decidedSong) return;
    setMySongOk(songId);
    agreeSong(songId);
  };
  const handlePickDiff = (d: RhythmDifficulty) => {
    if (decidedDiff) return;
    setMyDiff(d);
    pickDifficulty(d);
  };
  const handleReady = () => {
    if (!decidedSong || !decidedDiff || iAmReady) return;
    setIAmReady(true);
    sendReady();
  };

  // ---- プレイ ----
  // 自分の進行 (RhythmGame から約 200ms 間隔で呼ばれる)。
  // 送信は fire-and-forget。判定・描画はここでは何も待たない。
  const handleMyProgress = useCallback((p: RhythmVersusProgress) => {
    sendProgress(p);
    setMyCombo(p.combo);
    const mark = Math.floor(p.combo / 10);
    const ready = mark > sabotageMarkRef.current;
    setSabotageReady(ready);
    setSabotageNextAt((sabotageMarkRef.current + 1) * 10);
  }, []);
  const handleMyFinish = useCallback((r: RhythmVersusResult) => {
    setMyResult(r);
    myResultRef.current = r;
    sendFinish(r);
    // 没収が先に届いていたら (相手が途中で抜けた)、自分の finish で勝敗が決まる。
    const fin = pendingForfeitRef.current;
    if (fin) {
      pendingForfeitRef.current = null;
      setForfeitPending(false);
      const slot = mySlotRef.current;
      const winnerSlot = fin.winner;
      setFinalResult({
        host: slot === 1 ? r : null,
        guest: slot === 2 ? r : null,
        winner:
          winnerSlot === 1 ? "host" : winnerSlot === 2 ? "guest" : slot === 1 ? "host" : "guest",
        forfeit: { slot: fin.slot, reason: fin.reason },
      });
      setVphase("result");
      // #14: 没収時の報告も 1 試合 1 回だけ (onRes との重複防止)。
      if (!reportedRef.current) {
        reportedRef.current = true;
        reportGameResult("rhythm-versus", winnerSlot === null || winnerSlot === slot ? "win" : "lose");
      }
    }
  }, []);
  const handleQuit = useCallback(() => {
    resetToLobby();
  }, [resetToLobby]);

  // 妨害の送信。チャージはサーバーの ack が返ってから消費する
  // (却下・無応答ならチャージは返る)。送信中は二重送信しない。
  const fireSabotage = () => {
    const now = Date.now();
    if (!sabotageReady || pendingSabotageRef.current) return;
    if (now - lastSabotageSentAtRef.current < RHYTHM_VERSUS_SABOTAGE_COOLDOWN_MS) return;
    const mark = Math.floor(myCombo / 10);
    pendingSabotageRef.current = {
      mark,
      sentAt: now,
      timer: window.setTimeout(() => {
        // 応答なし (切断など): チャージを返して送り直せるようにする。
        pendingSabotageRef.current = null;
        setSabotagePending(false);
        setSabotageToast("妨害の応答がなかったよ。もう一度ためしてみてね");
        window.setTimeout(() => setSabotageToast(null), 3500);
      }, 5000),
    };
    setSabotagePending(true);
    sendSabotage();
  };

  // ---- 結果 ----
  const handleRematch = () => {
    if (iWantRematch) return;
    setIWantRematch(true);
    sendRematch();
  };

  const mySong = myProposal ? rhythmSongById(myProposal) : null;
  const oppSong = oppProposal ? rhythmSongById(oppProposal) : null;
  const decidedSongObj = decidedSong ? rhythmSongById(decidedSong) : null;
  const oppLagSec =
    oppProgress && vphase === "playing" ? Math.max(0, (nowTick - oppProgress.receivedAt) / 1000) : 0;

  // ---- ロビー画面 ----
  if (vphase === "lobby") {
    return (
      <div className="mx-auto max-w-2xl">
        <div className="mb-4 flex items-center gap-2">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-fuchsia-500/20 text-fuchsia-400">
            <Swords size={22} />
          </span>
          <div>
            <h2 className="text-lg font-black leading-tight">リズム対戦</h2>
            <p className="text-xs text-muted">曲を出し合って2人で叩く対戦。10コンボで妨害もできる</p>
          </div>
        </div>
        {error && (
          <div className="mb-3 rounded-xl border border-red-400/40 bg-red-500/10 px-4 py-2 text-sm font-bold text-red-300">
            {error}
          </div>
        )}
        {!code ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-2xl border border-app bg-white/5 p-5">
              <div className="mb-1 flex items-center gap-2 font-black">
                <Users size={18} className="text-fuchsia-300" /> 部屋を作る
              </div>
              <p className="mb-4 text-xs text-muted">
                部屋コードを相手に伝えると、相手が参加できます。
              </p>
              <button
                type="button"
                onClick={() => void handleCreate()}
                disabled={busy}
                className="flex w-full items-center justify-center gap-2 rounded-2xl bg-fuchsia-500 py-3 font-black text-white hover:bg-fuchsia-400 disabled:opacity-60"
              >
                <Play size={18} /> {busy ? "作成中…" : "部屋を作る"}
              </button>
            </div>
            <div className="rounded-2xl border border-app bg-white/5 p-5">
              <div className="mb-1 flex items-center gap-2 font-black">
                <Music size={18} className="text-fuchsia-300" /> コードで参加
              </div>
              <p className="mb-4 text-xs text-muted">相手の部屋コード（5文字）を入れて参加します。</p>
              <div className="flex gap-2">
                <input
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                  placeholder="ABCDE"
                  maxLength={5}
                  aria-label="部屋コード"
                  className="min-w-0 flex-1 rounded-xl border border-app bg-white/5 px-4 py-3 text-center text-lg font-black tracking-[0.3em] outline-none placeholder:text-muted focus:border-fuchsia-400/60"
                />
                <button
                  type="button"
                  onClick={() => void handleJoin()}
                  disabled={busy || !joinCode.trim()}
                  className="shrink-0 rounded-2xl bg-fuchsia-500 px-5 py-3 font-black text-white hover:bg-fuchsia-400 disabled:opacity-60"
                >
                  参加
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-2xl border border-app bg-white/5 p-6 text-center">
            <div className="mb-1 text-xs font-bold text-muted">部屋コード（相手に伝えてね）</div>
            <div className="mb-2 text-4xl font-black tracking-[0.4em] text-fuchsia-300">{code}</div>
            <p className="text-sm text-muted">
              {peerName ? `${peerName} が参加しました！` : "相手の参加を待っています…"}
            </p>
            <button
              type="button"
              onClick={resetToLobby}
              className="mt-4 rounded-full border border-app px-4 py-2 text-sm font-bold hover:bg-white/10"
            >
              やめる
            </button>
          </div>
        )}
        <p className="mt-3 text-center text-xs text-muted">
          対戦中は自分の判定が最優先です。相手の盤面は多少遅れても大丈夫な作りになっています。
        </p>
      </div>
    );
  }

  // ---- 合意画面 ----
  if (vphase === "agree") {
    return (
      <div className="mx-auto max-w-2xl">
        <div className="mb-4 flex items-center gap-2">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-fuchsia-500/20 text-fuchsia-400">
            <Swords size={22} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-black leading-tight">リズム対戦</h2>
            <p className="truncate text-xs text-muted">
              部屋 {code || "—"} ・ 相手: {peerName ?? "—"}
              {peerLeft && <span className="ml-2 font-bold text-amber-300">相手が抜けました</span>}
            </p>
          </div>
          <button
            type="button"
            onClick={resetToLobby}
            className="shrink-0 rounded-full border border-app px-3 py-1.5 text-xs font-bold hover:bg-white/10"
          >
            ロビーへ
          </button>
        </div>
        {error && (
          <div className="mb-3 rounded-xl border border-red-400/40 bg-red-500/10 px-4 py-2 text-sm font-bold text-red-300">
            {error}
          </div>
        )}

        {/* 曲を出し合う */}
        <div className="mb-4 rounded-2xl border border-app bg-white/5 p-4">
          <div className="mb-2 text-sm font-black">① 曲を出し合おう</div>
          <p className="mb-3 text-[11px] text-muted">
            お互いが遊びたい曲を1曲ずつ提案します。両方が「この曲でOK」した曲で対戦します。
          </p>
          {decidedSongObj ? (
            <div className="rounded-xl border border-fuchsia-400/60 bg-fuchsia-500/10 px-4 py-3 text-center font-black text-fuchsia-200">
              曲決定：{decidedSongObj.title}
            </div>
          ) : (
            <>
              <div className="mb-2 flex gap-2 overflow-x-auto overscroll-x-contain pb-1">
                {(Object.keys(RHYTHM_GROUPS) as RhythmGroup[]).map((g) => {
                  const meta = RHYTHM_GROUPS[g];
                  const count = rhythmSongsByGroup(g).length;
                  const active = group === g;
                  return (
                    <button
                      key={g}
                      type="button"
                      disabled={count === 0}
                      onClick={() => {
                        setGroup(g);
                        setQuery("");
                      }}
                      className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold ${
                        active ? "text-white shadow" : "border border-app bg-white/5"
                      } ${count === 0 ? "opacity-50" : ""}`}
                      style={active ? { background: meta.gradient } : undefined}
                    >
                      {meta.label} {count > 0 && `(${count})`}
                    </button>
                  );
                })}
              </div>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="曲名で検索…"
                aria-label="曲名で検索"
                className="mb-2 w-full rounded-xl border border-app bg-white/5 px-3 py-2 text-sm font-bold outline-none placeholder:text-muted focus:border-fuchsia-400/60"
              />
              <div className="mb-3 max-h-56 space-y-1 overflow-y-auto overscroll-contain pr-1">
                {visibleSongs.map((s) => {
                  const active = myProposal === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => handlePropose(s)}
                      className={`flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-sm font-bold ${
                        active
                          ? "border-fuchsia-400/60 bg-fuchsia-500/10"
                          : "border-app bg-white/5 hover:bg-white/10"
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate">{s.title}</span>
                      <span className="shrink-0 text-[11px] text-muted">
                        {RHYTHM_GROUPS[s.group].artist} ・ {s.bpm} BPM
                      </span>
                      {active && <span className="shrink-0 text-xs text-fuchsia-300">提案中 ✓</span>}
                    </button>
                  );
                })}
                {visibleSongs.length === 0 && (
                  <p className="py-4 text-center text-xs text-muted">合う曲がありません。</p>
                )}
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="rounded-xl border border-app bg-white/5 p-3">
                  <div className="mb-1 text-[11px] font-bold text-muted">あなたの希望</div>
                  {mySong ? (
                    <>
                      <div className="truncate text-sm font-black">{mySong.title}</div>
                      <div className="mt-1 text-[11px] font-bold text-fuchsia-300">
                        {mySongOk === mySong.id ? "OK済み ✓" : ""}
                      </div>
                    </>
                  ) : (
                    <div className="text-sm text-muted">上のリストから選んでね</div>
                  )}
                </div>
                <div className="rounded-xl border border-app bg-white/5 p-3">
                  <div className="mb-1 text-[11px] font-bold text-muted">相手の希望</div>
                  {oppSong ? (
                    <>
                      <div className="truncate text-sm font-black">{oppSong.title}</div>
                      {mySongOk === oppSong.id ? (
                        <div className="mt-1 text-[11px] font-bold text-fuchsia-300">OK済み ✓</div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleAgreeSong(oppSong.id)}
                          className="mt-1 rounded-full bg-fuchsia-500 px-3 py-1 text-xs font-black text-white hover:bg-fuchsia-400"
                        >
                          この曲でOK
                        </button>
                      )}
                    </>
                  ) : (
                    <div className="text-sm text-muted">相手が選ぶのを待っています…</div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {/* 難易度を合わせる */}
        <div className="mb-4 rounded-2xl border border-app bg-white/5 p-4">
          <div className="mb-2 text-sm font-black">② 難易度を合わせよう</div>
          <p className="mb-3 text-[11px] text-muted">
            両者が同じ難易度を選んだら決定します。違う場合は相手の選択を見て変えられます。
          </p>
          {decidedDiff ? (
            <div className="rounded-xl border border-fuchsia-400/60 bg-fuchsia-500/10 px-4 py-3 text-center font-black text-fuchsia-200">
              難易度決定：{RHYTHM_DIFFICULTIES.find((d) => d.id === decidedDiff)?.label}
            </div>
          ) : (
            <div className="grid grid-cols-4 gap-2">
              {RHYTHM_DIFFICULTIES.map((d) => {
                const mine = myDiff === d.id;
                const opp = oppDiff === d.id;
                return (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => handlePickDiff(d.id)}
                    className={`rounded-xl border px-2 py-3 text-center transition-all ${
                      mine ? "border-transparent text-white shadow" : "border-app bg-white/5"
                    }`}
                    style={mine ? { background: d.color } : undefined}
                  >
                    <span className="block text-xs font-black">{d.label}</span>
                    <span className="mt-1 block text-[10px] font-bold opacity-80">
                      {opp ? "相手もこれ" : mine ? "あなた" : ""}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {myDiff && oppDiff && !decidedDiff && myDiff !== oppDiff && (
            <p className="mt-2 text-center text-[11px] font-bold text-amber-300">
              難易度が違います。相手に合わせるか、相手が変えるのを待ちましょう。
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={handleReady}
          disabled={!decidedSong || !decidedDiff || iAmReady || peerLeft}
          className="flex w-full items-center justify-center gap-2 rounded-2xl bg-fuchsia-500 py-4 text-lg font-black text-white shadow-lg shadow-fuchsia-500/30 hover:bg-fuchsia-400 disabled:opacity-60"
        >
          <Play size={22} />
          {iAmReady ? "相手の準備を待っています…" : "準備完了！"}
        </button>
        {peerLeft && (
          <p className="mt-2 text-center text-xs font-bold text-amber-300">
            相手が抜けたため、対戦を始められません。ロビーへ戻って新しい部屋を作ってください。
          </p>
        )}
      </div>
    );
  }

  // ---- プレイ画面 ----
  if (vphase === "playing" && begin) {
    const song = rhythmSongById(begin.songId);
    const oppName = peerName ?? "相手";
    return (
      <div>
        <div className="mb-2 flex items-center gap-2">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-fuchsia-500/20 text-fuchsia-400">
            <Swords size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-black">
              リズム対戦：{song?.title ?? ""}（
              {RHYTHM_DIFFICULTIES.find((d) => d.id === begin.difficulty)?.label}）
            </div>
            <div className="text-[11px] text-muted">相手: {oppName}</div>
          </div>
          <button
            type="button"
            onClick={resetToLobby}
            className="shrink-0 rounded-full border border-app px-3 py-1.5 text-xs font-bold hover:bg-white/10"
          >
            やめる
          </button>
        </div>
        {sabotageToast && (
          <div className="mb-2 rounded-xl border border-amber-400/50 bg-amber-500/15 px-4 py-2 text-center text-sm font-black text-amber-300">
            {sabotageToast}
          </div>
        )}
        {peerLeft && (
          <div className="mb-2 rounded-xl border border-amber-400/50 bg-amber-500/15 px-4 py-2 text-center text-sm font-bold text-amber-300">
            {forfeitPending
              ? "相手が途中で抜けました。最後まで遊ぶとあなたの勝ちになります。"
              : "相手が抜けました。ソロで最後まで遊べます。"}
          </div>
        )}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
          <div className="min-w-0 flex-1">
            <RhythmGame
              versus={{
                fixedSongId: begin.songId,
                fixedDifficulty: begin.difficulty,
                startAt: begin.startAt,
                onProgress: handleMyProgress,
                onFinish: handleMyFinish,
                onQuit: handleQuit,
                sabotage,
              }}
            />
            {/* 妨害ボタン */}
            <button
              type="button"
              onClick={fireSabotage}
              disabled={!sabotageReady || peerLeft || sabotagePending}
              className={`mt-3 flex w-full items-center justify-center gap-2 rounded-2xl py-3 font-black text-white transition-all ${
                sabotageReady
                  ? "bg-amber-500 shadow-lg shadow-amber-500/30 hover:bg-amber-400 active:scale-[0.98]"
                  : "bg-white/10 opacity-60"
              }`}
            >
              <Zap size={20} />
              {sabotagePending
                ? "妨害を送り中…"
                : sabotageReady
                  ? "妨害！（相手のノーツが少し速くなる）"
                  : `妨害は ${sabotageNextAt}コンボで使えるよ（今 ${myCombo}コンボ）`}
            </button>
            <p className="mt-1 text-center text-[11px] text-muted">
              10コンボごとに1回使えるよ。ノーツが1.3倍速で3秒だけ速くなるよ。
            </p>
          </div>
          {/* 相手の盤面 (小さい) */}
          <div className="w-full shrink-0 lg:w-[210px]">
            <div className="rounded-2xl border border-app bg-white/5 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="truncate text-xs font-black">{oppName}</span>
                {oppLagSec > 2 && (
                  <span className="shrink-0 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-black text-amber-300">
                    遅れているかも
                  </span>
                )}
              </div>
              <RhythmOpponentBoard
                songId={begin.songId}
                difficulty={begin.difficulty}
                opponentTimeMs={oppProgress?.timeMs ?? 0}
                running={oppRunning}
              />
              <div className="mt-2 space-y-1 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted">スコア</span>
                  <span className="font-black tabular-nums">
                    {(oppProgress?.score ?? 0).toLocaleString()}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">コンボ</span>
                  <span className="font-black tabular-nums">{oppProgress?.combo ?? 0}</span>
                </div>
                <div className="flex justify-between">
                  <span className="font-bold text-red-300">ミス</span>
                  <span className="font-black tabular-nums text-red-300">
                    {oppProgress?.misses ?? 0}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">精度</span>
                  <span className="font-black tabular-nums">
                    {oppProgress ? formatAccuracy(oppProgress.accuracy) : "—"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">最大コンボ</span>
                  <span className="font-black tabular-nums">{oppProgress?.maxCombo ?? 0}</span>
                </div>
              </div>
              {oppResult && (
                <div className="mt-2 rounded-xl bg-fuchsia-500/10 px-3 py-2 text-center text-xs font-black text-fuchsia-300">
                  相手は終了しました。あなたの結果を待っています…
                </div>
              )}
              {myResult && !oppResult && !peerLeft && (
                <div className="mt-2 rounded-xl bg-fuchsia-500/10 px-3 py-2 text-center text-xs font-black text-fuchsia-300">
                  あなたの結果を送りました。相手の終了を待っています…
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ---- 結果画面 ----
  if (vphase === "result") {
    const slot = mySlot;
    const mine = slot === 1 ? finalResult?.host ?? myResult : finalResult?.guest ?? myResult;
    const opp = slot === 1 ? finalResult?.guest ?? oppResult : finalResult?.host ?? oppResult;
    // 勝敗はサーバーの winner を使う (同点は "draw")。winner が無い
    // 古い結果だけスコア比較にフォールバックする (同点は引き分け)。
    const winnerSlot =
      finalResult?.winner === "host"
        ? 1
        : finalResult?.winner === "guest"
          ? 2
          : finalResult?.winner === "draw"
            ? 0
            : null;
    const isDraw =
      winnerSlot === 0 ||
      (winnerSlot === null && mine && opp ? mine.score === opp.score : false);
    const iWon = isDraw
      ? null
      : winnerSlot !== null
        ? winnerSlot === slot
        : mine && opp
          ? mine.score > opp.score
          : null;
    return (
      <div className="mx-auto max-w-2xl">
        <div className="mb-4 text-center">
          <div className="text-xs font-bold tracking-widest text-muted">対戦リザルト</div>
          <div className="mt-1 truncate text-lg font-black">
            {decidedSongObj?.title ?? begin?.songId ?? ""}
          </div>
          <div className="mt-2 text-2xl font-black">
            {isDraw
              ? "引き分け！"
              : iWon === null
                ? peerLeft
                  ? "相手は途中退出しました"
                  : "結果を待っています…"
                : iWon
                  ? "あなたの勝ち！"
                  : "相手の勝ち…"}
          </div>
        </div>
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          <div
            className={`rounded-2xl border p-4 ${
              iWon ? "border-amber-400/60 bg-amber-500/10" : "border-app bg-white/5"
            }`}
          >
            <div className="mb-2 text-sm font-black">あなた {iWon ? "👑" : ""}</div>
            {mine ? (
              <div className="space-y-1 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted">スコア</span>
                  <span className="font-black tabular-nums">{mine.score.toLocaleString()}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">精度</span>
                  <span className="font-black tabular-nums">{formatAccuracy(mine.accuracy)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">最大コンボ</span>
                  <span className="font-black tabular-nums">{mine.maxCombo}</span>
                </div>
                <div className="flex justify-between">
                  <span className="font-bold text-red-300">ミス</span>
                  <span className="font-black tabular-nums text-red-300">{mine.misses}</span>
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted">結果がありません。</p>
            )}
          </div>
          <div
            className={`rounded-2xl border p-4 ${
              iWon === false ? "border-amber-400/60 bg-amber-500/10" : "border-app bg-white/5"
            }`}
          >
            <div className="mb-2 truncate text-sm font-black">
              {peerName ?? "相手"} {iWon === false ? "👑" : ""}
            </div>
            {opp ? (
              <div className="space-y-1 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted">スコア</span>
                  <span className="font-black tabular-nums">{opp.score.toLocaleString()}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">精度</span>
                  <span className="font-black tabular-nums">{formatAccuracy(opp.accuracy)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted">最大コンボ</span>
                  <span className="font-black tabular-nums">{opp.maxCombo}</span>
                </div>
                <div className="flex justify-between">
                  <span className="font-bold text-red-300">ミス</span>
                  <span className="font-black tabular-nums text-red-300">{opp.misses}</span>
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted">
                {peerLeft ? "相手は途中で抜けました。" : "相手の結果を待っています…"}
              </p>
            )}
          </div>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleRematch}
            disabled={iWantRematch || peerLeft}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-fuchsia-500 py-3 font-black text-white hover:bg-fuchsia-400 disabled:opacity-60"
          >
            <RotateCcw size={18} />
            {iWantRematch ? "相手の返事を待っています…" : "もう一度対戦"}
          </button>
          <button
            type="button"
            onClick={resetToLobby}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-2xl border border-app bg-white/5 py-3 font-black hover:bg-white/10"
          >
            <ArrowLeft size={18} /> ロビーへ
          </button>
        </div>
        {oppWantRematch && !iWantRematch && (
          <p className="mt-2 text-center text-xs font-bold text-fuchsia-300">
            相手が「もう一度対戦」を希望しています。
          </p>
        )}
      </div>
    );
  }

  return null;
}
