// ノリチガ候補の推薦フォーム（C班）。
// 誰でも推薦できる。作成者の直接追加も同じ項目で登録する。
// 画像は任意（1枚まで）。送信先は POST /api/tournaments/[id]/candidates。
"use client";
import { useState } from "react";
import ImageUploadButton from "@/components/ImageUploadButton";
import { tournamentCandidatesUrl, validateCandidateInput } from "@/lib/tournamentTypes";

function toast(text: string) {
  window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, kind: "discord" } }));
}

export default function CandidateForm({
  tournamentId,
  mode,
  hideImage,
  onSubmitted,
}: {
  tournamentId: string;
  /** recommend: 誰でもできる推薦 / direct: 作成者の直接追加 */
  mode: "recommend" | "direct";
  /** ゲスト (未ログイン) は /api/upload が使えないため画像欄を出さない */
  hideImage?: boolean;
  onSubmitted?: () => void;
}) {
  const [name, setName] = useState("");
  const [className, setClassName] = useState("");
  const [grade, setGrade] = useState("");
  const [note, setNote] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    if (submitting) return;
    const v = validateCandidateInput({
      name,
      className,
      grade,
      note,
      imageUrl: images[0],
    });
    if (!v.ok || !v.value) {
      setErrors(v.errors);
      return;
    }
    setErrors([]);
    setSubmitting(true);
    try {
      const res = await fetch(tournamentCandidatesUrl(tournamentId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(v.value),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(data.error || "送信できませんでした");
        return;
      }
      setName("");
      setClassName("");
      setGrade("");
      setNote("");
      setImages([]);
      toast(mode === "direct" ? "追加しました" : "推薦しました（承認待ち）");
      onSubmitted?.();
    } catch {
      toast("送信できませんでした");
    } finally {
      setSubmitting(false);
    }
  };

  const inputCls =
    "w-full rounded-lg border border-app bg-secondary px-3 py-2 text-sm text-primary outline-none focus:border-[var(--accent)]";

  return (
    <div className="rounded-2xl border border-app bg-secondary p-4">
      <h3 className="text-sm font-semibold">{mode === "direct" ? "候補を追加" : "候補を推薦"}</h3>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <label className="col-span-2 block">
          <span className="mb-1 block text-xs text-muted">名前</span>
          <input className={inputCls} value={name} maxLength={30} onChange={(e) => setName(e.target.value)} placeholder="名前" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-muted">学年</span>
          <input className={inputCls} value={grade} maxLength={10} onChange={(e) => setGrade(e.target.value)} placeholder="例: 3年" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-muted">何組</span>
          <input className={inputCls} value={className} maxLength={10} onChange={(e) => setClassName(e.target.value)} placeholder="例: 2組" />
        </label>
        <label className="col-span-2 block">
          <span className="mb-1 block text-xs text-muted">一言メモ</span>
          <input className={inputCls} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="一言メモ（任意）" />
        </label>
        {!hideImage && (
          <div className="col-span-2">
            <span className="mb-1 block text-xs text-muted">画像（任意）</span>
            <ImageUploadButton images={images} setImages={setImages} max={1} folder="posts" />
          </div>
        )}
      </div>
      {errors.length > 0 && (
        <ul className="mt-2 text-sm text-red-400">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex justify-end">
        <button type="button" onClick={submit} disabled={submitting} className="x-post-btn press-scale">
          {submitting ? "送信中…" : mode === "direct" ? "追加する" : "推薦する"}
        </button>
      </div>
    </div>
  );
}
