"use client";
// サーバーの監査ログタブ（サーバー設定の「監査ログ」）。
import { useEffect, useState } from "react";
import Avatar from "@/components/Avatar";
import { AUDIT_ACTION_LABELS } from "@/lib/auditActionLabels";

export default function AuditLogTab({ serverId }: { serverId: string }) {
  const [entries, setEntries] = useState<any[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = async (before?: string | null, beforeId?: string | null) => {
    setLoading(true);
    // 同一ミリ秒境界で落とさないよう beforeId も送る (複合カーソル)。
    const qs = before
      ? `?before=${encodeURIComponent(before)}${beforeId ? `&beforeId=${encodeURIComponent(beforeId)}` : ""}`
      : "";
    const res = await fetch(`/api/servers/${serverId}/audit-log${qs}`);
    const data = await res.json().catch(() => ({}));
    setEntries((prev) => (before ? [...prev, ...(data.entries || [])] : data.entries || []));
    setHasMore(!!data.hasMore);
    setLoading(false);
  };

  useEffect(() => {
    load(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId]);

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">管理操作の記録です。ロール・チャンネル・カテゴリー・メンバー・招待などの変更が残ります。</p>
      {entries.length === 0 && !loading ? (
        <div className="text-sm text-muted py-8 text-center">まだ記録はありません。</div>
      ) : (
        entries.map((e: any) => (
          <div key={e.id} className="flex items-start gap-3 border border-app rounded-lg p-3">
            <Avatar src={e.actor?.avatarUrl} name={e.actor?.displayName || e.actor?.username} size={32} />
            <div className="min-w-0 flex-1">
              <div className="text-sm">
                <span className="font-semibold">{e.actor?.displayName || e.actor?.username || "不明なユーザー"}</span>
                <span className="text-muted"> が </span>
                <span>{(AUDIT_ACTION_LABELS as Record<string, string>)[e.action] || e.action}</span>
                {e.targetName && (
                  <>
                    <span className="text-muted">：</span>
                    <span className="font-medium">{e.targetName}</span>
                  </>
                )}
              </div>
              {e.details && Object.keys(e.details).length > 0 && (
                <div className="text-xs text-muted mt-0.5 break-words">
                  {Object.entries(e.details).map(([k, v]) => `${k}: ${String(v)}`).join(" / ")}
                </div>
              )}
              <div className="text-xs text-muted mt-1">{new Date(e.createdAt).toLocaleString("ja-JP")}</div>
            </div>
          </div>
        ))
      )}
      {hasMore && (
        <button
          className="btn-ghost border border-app text-sm w-full"
          onClick={() => load(entries[entries.length - 1].createdAt, entries[entries.length - 1].id)}
          disabled={loading}
        >さらに古い記録を読み込む</button>
      )}
    </div>
  );
}
