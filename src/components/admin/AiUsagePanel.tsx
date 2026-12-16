"use client";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { Sparkles, RefreshCw, ShieldAlert, CircleCheck } from "lucide-react";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

const PROVIDER_META: Record<string, { color: string }> = {
  gemini: { color: "#8B5CF6" },
  groq: { color: "#F97316" },
  openrouter: { color: "#3BA55D" },
  xai: { color: "#111827" },
};

const REASON_LABEL: Record<string, string> = {
  "manual-override": "管理者による手動切替",
  "auto-failover-disabled": "自動フェイルオーバー無効(既定プロバイダ固定)",
  "within-threshold": "閾値内(既定プロバイダ)",
  "all-over-threshold": "全プロバイダが閾値超過(既定プロバイダのまま。呼び出し側の個別フォールバックに委任)",
};

function providerLabel(p: string) {
  return p === "gemini" ? "Gemini" : p === "groq" ? "Groq" : p === "openrouter" ? "OpenRouter" : p === "xai" ? "xAI / Grok" : p;
}

// 管理者用: 各AIプロバイダ(Gemini / Groq / OpenRouter)の本日・今月の使用量、
// 目安上限に対する使用率、レート制限発生数を表示し、既定プロバイダ・手動切替・
// 使用量に応じた自動フェイルオーバーの設定を行うパネル。
export default function AiUsagePanel() {
  // LIGHT-2 (2026-11-24): 使用量の表示は 60 秒ごとに更新で十分
  // (ソケットではなく管理画面の数値表示。20 秒では定常リクエストが多い)。
  const { data, mutate, isLoading } = useSWR("/api/admin/ai", fetcher, { refreshInterval: 60000 });
  const [form, setForm] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [posting, setPosting] = useState(false);
  const [postMsg, setPostMsg] = useState("");
  const [xaiTesting, setXaiTesting] = useState(false);
  const [xaiTest, setXaiTest] = useState<any>(null);
  const seeded = useRef(false);

  const runAutoPostNow = async () => {
    setPosting(true);
    setPostMsg("");
    try {
      const res = await fetch("/api/admin/ai/autopost", { method: "POST" });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error || "実行に失敗しました");
      if (result.posted) {
        setPostMsg("投稿しました");
        mutate();
      } else if (result.reason === "disabled") {
        setPostMsg("自主投稿がOFFです。先に有効化してください");
      } else if (result.reason === "generation-failed") {
        setPostMsg("生成に失敗しました(時間をおいて再試行してください)");
      } else {
        setPostMsg("実行しましたが投稿されませんでした");
      }
    } catch (e) {
      setPostMsg(e instanceof Error ? e.message : "実行に失敗しました");
    } finally {
      setPosting(false);
    }
  };

  const runXaiConnectionTest = async () => {
    setXaiTesting(true);
    setXaiTest(null);
    try {
      const response = await fetch("/api/admin/ai/xai-test", { method: "POST" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "xAI接続テストに失敗しました");
      setXaiTest(result);
      mutate();
    } catch (error) {
      setXaiTest({ ok: false, error: error instanceof Error ? error.message : "接続テストに失敗しました" });
    } finally {
      setXaiTesting(false);
    }
  };

  // サーバーから取得した設定を、ユーザーが編集を始める前に一度だけフォームへ反映する
  // (ポーリングのたびに入力中の値を上書きしないため)
  useEffect(() => {
    if (data?.settings && !seeded.current) {
      setForm({
        defaultProvider: data.settings.defaultProvider,
        autoFailoverEnabled: data.settings.autoFailoverEnabled,
        failoverThresholdPct: data.settings.failoverThresholdPct,
        overrideProvider: data.settings.overrideProvider,
        geminiDailyLimit: data.settings.geminiDailyLimit,
        groqDailyLimit: data.settings.groqDailyLimit,
        openrouterDailyLimit: data.settings.openrouterDailyLimit,
        autoPostEnabled: data.settings.autoPostEnabled,
        autoPostIntervalMinutes: data.settings.autoPostIntervalMinutes,
      });
      seeded.current = true;
    }
  }, [data]);

  const save = async () => {
    if (!form) return;
    setSaving(true);
    setMsg("");
    try {
      const res = await fetch("/api/admin/ai", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const next = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(next.error || "保存に失敗しました");
      setMsg("保存しました");
      seeded.current = false;
      mutate(next, { revalidate: false });
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "保存に失敗しました");
    } finally {
      setSaving(false);
    }
  };

  if (isLoading || !data) {
    return (
      <section className="card space-y-3">
        <div className="font-bold flex items-center gap-2"><Sparkles size={16} className="text-[var(--accent)]" /> AIプロバイダ使用量・設定</div>
        <div className="text-sm text-muted">読み込み中...</div>
      </section>
    );
  }

  if (data.error) {
    return (
      <section className="card space-y-3">
        <div className="font-bold flex items-center gap-2"><Sparkles size={16} className="text-[var(--accent)]" /> AIプロバイダ使用量・設定</div>
        <div className="text-sm text-red-400">{data.error}</div>
      </section>
    );
  }

  return (
    <section className="card space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <div className="font-bold flex items-center gap-2"><Sparkles size={16} className="text-[var(--accent)]" /> AIプロバイダ使用量・設定</div>
          <p className="text-xs text-muted mt-1">@メンションAI・AIチャンネルの既定プロバイダ、使用量の目安上限、手動/自動の切替先を管理します。</p>
        </div>
        <button onClick={() => mutate()} className="icon-action icon-action-round text-muted hover:text-primary shrink-0" title="更新" style={{ "--hover-bg": "rgba(255,255,255,.08)" } as React.CSSProperties}>
          <RefreshCw size={15} />
        </button>
      </div>

      <div className="rounded-2xl border border-app p-3 bg-tertiary/30 text-sm flex items-center gap-2">
        <CircleCheck size={16} className="text-[var(--accent)] shrink-0" />
        <div>
          現在の実効プロバイダ: <span className="font-bold">{providerLabel(data.effectiveProvider)}</span>
          <span className="text-muted"> ({REASON_LABEL[data.effectiveReason] || data.effectiveReason})</span>
        </div>
      </div>

      {data.apiStatus && (
        <div className="rounded-2xl border border-app bg-tertiary/25 p-3">
          <div className="mb-2 text-sm font-extrabold">API接続設定（キーの値は表示しません）</div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ["xAI / Grok", data.apiStatus.xai],
              ["Groq", data.apiStatus.groq],
              ["OpenRouter", data.apiStatus.openrouter],
              ["Gemini", data.apiStatus.gemini],
            ].map(([label, status]: any) => (
              <div key={label} className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-app bg-secondary/55 px-3 py-2 text-xs">
                <span className="font-bold text-primary">{label}{label === "xAI / Grok" && status?.model ? ` · ${status.model}` : ""}</span>
                <span className={status?.configured ? "shrink-0 font-bold text-emerald-500" : "shrink-0 font-bold text-muted"}>
                  {status?.configured ? "設定済み" : "未設定"}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {data.apiStatus?.xai && (
        <div className="rounded-2xl border border-app bg-tertiary/20 p-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-extrabold">Grok API接続テスト</div>
              <p className="mt-1 text-xs text-muted">短いテスト要求を1回送信します。検索・コード実行は無効です。API利用量は発生します。</p>
            </div>
            <button type="button" onClick={() => void runXaiConnectionTest()} disabled={!data.apiStatus.xai.configured || xaiTesting}
              className="btn-ghost border border-app px-3 py-2 text-xs font-bold disabled:opacity-45">
              {xaiTesting ? "接続確認中…" : "接続テスト"}
            </button>
          </div>
          {xaiTest && (
            <div role={xaiTest.ok ? "status" : "alert"} className={`mt-3 rounded-xl border px-3 py-2 text-xs ${xaiTest.ok ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-600" : "border-rose-500/35 bg-rose-500/10 text-rose-500"}`}>
              {xaiTest.ok ? (
                <div className="space-y-1">
                  <div className="font-extrabold">接続成功 · {xaiTest.model}</div>
                  <div>応答: {xaiTest.preview} · 入力 {Number(xaiTest.usage?.inputTokens || 0).toLocaleString()} / 出力 {Number(xaiTest.usage?.outputTokens || 0).toLocaleString()} tokens</div>
                  {xaiTest.responseId && <div className="break-all font-mono text-[11px]">ID: {xaiTest.responseId}</div>}
                </div>
              ) : xaiTest.error}
            </div>
          )}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        {data.providers.map((p: any) => (
          <div key={p.provider} className="rounded-2xl border border-app p-3 space-y-2">
            <div className="flex items-center justify-between">
              <div className="font-medium flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full shrink-0" style={{ background: PROVIDER_META[p.provider]?.color }} />
                {p.label}
              </div>
              {p.overThreshold && (
                <span className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded-full bg-amber-400/15 text-amber-300">
                  <ShieldAlert size={10} /> 閾値超過
                </span>
              )}
            </div>
            <div>
              <div className="flex items-center justify-between text-xs text-muted mb-1">
                <span>本日 {p.todayCount.toLocaleString()} / {p.dailyLimit.toLocaleString()}</span>
                <span className="tabular-nums">{p.usedPct}%</span>
              </div>
              <div className="h-1.5 rounded-full bg-tertiary overflow-hidden">
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    width: `${Math.min(100, p.usedPct)}%`,
                    background: p.overThreshold ? "#F0B232" : PROVIDER_META[p.provider]?.color || "var(--accent)",
                  }}
                />
              </div>
            </div>
            <div className="text-xs text-muted flex items-center justify-between">
              <span>今月 {p.monthCount.toLocaleString()}</span>
              {p.rateLimitedToday > 0 && <span className="text-red-400">429エラー: {p.rateLimitedToday}件</span>}
            </div>
            {p.monthTotalTokens > 0 && (
              <div className="rounded-lg bg-tertiary/45 px-2.5 py-2 text-[11px] text-muted">
                今月のトークン: 入力 {p.monthInputTokens.toLocaleString()} / 出力 {p.monthOutputTokens.toLocaleString()} / 合計 {p.monthTotalTokens.toLocaleString()}
              </div>
            )}
          </div>
        ))}
      </div>

      {form && (
        <div className="space-y-4 pt-4 border-t border-app">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="text-sm text-muted">既定プロバイダ(@メンション/サーバーAIの優先順位トップ)</label>
              <select className="input" value={form.defaultProvider} onChange={(e) => setForm({ ...form, defaultProvider: e.target.value })}>
                <option value="gemini">Gemini</option>
                <option value="groq">Groq</option>
                <option value="openrouter">OpenRouter</option>
              </select>
            </div>
            <div>
              <label className="text-sm text-muted">手動切替(強制的にこのプロバイダだけを使う)</label>
              <select className="input" value={form.overrideProvider ?? ""} onChange={(e) => setForm({ ...form, overrideProvider: e.target.value || null })}>
                <option value="">自動判定(手動切替なし)</option>
                <option value="gemini">Geminiに固定</option>
                <option value="groq">Groqに固定</option>
                <option value="openrouter">OpenRouterに固定</option>
              </select>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-medium">使用量による自動フェイルオーバー</div>
              <div className="text-xs text-muted">既定プロバイダの本日の使用率が下の閾値を超えたら、まだ余裕のある別プロバイダへ自動的に切り替えます</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={form.autoFailoverEnabled}
              onClick={() => setForm({ ...form, autoFailoverEnabled: !form.autoFailoverEnabled })}
              className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${form.autoFailoverEnabled ? "accent-bg" : "bg-tertiary"}`}
            >
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${form.autoFailoverEnabled ? "translate-x-5" : ""}`} />
            </button>
          </div>

          <div>
            <label className="text-sm text-muted">切替閾値: {form.failoverThresholdPct}%</label>
            <input
              type="range"
              min={10}
              max={95}
              step={5}
              value={form.failoverThresholdPct}
              onChange={(e) => setForm({ ...form, failoverThresholdPct: Number(e.target.value) })}
              className="w-full"
              disabled={!form.autoFailoverEnabled}
            />
            <div className="text-xs text-muted mt-1">例: 50%のままなら、1日の目安上限の半分を使った時点で自動的にGroqなど別プロバイダへ切り替わります</div>
          </div>

          <div className="rounded-2xl border border-app p-3 space-y-3 bg-tertiary/20">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-medium">自主投稿(オートポスト)</div>
                <div className="text-xs text-muted">誰にもメンションされなくても、AI自身が思ったことを一定間隔でタイムラインに投稿します(Grokのような自主的な投稿)</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={form.autoPostEnabled}
                onClick={() => setForm({ ...form, autoPostEnabled: !form.autoPostEnabled })}
                className={`w-11 h-6 rounded-full relative transition-colors shrink-0 ${form.autoPostEnabled ? "accent-bg" : "bg-tertiary"}`}
              >
                <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full transition-transform ${form.autoPostEnabled ? "translate-x-5" : ""}`} />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 items-end">
              <div>
                <label className="text-sm text-muted">投稿間隔(分、最短15分)</label>
                <input
                  type="number"
                  min={15}
                  className="input"
                  value={form.autoPostIntervalMinutes}
                  onChange={(e) => setForm({ ...form, autoPostIntervalMinutes: Number(e.target.value) })}
                  disabled={!form.autoPostEnabled}
                />
              </div>
              <div className="text-xs text-muted">
                {data.settings.autoPostLastAt
                  ? `前回の自主投稿: ${new Date(data.settings.autoPostLastAt).toLocaleString("ja-JP")}`
                  : "まだ自主投稿の実績はありません"}
              </div>
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              <button type="button" className="btn-ghost" onClick={runAutoPostNow} disabled={posting}>
                {posting ? "投稿中..." : "今すぐ1件投稿させる(テスト用)"}
              </button>
              {postMsg && <div className="text-xs text-muted">{postMsg}</div>}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="text-sm text-muted">Gemini 1日あたり目安上限</label>
              <input type="number" min={0} className="input" value={form.geminiDailyLimit} onChange={(e) => setForm({ ...form, geminiDailyLimit: Number(e.target.value) })} />
            </div>
            <div>
              <label className="text-sm text-muted">Groq 1日あたり目安上限</label>
              <input type="number" min={0} className="input" value={form.groqDailyLimit} onChange={(e) => setForm({ ...form, groqDailyLimit: Number(e.target.value) })} />
            </div>
            <div>
              <label className="text-sm text-muted">OpenRouter 1日あたり目安上限</label>
              <input type="number" min={0} className="input" value={form.openrouterDailyLimit} onChange={(e) => setForm({ ...form, openrouterDailyLimit: Number(e.target.value) })} />
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap">
            {msg && <div className="text-sm text-muted">{msg}</div>}
            <button className="btn ml-auto" onClick={save} disabled={saving}>{saving ? "保存中..." : "設定を保存"}</button>
          </div>
        </div>
      )}
    </section>
  );
}
