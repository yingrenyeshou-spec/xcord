// 伝言ゲームのパネル (ロビー・お題・描画・推測・発表)。
// 遊び自体は Socket.IO の game:* イベントが主経路で、REST (/api/games) は
// 作成と状態取得を担う。課題 (game:step-assigned) は自分宛てだけに届く。
// クライアントの残り時間表示は stepEndsAt からの計算だけで、締め切りはサーバーが行う。
"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { X, Crown, Gamepad2, LogOut, Play, Eye, UserX } from "lucide-react";
import { getSocket } from "@/lib/socket";
import { uploadDrawingPng } from "@/lib/upload";
import Avatar from "@/components/Avatar";
import DrawingCanvas from "@/components/DrawingCanvas";
import GameRevealModal, { type RevealChain } from "@/components/GameRevealModal";

const ROUND_LENGTHS = [30, 60, 90];
const GAME_TEXT_MAX = 140;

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
}: {
  channelId: string;
  /** null なら新規作成フォームから始める。 */
  gameId: string | null;
  onClose: () => void;
}) {
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id as string | undefined;
  const [gameId, setGameId] = useState<string | null>(initialGameId);
  const [game, setGame] = useState<any | null>(null);
  const [assignment, setAssignment] = useState<any | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [roundLength, setRoundLength] = useState(60);
  const [maxPlayers, setMaxPlayers] = useState(10);
  const [text, setText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [uploadingDrawing, setUploadingDrawing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [reveal, setReveal] = useState<{ index: number; total: number; chain: RevealChain | null; chains: RevealChain[] } | null>(null);
  const [revealOpen, setRevealOpen] = useState(false);
  const [localReveal, setLocalReveal] = useState(false);
  // P2-7: 観戦中かどうか。観戦者は公開 state と発表だけを受け取り、課題は届かず提出もできない。
  const [spectating, setSpectating] = useState(false);
  const gameRef = useRef<any | null>(null);
  gameRef.current = game;

  const fetchState = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/games/${id}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "ゲームの取得に失敗しました");
      setGame(data.game);
      setAssignment(data.game?.myAssignment ?? null);
      if (data.game?.status === "finished" && data.game?.chains) {
        setReveal({ index: 0, total: data.game.chains.length, chain: data.game.chains[0] ?? null, chains: data.game.chains });
      }
      return data.game;
    } catch (e) {
      setError(e instanceof Error ? e.message : "ゲームの取得に失敗しました");
      return null;
    }
  }, []);

  // 残り時間の表示用 (締め切り自体はサーバー)。
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // ソケット購読: state / 課題 / 発表 / 終了。
  useEffect(() => {
    if (!gameId) return;
    const socket = getSocket();
    const onState = (state: any) => {
      if (!state || state.id !== gameId) return;
      const prev = gameRef.current;
      setGame((cur: any) => (cur ? { ...cur, ...state, chains: cur.chains, myAssignment: cur.myAssignment } : state));
      if (!prev || prev.status !== state.status || prev.currentStep !== state.currentStep) {
        fetchState(gameId);
      }
    };
    const onAssigned = (payload: any) => {
      if (payload?.gameId === gameId && payload?.assignment) setAssignment(payload.assignment);
    };
    const onReveal = (payload: any) => {
      if (payload?.gameId !== gameId) return;
      setReveal({ index: payload.index ?? 0, total: payload.total ?? 0, chain: payload.chain ?? null, chains: payload.chains ?? [] });
      setLocalReveal(false);
      setRevealOpen(true);
    };
    const onEnded = (payload: any) => {
      if (payload?.gameId !== gameId) return;
      setRevealOpen(false);
      fetchState(gameId);
    };
    const onKicked = (payload: any) => {
      if (payload?.gameId === gameId) {
        setNotice("ホストにキックされました");
        fetchState(gameId);
      }
    };
    socket.on("game:state", onState);
    socket.on("game:step-assigned", onAssigned);
    socket.on("game:reveal", onReveal);
    socket.on("game:ended", onEnded);
    socket.on("game:kicked", onKicked);
    socket.emit("game:sync", { gameId });
    fetchState(gameId);
    return () => {
      socket.off("game:state", onState);
      socket.off("game:step-assigned", onAssigned);
      socket.off("game:reveal", onReveal);
      socket.off("game:ended", onEnded);
      socket.off("game:kicked", onKicked);
    };
  }, [gameId, fetchState]);

  const emitWithAck = (event: string, payload: any): Promise<any> =>
    new Promise((resolve) => {
      const socket = getSocket();
      socket.emit(event, payload, (res: any) => resolve(res ?? { ok: false, error: "no-ack" }));
      setTimeout(() => resolve({ ok: false, error: "timeout" }), 8000);
    });

  const createGame = async () => {
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/games", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId, roundLength, maxPlayers }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "ゲームの作成に失敗しました");
      setGameId(data.game.id);
      getSocket().emit("game:sync", { gameId: data.game.id });
    } catch (e) {
      setError(e instanceof Error ? e.message : "ゲームの作成に失敗しました");
    } finally {
      setLoading(false);
    }
  };

  const joinGame = async () => {
    if (!gameId) return;
    setError(null);
    try {
      const res = await fetch(`/api/games/${gameId}/join`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "参加に失敗しました");
      await emitWithAck("game:join", { gameId });
      await fetchState(gameId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "参加に失敗しました");
    }
  };

  const leaveGame = async () => {
    if (!gameId) return;
    try {
      await fetch(`/api/games/${gameId}/leave`, { method: "POST" });
      await emitWithAck("game:leave", { gameId });
    } catch { /* 離脱の失敗は無視して閉じる */ }
    onClose();
  };

  const startGame = async () => {
    if (!gameId) return;
    setError(null);
    const res = await emitWithAck("game:start", { gameId });
    if (!res?.ok) {
      setError(res?.error === "need-players" ? "開始するには 2 人以上が必要です" : res?.error === "not-host" ? "ホストだけが開始できます" : "開始できませんでした");
    } else {
      await fetchState(gameId);
    }
  };

  const kickPlayer = async (userId: string) => {
    if (!gameId) return;
    const res = await emitWithAck("game:kick", { gameId, userId });
    if (!res?.ok) setError("キックできませんでした");
    else await fetchState(gameId);
  };

  const submitText = async (event: "game:submit-prompt" | "game:submit-guess") => {
    if (!gameId) return;
    const value = text.trim();
    if (!value || value.length > GAME_TEXT_MAX) return;
    setSubmitting(true);
    setError(null);
    const res = await emitWithAck(event, { gameId, text: value });
    setSubmitting(false);
    if (!res?.ok) {
      setError(res?.error === "wrong-step" ? "今はその提出はできません" : res?.error === "rate-limited" ? "提出が多すぎます。少し待ってください" : "提出に失敗しました");
      return;
    }
    setText("");
    setAssignment((a: any) => (a ? { ...a, submitted: true } : a));
    await fetchState(gameId);
  };

  const submitDrawing = async (blob: Blob) => {
    if (!gameId) return;
    setUploadingDrawing(true);
    setError(null);
    try {
      const url = await uploadDrawingPng(blob);
      const res = await emitWithAck("game:submit-drawing", { gameId, imageUrl: url });
      if (!res?.ok) {
        setError(res?.error === "invalid-image" ? "絵のアップロードURLが不正です" : res?.error === "wrong-step" ? "今は絵の提出はできません" : "提出に失敗しました");
        return;
      }
      setAssignment((a: any) => (a ? { ...a, submitted: true } : a));
      await fetchState(gameId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "絵のアップロードに失敗しました。もう一度お試しください");
    } finally {
      setUploadingDrawing(false);
    }
  };

  const nextReveal = async () => {
    if (!gameId) return;
    const res = await emitWithAck("game:next", { gameId });
    if (!res?.ok) setError("発表を進められませんでした");
    else if (res.finished) await fetchState(gameId);
  };

  const openResults = () => {
    // 終了済みゲームの結果は REST の chains からローカルでめくる。
    if (game?.chains?.length) {
      setReveal({ index: 0, total: game.chains.length, chain: game.chains[0], chains: game.chains });
      setLocalReveal(true);
      setRevealOpen(true);
    }
  };

  const remainingSec = game?.stepEndsAt ? Math.max(0, Math.floor((new Date(game.stepEndsAt).getTime() - now) / 1000)) : null;
  const isHost = game?.hostId === meId;
  const mePlayer = game?.players?.find((p: any) => p.userId === meId);
  const amActivePlayer = !!mePlayer && !mePlayer.leftAt;
  const activePlayers = (game?.players ?? []).filter((p: any) => !p.leftAt);
  const submittedIds: string[] = game?.submittedUserIds ?? [];

  // P2-7: 観戦の登録・解除。進行中・発表中のゲームで、参加していないチャンネル
  // メンバーがこのパネルを開いたら自動で観戦に入る (game:watch)。
  // 観戦中は game:state / game:reveal が届き、進行が見られる。
  // 参加者になった場合 (ロビーで参加) やパネルを閉じた場合は解除する。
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
      socket.emit("game:unwatch", { gameId });
      setSpectating(false);
    };
  }, [gameId, game?.status, amActivePlayer]);

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-3" onClick={onClose}>
      <div
        className="bg-secondary border border-app rounded-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="伝言ゲーム"
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-app sticky top-0 bg-secondary z-10">
          <Gamepad2 size={18} />
          <div className="font-bold flex-1 truncate">伝言ゲーム {game ? `· ${statusLabel(game.status)}` : ""}</div>
          {remainingSec !== null && game && ["prompt", "drawing", "guessing"].includes(game.status) && (
            <span className="text-sm font-bold px-2 py-0.5 rounded bg-tertiary">残り {remainingSec} 秒</span>
          )}
          <button onClick={onClose} className="p-1.5 rounded hover:bg-tertiary text-muted" title="閉じる" aria-label="閉じる">
            <X size={18} />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {error && <div className="text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{error}</div>}
          {notice && <div className="text-sm text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">{notice}</div>}

          {!gameId && (
            <div className="space-y-3">
              <p className="text-sm text-muted">
                お題を書いて、絵を描いて、絵を言葉にする伝言ゲームです。チェーンが一周したら、全員で発表を見ます。
                参加できるのはこのサーバーのメンバーだけです。
              </p>
              <div>
                <label className="text-sm font-bold">1ステップの時間</label>
                <div className="flex gap-2 mt-1">
                  {ROUND_LENGTHS.map((s) => (
                    <button key={s} onClick={() => setRoundLength(s)} className={`px-3 py-1.5 rounded-lg text-sm ${roundLength === s ? "accent-bg text-white" : "bg-tertiary"}`}>
                      {s} 秒
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="text-sm font-bold">最大人数 (2〜30人)</label>
                <input type="number" min={2} max={30} value={maxPlayers} onChange={(e) => setMaxPlayers(Math.min(30, Math.max(2, Number(e.target.value) || 10)))} className="input w-24 mt-1 ml-2" />
                <span className="text-xs text-muted ml-2">既定は 10 人です</span>
              </div>
              <button onClick={createGame} disabled={loading} className="btn accent-bg text-white w-full disabled:opacity-50">
                {loading ? "作成中…" : "ゲームを作る (自分がホストになります)"}
              </button>
            </div>
          )}

          {gameId && !game && (
            <div className="text-sm text-muted text-center py-8">ゲームを読み込んでいます…</div>
          )}

          {game && game.status === "lobby" && (
            <div className="space-y-3">
              <div className="text-sm text-muted">
                1ステップ {game.roundLength} 秒 · 最大 {game.maxPlayers} 人 · 開始するには 2 人以上が必要です。
                開始後は途中参加できません。
              </div>
              <div>
                <div className="font-bold text-sm mb-1">参加者 ({activePlayers.length}人)</div>
                <ul className="space-y-1">
                  {activePlayers.map((p: any) => (
                    <li key={p.userId} className="flex items-center gap-2 text-sm">
                      <Avatar src={p.avatarUrl} name={p.displayName} size={24} />
                      <span className="flex-1 truncate">{p.displayName}</span>
                      {p.isHost && <span className="inline-flex items-center gap-1 text-amber-400 text-xs"><Crown size={12} /> ホスト</span>}
                      {isHost && p.userId !== meId && (
                        <button onClick={() => kickPlayer(p.userId)} className="text-xs text-red-400 hover:underline inline-flex items-center gap-1" title="キック">
                          <UserX size={12} /> キック
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="flex gap-2">
                {!amActivePlayer && (
                  <button onClick={joinGame} className="btn accent-bg text-white flex-1">参加する</button>
                )}
                {amActivePlayer && isHost && (
                  <button onClick={startGame} className="btn accent-bg text-white flex-1 inline-flex items-center justify-center gap-1">
                    <Play size={16} /> ゲームを開始
                  </button>
                )}
                {amActivePlayer && (
                  <button onClick={leaveGame} className="btn flex-1 inline-flex items-center justify-center gap-1">
                    <LogOut size={16} /> 抜ける
                  </button>
                )}
              </div>
            </div>
          )}

          {game && ["prompt", "drawing", "guessing"].includes(game.status) && (
            <div className="space-y-3">
              <div className="text-sm text-muted">
                ステップ {game.currentStep + 1} / {game.totalSteps} · {kindLabel(assignment?.kind ?? game.status)}の番です
                {submittedIds.length > 0 && ` · 提出済み ${submittedIds.length}/${activePlayers.length}人`}
              </div>
              {!amActivePlayer && (
                <div className="text-sm bg-tertiary rounded-lg p-3">
                  {spectating ? (
                    <>
                      <span className="font-bold inline-flex items-center gap-1"><Eye size={14} /> 観戦中</span>
                      <span className="text-muted"> — 提出はできません。お題・絵の内容は発表まで見られません。</span>
                      {remainingSec !== null && (
                        <div className="text-muted mt-1">このステップの残り時間: 約 {remainingSec} 秒 · 提出済み {submittedIds.length}/{activePlayers.length}人</div>
                      )}
                    </>
                  ) : (
                    "あなたはこのゲームに参加していません。開始後の途中参加はできません。"
                  )}
                </div>
              )}
              {amActivePlayer && assignment && !assignment.submitted && (
                <>
                  {assignment.kind === "prompt" && assignment.stepIndex === 0 && (
                    <div>
                      <label className="text-sm font-bold">お題を書いてください (140文字まで)</label>
                      <textarea value={text} onChange={(e) => setText(e.target.value.slice(0, GAME_TEXT_MAX))} rows={3} className="input w-full mt-1" placeholder="例: 宇宙でラーメンを食べる猫" />
                      <div className="text-xs text-muted text-right">{text.length}/{GAME_TEXT_MAX}</div>
                      <button onClick={() => submitText("game:submit-prompt")} disabled={!text.trim() || submitting} className="btn accent-bg text-white w-full disabled:opacity-50">
                        {submitting ? "送信中…" : "お題を提出する"}
                      </button>
                    </div>
                  )}
                  {assignment.kind === "drawing" && (
                    <div>
                      {assignment.sourceText ? (
                        <div className="bg-tertiary rounded-lg p-3 mb-2">
                          <div className="text-xs text-muted">描くお題</div>
                          <div className="font-bold break-words">{assignment.sourceText}</div>
                        </div>
                      ) : (
                        <div className="bg-tertiary rounded-lg p-3 mb-2 text-sm text-muted">
                          前の人の提出がありませんでした。自由に描いてください。
                        </div>
                      )}
                      <DrawingCanvas onSubmit={submitDrawing} submitting={uploadingDrawing} />
                    </div>
                  )}
                  {assignment.kind === "guessing" && (
                    <div>
                      {assignment.sourceImageUrl ? (
                        <img src={assignment.sourceImageUrl} alt="前の人が描いた絵" className="w-full rounded-lg border border-app mb-2 bg-white" />
                      ) : (
                        <div className="bg-tertiary rounded-lg p-3 mb-2 text-sm text-muted">
                          前の人の絵がありませんでした。何が描かれていたと思うか、自由に書いてください。
                        </div>
                      )}
                      <label className="text-sm font-bold">この絵を言葉で説明してください (140文字まで)</label>
                      <textarea value={text} onChange={(e) => setText(e.target.value.slice(0, GAME_TEXT_MAX))} rows={3} className="input w-full mt-1" placeholder="例: 宇宙でラーメンを食べる猫" />
                      <div className="text-xs text-muted text-right">{text.length}/{GAME_TEXT_MAX}</div>
                      <button onClick={() => submitText("game:submit-guess")} disabled={!text.trim() || submitting} className="btn accent-bg text-white w-full disabled:opacity-50">
                        {submitting ? "送信中…" : "推測を提出する"}
                      </button>
                    </div>
                  )}
                </>
              )}
              {amActivePlayer && assignment?.submitted && (
                <div className="text-sm bg-tertiary rounded-lg p-3">
                  提出済みです。他のプレイヤーを待っています… ({submittedIds.length}/{activePlayers.length}人)
                </div>
              )}
              {amActivePlayer && !assignment && (
                <div className="text-sm text-muted">このステップの課題がありません (離脱したためスキップされました)。</div>
              )}
              <div>
                <div className="font-bold text-sm mb-1">参加者</div>
                <ul className="space-y-1 text-sm">
                  {activePlayers.map((p: any) => (
                    <li key={p.userId} className="flex items-center gap-2">
                      <Avatar src={p.avatarUrl} name={p.displayName} size={20} />
                      <span className="flex-1 truncate">{p.displayName}</span>
                      {submittedIds.includes(p.userId) ? <span className="text-emerald-400 text-xs">提出済み</span> : <span className="text-muted text-xs">考え中…</span>}
                    </li>
                  ))}
                  {(game.players ?? []).filter((p: any) => p.leftAt).map((p: any) => (
                    <li key={p.userId} className="flex items-center gap-2 text-muted">
                      <Avatar src={p.avatarUrl} name={p.displayName} size={20} />
                      <span className="flex-1 truncate">{p.displayName} (離脱)</span>
                    </li>
                  ))}
                </ul>
              </div>
              <button onClick={leaveGame} className="btn w-full inline-flex items-center justify-center gap-1">
                <LogOut size={16} /> ゲームから抜ける
              </button>
            </div>
          )}

          {game && game.status === "reveal" && (
            <div className="space-y-3">
              <p className="text-sm">全員の一周が終わりました！発表を見ましょう。</p>
              {amActivePlayer || game.wasPlayer || spectating || game.isSpectator ? (
                <button
                  onClick={() => { setLocalReveal(false); setRevealOpen(true); }}
                  className="btn accent-bg text-white w-full inline-flex items-center justify-center gap-1"
                >
                  <Eye size={16} /> 発表を見る
                </button>
              ) : (
                <p className="text-sm text-muted">発表は参加者と観戦者だけが見られます。</p>
              )}
            </div>
          )}

          {game && game.status === "finished" && (
            <div className="space-y-3">
              <p className="text-sm">ゲームが終わりました。</p>
              <button onClick={openResults} disabled={!game.chains?.length} className="btn accent-bg text-white w-full inline-flex items-center justify-center gap-1 disabled:opacity-50">
                <Eye size={16} /> 結果を見る
              </button>
              {!game.chains?.length && <p className="text-sm text-muted">結果を読み込めませんでした。画面を開き直してください。</p>}
            </div>
          )}

          {game && game.status === "cancelled" && (
            <div className="text-sm text-muted">このゲームは中止されました (全員が離脱したか、サーバーが再起動されました)。</div>
          )}
        </div>
      </div>

      {revealOpen && reveal && reveal.chains.length > 0 && (
        <GameRevealModal
          chains={reveal.chains}
          startIndex={localReveal ? 0 : reveal.index}
          isHost={isHost}
          isLocal={localReveal}
          onNext={nextReveal}
          onFinish={nextReveal}
          onClose={() => setRevealOpen(false)}
        />
      )}
    </div>
  );
}
