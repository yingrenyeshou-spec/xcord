"use client";
import { useState } from "react";
import useSWR from "swr";
import { Sparkles, Loader2, RefreshCcw, Check, Image as ImageIcon, MessageSquare } from "lucide-react";
import AiStudioChat from "@/components/AiStudioChat";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

type Template = "icon" | "banner" | "background";

const TEMPLATES: { id: Template; label: string; hint: string; aspect: string }[] = [
  { id: "icon", label: "アイコン作成", hint: "プロフィールアイコン向けの正方形イラスト", aspect: "aspect-square" },
  { id: "banner", label: "バナー作成", hint: "プロフィール/サーバーのワイドバナー", aspect: "aspect-[3/1]" },
  { id: "background", label: "背景作成", hint: "壁紙・背景用のアートワーク", aspect: "aspect-square" },
];

const TEMPLATE_SUGGESTIONS: Record<Template, string[]> = {
  icon: ["宇宙をイメージしたネオンの狐", "水彩画タッチの猫の横顔", "サイバーパンクなロボット"],
  banner: ["夕焼けの都市の空撮", "パステルカラーの抽象グラデーション", "星空と山のシルエット"],
  background: ["幾何学模様のグラデーション背景", "淡い雲と光のグラデーション", "和柄をモダンにした模様"],
};

type StudioTab = "image" | "chat";

export default function StudioPage() {
  const [tab, setTab] = useState<StudioTab>("image");
  const [template, setTemplate] = useState<Template>("icon");
  const [prompt, setPrompt] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [applyMsg, setApplyMsg] = useState("");
  const { data: me, mutate: mutateMe } = useSWR("/api/me", fetcher);

  const generate = async () => {
    if (!prompt.trim()) return;
    setLoading(true);
    setError("");
    setApplyMsg("");
    try {
      const res = await fetch("/api/ai/image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, template }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "画像の生成に失敗しました");
      setImageUrl(data.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "画像の生成に失敗しました");
    } finally {
      setLoading(false);
    }
  };

  const applyToProfile = async (field: "avatarUrl" | "bannerUrl") => {
    if (!imageUrl) return;
    setApplyMsg("");
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: imageUrl }),
      });
      if (!res.ok) throw new Error();
      mutateMe();
      setApplyMsg(field === "avatarUrl" ? "アイコンに設定しました" : "バナーに設定しました");
    } catch {
      setApplyMsg("設定に失敗しました");
    }
  };

  const activeTemplate = TEMPLATES.find((t) => t.id === template)!;

  return (
    <div className="flex-1 overflow-y-auto">
      <header className="sticky top-0 z-10 bg-primary/85 backdrop-blur border-b border-app px-4 pt-3 pb-3">
        <div className="font-bold text-xl flex items-center gap-2">
          <Sparkles size={20} className="text-accent" /> Xcord AI Studio
        </div>
        <div className="text-xs text-muted mt-0.5">
          {tab === "image" ? "Pollinations AIでアイコン・バナー・背景を生成できます" : "モデルを選んでAIとチャットできます(画像生成も可能)"}
        </div>
        <div className="flex gap-2 mt-3">
          <button
            onClick={() => setTab("image")}
            className={`flex-1 px-3 py-1.5 rounded-md text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${tab === "image" ? "accent-bg text-white" : "bg-tertiary text-muted hover:text-primary"}`}
          >
            <ImageIcon size={14} /> 画像生成
          </button>
          <button
            onClick={() => setTab("chat")}
            className={`flex-1 px-3 py-1.5 rounded-md text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${tab === "chat" ? "accent-bg text-white" : "bg-tertiary text-muted hover:text-primary"}`}
          >
            <MessageSquare size={14} /> AIチャット
          </button>
        </div>
      </header>

      {tab === "chat" && (
        <div className="p-4 max-w-2xl mx-auto">
          <AiStudioChat />
        </div>
      )}

      {tab === "image" && (
      <div className="p-4 max-w-2xl mx-auto space-y-4">
        <div className="flex gap-2">
          {TEMPLATES.map((t) => (
            <button
              key={t.id}
              onClick={() => { setTemplate(t.id); setImageUrl(""); setApplyMsg(""); }}
              className={`flex-1 px-3 py-2 rounded-md text-sm font-medium transition-colors ${template === t.id ? "accent-bg text-white" : "bg-tertiary text-muted hover:text-primary"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="text-xs text-muted">{activeTemplate.hint}</div>

        <div className="card modal-panel space-y-3">
          <textarea
            className="input min-h-[70px]"
            placeholder="どんな画像にするか説明してください(例: 宇宙をイメージしたネオンの狐)"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            maxLength={400}
          />
          <div className="flex flex-wrap gap-1.5">
            {TEMPLATE_SUGGESTIONS[template].map((s) => (
              <button
                key={s}
                onClick={() => setPrompt(s)}
                className="text-xs px-2.5 py-1 rounded-full bg-tertiary text-muted hover:text-primary transition-colors"
              >
                {s}
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between">
            <div className="text-xs text-muted">{prompt.length}/400</div>
            <button className="btn inline-flex items-center gap-1.5" onClick={generate} disabled={loading || !prompt.trim()}>
              {loading ? <Loader2 size={15} className="animate-spin" /> : <ImageIcon size={15} />}
              {loading ? "生成中..." : imageUrl ? "作り直す" : "生成する"}
            </button>
          </div>
          {error && <div className="text-sm text-red-400">{error}</div>}
        </div>

        {(loading || imageUrl) && (
          <div className="card modal-panel space-y-3">
            <div className={`w-full ${activeTemplate.aspect} rounded-xl overflow-hidden bg-tertiary flex items-center justify-center`}>
              {loading && !imageUrl && <Loader2 size={28} className="animate-spin text-muted" />}
              {imageUrl && <img src={imageUrl} alt="生成された画像" className="w-full h-full object-cover" />}
            </div>
            {imageUrl && (
              <div className="flex flex-wrap items-center gap-2">
                <button className="btn-ghost border border-app text-sm inline-flex items-center gap-1.5" onClick={generate}>
                  <RefreshCcw size={13} /> 作り直す
                </button>
                {template !== "background" && (
                  <button
                    className="btn-ghost border border-app text-sm"
                    onClick={() => applyToProfile(template === "icon" ? "avatarUrl" : "bannerUrl")}
                  >
                    {template === "icon" ? "自分のアイコンに設定" : "自分のバナーに設定"}
                  </button>
                )}
                <a href={imageUrl} target="_blank" rel="noreferrer" className="btn-ghost border border-app text-sm">
                  画像を開く
                </a>
                {applyMsg && <span className="text-xs text-muted inline-flex items-center gap-1"><Check size={12} /> {applyMsg}</span>}
              </div>
            )}
          </div>
        )}
      </div>
      )}
    </div>
  );
}
