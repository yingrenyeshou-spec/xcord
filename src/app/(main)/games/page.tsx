"use client";
// ゲームハブ（/games）。ひとりでも、同じ画面でふたりでも遊べるミニゲーム集。
// 合言葉ゲート: GAMES_PASSCODE が設定されている場合のみ、開くには合言葉が必要。
// 未設定なら誰でも開ける。通過済みかどうかは GET /api/games/gate で確認する。
import { useEffect, useState, type FormEvent } from "react";
import { Gamepad2, Lock } from "lucide-react";
import GamesHub from "@/components/games/GamesHub";

type GateState = "checking" | "locked" | "open" | "error";

export default function GamesPage() {
  const [gate, setGate] = useState<GateState>("checking");
  const [configured, setConfigured] = useState(true);
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // #20 (2026-11-20): ゲート確認の失敗は「エラー」として扱う。旧版は
  // ネットワークエラー時に locked (合言葉画面) にし、JSON パース失敗時は
  // checking のまま無限ローディングになっていた。
  const [gateRetry, setGateRetry] = useState(0);

  useEffect(() => {
    let alive = true;
    setGate("checking");
    fetch("/api/games/gate")
      .then((r) => (r.ok ? r.json().catch(() => null) : null))
      .then((d) => {
        if (!alive) return;
        if (!d) {
          setGate("error");
          return;
        }
        setConfigured(d.configured !== false);
        setGate(d.ok ? "open" : "locked");
      })
      .catch(() => {
        if (alive) setGate("error");
      });
    return () => {
      alive = false;
    };
  }, [gateRetry]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting || !passcode) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch("/api/games/gate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ passcode }),
      });
      const d = await res.json().catch(() => null);
      if (res.ok && d?.ok) {
        setGate("open");
      } else {
        // 入力欄はクリアしない（打ち直しやすくするため）。
        setError(d?.error || "合言葉が違います");
      }
    } catch {
      setError("確認できませんでした。もう一度お試しください");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="sticky top-0 z-10 bg-primary/80 backdrop-blur border-b border-app px-4 py-3 flex items-center gap-2">
        <Gamepad2 size={18} />
        <h1 className="font-bold text-lg">ゲーム</h1>
      </div>
      {gate === "open" ? (
        <div className="p-4 sm:p-6 w-full max-w-7xl">
          {/* H-12: 初めての人への一言案内 (詳しい案内カードは GamesHub 内)。 */}
          <p className="text-sm text-muted mb-4">
            ひとりでも、ふたりでも遊べるミニゲーム集です。初めての人は下の「はじめての人へ」からどうぞ。戦績・XP・実績はこの端末に保存されます。
          </p>
          <GamesHub />
        </div>
      ) : gate === "error" ? (
        <div className="p-4 sm:p-6 w-full max-w-md mx-auto">
          <div className="bg-secondary border border-app rounded-xl p-5 mt-10 text-center">
            <p className="font-bold">ゲームを開けませんでした</p>
            <p className="text-sm text-muted mt-2">サーバーとの確認に失敗しました。合言葉の問題ではありません。</p>
            <button type="button" onClick={() => setGateRetry((n) => n + 1)} className="game-btn-primary mt-4 w-full">
              もう一度試す
            </button>
          </div>
        </div>
      ) : gate === "checking" ? (
        // 確認中は鍵カードを出さない。合言葉が未設定の場合でも
        // 「ゲームは合言葉が必要です」が一瞬チラつくのを防ぐため。
        <div className="p-4 sm:p-6 w-full max-w-md mx-auto">
          <p className="text-muted mt-10 text-center">読み込み中…</p>
        </div>
      ) : (
        <div className="p-4 sm:p-6 w-full max-w-md mx-auto">
          <div className="bg-secondary border border-app rounded-xl p-5 mt-10">
            <div className="flex items-center gap-2 font-bold">
              <Lock size={18} />
              <span>ゲームは合言葉が必要です</span>
            </div>
            {!configured ? (
              <p className="text-muted mt-4">合言葉が未設定です</p>
            ) : (
              <form onSubmit={submit} className="mt-4">
                <p className="text-sm text-muted">合言葉を知っている人だけが遊べます。</p>
                <input
                  type="password"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="合言葉を入力"
                  autoComplete="off"
                  className="mt-3 w-full bg-tertiary border border-app rounded-lg px-3 py-2 outline-none"
                />
                {error && <p className="text-sm text-red-400 mt-2">{error}</p>}
                <button type="submit" disabled={submitting || !passcode} className="game-btn-primary mt-3 w-full disabled:opacity-50">
                  {submitting ? "確認中…" : "ゲームを開く"}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
