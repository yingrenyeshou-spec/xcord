// マリオ協力プレイのロビー (ネット・ロビー班)。
// - 部屋を作る (COOP_LEVELS からステージ選択→作成→コード表示＋コピー)
// - コードで参加する
// - URL `?marioCoop=CODE` からの自動参加
// - 参加が決まったら MarioBros を coop props 付きで描画する
// - DM・サーバーへの誘いは共有リンク (`/games?marioCoop=CODE`) のコピーで対応する
//   (/api/games はガーティック専用のため流用しない)
// - 通信は src/lib/marioCoopNet.ts 経由のみ (ゲームロジックは持たない)。
// - エンジン班が MarioBros の coop 配線を終えるまで、coop 付き MarioBros は
//   タイトル画面に協力中の表示を出すだけ (シミュレーション側の配線はエンジン班)。
"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  COOP_LEVELS,
  createRoom,
  getSession,
  joinRoom,
  leaveRoom,
  onError,
  onPeerJoined,
  onPeerLeft,
  type MarioCoopSession,
} from "@/lib/marioCoopNet";

const MarioBros = dynamic(() => import("./MarioBros"), { ssr: false, loading: () => <div className="py-16 text-center text-sm font-bold">読み込み中…</div> });

type LobbyPhase = "menu" | "waiting" | "playing";

export default function MarioCoopLobby({ onExit }: { onExit?: () => void }) {
  const [phase, setPhase] = useState<LobbyPhase>("menu");
  /** 現在のフェーズ (onPeerLeft の [] useEffect から読むため ref にも写す)。 */
  const phaseRef = useRef<LobbyPhase>("menu");
  phaseRef.current = phase;
  const [session, setSession] = useState<MarioCoopSession | null>(null);
  const [stageId, setStageId] = useState("coop-1"); // 2026-11-25: "1-1"→"coop-1"。初期値が協力専用ステージ以外だとホストとゲストで違うステージに入る罠があった
  const [codeInput, setCodeInput] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState("");
  const autoJoinedRef = useRef(false);

  const inviteUrl = useCallback((code: string) => {
    if (typeof window === "undefined") return `/games?marioCoop=${code}`;
    return `${window.location.origin}/games?marioCoop=${code}`;
  }, []);

  const copyInvite = useCallback(async (code: string) => {
    const url = inviteUrl(code);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // クリップボードが使えない環境ではリンクをエラー欄に表示する。
      setNotice(`リンクをコピーできませんでした: ${url}`);
    }
  }, [inviteUrl]);

  const doJoin = useCallback(async (code: string) => {
    const c = code.trim().toUpperCase();
    if (!c) {
      setError("コードを入力してください");
      return;
    }
    setBusy(true);
    setError("");
    const res = await joinRoom(c);
    setBusy(false);
    if (!res) {
      setError("部屋に入れませんでした。コードを確認してください。");
      return;
    }
    const s = getSession();
    if (!s) {
      setError("部屋に入れませんでした。もう一度お試しください。");
      return;
    }
    setSession(s);
    setPhase("playing");
  }, []);

  // ?marioCoop=CODE からの自動参加 (FighterOnline の ?fighter= と同じ形)。
  useEffect(() => {
    if (autoJoinedRef.current) return;
    autoJoinedRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const code = (params.get("marioCoop") || "").trim().toUpperCase();
    if (code) void doJoin(code);
  }, [doJoin]);

  // 相手の参加・退出を受け取る。
  useEffect(() => {
    onPeerJoined((info) => {
      setSession((prev) => {
        if (!prev) return prev;
        return { ...prev, peerName: info.name };
      });
      // ホストが待機中に相手が来たらプレイへ進む。
      setPhase((p) => (p === "waiting" ? "playing" : p));
      setNotice("");
    });
    onPeerLeft((info) => {
      // プレイ中は MarioBros 側が切断を処理する (ホスト: ソロ継続、ゲスト: ホスト昇格)。
      // ロビーがここで phase/session を変えると MarioBros がアンマウントされ、
      // ソロ継続もホスト昇格も死ぬ (統合で発見)。
      if (phaseRef.current === "playing") return;
      if (info.slot === 2) {
        // ゲストが抜けた: ホストは待機に戻る (新しい参加者を待てる)。
        setNotice("相手が抜けました。新しい参加者を待っています。");
        setSession((prev) => (prev ? { ...prev, peerName: "相手" } : prev));
        setPhase((p) => (p === "playing" ? "waiting" : p));
      } else {
        // ホストが抜けた: 部屋は消えたのでロビーに戻る。
        setNotice("ホストが抜けたため、部屋は閉じられました。");
        setSession(null);
        setPhase("menu");
      }
    });
    onError((message) => setError(message));
  }, []);

  const handleCreate = useCallback(async () => {
    setBusy(true);
    setError("");
    const res = await createRoom(stageId);
    setBusy(false);
    if (!res) {
      setError("部屋を作れませんでした。もう一度お試しください。");
      return;
    }
    const s = getSession();
    if (!s) {
      setError("部屋を作れませんでした。もう一度お試しください。");
      return;
    }
    setSession(s);
    setPhase("waiting");
  }, [stageId]);

  const handleLeave = useCallback(() => {
    leaveRoom();
    setSession(null);
    setPhase("menu");
    setNotice("");
    setError("");
    if (onExit) onExit();
  }, [onExit]);

  // 参加済み: MarioBros を coop props 付きで描画する。
  if (phase === "playing" && session) {
    return (
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-app bg-white/5 px-3 py-2 text-xs font-bold">
          <span className="rounded-full bg-green-500/20 px-2 py-0.5 text-green-400">
            👥 協力プレイ中 (P{session.slot})
          </span>
          <span className="text-muted">
            ステージ {session.stageId}・相手: {session.peerName}
          </span>
          <span className="ml-auto flex gap-2">
            <button
              type="button"
              onClick={() => void copyInvite(session.roomId)}
              className="rounded-full bg-white/10 px-3 py-1 hover:bg-white/20"
            >
              {copied ? "✓ コピー済み" : "🔗 招待リンクをコピー"}
            </button>
            <button
              type="button"
              onClick={handleLeave}
              className="rounded-full bg-red-500/20 px-3 py-1 text-red-300 hover:bg-red-500/30"
            >
              抜ける
            </button>
          </span>
        </div>
        {notice && <p className="rounded-xl bg-amber-500/15 px-3 py-2 text-xs font-bold text-amber-300">{notice}</p>}
        <MarioBros coop={session} />
      </div>
    );
  }

  // ホスト待機中: コード表示＋コピー＋相手待ち。
  if (phase === "waiting" && session) {
    return (
      <div className="card mx-auto max-w-lg space-y-4 p-5 text-center">
        <h2 className="text-lg font-black">👥 マリオ協力プレイ</h2>
        <p className="text-sm text-muted">
          部屋を作りました。相手がコードで参加するのを待っています。
        </p>
        <div className="rounded-2xl bg-black/30 p-4">
          <p className="text-xs font-bold text-muted">参加コード</p>
          <p className="text-3xl font-black tracking-[0.3em] text-yellow-300">{session.roomId}</p>
          <p className="mt-1 text-xs text-muted">ステージ {session.stageId}・あなたは P1 (ホスト)</p>
        </div>
        <button
          type="button"
          onClick={() => void copyInvite(session.roomId)}
          className="game-btn-primary w-full rounded-xl py-2.5 text-sm font-bold"
        >
          {copied ? "✓ コピー済み！" : "🔗 招待リンクをコピー"}
        </button>
        <p className="text-xs leading-relaxed text-muted">
          招待リンクを DM やサーバーのチャンネルに貼ると、相手はリンクを開くだけで参加できます。
        </p>
        {notice && <p className="rounded-xl bg-amber-500/15 px-3 py-2 text-xs font-bold text-amber-300">{notice}</p>}
        <button
          type="button"
          onClick={handleLeave}
          className="w-full rounded-xl border border-app bg-white/5 py-2 text-sm font-bold hover:border-accent"
        >
          キャンセルしてロビーに戻る
        </button>
      </div>
    );
  }

  // ロビーメニュー: 部屋を作る / コードで参加する。
  return (
    <div className="card mx-auto max-w-lg space-y-5 p-5">
      <h2 className="text-center text-lg font-black">👥 マリオ協力プレイ</h2>
      <p className="text-center text-sm text-muted">
        2人で同じステージを遊ぶ協力プレイ。P1 (ホスト) の画面が進行役で、P2 は入力を送ります。
      </p>

      <div className="space-y-2 rounded-2xl bg-black/20 p-4">
        <p className="text-sm font-black">部屋を作る</p>
        <label className="block text-xs font-bold text-muted">
          ステージ
          <select
            value={stageId}
            onChange={(e) => setStageId(e.target.value)}
            className="mt-1 w-full rounded-xl border border-app bg-black/40 px-3 py-2 text-sm font-bold"
          >
            {COOP_LEVELS.map((lv) => (
              <option key={lv.id} value={lv.id}>
                {lv.id} {lv.name}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleCreate()}
          className="game-btn-primary w-full rounded-xl py-2.5 text-sm font-bold disabled:opacity-40"
        >
          {busy ? "作成中…" : "部屋を作る"}
        </button>
      </div>

      <div className="space-y-2 rounded-2xl bg-black/20 p-4">
        <p className="text-sm font-black">コードで参加する</p>
        <input
          value={codeInput}
          onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
          onKeyDown={(e) => {
            if (e.key === "Enter") void doJoin(codeInput);
          }}
          placeholder="6文字のコード (例: ABC123)"
          maxLength={6}
          className="w-full rounded-xl border border-app bg-black/40 px-3 py-2 text-center text-lg font-black tracking-[0.3em] placeholder:text-sm placeholder:font-normal placeholder:tracking-normal"
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => void doJoin(codeInput)}
          className="w-full rounded-xl border border-accent bg-accent/10 py-2.5 text-sm font-bold hover:bg-accent/20 disabled:opacity-40"
        >
          {busy ? "参加中…" : "参加する"}
        </button>
      </div>

      {error && <p className="rounded-xl bg-red-500/15 px-3 py-2 text-xs font-bold text-red-300">{error}</p>}
      {notice && <p className="rounded-xl bg-amber-500/15 px-3 py-2 text-xs font-bold text-amber-300">{notice}</p>}

      {onExit && (
        <button
          type="button"
          onClick={onExit}
          className="w-full rounded-xl border border-app bg-white/5 py-2 text-sm font-bold hover:border-accent"
        >
          閉じる
        </button>
      )}
    </div>
  );
}
