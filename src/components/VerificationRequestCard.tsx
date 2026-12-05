"use client";
import { useState } from "react";
import useSWR from "swr";
import { BadgeCheck, CheckCircle2, Clock, XCircle } from "lucide-react";

// 2026-11-21 B2 (0741 #9): 失敗時に throw する。r.json() だけだと
// 401/500 時の {error} が「申請なし」として表示されてしまう。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`読み込みに失敗しました (${r.status})`);
  return r.json();
};

// 認証バッジの申請カード（B-48）。設定ページのプライバシータブに置く。
export default function VerificationRequestCard() {
  const { data, error: loadError, mutate } = useSWR<any>("/api/me/verification-request", fetcher);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const isVerified = !!data?.isVerified;
  const request = data?.request;

  const submit = async () => {
    if (!reason.trim()) return;
    setError("");
    setSubmitting(true);
    // 2026-11-30 連続スイープ 2341 #6: try/finally 化する。従来は素の
    // await fetch で、通信失敗時に setSubmitting(false) まで届かず
    // ボタンが「申請中…」のまま永久に無効になった。
    try {
      const res = await fetch("/api/me/verification-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(body.error || "申請に失敗しました"); return; }
      setReason("");
      void mutate();
    } catch {
      setError("申請に失敗しました。通信状況を確認してもう一度お試しください");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="card p-4 space-y-3">
      <div className="flex items-center gap-2 font-bold">
        <BadgeCheck size={18} className="text-sky-400" /> 認証バッジ
      </div>
      {loadError && <div className="text-sm text-red-400">認証バッジの状態を読み込めませんでした。通信状況を確認して、設定を開き直してください。</div>}
      {isVerified ? (
        <div className="flex items-center gap-2 text-sm">
          <CheckCircle2 size={16} className="text-sky-400" />
          あなたのアカウントは認証済みです。名前の横に青いバッジが表示されます。
        </div>
      ) : request?.status === "pending" ? (
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-sm">
            <Clock size={16} className="text-amber-400" />
            申請を審査中です。結果が出るまでお待ちください。
          </div>
          <div className="text-sm text-muted whitespace-pre-wrap break-words">申請理由：{request.reason}</div>
        </div>
      ) : loadError ? null : (
        // 2026-11-30 連続スイープ 2341 #25: 読込失敗時はフォームを出さない。
        // 従来は data が undefined のため申請フォームの分岐に落ち、審査中か
        // 分からないまま申請でき、保留中の申請を重複して送る恐れがあった。
        <div className="space-y-3">
          <p className="text-sm text-muted">
            クリエイターや団体など、なりすまし対策が必要なアカウントは認証バッジを申請できます。管理者が内容を確認して承認します。
          </p>
          {request?.status === "rejected" && (
            <div className="flex items-start gap-2 text-sm">
              <XCircle size={16} className="text-red-400 shrink-0 mt-0.5" />
              <div>
                前回の申請は却下されました{request.adminNote ? `（${request.adminNote}）` : ""}。内容を見直して再度申請できます。
              </div>
            </div>
          )}
          <textarea
            className="input min-h-[80px] w-full"
            maxLength={500}
            placeholder="なぜ認証が必要か、活動内容や公式サイトなどがあれば書いてください"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          {error && <div className="text-sm text-red-400">{error}</div>}
          <button className="btn" onClick={submit} disabled={submitting || !reason.trim()}>
            {submitting ? "申請中…" : "認証バッジを申請する"}
          </button>
        </div>
      )}
    </div>
  );
}
