"use client";
import { useState } from "react";
import { SUPPORT_KINDS, SUPPORT_KIND_LABELS, type SupportKind } from "@/lib/supportReport";

// バグ報告・要望・問い合わせフォーム (設定の「サポート」タブに置く)。
// 送信先は POST /api/support (新種別: kind/title/steps 付きで保存)。
// パスワード類の入力欄は作らない (SupportTicket.newPassword 問題の再発防止)。
// 送信内容は管理画面のチケット一覧に載り、定期チェックでメインチャットへも届く。
export default function SupportForm() {
  const [kind, setKind] = useState<SupportKind>("bug");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [steps, setSteps] = useState("");
  const [contactInfo, setContactInfo] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [ticketId, setTicketId] = useState("");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending) return;
    setSending(true);
    setError("");
    try {
      const res = await fetch("/api/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, title: title.trim(), reason: content.trim(), steps: steps.trim(), contactInfo: contactInfo.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "送信に失敗しました");
      setTicketId(data.ticketId || "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "送信に失敗しました");
    } finally {
      setSending(false);
    }
  };

  if (ticketId) {
    return (
      <div className="space-y-3">
        <div className="p-4 rounded bg-green-500/20 text-green-400">
          ✅ 受け付けました。チケットID: <code className="bg-tertiary px-1 rounded">{ticketId}</code>
          <br />
          内容を確認して、必要に応じて対応します。対応状況は管理画面で確認できます。
        </div>
        <button
          className="btn-ghost border border-app"
          onClick={() => { setTicketId(""); setTitle(""); setContent(""); setSteps(""); setContactInfo(""); }}
        >
          別の内容を送る
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <div>
        <label className="block text-sm text-muted mb-1">種別 *</label>
        <select className="input" value={kind} onChange={(e) => setKind(e.target.value as SupportKind)}>
          {SUPPORT_KINDS.map((k) => (
            <option key={k} value={k}>{SUPPORT_KIND_LABELS[k]}</option>
          ))}
        </select>
      </div>
      <div>
        <label className="block text-sm text-muted mb-1">タイトル *</label>
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value.slice(0, 100))} required maxLength={100} placeholder="例: DM通話で相手の声が聞こえない" />
        <div className="text-xs text-muted text-right">{title.length}/100</div>
      </div>
      <div>
        <label className="block text-sm text-muted mb-1">内容 *</label>
        <textarea
          className="input min-h-[140px]"
          value={content}
          onChange={(e) => setContent(e.target.value.slice(0, 3000))}
          required
          placeholder={kind === "bug" ? "何が起きたか、どうなるのが正しいかを書いてください" : "要望・問い合わせの内容を書いてください"}
        />
        <div className="text-xs text-muted text-right">{content.length}/3000</div>
      </div>
      {kind === "bug" && (
        <div>
          <label className="block text-sm text-muted mb-1">再現手順 (任意)</label>
          <textarea
            className="input min-h-[100px]"
            value={steps}
            onChange={(e) => setSteps(e.target.value.slice(0, 2000))}
            placeholder={"例:\n1. DMを開く\n2. 通話ボタンを押す\n3. 相手が参加しても画面に表示されない"}
          />
          <div className="text-xs text-muted text-right">{steps.length}/2000</div>
        </div>
      )}
      <div>
        <label className="block text-sm text-muted mb-1">連絡先 (任意)</label>
        <input className="input" value={contactInfo} onChange={(e) => setContactInfo(e.target.value.slice(0, 200))} placeholder="X: @xxx / Discord: xxxx#0000 など" />
      </div>
      <p className="text-xs text-muted">⚠️ パスワードは絶対に入力しないでください。運営がパスワードを聞くことはありません。</p>
      {error && <div className="text-red-400 text-sm">{error}</div>}
      <button className="btn w-full" disabled={sending || !title.trim() || !content.trim()}>
        {sending ? "送信中..." : "送信する"}
      </button>
    </form>
  );
}
