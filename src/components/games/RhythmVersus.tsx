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
  offResult,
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
  onResult,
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
import { reportGameResult } from "@/lib/gameStats";

type VPhase = "lobby" | "agree" | "playing" | "result";

/** 相手の進行 (受信時刻付き。遅れ表示に使う)。 */
type OppProgress = RhythmVersusProgress & { receivedAt: number };

function formatAccuracy(a: number): string {
  return `${(a * 100).toFixed(2)}%`;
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
  const [finalResult, setFinalResult] = useState<{ host: RhythmVersusResult | null; guest: RhythmVersusResult | null } | null>(null);
  const [iWantRematch, setIWantRematch] = useState(false);
  const [oppWantRematch, setOppWantRematch] = useState(false);

  /** 妨害の権利 (サーバー側の検証とちょうど同じ条件)。
   * mark = 最後に妨害を使ったときのコンボの 10 の倍数。
   * 現在のコンボの 10 の倍数が mark を超えたら 1 回使える。 */
  const sabotageMarkRef = useRef(0);
  const lastSabotageSentAtRef = useRef(0);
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
    setIWantRematch(false);
    setOppWantRematch(false);
    setPeerLeft(false);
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
      setBegin(info);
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
    const onRes = (r: { host: RhythmVersusResult | null; guest: RhythmVersusResult | null }) => {
      setFinalResult(r);
      setVphase("result");
      const slot = mySlotRef.current;
      const mine = slot === 1 ? r.host : r.guest;
      const opp = slot === 1 ? r.guest : r.host;
      if (mine && opp) {
        reportGameResult("rhythm-versus", mine.score >= opp.score ? "win" : "lose");
      }
    };
    const onRem = () => {
      resetAgree();
      setVphase("agree");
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
    onResult(onRes);
    onRematch(onRem);
    onRematchWanted(onRemWanted);
    onError(onErr);
    return () => {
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
      offResult(onRes);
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
    sendFinish(r);
  }, []);
  const handleQuit = useCallback(() => {
    resetToLobby();
  }, [resetToLobby]);

  const fireSabotage = () => {
    const now = Date.now();
    if (!sabotageReady) return;
    if (now - lastSabotageSentAtRef.current < RHYTHM_VERSUS_SABOTAGE_COOLDOWN_MS) return;
    sendSabotage();
    lastSabotageSentAtRef.current = now;
    sabotageMarkRef.current = Math.floor(myCombo / 10);
    setSabotageReady(false);
    setSabotageNextAt((sabotageMarkRef.current + 1) * 10);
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
              <div className="mb-2 flex gap-2 overflow-x-auto pb-1">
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
              <div className="mb-3 max-h-56 space-y-1 overflow-y-auto pr-1">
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
            相手が抜けました。ソロで最後まで遊べます。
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
              disabled={!sabotageReady || peerLeft}
              className={`mt-3 flex w-full items-center justify-center gap-2 rounded-2xl py-3 font-black text-white transition-all ${
                sabotageReady
                  ? "bg-amber-500 shadow-lg shadow-amber-500/30 hover:bg-amber-400 active:scale-[0.98]"
                  : "bg-white/10 opacity-60"
              }`}
            >
              <Zap size={20} />
              {sabotageReady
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
    const iWon = mine && opp ? mine.score >= opp.score : null;
    return (
      <div className="mx-auto max-w-2xl">
        <div className="mb-4 text-center">
          <div className="text-xs font-bold tracking-widest text-muted">対戦リザルト</div>
          <div className="mt-1 truncate text-lg font-black">
            {decidedSongObj?.title ?? begin?.songId ?? ""}
          </div>
          <div className="mt-2 text-2xl font-black">
            {peerLeft
              ? "相手は途中退出しました"
              : iWon === null
                ? "結果を待っています…"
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
