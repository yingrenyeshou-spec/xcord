// P2-6: サーバー設定モーダルの「招待」タブを抽出 (ServerSettingsModal.tsx から
// そのまま移動。挙動の変更なし)。invites セクション専用で、serverId と isOwner
// のみを受け取る自己完結コンポーネント。
"use client";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { Copy, Check, RefreshCcw } from "lucide-react";

// 2026-12-15 日次 #5: 非 OK を throw する。従来は 403 等の { error } が
// そのまま data に入り、BAN/絵文字/ロール/招待タブの .map が落ちていた。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((data as any)?.error || `取得に失敗しました (${r.status})`);
  return data;
};

export default function ServerSettingsInvitesTab({ serverId, isOwner }: { serverId: string; isOwner: boolean }) {
  // フォーカス復帰時の再検証で編集中のバニティ入力が上書きされないようにする。
  const { data, error: inviteLoadError, mutate } = useSWR(`/api/servers/${serverId}/invite`, fetcher, { revalidateOnFocus: false });
  const { data: rawExtraInvites, error: extraInvitesError, mutate: mutateExtraInvites } = useSWR(`/api/servers/${serverId}/invites`, fetcher);
  // 2026-12-15 日次 #5: 非配列 (エラー形) が来ても .map で落とさない。
  const extraInvites: any[] = Array.isArray(rawExtraInvites) ? rawExtraInvites : [];
  const [copied, setCopied] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [error, setError] = useState("");
  const [vanity, setVanity] = useState("");
  const [vanitySaving, setVanitySaving] = useState(false);
  const [vanityError, setVanityError] = useState("");
  const [vanityMsg, setVanityMsg] = useState("");
  // F6: 期限付き・回数制限付きの追加招待コード
  const [expiryHours, setExpiryHours] = useState("24");
  const [maxUses, setMaxUses] = useState("");
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [inviteError, setInviteError] = useState("");
  const [copiedExtra, setCopiedExtra] = useState<string | null>(null);

  const createExtraInvite = async () => {
    setCreatingInvite(true);
    setInviteError("");
    try {
      const res = await fetch(`/api/servers/${serverId}/invites`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expiresInHours: expiryHours === "0" ? 0 : Number(expiryHours),
          maxUses: maxUses ? Number(maxUses) : 0,
        }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "作成に失敗しました");
      mutateExtraInvites();
    } catch (e) {
      setInviteError(e instanceof Error ? e.message : "作成に失敗しました");
    } finally {
      setCreatingInvite(false);
    }
  };

  const revokeExtraInvite = async (inviteId: string) => {
    if (!confirm("この招待コードを無効化しますか?")) return;
    const res = await fetch(`/api/servers/${serverId}/invites/${inviteId}`, { method: "DELETE" });
    if (res.ok) mutateExtraInvites();
    else alert((await res.json().catch(() => ({}))).error || "無効化に失敗しました");
  };

  const copyExtra = async (code: string) => {
    const link = typeof window !== "undefined" ? `${window.location.origin}/${code}` : code;
    try {
      await navigator.clipboard.writeText(link);
      setCopiedExtra(code);
      setTimeout(() => setCopiedExtra(null), 1500);
    } catch {
      alert(link);
    }
  };

  // ユーザーが編集中（入力を触った後）はサーバー値で上書きしない。
  // 保存・再生成が成功したときにフラグを戻すことで、次回以降の取得値は反映される。
  const vanityEditedRef = useRef(false);
  useEffect(() => {
    if (!vanityEditedRef.current) setVanity(data?.code || "");
  }, [data?.code]);

  const link = data?.code && typeof window !== "undefined" ? `${window.location.origin}/${data.code}` : "";

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      alert(link);
    }
  };

  const regenerate = async () => {
    if (!confirm("招待リンクを再生成しますか?現在のリンクは使えなくなります。")) return;
    setRegenerating(true);
    setError("");
    try {
      const res = await fetch(`/api/servers/${serverId}/invite`, { method: "POST" });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "再生成に失敗しました");
      vanityEditedRef.current = false;
      mutate();
    } catch (e) {
      setError(e instanceof Error ? e.message : "再生成に失敗しました");
    } finally {
      setRegenerating(false);
    }
  };

  const saveVanity = async () => {
    setVanitySaving(true);
    setVanityError("");
    setVanityMsg("");
    try {
      const res = await fetch(`/api/servers/${serverId}/invite`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: vanity }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "設定に失敗しました");
      setVanityMsg("カスタム招待リンクを設定しました");
      vanityEditedRef.current = false;
      mutate();
    } catch (e) {
      setVanityError(e instanceof Error ? e.message : "設定に失敗しました");
    } finally {
      setVanitySaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-app bg-secondary/60 p-4 space-y-3">
        <div>
          <div className="text-sm font-semibold">招待リンク</div>
          <div className="mt-1 text-sm text-muted">このリンクを知っている人は誰でもサーバーに参加できます。</div>
        </div>
        <div className="flex items-stretch gap-2">
          <input className="input min-w-0 flex-1 font-mono text-sm" readOnly value={link || (inviteLoadError ? "取得できませんでした" : "読み込み中...")} />
          <button onClick={copy} className="btn-ghost border border-app px-3 shrink-0" aria-label="招待リンクをコピー">
            {copied ? <Check size={16} className="text-green-400" /> : <Copy size={16} />}
          </button>
        </div>
      </div>
      {inviteLoadError && <div className="text-xs text-red-400">{inviteLoadError instanceof Error ? inviteLoadError.message : "招待リンクの取得に失敗しました"}</div>}
      {isOwner && (
        <button onClick={regenerate} disabled={regenerating} className="btn-ghost border border-app text-sm flex items-center gap-1.5">
          <RefreshCcw size={14} className={regenerating ? "animate-spin" : ""} /> リンクを再生成
        </button>
      )}
      {error && <div className="text-xs text-red-400">{error}</div>}

      {isOwner && (
        <div className="rounded-xl border border-app bg-secondary/60 p-4 space-y-3">
          <label className="text-sm font-semibold flex items-center gap-1.5">カスタム招待リンク</label>
          <div className="space-y-2 sm:space-y-0 sm:flex sm:items-stretch sm:gap-2">
            <div className="flex min-w-0 flex-1 rounded-md border border-app bg-tertiary overflow-hidden focus-within:ring-2 focus-within:ring-[var(--accent)]/40">
              <span className="min-w-0 truncate px-3 py-2 text-sm text-muted border-r border-app">{typeof window !== "undefined" ? `${window.location.origin}/` : "/"}</span>
              <input
                className="min-w-[7rem] flex-1 bg-transparent px-3 py-2 text-sm outline-none"
                value={vanity}
                onChange={(e) => { vanityEditedRef.current = true; setVanity(e.target.value); }}
                maxLength={32}
                placeholder="my-server"
              />
            </div>
            <button onClick={saveVanity} disabled={vanitySaving || !vanity} className="btn-ghost border border-app px-4 shrink-0 text-sm w-full sm:w-auto">
              {vanitySaving ? "設定中..." : "設定"}
            </button>
          </div>
          <div className="text-xs text-muted leading-relaxed">英数字とハイフンで3〜32文字。既に使われているコードは設定できません。</div>
          {vanityMsg && <div className="text-xs text-green-400">{vanityMsg}</div>}
          {vanityError && <div className="text-xs text-red-400">{vanityError}</div>}
        </div>
      )}

      {/* F6: 期限付き・回数制限付きの追加招待コード。恒久リンクとは別枠で何本でも発行できる。 */}
      <div className="rounded-xl border border-app bg-secondary/60 p-4 space-y-3">
        <div>
          <div className="text-sm font-semibold">追加の招待コード (期限・回数付き)</div>
        </div>
        {isOwner && (
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs text-muted">
              有効期限
              <select className="input mt-1" value={expiryHours} onChange={(e) => setExpiryHours(e.target.value)}>
                <option value="1">1時間</option>
                <option value="24">24時間</option>
                <option value="168">7日間</option>
                <option value="0">無期限</option>
              </select>
            </label>
            <label className="text-xs text-muted">
              利用回数上限 (空欄は無制限)
              <input className="input mt-1 w-24" type="number" min={1} max={1000} value={maxUses} onChange={(e) => setMaxUses(e.target.value)} placeholder="無制限" />
            </label>
            <button onClick={createExtraInvite} disabled={creatingInvite} className="btn text-sm">
              {creatingInvite ? "発行中..." : "招待コードを発行"}
            </button>
          </div>
        )}
        {inviteError && <div className="text-xs text-red-400">{inviteError}</div>}
        {extraInvitesError && <div className="text-xs text-red-400">{extraInvitesError instanceof Error ? extraInvitesError.message : "追加招待コードの取得に失敗しました"}</div>}
        <div className="space-y-2">
          {!extraInvitesError && extraInvites.length === 0 && (
            <div className="text-xs text-muted">発行済みの追加招待コードはありません</div>
          )}
          {extraInvites.map((inv: any) => {
            const expired = inv.expiresAt && new Date(inv.expiresAt) <= new Date();
            const exhausted = inv.maxUses !== null && inv.uses >= inv.maxUses;
            return (
              <div key={inv.id} className="flex items-center gap-2 rounded-lg bg-tertiary/40 px-3 py-2 text-sm">
                <span className="font-mono truncate flex-1">{typeof window !== "undefined" ? `${window.location.origin}/` : "/"}{inv.code}</span>
                <span className="text-xs text-muted whitespace-nowrap">
                  {inv.expiresAt ? `期限 ${new Date(inv.expiresAt).toLocaleString("ja-JP")}` : "無期限"}
                  {inv.maxUses !== null ? ` / ${inv.uses}/${inv.maxUses}回` : ` / ${inv.uses}回`}
                </span>
                {(expired || exhausted) && <span className="text-xs text-red-400 whitespace-nowrap">無効</span>}
                <button onClick={() => copyExtra(inv.code)} className="btn-ghost border border-app px-2 py-1 text-xs shrink-0">
                  {copiedExtra === inv.code ? "コピー済み" : "コピー"}
                </button>
                {isOwner && (
                  <button onClick={() => revokeExtraInvite(inv.id)} className="btn-ghost border border-app px-2 py-1 text-xs shrink-0 text-red-400">無効化</button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
