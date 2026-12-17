"use client";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { Sparkles, RefreshCw, ShieldAlert, CircleCheck } from "lucide-react";

// 2026-12-17 日次 #17: 非 2xx は throw して SWR の error にする。
// 従来は { error } を data として返し、通信失敗時に「読み込み中」の
// まま固まる／エラー表示に到達しない経路があった。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body?.error || `読み込みに失敗しました (${r.status})`);
  return body;
};

const FORM_FIELDS = [
  "defaultProvider",
  "autoFailoverEnabled",
  "failoverThresholdPct",
  "overrideProvider",
  "geminiDailyLimit",
  "groqDailyLimit",
  "openrouterDailyLimit",
  "autoPostEnabled",
  "autoPostIntervalMinutes",
] as const;

const FIELD_LABEL: Record<string, string> = {
  defaultProvider: "既定プロバイダ",
  autoFailoverEnabled: "自動フェイルオーバー",
  failoverThresholdPct: "切替閾値",
  overrideProvider: "手動切替",
  geminiDailyLimit: "Gemini上限",
  groqDailyLimit: "Groq上限",
  openrouterDailyLimit: "OpenRouter上限",
  autoPostEnabled: "自主投稿",
  autoPostIntervalMinutes: "投稿間隔",
};

function formFromSettings(settings: any) {
  const form: Record<string, any> = {};
  for (const key of FORM_FIELDS) form[key] = settings?.[key];
  return form;
}

const PROVIDER_META: Record<string, { color: string }> = {
  gemini: { color: "#8B5CF6" },
  groq: { color: "#F97316" },
  openrouter: { color: "#3BA55D" },
};

const REASON_LABEL: Record<string, string> = {
  "manual-override": "管理者による手動切替",
  "auto-failover-disabled": "自動フェイルオーバー無効(既定プロバイダ固定)",
  "within-threshold": "閾値内(既定プロバイダ)",
  "all-over-threshold": "全プロバイダが閾値超過(既定プロバイダのまま。呼び出し側の個別フォールバックに委任)",
};

function providerLabel(p: string) {
  return p === "gemini" ? "Gemini" : p === "groq" ? "Groq" : p === "openrouter" ? "OpenRouter" : p;
}

// 管理者用: 各AIプロバイダ(Gemini / Groq / OpenRouter)の本日・今月の使用量、
// 目安上限に対する使用率、レート制限発生数を表示し、既定プロバイダ・手動切替・
// 使用量に応じた自動フェイルオーバーの設定を行うパネル。
export default function AiUsagePanel() {
  // LIGHT-2 (2026-11-24): 使用量の表示は 60 秒ごとに更新で十分
  // (ソケットではなく管理画面の数値表示。20 秒では定常リクエストが多い)。
  const { data, error, mutate, isLoading } = useSWR("/api/admin/ai", fetcher, { refreshInterval: 60000 });
  const [form, setForm] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [posting, setPosting] = useState(false);
  const [postMsg, setPostMsg] = useState("");
  // 2026-12-17 日次 #18: 最後にサーバーから受け取った設定値 (baseline)。
  // 未編集項目はポーリングで追随させ、保存は baseline との差分だけ送る
  // (古いフォーム全項目送信で他管理者の変更を上書きしない)。
  const baselineRef = useRef<Record<string, any> | null>(null);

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

  // サーバー設定をフォームへ反映する。編集中 (baseline と異なる) 項目は
  // 入力値を守り、未編集項目だけ最新値へ追随させる (#18)。
  useEffect(() => {
    if (!data?.settings) return;
    const serverForm = formFromSettings(data.settings);
    const baseline = baselineRef.current;
    baselineRef.current = serverForm;
    setForm((prev: any) => {
      if (!prev || !baseline) return serverForm;
      const next = { ...prev };
      for (const key of FORM_FIELDS) {
        if (prev[key] === baseline[key]) next[key] = serverForm[key];
      }
      return next;
    });
  }, [data]);

  const save = async () => {
    if (!form) return;
    // #18: baseline と異なる項目だけ PATCH する。
    const baseline = baselineRef.current || {};
    const patch: Record<string, any> = {};
    for (const key of FORM_FIELDS) {
      if (form[key] !== baseline[key]) patch[key] = form[key];
    }
    if (Object.keys(patch).length === 0) {
      setMsg("変更はありません");
      mutate();
      return;
    }
    setSaving(true);
    setMsg("");
    try {
      const res = await fetch("/api/admin/ai", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const next = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(next.error || "保存に失敗しました");
      // #17: API が無効値として捨てた項目 (ignored) を警告する。
      // 従来は無効値でも「保存しました」とだけ表示していた。
      const ignored: string[] = Array.isArray(next.ignored) ? next.ignored : [];
      if (ignored.length > 0) {
        setMsg(
          `一部の項目は無効な値のため保存されませんでした: ${ignored.map((k) => FIELD_LABEL[k] || k).join("、")}`
        );
      } else {
        setMsg("保存しました");
      }
      if (next.settings) {
        const serverForm = formFromSettings(next.settings);
        baselineRef.current = serverForm;
        setForm(serverForm);
      }
      mutate(next, { revalidate: false });
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "保存に失敗しました");
    } finally {
      setSaving(false);
    }
  };

  // #17: 取得失敗時は読み込み中で固まらず、エラーと再読み込みを出す。
  if (!data && error) {
    return (
      <section className="card space-y-3">
        <div className="font-bold flex items-center gap-2"><Sparkles size={16} className="text-[var(--accent)]" /> AIプロバイダ使用量・設定</div>
        <div className="text-sm text-red-400">読み込みに失敗しました。{error.message || ""}</div>
        <button className="btn-ghost border border-app text-sm" onClick={() => mutate()}>再読み込み</button>
      </section>
    );
  }

  if (isLoading || !data) {
    return (
      <section className="card space-y-3">
        <div className="font-bold flex items-center gap-2"><Sparkles size={16} className="text-[var(--accent)]" /> AIプロバイダ使用量・設定</div>
        <div className="text-sm text-muted">読み込み中...</div>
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

      {error && (
        <div className="text-sm text-red-400">最新データの取得に失敗しました（表示は前回取得分です）。{error.message || ""}</div>
      )}

      <div className="rounded-2xl border border-app p-3 bg-tertiary/30 text-sm flex items-center gap-2">
        <CircleCheck size={16} className="text-[var(--accent)] shrink-0" />
        <div>
          現在の実効プロバイダ: <span className="font-bold">{providerLabel(data.effectiveProvider)}</span>
          <span className="text-muted"> ({REASON_LABEL[data.effectiveReason] || data.effectiveReason})</span>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        {data.providers.map((p: any) => (
          <div key={p.provider} className="rounded-2xl border border-app p-3 space-y-2">
            <div className="flex items-center justify-between">
              <div className="font-medium flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full shrink-0" style={{ background: PROVIDER_META[p.provider]?.color }} />
                {p.label}
              </div>
              {p.overThreshold && (
                <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full bg-amber-400/15 text-amber-300">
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
