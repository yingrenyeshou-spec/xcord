"use client";
import { useCallback, useEffect, useState } from "react";
import { LifeBuoy } from "lucide-react";

// 管理画面: テトリス・ゲスト戦闘力の救済申請 (2026-12-18)。
// 旧 guestId を失った人の統合申請のうち、自動承認条件 (旧行が14日以上
// 未使用 かつ rating < 1900) に当たらなかったものが審査待ちに並ぶ。
// 承認すると旧戦績が現在のゲスト行へ統合され旧行は削除される。

type GuestSummary = {
  displayName: string;
  rating: number;
  wins: number;
  losses: number;
  peak: number;
  updatedAt: string;
} | null;

type PendingRequest = {
  id: string;
  oldDisplayName: string;
  createdAt: string;
  oldGuest: GuestSummary;
  newGuest: GuestSummary;
};

type RecentRequest = {
  id: string;
  oldDisplayName: string;
  status: string;
  autoApproved: boolean;
  createdAt: string;
  resolvedAt: string | null;
};

function guestLine(label: string, guest: GuestSummary): string {
  if (!guest) return `${label}: 行なし`;
  const updated = new Date(guest.updatedAt).toLocaleString("ja-JP");
  return `${label}: ${guest.displayName} / 戦闘力 ${guest.rating} (最高 ${guest.peak}) / ${guest.wins}勝${guest.losses}敗 / 最終更新 ${updated}`;
}

export default function TetrisGuestRecoveryPanel() {
  const [pending, setPending] = useState<PendingRequest[]>([]);
  const [recent, setRecent] = useState<RecentRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/tetris-guest-recovery");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "読み込みに失敗しました");
      setPending(Array.isArray(data.pending) ? data.pending : []);
      setRecent(Array.isArray(data.recent) ? data.recent : []);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "読み込みに失敗しました");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const resolve = async (id: string, action: "approve" | "reject") => {
    if (resolvingId) return;
    setResolvingId(id);
    setMsg("");
    try {
      const res = await fetch("/api/admin/tetris-guest-recovery", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "処理に失敗しました");
      setMsg(
        action === "approve"
          ? `統合しました（${data.displayName} / 戦闘力 ${data.rating}）。`
          : "申請を却下しました。",
      );
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "処理に失敗しました");
      await load();
    } finally {
      setResolvingId(null);
    }
  };

  return (
    <section className="card space-y-3">
      <div className="flex items-center gap-2 font-bold">
        <LifeBuoy size={18} className="text-sky-400" /> テトリス・ゲスト救済申請 ({pending.length}件)
      </div>
      <div className="text-xs text-muted">
        旧ゲスト名を申告した統合申請のうち、自動承認（旧行が14日以上未使用・戦闘力1900未満）に当たらなかったものです。承認すると旧戦績が現在のゲストへ統合され、旧行は削除されます。
      </div>
      {msg && <div className="text-sm text-muted">{msg}</div>}
      {loading ? (
        <div className="text-sm text-muted">読み込み中...</div>
      ) : pending.length === 0 ? (
        <div className="text-sm text-muted">審査中の申請はありません。</div>
      ) : (
        pending.map((r) => (
          <div key={r.id} className="border border-app rounded-lg p-3 space-y-1">
            <div className="flex items-center gap-2 text-sm flex-wrap">
              <span className="font-medium">{r.oldDisplayName}</span>
              <span className="text-xs text-muted ml-auto">
                {new Date(r.createdAt).toLocaleString("ja-JP")}
              </span>
            </div>
            <div className="text-sm text-muted">{guestLine("旧ゲスト", r.oldGuest)}</div>
            <div className="text-sm text-muted">{guestLine("現在のゲスト", r.newGuest)}</div>
            <div className="flex gap-2 pt-1">
              <button
                className="btn text-sm"
                disabled={resolvingId === r.id}
                onClick={() => {
                  if (confirm("この申請を承認して戦績を統合しますか？旧ゲスト行は削除されます。")) {
                    resolve(r.id, "approve");
                  }
                }}
              >
                {resolvingId === r.id ? "処理中..." : "承認して統合する"}
              </button>
              <button
                className="btn-ghost border border-app text-sm text-red-400"
                disabled={resolvingId === r.id}
                onClick={() => {
                  if (confirm("この申請を却下しますか？")) resolve(r.id, "reject");
                }}
              >
                却下する
              </button>
            </div>
          </div>
        ))
      )}
      {recent.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted">処理済み（直近{recent.length}件）</summary>
          <div className="space-y-2 mt-2">
            {recent.map((r) => (
              <div key={r.id} className="text-muted">
                {r.oldDisplayName} —{" "}
                {r.status === "done"
                  ? r.autoApproved
                    ? "統合済み（自動承認）"
                    : "統合済み"
                  : "却下"}{" "}
                ({new Date(r.resolvedAt || r.createdAt).toLocaleString("ja-JP")})
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
