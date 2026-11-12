"use client";
import { useState } from "react";
import useSWR from "swr";
import { BadgeCheck, CheckCircle2, Clock, XCircle } from "lucide-react";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// 認証バッジの申請カード（B-48）。設定ページのプライバシータブに置く。
export default function VerificationRequestCard() {
  const { data, mutate } = useSWR<any>("/api/me/verification-request", fetcher);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const isVerified = !!data?.isVerified;
  const request = data?.request;

  const submit = async () => {
    if (!reason.trim()) return;
    setError("");
    setSubmitting(true);
    const res = await fetch("/api/me/verification-request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: reason.trim() }),
    });
    const body = await res.json().catch(() => ({}));
    setSubmitting(false);
    if (!res.ok) { setError(body.error || "申請に失敗しました"); return; }
    setReason("");
    void mutate();
  };

  return (
    <div className="card p-4 space-y-3">
      <div className="flex items-center gap-2 font-bold">
        <BadgeCheck size={18} className="text-sky-400" /> 認証バッジ
      </div>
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
      ) : (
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
